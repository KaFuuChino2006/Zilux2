using System.Diagnostics;
using System.Windows;
using System.Windows.Media;

namespace Zilux2;

public partial class SystemAudioOsdWindow
{
    // 对阻尼振子求解析解。改目标时保留当前速度，不依赖刷新率或前一段动画的时长。
    private sealed class Spring
    {
        public double Value { get; private set; }
        public double Velocity { get; private set; }
        public double Target { get; private set; }
        private double _decay;
        private double _frequency;

        public void Reset(double value)
        {
            Value = Target = value;
            Velocity = 0;
        }

        public void Aim(double target, double decay, double frequency)
        {
            Target = target;
            _decay = decay;
            _frequency = frequency;
        }

        public bool Step(double seconds, double tolerance = .08)
        {
            var delta = Value - Target;
            if (delta == 0 && Velocity == 0) return false;
            var angle = _frequency * seconds;
            var fade = Math.Exp(-_decay * seconds);
            var s = fade * Math.Sin(angle) / _frequency;
            var c = fade * Math.Cos(angle);
            Value = Target + delta * c + (Velocity + _decay * delta) * s;
            Velocity = Velocity * (c - _decay * s) -
                delta * (_frequency * _frequency + _decay * _decay) * s;
            if (Math.Abs(Value - Target) > tolerance || Math.Abs(Velocity) > tolerance * 32) return true;
            Reset(Target);
            return false;
        }
    }

    private sealed class PageMotion
    {
        public readonly FrameworkElement View;
        public readonly Spring Weight = new();
        private readonly TranslateTransform _offset = new();
        private readonly RectangleGeometry _visibleStrip = new();

        public PageMotion(FrameworkElement view)
        {
            View = view;
            view.RenderTransform = _offset;
        }

        public void Reset(bool selected)
        {
            Weight.Reset(selected ? 1 : 0);
            _offset.X = 0;
            View.Clip = null;
            View.Opacity = Weight.Value;
            View.IsHitTestVisible = selected;
        }

        public void Aim(bool selected)
        {
            Weight.Aim(selected ? 1 : 0, 20.5, 14);
            View.IsHitTestVisible = false;
        }

        // 所有页使用相同的弹簧参数，权重之和始终为 1。两页之间保持固定间距，
        // 连点三页时中间页只显示自己的区间，既不压住相邻页，也无需重置动画。
        public void Place(double before, double after)
        {
            const double travel = TrackExpandedWidth - 8;
            var coverage = Math.Clamp(Weight.Value, 0, 1);
            _offset.X = travel * (before - after);
            View.Opacity = Math.Sqrt(coverage);
            View.IsHitTestVisible = Weight.Target == 1 && coverage >= .95;
            if (before > .001 && after > .001)
            {
                _visibleStrip.Rect = new Rect(travel * after - 4 - View.Margin.Left, 0,
                    Math.Max(0, travel * coverage - 16), TrackExpandedHeight);
                View.Clip = _visibleStrip;
            }
            else View.Clip = null;
        }
    }

    private readonly Spring _widthMotion = new();
    private readonly Spring _heightMotion = new();
    private readonly Spring _selection = new();
    private readonly Spring _selectionTail = new();
    private readonly PageMotion[] _pages;
    private Action? _surfaceSettled;
    private bool _pagesMoving;
    private bool _rendering;
    private long _lastFrame;
    private double TabWidth => (Navigation.Width - 8) / _pages.Length;

    private void StartMotion()
    {
        if (!SystemParameters.ClientAreaAnimation)
        {
            RenderMotion(2);
            return;
        }
        if (_rendering) return;
        _rendering = true;
        _lastFrame = Stopwatch.GetTimestamp();
        CompositionTarget.Rendering += OnMotionFrame;
    }

    private void StopMotion()
    {
        if (!_rendering) return;
        CompositionTarget.Rendering -= OnMotionFrame;
        _rendering = false;
    }

    private void OnMotionFrame(object? sender, EventArgs e)
    {
        var now = Stopwatch.GetTimestamp();
        var seconds = (now - _lastFrame) / (double)Stopwatch.Frequency;
        if (seconds < .001) return;
        _lastFrame = now;
        RenderMotion(Math.Min(seconds, .05));
    }

    private void RenderMotion(double seconds)
    {
        if (_pagesMoving)
        {
            _pagesMoving = false;
            foreach (var page in _pages) _pagesMoving |= page.Weight.Step(seconds, .00045);
            var before = 0d;
            foreach (var page in _pages)
            {
                page.Place(before, 1 - before - page.Weight.Value);
                before += page.Weight.Value;
            }
            var selecting = _selection.Step(seconds) | _selectionTail.Step(seconds);
            _pagesMoving |= selecting;
            // 指示块的尾端稍慢。保持圆角半径和文字尺寸固定，只有边缘跟随速度伸展。
            var lead = _selection.Value;
            var tail = lead + Math.Clamp((_selectionTail.Value - lead) * .4, -18, 18);
            var limit = TabWidth * (_pages.Length - 1);
            double Edge(double x) => x < 0 ? 2 * Math.Tanh(x / 2) :
                x > limit ? limit + 2 * Math.Tanh((x - limit) / 2) : x;
            var left = Edge(Math.Min(lead, tail));
            SelectionShift.X = left;
            SelectionFace.Width = TabWidth + Edge(Math.Max(lead, tail)) - left;
            if (!_pagesMoving)
            {
                ContentLayer.OpacityMask = null;
                if (!_trackMode) StopTitleScroll();
                if (_panel != IslandPanel.Volume) VolumePanel.Visibility = Visibility.Collapsed;
                if (_panel != IslandPanel.Output) OutputPanel.Visibility = Visibility.Collapsed;
            }
        }

        if (_surfaceSettled is not null)
        {
            var moving = _widthMotion.Step(seconds, .22) | _heightMotion.Step(seconds, .22);
            Shell.Width = Math.Clamp(_widthMotion.Value, MinPillWidth, Width - 20);
            Shell.Height = Math.Clamp(_heightMotion.Value, CollapsedHeight - 2, MaxCardHeight);
            if (!moving)
            {
                var complete = _surfaceSettled;
                _surfaceSettled = null;
                complete();
            }
        }
        if (_surfaceSettled is null && !_pagesMoving) StopMotion();
    }

    private void PositionPages(IslandPanel panel, int direction)
    {
        int index = (int)panel;
        double target = index * TabWidth;
        if (direction == 0)
        {
            if (_pagesMoving && _pages[index].Weight.Target == 1) return;
            ContentLayer.OpacityMask = null;
            _pagesMoving = false;
            for (int i = 0; i < _pages.Length; i++) _pages[i].Reset(i == index);
            _selection.Reset(target);
            _selectionTail.Reset(target);
            SelectionFace.Width = TabWidth;
            SelectionShift.X = target;
            return;
        }

        for (int i = 0; i < _pages.Length; i++) _pages[i].Aim(i == index);
        _selection.Aim(target, 20.5, 17);
        _selectionTail.Aim(target, 18, 11);
        ContentLayer.OpacityMask = (Brush)FindResource("PageEdges");
        _pagesMoving = true;
        StartMotion();
    }

    private void MorphSurface(double fromWidth, double fromHeight, double toWidth, double toHeight,
        Action completed)
    {
        if (_surfaceSettled is null || !IsVisible)
        {
            _widthMotion.Reset(fromWidth);
            _heightMotion.Reset(fromHeight);
        }

        // 宽度先舒展，高度稍后跟上。收起时增加阻尼以保护紧凑态文字的边距。
        var opening = toHeight > fromHeight;
        var wideTravel = Math.Abs(fromWidth - toWidth) > 220;
        // 同比降低外壳的衰减率和频率，保留回弹比例和切页速度。
        var pace = _hiding ? .56 : opening || fromWidth < toWidth ? .60 : .72;
        _widthMotion.Aim(toWidth, pace * (_hiding ? 32 : wideTravel ? 20 : 16.5), pace * (_hiding ? 16 : 20));
        _heightMotion.Aim(toHeight, pace * (_hiding ? 32 : opening ? 15.5 : 20), pace * (opening ? 18.2 : 13.8));
        _surfaceSettled = completed;
        _acrylicQuietUntil = Stopwatch.GetTimestamp() + Stopwatch.Frequency / 3;
        Shell.Width = fromWidth;
        Shell.Height = fromHeight;
        SyncClip(fromWidth, fromHeight);
        StartMotion();
    }
}
