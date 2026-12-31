using System.Net;
using System.Net.Sockets;
using System.IO;
using System.Security.Cryptography;
using System.Text;
using Zilux2.Settings;

namespace Zilux2;

/// <summary>
/// OBS 浏览器源用的回环静态服务。端口固定在本机回环地址，访问令牌在首次使用时随机生成并保存在用户数据目录。
/// 因此 OBS 只需添加一次浏览器源，之后重启 Zilux2 仍使用同一地址。令牌不随程序包分发，每台电脑独立。
/// 服务只提供歌词画面与只读状态，不提供播放、音量或远程控制接口，也不会监听非回环网卡。
/// </summary>
internal sealed class LiveLyricsServer : IDisposable
{
    internal const int FixedPort = 48620;
    private const string TokenFileName = "obs-lyrics.token";
    private readonly string _root;
    private readonly string _token;
    private readonly Func<string>? _pluginSnapshot;
    private readonly TcpListener _listener;
    private readonly CancellationTokenSource _cts = new();
    private readonly object _clientGate = new();
    private readonly HashSet<LiveStreamClient> _liveClients = new();
    private string _state = "{\"ready\":false}";
    private byte[] _stateBytes = Encoding.UTF8.GetBytes("{\"ready\":false}");
    private bool _disposed;

    internal string Url { get; }
    internal string StateUrl => $"{Url}/state";

    internal LiveLyricsServer(string webRoot, Func<string>? pluginSnapshot = null)
    {
        _root = Path.GetFullPath(webRoot);
        _pluginSnapshot = pluginSnapshot;
        _token = LoadOrCreateToken(Path.Combine(HostFolders.Root, TokenFileName));
        _listener = new TcpListener(IPAddress.Loopback, FixedPort);
        try { _listener.Start(); }
        catch (SocketException exception)
        {
            _cts.Dispose();
            throw new InvalidOperationException($"无法监听本机 127.0.0.1:{FixedPort}，请确认该端口未被其他程序占用。", exception);
        }
        Url = $"http://127.0.0.1:{FixedPort}/live/{_token}/";
        _ = Task.Run(AcceptLoopAsync);
    }

    private static string LoadOrCreateToken(string path)
    {
        try
        {
            if (File.Exists(path))
            {
                var existing = File.ReadAllText(path, Encoding.UTF8).Trim().ToLowerInvariant();
                if (existing.Length is >= 32 and <= 128 && existing.All(char.IsAsciiHexDigit)) return existing;
            }
            var directory = Path.GetDirectoryName(path);
            if (!string.IsNullOrEmpty(directory)) Directory.CreateDirectory(directory);
            var token = Convert.ToHexString(RandomNumberGenerator.GetBytes(24)).ToLowerInvariant();
            var temporary = path + ".tmp";
            File.WriteAllText(temporary, token, new UTF8Encoding(false));
            File.Move(temporary, path, true);
            return token;
        }
        catch (Exception exception)
        {
            HostLog.Error("[liveLyrics] persist loopback token failed", exception);
            throw new InvalidOperationException("无法在用户数据目录保存 OBS 浏览器源令牌，固定地址未启动。", exception);
        }
    }

    internal void Publish(string json)
    {
        if (string.IsNullOrWhiteSpace(json) || Encoding.UTF8.GetByteCount(json) > 16 * 1024 * 1024) return;
        Volatile.Write(ref _stateBytes, Encoding.UTF8.GetBytes(json));
        Volatile.Write(ref _state, json);
        lock (_clientGate)
        {
            foreach (var client in _liveClients) client.Wake();
        }
    }

    private async Task AcceptLoopAsync()
    {
        while (!_cts.IsCancellationRequested)
        {
            TcpClient client;
            try { client = await _listener.AcceptTcpClientAsync(_cts.Token).ConfigureAwait(false); }
            catch { break; }
            _ = Task.Run(() => ServeAsync(client));
        }
    }

    private async Task ServeAsync(TcpClient client)
    {
        using (client)
        {
            try
            {
                client.NoDelay = true;
                using var stream = client.GetStream();
                using var timeout = CancellationTokenSource.CreateLinkedTokenSource(_cts.Token);
                timeout.CancelAfter(TimeSpan.FromSeconds(8));
                var buffer = new byte[8192];
                var count = 0;
                while (count < buffer.Length)
                {
                    var read = await stream.ReadAsync(buffer.AsMemory(count), timeout.Token).ConfigureAwait(false);
                    if (read <= 0) break;
                    count += read;
                    if (Encoding.ASCII.GetString(buffer, 0, count).Contains("\r\n\r\n", StringComparison.Ordinal)) break;
                }
                var head = Encoding.ASCII.GetString(buffer, 0, count);
                var first = head.Split("\r\n", 2)[0].Split(' ');
                if (first.Length < 2) { await WriteAsync(stream, 400, "text/plain; charset=utf-8", Encoding.UTF8.GetBytes("Bad Request"), false, timeout.Token); return; }
                var method = first[0];
                var target = first[1];
                var question = target.IndexOf('?');
                if (question >= 0) target = target[..question];
                if (method != "GET" && method != "HEAD") { await WriteAsync(stream, 405, "text/plain; charset=utf-8", [], false, timeout.Token); return; }
                var headOnly = method == "HEAD";
                const string prefix = "/live/";
                if (!target.StartsWith(prefix, StringComparison.Ordinal))
                {
                    await ServeStaticAsync(stream, target, headOnly, timeout.Token).ConfigureAwait(false);
                    return;
                }
                var rest = target[prefix.Length..];
                var slash = rest.IndexOf('/');
                var supplied = slash < 0 ? rest : rest[..slash];
                if (!CryptographicOperations.FixedTimeEquals(Encoding.UTF8.GetBytes(supplied), Encoding.UTF8.GetBytes(_token)))
                {
                    await WriteAsync(stream, 404, "text/plain; charset=utf-8", Encoding.UTF8.GetBytes("Not Found"), headOnly, timeout.Token);
                    return;
                }
                if (slash < 0 || slash == rest.Length - 1)
                {
                    await ServeIndexAsync(stream, headOnly, timeout.Token);
                }
                else if (rest[(slash + 1)..] == "state")
                {
                    var json = Volatile.Read(ref _state);
                    await WriteAsync(stream, 200, "application/json; charset=utf-8", Encoding.UTF8.GetBytes(json), headOnly, timeout.Token, "no-store");
                }
                else if (rest[(slash + 1)..] == "events")
                {
                    if (headOnly)
                    {
                        await WriteAsync(stream, 405, "text/plain; charset=utf-8", [], true, timeout.Token);
                    }
                    else
                    {
                        // SSE 是长连接：只受服务自身的生命周期控制，不能套用普通请求的 8 秒读取超时，
                        // 否则每个浏览器源每 8 秒都会被迫重连一次，画面随之卡顿。
                        await ServeEventsAsync(stream, _cts.Token).ConfigureAwait(false);
                    }
                    return;
                }
                else if (rest[(slash + 1)..] == "plugins")
                {
                    // 浏览器源是独立来源，拿不到主界面的 pluginRuntime 快照：歌词效果插件清单与入口源码由同源只读端点提供。
                    var json = "{\"v\":1,\"type\":\"pluginRuntime\",\"event\":\"snapshot\",\"plugins\":[]}";
                    try
                    {
                        var provided = _pluginSnapshot?.Invoke();
                        if (!string.IsNullOrWhiteSpace(provided)) json = provided;
                    }
                    catch { /* 快照失败时给空清单：舞台退回默认歌词，不拖垮整个输出。 */ }
                    await WriteAsync(stream, 200, "application/json; charset=utf-8", Encoding.UTF8.GetBytes(json), headOnly, timeout.Token, "no-store");
                }
                else
                {
                    var relative = rest[(slash + 1)..];
                    if (relative == "favicon.ico") await ServeStaticAsync(stream, "/favicon.ico", headOnly, timeout.Token).ConfigureAwait(false);
                    else await ServeStaticAsync(stream, "/" + relative, headOnly, timeout.Token).ConfigureAwait(false);
                }
            }
            catch { /* 单个浏览器源断开/超时不影响其它请求。 */ }
        }
    }

    private async Task ServeIndexAsync(NetworkStream stream, bool headOnly, CancellationToken ct)
    {
        // 浏览器源加载真实主程序入口，由 liveOutput 分叉到现有歌词舞台。
        var path = Path.Combine(_root, "index.html");
        if (!File.Exists(path)) { await WriteAsync(stream, 404, "text/plain", [], headOnly, ct); return; }
        await WriteAsync(stream, 200, "text/html; charset=utf-8", await File.ReadAllBytesAsync(path, ct).ConfigureAwait(false), headOnly, ct, "no-cache");
    }

    private async Task ServeStaticAsync(NetworkStream stream, string target, bool headOnly, CancellationToken ct)
    {
        string relative;
        try { relative = Uri.UnescapeDataString(target).TrimStart('/').Replace('\\', '/'); }
        catch { await WriteAsync(stream, 404, "text/plain", [], headOnly, ct); return; }
        // 浏览器源复用主界面主题与歌词特效，也需要打包的字体；只放行构建产物中的静态目录。
        var packagedAsset = relative.StartsWith("assets/", StringComparison.Ordinal)
            || relative.StartsWith("fonts/", StringComparison.Ordinal)
            || relative.StartsWith("signal-v5/", StringComparison.Ordinal)
            || relative == "favicon.ico";
        if (!packagedAsset)
        {
            await WriteAsync(stream, 404, "text/plain", [], headOnly, ct); return;
        }
        if (relative.Split('/').Any(part => part is "" or "." or ".."))
        {
            await WriteAsync(stream, 404, "text/plain", [], headOnly, ct); return;
        }
        var full = Path.GetFullPath(Path.Combine(_root, relative));
        if (!full.StartsWith(_root + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase) || !File.Exists(full))
        {
            await WriteAsync(stream, 404, "text/plain", [], headOnly, ct); return;
        }
        var mime = Path.GetExtension(full).ToLowerInvariant() switch
        {
            ".js" => "text/javascript; charset=utf-8", ".css" => "text/css; charset=utf-8", ".html" => "text/html; charset=utf-8",
            ".json" => "application/json; charset=utf-8", ".svg" => "image/svg+xml", ".png" => "image/png", ".jpg" or ".jpeg" => "image/jpeg",
            ".webp" => "image/webp", ".gif" => "image/gif", ".woff2" => "font/woff2", ".woff" => "font/woff", ".ttf" => "font/ttf",
            ".ico" => "image/x-icon", _ => "application/octet-stream",
        };
        await WriteAsync(stream, 200, mime, await File.ReadAllBytesAsync(full, ct).ConfigureAwait(false), headOnly, ct, "public, max-age=3600");
    }

    /// <summary>
    /// OBS 浏览器源的事件流：Publish 后立即把最新完整帧推给已连接的源。
    /// 每个来源只保留最新状态；如果上一次写入还没完成，新的快照直接覆盖待写快照，
    /// 不排队、不累积延迟。OBS 断线重连后先收到当前帧，不需要等下一次播放事件。
    /// </summary>
    private async Task ServeEventsAsync(NetworkStream stream, CancellationToken ct)
    {
        var client = new LiveStreamClient();
        lock (_clientGate)
        {
            if (_disposed) return;
            _liveClients.Add(client);
        }
        try
        {
            var header = "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream; charset=utf-8\r\nCache-Control: no-store, no-transform\r\nX-Content-Type-Options: nosniff\r\nX-Accel-Buffering: no\r\nConnection: keep-alive\r\n\r\n";
            await stream.WriteAsync(Encoding.ASCII.GetBytes(header), ct).ConfigureAwait(false);
            await stream.FlushAsync(ct).ConfigureAwait(false);
            using var timeout = CancellationTokenSource.CreateLinkedTokenSource(ct);
            while (!ct.IsCancellationRequested)
            {
                var bytes = Volatile.Read(ref _stateBytes);
                await stream.WriteAsync(Encoding.ASCII.GetBytes("data: "), ct).ConfigureAwait(false);
                await stream.WriteAsync(bytes, ct).ConfigureAwait(false);
                await stream.WriteAsync("\n\n"u8.ToArray(), ct).ConfigureAwait(false);
                await stream.FlushAsync(ct).ConfigureAwait(false);
                // 忽略读取字节；仅消费 Publish 的唤醒信号。
                if (!await client.WaitAsync(TimeSpan.FromSeconds(15), ct).ConfigureAwait(false))
                {
                    await stream.WriteAsync(": keepalive\n\n"u8.ToArray(), ct).ConfigureAwait(false);
                    await stream.FlushAsync(ct).ConfigureAwait(false);
                }
            }
        }
        catch
        {
            // OBS 关闭来源、切页或主程序退出：结束该订阅即可，不影响其它来源。
        }
        finally
        {
            lock (_clientGate) { _liveClients.Remove(client); }
            client.Dispose();
        }
    }

    private sealed class LiveStreamClient : IDisposable
    {
        private readonly SemaphoreSlim _wake = new(0, 1);
        public void Wake()
        {
            try { if (_wake.CurrentCount == 0) _wake.Release(); }
            catch (ObjectDisposedException) { }
        }
        public async Task<bool> WaitAsync(TimeSpan timeout, CancellationToken ct)
        {
            try { return await _wake.WaitAsync(timeout, ct).ConfigureAwait(false); }
            catch (ObjectDisposedException) { return false; }
        }
        public void Dispose()
        {
            try { _wake.Dispose(); } catch { }
        }
    }

    private static async Task WriteAsync(NetworkStream stream, int code, string mime, byte[] body, bool headOnly, CancellationToken ct, string cache = "no-store")
    {
        var reason = code == 200 ? "OK" : code == 404 ? "Not Found" : code == 405 ? "Method Not Allowed" : "Bad Request";
        var header = $"HTTP/1.1 {code} {reason}\r\nContent-Type: {mime}\r\nContent-Length: {body.Length}\r\nCache-Control: {cache}\r\nX-Content-Type-Options: nosniff\r\nConnection: close\r\n\r\n";
        await stream.WriteAsync(Encoding.ASCII.GetBytes(header), ct).ConfigureAwait(false);
        if (!headOnly && body.Length > 0) await stream.WriteAsync(body, ct).ConfigureAwait(false);
        await stream.FlushAsync(ct).ConfigureAwait(false);
    }

    public void Dispose()
    {
        if (_disposed) return;
        _disposed = true;
        try { _cts.Cancel(); } catch { }
        try { _listener.Stop(); } catch { }
        _cts.Dispose();
    }
}
