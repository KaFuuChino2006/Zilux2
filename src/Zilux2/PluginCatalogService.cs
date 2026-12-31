using System.IO;
using System.IO.Compression;
using System.Collections.Concurrent;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Zilux2.Storage;

namespace Zilux2;

internal static class PluginContributions
{
    public const string WallpaperDesktop = "wallpaper.desktop";

    /// <summary>桌面胶囊（灵动岛）能力：只有安装并启用了提供该贡献的插件，宿主才允许弹出 OSD。</summary>
    public const string DesktopCapsule = "desktop.capsule";

    /// <summary>功能插件贡献点：AirPlay 投送 / 手机遥控 / 动态壁纸（软件内整套功能）。宿主只在提供并启用对应贡献的插件存在时才开放对应端口与宿主服务。</summary>
    public const string FeatureAirPlay = "feature.airplay";
    public const string FeatureRemote = "feature.remote";
    public const string FeatureWallpaper = "feature.wallpaper";

    /// <summary>
    /// 贡献点 → 插件清单必须声明的权限。宿主不只看插件是否「提供了某个贡献字符串」，
    /// 还要求它在 permissions 里明确声明对应能力；导入校验与运行时查询共用这一张表。
    /// 未登记的贡献点返回 null（由前端运行时或专用宿主桥自行约束）。
    /// </summary>
    private static readonly (string Prefix, string Permission, bool Exact)[] PermissionRules =
    [
        (DesktopCapsule, "desktop.capsule", true),
        (WallpaperDesktop, "desktop.wallpaper", true),
        (FeatureAirPlay, "feature.airplay", true),
        (FeatureRemote, "feature.remote", true),
        (FeatureWallpaper, "feature.wallpaper", true),
        ("ui.rail.", "ui.rail", false),
        ("ui.quick.", "ui.quick", false),
        ("home.tile.", "home.tile", false),
        ("platform.login.", "platform.login", false),
        ("platform.api.", "platform.api", false),
        ("lyric.effect.", "lyric.effect", false),
    ];

    public static string? RequiredPermission(string contribution)
    {
        var name = (contribution ?? string.Empty).Trim();
        if (name.Length == 0) return null;
        foreach (var rule in PermissionRules)
        {
            var matched = rule.Exact
                ? string.Equals(name, rule.Prefix, StringComparison.OrdinalIgnoreCase)
                : name.Length > rule.Prefix.Length && name.StartsWith(rule.Prefix, StringComparison.OrdinalIgnoreCase);
            if (matched) return rule.Permission;
        }
        return null;
    }

    /// <summary>插件是否同时声明了贡献点与它所需的权限（运行时查询入口使用，双保险）。</summary>
    public static bool Allows(
        IReadOnlyCollection<string> contributions,
        IReadOnlyCollection<string> permissions,
        string contribution)
    {
        if (!contributions.Contains(contribution, StringComparer.OrdinalIgnoreCase)) return false;
        var required = RequiredPermission(contribution);
        return required is null || permissions.Contains(required, StringComparer.OrdinalIgnoreCase);
    }

    /// <summary>返回第一条「声明了贡献点但缺少对应权限」的错误；全部合规时返回 null。</summary>
    public static string? FirstPermissionError(
        IReadOnlyCollection<string> contributions,
        IReadOnlyCollection<string> permissions)
    {
        foreach (var contribution in contributions)
        {
            var required = RequiredPermission(contribution);
            if (required is null) continue;
            if (!permissions.Contains(required, StringComparer.OrdinalIgnoreCase))
            {
                return $"插件贡献点 {contribution} 需要声明权限 {required}。";
            }
        }
        return null;
    }
}

internal sealed record PluginRuntimePackage(
    string Id,
    string Version,
    string Name,
    string PackageDirectory,
    string Entry);

/// <summary>
/// 设置 →「插件」页的磁盘目录服务：扫描已安装的 .zplug 插件包、导入新包、
/// 打开插件目录、卸载。这里负责磁盘上的包；宿主是否加载某个贡献由调用方决定。
/// </summary>
internal sealed class PluginCatalogService
{
    private const int MaxManifestBytes = 256 * 1024;
    private const long MaxArchiveBytes = 64L * 1024 * 1024;
    private const long MaxExtractedBytes = 256L * 1024 * 1024;
    private const int MaxArchiveEntries = 6000;
    private const int MaxPathLength = 240;
    private const int MaxPluginsListed = 2000;
    private const long MaxRuntimeEntryBytes = 8L * 1024 * 1024;
    private const string BundledMarkerName = ".zilux2-bundled";
    private const string OfficialNamespacePrefix = "zilux2.";
    private readonly ConcurrentDictionary<string, string> _bridgeTokens = new(StringComparer.OrdinalIgnoreCase);

    private static readonly string[] ReservedDeviceNames =
    [
        "CON", "PRN", "AUX", "NUL",
        "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8", "COM9",
        "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
    ];

    private readonly string _root;
    private readonly object _importSync = new();

    public PluginCatalogService(string? rootDirectory = null)
    {
        var defaultRoot = Path.Combine(HostFolders.Root, "plugins");
        _root = Path.GetFullPath(string.IsNullOrWhiteSpace(rootDirectory) ? defaultRoot : rootDirectory)
            .TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
    }

    public string RootDirectory => _root;

    /// <summary>当前已安装的插件清单（每个 id 取最新版本）；供平台调用代理校验调用方/目标插件。</summary>
    public List<PluginAccessInfo> GetInstalledPlugins()
    {
        var list = new List<PluginAccessInfo>();
        try
        {
            var disabled = ReadDisabled();
            foreach (var plugin in EnumerateInstalled())
            {
                var manifest = plugin.Manifest;
                list.Add(new PluginAccessInfo(
                    manifest.Id,
                    manifest.Version,
                    manifest.Name,
                    manifest.Runtime,
                    manifest.ApiVersion,
                    manifest.Permissions.AsReadOnly(),
                    manifest.Contributions.AsReadOnly(),
                    !disabled.Contains(manifest.Id),
                    new Dictionary<string, string>(manifest.Dependencies, StringComparer.OrdinalIgnoreCase),
                    manifest.Platform));
            }
        }
        catch (Exception exception)
        {
            HostLog.Warn("plugin catalog enumerate failed: " + exception.Message);
        }

        return list;
    }

    private sealed class PackageManifest
    {
        public string Id { get; set; } = string.Empty;
        public string Version { get; set; } = string.Empty;
        public string Name { get; set; } = string.Empty;
        public string Entry { get; set; } = string.Empty;
        /// <summary>可选：主页面激活模块（entry.js）。entry 是 HTML 场景页（如桌面壁纸）时，用它把同一插件的 Web 模块交给统一运行时。</summary>
        public string? WebEntry { get; set; }
        public string Author { get; set; } = string.Empty;
        public string Description { get; set; } = string.Empty;
        public string Runtime { get; set; } = string.Empty;
        public int ApiVersion { get; set; }
        public int? ManifestVersion { get; set; }
        public List<string> Permissions { get; } = [];
        public List<string> Contributions { get; } = [];
        public List<string> Tags { get; } = [];
        public Dictionary<string, string> Dependencies { get; } = new(StringComparer.OrdinalIgnoreCase);
        public PluginPlatformDescriptor? Platform { get; set; }
    }

    private sealed class InstalledPlugin
    {
        public PackageManifest Manifest { get; init; } = new();
        public string PackageDirectory { get; init; } = string.Empty;
        public string ManifestPath { get; init; } = string.Empty;
        public DateTime UpdatedAtUtc { get; init; }
        /// <summary>仅由 BundledPlugins 调用 ImportPackage(..., bundled: true) 安装的内置/官方包才带此标记；用户导入的包隔离运行。</summary>
        public bool Bundled { get; init; }
    }

    private sealed class PluginPackageException(string message) : Exception(message);

    public string BuildSnapshotJson(string? notice = null, string? noticeKind = null, bool backgroundLyrics = false)
    {
        var plugins = new List<Dictionary<string, object?>>();
        string? error = null;
        try
        {
            var disabled = ReadDisabled();
            foreach (var plugin in EnumerateInstalled())
            {
                var manifest = plugin.Manifest;
                if (backgroundLyrics)
                {
                    var dependency = new Dictionary<string, object?>
                    {
                        ["id"] = manifest.Id,
                        ["version"] = manifest.Version,
                        ["enabled"] = !disabled.Contains(manifest.Id),
                        ["dependencies"] = manifest.Dependencies,
                    };
                    if (plugin.Bundled && !disabled.Contains(manifest.Id)
                        && manifest.Contributions.Any(name => name.StartsWith("lyric.effect.", StringComparison.Ordinal)))
                    {
                        dependency["runtime"] = manifest.Runtime;
                        dependency["apiVersion"] = manifest.ApiVersion;
                        dependency["sandboxed"] = false;
                        dependency["permissions"] = manifest.Permissions;
                        dependency["contributions"] = manifest.Contributions;
                        // 舞台窗口（桌面背景歌词 / OBS 浏览器源 / 手机遥控歌词效果）没有主界面那份
                        // pluginRuntime 快照，但同样要从插件包里的 entry.js 装载歌词效果：
                        // 只下发内置效果的入口源码（不传桥接令牌，也不给非效果插件加字段）。
                        AttachRuntimeEntrySource(dependency, plugin);
                    }
                    plugins.Add(dependency);
                    continue;
                }
                var record = new Dictionary<string, object?>
                {
                    ["id"] = manifest.Id,
                    ["name"] = manifest.Name,
                    ["version"] = manifest.Version,
                    ["author"] = manifest.Author,
                    ["description"] = manifest.Description,
                    ["runtime"] = manifest.Runtime,
                    ["apiVersion"] = manifest.ApiVersion,
                    ["manifestVersion"] = manifest.ManifestVersion,
                    ["permissions"] = manifest.Permissions,
                    ["contributions"] = manifest.Contributions,
                    ["tags"] = manifest.Tags,
                    ["updatedAt"] = plugin.UpdatedAtUtc.ToString("O"),
                    ["enabled"] = !disabled.Contains(manifest.Id),
                    ["dependencies"] = manifest.Dependencies,
                    ["sandboxed"] = !plugin.Bundled,
                    ["bridgeToken"] = GetOrCreateBridgeToken(manifest.Id),
                };
                if (manifest.Platform is { } platform)
                {
                    record["platform"] = new Dictionary<string, object?>
                    {
                        ["id"] = platform.Id,
                        ["apis"] = platform.Apis,
                        ["authMethods"] = platform.AuthMethods,
                        ["ops"] = platform.Ops.Keys.OrderBy(key => key, StringComparer.Ordinal).ToList(),
                    };
                }
                AttachRuntimeEntrySource(record, plugin);
                plugins.Add(record);
            }
        }
        catch (Exception exception)
        {
            error = "读取插件目录失败：" + exception.Message;
            HostLog.Error("plugin catalog scan failed", exception);
        }

        var payload = new Dictionary<string, object?>
        {
            ["v"] = 1,
            ["type"] = "pluginRuntime",
            ["event"] = "snapshot",
            ["directory"] = backgroundLyrics ? string.Empty : _root,
            ["plugins"] = plugins,
            ["error"] = error,
        };
        if (!string.IsNullOrWhiteSpace(notice))
        {
            payload["notice"] = notice;
            payload["noticeKind"] = noticeKind ?? "success";
        }
        return JsonSerializer.Serialize(payload);
    }

    /// <summary>
    /// runtime=web 且入口是 JS 的包，由统一运行时端口把入口源码交给前端加载器（主界面、
    /// 桌面背景歌词、OBS 浏览器源与手机遥控歌词舞台共用同一份入口）。
    /// HTML 场景（如桌面壁纸）仍由各自的宿主桥加载，不把整页 HTML 当模块下发；
    /// 同时带 webEntry 的包（entry 是 HTML 场景、webEntry 是 entry.js）把 webEntry 当模块入口。
    /// </summary>
    private void AttachRuntimeEntrySource(Dictionary<string, object?> record, InstalledPlugin plugin)
    {
        var manifest = plugin.Manifest;
        var moduleEntry = manifest.WebEntry ?? manifest.Entry;
        var isWebModule = string.Equals(manifest.Runtime, "web", StringComparison.OrdinalIgnoreCase)
            && manifest.ApiVersion == 1
            && string.Equals(Path.GetExtension(moduleEntry), ".js", StringComparison.OrdinalIgnoreCase);
        if (!isWebModule)
        {
            return;
        }

        try
        {
            var entryPath = GetContainedPath(plugin.PackageDirectory, moduleEntry);
            var entryInfo = new FileInfo(entryPath);
            if (!entryInfo.Exists)
            {
                record["entryError"] = "找不到插件入口模块。";
            }
            else if (entryInfo.Length > MaxRuntimeEntryBytes)
            {
                record["entryError"] = $"入口模块超过 {MaxRuntimeEntryBytes / (1024 * 1024)} MB 上限。";
            }
            else
            {
                record["entrySource"] = File.ReadAllText(entryPath, Encoding.UTF8);
            }
        }
        catch (Exception entryException)
        {
            record["entryError"] = "读取插件入口模块失败：" + entryException.Message;
            HostLog.Error($"plugin catalog entry read failed: id={manifest.Id}", entryException);
        }
    }

    public string BuildResultJson(string action, bool ok, string? message = null, bool cancelled = false)
    {
        var payload = new Dictionary<string, object?>
        {
            ["v"] = 1,
            ["type"] = "pluginRuntime",
            ["event"] = "result",
            ["action"] = action,
            ["ok"] = ok,
        };
        if (!string.IsNullOrWhiteSpace(message)) payload["message"] = message;
        if (cancelled) payload["cancelled"] = true;
        return JsonSerializer.Serialize(payload);
    }

    /// <summary>导入 .zplug 包；返回给前端的 snapshot/result JSON，不抛出预期内错误。</summary>
    public string ImportPackage(string archivePath, bool bundled = false) =>
        ImportArchive(() => File.OpenRead(archivePath), bundled, null);

    public string ImportMarketPackage(byte[] bytes, MarketPlugin expected) =>
        // 官方商店条目经 PluginMarket 严格限定为官方 id 与官方仓库固定路径；
        // 它们恢复为受信任的官方运行时。第三方市场条目仍为 bundled=false，进入沙箱。
        ImportArchive(() => new MemoryStream(bytes, writable: false), PluginMarket.IsOfficialPackage(expected), expected);

    private string ImportArchive(Func<Stream> open, bool bundled, MarketPlugin? expected)
    {
        lock (_importSync)
        {
            string? stagingDirectory = null;
            try
            {
                using var archiveInfo = open();
                if (archiveInfo.Length <= 0) throw new PluginPackageException("插件包是空文件。");
                if (archiveInfo.Length > MaxArchiveBytes)
                {
                    throw new PluginPackageException($"插件包超过 {MaxArchiveBytes / (1024 * 1024)} MB 上限。");
                }

                using var archive = new ZipArchive(archiveInfo, ZipArchiveMode.Read);
                var files = new List<(ZipArchiveEntry Entry, string Path)>();
                var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
                long declaredTotal = 0;
                foreach (var entry in archive.Entries)
                {
                    var normalized = NormalizeZipEntryPath(entry.FullName);
                    if (normalized is null)
                    {
                        throw new PluginPackageException("插件包内包含不安全的路径。");
                    }
                    if (IsSymbolicLink(entry))
                    {
                        throw new PluginPackageException("插件包内包含符号链接，已拒绝导入。");
                    }
                    if (entry.FullName.EndsWith('/') || entry.FullName.EndsWith('\\'))
                    {
                        continue;
                    }
                    if (normalized.Length == 0) continue;
                    if (string.Equals(Path.GetFileName(normalized), BundledMarkerName, StringComparison.OrdinalIgnoreCase))
                        throw new PluginPackageException("插件包不能包含宿主的内置信任标记。");
                    if (expected != null && (files.Count >= 500 || entry.Length > 5 * 1024 * 1024
                        || declaredTotal + entry.Length > 10 * 1024 * 1024))
                        throw new PluginPackageException("插件超过市场的解压大小或文件数量限制。");
                    if (files.Count >= MaxArchiveEntries)
                    {
                        throw new PluginPackageException($"插件包内文件数量超过 {MaxArchiveEntries} 个上限。");
                    }
                    if (!seen.Add(normalized))
                    {
                        throw new PluginPackageException("插件包内存在重名文件，已拒绝导入。");
                    }
                    try
                    {
                        declaredTotal += entry.Length;
                    }
                    catch (InvalidDataException)
                    {
                        throw new PluginPackageException("插件包内容损坏，无法读取。");
                    }
                    if (declaredTotal > MaxExtractedBytes)
                    {
                        throw new PluginPackageException($"插件包解压后超过 {MaxExtractedBytes / (1024 * 1024)} MB 上限。");
                    }
                    files.Add((entry, normalized));
                }

                if (files.Count == 0) throw new PluginPackageException("插件包里没有文件。");

                var manifestEntry = SelectManifestEntry(files);
                if (manifestEntry is null)
                {
                    throw new PluginPackageException("没有找到 plugin.json；请确认这是有效的 .zplug 插件包。");
                }

                var manifestBytes = ReadLimitedEntry(manifestEntry.Value.Entry, MaxManifestBytes, "插件清单");
                if (!TryParseManifest(manifestBytes, out var manifest, out var manifestError))
                {
                    throw new PluginPackageException(manifestError ?? "插件清单格式无效。");
                }
                if (!bundled && manifest!.Id.StartsWith(OfficialNamespacePrefix, StringComparison.OrdinalIgnoreCase))
                {
                    throw new PluginPackageException("zilux2.* 是随程序分发的官方插件保留命名空间；第三方插件请使用自己的反向域名标识，不能以官方 id 安装或覆盖。");
                }
                if (expected != null && (!expected.CanInstall || manifest!.Id != expected.Id
                    || manifest.Version != expected.Version || manifest.ApiVersion != expected.ApiVersion
                    || !manifest.Permissions.ToHashSet().SetEquals(expected.Permissions ?? [])
                    || !manifest.Contributions.ToHashSet().SetEquals(expected.Contributions ?? [])))
                    throw new PluginPackageException("插件标识、版本、API、权限或贡献点与市场索引不一致，已取消安装。");

                var disabledAtImport = ReadDisabled();
                var installed = EnumerateInstalled();
                if (expected != null)
                {
                    var previous = installed.Find(p => string.Equals(p.Manifest.Id, expected.Id, StringComparison.OrdinalIgnoreCase));
                    if (previous != null && (previous.Bundled || !PluginDependencyRules.Satisfies(expected.Version, ">" + previous.Manifest.Version)))
                        throw new PluginPackageException("已安装相同或更高版本，或目标是内置插件。");
                    foreach (var other in installed)
                        if (other.Manifest.Dependencies.TryGetValue(expected.Id, out var range)
                            && !PluginDependencyRules.Satisfies(expected.Version, range))
                            throw new PluginPackageException($"「{other.Manifest.Name}」需要 {expected.Id} {range}，无法升级。");
                }
                var installedForDeps = installed
                    .Where(item => !string.Equals(item.Manifest.Id, manifest!.Id, StringComparison.OrdinalIgnoreCase))
                    .Select(item => new PluginDependencyInfo(
                        item.Manifest.Id,
                        item.Manifest.Version,
                        !disabledAtImport.Contains(item.Manifest.Id),
                        item.Manifest.Dependencies))
                    .ToList();
                var dependencyError = PluginDependencyRules.CheckInstallable(
                    manifest!.Id,
                    manifest.Version,
                    new Dictionary<string, string>(manifest.Dependencies, StringComparer.OrdinalIgnoreCase),
                    installedForDeps);
                if (dependencyError is not null)
                {
                    throw new PluginPackageException(dependencyError);
                }

                var prefix = manifestEntry.Value.Prefix;
                var packageFiles = new List<(ZipArchiveEntry Entry, string Path)>();
                var packageFileSet = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
                foreach (var file in files)
                {
                    if (prefix.Length > 0)
                    {
                        if (!file.Path.StartsWith(prefix, StringComparison.OrdinalIgnoreCase)) continue;
                    }
                    var relative = file.Path[prefix.Length..];
                    if (relative.Length == 0) continue;
                    if (!packageFileSet.Add(relative))
                    {
                        throw new PluginPackageException("插件包内存在重名文件，已拒绝导入。");
                    }
                    packageFiles.Add((file.Entry, relative));
                }

                if (!packageFileSet.Contains(manifest!.Entry))
                {
                    throw new PluginPackageException($"插件入口文件不存在：{manifest.Entry}");
                }

                var destination = GetInstallDestination(manifest.Id, manifest.Version);
                Directory.CreateDirectory(_root);
                stagingDirectory = Path.Combine(_root, ".plugin-staging-" + Guid.NewGuid().ToString("N"));
                Directory.CreateDirectory(stagingDirectory);

                long copiedTotal = 0;
                var buffer = new byte[81920];
                foreach (var file in packageFiles)
                {
                    var target = GetContainedPath(stagingDirectory, file.Path);
                    var parent = Path.GetDirectoryName(target);
                    if (!string.IsNullOrEmpty(parent)) Directory.CreateDirectory(parent);
                    using var input = file.Entry.Open();
                    using var output = new FileStream(target, FileMode.CreateNew, FileAccess.Write, FileShare.None);
                    int read;
                    while ((read = input.Read(buffer, 0, buffer.Length)) > 0)
                    {
                        copiedTotal += read;
                        if (expected != null && (copiedTotal > 10 * 1024 * 1024 || output.Length + read > 5 * 1024 * 1024))
                            throw new PluginPackageException("插件超过市场的解压大小限制。");
                        if (copiedTotal > MaxExtractedBytes)
                        {
                            throw new PluginPackageException($"插件包解压后超过 {MaxExtractedBytes / (1024 * 1024)} MB 上限。");
                        }
                        output.Write(buffer, 0, read);
                    }
                }

                var idDirectory = Path.Combine(_root, manifest.Id);
                Directory.CreateDirectory(idDirectory);
                if (Directory.Exists(destination) || File.Exists(destination))
                {
                    throw new PluginPackageException($"插件「{manifest.Name}」的 {manifest.Version} 版本已经安装，未覆盖现有文件。");
                }
                Directory.Move(stagingDirectory, destination);
                stagingDirectory = null;
                if (bundled)
                {
                    File.WriteAllText(Path.Combine(destination, BundledMarkerName), "bundled", new UTF8Encoding(false));
                }
                var removedAtImport = ReadRemoved();
                if (removedAtImport.Remove(manifest.Id))
                {
                    WriteState(ReadDisabled(), removedAtImport);
                }
                PluginCredentialVault.NotifyCatalogChanged();
                HostLog.Info($"plugin catalog imported: id={manifest.Id} version={manifest.Version}");
                return BuildSnapshotJson($"已导入「{manifest.Name}」{manifest.Version}。", "success");
            }
            catch (PluginPackageException exception)
            {
                return BuildResultJson("import", false, exception.Message);
            }
            catch (InvalidDataException)
            {
                return BuildResultJson("import", false, "插件包不是有效的 .zplug（zip）文件，或文件已损坏。");
            }
            catch (Exception exception)
            {
                HostLog.Error("plugin catalog import failed", exception);
                return BuildResultJson("import", false, "导入失败：" + exception.Message);
            }
            finally
            {
                if (stagingDirectory is not null)
                {
                    try
                    {
                        if (Directory.Exists(stagingDirectory)) Directory.Delete(stagingDirectory, recursive: true);
                    }
                    catch (Exception cleanupException)
                    {
                        HostLog.Error("plugin catalog staging cleanup failed", cleanupException);
                    }
                }
            }
        }
    }

    public string OpenDirectory()
    {
        try
        {
            Directory.CreateDirectory(_root);
            System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo
            {
                FileName = _root,
                UseShellExecute = true,
            });
            return BuildResultJson("openDirectory", true);
        }
        catch (Exception exception)
        {
            HostLog.Error("plugin catalog open directory failed", exception);
            return BuildResultJson("openDirectory", false, "打开插件目录失败：" + exception.Message);
        }
    }

    public string Reveal(string id, string version)
    {
        try
        {
            var plugin = EnumerateInstalled().FirstOrDefault(
                item => string.Equals(item.Manifest.Id, id, StringComparison.OrdinalIgnoreCase)
                    && string.Equals(item.Manifest.Version, version, StringComparison.OrdinalIgnoreCase));
            if (plugin is null)
            {
                return BuildResultJson("reveal", false, "找不到这个插件的本地目录，可能已被移动或删除。");
            }

            System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo
            {
                FileName = "explorer.exe",
                Arguments = $"/select,\"{plugin.ManifestPath}\"",
                UseShellExecute = true,
            });
            return BuildResultJson("reveal", true);
        }
        catch (Exception exception)
        {
            HostLog.Error("plugin catalog reveal failed", exception);
            return BuildResultJson("reveal", false, "定位插件目录失败：" + exception.Message);
        }
    }

    /// <summary>返回当前生效版本中提供指定贡献的包；贡献由宿主解释，不在这里运行代码。</summary>
    public PluginRuntimePackage? FindRuntimePackage(string contribution)
    {
        try
        {
            var installed = EnumerateInstalled();
            var disabled = ReadDisabled();
            var infos = installed.Select(item => new PluginDependencyInfo(
                item.Manifest.Id,
                item.Manifest.Version,
                !disabled.Contains(item.Manifest.Id),
                item.Manifest.Dependencies)).ToList();
            var plugin = installed.FirstOrDefault(item =>
                !disabled.Contains(item.Manifest.Id)
                && PluginDependencyRules.AreDependenciesEnabled(item.Manifest.Id, infos)
                &&
                PluginContributions.Allows(item.Manifest.Contributions, item.Manifest.Permissions, contribution));
            if (plugin is null) return null;
            var entry = GetContainedPath(plugin.PackageDirectory, plugin.Manifest.Entry);
            if (!File.Exists(entry)) return null;
            return new PluginRuntimePackage(
                plugin.Manifest.Id,
                plugin.Manifest.Version,
                plugin.Manifest.Name,
                plugin.PackageDirectory,
                plugin.Manifest.Entry);
        }
        catch (Exception exception)
        {
            HostLog.Error("plugin catalog runtime lookup failed", exception);
            return null;
        }
    }

    /// <summary>已安装目录里的某一版本目录（不存在返回 null）；供 BundledPlugins 对比内置包内容是否变化。</summary>
    public string? GetInstalledVersionDirectory(string id, string version)
    {
        if (!IsSafeSegment(id) || !IsSafeSegment(version)) return null;
        try
        {
            var directory = Path.GetFullPath(Path.Combine(_root, id, version));
            EnsureContained(_root, directory);
            return Directory.Exists(directory) ? directory : null;
        }
        catch (Exception exception)
        {
            HostLog.Warn("plugin catalog version lookup failed: " + exception.Message);
            return null;
        }
    }

    /// <summary>静默删除某个已安装版本目录（不写 removed / disabled 标记）；用于内置包同版本内容变化时的重装。</summary>
    public bool RemoveInstalledVersionQuiet(string id, string version)
    {
        if (!IsSafeSegment(id) || !IsSafeSegment(version)) return false;
        lock (_importSync)
        {
            try
            {
                var directory = Path.GetFullPath(Path.Combine(_root, id, version));
                EnsureContained(_root, directory);
                if (Directory.Exists(directory)) Directory.Delete(directory, recursive: true);
                var idDirectory = Path.GetFullPath(Path.Combine(_root, id));
                EnsureContained(_root, idDirectory);
                if (Directory.Exists(idDirectory) && !Directory.EnumerateFileSystemEntries(idDirectory).Any())
                {
                    Directory.Delete(idDirectory);
                }
                return true;
            }
            catch (Exception exception)
            {
                HostLog.Warn($"plugin version cleanup failed id={id} version={version}: {exception.Message}");
                return false;
            }
        }
    }

    /// <summary>按贡献点 platform.login.&lt;platform&gt; 反查提供登录与凭据的平台插件 id（不要求其已启用）。</summary>
    public string? FindLoginOwner(string platform)
    {
        if (!PluginPlatformPolicy.IsSafePlatformId(platform)) return null;
        try
        {
            var contribution = "platform.login." + platform;
            return EnumerateInstalled()
                .FirstOrDefault(item => item.Manifest.Contributions.Contains(contribution, StringComparer.OrdinalIgnoreCase))
                ?.Manifest.Id;
        }
        catch (Exception exception)
        {
            HostLog.Warn("plugin catalog login owner lookup failed: " + exception.Message);
            return null;
        }
    }

    /// <summary>插件是否已安装、未停用，且全部前置插件同样处于启用状态并满足版本约束。</summary>
    public bool IsPluginActive(string id)
    {
        if (!IsSafeSegment(id)) return false;
        try
        {
            var installed = EnumerateInstalled();
            var disabled = ReadDisabled();
            var plugin = installed.FirstOrDefault(item => string.Equals(item.Manifest.Id, id, StringComparison.OrdinalIgnoreCase));
            if (plugin is null || disabled.Contains(plugin.Manifest.Id)) return false;
            var infos = installed.Select(item => new PluginDependencyInfo(
                item.Manifest.Id,
                item.Manifest.Version,
                !disabled.Contains(item.Manifest.Id),
                item.Manifest.Dependencies)).ToList();
            return PluginDependencyRules.AreDependenciesEnabled(plugin.Manifest.Id, infos);
        }
        catch (Exception exception)
        {
            HostLog.Warn("plugin catalog active check failed: " + exception.Message);
            return false;
        }
    }

    /// <summary>
    /// 启用/停用插件。启用前校验依赖已安装、版本满足且前置插件均已启用；
    /// 停用会级联停用所有依赖它的插件（否则依赖闭环会被破坏），返回新的快照 JSON。
    /// </summary>
    public string SetEnabled(string id, bool enabled)
    {
        if (!IsSafeSegment(id))
        {
            return BuildResultJson("setEnabled", false, "插件标识无效。");
        }
        lock (_importSync)
        {
            try
            {
                var installed = EnumerateInstalled();
                var target = installed.FirstOrDefault(item => string.Equals(item.Manifest.Id, id, StringComparison.OrdinalIgnoreCase));
                if (target is null)
                {
                    return BuildResultJson("setEnabled", false, "找不到这个插件，可能已被移除。");
                }
                var disabled = ReadDisabled();
                var infos = installed.Select(item => new PluginDependencyInfo(
                    item.Manifest.Id,
                    item.Manifest.Version,
                    !disabled.Contains(item.Manifest.Id),
                    item.Manifest.Dependencies)).ToList();
                var selfIndex = infos.FindIndex(item => string.Equals(item.Id, target.Manifest.Id, StringComparison.OrdinalIgnoreCase));
                if (selfIndex < 0)
                {
                    return BuildResultJson("setEnabled", false, "找不到这个插件，可能已被移除。");
                }

                if (enabled)
                {
                    infos[selfIndex] = infos[selfIndex] with { Enabled = true };
                    var enableError = PluginDependencyRules.CheckEnable(target.Manifest.Id, infos);
                    if (enableError is not null)
                    {
                        return BuildResultJson("setEnabled", false, enableError);
                    }
                    disabled.Remove(target.Manifest.Id);
                    WriteDisabled(disabled);
                    HostLog.Info($"plugin enabled: id={target.Manifest.Id} version={target.Manifest.Version}");
                    return BuildSnapshotJson($"已启用「{target.Manifest.Name}」。", "success");
                }

                if (disabled.Contains(target.Manifest.Id))
                {
                    return BuildSnapshotJson($"「{target.Manifest.Name}」已经处于停用状态。", "success");
                }
                disabled.Add(target.Manifest.Id);
                var cascaded = PluginDependencyRules.DependentsClosure(target.Manifest.Id, infos);
                var cascadedNames = new List<string>();
                foreach (var dependentId in cascaded)
                {
                    if (!disabled.Add(dependentId)) continue;
                    var dependent = installed.FirstOrDefault(item => string.Equals(item.Manifest.Id, dependentId, StringComparison.OrdinalIgnoreCase));
                    if (dependent is not null) cascadedNames.Add("「" + dependent.Manifest.Name + "」");
                }
                WriteDisabled(disabled);
                HostLog.Info($"plugin disabled: id={target.Manifest.Id} version={target.Manifest.Version} cascaded={cascadedNames.Count}");
                var message = cascadedNames.Count == 0
                    ? $"已停用「{target.Manifest.Name}」。"
                    : $"已停用「{target.Manifest.Name}」，并自动停用依赖它的插件：{string.Join("、", cascadedNames)}。";
                return BuildSnapshotJson(message, "success");
            }
            catch (Exception exception)
            {
                HostLog.Error("plugin catalog setEnabled failed", exception);
                return BuildResultJson("setEnabled", false, "保存插件启停状态失败：" + exception.Message);
            }
        }
    }

    /// <summary>卸载已安装的指定版本。仅删除目录服务管理的插件目录，不触碰导入源包。</summary>
    public string RemovePackage(string id, string version)
    {
        if (!IsSafeSegment(id) || !IsSafeSegment(version))
        {
            return BuildResultJson("remove", false, "插件标识或版本无效。");
        }
        lock (_importSync)
        {
            try
            {
                var plugin = EnumerateInstalled().FirstOrDefault(item =>
                    string.Equals(item.Manifest.Id, id, StringComparison.OrdinalIgnoreCase)
                    && string.Equals(item.Manifest.Version, version, StringComparison.OrdinalIgnoreCase));
                if (plugin is null)
                {
                    return BuildResultJson("remove", false, "找不到这个插件的已安装版本，可能已被移除。");
                }
                var target = Path.GetFullPath(plugin.PackageDirectory);
                EnsureContained(_root, target);
                var idDirectory = Path.GetDirectoryName(target);
                if (!string.Equals(idDirectory, Path.Combine(_root, plugin.Manifest.Id), StringComparison.OrdinalIgnoreCase))
                {
                    return BuildResultJson("remove", false, "插件目录与清单标识不一致，已拒绝卸载。");
                }
                var installedAtRemove = EnumerateInstalled();
                var installedInfos = installedAtRemove.Select(item => new PluginDependencyInfo(
                    item.Manifest.Id,
                    item.Manifest.Version,
                    true,
                    item.Manifest.Dependencies)).ToList();
                var installedById = installedAtRemove.ToDictionary(
                    item => item.Manifest.Id,
                    item => item,
                    StringComparer.OrdinalIgnoreCase);
                var dependents = PluginDependencyRules.DependentsClosure(plugin.Manifest.Id, installedInfos)
                    .Where(installedById.ContainsKey)
                    .Select(dependentId => "「" + installedById[dependentId].Manifest.Name + "」")
                    .ToList();
                if (dependents.Count > 0)
                {
                    return BuildResultJson("remove", false, $"无法卸载「{plugin.Manifest.Name}」，请先卸载依赖它的插件：{string.Join("、", dependents)}。");
                }
                Directory.Delete(target, recursive: true);
                if (idDirectory is not null && Directory.Exists(idDirectory)
                    && !Directory.EnumerateFileSystemEntries(idDirectory).Any())
                {
                    Directory.Delete(idDirectory);
                }
                // 平台插件是账号凭据的所有者：卸载时一并清除它独占的数据目录（凭据、状态），并令内存中的账号视图失效。
                PluginCredentialVault.Purge(plugin.Manifest.Id);
                var disabled = ReadDisabled();
                if (disabled.Remove(plugin.Manifest.Id))
                {
                    WriteDisabled(disabled);
                }
                var removed = ReadRemoved();
                removed.Add(plugin.Manifest.Id);
                WriteState(disabled, removed);
                HostLog.Info($"plugin catalog removed: id={plugin.Manifest.Id} version={plugin.Manifest.Version}");
                return BuildSnapshotJson($"已卸载「{plugin.Manifest.Name}」{plugin.Manifest.Version}。", "success");
            }
            catch (Exception exception)
            {
                HostLog.Error("plugin catalog remove failed", exception);
                return BuildResultJson("remove", false, "卸载失败：" + exception.Message);
            }
        }
    }

    /// <summary>
    /// 升级内置插件时清理已被新版取代的旧官方包：删除目录但不写入 removed 标记，
    /// 避免用户下次启动看到一堆已经不再注册首页磁贴的旧版本插件。
    /// </summary>
    public void RemoveSupersededBundledPackage(string id)
    {
        if (!IsSafeSegment(id)) return;
        lock (_importSync)
        {
            try
            {
                // 同一 id 可能残留多个历史版本目录（例如 1.2.0 + 1.3.0），必须整目录删除，
                // 只删最新版本会把更老的目录留给下一次扫描继续激活。
                var idDirectory = Path.GetFullPath(Path.Combine(_root, id));
                EnsureContained(_root, idDirectory);
                if (!Directory.Exists(idDirectory)) return;
                Directory.Delete(idDirectory, recursive: true);
                var disabled = ReadDisabled();
                if (disabled.Remove(id)) WriteState(disabled, ReadRemoved());
                HostLog.Info($"superseded bundled plugin removed: id={id}");
            }
            catch (Exception exception)
            {
                HostLog.Warn($"superseded bundled plugin cleanup failed id={id}: {exception.Message}");
            }
        }
    }

    private string StatePath => Path.Combine(_root, ".plugin-state.json");

    /// <summary>
    /// 每次宿主进程启动为每个插件签发独立的桥接能力令牌；只通过主框架的 pluginRuntime 快照下发，
    /// 不会交给隔离 iframe 里的第三方代码。pluginPlatform 请求必须同时匹配 pluginId 与令牌。
    /// </summary>
    public string GetOrCreateBridgeToken(string pluginId)
    {
        if (!IsSafeSegment(pluginId)) return string.Empty;
        return _bridgeTokens.GetOrAdd(pluginId, _ =>
        {
            var bytes = RandomNumberGenerator.GetBytes(24);
            return Convert.ToBase64String(bytes).TrimEnd('=').Replace('+', '-').Replace('/', '_');
        });
    }

    public bool ValidateBridgeToken(string pluginId, string? token)
    {
        if (string.IsNullOrWhiteSpace(pluginId) || string.IsNullOrWhiteSpace(token)) return false;
        if (!_bridgeTokens.TryGetValue(pluginId, out var expected)) return false;
        var a = Encoding.UTF8.GetBytes(expected);
        var b = Encoding.UTF8.GetBytes(token);
        return a.Length == b.Length && CryptographicOperations.FixedTimeEquals(a, b);
    }

    private HashSet<string> ReadDisabled()
    {
        return ReadState().Disabled;
    }

    private HashSet<string> ReadRemoved()
    {
        return ReadState().Removed;
    }

    /// <summary>被用户明确卸载过的插件 id：随程序分发的内置包下次启动时不再自动装回。</summary>
    public IReadOnlyList<string> GetRemovedPluginIds()
    {
        lock (_importSync)
        {
            return ReadRemoved().OrderBy(item => item, StringComparer.OrdinalIgnoreCase).ToList();
        }
    }

    private (HashSet<string> Disabled, HashSet<string> Removed) ReadState()
    {
        var disabled = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var removed = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        try
        {
            var path = StatePath;
            if (!File.Exists(path)) return (disabled, removed);
            using var document = JsonDocument.Parse(File.ReadAllBytes(path));
            if (document.RootElement.ValueKind == JsonValueKind.Object)
            {
                ReadIdArray(document.RootElement, "disabled", disabled);
                ReadIdArray(document.RootElement, "removed", removed);
            }
        }
        catch (Exception exception) when (exception is IOException or UnauthorizedAccessException or JsonException)
        {
            HostLog.Warn("plugin state read failed: " + exception.Message);
        }
        return (disabled, removed);
    }

    private static void ReadIdArray(JsonElement root, string name, HashSet<string> target)
    {
        if (!root.TryGetProperty(name, out var element) || element.ValueKind != JsonValueKind.Array) return;
        foreach (var item in element.EnumerateArray())
        {
            if (item.ValueKind != JsonValueKind.String) continue;
            var value = item.GetString();
            if (!string.IsNullOrWhiteSpace(value) && IsSafeSegment(value)) target.Add(value);
        }
    }

    private void WriteDisabled(HashSet<string> disabled)
    {
        WriteState(disabled, ReadRemoved());
    }

    private void WriteState(HashSet<string> disabled, HashSet<string> removed)
    {
        try
        {
            Directory.CreateDirectory(_root);
            var payload = new Dictionary<string, object?>
            {
                ["version"] = 2,
                ["disabled"] = disabled.OrderBy(item => item, StringComparer.OrdinalIgnoreCase).ToList(),
                ["removed"] = removed.OrderBy(item => item, StringComparer.OrdinalIgnoreCase).ToList(),
            };
            AtomicFile.WriteAllText(StatePath, JsonSerializer.Serialize(payload), new UTF8Encoding(false));
        }
        finally
        {
            PluginCredentialVault.NotifyCatalogChanged();
        }
    }

    private List<InstalledPlugin> EnumerateInstalled()
    {
        var pluginsById = new Dictionary<string, InstalledPlugin>(StringComparer.OrdinalIgnoreCase);
        if (!Directory.Exists(_root)) return [];

        foreach (var idDirectory in Directory.EnumerateDirectories(_root))
        {
            var directoryName = Path.GetFileName(idDirectory);
            if (directoryName.StartsWith('.')) continue;
            foreach (var versionDirectory in Directory.EnumerateDirectories(idDirectory))
            {
                var manifestPath = Path.Combine(versionDirectory, "plugin.json");
                if (!File.Exists(manifestPath))
                {
                    manifestPath = Path.Combine(versionDirectory, "manifest.json");
                }
                if (!File.Exists(manifestPath)) continue;

                PackageManifest? manifest;
                try
                {
                    var manifestInfo = new FileInfo(manifestPath);
                    if (manifestInfo.Length <= 0 || manifestInfo.Length > MaxManifestBytes) continue;
                    if (!TryParseManifest(File.ReadAllBytes(manifestPath), out manifest, out _)) continue;
                }
                catch (Exception exception) when (exception is IOException or UnauthorizedAccessException)
                {
                    continue;
                }
                if (manifest is null) continue;

                DateTime updatedAt;
                try
                {
                    updatedAt = Directory.GetLastWriteTimeUtc(versionDirectory);
                }
                catch (Exception)
                {
                    updatedAt = DateTime.MinValue;
                }
                var candidate = new InstalledPlugin
                {
                    Manifest = manifest,
                    PackageDirectory = versionDirectory,
                    ManifestPath = manifestPath,
                    UpdatedAtUtc = updatedAt,
                    Bundled = File.Exists(Path.Combine(versionDirectory, BundledMarkerName)),
                };
                if (!pluginsById.TryGetValue(manifest.Id, out var existing)
                    || candidate.UpdatedAtUtc > existing.UpdatedAtUtc)
                {
                    pluginsById[manifest.Id] = candidate;
                }
                if (pluginsById.Count >= MaxPluginsListed) break;
            }
            if (pluginsById.Count >= MaxPluginsListed) break;
        }

        return pluginsById.Values
            .OrderBy(item => item.Manifest.Name, StringComparer.OrdinalIgnoreCase)
            .ThenBy(item => item.Manifest.Id, StringComparer.OrdinalIgnoreCase)
            .ToList();
    }

    private string GetInstallDestination(string id, string version)
    {
        var idDirectory = Path.Combine(_root, id);
        var destination = Path.Combine(idDirectory, version);
        EnsureContained(_root, idDirectory);
        EnsureContained(_root, destination);
        return destination;
    }

    private static string GetContainedPath(string root, string relativePath)
    {
        var target = Path.Combine(root, relativePath.Replace('/', Path.DirectorySeparatorChar));
        EnsureContained(root, target);
        return target;
    }

    private static void EnsureContained(string root, string candidate)
    {
        var fullRoot = Path.GetFullPath(root).TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar)
            + Path.DirectorySeparatorChar;
        var fullCandidate = Path.GetFullPath(candidate);
        if (!fullCandidate.StartsWith(fullRoot, StringComparison.OrdinalIgnoreCase))
        {
            throw new PluginPackageException("插件包路径超出目标目录，已拒绝导入。");
        }
    }

    private static (ZipArchiveEntry Entry, string Prefix)? SelectManifestEntry(
        List<(ZipArchiveEntry Entry, string Path)> files)
    {
        foreach (var name in new[] { "plugin.json", "manifest.json" })
        {
            var rootMatch = files.FirstOrDefault(file =>
                string.Equals(file.Path, name, StringComparison.OrdinalIgnoreCase));
            if (rootMatch.Entry is not null) return (rootMatch.Entry, string.Empty);
        }

        var candidates = new Dictionary<string, (ZipArchiveEntry Entry, string Prefix)>(StringComparer.OrdinalIgnoreCase);
        foreach (var file in files)
        {
            var slash = file.Path.IndexOf('/');
            if (slash <= 0) continue;
            var leaf = file.Path[(slash + 1)..];
            if (!string.Equals(leaf, "plugin.json", StringComparison.OrdinalIgnoreCase)
                && !string.Equals(leaf, "manifest.json", StringComparison.OrdinalIgnoreCase))
            {
                continue;
            }
            var prefix = file.Path[..(slash + 1)];
            var rank = leaf.Equals("plugin.json", StringComparison.OrdinalIgnoreCase) ? 0 : 1;
            if (!candidates.TryGetValue(prefix, out var existing)
                || rank < (existing.Entry.FullName.EndsWith("plugin.json", StringComparison.OrdinalIgnoreCase) ? 0 : 1))
            {
                candidates[prefix] = (file.Entry, prefix);
            }
        }

        if (candidates.Count == 0) return null;
        if (candidates.Count > 1)
        {
            throw new PluginPackageException("插件包内找到多个插件，请一次只导入一个插件包。");
        }
        return candidates.Values.First();
    }

    private static byte[] ReadLimitedEntry(ZipArchiveEntry entry, int maxBytes, string label)
    {
        if (entry.Length > maxBytes) throw new PluginPackageException($"{label}过大，无法导入。");
        using var input = entry.Open();
        using var memory = new MemoryStream();
        var buffer = new byte[8192];
        int read;
        while ((read = input.Read(buffer, 0, buffer.Length)) > 0)
        {
            if (memory.Length + read > maxBytes) throw new PluginPackageException($"{label}过大，无法导入。");
            memory.Write(buffer, 0, read);
        }
        return memory.ToArray();
    }

    private static bool TryParseManifest(byte[] bytes, out PackageManifest? manifest, out string? error)
    {
        manifest = null;
        error = null;
        try
        {
            var offset = bytes.Length >= 3 && bytes[0] == 0xEF && bytes[1] == 0xBB && bytes[2] == 0xBF ? 3 : 0;
            using var document = JsonDocument.Parse(
                bytes.AsMemory(offset),
                new JsonDocumentOptions { MaxDepth = 32, CommentHandling = JsonCommentHandling.Disallow, AllowTrailingCommas = false });
            var root = document.RootElement;
            if (root.ValueKind != JsonValueKind.Object)
            {
                error = "插件清单必须是 JSON 对象。";
                return false;
            }

            var id = ReadString(root, "id").Trim();
            var version = ReadString(root, "version").Trim();
            var name = NormalizeInlineText(ReadString(root, "name"));
            var entryRaw = ReadString(root, "entry").Trim();
            if (!IsSafeSegment(id) || id.Length > 128)
            {
                error = "插件清单的 id 无效或不安全。";
                return false;
            }
            if (!IsSafeSegment(version) || version.Length > 64)
            {
                error = "插件清单的 version 无效或不安全。";
                return false;
            }
            if (name.Length == 0)
            {
                error = "插件清单缺少名称（name）。";
                return false;
            }
            if (name.Length > 160) name = name[..160];
            var entry = NormalizeManifestPath(entryRaw);
            if (entry is null)
            {
                error = "插件清单的入口文件路径（entry）无效。";
                return false;
            }
            string? webEntry = null;
            var webEntryRaw = ReadString(root, "webEntry").Trim();
            if (webEntryRaw.Length > 0)
            {
                webEntry = NormalizeManifestPath(webEntryRaw);
                if (webEntry is null)
                {
                    error = "插件清单的网页入口路径（webEntry）无效。";
                    return false;
                }
            }

            var parsed = new PackageManifest
            {
                Id = id,
                Version = version,
                Name = name,
                Entry = entry,
                WebEntry = webEntry,
                Author = Truncate(NormalizeInlineText(ReadString(root, "author")), 100),
                Description = Truncate(NormalizeInlineText(ReadString(root, "description")), 600),
                Runtime = Truncate(NormalizeInlineText(ReadString(root, "runtime")), 40),
                ApiVersion = ReadInt(root, "apiVersion"),
                ManifestVersion = ReadNullableInt(root, "manifestVersion"),
            };
            ReadStringArray(root, "permissions", parsed.Permissions, 40, 80);
            ReadStringArray(root, "contributions", parsed.Contributions, 40, 80);
            ReadStringArray(root, "tags", parsed.Tags, 20, 48);

            if (root.TryGetProperty("dependencies", out var dependenciesElement))
            {
                if (dependenciesElement.ValueKind != JsonValueKind.Object)
                {
                    error = "插件清单的 dependencies 必须是对象（插件 id → 版本约束）。";
                    return false;
                }
                foreach (var property in dependenciesElement.EnumerateObject())
                {
                    var dependencyId = property.Name.Trim();
                    if (!PluginDependencyRules.IsValidPluginId(dependencyId))
                    {
                        error = $"插件清单的 dependencies 含无效插件标识：{property.Name}";
                        return false;
                    }
                    if (property.Value.ValueKind != JsonValueKind.String)
                    {
                        error = $"插件清单的 dependencies.{dependencyId} 必须是版本约束字符串。";
                        return false;
                    }
                    var constraint = (property.Value.GetString() ?? string.Empty).Trim();
                    if (!parsed.Dependencies.TryAdd(dependencyId, constraint))
                    {
                        error = $"插件清单的 dependencies 含重复依赖：{dependencyId}";
                        return false;
                    }
                }
                if (!PluginDependencyRules.TryValidateDependencyMap(id, parsed.Dependencies, out var dependencyError))
                {
                    error = dependencyError;
                    return false;
                }
            }

            if (root.TryGetProperty("platform", out var platformElement))
            {
                if (!PluginPlatformPolicy.TryParse(platformElement, id, parsed.Contributions, out var platformDescriptor, out var platformError))
                {
                    error = platformError;
                    return false;
                }
                parsed.Platform = platformDescriptor;
            }

            // 贡献点与权限同表校验：例如声明 desktop.capsule 却没有 desktop.capsule 权限的包不能导入，
            // 即使绕过导入直接放进安装目录，也会在枚举阶段被拒绝，FindRuntimePackage 永远查不到它。
            var permissionError = PluginContributions.FirstPermissionError(parsed.Contributions, parsed.Permissions);
            if (permissionError is not null)
            {
                error = permissionError;
                return false;
            }

            manifest = parsed;
            return true;
        }
        catch (JsonException)
        {
            error = "插件清单不是有效的 JSON。";
            return false;
        }
    }

    private static string? NormalizeZipEntryPath(string rawName)
    {
        var name = rawName.Replace('\\', '/');
        if (name.StartsWith('/')) return null;
        if (name.Length >= 2 && name[1] == ':') return null;
        var parts = name.Split('/', StringSplitOptions.RemoveEmptyEntries);
        if (parts.Length == 0) return null;
        foreach (var part in parts)
        {
            if (!IsSafeSegment(part)) return null;
        }
        var normalized = string.Join('/', parts);
        return normalized.Length > MaxPathLength ? null : normalized;
    }

    private static string? NormalizeManifestPath(string rawPath)
    {
        if (string.IsNullOrWhiteSpace(rawPath)) return null;
        var name = rawPath.Replace('\\', '/');
        if (name.StartsWith('/')) return null;
        if (name.Length >= 2 && name[1] == ':') return null;
        var parts = name.Split('/', StringSplitOptions.RemoveEmptyEntries);
        if (parts.Length == 0) return null;
        foreach (var part in parts)
        {
            if (!IsSafeSegment(part)) return null;
        }
        var normalized = string.Join('/', parts);
        return normalized.Length > MaxPathLength ? null : normalized;
    }

    private static bool IsSafeSegment(string segment)
    {
        if (string.IsNullOrEmpty(segment)) return false;
        if (segment.Length > 128) return false;
        if (segment == "." || segment == "..") return false;
        if (segment.EndsWith(' ') || segment.EndsWith('.')) return false;
        if (segment.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0) return false;
        if (segment.Any(char.IsControl)) return false;
        var dot = segment.IndexOf('.');
        var stem = dot >= 0 ? segment[..dot] : segment;
        if (ReservedDeviceNames.Contains(stem, StringComparer.OrdinalIgnoreCase)) return false;
        return true;
    }

    private static bool IsSymbolicLink(ZipArchiveEntry entry)
    {
        const int unixFileTypeMask = 0xF000;
        const int unixSymbolicLink = 0xA000;
        var unixMode = (entry.ExternalAttributes >> 16) & unixFileTypeMask;
        return unixMode == unixSymbolicLink;
    }

    private static string ReadString(JsonElement root, string name)
    {
        return root.TryGetProperty(name, out var value) && value.ValueKind == JsonValueKind.String
            ? value.GetString() ?? string.Empty
            : string.Empty;
    }

    private static int ReadInt(JsonElement root, string name)
    {
        return root.TryGetProperty(name, out var value)
            && value.ValueKind == JsonValueKind.Number
            && value.TryGetInt32(out var number)
            && number >= 0 ? number : 0;
    }

    private static int? ReadNullableInt(JsonElement root, string name)
    {
        return root.TryGetProperty(name, out var value)
            && value.ValueKind == JsonValueKind.Number
            && value.TryGetInt32(out var number)
            && number >= 0 ? number : null;
    }

    private static void ReadStringArray(JsonElement root, string name, List<string> target, int maxItems, int maxLength)
    {
        if (!root.TryGetProperty(name, out var value) || value.ValueKind != JsonValueKind.Array) return;
        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var item in value.EnumerateArray())
        {
            if (target.Count >= maxItems) break;
            if (item.ValueKind != JsonValueKind.String) continue;
            var text = Truncate(NormalizeInlineText(item.GetString()), maxLength);
            if (text.Length == 0 || !seen.Add(text)) continue;
            target.Add(text);
        }
    }

    private static string NormalizeInlineText(string? value)
    {
        if (string.IsNullOrEmpty(value)) return string.Empty;
        var builder = new StringBuilder(value.Length);
        var pendingSpace = false;
        foreach (var character in value.Trim())
        {
            if (char.IsWhiteSpace(character) || char.IsControl(character))
            {
                pendingSpace = builder.Length > 0;
                continue;
            }
            if (pendingSpace)
            {
                builder.Append(' ');
                pendingSpace = false;
            }
            builder.Append(character);
        }
        return builder.ToString();
    }

    private static string Truncate(string value, int maxLength)
    {
        return value.Length <= maxLength ? value : value[..maxLength];
    }
}
