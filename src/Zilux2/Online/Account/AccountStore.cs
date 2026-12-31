using System.IO;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Zilux2.Storage;

namespace Zilux2.Online.Account;

// Account persistence.
//
// 凭据由提供登录的平台插件自持：
//   宿主配置了 PluginCredentialVault 后，每个平台 source 的凭据只保存在其「所有者插件」
//   （清单中声明 platform.login.<source> 的插件）独占的数据目录 plugin-data/<pluginId>/account.json。
//   只有所有者插件处于已安装、已启用且依赖闭环时，AccountStore 才读取它的仓；插件停用后内存视图立即失效
//   （等同未登录），插件卸载时 PluginCredentialVault.Purge 删除整个目录。
//   升级迁移：首次进入凭据仓模式时，把旧版全局 account.json 中属于当前可用平台插件的条目迁到各自插件仓，
//   其余条目（未安装/已停用所有者的平台）继续留在旧文件，等待对应插件启用后再迁移。
//
// 未配置凭据仓时（单元测试 / 脚本直接 new AccountStore(path)），退回单文件模式，
// 沿用旧契约：指定路径 + DPAPI(CurrentUser) 加密 cookie。任何读取/解密问题都降级为「未登录」。
internal sealed class AccountStore : IDisposable
{
    // Same escape hatch style as the other services: lets scripts point at a throwaway profile.
    private const string PathOverrideVariable = "ZILUX2_ACCOUNT_PATH";
    private const int DocumentVersion = 1;
    private const long NotLoaded = long.MinValue;

    private readonly string _path;
    private readonly object _gate = new();
    private Dictionary<string, StoredAccount> _accounts = new(StringComparer.Ordinal);
    private readonly HashSet<string> _dirtyOwners = new(StringComparer.OrdinalIgnoreCase);
    private bool _dirty;
    private bool _disposed;
    private long _loadedGeneration = NotLoaded;

    public AccountStore(string? pathOverride = null)
    {
        var configured = pathOverride ?? Environment.GetEnvironmentVariable(PathOverrideVariable);
        _path = Path.GetFullPath(
            string.IsNullOrWhiteSpace(configured)
                ? Path.Combine(HostFolders.Root, "account.json")
                : configured);
    }

    /// <summary>旧版全局凭据文件路径；凭据仓模式下它只保留尚未归属于任何可用平台插件的迁移残留。</summary>
    public string FilePath => _path;

    public void Load()
    {
        lock (_gate)
        {
            _loadedGeneration = NotLoaded;
            EnsureFreshLocked();
        }
    }

    public AccountInfo? GetAccountInfo(string source)
    {
        lock (_gate)
        {
            EnsureFreshLocked();
            if (!_accounts.TryGetValue(source, out var stored))
            {
                return null;
            }

            return new AccountInfo
            {
                Source = source,
                LoggedIn = true,
                Nickname = stored.Nickname,
                AvatarDataUrl = stored.AvatarDataUrl,
                Vip = stored.Vip,
                UserId = stored.UserId,
            };
        }
    }

    public string? GetUserId(string source)
    {
        lock (_gate)
        {
            EnsureFreshLocked();
            return _accounts.TryGetValue(source, out var stored) ? stored.UserId : null;
        }
    }

    public string CookieHeader(string source, string host)
    {
        lock (_gate)
        {
            EnsureFreshLocked();
            if (!_accounts.TryGetValue(source, out var stored))
            {
                return string.Empty;
            }

            var cookies = TryUnprotect(stored.Cookie);
            return cookies is null ? string.Empty : CookieJar.BuildHeader(cookies, host);
        }
    }

    // Profile refresh (nickname / avatar / vip) reuses the persisted cookie list: a stale or
    // expired login simply yields null and keeps the previous stored profile.
    public IReadOnlyList<StoredCookie>? GetCookies(string source)
    {
        lock (_gate)
        {
            EnsureFreshLocked();
            return _accounts.TryGetValue(source, out var stored) ? TryUnprotect(stored.Cookie) : null;
        }
    }

    public void UpdateProfile(string source, AccountInfo info)
    {
        lock (_gate)
        {
            EnsureFreshLocked();
            if (!_accounts.TryGetValue(source, out var stored))
            {
                return;
            }

            _accounts[source] = stored with
            {
                Nickname = info.Nickname,
                AvatarDataUrl = info.AvatarDataUrl,
                Vip = info.Vip,
                UserId = info.UserId,
                UpdatedAt = DateTimeOffset.UtcNow.ToString("O"),
            };
            MarkDirtyLocked(source);
            OnlineHttp.Info($"[account] profile refreshed source={source} nickname={info.Nickname ?? "-"} vip={info.Vip?.ToString() ?? "unknown"}");
            SaveLocked();
        }
    }

    public void SaveLogin(string source, AccountInfo info, System.Net.CookieContainer container) =>
        SaveLogin(source, info, CookieJar.Snapshot(container));

    // Cookie paste import revalidates a raw Cookie header, so it never has a live CookieContainer;
    // persisting the parsed list keeps the exact same DPAPI-protected storage path.
    public void SaveLogin(string source, AccountInfo info, IReadOnlyList<StoredCookie> cookies)
    {
        if (cookies.Count == 0)
        {
            throw new AccountException("upstream-failed", "登录成功但平台没有返回凭据，请重试");
        }

        lock (_gate)
        {
            EnsureFreshLocked();
            string? owner = null;
            if (PluginCredentialVault.IsConfigured)
            {
                // 凭据必须落在声明 platform.login.<source> 且当前启用、依赖闭环的平台插件自己的仓里。
                owner = PluginCredentialVault.OwnerOf(source);
                if (owner is null || !PluginCredentialVault.IsOwnerActive(source))
                {
                    throw new AccountException(
                        "plugin-disabled",
                        owner is null
                            ? "没有已安装的平台插件声明可以保存这个平台的登录凭据。"
                            : "对应的平台插件已停用或缺少已启用的前置插件，无法保存登录凭据。",
                        409);
                }
            }

            _accounts[source] = new StoredAccount
            {
                Nickname = info.Nickname,
                AvatarDataUrl = info.AvatarDataUrl,
                Vip = info.Vip,
                UserId = info.UserId,
                Cookie = Protect(CookieJar.Serialize(cookies)),
                UpdatedAt = DateTimeOffset.UtcNow.ToString("O"),
            };
            _dirty = true;
            if (owner is not null) _dirtyOwners.Add(owner);
            OnlineHttp.Info($"[account] login source={source} nickname={info.Nickname ?? "-"} vip={info.Vip?.ToString() ?? "unknown"}");
            SaveLocked();
        }
    }

    public bool Remove(string source)
    {
        lock (_gate)
        {
            EnsureFreshLocked();
            var removed = _accounts.Remove(source);
            if (removed)
            {
                _dirty = true;
                MarkDirtyLocked(source);
                OnlineHttp.Info($"[account] logout source={source}");
            }

            SaveLocked();
            return removed;
        }
    }

    public void Dispose()
    {
        if (_disposed)
        {
            return;
        }

        _disposed = true;
        lock (_gate)
        {
            if (_loadedGeneration != NotLoaded) SaveLocked();
        }
    }

    private void MarkDirtyLocked(string source)
    {
        if (!PluginCredentialVault.IsConfigured) return;
        var owner = PluginCredentialVault.OwnerOf(source);
        if (!string.IsNullOrEmpty(owner)) _dirtyOwners.Add(owner);
    }

    private void EnsureFreshLocked()
    {
        if (PluginCredentialVault.IsConfigured)
        {
            if (_loadedGeneration != PluginCredentialVault.Generation)
            {
                ReloadVaultLocked();
            }
            return;
        }

        if (_loadedGeneration == NotLoaded)
        {
            LoadLegacyLocked();
            _loadedGeneration = 0;
        }
    }

    private void LoadLegacyLocked()
    {
        _accounts = new Dictionary<string, StoredAccount>(StringComparer.Ordinal);
        _dirty = false;

        if (!File.Exists(_path))
        {
            OnlineHttp.Info($"[account] load path={_path} entries=0 (file missing)");
            return;
        }

        try
        {
            var json = File.ReadAllText(_path, Encoding.UTF8);
            var document = JsonSerializer.Deserialize(json, AccountJsonContext.Default.AccountStoreDocument);
            if (document is null || document.Version != DocumentVersion)
            {
                OnlineHttp.Warn($"[account] load failed path={_path} err=unsupported document");
                RemoveCorruptFile();
                return;
            }

            foreach (var pair in document.Accounts)
            {
                if (!AccountSources.IsKnown(pair.Key))
                {
                    continue;
                }

                var cookies = TryUnprotect(pair.Value.Cookie);
                if (cookies is null || cookies.Count == 0)
                {
                    // Keep the rest of the document; only this source is logged out.
                    OnlineHttp.Warn($"[account] load failed path={_path} source={pair.Key} err=cookie decrypt");
                    _dirty = true;
                    continue;
                }

                _accounts[pair.Key] = pair.Value;
            }

            OnlineHttp.Info($"[account] load path={_path} entries={_accounts.Count}");
            if (_dirty)
            {
                SaveLocked();
            }
        }
        catch (Exception exception) when (exception is IOException or UnauthorizedAccessException or JsonException)
        {
            OnlineHttp.Warn($"[account] load failed path={_path} err={exception.GetType().Name}: {exception.Message}");
            RemoveCorruptFile();
        }
    }

    // 凭据仓模式：按当前插件目录状态（generation 变化触发）重建内存账号视图。
    private void ReloadVaultLocked()
    {
        _accounts = new Dictionary<string, StoredAccount>(StringComparer.Ordinal);
        _dirty = false;
        _dirtyOwners.Clear();
        try
        {
            MigrateLegacyFileLocked();
            foreach (var source in AccountSources.All)
            {
                var owner = PluginCredentialVault.OwnerOf(source);
                if (owner is null || !PluginCredentialVault.IsOwnerActive(source)) continue;
                var vaultPath = PluginCredentialVault.VaultPath(owner);
                if (vaultPath is null) continue;
                foreach (var pair in ReadVaultLocked(vaultPath))
                {
                    _accounts[pair.Key] = pair.Value;
                }
            }
            OnlineHttp.Info($"[account] vault load entries={_accounts.Count} generation={PluginCredentialVault.Generation}");
        }
        finally
        {
            _loadedGeneration = PluginCredentialVault.Generation;
        }
    }

    private void MigrateLegacyFileLocked()
    {
        if (!File.Exists(_path)) return;
        try
        {
            var json = File.ReadAllText(_path, Encoding.UTF8);
            var document = JsonSerializer.Deserialize(json, AccountJsonContext.Default.AccountStoreDocument);
            if (document is null || document.Version != DocumentVersion)
            {
                OnlineHttp.Warn($"[account] migrate skipped: unsupported legacy document");
                return;
            }

            var remaining = new Dictionary<string, StoredAccount>(StringComparer.Ordinal);
            var migratedByOwner = new Dictionary<string, Dictionary<string, StoredAccount>>(StringComparer.OrdinalIgnoreCase);
            var changed = false;
            foreach (var pair in document.Accounts)
            {
                if (!AccountSources.IsKnown(pair.Key)) { changed = true; continue; }
                var cookies = TryUnprotect(pair.Value.Cookie);
                if (cookies is null || cookies.Count == 0)
                {
                    OnlineHttp.Warn($"[account] migrate dropped undecryptable source={pair.Key}");
                    changed = true;
                    continue;
                }

                var owner = PluginCredentialVault.OwnerOf(pair.Key);
                if (owner is not null && PluginCredentialVault.IsOwnerActive(pair.Key))
                {
                    if (!migratedByOwner.TryGetValue(owner, out var entries))
                    {
                        entries = new Dictionary<string, StoredAccount>(StringComparer.Ordinal);
                        migratedByOwner[owner] = entries;
                    }
                    entries[pair.Key] = pair.Value;
                    changed = true;
                }
                else
                {
                    // 没有可用所有者（未安装或被停用）：继续留在旧文件，等平台插件启用后再迁移。
                    remaining[pair.Key] = pair.Value;
                }
            }

            foreach (var group in migratedByOwner)
            {
                var vaultPath = PluginCredentialVault.VaultPath(group.Key);
                if (vaultPath is null)
                {
                    foreach (var pair in group.Value) remaining[pair.Key] = pair.Value;
                    continue;
                }
                var existing = ReadVaultLocked(vaultPath);
                var moved = 0;
                foreach (var pair in group.Value)
                {
                    if (existing.ContainsKey(pair.Key)) continue; // 插件仓已有更新凭据：以插件仓为准
                    existing[pair.Key] = pair.Value;
                    moved++;
                }
                try
                {
                    WriteDocumentLocked(vaultPath, existing);
                    OnlineHttp.Info($"[account] migrated source entries into plugin vault plugin={group.Key} moved={moved}");
                }
                catch (Exception exception) when (exception is IOException or UnauthorizedAccessException)
                {
                    OnlineHttp.Warn($"[account] migrate vault write failed plugin={group.Key}: {exception.Message}");
                    foreach (var pair in group.Value) remaining[pair.Key] = pair.Value;
                }
            }

            if (!changed) return;
            if (remaining.Count == 0)
            {
                try
                {
                    if (File.Exists(_path)) File.Delete(_path);
                }
                catch (Exception exception) when (exception is IOException or UnauthorizedAccessException)
                {
                    OnlineHttp.Warn($"[account] legacy file delete failed: {exception.Message}");
                }
            }
            else
            {
                try
                {
                    WriteDocumentLocked(_path, remaining);
                }
                catch (Exception exception) when (exception is IOException or UnauthorizedAccessException)
                {
                    OnlineHttp.Warn($"[account] legacy file rewrite failed: {exception.Message}");
                }
            }
        }
        catch (Exception exception) when (exception is IOException or UnauthorizedAccessException or JsonException)
        {
            OnlineHttp.Warn($"[account] migrate failed err={exception.GetType().Name}: {exception.Message}");
        }
    }

    private static Dictionary<string, StoredAccount> ReadVaultLocked(string path)
    {
        var result = new Dictionary<string, StoredAccount>(StringComparer.Ordinal);
        if (!File.Exists(path)) return result;
        try
        {
            var json = File.ReadAllText(path, Encoding.UTF8);
            var document = JsonSerializer.Deserialize(json, AccountJsonContext.Default.AccountStoreDocument);
            if (document is null || document.Version != DocumentVersion)
            {
                OnlineHttp.Warn($"[account] vault read failed path={path} err=unsupported document");
                return result;
            }
            foreach (var pair in document.Accounts)
            {
                if (!AccountSources.IsKnown(pair.Key)) continue;
                var cookies = TryUnprotect(pair.Value.Cookie);
                if (cookies is null || cookies.Count == 0)
                {
                    OnlineHttp.Warn($"[account] vault entry undecryptable path={path} source={pair.Key}");
                    continue;
                }
                result[pair.Key] = pair.Value;
            }
        }
        catch (Exception exception) when (exception is IOException or UnauthorizedAccessException or JsonException)
        {
            OnlineHttp.Warn($"[account] vault read failed path={path} err={exception.GetType().Name}: {exception.Message}");
        }
        return result;
    }

    private static void WriteDocumentLocked(string path, Dictionary<string, StoredAccount> entries)
    {
        var document = new AccountStoreDocument
        {
            Accounts = new Dictionary<string, StoredAccount>(entries, StringComparer.Ordinal),
        };
        var json = JsonSerializer.Serialize(document, AccountJsonContext.Default.AccountStoreDocument);
        var directory = Path.GetDirectoryName(path);
        if (!string.IsNullOrEmpty(directory)) Directory.CreateDirectory(directory);
        // 固定 ".tmp" 名字在两个写入方并发时会互踩：AtomicFile 用 GUID 临时名 + 原子覆盖。
        AtomicFile.WriteAllText(path, json, new UTF8Encoding(encoderShouldEmitUTF8Identifier: false));
    }

    private void SaveLocked()
    {
        if (PluginCredentialVault.IsConfigured)
        {
            SaveVaultsLocked();
            return;
        }

        if (!_dirty)
        {
            return;
        }

        try
        {
            WriteDocumentLocked(_path, _accounts);
            _dirty = false;
            OnlineHttp.Info($"[account] save path={_path} entries={_accounts.Count}");
        }
        catch (Exception exception) when (exception is IOException or UnauthorizedAccessException)
        {
            OnlineHttp.Error($"[account] save failed path={_path}", exception);
        }
    }

    private void SaveVaultsLocked()
    {
        _dirty = false;
        if (_dirtyOwners.Count == 0) return;
        foreach (var owner in _dirtyOwners.ToList())
        {
            // 所有者插件已停用/卸载：不回写其仓（仓内容冻结，重新启用后按仓加载；卸载走 Purge）。
            if (!PluginCredentialVault.IsVaultOwnerActive(owner)) continue;
            var vaultPath = PluginCredentialVault.VaultPath(owner);
            if (vaultPath is null) continue;
            var entries = new Dictionary<string, StoredAccount>(StringComparer.Ordinal);
            foreach (var pair in _accounts)
            {
                if (string.Equals(PluginCredentialVault.OwnerOf(pair.Key), owner, StringComparison.OrdinalIgnoreCase))
                {
                    entries[pair.Key] = pair.Value;
                }
            }
            try
            {
                WriteDocumentLocked(vaultPath, entries);
                _dirtyOwners.Remove(owner);
                OnlineHttp.Info($"[account] vault save plugin={owner} entries={entries.Count}");
            }
            catch (Exception exception) when (exception is IOException or UnauthorizedAccessException)
            {
                OnlineHttp.Error($"[account] vault save failed plugin={owner}", exception);
            }
        }
    }

    private void RemoveCorruptFile()
    {
        try
        {
            if (File.Exists(_path))
            {
                File.Delete(_path);
            }
        }
        catch (Exception exception) when (exception is IOException or UnauthorizedAccessException)
        {
            OnlineHttp.Warn($"[account] corrupt file delete failed: {exception.Message}");
        }

        _accounts.Clear();
        _dirty = false;
    }

    private static string Protect(string plainText)
    {
        var protectedBytes = ProtectedData.Protect(
            Encoding.UTF8.GetBytes(plainText),
            optionalEntropy: null,
            DataProtectionScope.CurrentUser);
        return Convert.ToBase64String(protectedBytes);
    }

    private static List<StoredCookie>? TryUnprotect(string protectedBase64)
    {
        try
        {
            var plain = ProtectedData.Unprotect(
                Convert.FromBase64String(protectedBase64),
                optionalEntropy: null,
                DataProtectionScope.CurrentUser);
            return CookieJar.Parse(Encoding.UTF8.GetString(plain));
        }
        catch (Exception exception) when (exception is CryptographicException or FormatException or ArgumentException)
        {
            return null;
        }
    }
}
