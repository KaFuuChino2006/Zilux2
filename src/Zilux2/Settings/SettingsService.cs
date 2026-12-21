using System.Globalization;
using System.IO;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using Zilux2.Storage;

namespace Zilux2.Settings;

// Contract docs/zilux2-settings-contract.md: host owns persistence, the page only sends patches.
internal sealed class SettingsService : IDisposable
{
    internal const int CurrentVersion = 1;
    internal const string PathOverrideEnvironmentVariable = "ZILUX2_SETTINGS_PATH";

    private const int SaveDebounceMilliseconds = 300;

    private static readonly UTF8Encoding Utf8NoBom = new(encoderShouldEmitUTF8Identifier: false);
    private static readonly JsonSerializerOptions FileJsonOptions = new() { WriteIndented = true };

    private static readonly string[] KnownTopLevelKeys = { "version", "general", "appearance", "playback", "downloads", "updates", "shortcuts", "remote", "wallpaper", "osd", "liveLyrics" };

    /// <summary>快捷键字符串的最大长度；超长按非法值回落，避免把垃圾写进 settings.json。</summary>
    private const int MaxShortcutChars = 64;

    /// <summary>音频设备 ID 的最大长度（WASAPI 端点 ID 约 100 字符，浏览器 deviceId 更长）。</summary>
    private const int MaxDeviceIdChars = 512;

    /// <summary>单个文件路径的长度上限（长路径在 Win10+ 合法，留足余量）。</summary>
    private const int MaxPathChars = 1024;

    private readonly object _gate = new();
    private readonly string _path;
    private readonly System.Threading.Timer _saveTimer;
    private SettingsModel _state;
    private JsonObject? _loadedDocument;
    private bool _dirty;
    private bool _loadFailed;
    private int _saveFailures;
    private bool _disposed;

    internal SettingsService(string? pathOverride = null)
    {
        _path = Path.GetFullPath(string.IsNullOrWhiteSpace(pathOverride) ? ResolveDefaultPath() : pathOverride.Trim());
        _state = Load(out _loadedDocument);
        _saveTimer = new System.Threading.Timer(_ => OnSaveTimer(), null, Timeout.Infinite, Timeout.Infinite);
        HostLog.Info($"[settings] ready path={_path}");
    }

    internal string SettingsPath => _path;

    internal bool StartMaximized
    {
        get
        {
            lock (_gate)
            {
                return _state.General.StartMaximized;
            }
        }
    }

    /// <summary>主窗口上次的位置与大小（DIP）；未记录时为 null。</summary>
    internal (double Left, double Top, double Width, double Height)? MainWindowBounds
    {
        get
        {
            lock (_gate)
            {
                var general = _state.General;
                if (general.MainWindowLeft is not double left || general.MainWindowTop is not double top ||
                    general.MainWindowWidth is not double width || general.MainWindowHeight is not double height)
                {
                    return null;
                }

                return (left, top, width, height);
            }
        }
    }

    /// <summary>启动和设置内预览共用同一组参数。</summary>
    internal bool SplashEnabled
    {
        get
        {
            lock (_gate)
            {
                return _state.General.Splash;
            }
        }
    }

    internal bool ReduceMotion
    {
        get { lock (_gate) return _state.Appearance.ReduceMotion; }
    }

    internal string SplashTitle
    {
        get
        {
            lock (_gate)
            {
                return _state.General.SplashTitle;
            }
        }
    }

    internal string SplashSubtitle
    {
        get
        {
            lock (_gate)
            {
                return _state.General.SplashSubtitle;
            }
        }
    }

    /// <summary>开机自启：是否把本程序注册进 HKCU\...\Run（由 App 启动时幂等 apply）。</summary>
    internal bool AutoLaunch
    {
        get
        {
            lock (_gate)
            {
                return _state.General.AutoLaunch;
            }
        }
    }

    /// <summary>开机自启时是否隐藏主界面（决定 Run 项命令行是否带 --hidden）。</summary>
    internal bool AutoStartHidden
    {
        get
        {
            lock (_gate)
            {
                return _state.General.AutoStartHidden;
            }
        }
    }

    /// <summary>点右上角 × 时的行为：tray=隐藏到托盘；exit=直接退出软件。</summary>
    internal string CloseAction
    {
        get
        {
            lock (_gate)
            {
                return _state.General.CloseAction;
            }
        }
    }

    /// <summary>本地曲库目录自动监控开关（LocalMusicService.Watch 的启停依据）。</summary>
    internal bool WatchLocalFolder
    {
        get
        {
            lock (_gate)
            {
                return _state.General.WatchLocalFolder;
            }
        }
    }

    /// <summary>Windows 系统媒体控制开关（关掉后不再向任务栏/音量弹窗暴露 Now Playing）。</summary>
    internal bool MediaSessionEnabled
    {
        get
        {
            lock (_gate)
            {
                return _state.General.MediaSession;
            }
        }
    }

    /// <summary>桌面歌词窗口的显示状态与样式（窗口由 MainWindow 懒创建）。</summary>
    internal (bool Enabled, bool Locked, int FontSize, bool Topmost, string Weight, int BackdropOpacity, string Style,
        int FanLines, int FanWidth) DesktopLyricsOptions
    {
        get
        {
            lock (_gate)
            {
                var general = _state.General;
                return (general.DesktopLyrics, general.DesktopLyricsLocked, general.DesktopLyricsFontSize, general.DesktopLyricsTopmost,
                    general.DesktopLyricsWeight, general.DesktopLyricsBackdropOpacity, general.DesktopLyricsStyle,
                    general.DesktopLyricsFanLines, general.DesktopLyricsFanWidth);
            }
        }
    }

    /// <summary>桌面歌词上次关闭位置；坐标不完整或没有记录时返回 null。</summary>
    internal (double Left, double Top)? DesktopLyricsPosition
    {
        get
        {
            lock (_gate)
            {
                var general = _state.General;
                if (general.DesktopLyricsLeft is double left && general.DesktopLyricsTop is double top)
                {
                    return (left, top);
                }

                return null;
            }
        }
    }

    /// <summary>桌面背景歌词开关（背景窗口由 MainWindow 懒创建）。</summary>
    internal bool BackgroundLyricsEnabled
    {
        get
        {
            lock (_gate)
            {
                return _state.General.BackgroundLyrics;
            }
        }
    }

    /// <summary>桌面背景歌词铺在哪几块屏（Screen.DeviceName；空数组 = 主屏）。</summary>
    internal string[] BackgroundLyricsScreens
    {
        get
        {
            lock (_gate)
            {
                return (string[])_state.General.BackgroundLyricsScreens.Clone();
            }
        }
    }

    /// <summary>「切换系统输出」快捷键参与轮换的设备 ID（空数组 = 全部活动播放设备）。</summary>
    internal string[] SystemOutputRotation
    {
        get
        {
            lock (_gate)
            {
                return (string[])_state.General.SystemOutputRotation.Clone();
            }
        }
    }

    // Read by the audio feature service on its capture thread, so it must stay cheap and locked.
    internal bool AudioReactive
    {
        get
        {
            lock (_gate)
            {
                return _state.Playback.AudioReactive;
            }
        }
    }

    /// <summary>迷你播放器尺寸预设（compact/standard/wide）。</summary>
    internal string MiniSize
    {
        get
        {
            lock (_gate)
            {
                return _state.Appearance.MiniSize;
            }
        }
    }

    /// <summary>迷你播放器是否置顶。</summary>
    internal bool MiniAlwaysOnTop
    {
        get
        {
            lock (_gate)
            {
                return _state.Appearance.MiniAlwaysOnTop;
            }
        }
    }

    /// <summary>界面明暗：system 跟随 Windows，light / dark 为手动固定，schedule 按本地时间表。</summary>
    internal string ColorMode
    {
        get
        {
            lock (_gate)
            {
                return _state.Appearance.ColorMode;
            }
        }
    }

    internal string DayStartTime
    {
        get
        {
            lock (_gate)
            {
                return _state.Appearance.DayStartTime;
            }
        }
    }

    internal string NightStartTime
    {
        get
        {
            lock (_gate)
            {
                return _state.Appearance.NightStartTime;
            }
        }
    }

    internal string SunriseTime
    {
        get
        {
            lock (_gate)
            {
                return _state.Appearance.SunriseTime;
            }
        }
    }

    internal string SunsetTime
    {
        get
        {
            lock (_gate)
            {
                return _state.Appearance.SunsetTime;
            }
        }
    }

    internal string SunLocation
    {
        get
        {
            lock (_gate)
            {
                return _state.Appearance.SunLocation;
            }
        }
    }

    internal string SunLocationSource
    {
        get
        {
            lock (_gate)
            {
                return _state.Appearance.SunLocationSource;
            }
        }
    }

    internal double? SunLatitude
    {
        get
        {
            lock (_gate)
            {
                return _state.Appearance.SunLatitude;
            }
        }
    }

    internal double? SunLongitude
    {
        get
        {
            lock (_gate)
            {
                return _state.Appearance.SunLongitude;
            }
        }
    }

    internal string SunUpdatedAt
    {
        get
        {
            lock (_gate)
            {
                return _state.Appearance.SunUpdatedAt;
            }
        }
    }

    /// <summary>按当前设置解析此刻是否深色（定时模式取本地时钟，日出日落模式取缓存预报并兼容缺省）。</summary>
    internal bool IsAppDarkNow()
    {
        lock (_gate)
        {
            return AppearanceSettings.IsColorModeDark(
                _state.Appearance.ColorMode,
                _state.Appearance.DayStartTime,
                _state.Appearance.NightStartTime,
                sunriseTime: _state.Appearance.SunriseTime,
                sunsetTime: _state.Appearance.SunsetTime);
        }
    }

    /// <summary>下载目录（空字符串表示用 Windows 音乐目录）。</summary>
    internal string DownloadDirectory
    {
        get
        {
            lock (_gate)
            {
                return _state.Downloads.Directory;
            }
        }
    }

    /// <summary>下载音质（standard/high/lossless）。</summary>
    internal string DownloadQuality
    {
        get
        {
            lock (_gate)
            {
                return _state.Downloads.Quality;
            }
        }
    }

    /// <summary>同时下载的任务数（1–4）。</summary>
    internal int DownloadMaxConcurrent
    {
        get
        {
            lock (_gate)
            {
                return _state.Downloads.MaxConcurrent;
            }
        }
    }

    /// <summary>下载文件名模板。</summary>
    internal string DownloadFileNameTemplate
    {
        get
        {
            lock (_gate)
            {
                return _state.Downloads.FileNameTemplate;
            }
        }
    }

    /// <summary>下载完成后自动打开所在文件夹。</summary>
    internal bool DownloadOpenFolderWhenDone
    {
        get
        {
            lock (_gate)
            {
                return _state.Downloads.OpenFolderWhenDone;
            }
        }
    }

    /// <summary>启动后是否自动检查更新。</summary>
    internal bool UpdateAutoCheck
    {
        get
        {
            lock (_gate)
            {
                return _state.Updates.AutoCheck;
            }
        }
    }

    /// <summary>更新方式：auto=应用内更新，notify=仅提示。</summary>
    internal string UpdateMode
    {
        get
        {
            lock (_gate)
            {
                return _state.Updates.Mode;
            }
        }
    }

    /// <summary>更新检查/下载是否直连 GitHub（绕过系统代理）。</summary>
    internal bool UpdateDirectConnection
    {
        get
        {
            lock (_gate)
            {
                return _state.Updates.DirectConnection;
            }
        }
    }

    /// <summary>设置里覆盖的 GitHub 仓库；空字符串表示使用程序集内烘焙的仓库。</summary>
    internal string UpdateRepoOverride
    {
        get
        {
            lock (_gate)
            {
                return _state.Updates.Repo;
            }
        }
    }

    /// <summary>快捷键配置的完整副本（UI 线程应用热键时读取，见 MainWindow.ApplyShortcutSettings）。</summary>
    internal ShortcutSettings ShortcutsSnapshot
    {
        get
        {
            lock (_gate)
            {
                return _state.Shortcuts.Clone();
            }
        }
    }

    /// <summary>
    /// 手机遥控（<c>remote</c> 段）：开关与固定端口。只由 <c>RemoteService</c> 读写，
    /// 设置页的卡片走宿主消息而不是 settings patch，避免和设置白名单耦合。
    /// </summary>
    internal (bool Enabled, int Port) RemoteOptions
    {
        get
        {
            lock (_gate)
            {
                return (_state.Remote.Enabled, _state.Remote.Port);
            }
        }
    }

    /// <summary>写回手机遥控开关/端口（越界端口按 0 = 自动，交给 RemoteService 挑端口）。</summary>
    internal void SetRemoteOptions(bool enabled, int port)
    {
        var normalized = port is > 0 and <= 65535 ? port : 0;
        lock (_gate)
        {
            if (_disposed)
            {
                return;
            }

            if (_state.Remote.Enabled == enabled && _state.Remote.Port == normalized)
            {
                return;
            }

            _state.Remote.Enabled = enabled;
            _state.Remote.Port = normalized;
            MarkDirtyLocked();
        }

        HostLog.Info($"[settings] remote enabled={(enabled ? 1 : 0)} port={normalized}");
    }

    /// <summary>
    /// <c>shortcuts</c> 段被 patch/reset 后触发（其它设置的变化不触发，避免拖动音量等操作反复
    /// 注销/注册全局热键）。回调可能来自 UI 线程；MainWindow 负责再切一次 Dispatcher。
    /// </summary>
    internal event Action? ShortcutsChanged;

    /// <summary>
    /// <c>general</c> 段被 patch/reset 后触发（开机自启 / 本地目录监控这类需要宿主立即生效的
    /// 设置）。其它段的变化不触发；回调和 <see cref="ShortcutsChanged"/> 一样在锁外、可能在 UI 线程。
    /// </summary>
    internal event Action? GeneralChanged;

    /// <summary><c>wallpaper</c> 段被 patch/reset 后触发，宿主据此重配壁纸运行时（可能来自 UI 线程）。</summary>
    internal event Action? WallpaperChanged;

    /// <summary><c>osd</c> 段被 patch/reset 后触发；MainWindow 据此即时应用胶囊开关与行为。</summary>
    internal event Action? OsdChanged;

    /// <summary><c>appearance</c> 段被 patch/reset 后触发；宿主据此同步定时器与原生灵动岛明暗。</summary>
    internal event Action? AppearanceChanged;

    internal double PlaybackVolume
    {
        get { lock (_gate) return _state.Playback.Volume; }
    }

    /// <summary>桌面胶囊设置的线程安全副本。</summary>
    internal OsdSettings OsdSnapshot
    {
        get
        {
            lock (_gate)
            {
                return _state.Osd.Clone();
            }
        }
    }

    /// <summary>壁纸设置的完整副本（宿主/端点读取时用，避免持有可变状态）。</summary>
    internal WallpaperSettings WallpaperSnapshot
    {
        get
        {
            lock (_gate)
            {
                return _state.Wallpaper.Clone();
            }
        }
    }

    /// <summary>改写壁纸设置并触发 <see cref="WallpaperChanged"/>；不返回 keys（壁纸段不参与前端白名单校验）。</summary>
    internal void UpdateWallpaper(Action<WallpaperSettings> mutate)
    {
        lock (_gate)
        {
            if (_disposed)
            {
                return;
            }

            mutate(_state.Wallpaper);
            MarkDirtyLocked();
        }

        RaiseWallpaperChanged();
    }

    internal static string ResolveDefaultPath()
    {
        var overridePath = Environment.GetEnvironmentVariable(PathOverrideEnvironmentVariable);
        if (!string.IsNullOrWhiteSpace(overridePath))
        {
            return overridePath.Trim();
        }

        return Path.Combine(HostFolders.Root, "settings.json");
    }

    internal LiveLyricsSettings LiveLyricsSnapshot
    {
        get { lock (_gate) { return _state.LiveLyrics.Clone(); } }
    }

    internal event Action? LiveLyricsChanged;

    internal void UpdateLiveLyrics(Action<LiveLyricsSettings> mutate)
    {
        lock (_gate)
        {
            if (_disposed) return;
            mutate(_state.LiveLyrics);
            MarkDirtyLocked();
        }
        try { LiveLyricsChanged?.Invoke(); }
        catch (Exception exception) { HostLog.Error("[liveLyrics] changed handler failed", exception); }
    }

    // Full snapshot pushed to the page (contract section 3.2). Serialized under the lock so a
    // concurrent patch can never hand out a half-updated state.
    internal string CreateSnapshotJson()
    {
        lock (_gate)
        {
            var message = new HostSettingsMessage { State = _state };
            return JsonSerializer.Serialize(message, SettingsJsonContext.Default.HostSettingsMessage);
        }
    }

    internal void Patch(JsonElement patch)
    {
        if (patch.ValueKind != JsonValueKind.Object)
        {
            HostLog.Warn("[settings] patch ignored (not an object)");
            return;
        }

        var shortcutsChanged = false;
        var generalChanged = false;
        var wallpaperChanged = false;
        var osdChanged = false;
        var appearanceChanged = false;
        var liveLyricsChanged = false;
        lock (_gate)
        {
            if (_disposed)
            {
                return;
            }

            // 先拍一张「打补丁前」的快照，补完再拍一张：Read* 助手只要看到键就 keys.Add，
            // 即使值是非法类型（回落 fallback）也照样算「改过」——那会触发一次无意义的保存
            // 与 GeneralChanged 广播，前端收到后重拉设置，看起来就是「改完自己弹回去了」。
            // 用前后快照把「值真的变了」的键留下，非法值/同值补丁自然被过滤掉。
            var beforeNode = JsonSerializer.SerializeToNode(_state, SettingsJsonContext.Default.SettingsModel)?.AsObject();
            var keys = ApplyKnownValues(patch, _state);
            var afterNode = JsonSerializer.SerializeToNode(_state, SettingsJsonContext.Default.SettingsModel)?.AsObject();
            keys = KeepChangedKeys(keys, beforeNode, afterNode);

            if (keys.Count == 0)
            {
                HostLog.Info("[settings] patch no-op (values unchanged or invalid)");
                return;
            }

            // 两套桌面歌词互斥：同时开启会创建两个歌词窗口并重复渲染。
            // 以本次 patch 显式打开的那个为准；同一包同时打开时背景歌词优先。
            var wantsBackgroundLyrics =
                keys.Contains("general.backgroundLyrics") && _state.General.BackgroundLyrics;
            var wantsDesktopLyrics =
                keys.Contains("general.desktopLyrics") && _state.General.DesktopLyrics;
            if (wantsBackgroundLyrics && _state.General.DesktopLyrics)
            {
                _state.General.DesktopLyrics = false;
                keys.Add("general.desktopLyrics");
                HostLog.Warn("[settings] desktopLyrics disabled because backgroundLyrics was enabled");
            }
            else if (wantsDesktopLyrics && _state.General.BackgroundLyrics)
            {
                _state.General.BackgroundLyrics = false;
                keys.Add("general.backgroundLyrics");
                HostLog.Warn("[settings] backgroundLyrics disabled because desktopLyrics was enabled");
            }

            HostLog.Info($"[settings] patch keys={string.Join(",", keys)}");
            MarkDirtyLocked();
            shortcutsChanged = keys.Exists(key => key.StartsWith("shortcuts.", StringComparison.Ordinal));
            generalChanged = keys.Exists(key => key.StartsWith("general.", StringComparison.Ordinal));
            wallpaperChanged = keys.Exists(key => key.StartsWith("wallpaper.", StringComparison.Ordinal));
            osdChanged = keys.Exists(key => key.StartsWith("osd.", StringComparison.Ordinal));
            appearanceChanged = keys.Exists(key => key.StartsWith("appearance.", StringComparison.Ordinal));
            liveLyricsChanged = keys.Exists(key => key.StartsWith("liveLyrics.", StringComparison.Ordinal));
        }

        // 回调放到锁外：监听方（MainWindow）会回头读 ShortcutsSnapshot 并注销/注册热键，
        // 在锁内通知会让保存定时器的线程与 UI 线程互相等待。
        if (shortcutsChanged)
        {
            RaiseShortcutsChanged();
        }

        if (generalChanged)
        {
            RaiseGeneralChanged();
        }

        if (wallpaperChanged)
        {
            RaiseWallpaperChanged();
        }

        if (osdChanged)
        {
            RaiseOsdChanged();
        }

        if (appearanceChanged)
        {
            RaiseAppearanceChanged();
        }
        if (liveLyricsChanged)
        {
            try { LiveLyricsChanged?.Invoke(); }
            catch (Exception exception) { HostLog.Error("[liveLyrics] changed handler failed", exception); }
        }
    }

    internal void Reset()
    {
        lock (_gate)
        {
            if (_disposed)
            {
                return;
            }

            _state = SettingsModel.CreateDefaults();
            // 保留 _loadedDocument，让 MergeUnknownKeys 继续写回未知顶层/内层键（契约 §2）。
            HostLog.Info("[settings] reset");
            MarkDirtyLocked();
        }

        // reset 一定会把 shortcuts 段恢复成默认值，所以无条件通知重新注册。
        RaiseShortcutsChanged();
        // general 段同理：开机自启 / 目录监控恢复到默认值。
        RaiseGeneralChanged();
        // wallpaper 段：壁纸运行时按默认值重配（关掉/回到 60fps 等）。
        RaiseWallpaperChanged();
        RaiseOsdChanged();
        RaiseAppearanceChanged();
        try { LiveLyricsChanged?.Invoke(); }
        catch (Exception exception) { HostLog.Error("[liveLyrics] changed handler failed", exception); }
    }

    public void Dispose()
    {
        lock (_gate)
        {
            if (_disposed)
            {
                return;
            }

            _disposed = true;
        }

        _saveTimer.Dispose();
        lock (_gate)
        {
            if (!_dirty)
            {
                return;
            }

            // Contract section 1: pending changes are flushed before the process exits.
            SaveLocked();
        }

        HostLog.Info("[settings] disposed");
    }

    private void RaiseShortcutsChanged()
    {
        var handler = ShortcutsChanged;
        if (handler is null)
        {
            return;
        }

        try
        {
            handler();
        }
        catch (Exception exception)
        {
            // 热键重注册失败不能影响设置保存/页面 ACK，只记日志。
            HostLog.Error("[settings] shortcuts changed handler failed", exception);
        }
    }

    private void RaiseGeneralChanged()
    {
        var handler = GeneralChanged;
        if (handler is null)
        {
            return;
        }

        try
        {
            handler();
        }
        catch (Exception exception)
        {
            // 开机自启 / 目录监控的即时应用失败也只记日志，不影响设置保存与页面 ACK。
            HostLog.Error("[settings] general changed handler failed", exception);
        }
    }

    private void RaiseWallpaperChanged()
    {
        var handler = WallpaperChanged;
        if (handler is null)
        {
            return;
        }

        try
        {
            handler();
        }
        catch (Exception exception)
        {
            // 壁纸运行时重配失败同样只记日志：设置本身已经落地，不该回滚。
            HostLog.Error("[settings] wallpaper changed handler failed", exception);
        }
    }

    private void RaiseOsdChanged()
    {
        var handler = OsdChanged;
        if (handler is null)
        {
            return;
        }

        try
        {
            handler();
        }
        catch (Exception exception)
        {
            HostLog.Error("[settings] osd changed handler failed", exception);
        }
    }

    private void RaiseAppearanceChanged()
    {
        var handler = AppearanceChanged;
        if (handler is null)
        {
            return;
        }

        try
        {
            handler();
        }
        catch (Exception exception)
        {
            HostLog.Error("[settings] appearance changed handler failed", exception);
        }
    }

    private void MarkDirtyLocked()
    {
        _dirty = true;
        _saveTimer.Change(SaveDebounceMilliseconds, Timeout.Infinite);
    }

    private void OnSaveTimer()
    {
        try
        {
            lock (_gate)
            {
                if (_disposed || !_dirty)
                {
                    return;
                }

                SaveLocked();
            }
        }
        catch (Exception exception)
        {
            HostLog.Error("[settings] save failed", exception);
        }
    }

    private void SaveLocked()
    {
        // 读取原文件失败且无法留副本时，宁可本次不保存，也不能用默认值覆盖用户文件（P1-01）。
        if (_loadFailed && !TryPreserveUnreadableSettings())
        {
            HostLog.Warn("[settings] save skipped: settings file was unreadable and no backup could be made");
            return;
        }

        _loadFailed = false;
        try
        {
            var document = JsonSerializer.SerializeToNode(_state, SettingsJsonContext.Default.SettingsModel)?.AsObject();
            if (document is null)
            {
                HostLog.Error("[settings] save failed: could not serialize state");
                return;
            }

            MergeUnknownKeys(document);

            var directory = Path.GetDirectoryName(_path);
            if (!string.IsNullOrEmpty(directory))
            {
                Directory.CreateDirectory(directory);
            }

            // Contract section 1: temp file + replace so a crash never leaves half-written JSON.
            // 临时文件名必须唯一（AtomicFile 用 GUID）：固定 ".tmp" 在两个实例（或一个实例 +
            // 手动导出）同时写时会互踩临时文件，File.Replace 抛「另一个程序正在使用此文件」，
            // 外层 catch 吞掉后表现为「设置没保存」，且没有日志。
            AtomicFile.WriteAllText(_path, document.ToJsonString(FileJsonOptions), Utf8NoBom);

            _dirty = false;
            _saveFailures = 0;
            HostLog.Info("[settings] save ok");
        }
        catch (Exception exception)
        {
            HostLog.Error("[settings] save failed", exception);
            TryDeleteTempFile();
            _saveFailures++;
            if (!_disposed && _saveFailures <= 3)
            {
                _dirty = true;
                _saveTimer.Change(2000 * _saveFailures, Timeout.Infinite);
                HostLog.Warn($"[settings] save retry scheduled attempt={_saveFailures}");
            }
        }
    }

    // Contract section 2: keys the host does not understand survive a save round-trip untouched.
    private void MergeUnknownKeys(JsonObject target)
    {
        if (_loadedDocument is null)
        {
            return;
        }

        foreach (var pair in _loadedDocument)
        {
            if (!KnownTopLevelKeys.Contains(pair.Key, StringComparer.Ordinal))
            {
                target[pair.Key] = pair.Value?.DeepClone();
                continue;
            }

            if (pair.Value is not JsonObject loadedSection || target[pair.Key] is not JsonObject savedSection)
            {
                continue;
            }

            foreach (var inner in loadedSection)
            {
                if (!IsKnownField(pair.Key, inner.Key))
                {
                    savedSection[inner.Key] = inner.Value?.DeepClone();
                }
            }
        }
    }

    private static bool IsKnownField(string section, string name) => section switch
    {
        "general" => name is "splash" or "splashTitle" or "splashSubtitle" or "startMaximized" or "autoLaunch" or "autoStartHidden" or "watchLocalFolder"
            or "mediaSession" or "desktopLyrics" or "desktopLyricsLocked" or "desktopLyricsFontSize" or "desktopLyricsTopmost"
            or "desktopLyricsWeight" or "desktopLyricsBackdropOpacity" or "backgroundLyrics"
            or "backgroundLyricsScreens"
            or "desktopLyricsLeft" or "desktopLyricsTop" or "systemOutputRotation"
            or "desktopLyricsStyle" or "desktopLyricsFanLines" or "desktopLyricsFanWidth"
            or "uiTemplate" or "closeAction",
        "appearance" => name is "theme" or "reduceMotion" or "glow" or "lyricsSize"
            or "playerBarExpanded" or "miniSize" or "miniAlwaysOnTop" or "motionBlur" or "colorMode"
            or "dayStartTime" or "nightStartTime"
            or "sunriseTime" or "sunsetTime" or "sunLocation" or "sunLocationSource"
            or "sunLatitude" or "sunLongitude" or "sunUpdatedAt",
        "playback" => name is "defaultSource" or "searchLimit" or "volume" or "audioReactive" or "quality"
            or "eqEnabled" or "eqPreset" or "eqGains" or "fadeEnabled" or "fadeMs"
            or "fadeOutMs" or "fadeInMs" or "fadeCurve" or "fadeVocal" or "fadeVocalTailMs"
            or "sleepFadeSeconds" or "sleepAction" or "appOutputMode" or "appOutputDeviceId" or "appOutputNative",
        "downloads" => name is "directory" or "quality" or "maxConcurrent" or "fileNameTemplate" or "openFolderWhenDone",
        "updates" => name is "autoCheck" or "mode" or "repo" or "directConnection",
        "shortcuts" => name is "enabled" or "alwaysHandleMediaKeys" or "playPause" or "prev" or "next" or "toggleWindow"
            or "volumeUp" or "volumeDown" or "mute" or "like" or "mode" or "mini" or "desktopLyrics" or "crossfade"
            or "appOutput" or "systemOutput" or "wallpaperNext" or "wallpaperPause",
        "remote" => name is "enabled" or "port",
        "osd" => name is "enabled" or "hoverControls" or "showLyrics" or "showSpectrum"
            or "systemVolumeKeys" or "avoidFullscreen" or "showInScreenshots" or "holdMs",
        "wallpaper" => name is "enabled" or "inAppEnabled" or "audioEnabled" or "audioVolume" or "audioFollowSystem"
            or "musicDuckMs" or "musicRestoreMs" or "occludeThreshold" or "closeToTray" or "autoLaunch"
            or "pageNormal" or "pageImmersive" or "pageRoom" or "pageLogin"
            or "transitionMode" or "transitionId" or "transitionMs" or "transitionExclude"
            or "rotationEnabled" or "rotationMinutes" or "rotationOrder" or "rotationFavoriteFirst" or "prewarm"
            or "desktopEnabled" or "desktopAttached" or "desktopSound" or "edgeBarEnabled" or "edgeBarDelayMs"
            or "frameRateLimit" or "renderScale" or "hardwareDecode" or "downsampleAbove" or "concurrentDecode"
            or "pauseOnMinimize" or "idleFpsAfterSec" or "idleFps" or "pauseOnBattery" or "pauseOnFullscreen"
            or "adaptiveQuality" or "reduceMotion"
            or "parallax" or "overlayEnabled" or "overlayTemplate" or "dimMode" or "dimBase" or "dimMax" or "dimEmaMs"
            or "brightness" or "contrast" or "saturation" or "blur" or "accentFromFrame" or "fitMode"
            or "visualizerEnabled" or "visualizerStyle" or "beatStrength"
            or "gridDensity" or "thumbConcurrency" or "watchFolders"
            or "cacheKeepDays" or "diagnosticsOpen",
        "liveLyrics" => name is "enabled" or "mode" or "width" or "height" or "background" or "solidColor",
        _ => false,
    };

    private SettingsModel Load(out JsonObject? loadedDocument)
    {
        loadedDocument = null;
        var defaults = SettingsModel.CreateDefaults();

        if (!File.Exists(_path))
        {
            HostLog.Info($"[settings] load path={_path} defaults (file missing)");
            return defaults;
        }

        string text;
        try
        {
            text = File.ReadAllText(_path, Encoding.UTF8);
        }
        catch (Exception exception)
        {
            HostLog.Warn($"[settings] load failed path={_path} err={exception.GetType().Name}: {exception.Message}");
            // 读失败不等于文件损坏：先尽量留一份副本；副本也失败时整个会话拒绝覆盖原文件（P1-01）。
            _loadFailed = !TryPreserveUnreadableSettings();
            return defaults;
        }

        JsonDocument document;
        try
        {
            document = JsonDocument.Parse(text);
        }
        catch (JsonException exception)
        {
            HostLog.Warn($"[settings] load failed path={_path} err=invalid json: {exception.Message}");
            BackupCorruptFile("invalid json");
            return defaults;
        }

        using (document)
        {
            var root = document.RootElement;
            if (root.ValueKind != JsonValueKind.Object)
            {
                HostLog.Warn($"[settings] load failed path={_path} err=root is not an object");
                BackupCorruptFile("root is not an object");
                return defaults;
            }

            // 版本判定只拒绝「来自未来」的文件：
            //  · 缺 version / 非数字 → 视为 v1（老版本或手改过），按 v1 读取；
            //  · version <= CurrentVersion → 正常读取（ApplyKnownValues 会忽略不认识的键并补默认值）；
            //  · version >  CurrentVersion → 新版本写的文件，本版本读不了语义，备份后回落默认值。
            // 老实现是「只要 version != 1 就整份重置并改名 .corrupt」——那会在 CurrentVersion
            // 提到 2 的那天把所有人的设置清空一次。
            var version = CurrentVersion;
            if (root.TryGetProperty("version", out var versionElement) &&
                versionElement.ValueKind == JsonValueKind.Number &&
                versionElement.TryGetInt32(out var fileVersion))
            {
                version = fileVersion;
            }

            if (version > CurrentVersion)
            {
                HostLog.Warn($"[settings] load: file version={version} newer than {CurrentVersion}, backing up and using defaults");
                BackupCorruptFile("version newer than app");
                return defaults;
            }

            ApplyKnownValues(root, defaults);
            EnforceLyricsExclusivity(defaults);
            loadedDocument = JsonNode.Parse(text) as JsonObject;
            HostLog.Info($"[settings] load path={_path} version={version}");
            return defaults;
        }
    }

    // Applies every known key that is present. Missing keys keep the current value; invalid
    // values also keep the current value (contract sections 1 and 2) - never throws.
    // Used both for loading a full document and for partial patches, so each fallback must be
    // the current state value instead of a hard-coded default.
    /// <summary>只保留「补丁前后取值真的不同」的键（按点分路径解析）。</summary>
    private static List<string> KeepChangedKeys(List<string> keys, JsonObject? before, JsonObject? after)
    {
        if (before is null || after is null)
        {
            return keys;
        }

        var changed = new List<string>(keys.Count);
        foreach (var key in keys)
        {
            var oldValue = ResolveKey(before, key);
            var newValue = ResolveKey(after, key);
            if (oldValue is not null && newValue is not null && JsonNode.DeepEquals(oldValue, newValue))
            {
                continue;
            }

            changed.Add(key);
        }

        return changed;
    }

    private static JsonNode? ResolveKey(JsonObject root, string key)
    {
        JsonNode? node = root;
        foreach (var part in key.Split('.'))
        {
            if (node is not JsonObject current || !current.TryGetPropertyValue(part, out node))
            {
                return null;
            }
        }

        return node;
    }

    private static List<string> ApplyKnownValues(JsonElement document, SettingsModel state)
    {
        var keys = new List<string>();

        if (TryGetObject(document, "general", out var general))
        {
            state.General.Splash = ReadBool(general, "splash", state.General.Splash, "general.splash", keys);
            state.General.SplashTitle = ReadSplashText(
                general, "splashTitle", state.General.SplashTitle, "general.splashTitle", keys);
            state.General.SplashSubtitle = ReadSplashText(
                general, "splashSubtitle", state.General.SplashSubtitle, "general.splashSubtitle", keys);
            state.General.StartMaximized = ReadBool(general, "startMaximized", state.General.StartMaximized, "general.startMaximized", keys);
            state.General.AutoLaunch = ReadBool(general, "autoLaunch", state.General.AutoLaunch, "general.autoLaunch", keys);
            state.General.AutoStartHidden = ReadBool(
                general, "autoStartHidden", state.General.AutoStartHidden, "general.autoStartHidden", keys);
            state.General.WatchLocalFolder = ReadBool(
                general, "watchLocalFolder", state.General.WatchLocalFolder, "general.watchLocalFolder", keys);
            state.General.MediaSession = ReadBool(
                general, "mediaSession", state.General.MediaSession, "general.mediaSession", keys);
            state.General.DesktopLyrics = ReadBool(
                general, "desktopLyrics", state.General.DesktopLyrics, "general.desktopLyrics", keys);
            state.General.DesktopLyricsLocked = ReadBool(
                general, "desktopLyricsLocked", state.General.DesktopLyricsLocked, "general.desktopLyricsLocked", keys);
            state.General.DesktopLyricsFontSize = ReadIntInRange(
                general, "desktopLyricsFontSize", 28, 64,
                state.General.DesktopLyricsFontSize, "general.desktopLyricsFontSize", keys);
            state.General.DesktopLyricsTopmost = ReadBool(
                general, "desktopLyricsTopmost", state.General.DesktopLyricsTopmost, "general.desktopLyricsTopmost", keys);
            state.General.DesktopLyricsWeight = ReadEnum(
                general, "desktopLyricsWeight", GeneralSettings.DesktopLyricsWeights,
                state.General.DesktopLyricsWeight, "general.desktopLyricsWeight", keys);
            state.General.DesktopLyricsBackdropOpacity = ReadIntInRange(
                general, "desktopLyricsBackdropOpacity", 30, 90,
                state.General.DesktopLyricsBackdropOpacity, "general.desktopLyricsBackdropOpacity", keys);
            state.General.BackgroundLyrics = ReadBool(
                general, "backgroundLyrics", state.General.BackgroundLyrics, "general.backgroundLyrics", keys);
            state.General.BackgroundLyricsScreens = ReadStringArray(
                general, "backgroundLyricsScreens", 8, 128,
                state.General.BackgroundLyricsScreens, "general.backgroundLyricsScreens", keys);
            state.General.DesktopLyricsLeft = ReadCoordinate(
                general, "desktopLyricsLeft", state.General.DesktopLyricsLeft, "general.desktopLyricsLeft", keys);
            state.General.DesktopLyricsTop = ReadCoordinate(
                general, "desktopLyricsTop", state.General.DesktopLyricsTop, "general.desktopLyricsTop", keys);
            state.General.SystemOutputRotation = ReadStringArray(
                general, "systemOutputRotation", 32, 256,
                state.General.SystemOutputRotation, "general.systemOutputRotation", keys);
            state.General.DesktopLyricsStyle = ReadEnum(
                general, "desktopLyricsStyle", GeneralSettings.DesktopLyricsStyles,
                state.General.DesktopLyricsStyle, "general.desktopLyricsStyle", keys);
            state.General.DesktopLyricsFanLines = ReadIntInRange(
                general, "desktopLyricsFanLines", 5, 15,
                state.General.DesktopLyricsFanLines, "general.desktopLyricsFanLines", keys);
            state.General.DesktopLyricsFanWidth = ReadIntInRange(
                general, "desktopLyricsFanWidth", 180, 360,
                state.General.DesktopLyricsFanWidth, "general.desktopLyricsFanWidth", keys);
            state.General.UiTemplate = ReadEnum(
                general, "uiTemplate", GeneralSettings.UiTemplates,
                state.General.UiTemplate, "general.uiTemplate", keys);
            state.General.CloseAction = ReadEnum(
                general, "closeAction", GeneralSettings.CloseActions,
                state.General.CloseAction, "general.closeAction", keys);
            state.General.MainWindowLeft = ReadCoordinate(
                general, "mainWindowLeft", state.General.MainWindowLeft, "general.mainWindowLeft", keys);
            state.General.MainWindowTop = ReadCoordinate(
                general, "mainWindowTop", state.General.MainWindowTop, "general.mainWindowTop", keys);
            state.General.MainWindowWidth = ReadOptionalDoubleInRange(
                general, "mainWindowWidth", 400, 20000, state.General.MainWindowWidth, "general.mainWindowWidth", keys);
            state.General.MainWindowHeight = ReadOptionalDoubleInRange(
                general, "mainWindowHeight", 300, 20000, state.General.MainWindowHeight, "general.mainWindowHeight", keys);
        }

        if (TryGetObject(document, "appearance", out var appearance))
        {
            state.Appearance.Theme = ReadEnum(
                appearance, "theme", AppearanceSettings.Themes, state.Appearance.Theme, "appearance.theme", keys);
            state.Appearance.ColorMode = ReadEnum(
                appearance, "colorMode", AppearanceSettings.ColorModes, state.Appearance.ColorMode, "appearance.colorMode", keys);
            var rawDayStart = ReadPlainString(
                appearance, "dayStartTime", 5, state.Appearance.DayStartTime, "appearance.dayStartTime", keys);
            var rawNightStart = ReadPlainString(
                appearance, "nightStartTime", 5, state.Appearance.NightStartTime, "appearance.nightStartTime", keys);
            if (!ColorSchedule.TryParseMinutes(rawDayStart, out _))
                rawDayStart = state.Appearance.DayStartTime;
            if (!ColorSchedule.TryParseMinutes(rawNightStart, out _))
                rawNightStart = state.Appearance.NightStartTime;
            var schedule = ColorSchedule.Normalize(rawDayStart, rawNightStart);
            state.Appearance.DayStartTime = schedule.DayStartTime;
            state.Appearance.NightStartTime = schedule.NightStartTime;
            var rawSunrise = ReadPlainString(
                appearance, "sunriseTime", 5, state.Appearance.SunriseTime, "appearance.sunriseTime", keys);
            var rawSunset = ReadPlainString(
                appearance, "sunsetTime", 5, state.Appearance.SunsetTime, "appearance.sunsetTime", keys);
            var sunTimes = ColorSchedule.NormalizeSunTimes(rawSunrise, rawSunset);
            state.Appearance.SunriseTime = sunTimes.SunriseTime;
            state.Appearance.SunsetTime = sunTimes.SunsetTime;
            state.Appearance.SunLocation = ReadPlainString(
                appearance, "sunLocation", 80, state.Appearance.SunLocation, "appearance.sunLocation", keys);
            state.Appearance.SunLocationSource = ReadEnum(
                appearance, "sunLocationSource", AppearanceSettings.SunLocationSources,
                state.Appearance.SunLocationSource, "appearance.sunLocationSource", keys);
            var hadSunCoordinates = state.Appearance.SunLatitude is not null || state.Appearance.SunLongitude is not null;
            state.Appearance.SunLatitude = ReadOptionalNullableDoubleInRange(
                appearance, "sunLatitude", -90, 90, state.Appearance.SunLatitude, "appearance.sunLatitude", keys);
            state.Appearance.SunLongitude = ReadOptionalNullableDoubleInRange(
                appearance, "sunLongitude", -180, 180, state.Appearance.SunLongitude, "appearance.sunLongitude", keys);
            if (state.Appearance.SunLocationSource == AppearanceSettings.SunLocationAuto ||
                state.Appearance.SunLatitude is null || state.Appearance.SunLongitude is null)
            {
                // 自动定位不信任持久化坐标；手动地点必须经纬度成对，半套坐标同样不保留。
                state.Appearance.SunLatitude = null;
                state.Appearance.SunLongitude = null;
                if (hadSunCoordinates && !keys.Contains("appearance.sunLatitude")) keys.Add("appearance.sunLatitude");
                if (hadSunCoordinates && !keys.Contains("appearance.sunLongitude")) keys.Add("appearance.sunLongitude");
            }

            state.Appearance.SunUpdatedAt = ReadPlainString(
                appearance, "sunUpdatedAt", 40, state.Appearance.SunUpdatedAt, "appearance.sunUpdatedAt", keys);
            state.Appearance.ReduceMotion = ReadBool(appearance, "reduceMotion", state.Appearance.ReduceMotion, "appearance.reduceMotion", keys);
            state.Appearance.Glow = ReadBool(appearance, "glow", state.Appearance.Glow, "appearance.glow", keys);
            state.Appearance.LyricsSize = ReadEnum(
                appearance, "lyricsSize", AppearanceSettings.LyricsSizes, state.Appearance.LyricsSize, "appearance.lyricsSize", keys);
            state.Appearance.PlayerBarExpanded = ReadBool(
                appearance, "playerBarExpanded", state.Appearance.PlayerBarExpanded, "appearance.playerBarExpanded", keys);
            state.Appearance.MiniSize = ReadEnum(
                appearance, "miniSize", AppearanceSettings.MiniSizes, state.Appearance.MiniSize, "appearance.miniSize", keys);
            state.Appearance.MiniAlwaysOnTop = ReadBool(
                appearance, "miniAlwaysOnTop", state.Appearance.MiniAlwaysOnTop, "appearance.miniAlwaysOnTop", keys);
            state.Appearance.MotionBlur = ReadIntInRange(
                appearance, "motionBlur", 0, 12, state.Appearance.MotionBlur, "appearance.motionBlur", keys);
        }

        if (TryGetObject(document, "playback", out var playback))
        {
            state.Playback.DefaultSource = ReadEnum(
                playback, "defaultSource", PlaybackSettings.Sources, state.Playback.DefaultSource, "playback.defaultSource", keys);
            state.Playback.SearchLimit = ReadAllowedInt(
                playback, "searchLimit", PlaybackSettings.SearchLimits, state.Playback.SearchLimit, "playback.searchLimit", keys);
            state.Playback.Volume = ReadVolume(playback, "volume", state.Playback.Volume, "playback.volume", keys);
            state.Playback.AudioReactive = ReadBool(playback, "audioReactive", state.Playback.AudioReactive, "playback.audioReactive", keys);
            state.Playback.Quality = ReadEnum(
                playback, "quality", DownloadSettings.Qualities, state.Playback.Quality, "playback.quality", keys);
            if (playback.TryGetProperty("eqEnabled", out _))
            {
                state.Playback.EqEnabled = ReadBool(playback, "eqEnabled", state.Playback.EqEnabled, "playback.eqEnabled", keys);
            }

            if (playback.TryGetProperty("eqPreset", out _))
            {
                state.Playback.EqPreset = ReadEnum(
                    playback, "eqPreset", PlaybackSettings.EqPresets, state.Playback.EqPreset, "playback.eqPreset", keys);
            }

            if (playback.TryGetProperty("eqGains", out _))
            {
                state.Playback.EqGains = ReadIntArray(
                    playback, "eqGains", PlaybackSettings.EqBandCount, -12, 12,
                    state.Playback.EqGains, "playback.eqGains", keys);
            }

            state.Playback.FadeEnabled = ReadBool(playback, "fadeEnabled", state.Playback.FadeEnabled, "playback.fadeEnabled", keys);

            // 旧版只有一个 fadeMs：加载旧配置时把它作为淡出/淡入的缺省值，实现平滑迁移。
            var legacyFadeMs = state.Playback.FadeMs;
            var hasLegacyFadeMs = playback.TryGetProperty("fadeMs", out _);
            if (hasLegacyFadeMs)
            {
                legacyFadeMs = ReadIntInRange(playback, "fadeMs", 50, 3000, state.Playback.FadeMs, "playback.fadeMs", keys);
                state.Playback.FadeMs = legacyFadeMs;
            }

            state.Playback.FadeOutMs = playback.TryGetProperty("fadeOutMs", out _)
                ? ReadIntInRange(playback, "fadeOutMs", 100, 3000, state.Playback.FadeOutMs, "playback.fadeOutMs", keys)
                : (hasLegacyFadeMs ? legacyFadeMs : state.Playback.FadeOutMs);
            state.Playback.FadeInMs = playback.TryGetProperty("fadeInMs", out _)
                ? ReadIntInRange(playback, "fadeInMs", 100, 3000, state.Playback.FadeInMs, "playback.fadeInMs", keys)
                : (hasLegacyFadeMs ? legacyFadeMs : state.Playback.FadeInMs);
            state.Playback.FadeCurve = ReadEnum(
                playback, "fadeCurve", PlaybackSettings.FadeCurves, state.Playback.FadeCurve, "playback.fadeCurve", keys);
            state.Playback.FadeVocal = ReadBool(playback, "fadeVocal", state.Playback.FadeVocal, "playback.fadeVocal", keys);
            state.Playback.FadeVocalTailMs = ReadIntInRange(
                playback, "fadeVocalTailMs", 0, 3000, state.Playback.FadeVocalTailMs, "playback.fadeVocalTailMs", keys);
            state.Playback.SleepFadeSeconds = ReadIntInRange(
                playback, "sleepFadeSeconds", 0, 60, state.Playback.SleepFadeSeconds, "playback.sleepFadeSeconds", keys);
            state.Playback.SleepAction = ReadEnum(
                playback, "sleepAction", PlaybackSettings.SleepActions, state.Playback.SleepAction, "playback.sleepAction", keys);
            state.Playback.AppOutputMode = ReadEnum(
                playback, "appOutputMode", PlaybackSettings.AppOutputModes,
                state.Playback.AppOutputMode, "playback.appOutputMode", keys);
            state.Playback.AppOutputDeviceId = ReadDeviceId(
                playback, "appOutputDeviceId", state.Playback.AppOutputDeviceId, "playback.appOutputDeviceId", keys);
            state.Playback.AppOutputNative = ReadBool(
                playback, "appOutputNative", state.Playback.AppOutputNative, "playback.appOutputNative", keys);
        }

        if (TryGetObject(document, "downloads", out var downloads))
        {
            if (downloads.TryGetProperty("directory", out _))
            {
                state.Downloads.Directory = ReadDirectory(
                    downloads, "directory", state.Downloads.Directory, "downloads.directory", keys);
            }

            state.Downloads.Quality = ReadEnum(
                downloads, "quality", DownloadSettings.Qualities, state.Downloads.Quality, "downloads.quality", keys);
            state.Downloads.MaxConcurrent = ReadIntInRange(
                downloads, "maxConcurrent", 1, 4, state.Downloads.MaxConcurrent, "downloads.maxConcurrent", keys);
            state.Downloads.FileNameTemplate = ReadTemplate(
                downloads, "fileNameTemplate", 120, state.Downloads.FileNameTemplate, "downloads.fileNameTemplate", keys);
            state.Downloads.OpenFolderWhenDone = ReadBool(
                downloads, "openFolderWhenDone", state.Downloads.OpenFolderWhenDone, "downloads.openFolderWhenDone", keys);
        }

        if (TryGetObject(document, "updates", out var updates))
        {
            state.Updates.AutoCheck = ReadBool(updates, "autoCheck", state.Updates.AutoCheck, "updates.autoCheck", keys);
            state.Updates.Mode = ReadEnum(
                updates, "mode", UpdateSettings.Modes, state.Updates.Mode, "updates.mode", keys);
            state.Updates.DirectConnection = ReadBool(
                updates, "directConnection", state.Updates.DirectConnection, "updates.directConnection", keys);
            if (updates.TryGetProperty("repo", out _))
            {
                state.Updates.Repo = ReadRepo(updates, "repo", state.Updates.Repo, "updates.repo", keys);
            }
        }

        // 快捷键字符串只做「类型 + 长度」校验后原样保存：语法解析在 MainWindow 注册热键时进行，
        // 非法组合由宿主保留上一次可用注册（见 MainWindow.ApplyShortcutSettings）。
        if (TryGetObject(document, "shortcuts", out var shortcuts))
        {
            state.Shortcuts.Enabled = ReadBool(shortcuts, "enabled", state.Shortcuts.Enabled, "shortcuts.enabled", keys);
            state.Shortcuts.AlwaysHandleMediaKeys = ReadBool(
                shortcuts,
                "alwaysHandleMediaKeys",
                state.Shortcuts.AlwaysHandleMediaKeys,
                "shortcuts.alwaysHandleMediaKeys",
                keys);
            state.Shortcuts.PlayPause = ReadShortcut(shortcuts, "playPause", state.Shortcuts.PlayPause, "shortcuts.playPause", keys);
            state.Shortcuts.Prev = ReadShortcut(shortcuts, "prev", state.Shortcuts.Prev, "shortcuts.prev", keys);
            state.Shortcuts.Next = ReadShortcut(shortcuts, "next", state.Shortcuts.Next, "shortcuts.next", keys);
            state.Shortcuts.ToggleWindow = ReadShortcut(
                shortcuts, "toggleWindow", state.Shortcuts.ToggleWindow, "shortcuts.toggleWindow", keys);
            state.Shortcuts.VolumeUp = ReadShortcut(shortcuts, "volumeUp", state.Shortcuts.VolumeUp, "shortcuts.volumeUp", keys);
            state.Shortcuts.VolumeDown = ReadShortcut(shortcuts, "volumeDown", state.Shortcuts.VolumeDown, "shortcuts.volumeDown", keys);
            state.Shortcuts.Mute = ReadShortcut(shortcuts, "mute", state.Shortcuts.Mute, "shortcuts.mute", keys);
            state.Shortcuts.Like = ReadShortcut(shortcuts, "like", state.Shortcuts.Like, "shortcuts.like", keys);
            state.Shortcuts.Mode = ReadShortcut(shortcuts, "mode", state.Shortcuts.Mode, "shortcuts.mode", keys);
            state.Shortcuts.Mini = ReadShortcut(shortcuts, "mini", state.Shortcuts.Mini, "shortcuts.mini", keys);
            state.Shortcuts.DesktopLyrics = ReadShortcut(
                shortcuts, "desktopLyrics", state.Shortcuts.DesktopLyrics, "shortcuts.desktopLyrics", keys);
            state.Shortcuts.Crossfade = ReadShortcut(shortcuts, "crossfade", state.Shortcuts.Crossfade, "shortcuts.crossfade", keys);
            state.Shortcuts.AppOutput = ReadShortcut(
                shortcuts, "appOutput", state.Shortcuts.AppOutput, "shortcuts.appOutput", keys);
            state.Shortcuts.SystemOutput = ReadShortcut(
                shortcuts, "systemOutput", state.Shortcuts.SystemOutput, "shortcuts.systemOutput", keys);
            state.Shortcuts.WallpaperNext = ReadShortcut(
                shortcuts, "wallpaperNext", state.Shortcuts.WallpaperNext, "shortcuts.wallpaperNext", keys);
            state.Shortcuts.WallpaperPause = ReadShortcut(
                shortcuts, "wallpaperPause", state.Shortcuts.WallpaperPause, "shortcuts.wallpaperPause", keys);
        }

        // 手机遥控（remote）：读取也必须登记一次——只写不读会让「开启」在重启后被静默丢掉。
        if (TryGetObject(document, "remote", out var remote))
        {
            state.Remote.Enabled = ReadBool(remote, "enabled", state.Remote.Enabled, "remote.enabled", keys);
            state.Remote.Port = ReadIntInRange(remote, "port", 0, 65535, state.Remote.Port, "remote.port", keys);
        }

        // 动态壁纸 v2（docs/wallpaper-v2-spec.md §6）：9 组设置。
        if (TryGetObject(document, "wallpaper", out var wallpaper))
        {
            var w = state.Wallpaper;

            w.Enabled = ReadBool(wallpaper, "enabled", w.Enabled, "wallpaper.enabled", keys);
            w.InAppEnabled = ReadBool(wallpaper, "inAppEnabled", w.InAppEnabled, "wallpaper.inAppEnabled", keys);
            w.AudioEnabled = ReadBool(wallpaper, "audioEnabled", w.AudioEnabled, "wallpaper.audioEnabled", keys);
            w.AudioVolume = ReadIntInRange(wallpaper, "audioVolume", 0, 100, w.AudioVolume, "wallpaper.audioVolume", keys);
            w.AudioFollowSystem = ReadBool(
                wallpaper, "audioFollowSystem", w.AudioFollowSystem, "wallpaper.audioFollowSystem", keys);
            w.MusicDuckMs = ReadIntInRange(wallpaper, "musicDuckMs", 0, 2000, w.MusicDuckMs, "wallpaper.musicDuckMs", keys);
            w.MusicRestoreMs = ReadIntInRange(
                wallpaper, "musicRestoreMs", 0, 2000, w.MusicRestoreMs, "wallpaper.musicRestoreMs", keys);
            w.OccludeThreshold = ReadDoubleInRange(
                wallpaper, "occludeThreshold", 0.5, 1.0, w.OccludeThreshold, "wallpaper.occludeThreshold", keys);
            w.CloseToTray = ReadBool(wallpaper, "closeToTray", w.CloseToTray, "wallpaper.closeToTray", keys);
            w.AutoLaunch = ReadEnum(
                wallpaper, "autoLaunch", WallpaperSettings.AutoLaunchModes, w.AutoLaunch, "wallpaper.autoLaunch", keys);
            w.PageNormal = ReadBool(wallpaper, "pageNormal", w.PageNormal, "wallpaper.pageNormal", keys);
            w.PageImmersive = ReadBool(wallpaper, "pageImmersive", w.PageImmersive, "wallpaper.pageImmersive", keys);
            w.PageRoom = ReadBool(wallpaper, "pageRoom", w.PageRoom, "wallpaper.pageRoom", keys);
            w.PageLogin = ReadBool(wallpaper, "pageLogin", w.PageLogin, "wallpaper.pageLogin", keys);

            w.TransitionMode = ReadEnum(
                wallpaper, "transitionMode", WallpaperSettings.TransitionModes, w.TransitionMode, "wallpaper.transitionMode", keys);
            w.TransitionId = ReadIdentifier(
                wallpaper, "transitionId", 64, w.TransitionId, "wallpaper.transitionId", keys);
            w.TransitionMs = ReadIntInRange(
                wallpaper, "transitionMs", 0, 2000, w.TransitionMs, "wallpaper.transitionMs", keys);
            w.TransitionExclude = new List<string>(ReadStringArray(
                wallpaper, "transitionExclude", 32, 64, w.TransitionExclude.ToArray(), "wallpaper.transitionExclude", keys));

            w.RotationEnabled = ReadBool(
                wallpaper, "rotationEnabled", w.RotationEnabled, "wallpaper.rotationEnabled", keys);
            w.RotationMinutes = ReadMinutes(
                wallpaper, "rotationMinutes", w.RotationMinutes, "wallpaper.rotationMinutes", keys);
            w.RotationOrder = ReadEnum(
                wallpaper, "rotationOrder", WallpaperSettings.RotationOrders, w.RotationOrder, "wallpaper.rotationOrder", keys);
            w.RotationFavoriteFirst = ReadBool(
                wallpaper, "rotationFavoriteFirst", w.RotationFavoriteFirst, "wallpaper.rotationFavoriteFirst", keys);
            w.Prewarm = ReadBool(wallpaper, "prewarm", w.Prewarm, "wallpaper.prewarm", keys);

            w.DesktopEnabled = ReadBool(
                wallpaper, "desktopEnabled", w.DesktopEnabled, "wallpaper.desktopEnabled", keys);
            w.DesktopAttached = ReadBool(
                wallpaper, "desktopAttached", w.DesktopAttached, "wallpaper.desktopAttached", keys);
            w.DesktopSound = ReadBool(wallpaper, "desktopSound", w.DesktopSound, "wallpaper.desktopSound", keys);
            w.EdgeBarEnabled = ReadBool(
                wallpaper, "edgeBarEnabled", w.EdgeBarEnabled, "wallpaper.edgeBarEnabled", keys);
            w.EdgeBarDelayMs = ReadIntInRange(
                wallpaper, "edgeBarDelayMs", 100, 1000, w.EdgeBarDelayMs, "wallpaper.edgeBarDelayMs", keys);

            w.FrameRateLimit = ReadIntInRange(
                wallpaper, "frameRateLimit", 0, 240, w.FrameRateLimit, "wallpaper.frameRateLimit", keys);
            w.RenderScale = ReadIntInRange(
                wallpaper, "renderScale", 25, 100, w.RenderScale, "wallpaper.renderScale", keys);
            w.HardwareDecode = ReadBool(
                wallpaper, "hardwareDecode", w.HardwareDecode, "wallpaper.hardwareDecode", keys);
            w.DownsampleAbove = ReadIntInRange(
                wallpaper, "downsampleAbove", 0, 4320, w.DownsampleAbove, "wallpaper.downsampleAbove", keys);
            w.ConcurrentDecode = ReadIntInRange(
                wallpaper, "concurrentDecode", -1, 8, w.ConcurrentDecode, "wallpaper.concurrentDecode", keys);
            w.PauseOnMinimize = ReadBool(
                wallpaper, "pauseOnMinimize", w.PauseOnMinimize, "wallpaper.pauseOnMinimize", keys);
            w.IdleFpsAfterSec = ReadIntInRange(
                wallpaper, "idleFpsAfterSec", 10, 600, w.IdleFpsAfterSec, "wallpaper.idleFpsAfterSec", keys);
            w.IdleFps = ReadIntInRange(wallpaper, "idleFps", 5, 60, w.IdleFps, "wallpaper.idleFps", keys);
            w.PauseOnBattery = ReadBool(
                wallpaper, "pauseOnBattery", w.PauseOnBattery, "wallpaper.pauseOnBattery", keys);
            w.PauseOnFullscreen = ReadBool(
                wallpaper, "pauseOnFullscreen", w.PauseOnFullscreen, "wallpaper.pauseOnFullscreen", keys);
            w.AdaptiveQuality = ReadBool(
                wallpaper, "adaptiveQuality", w.AdaptiveQuality, "wallpaper.adaptiveQuality", keys);
            w.ReduceMotion = ReadEnum(
                wallpaper, "reduceMotion", WallpaperSettings.ReduceMotionModes, w.ReduceMotion, "wallpaper.reduceMotion", keys);

            w.Parallax = ReadDoubleInRange(wallpaper, "parallax", 0, 1, w.Parallax, "wallpaper.parallax", keys);
            w.OverlayEnabled = ReadBool(
                wallpaper, "overlayEnabled", w.OverlayEnabled, "wallpaper.overlayEnabled", keys);
            w.OverlayTemplate = ReadPlainString(
                wallpaper, "overlayTemplate", 128, w.OverlayTemplate, "wallpaper.overlayTemplate", keys);
            w.DimMode = ReadEnum(wallpaper, "dimMode", WallpaperSettings.DimModes, w.DimMode, "wallpaper.dimMode", keys);
            w.DimBase = ReadDoubleInRange(wallpaper, "dimBase", 0, 1, w.DimBase, "wallpaper.dimBase", keys);
            w.DimMax = ReadDoubleInRange(wallpaper, "dimMax", 0, 1, w.DimMax, "wallpaper.dimMax", keys);
            w.DimEmaMs = ReadIntInRange(wallpaper, "dimEmaMs", 200, 2000, w.DimEmaMs, "wallpaper.dimEmaMs", keys);
            w.Brightness = ReadIntInRange(wallpaper, "brightness", -100, 100, w.Brightness, "wallpaper.brightness", keys);
            w.Contrast = ReadIntInRange(wallpaper, "contrast", -100, 100, w.Contrast, "wallpaper.contrast", keys);
            w.Saturation = ReadIntInRange(wallpaper, "saturation", -100, 100, w.Saturation, "wallpaper.saturation", keys);
            w.Blur = ReadIntInRange(wallpaper, "blur", 0, 50, w.Blur, "wallpaper.blur", keys);
            w.AccentFromFrame = ReadBool(
                wallpaper, "accentFromFrame", w.AccentFromFrame, "wallpaper.accentFromFrame", keys);
            w.FitMode = ReadEnum(wallpaper, "fitMode", WallpaperSettings.FitModes, w.FitMode, "wallpaper.fitMode", keys);

            w.VisualizerEnabled = ReadBool(
                wallpaper, "visualizerEnabled", w.VisualizerEnabled, "wallpaper.visualizerEnabled", keys);
            w.VisualizerStyle = ReadEnum(
                wallpaper, "visualizerStyle",
                WallpaperSettings.VisualizerStyles, w.VisualizerStyle, "wallpaper.visualizerStyle", keys);
            w.BeatStrength = ReadIntInRange(
                wallpaper, "beatStrength", 0, 100, w.BeatStrength, "wallpaper.beatStrength", keys);

            w.GridDensity = ReadEnum(
                wallpaper, "gridDensity", WallpaperSettings.GridDensities, w.GridDensity, "wallpaper.gridDensity", keys);
            w.ThumbConcurrency = ReadIntInRange(
                wallpaper, "thumbConcurrency", 1, 4, w.ThumbConcurrency, "wallpaper.thumbConcurrency", keys);
            w.WatchFolders = new List<string>(ReadStringArray(
                wallpaper, "watchFolders", 16, 512, w.WatchFolders.ToArray(), "wallpaper.watchFolders", keys));

            w.CacheKeepDays = ReadIntInRange(
                wallpaper, "cacheKeepDays", 0, 365, w.CacheKeepDays, "wallpaper.cacheKeepDays", keys);
            w.DiagnosticsOpen = ReadBool(
                wallpaper, "diagnosticsOpen", w.DiagnosticsOpen, "wallpaper.diagnosticsOpen", keys);
        }

        if (TryGetObject(document, "osd", out var osd))
        {
            var o = state.Osd;
            o.Enabled = ReadBool(osd, "enabled", o.Enabled, "osd.enabled", keys);
            o.HoverControls = ReadBool(osd, "hoverControls", o.HoverControls, "osd.hoverControls", keys);
            o.ShowLyrics = ReadBool(osd, "showLyrics", o.ShowLyrics, "osd.showLyrics", keys);
            o.ShowSpectrum = ReadBool(osd, "showSpectrum", o.ShowSpectrum, "osd.showSpectrum", keys);
            o.SystemVolumeKeys = ReadBool(osd, "systemVolumeKeys", o.SystemVolumeKeys, "osd.systemVolumeKeys", keys);
            o.AvoidFullscreen = ReadBool(osd, "avoidFullscreen", o.AvoidFullscreen, "osd.avoidFullscreen", keys);
            o.ShowInScreenshots = ReadBool(osd, "showInScreenshots", o.ShowInScreenshots, "osd.showInScreenshots", keys);
            o.HoldMs = ReadIntInRange(osd, "holdMs", 1500, 6000, o.HoldMs, "osd.holdMs", keys);
        }

        if (TryGetObject(document, "liveLyrics", out var liveLyrics))
        {
            var l = state.LiveLyrics;
            l.Enabled = ReadBool(liveLyrics, "enabled", l.Enabled, "liveLyrics.enabled", keys);
            // 旧版的 mode（window/browser）已退役：保留未知键原样写回，避免覆盖用户旧配置；
            // 运行时不再读取它，直播歌词只有浏览器源一种输出方式。
            l.Width = ReadIntInRange(liveLyrics, "width", 480, 3840, l.Width, "liveLyrics.width", keys);
            l.Height = ReadIntInRange(liveLyrics, "height", 160, 2160, l.Height, "liveLyrics.height", keys);
            l.Background = ReadEnum(liveLyrics, "background", LiveLyricsSettings.Backgrounds,
                l.Background, "liveLyrics.background", keys);
            var color = ReadPlainString(liveLyrics, "solidColor", 7, l.SolidColor, "liveLyrics.solidColor", keys);
            if (System.Text.RegularExpressions.Regex.IsMatch(color, "^#[0-9a-fA-F]{6}$")) l.SolidColor = color.ToLowerInvariant();
        }

        return keys;
    }

    private static bool TryGetObject(JsonElement parent, string name, out JsonElement value)
    {
        if (parent.TryGetProperty(name, out value) && value.ValueKind == JsonValueKind.Object)
        {
            return true;
        }

        value = default;
        return false;
    }

    private static bool ReadBool(JsonElement parent, string name, bool fallback, string key, List<string> keys)
    {
        if (!parent.TryGetProperty(name, out var value))
        {
            return fallback;
        }

        keys.Add(key);
        if (value.ValueKind == JsonValueKind.True)
        {
            return true;
        }

        if (value.ValueKind == JsonValueKind.False)
        {
            return false;
        }

        HostLog.Warn($"[settings] invalid key={key} expected=bool fallback={fallback.ToString().ToLowerInvariant()}");
        return fallback;
    }

    /// <summary>
    /// 快捷键字符串：非字符串/超长按非法值回落当前值（保留上一次注册），空字符串是合法值
    /// （表示关闭该条热键，见 docs/zilux2-settings-contract.md §2）。
    /// </summary>
    private static string ReadShortcut(JsonElement parent, string name, string fallback, string key, List<string> keys)
    {
        if (!parent.TryGetProperty(name, out var value))
        {
            return fallback;
        }

        keys.Add(key);
        if (value.ValueKind == JsonValueKind.String)
        {
            var text = (value.GetString() ?? string.Empty).Trim();
            if (text.Length <= MaxShortcutChars)
            {
                return text;
            }
        }

        HostLog.Warn($"[settings] invalid key={key} expected=shortcut fallback={fallback}");
        return fallback;
    }

    /// <summary>启动画面文案：允许空串（隐藏该行），最长 48 字符，避免把启动画面撑破。</summary>
    private static string ReadSplashText(
        JsonElement parent,
        string name,
        string fallback,
        string key,
        List<string> keys)
    {
        if (!parent.TryGetProperty(name, out var value))
        {
            return fallback;
        }

        keys.Add(key);
        if (value.ValueKind == JsonValueKind.String)
        {
            var text = (value.GetString() ?? string.Empty).Trim();
            if (text.Length <= 48)
            {
                return text;
            }
        }

        HostLog.Warn($"[settings] invalid key={key} expected=splash-text fallback={fallback}");
        return fallback;
    }

    /// <summary>音频设备 ID（浏览器 deviceId / WASAPI 端点 ID）：允许空串，只做长度校验。</summary>
    private static string ReadDeviceId(JsonElement parent, string name, string fallback, string key, List<string> keys)
    {
        if (!parent.TryGetProperty(name, out var value))
        {
            return fallback;
        }

        keys.Add(key);
        if (value.ValueKind == JsonValueKind.String)
        {
            var text = (value.GetString() ?? string.Empty).Trim();
            if (text.Length <= MaxDeviceIdChars)
            {
                return text;
            }
        }

        HostLog.Warn($"[settings] invalid key={key} expected=deviceId fallback=<current>");
        return fallback;
    }

    /// <summary>字符串数组（最多 32 项、单项 256 字符，去重）；结构不合法时保留当前值。</summary>
    private static string[] ReadStringArray(
        JsonElement parent,
        string name,
        int maxItems,
        int maxChars,
        string[] current,
        string key,
        List<string> keys)
    {
        var result = (string[])current.Clone();
        if (!parent.TryGetProperty(name, out var value))
        {
            return result;
        }

        keys.Add(key);
        if (value.ValueKind != JsonValueKind.Array)
        {
            HostLog.Warn($"[settings] invalid key={key} expected=string[] fallback=<current>");
            return result;
        }

        var list = new List<string>();
        foreach (var item in value.EnumerateArray())
        {
            if (list.Count >= maxItems)
            {
                break;
            }

            if (item.ValueKind != JsonValueKind.String)
            {
                continue;
            }

            var text = (item.GetString() ?? string.Empty).Trim();
            if (text.Length is > 0 && text.Length <= maxChars && !list.Contains(text, StringComparer.Ordinal))
            {
                list.Add(text);
            }
        }

        return list.ToArray();
    }

    private static string ReadEnum(
        JsonElement parent,
        string name,
        string[] allowed,
        string fallback,
        string key,
        List<string> keys)
    {
        if (!parent.TryGetProperty(name, out var value))
        {
            return fallback;
        }

        keys.Add(key);
        if (value.ValueKind == JsonValueKind.String)
        {
            var text = value.GetString();
            if (text is not null && Array.IndexOf(allowed, text) >= 0)
            {
                return text;
            }
        }

        HostLog.Warn($"[settings] invalid key={key} expected={string.Join("|", allowed)} fallback={fallback}");
        return fallback;
    }

    private static int ReadAllowedInt(
        JsonElement parent,
        string name,
        int[] allowed,
        int fallback,
        string key,
        List<string> keys)
    {
        if (!parent.TryGetProperty(name, out var value))
        {
            return fallback;
        }

        keys.Add(key);
        if (value.ValueKind == JsonValueKind.Number &&
            value.TryGetInt32(out var number) &&
            Array.IndexOf(allowed, number) >= 0)
        {
            return number;
        }

        HostLog.Warn($"[settings] invalid key={key} expected={string.Join("|", allowed)} fallback={fallback}");
        return fallback;
    }

    private static int ReadIntInRange(
        JsonElement parent,
        string name,
        int min,
        int max,
        int fallback,
        string key,
        List<string> keys)
    {        if (!parent.TryGetProperty(name, out var value))
        {
            return fallback;
        }

        keys.Add(key);
        if (value.ValueKind == JsonValueKind.Number && value.TryGetInt32(out var number) && number >= min && number <= max)
        {
            return number;
        }

        HostLog.Warn($"[settings] invalid key={key} expected=int {min}..{max} fallback={fallback}");
        return fallback;
    }

    private static int[] ReadIntArray(
        JsonElement parent,
        string name,
        int length,
        int min,
        int max,
        int[] current,
        string key,
        List<string> keys)
    {
        // 缺省或整体结构不合法时保留当前值；单个元素非法时只回退该元素，
        // 不把用户已经调好的其余频段一起清零（P3-04）。
        var result = (int[])current.Clone();
        if (!parent.TryGetProperty(name, out var value))
        {
            return result;
        }

        keys.Add(key);
        if (value.ValueKind != JsonValueKind.Array || value.GetArrayLength() != length)
        {
            HostLog.Warn($"[settings] invalid key={key} expected=int[{length}] fallback=<current>");
            return result;
        }

        var index = 0;
        foreach (var item in value.EnumerateArray())
        {
            if (item.ValueKind == JsonValueKind.Number &&
                item.TryGetInt32(out var number) &&
                number >= min &&
                number <= max)
            {
                result[index] = number;
            }
            else
            {
                HostLog.Warn($"[settings] invalid key={key} index={index} expected=int {min}..{max} fallback={result[index]}");
            }

            index++;
        }

        return result;
    }

    private static string ReadDirectory(
        JsonElement parent,
        string name,
        string fallback,
        string key,
        List<string> keys)
    {
        if (!parent.TryGetProperty(name, out var value))
        {
            return fallback;
        }

        keys.Add(key);
        if (value.ValueKind != JsonValueKind.String)
        {
            HostLog.Warn($"[settings] invalid key={key} expected=absolute-path fallback={fallback}");
            return fallback;
        }

        var text = (value.GetString() ?? string.Empty).Trim();
        if (text.Length == 0)
        {
            return string.Empty;
        }

        // 下载目录必须是绝对路径：相对路径会随进程 CWD 漂移，导致同一设置在调试版/正式版指向不同目录。
        if (!Path.IsPathFullyQualified(text))
        {
            HostLog.Warn($"[settings] invalid key={key} expected=absolute-path fallback={fallback} value={text}");
            return fallback;
        }

        try
        {
            var full = Path.GetFullPath(text);

            // 只判「是不是绝对路径」不够：填 `Z:\Music`（没有 Z: 盘）也能存进设置，
            // 直到真去下载才抛英文 IOException（目录不存在）。这里顺手确认根存在。
            var root = Path.GetPathRoot(full);
            if (string.IsNullOrEmpty(root) || !Directory.Exists(root))
            {
                HostLog.Warn($"[settings] invalid key={key} reason=root-missing fallback={fallback} value={text}");
                return fallback;
            }

            return full;
        }
        catch (Exception)
        {
            HostLog.Warn($"[settings] invalid key={key} fallback={fallback} value={text}");
            return fallback;
        }
    }

    private static string ReadRepo(
        JsonElement parent,
        string name,
        string fallback,
        string key,
        List<string> keys)
    {
        if (!parent.TryGetProperty(name, out var value))
        {
            return fallback;
        }

        keys.Add(key);
        if (value.ValueKind != JsonValueKind.String)
        {
            HostLog.Warn($"[settings] invalid key={key} expected=\"owner/repo\" fallback={fallback}");
            return fallback;
        }

        var text = (value.GetString() ?? string.Empty).Trim();
        if (text.Length == 0)
        {
            return string.Empty;
        }

        if (IsRepoSlug(text))
        {
            return text;
        }

        HostLog.Warn($"[settings] invalid key={key} expected=\"owner/repo\" fallback={fallback} value={text}");
        return fallback;
    }

    /// <summary>
    /// 下载文件名模板：非空字符串、≤maxLength、至少含一个 {artist}/{title}/{id}/{quality} 占位符，
    /// 否则回退默认模板（避免用户只写死一个名字导致所有下载互相覆盖）。
    /// </summary>
    private static string ReadTemplate(
        JsonElement parent,
        string name,
        int maxLength,
        string fallback,
        string key,
        List<string> keys)
    {
        if (!parent.TryGetProperty(name, out var value))
        {
            return fallback;
        }

        keys.Add(key);
        if (value.ValueKind != JsonValueKind.String)
        {
            HostLog.Warn($"[settings] invalid key={key} expected=string fallback={fallback}");
            return fallback;
        }

        var text = (value.GetString() ?? string.Empty).Trim();
        var hasToken = text.Contains("{artist}", StringComparison.Ordinal)
            || text.Contains("{title}", StringComparison.Ordinal)
            || text.Contains("{id}", StringComparison.Ordinal)
            || text.Contains("{quality}", StringComparison.Ordinal);
        if (text.Length == 0 || text.Length > maxLength || !hasToken)
        {
            HostLog.Warn($"[settings] invalid key={key} expected=template-with-token fallback={fallback} value={text}");
            return fallback;
        }

        return text;
    }

    // GitHub owner/repo: exactly one slash, each side non-empty and made of safe slug characters.
    private static bool IsRepoSlug(string text)
    {
        // GitHub 限制：owner ≤39、repo ≤100；这里用 140 覆盖 "owner/repo" 的总长度。
        if (text.Length < 3 || text.Length > 140)
        {
            return false;
        }

        var slash = text.IndexOf('/');
        if (slash <= 0 || slash == text.Length - 1 || text.IndexOf('/', slash + 1) >= 0)
        {
            return false;
        }

        var owner = text[..slash];
        var repo = text[(slash + 1)..];
        if (owner is "." or ".." || repo is "." or "..")
        {
            return false;
        }

        for (var index = 0; index < text.Length; index++)
        {
            if (index == slash)
            {
                continue;
            }

            var ch = text[index];
            if (!char.IsLetterOrDigit(ch) && ch != '-' && ch != '_' && ch != '.')
            {
                return false;
            }
        }

        return true;
    }

    // 桌面歌词位置：屏幕坐标可为负（多显示器），拒绝 NaN/Infinity 和明显越界的值。
    private static double? ReadCoordinate(
        JsonElement parent,
        string name,
        double? fallback,
        string key,
        List<string> keys)
    {
        if (!parent.TryGetProperty(name, out var value))
        {
            return fallback;
        }

        keys.Add(key);
        if (value.ValueKind == JsonValueKind.Number &&
            value.TryGetDouble(out var number) &&
            double.IsFinite(number) &&
            number is >= -200000 and <= 200000)
        {
            return number;
        }

        HostLog.Warn($"[settings] invalid key={key} expected=coordinate fallback={fallback?.ToString(CultureInfo.InvariantCulture) ?? "<null>"}");
        return fallback;
    }

    private static double ReadVolume(JsonElement parent, string name, double fallback, string key, List<string> keys)
    {
        if (!parent.TryGetProperty(name, out var value))
        {
            return fallback;
        }

        keys.Add(key);
        if (value.ValueKind == JsonValueKind.Number && value.TryGetDouble(out var number) && number is >= 0.0 and <= 1.0)
        {
            // Contract section 2: volume keeps two decimals.
            return Math.Round(number, 2, MidpointRounding.AwayFromZero);
        }

        HostLog.Warn($"[settings] invalid key={key} expected=number 0.0..1.0 fallback={fallback.ToString(CultureInfo.InvariantCulture)}");
        return fallback;
    }

    /// <summary>double 区间读取（壁纸的暗化/视差/遮挡阈值用），保留两位小数。</summary>
    private static double ReadDoubleInRange(
        JsonElement parent,
        string name,
        double min,
        double max,
        double fallback,
        string key,
        List<string> keys)
    {
        if (!parent.TryGetProperty(name, out var value))
        {
            return fallback;
        }

        keys.Add(key);
        if (value.ValueKind == JsonValueKind.Number &&
            value.TryGetDouble(out var number) &&
            number >= min &&
            number <= max)
        {
            return Math.Round(number, 2, MidpointRounding.AwayFromZero);
        }

        HostLog.Warn($"[settings] invalid key={key} expected=number range fallback={fallback.ToString(CultureInfo.InvariantCulture)}");
        return fallback;
    }

    /// <summary>可空 double 区间读取（主窗口尺寸等首次启动前没有值）。</summary>
    private static double? ReadOptionalDoubleInRange(
        JsonElement parent,
        string name,
        double min,
        double max,
        double? fallback,
        string key,
        List<string> keys)
    {
        if (!parent.TryGetProperty(name, out var value))
        {
            return fallback;
        }

        keys.Add(key);
        if (value.ValueKind == JsonValueKind.Number &&
            value.TryGetDouble(out var number) &&
            number >= min &&
            number <= max)
        {
            return Math.Round(number, 2, MidpointRounding.AwayFromZero);
        }

        HostLog.Warn($"[settings] invalid key={key} expected=number range fallback={fallback?.ToString(CultureInfo.InvariantCulture) ?? "<null>"}");
        return fallback;
    }

    /// <summary>可清空的可空 double 区间读取（日出日落地点经纬度）。显式 null 表示清空，越界/类型错误保留当前值。</summary>
    private static double? ReadOptionalNullableDoubleInRange(
        JsonElement parent,
        string name,
        double min,
        double max,
        double? fallback,
        string key,
        List<string> keys)
    {
        if (!parent.TryGetProperty(name, out var value))
        {
            return fallback;
        }

        keys.Add(key);
        if (value.ValueKind == JsonValueKind.Null)
        {
            return null;
        }

        if (value.ValueKind == JsonValueKind.Number &&
            value.TryGetDouble(out var number) &&
            double.IsFinite(number) &&
            number >= min &&
            number <= max)
        {
            return Math.Round(number, 4, MidpointRounding.AwayFromZero);
        }

        HostLog.Warn($"[settings] invalid key={key} expected=nullable number range fallback={fallback?.ToString(CultureInfo.InvariantCulture) ?? "<null>"}");
        return fallback;
    }

    /// <summary>轮换间隔：只认 15/30/60/120，其余保留当前值。</summary>
    private static int ReadMinutes(JsonElement parent, string name, int fallback, string key, List<string> keys)
    {
        if (!parent.TryGetProperty(name, out var value))
        {
            return fallback;
        }

        keys.Add(key);
        if (value.ValueKind == JsonValueKind.Number &&
            value.TryGetInt32(out var minutes) &&
            WallpaperSettings.RotationMinutesOptions.Contains(minutes))
        {
            return minutes;
        }

        HostLog.Warn($"[settings] invalid key={key} expected=15|30|60|120 fallback={fallback.ToString(CultureInfo.InvariantCulture)}");
        return fallback;
    }

    /// <summary>短标识（转场 id 之类）：只允许字母数字与 -_，超长或非法字符保留当前值。</summary>
    private static string ReadIdentifier(
        JsonElement parent,
        string name,
        int maxChars,
        string fallback,
        string key,
        List<string> keys)
    {
        if (!parent.TryGetProperty(name, out var value))
        {
            return fallback;
        }

        keys.Add(key);
        if (value.ValueKind != JsonValueKind.String)
        {
            HostLog.Warn($"[settings] invalid key={key} expected=identifier fallback={fallback}");
            return fallback;
        }

        var text = (value.GetString() ?? string.Empty).Trim();
        if (text.Length == 0 || text.Length > maxChars)
        {
            HostLog.Warn($"[settings] invalid key={key} expected=identifier fallback={fallback}");
            return fallback;
        }

        foreach (var ch in text)
        {
            if (!char.IsLetterOrDigit(ch) && ch is not ('-' or '_'))
            {
                HostLog.Warn($"[settings] invalid key={key} expected=identifier fallback={fallback}");
                return fallback;
            }
        }

        return text;
    }

    /// <summary>普通文本：去首尾空白，超长或非字符串保留当前值。</summary>
    private static string ReadPlainString(
        JsonElement parent,
        string name,
        int maxChars,
        string fallback,
        string key,
        List<string> keys)
    {
        if (!parent.TryGetProperty(name, out var value))
        {
            return fallback;
        }

        keys.Add(key);
        if (value.ValueKind != JsonValueKind.String)
        {
            HostLog.Warn($"[settings] invalid key={key} expected=string fallback={fallback}");
            return fallback;
        }

        var text = (value.GetString() ?? string.Empty).Trim();
        if (text.Length > maxChars)
        {
            HostLog.Warn($"[settings] invalid key={key} expected=string<={maxChars.ToString(CultureInfo.InvariantCulture)} fallback={fallback}");
            return fallback;
        }

        return text;
    }

    /// <summary>读取原文件失败时尽量复制一份 .unreadable-*；返回 false 表示无法保护原文件。</summary>
    private bool TryPreserveUnreadableSettings()
    {
        try
        {
            var stamp = DateTime.Now.ToString("yyyyMMdd-HHmmss", CultureInfo.InvariantCulture);
            var backupPath = $"{_path}.unreadable-{stamp}";
            var index = 1;
            while (File.Exists(backupPath))
            {
                backupPath = $"{_path}.unreadable-{stamp}-{index.ToString(CultureInfo.InvariantCulture)}";
                index++;
            }

            File.Copy(_path, backupPath);
            HostLog.Warn($"[settings] unreadable backup path={backupPath}");
            return true;
        }
        catch (Exception exception)
        {
            HostLog.Error("[settings] unreadable backup failed", exception);
            return false;
        }
    }

    private void TryDeleteTempFile()
    {
        try
        {
            // 只清理旧版本留下的固定名临时文件（AtomicFile 自己的 GUID 临时文件失败时会自清）。
            var tempPath = _path + ".tmp";
            if (File.Exists(tempPath))
            {
                File.Delete(tempPath);
            }
        }
        catch (Exception exception)
        {
            HostLog.Warn($"[settings] temp cleanup failed: {exception.Message}");
        }
    }

    /// <summary>加载时两套桌面歌词同时为 true（手改文件/旧版本遗留）：背景歌词优先，避免同时开两个窗。</summary>
    private static void EnforceLyricsExclusivity(SettingsModel state)
    {
        if (!state.General.BackgroundLyrics || !state.General.DesktopLyrics)
        {
            return;
        }

        state.General.DesktopLyrics = false;
        HostLog.Warn("[settings] load: desktopLyrics disabled because backgroundLyrics was enabled");
    }

    private void BackupCorruptFile(string reason)
    {
        try
        {
            var stamp = DateTime.Now.ToString("yyyyMMdd-HHmmss", CultureInfo.InvariantCulture);
            var backupPath = $"{_path}.corrupt-{stamp}";
            var index = 1;
            while (File.Exists(backupPath))
            {
                backupPath = $"{_path}.corrupt-{stamp}-{index.ToString(CultureInfo.InvariantCulture)}";
                index++;
            }

            File.Move(_path, backupPath);
            HostLog.Warn($"[settings] corrupt backup path={backupPath} reason={reason}");
        }
        catch (Exception exception)
        {
            HostLog.Error("[settings] corrupt backup failed", exception);
        }
    }
}
