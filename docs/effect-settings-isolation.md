# 歌词效果参数分家（1.3.04）

## 为什么要做

八档歌词效果里，拼合 / 重合 / 文闪三档共用一套 Pixi 运行时。重合那档的「重合影棚参数」
（镜头软度、退场时长、旧句漂移、等待渐隐、重点词辉光、纸面颗粒、装饰开关……）以前是全局一份，
拼合和文闪的运行时也在读它。结果是：

- 调重合的退场时长，拼合与文闪的旧句退场一起变；
- 调重合的虚影/辉光/镜头软度，拼合跟着晃；
- 文闪连纸色、墨色、点缀色、字重、字号缩放、强度、字形落定都从重合折进来算。

切效果本身不写别人的存档（每档键不同），问题只出在渲染层共用同一份读数。

## 现在的规则

1. **每档第一次用到时，把重合当时的取值抄一份到自己名下**，之后各读各的。
   这样升级后第一眼看到的拼合/文闪画面和以前完全一致，但之后调重合不再影响它们。

2. 读数按「当前是谁在画」分派，由 `setFxOwner()` 登记：

   | 归属 | 读到的东西 |
   | --- | --- |
   | `overlap` | 重合自己的 live 值（面板拖动即时预览） |
   | `flow` | `zilux2.flow.fxSnapshot.v1` |
   | `wenflash` | `zilux2.wenflash.fxSnapshot.v1` |
   | `preview` | 面板传进来的 draft（`setPreviewFx`） |

   登记点：`flowScene.ts` 的 `flush()` / `start()` / `update()` 每帧开头，`overlapScene.ts` 建场景时。

3. 安全前提：`flow.ts` 的 `setMode()` 换档时先 `deactivate()` 释放 current/standby/outgoing/spare
   全部场景，同一时刻只有一种 flow 家族模式在跑，所以模块级归属不会串台。

4. 文闪不再借重合的纸/墨/点缀/字重/字号/强度：`overlapScene.ts` 里文闪的 styleOf 用
   `{...overlapStyleOf(overlapFx())}`，也就是自己那份快照，只把后处理换成文闪设置里的数值。

5. 拼合面板新增「退场」分段（`flowSettingsPanel.ts`）：退场时长、等待渐隐、旧句漂移、重点词辉光、
   平移柔和、缩放柔和。这六项存拼合自己的快照，保存只写 `zilux2.flow.fxSnapshot.v1`，
   重合存档一个字节都不碰。「恢复默认」把这组一起复位。

## 代码位置

| 位置 | 作用 |
| --- | --- |
| `web/src/ui/overlapSettings.ts` | `FxOwner` / `FX_SNAPSHOT_KEYS` / `fxSnapshot()` / `setFxOwner()` / `setPreviewFx()` / `overlapFx()` / `fxSnapshotSettings()` / `saveFxSnapshot()`；`withOverlapFx()` 临时切到 preview |
| `web/src/ui/flowScene.ts` | 第 6 参 `fxOwner`，每帧登记归属 |
| `web/src/ui/overlapScene.ts` | 重合/文闪按 glyphsOnly 定归属；文闪 styleOf 读自己那份；重合设置事件只给重合注册 |
| `web/src/ui/flowSettingsPanel.ts` | 「退场」分段 + 预览场景走 `preview` 归属；保存时 `saveFxSnapshot('flow', fxDraft)` |
| `web/src/ui/overlapSettingsPanel.ts` | 预览 `setPreviewFx(draft)`，关闭清空 |

## 自检

`web/tests/effect-fx-isolation.test.cjs`（node:test + vm 直接加载 TS）：重合 2 → 拼合抄 2 →
重合改 3 → 拼合仍 2 → 文闪抄 3 → 重合改 4 → 文闪仍 3 → 预览 1.5 → 关预览回 4 →
拼合面板存 1.2 → 重合存档仍 4、文闪仍 3。

回归：`cd web && npx tsc --noEmit` 通过，`npm test` 695 全过。

## 后续如果要加档

新的 Pixi 家族效果照这套做三件事：在 `FX_SNAPSHOT_KEYS` 加自己的键、建场景时 `setFxOwner('新归属')`、
`FxOwner` 联合类型里加上它。不要再去直接读 `overlapSettings()`。
