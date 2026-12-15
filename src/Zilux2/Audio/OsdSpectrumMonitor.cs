using System.Diagnostics;

namespace Zilux2.Audio;

/// <summary>
/// 只为歌曲胶囊提供真实输出频谱：读取默认渲染端点的 WASAPI loopback，
/// 把低频到高频压成 5 根律动条。胶囊隐藏就停止，不常驻占用音频客户端。
/// </summary>
internal sealed class OsdSpectrumMonitor : IDisposable
{
    private CancellationTokenSource? _cts;
    private Thread? _thread;

    internal event Action<float[]>? Updated;
    /// <summary>环回捕获无法启动或中途断开；胶囊据此隐藏频谱条并退回普通玻璃卡片。</summary>
    internal event Action? Unavailable;

    internal void Start()
    {
        if (_thread is not null)
        {
            return;
        }

        var cts = new CancellationTokenSource();
        _cts = cts;
        var thread = new Thread(() => Run(cts.Token))
        {
            IsBackground = true,
            Name = "Zilux2.OSD.Spectrum",
        };
        thread.SetApartmentState(ApartmentState.MTA);
        _thread = thread;
        thread.Start();
    }

    internal void Stop()
    {
        var cts = _cts;
        _cts = null;
        _thread = null;
        try
        {
            cts?.Cancel();
        }
        catch
        {
        }
    }

    private void Run(CancellationToken token)
    {
        using var capture = new LoopbackCapture();
        if (!capture.TryStart())
        {
            HostLog.Warn($"[osd] spectrum capture unavailable: {capture.LastError}");
            Unavailable?.Invoke();
            return;
        }

        var analyzer = new AudioAnalyzer { SampleRate = capture.SampleRate };
        var buffer = new float[32768];
        // WASAPI 事件在播放时约每 10ms 唤醒一次。读取仍及时排空缓冲，但 60～100Hz 的
        // 5 根小频谱条限在约 45fps：比 30fps 顺滑，又只让 UI 线程承担不到一半的旧派发量。
        var frameInterval = Stopwatch.Frequency / 45;
        var nextFrame = 0L;
        while (!token.IsCancellationRequested)
        {
            try
            {
                if (capture.WaitForData(40))
                {
                    var count = capture.Read(buffer);
                    if (count > 0)
                    {
                        analyzer.Push(buffer, count);
                    }
                }

                if (token.IsCancellationRequested)
                {
                    break;
                }

                var now = Stopwatch.GetTimestamp();
                if (now < nextFrame)
                {
                    continue;
                }

                nextFrame = now + frameInterval;
                var bands = analyzer.Analyze().Bands;
                var bars = new[]
                {
                    Math.Clamp(Math.Max(bands[0], bands[1]) * 1.35f, 0f, 1f),
                    Math.Clamp(Math.Max(bands[1], bands[2]) * 1.35f, 0f, 1f),
                    Math.Clamp(Math.Max(bands[2], bands[3]) * 1.35f, 0f, 1f),
                    Math.Clamp(Math.Max(bands[4], bands[5]) * 1.35f, 0f, 1f),
                    Math.Clamp(Math.Max(bands[6], bands[7]) * 1.35f, 0f, 1f),
                };
                Updated?.Invoke(bars);
            }
            catch (Exception exception)
            {
                HostLog.Warn($"[osd] spectrum capture stopped: {exception.Message}");
                Unavailable?.Invoke();
                break;
            }
        }
    }

    public void Dispose()
    {
        Stop();
    }
}
