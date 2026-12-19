using System.Buffers.Binary;
using System.Collections.Concurrent;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Security.Cryptography;
using System.Text;
using NAudio.Wave;
using NAudio.Wave.SampleProviders;
using Zilux2.Analysis;

namespace Zilux2.Stems;

/// <summary>
/// 离线分轨的宿主侧服务（契约 docs/zilux2-stems-contract.md）：
/// 曲目解析/下载复用 <see cref="TrackAnalysisService"/>，自己负责 44.1 kHz 立体声窗口解码、
/// 调用 <see cref="HtdemucsSession"/>，写 wNNN.vocals.wav / wNNN.inst.wav + meta.json；
/// 4 轨请求额外写 wNNN.drums.wav / wNNN.bass.wav / wNNN.other.wav，
/// 6 轨（htdemucs_6s）写到 &lt;track&gt;\six\ 并额外写 wNNN.guitar.wav / wNNN.piano.wav + meta6.json，
/// 以及缓存预算、同一 (trackKey, window) 单飞和全局一次一个任务的闸门。
/// </summary>
internal sealed class StemSeparationService : IDisposable
{
    /// <summary>6s 模型：258 MB fp32，输出 6 轨；GPU 推理是默认路径。</summary>
    internal const string ModelFileName = "htdemucs_6s_fp32.onnx";

    /// <summary>旧 4 轨模型文件名：仍作为 2/4 轨请求的兼容回退。</summary>
    internal const string LegacyModelFileName = "htdemucs-dft-fp16-transparent.onnx";

    internal const string ModelDownloadUrl =
        "https://hf-mirror.com/StemSplitio/htdemucs-6s-onnx/resolve/main/htdemucs_6s.onnx";

    /// <summary>上游仓库里的文件名（不带 _fp32），与本机落盘名不同，下载 URL 必须用它。</summary>
    internal const string ModelDownloadFileName = "htdemucs_6s.onnx";

    /// <summary>手动放置 6s 模型时的兼容别名（部署脚本仍按 <see cref="ModelFileName"/> 同步）。</summary>
    internal const string ModelAliasFileName = "htdemucs_6s.onnx";

    internal const string ModelSha256 = "48f8e84945579f8ab340e083339e9221e03785dbe733a52c388200b6d3ca779a";

    /// <summary>6 轨一个 30 s 窗口约 39 MB；1.5 GB 够缓存约 38 个窗口。</summary>
    internal const long DefaultCacheLimitBytes = 1536L * 1024 * 1024;

    internal const string SixStemDirectoryName = "six";

    /// <summary>6 轨缓存单独一份 meta，避免覆盖/误读旧 2/4 轨的 meta.json。</summary>
    internal const string SixStemMetaFileName = "meta6.json";

    /// <summary>research §5.5：单窗口计算超过 20 s 就丢弃，前端回退 EQ。</summary>
    internal const int WindowTimeoutSeconds = 20;

    /// <summary>契约 §4：空闲 60 s 释放 ORT 会话，把 2.5 GB 工作集还给系统。</summary>
    internal const int SessionIdleSeconds = 60;

    /// <summary>模型段长换算成毫秒：343,980 / 44,100 = 7.8 s，正好 7800 ms。</summary>
    internal const int ModelSegmentMs = StemsContract.SegmentFrames * 1000 / StemsContract.SampleRate;

    private static readonly TimeSpan IdleSweepPeriod = TimeSpan.FromSeconds(10);

    private readonly TrackAnalysisService _analysis;
    private readonly StemModelInstaller _installer = new();
    private readonly ConcurrentDictionary<string, Lazy<Task<StemsOutcome>>> _inflight = new(StringComparer.Ordinal);
    private readonly SemaphoreSlim _computeGate = new(1, 1);
    private readonly CancellationTokenSource _shutdown = new();
    private readonly object _sessionGate = new();
    private readonly object _modelHashGate = new();
    private readonly Timer? _idleTimer;
    private HtdemucsSession? _session;
    private int _sessionDevice;
    private DateTime _sessionUsedUtc = DateTime.UtcNow;
    private int _activeComputations;
    private int _disposed;
    private string _modelHashPath = string.Empty;
    private long _modelHashLength;
    private DateTime _modelHashWriteUtc;
    private string _modelHashValue = string.Empty;

    internal StemSeparationService(TrackAnalysisService analysis)
    {
        _analysis = analysis;
        try
        {
            Directory.CreateDirectory(CacheRoot);
        }
        catch (Exception exception)
        {
            HostLog.Warn($"stems.cache-unavailable: {exception.Message}");
        }

        _idleTimer = new Timer(_ => ReleaseIdleSession(), null, IdleSweepPeriod, IdleSweepPeriod);
    }

    internal static string CacheRoot => Path.Combine(HostFolders.Root, "stems");

    internal long CacheLimitBytes => ReadCacheLimitBytes();

    /// <summary>
    /// 优先级：ZILUX2_STEMS_MODEL → 随包 models/htdemucs_6s_fp32.onnx（与 exe 同级）→
    /// 设置里选择的模型存放目录（默认 %LOCALAPPDATA%\Zilux2\models\）。
    /// 2/4 轨请求也优先用 6s（同一会话可降级出 4 轨）；只有 6s 完全不存在时才回退旧的 4 轨模型。
    /// 发布版把 6s 模型一起打进安装包，不再依赖首次下载。
    /// </summary>
    internal static string ResolveModelPath(bool sixStem = false)
    {
        var overridden = Environment.GetEnvironmentVariable("ZILUX2_STEMS_MODEL");
        if (!string.IsNullOrWhiteSpace(overridden))
        {
            return overridden.Trim();
        }

        var bundledSix = Path.Combine(AppContext.BaseDirectory, "models", ModelFileName);
        var bundledAlias = Path.Combine(AppContext.BaseDirectory, "models", ModelAliasFileName);
        // 每次解析都读取当前模型目录，目录改动后下一次加载会话即生效。
        var selectedDirectory = StemModelSettings.Directory;
        var hostSix = Path.Combine(selectedDirectory, ModelFileName);
        var hostAlias = Path.Combine(selectedDirectory, ModelAliasFileName);
        // 用户明确选择的自定义目录优先（目录里确实有模型时）；默认目录下仍保持随包优先的旧行为。
        var preferSelected = StemModelSettings.IsCustom;
        if (sixStem)
        {
            if (preferSelected)
            {
                if (File.Exists(hostSix))
                {
                    return hostSix;
                }

                if (File.Exists(hostAlias))
                {
                    return hostAlias;
                }
            }

            if (File.Exists(bundledSix))
            {
                return bundledSix;
            }

            if (File.Exists(bundledAlias))
            {
                return bundledAlias;
            }

            if (File.Exists(hostSix))
            {
                return hostSix;
            }

            if (File.Exists(hostAlias))
            {
                return hostAlias;
            }

            return hostSix;
        }

        var candidates = preferSelected
            ? new[] { hostSix, hostAlias, bundledSix, bundledAlias }
            : new[] { bundledSix, bundledAlias, hostSix, hostAlias };
        foreach (var candidate in candidates)
        {
            if (File.Exists(candidate))
            {
                return candidate;
            }
        }

        var hostLegacy = Path.Combine(selectedDirectory, LegacyModelFileName);
        if (preferSelected && File.Exists(hostLegacy))
        {
            return hostLegacy;
        }

        var bundledLegacy = Path.Combine(AppContext.BaseDirectory, "models", LegacyModelFileName);
        if (File.Exists(bundledLegacy))
        {
            return bundledLegacy;
        }

        return hostLegacy;
    }

    /// <summary>
    /// 模型是否在盘上。<paramref name="sixStem"/> 必须由调用方按用途传入：
    /// 不带参数会回退到 legacy 4 轨模型，六轨请求会因此被误判成「模型已就绪」，
    /// 于是既不起下载、也永远拿不到 6s 模型。
    /// </summary>
    internal static bool ModelExists(bool sixStem = false) => File.Exists(ResolveModelPath(sixStem));

    /// <summary>
    /// 允许按需下载模型：默认开；设 ZILUX2_STEMS_NO_DOWNLOAD=1 时退回旧行为（只报 model-missing）。
    /// </summary>
    internal static bool AutoDownloadEnabled =>
        Environment.GetEnvironmentVariable("ZILUX2_STEMS_NO_DOWNLOAD") is not ("1" or "true");

    internal StemModelStatus ModelStatus => _installer.Status;

    /// <summary>前端点「下载模型」或首次分离时调用；已有下载在跑就复用。</summary>
    internal StemModelStatus EnsureModel() => _installer.Ensure();

    /// <summary>
    /// 给增强 stage（分轨活动度 / 后续生成式延长）读一段 44.1 kHz 立体声窗口。
    /// 与分离管线共用同一套解码下混，避免两条链的参数漂移。
    /// </summary>
    internal static DecodedAudioWindow ReadAudioWindow(string audioPath, int window, int windowSec)
    {
        var decoded = StemsWindowReader.Read(audioPath, window, windowSec);
        return new DecodedAudioWindow(decoded.Left, decoded.Right, decoded.Frames, decoded.DurationMs);
    }

    internal readonly record struct DecodedAudioWindow(float[] Left, float[] Right, int Frames, long DurationMs);

    /// <summary>
    /// 计算第 <paramref name="request"/>.Window 个窗口；缓存命中直接 ready，
    /// 否则同步算完再返回（契约 §3.1）。同窗口并发会合并到同一个任务。
    /// </summary>
    internal async Task<StemsOutcome> EnsureWindowAsync(StemsRequest request, CancellationToken cancellationToken)
    {
        var watch = Stopwatch.StartNew();
        if (Volatile.Read(ref _disposed) != 0)
        {
            return StemsOutcome.Fail(request, "internal-error", "人声分离服务已停止");
        }

        // 6s 请求只接受 6s 模型；2/4 轨优先用 6s，缺失时才回退旧 4 轨模型。
        var modelPath = ResolveModelPath(request.SixStem);
        if (!File.Exists(modelPath))
        {
            // 安装包不再带模型：第一次要用分离时由宿主按需下载（约 246 MB），
            // 期间返回 model-downloading + 进度，页面继续轮询即可。
            if (!AutoDownloadEnabled)
            {
                return StemsOutcome.ModelMissing(request);
            }

            var status = _installer.Ensure();
            var downloaded = ResolveModelPath(request.SixStem);
            if (status.State != StemModelInstaller.Ready || !File.Exists(downloaded))
            {
                return StemsOutcome.ModelDownloading(request, status);
            }

            modelPath = downloaded;
        }

        var trackKey = BuildTrackKey(request);
        var trackDirectory = TrackDirectory(trackKey);
        string modelHash;
        try
        {
            modelHash = GetModelHash(modelPath);
        }
        catch (Exception exception) when (exception is IOException or UnauthorizedAccessException)
        {
            HostLog.Warn($"stems.model-hash-failed path={modelPath}: {exception.Message}");
            return StemsOutcome.Fail(request, "model-error", "无法读取人声分离模型：" + exception.Message);
        }

        if (TryReadCache(trackDirectory, request, modelHash, out var cacheDirectory, out var cachedFrames, out var cachedDurationMs, out var cachedRecon))
        {
            HostLog.Info(
                $"stems.hit track={trackKey} window={request.Window} windowSec={request.WindowSec} " +
                $"stems={request.ProducedStems} dir={Path.GetFileName(cacheDirectory)} frames={cachedFrames}");
            var hit = StemsOutcome.Ready(
                request,
                cachedFrames,
                cached: true,
                elapsedMs: watch.ElapsedMilliseconds,
                durationMs: cachedDurationMs);
            hit.ReconErrorDbfs = cachedRecon;
            return hit;
        }

        var flightKey = BuildFlightKey(trackKey, request);
        var lazy = _inflight.GetOrAdd(
            flightKey,
            _ => new Lazy<Task<StemsOutcome>>(
                () => Task.Run(() => RunAsync(request, trackKey, modelPath, modelHash, trackDirectory, flightKey)),
                LazyThreadSafetyMode.ExecutionAndPublication));

        Task<StemsOutcome> shared;
        try
        {
            shared = lazy.Value;
        }
        catch
        {
            _inflight.TryRemove(new KeyValuePair<string, Lazy<Task<StemsOutcome>>>(flightKey, lazy));
            throw;
        }

        try
        {
            return await shared.WaitAsync(cancellationToken).ConfigureAwait(false);
        }
        finally
        {
            if (!lazy.IsValueCreated)
            {
                _inflight.TryRemove(new KeyValuePair<string, Lazy<Task<StemsOutcome>>>(flightKey, lazy));
            }
            else
            {
                var pair = new KeyValuePair<string, Lazy<Task<StemsOutcome>>>(flightKey, lazy);
                if (shared.IsCompleted)
                {
                    _inflight.TryRemove(pair);
                }
                else
                {
                    _ = shared.ContinueWith(
                        _ => _inflight.TryRemove(pair),
                        CancellationToken.None,
                        TaskContinuationOptions.ExecuteSynchronously,
                        TaskScheduler.Default);
                }
            }
        }
    }

    /// <summary>
    /// /api/stems/audio 用：只查缓存，不触发计算。缓存命中返回 WAV 路径；
    /// 否则给出 busy / model-missing / not-ready 三种状态。
    /// </summary>
    internal StemsAudioOutcome ResolveAudio(StemsRequest request, string stem)
    {
        if (Volatile.Read(ref _disposed) != 0)
        {
            return new StemsAudioOutcome
            {
                State = StemsState.Error,
                Code = "internal-error",
                Message = "人声分离服务已停止",
            };
        }

        var trackKey = BuildTrackKey(request);
        var trackDirectory = TrackDirectory(trackKey);
        if (TryFindCachedAudio(trackDirectory, request, stem, out var path, out var frames))
        {
            return new StemsAudioOutcome { State = StemsState.Ready, Path = path, Frames = frames };
        }

        var modelPath = ResolveModelPath(request.SixStem || IsSixStemStem(stem));
        if (!File.Exists(modelPath))
        {
            return new StemsAudioOutcome { State = StemsState.ModelMissing };
        }

        if (_inflight.ContainsKey(BuildFlightKey(trackKey, request)) || _computeGate.CurrentCount == 0)
        {
            return new StemsAudioOutcome { State = StemsState.Busy };
        }

        // 4/6 轨 stem 只可能来自对应档位的缓存：该窗口还没算过时返回 busy，
        // 让前端继续等或去请求 /api/stems?stems=4|6，而不是 404 让它误判成「要重新分析」。
        if (IsFourStemStem(stem) || IsSixStemStem(stem))
        {
            return new StemsAudioOutcome { State = StemsState.Busy };
        }

        return new StemsAudioOutcome
        {
            State = StemsState.Error,
            Code = "not-found",
            Message = "该窗口尚未分离，请先请求 /api/stems",
        };
    }

    private async Task<StemsOutcome> RunAsync(
        StemsRequest request,
        string trackKey,
        string modelPath,
        string modelHash,
        string trackDirectory,
        string flightKey)
    {
        var watch = Stopwatch.StartNew();
        // 在线曲目会先下载到 trackDirectory；读完窗口就删掉，缓存里只留契约要求的 wav + meta。
        string? temporaryAudio = null;

        // 全局只跑一个分离任务；别的窗口正在算就立刻回 busy（契约 §3.1），
        // 让前端用 EQ 兜底而不是把请求排成长队。
        if (!await _computeGate.WaitAsync(0).ConfigureAwait(false))
        {
            HostLog.Info($"stems.busy key={flightKey}");
            return StemsOutcome.Busy(request);
        }

        Interlocked.Increment(ref _activeComputations);
        // 4 轨残差归位后的重建误差（dBFS）：写进 meta，回归/诊断时用来证明「四轨之和 == 原音」。
        var lastReconDbfs = double.NaN;
        try
        {
            Directory.CreateDirectory(trackDirectory);
            // 计算期间钉住这首的目录：整曲目录级 LRU 不能把正在写的窗口整目录删掉。
            using var cachePin = StemCacheLru.Pin(trackDirectory);

            // 排队期间可能已经有别的请求算完了同一窗口。
            if (TryReadCache(trackDirectory, request, modelHash, out _, out var frames, out var durationMs, out _))
            {
                return StemsOutcome.Ready(request, frames, cached: true, watch.ElapsedMilliseconds, durationMs);
            }

            var prepared = await _analysis
                .PrepareAudioAsync(request.Source, request.TrackId, request.Rel, quality: null, trackDirectory, _shutdown.Token)
                .ConfigureAwait(false);
            if (!prepared.Ok || prepared.Audio is null)
            {
                return StemsOutcome.Fail(
                    request,
                    prepared.Code.Length == 0 ? "internal-error" : prepared.Code,
                    prepared.Message);
            }

            HostLog.Info($"stems.prepare track={trackKey} source={prepared.Audio.Source} temporary={prepared.Audio.IsTemporary}");
            temporaryAudio = prepared.Audio.IsTemporary ? prepared.Audio.AudioPath : null;

            using var timeout = CancellationTokenSource.CreateLinkedTokenSource(_shutdown.Token);
            timeout.CancelAfter(TimeSpan.FromSeconds(WindowTimeoutSeconds));

            var window = await Task.Run(
                    () => StemsWindowReader.Read(prepared.Audio.AudioPath, request.Window, request.WindowSec),
                    timeout.Token)
                .ConfigureAwait(false);
            if (window.Frames <= 0)
            {
                return StemsOutcome.Fail(request, "not-found", "窗口超出曲目长度");
            }

            // 窗口数据已经在内存里，下载的临时音频可以删了（本地曲目 IsTemporary=false）。
            if (temporaryAudio is not null)
            {
                TryDelete(temporaryAudio);
                temporaryAudio = null;
            }

            var device = StemModelManager.Shared.BackendDevice;
            var separation = await Task.Run(() =>
            {
                var session = EnsureSession(modelPath, device);
                try
                {
                    return session.Separate(window.Left, window.Right, window.Frames, timeout.Token);
                }
                catch (Microsoft.ML.OnnxRuntime.OnnxRuntimeException ex)
                    when (session.Provider == "cuda" && !timeout.IsCancellationRequested)
                {
                    // 部分 CUDA 依赖在第一次卷积时才加载。当前窗口只回退一次，后续窗口复用 CPU 会话。
                    HostLog.Warn($"stems.gpu inference failed, switching to CPU: {ex.Message}");
                    var cpu = EnsureSession(modelPath, device, forceCpu: true);
                    CudaExecutionProvider.SetLast(StemProviderSelection.Cpu("inference-failed"));
                    return cpu.Separate(window.Left, window.Right, window.Frames, timeout.Token);
                }
            }, timeout.Token).ConfigureAwait(false);

            if (request.SixStem && !separation.HasSixStems)
            {
                return StemsOutcome.Fail(
                    request,
                    "model-incompatible",
                    "当前模型只输出 4 轨，6 轨需要 htdemucs_6s；请删除 ZILUX2_STEMS_MODEL 覆盖或安装 6s 模型");
            }

            var windowDirectory = WindowDirectoryFor(trackDirectory, request.SixStem);
            Directory.CreateDirectory(windowDirectory);
            var vocalsPath = VocalsPath(windowDirectory, request.Window);
            var instrumentalPath = InstrumentalPath(windowDirectory, request.Window);
            StemWav.Write16(vocalsPath, separation.VocalsLeft, separation.VocalsRight, separation.Frames);
            StemWav.Write16(instrumentalPath, separation.InstrumentalLeft, separation.InstrumentalRight, separation.Frames);

            // 只有 4/6 轨请求才多写其他轨并把 inst 换成求和；2 轨请求的落盘与旧版一致。
            if (request.SixStem)
            {
                lastReconDbfs = SixStemWriter.WriteSixStem(
                    windowDirectory,
                    request.Window,
                    separation,
                    window.Left,
                    window.Right);
            }
            else if (request.FourStem)
            {
                lastReconDbfs = SixStemWriter.WriteFourStem(
                    windowDirectory,
                    request.Window,
                    separation,
                    window.Left,
                    window.Right);
            }
            // 源文件身份：读缓存时与磁盘 FileInfo 比对，不一致就按未命中重算（T2-7）。
            var sourceIdentity = ReadSourceIdentity(prepared.Audio);
            // Stems 记「已经产出了几轨」而不是「这次请求了几轨」：
            // 2 轨/4 轨/6 轨来回切时，若这里写成请求值，切回高轨数的第一个窗口会被判未命中，
            // 明明文件都在也要再跑几十秒推理。
            var metaPath = MetaPath(windowDirectory, request.SixStem);
            var producedStems = request.ProducedStems;
            if (StemsMetaJson.TryRead(metaPath, out var priorMeta) && priorMeta is not null)
            {
                producedStems = Math.Max(producedStems, priorMeta.Stems);
            }

            StemsMetaJson.Write(metaPath, new StemsMeta
            {
                TrackKey = trackKey,
                Source = prepared.Audio.Source,
                Title = prepared.Audio.Title,
                DurationMs = window.DurationMs,
                SegmentMs = ModelSegmentMs,
                Stems = producedStems,
                ReconErrorDbfs = lastReconDbfs,
                ModelSha256 = modelHash,
                CreatedUtc = DateTime.UtcNow,
                SourceBytes = sourceIdentity?.Length ?? 0,
                SourceModifiedUtc = sourceIdentity?.LastWriteTimeUtc,
            });
            // 6 轨写在 six\ 子目录，不会自动刷新整曲目录的 mtime；不补这一下，
            // 刚算完的曲目会在下一次 Prune 里被当成「最久未访问」删掉。
            StemCacheLru.Touch(trackDirectory);

            HostLog.Info(
                $"stems.done track={trackKey} window={request.Window} stems={producedStems} " +
                $"dir={Path.GetFileName(windowDirectory)} frames={separation.Frames} " +
                $"segments={separation.Segments} peak={separation.Peak:0.####} gain={separation.Gain:0.####} " +
                $"provider={separation.Provider} reconDbfs={lastReconDbfs:0.#} elapsedMs={watch.ElapsedMilliseconds}");
            PruneCache();
            var outcome = StemsOutcome.Ready(
                request,
                separation.Frames,
                cached: false,
                elapsedMs: watch.ElapsedMilliseconds,
                durationMs: window.DurationMs);
            outcome.ReconErrorDbfs = lastReconDbfs;
            return outcome;
        }
        catch (OperationCanceledException) when (_shutdown.IsCancellationRequested)
        {
            return StemsOutcome.Fail(request, "internal-error", "宿主正在关闭");
        }
        catch (OperationCanceledException)
        {
            HostLog.Warn($"stems.timeout key={flightKey} limitSec={WindowTimeoutSeconds}");
            return StemsOutcome.Fail(
                request,
                "timeout",
                $"人声分离超时（>{WindowTimeoutSeconds} 秒），本窗口稍后重试");
        }
        catch (StemsDecodeException exception)
        {
            HostLog.Warn($"stems.decode-failed key={flightKey}: {exception.Message}");
            return StemsOutcome.Fail(request, "decode-failed", exception.Message);
        }
        catch (HtdemucsException exception)
        {
            HostLog.Warn($"stems.model-failed key={flightKey} code={exception.Code}: {exception.Message}");
            return StemsOutcome.Fail(request, exception.Code, exception.Message);
        }
        catch (Exception exception)
        {
            HostLog.Error($"stems.fail key={flightKey}: {exception}");
            return StemsOutcome.Fail(request, "internal-error", "人声分离失败：" + exception.Message);
        }
        finally
        {
            if (temporaryAudio is not null)
            {
                TryDelete(temporaryAudio);
            }

            Interlocked.Decrement(ref _activeComputations);
            _computeGate.Release();
        }
    }

    private HtdemucsSession EnsureSession(string modelPath, int device, bool forceCpu = false)
    {
        lock (_sessionGate)
        {
            // 6s 与旧 4 轨模型混用时不能复用同一会话：输出轨数不同，缓存会被写坏。
            if (_session is not null &&
                (forceCpu || _sessionDevice != device || !string.Equals(_session.ModelPath, modelPath, StringComparison.OrdinalIgnoreCase)))
            {
                HostLog.Info($"stems.session-switch from={Path.GetFileName(_session.ModelPath)} to={Path.GetFileName(modelPath)}");
                _session.Dispose();
                _session = null;
            }

            if (_session is not null)
            {
                _sessionUsedUtc = DateTime.UtcNow;
                return _session;
            }

            // 后端由设置决定：cpu 传 -1 强制不挂 CUDA；auto/cuda 传 0（挂不上 CUDA 会在 Open 里回落 CPU）。
            var session = HtdemucsSession.Open(
                modelPath,
                HtdemucsSession.DefaultThreadCount,
                gpuDevice: forceCpu ? -1 : device);
            _sessionDevice = device;
            _session = session;
            _sessionUsedUtc = DateTime.UtcNow;
            HostLog.Info(
                $"stems.session-opened threads={HtdemucsSession.DefaultThreadCount} " +
                $"segment={session.SegmentFrames} stems={session.StemCount} provider={session.Provider} " +
                $"model={Path.GetFileName(modelPath)}");
            return session;
        }
    }

    /// <summary>定时器回调：空闲 60 s 后释放 ORT 会话；不在计算中才动手。</summary>
    private void ReleaseIdleSession()
    {
        if (Volatile.Read(ref _disposed) != 0)
        {
            return;
        }

        HtdemucsSession? idle = null;
        lock (_sessionGate)
        {
            // 计算计数在进入会话前已经 +1，这里看到 0 才说明确实没人用。
            if (Volatile.Read(ref _activeComputations) > 0 || _session is null)
            {
                return;
            }

            if (DateTime.UtcNow - _sessionUsedUtc < TimeSpan.FromSeconds(SessionIdleSeconds))
            {
                return;
            }

            idle = _session;
            _session = null;
        }

        try
        {
            idle.Dispose();
            HostLog.Info("stems.session-released idle=true");
            // ORT 的 arena 不 Dispose 就还留在进程里；研究结论是这能把 2.5 GB 工作集还给系统。
            GC.Collect(GC.MaxGeneration, GCCollectionMode.Forced, blocking: true, compacting: true);
        }
        catch (Exception exception)
        {
            HostLog.Warn($"stems.session-release-failed: {exception.Message}");
        }
    }

    private bool TryReadCache(
        string trackDirectory,
        StemsRequest request,
        string modelHash,
        out string windowDirectory,
        out long frames,
        out long durationMs,
        out double reconDbfs)
    {
        windowDirectory = trackDirectory;
        frames = 0;
        durationMs = 0;
        reconDbfs = double.NaN;

        var sixDirectory = SixStemDirectory(trackDirectory);
        if (request.SixStem)
        {
            // 6 轨只认 six/ 且 meta6 明确记录 6 轨；旧 4 轨缓存不能冒充 6 轨。
            if (TryReadWindow(
                    sixDirectory,
                    request,
                    modelHash,
                    SixStemMetaFileName,
                    minimumStems: StemsContract.SixStemCount,
                    out frames,
                    out durationMs,
                    out reconDbfs))
            {
                windowDirectory = sixDirectory;
                StemCacheLru.Touch(trackDirectory);
                return true;
            }

            return false;
        }

        // 2/4 轨优先复用 six/（6s 模型同样能给出前四轨），再回退根目录的旧缓存。
        if (TryReadWindow(
                sixDirectory,
                request,
                modelHash,
                SixStemMetaFileName,
                minimumStems: request.ProducedStems,
                out frames,
                out durationMs,
                out reconDbfs))
        {
            windowDirectory = sixDirectory;
            StemCacheLru.Touch(trackDirectory);
            return true;
        }

        if (TryReadWindow(
                trackDirectory,
                request,
                modelHash,
                StemsMetaJson.FileName,
                minimumStems: request.ProducedStems,
                out frames,
                out durationMs,
                out reconDbfs))
        {
            StemCacheLru.Touch(trackDirectory);
            return true;
        }

        return false;
    }

    /// <summary>
    /// 单个缓存目录的命中判定。meta 记录的是「已经产出的轨数」，
    /// 所以 2 轨请求可以吃 4/6 轨缓存，反过来不行。
    /// </summary>
    private bool TryReadWindow(
        string windowDirectory,
        StemsRequest request,
        string modelHash,
        string metaFileName,
        int minimumStems,
        out long frames,
        out long durationMs,
        out double reconDbfs)
    {
        frames = 0;
        durationMs = 0;
        reconDbfs = double.NaN;
        var metaPath = Path.Combine(windowDirectory, metaFileName);
        if (!StemsMetaJson.TryRead(metaPath, out var meta) || meta is null)
        {
            return false;
        }

        // 换模型 / 换段长都视为未命中（研究 §5.3：键版本化）。
        if (!string.Equals(meta.ModelSha256, modelHash, StringComparison.OrdinalIgnoreCase) ||
            meta.SegmentMs != ModelSegmentMs)
        {
            return false;
        }

        // 源文件身份（T2-7）：同名文件被重导出/替换后 trackKey 不变、内容已经变了，
        // 必须按未命中重算，否则会把旧分轨发给新音频。
        if (!SourceMatches(request, meta))
        {
            return false;
        }

        var vocalsPath = VocalsPath(windowDirectory, request.Window);
        var instrumentalPath = InstrumentalPath(windowDirectory, request.Window);
        if (!File.Exists(vocalsPath) || !File.Exists(instrumentalPath))
        {
            return false;
        }

        if (meta.Stems < minimumStems ||
            (request.FourStem && !HasFourStem(windowDirectory, request.Window)) ||
            (request.SixStem && !HasSixStem(windowDirectory, request.Window)))
        {
            return false;
        }

        var vocalsFrames = StemWav.ReadFrameCount(vocalsPath);
        var instrumentalFrames = StemWav.ReadFrameCount(instrumentalPath);
        if (vocalsFrames <= 0 || vocalsFrames != instrumentalFrames)
        {
            return false;
        }

        // windowSec 只用于调试，但缓存文件名不带 windowSec；按 meta 里的整曲时长
        // 反推本次请求应有的帧数，短窗口与整窗口不会互相误命中（研究 §5.3）。
        if (!FramesMatchRequest(vocalsFrames, meta.DurationMs, request))
        {
            return false;
        }

        frames = vocalsFrames;
        durationMs = meta.DurationMs;
        reconDbfs = meta.ReconErrorDbfs;
        return true;
    }

    /// <summary>drums/bass/other 只存在于 4/6 轨缓存；vocals/instrumental 两代缓存都成立。</summary>
    internal static bool IsFourStemStem(string stem) => stem is "drums" or "bass" or "other";

    /// <summary>guitar/piano 只存在于 6 轨缓存。</summary>
    internal static bool IsSixStemStem(string stem) => stem is "guitar" or "piano";

    /// <summary>
    /// 落盘时的源文件身份：本地曲目取 FileInfo；在线曲目是临时下载文件、没有稳定身份，返回 null（T2-7）。
    /// </summary>
    private static FileInfo? ReadSourceIdentity(PreparedTrackAudio audio)
    {
        if (audio.IsTemporary || string.IsNullOrWhiteSpace(audio.AudioPath))
        {
            return null;
        }

        try
        {
            var info = new FileInfo(audio.AudioPath);
            return info.Exists ? info : null;
        }
        catch (Exception exception) when (exception is IOException or UnauthorizedAccessException
                                              or ArgumentException or NotSupportedException)
        {
            HostLog.Warn($"stems.source-info-failed path={audio.AudioPath}: {exception.Message}");
            return null;
        }
    }

    /// <summary>
    /// 缓存里的源文件身份是否仍与磁盘一致（T2-7）。同名文件被重导出/替换后 trackKey 并不变，
    /// 只靠路径键会一直命中旧分轨，所以这里比对字节数与修改时间（精确到 tick）。
    /// 旧 meta 缺这两个字段一律按未命中重算一次；取不到 FileInfo（文件没了/权限/网络盘）也不盲信缓存。
    /// 在线曲目是临时下载文件、没有稳定身份，保持旧行为（只校验模型/段长/轨数）。
    /// </summary>
    private bool SourceMatches(StemsRequest request, StemsMeta meta)
    {
        if (!string.Equals((request.Source ?? string.Empty).Trim(), "local", StringComparison.OrdinalIgnoreCase))
        {
            return true;
        }

        if (meta.SourceBytes <= 0 || meta.SourceModifiedUtc is null)
        {
            HostLog.Info(
                $"stems.cache-source-unknown key={meta.TrackKey} window={request.Window}: 旧 meta 没有源文件身份，按未命中重算");
            return false;
        }

        var path = _analysis?.ResolveLocalPath(request.Rel);
        if (string.IsNullOrWhiteSpace(path))
        {
            HostLog.Warn(
                $"stems.cache-source-unresolved key={meta.TrackKey} rel={request.Rel}: 无法解析源文件，按未命中处理");
            return false;
        }

        try
        {
            var info = new FileInfo(path);
            if (!info.Exists)
            {
                HostLog.Warn($"stems.cache-source-missing path={path}: 按未命中处理");
                return false;
            }

            if (info.Length != meta.SourceBytes || info.LastWriteTimeUtc != meta.SourceModifiedUtc.Value)
            {
                HostLog.Info(
                    $"stems.cache-stale key={meta.TrackKey} window={request.Window} " +
                    $"bytes={meta.SourceBytes}->{info.Length} " +
                    $"modified={meta.SourceModifiedUtc.Value:O}->{info.LastWriteTimeUtc:O}");
                return false;
            }

            return true;
        }
        catch (Exception exception) when (exception is IOException or UnauthorizedAccessException
                                              or ArgumentException or NotSupportedException)
        {
            HostLog.Warn($"stems.cache-source-info-failed path={path}: {exception.Message}");
            return false;
        }
    }

    /// <summary>
    /// 4 轨是否齐全：drums/bass/other 都在，且帧数与 vocals 一致。缺一轨就返回 false，
    /// 让调用方按未命中重算（缓存里可能只有旧版写下的 2 轨）。
    /// </summary>
    private static bool HasFourStem(string windowDirectory, int window) =>
        HasStemSet(windowDirectory, window, requireSix: false);

    /// <summary>6 轨是否齐全：在 4 轨基础上再要求 guitar/piano 且帧数一致。</summary>
    private static bool HasSixStem(string windowDirectory, int window) =>
        HasStemSet(windowDirectory, window, requireSix: true);

    private static bool HasStemSet(string windowDirectory, int window, bool requireSix)
    {
        var vocalsFrames = StemWav.ReadFrameCount(VocalsPath(windowDirectory, window));
        if (vocalsFrames <= 0)
        {
            return false;
        }

        if (StemWav.ReadFrameCount(DrumsPath(windowDirectory, window)) != vocalsFrames ||
            StemWav.ReadFrameCount(BassPath(windowDirectory, window)) != vocalsFrames ||
            StemWav.ReadFrameCount(OtherPath(windowDirectory, window)) != vocalsFrames)
        {
            return false;
        }

        return !requireSix ||
               (StemWav.ReadFrameCount(GuitarPath(windowDirectory, window)) == vocalsFrames &&
                StemWav.ReadFrameCount(PianoPath(windowDirectory, window)) == vocalsFrames);
    }

    /// <summary>
    /// 缓存里的帧数是否就是本次请求该有的长度。整窗必须精确相等；末窗允许几十帧误差，
    /// 因为 meta.durationMs 是按毫秒取整存的，重算总帧数时会差一点点。
    /// </summary>
    private static bool FramesMatchRequest(long frames, long durationMs, StemsRequest request)
    {
        var totalFrames = (long)Math.Round(durationMs * StemsContract.SampleRate / 1000d);
        var remaining = totalFrames - request.StartFrame;
        if (remaining <= 0)
        {
            return false;
        }

        var expected = Math.Min((long)request.RequestedFrames, remaining);
        // 末窗允许 0.2 s 误差：meta.durationMs 是毫秒取整，短尾窗按毫秒反推会差几十毫秒；
        // 0.2 s 远小于 windowSec(10–30) 的帧差，不会把短窗与整窗互相误命中。
        var tolerance = expected < request.RequestedFrames
            ? Math.Max(64, StemsContract.SampleRate / 5)
            : 0;
        return Math.Abs(frames - expected) <= tolerance;
    }

    private bool TryFindCachedAudio(
        string trackDirectory,
        StemsRequest request,
        string stem,
        out string path,
        out long frames)
    {
        path = string.Empty;
        frames = 0;

        // 6s 模型写 six/；2/4 轨请求也优先从 six/ 降级取前四轨，拿不到再看根目录旧缓存。
        if (TryFindCachedAudioIn(
                SixStemDirectory(trackDirectory),
                SixStemMetaFileName,
                request,
                stem,
                out path,
                out frames))
        {
            StemCacheLru.Touch(trackDirectory);
            return true;
        }

        if (IsSixStemStem(stem))
        {
            return false;
        }

        if (TryFindCachedAudioIn(
                trackDirectory,
                StemsMetaJson.FileName,
                request,
                stem,
                out path,
                out frames))
        {
            StemCacheLru.Touch(trackDirectory);
            return true;
        }

        return false;
    }

    private bool TryFindCachedAudioIn(
        string windowDirectory,
        string metaFileName,
        StemsRequest request,
        string stem,
        out string path,
        out long frames)
    {
        path = string.Empty;
        frames = 0;
        var metaPath = Path.Combine(windowDirectory, metaFileName);
        if (!StemsMetaJson.TryRead(metaPath, out var meta) || meta is null || meta.SegmentMs != ModelSegmentMs)
        {
            return false;
        }

        // drums/bass/other 要求 4 轨缓存，guitar/piano 要求 6 轨；meta 不够就不算命中，
        // 由 ResolveAudio 转成 409 busy，避免把半套文件发出去。
        var requiredStems = IsSixStemStem(stem)
            ? StemsContract.SixStemCount
            : IsFourStemStem(stem) ? StemsContract.FourStemCount : StemsContract.TwoStemCount;
        if (meta.Stems < requiredStems)
        {
            return false;
        }

        if (IsSixStemStem(stem) && !HasSixStem(windowDirectory, request.Window))
        {
            return false;
        }

        if (IsFourStemStem(stem) && !HasFourStem(windowDirectory, request.Window))
        {
            return false;
        }

        // 源文件身份（T2-7）：与 TryReadCache 同一套判定，
        // 避免 /api/stems/audio 在源文件被替换后继续发旧分轨。
        if (!SourceMatches(request, meta))
        {
            return false;
        }

        // 各轨走各自的 wav；其余（含未知值）仍按旧行为落到 vocals，
        // 参数合法性由 LocalMusicServer 在入口处校验。
        var candidate = stem switch
        {
            "instrumental" => InstrumentalPath(windowDirectory, request.Window),
            "drums" => DrumsPath(windowDirectory, request.Window),
            "bass" => BassPath(windowDirectory, request.Window),
            "other" => OtherPath(windowDirectory, request.Window),
            "guitar" => GuitarPath(windowDirectory, request.Window),
            "piano" => PianoPath(windowDirectory, request.Window),
            _ => VocalsPath(windowDirectory, request.Window),
        };
        if (!File.Exists(candidate))
        {
            return false;
        }

        var count = StemWav.ReadFrameCount(candidate);
        if (count <= 0)
        {
            return false;
        }

        // 与 TryReadCache 同一套帧数校验：短窗口调试写下的 wNNN 不会被整窗口误用。
        if (!FramesMatchRequest(count, meta.DurationMs, request))
        {
            return false;
        }

        // 模型换了但 meta 还是旧的：不能把旧模型的音轨当新结果发出去。
        var modelPath = ResolveModelPath(request.SixStem || IsSixStemStem(stem));
        if (File.Exists(modelPath))
        {
            try
            {
                var modelHash = GetModelHash(modelPath);
                if (!string.Equals(modelHash, meta.ModelSha256, StringComparison.OrdinalIgnoreCase))
                {
                    return false;
                }
            }
            catch (Exception exception) when (exception is IOException or UnauthorizedAccessException)
            {
                HostLog.Warn($"stems.model-hash-failed path={modelPath}: {exception.Message}");
                return false;
            }
        }

        path = candidate;
        frames = count;
        return true;
    }

    /// <summary>
    /// 模型文件 SHA-256（按 路径+长度+mtime 记忆）。同时用于缓存键：换模型自动失效。
    /// 首次调用要读 124 MB（约 0.2–0.4 s），之后命中记忆。
    /// </summary>
    private string GetModelHash(string modelPath)
    {
        lock (_modelHashGate)
        {
            var info = new FileInfo(modelPath);
            if (string.Equals(_modelHashPath, modelPath, StringComparison.OrdinalIgnoreCase) &&
                _modelHashLength == info.Length &&
                _modelHashWriteUtc == info.LastWriteTimeUtc &&
                _modelHashValue.Length > 0)
            {
                return _modelHashValue;
            }

            using var stream = new FileStream(
                modelPath,
                FileMode.Open,
                FileAccess.Read,
                FileShare.Read,
                1 << 20,
                FileOptions.SequentialScan);
            var hash = Convert.ToHexString(SHA256.HashData(stream)).ToLowerInvariant();
            _modelHashPath = modelPath;
            _modelHashLength = info.Length;
            _modelHashWriteUtc = info.LastWriteTimeUtc;
            _modelHashValue = hash;
            return hash;
        }
    }

    /// <summary>预算由 StemCacheLru 统一解析（cache-policy.json 的 maxStemCacheMb / 环境变量 / 设置页）。</summary>
    private static long ReadCacheLimitBytes() => StemCacheLru.ResolveLimitBytes();

    private static string BuildTrackKey(StemsRequest request)
    {
        var source = (request.Source ?? string.Empty).Trim().ToLowerInvariant();
        return string.Equals(source, "local", StringComparison.Ordinal)
            ? "local:" + (request.Rel ?? string.Empty).Trim()
            : source + ":" + (request.TrackId ?? string.Empty).Trim();
    }

    // 4 轨与 2 轨分开单飞：否则 4 轨请求可能 join 到已在跑的 2 轨任务，
    // 拿到 ready 却没有 drums/bass/other 文件。
    private static string BuildFlightKey(string trackKey, StemsRequest request) =>
        string.Create(
            CultureInfo.InvariantCulture,
            $"{trackKey}|{request.Window}|{request.WindowSec}|s{request.Stems}");

    private static string TrackDirectory(string trackKey) =>
        Path.Combine(CacheRoot, Sha1Hex(trackKey));

    /// <summary>6 轨窗口单独放 &lt;track&gt;\six\，根目录继续留给 2/4 轨旧缓存。</summary>
    private static string SixStemDirectory(string trackDirectory) =>
        Path.Combine(trackDirectory, SixStemDirectoryName);

    internal static string WindowDirectoryFor(string trackDirectory, bool sixStem) =>
        sixStem ? SixStemDirectory(trackDirectory) : trackDirectory;

    internal static string MetaPath(string windowDirectory, bool sixStem) =>
        Path.Combine(windowDirectory, sixStem ? SixStemMetaFileName : StemsMetaJson.FileName);

    private static string Sha1Hex(string value) =>
        Convert.ToHexString(SHA1.HashData(Encoding.UTF8.GetBytes(value))).ToLowerInvariant();

    private static string VocalsPath(string directory, int window) =>
        Path.Combine(directory, string.Create(CultureInfo.InvariantCulture, $"w{window:D3}.vocals.wav"));

    private static string InstrumentalPath(string directory, int window) =>
        Path.Combine(directory, string.Create(CultureInfo.InvariantCulture, $"w{window:D3}.inst.wav"));

    private static string DrumsPath(string directory, int window) => StemPath(directory, window, "drums");

    private static string BassPath(string directory, int window) => StemPath(directory, window, "bass");

    private static string OtherPath(string directory, int window) => StemPath(directory, window, "other");

    private static string GuitarPath(string directory, int window) => StemPath(directory, window, "guitar");

    private static string PianoPath(string directory, int window) => StemPath(directory, window, "piano");

    /// <summary>各轨的落盘路径：wNNN.drums.wav / wNNN.bass.wav / wNNN.other.wav / wNNN.guitar.wav / wNNN.piano.wav。</summary>
    private static string StemPath(string directory, int window, string stem) =>
        Path.Combine(directory, string.Create(CultureInfo.InvariantCulture, $"w{window:D3}.{stem}.wav"));

    /// <summary>线性幅度转 dBFS，仅用于日志（0 → -inf）。</summary>
    private static double ToDbfs(float amplitude) =>
        amplitude <= 0f ? double.NegativeInfinity : 20d * Math.Log10(amplitude);

    /// <summary>
    /// 整曲目录级 LRU（T2-5）：按目录 LastWriteTimeUtc 从旧到新整目录删除，直到预算内。
    /// 正在计算的目录被 <see cref="StemCacheLru.Pin"/> 钉住，这里会跳过。
    /// </summary>
    private void PruneCache()
    {
        try
        {
            var limit = ReadCacheLimitBytes();
            var (removed, remaining) = StemCacheLru.Prune(CacheRoot, limit, StemCacheLru.IsPinned);
            if (removed > 0)
            {
                HostLog.Info($"stems.prune removed-dirs={removed} remaining={remaining} limit={limit}");
            }
        }
        catch (Exception exception)
        {
            HostLog.Warn($"stems.prune-failed: {exception.Message}");
        }
    }

    public void Dispose()
    {
        if (Interlocked.Exchange(ref _disposed, 1) != 0)
        {
            return;
        }

        HostLog.Info("stems.disposed");
        try
        {
            _shutdown.Cancel();
        }
        catch (ObjectDisposedException)
        {
            // 已释放：忽略。
        }

        _idleTimer?.Dispose();

        HtdemucsSession? session;
        lock (_sessionGate)
        {
            session = _session;
            _session = null;
        }

        session?.Dispose();
        _installer.Dispose();
        // 注意：不 Dispose _computeGate / _shutdown，避免正在跑的 finally 与
        // CancelAfter 注册撞上 ObjectDisposedException；它们没有非托管句柄，代价可忽略。
    }

    // ------------------------------------------------------------------
    // 44.1 kHz 立体声窗口解码
    // ------------------------------------------------------------------

    private sealed class DecodedWindow
    {
        public required float[] Left { get; init; }

        public required float[] Right { get; init; }

        public required int Frames { get; init; }

        public required long DurationMs { get; init; }
    }

    private sealed class StemsDecodeException : Exception
    {
        internal StemsDecodeException(string message)
            : base(message)
        {
        }
    }

    /// <summary>
    /// 用 Media Foundation 打开整首歌，seek 到窗口起点，只读窗口需要的帧；
    /// 44.1 kHz / 立体声直接读，其它采样率用 WDL 重采样，单声道复制成两轨。
    /// </summary>
    private static class StemsWindowReader
    {
        internal static DecodedWindow Read(string audioPath, int window, int windowSec)
        {
            if (!File.Exists(audioPath))
            {
                throw new StemsDecodeException("找不到音频文件");
            }

            MediaFoundationReader reader;
            try
            {
                reader = new MediaFoundationReader(audioPath);
            }
            catch (Exception exception)
            {
                throw new StemsDecodeException("无法解码音频：" + exception.Message);
            }

            using (reader)
            {
                var sourceRate = reader.WaveFormat.SampleRate;
                var sourceChannels = reader.WaveFormat.Channels;
                var totalMs = reader.TotalTime.TotalMilliseconds;
                if (sourceRate <= 0 || sourceChannels <= 0 || totalMs <= 0)
                {
                    throw new StemsDecodeException("音频格式不受支持");
                }

                var totalFrames = (long)Math.Round(totalMs * StemsContract.SampleRate / 1000d);
                var startFrame = window * (long)StemsContract.WindowFrames;
                if (startFrame >= totalFrames)
                {
                    return new DecodedWindow
                    {
                        Left = Array.Empty<float>(),
                        Right = Array.Empty<float>(),
                        Frames = 0,
                        DurationMs = (long)Math.Round(totalMs),
                    };
                }

                if (window > 0)
                {
                    if (!reader.CanSeek)
                    {
                        throw new StemsDecodeException("音频不支持定位，无法取非首个窗口");
                    }

                    reader.CurrentTime = TimeSpan.FromMilliseconds(window * (double)StemsContract.WindowMs);
                }

                var wanted = (int)Math.Min(windowSec * (long)StemsContract.SampleRate, totalFrames - startFrame);
                var provider = BuildProvider(reader);
                var left = new float[wanted];
                var right = new float[wanted];
                var buffer = new float[8192 * 2];
                var filled = 0;
                var zeroReads = 0;
                while (filled < wanted)
                {
                    var wantSamples = Math.Min(buffer.Length, (wanted - filled) * 2);
                    var read = provider.Read(buffer.AsSpan(0, wantSamples));
                    if (read <= 0)
                    {
                        // WDL 重采样器在极少数边界上可能先返回 0；连续几次 0 才当作 EOF。
                        if (++zeroReads >= 4)
                        {
                            break;
                        }

                        continue;
                    }

                    zeroReads = 0;
                    var frames = read / 2;
                    for (var i = 0; i < frames; i++)
                    {
                        left[filled + i] = buffer[i * 2];
                        right[filled + i] = buffer[i * 2 + 1];
                    }

                    filled += frames;
                }

                if (filled == 0)
                {
                    throw new StemsDecodeException("窗口内没有读到音频样本");
                }

                if (filled < left.Length)
                {
                    Array.Resize(ref left, filled);
                    Array.Resize(ref right, filled);
                }

                return new DecodedWindow
                {
                    Left = left,
                    Right = right,
                    Frames = filled,
                    DurationMs = (long)Math.Round(totalMs),
                };
            }
        }

        private static ISampleProvider BuildProvider(MediaFoundationReader reader)
        {
            var stereo = new StereoAdapter(reader.ToSampleProvider());
            return stereo.WaveFormat.SampleRate == StemsContract.SampleRate
                ? stereo
                : new WdlResamplingSampleProvider(stereo, StemsContract.SampleRate);
        }
    }

    /// <summary>
    /// 任意声道数 → 交错立体声。
    /// 单声道复制；立体声直通；≥3 声道按「中置 −3 dB 混入、环绕 −3 dB 混入、LFE 丢弃」下混
    /// ——5.1 的声道序是 FL/FR/FC/LFE/BL/BR，只取前两声道会把中置（流行歌人声主体）整轨丢掉，
    /// 分离出的人声近乎空白，用户会以为模型没跑。
    /// </summary>
    private sealed class StereoAdapter : ISampleProvider
    {
        private readonly ISampleProvider _source;
        private readonly int _channels;
        private float[] _buffer = Array.Empty<float>();

        internal StereoAdapter(ISampleProvider source)
        {
            _source = source;
            _channels = source.WaveFormat.Channels;
            WaveFormat = WaveFormat.CreateIeeeFloatWaveFormat(source.WaveFormat.SampleRate, 2);
        }

        public WaveFormat WaveFormat { get; }

        public int Read(Span<float> buffer)
        {
            var framesWanted = buffer.Length / 2;
            var need = framesWanted * _channels;
            if (_buffer.Length < need)
            {
                _buffer = new float[need];
            }

            var read = _source.Read(_buffer.AsSpan(0, need));
            var frames = read / _channels;
            for (var frame = 0; frame < frames; frame++)
            {
                float left;
                float right;
                if (_channels == 1)
                {
                    left = right = _buffer[frame];
                }
                else if (_channels == 2)
                {
                    left = _buffer[frame * _channels];
                    right = _buffer[frame * _channels + 1];
                }
                else
                {
                    var baseIndex = frame * _channels;
                    left = _buffer[baseIndex];
                    right = _buffer[baseIndex + 1];
                    // 中置（人声/主旋律）与环绕按 −3 dB（0.7071）混入；LFE（index 3）丢弃，
                    // 它的能量集中在 120 Hz 以下，混进来只会让分离器把低频当成人声残留。
                    if (_channels >= 3)
                    {
                        var center = _buffer[baseIndex + 2] * 0.7071f;
                        left += center;
                        right += center;
                    }

                    for (var channel = 4; channel < _channels; channel++)
                    {
                        var surround = _buffer[baseIndex + channel] * 0.7071f;
                        if ((channel & 1) == 0)
                        {
                            left += surround;
                        }
                        else
                        {
                            right += surround;
                        }
                    }
                }

                buffer[frame * 2] = left;
                buffer[frame * 2 + 1] = right;
            }

            return frames * 2;
        }
    }

    private static void TryDelete(string path)
    {
        try
        {
            if (File.Exists(path))
            {
                File.Delete(path);
            }
        }
        catch
        {
            // 临时文件删不掉不影响结果。
        }
    }
}
