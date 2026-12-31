/** 日常六轨的器乐调度。先决定哪一边有内容，再在可用区间内排拍点和音色。 */
import { clamp, type SixStem, type V3DeckId, type V3Param, type V3RecipePlan } from './types';
import type { CompiledAutomation, CompiledPoint } from './plan';
import { shouldFallbackWideBpm } from './adaptive';
import { V3_POLICY_CONFIG } from './policyConfig';
import {
  bassTransferGains, chooseTransferMode, transferFilters, transferGains,
  type TransferDecision, type TransferMode, type TransferRole,
} from './layerBalance';

const HARMONY = ['other', 'guitar', 'piano'] as const;
type Instrument = Exclude<SixStem, 'vocals'>;
type Levels = { a: number[]; b: number[] };
type Window = { from: number; to: number };

interface Move {
  // 三个交接中心按过渡比例计。宽度按拍计，spread 是相邻器乐的间隔（拍）。
  drums: number;
  bass: number;
  harmony: number;
  beats: number;
  spread: number;
}

const MOVES: Record<string, Move> = {
  'blend-smooth':         { drums: 0.50, bass: 0.58, harmony: 0.48, beats: 12, spread: 0.25 },
  'blend-drum-first':     { drums: 0.22, bass: 0.47, harmony: 0.68, beats: 4,  spread: 1 },
  'blend-bass-last':      { drums: 0.38, bass: 0.82, harmony: 0.46, beats: 6,  spread: 1 },
  'blend-reverb-bridge':  { drums: 0.61, bass: 0.64, harmony: 0.38, beats: 8,  spread: 0.5 },
  'blend-reverb-tail':    { drums: 0.42, bass: 0.50, harmony: 0.72, beats: 4,  spread: 0.5 },
  'blend-gentle-lowpass': { drums: 0.54, bass: 0.68, harmony: 0.54, beats: 8,  spread: 1 },
  'blend-vocal-window':   { drums: 0.35, bass: 0.54, harmony: 0.35, beats: 5,  spread: 0.5 },
  'blend-stagger':        { drums: 0.26, bass: 0.42, harmony: 0.62, beats: 3,  spread: 3 },
};

export function useDailyExchange(plan: V3RecipePlan): boolean {
  const lab = plan.lab;
  return Boolean(plan.exchange && MOVES[plan.id] && plan.durationSec >= 0.6 && plan.tailHandoffStartSec === undefined
    && !(lab && [lab.aHoldPct, lab.aGonePct, lab.bEntryLevel, lab.bFullPct, lab.curve].some(v => v !== undefined)));
}

// 只有鼓、低音或主唱不能算和声已经接上。允许 A 的吉他交给 B 的钢琴或合成器。
// 缺 RMS 的旧预览只使用活动度，同一次比较不混用两把标尺。
function levelsFor(plan: V3RecipePlan, stems: readonly Instrument[]): Levels | undefined {
  const tracks = stems.map(s => plan.stemActivity?.[s]).filter(t => t !== undefined);
  const n = tracks[0]?.a.length;
  if (!n || tracks.some(t => t.a.length !== n || t.b.length !== n)) return;
  const rms = tracks.every(t => t.rmsA?.length === n && t.rmsB?.length === n);
  const a = new Array<number>(n).fill(0), b = new Array<number>(n).fill(0);
  for (const t of tracks) {
    const left = rms ? t.rmsA! : t.a, right = rms ? t.rmsB! : t.b;
    for (let i = 0; i < n; i++) {
      a[i] += left[i] ** 2;
      b[i] += right[i] ** 2;
    }
  }
  return { a, b };
}

// 每帧标记哪一边独占可听内容。约 8 dB 以内留给手法决定，孤立的鼓击、
// 分离串音和短休止不触发换手。整段只选一次，避免逐帧追电平造成抽吸。
function coverage(levels: Levels, duration: number, beat: number) {
  const { a, b } = levels;
  const step = duration / a.length;
  const floor = Math.max(1e-7, Math.max(...a, ...b) * 0.0025);
  const votes = a.map((v, i) => v > Math.max(floor, b[i] * 6) ? 1 : b[i] > Math.max(floor, v * 6) ? -1 : 0);
  const radius = Math.min(4, Math.round(beat * 0.24 / step));
  const demand = votes.map((_, i) => {
    let sum = 0;
    const lo = Math.max(0, i - radius), hi = Math.min(votes.length, i + radius + 1);
    for (let j = lo; j < hi; j++) sum += votes[j];
    return Math.abs(sum) > (hi - lo) / 2 ? Math.sign(sum) : 0;
  });
  return (target: number, width: number): Window => {
    // 在每个候选切点算会丢掉多少 A 的后段和 B 的前段。滑动累加，O(n)。
    let loss = 0, best = Infinity, cut = 0;
    for (let i = 0; i <= demand.length; i++) {
      const score = loss + 0.18 * Math.abs(i - target / step);
      if (score < best) { cut = i; best = score; }
      loss -= demand[i] ?? 0;
    }
    let left = cut, right = cut;
    while (left > 0 && demand[left - 1] !== 1) left--;
    while (right < demand.length && demand[right] !== -1) right++;
    const lo = left * step, hi = right * step;
    // 尽量把整个淡变放进两边都能托住的区域。单侧一直独奏时只用最后/最初一拍收口。
    const edge = Math.min(width, beat, duration * 0.22);
    const span = Math.min(width, Math.max(hi - lo, left === demand.length || right === 0 ? edge : Math.min(0.14, edge)));
    const from = clamp(target - span / 2, lo, Math.max(lo, hi - span));
    const start = clamp(hi - lo < span ? (lo + hi - span) / 2 : from, 0, duration - span);
    return { from: start, to: start + span };
  };
}

function beatTarget(mix: NonNullable<V3RecipePlan['exchange']>, target: number, width: number, duration: number, preferBar: boolean) {
  if (!mix.bBeatSec || mix.bBeatSec <= 0) return target;
  const bar = mix.bBeatSec * 4;
  const downbeat = preferBar && mix.bDownbeatSec !== undefined && duration >= bar * 2;
  const anchor = downbeat ? mix.bDownbeatSec : mix.bOriginSec;
  if (anchor === undefined) return target;
  const grid = downbeat ? bar : mix.bBeatSec;
  // 让 B 的起音完整落在拍上，尤其避免两套底鼓同拍叠加。
  const origin = anchor - width / 2;
  const snapped = origin + Math.round((target - origin) / grid) * grid;
  return snapped >= width / 2 && snapped <= duration - width / 2 ? snapped : target;
}

function point(t: number, v: number): CompiledPoint {
  return { t: Math.round(t * 1e4) / 1e4, v: Math.round(v * 1e4) / 1e4, curve: 'linear' };
}

function gains(window: Window, lead: number, preview: number, bass: boolean): [CompiledPoint[], CompiledPoint[]] {
  const { from, to } = window;
  const left: CompiledPoint[] = [], right: CompiledPoint[] = [];
  const add = (t: number, phase: number) => {
    // 低频短换，交点只让约 0.2 dB，避免稀疏的底鼓或贝斯进一步变薄。
    const trim = bass ? 1 - 0.022 * Math.sin(Math.PI * phase) : 1;
    left.push(point(t, Math.cos(phase * Math.PI / 2) * trim));
    right.push(point(t, Math.sin(phase * Math.PI / 2) * trim));
  };
  if (preview > 0 && lead > 0.05) {
    add(from - lead, 0);
    add(from - lead * 0.5, preview * 0.45);
  } else preview = 0;
  for (let i = 0; i <= 20; i++) {
    const u = i / 20;
    const eased = u * u * (3 - 2 * u);
    add(from + (to - from) * u, preview + (1 - preview) * eased);
  }
  return [left, right];
}

function sustained(motion: { duty: number; continuitySec: number; longestGapSec: number; confidence: number } | undefined): boolean {
  return Boolean(motion && motion.confidence >= 0.2 && motion.duty >= 0.48
    && motion.continuitySec >= 0.24 && motion.longestGapSec <= 0.82);
}

/** 把低频归属落在 B 的实际拍点或小节头；找不到合法锚点时保留窗口比例位置。 */
function bassSwapMoment(
  mix: NonNullable<V3RecipePlan['exchange']>, window: Window, ratio: number, duration: number, preferBar: boolean,
  bLevels?: readonly number[],
): number {
  const desired = window.from + (window.to - window.from) * ratio;
  if (!mix.bBeatSec || mix.bBeatSec <= 0) return desired;
  const bar = mix.bBeatSec * 4;
  const frameOn = (t: number): number => {
    if (!bLevels?.length || !(duration > 0)) return 0;
    const center = Math.round(t / duration * bLevels.length);
    let peak = 0;
    for (let i = Math.max(0, center - 1); i <= Math.min(bLevels.length - 1, center + 1); i += 1) {
      peak = Math.max(peak, Number(bLevels[i]) || 0);
    }
    return peak;
  };
  const bMax = bLevels?.length ? Math.max(...bLevels) : 0;
  const audible = Math.max(1e-5, bMax * 0.08);
  const choose = (anchor: number | undefined, grid: number): number | undefined => {
    if (anchor === undefined || !Number.isFinite(anchor) || !(grid > 0)) return undefined;
    let best: number | undefined;
    let bestCost = Infinity;
    for (let k = -8; k <= 8; k += 1) {
      const t = anchor + (Math.round((desired - anchor) / grid) + k) * grid;
      if (t < window.from + 0.02 || t > window.to - 0.035) continue;
      // B 在这一拍附近确实要有低频内容，否则换过去只剩滤波器和空拍。
      if (bLevels?.length && frameOn(t) < audible) continue;
      const cost = Math.abs(t - desired);
      if (cost < bestCost) { bestCost = cost; best = t; }
    }
    return best;
  };
  if (preferBar && mix.bDownbeatSec !== undefined && duration >= bar * 2) {
    const onBar = choose(mix.bDownbeatSec, bar);
    if (onBar !== undefined) return onBar;
  }
  return choose(mix.bOriginSec, mix.bBeatSec) ?? desired;
}

/** 稀疏贝斯可能只有一两拍有声；旧窗口若落在它已经结束之后，移到最近的真实低音片段。 */
function alignBassWindow(
  window: Window, width: number, target: number, duration: number, bLevels?: readonly number[],
): Window {
  if (!bLevels?.length || !(duration > 0) || !(width > 0)) return window;
  const max = Math.max(...bLevels);
  if (!(max > 1e-5)) return window;
  const floor = Math.max(1e-5, max * 0.08);
  const lo = Math.max(0, Math.floor(window.from / duration * bLevels.length));
  const hi = Math.min(bLevels.length - 1, Math.ceil(window.to / duration * bLevels.length));
  for (let i = lo; i <= hi; i += 1) if ((bLevels[i] ?? 0) >= floor) return window;
  const clusters: Array<{ first: number; last: number }> = [];
  for (let i = 0; i < bLevels.length; i += 1) {
    if ((bLevels[i] ?? 0) < floor) continue;
    const last = clusters[clusters.length - 1];
    if (last && i - last.last <= 2) last.last = i;
    else clusters.push({ first: i, last: i });
  }
  if (!clusters.length) return window;
  let best = clusters[0]!;
  let bestDistance = Infinity;
  for (const cluster of clusters) {
    const center = ((cluster.first + cluster.last + 1) / 2) * duration / bLevels.length;
    const distance = Math.abs(center - clamp(target, 0, duration));
    if (distance < bestDistance) { best = cluster; bestDistance = distance; }
  }
  const center = ((best.first + best.last + 1) / 2) * duration / bLevels.length;
  const span = Math.min(width, duration);
  const from = clamp(center - span * 0.58, 0, Math.max(0, duration - span));
  return { from, to: from + span };
}

export function applyDailyExchange(plan: V3RecipePlan, lanes: CompiledAutomation[]): void {
  const mix = plan.exchange!, move = MOVES[plan.id];
  const d = plan.durationSec, beat = clamp(mix.beatSec, 0.25, 1.5);
  const harmony = levelsFor(plan, HARMONY);
  const guard = harmony && coverage(harmony, d, beat);
  const features = V3_POLICY_CONFIG.layerBalance ? plan.mixFeatures : undefined;
  const trace: NonNullable<V3RecipePlan['layerTrace']> = [];
  plan.layerTrace = trace;
  const write = (deck: V3DeckId, stem: SixStem, param: V3Param, points: CompiledPoint[]) => {
    const key = `${deck}:${stem}:${param}` as const;
    const existing = lanes.find(l => l.key === key);
    if (existing) existing.points = points;
    else lanes.push({ key, deck, stem, param, points });
  };
  // 清除整台的通配效果，避免后排入的自动化覆盖逐轨处理。
  for (let i = lanes.length - 1; i >= 0; i--) {
    const lane = lanes[i];
    if (lane.stem === '*' && (lane.param === 'lp' || lane.param === 'reverb')) lanes.splice(i, 1);
  }
  if (features) {
    // 新路径由分层调度独占器乐滤波，清掉基础配方的残留 lane，避免两个所有者叠加。
    for (let i = lanes.length - 1; i >= 0; i -= 1) {
      const lane = lanes[i];
      if ((lane.param === 'hp' || lane.param === 'lp')
        && ['drums', 'bass', 'other', 'guitar', 'piano'].includes(lane.stem)) lanes.splice(i, 1);
    }
  }
  const bridge = plan.id === 'blend-reverb-bridge', tail = plan.id === 'blend-reverb-tail';
  const sweep = plan.id === 'blend-gentle-lowpass';
  const changeTempo = mix.looseBeat && mix.bBeatSec && shouldFallbackWideBpm(60 / beat, 60 / mix.bBeatSec);
  for (const stem of ['drums', 'bass', ...HARMONY] as const) {
    const drums = stem === 'drums', bass = stem === 'bass', tonal = !drums && !bass;
    const compact = bass || (drums ? mix.looseBeat : mix.clash);
    const fit = plan.stemFit?.[stem] ?? 0.7;
    const bias = plan.adaptive?.stemBias?.[stem];
    const transferRole: TransferRole = drums ? 'pulse' : bass ? 'low' : 'harmony';
    const motionA = features?.a[stem], motionB = features?.b[stem];
    const coherence = features?.coherence[stem];
    const decision: TransferDecision | undefined = features ? chooseTransferMode({
      role: transferRole, stem, fit, aligned: !mix.looseBeat, clash: mix.clash,
      hasFeatures: true,
      sustainedA: bass ? Boolean(features.bassA.valid && features.bassA.sustained) : sustained(motionA),
      sustainedB: bass ? Boolean(features.bassB.valid && features.bassB.sustained) : sustained(motionB),
      presentA: bass ? features.bassA.valid : undefined,
      presentB: bass ? features.bassB.valid : undefined,
      pulseA: motionA?.pulseStrength ?? 0, pulseB: motionB?.pulseStrength ?? 0,
      coherent: coherence?.confidence ? coherence.value : 0,
      coherenceConfidence: coherence?.confidence ?? 0,
    }) : undefined;
    // 相近的贝斯先带进泛音，最后在强拍交底频。错拍、异调和不同质感的贝斯不拖长。
    const blendBass = decision ? bass && decision.mode === 'gradual' : bass && !mix.looseBeat && !mix.clash && fit >= 0.9;
    let width: number;
    if (bass) width = blendBass ? beat * 3 : clamp(beat * (fit < 0.7 || mix.looseBeat ? 0.35 : 0.72), 0.12, 0.48);
    else if (drums) width = compact ? clamp(beat * 0.35, 0.1, 0.23) : beat * Math.min(4, move.beats / 2);
    else width = compact ? clamp(beat * 1.1, 0.35, 0.8) : beat * move.beats * (0.8 + 0.3 * fit);
    if (decision) {
      if (bass && decision.mode === 'gradual') width = Math.max(width, Math.min(beat * 3.5, 1.65));
      else if (bass) width = clamp(beat * (decision.mode === 'owner-swap' ? 0.32 : 0.52), 0.1, 0.34);
      else if (decision.role === 'harmony' && decision.mode === 'gradual') width *= 1.18;
      else if (decision.role === 'harmony' && decision.mode === 'handoff' && compact) width = Math.min(width, clamp(beat * 1.1, 0.28, 0.62));
    }
    width = Math.min(d * 0.72, width);
    const role = drums ? move.drums : bass ? move.bass : move.harmony;
    let target = d * (role + clamp(bias?.exit ?? 0, -0.04, 0.04));
    if (blendBass) target -= Math.min(beat, d * 0.12);
    const levels = levelsFor(plan, [stem]);
    const protect = tonal ? guard : levels && coverage(levels, d, beat);
    const paired = levels && harmony && Math.max(...levels.a) > Math.max(...harmony.a) * 0.02
      && Math.max(...levels.b) > Math.max(...harmony.b) * 0.02;
    if (tonal) {
      // 两曲的配器不同时共享一个交接窗；两边都有同一声部才拆开错峰。
      if (!levels || paired) {
        const offset = stem === 'other' ? -1 : stem === 'piano' ? 1 : 0;
        target += offset * Math.min(d * 0.15, beat * (compact ? 0.2 : move.spread));
      } else {
        target = d * move.harmony;
        width = Math.min(d * 0.72, compact ? clamp(beat * 1.1, 0.35, 0.8) : beat * move.beats);
      }
    } else {
      // 大速度差时让鼓和贝斯作为一套节奏一起换到 B 的小节头，和声仍独立衔接。
      if (changeTempo) target = d * (move.drums + move.bass) / 2;
      target = beatTarget(mix, target, width, d, Boolean(changeTempo) || (bass && !mix.looseBeat));
    }
    const from = clamp(target - width / 2, 0, d - width);
    let window = protect ? protect(target, width) : { from, to: from + width };
    // 特征保护可能缩短窗口；低频仍要留出最小可执行的换手边缘。
    if (bass && decision && window.to - window.from < 0.08) {
      const center = (window.from + window.to) / 2;
      const short = Math.min(0.1, d * 0.5);
      window = { from: clamp(center - short / 2, 0, d - short), to: clamp(center + short / 2, short, d) };
    }
    if (bass && decision && decision.mode !== 'hold') {
      window = alignBassWindow(window, width, target, d, plan.stemActivity?.bass?.rmsB);
    }
    if (tonal && paired && levels) {
      // 同名乐器的首尾仍要保住，例如和弦已经铺好而下一首钢琴要晚两拍才进。
      const incoming = Math.max(...levels.b) * 0.02;
      const first = levels.b.findIndex(v => v > incoming);
      let last = levels.a.length;
      const threshold = Math.max(...levels.a) * 0.02;
      while (last > 0 && levels.a[last - 1] <= threshold) last--;
      const lo = first * d / levels.b.length, hi = last * d / levels.a.length;
      if (hi - lo >= 0.1 && hi > window.from && lo < window.to) {
        const span = Math.min(window.to - window.from, hi - lo);
        const start = clamp(window.from, lo, hi - span);
        window = { from: start, to: start + span };
      }
    }
    const lead = Math.min(window.from, beat * (drums ? 2 : 4), d * 0.25);
    let preview = compact ? 0 : drums ? 0.13 : sweep || bridge ? 0.15 : 0.075;
    if (decision && decision.mode !== 'legacy') preview = decision.preview;
    let a: CompiledPoint[];
    let b: CompiledPoint[];
    const swapAt = bass && decision && decision.mode !== 'legacy' && decision.mode !== 'hold'
      ? bassSwapMoment(mix, window, decision.mode === 'gradual' ? 0.68 : 0.72, d,
        decision.mode === 'gradual' || Boolean(changeTempo), plan.stemActivity?.bass?.rmsB)
      : undefined;
    if (decision && decision.mode !== 'legacy') {
      const curve = {
        window, duration: d, lead, preview, mode: decision.mode as TransferMode,
        exponent: decision.exponent, coherence: coherence?.value, swapAt,
      };
      if (bass) [a, b] = bassTransferGains(curve);
      else [a, b] = transferGains(curve);
    } else {
      [a, b] = gains(window, lead, preview, bass);
    }
    write('a', stem, 'gain', a);
    write('b', stem, 'gain', b);
    const mid = (window.from + window.to) / 2;
    if (decision?.mode === 'hold') {
      write('a', stem, 'hp', [point(0, 20), point(d, 20)]);
      write('b', stem, 'hp', [point(0, 20), point(d, 20)]);
      trace.push({ stem, mode: decision.mode, reason: decision.reason, from: 0, to: Math.round(d * 1000) / 1000 });
    } else if (decision && decision.mode !== 'legacy') {
      const filters = transferFilters(transferRole, decision.mode, {
        window, duration: d, lead, recipeSweep: sweep && tonal && plan.lab?.highLiftStartPct === undefined, swapAt,
      });
      write('a', stem, 'hp', filters.aHp);
      write('b', stem, 'hp', filters.bHp);
      if (filters.aLp) write('a', stem, 'lp', filters.aLp);
      if (filters.bLp) write('b', stem, 'lp', filters.bLp);
      trace.push({ stem, mode: decision.mode, reason: decision.reason, from: Math.round(window.from * 1000) / 1000, to: Math.round(window.to * 1000) / 1000 });
    } else if (blendBass) {
      write('b', stem, 'hp', [point(window.from, 125), point(mid, 48), point(window.to, 20)]);
      write('a', stem, 'hp', [point(mid, 20), point(window.to, 115)]);
    }
    if (!bass && !(decision && decision.mode !== 'legacy')) {
      // 先让 B 的纹理进来，交接时打开主体；A 只在自己退出时让低频。
      write('b', stem, 'hp', [...(lead > 0.001 ? [point(window.from - lead, drums ? 160 : 230)] : []), point(window.from, 115), point(mid, 20)]);
      write('a', stem, 'hp', [point(mid, 20), point(window.to, drums ? 120 : 180)]);
      if (sweep && tonal && plan.lab?.highLiftStartPct === undefined) {
        write('b', stem, 'lp', [...(lead > 0.001 ? [point(window.from - lead, 2400)] : []), point(window.from, 4800),
          point(mid, 12500), point(window.to, 20000)]);
      }
    }
    if (tonal) {
      const wet = (plan.adaptive?.wetAdd ?? 0) * 0.18 + (1 - fit) * 0.06;
      const start = Math.max(0, window.from - lead);
      write('a', stem, 'reverb', [point(start, 0), point(mid, (tail ? 0.42 : bridge ? 0.16 : 0.06) + wet), point(window.to, 0)]);
      write('b', stem, 'reverb', [point(start, 0), point(mid, (bridge ? 0.32 : tail ? 0.01 : 0.04) + wet),
        point(Math.min(d, window.to + beat), 0)]);
    }
  }
}
