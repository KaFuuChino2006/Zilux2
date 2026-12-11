/**
 * V3 计划构造器：把「手法」写成可读的自动化/事件序列，而不是散落的 AudioParam 调用。
 *
 * 规则：
 * - 同一个 (deck, stem, param) 的多次写入会按时间合并；同一时刻后写覆盖先写。
 * - 所有时间都是相对过渡起点；构造器不读时钟。
 * - 每个手法至少给 3 条 signature，选型与验收都靠它区分。
 */

import {
  clamp,
  normalizePlan,
  SIX_STEMS,
  type SixStem,
  type V3Automation,
  type V3BuildContext,
  type V3DeckId,
  type V3Event,
  type V3Family,
  type V3Param,
  type V3Point,
  type V3RecipePlan,
  type V3Slice,
  type V3Synth,
  type V3SynthVoice,
} from '../types';

export const ALL_STEMS: readonly SixStem[] = SIX_STEMS;

/** 常规声部顺序：先鼓、后贝斯、再和声、最后人声。 */
export const RHYTHM_FIRST: readonly SixStem[] = ['drums', 'bass', 'other', 'guitar', 'piano', 'vocals'];
export const VOCAL_LAST: readonly SixStem[] = ['drums', 'bass', 'other', 'guitar', 'piano', 'vocals'];
export const VOCAL_FIRST: readonly SixStem[] = ['vocals', 'piano', 'guitar', 'other', 'bass', 'drums'];

const PARAM_DEFAULT: Record<V3Param, number> = {
  gain: 1,
  hp: 20,
  lp: 20_000,
  pan: 0,
  echo: 0,
  reverb: 0,
  width: 1,
  air: 0,
  rate: 1,
};

const PARAM_RANGE: Record<V3Param, [number, number]> = {
  gain: [0, 1],
  hp: [20, 20_000],
  lp: [20, 20_000],
  pan: [-1, 1],
  echo: [0, 1],
  reverb: [0, 1],
  width: [0, 1],
  air: [0, 12],
  rate: [0.05, 2],
};

export function defaultFor(param: V3Param): number {
  return PARAM_DEFAULT[param];
}

function clampParam(param: V3Param, value: number): number {
  const [lo, hi] = PARAM_RANGE[param];
  return clamp(Number.isFinite(value) ? value : PARAM_DEFAULT[param], lo, hi);
}

interface Bucket {
  auto: V3Automation;
  points: Map<number, V3Point>;
}

export class PlanBuilder {
  private readonly buckets = new Map<string, Bucket>();
  private readonly events: V3Event[] = [];

  constructor(
    readonly ctx: V3BuildContext,
    readonly id: string,
    readonly family: V3Family,
    readonly bars: number,
  ) {}

  /** 直接写一组点；同 t 覆盖。 */
  points(deck: V3DeckId, stem: SixStem | '*', param: V3Param, points: readonly V3Point[]): this {
    const key = `${deck}:${stem}:${param}`;
    let bucket = this.buckets.get(key);
    if (!bucket) {
      bucket = { auto: { deck, stem, param, points: [] }, points: new Map() };
      this.buckets.set(key, bucket);
    }
    for (const raw of points) {
      const t = Math.round(clamp(raw.t, 0, this.ctx.durationSec) * 1e4) / 1e4;
      const v = clampParam(param, raw.v);
      bucket.points.set(t, { t, v, curve: raw.curve });
    }
    return this;
  }

  /** 单点。 */
  set(deck: V3DeckId, stem: SixStem | '*', param: V3Param, t: number, v: number, curve?: V3Point['curve']): this {
    return this.points(deck, stem, param, [{ t, v, curve }]);
  }

  /** t0 → t1 的渐变；from 缺省用参数默认值。 */
  ramp(
    deck: V3DeckId,
    stem: SixStem | '*',
    param: V3Param,
    t0: number,
    t1: number,
    from: number,
    to: number,
    curve: V3Point['curve'] = 'linear',
  ): this {
    const a = Math.min(t0, t1);
    const b = Math.max(t0, t1);
    return this.points(deck, stem, param, [
      { t: a, v: from, curve },
      { t: b, v: to },
    ]);
  }

  /** 从默认值渐变到目标。 */
  to(deck: V3DeckId, stem: SixStem | '*', param: V3Param, t0: number, t1: number, value: number): this {
    return this.ramp(deck, stem, param, t0, t1, PARAM_DEFAULT[param], value);
  }

  /** 保持一个值到 tEnd；tStart 之前也按该值（执行器用首点作为初值）。 */
  hold(deck: V3DeckId, stem: SixStem | '*', param: V3Param, value: number, tStart: number, tEnd: number): this {
    return this.points(deck, stem, param, [
      { t: tStart, v: value, curve: 'hold' },
      { t: tEnd, v: value },
    ]);
  }

  /**
   * 5 ms 去咔哒硬切：at 前保持 1，at 落到 0。
   * 用于结构型手法；真正的瞬断仍靠 5 ms 斜坡防爆音。
   */
  cut(deck: V3DeckId, stem: SixStem | '*', at: number, declick = 0.005): this {
    const t = clamp(at, 0, this.ctx.durationSec);
    return this.points(deck, stem, 'gain', [
      { t: Math.max(0, t - declick), v: 1 },
      { t, v: 0 },
    ]);
  }

  /** 从 at 开始淡出（默认 1 小节）。 */
  fadeOut(deck: V3DeckId, at: number, dur = this.ctx.barSec, stems: readonly SixStem[] = ALL_STEMS): this {
    for (const stem of stems) this.ramp(deck, stem, 'gain', at, at + dur, 1, 0);
    return this;
  }

  /** 从 at 开始淡入（默认 1 小节）。 */
  fadeIn(deck: V3DeckId, at: number, dur = this.ctx.barSec, stems: readonly SixStem[] = ALL_STEMS): this {
    for (const stem of stems) this.ramp(deck, stem, 'gain', at, at + dur, 0, 1);
    return this;
  }

  /** 静音一段。 */
  mute(deck: V3DeckId, at: number, dur: number, stems: readonly SixStem[] = ALL_STEMS, declick = 0.004): this {
    for (const stem of stems) {
      this.points(deck, stem, 'gain', [
        { t: at, v: 1 },
        { t: at + declick, v: 0, curve: 'hold' },
        { t: at + dur - declick, v: 0 },
        { t: at + dur, v: 1 },
      ]);
    }
    return this;
  }

  /**
   * 断奏门：period 秒一个周期，占空比 duty。
   * 边沿给 3 ms 斜坡，避免方波边沿产生 click。
   */
  gate(
    deck: V3DeckId,
    at: number,
    dur: number,
    period: number,
    duty: number,
    stems: readonly SixStem[] = ALL_STEMS,
    opts: { depth?: number; rise?: number } = {},
  ): this {
    const depth = opts.depth ?? 0;
    const rise = Math.max(0.0015, opts.rise ?? 0.003);
    const p = Math.max(0.02, period);
    const on = Math.max(rise, p * clamp(duty, 0, 1));
    for (const stem of stems) {
      const pts: V3Point[] = [];
      for (let t = at; t < at + dur - 0.001; t += p) {
        pts.push({ t, v: 1 });
        pts.push({ t: t + Math.max(0.001, on - rise), v: 1 });
        pts.push({ t: t + on, v: depth });
        pts.push({ t: Math.min(at + dur, t + p - rise), v: depth });
        pts.push({ t: Math.min(at + dur, t + p), v: 1 });
      }
      if (pts.length > 0) this.points(deck, stem, 'gain', pts);
    }
    return this;
  }

  /** 逐轨错峰淡出/淡入。dir=1 淡出，dir=-1 淡入。 */
  stagger(
    deck: V3DeckId,
    order: readonly SixStem[],
    at: number,
    step: number,
    dur: number,
    dir: 1 | -1 = 1,
  ): this {
    order.forEach((stem, i) => {
      const t = at + i * step;
      if (dir === 1) this.ramp(deck, stem, 'gain', t, t + dur, 1, 0);
      else this.ramp(deck, stem, 'gain', t, t + dur, 0, 1);
    });
    return this;
  }

  /** 六轨一起做同一个参数。 */
  all(deck: V3DeckId, param: V3Param, points: readonly V3Point[]): this {
    return this.points(deck, '*', param, points);
  }

  slice(
    deck: V3DeckId,
    stem: SixStem,
    at: number,
    offset: number,
    duration: number,
    opts: Omit<V3Slice, 'kind' | 'deck' | 'stem' | 'at' | 'offset' | 'duration'> = {},
  ): this {
    const event: V3Slice = {
      kind: 'slice',
      deck,
      stem,
      at: Math.max(0, at),
      offset: Math.max(0, offset),
      duration: Math.max(0.01, duration),
      ...opts,
    };
    this.events.push(event);
    return this;
  }

  /** 以 period 为间隔重复切片，count 次；gain 可按指数衰减。 */
  repeats(
    deck: V3DeckId,
    stem: SixStem,
    at: number,
    offset: number,
    sliceDur: number,
    period: number,
    count: number,
    opts: { gain?: number; decay?: number; rate?: number; reverse?: boolean; pan?: number } = {},
  ): this {
    let gain = opts.gain ?? 1;
    for (let i = 0; i < count; i += 1) {
      this.slice(deck, stem, at + i * period, offset, sliceDur, {
        gain,
        rate: opts.rate,
        reverse: opts.reverse,
        pan: opts.pan,
      });
      gain *= opts.decay ?? 1;
    }
    return this;
  }

  synth(at: number, duration: number, voice: V3SynthVoice, opts: Omit<V3Synth, 'kind' | 'at' | 'duration' | 'voice'> = {}): this {
    this.events.push({ kind: 'synth', at: Math.max(0, at), duration: Math.max(0.01, duration), voice, ...opts });
    return this;
  }

  stop(deck: V3DeckId, at: number, stem?: SixStem): this {
    this.events.push({ kind: 'stop', deck, at: Math.max(0, at), stem });
    return this;
  }

  /** 收尾：到 durationSec 时把 A 停掉、B 保持 1；所有自动化自然结束。 */
  finish(intent: string, signature: readonly string[]): V3RecipePlan {
    return normalizePlan({
      id: this.id,
      family: this.family,
      bars: this.bars,
      durationSec: this.ctx.durationSec,
      automations: [...this.buckets.values()].map((b) => ({
        ...b.auto,
        points: [...b.points.values()].sort((x, y) => x.t - y.t),
      })),
      events: [...this.events].sort((x, y) => x.at - y.at),
      intent,
      signature: [...new Set(signature)].slice(0, 8),
    });
  }
}

/** 便捷入口：recipe.build 里一行创建。 */
export function builder(ctx: V3BuildContext, id: string, family: V3Family, bars: number): PlanBuilder {
  return new PlanBuilder(ctx, id, family, bars);
}

/** 半音差折算到 -6..+5，未知返回 0。 */
export function keyShiftOf(aKey: number, bKey: number): number {
  if (aKey < 0 || bKey < 0) return 0;
  let diff = (bKey - aKey + 12) % 12;
  if (diff > 6) diff -= 12;
  return diff;
}

/** 小节内拍位置（0..beatsPerBar-1）→ 秒。 */
export function beatAt(ctx: V3BuildContext, bar: number, beat = 0): number {
  return bar * ctx.barSec + beat * ctx.beatSec;
}

/** 十六分音符长度。 */
export function sixteenth(ctx: V3BuildContext): number {
  return ctx.beatSec / 4;
}

export function eighth(ctx: V3BuildContext): number {
  return ctx.beatSec / 2;
}
