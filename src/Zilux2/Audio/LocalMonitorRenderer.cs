using System;
using System.Runtime.InteropServices;
using System.Threading;
using Zilux2.AirPlay.Audio;

namespace Zilux2.Audio;

/// <summary>
/// 「本机 + 投送」模式的本机那一路：把同一份 PCM 也送到默认扬声器，并延迟
/// <c>targetDelayMilliseconds</c>（= 接收端 latency + 缓冲目标），让本机音和 HomePod 出来的音
/// 大致重合，而不是一前一后变成回声。
///
/// 数据流：Push（页面 tap 的交错 float，源采样率）→ 可选重采样到设备采样率 → 固定深度延迟环
/// → WASAPI shared-mode 渲染线程按设备要的帧数取走。环里始终保持 <c>target</c> 帧不出声，欠载补
/// 静音、溢出丢最老的帧，两种情况都计数，便于日志里看本机那一路稳不稳。
/// </summary>
internal sealed class LocalMonitorRenderer : IDisposable
{
    private static readonly Guid AudioClientId = new("1CB9AD4C-DBFA-4C32-B178-C2F568A703B2");
    private static readonly Guid RenderClientId = new("F294ACFC-3146-4483-A7BF-ADDCA7C260E2");

    [ComImport]
    [Guid("F294ACFC-3146-4483-A7BF-ADDCA7C260E2")]
    [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IAudioRenderClient
    {
        [PreserveSig]
        int GetBuffer(uint requestedFrames, out IntPtr data);

        [PreserveSig]
        int ReleaseBuffer(uint writtenFrames, int flags);
    }

    private readonly object _sync = new();
    private readonly object _pushSync = new();
    private readonly int _sourceRate;
    private readonly int _sourceChannels;
    private readonly int _deviceRate;
    private readonly int _deviceChannels;
    private int _targetFrames;
    private readonly int _capacityFrames;
    private readonly float[] _ring;
    private readonly float[] _pending;
    private float[] _scratch;
    private readonly StereoResampler? _resampler;
    private readonly LoopbackCapture.IAudioClient _client;

    private int _bufferFrames;
    private int _readFrame;
    private int _writeFrame;
    private int _count;
    private bool _primed;
    private long _lastEnqueueTicks;
    private float _gain = 1f;
    private float _targetGain = 1f;
    private long _consumedFrames;
    /// <summary>时间线锚点：第一份 PCM 进队的时刻（QPC tick）。</summary>
    /// <summary>已经写进声卡缓冲的总帧数（含补的静音），时间线的「已消费」计数。</summary>
    /// <summary>声卡自身的输出延迟（GetStreamLatency，换算成 QPC tick）。</summary>
    private long _deviceLatencyTicks;

    /// <summary>声卡自身报告的输出延迟（毫秒），只用于日志与诊断。</summary>
    public double EngineLatencyMilliseconds => _deviceLatencyTicks * 1000.0 / System.Diagnostics.Stopwatch.Frequency;

    private long _underrunFrames;
    private long _droppedFrames;
    private Thread? _thread;
    private CancellationTokenSource? _cts;
    private volatile bool _running;
    private bool _disposed;

    public LocalMonitorRenderer(int sourceRate, int sourceChannels, int targetDelayMilliseconds, string? deviceName = null)
    {
        _sourceRate = Math.Max(8000, sourceRate);
        _sourceChannels = Math.Clamp(sourceChannels, 1, 8);

        var enumeratorObject = new LoopbackCapture.MMDeviceEnumeratorComObject();
        var enumerator = (LoopbackCapture.IMMDeviceEnumerator)enumeratorObject;
        try
        {
            LoopbackCapture.IMMDevice? device = null;
            if (!string.IsNullOrWhiteSpace(deviceName))
            {
                try
                {
                    var wantedId = SystemAudioOutputService.FindRenderDeviceIdByName(deviceName);
                    if (!string.IsNullOrEmpty(wantedId) && enumerator.GetDevice(wantedId, out var wanted) >= 0 && wanted is not null)
                    {
                        device = wanted;
                    }
                }
                catch (Exception)
                {
                    // 设备已拔出或名称无法解析时回到系统默认端点。
                }
            }
            if (device is null)
            {
                var hr = enumerator.GetDefaultAudioEndpoint(0 /*eRender*/, 1 /*eMultimedia*/, out device);
                if (hr < 0 || device is null)
                {
                    throw new InvalidOperationException($"GetDefaultAudioEndpoint failed 0x{hr:X8}");
                }
            }

            try
            {
                var iid = AudioClientId;
                var hr = device.Activate(ref iid, 23 /*CLSCTX_ALL*/, IntPtr.Zero, out var activated);
                if (hr < 0 || activated is null)
                {
                    throw new InvalidOperationException($"Activate(IAudioClient) failed 0x{hr:X8}");
                }

                _client = (LoopbackCapture.IAudioClient)activated;

                if (_client.GetMixFormat(out var formatPtr) < 0 || formatPtr == IntPtr.Zero)
                {
                    throw new InvalidOperationException("GetMixFormat failed");
                }

                int sampleRate;
                short formatTag;
                short bits;
                var formatTagRaw = Marshal.ReadInt16(formatPtr, 0);
                var channelsRaw = Marshal.ReadInt16(formatPtr, 2);
                sampleRate = Marshal.ReadInt32(formatPtr, 4);
                formatTag = formatTagRaw;
                bits = Marshal.ReadInt16(formatPtr, 14);
                _deviceChannels = channelsRaw;

                // 只要 IEEE float（3）或 WAVE_FORMAT_EXTENSIBLE（0xFFFE，32 位按 float 处理）。
                if ((formatTag != 3 && formatTag != -2) || bits != 32)
                {
                    Marshal.FreeCoTaskMem(formatPtr);
                    throw new InvalidOperationException($"endpoint mix format not float32 (tag={formatTag}, bits={bits})");
                }

                _deviceChannels = Math.Clamp(_deviceChannels, 1, 8);
                _deviceRate = sampleRate <= 0 ? _sourceRate : sampleRate;

                // 共享模式必须传端点自己的 mix format，传 IntPtr.Zero 会被拒绝（0x80070057）——
                // 之前「本机没声音」就是这一条：Initialize 直接失败，monitor 根本没起来。
                int initResult;
                try
                {
                    initResult = _client.Initialize(0 /*shared*/, 0, 0, 0, formatPtr, IntPtr.Zero);
                }
                finally
                {
                    Marshal.FreeCoTaskMem(formatPtr);
                }

                if (initResult < 0)
                {
                    throw new InvalidOperationException($"IAudioClient.Initialize(shared) failed 0x{initResult:X8}");
                }

                if (_client.GetBufferSize(out var bufferFrames) < 0 || bufferFrames == 0)
                {
                    throw new InvalidOperationException("GetBufferSize failed");
                }

                _bufferFrames = (int)bufferFrames;

                // 声卡自己还有一段缓冲才出声；时间线按「听到的时刻」对齐，必须把这段加上。
                if (_client.GetStreamLatency(out var streamLatency) >= 0 && streamLatency > 0)
                {
                    // GetStreamLatency 单位是 100 ns。
                    _deviceLatencyTicks = streamLatency * System.Diagnostics.Stopwatch.Frequency / 10_000_000L;
                }

                _renderClient = GetService<IAudioRenderClient>(_client, RenderClientId)!;
                if (_renderClient is null)
                {
                    throw new InvalidOperationException("IAudioRenderClient unavailable");
                }

                if (_sourceRate != _deviceRate)
                {
                    _resampler = new StereoResampler(_sourceRate, _deviceRate);
                }

                _targetFrames = Math.Clamp(targetDelayMilliseconds, 20, 3000) * _deviceRate / 1000;
                _capacityFrames = Math.Max(_targetFrames * 2, _deviceRate * 2);
                _ring = new float[_capacityFrames * 2];
                _pending = new float[Math.Max((int)bufferFrames, 4096) * _deviceChannels];
                _scratch = new float[8192 * 2];
            }
            finally
            {
                Marshal.ReleaseComObject(device);
            }
        }
        finally
        {
            Marshal.ReleaseComObject(enumeratorObject);
        }
    }

    private readonly IAudioRenderClient? _renderClient;

    private static T? GetService<T>(LoopbackCapture.IAudioClient client, Guid iid) where T : class
    {
        var local = iid;
        return client.GetService(ref local, out var service) < 0 ? null : service as T;
    }

    public bool IsRunning => _running;

    public int TargetDelayMilliseconds => _targetFrames * 1000 / Math.Max(1, _deviceRate);

    /// <summary>运行中微调对齐延迟（本机音相对接收端前后拖），不重建端点。</summary>
    public void SetTargetDelay(int milliseconds)
    {
        var frames = Math.Clamp(milliseconds, 0, 3000) * _deviceRate / 1000;
        lock (_sync)
        {
            _targetFrames = frames;
        }
    }

    public double QueuedMilliseconds
    {
        get
        {
            lock (_sync)
            {
                return _count * 1000.0 / Math.Max(1, _deviceRate);
            }
        }
    }

    public long UnderrunFrames => Interlocked.Read(ref _underrunFrames);

    public long DroppedFrames => Interlocked.Read(ref _droppedFrames);

    public int DeviceRate => _deviceRate;

    /// <summary>本机那一路的增益（0..1），默认 1；逐帧斜坡避免爆音。</summary>
    public void SetGain(float gain)
    {
        _targetGain = Math.Clamp(gain, 0f, 1f);
    }

    public void Start()
    {
        if (_disposed || _running) return;

        _cts = new CancellationTokenSource();
        var token = _cts.Token;
        if (_client.Start() < 0)
        {
            throw new InvalidOperationException("IAudioClient.Start failed");
        }

        _running = true;
        _thread = new Thread(() => RenderLoop(token))
        {
            IsBackground = true,
            Name = "airplay-local-monitor",
            Priority = ThreadPriority.AboveNormal,
        };
        _thread.Start();
    }

    /// <summary>Feeds interleaved source-rate frames (same buffer the AirPlay path consumes).</summary>
    public void Push(float[] source, int frames)
    {
        if (_disposed || !_running || frames <= 0) return;

        lock (_pushSync)
        {
            try
            {
                if (_resampler is null)
                {
                    if (_sourceChannels == 2)
                    {
                        Enqueue(source.AsSpan(0, frames * 2), frames);
                    }
                    else
                    {
                        EnsureScratch(frames);
                        for (var frame = 0; frame < frames; frame++)
                        {
                            var value = source[frame * _sourceChannels];
                            _scratch[frame * 2] = value;
                            _scratch[frame * 2 + 1] = value;
                        }

                        Enqueue(_scratch.AsSpan(0, frames * 2), frames);
                    }

                    return;
                }

                if (_sourceChannels != 2)
                {
                    return;
                }

                var needed = (int)Math.Ceiling(frames * (double)_deviceRate / _sourceRate) + 64;
                if (_scratch.Length < needed * 2)
                {
                    _scratch = new float[needed * 2];
                }

                var produced = _resampler.Process(source.AsSpan(0, frames * 2), frames, _scratch);
                if (produced > 0)
                {
                    Enqueue(_scratch.AsSpan(0, produced * 2), produced);
                }
            }
            catch (Exception ex)
            {
                Interlocked.Add(ref _droppedFrames, frames);
                _ = ex;
            }
        }
    }

    private void EnsureScratch(int frames)
    {
        if (_scratch.Length < frames * 2)
        {
            _scratch = new float[frames * 2];
        }
    }

    private void Enqueue(ReadOnlySpan<float> data, int frames)
    {
        if (frames <= 0) return;

        lock (_sync)
        {
            // 暂停/静音后重新有声音：清空旧时间线并重新预充目标延迟，避免恢复瞬间爆音或长时间欠载。
            var nowTicks = System.Diagnostics.Stopwatch.GetTimestamp();
            if (_lastEnqueueTicks != 0 &&
                (nowTicks - _lastEnqueueTicks) * 1000.0 / System.Diagnostics.Stopwatch.Frequency > 500)
            {
                _count = 0;
                _readFrame = 0;
                _writeFrame = 0;
                _primed = false;
            }
            _lastEnqueueTicks = nowTicks;

            if (frames > _capacityFrames)
            {
                // 单次超长：只保留最后 capacityFrames 帧。
                var skip = frames - _capacityFrames;
                data = data.Slice(skip * 2);
                frames = _capacityFrames;
                Interlocked.Add(ref _droppedFrames, skip);
            }

            var overflow = _count + frames - _capacityFrames;
            if (overflow > 0)
            {
                // 溢出：丢最老的帧（本机那一路宁可短暂跳一下，也不能越积越晚）。
                _readFrame = (_readFrame + overflow) % _capacityFrames;
                _count -= overflow;
                Interlocked.Add(ref _droppedFrames, overflow);
            }

            var first = Math.Min(frames, _capacityFrames - _writeFrame);
            data[..(first * 2)].CopyTo(_ring.AsSpan(_writeFrame * 2, first * 2));
            var rest = frames - first;
            if (rest > 0)
            {
                data.Slice(first * 2, rest * 2).CopyTo(_ring.AsSpan(0, rest * 2));
            }

            _writeFrame = (_writeFrame + frames) % _capacityFrames;
            _count += frames;
        }
    }

    private void RenderLoop(CancellationToken token)
    {
        var channels = _deviceChannels;

        while (!token.IsCancellationRequested)
        {
            try
            {
                if (_client.GetCurrentPadding(out var padding) >= 0)
                {
                    var free = SafeBufferFrames - (int)padding;
                    if (free > 0)
                    {
                        // 一次把设备能吃的全喂满：限制每次帧数会让队列越积越深（实测 640ms 音频
                        // 积到 479ms），延迟就从 160ms 慢慢漂到半秒。
                        WriteBlock(free, channels);
                    }
                }
            }
            catch (Exception)
            {
                break;
            }

            token.WaitHandle.WaitOne(2);
        }
    }

    // GetBufferSize 在构造时校验过；这里用 pending 的上限当作安全边界即可。
    private int SafeBufferFrames => _bufferFrames > 0 ? _bufferFrames : _pending.Length / Math.Max(1, _deviceChannels);

    private void WriteBlock(int frames, int channels)
    {
        if (frames <= 0 || _renderClient is null) return;

        if (_renderClient.GetBuffer((uint)frames, out var ptr) < 0 || ptr == IntPtr.Zero) return;

        // 苹果那套「带播放时刻的音频块」：每一帧的声音都有一个应该被听到的绝对时刻
        // （进队时刻 + targetDelay）。这里按时间线算「到这一块为止本该送出多少帧」，
        // 而不是猜环形缓冲该有多深 —— 于是页面 tap 的时钟快慢、声卡的时钟快慢都只表现为
        // 「多了就丢、少了就补静音」，延迟永远等于 targetDelay，不会累积漂移。
        // 纯粹的「定深 FIFO」：环里留 targetFrames 帧就是为了做出 targetDelay 的延迟，
        // 每块要多少就取多少，绝不按绝对时刻去追/跳（追与跳都会在输出上留下断点，就是爆音）。
        var take = 0;
        lock (_sync)
        {
            if (!_primed)
            {
                _primed = _count >= _targetFrames;
            }

            if (_primed)
            {
                take = (int)Math.Min(_count, Math.Max(0, frames));
            }

            // 源比声卡快时环会缓慢积压，超过目标 10 ms 就丢最旧的，延迟不许往上飘。
            var slack = Math.Max(1, _deviceRate / 100);
            var backlog = _count - _targetFrames - (frames - take);
            if (backlog > slack)
            {
                var slip = Math.Min(backlog - slack, Math.Max(1, frames / 8));
                _readFrame = (_readFrame + slip) % _capacityFrames;
                _count -= slip;
                Interlocked.Add(ref _droppedFrames, slip);
            }
        }

        var total = frames * channels;
        Array.Clear(_pending, 0, Math.Min(_pending.Length, total));

        if (take > 0)
        {
            lock (_sync)
            {
                var first = Math.Min(take, _capacityFrames - _readFrame);
                WriteChannels(_ring.AsSpan(_readFrame * 2, first * 2), first, 0, channels);
                var rest = take - first;
                if (rest > 0)
                {
                    WriteChannels(_ring.AsSpan(0, rest * 2), rest, first, channels);
                }

                _readFrame = (_readFrame + take) % _capacityFrames;
                _count -= take;
                _consumedFrames += take;
            }
        }

        if (take < frames)
        {
            Interlocked.Add(ref _underrunFrames, frames - take);
        }

        try
        {
            Marshal.Copy(_pending, 0, ptr, Math.Min(_pending.Length, total));
        }
        finally
        {
            _renderClient.ReleaseBuffer((uint)frames, 0);

        }
    }

    /// <summary>Stereo ring → device channel layout (mono downmix, or L/R + silence for surround).</summary>
    private void WriteChannels(ReadOnlySpan<float> stereo, int frames, int frameOffset, int channels)
    {
        var baseIndex = frameOffset * channels;
        for (var frame = 0; frame < frames; frame++)
        {
            _gain += (_targetGain - _gain) * 0.0025f;
            var left = stereo[frame * 2] * _gain;
            var right = stereo[frame * 2 + 1] * _gain;
            var target = baseIndex + frame * channels;
            if (target + channels > _pending.Length) return;

            if (channels == 1)
            {
                _pending[target] = (left + right) * 0.5f;
            }
            else
            {
                _pending[target] = left;
                _pending[target + 1] = right;
                for (var channel = 2; channel < channels; channel++)
                {
                    _pending[target + channel] = 0f;
                }
            }
        }
    }

    public void Stop()
    {
        if (!_running) return;
        _running = false;

        try { _cts?.Cancel(); } catch (Exception) { /* ignore */ }

        var thread = _thread;
        if (thread is not null && thread != Thread.CurrentThread)
        {
            try { thread.Join(TimeSpan.FromSeconds(1)); } catch (Exception) { /* ignore */ }
        }

        _thread = null;

        try { _client.Stop(); } catch (Exception) { /* ignore */ }
        try { _cts?.Dispose(); } catch (Exception) { /* ignore */ }
        _cts = null;

        lock (_sync)
        {
            _count = 0;
            _readFrame = 0;
            _writeFrame = 0;
            _primed = false;
        }
    }

    public void Dispose()
    {
        if (_disposed) return;
        _disposed = true;

        try { Stop(); } catch (Exception) { /* ignore */ }

        if (_renderClient is not null)
        {
            try { Marshal.ReleaseComObject(_renderClient); } catch (Exception) { /* ignore */ }
        }

        try { Marshal.ReleaseComObject(_client); } catch (Exception) { /* ignore */ }
    }
}
