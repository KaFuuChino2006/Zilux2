using System;
using System.Text.Json;
using System.Windows;
using System.Windows.Interop;
using Microsoft.Web.WebView2.Core;
using Zilux2.Interop;
using Zilux2.Settings;

namespace Zilux2;

/// <summary>
/// 桌面背景歌词：一块铺在桌面壁纸层里的 WebView2，渲染歌词页的播放效果。
/// 它不做播放，只是把主页面推来的媒体快照与共享站点存储里的歌词文档演出来。
///
/// 挂载方式（实测于 Win11 26H2：本机没有可用 WorkerW）：
/// 先改成 WS_CHILD，再 SetParent 到 Progman，最后 SetWindowPos 插到图标层
/// SHELLDLL_DefView 的正下方 —— 于是它渲染在「桌面图标之下、真实壁纸之上」。
/// 用 WorkerW 的经典做法仍保留为备用路径，找不到时回退到普通全屏窗口。
/// </summary>
public sealed partial class DesktopBackgroundWindow : Window
{
    private const int GwlStyle = -16;
    private const int GwlExStyle = -20;

    private const long WsChild = 0x40000000L;
    private const long WsVisible = 0x10000000L;
    private const long WsPopup = unchecked((long)0x80000000);
    private const long WsCaption = 0x00C00000L;
    private const long WsThickFrame = 0x00040000L;

    private const long WsExNoActivate = 0x08000000L;
    private const long WsExTransparent = 0x00000020L;
    private const long WsExToolWindow = 0x00000080L;

    private const uint GaParent = 1;

    private const int SmCxScreen = 0;
    private const int SmCyScreen = 1;
    private const int SmXVirtualScreen = 76;
    private const int SmYVirtualScreen = 77;
    private const int SmCxVirtualScreen = 78;
    private const int SmCyVirtualScreen = 79;

    private const uint SwpNoActivate = 0x0010;
    private const uint SwpFrameChanged = 0x0020;
    private const uint SwpShowWindow = 0x0040;
    private const uint SwpNoMove = 0x0002;
    private const uint SwpNoSize = 0x0001;
    private const uint SwpNoZOrder = 0x0004;

    private const int WmSpawnWorkerW = 0x052C;
    private const uint SmtoNormal = 0x0000;

    // 与主 WebView2 通道保持一致的消息上限（host-contract §3.4：单条 ≤64KB）。
    private const int MaxMessageChars = 64 * 1024;

    private readonly CoreWebView2Environment _environment;
    private readonly SettingsService _settings;
    private readonly WebContentPlan _plan;
    // 这块窗口要铺的屏矩形（桌面层父窗口坐标 = 虚拟屏坐标，Progman 客户区原点可能为负）。
    // 多屏时每块屏各开一个窗口，各自只铺自己那块，歌词画布才不会落到屏幕缝隙里。
    private readonly int _boundsX;
    private readonly int _boundsY;
    private readonly int _boundsWidth;
    private readonly int _boundsHeight;
    private readonly string _screenKey;
    private bool _disposed;
    private bool _browserDisposed;
    // 最近一次 online 端点 JSON：场景页 ready 之前到达的消息会丢，ready 时补发一次（B04）。
    private string? _onlineJson;
    private string? _wallpaperJson;
    // 最近一次媒体快照：页面 ready 时补发，话语队列和 AM 频谱才不会首帧为空。
    private string? _mediaJson;

    /// <summary>窗口已 Show 但还没搬进桌面层（页面还在加载）；这期间它停在屏幕外。</summary>
    private bool _pendingAttach;

    /// <summary>兜底：页面迟迟不报 ready 也要搬进来，否则歌词永远不出现。</summary>
    private System.Windows.Threading.DispatcherTimer? _attachFallback;
    // 桌面层整体点击穿透，只把底部 AM 控制条这一块临时放出来。
    // 用光标轮询而不是 WM_NCHITTEST：窗口是 Progman 的 WS_CHILD，命中测试不按顶层窗口走。
    private System.Windows.Threading.DispatcherTimer? _hitTestTimer;
    private bool _controlZoneHot;
    // 桌面层里原本插在 SHELLDLL_DefView 正下方；鼠标进按钮时临时提到 DefView 上方才能收到点击。
    private IntPtr _desktopInsertAfter = IntPtr.Zero;
    // 页面回报的 AM 按钮矩形（0..1 归一化，按窗口客户区算），鼠标落在任意一个里才放开命中。
    private readonly System.Collections.Generic.List<Rect> _hitRects = new();
    // 樱花舞台时的整屏拖动：窗口留在图标层下方（图标一直可见），
    // 用低级鼠标钩子旁观按下/移动/滚轮，再按 0..1 归一化坐标转给页面。

    /// <summary>WebView2 初始化失败（窗口随之关闭）；宿主据此回滚 backgroundLyrics 开关（B09）。</summary>
    internal event Action? InitFailed;

    /// <summary>背景歌词控制条点击：转给主窗口执行真正的播放/暂停、切歌、seek 或音量调节。</summary>
    internal event Action<string, double?, int?, double?>? PlaybackCommandRequested;

    /// <summary>背景页要主窗口做事（目前是打开快捷设置）。</summary>
    internal event Action<string>? UiCommandRequested;

    internal event Action? LyricEffectsRequested;

    internal DesktopBackgroundWindow(
        CoreWebView2Environment environment,
        SettingsService settings,
        WebContentPlan plan,
        int boundsX,
        int boundsY,
        int boundsWidth,
        int boundsHeight,
        string screenKey)
    {
        _environment = environment;
        _settings = settings;
        _plan = plan;
        _boundsX = boundsX;
        _boundsY = boundsY;
        _boundsWidth = Math.Max(1, boundsWidth);
        _boundsHeight = Math.Max(1, boundsHeight);
        _screenKey = screenKey ?? string.Empty;
        InitializeComponent();
        // 先在屏幕外 Show：WebView2 要真实 HWND 才合成，但这一块谁都看不见，
        // 等页面报第一帧再搬进桌面层 —— 「窗口可见」与「已有画面」同一刻，黑方块无从产生。
        Left = -32000;
        Top = -32000;
        Loaded += OnLoaded;
        Closed += OnClosed;
    }

    private async void OnLoaded(object? sender, RoutedEventArgs e)
    {
        Loaded -= OnLoaded;
        try
        {
            await Browser.EnsureCoreWebView2Async(_environment);
            var core = Browser.CoreWebView2;

            // 页面本身是透明的：真实壁纸从桌面层透出来，只有歌词和效果叠在上面。
            Browser.DefaultBackgroundColor = System.Drawing.Color.Transparent;
            core.Settings.AreDefaultContextMenusEnabled = false;
            core.Settings.IsZoomControlEnabled = false;
            core.Settings.AreDevToolsEnabled = false;
            core.Settings.IsStatusBarEnabled = false;
            core.Settings.AreBrowserAcceleratorKeysEnabled = false;
            if (_plan.Kind == WebContentKind.LocalFolder && !string.IsNullOrEmpty(_plan.FolderPath))
            {
                core.SetVirtualHostNameToFolderMapping(
                    WebContentPlan.VirtualHost,
                    _plan.FolderPath,
                    CoreWebView2HostResourceAccessKind.Allow);
            }

            core.WebMessageReceived += OnWebMessageReceived;
            var separator = _plan.NavigationUrl.Contains('?') ? "&" : "?";
            core.Navigate(_plan.NavigationUrl + separator + "scene=backgroundLyrics");
            HostLog.Info($"[bgLyrics] navigate {_plan.NavigationUrl}{separator}scene=backgroundLyrics");

            // 不再紧接导航就 reparent：此刻页面还是白的/空的，挂上去就是在桌面上
            // 闪一帧黑块。窗口已经 Show（屏幕外），等 ready 或 2.5s 兜底再搬进来。
            _pendingAttach = true;
            _attachFallback = new System.Windows.Threading.DispatcherTimer
            {
                Interval = TimeSpan.FromSeconds(2.5),
            };
            _attachFallback.Tick += (_, _) =>
            {
                HostLog.Warn("[bgLyrics] page ready timeout, attaching anyway");
                AttachIfPending();
            };
            _attachFallback.Start();
        }
        catch (Exception exception)
        {
            HostLog.Error("[bgLyrics] webview init failed", exception);
            // 初始化失败不能留一个空白壁纸窗；关闭并通知宿主回滚开关（B09）。
            try
            {
                Close();
            }
            catch (Exception closeException)
            {
                HostLog.Warn($"[bgLyrics] close after init failure failed: {closeException.Message}");
            }

            InitFailed?.Invoke();
        }
    }

    /// <summary>显示器/分辨率变化后重新铺满虚拟桌面；重复调用是幂等的。</summary>
    internal void RepositionToDesktop()
    {
        if (_disposed)
        {
            return;
        }

        AttachToDesktop();
    }

    /// <summary>壁纸表面重新挂载后调用：把自己再插一次，保持在壁纸之上。</summary>
    public void RaiseAboveWallpaper()
    {
        if (!Dispatcher.CheckAccess())
        {
            Dispatcher.BeginInvoke(new Action(RaiseAboveWallpaper));
            return;
        }

        AttachToDesktop();
    }

    /// <summary>
    /// 页面报到第一帧（或兜底超时）后，把窗口从屏幕外搬进桌面层。
    /// 只搬一次：之后再调 AttachToDesktop 走正常的重挂路径。
    /// </summary>
    private void AttachIfPending()
    {
        if (!_pendingAttach || _disposed)
        {
            return;
        }

        AttachToDesktop();
    }

    private void AttachToDesktop()
    {
        var handle = new WindowInteropHelper(this).Handle;
        if (handle == IntPtr.Zero || _disposed)
        {
            return;
        }

        // 搬进来之后就不再是「待挂」状态。
        _pendingAttach = false;
        if (_attachFallback is not null)
        {
            _attachFallback.Stop();
            _attachFallback = null;
        }

        var appliedStyles = ApplyOverlayStyles(handle);

        var (parent, insertAfter) = FindDesktopHost();
        if (parent == IntPtr.Zero)
        {
            // 找不到 Progman（极少见）：退化成普通窗口，至少歌词能看见。
            PlaceOnTargetScreen(handle);
            HostLog.Warn("[bgLyrics] desktop host not found, fallback to plain window");
            return;
        }

        // 先改 WS_CHILD 再 SetParent，顺序反了样式/坐标不会生效（探针实测）。
        NativeMethods.SetParent(handle, parent);
        _desktopInsertAfter = insertAfter;
        var actualParent = NativeMethods.GetAncestor(handle, GaParent);

        // 只铺自己那块屏：歌词画布按窗口尺寸布局，跨屏铺会落到屏幕缝隙里。
        var width = _boundsWidth;
        var height = _boundsHeight;

        // SetParent 之后坐标是父客户区坐标：屏左上角要减去 Progman 客户区原点（多屏时常为负）。
        var origin = new NativeMethods.Point { X = 0, Y = 0 };
        if (!NativeMethods.ClientToScreen(parent, ref origin))
        {
            origin.X = 0;
            origin.Y = 0;
        }

        var placed = NativeMethods.SetWindowPos(
            handle,
            insertAfter,
            _boundsX - origin.X,
            _boundsY - origin.Y,
            width,
            height,
            SwpNoActivate | SwpFrameChanged | SwpShowWindow);

        StartHitTestTimer();

        HostLog.Info(
            $"[bgLyrics] attached to desktop screen={_screenKey} parent={parent} insertAfter={insertAfter} actualParent={actualParent} styleChanged={appliedStyles} {width}x{height} at {_boundsX - origin.X},{_boundsY - origin.Y} placed={placed}");
    }

    /// <summary>
    /// 桌面层平时整窗点击穿透；只有鼠标进入底部控制条时临时放开，
    /// 让播放/暂停、进度条能点，桌面其它区域仍然透传给图标。
    /// </summary>
    private void StartHitTestTimer()
    {
        if (_hitTestTimer is not null)
        {
            return;
        }

        _hitTestTimer = new System.Windows.Threading.DispatcherTimer
        {
            Interval = TimeSpan.FromMilliseconds(60),
        };
        _hitTestTimer.Tick += (_, _) => UpdateControlZone();
        _hitTestTimer.Start();
    }

    private void UpdateControlZone()
    {
        var handle = new WindowInteropHelper(this).Handle;
        if (handle == IntPtr.Zero || _disposed)
        {
            return;
        }

        if (!NativeMethods.GetCursorPos(out var screenPoint))
        {
            return;
        }

        // GetCursorPos 与 ScreenToClient 都是物理像素；不要混用 WPF 的 DIP 坐标。
        if (!NativeMethods.ScreenToClient(handle, ref screenPoint))
        {
            return;
        }

        if (!NativeMethods.GetClientRect(handle, out var client))
        {
            return;
        }

        var width = Math.Max(1, client.Right - client.Left);
        var height = Math.Max(1, client.Bottom - client.Top);
        var nx = screenPoint.X / (double)width;
        var ny = screenPoint.Y / (double)height;
        var hot = false;
        foreach (var rect in _hitRects)
        {
            if (nx >= rect.Left && nx <= rect.Right && ny >= rect.Top && ny <= rect.Bottom)
            {
                hot = true;
                break;
            }
        }
        SetControlZoneHot(hot);
    }

    private void SetControlZoneHot(bool hot)
    {
        if (_controlZoneHot == hot)
        {
            return;
        }

        var handle = new WindowInteropHelper(this).Handle;
        if (handle == IntPtr.Zero)
        {
            return;
        }

        var exStyle = NativeMethods.GetWindowLongPtr(handle, GwlExStyle).ToInt64();
        var next = hot ? exStyle & ~WsExTransparent : exStyle | WsExTransparent;
        if (next != exStyle)
        {
            NativeMethods.SetWindowLongPtr(handle, GwlExStyle, new IntPtr(next));
            // SetWindowLong 改的是缓存样式，命中测试要等一次 FRAMECHANGED 才刷新。
            // 只去掉 WS_EX_TRANSPARENT 还不够：整窗仍在 SHELLDLL_DefView 下方，点击会先被桌面图标层截走。
            // 进按钮时临时提到 DefView 上方，离开后插回原来的下方；NOACTIVATE 保证不抢焦点。
            NativeMethods.SetWindowPos(
                handle,
                hot ? IntPtr.Zero : _desktopInsertAfter,
                0,
                0,
                0,
                0,
                SwpNoMove | SwpNoSize | SwpNoActivate | SwpFrameChanged);
        }

        HostLog.Info($"[bgLyrics] control zone {(hot ? "interactive" : "click-through")}");
        _controlZoneHot = hot;
    }

    private static bool ApplyOverlayStyles(IntPtr handle)
    {
        var style = NativeMethods.GetWindowLongPtr(handle, GwlStyle).ToInt64();
        var newStyle = (style & ~(WsPopup | WsCaption | WsThickFrame)) | WsChild | WsVisible;
        var exStyle = NativeMethods.GetWindowLongPtr(handle, GwlExStyle).ToInt64();
        var newExStyle = exStyle | WsExNoActivate | WsExTransparent | WsExToolWindow;
        if (newStyle == style && newExStyle == exStyle)
        {
            return false;
        }

        NativeMethods.SetWindowLongPtr(handle, GwlStyle, new IntPtr(newStyle));
        NativeMethods.SetWindowLongPtr(handle, GwlExStyle, new IntPtr(newExStyle));
        return true;
    }

    private void PlaceOnTargetScreen(IntPtr handle)
    {
        NativeMethods.SetWindowPos(
            handle,
            IntPtr.Zero,
            _boundsX,
            _boundsY,
            _boundsWidth,
            _boundsHeight,
            SwpNoActivate | SwpShowWindow | SwpFrameChanged);
        HostLog.Info($"[bgLyrics] plain window placed screen={_screenKey} at {_boundsX},{_boundsY} {_boundsWidth}x{_boundsHeight}");
    }

    /// <summary>
    /// 找桌面层宿主：优先「Progman 下的 SHELLDLL_DefView」，把窗口插到它正下方；
    /// 旧版 Windows 上 DefView 挂在 WorkerW 下时，退而使用 WorkerW 经典路径。
    /// </summary>
    private static (IntPtr Parent, IntPtr InsertAfter) FindDesktopHost()
    {
        var progman = NativeMethods.FindWindow("Progman", null);
        if (progman != IntPtr.Zero)
        {
            // 0x052C 让 Explorer 在 Wallpaper 下生出一个 WorkerW；本机没有效果，调用无害。
            NativeMethods.SendMessageTimeout(progman, WmSpawnWorkerW, IntPtr.Zero, IntPtr.Zero, SmtoNormal, 1000, out _);

            var defViewUnderProgman = NativeMethods.FindWindowEx(progman, IntPtr.Zero, "SHELLDLL_DefView", null);
            if (defViewUnderProgman != IntPtr.Zero)
            {
                return (progman, defViewUnderProgman);
            }
        }

        var defViewHost = IntPtr.Zero;
        var defView = IntPtr.Zero;
        NativeMethods.EnumWindows((hwnd, _) =>
        {
            var view = NativeMethods.FindWindowEx(hwnd, IntPtr.Zero, "SHELLDLL_DefView", null);
            if (view != IntPtr.Zero)
            {
                defViewHost = hwnd;
                defView = view;
                return false;
            }

            return true;
        }, IntPtr.Zero);

        if (defViewHost != IntPtr.Zero)
        {
            // 经典做法：图标层宿主之后的同辈 WorkerW 才是壁纸层。
            var worker = NativeMethods.FindWindowEx(IntPtr.Zero, defViewHost, "WorkerW", null);
            if (worker != IntPtr.Zero)
            {
                return (worker, IntPtr.Zero);
            }

            return (defViewHost, defView);
        }

        return (IntPtr.Zero, IntPtr.Zero);
    }

    private static bool TryDouble(JsonElement element, string name, out double value)
    {
        value = 0;
        return element.TryGetProperty(name, out var property)
            && property.ValueKind == JsonValueKind.Number
            && property.TryGetDouble(out value);
    }

    private void OnWebMessageReceived(object? sender, CoreWebView2WebMessageReceivedEventArgs e)
    {
        // 第二个 WebView 的消息入口与主通道对齐：大小/来源/协议版本先校验，坏消息只记日志不抛（B08）。
        if (string.IsNullOrEmpty(e.WebMessageAsJson))
        {
            return;
        }

        if (e.WebMessageAsJson.Length > MaxMessageChars)
        {
            HostLog.Warn($"[bgLyrics] message rejected: too large ({e.WebMessageAsJson.Length} chars)");
            return;
        }

        if (!IsTrustedSource(e.Source))
        {
            HostLog.Warn($"[bgLyrics] message rejected: untrusted source={e.Source}");
            return;
        }

        try
        {
            using var document = JsonDocument.Parse(e.WebMessageAsJson);
            var root = document.RootElement;
            if (root.ValueKind != JsonValueKind.Object)
            {
                HostLog.Warn("[bgLyrics] message ignored: root is not an object");
                return;
            }

            if (!root.TryGetProperty("v", out var versionElement) ||
                versionElement.ValueKind != JsonValueKind.Number ||
                !versionElement.TryGetInt32(out var version) ||
                version != 1)
            {
                HostLog.Warn("[bgLyrics] message ignored: unsupported protocol version");
                return;
            }

            var type = root.TryGetProperty("type", out var typeElement) && typeElement.ValueKind == JsonValueKind.String
                ? typeElement.GetString()
                : null;
            if (type == "ready")
            {
                // 页面报到第一帧：现在才把窗口从屏幕外搬进桌面层。
                AttachIfPending();
                PostSnapshot();
                // 场景页的 initOnline 在 ready 之前就已注册监听；把最近一次端点补发一次（B04）。
                if (_onlineJson is not null)
                {
                    PostJson(_onlineJson);
                }

                if (_wallpaperJson is not null)
                {
                    PostJson(_wallpaperJson);
                }

                if (_mediaJson is not null)
                {
                    PostJson(_mediaJson);
                }

                return;
            }

            if (type == "pluginRuntime" && root.TryGetProperty("action", out var pluginAction)
                && pluginAction.ValueKind == JsonValueKind.String && pluginAction.GetString() == "list")
            {
                LyricEffectsRequested?.Invoke();
                return;
            }

            if (type == "settings")
            {
                var action = root.TryGetProperty("action", out var actionElement) && actionElement.ValueKind == JsonValueKind.String
                    ? actionElement.GetString()
                    : null;
                if (action == "request" || action == "patch")
                {
                    if (action == "patch" && root.TryGetProperty("patch", out var patch) && patch.ValueKind == JsonValueKind.Object)
                    {
                        _settings.Patch(patch);
                    }

                    PostSnapshot();
                }
                else if (action == "reset")
                {
                    // 场景页恢复默认：清掉缓存的在线端点，再重置设置。Reset 会触发宿主
                    // 按默认值重新应用背景歌词开关（默认关闭 → 本窗随关闭收尾，P3-14）。
                    _onlineJson = null;
                    _settings.Reset();
                    if (!_disposed)
                    {
                        PostSnapshot();
                    }

                    HostLog.Info("[bgLyrics] settings reset by scene");
                }

                return;
            }

            if (type == "playbackCommand")
            {
                var action = root.TryGetProperty("action", out var actionElement) && actionElement.ValueKind == JsonValueKind.String
                    ? actionElement.GetString()
                    : null;
                if (!string.IsNullOrEmpty(action))
                {
                    double? positionMs = TryDouble(root, "positionMs", out var ms) ? ms : null;
                    int? queueIndex = TryDouble(root, "index", out var idx) ? (int)Math.Round(idx) : null;
                    double? volume = TryDouble(root, "volume", out var vol) ? vol : null;
                    PlaybackCommandRequested?.Invoke(action, positionMs, queueIndex, volume);
                }
                return;
            }

            if (type == "uiCommand")
            {
                var action = root.TryGetProperty("action", out var actionElement) && actionElement.ValueKind == JsonValueKind.String
                    ? actionElement.GetString()
                    : null;
                if (!string.IsNullOrEmpty(action))
                {
                    UiCommandRequested?.Invoke(action);
                }
                return;
            }

            if (type == "hitRects")
            {
                // 页面把 AM 按钮的实际位置按 0..1 归一化报上来；大屏下 AM 舞台不贴窗口底，
                // 固定比例控制区会完全错位，必须用真实矩形。
                _hitRects.Clear();
                if (root.TryGetProperty("rects", out var rectsElement) && rectsElement.ValueKind == JsonValueKind.Array)
                {
                    foreach (var item in rectsElement.EnumerateArray())
                    {
                        if (item.ValueKind != JsonValueKind.Object) continue;
                        if (!TryDouble(item, "x", out var x) || !TryDouble(item, "y", out var y) ||
                            !TryDouble(item, "w", out var w) || !TryDouble(item, "h", out var h))
                        {
                            continue;
                        }
                        _hitRects.Add(new Rect(
                            Math.Clamp(x, 0, 1),
                            Math.Clamp(y, 0, 1),
                            Math.Max(0.001, Math.Min(w, 1)),
                            Math.Max(0.001, Math.Min(h, 1))));
                    }
                }
                // 樱花舞台：改成整屏拖动，窗口不再上浮到图标层上方。
                return;
            }

            if (type == "log")
            {
                var level = root.TryGetProperty("level", out var levelElement) && levelElement.ValueKind == JsonValueKind.String
                    ? levelElement.GetString()
                    : "info";
                var message = root.TryGetProperty("message", out var messageElement) && messageElement.ValueKind == JsonValueKind.String
                    ? messageElement.GetString()
                    : string.Empty;
                HostLog.Info($"[bgLyrics:web] {level}: {message}");
                return;
            }

            HostLog.Warn($"[bgLyrics] message ignored: unknown type={type ?? "(null)"}");
        }
        catch (Exception exception)
        {
            HostLog.Warn($"[bgLyrics] message ignored: {exception.Message}");
        }
    }

    // 场景页与主页面走同一个来源（虚拟域名或 dev URL）；空 source 与主通道一致按不可信拒绝（B18）。
    private bool IsTrustedSource(string? source)
    {
        if (string.IsNullOrEmpty(source))
        {
            return false;
        }

        try
        {
            var sourceUri = new Uri(source, UriKind.Absolute);
            var pageUri = new Uri(_plan.NavigationUrl, UriKind.Absolute);
            return string.Equals(sourceUri.Scheme, pageUri.Scheme, StringComparison.OrdinalIgnoreCase)
                && string.Equals(sourceUri.Host, pageUri.Host, StringComparison.OrdinalIgnoreCase)
                && sourceUri.Port == pageUri.Port;
        }
        catch
        {
            return false;
        }
    }

    private void PostSnapshot()
    {
        PostJson(_settings.CreateSnapshotJson());
    }

    /// <summary>主页面收到的 online 端点转给场景；ready 前到达的会缓存，ready 时补发（B04）。</summary>
    internal void PostOnlineInfo(string? json)
    {
        if (string.IsNullOrEmpty(json))
        {
            return;
        }

        _onlineJson = json;
        PostJson(json);
    }

    /// <summary>
    /// 把「动态壁纸」这一层的状态转给场景页：场景自己把壁纸铺在歌词下面，
    /// 窗口保持不透明（layered 窗口里 WebView2 子窗口不参与合成）。
    /// ready 之前到达的先缓存，ready 时补发。
    /// </summary>
    internal void PostWallpaperState(string? json)
    {
        if (string.IsNullOrEmpty(json))
        {
            return;
        }

        _wallpaperJson = json;
        PostJson(json);
    }

    /// <summary>媒体快照单独缓存：ready 时补发，背景页才有话语队列和 AM 频谱。</summary>
    internal void PostMediaJson(string json)
    {
        _mediaJson = json;
        PostJson(json);
    }

    internal void PostJson(string json)
    {
        if (_disposed)
        {
            return;
        }

        try
        {
            // CoreWebView2 的 getter 本身也可能在 controller 失效时抛 COM 异常（Explorer 重启后）。
            var core = Browser.CoreWebView2;
            if (core is null)
            {
                return;
            }

            core.PostWebMessageAsJson(json);
        }
        catch (Exception exception)
        {
            HostLog.Warn($"[bgLyrics] post failed: {exception.Message}");
        }
    }

    private void OnClosed(object? sender, EventArgs e)
    {
        _disposed = true;
        _pendingAttach = false;
        if (_hitTestTimer is not null)
        {
            _hitTestTimer.Stop();
            _hitTestTimer = null;
        }
        if (_attachFallback is not null)
        {
            _attachFallback.Stop();
            _attachFallback = null;
        }

        DisposeBrowser();
    }

    /// <summary>
    /// 主动释放 WebView2，并在 HWND 已被外部销毁（Explorer 重启会连带销毁子窗口）时抑制
    /// HwndHost 的终结器：它会在终结器线程里调用 CoreWebView2Controller.get_CoreWebView2()，
    /// COM controller 已失效时抛 InvalidCastException，直接终结整个进程（见 host.log
    /// unhandled.appdomain 的 HwndHost.Finalize 栈）。
    /// </summary>
    internal void DisposeBrowser()
    {
        if (_browserDisposed)
        {
            return;
        }

        _browserDisposed = true;
        try
        {
            Browser.Dispose();
        }
        catch (Exception exception)
        {
            HostLog.Warn($"[bgLyrics] browser dispose failed: {exception.Message}");
        }

        try
        {
            GC.SuppressFinalize(Browser);
        }
        catch (Exception exception)
        {
            HostLog.Warn($"[bgLyrics] browser finalizer suppress failed: {exception.Message}");
        }
    }
}
