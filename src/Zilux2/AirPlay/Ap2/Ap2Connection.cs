using System.Buffers.Binary;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Text;
using Zilux2.AirPlay.Audio;
using Zilux2.AirPlay.Crypto;
using Zilux2.AirPlay.Protocol;

namespace Zilux2.AirPlay.Ap2;

/// <summary>AirPlay 2 receiver to connect to.</summary>
internal sealed class Ap2Target
{
    public required string Name { get; init; }

    public required string Host { get; init; }

    public int Port { get; init; } = 7000;

    public string? DeviceId { get; init; }
}

/// <summary>Knobs for <see cref="Ap2Connection"/>.</summary>
internal sealed class Ap2Options
{
    public string UserAgent { get; init; } = "iTunes/12.12.10 (Windows; Microsoft Windows 10 x64)";

    public int ConnectTimeoutMilliseconds { get; init; } = 5_000;

    public int IoTimeoutMilliseconds { get; init; } = 10_000;

    /// <summary>Audio stream key (SETUP <c>shk</c>); a random 32-byte key is generated when null.</summary>
    public byte[]? AudioKey { get; init; }

    public bool UseAlac { get; init; } = true;

    public int LatencyMin { get; init; } = 11_025;

    public int LatencyMax { get; init; } = 88_200;

    /// <summary>
    /// Requested output latency in milliseconds, used when <see cref="LatencyMin"/> and
    /// <see cref="LatencyMax"/> are not set to the same explicit frame count. 120 ms matches the
    /// reference sender's default and keeps the receiver buffer small enough for responsive control.
    /// </summary>
    public int LatencyMilliseconds { get; init; } = 120;

    public uint Ssrc { get; init; } = 874_812_771;

    public string DeviceId { get; init; } = "AA:BB:CC:DD:EE:FF";

    /// <summary>
    /// Sends <c>POST /auth-setup</c> (33 bytes: 0x01 + Curve25519 public key) before SETUP.
    /// Only AirPort-class receivers with MFi-SAP encryption need it; HomePod answers 404.
    /// </summary>
    public bool SendAuthSetup { get; init; }

    /// <summary>Sends <c>OPTIONS *</c> before the handshake. The reference AP2 sender does not.</summary>
    public bool SendOptions { get; init; }

    /// <summary>Uses our own address in the <c>rtsp://</c> request URI (pyatv behaviour).</summary>
    public bool UseLocalRtspUri { get; init; } = true;

    /// <summary>Opens the HAP-encrypted event channel advertised by the phase-1 SETUP response.</summary>
    public bool EnableEventChannel { get; init; } = true;

    /// <summary>Skips RTSP <c>RECORD</c> when the receiver's phase-1 SETUP reply says <c>skipRecord</c>.</summary>
    public bool RespectSkipRecord { get; init; } = true;

    /// <summary>
    /// Requests PTP clocking instead of NTP. PTP is required by HomePod mini receivers: with
    /// <c>NTP</c> the session-level SETUP is answered but the following stream SETUP is silently
    /// dropped, while <c>PTP</c> completes the handshake (verified on HomePod mini, 2026-10-20).
    /// </summary>
    public bool TimingProtocolPtp { get; init; } = true;

    /// <summary>Sender name advertised in the phase-1 SETUP plist.</summary>
    public string Name { get; init; } = "Zilux2";

    /// <summary>
    /// HomePod 立体声对在 Bonjour TXT 记录里共享的 <c>gid</c>。非空时 phase-1 SETUP 会带同一个
    /// <c>groupUUID</c>，两只 HomePod 才会把这条流当成一组播（共享时间线、同步起播）；
    /// 单只设备或普通 AirPlay 2 接收端没有 gid，保持 null 即可。
    /// </summary>
    public string? GroupId { get; init; }
}

/// <summary>Result of the pairing phase: byte-stream cryptors for both directions.</summary>
internal sealed class Ap2PairingResult
{
    public required IFrameCryptor WriteCryptor { get; init; }

    public required IFrameCryptor ReadCryptor { get; init; }

    public byte[] SharedSecret { get; init; } = [];
}

/// <summary>
/// Performs the transient pairing exchange on the already-connected plaintext channel and returns
/// the cryptors that upgrade it. The real implementation delegates to
/// <c>Zilux2.AirPlay.Crypto.HapPairing.TransientAsync</c>; the loopback test injects a fake one.
/// </summary>
internal delegate Task<Ap2PairingResult> Ap2PairingHandler(HapEncryptedTransport channel, CancellationToken cancellationToken);

/// <summary>
/// AirPlay 2 audio connection, shaped like <see cref="RaopConnection"/> so the service can pick
/// either stack: <see cref="Connect"/> runs pairing (optional delegate) + encrypted OPTIONS/SETUP,
/// <see cref="BeginStreaming"/> sends RECORD and starts the <c>/feedback</c> keep-alive,
/// <see cref="SendAudioFrame"/> pushes encrypted AP2 audio packets over UDP, and
/// <see cref="SetVolume"/>/<see cref="Flush"/>/<see cref="Teardown"/> map to the matching RTSP calls.
/// </summary>
internal sealed class Ap2Connection : IDisposable
{
    public const int SampleRate = 44_100;

    public const int SamplesPerFrame = 352;

    private readonly HapEncryptedTransport _transport;
    private readonly Ap2Options _options;
    private readonly byte[] _audioKey;
    private readonly List<RtspResponse> _rtspHistory = [];
    private UdpClient? _audioSocket;
    private UdpClient? _controlSocket;
    private UdpClient? _timingSocket;
    private IAp2PtpMaster? _ptp;
    private Timer? _syncTimer;
    private Thread? _syncThread;

    /// <summary>
    /// Output latency in RTP frames. The play-session SETUP advertises it as
    /// <c>latencyMin</c>/<c>latencyMax</c>; receivers may override it in the reply. Audio RTP
    /// timestamps start at this value and the PTP/NTP sync packets subtract it to tell the
    /// receiver which frame it should be playing at the given master-clock instant.
    /// </summary>
    private uint _latencyFrames;

    /// <summary>NTP instant captured when streaming started (NTP timing mode only).</summary>
    private ulong _startNtp;

    private Ap2Feedback? _feedback;
    private string _sessionUri = string.Empty;
    private ushort _sequence;
    private uint _timestamp;
    private long _skippedPackets;
    private bool _streaming;
    private volatile bool _disposed;

    private readonly byte[] _sharedSecret;
    private readonly string _dacpId = Convert.ToHexString(RandomNumberGenerator.GetBytes(8));
    private readonly uint _activeRemote = BitConverter.ToUInt32(RandomNumberGenerator.GetBytes(4));
    private string _sessionUuid = Guid.NewGuid().ToString("D").ToUpperInvariant();
    private string _serverName = "AirTunes/980.77.2";
    private int _sessionIdValue;
    private string _timingProtocol = "NTP";

    /// <summary>
    /// True only when this session actually owns/locks a PTP master. When <see cref="Ap2SharedPtp"/>
    /// cannot provide one we must not advertise PTP (ClockID 0) and must run the NTP sync path.
    /// </summary>
    private bool _usingPtp;
    /// <summary>Stable PTP peer identity for this session (same ClockID must not move between IDs).</summary>
    private readonly string _timingPeerId = Guid.NewGuid().ToString("D");
    private readonly object _eventGate = new();
    private TcpClient? _eventClient;
    private HapSessionCrypt? _eventCryptor;
    private CancellationTokenSource? _eventCts;
    private volatile bool _eventChannelConnected;

    private Ap2Connection(HapEncryptedTransport transport, Ap2Target target, Ap2Options options, byte[] sharedSecret)
    {
        _transport = transport;
        _sharedSecret = sharedSecret;
        Target = target;
        _options = options;

        // Reference sender recipe (verified against HomePod OS 27): the SETUP "shk" and the audio
        // channel key are HKDF-SHA512(sharedSecret, "Events-Salt", "Events-Write-Encryption-Key", 32).
        // (The control/event channels derive their own keys from the same secret.)
        _audioKey = sharedSecret.Length >= 32
            ? HapKeyDerivation.DeriveChannelKeys(
                sharedSecret,
                "Events-Salt",
                "Events-Write-Encryption-Key",
                "Events-Read-Encryption-Key").WriteKey
            : options.AudioKey is { Length: 32 } fallback ? fallback.ToArray() : RandomNumberGenerator.GetBytes(32);

        // Output latency: explicit frame count wins, otherwise convert the millisecond request.
        _latencyFrames = options.LatencyMin > 0 && options.LatencyMin == options.LatencyMax
            ? (uint)options.LatencyMin
            : (uint)Math.Max(1, (long)Math.Max(0, options.LatencyMilliseconds) * SampleRate / 1000);
    }

    public Ap2Target Target { get; }

    public string? SessionId { get; private set; }

    public Ap2SetupResult? Setup { get; private set; }

    /// <summary>SETUP stream key ("shk") used for the audio channel.</summary>
    public byte[] AudioKey => _audioKey;

    // The AirPlay 2 RTP stream is keyed by the SDP/RTSP session id: receivers match
    // incoming audio packets by SSRC == session id (pyatv / airplay2-sender-cpp).
    public uint Ssrc => _sessionIdValue > 0 ? (uint)_sessionIdValue : _options.Ssrc;

    public ushort NextSequence => _sequence;

    public uint CurrentRtpTimestamp => _timestamp;

    public int PacketsSent { get; private set; }

    /// <summary>Audio slots skipped by the AirFlash-style schedule recovery (never put on the wire).</summary>
    public long SkippedPackets => Interlocked.Read(ref _skippedPackets);

    public bool IsStreaming => _streaming;

    public bool IsEncrypted => _transport.IsEncrypted;

    /// <summary>UDP port that receives AP2 audio packets (from the SETUP response).</summary>
    public int DeviceDataPort { get; private set; }

    /// <summary>UDP port that receives the sender's control packets (from the SETUP response).</summary>
    public int DeviceControlPort { get; private set; }

    /// <summary>SETUP 之后真正生效的接收端延迟（帧）：接收端回执的 latencyMin 优先。</summary>
    public int NegotiatedLatencyFrames => (int)_latencyFrames;

    /// <summary>TCP port of the HAP-encrypted event channel (phase-1 SETUP response).</summary>
    public int DeviceEventPort { get; private set; }

    /// <summary>True once the event channel was connected and HAP encryption enabled on it.</summary>
    public bool EventChannelConnected => _eventChannelConnected;

    /// <summary>
    /// 接收端主动回传的遥控命令（Siri 的「暂停 / 下一首」、iPhone 上的遥控器、HomePod 音量键）。
    /// <para>
    /// 两个入口都会汇到这里：SETUP 里登记的 controlPort 上的 <c>POST /command</c> UDP 包，
    /// 以及 HAP 加密事件通道里的 <c>POST /command</c>。事件在线程池线程上触发 —— 解析线程不能
    /// 等订阅方处理完，否则会卡住音频重传应答和事件通道读取；订阅方需要自己 marshal 回 UI 线程。
    /// </para>
    /// </summary>
    public event Action<AirPlayRemoteCommand>? RemoteCommand;

    /// <summary>
    /// 接收端回读的播放状态（<c>updateInfo</c>）。只是对账用的观察值，不是命令：
    /// 页面拿它校准进度/播放态，别拿它去驱动播放动作。
    /// </summary>
    public event Action<AirPlayPlaybackState>? PlaybackStateChanged;

    /// <summary>Clock protocol negotiated with the receiver ("NTP" or "PTP").</summary>
    public string TimingProtocol => _timingProtocol;

    /// <summary>Per-connection UUID advertised in the phase-1 SETUP plist.</summary>
    public string SessionUuid => _sessionUuid;

    /// <summary>uint32 session id used in the RTSP URI and as the stream connection id.</summary>
    public int SessionNumber => _sessionIdValue;

    public int LocalControlPort { get; private set; }

    public int LocalTimingPort { get; private set; }

    public int ControlPacketsReceived => _controlPackets;

    /// <summary>Number of audio retransmission requests (type 0x55) received on the control socket.</summary>
    public int ResendRequestsReceived => Volatile.Read(ref _resendRequests);

    /// <summary>Number of retransmission responses (type 0xD6) written back to the device.</summary>
    public int ResendResponsesSent => Volatile.Read(ref _resentPackets);

    /// <summary>Number of cached audio packets currently available for retransmission.</summary>
    public int AudioHistoryCount
    {
        get
        {
            lock (_audioHistoryGate)
            {
                return _audioHistory.Count(static entry => entry is not null);
            }
        }
    }

    public int TimingPacketsReceived => _timingPackets;

    public int FeedbackRequests => _feedback?.Count ?? 0;

    public int LastFeedbackStatus => _feedback?.LastStatus ?? 0;

    public string? LastError { get; private set; }

    public int LastTeardownStatus { get; private set; }

    public IReadOnlyList<RtspResponse> RtspHistory => _rtspHistory;

    /// <summary>
    /// Opens the control TCP connection, runs the optional pairing delegate (plaintext
    /// <c>/pair-setup</c>), upgrades the same socket to HAP frames, then performs OPTIONS + SETUP.
    /// </summary>
    public static Ap2Connection Connect(Ap2Target target, Ap2Options? options = null, Ap2PairingHandler? pairing = null)
    {
        ArgumentNullException.ThrowIfNull(target);
        options ??= new Ap2Options();

        var transport = HapEncryptedTransport.Connect(
            target.Host,
            target.Port,
            TimeSpan.FromMilliseconds(options.ConnectTimeoutMilliseconds));

        Ap2Connection? connection = null;
        try
        {
            byte[] sharedSecret = [];
            if (pairing is not null)
            {
                var pairingResult = pairing(transport, CancellationToken.None).GetAwaiter().GetResult();
                transport.EnableEncryption(pairingResult.WriteCryptor, pairingResult.ReadCryptor);
                sharedSecret = pairingResult.SharedSecret;
            }

            connection = new Ap2Connection(transport, target, options, sharedSecret);
            connection.Handshake();
            return connection;
        }
        catch
        {
            // A failed Handshake must release the PTP lease and the three UdpClients created before
            // the failure; disposing only the transport leaks them and keeps the receiver as a peer.
            if (connection is null)
            {
                transport.Dispose();
            }
            else
            {
                try { connection.Dispose(); }
                catch (Exception cleanup) { HostLog.Warn($"[airplay] AP2 cleanup after failed handshake: {cleanup.GetType().Name}: {cleanup.Message}"); }
            }

            throw;
        }
    }

    /// <summary>
    /// Gives the audio socket room to absorb a burst (a 1 s hiccup is ~125 packets of ~1.4 KB) and
    /// marks the payload DSCP EF, which most APs prioritise. Both are best-effort: a host that
    /// refuses the option still sends audio, only without the hint.
    /// </summary>
    private static void ConfigureAudioSocket(UdpClient socket)
    {
        try
        {
            socket.Client.SendBufferSize = 256 * 1024;
            socket.Client.ReceiveBufferSize = 64 * 1024;
        }
        catch (Exception ex)
        {
            HostLog.Warn($"[airplay] AP2 audio socket buffer: {ex.GetType().Name}: {ex.Message}");
        }

        try
        {
            // IP_TOS is 1 on Windows; SocketOptionName.TypeOfService maps to it on Unix.
            socket.Client.SetSocketOption(SocketOptionLevel.IP, SocketOptionName.TypeOfService, 0xB8);
        }
        catch (Exception ex)
        {
            HostLog.Info($"[airplay] AP2 audio socket TOS unavailable: {ex.GetType().Name}");
        }
    }

    private void Handshake()
    {
        // The receiver needs our local UDP ports before it answers SETUP.
        _controlSocket = new UdpClient(new IPEndPoint(IPAddress.Any, 0));
        LocalControlPort = ((IPEndPoint)_controlSocket.Client.LocalEndPoint!).Port;
        _timingSocket = new UdpClient(new IPEndPoint(IPAddress.Any, 0));
        LocalTimingPort = ((IPEndPoint)_timingSocket.Client.LocalEndPoint!).Port;
        _audioSocket = new UdpClient(new IPEndPoint(IPAddress.Any, 0));
        ConfigureAudioSocket(_audioSocket);
        // The RTP timestamp base is a random 32-bit value (reference sender); sync packets subtract
        // the negotiated latency to tell the receiver which frame is currently audible.
        _timestamp = BitConverter.ToUInt32(RandomNumberGenerator.GetBytes(4));
        _sequence = 0;
        _sessionIdValue = Random.Shared.Next(1, int.MaxValue);

        if (_options.SendOptions)
        {
            var optionsResponse = _transport.Send("OPTIONS", "*", CommonHeaders());
            _rtspHistory.Add(optionsResponse);
            if (optionsResponse.StatusCode != 200)
            {
                throw new InvalidOperationException(
                    $"AirPlay 2 OPTIONS was rejected: {optionsResponse.Describe()}");
            }

            _serverName = optionsResponse.Header("Server") ?? _serverName;
        }
        else
        {
            HostLog.Info("[airplay] AP2 skipping OPTIONS (reference sender goes straight to GET /info)");
        }

        TryGetInfo();

        var localAddress = ResolveLocalAddress(Target.Host);
        var sessionUriHost = _options.UseLocalRtspUri ? localAddress : Target.Host;
        _sessionUri = $"rtsp://{sessionUriHost}/{_sessionIdValue}";

        // PTP: the sender is the PTP grandmaster; the receiver locks its audio clock to our
        // Sync/Follow_Up/Announce packets on UDP 319/320. The master must be running before
        // SETUP#1 so its clock identity can be advertised in timingPeerInfo.ClockID.
        // The master is process-wide (UDP 319/320 can only be bound once): the first connection
        // starts it and later connections only register their receiver as an extra peer, so all
        // receivers share one clock identity and one media timeline.
        if (_options.TimingProtocolPtp)
        {
            _ptp = Ap2SharedPtp.Acquire(localAddress, [Target.Host]);
            if (_ptp is null)
            {
                // Never advertise a PTP session with ClockID 0: receivers accept the SETUP but stay
                // silent. Fall back to the NTP timing path (SETUP carries timingPort, sync is 20 B).
                HostLog.Warn("[airplay] PTP master unavailable; falling back to NTP timing for this session");
            }
        }

        _usingPtp = _options.TimingProtocolPtp && _ptp is not null;

        SendAuthSetup();

        // Phase 1: connection-level SETUP (no "streams"); the receiver replies with an eventPort.
        _timingProtocol = _usingPtp ? "PTP" : "NTP";
        var sessionBody = Ap2Setup.BuildSessionBody(new Ap2SessionSetupOptions
        {
            DeviceId = _options.DeviceId,
            MacAddress = _options.DeviceId,
            SessionUuid = _sessionUuid,
            TimingPort = LocalTimingPort,
            TimingProtocol = _timingProtocol,
            Name = _options.Name,
            TimingPeerId = _usingPtp ? _timingPeerId : null,
            TimingPeerClockId = _usingPtp ? (_ptp?.ClockId ?? 0) : 0,
            TimingPeerAddresses = _usingPtp
                ? Ap2SharedPtp.CurrentEndpoints(localAddress)
                : null,
            // 立体声对：两只 HomePod 在 Bonjour TXT 里带同一个 gid，phase-1 SETUP 的 groupUUID 必须
            // 与它一致，接收端才会把两只当成一组（同一个时间线、同一份音量）。
            // "groupContainsGroupLeader" 对一对一发送端恒为 false（airflash session.rs:290,294）；
            // 单只设备没有 gid，GroupUuid 留空，行为与以前完全一致。
            GroupUuid = string.IsNullOrEmpty(_options.GroupId) ? null : _options.GroupId,
            GroupContainsGroupLeader = false,
        });

        var sessionHeaders = CommonHeaders("SETUP");
        sessionHeaders.Add(new KeyValuePair<string, string>("Content-Type", Ap2Setup.ContentType));
        var sessionResponse = _transport.Send(
            "SETUP",
            _sessionUri,
            sessionHeaders,
            sessionBody);
        _rtspHistory.Add(sessionResponse);
        if (sessionResponse.StatusCode != 200)
        {
            throw new InvalidOperationException(
                $"AirPlay 2 session SETUP was rejected: {sessionResponse.Describe()} body={Convert.ToHexString(sessionResponse.Body)}");
        }

        var sessionSetup = Ap2Setup.ParseResponse(sessionResponse.Body);
        DeviceEventPort = sessionSetup.EventPort;

        if (_options.EnableEventChannel && DeviceEventPort > 0)
        {
            ConnectEventChannel(DeviceEventPort);
        }

        // PTP mode: the receiver participates in the gPTP domain we host. The shared PTP master
        // only needs the receiver addresses (it must NOT send Sync to our own address); the RTSP
        // SETPEERS body, on the other hand, lists every active receiver followed by our local
        // address so each device knows the full gPTP endpoint set (multi-device delivery).
        if (_usingPtp)
        {
            _ptp?.SetPeers([Target.Host]);
            var activeEndpoints = Ap2SharedPtp.CurrentEndpoints(localAddress);
            SendSetPeers(activeEndpoints);
            HostLog.Info(
                $"[airplay] AP2 PTP shared: clock=0x{(Ap2SharedPtp.ClockId):X16} " +
                $"peers={Ap2SharedPtp.CurrentPeers().Count} refs={Ap2SharedPtp.ReferenceCount} " +
                $"setpeers=[{string.Join(", ", activeEndpoints)}]");
        }

        // The reference sender sends RECORD *before* the play-session SETUP and only sends
        // SETUP#2 once RECORD has been acknowledged. It does not wait for event-channel traffic.
        // HomePod-class receivers answer the session SETUP with skipRecord=true, which means the
        // Apple sender skips RECORD entirely for this connection; honour it so the receiver's
        // RECORD state stays clean before the play-session SETUP.
        if (!(sessionSetup.SkipRecord && _options.RespectSkipRecord))
        {
            var recordResponse = _transport.Send("RECORD", _sessionUri, CommonHeaders("RECORD"));
            _rtspHistory.Add(recordResponse);
            if (recordResponse.StatusCode != 200)
            {
                throw new InvalidOperationException(
                    $"AirPlay 2 RECORD was rejected: {recordResponse.Describe()} body={Convert.ToHexString(recordResponse.Body)}");
            }
        }

        // The play-session FLUSH immediately follows RECORD with the same RTP mapping headers; the
        // receiver uses it to discard buffered frames and start the timeline at our first packet.
        SendFlushWithRtpInfo();

        // Phase 2: play-session SETUP; root plist contains only "streams".
        var streamBody = Ap2Setup.BuildStreamBody(new Ap2SetupOptions
        {
            AudioKey = _audioKey,
            ControlPort = LocalControlPort,
            TimingPort = LocalTimingPort,
            LatencyMin = (int)_latencyFrames,
            LatencyMax = (int)_latencyFrames,
            UseAlac = _options.UseAlac,
            SampleRate = SampleRate,
            CompressionType = _options.UseAlac ? Ap2Setup.AlacCompressionType : Ap2Setup.PcmCompressionType,
            DeviceId = _options.DeviceId,
            SessionId = _sessionIdValue,
        });

        var setupHeaders = CommonHeaders("SETUP");
        setupHeaders.Add(new KeyValuePair<string, string>("Content-Type", Ap2Setup.ContentType));
        var setupResponse = _transport.Send("SETUP", _sessionUri, setupHeaders, streamBody);
        _rtspHistory.Add(setupResponse);
        if (setupResponse.StatusCode != 200)
        {
            throw new InvalidOperationException(
                $"AirPlay 2 SETUP was rejected: {setupResponse.Describe()} body={Convert.ToHexString(setupResponse.Body)}");
        }

        Setup = Ap2Setup.ParseResponse(setupResponse.Body);
        var sessionHeader = setupResponse.Header("Session");
        SessionId = sessionHeader is null ? null : sessionHeader.Split(';')[0].Trim();

        var stream = Setup.Streams.Count > 0 ? Setup.Streams[0] : null;
        // The receiver is allowed to override latencyMin. Take its value when it looks sane: the
        // sync packets subtract this from the newest RTP timestamp, so a stale number would anchor
        // the playout clock at a latency the receiver is not using - the whole stream then plays
        // early or late by the difference. (airflash treats the reply as authoritative too.)
        if (stream is { LatencyFrames: > 0 } negotiated && negotiated.LatencyFrames <= SampleRate * 10)
        {
            if ((uint)negotiated.LatencyFrames != _latencyFrames)
            {
                HostLog.Info(
                    $"[airplay] AP2 latency negotiated: requested={_latencyFrames} frames " +
                    $"({_latencyFrames * 1000.0 / SampleRate:F0}ms) receiver={negotiated.LatencyFrames} frames " +
                    $"({negotiated.LatencyFrames * 1000.0 / SampleRate:F0}ms)");
            }

            _latencyFrames = (uint)negotiated.LatencyFrames;
        }

        DeviceDataPort = stream is { DataPort: > 0 } ? stream.DataPort : Setup.ServicePort;
        DeviceControlPort = stream is { ControlPort: > 0 } ? stream.ControlPort : Setup.ControlPort;
        if (DeviceDataPort <= 0)
        {
            throw new InvalidOperationException(
                $"AirPlay 2 SETUP response did not expose an audio port. Body={Convert.ToHexString(setupResponse.Body)}");
        }

        _audioSocket.Connect(Target.Host, DeviceDataPort);
        _ = Task.Run(() => DrainUdp(_controlSocket, isTiming: false));
        _ = Task.Run(() => DrainUdp(_timingSocket, isTiming: true));
    }

    /// <summary>Best-effort <c>GET /info</c>; some receivers expect it before a stream SETUP.</summary>
    private void TryGetInfo()
    {
        try
        {
            var response = _transport.Send("GET", "/info", CommonHeaders());
            _rtspHistory.Add(response);
            HostLog.Info($"[airplay] AP2 GET /info -> {response.StatusCode} ({response.Body.Length} bytes)");
        }
        catch (Exception ex)
        {
            HostLog.Warn($"[airplay] AP2 GET /info failed: {ex.GetType().Name}: {ex.Message}");
        }
    }

    /// <summary>
    /// Opens the HAP-encrypted event channel the receiver announced in the phase-1 SETUP response.
    /// pyatv pins the event direction: client output = Events-Read key, client input = Events-Write key.
    /// This is optional for audio playback: connect/retry in the background so an unreachable event
    /// port cannot hold the audio SETUP/RECORD sequence hostage (previously up to 27.5 s).
    /// </summary>
    private void ConnectEventChannel(int eventPort)
    {
        if (_sharedSecret.Length < 32)
        {
            HostLog.Warn("[airplay] AP2 event channel skipped: no pairing shared secret available.");
            return;
        }

        var cts = new CancellationTokenSource();
        lock (_eventGate)
        {
            if (_disposed)
            {
                cts.Dispose();
                return;
            }
            _eventCts?.Cancel();
            _eventCts = cts;
        }

        _ = Task.Run(async () =>
        {
            try
            {
                await ConnectEventChannelLoopAsync(eventPort, cts.Token).ConfigureAwait(false);
            }
            finally
            {
                lock (_eventGate)
                {
                    if (ReferenceEquals(_eventCts, cts))
                    {
                        _eventCts = null;
                    }
                }
                cts.Dispose();
            }
        });
    }

    private async Task ConnectEventChannelLoopAsync(int eventPort, CancellationToken token)
    {
        Exception? last = null;
        for (var attempt = 1; attempt <= 5 && !token.IsCancellationRequested; attempt++)
        {
            TcpClient? client = null;
            bool handedOff = false;
            try
            {
                client = new TcpClient { NoDelay = true };
                using (var connectCts = CancellationTokenSource.CreateLinkedTokenSource(token))
                {
                    connectCts.CancelAfter(TimeSpan.FromMilliseconds(_options.ConnectTimeoutMilliseconds));
                    try
                    {
                        await client.ConnectAsync(Target.Host, eventPort, connectCts.Token).ConfigureAwait(false);
                    }
                    catch (OperationCanceledException) when (!token.IsCancellationRequested)
                    {
                        throw new TimeoutException("event channel connect timed out");
                    }
                }
                token.ThrowIfCancellationRequested();

                var (eventWriteKey, eventReadKey) = HapKeyDerivation.DeriveChannelKeys(
                    _sharedSecret,
                    "Events-Salt",
                    "Events-Read-Encryption-Key",
                    "Events-Write-Encryption-Key");
                var cryptor = new HapSessionCrypt(eventWriteKey, eventReadKey);
                var stream = client.GetStream();

                lock (_eventGate)
                {
                    if (_disposed || token.IsCancellationRequested)
                    {
                        return;
                    }
                    _eventClient = client;
                    _eventCryptor = cryptor;
                    _eventChannelConnected = true;
                }
                handedOff = true;
                _ = Task.Run(() => EventChannelLoop(client, stream, cryptor));
                HostLog.Info($"[airplay] AP2 event channel connected on {Target.Host}:{eventPort} (attempt {attempt})");
                return;
            }
            catch (OperationCanceledException) when (token.IsCancellationRequested)
            {
                return;
            }
            catch (Exception ex)
            {
                last = ex;
                if (token.IsCancellationRequested)
                {
                    return;
                }
                try
                {
                    await Task.Delay(500, token).ConfigureAwait(false);
                }
                catch (OperationCanceledException)
                {
                    return;
                }
            }
            finally
            {
                // 成功交接给 EventChannelLoop 后由 Dispose 关闭；失败/取消的尝试立即释放，
                // 避免登录失败后的半开 TcpClient 泄漏。
                if (!handedOff)
                {
                    try { client?.Dispose(); }
                    catch { /* best effort */ }
                }
            }
        }

        if (!token.IsCancellationRequested)
        {
            HostLog.Warn($"[airplay] AP2 event channel connect failed: {last?.GetType().Name}: {last?.Message}");
        }
    }

    private void EventChannelLoop(TcpClient client, NetworkStream stream, HapSessionCrypt cryptor)
    {
        var pending = new List<byte>(4096);
        var readBuffer = new byte[4096];
        try
        {
            while (!_disposed)
            {
                var read = stream.Read(readBuffer, 0, readBuffer.Length);
                if (read <= 0)
                {
                    return;
                }

                var plain = cryptor.Decrypt(readBuffer.AsSpan(0, read));
                if (plain.Length == 0)
                {
                    continue;
                }

                pending.AddRange(plain);
                ProcessEventRequests(stream, cryptor, pending);
            }
        }
        catch (Exception ex) when (ex is IOException or ObjectDisposedException or SocketException
                                       or System.Security.Cryptography.CryptographicException)
        {
            HostLog.Warn($"[airplay] AP2 event channel ended: {ex.GetType().Name}");
        }
        finally
        {
            // 通道对端关闭或读循环异常退出时清掉连接标记，避免状态永远停在"已连接"。
            lock (_eventGate)
            {
                if (ReferenceEquals(_eventClient, client))
                {
                    _eventClient = null;
                    _eventCryptor = null;
                    _eventChannelConnected = false;
                }
            }
        }
    }

    private void ProcessEventRequests(NetworkStream stream, HapSessionCrypt cryptor, List<byte> pending)
    {
        while (true)
        {
            var headEnd = FindHeaderEnd(pending);
            if (headEnd < 0)
            {
                return;
            }

            var head = Encoding.ASCII.GetString(pending.GetRange(0, headEnd).ToArray());
            var contentLength = 0;
            var cseq = "0";
            foreach (var line in head.Split("\r\n"))
            {
                var colon = line.IndexOf(':');
                if (colon <= 0)
                {
                    continue;
                }

                var key = line[..colon].Trim();
                var value = line[(colon + 1)..].Trim();
                if (key.Equals("Content-Length", StringComparison.OrdinalIgnoreCase) &&
                    int.TryParse(value, NumberStyles.Integer, CultureInfo.InvariantCulture, out var parsed))
                {
                    contentLength = parsed;
                }
                else if (key.Equals("CSeq", StringComparison.OrdinalIgnoreCase))
                {
                    cseq = value;
                }
            }

            var total = headEnd + 4 + contentLength;
            if (pending.Count < total)
            {
                return;
            }

            var firstLine = head.Split("\r\n")[0];
            HostLog.Info($"[airplay] AP2 event request: {firstLine} (CSeq={cseq})");

            var response =
                $"RTSP/1.0 200 OK\r\nServer: {_serverName}\r\nCSeq: {cseq}\r\n\r\n";
            var encrypted = cryptor.Encrypt(Encoding.ASCII.GetBytes(response));
            lock (stream)
            {
                stream.Write(encrypted, 0, encrypted.Length);
                stream.Flush();
            }

            // 先回 200 再解析命令：接收端只关心命令是否送达，plist 解不开也不能把它拖进重发或超时；
            // body 是 HAP 解密后的明文 plist（rtp.c 的 /command 与事件通道同一种编码）。
            if (firstLine.Contains("/command", StringComparison.OrdinalIgnoreCase) ||
                firstLine.Contains("/event", StringComparison.OrdinalIgnoreCase))
            {
                TryHandleEventCommand(pending, headEnd, contentLength, cseq);
            }

            pending.RemoveRange(0, total);
        }
    }

    private static int FindHeaderEnd(List<byte> buffer)
    {
        for (var i = 0; i + 3 < buffer.Count; i++)
        {
            if (buffer[i] == (byte)'\r' && buffer[i + 1] == (byte)'\n' &&
                buffer[i + 2] == (byte)'\r' && buffer[i + 3] == (byte)'\n')
            {
                return i;
            }
        }

        return -1;
    }

    /// <summary>
    /// Byte[] 版本给 UDP 上的 <c>POST /command</c> 用（包已经是完整的一帧，不需要 List 缓冲）。
    /// 返回 <c>\r\n\r\n</c> 里第一个 <c>\r</c> 的下标；找不到返回 -1。
    /// </summary>
    private static int FindHeaderEnd(ReadOnlySpan<byte> buffer)
    {
        for (var i = 0; i + 3 < buffer.Length; i++)
        {
            if (buffer[i] == (byte)'\r' && buffer[i + 1] == (byte)'\n' &&
                buffer[i + 2] == (byte)'\r' && buffer[i + 3] == (byte)'\n')
            {
                return i;
            }
        }

        return -1;
    }

    /// <summary>
    /// Sends <c>POST /auth-setup</c>: one byte (0x01 = unencrypted MFi-SAP) followed by a
    /// Curve25519 public key. AirPlay 2 receivers require this step before accepting SETUP;
    /// the 200 response carries an MFi certificate chain that audio-only senders can ignore.
    /// </summary>
    private void SendAuthSetup()
    {
        if (!_options.SendAuthSetup)
        {
            return;
        }

        var (_, publicKey) = X25519.GenerateKeyPair();
        var body = new byte[33];
        body[0] = 0x01;
        publicKey.CopyTo(body, 1);

        var headers = CommonHeaders();
        headers.Add(new KeyValuePair<string, string>("Content-Type", "application/octet-stream"));
        var response = _transport.Send("POST", "/auth-setup", headers, body);
        _rtspHistory.Add(response);
        if (response.StatusCode != 200)
        {
            HostLog.Warn(
                $"[airplay] AP2 /auth-setup returned {response.StatusCode} {response.Reason}; continuing.");
        }
    }

    /// <summary>
    /// Marks the session as streaming and starts the 2-second <c>/feedback</c> keep-alive.
    /// RECORD is already sent by <see cref="Handshake"/> (before the play-session SETUP), matching
    /// the reference sender recipe; receivers tear the session down after ~30 s without feedback.
    /// </summary>
    public void BeginStreaming()
    {
        ObjectDisposedException.ThrowIf(_disposed, this);
        if (_streaming)
        {
            return;
        }

        if (_audioSocket is null || string.IsNullOrEmpty(_sessionUri))
        {
            throw new InvalidOperationException("AirPlay 2 connection is not handshaked.");
        }

        _streaming = true;
        _feedback = new Ap2Feedback(_transport, userAgent: _options.UserAgent);
        _feedback.Start();

        // The playout timeline starts at our first sync. In PTP mode the sync packet carries the
        // grandmaster clock sample directly (the receiver is the slave); in NTP mode the packet
        // carries an NTP instant anchored once at stream start plus framesSent.
        _startNtp = NtpNow();
        SendSyncPacket(first: true);
        // PTP grandmaster sends Sync every 125 ms (8 packets/s, the AirPlay 2 cadence); the old
        // 100 ms drifted against the master's own Sync interval.
        var syncPeriod = _usingPtp ? 125 : 1_000;
        // A dedicated thread keeps the sync cadence: a ThreadPool timer is routinely 20-150 ms
        // late under load, and every late 0xD7 re-anchors the receiver's playout clock, which is
        // audible as a periodic skip.
        _syncThread = new Thread(() => SyncLoop(syncPeriod))
        {
            IsBackground = true,
            Name = "airplay-sync",
            Priority = ThreadPriority.AboveNormal,
        };
        _syncThread.Start();
        HostLog.Info(
            $"[airplay] AP2 streaming: latency={_latencyFrames} frames, timing={_timingProtocol}, " +
            $"ptpMaster={(_ptp is null ? "off" : $"clock=0x{_ptp.ClockId:X16}")}, sync={syncPeriod}ms");
    }

    /// <summary>
    /// Builds and sends one AP2 sync packet over the local control socket. PTP mode uses the
    /// 28-byte variant (0xD7, raw Unix-epoch nanoseconds + PTP clock id); NTP mode uses the
    /// 20-byte variant (0xD4).
    /// </summary>
    private void SyncLoop(int periodMilliseconds)
    {
        var periodTicks = Stopwatch.Frequency * (periodMilliseconds / 1000.0);
        var next = Stopwatch.GetTimestamp();
        while (!_disposed && _streaming)
        {
            SendSyncPacket(first: false);

            next += (long)periodTicks;
            var now = Stopwatch.GetTimestamp();
            if (next < now)
            {
                // Fell behind by more than a period (suspend/resume): restart the cadence instead
                // of firing a burst of catch-up syncs.
                next = now + (long)periodTicks;
            }

            while (!_disposed && _streaming && Stopwatch.GetTimestamp() < next)
            {
                Thread.Sleep(1);
            }
        }
    }

    private void SendSyncPacket(bool first)
    {
        if (_disposed || _controlSocket is null || DeviceControlPort <= 0)
        {
            return;
        }

        try
        {
            // Anchor on the newest packet actually handed to the socket. An elapsed-time estimate
            // runs ahead of the send position after a jitter-buffer hold, and the receiver answers
            // a mapping that points past its buffer by rewinding - audible as a periodic repeat.
            var rtpTimestamp = _timestamp - SamplesPerFrame;
            byte[] packet;
            if (_usingPtp)
            {
                var nowNs = _ptp?.NowNs ?? Ap2Sync.WallClockUnixNanoseconds();
                var clockId = _ptp?.ClockId ?? 0;
                packet = Ap2Sync.BuildPtp(first, _latencyFrames, rtpTimestamp, nowNs, clockId);
            }
            else
            {
                var framesSent = (uint)(PacketsSent * SamplesPerFrame);
                var ntp = _startNtp + ((ulong)framesSent << 32) / SampleRate;
                packet = Ap2Sync.BuildNtp(first, _latencyFrames, rtpTimestamp, ntp);
            }

            _ = _controlSocket.Send(packet, packet.Length, Target.Host, DeviceControlPort);
        }
        catch (Exception ex) when (ex is SocketException or ObjectDisposedException)
        {
            // A dropped sync packet is not fatal: the next tick repeats the mapping.
        }
    }

    /// <summary>Current UTC time in 64-bit NTP format (seconds since 1900 + 2^32 fraction).</summary>
    private static ulong NtpNow()
    {
        const long ntpEpochTicks = 599_264_352_000_000_000L; // 1900-01-01T00:00:00Z
        var elapsedTicks = DateTime.UtcNow.Ticks - ntpEpochTicks;
        var microseconds = (ulong)(elapsedTicks / 10);
        var seconds = microseconds / 1_000_000UL;
        var fraction = microseconds % 1_000_000UL * 4_294_967_296UL / 1_000_000UL;
        return (seconds << 32) | fraction;
    }

    /// <summary>
    /// Sends the PTP <c>SETPEERS</c> RTSP request (plist array of peer addresses) so the receiver
    /// knows which endpoints belong to the gPTP domain. Best effort: some receivers ignore it.
    /// </summary>
    private void SendSetPeers(IReadOnlyList<string> peers)
    {
        try
        {
            var body = Bplist.Encode(peers.Cast<object?>().ToArray());
            var headers = CommonHeaders();
            headers.Add(new KeyValuePair<string, string>("Content-Type", Ap2Setup.ContentType));
            var response = _transport.Send("SETPEERS", _sessionUri, headers, body);
            _rtspHistory.Add(response);
            HostLog.Info($"[airplay] AP2 SETPEERS -> {response.StatusCode} {response.Reason}");
        }
        catch (Exception ex)
        {
            HostLog.Warn($"[airplay] AP2 SETPEERS failed: {ex.GetType().Name}: {ex.Message}");
        }
    }

    /// <summary>Sends <c>FLUSH</c> with the RTP mapping headers used by the reference sender.</summary>
    private void SendFlushWithRtpInfo()
    {
        try
        {
            var headers = CommonHeaders();
            headers.Add(new KeyValuePair<string, string>("Range", "npt=0-"));
            headers.Add(new KeyValuePair<string, string>(
                "RTP-Info",
                $"seq={_sequence};rtptime={_timestamp}"));
            var response = _transport.Send("FLUSH", _sessionUri, headers);
            _rtspHistory.Add(response);
            if (response.StatusCode != 200)
            {
                HostLog.Warn($"[airplay] AP2 FLUSH after RECORD returned {response.StatusCode} {response.Reason}");
            }
        }
        catch (Exception ex)
        {
            HostLog.Warn($"[airplay] AP2 FLUSH after RECORD failed: {ex.GetType().Name}: {ex.Message}");
        }
    }

    /// <summary>Encrypts and sends one audio payload; returns false when it was not accepted.</summary>
    public bool SendAudioFrame(ReadOnlySpan<byte> alacPayload)
    {
        if (_disposed || !_streaming || _audioSocket is null)
        {
            return false;
        }

        if (alacPayload.Length is 0 or > Ap2AudioPacket.MaxPayloadBytes)
        {
            LastError = $"invalid audio payload length {alacPayload.Length}";
            return false;
        }

        try
        {
            var packet = Ap2AudioPacket.Build(
                _sequence,
                _timestamp,
                Ssrc,
                _audioKey,
                alacPayload,
                firstPacket: PacketsSent == 0);
            _audioSocket.Send(packet, packet.Length);
            lock (_audioHistoryGate)
            {
                _audioHistory[_sequence & (ResendHistorySize - 1)] = packet;
            }

            _sequence++;
            _timestamp += SamplesPerFrame;
            PacketsSent++;
            if (PacketsSent % 500 == 0)
            {
                HostLog.Info(
                    $"[airplay] AP2 audio packets={PacketsSent} resendRequests={Volatile.Read(ref _resendRequests)} "
                    + $"resentPackets={Volatile.Read(ref _resentPackets)} missingResends={Volatile.Read(ref _missingResendPackets)}");
            }

            return true;
        }
        catch (Exception ex) when (ex is SocketException or IOException or ObjectDisposedException)
        {
            LastError = $"{ex.GetType().Name}: {ex.Message}";
            return false;
        }
    }

    /// <summary>
    /// Advances the RTP timeline past <paramref name="packets"/> audio slots that are never put on
    /// the wire. The receiver keys audio by ssrtp (seq + rtptime), so both have to move as if the
    /// packets had been sent; the next real packet then carries the audio that belongs to "now"
    /// instead of stale audio, which is what keeps the receiver buffer from growing after a stall.
    /// Safe with the per-packet random nonce (no keystream continuity to preserve).
    /// </summary>
    public void SkipAudioFrames(int packets)
    {
        if (_disposed || !_streaming || packets <= 0)
        {
            return;
        }

        lock (_audioHistoryGate)
        {
            _sequence = unchecked((ushort)(_sequence + packets));
            _timestamp = unchecked(_timestamp + (uint)(SamplesPerFrame * packets));
        }

        Interlocked.Add(ref _skippedPackets, packets);
    }

    /// <summary>Volume in percent (0..100); 0 is a hard mute (-144 dB), matching RAOP conventions.</summary>
    public void SetVolume(int percent)
    {
        ObjectDisposedException.ThrowIf(_disposed, this);
        percent = Math.Clamp(percent, 0, 100);
        var decibels = percent == 0 ? -144.0 : Math.Max(-144.0, -30.0 * (100 - percent) / 100.0);
        var body = Encoding.UTF8.GetBytes(
            $"volume: {decibels.ToString("N6", CultureInfo.InvariantCulture)}\r\n");

        var headers = new List<KeyValuePair<string, string>>(3)
        {
            new("Content-Type", "text/parameters"),
            new("User-Agent", _options.UserAgent),
        };

        if (!string.IsNullOrEmpty(SessionId))
        {
            headers.Add(new KeyValuePair<string, string>("Session", SessionId!));
        }

        var response = _transport.Send("SET_PARAMETER", _sessionUri, headers, body);
        _rtspHistory.Add(response);
        if (response.StatusCode != 200)
        {
            throw new InvalidOperationException($"AirPlay 2 SET_PARAMETER (volume) was rejected: {response.Describe()}");
        }
    }

    /// <summary>FLUSH drops everything the receiver has buffered for this session.</summary>
    public void Flush()
    {
        ObjectDisposedException.ThrowIf(_disposed, this);
        var headers = CommonHeaders();
        if (!string.IsNullOrEmpty(SessionId))
        {
            headers.Add(new KeyValuePair<string, string>("Session", SessionId!));
        }

        headers.Add(new KeyValuePair<string, string>(
            "RTP-Info",
            $"seq={_sequence};rtptime={_timestamp}"));

        var response = _transport.Send("FLUSH", _sessionUri, headers);
        _rtspHistory.Add(response);
    }

    /// <summary>
    /// Publishes now-playing metadata as a DMAP body. AirPlay 2 receivers treat this as a
    /// session-level attribution update; a rejection must never disturb the audio stream.
    /// </summary>
    public void SetMetadata(AirPlayTrackMetadata metadata)
    {
        if (_disposed || _sessionUri.Length == 0 || !metadata.HasTrack)
        {
            return;
        }

        try
        {
            SendSessionParameter("application/x-dmap-tagged", DmapMetadata.Encode(metadata), includeRtpInfo: true);
        }
        catch (Exception ex)
        {
            HostLog.Warn($"[airplay] AP2 metadata failed: {ex.GetType().Name}: {ex.Message}");
        }
    }

    /// <summary>Publishes the playhead so the receiver can render a progress bar.</summary>
    public void SetProgress(TimeSpan position, TimeSpan duration)
    {
        if (_disposed || _sessionUri.Length == 0)
        {
            return;
        }

        try
        {
            SendSessionParameter("text/parameters", DmapMetadata.EncodeProgress(position, duration));
        }
        catch (Exception ex)
        {
            HostLog.Warn($"[airplay] AP2 progress failed: {ex.GetType().Name}: {ex.Message}");
        }
    }

    /// <summary>Publishes cover art; AirPlay 2 receivers accept a plain <c>image/jpeg</c> body.</summary>
    public void SetArtwork(byte[] jpeg)
    {
        if (_disposed || _sessionUri.Length == 0 || jpeg.Length == 0)
        {
            return;
        }

        try
        {
            SendSessionParameter("image/jpeg", jpeg, includeRtpInfo: true);
        }
        catch (Exception ex)
        {
            HostLog.Warn($"[airplay] AP2 artwork failed: {ex.GetType().Name}: {ex.Message}");
        }
    }

    public AirPlayConnectionSnapshot Snapshot() => new()
    {
        Available = true,
        Encrypted = IsEncrypted,
        TimingProtocol = TimingProtocol,
        PacketsSent = PacketsSent,
        ControlPacketsReceived = ControlPacketsReceived,
        ResendRequests = ResendRequestsReceived,
        ResendResponses = ResendResponsesSent,
        AudioHistoryCount = AudioHistoryCount,
        FeedbackRequests = FeedbackRequests,
        LastFeedbackStatus = LastFeedbackStatus,
        LastTeardownStatus = LastTeardownStatus,
        LastError = LastError,
    };

    private void SendSessionParameter(string contentType, byte[] body, bool includeRtpInfo = false)
    {
        var headers = CommonHeaders();
        if (!string.IsNullOrEmpty(SessionId))
        {
            headers.Add(new KeyValuePair<string, string>("Session", SessionId!));
        }

        if (includeRtpInfo)
        {
            headers.Add(new KeyValuePair<string, string>(
                "RTP-Info",
                string.Create(CultureInfo.InvariantCulture, $"seq={_sequence};rtptime={_timestamp}")));
        }

        headers.Add(new KeyValuePair<string, string>("Content-Type", contentType));
        var response = _transport.Send("SET_PARAMETER", _sessionUri, headers, body);
        _rtspHistory.Add(response);
        if (response.StatusCode != 200)
        {
            HostLog.Warn($"[airplay] AP2 SET_PARAMETER ({contentType}) rejected: {response.Describe()}");
        }
    }

    /// <summary>Best-effort TEARDOWN; never throws so it is safe from Dispose paths.</summary>
    public void Teardown()
    {
        if (_disposed)
        {
            return;
        }

        _streaming = false;
        // Stop the 0xD7 sync timer as well: leaving it running after TEARDOWN keeps a receiver's
        // clock mapped to a session that no longer exists (and fires during Dispose).
        _syncTimer?.Change(Timeout.Infinite, Timeout.Infinite);
        var syncThread = _syncThread;
        _syncThread = null;
        if (syncThread is not null && syncThread != Thread.CurrentThread)
        {
            try { syncThread.Join(TimeSpan.FromSeconds(1)); }
            catch (Exception ex) { HostLog.Warn($"[airplay] sync thread join failed: {ex.GetType().Name}: {ex.Message}"); }
        }
        if (_feedback is not null)
        {
            _feedback.Stop();
            _feedback.Dispose();
            _feedback = null;
        }

        if (string.IsNullOrEmpty(_sessionUri))
        {
            return;
        }

        try
        {
            var headers = CommonHeaders();
            if (!string.IsNullOrEmpty(SessionId))
            {
                headers.Add(new KeyValuePair<string, string>("Session", SessionId!));
            }

            var response = _transport.Send("TEARDOWN", _sessionUri, headers);
            LastTeardownStatus = response.StatusCode;
            _rtspHistory.Add(response);
        }
        catch (Exception ex)
        {
            LastError = $"{ex.GetType().Name}: {ex.Message}";
        }
    }

    public void Dispose()
    {
        if (_disposed)
        {
            return;
        }

        Teardown();
        CancellationTokenSource? eventCts;
        TcpClient? eventClient;
        lock (_eventGate)
        {
            if (_disposed)
            {
                return;
            }
            _disposed = true;
            _eventChannelConnected = false;
            eventCts = _eventCts;
            _eventCts = null;
            eventClient = _eventClient;
            _eventClient = null;
            _eventCryptor = null;
        }

        // Wake the event-channel loop out of its blocking Read: closing the TcpClient makes the
        // NetworkStream throw, which the loop already treats as an orderly shutdown. Without this
        // the loop, its socket and its thread leak for the lifetime of the process. Cancelling the
        // CTS also aborts an in-flight ConnectAsync retry before it can publish a late connection.
        try { eventCts?.Cancel(); }
        catch (ObjectDisposedException) { /* already torn down */ }
        try { eventClient?.Close(); }
        catch (Exception ex) { HostLog.Warn($"[airplay] event channel close failed: {ex.GetType().Name}: {ex.Message}"); }
        try { eventClient?.Dispose(); }
        catch { /* best effort */ }
        // CTS 由 ConnectEventChannel 的后台任务在退出时释放；这里只取消，避免与仍在收尾的任务竞争。

        _syncTimer?.Dispose();
        _syncTimer = null;
        _feedback?.Dispose();
        _feedback = null;
        _ptp?.Dispose();
        _ptp = null;
        _audioSocket?.Dispose();
        _controlSocket?.Dispose();
        _timingSocket?.Dispose();
        _transport.Dispose();
    }

    /// <summary>
    /// Standard AP2 request headers (reference sender recipe): UA, DACP-ID, Active-Remote and
    /// Client-Instance are mandatory; SETUP additionally carries <c>X-Apple-StreamID: 1</c>.
    /// </summary>
    private List<KeyValuePair<string, string>> CommonHeaders(string? method = null)
    {
        var headers = new List<KeyValuePair<string, string>>(6)
        {
            new("User-Agent", _options.UserAgent),
            new("DACP-ID", _dacpId),
            new("Active-Remote", _activeRemote.ToString(CultureInfo.InvariantCulture)),
            new("Client-Instance", _dacpId),
            new("X-Apple-Client-Name", _options.Name),
        };

        if (string.Equals(method, "SETUP", StringComparison.OrdinalIgnoreCase))
        {
            headers.Add(new KeyValuePair<string, string>("X-Apple-StreamID", "1"));
        }

        return headers;
    }

    private static string ResolveLocalAddress(string host)
    {
        try
        {
            using var socket = new Socket(AddressFamily.InterNetwork, SocketType.Dgram, ProtocolType.Udp);
            socket.Connect(host, 9);
            return ((IPEndPoint)socket.LocalEndPoint!).Address.ToString();
        }
        catch
        {
            return "127.0.0.1";
        }
    }

    private const int ResendHistorySize = 1024;

    private const int MaxResendRequestCount = 64;

    private readonly byte[]?[] _audioHistory = new byte[]?[ResendHistorySize];

    private readonly object _audioHistoryGate = new();

    private int _controlPackets;

    private int _timingPackets;

    private int _resendRequests;

    private int _resentPackets;

    private int _missingResendPackets;

    private void DrainUdp(UdpClient socket, bool isTiming)
    {
        IPEndPoint? remote = new IPEndPoint(IPAddress.Any, 0);
        while (!_disposed)
        {
            try
            {
                var data = socket.Receive(ref remote);
                if (isTiming)
                {
                    _ = Interlocked.Increment(ref _timingPackets);
                    RespondTimingRequest(socket, data, remote);
                }
                else
                {
                    _ = Interlocked.Increment(ref _controlPackets);
                    HandleControlPacket(socket, data, remote);
                }
            }
            catch (Exception ex) when (ex is ObjectDisposedException or SocketException)
            {
                return;
            }
        }
    }

    /// <summary>
    /// Handles a RAOP/AP2 audio retransmission request (type 0x55) by replaying the cached packets
    /// as <c>0x80 0xD6 seq</c> + original packet, which removes the short gaps audible on Wi-Fi loss.
    /// </summary>
    private void HandleControlPacket(UdpClient socket, byte[] data, IPEndPoint remote)
    {
        // 接收端会把遥控命令回传到 SETUP 里登记的 controlPort：POST /command + bplist。
        // 这种包没有 RTP 标记，必须先于 0x80/0x55 判断分流，否则整条命令会被静默丢掉。
        if (IsRtspPostOverUdp(data))
        {
            HandleControlCommand(socket, data, remote);
            return;
        }

        if (data.Length < 8 || (data[0] & 0xC0) != 0x80 || (data[1] & 0x7F) != 0x55)
        {
            return;
        }

        var firstSequence = BinaryPrimitives.ReadUInt16BigEndian(data.AsSpan(4));
        var count = BinaryPrimitives.ReadUInt16BigEndian(data.AsSpan(6));
        if (count == 0)
        {
            return;
        }

        count = (ushort)Math.Min((int)count, MaxResendRequestCount);
        _ = Interlocked.Increment(ref _resendRequests);
        for (var i = 0; i < count; i++)
        {
            var sequence = (ushort)(firstSequence + i);
            byte[]? cached;
            lock (_audioHistoryGate)
            {
                cached = _audioHistory[sequence & (ResendHistorySize - 1)];
            }

            if (cached is null || cached.Length < 4)
            {
                _ = Interlocked.Increment(ref _missingResendPackets);
                continue;
            }

            // The history is a 1024-slot ring: a request for a packet older than the ring aliases a
            // newer entry. Replaying it would splice wrong audio into the receiver, so only answer
            // when the cached RTP header still carries the requested sequence number.
            if (BinaryPrimitives.ReadUInt16BigEndian(cached.AsSpan(2)) != sequence)
            {
                _ = Interlocked.Increment(ref _missingResendPackets);
                continue;
            }

            var response = new byte[4 + cached.Length];
            response[0] = 0x80;
            response[1] = 0xD6;
            BinaryPrimitives.WriteUInt16BigEndian(response.AsSpan(2), sequence);
            cached.CopyTo(response, 4);
            try
            {
                _ = socket.Send(response, response.Length, remote);
                _ = Interlocked.Increment(ref _resentPackets);
            }
            catch (Exception ex) when (ex is SocketException or ObjectDisposedException)
            {
                return;
            }
        }
    }

    /// <summary>
    /// True for an RTSP request carried over UDP (<c>"POST /command ..."</c>), which AirPlay 2
    /// receivers use to push remote-control commands to the sender's control port.
    /// </summary>
    private static bool IsRtspPostOverUdp(ReadOnlySpan<byte> data) =>
        data.Length > 5 &&
        data[0] == (byte)'P' && data[1] == (byte)'O' && data[2] == (byte)'S' && data[3] == (byte)'T' &&
        data[4] == (byte)' ';

    /// <summary>
    /// 解析 UDP controlPort 上的 <c>POST /command</c>：bplist body → <see cref="AirPlayRemoteCommand"/>，
    /// 并按 RTSP 语义回一个最简 200（接收端只关心状态行和原样返回的 CSeq）。
    /// 反控是旁路功能：任何异常都只 warn，绝不影响音频发送与重传应答。
    /// </summary>
    private void HandleControlCommand(UdpClient socket, byte[] data, IPEndPoint remote)
    {
        try
        {
            var headEnd = FindHeaderEnd(data);
            if (headEnd < 0)
            {
                HostLog.Warn($"[airplay] AP2 control packet ignored: {data.Length}B text");
                return;
            }

            var head = Encoding.ASCII.GetString(data, 0, headEnd);
            var contentLength = 0;
            var cseq = "0";
            foreach (var line in head.Split("\r\n"))
            {
                var colon = line.IndexOf(':');
                if (colon <= 0)
                {
                    continue;
                }

                var key = line[..colon].Trim();
                var value = line[(colon + 1)..].Trim();
                if (key.Equals("Content-Length", StringComparison.OrdinalIgnoreCase) &&
                    int.TryParse(value, NumberStyles.Integer, CultureInfo.InvariantCulture, out var parsed))
                {
                    contentLength = parsed;
                }
                else if (key.Equals("CSeq", StringComparison.OrdinalIgnoreCase))
                {
                    cseq = value;
                }
            }

            // 先回 200 再看 body：CSeq 必须原样回去，接收端才会认为命令已送达。
            RespondOverUdp(socket, remote, cseq);

            var bodyStart = headEnd + 4;
            if (contentLength <= 0 || bodyStart + contentLength > data.Length)
            {
                HostLog.Warn($"[airplay] AP2 control packet ignored: {data.Length}B text");
                return;
            }

            if (Bplist.Decode(data.AsSpan(bodyStart, contentLength)) is not Dictionary<string, object?> plist ||
                !TryReadRemoteCommand(plist, "control", out var command))
            {
                HostLog.Warn($"[airplay] AP2 control packet ignored: {data.Length}B text");
                return;
            }

            HostLog.Info($"[airplay] AP2 remote command over control: {command.RawCommand} (from {remote})");
            RaiseRemoteCommand(command);
        }
        catch (Exception ex) when (ex is not OutOfMemoryException)
        {
            HostLog.Warn(
                $"[airplay] AP2 control packet ignored: {data.Length}B text ({ex.GetType().Name}: {ex.Message})");
        }
    }

    private static void RespondOverUdp(UdpClient socket, IPEndPoint remote, string cseq)
    {
        try
        {
            var response = Encoding.ASCII.GetBytes($"RTSP/1.0 200 OK\r\nCSeq: {cseq}\r\n\r\n");
            _ = socket.Send(response, response.Length, remote);
        }
        catch (Exception ex) when (ex is SocketException or ObjectDisposedException)
        {
            // best effort：回包失败说明接收端已经离开，命令本身已经处理过。
        }
    }

    /// <summary>
    /// 事件通道里的 <c>POST /command</c> / <c>/event</c>：把 body（HAP 解密后的明文）解析成命令。
    /// 不是命令的 plist（updateInfo、updateMRNowPlayingInfo 等）只留一条 warn，不影响已经发出的 200。
    /// </summary>
    private void TryHandleEventCommand(List<byte> pending, int headEnd, int contentLength, string cseq)
    {
        if (contentLength <= 0)
        {
            return;
        }

        try
        {
            var bodyStart = headEnd + 4;
            if (bodyStart + contentLength > pending.Count)
            {
                return;
            }

            var body = pending.GetRange(bodyStart, contentLength).ToArray();
            if (Bplist.Decode(body) is not Dictionary<string, object?> plist)
            {
                HostLog.Warn($"[airplay] AP2 event command ignored: {contentLength}B body (CSeq={cseq})");
                return;
            }

            if (TryReadRemoteCommand(plist, "event", out var command))
            {
                HostLog.Info($"[airplay] AP2 remote command over event: {command.RawCommand} (CSeq={cseq})");
                RaiseRemoteCommand(command);
                return;
            }

            if (TryReadPlaybackState(plist, out var playback))
            {
                var playing = playback.IsPlaying is null ? "?" : playback.IsPlaying.Value.ToString();
                var position = playback.PositionMilliseconds is null ? "?" : playback.PositionMilliseconds.Value.ToString();
                HostLog.Info(
                    $"[airplay] AP2 playback state: playing={playing} position={position}ms " +
                    $"type={playback.RawType ?? "?"} (CSeq={cseq})");
                RaisePlaybackState(playback);
                return;
            }

            HostLog.Warn($"[airplay] AP2 event command ignored: {contentLength}B body (CSeq={cseq})");
        }
        catch (Exception ex) when (ex is not OutOfMemoryException)
        {
            HostLog.Warn($"[airplay] AP2 event command parse failed: {ex.GetType().Name}: {ex.Message}");
        }
    }

    private void RaiseRemoteCommand(AirPlayRemoteCommand command)
    {
        var handler = RemoteCommand;
        if (handler is null)
        {
            return;
        }

        // 解析现场是 UDP drain 线程/事件通道读线程：同步 invoke 会把订阅方处理耗时算进重传应答
        // 延迟，所以丢到线程池执行，并吞掉订阅方异常（反控失败不能影响音频链路）。
        _ = Task.Run(() =>
        {
            try
            {
                handler(command);
            }
            catch (Exception ex) when (ex is not OutOfMemoryException)
            {
                HostLog.Warn($"[airplay] AP2 RemoteCommand handler failed: {ex.GetType().Name}: {ex.Message}");
            }
        });
    }

    private void RaisePlaybackState(AirPlayPlaybackState state)
    {
        var handler = PlaybackStateChanged;
        if (handler is null)
        {
            return;
        }

        _ = Task.Run(() =>
        {
            try
            {
                handler(state);
            }
            catch (Exception ex) when (ex is not OutOfMemoryException)
            {
                HostLog.Warn($"[airplay] AP2 PlaybackStateChanged handler failed: {ex.GetType().Name}: {ex.Message}");
            }
        });
    }

    /// <summary>
    /// 把接收端回传的 plist 归一化成 <see cref="AirPlayRemoteCommand"/>。真实流量里出现过三类形态：
    /// <list type="number">
    /// <item>MediaRemote 数字命令：<c>{ type: "sendMediaRemoteCommand", modernMediaRemoteCommand: "4" }</c>
    /// （0=play、1=pause、2=play/pause、3=stop、4=next、5=previous）；</item>
    /// <item>MediaRemote 绝对音量：<c>{ type: "sendMediaRemoteCommand", value: "dvlc", volume: 0.35 }</c>
    /// （0..1 单位值，HomePod 音量键走这条）；</item>
    /// <item>字符串命令：<c>{ command: "pause" }</c> 或 <c>{ type: "nextitem" }</c>。</item>
    /// </list>
    /// 不是命令的 plist（updateInfo / updateMRNowPlayingInfo / updateMRSupportedCommands 等）返回
    /// false，避免把元数据当遥控动作让页面乱跳。
    /// </summary>
    private static bool TryReadRemoteCommand(
        Dictionary<string, object?> plist,
        string channel,
        out AirPlayRemoteCommand command)
    {
        command = null!;
        _ = TryGetString(plist, "type", out var type);
        _ = TryGetString(plist, "command", out var commandText);

        if (type.Equals("sendMediaRemoteCommand", StringComparison.OrdinalIgnoreCase))
        {
            _ = TryGetString(plist, "value", out var valueText);
            if (valueText.Equals("dvlc", StringComparison.OrdinalIgnoreCase))
            {
                // 音量文件缺失时不要猜满音量：宁可 Volume=null 让上层跳过，也不要把音量拉到 100。
                command = new AirPlayRemoteCommand(
                    AirPlayRemoteCommandKind.SetVolume,
                    valueText,
                    ReadVolumePercent(plist, unitHint: true),
                    channel);
                return true;
            }

            var numberText = string.Empty;
            if (!TryGetString(plist, "modernMediaRemoteCommand", out numberText) &&
                !TryGetString(plist, "mediaRemoteCommand", out numberText))
            {
                numberText = string.Empty;
            }

            if (numberText.Length > 0 &&
                int.TryParse(numberText.Trim(), NumberStyles.Integer, CultureInfo.InvariantCulture, out var number))
            {
                command = new AirPlayRemoteCommand(
                    MapMediaRemoteCommand(number),
                    numberText,
                    ReadVolumePercent(plist, unitHint: false),
                    channel,
                    ReadPositionMilliseconds(plist),
                    ReadQueueIndex(plist));
                return true;
            }
        }

        // 字符串命令：优先 command 键；没有 command 时把 type 当字面量再试一次。
        var literal = commandText.Length > 0 ? commandText : type;
        if (literal.Length == 0)
        {
            return false;
        }

        if (TryMapCommandLiteral(literal, out var kind))
        {
            command = new AirPlayRemoteCommand(
                kind,
                literal,
                ReadVolumePercent(plist, unitHint: false),
                channel,
                ReadPositionMilliseconds(plist),
                ReadQueueIndex(plist));
            return true;
        }

        // command 键存在但不是已知字面量：仍然上报 Unknown 供上层记录。
        // type 是 updateInfo 这类元数据时直接丢弃，不当命令。
        if (commandText.Length > 0)
        {
            command = new AirPlayRemoteCommand(AirPlayRemoteCommandKind.Unknown, literal, null, channel);
            return true;
        }

        return false;
    }

    /// <summary>命令字面量（shairport 的 dacp/remote 与 pyatv 都在用这一套）。</summary>
    private static bool TryMapCommandLiteral(string literal, out AirPlayRemoteCommandKind kind)
    {
        switch (literal.Trim().ToLowerInvariant())
        {
            case "play":
            case "playresume":
                kind = AirPlayRemoteCommandKind.Play;
                return true;
            case "pause":
                kind = AirPlayRemoteCommandKind.Pause;
                return true;
            case "stop":
                kind = AirPlayRemoteCommandKind.Stop;
                return true;
            case "nextitem":
            case "nexttrack":
            case "next":
                kind = AirPlayRemoteCommandKind.NextItem;
                return true;
            case "previtem":
            case "previoustrack":
            case "prevtrack":
            case "previousitem":
            case "previous":
            case "prev":
                kind = AirPlayRemoteCommandKind.PreviousItem;
                return true;
            case "toggle":
            case "playpause":
            case "toggleplaypause":
                kind = AirPlayRemoteCommandKind.Toggle;
                return true;
            case "seek":
            case "seekto":
            case "setposition":
                kind = AirPlayRemoteCommandKind.Seek;
                return true;
            case "fastforward":
            case "beginfastforward":
            case "skipforward":
                kind = AirPlayRemoteCommandKind.FastForward;
                return true;
            case "rewind":
            case "beginrewind":
            case "skipbackward":
                kind = AirPlayRemoteCommandKind.Rewind;
                return true;
            case "shuffle":
            case "advanceshufflemode":
            case "toggleshuffle":
                kind = AirPlayRemoteCommandKind.Shuffle;
                return true;
            case "repeat":
            case "advancerepeatmode":
            case "togglerepeat":
                kind = AirPlayRemoteCommandKind.Repeat;
                return true;
            case "setvolume":
            case "volume":
            case "volumeup":
            case "volumedown":
            case "mute":
            case "mutetoggle":
                // 相对音量没有绝对值：Volume 保持 null，RawCommand 保留 up/down 供上层步进。
                kind = AirPlayRemoteCommandKind.SetVolume;
                return true;
            default:
                kind = AirPlayRemoteCommandKind.Unknown;
                return false;
        }
    }

    private static AirPlayRemoteCommandKind MapMediaRemoteCommand(int number) => number switch
    {
        0 => AirPlayRemoteCommandKind.Play,
        1 => AirPlayRemoteCommandKind.Pause,
        2 => AirPlayRemoteCommandKind.Toggle,
        3 => AirPlayRemoteCommandKind.Stop,
        4 => AirPlayRemoteCommandKind.NextItem,
        5 => AirPlayRemoteCommandKind.PreviousItem,
        6 => AirPlayRemoteCommandKind.Shuffle,
        7 => AirPlayRemoteCommandKind.Repeat,
        8 => AirPlayRemoteCommandKind.FastForward,
        9 => AirPlayRemoteCommandKind.Rewind,
        10 => AirPlayRemoteCommandKind.Unknown,
        11 => AirPlayRemoteCommandKind.Unknown,
        12 => AirPlayRemoteCommandKind.Rewind,
        13 => AirPlayRemoteCommandKind.FastForward,
        _ => AirPlayRemoteCommandKind.Unknown,
    };

    /// <summary>
    /// 读播放位置并统一成毫秒。真实流量里量纲有三种（秒 / 毫秒 / 微秒），按数值域判断：
    /// ≥1e8 当微秒、≥1e5 当毫秒、其余当秒。
    /// </summary>
    private static long? ReadPositionMilliseconds(Dictionary<string, object?> plist)
    {
        double? raw = null;
        foreach (var key in PositionKeys)
        {
            if (TryGetDouble(plist, key, out var probed))
            {
                raw = probed;
                break;
            }
        }

        if (raw is null || double.IsNaN(raw.Value) || double.IsInfinity(raw.Value))
        {
            return null;
        }

        var rawValue = raw.Value;
        var ms = rawValue >= 1e8 ? rawValue / 1000d : rawValue >= 1e5 ? rawValue : rawValue * 1000d;
        if (ms < 0 || ms > 86_400_000d)
        {
            return null;
        }

        return (long)Math.Round(ms);
    }

    private static int? ReadQueueIndex(Dictionary<string, object?> plist)
    {
        foreach (var key in QueueIndexKeys)
        {
            if (!plist.TryGetValue(key, out var value) || value is null)
            {
                continue;
            }

            switch (value)
            {
                case long number when number is >= 0 and < int.MaxValue:
                    return (int)number;
                case int number when number >= 0:
                    return number;
                case double number when number >= 0 && number < int.MaxValue:
                    return (int)Math.Round(number);
                case string text when int.TryParse(text.Trim(), NumberStyles.Integer, CultureInfo.InvariantCulture, out var parsed) && parsed >= 0:
                    return parsed;
            }
        }

        return null;
    }

    /// <summary>把 <c>updateInfo</c> 一类元数据 plist 归一化成播放状态；不是状态就返回 false。</summary>
    private static bool TryReadPlaybackState(Dictionary<string, object?> plist, out AirPlayPlaybackState state)
    {
        state = null!;
        _ = TryGetString(plist, "type", out var type);

        var isStateType =
            type.Contains("updateinfo", StringComparison.OrdinalIgnoreCase) ||
            type.Contains("nowplaying", StringComparison.OrdinalIgnoreCase) ||
            type.Contains("playbackstate", StringComparison.OrdinalIgnoreCase);

        var playing = ReadBoolean(plist, "playing", "isPlaying", "kMRMediaRemoteNowPlayingInfoIsPlaying");
        var position = ReadPositionMilliseconds(plist);

        // 只有明确的 updateInfo 类 type，或者 plist 里直接带了播放态，才当状态读；
        // 否则 seek 命令里的 position 会被误当成状态回读。
        if (!isStateType && playing is null)
        {
            return false;
        }

        state = new AirPlayPlaybackState(playing, position, type.Length > 0 ? type : null);
        return true;
    }

    private static bool? ReadBoolean(Dictionary<string, object?> plist, params string[] keys)
    {
        foreach (var key in keys)
        {
            if (!plist.TryGetValue(key, out var value) || value is null)
            {
                continue;
            }

            switch (value)
            {
                case bool flag:
                    return flag;
                case string text when bool.TryParse(text.Trim(), out var parsed):
                    return parsed;
                case long number:
                    return number != 0;
                case int number:
                    return number != 0;
                case double number:
                    return Math.Abs(number) > 0.0001;
            }
        }

        return null;
    }

    private static readonly string[] PositionKeys =
    {
        "kMRMediaRemoteOptionPlaybackPosition",
        "playbackPosition",
        "kMRMediaRemoteNowPlayingInfoElapsedTime",
        "elapsedTime",
        "position",
    };

    private static readonly string[] QueueIndexKeys =
    {
        "kMRMediaRemoteOptionContentItemIdentifier",
        "contentItemIdentifier",
        "queueIndex",
        "itemIndex",
    };

    /// <summary>
    /// 读 plist 的 <c>volume</c>（没有就退回 <c>value</c>）并统一成 0..100 百分比。
    /// 同一个字段在真实流量里有三种量纲，按数值域区分：
    /// dB（-30..0，0 = 满音量）、dvlc 单位值（0..1，<paramref name="unitHint"/> 时优先）和
    /// 直接百分比（&gt;1）。-144（mute）按 0，0xFFFF 一类哨兵按 100。
    /// </summary>
    private static double? ReadVolumePercent(Dictionary<string, object?> plist, bool unitHint)
    {
        if (!TryGetDouble(plist, "volume", out var raw) && !TryGetDouble(plist, "value", out raw))
        {
            return null;
        }

        if (double.IsNaN(raw) || double.IsInfinity(raw))
        {
            return null;
        }

        if (raw >= 1_000)
        {
            return 100; // 0xFFFF / 32767 这类「最大」哨兵
        }

        if (unitHint && raw >= 0)
        {
            return Math.Round(Math.Clamp(raw, 0, 1) * 100, 1);
        }

        if (raw > 1)
        {
            return Math.Round(Math.Clamp(raw, 0, 100), 1);
        }

        if (raw > 0)
        {
            // 没标 dvlc 的 0..1 小数：HomePod 常按单位音量直接给，按百分比解释。
            return Math.Round(raw * 100, 1);
        }

        // dB 域：0 = 满音量，-30..0 线性映射；低于 -30（-144 = mute）按静音。
        return raw == 0 ? 100 : raw >= -30 ? Math.Round(100 + (raw * 100 / 30), 1) : 0;
    }

    private static bool TryGetString(Dictionary<string, object?> plist, string key, out string value)
    {
        if (plist.TryGetValue(key, out var raw) && raw is string text && text.Length > 0)
        {
            value = text;
            return true;
        }

        value = string.Empty;
        return false;
    }

    private static bool TryGetDouble(Dictionary<string, object?> plist, string key, out double value)
    {
        value = 0;
        if (!plist.TryGetValue(key, out var raw) || raw is null)
        {
            return false;
        }

        switch (raw)
        {
            case double real:
                value = real;
                return true;
            case float single:
                value = single;
                return true;
            case long integer:
                value = integer;
                return true;
            case int integer:
                value = integer;
                return true;
            case uint integer:
                value = integer;
                return true;
            case ulong integer:
                value = integer;
                return true;
            case short integer:
                value = integer;
                return true;
            case byte integer:
                value = integer;
                return true;
            case string text when double.TryParse(
                text, NumberStyles.Float, CultureInfo.InvariantCulture, out var parsed):
                value = parsed;
                return true;
            default:
                return false;
        }
    }

    /// <summary>
    /// Answers a RAOP timing request (type 0x52) with the reference sender's 0xD3 response so the
    /// receiver can correlate its clock with our timestamps even before PTP has settled.
    /// </summary>
    private void RespondTimingRequest(UdpClient socket, byte[] request, IPEndPoint remote)
    {
        if (request.Length < 32 || (request[1] & 0x7F) != 0x52)
        {
            return;
        }

        // PTP mode keeps the raw Unix-epoch nanosecond domain used by the sync packets; converting
        // it to NTP here would make the receiver's correlation differ by the 1900/1970 epoch gap.
        var now = _usingPtp
            ? (_ptp?.NowNs ?? Ap2Sync.WallClockUnixNanoseconds())
            : NtpNow();
        var response = new byte[32];
        response[0] = request[0];
        response[1] = 0xD3;
        BinaryPrimitives.WriteUInt16BigEndian(response.AsSpan(2), 0x0007);
        request.AsSpan(24, 8).CopyTo(response.AsSpan(8)); // reftime = request send time
        BinaryPrimitives.WriteUInt32BigEndian(response.AsSpan(16), (uint)(now >> 32)); // recv time
        BinaryPrimitives.WriteUInt32BigEndian(response.AsSpan(20), (uint)now);
        BinaryPrimitives.WriteUInt32BigEndian(response.AsSpan(24), (uint)(now >> 32)); // send time
        BinaryPrimitives.WriteUInt32BigEndian(response.AsSpan(28), (uint)now);
        try
        {
            _ = socket.Send(response, response.Length, remote);
        }
        catch (Exception ex) when (ex is SocketException or ObjectDisposedException)
        {
            // Receiver went away; the drain loop will exit on the next socket error.
        }
    }
}
