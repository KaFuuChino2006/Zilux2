using System.IO;
using Zilux2.Online;

namespace Zilux2;

/// <summary>
/// 按平台插件隔离的凭据仓：&lt;数据根&gt;/plugin-data/&lt;pluginId&gt;/account.json。
/// 平台插件是账号凭据的所有者：只有其已安装、启用且依赖闭环时 AccountStore 才会读写该仓；
/// 卸载插件（Purge）会删除该插件目录下的全部凭据，并通知 AccountStore 重新加载内存视图。
/// </summary>
internal static class PluginCredentialVault
{
    private static readonly object Sync = new();
    private static string _dataRoot = Path.Combine(HostFolders.Root, "plugin-data");
    private static Func<string, string?> _ownerResolver = _ => null;
    private static Func<string, string?> _activeOwnerResolver = _ => null;
    private static Func<string, bool> _ownerPluginActiveResolver = _ => false;
    private static long _generation;

    public static long Generation
    {
        get { lock (Sync) return _generation; }
    }

    public static bool IsConfigured
    {
        get { lock (Sync) return _generation > 0; }
    }

    public static string DataRoot
    {
        get { lock (Sync) return _dataRoot; }
    }

    /// <summary>
    /// 配置凭据仓。ownerResolver：平台 source → 声明 platform.login.&lt;source&gt; 的插件 id；
    /// activeResolver：source → 该所有者插件当前是否启用且依赖闭环；
    /// ownerActiveResolver：插件 id → 该插件当前是否已安装、启用且依赖闭环。
    /// </summary>
    public static void Configure(
        string dataRoot,
        Func<string, string?> ownerResolver,
        Func<string, string?> activeResolver,
        Func<string, bool> ownerActiveResolver)
    {
        lock (Sync)
        {
            _dataRoot = Path.GetFullPath(string.IsNullOrWhiteSpace(dataRoot) ? Path.Combine(HostFolders.Root, "plugin-data") : dataRoot);
            _ownerResolver = ownerResolver ?? (_ => null);
            _activeOwnerResolver = activeResolver ?? (_ => null);
            _ownerPluginActiveResolver = ownerActiveResolver ?? (_ => false);
            _generation++;
        }
    }

    /// <summary>插件目录安装/卸载/启停变化后调用，令 AccountStore 下次访问时重新按新状态加载。</summary>
    public static void NotifyCatalogChanged()
    {
        lock (Sync)
        {
            _generation++;
        }
    }

    public static string? OwnerOf(string source)
    {
        if (string.IsNullOrWhiteSpace(source)) return null;
        Func<string, string?> resolver;
        lock (Sync) resolver = _ownerResolver;
        try { return resolver(source); }
        catch (Exception exception) { OnlineHttp.Warn("[vault] owner resolve failed: " + exception.Message); return null; }
    }

    public static bool IsOwnerActive(string source)
    {
        if (string.IsNullOrWhiteSpace(source)) return false;
        Func<string, string?> resolver;
        lock (Sync) resolver = _activeOwnerResolver;
        try { return resolver(source) is { Length: > 0 } owner && IsSafeId(owner); }
        catch (Exception exception) { OnlineHttp.Warn("[vault] owner active check failed: " + exception.Message); return false; }
    }

    public static bool IsVaultOwnerActive(string pluginId)
    {
        if (!IsSafeId(pluginId)) return false;
        Func<string, bool> resolver;
        lock (Sync) resolver = _ownerPluginActiveResolver;
        try { return resolver(pluginId); }
        catch (Exception exception) { OnlineHttp.Warn("[vault] plugin active check failed: " + exception.Message); return false; }
    }

    public static string? VaultPath(string pluginId)
    {
        if (!IsSafeId(pluginId)) return null;
        lock (Sync)
        {
            return Path.Combine(_dataRoot, pluginId, "account.json");
        }
    }

    public static string PluginDataDirectory(string pluginId)
    {
        if (!IsSafeId(pluginId)) throw new ArgumentException("invalid plugin id", nameof(pluginId));
        lock (Sync) return Path.Combine(_dataRoot, pluginId);
    }

    /// <summary>卸载插件时调用：删除该插件独占的数据目录（凭据、状态等），安全限定在 plugin-data 下。</summary>
    public static void Purge(string pluginId)
    {
        if (!IsSafeId(pluginId)) return;
        try
        {
            string root;
            lock (Sync) root = _dataRoot;
            var fullRoot = Path.GetFullPath(root).TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar) + Path.DirectorySeparatorChar;
            var target = Path.GetFullPath(Path.Combine(root, pluginId));
            if (!target.StartsWith(fullRoot, StringComparison.OrdinalIgnoreCase)) return;
            if (Directory.Exists(target))
            {
                Directory.Delete(target, recursive: true);
                OnlineHttp.Info($"[vault] purged plugin data plugin={pluginId}");
            }
        }
        catch (Exception exception) when (exception is IOException or UnauthorizedAccessException)
        {
            OnlineHttp.Warn($"[vault] purge failed plugin={pluginId}: {exception.Message}");
        }
        finally
        {
            NotifyCatalogChanged();
        }
    }

    private static bool IsSafeId(string? id)
    {
        if (string.IsNullOrEmpty(id) || id.Length > 128) return false;
        if (id is "." or "..") return false;
        if (id.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0) return false;
        if (id.Contains('/') || id.Contains('\\')) return false;
        return true;
    }
}
