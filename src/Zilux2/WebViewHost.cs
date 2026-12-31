using System.Diagnostics;
using System.IO;
using System.Net.Http;
using System.Reflection;
using System.Security.Cryptography;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Windows;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using System.Windows.Threading;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.Wpf;
using Zilux2.AirPlay;
using Zilux2.AirPlay.Audio;
using Zilux2.AirPlay.Protocol;
using Zilux2.Audio;
using Zilux2.Local;
using Zilux2.Media;
using Zilux2.Online;
using Zilux2.Online.Account;
using Zilux2.Settings;
using Zilux2.Updates;

namespace Zilux2;

internal static class HostInfo
{
    public static readonly string Version = ReadVersion();

    /// <summary>构建时烘焙进程序集的 GitHub 仓库（owner/name），更新通道用；空字符串表示未配置。</summary>
    public static readonly string UpdateRepo = ReadUpdateRepo();

    private static string ReadVersion()
    {
        var version = typeof(HostInfo).Assembly.GetName().Version;
        return version is null ? "1.0.0" : $"{version.Major}.{version.Minor}.{version.Build}";
    }

    private static string ReadUpdateRepo()
    {
        foreach (var attribute in typeof(HostInfo).Assembly.GetCustomAttributes<AssemblyMetadataAttribute>())
        {
            if (string.Equals(attribute.Key, "ZiluxUpdateRepo", StringComparison.Ordinal) &&
                !string.IsNullOrWhiteSpace(attribute.Value))
            {
                return attribute.Value.Trim();
            }
        }

        return string.Empty;
    }
}

internal enum WebContentKind
{
    /// <summary>ZILUX2_DEV_URL: navigate straight to a dev server.</summary>
    DevUrl,

    /// <summary>A folder mapped onto https://zilux2.local.</summary>
    LocalFolder,
}

internal sealed class WebContentPlan
{
    public const string VirtualHost = "zilux2.local";

    public required WebContentKind Kind { get; init; }

    public string? DevUrl { get; init; }

    public string? FolderPath { get; init; }

    public string Origin => Kind == WebContentKind.DevUrl && DevUrl is not null
        ? new Uri(DevUrl).GetLeftPart(UriPartial.Authority)
        : $"https://{VirtualHost}";

    public string NavigationUrl => Kind == WebContentKind.DevUrl
        ? DevUrl!
        : $"https://{VirtualHost}/index.html?v={BuildStamp}";

    /// <summary>
    /// 缓存指纹：宿主程序集指纹 + web 目录内容修改时间。
    /// 只换 web 资源（热替换 dist\Zilux2\web）时也必须变化，否则 WebView2 会继续用缓存的旧 index.html/旧包。
    /// </summary>
    private string BuildStamp
    {
        get
        {
            var hostStamp = typeof(WebContentPlan).Assembly.ManifestModule.ModuleVersionId.ToString("N")[..8];
            try
            {
                if (!string.IsNullOrEmpty(FolderPath))
                {
                    var index = Path.Combine(FolderPath, "index.html");
                    var indexTicks = File.Exists(index) ? File.GetLastWriteTimeUtc(index).Ticks : 0L;
                    var latest = indexTicks;
                    var assets = Path.Combine(FolderPath, "assets");
                    if (Directory.Exists(assets))
                    {
                        foreach (var file in Directory.EnumerateFiles(assets))
                        {
                            var ticks = File.GetLastWriteTimeUtc(file).Ticks;
                            if (ticks > latest) latest = ticks;
                        }
                    }
                    return $"{hostStamp}-{latest:x}";
                }
            }
            catch
            {
                // 指纹失败不影响导航，回退宿主指纹
            }
            return hostStamp;
        }
    }

    public bool IsDevMode =>
        string.Equals(Environment.GetEnvironmentVariable("ZILUX2_DEV"), "1", StringComparison.Ordinal);

    /// <summary>Contract 3.3 priority: dev URL, explicit web dir, bundled web dir, nothing.</summary>
    public static WebContentPlan? Resolve(out string failure)
    {
        failure = string.Empty;

        var devUrl = Environment.GetEnvironmentVariable("ZILUX2_DEV_URL");
        if (!string.IsNullOrWhiteSpace(devUrl))
        {
            devUrl = devUrl.Trim();
            if (Uri.TryCreate(devUrl, UriKind.Absolute, out var uri) &&
                (uri.Scheme == Uri.UriSchemeHttp || uri.Scheme == Uri.UriSchemeHttps))
            {
                HostLog.Info($"content.resolve source=dev-url url={devUrl}");
                return new WebContentPlan { Kind = WebContentKind.DevUrl, DevUrl = devUrl };
            }

            failure = $"环境变量 ZILUX2_DEV_URL 不是合法的 http/https 地址：{devUrl}";
            return null;
        }

        var webDir = Environment.GetEnvironmentVariable("ZILUX2_WEB_DIR");
        if (!string.IsNullOrWhiteSpace(webDir))
        {
            var folder = ResolveExistingFolder(webDir.Trim());
            if (HasIndex(folder))
            {
                HostLog.Info($"content.resolve source=web-dir folder={folder}");
                return new WebContentPlan { Kind = WebContentKind.LocalFolder, FolderPath = folder };
            }

            failure = $"环境变量 ZILUX2_WEB_DIR 指向的目录里没有 index.html：{folder}";
            return null;
        }

        var bundled = Path.Combine(AppContext.BaseDirectory, "web");
        if (HasIndex(bundled))
        {
            HostLog.Info($"content.resolve source=bundled folder={bundled}");
            return new WebContentPlan { Kind = WebContentKind.LocalFolder, FolderPath = bundled };
        }

        failure = $"没有设置 ZILUX2_DEV_URL / ZILUX2_WEB_DIR，程序目录下也没有打包好的前端：{bundled}";
        return null;
    }

    private static bool HasIndex(string folder) => File.Exists(Path.Combine(folder, "index.html"));

    private static string ResolveExistingFolder(string raw)
    {
        if (Path.IsPathRooted(raw))
        {
            return Path.GetFullPath(raw);
        }

        // Relative paths are natural from a shell; also accept paths relative to the exe
        // directory so double-clicking the exe next to a web folder behaves sanely.
        var fromWorkingDirectory = Path.GetFullPath(raw, Environment.CurrentDirectory);
        if (Directory.Exists(fromWorkingDirectory))
        {
            return fromWorkingDirectory;
        }

        var fromBaseDirectory = Path.GetFullPath(raw, AppContext.BaseDirectory);
        return Directory.Exists(fromBaseDirectory) ? fromBaseDirectory : fromWorkingDirectory;
    }
}

internal sealed partial class WebViewHost : IDisposable
{
    private readonly PluginPlatformBroker _platformBroker;

    private const int MaxMessageChars = 64 * 1024;
    private const int MaxAirPlayMessageChars = 8 * 1024;
    // 直播歌词帧包含真实逐字歌词、完整外观快照和当前队列，会超过普通控制消息的 64K 上限。
    // 该通道只接收主页面发来的只读展示数据，单独放宽上限，其余消息仍严格保持原限制。
    private const int MaxLiveLyricsMessageChars = 1024 * 1024;
    // 桌面歌词同步会带当前句前后最多 24 行逐字歌词（70–115KB），按普通消息 64K 会被拒收，
    // 导致桌面歌词/OSD 停在旧行。只对这个只读展示通道放宽到 512K，其余消息仍保持 64K。
    private const int MaxLyricsMessageChars = 512 * 1024;

    // Contract 3.2: keep Chromium from throttling a mostly-static, occasionally occluded window.
    private static readonly string BrowserArguments =
        // HardwareMediaKeyHandling：不让 WebView2 自己再建一个媒体会话，Windows「正在播放」只留宿主这一条
        // UseEcoQoSForBackgroundProcess：Chromium 默认会把后台 renderer 交给 Windows 的 EcoQoS 限频；
        //   主屏跑游戏时它就是副屏掉帧的第二只推手，关掉。进程级的 EcoQoS 由 ProcessScheduling 处理。
        "--disable-features=CalculateNativeWinOcclusion,IntensiveWakeUpThrottling,HardwareMediaKeyHandling,UseEcoQoSForBackgroundProcess " +
        "--disable-backgrounding-occluded-windows " +
        "--disable-background-timer-throttling " +
        "--disable-renderer-backgrounding " +
        // 双显卡机器上别让 WebView2 落到核显：游戏在独显跑满时，核显窗口还要跨 GPU 合成，掉得更狠。
        "--force_high_performance_gpu " +
        "--autoplay-policy=no-user-gesture-required" +
        // 仅调试用：CDP 截图/自动化时追加浏览器参数，例如 --remote-debugging-port=9333。
        (Environment.GetEnvironmentVariable("ZILUX2_WEBVIEW_ARGS") is { Length: > 0 } extra ? " " + extra : "");

    private readonly MainWindow _window;
    private readonly WebView2 _webView;
    private readonly WebContentPlan _plan;
    private readonly SettingsBridge? _settingsBridge;
    private readonly SettingsService? _settings;
    private readonly AudioFeatureService? _audio;
    private readonly MediaSessionService? _media;
    private readonly AirPlayService? _airplay;
    private readonly LocalMusicService _localMusic;
    private readonly NativeAudioOutput _nativeAudio = new();
    private readonly UpdateService? _updates;
    private readonly PluginCatalogService _pluginCatalog = new();
    private bool _backdropTransparent;
    private const int OnlineRetryIntervalMs = 500;
    private const int OnlineRetryLimit = 40;

    // Cover art for AirPlay: fetched from the page's loopback URL, downscaled to 300 px and sent as
    // JPEG (application/x-dmap-tagged). One shared client, short timeout, failures are non-fatal.
    private static readonly HttpClient AirPlayArtworkClient = new() { Timeout = TimeSpan.FromSeconds(6) };
    private string? _airplayArtworkKey;
    private int _airplayArtworkGeneration;

    // 页面取流节点编号：同一页面上可能残留多个节点同时送 PCM，只认最新的一个。
    private int _airplayTapId = -1;
    private long _airplayTapIdStamp;
    private bool _disposed;
    private bool _trayParked;
    private bool _pageReady;
    private bool _firstContentReady;
    private bool _recoverAttempted;
    private int _audioPostPending;
    private DispatcherTimer? _onlineRetryTimer;
    private int _onlineRetryAttempts;

    /// <summary>
    /// 主页面创建好的 WebView2 环境。桌面背景歌词的第二个窗口要复用它：同一个 user data folder
    /// 意味着同一个站点存储（localStorage 里的歌词样式/背景模式/偏移，两窗口自动共享）。
    /// </summary>
    public CoreWebView2Environment? SharedEnvironment { get; private set; }

    /// <summary>桌面壁纸层要开第二个 WebView2，导航地址与主页面同一份内容。</summary>
    internal string SharedNavigationUrl => _plan.NavigationUrl;

    /// <summary>桌面层的 WebView2 也要做同一份虚拟主机映射，否则 https://zilux2.local 打不开。</summary>
    internal string? SharedFolderPath => _plan.Kind == WebContentKind.LocalFolder ? _plan.FolderPath : null;

    internal string SharedVirtualHost => WebContentPlan.VirtualHost;

    internal const string WallpaperVirtualHost = "wallpaper.zilux2.local";

    internal PluginRuntimePackage? FindPluginContribution(string contribution) =>
        _pluginCatalog.FindRuntimePackage(contribution);

    internal string BackgroundLyricEffectsSnapshot() => _pluginCatalog.BuildSnapshotJson(backgroundLyrics: true);

    /// <summary>共享环境就绪通知（背景窗口可能比 WebView2 初始化更早被请求）。</summary>
    public event Action? SharedEnvironmentReady;

    /// <summary>页面首帧可用（页面发出 ready 或首次导航成功）：窗口用它从透明淡入。</summary>
    public event Action? FirstContentReady;
    public event Action? StartupPreviewReady;

    /// <summary>系统默认播放设备变化（设置页直接点选设备时触发 OSD）。</summary>
    internal event Action<SystemAudioOutputDevice?, SystemAudioOutputDevice>? SystemAudioOutputChanged;

    /// <summary>
    /// 接管窗口四边/四角 5px 的缩放热区。WebView2 是子 HWND，WPF 的 WindowChrome 命中不到它；
    /// 旧实现把页面缩进 6px 露出主题色边条来换取可缩放——那条边就是用户看到的「框」。
    /// 现在页面满窗铺，pointerdown 在最外层捕获阶段换算成边/角后走既有的 resize 消息。
    /// 页面自己的交互优先：命中按钮/链接/输入框/滚动条时不再抢成窗口缩放。
    /// </summary>
    private const string EdgeResizeScript = """
(() => {
    if (window.top !== window) return;
    window.ziluxNativeSplash = true;
    // 8px 边 / 18px 角是窗口缩放的抓取范围（原来是 5/12，太窄，贴着屏幕边拖很难抓中）；
    // 页面满窗铺，热区只能由页面转发。
    const EDGE = 8;
    const CORNER = 18;
    // 最外侧 2px 是「绝对边缘」：这里即使压着按钮也优先当窗口缩放，
    // 因为没有任何控件该把可点区域铺到窗口最外沿 2px，而贴边的按钮常常就在 8px 内。
    const HARD_EDGE = 2;
    const INTERACTIVE = 'button, a, input, textarea, select, [contenteditable="true"], [data-no-window-resize]';

    // 指针落在可滚动祖先的滚动条轨道上时不要当窗口缩放：右侧滚动条约 15px，
    // 会和 5px 的边缘热区重叠，否则拖滚动条会变成拖窗口。overflow:hidden 的裁剪容器
    // 没有滚动条，不能按 scrollHeight 误判（否则大块边缘热区会失效）。
    const isOverScrollbar = (event) => {
        for (let el = event.target instanceof Element ? event.target : null; el; el = el.parentElement) {
            const style = getComputedStyle(el);
            const rect = el.getBoundingClientRect();
            const canScrollY = style.overflowY === 'auto' || style.overflowY === 'scroll';
            const canScrollX = style.overflowX === 'auto' || style.overflowX === 'scroll';
            if (canScrollY && el.scrollHeight > el.clientHeight &&
                event.clientX > rect.right - (el.offsetWidth - el.clientWidth)) {
                return true;
            }
            if (canScrollX && el.scrollWidth > el.clientWidth &&
                event.clientY > rect.bottom - (el.offsetHeight - el.clientHeight)) {
                return true;
            }
        }
        return false;
    };

    const edgeAt = (x, y) => {
        const width = window.innerWidth;
        const height = window.innerHeight;
        const left = x <= EDGE;
        const right = x >= width - EDGE;
        const top = y <= EDGE;
        const bottom = y >= height - EDGE;
        if (!(left || right || top || bottom)) return '';
        if (left && y <= CORNER) return 'topleft';
        if (right && y <= CORNER) return 'topright';
        if (left && y >= height - CORNER) return 'bottomleft';
        if (right && y >= height - CORNER) return 'bottomright';
        if (left) return 'left';
        if (right) return 'right';
        if (top) return 'top';
        return 'bottom';
    };

    const hardEdgeAt = (x, y) => x <= HARD_EDGE || x >= window.innerWidth - HARD_EDGE ||
        y <= HARD_EDGE || y >= window.innerHeight - HARD_EDGE;

    // 与 pointerdown 使用同一套判定：可交互元素/滚动条上不抢缩放，最外 2px 例外。
    // 这样光标提示和实际能拖的区域完全一致。
    const resizeEdgeAt = (event) => {
        const edge = edgeAt(event.clientX, event.clientY);
        if (!edge) return '';
        if (hardEdgeAt(event.clientX, event.clientY)) return edge;
        const onInteractive = event.target instanceof Element && !!event.target.closest(INTERACTIVE);
        if (onInteractive) return '';
        if (isOverScrollbar(event)) return '';
        return edge;
    };

    const EDGE_CURSORS = {
        left: 'ew-resize', right: 'ew-resize', top: 'ns-resize', bottom: 'ns-resize',
        topleft: 'nwse-resize', bottomright: 'nwse-resize',
        topright: 'nesw-resize', bottomleft: 'nesw-resize',
    };
    const EDGE_NAMES = Object.keys(EDGE_CURSORS);
    let edgeCursorStyle = null;
    const setResizeCursor = (edge) => {
        if (!document.documentElement) return;
        if (!edgeCursorStyle) {
            edgeCursorStyle = document.createElement('style');
            edgeCursorStyle.textContent = EDGE_NAMES.map((name) =>
                `html.zl-edge-${name}, html.zl-edge-${name} * { cursor: ${EDGE_CURSORS[name]} !important; }`
            ).join('\n');
            document.documentElement.appendChild(edgeCursorStyle);
        }
        for (const name of EDGE_NAMES) {
            document.documentElement.classList.toggle(`zl-edge-${name}`, name === edge);
        }
    };

    window.addEventListener('pointerdown', (event) => {
        if (event.button !== 0 || event.defaultPrevented) return;
        const edge = resizeEdgeAt(event);
        if (!edge) return;

        event.preventDefault();
        event.stopPropagation();
        // 把按下瞬间的页面坐标一并交给宿主：宿主用客户区在屏幕上的原点 + 当前 DPI
        // 还原成物理屏幕坐标再启动系统缩放循环。若宿主收到消息时现取 GetCursorPos，
        // 快速拖动期间光标已经移开的距离会被当成新的抓取偏移，窗口边缘就会一直
        // 落后光标一段（手感上就是「鼠标位置不准」）。
        window.chrome.webview.postMessage({
            v: 1, type: 'resize', edge,
            x: Math.round(event.clientX * 100) / 100,
            y: Math.round(event.clientY * 100) / 100,
        });
    }, true);

    // 光标提示：靠近边缘时换成缩放光标。页面里的 canvas / 标题栏经常自带
    // grab / pointer / default，只写 documentElement.style.cursor 会被子元素
    // 覆盖，所以用 html 上的 zl-edge-* 类 + !important 规则强制统一。
    let cursorEdge = '';
    const updateCursor = (event) => {
        const next = resizeEdgeAt(event);
        if (next === cursorEdge) return;
        cursorEdge = next;
        setResizeCursor(next);
    };
    const clearCursor = () => {
        if (!cursorEdge) return;
        cursorEdge = '';
        setResizeCursor('');
    };
    window.addEventListener('pointermove', updateCursor, { passive: true });
    window.addEventListener('pointercancel', clearCursor, { passive: true });
    window.addEventListener('pointerleave', clearCursor, { passive: true });
    window.addEventListener('blur', clearCursor);
})();
""";

    public WebViewHost(
        MainWindow window,
        WebView2 webView,
        WebContentPlan plan,
        SettingsService? settings,
        AudioFeatureService? audio = null,
        MediaSessionService? media = null,
        AirPlayService? airplay = null)
    {
        _window = window;
        _webView = webView;
        _plan = plan;
        _platformBroker = new PluginPlatformBroker(_pluginCatalog);
        BundledPlugins.EnsureInstalled(_pluginCatalog);
        // 凭据仓按平台插件隔离：所有者解析与「是否启用且依赖闭环」都实时取自插件目录状态。
        PluginCredentialVault.Configure(
            Path.Combine(HostFolders.Root, "plugin-data"),
            source => _pluginCatalog.FindLoginOwner(source),
            source =>
            {
                var owner = _pluginCatalog.FindLoginOwner(source);
                return owner is not null && _pluginCatalog.IsPluginActive(owner) ? owner : null;
            },
            pluginId => _pluginCatalog.IsPluginActive(pluginId));
        _settingsBridge = settings is null ? null : new SettingsBridge(settings);
        _settings = settings;
        _audio = audio;
        _media = media;
        _airplay = airplay;
        _localMusic = new LocalMusicService(
            window,
            () => _webView.CoreWebView2,
            PostJson,
            settings is null ? null : () => settings.DownloadDirectory,
            settings is null ? null : () => settings.WatchLocalFolder);
        if (settings is not null)
        {
            // general 段变更（目录监控开关）需要即时生效；开机自启由 App 订阅同一事件处理。
            settings.GeneralChanged += OnGeneralSettingsChanged;
        }
        // 离线节拍分析（/api/analysis）需要把本地曲库 rel 解析成磁盘路径；回调来自分析线程池，
        // CreateLocalMusicService 之后才能接线，App.Online 在窗口创建前就已经 Start。
        if (App.Online is { } online)
        {
            online.LocalPathResolver = ResolveLocalTrackPathForAnalysis;
            // 标签写入成功后刷新曲库（回调来自 /api/local/tag 的 HTTP 线程，方法内部再切 UI）。
            online.LocalFileChanged = NotifyLocalFileChanged;
            // 登录状态检测（第四十六轮）：后台验证发现掉登录 → 推 account 事件并提醒。
            online.AccountSessionExpired += OnAccountSessionExpired;
        }
        // 自动更新：状态推送从任意线程回来，统一调度到 UI 线程再 PostWebMessage。
        _updates = settings is null
            ? null
            : new UpdateService(settings, PostJsonFromAnyThread, RequestShutdownForUpdate);
        if (_media is not null)
        {
            _media.ControlRequested += OnMediaControlRequested;
        }

        if (_airplay is not null)
        {
            _airplay.StatusChanged += OnAirPlayStatusChanged;
            _airplay.RemoteCommandReceived += OnAirPlayRemoteCommand;
            _airplay.PlaybackStateReceived += OnAirPlayPlaybackState;
            _airplay.OccupancyChanged += OnAirPlayOccupancyChanged;
        }
        _nativeAudio.Faulted += OnNativeAudioRendererFaulted;
    }

    /// <summary>
    /// 软件内壁纸层要给页面「挖洞」：WebView2 是子 HWND，只有把它的默认背景刷成透明，
    /// 下层的 WPF 视频表面才能透出来（页面侧同时加 html 透明类）。
    /// 传 false 恢复成窗口主题底色，行为与没有壁纸时一致。
    /// </summary>
    internal void SetTransparentBackdrop(bool transparent)
    {
        try
        {
            _backdropTransparent = transparent;
            _webView.DefaultBackgroundColor = transparent
                ? System.Drawing.Color.Transparent
                : ResolveBackdropColor();
        }
        catch (Exception exception) when (exception is InvalidOperationException or ObjectDisposedException)
        {
            HostLog.Warn($"[webview] transparent backdrop skipped: {exception.GetType().Name}");
        }
    }

    /// <summary>
    /// 首帧前 WebView2 的自涂底色。跟随系统读 Windows 偏好，自动定时按本地时钟解析；
    /// 页面实际背景色由主题令牌决定（深色 #08090c，浅色 #ffffff）。
    /// </summary>
    private System.Drawing.Color ResolveBackdropColor()
    {
        var dark = _settings?.IsAppDarkNow()
            ?? AppearanceSettings.IsColorModeDark(AppearanceSettings.ColorModeSystem);
        return dark
            ? System.Drawing.Color.FromArgb(255, 8, 9, 12)
            : System.Drawing.Color.FromArgb(255, 255, 255, 255);
    }

    /// <summary>页面主题已接管后，让导航/恢复期间的自涂底色与页面当前背景保持一致。</summary>
    private void UpdateBackdropColor(string? hex)
    {
        if (_backdropTransparent || string.IsNullOrWhiteSpace(hex)) return;
        try
        {
            var color = (System.Windows.Media.Color)ColorConverter.ConvertFromString(hex)!;
            _webView.DefaultBackgroundColor = System.Drawing.Color.FromArgb(255, color.R, color.G, color.B);
        }
        catch (Exception exception) when (exception is FormatException or NotSupportedException or InvalidOperationException or ObjectDisposedException)
        {
            HostLog.Warn($"[webview] backdrop color ignored: {hex} ({exception.GetType().Name})");
        }
    }

    public async Task InitializeAsync()
    {
        try
        {
            // 首帧前 WebView2 自涂的背景：跟当前界面明暗（跟随 Windows / 固定浅色 / 固定深色）
            // 一致，避免深色下启动或恢复时闪白。页面 ready 后会按自身主题接管。
            _webView.DefaultBackgroundColor = ResolveBackdropColor();

            var userDataFolder = Path.Combine(HostFolders.Root, "WebView2");
            // 设置页「清理浏览器缓存」在运行期只能写标记，这里在环境创建前真正删掉。
            Zilux2.Storage.CacheService.ClearPendingWebView2();
            Directory.CreateDirectory(userDataFolder);

            HostLog.Info($"webview2 environment creating: udf={userDataFolder} dev={_plan.IsDevMode}");
            var options = new CoreWebView2EnvironmentOptions(BrowserArguments);
            var environment = await CoreWebView2Environment.CreateAsync(null, userDataFolder, options);
            if (_disposed)
            {
                return;
            }

            HostLog.Info($"webview2 runtime: {environment.BrowserVersionString}");
            SharedEnvironment = environment;
            SharedEnvironmentReady?.Invoke();
            await _webView.EnsureCoreWebView2Async(environment);
            if (_disposed)
            {
                return;
            }

            var core = _webView.CoreWebView2 ??
                       throw new InvalidOperationException("CoreWebView2 was null after successful initialization.");

            var devMode = _plan.IsDevMode;
            // 壁纸页面常自带 alert() 之类，弹框会挡住整站 UI；只对壁纸 origin 静默吞掉。
            // 壁纸页面自带 alert() 时会弹一个原生框挡住整站（脚本对话框在 iframe 里拦不住），
            // 只对壁纸 origin 把 alert/confirm/prompt 换成空实现；自家 UI 的 prompt 不受影响。
            _ = core.AddScriptToExecuteOnDocumentCreatedAsync(
                "(function(){try{if(location.host!=='zilux-wp.local')return;window.alert=function(){};" +
                "window.confirm=function(){return false;};window.prompt=function(){return null;};}catch(e){}})();");
            // 这里**不能**订阅 ScriptDialogOpening 来「静默吞掉」对话框：
            // `Accept()` 的语义是「代替用户回答」——prompt 直接返回 ResultText（默认空串）、
            // confirm 直接返回 true，并且不会弹出任何原生框。订阅之后自家 UI 的
            // `window.prompt`（改下载目录、粘贴 Cookie）就永远拿到空值，功能看起来「没反应」。
            // 壁纸页由上面那段注入脚本在自己的文档里把 alert/confirm/prompt 换成空实现，
            // 注入对同源 iframe 同样生效，所以不需要在宿主侧再拦一层。
            core.Settings.AreDefaultContextMenusEnabled = false;
            core.Settings.IsStatusBarEnabled = false;
            core.Settings.AreDevToolsEnabled = devMode;
            core.Settings.AreBrowserAcceleratorKeysEnabled = devMode;
            // 播放器不是浏览器：触摸板 / 触屏的双指捏合缩放与 Ctrl+滚轮缩放都会把整个界面放大，
            // 且缩放会被 WebView2 按站点记住，误触后很难恢复，这里统一关掉并把缩放归位。
            core.Settings.IsPinchZoomEnabled = false;
            core.Settings.IsZoomControlEnabled = false;
            // 鼠标侧键 / 触摸板横扫的前进后退统一由页面自己的导航栈处理（app.ts navigateBack/navigateForward）；
            // 关掉 WebView2 原生横扫历史导航，避免 Chromium 绕过应用页面栈翻到浏览器旧历史。
            core.Settings.IsSwipeNavigationEnabled = false;
            _webView.ZoomFactor = 1.0;
            HostLog.Info($"webview2 zoom disabled pinch={core.Settings.IsPinchZoomEnabled} control={core.Settings.IsZoomControlEnabled} swipeNav={core.Settings.IsSwipeNavigationEnabled} factor={_webView.ZoomFactor:0.00}");

            core.WebMessageReceived += OnWebMessageReceived;
            core.ProcessFailed += OnProcessFailed;
            core.NavigationStarting += OnNavigationStarting;
            core.NavigationCompleted += OnNavigationCompleted;
            core.NewWindowRequested += OnNewWindowRequested;
            core.PermissionRequested += OnPermissionRequested;
            FlushPendingPosts();

            // 设置页的「打开 DevTools」入口（/api/host/devtools）。发布版平时关闭 DevTools，
            // 只有用户主动点击时才临时打开；回调线程在 HTTP 侧，宿主实现里切回 UI 线程。
            if (App.Online is { } onlineService)
            {
                onlineService.OpenDevTools = OpenDevToolsWindow;
                // 原生音频输出：页面音频 Worker 经本机 WebSocket 直送 PCM，由 NativeAudioOutput 独立线程消费。
                onlineService.NativeAudioPush = _nativeAudio.Push;
            }

            // 注入窗口边缘缩放监听（见 EdgeResizeScript 注释）。失败只损失贴边缩放，不阻断启动。
            try
            {
                var scriptId = await core.AddScriptToExecuteOnDocumentCreatedAsync(EdgeResizeScript);
                HostLog.Info($"webview2.edgeResize injected id={scriptId}");
            }
            catch (Exception exception)
            {
                HostLog.Warn($"webview2.edgeResize inject failed: {exception.Message}");
            }

            if (_plan.Kind == WebContentKind.LocalFolder)
            {
                core.SetVirtualHostNameToFolderMapping(
                    WebContentPlan.VirtualHost,
                    _plan.FolderPath!,
                    CoreWebView2HostResourceAccessKind.Allow);
                HostLog.Info($"webview2 mapping: https://{WebContentPlan.VirtualHost} -> {_plan.FolderPath}");
            }

            HostLog.Info("webview2 initialized");
            // 先导航：麦克风授权只影响 enumerateDevices 的完整列表，不该挡首屏。
            // 授权完成后 Chromium 会发 devicechange，页面会自己重新枚举设备。
            core.Navigate(_plan.NavigationUrl);
            _ = GrantMicrophonePermissionAsync(core, _plan.NavigationUrl);
        }
        catch (Exception exception)
        {
            HostLog.Error("webview2.initialization failed", exception);
            _window.ShowError(
                "WebView2 初始化失败",
                "无法启动 WebView2 运行时。\n" +
                $"{exception.GetType().Name}: {exception.Message}\n\n" +
                "请安装 Microsoft Edge WebView2 Runtime 后重新启动 Zilux2。");
        }
    }

    /// <summary>
    /// 导航后再授权麦克风：页面平时不调 getUserMedia，只有主动开启「麦克风混音」才会采集；
    /// 但 enumerateDevices 需要权限才能列出完整播放设备。放到导航后，省掉首屏前的一次往返。
    /// </summary>
    private static async Task GrantMicrophonePermissionAsync(CoreWebView2 core, string navigationUrl)
    {
        try
        {
            var origin = new Uri(navigationUrl).GetLeftPart(UriPartial.Authority);
            await core.Profile.SetPermissionStateAsync(
                CoreWebView2PermissionKind.Microphone,
                origin,
                CoreWebView2PermissionState.Allow);
            HostLog.Info($"webview2.microphonePermission granted origin={origin}");
        }
        catch (Exception exception)
        {
            HostLog.Warn($"webview2.microphonePermission failed: {exception.Message}");
        }
    }

    private void RaiseFirstContentReady()
    {
        if (_firstContentReady)
        {
            return;
        }

        _firstContentReady = true;
        HostLog.Info("webview2.firstContent");
        FirstContentReady?.Invoke();
    }

    /// <summary>
    /// WebView2 的合成表面在窗口从最小化恢复 / 托盘隐藏后重新显示时，偶尔不会重画（用户看到
    /// 底框、内容不出来）。把控件尺寸做一次 1px 抖动并重排，强制子 HWND 收到 resize 并重绘；
    /// 220ms 后再抖一次，覆盖 DWM 还原动画结束的那一帧。
    /// </summary>
    public void RefreshSurface()
    {
        if (_disposed || _webView.Visibility != Visibility.Visible)
        {
            return;
        }

        NudgeSurface();
        var timer = new DispatcherTimer(DispatcherPriority.Background)
        {
            Interval = TimeSpan.FromMilliseconds(220),
        };
        timer.Tick += (_, _) =>
        {
            timer.Stop();
            NudgeSurface();
        };
        timer.Start();
    }

    private void NudgeSurface()
    {
        if (_disposed)
        {
            return;
        }

        var width = _webView.ActualWidth;
        var height = _webView.ActualHeight;
        if (width <= 1 || height <= 1)
        {
            return;
        }

        _webView.Width = width + 1;
        _webView.Height = height + 1;
        _webView.Dispatcher.BeginInvoke(DispatcherPriority.Loaded, new Action(() =>
        {
            if (_disposed)
            {
                return;
            }

            _webView.Width = double.NaN;
            _webView.Height = double.NaN;
            _webView.InvalidateVisual();
        }));
        HostLog.Info($"webview2.surface nudge {width:0.#}x{height:0.#}");
    }

    public void PostWindowState(bool maximized)
    {
        if (_disposed || !_pageReady)
        {
            return;
        }

        PostJson("{\"v\":1,\"type\":\"host\",\"event\":\"windowState\",\"maximized\":" + (maximized ? "true" : "false") +
                 ",\"parked\":" + (_trayParked ? "true" : "false") + "}");
    }

    /// <summary>收进托盘（离屏停放）时告诉页面：壁纸视频要暂停解码，回来再续播。</summary>
    public void PostTrayParked(bool parked)
    {
        _trayParked = parked;
        PostWindowState(_window.WindowState == System.Windows.WindowState.Maximized);
    }

    /// <summary>
    /// 托盘菜单 / 全局热键的播放控制：推 <c>{"v":1,"type":"command","action":"..."}</c> 给页面。
    /// 页面未就绪（启动中、导航中）时只记日志——这些是瞬时动作，缓存下来反而会在页面回来时
    /// 突然同时生效，不如丢掉等下一次输入。
    /// </summary>
    public void PostCommand(string action)
    {
        if (action is not ("togglePlay" or "prev" or "next" or "volumeUp" or "volumeDown" or "mute" or "like"
            or "mode" or "mini" or "desktopLyrics" or "crossfade" or "stop" or "openSettings"
            or "navBack" or "navForward" or "appOutput"))
        {
            HostLog.Warn($"command.post ignored action={action}");
            return;
        }

        if (_disposed)
        {
            return;
        }

        if (!_pageReady)
        {
            HostLog.Info($"command.post skipped action={action}: page not ready");
            return;
        }

        HostLog.Info($"command.post action={action}");
        PostJson("{\"v\":1,\"type\":\"command\",\"action\":\"" + action + "\"}");
    }

    /// <summary>
    /// 全局快捷键的生效状态（设置驱动的热键注册结果，JSON 由 MainWindow 构建）。页面未就绪时
    /// 直接丢弃：MainWindow 在收到 ready 后会主动再推一次最新状态，不需要在这里缓存。
    /// </summary>
    internal void PublishShortcuts(string json)
    {
        if (_disposed || !_pageReady)
        {
            return;
        }

        PostJson(json);
    }

    /// <summary>
    /// 离线节拍分析（/api/analysis）的本地曲目路径解析。分析请求跑在 HTTP 线程池里，而
    /// LocalMusicService.ResolveTrackPath 会触发 EnsureDownloadFolder → RescanDownloads →
    /// PostMergedTracks，必须在 UI 线程执行，否则会跨线程碰页面推送与曲库状态。
    /// </summary>
    private string? ResolveLocalTrackPathForAnalysis(string? rel)
    {
        if (string.IsNullOrWhiteSpace(rel))
        {
            return null;
        }

        try
        {
            if (_disposed)
            {
                return null;
            }

            if (_window.Dispatcher.CheckAccess())
            {
                return _localMusic.ResolveTrackPath(rel);
            }

            return _window.Dispatcher.Invoke(() => _localMusic.ResolveTrackPath(rel));
        }
        catch (Exception exception)
        {
            HostLog.Warn($"[analysis] local path resolve failed rel={rel}: {exception.Message}");
            return null;
        }
    }

    public void Dispose()
    {
        if (_disposed)
        {
            return;
        }

        _disposed = true;
        _marketCancellation?.Cancel();
        StopOnlineRetry();
        if (_settings is not null)
        {
            _settings.GeneralChanged -= OnGeneralSettingsChanged;
        }

        // 先断开分析用的本地路径解析，避免本地曲库 Dispose 后分析线程还回调进来。
        if (App.Online is { } online)
        {
            online.LocalPathResolver = null;
            online.LocalFileChanged = null;
            online.AccountSessionExpired -= OnAccountSessionExpired;
        }

        _updates?.Dispose();
        // 先停本地目录监听，避免 WebView2 销毁后还有后台扫描往页面推消息。
        _localMusic.Dispose();
        _nativeAudio.Faulted -= OnNativeAudioRendererFaulted;
        _nativeAudio.Dispose();
        DetachAudio();
        if (_media is not null)
        {
            _media.ControlRequested -= OnMediaControlRequested;
        }

        if (_airplay is not null)
        {
            _airplay.StatusChanged -= OnAirPlayStatusChanged;
            _airplay.RemoteCommandReceived -= OnAirPlayRemoteCommand;
            _airplay.PlaybackStateReceived -= OnAirPlayPlaybackState;
            _airplay.OccupancyChanged -= OnAirPlayOccupancyChanged;
        }
        HostLog.Info("webview2.dispose begin");
        try
        {
            var core = _webView.CoreWebView2;
            if (core is not null)
            {
                core.WebMessageReceived -= OnWebMessageReceived;
                core.ProcessFailed -= OnProcessFailed;
                core.NavigationStarting -= OnNavigationStarting;
                core.NavigationCompleted -= OnNavigationCompleted;
                core.NewWindowRequested -= OnNewWindowRequested;
                core.PermissionRequested -= OnPermissionRequested;
            }
        }
        catch (Exception exception)
        {
            HostLog.Error("webview2.dispose unsubscribe failed", exception);
        }

        try
        {
            _webView.Dispose();
            // HwndHost 终结器在 controller 句柄失效后会抛 COM 异常并带走进程（B25）。
            GC.SuppressFinalize(_webView);
        }
        catch (Exception exception)
        {
            HostLog.Error("webview2.dispose failed", exception);
        }

        HostLog.Info("webview2.disposed");
    }

    private static string ReadyJson(bool maximized) =>
        "{\"v\":1,\"type\":\"host\",\"event\":\"ready\",\"version\":\"" + HostInfo.Version +
        "\",\"maximized\":" + (maximized ? "true" : "false") + "}";

    /// <summary>
    /// 打开 DevTools（/api/host/devtools 的实现）。发布版平时关着 DevTools，只允许用户在设置里
    /// 主动点一次开；回调来自 HTTP 线程，这里切回 UI 线程并临时启用。
    /// </summary>
    private void OpenDevToolsWindow()
    {
        try
        {
            _webView.Dispatcher.Invoke(() =>
            {
                var core = _webView.CoreWebView2;
                if (core is null)
                {
                    return;
                }

                core.Settings.AreDevToolsEnabled = true;
                core.OpenDevToolsWindow();
                HostLog.Info("webview2.devtools opened");
            });
        }
        catch (Exception exception)
        {
            HostLog.Warn($"webview2.devtools open failed: {exception.Message}");
        }
    }

    private void OnWebMessageReceived(object? sender, CoreWebView2WebMessageReceivedEventArgs e)
    {
        try
        {
            if (!IsTrustedSource(e.Source))
            {
                HostLog.Warn($"webview2.message rejected: untrusted source={e.Source}");
                return;
            }

            var json = e.WebMessageAsJson;
            if (string.IsNullOrEmpty(json))
            {
                return;
            }

            if (json.Length > MaxLiveLyricsMessageChars)
            {
                HostLog.Warn($"webview2.message rejected: too large ({json.Length} chars)");
                return;
            }

            using var document = JsonDocument.Parse(json);
            var root = Unwrap(document.RootElement);
            if (root.ValueKind != JsonValueKind.Object)
            {
                HostLog.Warn("webview2.message ignored: not a JSON object");
                return;
            }

            if (!root.TryGetProperty("v", out var versionElement) || !versionElement.TryGetInt32(out var protocolVersion) || protocolVersion != 1)
            {
                HostLog.Warn("webview2.message ignored: unsupported protocol version");
                return;
            }

            var type = ReadString(root, "type");
            var isLiveLyrics = string.Equals(type, "liveLyricsState", StringComparison.Ordinal);
            var maxChars = isLiveLyrics
                ? MaxLiveLyricsMessageChars
                : string.Equals(type, "lyrics", StringComparison.Ordinal)
                    ? MaxLyricsMessageChars
                    : MaxMessageChars;
            if (json.Length > maxChars)
            {
                HostLog.Warn($"webview2.message rejected: too large ({json.Length} chars, type={type ?? "?"})");
                return;
            }
            // 契约 §12：AirPlay 单条消息 ≤8KB（整体 64KB 上限保留给 local 等批量通道）。
            if (string.Equals(type, "airplay", StringComparison.Ordinal) && json.Length > MaxAirPlayMessageChars)
            {
                HostLog.Warn($"webview2.message rejected: airplay too large ({json.Length} chars, limit {MaxAirPlayMessageChars})");
                return;
            }

            switch (type)
            {
                case "ready":
                    _pageReady = true;
                    HostLog.Info("page.ready");
                    PostJson(ReadyJson(_window.IsMaximized));
                    PostOnlineInfo();
                    PostSettingsSnapshot();
                    // 前端据此决定是否显示动态壁纸入口/设置，以及桌面场景何时可用。
                    PostJson(_pluginCatalog.BuildSnapshotJson());
                    // 手机遥控：页面每次 ready 后重新同步「是否持续发布直播歌词帧」标记（手机歌词效果舞台依赖它）。
                    Zilux2.Remote.RemoteService.Instance?.NotifyPageReady();
                    // 显示器清单：页面 ready 就推一次，设置里的多选屏直接有数据（不用每次开面板重读）。
                    PostScreens();
                    // 快捷键生效状态（task-13）：启动时 MainWindow 已注册好热键，这里补推一次。
                    _window.PublishShortcutState();
                    AttachAudio();
                    AttachMedia();
                    PostAirPlayStatus();
                    _updates?.Start();
                    // 壁纸层透明：宿主可能在页面就绪前就启动了壁纸，这里补推一次真实状态。
                    _window.PublishWallpaperState();
                    // 迷你播放器：宿主启动时若已经处于迷你态（例如后续把该状态持久化），
                    // 页面 ready 后补推一次，让前端渲染迷你布局。
                    if (_window.IsMiniMode)
                    {
                        NotifyMiniMode(true);
                    }
                    if (_window.IsFullscreen)
                    {
                        NotifyFullscreen(true);
                    }

                    break;

                case "startupPreview":
                    StartupPreviewReady?.Invoke();
                    break;

                case "previewSplash":
                    _window.PreviewSplash();
                    break;

                case "contentReady":
                    HostLog.Info("page.contentReady");
                    RaiseFirstContentReady();
                    break;

                case "settings":
                    HandleSettingsMessage(root);
                    break;

                // 桌面背景歌词的「铺在哪几块屏」需要屏清单：页面拿不到多屏信息，由宿主枚举。
                case "screens":
                    PostScreens();
                    break;

                case "window":
                    HandleWindowCommand(root);
                    break;

                case "drag":
                    HostLog.Info("page.drag: handing pointer to the OS move loop");
                    _window.BeginDrag();
                    break;

                case "resize":
                    _window.BeginResize(
                        ReadString(root, "edge") ?? string.Empty,
                        ReadFiniteDoubleOrNull(root, "x"),
                        ReadFiniteDoubleOrNull(root, "y"));
                    break;

                case "log":
                    HandlePageLog(root);
                    break;

                // 系统默认播放设备（设置页「系统音频输出」）。与 type:"audio"（AirPlay 采集）
                // 分开，避免和投送那条通道抢消息。
                case "audioOutput":
                    HandleAudioOutputMessage(root);
                    break;

                // 设置「原生音频输出」：页面把最终混音以 Float32 PCM 推给宿主，
                // 由 Zilux2.exe 直接渲染给扬声器（OBS 等可按应用名选中）。
                case "nativeAudio":
                    HandleNativeAudioMessage(root);
                    break;

                case "appVolume":
                    HandleAppVolumeMessage(root);
                    break;

                case "media":
                    HandleMediaMessage(root);
                    // 桌面背景歌词窗口没有自己的播放引擎：把主页面这一份媒体快照原样转发过去。
                    _window.ForwardToBackgroundLyrics(json);
                    break;
                case "liveLyricsState":
                    if (root.TryGetProperty("state", out var liveState) && liveState.ValueKind == JsonValueKind.Object)
                    {
                        _window.ForwardToLiveLyrics(liveState.GetRawText());
                    }
                    break;
                case "liveLyricsInfo":
                    SendLiveLyricsInfo();
                    break;
                case "audio":
                    HandleAudioMessage(root);
                    break;

                case "audioMix":
                    HandleAudioMixMessage(root);
                    break;

                case "airplay":
                    HandleAirPlayMessage(root);
                    break;

                case "fonts":
                    HandleFontsMessage();
                    break;

                case "local":
                    _localMusic.Handle(root);
                    break;

                case "lyrics":
                    // 桌面歌词显示相邻句、当前句和译文；悬浮样式另外要播放位置与上下文窗口。
                    var lyricWords = ReadLyricWords(root, "words", 512);
                    var lyricLines = ReadLyricLines(root);
                    var positionMs = ReadFiniteDouble(root, "positionMs");
                    var playing = root.TryGetProperty("playing", out var playingValue) && playingValue.ValueKind == JsonValueKind.True;
                    var currentIndex = ReadInt(root, "currentIndex", -1);
                    var linesStart = ReadInt(root, "linesStart", -1);
                    _window.UpdateDesktopLyrics(new DesktopLyricsFrame(
                        ReadString(root, "now") ?? string.Empty,
                        ReadString(root, "translation") ?? string.Empty,
                        ReadString(root, "previous") ?? string.Empty,
                        ReadString(root, "next") ?? string.Empty,
                        lyricWords,
                        ReadInt(root, "activeWord", -1),
                        positionMs,
                        playing,
                        currentIndex,
                        lyricLines,
                        linesStart));
                    break;

                case "update":
                    _updates?.Handle(root);
                    break;

                case "wallpaper":
                    HandleWallpaperMessage(root);
                    break;

                case "pluginRuntime":
                    HandlePluginRuntimeMessage(root);
                    break;

                case "pluginPlatform":
                    HandlePluginPlatformMessage(root);
                    break;

                // 功能插件宿主端口（ctx.host.invoke）：airplay / capsule / remote 统一走这一条。
                case "hostPort":
                    HandleHostPortMessage(root);
                    break;

                default:
                    // Contract 3.4: unknown types are ignored, but still visible in the log.
                    HostLog.Info($"webview2.message ignored: unknown type={type ?? "<missing>"}");
                    break;
            }
        }
        catch (Exception exception)
        {
            HostLog.Error("webview2.message handling failed", exception);
        }
    }

    /// <summary>把系统已安装字体族发给页面（歌词字体选择用）。</summary>
    private void HandleFontsMessage()
    {
        var families = new List<string>();
        try
        {
            foreach (var family in System.Windows.Media.Fonts.SystemFontFamilies)
            {
                var name = family.Source;
                if (!string.IsNullOrWhiteSpace(name) && !families.Contains(name))
                {
                    families.Add(name);
                }
            }
        }
        catch (Exception exception)
        {
            HostLog.Warn($"fonts enumerate failed: {exception.Message}");
        }

        families.Sort(StringComparer.CurrentCultureIgnoreCase);
        var message = new HostFontsMessage { Payload = new FontsEventPayload { Families = families } };
        PostJson(JsonSerializer.Serialize(message, OnlineJsonContext.Default.HostFontsMessage));
        HostLog.Info($"[fonts] sent {families.Count} families");
    }

    private void HandleWindowCommand(JsonElement root)
    {
        var action = ReadString(root, "action");
        switch (action)
        {
        case "chromeColor":
            var chromeColor = ReadString(root, "color");
            _window.SetChromeColor(chromeColor);
            var theme = ReadString(root, "theme");
            if (theme is "dark" or "light") _window.SyncThemeFromPage(theme == "dark");
            UpdateBackdropColor(chromeColor);
            break;

            case "minimize":
                HostLog.Info("window.action minimize");
                _window.MinimizeFromPage();
                break;

            case "toggleMaximize":
                HostLog.Info("window.action toggleMaximize");
                _window.ToggleMaximize();
                break;

            case "toggleFullscreen":
                HostLog.Info("window.action toggleFullscreen");
                _window.ToggleFullscreen();
                break;

            case "close":
                HostLog.Info("window.action close");
                _window.CloseFromPage();
                break;

            case "miniCover":
                // 迷你小窗两态：扁条 ↔ 方形封面（页面点封面触发）。
                _window.SetMiniCover(ReadBool(root, "expanded", false));
                break;

            case "miniMode":
                // 迷你播放器模式（契约 §15）：页面只发目标状态，尺寸可选；窗口细节全在
                // MainWindow.SetMiniMode 里，成功后由宿主回推 window/miniMode 事件。
                var miniEnabled = ReadBool(root, "enabled", false);
                var miniWidth = ReadFiniteDouble(root, "width");
                var miniHeight = ReadFiniteDouble(root, "height");
                HostLog.Info($"window.action miniMode enabled={miniEnabled} width={miniWidth} height={miniHeight}");
                _window.SetMiniMode(miniEnabled, miniWidth, miniHeight);
                break;

            default:
                HostLog.Warn($"window.action ignored: {action ?? "<missing>"}");
                break;
        }
    }

    /// <summary>把迷你态同步给页面：{v:1,type:'window',event:'miniMode',enabled:bool}。</summary>
    public void NotifyMiniMode(bool enabled)
    {
        if (!_pageReady)
        {
            // 页面还没 ready：ready 处理里会按当前窗口状态补推一次。
            return;
        }

        PostJson("{\"v\":1,\"type\":\"window\",\"event\":\"miniMode\",\"enabled\":" +
                 (enabled ? "true" : "false") + "}");
    }

    /// <summary>迷你窗方形态同步给页面：{v:1,type:'window',event:'miniCover',expanded:bool}。</summary>
    public void NotifyMiniCover(bool expanded)
    {
        if (!_pageReady)
        {
            return;
        }

        PostJson("{\"v\":1,\"type\":\"window\",\"event\":\"miniCover\",\"expanded\":" +
                 (expanded ? "true" : "false") + "}");
    }

    /// <summary>真·全屏状态同步给页面：{v:1,type:'window',event:'fullscreen',enabled:bool}。</summary>
    public void NotifyFullscreen(bool enabled)
    {
        if (!_pageReady)
        {
            return;
        }

        PostJson("{\"v\":1,\"type\":\"window\",\"event\":\"fullscreen\",\"enabled\":" +
                 (enabled ? "true" : "false") + "}");
    }

    /// <summary>general 段变化：目录监控开关即时生效（开机自启在 App 里处理）。</summary>
    private void OnGeneralSettingsChanged()
    {
        var settings = _settings;
        if (settings is null || _disposed)
        {
            return;
        }

        try
        {
            _localMusic.SetWatchEnabled(settings.WatchLocalFolder);
        }
        catch (Exception exception)
        {
            HostLog.Error("[settings] watchLocalFolder apply failed", exception);
        }

        // 系统媒体控制开关：即时挂上/摘下 SMTC，不用重启应用。
        try
        {
            if (settings.MediaSessionEnabled)
            {
                _media?.Enable(_window.Handle);
            }
            else
            {
                _media?.Disable();
            }
        }
        catch (Exception exception)
        {
            HostLog.Error("[settings] mediaSession apply failed", exception);
        }

        // 桌面歌词窗口：开关/字号/锁定/置顶改动即时应用。
        try
        {
            _window.ApplyDesktopLyricsSettings();
        }
        catch (Exception exception)
        {
            HostLog.Error("[settings] desktopLyrics apply failed", exception);
        }

        // 桌面背景歌词：开关即时创建/销毁壁纸层窗口。
        try
        {
            _window.ApplyBackgroundLyricsSettings();
        }
        catch (Exception exception)
        {
            HostLog.Error("[settings] backgroundLyrics apply failed", exception);
        }

        // 非页面发起的设置改动（旧桌面歌词窗右键关闭、宿主侧写入等）也要补推快照：
        // 页面靠它回读，否则设置页/快捷面板显示与真实值分叉，下一次点击会用旧值覆盖。
        if (_pageReady)
        {
            PostSettingsSnapshot();
        }
    }

    /// <summary>本地标签写入成功：让曲库刷新该文件（回调来自 HTTP 线程，必须切回 UI）。</summary>
    private void NotifyLocalFileChanged(string path)
    {
        if (_disposed || string.IsNullOrWhiteSpace(path))
        {
            return;
        }

        try
        {
            var dispatcher = _window.Dispatcher;
            if (dispatcher.HasShutdownStarted || dispatcher.HasShutdownFinished)
            {
                return;
            }

            if (dispatcher.CheckAccess())
            {
                _localMusic.NotifyTagWritten(path);
                return;
            }

            dispatcher.BeginInvoke(
                DispatcherPriority.Background,
                new Action(() =>
                {
                    if (!_disposed)
                    {
                        _localMusic.NotifyTagWritten(path);
                    }
                }));
        }
        catch (Exception exception)
        {
            HostLog.Warn($"[local] tag refresh dispatch failed: {exception.Message}");
        }
    }

    // 登录状态检测（第四十六轮）：某个平台的 cookie 被平台判定失效、账号被清掉后，
    // 把最新账号列表（该平台带 expired=true / reason）推给页面弹提醒；窗口在托盘时再补系统气泡。
    private void OnAccountSessionExpired(string source)
    {
        if (_disposed)
        {
            return;
        }

        try
        {
            var message = new HostAccountMessage { Payload = BuildExpiredAccountList(source) };
            PostJsonFromAnyThread(JsonSerializer.Serialize(message, AccountJsonContext.Default.HostAccountMessage));
            if (_window.IsHiddenToTray)
            {
                App.Tray?.NotifyAccountExpired(source);
            }
        }
        catch (Exception exception)
        {
            HostLog.Warn($"[account] expired push failed source={source}: {exception.Message}");
        }
    }

    private static AccountListResponse BuildExpiredAccountList(string expiredSource)
    {
        if (App.Online is not { } online)
        {
            return new AccountListResponse();
        }

        var list = online.Accounts.BuildAccountList();
        for (var index = 0; index < list.Sources.Count; index++)
        {
            var item = list.Sources[index];
            if (!string.Equals(item.Source, expiredSource, StringComparison.OrdinalIgnoreCase))
            {
                continue;
            }

            list.Sources[index] = new AccountInfo
            {
                Source = item.Source,
                LoggedIn = item.LoggedIn,
                Expired = true,
                Reason = "登录已失效，请重新登录",
            };
        }

        return list;
    }

    private static void HandlePageLog(JsonElement root)
    {
        var level = ReadString(root, "level") ?? "info";
        var message = ReadString(root, "message") ?? string.Empty;
        // 设置探针/诊断快照会携带完整设置树，2K 上限会截断 JSON 尾部；仍保留单行硬上限。
        if (message.Length > 4096)
        {
            message = message[..4096] + "…";
        }

        var line = $"web:{level} {message}";
        switch (level)
        {
            case "error":
                HostLog.Error(line);
                break;

            case "warn":
                HostLog.Warn(line);
                break;

            default:
                HostLog.Info(line);
                break;
        }
    }

    private void OnNavigationStarting(object? sender, CoreWebView2NavigationStartingEventArgs e)
    {
        // A new document must announce itself with a fresh "ready" before the host pushes
        // state to it. Reset here, not in NavigationCompleted: the page's ready message can
        // legitimately arrive before NavigationCompleted fires, and resetting afterwards
        // would silently mute every later windowState push.
        _pageReady = false;
        StopOnlineRetry();
        DetachAudio();
        HostLog.Info($"navigation starting: {e.Uri}");
        if (!IsAllowedNavigation(e.Uri))
        {
            // Only the packaged page (or the configured dev server) is allowed to drive the host.
            HostLog.Warn($"navigation blocked: {e.Uri}");
            e.Cancel = true;
        }
    }

    private void OnNavigationCompleted(object? sender, CoreWebView2NavigationCompletedEventArgs e)
    {
        var source = (sender as CoreWebView2)?.Source ?? "(unknown)";
        HostLog.Info($"navigation completed: success={e.IsSuccess} status={e.WebErrorStatus} uri={source}");
        if (!e.IsSuccess)
        {
            HostLog.Error($"navigation failed: {source} status={e.WebErrorStatus}");
            return;
        }

        // 页面刚导航完，脚本订阅 host.onMessage 可能还在下一拍：把最近一份状态重放一次，
        // 这样刷新/渲染进程恢复后不会停在「没有在线源 / 设置是默认值」。
        // 只做延迟重放：导航完成后立刻发的那一次，页面脚本几乎肯定还没订阅（等于白发一遍大 JSON，
        // 本地曲库那种载荷一次就是几百条）。700 ms 覆盖正常启动，2 s 兜住慢启动。
        _ = ReplayStatePostsAfterDelayAsync(700);
        _ = ReplayStatePostsAfterDelayAsync(2_000);

        // Navigation does not imply that fonts, settings and the initial view are ready.
        // MainWindow keeps a bounded watchdog for broken pages.
    }

    private void OnProcessFailed(object? sender, CoreWebView2ProcessFailedEventArgs e)
    {
        HostLog.Error($"webview2.process_failed: kind={e.ProcessFailedKind} reason={e.Reason} exit={e.ExitCode}");

        if (e.ProcessFailedKind == CoreWebView2ProcessFailedKind.BrowserProcessExited)
        {
            _window.ShowError("WebView2 已退出", "WebView2 浏览器进程已退出，请重新启动 Zilux2。");
            return;
        }

        if (_recoverAttempted)
        {
            _window.ShowError("页面渲染进程异常", "WebView2 渲染进程反复失败，页面无法恢复。\n请重新启动 Zilux2。");
            return;
        }

        _recoverAttempted = true;
        try
        {
            HostLog.Info("webview2.recovery: reloading page");
            _webView.CoreWebView2?.Reload();
        }
        catch (Exception exception)
        {
            HostLog.Error("webview2.recovery failed", exception);
            _window.ShowError("页面渲染进程异常", "WebView2 初始化失败，页面无法恢复。\n请安装/修复 WebView2 Runtime 后重新启动。");
        }
    }

    private void OnPermissionRequested(object? sender, CoreWebView2PermissionRequestedEventArgs e)
    {
        // 摄像头手势需要相机权限；麦克风只用于「列出全部播放设备」（不开麦），同样放行。
        // 其余权限保持默认（拒绝）。只放行宿主同源页面，别让被嵌入/跳转来的外来页拿到设备权限。
        if (e.PermissionKind is not (CoreWebView2PermissionKind.Camera or CoreWebView2PermissionKind.Microphone))
        {
            return;
        }

        if (!IsTrustedSource(e.Uri))
        {
            e.State = CoreWebView2PermissionState.Deny;
            HostLog.Warn($"[web] {e.PermissionKind} permission denied: untrusted source {e.Uri}");
            return;
        }

        e.State = CoreWebView2PermissionState.Allow;
        HostLog.Info($"[web] {e.PermissionKind} permission allowed");
    }

    private void OnNewWindowRequested(object? sender, CoreWebView2NewWindowRequestedEventArgs e)
    {
        // Milestone 1 has a single immersive window; a popup would escape the design.
        e.Handled = true;
        HostLog.Warn($"webview2.new_window blocked: {e.Uri}");
    }

    private void PostOnlineInfo()
    {
        try
        {
            var online = App.Online;
            if (online?.Endpoint is null)
            {
                if (_onlineRetryAttempts == 0)
                {
                    HostLog.Warn(
                        "[online] endpoint unavailable, page gets no online sources" +
                        (string.IsNullOrEmpty(online?.FailureMessage) ? string.Empty : $": {online.FailureMessage}"));
                }

                StartOnlineRetry();
                return;
            }

            StopOnlineRetry();
            var message = new HostOnlineMessage { Payload = online.BuildEventPayload() };
            var json = JsonSerializer.Serialize(message, OnlineJsonContext.Default.HostOnlineMessage);
            PostJson(json);
            // 背景歌词是第二个 WebView，主页面通道收不到 online；同一份 JSON 转给背景窗，
            // 场景页 initOnline 才会拿到端口/token（B04）。窗口未开时由 MainWindow 缓存待发。
            _window.ForwardOnlineToBackgroundLyrics(json);
            HostLog.Info(
                $"[online] endpoint sent to page port={online.Endpoint.Port} " +
                $"tokenLen={online.Endpoint.Token.Length} sources={string.Join(",", online.Endpoint.Sources)}");
        }
        catch (Exception exception)
        {
            HostLog.Error("[online] endpoint push failed", exception);
        }
    }

    /// <summary>
    /// 启动早期在线源端点可能还没就绪；页面只会收到一次 online 推送，错过就会一直 not-ready，
    /// 所以在页面 ready 后按固定间隔重试，端点就绪即补推，超时后放弃并记一条日志。
    /// </summary>
    private void StartOnlineRetry()
    {
        if (_disposed || _onlineRetryTimer is not null || _onlineRetryAttempts >= OnlineRetryLimit)
        {
            return;
        }

        var timer = new DispatcherTimer(DispatcherPriority.Background, _webView.Dispatcher)
        {
            Interval = TimeSpan.FromMilliseconds(OnlineRetryIntervalMs),
        };
        timer.Tick += OnOnlineRetryTick;
        _onlineRetryTimer = timer;
        timer.Start();
    }

    private void OnOnlineRetryTick(object? sender, EventArgs e)
    {
        _onlineRetryAttempts++;
        if (App.Online?.Endpoint is not null)
        {
            StopOnlineRetry();
            PostOnlineInfo();
            return;
        }

        if (_onlineRetryAttempts >= OnlineRetryLimit)
        {
            StopOnlineRetry();
            HostLog.Warn("[online] endpoint still unavailable after retry window");
        }
    }

    private void StopOnlineRetry()
    {
        if (_onlineRetryTimer is null)
        {
            _onlineRetryAttempts = 0;
            return;
        }

        _onlineRetryTimer.Stop();
        _onlineRetryTimer.Tick -= OnOnlineRetryTick;
        _onlineRetryTimer = null;
        _onlineRetryAttempts = 0;
    }

    private void HandleSettingsMessage(JsonElement root)
    {
        if (_settingsBridge is null)
        {
            HostLog.Warn("[settings] message ignored: settings service unavailable");
            return;
        }

        // The bridge returns the full snapshot ACK for request/patch/reset and null when ignored.
        var snapshot = _settingsBridge.Handle(root);
        if (snapshot is not null)
        {
            PostJson(snapshot);
        }

        // appearance.miniSize / miniAlwaysOnTop 没有独立事件：每次设置消息后让迷你态原地重排（P3-12）。
        _window.ApplyMiniSettingsIfActive();
    }

    /// <summary>
    /// 页面 → 宿主：应用内音量变化。只用来弹音量胶囊，不回写任何设置。
    /// </summary>
    private void HandleAppVolumeMessage(JsonElement root)
    {
        var source = root.TryGetProperty("payload", out var payload) && payload.ValueKind == JsonValueKind.Object
            ? payload
            : root;
        var percent = ReadInt(source, "percent", -1);
        if (percent < 0)
        {
            return;
        }

        var muted = source.TryGetProperty("muted", out var mutedElement) && mutedElement.ValueKind == JsonValueKind.True;
        HostLog.Info($"[osd] appVolume percent={percent} muted={muted}");
        _window.ShowAppVolume(percent, muted);
    }

    private void HandleMediaMessage(JsonElement root)
    {
        if (_media is null)
        {
            return;
        }

        if (!root.TryGetProperty("payload", out var payload) || payload.ValueKind != JsonValueKind.Object)
        {
            HostLog.Warn("[smtc] media message ignored: missing payload object");
            return;
        }

        // Unknown fields are ignored; invalid numbers fall back to 0 (contract §11).
        var state = new MediaState(
            ReadString(payload, "title") ?? string.Empty,
            ReadString(payload, "artist") ?? string.Empty,
            ReadString(payload, "album") ?? string.Empty,
            ReadString(payload, "coverUrl"),
            ReadFiniteDouble(payload, "durationMs"),
            ReadFiniteDouble(payload, "positionMs"),
            payload.TryGetProperty("playing", out var playing) && playing.ValueKind == JsonValueKind.True,
            payload.TryGetProperty("transitioning", out var transitioning) && transitioning.ValueKind == JsonValueKind.True,
            Math.Clamp(ReadFiniteDouble(payload, "transitionProgress"), 0, 1),
            Math.Max(0, ReadFiniteDouble(payload, "transitionRemainingMs")));

        _media.Update(state);
        // 页面播放状态变化 → 托盘菜单文案同步（B23）；消息入口已在 UI 线程。
        _window.NotifyPlaybackState(state.Playing);
        // 后台切歌时用系统音频那条胶囊报一下曲目（前台有完整播放条，内部会自己让路）。
        _window.NotifyMediaTrack(state);
        // AirPlay Now Playing：曲目 DMAP、每秒一次播放进度、封面（按 URL 去重）。
        UpdateAirPlayNowPlaying(state);
    }

    /// <summary>
    /// Feeds the current page track into the AirPlay receivers (DMAP metadata + progress). The
    /// service throttles progress itself, so this is safe to call at the page's 5 Hz cadence.
    /// </summary>
    private void UpdateAirPlayNowPlaying(MediaState state)
    {
        var airplay = _airplay;
        if (airplay is null || !AirPlayFeatureAvailable)
        {
            return;
        }

        try
        {
            airplay.UpdateNowPlaying(new AirPlayTrackMetadata
            {
                Title = state.Title,
                Artist = state.Artist,
                Album = state.Album,
                Duration = TimeSpan.FromMilliseconds(Math.Max(0, state.DurationMs)),
                Position = TimeSpan.FromMilliseconds(Math.Max(0, state.PositionMs)),
                Playing = state.Playing,
            });
            QueueAirPlayArtwork(state.CoverUrl);
        }
        catch (Exception exception)
        {
            HostLog.Warn($"[airplay] now playing update failed: {exception.GetType().Name}: {exception.Message}");
        }
    }

    /// <summary>Fetches the page cover once per URL and hands a 300 px JPEG to the AirPlay service.</summary>
    private void QueueAirPlayArtwork(string? coverUrl)
    {
        if (_airplay is null)
        {
            return;
        }

        if (string.IsNullOrWhiteSpace(coverUrl))
        {
            _airplayArtworkKey = null;
            return;
        }

        if (string.Equals(coverUrl, _airplayArtworkKey, StringComparison.Ordinal))
        {
            return;
        }

        _airplayArtworkKey = coverUrl;
        var generation = Interlocked.Increment(ref _airplayArtworkGeneration);
        _ = Task.Run(async () =>
        {
            try
            {
                using var response = await AirPlayArtworkClient.GetAsync(coverUrl).ConfigureAwait(false);
                if (!response.IsSuccessStatusCode)
                {
                    HostLog.Warn($"[airplay] artwork fetch HTTP {(int)response.StatusCode}");
                    return;
                }

                var bytes = await response.Content.ReadAsByteArrayAsync().ConfigureAwait(false);
                if (bytes.Length == 0 || generation != Volatile.Read(ref _airplayArtworkGeneration))
                {
                    return;
                }

                // BitmapImage is a Freezable but decoding on the UI thread keeps WPF's imaging
                // pipeline on its owning dispatcher; the payload is small (≤300 px).
                _ = _window.Dispatcher.BeginInvoke(new Action(() => PushAirPlayArtwork(coverUrl, bytes, generation)));
            }
            catch (Exception exception)
            {
                HostLog.Warn($"[airplay] artwork fetch failed: {exception.GetType().Name}: {exception.Message}");
            }
        });
    }

    private void PushAirPlayArtwork(string key, byte[] bytes, int generation)
    {
        var airplay = _airplay;
        if (airplay is null || generation != Volatile.Read(ref _airplayArtworkGeneration))
        {
            return;
        }

        try
        {
            var jpeg = DownscaleArtwork(bytes);
            if (jpeg is { Length: > 0 })
            {
                airplay.PushArtwork(key, jpeg);
            }
        }
        catch (Exception exception)
        {
            HostLog.Warn($"[airplay] artwork decode failed: {exception.GetType().Name}: {exception.Message}");
        }
    }

    private static byte[]? DownscaleArtwork(byte[] bytes)
    {
        using var input = new MemoryStream(bytes, writable: false);
        var decoder = BitmapDecoder.Create(input, BitmapCreateOptions.None, BitmapCacheOption.OnLoad);
        if (decoder.Frames.Count == 0)
        {
            return null;
        }

        BitmapSource frame = decoder.Frames[0];
        if (frame.PixelWidth > 300)
        {
            var scale = 300.0 / frame.PixelWidth;
            frame = new TransformedBitmap(frame, new ScaleTransform(scale, scale));
        }

        var encoder = new JpegBitmapEncoder { QualityLevel = 80 };
        encoder.Frames.Add(BitmapFrame.Create(frame));
        using var output = new MemoryStream();
        encoder.Save(output);
        return output.ToArray();
    }

    private void PostSettingsSnapshot()
    {
        if (_settingsBridge is null)
        {
            HostLog.Warn("[settings] snapshot push skipped: settings service unavailable");
            return;
        }

        try
        {
            // Contract section 3.2: idempotent second push after ready so a page that missed the
            // early request still starts with the persisted state.
            PostJson(_settingsBridge.CreateSnapshotJson());
        }
        catch (Exception exception)
        {
            HostLog.Error("[settings] snapshot push failed", exception);
        }
    }

    private void AttachAudio()
    {
        if (_audio is null)
        {
            return;
        }

        _audio.SetSink(OnAudioFrame);
        _audio.Start();
    }

    private void DetachAudio()
    {
        _audio?.SetSink(null);
    }

    private void AttachMedia()
    {
        // SMTC is created lazily: the window handle exists once the page is running, and a WinRT
        // failure only costs the Now Playing integration, never the app.
        if (_settings?.MediaSessionEnabled == false)
        {
            _media?.Disable();
            return;
        }

        _media?.Enable(_window.Handle);
    }

    // May arrive from a shell thread: marshal to the dispatcher before touching WebView2.
    private void OnMediaControlRequested(MediaControlCommand command)
    {
        if (_disposed)
        {
            return;
        }

        var json = MediaControlMessage.Build(command);
        _window.Dispatcher.BeginInvoke(DispatcherPriority.Input, new Action(() =>
        {
            if (_disposed)
            {
                return;
            }

            if (!_pageReady)
            {
                HostLog.Warn($"[smtc] mediaControl dropped: page is not ready action={command.Action}");
                return;
            }

            PostJson(json);
        }));
    }

    // Runs on the capture thread: serialize immediately (the analyzer reuses its arrays), then
    // hand the string to the UI thread. Frames are dropped, not queued, while the UI is busy.
    private void OnAudioFrame(AudioFrameSnapshot frame)
    {
        if (_disposed || !_pageReady || _audio is null)
        {
            return;
        }

        if (Interlocked.Exchange(ref _audioPostPending, 1) != 0)
        {
            return;
        }

        var json = AudioMessage.Build(frame);
        _window.Dispatcher.BeginInvoke(DispatcherPriority.Background, new Action(() =>
        {
            Interlocked.Exchange(ref _audioPostPending, 0);
            if (!_disposed)
            {
                PostJson(json);
            }
        }));
    }

    // ---- Audio tap (contract §12 extension) -------------------------------------------

    /// <summary>
    /// PCM blocks pushed by the player's audio tap. The page taps its own audio graph so AirPlay
    /// streams only this app's sound; the page mutes its local gain while the tap is active.
    /// </summary>
    private void HandleAudioMessage(JsonElement root)
    {
        var airplay = _airplay;
        if (airplay is null)
        {
            return;
        }

        switch (ReadString(root, "action"))
        {
            case "config":
                {
                    var rate = ReadInt(root, "rate", 48000);
                    var channels = ReadInt(root, "channels", 2);
                    // 每次页面重建取流都会来这里一次：计数就是「同时有几个取流节点」的线索。
                    HostLog.Info($"[airplay] audio tap config rate={rate} ch={channels}");
                    _airplayTapId = -1;
                    airplay.ConfigureAudioTap(rate, channels);
                    break;
                }

            case "reset":
                HostLog.Info("[airplay] audio tap reset");
                _airplayTapId = -1;
                airplay.ResetAudioTap();
                break;

            case "push":
                HandleAudioPush(airplay, root);
                break;

            case "captureError":
                // The page could not start its audio tap: the receiver is connected but would
                // only ever get silence. End the session and surface the documented code.
                airplay.ReportCaptureFailure(ReadString(root, "error"));
                break;
        }
    }

    /// <summary>
    /// 系统默认播放设备：设置页「系统音频输出」需要设备列表与当前默认项。设备枚举/切换都在
    /// 宿主侧（WASAPI + IPolicyConfig），页面只负责展示与勾选轮换集合。
    /// </summary>
    /// <summary>页面 → 宿主：麦克风混音的虚拟音频线端点音量（WASAPI endpoint volume）。</summary>
    private void HandleAudioMixMessage(JsonElement root)
    {
        var action = ReadString(root, "action");
        if (string.Equals(action, "openCableDownload", StringComparison.OrdinalIgnoreCase))
        {
            try
            {
                Process.Start(new ProcessStartInfo("https://vb-audio.com/Cable/") { UseShellExecute = true })?.Dispose();
            }
            catch (Exception exception)
            {
                HostLog.Warn($"[audioMix] open cable download failed: {exception.GetType().Name}: {exception.Message}");
            }

            return;
        }

        if (!string.Equals(action, "setEndpointVolume", StringComparison.OrdinalIgnoreCase))
        {
            return;
        }

        var deviceId = ReadString(root, "deviceId") ?? string.Empty;
        var deviceName = ReadString(root, "deviceName") ?? string.Empty;
        var volume = 1f;
        if (root.TryGetProperty("volume", out var volumeElement) && volumeElement.TryGetDouble(out var parsed))
        {
            volume = (float)Math.Clamp(parsed, 0, 1);
        }

        var ok = (deviceName.Length > 0 && SystemAudioOutputService.SetEndpointVolumeByName(deviceName, volume)) ||
                 SystemAudioOutputService.SetEndpointVolume(deviceId, volume);
        if (!ok)
        {
            HostLog.Warn($"[audioMix] setEndpointVolume failed device={deviceId} name={deviceName} volume={volume:F2}");
        }
    }

    private float[]? _nativeAudioBuffer;

    private void HandleNativeAudioMessage(JsonElement root)
    {
        switch (ReadString(root, "action"))
        {
            case "config":
            {
                var rate = ReadInt(root, "rate", 48000);
                var device = ReadString(root, "device") ?? string.Empty;
                var tap = ReadInt(root, "tap", -1);
                try
                {
                    _nativeAudio.Configure(rate, device);
                    HostLog.Info($"[nativeAudio] configured rate={rate} device=\"{device}\"");
                    PostNativeAudioResult(true, string.Empty, tap);
                }
                catch (Exception exception)
                {
                    HostLog.Warn($"[nativeAudio] configure failed: {exception.GetType().Name}: {exception.Message}");
                    PostNativeAudioResult(false, exception.Message, tap);
                }
                break;
            }

            case "push":
            {
                var encoded = ReadString(root, "data");
                if (string.IsNullOrEmpty(encoded)) break;
                byte[] bytes;
                try
                {
                    bytes = Convert.FromBase64String(encoded);
                }
                catch (FormatException)
                {
                    break;
                }

                var frames = bytes.Length / 8;
                if (frames <= 0) break;
                var samples = frames * 2;
                if (_nativeAudioBuffer is null || _nativeAudioBuffer.Length < samples)
                {
                    _nativeAudioBuffer = new float[samples];
                }
                Buffer.BlockCopy(bytes, 0, _nativeAudioBuffer, 0, frames * 8);
                _nativeAudio.Push(ReadInt(root, "tap", -1), _nativeAudioBuffer, frames);
                break;
            }

            case "reset":
                _nativeAudio.Reset();
                HostLog.Info("[nativeAudio] reset");
                break;

            case "latency":
            {
                // 页面每 ~200 ms 问一次：原生缓冲里还压着多少毫秒没出声，用来把歌词/展示时钟
                // 扣到「真正听到」的位置（否则原生输出下歌词会稳定早于演唱一个缓冲深度）。
                var tap = ReadInt(root, "tap", -1);
                var delayMs = _nativeAudio.BufferedMilliseconds;
                var payload =
                    "{\"v\":1,\"type\":\"host\",\"event\":\"nativeAudio\",\"payload\":{\"action\":\"latency\",\"ok\":true,\"tap\":" +
                    tap + ",\"delayMs\":" + JsonSerializer.Serialize(delayMs) + "}}";
                PostJson(payload);
                break;
            }

            case "flush":
                // 跳转 / 切歌 / 恢复播放：丢掉旧位置的音频，从新位置重新预充。
                _nativeAudio.Flush();
                break;
        }
    }

    private void PostNativeAudioResult(bool ok, string error, int tap)
    {
        var payload =
            "{\"v\":1,\"type\":\"host\",\"event\":\"nativeAudio\",\"payload\":{\"ok\":" +
            (ok ? "true" : "false") + ",\"tap\":" + tap + ",\"error\":" +
            JsonSerializer.Serialize(error ?? string.Empty) + "}}";
        PostJson(payload);
    }

    private void OnNativeAudioRendererFaulted(string reason)
    {
        if (_disposed) return;
        HostLog.Warn($"[nativeAudio] renderer fault: {reason}");
        PostNativeAudioResult(false, reason, -1);
    }

    /// <summary>Windows 默认播放设备变了：通知页面让原生输出跟随重建（页面自行判断是否点选固定设备）。</summary>
    internal void NotifyNativeAudioDeviceChanged()
    {
        if (_disposed) return;
        HostLog.Info("[nativeAudio] default output changed; asking page to follow");
        PostJson("{\"v\":1,\"type\":\"host\",\"event\":\"nativeAudio\",\"payload\":{\"action\":\"deviceChanged\"}}");
    }

    private void HandleAudioOutputMessage(JsonElement root)
    {
        switch (ReadString(root, "action"))
        {
            case "list":
                PostAudioOutputState();
                break;

            case "setDefault":
                var id = ReadString(root, "id") ?? string.Empty;
                var before = SystemAudioOutputService.CurrentDefault();
                var changed = false;
                if (id.Length == 0 || !SystemAudioOutputService.SetDefault(id))
                {
                    HostLog.Warn($"[audioOutput] setDefault failed id={id}");
                }
                else if (before is null || !string.Equals(before.Id, id, StringComparison.Ordinal))
                {
                    var next = SystemAudioOutputService.List()
                        .FirstOrDefault(device => string.Equals(device.Id, id, StringComparison.Ordinal))
                        ?? new SystemAudioOutputDevice(id, id, true);
                    SystemAudioOutputChanged?.Invoke(before, next);
                    changed = true;
                }

                PostAudioOutputState();
                if (changed) NotifyNativeAudioDeviceChanged();
                break;

            case "cycle":
                // 快捷键与页面共用同一条轮换逻辑（含设置里的参与设备）。
                _window.CycleSystemOutput();
                break;

            default:
                HostLog.Info($"[audioOutput] ignored action={ReadString(root, "action")}");
                break;
        }
    }

    /// <summary>把当前系统默认设备与全部活动播放设备推给页面（设置页打开时刷新用）。</summary>
    internal void PostAudioOutputState()
    {
        if (_disposed)
        {
            return;
        }

        try
        {
            var devices = SystemAudioOutputService.List();
            var payload = new
            {
                defaultId = devices.FirstOrDefault(device => device.IsDefault)?.Id ?? string.Empty,
                devices = devices.Select(device => new
                {
                    id = device.Id,
                    name = device.Name,
                    @default = device.IsDefault,
                }).ToArray(),
            };
            var json = JsonSerializer.Serialize(new
            {
                v = 1,
                type = "host",
                @event = "audioOutput",
                payload,
            });
            PostJson(json);
        }
        catch (Exception exception)
        {
            HostLog.Warn($"[audioOutput] state push failed: {exception.Message}");
        }
    }

    /// <summary>页面发起壁纸素材导入：交给主窗口弹系统文件选择框。</summary>
    private void HandleWallpaperMessage(JsonElement root)
    {
        var action = ReadString(root, "action");
        switch (action)
        {
            case "pick":
                _window.PickWallpaperFiles();
                break;

            default:
                HostLog.Info($"[wallpaper] ignored action={action}");
                break;
        }
    }

    /// <summary>
    /// 壁纸层推送：可见性 + 当前素材 + 滤镜/转场参数。页面拿到后自己在最底层铺
    /// &lt;video&gt; / &lt;img&gt;（见 web/src/ui/wallpaperLayer.ts），不再依赖 WPF 位图。
    /// </summary>
    internal void PostWallpaperState(Zilux2.Wallpaper.WallpaperLayerPayload? payload)
    {
        if (_disposed)
        {
            return;
        }

        try
        {
            var json = Zilux2.Wallpaper.WallpaperStateJson.Build(payload);
            PostJson(json);
        }
        catch (Exception exception)
        {
            HostLog.Warn($"[wallpaper] state push failed: {exception.Message}");
        }
    }

    /// <summary>导入完成通知（页面据此刷新库列表）。</summary>
    internal void PostWallpaperImported(int added)
    {
        if (_disposed)
        {
            return;
        }

        try
        {
            var json = JsonSerializer.Serialize(new
            {
                v = 1,
                type = "host",
                @event = "wallpaperImported",
                added,
            });
            PostJson(json);
        }
        catch (Exception exception)
        {
            HostLog.Warn($"[wallpaper] import push failed: {exception.Message}");
        }
    }

    private void HandleAudioPush(AirPlayService airplay, JsonElement root)
    {
        var encoded = ReadString(root, "data");
        if (string.IsNullOrEmpty(encoded))
        {
            return;
        }

        // 页面可能因为构建/拆除时序留下旧取流节点（每次投送多一个），它们会同时往宿主送同一段
        // 音乐。只接受「当前节点」的块：块里带自增 tap 序号，只认比当前更大的序号；旧节点
        // 的块直接丢弃，否则宿主会把音乐叠加 N 次，听感就是歌声混着沙爆声。
        var tapId = ReadInt(root, "tap", -1);
        var now = Environment.TickCount64;
        if (tapId >= 0)
        {
            if (_airplayTapId < 0 || tapId > _airplayTapId)
            {
                if (_airplayTapId >= 0)
                {
                    HostLog.Warn($"[airplay] audio tap switch {_airplayTapId} -> {tapId} (stale source muted)");
                }
                else
                {
                    HostLog.Info($"[airplay] audio tap source id={tapId}");
                }

                _airplayTapId = tapId;
            }
            else if (tapId < _airplayTapId)
            {
                return;
            }

            _airplayTapIdStamp = now;
        }
        else if (_airplayTapId >= 0 && now - _airplayTapIdStamp > 1500)
        {
            // 页面版本不带 tap 字段：旧源静音 1.5 秒后允许接收无标记的块。
            _airplayTapId = -1;
        }

        byte[] bytes;
        try
        {
            bytes = Convert.FromBase64String(encoded);
        }
        catch (FormatException)
        {
            return;
        }

        var sampleCount = bytes.Length / 2;
        if (sampleCount == 0)
        {
            return;
        }

        var samples = new short[sampleCount];
        for (var i = 0; i < sampleCount; i++)
        {
            samples[i] = (short)(bytes[i * 2] | (bytes[i * 2 + 1] << 8));
        }

        airplay.PushAudio(ReadInt(root, "rate", 48000), ReadInt(root, "channels", 2), samples);
    }

    // ---- AirPlay / RAOP (contract §12) -------------------------------------------------

    private void HandleAirPlayMessage(JsonElement root)
    {
        if (_airplay is null)
        {
            HostLog.Warn("[airplay] message ignored: service unavailable");
            return;
        }

        if (!AirPlayFeatureAvailable)
        {
            HostLog.Info("[airplay] message ignored: feature plugin missing or disabled");
            return;
        }

        var action = ReadString(root, "action");
        switch (action)
        {
            case "scan":
                _airplay.StartScan();
                break;

            case "stopScan":
                _airplay.StopScan();
                break;

            case "connect":
            {
                var deviceId = ReadString(root, "deviceId");
                if (string.IsNullOrWhiteSpace(deviceId))
                {
                    HostLog.Warn("[airplay] connect ignored: missing deviceId");
                    return;
                }

                HostLog.Info($"[airplay] action connect device={deviceId}");
                _airplay.Connect(deviceId, ReadString(root, "password"));
                break;
            }

            case "disconnect":
            {
                var deviceId = ReadString(root, "deviceId");
                if (string.IsNullOrWhiteSpace(deviceId))
                {
                    HostLog.Info("[airplay] action disconnect device=(all)");
                    _airplay.Disconnect();
                }
                else
                {
                    HostLog.Info($"[airplay] action disconnect device={deviceId}");
                    _airplay.DisconnectDevice(deviceId);
                }

                break;
            }

            case "pin":
            {
                var pinDeviceId = ReadString(root, "deviceId");
                var pin = ReadString(root, "value");
                HostLog.Info($"[airplay] action pin device={pinDeviceId ?? "(any)"}");
                _airplay.ProvidePin(pinDeviceId, pin ?? string.Empty);
                break;
            }

            case "volume":
            {
                var volumeDeviceId = ReadString(root, "deviceId");
                if (!root.TryGetProperty("percent", out var percentElement) || percentElement.ValueKind == JsonValueKind.Null)
                {
                    HostLog.Warn("[airplay] volume ignored: missing percent (keep current)");
                    return;
                }

                if (!percentElement.TryGetInt32(out var percent))
                {
                    percent = _airplay.Status.VolumePercent;
                    HostLog.Warn($"[airplay] volume invalid: fallback to {percent}");
                }
                if (string.IsNullOrWhiteSpace(volumeDeviceId))
                {
                    _airplay.SetVolume(percent);
                }
                else
                {
                    _airplay.SetVolume(volumeDeviceId, percent);
                }

                break;
            }

            case "cancelConnect":
            {
                var cancelDeviceId = ReadString(root, "deviceId");
                if (string.IsNullOrWhiteSpace(cancelDeviceId))
                {
                    HostLog.Warn("[airplay] cancelConnect ignored: missing deviceId");
                    return;
                }

                HostLog.Info($"[airplay] action cancelConnect device={cancelDeviceId}");
                _ = CancelConnectAirPlayAsync(cancelDeviceId);
                break;
            }

            case "flush":
                // pause/seek/trackchange：丢弃接收端已排队的音频（P1-25）；不阻塞 UI。
                _ = FlushAirPlayAsync();
                break;

            case "latency":
            {
                // Receiver buffer latency for the next AirPlay 2 connection. A deviceId targets one
                // receiver (P1); the page stores values in localStorage and replays them after restart.
                var latencyDeviceId = ReadString(root, "deviceId");
                var milliseconds = ReadInt(root, "value", AirPlayService.DefaultLatencyMilliseconds);
                HostLog.Info($"[airplay] action latency value={milliseconds} device={latencyDeviceId ?? "(all)"}");
                _airplay.SetLatency(milliseconds, latencyDeviceId);
                PostAirPlayStatus();
                break;
            }

            case "bufferTarget":
            {
                // Local jitter buffer target (how much audio the streamer keeps ahead of the wire).
                // Applies to the running pump immediately, unlike the receiver latency above.
                var bufferTarget = ReadInt(root, "value", 120);
                HostLog.Info($"[airplay] action bufferTarget value={bufferTarget}");
                _airplay.SetBufferTarget(bufferTarget);
                PostAirPlayStatus();
                break;
            }

            case "autoBuffer":
            {
                var autoBuffer = ReadBool(root, "enabled", true);
                HostLog.Info($"[airplay] action autoBuffer enabled={autoBuffer}");
                _airplay.SetAutoBuffer(autoBuffer);
                PostAirPlayStatus();
                break;
            }

            case "captureSource":
            {
                // 音源：app = 本软件音频（默认），system = 整台电脑的声音，process = 指定进程。
                // 音源在 streamer.Start 时绑定，改的是「下一次起流」；正在投送时宿主会重连受影响的接收端。
                var mode = ReadString(root, "mode") switch
                {
                    "system" => AirPlayService.AirPlayCaptureMode.System,
                    "mirror" => AirPlayService.AirPlayCaptureMode.Mirror,
                    "process" => AirPlayService.AirPlayCaptureMode.Process,
                    _ => AirPlayService.AirPlayCaptureMode.App,
                };
                var captureProcessId = ReadInt(root, "processId", 0);
                HostLog.Info($"[airplay] action captureSource mode={mode} pid={captureProcessId}");
                _airplay.SetCaptureSource(mode, captureProcessId);
                PostAirPlayStatus();
                break;
            }

            case "mirrorTrim":
            {
                var trim = ReadInt(root, "milliseconds", 0);
                HostLog.Info($"[airplay] action mirrorTrim {trim}ms");
                _airplay.SetMirrorTrim(trim);
                PostAirPlayStatus();
                break;
            }

            case "listAudioApps":
                HostLog.Info("[airplay] action listAudioApps");
                PostAudioApps();
                break;

            case "stats":
                PostAirPlayStats();
                break;

            default:
                HostLog.Warn($"[airplay] action ignored: {action ?? "<missing>"}");
                break;
        }
    }

    /// <summary>AirPlay FLUSH：Fire-and-forget，异常只记 Warn，不能阻塞 UI 线程。</summary>
    private async Task FlushAirPlayAsync()
    {
        var airplay = _airplay;
        if (airplay is null)
        {
            return;
        }

        try
        {
            await airplay.FlushAsync().ConfigureAwait(false);
            HostLog.Info("[airplay] action flush");
        }
        catch (Exception exception)
        {
            HostLog.Warn($"[airplay] flush failed: {exception.Message}");
        }
    }

    /// <summary>AirPlay 取消配对：Fire-and-forget，异常只记 Warn，不能阻塞 UI 线程。</summary>
    private async Task CancelConnectAirPlayAsync(string deviceId)
    {
        var airplay = _airplay;
        if (airplay is null)
        {
            return;
        }

        try
        {
            await airplay.CancelConnectAsync(deviceId).ConfigureAwait(false);
            HostLog.Info($"[airplay] cancelConnect done device={deviceId}");
        }
        catch (Exception exception)
        {
            HostLog.Warn($"[airplay] cancelConnect failed: {exception.Message}");
        }
    }

    // 接收端发来的遥控命令可能来自 UDP 线程：切回 UI 线程再推给页面。
    private void OnAirPlayRemoteCommand(AirPlayRemoteCommand command)
    {
        if (_disposed)
        {
            return;
        }

        _window.Dispatcher.BeginInvoke(DispatcherPriority.Background, new Action(() =>
        {
            if (_disposed || !_pageReady)
            {
                return;
            }

            PostAirPlayCommand(command);
        }));
    }

    // 接收端被抢占 / 空出来：通知页面暂停或续播（会自动重连续上）。
    private void OnAirPlayOccupancyChanged(bool occupied)
    {
        if (_disposed)
        {
            return;
        }

        _window.Dispatcher.BeginInvoke(DispatcherPriority.Background, new Action(() =>
        {
            if (_disposed || !_pageReady)
            {
                return;
            }

            PostAirPlayOccupancy(occupied);
        }));
    }

    private void PostAirPlayOccupancy(bool occupied)
    {
        try
        {
            var payload = new JsonObject
            {
                ["occupied"] = occupied,
            };

            _webView.CoreWebView2.PostWebMessageAsJson(new JsonObject
            {
                ["type"] = "host",
                ["event"] = "airplayOccupancy",
                ["payload"] = payload,
            }.ToJsonString());
        }
        catch (Exception exception)
        {
            HostLog.Warn($"[airplay] post occupancy failed: {exception.Message}");
        }
    }

    // May arrive from a worker thread (connect task / discovery thread): marshal before touching WebView2.
    private void OnAirPlayStatusChanged(AirPlayStatus status)
    {
        if (_disposed)
        {
            return;
        }

        _window.Dispatcher.BeginInvoke(DispatcherPriority.Background, new Action(() =>
        {
            if (_disposed || !_pageReady)
            {
                return;
            }

            PostAirPlayStatus();
        }));
    }

    /// <summary>可单独投送的 App 列表（页面音源下拉框）。</summary>
    private void PostAudioApps()
    {
        var airplay = _airplay;
        if (airplay is null || _disposed || !_pageReady)
        {
            return;
        }

        try
        {
            var apps = new JsonArray();
            foreach (var app in airplay.ListCaptureApps().Take(48))
            {
                apps.Add(new JsonObject
                {
                    ["processId"] = app.ProcessId,
                    ["name"] = app.Name,
                    ["path"] = app.ExecutablePath,
                    ["isSelf"] = app.IsSelf,
                    ["icon"] = TryGetAppIconDataUrl(app.ExecutablePath),
                });
            }

            PostJson(new JsonObject
            {
                ["v"] = 1,
                ["type"] = "host",
                ["event"] = "audioApps",
                ["payload"] = new JsonObject { ["apps"] = apps },
            }.ToJsonString());
        }
        catch (Exception exception)
        {
            HostLog.Warn($"[airplay] audio app list failed: {exception.GetType().Name}: {exception.Message}");
        }
    }

    /// <summary>屏幕清单（桌面背景歌词多选屏用）：键是 Screen.DeviceName，空选择表示主屏。</summary>
    internal void PostScreens()
    {
        if (_disposed || !_pageReady)
        {
            return;
        }

        try
        {
            var screens = System.Windows.Forms.Screen.AllScreens;
            var selected = _settings?.BackgroundLyricsScreens ?? Array.Empty<string>();
            var items = new JsonArray();
            for (var index = 0; index < screens.Length; index += 1)
            {
                var screen = screens[index];
                var bounds = screen.Bounds;
                var key = screen.DeviceName;
                var picked = selected.Length == 0
                    ? screen.Primary
                    : selected.Any(candidate => string.Equals(
                        Zilux2.Wallpaper.MonitorCatalog.Short(candidate),
                        Zilux2.Wallpaper.MonitorCatalog.Short(key),
                        StringComparison.OrdinalIgnoreCase));
                items.Add(new JsonObject
                {
                    ["key"] = key,
                    ["index"] = index + 1,
                    ["width"] = bounds.Width,
                    ["height"] = bounds.Height,
                    ["primary"] = screen.Primary,
                    ["selected"] = picked,
                });
            }

            PostJson(new JsonObject
            {
                ["v"] = 1,
                ["type"] = "host",
                ["event"] = "screens",
                ["payload"] = new JsonObject { ["screens"] = items },
            }.ToJsonString());
            HostLog.Info($"[bgLyrics] screens listed count={screens.Length} selected={selected.Length}");
        }
        catch (Exception exception)
        {
            HostLog.Warn($"[bgLyrics] screen list failed: {exception.GetType().Name}: {exception.Message}");
        }
    }

    /// <summary>可投送 App 的进程图标（32px PNG data URL）。按可执行文件路径缓存，取不到返回 null。</summary>
    private string? TryGetAppIconDataUrl(string? executablePath)
    {
        if (string.IsNullOrWhiteSpace(executablePath))
        {
            return null;
        }

        lock (AppIconCache)
        {
            if (AppIconCache.TryGetValue(executablePath, out var cached))
            {
                return cached;
            }
        }

        string? dataUrl = null;
        try
        {
            if (File.Exists(executablePath))
            {
                using var icon = System.Drawing.Icon.ExtractAssociatedIcon(executablePath);
                if (icon is not null)
                {
                    using var bitmap = new System.Drawing.Bitmap(32, 32);
                    using (var graphics = System.Drawing.Graphics.FromImage(bitmap))
                    {
                        graphics.InterpolationMode = System.Drawing.Drawing2D.InterpolationMode.HighQualityBicubic;
                        graphics.DrawIcon(icon, new System.Drawing.Rectangle(0, 0, 32, 32));
                    }

                    using var stream = new MemoryStream();
                    bitmap.Save(stream, System.Drawing.Imaging.ImageFormat.Png);
                    dataUrl = "data:image/png;base64," + Convert.ToBase64String(stream.ToArray());
                }
            }
        }
        catch (Exception exception) when (exception is not OutOfMemoryException)
        {
            HostLog.Warn($"[airplay] app icon failed path={executablePath}: {exception.GetType().Name}: {exception.Message}");
        }

        lock (AppIconCache)
        {
            AppIconCache[executablePath] = dataUrl;
        }

        return dataUrl;
    }

    private static readonly Dictionary<string, string?> AppIconCache = new(StringComparer.OrdinalIgnoreCase);

    /// <summary>接收端发来的遥控命令（Siri / 手机遥控）转发给页面播放器执行。</summary>
    private void PostAirPlayCommand(AirPlayRemoteCommand command)
    {
        if (_disposed || !_pageReady)
        {
            return;
        }

        try
        {
            var payload = new JsonObject
            {
                ["kind"] = command.Kind.ToString(),
                ["command"] = command.RawCommand,
            };
            if (command.Volume is { } volume)
            {
                payload["volume"] = volume;
            }
            if (command.PositionMilliseconds is { } positionMs)
            {
                payload["positionMs"] = positionMs;
            }
            if (command.QueueIndex is { } queueIndex)
            {
                payload["queueIndex"] = queueIndex;
            }

            PostJson(new JsonObject
            {
                ["v"] = 1,
                ["type"] = "host",
                ["event"] = "airplayCommand",
                ["payload"] = payload,
            }.ToJsonString());
        }
        catch (Exception exception)
        {
            HostLog.Warn($"[airplay] command push failed: {exception.GetType().Name}: {exception.Message}");
        }
    }

    private void PostAirPlayPlaybackState(AirPlayPlaybackState state)
    {
        if (_disposed || !_pageReady)
        {
            return;
        }

        try
        {
            var payload = new JsonObject();
            if (state.IsPlaying is { } playing)
            {
                payload["playing"] = playing;
            }
            if (state.PositionMilliseconds is { } positionMs)
            {
                payload["positionMs"] = positionMs;
            }
            if (!string.IsNullOrEmpty(state.RawType))
            {
                payload["type"] = state.RawType;
            }

            PostJson(new JsonObject
            {
                ["v"] = 1,
                ["type"] = "host",
                ["event"] = "airplayPlaybackState",
                ["payload"] = payload,
            }.ToJsonString());
        }
        catch (Exception exception)
        {
            HostLog.Warn($"[airplay] playback state push failed: {exception.GetType().Name}: {exception.Message}");
        }
    }

    private void OnAirPlayPlaybackState(AirPlayPlaybackState state)
    {
        if (_disposed)
        {
            return;
        }

        _window.Dispatcher.BeginInvoke(DispatcherPriority.Background, new Action(() =>
        {
            if (_disposed)
            {
                return;
            }

            PostAirPlayPlaybackState(state);
        }));
    }

    private void PostAirPlayStatus()
    {
        var airplay = _airplay;
        if (airplay is null || _disposed || !_pageReady || !AirPlayFeatureAvailable)
        {
            return;
        }

        try
        {
            var status = airplay.Status;

            var devices = new JsonArray();
            foreach (var device in status.Devices.OrderBy(device => device.Name, StringComparer.OrdinalIgnoreCase).Take(32))
            {
                devices.Add(new JsonObject
                {
                    ["id"] = device.Id,
                    ["name"] = device.Name,
                    ["host"] = device.Host,
                    ["model"] = device.Model,
                    ["modelName"] = device.ModelName,
                    ["kind"] = device.Kind,
                    ["groupId"] = device.GroupId,
                    ["requiresPassword"] = device.RequiresPassword,
                    ["airPlay2"] = device.SupportsAirPlay2,
                });
            }

            JsonObject? active = null;
            if (status.ActiveDeviceId is { Length: > 0 } activeId)
            {
                var activeVolume = status.VolumePercent;
                foreach (var item in status.Actives)
                {
                    if (string.Equals(item.Id, activeId, StringComparison.Ordinal))
                    {
                        activeVolume = item.VolumePercent;
                        break;
                    }
                }

                active = new JsonObject
                {
                    ["id"] = activeId,
                    ["name"] = status.ActiveDeviceName ?? string.Empty,
                    ["volume"] = activeVolume,
                };
            }

            var actives = new JsonArray();
            foreach (var item in status.Actives.Take(32))
            {
                actives.Add(new JsonObject
                {
                    ["id"] = item.Id,
                    ["name"] = item.Name,
                    ["volume"] = item.VolumePercent,
                });
            }

            var queuedIds = new JsonArray();
            foreach (var queuedId in status.QueuedDeviceIds.Take(16))
            {
                queuedIds.Add(queuedId);
            }

            var payload = new JsonObject
            {
                ["state"] = AirPlayStateName(status.State),
                ["devices"] = devices,
                ["active"] = active,
                ["actives"] = actives,
                ["queuedCount"] = status.QueuedCount,
                ["queuedDeviceIds"] = queuedIds,
                ["captureMode"] = status.CaptureMode switch
                {
                    AirPlayService.AirPlayCaptureMode.System => "system",
                    AirPlayService.AirPlayCaptureMode.Mirror => "mirror",
                    AirPlayService.AirPlayCaptureMode.Process => "process",
                    _ => "app",
                },
                ["captureProcessId"] = status.CaptureProcessId,
                ["mirrorTrim"] = status.MirrorTrimMilliseconds,
                ["code"] = status.Code,
                ["error"] = status.Error,
                ["latencyMs"] = airplay.LatencyMilliseconds,
                ["bufferTargetMs"] = airplay.BufferTargetMilliseconds,
                ["autoBufferTarget"] = airplay.AutoBufferTarget,
                ["estimatedLatencyMs"] = airplay.EstimatedLatencyMilliseconds,
            };

            var message = new JsonObject
            {
                ["v"] = 1,
                ["type"] = "host",
                ["event"] = "airplay",
                ["payload"] = payload,
            };

            PostJson(message.ToJsonString());
        }
        catch (Exception exception)
        {
            HostLog.Error("[airplay] status push failed", exception);
        }
    }

    /// <summary>
    /// Diagnostic snapshot for the 投送 panel (event "airplayStats"). Read-only: counters come from
    /// the streamer and the live connections, so the page can show dropouts, retransmits and PTP
    /// state without opening devtools.
    /// </summary>
    private void PostAirPlayStats()
    {
        var airplay = _airplay;
        if (airplay is null || _disposed || !_pageReady)
        {
            return;
        }

        try
        {
            var stats = airplay.GetStats();
            var receivers = new JsonArray();
            foreach (var receiver in stats.Receivers.Take(32))
            {
                var connection = receiver.Connection;
                receivers.Add(new JsonObject
                {
                    ["id"] = receiver.Id,
                    ["name"] = receiver.Name,
                    ["host"] = receiver.Host,
                    ["available"] = connection.Available,
                    ["encrypted"] = connection.Encrypted,
                    ["timing"] = connection.TimingProtocol,
                    ["packetsSent"] = connection.PacketsSent,
                    ["controlPackets"] = connection.ControlPacketsReceived,
                    ["resendRequests"] = connection.ResendRequests,
                    ["resendResponses"] = connection.ResendResponses,
                    ["history"] = connection.AudioHistoryCount,
                    ["feedbackRequests"] = connection.FeedbackRequests,
                    ["lastFeedback"] = connection.LastFeedbackStatus,
                    ["lastTeardown"] = connection.LastTeardownStatus,
                    ["lastError"] = connection.LastError,
                });
            }

            var payload = new JsonObject
            {
                ["state"] = stats.State,
                ["latencyMs"] = stats.LatencyMilliseconds,
                ["bufferTargetMs"] = stats.BufferMilliseconds,
                ["autoBufferTarget"] = stats.AutoBufferTarget,
                ["bufferedMs"] = stats.BufferedMilliseconds,
                ["jitterMs"] = stats.JitterMilliseconds,
                ["estimatedLatencyMs"] = stats.EstimatedLatencyMilliseconds,
                ["receiverLatencyMs"] = stats.ReceiverLatencyMilliseconds,
                ["framesSent"] = stats.FramesSent,
                ["captureReads"] = stats.CaptureReads,
                ["captureTimeouts"] = stats.CaptureTimeouts,
                ["encodeFailures"] = stats.EncodeFailures,
                ["underruns"] = stats.Underruns,
                ["trimmedSamples"] = stats.TrimmedSamples,
                ["reconnectAttempts"] = stats.ReconnectAttempts,
                ["receivers"] = receivers,
            };

            var message = new JsonObject
            {
                ["v"] = 1,
                ["type"] = "host",
                ["event"] = "airplayStats",
                ["payload"] = payload,
            };

            PostJson(message.ToJsonString());
        }
        catch (Exception exception)
        {
            HostLog.Error("[airplay] stats push failed", exception);
        }
    }

    private static string AirPlayStateName(AirPlayState state) => state switch
    {
        AirPlayState.Idle => "idle",
        AirPlayState.Scanning => "scanning",
        AirPlayState.Connecting => "connecting",
        AirPlayState.Streaming => "streaming",
        _ => "error",
    };

    /// <summary>在线下载完成：本地曲库把下载目录里的文件一起重新发一份给页面。</summary>
    public void NotifyDownloadedFile(string path) => _localMusic.NotifyFileAdded(path);

    /// <summary>桌面背景歌词的控制条点击：主页面已有 command 通道，这里只做动作白名单。</summary>
    internal void SendPlaybackCommand(string action, double? positionMs, int? queueIndex = null, double? volume = null)
    {
        var safe = action switch
        {
            "toggle" => "togglePlay",
            "prev" => "prev",
            "next" => "next",
            "seek" => "seek",
            "playIndex" => "playIndex",
            "volume" => "volume",
            _ => null,
        };
        if (safe is null)
        {
            return;
        }

        if (safe == "playIndex")
        {
            if (queueIndex is null || queueIndex < 0)
            {
                return;
            }

            PostJson($"{{\"v\":1,\"type\":\"command\",\"action\":\"playIndex\",\"index\":{queueIndex.Value}}}");
            return;
        }

        if (safe == "seek")
        {
            var ms = Math.Max(0, positionMs ?? 0).ToString("0.###", System.Globalization.CultureInfo.InvariantCulture);
            PostJson($"{{\"v\":1,\"type\":\"command\",\"action\":\"seek\",\"positionMs\":{ms}}}");
            return;
        }

        if (safe == "volume")
        {
            if (volume is null) return;
            var value = Math.Clamp(volume.Value, 0, 1).ToString("0.######", System.Globalization.CultureInfo.InvariantCulture);
            PostJson($"{{\"v\":1,\"type\":\"command\",\"action\":\"volume\",\"volume\":{value}}}");
            return;
        }

        PostJson($"{{\"v\":1,\"type\":\"command\",\"action\":\"{safe}\"}}");
    }

    /// <summary>背景歌词页请求打开主窗口的快捷设置；动作走白名单。</summary>
    internal void SendUiCommand(string action)
    {
        if (action != "quickSettings")
        {
            return;
        }

        PostJson("{\"v\":1,\"type\":\"command\",\"action\":\"openQuickSettings\"}");
    }

    internal void SendLiveLyricsInfo()
    {
        PostJson("{\"v\":1,\"type\":\"liveLyricsInfo\",\"info\":" + _window.GetLiveLyricsInfoJson() + "}");
    }

    // ---- 宿主功能端口（hostPort）：功能插件的统一宿主能力通道 -------------------------------

    private sealed class HostPortException(string code, string message) : Exception(message)
    {
        public string Code { get; } = code;
    }

    /// <summary>页面 ctx.host.invoke(port, action, params) 的宿主分发：按端口门禁 + 调用已有原生能力。</summary>
    private void HandleHostPortMessage(JsonElement root)
    {
        var id = ReadInt(root, "id", -1);
        var port = ReadString(root, "port") ?? string.Empty;
        var action = ReadString(root, "action") ?? string.Empty;
        var parameters = root.TryGetProperty("params", out var paramsElement) && paramsElement.ValueKind == JsonValueKind.Object
            ? paramsElement
            : default;
        try
        {
            var data = DispatchHostPort(port, action, parameters);
            PostHostPortReply(id, port, true, data, null, null);
        }
        catch (HostPortException exception)
        {
            HostLog.Warn($"[hostPort] {port}.{action} rejected: {exception.Code} {exception.Message}");
            PostHostPortReply(id, port, false, null, exception.Message, exception.Code);
        }
        catch (Exception exception)
        {
            HostLog.Warn($"[hostPort] {port}.{action} failed: {exception.GetType().Name}: {exception.Message}");
            PostHostPortReply(id, port, false, null, "宿主端口调用失败：" + exception.Message, "failed");
        }
    }

    private void PostHostPortReply(int id, string port, bool ok, JsonNode? data, string? error, string? code)
    {
        try
        {
            var payload = new JsonObject
            {
                ["v"] = 1,
                ["type"] = "hostPort",
                ["id"] = id,
                ["port"] = port,
                ["ok"] = ok,
            };
            if (ok)
            {
                payload["data"] = data;
            }
            else
            {
                payload["error"] = error ?? "宿主端口调用失败";
                payload["code"] = code ?? "failed";
            }
            PostJson(payload.ToJsonString());
        }
        catch (Exception exception)
        {
            HostLog.Warn($"[hostPort] post reply failed: {exception.Message}");
        }
    }

    private JsonNode? DispatchHostPort(string port, string action, JsonElement parameters)
    {
        switch (port)
        {
            case "airplay":
                return DispatchAirPlayPort(action, parameters);
            case "capsule":
                return DispatchCapsulePort(action, parameters);
            case "remote":
                return DispatchRemotePort(action, parameters);
            default:
                throw new HostPortException("bad_port", $"未知宿主端口：{port}");
        }
    }

    private void RequireFeaturePort(string contribution, string label)
    {
        if (FindPluginContribution(contribution) is null)
        {
            throw new HostPortException("feature_disabled", $"{label}插件未安装或已停用。");
        }
    }

    /// <summary>投送端口：与页面 {{type:'airplay', action, ...}} 走同一个 HandleAirPlayMessage；结果由状态事件推送。</summary>
    private JsonNode? DispatchAirPlayPort(string action, JsonElement parameters)
    {
        RequireFeaturePort(PluginContributions.FeatureAirPlay, "投送");
        if (_airplay is null)
        {
            throw new HostPortException("unavailable", "AirPlay 服务不可用。");
        }
        var message = new JsonObject
        {
            ["v"] = 1,
            ["type"] = "airplay",
            ["action"] = action,
        };
        if (parameters.ValueKind == JsonValueKind.Object)
        {
            foreach (var property in parameters.EnumerateObject())
            {
                if (property.Name is "v" or "type" or "action") continue;
                message[property.Name] = JsonNode.Parse(property.Value.GetRawText());
            }
        }
        using var document = JsonDocument.Parse(message.ToJsonString());
        HandleAirPlayMessage(document.RootElement);
        return null;
    }

    private JsonObject OsdSettingsJson(OsdSettings osd) => new()
    {
        ["enabled"] = osd.Enabled,
        ["hoverControls"] = osd.HoverControls,
        ["showLyrics"] = osd.ShowLyrics,
        ["showSpectrum"] = osd.ShowSpectrum,
        ["systemVolumeKeys"] = osd.SystemVolumeKeys,
        ["avoidFullscreen"] = osd.AvoidFullscreen,
        ["showInScreenshots"] = osd.ShowInScreenshots,
        ["holdMs"] = osd.HoldMs,
    };

    /// <summary>桌面胶囊端口：读写宿主持久化的 osd 设置（设置页里的值以宿主为准，写入后回推整份设置快照）。</summary>
    private JsonNode? DispatchCapsulePort(string action, JsonElement parameters)
    {
        RequireFeaturePort(PluginContributions.DesktopCapsule, "桌面胶囊");
        if (_settings is null)
        {
            throw new HostPortException("unavailable", "设置服务不可用。");
        }
        switch (action)
        {
            case "get":
                return new JsonObject { ["settings"] = OsdSettingsJson(_settings.OsdSnapshot) };
            case "patch":
            {
                var patch = parameters.ValueKind == JsonValueKind.Object
                    && parameters.TryGetProperty("patch", out var patchElement)
                    && patchElement.ValueKind == JsonValueKind.Object
                    ? patchElement
                    : default;
                if (patch.ValueKind != JsonValueKind.Object)
                {
                    throw new HostPortException("bad_request", "patch 需要对象。");
                }
                var osd = new JsonObject();
                foreach (var property in patch.EnumerateObject())
                {
                    switch (property.Name)
                    {
                        case "enabled":
                        case "hoverControls":
                        case "showLyrics":
                        case "showSpectrum":
                        case "systemVolumeKeys":
                        case "avoidFullscreen":
                        case "showInScreenshots":
                            if (property.Value.ValueKind is JsonValueKind.True or JsonValueKind.False)
                            {
                                osd[property.Name] = property.Value.GetBoolean();
                            }
                            break;
                        case "holdMs":
                            if (property.Value.ValueKind == JsonValueKind.Number && property.Value.TryGetInt32(out var ms))
                            {
                                osd["holdMs"] = Math.Clamp(ms, 1500, 6000);
                            }
                            break;
                    }
                }
                if (osd.Count > 0)
                {
                    var message = new JsonObject
                    {
                        ["v"] = 1,
                        ["type"] = "settings",
                        ["action"] = "patch",
                        ["patch"] = new JsonObject { ["osd"] = osd },
                    };
                    using var document = JsonDocument.Parse(message.ToJsonString());
                    HandleSettingsMessage(document.RootElement);
                }
                return new JsonObject { ["settings"] = OsdSettingsJson(_settings.OsdSnapshot) };
            }
            default:
                throw new HostPortException("bad_action", $"未知的胶囊端口操作：{action}");
        }
    }

    /// <summary>手机遥控端口：开关 / 端口 / 令牌 / 状态；服务实例由 App 启动，插件门禁由贡献点决定。</summary>
    private JsonNode? DispatchRemotePort(string action, JsonElement parameters)
    {
        RequireFeaturePort(PluginContributions.FeatureRemote, "手机遥控");
        var service = Zilux2.Remote.RemoteService.Instance;
        if (service is null)
        {
            throw new HostPortException("unavailable", "手机遥控服务不可用。");
        }
        switch (action)
        {
            case "status":
                break;
            case "setEnabled":
                service.SetEnabled(parameters.ValueKind == JsonValueKind.Object
                    && parameters.TryGetProperty("enabled", out var enabledElement)
                    && enabledElement.ValueKind == JsonValueKind.True);
                break;
            case "setPort":
            {
                var port = parameters.ValueKind == JsonValueKind.Object
                    && parameters.TryGetProperty("port", out var portElement)
                    && portElement.ValueKind == JsonValueKind.Number
                    && portElement.TryGetInt32(out var value)
                    ? value
                    : 0;
                service.SetPort(port);
                break;
            }
            case "resetToken":
                service.ResetToken();
                break;
            case "openUrl":
            {
                var url = parameters.ValueKind == JsonValueKind.Object
                    && parameters.TryGetProperty("url", out var urlElement)
                    && urlElement.ValueKind == JsonValueKind.String
                    ? urlElement.GetString() ?? string.Empty
                    : string.Empty;
                service.OpenInBrowser(url);
                break;
            }
            default:
                throw new HostPortException("bad_action", $"未知的手机遥控端口操作：{action}");
        }
        return JsonNode.Parse(service.StatusJson());
    }

    private void RefreshPluginWindows()
    {
        // 功能插件（轻量岛胶囊 / 动态壁纸 / AirPlay 投送 / 手机遥控）的启停统一收口：
        // 安装并启用后开放宿主能力，停用或卸载后立即收起窗口 / 停止服务 / 断开投送。
        _window.RefreshFeaturePluginActivation();
        _window.RefreshBackgroundLyricEffects();
    }

    /// <summary>功能插件是否可用：提供对应贡献点且启用的插件存在（宿主门禁与前端权限双保险）。</summary>
    private bool AirPlayFeatureAvailable => FindPluginContribution(PluginContributions.FeatureAirPlay) is not null;

    private void HandlePluginRuntimeMessage(JsonElement root)
    {
        var action = ReadString(root, "action") ?? string.Empty;
        try
        {
            switch (action)
            {
                case "list":
                    PostJson(_pluginCatalog.BuildSnapshotJson());
                    _window.RefreshBackgroundLyricEffects();
                    break;

                case "import":
                    BeginPluginPackageImport();
                    break;

                case "marketList":
                case "marketInstall":
                case "marketSave":
                    _ = HandleMarketAsync(action, root.Clone());
                    break;

                case "marketCancel":
                    _marketCancellation?.Cancel();
                    break;

                case "listBundles":
                    PostJson(JsonSerializer.Serialize(new
                    {
                        v = 1, type = "pluginRuntime", @event = "bundles",
                        bundles = BundledPlugins.ListBundles().Select(p => new { id = p.Id, name = p.Name, version = p.Version })
                    }));
                    break;

                case "restoreBundle":
                    PostJson(BundledPlugins.Restore(_pluginCatalog, ReadString(root, "id") ?? "", ReadString(root, "version") ?? ""));
                    RefreshPluginWindows();
                    break;

                case "openDirectory":
                    PostJson(_pluginCatalog.OpenDirectory());
                    break;

                case "reveal":
                    PostJson(_pluginCatalog.Reveal(
                        ReadString(root, "id") ?? string.Empty,
                        ReadString(root, "version") ?? string.Empty));
                    break;

                case "remove":
                    var id = ReadString(root, "id") ?? string.Empty;
                    var version = ReadString(root, "version") ?? string.Empty;
                    _window.SuspendWallpaperPlugin(id, version);
                    PostJson(_pluginCatalog.RemovePackage(id, version));
                    RefreshPluginWindows();
                    break;

                case "setEnabled":
                    var toggleId = ReadString(root, "id") ?? string.Empty;
                    if (root.TryGetProperty("enabled", out var enabledElement)
                        && enabledElement.ValueKind is JsonValueKind.True or JsonValueKind.False)
                    {
                        PostJson(_pluginCatalog.SetEnabled(toggleId, enabledElement.GetBoolean()));
                        RefreshPluginWindows();
                    }
                    else
                    {
                        PostJson(_pluginCatalog.BuildResultJson("setEnabled", false, "缺少 enabled 布尔值。"));
                    }
                    break;

                default:
                    PostJson(_pluginCatalog.BuildResultJson(action, false, "不支持的插件目录操作。"));
                    break;
            }
        }
        catch (Exception exception)
        {
            HostLog.Error("pluginRuntime.message handling failed", exception);
            PostJson(_pluginCatalog.BuildResultJson(action, false, "处理插件目录请求失败：" + exception.Message));
        }
    }

    private void HandlePluginPlatformMessage(JsonElement root)
    {
        _ = HandlePluginPlatformMessageAsync(root.Clone());
    }

    private async Task HandlePluginPlatformMessageAsync(JsonElement root)
    {
        try
        {
            var response = await _platformBroker.HandleAsync(root).ConfigureAwait(false);
            PostJson(response);
        }
        catch (Exception exception)
        {
            HostLog.Error("pluginPlatform.message handling failed", exception);
        }
    }

    /// <summary>
    /// 只有与程序目录下内置 .zplug 逐字节一致（SHA-256 相同）的归档才被认定为官方受信包；
    /// 文件名、清单字段或页面上自报的 official 都不参与信任判断。
    /// </summary>
    private static bool MatchesBundledArchive(string archivePath)
    {
        try
        {
            var bundledDirectory = Path.Combine(AppContext.BaseDirectory, "plugins");
            if (!Directory.Exists(bundledDirectory) || !File.Exists(archivePath)) return false;
            byte[] incomingHash;
            using (var incoming = File.OpenRead(archivePath))
            {
                incomingHash = SHA256.HashData(incoming);
            }
            foreach (var candidate in Directory.EnumerateFiles(bundledDirectory, "*.zplug"))
            {
                try
                {
                    using var bundled = File.OpenRead(candidate);
                    if (SHA256.HashData(bundled).AsSpan().SequenceEqual(incomingHash)) return true;
                }
                catch
                {
                    // 单个内置包不可读不影响其它候选。
                }
            }
        }
        catch (Exception exception)
        {
            HostLog.Warn("pluginCatalog bundled-archive trust check failed: " + exception.Message);
        }
        return false;
    }

    private async void BeginPluginPackageImport()
    {
        string? archivePath = null;
        try
        {
            var dialog = new Microsoft.Win32.OpenFileDialog
            {
                Title = "选择要导入的插件包",
                Filter = "Zilux2 插件包 (*.zplug;*.zip)|*.zplug;*.zip|所有文件 (*.*)|*.*",
                CheckFileExists = true,
                Multiselect = false,
            };
            if (dialog.ShowDialog(_window) == true) archivePath = dialog.FileName;
        }
        catch (Exception exception)
        {
            HostLog.Error("pluginCatalog dialog failed", exception);
            PostJson(_pluginCatalog.BuildResultJson("import", false, "无法打开文件选择窗口：" + exception.Message));
            return;
        }

        if (string.IsNullOrWhiteSpace(archivePath))
        {
            PostJson(_pluginCatalog.BuildResultJson("import", false, cancelled: true));
            return;
        }

        try
        {
            var isBundledArchive = await Task.Run(() => MatchesBundledArchive(archivePath));
            var resultJson = await Task.Run(() => _pluginCatalog.ImportPackage(archivePath, isBundledArchive));
            await _webView.Dispatcher.InvokeAsync(() =>
            {
                PostJson(resultJson);
                RefreshPluginWindows();
            });
        }
        catch (Exception exception)
        {
            HostLog.Error("pluginCatalog import worker failed", exception);
            PostJson(_pluginCatalog.BuildResultJson("import", false, "导入失败：" + exception.Message));
        }
    }

    private void PostJson(string json)
    {
        // 调用方可能来自 HTTP 线程（在线服务与更新推送）：CoreWebView2 是 UI 线程亲和对象，
        // 直接在别的线程碰会抛 InvalidOperationException，而且会打断调用方后面的逻辑。
        // 统一在这里转一道。
        if (!_webView.Dispatcher.CheckAccess())
        {
            PostJsonFromAnyThread(json);
            return;
        }

        try
        {
            var core = _webView.CoreWebView2;
            if (core is null)
            {
                // 启动早期（CoreWebView2 还没建好）推的消息以前直接丢掉：在线服务的端口/token、
                // 本地曲库、设置快照都属于这一类，页面那边表现为「一直没有在线源 / 设置是默认值」。
                // 现在按事件名留存最近一份，等核心可用后补发。
                RememberPending(json);
                return;
            }

            core.PostWebMessageAsJson(json);
            RememberSent(json);
        }
        catch (Exception exception)
        {
            HostLog.Error("webview2.post failed", exception);
        }
    }

    // ---- 宿主推送的补发与重放 ----
    // 两条丢消息的路径：
    //   ① CoreWebView2 还没初始化 → 直接 drop（启动早期的 online/本地曲库/设置）；
    //   ② 核心已就绪但页面脚本还没订阅 host.onMessage → WebView2 静默丢弃（刷新时同样）。
    // 这里按「事件名」保留最近一份状态快照，核心可用时补发一次，页面每次导航完成后再重放一次。
    private readonly object _postGate = new();
    private readonly List<string> _pendingPosts = new();
    private readonly Dictionary<string, string> _lastPostByEvent = new(StringComparer.Ordinal);
    private const int PendingPostLimit = 64;
    private const int ReplayPostLimit = 24;

    private void RememberPending(string json)
    {
        var key = EventKeyOf(json);
        lock (_postGate)
        {
            if (key is not null) _lastPostByEvent[key] = json;
            _pendingPosts.Add(json);
            while (_pendingPosts.Count > PendingPostLimit) _pendingPosts.RemoveAt(0);
        }
    }

    private void RememberSent(string json)
    {
        var key = EventKeyOf(json);
        if (key is null) return;
        lock (_postGate) _lastPostByEvent[key] = json;
    }

    /// <summary>核心就绪后补发启动早期排队的状态快照（保持原顺序）。</summary>
    private void FlushPendingPosts()
    {
        List<string> batch;
        lock (_postGate)
        {
            if (_pendingPosts.Count == 0) return;
            batch = new List<string>(_pendingPosts);
            _pendingPosts.Clear();
        }

        var core = _webView.CoreWebView2;
        if (core is null) return;
        foreach (var json in batch)
        {
            try { core.PostWebMessageAsJson(json); }
            catch (Exception exception) { HostLog.Warn($"webview2.post flush failed: {exception.GetType().Name}: {exception.Message}"); }
        }

        HostLog.Info($"webview2.post flushed {batch.Count} pending message(s)");
    }

    /// <summary>页面（重新）导航完成后重放最近一份状态：刷新/崩溃恢复后不会停在「没有在线源」。</summary>
    private void ReplayStatePosts()
    {
        List<string> batch;
        lock (_postGate)
        {
            batch = _lastPostByEvent.Values.ToList();
            if (batch.Count > ReplayPostLimit) batch = batch.Skip(batch.Count - ReplayPostLimit).ToList();
        }

        var core = _webView.CoreWebView2;
        if (core is null || batch.Count == 0) return;
        foreach (var json in batch)
        {
            try { core.PostWebMessageAsJson(json); }
            catch (Exception exception) { HostLog.Warn($"webview2.post replay failed: {exception.GetType().Name}: {exception.Message}"); }
        }

        HostLog.Info($"webview2.post replayed {batch.Count} state message(s) after navigation");
    }

    /// <summary>订阅时机不确定：导航完成后再等一拍重放一次，覆盖「脚本晚于 NavigationCompleted 才订阅」。</summary>
    private async Task ReplayStatePostsAfterDelayAsync(int delayMs)
    {
        try
        {
            await Task.Delay(delayMs).ConfigureAwait(true);
            if (_disposed) return;
            ReplayStatePosts();
        }
        catch (Exception exception)
        {
            HostLog.Warn($"webview2.post delayed replay failed: {exception.GetType().Name}: {exception.Message}");
        }
    }

    /// <summary>从 {v:1,type:"host",event:"xxx"} 里取事件名；取不到返回 null（这种消息不重放）。</summary>
    private static string? EventKeyOf(string json)
    {
        const string marker = "\"event\":\"";
        var at = json.IndexOf(marker, StringComparison.Ordinal);
        if (at < 0) return null;
        var start = at + marker.Length;
        var end = json.IndexOf('"', start);
        return end > start ? json[start..end] : null;
    }

    /// <summary>后台线程（更新服务）推消息用的入口：调度回 UI 线程再发送。</summary>
    private void PostJsonFromAnyThread(string json)
    {
        try
        {
            _window.Dispatcher.BeginInvoke(DispatcherPriority.Background, new Action(() =>
            {
                if (!_disposed)
                {
                    PostJson(json);
                }
            }));
        }
        catch (Exception exception)
        {
            HostLog.Warn($"[update] post dispatch failed: {exception.Message}");
        }
    }

    /// <summary>安装器启动后宿主退出：安装程序会先结束残留的 Zilux2 进程，这里优雅关窗。</summary>
    private void RequestShutdownForUpdate()
    {
        try
        {
            _window.Dispatcher.BeginInvoke(DispatcherPriority.Normal, new Action(() =>
            {
                HostLog.Info("[update] shutting down host for install");
                // 后台常驻后窗口关闭只是隐藏到托盘，直接 Application.Shutdown() 又会被
                // MainWindow 的 Closing 拦截；所以走宿主唯一的「真正退出」入口。
                _window.ExitApplication("update");
            }));
        }
        catch (Exception exception)
        {
            HostLog.Warn($"[update] shutdown dispatch failed: {exception.Message}");
        }
    }

    private bool IsTrustedSource(string? source)
    {
        if (string.IsNullOrEmpty(source))
        {
            // 合成文档可能不报 source；主通道只接受带来源的消息，避免空来源绕过 allow-list（B18）。
            return false;
        }

        return MatchesOrigin(source);
    }

    private bool IsAllowedNavigation(string? uri)
    {
        if (string.IsNullOrEmpty(uri))
        {
            return false;
        }

        if (uri.StartsWith("about:", StringComparison.OrdinalIgnoreCase) ||
            uri.StartsWith("data:", StringComparison.OrdinalIgnoreCase) ||
            uri.StartsWith("devtools:", StringComparison.OrdinalIgnoreCase))
        {
            return true;
        }

        return MatchesOrigin(uri);
    }

    private bool MatchesOrigin(string value)
    {
        if (!value.StartsWith(_plan.Origin, StringComparison.OrdinalIgnoreCase))
        {
            return false;
        }

        // Boundary check: https://zilux2.local must not authorize https://zilux2.local.evil.com.
        return value.Length == _plan.Origin.Length || "/?#".IndexOf(value[_plan.Origin.Length]) >= 0;
    }

    private static JsonElement Unwrap(JsonElement root)
    {
        // Defensive: accept a JSON string that contains the envelope, so a bridge that
        // forgets to post an object degrades to a log line instead of a dead channel.
        if (root.ValueKind != JsonValueKind.String)
        {
            return root;
        }

        var inner = root.GetString();
        if (string.IsNullOrWhiteSpace(inner))
        {
            return root;
        }

        try
        {
            using var innerDocument = JsonDocument.Parse(inner);
            return innerDocument.RootElement.Clone();
        }
        catch (JsonException)
        {
            return root;
        }
    }

    private static string? ReadString(JsonElement root, string name) =>
        root.TryGetProperty(name, out var element) && element.ValueKind == JsonValueKind.String
            ? element.GetString()
            : null;

    private static bool ReadBool(JsonElement root, string name, bool fallback) =>
        root.TryGetProperty(name, out var element) && element.ValueKind is JsonValueKind.True or JsonValueKind.False
            ? element.GetBoolean()
            : fallback;

    private static double ReadFiniteDouble(JsonElement root, string name)
    {
        if (!root.TryGetProperty(name, out var element) || element.ValueKind != JsonValueKind.Number)
        {
            return 0;
        }

        return element.TryGetDouble(out var value) && double.IsFinite(value) ? value : 0;
    }

    private static double? ReadFiniteDoubleOrNull(JsonElement root, string name)
    {
        if (!root.TryGetProperty(name, out var element) || element.ValueKind != JsonValueKind.Number)
        {
            return null;
        }

        return element.TryGetDouble(out var value) && double.IsFinite(value) ? value : null;
    }

    private static int ReadInt(JsonElement root, string name, int fallback)
    {
        if (!root.TryGetProperty(name, out var element))
        {
            return fallback;
        }

        if (element.ValueKind == JsonValueKind.Number && element.TryGetInt32(out var value))
        {
            return value;
        }

        return element.ValueKind == JsonValueKind.String && int.TryParse(element.GetString(), out var parsed)
            ? parsed
            : fallback;
    }

    private static List<DesktopLyricWord> ReadLyricWords(JsonElement root, string name, int limit)
    {
        var words = new List<DesktopLyricWord>();
        if (!root.TryGetProperty(name, out var array) || array.ValueKind != JsonValueKind.Array)
        {
            return words;
        }

        foreach (var word in array.EnumerateArray())
        {
            if (word.ValueKind != JsonValueKind.Object || words.Count >= limit)
            {
                break;
            }

            // spaceBefore 缺失（页面 JSON.stringify 会丢 undefined）= 不加空格。
            words.Add(new DesktopLyricWord(
                ReadString(word, "text") ?? string.Empty,
                ReadBool(word, "spaceBefore", false),
                ReadFiniteDouble(word, "startMs"),
                ReadFiniteDouble(word, "endMs")));
        }

        return words;
    }

    /// <summary>
    /// 悬浮歌词的上下文窗口：窗口起点由页面显式下发（linesStart），空数组表示「当前没有词」，
    /// 宿主据此清空上下文；字段缺失返回 null 表示沿用上一份。
    /// </summary>
    private static List<DesktopLyricLine>? ReadLyricLines(JsonElement root)
    {
        if (!root.TryGetProperty("lines", out var array) || array.ValueKind != JsonValueKind.Array)
        {
            return null;
        }

        var lines = new List<DesktopLyricLine>();
        foreach (var line in array.EnumerateArray())
        {
            if (line.ValueKind != JsonValueKind.Object || lines.Count >= 32)
            {
                break;
            }

            var start = ReadFiniteDouble(line, "startMs");
            var end = ReadFiniteDouble(line, "endMs");
            lines.Add(new DesktopLyricLine(
                ReadString(line, "text") ?? string.Empty,
                ReadString(line, "translation") ?? string.Empty,
                start,
                end <= start ? start : end,
                ReadLyricWords(line, "words", 256)));
        }

        return lines;
    }
}
