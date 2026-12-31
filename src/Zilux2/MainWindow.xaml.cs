using System.Runtime.InteropServices;
using System.Text.Json;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Interop;
using System.Windows.Media;
using System.Windows.Media.Animation;
using System.Windows.Threading;
using Microsoft.Win32;
using Zilux2.AirPlay;
using Zilux2.Audio;
using Zilux2.Hotkeys;
using Zilux2.Interop;
using Zilux2.Media;
using Zilux2.Settings;

namespace Zilux2;

public partial class MainWindow : Window
{
    // 页面满窗铺满整个客户区：窗口四周不再留 WPF 主题色描边（用户看到的「框」就是那 6px
    // 主题底色）。边缘/四角的缩放改由注入页面的 5px pointerdown 热区触发 {type:'resize'}
    // （见 WebViewHost.EdgeResizeScript / MainWindow.BeginResize）；WindowChrome 的 6px
    // ResizeBorderThickness 只留给 WPF 自己绘制的错误面板。
    // 无边框窗口的圆角：Win11 交给 DWM（DWMWCP_ROUND），Win10 回退到 SetWindowRgn。
    private const double WindowCornerRadiusDip = 8;

    // How much of the window must stay reachable on the monitor work area while the user drags
    // it around. Without this the page-driven drag can push the title bar off screen and there is
    // no visible handle left to pull the window back.
    private const double MinVisibleWidthDip = 200;
    private const double TitleBarVisibleHeightDip = 56;

    private readonly WebContentPlan _plan;
    private readonly SettingsService? _settings;
    private readonly AudioFeatureService? _audio;
    private readonly MediaSessionService? _media;
    private readonly AirPlayService? _airplay;
    private WebViewHost? _host;
    private SystemAudioOsdWindow? _systemAudioOsd;
    private VolumeKeyHookService? _volumeKeyHook;
    private DispatcherTimer? _mixerRefresh;
    private DispatcherTimer? _osdFullscreenWatch;
    private OsdSettings _osdSettings = new();
    private bool _osdFullscreenSuppressed;
    // 桌面胶囊（OSD）现已插件化：只有 desktop.capsule 贡献的插件已安装启用时才真正生效。
    private bool _capsulePluginAvailable;
    // 功能插件启停缓存：投送 / 手机遥控；参与「安装才出现、停用即收起」的宿主侧门禁与收尾。
    private bool _airPlayFeatureAvailable;
    private bool _remoteFeatureAvailable;
    private bool _osdEffectiveEnabled;
    private string _osdLyricLine = string.Empty;
    private string _lastTrackKey = string.Empty;

    // 动态壁纸 v2：软件内画布挂在 RootGrid 最底层，WebView2 透明后透出来。
    private Zilux2.Wallpaper.WallpaperHost? _wallpaperHost;
    private string? _wallpaperPluginId;
    private string? _wallpaperPluginVersion;
    private string? _wallpaperPluginDirectory;

    // 最近一次曲目 + 已经弹过胶囊的那一首（key 相同就不再弹）：前台切歌先记下，最小化时补弹。
    private Zilux2.Media.MediaState? _lastMediaState;
    private string? _lastShownKey;
    // 上一次弹的是不是「过渡中」形态：过渡收尾的同一首不再重复弹胶囊。
    private bool _lastShownAsTransition;
    private DispatcherTimer? _systemAudioWatch;
    private DispatcherTimer? _colorScheduleWatch;
    private SystemAudioOutputDevice? _lastSystemAudioDevice;
    private string? _lastSystemAudioDeviceId;
    private IntPtr _hwnd;
    private long _dragGeneration;
    private bool _dragPending;

    // 窗口动画全部走页面侧（web/src/ui/windowMotion.ts），没有开关：
    // - 最大化：页面盖一层纯色 → 窗口瞬间最大化 → 纯色淡出（内容已经是最大化后的版面）；
    // - 还原：纯色 → 窗口瞬间还原 → 蒙版从左往右切掉；
    // - 最小化 / 关闭到托盘：整页向下折叠，折完再真正最小化/停车。
    // 不再用窗口截图缩放：整屏位图每帧重采样，实测卡（维护者反馈「卡的一批」）。
    private DispatcherTimer? _windowAnim;
    private EventHandler? _windowAnimRendering;
    private long _windowAnimGeneration;
    private bool _suppressClamp;
    // 真·全屏：窗口本身（不是网页元素）铺满当前显示器整块物理区域，并临时置顶盖住任务栏。
    private bool _fullscreen;
    private bool _restoringFullscreen;
    private WindowState _fullscreenSavedState = WindowState.Normal;
    private bool _fullscreenSavedTopmost;
    private double _fullscreenSavedMinWidth;
    private double _fullscreenSavedMinHeight = 700;
    private double _fullscreenSavedMaxWidth = double.PositiveInfinity;
    private double _fullscreenSavedMaxHeight = double.PositiveInfinity;
    private NativeMethods.Rect _fullscreenRestoreRect;
    private bool _fullscreenHasRestoreRect;
    internal bool IsFullscreen => _fullscreen;
    private NativeMethods.Rect _restoreRect;
    private bool _hasRestoreRect;

    // 迷你播放器模式（契约 docs/zilux2-host-contract.md §15）：进入前保存原窗口状态，退出时精确还原。
    private const double MiniDefaultWidthDip = 420;
    private const double MiniDefaultHeightDip = 120;
    // 尺寸预设：compact=360×100、standard=420×120、wide=520×150（设置页可选，宿主按 appearance.miniSize 兜底）。
    private const double MiniCompactWidthDip = 360;
    private const double MiniCompactHeightDip = 100;
    private const double MiniWideWidthDip = 520;
    private const double MiniWideHeightDip = 150;
    // 迷你小窗的方形形态（点封面展开）：边长按苹果的 352 走，右下角锚点不动。
    private const double MiniCoverSizeDip = 352;
    private bool _miniCoverExpanded;
    private const double MiniMinWidthDip = 360;
    private const double MiniMinHeightDip = 100;
    private const double MiniScreenMarginDip = 12;
    // 迷你小窗的窗口圆角：无边框窗口本身是直角的，进迷你态后用 SetWindowRgn 把窗口裁剪成圆角
    // （页面此时是满窗卡片，所以圆角直接就是卡片轮廓）；退出时恢复直角。
    private const double MiniCornerRadiusDip = 16;
    // 进出迷你播放器的窗口补间：与页面过渡态（.is-mini-entering/.is-mini-exiting）同时段，
    // 让窗口本身平滑收缩/长回去，而不是一帧跳变（反馈动画生硬）。
    private const int MiniEnterAnimationMs = 320;
    private const int MiniExitAnimationMs = 380;
    private bool _miniMode;
    private bool _miniAnimating;
    private WindowState _miniSavedWindowState = WindowState.Normal;
    private NativeMethods.Rect _miniRestoreRect;
    private bool _miniHasRestoreRect;
    private NativeMethods.Rect _miniSavedRestoreRect;
    private bool _miniSavedHasRestoreRect;
    private bool _miniSavedTopmost;
    private double _miniSavedMinWidth = 1100;
    private double _miniSavedMinHeight = 700;

    // 后台常驻：关闭窗口只隐藏到托盘，进程继续跑（听歌/下载/热键）；只有托盘「退出」或更新安装
    // 才真正退出。
    private bool _isHiddenToTray;
    private double _parkedLeft;
    private double _parkedTop;
    private bool _isExiting;
    private bool _closePending;

    // 启动/托盘恢复的「先隐藏、有内容再淡入」：WebView2 初始化 + 首帧大约要 1~3 秒，
    // 直接 Show 会先露出空白的主题底色窗壳。窗口先以 Opacity=0 显示（WebView2 需要已加载
    // 才能初始化），首个页面 ready / 导航完成后再淡入；12 秒兜底避免页面异常时窗口一直不出现。
    private bool _startupRevealed;
    private DispatcherTimer? _revealTimer;

    private WelcomeView CreateWelcomeView()
    {
        var dark = _settings?.IsAppDarkNow() ?? AppearanceSettings.IsColorModeDark(AppearanceSettings.ColorModeSystem);
        return new WelcomeView(DateTime.Now.Hour, _settings?.SplashTitle, _settings?.SplashSubtitle, dark,
            _settings?.ReduceMotion == true);
    }

    private WelcomeView? _welcome;

    private void ShowStartupOverlay()
    {
        if (_startupRevealed || !IsVisible) return;
        if (_settings?.SplashEnabled == false)
        {
            StartupVeil.Visibility = Visibility.Collapsed;
            return;
        }
        var welcome = CreateWelcomeView();
        _welcome = welcome;
        StartupVeil.Background = welcome.Paper;
        StartupVeil.Children.Add(welcome);
    }

    // WebView2 是独立的 HWND，预览放在主窗口拥有的临时窗口中，避免遮挡和页面重载。
    private Window? _splashPreview;

    internal void PreviewSplash()
    {
        if (!_startupRevealed || _splashPreview is not null || !IsVisible) return;
        var welcome = CreateWelcomeView();
        var preview = new Window
        {
            Owner = this, Title = "欢迎页预览", ShowInTaskbar = false,
            WindowStartupLocation = WindowStartupLocation.CenterOwner,
            WindowStyle = WindowStyle.None, ResizeMode = ResizeMode.NoResize,
            Width = Math.Min(900, ActualWidth), Height = Math.Min(510, ActualHeight),
            Background = welcome.Paper, Content = welcome,
        };
        var timer = new DispatcherTimer { Interval = TimeSpan.FromSeconds(3.2) };
        timer.Tick += (_, _) => preview.Close();
        preview.PreviewKeyDown += (_, e) =>
        {
            if (e.Key == System.Windows.Input.Key.Escape) preview.Close();
        };
        // 打字还没结束时点击先定格到完成稿，方便看清最终排版；已落定再点才关闭。
        preview.MouseLeftButtonDown += (_, _) =>
        {
            if (welcome.IsSettled) preview.Close();
            else welcome.FastForward();
        };
        preview.Closed += (_, _) =>
        {
            timer.Stop();
            welcome.FastForward();
            _splashPreview = null;
        };
        _splashPreview = preview;
        preview.Show();
        timer.Start();
    }

    private WindowState _lastWindowState = WindowState.Normal;
    private readonly List<int> _registeredHotkeys = new();

    // 全局热键：配置来自 settings.shortcuts（字符串解析见 HotkeyBinding，默认值/候选链见
    // HotkeyCatalog）。_lastAppliedShortcuts 记录每个动作上一次注册成功的组合，用于非法配置时
    // 保留可用注册；_shortcutItems/_shortcutStateJson 是回推页面的生效状态。
    private readonly Dictionary<string, HotkeyBinding> _lastAppliedShortcuts = new(StringComparer.Ordinal);
    private readonly Dictionary<string, HotkeyBinding> _activeShortcutBindings = new(StringComparer.Ordinal);
    private readonly List<ShortcutItemState> _shortcutItems = new();
    private string? _shortcutStateJson;
    private bool _shortcutsEnabled = true;
    private bool _alwaysHandleMediaKeys = true;

    // 系统媒体键接管：别的程序用 RegisterHotKey 抢注媒体键后，本机 SMTC 收不到 ButtonPressed，
    // 由底层键盘钩子兜底（详见 MediaKeyHookService）；是否接管由 shortcuts.alwaysHandleMediaKeys
    // 决定，关闭后退回「媒体键跟着当前播放器走」的原生行为。
    private MediaKeyHookService? _mediaKeyHook;

    // 全局热键的底层钩子兜底（详见 GlobalHotkeyHookService）：RegisterHotKey 在组合被抢占或
    // 前台是管理员窗口时会失效，钩子仍能看到物理按键。两条通路各记一份触发时间，只做跨通路去重。
    private GlobalHotkeyHookService? _hotkeyHook;
    private int _hotkeyHookAttempts;
    private readonly Dictionary<string, int> _lastHookFireTicks = new(StringComparer.Ordinal);
    private readonly Dictionary<string, int> _lastRegisteredFireTicks = new(StringComparer.Ordinal);
    // 鼠标侧键前进/后退（WH_MOUSE_LL）：Chromium 会把侧键当浏览器历史，这里先截下来交给页面。
    private MouseNavigationHookService? _mouseNavHook;

    internal MainWindow(
        WebContentPlan plan,
        SettingsService? settings,
        AudioFeatureService? audio,
        MediaSessionService? media = null,
        AirPlayService? airplay = null)
    {
        _plan = plan;
        _settings = settings;
        _audio = audio;
        _media = media;
        _airplay = airplay;
        if (_settings is not null)
        {
            // 设置面板 patch/reset 改到 shortcuts 段时重新注册全局热键（回调在 UI 线程附近，
            // OnShortcutsChanged 内部再做一次 Dispatcher 兜底）。
            _settings.ShortcutsChanged += OnShortcutsChanged;
            _settings.OsdChanged += OnOsdSettingsChanged;
            _settings.AppearanceChanged += OnAppearanceSettingsChanged;
            _settings.LiveLyricsChanged += OnLiveLyricsSettingsChanged;
        }

        InitializeComponent();
        ApplyInitialWindowTheme();
        SourceInitialized += OnSourceInitialized;
        Loaded += OnLoaded;
        StateChanged += OnStateChanged;
        SizeChanged += OnWindowSizeChanged;
        Closing += OnClosing;
        Closed += OnClosed;
    }

    public bool IsMaximized => WindowState == WindowState.Maximized;

    /// <summary>首帧前把 WPF 窗口底色与启动遮罩一并切到当前明暗，避免深色模式下闪白。</summary>
    private void ApplyInitialWindowTheme()
    {
        var dark = _settings?.IsAppDarkNow()
            ?? AppearanceSettings.IsColorModeDark(AppearanceSettings.ColorModeSystem);
        var background = SolidBrush(dark ? "#08090C" : "#FFFFFF");
        Background = background;
        RootGrid.Background = background;
        StartupVeil.Background = background;
    }

    private static SolidColorBrush SolidBrush(string hex)
    {
        var brush = new SolidColorBrush((Color)ColorConverter.ConvertFromString(hex)!);
        brush.Freeze();
        return brush;
    }

    private static bool IsWindows11 => OperatingSystem.IsWindowsVersionAtLeast(10, 0, 22000);

    // The SMTC session is window scoped, so the host needs the native handle once it is created.
    internal IntPtr Handle => _hwnd;

    private void OnSourceInitialized(object? sender, EventArgs e)
    {
        _hwnd = new WindowInteropHelper(this).Handle;
        HwndSource.FromHwnd(_hwnd)?.AddHook(WndProc);
        ApplyWindowCornerPreference();
        ApplyWindowCornerRegion();
        EnsureCaptionStyle();
        // Explorer 重启后 Progman/WorkerW 会重建，桌面背景歌词窗口会被连带销毁；
        // 任务栏重建时会广播 TaskbarCreated，收到后重新挂一层。
        _taskbarCreatedMessage = NativeMethods.RegisterWindowMessage("TaskbarCreated");
        StartHotkeyHook();
        // WH_MOUSE_LL 会让全系统每个鼠标事件都绕行本进程的钩子线程；
        // 推荐式卡片多时这个线程被拖慢，表现就是整机鼠标拖不动。
        // 侧键导航改由页面内 auxclick 处理，见 web/src/ui/app.ts。
        // StartMouseNavigationHook();
        ApplyShortcutSettings("startup");
        InstallMediaKeyHook();
        ApplyOsdSettings("startup");
    }

    /// <summary>
    /// 把 WS_CAPTION 补回窗口样式。
    ///
    /// WindowChrome 为了让页面接管标题栏，会把窗口的 WS_CAPTION 摘掉；窗口一旦没有标题栏语义，
    /// Windows 就不再给它播最小化 / 最大化 / 还原的系统动画（实测：补回 WS_CAPTION 后立刻恢复
    /// DWM 补间，有 3–4 帧中间态；不补时是一帧瞬切）。这里在句柄建好后补回去——WindowChrome 的
    /// WM_NCCALCSIZE 仍把客户区铺满整窗，所以视觉上还是无边框，系统只是重新把它当普通窗口对待
    /// （系统动画、贴边、Alt+Tab 缩略图都回来）。
    /// </summary>
    private void EnsureCaptionStyle()
    {
        if (_hwnd == IntPtr.Zero)
        {
            return;
        }

        var style = NativeMethods.GetWindowLong(_hwnd, NativeMethods.GwlStyle);
        if ((style & NativeMethods.WsCaption) == NativeMethods.WsCaption)
        {
            return;
        }

        NativeMethods.SetWindowLong(_hwnd, NativeMethods.GwlStyle, style | NativeMethods.WsCaption);
        NativeMethods.SetWindowPos(
            _hwnd,
            IntPtr.Zero,
            0,
            0,
            0,
            0,
            NativeMethods.SwpNoMove | NativeMethods.SwpNoSize | NativeMethods.SwpNoZOrder | NativeMethods.SwpFrameChanged);
        HostLog.Info("window.style caption");
    }

    /// <summary>
    /// Win11：让 DWM 画窗口圆角
    /// <summary>
    /// Win11：让 DWM 画窗口圆角（DWMWCP_ROUND），并用 DWMWA_BORDER_COLOR=COLOR_NONE 去掉
    /// 系统给无边框窗口补的那条 1px 边框。失败不致命（只是保持直角），Win10 直接跳过。
    /// </summary>
    private void ApplyWindowCornerPreference()
    {
        if (_hwnd == IntPtr.Zero || !IsWindows11)
        {
            return;
        }

        try
        {
            var preference = _fullscreen ? NativeMethods.DwmWindowCornerDoNotRound : NativeMethods.DwmWindowCornerRound;
            var result = NativeMethods.DwmSetWindowAttribute(
                _hwnd, NativeMethods.DwmWindowCornerPreference, ref preference, sizeof(int));
            if (result != 0)
            {
                HostLog.Warn($"window.corner dwm failed hr=0x{result:X8}");
            }

            var border = NativeMethods.DwmColorNone;
            NativeMethods.DwmSetWindowAttribute(
                _hwnd, NativeMethods.DwmWindowBorderColor, ref border, sizeof(int));
            HostLog.Info("window.corner dwm round");
        }
        catch (Exception exception)
        {
            HostLog.Warn($"window.corner dwm unavailable: {exception.Message}");
        }
    }

    /// <summary>
    /// Win10 回退：SetWindowRgn + CreateRoundRectRgn 把窗口裁成圆角矩形。半径按窗口所在
    /// 显示器的物理 DPI 换算；最大化/最小化/迷你态交给系统或迷你态自己的区域，这里清空。
    /// Win11 由 DWM 处理，不走这里。
    /// 注意：SetWindowRgn 是硬裁剪，边缘会有锯齿、也会失去 DWM 给无边框窗口的阴影——这是
    /// Win10 没有 DWMWCP_ROUND 的固有取舍；半径取 8 DIP 对齐 Win11 DWM 默认，保证两平台观感接近。
    /// </summary>
    private void ApplyWindowCornerRegion()
    {
        if (_hwnd == IntPtr.Zero || IsWindows11)
        {
            return;
        }

        try
        {
            if (WindowState != WindowState.Normal || _miniMode || _miniAnimating || _fullscreen)
            {
                NativeMethods.SetWindowRgn(_hwnd, IntPtr.Zero, true);
                return;
            }

            if (!NativeMethods.GetWindowRect(_hwnd, out var rect))
            {
                return;
            }

            var width = rect.Right - rect.Left;
            var height = rect.Bottom - rect.Top;
            if (width <= 0 || height <= 0)
            {
                return;
            }

            var dpi = NativeMethods.GetDpiForWindow(_hwnd);
            var scale = dpi >= 48 ? dpi / 96.0 : 1.0;
            var radius = Math.Max(2, (int)Math.Round(WindowCornerRadiusDip * scale));
            var region = NativeMethods.CreateRoundRectRgn(0, 0, width + 1, height + 1, radius * 2, radius * 2);
            if (region == IntPtr.Zero)
            {
                return;
            }

            NativeMethods.SetWindowRgn(_hwnd, region, true);
        }
        catch (Exception exception)
        {
            HostLog.Warn($"window.corner region failed: {exception.Message}");
        }
    }

    /// <summary>
    /// 页面首帧/导航完成前窗口保持可见，但盖着纯色 StartupVeil；内容就绪后淡出遮罩。
    /// 12 秒兜底，避免页面异常时遮罩一直不消失（错误面板会自己提前揭示）。
    /// </summary>
    private void StartStartupRevealWatchdog()
    {
        if (_startupRevealed)
        {
            return;
        }

        _revealTimer = new DispatcherTimer(DispatcherPriority.Background)
        {
            Interval = TimeSpan.FromSeconds(12),
        };
        _revealTimer.Tick += (_, _) =>
        {
            HostLog.Warn("window.reveal fallback: content was not ready in time");
            RevealWindow("startup-fallback");
        };
        _revealTimer.Start();
    }

    private void OnHostFirstContentReady()
    {
        // 页面已经渲染出首帧：让 WPF 走完这一轮布局/呈现再揭示，别闪一帧空白。
        Dispatcher.BeginInvoke(DispatcherPriority.Loaded, new Action(() =>
        {
            RevealWindow("first-content");
            // 壁纸可能早于页面就绪启动，这里补推一次可见性，避免页面不知道要透明。
            OnWallpaperStateChanged();
        }));
    }

    private void RevealWindow(string reason)
    {
        _revealTimer?.Stop();
        _revealTimer = null;
        if (_startupRevealed)
        {
            return;
        }

        _startupRevealed = true;
        // 页面已就绪：欢迎页若还在打字就定格到完成稿，再让整层（纸面 + 完成稿）淡出。
        _welcome?.FastForward();
        _welcome = null;
        StartupVeil.IsHitTestVisible = false;
        if (ErrorPanel.Visibility != Visibility.Visible)
        {
            Browser.Visibility = Visibility.Visible;
            // WebView2 在启动时从 Hidden 切成 Visible，内部的渲染表面偶尔会沿用错误的
            // 初始尺寸（表现为整窗 1600×960，页面却按 360px 左右的窄屏排版、右侧留黑）。
            // 可见后立刻做一次与全屏/托盘恢复相同的 1px 尺寸抖动，强制子 HWND 重新布局；
            // 不依赖用户按全屏或最小化来“碰巧”修好。
            Dispatcher.BeginInvoke(DispatcherPriority.Loaded, new Action(() => _host?.RefreshSurface()));
        }

        HostLog.Info($"window.reveal reason={reason} veil=out");
        var veilDone = false;
        // 动画完成回调之外再加一个兜底：动画被系统/宿主取消时也要把遮罩收干净。
        var veilFallback = new DispatcherTimer(DispatcherPriority.Background)
        {
            Interval = TimeSpan.FromMilliseconds(520),
        };
        void FinishVeil()
        {
            if (veilDone) return;
            veilDone = true;
            veilFallback.Stop();
            StartupVeil.BeginAnimation(OpacityProperty, null);
            StartupVeil.Children.Clear();
            StartupVeil.Visibility = Visibility.Collapsed;
            StartupVeil.Opacity = 0;
        }
        veilFallback.Tick += (_, _) => FinishVeil();
        var animation = new DoubleAnimation(1, 0, TimeSpan.FromMilliseconds(260))
        {
            EasingFunction = new CubicEase { EasingMode = EasingMode.EaseOut },
        };
        animation.Completed += (_, _) => FinishVeil();
        StartupVeil.BeginAnimation(OpacityProperty, animation);
        veilFallback.Start();
    }

    /// <summary>钩子线程只用来看按键，触发动作要回到 UI 线程；启动失败不影响 RegisterHotKey。</summary>
    private void StartHotkeyHook()
    {
        if (_hotkeyHook is not null || _hotkeyHookAttempts >= 3)
        {
            return;
        }

        _hotkeyHookAttempts++;
        var hook = new GlobalHotkeyHookService(action =>
            Dispatcher.BeginInvoke(DispatcherPriority.Normal, new Action(() => OnHookHotkey(action))));
        if (!hook.Start())
        {
            // RegisterHotKey 仍是主通路；钩子失败只影响被抢占/管理员前台时的兜底（B21）。
            HostLog.Warn($"hotkey.hook unavailable attempt={_hotkeyHookAttempts}");
            hook.Dispose();
            return;
        }

        _hotkeyHook = hook;
        UpdateHotkeyHookBindings();
    }

    private void OnHookHotkey(string action)
    {
        HostLog.Info($"hotkey.hook.fire action={action}");
        // 统一走 FireHotkey：由它做跨通路去重并写入时间戳。
        FireHotkey(action, "hook");
    }

    /// <summary>
    /// 鼠标侧键（后退 / 前进）全局钩子：只在本机窗口被指到时拦截，转成页面 command。
    /// 页面自己维护前进/后退历史（不依赖浏览器历史，避免整页重载）。
    /// </summary>
    private void StartMouseNavigationHook()
    {
        if (_mouseNavHook is not null)
        {
            return;
        }

        var hook = new MouseNavigationHookService(forward =>
            Dispatcher.BeginInvoke(DispatcherPriority.Input, new Action(() =>
            {
                HostLog.Info($"mouseNav.fire action={(forward ? "navForward" : "navBack")}");
                SendCommand(forward ? "navForward" : "navBack");
            })));
        if (hook.Start())
        {
            _mouseNavHook = hook;
        }
        else
        {
            hook.Dispose();
        }
    }

    private void DispatchHotkeyAction(string action)
    {
        if (action == "toggleWindow")
        {
            ToggleFromTray();
            return;
        }

        // 系统输出切换完全在宿主侧完成（不经过页面），切完把最新状态推给设置页。
        if (action == "systemOutput")
        {
            CycleSystemOutput();
            return;
        }

        // 壁纸动作也在宿主侧完成（第 39 轮 C 的全局热键）。
        if (action == "wallpaperNext")
        {
            NextWallpaperFromHotkey();
            return;
        }

        if (action == "wallpaperPause")
        {
            ToggleWallpaperPauseFromHotkey();
            return;
        }

        SendCommand(action);
    }

    /// <summary>快捷键：轮换 Windows 默认播放设备（保持本软件自己的输出通道不变）。</summary>
    internal void CycleSystemOutput()
    {
        var rotation = _settings?.SystemOutputRotation ?? Array.Empty<string>();
        var before = SystemAudioOutputService.CurrentDefault();
        var next = SystemAudioOutputService.Cycle(rotation);
        HostLog.Info(next is null
            ? "[audioOutput] shortcut cycle failed"
            : $"[audioOutput] shortcut cycle -> {next.Name}");
        if (next is not null)
        {
            ShowSystemAudioOsd(before, next);
            _host?.NotifyNativeAudioDeviceChanged();
        }

        _host?.PostAudioOutputState();
    }

    /// <summary>显示系统音频切换 OSD；同一个设备不重复弹。</summary>
    private void ShowSystemAudioOsd(SystemAudioOutputDevice? from, SystemAudioOutputDevice to)
    {
        if (to is null || Dispatcher.HasShutdownStarted || !OsdEffectiveEnabled)
        {
            return;
        }

        if (from is not null && string.Equals(from.Id, to.Id, StringComparison.Ordinal))
        {
            return;
        }

        _lastSystemAudioDevice = to;
        // 手动切换后同步轮询基线，否则下一次 tick 会把这次切换当成「设备变了」再弹一次 OSD。
        _lastSystemAudioDeviceId = to.Id;
        HostLog.Info($"[audioOsd] show from={from?.Name ?? "?"} to={to.Name}");
        try
        {
            var osd = EnsureSystemAudioOsd();
            osd.SetWorkArea(MonitorWorkAreaDip());
            osd.ShowTransition(from, to);
        }
        catch (Exception exception)
        {
            HostLog.Warn($"[audioOsd] show failed: {exception.GetType().Name}: {exception.Message}");
        }
    }

    private void StartSystemAudioWatch()
    {
        if (_systemAudioWatch is not null)
        {
            return;
        }

        _lastSystemAudioDevice = SystemAudioOutputService.CurrentDefault();
        _lastSystemAudioDeviceId = _lastSystemAudioDevice?.Id;
        _systemAudioWatch = new DispatcherTimer(DispatcherPriority.Background)
        {
            // 每 1.5s 只比一个端点 ID：CurrentDefaultId 不开属性存储、不枚举全部端点，
            // 单次成本在微秒级；旧的 CurrentDefault()（=List()）每次要枚举所有活动端点并读友好名，
            // 空闲时也能吃掉约 10% 单核。
            Interval = TimeSpan.FromMilliseconds(1500),
        };
        _systemAudioWatch.Tick += (_, _) =>
        {
            var currentId = SystemAudioOutputService.CurrentDefaultId();
            if (currentId is null || string.Equals(currentId, _lastSystemAudioDeviceId, StringComparison.Ordinal))
            {
                return;
            }

            // ID 变了才做一次完整枚举，拿到友好名给 OSD 用。
            var current = SystemAudioOutputService.CurrentDefault();
            if (current is null)
            {
                return;
            }

            var previous = _lastSystemAudioDevice;
            _lastSystemAudioDevice = current;
            _lastSystemAudioDeviceId = current.Id;
            if (previous is not null && !string.Equals(previous.Id, current.Id, StringComparison.Ordinal))
            {
                ShowSystemAudioOsd(previous, current);
            }

            _host?.NotifyNativeAudioDeviceChanged();
        };
        _systemAudioWatch.Start();
    }

    /// <summary>把「当前实际生效的组合」同步给钩子：注册失败/回落时钩子用同一份配置兜底。</summary>
    private void UpdateHotkeyHookBindings()
    {
        if (_hotkeyHook is null)
        {
            return;
        }

        var bindings = new List<HotkeyHookBinding>();
        if (_shortcutsEnabled)
        {
            foreach (var spec in HotkeyCatalog.Actions)
            {
                if (_activeShortcutBindings.TryGetValue(spec.Action, out var active))
                {
                    bindings.Add(new HotkeyHookBinding(active.Modifiers, active.VirtualKey, spec.Action));
                }
            }
        }

        _hotkeyHook.UpdateBindings(bindings);
        HostLog.Info($"hotkey.hook bindings={bindings.Count} [{string.Join(", ", bindings.Select(b => b.Action + "=" + b.VirtualKey))}]");
    }


    /// <summary>
    /// 应用内音量胶囊：只反映本软件的音量（播放条滑块、音量热键、M 静音），
    /// 不看系统端点音量。
    /// </summary>
    internal void ShowAppVolume(int percent, bool muted)
    {
        if (!OsdEffectiveEnabled)
        {
            return;
        }

        var osd = EnsureSystemAudioOsd();
        osd.SetWorkArea(MonitorWorkAreaDip());
        osd.ShowVolume(percent, muted);
    }

    /// <summary>全局系统主音量变化（由音量键钩子或混音面板触发），与软件内音量胶囊分开。</summary>
    internal void ShowSystemVolume(int percent, bool muted)
    {
        if (Dispatcher.HasShutdownStarted || !OsdEffectiveEnabled || !_osdSettings.SystemVolumeKeys)
        {
            return;
        }

        try
        {
            var osd = EnsureSystemAudioOsd();
            osd.SetWorkArea(MonitorWorkAreaDip());
            osd.ShowSystemVolume(percent, muted);
        }
        catch (Exception exception)
        {
            HostLog.Warn($"[audioOsd] system volume show failed: {exception.Message}");
        }
    }

    /// <summary>OSD 实际生效条件：用户设置打开，且提供 desktop.capsule 的插件已安装并启用。</summary>
    private bool OsdEffectiveEnabled => _osdSettings.Enabled && _capsulePluginAvailable;

    internal bool IsIslandAvailable => OsdEffectiveEnabled && !_osdFullscreenSuppressed && !Dispatcher.HasShutdownStarted;

    internal void OpenAudioIsland()
    {
        if (IsIslandAvailable)
        {
            EnsureSystemAudioOsd().OpenIsland();
        }
    }

    private SystemAudioOsdWindow EnsureSystemAudioOsd()
    {
        if (_systemAudioOsd is not null)
        {
            return _systemAudioOsd;
        }

        var osd = new SystemAudioOsdWindow();
        osd.SetThemeDark(ResolveNativeDark());
        osd.PlaybackCommandRequested += action =>
        {
            if (action is "prev" or "toggle" or "next")
            {
                HostLog.Info($"[osd] playback action={action}");
                _host?.SendPlaybackCommand(action, null);
            }
        };
        osd.SeekRequested += fraction =>
        {
            if (_lastMediaState is { DurationMs: > 0 } state)
            {
                var position = Math.Clamp(fraction, 0, 1) * state.DurationMs;
                _host?.SendPlaybackCommand("seek", position);
            }
        };
        osd.OpenMainRequested += () => Dispatcher.BeginInvoke(new Action(ShowFromTray));
        osd.MixerOpened += StartMixerRefresh;
        osd.PlaybackPanelRequested += () =>
        {
            var media = _lastMediaState;
            osd.ShowTrack(media?.Title ?? "暂无播放", media?.Artist ?? "Zilux2", media?.Playing ?? false,
                media?.CoverUrl, media?.Transitioning ?? false, media?.PositionMs ?? 0, media?.DurationMs ?? 0, _osdLyricLine);
        };
        osd.AppVolumeRequested = () => _settings?.PlaybackVolume;
        osd.AppCommandRequested += SendCommand;
        osd.OutputChanged += () =>
        {
            _lastSystemAudioDevice = SystemAudioOutputService.CurrentDefault();
            _lastSystemAudioDeviceId = _lastSystemAudioDevice?.Id;
            _host?.PostAudioOutputState();
            _host?.NotifyNativeAudioDeviceChanged();
        };
        osd.ApplySettings(EffectiveOsdSettings());
        osd.SetFullscreenSuppressed(_osdFullscreenSuppressed);
        _systemAudioOsd = osd;
        return osd;
    }

    /// <summary>复制一份胶囊设置，其中 Enabled 反映「设置开关 && 胶囊插件可用」的实际状态。</summary>
    private OsdSettings EffectiveOsdSettings()
    {
        var applied = _osdSettings.Clone();
        applied.Enabled = OsdEffectiveEnabled;
        return applied;
    }

    /// <summary>
    /// 插件目录变化（安装/卸载/导入完成）时重新计算桌面胶囊能力：
    /// 插件缺失或停用时立即收起既有胶囊、卸载音量键钩子；插件启用后按设置恢复。
    /// </summary>
    internal void RefreshCapsulePluginActivation()
    {
        if (_isExiting || Dispatcher.HasShutdownStarted || Dispatcher.HasShutdownFinished)
        {
            return;
        }

        if (!Dispatcher.CheckAccess())
        {
            Dispatcher.BeginInvoke(new Action(RefreshCapsulePluginActivation));
            return;
        }

        var available = _host?.FindPluginContribution(PluginContributions.DesktopCapsule) is not null;
        if (available == _capsulePluginAvailable) return;
        _capsulePluginAvailable = available;
        ApplyOsdSettings(available ? "capsule-plugin-enabled" : "capsule-plugin-disabled");
    }

    /// <summary>
    /// 功能插件（桌面胶囊 / 动态壁纸 / AirPlay 投送 / 手机遥控）的启停统一入口：
    /// 插件目录变化时由 WebViewHost 调用，安装并启用后开放对应宿主能力，停用或卸载后立即收起 / 停止。
    /// </summary>
    internal void RefreshFeaturePluginActivation()
    {
        if (_isExiting || Dispatcher.HasShutdownStarted || Dispatcher.HasShutdownFinished)
        {
            return;
        }

        if (!Dispatcher.CheckAccess())
        {
            Dispatcher.BeginInvoke(new Action(RefreshFeaturePluginActivation));
            return;
        }

        RefreshCapsulePluginActivation();
        RefreshWallpaperFeatureActivation();
        RefreshAirPlayFeatureActivation();
        RefreshRemoteFeatureActivation();
    }

    private void RefreshAirPlayFeatureActivation()
    {
        var available = _host?.FindPluginContribution(PluginContributions.FeatureAirPlay) is not null;
        if (available == _airPlayFeatureAvailable) return;
        _airPlayFeatureAvailable = available;
        HostLog.Info($"[airplay] feature plugin available={available}");
        // 停用 / 卸载投送插件：立刻断开当前所有投送，接收端回到空闲。
        if (!available) StopAirPlayStreaming("feature-plugin-disabled");
    }

    private void RefreshRemoteFeatureActivation()
    {
        var available = _host?.FindPluginContribution(PluginContributions.FeatureRemote) is not null;
        if (available != _remoteFeatureAvailable)
        {
            _remoteFeatureAvailable = available;
            HostLog.Info($"[remote] feature plugin available={available}");
        }
        // 每次都同步一次：服务实例可能晚于本方法创建（App 在窗口显示之后才 Start）。
        Zilux2.Remote.RemoteService.Instance?.SetFeatureAvailable(available);
    }

    /// <summary>宿主启动早期（RemoteService.Start 之后）查询某功能插件的贡献点是否可用。</summary>
    internal bool IsFeaturePluginAvailable(string contribution) =>
        _host?.FindPluginContribution(contribution) is not null;

    private void RefreshWallpaperFeatureActivation()
    {
        var available = _host?.FindPluginContribution(PluginContributions.FeatureWallpaper) is not null;
        if (available)
        {
            if (_wallpaperHost is null) StartWallpaperHost();
        }
        else if (_wallpaperHost is not null)
        {
            HostLog.Info("[wallpaper] feature plugin missing or disabled: stopping wallpaper host");
            StopWallpaperHost();
        }
        RefreshWallpaperPluginActivation();
    }

    private void StartMixerRefresh()
    {
        if (_mixerRefresh is null)
        {
            _mixerRefresh = new DispatcherTimer(DispatcherPriority.Background)
            {
                Interval = TimeSpan.FromMilliseconds(120),
            };
            _mixerRefresh.Tick += (_, _) =>
            {
                if (_systemAudioOsd is not { IsMixerShown: true })
                {
                    _mixerRefresh?.Stop();
                    return;
                }

                _ = _systemAudioOsd.RefreshMixerAsync();
            };
        }

        _mixerRefresh.Start();
    }

    /// <summary>
    /// 后台切歌：窗口不在前台（最小化或失焦）时，用系统音频那条胶囊显示歌名/歌手，
    /// 前台有完整播放条，不抢画面。同一首只弹一次。
    /// </summary>
    /// <summary>主窗所在显示器的可用区域，换算成 WPF 的 DIP。</summary>
    private Rect MonitorWorkAreaDip()
    {
        var hwnd = _hwnd;
        if (hwnd == IntPtr.Zero)
        {
            return SystemParameters.WorkArea;
        }

        var monitor = NativeMethods.MonitorFromWindow(hwnd, NativeMethods.MonitorDefaultToNearest);
        if (monitor == IntPtr.Zero)
        {
            return SystemParameters.WorkArea;
        }

        var info = new NativeMethods.MonitorInfo { Size = Marshal.SizeOf<NativeMethods.MonitorInfo>() };
        if (!NativeMethods.GetMonitorInfo(monitor, ref info))
        {
            return SystemParameters.WorkArea;
        }

        var (scaleX, scaleY) = CurrentDpiScale();
        if (scaleX <= 0)
        {
            scaleX = 1;
        }

        if (scaleY <= 0)
        {
            scaleY = 1;
        }

        return new Rect(
            info.Work.Left / scaleX,
            info.Work.Top / scaleY,
            (info.Work.Right - info.Work.Left) / scaleX,
            (info.Work.Bottom - info.Work.Top) / scaleY);
    }

    private bool IsForegroundWindow()
    {
        var handle = new System.Windows.Interop.WindowInteropHelper(this).Handle;
        return handle != IntPtr.Zero && NativeMethods.GetForegroundWindow() == handle;
    }

    internal void NotifyMediaTrack(Zilux2.Media.MediaState state)
    {
        var playbackChanged = _lastMediaState is { } last && last.Playing != state.Playing
            && !string.IsNullOrWhiteSpace(state.Title);
        // 已显示的同一首曲目，即使主窗恢复前台，也必须收到暂停/过渡结束。
        var sameTrack = _lastMediaState is { } previous && previous.Title == state.Title && previous.Artist == state.Artist;
        if (sameTrack)
        {
            _systemAudioOsd?.UpdateTrackPosition(state.PositionMs, state.DurationMs, state.Playing, state.Transitioning);
        }

        var previousBaseKey = _lastMediaState is { } previousBase
            ? (previousBase.Title ?? string.Empty) + "|" + (previousBase.Artist ?? string.Empty)
            : null;
        // 记下最近一次曲目：前台时先不弹，等用户最小化再补上这一条。
        _lastMediaState = state;
        // 托盘提示卡片正开着「正在播放」时跟着切歌换内容 / 配色；没显示时这里只是空转。
        App.Tray?.UpdateNowPlaying(state);
        var baseKey = (state.Title ?? string.Empty) + "|" + (state.Artist ?? string.Empty);
        if (!string.Equals(previousBaseKey, baseKey, StringComparison.Ordinal))
        {
            _osdLyricLine = string.Empty;
        }
        _lastTrackKey = baseKey + (state.Transitioning ? "|t" : string.Empty);

        // 只用「窗口是不是当前前台窗口」来判断：WPF 的 IsActive 在窗口被别的程序盖住时
        // 仍可能是 true，那样后台切歌就永远不弹。
        var foreground = WindowState != WindowState.Minimized && IsForegroundWindow();
        if (foreground && !playbackChanged && _systemAudioOsd?.IsTrackShown != true)
        {
            // 前台时用户看得见主界面，不弹；清掉「已弹过」标记，等最小化时再补这一首。
            _lastShownKey = null;
            return;
        }

        if (!OsdEffectiveEnabled)
        {
            _lastShownKey = null;
            _lastShownAsTransition = false;
            return;
        }

        if (!playbackChanged && _lastShownKey == _lastTrackKey) return;

        // 过渡收尾会再报一次同一首（transitioning 由 true 变 false）。那不是新的切歌，
        // 不该再弹一条胶囊：把还在屏上的「过渡中」就地改成「正在播放」。
        if (!playbackChanged && !state.Transitioning && _lastShownAsTransition && _lastShownKey == baseKey + "|t")
        {
            _lastShownKey = _lastTrackKey;
            _lastShownAsTransition = false;
            _systemAudioOsd?.ConfirmTransition();
            _systemAudioOsd?.UpdateTrackPosition(state.PositionMs, state.DurationMs, state.Playing, state.Transitioning);
            return;
        }

        HostLog.Info($"[osd] track show title={state.Title} active={IsActive} state={WindowState}");
        _lastShownKey = _lastTrackKey;
        _lastShownAsTransition = state.Transitioning;
        var osd = EnsureSystemAudioOsd();
        osd.SetWorkArea(MonitorWorkAreaDip());
        osd.ShowTrack(
            state.Title ?? string.Empty,
            state.Artist ?? string.Empty,
            state.Playing,
            state.CoverUrl,
            state.Transitioning,
            state.PositionMs,
            state.DurationMs,
            _osdLyricLine);
    }

    private void OnLoaded(object? sender, RoutedEventArgs e)
    {
        Loaded -= OnLoaded;
        ShowStartupOverlay();
        _host = new WebViewHost(this, Browser, _plan, _settings, _audio, _media, _airplay);
        _host.SharedEnvironmentReady += OnHostEnvironmentReady;
        _host.FirstContentReady += OnHostFirstContentReady;
        _host.StartupPreviewReady += () =>
        {
            if (_startupRevealed || ErrorPanel.Visibility == Visibility.Visible) return;
            // Keep the child HWND hidden until content is ready; it is opaque over glass.
        };
        _host.SystemAudioOutputChanged += ShowSystemAudioOsd;
        RefreshFeaturePluginActivation();
        StartSystemAudioWatch();
        _ = _host.InitializeAsync();
        StartStartupRevealWatchdog();
        ApplyDesktopLyricsSettings();
        ApplyBackgroundLyricsSettings();
        // 显示器插拔 / 换分辨率：按新的屏矩形重建背景歌词窗口（多屏勾选要跟着走）。
        try
        {
            Microsoft.Win32.SystemEvents.DisplaySettingsChanged += OnDisplaySettingsChanged;
        }
        catch (Exception exception)
        {
            HostLog.Warn($"[bgLyrics] display watcher failed: {exception.Message}");
        }

        // 灵动岛跟随系统明暗：页面隐藏或在托盘时，由原生偏好变化事件兜底。
        try
        {
            Microsoft.Win32.SystemEvents.UserPreferenceChanged += OnUserPreferenceChanged;
            // 手动校时/时区变化、睡眠唤醒后，按当前现实时间重新判明暗并重排下一次定时。
            Microsoft.Win32.SystemEvents.TimeChanged += OnSystemClockChanged;
            Microsoft.Win32.SystemEvents.PowerModeChanged += OnSystemPowerModeChanged;
        }
        catch (Exception exception)
        {
            HostLog.Warn($"[theme] system preference watcher failed: {exception.Message}");
        }

        // 自动定时由页面负责整页过渡；原生侧同时守好托盘/隐藏时的灵动岛与首帧底色。
        ArmColorScheduleWatch();
        StartWallpaperHost();
        // 启动时就是最大化（设置项 startMaximized）时，StateChanged 发生在 _hwnd 赋值之前，
        // 那一次 Snap 会被守卫挡掉；这里补一次。
        Dispatcher.BeginInvoke(DispatcherPriority.Loaded, new Action(ApplyMaximizedInset));
    }

    // 动态壁纸分两层：软件内层是核心能力，始终随主窗口启动（页面用 <video> 渲染，
    // 宿主只推状态）；真实桌面层由可安装/卸载的 wallpaper.desktop 插件页渲染。
    // 没有该插件时只禁用桌面层，软件内壁纸照常工作。
    private void StartWallpaperHost()
    {
        if (_wallpaperHost is not null || _settings is null) return;
        // 动态壁纸是功能插件：没装或停用时连壁纸宿主也不启动（库 / 规则 / 状态推送 / 桌面层都没有）。
        if (_host?.FindPluginContribution(PluginContributions.FeatureWallpaper) is null) return;
        try
        {
            var host = new Zilux2.Wallpaper.WallpaperHost(_settings);
            host.DesktopRendererAvailable = () =>
                _host?.FindPluginContribution(PluginContributions.WallpaperDesktop) is not null;
            // 复用安装时已验证的插件包目录，只把包内入口映射到独立虚拟主机。
            // 每次重建桌面表面都重新查找，卸载/换版本后旧目录不会被重新加载。
            host.WebSurfaceSource = () =>
            {
                var current = _host?.FindPluginContribution(PluginContributions.WallpaperDesktop);
                (Microsoft.Web.WebView2.Core.CoreWebView2Environment? Environment, string? NavigationUrl, string? FolderPath, string? VirtualHost) unavailable = default;
                if (current is null || _host?.SharedEnvironment is null) return unavailable;
                return (_host.SharedEnvironment, BuildPluginNavigationUrl(current), current.PackageDirectory, WebViewHost.WallpaperVirtualHost);
            };
        host.OnlineSource = () => App.Online?.Endpoint is { } endpoint ? (endpoint.Port, endpoint.Token) : null;
            // 壁纸表面和桌面歌词都插在图标层正下方，谁后插谁在上面。
            // 壁纸重挂之后让歌词重新挂一次，避免壁纸把歌词盖住。
            host.DesktopSurfacesReady += () =>
            {
                foreach (var lyricsWindow in _backgroundLyricsWindows.Values)
                {
                    lyricsWindow.RaiseAboveWallpaper();
                }
            };
            host.AttachInApp(RootGrid);
            host.StateChanged += OnWallpaperStateChanged;
            host.Start();
            _wallpaperHost = host;
            RememberWallpaperPlugin(_host?.FindPluginContribution(PluginContributions.WallpaperDesktop));
            if (App.Online is { } online)
            {
                online.Wallpaper = host;
                online.Settings = _settings;
            }

            OnWallpaperStateChanged();

            // 设置里「桌面层」开着就要在启动时自己接管，而不是等用户点一次「接管桌面」。
            // 之前只有 --wallpaper-only 分支会调 StartWallpaperDesktopHost()，普通启动一直是关的。
            if (_settings.WallpaperSnapshot.DesktopEnabled
                && _host?.FindPluginContribution(PluginContributions.WallpaperDesktop) is not null)
            {
                TryAttachDesktopWhenReady(0);
            }
        }
        catch (Exception exception)
        {
            HostLog.Warn($"[wallpaper] 启动失败：{exception.GetType().Name}: {exception.Message}");
        }
    }

    private static string BuildPluginNavigationUrl(PluginRuntimePackage plugin)
    {
        var path = string.Join('/', plugin.Entry.Split('/').Select(Uri.EscapeDataString));
        return $"https://{WebViewHost.WallpaperVirtualHost}/{path}";
    }

    private void RememberWallpaperPlugin(PluginRuntimePackage? plugin)
    {
        _wallpaperPluginId = plugin?.Id;
        _wallpaperPluginVersion = plugin?.Version;
        _wallpaperPluginDirectory = plugin?.PackageDirectory;
    }

    /// <summary>
    /// 插件导入/卸载后调用：桌面渲染页归属插件，所以只重建桌面表面；
    /// 软件内壁纸与宿主本身常驻，不随插件卸载而销毁。
    /// </summary>
    internal void RefreshWallpaperPluginActivation()
    {
        var plugin = _host?.FindPluginContribution(PluginContributions.WallpaperDesktop);
        var changed = plugin is null
            || !string.Equals(plugin.Id, _wallpaperPluginId, StringComparison.OrdinalIgnoreCase)
            || !string.Equals(plugin.Version, _wallpaperPluginVersion, StringComparison.OrdinalIgnoreCase)
            || !string.Equals(plugin.PackageDirectory, _wallpaperPluginDirectory, StringComparison.OrdinalIgnoreCase);
        var wasEnabled = _settings?.WallpaperSnapshot.DesktopEnabled == true;
        RememberWallpaperPlugin(plugin);
        if (_wallpaperHost is null || _settings is null) return;
        if (changed && _wallpaperHost.DesktopAttached)
        {
            // 表面跑的是旧目录里的页面：先完整释放，换版本时随后按新目录重挂。
            _wallpaperHost.DetachDesktop();
        }
        if (plugin is not null && !_wallpaperHost.DesktopAttached)
        {
            var want = _settings.WallpaperSnapshot.DesktopEnabled || (changed && wasEnabled);
            if (!want) return;
            if (!_settings.WallpaperSnapshot.DesktopEnabled)
            {
                // 换版本/重装：保留用户原本的「桌面层开启」意图。写入设置会触发宿主
                // OnSettingsChanged 立即补挂；若渲染环境还没好，再由下面的重试兜底。
                _settings.UpdateWallpaper(options => { options.DesktopEnabled = true; });
            }
            if (!_wallpaperHost.DesktopAttached) TryAttachDesktopWhenReady(0);
        }
    }

    /// <summary>卸载写盘前先停下目标插件的桌面表面（插件文件即将被删，不能继续读）。</summary>
    internal void SuspendWallpaperPlugin(string id, string version)
    {
        if (string.Equals(id, _wallpaperPluginId, StringComparison.OrdinalIgnoreCase)
            && string.Equals(version, _wallpaperPluginVersion, StringComparison.OrdinalIgnoreCase)
            && _wallpaperHost?.DesktopAttached == true)
        {
            _wallpaperHost.DetachDesktop();
        }
    }

    private void StopWallpaperHost(bool notify = true)
    {
        var host = _wallpaperHost;
        if (host is null) return;
        _wallpaperHost = null;
        _wallpaperPluginId = null;
        _wallpaperPluginVersion = null;
        _wallpaperPluginDirectory = null;
        host.StateChanged -= OnWallpaperStateChanged;
        if (App.Online is { } online) online.Wallpaper = null;
        try
        {
            host.Dispose();
        }
        catch (Exception exception)
        {
            HostLog.Warn($"[wallpaper] 停止失败：{exception.GetType().Name}: {exception.Message}");
        }
        _host?.SetTransparentBackdrop(false);
        if (notify)
        {
            NotifyWallpaperState();
            PublishWallpaperState();
        }
    }

    /// <summary>
    /// 等主 WebView2 环境就绪再接管桌面：环境没建好时 AttachDesktop 会落到旧的
    /// WPF 位图兜底（多屏就是一片纯色）。这里每 250ms 试一次，最多 10 秒。
    /// </summary>
    private void TryAttachDesktopWhenReady(int attempt)
    {
        if (_wallpaperHost is null)
        {
            return;
        }
        if (_host?.FindPluginContribution(PluginContributions.WallpaperDesktop) is null)
        {
            return;
        }

        if (_host?.SharedEnvironment is null && attempt < 40)
        {
            var timer = new DispatcherTimer(DispatcherPriority.Background)
            {
                Interval = TimeSpan.FromMilliseconds(250),
            };
            timer.Tick += (_, _) =>
            {
                timer.Stop();
                TryAttachDesktopWhenReady(attempt + 1);
            };
            timer.Start();
            return;
        }

        try
        {
            _wallpaperHost.AttachDesktop();
        }
        catch (Exception exception)
        {
            HostLog.Warn($"[wallpaper] auto attach failed: {exception.Message}");
        }
    }

    private void OnWallpaperStateChanged()
    {
        if (_wallpaperHost is null) return;
        bool visible;
        try
        {
            visible = _wallpaperHost.Snapshot().InApp.Running && _settings?.WallpaperSnapshot.Enabled != false;
        }
        catch (ObjectDisposedException)
        {
            return;
        }

        // 软件内壁纸由页面里的 <video> 渲染（见 WallpaperHost.BuildLayerPayload 的说明），
        // WPF 侧保持透明底、不铺位图——那样每帧要吃掉近一个核；WPF 空画布只跟随显隐状态。
        _wallpaperHost.SetVisible(visible);
        _host?.SetTransparentBackdrop(false);
        NotifyWallpaperState();
        PublishWallpaperState();
    }

    /// <summary>
    /// 把「壁纸层是否可见」推给页面。页面 ready 时也要补推一次：
    /// 宿主创建壁纸早于 WebView2 核心就绪，早期 PostJson 会被丢弃。
    /// </summary>
    internal void PublishWallpaperState()
    {
        Zilux2.Wallpaper.WallpaperLayerPayload? payload;
        try
        {
            payload = _wallpaperHost?.BuildLayerPayload();
            if (payload is not null && _settings?.WallpaperSnapshot.Enabled == false)
            {
                payload = payload with { Visible = false };
            }
        }
        catch (ObjectDisposedException)
        {
            return;
        }

        _host?.PostWallpaperState(payload);

        // 桌面背景歌词窗口也要拿到同一份图层状态：它自己把壁纸铺在歌词下面
        // （layered 窗口里 WebView2 子窗口不参与合成，靠窗口透明是拿不到壁纸的）。
        // 注意：它跟的是「主屏桌面层」那张，不是软件内背景层——换桌面壁纸时要立刻跟上。
        var online = _wallpaperHost?.OnlineSource?.Invoke();
        var desktopPayload = _wallpaperHost?.BuildPrimaryDesktopPayload() ?? payload;
        var lyricsState = Zilux2.Wallpaper.WallpaperStateJson.Build(
            desktopPayload,
            null,
            online is { } endpoint ? $"http://127.0.0.1:{endpoint.Port}" : null,
            online?.Token);
        foreach (var lyricsWindow in _backgroundLyricsWindows.Values)
        {
            lyricsWindow.PostWallpaperState(lyricsState);
        }
    }

    /// <summary>壁纸页「添加素材」：弹系统多选文件框，导入到本地库（复制进库目录）。</summary>
    internal void PickWallpaperFiles()
    {
        var host = _wallpaperHost;
        if (host is null)
        {
            return;
        }

        try
        {
            var dialog = new OpenFileDialog
            {
                Title = "添加壁纸素材",
                Multiselect = true,
                CheckFileExists = true,
                Filter = "视频与图片|*.mp4;*.webm;*.mkv;*.mov;*.avi;*.m4v;*.wmv;*.flv;*.gif;*.jpg;*.jpeg;*.png;*.webp;*.bmp|所有文件|*.*",
            };
            if (dialog.ShowDialog(IsLoaded ? this : null) != true)
            {
                HostLog.Info("[wallpaper] file pick cancelled");
                return;
            }

            var paths = dialog.FileNames;
            if (paths.Length == 0)
            {
                return;
            }

            var added = host.Import(paths, copy: true);
            HostLog.Info($"[wallpaper] imported {added.Count} file(s)");
            _host?.PostWallpaperImported(added.Count);
            OnWallpaperStateChanged();
        }
        catch (Exception exception)
        {
            HostLog.Warn($"[wallpaper] import failed: {exception.Message}");
        }
    }

    // 桌面歌词窗口开关/样式都从设置里读；页面推当前句及相邻句。
    // 样式二（悬浮扇形）是另一个窗口实现，两者只共享 IDesktopLyricsSurface。
    private IDesktopLyricsSurface? _desktopLyricsSurface;
    private string _desktopLyricsStyle = GeneralSettings.DesktopLyricsStyleClassic;
    private double _desktopLyricsLeft = double.NaN;
    private double _desktopLyricsTop = double.NaN;
    private bool _desktopLyricsClosingFromSettings;

    internal void ApplyDesktopLyricsSettings()
    {
        var options = _settings?.DesktopLyricsOptions;
        var enabled = options?.Enabled == true;
        var style = options?.Style ?? GeneralSettings.DesktopLyricsStyleClassic;
        if (!enabled)
        {
            CloseDesktopLyricsWindow();
            return;
        }

        if (_desktopLyricsSurface is not null && _desktopLyricsStyle != style)
        {
            // 换样式＝换实现：程序化关旧窗（记住位置、不回写 desktopLyrics=false），再建新窗。
            CloseDesktopLyricsWindow();
        }

        if (_desktopLyricsSurface is null)
        {
            CreateDesktopLyricsWindow(style);
        }

        _desktopLyricsSurface?.ApplyStyle(
            options?.FontSize ?? 40,
            options?.Locked == true,
            options?.Topmost != false,
            options?.Weight ?? GeneralSettings.DesktopLyricsWeightNormal,
            options?.BackdropOpacity ?? 40,
            options?.FanLines ?? 9,
            options?.FanWidth ?? 240);
    }

    private void CreateDesktopLyricsWindow(string style)
    {
        IDesktopLyricsSurface window = style == GeneralSettings.DesktopLyricsStyleFan
            ? new DesktopLyricsFanWindow(_settings)
            : new DesktopLyricsWindow(_settings);
        window.ClosedByUser += OnDesktopLyricsClosedByUser;
        if (_settings?.DesktopLyricsPosition is { } saved)
        {
            // 设置里的坐标优先：拖动后关闭、重启仍回到上次位置（P3-13）。
            window.Left = saved.Left;
            window.Top = saved.Top;
        }
        else if (!double.IsNaN(_desktopLyricsLeft) && !double.IsNaN(_desktopLyricsTop))
        {
            window.Left = _desktopLyricsLeft;
            window.Top = _desktopLyricsTop;
        }
        else
        {
            window.PlaceDefault();
        }

        _desktopLyricsStyle = style;
        _desktopLyricsSurface = window;
        window.Show();
        HostLog.Info($"[lyrics] desktop window shown style={style}");
    }

    /// <summary>
    /// 程序化关闭：记住位置、不回写 desktopLyrics=false。设置关掉歌词、切换样式都走这里，
    /// 与用户右键关闭（<see cref="OnDesktopLyricsClosedByUser"/>）区分开。
    /// </summary>
    private void CloseDesktopLyricsWindow()
    {
        var closing = _desktopLyricsSurface;
        if (closing is null)
        {
            return;
        }

        if (!double.IsNaN(closing.Left) && !double.IsNaN(closing.Top))
        {
            _desktopLyricsLeft = closing.Left;
            _desktopLyricsTop = closing.Top;
        }

        _desktopLyricsSurface = null;
        _desktopLyricsClosingFromSettings = true;
        try
        {
            closing.Close();
        }
        finally
        {
            _desktopLyricsClosingFromSettings = false;
        }

        // 位置 patch 放在关窗之后：它会触发一次 GeneralChanged，重入的 Apply 应该看到
        // 「窗口已关、样式已是最新」，而不是正在关闭的旧窗口。
        PersistDesktopLyricsPosition(_desktopLyricsLeft, _desktopLyricsTop);
    }

    internal void UpdateDesktopLyrics(DesktopLyricsFrame frame)
    {
        _desktopLyricsSurface?.UpdateLines(frame);
        _osdLyricLine = string.IsNullOrWhiteSpace(frame.Translation)
            ? frame.Now ?? string.Empty
            : $"{frame.Now}  ·  {frame.Translation}";
        _systemAudioOsd?.UpdateTrackLyric(_osdLyricLine);
    }

    /// <summary>
    /// 把主窗口当前的位置与大小写回设置（DIP）。迷你态保存进入前的还原矩形，
    /// 避免下次启动恢复成迷你小窗；最大化/最小化时用 RestoreBounds 取正常尺寸。
    /// </summary>
    private void PersistMainWindowBounds()
    {
        if (_settings is null || _isHiddenToTray)
        {
            return;
        }

        try
        {
            double left;
            double top;
            double width;
            double height;
            if (_miniMode && _miniHasRestoreRect)
            {
                var (scaleX, scaleY) = CurrentDpiScale();
                left = _miniRestoreRect.Left / scaleX;
                top = _miniRestoreRect.Top / scaleY;
                width = (_miniRestoreRect.Right - _miniRestoreRect.Left) / scaleX;
                height = (_miniRestoreRect.Bottom - _miniRestoreRect.Top) / scaleY;
            }
            else
            {
                var bounds = WindowState == WindowState.Normal
                    ? new Rect(Left, Top, Width, Height)
                    : RestoreBounds;
                left = bounds.Left;
                top = bounds.Top;
                width = bounds.Width;
                height = bounds.Height;
            }

            if (!double.IsFinite(left) || !double.IsFinite(top) || !double.IsFinite(width) || !double.IsFinite(height) ||
                width < 200 || height < 120)
            {
                return;
            }

            var payload = JsonSerializer.Serialize(new
            {
                general = new
                {
                    mainWindowLeft = left,
                    mainWindowTop = top,
                    mainWindowWidth = width,
                    mainWindowHeight = height,
                },
            });
            using var document = JsonDocument.Parse(payload);
            _settings.Patch(document.RootElement);
            HostLog.Info($"[settings] main window bounds saved left={left:0} top={top:0} size={width:0}x{height:0}");
        }
        catch (Exception exception)
        {
            HostLog.Warn($"[settings] persist main window bounds failed: {exception.Message}");
        }
    }

    /// <summary>把桌面歌词最后一次位置写回设置（P3-13）；非有限值直接忽略。</summary>
    private void PersistDesktopLyricsPosition(double left, double top)
    {
        if (!double.IsFinite(left) || !double.IsFinite(top))
        {
            return;
        }

        try
        {
            var payload = JsonSerializer.Serialize(new
            {
                general = new { desktopLyricsLeft = left, desktopLyricsTop = top },
            });
            using var document = JsonDocument.Parse(payload);
            _settings?.Patch(document.RootElement);
            HostLog.Info($"[lyrics] position saved left={left} top={top}");
        }
        catch (Exception exception)
        {
            HostLog.Warn($"[lyrics] persist position failed: {exception.Message}");
        }
    }

    private void OnDesktopLyricsClosedByUser()
    {
        // 退出应用（托盘退出 / 更新重启 / 系统关机）时宿主会统一关闭所有窗口；这不是用户
        // 想关歌词，不能把 desktopLyrics 回写成 false，否则下次启动歌词窗不再出现。
        if (_isExiting)
        {
            _desktopLyricsSurface = null;
            return;
        }

        if (_desktopLyricsClosingFromSettings)
        {
            _desktopLyricsSurface = null;
            return;
        }

        if (_desktopLyricsSurface is not null)
        {
            _desktopLyricsLeft = _desktopLyricsSurface.Left;
            _desktopLyricsTop = _desktopLyricsSurface.Top;
        }

        _desktopLyricsSurface = null;
        HostLog.Info("[lyrics] desktop window hidden by user");
        try
        {
            // 关闭与位置合并成一次 patch，避免两次 GeneralChanged 重复 Apply（P3-13）。
            var hasPosition = double.IsFinite(_desktopLyricsLeft) && double.IsFinite(_desktopLyricsTop);
            var payload = hasPosition
                ? JsonSerializer.Serialize(new
                {
                    general = new
                    {
                        desktopLyrics = false,
                        desktopLyricsLeft = _desktopLyricsLeft,
                        desktopLyricsTop = _desktopLyricsTop,
                    },
                })
                : "{\"general\":{\"desktopLyrics\":false}}";
            using var document = JsonDocument.Parse(payload);
            _settings?.Patch(document.RootElement);
        }
        catch (Exception exception)
        {
            HostLog.Warn($"[lyrics] sync desktopLyrics=false failed: {exception.Message}");
        }
    }

    // 桌面背景歌词：把一个 WebView2 窗口挂到桌面壁纸层（Progman 的图标层下方）当播放器用。
    // 歌词页的视觉效果、背景模式、样式设置都来自同一份站点存储，窗口只负责渲染。
    // 多屏：勾了几块屏就开几个背景窗，键是 Screen.DeviceName（DISPLAY1 这种）。
    private readonly Dictionary<string, DesktopBackgroundWindow> _backgroundLyricsWindows = new(StringComparer.OrdinalIgnoreCase);
    private LiveLyricsServer? _liveLyricsServer;
    private string _liveLyricsUrl = "";
    private string _liveLyricsError = "";
    private string _lastLiveLyricsState = "{}";

    private void OnLiveLyricsSettingsChanged()
    {
        if (!Dispatcher.CheckAccess()) { Dispatcher.BeginInvoke(new Action(OnLiveLyricsSettingsChanged)); return; }
        ApplyLiveLyricsSettings();
    }

    internal string GetLiveLyricsInfoJson() => JsonSerializer.Serialize(new
    {
        enabled = _settings?.LiveLyricsSnapshot.Enabled == true,
        url = _liveLyricsUrl,
        stateUrl = _liveLyricsServer?.StateUrl ?? "",
        error = _liveLyricsError,
    });

    /// <summary>
    /// 桌面背景歌词 / OBS 浏览器源 / 手机遥控歌词效果舞台共用的效果插件快照：
    /// 只含内置歌词效果的贡献、依赖与入口源码（不含桥接令牌与其它插件实现）。
    /// </summary>
    internal string LyricEffectPluginsSnapshotJson() =>
        _host?.BackgroundLyricEffectsSnapshot()
        ?? "{\"v\":1,\"type\":\"pluginRuntime\",\"event\":\"snapshot\",\"plugins\":[]}";

    internal void ForwardToLiveLyrics(string json)
    {
        if (string.IsNullOrWhiteSpace(json)) return;
        try
        {
            using var doc = JsonDocument.Parse(json);
            if (doc.RootElement.ValueKind != JsonValueKind.Object) return;
        }
        catch { return; }
        _lastLiveLyricsState = json;
        _liveLyricsServer?.Publish(json);
    }

    private void ApplyLiveLyricsSettings()
    {
        if (_host?.SharedEnvironment is null || _settings is null) return;
        var live = _settings.LiveLyricsSnapshot;
        if (!live.Enabled)
        {
            _liveLyricsServer?.Dispose();
            _liveLyricsServer = null;
            _liveLyricsUrl = "";
            _liveLyricsError = "";
            _host.SendLiveLyricsInfo();
            return;
        }

        if (_liveLyricsServer is null)
        {
            try
            {
                _liveLyricsServer = new LiveLyricsServer(_host.SharedFolderPath ?? AppContext.BaseDirectory, LyricEffectPluginsSnapshotJson);
                _liveLyricsUrl = _liveLyricsServer.Url;
                _liveLyricsError = "";
                HostLog.Info($"[liveLyrics] loopback source started port={new Uri(_liveLyricsUrl).Port}");
            }
            catch (Exception exception)
            {
                HostLog.Error("[liveLyrics] loopback source start failed", exception);
                _liveLyricsUrl = "";
                _liveLyricsError = exception is InvalidOperationException ? exception.Message : "OBS 浏览器源启动失败，请稍后重试。";
            }
        }
        _liveLyricsServer?.Publish(_lastLiveLyricsState);
        _host.SendLiveLyricsInfo();
    }

    private void DisposeLiveLyricsOutput()
    {
        _liveLyricsServer?.Dispose();
        _liveLyricsServer = null;
        _liveLyricsUrl = "";
        _liveLyricsError = "";
    }
    // 最近一次 online 事件（端口/token）。背景窗还没创建时先缓存，等窗口 Show 后补发（B04）。
    private string? _lastOnlineJson;
    // 最近一次媒体快照：背景窗晚于播放队列就绪时，必须补发一次，否则话语待播栏和 AM 光都是空的。
    private string? _lastMediaJson;
    private uint _taskbarCreatedMessage;

    private void OnHostEnvironmentReady()
    {
        ApplyBackgroundLyricsSettings();
        ApplyLiveLyricsSettings();

        // 桌面层如果是启动早期就尝试接入，那时 WebView2 环境还没建好，会落到旧的
        // WPF 位图兜底（多屏就没画面）。环境一就绪就补一次，切回 WebView2 表面。
        if (_settings?.WallpaperSnapshot.DesktopEnabled == true
            && _host?.FindPluginContribution(PluginContributions.WallpaperDesktop) is not null)
        {
            try
            {
                _wallpaperHost?.AttachDesktop();
            }
            catch (Exception exception)
            {
                HostLog.Warn($"[wallpaper] attach after environment ready failed: {exception.Message}");
            }
        }
    }

    internal void ApplyBackgroundLyricsSettings()
    {
        var enabled = _settings?.BackgroundLyricsEnabled == true;
        if (!enabled)
        {
            CloseBackgroundLyrics();
            return;
        }

        // 背景窗口必须复用主窗口的 WebView2 环境（同 user data folder 才能共享站点存储）；
        // 环境可能还在初始化，等 SharedEnvironmentReady 回调时再补一次。
        var environment = _host?.SharedEnvironment;
        if (environment is null || _settings is null)
        {
            return;
        }

        var targets = BackgroundLyricsScreenTargets();
        var keep = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var screen in targets)
        {
            keep.Add(screen.DeviceName);
        }

        // 取消勾选的屏：把对应窗口关掉（改设置即时生效，不用关掉再开背景歌词）。
        foreach (var key in _backgroundLyricsWindows.Keys.ToArray())
        {
            if (!keep.Contains(key))
            {
                CloseBackgroundLyricsWindow(key);
            }
        }

        foreach (var screen in targets)
        {
            if (_backgroundLyricsWindows.ContainsKey(screen.DeviceName))
            {
                continue;
            }

            CreateBackgroundLyricsWindow(environment, screen);
        }
    }

    /// <summary>勾选的屏（空 = 主屏）。勾了但已经拔掉的屏跳过，一块都不剩时退回主屏。</summary>
    private List<System.Windows.Forms.Screen> BackgroundLyricsScreenTargets()
    {
        var screens = System.Windows.Forms.Screen.AllScreens;
        var wanted = _settings?.BackgroundLyricsScreens ?? Array.Empty<string>();
        var targets = new List<System.Windows.Forms.Screen>();
        foreach (var key in wanted)
        {
            var screen = Zilux2.Wallpaper.MonitorCatalog.Find(screens, key);
            if (screen is null || targets.Contains(screen))
            {
                continue;
            }

            targets.Add(screen);
        }

        if (targets.Count == 0)
        {
            var primary = screens.FirstOrDefault(candidate => candidate.Primary) ?? screens.FirstOrDefault();
            if (primary is not null)
            {
                targets.Add(primary);
            }
        }

        return targets;
    }

    private void CreateBackgroundLyricsWindow(Microsoft.Web.WebView2.Core.CoreWebView2Environment environment, System.Windows.Forms.Screen screen)
    {
        var bounds = screen.Bounds;
        var window = new DesktopBackgroundWindow(
            environment, _settings!, _plan, bounds.X, bounds.Y, bounds.Width, bounds.Height, screen.DeviceName);
        window.Closed += OnBackgroundLyricsClosed;
        window.InitFailed += OnBackgroundLyricsInitFailed;
        window.LyricEffectsRequested += () =>
        {
            if (_host is not null) window.PostJson(_host.BackgroundLyricEffectsSnapshot());
        };
        window.PlaybackCommandRequested += (action, positionMs, queueIndex, volume) =>
            _host?.SendPlaybackCommand(action, positionMs, queueIndex, volume);
        window.UiCommandRequested += (action) =>
        {
            if (action != "quickSettings") return;
            // 背景页没有主窗口的快捷设置节点：先把主窗口从托盘/最小化恢复，再让页面开面板。
            Dispatcher.BeginInvoke(new Action(() =>
            {
                ShowFromTray();
                _host?.SendUiCommand("quickSettings");
            }));
        };
        _backgroundLyricsWindows[screen.DeviceName] = window;
        window.Show();
        // 场景页可能在 online 事件之后才打开：把最近一次端点补发过去（B04）。
        window.PostOnlineInfo(_lastOnlineJson);
        // 媒体快照同理：没有这次补发，背景页首次打开时话语队列为空、AM 光也没有频谱。
        if (!string.IsNullOrEmpty(_lastMediaJson)) window.PostMediaJson(_lastMediaJson);
        HostLog.Info(
            $"[bgLyrics] desktop background window shown screen={Zilux2.Wallpaper.MonitorCatalog.Short(screen.DeviceName)} bounds={bounds.X},{bounds.Y} {bounds.Width}x{bounds.Height} total={_backgroundLyricsWindows.Count}");
    }

    internal void RefreshBackgroundLyricEffects()
    {
        if (_backgroundLyricsWindows.Count == 0 || _host is null) return;
        var snapshot = _host.BackgroundLyricEffectsSnapshot();
        foreach (var window in _backgroundLyricsWindows.Values) window.PostJson(snapshot);
    }

    internal void ForwardToBackgroundLyrics(string json)
    {
        _lastMediaJson = json;
        foreach (var window in _backgroundLyricsWindows.Values)
        {
            window.PostMediaJson(json);
        }
    }

    /// <summary>主 WebView 收到 online 端点时同步给背景歌词场景（B04）；窗口未开先缓存。</summary>
    internal void ForwardOnlineToBackgroundLyrics(string? json)
    {
        if (string.IsNullOrEmpty(json))
        {
            return;
        }

        _lastOnlineJson = json;
        foreach (var window in _backgroundLyricsWindows.Values)
        {
            window.PostOnlineInfo(json);
        }
    }

    /// <summary>页面播放状态变化 → 托盘菜单文案同步（B23）。</summary>
    internal void NotifyPlaybackState(bool playing)
    {
        App.Tray?.UpdatePlaybackState(playing);
        // 「和音乐抢声音时」：音乐一放就把壁纸音轨压下去，停播再涨回来。
        // 这里拿到的是页面报上来的播放状态（smtc 消息），比轮询音频输出可靠。
        _wallpaperHost?.NotifyMusicPlaying(playing);
    }

    /// <summary>把当前壁纸状态推给托盘菜单。</summary>
    private void NotifyWallpaperState()
    {
        if (App.Tray is null) return;
        var (title, paused, running) = WallpaperTrayState();
        App.Tray.UpdateWallpaperState(title, paused, running);
    }


    /// <summary>托盘「解锁桌面歌词」：锁定后窗口鼠标穿透，右键菜单点不到，只能从这里解锁（P2-03）。</summary>
    internal void UnlockDesktopLyrics()
    {
        var window = _desktopLyricsSurface;
        if (window is not null)
        {
            window.SetLocked(false);
            return;
        }

        try
        {
            using var document = JsonDocument.Parse("{\"general\":{\"desktopLyricsLocked\":false}}");
            _settings?.Patch(document.RootElement);
        }
        catch (Exception exception)
        {
            HostLog.Warn($"[lyrics] unlock failed: {exception.Message}");
        }
    }

    /// <summary>托盘「设置…」：先把主窗口带回前台，再让页面打开设置页（P3-08）。</summary>
    internal void OpenSettingsFromTray()
    {
        ShowFromTray();
        SendCommand("openSettings");
    }

    /// <summary>背景窗口 WebView2 初始化失败：回滚开关，避免留下一个空白壁纸窗（B09）。</summary>
    private void OnBackgroundLyricsInitFailed()
    {
        HostLog.Warn("[bgLyrics] init failed, disabling background lyrics");
        Dispatcher.BeginInvoke(new Action(() =>
        {
            try
            {
                using var document = JsonDocument.Parse("{\"general\":{\"backgroundLyrics\":false}}");
                _settings?.Patch(document.RootElement);
            }
            catch (Exception exception)
            {
                HostLog.Warn($"[bgLyrics] rollback backgroundLyrics failed: {exception.Message}");
            }
        }));
    }

    private void OnBackgroundLyricsClosed(object? sender, EventArgs e)
    {
        foreach (var pair in _backgroundLyricsWindows.ToArray())
        {
            if (!ReferenceEquals(pair.Value, sender))
            {
                continue;
            }

            _backgroundLyricsWindows.Remove(pair.Key);
            HostLog.Info($"[bgLyrics] desktop background window closed screen={Zilux2.Wallpaper.MonitorCatalog.Short(pair.Key)}");
        }
    }

    /// <summary>显示器插拔/分辨率变化：屏矩形变了，全部重建一次（延迟一点，等 Explorer 把桌面层布局好）。</summary>
    private async void OnDisplaySettingsChanged(object? sender, EventArgs e)
    {
        if (_isExiting || _settings?.BackgroundLyricsEnabled != true)
        {
            return;
        }

        try
        {
            await Task.Delay(400);
            if (_isExiting || _settings?.BackgroundLyricsEnabled != true)
            {
                return;
            }

            HostLog.Info("[bgLyrics] display settings changed, rebuilding background windows");
            CloseBackgroundLyrics();
            await Task.Delay(200);
            ApplyBackgroundLyricsSettings();
            // 屏矩形变了，设置里的多选屏文案（分辨率）跟着刷新。
            _host?.PostScreens();
        }
        catch (Exception exception)
        {
            HostLog.Warn($"[bgLyrics] display rebuild failed: {exception.Message}");
        }
    }

    private async void OnShellRestarted()
    {
        HostLog.Info("[bgLyrics] shell restarted (TaskbarCreated)");
        if (_isExiting)
        {
            // 退出流程中不再重建壁纸窗（B20）。
            return;
        }

        if (_settings?.BackgroundLyricsEnabled != true)
        {
            return;
        }

        // 旧窗口已经随 Progman 一起销毁，重建并重新挂到新的桌面层。
        CloseBackgroundLyrics();

        // WebView2 的 controller 销毁和共用 environment 上的新建有竞态：立刻重建偶发
        // InvalidCastException（QueryInterface 拿到已失效的 controller），先让旧的完全收尾。
        try
        {
            await Task.Delay(700);
            if (_settings?.BackgroundLyricsEnabled == true)
            {
                ApplyBackgroundLyricsSettings();
            }
        }
        catch (Exception exception)
        {
            HostLog.Error("[bgLyrics] shell restart rebuild failed", exception);
        }
    }

    private void CloseBackgroundLyrics()
    {
        if (_backgroundLyricsWindows.Count == 0)
        {
            return;
        }

        foreach (var key in _backgroundLyricsWindows.Keys.ToArray())
        {
            CloseBackgroundLyricsWindow(key);
        }
    }

    private void CloseBackgroundLyricsWindow(string key)
    {
        if (!_backgroundLyricsWindows.TryGetValue(key, out var window))
        {
            return;
        }

        _backgroundLyricsWindows.Remove(key);
        window.Closed -= OnBackgroundLyricsClosed;
        try
        {
            window.Close();
        }
        catch (Exception exception)
        {
            // Explorer 重启时父窗口先被销毁，这里再 Close 可能抛「窗口已关闭」。
            HostLog.Warn($"[bgLyrics] close background window failed screen={Zilux2.Wallpaper.MonitorCatalog.Short(key)}: {exception.Message}");
        }

        // Close 失败时窗口对象可能还没走过 OnClosed（HWND 已被 Explorer 连带销毁），
        // 这里补一次释放并抑制 HwndHost 终结器，避免终结器线程上的 COM 异常终止进程。
        window.DisposeBrowser();

        HostLog.Info($"[bgLyrics] desktop background window hidden screen={Zilux2.Wallpaper.MonitorCatalog.Short(key)}");
    }

    private void OnStateChanged(object? sender, EventArgs e)
    {
        var maximized = IsMaximized;
        var wasMinimized = _lastWindowState == WindowState.Minimized;
        _lastWindowState = WindowState;
        HostLog.Info($"window.state maximized={maximized}");
        _host?.PostWindowState(maximized);

        // Feature frames are only worth producing while the stage is actually on screen.
        UpdateAudioPauseState();
        if (WindowState == WindowState.Minimized)
        {
            // P1-10：主窗最小化后停止 AirPlay 推流，避免继续占用接收端/网络。
            StopAirPlayStreaming("minimize");

            // 前台时切歌被跳过了（用户看得见主界面），最小化后补一条，否则这一首就再也不会出现。
            if (OsdEffectiveEnabled && _lastShownKey != _lastTrackKey && _lastMediaState is { } media && !string.IsNullOrWhiteSpace(media.Title))
            {
                _lastShownKey = _lastTrackKey;
                _lastShownAsTransition = media.Transitioning;
                var osd = EnsureSystemAudioOsd();
                osd.SetWorkArea(MonitorWorkAreaDip());
                osd.ShowTrack(media.Title, media.Artist, media.Playing, media.CoverUrl, media.Transitioning,
                    media.PositionMs, media.DurationMs, _osdLyricLine);
            }
        }
        else if (wasMinimized)
        {
            // 从最小化恢复（任务栏点击/托盘）：WebView2 的子 HWND 偶尔不跟着重画，表现
            // 为只剩一块窗口底色的空壳。顶一下 WebView2 表面，逼它重新排列并重绘。
            _host?.RefreshSurface();
        }

        if (!maximized)
        {
            Dispatcher.BeginInvoke(DispatcherPriority.Loaded, new Action(ApplyMaximizedInset));
            // Keep the rect the user would expect to come back to, including when the window was
            // maximized/restored by Windows itself (Win+Up / taskbar) instead of the page buttons.
            if (!_fullscreen && !_restoringFullscreen && _windowAnim is null && _hwnd != IntPtr.Zero &&
                NativeMethods.GetWindowRect(_hwnd, out var normalRect))
            {
                _restoreRect = normalRect;
                _hasRestoreRect = true;
            }

            // The saved normal rect can be off screen (monitor unplugged, resolution change);
            // WPF restores it verbatim, so re-clamp it once the state is settled.
            if (!_fullscreen && !_restoringFullscreen)
            {
                Dispatcher.BeginInvoke(DispatcherPriority.Background, new Action(ClampWindowToWorkArea));
            }
        }
        else
        {
            // Win11 给最大化窗口加了一圈 invisible border（本机 96 DPI 8 px）：MINMAXINFO 只声明
            // 工作区大小，系统仍会把这圈外扩加上去；我们的 WM_NCCALCSIZE 让客户区等于整窗，
            // 于是内容被推出屏幕（用户看到「顶部露不出来」）。状态落定后把矩形对齐回工作区。
            Dispatcher.BeginInvoke(DispatcherPriority.Loaded, new Action(ApplyMaximizedInset));
        }

        Dispatcher.BeginInvoke(DispatcherPriority.Background, new Action(ApplyWindowCornerRegion));
    }

    private void UpdateAudioPauseState()
    {
        // 隐藏到托盘时窗口仍是 Normal，必须显式算进去（B12）。
        _audio?.SetPaused(_isHiddenToTray || WindowState == WindowState.Minimized);
    }

    private void StopAirPlayStreaming(string reason)
    {
        var airplay = _airplay;
        if (airplay is null)
        {
            return;
        }

        try
        {
            HostLog.Info($"[airplay] disconnect reason={reason}");
            airplay.Disconnect();
        }
        catch (Exception exception)
        {
            HostLog.Warn($"[airplay] disconnect failed reason={reason}: {exception.Message}");
        }
    }

    private void OnClosed(object? sender, EventArgs e)
    {
        CloseBackgroundLyrics();
        DisposeLiveLyricsOutput();

        StopWallpaperHost(notify: false);

        _systemAudioWatch?.Stop();
        _systemAudioWatch = null;
        _mixerRefresh?.Stop();
        _mixerRefresh = null;
        _osdFullscreenWatch?.Stop();
        _osdFullscreenWatch = null;
        _colorScheduleWatch?.Stop();
        _colorScheduleWatch = null;
        try
        {
            Microsoft.Win32.SystemEvents.DisplaySettingsChanged -= OnDisplaySettingsChanged;
            Microsoft.Win32.SystemEvents.UserPreferenceChanged -= OnUserPreferenceChanged;
            Microsoft.Win32.SystemEvents.TimeChanged -= OnSystemClockChanged;
            Microsoft.Win32.SystemEvents.PowerModeChanged -= OnSystemPowerModeChanged;
        }
        catch
        {
            // 系统事件服务可能已在关机阶段停止，退订失败不影响关闭流程。
        }

        _volumeKeyHook?.Dispose();
        _volumeKeyHook = null;
        if (_systemAudioOsd is not null)
        {
            _systemAudioOsd.Close();
            _systemAudioOsd = null;
        }

        if (_settings is not null)
        {
            _settings.ShortcutsChanged -= OnShortcutsChanged;
            _settings.OsdChanged -= OnOsdSettingsChanged;
            _settings.AppearanceChanged -= OnAppearanceSettingsChanged;
            _settings.LiveLyricsChanged -= OnLiveLyricsSettingsChanged;
        }

        App.ArmShutdownWatchdog();
        _mediaKeyHook?.Dispose();
        _mediaKeyHook = null;
        _hotkeyHook?.Dispose();
        _hotkeyHook = null;
        _mouseNavHook?.Dispose();
        _mouseNavHook = null;
        HostLog.Info("window.closed dispose begin");
        try
        {
            _host?.Dispose();
        }
        finally
        {
            _host = null;
            HostLog.Info("window.closed dispose end");
            HostLog.Info("window.closed");
        }

        if (!_isExiting)
        {
            // 走到这里说明窗口是「真关闭」而不是隐藏（例如托盘不可用时关闭），
            // OnExplicitShutdown 下必须显式 Shutdown，否则进程会没有窗口地挂着。
            _isExiting = true;
            Dispatcher.BeginInvoke(new Action(() => System.Windows.Application.Current?.Shutdown()),
                DispatcherPriority.Normal);
        }
    }

    // 页面把当前主背景色报上来，宿主用它给 6px 的窗口边条上色，
    // 这样边条和页面背景融合，不会再出现与页面不一致的黑框/白框。
    public void SetChromeColor(string? hex)
    {
        if (string.IsNullOrWhiteSpace(hex)) return;
        try
        {
            var color = (Color)ColorConverter.ConvertFromString(hex)!;
            var brush = new SolidColorBrush(color);
            brush.Freeze();
            if (_startupRevealed)
            {
                Background = brush;
                RootGrid.Background = brush;
            }
            HostLog.Info($"window.chromeColor {hex}");
        }
        catch (Exception exception)
        {
            HostLog.Warn($"window.chromeColor ignored: {hex} ({exception.GetType().Name})");
        }
    }

    /// <summary>
    /// 页面已按设置与 Windows 实际偏好解析出明暗；用它即时同步原生灵动岛，
    /// 包括只改了 Zilux2 的「浅色 / 深色」而系统主题未变化的场景。
    /// </summary>
    public void SyncThemeFromPage(bool dark)
    {
        _systemAudioOsd?.SetThemeDark(dark);
    }

    /// <summary>原生侧（灵动岛、启动底色）按当前设置解析此刻明暗，含自动定时与日出日落时段。</summary>
    private bool ResolveNativeDark()
    {
        return _settings?.IsAppDarkNow()
            ?? AppearanceSettings.IsColorModeDark(AppearanceSettings.ColorModeSystem);
    }

    /// <summary>外观设置变化后重排下一次定时切换；非定时模式不保留计时器。</summary>
    private void OnAppearanceSettingsChanged()
    {
        if (_isExiting || Dispatcher.HasShutdownStarted || Dispatcher.HasShutdownFinished)
        {
            return;
        }

        if (!Dispatcher.CheckAccess())
        {
            Dispatcher.BeginInvoke(new Action(OnAppearanceSettingsChanged));
            return;
        }

        _systemAudioOsd?.SetThemeDark(ResolveNativeDark());
        ArmColorScheduleWatch();
    }

    private void ArmColorScheduleWatch()
    {
        _colorScheduleWatch?.Stop();
        if (_settings is null ||
            (_settings.ColorMode != AppearanceSettings.ColorModeSchedule &&
             _settings.ColorMode != AppearanceSettings.ColorModeSun) ||
            _isExiting || Dispatcher.HasShutdownStarted || Dispatcher.HasShutdownFinished)
        {
            return;
        }

        var now = DateTime.Now;
        var mode = _settings.ColorMode;
        var dayStart = mode == AppearanceSettings.ColorModeSun ? _settings.SunriseTime : _settings.DayStartTime;
        var nightStart = mode == AppearanceSettings.ColorModeSun ? _settings.SunsetTime : _settings.NightStartTime;
        if (mode == AppearanceSettings.ColorModeSun)
        {
            // 与界面及 IsAppDarkNow 一致：缓存缺失/非法时按默认 07:00–19:00 排程。
            var effective = ColorSchedule.ResolveSunSchedule(dayStart, nightStart);
            dayStart = effective.DayStartTime;
            nightStart = effective.NightStartTime;
        }

        var next = ColorSchedule.NextTransition(now, dayStart, nightStart);
        var delay = next.At - now;
        if (delay < TimeSpan.FromMilliseconds(20))
        {
            delay = TimeSpan.FromMilliseconds(20);
        }

        if (_colorScheduleWatch is null)
        {
            var timer = new DispatcherTimer(DispatcherPriority.Background) { Interval = delay };
            timer.Tick += OnColorScheduleTick;
            _colorScheduleWatch = timer;
        }
        else
        {
            _colorScheduleWatch.Interval = delay;
        }

        _colorScheduleWatch.Start();
        HostLog.Info($"[theme] schedule armed dark={next.Dark} at={next.At:yyyy-MM-dd HH:mm:ss} waitMs={(long)delay.TotalMilliseconds}");
    }

    private void OnColorScheduleTick(object? sender, EventArgs e)
    {
        _colorScheduleWatch?.Stop();
        if (_settings is null || _isExiting || Dispatcher.HasShutdownStarted || Dispatcher.HasShutdownFinished)
        {
            return;
        }

        var dark = ResolveNativeDark();
        _systemAudioOsd?.SetThemeDark(dark);
        HostLog.Info($"[theme] schedule fired dark={(dark ? 1 : 0)}");
        ArmColorScheduleWatch();
    }

    private void OnSystemClockChanged(object? sender, EventArgs e)
    {
        // 时间可能往前/往后跳，原计时器的相对时长已经不可信；统一回到 UI 线程重算。
        OnAppearanceSettingsChanged();
    }

    private void OnSystemPowerModeChanged(object? sender, PowerModeChangedEventArgs e)
    {
        if (e.Mode == PowerModes.Resume) OnAppearanceSettingsChanged();
    }

    /// <summary>
    /// 「跟随系统」时，Windows 的“应用使用深色模式”变化可能发生在窗口隐藏到托盘、页面未激活时。
    /// 由原生事件兜底重新读取同一偏好；手动浅色 / 深色模式忽略系统变化。
    /// </summary>
    private void OnUserPreferenceChanged(object? sender, Microsoft.Win32.UserPreferenceChangedEventArgs e)
    {
        if (_settings is null || _settings.ColorMode != AppearanceSettings.ColorModeSystem ||
            Dispatcher.HasShutdownStarted || Dispatcher.HasShutdownFinished)
        {
            return;
        }

        try
        {
            Dispatcher.BeginInvoke(DispatcherPriority.Background, new Action(() =>
            {
                if (_settings.ColorMode != AppearanceSettings.ColorModeSystem) return;
                _systemAudioOsd?.SetThemeDark(AppearanceSettings.IsColorModeDark(AppearanceSettings.ColorModeSystem));
            }));
        }
        catch (TaskCanceledException)
        {
            // 窗口关闭时调度器可能已停止。
        }
    }

    /// <summary>在线下载完成：通知 WebViewHost 刷新本地曲库视图。</summary>
    public void NotifyDownloadedFile(string path)
    {
        HostLog.Info($"[download] file ready {path}");
        _host?.NotifyDownloadedFile(path);
    }

    public void ToggleMaximize()
    {
        CancelPendingDrag("toggleMaximize");
        if (_fullscreen)
        {
            ExitFullscreen();
            return;
        }
        if (!IsMaximized)
        {
            if (_hwnd != IntPtr.Zero && NativeMethods.GetWindowRect(_hwnd, out var current))
            {
                _restoreRect = current;
                _hasRestoreRect = true;
            }

            WindowState = WindowState.Maximized;
            HostLog.Info("window.compositor maximize");
        }
        else
        {
            var target = _hasRestoreRect ? _restoreRect : RestoreRectInPixels(CurrentWindowRect());
            WindowState = WindowState.Normal;
            if (target.Right > target.Left && target.Bottom > target.Top)
            {
                TrySetWindowRect(target.Left, target.Top, target.Right - target.Left, target.Bottom - target.Top);
            }

            HostLog.Info("window.compositor restore");
        }
    }

    // ---------------------------------------------------------------------------------------
    // 真·全屏（页面顶栏按钮）：窗口矩形直接铺到当前显示器完整边界，临时 Topmost 盖住任务栏。
    // 与迷你态互斥；退出时还原进入前的普通/最大化状态、Topmost、最小最大尺寸与圆角。
    // ---------------------------------------------------------------------------------------
    public void ToggleFullscreen()
    {
        if (!Dispatcher.CheckAccess())
        {
            Dispatcher.BeginInvoke(new Action(ToggleFullscreen), DispatcherPriority.Normal);
            return;
        }

        CancelPendingDrag("toggleFullscreen");
        if (_miniMode || _miniAnimating)
        {
            return;
        }

        if (_fullscreen)
        {
            ExitFullscreen();
        }
        else
        {
            EnterFullscreen();
        }
    }

    private void EnterFullscreen()
    {
        if (_fullscreen || _hwnd == IntPtr.Zero)
        {
            return;
        }

        _fullscreenSavedState = WindowState == WindowState.Minimized ? WindowState.Normal : WindowState;
        _fullscreenSavedTopmost = Topmost;
        _fullscreenSavedMinWidth = MinWidth;
        _fullscreenSavedMinHeight = MinHeight;
        _fullscreenSavedMaxWidth = MaxWidth;
        _fullscreenSavedMaxHeight = MaxHeight;
        var current = CurrentWindowRect();
        var restore = _fullscreenSavedState == WindowState.Normal
            ? current
            : (_hasRestoreRect ? _restoreRect : RestoreRectInPixels(current));
        _fullscreenRestoreRect = restore;
        _fullscreenHasRestoreRect = true;

        _fullscreen = true;
        if (WindowState != WindowState.Normal)
        {
            WindowState = WindowState.Normal;
        }

        Topmost = true;
        MinWidth = 0;
        MinHeight = 0;
        MaxWidth = double.PositiveInfinity;
        MaxHeight = double.PositiveInfinity;
        ApplyFullscreenBounds();
        RootGrid.Margin = new Thickness(0);
        ApplyWindowCornerPreference();
        ApplyWindowCornerRegion();
        _host?.NotifyFullscreen(true);
        _host?.RefreshSurface();
        HostLog.Info($"window.fullscreen enter state={_fullscreenSavedState}");
    }

    private void ApplyFullscreenBounds()
    {
        if (!_fullscreen || _hwnd == IntPtr.Zero)
        {
            return;
        }

        var monitor = NativeMethods.MonitorFromWindow(_hwnd, NativeMethods.MonitorDefaultToNearest);
        if (monitor == IntPtr.Zero)
        {
            return;
        }

        var info = new NativeMethods.MonitorInfo { Size = Marshal.SizeOf<NativeMethods.MonitorInfo>() };
        if (!NativeMethods.GetMonitorInfo(monitor, ref info))
        {
            return;
        }

        var rect = info.Monitor;
        // HWND_TOPMOST(-1) + ShowWindow：任务栏同为置顶窗，只有临时置顶的整屏窗口才能盖住它。
        NativeMethods.SetWindowPos(
            _hwnd,
            new IntPtr(-1),
            rect.Left,
            rect.Top,
            Math.Max(1, rect.Right - rect.Left),
            Math.Max(1, rect.Bottom - rect.Top),
            NativeMethods.SwpFrameChanged | 0x0040);
    }

    private void ExitFullscreen()
    {
        if (!_fullscreen)
        {
            return;
        }

        var savedState = _fullscreenSavedState;
        var restore = _fullscreenHasRestoreRect ? _fullscreenRestoreRect : RestoreRectInPixels(CurrentWindowRect());
        _fullscreen = false;
        _restoringFullscreen = true;
        try
        {
            Topmost = _fullscreenSavedTopmost;
            if (savedState == WindowState.Maximized)
            {
                WindowState = WindowState.Normal;
                if (restore.Right > restore.Left && restore.Bottom > restore.Top)
                {
                    TrySetWindowRect(restore.Left, restore.Top, restore.Right - restore.Left, restore.Bottom - restore.Top);
                }

                _restoreRect = restore;
                _hasRestoreRect = _fullscreenHasRestoreRect;
                WindowState = WindowState.Maximized;
            }
            else
            {
                WindowState = WindowState.Normal;
                if (restore.Right > restore.Left && restore.Bottom > restore.Top)
                {
                    TrySetWindowRect(restore.Left, restore.Top, restore.Right - restore.Left, restore.Bottom - restore.Top);
                }
            }

            MinWidth = _fullscreenSavedMinWidth;
            MinHeight = _fullscreenSavedMinHeight;
            MaxWidth = _fullscreenSavedMaxWidth;
            MaxHeight = _fullscreenSavedMaxHeight;
        }
        finally
        {
            _restoringFullscreen = false;
        }

        Dispatcher.BeginInvoke(DispatcherPriority.Loaded, new Action(() =>
        {
            if (!_isHiddenToTray && !_miniMode && !_miniAnimating && !_fullscreen)
            {
                ApplyMaximizedInset();
                ApplyWindowCornerPreference();
                ApplyWindowCornerRegion();
                if (WindowState == WindowState.Normal)
                {
                    ClampWindowToWorkArea();
                }
            }

            _host?.RefreshSurface();
            _host?.NotifyFullscreen(false);
        }));
        HostLog.Info($"window.fullscreen exit state={savedState}");
    }

    public void MinimizeFromPage()
    {
        CancelPendingDrag("minimize");

        WindowState = WindowState.Minimized;
        HostLog.Info("window.compositor minimize");
    }

    /// <summary>
    /// 页面标题栏的关闭按钮：默认隐藏到托盘（后台继续播放），不销毁窗口/WebView2；
    /// 设置 → 通用 → 关闭按钮 选「直接退出」时走 <see cref="ExitApplication"/>。
    /// </summary>
    public void CloseFromPage()
    {
        CancelPendingDrag("close");

        if (_closePending || _isHiddenToTray) return;

        if (_isExiting)
        {
            Close();
            return;
        }

        if (string.Equals(_settings?.CloseAction, GeneralSettings.CloseActionExit, StringComparison.Ordinal))
        {
            HostLog.Info("window.close -> exit");
            ExitApplication("closeButton");
            return;
        }

        _closePending = true;
        HideToTray();
        HostLog.Info("window.close -> tray");
    }

    // ---------------------------------------------------------------------------------------
    // 迷你播放器模式
    // ---------------------------------------------------------------------------------------

    /// <summary>窗口当前是否处于迷你播放器模式。</summary>
    internal bool IsMiniMode => _miniMode;

    /// <summary>
    /// 页面命令 window.miniMode 的宿主实现：开启时保存原 bounds/WindowState/Topmost/MinWidth，
    /// 切到紧凑尺寸（默认 420×120，最小宽 360）置顶并吸附到当前显示器工作区右下角（留安全边距）；
    /// 关闭时精确还原。成功后通过 WebViewHost 回推 window/miniMode 事件。
    /// </summary>
    public void SetMiniMode(bool enabled, double width, double height)
    {
        if (!Dispatcher.CheckAccess())
        {
            Dispatcher.BeginInvoke(new Action(() => SetMiniMode(enabled, width, height)), DispatcherPriority.Normal);
            return;
        }

        if (_miniAnimating)
        {
            // 过渡中来新指令：立即收尾当前动画，从当前实际 rect 重新开始，避免状态错位。
            StopWindowMotion();
            _miniAnimating = false;
        }

        if (enabled == _miniMode)
        {
            // 已经在迷你态：允许按内容宽度微调（歌名/歌手变长变短时页面会重发）。
            if (enabled && width > 0) ResizeMiniWidth(width);
            // 重复指令只补推一次状态：页面导航回来时也会在 ready 里对齐。
            _host?.NotifyMiniMode(_miniMode);
            return;
        }

        if (enabled)
        {
            EnterMiniMode(width, height);
        }
        else
        {
            ExitMiniMode();
        }
    }

    /// <summary>
    /// 迷你小窗的两态：扁条（420×120）与方形封面（352×352）。
    /// 只改窗口尺寸，右下角锚点保持不动；页面自己负责两种形态的排版。
    /// </summary>
    public void SetMiniCover(bool expanded)
    {
        if (!Dispatcher.CheckAccess())
        {
            Dispatcher.BeginInvoke(new Action(() => SetMiniCover(expanded)));
            return;
        }

        if (!_miniMode || expanded == _miniCoverExpanded) return;
        _miniCoverExpanded = expanded;

        // 方形封面比扁条高，窗口约束要先放宽，否则 Min/Max 会把尺寸夹回去（表现为点了没反应）。
        var targetWidth = expanded
            ? Math.Max(MiniCoverSizeDip, Math.Min(MinWidth, MiniCoverSizeDip))
            : Math.Clamp(Width, MiniMinWidthDip, 900);
        var targetHeight = expanded ? MiniCoverSizeDip : MiniDefaultHeightDip;
        var right = Left + Width;
        var bottom = Top + Height;

        MinWidth = Math.Min(MinWidth, targetWidth);
        MinHeight = Math.Min(MinHeight, targetHeight);
        MaxWidth = Math.Max(MaxWidth, targetWidth);
        MaxHeight = Math.Max(MaxHeight, targetHeight);

        try
        {
            Width = targetWidth;
            Height = targetHeight;
            Left = right - targetWidth;
            Top = bottom - targetHeight;
        }
        catch (Exception error)
        {
            HostLog.Warn($"window.miniCover failed: {error.Message}");
            _miniCoverExpanded = !expanded;
            return;
        }

        _host?.NotifyMiniCover(expanded);
        HostLog.Info($"window.miniCover expanded={expanded} size={targetWidth}x{targetHeight}");
    }

    /// <summary>
    /// 迷你态下按内容宽度微调窗口：保持右边缘不动，宽度夹在 [360, 900]。
    /// </summary>
    private void ResizeMiniWidth(double width)
    {
        if (width <= 0) return;
        var target = Math.Clamp(width, 360, 900);
        if (Math.Abs(Width - target) < 1) return;
        var right = Left + Width;
        Width = target;
        Left = right - target;
    }

    private void EnterMiniMode(double width, double height)
    {
        CancelPendingDrag("miniMode");
        StopWindowMotion();
        if (_fullscreen)
        {
            ExitFullscreen();
        }

        _miniSavedWindowState = WindowState == WindowState.Minimized ? WindowState.Normal : WindowState;
        _miniSavedTopmost = Topmost;
        _miniSavedMinWidth = MinWidth;
        _miniSavedMinHeight = MinHeight;
        _miniSavedRestoreRect = _restoreRect;
        _miniSavedHasRestoreRect = _hasRestoreRect;

        var (scaleX, scaleY) = CurrentDpiScale();
        var (presetWidthDip, presetHeightDip) = (_settings?.MiniSize) switch
        {
            AppearanceSettings.MiniSizeCompact => (MiniCompactWidthDip, MiniCompactHeightDip),
            AppearanceSettings.MiniSizeWide => (MiniWideWidthDip, MiniWideHeightDip),
            _ => (MiniDefaultWidthDip, MiniDefaultHeightDip),
        };
        var widthDip = width > 0 ? Math.Clamp(width, MiniMinWidthDip, 1600) : presetWidthDip;
        var heightDip = height > 0 ? Math.Clamp(height, MiniMinHeightDip, 900) : presetHeightDip;
        var pixelWidth = Math.Max(1, (int)Math.Round(widthDip * scaleX));
        var pixelHeight = Math.Max(1, (int)Math.Round(heightDip * scaleY));

        var reference = CurrentWindowRect();
        // 最大化进入 mini 时，用 RestoreBounds 当作退出目标，退出后才能回到最大化前的尺寸再最大化。
        _miniRestoreRect = _miniSavedWindowState == WindowState.Maximized
            ? RestoreRectInPixels(reference)
            : reference;
        _miniHasRestoreRect = true;

        var work = WorkAreaOf(reference);
        var marginX = Math.Max(0, (int)Math.Round(MiniScreenMarginDip * scaleX));
        var marginY = Math.Max(0, (int)Math.Round(MiniScreenMarginDip * scaleY));
        var left = Math.Max(work.Left + marginX, work.Right - marginX - pixelWidth);
        var top = Math.Max(work.Top + marginY, work.Bottom - marginY - pixelHeight);

        MinWidth = MiniMinWidthDip;
        MinHeight = MiniMinHeightDip;
        Topmost = _settings?.MiniAlwaysOnTop ?? true;

        // 最大化/最小化或尚未拿到 HWND 时退化为即时落位；正常窗口用补间动画收缩，
        // 页面同时切到「悬浮小卡」过渡态（.is-mini-entering），视觉上像窗口被吸到角落。
        if (_hwnd == IntPtr.Zero || _miniSavedWindowState != WindowState.Normal)
        {
            if (WindowState != WindowState.Normal)
            {
                WindowState = WindowState.Normal;
            }
            if (!TrySetWindowRect(left, top, pixelWidth, pixelHeight))
            {
                ApplyRectInDip(left, top, pixelWidth, pixelHeight, scaleX, scaleY);
            }
            FinishEnterMiniMode(left, top, pixelWidth, pixelHeight, marginX, marginY);
            return;
        }

        var target = new NativeMethods.Rect
        {
            Left = left,
            Top = top,
            Right = left + pixelWidth,
            Bottom = top + pixelHeight,
        };
        _miniAnimating = true;
        BeginWindowMotion(
            reference,
            target,
            MiniEnterAnimationMs,
            EaseInOutCubic,
            () =>
            {
                _miniAnimating = false;
                FinishEnterMiniMode(left, top, pixelWidth, pixelHeight, marginX, marginY);
            });
        HostLog.Info(
            $"window.animate mini entering from={DescribeRect(reference)} to={left},{top} size={pixelWidth}x{pixelHeight}");
    }

    private void FinishEnterMiniMode(int left, int top, int pixelWidth, int pixelHeight, int marginX, int marginY)
    {
        _miniMode = true;
        HostLog.Info(
            $"window.miniMode enabled rect={left},{top} size={pixelWidth}x{pixelHeight} margin={marginX},{marginY}");
        ApplyMiniWindowRegion(true);
        _host?.NotifyMiniMode(true);
    }

    /// <summary>
    /// 迷你态把窗口裁剪成圆角，退出时恢复直角。页面在迷你态是「满窗卡片」，所以窗口圆角就是
    /// 卡片轮廓 —— 用户看到一张贴边的圆角小卡，而不是带主题底色的直角矩形窗口。
    /// 圆角半径按当前 DPI 缩放；SetWindowRgn 成功后区域归系统所有，不要再 DeleteObject。
    /// </summary>
    private void ApplyMiniWindowRegion(bool rounded)
    {
        if (_hwnd == IntPtr.Zero)
        {
            return;
        }

        if (!rounded)
        {
            NativeMethods.SetWindowRgn(_hwnd, IntPtr.Zero, true);
            return;
        }

        if (!NativeMethods.GetWindowRect(_hwnd, out var rect))
        {
            return;
        }

        var width = rect.Right - rect.Left;
        var height = rect.Bottom - rect.Top;
        if (width <= 0 || height <= 0)
        {
            return;
        }

        var (scaleX, scaleY) = CurrentDpiScale();
        var scale = Math.Max(scaleX, scaleY);
        var radius = Math.Max(4, (int)Math.Round(MiniCornerRadiusDip * scale));
        var region = NativeMethods.CreateRoundRectRgn(0, 0, width + 1, height + 1, radius * 2, radius * 2);
        if (region == IntPtr.Zero)
        {
            return;
        }

        NativeMethods.SetWindowRgn(_hwnd, region, true);
    }

    private void OnWindowSizeChanged(object? sender, SizeChangedEventArgs e)
    {
        // 迷你态允许用户继续拉伸小窗：尺寸一变就按新尺寸重做圆角，否则角会被裁掉/留直角。
        if (!_miniMode || _miniAnimating)
        {
            return;
        }

        ApplyMiniWindowRegion(true);
    }

    private void ExitMiniMode()
    {
        StopWindowMotion();
        _miniAnimating = false;
        // 先把窗口恢复成直角再长回去：圆角区域是按迷你尺寸裁的，直接放大只会把内容裁掉。
        ApplyMiniWindowRegion(false);

        var target = _miniRestoreRect;
        var hasTarget = _miniHasRestoreRect && target.Right > target.Left && target.Bottom > target.Top;
        var from = CurrentWindowRect();

        // 最大化来源或没有可用 rect：即时还原；普通窗口用补间动画长回去，
        // 页面同步播放 .is-mini-exiting 过渡态（小卡先浮动、再回到常驻播放条）。
        if (!hasTarget || _hwnd == IntPtr.Zero || _miniSavedWindowState == WindowState.Maximized)
        {
            FinishExitMiniMode(hasTarget, target);
            return;
        }

        _miniAnimating = true;
        BeginWindowMotion(
            from,
            target,
            MiniExitAnimationMs,
            EaseInOutCubic,
            () =>
            {
                _miniAnimating = false;
                FinishExitMiniMode(hasTarget, target);
            });
        HostLog.Info($"window.animate mini exiting from={DescribeRect(from)} to={DescribeRect(target)}");
    }

    private void FinishExitMiniMode(bool hasTarget, NativeMethods.Rect target)
    {
        var restored = hasTarget &&
                       TrySetWindowRect(target.Left, target.Top, target.Right - target.Left, target.Bottom - target.Top);
        if (!restored)
        {
            // 没有可用 rect（窗口还没显示过）：至少退回到普通状态，避免停在小尺寸。
            WindowState = WindowState.Normal;
            if (hasTarget)
            {
                var (scaleX, scaleY) = CurrentDpiScale();
                ApplyRectInDip(
                    target.Left,
                    target.Top,
                    target.Right - target.Left,
                    target.Bottom - target.Top,
                    scaleX,
                    scaleY);
            }
        }

        MinWidth = _miniSavedMinWidth;
        MinHeight = _miniSavedMinHeight;
        Topmost = _miniSavedTopmost;

        if (_miniSavedWindowState == WindowState.Maximized)
        {
            _restoreRect = target;
            _hasRestoreRect = hasTarget;
            WindowState = WindowState.Maximized;
        }
        else
        {
            _restoreRect = _miniSavedRestoreRect;
            _hasRestoreRect = _miniSavedHasRestoreRect;
        }

        _miniHasRestoreRect = false;
        _miniMode = false;
        // 退出迷你态后恢复普通窗口的圆角（Win10 的窗口区域在迷你态被裁成 16 DIP，先清掉）。
        Dispatcher.BeginInvoke(DispatcherPriority.Background, new Action(ApplyWindowCornerRegion));
        HostLog.Info(
            $"window.miniMode disabled restored={(hasTarget ? DescribeRect(target) : "none")} state={_miniSavedWindowState}");
        _host?.NotifyMiniMode(false);
    }

    /// <summary>
    /// appearance.miniSize / miniAlwaysOnTop 没有独立事件；页面每次 settings patch 后由宿主调用。
    /// 当前处于迷你态时原地重排尺寸/置顶，不重走 Enter/Exit（P3-12）。
    /// </summary>
    internal void ApplyMiniSettingsIfActive()
    {
        if (!Dispatcher.CheckAccess())
        {
            Dispatcher.BeginInvoke(new Action(ApplyMiniSettingsIfActive));
            return;
        }

        if (!_miniMode || _miniAnimating || _hwnd == IntPtr.Zero)
        {
            return;
        }

        var topmost = _settings?.MiniAlwaysOnTop ?? true;
        if (Topmost != topmost)
        {
            Topmost = topmost;
            HostLog.Info($"window.miniMode topmost={topmost}");
        }

        var (scaleX, scaleY) = CurrentDpiScale();
        var (widthDip, heightDip) = (_settings?.MiniSize) switch
        {
            AppearanceSettings.MiniSizeCompact => (MiniCompactWidthDip, MiniCompactHeightDip),
            AppearanceSettings.MiniSizeWide => (MiniWideWidthDip, MiniWideHeightDip),
            _ => (MiniDefaultWidthDip, MiniDefaultHeightDip),
        };
        if (!NativeMethods.GetWindowRect(_hwnd, out var current))
        {
            return;
        }

        var width = Math.Max(1, (int)Math.Round(widthDip * scaleX));
        var height = Math.Max(1, (int)Math.Round(heightDip * scaleY));
        if (current.Right - current.Left == width && current.Bottom - current.Top == height)
        {
            return;
        }

        var work = WorkAreaOf(current);
        var marginX = Math.Max(0, (int)Math.Round(MiniScreenMarginDip * scaleX));
        var marginY = Math.Max(0, (int)Math.Round(MiniScreenMarginDip * scaleY));
        var left = Math.Max(work.Left + marginX, work.Right - marginX - width);
        var top = Math.Max(work.Top + marginY, work.Bottom - marginY - height);
        if (!TrySetWindowRect(left, top, width, height))
        {
            ApplyRectInDip(left, top, width, height, scaleX, scaleY);
        }

        ApplyMiniWindowRegion(true);
        HostLog.Info($"window.miniMode resized size={width}x{height}");
    }

    private NativeMethods.Rect CurrentWindowRect()
    {
        if (_hwnd != IntPtr.Zero &&
            NativeMethods.GetWindowRect(_hwnd, out var current) &&
            current.Right > current.Left &&
            current.Bottom > current.Top)
        {
            return current;
        }

        var (scaleX, scaleY) = CurrentDpiScale();
        var left = (int)Math.Round(Left * scaleX);
        var top = (int)Math.Round(Top * scaleY);
        var width = Math.Max(1, (int)Math.Round(ActualWidth * scaleX));
        var height = Math.Max(1, (int)Math.Round(ActualHeight * scaleY));
        return new NativeMethods.Rect { Left = left, Top = top, Right = left + width, Bottom = top + height };
    }

    /// <summary>
    /// Win11 最大化会给窗口加一圈 invisible border：窗口矩形被撑到工作区外（本机 96 DPI 各 8 px），
    /// 而 WM_NCCALCSIZE 让客户区等于整窗，所以页面内容也被推出屏幕 —— 用户看到「顶部露不出来」。
    /// 最大化窗口的 SetWindowPos 会被系统按最大化重放，改不动矩形；这里改成给 RootGrid 让出
    /// 同样厚度的边距：窗口外扩多少，页面就内缩多少，屏幕上正好是内容贴边。
    /// </summary>
    private void ApplyMaximizedInset()
    {
        if (RootGrid is null)
        {
            return;
        }

        if (_fullscreen)
        {
            RootGrid.Margin = new Thickness(0);
            return;
        }

        if (_hwnd == IntPtr.Zero || !IsMaximized)
        {
            RootGrid.Margin = new Thickness(0);
            return;
        }

        var monitor = NativeMethods.MonitorFromWindow(_hwnd, NativeMethods.MonitorDefaultToNearest);
        if (monitor == IntPtr.Zero || !NativeMethods.GetWindowRect(_hwnd, out var window))
        {
            return;
        }

        var info = new NativeMethods.MonitorInfo { Size = Marshal.SizeOf<NativeMethods.MonitorInfo>() };
        if (!NativeMethods.GetMonitorInfo(monitor, ref info))
        {
            return;
        }

        var work = info.Work;
        var left = work.Left - window.Left;
        var top = work.Top - window.Top;
        var right = window.Right - work.Right;
        var bottom = window.Bottom - work.Bottom;
        if (left <= 0 && top <= 0 && right <= 0 && bottom <= 0)
        {
            RootGrid.Margin = new Thickness(0);
            return;
        }

        var (scaleX, scaleY) = CurrentDpiScale();
        RootGrid.Margin = new Thickness(
            Math.Max(0, left) / scaleX,
            Math.Max(0, top) / scaleY,
            Math.Max(0, right) / scaleX,
            Math.Max(0, bottom) / scaleY);
        HostLog.Info($"window.inset maximized {left},{top},{right},{bottom}");
    }

    private bool TrySetWindowRect(int left, int top, int width, int height)
    {
        if (_hwnd == IntPtr.Zero)
        {
            return false;
        }

        return NativeMethods.SetWindowPos(
            _hwnd,
            IntPtr.Zero,
            left,
            top,
            Math.Max(1, width),
            Math.Max(1, height),
            NativeMethods.SwpNoZOrder | NativeMethods.SwpNoActivate);
    }

    private void ApplyRectInDip(int left, int top, int width, int height, double scaleX, double scaleY)
    {
        var safeX = Math.Max(0.1, scaleX);
        var safeY = Math.Max(0.1, scaleY);
        Left = left / safeX;
        Top = top / safeY;
        Width = Math.Max(1, width) / safeX;
        Height = Math.Max(1, height) / safeY;
    }

    // ---------------------------------------------------------------------------------------
    // 后台常驻 / 托盘 / 全局热键
    // ---------------------------------------------------------------------------------------

    /// <summary>窗口当前是否隐藏在托盘（页面不可见，但进程、播放、热键都还在）。</summary>
    internal bool IsHiddenToTray => _isHiddenToTray;

    /// <summary>最近一次页面报上来的曲目信息（托盘提示卡片用它显示当前歌名 / 歌手与封面配色）。</summary>
    internal Zilux2.Media.MediaState? CurrentMediaState => _lastMediaState;

    /// <summary>第一次隐藏到托盘时触发，托盘服务用它弹一次气泡提示（只弹一次）。</summary>
    internal event EventHandler? HiddenToTray;

    /// <summary>
    /// 任意关闭来源（页面按钮、Alt+F4、系统关机除外）都先经过这里：未在真正退出就取消关闭并隐藏。
    /// </summary>
    private void OnClosing(object? sender, System.ComponentModel.CancelEventArgs e)
    {
        // 契约自测脚本用 WM_CLOSE 判定进程退出；测试模式跳过「关闭即隐藏到托盘」（P2-02）。
        if (Environment.GetEnvironmentVariable("ZILUX2_SELFTEST") == "1")
        {
            _isExiting = true;
            UnregisterHotkeys();
            Dispatcher.BeginInvoke(new Action(() => System.Windows.Application.Current?.Shutdown()), DispatcherPriority.Normal);
            return;
        }

        if (_isExiting)
        {
            // 真退出路径：此时 HWND 还没销毁，先记窗口位置，再注销全局热键。
            PersistMainWindowBounds();
            UnregisterHotkeys();
            return;
        }

        if (App.Tray is null)
        {
            // 托盘不可用（初始化失败）：隐藏后就没有找回窗口的入口，直接放行关闭，
            // OnClosed 再显式 Shutdown，避免留下无窗口进程。
            HostLog.Warn("tray.unavailable close");
            PersistMainWindowBounds();
            return;
        }

        e.Cancel = true;
        if (_isHiddenToTray)
        {
            return;
        }

        // 关闭已经在进行中（Closing 期间 Hide 会再触发一轮），丢到 dispatcher 下一拍隐藏。
        Dispatcher.BeginInvoke(new Action(HideToTray));
    }

    /// <summary>隐藏主窗口到托盘；UI 线程调用，幂等。</summary>
    internal void HideToTray()
    {
        _closePending = false;
        if (_isExiting || _isHiddenToTray)
        {
            return;
        }

        if (_fullscreen)
        {
            ExitFullscreen();
        }

        PersistMainWindowBounds();
        _isHiddenToTray = true;
        try
        {
            // 不能真的 Hide()/最小化：WebView2 里的页面会变成 document.hidden，
            // Chromium 随即暂停媒体播放与计时器 —— 表现就是「状态显示在播、却没声音」，
            // 必须把窗口点回前台才恢复。改成挪到屏幕外，页面始终 visible。
            _parkedLeft = Left;
            _parkedTop = Top;
            ShowInTaskbar = false;
            WindowState = WindowState.Normal;
            Left = SystemParameters.VirtualScreenLeft - Math.Max(ActualWidth, 800) - 4000;
            Top = SystemParameters.VirtualScreenTop;
            Show();
            HostLog.Info($"tray.hide parked offscreen left={Left:0} top={Top:0}");
            // 停放期间整窗离屏，页面里的壁纸 <video> 没必要继续解码（1080p 约一个核）。
            _host?.PostTrayParked(true);
        }
        catch (Exception exception)
        {
            _isHiddenToTray = false;
            HostLog.Error("tray.hide failed", exception);
            return;
        }

        // 隐藏到托盘不再暂停音频：用户要的是后台继续放。
        StopAirPlayStreaming("hide");
        HiddenToTray?.Invoke(this, EventArgs.Empty);
    }

    /// <summary>从托盘恢复主窗口：Show + 最小化则还原 + 激活。</summary>
    internal void ShowFromTray()
    {
        if (_isExiting)
        {
            return;
        }

        try
        {
            if (WindowState == WindowState.Minimized)
            {
                WindowState = WindowState.Normal;
            }

            // 从「屏幕外停靠」回来：先把位置放回原处，并让页面恢复壁纸解码。
            if (_parkedLeft != 0)
            {
                Left = _parkedLeft;
                Top = _parkedTop;
                _parkedLeft = 0;
            }

            _host?.PostTrayParked(false);

            ShowInTaskbar = true;
            Show();
            // ShowInTaskbar 变化后 WPF 可能重建 HWND，这里重新取一次句柄再激活。
            var handle = new WindowInteropHelper(this).Handle;
            if (handle != IntPtr.Zero && handle != _hwnd)
            {
                _hwnd = handle;
                // 新 HWND 不继承 DWM 属性：圆角/无边框要重新声明一次。
                ApplyWindowCornerPreference();
                ApplyWindowCornerRegion();
            }
            else if (handle != IntPtr.Zero)
            {
                _hwnd = handle;
            }

            Activate();
            NativeMethods.ForceForeground(handle);

            _isHiddenToTray = false;
            _audio?.SetPaused(WindowState == WindowState.Minimized);
            Dispatcher.BeginInvoke(DispatcherPriority.Loaded, new Action(() => _host?.RefreshSurface()));
            HostLog.Info("tray.show");
        }
        catch (Exception exception)
        {
            HostLog.Error("tray.show failed", exception);
        }
    }

    /// <summary>托盘左键 / Ctrl+Alt+Z：可见就隐藏，隐藏或最小化就显示。</summary>
    internal void ToggleFromTray()
    {
        if (_isExiting)
        {
            return;
        }

        if (_isHiddenToTray || WindowState == WindowState.Minimized)
        {
            ShowFromTray();
        }
        else
        {
            HideToTray();
        }
    }

    /// <summary>
    /// 第二个 Zilux2 进程启动时把已有窗口带到前台（单实例保护）：隐藏到托盘 / 最小化则先恢复，
    /// 否则直接激活并置前。
    /// </summary>
    internal void ActivateFromSecondInstance()
    {
        if (_isExiting)
        {
            return;
        }

        if (_isHiddenToTray || WindowState == WindowState.Minimized)
        {
            ShowFromTray();
            HostLog.Info("instance.show");
            return;
        }

        try
        {
            Activate();
            var handle = _hwnd != IntPtr.Zero ? _hwnd : new WindowInteropHelper(this).Handle;
            NativeMethods.ForceForeground(handle);

            HostLog.Info("instance.focus");
        }
        catch (Exception exception)
        {
            HostLog.Warn($"instance.focus failed: {exception.Message}");
        }
    }

    /// <summary>
    /// 轻量自启（--wallpaper-host，第 68–69 轮）：不显示主界面，直接把壁纸挂到桌面。
    /// 必须在窗口已创建但尚未可见时调用，内部自己补一次 StartWallpaperHost 与 AttachDesktop。
    /// </summary>
    internal void StartWallpaperDesktopHost()
    {
        try
        {
            if (_wallpaperHost is null) StartWallpaperHost();
            if (_wallpaperHost is null) return;
            if (_host?.FindPluginContribution(PluginContributions.WallpaperDesktop) is null) return;

            // 轻量自启也要等桌面插件页的 WebView2 环境就绪后再接管，避免退回旧的软件内绘制宿主。
            TryAttachDesktopWhenReady(0);
        }
        catch (Exception exception)
        {
            HostLog.Warn($"[wallpaper] wallpaper-host startup failed: {exception.Message}");
        }
    }

    /// <summary>托盘 / 热键：切下一张壁纸。</summary>
    internal void NextWallpaperFromHotkey()
    {
        try
        {
            _wallpaperHost?.Next();
        }
        catch (Exception exception)
        {
            HostLog.Warn($"[wallpaper] next failed: {exception.Message}");
        }
    }

    /// <summary>托盘 / 热键：暂停或继续壁纸（软件内画布）。</summary>
    internal void ToggleWallpaperPauseFromHotkey()
    {
        try
        {
            if (_wallpaperHost is null) return;
            var paused = _wallpaperHost.Snapshot().InApp.Paused;
            _wallpaperHost.Pause(Zilux2.Wallpaper.Model.CanvasKind.InApp, !paused);
        }
        catch (Exception exception)
        {
            HostLog.Warn($"[wallpaper] pause failed: {exception.Message}");
        }
    }

    /// <summary>托盘菜单用的壁纸状态（标题 + 是否暂停）。</summary>
    internal (string Title, bool Paused, bool Running) WallpaperTrayState()
    {
        try
        {
            var snapshot = _wallpaperHost?.Snapshot();
            if (snapshot is null) return ("未启用", true, false);
            return (snapshot.InApp.Title ?? "未选择", snapshot.InApp.Paused, snapshot.InApp.Running);
        }
        catch
        {
            return ("未启用", true, false);
        }
    }

    /// <summary>
    /// 托盘菜单 / 全局热键播放控制：转成页面 command 消息（togglePlay/prev/next）。
    /// 页面未就绪时 WebViewHost 只记日志，这里不缓存。
    /// </summary>
    internal void SendCommand(string action)
    {
        if (action is not ("togglePlay" or "prev" or "next" or "volumeUp" or "volumeDown" or "mute" or "like"
            or "mode" or "mini" or "desktopLyrics" or "crossfade" or "stop" or "openSettings"
            or "navBack" or "navForward" or "appOutput"))
        {
            HostLog.Warn($"tray.command ignored action={action}");
            return;
        }

        HostLog.Info($"tray.command action={action}");
        _host?.PostCommand(action);
    }

    /// <summary>托盘菜单「退出」：真正退出进程（唯一可见的退出入口）。</summary>
    internal void CloseForReal() => ExitApplication("tray");

    /// <summary>
    /// 真正退出：标记 _isExiting 让 Closing 放行，然后关闭窗口并关闭 Application。
    /// 更新安装（WebViewHost.RequestShutdownForUpdate）也走这里，否则 OnExplicitShutdown 下
    /// 直接 Application.Shutdown() 会被关闭拦截逻辑挡住。
    /// </summary>
    internal void ExitApplication(string reason)
    {
        if (_isExiting)
        {
            return;
        }

        _isExiting = true;
        HostLog.Info($"app.exit reason={reason}");
        StopAirPlayStreaming("exit");
        try
        {
            Close();
        }
        catch (Exception exception)
        {
            HostLog.Error("app.exit close failed", exception);
        }

        try
        {
            System.Windows.Application.Current?.Shutdown();
        }
        catch (Exception exception)
        {
            HostLog.Error("app.exit shutdown failed", exception);
        }
    }

    /// <summary>系统关机/注销时由 App 调用：放行真正的关闭（后台常驻不能拦住会话结束）。</summary>
    internal void AllowExitForSystemShutdown()
    {
        if (_isExiting)
        {
            return;
        }

        _isExiting = true;
        HostLog.Info("app.exit reason=sessionEnding");
    }

    private void OnShortcutsChanged()
    {
        // 设置 patch 从 WebView2 消息（UI 线程）来，理论上已经在这条线程；仍做一次兜底调度，
        // 将来若有后台写入设置的路径也不会在非 UI 线程动 HWND。
        if (!Dispatcher.CheckAccess())
        {
            Dispatcher.BeginInvoke(DispatcherPriority.Background, new Action(() => ApplyShortcutSettings("settings")));
            return;
        }

        ApplyShortcutSettings("settings");
    }

    /// <summary>
    /// 设置驱动的热键注册（幂等：每次先全部注销再注册，可在启动、设置变更、reset 后反复调用）。
    /// - enabled=false：全部关闭；
    /// - 空字符串：该条关闭；
    /// - 解析失败：保留该动作上一次注册成功的组合（标记 fallback），不让一次手误把热键弄丢；
    /// - 仍是默认值的组合：保留候选回落链（Ctrl+Alt+Left 被占用时回落到 Ctrl+Alt+Shift+Left 等）；
    /// - 用户改过的组合：只注册配置值。
    /// </summary>
    private void ApplyShortcutSettings(string reason)
    {
        if (_hwnd == IntPtr.Zero)
        {
            HostLog.Warn($"hotkey.apply skipped reason={reason}: hwnd not ready");
            return;
        }

        var settings = _settings?.ShortcutsSnapshot ?? new ShortcutSettings();
        UnregisterHotkeys();
        _shortcutItems.Clear();
        _activeShortcutBindings.Clear();
        _shortcutsEnabled = settings.Enabled;
        _alwaysHandleMediaKeys = settings.AlwaysHandleMediaKeys;

        var registeredCount = 0;
        foreach (var spec in HotkeyCatalog.Actions)
        {
            var configured = HotkeyCatalog.ConfiguredValue(settings, spec.SettingKey);
            HostLog.Info($"hotkey.configured action={spec.Action} value={configured}");
            var item = new ShortcutItemState
            {
                Id = spec.Id,
                // 回推页面的 action 用设置键名（playPause/prev/next/toggleWindow），与页面
                // ShortcutAction 类型一致；命令动作名（togglePlay 等）只用于内部转发页面命令。
                Action = spec.SettingKey,
                Configured = configured,
            };

            if (!settings.Enabled)
            {
                item.Error = "disabled";
                HostLog.Info($"hotkey.register id={spec.Id} skipped action={spec.Action} reason=disabled");
            }
            else if (configured.Length == 0)
            {
                item.Error = "empty";
                HostLog.Info($"hotkey.register id={spec.Id} skipped action={spec.Action} reason=empty");
            }
            else if (!HotkeyBinding.TryParse(configured, out var binding))
            {
                HostLog.Warn(
                    $"hotkey.configured action={spec.Action} value={configured} invalid: keep previous registration");
                item.Error = "invalid";
                if (_lastAppliedShortcuts.TryGetValue(spec.Action, out var previous) &&
                    TryRegisterHotkey(spec.Id, spec.Action, previous))
                {
                    registeredCount++;
                    item.Ok = true;
                    item.Applied = previous.Key;
                    item.Fallback = true;
                    _activeShortcutBindings[spec.Action] = previous;
                }
            }
            else
            {
                var candidates = BuildShortcutCandidates(spec, binding);
                if (TryRegisterHotkeyChain(spec, candidates, out var lastError) is { } applied)
                {
                    registeredCount++;
                    item.Ok = true;
                    item.Applied = applied.Key;
                    item.Fallback = !applied.Equals(binding);
                    _lastAppliedShortcuts[spec.Action] = applied;
                    // 钩子按「用户配置的组合」兜底：被别的程序抢占（1409）或 WM_HOTKEY 被 UIPI
                    // 拦下时，注册可能失败、也可能只是换成了备用组合，用户按原组合也要能触发。
                    _activeShortcutBindings[spec.Action] = binding;
                }
                else
                {
                    item.Error = lastError > 0 ? $"error={lastError}" : "unavailable";
                    // 注册完全失败时更需要钩子：用户配置的组合由钩子直接接管。
                    _activeShortcutBindings[spec.Action] = binding;
                    HostLog.Warn($"hotkey.hook fallback action={spec.Action} key={binding.Key}");
                }
            }

            _shortcutItems.Add(item);
        }

        HostLog.Info(
            $"hotkey.apply enabled={(settings.Enabled ? "true" : "false")} count={registeredCount} reason={reason}");
        BuildShortcutStateJson();
        UpdateHotkeyHookBindings();
        PublishShortcutState();
        // 启动时钩子安装失败则在下一次设置变更/启动重试，最多 3 次（B21）。
        StartHotkeyHook();
    }

    /// <summary>默认值组合保留候选回落链；用户改过的组合只注册配置值。</summary>
    private static List<HotkeyBinding> BuildShortcutCandidates(HotkeyActionSpec spec, HotkeyBinding binding)
    {
        var candidates = new List<HotkeyBinding> { binding };
        if (!HotkeyBinding.TryParse(spec.DefaultValue, out var defaultBinding) || !binding.Equals(defaultBinding))
        {
            return candidates;
        }

        foreach (var fallbackText in spec.FallbackCandidates)
        {
            if (HotkeyBinding.TryParse(fallbackText, out var fallback) && !candidates.Contains(fallback))
            {
                candidates.Add(fallback);
            }
        }

        return candidates;
    }

    /// <summary>按候选顺序注册同一动作，第一个成功的生效；全部失败时只记 WARN，不影响其它热键。</summary>
    private HotkeyBinding? TryRegisterHotkeyChain(
        HotkeyActionSpec spec,
        List<HotkeyBinding> candidates,
        out int lastError)
    {
        lastError = 0;
        foreach (var candidate in candidates)
        {
            if (TryRegisterHotkey(spec.Id, spec.Action, candidate))
            {
                return candidate;
            }

            lastError = Marshal.GetLastWin32Error();
        }

        HostLog.Warn(
            $"hotkey.register id={spec.Id} failed action={spec.Action}: all {candidates.Count} candidates unavailable");
        return null;
    }

    private bool TryRegisterHotkey(int id, string action, HotkeyBinding binding)
    {
        // MOD_NOREPEAT：按住不放时系统不再重复投递；快速连按仍然每次都来。
        if (NativeMethods.RegisterHotKey(_hwnd, id, binding.Modifiers | NativeMethods.ModNoRepeat, binding.VirtualKey))
        {
            _registeredHotkeys.Add(id);
            HostLog.Info($"hotkey.register id={id} ok action={action} key={binding.Key}");
            return true;
        }

        HostLog.Warn($"hotkey.register id={id} candidate={binding.Key} failed error={Marshal.GetLastWin32Error()}");
        return false;
    }

    private void BuildShortcutStateJson()
    {
        var message = new HostShortcutsMessage
        {
            State = new ShortcutState
            {
                Enabled = _shortcutsEnabled,
                Items = _shortcutItems.Select(item => item.Clone()).ToList(),
            },
        };

        _shortcutStateJson = JsonSerializer.Serialize(message, HotkeyJsonContext.Default.HostShortcutsMessage);
    }

    /// <summary>页面 ready 后或设置变更后回推最新热键状态（WebViewHost 在页面未就绪时直接丢弃）。</summary>
    internal void PublishShortcutState()
    {
        if (_shortcutStateJson is null)
        {
            return;
        }

        _host?.PublishShortcuts(_shortcutStateJson);
    }

    private void UnregisterHotkeys()
    {
        if (_hwnd == IntPtr.Zero || _registeredHotkeys.Count == 0)
        {
            return;
        }

        foreach (var id in _registeredHotkeys)
        {
            try
            {
                if (!NativeMethods.UnregisterHotKey(_hwnd, id))
                {
                    HostLog.Warn($"hotkey.unregister id={id} failed error={Marshal.GetLastWin32Error()}");
                }
            }
            catch (Exception exception)
            {
                HostLog.Warn($"hotkey.unregister id={id} failed: {exception.Message}");
            }
        }

        _registeredHotkeys.Clear();
    }

    private void OnHotkey(int id)
    {
        var spec = Array.Find(HotkeyCatalog.Actions, item => item.Id == id);
        if (spec is null)
        {
            HostLog.Warn($"hotkey.fire unknown id={id}");
            return;
        }

        FireHotkey(spec.Action, "registered");
    }

    /// <summary>
    /// 钩子与 WM_HOTKEY 双通路的去重：钩子命中后会吞键，但 Windows 可能仍投一条 WM_HOTKEY，
    /// 同一次物理按键会在两条通路上各来一次。
    ///
    /// 这里只做「跨通路」去重，窗口收紧到 250ms：同一通路上的快速连按必须立刻生效，
    /// 否则连按加减音量 / 连续切歌会被误吞（旧的 600ms 同动作去重就是这么丢按键的）。
    /// 按住不放的自动重复由钩子自己吞（未抬起不触发），RegisterHotKey 用 MOD_NOREPEAT 关掉。
    /// </summary>
    private void FireHotkey(string action, string source = "registered")
    {
        var now = Environment.TickCount;
        var mine = source == "hook" ? _lastHookFireTicks : _lastRegisteredFireTicks;
        var other = source == "hook" ? _lastRegisteredFireTicks : _lastHookFireTicks;
        if (other.TryGetValue(action, out var otherTick) && now - otherTick < 250)
        {
            HostLog.Info($"hotkey.fire skipped action={action} reason=cross-path-dedupe");
            return;
        }

        mine[action] = now;
        HostLog.Info($"hotkey.fire action={action} source={source}");
        DispatchHotkeyAction(action);
    }

    /// <summary>
    /// 系统媒体键接管：Windows 的媒体键常被别的程序用 RegisterHotKey 抢注（例如 QQ 音乐），
    /// 被抢注后本机 SMTC 永远收不到 ButtonPressed。底层键盘钩子仍能看到按键，所以这里把媒体键
    /// 吞下并走自家命令链。是否吞键由 shortcuts.alwaysHandleMediaKeys 决定：
    /// 默认 true——媒体键永远控制 Zilux2（键盘驱动把自定义键映射成媒体键时，切到别的窗口也生效）；
    /// false——只在「本机是当前媒体会话」时接管，其余情况放行，保留系统原生「媒体键跟着当前
    /// 播放器走」的行为。快捷键总开关关闭时也不接管。
    /// </summary>
    private void InstallMediaKeyHook()
    {
        if (_media is null || _mediaKeyHook is not null)
        {
            return;
        }

        _mediaKeyHook = new MediaKeyHookService(
            () => _shortcutsEnabled && (_alwaysHandleMediaKeys || _media.IsCurrentSession),
            action =>
            {
                HostLog.Info($"mediakey.fire action={action}");
                SendCommand(action);
            });

        if (_mediaKeyHook.Install())
        {
            return;
        }

        HostLog.Warn($"[mediakey] hook unavailable error={Marshal.GetLastWin32Error()}");
        _mediaKeyHook.Dispose();
        _mediaKeyHook = null;
    }

    private void OnOsdSettingsChanged()
    {
        if (_isExiting || Dispatcher.HasShutdownStarted || Dispatcher.HasShutdownFinished)
        {
            return;
        }

        if (!Dispatcher.CheckAccess())
        {
            Dispatcher.BeginInvoke(new Action(OnOsdSettingsChanged));
            return;
        }

        ApplyOsdSettings("settings");
    }

    /// <summary>即时应用胶囊设置；关闭总开关或音量键接管时恢复 Windows 原生行为。</summary>
    private void ApplyOsdSettings(string reason)
    {
        if (_isExiting || Dispatcher.HasShutdownStarted || Dispatcher.HasShutdownFinished)
        {
            return;
        }

        var previous = _osdSettings;
        var next = _settings?.OsdSnapshot ?? new OsdSettings();
        next.HoldMs = Math.Clamp(next.HoldMs, 1500, 6000);
        _osdSettings = next;
        var effectiveEnabled = next.Enabled && _capsulePluginAvailable;

        if (effectiveEnabled && next.SystemVolumeKeys)
        {
            InstallVolumeKeyHook();
        }
        else
        {
            UninstallVolumeKeyHook();
        }

        if (effectiveEnabled && !_osdEffectiveEnabled)
        {
            _lastShownKey = null;
            _lastShownAsTransition = false;
        }
        _osdEffectiveEnabled = effectiveEnabled;

        if (!effectiveEnabled)
        {
            _osdFullscreenSuppressed = false;
            StopOsdFullscreenWatch();
            _mixerRefresh?.Stop();
        }
        else if (next.AvoidFullscreen)
        {
            StartOsdFullscreenWatch();
        }
        else
        {
            _osdFullscreenSuppressed = false;
            StopOsdFullscreenWatch();
        }

        if (_systemAudioOsd is { } osd)
        {
            osd.SetThemeDark(ResolveNativeDark());
            osd.ApplySettings(EffectiveOsdSettings());
            osd.SetFullscreenSuppressed(_osdFullscreenSuppressed);
        }

        HostLog.Info($"[osd] settings reason={reason} enabled={effectiveEnabled} settingEnabled={next.Enabled} capsulePlugin={_capsulePluginAvailable} hover={next.HoverControls} " +
            $"lyrics={next.ShowLyrics} spectrum={next.ShowSpectrum} volumeKeys={next.SystemVolumeKeys} " +
            $"avoidFullscreen={next.AvoidFullscreen} screenshots={next.ShowInScreenshots} holdMs={next.HoldMs} " +
            $"hook={_volumeKeyHook is not null} fullscreen={_osdFullscreenSuppressed}");
    }

    private void StartOsdFullscreenWatch()
    {
        if (_osdFullscreenWatch is null)
        {
            _osdFullscreenWatch = new DispatcherTimer(DispatcherPriority.Background)
            {
                Interval = TimeSpan.FromMilliseconds(350),
            };
            _osdFullscreenWatch.Tick += (_, _) => UpdateOsdFullscreenSuppression();
        }

        _osdFullscreenWatch.Start();
        UpdateOsdFullscreenSuppression();
    }

    private void StopOsdFullscreenWatch()
    {
        _osdFullscreenWatch?.Stop();
    }

    private void UpdateOsdFullscreenSuppression()
    {
        if (!OsdEffectiveEnabled || !_osdSettings.AvoidFullscreen)
        {
            if (_osdFullscreenSuppressed)
            {
                _osdFullscreenSuppressed = false;
                _systemAudioOsd?.SetFullscreenSuppressed(false);
            }

            return;
        }

        bool fullscreen;
        try
        {
            // 只认盖住整块屏幕的外部前台窗口；最大化的 Zilux2 和桌面/任务栏不算。
            fullscreen = Zilux2.Wallpaper.FullscreenWatcher.IsFullscreenForeground();
        }
        catch (Exception exception)
        {
            HostLog.Warn($"[osd] fullscreen probe failed: {exception.Message}");
            _osdFullscreenWatch?.Stop();
            if (_osdFullscreenSuppressed)
            {
                // 探测失败后本轮不再轮询，必须解除上一帧留下的抑制，不能让胶囊一直隐形。
                _osdFullscreenSuppressed = false;
                _systemAudioOsd?.SetFullscreenSuppressed(false);
                HostLog.Info("[osd] fullscreen suppress=False reason=probe-failed");
            }
            return;
        }

        if (fullscreen == _osdFullscreenSuppressed)
        {
            return;
        }

        _osdFullscreenSuppressed = fullscreen;
        _systemAudioOsd?.SetFullscreenSuppressed(fullscreen);
        HostLog.Info($"[osd] fullscreen suppress={fullscreen}");
    }

    private void UninstallVolumeKeyHook()
    {
        _volumeKeyHook?.Dispose();
        _volumeKeyHook = null;
    }

    /// <summary>
    /// 音量键接管：直接调整系统默认输出端点的音量，并用 Zilux2 的胶囊显示反馈。
    /// 设置关闭或钩子安装失败时不吞键，仍由 Windows 原生音量 OSD 接管。
    /// </summary>
    private void InstallVolumeKeyHook()
    {
        if (!OsdEffectiveEnabled || !_osdSettings.SystemVolumeKeys)
        {
            UninstallVolumeKeyHook();
            return;
        }

        if (_volumeKeyHook is not null)
        {
            return;
        }

        var hook = new VolumeKeyHookService(action =>
        {
            if (Dispatcher.HasShutdownStarted || Dispatcher.HasShutdownFinished)
            {
                return;
            }

            Dispatcher.BeginInvoke(new Action(() => HandleVolumeKey(action)));
        });
        if (hook.Install())
        {
            _volumeKeyHook = hook;
            return;
        }

        HostLog.Warn($"[volumekey] hook unavailable error={Marshal.GetLastWin32Error()}");
        hook.Dispose();
    }

    private void HandleVolumeKey(string action)
    {
        if (!OsdEffectiveEnabled || !_osdSettings.SystemVolumeKeys)
        {
            return;
        }

        try
        {
            if (!SystemAudioOutputService.TryGetDefaultVolume(out var volume, out var muted))
            {
                return;
            }

            if (action == "mute")
            {
                var nextMuted = !muted;
                if (SystemAudioOutputService.TrySetDefaultVolume(volume, nextMuted))
                {
                    ShowSystemVolume((int)Math.Round(volume * 100), nextMuted);
                }

                return;
            }

            if (action is not ("up" or "down"))
            {
                return;
            }

            var next = Math.Clamp(volume + (action == "up" ? 0.02f : -0.02f), 0f, 1f);
            if (SystemAudioOutputService.TrySetDefaultVolume(next, false))
            {
                ShowSystemVolume((int)Math.Round(next * 100), false);
            }
        }
        catch (Exception exception)
        {
            HostLog.Warn($"[volumekey] apply failed: {exception.Message}");
        }
    }

    /// <summary>
    /// Drives the window rect from <paramref name="from"/> to <paramref name="to"/> with
    /// SetWindowPos frames. The WebView2 control is a child HWND, so whatever the window rect
    /// does it follows — a WPF render transform would leave the page behind.
    /// </summary>
    private void BeginWindowMotion(
        NativeMethods.Rect from,
        NativeMethods.Rect to,
        int durationMs,
        Func<double, double> ease,
        Action? completed)
    {
        var hwnd = _hwnd;
        if (hwnd == IntPtr.Zero)
        {
            completed?.Invoke();
            return;
        }

        StopWindowMotion();
        var generation = _windowAnimGeneration;
        var started = Environment.TickCount64;
        _suppressClamp = true;

        // 补间节奏跟着合成帧走（CompositionTarget.Rendering 与显示器刷新同步）。
        // 之前用 15ms 的 DispatcherTimer，在 120Hz/165Hz 屏上每帧窗口位置要停 2~3 个屏幕帧、
        // 分布还不均匀，看起来就是「掉帧」；改成每合成帧推一次之后，窗口边缘每一步都落在刷新帧上。
        var frames = 0;
        var lastFrameTicks = 0L;

        void Finish()
        {
            var elapsed = Math.Max(1, Environment.TickCount64 - started);
            var avg = frames > 0 ? elapsed / (double)frames : 0;
            HostLog.Info($"window.motion ticks={frames} avgMs={avg:F1} durationMs={durationMs}");
            StopWindowMotion();
            completed?.Invoke();
        }

        void Frame()
        {
            if (generation != _windowAnimGeneration)
            {
                return;
            }

            var now = Environment.TickCount64;
            lastFrameTicks = now;
            var t = Math.Clamp((now - started) / (double)Math.Max(1, durationMs), 0, 1);
            var k = ease(t);
            var rect = BlendRect(from, to, k);
            frames++;
            NativeMethods.SetWindowPos(
                hwnd,
                IntPtr.Zero,
                rect.Left,
                rect.Top,
                Math.Max(1, rect.Right - rect.Left),
                Math.Max(1, rect.Bottom - rect.Top),
                NativeMethods.SwpNoZOrder | NativeMethods.SwpNoActivate);

            if (t >= 1)
            {
                Finish();
            }
        }

        EventHandler rendering = (_, _) => Frame();
        _windowAnimRendering = rendering;
        CompositionTarget.Rendering += rendering;

        // 合成帧偶发停顿（窗口被遮挡、DWM 降频）时兜底继续推进，避免动画卡在半路。
        var watchdog = new DispatcherTimer(DispatcherPriority.Render)
        {
            Interval = TimeSpan.FromMilliseconds(30),
        };
        _windowAnim = watchdog;
        watchdog.Tick += (_, _) =>
        {
            if (generation != _windowAnimGeneration)
            {
                watchdog.Stop();
                return;
            }

            if (Environment.TickCount64 - lastFrameTicks < 24)
            {
                return;
            }

            Frame();
        };
        watchdog.Start();
    }

    private void StopWindowMotion()
    {
        _windowAnimGeneration++;
        if (_windowAnimRendering is not null)
        {
            CompositionTarget.Rendering -= _windowAnimRendering;
            _windowAnimRendering = null;
        }

        if (_windowAnim is not null)
        {
            _windowAnim.Stop();
            _windowAnim = null;
        }

        _suppressClamp = false;
    }

    private NativeMethods.Rect WorkAreaOf(NativeMethods.Rect reference)
    {
        var monitor = NativeMethods.MonitorFromRect(
            ref reference,
            NativeMethods.MonitorDefaultToNearest);
        if (monitor != IntPtr.Zero)
        {
            var info = new NativeMethods.MonitorInfo
            {
                Size = Marshal.SizeOf<NativeMethods.MonitorInfo>(),
            };
            if (NativeMethods.GetMonitorInfo(monitor, ref info))
            {
                return info.Work;
            }
        }

        return reference;
    }

    private NativeMethods.Rect RestoreRectInPixels(NativeMethods.Rect current)
    {
        try
        {
            var bounds = RestoreBounds;
            if (!bounds.IsEmpty && bounds.Width > 1 && bounds.Height > 1)
            {
                var (scaleX, scaleY) = CurrentDpiScale();
                var left = (int)Math.Round(bounds.Left * scaleX);
                var top = (int)Math.Round(bounds.Top * scaleY);
                return new NativeMethods.Rect
                {
                    Left = left,
                    Top = top,
                    Right = left + (int)Math.Round(bounds.Width * scaleX),
                    Bottom = top + (int)Math.Round(bounds.Height * scaleY),
                };
            }
        }
        catch (InvalidOperationException)
        {
            // RestoreBounds is not available before the window is shown; fall through.
        }

        return current;
    }

    private static NativeMethods.Rect BlendRect(
        NativeMethods.Rect from,
        NativeMethods.Rect to,
        double k)
    {
        int Blend(int a, int b) => (int)Math.Round(a + (b - a) * k);

        return new NativeMethods.Rect
        {
            Left = Blend(from.Left, to.Left),
            Top = Blend(from.Top, to.Top),
            Right = Blend(from.Right, to.Right),
            Bottom = Blend(from.Bottom, to.Bottom),
        };
    }

    private static string DescribeRect(NativeMethods.Rect rect) =>
        $"{rect.Left},{rect.Top} {rect.Right - rect.Left}x{rect.Bottom - rect.Top}";

    private static double EaseOutCubic(double t) => 1 - Math.Pow(1 - t, 3);

    // 慢-快-慢：进出迷你播放器时窗口速度更柔和（反馈一帧跳变/生硬）。
    private static double EaseInOutCubic(double t) =>
        t < 0.5 ? 4 * t * t * t : 1 - Math.Pow(-2 * t + 2, 3) / 2;

    private static double EaseInCubic(double t) => t * t * t;

    public void BeginResize(string edge, double? cssX = null, double? cssY = null)
    {
        if (_hwnd == IntPtr.Zero || _miniMode)
        {
            // 迷你态保持原来的行为：小窗是满窗卡片，不提供窗口边缘缩放。
            return;
        }

        var hitTest = edge switch
        {
            "left" => NativeMethods.HtLeft,
            "right" => NativeMethods.HtRight,
            "top" => NativeMethods.HtTop,
            "bottom" => NativeMethods.HtBottom,
            "topleft" => NativeMethods.HtTopLeft,
            "topright" => NativeMethods.HtTopRight,
            "bottomleft" => NativeMethods.HtBottomLeft,
            "bottomright" => NativeMethods.HtBottomRight,
            _ => 0,
        };
        if (hitTest == 0)
        {
            return;
        }

        CancelPendingDrag("resize");
        if (!IsActive)
        {
            Activate();
        }

        // 落点用物理屏幕坐标一起交给系统缩放循环，避免高 DPI/跨屏时按逻辑像素换算偏移。
        // 优先用页面随 resize 消息发来的 pointerdown 坐标：系统会把「落点」到窗口边缘的
        // 距离当成抓取偏移，若这里现取 GetCursorPos，快速按下并拖动时那几毫秒的位移
        // 会变成永久偏移，拖起来就像鼠标和窗口边缘对不上。
        int screenX;
        int screenY;
        if (cssX is double x && cssY is double y && TryClientCssPointToScreen(x, y, out var px, out var py))
        {
            screenX = px;
            screenY = py;
        }
        else
        {
            NativeMethods.GetCursorPos(out var origin);
            screenX = origin.X;
            screenY = origin.Y;
        }
        NativeMethods.BeginWindowResize(_hwnd, hitTest, screenX, screenY);
    }

    /// <summary>
    /// 把页面里的 CSS 像素点（相对 WebView2 客户区）还原为物理屏幕坐标。
    /// 页面禁用缩放且 ZoomFactor=1，1 CSS px 等于 1 DIP；WebView2 满铺客户区。
    /// 坐标明显越界时返回 false，让调用方退回当前光标，避免异常数据把落点带偏。
    /// </summary>
    private bool TryClientCssPointToScreen(double cssX, double cssY, out int screenX, out int screenY)
    {
        screenX = 0;
        screenY = 0;
        if (_hwnd == IntPtr.Zero || !double.IsFinite(cssX) || !double.IsFinite(cssY))
        {
            return false;
        }
        if (!NativeMethods.GetClientRect(_hwnd, out var client) || client.Right <= 0 || client.Bottom <= 0)
        {
            return false;
        }
        var (scaleX, scaleY) = CurrentDpiScale();
        var physicalX = cssX * scaleX;
        var physicalY = cssY * scaleY;
        if (physicalX < -2 || physicalY < -2 || physicalX > client.Right + 2 || physicalY > client.Bottom + 2)
        {
            return false;
        }
        var origin = new NativeMethods.Point();
        if (!NativeMethods.ClientToScreen(_hwnd, ref origin))
        {
            return false;
        }
        screenX = origin.X + (int)Math.Round(physicalX, MidpointRounding.AwayFromZero);
        screenY = origin.Y + (int)Math.Round(physicalY, MidpointRounding.AwayFromZero);
        return true;
    }

    public void BeginDrag()
    {
        if (_hwnd == IntPtr.Zero)
        {
            return;
        }

        // 全屏是「锁定在整块屏幕上的观看状态」：页面标题栏/空白处的拖动一律忽略，
        // 避免把全屏窗口拖出屏幕或还原成窗口；退出全屏后拖动自动恢复。
        if (_fullscreen)
        {
            _dragPending = false;
            Interlocked.Increment(ref _dragGeneration);
            return;
        }

        var generation = Interlocked.Increment(ref _dragGeneration);
        _dragPending = true;
        NativeMethods.GetCursorPos(out var origin);
        _ = StartDragWhenGestureIsClearAsync(generation, origin);
    }

    /// <summary>
    /// The page posts drag on pointerdown, before it can know whether the gesture is a click, a
    /// double click or a real drag. Starting the OS modal move loop on the raw pointerdown captures
    /// the mouse and swallows Chromium's click sequence, so dblclick never fires (the reported
    /// "double click does not maximize" bug). Wait a beat instead: a quick click releases the button
    /// and is dropped, a real drag either moves the cursor or keeps the button held.
    /// </summary>
    private async Task StartDragWhenGestureIsClearAsync(long generation, NativeMethods.Point origin)
    {
        try
        {
            for (var elapsed = 0; elapsed < 180; elapsed += 30)
            {
                await Task.Delay(30);

                if (generation != Interlocked.Read(ref _dragGeneration) || !_dragPending)
                {
                    return;
                }

                if (!NativeMethods.IsLeftButtonDown())
                {
                    _dragPending = false;
                    HostLog.Info("window.drag ignored: the click ended before it became a drag");
                    return;
                }

                if (NativeMethods.GetCursorPos(out var current) &&
                    (Math.Abs(current.X - origin.X) > 3 || Math.Abs(current.Y - origin.Y) > 3))
                {
                    break;
                }
            }

            if (!_dragPending || generation != Interlocked.Read(ref _dragGeneration))
            {
                return;
            }

            _dragPending = false;
            if (!NativeMethods.IsLeftButtonDown())
            {
                // A drag message can outlive the physical click (or be synthetic). Starting the
                // OS move loop without a held button blocks the dispatcher; ignore it instead.
                HostLog.Warn("window.drag ignored: left button is not down");
                return;
            }

            // 手势等待期间可能已经进入全屏（或正在退出全屏的过渡里），再确认一次。
            if (_fullscreen || _restoringFullscreen)
            {
                HostLog.Info("window.drag ignored: fullscreen");
                return;
            }

            if (!IsActive)
            {
                Activate();
            }

            if (IsMaximized)
            {
                // 最大化状态下拖窗：先还原成上一次的尺寸，再按指针在窗口里的相对位置摆好，
                // 然后交给系统 move loop，行为与原生标题栏一致。
                RestoreForDrag(origin.X, origin.Y);
            }

            NativeMethods.BeginWindowDrag(_hwnd, origin.X, origin.Y);
        }
        catch (Exception exception)
        {
            _dragPending = false;
            HostLog.Error("window.drag failed", exception);
        }
    }

    /// <summary>
    /// 拖动已最大化窗口时先还原：把窗口按指针在最大化矩形中的相对位置缩放回
    /// RestoreBounds，这样系统 move loop 的抓取偏移仍落在指针下方，不会从左上角跳一下。
    /// </summary>
    private void RestoreForDrag(int screenX, int screenY)
    {
        try
        {
            var maximized = CurrentWindowRect();
            // 自定义最大化走的是动画 + WindowState，RestoreBounds 会等于最大化矩形；
            // 因此优先用 ToggleMaximize 记下的 _restoreRect（最大化前的像素矩形）。
            var restore = _hasRestoreRect ? _restoreRect : RestoreRectInPixels(maximized);
            var width = Math.Max(1, maximized.Right - maximized.Left);
            var height = Math.Max(1, maximized.Bottom - maximized.Top);
            var ratioX = Math.Clamp((screenX - maximized.Left) / (double)width, 0, 1);
            var ratioY = Math.Clamp((screenY - maximized.Top) / (double)height, 0, 1);
            var restoreWidth = Math.Max(1, restore.Right - restore.Left);
            var restoreHeight = Math.Max(1, restore.Bottom - restore.Top);
            var left = (int)Math.Round(screenX - restoreWidth * ratioX);
            var top = (int)Math.Round(screenY - restoreHeight * ratioY);

            // WindowState 必须先回 Normal：最大化窗口的 SetWindowPos 会被系统按最大化处理。
            WindowState = WindowState.Normal;
            TrySetWindowRect(left, top, restoreWidth, restoreHeight);
            HostLog.Info(
                $"window.drag restore from maximized at {left},{top} {restoreWidth}x{restoreHeight}");
        }
        catch (InvalidOperationException)
        {
            // RestoreBounds 在窗口尚未显示时不可用，退回普通还原。
            WindowState = WindowState.Normal;
        }
    }

    /// <summary>
    /// A page window command arrived while a drag was queued: the click sequence is actually a
    /// double click, so the queued move loop must not run on top of the state change.
    /// </summary>
    private void CancelPendingDrag(string command)
    {
        if (!_dragPending)
        {
            return;
        }

        _dragPending = false;
        Interlocked.Increment(ref _dragGeneration);
        HostLog.Info($"window.drag cancelled by {command}");
    }

    public void ShowError(string title, string message)
    {
        Dispatcher.BeginInvoke(new Action(() =>
        {
            ErrorTitle.Text = title;
            ErrorMessage.Text = message;
            ErrorLogHint.Text = $"日志：{HostLog.LogPath}";
            Browser.Visibility = Visibility.Collapsed;
            ErrorPanel.Visibility = Visibility.Visible;
            // 错误面板本身就是可显示的内容了：不再等页面首帧，立刻揭示窗口。
            RevealWindow("error");
        }));
    }

    private IntPtr WndProc(IntPtr hwnd, int msg, IntPtr wParam, IntPtr lParam, ref bool handled)
    {
        if (msg == NativeMethods.WmGetMinMaxInfo)
        {
            ApplyWindowLimits(hwnd, lParam);
            handled = true;
        }
        else if (msg == NativeMethods.WmSize && !IsWindows11)
        {
            // Win10 用 SetWindowRgn 做圆角：区域不会跟着窗口尺寸走，实时缩放/最大化切换必须
            // 按新尺寸重算，否则内容会被裁在旧尺寸里。Win11 交给 DWM，无需处理。
            ApplyWindowCornerRegion();
        }
        else if (msg == NativeMethods.WmExitSizeMove)
        {
            // 不能在 WM_MOVING 里改写 proposed rect（旧实现）：拖过不同 DPI 的显示器时 WPF
            // 的 DpiScale 仍是旧屏幕的值，钳制会把窗口推回原屏幕，表现为「拖不过去/卡住」。
            // 系统 move loop 自己保证标题栏可见，落点后再统一钳制一次。
            ClampWindowToWorkArea();
            ApplyWindowCornerRegion();
        }
        else if (msg == NativeMethods.WmHotkey)
        {
            OnHotkey(wParam.ToInt32());
            handled = true;
        }
        else if (msg == NativeMethods.WmAppCommand)
        {
            handled = HandleAppCommand(lParam);
        }
        else if (_taskbarCreatedMessage != 0 && msg == (int)_taskbarCreatedMessage)
        {
            Dispatcher.BeginInvoke(DispatcherPriority.Background, new Action(OnShellRestarted));
        }
        else if (msg == NativeMethods.WmDisplayChange || msg == NativeMethods.WmDpiChanged)
        {
            // WM_DISPLAYCHANGE / WM_DPICHANGED：分辨率、布局或缩放变了，重新铺满新的虚拟桌面
            // （B15），并按新 DPI 重算窗口圆角（Win10 的 SetWindowRgn 尺寸是物理像素）。
            if (msg == NativeMethods.WmDpiChanged)
            {
                HostLog.Info($"window.dpiChanged dpi={NativeMethods.GetDpiForWindow(hwnd)}");
            }

            Dispatcher.BeginInvoke(DispatcherPriority.Background, new Action(() =>
            {
                foreach (var lyricsWindow in _backgroundLyricsWindows.Values)
                {
                    lyricsWindow.RepositionToDesktop();
                }
                // 桌面壁纸是独立子窗口，不会跟着 WPF 布局走：不显式重铺就停在旧尺寸
                // （分辨率/缩放变了 → 黑边/拉伸；新插的屏 → 完全没有壁纸）。
                _wallpaperHost?.RepositionDesktop();
                if (_fullscreen)
                {
                    ApplyFullscreenBounds();
                }
                else
                {
                    ApplyWindowCornerRegion();
                }
            }));
        }

        return IntPtr.Zero;
    }

    /// <summary>
    /// 部分键盘驱动 / OEM 热键服务按下「系统切换音乐」键时不发 VK_MEDIA_* 按键，而是往
    /// 前台窗口投一条 WM_APPCOMMAND 消息；底层键盘钩子看不到这条路径，只能在这里兜接。
    /// 快捷键总开关打开、且（alwaysHandleMediaKeys=true 或本机是当前媒体会话）时接住，
    /// 其余情况返回 false 交给系统默认处理，保留「媒体键跟着当前播放器走」的原生行为。
    /// </summary>
    private bool HandleAppCommand(IntPtr lParam)
    {
        var command = (int)((lParam.ToInt64() >> 16) & 0x0FFF);
        var action = command switch
        {
            NativeMethods.AppCommandMediaNextTrack => "next",
            NativeMethods.AppCommandMediaPrevTrack => "prev",
            NativeMethods.AppCommandMediaStop => "stop",
            NativeMethods.AppCommandMediaPlayPause => "togglePlay",
            _ => null,
        };
        if (action is null)
        {
            return false;
        }

        var owns = _media?.IsCurrentSession == true;
        var handle = _alwaysHandleMediaKeys || owns;
        HostLog.Info(
            $"[appcommand] command={command} action={action} ours={(owns ? "true" : "false")} always={(_alwaysHandleMediaKeys ? "true" : "false")}");
        if (!_shortcutsEnabled || !handle)
        {
            return false;
        }

        HostLog.Info($"[appcommand] fire action={action}");
        // 与钩子/WM_HOTKEY 共用去重：同一次物理按键可能同时走多条通路（B22）。
        FireHotkey(action);
        return true;
    }

    private void ApplyWindowLimits(IntPtr hwnd, IntPtr lParam)
    {
        var info = Marshal.PtrToStructure<NativeMethods.MinMaxInfo>(lParam);

        var (scaleX, scaleY) = CurrentDpiScale();

        info.MinTrackSize.X = (int)Math.Ceiling(MinWidth * scaleX);
        info.MinTrackSize.Y = (int)Math.Ceiling(MinHeight * scaleY);

        // A borderless window maximizes over the taskbar by default; clamp it to the work area.
        // 补回 WS_CAPTION 后（1.2.1 为了系统补间），Win11 最大化会给窗口加一圈「invisible border」
        // 外扩（本机 96 DPI 8 px），而 WM_NCCALCSIZE 让客户区等于整窗，这圈外扩就变成内容被推出屏幕。
        // MINMAXINFO 管不住它（系统仍会再加外扩），所以最大化之后再 SnapMaximizedToWorkArea() 校正。
        var monitor = NativeMethods.MonitorFromWindow(hwnd, NativeMethods.MonitorDefaultToNearest);
        if (monitor != IntPtr.Zero)
        {
            var monitorInfo = new NativeMethods.MonitorInfo
            {
                Size = Marshal.SizeOf<NativeMethods.MonitorInfo>(),
            };
            if (NativeMethods.GetMonitorInfo(monitor, ref monitorInfo))
            {
                info.MaxPosition.X = monitorInfo.Work.Left - monitorInfo.Monitor.Left;
                info.MaxPosition.Y = monitorInfo.Work.Top - monitorInfo.Monitor.Top;
                info.MaxSize.X = monitorInfo.Work.Right - monitorInfo.Work.Left;
                info.MaxSize.Y = monitorInfo.Work.Bottom - monitorInfo.Work.Top;
                // NOTE: MaxTrackSize intentionally left untouched; pinning it to the work area
                // makes an edge drag jump straight to the monitor work area size on some setups.
            }
        }

        Marshal.StructureToPtr(info, lParam, true);
    }

    /// <summary>
    /// Keeps at least a grab-able slice of the title bar inside the nearest monitor's work area.
    /// Horizontal overflow alone is harmless as long as part of the bar is visible; vertical
    /// overflow past the bottom is what makes a frameless window impossible to recover.
    /// </summary>
    private NativeMethods.Rect ClampToWorkArea(NativeMethods.Rect rect)
    {
        try
        {
            var monitor = NativeMethods.MonitorFromRect(ref rect, NativeMethods.MonitorDefaultToNearest);
            if (monitor == IntPtr.Zero)
            {
                return rect;
            }

            var info = new NativeMethods.MonitorInfo
            {
                Size = Marshal.SizeOf<NativeMethods.MonitorInfo>(),
            };
            if (!NativeMethods.GetMonitorInfo(monitor, ref info))
            {
                return rect;
            }

            var work = info.Work;
            var (scaleX, scaleY) = CurrentDpiScale();
            var width = rect.Right - rect.Left;
            var height = rect.Bottom - rect.Top;
            var minVisibleX = (int)Math.Ceiling(Math.Min(MinVisibleWidthDip * scaleX, width * 0.5));
            var titleBar = (int)Math.Ceiling(Math.Min(TitleBarVisibleHeightDip * scaleY, height * 0.5));

            void ShiftHorizontal(int dx)
            {
                rect.Left += dx;
                rect.Right += dx;
            }

            void ShiftVertical(int dy)
            {
                rect.Top += dy;
                rect.Bottom += dy;
            }

            if (rect.Left > work.Right - minVisibleX)
            {
                ShiftHorizontal(-(rect.Left - (work.Right - minVisibleX)));
            }

            if (rect.Right < work.Left + minVisibleX)
            {
                ShiftHorizontal((work.Left + minVisibleX) - rect.Right);
            }

            if (rect.Top < work.Top)
            {
                ShiftVertical(work.Top - rect.Top);
            }

            if (rect.Top > work.Bottom - titleBar)
            {
                ShiftVertical(-(rect.Top - (work.Bottom - titleBar)));
            }

            return rect;
        }
        catch (Exception exception)
        {
            HostLog.Error("window.clamp failed", exception);
            return rect;
        }
    }

    private void ClampWindowToWorkArea()
    {
        if (_suppressClamp || _fullscreen || _restoringFullscreen || _windowAnim is not null)
        {
            // A maximize/restore motion is driving the rect; clamping mid-flight would fight it.
            return;
        }

        if (_hwnd == IntPtr.Zero || WindowState != WindowState.Normal)
        {
            return;
        }

        if (!NativeMethods.GetWindowRect(_hwnd, out var current))
        {
            return;
        }

        var clamped = ClampToWorkArea(current);
        if (SameRect(current, clamped))
        {
            return;
        }

        var width = clamped.Right - clamped.Left;
        var height = clamped.Bottom - clamped.Top;
        if (NativeMethods.SetWindowPos(
                _hwnd,
                IntPtr.Zero,
                clamped.Left,
                clamped.Top,
                width,
                height,
                NativeMethods.SwpNoZOrder | NativeMethods.SwpNoActivate))
        {
            HostLog.Info(
                $"window.clamp left={current.Left}->{clamped.Left} top={current.Top}->{clamped.Top} " +
                $"size={width}x{height}");
        }
    }

    private (double ScaleX, double ScaleY) CurrentDpiScale()
    {
        // 优先取宿主窗口的物理 DPI：跨屏拖动/DPI 切换的瞬间 WPF 的视觉树 DPI 会滞后一帧，
        // 用旧值换算窗口最小尺寸、边缘阈值会在新屏幕上产生偏移。GetDpiForWindow 是即时的。
        if (_hwnd != IntPtr.Zero)
        {
            var dpi = NativeMethods.GetDpiForWindow(_hwnd);
            if (dpi >= 48)
            {
                var scale = dpi / 96.0;
                return (scale, scale);
            }
        }

        try
        {
            var dpi = VisualTreeHelper.GetDpi(this);
            return (dpi.DpiScaleX, dpi.DpiScaleY);
        }
        catch (InvalidOperationException)
        {
            // Not measured yet; keep the 1:1 fallback rather than failing the message.
            return (1, 1);
        }
    }

    private static bool SameRect(NativeMethods.Rect left, NativeMethods.Rect right) =>
        left.Left == right.Left &&
        left.Top == right.Top &&
        left.Right == right.Right &&
        left.Bottom == right.Bottom;
}
