using System.Globalization;
using System.Text.Json.Nodes;
using Zilux2.Online.Account;
using Zilux2.Online.Soda;

namespace Zilux2.Online.Library;

/// <summary>
/// 汽水音乐的个人曲库。当前实现范围（真机实测，见 <c>_qishui/docs</c>）：
///   · 歌单详情 <c>/luna/pc/playlist/detail</c> —— 匿名可用，已接入并纳入宿主探针；
///   · 「我的歌单 / 我喜欢的音乐 / 收藏」—— 走 <c>/luna/pc/me/*</c>，未登录恒回
///     <c>status_code=1000016</c>，等 passport 会话打通后再实现，现在按 401 报「尚未登录」。
/// </summary>
internal sealed class SodaLibraryProvider
{
    private readonly AccountService? _accounts;
    private readonly SodaProvider _provider = new();

    public SodaLibraryProvider(AccountService? accounts) => _accounts = accounts;

    internal static string Name => AccountSources.Soda;

    /// <summary>红心：媒体 id 是 <c>mediaId|vid|mediaType</c> 的第一段。</summary>
    internal async Task AddLikedAsync(string trackId, CancellationToken cancellationToken)
    {
        await SetCollectedAsync(trackId, collected: true, cancellationToken).ConfigureAwait(false);
    }

    internal async Task RemoveLikedAsync(string trackId, CancellationToken cancellationToken)
    {
        await SetCollectedAsync(trackId, collected: false, cancellationToken).ConfigureAwait(false);
    }

    private async Task SetCollectedAsync(string trackId, bool collected, CancellationToken cancellationToken)
    {
        // 汽水的登录态就是 SodaSession 里的 cookie，AccountStore 只是镜像；
        // 探针/自检可能拿不到 AccountService，这里以 session 为准。
        if (!SodaSession.IsLoggedIn && _accounts?.IsLoggedIn(Name) != true)
        {
            throw new OnlineUpstreamException("汽水音乐尚未登录", 401);
        }

        var mediaId = trackId.Split('|')[0].Trim();
        await _provider.SetCollectedAsync(mediaId, collected, cancellationToken).ConfigureAwait(false);
        InvalidateLiked();
    }

    public void Invalidate()
    {
        // 目前没有按账号缓存的上游数据，登录态变化由 LibraryService 的指纹自然失效。
    }

    internal async Task<LibraryDetail> GetPlaylistAsync(string id, int offset, int limit, CancellationToken cancellationToken)
    {
        if (string.IsNullOrEmpty(id) || !id.All(char.IsAsciiDigit))
        {
            throw new OnlineUpstreamException("汽水音乐歌单 id 非法", 400);
        }

        var page = await _provider
            .GetPlaylistAsync(id, offset.ToString(CultureInfo.InvariantCulture), limit, cancellationToken)
            .ConfigureAwait(false);
        if (page.Card.Title.Length == 0 && page.Tracks.Count == 0)
        {
            throw new OnlineUpstreamException("汽水音乐歌单不存在或无权访问", 404);
        }

        var meta = new LibraryPlaylist
        {
            Source = Name,
            Id = page.Card.Id.Length > 0 ? page.Card.Id : id,
            Title = page.Card.Title,
            Cover = string.IsNullOrEmpty(page.Card.Cover) ? null : page.Card.Cover,
            Count = page.Card.Count > 0 ? (int)Math.Min(page.Card.Count, int.MaxValue) : page.Tracks.Count,
        };

        var hasMore = page.HasMore;
        return new LibraryDetail(meta, page.Tracks, hasMore);
    }

    internal async Task<LibrarySnapshot> GetSnapshotAsync(CancellationToken cancellationToken)
    {
        // 汽水的登录态就是 SodaSession 里的 cookie，AccountStore 只是镜像；
        // 探针/自检可能拿不到 AccountService，这里以 session 为准。
        if (!SodaSession.IsLoggedIn && _accounts?.IsLoggedIn(Name) != true)
        {
            throw new OnlineUpstreamException("汽水音乐尚未登录", 401);
        }

        // 登录后 /luna/pc/me/playlist 才有数据（形状已真机确认：data 就是 playlists 数组）。
        var playlists = new List<LibraryPlaylist>();
        var liked = new List<LibraryPlaylist>();

        var mine = await TryGetAsync(
            "/luna/pc/me/playlist",
            [new("cursor", "0"), new("count", "50")],
            cancellationToken).ConfigureAwait(false);
        playlists.AddRange(ParseCards(mine, "我的歌单", null));

        // `me/playlist` 的卡片只有标题和模板封面，既没有 count_tracks 也没有 cover uri，
        // 直接展示会全是「0 首」+ 字母占位。这里按需回捞详情补 count/封面（最多 8 张，失败就算了），
        // 详情接口顺带给出真实封面 uri。
        playlists = await EnrichAsync(playlists, cancellationToken).ConfigureAwait(false);

        // 汽水没有独立的「收藏合集」：喜欢的歌就是账号里那张标题固定的歌单，
        // 从「我的歌单」里挑出来标成 liked（id 与 detail 里同名歌单一致）。
        var likedPlaylist = playlists.FirstOrDefault(item => IsLikedTitle(item.Title));
        if (likedPlaylist is not null)
        {
            liked.Add(new LibraryPlaylist
            {
                Source = Name,
                Id = likedPlaylist.Id,
                Title = likedPlaylist.Title,
                Cover = likedPlaylist.Cover,
                Count = likedPlaylist.Count,
                Special = "liked",
            });
            playlists.Remove(likedPlaylist);
        }

        OnlineHttp.Info($"[soda] library snapshot playlists={playlists.Count} liked={liked.Count}");
        return new LibrarySnapshot(liked.FirstOrDefault(), playlists);
    }

    private static bool IsLikedTitle(string title) =>
        title.Contains("我喜欢的音乐", StringComparison.Ordinal)
        || title.Contains("我喜歡的音樂", StringComparison.Ordinal)
        || title.Equals("喜欢的音乐", StringComparison.Ordinal);

    /// <summary>
    /// 补全歌单卡片的 count 与封面：`me/playlist` 不返回这两项，详情接口才带
    /// `playlist.count_tracks` 与 `url_cover`。只补前 8 张且并发执行，任一失败保留原卡片。
    /// </summary>
    private async Task<List<LibraryPlaylist>> EnrichAsync(
        List<LibraryPlaylist> cards,
        CancellationToken cancellationToken)
    {
        if (cards.Count == 0 || _provider is null)
        {
            return cards;
        }

        var targets = cards.Take(8).ToList();
        var tasks = targets.Select(async card =>
        {
            try
            {
                var detail = await _provider
                    .GetPlaylistAsync(card.Id, string.Empty, 1, cancellationToken)
                    .ConfigureAwait(false);
                return card with
                {
                    Cover = string.IsNullOrEmpty(detail.Card.Cover) ? card.Cover : detail.Card.Cover,
                    Count = detail.Card.Count > 0 ? (int)detail.Card.Count : card.Count,
                };
            }
            catch (Exception)
            {
                return card;
            }
        });
        var enriched = await Task.WhenAll(tasks).ConfigureAwait(false);

        var byId = enriched.ToDictionary(item => item.Id, StringComparer.Ordinal);
        return cards
            .Select(card => (byId.TryGetValue(card.Id, out var updated) ? updated : null) ?? card)
            .ToList();
    }

    /// <summary>
    /// 红心状态：汽水没有「按 id 批量查收藏」的接口，只能把喜欢的歌单首页拉下来比对。
    /// 60 秒缓存，避免列表每次渲染都多打一次上游。
    /// </summary>
    /// <summary>单曲红心状态：走批量接口，单曲只是长度为 1 的特例。</summary>
    internal async Task<bool> CheckLikedAsync(string trackId, CancellationToken cancellationToken)
    {
        var map = await CheckLikedManyAsync([trackId], cancellationToken).ConfigureAwait(false);
        return map.TryGetValue(trackId, out var liked) && liked;
    }

    internal async Task<Dictionary<string, bool>> CheckLikedManyAsync(
        IReadOnlyList<string> trackIds,
        CancellationToken cancellationToken)
    {
        var result = new Dictionary<string, bool>(StringComparer.Ordinal);
        if (trackIds.Count == 0)
        {
            return result;
        }

        if (!SodaSession.IsLoggedIn && _accounts?.IsLoggedIn(Name) != true)
        {
            return result;
        }

        HashSet<string> liked;
        try
        {
            liked = await LikedMediaIdsAsync(cancellationToken).ConfigureAwait(false);
        }
        catch (OnlineUpstreamException exception)
        {
            OnlineHttp.Info("[soda] liked lookup failed: " + exception.Message);
            return result;
        }

        foreach (var id in trackIds)
        {
            var mediaId = id.Split('|')[0].Trim();
            if (mediaId.Length > 0)
            {
                result[id] = liked.Contains(mediaId);
            }
        }

        return result;
    }

    private static readonly object LikedGate = new();
    private static DateTime _likedAt = DateTime.MinValue;
    private static HashSet<string> _likedIds = new(StringComparer.Ordinal);

    private async Task<HashSet<string>> LikedMediaIdsAsync(CancellationToken cancellationToken)
    {
        lock (LikedGate)
        {
            if (DateTime.UtcNow - _likedAt < TimeSpan.FromSeconds(60))
            {
                return _likedIds;
            }
        }

        var mine = await TryGetAsync(
            "/luna/pc/me/playlist",
            [new("cursor", "0"), new("count", "50")],
            cancellationToken).ConfigureAwait(false);
        var likedPlaylist = ParseCards(mine, "我喜欢的音乐", null).FirstOrDefault(item => IsLikedTitle(item.Title));
        if (likedPlaylist is null)
        {
            return _likedIds;
        }

        var page = await _provider
            .GetPlaylistAsync(likedPlaylist.Id, string.Empty, 100, cancellationToken)
            .ConfigureAwait(false);
        var ids = new HashSet<string>(StringComparer.Ordinal);
        foreach (var track in page.Tracks)
        {
            var mediaId = track.Id.Split('|')[0].Trim();
            if (mediaId.Length > 0)
            {
                ids.Add(mediaId);
            }
        }

        lock (LikedGate)
        {
            _likedIds = ids;
            _likedAt = DateTime.UtcNow;
        }

        return ids;
    }

    private static void InvalidateLiked()
    {
        lock (LikedGate)
        {
            _likedAt = DateTime.MinValue;
        }
    }

    private static readonly TimeSpan SnapshotTimeout = TimeSpan.FromSeconds(15);

    /// <summary>个人接口的容错版本：登录态失效/风控一律当成「没有数据」，不阻断面板。</summary>
    private async Task<JsonNode?> TryGetAsync(
        string path,
        IEnumerable<KeyValuePair<string, string>> extra,
        CancellationToken cancellationToken)
    {
        try
        {
            var root = await SodaClient.GetJsonAsync(path, extra, SnapshotTimeout, cancellationToken)
                .ConfigureAwait(false);
            var status = root?["status_code"]?.ToString();
            if (!string.IsNullOrEmpty(status) && status != "0")
            {
                OnlineHttp.Info($"[soda] {path} status_code={status}");
                return null;
            }

            return root;
        }
        catch (OnlineUpstreamException exception)
        {
            OnlineHttp.Info($"[soda] {path} failed: {exception.Message}");
            return null;
        }
    }

    /// <summary>
    /// 从一个信封里捞出卡片数组：容器可能是 <c>data</c> 本身，也可能是 data 下的
    /// <c>playlists</c> / <c>cards</c> / <c>items</c> / <c>list</c>；每张卡片可能是
    /// <c>{card:{...}}</c> 也可能就是对象本身。
    /// </summary>
    internal static IEnumerable<LibraryPlaylist> ParseCards(JsonNode? root, string label, string? special)
    {
        var container = root?["data"] ?? root;
        if (container is null)
        {
            yield break;
        }

        var array = container as JsonArray;
        if (array is null && container is JsonObject obj)
        {
            foreach (var key in new[] { "playlists", "cards", "items", "list" })
            {
                if (obj[key] is JsonArray found)
                {
                    array = found;
                    break;
                }
            }
        }

        if (array is null)
        {
            if (container is JsonObject shaped)
            {
                OnlineHttp.Info($"[soda] {label} 未识别信封 keys={string.Join(",", shaped.Select(pair => pair.Key))}");
            }

            yield break;
        }

        foreach (var element in array)
        {
            var card = element?["card"] ?? element;
            if (card is null)
            {
                continue;
            }

            var id = FirstString(card, "id", "playlist_id", "collection_id");
            if (id.Length == 0 || !id.All(char.IsAsciiDigit))
            {
                continue;
            }

            var title = FirstString(card, "title", "name", "playlist_name");
            if (title.Length == 0)
            {
                continue;
            }

            // 封面可能是纯 URL，也可能是 {uri,urls,template_prefix} 模板对象；统一交给汽水 provider 解析。
            var cover = SodaProvider.ResolveCoverUrl(card["cover"])
                        ?? string.Empty;
            if (cover.Length == 0)
            {
                cover = SodaProvider.ResolveCoverUrl(card["cover_url"]);
            }

            if (cover.Length == 0)
            {
                cover = SodaProvider.ResolveCoverUrl(card["coverUrl"]);
            }

            if (cover.Length == 0)
            {
                cover = SodaProvider.ResolveCoverUrl(card["pic"]);
            }

            yield return new LibraryPlaylist
            {
                Source = Name,
                Id = id,
                Title = title,
                Cover = cover.Length == 0 ? null : cover,
                Count = (int)Math.Min(Math.Max(FirstLong(card, "count", "track_count", "song_count"), 0), int.MaxValue),
                Special = special,
            };
        }
    }

    private static string FirstString(JsonNode? node, params string[] keys)
    {
        if (node is null)
        {
            return string.Empty;
        }

        foreach (var key in keys)
        {
            var value = node[key];
            if (value is null)
            {
                continue;
            }

            if (value is JsonValue scalar)
            {
                var text = scalar.ToString();
                if (!string.IsNullOrWhiteSpace(text))
                {
                    return text;
                }
            }
            else if (value["url"] is JsonNode url)
            {
                var text = url.ToString();
                if (!string.IsNullOrWhiteSpace(text))
                {
                    return text;
                }
            }
        }

        return string.Empty;
    }

    private static long FirstLong(JsonNode? node, params string[] keys)
    {
        foreach (var key in keys)
        {
            if (node?[key] is JsonValue value && long.TryParse(value.ToString(), out var parsed))
            {
                return parsed;
            }
        }

        return 0;
    }
}
