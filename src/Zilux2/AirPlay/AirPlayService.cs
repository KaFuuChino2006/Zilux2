using System.Diagnostics;
using System.IO;
using System.Net.Sockets;
using Zilux2.AirPlay.Audio;
using Zilux2.AirPlay.Protocol;
using Zilux2.Audio;

namespace Zilux2.AirPlay;

internal enum AirPlayState
{
    Idle,
    Scanning,
    Connecting,
    Streaming,
    Error,
}

/// <summary>One receiver that is currently being streamed to.</summary>
internal sealed class AirPlayActiveDevice
{
    public required string Id { get; init; }

    public required string Name { get; init; }

    public int VolumePercent { get; init; }
}

/// <summary>Immutable snapshot pushed to the host (and from there to the page).</summary>
internal sealed class AirPlayStatus
{
    public AirPlayState State { get; init; } = AirPlayState.Idle;

    public IReadOnlyList<AirPlayDeviceInfo> Devices { get; init; } = Array.Empty<AirPlayDeviceInfo>();

    /// <summary>All receivers currently streaming (one entry per connected device).</summary>
    public IReadOnlyList<AirPlayActiveDevice> Actives { get; init; } = Array.Empty<AirPlayActiveDevice>();

    /// <summary>Primary (first) active device, kept for backward compatibility.</summary>
    public string? ActiveDeviceId { get; init; }

    public string? ActiveDeviceName { get; init; }

    /// <summary>Number of receivers currently streaming.</summary>
    public int ActiveCount => Actives.Count;

    public int VolumePercent { get; init; }

    /// <summary>还在连接队列里等着的设备数（正握着的那台不计）。</summary>
    public int QueuedCount { get; init; }

    /// <summary>队列中的设备 id（按先后顺序），页面用来把设备行标成「排队中」。</summary>
    public IReadOnlyList<string> QueuedDeviceIds { get; init; } = Array.Empty<string>();

    /// <summary>当前音源：本软件音频 / 整台电脑 / 单个进程。</summary>
    public AirPlayService.AirPlayCaptureMode CaptureMode { get; init; } = AirPlayService.AirPlayCaptureMode.App;

    /// <summary>「本机 + 投送」时本机那一路的对齐微调（毫秒，正数＝本机更晚）。</summary>
    public int MirrorTrimMilliseconds { get; init; }

    /// <summary>音源为单个进程时的进程 id；0 表示没选。</summary>
    public int CaptureProcessId { get; init; }


    /// <summary>Machine-readable failure code: passwordRequired | pinRequired | unsupported | busy | network | capture | internal.</summary>
    public string? Code { get; init; }

    public string? Error { get; init; }
}

/// <summary>
/// Owns discovery + one live RAOP session. Threading contract: commands may be called from any
/// thread; <see cref="StatusChanged"/> is raised on whichever thread produced the change
/// (discovery thread, connect task or pump fault), so the host must marshal it.
/// </summary>
internal sealed class AirPlayService : IDisposable
{
    private readonly IAirPlayDeviceDiscovery? _discovery;
    private readonly Func<IAirPlayAudioEncoder> _encoderFactory;
    private readonly Func<RaopTarget, RaopOptions, IAirPlayConnection>? _airPlay2Factory;
    private readonly Func<IAirPlayAudioEncoder>? _airPlay2EncoderFactory;
    private readonly Func<RaopTarget, RaopOptions, Func<CancellationToken, Task<string>>, IAirPlayConnection>? _airPlay2PinFactory;
    private readonly object _gate = new();

    private AirPlayStreamer? _streamer;
    private CancellationTokenSource? _connectCts;
    private Task? _connectTask;
    private Task _teardownTask = Task.CompletedTask;
    private TaskCompletionSource<string>? _pinWaiter;
    private string? _pinDeviceId;
    /// <summary>正在握手的目标设备；只用于 CancelConnectAsync(deviceId) 精确中止。</summary>
    private string? _connectingDeviceId;

    /// <summary>
    /// 连接队列：一次只握一台手，握手期间再点别的设备就排在这里，上一台连上（或失败）后
    /// 自动接着起下一台。UI 因此可以连续点选，不必等。
    /// </summary>
    private readonly List<(string DeviceId, string? Password)> _connectQueue = new();

    private IReadOnlyList<AirPlayDeviceInfo> _devices = Array.Empty<AirPlayDeviceInfo>();

    /// <summary>
    /// 设备名册：mDNS 记录会因为 TTL/goodbye/睡眠代理短暂消失，直接拿解析结果当列表会让设备行
    /// 反复闪。名册记最后一次看到的时间和最后一版信息，正在投送/排队/握手的设备永不过期，
    /// 其它设备保留一段宽限期（<see cref="DeviceRosterGraceMilliseconds"/>）。
    /// </summary>
    private readonly Dictionary<string, DeviceRosterEntry> _deviceRoster = new(StringComparer.Ordinal);

    private sealed class DeviceRosterEntry
    {
        public required AirPlayDeviceInfo Info { get; set; }

        public long LastSeenTicks { get; set; }
    }

    private const long DeviceRosterGraceMilliseconds = 5 * 60_000;

    /// <summary>整台电脑投送时静音本机扬声器用的看门狗（500ms 对账一次，顺便做自愈）。</summary>
    private Timer? _systemMuteTimer;

    private bool _systemMuteApplied;

    /// <summary>该端点上「静音会掐断 loopback」，踩过一次就不再自动静音。</summary>
    private bool _systemMuteBlocked;
    private long _systemMuteTicks;

    /// <summary>
    /// 接收端被别的设备/语音助手抢走（HomePod 被手机接力、Siri 换内容）：我们这边的会话会被踢掉。
    /// 此时不停在「网络错误」，而是标记占用、暂停本机播放，并在后台一直重试，等到接收端空出来再自动续播。
    /// </summary>
    private bool _occupied;

    private readonly System.Collections.Generic.List<string> _occupiedDeviceIds = new();

    /// <summary>占用状态变化：true=被占用（已暂停等待），false=已恢复（可以续播）。</summary>
    public event Action<bool>? OccupancyChanged;

    /// <summary>接收端当前是否被其它设备占用（我们正在等待回收）。</summary>
    public bool IsOccupied
    {
        get
        {
            lock (_gate)
            {
                return _occupied;
            }
        }
    }
    private AirPlayState _state = AirPlayState.Idle;
    private string? _code;
    private string? _error;
    private readonly List<(string Id, string Name, int Volume)> _actives = new();
    private readonly PcmTapSource _audioTap = new();
    private int _audioTapLogCount;
    private float[] _audioConvertBuffer = Array.Empty<float>();
    private int _volumePercent = 70;
    private bool _disposed;

    /// <summary>Latest now-playing snapshot reported by the page; pushed to receivers on change.</summary>
    private AirPlayTrackMetadata? _metadata;
    private DateTime _lastProgressUtc = DateTime.MinValue;
    private TimeSpan _lastProgressPosition = TimeSpan.Zero;
    private byte[]? _artwork;
    private string? _artworkKey;

    /// <summary>Sender-side jitter buffer target (ms) handed to new streamers.</summary>
    private int _bufferTargetMilliseconds = 120;
    private bool _autoBufferTarget = true;

    /// <summary>Latency requested from AirPlay 2 receivers when a session is opened (per device override below).</summary>
    private int _latencyMilliseconds = 300;
    private readonly Dictionary<string, int> _deviceLatency = new(StringComparer.Ordinal);
    private readonly Dictionary<string, string> _passwords = new(StringComparer.Ordinal);

    /// <summary>Background reconnect loops, one per receiver that dropped while others kept playing.</summary>
    private readonly Dictionary<string, CancellationTokenSource> _reconnects = new(StringComparer.Ordinal);
    private int _reconnectAttempts;

    /// <summary>
    /// 投送音源。默认 <see cref="AirPlayCaptureMode.App"/>：只投本软件的声音（页面 tap），
    /// 其它 App 继续走本机扬声器。<see cref="AirPlayCaptureMode.System"/> 抓默认渲染设备的
    /// loopback（整台电脑），<see cref="AirPlayCaptureMode.Process"/> 只抓某个进程（含子进程）。
    /// </summary>
    private AirPlayCaptureMode _captureMode = AirPlayCaptureMode.App;

    /// <summary>本机那一路的对齐微调：用户听出双声时拿它把本机音往后/往前挪。</summary>
    private int _mirrorTrimMilliseconds;

    /// <summary>当前 monitor 的基准延迟（接收端 latency + 缓冲目标 + 打包余量）。</summary>
    private int _mirrorBaseDelayMilliseconds;

    private static string MirrorTrimPath => Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
        "Zilux2", "state", "mirror-trim.txt");
    private int _captureProcessId;

    /// <summary>
    /// 指定进程采集的工厂（进程 loopback 需要 Windows 10 build 20348+ 的
    /// <c>ActivateAudioInterfaceAsync</c>）。由 <c>App.xaml.cs</c> 注入，注入失败或平台不支持时
    /// <see cref="SetCaptureSource"/> 会退回本软件音源，不让投送整段失败。
    /// </summary>
    private Func<int, IAirPlayAudioSource?>? _processCaptureFactory;

    /// <summary>接收端回传的遥控命令（Siri「暂停/下一首」走这条链路）。</summary>
    public event Action<AirPlayRemoteCommand>? RemoteCommandReceived;

    /// <summary>接收端回读的播放状态（updateInfo）；只用来校准页面进度，不是命令。</summary>
    public event Action<AirPlayPlaybackState>? PlaybackStateReceived;

    /// <summary>「本机 + 投送」时给打包/网络留的余量，让本机那一路略微晚于发送时刻。</summary>
    private const int MirrorPacketAllowanceMilliseconds = 30;

    /// <summary>投送音源模式：本软件 / 整台电脑 / 指定进程 / 本机与投送同时出声。</summary>
    public enum AirPlayCaptureMode
    {
        App,
        System,
        Process,
        /// <summary>同一份页面 PCM 既投送出去，也按接收端延迟在本机播放（本机不静音）。</summary>
        Mirror,
    }

    /// <summary>
    /// Lifetime token of the current streaming session. Cancelled when the user stops casting, so a
    /// reconnect loop scheduled by a late ConnectionLost cannot resurrect the session.
    /// </summary>
    private CancellationTokenSource? _sessionCts;

    /// <summary>Debounced latency re-negotiations, one per receiver (or "*" for every receiver).</summary>
    private readonly Dictionary<string, CancellationTokenSource> _latencyApplies = new(StringComparer.Ordinal);

    /// <summary>
    /// Receivers whose session is being rebuilt on purpose (latency re-negotiation). A drop reported
    /// by the old connection must not be treated as a fault: no error banner, no auto-reconnect.
    /// </summary>
    private readonly Dictionary<string, long> _hotLatencyUntil = new(StringComparer.Ordinal);

    /// <summary>
    /// Receiver buffer latency (ms) requested from AirPlay 2 receivers in new sessions. Kept for
    /// the transport factories in <c>App.xaml.cs</c> as the process-wide default; per-connection
    /// values come from <see cref="LatencyForDevice"/>. 120 ms is the real-time profile (the same
    /// number airflash ships as its realtime target): the receiver floors it, and whatever
    /// <c>latencyMin</c> the SETUP reply carries is adopted instead.
    /// </summary>
    private static int _defaultLatencyMilliseconds = 120;

    public static int DefaultLatencyMilliseconds
    {
        get => Volatile.Read(ref _defaultLatencyMilliseconds);
        set => Volatile.Write(ref _defaultLatencyMilliseconds, Math.Clamp(value, 100, 600));
    }

    /// <summary>Latency (ms) that will be requested by the next connection.</summary>
    public int LatencyMilliseconds
    {
        get { lock (_gate) return _latencyMilliseconds; }
    }

    /// <summary>Sender-side jitter buffer target (40–400 ms) applied to the running stream.</summary>
    public int BufferTargetMilliseconds
    {
        get { lock (_gate) return _bufferTargetMilliseconds; }
    }

    /// <summary>True while the streamer raises/lowers the water mark on its own.</summary>
    public bool AutoBufferTarget
    {
        get { lock (_gate) return _autoBufferTarget; }
    }

    /// <summary>Estimated end-to-end delay of the running session (sender buffer + receiver buffer).</summary>
    public int EstimatedLatencyMilliseconds
    {
        get
        {
            lock (_gate)
            {
                return _streamer is { } streamer
                    ? streamer.EstimatedLatencyMilliseconds
                    : _bufferTargetMilliseconds + LatencyForDevice(null);
            }
        }
    }

    /// <param name="discovery">mDNS browser, or null when sockets could not be created.</param>
    /// <param name="encoderFactory">Creates a fresh ALAC encoder per session.</param>
    /// <param name="airPlay2Factory">
    /// Optional AirPlay 2 (HAP-encrypted) transport factory. When set and the receiver advertises
    /// AirPlay 2, it is tried first; failures fall back to classic RAOP.
    /// </param>
    /// <param name="airPlay2PinFactory">
    /// Optional AirPlay 2 transport factory for receivers that require HAP PIN pairing (macOS
    /// "AirPlay Receiver"): it resolves the PIN through a callback so the UI can prompt the user.
    /// </param>
    public AirPlayService(
        IAirPlayDeviceDiscovery? discovery,
        Func<IAirPlayAudioEncoder> encoderFactory,
        Func<RaopTarget, RaopOptions, IAirPlayConnection>? airPlay2Factory = null,
        Func<IAirPlayAudioEncoder>? airPlay2EncoderFactory = null,
        Func<RaopTarget, RaopOptions, Func<CancellationToken, Task<string>>, IAirPlayConnection>? airPlay2PinFactory = null)
    {
        _discovery = discovery;
        _encoderFactory = encoderFactory ?? throw new ArgumentNullException(nameof(encoderFactory));
        _mirrorTrimMilliseconds = LoadMirrorTrim();
        _airPlay2Factory = airPlay2Factory;
        _airPlay2EncoderFactory = airPlay2EncoderFactory;
        _airPlay2PinFactory = airPlay2PinFactory;
        if (_discovery is not null)
        {
            _discovery.DevicesChanged += OnDevicesChanged;
        }

        _systemMuteTimer = new Timer(_ => SyncSystemMute(), null, 500, 500);
        HostLog.Info("[airplay] build=capture-diag2-2026-12-09 mute=multi-role+fallback catalog=all-endpoints");
        SystemAudioOutputService.RestoreRenderSilenceOnStartup();

        // 现场自检开关：ZILUX2_MONITOR_SELFTEST=1 时启动后播 0.6 秒低音量正弦，验证本机那一路
        // 真的能出声（端点被静音、共享模式初始化失败都能在日志里一眼看出来）。
        if (Environment.GetEnvironmentVariable("ZILUX2_MONITOR_SELFTEST") == "1")
        {
            Task.Run(RunLocalMonitorSelfTest);
        }
        _ = Task.Run(() =>
        {
            try
            {
                var probe = AudioAppCatalog.List();
                HostLog.Info($"[audio] per-app catalog startup apps={probe.Count} [{string.Join(", ", probe.Take(8).Select(a => a.Name))}]");
            }
            catch (Exception exception)
            {
                HostLog.Warn($"[audio] per-app catalog startup probe failed: {exception.GetType().Name}: {exception.Message}");
            }
        });
    }

    /// <summary>False when mDNS discovery could not be initialized; the UI then only offers the "unsupported" path.</summary>
    public bool IsDiscoveryAvailable => _discovery is not null;

    public bool IsStreaming
    {
        get
        {
            lock (_gate)
            {
                return _state == AirPlayState.Streaming;
            }
        }
    }

    public AirPlayStatus Status
    {
        get
        {
            lock (_gate)
            {
                return SnapshotLocked();
            }
        }
    }

    public event Action<AirPlayStatus>? StatusChanged;

    /// <summary>
    /// Applies the format of the page's PCM tap before the first block arrives. The page posts this
    /// when it starts tapping so the streamer resamples from the right rate.
    /// </summary>
    public void ConfigureAudioTap(int sampleRate, int channels)
    {
        _audioTap.Configure(sampleRate, channels);
        ClearCaptureErrorIfRecovered();
    }

    /// <summary>页面取流恢复后撤掉瞬时 capture 告警（错误态需要用户重连，不自动清）。</summary>
    private void ClearCaptureErrorIfRecovered()
    {
        var recovered = false;
        lock (_gate)
        {
            if (_code == "capture" && _state is AirPlayState.Streaming or AirPlayState.Connecting)
            {
                _code = null;
                _error = null;
                recovered = true;
            }
        }

        if (recovered)
        {
            HostLog.Info("[airplay] page audio capture recovered");
            Publish();
        }
    }

    /// <summary>Drops audio buffered from the page (session restart, pause, seek).</summary>
    public void ResetAudioTap()
    {
        _audioTap.Reset();
    }

    /// <summary>
    /// Queues 16-bit interleaved PCM captured by the page's audio tap. The page mutes its own local
    /// output while this is active, so only AirPlay plays the sound; other apps are untouched.
    /// </summary>
    public void PushAudio(int sampleRate, int channels, ReadOnlySpan<short> samples)
    {
        if (samples.IsEmpty)
        {
            return;
        }

        _audioTap.Configure(sampleRate, channels);
        // The page pushes ~21 ms blocks continuously; reuse the conversion buffer instead of
        // allocating a fresh float[] for every block (LOH pressure / GC jitter in the pump).
        var buffer = _audioConvertBuffer;
        if (buffer.Length < samples.Length)
        {
            buffer = new float[samples.Length];
            _audioConvertBuffer = buffer;
        }

        for (var i = 0; i < samples.Length; i++)
        {
            buffer[i] = samples[i] / 32768f;
        }

        _audioTap.Push(buffer.AsSpan(0, samples.Length));
        var pushCount = Interlocked.Increment(ref _audioTapLogCount);
        if (pushCount <= 3 || pushCount % 500 == 0)
        {
            var peak = 0f;
            foreach (var sample in buffer)
            {
                var magnitude = MathF.Abs(sample);
                if (magnitude > peak) peak = magnitude;
            }

            HostLog.Info($"[airplay] audio tap push n={pushCount} samples={samples.Length} rate={sampleRate} ch={channels} peak={peak:F3}");
        }

    }

    /// <summary>Starts mDNS browsing; idempotent. Raises a "scanning" snapshot immediately.</summary>
    public void StartScan()
    {
        if (_disposed)
        {
            return;
        }

        if (_discovery is null)
        {
            SetError("unsupported", "设备发现不可用（无法创建 mDNS 套接字）");
            return;
        }

        try
        {
            _discovery.Start();
        }
        catch (Exception ex)
        {
            HostLog.Error("[airplay] discovery start failed", ex);
            SetError("network", $"无法启动设备发现：{ex.Message}");
            return;
        }

        lock (_gate)
        {
            if (_state != AirPlayState.Streaming && _state != AirPlayState.Connecting)
            {
                _state = AirPlayState.Scanning;
                _code = null;
                _error = null;
            }
        }

        Publish();
    }

    /// <summary>Stops browsing; a live stream is unaffected. Idempotent.</summary>
    public void StopScan()
    {
        if (_disposed)
        {
            return;
        }

        try
        {
            _discovery?.Stop();
        }
        catch (Exception ex)
        {
            HostLog.Warn($"[airplay] discovery stop failed: {ex.GetType().Name}: {ex.Message}");
        }

        lock (_gate)
        {
            if (_state == AirPlayState.Scanning)
            {
                _state = AirPlayState.Idle;
            }
        }

        Publish();
    }

    /// <summary>
    /// Connects to the discovered device and starts (or joins) system audio streaming. Calling it
    /// again while already streaming attaches another receiver to the same capture pipeline and
    /// packet timeline. Runs the blocking RAOP handshake on a worker thread; failures surface as an
    /// "error" snapshot with a stable code.
    /// </summary>
    public void Connect(string deviceId, string? password)
    {
        if (_disposed)
        {
            return;
        }

        AirPlayDeviceInfo? device;
        var alreadyStreaming = false;
        lock (_gate)
        {
            device = _devices.FirstOrDefault(d => string.Equals(d.Id, deviceId, StringComparison.Ordinal));
            if (_actives.Any(active => string.Equals(active.Id, deviceId, StringComparison.Ordinal)))
            {
                HostLog.Info($"[airplay] device already streaming id={deviceId}");
                return;
            }

            alreadyStreaming = _state == AirPlayState.Streaming && _streamer is not null;
        }

        if (device is null)
        {
            // While a session is already streaming this is a secondary "add receiver" request;
            // turning the whole snapshot into Error would hide a working stream. Surface it as a
            // transient notice instead and keep the existing state.
            if (alreadyStreaming)
            {
                SetTransientError("internal", "设备已不在列表中，请重新扫描");
            }
            else
            {
                SetError("internal", "设备已不在列表中，请重新扫描");
            }
            return;
        }

        if (device.RequiresPassword && string.IsNullOrEmpty(password))
        {
            if (alreadyStreaming)
            {
                SetTransientError("passwordRequired", "该设备需要密码");
            }
            else
            {
                SetError("passwordRequired", "该设备需要密码");
            }
            return;
        }

        CancelAutoReconnect(deviceId);
        if (!string.IsNullOrEmpty(password))
        {
            lock (_gate)
            {
                _passwords[deviceId] = password;
            }
        }

        // 一次只握手一台：正在握手时不取消前一台（旧实现会 CancelConnect，导致多选时只剩最后一台
        // 连上），而是把自己排进队列，前一台结束后自动接力。
        bool duplicate;
        CancellationTokenSource? startCts = null;
        var queued = false;
        lock (_gate)
        {
            duplicate = string.Equals(_connectingDeviceId, device.Id, StringComparison.Ordinal);
            if (!duplicate)
            {
                if (_connectCts is null)
                {
                    startCts = new CancellationTokenSource();
                    _connectCts = startCts;
                    _state = AirPlayState.Connecting;
                    _code = null;
                    _error = null;
                    _connectingDeviceId = device.Id;
                }
                else
                {
                    queued = EnqueueConnectLocked(device.Id, password);
                }
            }
        }

        if (duplicate)
        {
            HostLog.Info($"[airplay] device already connecting id={device.Id}");
            return;
        }

        // HomePod 立体声对：点一只就把另一只也排进队列，两路 SETUP 带同一个 groupUUID 才是立体声。
        EnqueueStereoPartner(device);

        if (startCts is null)
        {
            if (queued)
            {
                HostLog.Info($"[airplay] connect queued device={device.Name} queue={QueueCountLocked()}");
            }

            Publish();
            return;
        }

        Publish();
        StartConnect(device, password, startCts);
    }

    /// <summary>把一台设备排进连接队列；已在队列里则只更新密码。返回是否新增。</summary>
    private bool EnqueueConnectLocked(string deviceId, string? password)
    {
        for (var index = 0; index < _connectQueue.Count; index++)
        {
            if (!string.Equals(_connectQueue[index].DeviceId, deviceId, StringComparison.Ordinal))
            {
                continue;
            }

            if (!string.IsNullOrEmpty(password))
            {
                _connectQueue[index] = (deviceId, password);
            }

            return false;
        }

        _connectQueue.Add((deviceId, password));
        return true;
    }

    private int QueueCountLocked() => _connectQueue.Count;

    /// <summary>
    /// HomePod 立体声对：点到其中一只时把另一只（Bonjour 里 gid 相同的）也排进连接队列。
    /// 两路都连上、且 SETUP 带同一个 groupUUID，接收端才会把左右声道分给两只一起播。
    /// </summary>
    private void EnqueueStereoPartner(AirPlayDeviceInfo device)
    {
        if (string.IsNullOrEmpty(device.GroupId))
        {
            return;
        }

        AirPlayDeviceInfo? partner = null;
        var queuedPartner = false;
        lock (_gate)
        {
            foreach (var other in _devices)
            {
                if (string.Equals(other.Id, device.Id, StringComparison.Ordinal) ||
                    !string.Equals(other.GroupId, device.GroupId, StringComparison.Ordinal))
                {
                    continue;
                }

                if (_actives.Any(active => string.Equals(active.Id, other.Id, StringComparison.Ordinal)) ||
                    string.Equals(_connectingDeviceId, other.Id, StringComparison.Ordinal))
                {
                    return;
                }

                partner = other;
                break;
            }

            if (partner is null)
            {
                return;
            }

            queuedPartner = EnqueueConnectLocked(
                partner.Id,
                _passwords.TryGetValue(partner.Id, out var password) ? password : null);
        }

        if (queuedPartner)
        {
            HostLog.Info($"[airplay] stereo pair partner queued device={partner.Name} group={device.GroupId}");
        }
    }

    /// <summary>队列长度快照，供状态回推使用。</summary>
    public int QueuedConnectCount
    {
        get
        {
            lock (_gate)
            {
                return _connectQueue.Count;
            }
        }
    }

    /// <summary>启动一次握手（调用方已在 _gate 内占好 _connectCts 并发布 connecting）。</summary>
    private void StartConnect(AirPlayDeviceInfo device, string? password, CancellationTokenSource cts)
    {
        var token = cts.Token;
        _connectTask = Task.Run(
            () =>
            {
                try
                {
                    ConnectCore(device, password, token);
                }
                finally
                {
                    FinishConnect(cts);
                }
            },
            CancellationToken.None);
    }

    /// <summary>一次握手结束：释放 token，并从队列里接着起下一台。</summary>
    private void FinishConnect(CancellationTokenSource cts)
    {
        if (ReferenceEquals(Interlocked.CompareExchange(ref _connectCts, null, cts), cts))
        {
            try
            {
                cts.Dispose();
            }
            catch (ObjectDisposedException)
            {
                // ignored: CancelConnect 已经释放过
            }
        }

        AirPlayDeviceInfo? next = null;
        string? nextPassword = null;
        CancellationTokenSource? nextCts = null;
        while (true)
        {
            lock (_gate)
            {
                if (_disposed)
                {
                    _connectQueue.Clear();
                    _connectingDeviceId = null;
                    return;
                }

                while (_connectQueue.Count > 0)
                {
                    var (deviceId, password) = _connectQueue[0];
                    _connectQueue.RemoveAt(0);
                    var candidate = _devices.FirstOrDefault(d => string.Equals(d.Id, deviceId, StringComparison.Ordinal));
                    if (candidate is null)
                    {
                        HostLog.Warn($"[airplay] queued device vanished id={deviceId}");
                        continue;
                    }

                    if (_actives.Any(active => string.Equals(active.Id, deviceId, StringComparison.Ordinal)))
                    {
                        // 已经被别的路径连上了，跳过，接着看队列里的下一台
                        continue;
                    }

                    next = candidate;
                    nextPassword = password;
                    nextCts = new CancellationTokenSource();
                    _connectCts = nextCts;
                    _state = AirPlayState.Connecting;
                    _code = null;
                    _error = null;
                    _connectingDeviceId = candidate.Id;
                    break;
                }

                if (next is null)
                {
                    _connectingDeviceId = null;
                    if (_state == AirPlayState.Connecting && _streamer is { IsRunning: true })
                    {
                        _state = AirPlayState.Streaming;
                        _code = null;
                        _error = null;
                    }
                }
            }

            if (next is null || nextCts is null)
            {
                Publish();
                return;
            }

            HostLog.Info($"[airplay] queue next device={next.Name} remaining={QueuedConnectCount}");
            Publish();
            StartConnect(next, nextPassword, nextCts);
            return;
        }
    }

    /// <summary>
    /// P2-54: cancels a handshake only when the given device is the one currently connecting.
    /// 排队中的设备则是从队列里摘掉。队列里其它设备继续接力，不受影响。
    /// </summary>
    public Task CancelConnectAsync(string deviceId)
    {
        if (_disposed)
        {
            return Task.CompletedTask;
        }

        var removed = false;
        var connecting = false;
        lock (_gate)
        {
            if (string.IsNullOrEmpty(deviceId))
            {
                return Task.CompletedTask;
            }

            removed = _connectQueue.RemoveAll(entry => string.Equals(entry.DeviceId, deviceId, StringComparison.Ordinal)) > 0;
            connecting = _state == AirPlayState.Connecting
                && (string.IsNullOrEmpty(_connectingDeviceId)
                    || string.Equals(_connectingDeviceId, deviceId, StringComparison.Ordinal));
        }

        if (removed)
        {
            HostLog.Info($"[airplay] dequeue device={deviceId} remaining={QueuedConnectCount}");
        }

        if (connecting)
        {
            CancelCurrentConnect();
        }
        else if (removed)
        {
            Publish();
        }

        return Task.CompletedTask;
    }

    /// <summary>Tears every session down and returns to idle. Safe to call when not streaming.</summary>
    public void Disconnect()
    {
        if (_disposed)
        {
            return;
        }

        HostLog.Info("[airplay] disconnect requested (all receivers)");
        CancelConnect();
        CancelAutoReconnect();
        CancelLatencyApplies();
        AirPlayStreamer? streamer;
        CancellationTokenSource? session;
        lock (_gate)
        {
            streamer = _streamer;
            _streamer = null;
            _actives.Clear();
            // 先把会话生命周期作废：收尾线程稍后报的 ConnectionLost 就不会再触发重连。
            session = _sessionCts;
            _sessionCts = null;
            // A disconnect is a user-visible return to idle, even after an error: the error
            // banner must not survive the teardown that the user just requested.
            _state = AirPlayState.Idle;
            _code = null;
            _error = null;
        }

        if (session is not null)
        {
            try
            {
                session.Cancel();
                session.Dispose();
            }
            catch
            {
                // ignored: cancellation never affects the teardown below
            }
        }

        // Publish before the blocking teardown so the UI leaves "streaming" immediately.
        Publish();

        if (streamer is not null)
        {
            // Stop/Dispose joins the pump and capture threads and sends TEARDOWN; keep it off
            // the UI thread and remember the task so a new connect does not overlap it.
            _teardownTask = Task.Run(() => StopStreamer(streamer));
        }
    }

    /// <summary>Stops and disposes one streamer; never throws.</summary>
    private static void StopStreamer(AirPlayStreamer streamer)
    {
        try
        {
            streamer.Stop();
        }
        catch (Exception ex)
        {
            HostLog.Warn($"[airplay] stop failed: {ex.GetType().Name}: {ex.Message}");
        }

        try
        {
            streamer.Dispose();
        }
        catch (Exception ex)
        {
            HostLog.Warn($"[airplay] streamer dispose failed: {ex.GetType().Name}: {ex.Message}");
        }
    }

    /// <summary>
    /// Reports that the page audio tap could not start. The receiver session can only deliver
    /// silence, so it is torn down and the documented "capture" code is published instead of
    /// leaving the UI in a fake streaming state.
    /// </summary>
    public void ReportCaptureFailure(string? detail)
    {
        if (_disposed)
        {
            return;
        }

        var reason = string.IsNullOrWhiteSpace(detail) ? string.Empty : detail.Trim();
        if (reason.Length > 200)
        {
            reason = reason[..200];
        }

        HostLog.Warn($"[airplay] page audio capture failed: {(reason.Length == 0 ? "(no detail)" : reason)}");

        // 契约 §12.3：采集失败按 capture 每 5s 重试。这里不能立即断开：
        // 页面在 connecting/streaming 下才会重试取流，断开会让 app.ts 停掉取流并无法恢复。
        var message = reason.Length == 0
            ? "无法采集页面音频，正在重试"
            : $"无法采集页面音频，正在重试：{reason}";

        lock (_gate)
        {
            if (_state is AirPlayState.Streaming or AirPlayState.Connecting)
            {
                _code = "capture";
                _error = message;
            }
            else
            {
                _state = AirPlayState.Error;
                _code = "capture";
                _error = message;
            }
        }

        Publish();
    }

    /// <summary>Detaches one receiver; the remaining receivers keep playing.</summary>
    public void DisconnectDevice(string deviceId)
    {
        if (_disposed || string.IsNullOrEmpty(deviceId))
        {
            return;
        }

        HostLog.Info($"[airplay] disconnect requested device={deviceId}");
        CancelAutoReconnect(deviceId);

        // 排队中的设备：点「停止」等于把它从队列里摘掉，别让它轮到时又自己连上。
        var dequeued = false;
        var wasConnecting = false;
        lock (_gate)
        {
            dequeued = _connectQueue.RemoveAll(entry => string.Equals(entry.DeviceId, deviceId, StringComparison.Ordinal)) > 0;
            wasConnecting = _state == AirPlayState.Connecting
                && string.Equals(_connectingDeviceId, deviceId, StringComparison.Ordinal);
            if (dequeued)
            {
                HostLog.Info($"[airplay] dequeue device={deviceId} remaining={_connectQueue.Count}");
            }
        }

        if (wasConnecting)
        {
            CancelCurrentConnect();
        }

        AirPlayStreamer? streamer;
        var remaining = 0;
        lock (_gate)
        {
            streamer = _streamer;
            _actives.RemoveAll(active => string.Equals(active.Id, deviceId, StringComparison.Ordinal));
            remaining = _actives.Count;
            if (remaining == 0 && _state == AirPlayState.Streaming)
            {
                _state = AirPlayState.Idle;
                _code = null;
                _error = null;
            }
        }

        if (streamer is null)
        {
            // No live stream: this is a cancel of an in-flight handshake (e.g. the PIN prompt). Stop
            // the connect task and fall back to idle so Publish() restores the local output.
            // 队列里还排着别的设备时不能 CancelConnect（那会整队清空），只停当前这一台。
            if (!wasConnecting && !dequeued)
            {
                CancelConnect();
            }
            else if (wasConnecting)
            {
                WaitForConnectTask();
            }

            lock (_gate)
            {
                if (_state == AirPlayState.Connecting
                    && _connectingDeviceId is null
                    && _connectCts is null
                    && _connectQueue.Count == 0
                    && _streamer is null)
                {
                    _state = AirPlayState.Idle;
                    _code = null;
                    _error = null;
                }
            }

            Publish();
            return;
        }

        if (remaining == 0)
        {
            Disconnect();
            return;
        }

        // Publish first: the UI must drop the receiver immediately, while TEARDOWN (blocking RTSP)
        // runs on a worker. _teardownTask also serializes the next ConnectCore so the port/session
        // cannot overlap with the old one.
        Publish();
        _teardownTask = Task.Run(() =>
        {
            try
            {
                streamer.RemoveConnection(deviceId);
            }
            catch (Exception ex)
            {
                HostLog.Warn($"[airplay] remove receiver failed: {ex.GetType().Name}: {ex.Message}");
            }
        });
    }

    /// <summary>
    /// P2-51 volume semantics: this is the <em>global</em> level. It overrides every receiver that is
    /// currently streaming and becomes the level applied to receivers that join later
    /// (<see cref="ConnectCore"/> reads <c>_volumePercent</c>); the page clears per-device overrides
    /// when the global slider moves. <see cref="SetVolume(string,int)"/> only touches one receiver
    /// and deliberately does not change this base value.
    /// </summary>
    public void SetVolume(int percent)
    {
        percent = Math.Clamp(percent, 0, 100);
        AirPlayStreamer? streamer;
        lock (_gate)
        {
            _volumePercent = percent;
            for (var i = 0; i < _actives.Count; i++)
            {
                _actives[i] = (_actives[i].Id, _actives[i].Name, percent);
            }

            streamer = _streamer;
        }

        if (streamer is not null)
        {
            try
            {
                streamer.VolumePercent = percent;
            }
            catch (Exception ex)
            {
                HostLog.Warn($"[airplay] volume failed: {ex.GetType().Name}: {ex.Message}");
            }
        }

        Publish();
    }

    /// <summary>
    /// Sets one receiver's volume only (the others keep their own level). Unknown devices are
    /// ignored; an empty id falls back to <see cref="SetVolume(int)"/> (all devices).
    /// </summary>
    public void SetVolume(string deviceId, int percent)
    {
        if (string.IsNullOrEmpty(deviceId))
        {
            SetVolume(percent);
            return;
        }

        percent = Math.Clamp(percent, 0, 100);
        AirPlayStreamer? streamer;
        lock (_gate)
        {
            var index = _actives.FindIndex(active => string.Equals(active.Id, deviceId, StringComparison.Ordinal));
            if (index < 0)
            {
                return;
            }

            _actives[index] = (_actives[index].Id, _actives[index].Name, percent);
            streamer = _streamer;
        }

        if (streamer is not null)
        {
            try
            {
                streamer.SetDeviceVolume(deviceId, percent);
            }
            catch (Exception ex)
            {
                HostLog.Warn($"[airplay] volume failed device={deviceId}: {ex.GetType().Name}: {ex.Message}");
            }
        }

        Publish();
    }

    /// <summary>
    /// Discards audio already queued on every active receiver (pause / seek / track change).
    /// Fire-and-forget: returns when the FLUSH attempts have been dispatched, never throws.
    /// Contract: page sends <c>{v:1,type:'airplay',action:'flush'}</c>; the bridge forwards it here.
    /// </summary>
    public Task FlushAsync()
    {
        AirPlayStreamer? streamer;
        lock (_gate)
        {
            if (_disposed)
            {
                return Task.CompletedTask;
            }
            streamer = _streamer;
        }

        return streamer?.FlushAllAsync() ?? Task.CompletedTask;
    }

    /// <summary>当前投送音源模式（本软件 / 整台电脑 / 指定进程）。</summary>
    public AirPlayCaptureMode CaptureMode
    {
        get
        {
            lock (_gate)
            {
                return _captureMode;
            }
        }
    }

    /// <summary>当前选中的进程 id；0 表示没选（此时按本软件音频投送）。</summary>
    public int CaptureProcessId
    {
        get
        {
            lock (_gate)
            {
                return _captureProcessId;
            }
        }
    }

    /// <summary>
    /// 注册「指定进程 loopback」工厂。<c>App.xaml.cs</c> 注入具体实现：进程采集只在
    /// Windows 10 build 20348+ 可用，工厂拿不到实现时 <see cref="SetCaptureSource"/> 会退回本软件音源。
    /// </summary>
    public void SetProcessCaptureFactory(Func<int, IAirPlayAudioSource?> factory) =>
        _processCaptureFactory = factory;

    /// <summary>列出当前正在出声、可以被单独投送的 App（页面下拉框用）。</summary>
    public IReadOnlyList<AudioAppInfo> ListCaptureApps() => AudioAppCatalog.List();

    /// <summary>
    /// 切换投送音源。音源在 <see cref="AirPlayStreamer.Start"/> 时绑定，改不动正在跑的管线：
    /// 已经在投送时把受影响的接收端拆掉重连（连接队列会接力把每一台连回来），没在投送时下一次
    /// 连接直接生效。耗时与改延迟一样是「一拍静音 + 重新握手」。
    /// </summary>
    public void SetCaptureSource(AirPlayCaptureMode mode, int processId = 0)
    {
        AirPlayCaptureMode previousMode;
        int previousProcessId;
        bool rebuild;
        lock (_gate)
        {
            if (_disposed)
            {
                return;
            }

            previousMode = _captureMode;
            previousProcessId = _captureProcessId;
            _captureMode = mode;
            _captureProcessId = mode == AirPlayCaptureMode.Process ? Math.Max(0, processId) : 0;
            rebuild = _streamer is { IsRunning: true };
        }

        HostLog.Info(
            $"[airplay] capture source {DescribeCapture(previousMode, previousProcessId)} -> " +
            $"{DescribeCapture(mode, _captureProcessId)} ({(rebuild ? "rebuilding session" : "applies on next connect")})");

        if (previousMode == mode && previousProcessId == _captureProcessId)
        {
            return;
        }

        if (rebuild)
        {
            RebuildActiveSessions();
        }

        Publish();
    }

    private static string DescribeCapture(AirPlayCaptureMode mode, int processId) =>
        mode == AirPlayCaptureMode.Process ? $"process#{processId}" : mode.ToString().ToLowerInvariant();

    /// <summary>
    /// 接收端（Siri、手机遥控）发来的命令只存在于 AP2 的 UDP 控制/事件通道上；
    /// 这里把每条连接的 <c>RemoteCommand</c> 汇聚成服务级事件，页面播放器负责执行。
    /// </summary>
    private void AttachRemoteCommands(IAirPlayConnection connection)
    {
        if (connection is Ap2AudioConnection { Connection: { } ap2 })
        {
            ap2.RemoteCommand += OnConnectionRemoteCommand;
            ap2.PlaybackStateChanged += OnConnectionPlaybackState;
        }
    }

    private void OnConnectionPlaybackState(AirPlayPlaybackState state)
    {
        PlaybackStateReceived?.Invoke(state);
    }

    private void OnConnectionRemoteCommand(AirPlayRemoteCommand command)
    {
        HostLog.Info($"[airplay] remote command {command.Kind} raw={command.RawCommand}");
        RemoteCommandReceived?.Invoke(command);
    }

    /// <summary>
    /// 自检：用固定延迟环播一段 440 Hz 正弦，确认本机扬声器那一路能真正出声。
    /// 只由 <c>ZILUX2_MONITOR_SELFTEST=1</c> 触发，正常启动不会跑。
    /// </summary>
    private static void RunLocalMonitorSelfTest()
    {
        LocalMonitorRenderer? monitor = null;
        try
        {
            monitor = new LocalMonitorRenderer(48000, 2, 160);
            monitor.SetGain(0.08f);
            monitor.Start();
            const int rate = 48000;
            const int frames = 512;
            var buffer = new float[frames * 2];
            var phase = 0.0;
            var deadline = Stopwatch.StartNew();
            for (var chunk = 0; chunk < 60; chunk++)
            {
                for (var frame = 0; frame < frames; frame++)
                {
                    var value = (float)Math.Sin(phase) * 0.2f;
                    phase += 2 * Math.PI * 440 / rate;
                    buffer[frame * 2] = value;
                    buffer[frame * 2 + 1] = value;
                }

                monitor.Push(buffer, frames);
                var target = chunk * frames * 1000.0 / rate;
                var wait = (int)(target - deadline.Elapsed.TotalMilliseconds);
                if (wait > 0)
                {
                    Thread.Sleep(wait);
                }
            }

            HostLog.Info(
                $"[airplay] local monitor selftest ok: device={monitor.DeviceRate}Hz " +
                $"target={monitor.TargetDelayMilliseconds}ms queued={monitor.QueuedMilliseconds:F0}ms " +
                $"underruns={monitor.UnderrunFrames} dropped={monitor.DroppedFrames}");
        }
        catch (Exception ex)
        {
            HostLog.Warn($"[airplay] local monitor selftest failed: {ex.GetType().Name}: {ex.Message}");
        }
        finally
        {
            try { monitor?.Dispose(); } catch (Exception) { /* ignore */ }
        }
    }

    private static int LoadMirrorTrim()
    {
        try
        {
            var path = MirrorTrimPath;
            if (!File.Exists(path))
            {
                return 0;
            }

            return int.TryParse(File.ReadAllText(path).Trim(), out var saved) ? Math.Clamp(saved, -400, 400) : 0;
        }
        catch (Exception)
        {
            return 0;
        }
    }

    private void SaveMirrorTrim(int value)
    {
        try
        {
            var path = MirrorTrimPath;
            var dir = Path.GetDirectoryName(path);
            if (!string.IsNullOrEmpty(dir))
            {
                Directory.CreateDirectory(dir);
            }

            File.WriteAllText(path, value.ToString(System.Globalization.CultureInfo.InvariantCulture));
        }
        catch (Exception ex)
        {
            HostLog.Warn($"[airplay] mirror trim save failed: {ex.GetType().Name}: {ex.Message}");
        }
    }

    /// <summary>
    /// 微调「本机 + 投送」里本机那一路的延迟：正值让本机更晚（拉回声），负值让本机更早。
    /// 只改延迟环的目标深度，不重建会话，投送不中断。
    /// </summary>
    public void SetMirrorTrim(int milliseconds)
    {
        var value = Math.Clamp(milliseconds, -400, 400);
        if (Interlocked.Exchange(ref _mirrorTrimMilliseconds, value) == value)
        {
            return;
        }

        SaveMirrorTrim(value);

        var monitor = _streamer?.Monitor;
        var baseDelay = _mirrorBaseDelayMilliseconds;
        if (monitor is not null && baseDelay > 0)
        {
            monitor.SetTargetDelay(baseDelay + value);
            HostLog.Info($"[airplay] mirror trim {value}ms -> local delay {baseDelay + value}ms");
        }

        Publish();
    }

    /// <summary>
    /// 「本机 + 投送」：把同一份 tap PCM 也送到默认扬声器，并延迟「接收端 latency + 缓冲目标」，
    /// 让本机音与接收端出来的音大致重合。失败只记日志，不影响投送本身。
    /// </summary>
    private void AttachLocalMonitor(AirPlayStreamer streamer, IAirPlayConnection? connection = null)
    {
        AirPlayCaptureMode mode;
        lock (_gate)
        {
            mode = _captureMode;
        }

        if (mode != AirPlayCaptureMode.Mirror)
        {
            return;
        }

        try
        {
            // 基准 = 接收端真正在用的 latency + 本机缓冲目标 + 打包/网络余量，用户微调再叠加。
            // 接收端可能把 latencyMin 抬高（HomePod 常见），这时按回执值算，否则本机会偏早、听成双声。
            // 实测（2026-12-10 04:19 那段日志）本机能对上的是「请求延迟 + 发送缓冲」：用户把
            // 350ms 一路拉到 150–200ms 才重合，正是 120 + 60。接收端回执的 latencyMin 有时比它自己
            // 真正播出的时间还大，照它算会把本机推晚，所以这里只用请求值 + 环深度。
            var receiverLatency = streamer.ReceiverLatencyMilliseconds;
            var baseDelay = Math.Clamp(receiverLatency + BufferTargetMilliseconds + MirrorPacketAllowanceMilliseconds, 20, 2000);
            _mirrorBaseDelayMilliseconds = baseDelay;
            var delay = Math.Clamp(baseDelay + Volatile.Read(ref _mirrorTrimMilliseconds), 20, 3000);
            var monitor = new LocalMonitorRenderer(_audioTap.SampleRate, _audioTap.Channels, delay);
            monitor.Start();
            // 本机音量独立：不跟随 AirPlay 的音量滑杆，直接吃系统音量。
            monitor.SetGain(1f);
            streamer.Monitor = monitor;
            HostLog.Info($"[airplay] local monitor started delay={delay}ms device={monitor.DeviceRate}Hz target={monitor.TargetDelayMilliseconds}ms engineLatency={monitor.EngineLatencyMilliseconds:F1}ms");
        }
        catch (Exception ex)
        {
            HostLog.Warn($"[airplay] local monitor unavailable: {ex.GetType().Name}: {ex.Message}");
        }
    }

    /// <summary>
    /// 把当前音源模式翻成一个可被 <see cref="AirPlayStreamer"/> 拉取的 PCM 源：
    /// <c>null</c> 交给 streamer 自己建 <see cref="LoopbackCapture"/>（整机），否则用页面 tap 或
    /// 指定进程 loopback。
    /// </summary>
    private IAirPlayAudioSource? CreateCaptureSource() => CreateCaptureSource(out _);

    /// <summary>
    /// 构建当前音源的采集端。<paramref name="ownsSource"/> 为 true 表示这是本会话新建的采集
    /// （per-process loopback），流结束时要由 streamer 释放；页面 tap 是长生命周期对象，不释放。
    /// </summary>
    private IAirPlayAudioSource? CreateCaptureSource(out bool ownsSource)
    {
        ownsSource = false;
        AirPlayCaptureMode mode;
        int processId;
        Func<int, IAirPlayAudioSource?>? factory;
        lock (_gate)
        {
            mode = _captureMode;
            processId = _captureProcessId;
            factory = _processCaptureFactory;
        }

        switch (mode)
        {
            case AirPlayCaptureMode.System:
                HostLog.Info("[airplay] capture source: system loopback (whole computer)");
                return null;
            case AirPlayCaptureMode.Mirror:
                // 本机 + 投送：音源仍是页面 tap，本机那一路由 LocalMonitorRenderer 按延迟补出来。
                HostLog.Info("[airplay] capture source: in-app audio mirrored to local speakers");
                return _audioTap;
            case AirPlayCaptureMode.Process when processId > 0 && factory is not null:
                try
                {
                    var source = factory(processId);
                    if (source is not null)
                    {
                        ownsSource = true;
                        HostLog.Info($"[airplay] capture source: process pid={processId}");
                        return source;
                    }

                    HostLog.Warn($"[airplay] capture source: process pid={processId} unavailable, using in-app audio");
                }
                catch (Exception ex) when (ex is not OutOfMemoryException)
                {
                    HostLog.Warn(
                        $"[airplay] capture source: process pid={processId} failed " +
                        $"{ex.GetType().Name}: {ex.Message}; using in-app audio");
                }

                break;
        }

        return _audioTap;
    }

    /// <summary>
    /// 拆掉所有已在投送的接收端再按连接队列重新连回来（换音源时音源只能在 Start 时绑定）。
    /// 走 <see cref="_hotLatencyUntil"/> 把这次断开标成「预期内」，免得触发自动重连和错误横幅。
    /// </summary>
    private void RebuildActiveSessions()
    {
        List<(string Id, string? Password)> targets;
        lock (_gate)
        {
            targets = new List<(string, string?)>(_actives.Count);
            foreach (var active in _actives)
            {
                targets.Add((active.Id, _passwords.TryGetValue(active.Id, out var password) ? password : null));
                _hotLatencyUntil[active.Id] = Environment.TickCount64 + 20_000;
            }
        }

        foreach (var (id, password) in targets)
        {
            HostLog.Info($"[airplay] rebuilding session for capture change device={id}");
            DisconnectDevice(id);
            Connect(id, password);
        }
    }

    /// <summary>
    /// Changes the requested AirPlay 2 output latency (100–600 ms, clamped). The receiver buffer is
    /// negotiated in the stream SETUP, so a live session cannot be retuned in place: when the value
    /// changes while that receiver is streaming, its session is rebuilt after a short debounce and
    /// the new latency is negotiated (roughly one second of silence). Changes for a receiver that is
    /// not streaming simply apply on its next connect. Passing a device id stores a per-device
    /// override (the settings panel exposes this per row); without one the process-wide default is
    /// updated and every streaming receiver is rebuilt.
    /// </summary>
    public void SetLatency(int milliseconds, string? deviceId = null)
    {
        var value = Math.Clamp(milliseconds, 100, 600);
        int previous;
        bool streaming;
        lock (_gate)
        {
            if (string.IsNullOrEmpty(deviceId))
            {
                previous = _latencyMilliseconds;
                _latencyMilliseconds = value;
            }
            else
            {
                previous = _deviceLatency.TryGetValue(deviceId, out var stored) ? stored : _latencyMilliseconds;
                _deviceLatency[deviceId] = value;
            }

            streaming = _state == AirPlayState.Streaming;
        }

        if (value != previous)
        {
            var mode = streaming ? "re-negotiating live session" : "applies on next connect";
            HostLog.Info($"[airplay] latency {previous}ms -> {value}ms device={deviceId ?? "default"} ({mode})");
        }

        Publish();

        if (value != previous && streaming)
        {
            ScheduleLatencyApply(deviceId);
        }
    }

    /// <summary>
    /// Keeps a group aligned: a receiver joining while others already stream inherits the largest
    /// latency in the group. Mismatched buffers make the same track leave different speakers at
    /// different moments, which is exactly what a multi-room setup must avoid.
    /// </summary>
    private int AlignLatencyForGroup(string deviceId)
    {
        int own, groupMax;
        lock (_gate)
        {
            own = _deviceLatency.TryGetValue(deviceId, out var stored) ? stored : _latencyMilliseconds;
            groupMax = own;
            foreach (var active in _actives)
            {
                if (string.Equals(active.Id, deviceId, StringComparison.Ordinal))
                {
                    continue;
                }

                groupMax = Math.Max(
                    groupMax,
                    _deviceLatency.TryGetValue(active.Id, out var other) ? other : _latencyMilliseconds);
            }

            if (groupMax > own)
            {
                _deviceLatency[deviceId] = groupMax;
            }
        }

        if (groupMax > own)
        {
            HostLog.Info($"[airplay] latency aligned device={deviceId} {own}ms -> {groupMax}ms (group)");
        }

        return groupMax;
    }

    /// <summary>
    /// Bumps the stored latency of a receiver that just lost its session, so the next connect asks
    /// for a larger receiver buffer. Capped at 600 ms and only logged when it actually changes.
    /// </summary>
    private void RaiseLatencyAfterLoss(string deviceId)
    {
        int previous, raised;
        lock (_gate)
        {
            previous = _deviceLatency.TryGetValue(deviceId, out var stored) ? stored : _latencyMilliseconds;
            raised = Math.Min(600, previous + 40);
            if (raised > previous)
            {
                _deviceLatency[deviceId] = raised;
            }
        }

        if (raised > previous)
        {
            HostLog.Info($"[airplay] latency raised for unstable device={deviceId} {previous}ms -> {raised}ms (next connect)");
        }
    }

    /// <summary>Latency that the next connection to <paramref name="deviceId"/> will request.</summary>
    public int LatencyForDevice(string? deviceId)
    {
        lock (_gate)
        {
            if (!string.IsNullOrEmpty(deviceId) && _deviceLatency.TryGetValue(deviceId, out var stored))
            {
                return stored;
            }

            return _latencyMilliseconds;
        }
    }

    /// <summary>
    /// Sets the sender-side jitter buffer target (40–400 ms) of the running stream. Lower trades
    /// drop-out tolerance for latency; the change is immediate (the capture loop trims to it).
    /// </summary>
    public void SetBufferTarget(int milliseconds)
    {
        var value = Math.Clamp(milliseconds, 40, 400);
        AirPlayStreamer? streamer;
        int previous;
        lock (_gate)
        {
            previous = _bufferTargetMilliseconds;
            _bufferTargetMilliseconds = value;
            _autoBufferTarget = false;
            streamer = _streamer;
        }

        if (streamer is not null)
        {
            // Manual wins over automatic: the streamer stops adapting until the panel turns it back on.
            streamer.AutoBufferTarget = false;
            streamer.BufferTargetMilliseconds = value;
        }

        if (value != previous)
        {
            HostLog.Info($"[airplay] buffer target {previous}ms -> {value}ms (manual)");
        }

        Publish();
    }

    /// <summary>
    /// Turns adaptive buffering on or off. When on, the streamer keeps the configured value as a
    /// starting point and moves it by ±10–20 ms against measured underruns.
    /// </summary>
    public void SetAutoBuffer(bool enabled)
    {
        AirPlayStreamer? streamer;
        bool previous;
        lock (_gate)
        {
            previous = _autoBufferTarget;
            _autoBufferTarget = enabled;
            streamer = _streamer;
        }

        if (streamer is not null)
        {
            streamer.AutoBufferTarget = enabled;
        }

        if (previous != enabled)
        {
            HostLog.Info($"[airplay] adaptive buffer {(enabled ? "on" : "off")}");
        }

        Publish();
    }

    /// <summary>
    /// Forwards a now-playing snapshot from the page. Metadata is pushed when the track changes and
    /// the playhead at most once per second (or immediately after a seek), so the 5 Hz media report
    /// never floods the RTSP session.
    /// </summary>
    public void UpdateNowPlaying(AirPlayTrackMetadata metadata)
    {
        if (!metadata.HasTrack)
        {
            return;
        }

        AirPlayStreamer? streamer;
        bool trackChanged;
        bool progressDue;
        var now = DateTime.UtcNow;
        lock (_gate)
        {
            var previous = _metadata;
            trackChanged = previous is null || !previous.SameTrack(metadata);
            progressDue = trackChanged
                          || (now - _lastProgressUtc).TotalSeconds >= 1.0
                          || Math.Abs((metadata.Position - _lastProgressPosition).TotalSeconds) > 3.0;
            _metadata = metadata;
            if (progressDue)
            {
                _lastProgressUtc = now;
                _lastProgressPosition = metadata.Position;
            }

            streamer = _streamer;
        }

        if (streamer is null)
        {
            return;
        }

        if (trackChanged)
        {
            HostLog.Info($"[airplay] now playing \"{metadata.Title}\" — {metadata.Artist}");
            streamer.BroadcastMetadata(metadata);
        }

        if (progressDue)
        {
            streamer.BroadcastProgress(metadata.Position, metadata.Duration);
        }
    }

    /// <summary>
    /// Pushes cover art to every receiver. <paramref name="key"/> deduplicates the host's artwork
    /// pipeline (normally the source URL), so the JPEG is only re-sent when the cover changes.
    /// </summary>
    public void PushArtwork(string key, byte[] jpeg)
    {
        if (jpeg.Length == 0)
        {
            return;
        }

        AirPlayStreamer? streamer;
        lock (_gate)
        {
            if (_artwork is not null && string.Equals(_artworkKey, key, StringComparison.Ordinal))
            {
                return;
            }

            _artworkKey = key;
            _artwork = jpeg;
            streamer = _streamer;
        }

        streamer?.BroadcastArtwork(jpeg);
    }

    /// <summary>Re-pushes the cached metadata/artwork/playhead after a receiver joins or reconnects.</summary>
    private void PushNowPlaying()
    {
        AirPlayStreamer? streamer;
        AirPlayTrackMetadata? metadata;
        byte[]? artwork;
        lock (_gate)
        {
            streamer = _streamer;
            metadata = _metadata;
            artwork = _artwork;
        }

        if (streamer is null)
        {
            return;
        }

        if (metadata is not null)
        {
            // 连接前就已在播放的曲目不会有「换歌」日志（第 962 行只在推流中记），这里补一条，
            // 否则 host.log 里看不到接收端实际拿到了什么。
            HostLog.Info($"[airplay] now playing \"{metadata.Title}\" — {metadata.Artist}");
            streamer.BroadcastMetadata(metadata);
            streamer.BroadcastProgress(metadata.Position, metadata.Duration);
        }

        if (artwork is not null)
        {
            streamer.BroadcastArtwork(artwork);
        }
    }

    /// <summary>Sender/receiver counters for the "投送诊断" block (host.log gets the same numbers).</summary>
    public AirPlayStats GetStats()
    {
        AirPlayStreamer? streamer;
        string state;
        int latency;
        int buffer;
        int attempts;
        lock (_gate)
        {
            streamer = _streamer;
            state = _state.ToString().ToLowerInvariant();
            latency = _latencyMilliseconds;
            buffer = _bufferTargetMilliseconds;
            attempts = Volatile.Read(ref _reconnectAttempts);
        }

        return streamer?.CreateStats(state, latency, attempts)
               ?? new AirPlayStats
               {
                   State = state,
                   LatencyMilliseconds = latency,
                   BufferMilliseconds = buffer,
                   ReconnectAttempts = attempts,
               };
    }

    /// <summary>
    /// Cancels a scheduled auto-reconnect (and returns true when one was pending) so an explicit
    /// disconnect or reconnect never races the background retry loop.
    /// </summary>
    private bool CancelAutoReconnect(string? deviceId = null)
    {
        if (_occupied)
        {
            ExitOccupied("user cancelled");
        }

        CancellationTokenSource[] pending;
        lock (_gate)
        {
            if (_reconnects.Count == 0)
            {
                return false;
            }

            if (!string.IsNullOrEmpty(deviceId))
            {
                if (!_reconnects.Remove(deviceId, out var one))
                {
                    return false;
                }

                pending = new[] { one };
            }
            else
            {
                pending = _reconnects.Values.ToArray();
                _reconnects.Clear();
            }
        }

        // The owning loop observes cancellation and disposes its own source; disposing here could
        // race its pending Task.Delay registration.
        foreach (var cts in pending)
        {
            try { cts.Cancel(); }
            catch (ObjectDisposedException) { }
        }

        return true;
    }

    /// <summary>
    /// Debounces a latency change into one session rebuild per receiver. Slider drags fire several
    /// updates in a row; only the last value should cost a handshake, so an older pending rebuild is
    /// cancelled and replaced.
    /// </summary>
    private void ScheduleLatencyApply(string? deviceId)
    {
        var key = deviceId ?? "*";
        CancellationTokenSource cts;
        lock (_gate)
        {
            if (_latencyApplies.Remove(key, out var previous))
            {
                // The owning task observes cancellation and disposes its own source.
                try { previous.Cancel(); }
                catch (ObjectDisposedException) { }
            }

            cts = new CancellationTokenSource();
            _latencyApplies[key] = cts;
        }

        _ = Task.Run(() => ApplyLatencyAsync(deviceId, key, cts));
    }

    /// <summary>Cancels every pending latency rebuild (disconnect, dispose, explicit reconnect).</summary>
    private void CancelLatencyApplies()
    {
        CancellationTokenSource[] pending;
        lock (_gate)
        {
            if (_latencyApplies.Count == 0)
            {
                return;
            }

            pending = _latencyApplies.Values.ToArray();
            _latencyApplies.Clear();
        }

        foreach (var cts in pending)
        {
            try { cts.Cancel(); }
            catch (ObjectDisposedException) { }
        }
    }

    /// <summary>True while a receiver's session is being rebuilt for a latency change.</summary>
    private bool IsHotLatency(string deviceId)
    {
        lock (_gate)
        {
            if (!_hotLatencyUntil.TryGetValue(deviceId, out var until))
            {
                return false;
            }

            if (until > Environment.TickCount64)
            {
                return true;
            }

            _hotLatencyUntil.Remove(deviceId);
            return false;
        }
    }

    /// <summary>
    /// Rebuilds the sessions of the affected receivers so the new latency reaches their SETUP. The
    /// old connection is torn down first (a second session to the same device would play twice);
    /// the streamer is only stopped when the last receiver goes away.
    /// </summary>
    private async Task ApplyLatencyAsync(string? deviceId, string key, CancellationTokenSource cts)
    {
        var token = cts.Token;
        try
        {
            await Task.Delay(TimeSpan.FromMilliseconds(500), token).ConfigureAwait(false);

            List<string> targets;
            lock (_gate)
            {
                if (_disposed || _state != AirPlayState.Streaming)
                {
                    return;
                }

                targets = deviceId is null
                    ? _actives.Select(active => active.Id).ToList()
                    : _actives
                        .Where(active => string.Equals(active.Id, deviceId, StringComparison.Ordinal))
                        .Select(active => active.Id)
                        .ToList();
            }

            // 先把要重建的设备全部停掉，再交给连接队列逐台接力：旧实现是 for 里 Disconnect+Connect，
            // 而 Connect 内部会取消上一台的握手，于是多设备只剩最后一台真正连上。
            var rebuild = new List<(string Id, string? Password, int Latency)>();
            foreach (var id in targets)
            {
                token.ThrowIfCancellationRequested();

                string? password;
                int latency;
                lock (_gate)
                {
                    _passwords.TryGetValue(id, out password);
                    latency = _deviceLatency.TryGetValue(id, out var stored) ? stored : _latencyMilliseconds;
                    _hotLatencyUntil[id] = Environment.TickCount64 + 20_000;
                }

                rebuild.Add((id, password, latency));
                HostLog.Info($"[airplay] applying latency {latency}ms device={id}: rebuilding session");
                DisconnectDevice(id);
            }

            foreach (var entry in rebuild)
            {
                token.ThrowIfCancellationRequested();
                Connect(entry.Id, entry.Password);
            }
        }
        catch (OperationCanceledException)
        {
            // Superseded by a newer value or by an explicit disconnect.
        }
        catch (Exception ex)
        {
            HostLog.Warn($"[airplay] latency apply failed: {ex.GetType().Name}: {ex.Message}");
        }
        finally
        {
            lock (_gate)
            {
                if (_latencyApplies.TryGetValue(key, out var current) && ReferenceEquals(current, cts))
                {
                    _latencyApplies.Remove(key);
                }
            }

            cts.Dispose();
        }
    }

    /// <summary>
    /// Schedules a bounded auto-reconnect for one receiver. Skipped when the device disappeared from
    /// discovery, is already streaming, or a retry loop for it is still running. The loop rebuilds a
    /// streamer when the dropped receiver was the last one, otherwise it re-attaches to the live one.
    /// </summary>
    private void ScheduleAutoReconnect(string deviceId)
    {
        if (_disposed || string.IsNullOrEmpty(deviceId))
        {
            return;
        }

        CancellationTokenSource cts;
        CancellationToken sessionToken;
        lock (_gate)
        {
            if (_disposed || _reconnects.ContainsKey(deviceId))
            {
                return;
            }

            if (!_devices.Any(d => string.Equals(d.Id, deviceId, StringComparison.Ordinal))
                || _actives.Any(active => string.Equals(active.Id, deviceId, StringComparison.Ordinal)))
            {
                return;
            }

            if (_sessionCts is null)
            {
                // 没有进行中的会话（用户刚点了停止，收尾线程晚一步才报 ConnectionLost）：不重连。
                HostLog.Info($"[airplay] auto-reconnect skipped: no live session id={deviceId}");
                return;
            }

            sessionToken = _sessionCts.Token;
            cts = new CancellationTokenSource();
            _reconnects[deviceId] = cts;
        }

        var linked = CancellationTokenSource.CreateLinkedTokenSource(cts.Token, sessionToken);
        HostLog.Info($"[airplay] auto-reconnect scheduled id={deviceId}");
        _ = Task.Run(() => ReconnectLoopAsync(deviceId, cts, linked));
    }

    private async Task ReconnectLoopAsync(string deviceId, CancellationTokenSource cts, CancellationTokenSource linked)
    {
        var token = linked.Token;
        var delays = new List<int> { 1, 2, 4, 8, 15 };
        try
        {
            for (var attempt = 0; attempt < delays.Count; attempt++)
            {
                await Task.Delay(TimeSpan.FromSeconds(delays[attempt]), token).ConfigureAwait(false);
                token.ThrowIfCancellationRequested();

                AirPlayDeviceInfo? device;
                lock (_gate)
                {
                    device = _devices.FirstOrDefault(d => string.Equals(d.Id, deviceId, StringComparison.Ordinal));
                    if (_actives.Any(active => string.Equals(active.Id, deviceId, StringComparison.Ordinal)))
                    {
                        HostLog.Info($"[airplay] auto-reconnect stopped: device is streaming again id={deviceId}");
                        return;
                    }
                }

                if (device is null)
                {
                    HostLog.Info($"[airplay] auto-reconnect stopped: device is gone id={deviceId}");
                    return;
                }

                Interlocked.Increment(ref _reconnectAttempts);
                HostLog.Info($"[airplay] reconnect attempt {attempt + 1}/{delays.Count} device={device.Name} occupied={_occupied}");
                try
                {
                    await ReconnectOnceAsync(device, token).ConfigureAwait(false);
                    ExitOccupied($"reconnected to {device.Name}");
                    return;
                }
                catch (OperationCanceledException)
                {
                    throw;
                }
                catch (Exception ex)
                {
                    HostLog.Warn($"[airplay] reconnect failed device={device.Name}: {ex.GetType().Name}: {ex.Message}");

                    // 接收端还被占着：继续等，别 30 秒就放弃。
                    if (_occupied && delays.Count < 65)
                    {
                        delays.Add(10);
                    }
                }
            }

            HostLog.Warn($"[airplay] auto-reconnect gave up id={deviceId}");
            bool stillStreaming;
            lock (_gate)
            {
                stillStreaming = _state == AirPlayState.Streaming;
            }

            if (stillStreaming)
            {
                SetTransientError("network", "设备已断开，自动重连未能恢复");
            }
        }
        catch (OperationCanceledException)
        {
            HostLog.Info($"[airplay] auto-reconnect cancelled id={deviceId}");
        }
        finally
        {
            lock (_gate)
            {
                if (_reconnects.TryGetValue(deviceId, out var current) && ReferenceEquals(current, cts))
                {
                    _reconnects.Remove(deviceId);
                }
            }

            cts.Dispose();
            linked.Dispose();
        }
    }

    private Task ReconnectOnceAsync(AirPlayDeviceInfo device, CancellationToken token)
    {
        string? password;
        bool hasSession;
        lock (_gate)
        {
            _passwords.TryGetValue(device.Id, out password);
            hasSession = _sessionCts is { IsCancellationRequested: false };
        }

        if (!hasSession)
        {
            HostLog.Info($"[airplay] reconnect aborted: session ended device={device.Name}");
            return Task.CompletedTask;
        }

        var target = new RaopTarget
        {
            Name = device.Name,
            Host = device.Host,
            Port = device.Port,
            RequiresPassword = device.RequiresPassword,
            HardwareAddress = device.HardwareAddress,
        };
        var options = new RaopOptions
        {
            Password = string.IsNullOrEmpty(password) ? null : password,
            ReceiverLatencyMilliseconds = AlignLatencyForGroup(device.Id),
            GroupId = device.GroupId,
        };

        var connection = ConnectTransport(device, target, options, token);
        if (token.IsCancellationRequested)
        {
            connection.Dispose();
            throw new OperationCanceledException(token);
        }

        AttachRemoteCommands(connection);

        AirPlayStreamer? existing;
        lock (_gate)
        {
            existing = _streamer;
        }

        if (existing is { IsRunning: true })
        {
            existing.AddConnection(device.Id, connection);
            existing.ReceiverLatencyMilliseconds = Math.Max(
                existing.ReceiverLatencyMilliseconds,
                options.ReceiverLatencyMilliseconds);
        }
        else
        {
            var encoder = connection is Ap2AudioConnection && _airPlay2EncoderFactory is not null
                ? _airPlay2EncoderFactory()
                : _encoderFactory();
            var streamer = new AirPlayStreamer(encoder)
            {
                BufferTargetMilliseconds = BufferTargetMilliseconds,
                AutoBufferTarget = AutoBufferTarget,
                ReceiverLatencyMilliseconds = options.ReceiverLatencyMilliseconds,
            };
            streamer.Faulted += OnStreamerFaulted;
            streamer.ConnectionLost += OnConnectionLost;
            streamer.VolumePercent = Volatile.Read(ref _volumePercent);
            _audioTap.Reset();
            var captureSource = CreateCaptureSource(out var ownsCaptureSource);
            AttachLocalMonitor(streamer, connection);
            streamer.Start(
                new[] { new AirPlayConnectionTarget(device.Id, connection) },
                captureSource,
                ownsCaptureSource);
            connection = null; // owned by the streamer

            lock (_gate)
            {
                _streamer = streamer;
            }
        }

        lock (_gate)
        {
            if (!_actives.Any(active => string.Equals(active.Id, device.Id, StringComparison.Ordinal)))
            {
                _actives.Add((device.Id, device.Name, Volatile.Read(ref _volumePercent)));
            }

            _state = AirPlayState.Streaming;
            _code = null;
            _error = null;
        }

        HostLog.Info($"[airplay] reconnect succeeded device={device.Name}");
        Publish();
        PushNowPlaying();
        return Task.CompletedTask;
    }

    public void Dispose()
    {
        if (_disposed)
        {
            return;
        }

        _disposed = true;
        _systemMuteTimer?.Dispose();
        _systemMuteTimer = null;
        if (_systemMuteApplied)
        {
            _systemMuteApplied = false;
            SystemAudioOutputService.SetDefaultMute(false);
        }

        CancelAutoReconnect();
        CancelLatencyApplies();
        if (_discovery is not null)
        {
            _discovery.DevicesChanged -= OnDevicesChanged;
        }

        CancelConnect();

        // Exit path: give the cancelled connect a bounded chance to release sockets before the
        // streamer/discovery are torn down. (CancelConnect itself must not block the UI thread.)
        var connectTask = _connectTask;
        if (connectTask is not null && !connectTask.IsCompleted && connectTask.Id != Task.CurrentId)
        {
            try
            {
                connectTask.Wait(TimeSpan.FromSeconds(3));
            }
            catch (AggregateException)
            {
                // ConnectCore reports its own failures.
            }
        }

        // Let an in-flight background teardown finish first: it may still own the streamer's
        // threads, UDP ports and the shared PTP lease.
        if (!_teardownTask.IsCompleted)
        {
            try
            {
                _teardownTask.Wait(TimeSpan.FromSeconds(3));
            }
            catch (AggregateException)
            {
                // StopStreamer never throws; the wait is best effort.
            }
        }

        AirPlayStreamer? streamer;
        CancellationTokenSource? session;
        lock (_gate)
        {
            streamer = _streamer;
            _streamer = null;
            _actives.Clear();
            _state = AirPlayState.Idle;
            session = _sessionCts;
            _sessionCts = null;
        }

        if (session is not null)
        {
            try
            {
                session.Cancel();
                session.Dispose();
            }
            catch
            {
                // ignored: process is exiting
            }
        }

        if (streamer is not null)
        {
            try
            {
                streamer.Dispose();
            }
            catch (Exception ex)
            {
                HostLog.Warn($"[airplay] streamer dispose failed: {ex.GetType().Name}: {ex.Message}");
            }
        }

        try
        {
            _discovery?.Dispose();
        }
        catch (Exception ex)
        {
            HostLog.Warn($"[airplay] discovery dispose failed: {ex.GetType().Name}: {ex.Message}");
        }

        HostLog.Info("[airplay] service disposed");
    }

    private void ConnectCore(AirPlayDeviceInfo device, string? password, CancellationToken token)
    {
        if (token.IsCancellationRequested)
        {
            return;
        }

        // A previous session may still be sending TEARDOWN and releasing its UDP ports / PTP
        // lease in the background. Give it a bounded head start before opening a new session.
        if (!_teardownTask.IsCompleted)
        {
            try
            {
                _teardownTask.Wait(TimeSpan.FromSeconds(3));
            }
            catch (AggregateException)
            {
                // StopStreamer never throws; the wait is best effort.
            }
        }

        AirPlayStreamer? streamer = null;
        IAirPlayConnection? connection = null;
        try
        {
            var target = new RaopTarget
            {
                Name = device.Name,
                Host = device.Host,
                Port = device.Port,
                RequiresPassword = device.RequiresPassword,
                HardwareAddress = device.HardwareAddress,
            };
            var options = new RaopOptions
            {
                Password = string.IsNullOrEmpty(password) ? null : password,
                ReceiverLatencyMilliseconds = AlignLatencyForGroup(device.Id),
                // HomePod 立体声对：两只共享同一个 gid，AP2 用它当 groupUUID，接收端才会当一组播。
                GroupId = device.GroupId,
            };


            HostLog.Info($"[airplay] connect {device.Host}:{device.Port} name={device.Name} ap2={device.SupportsAirPlay2}");
            connection = ConnectTransport(device, target, options, token);
            if (token.IsCancellationRequested)
            {
                connection.Dispose();
                return;
            }

            AttachRemoteCommands(connection);

            AirPlayStreamer? existing;
            lock (_gate)
            {
                existing = _streamer;
            }

            if (existing is not null && existing.IsRunning)
            {
                // Another receiver is already streaming: attach to the same capture pipeline and
                // packet timeline so every device plays the exact same audio.
                existing.AddConnection(device.Id, connection);
                existing.ReceiverLatencyMilliseconds = Math.Max(
                    existing.ReceiverLatencyMilliseconds,
                    LatencyForDevice(device.Id));
                connection = null; // owned by the streamer from here on
                lock (_gate)
                {
                    if (!_actives.Any(active => string.Equals(active.Id, device.Id, StringComparison.Ordinal)))
                    {
                        _actives.Add((device.Id, device.Name, Volatile.Read(ref _volumePercent)));
                    }

                    _state = AirPlayState.Streaming;
                    _code = null;
                    _error = null;
                }

                HostLog.Info($"[airplay] receiver added device={device.Name} actives={Status.ActiveCount}");
                Publish();
                PushNowPlaying();
                return;
            }

            // AirPlay 2 realtime streams are decoded as ALAC and ignore the advertised
            // format, so that transport needs the uncompressed-access ("escape") encoder
            // instead of the classic compressed ALAC encoder.
            var encoder = connection is Ap2AudioConnection && _airPlay2EncoderFactory is not null
                ? _airPlay2EncoderFactory()
                : _encoderFactory();
            streamer = new AirPlayStreamer(encoder);
            streamer.Faulted += OnStreamerFaulted;
            streamer.ConnectionLost += OnConnectionLost;
            streamer.VolumePercent = Volatile.Read(ref _volumePercent);
            streamer.BufferTargetMilliseconds = BufferTargetMilliseconds;
            streamer.AutoBufferTarget = AutoBufferTarget;
            streamer.ReceiverLatencyMilliseconds = LatencyForDevice(device.Id);
            // The page starts tapping as soon as we enter "connecting" and keeps pushing in real
            // time while the handshake runs; that stale audio is roughly the handshake duration of
            // extra latency, so throw it away right before the streamer starts pulling.
            _audioTap.Reset();
            var captureSource = CreateCaptureSource(out var ownsCaptureSource);
            AttachLocalMonitor(streamer, connection);
            streamer.Start(
                new[] { new AirPlayConnectionTarget(device.Id, connection) },
                captureSource,
                ownsCaptureSource);
            connection = null; // owned by the streamer from here on

            lock (_gate)
            {
                if (!token.IsCancellationRequested && !_disposed)
                {
                    _streamer = streamer;
                    _state = AirPlayState.Streaming;
                    _actives.Clear();
                    _actives.Add((device.Id, device.Name, Volatile.Read(ref _volumePercent)));
                    _code = null;
                    _error = null;

                    // 新会话：旧的停止信号作废，后续掉线重连都挂在这条生命周期上。
                    _sessionCts?.Dispose();
                    _sessionCts = new CancellationTokenSource();
                }
            }

            if (token.IsCancellationRequested || _disposed)
            {
                streamer.Dispose();
                return;
            }

            HostLog.Info($"[airplay] streaming started device={device.Name} volume={_volumePercent}");
            Publish();
            PushNowPlaying();
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            if (token.IsCancellationRequested || _disposed)
            {
                TryDispose(connection);
                streamer?.Dispose();
                return;
            }

            HostLog.Error("[airplay] connect failed", ex);
            try
            {
                TryDispose(connection);
                streamer?.Dispose();
            }
            catch
            {
                // ignored: already reporting the original failure
            }

            var (code, message) = MapError(ex);
            if (_streamer is { IsRunning: true })
            {
                // A second receiver failed to join while the first one keeps playing: restore the
                // streaming state (Connect published "connecting" for the add) and report a
                // transient error without tearing the working stream down.
                lock (_gate)
                {
                    if (_state == AirPlayState.Connecting)
                    {
                        _state = AirPlayState.Streaming;
                    }
                }
                SetTransientError(code, message);
            }
            else
            {
                SetError(code, message);
            }
        }
    }

    /// <summary>
    /// Picks the transport for a device: AirPlay 2 (HAP) when the receiver advertises it and a
    /// factory is wired up, otherwise the classic RAOP handshake. AirPlay 2 failures fall back so a
    /// device that merely advertises the bit but rejects pairing still works on the legacy path.
    /// </summary>
    private IAirPlayConnection ConnectTransport(AirPlayDeviceInfo device, RaopTarget target, RaopOptions options, CancellationToken token)
    {
        if (device.SupportsAirPlay2 && _airPlay2Factory is not null)
        {
            try
            {
                HostLog.Info("[airplay] trying airplay2 transport");
                var connection = _airPlay2Factory(target, options);
                if (connection is not null)
                {
                    return connection;
                }
            }
            catch (Exception ex) when (ex is not OperationCanceledException)
            {
                if (token.IsCancellationRequested)
                {
                    throw;
                }

                HostLog.Warn($"[airplay] airplay2 transport failed: {ex.GetType().Name}: {ex.Message}");

                // macOS "AirPlay Receiver" rejects transient pairing with HTTP 470 and expects the
                // on-screen PIN instead. The PIN prompt must run inside the retry's pin provider:
                // /pair-pin-start (which makes the receiver display the code) happens just before
                // the provider is invoked, so asking earlier can show a code that is not on screen.
                if (_airPlay2PinFactory is not null && IsPairingRequiresPin(ex))
                {
                    try
                    {
                        HostLog.Info($"[airplay] retrying airplay2 transport with PIN device={device.Name}");
                        return _airPlay2PinFactory(target, options, _ => Task.FromResult(RequestPin(device, token)));
                    }
                    catch (Exception pinEx) when (pinEx is not OperationCanceledException)
                    {
                        if (token.IsCancellationRequested)
                        {
                            throw;
                        }
                        HostLog.Warn($"[airplay] airplay2 PIN retry failed: {pinEx.GetType().Name}: {pinEx.Message}");
                    }
                }

                HostLog.Warn("[airplay] falling back to RAOP transport");
            }
        }

        return RaopConnection.Connect(target, options);
    }

    private static void TryDispose(IAirPlayConnection? connection)
    {
        if (connection is null)
        {
            return;
        }

        try
        {
            connection.Dispose();
        }
        catch
        {
            // ignored: caller is already reporting the original failure
        }
    }

    /// <summary>标记接收端被占用：暂停本机播放 + 后台继续重试，等到空出来自动续播。</summary>
    private void EnterOccupied(string deviceId, string reason)
    {
        var raise = false;
        lock (_gate)
        {
            if (!_occupied)
            {
                _occupied = true;
                raise = true;
            }

            if (!string.IsNullOrEmpty(deviceId) && !_occupiedDeviceIds.Contains(deviceId))
            {
                _occupiedDeviceIds.Add(deviceId);
            }

            _state = AirPlayState.Error;
            _code = "occupied";
            _error = "接收端被其它设备占用，等待恢复…";
        }

        HostLog.Info($"[airplay] receiver occupied id={deviceId} reason={reason}");
        if (raise)
        {
            OccupancyChanged?.Invoke(true);
        }

        Publish();
    }

    /// <summary>接收端空出来了：清占用状态并通知页面续播。</summary>
    private void ExitOccupied(string reason)
    {
        bool raise;
        lock (_gate)
        {
            raise = _occupied;
            _occupied = false;
            _occupiedDeviceIds.Clear();
        }

        if (!raise)
        {
            return;
        }

        HostLog.Info($"[airplay] receiver free again: {reason}");
        OccupancyChanged?.Invoke(false);
        Publish();
    }

    private void OnConnectionLost(string deviceId, Exception exception)
    {
        CancellationTokenSource? session;
        lock (_gate)
        {
            session = _sessionCts;
        }

        if (_disposed || session is null || session.IsCancellationRequested)
        {
            // 我们自己点的停止 / 切延迟 / 换音源：不算占用，也不该再重连。
            HostLog.Info($"[airplay] connection closed after our own teardown id={deviceId}");
            return;
        }

        if (IsHotLatency(deviceId))
        {
            // Expected teardown of the old session while the new latency is negotiated: neither an
            // error nor a reconnect. The rebuild path re-adds the receiver on success.
            HostLog.Info($"[airplay] old session closed for latency change id={deviceId}");
            return;
        }

        var remaining = 0;
        lock (_gate)
        {
            _actives.RemoveAll(active => string.Equals(active.Id, deviceId, StringComparison.Ordinal));
            remaining = _actives.Count;
        }

        HostLog.Warn($"[airplay] device dropped from stream id={deviceId}: {exception.GetType().Name}: {exception.Message}");

        // A receiver that just lost its session is usually the flaky one: next connect asks for a
        // bigger buffer instead of dropping the same way again.
        RaiseLatencyAfterLoss(deviceId);

        if (remaining == 0)
        {
            AirPlayStreamer? streamer;
            lock (_gate)
            {
                streamer = _streamer;
                _streamer = null;
                _actives.Clear();
            }

            if (streamer is not null)
            {
                _teardownTask = Task.Run(() => StopStreamer(streamer));
            }

            // 「对端主动掐断」在 AirPlay 里几乎都是接收端换了主人（手机接力 / Siri 换内容）。
            // 这种情况按占用处理：暂停本机播放，后台一直重试，等空出来再自动续播。
            if (LooksLikePeerTakeover(exception))
            {
                EnterOccupied(deviceId, exception.Message);
            }
            else
            {
                // Network-level loss, not an internal bug: map to the documented "network" code.
                SetError("network", $"投送中断：{exception.Message}");
            }

            ScheduleAutoReconnect(deviceId);
            return;
        }

        SetTransientError("network", $"设备已断开：{exception.Message}");
        ScheduleAutoReconnect(deviceId);
    }

    /// <summary>对端主动关闭（而不是超时）就当作「接收端被抢占」。</summary>
    private static bool LooksLikePeerTakeover(Exception exception)
    {
        if (exception is System.Net.Sockets.SocketException)
        {
            return true;
        }

        var text = exception.ToString();
        return text.Contains("forcibly closed", StringComparison.OrdinalIgnoreCase)
            || text.Contains("reset by peer", StringComparison.OrdinalIgnoreCase)
            || text.Contains("中止了一个已建立的连接", StringComparison.Ordinal)
            || text.Contains("Broken pipe", StringComparison.OrdinalIgnoreCase);
    }

    private void OnStreamerFaulted(Exception exception)
    {
        AirPlayStreamer? streamer;
        lock (_gate)
        {
            streamer = _streamer;
            _streamer = null;
            _actives.Clear();
        }

        HostLog.Warn($"[airplay] stream ended: {exception.GetType().Name}: {exception.Message}");

        if (streamer is null)
        {
            // OnConnectionLost already finalized this session (e.g. last receiver dropped); do not
            // overwrite its network error with a generic internal one.
            return;
        }

        // Dispose from a worker: Stop() joins the capture thread (up to 3 s) and this handler runs
        // on the pump thread itself.
        _teardownTask = Task.Run(() => StopStreamer(streamer));
        SetError("internal", $"投送中断：{exception.Message}");
    }

    private void OnDevicesChanged(IReadOnlyList<AirPlayDeviceInfo> devices)
    {
        List<AirPlayDeviceInfo> merged;
        var now = Environment.TickCount64;
        lock (_gate)
        {
            var incoming = new HashSet<string>(StringComparer.Ordinal);
            foreach (var device in devices)
            {
                incoming.Add(device.Id);
                if (_deviceRoster.TryGetValue(device.Id, out var entry))
                {
                    entry.Info = device;
                    entry.LastSeenTicks = now;
                }
                else
                {
                    _deviceRoster[device.Id] = new DeviceRosterEntry { Info = device, LastSeenTicks = now };
                }
            }

            // 过期清理：正在投送 / 排队 / 握手的设备永不消失，其余设备留一段宽限期。
            foreach (var id in _deviceRoster.Keys.ToArray())
            {
                if (incoming.Contains(id))
                {
                    continue;
                }

                if (IsDevicePinnedLocked(id) || now - _deviceRoster[id].LastSeenTicks <= DeviceRosterGraceMilliseconds)
                {
                    continue;
                }

                _deviceRoster.Remove(id);
            }

            // 已连上的设备即使这一轮 mDNS 没解析出来，也要留在列表里（否则行会凭空消失）。
            foreach (var active in _actives)
            {
                if (incoming.Contains(active.Id))
                {
                    continue;
                }

                if (!_deviceRoster.ContainsKey(active.Id))
                {
                    _deviceRoster[active.Id] = new DeviceRosterEntry
                    {
                        Info = new AirPlayDeviceInfo
                        {
                            Id = active.Id,
                            Name = active.Name,
                            Host = string.Empty,
                            Port = 7000,
                            Kind = AirPlayDeviceKinds.Unknown,
                        },
                        LastSeenTicks = now,
                    };
                }
                else
                {
                    _deviceRoster[active.Id].LastSeenTicks = now;
                }
            }

            merged = new List<AirPlayDeviceInfo>(devices.Count + 4);
            merged.AddRange(devices);
            foreach (var pair in _deviceRoster)
            {
                if (!incoming.Contains(pair.Key))
                {
                    merged.Add(pair.Value.Info);
                }
            }

            merged.Sort(static (left, right) => string.Compare(left.Name, right.Name, StringComparison.OrdinalIgnoreCase));
            _devices = merged;
        }

        HostLog.Info($"[airplay] found {merged.Count} device(s)");
        Publish();
    }

    private bool IsDevicePinnedLocked(string deviceId)
    {
        if (string.Equals(_connectingDeviceId, deviceId, StringComparison.Ordinal))
        {
            return true;
        }

        foreach (var queued in _connectQueue)
        {
            if (string.Equals(queued.DeviceId, deviceId, StringComparison.Ordinal))
            {
                return true;
            }
        }

        foreach (var active in _actives)
        {
            if (string.Equals(active.Id, deviceId, StringComparison.Ordinal))
            {
                return true;
            }
        }

        return false;
    }

    /// <summary>
    /// 整台电脑投送时把本机扬声器静音（声音只从接收端出）。500ms 对账一次：
    /// 只有「音源=整台电脑 且 正在投送」才静音，其它情况一律恢复；如果静音后采到连续全零，
    /// 说明这个端点静音会掐断 loopback，立刻恢复并记住不再自动静音。
    /// </summary>
    private void SyncSystemMute()
    {
        if (_disposed)
        {
            return;
        }

        try
        {
            AirPlayStreamer? streamer;
            AirPlayCaptureMode mode;
            lock (_gate)
            {
                streamer = _streamer;
                mode = _captureMode;
            }

            if (mode != AirPlayCaptureMode.System)
            {
                _systemMuteBlocked = false;
            }

            // 选「整台电脑」之后一按投送就先静音（Connecting 阶段），不用等流真正跑起来；
            // 取消/失败时状态回 Idle，定时器下一拍就会把扬声器恢复。
            var wantMute = !_systemMuteBlocked && mode == AirPlayCaptureMode.System &&
                           (streamer is { IsRunning: true } || _state is AirPlayState.Connecting);

            // 只在「静音之后确实采到过声音，随后又整整 8 秒全零」时才判定「这个端点静音会把
            // loopback 一起掐断」。之前用 2.5s + 不看是否采到过，歌曲间奏/起播前几秒的空档
            // 会被误判成端点不支持，于是把扬声器又放开了（用户听感：整台电脑没静音）。
            if (wantMute && _systemMuteApplied && streamer is not null &&
                streamer.CaptureSilentMilliseconds > 8000 &&
                streamer.LastAudibleTicks >= Volatile.Read(ref _systemMuteTicks))
            {
                _systemMuteBlocked = true;
                wantMute = false;
                HostLog.Warn("[airplay] 静音本机扬声器 8s 内 loopback 仍全零，已恢复扬声器（此端点不支持静音采集）");
            }

            if (wantMute == _systemMuteApplied)
            {
                return;
            }

            if (SystemAudioOutputService.SetDefaultMute(wantMute))
            {
                _systemMuteApplied = wantMute;
                if (wantMute)
                {
                    Volatile.Write(ref _systemMuteTicks, Stopwatch.GetTimestamp());
                }
                HostLog.Info(wantMute
                    ? "[airplay] 整台电脑投送：已静音本机扬声器（停止投送后自动恢复）"
                    : "[airplay] 本机扬声器已恢复");
            }
        }
        catch (Exception exception) when (exception is not OutOfMemoryException)
        {
            HostLog.Warn($"[airplay] system mute sync failed: {exception.GetType().Name}: {exception.Message}");
        }
    }

    /// <summary>How long a macOS PIN prompt stays valid before the connect attempt fails.</summary>
    private const int PinTimeoutMilliseconds = 120_000;

    /// <summary>
    /// Feeds the on-screen PIN shown by a receiver that requires HAP PIN pairing (macOS
    /// "AirPlay Receiver"). Called from the host when the page submits the PIN field.
    /// </summary>
    public void ProvidePin(string? deviceId, string pin)
    {
        if (string.IsNullOrWhiteSpace(pin))
        {
            return;
        }

        string candidate = pin.Trim();
        // A malformed PIN would be sent to the receiver and consume one of its few attempts; reject
        // it locally so the pending waiter stays alive. HAP PINs are exactly four ASCII digits.
        if (candidate.Length != 4 || !candidate.All(char.IsAsciiDigit))
        {
            HostLog.Warn("[airplay] pin ignored: expected exactly 4 digits");
            return;
        }

        TaskCompletionSource<string>? waiter;
        lock (_gate)
        {
            waiter = _pinWaiter;
            if (_pinDeviceId is not null && !string.IsNullOrEmpty(deviceId)
                && !string.Equals(_pinDeviceId, deviceId, StringComparison.Ordinal))
            {
                HostLog.Warn($"[airplay] pin ignored: waiting for device {_pinDeviceId}, got {deviceId}");
                return;
            }

            _pinWaiter = null;
            _pinDeviceId = null;
        }

        if (waiter is null)
        {
            HostLog.Warn("[airplay] pin received but no pairing is waiting for it");
            return;
        }

        HostLog.Info($"[airplay] pin received device={deviceId ?? "(any)"}");
        waiter.TrySetResult(candidate);
    }

    /// <summary>Blocks the connect task until the page/host supplies the receiver's PIN.</summary>
    private string RequestPin(AirPlayDeviceInfo device, CancellationToken token)
    {
        var waiter = new TaskCompletionSource<string>(TaskCreationOptions.RunContinuationsAsynchronously);
        lock (_gate)
        {
            _pinWaiter = waiter;
            _pinDeviceId = device.Id;
            _state = AirPlayState.Connecting;
            _code = "pinRequired";
            _error = "请在 Mac 屏幕上查看配对码并输入";
        }

        HostLog.Info($"[airplay] pin required device={device.Name} hint=check the receiver screen");
        Publish();

        try
        {
            using var timeout = CancellationTokenSource.CreateLinkedTokenSource(token);
            timeout.CancelAfter(PinTimeoutMilliseconds);
            return waiter.Task.WaitAsync(timeout.Token).GetAwaiter().GetResult();
        }
        catch (OperationCanceledException) when (!token.IsCancellationRequested)
        {
            throw new TimeoutException($"等待配对码超时（{PinTimeoutMilliseconds / 1000} 秒），请重新连接。");
        }
        finally
        {
            lock (_gate)
            {
                if (ReferenceEquals(_pinWaiter, waiter))
                {
                    _pinWaiter = null;
                    _pinDeviceId = null;
                }
            }
        }
    }

    /// <summary>True when the failure means the receiver wants PIN pairing instead of transient.</summary>
    private static bool IsPairingRequiresPin(Exception exception)
    {
        var message = exception.Message;
        return message.Contains("470", StringComparison.Ordinal)
            || message.Contains("Authorization Required", StringComparison.OrdinalIgnoreCase)
            || message.Contains("pair-pin-start", StringComparison.OrdinalIgnoreCase)
            || message.Contains("PIN", StringComparison.Ordinal);
    }

    private void CancelConnect()
    {
        var cleared = 0;
        lock (_gate)
        {
            cleared = _connectQueue.Count;
            if (cleared > 0)
            {
                _connectQueue.Clear();
            }
        }

        if (cleared > 0)
        {
            HostLog.Info($"[airplay] connect queue cleared ({cleared} pending)");
        }

        CancelCurrentConnect();
    }

    /// <summary>取消当前这一台握手，队列保持不变（下一台由 FinishConnect 接力）。</summary>
    private void CancelCurrentConnect()
    {
        var cts = Interlocked.Exchange(ref _connectCts, null);

        TaskCompletionSource<string>? pinWaiter;
        lock (_gate)
        {
            pinWaiter = _pinWaiter;
            _pinWaiter = null;
            _pinDeviceId = null;
            _connectingDeviceId = null;
        }

        pinWaiter?.TrySetCanceled();

        if (cts is null)
        {
            WaitForConnectTask();
            return;
        }

        try
        {
            cts.Cancel();
            cts.Dispose();
        }
        catch (ObjectDisposedException)
        {
            // ignored: another caller already disposed it
        }

        WaitForConnectTask();
    }

    /// <summary>
    /// Waits a bounded time for the in-flight connect task to observe cancellation. Handshakes
    /// that ignore the token (RAOP fallback) are bounded by their own socket timeouts.
    /// </summary>
    private void WaitForConnectTask()
    {
        var task = _connectTask;
        if (task is null || task.IsCompleted || task.Id == Task.CurrentId)
        {
            return;
        }

        // CancelConnect runs on the UI thread (and from Disconnect). Blocking there for a handshake
        // that ignores its token freezes the window; observe completion in the background instead.
        // Dispose still does a bounded synchronous wait on the exit path.
        _ = task.ContinueWith(
            static completed =>
            {
                _ = completed.Exception; // mark observed; ConnectCore reports its own errors.
            },
            CancellationToken.None,
            TaskContinuationOptions.ExecuteSynchronously,
            TaskScheduler.Default);
    }

    /// <summary>Publishes an error without leaving the streaming state (a second receiver failed).</summary>
    private void SetTransientError(string code, string message)
    {
        lock (_gate)
        {
            _code = code;
            _error = message;
        }

        HostLog.Warn($"[airplay] error code={code} message={message}");
        Publish();
    }

    private void SetError(string code, string message)
    {
        lock (_gate)
        {
            _state = AirPlayState.Error;
            _code = code;
            _error = message;
        }

        HostLog.Warn($"[airplay] error code={code} message={message}");
        Publish();
    }

    private AirPlayStatus SnapshotLocked()
    {
        AirPlayActiveDevice[] actives = _actives.Count == 0
            ? Array.Empty<AirPlayActiveDevice>()
            : _actives.Select(active => new AirPlayActiveDevice
            {
                Id = active.Id,
                Name = active.Name,
                VolumePercent = active.Volume,
            }).ToArray();

        return new AirPlayStatus
        {
            State = _state,
            Devices = _devices,
            Actives = actives,
            ActiveDeviceId = actives.Length > 0 ? actives[0].Id : null,
            ActiveDeviceName = actives.Length > 0 ? actives[0].Name : null,
            VolumePercent = _volumePercent,
            QueuedCount = _connectQueue.Count,
            QueuedDeviceIds = _connectQueue.Count == 0
                ? Array.Empty<string>()
                : _connectQueue.Select(entry => entry.DeviceId).ToArray(),
            CaptureMode = _captureMode,
            MirrorTrimMilliseconds = Volatile.Read(ref _mirrorTrimMilliseconds),
            CaptureProcessId = _captureProcessId,
            Code = _code,
            Error = _error,
        };
    }

    private void Publish()
    {
        AirPlayStatus status;
        lock (_gate)
        {
            status = SnapshotLocked();
        }

        var handler = StatusChanged;
        if (handler is null)
        {
            return;
        }

        try
        {
            handler(status);
        }
        catch (Exception ex)
        {
            HostLog.Warn($"[airplay] status handler failed: {ex.GetType().Name}: {ex.Message}");
        }
    }

    private static (string Code, string Message) MapError(Exception ex)
    {
        var text = ex.Message ?? string.Empty;
        if (ex is SocketException ||
            ex is IOException ||
            ex is TimeoutException ||
            text.Contains("timed out", StringComparison.OrdinalIgnoreCase) ||
            text.Contains("timeout", StringComparison.OrdinalIgnoreCase))
        {
            return ("network", "连接设备失败，请检查网络与防火墙设置");
        }

        if (text.Contains("403", StringComparison.Ordinal) ||
            text.Contains("forbidden", StringComparison.OrdinalIgnoreCase) ||
            text.Contains("AirPlay 2", StringComparison.OrdinalIgnoreCase) ||
            text.Contains("pairing", StringComparison.OrdinalIgnoreCase))
        {
            return ("unsupported", "该设备拒绝连接：请在 Mac 上开启「隔空播放接收器」，或换一台支持 AirPlay 的音箱");
        }

        if (text.Contains("401", StringComparison.Ordinal) ||
            text.Contains("unauthorized", StringComparison.OrdinalIgnoreCase) ||
            text.Contains("password", StringComparison.OrdinalIgnoreCase))
        {
            return ("passwordRequired", "该设备要求密码，请输入正确密码");
        }

        if (text.Contains("capture", StringComparison.OrdinalIgnoreCase))
        {
            return ("capture", "无法采集系统声音（没有可用的默认输出设备）");
        }

        return ("internal", string.IsNullOrWhiteSpace(text) ? "未知错误" : text);
    }
}
