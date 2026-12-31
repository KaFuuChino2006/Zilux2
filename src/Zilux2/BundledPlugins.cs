using System.IO;
using System.IO.Compression;
using System.Text.Json;

namespace Zilux2;

/// <summary>
/// 随程序分发的官方插件（平台登录/API 插件、首页磁贴内容插件等）。
/// 启动时把可执行文件旁 plugins\*.zplug 安装到用户插件目录 HostFolders.Root\plugins\&lt;id&gt;\&lt;version&gt;\；
/// 已安装同 id 同版本则跳过，升级版本时安装新版本（目录扫描按最新时间取用）。
/// 带 dependencies 的插件按依赖多轮拓扑安装：先装无依赖的平台插件，再装依赖它的内容插件。
/// 用户在界面里明确卸载过的插件会记在安装目录的 .plugin-state.json 里，后续启动不再自动装回；
/// 重新手动导入同一个插件包即视为恢复（导入成功时清除卸载标记）。
/// </summary>
internal static class BundledPlugins
{
    private static readonly object Sync = new();
    private static readonly string[] SupersededHomeTilePlugins =
    [
        "zilux2.home.kugou.daily", "zilux2.home.kugou.liked", "zilux2.home.kugou.playlists", "zilux2.home.kugou.recent",
        "zilux2.home.local.recent",
        "zilux2.home.netease.daily", "zilux2.home.netease.liked", "zilux2.home.netease.playlists", "zilux2.home.netease.recent",
        "zilux2.home.qq.daily", "zilux2.home.qq.guess", "zilux2.home.qq.liked", "zilux2.home.qq.playlists",
        "zilux2.home.soda.daily", "zilux2.home.soda.liked", "zilux2.home.soda.playlists",
    ];

    // 旧版独立「桌面壁纸」插件已并入 zilux2.wallpaper（feature.wallpaper + wallpaper.desktop 同一包）；
    // 启动时清掉旧 id 的已安装目录，避免与新版并存时贡献点冲突。
    private static readonly string[] SupersededFeaturePlugins = ["zilux2.wallpaper.desktop"];

    private sealed record Identity(
        string? Id, string? Version, Dictionary<string, string> Dependencies, string? Name = null,
        string? Entry = null, string? WebEntry = null);
    internal sealed record Bundle(string Id, string Version, string Name, string Path);

    // The WebView can select a package by identity, never by a path or a trust flag.
    internal static IReadOnlyList<Bundle> ListBundles(string? sourceDirectory = null)
    {
        var source = sourceDirectory ?? Path.Combine(AppContext.BaseDirectory, "plugins");
        var result = new Dictionary<string, Bundle>(StringComparer.OrdinalIgnoreCase);
        if (!Directory.Exists(source)) return [];
        foreach (var path in Directory.EnumerateFiles(source, "*.zplug"))
        {
            try
            {
                var identity = ReadIdentity(path);
                if (identity.Id is not { } id || !id.StartsWith("zilux2.", StringComparison.OrdinalIgnoreCase)
                    || SupersededHomeTilePlugins.Contains(id, StringComparer.OrdinalIgnoreCase)
                    || SupersededFeaturePlugins.Contains(id, StringComparer.OrdinalIgnoreCase)
                    || identity.Version is not { } version || !PluginDependencyRules.TryParseVersion(version, out _)) continue;
                if (!result.TryGetValue(id, out var other) || PluginDependencyRules.Satisfies(version, ">" + other.Version))
                    result[id] = new Bundle(id, version, identity.Name ?? id, path);
            }
            catch (Exception ex) { HostLog.Warn($"Cannot read bundled plugin {Path.GetFileName(path)}: {ex.Message}"); }
        }
        return result.Values.OrderBy(item => item.Name).ToList();
    }

    internal static string Restore(PluginCatalogService catalog, string id, string version, string? sourceDirectory = null)
    {
        var bundle = ListBundles(sourceDirectory).FirstOrDefault(b => b.Id == id && b.Version == version);
        if (bundle == null || catalog.GetInstalledPlugins().Any(p => p.Id.Equals(id, StringComparison.OrdinalIgnoreCase)))
            return catalog.BuildResultJson("import", false, "内置包不存在或已经安装，请刷新插件列表。");
        return catalog.ImportPackage(bundle.Path, bundled: true);
    }

    public static void EnsureInstalled(PluginCatalogService catalog, string? sourceDirectory = null)
    {
        lock (Sync)
        {
            try
            {
                var source = sourceDirectory ?? Path.Combine(AppContext.BaseDirectory, "plugins");
                if (!Directory.Exists(source)) return;
                // 2.0.0 起首页模块改为「每张卡片一个独立插件」；移除旧版 16 个平台拆分卡片，
                // 不记入 removed，确保升级后插件列表与首页都只出现当前内容模型。
                foreach (var obsolete in SupersededHomeTilePlugins.Concat(SupersededFeaturePlugins))
                {
                    catalog.RemoveSupersededBundledPackage(obsolete);
                }
                var removed = catalog.GetRemovedPluginIds().ToHashSet(StringComparer.OrdinalIgnoreCase);
                var present = catalog.GetInstalledPlugins()
                    .Select(item => item.Id + "@" + item.Version)
                    .ToHashSet(StringComparer.OrdinalIgnoreCase);
                var pending = new List<(string Path, Identity Identity)>();
                foreach (var archive in Directory.EnumerateFiles(source, "*.zplug").OrderBy(item => item, StringComparer.OrdinalIgnoreCase))
                {
                    try
                    {
                        var identity = ReadIdentity(archive);
                        if (string.IsNullOrWhiteSpace(identity.Id) || string.IsNullOrWhiteSpace(identity.Version)) continue;
                        if (removed.Contains(identity.Id))
                        {
                            HostLog.Info($"bundled plugin skipped (removed by user) id={identity.Id}");
                            continue;
                        }
                        var identityKey = identity.Id + "@" + identity.Version;
                        if (present.Contains(identityKey))
                        {
                            // 同 id 同版本已安装：内置入口文件（entry / webEntry）内容变了就静默重装这一版本。
                            // 开发构建 / 重新打包会让入口 chunk 引用的带哈希分块换名，旧安装目录若继续沿用同版本号
                            // 会加载失败（歌词效果、功能插件等整片消失）；这里按内容而不是版本号判断是否要刷新。
                            if (!BundleMatchesInstalled(catalog, archive, identity)
                                && catalog.RemoveInstalledVersionQuiet(identity.Id!, identity.Version!))
                            {
                                HostLog.Info($"bundled plugin refresh id={identity.Id} version={identity.Version} reason=entry-changed");
                                present.Remove(identityKey);
                                pending.Add((archive, identity));
                            }
                            continue;
                        }
                        pending.Add((archive, identity));
                    }
                    catch (Exception exception)
                    {
                        HostLog.Warn($"bundled plugin skipped {Path.GetFileName(archive)}: {exception.Message}");
                    }
                }

                while (pending.Count > 0)
                {
                    var progressed = false;
                    foreach (var item in pending.ToList())
                    {
                        var id = item.Identity.Id!;
                        var version = item.Identity.Version!;
                        var dependencies = item.Identity.Dependencies;
                        var infos = catalog.GetInstalledPlugins().Select(plugin => plugin.ToDependencyInfo()).ToList();
                        var waitingOnPending = dependencies.Any(pair =>
                            !infos.Any(plugin => string.Equals(plugin.Id, pair.Key, StringComparison.OrdinalIgnoreCase)
                                && PluginDependencyRules.Satisfies(plugin.Version, pair.Value))
                            && pending.Any(other => !string.Equals(other.Path, item.Path, StringComparison.Ordinal)
                                && string.Equals(other.Identity.Id, pair.Key, StringComparison.OrdinalIgnoreCase)));
                        if (waitingOnPending) continue;

                        pending.Remove(item);
                        var dependencyError = PluginDependencyRules.CheckInstallable(id, version, dependencies, infos);
                        if (dependencyError is not null)
                        {
                            HostLog.Warn($"bundled plugin skipped {Path.GetFileName(item.Path)}: {dependencyError}");
                            continue;
                        }
                        try
                        {
                            // 只有随程序分发的内置包才带 bundled=true 标记，从而进入受信任的官方运行时；
                            // 用户通过 WebViewHost 导入的包默认 sandboxed，不能通过自报 official 字段取得信任。
                            var result = catalog.ImportPackage(item.Path, bundled: true);
                            if (IsImportSnapshot(result))
                            {
                                progressed = true;
                                HostLog.Info($"bundled plugin installed id={id} version={version}");
                            }
                            else
                            {
                                HostLog.Warn($"bundled plugin skipped {Path.GetFileName(item.Path)}: {result}");
                            }
                        }
                        catch (Exception exception)
                        {
                            HostLog.Warn($"bundled plugin skipped {Path.GetFileName(item.Path)}: {exception.Message}");
                        }
                    }
                    if (!progressed) break;
                }
                if (pending.Count > 0)
                {
                    HostLog.Warn("bundled plugins left uninstalled (unresolved dependencies): "
                        + string.Join(", ", pending.Select(item => item.Identity.Id + "@" + item.Identity.Version)));
                }
            }
            catch (Exception exception)
            {
                HostLog.Warn("bundled plugins scan failed: " + exception.Message);
            }
        }
    }

    /// <summary>内置包与已安装版本的关键入口文件是否逐字节一致（entry，以及可选的 webEntry）。</summary>
    private static bool BundleMatchesInstalled(PluginCatalogService catalog, string archivePath, Identity identity)
    {
        if (identity.Id is null || identity.Version is null) return true;
        var directory = catalog.GetInstalledVersionDirectory(identity.Id, identity.Version);
        if (directory is null) return false;
        var targets = new List<string>();
        if (!string.IsNullOrWhiteSpace(identity.Entry)) targets.Add(identity.Entry!);
        if (!string.IsNullOrWhiteSpace(identity.WebEntry)) targets.Add(identity.WebEntry!);
        if (targets.Count == 0) return true;
        try
        {
            var directoryFull = Path.GetFullPath(directory);
            var directoryPrefix = directoryFull.EndsWith(Path.DirectorySeparatorChar) ? directoryFull : directoryFull + Path.DirectorySeparatorChar;
            using var archive = ZipFile.OpenRead(archivePath);
            foreach (var target in targets)
            {
                var normalized = target.Replace('\\', '/').TrimStart('/');
                ZipArchiveEntry? entry = null;
                foreach (var candidate in archive.Entries)
                {
                    if (string.Equals(candidate.FullName.Replace('\\', '/').TrimStart('/'), normalized, StringComparison.OrdinalIgnoreCase))
                    {
                        entry = candidate;
                        break;
                    }
                }
                if (entry is null) return true; // 清单指向的文件不在包里：交给导入校验报错
                var installedPath = Path.GetFullPath(Path.Combine(directoryFull, normalized.Replace('/', Path.DirectorySeparatorChar)));
                if (!installedPath.StartsWith(directoryPrefix, StringComparison.OrdinalIgnoreCase)) return true;
                if (!File.Exists(installedPath)) return false;
                var installedBytes = File.ReadAllBytes(installedPath);
                if (entry.Length <= 0 || entry.Length > 32L * 1024 * 1024 || installedBytes.Length != entry.Length) return false;
                var buffer = new byte[(int)entry.Length];
                using var stream = entry.Open();
                stream.ReadExactly(buffer);
                if (!buffer.AsSpan().SequenceEqual(installedBytes)) return false;
            }
            return true;
        }
        catch (Exception exception)
        {
            HostLog.Warn($"bundled plugin compare failed id={identity.Id}: {exception.Message}");
            return true; // 对比失败不阻断既有安装
        }
    }

    private static bool IsImportSnapshot(string json)
    {
        try
        {
            using var document = JsonDocument.Parse(json);
            return document.RootElement.TryGetProperty("event", out var eventElement)
                && eventElement.ValueKind == JsonValueKind.String
                && string.Equals(eventElement.GetString(), "snapshot", StringComparison.Ordinal);
        }
        catch (JsonException)
        {
            return false;
        }
    }

    private static Identity ReadIdentity(string archivePath)
    {
        using var archive = ZipFile.OpenRead(archivePath);
        ZipArchiveEntry? manifest = null;
        foreach (var entry in archive.Entries)
        {
            var name = entry.FullName.Replace('\\', '/').TrimStart('/');
            if (string.Equals(name, "plugin.json", StringComparison.OrdinalIgnoreCase) ||
                string.Equals(name, "manifest.json", StringComparison.OrdinalIgnoreCase))
            {
                manifest = entry;
                break;
            }
        }

        if (manifest is null)
        {
            foreach (var entry in archive.Entries)
            {
                var name = entry.FullName.Replace('\\', '/').TrimStart('/');
                var parts = name.Split('/');
                if (parts.Length == 2 &&
                    (string.Equals(parts[1], "plugin.json", StringComparison.OrdinalIgnoreCase) ||
                     string.Equals(parts[1], "manifest.json", StringComparison.OrdinalIgnoreCase)))
                {
                    manifest = entry;
                    break;
                }
            }
        }

        if (manifest is null) return new Identity(null, null, new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase));
        using var stream = manifest.Open();
        using var document = JsonDocument.Parse(stream);
        var root = document.RootElement;
        var id = root.TryGetProperty("id", out var idElement) && idElement.ValueKind == JsonValueKind.String ? idElement.GetString() : null;
        var version = root.TryGetProperty("version", out var versionElement) && versionElement.ValueKind == JsonValueKind.String ? versionElement.GetString() : null;
        var dependencies = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        if (root.TryGetProperty("dependencies", out var dependenciesElement) && dependenciesElement.ValueKind == JsonValueKind.Object)
        {
            foreach (var property in dependenciesElement.EnumerateObject())
            {
                if (property.Value.ValueKind == JsonValueKind.String)
                {
                    dependencies[property.Name] = property.Value.GetString() ?? string.Empty;
                }
            }
        }
        static string? ReadText(JsonElement element, string name) =>
            element.TryGetProperty(name, out var value) && value.ValueKind == JsonValueKind.String
                ? value.GetString()?.Trim()
                : null;
        var entryName = ReadText(root, "entry");
        var webEntryName = ReadText(root, "webEntry");
        return new Identity(id, version, dependencies,
            root.TryGetProperty("name", out var title) && title.ValueKind == JsonValueKind.String ? title.GetString() : null,
            string.IsNullOrEmpty(entryName) ? null : entryName,
            string.IsNullOrEmpty(webEntryName) ? null : webEntryName);
    }
}
