/** 六轨过渡的局部运动特征。只读取已解码的播放窗口，供自动策略判断“这一层此刻有没有持续内容”。 */

import { SIX_STEMS, type SixStem, type SixStemSpan } from './types';
import type { StemProfile } from './stemFeatures';

export const MIX_FEATURE_VERSION = 1;

export interface MusicalMotion {
  /** 有声帧占比 */
  duty: number;
  /** 平均每秒起音次数，只统计从无声到有声的真实进入 */
  onsetRate: number;
  /** 首末有声之间最长的内部停顿，秒 */
  longestGapSec: number;
  /** 有声连续段平均长度，秒 */
  continuitySec: number;
  /** 首段有声开始，秒。全静音为 null */
  firstActiveSec: number | null;
  /** 末段有声结束，秒。全静音为 null */
  lastActiveSec: number | null;
  /** 有声部分电平起伏的变异系数，持续垫底低，鼓点高 */
  pulseStrength: number;
  /** 0..1，特征依据是否足够 */
  confidence: number;
}

export interface BassQuality {
  sub: number;
  low: number;
  mid: number;
  high: number;
  centroid: number;
  /** 大多数有声时间都续着，允许做泛音预热和较慢交接 */
  sustained: boolean;
  /** 有真实低频，且不是只有分离底噪 */
  valid: boolean;
  motion: MusicalMotion;
}

export interface CoherenceReport {
  /** -1..1，零时差附近的能量加权相关 */
  value: number;
  /** 有足够重叠能量的窗口数 */
  frames: number;
  confidence: number;
}

export interface MixFeatures {
  version: typeof MIX_FEATURE_VERSION;
  frameSec: number;
  durationSec: number;
  a: Record<SixStem, MusicalMotion>;
  b: Record<SixStem, MusicalMotion>;
  bassA: BassQuality;
  bassB: BassQuality;
  /** 同名义分轨是否像同一段声音。不同乐器不据此判断音乐相似。 */
  coherence: Partial<Record<SixStem, CoherenceReport>>;
}

export interface MixFeatureInput {
  durationSec: number;
  bRate: number;
  a: { activity: Record<SixStem, number[]>; levels: Record<SixStem, number[]>; peak: number };
  b: { activity: Record<SixStem, number[]>; levels: Record<SixStem, number[]>; peak: number };
  bassA?: StemProfile;
  bassB?: StemProfile;
  coherence?: Partial<Record<SixStem, CoherenceReport>>;
}

const EMPTY_MOTION: MusicalMotion = {
  duty: 0, onsetRate: 0, longestGapSec: 0, continuitySec: 0,
  firstActiveSec: null, lastActiveSec: null, pulseStrength: 0, confidence: 0,
};

/** 将 50ms 帧转成可比较的持续度、停顿与起音特征。绝对与相对门槛同时生效。 */
export function motionFromLevels(
  activity: readonly number[] | undefined,
  levels: readonly number[] | undefined,
  durationSec: number,
  referencePeak = 0,
): MusicalMotion {
  const activityValues = activity && activity.length ? activity : [];
  const levelValues = levels && levels.length === activityValues.length ? levels : undefined;
  const n = activityValues.length;
  if (!n || !(durationSec > 0)) return { ...EMPTY_MOTION };
  const frameSec = durationSec / n;
  let ownPeak = 0;
  for (let i = 0; i < n; i += 1) {
    const value = levelValues ? Number(levelValues[i]) : Number(activityValues[i]);
    if (Number.isFinite(value) && value > ownPeak) ownPeak = value;
  }
  const usablePeak = Math.max(ownPeak, 1e-12);
  const reference = Number.isFinite(referencePeak) ? Math.max(0, referencePeak) : 0;
  const absoluteFloor = Math.max(1e-6, reference * 0.004);
  const relativeFloor = usablePeak * 0.055;
  const raw: boolean[] = [];
  for (let i = 0; i < n; i += 1) {
    const a = Number(activityValues[i]);
    const l = levelValues ? Number(levelValues[i]) : a;
    const audible = Number.isFinite(a) && Number.isFinite(l)
      && a >= 0.32 && l >= Math.max(absoluteFloor, relativeFloor);
    raw.push(audible);
  }
  // 单帧抖动不算一次起音。保留孤立的一帧，只有夹在活动两侧的孤立空隙会合并。
  const active = raw.slice();
  for (let i = 1; i < n - 1; i += 1) {
    if (!raw[i] && raw[i - 1] && raw[i + 1]) active[i] = true;
  }
  const activeCount = active.reduce((sum, v) => (sum + (v ? 1 : 0)), 0);
  if (!activeCount) return { ...EMPTY_MOTION, confidence: ownPeak >= absoluteFloor ? 0.25 : 0 };
  let first = -1;
  let last = -1;
  let onsets = 0;
  let runs = 0;
  let longestGapFrames = 0;
  let gap = 0;
  let run = 0;
  let runFrames = 0;
  const activeLevels: number[] = [];
  for (let i = 0; i < n; i += 1) {
    if (active[i]) {
      if (first < 0) first = i;
      last = i;
      if (i === 0 || !active[i - 1]) runs += 1;
      if (gap > 0) longestGapFrames = Math.max(longestGapFrames, gap);
      gap = 0;
      run += 1;
      if (levelValues) activeLevels.push(Math.max(0, Number(levelValues[i]) || 0));
    } else {
      if (first >= 0) gap += 1;
      if (run > 0) {
        runFrames += run;
        run = 0;
      }
    }
  }
  runFrames += run;
  if (active[n - 1]) onsets = runs;
  // 起音必须前面确实有至少一帧静音，首帧算作一次进入。
  let entering = active[0] ? 1 : 0;
  for (let i = 1; i < n; i += 1) if (active[i] && !active[i - 1]) entering += 1;
  onsets = entering;
  let pulse = 0;
  if (activeLevels.length > 1) {
    const mean = activeLevels.reduce((s, v) => s + v, 0) / activeLevels.length;
    if (mean > 1e-12) {
      const variance = activeLevels.reduce((s, v) => s + (v - mean) ** 2, 0) / activeLevels.length;
      pulse = clamp(Math.sqrt(variance) / mean, 0, 2);
    }
  }
  const duty = activeCount / n;
  const confidence = clamp01(Math.sqrt(ownPeak / Math.max(absoluteFloor, 1e-12)) * 0.25 + activeCount / n * 0.5);
  return {
    duty: round(duty),
    onsetRate: round(onsets / durationSec),
    longestGapSec: round(longestGapFrames * frameSec),
    continuitySec: round(runs ? runFrames / runs * frameSec : 0),
    firstActiveSec: round(first * frameSec),
    lastActiveSec: round(Math.min(durationSec, (last + 1) * frameSec)),
    pulseStrength: round(pulse),
    confidence: round(confidence),
  };
}

function clamp(value: number, lo: number, hi: number): number {
  return Number.isFinite(value) ? Math.max(lo, Math.min(hi, value)) : lo;
}

function clamp01(value: number): number {
  return clamp(value, 0, 1);
}

function round(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function bassQuality(profile: StemProfile | undefined, motion: MusicalMotion): BassQuality {
  const valid = Boolean(profile && Number.isFinite(profile.rmsDb) && profile.rmsDb > -80 && profile.low > 0.08
    && motion.duty > 0.02);
  if (!profile || !valid) {
    return {
      sub: Number(profile?.sub) || 0, low: Number(profile?.low) || 0, mid: Number(profile?.mid) || 0,
      high: Number(profile?.high) || 0, centroid: Number(profile?.centroid) || 0,
      sustained: false, valid: false, motion,
    };
  }
  const sustained = motion.duty >= 0.52 && motion.continuitySec >= 0.32 && motion.longestGapSec <= 0.65
    && motion.pulseStrength <= 1.05;
  return {
    sub: round(clamp01(profile.sub ?? 0)),
    low: round(clamp01(profile.low)),
    mid: round(clamp01(profile.mid)),
    high: round(clamp01(profile.high)),
    centroid: round(Math.max(0, profile.centroid)),
    sustained,
    valid: true,
    motion,
  };
}

export function analyzeMixFeatures(input: MixFeatureInput): MixFeatures {
  const duration = Number.isFinite(input.durationSec) && input.durationSec > 0 ? input.durationSec : 0;
  const a = {} as Record<SixStem, MusicalMotion>;
  const b = {} as Record<SixStem, MusicalMotion>;
  for (const stem of SIX_STEMS) {
    a[stem] = motionFromLevels(input.a.activity[stem], input.a.levels[stem], duration, input.a.peak);
    b[stem] = motionFromLevels(input.b.activity[stem], input.b.levels[stem], duration, input.b.peak);
  }
  const frameCount = input.a.activity.drums?.length ?? 0;
  const frameSec = frameCount > 0 && duration > 0 ? round(duration / frameCount) : 0;
  return {
    version: MIX_FEATURE_VERSION,
    frameSec,
    durationSec: round(duration),
    a,
    b,
    bassA: bassQuality(input.bassA, a.bass),
    bassB: bassQuality(input.bassB, b.bass),
    coherence: input.coherence ? { ...input.coherence } : {},
  };
}

/**
 * 同名义分轨在计划时间上的零时差相关。只在两边都足够响的窗口计入，
 * 避免静音段把相关伪装成零。低通为约 180Hz 的一阶累计。
 */
export function measureStemCoherence(
  spanA: SixStemSpan,
  spanB: SixStemSpan,
  startA: number,
  startB: number,
  durationSec: number,
  bRate: number,
  stem: SixStem,
): CoherenceReport {
  try {
    const a = spanA.stems[stem];
    const b = spanB.stems[stem];
    if (!a || !b || !(durationSec > 0) || !(bRate > 0)) return { value: 0, frames: 0, confidence: 0 };
    const frames = Math.min(400, Math.max(1, Math.floor(durationSec / 0.08)));
    const per = Math.max(128, Math.floor(durationSec / frames * a.sampleRate));
    const step = Math.max(1, Math.floor(a.sampleRate / 4000));
    const bStep = Math.max(1, Math.floor(b.sampleRate / 4000));
    const atA = (planSec: number) => Math.round((startA - spanA.startSec + planSec) * a.sampleRate);
    const atB = (planSec: number) => Math.round((startB - spanB.startSec + planSec * bRate) * b.sampleRate);
    let dot = 0;
    let ea = 0;
    let eb = 0;
    let used = 0;
    for (let f = 0; f < frames; f += 1) {
      const planT = f * durationSec / frames;
      const a0 = atA(planT);
      const b0 = atB(planT);
      const count = Math.min(per / step, Math.floor((b.length - b0) / bStep), Math.floor((a.length - a0) / step));
      if (count < 8) continue;
      let d = 0, xa = 0, xb = 0, n = 0;
      for (let ch = 0; ch < Math.min(2, a.numberOfChannels, b.numberOfChannels); ch += 1) {
        const da = a.getChannelData(ch);
        const db = b.getChannelData(ch);
        for (let i = 0; i < count; i += 1) {
          const x = da[a0 + i * step] ?? 0;
          const y = db[b0 + i * bStep] ?? 0;
          d += x * y; xa += x * x; xb += y * y; n += 1;
        }
      }
      // 单窗能量门槛相对全局尚无参照，先要求超过数字静音，随后按能量加权。
      if (n > 0 && xa > 1e-7 && xb > 1e-7) {
        dot += d; ea += xa; eb += xb; used += 1;
      }
    }
    if (!used || ea <= 1e-12 || eb <= 1e-12) return { value: 0, frames: 0, confidence: 0 };
    const value = clamp(dot / Math.sqrt(ea * eb), -1, 1);
    const confidence = clamp01(Math.min(1, used / Math.max(1, Math.floor(durationSec / 0.16))) * (ea + eb > 1e-4 ? 1 : 0.35));
    return { value: round(value), frames: used, confidence: round(confidence) };
  } catch {
    return { value: 0, frames: 0, confidence: 0 };
  }
}

export function measureMixCoherence(
  spanA: SixStemSpan, spanB: SixStemSpan, startA: number, startB: number, durationSec: number, bRate: number,
): Partial<Record<SixStem, CoherenceReport>> {
  const out: Partial<Record<SixStem, CoherenceReport>> = {};
  for (const stem of SIX_STEMS) out[stem] = measureStemCoherence(spanA, spanB, startA, startB, durationSec, bRate, stem);
  return out;
}

