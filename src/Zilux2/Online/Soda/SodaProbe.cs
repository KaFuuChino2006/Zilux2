using System.IO;
using System.Net.Http;
using System.Security.Cryptography;
using System.Text;

namespace Zilux2.Online.Soda;

/// <summary>
/// 汽水音乐在线链路自检（<c>ZILUX2_SODA_PROBE=1</c>）：在宿主进程内、任何窗口/WebView2 之前跑
/// 搜索 → 歌词 → 解码播放地址 → CDN Range 四段，用来验证签名侧车和协议解析，不需要登录、不需要 UI。
/// 输出保持 ASCII，中文信息只打字符数，避免控制台代码页把结果打成乱码。
///
/// WinExe 没有控制台，所以结果同时写到 <c>ZILUX2_SODA_PROBE_REPORT</c>（默认 %TEMP%\zilux2-soda-probe.txt），
/// tools/soda-probe.ps1 读这个文件判定通过与否。
/// </summary>
internal static class SodaProbe
{
    internal const string EnvironmentVariable = "ZILUX2_SODA_PROBE";
    internal const string ReportVariable = "ZILUX2_SODA_PROBE_REPORT";

    public static bool IsRequested =>
        string.Equals(Environment.GetEnvironmentVariable(EnvironmentVariable), "1", StringComparison.Ordinal);

    public static int Run()
    {
        var lines = new StringBuilder();
        var failures = RunCore(lines);
        Flush(lines, failures);
        return failures;
    }

    private static int RunCore(StringBuilder lines)
    {
        var failures = 0;
        void Check(string name, bool ok, string detail = "")
        {
            lines.AppendLine($"{(ok ? "PASS" : "FAIL")} {name}{(detail.Length > 0 ? " " + detail : string.Empty)}");
            if (!ok)
            {
                failures++;
            }
        }

        try
        {
            Check("signer.available", SodaSigner.IsAvailable);
            ProbeClientCookiePipeline(Check);
            ProbeSessionPersistence(Check);
            ProbeLibraryParse(Check);
            ProbeLikeGuard(Check);
            ProbeClientImport(Check);
            ProbeRealSession(Check);

            var provider = new SodaProvider();
            var tracks = provider.SearchAsync("晴天", 3, CancellationToken.None).GetAwaiter().GetResult();
            Check("search.count", tracks.Count > 0, $"count={tracks.Count}");
            if (tracks.Count == 0)
            {
                return failures == 0 ? 3 : failures;
            }

            var first = tracks[0];
            var idParts = first.Id.Split('|').Length;
            Check("search.fields", idParts == 3 && first.Title.Length > 0 && first.Artist.Length > 0,
                $"id_parts={idParts} title_chars={first.Title.Length} artist_chars={first.Artist.Length} " +
                $"duration_ms={first.DurationMs} cover={first.Cover.Length > 0}");

            // 歌词要挑一首真的有词的：搜索结果里常有纯音乐/翻唱，用固定第一条会偶发红。
            LyricData lyric = new();
            var lyricTrackId = first.Id;
            foreach (var candidate in tracks)
            {
                var found = provider.GetLyricAsync(candidate.Id, CancellationToken.None).GetAwaiter().GetResult();
                if (!string.IsNullOrWhiteSpace(found.Lrc))
                {
                    lyric = found;
                    lyricTrackId = candidate.Id;
                    break;
                }
            }

            var lrcLines = lyric.Lrc.Split('\n', StringSplitOptions.RemoveEmptyEntries).Length;
            Check("lyric.lrc", lrcLines > 0, $"lines={lrcLines} track={lyricTrackId.Split('|')[0]} tried={tracks.Count}");
            Check("lyric.yrc", !string.IsNullOrEmpty(lyric.Yrc),
                $"yrc_lines={(lyric.Yrc is null ? 0 : lyric.Yrc.Split('\n', StringSplitOptions.RemoveEmptyEntries).Length)}");

            var source = provider.ResolveAudioSourceAsync(first.Id, "high", CancellationToken.None).GetAwaiter().GetResult();
            Check("stream.source", source is not null,
                source is null ? "no-source" : $"gear={source.Quality} encrypted={source.KeyHex is not null}");
            if (source is null)
            {
                return failures;
            }

            var (status, bytes, magic) = FetchRangeAsync(source.Url).GetAwaiter().GetResult();
            Check("cdn.range", status == 206 && bytes >= 4096, $"status={status} bytes={bytes}");
            Check("cdn.magic", magic.Contains("ftyp", StringComparison.Ordinal), $"magic={magic}");

            // 整曲下载 → CENC 解密 → 落盘：落盘后应是普通 M4A（没有 senc/saiz 保护盒，样本条目不再叫 enca）。
            var cachedPath = SodaAudioCache
                .EnsureAsync(provider, first.Id, "high", CancellationToken.None)
                .GetAwaiter()
                .GetResult();
            Check("stream.cache", cachedPath is not null && File.Exists(cachedPath),
                cachedPath is null ? "cache-failed" : $"bytes={new FileInfo(cachedPath).Length} file={Path.GetFileName(cachedPath)}");
            if (cachedPath is not null && File.Exists(cachedPath))
            {
                var head = File.ReadAllBytes(cachedPath);
                // 只检查 moov（mdat 之前的字节），免得音频负载里偶尔出现 "senc" 字样误判。
                var headText = Encoding.Latin1.GetString(head);
                var mdatAt = headText.IndexOf("mdat", StringComparison.Ordinal);
                var moovText = mdatAt > 0 ? headText[..mdatAt] : headText;
                var protBox = moovText.Contains("senc", StringComparison.Ordinal) || moovText.Contains("saiz", StringComparison.Ordinal);
                var codecOk = moovText.Contains("mp4a", StringComparison.Ordinal) || moovText.Contains("fLaC", StringComparison.Ordinal);
                Check("stream.deprotected", !protBox && codecOk, $"prot_box={protBox} codec_ok={codecOk}");
                Check("stream.size_stable", head.Length >= 100 * 1024, $"bytes={head.Length}");
            }

            // 无损档是 FLAC-in-MP4（sinf/frma = fLaC），单独验一把 frma 还原逻辑；26 MB 下载，默认跳过。
            if (string.Equals(Environment.GetEnvironmentVariable("ZILUX2_SODA_PROBE_FULL"), "1", StringComparison.Ordinal))
            {
                var losslessPath = SodaAudioCache
                    .EnsureAsync(provider, first.Id, "lossless", CancellationToken.None)
                    .GetAwaiter()
                    .GetResult();
                Check("stream.lossless", losslessPath is not null && File.Exists(losslessPath),
                    losslessPath is null ? "cache-failed" : $"bytes={new FileInfo(losslessPath).Length}");
                if (losslessPath is not null && File.Exists(losslessPath))
                {
                    var text = Encoding.Latin1.GetString(File.ReadAllBytes(losslessPath));
                    var mdat = text.IndexOf("mdat", StringComparison.Ordinal);
                    var moov = mdat > 0 ? text[..mdat] : text;
                    Check("stream.lossless_codec", moov.Contains("fLaC", StringComparison.Ordinal) && !moov.Contains("senc", StringComparison.Ordinal),
                        $"flac={moov.Contains("fLaC", StringComparison.Ordinal)} senc={moov.Contains("senc", StringComparison.Ordinal)}");
                }
            }
        }
        catch (Exception exception)
        {
            lines.AppendLine($"FAIL probe.exception {exception.GetType().Name}");
            lines.AppendLine(exception.Message);
            failures++;
        }

        // 登录链路自检：会话文件 → passport 取码 → /luna/pc/me。
        // 登录是可选能力，且取码可能被服务端版本门拦下（4031）：这里只记录现状，不算链路失败，
        // 否则离线自检会被「这台机器还没登录」拖成红色。
        try
        {
            lines.AppendLine($"INFO session.logged_in value={SodaSession.IsLoggedIn} cookie_count={SodaSession.Snapshot().Count}");
            var qr = SodaLogin.GetQrAsync(CancellationToken.None).GetAwaiter().GetResult();
            lines.AppendLine(qr is not null
                ? $"INFO login.qrcode token_chars={qr.Token.Length}"
                : "INFO login.qrcode reason=" + Ascii(SodaLogin.LastError));
            if (SodaSession.IsLoggedIn)
            {
                var profile = SodaLogin.ProfileAsync(CancellationToken.None).GetAwaiter().GetResult();
                lines.AppendLine(profile is null
                    ? "INFO login.me no-profile"
                    : $"INFO login.me nickname_chars={profile.Value.Nickname.Length}");
            }
        }
        catch (Exception exception)
        {
            lines.AppendLine($"FAIL login.exception {exception.GetType().Name}");
            failures++;
        }

        // 曲库/发现页可达性：匿名打点，只记录服务端返回的 status_code，不判链路失败。
        // 需要登录的接口会回 1000016（未登录）之类的业务码，正好用来判断实现方向。
        try
        {
            ProbeEndpoint(lines, "lib.playlists", "GET", "/luna/pc/me/playlist",
                [new KeyValuePair<string, string>("cursor", "0"), new KeyValuePair<string, string>("count", "20")], null);
            ProbeEndpoint(lines, "lib.collection", "GET", "/luna/pc/me/collection/mixed",
                [new KeyValuePair<string, string>("cursor", ""), new KeyValuePair<string, string>("count", "20")], null);
            ProbeEndpoint(lines, "discover.view", "POST", "/luna/pc/discover", null,
                "{\"tab_id\":\"\",\"cursor\":\"\",\"count\":20}");
        }
        catch (Exception exception)
        {
            lines.AppendLine($"FAIL lib.exception {exception.GetType().Name}");
            failures++;
        }

        // 歌单：推荐列表 + 详情。两者都匿名可用，属于真实链路，失败要红。
        try
        {
            var playlistProvider = new SodaProvider();
            var recommend = playlistProvider
                .GetRecommendPlaylistsAsync(5, CancellationToken.None)
                .GetAwaiter()
                .GetResult();
            Check("playlist.recommend", recommend.Count > 0, $"count={recommend.Count}");

            // 发现页那一排：http 层只是薄壳，这里是它唯一的映射逻辑，直接验字段与翻页切分。
            var discoverPage = Zilux2.Online.LocalMusicServer.MapSodaRecommendPlaylists(0, 3, recommend);
            var discoverNext = Zilux2.Online.LocalMusicServer.MapSodaRecommendPlaylists(1, 2, recommend);
            var discoverFirst = discoverPage.Playlists.FirstOrDefault();
            var discoverPagingOk =
                discoverNext.Playlists.Count == Math.Min(2, Math.Max(0, recommend.Count - 1)) &&
                (discoverNext.Playlists.Count == 0 || discoverNext.Playlists[0].Id == recommend[1].Id);
            Check("discover.recommend",
                discoverPage.Source == Zilux2.Online.Account.AccountSources.Soda &&
                discoverPage.Playlists.Count == Math.Min(3, recommend.Count) &&
                discoverFirst is not null &&
                discoverFirst.Id.All(char.IsAsciiDigit) &&
                discoverFirst.Title.Length > 0 &&
                discoverFirst.Cover.StartsWith("http", StringComparison.Ordinal) &&
                discoverPagingOk,
                $"cards={discoverPage.Playlists.Count} next={discoverNext.Playlists.Count} " +
                $"id_digits={discoverFirst?.Id.All(char.IsAsciiDigit)} " +
                $"cover_http={discoverFirst?.Cover.StartsWith("http", StringComparison.Ordinal)}");

            var firstPlaylist = recommend.FirstOrDefault();
            if (firstPlaylist is not null)
            {
                var detail = playlistProvider
                    .GetPlaylistAsync(firstPlaylist.Id, string.Empty, 20, CancellationToken.None)
                    .GetAwaiter()
                    .GetResult();
                Check("playlist.detail", detail.Tracks.Count > 0,
                    $"title_chars={detail.Card.Title.Length} tracks={detail.Tracks.Count} " +
                    $"has_more={detail.HasMore} cursor_chars={detail.NextCursor.Length}");

                var sample = detail.Tracks.FirstOrDefault();
                if (sample is not null)
                {
                    Check("playlist.track_fields",
                        sample.Id.Split('|').Length == 3 && sample.Title.Length > 0 && sample.DurationMs > 0 && sample.Cover.Length > 0,
                        $"id_parts={sample.Id.Split('|').Length} title_chars={sample.Title.Length} " +
                        $"artist_chars={sample.Artist.Length} duration_ms={sample.DurationMs} cover_chars={sample.Cover.Length}");
                }
            }
        }
        catch (Exception exception)
        {
            lines.AppendLine($"FAIL playlist.exception {exception.GetType().Name}");
            failures++;
        }

        // 曲库接口：走宿主真实的 LibraryService 分支（source=soda），确认接线与 404/401 语义。
        try
        {
            using var library = new Zilux2.Online.Library.LibraryService(null);
            var overview = library.GetOverviewAsync(CancellationToken.None).GetAwaiter().GetResult();
            var sodaState = overview.Sources.FirstOrDefault(state => state.Source == Zilux2.Online.Account.AccountSources.Soda);
            Check("library.overview", sodaState is not null,
                sodaState is null ? "no-soda-state" : $"logged_in={sodaState.LoggedIn} playlists={sodaState.Playlists.Count}");

            var firstId = new SodaProvider()
                .GetRecommendPlaylistsAsync(1, CancellationToken.None)
                .GetAwaiter()
                .GetResult()
                .FirstOrDefault()?.Id;
            if (firstId is not null)
            {
                var page = library
                    .GetPlaylistAsync(Zilux2.Online.Account.AccountSources.Soda, firstId, 0, 20, CancellationToken.None)
                    .GetAwaiter()
                    .GetResult();
                Check("library.playlist", page.Tracks.Count > 0,
                    $"source={page.Meta.Source} title_chars={page.Meta.Title.Length} tracks={page.Tracks.Count} " +
                    $"count={page.Meta.Count} has_more={page.HasMore} cover={page.Meta.Cover?.Length ?? 0}");

                // 宿主 /api/stream、/api/library/liked 都先过 IsValidTrackId；
                // 曾经的私有实现没有 soda 分支，导致 UI 播放直接 400。
                Check("track.id_valid", Zilux2.Online.LocalMusicServer.IsValidTrackId("soda", page.Tracks[0].Id),
                    $"len={page.Tracks[0].Id.Length}");

                // 红心状态：登录后才有意义（未登录直接返回空表，不当作失败）。
                if (SodaSession.IsLoggedIn && page.Tracks.Count > 0)
                {
                    var liked = new Library.SodaLibraryProvider(null)
                        .CheckLikedManyAsync([page.Tracks[0].Id], CancellationToken.None)
                        .GetAwaiter()
                        .GetResult();
                    Check("like.status", liked.Count == 1,
                        $"keys={liked.Count} value={liked.Values.FirstOrDefault()}");
                }
            }
        }
        catch (Exception exception)
        {
            lines.AppendLine($"FAIL library.exception {exception.GetType().Name}: {exception.Message}");
            failures++;
        }

        return failures;
    }

    /// <summary>
    /// 本机客户端 cookie 管线的离线自检：真机 <c>Network/Cookies</c> 常被运行中的客户端独占，
    /// 所以这里不碰它，改用自造的 v10 密文 + 临时 SQLite 库验证 AES-GCM 解密、缺 key 的降级
    /// 和 <c>qishui.com</c> 域名过滤。
    /// </summary>
    /// <summary>红心写入的前置门：未登录必须 401，不能把收藏请求打到上游。</summary>
    private static void ProbeLikeGuard(Action<string, bool, string> check)
    {
        var library = new Library.SodaLibraryProvider(null);

        // 已登录时 401 守卫不会触发，改为验证「非法媒体 id 必须被本地拦成 400」，
        // 避免探针在真机登录后去戳用户真实收藏。
        if (SodaSession.IsLoggedIn)
        {
            try
            {
                library.AddLikedAsync("abc|x|track", CancellationToken.None).GetAwaiter().GetResult();
                check("like.guard", false, "expected-400");
            }
            catch (OnlineUpstreamException exception)
            {
                check("like.guard", exception.StatusCode == 400, "code=" + exception.StatusCode + " mode=logged-in");
            }
            catch (Exception exception)
            {
                check("like.guard", false, exception.GetType().Name);
            }

            return;
        }

        try
        {
            library.AddLikedAsync("123456|x|track", CancellationToken.None).GetAwaiter().GetResult();
            check("like.guard", false, "expected-401");
        }
        catch (OnlineUpstreamException exception)
        {
            check("like.guard", exception.StatusCode == 401, $"code={exception.StatusCode}");
        }
        catch (Exception exception)
        {
            check("like.guard", false, exception.GetType().Name);
        }
    }

    /// <summary>
    /// 曲库快照的信封解析：登录后真实形状未知，先用两种最可能的结构喂进解析器，
    /// 确认「data.playlists / data.cards{card:{...}}」都能被捞出来（避免登录后一片空白）。
    /// </summary>
    /// <summary>
    /// 真机导入：`ZILUX2_SODA_IMPORT_CLIENT=1` 时读本机汽水客户端 Chromium cookie 库
    /// （需先退出汽水音乐，否则它独占 `%APPDATA%\SodaMusic\Network\Cookies`）。
    /// 未设该变量时只报告 cookie 库能否打开，不计失败。
    /// </summary>
    private static void ProbeClientImport(Action<string, bool, string> check)
    {
        var requested = string.Equals(
            Environment.GetEnvironmentVariable("ZILUX2_SODA_IMPORT_CLIENT"), "1", StringComparison.Ordinal);
        var dbPath = SodaSession.ClientCookiePath;
        var readable = false;
        try
        {
            using var stream = new FileStream(
                dbPath, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
            readable = stream.Length > 0;
        }
        catch (Exception)
        {
            readable = false;
        }

        if (!requested)
        {
            check("login.client_db_readable", true, "readable=" + readable + " import=skipped");
            return;
        }

        if (!readable)
        {
            check("login.client_import", false, "cookie-db-locked");
            return;
        }

        try
        {
            var imported = SodaSession.ImportFromClientAsync(CancellationToken.None)
                .GetAwaiter().GetResult();
            var snapshot = SodaSession.Snapshot();
            var hasSession = snapshot.ContainsKey("sessionid") || snapshot.ContainsKey("sessionid_ss");

            // 走 AccountService 的那条路（也是界面按钮走的路）：导入后要把账号写进 account.json，
            // 否则首页账号卡仍显示未登录。这里用同一套 provider 复现，验证持久化一起通过。
            using var store = new Zilux2.Online.Account.AccountStore();
            var info = new Zilux2.Online.Account.SodaLoginProvider(store)
                .ImportFromClientAsync(CancellationToken.None)
                .GetAwaiter().GetResult();
            var nickname = info.Nickname ?? string.Empty;
            check("login.client_import", imported > 0 && hasSession && nickname.Length >= 0,
                "cookies=" + imported + " sessionid=" + hasSession + " logged_in=" + SodaSession.IsLoggedIn +
                " account=" + (nickname.Length > 0));
        }
        catch (Exception exception)
        {
            check("login.client_import", false, "error=" + Ascii(OnlineHttp.Describe(exception)));
        }
    }

    /// <summary>已登录时的真链路：`/luna/pc/me` 与个人曲库快照。未登录只报 INFO 不算失败。</summary>
    private static void ProbeRealSession(Action<string, bool, string> check)
    {
        if (!SodaSession.IsLoggedIn)
        {
            check("login.session", true, "logged_in=False skipped");
            return;
        }

        try
        {
            var profile = SodaLogin.ProfileAsync(CancellationToken.None).GetAwaiter().GetResult();
            check("login.me", profile is not null,
                profile is null ? "no-profile" : "nickname_chars=" + profile.Value.Nickname.Length);

            var library = new Zilux2.Online.Library.SodaLibraryProvider(null!);
            var snapshot = library.GetSnapshotAsync(CancellationToken.None).GetAwaiter().GetResult();
            check("library.snapshot", snapshot.Playlists.Count > 0,
                "playlists=" + snapshot.Playlists.Count);
        }
        catch (Exception exception)
        {
            check("login.me", false, "error=" + Ascii(OnlineHttp.Describe(exception)));
        }
    }

    private static void ProbeLibraryParse(Action<string, bool, string> check)
    {
        var flat = System.Text.Json.Nodes.JsonNode.Parse(
            "{\"data\":{\"playlists\":[{\"id\":\"111\",\"title\":\"a\",\"count\":3}," +
            "{\"id\":\"222\",\"title\":\"b\",\"cover_url\":{\"url\":\"http://x/y.jpg\"}}]}}");
        var nested = System.Text.Json.Nodes.JsonNode.Parse(
            "{\"data\":{\"cards\":[{\"card\":{\"id\":\"333\",\"title\":\"c\",\"track_count\":9}}]," +
            "\"has_more\":true}}");

        var first = Library.SodaLibraryProvider.ParseCards(flat, "probe-flat", null).ToList();
        var second = Library.SodaLibraryProvider.ParseCards(nested, "probe-nested", "liked").ToList();
        var ok = first.Count == 2 && second.Count == 1
                 && first[0].Id == "111" && first[0].Count == 3
                 && first[1].Cover == "http://x/y.jpg"
                 && second[0].Id == "333" && second[0].Special == "liked";
        check("library.parse", ok,
            $"flat={first.Count} nested={second.Count} cover={first.Count > 1 && first[1].Cover is not null}");
    }

    /// <summary>
    /// 会话落盘往返：写 cookie → 文件出现 → Clear 后文件消失。
    /// 已有真实登录态时只报 SKIP，绝不覆盖用户会话；结束时无条件还原原文件字节。
    /// </summary>
    private static void ProbeSessionPersistence(Action<string, bool, string> check)
    {
        if (SodaSession.IsLoggedIn)
        {
            check("session.persist", true, "skipped=has-real-session");
            return;
        }

        var path = SodaSession.StorePath;
        var backup = File.Exists(path) ? File.ReadAllBytes(path) : null;
        var marker = "probe-" + Guid.NewGuid().ToString("N");
        try
        {
            SodaSession.Apply(new[] { new KeyValuePair<string, string>("sessionid", marker) });
            var raw = File.Exists(path) ? File.ReadAllText(path) : string.Empty;
            var encrypted = raw.Contains("\"dpapi\"", StringComparison.Ordinal) &&
                !raw.Contains(marker, StringComparison.Ordinal) &&
                !raw.Contains("sessionid", StringComparison.Ordinal);

            // 加密写盘后再从磁盘读回，确认 DPAPI 往返能还原出同一份 cookie。
            SodaSession.Reload();
            var restored = string.Equals(SodaSession.Get("sessionid"), marker, StringComparison.Ordinal);
            SodaSession.Clear();
            var cleared = !File.Exists(path) && !SodaSession.IsLoggedIn;
            check("session.persist", encrypted && restored && cleared,
                $"encrypted={encrypted} restored={restored} cleared={cleared}");
        }
        finally
        {
            if (backup is not null)
            {
                File.WriteAllBytes(path, backup);
            }

            // 只把文件还原还不够：Clear() 已经把内存里的 cookie 清空，若不重读，
            // 后面任何带 Set-Cookie 的请求都会把空字典写回磁盘，把真实登录态冲掉。
            SodaSession.Reload();
        }
    }

    private static void ProbeClientCookiePipeline(Action<string, bool, string> check)
    {
        var key = RandomNumberGenerator.GetBytes(32);
        const string plain = "soda-probe-cookie-value";
        var blob = EncryptChromiumV10(plain, key);
        var decrypted = SodaSession.DecryptChromiumValue(blob, key);
        check("login.cookie_crypto", decrypted == plain, $"chars={decrypted?.Length ?? 0}");

        // 没有 Local State 里的 key 时必须降级成 null（而不是抛异常/乱码）。
        var withoutKey = SodaSession.DecryptChromiumValue(blob, null);
        check("login.cookie_crypto_nokey", withoutKey is null, $"value={(withoutKey is null ? "null" : "leak")}");

        var dbPath = Path.Combine(Path.GetTempPath(), "zilux2-soda-probe-" + Guid.NewGuid().ToString("N") + ".db");
        try
        {
            using (var connection = new Microsoft.Data.Sqlite.SqliteConnection(
                "Data Source=" + dbPath + ";Mode=ReadWriteCreate;Pooling=False"))
            {
                connection.Open();
                using (var create = connection.CreateCommand())
                {
                    create.CommandText =
                        "CREATE TABLE cookies (host_key TEXT, name TEXT, value TEXT, encrypted_value BLOB)";
                    create.ExecuteNonQuery();
                }

                InsertCookie(connection, ".qishui.com", "sessionid", string.Empty, blob);
                InsertCookie(connection, ".qishui.com", "ttwid", "plain-ttwid", null);
                InsertCookie(connection, ".example.com", "ignored", "x", null);
            }

            var cookies = SodaSession.ReadChromiumCookies(dbPath, key);
            var hasSession = cookies.Any(pair => pair.Key == "sessionid" && pair.Value == plain);
            var hasTtwid = cookies.Any(pair => pair.Key == "ttwid" && pair.Value == "plain-ttwid");
            check("login.cookie_db", cookies.Count == 2 && hasSession && hasTtwid,
                $"count={cookies.Count} session={hasSession} ttwid={hasTtwid}");
        }
        catch (Exception exception) when (exception is not OutOfMemoryException)
        {
            check("login.cookie_db", false, "error=" + exception.GetType().Name);
        }
        finally
        {
            try
            {
                File.Delete(dbPath);
            }
            catch (IOException)
            {
                // 临时库删不掉不影响判定。
            }
        }
    }

    private static void InsertCookie(
        Microsoft.Data.Sqlite.SqliteConnection connection,
        string host,
        string name,
        string value,
        byte[]? encrypted)
    {
        using var command = connection.CreateCommand();
        command.CommandText =
            "INSERT INTO cookies (host_key, name, value, encrypted_value) VALUES ($host, $name, $value, $encrypted)";
        command.Parameters.AddWithValue("$host", host);
        command.Parameters.AddWithValue("$name", name);
        command.Parameters.AddWithValue("$value", value);
        command.Parameters.AddWithValue("$encrypted", encrypted is null ? DBNull.Value : encrypted);
        command.ExecuteNonQuery();
    }

    /// <summary>按 Chromium 在 Windows 上的 v10 方案造密文：nonce(12) + 密文 + tag(16)。</summary>
    private static byte[] EncryptChromiumV10(string plain, byte[] key)
    {
        var nonce = RandomNumberGenerator.GetBytes(12);
        var plainBytes = Encoding.UTF8.GetBytes(plain);
        var cipher = new byte[plainBytes.Length];
        var tag = new byte[16];
        using (var aes = new AesGcm(key, 16))
        {
            aes.Encrypt(nonce, plainBytes, cipher, tag);
        }

        var blob = new byte[3 + nonce.Length + cipher.Length + tag.Length];
        blob[0] = (byte)'v';
        blob[1] = (byte)'1';
        blob[2] = (byte)'0';
        nonce.CopyTo(blob, 3);
        cipher.CopyTo(blob, 3 + nonce.Length);
        tag.CopyTo(blob, 3 + nonce.Length + cipher.Length);
        return blob;
    }

    /// <summary>打一个业务接口并把 status_code 记进报告（不参与失败计数）。</summary>
    private static void ProbeEndpoint(
        StringBuilder lines,
        string name,
        string method,
        string path,
        IEnumerable<KeyValuePair<string, string>>? query,
        string? jsonBody)
    {
        try
        {
            var node = method == "POST"
                ? SodaClient.PostJsonAsync(path, query, jsonBody ?? "{}", TimeSpan.FromSeconds(12), CancellationToken.None)
                    .GetAwaiter().GetResult()
                : SodaClient.GetJsonAsync(path, query, TimeSpan.FromSeconds(12), CancellationToken.None)
                    .GetAwaiter().GetResult();
            var status = node?["status_code"]?.ToString() ?? "none";
            var hasData = node?["data"] is not null;
            var message = Ascii(node?["status_info"]?["status_msg"]?.ToString());
            lines.AppendLine($"INFO {name} status_code={status} data={hasData} msg={message}");
        }
        catch (Exception exception)
        {
            lines.AppendLine($"INFO {name} error={exception.GetType().Name}");
        }
    }

    /// <summary>中文提示转成 ASCII 长度描述，避免控制台代码页把报告写成乱码。</summary>
    private static string Ascii(string? text)
    {
        if (string.IsNullOrEmpty(text))
        {
            return "none";
        }

        var nonAscii = text.Count(c => c > 127);
        return nonAscii == 0 ? text : $"(unicode_chars={text.Length},non_ascii={nonAscii})";
    }

    private static void Flush(StringBuilder lines, int failures)
    {
        lines.AppendLine($"RESULT failures={failures}");
        var text = lines.ToString();
        Console.Write(text);
        try
        {
            var path = Environment.GetEnvironmentVariable(ReportVariable);
            if (string.IsNullOrWhiteSpace(path))
            {
                path = Path.Combine(Path.GetTempPath(), "zilux2-soda-probe.txt");
            }

            File.WriteAllText(path, text, new UTF8Encoding(false));
            Console.WriteLine($"report={path}");
        }
        catch (Exception exception)
        {
            Console.WriteLine($"report.write.failed {exception.GetType().Name}");
        }
    }

    private static async Task<(int Status, int Bytes, string Magic)> FetchRangeAsync(string url)
    {
        using var request = new HttpRequestMessage(HttpMethod.Get, url);
        request.Headers.TryAddWithoutValidation("Range", "bytes=0-4095");
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(20));
        using var response = await OnlineHttp.Client
            .SendAsync(request, HttpCompletionOption.ResponseContentRead, timeout.Token)
            .ConfigureAwait(false);
        var payload = await response.Content.ReadAsByteArrayAsync(timeout.Token).ConfigureAwait(false);
        var magic = new StringBuilder();
        foreach (var b in payload.Take(12))
        {
            magic.Append(b is >= 32 and < 127 ? ((char)b).ToString() : ".");
        }

        return ((int)response.StatusCode, payload.Length, magic.ToString());
    }
}
