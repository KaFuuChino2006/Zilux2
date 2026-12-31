using System.Windows;
using System.Windows.Input;
using System.Windows.Interop;
using System.Windows.Media;
using System.Windows.Media.Animation;
using System.Windows.Media.Imaging;
using System.Windows.Threading;
using Zilux2.Interop;
using Zilux2.Media;

namespace Zilux2.Tray;

/// <summary>
/// 托盘提示卡片（2026-12-31）：替换 WinForms <c>NotifyIcon.ShowBalloonTip</c> 弹的 Windows 系统气泡 / Toast。
/// 系统通知由 Windows 自己画（深色系统主题下是一张黑卡片，也不跟应用明暗），和软件不是一套观感；
/// 这里改成和托盘右键菜单 <see cref="TrayMenuWindow"/> 同材质的自绘奶油卡片 —— 任务栏式的扁长横条：
/// 左边是主文案（关闭到托盘的「Zilux2 仍在后台运行 · 点击卡片或托盘图标回到窗口」或后台掉登录提醒），
/// 右边是附带的当前歌曲（小封面 + 单行「歌名 · 歌手」+ 均衡器），最右是 ×。
/// 卡片点缀色、右上角氛围光斑与底部倒计时条跟随当前歌曲封面的主色。
///
/// 行为约定：
/// <list type="bullet">
/// <item>不抢焦点（ShowActivated=False + WS_EX_NOACTIVATE + WS_EX_TOOLWINDOW）：弹出来不打断正在打字的窗口。</item>
/// <item>点击卡片 = 恢复主窗口；右上角 × 只收起；悬停时暂停自动收起与倒计时条，移开重新计时。</item>
/// <item>动画三件套：入场（淡入 + 从下方 22px 上移 + 0.92→1 带一点回弹、主文案与歌曲错峰浮现、一次光扫、光斑呼吸、均衡器起伏）、
/// 出场（反向，更短）、打断（还在显示 / 收场没走完又来一条时不清零，从当前值往目标走）。</item>
/// <item>显示期间页面报来切歌：附带的歌曲与配色跟着换，不重播入场。</item>
/// </list>
///
/// 窗口只在第一次提示时创建，之后 Hide/Show 复用，避免每次提示都新建一个 HWND。
/// </summary>
internal partial class TrayToastWindow : Window
{
    private const int GwlExStyle = -20;
    private const int WsExToolWindow = 0x00000080;
    private const int WsExNoActivate = 0x08000000;

    /// <summary>窗口比卡片大出来的阴影透明边（每边 18）。</summary>
    private const double ShadowPad = 18;

    /// <summary>卡片（去掉阴影透明边）到工作区右缘 / 下缘的留白。</summary>
    private const double EdgeGap = 16;

    private const string CloseHintTitle = "Zilux2 仍在后台运行";
    private const string CloseHintAction = "点击卡片或托盘图标回到窗口";
    private const string CloseHintTooltip = "点击卡片或托盘图标回到窗口 · 右键托盘可播放控制或退出";

    private static readonly Duration InFade = new(TimeSpan.FromMilliseconds(200));
    private static readonly Duration InMove = new(TimeSpan.FromMilliseconds(480));
    private static readonly Duration InScale = new(TimeSpan.FromMilliseconds(560));
    private static readonly Duration OutFade = new(TimeSpan.FromMilliseconds(160));
    private static readonly Duration OutMove = new(TimeSpan.FromMilliseconds(220));
    private static readonly Duration TintBlend = new(TimeSpan.FromMilliseconds(420));

    private static readonly SolidColorBrush WarnInk = Frozen("#B23A32");
    private static readonly Color DefaultBorder = Color.FromArgb(0x22, 0, 0, 0);
    private static readonly Color HoverInk = Color.FromRgb(0x23, 0x25, 0x2B);

    // 跟随歌曲配色的几支笔：只建一次，换配色时用 ColorAnimation 流过去。
    private readonly SolidColorBrush _accentBrush = new(CoverTint.Default.Accent);
    private readonly SolidColorBrush _accentTextBrush = new(CoverTint.Default.AccentText);
    private readonly SolidColorBrush _softBrush = new(CoverTint.Default.Soft);
    private readonly SolidColorBrush _borderBrush = new(DefaultBorder);
    private readonly SolidColorBrush _hoverInkBrush = new(HoverInk);
    private readonly GradientStop _cardTopStop;
    private readonly GradientStop _cardBottomStop;
    private readonly GradientStop _glowCenterStop;
    private readonly GradientStop _glowMidStop;
    private readonly GradientStop _glowEdgeStop;
    private readonly GradientStop _progressStopA;
    private readonly GradientStop _progressStopB;

    private CoverTint _tint = CoverTint.Default;
    private CancellationTokenSource? _coverCts;
    private int _coverToken;
    private string _coverUrl = string.Empty;
    private bool _hasArtwork;
    private bool _trackMode;
    private string _trackKey = string.Empty;
    private ClockController? _countdownController;
    private int _countdownToken;
    private int _animationToken;
    private bool _closing;
    private bool _hovering;
    private TimeSpan _stay = TimeSpan.FromSeconds(5);

    internal TrayToastWindow()
    {
        InitializeComponent();

        // 卡片渐变：右上角略染封面主色，往左下回到奶油底。
        var cardBrush = new LinearGradientBrush { StartPoint = new Point(1, 0), EndPoint = new Point(0.12, 1) };
        _cardTopStop = new GradientStop(CoverTint.Default.CardTop, 0);
        _cardBottomStop = new GradientStop(CoverTint.Default.CardBottom, 1);
        cardBrush.GradientStops.Add(_cardTopStop);
        cardBrush.GradientStops.Add(_cardBottomStop);
        Card.Background = cardBrush;

        // 右上角氛围光斑：中心是主色，向外淡出。
        var glowBrush = new RadialGradientBrush
        {
            Center = new Point(0.5, 0.5),
            GradientOrigin = new Point(0.5, 0.5),
            RadiusX = 0.5,
            RadiusY = 0.5,
        };
        _glowCenterStop = new GradientStop(CoverTint.WithAlpha(CoverTint.Default.Glow, 0x66), 0);
        _glowMidStop = new GradientStop(CoverTint.WithAlpha(CoverTint.Default.Glow, 0x24), 0.55);
        _glowEdgeStop = new GradientStop(CoverTint.WithAlpha(CoverTint.Default.Glow, 0x00), 1);
        glowBrush.GradientStops.Add(_glowCenterStop);
        glowBrush.GradientStops.Add(_glowMidStop);
        glowBrush.GradientStops.Add(_glowEdgeStop);
        Glow.Fill = glowBrush;

        // 底部倒计时条：主色 → 更亮的同色。
        var progressBrush = new LinearGradientBrush { StartPoint = new Point(0, 0), EndPoint = new Point(1, 0) };
        _progressStopA = new GradientStop(CoverTint.Default.Accent, 0);
        _progressStopB = new GradientStop(CoverTint.Mix(CoverTint.Default.Accent, Colors.White, 0.30), 1);
        progressBrush.GradientStops.Add(_progressStopA);
        progressBrush.GradientStops.Add(_progressStopB);
        ProgressFill.Background = progressBrush;

        Card.BorderBrush = _borderBrush;
        StatusDot.Fill = _accentBrush;
        EqBar1.Fill = _accentBrush;
        EqBar2.Fill = _accentBrush;
        EqBar3.Fill = _accentBrush;
        ArtFallback.Stroke = _accentTextBrush;
        ArtFrame.Background = _softBrush;

        // 关闭按钮悬停态在模板里用动态资源取色，指向同一支可动画的笔，换配色时自动跟着变。
        Resources["ToastHoverFill"] = _softBrush;
        Resources["ToastHoverInk"] = _hoverInkBrush;

        CardClip.SizeChanged += (_, e) =>
        {
            if (e.NewSize.Width > 1 && e.NewSize.Height > 1)
            {
                CardClip.Clip = new RectangleGeometry(new Rect(0, 0, e.NewSize.Width, e.NewSize.Height), 15, 15);
            }
        };
    }

    /// <summary>点击卡片时执行；由 <see cref="TrayIconService"/> 注入「从托盘恢复主窗口」。</summary>
    internal Action? ActivateRequested { get; set; }

    /// <summary>是否正显示（含收场动画中）。</summary>
    internal bool IsShowing => IsVisible && !_closing;

    /// <summary>
    /// 弹一条普通提示（单行：标题 · 正文），不带歌曲信息。
    /// <paramref name="warning"/> 走赤陶红警示色（掉登录提醒），否则信息色；<paramref name="stay"/> 是自动收起的停留时长。
    /// </summary>
    internal void ShowNotice(string title, string message, bool warning, TimeSpan stay)
    {
        RunOnUi(() =>
        {
            _trackMode = false;
            _trackKey = string.Empty;
            CancelCoverLoad();
            TitleRun.Text = title;
            BodyRun.Text = string.IsNullOrWhiteSpace(message) ? string.Empty : "  ·  " + message.Trim();
            NoticeLine.ToolTip = string.IsNullOrWhiteSpace(message) ? title : title + " · " + message.Trim();
            TrackChip.Visibility = Visibility.Collapsed;
            StatusDot.Fill = warning ? WarnInk : _accentBrush;
            Card.ToolTip = warning ? "点击卡片打开 Zilux2" : CloseHintTooltip;
            _stay = stay;
            ApplyTint(CoverTint.Default, animate: IsVisible);
            Present();
        });
    }

    /// <summary>
    /// 关闭到托盘时的「仍在后台运行」：主文案仍是关闭提示，当前歌曲作为右侧附带信息（小封面 + 歌名 · 歌手 + 均衡器），
    /// 配色跟随歌曲封面。没有任何曲目信息时退回 <see cref="ShowNotice"/>。
    /// </summary>
    internal void ShowNowPlaying(MediaState media, TimeSpan stay)
    {
        RunOnUi(() =>
        {
            _trackMode = true;
            _stay = stay;
            _trackKey = TrackKey(media);
            StatusDot.Fill = _accentBrush;
            TrackChip.Visibility = Visibility.Visible;
            ApplyTrackContent(media);
            ApplyTint(CoverTint.Default, animate: IsVisible);
            Present();
            LoadCover(media.CoverUrl, media.Title);
        });
    }

    /// <summary>提示卡片正显示时页面报来切歌：附带的歌曲（歌名 / 歌手 / 封面）与配色跟着换。</summary>
    internal void UpdateNowPlaying(MediaState media)
    {
        if (!_trackMode || !IsVisible || string.IsNullOrWhiteSpace(media.Title))
        {
            return;
        }

        RunOnUi(() =>
        {
            if (!_trackMode || !IsVisible || _closing || string.IsNullOrWhiteSpace(media.Title))
            {
                return;
            }

            var key = TrackKey(media);
            if (string.Equals(key, _trackKey, StringComparison.Ordinal))
            {
                return;
            }

            var coverChanged = !string.Equals(_coverUrl, media.CoverUrl ?? string.Empty, StringComparison.Ordinal);
            _trackKey = key;
            ApplyTrackContent(media);
            if (coverChanged)
            {
                LoadCover(media.CoverUrl, media.Title);
            }
        });
    }

    /// <summary>收起提示；外部（用户自己把主窗口叫回来）也调它，别让提示挂在右下角不动。</summary>
    internal void Dismiss()
    {
        StopCountdown();
        BeginClose();
    }

    private static string TrackKey(MediaState media)
        => string.Join("|", media.Title, media.Artist, media.Album, media.CoverUrl ?? string.Empty, media.Playing ? "1" : "0");

    private void RunOnUi(Action action)
    {
        if (Dispatcher.CheckAccess())
        {
            action();
            return;
        }

        Dispatcher.InvokeAsync(action);
    }

    /* ------------------------------------------------------------------ */
    /* 显示 / 定位 / 内容                                                   */
    /* ------------------------------------------------------------------ */

    private void Present()
    {
        // 先量卡片再定窗口高度：Show 之前窗口自己 Measure 会量成半截，把底部那点留白裁掉
        // （和 TrayMenuWindow 同一个坑）。Width 固定，阴影透明边 18×2 要补回去。
        Card.Measure(new Size(Width - ShadowPad * 2, double.PositiveInfinity));
        var height = Card.DesiredSize.Height + ShadowPad * 2;
        if (double.IsNaN(height) || height < 60)
        {
            height = 94;
        }

        Height = height;
        PlaceBottomRight(height);

        // 还在显示 / 收场没走完又来一条（打断）：不清零，从当前动画值往入场目标走。
        var interrupting = IsVisible;
        _closing = false;
        _hovering = false;
        Show();

        // Show 之后布局才真正跑完，以卡片实际高度校正一次。
        UpdateLayout();
        var wanted = Card.ActualHeight + ShadowPad * 2;
        if (wanted > Height + 0.5)
        {
            Height = wanted;
            PlaceBottomRight(wanted);
            UpdateLayout();
        }

        BeginEntrance(fromHidden: !interrupting);
        StartCountdown(_stay);
    }

    private void PlaceBottomRight(double height)
    {
        // 贴主屏工作区右下角（Windows 托盘 / 通知的位置），在任务栏上方留 EdgeGap。
        var work = SystemParameters.WorkArea;
        Left = Math.Max(work.Left, work.Right - Width + ShadowPad - EdgeGap);
        Top = Math.Max(work.Top, work.Bottom - height + ShadowPad - EdgeGap);
    }

    private void ApplyTrackContent(MediaState media)
    {
        // 主文案始终是关闭提示，歌曲只是附带信息。
        TitleRun.Text = CloseHintTitle;
        BodyRun.Text = "  ·  " + CloseHintAction;
        NoticeLine.ToolTip = CloseHintTooltip;
        Card.ToolTip = CloseHintTooltip;

        var title = string.IsNullOrWhiteSpace(media.Title) ? "未命名曲目" : media.Title.Trim();
        // 附带信息只留「歌名 · 歌手」（短、好认）；专辑放在 tooltip 里。
        var artist = (media.Artist ?? string.Empty).Trim();
        var full = string.Join(" · ", new[] { title, artist, (media.Album ?? string.Empty).Trim() }
            .Where(part => part.Length > 0));
        TrackTitleRun.Text = title;
        TrackArtistRun.Text = artist.Length == 0 ? string.Empty : "  ·  " + artist;
        TrackLine.ToolTip = full;
        UpdateEqualizer(media.Playing);
    }

    private static SolidColorBrush Frozen(string hex)
    {
        var brush = new SolidColorBrush((Color)ColorConverter.ConvertFromString(hex));
        brush.Freeze();
        return brush;
    }

    /* ------------------------------------------------------------------ */
    /* 跟随歌曲封面的配色                                                   */
    /* ------------------------------------------------------------------ */

    private void ApplyTint(CoverTint tint, bool animate)
    {
        _tint = tint;
        var duration = animate ? TintBlend.TimeSpan : TimeSpan.Zero;
        TweenBrush(_accentBrush, tint.Accent, duration);
        TweenBrush(_accentTextBrush, tint.AccentText, duration);
        TweenBrush(_softBrush, tint.Soft, duration);
        TweenStop(_cardTopStop, tint.CardTop, duration);
        TweenStop(_cardBottomStop, tint.CardBottom, duration);
        TweenStop(_glowCenterStop, CoverTint.WithAlpha(tint.Glow, 0x66), duration);
        TweenStop(_glowMidStop, CoverTint.WithAlpha(tint.Glow, 0x24), duration);
        TweenStop(_glowEdgeStop, CoverTint.WithAlpha(tint.Glow, 0x00), duration);
        TweenStop(_progressStopA, tint.Accent, duration);
        TweenStop(_progressStopB, CoverTint.Mix(tint.Accent, Colors.White, 0.30), duration);
        if (_hovering)
        {
            TweenBrush(_borderBrush, CoverTint.WithAlpha(tint.Accent, 0x66), duration);
        }

        if (!_hasArtwork)
        {
            ArtFrame.Background = _softBrush;
        }
    }

    private static void TweenBrush(SolidColorBrush brush, Color to, TimeSpan duration)
    {
        if (duration <= TimeSpan.Zero)
        {
            brush.BeginAnimation(SolidColorBrush.ColorProperty, null);
            brush.Color = to;
            return;
        }

        brush.BeginAnimation(
            SolidColorBrush.ColorProperty,
            new ColorAnimation(to, new Duration(duration)) { EasingFunction = new CubicEase { EasingMode = EasingMode.EaseOut } },
            HandoffBehavior.SnapshotAndReplace);
    }

    private static void TweenStop(GradientStop stop, Color to, TimeSpan duration)
    {
        if (duration <= TimeSpan.Zero)
        {
            stop.BeginAnimation(GradientStop.ColorProperty, null);
            stop.Color = to;
            return;
        }

        stop.BeginAnimation(
            GradientStop.ColorProperty,
            new ColorAnimation(to, new Duration(duration)) { EasingFunction = new CubicEase { EasingMode = EasingMode.EaseOut } },
            HandoffBehavior.SnapshotAndReplace);
    }

    private void CancelCoverLoad()
    {
        _coverCts?.Cancel();
        _coverCts?.Dispose();
        _coverCts = null;
        _coverToken++;
    }

    private void LoadCover(string? coverUrl, string title)
    {
        CancelCoverLoad();
        _coverUrl = coverUrl ?? string.Empty;
        _hasArtwork = false;
        ArtFallback.Visibility = Visibility.Visible;
        ArtFrame.Background = _softBrush;
        if (string.IsNullOrWhiteSpace(_coverUrl))
        {
            return;
        }

        var cts = new CancellationTokenSource();
        _coverCts = cts;
        _ = LoadCoverAsync(_coverUrl, _coverToken, cts.Token);
    }

    private async Task LoadCoverAsync(string coverUrl, int token, CancellationToken cancellationToken)
    {
        BitmapSource? image = null;
        var tint = CoverTint.Default;
        var hasTint = false;
        try
        {
            image = await SmtcArtwork.LoadImageAsync(coverUrl, 96, cancellationToken).ConfigureAwait(false);
            if (image is not null && CoverTint.TryFromImage(image, out var computed))
            {
                tint = computed;
                hasTint = true;
            }
        }
        catch (OperationCanceledException)
        {
            return;
        }
        catch (Exception exception)
        {
            // 本地封面代理还没监听 / 已关闭时的失败是预期情况，只记 INFO。
            HostLog.Info($"[tray.toast] cover skipped: {exception.GetType().Name}: {exception.Message}");
        }

        if (cancellationToken.IsCancellationRequested)
        {
            return;
        }

        await Dispatcher.InvokeAsync(() =>
        {
            if (token != _coverToken || !_trackMode)
            {
                return;
            }

            if (image is not null)
            {
                ApplyArtwork(image);
            }

            if (hasTint)
            {
                ApplyTint(tint, animate: true);
            }
        });
    }

    private void ApplyArtwork(BitmapSource image)
    {
        _hasArtwork = true;
        ArtFallback.Visibility = Visibility.Collapsed;
        ArtFrame.Background = new ImageBrush(image)
        {
            Stretch = Stretch.UniformToFill,
            AlignmentX = AlignmentX.Center,
            AlignmentY = AlignmentY.Center,
        };

        // 封面到了：淡入 + 轻轻弹一下。
        ArtFrame.BeginAnimation(OpacityProperty, null);
        ArtFrame.Opacity = 0;
        ArtFrame.BeginAnimation(
            OpacityProperty,
            new DoubleAnimation(1, TimeSpan.FromMilliseconds(260)) { EasingFunction = new QuadraticEase { EasingMode = EasingMode.EaseOut } },
            HandoffBehavior.SnapshotAndReplace);
        var pop = new DoubleAnimation(0.88, 1, TimeSpan.FromMilliseconds(440))
        {
            EasingFunction = new BackEase { Amplitude = 0.3, EasingMode = EasingMode.EaseOut },
        };
        ArtScale.BeginAnimation(ScaleTransform.ScaleXProperty, pop, HandoffBehavior.SnapshotAndReplace);
        ArtScale.BeginAnimation(ScaleTransform.ScaleYProperty, pop, HandoffBehavior.SnapshotAndReplace);
    }

    /* ------------------------------------------------------------------ */
    /* 均衡器（播放中三根短条起伏）                                          */
    /* ------------------------------------------------------------------ */

    private void UpdateEqualizer(bool playing)
    {
        if (playing)
        {
            StartEqBar(EqScale1, 560, 0, 0.30);
            StartEqBar(EqScale2, 760, 130, 0.35);
            StartEqBar(EqScale3, 640, 260, 0.25);
        }
        else
        {
            StopEqBar(EqScale1, 0.42);
            StopEqBar(EqScale2, 0.42);
            StopEqBar(EqScale3, 0.42);
        }
    }

    private static void StartEqBar(ScaleTransform scale, int durationMs, int beginMs, double from)
    {
        var anim = new DoubleAnimation(from, 1.0, TimeSpan.FromMilliseconds(durationMs))
        {
            BeginTime = TimeSpan.FromMilliseconds(beginMs),
            AutoReverse = true,
            RepeatBehavior = RepeatBehavior.Forever,
            EasingFunction = new SineEase { EasingMode = EasingMode.EaseInOut },
        };
        scale.BeginAnimation(ScaleTransform.ScaleYProperty, anim, HandoffBehavior.SnapshotAndReplace);
    }

    private static void StopEqBar(ScaleTransform scale, double rest)
    {
        scale.BeginAnimation(ScaleTransform.ScaleYProperty, null);
        scale.ScaleY = rest;
    }

    private void StopEqualizer()
    {
        StopEqBar(EqScale1, 0.55);
        StopEqBar(EqScale2, 0.85);
        StopEqBar(EqScale3, 0.40);
    }

    /* ------------------------------------------------------------------ */
    /* 倒计时（底部进度条 + 自动收起）                                       */
    /* ------------------------------------------------------------------ */

    private void StartCountdown(TimeSpan stay)
    {
        StopCountdown();
        var token = ++_countdownToken;
        ProgressScale.ScaleX = 1;

        var animation = new DoubleAnimation(1, 0, new Duration(stay));
        var clock = animation.CreateClock();
        clock.Completed += (_, _) =>
        {
            if (token == _countdownToken && !_closing && !_hovering)
            {
                BeginClose();
            }
        };

        _countdownController = clock.Controller;
        ProgressScale.ApplyAnimationClock(ScaleTransform.ScaleXProperty, clock);
        if (clock.CurrentState == ClockState.Stopped)
        {
            _countdownController?.Begin();
        }
    }

    private void StopCountdown()
    {
        _countdownToken++;
        if (_countdownController is not null)
        {
            _countdownController.Stop();
            _countdownController = null;
        }

        ProgressScale.ApplyAnimationClock(ScaleTransform.ScaleXProperty, null);
        ProgressScale.ScaleX = 1;
    }

    /* ------------------------------------------------------------------ */
    /* 入场 / 出场 / 打断                                                   */
    /* ------------------------------------------------------------------ */

    /// <summary>清掉上一次留下的动画与过渡值，回到「还没出现」的起点（只在从隐藏态出现时调用）。</summary>
    private void ResetForEntrance()
    {
        TransformRoot.BeginAnimation(OpacityProperty, null);
        CardShift.BeginAnimation(TranslateTransform.YProperty, null);
        CardScale.BeginAnimation(ScaleTransform.ScaleXProperty, null);
        CardScale.BeginAnimation(ScaleTransform.ScaleYProperty, null);
        Glow.BeginAnimation(OpacityProperty, null);
        GlowScale.BeginAnimation(ScaleTransform.ScaleXProperty, null);
        GlowScale.BeginAnimation(ScaleTransform.ScaleYProperty, null);
        Sheen.BeginAnimation(OpacityProperty, null);
        SheenShift.BeginAnimation(TranslateTransform.XProperty, null);
        ProgressTrack.BeginAnimation(OpacityProperty, null);
        CopyPanel.BeginAnimation(OpacityProperty, null);
        TrackChip.BeginAnimation(OpacityProperty, null);
        TrackTextShift.BeginAnimation(TranslateTransform.YProperty, null);
        ChipShift.BeginAnimation(TranslateTransform.XProperty, null);
        ArtFrame.BeginAnimation(OpacityProperty, null);
        ArtScale.BeginAnimation(ScaleTransform.ScaleXProperty, null);
        ArtScale.BeginAnimation(ScaleTransform.ScaleYProperty, null);

        TransformRoot.Opacity = 0;
        CardShift.Y = 22;
        CardScale.ScaleX = 0.92;
        CardScale.ScaleY = 0.92;
        Glow.Opacity = 0;
        GlowScale.ScaleX = 1;
        GlowScale.ScaleY = 1;
        Sheen.Opacity = 0;
        SheenShift.X = -180;
        ProgressTrack.Opacity = 0;
        CopyPanel.Opacity = 0;
        TrackChip.Opacity = 0;
        TrackTextShift.Y = 8;
        ChipShift.X = 10;
        ArtFrame.Opacity = 1;
        ArtScale.ScaleX = 0.86;
        ArtScale.ScaleY = 0.86;
    }

    /// <summary>
    /// 入场：淡入 + 从下方 22px 上移 + 0.92→1 带一点回弹（从右下角展开），主文案与歌曲错峰浮现、光扫一遍、
    /// 氛围光斑淡入后缓慢呼吸。打断时（出场没走完又弹一条）不清零，从当前值继续往目标走，动画不会「跳回起点」。
    /// </summary>
    private void BeginEntrance(bool fromHidden)
    {
        _animationToken++;
        _closing = false;

        if (fromHidden)
        {
            ResetForEntrance();
        }

        TransformRoot.BeginAnimation(
            OpacityProperty,
            new DoubleAnimation(1, InFade) { EasingFunction = new QuadraticEase { EasingMode = EasingMode.EaseOut } },
            HandoffBehavior.SnapshotAndReplace);
        CardShift.BeginAnimation(
            TranslateTransform.YProperty,
            new DoubleAnimation(0, InMove) { EasingFunction = new QuinticEase { EasingMode = EasingMode.EaseOut } },
            HandoffBehavior.SnapshotAndReplace);
        var zoom = new DoubleAnimation(1, InScale) { EasingFunction = new BackEase { Amplitude = 0.22, EasingMode = EasingMode.EaseOut } };
        CardScale.BeginAnimation(ScaleTransform.ScaleXProperty, zoom, HandoffBehavior.SnapshotAndReplace);
        CardScale.BeginAnimation(ScaleTransform.ScaleYProperty, zoom, HandoffBehavior.SnapshotAndReplace);
        Glow.BeginAnimation(
            OpacityProperty,
            new DoubleAnimation(1, TimeSpan.FromMilliseconds(560)) { EasingFunction = new CubicEase { EasingMode = EasingMode.EaseOut } },
            HandoffBehavior.SnapshotAndReplace);

        if (fromHidden)
        {
            ProgressTrack.BeginAnimation(
                OpacityProperty,
                new DoubleAnimation(1, TimeSpan.FromMilliseconds(260))
                {
                    BeginTime = TimeSpan.FromMilliseconds(240),
                    EasingFunction = new QuadraticEase { EasingMode = EasingMode.EaseOut },
                },
                HandoffBehavior.SnapshotAndReplace);

            var breathe = new DoubleAnimation(1, 1.09, TimeSpan.FromMilliseconds(2600))
            {
                BeginTime = TimeSpan.FromMilliseconds(560),
                AutoReverse = true,
                RepeatBehavior = RepeatBehavior.Forever,
                EasingFunction = new SineEase { EasingMode = EasingMode.EaseInOut },
            };
            GlowScale.BeginAnimation(ScaleTransform.ScaleXProperty, breathe, HandoffBehavior.SnapshotAndReplace);
            GlowScale.BeginAnimation(ScaleTransform.ScaleYProperty, breathe, HandoffBehavior.SnapshotAndReplace);

            AnimateContentIn();
            StartSheen();
        }
        else
        {
            // 打断：内容已经/即将可见，直接把当前显示的那块摆到最终态（不重播错峰入场）。
            CopyPanel.Opacity = 1;
            TrackTextShift.Y = 0;
            if (_trackMode)
            {
                TrackChip.Opacity = 1;
                ChipShift.X = 0;
                ArtScale.ScaleX = 1;
                ArtScale.ScaleY = 1;
            }

            ProgressTrack.Opacity = 1;
        }
    }

    private void AnimateContentIn()
    {
        var easeOut = new CubicEase { EasingMode = EasingMode.EaseOut };
        CopyPanel.BeginAnimation(
            OpacityProperty,
            new DoubleAnimation(1, TimeSpan.FromMilliseconds(300))
            {
                BeginTime = TimeSpan.FromMilliseconds(90),
                EasingFunction = easeOut,
            },
            HandoffBehavior.SnapshotAndReplace);
        TrackTextShift.BeginAnimation(
            TranslateTransform.YProperty,
            new DoubleAnimation(0, TimeSpan.FromMilliseconds(420))
            {
                BeginTime = TimeSpan.FromMilliseconds(90),
                EasingFunction = new QuinticEase { EasingMode = EasingMode.EaseOut },
            },
            HandoffBehavior.SnapshotAndReplace);

        if (!_trackMode)
        {
            return;
        }

        TrackChip.BeginAnimation(
            OpacityProperty,
            new DoubleAnimation(1, TimeSpan.FromMilliseconds(280))
            {
                BeginTime = TimeSpan.FromMilliseconds(150),
                EasingFunction = easeOut,
            },
            HandoffBehavior.SnapshotAndReplace);
        ChipShift.BeginAnimation(
            TranslateTransform.XProperty,
            new DoubleAnimation(0, TimeSpan.FromMilliseconds(420))
            {
                BeginTime = TimeSpan.FromMilliseconds(150),
                EasingFunction = new QuinticEase { EasingMode = EasingMode.EaseOut },
            },
            HandoffBehavior.SnapshotAndReplace);
        var artFade = new DoubleAnimation(1, TimeSpan.FromMilliseconds(280))
        {
            BeginTime = TimeSpan.FromMilliseconds(150),
            EasingFunction = easeOut,
        };
        ArtFrame.BeginAnimation(OpacityProperty, artFade, HandoffBehavior.SnapshotAndReplace);
        var artPop = new DoubleAnimation(1, TimeSpan.FromMilliseconds(480))
        {
            BeginTime = TimeSpan.FromMilliseconds(150),
            EasingFunction = new BackEase { Amplitude = 0.26, EasingMode = EasingMode.EaseOut },
        };
        ArtScale.BeginAnimation(ScaleTransform.ScaleXProperty, artPop, HandoffBehavior.SnapshotAndReplace);
        ArtScale.BeginAnimation(ScaleTransform.ScaleYProperty, artPop, HandoffBehavior.SnapshotAndReplace);
    }

    private void StartSheen()
    {
        SheenShift.BeginAnimation(
            TranslateTransform.XProperty,
            new DoubleAnimation(-180, 640, TimeSpan.FromMilliseconds(820))
            {
                BeginTime = TimeSpan.FromMilliseconds(160),
                EasingFunction = new CubicEase { EasingMode = EasingMode.EaseOut },
            },
            HandoffBehavior.SnapshotAndReplace);
        var fade = new DoubleAnimationUsingKeyFrames { Duration = TimeSpan.FromMilliseconds(960) };
        fade.KeyFrames.Add(new LinearDoubleKeyFrame(0, KeyTime.FromTimeSpan(TimeSpan.FromMilliseconds(150))));
        fade.KeyFrames.Add(new EasingDoubleKeyFrame(1, KeyTime.FromTimeSpan(TimeSpan.FromMilliseconds(380)))
        {
            EasingFunction = new QuadraticEase { EasingMode = EasingMode.EaseOut },
        });
        fade.KeyFrames.Add(new EasingDoubleKeyFrame(0, KeyTime.FromTimeSpan(TimeSpan.FromMilliseconds(960))));
        Sheen.BeginAnimation(OpacityProperty, fade, HandoffBehavior.SnapshotAndReplace);
    }

    private void BeginClose()
    {
        if (!IsVisible || _closing)
        {
            return;
        }

        _closing = true;
        StopCountdown();
        var token = ++_animationToken;
        var easeIn = new CubicEase { EasingMode = EasingMode.EaseIn };

        var fade = new DoubleAnimation(0, OutFade) { EasingFunction = easeIn };
        fade.Completed += (_, _) =>
        {
            if (token != _animationToken)
            {
                return; // 已经被下一条提示打断，别把窗口藏掉
            }

            _closing = false;
            Hide();
            StopEqualizer();
        };

        TransformRoot.BeginAnimation(OpacityProperty, fade, HandoffBehavior.SnapshotAndReplace);
        CardShift.BeginAnimation(
            TranslateTransform.YProperty,
            new DoubleAnimation(10, OutMove) { EasingFunction = easeIn },
            HandoffBehavior.SnapshotAndReplace);
        var zoom = new DoubleAnimation(0.955, OutMove) { EasingFunction = easeIn };
        CardScale.BeginAnimation(ScaleTransform.ScaleXProperty, zoom, HandoffBehavior.SnapshotAndReplace);
        CardScale.BeginAnimation(ScaleTransform.ScaleYProperty, zoom, HandoffBehavior.SnapshotAndReplace);
    }

    /* ------------------------------------------------------------------ */
    /* 悬停 / 点击                                                          */
    /* ------------------------------------------------------------------ */

    private void OnCardMouseEnter(object sender, MouseEventArgs e)
    {
        _hovering = true;
        _countdownController?.Pause();
        TweenCardScale(1.012, 150);
        TweenBrush(_borderBrush, CoverTint.WithAlpha(_tint.Accent, 0x66), TimeSpan.FromMilliseconds(160));
    }

    private void OnCardMouseLeave(object sender, MouseEventArgs e)
    {
        _hovering = false;
        TweenCardScale(1.0, 180);
        TweenBrush(_borderBrush, DefaultBorder, TimeSpan.FromMilliseconds(180));
        if (IsVisible && !_closing)
        {
            StartCountdown(_stay);
        }
    }

    private void TweenCardScale(double scale, int milliseconds)
    {
        var anim = new DoubleAnimation(scale, TimeSpan.FromMilliseconds(milliseconds))
        {
            EasingFunction = new QuadraticEase { EasingMode = EasingMode.EaseOut },
        };
        CardScale.BeginAnimation(ScaleTransform.ScaleXProperty, anim, HandoffBehavior.SnapshotAndReplace);
        CardScale.BeginAnimation(ScaleTransform.ScaleYProperty, anim, HandoffBehavior.SnapshotAndReplace);
    }

    private void OnCardClick(object sender, MouseButtonEventArgs e)
    {
        // 点卡片任意位置 = 恢复主窗口；右上角 × 的点击被按钮自己吃掉，不会冒泡到这里。
        e.Handled = true;
        var action = ActivateRequested;
        Dismiss();
        if (action is null)
        {
            return;
        }

        // 让收场动画先起一帧，再恢复主窗口，画面不会在卡片还挂着的时候被抽走。
        Dispatcher.BeginInvoke(new Action(() =>
        {
            try
            {
                action();
            }
            catch (Exception exception)
            {
                HostLog.Warn($"tray.toast action failed: {exception.GetType().Name}: {exception.Message}");
            }
        }), DispatcherPriority.Background);
    }

    private void OnCloseClick(object sender, RoutedEventArgs e)
    {
        e.Handled = true;
        Dismiss();
    }

    protected override void OnSourceInitialized(EventArgs e)
    {
        base.OnSourceInitialized(e);

        // 工具窗口 + 不激活：不占 Alt+Tab、不抢正在打字的窗口的焦点；
        // 鼠标点击消息照常送到窗口，卡片和 × 仍然能点（和系统音频 OSD 的非交互约定一致）。
        var handle = new WindowInteropHelper(this).Handle;
        var style = NativeMethods.GetWindowLong(handle, GwlExStyle);
        NativeMethods.SetWindowLong(handle, GwlExStyle, style | WsExToolWindow | WsExNoActivate);
    }
}
