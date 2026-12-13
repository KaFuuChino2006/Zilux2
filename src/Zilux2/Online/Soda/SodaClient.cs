using System.IO;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Text;
using System.Text.Json.Nodes;

namespace Zilux2.Online.Soda;

/// <summary>
/// 汽水音乐（api.qishui.com）的裸协议层：拼公共参数 → 交给侧车签名 → 发请求 → 返回 JSON。
///
/// 公共参数与路径规则来自 <c>_qishui/docs/api-catalog.md</c>，播放链路来自
/// <c>_qishui/docs/probe-findings.md</c>（匿名可搜、可播，不需要登录）。
/// </summary>
internal static class SodaClient
{
    internal const string BaseUrl = "https://api.qishui.com";

    /// <summary>签名绑定 UA，保持与客户端一致；换成 Chrome UA 会被判成空结果。</summary>
    internal const string UserAgent = "LunaPC/3.9.0(unknown)";

    internal static readonly string DeviceId =
        Environment.GetEnvironmentVariable("ZILUX2_SODA_DEVICE_ID") is { Length: > 0 } configured
            ? configured
            : "7000000000000000001";

    private const string InstallId = "7000000000000000002";

    /// <summary>错误码：登录态失效（本项目暂不登录，仅用于日志区分）。</summary>
    internal const int StatusNeedLogin = 1000016;

    /// <summary>错误码：版权/权限不可播。</summary>
    internal const int StatusUnplayable = 1000005;

    internal static readonly TimeSpan DefaultTimeout = TimeSpan.FromSeconds(12);

    /// <summary>按 api-catalog 的顺序拼出带公共参数的 URL（签名绑定这个字符串，拼一次就复用）。</summary>
    internal static string BuildUrl(string path, IEnumerable<KeyValuePair<string, string>>? extra = null)
    {
        var builder = new StringBuilder(BaseUrl).Append(path);
        var first = !path.Contains('?', StringComparison.Ordinal);
        void Append(string key, string value)
        {
            builder.Append(first ? '?' : '&').Append(Uri.EscapeDataString(key)).Append('=').Append(Uri.EscapeDataString(value));
            first = false;
        }

        foreach (var (key, value) in CommonParameters())
        {
            Append(key, value);
        }

        if (extra is not null)
        {
            foreach (var (key, value) in extra)
            {
                Append(key, value);
            }
        }

        return builder.ToString();
    }

    internal static async Task<JsonNode?> GetJsonAsync(
        string path,
        IEnumerable<KeyValuePair<string, string>>? extra,
        TimeSpan timeout,
        CancellationToken cancellationToken)
    {
        var url = BuildUrl(path, extra);
        return await SendAsync(HttpMethod.Get, url, null, timeout, cancellationToken).ConfigureAwait(false);
    }

    internal static async Task<JsonNode?> PostJsonAsync(
        string path,
        IEnumerable<KeyValuePair<string, string>>? extra,
        string jsonBody,
        TimeSpan timeout,
        CancellationToken cancellationToken)
    {
        var url = BuildUrl(path, extra);
        return await SendAsync(HttpMethod.Post, url, jsonBody, timeout, cancellationToken).ConfigureAwait(false);
    }

    private static async Task<JsonNode?> SendAsync(
        HttpMethod method,
        string url,
        string? jsonBody,
        TimeSpan timeout,
        CancellationToken cancellationToken)
    {
        var headers = new List<KeyValuePair<string, string>>
        {
            new("user-agent", UserAgent),
            new("accept", "application/json"),
        };
        // 登录后才有的两个头：passport 的 csrf 令牌（服务端用它校验会话），
        // 以及标记「本机用户」的 luna 头。缺了它们 /luna/pc/me* 一律回 1000016。
        if (SodaSession.Get("passport_csrf_token") is { Length: > 0 } csrf)
        {
            headers.Add(new KeyValuePair<string, string>("x-tt-passport-csrf-token", csrf));
        }

        if (SodaSession.IsLoggedIn)
        {
            headers.Add(new KeyValuePair<string, string>("x-luna-is-local-user", "1"));
        }

        if (jsonBody is not null)
        {
            headers.Add(new KeyValuePair<string, string>("content-type", "application/json"));
        }

        var signature = await SodaSigner.SignAsync(url, headers, cancellationToken).ConfigureAwait(false);
        if (signature is not null)
        {
            foreach (var (key, value) in signature)
            {
                headers.Add(new KeyValuePair<string, string>(key, value));
            }
        }

        using var request = new HttpRequestMessage(method, url);
        var cookie = SodaSession.CookieHeader;
        if (cookie.Length > 0)
        {
            // cookie 不参与 bdms 加签（签名头在上一步就算好了），只随请求带出去。
            request.Headers.TryAddWithoutValidation("cookie", cookie);
        }

        foreach (var (key, value) in headers)
        {
            if (string.Equals(key, "content-type", StringComparison.OrdinalIgnoreCase))
            {
                continue;
            }

            request.Headers.TryAddWithoutValidation(key, value);
        }

        if (jsonBody is not null)
        {
            var content = new StringContent(jsonBody, Encoding.UTF8);
            content.Headers.ContentType = new MediaTypeHeaderValue("application/json");
            request.Content = content;
        }

        using var linked = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        linked.CancelAfter(timeout);
        try
        {
            using var response = await OnlineHttp.Client
                .SendAsync(request, HttpCompletionOption.ResponseContentRead, linked.Token)
                .ConfigureAwait(false);
            var text = await response.Content.ReadAsStringAsync(linked.Token).ConfigureAwait(false);
            if (response.Headers.TryGetValues("Set-Cookie", out var setCookies))
            {
                // 业务响应偶尔会刷新 ttwid / sessionid，顺手同步进会话。
                SodaSession.ApplySetCookieHeaders(setCookies);
            }

            if (!response.IsSuccessStatusCode)
            {
                HostLog.Warn($"soda: {(int)response.StatusCode} {method} {url.Split('?')[0]}");
            }

            return string.IsNullOrWhiteSpace(text) ? null : JsonNode.Parse(text);
        }
        catch (OperationCanceledException) when (!cancellationToken.IsCancellationRequested)
        {
            throw new OnlineUpstreamException("汽水音乐请求超时", 0);
        }
    }

    private static IEnumerable<KeyValuePair<string, string>> CommonParameters()
    {
        yield return new KeyValuePair<string, string>("aid", "386088");
        yield return new KeyValuePair<string, string>("app_name", "luna_pc");
        yield return new KeyValuePair<string, string>("region", "cn");
        yield return new KeyValuePair<string, string>("geo_region", "cn");
        yield return new KeyValuePair<string, string>("os_region", "cn");
        yield return new KeyValuePair<string, string>("sim_region", string.Empty);
        yield return new KeyValuePair<string, string>("device_id", DeviceId);
        yield return new KeyValuePair<string, string>("cdid", string.Empty);
        yield return new KeyValuePair<string, string>("iid", InstallId);
        yield return new KeyValuePair<string, string>("version_name", "3.9.0");
        yield return new KeyValuePair<string, string>("version_code", "3900");
        yield return new KeyValuePair<string, string>("channel", "official");
        yield return new KeyValuePair<string, string>("build_mode", "release");
        yield return new KeyValuePair<string, string>("network_carrier", string.Empty);
        yield return new KeyValuePair<string, string>("ac", "wifi");
        yield return new KeyValuePair<string, string>("tz_name", "Asia/Shanghai");
        yield return new KeyValuePair<string, string>("resolution", string.Empty);
        yield return new KeyValuePair<string, string>("device_platform", "windows");
        yield return new KeyValuePair<string, string>("device_type", "Windows");
        yield return new KeyValuePair<string, string>("os_version", "10.0.19045");
        yield return new KeyValuePair<string, string>("fp", DeviceId);
    }
}
