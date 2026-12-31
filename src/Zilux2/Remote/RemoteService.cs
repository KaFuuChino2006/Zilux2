using System.Globalization;
using System.IO;
using System.Net;
using System.Net.Http;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using System.Windows;
using System.Windows.Media;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.Wpf;
using Zilux2.Online;
using Zilux2.Settings;

namespace Zilux2.Remote;

/// <summary>
/// 手机局域网遥控：宿主侧的编排层。
///
/// 职责边界（刻意做窄）：
///   * 只负责「把手机发来的意图翻译成播放器已有的入口」——命令走 <c>PostWebMessageAsJson</c> 的
///     command/mediaControl 通道，页面状态走 <see cref="RemoteAgent"/> 注入的 <c>window.__zxr</c>；
///   * 播放状态不自己算：听的还是页面 5 次/秒的 media 上报 + lyrics 上下文消息（与桌面歌词同一份数据）；
///   * 不碰 LocalMusicServer/WebViewHost：只读它们对外暴露的 Endpoint 与页面消息。
/// 这样手机端看到的东西和主界面永远是同一份真相，服务关掉/手机断线也不会影响播放。
/// </summary>
internal sealed class RemoteService : IDisposable
{
    private const string BasePrefix = "/r/";
    private const int AgentCacheMs = 900;
    private const int LyricsCacheMs = 10 * 60 * 1000;

    private static readonly HttpClient Http = new() { Timeout = TimeSpan.FromSeconds(6) };
    // 个人歌单 / 热门歌单可能串行多跳上游，用更宽的超时（剩余接口仍走 6 秒的 Http）。
    private static readonly HttpClient HttpLong = new() { Timeout = TimeSpan.FromSeconds(25) };
    private const int LiveStateMaxChars = 1024 * 1024;

    private readonly SettingsService _settings;
    private readonly object _gate = new();
    private readonly System.Threading.Timer _tick;

    private RemoteHttpServer? _server;
    private string _token = NewToken();
    /// <summary>提供 feature.remote 贡献点的功能插件是否可用：不可用时停止监听、不再注入页面探针。</summary>
    private bool _featureAvailable = true;
    private int _port;
    private string? _portNote;
    private int _lastPreferred;
    private bool _loggedDisabled;
    private bool _tickFailedLogged;
    private long _tickFailures;
    private bool _disposed;

    // 页面 → 宿主的上报（media/lyrics），由 RemoteService 自己订阅 WebMessageReceived 旁路获取。
    private RemoteMedia _media = RemoteMedia.Empty;
    private long _mediaAt;
    private RemoteLyricFrame? _lyric;
    private long _lyricAt;

    // 页面 → 宿主的上报（agent），由 ExecuteScriptAsync 同步取回。
    private RemoteAgentState _agentState = RemoteAgentState.Empty;
    private long _agentAt;

    // 手机歌词效果舞台：主页面发出的真实 liveLyricsState 帧（封面已改写为遥控代理地址）+ SSE 订阅者。
    private string? _webRoot;
    private Func<string>? _pluginSnapshot;
    private string? _liveJson;
    private long _liveSeq;
    private readonly object _liveClientGate = new();
    private readonly HashSet<RemoteLiveClient> _liveClients = new();
    private volatile bool _remoteLivePosted;

    private WebView2? _webView;
    private CoreWebView2? _core;
    private bool _injected;
    private long _lastInjectAt;

    private readonly Dictionary<string, RemoteTrackIdentity?> _identities = new(StringComparer.OrdinalIgnoreCase);
    private readonly Dictionary<string, RemoteLyrics> _lyrics = new(StringComparer.OrdinalIgnoreCase);

    internal RemoteService(SettingsService settings)
    {
        _settings = settings;
        _tick = new System.Threading.Timer(_ => Tick(), null, 700, 1200);
    }

    internal static RemoteService? Instance { get; private set; }

    /// <summary>
    /// App.xaml.cs 里的唯一一行启动入口（不抛异常）。
    /// <paramref name="webRoot"/> 是前端构建产物目录（手机歌词效果舞台直接复用主程序入口）；
    /// <paramref name="pluginSnapshot"/> 提供已安装歌词效果插件的入口源码快照。
    /// </summary>
    internal static void Start(SettingsService? settings, string? webRoot = null, Func<string>? pluginSnapshot = null)
    {
        try
        {
            if (settings is null)
            {
                HostLog.Warn("[remote] start skipped reason=no-settings");
                return;
            }

            Instance?.Dispose();
            Instance = new RemoteService(settings);
            Instance._webRoot = ResolveWebRoot(webRoot);
            Instance._pluginSnapshot = pluginSnapshot;
            Instance.Sync();
            HostLog.Info($"[remote] service ready token={Instance.MaskToken()} web={RemotePages.ResolveIndex() ?? "-"} stage={Instance._webRoot ?? "-"}");
        }
        catch (Exception exception)
        {
            HostLog.Warn($"[remote] start failed err={exception.GetType().Name}: {exception.Message}");
        }
    }

    private static string? ResolveWebRoot(string? webRoot)
    {
        try
        {
            if (!string.IsNullOrWhiteSpace(webRoot) && File.Exists(Path.Combine(webRoot, "index.html")))
            {
                return Path.GetFullPath(webRoot);
            }

            var bundled = Path.Combine(AppContext.BaseDirectory, "web");
            return File.Exists(Path.Combine(bundled, "index.html")) ? Path.GetFullPath(bundled) : null;
        }
        catch
        {
            return null;
        }
    }

    /// <summary>App.xaml.cs 里的唯一一行停止入口。</summary>
    internal static void Stop()
    {
        try
        {
            Instance?.Dispose();
        }
        catch (Exception exception)
        {
            HostLog.Warn($"[remote] stop failed err={exception.GetType().Name}");
        }
        finally
        {
            Instance = null;
        }
    }

    internal string Token => _token;

    internal int Port
    {
        get
        {
            lock (_gate)
            {
                return _port;
            }
        }
    }

    internal bool IsListening => Port > 0;

    internal string? PortNote
    {
        get
        {
            lock (_gate)
            {
                return _portNote;
            }
        }
    }

    private string MaskToken() => _token.Length <= 6 ? "***" : _token[..4] + "…" + _token[^4..];

    private static string NewToken() =>
        Convert.ToHexString(System.Security.Cryptography.RandomNumberGenerator.GetBytes(16)).ToLowerInvariant();

    private string LanUrl(string? address = null) =>
        Port <= 0 ? string.Empty : $"http://{address ?? RemoteNetwork.PreferredLanAddress() ?? "127.0.0.1"}:{Port}{BasePrefix}";

    /// <summary>功能插件启停回调（MainWindow.RefreshRemoteFeatureActivation）：停用时立即停止监听。</summary>
    internal void SetFeatureAvailable(bool available)
    {
        if (_featureAvailable == available) return;
        _featureAvailable = available;
        HostLog.Info($"[remote] feature plugin available={available}");
        Sync();
    }

    /// <summary>主页面每次报到 ready：重新同步 remoteLive 标记（页面刚重载时可能错过之前的推送）。</summary>
    internal void NotifyPageReady()
    {
        _remoteLivePosted = false;
        SyncRemoteLiveFlag();
    }

    /// <summary>
    /// 告诉主页面「手机端正在看歌词效果舞台」：页面据此在 OBS 直播关闭时也持续发布 liveLyricsState 帧
    /// （舞台与 OBS 浏览器源消费的是同一份真实歌词文档 / 样式 / 播放时钟）。
    /// </summary>
    private void SyncRemoteLiveFlag()
    {
        if (_core is null)
        {
            return;
        }

        var wanted = _featureAvailable && _settings.RemoteOptions.Enabled && IsListening;
        if (wanted == _remoteLivePosted)
        {
            return;
        }

        _remoteLivePosted = wanted;
        PushRemoteLive(wanted);
    }

    private void PushRemoteLive(bool enabled)
    {
        if (_core is null)
        {
            return;
        }

        _ = PostJsonAsync($"{{\"v\":1,\"type\":\"host\",\"event\":\"remoteLive\",\"payload\":{{\"enabled\":{(enabled ? "true" : "false")}}}}}");
    }

    /// <summary>按当前设置启停监听。设置页开关、端口变更、启动都会走这里。</summary>
    internal void Sync()
    {
        if (!_featureAvailable)
        {
            StopListener("feature-disabled");
            return;
        }

        var options = _settings.RemoteOptions;
        if (!options.Enabled)
        {
            StopListener("disabled");
            if (!_loggedDisabled)
            {
                _loggedDisabled = true;
                HostLog.Info("[remote] disabled：设置里未开启，端口不监听");
            }

            return;
        }

        _loggedDisabled = false;

        var preferred = options.Port;
        lock (_gate)
        {
            if (_server is not null && _port > 0 && preferred == _lastPreferred)
            {
                return;
            }
        }

        StopListener("restart");

        var server = new RemoteHttpServer();
        if (!server.TryStart(preferred, HandleAsync, out var actual, out var error))
        {
            HostLog.Warn($"[remote] start failed preferred={preferred} err={error}");
            server.Dispose();
            lock (_gate)
            {
                _portNote = $"端口 {preferred} 被占用，服务未启动：{error}";
            }

            return;
        }

        lock (_gate)
        {
            _server = server;
            _port = actual;
            _lastPreferred = preferred;
            _portNote = preferred > 0 && actual != preferred ? $"端口 {preferred} 被占用，已改用 {actual}" : null;
        }

        var addresses = RemoteNetwork.LanAddresses();
        HostLog.Info($"[remote] enabled port={actual} preferred={preferred} lan={string.Join(",", addresses)}");
        HostLog.Info($"[remote] url={LanUrl()}");
        if (addresses.Count == 0)
        {
            HostLog.Warn("[remote] 未找到局域网 IPv4 地址；手机可能无法访问，请检查网络适配器。");
        }
        else
        {
            HostLog.Info("[remote] 手机连不上时先确认 Windows 防火墙放行了本程序的入站 TCP；" +
                         "或临时用「允许应用通过防火墙」为 Zilux2 勾选专用网络。服务本身不改防火墙规则。");
        }

        // 开关刚打开时页面早已就绪：立刻补上脚本注入，不用等下一次定时器轮询。
        _injected = false;
        _lastInjectAt = 0;
        Tick();
    }

    private void StopListener(string reason)
    {
        RemoteHttpServer? server;
        lock (_gate)
        {
            server = _server;
            _server = null;
            _port = 0;
            _lastPreferred = 0;
        }

        if (server is null)
        {
            return;
        }

        server.Dispose();
        _remoteLivePosted = false;
        PushRemoteLive(false);
        HostLog.Info($"[remote] listener stopped reason={reason}");
    }

    internal void SetEnabled(bool enabled)
    {
        var options = _settings.RemoteOptions;
        _settings.SetRemoteOptions(enabled, options.Port);
        Sync();
        HostLog.Info($"[remote] toggle enabled={enabled}");
    }

    internal void SetPort(int port)
    {
        var options = _settings.RemoteOptions;
        _settings.SetRemoteOptions(options.Enabled, port);
        Sync();
        HostLog.Info($"[remote] port requested={port} actual={Port} note={PortNote ?? "-"}");
    }

    internal void ResetToken()
    {
        lock (_gate)
        {
            _token = NewToken();
        }

        // 令牌换了等于换链接：重建监听没有意义（同一端口），但要让页面（轮询状态）与日志同步。
        HostLog.Info($"[remote] token reset token={MaskToken()}");
    }

    /* ------------------------------------------------------------------ */
    /* 设置卡片                                                            */
    /* ------------------------------------------------------------------ */

    /// <summary>设置页「手机遥控」卡片用的状态 JSON（宿主端口 remote 的返回值）。</summary>
    internal string StatusJson()
    {
        var options = _settings.RemoteOptions;
        var url = options.Enabled ? LanUrl() : string.Empty;
        var note = options.Enabled
            ? (IsListening
                ? "手机连同一个 Wi-Fi，打开下面的链接即可控制播放。链接里带着一次性令牌，别往外发。"
                : "服务未在监听，看看日志里的端口提示。")
            : "默认关闭。开启后只在本机局域网监听，不做公网穿透。";
        var status = PortNote ?? (options.Enabled && IsListening ? $"正在监听 {Port}（{RemoteNetwork.LanAddresses().Count} 个局域网地址）" : string.Empty);
        return JsonSerializer.Serialize(new Dictionary<string, object?>
        {
            ["enabled"] = options.Enabled,
            ["port"] = options.Port > 0 ? options.Port : (IsListening ? Port : 0),
            ["url"] = url,
            ["note"] = note,
            ["status"] = status,
            ["listening"] = IsListening,
        });
    }

    /* ------------------------------------------------------------------ */
    /* WebView2 接线（定时器里发现窗口就接上，不依赖 MainWindow 的字段）        */
    /* ------------------------------------------------------------------ */

    private void Tick()
    {
        // 未开启手机遥控时不需要挂 WebView2，更不需要注入 17KB 的 agent 脚本：
        // 之前每 1.2 秒都会在 UI 线程遍历视觉树并重新注入，启动阶段还会与首屏抢时间。
        if (_disposed || !_featureAvailable || !_settings.RemoteOptions.Enabled)
        {
            return;
        }

        // 定时器回调在 ThreadPool 线程上：视觉树遍历与 CoreWebView2 取用都必须回到 UI 线程。
        var dispatcher = Application.Current?.Dispatcher;
        if (dispatcher is null)
        {
            return;
        }

        if (!dispatcher.CheckAccess())
        {
            try
            {
                dispatcher.BeginInvoke(new Action(Tick));
            }
            catch
            {
                // 退出过程中 dispatcher 可能已经关停，忽略。
            }

            return;
        }

        try
        {
            if (_disposed)
            {
                return;
            }

            Attach();
            if (_core is null)
            {
                return;
            }

            SyncRemoteLiveFlag();
            if (!_injected && Environment.TickCount64 - _lastInjectAt > 3000)
            {
                _lastInjectAt = Environment.TickCount64;
                Inject(force: true);
            }
        }
        catch (Exception exception)
        {
            // 只打第一条（带栈首行），后面只累加计数：定时器每秒跑一次，刷屏比异常本身更糟。
            _tickFailures += 1;
            if (!_tickFailedLogged)
            {
                _tickFailedLogged = true;
                var frame = (exception.StackTrace ?? string.Empty).Split('\n').FirstOrDefault()?.Trim() ?? string.Empty;
                HostLog.Warn($"[remote] tick failed err={exception.GetType().Name}: {exception.Message} at {frame}（后续同类异常只计数）");
            }
        }
    }

    private void Attach()
    {
        var window = Application.Current?.MainWindow;
        if (window is null)
        {
            return;
        }

        var view = _webView;
        if (view is null || !view.IsLoaded)
        {
            view = FindChild<WebView2>(window);
            if (view is null)
            {
                return;
            }

            _webView = view;
        }

        var core = view.CoreWebView2;
        if (core is null)
        {
            return;
        }

        if (ReferenceEquals(core, _core))
        {
            return;
        }

        if (_core is not null)
        {
            try
            {
                _core.WebMessageReceived -= OnWebMessage;
                _core.NavigationCompleted -= OnNavigationCompleted;
            }
            catch
            {
                // 旧 core 已经死了，忽略。
            }
        }

        _core = core;
        _injected = false;
        core.WebMessageReceived += OnWebMessage;
        core.NavigationCompleted += OnNavigationCompleted;
        HostLog.Info("[remote] webview attached");
        Inject(force: true);
    }

    private static T? FindChild<T>(DependencyObject root) where T : DependencyObject
    {
        var count = VisualTreeHelper.GetChildrenCount(root);
        for (var i = 0; i < count; i += 1)
        {
            var child = VisualTreeHelper.GetChild(root, i);
            if (child is T match)
            {
                return match;
            }

            var nested = FindChild<T>(child);
            if (nested is not null)
            {
                return nested;
            }
        }

        return null;
    }

    private void OnNavigationCompleted(object? sender, CoreWebView2NavigationCompletedEventArgs e)
    {
        _injected = false;
        _lastInjectAt = 0;
        if (!_featureAvailable || !_settings.RemoteOptions.Enabled)
        {
            return;
        }
        Inject(force: true);
    }

    private void Inject(bool force)
    {
        if (_core is null || !_featureAvailable || !_settings.RemoteOptions.Enabled)
        {
            return;
        }

        _ = UiAsync(async core =>
        {
            var result = await core.ExecuteScriptAsync(RemoteAgent.Script).ConfigureAwait(false);
            if (!_injected)
            {
                _injected = true;
                HostLog.Info($"[remote] agent injected result={result}");
            }

            return 0;
        });
    }

    private void OnWebMessage(object? sender, CoreWebView2WebMessageReceivedEventArgs e)
    {
        try
        {
            var json = e.WebMessageAsJson;
            if (string.IsNullOrEmpty(json))
            {
                return;
            }

            using var document = JsonDocument.Parse(json);
            var root = document.RootElement;
            if (root.ValueKind != JsonValueKind.Object)
            {
                return;
            }

            var type = root.TryGetProperty("type", out var typeElement) ? typeElement.GetString() : null;
            switch (type)
            {
                case "media":
                    CaptureMedia(root);
                    break;
                case "lyrics":
                    CaptureLyric(root);
                    break;
                case "liveLyricsState":
                    CaptureLiveState(root);
                    break;
            }
        }
        catch (Exception exception)
        {
            HostLog.Warn($"[remote] message failed err={exception.GetType().Name}: {exception.Message}");
        }
    }

    private void CaptureMedia(JsonElement root)
    {
        if (!root.TryGetProperty("payload", out var payload) || payload.ValueKind != JsonValueKind.Object)
        {
            return;
        }

        var media = new RemoteMedia
        {
            Title = Str(payload, "title"),
            Artist = Str(payload, "artist"),
            Album = Str(payload, "album"),
            CoverUrl = Str(payload, "coverUrl"),
            DurationMs = Num(payload, "durationMs"),
            PositionMs = Num(payload, "positionMs"),
            Playing = Bool(payload, "playing"),
            Transitioning = Bool(payload, "transitioning"),
        };

        var changed = !string.Equals(media.Title, _media.Title, StringComparison.Ordinal) ||
                      !string.Equals(media.Artist, _media.Artist, StringComparison.Ordinal);
        _media = media;
        _mediaAt = Environment.TickCount64;
        if (changed)
        {
            HostLog.Info($"[remote] now title={media.Title} artist={media.Artist} dur={media.DurationMs}");
            _ = ResolveIdentityAsync(media.Title, media.Artist);
        }
    }

    private void CaptureLyric(JsonElement root)
    {
        if (!root.TryGetProperty("payload", out var payload) || payload.ValueKind != JsonValueKind.Object)
        {
            return;
        }

        _lyric = new RemoteLyricFrame
        {
            Now = Str(payload, "now"),
            Previous = Str(payload, "previous"),
            Next = Str(payload, "next"),
            Translation = Str(payload, "translation"),
            PositionMs = Num(payload, "positionMs"),
            Playing = Bool(payload, "playing"),
        };
        _lyricAt = Environment.TickCount64;
    }

    internal void OpenInBrowser(string url)
    {
        // 设置页是 https://zilux2.local，window.open 一个 http:// 链接会被当成混合内容拦掉；
        // 所以"本机预览"交给默认浏览器打开（只允许打开本服务自己生成的链接）。
        if (!IsListening || string.IsNullOrWhiteSpace(url))
        {
            return;
        }

        var expected = BasePrefix;
        if (!url.StartsWith($"http://127.0.0.1:{Port}{expected}", StringComparison.Ordinal) &&
            !url.StartsWith($"http://localhost:{Port}{expected}", StringComparison.Ordinal))
        {
            return;
        }

        try
        {
            System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo(url) { UseShellExecute = true });
            HostLog.Info("[remote] preview opened in default browser");
        }
        catch (Exception exception)
        {
            HostLog.Warn($"[remote] open preview failed err={exception.GetType().Name}");
        }
    }

    /* ------------------------------------------------------------------ */
    /* HTTP 路由                                                            */
    /* ------------------------------------------------------------------ */

    private async Task<RemoteResponse> HandleAsync(RemoteRequest request)
    {
        if (!RemoteNetwork.IsPrivateOrLoopback(request.RemoteAddress))
        {
            HostLog.Warn($"[remote] reject non-lan remote={request.RemoteAddress} path={request.Path}");
            return RemoteResponse.Text(403, "forbidden");
        }

        // 手机遥控不再校验令牌：打开开关后同一局域网内任何设备直接访问 /r/ 即可，
        // 不需要每次复制带一次性令牌的链接。旧链接 /r/<token>/… 仍然兼容（令牌段直接忽略）。
        var openBase = BasePrefix.TrimEnd('/');
        var path = request.Path;

        if (path.Length <= 1)
        {
            return RemoteResponse.Html(200, RemotePages.HelpPage());
        }

        string basePath;
        if (string.Equals(path, openBase, StringComparison.Ordinal) ||
            string.Equals(path, BasePrefix, StringComparison.Ordinal))
        {
            // 不重定向：页面自己按 location.pathname 推 base，带不带末尾斜杠都能用。
            return RemotePages.Index();
        }

        if (path.StartsWith(BasePrefix, StringComparison.Ordinal))
        {
            var rest = path[BasePrefix.Length..];
            var slash = rest.IndexOf('/');
            var first = slash < 0 ? rest : rest[..slash];
            // 旧式 /r/<token>/api/... 仍然兼容：第一段既不是 api、proxy、live 时当成令牌跳过。
            // live 是歌词效果舞台的保留段（/r/live/...），不能被当成旧令牌吞掉。
            basePath = first.Length > 0 && first != "api" && first != "proxy" && first != "live"
                ? BasePrefix + first
                : openBase;
        }
        else
        {
            return RemoteResponse.Text(404, "not-found");
        }

        var route = path[basePath.Length..];
        if (route.Length == 0)
        {
            route = "/";
        }
        try
        {
            if (route == "/live")
            {
                return RemoteResponse.Redirect(basePath + "/live/");
            }

            if (route.StartsWith("/live/", StringComparison.Ordinal))
            {
                var live = route["/live/".Length..];
                return live switch
                {
                    "" or "index.html" => StageIndex(),
                    "state" => StageState(),
                    "events" => StageEvents(request),
                    "plugins" => StagePlugins(),
                    _ => await StageAssetAsync(live).ConfigureAwait(false),
                };
            }

            return route switch
            {
                "/" or "/index.html" => RemotePages.Index(),
                "/api/ping" => RemoteResponse.Json(200, "{\"ok\":true,\"v\":1}"),
                "/api/state" => await StateAsync().ConfigureAwait(false),
                "/api/lyrics" => await LyricsAsync().ConfigureAwait(false),
                "/api/queue" => await QueueAsync().ConfigureAwait(false),
                "/api/search" => await SearchAsync(request).ConfigureAwait(false),
                "/api/play" => await PlayAsync(request).ConfigureAwait(false),
                "/api/playtrack" => await PlayTrackAsync(request).ConfigureAwait(false),
                "/api/jump" => await JumpAsync(request).ConfigureAwait(false),
                "/api/command" => await CommandAsync(request).ConfigureAwait(false),
                "/api/seek" => await SeekAsync(request).ConfigureAwait(false),
                "/api/playing" => await PlayingAsync(request).ConfigureAwait(false),
                "/api/volume" => await VolumeAsync(request).ConfigureAwait(false),
                "/api/mode" => await ModeAsync(request).ConfigureAwait(false),
                "/api/effects" => await EffectsAsync().ConfigureAwait(false),
                "/api/effect" => await EffectAsync(request).ConfigureAwait(false),
                "/api/sources" => await ProxyOnlineGetAsync("/api/sources").ConfigureAwait(false),
                "/api/library/overview" => await ProxyOnlineGetAsync("/api/library/overview").ConfigureAwait(false),
                "/api/library/playlist" => await LibraryPlaylistAsync(request).ConfigureAwait(false),
                "/api/library/recent" => await RecentAsync(request).ConfigureAwait(false),
                "/api/library/like" => await LibraryLikeAsync(request, true).ConfigureAwait(false),
                "/api/library/unlike" => await LibraryLikeAsync(request, false).ConfigureAwait(false),
                "/api/library/liked" => await LibraryLikedAsync(request).ConfigureAwait(false),
                "/api/playlists/hot" => await HotPlaylistsAsync(request).ConfigureAwait(false),
                "/proxy" => await ProxyAsync(request).ConfigureAwait(false),
                _ => RemoteResponse.Text(404, "not-found"),
            };
        }
        catch (Exception exception)
        {
            HostLog.Warn($"[remote] route failed path={route} err={exception.GetType().Name}: {exception.Message}");
            return RemoteResponse.Json(500, "{\"ok\":false,\"error\":\"internal\"}");
        }
    }

    /* ---------------------- 歌词效果舞台（手机端真实舞台） ---------------------- */

    private RemoteResponse StageIndex()
    {
        var root = _webRoot;
        if (root is null)
        {
            return RemoteResponse.Text(404, "stage-unavailable", "电脑端没有可用的前端产物，无法打开歌词效果舞台");
        }

        try
        {
            var index = Path.Combine(root, "index.html");
            if (!File.Exists(index))
            {
                return RemoteResponse.Text(404, "stage-unavailable", "缺少 index.html");
            }

            return RemoteResponse.Html(File.ReadAllText(index, Encoding.UTF8));
        }
        catch (Exception exception)
        {
            HostLog.Warn($"[remote] stage index failed err={exception.GetType().Name}");
            return RemoteResponse.Text(500, "stage-read-failed", "读取歌词效果舞台失败");
        }
    }

    private RemoteResponse StageState()
    {
        var json = Volatile.Read(ref _liveJson) ?? "{\"ready\":false}";
        return RemoteResponse.Json(200, json);
    }

    private RemoteResponse StagePlugins()
    {
        const string empty = "{\"v\":1,\"type\":\"pluginRuntime\",\"event\":\"snapshot\",\"plugins\":[]}";
        try
        {
            var json = _pluginSnapshot?.Invoke();
            return RemoteResponse.Json(200, string.IsNullOrWhiteSpace(json) ? empty : json);
        }
        catch (Exception exception)
        {
            HostLog.Warn($"[remote] stage plugin snapshot failed err={exception.GetType().Name}");
            return RemoteResponse.Json(200, empty);
        }
    }

    private RemoteResponse StageEvents(RemoteRequest request)
    {
        if (!string.Equals(request.Method, "GET", StringComparison.OrdinalIgnoreCase))
        {
            return RemoteResponse.Text(405, "method-not-allowed");
        }

        return RemoteResponse.Stream("text/event-stream; charset=utf-8", ServeStageEventsAsync);
    }

    private async Task ServeStageEventsAsync(Stream stream, CancellationToken ct)
    {
        var client = new RemoteLiveClient();
        lock (_liveClientGate)
        {
            if (_disposed)
            {
                return;
            }

            _liveClients.Add(client);
        }

        try
        {
            // 与 OBS 浏览器源同构的 SSE：每次 Publish 立刻把最新完整帧推给所有手机舞台。
            const string header = "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream; charset=utf-8\r\nCache-Control: no-store, no-transform\r\nX-Content-Type-Options: nosniff\r\nX-Accel-Buffering: no\r\nConnection: keep-alive\r\n\r\n";
            await stream.WriteAsync(Encoding.ASCII.GetBytes(header), ct).ConfigureAwait(false);
            await stream.FlushAsync(ct).ConfigureAwait(false);
            var lastSeq = -1L;
            while (!ct.IsCancellationRequested)
            {
                var seq = Volatile.Read(ref _liveSeq);
                if (seq != lastSeq)
                {
                    lastSeq = seq;
                    var json = Volatile.Read(ref _liveJson) ?? "{\"ready\":false}";
                    await stream.WriteAsync("data: "u8.ToArray(), ct).ConfigureAwait(false);
                    await stream.WriteAsync(Encoding.UTF8.GetBytes(json), ct).ConfigureAwait(false);
                    await stream.WriteAsync("\n\n"u8.ToArray(), ct).ConfigureAwait(false);
                    await stream.FlushAsync(ct).ConfigureAwait(false);
                }

                if (!await client.WaitAsync(TimeSpan.FromSeconds(15), ct).ConfigureAwait(false))
                {
                    await stream.WriteAsync(": keepalive\n\n"u8.ToArray(), ct).ConfigureAwait(false);
                    await stream.FlushAsync(ct).ConfigureAwait(false);
                }
            }
        }
        catch
        {
            // 手机锁屏 / 切后台 / 关页面：结束该订阅即可，不影响其它设备。
        }
        finally
        {
            lock (_liveClientGate)
            {
                _liveClients.Remove(client);
            }

            client.Dispose();
        }
    }

    private async Task<RemoteResponse> StageAssetAsync(string relative)
    {
        var root = _webRoot;
        if (root is null)
        {
            return RemoteResponse.Text(404, "not-found");
        }

        string decoded;
        try
        {
            decoded = Uri.UnescapeDataString(relative).Replace('\\', '/');
        }
        catch (UriFormatException)
        {
            return RemoteResponse.Text(404, "not-found");
        }

        // 舞台只复用构建产物里的静态目录（与 OBS 浏览器源的放行范围一致）。
        var packaged = decoded.StartsWith("assets/", StringComparison.Ordinal)
            || decoded.StartsWith("fonts/", StringComparison.Ordinal)
            || decoded.StartsWith("signal-v5/", StringComparison.Ordinal)
            || decoded == "favicon.ico";
        if (!packaged || decoded.Split('/').Any(part => part is "" or "." or ".."))
        {
            return RemoteResponse.Text(404, "not-found");
        }

        var full = Path.GetFullPath(Path.Combine(root, decoded));
        if (!full.StartsWith(root + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase) || !File.Exists(full))
        {
            return RemoteResponse.Text(404, "not-found");
        }

        try
        {
            var bytes = await File.ReadAllBytesAsync(full).ConfigureAwait(false);
            var mime = Path.GetExtension(full).ToLowerInvariant() switch
            {
                ".js" => "text/javascript; charset=utf-8",
                ".css" => "text/css; charset=utf-8",
                ".html" => "text/html; charset=utf-8",
                ".json" => "application/json; charset=utf-8",
                ".svg" => "image/svg+xml",
                ".png" => "image/png",
                ".jpg" or ".jpeg" => "image/jpeg",
                ".webp" => "image/webp",
                ".gif" => "image/gif",
                ".woff2" => "font/woff2",
                ".woff" => "font/woff",
                ".ttf" => "font/ttf",
                ".ico" => "image/x-icon",
                _ => "application/octet-stream",
            };
            return RemoteResponse.Bytes(mime, bytes);
        }
        catch (Exception exception)
        {
            HostLog.Warn($"[remote] stage asset failed path={decoded} err={exception.GetType().Name}");
            return RemoteResponse.Text(500, "stage-read-failed");
        }
    }

    private void CaptureLiveState(JsonElement root)
    {
        if (!root.TryGetProperty("state", out var state) || state.ValueKind != JsonValueKind.Object)
        {
            return;
        }

        var raw = state.GetRawText();
        if (raw.Length is 0 or > LiveStateMaxChars)
        {
            return;
        }

        // 手机与电脑不在同一台机器：帧里的回环封面地址换成遥控侧的 /r/proxy（令牌只在宿主端补），
        // 其余原样转发——舞台页用的就是主窗口发出的同一份真实歌词帧，效果与设置完全一致。
        var json = RewriteCovers(raw);
        Volatile.Write(ref _liveJson, json);
        Interlocked.Increment(ref _liveSeq);
        lock (_liveClientGate)
        {
            foreach (var client in _liveClients)
            {
                client.Wake();
            }
        }
    }

    /* ------------------------- 歌词效果 / 点歌 / 曲库 ------------------------- */

    private async Task<RemoteResponse> EffectsAsync()
    {
        var json = await AgentAsync("__zxr.effects()").ConfigureAwait(false);
        if (json is null)
        {
            return RemoteResponse.Json(503, "{\"ok\":false,\"error\":\"player-not-ready\"}");
        }

        return RemoteResponse.Json(200, json);
    }

    private async Task<RemoteResponse> EffectAsync(RemoteRequest request)
    {
        if (!string.Equals(request.Method, "POST", StringComparison.OrdinalIgnoreCase))
        {
            return RemoteResponse.Text(405, "method-not-allowed");
        }

        var mode = (request.QueryValue("mode") ?? string.Empty).Trim();
        if (mode.Length is 0 or > 40 || !mode.All(ch => char.IsAsciiLetterOrDigit(ch) || ch is '_' or '-'))
        {
            return RemoteResponse.Json(400, "{\"ok\":false,\"error\":\"bad-mode\"}");
        }

        if (_core is null)
        {
            return RemoteResponse.Json(503, "{\"ok\":false,\"error\":\"player-not-ready\"}");
        }

        await PostJsonAsync($"{{\"v\":1,\"type\":\"command\",\"action\":\"lyricEffect\",\"mode\":\"{RemoteHttp.JsonEscape(mode)}\"}}").ConfigureAwait(false);
        HostLog.Info($"[remote] effect mode={mode} remote={request.RemoteAddress}");
        return RemoteResponse.Json(200, $"{{\"ok\":true,\"mode\":\"{RemoteHttp.JsonEscape(mode)}\"}}");
    }

    private async Task<RemoteResponse> PlayTrackAsync(RemoteRequest request)
    {
        if (!string.Equals(request.Method, "POST", StringComparison.OrdinalIgnoreCase))
        {
            return RemoteResponse.Text(405, "method-not-allowed");
        }

        if (request.Body.Length == 0 || _core is null)
        {
            return RemoteResponse.Json(503, "{\"ok\":false,\"error\":\"player-not-ready\"}");
        }

        Dictionary<string, object?>? track;
        var queue = new List<Dictionary<string, object?>>();
        var index = 0;
        try
        {
            using var document = JsonDocument.Parse(request.Body);
            var root = document.RootElement;
            if (root.ValueKind != JsonValueKind.Object)
            {
                return RemoteResponse.Json(400, "{\"ok\":false,\"error\":\"bad-body\"}");
            }

            track = root.TryGetProperty("track", out var trackElement) ? NormalizeTrack(trackElement) : null;
            if (track is null)
            {
                return RemoteResponse.Json(400, "{\"ok\":false,\"error\":\"bad-track\"}");
            }

            if (root.TryGetProperty("queue", out var queueElement) && queueElement.ValueKind == JsonValueKind.Array)
            {
                foreach (var item in queueElement.EnumerateArray())
                {
                    if (queue.Count >= 200)
                    {
                        break;
                    }

                    var normalized = NormalizeTrack(item);
                    if (normalized is not null)
                    {
                        queue.Add(normalized);
                    }
                }
            }

            if (root.TryGetProperty("index", out var indexElement) && indexElement.ValueKind == JsonValueKind.Number && indexElement.TryGetInt32(out var wanted))
            {
                index = Math.Max(0, wanted);
            }
        }
        catch (JsonException)
        {
            return RemoteResponse.Json(400, "{\"ok\":false,\"error\":\"bad-body\"}");
        }

        if (queue.Count == 0)
        {
            queue.Add(track);
        }

        var wantedSource = Convert.ToString(track["source"], CultureInfo.InvariantCulture) ?? string.Empty;
        var wantedId = Convert.ToString(track["id"], CultureInfo.InvariantCulture) ?? string.Empty;
        var matched = queue.FindIndex(item =>
            string.Equals(Convert.ToString(item["source"], CultureInfo.InvariantCulture), wantedSource, StringComparison.OrdinalIgnoreCase)
            && string.Equals(Convert.ToString(item["id"], CultureInfo.InvariantCulture), wantedId, StringComparison.Ordinal));
        if (matched >= 0)
        {
            index = matched;
        }

        if (index < 0 || index >= queue.Count)
        {
            index = 0;
        }

        var payload = JsonSerializer.Serialize(new Dictionary<string, object?>
        {
            ["v"] = 1,
            ["type"] = "command",
            ["action"] = "playTrack",
            ["track"] = track,
            ["queue"] = queue,
            ["index"] = index,
        });
        if (payload.Length > 1024 * 1024)
        {
            return RemoteResponse.Json(400, "{\"ok\":false,\"error\":\"queue-too-large\"}");
        }

        await PostJsonAsync(payload).ConfigureAwait(false);
        HostLog.Info($"[remote] playtrack source={wantedSource} id={wantedId} queue={queue.Count} index={index}");
        return RemoteResponse.Json(200, "{\"ok\":true}");
    }

    private Dictionary<string, object?>? NormalizeTrack(JsonElement item)
    {
        if (item.ValueKind != JsonValueKind.Object)
        {
            return null;
        }

        var source = Str(item, "source").Trim().ToLowerInvariant();
        var id = Str(item, "id").Trim();
        var title = Str(item, "title").Trim();
        if (source.Length is 0 or > 32 || !source.All(ch => char.IsAsciiLetterOrDigit(ch) || ch is '_' or '-'))
        {
            return null;
        }

        if (id.Length is 0 or > 200 || title.Length == 0)
        {
            return null;
        }

        var track = new Dictionary<string, object?>
        {
            ["source"] = source,
            ["id"] = id,
            ["title"] = Truncate(title, 300),
            ["artist"] = Truncate(Str(item, "artist").Trim(), 300),
            ["album"] = Truncate(Str(item, "album").Trim(), 300),
            ["durationMs"] = Math.Max(0, Num(item, "durationMs")),
            ["cover"] = RestoreTrackCover(Str(item, "cover")),
            ["playable"] = !item.TryGetProperty("playable", out var playable) || playable.ValueKind != JsonValueKind.False,
        };
        if (item.TryGetProperty("vip", out var vip) && (vip.ValueKind == JsonValueKind.True || vip.ValueKind == JsonValueKind.False))
        {
            track["vip"] = vip.GetBoolean();
        }

        var artistId = Str(item, "artistId").Trim();
        if (artistId.Length is > 0 and <= 200)
        {
            track["artistId"] = artistId;
        }

        return track;
    }

    /// <summary>手机拿到的封面是 /r/proxy?u=…（不含令牌）；写回主页面播放队列前还原成带令牌的回环地址。</summary>
    private string RestoreTrackCover(string cover)
    {
        var endpoint = App.Online?.Endpoint;
        if (endpoint is null || string.IsNullOrEmpty(cover))
        {
            return cover;
        }

        var proxyPrefix = BasePrefix + "proxy?";
        if (!cover.StartsWith(proxyPrefix, StringComparison.OrdinalIgnoreCase))
        {
            return cover;
        }

        var query = RemoteHttp.ParseQuery(cover[proxyPrefix.Length..]);
        if (!query.TryGetValue("u", out var raw) || string.IsNullOrWhiteSpace(raw))
        {
            return cover;
        }

        return Uri.TryCreate(raw, UriKind.Absolute, out var uri)
            && uri.Port == endpoint.Port
            && (uri.Host == "127.0.0.1" || uri.Host == "localhost")
                ? (HasToken(uri) ? uri : WithToken(uri, endpoint.Token)).ToString()
                : cover;
    }

    private static string Truncate(string value, int max) =>
        value.Length <= max ? value : value[..max];

    private async Task<RemoteResponse> LibraryLikedAsync(RemoteRequest request)
    {
        var source = (request.QueryValue("source") ?? string.Empty).Trim().ToLowerInvariant();
        var id = (request.QueryValue("id") ?? string.Empty).Trim();
        var ids = (request.QueryValue("ids") ?? string.Empty).Trim();
        if (source.Length is 0 or > 32 || (id.Length == 0 && ids.Length == 0) || id.Length > 200 || ids.Length > 4000)
        {
            return RemoteResponse.Text(400, "bad-request", "缺少 source 或 id/ids 参数");
        }

        var query = new StringBuilder();
        query.Append("/api/library/liked?source=").Append(WebUtility.UrlEncode(source));
        if (id.Length > 0)
        {
            query.Append("&id=").Append(WebUtility.UrlEncode(id));
        }

        if (ids.Length > 0)
        {
            query.Append("&ids=").Append(WebUtility.UrlEncode(ids));
        }

        return await ProxyOnlineGetAsync(query.ToString()).ConfigureAwait(false);
    }

    private async Task<RemoteResponse> ProxyOnlineGetAsync(string pathAndQuery)
    {
        var endpoint = App.Online?.Endpoint;
        if (endpoint is null)
        {
            return RemoteResponse.Json(503, "{\"ok\":false,\"error\":\"online-off\",\"message\":\"在线服务还没就绪\"}");
        }

        var separator = pathAndQuery.Contains('?') ? "&" : "?";
        var uri = $"http://127.0.0.1:{endpoint.Port}{pathAndQuery}{separator}token={WebUtility.UrlEncode(endpoint.Token)}";
        try
        {
            using var response = await HttpLong.GetAsync(uri).ConfigureAwait(false);
            var body = await response.Content.ReadAsStringAsync().ConfigureAwait(false);
            var payload = string.IsNullOrWhiteSpace(body) ? "{\"ok\":false,\"error\":\"upstream\"}" : RewriteCovers(body);
            return RemoteResponse.Json((int)response.StatusCode, payload);
        }
        catch (Exception exception)
        {
            HostLog.Warn($"[remote] online proxy failed path={pathAndQuery} err={exception.GetType().Name}");
            return RemoteResponse.Text(502, "upstream-failed", "电脑端在线服务没有响应");
        }
    }

    private async Task<RemoteResponse> LibraryPlaylistAsync(RemoteRequest request)
    {
        var source = (request.QueryValue("source") ?? string.Empty).Trim().ToLowerInvariant();
        var id = (request.QueryValue("id") ?? string.Empty).Trim();
        if (source.Length is 0 or > 32 || id.Length is 0 or > 200)
        {
            return RemoteResponse.Text(400, "bad-request", "缺少 source 或 id 参数");
        }

        var offset = 0;
        if (int.TryParse(request.QueryValue("offset"), NumberStyles.Integer, CultureInfo.InvariantCulture, out var offsetValue) && offsetValue > 0)
        {
            offset = offsetValue;
        }

        var limit = 200;
        if (int.TryParse(request.QueryValue("limit"), NumberStyles.Integer, CultureInfo.InvariantCulture, out var limitValue) && limitValue > 0)
        {
            limit = Math.Min(limitValue, 200);
        }

        return await ProxyOnlineGetAsync(
            $"/api/library/playlist?source={WebUtility.UrlEncode(source)}&id={WebUtility.UrlEncode(id)}&offset={offset}&limit={limit}").ConfigureAwait(false);
    }

    private async Task<RemoteResponse> RecentAsync(RemoteRequest request)
    {
        var limit = 50;
        if (int.TryParse(request.QueryValue("limit"), NumberStyles.Integer, CultureInfo.InvariantCulture, out var value) && value > 0)
        {
            limit = Math.Min(value, 120);
        }

        return await ProxyOnlineGetAsync($"/api/library/recent/merged?limit={limit}").ConfigureAwait(false);
    }

    private async Task<RemoteResponse> HotPlaylistsAsync(RemoteRequest request)
    {
        var source = (request.QueryValue("source") ?? "qq").Trim().ToLowerInvariant();
        if (source is not ("qq" or "netease" or "kugou"))
        {
            return RemoteResponse.Text(400, "bad-source", "热门歌单支持 QQ 音乐、网易云音乐与酷狗音乐");
        }

        var limit = 30;
        if (int.TryParse(request.QueryValue("limit"), NumberStyles.Integer, CultureInfo.InvariantCulture, out var value) && value > 0)
        {
            limit = Math.Min(value, 60);
        }

        return await ProxyOnlineGetAsync($"/api/playlists/hot?source={source}&limit={limit}").ConfigureAwait(false);
    }

    private async Task<RemoteResponse> LibraryLikeAsync(RemoteRequest request, bool like)
    {
        if (!string.Equals(request.Method, "POST", StringComparison.OrdinalIgnoreCase))
        {
            return RemoteResponse.Text(405, "method-not-allowed");
        }

        var endpoint = App.Online?.Endpoint;
        if (endpoint is null)
        {
            return RemoteResponse.Json(503, "{\"ok\":false,\"error\":\"online-off\",\"message\":\"在线服务还没就绪\"}");
        }

        var source = (request.QueryValue("source") ?? string.Empty).Trim().ToLowerInvariant();
        var id = (request.QueryValue("id") ?? string.Empty).Trim();
        if (source.Length is 0 or > 32 || id.Length is 0 or > 200)
        {
            return RemoteResponse.Text(400, "bad-request", "缺少 source 或 id 参数");
        }

        var query = new StringBuilder();
        query.Append("/api/library/").Append(like ? "like" : "unlike");
        query.Append("?source=").Append(WebUtility.UrlEncode(source));
        query.Append("&id=").Append(WebUtility.UrlEncode(id));
        if (like)
        {
            query.Append("&title=").Append(WebUtility.UrlEncode(Truncate((request.QueryValue("title") ?? string.Empty).Trim(), 120)));
            query.Append("&artist=").Append(WebUtility.UrlEncode(Truncate((request.QueryValue("artist") ?? string.Empty).Trim(), 120)));
        }

        query.Append("&token=").Append(WebUtility.UrlEncode(endpoint.Token));
        try
        {
            using var response = await HttpLong.PostAsync($"http://127.0.0.1:{endpoint.Port}{query}", null).ConfigureAwait(false);
            var body = await response.Content.ReadAsStringAsync().ConfigureAwait(false);
            var payload = string.IsNullOrWhiteSpace(body) ? "{\"ok\":true}" : body;
            if (response.IsSuccessStatusCode)
            {
                HostLog.Info($"[remote] library {(like ? "like" : "unlike")} source={source} id={id}");
            }

            return RemoteResponse.Json((int)response.StatusCode, payload);
        }
        catch (Exception exception)
        {
            HostLog.Warn($"[remote] library like failed err={exception.GetType().Name}");
            return RemoteResponse.Text(502, "upstream-failed", like ? "加入喜欢失败" : "取消喜欢失败");
        }
    }


    private string ProxyUrl(string? raw)
    {
        if (string.IsNullOrWhiteSpace(raw))
        {
            return string.Empty;
        }

        var endpoint = App.Online?.Endpoint;
        if (endpoint is not null &&
            Uri.TryCreate(raw, UriKind.Absolute, out var uri) &&
            (uri.Scheme == Uri.UriSchemeHttp || uri.Scheme == Uri.UriSchemeHttps) &&
            uri.Port == endpoint.Port &&
            (uri.Host == "127.0.0.1" || uri.Host == "localhost"))
        {
            // 遥控端点不校验令牌（见 HandleAsync 的注释），所以这份 JSON 同网段谁都能读。
            // 一旦把带 `token=` 的宿主 API 地址透出去，读封面就升级成「拿到令牌、直打全部 /api/」。
            // 令牌由 ProxyAsync 在服务端补上，手机侧只拿到可显示的画面。
            return $"{BasePrefix}proxy?u={WebUtility.UrlEncode(StripToken(raw))}";
        }

        return raw;
    }

    /// <summary>去掉查询串里的 <c>token=</c>（大小写不敏感），其余参数原样保留。</summary>
    private static string StripToken(string raw)
    {
        var q = raw.IndexOf('?');
        if (q < 0)
        {
            return raw;
        }

        var head = raw[..q];
        var kept = raw[(q + 1)..]
            .Split('&')
            .Where((part) => part.Length > 0 && !part.StartsWith("token=", StringComparison.OrdinalIgnoreCase))
            .ToArray();
        return kept.Length == 0 ? head : head + "?" + string.Join('&', kept);
    }

    private static bool HasToken(Uri uri)
    {
        var query = uri.Query;
        return query.Contains("token=", StringComparison.OrdinalIgnoreCase);
    }

    private static Uri WithToken(Uri uri, string token)
    {
        var builder = new UriBuilder(uri);
        var query = builder.Query.TrimStart('?');
        builder.Query = query.Length == 0
            ? "token=" + WebUtility.UrlEncode(token)
            : query + "&token=" + WebUtility.UrlEncode(token);
        return builder.Uri;
    }

    /* ---------------------------------- state -------------------------- */

    private async Task<RemoteResponse> StateAsync()
    {
        var agent = await AgentStateAsync().ConfigureAwait(false);
        var media = _media;
        var payload = new Dictionary<string, object?>
        {
            ["ok"] = true,
            ["v"] = 1,
            ["now"] = new Dictionary<string, object?>
            {
                ["title"] = media.Title,
                ["artist"] = media.Artist,
                ["album"] = media.Album,
                ["cover"] = ProxyUrl(media.CoverUrl),
                ["durationMs"] = media.DurationMs,
                ["positionMs"] = media.PositionMs,
                ["playing"] = media.Playing,
                ["transitioning"] = media.Transitioning,
                ["staleMs"] = _mediaAt == 0 ? -1 : Environment.TickCount64 - _mediaAt,
                ["source"] = agent.TrackSource,
                ["id"] = agent.TrackId,
                ["liked"] = agent.Liked,
            },
            ["agent"] = new Dictionary<string, object?>
            {
                ["volume"] = agent.Volume,
                ["muted"] = agent.Muted,
                ["mode"] = agent.Mode,
                ["modeTitle"] = agent.ModeTitle,
                ["liked"] = agent.Liked,
                ["effect"] = agent.Effect,
            },
            ["sources"] = SourcesPayload(),
            ["desktopLyrics"] = _settings.BackgroundLyricsEnabled,
            ["lyric"] = LyricContext(),
            ["remote"] = new Dictionary<string, object?>
            {
                ["port"] = Port,
                ["note"] = PortNote,
            },
        };

        return RemoteResponse.Json(200, JsonSerializer.Serialize(payload));
    }

    private static List<Dictionary<string, object?>> SourcesPayload()
    {
        var endpoint = App.Online?.Endpoint;
        if (endpoint is null)
        {
            return [];
        }

        var list = new List<Dictionary<string, object?>>();
        foreach (var source in endpoint.Sources)
        {
            var descriptor = MusicSourceCatalog.Find(source);
            if (descriptor is null)
            {
                continue;
            }

            list.Add(new Dictionary<string, object?>
            {
                ["id"] = descriptor.Id,
                ["label"] = descriptor.Label,
                ["short"] = descriptor.Short,
                ["accent"] = descriptor.Accent,
                ["hidden"] = descriptor.Hidden,
                ["experimental"] = descriptor.Experimental,
            });
        }

        return list;
    }

    private Dictionary<string, object?> LyricContext()
    {
        var frame = _lyric;
        if (frame is null)
        {
            return new Dictionary<string, object?> { ["has"] = false };
        }

        return new Dictionary<string, object?>
        {
            ["has"] = !string.IsNullOrWhiteSpace(frame.Now),
            ["now"] = frame.Now,
            ["previous"] = frame.Previous,
            ["next"] = frame.Next,
            ["translation"] = frame.Translation,
            ["positionMs"] = frame.PositionMs,
            ["staleMs"] = _lyricAt == 0 ? -1 : Environment.TickCount64 - _lyricAt,
        };
    }

    private async Task<RemoteAgentState> AgentStateAsync()
    {
        var cached = _agentState;
        if (Environment.TickCount64 - _agentAt < AgentCacheMs && cached.Attached)
        {
            return cached;
        }

        var json = await AgentAsync("__zxr.state()").ConfigureAwait(false);
        var state = ParseAgentState(json);
        if (state.Attached)
        {
            _agentState = state;
            _agentAt = Environment.TickCount64;
        }

        return state;
    }

    private static RemoteAgentState ParseAgentState(string? json)
    {
        if (string.IsNullOrWhiteSpace(json))
        {
            return RemoteAgentState.Empty;
        }

        try
        {
            using var document = JsonDocument.Parse(json);
            var root = document.RootElement;
            var trackSource = string.Empty;
            var trackId = string.Empty;
            if (root.TryGetProperty("track", out var track) && track.ValueKind == JsonValueKind.Object)
            {
                trackSource = Str(track, "source");
                trackId = Str(track, "id");
            }

            return new RemoteAgentState
            {
                Attached = true,
                HasPlayer = Bool(root, "hasPlayer"),
                Mode = Str(root, "mode"),
                ModeTitle = Str(root, "modeTitle"),
                Volume = root.TryGetProperty("volume", out var volume) && volume.ValueKind == JsonValueKind.Number ? volume.GetDouble() : null,
                Muted = Bool(root, "muted"),
                Liked = Bool(root, "liked"),
                Effect = Str(root, "effect"),
                TrackSource = trackSource,
                TrackId = trackId,
            };
        }
        catch (JsonException)
        {
            return RemoteAgentState.Empty;
        }
    }

    /* ---------------------------------- agent ------------------------- */

    /// <summary>执行 `window.__zxr.*`，返回值是脚本的 JSON 字符串（外层还有一层 JSON 引号）。</summary>
    private async Task<string?> AgentAsync(string expression)
    {
        var result = await UiAsync(async core =>
        {
            try
            {
                return await core.ExecuteScriptAsync($"window.__zxr ? ({expression}) : null").ConfigureAwait(false);
            }
            catch (Exception exception)
            {
                HostLog.Warn($"[remote] agent call failed expr={expression} err={exception.GetType().Name}");
                return null;
            }
        }).ConfigureAwait(false);

        if (string.IsNullOrEmpty(result) || result == "null")
        {
            _injected = false;
            return null;
        }

        // ExecuteScriptAsync 把返回值再 JSON 序列化一次：字符串会带引号，对象则原样。
        if (result.Length > 1 && result[0] == '"')
        {
            try
            {
                return JsonSerializer.Deserialize<string>(result);
            }
            catch (JsonException)
            {
                return null;
            }
        }

        return result;
    }

    private async Task<T?> UiAsync<T>(Func<CoreWebView2, Task<T>> action)
    {
        var core = _core;
        var app = Application.Current;
        if (core is null || app is null)
        {
            return default;
        }

        try
        {
            // Dispatcher.InvokeAsync 返回 DispatcherOperation<Task<T>>：先等它把工作排上 UI 线程，
            // 再等里面的异步部分结束，才是真正拿到的值。
            var operation = app.Dispatcher.InvokeAsync(async () =>
            {
                try
                {
                    return await action(core).ConfigureAwait(true);
                }
                catch (Exception exception)
                {
                    HostLog.Warn($"[remote] ui action failed err={exception.GetType().Name}: {exception.Message}");
                    return default(T);
                }
            });
            var pending = await operation.Task.ConfigureAwait(false);
            return await pending.ConfigureAwait(false);
        }
        catch (Exception exception)
        {
            HostLog.Warn($"[remote] dispatch failed err={exception.GetType().Name}");
            return default;
        }
    }

    private Task PostCommandAsync(string action) => PostJsonAsync($"{{\"v\":1,\"type\":\"command\",\"action\":\"{RemoteHttp.JsonEscape(action)}\"}}");

    private async Task PostJsonAsync(string json)
    {
        await UiAsync(async core =>
        {
            core.PostWebMessageAsJson(json);
            return 0;
        }).ConfigureAwait(false);
    }

    private Task PostMediaControlAsync(string action, double? positionMs)
    {
        var payload = positionMs is null
            ? $"{{\"v\":1,\"type\":\"host\",\"event\":\"mediaControl\",\"payload\":{{\"action\":\"{RemoteHttp.JsonEscape(action)}\"}}}}"
            : $"{{\"v\":1,\"type\":\"host\",\"event\":\"mediaControl\",\"payload\":{{\"action\":\"{RemoteHttp.JsonEscape(action)}\",\"positionMs\":{positionMs.Value.ToString("0", CultureInfo.InvariantCulture)}}}}}";
        return PostJsonAsync(payload);
    }

    private async Task<RemoteResponse> CommandAsync(RemoteRequest request)
    {
        var action = (request.QueryValue("action") ?? string.Empty).Trim();
        var allowed = action is "togglePlay" or "prev" or "next" or "stop" or "desktopLyrics"
            or "mute" or "like" or "mode";
        if (!allowed)
        {
            return RemoteResponse.Json(400, "{\"ok\":false,\"error\":\"bad-action\"}");
        }

        await PostCommandAsync(action).ConfigureAwait(false);
        if (action == "like")
        {
            // 收藏状态由 playerState().liked 经 agent 回读，重置缓存让下一次 /api/state 立刻拿到新值。
            _agentAt = 0;
        }

        HostLog.Info($"[remote] command action={action} remote={request.RemoteAddress}");
        return RemoteResponse.Json(200, "{\"ok\":true}");
    }

    private async Task<RemoteResponse> SeekAsync(RemoteRequest request)
    {
        if (!double.TryParse(request.QueryValue("ms"), NumberStyles.Float, CultureInfo.InvariantCulture, out var ms) || ms < 0)
        {
            return RemoteResponse.Json(400, "{\"ok\":false,\"error\":\"bad-ms\"}");
        }

        await PostMediaControlAsync("seek", ms).ConfigureAwait(false);
        HostLog.Info($"[remote] seek ms={(long)ms}");
        return RemoteResponse.Json(200, $"{{\"ok\":true,\"ms\":{(long)ms}}}");
    }

    /// <summary>显式播放/暂停（true/false），空则等价于 toggle。手机端按钮用它，状态好回读。</summary>
    private async Task<RemoteResponse> PlayingAsync(RemoteRequest request)
    {
        var raw = (request.QueryValue("on") ?? string.Empty).Trim();
        if (raw is "1" or "true" or "play")
        {
            await PostMediaControlAsync("play", null).ConfigureAwait(false);
            HostLog.Info("[remote] playing=1");
            return RemoteResponse.Json(200, "{\"ok\":true,\"playing\":true}");
        }

        if (raw is "0" or "false" or "pause")
        {
            await PostMediaControlAsync("pause", null).ConfigureAwait(false);
            HostLog.Info("[remote] playing=0");
            return RemoteResponse.Json(200, "{\"ok\":true,\"playing\":false}");
        }

        await PostCommandAsync("togglePlay").ConfigureAwait(false);
        HostLog.Info("[remote] playing=toggle");
        return RemoteResponse.Json(200, "{\"ok\":true,\"playing\":null}");
    }

    private async Task<RemoteResponse> VolumeAsync(RemoteRequest request)
    {
        if (!double.TryParse(request.QueryValue("value"), NumberStyles.Float, CultureInfo.InvariantCulture, out var value))
        {
            return RemoteResponse.Json(400, "{\"ok\":false,\"error\":\"bad-value\"}");
        }

        var json = await AgentAsync($"__zxr.volume({value.ToString("0.#", CultureInfo.InvariantCulture)})").ConfigureAwait(false);
        HostLog.Info($"[remote] volume value={value} result={json}");
        _agentAt = 0;
        return RemoteResponse.Json(200, json is null ? "{\"ok\":false}" : json);
    }

    private async Task<RemoteResponse> ModeAsync(RemoteRequest request)
    {
        var mode = (request.QueryValue("mode") ?? string.Empty).Trim();
        if (mode is not ("list" or "single" or "shuffle" or "smartmix"))
        {
            return RemoteResponse.Json(400, "{\"ok\":false,\"error\":\"bad-mode\"}");
        }

        var json = await AgentAsync($"__zxr.mode(\"{RemoteHttp.JsonEscape(mode)}\")").ConfigureAwait(false);
        HostLog.Info($"[remote] mode target={mode} result={json}");
        _agentAt = 0;
        return RemoteResponse.Json(200, json is null ? "{\"ok\":false}" : json);
    }

    /* --------------------------------- queue -------------------------- */

    private async Task<RemoteResponse> QueueAsync()
    {
        var json = await AgentAsync("__zxr.queue()").ConfigureAwait(false);
        if (json is null)
        {
            return RemoteResponse.Json(503, "{\"ok\":false,\"error\":\"player-not-ready\"}");
        }

        return RemoteResponse.Json(200, RewriteCovers(json));
    }

    private async Task<RemoteResponse> JumpAsync(RemoteRequest request)
    {
        if (!int.TryParse(request.QueryValue("index"), NumberStyles.Integer, CultureInfo.InvariantCulture, out var index) || index < 0)
        {
            return RemoteResponse.Json(400, "{\"ok\":false,\"error\":\"bad-index\"}");
        }

        var json = await AgentAsync($"__zxr.jump({index})").ConfigureAwait(false);
        HostLog.Info($"[remote] jump index={index} result={json}");
        return RemoteResponse.Json(200, json is null ? "{\"ok\":false}" : json);
    }

    /* --------------------------------- search ------------------------- */

    private async Task<RemoteResponse> SearchAsync(RemoteRequest request)
    {
        var query = (request.QueryValue("q") ?? string.Empty).Trim();
        if (query.Length is 0 or > 100)
        {
            return RemoteResponse.Json(400, "{\"ok\":false,\"error\":\"bad-query\"}");
        }

        var endpoint = App.Online?.Endpoint;
        if (endpoint is null)
        {
            return RemoteResponse.Json(503, "{\"ok\":false,\"error\":\"online-off\"}");
        }

        IEnumerable<string> sources = endpoint.Sources;
        var sourceFilter = (request.QueryValue("source") ?? string.Empty).Trim().ToLowerInvariant();
        if (sourceFilter.Length > 0)
        {
            var matched = endpoint.Sources.FirstOrDefault(source => string.Equals(source, sourceFilter, StringComparison.OrdinalIgnoreCase));
            if (matched is null)
            {
                return RemoteResponse.Json(400, "{\"ok\":false,\"error\":\"bad-source\"}");
            }

            sources = [matched];
        }

        var tracks = new List<Dictionary<string, object?>>();
        var failures = new List<string>();
        var tasks = sources.Select(source => SearchSourceAsync(endpoint, source, query)).ToArray();
        foreach (var task in tasks)
        {
            var (items, failure) = await task.ConfigureAwait(false);
            if (failure is not null)
            {
                failures.Add(failure);
            }

            foreach (var item in items)
            {
                tracks.Add(item);
            }
        }

        HostLog.Info($"[remote] search q={query} results={tracks.Count} failed={failures.Count}");
        var payload = new Dictionary<string, object?>
        {
            ["ok"] = true,
            ["q"] = query,
            ["tracks"] = tracks,
            ["failures"] = failures,
        };
        return RemoteResponse.Json(200, JsonSerializer.Serialize(payload));
    }

    private async Task<(List<Dictionary<string, object?>> Items, string? Failure)> SearchSourceAsync(OnlineEndpoint endpoint, string source, string query)
    {
        var items = new List<Dictionary<string, object?>>();
        try
        {
            var uri = $"http://127.0.0.1:{endpoint.Port}/api/search?source={WebUtility.UrlEncode(source)}&q={WebUtility.UrlEncode(query)}&limit=12&token={WebUtility.UrlEncode(endpoint.Token)}";
            using var response = await Http.GetAsync(uri).ConfigureAwait(false);
            if (!response.IsSuccessStatusCode)
            {
                return (items, source);
            }

            var body = await response.Content.ReadAsStringAsync().ConfigureAwait(false);
            using var document = JsonDocument.Parse(body);
            if (!document.RootElement.TryGetProperty("tracks", out var array) || array.ValueKind != JsonValueKind.Array)
            {
                return (items, source);
            }

            foreach (var track in array.EnumerateArray())
            {
                items.Add(new Dictionary<string, object?>
                {
                    ["source"] = Str(track, "source"),
                    ["id"] = Str(track, "id"),
                    ["title"] = Str(track, "title"),
                    ["artist"] = Str(track, "artist"),
                    ["album"] = Str(track, "album"),
                    ["durationMs"] = Num(track, "durationMs"),
                    ["cover"] = ProxyUrl(Str(track, "cover")),
                    ["playable"] = Bool(track, "playable"),
                    ["vip"] = track.TryGetProperty("vip", out var vip) && vip.ValueKind == JsonValueKind.True,
                });
            }
        }
        catch (Exception exception)
        {
            HostLog.Warn($"[remote] search source={source} failed err={exception.GetType().Name}");
            return (items, source);
        }

        return (items, null);
    }

    private async Task<RemoteResponse> PlayAsync(RemoteRequest request)
    {
        var title = (request.QueryValue("title") ?? string.Empty).Trim();
        var artist = (request.QueryValue("artist") ?? string.Empty).Trim();
        if (title.Length == 0)
        {
            return RemoteResponse.Json(400, "{\"ok\":false,\"error\":\"bad-title\"}");
        }

        var stopwatch = System.Diagnostics.Stopwatch.StartNew();
        var started = await AgentAsync($"__zxr.searchStart({JsonSerializer.Serialize(title + (artist.Length > 0 ? " " + artist : string.Empty))})").ConfigureAwait(false);
        if (started is null)
        {
            return RemoteResponse.Json(503, "{\"ok\":false,\"error\":\"player-not-ready\"}");
        }

        var state = "pending";
        for (var i = 0; i < 32 && state == "pending"; i += 1)
        {
            await Task.Delay(280).ConfigureAwait(false);
            var poll = await AgentAsync("__zxr.searchPoll()").ConfigureAwait(false);
            state = ReadState(poll) ?? "pending";
        }

        if (state is not ("done" or "timeout"))
        {
            HostLog.Warn($"[remote] play search state={state} title={title}");
            return RemoteResponse.Json(200, $"{{\"ok\":false,\"error\":\"search-{RemoteHttp.JsonEscape(state)}\"}}");
        }

        var clicked = await AgentAsync($"__zxr.play({JsonSerializer.Serialize(title)}, {JsonSerializer.Serialize(artist)})").ConfigureAwait(false);
        HostLog.Info($"[remote] play title={title} artist={artist} search={state} click={clicked} ms={stopwatch.ElapsedMilliseconds}");
        return RemoteResponse.Json(200, clicked ?? "{\"ok\":false}");
    }

    private static string? ReadState(string? json)
    {
        if (string.IsNullOrWhiteSpace(json))
        {
            return null;
        }

        try
        {
            using var document = JsonDocument.Parse(json);
            return document.RootElement.TryGetProperty("state", out var state) ? state.GetString() : null;
        }
        catch (JsonException)
        {
            return null;
        }
    }

    /* --------------------------------- lyrics ------------------------- */

    private async Task<RemoteResponse> LyricsAsync()
    {
        var media = _media;
        var lyrics = await EnsureLyricsAsync(media.Title, media.Artist).ConfigureAwait(false);
        var position = media.PositionMs;
        if (lyrics is not null && lyrics.Lines.Count > 0)
        {
            var index = -1;
            for (var i = 0; i < lyrics.Lines.Count; i += 1)
            {
                if (lyrics.Lines[i].TimeMs <= position + 120)
                {
                    index = i;
                }
                else
                {
                    break;
                }
            }

            return RemoteResponse.Json(200, JsonSerializer.Serialize(new Dictionary<string, object?>
            {
                ["ok"] = true,
                ["mode"] = "full",
                ["source"] = lyrics.Source,
                ["positionMs"] = position,
                ["activeIndex"] = index,
                ["lines"] = lyrics.Lines.Select(line => new Dictionary<string, object?>
                {
                    ["t"] = line.TimeMs,
                    ["text"] = line.Text,
                    ["tr"] = line.Translation,
                }).ToList(),
                ["context"] = LyricContext(),
            }));
        }

        return RemoteResponse.Json(200, JsonSerializer.Serialize(new Dictionary<string, object?>
        {
            ["ok"] = true,
            ["mode"] = "context",
            ["positionMs"] = position,
            ["lines"] = Array.Empty<object>(),
            ["context"] = LyricContext(),
        }));
    }

    private async Task<RemoteLyrics?> EnsureLyricsAsync(string title, string artist)
    {
        if (string.IsNullOrWhiteSpace(title))
        {
            return null;
        }

        var key = title + "\u0001" + artist;
        lock (_identities)
        {
            if (_lyrics.TryGetValue(key, out var cached) &&
                Environment.TickCount64 - cached.At < LyricsCacheMs)
            {
                return cached.Lines.Count > 0 ? cached : null;
            }
        }

        var identity = await EnsureIdentityAsync(title, artist).ConfigureAwait(false);
        if (identity is null)
        {
            return null;
        }

        var endpoint = App.Online?.Endpoint;
        if (endpoint is null)
        {
            return null;
        }

        try
        {
            var uri = $"http://127.0.0.1:{endpoint.Port}/api/lyric?source={WebUtility.UrlEncode(identity.Source)}&id={WebUtility.UrlEncode(identity.Id)}&token={WebUtility.UrlEncode(endpoint.Token)}";
            using var response = await Http.GetAsync(uri).ConfigureAwait(false);
            if (!response.IsSuccessStatusCode)
            {
                return null;
            }

            var body = await response.Content.ReadAsStringAsync().ConfigureAwait(false);
            using var document = JsonDocument.Parse(body);
            var root = document.RootElement;
            var lrc = Str(root, "lrc");
            var translation = Str(root, "translation");
            var merged = ParseLrc(lrc, string.IsNullOrWhiteSpace(translation) ? null : ParseLrc(translation, null));
            var lyrics = new RemoteLyrics
            {
                Source = identity.Source,
                At = Environment.TickCount64,
                Lines = merged,
            };
            lock (_identities)
            {
                _lyrics[key] = lyrics;
            }

            HostLog.Info($"[remote] lyrics source={identity.Source} lines={merged.Count} title={title}");
            return lyrics;
        }
        catch (Exception exception)
        {
            HostLog.Warn($"[remote] lyric failed err={exception.GetType().Name}");
            return null;
        }
    }

    private Task<RemoteTrackIdentity?> EnsureIdentityAsync(string title, string artist) =>
        ResolveIdentityAsync(title, artist);

    private async Task<RemoteTrackIdentity?> ResolveIdentityAsync(string title, string artist)
    {
        if (string.IsNullOrWhiteSpace(title))
        {
            return null;
        }

        var key = title + "\u0001" + artist;
        lock (_identities)
        {
            if (_identities.TryGetValue(key, out var known))
            {
                return known;
            }
        }

        var endpoint = App.Online?.Endpoint;
        if (endpoint is null)
        {
            return null;
        }

        foreach (var source in endpoint.Sources)
        {
            try
            {
                var uri = $"http://127.0.0.1:{endpoint.Port}/api/search?source={WebUtility.UrlEncode(source)}&q={WebUtility.UrlEncode(title)}&limit=8&token={WebUtility.UrlEncode(endpoint.Token)}";
                using var response = await Http.GetAsync(uri).ConfigureAwait(false);
                if (!response.IsSuccessStatusCode)
                {
                    continue;
                }

                var body = await response.Content.ReadAsStringAsync().ConfigureAwait(false);
                using var document = JsonDocument.Parse(body);
                if (!document.RootElement.TryGetProperty("tracks", out var tracks) || tracks.ValueKind != JsonValueKind.Array)
                {
                    continue;
                }

                var fallback = (RemoteTrackIdentity?)null;
                foreach (var track in tracks.EnumerateArray())
                {
                    var trackTitle = Str(track, "title");
                    if (!string.Equals(trackTitle, title, StringComparison.OrdinalIgnoreCase))
                    {
                        continue;
                    }

                    var trackArtist = Str(track, "artist");
                    var candidate = new RemoteTrackIdentity(Str(track, "source"), Str(track, "id"));
                    if (string.Equals(trackArtist, artist, StringComparison.OrdinalIgnoreCase) ||
                        trackArtist.Contains(artist, StringComparison.OrdinalIgnoreCase))
                    {
                        lock (_identities)
                        {
                            _identities[key] = candidate;
                        }

                        return candidate;
                    }

                    fallback ??= candidate;
                }

                if (fallback is not null)
                {
                    lock (_identities)
                    {
                        _identities[key] = fallback;
                    }

                    return fallback;
                }
            }
            catch (Exception exception)
            {
                HostLog.Warn($"[remote] identity source={source} failed err={exception.GetType().Name}");
            }
        }

        lock (_identities)
        {
            _identities[key] = null;
        }

        return null;
    }

    private static List<RemoteLyricLine> ParseLrc(string? lrc, List<RemoteLyricLine>? translation)
    {
        var lines = new List<RemoteLyricLine>();
        if (string.IsNullOrWhiteSpace(lrc))
        {
            return lines;
        }

        var translations = new Dictionary<int, string>();
        if (translation is not null)
        {
            foreach (var item in translation)
            {
                translations[(int)item.TimeMs] = item.Text;
            }
        }

        foreach (var raw in lrc.Replace("\r", string.Empty).Split('\n'))
        {
            var line = raw.Trim();
            if (line.Length == 0)
            {
                continue;
            }

            var matches = Stamp.Matches(line);
            if (matches.Count == 0)
            {
                continue;
            }

            var text = Stamp.Replace(line, string.Empty).Trim();
            foreach (Match match in matches)
            {
                var minutes = int.Parse(match.Groups[1].Value, CultureInfo.InvariantCulture);
                var seconds = int.Parse(match.Groups[2].Value, CultureInfo.InvariantCulture);
                var fraction = match.Groups[3].Value;
                var millis = fraction.Length switch
                {
                    0 => 0,
                    1 => int.Parse(fraction, CultureInfo.InvariantCulture) * 100,
                    2 => int.Parse(fraction, CultureInfo.InvariantCulture) * 10,
                    _ => int.Parse(fraction[..3], CultureInfo.InvariantCulture),
                };
                var timeMs = ((minutes * 60) + seconds) * 1000 + millis;
                if (text.Length == 0)
                {
                    continue;
                }

                lines.Add(new RemoteLyricLine(timeMs, text, translations.TryGetValue(timeMs, out var tr) ? tr : null));
            }
        }

        lines.Sort((left, right) => left.TimeMs.CompareTo(right.TimeMs));
        return lines;
    }

    private static readonly Regex Stamp = new(@"\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]", RegexOptions.Compiled);

    /* --------------------------------- proxy -------------------------- */
    private async Task<RemoteResponse> ProxyAsync(RemoteRequest request)
    {
        var raw = request.QueryValue("u");
        var endpoint = App.Online?.Endpoint;
        if (string.IsNullOrWhiteSpace(raw) || endpoint is null ||
            !Uri.TryCreate(raw, UriKind.Absolute, out var uri) ||
            (uri.Scheme != Uri.UriSchemeHttp && uri.Scheme != Uri.UriSchemeHttps) ||
            uri.Port != endpoint.Port ||
            (uri.Host != "127.0.0.1" && uri.Host != "localhost"))
        {
            return RemoteResponse.Text(400, "bad-url");
        }

        try
        {
            // 客户端带过来的地址里已经没有令牌（ProxyUrl 剥过），这里在服务端补回来。
            var target = HasToken(uri) ? uri : WithToken(uri, endpoint.Token);
            using var response = await Http.GetAsync(target).ConfigureAwait(false);
            var bytes = await response.Content.ReadAsByteArrayAsync().ConfigureAwait(false);
            var contentType = response.Content.Headers.ContentType?.MediaType ?? "application/octet-stream";
            if (!response.IsSuccessStatusCode)
            {
                return RemoteResponse.Text((int)response.StatusCode, "upstream");
            }

            return RemoteResponse.Bytes(contentType, bytes);
        }
        catch (Exception exception)
        {
            HostLog.Warn($"[remote] proxy failed err={exception.GetType().Name}");
            return RemoteResponse.Text(502, "upstream-failed");
        }
    }

    /* --------------------------------- helpers ------------------------ */

    private string RewriteCovers(string json)
    {
        var endpoint = App.Online?.Endpoint;
        if (endpoint is null)
        {
            return json;
        }

        // 上游 JSON 可能把 & 等字符转义成 \u0026（默认 JSON 编码器）：先还原成等价字面量，
        // 否则正则会把转义序列一并当成 URL 内容，代理参数随之损坏。
        json = json.Replace("\\u0026", "&", StringComparison.OrdinalIgnoreCase)
            .Replace("\\u002B", "+", StringComparison.OrdinalIgnoreCase)
            .Replace("\\u003D", "=", StringComparison.OrdinalIgnoreCase);
        // 队列行只有标题/歌手，没有封面 URL；这里只做一次保险性替换。
        // 注意要整段替换成代理地址（并剥掉令牌），否则原样拼接会把 `&token=` 一起透出去。
        return Regex.Replace(
            json,
            $@"http://127\.0\.0\.1:{endpoint.Port}/[^\s""'<>]+",
            (match) => ProxyUrl(match.Value),
            RegexOptions.IgnoreCase);
    }

    private static string Str(JsonElement root, string name) =>
        root.ValueKind == JsonValueKind.Object && root.TryGetProperty(name, out var value) && value.ValueKind == JsonValueKind.String
            ? value.GetString() ?? string.Empty
            : string.Empty;

    private static long Num(JsonElement root, string name)
    {
        if (root.ValueKind != JsonValueKind.Object || !root.TryGetProperty(name, out var value))
        {
            return 0;
        }

        return value.ValueKind switch
        {
            JsonValueKind.Number => value.TryGetInt64(out var l) ? l : (long)value.GetDouble(),
            JsonValueKind.String => long.TryParse(value.GetString(), NumberStyles.Integer, CultureInfo.InvariantCulture, out var parsed) ? parsed : 0,
            _ => 0,
        };
    }

    private static bool Bool(JsonElement root, string name) =>
        root.ValueKind == JsonValueKind.Object && root.TryGetProperty(name, out var value) &&
        (value.ValueKind == JsonValueKind.True || (value.ValueKind == JsonValueKind.String && value.GetString() == "1"));

    public void Dispose()
    {
        if (_disposed)
        {
            return;
        }

        _disposed = true;
        StopListener("dispose");
        _tick.Dispose();
        if (_core is not null)
        {
            try
            {
                _core.WebMessageReceived -= OnWebMessage;
                _core.NavigationCompleted -= OnNavigationCompleted;
            }
            catch
            {
                // WebView2 已销毁。
            }
        }

        _core = null;
        _webView = null;
    }

    private sealed class RemoteMedia
    {
        internal static readonly RemoteMedia Empty = new();

        internal string Title { get; init; } = string.Empty;
        internal string Artist { get; init; } = string.Empty;
        internal string Album { get; init; } = string.Empty;
        internal string CoverUrl { get; init; } = string.Empty;
        internal long DurationMs { get; init; }
        internal long PositionMs { get; init; }
        internal bool Playing { get; init; }
        internal bool Transitioning { get; init; }
    }

    private sealed class RemoteLyricFrame
    {
        internal string Now { get; init; } = string.Empty;
        internal string Previous { get; init; } = string.Empty;
        internal string Next { get; init; } = string.Empty;
        internal string Translation { get; init; } = string.Empty;
        internal long PositionMs { get; init; }
        internal bool Playing { get; init; }
    }

    private sealed class RemoteAgentState
    {
        internal static readonly RemoteAgentState Empty = new();

        internal bool Attached { get; init; }
        internal bool HasPlayer { get; init; }
        internal string Mode { get; init; } = string.Empty;
        internal string ModeTitle { get; init; } = string.Empty;
        internal double? Volume { get; init; }
        internal bool Muted { get; init; }
        internal bool Liked { get; init; }
        internal string Effect { get; init; } = string.Empty;
        internal string TrackSource { get; init; } = string.Empty;
        internal string TrackId { get; init; } = string.Empty;
    }

    private sealed record RemoteTrackIdentity(string Source, string Id);

    private sealed class RemoteLyrics
    {
        internal string Source { get; init; } = string.Empty;
        internal long At { get; init; }
        internal List<RemoteLyricLine> Lines { get; init; } = [];
    }

    private sealed record RemoteLyricLine(long TimeMs, string Text, string? Translation);

    /// <summary>一条手机舞台的 SSE 订阅：Publish 后唤醒，只保留最新帧。</summary>
    private sealed class RemoteLiveClient : IDisposable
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
}
