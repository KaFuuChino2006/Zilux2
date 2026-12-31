import type { SixStemSpan } from './types';

export interface PhraseCues {
  ending: string;
  // 候选句相对首句的 B 文件秒，保留原曲字头用于小幅加分。
  opening: { offset: number; head: string }[];
}

export interface VocalMatch {
  line: number;
  score: number;
  offsetSec: number;
  endSec: number;
  firstSec: number;
  // 最后交接之前，B 可以完整唱进 A 换气处的短句。
  passes: { start: number; end: number }[];
}

const HOP = 0.02;

// 以 20ms 双声道能量校对歌词时间，找真实发声。拒绝仅有分离底噪的片段。
function voice(span: SixStemSpan, start: number, duration: number, rate: number) {
  const buf = span.stems.vocals;
  const channels = Array.from({ length: Math.min(2, buf.numberOfChannels) }, (_, i) => buf.getChannelData(i));
  const sample = (t: number) => Math.max(0, Math.min(buf.length, Math.round(
    (start - span.startSec + t * rate) * buf.sampleRate)));
  const rms = Array.from({ length: Math.ceil(duration / HOP) }, (_, i) => {
    const lo = sample(i * HOP), hi = sample((i + 1) * HOP);
    let sum = 0;
    for (const ch of channels) for (let j = lo; j < hi; j += 4) sum += ch[j] ** 2;
    return Math.sqrt(4 * sum / Math.max(1, (hi - lo) * channels.length));
  });
  const floor = Math.max(0.0015, Math.max(...rms) * 0.10);
  const active = rms.map((v, i) => v > floor && (rms[i - 1] > floor || rms[i + 1] > floor));

  // 在真实字头/尾音约 240ms 内比较归一化频带包络，忽略录音响度差。
  // 对应的是唱出来的音色和元音相似度，不依赖特定语言的拼音表。
  function spectrum(frame: number) {
    const lo = sample(frame * HOP), hi = sample((frame + 12) * HOP);
    if (hi - lo < 0.1 * buf.sampleRate) return;
    const bands = [100, 180, 300, 480, 750, 1150, 1750, 2600, 3800, 5500];
    const energy = bands.map(() => 0);
    for (const ch of channels) {
      for (let k = 0; k < bands.length; k++) {
        // 二阶带通，Q=2。每个候选只处理一个字，无需扫描全曲或额外模型。
        const w = 2 * Math.PI * bands[k] / buf.sampleRate;
        const alpha = Math.sin(w) / 4;
        const scale = alpha / (1 + alpha);
        const c1 = 2 * Math.cos(w) / (1 + alpha), c2 = (1 - alpha) / (1 + alpha);
        let prev = 0, prev2 = 0;
        for (let j = lo; j < hi; j++) {
          const y = scale * (ch[j] - (ch[j - 2] ?? 0)) + c1 * prev - c2 * prev2;
          energy[k] += y * y;
          prev2 = prev;
          prev = y;
        }
      }
    }
    const total = energy.reduce((s, v) => s + v, 0);
    return total > 1e-8 ? energy.map(v => v / total) : undefined;
  }
  return { active, spectrum };
}

/** 只有前面的完整唱句能落在 A 的空隙里、并且后一句明显更接近时才改变 B 入口。 */
export function matchVocalPhrases(
  cues: PhraseCues, spanA: SixStemSpan, spanB: SixStemSpan,
  startA: number, startB: number, duration: number, rate: number, lastSec: number,
): VocalMatch | undefined {
  if (cues.opening.length < 2 || !(lastSec > 0) || !(rate > 0)) return;
  const a = voice(spanA, startA, duration, 1);
  const b = voice(spanB, startB, duration + cues.opening.at(-1)!.offset / rate + 0.5, rate);
  const last = a.active.lastIndexOf(true);
  if (last < 6 || Math.abs(last * HOP - lastSec) > 1.2) return;
  const ref = a.spectrum(Math.max(0, last - 11));
  if (!ref) return;
  const endSec = (last + 1) * HOP;
  let best: VocalMatch | undefined;
  let baseline = 0;
  for (const [index, cue] of cues.opening.entries()) {
    const shift = cue.offset / rate;
    const at = Math.round((duration + shift) / HOP);
    const attack = b.active.findIndex((v, i) => v && i >= at - 4 && i <= at + 11);
    const bins = attack < 0 ? undefined : b.spectrum(attack);
    // 未确认首句真实起音时，后续句也没有可靠参照，不改入口。
    if (!bins) {
      if (index === 0) return;
      continue;
    }
    const distance = ref.reduce((s, v, k) => s + Math.abs(v - bins[k]), 0) / 2;
    const score = 1 - distance + (cues.ending && cues.ending === cue.head ? 0.10 : 0);
    if (index === 0) { baseline = score; continue; }
    if (shift > duration - 0.35 || score < Math.max(0.76, baseline + 0.09, best?.score ?? 0)) continue;
    if (b.active.slice(0, Math.ceil(shift / HOP)).some(Boolean)) continue;
    // 用原文件里的全部人声检查冲突，不能只看逐句时间戳。唱句间小于 240ms 的
    // 换气合并，至少留 140ms 给麦克风开关；任意一句撞词就放弃这个候选。
    const passes: VocalMatch['passes'] = [];
    for (let i = Math.round(shift / HOP); i < at - 6; i++) {
      if (!b.active[i]) continue;
      const t = i * HOP - shift;
      const previous = passes.at(-1);
      if (previous && t - previous.end < 0.24) previous.end = t + HOP;
      else passes.push({ start: t, end: t + HOP });
    }
    if (!passes.length || passes[0].start < 0.14 || passes.some(p => p.end - p.start < 0.10 ||
      a.active.slice(Math.max(0, Math.floor((p.start - 0.14) / HOP)), Math.ceil((p.end + 0.14) / HOP)).some(Boolean))) continue;
    if (cues.opening.slice(0, index).some(line => {
      const t = duration + line.offset / rate - shift;
      return !passes.some(p => p.start <= t + 0.22 && p.end >= t - 0.08);
    })) continue;
    const firstSec = passes.find(p => p.start > endSec)?.start ?? duration;
    best = { line: index + 1, score, offsetSec: cue.offset, endSec, firstSec, passes: passes.filter(p => p.end < endSec) };
  }
  return best;
}
