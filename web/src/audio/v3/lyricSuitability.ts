/**
 * 歌词衔接适用性：纯函数判断「这一对歌是否值得按首句/末句做人声对齐」。
 *
 * 背景：过渡曲目不是每对都适合歌词衔接。以下情况强行对齐会比普通淡化更差：
 * - A 尾段几乎没人声（没有「最后一句」可接）；
 * - B 首句太早（一进歌就唱，没有前奏垫）或太晚（等太久，窗口已经结束）；
 * - B 首句前已经有一堵人声墙（进点落在唱段中间，首句根本不是首句）；
 * - 两首 BPM 差太大（0.72–1.38 之外，节拍无法自然咬合）；
 * - B 整首没有可辨唱句（纯器乐）。
 *
 * 这里只吃 `BeatAnalysis` 的活动度曲线，不碰音频/歌词时间轴；所有阈值都集中在本文件，
 * 改动必须同步 `web/tests/v3LyricSuitability.test.cjs`。
 */
import type { BeatAnalysis } from '../../online/analysis';

/** 与 vocalAnchor 的「在唱」判定同源：0.12 只用来找首句/尾段边界，不判整首是否器乐。 */
const VOCAL_EDGE = 0.12;
/** 人声墙：首句之前超过这个比例的帧在唱，说明进点落在唱段中间。 */
const WALL_THRESHOLD = 0.55;
/** A 尾段人声密度低于此值，认为没有「最后一句」可接。 */
const A_TAIL_MIN_DENSITY = 0.12;
/** 一个「可辨唱句」的最短长度与最低平均活动度（比 vocalAnchor 略宽，避免漏掉短句）。 */
const SEGMENT_MIN_MS = 700;
const SEGMENT_MIN_MEAN = 0.5;
/** B 首句可对齐的绝对秒数窗口。晚于 14s 的首句并不代表不能接：
 *  过渡只会从 B 首句前截取一段前奏，首句再晚也只是少放一段 intro。 */
const MIN_FIRST_SEC = 0.8;
const MAX_FIRST_MS = 30_000;
const BPM_MIN_RATIO = 0.72;
const BPM_MAX_RATIO = 1.38;
/** 长过渡窗口上下限；调用方可用 `windowMs` 覆盖。 */
const MIN_WINDOW_MS = 1_000;
const MAX_WINDOW_MS = 30_000;
const DEFAULT_WINDOW_MS = 8_000;
const DEFAULT_HOP_MS = 250;

export interface LyricHandoffInput {
  aAnalysis: BeatAnalysis;
  bAnalysis: BeatAnalysis;
  /** A 侧过渡起点（曲内 ms）。 */
  aStartMs: number;
  /** B 侧进点（曲内 ms）。 */
  bStartMs: number;
  /** B 首句相对过渡起点的毫秒；无首句传 Infinity。 */
  bVocalRelMs: number;
  /** 可选：本次长过渡窗口（ms）。缺省用 A 可听剩余，夹在 1–30s。 */
  windowMs?: number;
}

export interface LyricHandoffMetrics {
  /** 实际用于判断的过渡窗口（ms）。 */
  windowMs: number;
  /** A 可听结尾（曲内 ms）。 */
  aAudibleEndMs: number;
  /** A 尾段统计起点（曲内 ms），最多回看 8s。 */
  aTailStartMs: number;
  /** A 尾段人声帧占比（0–1）。 */
  aTailDensity: number;
  /** A 尾段有效帧数。 */
  aTailFrames: number;
  /** B 首句相对秒数；无首句为 null。 */
  bVocalRelSec: number | null;
  /** B 首句允许的最晚秒数（30s；与过渡窗口无关，窗口只决定保留多长的前奏）。 */
  bVocalLatestSec: number;
  /** B 首句前在唱帧占比（0–1）。 */
  bVocalWall: number;
  /** B 首句前有效帧数。 */
  bVocalWallFrames: number;
  /** B 窗口内可辨唱句数。 */
  bVocalSegments: number;
  /** b.bpm / a.bpm；无效时为 null。 */
  bpmRatio: number | null;
  /** B 是否至少有一个可辨唱句（曲线可读且 segment>0）。 */
  bVocalPresent: boolean;
}

export interface LyricHandoffResult {
  /** 0–1；适合时 0.55–0.95，不适合时 <0.55。 */
  score: number;
  /** 默认 score>=0.55 且没有硬性否决。 */
  use: boolean;
  /** 面向日志/设置说明的中文理由；先列否决项，再列加分项。 */
  reasons: string[];
  metrics: LyricHandoffMetrics;
}

interface CurveStats {
  usable: boolean;
  density: number;
  frames: number;
  mean: number;
  segments: number;
  firstActiveMs: number | null;
}

const clamp = (value: number, lo: number, hi: number): number =>
  Math.min(hi, Math.max(lo, value));

const finite = (value: unknown, fallback: number): number =>
  typeof value === 'number' && Number.isFinite(value) ? value : fallback;

function hopOf(analysis: BeatAnalysis): number {
  const hop = analysis?.activity?.hopMs;
  return typeof hop === 'number' && Number.isFinite(hop) && hop > 0 ? hop : DEFAULT_HOP_MS;
}

/**
 * 统计 [fromMs,toMs) 内的人声活动度。
 *
 * 唱句切分只在 B 侧用来回答「有没有可辨唱句」：连续在唱 >=700ms 且均值 >=0.5；
 * A 侧只看密度，不切句（A 的末句位置由歌词/activity 另一条链路负责）。
 */
function curveStats(analysis: BeatAnalysis, fromMs: number, toMs: number, threshold: number): CurveStats {
  const vocal = analysis?.activity?.vocal;
  if (!Array.isArray(vocal) || vocal.length === 0 || !(toMs > fromMs)) {
    return { usable: false, density: 0, frames: 0, mean: 0, segments: 0, firstActiveMs: null };
  }
  const hop = hopOf(analysis);
  const first = Math.max(0, Math.ceil(fromMs / hop));
  const last = Math.min(vocal.length - 1, Math.floor((toMs - 0.001) / hop));
  if (first > last) {
    return { usable: false, density: 0, frames: 0, mean: 0, segments: 0, firstActiveMs: null };
  }

  let frames = 0;
  let active = 0;
  let sum = 0;
  let firstActiveMs: number | null = null;
  let segments = 0;
  let runStart = -1;
  let runSum = 0;
  let runCount = 0;

  const flush = (endFrame: number): void => {
    if (runStart < 0) return;
    const lengthMs = (endFrame - runStart) * hop;
    const mean = runCount > 0 ? runSum / runCount : 0;
    if (lengthMs >= SEGMENT_MIN_MS && mean >= SEGMENT_MIN_MEAN) segments += 1;
    runStart = -1;
    runSum = 0;
    runCount = 0;
  };

  for (let i = first; i <= last; i += 1) {
    const value = vocal[i];
    frames += 1;
    if (typeof value === 'number' && Number.isFinite(value)) {
      sum += value;
      if (value >= threshold) {
        active += 1;
        if (firstActiveMs === null) firstActiveMs = Math.max(0, i * hop - fromMs);
        if (runStart < 0) runStart = i;
        runSum += value;
        runCount += 1;
        continue;
      }
    }
    // 阈值以下：给一个 600ms 的换气容忍，超过才断句。
    if (runStart >= 0) {
      let silent = 0;
      for (let j = i; j >= runStart; j -= 1) {
        const v = vocal[j];
        if (typeof v === 'number' && Number.isFinite(v) && v >= threshold) break;
        silent += 1;
      }
      if (silent * hop > 600) flush(i);
    }
  }
  flush(last + 1);

  return {
    usable: true,
    density: frames > 0 ? active / frames : 0,
    frames,
    mean: frames > 0 ? sum / frames : 0,
    segments,
    firstActiveMs,
  };
}

function bpmRatioOf(aAnalysis: BeatAnalysis, bAnalysis: BeatAnalysis): number | null {
  const a = aAnalysis?.bpm;
  const b = bAnalysis?.bpm;
  if (typeof a !== 'number' || !Number.isFinite(a) || a <= 0) return null;
  if (typeof b !== 'number' || !Number.isFinite(b) || b <= 0) return null;
  return b / a;
}

function metricsOf(
  input: LyricHandoffInput,
  windowMs: number,
  aEnd: number,
  aTail: CurveStats,
  bWall: CurveStats,
  bSegments: number,
  bpmRatio: number | null,
  bVocalRelSec: number | null,
): LyricHandoffMetrics {
  return {
    windowMs,
    aAudibleEndMs: aEnd,
    aTailStartMs: Math.max(clamp(finite(input.aStartMs, 0), 0, aEnd), aEnd - 8_000),
    aTailDensity: Math.round(aTail.density * 1000) / 1000,
    aTailFrames: aTail.frames,
    bVocalRelSec,
    bVocalLatestSec: Math.round(MAX_FIRST_MS / 100) / 10,
    bVocalWall: Math.round(bWall.density * 1000) / 1000,
    bVocalWallFrames: bWall.frames,
    bVocalSegments: bSegments,
    bpmRatio: bpmRatio === null ? null : Math.round(bpmRatio * 1000) / 1000,
    bVocalPresent: bSegments > 0,
  };
}

/**
 * 评估歌词衔接适用性。永不抛异常；输入缺活动度时按「不适合」处理，
 * 由调用方回退普通淡化，避免静默把过渡锚到错误位置。
 */
export function evaluateLyricHandoff(input: LyricHandoffInput): LyricHandoffResult {
  const reasons: string[] = [];
  const aStart = clamp(finite(input?.aStartMs, 0), 0, Number.MAX_SAFE_INTEGER);
  const bStart = clamp(finite(input?.bStartMs, 0), 0, Number.MAX_SAFE_INTEGER);
  const rawBRel = input?.bVocalRelMs;
  const bRel = typeof rawBRel === 'number' && Number.isFinite(rawBRel) && rawBRel >= 0 ? rawBRel : null;
  const aEnd = Math.max(
    aStart,
    finite(input?.aAnalysis?.audibleEndMs, aStart + DEFAULT_WINDOW_MS),
  );
  const windowMs = clamp(
    finite(input?.windowMs, Math.max(DEFAULT_WINDOW_MS, aEnd - aStart)),
    MIN_WINDOW_MS,
    MAX_WINDOW_MS,
  );

  const aTail = curveStats(input?.aAnalysis, Math.max(aStart, aEnd - 8_000), aEnd, VOCAL_EDGE);
  // 多扫 2s：首句可能正好落在 bRel 端点，唱句段判定需要它后面的帧才能闭合；
  // 只扫到首句本身会把“有首句”误判成“无唱句”。
  const bScanEnd = Math.min(
    finite(input?.bAnalysis?.audibleEndMs, bStart + windowMs),
    bStart + Math.max(windowMs, bRel ?? 0) + 2_000,
  );
  const bStats = curveStats(input?.bAnalysis, bStart, bScanEnd, VOCAL_EDGE);
  const wallEnd = bRel === null ? bStart : bStart + Math.min(bRel, windowMs);
  const bWall = bRel === null || wallEnd <= bStart
    ? { usable: false, density: 0, frames: 0, mean: 0, segments: 0, firstActiveMs: null }
    : curveStats(input?.bAnalysis, bStart, wallEnd, WALL_THRESHOLD);
  const ratio = bpmRatioOf(input?.aAnalysis, input?.bAnalysis);
  const bVocalPresent = bStats.usable && bStats.segments > 0;

  const metrics = metricsOf(input, windowMs, aEnd, aTail, bWall, bStats.segments, ratio, bRel === null ? null : bRel / 1000);
  const reject = (score: number, reason: string): LyricHandoffResult => {
    reasons.unshift(reason);
    return { score, use: false, reasons, metrics };
  };

  // 1) B 必须真的有一句可唱的句子。活动度缺失同样视为不可辨。
  if (!bStats.usable) {
    return reject(0.18, 'B 缺少人声活动度曲线，无法确认首句');
  }
  if (!bVocalPresent) {
    return reject(0.12, 'B 没有可辨唱句（疑似纯器乐）');
  }
  if (bRel === null) {
    return reject(0.16, 'B 没有首句时间，无法对齐');
  }

  // 2) BPM 比超出 0.72–1.38：节拍咬不上，歌词对齐也救不回来。
  if (ratio === null) {
    return reject(0.2, 'A/B 缺少有效 BPM，无法判断速度兼容');
  }
  if (ratio < BPM_MIN_RATIO || ratio > BPM_MAX_RATIO) {
    return reject(
      0.18,
      `BPM 比 ${ratio.toFixed(2)} 超出 ${BPM_MIN_RATIO}–${BPM_MAX_RATIO}，节拍无法自然咬合`,
    );
  }

  // 3) A 尾段必须有「最后一句」。活动度缺失时不赌，回退普通淡化。
  if (!aTail.usable) {
    return reject(0.3, 'A 缺少尾段人声活动度，无法确认最后一句');
  }
  if (aTail.density < A_TAIL_MIN_DENSITY) {
    return reject(
      0.3,
      `A 尾 8s 人声密度 ${(aTail.density * 100).toFixed(1)}% < ${(A_TAIL_MIN_DENSITY * 100).toFixed(0)}%，没有可接的末句`,
    );
  }

  // 4) B 首句必须在 [0.8s, 30s] 内。这里不再用 window*0.85：窗口不足时
  //    真正的处理是“从首句前截一段前奏”，不是把整对歌判成不能衔接。
  const latestMs = MAX_FIRST_MS;
  if (bRel < MIN_FIRST_SEC * 1000) {
    return reject(
      0.26,
      `B 首句 ${(bRel / 1000).toFixed(2)}s 早于 ${MIN_FIRST_SEC}s，没有可垫的前奏`,
    );
  }
  if (bRel > latestMs) {
    return reject(
      0.24,
      `B 首句 ${(bRel / 1000).toFixed(1)}s 晚于可对齐上限 ${(latestMs / 1000).toFixed(1)}s`,
    );
  }

  // 5) 首句前不能已经有一堵人声墙：那说明进点落在唱段中间。
  if (bWall.usable && bWall.density > WALL_THRESHOLD) {
    return reject(
      0.22,
      `B 首句前 ${(bWall.density * 100).toFixed(0)}% 的帧在唱（人声墙 > ${(WALL_THRESHOLD * 100).toFixed(0)}%），进点落在唱段中间`,
    );
  }

  // ---- 通过硬门槛后评分：0.55–0.95，越接近 1 越稳。 ----
  let score = 0.62;
  const densityLift = clamp((aTail.density - A_TAIL_MIN_DENSITY) / 0.5, 0, 1) * 0.08;
  score += densityLift;
  const ratioPenalty = Math.abs(ratio - 1);
  score += Math.max(0, 0.08 - ratioPenalty * 0.22);
  const firstSec = bRel / 1000;
  if (firstSec >= 1 && firstSec <= 6) score += 0.08;
  else if (firstSec <= 8) score += 0.04;
  score += (1 - bWall.density) * 0.04;
  if (bStats.segments >= 2) score += 0.03;
  score = clamp(Math.round(score * 1000) / 1000, 0.55, 0.95);

  reasons.push(`A 尾 8s 人声密度 ${(aTail.density * 100).toFixed(0)}%，有末句可接`);
  reasons.push(`B 首句 ${firstSec.toFixed(2)}s，落在 [0.8, ${(latestMs / 1000).toFixed(1)}]s 对齐窗口`);
  reasons.push(`BPM 比 ${ratio.toFixed(2)}，速度兼容`);
  if (bWall.usable) {
    reasons.push(`B 首句前在唱 ${(bWall.density * 100).toFixed(0)}%，未形成人声墙`);
  }
  return { score, use: score >= 0.55, reasons, metrics };
}
