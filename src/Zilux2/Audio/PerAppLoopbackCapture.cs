using System.Diagnostics;
using System.Runtime.InteropServices;

namespace Zilux2.Audio;

/// <summary>
/// 进程级 WASAPI 环回：只抓一个目标进程（含其子进程树）正在渲染的声音。
/// <para>
/// 整机环回（<see cref="LoopbackCapture"/>）抓的是默认播放端点的混音；AirPlay 要支持「只投某个
/// App」，必须让音频引擎按 PID 过滤，这正是 Windows 10 build 20348 起提供的 process loopback：
/// 用 <c>ActivateAudioInterfaceAsync</c> 激活虚拟设备 <c>VAD\Process_Loopback</c>，激活参数里带
/// <c>PROCESS_LOOPBACK_MODE_INCLUDE_TARGET_PROCESS_TREE</c>，Chromium/Electron 的 renderer、
/// utility 等子进程的声音才会一起被带上；只用主进程 PID 会漏掉一半声音。
/// </para>
/// <para>
/// 线程模型：COM 激活、事件回调和数据搬运全部放在专用后台线程，消费者只看到
/// <see cref="WaitForData"/> / <see cref="ReadInterleaved"/> 的拉取接口。这样 AirPlay 发送线程
/// 不必碰 COM，Dispose 也只需要「置位 + Join」就能确定 COM 引用不再被使用。环形缓冲只留约两秒：
/// 投送是实时链路，积压比丢帧更难听。
/// </para>
/// <para>
/// 生命周期：构造即启动（阻塞到流真正 Start 或失败），失败抛 <see cref="InvalidOperationException"/>；
/// 系统低于 build 20348 时构造直接抛 <see cref="PlatformNotSupportedException"/>，由上层降级到整机投送。
/// Dispose 必须在 AirPlay 会话停止之后调用（发送线程不再读这个源），否则会与 WaitForData 竞争。
/// </para>
/// </summary>
internal sealed class PerAppLoopbackCapture : IAirPlayAudioSource
{
    /// <summary>process loopback 从 Windows 10 build 20348（Server 2022 / Windows 11 起）才可用。</summary>
    private const int MinimumProcessLoopbackBuild = 20348;

    private const string ProcessLoopbackDeviceId = @"VAD\Process_Loopback";
    private const int AudioClientActivationTypeProcessLoopback = 1;
    private const int ProcessLoopbackModeIncludeTargetProcessTree = 0;
    private const int ActivationParamsSize = 12;
    private const int VtBlob = 65;

    private const int AudClntStreamFlagsLoopback = 0x00020000;
    private const int AudClntStreamFlagsEventCallback = 0x00040000;
    private const int AudClntBufferFlagsSilent = 0x00000002;
    private const int ShareModeShared = 0;
    private const long BufferDurationHns = 1_000_000; // 100 ms，和整机环回保持一致

    private const int WaveFormatPcm = 1;
    private const int WaveFormatIeeeFloat = 3;
    private const int WaveFormatExtensible = 0xFFFE;

    private const int ActivationTimeoutMilliseconds = 3000;
    private const int InitTimeoutMilliseconds = 3000;
    private const int CaptureWaitMilliseconds = 200;
    private const int RingFloatCapacity = 192_000; // 约 2 秒 48 kHz 立体声

    private const uint WaitObject0 = 0;
    private const uint WaitFailed = 0xFFFFFFFF;

    private static readonly Guid IidAudioClient = new("1CB9AD4C-DBFA-4C32-B178-C2F568A703B2");
    private static readonly Guid IidAudioCaptureClient = new("C8ADBD64-E71E-48A0-A4DE-185C395CD317");
    private static readonly Guid KsDataFormatSubtypePcm = new("00000001-0000-0010-8000-00AA00389B71");
    private static readonly Guid KsDataFormatSubtypeIeeeFloat = new("00000003-0000-0010-8000-00AA00389B71");

    private readonly int _processId;
    private readonly float[] _ring = new float[RingFloatCapacity];
    private readonly object _queueLock = new();
    private readonly ManualResetEvent _initEvent = new(false);
    private readonly ManualResetEvent _dataEvent = new(false);
    private readonly ManualResetEvent _stopEvent = new(false);
    private readonly IntPtr _stopHandle;

    private Thread? _thread;
    private Exception? _startError;
    private LoopbackCapture.IAudioClient? _client;
    private LoopbackCapture.IAudioCaptureClient? _capture;
    private IntPtr _captureEventHandle;
    private volatile bool _running;
    private volatile bool _disposed;
    private int _disposeState;
    private volatile string? _lastError;

    private int _sampleRate = 48000;
    private int _channels = 2;
    private int _sourceChannels = 2;
    private int _validBits = 32;
    private FormatKind _formatKind = FormatKind.Float32;

    private float[] _floatScratch = Array.Empty<float>();
    private short[] _shortScratch = Array.Empty<short>();
    private int[] _intScratch = Array.Empty<int>();
    private float[] _stereoScratch = Array.Empty<float>();

    private int _ringReadIndex;
    private int _ringCount;
    private long _packetsRead;
    private long _framesRead;
    private long _droppedSamples;
    private long _startTicks;
    private long _lastPacketTicks;
    private long _lastMonitorTicks;
    private long _lastIdleLogTicks;
    private long _lastDropLogTicks;
    private long _lastDropLogSamples;
    private bool _targetExitLogged;

    /// <summary>
    /// 立即激活目标进程的环回流。构造阻塞到 WASAPI 真正 Start（通常几十毫秒），这样调用方拿到
    /// 实例时 <see cref="SampleRate"/> 已经确定，可以直接交给 AirPlay 发送器。
    /// </summary>
    /// <exception cref="PlatformNotSupportedException">系统 build 低于 20348，没有 process loopback。</exception>
    /// <exception cref="ArgumentOutOfRangeException">PID 指向系统进程（≤ 4）。</exception>
    /// <exception cref="InvalidOperationException">进程不存在，或 COM 激活/初始化/Start 失败。</exception>
    internal PerAppLoopbackCapture(int processId)
    {
        if (processId <= 4)
        {
            throw new ArgumentOutOfRangeException(nameof(processId), processId, "进程级环回不能采集系统进程（PID ≤ 4）。");
        }

        var build = Environment.OSVersion.Version.Build;
        if (build < MinimumProcessLoopbackBuild)
        {
            throw new PlatformNotSupportedException(
                $"进程级环回需要 Windows 10 build {MinimumProcessLoopbackBuild}+ 或 Windows 11；当前系统 build {build}，请改用整机投送。");
        }

        EnsureTargetExists(processId);

        _processId = processId;
        _stopHandle = _stopEvent.SafeWaitHandle.DangerousGetHandle();

        _thread = new Thread(CaptureThreadMain)
        {
            IsBackground = true,
            Name = $"airplay-per-app-{processId}",
            Priority = ThreadPriority.AboveNormal,
        };
        // 回调会从 MTA 线程池进来，显式声明 MTA 免得宿主将来把启动线程切成 STA 时行为漂移。
        _thread.SetApartmentState(ApartmentState.MTA);
        _thread.Start();

        if (!_initEvent.WaitOne(InitTimeoutMilliseconds))
        {
            Dispose();
            throw new InvalidOperationException($"进程级环回初始化超时（pid={processId}，{InitTimeoutMilliseconds} ms）。");
        }

        if (_startError is null)
        {
            return;
        }

        var error = _startError;
        Dispose();
        throw new InvalidOperationException($"进程级环回启动失败（pid={processId}）：{error.Message}", error);
    }

    /// <summary>
    /// 给上层工厂（AirPlayService.SetProcessCaptureFactory）用的安全构造：系统低于 build 20348、
    /// 目标进程已退出、COM 激活失败时返回 null 并写一条 warn，由调用方决定回退到哪种音源。
    /// 只在「已经明确不支持」和「本次启动失败」两种情况下吞异常；OOM 仍然照常抛。
    /// </summary>
    internal static PerAppLoopbackCapture? TryCreate(int processId)
    {
        try
        {
            return new PerAppLoopbackCapture(processId);
        }
        catch (Exception exception) when (exception is PlatformNotSupportedException or ArgumentOutOfRangeException)
        {
            HostLog.Warn($"[audio] per-app create skipped pid={processId}: {exception.Message}");
            return null;
        }
        catch (Exception exception) when (exception is not OutOfMemoryException)
        {
            HostLog.Warn($"[audio] per-app create failed pid={processId}: {exception.GetType().Name}: {exception.Message}");
            return null;
        }
    }

    /// <summary>目标进程 PID（含其子进程树的声音）。</summary>
    internal int ProcessId => _processId;

    /// <summary>流是否仍然活着；目标应用退出后这里会变成 false（数据自然停止，但流不报错）。</summary>
    internal bool IsRunning => _running && !_disposed;

    /// <summary>最后一次失败原因；成功启动后为 null。读取失败时由采集线程写入。</summary>
    internal string? LastError => _lastError;

    internal int SampleRate => _sampleRate;

    internal int Channels => _channels;

    /// <summary>
    /// 阻塞到环里有数据或超时。发送线程每 20 ms 调一次；这里只等信号，不碰 COM。
    /// Dispose 后会立刻返回 false，避免调用方卡在已经释放的句柄上。
    /// </summary>
    internal bool WaitForData(int timeoutMilliseconds)
    {
        if (_disposed)
        {
            return false;
        }

        lock (_queueLock)
        {
            if (_ringCount > 0)
            {
                return true;
            }
        }

        if (timeoutMilliseconds < 0)
        {
            timeoutMilliseconds = 0;
        }

        try
        {
            return _dataEvent.WaitOne(timeoutMilliseconds) && !_disposed;
        }
        catch (ObjectDisposedException)
        {
            // Dispose 与最后一次等待赛跑：按「没有数据」处理，发送线程会自己收尾。
            return false;
        }
    }

    /// <summary>
    /// 从环里取交织立体声 float（L,R,L,R,...）。返回的是 float 个数，永远为偶数；环空时返回 0。
    /// 只拷贝目标数组放得下的部分，剩下的留在环里，不会丢帧。
    /// </summary>
    internal int ReadInterleaved(float[] destination)
    {
        ArgumentNullException.ThrowIfNull(destination);

        lock (_queueLock)
        {
            var count = Math.Min(destination.Length, _ringCount);
            count -= count % 2;
            if (count <= 0)
            {
                ResetDataEvent();
                return 0;
            }

            var first = Math.Min(count, _ring.Length - _ringReadIndex);
            Array.Copy(_ring, _ringReadIndex, destination, 0, first);
            if (count > first)
            {
                Array.Copy(_ring, 0, destination, first, count - first);
            }

            _ringReadIndex = (_ringReadIndex + count) % _ring.Length;
            _ringCount -= count;
            if (_ringCount == 0)
            {
                ResetDataEvent();
            }

            return count;
        }
    }

    public void Dispose()
    {
        if (Interlocked.Exchange(ref _disposeState, 1) != 0)
        {
            return;
        }

        // 顺序按约定：先让线程看到 _disposed，再 Set 停止/数据事件，最后 Join。
        _disposed = true;
        _stopEvent.Set();
        _dataEvent.Set();

        var thread = _thread;
        _thread = null;
        var joined = thread is null || thread.Join(1000);

        if (!joined)
        {
            // 线程还卡在 COM 调用里：COM 引用仍归线程所有，这里不能抢着 Release，否则会 use-after-free。
            HostLog.Warn($"[audio] per-app capture thread did not exit within 1s pid={_processId}; leaving COM teardown to the capture thread");
            return;
        }

        _running = false;
        Release(_capture);
        _capture = null;
        Release(_client);
        _client = null;

        _initEvent.Dispose();
        _dataEvent.Dispose();
        _stopEvent.Dispose();
    }

    // IAirPlayAudioSource：发送器只认这套拉取接口，类内的诊断成员保持 internal 命名。
    int IAirPlayAudioSource.SampleRate => SampleRate;

    int IAirPlayAudioSource.Channels => Channels;

    bool IAirPlayAudioSource.WaitForData(int timeoutMilliseconds) => WaitForData(timeoutMilliseconds);

    int IAirPlayAudioSource.ReadInterleaved(float[] destination) => ReadInterleaved(destination);

    private void CaptureThreadMain()
    {
        LoopbackCapture.IAudioClient? client = null;
        LoopbackCapture.IAudioCaptureClient? capture = null;
        var captureEvent = IntPtr.Zero;
        var started = false;

        try
        {
            if (_disposed)
            {
                return;
            }

            client = ActivateProcessLoopback(_processId);
            InitializeStream(client, out capture, out captureEvent);

            _client = client;
            _capture = capture;
            _captureEventHandle = captureEvent;
            _running = true;
            started = true;
            _startTicks = Stopwatch.GetTimestamp();
            _initEvent.Set();

            HostLog.Info(
                $"[audio] per-app capture started pid={_processId} name={SafeProcessName(_processId)} " +
                $"rate={_sampleRate}Hz ch={_channels}ch format={FormatName}");

            ReadLoop(capture);
        }
        catch (Exception exception)
        {
            _startError ??= exception;
            _lastError = $"{exception.GetType().Name}: {exception.Message}";
            if (!_disposed)
            {
                HostLog.Warn($"[audio] per-app capture failed pid={_processId}: {exception.GetType().Name}: {exception.Message}");
            }
        }
        finally
        {
            _running = false;

            if (client is not null)
            {
                try
                {
                    client.Stop();
                }
                catch
                {
                    // 设备/目标已经消失时 Stop 会失败，直接进入释放即可。
                }
            }

            if (captureEvent != IntPtr.Zero)
            {
                CloseHandle(captureEvent);
            }

            Release(capture);
            Release(client);
            _client = null;
            _capture = null;
            _captureEventHandle = IntPtr.Zero;

            // 唤醒还在 WaitForData 的消费者，并让构造函数的初始化等待有一个确定的出口。
            _initEvent.Set();
            _dataEvent.Set();

            if (started)
            {
                var elapsed = ElapsedMilliseconds(_startTicks);
                HostLog.Info(
                    $"[audio] per-app capture stopped pid={_processId} packets={_packetsRead} frames={_framesRead} " +
                    $"dropped={Volatile.Read(ref _droppedSamples)} elapsed={elapsed:F0}ms");
            }
        }
    }

    /// <summary>
    /// 走 process loopback 的激活路径。PROPVARIANT 必须是 VT_BLOB，blob 里放
    /// AUDIOCLIENT_ACTIVATION_PARAMS；参数只在调用期间被读取，调用返回后即可释放。
    /// </summary>
    private LoopbackCapture.IAudioClient ActivateProcessLoopback(int processId)
    {
        var handler = new AudioActivationCompletionHandler();
        var iid = IidAudioClient;
        var activationParams = IntPtr.Zero;
        var propertyVariant = IntPtr.Zero;
        IActivateAudioInterfaceAsyncOperation? operation = null;

        try
        {
            activationParams = Marshal.AllocHGlobal(ActivationParamsSize);
            Marshal.WriteInt32(activationParams, 0, AudioClientActivationTypeProcessLoopback);
            Marshal.WriteInt32(activationParams, 4, processId);
            Marshal.WriteInt32(activationParams, 8, ProcessLoopbackModeIncludeTargetProcessTree);

            propertyVariant = Marshal.AllocHGlobal(Marshal.SizeOf<PropVariantBlob>());
            var blob = new PropVariantBlob
            {
                VariantType = VtBlob,
                Reserved1 = 0,
                Reserved2 = 0,
                Reserved3 = 0,
                BlobSize = ActivationParamsSize,
                BlobData = activationParams,
            };
            Marshal.StructureToPtr(blob, propertyVariant, false);

            ActivateAudioInterfaceAsync(ProcessLoopbackDeviceId, ref iid, propertyVariant, handler, out operation);

            var wait = WaitHandle.WaitAny(new WaitHandle[] { handler.Completed, _stopEvent }, ActivationTimeoutMilliseconds);
            if (wait == 1)
            {
                throw new OperationCanceledException("进程级环回激活被取消。");
            }

            if (wait == WaitHandle.WaitTimeout)
            {
                throw new TimeoutException(
                    $"ActivateAudioInterfaceAsync 在 {ActivationTimeoutMilliseconds} ms 内没有回调（pid={processId}）。");
            }

            if (handler.Error is not null)
            {
                throw new InvalidOperationException($"激活回调失败：{handler.Error.Message}", handler.Error);
            }

            var asyncOperation = operation ?? handler.Operation;
            if (asyncOperation is null)
            {
                throw new InvalidOperationException("ActivateAudioInterfaceAsync 没有返回激活操作。");
            }

            var hr = asyncOperation.GetActivateResult(out var activateResult, out var activatedInterface);
            if (hr != 0)
            {
                throw new COMException($"GetActivateResult 失败（hr=0x{hr:X8}）。", hr);
            }

            if (activateResult < 0)
            {
                throw new COMException($"进程级环回激活失败（hr=0x{activateResult:X8}；目标进程可能已退出）。", activateResult);
            }

            if (activatedInterface is not LoopbackCapture.IAudioClient audioClient)
            {
                throw new InvalidOperationException("激活返回的接口不是 IAudioClient。");
            }

            return audioClient;
        }
        finally
        {
            Release(operation);
            if (propertyVariant != IntPtr.Zero)
            {
                Marshal.FreeHGlobal(propertyVariant);
            }

            if (activationParams != IntPtr.Zero)
            {
                Marshal.FreeHGlobal(activationParams);
            }
        }
    }

    /// <summary>初始化流并把格式转换成「交织立体声 float」所需的信息。</summary>
    private void InitializeStream(
        LoopbackCapture.IAudioClient client,
        out LoopbackCapture.IAudioCaptureClient capture,
        out IntPtr eventHandle)
    {
        var format = IntPtr.Zero;
        LoopbackCapture.IAudioCaptureClient? ownedCapture = null;
        var ownedEvent = IntPtr.Zero;

        try
        {
            var hr = client.GetMixFormat(out format);
            if (hr != 0 || format == IntPtr.Zero || !TryDescribeFormat(format))
            {
                if (format != IntPtr.Zero)
                {
                    Marshal.FreeCoTaskMem(format);
                    format = IntPtr.Zero;
                }

                // GetMixFormat 在目标进程树没有音频活动时理论上仍可用；真失败时退回标准
                // 48 kHz/2ch/float32，让 Initialize 自己决定接不接受。
                format = BuildDefaultFormat();
                if (!TryDescribeFormat(format))
                {
                    throw new InvalidOperationException("process loopback 既不支持设备混音格式，也不支持 48 kHz/2ch/float32。");
                }
            }

            hr = client.Initialize(
                ShareModeShared,
                AudClntStreamFlagsLoopback | AudClntStreamFlagsEventCallback,
                BufferDurationHns,
                0,
                format,
                IntPtr.Zero);
            if (hr != 0)
            {
                throw new InvalidOperationException($"process loopback Initialize 失败（hr=0x{hr:X8}，format={FormatName}）。");
            }

            ownedEvent = CreateEventW(IntPtr.Zero, false, false, IntPtr.Zero);
            if (ownedEvent == IntPtr.Zero)
            {
                throw new InvalidOperationException("CreateEvent 失败，事件回调无法启动。");
            }

            hr = client.SetEventHandle(ownedEvent);
            if (hr != 0)
            {
                throw new InvalidOperationException($"SetEventHandle 失败（hr=0x{hr:X8}）。");
            }

            var iidCapture = IidAudioCaptureClient;
            hr = client.GetService(ref iidCapture, out var service);
            var audioCapture = service as LoopbackCapture.IAudioCaptureClient;
            if (hr != 0 || audioCapture is null)
            {
                throw new InvalidOperationException($"IAudioCaptureClient 不可用（hr=0x{hr:X8}）。");
            }

            ownedCapture = audioCapture;

            hr = client.Start();
            if (hr != 0)
            {
                throw new InvalidOperationException($"process loopback Start 失败（hr=0x{hr:X8}）。");
            }

            capture = audioCapture;
            eventHandle = ownedEvent;
            ownedCapture = null;
            ownedEvent = IntPtr.Zero;
        }
        finally
        {
            if (format != IntPtr.Zero)
            {
                Marshal.FreeCoTaskMem(format);
            }

            if (ownedEvent != IntPtr.Zero)
            {
                CloseHandle(ownedEvent);
            }

            Release(ownedCapture);
        }
    }

    private bool TryDescribeFormat(IntPtr format)
    {
        var basic = Marshal.PtrToStructure<WaveFormatEx>(format);
        var formatTag = basic.FormatTag;
        var channels = (int)basic.Channels;
        var sampleRate = (int)basic.SamplesPerSec;
        var bitsPerSample = (int)basic.BitsPerSample;
        var validBits = bitsPerSample;

        if (formatTag == WaveFormatExtensible)
        {
            var extended = Marshal.PtrToStructure<WaveFormatExtensibleLayout>(format);
            if (extended.ValidBitsPerSample != 0)
            {
                validBits = extended.ValidBitsPerSample;
            }

            if (extended.SubFormat == KsDataFormatSubtypeIeeeFloat)
            {
                formatTag = WaveFormatIeeeFloat;
            }
            else if (extended.SubFormat == KsDataFormatSubtypePcm)
            {
                formatTag = WaveFormatPcm;
            }
        }

        if (channels <= 0 || sampleRate <= 0)
        {
            _lastError = $"invalid process loopback format channels={channels} rate={sampleRate}";
            return false;
        }

        if (formatTag == WaveFormatIeeeFloat && bitsPerSample == 32)
        {
            _formatKind = FormatKind.Float32;
        }
        else if (formatTag == WaveFormatPcm && bitsPerSample == 16)
        {
            _formatKind = FormatKind.Pcm16;
        }
        else if (formatTag == WaveFormatPcm && bitsPerSample == 32)
        {
            _formatKind = FormatKind.Pcm32;
        }
        else
        {
            _lastError = $"unsupported process loopback format tag=0x{formatTag:X4} bits={bitsPerSample}";
            return false;
        }

        _sampleRate = sampleRate;
        _channels = 2;
        _sourceChannels = channels;
        _validBits = Math.Clamp(validBits, 1, 32);
        return true;
    }

    /// <summary>GetMixFormat 失败时的兜底：44.1/48 kHz 设备都接受的标准浮点格式。</summary>
    private static IntPtr BuildDefaultFormat()
    {
        var size = Marshal.SizeOf<WaveFormatExtensibleLayout>();
        var pointer = Marshal.AllocCoTaskMem(size);
        var layout = new WaveFormatExtensibleLayout
        {
            Format = new WaveFormatEx
            {
                FormatTag = WaveFormatExtensible,
                Channels = 2,
                SamplesPerSec = 48000,
                AvgBytesPerSec = 48000 * 2 * 4,
                BlockAlign = 8,
                BitsPerSample = 32,
                CbSize = 22,
            },
            ValidBitsPerSample = 32,
            ChannelMask = 0x3,
            SubFormat = KsDataFormatSubtypeIeeeFloat,
        };
        Marshal.StructureToPtr(layout, pointer, false);
        return pointer;
    }

    private void ReadLoop(LoopbackCapture.IAudioCaptureClient capture)
    {
        var handles = new[] { _captureEventHandle, _stopHandle };
        while (!_disposed)
        {
            var wait = WaitForMultipleObjects(2, handles, false, CaptureWaitMilliseconds);
            if (wait == WaitObject0 + 1)
            {
                break;
            }

            if (wait == WaitObject0)
            {
                if (!DrainPackets(capture))
                {
                    break;
                }
            }
            else if (wait == WaitFailed)
            {
                _lastError = $"WaitForMultipleObjects failed (win32={Marshal.GetLastWin32Error()})";
                break;
            }

            MonitorCapture(Stopwatch.GetTimestamp());
        }
    }

    private bool DrainPackets(LoopbackCapture.IAudioCaptureClient capture)
    {
        while (!_disposed)
        {
            var hr = capture.GetNextPacketSize(out var packetFrames);
            if (hr != 0)
            {
                _lastError = $"GetNextPacketSize failed (hr=0x{hr:X8})";
                return false;
            }

            if (packetFrames == 0)
            {
                break;
            }

            hr = capture.GetBuffer(out var data, out var frames, out var flags, out _, out _);
            if (hr != 0)
            {
                _lastError = $"GetBuffer failed (hr=0x{hr:X8})";
                return false;
            }

            try
            {
                if (frames > 0)
                {
                    CopyPacket(data, (int)frames, (flags & AudClntBufferFlagsSilent) != 0);
                    _packetsRead++;
                    _framesRead += frames;
                    _lastPacketTicks = Stopwatch.GetTimestamp();
                }
            }
            finally
            {
                capture.ReleaseBuffer(frames);
            }
        }

        return true;
    }

    /// <summary>把设备格式的一包数据降混成交织立体声 float，再推进环形缓冲。</summary>
    private void CopyPacket(IntPtr data, int frames, bool silent)
    {
        var stereoCount = frames * 2;
        if (_stereoScratch.Length < stereoCount)
        {
            _stereoScratch = new float[stereoCount];
        }

        if (silent || data == IntPtr.Zero)
        {
            Array.Clear(_stereoScratch, 0, stereoCount);
            PushStereo(_stereoScratch, 0, stereoCount);
            return;
        }

        var channels = Math.Max(1, _sourceChannels);
        var samples = frames * channels;

        switch (_formatKind)
        {
            case FormatKind.Pcm16:
                EnsureShortScratch(samples);
                Marshal.Copy(data, _shortScratch, 0, samples);
                EnsureFloatScratch(samples);
                for (var i = 0; i < samples; i++)
                {
                    _floatScratch[i] = _shortScratch[i] / 32768f;
                }

                Downmix(_floatScratch, frames, channels);
                break;

            case FormatKind.Pcm32:
                EnsureIntScratch(samples);
                Marshal.Copy(data, _intScratch, 0, samples);
                EnsureFloatScratch(samples);
                // 32 位容器按 wValidBitsPerSample 缩放：24-bit-in-32 的设备不会因此小 256 倍。
                var scale = 1f / (float)(1L << (_validBits - 1));
                for (var i = 0; i < samples; i++)
                {
                    _floatScratch[i] = _intScratch[i] * scale;
                }

                Downmix(_floatScratch, frames, channels);
                break;

            default:
                EnsureFloatScratch(samples);
                Marshal.Copy(data, _floatScratch, 0, samples);
                Downmix(_floatScratch, frames, channels);
                break;
        }

        PushStereo(_stereoScratch, 0, stereoCount);
    }

    private void Downmix(float[] source, int frames, int channels)
    {
        for (var frame = 0; frame < frames; frame++)
        {
            var baseIndex = frame * channels;
            var left = source[baseIndex];
            var right = channels > 1 ? source[baseIndex + 1] : left;
            _stereoScratch[frame * 2] = left;
            _stereoScratch[frame * 2 + 1] = right;
        }
    }

    /// <summary>写入交织立体声；环形缓冲满时丢最旧的整帧，保证投送延迟不随时间累积。</summary>
    private void PushStereo(float[] source, int offset, int count)
    {
        if (count <= 0)
        {
            return;
        }

        lock (_queueLock)
        {
            if (count > _ring.Length)
            {
                offset += count - _ring.Length;
                count = _ring.Length;
            }

            var overflow = _ringCount + count - _ring.Length;
            if (overflow > 0)
            {
                _ringReadIndex = (_ringReadIndex + overflow) % _ring.Length;
                _ringCount -= overflow;
                _droppedSamples += overflow;
            }

            var writeIndex = (_ringReadIndex + _ringCount) % _ring.Length;
            var first = Math.Min(count, _ring.Length - writeIndex);
            Array.Copy(source, offset, _ring, writeIndex, first);
            if (count > first)
            {
                Array.Copy(source, offset + first, _ring, 0, count - first);
            }

            _ringCount += count;
            _dataEvent.Set();
        }
    }

    /// <summary>每秒一次的健康检查：只在「消费太慢」或「长时间没有数据」时写日志，避免刷屏。</summary>
    private void MonitorCapture(long now)
    {
        if (_lastMonitorTicks != 0 && now - _lastMonitorTicks < Stopwatch.Frequency)
        {
            return;
        }

        _lastMonitorTicks = now;

        var dropped = Volatile.Read(ref _droppedSamples);
        if (dropped > _lastDropLogSamples && now - _lastDropLogTicks > Stopwatch.Frequency * 10)
        {
            _lastDropLogTicks = now;
            _lastDropLogSamples = dropped;
            HostLog.Warn(
                $"[audio] per-app consumer behind pid={_processId} dropped={dropped} floats; 上层读取太慢或投送已暂停。");
        }

        var idleSince = _lastPacketTicks == 0 ? _startTicks : _lastPacketTicks;
        var idleMilliseconds = (now - idleSince) * 1000.0 / Stopwatch.Frequency;
        if (idleMilliseconds >= 10_000 && now - _lastIdleLogTicks > Stopwatch.Frequency * 30)
        {
            _lastIdleLogTicks = now;
            HostLog.Warn(
                $"[audio] per-app no packets pid={_processId} idle={idleMilliseconds:F0}ms packets={_packetsRead}; " +
                "目标应用可能没在播放、被静音或已退出。");
            LogTargetExitOnce();
        }
    }

    /// <summary>目标进程消失只提示一次：process loopback 不会报错，只是一直没有数据。</summary>
    private void LogTargetExitOnce()
    {
        if (_targetExitLogged)
        {
            return;
        }

        try
        {
            using var process = Process.GetProcessById(_processId);
            if (!process.HasExited)
            {
                return;
            }
        }
        catch (ArgumentException)
        {
            // PID 已经不存在，继续写下面的日志。
        }
        catch
        {
            // 权限不足等情况下不做判断。
            return;
        }

        _targetExitLogged = true;
        HostLog.Warn($"[audio] per-app target exited pid={_processId}; 采集流会保持静音，上层应停止投送。");
    }

    private void EnsureFloatScratch(int samples)
    {
        if (_floatScratch.Length < samples)
        {
            _floatScratch = new float[samples];
        }
    }

    private void EnsureShortScratch(int samples)
    {
        if (_shortScratch.Length < samples)
        {
            _shortScratch = new short[samples];
        }
    }

    private void EnsureIntScratch(int samples)
    {
        if (_intScratch.Length < samples)
        {
            _intScratch = new int[samples];
        }
    }

    private void ResetDataEvent()
    {
        if (_disposed)
        {
            return;
        }

        try
        {
            _dataEvent.Reset();
        }
        catch (ObjectDisposedException)
        {
            // Dispose 已经收走句柄；下一次 WaitForData 会直接返回 false。
        }
    }

    private string FormatName => _formatKind switch
    {
        FormatKind.Pcm16 => "pcm16",
        FormatKind.Pcm32 => "pcm32",
        _ => "float32",
    };

    private static string SafeProcessName(int processId)
    {
        try
        {
            using var process = Process.GetProcessById(processId);
            return process.ProcessName;
        }
        catch
        {
            return "?";
        }
    }

    private static double ElapsedMilliseconds(long startTicks)
    {
        return startTicks == 0 ? 0 : (Stopwatch.GetTimestamp() - startTicks) * 1000.0 / Stopwatch.Frequency;
    }

    private static void EnsureTargetExists(int processId)
    {
        try
        {
            using var process = Process.GetProcessById(processId);
            _ = process.ProcessName; // 已退出的 PID 在这里抛 ArgumentException。
        }
        catch (ArgumentException)
        {
            throw new InvalidOperationException($"目标进程 {processId} 不存在（可能刚刚退出）。");
        }
        catch
        {
            // 提权/受保护进程仍然可以按 PID 采集；这里只拦「明显不存在」的情况。
        }
    }

    private static void Release(object? comObject)
    {
        if (comObject is null)
        {
            return;
        }

        try
        {
            if (Marshal.IsComObject(comObject))
            {
                Marshal.ReleaseComObject(comObject);
            }
        }
        catch
        {
            // 释放是尽力而为：失败不能把采集线程或 Dispose 带崩。
        }
    }

    private enum FormatKind
    {
        Float32,
        Pcm16,
        Pcm32,
    }

    /// <summary>
    /// PROPVARIANT 的 VT_BLOB 视图（x64 = 24 字节，x86 = 16 字节）。只为构造激活参数存在，
    /// 不走 Marshal.GetObjectForIUnknown：这里传的是值，不是接口。
    /// </summary>
    [StructLayout(LayoutKind.Sequential)]
    private struct PropVariantBlob
    {
        public ushort VariantType;
        public ushort Reserved1;
        public ushort Reserved2;
        public ushort Reserved3;
        public uint BlobSize;
        public IntPtr BlobData;
    }

    [StructLayout(LayoutKind.Sequential, Pack = 1)]
    private struct WaveFormatEx
    {
        public ushort FormatTag;
        public ushort Channels;
        public uint SamplesPerSec;
        public uint AvgBytesPerSec;
        public ushort BlockAlign;
        public ushort BitsPerSample;
        public ushort CbSize;
    }

    [StructLayout(LayoutKind.Sequential, Pack = 1)]
    private struct WaveFormatExtensibleLayout
    {
        public WaveFormatEx Format;
        public ushort ValidBitsPerSample;
        public uint ChannelMask;
        public Guid SubFormat;
    }

    [ComImport]
    [Guid("41D949AB-9862-444A-80F6-C261334DA5EB")]
    [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    internal interface IActivateAudioInterfaceCompletionHandler
    {
        [PreserveSig]
        int ActivateCompleted(IActivateAudioInterfaceAsyncOperation activateOperation);
    }

    [ComImport]
    [Guid("72A22D78-CDE4-431D-B8CC-843A71199B6D")]
    [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    internal interface IActivateAudioInterfaceAsyncOperation
    {
        [PreserveSig]
        int GetActivateResult(
            out int activateResult,
            [MarshalAs(UnmanagedType.IUnknown)] out object? activatedInterface);
    }

    [DllImport("Mmdevapi.dll", ExactSpelling = true, PreserveSig = false)]
    private static extern void ActivateAudioInterfaceAsync(
        [MarshalAs(UnmanagedType.LPWStr)] string deviceInterfacePath,
        ref Guid riid,
        IntPtr activationParams,
        [MarshalAs(UnmanagedType.Interface)] IActivateAudioInterfaceCompletionHandler completionHandler,
        out IActivateAudioInterfaceAsyncOperation activationOperation);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr CreateEventW(IntPtr attributes, bool manualReset, bool initialState, IntPtr name);

    [DllImport("kernel32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool CloseHandle(IntPtr handle);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern uint WaitForMultipleObjects(
        uint count,
        [In] IntPtr[] handles,
        [MarshalAs(UnmanagedType.Bool)] bool waitAll,
        uint milliseconds);
}

/// <summary>
/// <see cref="PerAppLoopbackCapture"/> 的激活回调。WASAPI 在 MTA 线程池上回调
/// <c>ActivateCompleted</c>，这里只负责保存结果并放行等待中的采集线程，不做重活。
/// 必须 ComVisible：它会被作为 COM 回调对象交给原生层，CLR 需要为它生成 CCW。
/// </summary>
[ComVisible(true)]
[ClassInterface(ClassInterfaceType.None)]
internal sealed class AudioActivationCompletionHandler
    : PerAppLoopbackCapture.IActivateAudioInterfaceCompletionHandler
{
    internal readonly ManualResetEvent Completed = new(false);

    internal PerAppLoopbackCapture.IActivateAudioInterfaceAsyncOperation? Operation { get; private set; }

    internal Exception? Error { get; private set; }

    [PreserveSig]
    int PerAppLoopbackCapture.IActivateAudioInterfaceCompletionHandler.ActivateCompleted(
        PerAppLoopbackCapture.IActivateAudioInterfaceAsyncOperation activateOperation)
    {
        try
        {
            Operation = activateOperation;
        }
        catch (Exception exception)
        {
            Error = exception;
        }
        finally
        {
            Completed.Set();
        }

        return 0;
    }
}
