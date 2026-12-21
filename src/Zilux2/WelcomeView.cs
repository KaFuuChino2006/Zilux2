using System.Globalization;
using System.Text;
using System.Windows;
using System.Windows.Media;
using System.Windows.Threading;

namespace Zilux2;

/// <summary>
/// 启动欢迎页：像直接打字一样逐字敲出问候语（如「早上好」），光标跟随，随后可选的称呼与副标题依次落定。
/// 启动遮罩与设置里的「预览欢迎页」共用；页面首帧就绪时由 MainWindow 调 <see cref="FastForward"/> 直接落到完成态。
/// </summary>
internal sealed class WelcomeView : FrameworkElement
{
    // ------------------------------------------------------------------ 调色板

    private sealed class Palette
    {
        public Color Paper;
        public Color Ink;
        public Color Muted;
    }

    private static readonly Palette LightPalette = new()
    {
        Paper = Rgb(0xFCFBF9),
        Ink = Rgb(0x232530),
        Muted = Rgb(0x696D7B),
    };

    private static readonly Palette DarkPalette = new()
    {
        Paper = Rgb(0x11131A),
        Ink = Rgb(0xF6F5F1),
        Muted = Rgb(0xB5BAC7),
    };

    private static Color Rgb(int rgb) =>
        Color.FromRgb((byte)(rgb >> 16), (byte)(rgb >> 8), (byte)rgb);

    private static SolidColorBrush FrozenBrush(Color color, double alpha = 1)
    {
        var brush = new SolidColorBrush(Color.FromArgb(
            (byte)Math.Round(Math.Clamp(alpha, 0, 1) * 255), color.R, color.G, color.B));
        brush.Freeze();
        return brush;
    }

    private enum Face { DisplayMedium, TextNormal }

    private enum BrushId { Ink, Muted }

    private static readonly Typeface[] Faces =
    [
        new(new FontFamily("Segoe UI Variable Display, Microsoft YaHei UI"), FontStyles.Normal, FontWeights.Medium, FontStretches.Normal),
        new(new FontFamily("Segoe UI Variable Text, Microsoft YaHei UI"), FontStyles.Normal, FontWeights.Normal, FontStretches.Normal),
    ];

    // ------------------------------------------------------------------ 时间线常量

    private const double TypeStartMs = 260;       // 第一字之前留给光标淡入
    private const double GreetingCharMs = 180;    // 问候语逐字间隔
    private const double GreetingPauseMs = 260;   // 问候语打完后的停顿
    private const double CommaLeadMs = 100;       // 逗号到称呼首字
    private const double NameCharMs = 66;         // 称呼逐字间隔上限
    private const double NameTotalMaxMs = 420;    // 称呼整段的最长时间
    private const double SubtitleDelayMs = 120;   // 打完到副标题淡入
    private const double SubtitleFadeMs = 280;
    private const double BlinkLeadMs = 120;       // 打完到光标开始闪烁
    private const double FollowTauMs = 28;        // 行居中跟随的时间常数

    // ------------------------------------------------------------------ 排版常量（平面 DIP，经 S 缩放）

    private const double TitleSize = 44;
    private const double TitleLineHeight = 62;
    private const double FirstLineCenterY = -18; // 首行文字框中心（永不移动，后续行向下堆叠）
    private const double TitleMaxWidth = 770;
    private const int TitleMaxLines = 3;

    private const double SubtitleSize = 17;
    private const double SubtitleLineHeight = 26;
    private const double SubtitleMaxWidth = 620;
    private const int SubtitleMaxLines = 2;
    private const double SubtitleGap = 16;

    private const double CaretWidth = 2.5;
    private const double CaretGap = 5;
    private const double CaretUp = 37;   // 基线 - 37 … 基线 + 11
    private const double CaretDown = 11;
    private const double CaretHeight = CaretUp + CaretDown;
    private const double BlinkOnMs = 530;

    private static readonly double FirstLineTop = FirstLineCenterY - TitleLineHeight / 2; // -49

    // ------------------------------------------------------------------ 时间线脚本

    private readonly record struct TitleStep(double Time, double Width);

    private sealed class Script
    {
        public string Greeting = "";
        public string[] GreetingElements = [];
        public double[] GreetingTimes = [];
        public bool HasName;
        public string Title = "";
        public string[] NameElements = [];
        public double CommaMs;
        public double[] NameTimes = [];
        public double NameEndMs;
        public bool HasSubtitle;
        public string Subtitle = "";
        public double SubtitleStartMs;
        public double SettledMs;
        public double BlinkStartMs;
    }

    private static Script BuildScript(string greeting, string? name, string? subtitle)
    {
        var greetingElements = TextElements(greeting);
        var greetingTimes = new double[greetingElements.Length];
        for (var i = 0; i < greetingElements.Length; i++) greetingTimes[i] = TypeStartMs + i * GreetingCharMs;
        var greetingEnd = greetingTimes.Length > 0 ? greetingTimes[^1] : TypeStartMs;

        var script = new Script
        {
            Greeting = greeting,
            GreetingElements = greetingElements,
            GreetingTimes = greetingTimes,
        };

        if (!string.IsNullOrEmpty(name))
        {
            script.HasName = true;
            script.NameElements = TextElements(name);
            script.Title = greeting + "，" + name;
            script.CommaMs = greetingEnd + GreetingPauseMs;
            var count = script.NameElements.Length;
            var first = script.CommaMs + CommaLeadMs;
            var total = Math.Min(NameTotalMaxMs, count * NameCharMs);
            var interval = total / count;
            script.NameTimes = new double[count];
            for (var i = 0; i < count; i++) script.NameTimes[i] = first + i * interval;
            script.NameEndMs = script.NameTimes[^1];
        }
        else
        {
            script.Title = greeting;
            script.NameEndMs = greetingEnd + GreetingPauseMs;
        }

        script.HasSubtitle = !string.IsNullOrEmpty(subtitle);
        script.Subtitle = subtitle ?? string.Empty;
        script.SubtitleStartMs = script.NameEndMs + SubtitleDelayMs;
        script.SettledMs = script.HasSubtitle ? script.SubtitleStartMs + SubtitleFadeMs : script.NameEndMs;
        script.BlinkStartMs = script.NameEndMs + BlinkLeadMs;
        return script;
    }

    private static string[] TextElements(string text)
    {
        var list = new List<string>();
        var enumerator = StringInfo.GetTextElementEnumerator(text);
        while (enumerator.MoveNext()) list.Add(enumerator.GetTextElement());
        return list.ToArray();
    }

    private static string? CleanInline(string? text)
    {
        if (text is null) return null;
        var trimmed = text.Trim();
        if (trimmed.Length == 0) return null;
        var clean = true;
        foreach (var ch in trimmed)
        {
            if (char.IsControl(ch)) { clean = false; break; }
        }
        if (clean) return trimmed;
        var builder = new StringBuilder(trimmed.Length);
        foreach (var ch in trimmed) builder.Append(char.IsControl(ch) ? ' ' : ch);
        var result = builder.ToString().Trim();
        return result.Length == 0 ? null : result;
    }

    private static string? NormalizeName(string? name)
    {
        var clean = CleanInline(name);
        if (clean is null) return null;
        return clean.Equals("ZILUX2", StringComparison.OrdinalIgnoreCase) ? null : clean;
    }

    private static string? NormalizeSubtitle(string? subtitle) => CleanInline(subtitle);

    // 按时段给一组家常问候，每次启动随机挑一句，避免天天都是同一行字；第一项是该时段的代表问候。
    private static readonly string[][] GreetingPools =
    [
        ["夜深了", "夜深了呀", "夜深人静", "夜色正浓", "晚安之前"],
        ["早上好", "早安", "早上好呀", "新的一天", "晨光正好", "元气满满"],
        ["上午好", "上午好呀", "阳光正好", "状态在线", "顺顺利利"],
        ["中午好", "中午好呀", "午安", "小憩片刻", "暖暖阳光"],
        ["下午好", "下午好呀", "午后时光", "下午茶时间", "来杯咖啡"],
        ["晚上好", "晚上好呀", "辛苦一天了", "放松一下", "华灯初上"],
    ];

    internal static string Greeting(int hour) => GreetingPool(GreetingPeriod(hour))[0];

    private static int GreetingPeriod(int hour) => hour switch
    {
        < 5 => 0,
        < 9 => 1,
        < 11 => 2,
        < 14 => 3,
        < 18 => 4,
        _ => 5,
    };

    private static string[] GreetingPool(int period) => GreetingPools[period];

    private static string PickGreeting(int hour)
    {
        var pool = GreetingPool(GreetingPeriod(hour));
        return pool[Random.Shared.Next(pool.Length)];
    }

    // ------------------------------------------------------------------ 布局缓存

    private readonly record struct TextKey(string Text, Face Face, double Size, BrushId Brush);

    private sealed class TitleLine(FormattedText ft, double width)
    {
        public FormattedText Ft { get; } = ft;
        public double Width { get; } = width;
    }

    private sealed class TitleLayout(List<TitleLine> lines, double blockWidth, double lastLineWidth)
    {
        public List<TitleLine> Lines { get; } = lines;
        public double BlockWidth { get; } = blockWidth;
        public double LastLineWidth { get; } = lastLineWidth;
    }

    // ------------------------------------------------------------------ 实例状态

    private readonly Palette _palette;
    private readonly Script _script;
    private readonly Brush[] _brushes;

    private double _t;
    private double _lastFrameMs;
    private bool _clockStarted;
    private bool _resolved;
    private EventHandler? _frameHandler;
    private DispatcherTimer? _blinkTimer;

    private bool _layoutReady;
    private double _layoutPpd = double.NaN;
    private readonly Dictionary<TextKey, FormattedText> _textCache = new();
    private readonly Dictionary<string, TitleLayout> _titleLayouts = new(StringComparer.Ordinal);
    private double _titleBaseline;
    private List<TitleStep> _titleSteps = [];
    private TitleLayout _fullTitle = new([], 0, 0);
    private List<string> _subtitleLines = [];

    // ------------------------------------------------------------------ 构造

    internal Brush Paper { get; }

    internal WelcomeView(int hour, string? name, string? subtitle, bool dark, bool reduceMotion)
    {
        _palette = dark ? DarkPalette : LightPalette;
        Paper = FrozenBrush(_palette.Paper);
        _brushes = [FrozenBrush(_palette.Ink), FrozenBrush(_palette.Muted)];

        _script = BuildScript(PickGreeting(hour), NormalizeName(name), NormalizeSubtitle(subtitle));

        // 减少动效 / 系统关闭动画：直接定格完成稿，不起时钟、不画光标。
        _resolved = reduceMotion || !SystemParameters.ClientAreaAnimation;
        if (!_resolved)
        {
            Loaded += OnLoaded;
            Unloaded += OnUnloaded;
        }

        TextOptions.SetTextFormattingMode(this, TextFormattingMode.Ideal);
    }

    // ------------------------------------------------------------------ 时钟与生命周期

    private void OnLoaded(object? sender, RoutedEventArgs e)
    {
        if (_resolved) return;
        StartClock();
    }

    private void OnUnloaded(object? sender, RoutedEventArgs e)
    {
        UnhookClock();
        StopBlink();
    }

    private void StartClock()
    {
        if (_resolved || _frameHandler is not null || _blinkTimer is not null) return;
        _clockStarted = false;
        _frameHandler = OnFrame;
        CompositionTarget.Rendering += _frameHandler;
        InvalidateVisual();
    }

    private void OnFrame(object? sender, EventArgs e)
    {
        if (_resolved)
        {
            UnhookClock();
            return;
        }
        if (e is not RenderingEventArgs args) return;
        var now = args.RenderingTime.TotalMilliseconds;
        if (!_clockStarted)
        {
            // 第一帧只作基准：即使界面卡了一下，也不会跳过前面的打字。
            _clockStarted = true;
            _lastFrameMs = now;
            InvalidateVisual();
            return;
        }
        var dt = now - _lastFrameMs;
        _lastFrameMs = now;
        _t += Math.Clamp(dt, 0, 50);
        if (_t >= _script.SettledMs)
        {
            _t = _script.SettledMs;
            UnhookClock();
            StartBlink();
        }
        InvalidateVisual();
    }

    private void UnhookClock()
    {
        if (_frameHandler is null) return;
        CompositionTarget.Rendering -= _frameHandler;
        _frameHandler = null;
    }

    private void StartBlink()
    {
        if (_resolved || _blinkTimer is not null) return;
        var timer = new DispatcherTimer(DispatcherPriority.Normal)
        {
            Interval = TimeSpan.FromMilliseconds(BlinkOnMs),
        };
        timer.Tick += OnBlinkTick;
        _blinkTimer = timer;
        timer.Start();
    }

    private void OnBlinkTick(object? sender, EventArgs e)
    {
        if (_resolved)
        {
            StopBlink();
            return;
        }
        _t += BlinkOnMs;
        InvalidateVisual();
    }

    private void StopBlink()
    {
        if (_blinkTimer is null) return;
        _blinkTimer.Stop();
        _blinkTimer.Tick -= OnBlinkTick;
        _blinkTimer = null;
    }

    /// <summary>页面内容就绪时调用：立刻定格到完成稿（无光标），并停掉时钟。</summary>
    internal void FastForward()
    {
        if (_resolved) return;
        _resolved = true;
        UnhookClock();
        StopBlink();
        _t = _script.SettledMs;
        InvalidateVisual();
    }

    /// <summary>离线渲染/验收用：把画面停到动画的指定毫秒处。</summary>
    internal void Seek(double elapsedMs)
    {
        UnhookClock();
        StopBlink();
        _resolved = false;
        _t = Math.Max(0, elapsedMs);
        InvalidateVisual();
    }

    internal bool IsSettled => _resolved || _t >= _script.SettledMs;

    protected override void OnDpiChanged(DpiScale oldDpi, DpiScale newDpi)
    {
        base.OnDpiChanged(oldDpi, newDpi);
        _layoutReady = false;
        InvalidateVisual();
    }

    // ------------------------------------------------------------------ 取值工具

    private static double Clamp01(double value) => value <= 0 ? 0 : value >= 1 ? 1 : value;
    private static double QuadOut(double p) { p = Clamp01(p); return 1 - (1 - p) * (1 - p); }
    private static double CubicOut(double p) { p = Clamp01(p); var q = 1 - p; return 1 - q * q * q; }

    // ------------------------------------------------------------------ 文字与排版

    private FormattedText GetText(string text, Face face, double size, BrushId brush = BrushId.Ink)
    {
        var key = new TextKey(text, face, size, brush);
        if (_textCache.TryGetValue(key, out var cached)) return cached;
        var ft = new FormattedText(
            text, CultureInfo.CurrentUICulture, FlowDirection.LeftToRight,
            Faces[(int)face], size, _brushes[(int)brush], _layoutPpd);
        _textCache[key] = ft;
        return ft;
    }

    private static readonly HashSet<string> ClosingPunctuation =
        ["，", "。", "、", "！", "？", "：", "；", "」", "』", "）", "】", "》", "〉", "…", ",", ".", "!", "?", ":", ";"];

    /// <summary>按字素贪心折行；拉丁词优先整词换行，行首避开收尾标点，超出最大行时末行加省略号。</summary>
    private List<string> WrapLines(string text, Face face, double size, double maxWidth, int maxLines)
    {
        var lines = new List<string>();
        if (string.IsNullOrEmpty(text)) return lines;
        var elements = TextElements(text);
        var line = new StringBuilder();
        var index = 0;

        void FlushLine()
        {
            var value = line.ToString().TrimEnd();
            if (value.Length > 0) lines.Add(value);
            line.Clear();
        }

        while (index < elements.Length)
        {
            var element = elements[index];
            if (line.Length == 0)
            {
                if (element != " ") line.Append(element);
                index++;
                continue;
            }
            var candidate = line.ToString() + element;
            if (GetText(candidate, face, size).Width <= maxWidth || ClosingPunctuation.Contains(element))
            {
                line.Append(element);
                index++;
                continue;
            }
            if (lines.Count == maxLines - 1) break;
            // 拉丁词尽量不在词中断开：把当前行最后一个空格之后的词带到下一行，再重新判定。
            var current = line.ToString();
            var breakAt = current.LastIndexOf(' ');
            if (element != " " && breakAt > 0)
            {
                var head = current[..breakAt].TrimEnd();
                var tail = current[(breakAt + 1)..];
                if (head.Length > 0 && tail.Length > 0)
                {
                    lines.Add(head);
                    line.Clear();
                    line.Append(tail);
                    continue;
                }
            }
            FlushLine();
        }
        if (index < elements.Length)
        {
            var builder = new StringBuilder(line.ToString().TrimEnd());
            while (builder.Length > 0 && GetText(builder.ToString() + "…", face, size).Width > maxWidth)
            {
                var trimmed = TextElements(builder.ToString());
                builder.Clear();
                for (var i = 0; i < trimmed.Length - 1; i++) builder.Append(trimmed[i]);
            }
            builder.Append('…');
            lines.Add(builder.ToString());
        }
        else if (line.Length > 0)
        {
            FlushLine();
        }
        return lines;
    }

    private TitleLayout GetTitleLayout(string prefix)
    {
        if (_titleLayouts.TryGetValue(prefix, out var cached)) return cached;
        var lineTexts = WrapLines(prefix, Face.DisplayMedium, TitleSize, TitleMaxWidth, TitleMaxLines);
        var lines = new List<TitleLine>(lineTexts.Count);
        var blockWidth = 0.0;
        foreach (var text in lineTexts)
        {
            var ft = GetText(text, Face.DisplayMedium, TitleSize);
            lines.Add(new TitleLine(ft, ft.Width));
            if (ft.Width > blockWidth) blockWidth = ft.Width;
        }
        var layout = new TitleLayout(lines, blockWidth, lines.Count > 0 ? lines[^1].Width : 0);
        _titleLayouts[prefix] = layout;
        return layout;
    }

    private void EnsureLayout(double ppd)
    {
        if (_layoutReady && _layoutPpd.Equals(ppd)) return;
        _layoutReady = true;
        _layoutPpd = ppd;
        _textCache.Clear();
        _titleLayouts.Clear();

        _titleBaseline = GetText("早上好", Face.DisplayMedium, TitleSize).Baseline;

        _titleSteps = [];
        var prefix = new StringBuilder();
        for (var i = 0; i < _script.GreetingElements.Length; i++)
        {
            prefix.Append(_script.GreetingElements[i]);
            _titleSteps.Add(new TitleStep(_script.GreetingTimes[i], GetTitleLayout(prefix.ToString()).BlockWidth));
        }
        if (_script.HasName)
        {
            prefix.Append('，');
            _titleSteps.Add(new TitleStep(_script.CommaMs, GetTitleLayout(prefix.ToString()).BlockWidth));
            for (var i = 0; i < _script.NameElements.Length; i++)
            {
                prefix.Append(_script.NameElements[i]);
                _titleSteps.Add(new TitleStep(_script.NameTimes[i], GetTitleLayout(prefix.ToString()).BlockWidth));
            }
        }

        _fullTitle = GetTitleLayout(_script.Title);
        _subtitleLines = _script.HasSubtitle
            ? WrapLines(_script.Subtitle, Face.TextNormal, SubtitleSize, SubtitleMaxWidth, SubtitleMaxLines)
            : [];
    }

    // ------------------------------------------------------------------ 跟随算式（纯函数）

    private double TitleLagWidth(double t)
    {
        var width = 0.0;
        var lag = 0.0;
        for (var i = 0; i < _titleSteps.Count; i++)
        {
            var step = _titleSteps[i];
            if (t < step.Time) break;
            lag += (step.Width - width) * (1 - Math.Exp(-(t - step.Time) / FollowTauMs));
            width = step.Width;
        }
        return lag;
    }

    private string TitlePrefixAt(double t)
    {
        var script = _script;
        var length = 0;
        for (var i = 0; i < script.GreetingElements.Length; i++)
        {
            if (t < script.GreetingTimes[i]) break;
            length += script.GreetingElements[i].Length;
        }
        if (!script.HasName || length == 0) return script.Title[..length];
        if (t < script.CommaMs) return script.Title[..length];
        length += 1; // 全角逗号
        for (var i = 0; i < script.NameElements.Length; i++)
        {
            if (t < script.NameTimes[i]) break;
            length += script.NameElements[i].Length;
        }
        return script.Title[..length];
    }

    // ------------------------------------------------------------------ 渲染

    protected override void OnRender(DrawingContext dc)
    {
        var size = RenderSize;
        dc.DrawRectangle(Paper, null, new Rect(size));
        var width = size.Width;
        var height = size.Height;
        if (width <= 0 || height <= 0) return;

        var ppd = VisualTreeHelper.GetDpi(this).PixelsPerDip;
        EnsureLayout(ppd);

        var scale = Math.Clamp(Math.Min(width / 1000.0, height / 630.0), 0.85, 1.15);

        dc.PushTransform(new TranslateTransform(width / 2, height / 2));
        dc.PushTransform(new ScaleTransform(scale, scale));
        if (_resolved)
        {
            DrawResolved(dc);
        }
        else
        {
            DrawFrame(dc, _t);
        }
        dc.Pop();
        dc.Pop();
    }

    private void DrawResolved(DrawingContext dc)
    {
        var baseline = FirstLineTop + _titleBaseline;
        DrawTitleLines(dc, _fullTitle, dx: 0, yOffset: 0, opacity: 1, baseline);
        if (_script.HasSubtitle)
        {
            DrawSubtitleLines(dc, SubtitleTop(_fullTitle.Lines.Count), opacity: 1);
        }
    }

    private void DrawFrame(DrawingContext dc, double t)
    {
        var script = _script;
        var baseline = FirstLineTop + _titleBaseline;

        var prefix = TitlePrefixAt(t);
        if (prefix.Length > 0)
        {
            var layout = GetTitleLayout(prefix);
            var lag = TitleLagWidth(t);
            var dx = (layout.BlockWidth - lag) / 2;
            DrawTitleLines(dc, layout, dx, 0, 1, baseline);
        }
        if (script.HasSubtitle && t >= script.SubtitleStartMs)
        {
            var progress = CubicOut(Clamp01((t - script.SubtitleStartMs) / SubtitleFadeMs));
            if (progress > 0)
            {
                DrawSubtitleLines(dc, SubtitleTop(_fullTitle.Lines.Count) + 6 * (1 - progress), progress);
            }
        }
        if (t >= 40)
        {
            DrawCaret(dc, t, baseline);
        }
    }

    private static double SubtitleTop(int titleLineCount) =>
        FirstLineTop + titleLineCount * TitleLineHeight + SubtitleGap;

    // ---- 标题与副标题 ----

    private static void DrawTitleLines(DrawingContext dc, TitleLayout layout, double dx, double yOffset, double opacity, double baseline)
    {
        if (layout.Lines.Count == 0) return;
        dc.PushOpacity(opacity);
        for (var i = 0; i < layout.Lines.Count; i++)
        {
            var line = layout.Lines[i];
            var x = dx - line.Width / 2;
            var y = baseline + i * TitleLineHeight - line.Ft.Baseline + yOffset;
            dc.DrawText(line.Ft, new Point(x, y));
        }
        dc.Pop();
    }

    private void DrawSubtitleLines(DrawingContext dc, double top, double opacity)
    {
        if (_subtitleLines.Count == 0) return;
        dc.PushOpacity(opacity);
        for (var i = 0; i < _subtitleLines.Count; i++)
        {
            var ft = GetText(_subtitleLines[i], Face.TextNormal, SubtitleSize, BrushId.Muted);
            dc.DrawText(ft, new Point(-ft.Width / 2, top + i * SubtitleLineHeight));
        }
        dc.Pop();
    }

    // ---- 光标 ----

    private void DrawCaret(DrawingContext dc, double t, double baseline)
    {
        var script = _script;
        var alpha = QuadOut(Clamp01((t - 40) / 160.0));
        if (t > script.BlinkStartMs)
        {
            var phase = (t - script.BlinkStartMs) % (BlinkOnMs * 2);
            if (phase >= BlinkOnMs) return;
        }
        if (alpha <= 0) return;

        double x;
        var caretBaseline = baseline;
        var prefix = TitlePrefixAt(t);
        if (prefix.Length == 0)
        {
            x = 0;
        }
        else
        {
            var layout = GetTitleLayout(prefix);
            var lag = TitleLagWidth(t);
            var dx = (layout.BlockWidth - lag) / 2;
            x = dx + layout.LastLineWidth / 2 + CaretGap;
            if (layout.Lines.Count > 1)
            {
                caretBaseline = baseline + (layout.Lines.Count - 1) * TitleLineHeight;
            }
        }

        var rect = new Rect(x - CaretWidth / 2, caretBaseline - CaretUp, CaretWidth, CaretHeight);
        dc.PushOpacity(alpha);
        dc.DrawRoundedRectangle(_brushes[(int)BrushId.Ink], null, rect, CaretWidth / 2, CaretWidth / 2);
        dc.Pop();
    }
}
