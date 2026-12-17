using System;
using System.Diagnostics;

namespace Zilux2.Audio;

/// <summary>
/// 原生回放输出（设置里的「原生音频输出」）：页面 AudioWorklet 把最终立体声混音
/// 以 Float32 PCM 推到宿主，这里交给 WASAPI 以 Zilux2.exe 的身份渲染到所选/默认扬声器。
/// 这样 OBS 等采集软件就能在应用程序列表里选中 Zilux2 的声音。
/// </summary>
internal sealed class NativeAudioOutput : IDisposable
{
    // 页面约每 21ms 推一块 PCM（1024 帧），80ms 水位约合 3.8 块：
    // 足够吸收主线程抖动与 WASAPI 共享模式 10ms 周期，又比原来的 120ms 少约 40ms 延迟。
    private const int TargetDelayMilliseconds = 80;
    private readonly object _sync = new();
    private LocalMonitorRenderer? _renderer;
    private int _tapId = -1;
    private long _lastPushTicks;
    private bool _disposed;

    /// <summary>渲染线程异常退出 / 设备失效时触发（任意线程）。页面据此自动降级回系统输出。</summary>
    public event Action<string>? Faulted;

    public bool IsRunning
    {
        get
        {
            lock (_sync) return _renderer is not null;
        }
    }

    /// <summary>按页面 AudioContext 的采样率和当前浏览器所选输出设备的友好名称建立/重建原生输出。</summary>
    public void Configure(int sourceRate, string? deviceName)
    {
        LocalMonitorRenderer? previous;
        lock (_sync)
        {
            if (_disposed) return;
            previous = _renderer;
            _renderer = null;
            _tapId = -1;
            _lastPushTicks = 0;
        }
        if (previous is not null)
        {
            previous.Faulted -= OnRendererFaulted;
            try { previous.Dispose(); } catch (Exception) { /* ignore */ }
        }

        var rate = Math.Clamp(sourceRate, 8000, 192000);
        var renderer = new LocalMonitorRenderer(rate, 2, TargetDelayMilliseconds, deviceName);
        renderer.Faulted += OnRendererFaulted;
        try
        {
            renderer.Start();
        }
        catch
        {
            renderer.Faulted -= OnRendererFaulted;
            try { renderer.Dispose(); } catch (Exception) { /* ignore */ }
            throw;
        }

        lock (_sync)
        {
            if (_disposed)
            {
                renderer.Faulted -= OnRendererFaulted;
                try { renderer.Dispose(); } catch (Exception) { /* ignore */ }
                return;
            }
            _renderer = renderer;
        }
    }

    private void OnRendererFaulted(string reason)
    {
        LocalMonitorRenderer? previous;
        lock (_sync)
        {
            previous = _renderer;
            if (previous is null) return;
            _renderer = null;
            _tapId = -1;
            _lastPushTicks = 0;
        }
        previous.Faulted -= OnRendererFaulted;
        try { previous.Dispose(); } catch (Exception) { /* ignore */ }
        try { Faulted?.Invoke(reason); } catch (Exception) { /* 页面可能已销毁 */ }
    }

    /// <summary>推入一段交错双声道 Float32 PCM（frames 帧）。tapId 用于丢弃旧页面/旧节点迟到的数据。</summary>
    public void Push(int tapId, float[] interleaved, int frames)
    {
        LocalMonitorRenderer? renderer;
        lock (_sync)
        {
            renderer = _renderer;
            if (renderer is null || frames <= 0) return;
            var now = Stopwatch.GetTimestamp();
            if (tapId >= 0)
            {
                if (tapId < _tapId) return;
                if (tapId > _tapId)
                {
                    _tapId = tapId;
                    _lastPushTicks = now;
                }
                else
                {
                    _lastPushTicks = now;
                }
            }
            else
            {
                if (_lastPushTicks != 0 &&
                    (now - _lastPushTicks) * 1000.0 / Stopwatch.Frequency > 1500)
                {
                    return;
                }
                _lastPushTicks = now;
            }
        }
        try { renderer.Push(interleaved, frames); } catch (Exception) { /* ignore malformed block */ }
    }

    public void Reset()
    {
        LocalMonitorRenderer? previous;
        lock (_sync)
        {
            previous = _renderer;
            _renderer = null;
            _tapId = -1;
            _lastPushTicks = 0;
        }
        if (previous is not null)
        {
            previous.Faulted -= OnRendererFaulted;
            try { previous.Dispose(); } catch (Exception) { /* ignore */ }
        }
    }

    public void Dispose()
    {
        LocalMonitorRenderer? previous;
        lock (_sync)
        {
            _disposed = true;
            previous = _renderer;
            _renderer = null;
            _tapId = -1;
            _lastPushTicks = 0;
        }
        if (previous is not null)
        {
            previous.Faulted -= OnRendererFaulted;
            try { previous.Dispose(); } catch (Exception) { /* ignore */ }
        }
    }
}
