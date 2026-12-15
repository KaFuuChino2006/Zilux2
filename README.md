<div align="center">

# Zilux2

**把听歌，变成看得见的画面。**

一款为 Windows 打造的桌面音乐播放器：接上网易云音乐、QQ 音乐与酷狗音乐，也能播放自己的本地曲库，<br>
再把歌词、封面和节奏，变成一整页会呼吸的画面。

<br>

[![最新版本](https://img.shields.io/github/v/release/KaFuuChino2006/Zilux2?style=flat-square&label=%E6%9C%80%E6%96%B0%E7%89%88%E6%9C%AC&color=4c8bf5)](https://github.com/KaFuuChino2006/Zilux2/releases/latest)
![平台](https://img.shields.io/badge/Windows%2010%20%2F%2011-x64-0067c0?style=flat-square)
![许可](https://img.shields.io/badge/license-AGPL--3.0-blue?style=flat-square)

**[下载最新版](https://github.com/KaFuuChino2006/Zilux2/releases/latest)** ·
[更新日志](https://github.com/KaFuuChino2006/Zilux2/releases) ·
[问题反馈](https://github.com/KaFuuChino2006/Zilux2/issues)

</div>

<img src="docs/assets/readme/home.gif" alt="Zilux2 首页演示：今日推荐、私人雷达、收藏与最近播放" width="100%">

<div align="center"><sub>首页把几个平台的推荐、收藏和最近播放摆在一起，打开就能接着听。</sub></div>

---

## 听歌，也看歌

点开封面，歌词不再是屏幕下方滚动的一行字，而是整页的舞台：字会自己出现、聚拢、散开，光影跟着节拍换气。

**零散**把手写体摊在纸上，词句浮起来又沉下去；**唱片**是一张转着的黑胶，唱针停在纹路里；**房间**让光从窗缝斜进来，歌词悬在空气里。

<img src="docs/assets/readme/lyrics-zhiye.gif" alt="零散效果：手写歌词浮在模糊封面上" width="100%">

<div align="center"><sub>零散 · 歌词像随手写在纸上，跟着歌一句一句浮出来。</sub></div>

<br>

<img src="docs/assets/readme/lyrics-vinyl.gif" alt="唱片效果：旋转的黑胶、唱臂与逐句歌词" width="100%">

<div align="center"><sub>唱片 · 唱盘按 BPM 转，暂停时唱臂抬起。</sub></div>

<br>

<img src="docs/assets/readme/lyrics-room.gif" alt="房间效果：3D 空间里的光柱与漂浮歌词" width="100%">

<div align="center"><sub>房间 · 一整个 3D 空间，光柱、尘埃和歌词一起缓慢移动。</sub></div>

---

## 还有更安静的两种

**重合**把歌词压在封面上，一层层叠出景深；不喜欢花哨，也可以选**关闭**，只留干净的磨砂歌词页和流畅的滚动歌词。

<img src="docs/assets/readme/lyrics-overlap.gif" alt="重合效果：歌词与封面叠在一起" width="100%">

<div align="center"><sub>重合 · 封面在背后慢慢虚化，歌词一层层落在上面。</sub></div>

**文闪**则把歌词拆成碎片，一句一句闪过，像 MV 里剪出来的字。

<img src="docs/assets/readme/lyrics-wenflash.gif" alt="文闪效果：碎片化的歌词与几何图形快速闪现" width="100%">

<div align="center"><sub>文闪 · 词句被拆开、错位、重新拼回，节奏跟着鼓点走。</sub></div>

**AM 样式**把封面摆在左边，歌词像唱片内页一样排在右边，配色从封面里取。

<img src="docs/assets/readme/lyrics-am.gif" alt="AM 样式：左侧封面、右侧多行歌词与柔和渐变背景" width="100%">

<div align="center"><sub>AM 样式 · 封面、歌名与歌词分栏排布，抬升与逐词点亮都可单独调。</sub></div>

另有**纯字**（墨迹落纸）、**几何**（流动的色块排版）与 **PV**（文字短片），每个效果都有独立设置与实时预览。

---

## 想调什么，就调什么

常用的开关都在快捷面板里：上一秒在调歌词效果，下一秒就能切到过渡、音效或下载，不用离开正在听的歌。

<img src="docs/assets/readme/quick.gif" alt="快捷设置面板：歌词、过渡、播放页之间切换" width="100%">

<div align="center"><sub>快捷设置 · 边听边调，改完立刻看到。</sub></div>

更细的选项在设置里：外观、动态壁纸、播放、音效、过渡、分析、模型、快捷键……

界面默认跟随 Windows 的浅色 / 深色设置，切回桌面再回来也会保持同步；也可以在 **设置 → 外观 → 明暗外观** 里固定为「浅色」或「深色」，或选择「自动定时」按本机时间自动切换——默认 07:00 进入浅色、19:00 进入深色，两个时刻都可改，也支持浅色时段跨过午夜，界面会提示当前时段和下一次切换的倒计时。还可以选择「跟随日出日落」：通过免费的 Open-Meteo 预报接口获取所在地的日出、日落时刻，日出后用浅色、日落后用深色；默认按网络出口自动定位到城市级，也可以手动搜索城市，界面会显示地点、更新时间与下一次切换。预报需要联网且无需 API 密钥；获取失败时保留上次成功缓存，没有缓存则暂时回退到本机的 07:00 / 19:00，不会阻断应用使用。自动切换与手动切换明暗时整页会平滑淡入淡出；开启应用的「减少动效」或 Windows 的「减少动态效果」时改为即时切换。明暗只切换界面的底色、文字和控件对比度，不改版式、壁纸设置或歌词效果；若另行开启了「跟随歌曲封面」控制色或壁纸的深色/浅色外观联动，它们会按各自设置响应明暗变化。

<img src="docs/assets/readme/settings.gif" alt="设置界面演示：外观、动态壁纸、过渡与快捷键分区" width="100%">

<div align="center"><sub>设置 · 分区切换，每一页都有说明文字，不用猜。</sub></div>

---

## 桌面，也是你的舞台

把画面铺到桌面上：壁纸层垫在桌面图标下面，歌词浮在壁纸之上，切歌、暂停都会同步。
不想让桌面被占满，也可以只开「桌面歌词」——一行一行，安静地待在那里。

---

## 切歌，不必断

下一首不是「停一下再开始」，而是从当前这首慢慢化过去：先对齐速度，再对齐鼓点，最后让新歌的第一句歌词正好落在拍上。

人声和伴奏会被分开处理，过渡时人声不会忽然变薄；如果这一首有六条分轨（人声、鼓、贝斯、吉他、钢琴、其他），还会走更细的 V3 过渡。模型下载好之后，这些都在后台自动完成。

---

## 下载

| | |
| --- | --- |
| **安装包**（推荐） | [`Zilux2-Setup-x.y.z.exe`](https://github.com/KaFuuChino2006/Zilux2/releases/latest) — 双击安装，自动创建开始菜单与桌面快捷方式，可从应用内更新 |
| **便携版** | [`Zilux2-Portable-x.y.z.zip`](https://github.com/KaFuuChino2006/Zilux2/releases/latest) — 解压即用，不写注册表，适合放在 U 盘或移动硬盘 |

系统要求：Windows 10 / 11（64 位），需要 WebView2 运行时（Win11 自带，Win10 通常已随 Edge 安装）。

> 安装包暂未做代码签名，首次运行时 Windows 可能弹出「已保护你的电脑」——点「更多信息 → 仍要运行」即可。

---

## 常见问题

**在线歌曲放不出来？**
在线曲目受平台版权和账号权益限制：没登录、会员过期或该地区无版权时，界面会直接说明原因，换一首或登录后再试。

**模型是干什么的？**
「人声分离」和「六轨分离」两个模型用来做切歌过渡与分轨，随安装包一起提供。设置 → 模型 里能看到它们是否就绪，也可以单独重新下载或校验；有 NVIDIA 显卡时可以在同一页把推理切到 GPU，没有就自动留在 CPU。

**关掉窗口音乐就停了？**
默认关闭窗口会收进托盘继续播放；右键托盘图标可以恢复窗口或退出。

---

## 关于这个项目

Zilux2 以 **GNU Affero General Public License v3.0（AGPL-3.0）** 开源，见 [`LICENSE`](LICENSE)：可以自由使用、修改、分发；分发修改版、或通过网络提供修改版功能时，需要保留原作者版权声明、标注修改日期并提供完整对应源码。

「拼合」使用 Zilux2 的拼贴渲染器。「纯字」的渲染实现仍移植自 [Folia](https://github.com/chthollyphile/folia-major)（AGPL-3.0），版权归原作者所有，详见 [`THIRD-PARTY-NOTICES.md`](THIRD-PARTY-NOTICES.md)。

### 开源模型与运行库

人声分离与六轨分离使用的是开源模型权重，模型本身按其上游许可分发，不受本项目 AGPL-3.0 覆盖：

| 模型 / 组件 | 用途 | 来源与许可 |
| --- | --- | --- |
| **HTDemucs / Demucs v4** | 分轨分离算法与权重 | [facebookresearch/demucs](https://github.com/facebookresearch/demucs) · Meta AI Research · **MIT** |
| `htdemucs_6s_fp32.onnx` | 六轨分离（人声 / 鼓 / 贝斯 / 吉他 / 钢琴 / 其他） | [StemSplitio/htdemucs-6s-onnx](https://huggingface.co/StemSplitio/htdemucs-6s-onnx) 提供的 ONNX 转换 · **MIT** |
| `htdemucs-dft-fp16-transparent.onnx` | 人声 / 伴奏分离 | 由本项目分发，源自 Demucs v4 `htdemucs` 权重 · **MIT** |
| **ONNX Runtime** | 模型推理 | [microsoft/onnxruntime](https://github.com/microsoft/onnxruntime) · **MIT** |
| **NVIDIA CUDA / cuDNN** 运行库 | 可选的 GPU 推理组件 | 由用户主动下载，遵循 NVIDIA 各自的许可条款，不随安装包分发 |

模型权重仅用于本地音频分轨推理，不包含训练数据集；分离结果只在你自己的机器上播放。完整清单见 [`THIRD-PARTY-NOTICES.md`](THIRD-PARTY-NOTICES.md)。

项目由 AI 全程参与开发，动效与边角场景难免有疏漏，遇到问题欢迎提 [Issue](https://github.com/KaFuuChino2006/Zilux2/issues)。

<details>
<summary>给开发者的入口</summary>

- 宿主：.NET 10 + WPF + WebView2；前端：Vite + TypeScript，自研 Canvas / Three.js 渲染
- 本地开发：`cd web && pnpm dev`（`?mock=1` 为无宿主演示模式）
- 构建与发版：`tools/build.ps1`、`tools/publish.ps1`、`tools/release.ps1`；推送 `v*` tag 后由 GitHub Actions 产出安装包与便携版
- 接口与设计文档：`docs/`（宿主消息协议、在线音乐 API、设置模型、更新通道、节拍分析等）
- 配置目录：`%LOCALAPPDATA%\Zilux2\`（`settings.json`、`account.json`、`logs\host.log`、`models\`）

</details>
