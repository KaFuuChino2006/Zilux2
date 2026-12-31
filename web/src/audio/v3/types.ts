/**
 * V3 六轨过渡：公共类型与冻结契约。
 *
 * 这一层只描述「计划」，不碰 AudioNode。计划是纯数据，离线渲染、单元测试与
 * 实时执行共用同一份输入，避免「测试跑一套、播放跑另一套」。
 *
 * 时间约定：所有 t / at 都是相对过渡起点的秒数，范围 [0, durationSec]。
 * 值约定：gain 0..1，hp/lp Hz，pan -1..1，echo/reverb 0..1，width 0..1，rate 0.05..2。
 */

import type { MixFeatures } from './mixFeatures';
import type { VocalThreadResult } from './vocalThread';

export const SIX_STEMS = ['drums', 'bass', 'other', 'vocals', 'guitar', 'piano'] as const;

export type SixStem = (typeof SIX_STEMS)[number];
export type V3DeckId = 'a' | 'b';

export const STEM_LABELS: Record<SixStem, string> = {
  drums: '鼓',
  bass: '贝斯',
  other: '其他',
  vocals: '人声',
  guitar: '吉他',
  piano: '钢琴',
};

export type V3Param = 'gain' | 'hp' | 'lp' | 'pan' | 'echo' | 'reverb' | 'width' | 'air' | 'rate';

export interface V3Point {
  /** 相对过渡起点（秒） */
  t: number;
  v: number;
  /** 到下一个点的插值方式；缺省 linear。exp 只在 v>0 时有意义。 */
  curve?: 'linear' | 'exp' | 'hold';
}

export interface V3Automation {
  deck: V3DeckId;
  /** '*' 表示该 deck 的六轨一起（宽高/速率这类总线参数用）。 */
  stem: SixStem | '*';
  param: V3Param;
  points: V3Point[];
}

export interface V3Slice {
  kind: 'slice';
  /** true 时绕过 lane.gain（但仍受 hp/lp/pan 影响），用于在 B 的 bed 压低时偷听 B 的素材。 */
  postGain?: boolean;
  deck: V3DeckId;
  stem: SixStem;
  /** 相对过渡起点的触发时刻 */
  at: number;
  /** 相对该 deck「过渡起点」的偏移（秒，0 = 过渡起点）；运行时再加窗口缓冲偏移。 */
  offset: number;
  /** 持续时长（秒，缓冲时间） */
  duration: number;
  gain?: number;
  rate?: number;
  reverse?: boolean;
  loop?: boolean;
  pan?: number;
}

export type V3SynthVoice = 'noise-riser' | 'impact' | 'sub-drop' | 'vinyl' | 'static' | 'click' | 'sweep';

export interface V3Synth {
  kind: 'synth';
  at: number;
  duration: number;
  voice: V3SynthVoice;
  gain?: number;
  fromHz?: number;
  toHz?: number;
  pan?: number;
}

export interface V3Stop {
  kind: 'stop';
  deck: V3DeckId;
  /** 缺省表示六轨一起停 */
  stem?: SixStem;
  at: number;
}

export type V3Event = V3Slice | V3Synth | V3Stop;


/** 逐轨换手时序：按两首歌该轨的实际内容计算，不套固定表。enterPct/endPct 为窗口比例。 */
export interface V3StemTiming {
  enterPct: number;
  aExitPct: number;
  endPct: number;
  weight: number;
  /** 时间 warp 指数：>1 前段更慢、换手更靠后；由 fit/weight 计算。 */
  beta?: number;
  /** A 退出时的高通目标 Hz；只在本轨退出段生效，补偿 B 低频占位。 */
  aExitHp?: number;
}

export interface V3RecipePlan {
  id: string;
  family: V3Family;
  /** 计划占用的小节数；选型时用于过滤窗口放不下的手法。 */
  bars: number;
  durationSec: number;
  /** V3 过渡期间 B 的播放速率（= A/B BPM 比）；1 = 不变速。 */
  tempoRate?: number;
  /** 速度与节拍层级的可解释决策。 */
  tempoPolicy?: { relation: string; rate: number; locked: boolean; reasonCodes: string[]; policyVersion: string };
  /** 唱词衔接：默认以 B 首句为终点，前句也能完整保留时可选第二、三句。 */
  handoff?: boolean;
  /** 用户开启歌词衔接时，B 人声 gain 由 handoff 曲线独占，开发者台 lane 不得覆盖。 */
  vocalHandoffLocked?: boolean;
  /** 仅歌词衔接模式，候选与实际选中的换句均由预取阶段生成。 */
  phraseCues?: import('./vocalMatch').PhraseCues;
  vocalMatch?: import('./vocalMatch').VocalMatch;
  /** 多句声学匹配的完整可解释结果。vocalMatch 是给旧人声曲线执行器的兼容投影。 */
  vocalThread?: VocalThreadResult;
  /** B 的弱前奏整体抬升（dB）：只在前 1–2s 生效，随后回到 1。 */
  introLiftDb?: number;
  /** A/B 母带响度差补偿（dB）：B 轻则前段抬 B，65% 前回到 1。 */
  matchDb?: number;
  matchCapDb?: number;
  introLiftHoldSec?: number;
  stemIntroLiftDb?: number;
  stemIntroLiftHoldSec?: number;
  automations: V3Automation[];
  events: V3Event[];
  /** 给 HUD 与验收看的一句话解释 */
  intent: string;
  /** ≥3 个可区分特征；选型去重与两两距离都用它 */
  signature: string[];
  /** 宿主 activity 算出的 A 人声结束点（相对过渡起点，秒）；缺失 = 不启用真实换手 */
  aVocalEndSec?: number;
  /** 宿主 activity 算出的 B 首句起点（相对过渡起点，秒）；Infinity = B 全程无人声 */
  bVocalStartSec?: number;
  /** 运行时六轨音色匹配度（0..1）：低 = 必须靠混响/重叠掩盖，不能硬换。 */
  stemFit?: Partial<Record<SixStem, number>>;
  stemTiming?: Partial<Record<SixStem, V3StemTiming>>;
  /** A/B 共用计划时间。活动度用于找字头，线性 RMS 用于跨曲、跨乐器比较伴奏。 */
  stemActivity?: Partial<Record<SixStem, { a: number[]; b: number[]; rmsA?: number[]; rmsB?: number[] }>>;
  /** 实际播放窗口的运动、低频形态和相干特征。缺省时保留旧计划行为。 */
  mixFeatures?: MixFeatures;
  /** 自动决定的每层动作，只用于诊断与验收。 */
  layerTrace?: Array<{ stem: SixStem; mode: string; reason: string; from: number; to: number }>;
  /** V2 同款的尾段渐隐补偿点（文件毫秒 liftDb）；V3 强渐隐用 trim，中弱渐隐用它补回。 */
  aUnfade?: Array<{ ms: number; liftDb: number }>;
  /** 母带强渐隐段起点（相对过渡起点秒）。有值时 A 保持满到窗口末，再快速让位，避免提前削歌。 */
  tailHandoffStartSec?: number;
  /** 日常混音的逐轨交接条件。调性差只限制重叠，不改变音高。 */
  exchange?: { looseBeat: boolean; clash: boolean; beatSec: number; bBeatSec?: number; bOriginSec?: number; bDownbeatSec?: number; earlyLyric?: boolean };
  /** 显式效果的移调值，自动混音始终为 0。 */
  pitchShift?: number;
  /** 自适应原型分类结果：只修正逐轨时间/湿度，不改变 recipe 身份。 */
  adaptive?: import('./adaptive').AdaptiveParams;
  /** 开发者过渡台的手动覆盖；只在过渡开始前生效，由 lab 页面写入。 */
  lab?: V3LabOverrides;
}

/** 开发者台可调的宏观参数；全部是百分比 0..1（reverb/echo 是倍率 0..2）。 */
export interface V3LabOverrides {
  aHoldPct?: number;
  aGonePct?: number;
  bEntryLevel?: number;
  bFullPct?: number;
  highLiftStartPct?: number;
  reverbScale?: number;
  echoScale?: number;
  /** 主交换曲线的形状；只影响 A 收尾和 B 接管两段。 */
  curve?: 'linear' | 'exp';
  /** 12 轨逐轨覆盖：A/B 各六轨；只覆盖用户点名的字段，其余保留手法原样。 */
  lanes?: V3LabLanes;
}

/** 单轨的手动覆盖。时间/时长都是过渡窗口的比例 0..1；音色/空间是绝对值。 */
export interface V3LaneOverride {
  /** A：开始退出；B：开始进入。 */
  enterPct?: number;
  /** A：保持电平；B：入场电平。 */
  level?: number;
  /** A：退出淡变时长；B：接管淡变时长（窗口比例）。 */
  fadePct?: number;
  hp?: number;
  lp?: number;
  pan?: number;
  echo?: number;
  reverb?: number;
}

export type V3LabLanes = Partial<Record<V3DeckId, Partial<Record<SixStem, V3LaneOverride>>>>;

export type V3Family = 'structural' | 'rhythmic' | 'spectral' | 'space' | 'voice';

export type V3Style =
  | 'house'
  | 'techno'
  | 'hiphop'
  | 'trap'
  | 'dnb'
  | 'pop'
  | 'rock'
  | 'ambient'
  | 'funk'
  | 'latin'
  | 'cinematic';

export type V3BpmRelation = 'same' | 'half' | 'double' | 'close' | 'far';

export interface V3DeckView {
  id: V3DeckId;
  /** 该 deck 可用缓冲长度（秒） */
  durationSec: number;
  bpm: number;
  /** 0..11，-1 未知 */
  key: number;
  /** 0..1 */
  energy: number;
  /** 0..1 人声密度 */
  vocalDensity: number;
  style: V3Style;
  /** 提供给 recipe 的本地时间基准；V3 固定为 0（0 = 过渡起点），运行时负责映射到缓冲偏移。 */
  startOffsetSec: number;
}

export interface V3BuildContext {
  a: V3DeckView;
  b: V3DeckView;
  /** 过渡总时长（秒），= bars * barSec */
  durationSec: number;
  bars: number;
  barSec: number;
  beatSec: number;
  beatsPerBar: number;
  style: V3Style;
  bpmRelation: V3BpmRelation;
  /** 半音差；未知为 0 */
  keyShift: number;
  /** 确定性种子，用于同一对曲目稳定选型 */
  seed: number;
}

export interface V3Recipe {
  id: string;
  name: string;
  family: V3Family;
  blurb: string;
  styles: readonly V3Style[];
  bpm: readonly V3BpmRelation[];
  /** 能量区间（0..1），越界仍可用但打分低 */
  energy: readonly [number, number];
  /** 人声密度区间 */
  vocal: readonly [number, number];
  /** 建议小节数，第一个为首选 */
  bars: readonly number[];
  /** 至少 3 个特征 */
  signature: readonly string[];
  /** 日常融合池：true 才会被自动选型/开发者台默认列出；实验/创意手法不标。 */
  daily?: boolean;
  build(ctx: V3BuildContext): V3RecipePlan;
}

export interface SixStemSpan {
  startSec: number;
  durationSec: number;
  stems: Record<SixStem, AudioBuffer>;
}

/** 计划里所有按键分组的工具类型（执行器用）。 */
export type AutomationKey = `${V3DeckId}:${SixStem | '*'}:${V3Param}`;

export function automationKey(a: V3Automation): AutomationKey {
  return `${a.deck}:${a.stem}:${a.param}`;
}

export function clamp(value: number, lo: number, hi: number): number {
  return value < lo ? lo : value > hi ? hi : value;
}

/** 把计划裁到 durationSec，并丢掉空自动化；执行器与验收共用。 */
export function normalizePlan(plan: V3RecipePlan): V3RecipePlan {
  const duration = Math.max(0, plan.durationSec);
  const automations: V3Automation[] = [];
  for (const auto of plan.automations) {
    const points = auto.points
      .filter((p) => Number.isFinite(p.t) && Number.isFinite(p.v))
      .map((p) => ({ ...p, t: clamp(p.t, 0, duration) }))
      .sort((x, y) => x.t - y.t);
    if (points.length === 0) continue;
    automations.push({ ...auto, points });
  }
  const events = plan.events
    .filter((e) => Number.isFinite(e.at) && e.at >= 0 && e.at <= duration + 0.5)
    .sort((x, y) => x.at - y.at);
  return { ...plan, automations, events };
}
