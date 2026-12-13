using System.Net.Http;
using System.Web;
using System.Text.Json.Nodes;

namespace Zilux2.Online.Soda;

/// <summary>扫码二维码：<see cref="QrText"/> 是原始内容，前端自己渲染成二维码图片。</summary>
internal sealed record SodaQrCode(string QrText, string Token, bool Frontier);

internal enum SodaQrState
{
    Pending,
    Scanned,
    Confirmed,
    Refused,
    Expired,
    Error,
}

/// <summary>一次轮询的结果；<see cref="Message"/> 只用于失败提示。</summary>
internal sealed record SodaQrPoll(SodaQrState State, string? Message = null, string? AvatarUrl = null, string? Device = null);

/// <summary>
/// 汽水音乐登录：passport 扫码（`get_qrcode` + `check_qrconnect`）+ 登录态校验。
///
/// 协议来自 <c>_qishui/docs/auth.md</c> §3；passport 路径被客户端排除在 bdms 签名之外，
/// 所以这里不带 bdms 头，只带客户端 UA 和 aid。成功时服务端 Set-Cookie 直接进
/// <see cref="SodaSession"/>，之后业务接口自动带上。
/// </summary>
internal static class SodaLogin
{
    private const string Aid = "386088";
    // 登录 SDK 需要点分版本号和 SDK 来源参数，不能复用业务接口的数字版本号。
    private const string BaseQuery = "?aid=" + Aid +
        "&device_platform=PC&version_code=3.9.0&is_from_ttaccountsdk=1&language=zh&is_from_iesaccountsaas=1&is_new_login=1";
    private const string Next = "https://api.qishui.com";
    private const string PassportUserAgent = "LunaPC/3.9.0(unknown)";

    private static readonly TimeSpan Timeout = TimeSpan.FromSeconds(12);

    /// <summary>最近一次失败原因，给界面直接显示。</summary>
    internal static string? LastError { get; private set; }

    /// <summary>取一张新的登录二维码。</summary>
    internal static async Task<SodaQrCode?> GetQrAsync(CancellationToken cancellationToken)
    {
        LastError = null;
        var deviceQuery = await SodaDevice.QueryAsync(cancellationToken).ConfigureAwait(false);
        if (deviceQuery is null)
        {
            LastError = "汽水音乐设备注册失败，请检查网络后刷新二维码";
            return null;
        }
        var url = SodaClient.BaseUrl + "/passport/web/get_qrcode/" + BaseQuery + deviceQuery
            + "&next=" + Uri.EscapeDataString(Next) + "&need_logo=false&need_short_url=false";

        var root = await SendPassportAsync(HttpMethod.Get, url, null, cancellationToken).ConfigureAwait(false);
        if (root is null)
        {
            return null;
        }

        var data = root["data"] ?? root;
        var errorCode = data["error_code"]?.GetValue<int>() ?? 0;
        if (errorCode != 0)
        {
            LastError = data["description"]?.ToString() is { Length: > 0 } description
                ? description
                : $"扫码接口失败（error_code={errorCode}）";
            HostLog.Warn($"soda: get_qrcode {errorCode} {LastError}");
            return null;
        }


        var token = data["token"]?.ToString();
        if (string.IsNullOrWhiteSpace(token))
        {
            LastError = "扫码接口没有返回二维码";
            return null;
        }

        // 与汽水 PC 端一致，扫码入口和轮询分别使用各自的 token。仅编码固定官方域名。
        var scanToken = Uri.TryCreate(data["qrcode_index_url"]?.ToString(), UriKind.Absolute, out var index)
            ? HttpUtility.ParseQueryString(index.Query)["token"] : null;
        var scanUrl = "https://bff-pc.qishui.com/light/invoke/scan_login?token="
            + Uri.EscapeDataString(string.IsNullOrWhiteSpace(scanToken) ? token : scanToken)
            + "&os=Windows&computer_name=Zilux2";
        return new SodaQrCode(scanUrl, token, data["is_frontier"]?.ToString() is "true" or "True" or "1");
    }

    /// <summary>轮询扫码状态；确认后把 passport 下发的 cookie 存进会话。</summary>
    internal static async Task<SodaQrPoll> PollAsync(string token, bool frontier, CancellationToken cancellationToken)
    {
        var body = new Dictionary<string, string>
        {
            ["token"] = token,
            ["is_frontier"] = frontier ? "true" : "false",
            ["is_new_login"] = "1",
            ["next"] = Next,
            ["need_logo"] = "false",
            ["need_short_url"] = "false",
            ["aid"] = Aid,
        };

        var deviceQuery = await SodaDevice.QueryAsync(cancellationToken).ConfigureAwait(false);
        if (deviceQuery is null) return new SodaQrPoll(SodaQrState.Error, "设备信息不可用，请刷新二维码");
        var url = SodaClient.BaseUrl + "/passport/web/check_qrconnect/" + BaseQuery + deviceQuery;
        var root = await SendPassportAsync(HttpMethod.Post, url, body, cancellationToken).ConfigureAwait(false);
        if (root is null)
        {
            return new SodaQrPoll(SodaQrState.Error, LastError ?? "网络错误");
        }

        var data = root["data"] ?? root;
        var errorCode = data["error_code"]?.GetValue<int>() ?? 0;
        if (errorCode != 0)
        {
            // 1000016 = 登录态失效；2046 = 需要二次验证；其它按失败处理。
            var message = data["description"]?.ToString() is { Length: > 0 } description
                ? description
                : $"扫码状态查询失败（error_code={errorCode}）";
            HostLog.Warn($"soda: qr poll error_code={errorCode}");
            LastError = message;
            return new SodaQrPoll(SodaQrState.Error, message);
        }

        var status = data["status"]?.ToString() ?? string.Empty;
        var avatar = data["scan_user_info"]?["avatar_url"]?.ToString();
        var device = data["scan_device_info"]?["scan_device_display_name"]?.ToString();
        var result = status switch
        {
            "1" or "new" => new SodaQrPoll(SodaQrState.Pending),
            "2" or "scanned" => new SodaQrPoll(SodaQrState.Scanned, null, avatar, device),
            "3" or "confirmed" => new SodaQrPoll(SodaQrState.Confirmed),
            "4" or "expired" => new SodaQrPoll(SodaQrState.Expired, "二维码已过期"),
            "5" or "refused" => new SodaQrPoll(SodaQrState.Refused, "已在手机上拒绝登录"),
            _ => new SodaQrPoll(SodaQrState.Error, "扫码状态异常，请刷新二维码"),
        };
        if (result.State != SodaQrState.Pending)
        {
            OnlineHttp.Info($"soda: qr poll state={result.State} session={SodaSession.IsLoggedIn}");
        }
        return result;
    }

    /// <summary>用当前会话请求 <c>/luna/pc/me</c>；返回 null 表示没登录或失败。</summary>
    internal static async Task<JsonNode?> MeAsync(CancellationToken cancellationToken)
    {
        if (!SodaSession.IsLoggedIn)
        {
            return null;
        }

        try
        {
            var root = await SodaClient.GetJsonAsync("/luna/pc/me", null, Timeout, cancellationToken)
                .ConfigureAwait(false);
            return root;
        }
        catch (OnlineUpstreamException exception)
        {
            HostLog.Warn("soda: /luna/pc/me 失败：" + exception.Message);
            return null;
        }
    }

    /// <summary>导出一份可读的登录态摘要（昵称/uid），拿不到就返回 null。</summary>
    internal static async Task<(string Nickname, string UserId, string[] Avatars)?> ProfileAsync(CancellationToken cancellationToken)
    {
        var root = await MeAsync(cancellationToken).ConfigureAwait(false);
        var info = root?["my_info"] ?? root?["data"]?["my_info"] ?? root?["data"];
        if (info is null)
        {
            return null;
        }

        var nickname = info["nickname"]?.ToString()
                       ?? info["name"]?.ToString()
                       ?? info["user_name"]?.ToString()
                       ?? string.Empty;
        var userId = info["user_id"]?.ToString()
                     ?? info["uid"]?.ToString()
                     ?? info["sec_uid"]?.ToString()
                     ?? string.Empty;
        if (nickname.Length == 0 && userId.Length == 0)
        {
            return null;
        }

        var avatars = new List<string>();
        foreach (var field in new[] { "medium_avatar_url", "larger_avatar_url", "avatar_url" })
        {
            var value = info[field];
            if (value is JsonObject image && image["urls"] is JsonArray urls)
            {
                foreach (var item in urls)
                {
                    if (item is JsonValue url) avatars.Add(url.ToString());
                }
            }
            else if (value is JsonValue direct) avatars.Add(direct.ToString());
        }
        return (nickname, userId, avatars.Distinct().ToArray());
    }

    private static async Task<JsonNode?> SendPassportAsync(
        HttpMethod method,
        string url,
        Dictionary<string, string>? form,
        CancellationToken cancellationToken)
    {
        using var request = new HttpRequestMessage(method, url);
        request.Headers.TryAddWithoutValidation("user-agent", PassportUserAgent);
        request.Headers.TryAddWithoutValidation("accept", "application/json");
        if (SodaSession.Get("passport_csrf_token") is { Length: > 0 } csrf)
        {
            request.Headers.Add("x-tt-passport-csrf-token", csrf);
        }

        var cookie = SodaSession.CookieHeader;
        if (cookie.Length > 0)
        {
            request.Headers.TryAddWithoutValidation("cookie", cookie);
        }

        if (form is not null)
        {
            request.Content = new FormUrlEncodedContent(form);
        }

        using var linked = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        linked.CancelAfter(Timeout);
        try
        {
            using var response = await OnlineHttp.Client
                .SendAsync(request, HttpCompletionOption.ResponseContentRead, linked.Token)
                .ConfigureAwait(false);
            var text = await response.Content.ReadAsStringAsync(linked.Token).ConfigureAwait(false);

            // passport 的登录 cookie 全在 Set-Cookie 里，先收下再解析 body。
            if (response.Headers.TryGetValues("Set-Cookie", out var setCookies))
            {
                SodaSession.ApplySetCookieHeaders(setCookies);
            }

            if (!response.IsSuccessStatusCode)
            {
                HostLog.Warn($"soda: passport {(int)response.StatusCode} {url.Split('?')[0]}");
            }

            return string.IsNullOrWhiteSpace(text) ? null : JsonNode.Parse(text);
        }
        catch (OperationCanceledException) when (!cancellationToken.IsCancellationRequested)
        {
            LastError = "登录接口超时";
            return null;
        }
        catch (HttpRequestException exception)
        {
            LastError = "登录接口连接失败：" + exception.HttpRequestError;
            return null;
        }
    }
}
