using System.IO;
using Zilux2.Online.Soda;

namespace Zilux2.Online.Account;

/// <summary>
/// 汽水音乐登录（第四个平台）：passport 扫码 + 登录态导入。
///
/// 两条路径成功后都写进 <see cref="AccountStore"/>（界面用）并镜像到
/// <see cref="SodaSession"/>（业务请求用），保证状态一致。
/// </summary>
internal sealed class SodaLoginProvider(AccountStore store)
{
    internal const string KeyPrefix = "soda:";

    /// <summary>汽水音乐 cookie 都挂在 api.qishui.com 下。</summary>
    internal const string CookieHost = "api.qishui.com";

    private const int QrExpiresSeconds = 180;

    internal async Task<LoginQrResponse> CreateQrAsync(CancellationToken cancellationToken)
    {
        var qr = await SodaLogin.GetQrAsync(cancellationToken).ConfigureAwait(false);
        if (qr is null)
        {
            throw new AccountException(
                "unsupported",
                SodaLogin.LastError ?? "汽水音乐扫码接口暂时不可用，请改用「导入本机登录态」",
                502);
        }

        return new LoginQrResponse
        {
            Source = AccountSources.Soda,
            Channel = null,
            Mode = "code",
            Key = KeyPrefix + (qr.Frontier ? "frontier:" : "") + qr.Token,
            Content = qr.QrText,
            ExpiresIn = QrExpiresSeconds,
        };
    }

    internal async Task<LoginStatusResponse> PollAsync(string key, CancellationToken cancellationToken)
    {
        var token = key.StartsWith(KeyPrefix, StringComparison.Ordinal) ? key[KeyPrefix.Length..] : key;
        const string marker = "frontier:";
        var frontier = token.StartsWith(marker, StringComparison.Ordinal);
        var poll = await SodaLogin.PollAsync(frontier ? token[marker.Length..] : token, frontier, cancellationToken).ConfigureAwait(false);
        switch (poll.State)
        {
            case SodaQrState.Pending:
                return new LoginStatusResponse { State = "waiting", Message = "等待手机扫码" };
            case SodaQrState.Scanned:
                return new LoginStatusResponse { State = "scanned", Message = "已扫码，请在手机上确认" };
            case SodaQrState.Refused:
                return new LoginStatusResponse { State = "refused", Message = poll.Message ?? "已拒绝登录" };
            case SodaQrState.Expired:
                return new LoginStatusResponse { State = "expired", Message = poll.Message ?? "二维码已过期" };
            case SodaQrState.Error:
                return new LoginStatusResponse { State = "error", Message = poll.Message ?? "扫码失败" };
        }

        if (poll.State != SodaQrState.Confirmed || !SodaSession.IsLoggedIn)
        {
            return new LoginStatusResponse { State = "error", Message = "汽水未返回有效登录会话，请刷新二维码重试" };
        }

        // 确认成功：passport 的 Set-Cookie 已经进 SodaSession，落盘到账号库。
        var account = await PersistAsync(cancellationToken).ConfigureAwait(false);
        return new LoginStatusResponse { State = "authorized", Message = "登录成功", Account = account };
    }

    /// <summary>导入本机汽水客户端登录态（客户端需先退出）。</summary>
    internal async Task<AccountInfo> ImportFromClientAsync(CancellationToken cancellationToken)
    {
        return await ImportFromClientAsync(closeClient: false, cancellationToken).ConfigureAwait(false);
    }

    /// <summary><paramref name="closeClient"/> 为 true 时先关掉汽水客户端，再读它的 cookie 库。</summary>
    internal async Task<AccountInfo> ImportFromClientAsync(bool closeClient, CancellationToken cancellationToken)
    {
        try
        {
            await SodaSession.ImportFromClientAsync(closeClient, cancellationToken).ConfigureAwait(false);
        }
        catch (SodaClientCookieException exception)
        {
            throw new AccountException("import-failed", exception.Message, 400);
        }

        if (!SodaSession.IsLoggedIn)
        {
            throw new AccountException("import-failed", "导入的 cookie 里没有 sessionid，汽水音乐可能没登录", 400);
        }

        return await PersistAsync(cancellationToken).ConfigureAwait(false);
    }

    /// <summary>粘贴 Cookie 头的导入通道（与网易云一致：校验后写库）。</summary>
    internal async Task<AccountInfo> SaveCookiesAsync(
        IReadOnlyList<WebLoginCookie> cookies,
        CancellationToken cancellationToken)
    {
        SodaSession.Apply(cookies.Select(cookie =>
            new KeyValuePair<string, string>(cookie.Name, cookie.Value)));
        if (!SodaSession.IsLoggedIn)
        {
            throw new AccountException("invalid-cookie", "这段 Cookie 里没有 sessionid，不是汽水音乐的登录态", 400);
        }

        return await PersistAsync(cancellationToken).ConfigureAwait(false);
    }

    private static async Task<string?> FetchAvatarAsync(string[] urls, CancellationToken cancellationToken)
    {
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        timeout.CancelAfter(TimeSpan.FromSeconds(6));
        using var images = new LoginHttpSession();
        try
        {
            foreach (var url in urls.Take(6))
            {
                if (!Uri.TryCreate(url, UriKind.Absolute, out var uri) || uri.Scheme != Uri.UriSchemeHttps) continue;
                var image = await AvatarEncoding.ToDataUrlAsync(images, url, timeout.Token).ConfigureAwait(false);
                if (image?.StartsWith("data:image/", StringComparison.OrdinalIgnoreCase) == true) return image;
            }
        }
        catch (OperationCanceledException) when (!cancellationToken.IsCancellationRequested) { }
        return null;
    }

    internal async Task<AccountInfo?> RefreshAsync(CancellationToken cancellationToken)
    {
        if (!SodaSession.IsLoggedIn)
        {
            return null;
        }

        var profile = await SodaLogin.ProfileAsync(cancellationToken).ConfigureAwait(false);
        if (profile is null)
        {
            return null;
        }

        var previous = store.GetAccountInfo(AccountSources.Soda);
        var info = new AccountInfo
        {
            Source = AccountSources.Soda,
            LoggedIn = true,
            Nickname = profile.Value.Nickname,
            AvatarDataUrl = await FetchAvatarAsync(profile.Value.Avatars, cancellationToken).ConfigureAwait(false)
                ?? (profile.Value.UserId.Length > 0 && previous?.UserId == profile.Value.UserId ? previous.AvatarDataUrl : null),
            UserId = profile.Value.UserId,
        };
        return info;
    }

    internal void Logout()
    {
        SodaSession.Clear();
        store.Remove(AccountSources.Soda);
    }

    /// <summary>启动时把账号库里保存的 cookie 灌回业务会话。</summary>
    internal static void MirrorFromStore(AccountStore store)
    {
        var stored = store.GetCookies(AccountSources.Soda);
        if (stored is not null && stored.Count > 0 && !SodaSession.IsLoggedIn)
        {
            SodaSession.Apply(stored.Select(cookie =>
                new KeyValuePair<string, string>(cookie.Name, cookie.Value)));
        }

        // 库里没有账号、会话里也没有登录态时，启动时静默试一次本机客户端导入：
        // 客户端在跑（cookie 库被独占）或没装时这里会抛异常，静默忽略即可。
        if (store.GetAccountInfo(AccountSources.Soda) is null && !SodaSession.IsLoggedIn)
        {
            try
            {
                if (SodaSession.ImportFromClientAsync(CancellationToken.None)
                        .GetAwaiter().GetResult() > 0 && SodaSession.IsLoggedIn)
                {
                    var provider = new SodaLoginProvider(store);
                    provider.PersistAsync(CancellationToken.None).GetAwaiter().GetResult();
                }
            }
            catch (Exception exception) when (exception is SodaClientCookieException or IOException
                                                  or UnauthorizedAccessException or OnlineUpstreamException)
            {
                OnlineHttp.Info("soda.boot-import skipped: " + OnlineHttp.Describe(exception));
            }
        }
    }

    private async Task<AccountInfo> PersistAsync(CancellationToken cancellationToken)
    {
        if (!SodaSession.IsLoggedIn)
        {
            throw new AccountException("upstream-failed", "登录成功但没拿到 cookie", 502);
        }

        var profile = await SodaLogin.ProfileAsync(cancellationToken).ConfigureAwait(false);
        var info = new AccountInfo
        {
            Source = AccountSources.Soda,
            LoggedIn = true,
            Nickname = profile?.Nickname ?? "汽水音乐用户",
            AvatarDataUrl = profile is { } user
                ? await FetchAvatarAsync(user.Avatars, cancellationToken).ConfigureAwait(false) : null,
            UserId = profile?.UserId ?? string.Empty,
        };
        store.SaveLogin(
            AccountSources.Soda,
            info,
            SodaSession.Snapshot().Select(pair => new StoredCookie(CookieHost, pair.Key, pair.Value)).ToList());
        return info;
    }

    /// <summary>把粘贴的 Cookie 头拆成 name/value（忽略 Path/Domain 之类的属性片段）。</summary>
    internal static List<WebLoginCookie> ParseCookieHeader(string raw)
    {
        var cookies = new List<WebLoginCookie>();
        foreach (var segment in raw.Split(';'))
        {
            var token = segment.Trim();
            var separator = token.IndexOf('=');
            if (separator <= 0)
            {
                continue;
            }

            var name = token[..separator].Trim();
            var value = token[(separator + 1)..].Trim();
            if (name.Length == 0 || value.Length == 0 || name.StartsWith('$')
                || name.Equals("Path", StringComparison.OrdinalIgnoreCase)
                || name.Equals("Domain", StringComparison.OrdinalIgnoreCase)
                || name.Equals("Expires", StringComparison.OrdinalIgnoreCase)
                || name.Equals("Max-Age", StringComparison.OrdinalIgnoreCase)
                || name.Equals("SameSite", StringComparison.OrdinalIgnoreCase)
                || name.Equals("HttpOnly", StringComparison.OrdinalIgnoreCase)
                || name.Equals("Secure", StringComparison.OrdinalIgnoreCase))
            {
                continue;
            }

            if (cookies.Any(cookie => string.Equals(cookie.Name, name, StringComparison.OrdinalIgnoreCase)))
            {
                continue;
            }

            cookies.Add(new WebLoginCookie(name, value, CookieHost));
        }

        return cookies;
    }
}
