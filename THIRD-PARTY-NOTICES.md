# 第三方代码与许可说明（Third-Party Notices）

Zilux2 自本许可变更提交起，**整体**按 **GNU Affero General Public License v3.0（AGPL-3.0）** 发布，许可全文见仓库根目录 [`LICENSE`](LICENSE)。该许可覆盖仓库源码、`web/` 前端构建产物、便携版目录以及安装包中分发的全部内容。

> 在此前版本中按 MIT 许可发布的代码，其已发布版本继续适用当时的 MIT 许可（MIT 不可撤销）；本文件描述的是当前仓库与后续分发物的许可状态。

## web/src/ui/lumiere-folia/ —— 来自 Folia

- 上游：<https://github.com/chthollyphile/folia-major>
- 快照版本：**v0.7.21**
- 版权：Copyright (c) 2026 chthollyphile 及其贡献者
- 许可：**AGPL-3.0**（上游 `package.json` 的 `license` 字段为 `AGPL-3.0`；许可全文保存在 `web/src/ui/lumiere-folia/LICENSE`）

该目录为整目录移植/改编，包含 `components/visualizer/lumiere/`、`components/visualizer/tempera/`、`components/visualizer/sonnet/`、`services/`、`shims/`、`types/`、`utils/lyrics/`、`pixi/` 等。目录内各源文件保留上游版权头。

当前 `web/src/` 下有 19 个模块直接 `import` 该目录（`web/src/main.ts` 与 `web/src/ui/` 下的 18 个文件），它们与它共同编译、打包、运行在同一个前端程序中，因此 **`web/` 前端整体按 AGPL-3.0 发布**，不按 AGPL-3.0 第 5 条末段的「独立程序合集（aggregate）」处理。包含该前端构建的便携版与安装包同样按 AGPL-3.0 分发。

当前「纯字」档仍在调用 `createLumiereStage({ textOnly: true })`，底层使用该目录的 `LumierePixiRuntime` 与 `compileLumiereProgram`；「拼合」档使用该目录的 Tempera 运行时。相关效果并非独立自研渲染。

## 基于 Folia 改写的目录外文件

以下文件改编自 Folia v0.7.21，版权归原作者所有，按 AGPL-3.0 发布，并已在文件头保留版权、许可与修改说明：

| 文件 | 上游来源 | 修改说明 |
| --- | --- | --- |
| `web/src/ui/lumiere.ts` | `src/components/visualizer/lumiere/VisualizerLumiere.tsx` | 改写为原生 TypeScript 适配层，接入 Zilux2 歌词模型、播放时钟与频谱 |
| `web/src/ui/flowScene.ts` | `src/components/visualizer/tempera/VisualizerTempera.tsx` | 改写为原生 TypeScript 场景层，接入 Zilux2 毫秒时钟与歌词模型 |
| `web/src/ui/lumiereSettings.ts` | `src/utils/lumiereTuning.ts` | 参数范围与归一化逻辑改编 |
| `web/src/ui/flowSettings.ts` | `src/types.ts`（`DEFAULT_TEMPERA_TUNING`） | 默认参数与字段改编 |
| `web/src/ui/textSettingsPanel.ts` | `src/components/visualizer/lumiere/LumiereSettingsPanel.tsx` | 滑块范围表改编 |
| `web/src/online/lrc.ts` | `src/utils/lyrics/parserCore.ts`（`findTranslationsForSortedStartTimes`） | `pairByTime` 的贪心配对逻辑改编 |

## 其他参考项目（未复制其源代码或界面资源）

- Rhine Music Windows（MIT）—— 架构与工程方法参考
- Mineradio（GPL-3.0）—— 设计思路参考

## 分发与对应源码

- 对应源码：<https://github.com/KaFuuChino2006/Zilux2>
- `tools/publish.ps1` 会把根目录 `LICENSE` 与本文件复制进 `dist/Zilux2/`，安装包随 payload 一并分发；安装后的程序目录内可查阅。
- 如果你分发修改版，或通过网络向用户提供修改版的功能，请按 AGPL-3.0 第 4、5、6、13 条保留版权声明、标注修改日期，并提供完整对应源码。
