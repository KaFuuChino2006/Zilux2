/**
 * V3 自适应过渡的原型分类器。
 *
 * 这里不做“选一条 recipe”的黑盒分类，而是输出一组**连续参数**：
 * 进入提前量、A 退出比例、β 偏移、湿度、空气感、宽度。
 * 具体落到哪条 daily recipe 仍由 selectRecipe 决定；分类器只修正
 * longExchangeBaseline 的逐轨时间曲线，避免 8 条 daily 最后都长成同一条线。
 *
 * 设计来自 Apple Smart Transitions 的 24 风格分组与我们的六轨优势：
 * - Apple 是每首歌一条总线，所以它必须整条抽干/滤波；
 * - 我们有六轨，可以用“逐轨时间差”代替整条效果，尽量不改变原曲。
 */

export type AdaptivePrototypeId =
  | 'continuous'
  | 'drum-handoff'
  | 'bass-swap'
  | 'vocal-window'
  | 'drop-lift'
  | 'breakdown-bridge'
  | 'reverb-tail'
  | 'double-time';


/** BPM 差超过 ~10%（非整倍/整半）时，长 V3 硬叠会明显跑拍；交给标准短过渡。 */
export function shouldFallbackWideBpm(bpmA: number, bpmB: number): boolean {
  if (!(bpmA > 0) || !(bpmB > 0)) return false;
  const lg = Math.abs(Math.log2(bpmB / bpmA));
  const oct = Math.abs(lg - Math.round(lg));
  return lg > 0.12 && oct > 0.08;
}

export interface AdaptiveContext {
  /** B 的 BPM / A 的 BPM（已按半/倍速归一）。 */
  bpmRatio: number;
  /** B 相对 A 的半音差，正值=B 更高。 */
  keyShift: number;
  /** B 的 LUFS - A 的 LUFS。 */
  energyDeltaDb: number;
  /** A/B 的人声活动密度 0..1。 */
  vocalA: number;
  vocalB: number;
  /** 六轨音色匹配均值 0..1。 */
  fitMean: number;
  /** A/B 的瞬态密度 0..1。 */
  transientA: number;
  transientB: number;
  /** A/B 的高频/低频倾斜 dB。 */
  tiltA: number;
  tiltB: number;
  /** 是否是歌词衔接（B 首句=过渡终点）。 */
  handoff: boolean;
  /** 可用窗口秒数。 */
  roomSec: number;
  /** A 侧实际小节秒数；用于把 Apple 的 bars 换算成真实窗口。 */
  barSec?: number;
  /** 宿主风格主标签（punk/rock/.../instrumental）；用于 Apple 24 风格先验。 */
  styleTag?: string;
  /** 由 BPM/energy/vocal 反推的粗曲风（hiphop/house/techno/dnb/pop/ambient）。 */
  genre?: string;
  /** 当前选中的 daily 手法 id；用于把手法意图叠加到自适应先验。 */
  recipeId?: string;
}

export interface AdaptiveParams {
  prototype: AdaptivePrototypeId;
  confidence: number;
  /** 逐轨 enterPct 的乘数（0.7..1.3）。 */
  enterScale: number;
  /** 逐轨 aExitPct 的乘数（0.85..1.15）。 */
  exitScale: number;
  /** 叠加到 β 上的偏移（-0.25..0.35）。 */
  betaAdd: number;
  /** 追加到 B 混响送出的湿度（0..0.45）。 */
  wetAdd: number;
  /** 预留：B 高频 shelf 的 dB（0..6）。 */
  airDb: number;
  /** 预留：宽度偏移（-0.15..0.15）。 */
  widthAdd: number;
  /** 命中的 Apple TransitionStyles id（0..44，不连续）；仅用于可视化/日志。 */
  appleStyle?: number;
  /** 该 Apple 风格建议的整数小节档位。 */
  appleBars?: number;
  /** 逐轨 enter/exit 偏移（窗口比例），由原型加权得到。 */
  stemBias?: Partial<Record<'drums'|'bass'|'other'|'vocals'|'guitar'|'piano', { enter: number; exit: number }>>;
  /** 8 个原型的权重，按 id 排序，便于开发者台/日志展示。 */
  weights: Record<AdaptivePrototypeId, number>;
}

interface Prototype {
  id: AdaptivePrototypeId;
  params: Omit<AdaptiveParams, 'prototype' | 'confidence' | 'weights'>;
  score: (ctx: AdaptiveContext) => number;
}

const clamp01 = (value: number): number => Math.min(1, Math.max(0, value));
const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value));
const normTempo = (ratio: number): number => clamp01(1 - Math.abs(ratio - 1) * 2.2);

const PROTOTYPES: Prototype[] = [
  {
    id: 'continuous',
    params: { enterScale: 1, exitScale: 1, betaAdd: 0, wetAdd: 0.04, airDb: 1, widthAdd: 0, stemBias: {} },
    score: (c) => 0.8 + normTempo(c.bpmRatio) * 0.55 + c.fitMean * 0.45 - c.vocalA * 0.2,
  },
  {
    id: 'drum-handoff',
    params: { enterScale: 0.9, exitScale: 1.02, betaAdd: -0.08, wetAdd: 0.03, airDb: 2.5, widthAdd: 0.02 , stemBias: { drums: { enter: -0.14, exit: -0.06 }, bass: { enter: 0.08, exit: 0.03 } } },
    score: (c) => 0.35 + c.transientB * 0.85 + (1 - c.fitMean) * 0.35 + normTempo(c.bpmRatio) * 0.3,
  },
  {
    id: 'bass-swap',
    params: { enterScale: 1.12, exitScale: 1.06, betaAdd: 0.14, wetAdd: 0.02, airDb: 0, widthAdd: 0 , stemBias: { bass: { enter: 0.14, exit: 0.05 }, drums: { enter: 0.03, exit: 0 } } },
    score: (c) => 0.3 + (1 - c.fitMean) * 0.7 + (1 - c.vocalA) * 0.25 + (1 - normTempo(c.bpmRatio)) * 0.2,
  },
  {
    id: 'vocal-window',
    params: { enterScale: 1.16, exitScale: 1.08, betaAdd: 0.18, wetAdd: 0.1, airDb: 0, widthAdd: 0 , stemBias: { vocals: { enter: 0.13, exit: 0.04 } } },
    score: (c) => 0.2 + ((c.vocalA + c.vocalB) / 2) * 1.4 + (c.handoff ? 0.7 : 0),
  },
  {
    id: 'drop-lift',
    params: { enterScale: 0.86, exitScale: 0.96, betaAdd: -0.18, wetAdd: 0.1, airDb: 4, widthAdd: 0.04 , stemBias: { drums: { enter: -0.10, exit: -0.06 }, other: { enter: -0.05, exit: -0.03 } } },
    score: (c) => 0.25 + clamp01((c.energyDeltaDb + 6) / 12) * 0.9 + c.transientB * 0.3,
  },
  {
    id: 'breakdown-bridge',
    params: { enterScale: 1.08, exitScale: 1.12, betaAdd: 0.22, wetAdd: 0.3, airDb: 1.5, widthAdd: -0.03 , stemBias: { other: { enter: 0.05, exit: 0.02 }, guitar: { enter: 0.06, exit: 0.03 } } },
    score: (c) => 0.2 + clamp01((6 - c.energyDeltaDb) / 14) * 0.8 + (1 - c.vocalA) * 0.25,
  },
  {
    id: 'reverb-tail',
    params: { enterScale: 1.04, exitScale: 1.1, betaAdd: 0.16, wetAdd: 0.42, airDb: 0.5, widthAdd: -0.05 , stemBias: { other: { enter: 0.02, exit: 0.03 }, guitar: { enter: 0.03, exit: 0.03 } } },
    score: (c) => 0.15 + (1 - c.transientB) * 0.75 + clamp01((6 - c.energyDeltaDb) / 14) * 0.35,
  },
  {
    id: 'double-time',
    params: { enterScale: 0.78, exitScale: 0.94, betaAdd: -0.2, wetAdd: 0.06, airDb: 3, widthAdd: 0.02 , stemBias: { drums: { enter: -0.05, exit: -0.03 }, bass: { enter: -0.04, exit: -0.02 } } },
    score: (c) => 0.05 + (1 - normTempo(c.bpmRatio)) * 1.4 + (Math.abs(c.bpmRatio - 2) < 0.05 ? 0.3 : 0),
  },
];

const RECIPE_PROTOTYPE: Record<string, AdaptivePrototypeId> = {
  'blend-smooth': 'continuous',
  'blend-drum-first': 'drum-handoff',
  'blend-bass-last': 'bass-swap',
  'blend-vocal-window': 'vocal-window',
  'blend-gentle-lowpass': 'drop-lift',
  'blend-reverb-bridge': 'reverb-tail',
  'blend-reverb-tail': 'reverb-tail',
  'blend-stagger': 'continuous',
};

export interface AppleStyleRef {
  id: number;
  name: string;
  prototype: AdaptivePrototypeId;
  bars: number;
  group: 'gain' | 'speed' | 'filter' | 'space' | 'remix';
}

/** Apple TransitionStyles 24 条 → V3 8 原型。只借骨架，不复制其整曲抽干。 */
export const APPLE_STYLES: readonly AppleStyleRef[] = [
  { id: 0, name: 'Gapless', prototype: 'continuous', bars: 2, group: 'gain' },
  { id: 1, name: 'constant-power cross-fade', prototype: 'continuous', bars: 4, group: 'gain' },
  { id: 2, name: 'constant-power long out short in', prototype: 'continuous', bars: 8, group: 'gain' },
  { id: 22, name: 'splice', prototype: 'drum-handoff', bars: 2, group: 'gain' },
  { id: 3, name: 'overlap', prototype: 'continuous', bars: 8, group: 'gain' },
  { id: 33, name: 'overlap + Reverb', prototype: 'reverb-tail', bars: 8, group: 'space' },
  { id: 4, name: 'Ease-in Ring-out', prototype: 'continuous', bars: 10, group: 'gain' },
  { id: 44, name: 'Ease-in Ring-out + Reverb', prototype: 'reverb-tail', bars: 10, group: 'space' },
  { id: 5, name: 'BM short filter high to low', prototype: 'drop-lift', bars: 2, group: 'filter' },
  { id: 6, name: 'beat-matched long out short in', prototype: 'double-time', bars: 8, group: 'speed' },
  { id: 7, name: 'beat-matched dynamic fade-in', prototype: 'double-time', bars: 10, group: 'speed' },
  { id: 8, name: 'BM filter high to low', prototype: 'drop-lift', bars: 8, group: 'filter' },
  { id: 9, name: 'BM filter expansion', prototype: 'breakdown-bridge', bars: 8, group: 'filter' },
  { id: 10, name: 'BM filter long out short in + delay', prototype: 'breakdown-bridge', bars: 10, group: 'filter' },
  { id: 11, name: 'BM filter long out short in + reverb', prototype: 'reverb-tail', bars: 10, group: 'space' },
  { id: 12, name: 'BM long filter high to low', prototype: 'drop-lift', bars: 16, group: 'filter' },
  { id: 13, name: 'BM filter soft + reverb', prototype: 'breakdown-bridge', bars: 10, group: 'space' },
  { id: 14, name: 'No vocal clash', prototype: 'vocal-window', bars: 10, group: 'filter' },
  { id: 15, name: 'Hiphop delay out', prototype: 'reverb-tail', bars: 4, group: 'space' },
  { id: 16, name: 'Pop delay out', prototype: 'reverb-tail', bars: 4, group: 'space' },
  { id: 17, name: 'Dance repeater', prototype: 'drum-handoff', bars: 16, group: 'remix' },
  { id: 18, name: 'Hiphop looping', prototype: 'drum-handoff', bars: 4, group: 'remix' },
  { id: 19, name: 'Dance any key', prototype: 'bass-swap', bars: 8, group: 'remix' },
  { id: 20, name: 'Pop reverb', prototype: 'reverb-tail', bars: 4, group: 'space' },
];

const APPLE_BY_STYLE: Record<string, number[]> = {
  punk: [8, 10, 11], rock: [8, 10, 11], metal: [8, 12, 10],
  electronic: [8, 9, 12, 19], hiphop: [15, 18, 1], pop: [16, 20, 1],
  ballad: [2, 4, 44], acoustic: [2, 4, 33], ambient: [13, 20, 44],
  instrumental: [5, 9, 14],
  house: [8, 10, 12, 19], techno: [8, 9, 12, 6], dnb: [6, 7, 17],
  trap: [15, 18, 19], funk: [17, 19, 1], latin: [17, 19, 1],
  cinematic: [13, 20, 44], rnb: [16, 20, 3], jazz: [2, 4, 33],
  folk: [1, 2, 33], classical: [2, 4, 44],
};

function styleSeed(text: string): number {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return Math.abs(hash);
}

/** 按风格标签 + BPM 关系挑一条 Apple 风格作为先验；不是硬模板，只给原型 +0.28 分。 */
export function appleStyleFor(styleTag: string | undefined, bpmRatio: number, handoff: boolean, roomSec?: number, barSec = 1.95): AppleStyleRef {
  const ids = APPLE_BY_STYLE[styleTag ?? ''] ?? [1, 3, 4];
  const ratio = Number.isFinite(bpmRatio) && bpmRatio > 0 ? bpmRatio : 1;
  let pool = ids;
  if (Number.isFinite(roomSec) && (roomSec ?? 0) >= 4 && barSec > 0) {
    const styles = pool
      .map((id) => APPLE_STYLES.find((s) => s.id === id))
      .filter((s): s is AppleStyleRef => Boolean(s));
    const fits = styles.filter((s) => s.bars * barSec <= (roomSec ?? 0) * 1.06);
    if (fits.length > 0) pool = fits.map((s) => s.id);
    else if (styles.length > 0) {
      // 没有整档放得下时，至少选最小 bars 的候选，别让 10/16 小节压进 7 小节窗口。
      const minBars = Math.min(...styles.map((s) => s.bars));
      pool = styles.filter((s) => s.bars === minBars).map((s) => s.id);
    }
  }
  if (ratio < 0.85 || ratio > 1.18) {
    // 倍速/半速：优先 beat-matched / dance，而不是纯等功率。
    pool = ids.filter((id) => [6, 7, 17, 18, 19, 22].includes(id));
    if (pool.length === 0) pool = [6, 7, 19];
  }
  if (handoff) {
    const vocal = pool.filter((id) => [14, 2, 3, 4, 10, 13].includes(id));
    if (vocal.length > 0) pool = vocal;
  }
  const id = pool[(styleSeed(styleTag ?? 'default') + Math.round(ratio * 100)) % pool.length] ?? pool[0] ?? 1;
  return APPLE_STYLES.find((style) => style.id === id) ?? APPLE_STYLES[1]!;
}

/**
 * 原型得分 → softmax → 参数凸组合。
 * 温度随 fit 下降而升高：两首歌越不像，越不押单一原型，而是混合出更保守的参数。
 */
export function classifyAdaptive(ctx: AdaptiveContext): AdaptiveParams {
  const apple = appleStyleFor(ctx.genre ?? ctx.styleTag, ctx.bpmRatio, ctx.handoff, ctx.roomSec, ctx.barSec);
  const recipeBias = ctx.recipeId ? RECIPE_PROTOTYPE[ctx.recipeId] : undefined;
  const scores = PROTOTYPES.map((p) => p.score(ctx) + (p.id === apple.prototype ? 0.28 : 0) + (p.id === recipeBias ? 2.0 : 0));
  const temperature = 0.55 + 0.65 * (1 - clamp01(ctx.fitMean));
  const max = Math.max(...scores);
  const exps = scores.map((score) => Math.exp((score - max) / temperature));
  const sum = exps.reduce((acc, value) => acc + value, 0) || 1;
  const weights = Object.fromEntries(
    PROTOTYPES.map((p, index) => [p.id, Math.round((exps[index] / sum) * 10000) / 10000]),
  ) as Record<AdaptivePrototypeId, number>;

  let enterScale = 0;
  let exitScale = 0;
  let betaAdd = 0;
  let wetAdd = 0;
  let airDb = 0;
  let widthAdd = 0;
  const stemBias: NonNullable<AdaptiveParams['stemBias']> = {};
  PROTOTYPES.forEach((p, index) => {
    const w = exps[index] / sum;
    enterScale += p.params.enterScale * w;
    exitScale += p.params.exitScale * w;
    betaAdd += p.params.betaAdd * w;
    wetAdd += p.params.wetAdd * w;
    airDb += p.params.airDb * w;
    widthAdd += p.params.widthAdd * w;
    if (p.params.stemBias) {
      for (const [stem, bias] of Object.entries(p.params.stemBias)) {
        const key = stem as keyof NonNullable<AdaptiveParams['stemBias']>;
        const current = stemBias[key] ?? { enter: 0, exit: 0 };
        stemBias[key] = {
          enter: current.enter + bias.enter * w,
          exit: current.exit + bias.exit * w,
        };
      }
    }
  });

  let best: AdaptivePrototypeId = 'continuous';
  let bestWeight = 0;
  for (const p of PROTOTYPES) {
    if (weights[p.id] > bestWeight) {
      bestWeight = weights[p.id];
      best = p.id;
    }
  }

  const bestProto = PROTOTYPES.find((p) => p.id === best);
  const finalBias = bestProto?.params.stemBias ?? stemBias;
  return {
    prototype: best,
    confidence: Math.round(bestWeight * 1000) / 1000,
    enterScale: Math.round(clamp(enterScale, 0.7, 1.3) * 1000) / 1000,
    exitScale: Math.round(clamp(exitScale, 0.85, 1.15) * 1000) / 1000,
    betaAdd: Math.round(clamp(betaAdd, -0.25, 0.35) * 1000) / 1000,
    wetAdd: Math.round(clamp(wetAdd, 0, 0.45) * 1000) / 1000,
    airDb: Math.round(clamp(airDb, 0, 6) * 1000) / 1000,
    widthAdd: Math.round(clamp(widthAdd, -0.15, 0.15) * 1000) / 1000,
    appleStyle: apple.id,
    appleBars: apple.bars,
    stemBias: finalBias,
    weights,
  };
}

/**
 * 窗口档位：2/4/8/10/16 小节。Apple 的固定档位证明「整数小节」比任意秒数更稳；
 * 这里只负责在 room 内选最大可用档，具体起点仍由 crossfadeDeck 的强拍吸附决定。
 * 唱词衔接最多 8 小节：再长会把 B 首句推得太远，短前奏根本铺不满。
 */
/**
 * 用真实六轨 fit 修正分类器参数：prepare 时分类器只有占位 fitMean=0.7，
 * span 解码后才知道两首歌到底像不像。这里不改原型/权重，只把「不确定」翻译成
 * 更湿、更软、更窄的过渡；两首越像则收一点混响、让曲线更直接。
 */
export function refineAdaptiveForFit(params: AdaptiveParams, fitMean: number): AdaptiveParams {
  if (!Number.isFinite(fitMean)) return params;
  const fit = Math.max(0, Math.min(1, fitMean));
  const gap = 0.72 - fit;
  return {
    ...params,
    confidence: Math.round(Math.max(0.05, Math.min(0.98, params.confidence * (0.9 + fit * 0.2))) * 1000) / 1000,
    wetAdd: Math.round(Math.max(0, Math.min(0.45, params.wetAdd + gap * 0.32)) * 1000) / 1000,
    widthAdd: Math.round(Math.max(-0.15, Math.min(0.15, params.widthAdd - gap * 0.08)) * 1000) / 1000,
    betaAdd: Math.round(Math.max(-0.25, Math.min(0.35, params.betaAdd + gap * 0.18)) * 1000) / 1000,
  };
}

/** Apple 先验只允许把窗口加长到放得下的档位；唱词衔接固定 8 小节，不把长过渡压短。 */
export function mergeAppleWindowBars(baseBars: number, appleBars: number, handoff: boolean): number {
  if (handoff) return 8;
  // 用户 2026-12-09：过渡窗口过长（16 小节/30s）。V3 默认最多 8 小节，
  // Apple 的 10/16 小节只保留在离线研究里，不再进入产品。
  return Math.min(8, Math.max(baseBars, Math.min(8, appleBars)));
}

export function chooseWindowBars(roomSec: number, barSec: number, handoff = false): number {
  if (!Number.isFinite(roomSec) || !Number.isFinite(barSec) || roomSec <= 0 || barSec <= 0) return 2;
  const maxBars = Math.floor(roomSec / barSec + 1e-6);
  const options = handoff ? [2, 4, 8] : [2, 4, 8];
  let chosen = 2;
  for (const bars of options) {
    if (bars <= maxBars) chosen = bars;
  }
  return chosen;
}

/** 从 BeatAnalysis 的 activity 粗算 0..1 密度；没有数据时给 0。 */
export function activityDensity(values: ArrayLike<number> | null | undefined, from = 0, to = 1): number {
  if (!values || values.length === 0) return 0;
  const start = Math.max(0, Math.min(values.length - 1, Math.floor(from * values.length)));
  const end = Math.max(start + 1, Math.min(values.length, Math.ceil(to * values.length)));
  let sum = 0;
  let count = 0;
  for (let i = start; i < end; i += 1) {
    const v = Number(values[i]);
    if (Number.isFinite(v)) {
      sum += Math.min(1, Math.max(0, v));
      count += 1;
    }
  }
  return count > 0 ? Math.round((sum / count) * 1000) / 1000 : 0;
}
