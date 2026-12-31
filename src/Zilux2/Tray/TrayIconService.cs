using System.Drawing;
using System.Windows.Threading;
using Forms = System.Windows.Forms;
using Zilux2.Media;

namespace Zilux2.Tray;

/// <summary>
/// 托盘图标（<see cref="Forms.NotifyIcon"/>）：左键单击显示/隐藏主窗口，右键弹出
/// <see cref="TrayMenuWindow"/>（自绘卡片菜单，替换掉 2026-11-24 之前的系统灰 ContextMenuStrip）。
/// 右下角提示用自绘的 <see cref="TrayToastWindow"/>（2026-12-31 起替换掉 Windows 原生
/// ShowBalloonTip 气泡 / Toast），创建失败时才退回系统气泡兜底。
///
/// 线程模型：NotifyIcon 在 WPF UI 线程上创建，它的隐藏窗口由 WPF 的消息泵分发，因此所有回调
/// 都在 UI 线程执行，可以直接调用 <see cref="MainWindow"/> 与创建 WPF 窗口，不需要额外调度。
/// 播放控制统一走页面 command 消息（MainWindow.SendCommand → WebViewHost.PostCommand），
/// 与全局热键共用同一条链路。
/// </summary>
internal sealed class TrayIconService : IDisposable
{
    private readonly MainWindow _window;
    private readonly Forms.NotifyIcon _icon;
    private readonly Icon? _ownedIcon;
    private bool _shownHint;
    private bool _disposed;
    private readonly Forms.Timer _clickTimer;

    // 菜单状态：右键才建窗口，先把状态攒在这些字段里，弹出时一次性灌进去。
    private TrayMenuWindow? _menu;
    // 右下角提示卡片：第一次提示时创建，之后 Hide/Show 复用（和托盘菜单同一套生命周期）。
    private TrayToastWindow? _toast;
    private bool _playing;
    private string _wallpaperTitle = "未启用";
    private bool _wallpaperPaused;
    private bool _wallpaperRunning;

    public TrayIconService(MainWindow window)
    {
        _window = window;

        _ownedIcon = TryLoadProcessIcon();
        _icon = new Forms.NotifyIcon
        {
            Text = "Zilux2",
            Icon = _ownedIcon ?? SystemIcons.Application,
            Visible = false,
        };

        _icon.MouseClick += OnIconMouseClick;
        _icon.MouseUp += OnIconMouseUp;
        _clickTimer = new Forms.Timer { Interval = 250 };
        _clickTimer.Tick += OnClickTimerTick;
        _window.HiddenToTray += OnHiddenToTray;
        // 用户自己把主窗口叫回来了（托盘单击 / 热键 / 第二实例）：右下角还在的提示就该收起。
        _window.Activated += OnWindowActivated;

        try
        {
            _icon.Visible = true;
            IsAvailable = true;
        }
        catch (Exception exception)
        {
            HostLog.Error("tray.start failed", exception);
            Dispose();
            return;
        }

        HostLog.Info($"tray.start icon={(_ownedIcon is not null ? "process" : "fallback")}");

        // 调试用：设 ZILUX2_TRAY_MENU_PREVIEW=1 启动，应用起来后直接把右键菜单弹在鼠标处，
        // 用来截屏核对菜单观感（和 ZILUX2_WEBVIEW_ARGS 同一类调试口子，不设就不生效）。
        if (Environment.GetEnvironmentVariable("ZILUX2_TRAY_MENU_PREVIEW") == "1")
        {
            System.Windows.Application.Current?.Dispatcher.BeginInvoke(
                new Action(() =>
                {
                    try
                    {
                        var menu = EnsureMenu();
                        menu.SetIslandEnabled(_window.IsIslandAvailable);
            menu.SyncShellVisibility(!_window.IsVisible);
                        menu.SyncPlayback(_playing);
                        menu.SyncWallpaper(_wallpaperTitle, _wallpaperPaused, _wallpaperRunning);
                        menu.ToggleAtCursor();
                    }
                    catch (Exception exception)
                    {
                        HostLog.Warn($"tray.menu preview failed: {exception.Message}");
                    }
                }),
                System.Windows.Threading.DispatcherPriority.ApplicationIdle);
        }

        // 调试用：设 ZILUX2_TRAY_TOAST_PREVIEW=1（正在播放）/ notice（无曲目提示）/ warning（掉登录警示）启动，
        // 应用起来后在右下角弹一次提示卡片，用来截屏核对观感（和 ZILUX2_TRAY_MENU_PREVIEW 同一类调试口子，不设就不生效）。
        var preview = Environment.GetEnvironmentVariable("ZILUX2_TRAY_TOAST_PREVIEW");
        if (!string.IsNullOrWhiteSpace(preview))
        {
            StartToastPreview(preview.Trim().ToLowerInvariant());
        }
    }

    private void StartToastPreview(string mode)
    {
        var attempts = 0;
        var timer = new DispatcherTimer { Interval = TimeSpan.FromSeconds(1.5) };
        timer.Tick += (_, _) =>
        {
            attempts++;
            if (mode == "warning" || mode == "notice")
            {
                if (attempts < 2)
                {
                    return;
                }

                timer.Stop();
                try
                {
                    if (mode == "warning")
                    {
                        ShowToast(
                            "网易云音乐 登录已失效",
                            "后台检测到登录状态已过期，请打开 Zilux2 重新登录。",
                            warning: true,
                            stay: TimeSpan.FromSeconds(7),
                            logTag: "preview-warning");
                    }
                    else
                    {
                        ShowToast(
                            "Zilux2 仍在后台运行",
                            "点击卡片或托盘图标回到窗口",
                            warning: false,
                            stay: TimeSpan.FromSeconds(5),
                            logTag: "preview-notice");
                    }
                }
                catch (Exception exception)
                {
                    HostLog.Warn($"tray.toast preview failed: {exception.Message}");
                }

                return;
            }

            var state = _window.CurrentMediaState;
            var hasTrack = state is not null && !string.IsNullOrWhiteSpace(state.Title);
            // 优先等「正在播放」那一刻再弹（自动续播可能晚几秒开始）；等不到就按当前状态弹。
            if (attempts < 40 && !(hasTrack && state!.Playing))
            {
                return;
            }

            timer.Stop();
            try
            {
                if (state is not null && !string.IsNullOrWhiteSpace(state.Title))
                {
                    ShowNowPlayingToast(state, "preview");
                }
                else
                {
                    ShowToast(
                        "Zilux2 仍在后台运行",
                        "点击卡片或托盘图标回到窗口",
                        warning: false,
                        stay: TimeSpan.FromSeconds(5),
                        logTag: "preview");
                }
            }
            catch (Exception exception)
            {
                HostLog.Warn($"tray.toast preview failed: {exception.Message}");
            }
        };
        timer.Start();
    }

    /// <summary>托盘图标是否真的挂上了资源管理器；失败时 App 不会保留这个实例。</summary>
    internal bool IsAvailable { get; private set; }

    private static Icon? TryLoadProcessIcon()
    {
        try
        {
            var path = Environment.ProcessPath;
            if (string.IsNullOrEmpty(path))
            {
                return null;
            }

            using var extracted = Icon.ExtractAssociatedIcon(path);
            return extracted is null ? null : (Icon)extracted.Clone();
        }
        catch (Exception exception)
        {
            HostLog.Warn($"tray.start icon failed: {exception.Message}");
            return null;
        }
    }

    private void OnIconMouseClick(object? sender, Forms.MouseEventArgs e)
    {
        if (!_disposed && e.Button == Forms.MouseButtons.Middle)
        {
            _window.OpenAudioIsland();
            return;
        }

        if (_disposed || e.Button != Forms.MouseButtons.Left)
        {
            return;
        }

        // 单击延迟 250ms 执行「显示/隐藏」；期间第二次点击按双击处理，直接显示窗口（B23）。
        if (_clickTimer.Enabled)
        {
            _clickTimer.Stop();
            HostLog.Info("tray.click double show");
            _window.ShowFromTray();
            return;
        }

        _clickTimer.Start();
    }

    private void OnIconMouseUp(object? sender, Forms.MouseEventArgs e)
    {
        if (_disposed || e.Button != Forms.MouseButtons.Right)
        {
            return;
        }

        // 右键：自绘菜单。已经开着就收起（和系统托盘菜单的手感一致）。
        try
        {
            var menu = EnsureMenu();
            menu.SetIslandEnabled(_window.IsIslandAvailable);
            menu.SyncShellVisibility(!_window.IsVisible);
            menu.SyncPlayback(_playing);
            menu.SyncWallpaper(_wallpaperTitle, _wallpaperPaused, _wallpaperRunning);
            menu.ToggleAtCursor();
        }
        catch (Exception exception)
        {
            HostLog.Warn($"tray.menu failed: {exception.GetType().Name}: {exception.Message}");
        }
    }

    private TrayMenuWindow EnsureMenu()
    {
        if (_menu is not null)
        {
            return _menu;
        }

        var menu = new TrayMenuWindow
        {
            OpenIslandRequested = _window.OpenAudioIsland,
            ShowMainRequested = () => _window.ShowFromTray(),
            TogglePlayRequested = () => _window.SendCommand("togglePlay"),
            PreviousRequested = () => _window.SendCommand("prev"),
            NextRequested = () => _window.SendCommand("next"),
            ToggleWallpaperPauseRequested = () => _window.ToggleWallpaperPauseFromHotkey(),
            NextWallpaperRequested = () => _window.NextWallpaperFromHotkey(),
            UnlockLyricsRequested = () => _window.UnlockDesktopLyrics(),
            OpenSettingsRequested = () => _window.OpenSettingsFromTray(),
            ExitRequested = () => _window.CloseForReal(),
        };

        _menu = menu;
        return menu;
    }

    private void OnClickTimerTick(object? sender, EventArgs e)
    {
        _clickTimer.Stop();
        if (!_disposed)
        {
            _window.ToggleFromTray();
        }
    }

    /// <summary>壁纸状态推送：菜单里的名字与「暂停/继续」文案跟着画布走。</summary>
    internal void UpdateWallpaperState(string title, bool paused, bool running)
    {
        if (_disposed)
        {
            return;
        }

        _wallpaperTitle = title;
        _wallpaperPaused = paused;
        _wallpaperRunning = running;
        _menu?.SyncWallpaper(title, paused, running);
    }

    /// <summary>页面播放状态推送：菜单文案与播放态同步（B23）。</summary>
    internal void UpdatePlaybackState(bool playing)
    {
        if (_disposed)
        {
            return;
        }

        _playing = playing;
        _menu?.SyncPlayback(playing);
    }

    private void OnHiddenToTray(object? sender, EventArgs e)
    {
        if (_disposed)
        {
            return;
        }

        _menu?.SyncShellVisibility(true);

        if (_shownHint)
        {
            return;
        }

        _shownHint = true;
        // 有当前曲目就弹「正在播放」卡片（封面 + 歌名 / 歌手，配色跟随封面）；没有曲目信息才退回通用文案。
        var media = _window.CurrentMediaState;
        if (media is not null && !string.IsNullOrWhiteSpace(media.Title))
        {
            ShowNowPlayingToast(media, "close-hint");
            return;
        }

        ShowToast(
            "Zilux2 仍在后台运行",
            "点击卡片或托盘图标回到窗口",
            warning: false,
            stay: TimeSpan.FromSeconds(5),
            logTag: "close-hint");
    }

    /// <summary>页面报来的曲目变化：提示卡片正在显示「正在播放」时跟着换歌名、封面和配色。</summary>
    internal void UpdateNowPlaying(MediaState state)
    {
        if (_disposed)
        {
            return;
        }

        if (_toast is { IsShowing: true } toast)
        {
            toast.UpdateNowPlaying(state);
        }
    }

    /// <summary>
    /// 登录状态检测（第四十六轮）：窗口在托盘/后台时，某个平台掉登录在右下角提醒一下。
    /// 窗口可见时前端会弹 toast，这里不重复打扰。
    /// </summary>
    public void NotifyAccountExpired(string source)
    {
        if (_disposed)
        {
            return;
        }

        var label = source switch
        {
            "netease" => "网易云音乐",
            "qq" => "QQ 音乐",
            _ => source,
        };

        ShowToast(
            $"{label} 登录已失效",
            "后台检测到登录状态已过期，请打开 Zilux2 重新登录。",
            warning: true,
            stay: TimeSpan.FromSeconds(7),
            logTag: $"account-expired source={source}");
    }

    /// <summary>右下角自绘提示卡片（和托盘菜单同一套材质，单行横条）；卡片自己弹不出来时才退回系统气泡兜底。</summary>
    private void ShowToast(string title, string message, bool warning, TimeSpan stay, string logTag)
    {
        try
        {
            var toast = EnsureToast();
            toast.ShowNotice(title, message, warning, stay);
            HostLog.Info($"tray.toast shown {logTag}");
        }
        catch (Exception exception)
        {
            HostLog.Warn($"tray.toast failed ({logTag}): {exception.Message}");
            // 自绘失败（例如 WPF 资源异常）时退回 Windows 系统气泡，提醒别整个丢掉。
            ShowFallbackBalloon(
                title,
                message,
                warning ? Forms.ToolTipIcon.Warning : Forms.ToolTipIcon.Info,
                (int)stay.TotalMilliseconds,
                logTag);
        }
    }

    /// <summary>关闭到托盘时的「正在播放」提示卡片：跟着当前歌曲换封面、歌名与配色；自绘失败时退回系统气泡。</summary>
    private void ShowNowPlayingToast(MediaState media, string logTag)
    {
        var stay = TimeSpan.FromSeconds(6);
        try
        {
            var toast = EnsureToast();
            toast.ShowNowPlaying(media, stay);
            HostLog.Info($"tray.toast shown {logTag} track=\"{media.Title}\" cover={(string.IsNullOrWhiteSpace(media.CoverUrl) ? "none" : "yes")}");
        }
        catch (Exception exception)
        {
            HostLog.Warn($"tray.toast failed ({logTag}): {exception.Message}");
            var track = string.Join(" - ", new[] { media.Title, media.Artist }.Where(part => !string.IsNullOrWhiteSpace(part)));
            ShowFallbackBalloon(
                "Zilux2 仍在后台运行",
                "点击卡片或托盘图标回到窗口" + (track.Length > 0 ? "。正在播放：" + track : string.Empty),
                Forms.ToolTipIcon.Info,
                (int)stay.TotalMilliseconds,
                logTag);
        }
    }

    private TrayToastWindow EnsureToast()
    {
        if (_toast is not null)
        {
            return _toast;
        }

        var toast = new TrayToastWindow { ActivateRequested = () => _window.ShowFromTray() };
        _toast = toast;
        return toast;
    }

    private void ShowFallbackBalloon(string title, string message, Forms.ToolTipIcon icon, int timeoutMs, string logTag)
    {
        try
        {
            _icon.BalloonTipTitle = title;
            _icon.BalloonTipText = message;
            _icon.BalloonTipIcon = icon;
            _icon.ShowBalloonTip(timeoutMs);
            HostLog.Info($"tray.balloon fallback {logTag}");
        }
        catch (Exception exception)
        {
            HostLog.Warn($"tray.balloon fallback failed ({logTag}): {exception.Message}");
        }
    }

    /// <summary>主窗口被叫回前台（托盘单击 / 热键 / 第二实例）：右下角还在的提示顺手收起。</summary>
    private void OnWindowActivated(object? sender, EventArgs e)
    {
        if (!_disposed && _toast is { IsShowing: true } toast)
        {
            toast.Dismiss();
        }
    }

    public void Dispose()
    {
        if (_disposed)
        {
            return;
        }

        _disposed = true;
        try
        {
            _clickTimer.Stop();
            _clickTimer.Dispose();
            _icon.MouseClick -= OnIconMouseClick;
            _icon.MouseUp -= OnIconMouseUp;
            _window.HiddenToTray -= OnHiddenToTray;
            _window.Activated -= OnWindowActivated;
        }
        catch
        {
            // 窗口可能已经销毁；事件解绑失败不影响进程退出。
        }

        try
        {
            _icon.Visible = false;
        }
        catch
        {
            // 资源管理器重启等场景下 NotifyIcon 可能已经失效。
        }

        try
        {
            _menu?.Close();
            _menu = null;
        }
        catch (Exception exception)
        {
            HostLog.Warn($"tray.dispose menu failed: {exception.Message}");
        }

        try
        {
            _toast?.Close();
            _toast = null;
        }
        catch (Exception exception)
        {
            HostLog.Warn($"tray.dispose toast failed: {exception.Message}");
        }

        try
        {
            _icon.Dispose();
        }
        catch (Exception exception)
        {
            HostLog.Warn($"tray.dispose icon failed: {exception.Message}");
        }

        _ownedIcon?.Dispose();
        HostLog.Info("tray.dispose");
    }
}
