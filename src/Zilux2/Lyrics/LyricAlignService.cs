using System.Collections.Concurrent;
using System.Diagnostics;
using System.IO;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.ML.OnnxRuntime;
using Microsoft.ML.OnnxRuntime.Tensors;
using Zilux2.Analysis;

namespace Zilux2.Lyrics;

/// <summary>
/// 自动逐词歌词服务：取音频 → 16 kHz 解码 → log-mel 分窗 → ONNX 音素模型 → CTC 对齐 → 缓存。
/// 模型资产见 LyricAlignAssets；HTTP 入口在 LocalMusicServer（/api/lyric-align）。
/// </summary>
internal sealed class LyricAlignService : IDisposable
{
    private const int MaxLines = 2000;
    private const int MaxLineChars = 2000;
    private const int MaxTotalChars = 100_000;
    private const int CacheLimitFiles = 2000;
    private const int ComputeTimeoutSeconds = 180;

    private readonly TrackAnalysisService _analysis;
    private readonly SemaphoreSlim _gate = new(1, 1);
    private readonly ConcurrentDictionary<string, Lazy<Task<LyricAlignOutcome>>> _inflight = new();
    private readonly object _runtimeLock = new();
    private LyricAlignAssets? _assets;
    private LyricAlignPronouncer? _pronouncer;
    private InferenceSession? _session;
    private int _disposed;

    public LyricAlignService(TrackAnalysisService analysis)
    {
        _analysis = analysis;
        try
        {
            _assets = LyricAlignAssets.Resolve();
            if (_assets is not null)
            {
                HostLog.Info(
                    $"[lyricAlign] assets dir={_assets.DirectoryPath} version={_assets.Version} " +
                    $"model={_assets.ModelBytes}B sha={_assets.Sha256[..12]}");
            }
            else
            {
                HostLog.Warn("[lyricAlign] model assets not found");
            }
        }
        catch (Exception exception)
        {
            HostLog.Warn($"[lyricAlign] asset resolve failed: {exception.Message}");
        }
    }

    private string CacheDirectory => Path.Combine(HostFolders.Root, "lyric-align", "cache");

    private string TempRoot => Path.Combine(HostFolders.Root, "lyric-align", "tmp");

    public LyricAlignStatusResponse Status()
    {
        var assets = _assets;
        var pronLoaded = _pronouncer is not null;
        var response = new LyricAlignStatusResponse
        {
            Ok = true,
            Ready = assets is not null,
            Model = assets?.Version ?? LyricAlignAssets.ModelId,
            AlignerVersion = LyricAlignAssets.AlignerVersion,
            Sha256 = assets?.Sha256,
            ModelBytes = assets?.ModelBytes ?? 0,
            Directory = assets?.DirectoryPath,
            ModelFile = assets is null ? null : Path.GetFileName(assets.ModelPath),
            PronunciationFile = assets is null ? null : Path.GetFileName(assets.PronunciationPath),
            PronunciationBytes = assets is null ? 0 : SafeFileLength(assets.PronunciationPath),
            PronunciationLoaded = pronLoaded,
        };
        if (assets is null)
        {
            response.Error = "未安装逐词对齐模型";
        }

        return response;
    }

    /// <summary>
    /// 重新读取磁盘上的模型资产并丢弃已加载的 ONNX 会话与发音表（下次对齐时重新加载）。
    /// 设置 → 模型里的「校验」按钮调用；返回最新状态。
    /// </summary>
    public LyricAlignStatusResponse Reload()
    {
        if (Volatile.Read(ref _disposed) != 0 || !_gate.Wait(TimeSpan.FromSeconds(30)))
        {
            return Status();
        }

        try
        {
            lock (_runtimeLock)
            {
                try
                {
                    _session?.Dispose();
                }
                catch
                {
                    // 旧会话释放失败不影响重新加载。
                }

                _session = null;
                _pronouncer = null;
                _assets = LyricAlignAssets.Resolve();
            }
        }
        finally
        {
            _gate.Release();
        }

        var status = Status();
        var sha = status.Sha256 is { Length: >= 12 } value ? value[..12] : "-";
        HostLog.Info(
            $"[lyricAlign] reloaded ready={status.Ready} dir={status.Directory ?? "-"} version={status.Model} sha={sha}");
        return status;
    }

    private static long SafeFileLength(string path)
    {
        try
        {
            return File.Exists(path) ? new FileInfo(path).Length : 0;
        }
        catch
        {
            return 0;
        }
    }

    public async Task<LyricAlignOutcome> AlignAsync(LyricAlignRequest request, CancellationToken cancellationToken)
    {
        if (Volatile.Read(ref _disposed) != 0)
        {
            return LyricAlignOutcome.Failure("internal-error", "宿主正在关闭");
        }

        var source = (request.Source ?? string.Empty).Trim().ToLowerInvariant();
        if (source.Length == 0)
        {
            return LyricAlignOutcome.Failure("bad-request", "缺少 source 参数");
        }

        string? rel = null;
        string? trackId = null;
        string trackKey;
        if (source == "local")
        {
            rel = (request.Rel ?? string.Empty).Trim();
            if (rel.Length is 0 or > 1024)
            {
                return LyricAlignOutcome.Failure("bad-request", "rel 参数非法");
            }

            trackKey = "local:" + rel;
        }
        else
        {
            trackId = (request.Id ?? string.Empty).Trim();
            if (trackId.Length is 0 or > 300)
            {
                return LyricAlignOutcome.Failure("bad-request", "id 参数非法");
            }

            trackKey = source + ":" + trackId;
        }

        var lines = request.Lines ?? new List<LyricAlignLineRequest>();
        if (lines.Count == 0)
        {
            return LyricAlignOutcome.Failure("bad-request", "缺少歌词行");
        }

        if (lines.Count > MaxLines)
        {
            return LyricAlignOutcome.Failure("bad-request", "歌词行数过多");
        }

        var totalChars = 0;
        foreach (var line in lines)
        {
            var text = line.Text ?? string.Empty;
            if (text.Length > MaxLineChars)
            {
                return LyricAlignOutcome.Failure("bad-request", "单行歌词过长");
            }

            totalChars += text.Length;
        }

        if (totalChars > MaxTotalChars)
        {
            return LyricAlignOutcome.Failure("bad-request", "歌词文本过长");
        }

        var assets = _assets;
        if (assets is null)
        {
            return LyricAlignOutcome.Failure("model-missing", "未安装逐词对齐模型");
        }

        var key = ComputeCacheKey(assets, source, trackId, rel, lines, request.IgnoreTrust);
        if (!request.Force)
        {
            var cached = TryReadCache(key);
            if (cached is not null)
            {
                cached.TrackKey = trackKey;
                cached.Stats.Cached = true;
                return LyricAlignOutcome.Success(cached);
            }
        }

        var lazy = _inflight.GetOrAdd(
            key,
            _ => new Lazy<Task<LyricAlignOutcome>>(
                () => ComputeAsync(key, trackKey, source, trackId, rel, request.Quality, lines, assets, request.Force, request.IgnoreTrust, cancellationToken),
                LazyThreadSafetyMode.ExecutionAndPublication));
        try
        {
            return await lazy.Value.ConfigureAwait(false);
        }
        finally
        {
            _inflight.TryRemove(key, out _);
        }
    }

    private async Task<LyricAlignOutcome> ComputeAsync(
        string cacheKey,
        string trackKey,
        string source,
        string? trackId,
        string? rel,
        string? quality,
        List<LyricAlignLineRequest> lines,
        LyricAlignAssets assets,
        bool force,
        bool ignoreTrust,
        CancellationToken cancellationToken)
    {
        await _gate.WaitAsync(cancellationToken).ConfigureAwait(false);
        var stopwatch = Stopwatch.StartNew();
        try
        {
            if (!force)
            {
                var cached = TryReadCache(cacheKey);
                if (cached is not null)
                {
                    cached.TrackKey = trackKey;
                    cached.Stats.Cached = true;
                    return LyricAlignOutcome.Success(cached);
                }
            }

            using var timeout = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
            timeout.CancelAfter(TimeSpan.FromSeconds(ComputeTimeoutSeconds));
            var token = timeout.Token;

            var tempDir = Path.Combine(TempRoot, Guid.NewGuid().ToString("N"));
            // 对齐只需要能听清音素的低码率音频；在线歌曲未指定音质时用最低的 standard 档，
            // 避免为了对齐把整首无损再下一遍。
            var effectiveQuality = source == "local"
                ? quality
                : (string.IsNullOrWhiteSpace(quality) ? "standard" : quality);
            var prepared = await _analysis
                .PrepareAudioAsync(source, trackId, rel, effectiveQuality, tempDir, token, "lyric-align")
                .ConfigureAwait(false);
            if (!prepared.Ok || prepared.Audio is null)
            {
                return LyricAlignOutcome.Failure(
                    string.IsNullOrEmpty(prepared.Code) ? "not-found" : prepared.Code,
                    string.IsNullOrEmpty(prepared.Message) ? "音频准备失败" : prepared.Message);
            }

            try
            {
                var audio = prepared.Audio;
                var decoded = await Task.Run(
                    () =>
                    {
                        var ok = LyricAlignAudio.TryDecode16k(
                            audio.AudioPath,
                            LyricAlignAssets.MaxAudioSeconds,
                            out var samples,
                            out var code,
                            out var error);
                        return (ok, samples, code, error);
                    },
                    token).ConfigureAwait(false);
                if (!decoded.ok)
                {
                    return LyricAlignOutcome.Failure(
                        string.IsNullOrEmpty(decoded.code) ? "decode-failed" : decoded.code,
                        string.IsNullOrEmpty(decoded.error) ? "音频解码失败" : decoded.error);
                }

                var aligned = await Task.Run(
                    () => RunPipeline(decoded.samples, lines, assets, ignoreTrust, token),
                    token).ConfigureAwait(false);
                if (!aligned.Ok || aligned.Result is null)
                {
                    return LyricAlignOutcome.Failure(
                        string.IsNullOrEmpty(aligned.Code) ? "internal-error" : aligned.Code,
                        aligned.Message);
                }

                stopwatch.Stop();
                var result = aligned.Result;
                var response = new LyricAlignResponse
                {
                    Ok = true,
                    TrackKey = trackKey,
                    Model = assets.Version,
                    OffsetMs = result.OffsetMs,
                    Lines = result.Lines,
                    Stats = new LyricAlignStatsResponse
                    {
                        TrustedLines = result.TrustedLines,
                        TotalLines = result.TotalLines,
                        SungLines = result.SungLines,
                        ElapsedMs = stopwatch.ElapsedMilliseconds,
                        Cached = false,
                    },
                };

                WriteCache(cacheKey, response);
                HostLog.Info(
                    $"[lyricAlign] done key={trackKey} trusted={result.TrustedLines}/{result.TotalLines} " +
                    $"sung={result.SungLines} offsetMs={result.OffsetMs?.ToString() ?? "null"} " +
                    $"elapsedMs={stopwatch.ElapsedMilliseconds}" + (ignoreTrust ? " ignoreTrust=true" : ""));
                return LyricAlignOutcome.Success(response);
            }
            finally
            {
                if (prepared.Audio.IsTemporary)
                {
                    TryDeleteFile(prepared.Audio.AudioPath);
                }

                TryDeleteDirectory(tempDir);
            }
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
        {
            throw;
        }
        catch (OperationCanceledException)
        {
            HostLog.Warn($"[lyricAlign] timeout key={trackKey}");
            return LyricAlignOutcome.Failure("timeout", "逐词对齐超时");
        }
        catch (Exception exception)
        {
            HostLog.Error($"[lyricAlign] failed key={trackKey}", exception);
            return LyricAlignOutcome.Failure("internal-error", "逐词对齐失败：" + exception.Message);
        }
        finally
        {
            _gate.Release();
        }
    }

    private sealed class PipelineResult
    {
        public bool Ok { get; init; }
        public LyricAlignResult? Result { get; init; }
        public string Code { get; init; } = string.Empty;
        public string Message { get; init; } = string.Empty;
    }

    private PipelineResult RunPipeline(
        float[] samples,
        List<LyricAlignLineRequest> lines,
        LyricAlignAssets assets,
        bool ignoreTrust,
        CancellationToken token)
    {
        try
        {
            EnsureRuntime(assets);

            var mel = LyricAlignFeatures.LogMel(samples);
            var melFrames = LyricAlignFeatures.MelFrameCount(samples.Length);
            var scoreFrames = LyricAlignFeatures.ScoreFrameCount(melFrames);
            if (scoreFrames < 2)
            {
                return new PipelineResult { Ok = false, Code = "decode-failed", Message = "音频内容过短" };
            }

            const int vocab = LyricAlignAssets.VocabSize;
            var logp = new float[scoreFrames * vocab];
            Array.Fill(logp, -4.844f); // log(1/127) placeholder for uncovered frames
            var window = new float[LyricAlignFeatures.NMels * LyricAlignFeatures.WindowMelFrames];
            var session = _session ?? throw new InvalidOperationException("lyric align session missing");

            for (var coreStart = 0; coreStart < melFrames; coreStart += LyricAlignFeatures.CoreMelFrames)
            {
                token.ThrowIfCancellationRequested();
                LyricAlignFeatures.BuildWindow(mel, melFrames, coreStart, window);
                var tensor = new DenseTensor<float>(window, new[] { 1, 1, LyricAlignFeatures.NMels, LyricAlignFeatures.WindowMelFrames });
                var inputs = new List<NamedOnnxValue> { NamedOnnxValue.CreateFromTensor("mel", tensor) };
                using var outputs = session.Run(inputs);
                var dense = outputs[0].AsTensor<float>().ToDenseTensor();
                var buffer = dense.Buffer.Span;
                var coreFrameBase = coreStart / 2;
                var coreStartFrame = LyricAlignFeatures.ContextMelFrames / 2;
                var coreEndFrame = LyricAlignFeatures.WindowMelFrames / 2 - LyricAlignFeatures.ContextMelFrames / 2;
                for (var i = coreStartFrame; i < coreEndFrame; i++)
                {
                    var globalFrame = coreFrameBase + (i - coreStartFrame);
                    if (globalFrame >= scoreFrames)
                    {
                        break;
                    }

                    var src = i * vocab;
                    var max = float.NegativeInfinity;
                    for (var v = 0; v < vocab; v++)
                    {
                        var value = buffer[src + v];
                        if (value > max)
                        {
                            max = value;
                        }
                    }

                    double sum = 0;
                    for (var v = 0; v < vocab; v++)
                    {
                        sum += Math.Exp(buffer[src + v] - max);
                    }

                    var logSum = max + (float)Math.Log(sum);
                    var dst = globalFrame * vocab;
                    for (var v = 0; v < vocab; v++)
                    {
                        logp[dst + v] = buffer[src + v] - logSum;
                    }
                }
            }

            var pronouncer = _pronouncer ?? throw new InvalidOperationException("pronouncer missing");
            var result = LyricAlignEngine.Align(logp, scoreFrames, lines, pronouncer, ignoreTrust);
            return new PipelineResult { Ok = true, Result = result };
        }
        catch (OperationCanceledException)
        {
            throw;
        }
        catch (Exception exception)
        {
            HostLog.Error("[lyricAlign] pipeline failed", exception);
            return new PipelineResult { Ok = false, Code = "internal-error", Message = "逐词对齐失败：" + exception.Message };
        }
    }

    private void EnsureRuntime(LyricAlignAssets assets)
    {
        lock (_runtimeLock)
        {
            if (_session is not null && _pronouncer is not null)
            {
                return;
            }

            if (_pronouncer is null)
            {
                _pronouncer = LyricAlignPronouncer.Load(assets.PronunciationPath);
                HostLog.Info(
                    $"[lyricAlign] pron loaded zh_chars={_pronouncer.ChineseChars} zh_words={_pronouncer.ChineseWords} " +
                    $"en_words={_pronouncer.EnglishWords} ja_words={_pronouncer.JapaneseWords}");
            }

            if (_session is null)
            {
                var options = new SessionOptions
                {
                    GraphOptimizationLevel = GraphOptimizationLevel.ORT_ENABLE_ALL,
                    IntraOpNumThreads = Math.Clamp(Environment.ProcessorCount / 2, 2, 8),
                    InterOpNumThreads = 1,
                    ExecutionMode = ExecutionMode.ORT_SEQUENTIAL,
                };
                _session = new InferenceSession(assets.ModelPath, options);
                HostLog.Info(
                    $"[lyricAlign] onnx session ready inputs={string.Join(",", _session.InputMetadata.Keys)} " +
                    $"outputs={string.Join(",", _session.OutputMetadata.Keys)}");
            }
        }
    }

    // ── cache ────────────────────────────────────────────────────────────

    private static string ComputeCacheKey(
        LyricAlignAssets assets,
        string source,
        string? trackId,
        string? rel,
        List<LyricAlignLineRequest> lines,
        bool ignoreTrust)
    {
        var builder = new StringBuilder(4096);
        builder.Append(source).Append('\0')
            .Append(trackId ?? string.Empty).Append('\0')
            .Append(rel ?? string.Empty).Append('\0')
            .Append(assets.CacheKey).Append('\0')
            .Append(LyricAlignAssets.AlignerVersion).Append('\0');
        if (ignoreTrust)
        {
            // 强制逐词的结果（忽略可信阈值）单独缓存，不能和正常对齐结果互相命中。
            builder.Append("ignore-trust").Append('\0');
        }
        foreach (var line in lines)
        {
            builder.Append(line.TimeMs?.ToString() ?? "-").Append('\0')
                .Append(line.Text ?? string.Empty).Append('\0');
        }

        var hash = SHA256.HashData(Encoding.UTF8.GetBytes(builder.ToString()));
        return Convert.ToHexString(hash, 0, 20).ToLowerInvariant();
    }

    private string CachePathOf(string key) => Path.Combine(CacheDirectory, key + ".json");

    private LyricAlignResponse? TryReadCache(string key)
    {
        try
        {
            var path = CachePathOf(key);
            if (!File.Exists(path))
            {
                return null;
            }

            var json = File.ReadAllBytes(path);
            var response = JsonSerializer.Deserialize(json, LyricAlignJsonContext.Default.LyricAlignResponse);
            if (response is null || !response.Ok)
            {
                return null;
            }

            return response;
        }
        catch (Exception exception)
        {
            HostLog.Warn($"[lyricAlign] cache read failed key={key}: {exception.Message}");
            return null;
        }
    }

    private void WriteCache(string key, LyricAlignResponse response)
    {
        try
        {
            Directory.CreateDirectory(CacheDirectory);
            var json = JsonSerializer.SerializeToUtf8Bytes(response, LyricAlignJsonContext.Default.LyricAlignResponse);
            var path = CachePathOf(key);
            var tmp = path + ".tmp";
            File.WriteAllBytes(tmp, json);
            File.Move(tmp, path, overwrite: true);
            TrimCache();
        }
        catch (Exception exception)
        {
            HostLog.Warn($"[lyricAlign] cache write failed key={key}: {exception.Message}");
        }
    }

    private void TrimCache()
    {
        try
        {
            var dir = new DirectoryInfo(CacheDirectory);
            if (!dir.Exists)
            {
                return;
            }

            var files = dir.GetFiles("*.json");
            if (files.Length <= CacheLimitFiles)
            {
                return;
            }

            var removeCount = files.Length - (int)(CacheLimitFiles * 0.9);
            Array.Sort(files, (a, b) => a.LastWriteTimeUtc.CompareTo(b.LastWriteTimeUtc));
            for (var i = 0; i < removeCount && i < files.Length; i++)
            {
                try
                {
                    files[i].Delete();
                }
                catch
                {
                    // 并发清理失败不影响结果。
                }
            }
        }
        catch (Exception exception)
        {
            HostLog.Warn($"[lyricAlign] cache trim failed: {exception.Message}");
        }
    }

    private static void TryDeleteFile(string path)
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
            // 忽略清理失败。
        }
    }

    private static void TryDeleteDirectory(string path)
    {
        try
        {
            if (Directory.Exists(path))
            {
                Directory.Delete(path, recursive: true);
            }
        }
        catch
        {
            // 忽略清理失败。
        }
    }

    public void Dispose()
    {
        if (Interlocked.Exchange(ref _disposed, 1) != 0)
        {
            return;
        }

        lock (_runtimeLock)
        {
            try
            {
                _session?.Dispose();
            }
            catch
            {
                // 释放失败不影响退出。
            }

            _session = null;
            _pronouncer = null;
        }

        _gate.Dispose();
    }
}
