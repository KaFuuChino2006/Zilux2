using System.Windows;
using System.Windows.Threading;
using Zilux2.AirPlay;
using Zilux2.AirPlay.Audio;
using Zilux2.AirPlay.Discovery;
using Zilux2.Audio;
using Zilux2.DevTest.AirPlay;
using Zilux2.Interop;
using Zilux2.Local;
using Zilux2.Media;
using Zilux2.Online;
using Zilux2.Online.Account;
using Zilux2.Online.Soda;
using Zilux2.Settings;
using Zilux2.Tray;

namespace Zilux2;

public partial class App : Application
{
    internal static OnlineMusicService? Online { get; private set; }

    internal static SettingsService? Settings { get; private set; }

    internal static AudioFeatureService? Audio { get; private set; }

    internal static MediaSessionService? Media { get; private set; }

    internal static AirPlayService? AirPlay { get; private set; }

    /// <summary>后台常驻的托盘图标；窗口关闭后进程仍活着就靠它找回窗口/退出。</summary>
    internal static TrayIconService? Tray { get; private set; }

    private static int _shutdownWatchdogArmed;
    private static int _shutdownFinished;

    // 单实例：第二个进程只负责把已有窗口带到前台，然后立即退出，避免同时出现多个窗口 /
    // 多个托盘图标 / 多套全局热键互相抢占。
    private const string SingleInstanceMutexName = @"Local\Zilux2.SingleInstance";
    private const string ActivateSignalName = @"Local\Zilux2.Activate";
    private static string InstanceScope => string.IsNullOrWhiteSpace(Environment.GetEnvironmentVariable("ZILUX2_INSTANCE_ID"))
        ? ""
        : "." + Environment.GetEnvironmentVariable("ZILUX2_INSTANCE_ID")!.Trim();
    private Mutex? _singleInstanceMutex;
    private EventWaitHandle? _activateSignal;
    private Thread? _activateWatcher;

    // UI 线程的 Dispatcher：等待线程只能通过它回主线程，直接摸 Window / Application.MainWindow
    // 会触发「另一个线程拥有该对象」的跨线程异常。
    private Dispatcher? _uiDispatcher;

    protected override void OnStartup(StartupEventArgs e)
    {
        base.OnStartup(e);
        HostLog.Info($"host.start version={HostInfo.Version} pid={Environment.ProcessId} exe={Environment.ProcessPath ?? "<unknown>"}");
        // 转码缓存只是本次会话的临时派生文件，启动时清掉上次残留，避免 C 盘越积越多。
        TranscodeCache.ClearAll("startup");
        InstallCrashGuards();

        // tools/lyric-align 的离线自检：C# 特征/重采样黄金值 + 对齐器合成用例，无窗口、无 WebView2。
        if (Zilux2.Lyrics.LyricAlignSelfCheck.IsRequested)
        {
            var lyricAlignExitCode = Zilux2.Lyrics.LyricAlignSelfCheck.Run();
            Environment.ExitCode = lyricAlignExitCode == 0 ? 0 : 1;
            HostLog.Shutdown();
            Shutdown(Environment.ExitCode);
            return;
        }

        // tools/account-selftest.ps1 executes the deterministic login checks inside this process:
        // no window, no WebView2, no upstream calls, so it also runs on CI without a display.
        if (AccountSelfCheck.IsRequested)
        {
            var failures = AccountSelfCheck.Run();
            Environment.ExitCode = failures == 0 ? 0 : 1;
            HostLog.Shutdown();
            Shutdown(Environment.ExitCode);
            return;
        }

        // tools/airplay-selftest.ps1 (and CI) exercises the RAOP stack against the in-process
        // mock receiver: no Apple hardware, no window, deterministic exit code.
        if (AirPlayLoopbackTest.IsRequested)
        {
            var airPlayExitCode = AirPlayLoopbackTest.Run();
            Environment.ExitCode = airPlayExitCode;
            HostLog.Shutdown();
            Shutdown(airPlayExitCode);
            return;
        }

        // tools/soda-probe.ps1 用它在真机上验证汽水音乐在线链路：签名侧车 → 搜索 → 歌词 →
        // 解码播放地址 → CDN Range。同样无窗口、无 WebView2，且能绕开单实例互斥体。
        if (SodaProbe.IsRequested)
        {
            var sodaExitCode = SodaProbe.Run();
            Environment.ExitCode = sodaExitCode == 0 ? 0 : 1;
            HostLog.Shutdown();
            Shutdown(Environment.ExitCode);
            return;
        }

        // 单实例保护放在 self-test 分支之后：tools/account-selftest.ps1 / airplay-selftest.ps1
        // 需要在应用已经运行时也能跑（它们是无窗口的确定性测试进程）。
        if (!TryBecomePrimaryInstance())
        {
            Shutdown(0);
            return;
        }

        // 多显示器调度：主屏全屏游戏会按进程抢占 GPU 队列，副屏窗口先被饿死。
        // 把本进程树（含稍后创建的 WebView2 GPU/renderer 子进程）抬到 ABOVE_NORMAL、
        // 关掉 EcoQoS，并开 1ms 定时器精度；细节见 Interop/ProcessScheduling.cs。
        ProcessScheduling.Apply("startup");
        Stems.StemGpuRuntime.InstallResolver();

        // docs/zilux2-settings-contract.md §5: settings exist before WebView2 and a broken file
        // only costs persistence, never the window.
        Settings = CreateSettingsService();

        // general.autoLaunch is applied once at startup (idempotent: it compares the current
        // registry value first) and re-applied on every general-section patch/reset below.
        if (Settings is not null)
        {
            AutoLaunchService.Apply(Settings.AutoLaunch, Settings.AutoStartHidden);
            Settings.GeneralChanged += OnGeneralSettingsChanged;
        }

        var plan = WebContentPlan.Resolve(out var failure);
        if (plan is null)
        {
            HostLog.Error($"host.start without content: {failure}");
            MessageBox.Show(
                "Zilux2 找不到可加载的前端产物，已停止启动。\n\n" + failure +
                "\n\n请先构建前端（在 web 目录执行 pnpm build），或用环境变量 ZILUX2_WEB_DIR 指定包含 index.html 的目录。",
                "Zilux2 · 缺少前端产物",
                MessageBoxButton.OK,
                MessageBoxImage.Error);
            // The WPF-generated Main ignores Application.ExitCode, so set the process exit
            // code explicitly: scripts and the self-test rely on a non-zero code here.
            Environment.ExitCode = 2;
            Shutdown(2);
            return;
        }

        // 第 68–69 轮：--wallpaper-host 是轻量自启，只跑壁纸 + 托盘，不加载音乐/音频/AirPlay。
        var wallpaperOnly = Array.Exists(
            e.Args,
            static arg => string.Equals(arg, "--wallpaper-host", StringComparison.OrdinalIgnoreCase));
        if (wallpaperOnly)
        {
            HostLog.Info("[startup] wallpaper-host mode: skipping music/audio/airplay");
        }
        else
        {
            // docs/zilux2-online-music.md §6: the loopback service comes up with the host. A failure
            // here only removes online sources from the page; it must never block the window.
            Online = new OnlineMusicService();
            // 下载目录跟随设置（空字符串 = Windows 音乐目录），宿主的下载服务按需解析。
            Online!.DownloadDirectoryProvider = () => Settings?.DownloadDirectory ?? string.Empty;
            // 下载音质同样跟随设置（standard/high/lossless），下载服务按平台能力自动降级。
            Online.DownloadQualityProvider = () => Settings?.DownloadQuality ?? Zilux2.Settings.DownloadSettings.QualityHigh;
            Online.DownloadConcurrencyProvider = () => Settings?.DownloadMaxConcurrent ?? 2;
            Online.DownloadTemplateProvider = () => Settings?.DownloadFileNameTemplate ?? "{artist} - {title}";
            Online.DownloadOpenFolderProvider = () => Settings?.DownloadOpenFolderWhenDone ?? false;
            Zilux2.Online.Mvmp3Cache.DirectoryProvider = () =>
            {
                var configured = Settings?.DownloadDirectory;
                return string.IsNullOrWhiteSpace(configured)
                    ? Environment.GetFolderPath(Environment.SpecialFolder.MyMusic)
                    : configured;
            };
            Zilux2.Online.Mvmp3Cache.MigrateLegacy();
            Online.Start();
        }

        // Audio features are visualizer input: capture must never block the window either, so a
        // missing device only logs and the service retries in the background.
        if (!wallpaperOnly)
        {
            Audio = CreateAudioService();
            Audio?.Start();
        }

        // SMTC is window scoped, so the service only exists from here; it stays disabled until the
        // page sends the first media state (contract §11).
        Media = wallpaperOnly ? null : CreateMediaService();

        // AirPlay is opt-in from the page: discovery and streams only start after an explicit
        // scan/connect message, and any failure here only removes the feature (contract §12).
        AirPlay = wallpaperOnly ? null : CreateAirPlayService();

        var window = new MainWindow(plan, Settings, Audio, Media, AirPlay);
        MainWindow = window;
        ApplySavedWindowBounds(window, Settings);
        // 下载完成后让本地曲库立刻能看见：宿主把它当成一次本地文件新增处理。
        if (Online is not null)
        {
            Online.FileDownloaded = path => window.NotifyDownloadedFile(path);
        }
        // 开机自启动时 Run 项会带 --hidden：照常 Show（让 Loaded/WebView2 初始化、恢复上次播放），
        // 但先透明且不占任务栏，随后立刻收进托盘，避免启动时窗口闪一下。
        var startHidden = Array.Exists(
            e.Args,
            static arg => string.Equals(arg, "--hidden", StringComparison.OrdinalIgnoreCase));

        // 启动时窗口先显示纯色遮罩（MainWindow.StartupVeil），WebView2 首帧就绪后再淡出遮罩。
        // 不再把整个窗口设为 Opacity=0，否则用户会先看到桌面/黑屏再等页面加载。
        if (startHidden)
        {
            window.ShowInTaskbar = false;
        }

        // B19：--hidden 只决定“是否显示”，不改变 startMaximized 的语义。WindowState 必须在
        // Show 之前设置：否则首帧先按还原态创建布局/WebView2，随后再最大化会在隐藏启动时
        // 触发一次尺寸跳变。放在 Show 前，窗口第一次参与布局就是最大化边界；--hidden 仍会
        // 在 Show 后立刻 HideToTray，用户看不到任何中间态。
        if (Settings?.StartMaximized == true)
        {
            window.WindowState = WindowState.Maximized;
            HostLog.Info("[settings] startMaximized applied");
        }

        window.Show();

        // 托盘图标：失败只失去托盘入口（窗口仍在，但关闭会被隐藏到托盘后找不回来，所以
        // TrayIconService 构造失败时它自己会记日志并退出；这里只兜底不抛到启动流程）。
        TryCreateTray(window);

        // 手机局域网遥控：默认关闭，只有设置里打开后才会监听端口（见 Remote/RemoteService.cs）。
        // 开关的另一道门是功能插件（feature.remote）：插件没装或停用时服务不监听。
        Zilux2.Remote.RemoteService.Start(Settings, plan.FolderPath, () => window.LyricEffectPluginsSnapshotJson());
        Zilux2.Remote.RemoteService.Instance?.SetFeatureAvailable(window.IsFeaturePluginAvailable(PluginContributions.FeatureRemote));

        if (wallpaperOnly)
        {
            window.ShowInTaskbar = false;
            window.StartWallpaperDesktopHost();
            if (Tray is not null) window.HideToTray();
        }

        if (startHidden)
        {
            // 没有托盘就没有回到窗口的入口：宁可显示窗口，也不能把界面藏没。
            if (Tray is null)
            {
                HostLog.Warn("[startup] hidden requested but tray unavailable; showing window");
                window.ShowInTaskbar = true;
            }
            else
            {
                window.HideToTray();
                HostLog.Info("[startup] hidden=true");
            }

            window.Opacity = 1;
        }
    }

    /// <summary>
    /// 尝试成为唯一实例。成功时创建「第二个实例唤醒我」的自动重置事件并启动等待线程；
    /// 已有实例时向它发信号并返回 false（调用方直接退出当前进程）。
    /// </summary>
    private bool TryBecomePrimaryInstance()
    {
        try
        {
            _singleInstanceMutex = new Mutex(initiallyOwned: true, SingleInstanceMutexName + InstanceScope, out var createdNew);
            if (!createdNew)
            {
                HostLog.Info($"host.instance.reuse pid={Environment.ProcessId}");
                _singleInstanceMutex.Dispose();
                _singleInstanceMutex = null;
                SignalPrimaryInstance();
                return false;
            }

            _uiDispatcher = Dispatcher;
            _activateSignal = new EventWaitHandle(false, EventResetMode.AutoReset, ActivateSignalName + InstanceScope);
            _activateWatcher = new Thread(WatchActivateSignals)
            {
                IsBackground = true,
                Name = "Zilux2-Activate",
            };
            _activateWatcher.Start();
            HostLog.Info("host.instance.primary");
            return true;
        }
        catch (Exception exception)
        {
            // 单实例只是体验保护：拿不到互斥体 / 事件时退回旧行为（允许启动），不能挡住播放。
            HostLog.Warn($"host.instance check failed: {exception.GetType().Name}: {exception.Message}");
            return true;
        }
    }

    /// <summary>
    /// 恢复上次关闭时的主窗口位置与大小（DIP）。位置必须落在当前虚拟桌面内，
    /// 显示器拔掉/分辨率变小后不能把窗口留在屏幕外；无效时回到主屏工作区居中。
    /// </summary>
    private static void ApplySavedWindowBounds(MainWindow window, SettingsService? settings)
    {
        if (settings?.MainWindowBounds is not { } bounds)
        {
            return;
        }

        var virtualScreen = new Rect(
            SystemParameters.VirtualScreenLeft,
            SystemParameters.VirtualScreenTop,
            SystemParameters.VirtualScreenWidth,
            SystemParameters.VirtualScreenHeight);
        if (virtualScreen.Width <= 0 || virtualScreen.Height <= 0)
        {
            return;
        }

        var width = Math.Clamp(bounds.Width, window.MinWidth, Math.Max(window.MinWidth, virtualScreen.Width));
        var height = Math.Clamp(bounds.Height, window.MinHeight, Math.Max(window.MinHeight, virtualScreen.Height));
        var left = bounds.Left;
        var top = bounds.Top;
        var visible = Rect.Intersect(new Rect(left, top, width, height), virtualScreen);
        if (visible.IsEmpty || visible.Width < 120 || visible.Height < 80)
        {
            var work = SystemParameters.WorkArea;
            left = work.Left + Math.Max(0, (work.Width - width) / 2);
            top = work.Top + Math.Max(0, (work.Height - height) / 2);
        }

        // 标题栏至少留 160×80 在屏内，避免窗口只能通过任务栏找回。
        left = Math.Clamp(left, virtualScreen.Left - width + 160, virtualScreen.Right - 160);
        top = Math.Clamp(top, virtualScreen.Top, virtualScreen.Bottom - 80);

        window.WindowStartupLocation = WindowStartupLocation.Manual;
        window.Width = width;
        window.Height = height;
        window.Left = left;
        window.Top = top;
        HostLog.Info($"[settings] main window bounds restored left={left:0} top={top:0} size={width:0}x{height:0}");
    }

    private static void SignalPrimaryInstance()
    {
        try
        {
        using var signal = EventWaitHandle.OpenExisting(ActivateSignalName + InstanceScope);
            signal.Set();
        }
        catch (WaitHandleCannotBeOpenedException)
        {
            // 主实例恰好还在启动中、事件尚未创建：忽略，用户再点一次图标即可。
            HostLog.Warn("host.instance signal missing");
        }
        catch (Exception exception)
        {
            HostLog.Warn($"host.instance signal failed: {exception.Message}");
        }
    }

    private void WatchActivateSignals()
    {
        var signal = _activateSignal;
        if (signal is null)
        {
            return;
        }

        while (true)
        {
            try
            {
                if (!signal.WaitOne())
                {
                    return;
                }
            }
            catch (Exception)
            {
                return;
            }

            try
            {
                // 等待线程不能直接访问 WPF 对象（Window / Application.MainWindow 都有线程亲和性），
                // 只能把「回到主线程唤醒窗口」这个动作排进 UI Dispatcher。
                var dispatcher = _uiDispatcher;
                if (dispatcher is null)
                {
                    continue;
                }

                dispatcher.BeginInvoke(new Action(ActivatePrimaryWindowOnUi));
            }
            catch (Exception exception)
            {
                HostLog.Warn($"host.instance activate failed: {exception.Message}");
            }
        }
    }

    /// <summary>UI 线程侧：把已有窗口带到前台（隐藏到托盘时先恢复显示）。</summary>
    private void ActivatePrimaryWindowOnUi()
    {
        try
        {
            if (MainWindow is MainWindow window)
            {
                window.ActivateFromSecondInstance();
            }
        }
        catch (Exception exception)
        {
            HostLog.Warn($"host.instance activate failed: {exception.GetType().Name}: {exception.Message}");
        }
    }

    protected override void OnExit(ExitEventArgs e)
    {
        // 退还 1ms 定时器精度并停掉 WebView2 子进程巡检；进程退出前做，避免托管计时器落在收尾阶段。
        ProcessScheduling.Dispose();

        try
        {
            // 托盘图标要最先撤掉：它持有主窗口引用，也能在退出过程中再发命令。
            Tray?.Dispose();
            Tray = null;
        }
        catch (Exception exception)
        {
            HostLog.Error("tray.dispose failed", exception);
        }

        try
        {
            // The capture thread reads settings, so it must stop before the service is disposed.
            Audio?.Dispose();
            Audio = null;
        }
        catch (Exception exception)
        {
            HostLog.Error("audio.dispose failed", exception);
        }

        try
        {
            // Stop the RAOP pump and send TEARDOWN before the window goes away; the receiver
            // otherwise keeps showing a now-dead session until it times out.
            AirPlay?.Dispose();
            AirPlay = null;
        }
        catch (Exception exception)
        {
            HostLog.Error("[airplay] dispose failed", exception);
        }

        try
        {
            // Clearing Now Playing is part of a clean exit: a stale session leaves a ghost entry
            // in the Windows media flyout pointing at a dead process.
            Media?.Dispose();
            Media = null;
        }
        catch (Exception exception)
        {
            HostLog.Error("smtc.dispose failed", exception);
        }

        // 手机局域网遥控先停监听，再让设置服务落盘/释放。
        Zilux2.Remote.RemoteService.Stop();

        try
        {
            // Flush pending settings before anything else: the 300 ms debounce may still be armed.
            Settings?.Dispose();
            Settings = null;
        }
        catch (Exception exception)
        {
            HostLog.Error("settings.dispose failed", exception);
        }

        try
        {
            Online?.Dispose();
            Online = null;
        }
        catch (Exception exception)
        {
            HostLog.Error("online.dispose failed", exception);
        }

        try
        {
            // 单实例句柄在所有服务停掉后再释放，避免退出过程中第二个实例又把事件当作可用。
            _uiDispatcher = null;
            _activateSignal?.Dispose();
            _activateSignal = null;
            _singleInstanceMutex?.Dispose();
            _singleInstanceMutex = null;
        }
        catch (Exception exception)
        {
            HostLog.Warn($"host.instance dispose failed: {exception.Message}");
        }

        // 退出时清掉 ALAC/DSF 转码产生的整首歌 WAV 副本；源文件不受影响，下次播放会重新转码。
        TranscodeCache.ClearAll("exit");

        HostLog.Info("host.exit");
        MarkShutdownFinished();
        HostLog.Shutdown();
        base.OnExit(e);
    }

    protected override void OnSessionEnding(SessionEndingCancelEventArgs e)
    {
        // 后台常驻不能拦住 Windows 关机/注销：系统注销会话时放行真正的关闭。
        (MainWindow as MainWindow)?.AllowExitForSystemShutdown();
        base.OnSessionEnding(e);
    }

    /// <summary>
    /// The WebView2 teardown occasionally stalls for a few seconds (browser process busy). Keep
    /// that from turning into a window that never closes: force the process down if shutdown
    /// does not finish, so the taskbar entry and the port always go away.
    /// </summary>
    internal static void ArmShutdownWatchdog()
    {
        if (Interlocked.Exchange(ref _shutdownWatchdogArmed, 1) != 0)
        {
            return;
        }

        var thread = new Thread(() =>
        {
            Thread.Sleep(TimeSpan.FromSeconds(8));
            if (Volatile.Read(ref _shutdownFinished) != 0)
            {
                return;
            }

            HostLog.Error("host.exit watchdog: shutdown exceeded 8s, forcing process exit");
            try
            {
                HostLog.Shutdown();
            }
            catch
            {
                // Nothing left to do: exit below regardless.
            }

            Environment.Exit(0);
        })
        {
            IsBackground = true,
            Name = "Zilux2-ShutdownWatchdog",
        };
        thread.Start();
    }

    private static void MarkShutdownFinished() => Volatile.Write(ref _shutdownFinished, 1);

    /// <summary>
    /// general 段变更后的即时应用：开机自启写/删 HKCU Run；本地目录监控由 WebViewHost 订阅同一
    /// 事件后调 LocalMusicService.SetWatchEnabled。
    /// </summary>
    private static void OnGeneralSettingsChanged()
    {
        AutoLaunchService.Apply(Settings?.AutoLaunch == true, Settings?.AutoStartHidden == true);
    }

    private static SettingsService? CreateSettingsService()
    {
        try
        {
            return new SettingsService();
        }
        catch (Exception exception)
        {
            HostLog.Error("settings.init failed", exception);
            return null;
        }
    }

    private static TrayIconService? TryCreateTray(MainWindow window)
    {
        try
        {
            var tray = new TrayIconService(window);
            if (tray.IsAvailable)
            {
                return Tray = tray;
            }

            tray.Dispose();
            HostLog.Warn("tray.unavailable: window close will exit");
            return null;
        }
        catch (Exception exception)
        {
            // 托盘起不来只影响「后台常驻」的可见入口，不能拖垮启动；任务栏按钮仍然可用。
            HostLog.Error("tray.start failed", exception);
            return null;
        }
    }

    private static AudioFeatureService? CreateAudioService()
    {
        try
        {
            return new AudioFeatureService(Settings);
        }
        catch (Exception exception)
        {
            HostLog.Error("audio.init failed", exception);
            return null;
        }
    }

    private static MediaSessionService? CreateMediaService()
    {
        try
        {
            return new MediaSessionService();
        }
        catch (Exception exception)
        {
            HostLog.Error("smtc.init failed", exception);
            return null;
        }
    }

    private static AirPlayService? CreateAirPlayService()
    {
        try
        {
            // Classic RAOP is always available; the AirPlay 2 factory is tried first for devices that
            // advertise it (HomePod / Apple TV) and falls back to RAOP when pairing fails (§12.3).
            var service = new AirPlayService(
                new AirPlayDiscovery(),
                static () => new AlacAudioEncoder(),
                // AirPlay 2 receivers decode ALAC regardless of the advertised ct, so the AP2 path
                // negotiates ALAC (ct=2) and sends uncompressed-ALAC escape frames. Receiver latency
                // comes from the per-device value stored in AirPlayService (falling back to the
                // process default), so the 投送 面板 can tune one device without touching another.
                static (target, options) => Ap2AudioConnection.Create(
                    target,
                    options,
                    useAlac: true,
                    latencyMilliseconds: options.ReceiverLatencyMilliseconds > 0
                        ? options.ReceiverLatencyMilliseconds
                        : AirPlayService.DefaultLatencyMilliseconds),
                static () => new Ap2UncompressedAlacEncoder(),
                // macOS "AirPlay Receiver" rejects transient pairing (HTTP 470) and shows a
                // 4-digit PIN instead; this factory resolves that PIN through the page.
                static (target, options, pinProvider) => Ap2AudioConnection.Create(
                    target,
                    options,
                    useAlac: true,
                    latencyMilliseconds: options.ReceiverLatencyMilliseconds > 0
                        ? options.ReceiverLatencyMilliseconds
                        : AirPlayService.DefaultLatencyMilliseconds,
                    pinProvider: pinProvider));

            // 指定进程 loopback（VAD\Process_Loopback）只有 Win10 build 20348+ 才有；
            // 这里只注入工厂，真正用不用由页面选的音源决定。
            service.SetProcessCaptureFactory(static processId => Zilux2.Audio.PerAppLoopbackCapture.TryCreate(processId));
            return service;
        }
        catch (Exception exception)
        {
            // Contract §12.3: no AirPlay feature is better than a host that cannot start.
            HostLog.Error("[airplay] init failed", exception);
            return null;
        }
    }

    private void InstallCrashGuards()
    {
        // Requirement: host never dies on a stray exception. Log it, keep the process alive.
        DispatcherUnhandledException += (_, args) =>
        {
            HostLog.Error("unhandled.dispatcher", args.Exception);
            args.Handled = true;
        };

        AppDomain.CurrentDomain.UnhandledException += (_, args) =>
        {
            if (args.ExceptionObject is Exception exception)
            {
                // ToString keeps the stack: background-thread crashes (finalizer / COM cleanup)
                // otherwise log nothing but the message and are impossible to trace.
                HostLog.Error($"unhandled.appdomain: {exception}");
            }
            else
            {
                HostLog.Error($"unhandled.appdomain: {args.ExceptionObject}");
            }
        };

        TaskScheduler.UnobservedTaskException += (_, args) =>
        {
            HostLog.Error("unhandled.task", args.Exception);
            args.SetObserved();
        };
    }
}
