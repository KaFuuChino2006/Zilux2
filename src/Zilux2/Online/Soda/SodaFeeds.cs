using System.IO;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.Json.Serialization;

namespace Zilux2.Online.Soda;

internal sealed partial class SodaProvider
{
    internal sealed record Scene(
        [property: JsonPropertyName("id")] string Id,
        [property: JsonPropertyName("title")] string Title,
        [property: JsonPropertyName("cover")] string Cover);

    internal static async Task<List<Scene>> ScenesAsync(CancellationToken token)
    {
        var root = await SodaClient.PostJsonAsync("/luna/pc/discover", null,
            """{"first_request":true,"pc_new_discover_request":true}""", PlaylistTimeout, token).ConfigureAwait(false);
        if (root is null) throw new OnlineUpstreamException("汽水听歌模式暂不可用",502);
        EnsureStatus(root, "discover");
        var scenes = new List<Scene>();
        foreach (var block in root["blocks"] as JsonArray ?? [])
        foreach (var entry in block?["inner_block"] as JsonArray ?? [])
        {
            if (entry?["type"]?.ToString() != "discover_radio") continue;
            var resource = (entry["resources"] as JsonArray)?.FirstOrDefault();
            var id = resource?["resource_id"]?.ToString();
            var title = entry["title"]?.ToString();
            if (string.IsNullOrWhiteSpace(title) || string.IsNullOrEmpty(id) || !id.All(char.IsAsciiDigit)) continue;
            var cover = (resource?["style"]?["cover_url_list"] as JsonArray)?.FirstOrDefault();
            scenes.Add(new Scene(id,title,ResolveCoverUrl(cover)));
        }
        return scenes.DistinctBy(item => item.Id).ToList();
    }

    internal static async Task<List<OnlineTrack>> ListenAsync(string radio, bool first, CancellationToken token)
    {
        var mix = radio == "mix";
        var body = mix ? new JsonObject { ["is_first_request"] = first } : new JsonObject { ["radio_id"] = radio };
        var root = await SodaClient.PostJsonAsync(mix ? "/luna/pc/feed/song-tab" : "/luna/pc/feed/radio/tracks",
            null, body.ToJsonString(), PlaylistTimeout, token).ConfigureAwait(false);
        if (root is null) throw new OnlineUpstreamException("汽水推荐暂不可用",502);
        EnsureStatus(root,"feed");
        var tracks = new List<OnlineTrack>();
        foreach (var item in root["items"] as JsonArray ?? [])
        {
            if (item?["type"]?.ToString() != "track") continue;
            if (MapTrack(item["entity"]?["track_wrapper"]?["track"]) is { } track) tracks.Add(track);
        }
        return tracks.DistinctBy(t=>t.Id).ToList();
    }

    // The PC song feed is continuous. Freeze a local selection for each account and local calendar day.
    private static readonly SemaphoreSlim DailyLock = new(1,1);
    private static (string Key,List<OnlineTrack> Tracks)? dailyCache;
    internal static async Task<List<OnlineTrack>> DailyAsync(string? userId,int limit,CancellationToken token)
    {
        if (string.IsNullOrWhiteSpace(userId)) throw new OnlineUpstreamException("汽水账号资料尚未就绪",503);
        var user = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(userId)));
        var key = user + DateTime.Now.ToString("yyyyMMdd",System.Globalization.CultureInfo.InvariantCulture);
        await DailyLock.WaitAsync(token).ConfigureAwait(false);
        try
        {
            if (dailyCache is { } cached && cached.Key == key) return cached.Tracks.Take(limit).ToList();
            var file = Path.Combine(Path.GetDirectoryName(SodaSession.StorePath)!, "soda-daily-"+user+".json");
            List<OnlineTrack> tracks = [];
            try
            {
                if (File.Exists(file))
                {
                    var saved = JsonNode.Parse(await File.ReadAllTextAsync(file,token).ConfigureAwait(false)) as JsonObject;
                    if (saved?["key"]?.ToString()==key && saved["tracks"]?.Deserialize<List<OnlineTrack>>() is { Count: > 0 } list)
                    {
                        dailyCache = (key,list);
                        return list.Take(limit).ToList();
                    }
                }
            }
            catch (Exception e) when (e is IOException or UnauthorizedAccessException or JsonException) { }
            var seen = new HashSet<string>();
            using var deadline = CancellationTokenSource.CreateLinkedTokenSource(token);
            deadline.CancelAfter(TimeSpan.FromSeconds(9));
            for (var i=0;i<5 && tracks.Count<18;i++)
            {
                try
                {
                    var batch = await ListenAsync("mix",i==0,deadline.Token).ConfigureAwait(false);
                    if (batch.Count == 0) break;
                    tracks.AddRange(batch.Where(t=>seen.Add(t.Id)).Take(18-tracks.Count));
                }
                catch (Exception e) when (!token.IsCancellationRequested && (e is OnlineUpstreamException or OperationCanceledException) && tracks.Count>0) { break; }
            }
            if (tracks.Count==0) return tracks;
            dailyCache = (key,tracks);
            try
            {
                var temp = file + ".tmp";
                await File.WriteAllTextAsync(temp,JsonSerializer.Serialize(new { key, tracks }),token).ConfigureAwait(false);
                File.Move(temp,file,true);
            }
            catch (Exception e) when (e is IOException or UnauthorizedAccessException) { OnlineHttp.Warn("soda: daily cache unavailable"); }
            return tracks.Take(limit).ToList();
        }
        finally { DailyLock.Release(); }
    }
}
