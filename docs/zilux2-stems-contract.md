# Zilux2 离线分轨契约（/api/stems）

> 状态：**实施中**（宿主侧 `StemSeparationService` + 前端 `stemsDeck`）
> 依据：`research/folia-stems-plan.md` §5（窗口、缓存、回退）与
> `docs/zilux2-v3-six-track.md` §4。模型为 htdemucs 6s 的 ONNX 导出
> （`StemSplitio/htdemucs-6s-onnx` 的 `htdemucs_6s.onnx`，落盘改名 `htdemucs_6s_fp32.onnx`，sha256
> `48f8e84945579f8ab340e083339e9221e03785dbe733a52c388200b6d3ca779a`，258,159,781 B）。

## 1. 目标

用真实分轨替换 EQ 近似：默认 2 轨（vocals / instrumental），可选 4 轨
（drums / bass / other / vocals）与 6 轨（drums / bass / other / vocals / guitar / piano）。
用于无缝过渡的「人声先出、伴奏渐入」、分轨试听与后续「人声消除」。EQ 路径保留为
等待期 / 失败回退，**任何时候都不能出现无声**。

## 2. 窗口模型

- 采样率 44.1 kHz、立体声、段长 343,980 样本（7.8 s，模型写死）；窗口 **30 s**
  （1,323,000 帧），25% 重叠 + 三角窗 OLA 在宿主内部完成。
- 窗口号 `w = floor(positionMs / 30000)`；`windowSec` 默认 30，允许 10–30（仅供调试）。
- 最后一个窗口按实际长度返回（不足 30 s），客户端按 `frames` 调度。

## 3. 接口

### 3.1 计算一个窗口

```
GET /api/stems?source=local|netease|qq&id=&rel=&window=0&windowSec=30&stems=2|4|6
```

| 字段 | 说明 |
|---|---|
| `source` | `local` 时用 `rel`；在线平台用 `id` |
| `window` | 窗口号，从 0 开始 |
| `windowSec` | 可选，默认 30 |
| `stems` | 可选，默认 2；支持 2 / 4 / 6。6 轨要求 6s 模型（模型选择走 `/api/stems/model`） |

响应 200 JSON：

```json
{ "state": "ready", "window": 0, "windowSec": 30, "frames": 1323000, "stems": 6, "reconErrorDbfs": -84.3, "cached": true, "ms": 6 }
{ "state": "computing", "window": 0, "retryAfterMs": 800 }
{ "state": "busy", "window": 0, "retryAfterMs": 500 }
{ "state": "model-missing", "downloadUrl": "https://hf-mirror.com/StemSplitio/htdemucs-6s-onnx/resolve/main/htdemucs_6s.onnx", "sha256": "48f8e8…" }
{ "state": "error", "message": "..." }
```

- 同一 `(trackKey, window, stems)` 单飞；全局同时只跑 1 个分离任务（`SemaphoreSlim(1)`）。
- 首次调用会同步算完再返回 `ready`（GPU 约 1.8 s/30 s 窗口，CPU 约 5–15 s）。期间客户端用 EQ 兜底。
- `model-missing` 映射 501，`model-downloading` 映射 202，`busy` 映射 503，`error` 映射 500（body 仍是上面的 JSON）。
- 6 轨模型输出 4 轨（或反之）时返回 `{"state":"error","message":"当前模型只输出 4 轨，6 轨需要 htdemucs_6s…"}`，不静默错轨。

### 3.2 取分离音轨

```
GET /api/stems/audio?source=&id=&rel=&window=0&stem=vocals|instrumental|drums|bass|other|guitar|piano&stems=2|4|6
→ 200 audio/wav（44.1 kHz / 16-bit / 立体声；六轨统一 headroom，峰值 ≤ 1.0）
→ 404 该窗口未就绪 → 409 档位不匹配（例如 stems=2 要 drums）→ 501 model-missing
```

一次性返回整窗，**不需要 Range**；前端 `fetch` + `decodeAudioData`。
`guitar` / `piano` 只在 `stems=6` 且 6 轨缓存已就绪时可用；`drums/bass/other` 在 `stems>=4` 可用。

### 3.3 缓存

```
%LOCALAPPDATA%\Zilux2\stems\<sha1(trackKey)>\
    meta.json                 2/4 轨：{ trackKey, source, title, durationMs, segmentMs, stems, modelSha256, reconErrorDbfs, createdUtc }
    w000.vocals.wav  w000.inst.wav  w000.drums.wav  w000.bass.wav  w000.other.wav
    six\meta6.json           6 轨：同上，stems=6
    six\w000.vocals.wav … w000.guitar.wav  w000.piano.wav
```

- 2/4 轨与 6 轨分目录存放，互不覆盖；4 轨缓存不被 6 轨命中，反之亦然。
- 残差归 `other` 一次（`residual = mix − Σ六轨`），`guitar/piano` 不再二次归 `other`；
  `reconErrorDbfs` 是折叠后六轨和与原音的误差（实测 −84 dBFS，仅量化噪声）。
- 上限默认 **1536 MB**（6s 六轨单曲约 200 MB），超出按最旧 `LastWriteTimeUtc` 淘汰（不影响正在播放的窗口）。
- `meta.json` / `meta6.json` 的 `modelSha256` 或 `stems` 不匹配即视为未命中；旧 4 轨 meta 仍可读（`stems` 缺省按 4）。

## 4. 模型

- 6 轨模型 `htdemucs_6s_fp32.onnx`（258,159,781 B，sha256 `48f8e84945579f8ab340e083339e9221e03785dbe733a52c388200b6d3ca779a`）：
  优先 `ZILUX2_STEMS_MODEL`，其次 `<exe>\models\`、`%LOCALAPPDATA%\Zilux2\models\`；旧 4 轨模型仍保留为 2/4 轨回退。
- 缺失时按「按需下载」处理（镜像 hf-mirror → huggingface，URL 见 3.1），
  期间 `/api/stems` 返回 `{ "state": "model-downloading", "retryAfterMs": 700, "progress": 0.42, "bytes": 55…, "total": 258… }`，页面照常轮询；
- `GET /api/stems/model` 查状态（`idle|downloading|verifying|ready|failed`，含 `model/stems/bytes/total/message`），
  `POST /api/stems/model` 开始或复用一次下载（202 + 同样结构，body 可选 `model=6s`）；下载完成用内置 SHA-256 校验后才改名落盘；
- 设 `ZILUX2_STEMS_NO_DOWNLOAD=1` 可退回旧行为（只回 `model-missing` + `downloadUrl`/`sha256`）。
- ORT 运行库是 **GPU 包** `Microsoft.ML.OnnxRuntime.Gpu`（1.31.1），`AppendExecutionProvider_CUDA(0)`；
  CUDA/cuDNN DLL 放 `<exe>\cuda\`，启动时全量 `NativeLibrary.Load` 预载（`CudaExecutionProvider`）。
  CUDA 不可用（缺 DLL / 驱动 / 显存）时自动回落 CPU，并在日志写
  `stems.provider=cpu reason=…`；成功时写 `stems.provider=cuda device=0`。**不要换 DirectML 包**：
  1.24.x 加载本模型会报 `/dft_istft/DFT_6 … is_onesided and inverse attributes cannot be enabled at the same time`。
- ORT 会话：`EnableCpuMemArena=true`、`EnableMemoryPattern=false`、
  `IntraOpNumThreads=clamp(ProcessorCount/2,4,12)`；会话按模型路径复用，6s/4s 切换时自动重开；空闲 60 s 后释放。

## 5. 前端调度（`web/src/core/stemsDeck.ts`）

- 分离激活时：`mixGain → 0`（300 ms 等功率），`stemGain → 1`；两个 `AudioBufferSourceNode`
  （vocals / instrumental）挂在 `AudioContext` 时钟上，按 `ctx.currentTime` 排程。
- 提前请求 `w+1`；相邻窗口 250 ms 等功率交叠；seek/切歌 `stop()` + 丢弃旧结果。
- 人声/伴奏配比通过 `vocalsGain` / `instGain` 两条增益调整（零成本）。
- 任一窗口失败连续 2 次 → 本曲回退 EQ；模型缺失 → 永久回退并置灰开关。
