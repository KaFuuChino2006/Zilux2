using System.IO;
using System.Net.Http;
using System.Security.Cryptography;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace Zilux2;

internal sealed record MarketPlugin(
    string Id, string Version, string Name, string Author, string Description, int ApiVersion,
    string Download, string Sha256, long? Size = null, string? License = null, string? Homepage = null,
    string[]? Permissions = null, string[]? Contributions = null, string[]? Tags = null)
{
    public bool CanInstall => ApiVersion == 1 && PluginDependencyRules.TryParseVersion(Version, out _);
}

internal sealed record MarketIndex(string? UpdatedAt, List<MarketPlugin> Plugins, int Skipped);

// Only the desktop host chooses URLs and digests. The UI refers back to a specific
// version in the last successfully fetched index, including after a failed refresh.
internal sealed class PluginMarket(HttpClient? client = null)
{
    internal const string Repo = "KaFuuChino2006/zilux2-plugins";
    private const string Raw = $"https://raw.githubusercontent.com/{Repo}/main/";
    private const string OfficialPackagesPrefix = Raw + "packages/";
    private const int PackageLimit = 20 * 1024 * 1024;
    // 商店同时收录随程序分发的官方插件与第三方沙箱插件。官方命名空间只接受
    // 官方商店仓库 packages/ 下、文件名与 id@version 精确对应的包；其余一律留在沙箱。
    private static readonly string[] OfficialMarketPrefixes =
    [
        "zilux2.lyric.effect.", "zilux2.platform.", "zilux2.home.",
        "zilux2.desktop.capsule", "zilux2.airplay", "zilux2.remote", "zilux2.wallpaper",
    ];
    private static readonly HttpClient Http = new(new HttpClientHandler
    {
        AllowAutoRedirect = false, UseCookies = false
    });
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web)
    {
        RespectNullableAnnotations = true, RespectRequiredConstructorParameters = true
    };
    private MarketIndex? _index;

    public async Task<MarketIndex> RefreshAsync(CancellationToken token)
    {
        var bytes = await FetchAsync(Raw + "index.json", 4 * 1024 * 1024, null, token);
        return _index = Parse(bytes);
    }

    internal static MarketIndex Parse(byte[] bytes)
    {
        using var doc = JsonDocument.Parse(bytes);
        var root = doc.RootElement;
        if (root.ValueKind != JsonValueKind.Object || !root.TryGetProperty("schemaVersion", out var schema)
            || schema.ValueKind != JsonValueKind.Number || !schema.TryGetInt32(out var version) || version != 1
            || !root.TryGetProperty("plugins", out var items) || items.ValueKind != JsonValueKind.Array
            || items.GetArrayLength() > 2000)
            throw new InvalidDataException("不支持的插件市场索引格式。");

        var plugins = new List<MarketPlugin>();
        var ids = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var element in items.EnumerateArray())
        {
            MarketPlugin? item;
            try { item = element.Deserialize<MarketPlugin>(Json); }
            catch (JsonException) { continue; }
            if (item is null || !Regex.IsMatch(item.Id, @"\A[a-z0-9][a-z0-9._-]{0,47}\z")
                || item.Id.EndsWith('.') || item.Id.Contains("..")
                || !Regex.IsMatch(item.Version, @"\A[0-9][0-9A-Za-z.+-]{0,31}\z") || item.Version.EndsWith('.')
                || item.Name.Length is 0 or > 120 || item.Author.Length is 0 or > 80 || item.Description.Length > 2000
                || item.Size is <= 0 or > PackageLimit || !Regex.IsMatch(item.Sha256, @"\A[a-f0-9]{64}\z")
                || !Uri.TryCreate(item.Download, UriKind.Absolute, out var url) || !Allowed(url)
                || !ValidLabels(item.Permissions) || !ValidLabels(item.Contributions) || !ValidLabels(item.Tags)
                || (item.Id.StartsWith("zilux2.", StringComparison.OrdinalIgnoreCase) && !IsOfficialPackage(item))
                || !ids.Add(item.Id)) continue;
            plugins.Add(item with { Permissions = item.Permissions ?? [], Contributions = item.Contributions ?? [], Tags = item.Tags ?? [] });
        }
        if (plugins.Count == 0 && items.GetArrayLength() > 0)
            throw new InvalidDataException("索引中没有有效的 GitHub 插件包。");
        return new(root.TryGetProperty("updatedAt", out var date) && date.ValueKind == JsonValueKind.String
            ? date.GetString() : null, plugins, items.GetArrayLength() - plugins.Count);
    }

    private static bool ValidLabels(string[]? values) =>
        values == null || (values.Length <= 40 && values.All(s => s is { Length: > 0 and <= 80 }));

    internal static string OfficialDownload(string id, string version) => $"{OfficialPackagesPrefix}{id}-{version}.zplug";

    /// <summary>官方商店条目：受信任的官方 id 且下载地址只能是官方仓库同名版本包。</summary>
    internal static bool IsOfficialPackage(MarketPlugin item)
    {
        if (!OfficialMarketPrefixes.Any(prefix => item.Id.Equals(prefix, StringComparison.Ordinal)
            || (prefix.EndsWith('.') && item.Id.StartsWith(prefix, StringComparison.Ordinal)))) return false;
        return string.Equals(item.Download, OfficialDownload(item.Id, item.Version), StringComparison.Ordinal);
    }

    public MarketPlugin Resolve(string id, string version, string digest) =>
        _index?.Plugins.Find(p => p.Id == id && p.Version == version && p.Sha256 == digest)
        ?? throw new InvalidDataException("市场条目已变化，请刷新后重新确认。");

    public async Task<byte[]> DownloadAsync(MarketPlugin item, Action<long, long>? progress, CancellationToken token)
    {
        var bytes = await FetchAsync(item.Download, (int)(item.Size ?? PackageLimit), progress, token);
        if (item.Size is long size && size != bytes.Length)
            throw new InvalidDataException("下载的文件大小与索引不一致。");
        if (Convert.ToHexStringLower(SHA256.HashData(bytes)) != item.Sha256)
            throw new InvalidDataException("SHA-256 校验失败，已丢弃下载的文件。");
        return bytes;
    }

    private static bool Allowed(Uri uri) =>
        uri.Scheme == Uri.UriSchemeHttps && uri.IsDefaultPort && uri.UserInfo.Length == 0 &&
        uri.IdnHost is "raw.githubusercontent.com" or "github.com" or "api.github.com"
            or "release-assets.githubusercontent.com" or "objects.githubusercontent.com";

    private async Task<byte[]> FetchAsync(string url, int limit, Action<long, long>? progress, CancellationToken token)
    {
        // GitHub Raw may be unreachable even when the Contents API is working.
        using var attempt = CancellationTokenSource.CreateLinkedTokenSource(token);
        attempt.CancelAfter(TimeSpan.FromSeconds(progress == null ? 9 : 45));
        try { return await ReadAsync(new Uri(url), limit, progress, attempt.Token); }
        catch (Exception ex) when (!token.IsCancellationRequested && url.StartsWith(Raw, StringComparison.Ordinal)
            && ex is HttpRequestException or OperationCanceledException or IOException)
        {
            return await ReadAsync(new Uri($"https://api.github.com/repos/{Repo}/contents/{url[Raw.Length..]}?ref=main"),
                limit, progress, token);
        }
    }

    private async Task<byte[]> ReadAsync(Uri url, int limit, Action<long, long>? progress, CancellationToken token)
    {
        for (var hop = 0; hop <= 4 && Allowed(url); hop++)
        {
            using var request = new HttpRequestMessage(HttpMethod.Get, url);
            request.Headers.UserAgent.ParseAdd("Zilux2-PluginMarket/1.0");
            if (url.IdnHost == "api.github.com") request.Headers.Accept.ParseAdd("application/vnd.github.raw+json");
            using var response = await (client ?? Http).SendAsync(request, HttpCompletionOption.ResponseHeadersRead, token);
            if ((int)response.StatusCode is >= 300 and < 400 && response.Headers.Location is { } next)
            {
                url = new Uri(url, next);
                continue;
            }
            response.EnsureSuccessStatusCode();
            var length = response.Content.Headers.ContentLength;
            if (length > limit) throw new InvalidDataException("下载文件超出大小限制。");
            await using var stream = await response.Content.ReadAsStreamAsync(token);
            using var buffer = new MemoryStream();
            var block = new byte[65536];
            long lastUpdate = 0;
            int count;
            while ((count = await stream.ReadAsync(block, token)) > 0)
            {
                if (buffer.Length + count > limit) throw new InvalidDataException("下载文件超出大小限制。");
                buffer.Write(block, 0, count);
                if (Environment.TickCount64 - lastUpdate >= 150 || buffer.Length == length)
                {
                    progress?.Invoke(buffer.Length, length ?? 0);
                    lastUpdate = Environment.TickCount64;
                }
            }
            return buffer.ToArray();
        }
        throw new InvalidDataException("下载地址不是支持的 GitHub 地址，或重定向次数过多。");
    }
}
