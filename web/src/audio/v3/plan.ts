/**
 * V3 计划编译器：把 recipe 产出的纯数据计划整理成运行时可以直接排程的形状。
 *
 * 这一层刻意不碰 AudioNode：
 * - 同一 `(deck, stem, param)` 合并成一条自动化，同 t 后写覆盖先写；
 * - 值按冻结契约夹到合法区间；
 * - 事件按 at 排序（同一时刻 stop → slice → synth），便于执行器逐条排；
 * - 时间统一提供 `timeToCtx`，执行器只做「计划秒 → AudioContext 秒」。
 *
 * 所有函数都是纯函数/只读输入，`web/tests/v3Core.test.cjs` 直接测这里。
 */

import {
  automationKey,
  clamp,
  normalizePlan,
  SIX_STEMS,
  type AutomationKey,
  type SixStem,
  type V3Automation,
  type V3DeckId,
  type V3Family,
  type V3LabOverrides,
  type V3Param,
  type V3Point,
  type V3RecipePlan,
  type V3Slice,
  type V3StemTiming,
  type V3Stop,
  type V3Synth,
} from './types';
import type { AdaptiveParams } from './adaptive';

export type V3Curve = 'linear' | 'exp' | 'hold';

/** 参数合法区间（与 docs/zilux2-v3-six-track.md §5.1 一致）。 */
export const V3_PARAM_RANGE: Record<V3Param, readonly [number, number]> = {
  // 开发者台要求“不要限制”：主增益允许到 4（+12dB），送出允许到 4 倍；
  // recipe 自身仍然只会写 0..1，扩大上限只影响手动覆盖。
  gain: [0, 8],
  hp: [20, 20_000],
  lp: [20, 20_000],
  pan: [-1, 1],
  echo: [0, 4],
  reverb: [0, 4],
  width: [0, 1],
  air: [0, 12],
  rate: [0.05, 2],
};

/** 参数缺省值：自动化没写首点时的基线。 */
export const V3_PARAM_DEFAULT: Record<V3Param, number> = {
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

export interface CompiledPoint {
  t: number;
  v: number;
  curve: V3Curve;
}

export interface CompiledAutomation {
  key: AutomationKey;
  deck: V3DeckId;
  stem: SixStem | '*';
  param: V3Param;
  points: CompiledPoint[];
}

export interface CompiledSlice extends Omit<V3Slice, 'at'> {
  at: number;
  /** 编译前在同 at 事件里的原始序号，仅用于稳定排序。 */
  order: number;
}

export interface CompiledSynth extends Omit<V3Synth, 'at'> {
  at: number;
  order: number;
}

export interface CompiledStop extends Omit<V3Stop, 'at'> {
  at: number;
  order: number;
}

export type CompiledEvent = CompiledSlice | CompiledSynth | CompiledStop;

export interface CompiledPlan {
  id: string;
  family: V3Family;
  bars: number;
  durationSec: number;
  automations: CompiledAutomation[];
  events: CompiledEvent[];
  intent: string;
  signature: string[];
  aVocalEndSec?: number;
  bVocalStartSec?: number;
  /** 日常过渡的音色归位时间，之后留给混响尾音自然衰减。 */
  dryAtSec?: number;
}

/** 计划时间 → AudioContext 时间。负值按 0 处理。 */
export function timeToCtx(t: number, startCtxTime: number): number {
  const start = Number.isFinite(startCtxTime) ? startCtxTime : 0;
  if (!Number.isFinite(t)) return start;
  return start + Math.max(0, t);
}

/** 值夹到参数合法区间；非有限值回落参数缺省值。 */
export function clampParamValue(param: V3Param, value: number): number {
  const [lo, hi] = V3_PARAM_RANGE[param];
  return clamp(Number.isFinite(value) ? value : V3_PARAM_DEFAULT[param], lo, hi);
}

/** 长交换窗口的下限：低于 9 s 仍走原来的短手法，不做错峰基线。 */
export const LONG_EXCHANGE_MIN_SEC = 9;

/**
 * 长交换只针对「真的长」的窗口：单纯 >=9s 会把 90 BPM 的 4 小节短切（10.67s）
 * 误判成长交换，A 被拉到 95%、B 0.2s 就进，短切性格没了。
 * 8 小节在 174 BPM 只有 11s，仍算长交换；6 小节在 90 BPM 的 16s 也算。
 */
export function isLongExchangePlan(bars: number, durationSec: number): boolean {
  return durationSec >= LONG_EXCHANGE_MIN_SEC && (bars >= 8 || durationSec >= 12);
}

/** 长交换只给非人声轨铺基线；人声仍由 enforceVocalHandoff 单独换手。 */
const LONG_EXCHANGE_STEMS: readonly SixStem[] = ['drums', 'bass', 'other', 'guitar', 'piano'];

function gainKey(deck: V3DeckId, stem: SixStem | '*'): AutomationKey {
  return `${deck}:${stem}:gain` as AutomationKey;
}

/**
 * 单轨长交换基线：A 从 1 开始、错峰缓降；B 从 0 提前起、错峰缓升。
 *
 * 长窗口里这条曲线会替换 recipe 的同轨 gain（不是取 max），
 * 用来保证「A 还在唱时 B 已经以底噪级进来」且两侧不会同时满音量叠加。
 * hp/lp/echo/reverb/pan/width/slice/synth 仍保留 recipe 的个性。
 */
const DAILY_TIMING: Record<string, Partial<Record<SixStem, { enter: number; aExit: number; end: number }>>> = {
  // 分布式时间表：A 从 30–65% 就开始退出，B 从 5–30% 开始垫入，六轨不再一起在 90% 后才动。
  'blend-smooth': {
    other: { enter: 0.08, aExit: 0.38, end: 0.62 }, guitar: { enter: 0.11, aExit: 0.44, end: 0.68 },
    piano: { enter: 0.15, aExit: 0.48, end: 0.72 }, drums: { enter: 0.14, aExit: 0.50, end: 0.76 },
    bass: { enter: 0.16, aExit: 0.54, end: 0.80 }, vocals: { enter: 0.24, aExit: 0.70, end: 0.96 },
  },
  'blend-drum-first': {
    other: { enter: 0.08, aExit: 0.36, end: 0.58 }, guitar: { enter: 0.12, aExit: 0.42, end: 0.64 },
    piano: { enter: 0.16, aExit: 0.48, end: 0.70 }, drums: { enter: 0.03, aExit: 0.40, end: 0.62 },
    bass: { enter: 0.28, aExit: 0.62, end: 0.84 }, vocals: { enter: 0.26, aExit: 0.72, end: 0.96 },
  },
  'blend-bass-last': {
    other: { enter: 0.10, aExit: 0.40, end: 0.64 }, guitar: { enter: 0.14, aExit: 0.46, end: 0.70 },
    piano: { enter: 0.18, aExit: 0.52, end: 0.76 }, drums: { enter: 0.08, aExit: 0.50, end: 0.74 },
    bass: { enter: 0.38, aExit: 0.72, end: 0.92 }, vocals: { enter: 0.26, aExit: 0.72, end: 0.96 },
  },
  'blend-vocal-window': {
    other: { enter: 0.10, aExit: 0.42, end: 0.66 }, guitar: { enter: 0.16, aExit: 0.48, end: 0.72 },
    piano: { enter: 0.20, aExit: 0.54, end: 0.78 }, drums: { enter: 0.12, aExit: 0.50, end: 0.74 },
    bass: { enter: 0.16, aExit: 0.54, end: 0.78 }, vocals: { enter: 0.45, aExit: 0.78, end: 0.98 },
  },
  'blend-gentle-lowpass': {
    other: { enter: 0.10, aExit: 0.40, end: 0.64 }, guitar: { enter: 0.14, aExit: 0.46, end: 0.70 },
    piano: { enter: 0.18, aExit: 0.52, end: 0.76 }, drums: { enter: 0.12, aExit: 0.50, end: 0.74 },
    bass: { enter: 0.16, aExit: 0.54, end: 0.78 }, vocals: { enter: 0.26, aExit: 0.72, end: 0.96 },
  },
  'blend-stagger': {
    other: { enter: 0.12, aExit: 0.44, end: 0.68 }, guitar: { enter: 0.16, aExit: 0.48, end: 0.72 },
    piano: { enter: 0.20, aExit: 0.52, end: 0.76 }, drums: { enter: 0.04, aExit: 0.36, end: 0.58 },
    bass: { enter: 0.08, aExit: 0.40, end: 0.64 }, vocals: { enter: 0.28, aExit: 0.70, end: 0.95 },
  },
  'blend-reverb-tail': {
    other: { enter: 0.08, aExit: 0.40, end: 0.66 }, guitar: { enter: 0.12, aExit: 0.46, end: 0.72 },
    piano: { enter: 0.16, aExit: 0.52, end: 0.78 }, drums: { enter: 0.10, aExit: 0.46, end: 0.72 },
    bass: { enter: 0.14, aExit: 0.50, end: 0.78 }, vocals: { enter: 0.26, aExit: 0.70, end: 0.96 },
  },
  'blend-reverb-bridge': {
    other: { enter: 0.07, aExit: 0.36, end: 0.62 }, guitar: { enter: 0.11, aExit: 0.42, end: 0.68 },
    piano: { enter: 0.15, aExit: 0.48, end: 0.74 }, drums: { enter: 0.08, aExit: 0.42, end: 0.68 },
    bass: { enter: 0.12, aExit: 0.46, end: 0.74 }, vocals: { enter: 0.25, aExit: 0.68, end: 0.95 },
  },
};
function longExchangeBaseline(
  deck: V3DeckId,
  stem: SixStem,
  durationSec: number,
  _bars: number,
  lab?: V3LabOverrides,
  tailStartSec?: number,
  stemFit?: number,
  stemTiming?: { enterPct: number; aExitPct: number; endPct: number; weight: number; beta?: number },
): CompiledPoint[] {
  const atFrac = (frac: number): number => roundTime(durationSec * Math.min(1, Math.max(0, frac)));
  const clamp01 = (value: number): number => Math.min(1, Math.max(0, value));

  // 每根轨有自己的「真正换手点」：鼓/低音先交接，其他轨依次后移，主唱最后。
  // 换手前 A 保持 1，B 只以极小音量垫在下面；到本轨换手点才在 0.5–1.6s 内
  // 把 A 削掉、把 B 推满。这样六条曲线不会在同一时刻一起抬到 1。
  const endBase: Record<SixStem, number> = {
    drums: 0.58, bass: 0.64, other: 0.70, guitar: 0.78, piano: 0.84, vocals: 0.97,
  };
  const entryBase: Record<SixStem, number> = {
    drums: 0.06, bass: 0.10, other: 0.16, guitar: 0.22, piano: 0.26, vocals: 0.34,
  };
  const fit = clamp01(stemFit ?? 0.75);
  // 音色越接近（fit 高）越早换、底噪越高；越不像（fit 低）越晚换、只留一点细节。
  const fitDelay = (0.85 - fit) * 0.10;
  const shift = lab?.aHoldPct !== undefined ? lab.aHoldPct - 0.64 : 0;
  const endOverride = lab?.bFullPct ?? lab?.aGonePct;
  const dynamicEnd = stemTiming ? clamp01(stemTiming.endPct) : endBase[stem] + fitDelay;
  const endFrac = clamp01(Math.min(0.995, Math.max(0.42, (endOverride ?? dynamicEnd) + shift)));
  const dynamicEntry = stemTiming ? clamp01(stemTiming.enterPct) : entryBase[stem] - (fit - 0.5) * 0.06;
  let entryFrac = clamp01(Math.min(endFrac - 0.12, Math.max(0.04, dynamicEntry)));
  // B 的器乐再往前一点点：只提前 B 的进场，不提前 A 的退出。
  // 人声仍由 protectCurrentVocal 单独控制，不跟着提前。
  if (deck === 'b' && stem !== 'vocals') {
    entryFrac = clamp01(Math.max(0.025, entryFrac - 0.04));
  }
  const low = clamp01(Math.min(lab?.bEntryLevel ?? 1, 0.025 + fit * 0.045));
  // B bass 不再固定卡到 50% 才进：旧逻辑让它整段躺在 6% 的平线上，
  // 听感就是“低频被压平、到换点才突然起来”。现在从本轨 entry 开始
  // 用整段过渡缓慢爬到 14%，到真正换点再抬满；仍然低于 15% 的进场上限。
  const bassBed = Math.min(0.145, Math.max(0.10, 0.10 + fit * 0.04));

  // 有逐轨内容时序时，尾段 hold 不再统一压平六轨；尾段窗口本身已在 crossfadeDeck 里剔到 fadeStart 前。
  if (!stemTiming && Number.isFinite(tailStartSec) && (tailStartSec as number) >= 0) {
    const tailAt = Math.max(0, Math.min(durationSec, tailStartSec as number));
    if (deck === 'a') {
      return [
        { t: 0, v: 1, curve: 'hold' },
        { t: roundTime(Math.max(0.1, durationSec - 0.8)), v: 1, curve: 'hold' },
        { t: roundTime(durationSec), v: 0, curve: 'linear' },
      ];
    }
    const points: CompiledPoint[] = [
      { t: 0, v: 0, curve: 'hold' },
      { t: roundTime(Math.min(tailAt * 0.5, durationSec * 0.4)), v: roundGain(low * 0.25), curve: 'linear' },
      { t: roundTime(tailAt), v: roundGain(low), curve: 'linear' },
    ];
    for (let i = 1; i <= 12; i += 1) {
      const phase = (i / 12) * (Math.PI / 2);
      points.push({
        t: roundTime(tailAt + (durationSec - tailAt) * (i / 12)),
        v: roundGain(low + (1 - low) * Math.sin(phase)),
        curve: 'linear',
      });
    }
    return points;
  }

  const ease: 'linear' | 'exp' = lab?.curve === 'exp' ? 'exp' : 'linear';
  // 用户 2026-12-11：串行接力在 A 归零、B 还没抬起来的瞬间会出现音量塌陷。
  // 现在改成真正的交叉过渡：A 从 aExit 开始慢淡，B 同时从 low 抬起，
  // A 到 aGone 归零时 B 已经接到 60%–85%，不会出现一轨空窗；仍不是等功率。
  const beta = Math.min(1.75, Math.max(0.85, stemTiming?.beta ?? 1.2));
  const warped = (progress: number): number => Math.pow(progress, beta);
  const bFullFrac = clamp01(lab?.bFullPct ?? endFrac);
  const revealSec = Math.min(1.0, Math.max(0.6, durationSec * 0.055));
  const revealFrac = Math.min(0.35, Math.max(0.04, revealSec / Math.max(0.1, durationSec)));
  const computedGone = Math.max(0.3, bFullFrac - revealFrac);
  const aGoneFrac = clamp01(Math.min(bFullFrac - 0.03, lab?.aGonePct ?? computedGone));
  // A 的退出窗口拉长到 0.8s 以上，避免“一下就没了”的抽空感。
  const aFadeSec = Math.min(2.0, Math.max(0.8, durationSec * 0.11));
  const aFadeFrac = Math.min(0.28, Math.max(0.045, aFadeSec / Math.max(0.1, durationSec)));
  const derivedAExit = aGoneFrac - aFadeFrac;
  const aExitFrac = clamp01(Math.min(
    aGoneFrac - 0.04,
    Math.max(0.24, Math.min(stemTiming?.aExitPct ?? derivedAExit, derivedAExit + 0.04)),
  ));
  const aExit = atFrac(aExitFrac);
  const aGone = atFrac(aGoneFrac);
  const bFull = atFrac(bFullFrac);

  if (deck === 'a') {
    const points: CompiledPoint[] = [
      { t: 0, v: 1, curve: 'hold' },
      { t: aExit, v: 1, curve: ease },
    ];
    const steps = 12;
    for (let i = 1; i <= steps; i += 1) {
      const phase = warped(i / steps) * (Math.PI / 2);
      points.push({
        t: roundTime(aExit + (aGone - aExit) * (i / steps)),
        v: Math.round(Math.cos(phase) * 10000) / 10000,
        curve: ease,
      });
    }
    points.push({ t: roundTime(durationSec), v: 0, curve: 'hold' });
    return points;
  }

  // B 在 A 淡出的后段才起抬：既和 A 的尾巴叠住，又不会在 A 还很响时把总线推高。
  // 起抬点放在 aGone 前约 0.8–1.2s，A 归零时 B 已经接到半程，没有空窗。
  // 交叉窗口不用拉太长：0.3s 足够让 A 的尾巴接住 B 的起抬，
  // 又不会在 A 还很响时把 B 推高，造成中段整体音量上冲。
  const overlapSec = 0.3;
  // 抬升点必须晚于垫底保持点；否则某个声部的 entry 被自适应推到很晚时，
  // 曲线会先升后掉回 low，形成 V 形凹坑。
  const bRiseFrac = Math.min(
    bFullFrac - 0.02,
    clamp01(Math.max(
      entryFrac + 0.02,
      aGoneFrac - overlapSec / Math.max(0.1, durationSec),
    )),
  );
  const bRise = atFrac(bRiseFrac);
  const entryAt = atFrac(entryFrac);
  const bedEndFrac = Math.min(bFullFrac - 0.01, bRiseFrac);
  const bedEnd = atFrac(bedEndFrac);
  const isBass = stem === 'bass';
  const bedLevel = isBass ? bassBed : low;
  // bass 的垫底不是一条平线：从 entry 到 bRise 按 sqrt 缓慢爬升，
  // 让总低频在 A 的低音退出时已经有东西接住，而不是到换点才跳起来。
  const points: CompiledPoint[] = isBass
    ? [
        { t: 0, v: 0, curve: 'hold' },
        { t: entryAt, v: 0, curve: 'linear' },
        { t: bRise, v: roundGain(bassBed), curve: 'linear' },
      ]
    : [
        { t: 0, v: 0, curve: 'hold' },
        { t: entryAt, v: 0, curve: 'hold' },
        { t: atFrac(Math.min(durationSec, entryFrac + 0.02)), v: roundGain(low), curve: 'linear' },
        { t: bedEnd, v: roundGain(low), curve: 'hold' },
      ];
  const steps = 16;
  for (let i = 1; i <= steps; i += 1) {
    const h = warped(i / steps);
    points.push({
      t: roundTime(bRise + (bFull - bRise) * (i / steps)),
      v: roundGain(bedLevel + (1 - bedLevel) * Math.sin((h * Math.PI) / 2)),
      curve: ease,
    });
  }
  points.push({ t: roundTime(durationSec), v: 1, curve: 'hold' });

  const cleaned: CompiledPoint[] = [];
  for (const point of points) {
    const prev = cleaned[cleaned.length - 1];
    if (prev && point.t <= prev.t + 0.0005) {
      cleaned[cleaned.length - 1] = point;
      continue;
    }
    cleaned.push(point);
  }
  return cleaned;
}

function roundGain(value: number): number {
  return Math.round(Math.min(1, Math.max(0, value)) * 10000) / 10000;
}

/**
 * 长交换里 recipe 的 gain 必须被基线**替换**，不能取 max。
 *
 * filter/space 类 recipe 经常完全不写 B gain（默认 1），若与基线取 max，
 * B 从 0 开始就会一路保持 1，A 也还是 1，叠加后 peak 顶到 0 dBFS；
 * 同时 A 的 80% 只剩 recipe 的 0.13 包络，等于没有交换。这里直接换掉。
 */
function applyLongExchangeBaseline(automations: CompiledAutomation[], durationSec: number, bars: number, lab?: V3LabOverrides, tailStartSec?: number, stemFit?: Partial<Record<SixStem, number>>, stemTiming?: Partial<Record<SixStem, { enterPct: number; aExitPct: number; endPct: number; weight: number; beta?: number }>>, adaptive?: AdaptiveParams, recipeId?: string): void {
  for (const deck of ['a', 'b'] as const) {
    const wildcard = automations.find((a) => a.deck === deck && a.stem === '*' && a.param === 'gain');
    if (wildcard) {
      const index = automations.indexOf(wildcard);
      if (index >= 0) automations.splice(index, 1);
      // 人声要继承 wildcard 曲线（但不替换），否则换手会误判成「B 一直满音量」。
      for (const stem of SIX_STEMS) {
        if (automations.some((a) => a.deck === deck && a.stem === stem && a.param === 'gain')) continue;
        automations.push({
          key: gainKey(deck, stem),
          deck,
          stem,
          param: 'gain',
          points: wildcard.points.map((point) => ({ ...point })),
        });
      }
    }
    LONG_EXCHANGE_STEMS.forEach((stem) => {
      const baseTiming = stemTiming?.[stem];
      const bias = adaptive?.stemBias?.[stem];
      const profile = recipeId ? DAILY_TIMING[recipeId]?.[stem] : undefined;
      const enterScale = adaptive?.enterScale ?? 1;
      const exitScale = adaptive?.exitScale ?? 1;
      const clampTiming = (enter: number, exit: number | undefined): { enterPct: number; aExitPct: number } => {
        const enterPct = Math.min(0.85, Math.max(0.02, enter * enterScale));
        // 外部只给了 endPct/enterPct 时 aExitPct 可能是 undefined；
        // 不能让 NaN 传进 baseline，否则 A 的整条 gain 时间点都会变成 NaN。
        const exitValue = Number.isFinite(exit) ? (exit as number) : enterPct + 0.18;
        const aExitPct = Math.min(0.978, Math.max(enterPct + 0.02, exitValue * exitScale));
        return { enterPct, aExitPct };
      };
      let tuned: (V3StemTiming & { beta: number }) | undefined;
      if (baseTiming) {
        const enterRaw = profile
          ? profile.enter * 0.35 + baseTiming.enterPct * 0.65 + (bias?.enter ?? 0) * 0.8
          : baseTiming.enterPct + (bias?.enter ?? 0) * 0.8;
        const exitRaw = profile
          ? profile.aExit * 0.35 + baseTiming.aExitPct * 0.65 + (bias?.exit ?? 0) * 0.8
          : baseTiming.aExitPct + (bias?.exit ?? 0) * 0.8;
        const { enterPct, aExitPct } = clampTiming(enterRaw, exitRaw);
        tuned = {
          ...baseTiming,
          enterPct,
          aExitPct,
          // B 的完成点直接采用按实际时长排开的 baseTiming，避免被 daily profile
          // 重新压回 70–90% 一簇。
          endPct: baseTiming.endPct,
          beta: Math.min(1.75, Math.max(0.85, (baseTiming.beta ?? 1.2) + (adaptive?.betaAdd ?? 0))),
        };
      } else if (profile) {
        const { enterPct, aExitPct } = clampTiming(
          profile.enter + (bias?.enter ?? 0) * 0.8,
          profile.aExit + (bias?.exit ?? 0) * 0.8,
        );
        tuned = {
          enterPct,
          aExitPct,
          endPct: Math.min(0.997, Math.max(0.5, profile.end)),
          weight: Math.min(1, Math.max(0, stemFit?.[stem] ?? 0.55)),
          beta: Math.min(1.75, Math.max(0.85, 1.2 + (adaptive?.betaAdd ?? 0))),
        };
      }
      const baseline = longExchangeBaseline(deck, stem, durationSec, bars, lab, tailStartSec, stemFit?.[stem], tuned);
      const existing = automations.find((a) => a.deck === deck && a.stem === stem && a.param === 'gain');
      if (existing) {
        existing.points = baseline.map((point) => ({ ...point }));
      } else {
        automations.push({ key: gainKey(deck, stem), deck, stem, param: 'gain', points: baseline });
      }
    });
  }
}

/** 开发者台：按倍率缩放 echo/reverb 送出；只改现有自动化，不凭空给每条轨加混响。 */
function thisDuration(automations: CompiledAutomation[]): number {
  let end = 0;
  for (const auto of automations) {
    const last = auto.points[auto.points.length - 1];
    if (last) end = Math.max(end, last.t);
  }
  return Math.max(1, end);
}


/**
 * 12 轨手动覆盖：把开发者台点名的轨写成最终自动化。
 *
 * 主控三项（入场时间/电平/淡变）会整条替换该轨 gain；高级项（HP/LP/PAN/ECHO/REVERB）
 * 写成整段常数。它是编译的最后一步，用户改什么就覆盖什么，没点名的字段保持 recipe 原样。
 */

/**
 * V2 的 aUnfade：母带尾段只掉 5–8 dB 时，V3 不把整段切掉，而是沿 A 的六轨 gain
 * 把渐隐补回来。points.ms 已经换成「相对过渡起点」的毫秒。
 */
function applyTailUnfade(
  automations: CompiledAutomation[],
  points: readonly { ms: number; liftDb: number }[] | undefined,
  durationSec: number,
): void {
  if (!points?.length) return;
  const rel = points
    .map((point) => ({ t: point.ms / 1000, liftDb: Math.max(0, Math.min(15, point.liftDb)) }))
    .filter((point) => Number.isFinite(point.t) && point.t >= -0.001 && point.t <= durationSec + 0.001)
    .sort((a, b) => a.t - b.t);
  if (!rel.length) return;
  if (rel[0]!.liftDb > 0) {
    rel.unshift({ t: Math.max(0, rel[0]!.t - 0.02), liftDb: 0 });
  }
  const liftAt = (t: number): number => {
    if (t < rel[0]!.t) return 0;
    if (t === rel[0]!.t) return rel[0]!.liftDb;
    for (let i = 1; i < rel.length; i += 1) {
      const prev = rel[i - 1]!;
      const next = rel[i]!;
      if (t <= next.t) {
        const span = Math.max(1e-6, next.t - prev.t);
        return prev.liftDb + (next.liftDb - prev.liftDb) * ((t - prev.t) / span);
      }
    }
    return rel[rel.length - 1]!.liftDb;
  };
  for (const automation of automations) {
    if (automation.deck !== 'a' || automation.param !== 'gain') continue;
    const times = new Set<number>(automation.points.map((point) => point.t));
    for (const point of rel) times.add(roundTime(clamp(point.t, 0, durationSec)));
    automation.points = [...times]
      .sort((a, b) => a - b)
      .map((t) => ({
        t,
        v: clampParamValue('gain', sampleCurve(automation.points, t, 1) * 10 ** (liftAt(t) / 20)),
        curve: 'linear' as const,
      }));
  }
}

function applyLabLanes(
  automations: CompiledAutomation[],
  lab: V3LabOverrides | undefined,
  durationSec: number,
  lockVocals = false,
): void {
  const lanes = lab?.lanes;
  if (!lanes || durationSec <= 0) return;
  const replace = (deck: V3DeckId, stem: SixStem, param: V3Param, points: CompiledPoint[]): void => {
    const key = `${deck}:${stem}:${param}` as AutomationKey;
    let target = automations.find((a) => a.key === key);
    if (!target) {
      target = { key, deck, stem, param, points: [] };
      automations.push(target);
    }
    target.points = points;
  };
  for (const deck of ['a', 'b'] as V3DeckId[]) {
    const deckLanes = lanes[deck];
    if (!deckLanes) continue;
    for (const stem of SIX_STEMS) {
      const o = deckLanes[stem];
      if (!o) continue;
      // 唱词衔接打开时，B 人声的 gain 由 protectCurrentVocal 独占；
      // 否则开发者台保存过的人声 lane 会在 50% 提前把 B 拉响，首句就对不上终点。
      const vocalLocked = lockVocals && deck === 'b' && stem === 'vocals';
      if (!vocalLocked && (o.enterPct !== undefined || o.level !== undefined || o.fadePct !== undefined)) {
        const enterPct = clamp(finite(o.enterPct ?? (deck === 'b' ? 0.06 : 0.6), 0), 0, 1);
        const fadePct = clamp(finite(o.fadePct ?? 0.3, 0.3), 0, 1);
        const level = clampParamValue('gain', finite(o.level ?? (deck === 'b' ? 0.18 : 1), deck === 'b' ? 0.18 : 1));
        const enter = roundTime(enterPct * durationSec);
        const end = roundTime(Math.min(durationSec, enter + fadePct * durationSec));
        const points: CompiledPoint[] = deck === 'a'
          ? [
              { t: 0, v: level, curve: 'hold' },
              { t: enter, v: level, curve: 'linear' },
              { t: end, v: 0, curve: 'hold' },
              { t: roundTime(durationSec), v: 0, curve: 'hold' },
            ]
          : [
              { t: 0, v: 0, curve: 'hold' },
              { t: enter, v: 0, curve: 'linear' },
            ];
        // B：先从 0 缓到入场电平，再从入场电平接管到 1；level=1 时两段自然合并。
        if (deck === 'b') {
          const levelAt = roundTime(Math.min(end, enter + 0.18));
          if (levelAt > enter) points.push({ t: levelAt, v: level, curve: 'linear' });
          if (end > levelAt) points.push({ t: end, v: 1, curve: 'linear' });
          points.push({ t: roundTime(durationSec), v: 1, curve: 'hold' });
        }
        replace(deck, stem, 'gain', points);
      }
      const staticParams: Array<['hp' | 'lp' | 'pan' | 'echo' | 'reverb', number | undefined]> = [
        ['hp', o.hp],
        ['lp', o.lp],
        ['pan', o.pan],
        ['echo', o.echo],
        ['reverb', o.reverb],
      ];
      for (const [param, value] of staticParams) {
        if (value === undefined || !Number.isFinite(value)) continue;
        const v = clampParamValue(param, value);
        replace(deck, stem, param, [
          { t: 0, v, curve: 'hold' },
          { t: roundTime(durationSec), v, curve: 'hold' },
        ]);
      }
    }
  }
}

function applyLabMix(automations: CompiledAutomation[], lab?: V3LabOverrides): void {
  if (!lab) return;
  const scaleOf = (param: 'echo' | 'reverb'): number => {
    const raw = param === 'echo' ? lab.echoScale ?? 1 : lab.reverbScale ?? 1;
    return clamp(finite(raw, 1), 0, 4);
  };
  for (const auto of automations) {
    if (auto.param !== 'echo' && auto.param !== 'reverb') continue;
    const scale = scaleOf(auto.param);
    if (Math.abs(scale - 1) < 0.001) continue;
    for (const point of auto.points) point.v = clampParamValue(auto.param, point.v * scale);
  }
  // 开发者台把「干」的手法也做出可听的混响/延迟幅度：原本没有这条送出时，
  // 按倍率补一条很浅的 B 侧包络（0 → 峰值 → 0），不改变 recipe 的干湿结构，
  // 只让旋钮在每条手法上都有实际作用。bass 不补，避免低频糊。
  const has = (param: 'echo' | 'reverb'): boolean => automations.some((a) => a.param === param);
  const addWash = (param: 'echo' | 'reverb', scale: number): void => {
    if (has(param) || Math.abs(scale - 1) < 0.001) return;
    const peak = (param === 'reverb' ? 0.07 : 0.05) * scale;
    const mid = roundTime(thisDuration(automations) * 0.62);
    for (const stem of ['drums', 'other', 'vocals', 'guitar', 'piano'] as SixStem[]) {
      const points: CompiledPoint[] = [
        { t: 0, v: 0, curve: 'linear' },
        { t: mid, v: Math.max(0, Math.min(1, peak)), curve: 'exp' },
        { t: roundTime(thisDuration(automations)), v: 0, curve: 'hold' },
      ];
      automations.push({ deck: 'b', stem, param, points } as CompiledAutomation);
    }
  };
  addWash('reverb', scaleOf('reverb'));
  addWash('echo', scaleOf('echo'));
  // 主交换曲线形状：只改 A/B 非人声 gain 的斜坡段，不碰人声保护与滤波/空间自动化。
  const curve = lab.curve;
  if (curve && curve !== 'linear') {
    for (const auto of automations) {
      if (auto.param !== 'gain' || auto.stem === 'vocals') continue;
      if (auto.deck !== 'a' && auto.deck !== 'b') continue;
      for (let i = 0; i < auto.points.length - 1; i++) auto.points[i].curve = curve;
    }
  }
}

/**
 * 高频让位：交换前 60% 不抬 B 的高频，过了 60% 再一路缓开，过渡完成时全开。
 *
 * V3 的所有 recipe 都可以用 lp 做「亮/暗」个性，但用户要的是：B 的镲片、齿音、
 * 空气感不要在前半段先亮起来，否则 A 还在唱时高频先抢耳，交换会显得很硬。
 * 这里在编译末端统一覆盖 B 六轨的 lp：0–60% 只压到 16k（若 recipe 本来更暗则保持更暗），
 * 60% 起指数缓开，90% 已经到 20k 并保持到终点，避免 B 接管瞬间还有一层高频差。
 * gain/hp/pan/echo/reverb/width 仍保留 recipe 的个性。
 */
const HIGH_LIFT_START_FRAC = 0.6;
const HIGH_LIFT_FLOOR_HZ = 16_000;
const HIGH_LIFT_TOP_HZ = 20_000;

/**
 * 当前曲的「完整性保护」：长交换里 A 的滤波/高频削减也往后挪。
 *
 * recipe 的 underwater/telephone/per-stem-sweep 等会在前 1/3 就把 A 压成电话带或水下，
 * 听感上等于提前把正在播放的歌削小。这里只对长计划处理：
 * 0–60% 保持 A 的 lp=20k、hp=20；60–100% 再缓速走到 recipe 原本的终点。
 * B 的滤波不动，短计划也不动（短切手法本身靠这个性格）。
 */
function protectCurrentSongSpectral(
  automations: CompiledAutomation[],
  durationSec: number,
  stemTiming?: Partial<Record<SixStem, V3StemTiming>>,
): void {
  if (!(durationSec > 0.5)) return;
  const end = roundTime(durationSec);
  for (const stem of LONG_EXCHANGE_STEMS) {
    // 长交换里 A 的滤波不再提前变窄：前段保持全频，只让 gain 做后段缓降。
    // 高通只在 A 本轨退出段抬升（Apple 的 out hp 思路），给 B 的低频让位；
    // 人声不抬，避免字头/齿音变薄。
    const timing = stemTiming?.[stem];
    // bass 不能被高通提前削薄：A 的低频交给 gain 曲线自然退，B 的低频
    // 在整段过渡里缓慢接管。这里若按 aExitHp 抬 hp，会把整段低频压平。
    const hpPoints = stem !== 'bass' && timing?.aExitHp && timing.aExitHp > 24
      ? [
          { t: 0, v: 20, curve: 'hold' as const },
          { t: roundTime(durationSec * clamp(timing.aExitPct, 0.2, 0.96)), v: 20, curve: 'linear' as const },
          { t: end, v: clampParamValue('hp', timing.aExitHp), curve: 'exp' as const },
        ]
      : [
          { t: 0, v: 20, curve: 'hold' as const },
          { t: end, v: 20, curve: 'hold' as const },
        ];
    for (const param of ['hp', 'lp'] as const) {
      const existing = automations.find((a) => a.deck === 'a' && (a.stem === stem || a.stem === '*') && a.param === param);
      const points = param === 'hp'
        ? hpPoints
        : [
            { t: 0, v: 20_000, curve: 'hold' as const },
            { t: end, v: 20_000, curve: 'hold' as const },
          ];
      if (existing) existing.points = points;
      else {
        automations.push({
          key: `a:${stem}:${param}` as AutomationKey,
          deck: 'a',
          stem,
          param,
          points,
        });
      }
    }
  }
}

function applyHighFrequencyLift(automations: CompiledAutomation[], durationSec: number, startPct = HIGH_LIFT_START_FRAC): void {
  if (durationSec <= 0.5) return;
  const start = roundTime(durationSec * clamp(startPct, 0.2, 0.95));
  if (start <= 0 || start >= durationSec) return;
  for (const stem of SIX_STEMS) {
    const existing = automations.find((a) => a.deck === 'b' && a.stem === stem && a.param === 'lp');
    let floor = HIGH_LIFT_FLOOR_HZ;
    if (existing) {
      // 取 60% 前整段的最小值，而不是只看 0/60% 两端：
      // bass-only-morph 会在 0.45 小节先把 bass 压到 780Hz 再打开，
      // 只看两端会漏掉这个「更暗」的中间态，把它抬成 2.8k。
      floor = Math.min(floor, sampleCurve(existing.points, 0, HIGH_LIFT_TOP_HZ));
      floor = Math.min(floor, sampleCurve(existing.points, start, HIGH_LIFT_TOP_HZ));
      for (const point of existing.points) if (point.t <= start) floor = Math.min(floor, point.v);
    }
    // recipe 若本来更暗（例如 bass 只留 360Hz），不要把它抬亮；只负责「不许提前亮」。
    floor = Math.max(120, floor);
    const openAt = roundTime(durationSec * 0.9);
    const points: CompiledPoint[] = [
      { t: 0, v: floor, curve: 'linear' },
      { t: roundTime(start * 0.82), v: floor, curve: 'linear' },
      { t: start, v: floor, curve: 'exp' },
      { t: Math.max(start + 0.2, openAt), v: HIGH_LIFT_TOP_HZ, curve: 'exp' },
      { t: roundTime(durationSec), v: HIGH_LIFT_TOP_HZ, curve: 'hold' },
    ];
    if (existing) existing.points = points;
    else {
      automations.push({
        key: `b:${stem}:lp` as AutomationKey,
        deck: 'b',
        stem,
        param: 'lp',
        points,
      });
    }
  }
}

/** 保留旧调用点；串行接力后不再按 fit 平移 A/B 端点（避免重新制造重叠）。 */
function applyStemFitGains(
  automations: CompiledAutomation[],
  fits: Partial<Record<SixStem, number>>,
  durationSec: number,
): void {
  // 2026-12-11：gain 已改为串行接力，不能再按 fit 把 A/B 端点一起后移——
  // 那会让 B 在 A 还没退净时提前抬升。低匹配的电平差已由 longExchangeBaseline
  // 的 low / reveal 窗口承担，这里不再改既有曲线。
  void automations;
  void fits;
  void durationSec;
}

/**
 * 运行时六轨特征只负责把 fit 写回计划。gain 的串行接力已经在
 * longExchangeBaseline 里按 stemTiming 生成；混响由 applyExchangeReverb
 * 按同一 fit 生成。
 */
export function applyStemFitToPlan(
  plan: V3RecipePlan,
  fits: Partial<Record<SixStem, number>>,
  _durationSec: number,
): void {
  plan.stemFit = { ...fits };
}

/** A 的早期 stop 在长窗口里忽略；人声 stop 留给 enforceVocalHandoff 判断收声点。 */
function isIgnoredLongStop(event: CompiledEvent, durationSec: number): boolean {
  return event.kind === 'stop' &&
    event.deck === 'a' &&
    event.stem !== 'vocals' &&
    event.at < durationSec - 0.25;
}

function curveOf(curve: V3Point['curve']): V3Curve {
  return curve === 'exp' || curve === 'hold' ? curve : 'linear';
}

function roundTime(t: number): number {
  return Math.round(t * 1e4) / 1e4;
}

function finite(value: number, fallback: number): number {
  return Number.isFinite(value) ? value : fallback;
}

/**
 * 在一条已排序的自动化曲线上取值。
 * - 首点之前取首值，末点之后取末值；
 * - `hold` 保持到下一个点；
 * - `exp` 只在两端都 > 0 时按等比插值，否则退回线性。
 */
export function interpolatePoints(points: readonly CompiledPoint[], t: number): number {
  if (points.length === 0) return 0;
  const first = points[0]!;
  const last = points[points.length - 1]!;
  if (!Number.isFinite(t) || t <= first.t) return first.v;
  if (t >= last.t) return last.v;
  for (let i = 0; i < points.length - 1; i += 1) {
    const a = points[i]!;
    const b = points[i + 1]!;
    if (t > b.t) continue;
    if (t === b.t) return b.v;
    const span = b.t - a.t;
    if (span <= 0) return b.v;
    const ratio = clamp((t - a.t) / span, 0, 1);
    if (a.curve === 'hold') return a.v;
    if (a.curve === 'exp' && a.v > 0 && b.v > 0) {
      return a.v * Math.pow(b.v / a.v, ratio);
    }
    return a.v + (b.v - a.v) * ratio;
  }
  return last.v;
}

function eventPriority(event: CompiledEvent): number {
  if (event.kind === 'stop') return 0;
  if (event.kind === 'slice') return 1;
  return 2;
}

function sliceOf(event: V3Slice, durationSec: number, order: number): CompiledSlice {
  const at = roundTime(clamp(finite(event.at, 0), 0, durationSec));
  const offset = Math.max(0, finite(event.offset, 0));
  const duration = Math.max(0.01, finite(event.duration, 0.01));
  const out: CompiledSlice = {
    kind: 'slice',
    deck: event.deck,
    stem: event.stem,
    at,
    offset,
    duration,
    order,
  };
  if (Number.isFinite(event.gain)) out.gain = clamp(event.gain ?? 0, 0, 1);
  if (Number.isFinite(event.rate)) out.rate = clamp(event.rate ?? 0, 0.05, 2);
  if (typeof event.reverse === 'boolean') out.reverse = event.reverse;
  if (typeof event.loop === 'boolean') out.loop = event.loop;
  if (Number.isFinite(event.pan)) out.pan = clamp(event.pan ?? 0, -1, 1);
  return out;
}

function synthOf(event: V3Synth, durationSec: number, order: number): CompiledSynth {
  const at = roundTime(clamp(finite(event.at, 0), 0, durationSec));
  const duration = Math.max(0.01, finite(event.duration, 0.01));
  const out: CompiledSynth = {
    kind: 'synth',
    at,
    duration,
    voice: event.voice,
    order,
  };
  if (Number.isFinite(event.gain)) out.gain = clamp(event.gain ?? 0, 0, 1);
  if (Number.isFinite(event.pan)) out.pan = clamp(event.pan ?? 0, -1, 1);
  if (Number.isFinite(event.fromHz)) out.fromHz = clamp(event.fromHz ?? 0, 10, 20_000);
  if (Number.isFinite(event.toHz)) out.toHz = clamp(event.toHz ?? 0, 10, 20_000);
  return out;
}

function stopOf(event: V3Stop, durationSec: number, order: number): CompiledStop {
  const out: CompiledStop = {
    kind: 'stop',
    deck: event.deck,
    at: roundTime(clamp(finite(event.at, 0), 0, durationSec)),
    order,
  };
  if (event.stem) out.stem = event.stem;
  return out;
}

/** 人声让位：非人声手法里，A 主唱与 B 主唱不能在整段里各唱各的；在 A 收声处做 0.6s 换手。 */
function vocalHandoffExempt(plan: V3RecipePlan): boolean {
  // 只按手法 id 豁免。曾经用 signature 子串匹配，结果 air-only-morph 的
  // “b-drums-then-harmony-then-vocal” 被 /harmony/ 误判成对唱，B 人声整段
  // 不跟着 handoff 走，长窗口里和 A 重叠 2.6s。
  const id = plan.id;
  return (
    id === 'vocal-call-response' ||
    id === 'vocal-double' ||
    id === 'harmony-stack' ||
    id === 'arpeggio-entry' ||
    id === 'vocal-chop-ladder' ||
    id === 'pingpong-pan'
  );
}

function effectiveCurve(
  automations: readonly CompiledAutomation[],
  deck: V3DeckId,
  param: V3Param,
): CompiledPoint[] | null {
  const specific = automations.find((a) => a.deck === deck && a.stem === 'vocals' && a.param === param);
  if (specific) return specific.points;
  const wildcard = automations.find((a) => a.deck === deck && a.stem === '*' && a.param === param);
  return wildcard ? wildcard.points : null;
}

function sampleCurve(points: readonly CompiledPoint[] | null, t: number, fallback: number): number {
  return points ? interpolatePoints(points, t) : fallback;
}

function vocalStopAt(plan: V3RecipePlan, durationSec: number): number {
  let stop = durationSec;
  for (const event of plan.events) {
    if (event.kind !== 'stop' || event.deck !== 'a') continue;
    if (event.stem && event.stem !== 'vocals') continue;
    stop = Math.min(stop, event.at);
  }
  return stop;
}

function writeVocalCurve(
  automations: CompiledAutomation[],
  deck: V3DeckId,
  points: CompiledPoint[],
): void {
  const key = `${deck}:vocals:gain` as AutomationKey;
  let target = automations.find((a) => a.key === key);
  if (!target) {
    target = { key, deck, stem: 'vocals', param: 'gain', points: [] };
    automations.push(target);
  }
  // 换手要“接管”人声曲线：recipe 里 B 早期的人声点必须被清掉，不能靠 merge 留下。
  const merged = new Map<number, CompiledPoint>();
  for (const point of points) merged.set(point.t, point);
  target.points = [...merged.values()].sort((x, y) => x.t - y.t);
}

// 在首选拍点附近找一次交接，避免随每一下鼓点来回抽动。左侧漏掉 B 独奏、
// 右侧丢掉 A 独奏都计入代价；两侧都有声（或同时休止）时保留原手法。
function audibleCenter(levels: {a: number[]; b: number[]}, target: number, width: number, duration: number): number {
  const { a, b } = levels;
  const n = a.length;
  if (!n || n !== b.length) return target;
  const step = duration / n;
  const half = Math.round(width / (2 * step));
  let loss = 0, best = Infinity, center = target;
  for (let i = 0; i <= n; i++) {
    const t = i * step;
    const score = loss + 0.15 * Math.abs(t - target);
    if (score < best) {
      best = score;
      center = t;
    }
    // 交换窗口应尽量完全覆盖在共同有声区，允许零星的分离噪声。
    const left = i - half, right = i + half;
    if (left >= 0 && left < n) loss -= step * a[left]! * (1 - b[left]!);
    if (right < n) loss += step * b[right]! * (1 - a[right]!);
  }
  return Math.abs(center - target) < step ? target : center;
}

// 日常自动混音：保留手法选定的交接位置，成对处理增益，避免 A 已退净而 B 还在铺底。
function balanceExchange(plan: V3RecipePlan, lanes: CompiledAutomation[], duration: number): void {
  const mix = plan.exchange;
  if (!mix || duration < 0.6 || plan.tailHandoffStartSec !== undefined) return;
  const { lab } = plan;
  let { aVocalEndSec: end, bVocalStartSec: start } = plan;
  const voices = plan.stemActivity?.vocals;
  if (!plan.handoff && voices) {
    // 没有锁定歌词时以实际分轨校对粗粒度的人声检测，尤其是只有人声的开场。
    const first = voices.b.findIndex(v => v >= 0.5);
    let last = voices.a.length - 1;
    while (last >= 0 && voices.a[last]! < 0.5) last--;
    if (first >= 0) start = first * duration / voices.b.length;
    end = (last + 1) * duration / voices.a.length;
  }
  const custom = lab && [lab.aHoldPct, lab.aGonePct, lab.bEntryLevel, lab.bFullPct, lab.curve].some(v => v !== undefined);
  const beat = clamp(mix.beatSec, 0.25, 1.5);
  // 保住末字，给首字辅音留出提前量。两句紧挨时把开关麦的时间压进最后一小段。
  if (plan.handoff && !custom && start !== undefined && Number.isFinite(start)) {
    const first = clamp(start, 0, duration);
    const attack = Math.min(first * 0.35, clamp(beat * 0.22, 0.06, 0.14));
    const open = Math.max(0, first - attack);
    const last = end !== undefined && Number.isFinite(end) ? clamp(end, 0, open) : open;
    const release = Math.min(open, clamp(beat * 0.32, 0.08, 0.22));
    const close = Math.min(open, last + release);
    const releaseFrom = Math.max(0, Math.min(last, close - 0.045));
    const level = last > 0 ? 1 : 0;
    writeVocalCurve(lanes, 'a', [
      { t: 0, v: level, curve: 'linear' },
      { t: releaseFrom, v: level, curve: 'linear' },
      { t: close, v: 0, curve: 'linear' },
    ]);
    writeVocalCurve(lanes, 'b', [
      { t: 0, v: 0, curve: 'linear' },
      { t: open, v: 0, curve: 'linear' },
      { t: first - attack * 0.2, v: 1, curve: 'linear' },
    ]);
  }
  // 有人声空隙时用空隙开关麦克风，保住 A 的尾字和 B 的起音。歌词锁定仍由原时间线控制。
  if (!plan.handoff && !custom && end !== undefined && start !== undefined
    && Number.isFinite(start) && start <= duration && (end === 0 || start - end >= 0.12)) {
    const fade = Math.min(0.1, (start - end) * 0.45);
    writeVocalCurve(lanes, 'a', [
      { t: 0, v: end > 0 ? 1 : 0, curve: 'linear' },
      { t: end, v: end > 0 ? 1 : 0, curve: 'linear' },
      { t: end + fade, v: 0, curve: 'linear' },
    ]);
    writeVocalCurve(lanes, 'b', [
      { t: 0, v: 0, curve: 'linear' },
      { t: start - fade, v: 0, curve: 'linear' },
      { t: start, v: 1, curve: 'linear' },
    ]);
  }
  if (custom) return;
  if (!plan.handoff && voices && end !== undefined && end > 0 && start !== undefined &&
      start < duration && start - end < 0.12 && !vocalHandoffExempt(plan)) {
    // 两边都在唱时，在交叠区找最安静的换气点，不把下一首清唱一直压到结尾。
    const { a, b } = voices;
    const target = (start + end) / 2;
    let center = target, best = Infinity;
    for (let i = 1; i < a.length; i++) {
      const t = duration * i / a.length;
      if (t < start - 0.1 || t > end + 0.1) continue;
      const score = a[i-1]! + a[i]! + b[i-1]! + b[i]! + Math.abs(t - target) / duration;
      if (score < best) {
        center = t;
        best = score;
      }
    }
    const width = clamp(beat * 0.24, 0.08, 0.16);
    const from = clamp(center - width / 2, 0, duration - width);
    for (const deck of ['a', 'b'] as const) {
      writeVocalCurve(lanes, deck, Array.from({length: 9}, (_, i) => ({
        t: from + width * i / 8, v: roundGain(Math.sin((deck === 'a' ? 8 - i : i) * Math.PI / 16)), curve: 'linear',
      })));
    }
  }
  for (const stem of LONG_EXCHANGE_STEMS) {
    const a = lanes.find(l => l.key === 'a:' + stem + ':gain');
    const b = lanes.find(l => l.key === 'b:' + stem + ':gain');
    if (!a || !b) continue;
    const bass = stem === 'bass';
    const drums = stem === 'drums';
    const compact = bass || (drums ? mix.looseBeat : mix.clash);
    const levels = plan.stemActivity?.[stem];
    if (!compact && !levels) {
      // 保留节拍、和声相容时原本的渐入比例和手法差异。补足中段的功率空洞。
      const times = new Set([...a.points, ...b.points].map(p => p.t));
      for (let i = 0; i <= 64; i++) times.add(roundTime(duration * i / 64));
      const left: CompiledPoint[] = [], right: CompiledPoint[] = [];
      for (const t of [...times].sort((x, y) => x - y)) {
        const av = interpolatePoints(a.points, t), bv = interpolatePoints(b.points, t);
        const angle = av + bv > 0 ? Math.atan2(bv, av) : Math.PI * t / (2 * duration);
        left.push({ t, v: roundGain(Math.cos(angle)), curve: 'linear' });
        right.push({ t, v: roundGain(Math.sin(angle)), curve: 'linear' });
      }
      a.points = left;
      b.points = right;
      continue;
    }
    let lo = 0, hi = duration;
    for (let i = 0; i < 16; i++) {
      const t = (lo + hi) / 2;
      if (interpolatePoints(a.points, t) > interpolatePoints(b.points, t)) lo = t;
      else hi = t;
    }
    // 错拍鼓在下一首鼓点前完成短换。低音收窄重叠，同时保持等功率。
    let center = (lo + hi) / 2;
    let width = Math.min(duration * 0.65, !compact ? clamp(beat * (drums ? 2 : 4), 0.65, 3)
      : drums ? clamp(beat * 0.4, 0.12, 0.26)
      : bass ? clamp(beat, 0.28, 0.65) : clamp(beat * 1.5, 0.4, 1.1));
    if (compact && drums && mix.bBeatSec && mix.bOriginSec !== undefined) {
      const step = mix.bBeatSec;
      const origin = mix.bOriginSec - width / 2;
      const snapped = origin + Math.round((center - origin) / step) * step;
      if (snapped >= width / 2 && snapped <= duration - width / 2) center = snapped;
    } else if (compact && !bass && !drums) {
      center += (stem === 'guitar' ? -1 : stem === 'piano' ? 1 : 0) * Math.min(beat * 0.5, duration * 0.12);
    }
    if (levels) {
      // 优先保证有声，不能让吸拍把交接点挪回休止段。只有一侧有此乐器时自然淡入或淡出。
      const first = levels.b.findIndex(v => v > 0.25);
      let last = levels.a.length - 1;
      while (last >= 0 && levels.a[last]! <= 0.25) last--;
      if (first >= 0 && last >= 0) {
        const overlap = (last + 1 - first) * duration / levels.a.length;
        width = Math.min(width, Math.max(0.12, overlap));
        center = audibleCenter(levels, center, width, duration);
      } else {
        width = duration;
        center = duration / 2;
      }
    }
    const from = clamp(center - width / 2, 0, duration - width);
    a.points = [];
    b.points = [];
    for (let i = 0; i <= 16; i++) {
      const t = roundTime(from + width * i / 16);
      const angle = Math.PI * i / 32;
      a.points.push({ t, v: roundGain(Math.cos(angle)), curve: 'linear' });
      b.points.push({ t, v: roundGain(Math.sin(angle)), curve: 'linear' });
    }
  }
}

/**
 * 人声换手保护：找到 A 主唱真正收声的时间，把 B 主唱压到那之后 80 ms 再进；
 * 若 A 一直唱到窗口末，则提前 0.65 s 让 A 收声、B 在最后 0.55 s 接上。
 * 只改两条 vocals 的 gain；明确的 call-response / double / harmony / 琶音入场豁免。
 */
function enforceVocalHandoff(plan: V3RecipePlan, automations: CompiledAutomation[], durationSec: number): void {
  if (durationSec <= 0.8 || vocalHandoffExempt(plan)) return;
  // 唱词衔接：终点由 B 首句决定，下面 protectCurrentVocal 会做等功率人声交叉。
  if (plan.handoff) return;
  const aCurve = effectiveCurve(automations, 'a', 'gain');
  const bCurve = effectiveCurve(automations, 'b', 'gain');
  const stopAt = vocalStopAt(plan, durationSec);
  const steps = Math.max(8, Math.ceil(durationSec / 0.01));

  // 优先用宿主 activity 算出的真实人声结束点；只有缺失时才回退扫描曲线。
  const explicitAEnd = Number.isFinite(plan.aVocalEndSec)
    ? clamp(plan.aVocalEndSec as number, 0.2, Math.max(0.2, durationSec - 0.2))
    : null;
  let aEnd = 0;
  if (explicitAEnd !== null) {
    aEnd = Math.min(explicitAEnd, stopAt);
  } else {
    for (let i = 0; i <= steps; i += 1) {
      const t = (i / steps) * durationSec;
      if (t > stopAt) break;
      if (sampleCurve(aCurve, t, 1) > 0.05) aEnd = Math.max(aEnd, Math.min(t, stopAt));
    }
    aEnd = Math.min(aEnd, stopAt);
  }

  // 长交换：A 唱满整段时，不能把 B 人声挤到最后一刻。把换手锁在 74%，
  // A 人声用 1.2s 从当前电平收到 0，B 人声从同一拍接进来——这是「缓慢错开」而不是硬切。
  if (durationSec >= 9 && aEnd > durationSec * 0.74) {
    const cap = durationSec * 0.74;
    const aLevel = sampleCurve(aCurve, Math.max(0, cap - 1.2), 1);
    if (aLevel > 0.02) {
      writeVocalCurve(automations, 'a', [
        { t: 0, v: aLevel, curve: 'linear' },
        { t: roundTime(Math.max(0, cap - 1.2)), v: aLevel, curve: 'linear' },
        { t: roundTime(cap), v: 0, curve: 'hold' },
        { t: roundTime(durationSec), v: 0, curve: 'hold' },
      ]);
    }
    const bSample = clampParamValue('gain', Math.max(0.12, sampleCurve(bCurve, Math.min(durationSec, cap + 0.2), 1)));
    const tail: CompiledPoint[] = [];
    if (bCurve) for (const point of bCurve) if (point.t > cap + 0.2) tail.push(point);
    writeVocalCurve(automations, 'b', [
      { t: 0, v: 0, curve: 'hold' },
      { t: roundTime(Math.max(0, cap - 0.02)), v: 0, curve: 'hold' },
      { t: roundTime(cap + 0.12), v: bSample, curve: 'linear' },
      ...tail,
      { t: roundTime(durationSec), v: 1, curve: 'linear' },
    ]);
    return;
  }

  let swapAt: number;
  if (aEnd >= durationSec - 0.06) {
    // A 一直唱到窗口末：保留原来的「提前 0.65 s 收 A、B 接最后 0.55 s」。
    swapAt = Math.max(0.2, durationSec - 0.65);
    const level = sampleCurve(aCurve, swapAt, 1);
    if (level > 0.03) {
      writeVocalCurve(automations, 'a', [
        { t: 0, v: level, curve: 'linear' },
        { t: roundTime(swapAt), v: level, curve: 'linear' },
        { t: roundTime(swapAt + 0.08), v: 0, curve: 'hold' },
        { t: roundTime(durationSec), v: 0, curve: 'hold' },
      ]);
    }
  } else {
    swapAt = Math.max(0, aEnd - 0.02);
    // A 的真实人声结束点来自 activity：把 A 人声在 aEnd + 80ms 收掉，
    // 否则 recipe 的 wildcard 曲线会让 A 继续唱，听感上换了人声却没人发现。
    if (explicitAEnd !== null) {
      const level = sampleCurve(aCurve, aEnd, 1);
      if (level > 0.03) {
        const before = aCurve ? aCurve.filter((point) => point.t < aEnd - 0.001) : [];
        writeVocalCurve(automations, 'a', [
          ...before,
          { t: roundTime(aEnd), v: level, curve: 'hold' },
          { t: roundTime(Math.min(durationSec, aEnd + 0.08)), v: 0, curve: 'linear' },
          { t: roundTime(durationSec), v: 0, curve: 'hold' },
        ]);
      }
    }
  }

  // B 完全没人声：不能因为 activity 缺失就放开，明确保持 0 到窗口末。
  if (plan.bVocalStartSec === Number.POSITIVE_INFINITY) {
    writeVocalCurve(automations, 'b', [
      { t: 0, v: 0, curve: 'hold' },
      { t: roundTime(durationSec), v: 0, curve: 'hold' },
    ]);
    return;
  }

  const explicitBStart = Number.isFinite(plan.bVocalStartSec)
    ? clamp(plan.bVocalStartSec as number, 0, durationSec)
    : null;
  let bTarget: number;
  let bLevel: number;
  let tailFrom: number;

  if (explicitBStart !== null) {
    // B 的真实首句比 A 结束更晚时等它；更早则等 A 收声后 80ms。
    bTarget = Math.min(durationSec, Math.max(aEnd + 0.08, explicitBStart));
    bLevel = clampParamValue('gain', Math.max(0.12, sampleCurve(bCurve, Math.min(durationSec, bTarget + 0.12), 1)));
    tailFrom = bTarget;
  } else {
    // 没有 activity 数据：沿用曲线扫描的旧逻辑。
    bLevel = sampleCurve(bCurve, Math.min(durationSec, swapAt + 0.12), 1);
    let bEntry = durationSec;
    for (let i = 0; i <= steps; i += 1) {
      const t = (i / steps) * durationSec;
      if (sampleCurve(bCurve, t, 1) > 0.08) {
        bEntry = t;
        break;
      }
    }
    if (bEntry >= swapAt - 0.02) return;
    bTarget = Math.min(durationSec, swapAt + 0.08);
    tailFrom = swapAt + 0.12;
  }

  if (bTarget >= durationSec - 0.01) {
    writeVocalCurve(automations, 'b', [
      { t: 0, v: 0, curve: 'hold' },
      { t: roundTime(durationSec), v: 0, curve: 'hold' },
    ]);
    return;
  }

  const tail: CompiledPoint[] = [];
  if (bCurve) {
    for (const point of bCurve) {
      if (point.t > tailFrom) tail.push(point);
    }
  }
  writeVocalCurve(automations, 'b', [
    { t: 0, v: 0, curve: 'hold' },
    { t: roundTime(Math.max(0, bTarget - 0.02)), v: 0, curve: 'hold' },
    { t: roundTime(bTarget), v: clampParamValue('gain', bLevel), curve: 'linear' },
    ...tail,
    { t: roundTime(durationSec), v: clampParamValue('gain', tail[tail.length - 1]?.v ?? 1), curve: 'linear' },
  ]);
}

/**
 * 当前曲人声保护：任何手法都不许「一进来就把 A 人声压薄」。
 *
 * - gain：全窗口保持 1，直到换手前 1.2 s 才用纯增益淡出（不做 HPF，低频体感留住）；
 * - hp/lp：强制回到 20 Hz / 20 kHz，电话带、电台、水下等滤波只作用于器乐；
 * - stop：删掉 A 人声的提前 stop，避免在换手点之前被切死。
 *
 * 这条后处理在 enforceVocalHandoff 之后执行，所以换手点仍以真实人声边界/74% 为准。
 */
/**
 * 临界交叉点的音色对应：
 * A 退出时 hp 抬升（低频先走），B 同步把 hp 从 70Hz 降到 40Hz 补回低频；
 * A 的 lp 从 20k 轻收到 18k，B 的高频让位在 90% 全开——两条频谱在交叉点附近对齐，
 * 而不是只做两条 gain 曲线的交叉。
 */
function applyTimbreCross(
  automations: CompiledAutomation[],
  durationSec: number,
  stemTiming?: V3RecipePlan['stemTiming'],
  long?: boolean,
): void {
  if (!long || !stemTiming) return;
  for (const stem of SIX_STEMS) {
    const timing = stemTiming[stem];
    if (!timing) continue;
    const crossing = Math.min(durationSec, Math.max(0.2, timing.aExitPct * durationSec));
    const entry = Math.min(crossing, Math.max(0.05, timing.enterPct * durationSec));
    const bHp = [{ t: 0, v: 70, curve: 'hold' as const }, { t: roundTime(entry), v: 70, curve: 'linear' as const }, { t: roundTime(crossing), v: 40, curve: 'linear' as const }, { t: roundTime(durationSec), v: 40, curve: 'hold' as const }];
    const aLp = [{ t: 0, v: 20000, curve: 'hold' as const }, { t: roundTime(Math.max(0, crossing - 0.02)), v: 20000, curve: 'linear' as const }, { t: roundTime(crossing), v: 18000, curve: 'linear' as const }, { t: roundTime(durationSec), v: 18000, curve: 'hold' as const }];
    const upsert = (deck: V3DeckId, param: 'hp' | 'lp', points: CompiledPoint[]) => {
      const existing = automations.find((a) => a.deck === deck && a.stem === stem && a.param === param);
      if (existing) existing.points = points;
      else automations.push({ key: `${deck}:${stem}:${param}` as never, deck, stem, param, points });
    };
    upsert('b', 'hp', bHp);
    upsert('a', 'lp', aLp);
  }
}

function protectCurrentVocal(
  plan: V3RecipePlan,
  automations: CompiledAutomation[],
  events: CompiledEvent[],
  durationSec: number,
  serialExchange = false,
): void {
  if (durationSec <= 0.8) return;
  const long = isLongExchangePlan(plan.bars, durationSec);
  const isHandoff = Boolean(plan.handoff);
  if (vocalHandoffExempt(plan) && !plan.handoff) {
    // 对唱/叠句/乒乓等「人声互动」手法保留 A 的 recipe 设计，不强行让 A 退出；
    // 但 B 人声也不能从进入就一路抬到满：先保持半电平，等真唱点再抬。
    if (long) {
      if (plan.bVocalStartSec === Number.POSITIVE_INFINITY) {
        writeVocalCurve(automations, 'b', [
          { t: 0, v: 0.5, curve: 'hold' },
          { t: roundTime(durationSec), v: 0.5, curve: 'hold' },
        ]);
      } else {
        const explicitB = Number.isFinite(plan.bVocalStartSec) ? (plan.bVocalStartSec as number) : 0;
        const raiseAt = Math.min(durationSec - 0.35, Math.max(0.2, explicitB));
        writeVocalCurve(automations, 'b', [
          { t: 0, v: 0.5, curve: 'hold' },
          { t: roundTime(raiseAt), v: 0.5, curve: 'linear' },
          { t: roundTime(Math.min(durationSec, raiseAt + 0.35)), v: 1, curve: 'linear' },
          { t: roundTime(durationSec), v: 1, curve: 'hold' },
        ]);
      }
    }
    return;
  }

  if (isHandoff) {
    // 唱词衔接：A 先退净（终点前 0.4s 归零），B 再从 12% 抬满；
    // 不再从 D-1.2 开始 1.2s 长爬升和 A 混在一起。
    const aStopAt = Math.max(0.3, durationSec - 0.4);
    const fadeStart = Math.max(0.04, aStopAt - 0.6);
    const aPoints: CompiledPoint[] = [];
    for (let i = 0; i <= 8; i += 1) {
      const phase = (i / 8) * (Math.PI / 2);
      const t = roundTime(fadeStart + (aStopAt - fadeStart) * (i / 8));
      aPoints.push({ t, v: Math.round(Math.cos(phase) * 10000) / 10000, curve: 'linear' });
    }
    writeVocalCurve(automations, 'a', [
      { t: 0, v: 1, curve: 'hold' },
      { t: roundTime(fadeStart), v: 1, curve: 'linear' },
      ...aPoints.filter((point) => point.t > fadeStart + 0.001),
      { t: roundTime(durationSec), v: 0, curve: 'hold' },
    ]);
    // 2026-12-11：B 人声在 A 还没退净前保持 0，退净后只留 12%（低于 15%），
    // 最后 0.4s 才抬满；不再和 A 的尾句叠在一起。
    const raiseAt = Math.max(0, durationSec - 0.4);
    writeVocalCurve(automations, 'b', [
      { t: 0, v: 0, curve: 'hold' },
      { t: roundTime(Math.max(0.01, raiseAt - 0.01)), v: 0, curve: 'linear' },
      { t: roundTime(raiseAt), v: 0.12, curve: 'linear' },
      { t: roundTime(durationSec), v: 1, curve: 'linear' },
    ]);
  } else if (long) {
    // 非唱词长过渡：A 人声尽量唱完整，只在窗口最后 0.6s 让位；
    // B 人声从进入起就保持半电平，等 A 让位/B 真正开唱时再抬到 1。
    const aEnd = Number.isFinite(plan.aVocalEndSec)
      ? clamp(plan.aVocalEndSec as number, 0.15, Math.max(0.2, durationSec - 0.1))
      : durationSec;
    // 给 B 的最终进场留出 1.05s：A 先退净，B 再用 0.55s 抬满，避免两句叠唱。
    const handoff = Math.min(durationSec - 1.05, Math.max(0.2, aEnd + 0.2));
    const fadeStart = Math.max(0.04, handoff - 0.6);
    writeVocalCurve(automations, 'a', [
      { t: 0, v: 1, curve: 'hold' },
      { t: roundTime(fadeStart), v: 1, curve: 'linear' },
      { t: roundTime(handoff), v: 0, curve: 'hold' },
      { t: roundTime(durationSec), v: 0, curve: 'hold' },
    ]);
    if (plan.bVocalStartSec === Number.POSITIVE_INFINITY) {
      writeVocalCurve(automations, 'b', [
        { t: 0, v: 0, curve: 'hold' },
        { t: roundTime(durationSec), v: 0, curve: 'hold' },
      ]);
    } else {
      const explicitB = Number.isFinite(plan.bVocalStartSec) ? (plan.bVocalStartSec as number) : 0;
      // 非唱词长过渡：B 还没开唱时不要提前铺一层人声（会和 A 的歌词糊在一起）。
      // 先静音到 B 的第一句，再保持半电平，最后在 A 让位后抬满。
      const bStart = clamp(explicitB, 0.05, Math.max(0.1, durationSec - 0.7));
      const late = Math.max(bStart, durationSec * 0.78);
      const raiseAt = Math.min(durationSec - 0.35, Math.max(late, handoff - 0.2));
      writeVocalCurve(automations, 'b', [
        { t: 0, v: 0, curve: 'hold' },
        { t: roundTime(Math.max(0.03, raiseAt - 0.06)), v: 0, curve: 'linear' },
        { t: roundTime(raiseAt), v: 0, curve: 'linear' },
        { t: roundTime(Math.min(durationSec, raiseAt + 0.35)), v: 1, curve: 'linear' },
        { t: roundTime(durationSec), v: 1, curve: 'hold' },
      ]);
    }
  } else {
    // 短过渡：A 唱到末句后迅速让位；B 从 0 轻进，避免短窗口里两个人都满。
    const handoff = Number.isFinite(plan.aVocalEndSec)
      ? clamp(plan.aVocalEndSec as number, 0.15, Math.max(0.2, durationSec - 0.12))
      : Math.max(0.2, durationSec - 0.65);
    const fadeStart = Math.max(0.04, handoff - 0.6);
    writeVocalCurve(automations, 'a', [
      { t: 0, v: 1, curve: 'hold' },
      { t: roundTime(fadeStart), v: 1, curve: 'linear' },
      { t: roundTime(handoff), v: 0, curve: 'hold' },
      { t: roundTime(durationSec), v: 0, curve: 'hold' },
    ]);
    if (!vocalHandoffExempt(plan)) {
      if (plan.bVocalStartSec === Number.POSITIVE_INFINITY) {
        writeVocalCurve(automations, 'b', [
          { t: 0, v: 0, curve: 'hold' },
          { t: roundTime(durationSec), v: 0, curve: 'hold' },
        ]);
      } else {
        const explicitB = Number.isFinite(plan.bVocalStartSec) ? (plan.bVocalStartSec as number) : handoff + 0.12;
        const bTarget = Math.min(durationSec, Math.max(handoff + 0.12, explicitB));
        writeVocalCurve(automations, 'b', [
          { t: 0, v: 0, curve: 'hold' },
          { t: roundTime(bTarget), v: 0, curve: 'linear' },
          { t: roundTime(Math.min(durationSec, bTarget + 0.35)), v: 1, curve: 'linear' },
          { t: roundTime(durationSec), v: 1, curve: 'hold' },
        ]);
      }
    }
  }
  // 用户 2026-12-11：B 人声在 A 完全让位前不铺 7%/15% 的底，避免两句歌词叠在一起。
  // 统一改成：0 一直保持到 A 的换手点，只留 12%（低于 15%），最后 0.55s 抬满。
  const aVocalEnd = Number.isFinite(plan.aVocalEndSec)
    ? clamp(plan.aVocalEndSec as number, 0.15, Math.max(0.2, durationSec - 0.05))
    : durationSec;
  const noAVocal = Number.isFinite(plan.aVocalEndSec) && (plan.aVocalEndSec as number) <= 0.15;
  const bStartAt = Number.isFinite(plan.bVocalStartSec)
    ? clamp(plan.bVocalStartSec as number, 0.2, Math.max(0.2, durationSec - 1.1))
    : durationSec * 0.5;
  // B 的抬升点跟着 A 的实际让位点走：A 唱到哪，B 就从哪之后接；
  // 不再用固定的 50% 平台把 B 拖到中段（那会把两句歌词叠在一起）。
  const swapAt = noAVocal
    ? Math.min(durationSec - 1.05, Math.max(0.2, bStartAt))
    : Math.min(durationSec - 1.05, Math.max(bStartAt, aVocalEnd + 0.2));
  const holdTo = Math.max(0.2, Math.min(swapAt, durationSec - 1.05));
  // 人声也做交叉：A 用 0.7s 慢淡，B 先垫 12%，在 A 还没归零时就开始接；
  // A 归零时 B 已经到半程，避免尾句结束到下一句进入之间出现抽空。
  if (serialExchange && !isHandoff) {
    const fullAt = Math.max(0.55, durationSec - 0.10);
    const aGone = Math.max(0.3, fullAt - 0.30);
    const fadeStart = Math.max(0.04, aGone - 0.70);
    writeVocalCurve(automations, 'a', [
      { t: 0, v: 1, curve: 'hold' },
      { t: roundTime(fadeStart), v: 1, curve: 'linear' },
      { t: roundTime(aGone), v: 0, curve: 'hold' },
      { t: roundTime(durationSec), v: 0, curve: 'hold' },
    ]);
    if (plan.bVocalStartSec === Number.POSITIVE_INFINITY) {
      writeVocalCurve(automations, 'b', [
        { t: 0, v: 0, curve: 'hold' },
        { t: roundTime(durationSec), v: 0, curve: 'hold' },
      ]);
    } else {
      const bLowStart = Math.max(fadeStart + 0.12, Math.min(bStartAt, aGone - 0.15));
      const bLift = Math.max(bLowStart + 0.05, aGone - 0.15);
      writeVocalCurve(automations, 'b', [
        { t: 0, v: 0, curve: 'hold' },
        { t: roundTime(Math.max(0.01, bLowStart - 0.01)), v: 0, curve: 'linear' },
        { t: roundTime(bLowStart), v: 0.12, curve: 'linear' },
        { t: roundTime(bLift), v: 0.12, curve: 'linear' },
        { t: roundTime(fullAt), v: 1, curve: 'linear' },
        { t: roundTime(durationSec), v: 1, curve: 'hold' },
      ]);
    }
  } else if (!isHandoff) {
    if (plan.bVocalStartSec === Number.POSITIVE_INFINITY) {
      writeVocalCurve(automations, 'b', [
        { t: 0, v: 0, curve: 'hold' },
        { t: roundTime(durationSec), v: 0, curve: 'hold' },
      ]);
    } else {
      const liftAt = Math.min(durationSec - 0.55, holdTo + 0.35);
      const fullAt = Math.min(durationSec, liftAt + 0.55);
      writeVocalCurve(automations, 'b', [
        { t: 0, v: 0, curve: 'hold' },
        { t: roundTime(Math.max(0.01, holdTo - 0.01)), v: 0, curve: 'linear' },
        { t: roundTime(holdTo), v: 0.12, curve: 'linear' },
        { t: roundTime(liftAt), v: 0.12, curve: 'linear' },
        { t: roundTime(fullAt), v: 1, curve: 'linear' },
        { t: roundTime(durationSec), v: 1, curve: 'hold' },
      ]);
    }
  }

  for (const param of ['hp', 'lp'] as const) {
    const value = V3_PARAM_DEFAULT[param];
    const existing = automations.find((a) => a.deck === 'a' && a.stem === 'vocals' && a.param === param);
    const points = [
      { t: 0, v: value, curve: 'hold' as const },
      { t: roundTime(durationSec), v: value, curve: 'hold' as const },
    ];
    if (existing) existing.points = points;
    else {
      automations.push({
        key: `a:vocals:${param}` as AutomationKey,
        deck: 'a',
        stem: 'vocals',
        param,
        points,
      });
    }
  }
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const event = events[i]!;
    if (event.kind === 'stop' && event.deck === 'a' && event.stem === 'vocals') events.splice(i, 1);
  }
}


/** 交换区间混响包络：55% 后起、A/B 每轨交叉点峰值、100% 回 0。
 *  每轨用自己的 aExitPct，所以鼓先交换就先湿，人声最后交换就最后湿。
 *  只重写 reverb send；干声、EQ、宽度、结构全不动。 */
function applyExchangeReverb(
  automations: CompiledAutomation[],
  durationSec: number,
  stemTiming: V3RecipePlan['stemTiming'],
  stemFit: V3RecipePlan['stemFit'],
): void {
  if (!(durationSec > 1)) return;
  for (const deck of ['a', 'b'] as V3DeckId[]) {
    for (const stem of SIX_STEMS) {
      // recipe / lab 已经写了这条轨的混响就尊重它；交换区间包络只补缺省轨。
      if (automations.some((a) => a.deck === deck && a.stem === stem && a.param === 'reverb')) continue;
      const fit = stemFit?.[stem] ?? 0.7;
      const timing = stemTiming?.[stem];
      const enterPct = Math.min(0.55, Math.max(0.04, timing?.enterPct ?? 0.16));
      const endPct = Math.min(0.995, Math.max(enterPct + 0.18, timing?.endPct ?? 0.82));
      const overlap = 0.18 + clamp(timing?.weight ?? 0.55, 0, 1) * 0.14;
      const derivedExit = Math.max(enterPct + 0.02, endPct - overlap);
      const crossPct = Math.min(endPct - 0.02, Math.max(enterPct + 0.02, Math.min(derivedExit, timing?.aExitPct ?? derivedExit)));
      const cross = crossPct * durationSec;
      const done = endPct * durationSec;
      // A 从自己的退出区前 28% 就开始进混响，峰值在 A 退出点；B 从进场后 8% 开始。
      // 两端都留出明显的 attack/decay，而不是只在交换点附近闪一下。
      const start = deck === 'a'
        ? Math.max(durationSec * 0.06, cross - durationSec * 0.28)
        : Math.max(durationSec * 0.06, enterPct * durationSec + durationSec * 0.08);
      const peakAt = Math.min(durationSec * 0.96, Math.max(start + 0.45, cross));
      const decayEnd = Math.min(durationSec, Math.max(peakAt + 0.5, done + durationSec * 0.03));
      const base = stem === 'vocals'
        ? 0.14
        : 0.22 + (1 - fit) * 0.26;
      const peak = clamp(base, 0.05, 0.95);
      const points: CompiledPoint[] = [
        { t: 0, v: 0, curve: 'hold' },
        { t: Number(start.toFixed(3)), v: 0, curve: 'exp' },
        { t: Number(Math.max(start + 0.2, peakAt - durationSec * 0.10).toFixed(3)), v: Number((peak * 0.45).toFixed(4)), curve: 'linear' },
        { t: Number(peakAt.toFixed(3)), v: Number(peak.toFixed(4)), curve: 'linear' },
        { t: Number(decayEnd.toFixed(3)), v: 0, curve: 'exp' },
        { t: Number(durationSec.toFixed(3)), v: 0, curve: 'hold' },
      ];
      automations.push({ key: automationKey({ deck, stem, param: 'reverb', points } as V3Automation), deck, stem, param: 'reverb', points });
    }
  }
}

/** 混响整体提量：用户觉得交换段混响不够大。只动 reverb send，不改干声与结构。 */
function applyReverbLift(automations: CompiledAutomation[], durationSec: number): void {
  if (!(durationSec > 1)) return;
  const factor = 1.4;
  for (const automation of automations) {
    if (automation.param !== 'reverb') continue;
    for (const point of automation.points) {
      point.v = Math.round(Math.min(4, Math.max(0, point.v * factor)) * 10000) / 10000;
    }
  }
}

/** 自适应原型的湿度修正：只抬 B 的 reverb send，不改 recipe 的干湿结构。 */
function applyAdaptiveWet(
  automations: CompiledAutomation[],
  durationSec: number,
  wetAdd: number,
  widthAdd = 0,
): void {
  if (!(wetAdd > 0.004) && Math.abs(widthAdd) <= 0.004) return;
  if (!(durationSec > 1)) return;
  if (wetAdd > 0.004) for (const stem of SIX_STEMS) {
    const existing = automations.find((a) => a.deck === 'b' && a.stem === stem && a.param === 'reverb');
    if (existing) {
      existing.points = existing.points.map((point) => ({ ...point, v: clamp(point.v + wetAdd * 0.6, 0, 1) }));
      continue;
    }
    automations.push({
      key: automationKey({ deck: 'b', stem, param: 'reverb', points: [] } as V3Automation),
      deck: 'b',
      stem,
      param: 'reverb',
      points: [
        { t: 0, v: 0, curve: 'linear' },
        { t: roundTime(durationSec * 0.35), v: wetAdd * 0.35, curve: 'linear' },
        { t: roundTime(durationSec * 0.72), v: wetAdd, curve: 'linear' },
        { t: roundTime(durationSec), v: wetAdd * 0.2, curve: 'linear' },
      ],
    });
  }
  if (Math.abs(widthAdd) > 0.004) {
    const base = 0.92;
    const target = Math.max(0.55, Math.min(1, base + widthAdd));
    const existing = automations.find((a) => a.deck === 'b' && a.param === 'width');
    const points = [
      { t: 0, v: base, curve: 'linear' as const },
      { t: roundTime(durationSec * 0.32), v: target, curve: 'exp' as const },
      { t: roundTime(durationSec * 0.68), v: target, curve: 'linear' as const },
      { t: roundTime(durationSec), v: base, curve: 'exp' as const },
    ];
    if (existing) existing.points = points;
    else {
      automations.push({
        key: 'b:other:width' as AutomationKey,
        deck: 'b',
        stem: 'other',
        param: 'width',
        points,
      });
    }
  }
}

/** 自适应空气感：B 总线高架 7kHz，只在原型给出 airDb 时写入；0 不改变原曲。 */
function applyAdaptiveAir(automations: CompiledAutomation[], durationSec: number, airDb: number): void {
  if (!(airDb > 0.15) || !(durationSec > 1)) return;
  const existing = automations.find((a) => a.deck === 'b' && a.param === 'air');
  const points = [
    { t: 0, v: 0, curve: 'linear' as const },
    { t: roundTime(durationSec * 0.22), v: roundTime(airDb * 0.55), curve: 'linear' as const },
    { t: roundTime(durationSec * 0.62), v: roundTime(airDb), curve: 'linear' as const },
    { t: roundTime(durationSec), v: 0, curve: 'linear' as const },
  ];
  if (existing) existing.points = points;
  else {
    automations.push({
      key: 'b:other:air' as AutomationKey,
      deck: 'b',
      stem: 'other',
      param: 'air',
      points,
    });
  }
}

// 六轨自动过渡要在交还元素之前恢复音色。只检查最后一个点会漏掉 hold 后的瞬间复位。
function settleDailyTone(lanes: CompiledAutomation[], duration: number): number {
  const dryAt = roundTime(duration - Math.min(0.55, duration * 0.09));
  for (const lane of lanes) {
    const param = lane.param;
    const wet = param === 'reverb' || param === 'echo';
    if (lane.deck !== 'b' && !wet) continue;
    if (param === 'gain' || param === 'rate' || !lane.points.length) continue;
    // 房间与延迟还要消化已送入的声音，早于滤波和声场宽度收束。
    const end = wet ? roundTime(dryAt - Math.min(0.45, duration * 0.07)) : dryAt;
    const start = roundTime(end - Math.min(2.2, duration * 0.19));
    const value = interpolatePoints(lane.points, start);
    const target = V3_PARAM_DEFAULT[param];
    const freq = param === 'hp' || param === 'lp';
    lane.points = lane.points.filter(p => p.t < start);
    for (let i = 0; i <= 8; i++) {
      const t = i / 8;
      const k = t * t * (3 - 2 * t);
      const v = freq && value > 0 ? value * (target / value) ** k : value + (target - value) * k;
      lane.points.push({ t: roundTime(start + t * (end - start)), v: roundValue(v), curve: 'linear' });
    }
    lane.points.push({ t: roundTime(duration), v: target, curve: 'hold' });
  }
  return dryAt;
}

/**
 * 编译计划：合并同键自动化、夹值、排序事件、裁到 durationSec。
 * 输入不会被修改；重复调用结果稳定。
 */
export function compilePlan(plan: V3RecipePlan): CompiledPlan {
  const normalized = normalizePlan(plan);
  const durationSec = Math.max(0, finite(normalized.durationSec, 0));

  const entries: Array<{ automation: CompiledAutomation; points: Map<number, CompiledPoint> }> = [];
  const byKey = new Map<string, (typeof entries)[number]>();
  for (const raw of normalized.automations) {
    const key = automationKey(raw);
    let entry = byKey.get(key);
    if (!entry) {
      entry = {
        automation: {
          key: key as AutomationKey,
          deck: raw.deck,
          stem: raw.stem,
          param: raw.param,
          points: [],
        },
        points: new Map(),
      };
      byKey.set(key, entry);
      entries.push(entry);
    }
    for (const point of raw.points) {
      const t = roundTime(clamp(finite(point.t, 0), 0, durationSec));
      entry.points.set(t, {
        t,
        v: clampParamValue(raw.param, point.v),
        curve: curveOf(point.curve),
      });
    }
  }

  const automations: CompiledAutomation[] = [];
  for (const entry of entries) {
    if (entry.points.size === 0) continue;
    entry.automation.points = [...entry.points.values()].sort((a, b) => a.t - b.t);
    automations.push(entry.automation);
  }

  const longExchange = isLongExchangePlan(normalized.bars, durationSec);
  // 2026-12-11：逐轨错峰不能再被「是否长交换」的四小节门槛挡掉。
  // 7.5s 的四小节过渡同样要按每根轨自己的 aExit→aGone→bFull 串行接力；
  // 否则 recipe 的等功率曲线会让六轨一起抬头，B 在 A 退净前就混进来。
  const serialExchange = longExchange || (durationSec >= 6 && Boolean(normalized.stemTiming));
  if (serialExchange) applyLongExchangeBaseline(automations, durationSec, normalized.bars, normalized.lab, normalized.tailHandoffStartSec, normalized.stemFit, normalized.stemTiming, normalized.adaptive, normalized.id);
  if (normalized.stemFit) applyStemFitGains(automations, normalized.stemFit, durationSec);
  // 歌词衔接的 7.5s 短过渡也走串行接力，A 的滤波保护必须同样生效：
  // 否则 recipe 的 A lp/hp 会在前段把正在播放的歌削薄，听感像整段低频被压平。
  if (serialExchange) protectCurrentSongSpectral(automations, durationSec, normalized.stemTiming);
  applyHighFrequencyLift(automations, durationSec, normalized.lab?.highLiftStartPct);
  applyTimbreCross(automations, durationSec, normalized.stemTiming, longExchange);
  if (normalized.stemTiming) {
    applyExchangeReverb(automations, durationSec, normalized.stemTiming, normalized.stemFit);
  }
  applyAdaptiveWet(
    automations,
    durationSec,
    normalized.adaptive?.wetAdd ?? 0,
    normalized.adaptive?.widthAdd ?? 0,
  );
  applyAdaptiveAir(automations, durationSec, normalized.adaptive?.airDb ?? 0);
  applyReverbLift(automations, durationSec);
  applyLabMix(automations, normalized.lab);

  const events: CompiledEvent[] = [];
  let order = 0;
  for (const event of normalized.events) {
    if (event.kind === 'slice') events.push(sliceOf(event, durationSec, order));
    else if (event.kind === 'synth') events.push(synthOf(event, durationSec, order));
    else events.push(stopOf(event, durationSec, order));
    order += 1;
  }
  events.sort((a, b) => a.at - b.at || eventPriority(a) - eventPriority(b) || a.order - b.order);
  if (longExchange) {
    for (let i = events.length - 1; i >= 0; i -= 1) {
      const event = events[i]!;
      if (isIgnoredLongStop(event, durationSec)) events.splice(i, 1);
    }
  }

  if (longExchange) {
    for (let i = events.length - 1; i >= 0; i -= 1) {
      const event = events[i]!;
      if (event.kind === 'stop' && event.deck === 'a' && event.stem === 'drums') events.splice(i, 1);
    }
  }
  enforceVocalHandoff(normalized, automations, durationSec);
  // 人声串行只接管带逐轨 timing 的计划；没有 timing 的长计划保留原来的
  // A 唱满、B 首句接近的边界逻辑，避免为了等 A 把人声拖到整段末尾。
  protectCurrentVocal(normalized, automations, events, durationSec, serialExchange && Boolean(normalized.stemTiming));
  balanceExchange(normalized, automations, durationSec);
  applyTailUnfade(automations, normalized.aUnfade, durationSec);
  applyLabLanes(automations, normalized.lab, durationSec, Boolean(normalized.vocalHandoffLocked));
  const dryAtSec = (normalized.exchange || normalized.id.startsWith('blend-')) && durationSec >= 0.6
    ? settleDailyTone(automations, durationSec) : undefined;
  enforceTailCleanup(automations, events, durationSec, normalized.bVocalStartSec);

  return {
    id: normalized.id,
    ...(dryAtSec !== undefined ? { dryAtSec } : {}),
    family: normalized.family,
    bars: normalized.bars,
    durationSec,
    automations,
    events,
    intent: normalized.intent,
    signature: [...normalized.signature],
    ...(normalized.aVocalEndSec !== undefined ? { aVocalEndSec: normalized.aVocalEndSec } : {}),
    ...(normalized.bVocalStartSec !== undefined ? { bVocalStartSec: normalized.bVocalStartSec } : {}),
  };
}


/**
 * 过渡收尾：所有 B 轨在 duration 前回到中性，A 轨在 duration 前归零。
 *
 * 手法只负责“过程”，不负责“结束后的状态”。之前很多 recipe 的最后一个点停在
 * lp=2k / hp=300 / reverb=0.2，B 元素支路接回来时会短暂听到残留滤波或混响；
 * 切片/合成器在 duration 附近起播还会越过结束点继续响。这里统一做尾部收敛：
 * - 只改最后 250–650ms，不破坏中段手法；
 * - B 的 gain 回 1、滤波/声像/送出/宽度/空气感/rate 回默认；
 * - B vocals 在没有唱词时保持 0（由 protectCurrentVocal 决定），不强行抬成 1；
 * - A 的 gain 回 0（有 stop 事件则跳过，stop 已经能静音）；
 * - 事件尾巴裁到 duration 内，避免 transition 完成后还有切片/impact 在响。
 */
const B_TAIL_PARAMS: V3Param[] = ['gain', 'hp', 'lp', 'pan', 'echo', 'reverb', 'width', 'air', 'rate'];

function enforceTailCleanup(
  automations: CompiledAutomation[],
  events: CompiledEvent[],
  durationSec: number,
  bVocalStartSec: number | undefined,
): void {
  if (!(durationSec > 0.2)) return;
  const tail = Math.min(0.65, Math.max(0.25, durationSec * 0.035));
  const start = Math.max(0, durationSec - tail);
  const hasBVocals = Number.isFinite(bVocalStartSec) && (bVocalStartSec as number) >= 0;
  const stopCovered = new Set<string>();
  for (const event of events) {
    if (event.kind !== 'stop') continue;
    if (event.at <= durationSec + 1e-3) stopCovered.add(event.stem ?? '*');
  }

  for (const automation of automations) {
    const last = automation.points[automation.points.length - 1];
    if (!last) continue;
    if (automation.deck === 'a') {
      // A 的滤波/低切是出曲手法，不能在最后一刻抬回默认值（那会把低频还回来）；
      // 只保证 A 的 gain 归零，滤波由 stop/自然结束处理。
      if (automation.param !== 'gain') continue;
      if (last.v <= 0.001 || stopCovered.has(automation.stem) || stopCovered.has('*')) continue;
      const v0 = roundValue(sampleCurve(automation.points, start, last.v));
      automation.points = automation.points.filter((point) => point.t < start - 1e-6);
      automation.points.push({ t: roundTime(start), v: v0, curve: 'linear' });
      automation.points.push({ t: roundTime(durationSec), v: 0, curve: 'linear' });
      continue;
    }
    if (automation.deck !== 'b') continue;
    if (!B_TAIL_PARAMS.includes(automation.param)) continue;
    if (automation.param === 'gain' && automation.stem === 'vocals' && !hasBVocals) continue;
    const target = automation.param === 'gain' ? 1 : V3_PARAM_DEFAULT[automation.param];
    if (Math.abs(last.v - target) <= 1e-4) continue;
    const v0 = roundValue(sampleCurve(automation.points, start, target));
    automation.points = automation.points.filter((point) => point.t < start - 1e-6);
    automation.points.push({ t: roundTime(start), v: v0, curve: 'linear' });
    automation.points.push({ t: roundTime(durationSec), v: target, curve: 'linear' });
  }

  for (let i = events.length - 1; i >= 0; i -= 1) {
    const event = events[i]!;
    if (event.kind === 'stop') {
      if (event.at > durationSec) events.splice(i, 1);
      continue;
    }
    if (event.at >= durationSec - 0.01) {
      events.splice(i, 1);
      continue;
    }
    const maxTail = Math.max(0.01, durationSec - event.at - 0.01);
    if (event.duration > maxTail) event.duration = roundTime(maxTail);
  }
}

function roundValue(v: number): number {
  return Math.round(v * 1_000_000) / 1_000_000;
}

/** 计划里某条自动化的起始值（没有首点时用参数缺省值）。 */
export function automationStartValue(automation: CompiledAutomation): number {
  return automation.points[0]?.v ?? V3_PARAM_DEFAULT[automation.param];
}

/** 计划里所有自动化/事件的最大结束时间（用于校验「在 durationSec 内结束」）。 */
export function planContentEndSec(plan: CompiledPlan): number {
  let end = 0;
  for (const automation of plan.automations) {
    const last = automation.points[automation.points.length - 1];
    if (last) end = Math.max(end, last.t);
  }
  for (const event of plan.events) {
    const tail = event.kind === 'synth' || event.kind === 'slice' ? event.duration : 0;
    end = Math.max(end, event.at + tail);
  }
  return end;
}

/** 供执行器判断某条自动化是否属于本 deck。 */
export function automationForDeck(automation: CompiledAutomation, deck: V3DeckId): boolean {
  return automation.deck === deck;
}

/** 一条 V3Slice 的 ctx 起止时间（rate 影响实际占用时长）。 */
export function sliceCtxWindow(slice: CompiledSlice, startCtxTime: number): { atCtx: number; endCtx: number } {
  const atCtx = timeToCtx(slice.at, startCtxTime);
  const rate = Number.isFinite(slice.rate) && slice.rate ? clamp(slice.rate, 0.05, 2) : 1;
  return { atCtx, endCtx: atCtx + slice.duration / rate };
}

/** 仅供 HUD / 诊断：计划摘要（不参与排程）。 */
export function summarizePlan(plan: CompiledPlan): string {
  const stems = new Set<string>();
  for (const automation of plan.automations) stems.add(automation.stem);
  return `${plan.id} (${plan.family}) ${plan.bars} bars / ${plan.durationSec.toFixed(2)}s, ` +
    `${plan.automations.length} autos, ${plan.events.length} events, stems=${[...stems].join(',')}`;
}
