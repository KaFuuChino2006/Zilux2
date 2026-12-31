/**
 * V3 选型器：曲风 + BPM 关系 + 能量 + 人声密度 + 调性 → 一条手法。
 *
 * 纯函数，不读 localStorage/DOM。输入里所有分析字段都可能缺：缺就按中性值算，
 * 永远返回一条可用手法（最差也有一条 low-risk 的）。
 */

import type { BeatAnalysis } from '../../online/analysis';
import { inferGenre, vocalDensity } from '../../core/automix/genreProfile';
import type { StyleProfile } from '../../core/automix/styleProfile';
import {
  clamp,
  type V3BpmRelation,
  type V3BuildContext,
  type V3DeckView,
  type V3Family,
  type V3Recipe,
  type V3Style,
} from './types';
import { keyShiftOf } from './recipes/helpers';

export interface V3TrackSignals {
  bpm: number;
  key: number;
  energy: number;
  vocalDensity: number;
  /** 实际衔接片段的活动度。缺测和已测静音要分开。 */
  drums?: number;
  bass?: number;
  /** 曲风关键词（来自 title/genre 元数据），可为空 */
  genreHint?: string;
  /** 该 deck 可用于过渡的缓冲长度（秒） */
  durationSec: number;
  style?: StyleProfile | null;
}

export interface V3SelectionInput {
  a: V3TrackSignals;
  b: V3TrackSignals;
  /** 过渡起点在 A 里的位置（秒，相对曲目） */
  aStartSec: number;
  /** B 的接歌点（秒，相对曲目） */
  bStartSec: number;
  /** 可用过渡窗口（秒），缺省 30 */
  maxDurationSec?: number;
  /** 长过渡时要求手法本身能铺满窗口的下限；短过渡传 0。 */
  minDurationSec?: number;
  /** 唱词衔接：强制手法铺满这个时长（不再被 bars*barSec 截短）。 */
  forcedDurationSec?: number;
  looseBeat?: boolean;
  handoff?: boolean;
  /** 同一对曲目的最近选择，用于去重 */
  recentIds?: readonly string[];
  recentFamilies?: readonly string[];
  /** 手动指定；空表示自动 */
  pinnedId?: string | null;
  seed?: number;
}

export interface V3SelectionResult {
  recipe: V3Recipe;
  style: V3Style;
  bpmRelation: V3BpmRelation;
  score: number;
  reasons: string[];
  context: V3BuildContext;
}

/** 曲风→手法族亲和：只影响排序，不改变手法本身。 */
const STYLE_FAMILY_AFFINITY: Record<V3Style, Partial<Record<V3Family, number>>> = {
  house: { structural: 1.2, rhythmic: 0.35, voice: 0.2 },
  techno: { spectral: 1.6, rhythmic: 0.9, structural: 0.1 },
  hiphop: { rhythmic: 1.6, structural: 0.4, voice: 0.3 },
  trap: { rhythmic: 1.6, structural: 0.5, spectral: 0.4 },
  dnb: { rhythmic: 1.6, spectral: 0.7, space: 0.3 },
  pop: { structural: 0.9, voice: 1.0, space: 0.5 },
  rock: { structural: 1.4, rhythmic: 0.4, voice: 0.2 },
  ambient: { space: 1.6, spectral: 0.8, voice: 0.3 },
  funk: { rhythmic: 1.6, voice: 0.5, structural: 0.3 },
  latin: { rhythmic: 1.8, structural: 0.4, voice: 0.4 },
  cinematic: { space: 1.5, structural: 0.5, rhythmic: 0.3 },
};

/** BPM 关系→手法族亲和：同速走结构、近速走频段/人声、倍半速走节奏、远速走空间。 */
const BPM_FAMILY_AFFINITY: Record<V3BpmRelation, Partial<Record<V3Family, number>>> = {
  same: { structural: 0.6, voice: 0.3 },
  close: { spectral: 1.45, voice: 0.8, structural: 0.1 },
  half: { rhythmic: 2.0, structural: 0.3 },
  double: { rhythmic: 2.0, spectral: 0.3 },
  far: { space: 2.0, spectral: 0.5 },
};

const STYLE_KEYWORDS: Array<[V3Style, RegExp]> = [
  ['trap', /trap|drill|phonk|808/i],
  ['dnb', /drum\s*(and|&|n)\s*bass|dnb|jungle|liquid/i],
  ['techno', /techno|minimal|acid|industrial/i],
  ['house', /house|deep\s*house|tech\s*house|garage/i],
  ['hiphop', /hip[\s-]*hop|rap|boom\s*bap|lo[\s-]*fi/i],
  ['funk', /funk|disco|boogie/i],
  ['latin', /latin|reggaeton|salsa|bossa|afro/i],
  ['cinematic', /cinematic|soundtrack|score|orchestra|epic/i],
  ['ambient', /ambient|chill|downtempo|drone/i],
  ['rock', /rock|metal|punk|grunge|guitar/i],
  ['pop', /pop|dance|vocal/i],
];

/** 曲风判定：元数据关键词优先，其次宿主风格画像，最后 BPM/能量/人声启发式。 */
export function classifyStyle(signal: V3TrackSignals, bpm: number, energy: number, vocal: number): V3Style {
  const hint = `${signal.genreHint ?? ''}`;
  if (hint) {
    for (const [style, pattern] of STYLE_KEYWORDS) {
      if (pattern.test(hint)) return style;
    }
  }
  const primary = signal.style?.primary;
  if (primary === 'rock' || primary === 'metal' || primary === 'punk') return 'rock';
  if (primary === 'ambient') return 'ambient';
  if (primary === 'ballad' || primary === 'acoustic') return 'pop';
  if (primary === 'hiphop') return bpm >= 126 && energy >= 0.5 ? 'trap' : 'hiphop';
  if (primary === 'electronic') return bpm >= 132 ? 'techno' : 'house';

  const guess = inferGenre({
    bpm,
    energy,
    activity: { vocal: vocal > 0 ? Array.from({ length: 16 }, () => vocal) : [] },
  } as BeatAnalysis);
  if (guess === 'hiphop') return bpm >= 126 && energy >= 0.5 ? 'trap' : 'hiphop';
  if (guess === 'ambient') return 'ambient';
  if (guess === 'dnb') return 'dnb';
  if (guess === 'techno') return 'techno';
  if (guess === 'house') return 'house';
  if (bpm >= 150) return 'dnb';
  if (bpm >= 132) return 'techno';
  if (bpm >= 118) return 'house';
  if (energy >= 0.62) return 'rock';
  return 'pop';
}

/** BPM 关系：先吸收半/倍速，再判断接近程度。 */
export function bpmRelation(aBpm: number, bBpm: number): V3BpmRelation {
  const a = aBpm > 0 ? aBpm : 120;
  const b = bBpm > 0 ? bBpm : 120;
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 'far';
  const ratio = b / a;
  const near = (x: number, width: number): boolean => Math.abs(x - 1) <= width;
  if (near(ratio, 0.03)) return 'same';
  if (near(ratio / 2, 0.035)) return 'double';
  if (near(ratio * 2, 0.035)) return 'half';
  if (near(ratio, 0.12)) return 'close';
  return 'far';
}

/** 两首歌的拍长关系（用于给 B 的 section 判断；不属于 UI 文案）。 */
export function beatRatio(aBpm: number, bBpm: number): number {
  const a = aBpm > 0 ? aBpm : 120;
  const b = bBpm > 0 ? bBpm : 120;
  return clamp(a / b, 0.25, 4);
}

function hashSeed(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function deterministicJitter(seed: number, id: string): number {
  const h = hashSeed(`${seed}:${id}`);
  return (h % 1000) / 1000;
}

function fit(value: number, lo: number, hi: number): number {
  if (value < lo) return 1 - clamp((lo - value) / Math.max(0.05, lo), 0, 1);
  if (value > hi) return 1 - clamp((value - hi) / Math.max(0.05, 1 - hi), 0, 1);
  return 1;
}

function sectionFit(recipe: V3Recipe, energy: number): number {
  const [lo, hi] = recipe.energy;
  return fit(energy, lo, hi);
}

// 日常池的八条手法都能处理所有曲风。选型主要看这次要接的尾奏和前奏。
function dailyScore(id: string, input: V3SelectionInput, aligned: boolean, compatible: boolean): number {
  const { a, b } = input;
  const drums = b.drums ?? 0.3;
  const bass = b.bass ?? 0.3;
  const vocal = Math.max(a.vocalDensity, b.vocalDensity);
  switch (id) {
    case 'blend-drum-first': return aligned ? 2.2 * drums - bass : -2;
    case 'blend-bass-last': return 1.4 * (a.bass ?? 0.3) + 0.5 * drums - bass;
    case 'blend-reverb-bridge': return 0.8 - drums + (aligned ? 0 : 0.45);
    case 'blend-reverb-tail': return 0.55 + (compatible ? 0 : 0.55) + (a.energy - b.energy);
    case 'blend-vocal-window': return input.handoff ? 1.9 : 1.55 * vocal;
    case 'blend-gentle-lowpass': return 0.5 + (b.energy - a.energy) + (compatible ? 0 : 0.25);
    case 'blend-stagger': return aligned && compatible ? 0.5 + Math.min(drums, bass) : -0.5;
    default: return compatible ? 0.85 - 0.4 * drums : 0;
  }
}

/**
 * 长窗口优先：同一手法支持多档小节数时，选窗口内放得下的**最大**档。
 *
 * 之前取 `fitBars[0]`（最小档），8 小节的交换窗口永远被压成 4 小节，
 * 听感就是「V3 只有 3–7 秒」。长窗口必须真的用满，短手法才保留短档。
 */
export function barsFor(recipe: V3Recipe, maxDurationSec: number, barSec: number): number {
  // 允许 3% 的压缩：8 小节常常只比窗口长 0.1–0.3s，压 0.8% 听不出来，
  // 却能避免掉进 4 小节短档、让整段过渡突然短一半。
  const fitBars = recipe.bars.filter((b) => b * barSec <= maxDurationSec * 1.03 + 0.001);
  return fitBars.length > 0 ? Math.max(...fitBars) : 0;
}

/** 核心：给每条手法打分，硬过滤掉放不下的。 */
export function selectRecipe(recipes: readonly V3Recipe[], input: V3SelectionInput): V3SelectionResult {
  const aBpm = Number.isFinite(input.a.bpm) && input.a.bpm > 0 ? input.a.bpm : 120;
  const bBpm = Number.isFinite(input.b.bpm) && input.b.bpm > 0 ? input.b.bpm : 120;
  const aEnergy = clamp(input.a.energy ?? 0.5, 0, 1);
  const bEnergy = clamp(input.b.energy ?? 0.5, 0, 1);
  const energy = (aEnergy + bEnergy) / 2;
  const aVocal = clamp(input.a.vocalDensity ?? 0.35, 0, 1);
  const bVocal = clamp(input.b.vocalDensity ?? 0.35, 0, 1);
  const vocal = (aVocal + bVocal) / 2;
  const styleA = classifyStyle(input.a, aBpm, aEnergy, aVocal);
  const styleB = classifyStyle(input.b, bBpm, bEnergy, bVocal);
  const style = styleA === styleB ? styleA : energy >= 0.5 ? styleA : styleB;
  const relation = bpmRelation(aBpm, bBpm);
  const barSec = (60 / aBpm) * 4;
  const maxDurationSec = Math.max(1.2, input.maxDurationSec ?? Math.min(32, barSec * 8));
  const seed = (input.seed ?? hashSeed(`${input.a.genreHint ?? ''}:${aBpm}:${input.b.genreHint ?? ''}:${bBpm}`)) >>> 0;
  const aStartSec = Math.max(0, input.aStartSec);
  const bStartSec = Math.max(0, input.bStartSec);
  const aRemaining = Math.max(0, input.a.durationSec - aStartSec);
  const aAvailable = Math.max(0, aRemaining - 1);
  const bAvailable = Math.max(0, input.b.durationSec - bStartSec - 1);
  const duration = Math.min(maxDurationSec, aAvailable, bAvailable);
  // 日常池没有切片或循环，能直接按实际窗口伸缩。A 的终点由播放器提前裁好，
  // 再扣一秒会把正好 8 小节的尾奏误判为只够 4 小节，短前奏甚至一律选首项。
  const dailyDuration = Math.min(maxDurationSec, aRemaining, bAvailable);
  const recent = new Set(input.recentIds ?? []);
  const recentFamilies = new Set(input.recentFamilies ?? []);
  const keyShift = keyShiftOf(input.a.key, input.b.key);
  const compatible = input.a.key >= 0 && input.b.key >= 0 && [0, 5].includes(Math.abs(keyShift));
  const aligned = input.looseBeat === undefined ? relation === 'same' : !input.looseBeat;
  const minDuration = Math.max(0, input.minDurationSec ?? 0);

  let best: { recipe: V3Recipe; score: number; bars: number; reasons: string[] } | null = null;
  for (const recipe of recipes) {
    const bars = recipe.daily
      ? clamp(Math.round((input.forcedDurationSec ?? dailyDuration) / barSec), 1, Math.max(...recipe.bars))
      : barsFor(recipe, duration, barSec);
    if (bars <= 0) continue;
    // 长交换要求手法本身能铺满窗口；短切型不靠基线硬拖。
    if (!recipe.daily && minDuration > 0 && bars * barSec < minDuration * 0.9) continue;
    if (input.pinnedId && recipe.id !== input.pinnedId) continue;
    const reasons: string[] = [];
    let score = 0;
    const styleMatch = recipe.styles.includes(style);
    if (styleMatch) {
      score += 3;
      reasons.push(`曲风 ${style}`);
    } else if (recipe.styles.some((s) => (style === 'trap' && s === 'hiphop') || (style === 'hiphop' && s === 'trap'))) {
      score += 2.2;
      reasons.push(`曲风近邻 ${style}→${recipe.styles[0]}`);
    } else {
      score -= 1.2;
    }
    const bpmMatch = recipe.bpm.includes(relation);
    if (bpmMatch) {
      score += 2;
      reasons.push(`BPM ${relation}`);
    } else if (relation === 'same' || relation === 'close') {
      score -= 0.4;
    } else {
      score -= 1.5;
    }
    score += 1.5 * sectionFit(recipe, energy);
    score += 1 * fit(vocal, recipe.vocal[0], recipe.vocal[1]);
    if (keyShift === 0 && input.a.key >= 0 && input.b.key >= 0) {
      score += 0.6;
      reasons.push('同调');
    } else if (Math.abs(keyShift) === 5 || Math.abs(keyShift) === 7) {
      score += 0.5;
      reasons.push('近关系调');
    } else if (Math.abs(keyShift) === 1 || Math.abs(keyShift) === 2) {
      score -= 0.5;
      reasons.push('调性冲突');
    }
    const affinity = (STYLE_FAMILY_AFFINITY[style][recipe.family] ?? 0)
      + (BPM_FAMILY_AFFINITY[relation][recipe.family] ?? 0);
    if (recipe.daily) {
      score += 0.2 * affinity + dailyScore(recipe.id, input, aligned, compatible);
    } else score += affinity;
    if (recent.has(recipe.id)) score -= 2.5;
    if (recentFamilies.has(recipe.family)) score -= 0.8;
    score += 0.5 * deterministicJitter(seed, recipe.id);
    if (!best || score > best.score) best = { recipe, score, bars, reasons };
  }

  // 极端情况：所有手法都放不下（窗口太短），选一条 bars 最小、结构最简单的。
  if (!best) {
    const fallback = [...recipes].sort((x, y) => x.bars[0] - y.bars[0])[0] ?? recipes[0];
    if (!fallback) throw new Error('V3 recipe 注册表为空');
    best = { recipe: fallback, score: -99, bars: Math.max(1, Math.min(...fallback.bars)), reasons: ['兜底'] };
  }

  const bars = best.bars;
  const durationSec = Math.max(0.5, input.forcedDurationSec ?? (best.recipe.daily ? dailyDuration : Math.min(duration, bars * barSec)));
  // 手法时钟必须落在真实窗口内：窗口被压缩时 context.barSec 不能仍是 A 的整小节。
  const ctxBarSec = durationSec / Math.max(1, bars);
  const ctxBeatSec = ctxBarSec / 4;
  const a: V3DeckView = {
    id: 'a',
    durationSec: Math.max(0.1, input.a.durationSec),
    bpm: aBpm,
    key: input.a.key,
    energy: aEnergy,
    vocalDensity: aVocal,
    style: styleA,
    startOffsetSec: 0,
  };
  const b: V3DeckView = {
    id: 'b',
    durationSec: Math.max(0.1, input.b.durationSec),
    bpm: bBpm,
    key: input.b.key,
    energy: bEnergy,
    vocalDensity: bVocal,
    style: styleB,
    startOffsetSec: 0,
  };
  const context: V3BuildContext = {
    a,
    b,
    durationSec,
    bars,
    barSec: ctxBarSec,
    beatSec: ctxBeatSec,
    beatsPerBar: 4,
    style,
    bpmRelation: relation,
    keyShift,
    seed,
  };
  return {
    recipe: best.recipe,
    style,
    bpmRelation: relation,
    score: Math.round(best.score * 100) / 100,
    reasons: best.reasons,
    context,
  };
}

/** 从 BeatAnalysis 提取选型信号；缺失字段按中性值。 */
export function signalsFromAnalysis(
  analysis: BeatAnalysis | null | undefined,
  opts: { durationSec: number; genreHint?: string; style?: StyleProfile | null; window?: { start: number; seconds: number } },
): V3TrackSignals {
  const bpm = analysis && Number.isFinite(analysis.bpm) && analysis.bpm > 0 ? analysis.bpm : 120;
  const mean = (values?: number[]) => {
    if (!opts.window || !values?.length) return undefined;
    const hop = (analysis?.activity?.hopMs || 250) / 1000;
    const lo = Math.max(0, Math.floor(opts.window.start / hop));
    const hi = Math.ceil((opts.window.start + opts.window.seconds) / hop);
    const frames = values.slice(lo, hi).filter(Number.isFinite);
    return frames.length ? clamp(frames.reduce((sum, v) => sum + v, 0) / frames.length, 0, 1) : undefined;
  };
  return {
    bpm,
    key: analysis && Number.isFinite(analysis.key ?? NaN) ? (analysis.key ?? -1) : -1,
    energy: analysis && Number.isFinite(analysis.energy ?? NaN) ? clamp(analysis.energy ?? 0.5, 0, 1) : 0.5,
    vocalDensity: mean(analysis?.activity?.vocal) ?? (analysis ? vocalDensity(analysis) : 0.35),
    drums: mean(analysis?.activity?.drum),
    bass: mean(analysis?.activity?.bass),
    genreHint: opts.genreHint,
    durationSec: Math.max(1, opts.durationSec),
    style: opts.style ?? null,
  };
}
