using System.Net.Http;
using System.Text.Json.Nodes;

namespace Zilux2.Online.Soda;

/// <summary>
/// 汽水音乐在线源（匿名可用：搜索 + 播放，不需要登录）。
///
/// 链路（真机实测，见 <c>_qishui/docs/probe-findings.md</c>）：
///   search/all（需签名）→ 每条 track 的 <c>id</c>/<c>vid</c>
///   → media-player（需签名）→ <c>url_player_info</c>（自带签名的完整 URL）
///   → GET url_player_info（不需要额外头）→ PlayInfoList[].MainPlayUrl → CDN 直链（只要 Range）。
///
/// 歌词接口尚未打通（3.9.0 的 track_v2 不返回 lyric），<see cref="GetLyricAsync"/> 目前返回空，
/// 前端会显示「无歌词」而不是报错。
/// </summary>
internal sealed partial class SodaProvider : IOnlineMusicProvider
{
    private static readonly TimeSpan SearchTimeout = TimeSpan.FromSeconds(12);
    private static readonly TimeSpan StreamTimeout = TimeSpan.FromSeconds(12);
    private static readonly TimeSpan LyricTimeout = TimeSpan.FromSeconds(12);
    private static readonly TimeSpan PlaylistTimeout = TimeSpan.FromSeconds(12);
    private static readonly TimeSpan CollectTimeout = TimeSpan.FromSeconds(12);

    /// <summary>
    /// 收藏 / 取消收藏单曲（`POST /luna/me/collection/track`、`…/track/delete`）。
    /// 契约见 _qishui/docs/api-catalog.md 第 17/18 条：body 只有 <c>track_ids</c>；
    /// <c>1000057</c> 是「已经收藏/已取消」的静默成功，<c>1000016</c> 表示未登录。
    /// </summary>
    internal async Task SetCollectedAsync(string mediaId, bool collected, CancellationToken cancellationToken)
    {
        if (mediaId.Length == 0 || !mediaId.All(char.IsAsciiDigit))
        {
            throw new OnlineUpstreamException("汽水音乐歌曲 id 非法", 400);
        }

        var path = collected ? "/luna/me/collection/track" : "/luna/me/collection/track/delete";
        var body = new JsonObject { ["track_ids"] = new JsonArray { mediaId } }.ToJsonString();
        var root = await SodaClient
            .PostJsonAsync(path, null, body, CollectTimeout, cancellationToken)
            .ConfigureAwait(false);
        if (root is null)
        {
            throw new OnlineUpstreamException("汽水音乐收藏接口没有响应", 502);
        }

        var code = root["status_code"]?.ToString();
        if (code is null or "0" or "1000057")
        {
            return;
        }

        var message = root["status_info"]?["status_msg"]?.ToString() ?? string.Empty;
        throw new OnlineUpstreamException(
            $"汽水音乐{(collected ? "收藏" : "取消收藏")}失败：{code} {message}".Trim(),
            code == "1000016" ? 401 : 502);
    }


    /// <summary>
    /// 曲目 id 编码成 `mediaId|vid|mediaType`：上游 track 的 `media_type` 是播放/歌词请求的必填项，
    /// 而宿主只把 id 串回来，所以三段一起带上（vid 为空时退化成 mediaId）。
    /// </summary>
    private static (string MediaId, string Vid, string MediaType) ParseId(string id)
    {
        var parts = id.Split('|');
        var mediaId = parts.Length > 0 ? parts[0] : string.Empty;
        var vid = parts.Length > 1 && parts[1].Length > 0 ? parts[1] : mediaId;
        var mediaType = parts.Length > 2 && parts[2].Length > 0 ? parts[2] : "track";
        return (mediaId, vid, mediaType);
    }

    /// <summary>
    /// 把上游 <c>track</c> 节点映射成宿主曲目。搜索（`result_groups[].data[].entity.track`）与
    /// 歌单详情（`media_resources[].entity.track_wrapper.track`）用的是同一份结构，所以共用这里。
    /// </summary>
    private static OnlineTrack? MapTrack(JsonNode? track)
    {
        var mediaId = track?["id"]?.ToString();
        if (string.IsNullOrEmpty(mediaId))
        {
            return null;
        }

        var vid = track!["vid"]?.ToString() ?? string.Empty;
        var mediaType = track["media_type"]?.ToString() is { Length: > 0 } type ? type : "track";
        var artists = track["artists"] as JsonArray;
        var artist = artists is null
            ? string.Empty
            : string.Join("/", artists
                .Select(node => node?["name"]?.ToString())
                .Where(name => !string.IsNullOrWhiteSpace(name)));

        return new OnlineTrack
        {
            Source = MusicSourceCatalog.Soda,
            Id = $"{mediaId}|{vid}|{mediaType}",
            Title = track["name"]?.ToString() ?? string.Empty,
            Artist = artist,
            Album = track["album"]?["name"]?.ToString() ?? string.Empty,
            DurationMs = track["duration"]?.GetValue<long?>() ?? 0,
            Cover = ResolveCoverUrl(track["album"]?["url_cover"]),
            Playable = true,
            ArtistId = artists?.FirstOrDefault()?["id"]?.ToString(),
            AlbumId = track["album"]?["id"]?.ToString(),
        };
    }

    public string Name => MusicSourceCatalog.Soda;

    public async Task<List<OnlineTrack>> SearchAsync(string query, int limit, CancellationToken cancellationToken)
    {
        var extra = new[]
        {
            new KeyValuePair<string, string>("q", query),
            new KeyValuePair<string, string>("cursor", "0"),
            new KeyValuePair<string, string>("search_id", Guid.NewGuid().ToString()),
            new KeyValuePair<string, string>("scene_name", "search"),
        };

        var root = await SodaClient.GetJsonAsync("/luna/pc/search/all", extra, SearchTimeout, cancellationToken)
            .ConfigureAwait(false);
        if (root is null)
        {
            return [];
        }

        EnsureStatus(root, "search");

        var groups = root["result_groups"] as JsonArray
                     ?? root["data"]?["result_groups"] as JsonArray;
        if (groups is null)
        {
            return [];
        }

        var tracks = new List<OnlineTrack>();
        foreach (var group in groups)
        {
            if (group?["data"] is not JsonArray items)
            {
                continue;
            }

            foreach (var item in items)
            {
                if (tracks.Count >= limit)
                {
                    return tracks;
                }

                if (!string.Equals(item?["meta"]?["item_type"]?.ToString(), "track", StringComparison.Ordinal))
                {
                    continue;
                }

                var track = item?["entity"]?["track"];
                if (track is null)
                {
                    continue;
                }

                var mediaId = track["id"]?.ToString();
                if (string.IsNullOrEmpty(mediaId))
                {
                    continue;
                }

                var mapped = MapTrack(track);
                if (mapped is not null)
                {
                    tracks.Add(mapped);
                }
            }
        }

        return tracks;
    }

    /// <summary>
    /// 歌词走 `track_v2`：`media_type` 必须用曲目自己的类型（`track`），用 `audio` 只会拿到
    /// 145 字节的 status/risk 空壳（实测，见 _qishui/probe_lyric.cjs）。返回的 `lyric.type = "krc"`
    /// 是**明文逐字**歌词，由 <see cref="SodaLyric"/> 转成 LRC + yrc。
    /// 没有歌词（纯音乐）不抛错，返回空 <see cref="LyricData"/>，页面显示「无歌词」。
    /// </summary>
    public async Task<LyricData> GetLyricAsync(string id, CancellationToken cancellationToken)
    {
        var (mediaId, _, mediaType) = ParseId(id);
        if (mediaId.Length == 0)
        {
            return new LyricData();
        }

        var body = new JsonObject
        {
            ["track_id"] = mediaId,
            ["media_type"] = mediaType,
            ["queue_type"] = "search",
        }.ToJsonString();

        var root = await SodaClient
            .PostJsonAsync("/luna/pc/track_v2", null, body, LyricTimeout, cancellationToken)
            .ConfigureAwait(false);
        if (root is null || (root["status_code"]?.GetValue<int?>() ?? 0) != 0)
        {
            return new LyricData();
        }

        var lyric = root["lyric"];
        var (lrc, yrc) = SodaLyric.Convert(lyric?["content"]?.ToString(), lyric?["type"]?.ToString());
        return new LyricData { Lrc = lrc, Yrc = yrc };
    }

    public async Task<StreamResolution> ResolveStreamAsync(string id, string? quality, CancellationToken cancellationToken)
    {
        var (mediaId, vid, mediaType) = ParseId(id);
        if (mediaId.Length == 0)
        {
            return StreamResolution.NotPlayable("汽水音乐：曲目 id 无效");
        }

        var body = new JsonObject
        {
            ["vid"] = vid,
            ["media_id"] = mediaId,
            ["media_type"] = mediaType,
            ["queue_type"] = "search",
        }.ToJsonString();

        var root = await SodaClient
            .PostJsonAsync("/luna/pc/media-player", null, body, StreamTimeout, cancellationToken)
            .ConfigureAwait(false);
        if (root is null)
        {
            return StreamResolution.NotPlayable("汽水音乐：播放信息为空");
        }

        EnsureStatus(root, "media-player");

        var player = root["player_infos"]?[0] ?? root["data"]?["player_infos"]?[0];
        var playInfoUrl = player?["url_player_info"]?.ToString();
        if (string.IsNullOrWhiteSpace(playInfoUrl))
        {
            return StreamResolution.NotPlayable(DescribeBlock(root) ?? "汽水音乐：没有可用的播放地址");
        }

        // url_player_info 本身是已经签好名的完整 URL，按客户端原始行为：不加 Referer/Cookie。
        var playInfo = await GetPlayInfoAsync(playInfoUrl!, cancellationToken).ConfigureAwait(false);
        var list = playInfo?["Result"]?["Data"]?["PlayInfoList"] as JsonArray;
        if (list is null || list.Count == 0)
        {
            return StreamResolution.NotPlayable("汽水音乐：返回的播放列表为空");
        }

        var picked = PickPlayInfo(list, quality);
        if (picked is null)
        {
            return StreamResolution.NotPlayable("汽水音乐：没有匹配的音频档位");
        }

        var url = picked["MainPlayUrl"]?.ToString();
        if (string.IsNullOrWhiteSpace(url))
        {
            return StreamResolution.NotPlayable("汽水音乐：播放地址为空");
        }

        var encryption = picked["EncryptionMethod"]?.ToString();
        if (!string.IsNullOrWhiteSpace(encryption) && !string.Equals(encryption, "none", StringComparison.OrdinalIgnoreCase))
        {
            // spade_a 需要在客户端侧调原生 decodeSpade 解 decryption_key，本宿主暂未接入。
            return StreamResolution.NotPlayable("汽水音乐：该音频需要客户端解密（暂未接入）");
        }

        var format = picked["Format"]?.ToString() ?? string.Empty;
        var bitrate = picked["Bitrate"]?.GetValue<long?>() ?? 0;
        return StreamResolution.Playable(
            url!,
            headers: null,
            qualityLabel: QualityLabel(picked["Quality"]?.ToString()),
            bitrate: (int)Math.Clamp(bitrate, 0, int.MaxValue),
            format: format);
    }

    public Task<StreamResolution?> ResolveEncryptedStreamAsync(string id, string? quality, CancellationToken cancellationToken) =>
        Task.FromResult<StreamResolution?>(null);

    /// <summary>
    /// 取一份<b>可解密</b>的音频源：真实音频在 <c>player_infos[0].video_model</c>（JSON 字符串）的
    /// <c>video_list[]</c> 里，每档都带 <c>encrypt_info.{kid,encryption_method,spade_a}</c>；
    /// <c>spade_a</c> 过原生 <c>decodeSpade</c> 得到 16 字节 AES-128 key，配合 CENC 解 <c>mdat</c>
    /// （见 <see cref="SodaCenc"/>）。明文档（没有 <c>encrypt_info.encrypt</c>）时 <c>KeyHex</c> 为 null。
    /// </summary>
    internal async Task<SodaAudioSource?> ResolveAudioSourceAsync(string id, string? quality, CancellationToken cancellationToken)
    {
        var (mediaId, vid, mediaType) = ParseId(id);
        if (mediaId.Length == 0)
        {
            return null;
        }

        var body = new JsonObject
        {
            ["vid"] = vid,
            ["media_id"] = mediaId,
            ["media_type"] = mediaType,
            ["queue_type"] = "search",
        }.ToJsonString();

        var root = await SodaClient
            .PostJsonAsync("/luna/pc/media-player", null, body, StreamTimeout, cancellationToken)
            .ConfigureAwait(false);
        if (root is null)
        {
            return null;
        }

        EnsureStatus(root, "media-player");

        var player = root["player_infos"]?[0] ?? root["data"]?["player_infos"]?[0];
        var modelText = player?["video_model"]?.ToString();
        if (string.IsNullOrWhiteSpace(modelText))
        {
            return null;
        }

        JsonNode? model;
        try
        {
            model = JsonNode.Parse(modelText!);
        }
        catch (System.Text.Json.JsonException)
        {
            return null;
        }

        if (model?["video_list"] is not JsonArray list || list.Count == 0)
        {
            return null;
        }

        var gear = PickGear(list, quality);
        if (gear is null)
        {
            return null;
        }

        var url = gear["main_url"]?.ToString();
        if (string.IsNullOrWhiteSpace(url))
        {
            url = gear["backup_url"]?.ToString();
        }

        if (string.IsNullOrWhiteSpace(url))
        {
            return null;
        }

        var encrypt = gear["encrypt_info"];
        string? keyHex = null;
        if (encrypt?["encrypt"]?.GetValue<bool?>() == true)
        {
            var spade = encrypt["spade_a"]?.ToString();
            if (string.IsNullOrWhiteSpace(spade))
            {
                OnlineHttp.Warn($"soda stream: gear {gear["video_meta"]?["quality"]} 有加密标记但没有 spade_a");
                return null;
            }

            keyHex = await SodaSigner.DecodeSpadeAsync(spade!, cancellationToken).ConfigureAwait(false);
            if (string.IsNullOrEmpty(keyHex))
            {
                OnlineHttp.Warn("soda stream: decodeSpade 没有返回密钥");
                return null;
            }
        }

        return new SodaAudioSource(url!, keyHex, gear["video_meta"]?["quality"]?.ToString() ?? string.Empty);
    }

    /// <summary>档位优先级：无损请求优先真无损，其余按「高 → 极高 → 中」退让，最后兜底最高码率。</summary>
    private static JsonNode? PickGear(JsonArray list, string? quality)
    {
        string[] preferred = quality?.ToLowerInvariant() switch
        {
            "lossless" => ["lossless", "hi_res", "highest", "higher", "medium"],
            "high" => ["higher", "highest", "hi_res", "medium", "lossless"],
            _ => ["medium", "higher", "highest", "hi_res", "lossless"],
        };

        foreach (var wanted in preferred)
        {
            var match = list.FirstOrDefault(node =>
                string.Equals(node?["video_meta"]?["quality"]?.ToString(), wanted, StringComparison.OrdinalIgnoreCase));
            if (match is not null)
            {
                return match;
            }
        }

        return list
            .OrderByDescending(node => node?["video_meta"]?["bitrate"]?.GetValue<long?>() ?? 0)
            .FirstOrDefault();
    }

    private static async Task<JsonNode?> GetPlayInfoAsync(string url, CancellationToken cancellationToken)
    {
        using var request = new HttpRequestMessage(HttpMethod.Get, url);
        request.Headers.TryAddWithoutValidation("accept", "*/*");
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        timeout.CancelAfter(StreamTimeout);
        using var response = await OnlineHttp.Client
            .SendAsync(request, HttpCompletionOption.ResponseContentRead, timeout.Token)
            .ConfigureAwait(false);
        var text = await response.Content.ReadAsStringAsync(timeout.Token).ConfigureAwait(false);
        return string.IsNullOrWhiteSpace(text) ? null : JsonNode.Parse(text);
    }

    private static JsonNode? PickPlayInfo(JsonArray list, string? quality)
    {
        var preferred = quality?.ToLowerInvariant() switch
        {
            "standard" => "medium",
            "high" => "higher",
            "lossless" => "lossless",
            "hires" => "hi_res",
            _ => null,
        };

        if (preferred is not null)
        {
            var match = list.FirstOrDefault(node =>
                string.Equals(node?["Quality"]?.ToString(), preferred, StringComparison.OrdinalIgnoreCase));
            if (match is not null)
            {
                return match;
            }
        }

        return list
            .OrderByDescending(node => node?["Bitrate"]?.GetValue<long?>() ?? 0)
            .FirstOrDefault();
    }

    private static string QualityLabel(string? quality) => quality?.ToLowerInvariant() switch
    {
        "medium" => "标准",
        "higher" => "高",
        "highest" => "极高",
        "lossless" => "无损",
        "hi_res" => "Hi-Res",
        null or "" => string.Empty,
        _ => quality!,
    };

    /// <summary>推荐歌单卡片（发现页/首页用）。</summary>
    internal sealed record SodaPlaylistCard(string Id, string Title, string Description, string Cover, long Count = 0);

    /// <summary>
    /// 推荐歌单：`POST /luna/pc/discover/mix`（匿名可用，实测 10 个 block，每块一个 playlist）。
    /// 卡片字段来自 `resources[].style`（`title`/`desc`/`cover_url`），id 是 `resource_id`。
    /// </summary>
    internal async Task<List<SodaPlaylistCard>> GetRecommendPlaylistsAsync(int limit, CancellationToken cancellationToken)
    {
        var root = await SodaClient
            .PostJsonAsync("/luna/pc/discover/mix", null, "{}", PlaylistTimeout, cancellationToken)
            .ConfigureAwait(false);
        if (root is null)
        {
            return [];
        }

        EnsureStatus(root, "discover");

        var blocks = root["inner_block"] as JsonArray ?? root["blocks"] as JsonArray;
        if (blocks is null)
        {
            return [];
        }

        var cards = new List<SodaPlaylistCard>();
        foreach (var block in blocks)
        {
            foreach (var resource in block?["resources"] as JsonArray ?? [])
            {
                if (cards.Count >= limit)
                {
                    return cards;
                }

                if (!string.Equals(resource?["type"]?.ToString(), "playlist", StringComparison.Ordinal))
                {
                    continue;
                }

                var id = resource?["resource_id"]?.ToString();
                if (string.IsNullOrEmpty(id))
                {
                    continue;
                }

                var style = resource!["style"];
                cards.Add(new SodaPlaylistCard(
                    id,
                    style?["title"]?.ToString() ?? string.Empty,
                    style?["desc"]?.ToString() ?? string.Empty,
                    ResolveCoverUrl(style?["cover_url"])));
            }
        }

        return cards;
    }

    /// <summary>
    /// 歌单详情：`GET /luna/pc/playlist/detail?playlist_id=&amp;cursor=&amp;count=&amp;session_id=&amp;reverse=false&amp;ab_param=`。
    /// 匿名可用；曲目在 `media_resources[].entity.track_wrapper.track`，分页用 `next_cursor`/`has_more`。
    /// 没有歌单（或 id 是电台）时上游回 `status_code=1000005 ERR_RESOURCE_NOT_FOUND`，这里返回空。
    /// </summary>
    internal async Task<(SodaPlaylistCard Card, List<OnlineTrack> Tracks, bool HasMore, string NextCursor)>
        GetPlaylistAsync(string playlistId, string cursor, int count, CancellationToken cancellationToken)
    {
        var empty = (new SodaPlaylistCard(playlistId, string.Empty, string.Empty, string.Empty), new List<OnlineTrack>(), false, string.Empty);
        if (string.IsNullOrEmpty(playlistId))
        {
            return empty;
        }

        var extra = new[]
        {
            new KeyValuePair<string, string>("playlist_id", playlistId),
            new KeyValuePair<string, string>("cursor", cursor ?? string.Empty),
            new KeyValuePair<string, string>("count", Math.Clamp(count, 1, 100).ToString(System.Globalization.CultureInfo.InvariantCulture)),
            new KeyValuePair<string, string>("session_id", string.Empty),
            new KeyValuePair<string, string>("reverse", "false"),
            new KeyValuePair<string, string>("ab_param", string.Empty),
        };

        var root = await SodaClient
            .GetJsonAsync("/luna/pc/playlist/detail", extra, PlaylistTimeout, cancellationToken)
            .ConfigureAwait(false);
        if (root is null)
        {
            return empty;
        }

        EnsureStatus(root, "playlist-detail");

        var playlist = root["playlist"];
        var card = new SodaPlaylistCard(
            playlist?["id"]?.ToString() ?? playlistId,
            playlist?["title"]?.ToString() ?? string.Empty,
            playlist?["desc"]?.ToString() ?? string.Empty,
            ResolveCoverUrl(playlist?["url_cover"]),
            playlist?["count_tracks"]?.GetValue<long?>() ?? 0);

        var tracks = new List<OnlineTrack>();
        foreach (var resource in root["media_resources"] as JsonArray ?? [])
        {
            var track = resource?["entity"]?["track_wrapper"]?["track"];
            var mapped = MapTrack(track);
            if (mapped is not null)
            {
                tracks.Add(mapped);
            }
        }

        var hasMore = root["has_more"]?.GetValue<bool?>() ?? false;
        var nextCursor = root["next_cursor"]?.ToString() ?? string.Empty;
        return (card, tracks, hasMore, nextCursor);
    }

    /// <summary>
    /// 汽水封面三种形态：纯 URL 字符串、<c>{"url":"…"}</c>、以及模板对象
    /// <c>{"uri":"ies-music/…","urls":["https://p3-luna.douyinpic.com/img/"],"template_prefix":"tplv-…"}</c>。
    /// 模板对象必须拼成 <c>urls[0] + uri + "~" + template_prefix + "-resize:400:400.webp"</c> 才可访问
    /// （实测裸 <c>urls[0]</c> 与不带 resize 后缀都是 400，带 resize 才是 200 image/webp）。
    /// 库里的 <c>my-*</c> 卡片也复用此方法，别各写一套。
    /// </summary>
    internal static string ResolveCoverUrl(JsonNode? cover)
    {
        if (cover is null)
        {
            return string.Empty;
        }

        if (cover is JsonValue value)
        {
            return value.TryGetValue<string>(out var text) ? text ?? string.Empty : string.Empty;
        }

        var uri = cover["uri"]?.ToString();
        var baseUrl = (cover["urls"] as JsonArray)?.FirstOrDefault()?.ToString();
        if (!string.IsNullOrEmpty(uri) && !string.IsNullOrEmpty(baseUrl))
        {
            var prefix = cover["template_prefix"]?.ToString();
            return string.IsNullOrEmpty(prefix)
                ? baseUrl + uri
                : $"{baseUrl}{uri}~{prefix}-resize:400:400.webp";
        }

        return cover["url"]?.ToString() ?? string.Empty;
    }

    private static void EnsureStatus(JsonNode root, string step)
    {
        var code = root["status_code"]?.GetValue<int?>() ?? 0;
        if (code == 0)
        {
            return;
        }

        var message = root["status_info"]?["status_msg"]?.ToString() ?? string.Empty;
        throw new OnlineUpstreamException($"汽水音乐 {step} 失败：{code} {message}".Trim(), code);
    }

    private static string? DescribeBlock(JsonNode root)
    {
        var message = root["status_info"]?["status_msg"]?.ToString();
        return string.IsNullOrWhiteSpace(message) ? null : $"汽水音乐：{message}";
    }
}

/// <summary>一档可下载的音频：CDN 直链 + （加密时）16 字节 AES-128 key 的 hex；<c>Quality</c> 只用于日志/命名。</summary>
internal sealed record SodaAudioSource(string Url, string? KeyHex, string Quality);
