/**
 * 六轨窗口的轻量音色特征：不依赖宿主再跑一次分析，直接用已经解码好的 AudioBuffer
 * 估每条轨的低/中/高频能量与整体电平。它只用于「这条轨能不能直接换」的判断，
 * 不是严谨的频谱分析；但足够把鼓/贝斯/吉他这类音色差异大的轨从硬交换里区分出来。
 */

import type { SixStem, SixStemSpan, V3RecipePlan, V3StemTiming } from './types';
import { SIX_STEMS } from './types';

export interface StemProfile {
  /** 整段 RMS，dBFS */
  rmsDb: number;
  /** 低/中/高频能量占比，三者归一化到 1 */
  low: number;
  mid: number;
  high: number;
  /** 85Hz 以下与整轨的 RMS 比，用于区分深低音和中低频突出的贝斯。 */
  sub?: number;
  /** 粗略谱心，Hz */
  centroid: number;
  /** 前 4 秒 RMS，用于 B 的弱前奏母带匹配；缺省回退 rmsDb */
  introDb?: number;
  /** 后 4 秒 RMS，用于 A 尾段判断 */
  outroDb?: number;
}

export type SixStemProfiles = Record<SixStem, StemProfile>;

const SILENCE_DB = -120;
const SILENT = -80;

function clamp01(value: number): number {
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

function profileBuffer(buffer: AudioBuffer, offsetSec: number, seconds: number): StemProfile {
  const channels = Math.max(1, Math.min(2, buffer.numberOfChannels));
  const sampleRate = buffer.sampleRate;
  const start = Math.max(0, Math.round(offsetSec * sampleRate));
  const length = Math.min(buffer.length - start, Math.round(seconds * sampleRate));
  if (!(length > 0) || !sampleRate) return { rmsDb: SILENCE_DB, low: 0, mid: 0, high: 0, centroid: 0 };
  // 8 kHz 左右足够判断三频段，30 s 窗口也只有 ~240k 个采样点。
  const step = Math.max(1, Math.floor(sampleRate / 8000));
  // 状态每 step 帧更新一次，必须用抽样后的采样率，否则 48k 的 180Hz 分界实际只有 30Hz。
  const alphaLow = 1 - Math.exp((-2 * Math.PI * 180 * step) / sampleRate);
  const alphaMid = 1 - Math.exp((-2 * Math.PI * 2600 * step) / sampleRate);
  const alphaSub = 1 - Math.exp((-2 * Math.PI * 85 * step) / sampleRate);
  let subSq = 0;
  let lowState = 0;
  let midState = 0;
  let sumSq = 0;
  let lowSq = 0;
  let midSq = 0;
  let highSq = 0;
  let count = 0;
  let introSq = 0;
  let introCount = 0;
  let outroSq = 0;
  let outroCount = 0;
  const introEnd = Math.min(length, Math.floor(sampleRate * 4));
  const outroStart = Math.max(0, length - Math.floor(sampleRate * 4));
  for (let ch = 0; ch < channels; ch += 1) {
    const data = buffer.getChannelData(ch);
    let sub = 0;
    lowState = 0;
    midState = 0;
    for (let i = 0; i < length; i += step) {
      const x = data[start + i] ?? 0;
      sub += alphaSub * (x - sub);
      subSq += sub * sub;
      lowState += alphaLow * (x - lowState);
      midState += alphaMid * (x - midState);
      const low = lowState;
      const mid = midState - lowState;
      const high = x - midState;
      sumSq += x * x;
      if (i < introEnd) { introSq += x * x; introCount += 1; }
      if (i >= outroStart) { outroSq += x * x; outroCount += 1; }
      lowSq += low * low;
      midSq += mid * mid;
      highSq += high * high;
      count += 1;
    }
  }
  if (!count) return { rmsDb: SILENCE_DB, low: 0, mid: 0, high: 0, centroid: 0 };
  const rms = Math.sqrt(sumSq / count);
  const low = Math.sqrt(lowSq / count);
  const mid = Math.sqrt(midSq / count);
  const high = Math.sqrt(highSq / count);
  const total = low + mid + high;
  if (total <= 1e-9) return { rmsDb: SILENCE_DB, low: 0, mid: 0, high: 0, centroid: 0 };
  return {
    rmsDb: rms > 1e-7 ? 20 * Math.log10(rms) : SILENCE_DB,
    sub: clamp01(Math.sqrt(subSq / sumSq)),
    low: low / total,
    mid: mid / total,
    high: high / total,
    centroid: (low * 120 + mid * 900 + high * 5000) / total,
    introDb: introCount > 0 && introSq > 1e-12 ? 20 * Math.log10(Math.sqrt(introSq / introCount)) : SILENCE_DB,
    outroDb: outroCount > 0 && outroSq > 1e-12 ? 20 * Math.log10(Math.sqrt(outroSq / outroCount)) : SILENCE_DB,
  };
}

/** 从实际分轨提取约 50ms 的双声道 RMS。先按声道累积能量，避免反相抵消。 */
export function stemActivity(span: SixStemSpan, startSec: number, durationSec: number, rate = 1) {
  const count = Math.max(1, Math.ceil(durationSec / 0.05));
  const activity = {} as Record<SixStem, number[]>;
  const levels = {} as Record<SixStem, number[]>;
  let peak = 0;
  for (const stem of SIX_STEMS) {
    const buf = span.stems[stem];
    const channels = Array.from({length: Math.min(2, buf.numberOfChannels)}, (_, i) => buf.getChannelData(i));
    const step = Math.max(1, Math.floor(buf.sampleRate / 6000));
    const frame = (i: number) => Math.max(0, Math.min(buf.length,
      Math.round((startSec - span.startSec + i * durationSec * rate / count) * buf.sampleRate)));
    const rms = Array.from({length: count}, (_, i) => {
      let energy = 0, n = 0;
      const end = frame(i + 1);
      for (let j = frame(i); j < end; j += step) {
        for (const channel of channels) {
          energy += channel[j]! ** 2;
          n++;
        }
      }
      return Math.sqrt(energy / Math.max(1, n));
    });
    levels[stem] = rms;
    const max = Math.max(...rms);
    peak = Math.max(peak, max);
    // 以本轨峰值为参照，保留弱乐器，忽略分离串音和底噪。
    const floor = Math.max(0.0001, max * 0.03);
    activity[stem] = rms.map(v => clamp01((v / floor - 1) / 3));
  }
  return { activity, levels, peak };
}

/** 分析一整段六轨窗口。任何一条轨读失败都退回静音特征，不阻塞过渡。 */
export function analyzeSixStemSpan(span: SixStemSpan, startSec = span.startSec, seconds = span.durationSec): SixStemProfiles {
  const profiles = {} as SixStemProfiles;
  for (const stem of SIX_STEMS) {
    try {
      profiles[stem] = profileBuffer(span.stems[stem], startSec - span.startSec, seconds);
    } catch {
      profiles[stem] = { rmsDb: SILENCE_DB, low: 0, mid: 0, high: 0, centroid: 0 };
    }
  }
  return profiles;
}

/**
 * 0..1 的可替换度：三频段形状余弦相似度 + 电平接近度。
 * 1 = 几乎同一种声音，可以硬交换；0 = 完全不同，必须靠混响/重叠掩盖。
 */
export function stemSimilarity(a: StemProfile, b: StemProfile): number {
  if (a.rmsDb <= SILENT || b.rmsDb <= SILENT) return 0;
  const dot = a.low * b.low + a.mid * b.mid + a.high * b.high;
  const na = Math.hypot(a.low, a.mid, a.high);
  const nb = Math.hypot(b.low, b.mid, b.high);
  const band = na > 1e-9 && nb > 1e-9 ? clamp01(dot / (na * nb)) : 0;
  const level = a.rmsDb <= SILENCE_DB || b.rmsDb <= SILENCE_DB
    ? 0
    : clamp01(1 - Math.abs(a.rmsDb - b.rmsDb) / 18);
  return clamp01(band * 0.68 + level * 0.32);
}



/**
 * 逐轨换手时序：不是固定时间表，而是由两首歌这条轨的实际内容算出来。
 *
 *  - fit 高（音色/电平接近）：允许更早进入、更长重叠、更晚收完；
 *  - fit 低：B 晚进、A 早退，缩短硬叠时间，避免两条不像的轨长时间糊在一起；
 *  - 六轨默认先后只作为很弱的先验（鼓/贝斯略前、人声略后），不会盖过内容差异。
 *
 * 返回值是窗口比例；最终仍会被 0.04–0.995 夹住，并由 longExchangeBaseline 转成等功率曲线。
 */

export function stemTimingMap(
  a: SixStemProfiles,
  b: SixStemProfiles,
  durationSec = 12,
): Partial<Record<SixStem, V3StemTiming>> {
  const order: SixStem[] = ['drums', 'bass', 'other', 'guitar', 'piano', 'vocals'];
  const out: Partial<Record<SixStem, V3StemTiming>> = {};
  order.forEach((stem) => {
    const pa = a[stem];
    const pb = b[stem];
    const fit = stemSimilarity(pa, pb);
    const level = pa.rmsDb <= SILENT || pb.rmsDb <= SILENT
      ? 0
      : clamp01(1 - Math.abs(pa.rmsDb - pb.rmsDb) / 16);
    const bright = pa.centroid <= 0 || pb.centroid <= 0
      ? 0
      : clamp01(1 - Math.abs(pa.centroid - pb.centroid) / 5200);
    const weight = clamp01(fit * 0.55 + level * 0.27 + bright * 0.18);
    // 真正的“分布式”时间表：每条轨有自己的进场、叠加、A 退出和完成点，
    // 不是把六条曲线都推到 90% 之后。顺序由简到繁：鼓 → 贝斯 → 器乐 → 吉他 → 钢琴 → 人声；
    // 先让音色最单纯、最容易让位的声部退出，把和声/旋律更丰富的声部留到后面。
    const roleEnter: Record<SixStem, number> = {
      drums: 0.08, bass: 0.12, other: 0.18, guitar: 0.24, piano: 0.30, vocals: 0.36,
    };
    const roleEnd: Record<SixStem, number> = {
      drums: 0.62, bass: 0.68, other: 0.74, guitar: 0.80, piano: 0.86, vocals: 0.96,
    };
    const fitBias = weight - 0.5;
    const enterPct = clamp01(Math.min(0.52, Math.max(0.03, roleEnter[stem] + fitBias * 0.05)));
    const endPct = clamp01(Math.min(0.995, Math.max(0.45, roleEnd[stem] + fitBias * 0.05)));
    // 高适配 = 允许更长重叠；低适配 = 缩短硬叠，避免两条不像的轨长时间糊在一起。
    const overlap = Math.min(0.34, Math.max(0.14, 0.18 + weight * 0.14));
    const aExitPct = clamp01(Math.min(endPct - 0.10, Math.max(0.30, endPct - overlap)));
    // A 出曲高通：B 的低频越强、两轨越不像，A 越需要让出低频。人声不做高通，避免齿音/字头变薄。
    const lowPressure = clamp01((pb.low - pa.low) * 2.2);
    const aExitHp = stem === 'vocals' ? 20 : Math.round(40 + lowPressure * 150 + (1 - fit) * 55);
    out[stem] = {
      enterPct: Math.round(enterPct * 1000) / 1000,
      aExitPct: Math.round(Math.min(endPct, Math.max(enterPct + 0.16, aExitPct)) * 1000) / 1000,
      endPct: Math.round(Math.max(enterPct + 0.18, endPct) * 1000) / 1000,
      weight: Math.round(weight * 1000) / 1000,
      beta: Math.round(Math.min(1.75, Math.max(0.85, 1 + (1 - weight) * 0.55)) * 1000) / 1000,
      aExitHp: Math.round(Math.min(240, Math.max(20, aExitHp))),
    };
  });

  // 用户 2026-12-11：不同声部不能贴在一起。按过渡实际时长给非人声轨排出
  // 最小秒数间隔：短过渡也至少约 0.55s，长过渡最多约 1.2s；六条曲线各自
  // 在自己的完成点落位，而不是全部挤在 70–90%。
  const nonVocal = (Object.keys(out) as SixStem[])
    .filter((stem) => stem !== 'vocals')
    .sort((left, right) => (out[left]?.endPct ?? 0) - (out[right]?.endPct ?? 0));
  const count = Math.max(1, nonVocal.length);
  const fullStart = 0.62;
  const fullSpan = 0.96 - fullStart;
  const requestedFullGap = Math.min(0.12, Math.max(0.055, 0.9 / Math.max(5, durationSec)));
  const fullGap = Math.min(requestedFullGap, fullSpan / Math.max(1, count - 1));
  const enterStart = 0.07;
  const requestedEnterGap = Math.min(0.075, Math.max(0.03, 0.55 / Math.max(5, durationSec)));
  const enterGap = Math.min(requestedEnterGap, 0.28 / Math.max(1, count - 1));
  nonVocal.forEach((stem, index) => {
    const timing = out[stem];
    if (!timing) return;
    const enterPct = enterStart + index * enterGap;
    const endPct = fullStart + index * fullGap;
    timing.enterPct = Math.round(enterPct * 1000) / 1000;
    timing.endPct = Math.round(endPct * 1000) / 1000;
    timing.aExitPct = Math.round(
      Math.min(endPct - 0.18, Math.max(enterPct + 0.18, endPct - (0.20 + timing.weight * 0.10))) * 1000,
    ) / 1000;
  });
  return out;
}

export function stemFitMap(a: SixStemProfiles, b: SixStemProfiles): Partial<Record<SixStem, number>> {
  const out: Partial<Record<SixStem, number>> = {};
  for (const stem of SIX_STEMS) out[stem] = Math.round(stemSimilarity(a[stem], b[stem]) * 1000) / 1000;
  if (a.bass.sub !== undefined && b.bass.sub !== undefined) {
    const gap = Math.abs(a.bass.sub - b.bass.sub);
    out.bass = Math.round(clamp01(out.bass! - 0.8 * gap) * 1000) / 1000;
  }
  return out;
}


// 用各轨的线性功率之和估计总电平。缺失的吉他等静音轨不应把均值拉低十几 dB。
export function sixTrackMatchDb(a: SixStemProfiles, b: SixStemProfiles, aKey: 'rmsDb' | 'introDb' | 'outroDb' = 'introDb'): number {
  const energy = (profiles: SixStemProfiles, key: typeof aKey): number => {
    let sum = 0;
    for (const stem of SIX_STEMS) {
      const db = profiles[stem][key] ?? profiles[stem].rmsDb;
      if (Number.isFinite(db) && db > -70) sum += 10 ** (db / 10);
    }
    return sum;
  };
  const left = energy(a, aKey), right = energy(b, 'introDb');
  if (!left || !right) return 0;
  const value = 10 * Math.log10(left / right);
  return Math.max(-15, Math.min(15, Math.round(value * 1000) / 1000));
}

/** 前四秒安静不等于整段都轻。用补偿期内最响的 250ms 给母带匹配和两路托举共用一个上限。 */
export function limitIntroBoost(plan: V3RecipePlan): void {
  const levels = plan.stemActivity;
  const n = levels?.drums?.rmsB?.length;
  if (!levels || !n) return;
  const hold = Math.max(plan.introLiftHoldSec ?? 0, plan.stemIntroLiftHoldSec ?? 0);
  const frames = Math.min(n, Math.ceil(n * Math.max(0.65, (hold + 1.2) / plan.durationSec)));
  const peak = (key: 'rmsA' | 'rmsB') => {
    let highest = 0;
    for (let i = 0; i < frames; i += 5) {
      let sum = 0;
      for (const stem of SIX_STEMS) {
        const values = levels[stem]?.[key];
        if (!values) continue;
        for (let j = i; j < Math.min(i + 5, frames); j++) sum += values[j] ** 2;
      }
      highest = Math.max(highest, sum);
    }
    return highest;
  };
  const a = peak('rmsA'), b = peak('rmsB');
  if (!a || !b) return;
  const budget = Math.max(0, Math.min(plan.matchCapDb ?? 9, 9, 10 * Math.log10(a / b) + 1));
  plan.matchDb = Math.max(-6, Math.min(budget, plan.matchDb ?? 0));
  const room = Math.max(0, budget - Math.max(0, plan.matchDb));
  plan.introLiftDb = Math.min(room, plan.introLiftDb ?? 0);
  plan.stemIntroLiftDb = Math.min(room - plan.introLiftDb, plan.stemIntroLiftDb ?? 0);
}
