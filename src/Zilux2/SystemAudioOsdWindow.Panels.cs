using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using Zilux2.Audio;

namespace Zilux2;

public partial class SystemAudioOsdWindow
{
    private enum IslandPanel { Playback, Volume, Mixer, Output }
    private IslandPanel? _panel;
    private bool HasPanel => _panel.HasValue && IsVisible && !_hiding;
    private bool _selectingPlayback;
    private bool _readingVolume;
    private long _panelRevision;
    private int _pageDirection;
    private int? _reportedAppVolume;
    private bool _appMuted;
    internal event Action? PlaybackPanelRequested;
    internal event Action<string>? AppCommandRequested;
    internal event Action? OutputChanged;
    internal Func<double?>? AppVolumeRequested { get; set; }

    internal void OpenIsland() => SelectPanel(IslandPanel.Playback);

    private void OnSelectPanel(object sender, RoutedEventArgs e)
    {
        if (sender is Button { Tag: string tag } && Enum.TryParse<IslandPanel>(tag, out var panel))
        {
            SelectPanel(panel);
        }
    }

    private void SelectPanel(IslandPanel panel)
    {
        if (!CanPresent || _closed) return;
        CancelCollapseTimer();
        try
        {
            if (HasPanel && _panel == panel)
            {
                if (panel == IslandPanel.Output) RefreshDevices();
                if (panel == IslandPanel.Volume) RefreshVolume();
                RestartDismissTimer(5000, _generation);
                return;
            }
            _pageDirection = _panel is { } previous ? Math.Sign((int)panel - (int)previous) : 0;
            switch (panel)
            {
                case IslandPanel.Playback:
                    _selectingPlayback = true;
                    PlaybackPanelRequested?.Invoke();
                    SetTrackHover(true);
                    RestartDismissTimer(5000, _generation);
                    break;
                case IslandPanel.Mixer:
                    OpenMixer();
                    break;
                case IslandPanel.Volume:
                    var volumeVisible = PrepareMode();
                    VolumePanel.Visibility = Visibility.Visible;
                    PresentPanel(panel, volumeVisible);
                    RefreshVolume();
                    break;
                case IslandPanel.Output:
                    var outputVisible = PrepareMode();
                    OutputPanel.Visibility = Visibility.Visible;
                    PresentPanel(panel, outputVisible);
                    RefreshDevices();
                    break;
            }
        }
        catch (Exception ex)
        {
            HostLog.Warn($"[osd] panel {panel}: {ex.Message}");
        }
        finally
        {
            _pageDirection = 0;
            _selectingPlayback = false;
        }
    }

    private void PresentPanel(IslandPanel panel, bool wasVisible)
    {
        SetPanel(panel);
        if (_pageDirection == 0) Present(wasVisible, TrackExpandedWidth, TrackExpandedHeight, 5000);
        else RestartDismissTimer(5000, _generation);
        SetInteractive(true);
    }

    private void SetPanel(IslandPanel? panel)
    {
        _panelRevision++;
        _panel = panel;
        if (panel.HasValue) PositionPages(panel.Value, _pageDirection);
        LayoutNavigation(Shell.Height);
    }

    private void LayoutNavigation(double height)
    {
        // 反向收起时底栏沿高度退场，先释放点击区域。
        Navigation.Opacity = Blend(height, 159, 207);
        NavigationShift.Y = Math.Max(-40, (height - TrackExpandedHeight) * .70);
        Navigation.IsHitTestVisible = _panel.HasValue && Navigation.Opacity > .85 && !_hiding;
    }

    // 枚举端点和音频会话在后台进行。换页、重复刷新或用户刚写入的新值均使旧结果失效。
    private async Task ReadPanelAsync<T>(IslandPanel panel, Func<T> read, Action<T> apply)
    {
        var revision = ++_panelRevision;
        try
        {
            var value = await Task.Run(read);
            if (!_closed && HasPanel && _panel == panel && revision == _panelRevision)
            {
                apply(value);
            }
        }
        catch (Exception ex)
        {
            HostLog.Warn($"[osd] read {panel}: {ex.Message}");
        }
    }

    private void RefreshVolume()
    {
        RefreshAppVolume();
        _ = ReadPanelAsync(IslandPanel.Volume, () =>
        {
            var ok = SystemAudioOutputService.TryGetDefaultVolume(out var level, out var muted);
            return (ok, level, muted);
        }, state =>
        {
            if (MasterSlider.IsMouseCaptureWithin) return;
            _readingVolume = true;
            try
            {
                MasterSlider.IsEnabled = MasterMute.IsEnabled = state.ok;
                MasterSlider.Value = state.level * 100;
                MasterMute.Content = state.muted ? "恢复" : "静音";
                MasterValue.Text = !state.ok ? "暂无输出设备" : state.muted ? "已静音" : $"{state.level * 100:0}%";
            }
            finally
            {
                _readingVolume = false;
            }
        });
    }

    private void OnMasterChanged(object sender, RoutedPropertyChangedEventArgs<double> e)
    {
        if (_readingVolume || _panel != IslandPanel.Volume || _hiding) return;
        _panelRevision++;
        if (!SystemAudioOutputService.TrySetDefaultVolume((float)(e.NewValue / 100), false))
        {
            RefreshVolume();
            return;
        }
        MasterValue.Text = $"{e.NewValue:0}%";
        MasterMute.Content = "静音";
    }

    private void OnMasterMute(object sender, RoutedEventArgs e)
    {
        if (SystemAudioOutputService.TryGetDefaultVolume(out var level, out var muted))
        {
            SystemAudioOutputService.TrySetDefaultVolume(level, !muted);
        }
        RefreshVolume();
    }

    private void RefreshAppVolume()
    {
        var percent = _reportedAppVolume ?? (AppVolumeRequested?.Invoke() is double volume
            ? (int)Math.Round(volume * 100) : (int?)null);
        AppValue.Text = _appMuted ? "已静音" : percent is null ? "—" : $"{percent}%";
        AppMute.Content = _appMuted ? "恢复" : "静音";
    }

    private void OnAppCommand(object sender, RoutedEventArgs e)
    {
        if (sender is Button { Tag: string command }) AppCommandRequested?.Invoke(command);
    }

    private void RefreshDevices() =>
        _ = ReadPanelAsync(IslandPanel.Output, SystemAudioOutputService.List, ApplyDevices);

    private void ApplyDevices(IReadOnlyList<SystemAudioOutputDevice> devices)
    {
        DeviceList.Children.Clear();
        OutputTitle.Text = devices.Count == 0 ? "暂无可用输出设备" : "系统输出";
        foreach (var device in devices.OrderByDescending(item => item.IsDefault))
        {
            // 设备名与页标题、混音行共用左边线，默认标记固定在末列。
            var line = new Grid { Margin = new Thickness(8, 0, 8, 0) };
            line.Children.Add(new TextBlock
            {
                Text = device.Name,
                TextTrimming = TextTrimming.CharacterEllipsis,
                VerticalAlignment = VerticalAlignment.Center,
                Margin = new Thickness(0, 0, 24, 0)
            });
            if (device.IsDefault)
            {
                var check = new System.Windows.Shapes.Path
                {
                    Data = Geometry.Parse("M1,7 L5,11 L14,2"),
                    StrokeThickness = 2,
                    StrokeLineJoin = PenLineJoin.Round,
                    StrokeStartLineCap = PenLineCap.Round,
                    StrokeEndLineCap = PenLineCap.Round,
                    HorizontalAlignment = HorizontalAlignment.Right,
                    VerticalAlignment = VerticalAlignment.Center
                };
                check.SetResourceReference(System.Windows.Shapes.Shape.StrokeProperty, "BlueInk");
                line.Children.Add(check);
            }
            var entry = new Button
            {
                Style = (Style)FindResource("Segment"),
                Content = line,
                HorizontalContentAlignment = HorizontalAlignment.Stretch,
                Height = 28,
                Margin = new Thickness(0, 1, 0, 1),
                ToolTip = device.Name
            };
            if (device.IsDefault) entry.SetResourceReference(Control.BackgroundProperty, "ButtonWash");
            entry.Click += (_, _) =>
            {
                if (device.IsDefault) return;
                if (SystemAudioOutputService.SetDefault(device.Id))
                {
                    OutputChanged?.Invoke();
                    RefreshDevices();
                }
                else OutputTitle.Text = "切换失败，请检查输出设备";
            };
            DeviceList.Children.Add(entry);
        }
    }
}
