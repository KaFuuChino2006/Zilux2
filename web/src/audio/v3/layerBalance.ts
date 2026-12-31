/** 分层换手的纯决策与曲线生成。播放器仍只执行已有 gain / hp / lp，便于离线与实时共用。 */

import type { SixStem } from './types';
import type { CompiledPoint } from './plan';

export type TransferRole = 'pulse' | 'low' | 'harmony';
export type TransferMode = 'legacy' | 'gradual' | 'handoff' | 'owner-swap' | 'coherent' | 'hold';

export interface TransferWindow {
  from: number;
  to: number;
}

export interface TransferDecision {
  role: TransferRole;
  mode: TransferMode;
  /** 渐入前 B 的最高预热比例。低频的预热仍先经过高通。 */
  preview: number;
  /** 主交接形状，0.5 为对称。越大表示越晚让 A 离开。 */
  exponent: number;
  reason: string;
}

export interface TransferPolicyInput {
  role: TransferRole;
  stem: SixStem;
  fit: number;
  aligned: boolean;
  clash: boolean;
  /** A/B 是否都具备可比较的真实运动特征。无特征时走兼容旧曲线。 */
  hasFeatures: boolean;
  sustainedA: boolean;
  sustainedB: boolean;
  /** 该功能层在整个过渡窗口里是否有真实内容。缺省视为存在。 */
  presentA?: boolean;
  presentB?: boolean;
  pulseA: number;
  pulseB: number;
  coherent: number;
  coherenceConfidence: number;
  mode?: TransferMode;
}

export interface FilterCurves {
  aHp: CompiledPoint[];
  bHp: CompiledPoint[];
  aLp?: CompiledPoint[];
  bLp?: CompiledPoint[];
}

function clamp(value: number, lo: number, hi: number): number {
  return Number.isFinite(value) ? Math.max(lo, Math.min(hi, value)) : lo;
}

function point(t: number, v: number, curve: 'linear' | 'exp' | 'hold' = 'linear'): CompiledPoint {
  return { t: Math.round(clamp(t, 0, 1e6) * 1e4) / 1e4, v: Math.round(v * 1e4) / 1e4, curve };
}

function cleanPoints(points: CompiledPoint[]): CompiledPoint[] {
  const byTime = new Map<number, CompiledPoint>();
  for (const p of points) {
    if (Number.isFinite(p.t) && Number.isFinite(p.v)) byTime.set(p.t, p);
  }
  return [...byTime.values()].sort((a, b) => a.t - b.t);
}

function eased(t: number): number {
  const u = clamp(t, 0, 1);
  return u * u * (3 - 2 * u);
}

/**
 * 选一种动作。相似、持续、对齐的内容允许更早的轻声进入。鼓点类坚持节拍锚点，
 * 不同步时短换。负相关不能用等功率掩盖；正相关在曲线生成时按相干功率回算。
 */
export function chooseTransferMode(input: TransferPolicyInput): TransferDecision {
  if (!input.hasFeatures) {
    return { role: input.role, mode: 'legacy', preview: 0, exponent: 1, reason: 'no-motion-features' };
  }
  if (input.mode && input.mode !== 'legacy') {
    const preview = input.mode === 'gradual' ? 0.24 : input.mode === 'owner-swap' ? 0.06 : 0.09;
    return { role: input.role, mode: input.mode, preview, exponent: input.mode === 'owner-swap' ? 1.55 : input.mode === 'gradual' ? 0.78 : 1, reason: 'explicit-policy' };
  }
  const both = input.sustainedA && input.sustainedB;
  const coherentReady = input.coherenceConfidence >= 0.35;
  if (input.role === 'low') {
    if (input.presentB === false && input.presentA !== false) {
      return { role: input.role, mode: 'hold', preview: 0, exponent: 1, reason: 'bass-no-incoming-content-hold-a' };
    }
    if (coherentReady && input.coherent <= -0.28) {
      return { role: input.role, mode: 'owner-swap', preview: 0.04, exponent: 1.65, reason: 'low-counterphase-swap' };
    }
    if (coherentReady && input.coherent >= 0.55) {
      return { role: input.role, mode: 'owner-swap', preview: 0.035, exponent: 1.55, reason: 'low-same-signal-short-swap' };
    }
    if (both && input.aligned && !input.clash && input.fit >= 0.84) {
      return { role: input.role, mode: 'gradual', preview: 0.2, exponent: 0.76, reason: 'bass-similar-sustained-gradual' };
    }
    if (input.clash || input.fit < 0.58 || !input.aligned) {
      return { role: input.role, mode: 'owner-swap', preview: 0.04, exponent: 1.5, reason: input.clash ? 'bass-harmony-conflict-short-swap' : !input.aligned ? 'bass-off-grid-short-swap' : 'bass-timbre-different-short-swap' };
    }
    return { role: input.role, mode: 'handoff', preview: 0.06, exponent: 1.25, reason: 'bass-compatible-short-handoff' };
  }
  if (input.role === 'pulse') {
    const sparse = input.pulseA >= 0.55 || input.pulseB >= 0.55;
    if (!input.aligned || sparse) {
      if (coherentReady && input.coherent >= 0.52) return { role: input.role, mode: 'coherent', preview: 0, exponent: 1, reason: 'same-groove-coherent-handoff' };
      return { role: input.role, mode: 'handoff', preview: 0, exponent: 1.55, reason: !input.aligned ? 'pulse-off-grid-late-entry' : 'pulse-sparse-late-entry' };
    }
    if (coherentReady && input.coherent >= 0.52) return { role: input.role, mode: 'coherent', preview: 0, exponent: 1, reason: 'same-groove-coherent-handoff' };
    if (both && input.fit >= 0.86) return { role: input.role, mode: 'gradual', preview: 0.08, exponent: 0.84, reason: 'drum-texture-similar-gradual' };
    return { role: input.role, mode: 'handoff', preview: 0.02, exponent: 1.35, reason: 'pulse-aligned-handoff' };
  }
  // 和声组：声音接近且持续时，先让少量 B 进来，A 留在支撑位更久。
  if (coherentReady && input.coherent <= -0.28) {
    return { role: input.role, mode: 'handoff', preview: 0, exponent: 1.65, reason: 'harmony-counterphase-late-entry' };
  }
  if (coherentReady && input.coherent >= 0.55 && both) {
    return { role: input.role, mode: 'coherent', preview: 0.12, exponent: 0.9, reason: 'harmony-coherent-slow-replace' };
  }
  if (both && !input.clash && input.fit >= 0.8) {
    return { role: input.role, mode: 'gradual', preview: 0.22, exponent: 0.78, reason: 'harmony-similar-sustained-gradual' };
  }
  if (input.clash || input.fit < 0.56) {
    return { role: input.role, mode: 'handoff', preview: 0.035, exponent: 1.5, reason: input.clash ? 'harmony-clash-short-handoff' : 'harmony-timbre-different-short-handoff' };
  }
  return { role: input.role, mode: 'handoff', preview: 0.07, exponent: 1.15, reason: 'harmony-balanced-handoff' };
}

export interface TransferCurveInput {
  window: TransferWindow;
  duration: number;
  lead: number;
  preview: number;
  mode: TransferMode;
  exponent?: number;
  coherence?: number;
  /** 低频底频归属的实际切换时刻。缺省按窗口比例。 */
  swapAt?: number;
}

function equalPowerGains(input: TransferCurveInput): [CompiledPoint[], CompiledPoint[]] {
  const { window, duration, mode } = input;
  const from = clamp(window.from, 0, duration);
  const to = clamp(Math.max(window.to, from), 0, duration);
  const lead = clamp(input.lead, 0, from);
  const preview = clamp(input.preview, 0, 0.35);
  const left: CompiledPoint[] = [];
  const right: CompiledPoint[] = [];
  const power = input.exponent ?? (mode === 'legacy' ? 1 : mode === 'gradual' ? 0.8 : 1.25);
  if (preview > 0.0001 && lead > 0.03) {
    left.push(point(from, 1));
    right.push(point(Math.max(0, from - lead), 0));
    right.push(point(Math.max(0, from - lead * 0.5), preview * 0.4));
    right.push(point(from, preview));
  } else {
    left.push(point(from, 1));
    right.push(point(from, 0));
  }
  for (let i = 1; i <= 24; i += 1) {
    const u = i / 24;
    const warp = power === 1 ? eased(u) : eased(u) ** power;
    let a: number;
    let b: number;
    if (mode === 'legacy') {
      // 保留旧路径逐点公式，供无特征时的回退和改前改后对照。
      const phase = (preview + (1 - preview) * eased(u)) * Math.PI / 2;
      a = Math.cos(phase);
      b = Math.sin(phase);
    } else {
      const startPhase = Math.asin(preview);
      const phase = startPhase + (Math.PI / 2 - startPhase) * warp;
      a = Math.cos(phase);
      b = Math.sin(phase);
    }
    if (mode === 'coherent') {
      const rho = clamp(input.coherence ?? 0, -0.2, 0.98);
      const powerNow = Math.max(0.08, a * a + b * b + 2 * rho * a * b);
      const scale = clamp(1 / Math.sqrt(powerNow), 0.68, 1.08);
      a *= scale;
      b *= scale;
    }
    const t = from + (to - from) * u;
    left.push(point(t, a));
    right.push(point(t, b));
  }
  return [left, right];
}

/** 低频专用：B 先在较高频带叠加，A 保持低音直到交换点。 */
function bassGains(input: TransferCurveInput): [CompiledPoint[], CompiledPoint[]] {
  const duration = Math.max(0, input.duration);
  const from = clamp(input.window.from, 0, duration);
  const to = clamp(Math.max(input.window.to, from + 0.001), 0, duration);
  const width = Math.max(0.04, to - from);
  const gradual = input.mode === 'gradual';
  const lead = clamp(input.lead, 0, from);
  const preview = clamp(input.preview, 0, gradual ? 0.3 : 0.12);
  // 交接点留在窗口后段。前面的时间给旋律性泛音进入，低频仍在 A 手里。
  const swap = clamp(input.swapAt ?? (from + width * (gradual ? 0.68 : 0.72)), from + 0.02, to - 0.012);
  const cross = clamp(Math.min(0.085, width * 0.22, to - swap), 0.008, 0.085);
  const handoffLevel = gradual ? 0.66 : 0.54;
  const left: CompiledPoint[] = [point(from, 1), point(swap, 1)];
  const right: CompiledPoint[] = [];
  if (lead > 0.03 && preview > 0.001) {
    right.push(point(Math.max(0, from - lead), 0));
    right.push(point(Math.max(0, from - lead * 0.55), preview * 0.42));
    right.push(point(Math.max(0, from - lead * 0.2), preview * 0.88));
    right.push(point(from, preview));
  } else right.push(point(from, preview > 0 ? preview * 0.25 : 0));
  // B 在 A 仍托底时逐步增加泛音，不在 A 的低音被抽走时才开始出现。
  for (let index = 0; index < 4; index += 1) {
    const u = (index + 1) / 4;
    const t = from + (swap - from) * u;
    const level = preview + (handoffLevel - preview) * eased(u) ** (gradual ? 0.86 : 0.72);
    right.push(point(t, level));
  }
  // 很短的同一频段换手：B 升到接近满量，A 让出低音后只留高频尾迹。
  left.push(point(swap + cross, 0.32));
  left.push(point(to, 0));
  right.push(point(swap + cross, 1));
  if (to > swap + cross + 0.002) right.push(point(to, 1));
  return [left, right];
}

export function transferGains(input: TransferCurveInput): [CompiledPoint[], CompiledPoint[]] {
  const [a, b] = equalPowerGains(input);
  return [cleanPoints(a), cleanPoints(b)];
}

/** 低频交接使用，调用方只在真实特征可用时切换到它。 */
export function bassTransferGains(input: TransferCurveInput): [CompiledPoint[], CompiledPoint[]] {
  if (input.mode === 'hold') {
    return [[point(0, 1), point(input.duration, 1)], [point(0, 0), point(input.duration, 0)]];
  }
  const [a, b] = bassGains(input);
  return [cleanPoints(a), cleanPoints(b)];
}

export function transferFilters(role: TransferRole, mode: TransferMode, input: {
  window: TransferWindow; duration: number; lead: number; recipeSweep?: boolean; swapAt?: number;
}): FilterCurves {
  const d = Math.max(0, input.duration);
  const from = clamp(input.window.from, 0, d);
  const to = clamp(Math.max(input.window.to, from + 0.001), 0, d);
  const width = to - from;
  const lead = clamp(input.lead, 0, from);
  const start = Math.max(0, from - lead);
  if (role === 'low') {
    if (mode !== 'gradual' && mode !== 'owner-swap') {
      // 温和相容但不足以长融合的贝斯仍做独立短换，避免和声的等功率窗口直接代替低频换手。
      const swap = clamp(input.swapAt ?? from + width * 0.68, from + 0.01, to - 0.001);
      const cross = clamp(Math.min(0.08, width * 0.22, to - swap), 0.006, 0.08);
      return {
        aHp: [point(0, 20), point(swap, 20), point(swap + cross, 125), point(to, 155), point(d, 20)],
        bHp: [point(0, 165), point(swap, 165), point(swap + cross, 32), point(to, 20), point(d, 20)],
      };
    }
    const swap = clamp(input.swapAt ?? from + width * (mode === 'gradual' ? 0.68 : 0.72), from + 0.02, to - 0.012);
    const cross = clamp(Math.min(0.085, width * 0.22, to - swap), 0.008, 0.085);
    const previewHz = mode === 'gradual' ? 175 : 205;
    const bHp: CompiledPoint[] = [];
    if (start < from) {
      bHp.push(point(start, previewHz));
      bHp.push(point(from, previewHz));
    } else bHp.push(point(from, previewHz));
    bHp.push(point(swap, 135));
    // 跨过极短的交接边缘后立即全开，不让 B 的底频继续慢慢漏入。
    bHp.push(point(swap + cross, 20));
    bHp.push(point(d, 20));
    const aHp = [
      point(0, 20), point(swap, 20), point(swap + cross, mode === 'gradual' ? 115 : 145),
      point(to, mode === 'gradual' ? 155 : 170), point(d, 20),
    ];
    return { aHp: cleanPoints(aHp), bHp: cleanPoints(bHp) };
  }
  if (role === 'pulse') {
    const startHz = mode === 'gradual' ? 90 : 135;
    return {
      aHp: cleanPoints([point(0, 20), point(from + width * 0.55, 20), point(to, 105), point(d, 20)]),
      bHp: cleanPoints([point(start, startHz), point(from, startHz), point(from + width * 0.48, 24), point(to, 20), point(d, 20)]),
    };
  }
  // 和声：差别大时短而干净，相似持续时才开深一点的暖色入口。
  const previewHz = mode === 'gradual' ? 210 : mode === 'handoff' ? 155 : 120;
  const bHp = [point(start, previewHz), point(from, previewHz), point(from + width * (mode === 'gradual' ? 0.75 : 0.48), 22), point(to, 20), point(d, 20)];
  const aHp = [point(0, 20), point(from + width * 0.55, 20), point(to, mode === 'gradual' ? 145 : 175), point(d, 20)];
  const out: FilterCurves = { aHp, bHp };
  if (input.recipeSweep) {
    out.bLp = [
      point(start, 2400), point(from, 4800), point((from + to) / 2, 12500), point(to, 20000),
    ];
  } else if (mode === 'gradual') {
    // B 先带一点靠后的、较暖的频谱进入，随着接管打开空气感。A 在退出段才收高频。
    out.bLp = [point(start, 7200), point(from, 7200), point(from + width * 0.55, 16000), point(to, 20000), point(d, 20000)];
    out.aLp = [point(0, 20000), point(from + width * 0.58, 20000), point(to, 12500), point(d, 20000)];
  }
  out.aHp = cleanPoints(out.aHp);
  out.bHp = cleanPoints(out.bHp);
  if (out.aLp) out.aLp = cleanPoints(out.aLp);
  if (out.bLp) out.bLp = cleanPoints(out.bLp);
  return out;
}

/** 最终诊断：根据真实 gain 曲线估算两层是否在同一时刻都弱到听不见。 */
export function powerAt(points: readonly CompiledPoint[], t: number): number {
  if (!points.length) return 0;
  if (t <= points[0].t) return points[0].v;
  const last = points[points.length - 1];
  if (!last || t >= last.t) return last?.v ?? 0;
  for (let i = 1; i < points.length; i += 1) {
    const a = points[i - 1], b = points[i];
    if (!a || !b || t > b.t) continue;
    const u = (t - a.t) / Math.max(1e-9, b.t - a.t);
    if (a.curve === 'hold') return a.v;
    if (a.curve === 'exp' && a.v > 0 && b.v > 0) return a.v * (b.v / a.v) ** u;
    return a.v + (b.v - a.v) * u;
  }
  return last?.v ?? 0;
}

