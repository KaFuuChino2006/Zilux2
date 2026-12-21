# 自动逐词歌词模型（tools/lyric-align）

自研的端侧歌词强制对齐（forced alignment）工具链：给只有行时间或没有时间戳的歌词，
在本机把歌"听"一遍，补上每个字/词的起止时间。**不做语音转写，不上传音频。**

整个目录的代码与训练产物均为本项目原创，按 **MIT** 许可发布；训练所用的第三方资源
都是可再分发的宽松许可（见下方“数据与许可”）。

## 架构

```
训练侧（Python，本目录，不在安装包内）
  FMA 干净曲目 (CC0/PD/CC-BY, 30s) ──> 特征前端 log-mel (16kHz, 80 维, 100fps)
  ZIPA small CTC (CC BY 4.0) 教师 ──> 50fps × 127 音素 log-probs（伪标签）
  pypinyin + CMUdict + unidic-lite/fugashi(日) + 谚文规则 G2P(韩) ──> pron.json.gz（字/词 → ZIPA 127 token）
  自研 5.38M 参数小模型（Conv2d 下采样 + 12 层膨胀深度可分离卷积）→ ONNX fp32 (21.5 MB)
                                    │
                              model.onnx / pron.json.gz / manifest.json
                                    ▼
  Zilux2 宿主 src/Zilux2/Lyrics/（C#，全部自写）
    16kHz 解码（NAudio/MediaFoundation + 自研 32 过零点 Kaiser-sinc 重采样）
    → log-mel（与 Python 逐位一致，黄金值自检）
    → ONNX Runtime CPU 推理（20s 窗：2s 上下文 + 16s 核心）
    → 自研 CTC 强制对齐：行时间软提示 / 整曲偏移估计 / 倒放对照拒识 / 逐行可信门控
    → LyricLine.words；不可信行保持整行
                                    ▼
  web/src/online/lyricAlign.ts + ui/lyrics.ts：开关打开后可选两种「模型使用方式」——
    「无逐字时兜底」：平台自带/跨平台匹配的逐字歌词优先，歌词查找完仍没有逐字才由模型拆词；
    「仅用模型」：忽略平台/跨平台的逐字歌词，始终由模型接管；
    可信行注入词时间，其余行保留原有逐词显示（平台逐字 / 均分占位），0 行可信时不改动歌词；
    关闭开关恢复原逐字歌词；自定义歌词不受影响
    自定义歌词编辑器可手动「模型逐词」/「强制逐词」（请求字段 ignoreTrust 跳过可信阈值/占比/倒放对照）
```

## 模型规格（C# 与 Python 共用，改动需两侧同步）

- 音频：16 kHz 单声道 float
- 重采样：32 过零点 Kaiser(β=8, 通带 0.95) 窗 sinc，512 相位多相表
- 特征：25 ms 周期 Hann 窗（400 点）零填充进 512 点 FFT，hop 160（10 ms），
  80 个 HTK mel 三角频带（30–7600 Hz，峰值 1），`log(max(energy, 1e-6))`
- 窗口：2000 帧（20 秒，前后各 200 帧上下文），逐窗均值 0 / 标准差 1 标准化
- 网络：输入 `[B,1,80,T]` → 2D 卷积前端（频带 80→10，时间 ×2，最终 96 通道）
  → Linear(960→320) + LayerNorm + SiLU → 12 层残差膨胀深度可分离一维卷积（kernel 5，
  膨胀率 1/2/4/8/16/32 循环两遍，每层 LayerNorm → 深度卷积 → 1×1 扩张 2× → SiLU → 1×1 投影，
  两侧感受野约 ±252 帧 / 5.0 s）→ Linear(320→127)，输出 `[B,T/2,127]` logits（50 fps，20 ms/帧）
- 对齐：blank=0；行时间软约束（20 帧内不罚，之后 0.15/帧，封顶 8.0）；偏移估计只统计置信度 ≥0.015 的行，
  并用「按该偏移逐行对齐后各行不得重叠」校验偏移，不合理时回退整曲 DP（带倒放对照）；
  行置信度 = 行内符号峰值 logP 的几何平均；可信阈值 0.015（有行时间校正时 0.012，按学生模型偏软的后验校准）；
  整曲至少 10% 行可信才输出。对齐器版本 `ctc-v3`。
- 发音表：中文（pypinyin 单字 + 词组）、英文（CMUdict）、日文（`ja_words` 561,475 个词条 + `ja_kana` 假名表，
  由 unidic-lite 词典经 fugashi 离线生成，见 `scripts/build_ja_lexicon.py`）、韩文（谚文规则 G2P，
  含连音/鼻音化，无词表；用 pron.json.gz 里的 `tokens` 符号表在 pron.py 与 C# 两端按同一规则计算）。
  含日文词表后 `pron.json.gz` 为 4,634,458 字节。

## 数据与许可

| 资源 | 用途 | 许可 |
| --- | --- | --- |
| [Free Music Archive](https://github.com/mdeff/fma) 干净子集 | 训练音频（30s 片段） | 逐曲 CC0 / Public Domain / CC BY（`fma.py` 只放行这些；排除 NC/ND/SA） |
| [ZIPA](https://github.com/lingjzhu/zipa) `zipa-small-crctc-500k`（`anyspeech/zipa-small-crctc-500k` 的 ONNX） | 教师模型，生成伪标签（不随产品分发） | CC BY 4.0（Zhu et al., *ZIPA: A family of efficient models for multilingual phone recognition*, ACL 2025） |
| [pypinyin](https://github.com/mozillazg/python-pinyin) / [pinyin-data](https://github.com/mozillazg/pinyin-data) | 中文读音 | MIT |
| [CMUdict](https://github.com/cmusphinx/cmudict) | 英文读音 | BSD-style |
| ZIPA `tokens.txt`（127 IPA token） | 音素符号表 | CC BY 4.0 |

生成的 `model.onnx` 由本项目训练，按 MIT 发布；再分发时请保留上表署名。
训练脚本不会下载任何 NC/ND/SA 数据，录音与模型也不包含原始数据集内容。

## 复现步骤

依赖（Python 3.12 + CUDA torch 可选）：

```bash
pip install numpy librosa soundfile pypinyin cmudict lhotse onnx onnxruntime torch
```

1. 取 FMA 干净曲目（官方元数据 + 按 Range 请求从 `fma_large.zip` 只拉需要的文件）：

```bash
python scripts/fetch_fma_all.py --metadata <fma_metadata目录> --out <音频目录> --workers 24
```

2. 教师伪标签（ZIPA fp16 ONNX，50fps × 127 token）：

```bash
python -m lyric_align.teacher --audio-dir <音频目录> --out-dir <teacher目录> \
  --model <zipa/model.fp16.onnx> --workers 5 --threads 2
```

3. 学生特征（与 C# 同步的 log-mel，float16，最多 30s）：

```bash
python scripts/precompute_features.py --audio-dir <音频目录> --out-dir <features目录> --workers 8
```

4. 发音表（`pron.json.gz`）：

```bash
# 可选：日文读音表（构建期需要 pip install fugashi unidic-lite；韩文规则无需词表）
python scripts/build_ja_lexicon.py --tokens <tokens.txt> \
  --dicdir <site-packages>/unidic_lite/dicdir --out ja_lexicon.json
python scripts/build_pron.py --tokens <tokens.txt> --ja-lexicon ja_lexicon.json --out pron.json.gz
```

（不带 `--ja-lexicon` 时只含中英文；韩文 G2P 由 `tokens` 符号表驱动，始终可用。）

5. 训练（蒸馏：帧级交叉熵拟合教师后验分布；不叠加 CTC，避免高熵软标签下过拟合 / 坍缩）：

```bash
python -m lyric_align.train --data-root <DATA_ROOT> --out-dir <checkpoints> \
  --epochs 25 --batch-size 16 --lr 8e-4 --workers 2 --ctc-weight 0 \
  --dim 320 --blocks 12 --dilations 1,2,4,8,16,32,1,2,4,8,16,32 --sample-weight 3
```

`DATA_ROOT` 下应有 `features/<id>.npy` 与 `teacher/<id>.npz`；每 20 个样本留 1 个做验证。
`--init-weights <best.pt>` 可热启动权重（新优化器/学习率）；`--teacher-temp <1` 会锐化教师
分布，实测会放大 blank、压低非空白概率，最终模型没有使用（保持默认 1.0）。
`--sample-weight <alpha>` 按曲目教师置信度加权抽样（权重 = 1 + α·(1 − H/ln 127)，需要
`teacher_stats.json`），实测让高置信人声曲目的 KL 明显下降；`--frame-weight <gamma>` 的帧级加权
实测无益；`--extra-root` 可重复传入多个额外数据目录（`features/` + `teacher/`），`--extra-repeat`
按目录给重复次数（单个值或逗号分隔，如 `12,12,10`），`--extra-holdout-file` 用 JSON 列表显式
指定留出曲目（覆盖默认的每 5 条留 1 条），`--save-epochs` 每轮另存仅含权重的 `epoch_XX.pt` 供离线评估。

迭代记录（同一 256×12 基线、25 轮，10 条留出曲目对照教师）：基线 v5 平均 KL 0.190 / 容差一致
0.356；置信度加权采样 v7：0.177 / 0.317（人声曲目变锐、部分中熵曲目回落）；帧级加权 v8：0.201 / 0.344
（放弃）；宽膨胀卷积+加权采样 v9（256 维）：0.181 / 0.380；加宽到 320 维 v10：平均 KL 0.165、容差一致
0.365、非空白帧准确率 21.24%、val_kd 2.4366。v11：从 v10 热启动，混入 Wikimedia Commons 干净许可
（PD/CC0/CC-BY）日/韩/中等 32 条曲目（`--extra-root lang/ext --extra-repeat 40`，12 轮，lr 3e-4）：
10 条 FMA 留出曲目平均 KL 0.160、容差一致 0.418；9 条多语言留出曲平均 KL 0.215→0.197
（韩语 Arirang 0.360→0.335、日语箱根八里 0.213→0.153、长呗 0.431→0.327）；FMA 验证集 val_kd 2.4352。
v12：从 v11 热启动，混入全部 255 条 Commons 曲目（`--extra-repeat 10`，每 5 条留 1 条验证，
204 条训练 / 51 条留出，12 轮，lr 3e-4）：10 条 FMA 留出曲目平均 KL 0.149（8/10 变好）、帧一致率 0.948、
容差一致 0.412；47 条 v11 也没见过的多语言留出曲平均 KL 0.278→0.232（35/47 变好，top-5 0.982→0.987），
其中俄语 12 条 0.365→0.246、日语未见过的 3 条 0.220→0.125；FMA 验证集最佳第 7 轮 val_kd 2.4389
（非空白帧准确率 21.59%、top-5 87.65%，比 v11 的 20.38% / 86.02% 高）。
**v13（当前出货）：针对日语/韩语定向扩充（中英不再改动）。日韩公开领域/CC 曲目由 35 条增至 81 条
（在 Wikimedia Commons 补漏检索后新下载 46 条，时长上限统一到 120 s；训练曲目另做 0.9/1.1 变速增广
共 138 条）；从 v12 热启动 12 轮，lr 3e-4，每轮 12,401 样本：FMA 8317 + 日韩原曲 64×12 + 日韩增广
128×12（合计占 18.6%，v12 时日韩仅约 3%）+ 其它语言 178×10。留出集：新日韩曲目按序每 4 条留 1 条共 12 条，
且 v12 的 47 条未见过多语言曲继续完全留出。12 条新日韩留出曲目拟合教师：平均 KL 0.160→0.139（10/12 变好，
另 2 条仅高 0.001–0.004；改善最大：홍범도의 노래 0.237→0.152、안중근의 노래 0.230→0.189、
歩兵の本領 0.234→0.199、富山県民の歌 0.167→0.129），
逐帧一致率 0.962→0.964、top-5 0.995→0.996；47 条多语言留出平均 KL 0.232→0.225（31/47 变好，top-5 0.987 持平）；
10 条 FMA 留出曲目 KL 0.149→0.138、帧一致率 0.948→0.950、非空白帧准确率 0.361→0.370、容差一致 0.412→0.424。
FMA 验证集最佳即末轮（第 11 轮）val_kd 2.4372（非空白帧准确率 21.15%、top-5 86.49%，top-5 比 v12 低 1.16 个百分点，
但 FMA 留出测试集三项均略优）。**
各语言语料仍不均衡（日韩合计 81 条且多为历史录音/国歌/市歌，现代流行曲仍少），未训练过的日/韩曲目上倒放对照
多数会拒绝输出（不会给出错误词时间），对齐精度离中文/英文还有差距。

6. 导出 ONNX 与校验（`--int8` 可另存动态量化版，体积 1/4 但 CPU 上反而更慢且略降精度，未随包）：

```bash
python scripts/export_onnx.py --checkpoint <best.pt> --out model.onnx
```

出货模型（`manifest.version = zilux2-lyric-align-v6`，即 `models/run_v13/best.pt`，末轮权重）：
训练 8317 条 FMA + 日韩 64 条原曲 / 128 条变速增广（各 ×12）+ 其它语言 178 条（×10）/ 验证 438 条，
末轮（第 11 轮）val_kd=2.4372、帧准确率 93.63%、非空白帧准确率 21.15%、非空白帧 top-5 86.49%；
10 条 FMA 留出曲目平均 KL 0.138、top-1 一致率 95.0%、非空白帧准确率 0.370、±2 帧内一致率 0.424；
12 条新日韩留出曲目（120 s）平均 KL 0.139、逐帧一致率 0.964、top-5 0.996；47 条多语言留出平均 KL 0.225；
ONNX fp32 21,546,790 字节（sha256 `f6bfff56…`），导出数值误差 <1e-5（ONNX 在 12 条日韩留出上复现
PyTorch 指标），CPU 约 23 ms/20 s 窗。
`scripts/eval_align.py` 可在指定音频 + 歌词上复现 C# 端对齐流程（支持 `--teacher` 对照）。

7. 安装到 Zilux2：把 `model.onnx`、`pron.json.gz` 与 `manifest.json` 放到
   `src/Zilux2/Lyrics/Assets/lyric-align/`（构建时自动复制到输出目录 `lyric-align/`），
   或在用户机器上放到 `%LOCALAPPDATA%\Zilux2\lyric-align-model\`，或用环境变量
   `ZILUX2_LYRIC_ALIGN_DIR` 指定。

`manifest.json` 形如：

```json
{
  "version": "zilux2-lyric-align-v6",
  "model": "model.onnx",
  "pronunciation": "pron.json.gz",
  "vocab": 127,
  "sampleRate": 16000,
  "nMel": 80,
  "scoreFrameMs": 20
}
```

## 测试

```bash
# Python 单元/黄金值测试（需要 pron.json.gz）
LYRIC_ALIGN_PRON=<pron.json.gz> python -m unittest discover -s tests

# C# 端：特征/重采样黄金值 + 发音表 + 对齐器合成用例
ZILUX2_LYRIC_ALIGN_SELFTEST=1 Zilux2.exe    # 结果写入 %LOCALAPPDATA%\Zilux2\lyric-align-selftest.txt
```
