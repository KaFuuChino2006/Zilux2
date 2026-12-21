using System.Diagnostics;
using System.Globalization;
using System.Net;
using System.Net.Http;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace Zilux2.Online;

// 设置 → 开发者选项 → API 响应检测。
// 只读：对每个已注册的平台调用一次搜索接口，不读账号 Cookie、不写缓存、不改设置。
internal sealed partial class LocalMusicServer
{
    private const string SourceProbeQuery = "周杰伦";
    private const int SourceProbeLimit = 3;
    private const int SourceProbeMessageLimit = 120;
    private static readonly TimeSpan SourceProbeTimeout = TimeSpan.FromSeconds(20);
    private readonly object _sourceProbeLock = new();
    private Task<SourceProbeResponse>? _sourceProbeInFlight;

    private async Task<int> HandleSourceProbeAsync(HttpListenerContext context)
    {
        try
        {
            var response = await GetSourceProbeAsync().ConfigureAwait(false);
            if (_shutdown.IsCancellationRequested)
            {
                return WriteError(context, 503, "shutting-down", "宿主正在关闭");
            }

            WriteJson(
                context,
                200,
                JsonSerializer.Serialize(response, OnlineJsonContext.Default.SourceProbeResponse));
            return 200;
        }
        catch (Exception exception)
        {
            OnlineHttp.Error("api sources/probe failed", exception);
            return WriteError(context, 500, "probe-failed", "API 响应检测失败");
        }
    }

    // 同一时刻多个页面/窗口点「重新检测」时复用在途任务，避免同时向各平台发两轮搜索。
    private Task<SourceProbeResponse> GetSourceProbeAsync()
    {
        lock (_sourceProbeLock)
        {
            if (_sourceProbeInFlight is { IsCompleted: false } running)
            {
                return running;
            }

            var task = RunSourceProbeAsync();
            _sourceProbeInFlight = task;
            return task;
        }
    }

    private async Task<SourceProbeResponse> RunSourceProbeAsync()
    {
        var startedAt = DateTimeOffset.UtcNow;
        var stopwatch = Stopwatch.StartNew();
        // 所有平台并行探测，各自 20 秒预算，整轮最长约 20 秒。
        var items = await Task.WhenAll(_sources.Select(ProbeSourceAsync)).ConfigureAwait(false);
        stopwatch.Stop();
        return new SourceProbeResponse
        {
            CheckedAt = startedAt.ToString("O", CultureInfo.InvariantCulture),
            Query = SourceProbeQuery,
            TookMs = stopwatch.ElapsedMilliseconds,
            Sources = items.ToList(),
        };
    }

    private async Task<SourceProbeItem> ProbeSourceAsync(string source)
    {
        var descriptor = MusicSourceCatalog.Find(source);
        var label = descriptor?.Label ?? source;
        var shortName = descriptor?.Short ?? string.Empty;
        var accent = descriptor?.Accent ?? string.Empty;
        var api = $"/api/search?source={Uri.EscapeDataString(source)}";
        var stopwatch = Stopwatch.StartNew();
        var provider = GetProvider(source);
        if (provider is null)
        {
            return BuildProbeItem(source, label, shortName, accent, api, "error", false, 0, 0, "平台未注册");
        }

        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(_shutdown.Token);
        timeout.CancelAfter(SourceProbeTimeout);
        try
        {
            var tracks = await provider
                .SearchAsync(SourceProbeQuery, SourceProbeLimit, timeout.Token)
                .WaitAsync(timeout.Token)
                .ConfigureAwait(false);
            stopwatch.Stop();
            var count = tracks?.Count ?? 0;
            return count > 0
                ? BuildProbeItem(source, label, shortName, accent, api, "ok", true, stopwatch.ElapsedMilliseconds, count, "接口响应正常")
                : BuildProbeItem(source, label, shortName, accent, api, "empty", true, stopwatch.ElapsedMilliseconds, 0, "接口已响应，但本次未返回歌曲");
        }
        catch (OperationCanceledException) when (_shutdown.IsCancellationRequested)
        {
            stopwatch.Stop();
            return BuildProbeItem(source, label, shortName, accent, api, "error", false, stopwatch.ElapsedMilliseconds, 0, "服务正在关闭");
        }
        catch (OperationCanceledException)
        {
            stopwatch.Stop();
            OnlineHttp.Warn($"source probe timeout source={source} after={stopwatch.ElapsedMilliseconds}ms");
            return BuildProbeItem(source, label, shortName, accent, api, "timeout", false, stopwatch.ElapsedMilliseconds, 0, "20 秒内未响应");
        }
        catch (TimeoutException exception)
        {
            stopwatch.Stop();
            OnlineHttp.Warn($"source probe timeout source={source}: {OnlineHttp.Describe(exception)}");
            return BuildProbeItem(source, label, shortName, accent, api, "timeout", false, stopwatch.ElapsedMilliseconds, 0, "20 秒内未响应");
        }
        catch (Exception exception)
        {
            stopwatch.Stop();
            OnlineHttp.Warn($"source probe failed source={source}: {OnlineHttp.Describe(exception)}");
            return BuildProbeItem(
                source,
                label,
                shortName,
                accent,
                api,
                "error",
                false,
                stopwatch.ElapsedMilliseconds,
                0,
                DescribeProbeFailure(exception));
        }
    }

    private static SourceProbeItem BuildProbeItem(
        string source,
        string label,
        string shortName,
        string accent,
        string api,
        string status,
        bool ok,
        long latencyMs,
        int tracks,
        string message) => new()
    {
        Source = source,
        Label = label,
        Short = shortName,
        Accent = accent,
        Api = api,
        Ok = ok,
        Status = status,
        LatencyMs = latencyMs,
        Tracks = tracks,
        Message = message,
    };

    // 只把足够定位问题的短信息交给页面：脱掉 URL 查询串和可能的凭据片段，并限制长度。
    private static string DescribeProbeFailure(Exception exception)
    {
        if (exception is AggregateException aggregate)
        {
            var inner = aggregate.Flatten().InnerExceptions.FirstOrDefault();
            if (inner is not null && !ReferenceEquals(inner, exception))
            {
                return DescribeProbeFailure(inner);
            }
        }

        if (exception is HttpRequestException { StatusCode: { } statusCode })
        {
            return $"上游返回 HTTP {(int)statusCode}";
        }

        var raw = exception is OnlineUpstreamException
            ? exception.Message
            : $"{exception.GetType().Name}: {exception.Message}";
        raw = Regex.Replace(raw, @"(https?://[^\s?#]+)[?#][^\s]*", "$1", RegexOptions.IgnoreCase);
        raw = Regex.Replace(
            raw,
            @"(?i)(cookie|token|authorization|password|secret)\s*[:=]\s*\S+",
            "$1=***");
        raw = Regex.Replace(raw, @"[\u0000-\u001f\u007f]+", " ");
        raw = Regex.Replace(raw, @"\s+", " ").Trim();
        if (raw.Length == 0)
        {
            return "未知错误";
        }

        return raw.Length <= SourceProbeMessageLimit
            ? raw
            : raw[..SourceProbeMessageLimit] + "…";
    }
}
