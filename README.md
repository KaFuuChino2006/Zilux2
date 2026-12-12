<div align="center">

# Zilux2

**把听歌，变成看得见的画面。**

一款为 Windows 打造的桌面音乐播放器：接上网易云音乐与 QQ 音乐，也能播放自己的本地曲库，<br>
再把歌词、封面和节奏，变成一整页会呼吸的画面。

<br>

[![最新版本](https://img.shields.io/github/v/release/KaFuuChino2006/Zilux2?style=flat-square&label=%E6%9C%80%E6%96%B0%E7%89%88%E6%9C%AC&color=4c8bf5)](https://github.com/KaFuuChino2006/Zilux2/releases/latest)
![平台](https://img.shields.io/badge/Windows%2010%20%2F%2011-x64-0067c0?style=flat-square)
![许可](https://img.shields.io/badge/license-AGPL--3.0-blue?style=flat-square)

**[下载最新版](https://github.com/KaFuuChino2006/Zilux2/releases/latest)** ·
[更新日志](https://github.com/KaFuuChino2006/Zilux2/releases) ·
[问题反馈](https://github.com/KaFuuChino2006/Zilux2/issues)

</div>

<img src="docs/assets/readme/home.webp" alt="Zilux2 首页：今日推荐、私人雷达、我喜欢的音乐、最近播放与播放条" width="100%">

<div align="center"><sub>首页把两个平台的推荐、收藏和最近播放摆在一起，打开就能接着听。</sub></div>

---

## 听歌，也看歌

点开封面，歌词不再是屏幕下方滚动的一行字，而是整页的舞台：字会自己出现、聚拢、散开，光影跟着节拍换气。

六种播放效果各有脾气——**纯字**是墨迹落纸，**房间**是光从窗缝斜进来，**唱片**是一张会转的黑胶，**几何**把歌词排成流动的色块，**PV** 像一支文字短片；不喜欢花哨，也可以选**关闭**，只留干净的磨砂歌词页。

<img src="docs/assets/readme/lyrics.webp" alt="零散效果的歌词页：手写字漂浮在模糊封面上" width="100%">

<div align="center"><sub>零散：歌词像随手写在纸上，跟着歌一句一句浮出来。</sub></div>

---

## 桌面，也是你的舞台

把画面铺到桌面上：壁纸层垫在桌面图标下面，歌词浮在壁纸之上，切歌、暂停都会同步。
不想让桌面被占满，也可以只开「桌面歌词」——一行一行，安静地待在那里。

<img src="docs/assets/readme/settings-wallpaper.webp" alt="设置 · 动态壁纸：开关、显示位置与素材库" width="100%">

<div align="center"><sub>动态壁纸、桌面层、桌面歌词各自独立开关，随时可以只留一样。</sub></div>

---

## 想调什么，就调什么

每个效果都有自己的设置面板，调完立刻在右边的预览里看到，不用来回切页面。

字重、字体、颜色、光晕、镜头晃动、跟随幅度、转动速度……常用的放在快捷面板，细的在设置里；不确定的时候，点一下「恢复默认」就回来了。

<img src="docs/assets/readme/settings-analyze.webp" alt="设置 · 分析：节拍分析、节拍器与强拍加重" width="100%">

<div align="center"><sub>设置里还藏着节拍分析：测出 BPM 和拍点，节拍器可以帮你核对鼓点准不准。</sub></div>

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

「纯字」「拼合」等效果的渲染实现移植自 [Folia](https://github.com/chthollyphile/folia-major)（AGPL-3.0），版权归原作者所有，详见 [`THIRD-PARTY-NOTICES.md`](THIRD-PARTY-NOTICES.md)。此前按 MIT 发布的版本继续适用其发布时的 MIT 许可。

项目由 AI 全程参与开发，动效与边角场景难免有疏漏，遇到问题欢迎提 [Issue](https://github.com/KaFuuChino2006/Zilux2/issues)。

<details>
<summary>给开发者的入口</summary>

- 宿主：.NET 10 + WPF + WebView2；前端：Vite + TypeScript，自研 Canvas / Three.js 渲染
- 本地开发：`cd web && pnpm dev`（`?mock=1` 为无宿主演示模式）
- 构建与发版：`tools/build.ps1`、`tools/publish.ps1`、`tools/release.ps1`；推送 `v*` tag 后由 GitHub Actions 产出安装包与便携版
- 接口与设计文档：`docs/`（宿主消息协议、在线音乐 API、设置模型、更新通道、节拍分析等）
- 配置目录：`%LOCALAPPDATA%\Zilux2\`（`settings.json`、`account.json`、`logs\host.log`、`models\`）

</details>
