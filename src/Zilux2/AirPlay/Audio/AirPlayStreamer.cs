using System.Diagnostics;
using System.IO;
using Zilux2.AirPlay.Protocol;
using Zilux2.Audio;

namespace Zilux2.AirPlay.Audio;

/// <summary>One receiver attached to an <see cref="AirPlayStreamer"/> (id is the UI device id).</summary>
internal readonly record struct AirPlayConnectionTarget(string DeviceId, IAirPlayConnection Connection);

/// <summary>
/// Owns one live AirPlay session: system loopback capture -> stereo resample to 44.1 kHz ->
/// 16-bit interleaved PCM -> encode (352 frames per packet) -> RTP send to one or more receivers.
/// <para>
/// Capture and sending run on two dedicated threads. The capture thread only fills an adaptive
/// PCM ring; the sender thread owns the RTP clock and emits exactly one packet every
/// 352/44100 s (≈8 ms), which is what AirPlay receivers expect. Bursts and gaps both cause
/// audible stutter, so the packet cadence here is deliberately independent of the (jittery)
/// WASAPI delivery schedule.
/// </para>
/// <para>
/// Multiple receivers share the same capture pipeline, encoder and packet timeline, so several
/// HomePods play the same audio with the same RTP timestamps (their clock anchoring is handled by
/// the transport layer). Each connection is fed the identical encoded payload and any connection
/// that keeps failing is dropped without stopping the others.
/// </para>
/// </summary>
internal sealed class AirPlayStreamer : IDisposable
{
    private const int Channels = 2;

    /// <summary>
    /// 「本机 + 投送」模式下的本机监听输出：同一份 PCM 再送一路到扬声器（自身带延迟环）。
    /// 由 <see cref="Stop"/> 负责释放，服务侧只负责创建并挂上。
    /// </summary>
    public LocalMonitorRenderer? Monitor { get; set; }
    private const int FrameSamples = 352;
    private const int FramePcmSamples = FrameSamples * Channels;

    /// <summary>Consecutive send failures tolerated before a receiver is dropped (≈0.4 s).</summary>
    private const int MaxConsecutiveSendFailures = 50;

    /// <summary>Ring capacity in interleaved samples (≈4 s); older audio is dropped on overrun.</summary>
    private const int RingCapacitySamples = RaopConnection.SampleRate * Channels * 4;

    /// <summary>
    /// Steady-state ring water mark in milliseconds. This is the real-time profile's starting
    /// point: the page tap delivers 1024-frame blocks in bursts, so 60 ms covers ordinary
    /// scheduling jitter while keeping the end-to-end delay close to the negotiated latency.
    /// The adaptive loop raises it when the source really cannot keep up.
    /// </summary>
    private const int DefaultBufferTargetMilliseconds = 60;

    /// <summary>Lower bound: below this an ordinary Windows scheduling hiccup drains the ring.</summary>
    private const int MinBufferTargetMilliseconds = 30;

    /// <summary>Upper bound: above this the stream lags visibly behind the UI.</summary>
    private const int MaxBufferTargetMilliseconds = 700;

    /// <summary>
    /// Lateness (in 352-sample slots) tolerated before the schedule recovery kicks in. One slot is
    /// ≈8 ms and still fits the receiver's latency budget, so skipping on a single late packet would
    /// punch a hole for no reason; two slots is the first lateness the receiver can actually hear.
    /// </summary>
    private const int RecoverThresholdSlots = 2;

    /// <summary>Hard cap on slots skipped in one recovery burst (≈255 ms); beyond it the schedule re-anchors.</summary>
    private const int MaxRecoverSlots = 32;

    /// <summary>削峰后至少要留的播放余量（以 352 帧包为单位），≈96ms，容一次 tap 突发。</summary>
    private const int SafetySlots = 12;

    /// <summary>
    /// Bounds of the drift ratio handed to the resampler (AirFlash clamps its ratio to ±0.05 % of a
    /// live capture; a page tap can legitimately run further off, so ±1.2 % is the outer stop).
    /// </summary>
    private const double MinDriftTuning = 0.988;
    private const double MaxDriftTuning = 1.012;

    /// <summary>Fastest the ratio may move per second (0.06 % ≈ 1 cent/s): no audible sweep.</summary>
    private const double MaxDriftSlewPerSecond = 0.0012;

    private int _bufferTargetMilliseconds = DefaultBufferTargetMilliseconds;
    private volatile bool _autoBufferTarget = true;
    private int _receiverLatencyMilliseconds;
    private long _underrunsAtLastAdapt;
    private long _stableSinceTicks;
    private int _bufferedMilliseconds;
    private int _jitterMilliseconds;
    private int _resendRatePermille;
    private int _lastResendRequests;
    private int _lastPacketsSent;
    private double _driftTuning = 1.0;
    private double _driftFeedForward = 1.0;
    private double _driftBufferedMilliseconds = -1.0;
    private long _lastDriftCaptureFrames;
    private long _lastDriftTicks;
    private long _starvingSinceTicks;
    private long _latePackets;
    private long _recoveredSlots;
    private long _scheduleResets;
    private long _captureFrames;
    private long _ringFrames;
    private long _latencyTrims;

    /// <summary>Ring target in interleaved samples, derived from <see cref="BufferTargetMilliseconds"/>.</summary>
    private int TargetBufferedSamples => RaopConnection.SampleRate / 1000 * BufferTargetMilliseconds * Channels;

    /// <summary>
    /// Ceiling the adaptive loop may climb to. Ring depth adds straight onto the end-to-end delay
    /// (the sync anchor is relative to the newest packet we sent), so this is a latency budget, not
    /// a protocol limit: 220 ms keeps the total under ~350 ms even when the page tap stalls, and a
    /// clean source never leaves the 60 ms starting point.
    /// </summary>
    private int MaxAutoBufferMilliseconds => Math.Min(MaxBufferTargetMilliseconds, 220);

    /// <summary>Hard ceiling: whenever the ring holds more than this the oldest audio is trimmed back.</summary>
    private int MaxBufferedSamples =>
        RaopConnection.SampleRate / 1000 * Math.Min(1500, BufferTargetMilliseconds + 600) * Channels;

    /// <summary>
    /// Sender-side jitter buffer target (40–400 ms). Lower means less delay; higher survives
    /// heavier main-thread stalls (wallpaper/blur/animation spikes).
    /// </summary>
    public int BufferTargetMilliseconds
    {
        get => Volatile.Read(ref _bufferTargetMilliseconds);
        set => Volatile.Write(ref _bufferTargetMilliseconds, Math.Clamp(value, MinBufferTargetMilliseconds, MaxBufferTargetMilliseconds));
    }

    /// <summary>
    /// When on (default), the streamer raises the water mark after an underrun and lowers it again
    /// after ten quiet seconds. A manual <see cref="BufferTargetMilliseconds"/> write turns it off,
    /// so the panel slider and the adaptive loop never fight each other.
    /// </summary>
    public bool AutoBufferTarget
    {
        get => _autoBufferTarget;
        set
        {
            _autoBufferTarget = value;
            if (value)
            {
                Interlocked.Exchange(ref _underrunsAtLastAdapt, Underruns);
                Volatile.Write(ref _stableSinceTicks, Stopwatch.GetTimestamp());
            }
        }
    }

    /// <summary>Receiver-side buffer negotiated for this session (AP2 latencyMin/Max), in ms.</summary>
    public int ReceiverLatencyMilliseconds
    {
        get => Volatile.Read(ref _receiverLatencyMilliseconds);
        set => Volatile.Write(ref _receiverLatencyMilliseconds, Math.Clamp(value, 0, 1000));
    }

    /// <summary>Sender water mark + negotiated receiver buffer + one packet of encode/network slack.</summary>
    public int EstimatedLatencyMilliseconds => BufferTargetMilliseconds + ReceiverLatencyMilliseconds + 22;

    /// <summary>
    /// 距最近一次采到有效信号已经过去多少毫秒；0 表示还没采到过数据（按「正在响」处理）。
    /// 整台电脑投送时用它判断「静音本机扬声器是否把 loopback 也掐断了」。
    /// </summary>
    public long CaptureSilentMilliseconds
    {
        get
        {
            var last = Interlocked.Read(ref _lastAudibleTicks);
            if (last == 0)
            {
                return 0;
            }

            var elapsed = Stopwatch.GetTimestamp() - last;
            return elapsed <= 0 ? 0 : (long)(elapsed * 1000.0 / Stopwatch.Frequency);
        }
    }

    /// <summary>最近一次采到非静音样本的时刻（Stopwatch ticks）；0 表示还没采到过。</summary>
    public long LastAudibleTicks => Interlocked.Read(ref _lastAudibleTicks);

    /// <summary>Ring occupancy at the most recent packet, in milliseconds.</summary>
    public int BufferedMilliseconds => Volatile.Read(ref _bufferedMilliseconds);

    /// <summary>EWMA of |occupancy − target|: how much the buffer is being pushed around.</summary>
    public int JitterMilliseconds => Volatile.Read(ref _jitterMilliseconds);

    private readonly RaopOptions _options;
    private readonly IAirPlayAudioEncoder _encoder;

    private readonly object _sync = new();
    private readonly List<ConnectionSlot> _connections = new();
    private IAirPlayAudioSource? _capture;

    /// <summary>最近一次采到非静音样本的时刻（Stopwatch ticks）；0 表示还没有数据。</summary>
    private long _lastAudibleTicks;
    private bool _ownsSource;
    private StereoResampler? _resampler;
    private PcmRing? _pcm;
    private CancellationTokenSource? _cts;
    private Thread? _captureThread;
    private Thread? _pump;
    private volatile bool _running;
    private int _volumePercent = 70;

    private long _framesSent;
    private long _captureReads;
    private long _captureTimeouts;
    private long _encodeFailures;
    private long _underruns;
    private long _trimmedSamples;

    public AirPlayStreamer(IAirPlayAudioEncoder encoder, RaopOptions? options = null)
    {
        _encoder = encoder ?? throw new ArgumentNullException(nameof(encoder));
        _options = options ?? new RaopOptions();
    }

    /// <summary>Raised from the pump thread when the whole session dies on its own.</summary>
    public event Action<Exception>? Faulted;

    /// <summary>Raised when a single receiver is dropped while the others keep streaming.</summary>
    public event Action<string, Exception>? ConnectionLost;

    public bool IsRunning => _running;

    public string TargetName
    {
        get
        {
            lock (_sync)
            {
                return _connections.Count == 0 ? string.Empty : _connections[0].Connection.TargetName;
            }
        }
    }

    public string TargetHost
    {
        get
        {
            lock (_sync)
            {
                return _connections.Count == 0 ? string.Empty : _connections[0].Connection.TargetHost;
            }
        }
    }

    /// <summary>Number of receivers currently attached.</summary>
    public int ConnectionCount
    {
        get { lock (_sync) return _connections.Count; }
    }

    public long FramesSent => Interlocked.Read(ref _framesSent);

    public long CaptureReads => Interlocked.Read(ref _captureReads);

    public long CaptureTimeouts => Interlocked.Read(ref _captureTimeouts);

    public long EncodeFailures => Interlocked.Read(ref _encodeFailures);

    /// <summary>Packets that had to be padded with silence because capture fell behind.</summary>
    public long Underruns => Interlocked.Read(ref _underruns);

    /// <summary>Samples dropped by the latency trim (keeps the ring near the target water mark).</summary>
    public long TrimmedSamples => Interlocked.Read(ref _trimmedSamples);

    public int VolumePercent
    {
        get => Volatile.Read(ref _volumePercent);
        set
        {
            var percent = Math.Clamp(value, 0, 100);
            Volatile.Write(ref _volumePercent, percent);

            // 「本机 + 投送」时本机那一路的音量是独立的：这里只改接收端音量，本机沿用系统音量。

            // Collect the connections under the lock but perform the RTSP round-trips outside it:
            // the pump takes the same lock for every packet and must never wait on device I/O.
            IAirPlayConnection[] connections;
            lock (_sync)
            {
                connections = _connections.Select(static slot => slot.Connection).ToArray();
            }

            foreach (var connection in connections)
            {
                try { connection.SetVolume(percent); }
                catch (Exception ex) { HostLog.Warn($"[airplay] volume failed for {connection.TargetName}: {ex.GetType().Name}: {ex.Message}"); }
            }
        }
    }

    /// <summary>
    /// Sets the volume of one attached receiver only: other receivers keep their own level.
    /// Returns false when the device is not attached (or the receiver rejected the command).
    /// </summary>
    public bool SetDeviceVolume(string deviceId, int percent)
    {
        if (string.IsNullOrEmpty(deviceId))
        {
            return false;
        }

        percent = Math.Clamp(percent, 0, 100);
        IAirPlayConnection? connection;
        lock (_sync)
        {
            connection = _connections
                .FirstOrDefault(entry => string.Equals(entry.DeviceId, deviceId, StringComparison.Ordinal))
                ?.Connection;
        }

        if (connection is null)
        {
            return false;
        }

        try
        {
            connection.SetVolume(percent);
            return true;
        }
        catch (Exception ex)
        {
            HostLog.Warn($"[airplay] volume failed for {deviceId}: {ex.GetType().Name}: {ex.Message}");
            return false;
        }
    }

    /// <summary>
    /// Starts the pump on an already-connected transport and streams immediately. Throws on any
    /// handshake or capture failure; on success the stream runs until <see cref="Stop"/> or a fault.
    /// The streamer takes ownership of <paramref name="connection"/>.
    /// </summary>
    public void Start(IAirPlayConnection connection)
    {
        ArgumentNullException.ThrowIfNull(connection);
        Start(new[] { new AirPlayConnectionTarget(connection.TargetName, connection) });
    }

    /// <summary>
    /// Starts the pump on one or more already-connected transports and streams immediately.
    /// All transports share the capture pipeline, encoder and packet clock. The streamer takes
    /// ownership of every connection.
    /// </summary>
    public void Start(IReadOnlyList<AirPlayConnectionTarget> connections) => Start(connections, null);

    /// <summary>
    /// Same as <see cref="Start(IReadOnlyList{AirPlayConnectionTarget})"/>, but lets the caller
    /// supply the PCM source. With <paramref name="audioSource"/> null the system output is captured
    /// (classic behaviour); when the page taps its own audio graph, only this app's sound is
    /// streamed. The streamer owns the connections but never disposes the supplied source.
    /// </summary>
    public void Start(IReadOnlyList<AirPlayConnectionTarget> connections, IAirPlayAudioSource? audioSource)
        => Start(connections, audioSource, ownsSuppliedSource: false);

    /// <summary>
    /// Same as the two-argument overload, but lets the caller hand over a source this streamer must
    /// dispose together with the session (a per-process loopback capture is created per connection,
    /// not kept by AirPlayService like the page tap).
    /// </summary>
    public void Start(IReadOnlyList<AirPlayConnectionTarget> connections, IAirPlayAudioSource? audioSource, bool ownsSuppliedSource)
    {
        if (_running) throw new InvalidOperationException("AirPlay streamer is already running.");
        ArgumentNullException.ThrowIfNull(connections);
        if (connections.Count == 0) throw new ArgumentException("At least one connection is required.", nameof(connections));

        Interlocked.Exchange(ref _lastAudibleTicks, Stopwatch.GetTimestamp());
        var createLoopback = audioSource is null;
        var ownsSource = createLoopback || ownsSuppliedSource;
        _ownsSource = ownsSource;
        IAirPlayAudioSource capture;
        if (createLoopback)
        {
            var loopback = new LoopbackCapture();
            if (!loopback.TryStart())
            {
                var reason = loopback.LastError ?? "loopback capture unavailable";
                loopback.Dispose();
                foreach (var target in connections) target.Connection.Dispose();
                throw new RaopException($"capture unavailable: {reason}");
            }

            capture = loopback;
        }
        else
        {
            capture = audioSource!;
        }

        // A loopback endpoint that idles is compensated with silence chunks; a page tap delivers
        // audio in real time and the sender pads underruns, so writing silence there would only
        // smear gaps into the music.
        var silenceOnIdle = ownsSource;
        var started = new List<IAirPlayConnection>();
        try
        {
            var resampler = new StereoResampler(capture.SampleRate, RaopConnection.SampleRate);
            foreach (var target in connections)
            {
                target.Connection.BeginStreaming();
                target.Connection.SetVolume(Volatile.Read(ref _volumePercent));
                started.Add(target.Connection);
            }

            lock (_sync)
            {
                _connections.Clear();
                foreach (var target in connections)
                {
                    _connections.Add(new ConnectionSlot(target.DeviceId, target.Connection));
                }

                _capture = capture;
                _resampler = resampler;
                _pcm = new PcmRing(RingCapacitySamples);
                _cts = new CancellationTokenSource();
                _running = true;
                Interlocked.Exchange(ref _framesSent, 0);
                Interlocked.Exchange(ref _captureReads, 0);
                Interlocked.Exchange(ref _captureTimeouts, 0);
                Interlocked.Exchange(ref _encodeFailures, 0);
                Interlocked.Exchange(ref _underruns, 0);
                Interlocked.Exchange(ref _trimmedSamples, 0);
                Interlocked.Exchange(ref _underrunsAtLastAdapt, 0);
                if (_autoBufferTarget)
                {
                    // Start every session at the default: an earlier starved session must not leave
                    // a permanently higher watermark behind.
                    BufferTargetMilliseconds = DefaultBufferTargetMilliseconds;
                }
                Volatile.Write(ref _stableSinceTicks, Stopwatch.GetTimestamp());
                Volatile.Write(ref _bufferedMilliseconds, 0);
                Volatile.Write(ref _jitterMilliseconds, 0);
                Interlocked.Exchange(ref _latePackets, 0);
                Interlocked.Exchange(ref _captureFrames, 0);
                Interlocked.Exchange(ref _ringFrames, 0);
                _lastDriftCaptureFrames = 0;
                _lastDriftTicks = 0;
                _driftBufferedMilliseconds = -1.0;
                _driftFeedForward = 1.0;
                _driftTuning = 1.0;
                _starvingSinceTicks = 0;

                var token = _cts.Token;
                var ring = _pcm;
                var captureThread = new Thread(() => CaptureLoop(capture, silenceOnIdle, resampler, ring, token))
                {
                    IsBackground = true,
                    Name = "airplay-capture",
                    Priority = ThreadPriority.AboveNormal,
                };
                var pump = new Thread(() => SendLoop(ring, token))
                {
                    IsBackground = true,
                    Name = "airplay-pump",
                    Priority = ThreadPriority.Highest,
                };
                _captureThread = captureThread;
                _pump = pump;
                captureThread.Start();
                pump.Start();
            }

            HostLog.Info($"[airplay] streaming started targets={string.Join(", ", connections.Select(c => c.Connection.TargetName))} capture={capture.SampleRate}Hz/{capture.Channels}ch");
        }
        catch
        {
            foreach (var connection in started) TryDispose(connection);
            if (ownsSource) capture.Dispose();
            throw;
        }
    }

    /// <summary>
    /// Attaches another already-connected transport to the running session. The new receiver joins
    /// the shared capture pipeline and packet timeline; it is owned by the streamer from then on.
    /// </summary>
    public void AddConnection(string deviceId, IAirPlayConnection connection)
    {
        ArgumentNullException.ThrowIfNull(connection);
        if (!_running) throw new InvalidOperationException("AirPlay streamer is not running.");

        try
        {
            connection.BeginStreaming();
            connection.SetVolume(Volatile.Read(ref _volumePercent));

            lock (_sync)
            {
                if (_connections.Any(slot => slot.Connection == connection))
                {
                    return;
                }

                _connections.Add(new ConnectionSlot(deviceId, connection));
            }

            HostLog.Info($"[airplay] receiver attached device={connection.TargetName} host={connection.TargetHost} receivers={ConnectionCount}");
        }
        catch
        {
            TryDispose(connection);
            throw;
        }
    }

    /// <summary>
    /// Pushes now-playing metadata to every attached receiver. Called when the page reports a new
    /// track; receiver failures are logged and never disturb the audio path.
    /// </summary>
    public void BroadcastMetadata(AirPlayTrackMetadata metadata)
    {
        IAirPlayConnection[] connections;
        lock (_sync)
        {
            connections = _connections.Select(static slot => slot.Connection).ToArray();
        }

        foreach (var connection in connections)
        {
            try { connection.SetMetadata(metadata); }
            catch (Exception ex) { HostLog.Warn($"[airplay] metadata failed for {connection.TargetName}: {ex.GetType().Name}: {ex.Message}"); }
        }
    }

    /// <summary>Pushes the playhead to every attached receiver (used for the receiver's progress bar).</summary>
    public void BroadcastProgress(TimeSpan position, TimeSpan duration)
    {
        IAirPlayConnection[] connections;
        lock (_sync)
        {
            connections = _connections.Select(static slot => slot.Connection).ToArray();
        }

        foreach (var connection in connections)
        {
            try { connection.SetProgress(position, duration); }
            catch (Exception ex) { HostLog.Warn($"[airplay] progress failed for {connection.TargetName}: {ex.GetType().Name}: {ex.Message}"); }
        }
    }

    /// <summary>Pushes cover art to every attached receiver.</summary>
    public void BroadcastArtwork(byte[] jpeg)
    {
        if (jpeg.Length == 0)
        {
            return;
        }

        IAirPlayConnection[] connections;
        lock (_sync)
        {
            connections = _connections.Select(static slot => slot.Connection).ToArray();
        }

        foreach (var connection in connections)
        {
            try { connection.SetArtwork(jpeg); }
            catch (Exception ex) { HostLog.Warn($"[airplay] artwork failed for {connection.TargetName}: {ex.GetType().Name}: {ex.Message}"); }
        }
    }

    /// <summary>Aggregated counters for the diagnostics block in the settings panel.</summary>
    public AirPlayStats CreateStats(string state, int latencyMilliseconds, int reconnectAttempts)
    {
        AirPlayReceiverStats[] receivers;
        int bufferMilliseconds = BufferTargetMilliseconds;
        lock (_sync)
        {
            receivers = _connections
                .Select(slot => new AirPlayReceiverStats
                {
                    Id = slot.DeviceId,
                    Name = slot.Connection.TargetName,
                    Host = slot.Connection.TargetHost,
                    Connection = SafeSnapshot(slot.Connection),
                })
                .ToArray();
        }

        return new AirPlayStats
        {
            State = state,
            LatencyMilliseconds = latencyMilliseconds,
            BufferMilliseconds = bufferMilliseconds,
            AutoBufferTarget = AutoBufferTarget,
            BufferedMilliseconds = BufferedMilliseconds,
            JitterMilliseconds = JitterMilliseconds,
            EstimatedLatencyMilliseconds = EstimatedLatencyMilliseconds,
            ReceiverLatencyMilliseconds = ReceiverLatencyMilliseconds,
            FramesSent = FramesSent,
            CaptureReads = CaptureReads,
            CaptureTimeouts = CaptureTimeouts,
            EncodeFailures = EncodeFailures,
            Underruns = Underruns,
            TrimmedSamples = TrimmedSamples,
            ReconnectAttempts = reconnectAttempts,
            Receivers = receivers,
        };
    }

    private static AirPlayConnectionSnapshot SafeSnapshot(IAirPlayConnection connection)
    {
        try { return connection.Snapshot(); }
        catch (Exception ex)
        {
            return new AirPlayConnectionSnapshot
            {
                Available = false,
                LastError = $"{ex.GetType().Name}: {ex.Message}",
            };
        }
    }

    /// <summary>Detaches and tears down one receiver, leaving the others streaming.</summary>
    public void RemoveConnection(string deviceId, bool teardown = true)    {
        ConnectionSlot? removed = null;
        lock (_sync)
        {
            var index = _connections.FindIndex(slot => string.Equals(slot.DeviceId, deviceId, StringComparison.Ordinal));
            if (index >= 0)
            {
                removed = _connections[index];
                _connections.RemoveAt(index);
            }
        }

        if (removed is null) return;
        CloseSlot(removed, teardown);
        HostLog.Info($"[airplay] receiver detached device={removed.DeviceId} receivers={ConnectionCount}");
    }

    /// <summary>
    /// Sends FLUSH to every active receiver so buffered audio queued before a pause/seek/track
    /// change is discarded. Runs off the caller's thread; failures are logged and never thrown.
    /// </summary>
    public Task FlushAllAsync()
    {
        ConnectionSlot[] slots;
        lock (_sync)
        {
            slots = _connections.ToArray();
        }
        if (slots.Length == 0)
        {
            return Task.CompletedTask;
        }

        return Task.Run(() =>
        {
            foreach (var slot in slots)
            {
                try
                {
                    slot.Connection.Flush();
                }
                catch (Exception ex)
                {
                    HostLog.Warn($"[airplay] flush failed device={slot.DeviceId}: {ex.GetType().Name}: {ex.Message}");
                }
            }
        });
    }

    /// <summary>Stops streaming and tears every RAOP session down. Safe to call multiple times.</summary>
    public void Stop()    {
        Thread? pump;
        Thread? captureThread;
        IAirPlayAudioSource? capture;
        bool ownsSource;
        ConnectionSlot[] connections;
        CancellationTokenSource? cts;

        lock (_sync)
        {
            if (!_running && _pump is null) return;
            _running = false;
            cts = _cts;
            pump = _pump;
            captureThread = _captureThread;
            capture = _capture;
            ownsSource = _ownsSource;
            connections = _connections.ToArray();
            _connections.Clear();
            _cts = null;
            _pump = null;
            _captureThread = null;
            _capture = null;
            _ownsSource = false;
            _resampler = null;
            _pcm = null;
        }

        cts?.Cancel();
        JoinThread(pump);
        JoinThread(captureThread);

        cts?.Dispose();

        // Only a capture this streamer created (system loopback) belongs to it; a supplied source
        // (the page PCM tap owned by AirPlayService) must outlive one streaming session.
        if (ownsSource)
        {
            capture?.Dispose();
        }

        foreach (var slot in connections)
        {
            CloseSlot(slot, teardown: true);
        }

        try { Monitor?.Dispose(); } catch (Exception ex) { HostLog.Warn($"[airplay] local monitor dispose failed: {ex.GetType().Name}"); }
        Monitor = null;

        HostLog.Info("[airplay] streaming stopped");
    }

    public void Dispose() => Stop();

    private static void JoinThread(Thread? thread)
    {
        if (thread is null || thread == Thread.CurrentThread) return;
        try { thread.Join(TimeSpan.FromSeconds(3)); }
        catch (Exception ex) { HostLog.Warn($"[airplay] thread join failed: {ex.GetType().Name}: {ex.Message}"); }
    }

    private static void CloseSlot(ConnectionSlot slot, bool teardown)
    {
        if (teardown)
        {
            try { slot.Connection.Teardown(); }
            catch (Exception ex) { HostLog.Warn($"[airplay] teardown failed: {ex.GetType().Name}: {ex.Message}"); }
        }

        TryDispose(slot.Connection);
    }

    private static void TryDispose(IAirPlayConnection connection)
    {
        try { connection.Dispose(); }
        catch (Exception ex) { HostLog.Warn($"[airplay] connection dispose failed: {ex.GetType().Name}: {ex.Message}"); }
    }

    /// <summary>Reads the audio source (system loopback or the page's PCM tap) and feeds the ring.</summary>
    private void CaptureLoop(IAirPlayAudioSource capture, bool silenceOnIdle, StereoResampler resampler, PcmRing ring, CancellationToken token)
    {
        var sourceRate = capture.SampleRate;
        var chunkFrames = Math.Max(256, sourceRate / 50); // ~20 ms of input audio
        var captureBuffer = new float[(chunkFrames + 64) * Channels];
        var outputFrames = (int)((chunkFrames + 64L) * RaopConnection.SampleRate / sourceRate) + 64;
        var resampled = new float[(outputFrames + 64) * Channels];
        var shorts = new short[(outputFrames + 64) * Channels];
        var lastTrimLogAt = 0L;

        try
        {
            while (!token.IsCancellationRequested)
            {
                int floatCount;
                if (capture.WaitForData(20))
                {
                    Interlocked.Increment(ref _captureReads);
                    floatCount = capture.ReadInterleaved(captureBuffer);
                }
                else if (silenceOnIdle)
                {
                    // Nothing is playing on the endpoint: keep the clock alive with silence so the
                    // receiver keeps its buffer primed instead of going idle mid-session.
                    Interlocked.Increment(ref _captureTimeouts);
                    floatCount = chunkFrames * Channels;
                    Array.Clear(captureBuffer, 0, floatCount);
                }
                else
                {
                    // Page tap: the sender pads underruns with silence, so waiting is enough.
                    Interlocked.Increment(ref _captureTimeouts);
                    continue;
                }

                if (floatCount <= 0) continue;

                Interlocked.Add(ref _captureFrames, floatCount / Channels);

                var peak = 0f;
                for (var i = 0; i < floatCount; i++)
                {
                    var sample = captureBuffer[i];
                    var magnitude = sample < 0 ? -sample : sample;
                    if (magnitude > peak)
                    {
                        peak = magnitude;
                    }
                }

                if (peak > 0.0005f)
                {
                    Interlocked.Exchange(ref _lastAudibleTicks, Stopwatch.GetTimestamp());
                }

                Monitor?.Push(captureBuffer, floatCount / Channels);

                var producedFrames = resampler.Process(captureBuffer, floatCount / Channels, resampled);
                if (producedFrames <= 0) continue;

                var sampleCount = producedFrames * Channels;
                for (var i = 0; i < sampleCount; i++)
                {
                    var sample = resampled[i] * 32767f;
                    shorts[i] = (short)Math.Clamp((int)MathF.Round(sample), short.MinValue, short.MaxValue);
                }

                ring.Write(shorts.AsSpan(0, sampleCount));
                Interlocked.Add(ref _ringFrames, producedFrames);

                // Keep the pipeline near real time: if a burst (main-thread stall, handshake
                // backlog) pushes the ring above the ceiling, drop the oldest audio back down to
                // the target instead of turning it into permanent AirPlay delay.
                var buffered = ring.Count;
                if (buffered > MaxBufferedSamples)
                {
                    var dropped = ring.Discard(buffered - TargetBufferedSamples);
                    if (dropped > 0)
                    {
                        Interlocked.Add(ref _trimmedSamples, dropped);
                        if (lastTrimLogAt == 0 || Stopwatch.GetTimestamp() - lastTrimLogAt > Stopwatch.Frequency * 2)
                        {
                            lastTrimLogAt = Stopwatch.GetTimestamp();
                            HostLog.Info($"[airplay] latency trim dropped={dropped / Channels} frames, buffered≈{(buffered - dropped) / Channels * 1000.0 / RaopConnection.SampleRate:F0}ms");
                        }
                    }
                }
            }
        }
        catch (Exception ex)
        {
            if (!token.IsCancellationRequested)
            {
                HostLog.Error("[airplay] capture failed", ex);
                Faulted?.Invoke(ex);
            }
        }
    }

    /// <summary>Once-per-second maintenance: loss pressure, clock drift, adaptive water mark.</summary>
    private void MaintainStream()
    {
        MeasureResendPressure();
        ApplyDriftControl();
        if (AutoBufferTarget)
        {
            AdaptBufferTarget();
        }
    }

    /// <summary>
    /// 把发送侧缓冲钉在目标水位。页面 tap 的时钟比我们的发送时钟快（实测 48 kHz 下
    /// in≈48237 fps），漂移伺服只能每秒改 0.06 % 的比率，追不上时缓冲会一路涨到几百毫秒，
    /// 端到端延迟就跟着涨。超过目标 2 个包（≈16 ms）就丢掉最旧的多余样本，一次最多 8 个包，
    /// 也就是 AirFlash 里 live.discard_stale() 的做法：宁可掉 8 ms，也不让延迟漂走。
    /// </summary>
    private void TrimExcessLatency(PcmRing ring)
    {
        // 页面 tap 是突发推送（日志 tapGap 常见 120ms），环里必须留够一次突发的量，
        // 否则削到目标值后下一次突发必然把环抽空 → 补静音 → 听感就是劈里啪啦。
        var target = TargetBufferedSamples;
        var keep = Math.Max(target, FramePcmSamples * SafetySlots);
        var buffered = ring.Count;
        var limit = keep + FramePcmSamples * 40;
        if (buffered <= limit)
        {
            return;
        }

        var drop = Math.Min(buffered - keep, FramePcmSamples * 8);
        var dropped = ring.Discard(drop);
        if (dropped <= 0)
        {
            return;
        }

        Interlocked.Add(ref _trimmedSamples, dropped);
        var count = Interlocked.Increment(ref _latencyTrims);
        if (count % 10 == 1)
        {
            HostLog.Info(
                $"[airplay] latency trim {(dropped / Channels) * 1000.0 / RaopConnection.SampleRate:F0}ms " +
                $"buffered was {(buffered / Channels) * 1000.0 / RaopConnection.SampleRate:F0}ms target={BufferTargetMilliseconds}ms");
        }
    }

    /// <summary>
    /// Receiver retransmit requests are the only loss signal a sender gets (the AP2 feedback
    /// channel carries no buffer level). Above 2 % of the packets sent in the last second counts as
    /// congestion; in automatic mode the water mark grows to ride it out.
    /// </summary>
    private void MeasureResendPressure()
    {
        ConnectionSlot[] slots;
        lock (_sync)
        {
            slots = _connections.ToArray();
        }

        var resend = 0;
        var packets = 0;
        foreach (var slot in slots)
        {
            var snapshot = SafeSnapshot(slot.Connection);
            resend += snapshot.ResendRequests;
            packets += snapshot.PacketsSent;
        }

        var deltaResend = Math.Max(0, resend - _lastResendRequests);
        var deltaPackets = Math.Max(0, packets - _lastPacketsSent);
        _lastResendRequests = resend;
        _lastPacketsSent = packets;
        var rate = deltaPackets > 0 ? (int)Math.Min(1000, deltaResend * 1000L / deltaPackets) : 0;
        Volatile.Write(ref _resendRatePermille, rate);

        if (rate < 20 || !AutoBufferTarget)
        {
            return;
        }

        var raised = Math.Min(MaxBufferTargetMilliseconds, BufferTargetMilliseconds + 20);
        if (raised > BufferTargetMilliseconds)
        {
            BufferTargetMilliseconds = raised;
            HostLog.Info($"[airplay] buffer up to {raised}ms (resend pressure {rate}‰)");
        }
    }

    /// <summary>
    /// Clock-drift compensation, AirFlash style: the ratio the stream actually needs is measured
    /// from the source that arrives (slow feed-forward) and only nudged by a smoothed ring level.
    /// The previous version steered on the instantaneous level with a 5 ms dead band, so every
    /// page-tap burst (±40-230 ms) rewrote the ratio by up to 3 % once per second - audibly a
    /// pitch wobble, i.e. "sounds slow / detuned". Now the value converges to one steady ratio and
    /// moves at most 0.06 % per second.
    /// </summary>
    private void ApplyDriftControl()
    {
        var resampler = _resampler;
        if (resampler is null)
        {
            return;
        }

        var target = BufferTargetMilliseconds;
        var bufferedNow = Volatile.Read(ref _bufferedMilliseconds);

        // Level: four-second average, so a burst cannot steer the pitch.
        _driftBufferedMilliseconds = _driftBufferedMilliseconds < 0
            ? bufferedNow
            : _driftBufferedMilliseconds + (bufferedNow - _driftBufferedMilliseconds) * 0.25;

        // Feed-forward: input frames that actually arrived since the last step. A steady surplus
        // (the page tap delivers ~48.2 k instead of 48 k) asks for one steady ratio instead of a
        // rhythm of corrections.
        var captureNow = Interlocked.Read(ref _captureFrames);
        var captureDelta = captureNow - _lastDriftCaptureFrames;
        _lastDriftCaptureFrames = captureNow;
        var ticksNow = Stopwatch.GetTimestamp();
        var elapsed = _lastDriftTicks == 0
            ? 1.0
            : Math.Max(0.2, (ticksNow - _lastDriftTicks) / (double)Stopwatch.Frequency);
        _lastDriftTicks = ticksNow;
        var inputRate = Math.Max(1, resampler.InputRate);
        var rawFeedForward = captureDelta > inputRate * elapsed / 4
            ? captureDelta / (inputRate * elapsed)
            : _driftFeedForward;
        _driftFeedForward = _driftFeedForward <= 0
            ? rawFeedForward
            : _driftFeedForward + (rawFeedForward - _driftFeedForward) * 0.25;

        // Level trim: consume a little faster when the ring sits high, slower when it sits low.
        // 8 ms dead band = ordinary jitter, ±0.15 % = the most this term may ever add.
        var levelError = _driftBufferedMilliseconds - target;
        var levelTrim = Math.Abs(levelError) <= 8.0
            ? 0.0
            // 页面 tap 的时钟偏差可以到 0.5 %，比例项必须给到这个量级才追得上；
            // 0.6 % 约 10 音分，听不出来，但能让缓冲稳定在目标水位而不是被 trim 反复切。
            : Math.Clamp(levelError * 0.00012, -0.006, 0.006);

        var desired = Math.Clamp(_driftFeedForward + levelTrim, MinDriftTuning, MaxDriftTuning);
        _driftTuning += Math.Clamp(desired - _driftTuning, -MaxDriftSlewPerSecond, MaxDriftSlewPerSecond);

        resampler.SetTuning(_driftTuning);
    }

    /// <summary>Publishes occupancy/jitter for the diagnostics block and feeds the adaptive loop.</summary>
    private void TrackBufferHealth(PcmRing ring)
    {
        var buffered = (int)(ring.Count * 1000L / (RaopConnection.SampleRate * Channels));
        Volatile.Write(ref _bufferedMilliseconds, buffered);

        var deviation = Math.Abs(buffered - BufferTargetMilliseconds);
        var previous = Volatile.Read(ref _jitterMilliseconds);
        Volatile.Write(ref _jitterMilliseconds, (int)Math.Round(previous * 0.95 + deviation * 0.05));
    }

    /// <summary>
    /// One adaptation step per second: any underrun raises the water mark by 20 ms, ten quiet
    /// seconds lower it by 10 ms. Bounded by the same 40–400 ms as the manual slider, so the
    /// automatic mode never drifts into an unusable range.
    /// </summary>
    private void AdaptBufferTarget()
    {
        // Bursts measured on the tap decide the water mark: a source that stalls 200 ms needs at
        // least that much standing audio, otherwise every stall drains the ring to zero.
        if (_capture is PcmTapSource tapSource && AutoBufferTarget)
        {
            var gap = tapSource.MaxPushGapMilliseconds;
            if (gap > 80)
            {
                var wanted = Math.Min(MaxBufferTargetMilliseconds, (int)gap + 120);
                if (wanted > BufferTargetMilliseconds)
                {
                    BufferTargetMilliseconds = wanted;
                    HostLog.Info($"[airplay] buffer up to {wanted}ms (tap gap {gap:F0}ms)");
                }
            }
        }

        var underruns = Underruns;
        var last = Interlocked.Read(ref _underrunsAtLastAdapt);
        var now = Stopwatch.GetTimestamp();

        if (underruns > last)
        {
            Interlocked.Exchange(ref _underrunsAtLastAdapt, underruns);
            Volatile.Write(ref _stableSinceTicks, now);
            var raised = Math.Min(MaxBufferTargetMilliseconds, BufferTargetMilliseconds + 20);
            if (raised > BufferTargetMilliseconds)
            {
                BufferTargetMilliseconds = raised;
                HostLog.Info($"[airplay] auto buffer up to {raised}ms (underruns +{underruns - last})");
            }

            return;
        }

        // A tap that only just keeps up can sit below the target without ever underrunning; that
        // still stutters, because the receiver gets a thin trickle with no room for jitter.
        var buffered = BufferedMilliseconds;
        if (buffered > 0 && buffered < BufferTargetMilliseconds / 2 && BufferTargetMilliseconds < MaxBufferTargetMilliseconds)
        {
            if (_starvingSinceTicks == 0)
            {
                _starvingSinceTicks = now;
            }
            else if (now - _starvingSinceTicks > Stopwatch.Frequency * 3)
            {
                var raised = Math.Min(Math.Min(200, MaxBufferTargetMilliseconds), BufferTargetMilliseconds + 20);
                BufferTargetMilliseconds = raised;
                _starvingSinceTicks = now;
                HostLog.Info($"[airplay] auto buffer up to {raised}ms (buffered {buffered}ms, starving)");
            }

            return;
        }

        _starvingSinceTicks = 0;
        var stableSeconds = (now - Volatile.Read(ref _stableSinceTicks)) / (double)Stopwatch.Frequency;
        if (stableSeconds < 10 || BufferTargetMilliseconds <= MinBufferTargetMilliseconds)
        {
            return;
        }

        var lowered = Math.Max(MinBufferTargetMilliseconds, BufferTargetMilliseconds - 10);
        BufferTargetMilliseconds = lowered;
        Volatile.Write(ref _stableSinceTicks, now);
        HostLog.Info($"[airplay] auto buffer down to {lowered}ms (stable {stableSeconds:F0}s)");
    }

    private void SendLoop(PcmRing ring, CancellationToken token)
    {
        var pcmFrame = new short[FramePcmSamples];
        var payloadBuffer = new byte[Math.Max(_encoder.MaxPacketBytes, 1428) + 16];
        var startTicks = Stopwatch.GetTimestamp();
        var packetTicks = (double)FrameSamples / RaopConnection.SampleRate * Stopwatch.Frequency;
        var loggedFirstPacket = false;
        var lastStatsFrame = 0L;
        long index = 0;

        // Per-second telemetry: separates "the page stopped feeding us" (in drops) from "the host
        // stopped sending on time" (maxGap spikes) when a receiver hiccups.
        var lastSendTicks = Stopwatch.GetTimestamp();
        var maxSendGapMs = 0.0;
        var secStartTicks = Stopwatch.GetTimestamp();
        var secInStart = 0L;
        var secMinBuffered = int.MaxValue;
        var secSumSquares = 0.0;
        var secSilentPackets = 0;

        // A real-time tap starts on an empty ring. Without a head start every scheduling hiccup
        // (GC, page repaint, Wi-Fi retransmit) becomes an audible gap, so fill to the target before
        // the first packet goes out. The timeline starts afterwards, so the prefill costs exactly
        // one buffer of startup delay and nothing else.
        var prefillDeadline = Stopwatch.GetTimestamp() + Stopwatch.Frequency * 3 / 4;
        while (!token.IsCancellationRequested && ring.Count < TargetBufferedSamples)
        {
            if (Stopwatch.GetTimestamp() > prefillDeadline)
            {
                break;
            }

            Thread.Sleep(4);
        }

        HostLog.Info(
            $"[airplay] pump prefill={(ring.Count / (double)Channels) * 1000.0 / RaopConnection.SampleRate:F0}ms " +
            $"target={BufferTargetMilliseconds}ms");

        // Whatever piled up during the handshake is stale audio; start the timeline at the target
        // water mark instead of playing it half a second later.
        var stale = ring.Count;
        if (stale > TargetBufferedSamples)
        {
            var dropped = ring.Discard(stale - TargetBufferedSamples);
            if (dropped > 0)
            {
                Interlocked.Add(ref _trimmedSamples, dropped);
                HostLog.Info($"[airplay] latency trim at start dropped={dropped / Channels} frames (buffered≈{TargetBufferedSamples / Channels * 1000.0 / RaopConnection.SampleRate:F0}ms)");
            }
        }

        try
        {
            while (!token.IsCancellationRequested)
            {
                var deadline = startTicks + (long)(index * packetTicks);
                WaitUntil(deadline, token);

                var nowTicks = Stopwatch.GetTimestamp();
                var gapMs = (nowTicks - lastSendTicks) * 1000.0 / Stopwatch.Frequency;
                lastSendTicks = nowTicks;
                if (gapMs > maxSendGapMs)
                {
                    maxSendGapMs = gapMs;
                }

                ConnectionSlot[] targets;
                lock (_sync)
                {
                    if (_connections.Count == 0)
                    {
                        // No receiver left: stop the capture thread too, otherwise it keeps draining
                        // the page tap and encoding into a ring nobody consumes.
                        _cts?.Cancel();
                        break;
                    }
                    targets = _connections.ToArray();
                }

                // AirFlash MediaSchedule::recover: 迟到就整包跳过，不「等数据」也不补发迟到音频。
                // 跳过的时隙照常占用 seq/rtptime，环形缓冲里对应的陈旧样本一起丢掉，于是接收端的
                // 时间轴继续往前走、缓冲深度不涨，下一包发的是「此刻该放的音频」。
                // 阈值取 2 个时隙（≈16ms）：单包抖动还落在接收端 latencyMin 之内，跳过反而制造断点。
                var lateTicks = nowTicks - deadline;
                if (lateTicks > (long)packetTicks * RecoverThresholdSlots)
                {
                    var lateSlots = (int)(lateTicks / (long)packetTicks);
                    var skip = Math.Min(lateSlots, MaxRecoverSlots);
                    Interlocked.Increment(ref _latePackets);
                    Interlocked.Add(ref _recoveredSlots, skip);

                    foreach (var slot in targets)
                    {
                        try
                        {
                            slot.Connection.SkipAudioFrames(skip);
                        }
                        catch (Exception ex)
                        {
                            HostLog.Warn($"[airplay] skip frames failed: {ex.GetType().Name}: {ex.Message}");
                        }
                    }

                    var staleSamples = skip * FramePcmSamples;
                    var droppedSamples = ring.Discard(staleSamples);
                    if (droppedSamples > 0)
                    {
                        Interlocked.Add(ref _trimmedSamples, droppedSamples);
                    }

                    index += skip;

                    // 落后太多时把时间轴就地重锚，否则会连续 recover 把缓冲一路啃空。
                    if (lateSlots > MaxRecoverSlots)
                    {
                        startTicks = Stopwatch.GetTimestamp() - (long)(index * packetTicks);
                        Interlocked.Increment(ref _scheduleResets);
                        HostLog.Warn($"[airplay] sender late by {lateSlots} slots, schedule re-anchored (skip={skip})");
                    }
                }
                else if (lateTicks > 0)
                {
                    Interlocked.Increment(ref _latePackets);
                }

                // AirFlash live.packet()：环形缓冲里凑不出整包就补静音并记 underrun，绝不在原地等。
                // 等待只会让所有接收端一起掉队（旧实现的 120ms hold 就是卡顿的另一半来源）。
                if (ring.Count < FramePcmSamples)
                {
                    var spinUntil = Stopwatch.GetTimestamp() + Stopwatch.Frequency / 250;
                    while (!token.IsCancellationRequested && ring.Count < FramePcmSamples && Stopwatch.GetTimestamp() < spinUntil)
                    {
                        Thread.SpinWait(64);
                    }
                }

                if (ring.Fill(pcmFrame) < pcmFrame.Length)
                {
                    Interlocked.Increment(ref _underruns);
                }

                TrackBufferHealth(ring);
                if (ring.Count < secMinBuffered)
                {
                    secMinBuffered = ring.Count;
                }

                var packetPeak = 0;
                for (var i = 0; i < pcmFrame.Length; i++)
                {
                    var sample = pcmFrame[i];
                    var magnitude = sample < 0 ? -sample : sample;
                    if (magnitude > packetPeak)
                    {
                        packetPeak = magnitude;
                    }

                    secSumSquares += (double)sample * sample;
                }

                if (packetPeak < 8)
                {
                    secSilentPackets++;
                }

                if (index % 125 == 0)
                {
                    MaintainStream();
                    TrimExcessLatency(ring);

                    var inNow = Interlocked.Read(ref _captureFrames);
                    var inDelta = inNow - secInStart;
                    secInStart = inNow;
                    var secMs = (Stopwatch.GetTimestamp() - secStartTicks) * 1000.0 / Stopwatch.Frequency;
                    secStartTicks = Stopwatch.GetTimestamp();
                    var minMs = secMinBuffered == int.MaxValue ? 0 : (int)(secMinBuffered * 1000L / (RaopConnection.SampleRate * Channels));
                    secMinBuffered = int.MaxValue;
                    var tap = _capture as PcmTapSource;
                    var tapGap = tap?.MaxPushGapMilliseconds ?? 0;
                    var tapPushes = tap?.PushCount ?? 0;
                    tap?.ResetPushStats();
                    var totalSamples = Math.Max(1, (long)FramePcmSamples * Math.Max(1, index % 125 + 1));
                    var rms = Math.Sqrt(secSumSquares / totalSamples);
                    secSumSquares = 0;
                    var silent = secSilentPackets;
                    secSilentPackets = 0;
                    HostLog.Info(
                        $"[airplay] sec {secMs:F0}ms in={inDelta * 1000.0 / Math.Max(1, secMs):F0}fps " +
                        $"out={FrameSamples * 1000.0 / 8.0:F0}fps min={minMs}ms " +
                        $"buf={Volatile.Read(ref _bufferedMilliseconds)}ms tune={_driftTuning:F4} ff={_driftFeedForward:F4} " +
                        $"target={BufferTargetMilliseconds}ms maxGap={maxSendGapMs:F0}ms " +
                        $"tapGap={tapGap:F0}ms tapPushes={tapPushes} rms={rms:F0} silent={silent} " +
                        $"skip={Interlocked.Read(ref _recoveredSlots)} resets={Interlocked.Read(ref _scheduleResets)} " +
                        $"late={Interlocked.Read(ref _latePackets)} underruns={Interlocked.Read(ref _underruns)}");
                    maxSendGapMs = 0;
                }

                var encoded = 0;
                try
                {
                    encoded = _encoder.Encode(pcmFrame, payloadBuffer);
                }
                catch (Exception ex)
                {
                    Interlocked.Increment(ref _encodeFailures);
                    HostLog.Warn($"[airplay] encode failed: {ex.GetType().Name}: {ex.Message}");
                }

                if (encoded > 0)
                {
                    if (!loggedFirstPacket)
                    {
                        loggedFirstPacket = true;
                        HostLog.Info($"[airplay] first packet bytes={encoded} rms={ComputeRms(pcmFrame):F1} receivers={targets.Length}");
                    }

                    var payload = new ReadOnlySpan<byte>(payloadBuffer, 0, encoded);
                    var delivered = false;
                    var failures = new List<(ConnectionSlot Slot, Exception Error)>();
                    foreach (var slot in targets)
                    {
                        try
                        {
                            if (slot.Connection.SendAudioFrame(payload))
                            {
                                delivered = true;
                                slot.ConsecutiveFailures = 0;
                            }
                            else
                            {
                                slot.ConsecutiveFailures++;

                                // SendAudioFrame reports most transport failures by returning false
                                // instead of throwing. Treat a long run of refusals like a throwing
                                // transport, otherwise a half-dead receiver keeps a slot (and an
                                // "actives" entry) forever while producing silence.
                                if (slot.ConsecutiveFailures >= MaxConsecutiveSendFailures)
                                {
                                    failures.Add((slot, new IOException(
                                        $"audio send refused {slot.ConsecutiveFailures} consecutive packets for {slot.DeviceId}")));
                                }
                            }
                        }
                        catch (Exception ex)
                        {
                            slot.ConsecutiveFailures++;
                            if (slot.ConsecutiveFailures >= MaxConsecutiveSendFailures)
                            {
                                failures.Add((slot, ex));
                            }
                        }
                    }

                    if (failures.Count > 0)
                    {
                        DropFailedReceivers(failures);
                    }

                    if (delivered)
                    {
                        var sent = Interlocked.Increment(ref _framesSent);
                        if (sent - lastStatsFrame >= 500)
                        {
                            lastStatsFrame = sent;
                            HostLog.Info(
                                $"[airplay] pump frames={sent} receivers={targets.Length} reads={CaptureReads} " +
                                $"timeouts={CaptureTimeouts} underruns={Underruns} " +
                                $"encodeFailures={EncodeFailures} trimmed={TrimmedSamples} buffered={ring.Count} " +
                                $"late={Interlocked.Read(ref _latePackets)} target={BufferTargetMilliseconds}ms " +
                                $"in={Interlocked.Read(ref _captureFrames)} out={Interlocked.Read(ref _ringFrames)} " +
                                $"tapDrop={(_capture as Zilux2.Audio.PcmTapSource)?.DroppedSamples ?? 0}");
                        }
                    }
                }

                index++;
            }
        }
        catch (Exception ex)
        {
            if (!token.IsCancellationRequested)
            {
                HostLog.Error("[airplay] pump failed", ex);
                Faulted?.Invoke(ex);
            }
        }
        finally
        {
            lock (_sync) { _running = false; }
        }
    }

    /// <summary>
    /// Removes receivers whose transport keeps throwing. The remaining receivers keep playing; if
    /// none are left the whole session is reported as faulted.
    /// </summary>
    private void DropFailedReceivers(List<(ConnectionSlot Slot, Exception Error)> failures)
    {
        var remaining = 0;
        var lost = new List<(string DeviceId, Exception Error)>();
        lock (_sync)
        {
            foreach (var (slot, error) in failures)
            {
                if (_connections.Remove(slot))
                {
                    lost.Add((slot.DeviceId, error));
                }
            }

            remaining = _connections.Count;
        }

        foreach (var (deviceId, error) in lost)
        {
            HostLog.Warn($"[airplay] receiver dropped device={deviceId}: {error.GetType().Name}: {error.Message}");
            CloseSlot(failures.First(f => f.Slot.DeviceId == deviceId).Slot, teardown: false);
            try { ConnectionLost?.Invoke(deviceId, error); }
            catch (Exception ex) { HostLog.Warn($"[airplay] connection-lost handler failed: {ex.GetType().Name}: {ex.Message}"); }
        }

        if (remaining == 0)
        {
            var reason = lost.Count > 0 ? lost[0].Error : new IOException("all receivers stopped accepting audio");
            Faulted?.Invoke(reason);
        }
    }

    private static void WaitUntil(long deadlineTimestamp, CancellationToken token)
    {
        while (true)
        {
            if (token.IsCancellationRequested) return;
            var remainingTicks = deadlineTimestamp - Stopwatch.GetTimestamp();
            if (remainingTicks <= 0) return;

            var remainingMs = remainingTicks * 1000.0 / Stopwatch.Frequency;
            if (remainingMs > 2)
            {
                // Leave ~1 ms of slack so the next spin lands on the deadline instead of after it.
                Thread.Sleep((int)(remainingMs - 1));
            }
            else
            {
                Thread.SpinWait(64);
            }
        }
    }

    private static double ComputeRms(short[] samples)
    {
        if (samples.Length == 0) return 0;
        var sum = 0.0;
        for (var i = 0; i < samples.Length; i++)
        {
            double value = samples[i];
            sum += value * value;
        }

        return Math.Sqrt(sum / samples.Length);
    }

    private sealed class ConnectionSlot(string deviceId, IAirPlayConnection connection)
    {
        public string DeviceId { get; } = deviceId;

        public IAirPlayConnection Connection { get; } = connection;

        public int ConsecutiveFailures { get; set; }
    }

    /// <summary>Fixed-capacity interleaved PCM ring shared by the capture and send threads.</summary>
    private sealed class PcmRing
    {
        private readonly short[] _buffer;
        private readonly object _gate = new();
        private int _read;
        private int _write;
        private int _count;

        public PcmRing(int capacitySamples)
        {
            _buffer = new short[Math.Max(capacitySamples, FramePcmSamples * 4)];
        }

        /// <summary>Queued sample count (interleaved).</summary>
        public int Count
        {
            get { lock (_gate) return _count; }
        }

        public void Write(ReadOnlySpan<short> samples)
        {
            lock (_gate)
            {
                foreach (var sample in samples)
                {
                    if (_count == _buffer.Length)
                    {
                        // Overrun: drop the oldest sample so the sender stays close to real time.
                        _read = (_read + 1) % _buffer.Length;
                        _count--;
                    }

                    _buffer[_write] = sample;
                    _write = (_write + 1) % _buffer.Length;
                    _count++;
                }
            }
        }

        /// <summary>Drops up to <paramref name="samples"/> queued samples (oldest first).</summary>
        public int Discard(int samples)
        {
            lock (_gate)
            {
                var drop = Math.Min(Math.Max(samples, 0), _count);
                if (drop <= 0)
                {
                    return 0;
                }

                _read = (_read + drop) % _buffer.Length;
                _count -= drop;
                return drop;
            }
        }

        /// <summary>Copies up to <paramref name="destination"/> samples, zero-filling the rest.</summary>
        public int Fill(Span<short> destination)
        {
            lock (_gate)
            {
                var take = Math.Min(destination.Length, _count);
                for (var i = 0; i < take; i++)
                {
                    destination[i] = _buffer[_read];
                    _read = (_read + 1) % _buffer.Length;
                }

                _count -= take;
                if (take < destination.Length)
                {
                    destination[take..].Clear();
                }

                return take;
            }
        }
    }
}
