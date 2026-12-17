# 桌面音频胶囊（Acrylic OSD）

屏幕上方居中的暖白磨砂玻璃胶囊，统一承载设备切换、音量反馈、后台歌曲卡和逐应用混音。原来的设备切换 / 应用音量胶囊仍保持点击穿透；歌曲卡、系统音量和混音卡是独立交互形态。

## 形态与操作

| 形态 | 触发 | 外观与交互 |
| --- | --- | --- |
| 设备切换 | 快捷键、设置页、页面 `setDefault`、外部默认设备轮询 | 单行显示旧设备 → 新设备，自动收起 |
| 应用音量 | 页面 `appVolume` 消息 | 紧凑的 188×46 音量条，连续变化不重播入场 |
| 系统音量 | 音量增/减/静音键 | 232×46 系统音量/静音条；安装低位键盘钩子后接管音量键，安装失败回退 Windows 原生 OSD |
| 歌曲卡（收起） | 后台切歌、播放状态或进度更新 | 440×46：真实封面、标题、歌手或当前歌词、5 根实时输出频谱、时间、播放状态；长标题在视口内无缝循环滚动 |
| 歌曲卡（悬停） | 鼠标进入歌曲卡且未在拖进度 | 440×106：标题/歌手/当前歌词，以及上一首、播放暂停、下一首、可点击拖动进度条、回到 Zilux2 主窗口；指针离开后收回并延迟收起 |
| 过渡中 | `media.transitioning === true` | 歌曲卡状态显示“过渡中”，底部显示过渡进度；交互窗口延长 |

- 逐应用混音：点击系统音量胶囊打开；最多 6 路真实音频会话，显示应用名、可调音量百分比、静音状态和实时峰值条（峰值与音量是两个量）。滚轮 ±5% 调音量，点击行静音/解除静音；打开期间周期性刷新电平，指针离开后约 5s 自动收起。混音行按稳定会话 Key 匹配并按显示名排序，刷新只原地更新数值、不重建行；点击在 `PreviewMouseLeftButtonDown` 立即处理，修改以系统接口的实际成功结果为准，失败保留原状态并记录日志。
- 切歌命令来自播放器轮询：`PlaybackCommandRequested`（`toggle` / `prev` / `next`）、`SeekRequested`（0..1）、`OpenMainRequested` 由宿主转给页面或主窗口。
- 频谱只在歌曲卡可见且正在播放时开启：`OsdSpectrumMonitor` 持续读取默认渲染端点的 WASAPI loopback 以排空缓冲，FFT 与 UI 派发限速为约 45fps（实测约 33fps），`AudioAnalyzer` 压成 5 段带阻尼的律动条，WPF 以 95ms 缓出插值补足显示刷新；胶囊隐藏即停止捕获。

## Acrylic 与坐标

- 独立 Topmost 工具窗，`WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE` 始终保留；非交互形态额外保持 `WS_EX_TRANSPARENT`。进入歌曲/系统音量/混音交互时只取消穿透，**不抢前台焦点**。
- Acrylic 由 `OsdAcrylicCapture` 实现：胶囊 HWND 注册 `WDA_EXCLUDEFROMCAPTURE` 后 BitBlt 背后的桌面（背景本身是高斯模糊，常规取景限为约 160ms 一帧；外壳宽高变形期间暂停重拍，只移动本地背景 Frame），后台缩半、提饱和，WPF `BlurEffect` 模糊，叠细颗粒与 1px 高光边。`BackdropLayer` 始终覆盖整个 Stage，只通过固定的圆角 Clip 与独立 `BackdropBorder` 移动来匹配外壳，取景图固定在窗口坐标系，不再随外壳宽度变化反复重算缩放。取景失败回退当前应用主题的底色。
- 灵动岛的两套配色由 `OsdGlassTheme` 统一管理，跟随 Zilux2「外观 → 明暗外观」（跟随系统 / 浅色 / 深色），不按桌面壁纸亮度自动翻转：深色用暗蓝玻璃底、近白文字与浅蓝高光；浅色用暖白玻璃底、深蓝文字与白色标签高光。桌面帧在后端按当前应用明暗定向收敛对比度（深色压暗亮桌面，浅色提亮暗桌面）；切换主题会立即换用新前景与回退底并重新取景，在途旧主题帧会被丢弃。页面在 `chromeColor` 消息附带解析后的 `theme`，宿主同时监听 Windows `UserPreferenceChanged`，在「跟随系统」且页面隐藏时兜底同步。
- **English.** The desktop island owns two palettes in `OsdGlassTheme`, driven by Zilux2's Appearance → Light/Dark mode selection rather than by wallpaper brightness. Dark uses a deep-blue glass base with near-white text and pale-blue highlights; light uses a warm-white glass base with deep-blue text and light tab highlights. Captured desktop frames are steered darker behind the dark glass and brighter behind the light glass. A theme switch immediately swaps foreground/fallback colors and recaptures, discarding in-flight frames from the previous theme. The page includes the resolved `theme` in `chromeColor`, and the host also listens for Windows `UserPreferenceChanged` to stay in sync while hidden in System mode.
- 取景窗口按胶囊当前宽高加边距扩展，跟随歌曲悬停、混音列表高度变化；取景期间不把 OSD 自身画进背景。
- 位置：固定在主屏 `WorkArea` 顶部水平居中，`Top = WorkArea.Top + 26`，坐标为整数 DIP。主窗口在前台时不上报切歌 OSD，最小化后仍显示。

## 动画与排布

- 所有形态共用同一个 `Shell` 外壳及其当前宽高；窗口、`Stage` 和内容层在几何变形期间不会先缩到目标尺寸再等外壳追上来。收起或变矮时，窗口与 `Stage` 先保留较大的中间高度，等外壳动画完成后再一起落位，因此圆角玻璃、桌面取景和子元素始终使用同一裁剪边界。
- 歌曲卡悬停只向下展开，不改变宽度或顶栏布局。封面与标题固定在 46 px 行内；标题从统一的 17 px 行高和 `y=11` 附近基线起排，三行固定行高为 17/13/13 px；文本列右缘留出 6px，再进入独立的 48px 频谱列。收起时显示标题与当前歌词（没有歌词时显示艺术家）两行；只有外壳实际高度达到 54.5 px 才切换为标题/艺术家/歌词三行，避免第三行在过渡中出现半截文字。整机频谱是 5 根 4px 宽、3px 等距的固定栅格柱，不再按根分配不同宽度或间距。
- 歌曲底栏进度条从标题列左侧起笔：`ProgressTrack` 在内容区 `Margin(46,39,16,0)`，与封面右缘保持 10px 留白，起笔和标题/歌词左缘对齐；填充宽度为 `targetWidth - 98`。封面、标题文字的垂直位置不随悬停或进度变化。
- 歌曲卡展开 240 ms、收回 210 ms；播放控件默认延后 185 ms（收起途中重入则 55 ms）再淡入并滑入 105 ms，等外壳接近完整高度后才显示，离开时 80 ms 淡出。延迟期间控件的基值保持透明，结束后才落回可见，避免提前亮起却被圆角底边裁切。标题不参与控件或外壳的位移，封面、频谱、时间块和右侧状态各自保持固定列宽。
- 从其他形态切换到歌曲卡、设备切换卡或混音卡时，先用约 220 ms 把外壳宽高连续变为目标尺寸，再让新内容原地淡入约 160 ms；形态切换期间不会用旧外壳裁剪新卡片。首次弹出先完成外壳扩张，再显示文字。
- 歌曲进度、歌词或播放状态刷新只更新文字和进度，不重置外壳、顶栏或控件动画。指针在动画中来回进出时，新的动画从外壳当前实际宽高继续；过期的完成回调按代次丢弃。

## 数据与宿主链路

- 页面 → 宿主消息仍为 `{ v:1, type, payload }`，相关 `type` 为 `audioOutput` / `appVolume` / `media`。
- `media` 的 `coverUrl` 来自页面 `onlineArtwork`，宿主用 `SmtcArtwork.LoadImageAsync` 取图，取不到时退回首字封面。页面在 `player.ts` 的 `setState()` 上报曲目、歌词行、播放/进度变化。
- 主窗口边沿：`ShowSystemAudioOsd`、`ShowAppVolume`、`ShowSystemVolume`、`NotifyMediaTrack`、`UpdateDesktopLyrics`、`StartMixerRefresh`、`VolumeKeyHookService`；音量键在宿主处理并调用 `SystemAudioOutputService.TrySetDefaultVolume`，随后读回真实端点值显示。
- 会话枚举与控制在 `AudioSessionMixerService`：`IAudioSessionManager2` / `IAudioSessionControl2` / `ISimpleAudioVolume` / `IAudioMeterInformation`；默认端点音量在 `SystemAudioOutputService.TryGetDefaultVolume` / `TrySetDefaultVolume`。

## 文件

- `src/Zilux2/SystemAudioOsdWindow.xaml` / `.xaml.cs`
- `src/Zilux2/OsdGlassTheme.cs`
- `src/Zilux2/Interop/OsdAcrylicCapture.cs`
- `src/Zilux2/Audio/SystemAudioOutputService.cs`
- `src/Zilux2/Audio/AudioSessionMixerService.cs`
- `src/Zilux2/Audio/OsdSpectrumMonitor.cs`
- `src/Zilux2/Media/VolumeKeyHookService.cs`
- `src/Zilux2/MainWindow.xaml.cs`、`src/Zilux2/Interop/NativeMethods.cs`
- `web/src/ui/player.ts`、`web/src/core/bridge.ts`（原播放上报链路）

## 验证与已知限制

- 设置页“桌面胶囊（灵动岛）”可即时开关总开关、悬停播放控制、当前歌词、真实频谱、系统音量键接管、全屏避让、截图/录屏显示，并调节 1.5–6 秒停留时间；设置快照不合法时回落到默认值。关闭总开关会立即收起现有胶囊并屏蔽后续音频提示，关闭音量键接管会释放键盘钩子、恢复 Windows 原生反馈。
- “在截图和录屏中显示”（`showInScreenshots`）默认关闭：窗口保持 `WDA_EXCLUDEFROMCAPTURE`，不出现在系统截图、录屏与直播画面中。开启后用 `WDA_NONE` 撤掉捕获屏蔽，同时停用依赖排除自身的桌面取景，改用当前主题的常驻玻璃底色；关闭后恢复捕获排除并重新启用 Acrylic 取景。切换即时生效，在途旧取景帧会被丢弃。
- 宿主构建通过。临时 WPF 宿主（`.tmp/osd-lab`，不属于交付）在 Windows 11 96DPI 主屏实拍验证：歌曲收起/悬停、宽标题滚动首尾接缝、系统音量/静音、过渡、逐应用混音、深色背景，以及设置热更新、总开关/全屏屏蔽、停留时间重排和降级降噪路径；逐帧动画审计还检查了展开、离开、形态切换和混音卡变高时各帧的实际外壳尺寸、内容可见时机以及快速来回打断后的最终落位。
- 交互验证：真实鼠标命中在歌曲卡上验证过悬停展开、播放控制、拖动进度与移出收起；本轮混音行修复通过 WPF `PreviewMouseLeftButtonDown` / `PreviewMouseWheel` 路由事件在真实系统会话上验证：连续刷新后同一行对象保持不变，点击 OBS Studio 后系统真实 `Muted` 变为 `True`，滚轮将 1.00→0.95→1.00 并解除静音，最后恢复原音量/静音状态。频谱监视器 4 秒实测约 33 次/秒、进程总 CPU 约 0.2 秒（含启动开销）。
- 降级：Acrylic 取景失败保留当前应用主题的回退底（深色暗蓝 / 浅色暖白），不阻塞文字与控件；音频环回不可用时隐藏频谱并停止捕获，旧捕获实例的迟到帧会被丢弃，不抛到 UI；静音键丢失抬起事件后，下一次物理按压会自恢复；低位键盘钩子安装失败或设置关闭时使用原生音量键反馈；全屏检测异常时停止本次探测并解除已有抑制，保持胶囊可用。混音行只在系统接受音量/静音修改后更新界面数值。
- 外部（Windows 设置/音量合成器）切换默认设备依赖 2.5s 轮询；系统音量 OSD 当前由音量键触发，不监听鼠标拖动系统滑杆。
- 逐应用混音最多显示 6 路；应用名优先映射常见进程，其他显示进程名，不显示应用图标。
- 频谱是整机默认输出混音，不是 Zilux2 单独音轨；独占模式或捕获不可用时隐藏频谱条，歌曲卡其余部分照常工作。
- 全屏避让只认盖住整块显示器的外部前台窗口；最大化的 Zilux2、桌面和任务栏不算。退出全屏后由下一条 OSD 事件恢复显示。
- DDC/CI 屏幕亮度、Windows 通知镜像尚未接入；安装目录里的 `Zilux2.exe` 是单文件发布产物，宿主改动需重新 publish 才会生效。
