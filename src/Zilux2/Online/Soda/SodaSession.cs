using System.IO;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using Zilux2.Storage;

namespace Zilux2.Online.Soda;

/// <summary>
/// 汽水音乐的登录态：只有 cookie（<c>.qishui.com</c> 域），落在
/// <c>%LOCALAPPDATA%\Zilux2\soda-session.json</c>，重启后自动带回去。
///
/// 来源有两处（见 <c>_qishui/docs/auth.md</c>）：
///   1. 扫码登录：passport 的 <c>get_qrcode</c> / <c>check_qrconnect</c>，成功后服务端 Set-Cookie；
///   2. 本机客户端导入：读 <c>%APPDATA%\SodaMusic\Network\Cookies</c>（Chromium v10 + DPAPI 解密）。
///
/// 客户端只真正读四个 cookie（<c>sessionid</c>/<c>sessionid_ss</c>/<c>passport_csrf_token</c>/<c>ttwid</c>），
/// 其余（<c>sid_tt</c>/<c>sid_guard</c>/<c>uid_tt</c>…）靠整包转发即可，所以这里不做白名单过滤。
/// </summary>
internal static class SodaSession
{
    private const string CookieFileName = "soda-session.json";
    private const int SessionFileVersion = 1;

    private static readonly object Gate = new();

    private static readonly Dictionary<string, string> Cookies = new(StringComparer.OrdinalIgnoreCase);

    static SodaSession()
    {
        Load();
    }

    /// <summary>会话是否可用（以 <c>sessionid</c> 为准；<c>sessionid_ss</c> 是它的 https 版本）。</summary>
    internal static bool IsLoggedIn
    {
        get
        {
            lock (Gate)
            {
                return Cookies.ContainsKey("sessionid") || Cookies.ContainsKey("sessionid_ss");
            }
        }
    }

    internal static string CookieHeader
    {
        get
        {
            lock (Gate)
            {
                return Cookies.Count == 0
                    ? string.Empty
                    : string.Join("; ", Cookies.Select(pair => pair.Key + "=" + pair.Value));
            }
        }
    }

    /// <summary>按名字取一个 cookie 值（不存在返回 null）。</summary>
    internal static string? Get(string name)
    {
        lock (Gate)
        {
            return Cookies.TryGetValue(name, out var value) ? value : null;
        }
    }

    internal static IReadOnlyDictionary<string, string> Snapshot()
    {
        lock (Gate)
        {
            return new Dictionary<string, string>(Cookies, StringComparer.OrdinalIgnoreCase);
        }
    }

    internal static void Apply(IEnumerable<KeyValuePair<string, string>> pairs)
    {
        var changed = false;
        lock (Gate)
        {
            foreach (var (name, value) in pairs)
            {
                if (string.IsNullOrWhiteSpace(name))
                {
                    continue;
                }

                Cookies[name.Trim()] = value;
                changed = true;
            }
        }

        if (changed)
        {
            Save();
        }
    }

    /// <summary>从响应的 <c>Set-Cookie</c> 头里取 name/value（忽略属性）。</summary>
    internal static void ApplySetCookieHeaders(IEnumerable<string> setCookieHeaders)
    {
        var pairs = new List<KeyValuePair<string, string>>();
        foreach (var header in setCookieHeaders)
        {
            var first = header.Split(';', 2)[0];
            var index = first.IndexOf('=', StringComparison.Ordinal);
            if (index <= 0)
            {
                continue;
            }

            pairs.Add(new KeyValuePair<string, string>(first[..index], first[(index + 1)..]));
        }

        if (pairs.Count > 0)
        {
            Apply(pairs);
        }
    }

    internal static void Clear()
    {
        lock (Gate)
        {
            Cookies.Clear();
        }

        try
        {
            var path = FilePath();
            if (File.Exists(path))
            {
                File.Delete(path);
            }
        }
        catch (Exception exception) when (exception is IOException or UnauthorizedAccessException)
        {
            // 删不掉就留着，下次登录会覆盖。
        }
    }

    private static string FilePath()
    {
        var directory = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "Zilux2");
        Directory.CreateDirectory(directory);
        return Path.Combine(directory, CookieFileName);
    }

    /// <summary>会话文件路径（探针用它验证落盘往返；生产代码不要直接读写）。</summary>
    internal static string StorePath => FilePath();

    /// <summary>从磁盘重新读入会话（探针改写过文件后用它把内存状态还原回去）。</summary>
    internal static void Reload()
    {
        lock (Gate)
        {
            Cookies.Clear();
            Load();
        }
    }

    private static void Load()
    {
        try
        {
            var path = FilePath();
            if (!File.Exists(path))
            {
                return;
            }

            var root = JsonNode.Parse(File.ReadAllText(path));
            JsonObject? cookies = null;
            var legacyPlaintext = false;

            if (root?["dpapi"] is JsonValue protectedNode &&
                protectedNode.TryGetValue<string>(out var protectedBase64))
            {
                // 当前格式：{"v":1,"dpapi":"<base64>"}，DPAPI(CurrentUser) 加密的整段 JSON。
                var plain = ProtectedData.Unprotect(
                    Convert.FromBase64String(protectedBase64),
                    optionalEntropy: null,
                    DataProtectionScope.CurrentUser);
                var inner = JsonNode.Parse(Encoding.UTF8.GetString(plain));
                cookies = inner?["cookies"] as JsonObject;
            }
            else if (root?["cookies"] is JsonObject plaintextCookies)
            {
                // 旧版本是明文 JSON：先按老格式读出来，下面立刻加密重写。
                cookies = plaintextCookies;
                legacyPlaintext = true;
            }

            if (cookies is null)
            {
                return;
            }

            foreach (var (name, value) in cookies)
            {
                if (value is not null && !string.IsNullOrWhiteSpace(name))
                {
                    Cookies[name] = value.ToString();
                }
            }

            if (legacyPlaintext)
            {
                Save();
            }
        }
        catch (Exception exception) when (exception is IOException or JsonException or UnauthorizedAccessException
            or CryptographicException or FormatException or ArgumentException)
        {
            // 会话文件损坏就当未登录，不影响匿名搜索/播放。
        }
    }

    private static void Save()
    {
        try
        {
            JsonObject cookies;
            lock (Gate)
            {
                cookies = new JsonObject();
                foreach (var (name, value) in Cookies)
                {
                    cookies[name] = value;
                }
            }

            var payload = new JsonObject
            {
                ["saved_at"] = DateTimeOffset.Now.ToString("O"),
                ["cookies"] = cookies,
            };
            var plain = Encoding.UTF8.GetBytes(
                payload.ToJsonString(new JsonSerializerOptions { WriteIndented = true }));
            var protectedBytes = ProtectedData.Protect(
                plain,
                optionalEntropy: null,
                DataProtectionScope.CurrentUser);
            var envelope = new JsonObject
            {
                ["v"] = SessionFileVersion,
                ["dpapi"] = Convert.ToBase64String(protectedBytes),
            };
            // 原子写：临时文件 + Move，避免写一半断电留下半截会话。
            AtomicFile.WriteAllBytes(FilePath(), Encoding.UTF8.GetBytes(envelope.ToJsonString()));
        }
        catch (Exception exception) when (exception is IOException or UnauthorizedAccessException or CryptographicException)
        {
            // 写失败只影响下次启动恢复。
        }
    }

    // ── 本机汽水客户端导入 ────────────────────────────────────────────────

    /// <summary>汽水客户端默认的 Chromium 配置目录。</summary>
    internal static string ClientDataDirectory => Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData),
        "SodaMusic");

    internal static string ClientCookiePath => Path.Combine(ClientDataDirectory, "Network", "Cookies");

    internal static string ClientLocalStatePath => Path.Combine(ClientDataDirectory, "Local State");

    /// <summary>
    /// 从本机汽水客户端读 cookie。客户端在跑时 Chromium 会独占 SQLite 文件，
    /// 这时复制会失败——先把文件复制到临时目录再读，仍然失败就抛
    /// <see cref="SodaClientCookieException"/>，由调用方提示「先退出汽水音乐」。
    /// </summary>
    internal static async Task<int> ImportFromClientAsync(CancellationToken cancellationToken)
    {
        return await ImportFromClientAsync(closeClient: false, cancellationToken).ConfigureAwait(false);
    }

    /// <summary>
    /// <paramref name="closeClient"/> 为 true 时，遇到文件被占用会先关掉汽水客户端再重试一次
    /// （界面上「关闭汽水音乐并导入」按钮走这条，省得用户自己去托盘里找退出）。
    /// </summary>
    internal static async Task<int> ImportFromClientAsync(bool closeClient, CancellationToken cancellationToken)
    {
        var cookiePath = ClientCookiePath;
        if (!File.Exists(cookiePath))
        {
            throw new SodaClientCookieException("没找到本机汽水音乐的 cookie 文件：" + cookiePath);
        }

        var key = ReadLocalStateKey(ClientLocalStatePath);
        var temp = Path.Combine(Path.GetTempPath(), "zilux2-soda-" + Guid.NewGuid().ToString("N") + ".db");
        try
        {
            try
            {
                await CopyCookieDatabaseAsync(cookiePath, temp, cancellationToken).ConfigureAwait(false);
            }
            catch (Exception exception) when (closeClient && exception is IOException or UnauthorizedAccessException)
            {
                OnlineHttp.Info("[soda] cookie db locked, closing client then retry");
                SodaClientProcess.Close(TimeSpan.FromSeconds(6));
                SodaClientProcess.WaitForCookieDatabase(TimeSpan.FromSeconds(8));
                await CopyCookieDatabaseAsync(cookiePath, temp, cancellationToken).ConfigureAwait(false);
            }
        }
        catch (Exception exception) when (exception is IOException or UnauthorizedAccessException)
        {
            throw new SodaClientCookieException(
                "汽水音乐正在运行，cookie 文件被占用；请先退出汽水音乐再导入。",
                exception);
        }

        try
        {
            var cookies = ReadChromiumCookies(temp, key);
            if (cookies.Count == 0)
            {
                throw new SodaClientCookieException("本机汽水音乐的 cookie 库里没有 qishui.com 的登录态。");
            }

            Apply(cookies);
            return cookies.Count;
        }
        finally
        {
            try
            {
                File.Delete(temp);
            }
            catch (Exception exception) when (exception is IOException or UnauthorizedAccessException)
            {
                // 临时文件删不掉不影响结果。
            }
        }
    }

    private static async Task CopyCookieDatabaseAsync(string source, string target, CancellationToken cancellationToken)
    {
        await using var input = new FileStream(source, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
        await using var output = new FileStream(target, FileMode.Create, FileAccess.Write, FileShare.None);
        await input.CopyToAsync(output, cancellationToken).ConfigureAwait(false);
    }

    /// <summary>cookie 库是否已经不被占用（界面用来判断要不要提示「先退出客户端」）。</summary>
    internal static bool IsCookieDatabaseReadable()
    {
        try
        {
            using var stream = new FileStream(
                ClientCookiePath, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
            return stream.Length > 0;
        }
        catch (Exception exception) when (exception is IOException or UnauthorizedAccessException)
        {
            return false;
        }
    }

    internal static List<KeyValuePair<string, string>> ReadChromiumCookies(string dbPath, byte[]? key)
    {
        var results = new List<KeyValuePair<string, string>>();
        using var connection = new Microsoft.Data.Sqlite.SqliteConnection("Data Source=" + dbPath + ";Mode=ReadOnly;Pooling=False");
        connection.Open();
        using var command = connection.CreateCommand();
        command.CommandText = "SELECT host_key, name, value, encrypted_value FROM cookies WHERE host_key LIKE '%qishui.com'";
        using var reader = command.ExecuteReader();
        while (reader.Read())
        {
            var name = reader.GetString(1);
            if (reader.IsDBNull(2) || reader.GetString(2).Length == 0)
            {
                if (reader.IsDBNull(3))
                {
                    continue;
                }

                var encrypted = (byte[])reader.GetValue(3);
                var plain = DecryptChromiumValue(encrypted, key);
                if (plain is null)
                {
                    continue;
                }

                results.Add(new KeyValuePair<string, string>(name, plain));
            }
            else
            {
                results.Add(new KeyValuePair<string, string>(name, reader.GetString(2)));
            }
        }

        return results;
    }

    private static byte[]? ReadLocalStateKey(string localStatePath)
    {
        try
        {
            if (!File.Exists(localStatePath))
            {
                return null;
            }

            var node = JsonNode.Parse(File.ReadAllText(localStatePath));
            var encoded = node?["os_crypt"]?["encrypted_key"]?.ToString();
            if (string.IsNullOrEmpty(encoded))
            {
                return null;
            }

            var raw = Convert.FromBase64String(encoded);
            // 前缀 "DPAPI" 是 Chromium 自己加的。
            if (raw.Length <= 5)
            {
                return null;
            }

            return Unprotect(raw[5..]);
        }
        catch (Exception exception) when (exception is IOException or JsonException or FormatException or UnauthorizedAccessException)
        {
            return null;
        }
    }

    internal static string? DecryptChromiumValue(byte[] encrypted, byte[]? key)
    {
        try
        {
            if (encrypted.Length > 3 && encrypted[0] == (byte)'v' && encrypted[1] == (byte)'1' && encrypted[2] == (byte)'0')
            {
                if (key is null || key.Length == 0)
                {
                    return null;
                }

                var nonceLength = 12;
                var tagLength = 16;
                if (encrypted.Length < 3 + nonceLength + tagLength)
                {
                    return null;
                }

                var nonce = encrypted.AsSpan(3, nonceLength).ToArray();
                var cipher = encrypted.AsSpan(3 + nonceLength, encrypted.Length - 3 - nonceLength - tagLength).ToArray();
                var tag = encrypted.AsSpan(encrypted.Length - tagLength, tagLength).ToArray();
                var plain = new byte[cipher.Length];
                using var aes = new System.Security.Cryptography.AesGcm(key, tagLength);
                aes.Decrypt(nonce, cipher, tag, plain);
                return Encoding.UTF8.GetString(plain);
            }

            if (encrypted.Length > 0 && encrypted[0] == 0x01)
            {
                var unprotected = Unprotect(encrypted);
                return unprotected is null ? null : Encoding.UTF8.GetString(unprotected);
            }

            return null;
        }
        catch (Exception exception) when (exception is System.Security.Cryptography.CryptographicException or ArgumentException)
        {
            return null;
        }
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct DataBlob
    {
        public int Size;
        public IntPtr Data;
    }

    [DllImport("crypt32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool CryptUnprotectData(
        ref DataBlob input,
        IntPtr description,
        IntPtr entropy,
        IntPtr reserved,
        IntPtr prompt,
        int flags,
        out DataBlob output);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr LocalFree(IntPtr handle);

    private static byte[]? Unprotect(byte[] data)
    {
        if (data.Length == 0)
        {
            return null;
        }

        var input = new DataBlob { Size = data.Length, Data = Marshal.AllocHGlobal(data.Length) };
        try
        {
            Marshal.Copy(data, 0, input.Data, data.Length);
            if (!CryptUnprotectData(ref input, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero, 0, out var output))
            {
                return null;
            }

            try
            {
                var result = new byte[output.Size];
                Marshal.Copy(output.Data, result, 0, output.Size);
                return result;
            }
            finally
            {
                if (output.Data != IntPtr.Zero)
                {
                    LocalFree(output.Data);
                }
            }
        }
        finally
        {
            Marshal.FreeHGlobal(input.Data);
        }
    }
}

/// <summary>导入本机汽水客户端 cookie 失败（文件被占用 / 没登录 / 解密失败）。</summary>
internal sealed class SodaClientCookieException(string message, Exception? inner = null) : Exception(message, inner);
