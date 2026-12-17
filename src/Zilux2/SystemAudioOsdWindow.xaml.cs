using System.Diagnostics;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Interop;
using System.Windows.Media;
using System.Windows.Media.Animation;
using System.Windows.Shapes;
using System.Windows.Threading;
using Zilux2.Audio;
using Zilux2.Interop;
using Zilux2.Settings;

namespace Zilux2;

/// <summary>
/// 桌面顶部的 Acrylic 胶囊：设备切换、应用音量、系统音量、歌曲卡与逐应用混音。
/// 各提示共享播放、音量、混音与输出面板。
/// 交互态只取消 WS_EX_TRANSPARENT，始终保留 WS_EX_NOACTIVATE，不抢当前窗口焦点。
/// </summary>
public partial class SystemAudioOsdWindow : Window
{
    private const int GwlExStyle = -20;
    private const int WsExTransparent = 0x20;
    private const int WsExNoActivate = 0x08000000;
    private const int WsExToolWindow = 0x00000080;

    private const int ShrinkMs = 455;
    // 取景帧已缩小柔化成缓存，重拍只负责跟上桌面缓慢变化，低频刷新即可，把 CPU 留给前景动画。
    private const int AcrylicRefreshMs = 200;

    private const double CollapsedWidth = 188;
    private const double SystemVolumeWidth = 232;
    private const double MinExpandedWidth = 300;
    private const double MaxExpandedWidth = 900;
    private const double CollapsedHeight = 46;
    private const double TrackCompactWidth = 312;
    private const double TrackExpandedWidth = 392;
    private const double TrackExpandedHeight = 212;
    private const double MaxCardHeight = 228;
    private const double MixerKnobSize = 10;
    private const int MixerVolumeCommitMs = 50;
    private const double MinPillWidth = CollapsedHeight * 3;
    private static double ShortPillWidth(double width) => Math.Max(MinPillWidth, width * .62);

    private const string PlayGlyph = "M6,3.5 L19,12 L6,20.5 Z";
    private const string PauseGlyph = "M6,4 H10 V20 H6 Z M15,4 H19 V20 H15 Z";
    private const string SpeakerGlyph =
        "M2,4.2 L4.6,4.2 L8.4,1.6 L8.4,10.4 L4.6,7.8 L2,7.8 Z M10.2,4.1 A3.4,3.4 0 0 1 10.2,7.9";
    private const string HeadphoneGlyph =
        "M2.2,8.1 L2.2,6.3 A3.8,3.8 0 0 1 9.8,6.3 L9.8,8.1 M1.1,7.4 H3.3 V10.6 H1.1 Z M8.7,7.4 H10.9 V10.6 H8.7 Z";
    private const string TvGlyph =
        "M1.6,2.6 H10.4 V8.2 H1.6 Z M4.2,10.6 H7.8";
    private const string UsbGlyph =
        "M6,1.4 V10.6 M4.2,3.2 H7.8 M3,10.6 H9 M3,10.6 V8.6 M9,10.6 V8.6";

    /// <summary>歌曲卡点击上一首/下一首/播放暂停时发出；宿主转发给 WebView 播放命令。</summary>
    internal event Action<string>? PlaybackCommandRequested;
    /// <summary>拖动进度后发出，参数为 0..1 的曲目进度。</summary>
    internal event Action<double>? SeekRequested;
    internal event Action? OpenMainRequested;
    internal event Action? MixerOpened;

    private readonly ScaleTransform[] _spectrumScales;
    private readonly float[] _spectrumShown = [0, 0, 0, 0, 0];
    private readonly List<MixerRowState> _mixerRows = [];
    private OsdSpectrumMonitor? _spectrumMonitor;
    private DispatcherTimer? _phaseTimer;
    private DispatcherTimer? _dismissTimer;
    private DispatcherTimer? _collapseTimer;
    private DispatcherTimer? _acrylicTimer;
    private double _expandedWidth = 452;
    private double _transitionFromWidth = MinPillWidth;
    private double _transitionFromHeight = CollapsedHeight;
    private bool _volumeMode;
    private bool _systemVolumeMode;
    private bool _trackMode;
    private bool _mixerMode;
    private MixerRowState? _mixerDragRow;
    private long _mixerDragLastCommitTick;
    private bool _isTrackHovered;
    private bool _seekDragging;
    private long _generation;
    private bool _hiding;
    private IntPtr _hwnd;
    private int _baseExStyle;
    private bool _acrylicExcluded;
    private bool _grainReady;
    private bool _acrylicCaptureInFlight;
    private bool _acrylicCaptureFailureLogged;
    private long _acrylicQuietUntil;
    private bool _closed;
    private bool _hasAcrylicFrame;
    private Rect _acrylicFrameInWindowDip;
    private OsdSettings _settings = new();
    private bool _fullscreenSuppressed;
    private bool _spectrumUnavailable;

    private string _trackTitle = "";
    private string _trackArtistName = "未知艺术家";
    private string _trackLyric = "";
    private bool _trackPlaying;
    private bool _trackTransitioning;
    private double _trackPositionMs;
    private double _trackDurationMs;
    private double _trackFraction;
    private string _trackTitleScrollKey = "";
    private static readonly Geometry PlayIcon = Geometry.Parse(PlayGlyph);
    private static readonly Geometry PauseIcon = Geometry.Parse(PauseGlyph);
    private static readonly Geometry SoundIcon = Geometry.Parse(SpeakerGlyph +
        " M12,2 A5.4,5.4 0 0 1 12,10");
    private static readonly Geometry MutedIcon = Geometry.Parse(
        "M2,4.2 L4.6,4.2 L8.4,1.6 L8.4,10.4 L4.6,7.8 L2,7.8 Z M10.5,4 L14.5,8 M14.5,4 L10.5,8");
    private Rect _workArea = SystemParameters.WorkArea;
    private CancellationTokenSource? _coverCts;
    private string? _coverUrl;

    private sealed class MixerRowState
    {
        public required string Key { get; init; }
        public required string Name { get; init; }
        public required Border Row { get; init; }
        public required Grid Slider { get; init; }
        public required Border VolumeFill { get; init; }
        public required Border Thumb { get; init; }
        public required TextBlock Value { get; init; }
        public float Volume { get; set; }
        public bool Muted { get; set; }
        public bool Dragging { get; set; }
        public float? PreviewVolume { get; set; }
        public bool FailureLogged { get; set; }
    }

    private static string GlyphFor(string? name)
    {
        var value = (name ?? string.Empty).ToLowerInvariant();
        if (value.Contains("headphone") || value.Contains("headset") || value.Contains("earphone") ||
            value.Contains("耳机") || value.Contains("蓝牙") || value.Contains("bluetooth") ||
            value.Contains("airpod") || value.Contains("buds"))
        {
            return HeadphoneGlyph;
        }

        if (value.Contains("hdmi") || value.Contains(" tv") || value.Contains("电视") ||
            value.Contains("display") || value.Contains("显示器") || value.Contains("monitor"))
        {
            return TvGlyph;
        }

        if (value.Contains("usb") || value.Contains("dac") || value.Contains("声卡"))
        {
            return UsbGlyph;
        }

        return SpeakerGlyph;
    }

    public SystemAudioOsdWindow()
    {
        InitializeComponent();
        // 固定透明窗口与取景范围，伸缩只更新圆角裁剪，不重建分层窗口表面。
        Stage.Height = MaxCardHeight;
        Stage.Width = Width - 20;
        Height = MaxCardHeight + 20;
        ApplyGlass(true, false);
        _pages = [new(TrackRow), new(VolumePanel), new(MixerPanel), new(OutputPanel)];
        _spectrumScales = [SpectrumScale0, SpectrumScale1, SpectrumScale2, SpectrumScale3, SpectrumScale4];
        MasterSlider.PreviewMouseWheel += (_, e) =>
        {
            if (MasterSlider.IsEnabled && _panel == IslandPanel.Volume)
            {
                MasterSlider.Value = Math.Clamp(MasterSlider.Value + Math.Sign(e.Delta) * 2, 0, 100);
                e.Handled = true;
            }
        };
        MasterSlider.LostMouseCapture += (_, _) =>
        {
            if (!Stage.IsMouseOver && HasPanel) ScheduleCollapse(150);
        };
        SeekSurface.MouseEnter += (_, _) => ScaleThumb(1.28);
        SeekSurface.MouseLeave += (_, _) => ScaleThumb(_seekDragging ? 1.48 : 1);
        SeekSurface.LostMouseCapture += (_, _) =>
        {
            _seekDragging = false;
            ScaleThumb(SeekSurface.IsMouseOver ? 1.28 : 1);
            if (!Stage.IsMouseOver && _trackMode && !_hiding)
            {
                ScheduleCollapse(180);
            }
        };
        Stage.MouseEnter += OnStageMouseEnter;
        Stage.MouseLeave += OnStageMouseLeave;
        Stage.MouseLeftButtonUp += OnStageMouseLeftButtonUp;
        SeekSurface.SizeChanged += (_, _) => UpdateTrackVisuals();
        TrackTitleViewport.SizeChanged += (_, _) => UpdateTitleScroll();
        SourceInitialized += (_, _) =>
        {
            ApplyWindowChrome();
            EnableAcrylicGlass();
        };
        Closed += (_, _) =>
        {
            _closed = true;
            StopMotion();
            _surfaceSettled = null;
            _generation++;
            StopTitleScroll();
            StopTimers();
            _collapseTimer?.Stop();
            _collapseTimer = null;
            StopSpectrumMonitor();
            _coverCts?.Cancel();
            _coverCts?.Dispose();
        };
    }

    internal bool IsSystemVolumeShown => IsVisible && !_hiding && _volumeMode && _systemVolumeMode;
    internal bool IsMixerShown => IsVisible && !_hiding && _mixerMode;
    internal bool IsTrackShown => IsVisible && !_hiding && _trackMode;
    private bool CanPresent => _settings.Enabled && !_fullscreenSuppressed;

    /// <summary>应用“设置 → 桌面胶囊”的即时配置；总开关关闭时立刻收起当前卡片。</summary>
    internal void ApplySettings(OsdSettings settings)
    {
        if (!Dispatcher.CheckAccess())
        {
            Dispatcher.BeginInvoke(new Action(() => ApplySettings(settings)));
            return;
        }

        var previousHoldMs = _settings.HoldMs;
        var previousHover = _settings.HoverControls;
        var previousShowInScreenshots = _settings.ShowInScreenshots;
        _settings = (settings ?? new OsdSettings()).Clone();
        _settings.HoldMs = Math.Clamp(_settings.HoldMs, 1500, 6000);
        if (previousShowInScreenshots != _settings.ShowInScreenshots)
        {
            ApplyCaptureVisibility();
        }

        if (!_settings.Enabled)
        {
            if (IsVisible && !_hiding)
            {
                Dismiss();
            }

            return;
        }

        if (previousHover && !_settings.HoverControls && _isTrackHovered && _trackMode)
        {
            SetTrackHover(false);
            RestartDismissTimer(TrackHoldMs, _generation);
        }

        if (_trackMode)
        {
            UpdateTrackTextLayout();
            UpdateTrackVisuals();
            UpdateSpectrumMonitoring();
        }

        // 滑块调整停留时长时，当前未悬停的卡片也立即按新时长计时。
        if (_settings.HoldMs != previousHoldMs && IsVisible && !_hiding &&
            ((_trackMode && !_isTrackHovered) || (_volumeMode && _systemVolumeMode)))
        {
            RestartDismissTimer(_trackMode && _trackTransitioning ? 30000 : TrackHoldMs, _generation);
        }
    }

    /// <summary>进入全屏应用时收起并禁止新的卡片；退出全屏后由下一条事件自然恢复。</summary>
    internal void SetFullscreenSuppressed(bool suppressed)
    {
        if (!Dispatcher.CheckAccess())
        {
            Dispatcher.BeginInvoke(new Action(() => SetFullscreenSuppressed(suppressed)));
            return;
        }

        _fullscreenSuppressed = suppressed;
        if (suppressed && IsVisible && !_hiding)
        {
            Dismiss();
        }
    }

    private int TrackHoldMs => Math.Clamp(_settings.HoldMs, 1500, 6000);
    private int TrackHoverHoldMs => Math.Max(4500, TrackHoldMs * 16 / 10);

    internal void ShowTransition(SystemAudioOutputDevice? from, SystemAudioOutputDevice to)
    {
        if (!Dispatcher.CheckAccess())
        {
            Dispatcher.BeginInvoke(new Action(() => ShowTransition(from, to)));
            return;
        }

        if (to is null || string.IsNullOrWhiteSpace(to.Name))
        {
            return;
        }

        if (!CanPresent)
        {
            return;
        }

        if (from is not null && string.Equals(from.Id, to.Id, StringComparison.Ordinal))
        {
            return;
        }

        if (HasPanel)
        {
            if (_panel == IslandPanel.Output) RefreshDevices();
            if (_panel == IslandPanel.Volume) RefreshVolume();
            return;
        }
        var wasVisible = PrepareMode();
        var generation = _generation;
        ShowDeviceChange(from, to, generation, wasVisible);
    }

    internal void ShowVolume(int percent, bool muted) => ShowVolumeHud(percent, muted, false);

    internal void ShowSystemVolume(int percent, bool muted) => ShowVolumeHud(percent, muted, true);

    private void ShowVolumeHud(int percent, bool muted, bool system)
    {
        if (!Dispatcher.CheckAccess())
        {
            Dispatcher.BeginInvoke(new Action(() => ShowVolumeHud(percent, muted, system)));
            return;
        }

        if (!CanPresent) return;
        var value = Math.Clamp(percent, 0, 100);
        var width = system ? SystemVolumeWidth : CollapsedWidth;
        var hold = system ? TrackHoldMs : 1300;
        if (!system)
        {
            _reportedAppVolume = value;
            _appMuted = muted;
        }
        if (HasPanel)
        {
            if (_panel == IslandPanel.Volume)
            {
                if (system) RefreshVolume();
                else RefreshAppVolume();
            }
            return;
        }
        var updating = _volumeMode && _systemVolumeMode == system && !_hiding && IsVisible;
        var wasVisible = updating || PrepareMode();
        _volumeMode = true;
        _systemVolumeMode = system;
        PillRow.Opacity = 1;
        PillLabel.Text = system ? "系统音量" : "应用音量";
        PillStatus.Width = 44;
        PillStatus.Text = muted ? "静音" : value + "%";
        VolumeIcon.Data = muted || value == 0 ? MutedIcon : SoundIcon;
        ProgressTrack.Opacity = muted ? .35 : 1;
        var target = (width - 68) * value / 100.0;
        var from = ProgressFill.Width;
        ProgressFill.BeginAnimation(WidthProperty, null);
        ProgressFill.Width = target;
        if (updating)
        {
            if (SystemParameters.ClientAreaAnimation)
            {
                // 端点不能越界，尤其 0% 不能让 Width 出现负值。
                var room = Math.Min(target, width - 68 - target);
                ProgressFill.BeginAnimation(WidthProperty, room > 2
                    ? SpringTo(from, target, 185, 1.5)
                    : EaseTo(from, target, 115));
            }
            RestartDismissTimer(hold, _generation);
            return;
        }

        Stage.Cursor = Cursors.Hand;
        Shell.ToolTip = system ? "点击打开应用混音" : "点击打开音量控制";
        Present(wasVisible, width, CollapsedHeight, hold);
        SetInteractive(true);
    }

    /// <summary>后台切歌卡：封面、三段信息（标题/歌手/当前歌词）、真实频谱与时间。</summary>
    internal void ShowTrack(string title, string artist, bool playing, string? coverUrl = null, bool transitioning = false,
        double positionMs = 0, double durationMs = 0, string? lyric = null)
    {
        if (!Dispatcher.CheckAccess())
        {
            Dispatcher.BeginInvoke(new Action(() => ShowTrack(title, artist, playing, coverUrl, transitioning, positionMs, durationMs, lyric)));
            return;
        }

        if (!CanPresent)
        {
            return;
        }

        if (!_selectingPlayback && HasPanel && _panel != IslandPanel.Playback) return;

        // 换曲只替换媒体信息，保留悬停、控制区、频谱采样与正在进行的形变。
        if (_trackMode && !_hiding && IsVisible)
        {
            var changed = _trackTitle != title || _coverUrl != coverUrl;
            var resetHold = changed || transitioning != _trackTransitioning;
            if (changed) CancelSeek();
            ApplyTrackInfo(title, artist, playing, transitioning, positionMs, durationMs, lyric);
            if (changed)
            {
                TrackCoverText.Text = FirstGlyph(_trackTitle);
                TrackTitle.ToolTip = _trackTitle;
                Reveal(TrackInfo, 0, 205);
                Reveal(TrackCover, 0, 215);
            }
            LoadCover(coverUrl);
            UpdateTrackVisuals();
            UpdateSpectrumMonitoring();
            if (resetHold)
            {
                RestartDismissTimer(transitioning ? 30000 : _isTrackHovered ? TrackHoverHoldMs : TrackHoldMs, _generation);
            }
            return;
        }

        var wasVisible = PrepareMode();
        _volumeMode = false;
        _systemVolumeMode = false;
        _mixerMode = false;
        _trackMode = true;
        _isTrackHovered = false;
        _spectrumUnavailable = false;
        Stage.Cursor = Cursors.Arrow;
        PillRow.ToolTip = null;
        if (_pageDirection == 0)
        {
            _expandedWidth = TrackCompactWidth;
            ContentLayer.Width = TrackExpandedWidth;
            ContentLayer.Height = CollapsedHeight;
            TrackRow.IsHitTestVisible = true;
            TrackRow.Opacity = 1;
        }
        ApplyTrackInfo(title, artist, playing, transitioning, positionMs, durationMs, lyric);
        TrackCoverText.Text = FirstGlyph(_trackTitle);
        TrackTitle.ToolTip = _trackTitle;
        LoadCover(coverUrl);
        UpdateTrackVisuals();
        UpdateSpectrumMonitoring();

        if (_selectingPlayback)
        {
            _isTrackHovered = true;
            LayoutTrack(Shell.Height);
            PresentPanel(IslandPanel.Playback, wasVisible);
        }
        else
        {
            Present(wasVisible, TrackCompactWidth, CollapsedHeight, transitioning ? 30000 : TrackHoldMs);
            if (Stage.IsMouseOver) SetTrackHover(true);
        }
        SetInteractive(true);
    }

    private void ApplyTrackInfo(string title, string artist, bool playing, bool transitioning,
        double positionMs, double durationMs, string? lyric)
    {
        _trackTitle = string.IsNullOrWhiteSpace(title) ? "未命名" : title;
        TrackTitle.Text = _trackTitle;
        _trackArtistName = string.IsNullOrWhiteSpace(artist) ? "未知艺术家" : artist;
        _trackPlaying = playing;
        _trackTransitioning = transitioning;
        if (!_seekDragging)
        {
            _trackPositionMs = Math.Max(0, positionMs);
            _trackDurationMs = Math.Max(0, durationMs);
            _trackFraction = _trackDurationMs > 0 ? Math.Clamp(_trackPositionMs / _trackDurationMs, 0, 1) : 0;
        }
        _trackLyric = lyric ?? "";
        UpdateTrackTextLayout();
    }

    internal void UpdateTrackLyric(string? lyric)
    {
        if (!Dispatcher.CheckAccess())
        {
            Dispatcher.BeginInvoke(new Action(() => UpdateTrackLyric(lyric)));
            return;
        }

        _trackLyric = lyric ?? "";
        if (_trackMode)
        {
            UpdateTrackTextLayout();
        }
    }

    /// <summary>歌词推进时可以只更新进度，不重启谱分析或收起计时。</summary>
    internal void UpdateTrackPosition(double positionMs, double durationMs, bool playing, bool transitioning)
    {
        if (!Dispatcher.CheckAccess())
        {
            Dispatcher.BeginInvoke(new Action(() => UpdateTrackPosition(positionMs, durationMs, playing, transitioning)));
            return;
        }

        if (!_trackMode || !IsVisible || _hiding)
        {
            return;
        }

        var wasTransitioning = _trackTransitioning;
        var wasPlaying = _trackPlaying;
        _trackPlaying = playing;
        _trackTransitioning = transitioning;
        if (!_seekDragging)
        {
            _trackPositionMs = Math.Max(0, positionMs);
            _trackDurationMs = Math.Max(0, durationMs);
            _trackFraction = _trackDurationMs > 0 ? Math.Clamp(_trackPositionMs / _trackDurationMs, 0, 1) : 0;
        }

        if (wasTransitioning && !transitioning)
        {
            RestartDismissTimer(_isTrackHovered ? TrackHoverHoldMs : TrackHoldMs, _generation);
        }
        else if (wasPlaying != playing)
        {
            UpdateSpectrumMonitoring();
        }

        UpdateTrackVisuals();
    }

    /// <summary>兼容旧的调用点：按 0..1 进度更新。</summary>
    internal void UpdatePlayback(bool playing, bool transitioning, double progress = 0, double remainingMs = 0)
    {
        if (!Dispatcher.CheckAccess())
        {
            Dispatcher.BeginInvoke(new Action(() => UpdatePlayback(playing, transitioning, progress, remainingMs)));
            return;
        }

        if (!_trackMode || !IsVisible || _hiding)
        {
            return;
        }

        var wasTransitioning = _trackTransitioning;
        var wasPlaying = _trackPlaying;
        _trackPlaying = playing;
        _trackTransitioning = transitioning;
        if (!_seekDragging)
        {
            _trackFraction = Math.Clamp(progress, 0, 1);
            _trackPositionMs = _trackDurationMs > 0 ? _trackDurationMs * _trackFraction : _trackPositionMs;
        }

        if (wasTransitioning && !transitioning)
        {
            RestartDismissTimer(_isTrackHovered ? TrackHoverHoldMs : TrackHoldMs, _generation);
        }
        else if (wasPlaying != playing)
        {
            UpdateSpectrumMonitoring();
        }

        UpdateTrackVisuals();
    }

    internal void ConfirmTransition()
    {
        if (!Dispatcher.CheckAccess())
        {
            Dispatcher.BeginInvoke(new Action(ConfirmTransition));
            return;
        }

        if (!IsVisible || _hiding || !_trackMode)
        {
            return;
        }

        _trackTransitioning = false;
        UpdateTrackVisuals();
        RestartDismissTimer(_isTrackHovered ? TrackHoverHoldMs : TrackHoldMs, _generation);
    }

    private void UpdateTrackVisuals()
    {
        if (!_trackMode)
        {
            return;
        }

        TrackTime.Text = FormatTime(_trackPositionMs);
        TrackDuration.Text = FormatTime(_trackDurationMs);
        TrackStatus.Text = !_trackPlaying ? "已暂停" : _trackTransitioning ? "过渡中" : TrackTime.Text;
        TrackCoverImage.Opacity = _trackPlaying ? 1 : .75;
        var icon = _trackPlaying ? PauseIcon : PlayIcon;
        if (PlayPauseGlyph.Data != icon)
        {
            PlayPauseGlyph.Data = icon;
            // 播放三角的视觉重心偏左，暂停双杠保持几何居中。
            PlayPauseGlyph.Margin = _trackPlaying ? new Thickness(0) : new Thickness(2, 0, 0, 0);
            ScaleElement(PlayPauseGlyph, 1, .68);
            PlayPauseButton.ToolTip = _trackPlaying ? "暂停" : "播放";
            Reveal(PlayPauseGlyph, 0, 135);
        }
        UpdateTitleScroll();
        var fraction = Math.Clamp(_trackFraction, 0, 1);
        MiniFill.Width = MiniRail.Width * fraction;
        var seekWidth = SeekSurface.ActualWidth;
        SeekFill.Width = seekWidth * fraction;
        SeekThumb.Margin = new Thickness(SeekFill.Width - SeekThumb.Width / 2, 0, 0, 0);
        SeekSurface.Opacity = _trackDurationMs > 0 ? 1 : .45;
    }

    private void UpdateTrackTextLayout()
    {
        if (!_trackMode) return;
        var lyric = _settings.ShowLyrics ? _trackLyric.Trim() : "";
        TrackArtist.Text = _trackArtistName;
        if (TrackLyric.Text != lyric)
        {
            TrackLyric.Text = CompactLyric.Text = lyric;
            TrackLyric.ToolTip = CompactLyric.ToolTip = lyric.Length > 0 ? lyric : null;
            if (lyric.Length > 0 && SystemParameters.ClientAreaAnimation)
            {
                foreach (var line in new[] { TrackLyric, CompactLyric })
                {
                    var shift = new TranslateTransform();
                    line.RenderTransform = shift;
                    shift.BeginAnimation(TranslateTransform.YProperty, SpringTo(5, 0, 305));
                }
            }
        }
        LayoutTrack(Shell.Height);
    }

    private static double Blend(double value, double start, double end)
    {
        var t = Math.Clamp((value - start) / (end - start), 0, 1);
        return t * t * (3 - 2 * t);
    }

    // 用同一帧的壳高度驱动所有子层；反向中断时没有需要取消的延迟时钟。
    private void LayoutTrack(double height)
    {
        var t = Math.Clamp((height - CollapsedHeight) / (TrackExpandedHeight - CollapsedHeight), 0, 1.09);
        var hasLyric = TrackLyric.Text.Length > 0;
        // 顶栏共用同一条中心线，紧凑态 y=23，展开后 y=42。
        var center = 23 + 19 * t;
        ArtScale.ScaleX = ArtScale.ScaleY = (34 + 18 * t) / 52;
        ArtShift.X = 22 * (1 - t);
        ArtShift.Y = center - 26;
        InfoShift.X = 75 - 11 * t;
        var scale = 1 + .10 * t;
        InfoScale.ScaleX = InfoScale.ScaleY = scale;
        InfoShift.Y = center - scale * (16.5 + (hasLyric ? 8 * t : 0)) - 2.5 * (1 - t);
        SignalShift.X = 272 + 34 * t;
        SignalShift.Y = center - (SpectrumPanel.Visibility == Visibility.Visible ? 18 : 8);
        MiniRail.Opacity = 1 - Blend(t, 0, .25);
        var detail = Blend(t, .18, .53);
        TrackArtist.Opacity = hasLyric ? detail : 1;
        CompactLyric.Opacity = 1 - detail;
        TrackLyric.Opacity = detail;
        TrackControls.Opacity = Blend(t, .42, .92);
        TrackControlsShift.Y = -42 * (1 - t);
        TrackControls.IsHitTestVisible = _isTrackHovered && !_hiding && t > .86;
    }

    /// <summary>超长标题无缝跑马灯：视口裁剪，两份相同文字首尾相接；短标题保持静止省略。</summary>
    private void UpdateTitleScroll()
    {
        if (!_trackMode)
        {
            return;
        }

        var available = TrackTitleViewport.ActualWidth;
        var key = _trackTitle + "\u001f" + available.ToString("F1", System.Globalization.CultureInfo.InvariantCulture);
        if (key == _trackTitleScrollKey)
        {
            return;
        }

        _trackTitleScrollKey = key;
        TrackTitleShift.BeginAnimation(TranslateTransform.XProperty, null);
        TrackTitleShift.X = 0;
        TrackTitleRepeat.Visibility = Visibility.Collapsed;
        TrackTitle.Text = _trackTitle;
        TrackTitleRepeat.Text = _trackTitle;
        if (available <= 1)
        {
            return;
        }

        TrackTitle.Measure(new Size(double.PositiveInfinity, double.PositiveInfinity));
        var textWidth = TrackTitle.DesiredSize.Width;
        if (textWidth <= available - 1 || !SystemParameters.ClientAreaAnimation)
        {
            return;
        }

        const double gap = 32;
        Canvas.SetLeft(TrackTitleRepeat, textWidth + gap);
        TrackTitleRepeat.Visibility = Visibility.Visible;
        var cycle = textWidth + gap;
        var animation = new DoubleAnimation(0, -cycle, TimeSpan.FromSeconds(Math.Max(4.0, cycle / 36.0)))
        {
            RepeatBehavior = RepeatBehavior.Forever,
        };
        TrackTitleShift.BeginAnimation(TranslateTransform.XProperty, animation);
    }

    private void StopTitleScroll()
    {
        TrackTitleShift.BeginAnimation(TranslateTransform.XProperty, null);
        TrackTitleShift.X = 0;
        TrackTitleRepeat.Visibility = Visibility.Collapsed;
        _trackTitleScrollKey = "";
    }

    private static string FormatTime(double milliseconds)
    {
        var time = TimeSpan.FromMilliseconds(Math.Max(0, milliseconds));
        return time.TotalHours >= 1
            ? $"{(int)time.TotalHours}:{time.Minutes:00}:{time.Seconds:00}"
            : $"{(int)time.TotalMinutes}:{time.Seconds:00}";
    }

    private void UpdateSpectrumMonitoring()
    {
        var visible = _settings.ShowSpectrum && !_spectrumUnavailable;
        SpectrumPanel.Visibility = visible ? Visibility.Visible : Visibility.Collapsed;
        if (_trackMode) LayoutTrack(Shell.Height);
        if (visible && _trackMode && _trackPlaying && IsVisible && !_hiding)
        {
            if (_spectrumMonitor is null)
            {
                var monitor = new OsdSpectrumMonitor();
                // 每次启用都是独立捕获实例；停止后旧线程的尾帧仍可能到达，必须按实例丢弃。
                monitor.Updated += bars => Dispatcher.BeginInvoke(new Action(() => OnSpectrumUpdated(monitor, bars)));
                monitor.Unavailable += () => Dispatcher.BeginInvoke(new Action(() => OnSpectrumUnavailable(monitor)));
                _spectrumMonitor = monitor;
                monitor.Start();
            }
        }
        else
        {
            StopSpectrumMonitor();
            Array.Clear(_spectrumShown);
            UpdateSpectrumBars();
        }
    }

    private void StopSpectrumMonitor()
    {
        var monitor = _spectrumMonitor;
        _spectrumMonitor = null;
        monitor?.Dispose();
    }

    private void OnSpectrumUpdated(OsdSpectrumMonitor source, float[] bars)
    {
        if (_closed || !ReferenceEquals(_spectrumMonitor, source) || !_trackMode || _hiding || !_trackPlaying ||
            !IsVisible || !_settings.ShowSpectrum || _spectrumUnavailable)
        {
            return;
        }

        for (var i = 0; i < _spectrumShown.Length; i++)
        {
            var target = i < bars.Length ? Math.Clamp(bars[i], 0f, 1f) : 0f;
            _spectrumShown[i] = _spectrumShown[i] * 0.52f + target * 0.48f;
        }

        // 采样被限速到约 33～45fps；在两次采样间让 WPF 做短暂缓出插值，柱条仍按显示器刷新率平滑运动。
        UpdateSpectrumBars(animate: true);
    }

    private void OnSpectrumUnavailable(OsdSpectrumMonitor source)
    {
        if (_closed || !ReferenceEquals(_spectrumMonitor, source) || _spectrumUnavailable)
        {
            return;
        }

        // 环回捕获失败只隐藏装饰性频谱条，歌曲卡、进度和播放控制照常工作。
        _spectrumUnavailable = true;
        StopSpectrumMonitor();
        Array.Clear(_spectrumShown);
        SpectrumPanel.Visibility = Visibility.Collapsed;
        LayoutTrack(Shell.Height);
        UpdateSpectrumBars();
    }

    private void UpdateSpectrumBars(bool animate = false)
    {
        if (_spectrumScales is null)
        {
            return;
        }

        if (!_settings.ShowSpectrum || _spectrumUnavailable)
        {
            SpectrumPanel.Visibility = Visibility.Collapsed;
            return;
        }

        SpectrumPanel.Visibility = Visibility.Visible;
        for (var i = 0; i < _spectrumScales.Length; i++)
        {
            var value = _trackPlaying ? _spectrumShown[i] : 0f;
            var scale = 0.14 + Math.Clamp(value * 1.18, 0, 1) * 0.86;
            if (animate && SystemParameters.ClientAreaAnimation)
            {
                _spectrumScales[i].BeginAnimation(ScaleTransform.ScaleYProperty, new DoubleAnimation
                {
                    To = scale,
                    Duration = TimeSpan.FromMilliseconds(95),
                    EasingFunction = new QuadraticEase { EasingMode = EasingMode.EaseOut },
                    FillBehavior = FillBehavior.HoldEnd,
                });
            }
            else
            {
                _spectrumScales[i].BeginAnimation(ScaleTransform.ScaleYProperty, null);
                _spectrumScales[i].ScaleY = scale;
            }
        }
    }

    private bool _mixerReading;

    private void OpenMixer()
    {
        var wasVisible = PrepareMode();
        _mixerMode = true;
        PresentPanel(IslandPanel.Mixer, wasVisible);
        _ = RefreshMixerAsync();
        MixerOpened?.Invoke();
    }

    internal async Task RefreshMixerAsync()
    {
        if (_mixerReading || !IsMixerShown || _mixerDragRow is not null) return;
        _mixerReading = true;
        try
        {
            await ReadPanelAsync(IslandPanel.Mixer, () => AudioSessionMixerService.Snapshot(), UpdateMixerData);
        }
        finally
        {
            _mixerReading = false;
        }
    }

    private void UpdateMixerData(IReadOnlyList<OsdMixerSession> sessions)
    {
        var visible = sessions.Take(6).ToArray();
        // 行以应用 Key 为身份；电平/排序刷新期间不重建行，拖动中的捕获目标和滑杆实例保持不变。
        var sameSet = visible.Length == _mixerRows.Count;
        if (sameSet)
        {
            var existing = _mixerRows.Select(row => row.Key).ToHashSet(StringComparer.Ordinal);
            sameSet = visible.All(session => existing.Contains(session.Key));
        }

        // 拖动时连列表增删也延后到松手后的下一次快照，避免拆掉正在接收鼠标捕获的控件。
        if (!sameSet && _mixerDragRow is not null)
        {
            return;
        }

        if (!sameSet)
        {
            MixerRows.Children.Clear();
            _mixerRows.Clear();
            foreach (var session in visible)
            {
                MixerRows.Children.Add(CreateMixerRow(session));
            }
        }

        var rowsByKey = _mixerRows.ToDictionary(row => row.Key, StringComparer.Ordinal);
        foreach (var session in visible)
        {
            if (!rowsByKey.TryGetValue(session.Key, out var row))
            {
                continue;
            }

            if (ReferenceEquals(row, _mixerDragRow))
            {
                // 拖动是本地权威输入：后台快照里的旧百分比不能把圆钮拉回去。
                continue;
            }

            row.Volume = Math.Clamp(session.Volume, 0f, 1f);
            row.Muted = session.Muted;
            RefreshMixerRow(row);
        }

        MixerHeader.Visibility = visible.Length >= 6 ? Visibility.Collapsed : Visibility.Visible;
        MixerFooter.Visibility = visible.Length >= 4 ? Visibility.Collapsed : Visibility.Visible;
        MixerFooter.Text = sessions.Count == 0
            ? "当前没有正在播放音频的应用"
            : "拖动滑杆调节音量";
    }

    private Border CreateMixerRow(OsdMixerSession session)
    {
        var pct = new TextBlock
        {
            FontSize = 10,
            FontWeight = FontWeights.SemiBold,
            TextAlignment = TextAlignment.Right,
            VerticalAlignment = VerticalAlignment.Center,
            Margin = new Thickness(0, 0, 8, 0),
        };
        var fill = new Border
        {
            Height = 4,
            CornerRadius = new CornerRadius(2),
            HorizontalAlignment = HorizontalAlignment.Left,
            Margin = new Thickness(MixerKnobSize / 2, 0, 0, 0),
            VerticalAlignment = VerticalAlignment.Center,
            Width = 0,
            IsHitTestVisible = false,
        };
        var thumb = new Border
        {
            Width = MixerKnobSize,
            Height = MixerKnobSize,
            CornerRadius = new CornerRadius(MixerKnobSize / 2),
            BorderThickness = new Thickness(1.5),
            HorizontalAlignment = HorizontalAlignment.Left,
            VerticalAlignment = VerticalAlignment.Center,
            Margin = new Thickness(0),
            IsHitTestVisible = false,
        };
        var slider = new Grid
        {
            Height = 24,
            Background = Brushes.Transparent,
            Cursor = Cursors.SizeWE,
            VerticalAlignment = VerticalAlignment.Center,
            Margin = new Thickness(2, 0, 4, 0),
            ToolTip = "左右拖动调节音量",
        };
        slider.Children.Add(new Border
        {
            Height = 4,
            CornerRadius = new CornerRadius(2),
            Margin = new Thickness(MixerKnobSize / 2, 0, 0, 0),
            VerticalAlignment = VerticalAlignment.Center,
            IsHitTestVisible = false,
        });
        slider.Children.Add(fill);
        slider.Children.Add(thumb);

        var grid = new Grid();
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(118) });
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(46) });
        var name = new TextBlock
        {
            Text = session.Name,
            ToolTip = session.Name,
            FontSize = 11,
            FontWeight = FontWeights.Medium,
            TextTrimming = TextTrimming.CharacterEllipsis,
            VerticalAlignment = VerticalAlignment.Center,
            Margin = new Thickness(8, 0, 4, 0),
        };
        name.SetResourceReference(TextBlock.ForegroundProperty, "Ink");
        pct.SetResourceReference(TextBlock.ForegroundProperty, "Ink");
        fill.SetResourceReference(Border.BackgroundProperty, "BlueInk");
        thumb.SetResourceReference(Border.BackgroundProperty, "BlueInk");
        thumb.SetResourceReference(Border.BorderBrushProperty, "ThumbEdge");
        ((Border)slider.Children[0]).SetResourceReference(Border.BackgroundProperty, "Rail");
        Grid.SetColumn(name, 0);
        Grid.SetColumn(slider, 1);
        Grid.SetColumn(pct, 2);
        grid.Children.Add(name);
        grid.Children.Add(slider);
        grid.Children.Add(pct);

        var row = new Border
        {
            Height = 24,
            CornerRadius = (CornerRadius)FindResource("ControlRadius"),
            Background = new SolidColorBrush(Colors.Transparent),
            Cursor = Cursors.Hand,
            Child = grid,
            ToolTip = "拖动滑杆调音量 · 点击名称或百分比静音",
        };
        var state = new MixerRowState
        {
            Key = session.Key,
            Name = session.Name,
            Row = row,
            Slider = slider,
            VolumeFill = fill,
            Thumb = thumb,
            Value = pct,
            Volume = Math.Clamp(session.Volume, 0f, 1f),
            Muted = session.Muted,
        };
        // 用隧道路由并在按下时立即执行：即使后台会话列表马上变化，也不依赖同一控件收到抬起事件。
        row.MouseEnter += (_, _) =>
        {
            row.Background = new SolidColorBrush(((SolidColorBrush)FindResource("Ink")).Color) { Opacity = 0 };
            FadeHighlight(row.Background, .10);
        };
        row.MouseLeave += (_, _) => FadeHighlight(row.Background, 0);
        row.PreviewMouseWheel += (_, args) => OnMixerRowWheel(state, args);
        row.PreviewMouseLeftButtonDown += (_, args) => OnMixerRowClick(state, args);
        slider.PreviewMouseLeftButtonDown += (_, args) => OnMixerSliderDown(state, args);
        slider.PreviewMouseMove += (_, args) => OnMixerSliderMove(state, args);
        slider.PreviewMouseLeftButtonUp += (_, args) => OnMixerSliderUp(state, args);
        slider.LostMouseCapture += (_, _) => OnMixerSliderLostCapture(state);
        slider.SizeChanged += (_, _) => RefreshMixerRow(state);
        thumb.RenderTransformOrigin = new Point(.5, .5);
        thumb.RenderTransform = new ScaleTransform();
        slider.MouseEnter += (_, _) => ScaleElement(thumb, 1.28);
        slider.MouseLeave += (_, _) => ScaleElement(thumb, 1);
        _mixerRows.Add(state);
        return row;
    }

    private void RefreshMixerRow(MixerRowState row)
    {
        var shown = Math.Clamp(row.Dragging && row.PreviewVolume.HasValue ? row.PreviewVolume.Value : row.Volume, 0f, 1f);
        row.Value.Text = row.Muted ? "静音" : $"{Math.Round(shown * 100):0}%";
        // 圆钮中心在滑杆两端各内缩半个钮宽，钮永远不会伸出命中区域。
        var usable = Math.Max(0, row.Slider.ActualWidth - MixerKnobSize);
        var offset = usable * shown;
        row.VolumeFill.Width = offset;
        row.Thumb.Margin = new Thickness(offset, 0, 0, 0);
        row.VolumeFill.Opacity = row.Muted ? 0.32 : 1;
        row.Thumb.Opacity = row.Muted ? 0.58 : 1;
        row.Row.Opacity = row.Muted ? 0.72 : 1;
        row.Row.ToolTip = row.Muted
            ? "已静音 · 点击名称或百分比恢复 · 也可拖动滑杆"
            : $"音量 {Math.Round(shown * 100):0}% · 拖动圆钮调节，点击名称或百分比静音";
    }

    private static bool IsMixerSliderSource(MixerRowState row, object? source)
    {
        return source is DependencyObject element &&
               (ReferenceEquals(element, row.Slider) || row.Slider.IsAncestorOf(element));
    }

    private static float MixerVolumeAtX(MixerRowState row, double x)
    {
        var usable = Math.Max(1, row.Slider.ActualWidth - MixerKnobSize);
        return (float)(Math.Clamp((x - MixerKnobSize / 2) / usable, 0, 1));
    }

    private void OnMixerSliderDown(MixerRowState row, MouseButtonEventArgs e)
    {
        if (_mixerDragRow is not null && !ReferenceEquals(_mixerDragRow, row))
        {
            EndMixerSliderDrag(_mixerDragRow, true, true);
        }

        e.Handled = true;
        _panelRevision++;
        _mixerDragRow = row;
        row.Dragging = true;
        row.FailureLogged = false;
        row.PreviewVolume = row.Muted ? MixerVolumeAtX(row, e.GetPosition(row.Slider).X) : row.Volume;
        if (row.Muted)
        {
            // 在静音行按下先不跳位置：真正开始移动时才给出新的音量预览。
            RefreshMixerRow(row);
        }
        else
        {
            row.PreviewVolume = MixerVolumeAtX(row, e.GetPosition(row.Slider).X);
            RefreshMixerRow(row);
            CommitMixerDragVolume(row, false);
        }

        row.Slider.CaptureMouse();
        CancelCollapseTimer();
        RestartDismissTimer(5000, _generation);
        _mixerDragLastCommitTick = Environment.TickCount64;
    }

    private void OnMixerSliderMove(MixerRowState row, MouseEventArgs e)
    {
        if (!ReferenceEquals(_mixerDragRow, row))
        {
            return;
        }

        e.Handled = true;
        row.PreviewVolume = MixerVolumeAtX(row, e.GetPosition(row.Slider).X);
        RefreshMixerRow(row);
        var now = Environment.TickCount64;
        if (now - _mixerDragLastCommitTick >= MixerVolumeCommitMs)
        {
            _mixerDragLastCommitTick = now;
            CommitMixerDragVolume(row, false);
        }
    }

    private void OnMixerSliderUp(MixerRowState row, MouseButtonEventArgs e)
    {
        if (!ReferenceEquals(_mixerDragRow, row))
        {
            return;
        }

        e.Handled = true;
        row.PreviewVolume = MixerVolumeAtX(row, e.GetPosition(row.Slider).X);
        RefreshMixerRow(row);
        EndMixerSliderDrag(row, true, true);
    }

    private void OnMixerSliderLostCapture(MixerRowState row)
    {
        if (!ReferenceEquals(_mixerDragRow, row))
        {
            return;
        }

        // 弹窗、锁屏或窗口停用都可能夺走捕获：先把用户最后看到/拖到的值真正提交。
        EndMixerSliderDrag(row, true, false);
    }

    private bool CommitMixerDragVolume(MixerRowState row, bool logFinal)
    {
        var volume = Math.Clamp(row.PreviewVolume ?? row.Volume, 0f, 1f);
        var changed = Math.Abs(volume - row.Volume) >= 0.0005f;
        try
        {
            var ok = true;
            if (changed)
            {
                if (AudioSessionMixerService.SetVolume(row.Key, volume))
                {
                    row.Volume = volume;
                }
                else
                {
                    ok = false;
                }
            }

            if (ok && volume > 0 && row.Muted)
            {
                if (AudioSessionMixerService.SetMute(row.Key, false))
                {
                    row.Muted = false;
                }
                else
                {
                    ok = false;
                }
            }

            if (!ok)
            {
                if (!row.FailureLogged)
                {
                    row.FailureLogged = true;
                    HostLog.Warn($"[osd] mixer slider rejected app={row.Name} volume={volume:F2}");
                }
                RefreshMixerRow(row);
                return false;
            }

            row.FailureLogged = false;
            RefreshMixerRow(row);
            if (logFinal)
            {
                HostLog.Info($"[osd] mixer slider app={row.Name} volume={row.Volume:F2} muted={row.Muted}");
            }
            return true;
        }
        catch (Exception ex)
        {
            if (!row.FailureLogged)
            {
                row.FailureLogged = true;
                HostLog.Warn($"[osd] mixer slider failed app={row.Name}: {ex.GetType().Name}: {ex.Message}");
            }
            RefreshMixerRow(row);
            return false;
        }
    }

    private void EndMixerSliderDrag(MixerRowState row, bool commit, bool releaseCapture)
    {
        if (!ReferenceEquals(_mixerDragRow, row))
        {
            return;
        }

        if (commit)
        {
            CommitMixerDragVolume(row, true);
        }

        // 先清身份再 Release：LostMouseCapture 会同步回调，不能让它二次提交。
        _mixerDragRow = null;
        row.Dragging = false;
        row.PreviewVolume = null;
        if (releaseCapture && row.Slider.IsMouseCaptured)
        {
            row.Slider.ReleaseMouseCapture();
        }
        RefreshMixerRow(row);
        if (_mixerMode && !_hiding && IsVisible)
        {
            RestartDismissTimer(IsMouseOver ? 5000 : 1500, _generation);
        }
    }

    private void OnMixerRowClick(MixerRowState row, MouseButtonEventArgs e)
    {
        if (IsMixerSliderSource(row, e.OriginalSource))
        {
            return;
        }

        e.Handled = true;
        _panelRevision++;
        var nextMuted = !row.Muted;
        try
        {
            // 会话可能刚好退出；只有系统真正接受修改才更新数值，失败时保留原状态。
            if (AudioSessionMixerService.SetMute(row.Key, nextMuted))
            {
                row.Muted = nextMuted;
                HostLog.Info($"[osd] mixer mute app={row.Name} muted={nextMuted}");
            }
            else
            {
                HostLog.Warn($"[osd] mixer mute rejected app={row.Name}");
            }
        }
        catch (Exception ex)
        {
            HostLog.Warn($"[osd] mixer mute failed app={row.Name}: {ex.GetType().Name}: {ex.Message}");
        }
        RefreshMixerRow(row);
        RestartDismissTimer(5000, _generation);
    }

    private void OnMixerRowWheel(MixerRowState row, MouseWheelEventArgs e)
    {
        e.Handled = true;
        if (ReferenceEquals(row, _mixerDragRow))
        {
            return;
        }
        _panelRevision++;
        var nextVolume = Math.Clamp(row.Volume + (e.Delta > 0 ? 0.05f : -0.05f), 0f, 1f);
        try
        {
            if (AudioSessionMixerService.SetVolume(row.Key, nextVolume))
            {
                row.Volume = nextVolume;
                if (nextVolume > 0 && row.Muted && AudioSessionMixerService.SetMute(row.Key, false))
                {
                    // 滚轮向上调音量时同时解除静音，避免界面已显示新音量但实际仍是静音。
                    row.Muted = false;
                }

                HostLog.Info($"[osd] mixer volume app={row.Name} volume={row.Volume:F2} muted={row.Muted}");
            }
            else
            {
                HostLog.Warn($"[osd] mixer volume rejected app={row.Name}");
            }
        }
        catch (Exception ex)
        {
            HostLog.Warn($"[osd] mixer volume failed app={row.Name}: {ex.GetType().Name}: {ex.Message}");
        }
        RefreshMixerRow(row);
        RestartDismissTimer(5000, _generation);
    }

    private void OnPreviousClick(object sender, RoutedEventArgs e)
    {
        e.Handled = true;
        PlaybackCommandRequested?.Invoke("prev");
        KeepTrackInteractiveAlive();
    }

    private void OnPlayPauseClick(object sender, RoutedEventArgs e)
    {
        e.Handled = true;
        PlaybackCommandRequested?.Invoke("toggle");
        KeepTrackInteractiveAlive();
    }

    private void OnNextClick(object sender, RoutedEventArgs e)
    {
        e.Handled = true;
        PlaybackCommandRequested?.Invoke("next");
        KeepTrackInteractiveAlive();
    }

    private void OnOpenMainClick(object sender, RoutedEventArgs e)
    {
        e.Handled = true;
        OpenMainRequested?.Invoke();
        Dismiss();
    }

    private void KeepTrackInteractiveAlive()
    {
        if (_trackMode && !_hiding)
        {
            RestartDismissTimer(_trackTransitioning ? 30000 : TrackHoverHoldMs, _generation);
        }
    }

    private void OnSeekMouseDown(object sender, MouseButtonEventArgs e)
    {
        if (!_trackMode || _trackDurationMs <= 0)
        {
            return;
        }

        e.Handled = true;
        if (!SeekSurface.CaptureMouse()) return;
        _seekDragging = true;
        ScaleThumb(1.48);
        UpdateSeekPreview(e.GetPosition(SeekSurface).X);
    }

    private void OnSeekMouseMove(object sender, MouseEventArgs e)
    {
        if (_seekDragging)
        {
            UpdateSeekPreview(e.GetPosition(SeekSurface).X);
        }
    }

    private void OnSeekMouseUp(object sender, MouseButtonEventArgs e)
    {
        if (!_seekDragging)
        {
            return;
        }

        e.Handled = true;
        UpdateSeekPreview(e.GetPosition(SeekSurface).X);
        _seekDragging = false;
        if (SeekSurface.IsMouseCaptured)
        {
            SeekSurface.ReleaseMouseCapture();
        }

        SeekRequested?.Invoke(_trackFraction);
        KeepTrackInteractiveAlive();
    }

    private void CancelSeek()
    {
        _seekDragging = false;
        if (SeekSurface.IsMouseCaptured) SeekSurface.ReleaseMouseCapture();
    }

    private void UpdateSeekPreview(double x)
    {
        var width = Math.Max(1, SeekSurface.ActualWidth);
        _trackFraction = Math.Clamp(x / width, 0, 1);
        _trackPositionMs = _trackDurationMs * _trackFraction;
        UpdateTrackVisuals();
    }

    private void OnStageMouseEnter(object sender, MouseEventArgs e)
    {
        CancelCollapseTimer();
        if (!IsVisible || _hiding)
        {
            return;
        }

        if (_trackMode)
        {
            RestartDismissTimer(_trackTransitioning ? 30000 : _settings.HoverControls ? TrackHoverHoldMs : TrackHoldMs, _generation);
            if (_settings.HoverControls)
            {
                SetTrackHover(true);
            }
        }
        else if (_mixerMode)
        {
            RestartDismissTimer(5000, _generation);
        }
        else if (_volumeMode && _systemVolumeMode)
        {
            RestartDismissTimer(TrackHoldMs, _generation);
        }
    }

    private void OnStageMouseLeave(object sender, MouseEventArgs e)
    {
        if (_seekDragging || _mixerDragRow is not null || _hiding || !IsVisible)
        {
            return;
        }

        if (HasPanel || !_trackMode)
        {
            ScheduleCollapse(_trackMode ? 105 : 140);
        }
    }

    private void ScheduleCollapse(int milliseconds)
    {
        _collapseTimer?.Stop();
        var timer = new DispatcherTimer(DispatcherPriority.Input)
        {
            Interval = TimeSpan.FromMilliseconds(milliseconds),
        };
        _collapseTimer = timer;
        timer.Tick += (_, _) =>
        {
            timer.Stop();
            if (_closed || _hiding || MasterSlider.IsMouseCaptureWithin)
            {
                return;
            }

            // 已进入展开区域/混音卡就不收起。
            if (Stage.IsMouseOver || _seekDragging || _mixerDragRow is not null)
            {
                return;
            }

            var generation = _generation;
            if (_trackMode && _isTrackHovered)
            {
                SetTrackHover(false);
                RestartDismissTimer(_trackTransitioning ? 30000 : TrackHoldMs, generation);
            }
            else if (!_trackMode)
            {
                RestartDismissTimer(1000, generation);
            }
        };
        timer.Start();
    }

    private void CancelCollapseTimer()
    {
        _collapseTimer?.Stop();
        _collapseTimer = null;
    }

    private void OnStageMouseLeftButtonUp(object sender, MouseButtonEventArgs e)
    {
        if (_hiding || HasPanel || !IsVisible) return;
        e.Handled = true;
        if (_trackMode) SelectPanel(IslandPanel.Playback);
        else if (_volumeMode) SelectPanel(_systemVolumeMode ? IslandPanel.Mixer : IslandPanel.Volume);
        else SelectPanel(IslandPanel.Output);
    }

    private void SetTrackHover(bool expand)
    {
        if (!_trackMode || _hiding || _isTrackHovered == expand || (expand && !_settings.HoverControls && !_selectingPlayback))
        {
            return;
        }

        _isTrackHovered = expand;
        SetPanel(expand ? IslandPanel.Playback : null);
        if (!expand) CancelSeek();
        var generation = _generation;
        var (width, height) = CurrentShellGeometry();
        var targetHeight = expand ? TrackExpandedHeight : CollapsedHeight;
        _expandedWidth = expand ? TrackExpandedWidth : TrackCompactWidth;
        ContentLayer.Height = TrackExpandedHeight;
        LayoutTrack(height);
        MorphSurface(width, height, _expandedWidth, targetHeight,
            () => FinishSurfaceAnimation(targetHeight, generation));
    }

    private static double Radius(double width, double height) =>
        Math.Min(Math.Min(width, height) / 2, 23 + 7 * Blend(height, CollapsedHeight, TrackExpandedHeight));

    private void OnShellSizeChanged(object sender, SizeChangedEventArgs e)
    {
        SyncClip(e.NewSize.Width, e.NewSize.Height);
    }

    private void SyncClip(double width, double height)
    {
        var radius = Radius(width, height);
        Shell.CornerRadius = new CornerRadius(radius);
        Shell.Clip = new RectangleGeometry(new Rect(0, 0, width, height), radius, radius);
        LayoutNavigation(height);
        ContentLayer.Clip = new RectangleGeometry(
            new Rect((ContentLayer.Width - width) / 2, 0, width, height), radius, radius);
        if (_trackMode)
        {
            LayoutTrack(height);
        }
        UpdateBackdropGeometry(width, height);
    }

    /// <summary>
    /// 玻璃表面固定在 Stage 尺寸，动画中只移动圆角裁剪窗口。
    /// 这样 BlurEffect 的源尺寸不再逐帧变化，不会重复分配模糊中间层，也不会露出未拍到的桌面边缘。
    /// </summary>
    private void UpdateBackdropGeometry(double width, double height)
    {
        if (width <= 0 || height <= 0)
        {
            BackdropLayer.Width = 0;
            BackdropLayer.Height = 0;
            BackdropLayer.Clip = Geometry.Empty;
            return;
        }

        var stageWidth = double.IsNaN(Stage.Width) || Stage.Width <= 0 ? Stage.ActualWidth : Stage.Width;
        var stageHeight = double.IsNaN(Stage.Height) || Stage.Height <= 0 ? Stage.ActualHeight : Stage.Height;
        if (stageWidth <= 0 || stageHeight <= 0)
        {
            return;
        }

        var radius = Radius(width, height);
        BackdropBorder.CornerRadius = new CornerRadius(radius);
        var left = Math.Max(0, (stageWidth - width) / 2);
        BackdropLayer.Width = stageWidth;
        BackdropLayer.Height = stageHeight;
        BackdropLayer.Clip = new RectangleGeometry(new Rect(left, 0, width, height), radius, radius);
        BackdropBorder.Width = width;
        BackdropBorder.Height = height;
        BackdropBorder.Margin = new Thickness(left, 0, 0, 0);

        if (_hasAcrylicFrame)
        {
            AcrylicImage.Width = _acrylicFrameInWindowDip.Width;
            AcrylicImage.Height = _acrylicFrameInWindowDip.Height;
            // BackdropLayer 以 Stage 左上为原点（窗口客户区 10,10）；桌面帧仍相对窗口定位。
            AcrylicImage.Margin = new Thickness(
                _acrylicFrameInWindowDip.X - 10,
                _acrylicFrameInWindowDip.Y - 10,
                0,
                0);
        }
    }

    private bool _darkGlass;

    // 在帧与前景之间同步切换配色；没有抓到桌面时使用当前应用主题的回退底。
    private void ApplyGlass(bool dark, bool hasFrame)
    {
        _darkGlass = dark;
        var palette = OsdGlassTheme.Resolve(dark, hasFrame);
        void Set(string name, uint argb)
        {
            var brush = new SolidColorBrush(Color.FromArgb((byte)(argb >> 24), (byte)(argb >> 16),
                (byte)(argb >> 8), (byte)argb));
            brush.Freeze();
            Resources[name] = brush;
        }

        Set("GlassTint", palette.GlassTint);
        Set("GlassEdge", palette.GlassEdge);
        Set("Ink", palette.Ink);
        Set("SecondaryInk", palette.SecondaryInk);
        Set("BlueInk", palette.BlueInk);
        Set("Rail", palette.Rail);
        Set("ButtonWash", palette.ButtonWash);
        Set("TabBase", palette.TabBase);
        Set("TabHighlight", palette.TabHighlight);
        Set("ScrollHandle", palette.ScrollHandle);
        Set("ThumbEdge", palette.ThumbEdge);
    }

    /// <summary>
    /// 应用当前明暗变化时更新灵动岛。正在显示的旧主题桌面帧立即丢弃并回到新主题回退底；
    /// 在途旧主题取景完成后会因目标明暗不一致而作废，由刷新定时器按新主题重新取景。
    /// </summary>
    internal void SetThemeDark(bool dark)
    {
        if (_closed || _darkGlass == dark) return;
        _darkGlass = dark;
        _hasAcrylicFrame = false;
        _acrylicQuietUntil = 0;
        AcrylicImage.Source = null;
        ApplyGlass(dark, false);
        if (!_hiding && IsVisible && _acrylicExcluded && _hwnd != IntPtr.Zero)
        {
            _ = RefreshAcrylicFrameAsync();
        }
    }

    private void EnableAcrylicGlass()
    {
        _hwnd = new WindowInteropHelper(this).Handle;
        if (_settings.ShowInScreenshots)
        {
            if (!OsdAcrylicCapture.TryAllowScreenshotCapture(_hwnd))
            {
                Zilux2.HostLog.Warn("[osd] unable to allow screenshot capture for desktop island");
            }

            _acrylicExcluded = false;
            StopAcrylicRefresh();
            _hasAcrylicFrame = false;
            _acrylicQuietUntil = 0;
            AcrylicImage.Source = null;
            return;
        }

        _acrylicExcluded = OsdAcrylicCapture.TryExcludeFromCapture(_hwnd);
        if (!_acrylicExcluded)
        {
            Zilux2.HostLog.Warn("[osd] acrylic capture exclusion unavailable; keeping glass fallback");
            return;
        }

        EnsureAcrylicGrain();
    }

    private void EnsureAcrylicGrain()
    {
        if (!_grainReady)
        {
            AcrylicGrainBrush.ImageSource = OsdAcrylicCapture.CreateGrain();
            _grainReady = true;
        }
    }

    private void StopAcrylicRefresh()
    {
        _acrylicTimer?.Stop();
        _acrylicTimer = null;
    }

    /// <summary>
    /// 截图显示与 Acrylic 取景互斥：拍照/录屏要能拍到胶囊本身，而桌面取景依赖胶囊从截图中排除。
    /// 因此开启截图显示时改用主题玻璃回退底；关闭后恢复 WDA 排除并重新启用桌面取景。
    /// </summary>
    private void ApplyCaptureVisibility()
    {
        if (_hwnd == IntPtr.Zero)
        {
            return;
        }

        if (_settings.ShowInScreenshots)
        {
            if (_acrylicExcluded && !OsdAcrylicCapture.TryAllowScreenshotCapture(_hwnd))
            {
                Zilux2.HostLog.Warn("[osd] unable to allow screenshot capture; keeping OSD hidden from captures");
                return;
            }

            _acrylicExcluded = false;
            StopAcrylicRefresh();
            ClearAcrylicFrame();
            return;
        }

        if (_acrylicExcluded)
        {
            return;
        }

        if (!OsdAcrylicCapture.TryExcludeFromCapture(_hwnd))
        {
            Zilux2.HostLog.Warn("[osd] capture exclusion unavailable; keeping glass fallback");
            return;
        }

        _acrylicExcluded = true;
        EnsureAcrylicGrain();
        if (IsVisible && !_hiding)
        {
            _ = StartAcrylicRefresh();
        }
    }

    private Task StartAcrylicRefresh()
    {
        _acrylicTimer?.Stop();
        _acrylicTimer = null;
        if (!_acrylicExcluded || _hwnd == IntPtr.Zero || _closed)
        {
            return Task.CompletedTask;
        }

        var timer = new DispatcherTimer(DispatcherPriority.Background)
        {
            Interval = TimeSpan.FromMilliseconds(AcrylicRefreshMs),
        };
        _acrylicTimer = timer;
        timer.Tick += (_, _) =>
        {
            if (_closed || !IsVisible)
            {
                timer.Stop();
                return;
            }

            _ = RefreshAcrylicFrameAsync();
        };
        timer.Start();
        return RefreshAcrylicFrameAsync();
    }

    private async Task RefreshAcrylicFrameAsync()
    {
        if (_acrylicCaptureInFlight || !_acrylicExcluded || _hwnd == IntPtr.Zero || _closed || _hiding || !IsVisible ||
            (_hasAcrylicFrame && Stopwatch.GetTimestamp() < _acrylicQuietUntil))
        {
            return;
        }

        var dpi = VisualTreeHelper.GetDpi(this);
        if (!OsdAcrylicCapture.TryCreateRequest(_hwnd, dpi.DpiScaleX, dpi.DpiScaleY, out var request))
        {
            return;
        }

        var generation = _generation;
        var dark = _darkGlass;
        _acrylicCaptureInFlight = true;
        try
        {
            var frame = await Task.Run(() => OsdAcrylicCapture.Capture(request, dark));
            if (_closed || generation != _generation || !IsVisible || _hiding || !_acrylicExcluded ||
                _darkGlass != dark)
            {
                return;
            }

            if (frame is null)
            {
                LogAcrylicCaptureFailure("capture returned null");
                return;
            }

            if (!_hasAcrylicFrame) ApplyGlass(dark, true);
            _acrylicFrameInWindowDip = frame.Value.WindowRelativeDip;
            _hasAcrylicFrame = true;
            AcrylicImage.Source = frame.Value.Image;
            UpdateBackdropGeometry(Shell.Width, Shell.Height);
        }
        catch (Exception ex)
        {
            LogAcrylicCaptureFailure($"{ex.GetType().Name}: {ex.Message}");
        }
        finally
        {
            _acrylicCaptureInFlight = false;
        }
    }

    private void LogAcrylicCaptureFailure(string detail)
    {
        if (_acrylicCaptureFailureLogged)
        {
            return;
        }

        _acrylicCaptureFailureLogged = true;
        Zilux2.HostLog.Warn($"[osd] acrylic capture failed ({detail}); keeping glass fallback");
    }

    private void ClearAcrylicFrame()
    {
        ApplyGlass(_darkGlass, false);
        _hasAcrylicFrame = false;
        _acrylicQuietUntil = 0;
        AcrylicImage.Source = null;
    }

    private void Present(bool wasVisible, double targetWidth, double targetHeight, int holdMs)
    {
        var generation = _generation;
        var w = wasVisible ? _transitionFromWidth :
            targetHeight > CollapsedHeight ? TrackCompactWidth : ShortPillWidth(targetWidth);
        var h = wasVisible ? _transitionFromHeight : CollapsedHeight;
        Stage.Width = Width - 20;
        ContentLayer.Width = _trackMode ? TrackExpandedWidth : targetWidth;
        ContentLayer.Height = targetHeight;
        _expandedWidth = targetWidth;
        _ = BeginAppearAsync(wasVisible);
        Reveal(ContentLayer, wasVisible ? 38 : 118, 175);
        MorphSurface(w, h, targetWidth, targetHeight,
            () => FinishSurfaceAnimation(targetHeight, generation));
        StartDismiss(holdMs, generation);
    }

    private (double Width, double Height) CurrentShellGeometry()
    {
        var width = Shell.Width;
        var height = Shell.Height;
        if (double.IsNaN(width) || width <= 0)
        {
            width = MinPillWidth;
        }

        if (double.IsNaN(height) || height <= 0)
        {
            height = CollapsedHeight;
        }

        return (Math.Clamp(width, MinPillWidth, Math.Max(MinPillWidth, Width - 20)),
            Math.Clamp(height, 1, MaxCardHeight));
    }

    private void FinishSurfaceAnimation(double targetHeight, long generation)
    {
        if (generation != _generation || _hiding || !IsVisible)
        {
            return;
        }

        if (HasPanel && targetHeight < TrackExpandedHeight - 0.5)
        {
            return;
        }

        var settledHeight = Math.Clamp(targetHeight, CollapsedHeight, MaxCardHeight);
        ContentLayer.Height = settledHeight;
    }

    // 欠阻尼阶跃。大幅位移按剩余空间提高阻尼，限制首个波峰，不截断速度曲线。
    private sealed class IslandSpring : EasingFunctionBase
    {
        private const double Frequency = 8.4;
        private static readonly DependencyProperty DampingProperty =
            DependencyProperty.Register(nameof(Damping), typeof(double), typeof(IslandSpring), new PropertyMetadata(6.8));

        private double Damping
        {
            get => (double)GetValue(DampingProperty);
            set => SetValue(DampingProperty, value);
        }

        protected override Freezable CreateInstanceCore() => new IslandSpring();

        internal static IslandSpring For(double distance, double room)
        {
            var ratio = Math.Max(1, Math.Abs(distance) / room);
            return new IslandSpring
            {
                EasingMode = EasingMode.EaseIn,
                Damping = Math.Max(6.8, Frequency * Math.Log(ratio) / Math.PI)
            };
        }

        protected override double EaseInCore(double t)
        {
            var damping = Damping;
            double Step(double x) => 1 - Math.Exp(-damping * x) *
                (Math.Cos(Frequency * x) + damping / Frequency * Math.Sin(Frequency * x));
            return Step(t) / Step(1);
        }
    }

    private static DoubleAnimation SpringTo(double from, double to, int ms, double room = double.PositiveInfinity) =>
        new(from, to, TimeSpan.FromMilliseconds(SystemParameters.ClientAreaAnimation ? ms : 1))
        {
            EasingFunction = IslandSpring.For(to - from, room)
        };

    private static DoubleAnimation EaseTo(double from, double to, int ms) =>
        new(from, to, TimeSpan.FromMilliseconds(SystemParameters.ClientAreaAnimation ? ms : 1))
        {
            EasingFunction = new CubicEase { EasingMode = EasingMode.EaseOut }
        };

    private void OnFaceEnter(object sender, MouseEventArgs e) => Feedback((Button)sender, true, ((Button)sender).IsPressed);
    private void OnFaceLeave(object sender, MouseEventArgs e) => Feedback((Button)sender, false, false);
    private void OnFacePress(object sender, MouseButtonEventArgs e) => Feedback((Button)sender, true, true);
    private void OnFaceRelease(object sender, MouseEventArgs e) => Feedback((Button)sender, ((Button)sender).IsMouseOver, false);

    private static void Feedback(Button button, bool over, bool pressed)
    {
        // 交互底色与选中态共用相同的矩形，缩放只作用在图标或标题上。
        if (button.Template.FindName("Feedback", button) is Border highlight)
        {
            highlight.BeginAnimation(OpacityProperty, EaseTo(highlight.Opacity, pressed ? .21 : over ? .105 : 0,
                pressed ? 60 : over ? 95 : 155));
        }
        if (button.HorizontalContentAlignment != HorizontalAlignment.Stretch &&
            button.Template.FindName("Mark", button) is ContentPresenter mark)
        {
            ScaleElement(mark, pressed ? .88 : over ? 1.07 : 1);
        }
    }

    private static void FadeHighlight(Brush brush, double to) =>
        brush.BeginAnimation(Brush.OpacityProperty, EaseTo(brush.Opacity, to, 130));

    private void OnKnobEnter(object sender, MouseEventArgs e) => ScaleElement((UIElement)sender, 1.22);
    private void OnKnobLeave(object sender, MouseEventArgs e) => ScaleElement((UIElement)sender, 1);
    private void ScaleThumb(double scale) => ScaleElement(SeekThumb, scale);

    private static void ScaleElement(UIElement element, double target, double? from = null)
    {
        if (element.RenderTransform is not ScaleTransform scale) return;
        if (scale.IsFrozen)
        {
            scale = scale.Clone();
            element.RenderTransform = scale;
        }
        var motion = target < 1 ? EaseTo(scale.ScaleX, target, 78)
            : SpringTo(from ?? scale.ScaleX, target, 295);
        scale.BeginAnimation(ScaleTransform.ScaleXProperty, motion);
        scale.BeginAnimation(ScaleTransform.ScaleYProperty, motion);
    }

    private static void Reveal(UIElement element, int delay, int duration)
    {
        element.BeginAnimation(OpacityProperty, null);
        element.Opacity = 0;
        var fade = EaseTo(0, 1, duration);
        fade.BeginTime = TimeSpan.FromMilliseconds(SystemParameters.ClientAreaAnimation ? delay : 0);
        element.BeginAnimation(OpacityProperty, fade);
    }

    private void StartDismiss(int milliseconds, long generation)
    {
        _dismissTimer?.Stop();
        var timer = new DispatcherTimer(DispatcherPriority.Background)
        {
            Interval = TimeSpan.FromMilliseconds(milliseconds),
        };
        _dismissTimer = timer;
        timer.Tick += (_, _) =>
        {
            timer.Stop();
            if (generation != _generation)
            {
                return;
            }

            if (_mixerDragRow is not null || _seekDragging || MasterSlider.IsMouseCaptureWithin)
            {
                RestartDismissTimer(5000, generation);
                return;
            }

            if (Stage.IsMouseOver && (HasPanel || !_trackMode || _settings.HoverControls))
            {
                RestartDismissTimer(_trackMode ? TrackHoverHoldMs : 3000, generation);
                return;
            }

            Dismiss();
        };
        timer.Start();
    }

    private void RestartDismissTimer(int milliseconds, long generation) => StartDismiss(milliseconds, generation);

    private static string FirstGlyph(string text)
    {
        foreach (var ch in text)
        {
            if (!char.IsWhiteSpace(ch))
            {
                return ch.ToString();
            }
        }

        return "♪";
    }

    /// <summary>封面：有图用图，没有就退回首字块；换歌时旧请求作废，避免串图。</summary>
    private void LoadCover(string? coverUrl)
    {
        if (string.Equals(_coverUrl, coverUrl, StringComparison.Ordinal) &&
            (TrackCoverImage.Source is not null || _coverCts is not null))
        {
            return;
        }

        _coverUrl = coverUrl;
        _coverCts?.Cancel();
        _coverCts?.Dispose();
        _coverCts = null;
        TrackCoverImage.Source = null;
        TrackCoverImage.Visibility = Visibility.Collapsed;
        TrackCoverText.Visibility = Visibility.Visible;

        if (string.IsNullOrWhiteSpace(coverUrl))
        {
            return;
        }

        var cts = new CancellationTokenSource();
        _coverCts = cts;
        _ = LoadCoverAsync(coverUrl, cts.Token);
    }

    private async Task LoadCoverAsync(string coverUrl, CancellationToken token)
    {
        System.Windows.Media.ImageSource? image;
        try
        {
            image = await Zilux2.Media.SmtcArtwork.LoadImageAsync(coverUrl, 120, token).ConfigureAwait(false);
        }
        catch (OperationCanceledException)
        {
            return;
        }
        catch (Exception ex)
        {
            Zilux2.HostLog.Warn($"[osd] cover fail: {ex.Message}");
            return;
        }

        if (image is null || token.IsCancellationRequested)
        {
            return;
        }

        await Dispatcher.InvokeAsync(() =>
        {
            if (token.IsCancellationRequested || _coverCts?.Token != token)
            {
                return;
            }

            TrackCoverImage.Source = image;
            TrackCoverImage.Visibility = Visibility.Visible;
            TrackCoverText.Visibility = Visibility.Collapsed;
        });
    }

    private void ShowDeviceChange(SystemAudioOutputDevice? from, SystemAudioOutputDevice to, long generation, bool wasVisible)
    {
        _volumeMode = false;
        _systemVolumeMode = false;
        _trackMode = false;
        _mixerMode = false;
        Stage.Cursor = Cursors.Hand;
        Shell.ToolTip = "点击选择系统输出";
        SetInteractive(true);
        FromStack.BeginAnimation(OpacityProperty, null);
        ToStack.BeginAnimation(OpacityProperty, null);
        Detail.BeginAnimation(OpacityProperty, null);
        Detail.Opacity = 0;
        PillRow.Opacity = 0;
        TrackRow.Opacity = 0;
        ProgressTrack.Margin = new Thickness(18, 39, 18, 0);
        MixerPanel.Opacity = 0;
        MixerPanel.IsHitTestVisible = false;
        ProgressTrack.BeginAnimation(OpacityProperty, null);
        ProgressTrack.Opacity = 1;
        PillLabel.Text = "系统音频";
        PillStatus.Width = 48;
        DeviceGlyph.Data = Geometry.Parse(GlyphFor(to.Name));

        FromName.Text = DisplayName(from?.Name);
        ToName.Text = DisplayName(to.Name);
        StatusText.Text = "正在切换";
        PillStatus.Text = "正在切换";
        FromCaption.Text = "当前播放";
        ToCaption.Text = "切换到";
        FromShift.X = 0;
        ToShift.X = 0;
        FromStack.Opacity = 1;
        ToStack.Opacity = 0.35;

        ArrowHead.BeginAnimation(OpacityProperty, null);
        ArrowLine.BeginAnimation(Line.X2Property, null);
        ArrowLine.X2 = 20;
        ArrowHead.Opacity = 0.45;
        ArrowHead.BeginAnimation(OpacityProperty,
            EaseTo(.45, 1, 240));

        FitExpandedWidth();
        DetailShift.BeginAnimation(TranslateTransform.XProperty, null);
        DetailShift.X = 0;
        FromShift.BeginAnimation(TranslateTransform.XProperty, SpringTo(-9, 0, 345));
        ToShift.BeginAnimation(TranslateTransform.XProperty, SpringTo(9, 0, 345));
        Present(wasVisible, _expandedWidth, CollapsedHeight, TrackHoldMs);
        Detail.BeginAnimation(OpacityProperty, EaseTo(0, 1, 180));

        var progressWidth = Math.Max(1, _expandedWidth - 68);
        ProgressFill.BeginAnimation(WidthProperty, null);
        ProgressFill.Width = 0;
        ProgressFill.BeginAnimation(WidthProperty,
            EaseTo(0, progressWidth, Math.Min(2500, TrackHoldMs)));
        StartTimers(generation);
    }

    private void StartTimers(long generation)
    {
        _phaseTimer?.Stop();
        var phase = new DispatcherTimer(DispatcherPriority.Background)
        {
            Interval = TimeSpan.FromMilliseconds(650),
        };
        _phaseTimer = phase;
        phase.Tick += (_, _) =>
        {
            phase.Stop();
            if (generation != _generation)
            {
                return;
            }

            StatusText.Text = "已切换";
            PillStatus.Text = "已切换";
            FromCaption.Text = "上一台";
            ToCaption.Text = "正在使用";
            FromStack.BeginAnimation(OpacityProperty,
                EaseTo(FromStack.Opacity, .58, 220));
            ToStack.BeginAnimation(OpacityProperty,
                EaseTo(.35, 1, 250));
        };
        phase.Start();
        StartDismiss(TrackHoldMs, generation);
    }

    private void Dismiss()
    {
        if (_hiding)
        {
            return;
        }

        _hiding = true;
        if (_mixerDragRow is not null)
        {
            // 被外部关闭/新提示替换时也先把最后拖动值写入真实会话，不留下“看起来调了”的假状态。
            EndMixerSliderDrag(_mixerDragRow, true, true);
        }
        var generation = _generation;
        CancelCollapseTimer();
        StopSpectrumMonitor();
        StopTitleScroll();
        CancelSeek();
        _pagesMoving = false;
        ContentLayer.OpacityMask = null;
        SetPanel(null);
        SetInteractive(false);
        var (width, height) = CurrentShellGeometry();
        var expanded = height > CollapsedHeight + 2;
        // 紧凑态从两端等量缩短并淡出，保留长条轮廓。展开态先收回歌曲胶囊尺寸。
        if (expanded)
        {
            ContentLayer.BeginAnimation(OpacityProperty, EaseTo(ContentLayer.Opacity, 0, 165));
            MorphSurface(width, height, Math.Min(width, TrackCompactWidth), CollapsedHeight, () => { });
        }
        else
        {
            _surfaceSettled = null;
            StopMotion();
            var endWidth = Math.Min(width, ShortPillWidth(width));
            var shorten = EaseTo(width, endWidth, 345);
            shorten.EasingFunction = new SineEase { EasingMode = EasingMode.EaseInOut };
            ContentLayer.BeginAnimation(OpacityProperty, EaseTo(ContentLayer.Opacity, 0, 145));
            Shell.BeginAnimation(WidthProperty, shorten);
        }

        var fade = EaseTo(Stage.Opacity, 0, expanded ? 265 : 345);
        fade.EasingFunction = new CubicEase { EasingMode = EasingMode.EaseInOut };
        fade.BeginTime = TimeSpan.FromMilliseconds(expanded && SystemParameters.ClientAreaAnimation ? 190 : 0);
        fade.Completed += (_, _) =>
        {
            if (generation != _generation || !_hiding || _closed) return;
            _surfaceSettled = null;
            StopMotion();
            Hide();
            Shell.BeginAnimation(WidthProperty, null);
            ClearAcrylicFrame();
            _acrylicTimer?.Stop();
            _acrylicTimer = null;
            _volumeMode = false;
            _systemVolumeMode = false;
            _trackMode = false;
            _mixerMode = false;
            _isTrackHovered = false;
            _seekDragging = false;
            ContentLayer.Height = CollapsedHeight;
            Shell.Width = MinPillWidth;
            Shell.Height = CollapsedHeight;
            _transitionFromWidth = MinPillWidth;
            _transitionFromHeight = CollapsedHeight;
            SetInteractive(false);
        };
        Stage.BeginAnimation(OpacityProperty, fade);
        if (expanded) ShellShift.BeginAnimation(TranslateTransform.YProperty, EaseTo(ShellShift.Y, -7, ShrinkMs));
    }

    private async Task BeginAppearAsync(bool wasVisible)
    {
        var generation = _generation;
        var capture = StartAcrylicRefresh();
        ShellShift.BeginAnimation(TranslateTransform.YProperty, SpringTo(wasVisible ? _initialY : -8, 0, 620));
        // 等取景和前景配色一起就绪，慢设备最多等待 100ms。被新提示取代的任务不能再点亮窗口。
        if (!wasVisible && !_hasAcrylicFrame && !capture.IsCompleted)
        {
            await Task.WhenAny(capture, Task.Delay(100));
        }
        if (_closed || _hiding || !IsVisible || generation != _generation) return;
        Stage.Opacity = 1;
        Stage.BeginAnimation(OpacityProperty, EaseTo(wasVisible ? _initialOpacity : 0, 1, 210));
    }

    private double _initialOpacity;
    private double _initialY;

    private bool PrepareMode()
    {
        // 同尺寸切页不重置外壳、玻璃和内容层，保留在途动画及其速度。
        if (_pageDirection != 0)
        {
            CancelSeek();
            if (_mixerDragRow is not null) EndMixerSliderDrag(_mixerDragRow, true, true);
            CancelCollapseTimer();
            StopSpectrumMonitor();
            _trackMode = _mixerMode = _isTrackHovered = false;
            return true;
        }
        _pagesMoving = false;
        ContentLayer.OpacityMask = null;
        _initialOpacity = Stage.Opacity;
        _initialY = ShellShift.Y;
        var wasVisible = IsVisible && Stage.Opacity > 0.01;
        if (!wasVisible) _surfaceSettled = null;
        CancelSeek();
        SetPanel(null);
        Shell.ToolTip = null;
        Stage.Cursor = Cursors.Arrow;
        foreach (var page in _pages) page.Reset(false);
        OutputPanel.Visibility = VolumePanel.Visibility = Visibility.Collapsed;
        ProgressTrack.Margin = new Thickness(18, 39, 18, 0);
        var (liveWidth, liveHeight) = CurrentShellGeometry();
        _transitionFromWidth = liveWidth;
        _transitionFromHeight = liveHeight;
        _generation++;
        if (_mixerDragRow is not null)
        {
            EndMixerSliderDrag(_mixerDragRow, true, true);
        }
        StopTitleScroll();
        CancelCollapseTimer();
        StopTimers();
        StopSpectrumMonitor();
        _trackMode = false;
        _mixerMode = false;
        _volumeMode = false;
        _systemVolumeMode = false;
        _isTrackHovered = false;
        _seekDragging = false;
        _hiding = false;
        PositionAtTopCenter();
        ResetAnimations();
        Stage.Opacity = wasVisible ? _initialOpacity : 0;
        if (!IsVisible)
        {
            ClearAcrylicFrame();
            Shell.Width = MinPillWidth;
            Shell.Height = CollapsedHeight;
            SyncClip(MinPillWidth, CollapsedHeight);
            Show();
        }

        if (wasVisible)
        {
            Stage.Width = Width - 20;
            Shell.Width = liveWidth;
            Shell.Height = liveHeight;
        }

        Detail.Opacity = 0;
        PillRow.Opacity = 0;
        TrackRow.Opacity = 0;
        MixerPanel.Opacity = 0;
        MixerPanel.IsHitTestVisible = false;
        TrackControls.Opacity = 0;
        TrackControls.IsHitTestVisible = false;
        TrackControlsShift.BeginAnimation(TranslateTransform.YProperty, null);
        TrackControlsShift.Y = 0;
        ProgressTrack.BeginAnimation(OpacityProperty, null);
        ProgressTrack.Opacity = 0;
        return wasVisible;
    }

    private void ResetAnimations()
    {
        Shell.BeginAnimation(WidthProperty, null);
        Stage.BeginAnimation(OpacityProperty, null);
        ShellShift.BeginAnimation(TranslateTransform.YProperty, null);
        FromStack.BeginAnimation(OpacityProperty, null);
        FromShift.BeginAnimation(TranslateTransform.XProperty, null);
        ToStack.BeginAnimation(OpacityProperty, null);
        ToShift.BeginAnimation(TranslateTransform.XProperty, null);
        ArrowLine.BeginAnimation(Line.X2Property, null);
        ArrowHead.BeginAnimation(OpacityProperty, null);
        ProgressFill.BeginAnimation(WidthProperty, null);
        PillRow.BeginAnimation(OpacityProperty, null);
        Detail.BeginAnimation(OpacityProperty, null);
        TrackRow.BeginAnimation(OpacityProperty, null);
        TrackControls.BeginAnimation(OpacityProperty, null);
        TrackControlsShift.BeginAnimation(TranslateTransform.YProperty, null);
        MixerPanel.BeginAnimation(OpacityProperty, null);
        ProgressTrack.BeginAnimation(OpacityProperty, null);
        TrackRow.Opacity = 0;
        TrackControls.Opacity = 0;
        MixerPanel.Opacity = 0;
        ShellShift.Y = 0;
        TrackControlsShift.Y = 0;
        ContentLayer.BeginAnimation(OpacityProperty, null);
        ContentLayer.Opacity = 0;
        FromStack.Opacity = 1;
        ToStack.Opacity = 0;
    }

    private void StopTimers()
    {
        if (_phaseTimer is not null)
        {
            _phaseTimer.Stop();
            _phaseTimer = null;
        }

        if (_dismissTimer is not null)
        {
            _dismissTimer.Stop();
            _dismissTimer = null;
        }

        if (_acrylicTimer is not null)
        {
            _acrylicTimer.Stop();
            _acrylicTimer = null;
        }
    }

    private static string DisplayName(string? name)
    {
        if (string.IsNullOrWhiteSpace(name))
        {
            return "未检测到播放设备";
        }

        var cut = name.IndexOf(" (", StringComparison.Ordinal);
        return cut > 0 ? name[..cut] : name;
    }

    private void FitExpandedWidth()
    {
        FromName.MaxWidth = ToName.MaxWidth = Math.Max(40, (Math.Min(MaxExpandedWidth, _workArea.Width - 40) - 260) / 2);
        Detail.Width = double.NaN;
        Detail.Measure(new Size(double.PositiveInfinity, double.PositiveInfinity));
        var desired = Detail.DesiredSize.Width;
        if (double.IsNaN(desired) || desired <= 0)
        {
            desired = 420;
        }

        var max = Math.Min(MaxExpandedWidth, Math.Max(MinExpandedWidth, _workArea.Width - 40));
        _expandedWidth = Math.Clamp(desired + 40, MinExpandedWidth, max);
        Detail.Width = Math.Max(1, _expandedWidth - 40);
    }

    /// <summary>主屏顶部居中；副屏拖主窗也不改变落点。</summary>
    internal void SetWorkArea(Rect area)
    {
        _workArea = SystemParameters.WorkArea;
    }

    private void PositionAtTopCenter()
    {
        var area = _workArea;
        Left = Math.Round(area.Left + (area.Width - Width) / 2);
        Top = Math.Round(area.Top + 26);
    }

    private void ApplyWindowChrome()
    {
        _hwnd = new WindowInteropHelper(this).Handle;
        if (_hwnd == IntPtr.Zero)
        {
            return;
        }

        _baseExStyle = NativeMethods.GetWindowLong(_hwnd, GwlExStyle);
        NativeMethods.SetWindowLong(_hwnd, GwlExStyle,
            _baseExStyle | WsExTransparent | WsExNoActivate | WsExToolWindow);
    }

    /// <summary>交互时不激活窗口，退出时立即恢复穿透。</summary>
    private void SetInteractive(bool interactive)
    {
        var hwnd = _hwnd != IntPtr.Zero ? _hwnd : new WindowInteropHelper(this).Handle;
        if (hwnd == IntPtr.Zero)
        {
            return;
        }

        _hwnd = hwnd;
        var style = _baseExStyle != 0 ? _baseExStyle : NativeMethods.GetWindowLong(hwnd, GwlExStyle);
        style &= ~WsExTransparent;
        style |= WsExNoActivate | WsExToolWindow;
        if (!interactive)
        {
            style |= WsExTransparent;
        }

        NativeMethods.SetWindowLong(hwnd, GwlExStyle, style);
    }
}
