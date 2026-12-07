# 文闪 · 下一句位置（含「随机切换」）

文闪（`wenflash`）的每一句落点由设置里的「下一句位置」决定，共四档：

| 档位 | id | 下一句落在哪里 |
| --- | --- | --- |
| 链式向下 | `follow` | 首字接上一句末字的左边缘下方（横排）/ 正下方（竖排） |
| 方向链 | `direction` | 按上一句整行包围盒，在 8 个方向（↓↘→↗↑↖←↙）外接，不会压住上一句 |
| 画面随机 | `random` | 每句按镜头种子落在画面内的随机位置 |
| 随机切换 | `shuffle` | 上面两档按随机时长轮换 |

## 随机切换（shuffle）怎么走

- 时间轴锚在**歌词绝对时间**上（每句的 `startTime`，单位秒），不是墙钟，也不是句子序号。
  所以暂停、拖动、重新分镜、重播都不会让已经播过的句子换位置。
- 整首歌从 0s 开始被切成一段一段：第 0、2、4… 段走「方向链」，第 1、3、5… 段走「画面随机」。
- **两种样式各有一套时长**，可以分开调：
  - 方向链停留：`lineShuffleDirMin`–`lineShuffleDirMax`（默认 3–6 秒）
  - 画面随机停留：`lineShuffleRandMin`–`lineShuffleRandMax`（默认 3–6 秒）
  每一段在这个范围内随机取一个值（`min + (max-min) * hash01(seed, i*977+41, 263)`），
  把最短和最长设成同一个数就是固定秒数（例如都设 5s，就是「走 5 秒再换」）。
- 走「方向链」的那一段**只抽一个方向**，整段都用它，不按句连成方向链
  （`hash01(seed, i*613+77, 269)` 选 8 方向之一）。
- 这一段是方向链、但当前句前面还没有落点（整首歌第一句）时，回落成画面随机，
  免得整句突然跳到画面正中。
- **整首歌只用一个时间轴种子**（`lineShuffleSeed`，由 `hashTemperaSeed(programSeed)` 给）。
  绝对不能用每个镜头的 `seed`：那是按句、按分镜算的，每句各自抽一套时间轴，
  画面上就变成「每句都在随机」，看起来就是一整首都在乱跳（2026-11-29 的实测问题）。
- 方向链可能把整句接到画面外（从靠边的落点继续往 north / northeast 接就会这样）。
  落点会整体夹回画布内（留 `max(8, 0.25×字号)` 的边），只偏离锚点一点点，
  不会出现「这句歌词不见了」。

## 代码位置

- 设置模型与存档：`web/src/ui/wenflashSettings.ts`
  - `WenflashLinePlacement = 'follow' | 'direction' | 'random' | 'shuffle'`
  - `lineShuffleDirMin/DirMax`、`lineShuffleRandMin/RandMax`（秒），默认各 3–6
  - `wenflashLineShuffleRanges()` 给排版层读两套范围（`{direction:{min,max}, random:{min,max}}`）
  - `apply()` 里 `linePlacement` 与 `lineShuffleMin/Max` 变化都会派发 `zilux2:wenflash-split`，面板一改就重建
- 落点计算：`web/src/ui/lumiere-folia/components/visualizer/tempera/temperaLayout.ts`
  - `export const resolveShufflePhase(seed, {direction:{min,max}, random:{min,max}}, clockSeconds)` → `{placement, direction, span}`
  - `layoutChainedFlow` 里每句先解析本句生效的 `placement` 与 `direction`
  - `resolveTemperaLayout({linePlacement, lineShuffleDirMin/DirMax, lineShuffleRandMin/RandMax, ...})` 透传
- 场景构建：`temperaSceneBuilder.ts` 的 `resolveTemperaLayout(...)` 调用传入 `wenflashLineShuffleRange()`
- 面板：`web/src/ui/wenflashSettingsPanel.ts`
  - 第四档按钮「随机切换」，以及「方向链最短/最长停留」「画面随机最短/最长停留」四个滑块（仅在随机切换档显示，`normalizeDraft` 保证每对 min ≤ max）

## 退场散开（2026-11-29）

文闪的退场位移不再「沿入场轨迹原路退回」——那样整句会朝同一个方向退，观感固定。现在：

- 位置：每个字按 `temperaHash01(flashSeed, index, 8101)` 抽一个自己的角度（`flashSeed = hashTemperaSeed(shot.id)`，同一句重播稳定），距离 = 字号 ×（0.5–1.7）× 退场进度（`1-(1-t)³` 缓出），字号大的飞得远，`motion=0`（减少动态）时原地不动。
- 角度：额外叠 `glyph.motion.rotation * 0.28`，倾斜字朝自己的朝向偏一点；同时带 `(hash-0.5) * 1.1` 的自转。
- 旋转/缩放仍沿用入场动作的反向回放（`resolveTemperaEnterFrame`），只把位移换成了逐字散开；闪烁窗口与 `exitMotionWindow` 的节奏不变，动画三件套不受影响。
- 代码：`web/src/ui/lumiere-folia/components/visualizer/tempera/temperaShotFrame.ts` 的 `if (exitMotionOn) { … }` 段（原 `glyphFrame.x += exitEnter.x * motion` 两行已删）。
- 渐隐：`exitOpacity` 在闪烁窗口的最后 `exitFadeSeconds = clamp(0.12–0.4, flashWindow * 0.5)` 里用 smoothstep 把不透明度压到 0，**乘在闪烁之上**（亮拍/暗拍照旧），所以散开、整句侧倾、抽帧放大都在渐隐之下收尾，不再硬切；逐字错峰时每个字按自己的 `exitAge` 渐隐。
- 整句：`temperaShotFrame.ts` 的 `updateTemperaShot` 里，退场时整块还会沿 `blockAngle = temperaHash01(hashTemperaSeed(shot.id), 0, 8131) * 2π` 挪 `exit * span * 0.055`，并绕**本句字形中心**自转 `(temperaHash01(…, 8137) - 0.5) * 0.7 * exit`（`blockTurn`，透传到 `view.container.rotation`，位置按 pivot 补偿，避免绕行首甩出去）。同一句重播方向与角度固定，不会每帧变。

## 自检

`node --test web/tests/flow-layout-arrangement.test.cjs` 里有两条：

- `shuffle next-line placement flips modes with per-mode spans`
  （同一段落方向不变、到点交替、两套时长各自生效、同 seed 稳定）
- `shuffle layout stays reproducible and leaves the pure direction chain`
- `shuffle timeline uses one song-wide seed instead of the per-shot seed`
  （同一首歌种子下，镜头 seed 不同也必须落在同一段、同一方向）
  （同 seed 位置一致，且与纯方向链不同）

## 加新档要注意

1. `WenflashLinePlacement` 扩展后，`wenflashSettings.ts` 的 `normalize` 与面板的 `linePlacementOptions/Labels` 两处都要跟着加。
2. `temperaLayout.ts` 的 `layoutChainedFlow` 只认 `randomPlacement` / `directionPlacement` 两个布尔，新档要在解析阶段折算成这两者之一。
3. 任何跟时间有关的随机都必须用 `temperaHash01(seed, salt, prime)` + 歌词绝对时间做锚，不要用 `Math.random()`，否则重播会跳位。
