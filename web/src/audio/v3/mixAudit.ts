/**
 * V3 过渡的只读规划审计与成片 PCM 测量。
 *
 * 本模块不依赖 DOM / Web Audio，不修改传入计划或音频，也不参与正式播放路径。
 * 规划审计按 deck.ts 的实际执行规则解释曲线（包括未写 gain 时的 A:1→0、B:0→1 兜底）。
 * PCM 测量默认使用 20 ms hop、60 ms Hann 窗和四段频谱能量，能看见相位抵消与尾部残留。
 */

import { interpolatePoints, V3_PARAM_DEFAULT, V3_PARAM_RANGE } from './plan';
import type { CompiledEvent, CompiledPlan, CompiledPoint, V3Curve } from './plan';
import { SIX_STEMS } from './types';
import type { SixStem, V3DeckId, V3Param } from './types';

export const MIX_AUDIT_HOP_SEC = 0.02;
export const MIX_AUDIT_WINDOW_SEC = 0.06;
export const MIX_AUDIT_SILENCE_THRESHOLD = 0.05;
export const MIX_AUDIT_CLIPPING_THRESHOLD = 1;
export const MIX_AUDIT_DB_FLOOR = -120;

export const FUNCTIONAL_LAYERS = ['pulse', 'low', 'harmony', 'vocals'] as const;
export type FunctionalLayer = (typeof FUNCTIONAL_LAYERS)[number];

/** 六轨在规划审计中的主要功能归属；低频段本身由 PCM 测量单独核查。 */
export const STEM_TO_FUNCTIONAL_LAYER: Record<SixStem, FunctionalLayer> = {
  drums: 'pulse',
  bass: 'low',
  other: 'harmony',
  guitar: 'harmony',
  piano: 'harmony',
  vocals: 'vocals',
};

export const FUNCTIONAL_LAYER_STEMS: Record<FunctionalLayer, readonly SixStem[]> = {
  pulse: ['drums'],
  low: ['bass'],
  harmony: ['other', 'guitar', 'piano'],
  vocals: ['vocals'],
};

export const AUDIO_BAND_NAMES = ['low', 'lowMid', 'highMid', 'high'] as const;
export type AudioBandName = (typeof AUDIO_BAND_NAMES)[number];
export type AudioBandEdges = Record<AudioBandName, readonly [number, number]>;

/** 低频 / 中低 / 中高 / 高频；边界可逐次覆盖，频谱测量与播放器默认值无关。 */
export const DEFAULT_AUDIO_BAND_EDGES: AudioBandEdges = {
  low: [20, 150],
  lowMid: [150, 600],
  highMid: [600, 3000],
  high: [3000, 20000],
};

/** 功能层在 PCM 上默认观察的频段。和声跨乐器，取中低与中高之和；人声取中高与高频。 */
export type PcmMetric = 'full' | AudioBandName | readonly AudioBandName[];
export const DEFAULT_LAYER_PCM_METRICS: Record<FunctionalLayer, PcmMetric> = {
  pulse: 'full',
  low: 'low',
  harmony: ['lowMid', 'highMid'],
  vocals: ['highMid', 'high'],
};

export type AuditIntervalKind =
  | 'silence'
  | 'shortfall'
  | 'unintentional-gap'
  | 'intentional-pause'
  | 'unavailable-content'
  | 'vocal-overlap'
  | 'low-overlap';

export interface AuditInterval {
  kind: AuditIntervalKind;
  startSec: number;
  endSec: number;
  durationSec: number;
  reason?: string;
}

/**
 * 每帧（或一段时间）的审计标签。
 * - `t` 命中最近一帧（半帧以内），或与 `endSec` 组成 `[t, endSec)` 区间。
 * - `expectedSupport`：规划审计中是该帧应达到的归一化支撑；PCM 中数值 >0 表示该层应持续存在，
 *   数值同时作为相对于两侧稳定支撑的幅度比例（0..1）。
 * - `intentionalPause` 只豁免明确点名的功能层，不会把整段音频当成有意停顿。
 * - `available` / `availableStems` 为 false 时，可用于发现“输入本来没有、计划却生成内容”的事件。
 */
export interface MixAuditFrameLabel {
  t: number;
  endSec?: number;
  expectedSupport?: Partial<Record<FunctionalLayer, number>>;
  expectedStemSupport?: Partial<Record<SixStem, number>>;
  intentionalPause?: readonly FunctionalLayer[];
  intentionalStemPause?: readonly SixStem[];
  available?: Partial<Record<FunctionalLayer, boolean>>;
  availableStems?: Partial<Record<SixStem, boolean>>;
  allowVocalOverlap?: boolean;
  reason?: string;
}

interface ResolvedFrameLabel {
  expectedSupport: Partial<Record<FunctionalLayer, number>>;
  expectedStemSupport: Partial<Record<SixStem, number>>;
  intentionalPause: Set<FunctionalLayer>;
  intentionalStemPause: Set<SixStem>;
  available: Partial<Record<FunctionalLayer, boolean>>;
  availableStems: Partial<Record<SixStem, boolean>>;
  allowVocalOverlap: boolean;
  reasons: string[];
}

// ── 公共小工具 ─────────────────────────────────────────────────────────────

const EPS = 1e-9;
const LAYER_SET = new Set<string>(FUNCTIONAL_LAYERS);
const STEM_SET = new Set<string>(SIX_STEMS);
const DECK_SET = new Set<string>(['a', 'b']);
const PARAM_SET = new Set<string>(Object.keys(V3_PARAM_RANGE));
const CURVE_SET = new Set<string>(['linear', 'exp', 'hold']);

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isDeck(value: unknown): value is V3DeckId {
  return typeof value === 'string' && DECK_SET.has(value);
}

function isSixStem(value: unknown): value is SixStem {
  return typeof value === 'string' && STEM_SET.has(value);
}

function isParam(value: unknown): value is V3Param {
  return typeof value === 'string' && PARAM_SET.has(value);
}

function isFunctionalLayer(value: unknown): value is FunctionalLayer {
  return typeof value === 'string' && LAYER_SET.has(value);
}

function clamp(value: number, lo: number, hi: number): number {
  return value < lo ? lo : value > hi ? hi : value;
}

function normalizeZero(value: number): number {
  return value === 0 ? 0 : value;
}

function linearToDb(value: number, floorDb = MIX_AUDIT_DB_FLOOR): number {
  if (!Number.isFinite(value) || value <= 0) return floorDb;
  return normalizeZero(clamp(20 * Math.log10(value), floorDb, 120));
}

function energyToDb(energy: number, floorDb = MIX_AUDIT_DB_FLOOR): number {
  if (!Number.isFinite(energy) || energy <= 0) return floorDb;
  return normalizeZero(clamp(10 * Math.log10(energy), floorDb, 120));
}

function energyRatioToDb(actual: number, reference: number, floorDb = MIX_AUDIT_DB_FLOOR): number | null {
  if (!Number.isFinite(reference) || reference <= 0) return null;
  const floorEnergy = Math.pow(10, floorDb / 10);
  return normalizeZero(clamp(10 * Math.log10(Math.max(actual, floorEnergy) / reference), floorDb, 120));
}

function median(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const pos = clamp(p, 0, 1) * (sorted.length - 1);
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return sorted[lo]!;
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (pos - lo);
}

function uniqueStrings(values: readonly string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const value of values) {
    if (!value || seen.has(value)) continue;
    seen.add(value);
    out.push(value);
  }
  return out;
}

function mergeAvailability<T extends string>(
  target: Partial<Record<T, boolean>>,
  key: T,
  value: boolean,
): void {
  const current = target[key];
  target[key] = current === undefined ? value : current && value;
}

function matchLabelAt(label: MixAuditFrameLabel, t: number, toleranceSec: number): boolean {
  if (!Number.isFinite(label.t)) return false;
  if (isFiniteNumber(label.endSec) && label.endSec > label.t) {
    return t >= label.t - toleranceSec && t < label.endSec - 1e-9;
  }
  return Math.abs(t - label.t) <= toleranceSec;
}

function resolveLabelAt(
  t: number,
  labels: readonly MixAuditFrameLabel[] | undefined,
  hopSec: number,
): ResolvedFrameLabel {
  const out: ResolvedFrameLabel = {
    expectedSupport: {},
    expectedStemSupport: {},
    intentionalPause: new Set<FunctionalLayer>(),
    intentionalStemPause: new Set<SixStem>(),
    available: {},
    availableStems: {},
    allowVocalOverlap: false,
    reasons: [],
  };
  if (!labels || labels.length === 0) return out;
  const toleranceSec = Math.max(1e-7, hopSec * 0.25);

  for (const label of labels) {
    if (!label || !matchLabelAt(label, t, toleranceSec)) continue;
    if (label.expectedSupport) {
      for (const layer of FUNCTIONAL_LAYERS) {
        const value = label.expectedSupport[layer];
        if (!isFiniteNumber(value) || value <= 0) continue;
        out.expectedSupport[layer] = Math.max(out.expectedSupport[layer] ?? 0, value);
      }
    }
    if (label.expectedStemSupport) {
      for (const stem of SIX_STEMS) {
        const value = label.expectedStemSupport[stem];
        if (!isFiniteNumber(value) || value <= 0) continue;
        out.expectedStemSupport[stem] = Math.max(out.expectedStemSupport[stem] ?? 0, value);
      }
    }
    if (label.intentionalPause) {
      for (const layer of label.intentionalPause) {
        if (isFunctionalLayer(layer)) out.intentionalPause.add(layer);
      }
    }
    if (label.intentionalStemPause) {
      for (const stem of label.intentionalStemPause) {
        if (isSixStem(stem)) out.intentionalStemPause.add(stem);
      }
    }
    if (label.available) {
      for (const layer of FUNCTIONAL_LAYERS) {
        const value = label.available[layer];
        if (typeof value === 'boolean') mergeAvailability(out.available, layer, value);
      }
    }
    if (label.availableStems) {
      for (const stem of SIX_STEMS) {
        const value = label.availableStems[stem];
        if (typeof value === 'boolean') mergeAvailability(out.availableStems, stem, value);
      }
    }
    if (label.allowVocalOverlap === true) out.allowVocalOverlap = true;
    if (typeof label.reason === 'string' && label.reason.trim()) out.reasons.push(label.reason.trim());
  }
  out.reasons = uniqueStrings(out.reasons);
  return out;
}

function resolveLabelsForFrames(
  times: readonly number[],
  labels: readonly MixAuditFrameLabel[] | undefined,
  hopSec: number,
): ResolvedFrameLabel[] {
  return times.map((t) => resolveLabelAt(t, labels, hopSec));
}

function collectReasons(
  reasons: readonly (readonly string[])[] | undefined,
  start: number,
  end: number,
): string | undefined {
  if (!reasons) return undefined;
  const out: string[] = [];
  for (let i = start; i <= end; i += 1) {
    const current = reasons[i];
    if (current) out.push(...current);
  }
  const unique = uniqueStrings(out);
  return unique.length > 0 ? unique.join('; ') : undefined;
}

function buildIntervals(
  times: readonly number[],
  durations: readonly number[],
  flags: readonly boolean[],
  kind: AuditIntervalKind,
  reasons?: readonly (readonly string[])[],
): AuditInterval[] {
  const out: AuditInterval[] = [];
  let start = -1;
  for (let i = 0; i <= flags.length; i += 1) {
    const active = i < flags.length && flags[i] === true;
    if (active && start < 0) start = i;
    if (!active && start >= 0) {
      const end = i - 1;
      const startSec = times[start]!;
      const endSec = times[end]! + durations[end]!;
      const reason = collectReasons(reasons, start, end);
      out.push({
        kind,
        startSec: normalizeZero(startSec),
        endSec: normalizeZero(endSec),
        durationSec: normalizeZero(Math.max(0, endSec - startSec)),
        ...(reason ? { reason } : {}),
      });
      start = -1;
    }
  }
  return out;
}

function sumFlagDuration(flags: readonly boolean[], durations: readonly number[]): number {
  let total = 0;
  for (let i = 0; i < flags.length; i += 1) {
    if (flags[i]) total += durations[i]!;
  }
  return normalizeZero(total);
}

function formatSeconds(value: number): string {
  return value.toFixed(3);
}

function formatDb(value: number | null): string {
  return value === null ? 'n/a' : value.toFixed(1);
}

// ── 规划审计 ───────────────────────────────────────────────────────────────

export type PlanAuditIssueCategory = 'nonFinite' | 'outOfRange' | 'invalidCurves' | 'structure';

export type PlanAuditIssueCode =
  | 'NON_FINITE_DURATION'
  | 'NON_FINITE_VALUE'
  | 'OUT_OF_RANGE_DURATION'
  | 'OUT_OF_RANGE_VALUE'
  | 'EMPTY_CURVE'
  | 'UNSORTED_POINTS'
  | 'INVALID_CURVE'
  | 'INVALID_EXP_CURVE'
  | 'INVALID_FILTER_RANGE'
  | 'DUPLICATE_AUTOMATION_KEY'
  | 'KEY_MISMATCH'
  | 'INVALID_AUTOMATION'
  | 'INVALID_EVENT';

export interface PlanAuditIssue {
  code: PlanAuditIssueCode;
  category: PlanAuditIssueCategory;
  path: string;
  message: string;
  value?: number | string | boolean | null;
  expected?: string;
}

export type HandoffKind =
  | 'a-to-b'
  | 'a-then-b'
  | 'b-to-a'
  | 'b-then-a'
  | 'simultaneous'
  | 'a-only'
  | 'b-only'
  | 'silent';

export interface HandoffAuditSummary {
  aSupportSec: number;
  bSupportSec: number;
  overlapSec: number;
  rawSilentSec: number;
  expectedSupportSec: number;
  coveredExpectedSec: number;
  shortfallSec: number;
  intentionalPauseSec: number;
  unintentionalGapSec: number;
  maxGapSec: number;
  maxShortfall: number;
  maxRelativeDipDb: number | null;
  coverage: number | null;
  unavailableSupportSec: number;
  inventsUnavailableContent: boolean;
  handoff: HandoffKind;
  handoffAtSec: number | null;
  firstASupportSec: number | null;
  lastASupportSec: number | null;
  firstBSupportSec: number | null;
  lastBSupportSec: number | null;
  silentIntervals: AuditInterval[];
  shortfallIntervals: AuditInterval[];
  unintentionalGapIntervals: AuditInterval[];
  intentionalPauseIntervals: AuditInterval[];
  unavailableSupportIntervals: AuditInterval[];
}

export interface PlanClippingGainPeak {
  tSec: number;
  stem: SixStem;
  layer: FunctionalLayer;
  kind: 'single' | 'pair';
  aGain: number;
  bGain: number;
  combinedGain: number;
}

export interface PlanClippingGainReport {
  threshold: number;
  potentialClipping: boolean;
  exceedFrames: number;
  maxSingleGain: number;
  maxSingleGainDb: number;
  maxPairedGain: number;
  maxPairedGainDb: number;
  peaks: PlanClippingGainPeak[];
}

export interface VocalOverlapReport {
  threshold: number;
  overlapSec: number;
  unintentionalOverlapSec: number;
  intentionalOverlapSec: number;
  maxSimultaneousGain: number;
  intervals: AuditInterval[];
  unintentionalIntervals: AuditInterval[];
}

export interface PlanTailAudit {
  atSec: number;
  aGainMax: number;
  bGainByStem: Record<SixStem, number>;
  bGainMin: number;
  bGainMax: number;
  bParamDeviationMax: Record<V3Param, number>;
  residualBParams: V3Param[];
  neutralBParams: boolean;
}

export interface PlanEventAuditItem {
  index: number;
  kind: string;
  atSec: number | null;
  endSec: number | null;
  deck?: V3DeckId;
  stem?: SixStem;
  voice?: string;
  targetLayers: FunctionalLayer[];
  added: boolean;
  availability: 'available' | 'unavailable' | 'unknown' | 'not-source-dependent';
  unavailableReason: string | null;
}

export interface PlanEventAuditReport {
  total: number;
  addedCount: number;
  invalidCount: number;
  unavailableCount: number;
  addedUnavailableCount: number;
  introducesUnavailableEvent: boolean;
  items: PlanEventAuditItem[];
}

export interface PlanValidityReport {
  ok: boolean;
  nonFinite: PlanAuditIssue[];
  outOfRange: PlanAuditIssue[];
  invalidCurves: PlanAuditIssue[];
  structure: PlanAuditIssue[];
  issues: PlanAuditIssue[];
}

export interface PlanAuditOptions {
  hopSec?: number;
  silenceThreshold?: number;
  clippingGainThreshold?: number;
  labels?: readonly MixAuditFrameLabel[];
  /** 提供时只把相对基准新增的事件计入 introducesUnavailableEvent。 */
  baselineEvents?: readonly CompiledEvent[];
}

export interface PlanAuditReport {
  planId: string;
  durationSec: number;
  ok: boolean;
  framing: {
    hopSec: number;
    frameCount: number;
    silenceThreshold: number;
    clippingGainThreshold: number;
    labelsUsed: boolean;
  };
  validity: PlanValidityReport;
  clippingGain: PlanClippingGainReport;
  tracks: Record<SixStem, HandoffAuditSummary>;
  layers: Record<FunctionalLayer, HandoffAuditSummary>;
  vocalOverlap: VocalOverlapReport;
  events: PlanEventAuditReport;
  tail: PlanTailAudit;
}

interface ValidationCollector {
  nonFinite: PlanAuditIssue[];
  outOfRange: PlanAuditIssue[];
  invalidCurves: PlanAuditIssue[];
  structure: PlanAuditIssue[];
  invalidEventIndexes: Set<number>;
}

function issueValue(value: unknown): number | string | boolean | null {
  if (typeof value === 'number') return Number.isFinite(value) ? normalizeZero(value) : String(value);
  if (typeof value === 'string' || typeof value === 'boolean' || value === null) return value;
  return value === undefined ? null : String(value);
}

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' ? value as Record<string, unknown> : {};
}

function addIssue(
  collector: ValidationCollector,
  category: PlanAuditIssueCategory,
  code: PlanAuditIssueCode,
  path: string,
  message: string,
  value?: unknown,
  expected?: string,
): void {
  const issue: PlanAuditIssue = {
    code,
    category,
    path,
    message,
    ...(value !== undefined ? { value: issueValue(value) } : {}),
    ...(expected ? { expected } : {}),
  };
  collector[category].push(issue);
}

function issueCount(collector: ValidationCollector): number {
  return collector.nonFinite.length + collector.outOfRange.length +
    collector.invalidCurves.length + collector.structure.length;
}

interface PreparedPlanCurve {
  deck: V3DeckId;
  stem: SixStem | '*';
  param: V3Param;
  points: CompiledPoint[];
  order: number;
}

interface PreparedPlanData {
  curves: Map<string, PreparedPlanCurve>;
  stops: Array<{ deck: V3DeckId; stem: SixStem | '*'; at: number }>;
}

function curveKey(deck: V3DeckId, stem: SixStem | '*', param: V3Param): string {
  return `${deck}:${stem}:${param}`;
}

function preparePlanData(
  rawPlan: Record<string, unknown>,
  collector: ValidationCollector,
  durationSec: number,
  durationFinite: boolean,
): PreparedPlanData {
  const curves = new Map<string, PreparedPlanCurve>();
  const automationsRaw = rawPlan['automations'];
  const seenKeys = new Set<string>();

  if (!Array.isArray(automationsRaw)) {
    addIssue(collector, 'structure', 'INVALID_AUTOMATION', 'automations', 'automations 必须是数组');
  } else {
    for (let ai = 0; ai < automationsRaw.length; ai += 1) {
      const raw = asRecord(automationsRaw[ai]);
      const basePath = `automations[${ai}]`;
      const deck = raw['deck'];
      const stem = raw['stem'];
      const param = raw['param'];
      const deckValid = isDeck(deck);
      const stemValid = stem === '*' || isSixStem(stem);
      const paramValid = isParam(param);
      if (!deckValid) {
        addIssue(collector, 'structure', 'INVALID_AUTOMATION', `${basePath}.deck`, 'deck 必须是 a 或 b', deck);
      }
      if (!stemValid) {
        addIssue(collector, 'structure', 'INVALID_AUTOMATION', `${basePath}.stem`, 'stem 必须是六轨之一或 *', stem);
      }
      if (!paramValid) {
        addIssue(collector, 'structure', 'INVALID_AUTOMATION', `${basePath}.param`, '未知参数', param);
      }
      if (deckValid && stemValid && paramValid) {
        const expectedKey = curveKey(deck, stem, param);
        if (raw['key'] !== expectedKey) {
          addIssue(
            collector,
            'structure',
            'KEY_MISMATCH',
            `${basePath}.key`,
            `key 应为 ${expectedKey}`,
            raw['key'],
            expectedKey,
          );
        }
        if (seenKeys.has(expectedKey)) {
          addIssue(
            collector,
            'structure',
            'DUPLICATE_AUTOMATION_KEY',
            `${basePath}.key`,
            `自动化键重复：${expectedKey}`,
            expectedKey,
          );
        }
        seenKeys.add(expectedKey);
      }

      const pointsRaw = raw['points'];
      if (!Array.isArray(pointsRaw) || pointsRaw.length === 0) {
        addIssue(collector, 'invalidCurves', 'EMPTY_CURVE', `${basePath}.points`, '曲线没有有效控制点');
        continue;
      }

      const checked: Array<{ t: number | null; v: number | null; curve: V3Curve | null }> = [];
      let previousT = Number.NEGATIVE_INFINITY;
      let reportedOrder = false;

      for (let pi = 0; pi < pointsRaw.length; pi += 1) {
        const point = asRecord(pointsRaw[pi]);
        const path = `${basePath}.points[${pi}]`;
        const tRaw = point['t'];
        const vRaw = point['v'];
        const curveRaw = point['curve'];
        const t = isFiniteNumber(tRaw) ? normalizeZero(tRaw) : null;
        const v = isFiniteNumber(vRaw) ? normalizeZero(vRaw) : null;

        if (t === null) {
          addIssue(collector, 'nonFinite', 'NON_FINITE_VALUE', `${path}.t`, '时间必须为有限数值', tRaw);
        } else if (durationFinite && (t < -EPS || t > durationSec + EPS)) {
          addIssue(
            collector,
            'outOfRange',
            'OUT_OF_RANGE_VALUE',
            `${path}.t`,
            `时间必须位于 [0, ${durationSec}]`,
            t,
          );
        }
        if (v === null) {
          addIssue(collector, 'nonFinite', 'NON_FINITE_VALUE', `${path}.v`, '曲线值必须为有限数值', vRaw);
        } else if (paramValid) {
          const [lo, hi] = V3_PARAM_RANGE[param];
          if (v < lo - EPS || v > hi + EPS) {
            addIssue(
              collector,
              'outOfRange',
              'OUT_OF_RANGE_VALUE',
              `${path}.v`,
              `${param} 必须位于 [${lo}, ${hi}]`,
              v,
              `[${lo}, ${hi}]`,
            );
          }
        }

        let curve: V3Curve | null = null;
        if (typeof curveRaw === 'string' && CURVE_SET.has(curveRaw)) {
          curve = curveRaw as V3Curve;
        } else {
          addIssue(
            collector,
            'invalidCurves',
            'INVALID_CURVE',
            `${path}.curve`,
            'curve 必须是 linear / exp / hold',
            curveRaw,
            'linear | exp | hold',
          );
        }

        if (t !== null) {
          if (!reportedOrder && t <= previousT + EPS) {
            addIssue(
              collector,
              'invalidCurves',
              'UNSORTED_POINTS',
              `${basePath}.points`,
              '控制点必须按时间严格递增',
              t,
            );
            reportedOrder = true;
          }
          previousT = t;
        }
        checked.push({ t, v, curve });
      }

      for (let pi = 0; pi < checked.length - 1; pi += 1) {
        const a = checked[pi]!;
        const b = checked[pi + 1]!;
        if (a.curve === 'exp' && a.v !== null && b.v !== null && (a.v <= 0 || b.v <= 0)) {
          addIssue(
            collector,
            'invalidCurves',
            'INVALID_EXP_CURVE',
            `${basePath}.points[${pi}].curve`,
            'exp 段两端都必须大于 0；否则 interpolatePoints 会退回线性',
            a.curve,
          );
        }
      }

      if (deckValid && stemValid && paramValid) {
        const byTime = new Map<number, CompiledPoint>();
        for (const point of checked) {
          if (point.t === null || point.v === null) continue;
          byTime.set(point.t, {
            t: point.t,
            v: point.v,
            curve: point.curve ?? 'linear',
          });
        }
        const points = [...byTime.values()].sort((a, b) => a.t - b.t);
        curves.set(curveKey(deck, stem, param), { deck, stem, param, points, order: ai });
      }
    }
  }

  const stops: PreparedPlanData['stops'] = [];
  const eventsRaw = rawPlan['events'];
  if (!Array.isArray(eventsRaw)) {
    addIssue(collector, 'structure', 'INVALID_EVENT', 'events', 'events 必须是数组');
  } else {
    for (let ei = 0; ei < eventsRaw.length; ei += 1) {
      const raw = asRecord(eventsRaw[ei]);
      const basePath = `events[${ei}]`;
      const before = issueCount(collector);
      const kind = raw['kind'];
      if (kind !== 'slice' && kind !== 'synth' && kind !== 'stop') {
        addIssue(collector, 'structure', 'INVALID_EVENT', `${basePath}.kind`, '未知事件类型', kind);
      }
      const atRaw = raw['at'];
      const at = isFiniteNumber(atRaw) ? normalizeZero(atRaw) : null;
      if (at === null) {
        addIssue(collector, 'nonFinite', 'NON_FINITE_VALUE', `${basePath}.at`, '事件时间必须为有限数值', atRaw);
      } else if (durationFinite && (at < -EPS || at > durationSec + EPS)) {
        addIssue(collector, 'outOfRange', 'OUT_OF_RANGE_VALUE', `${basePath}.at`, `事件时间必须位于 [0, ${durationSec}]`, at);
      }

      if (kind === 'slice') {
        const deck = raw['deck'];
        const stem = raw['stem'];
        if (!isDeck(deck)) addIssue(collector, 'structure', 'INVALID_EVENT', `${basePath}.deck`, 'slice.deck 无效', deck);
        if (!isSixStem(stem)) addIssue(collector, 'structure', 'INVALID_EVENT', `${basePath}.stem`, 'slice.stem 无效', stem);
        const offset = raw['offset'];
        if (!isFiniteNumber(offset)) {
          addIssue(collector, 'nonFinite', 'NON_FINITE_VALUE', `${basePath}.offset`, 'offset 必须为有限数值', offset);
        } else if (offset < 0) {
          addIssue(collector, 'outOfRange', 'OUT_OF_RANGE_VALUE', `${basePath}.offset`, 'offset 不能为负', offset);
        }
        const duration = raw['duration'];
        if (!isFiniteNumber(duration)) {
          addIssue(collector, 'nonFinite', 'NON_FINITE_VALUE', `${basePath}.duration`, 'duration 必须为有限数值', duration);
        } else if (duration <= 0) {
          addIssue(collector, 'outOfRange', 'OUT_OF_RANGE_VALUE', `${basePath}.duration`, 'duration 必须大于 0', duration);
        } else if (at !== null && durationFinite && at + duration > durationSec + 1e-4) {
          addIssue(
            collector,
            'outOfRange',
            'OUT_OF_RANGE_VALUE',
            `${basePath}.duration`,
            'slice 结束时间超出 durationSec',
            at + duration,
          );
        }
        if (raw['gain'] !== undefined) {
          const gain = raw['gain'];
          if (!isFiniteNumber(gain)) addIssue(collector, 'nonFinite', 'NON_FINITE_VALUE', `${basePath}.gain`, 'gain 必须为有限数值', gain);
          else if (gain < 0 || gain > 1) addIssue(collector, 'outOfRange', 'OUT_OF_RANGE_VALUE', `${basePath}.gain`, 'slice.gain 必须位于 [0, 1]', gain);
        }
        if (raw['rate'] !== undefined) {
          const rate = raw['rate'];
          if (!isFiniteNumber(rate)) addIssue(collector, 'nonFinite', 'NON_FINITE_VALUE', `${basePath}.rate`, 'rate 必须为有限数值', rate);
          else if (rate < 0.05 || rate > 2) addIssue(collector, 'outOfRange', 'OUT_OF_RANGE_VALUE', `${basePath}.rate`, 'slice.rate 必须位于 [0.05, 2]', rate);
        }
        if (raw['pan'] !== undefined) {
          const pan = raw['pan'];
          if (!isFiniteNumber(pan)) addIssue(collector, 'nonFinite', 'NON_FINITE_VALUE', `${basePath}.pan`, 'pan 必须为有限数值', pan);
          else if (pan < -1 || pan > 1) addIssue(collector, 'outOfRange', 'OUT_OF_RANGE_VALUE', `${basePath}.pan`, 'slice.pan 必须位于 [-1, 1]', pan);
        }
      } else if (kind === 'synth') {
        const voices = new Set(['noise-riser', 'impact', 'sub-drop', 'vinyl', 'static', 'click', 'sweep']);
        if (typeof raw['voice'] !== 'string' || !voices.has(raw['voice'])) {
          addIssue(collector, 'structure', 'INVALID_EVENT', `${basePath}.voice`, '未知 synth.voice', raw['voice']);
        }
        const duration = raw['duration'];
        if (!isFiniteNumber(duration)) {
          addIssue(collector, 'nonFinite', 'NON_FINITE_VALUE', `${basePath}.duration`, 'duration 必须为有限数值', duration);
        } else if (duration <= 0) {
          addIssue(collector, 'outOfRange', 'OUT_OF_RANGE_VALUE', `${basePath}.duration`, 'duration 必须大于 0', duration);
        } else if (at !== null && durationFinite && at + duration > durationSec + 1e-4) {
          addIssue(collector, 'outOfRange', 'OUT_OF_RANGE_VALUE', `${basePath}.duration`, 'synth 结束时间超出 durationSec', at + duration);
        }
        for (const [key, lo, hi] of [['gain', 0, 1], ['pan', -1, 1], ['fromHz', 10, 20000], ['toHz', 10, 20000]] as const) {
          if (raw[key] === undefined) continue;
          const value = raw[key];
          if (!isFiniteNumber(value)) addIssue(collector, 'nonFinite', 'NON_FINITE_VALUE', `${basePath}.${key}`, `${key} 必须为有限数值`, value);
          else if (value < lo || value > hi) addIssue(collector, 'outOfRange', 'OUT_OF_RANGE_VALUE', `${basePath}.${key}`, `synth.${key} 必须位于 [${lo}, ${hi}]`, value);
        }
      } else if (kind === 'stop') {
        if (!isDeck(raw['deck'])) addIssue(collector, 'structure', 'INVALID_EVENT', `${basePath}.deck`, 'stop.deck 无效', raw['deck']);
        if (raw['stem'] !== undefined && !isSixStem(raw['stem'])) {
          addIssue(collector, 'structure', 'INVALID_EVENT', `${basePath}.stem`, 'stop.stem 无效', raw['stem']);
        }
        if (isDeck(raw['deck']) && at !== null) {
          const stem = raw['stem'] === undefined ? '*' : isSixStem(raw['stem']) ? raw['stem'] : null;
          if (stem !== null) stops.push({ deck: raw['deck'], stem, at });
        }
      }

      if (raw['order'] !== undefined && !isFiniteNumber(raw['order'])) {
        addIssue(collector, 'nonFinite', 'NON_FINITE_VALUE', `${basePath}.order`, 'order 必须为有限数值', raw['order']);
      }
      if (issueCount(collector) > before) collector.invalidEventIndexes.add(ei);
    }
  }

  return { curves, stops };
}

function sampleDeckParam(
  data: PreparedPlanData,
  durationSec: number,
  deck: V3DeckId,
  stem: SixStem,
  param: V3Param,
  t: number,
): number {
  const exact = data.curves.get(curveKey(deck, stem, param));
  const wildcard = data.curves.get(curveKey(deck, '*', param));
  let curve: PreparedPlanCurve | undefined;

  if (param === 'gain') {
    curve = exact ?? wildcard;
    if (!curve) {
      const end = Math.max(0.2, durationSec);
      const ratio = clamp(t / end, 0, 1);
      return deck === 'a' ? 1 - ratio : ratio;
    }
  } else if (exact && wildcard) {
    curve = exact.order > wildcard.order ? exact : wildcard;
  } else {
    curve = exact ?? wildcard;
  }
  return curve ? interpolatePoints(curve.points, t) : V3_PARAM_DEFAULT[param];
}

function sampleDeckBusParam(
  data: PreparedPlanData,
  deck: V3DeckId,
  param: V3Param,
  t: number,
): number {
  let curve: PreparedPlanCurve | undefined;
  for (const candidate of data.curves.values()) {
    if (candidate.deck !== deck || candidate.param !== param) continue;
    if (!curve || candidate.order > curve.order) curve = candidate;
  }
  return curve ? interpolatePoints(curve.points, t) : V3_PARAM_DEFAULT[param];
}

function isTrackStopped(data: PreparedPlanData, deck: V3DeckId, stem: SixStem, t: number): boolean {
  for (const stop of data.stops) {
    if (stop.deck !== deck || stop.at > t + EPS) continue;
    if (stop.stem === '*' || stop.stem === stem) return true;
  }
  return false;
}

interface TrackState {
  outputGain: number;
  support: number;
  hp: number;
  lp: number;
  stopped: boolean;
  filterCollapsed: boolean;
}

function evaluateTrackState(
  data: PreparedPlanData,
  durationSec: number,
  deck: V3DeckId,
  stem: SixStem,
  t: number,
): TrackState {
  const rawGain = sampleDeckParam(data, durationSec, deck, stem, 'gain', t);
  const rawHp = sampleDeckParam(data, durationSec, deck, stem, 'hp', t);
  const rawLp = sampleDeckParam(data, durationSec, deck, stem, 'lp', t);
  const stopped = isTrackStopped(data, deck, stem, t);
  const filterCollapsed = !isFiniteNumber(rawHp) || !isFiniteNumber(rawLp) || rawHp <= 0 || rawLp <= 0 || rawHp >= rawLp;
  const outputGain = stopped || filterCollapsed || !isFiniteNumber(rawGain) ? 0 : Math.max(0, rawGain);
  let bandwidthWeight = 0;
  if (!filterCollapsed) {
    bandwidthWeight = clamp(Math.log2(rawLp / rawHp), 0, 1);
  }
  return {
    outputGain: normalizeZero(outputGain),
    support: normalizeZero(outputGain * bandwidthWeight),
    hp: rawHp,
    lp: rawLp,
    stopped,
    filterCollapsed,
  };
}

interface SeriesSummaryInput {
  times: readonly number[];
  durations: readonly number[];
  a: readonly number[];
  b: readonly number[];
  expected: readonly number[];
  pause: readonly boolean[];
  unavailable: readonly boolean[];
  silenceThreshold: number;
  reasons: readonly (readonly string[])[];
}

function summarizeSeries(input: SeriesSummaryInput): HandoffAuditSummary {
  const { times, durations, a, b, expected, pause, unavailable, silenceThreshold, reasons } = input;
  const count = times.length;
  const presenceA: boolean[] = new Array(count);
  const presenceB: boolean[] = new Array(count);
  const rawSilent: boolean[] = new Array(count);
  const shortfall: boolean[] = new Array(count);
  const gap: boolean[] = new Array(count);
  const unavailableContent: boolean[] = new Array(count);

  let expectedSupportSec = 0;
  let coveredExpectedSec = 0;
  let comparableExpectedSec = 0;
  let intentionalPauseSec = 0;
  let maxShortfall = 0;
  let maxRelativeDipDb: number | null = null;

  for (let i = 0; i < count; i += 1) {
    const ai = a[i] ?? 0;
    const bi = b[i] ?? 0;
    const exp = expected[i] ?? 0;
    const duration = durations[i] ?? 0;
    const pa = ai >= silenceThreshold;
    const pb = bi >= silenceThreshold;
    presenceA[i] = pa;
    presenceB[i] = pb;
    rawSilent[i] = !pa && !pb;
    unavailableContent[i] = Boolean(unavailable[i]) && (pa || pb);
    if (pause[i]) intentionalPauseSec += duration;

    if (exp > 0 && !pause[i]) {
      expectedSupportSec += duration;
      const combined = ai + bi;
      const gapFloor = Math.min(silenceThreshold, exp);
      gap[i] = combined + EPS < gapFloor;
      shortfall[i] = combined + EPS < exp;
      maxShortfall = Math.max(maxShortfall, Math.max(0, exp - combined));
      if (combined + EPS >= exp) coveredExpectedSec += duration;
      comparableExpectedSec += duration;
      const ratioDb = combined <= 0 ? -120 : clamp(20 * Math.log10(combined / exp), -120, 120);
      const dipDb = Math.max(0, -ratioDb);
      maxRelativeDipDb = maxRelativeDipDb === null ? dipDb : Math.max(maxRelativeDipDb, dipDb);
    } else {
      gap[i] = false;
      shortfall[i] = false;
    }
  }

  let firstA: number | null = null;
  let lastA: number | null = null;
  let firstB: number | null = null;
  let lastB: number | null = null;
  for (let i = 0; i < count; i += 1) {
    if (presenceA[i]) {
      if (firstA === null) firstA = times[i]!;
      lastA = times[i]!;
    }
    if (presenceB[i]) {
      if (firstB === null) firstB = times[i]!;
      lastB = times[i]!;
    }
  }

  let handoff: HandoffKind;
  if (firstA === null && firstB === null) handoff = 'silent';
  else if (firstA === null) handoff = 'b-only';
  else if (firstB === null) handoff = 'a-only';
  else if (firstB + 1e-6 < firstA) {
    handoff = lastA !== null && lastB !== null && lastA > lastB + 1e-6 ? 'b-to-a' : 'b-then-a';
  } else if (firstA + 1e-6 < firstB) {
    handoff = lastA !== null && lastA + 1e-6 < firstB ? 'a-then-b' : 'a-to-b';
  } else {
    handoff = 'simultaneous';
  }

  let handoffAtSec: number | null = null;
  let sawA = false;
  for (let i = 0; i < count; i += 1) {
    if (presenceA[i]) sawA = true;
    if (sawA && presenceB[i] && (!presenceA[i] || (b[i] ?? 0) >= (a[i] ?? 0) - EPS)) {
      handoffAtSec = times[i]!;
      break;
    }
  }

  const silentIntervals = buildIntervals(times, durations, rawSilent, 'silence', reasons);
  const shortfallIntervals = buildIntervals(times, durations, shortfall, 'shortfall', reasons);
  const unintentionalGapIntervals = buildIntervals(times, durations, gap, 'unintentional-gap', reasons);
  const intentionalPauseIntervals = buildIntervals(times, durations, pause, 'intentional-pause', reasons);
  const unavailableSupportIntervals = buildIntervals(times, durations, unavailableContent, 'unavailable-content', reasons);

  const aSupportSec = sumFlagDuration(presenceA, durations);
  const bSupportSec = sumFlagDuration(presenceB, durations);
  const overlapFlags = presenceA.map((value, index) => value && Boolean(presenceB[index]));
  const overlapSec = sumFlagDuration(overlapFlags, durations);
  const rawSilentSec = sumFlagDuration(rawSilent, durations);
  const unintentionalGapSec = sumFlagDuration(gap, durations);
  const shortfallSec = sumFlagDuration(shortfall, durations);
  const unavailableSupportSec = sumFlagDuration(unavailableContent, durations);
  const maxGapSec = unintentionalGapIntervals.reduce((max, item) => Math.max(max, item.durationSec), 0);

  return {
    aSupportSec: normalizeZero(aSupportSec),
    bSupportSec: normalizeZero(bSupportSec),
    overlapSec: normalizeZero(overlapSec),
    rawSilentSec: normalizeZero(rawSilentSec),
    expectedSupportSec: normalizeZero(expectedSupportSec),
    coveredExpectedSec: normalizeZero(coveredExpectedSec),
    shortfallSec: normalizeZero(shortfallSec),
    intentionalPauseSec: normalizeZero(intentionalPauseSec),
    unintentionalGapSec: normalizeZero(unintentionalGapSec),
    maxGapSec: normalizeZero(maxGapSec),
    maxShortfall: normalizeZero(maxShortfall),
    maxRelativeDipDb: maxRelativeDipSecValue(maxRelativeDipDb, comparableExpectedSec),
    coverage: comparableExpectedSec > 0 ? coveredExpectedSec / comparableExpectedSec : null,
    unavailableSupportSec: normalizeZero(unavailableSupportSec),
    inventsUnavailableContent: unavailableSupportSec > EPS,
    handoff,
    handoffAtSec,
    firstASupportSec: firstA,
    lastASupportSec: lastA,
    firstBSupportSec: firstB,
    lastBSupportSec: lastB,
    silentIntervals,
    shortfallIntervals,
    unintentionalGapIntervals,
    intentionalPauseIntervals,
    unavailableSupportIntervals,
  };
}

function maxRelativeDipSecValue(value: number | null, comparableSec: number): number | null {
  return comparableSec > 0 ? normalizeZero(value ?? 0) : null;
}

function compiledEventFingerprint(event: CompiledEvent): string {
  const raw = asRecord(event);
  const kind = String(raw['kind']);
  const at = isFiniteNumber(raw['at']) ? raw['at'].toFixed(4) : String(raw['at']);
  if (kind === 'slice') {
    return [
      kind, raw['deck'], raw['stem'], at, raw['offset'], raw['duration'],
      raw['gain'] ?? '', raw['rate'] ?? '', raw['reverse'] ?? '', raw['loop'] ?? '', raw['pan'] ?? '', raw['postGain'] ?? '',
    ].join('|');
  }
  if (kind === 'synth') {
    return [
      kind, raw['voice'], at, raw['duration'],
      raw['gain'] ?? '', raw['pan'] ?? '', raw['fromHz'] ?? '', raw['toHz'] ?? '',
    ].join('|');
  }
  if (kind === 'stop') {
    return [kind, raw['deck'], raw['stem'] ?? '*', at].join('|');
  }
  return [kind, at].join('|');
}

const SYNTH_TARGET_LAYERS: Partial<Record<string, readonly FunctionalLayer[]>> = {
  'sub-drop': ['low'],
  impact: ['pulse'],
  click: ['pulse'],
};

function eventProbeTimes(start: number, end: number, hopSec: number): number[] {
  const probe = [start, end];
  const firstGrid = Math.ceil((start - EPS) / hopSec);
  const lastGrid = Math.floor((end + EPS) / hopSec);
  for (let k = firstGrid; k <= lastGrid; k += 1) {
    const t = k * hopSec;
    if (t >= start - EPS && t <= end + EPS) probe.push(clamp(t, start, end));
  }
  probe.sort((a, b) => a - b);
  const unique: number[] = [];
  for (const t of probe) {
    if (unique.length === 0 || Math.abs(t - unique[unique.length - 1]!) > EPS) unique.push(t);
  }
  return unique;
}

function auditEvents(
  rawPlan: Record<string, unknown>,
  labels: readonly MixAuditFrameLabel[] | undefined,
  hopSec: number,
  durationSec: number,
  baselineEvents: readonly CompiledEvent[] | undefined,
  invalidEventIndexes: ReadonlySet<number>,
): PlanEventAuditReport {
  const eventsRaw = Array.isArray(rawPlan['events']) ? rawPlan['events'] as unknown[] : [];
  const baselineCounts = new Map<string, number>();
  if (baselineEvents) {
    for (const event of baselineEvents) {
      const key = compiledEventFingerprint(event);
      baselineCounts.set(key, (baselineCounts.get(key) ?? 0) + 1);
    }
  }

  const items: PlanEventAuditItem[] = [];
  for (let index = 0; index < eventsRaw.length; index += 1) {
    const raw = asRecord(eventsRaw[index]);
    const kind = typeof raw['kind'] === 'string' ? raw['kind'] : 'invalid';
    const at = isFiniteNumber(raw['at']) ? normalizeZero(raw['at']) : null;
    const fingerprint = compiledEventFingerprint(raw as unknown as CompiledEvent);
    let added = true;
    if (baselineEvents) {
      const remaining = baselineCounts.get(fingerprint) ?? 0;
      added = remaining <= 0;
      if (remaining > 0) baselineCounts.set(fingerprint, remaining - 1);
    }

    let endSec: number | null = at;
    let targetLayers: FunctionalLayer[] = [];
    let availability: PlanEventAuditItem['availability'] = 'unknown';
    let unavailableReason: string | null = null;
    let deck: V3DeckId | undefined;
    let stem: SixStem | undefined;
    let voice: string | undefined;

    if (invalidEventIndexes.has(index)) {
      availability = 'unknown';
      unavailableReason = 'invalid-event';
    } else if (kind === 'slice') {
      deck = isDeck(raw['deck']) ? raw['deck'] : undefined;
      stem = isSixStem(raw['stem']) ? raw['stem'] : undefined;
      const duration = isFiniteNumber(raw['duration']) ? Math.max(0, raw['duration']) : 0;
      if (at !== null) endSec = Math.min(durationSec, at + duration);
      if (stem) {
        const layer = STEM_TO_FUNCTIONAL_LAYER[stem];
        targetLayers = [layer];
        if (at !== null && labels && labels.length > 0) {
          const start = Math.max(0, at);
          const end = Math.min(durationSec, start + Math.max(hopSec, duration));
          let sawSpecified = false;
          let firstUnavailableAt: number | null = null;
          for (const sampleT of eventProbeTimes(start, end, hopSec)) {
            const resolved = resolveLabelAt(sampleT, labels, hopSec);
            const stemState = resolved.availableStems[stem];
            if (stemState !== undefined) {
              sawSpecified = true;
              if (!stemState && firstUnavailableAt === null) firstUnavailableAt = sampleT;
            }
            const layerState = resolved.available[layer];
            if (layerState !== undefined) {
              sawSpecified = true;
              if (!layerState && firstUnavailableAt === null) firstUnavailableAt = sampleT;
            }
          }
          if (firstUnavailableAt !== null) {
            availability = 'unavailable';
            unavailableReason = `slice ${stem}/${layer} 在 t=${firstUnavailableAt.toFixed(3)}s 被标记为不可用`;
          } else if (sawSpecified) {
            availability = 'available';
          }
        }
      }
    } else if (kind === 'synth') {
      voice = typeof raw['voice'] === 'string' ? raw['voice'] : undefined;
      const duration = isFiniteNumber(raw['duration']) ? Math.max(0, raw['duration']) : 0;
      if (at !== null) endSec = Math.min(durationSec, at + duration);
      targetLayers = voice ? [...(SYNTH_TARGET_LAYERS[voice] ?? [])] : [];
      if (targetLayers.length === 0) {
        availability = 'not-source-dependent';
      } else if (at !== null && labels && labels.length > 0) {
        const start = Math.max(0, at);
        const end = Math.min(durationSec, start + Math.max(hopSec, duration));
        let sawSpecified = false;
        let firstUnavailable: { layer: FunctionalLayer; t: number } | null = null;
        for (const sampleT of eventProbeTimes(start, end, hopSec)) {
          const resolved = resolveLabelAt(sampleT, labels, hopSec);
          for (const layer of targetLayers) {
            const state = resolved.available[layer];
            if (state === undefined) continue;
            sawSpecified = true;
            if (!state && firstUnavailable === null) firstUnavailable = { layer, t: sampleT };
          }
        }
        if (firstUnavailable) {
          availability = 'unavailable';
          unavailableReason = `synth ${voice ?? ''} 在 t=${firstUnavailable.t.toFixed(3)}s 填充不可用层 ${firstUnavailable.layer}`;
        } else if (sawSpecified) {
          availability = 'available';
        }
      }
    } else if (kind === 'stop') {
      deck = isDeck(raw['deck']) ? raw['deck'] : undefined;
      stem = isSixStem(raw['stem']) ? raw['stem'] : undefined;
      availability = 'not-source-dependent';
    }

    items.push({
      index,
      kind,
      atSec: at,
      endSec,
      ...(deck ? { deck } : {}),
      ...(stem ? { stem } : {}),
      ...(voice ? { voice } : {}),
      targetLayers,
      added,
      availability,
      unavailableReason,
    });
  }

  const unavailable = items.filter((item) => item.availability === 'unavailable');
  const addedUnavailable = unavailable.filter((item) => item.added);
  return {
    total: items.length,
    addedCount: items.filter((item) => item.added).length,
    invalidCount: invalidEventIndexes.size,
    unavailableCount: unavailable.length,
    addedUnavailableCount: addedUnavailable.length,
    introducesUnavailableEvent: addedUnavailable.length > 0,
    items,
  };
}

function buildHandoffMap<T extends string>(
  keys: readonly T[],
  makeInput: (key: T) => HandoffAuditSummary,
): Record<T, HandoffAuditSummary> {
  const out = {} as Record<T, HandoffAuditSummary>;
  for (const key of keys) out[key] = makeInput(key);
  return out;
}

/**
 * 审计一份编译后的计划，不修改任何字段。
 * 第二个参数可直接传标签数组，也可传完整选项对象。
 */
export function auditCompiledPlan(
  plan: CompiledPlan,
  optionsOrLabels: PlanAuditOptions | readonly MixAuditFrameLabel[] = {},
): PlanAuditReport {
  const rawPlan = (plan ?? {}) as unknown as Record<string, unknown>;
  const options: PlanAuditOptions = Array.isArray(optionsOrLabels)
    ? { labels: optionsOrLabels as readonly MixAuditFrameLabel[] }
    : optionsOrLabels as PlanAuditOptions;
  const hopSec = isFiniteNumber(options.hopSec) && options.hopSec > 0 ? options.hopSec : MIX_AUDIT_HOP_SEC;
  const silenceThreshold = isFiniteNumber(options.silenceThreshold) && options.silenceThreshold > 0
    ? options.silenceThreshold
    : MIX_AUDIT_SILENCE_THRESHOLD;
  const clippingGainThreshold = isFiniteNumber(options.clippingGainThreshold) && options.clippingGainThreshold > 0
    ? options.clippingGainThreshold
    : MIX_AUDIT_CLIPPING_THRESHOLD;
  const labels = options.labels;

  const collector: ValidationCollector = {
    nonFinite: [],
    outOfRange: [],
    invalidCurves: [],
    structure: [],
    invalidEventIndexes: new Set<number>(),
  };

  const durationRaw = rawPlan['durationSec'];
  const durationFinite = isFiniteNumber(durationRaw);
  let durationSec = 0;
  if (!durationFinite) {
    addIssue(collector, 'nonFinite', 'NON_FINITE_DURATION', 'durationSec', 'durationSec 必须为有限数值', durationRaw);
  } else {
    durationSec = normalizeZero(durationRaw);
    if (durationSec <= 0) {
      addIssue(collector, 'outOfRange', 'OUT_OF_RANGE_DURATION', 'durationSec', 'durationSec 必须大于 0', durationSec);
    }
  }

  const bars = rawPlan['bars'];
  if (bars !== undefined) {
    if (!isFiniteNumber(bars)) addIssue(collector, 'nonFinite', 'NON_FINITE_VALUE', 'bars', 'bars 必须为有限数值', bars);
    else if (bars < 0) addIssue(collector, 'outOfRange', 'OUT_OF_RANGE_VALUE', 'bars', 'bars 不能为负', bars);
  }
  for (const key of ['aVocalEndSec', 'dryAtSec'] as const) {
    const value = rawPlan[key];
    if (value === undefined) continue;
    if (!isFiniteNumber(value)) addIssue(collector, 'nonFinite', 'NON_FINITE_VALUE', key, `${key} 必须为有限数值`, value);
    else if (value < 0) addIssue(collector, 'outOfRange', 'OUT_OF_RANGE_VALUE', key, `${key} 不能为负`, value);
  }
  const bVocalStart = rawPlan['bVocalStartSec'];
  if (bVocalStart !== undefined && bVocalStart !== Number.POSITIVE_INFINITY) {
    if (!isFiniteNumber(bVocalStart)) {
      addIssue(collector, 'nonFinite', 'NON_FINITE_VALUE', 'bVocalStartSec', 'bVocalStartSec 必须为有限数值或 +Infinity', bVocalStart);
    } else if (bVocalStart < 0) {
      addIssue(collector, 'outOfRange', 'OUT_OF_RANGE_VALUE', 'bVocalStartSec', 'bVocalStartSec 不能为负', bVocalStart);
    }
  }

  const prepared = preparePlanData(rawPlan, collector, durationSec, durationFinite);
  const frameCount = durationFinite && durationSec > 0 ? Math.max(1, Math.ceil(durationSec / hopSec - EPS)) : 0;
  const times: number[] = new Array(frameCount);
  const durations: number[] = new Array(frameCount);
  for (let i = 0; i < frameCount; i += 1) {
    const t = i * hopSec;
    times[i] = normalizeZero(t);
    durations[i] = Math.max(0, Math.min(hopSec, durationSec - t));
  }
  const resolvedLabels = resolveLabelsForFrames(times, labels, hopSec);

  const trackASupport = {} as Record<SixStem, number[]>;
  const trackBSupport = {} as Record<SixStem, number[]>;
  const trackAOutput = {} as Record<SixStem, number[]>;
  const trackBOutput = {} as Record<SixStem, number[]>;
  for (const stem of SIX_STEMS) {
    trackASupport[stem] = new Array<number>(frameCount).fill(0);
    trackBSupport[stem] = new Array<number>(frameCount).fill(0);
    trackAOutput[stem] = new Array<number>(frameCount).fill(0);
    trackBOutput[stem] = new Array<number>(frameCount).fill(0);
  }
  const layerA = {} as Record<FunctionalLayer, number[]>;
  const layerB = {} as Record<FunctionalLayer, number[]>;
  for (const layer of FUNCTIONAL_LAYERS) {
    layerA[layer] = new Array<number>(frameCount).fill(0);
    layerB[layer] = new Array<number>(frameCount).fill(0);
  }

  const collapsedFilters = new Set<string>();
  const clippingCandidates: PlanClippingGainPeak[] = [];
  const exceedingFrames = new Set<number>();
  let maxSingleGain = 0;
  let maxPairedGain = 0;

  for (let i = 0; i < frameCount; i += 1) {
    const t = times[i]!;
    for (const stem of SIX_STEMS) {
      const stateA = evaluateTrackState(prepared, durationSec, 'a', stem, t);
      const stateB = evaluateTrackState(prepared, durationSec, 'b', stem, t);
      trackASupport[stem]![i] = stateA.support;
      trackBSupport[stem]![i] = stateB.support;
      trackAOutput[stem]![i] = stateA.outputGain;
      trackBOutput[stem]![i] = stateB.outputGain;
      const layer = STEM_TO_FUNCTIONAL_LAYER[stem];
      layerA[layer]![i] = Math.max(layerA[layer]![i]!, stateA.support);
      layerB[layer]![i] = Math.max(layerB[layer]![i]!, stateB.support);

      for (const [deck, state] of [['a', stateA], ['b', stateB]] as const) {
        if (state.filterCollapsed) {
          const key = `${deck}:${stem}`;
          if (!collapsedFilters.has(key)) {
            collapsedFilters.add(key);
            addIssue(
              collector,
              'invalidCurves',
              'INVALID_FILTER_RANGE',
              `tracks.${deck}.${stem}.filter`,
              `有效 hp/lp 区间失效（hp=${String(state.hp)}, lp=${String(state.lp)}，首次在 t=${t.toFixed(3)}s）`,
              `${state.hp}/${state.lp}`,
              '0 < hp < lp',
            );
          }
        }
      }

      maxSingleGain = Math.max(maxSingleGain, stateA.outputGain, stateB.outputGain);
      const paired = stateA.outputGain + stateB.outputGain;
      maxPairedGain = Math.max(maxPairedGain, paired);
      let exceeds = false;
      if (stateA.outputGain > clippingGainThreshold + EPS) {
        exceeds = true;
        clippingCandidates.push({ tSec: t, stem, layer, kind: 'single', aGain: stateA.outputGain, bGain: stateB.outputGain, combinedGain: stateA.outputGain });
      }
      if (stateB.outputGain > clippingGainThreshold + EPS) {
        exceeds = true;
        clippingCandidates.push({ tSec: t, stem, layer, kind: 'single', aGain: stateA.outputGain, bGain: stateB.outputGain, combinedGain: stateB.outputGain });
      }
      if (paired > clippingGainThreshold + EPS) {
        exceeds = true;
        clippingCandidates.push({ tSec: t, stem, layer, kind: 'pair', aGain: stateA.outputGain, bGain: stateB.outputGain, combinedGain: paired });
      }
      if (exceeds) exceedingFrames.add(i);
    }
  }

  const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
  clippingCandidates.sort((a, b) =>
    b.combinedGain - a.combinedGain || a.tSec - b.tSec || compareText(a.stem, b.stem) || compareText(a.kind, b.kind),
  );
  const clippingGain: PlanClippingGainReport = {
    threshold: clippingGainThreshold,
    potentialClipping: clippingCandidates.length > 0,
    exceedFrames: exceedingFrames.size,
    maxSingleGain: normalizeZero(maxSingleGain),
    maxSingleGainDb: linearToDb(maxSingleGain),
    maxPairedGain: normalizeZero(maxPairedGain),
    maxPairedGainDb: linearToDb(maxPairedGain),
    peaks: clippingCandidates.slice(0, 12),
  };

  const reasonArrays = resolvedLabels.map((label) => label.reasons);
  const tracks = buildHandoffMap(SIX_STEMS, (stem) => {
    const layer = STEM_TO_FUNCTIONAL_LAYER[stem];
    return summarizeSeries({
      times,
      durations,
      a: trackASupport[stem],
      b: trackBSupport[stem],
      expected: resolvedLabels.map((label) => label.expectedStemSupport[stem] ?? 0),
      pause: resolvedLabels.map((label) => label.intentionalStemPause.has(stem) || label.intentionalPause.has(layer)),
      unavailable: resolvedLabels.map((label) => label.availableStems[stem] === false || label.available[layer] === false),
      silenceThreshold,
      reasons: reasonArrays,
    });
  });
  const layers = buildHandoffMap(FUNCTIONAL_LAYERS, (layer) => summarizeSeries({
    times,
    durations,
    a: layerA[layer],
    b: layerB[layer],
    expected: resolvedLabels.map((label) => label.expectedSupport[layer] ?? 0),
    pause: resolvedLabels.map((label) => label.intentionalPause.has(layer)),
    unavailable: resolvedLabels.map((label) => label.available[layer] === false),
    silenceThreshold,
    reasons: reasonArrays,
  }));

  const vocalA = trackASupport.vocals;
  const vocalB = trackBSupport.vocals;
  const vocalOverlapFlags: boolean[] = new Array(frameCount);
  const unintentionalOverlapFlags: boolean[] = new Array(frameCount);
  let maxSimultaneousGain = 0;
  for (let i = 0; i < frameCount; i += 1) {
    const overlap = vocalA[i]! >= silenceThreshold && vocalB[i]! >= silenceThreshold;
    vocalOverlapFlags[i] = overlap;
    unintentionalOverlapFlags[i] = overlap && !resolvedLabels[i]!.allowVocalOverlap;
    if (overlap) maxSimultaneousGain = Math.max(maxSimultaneousGain, vocalA[i]! + vocalB[i]!);
  }
  const vocalOverlapSec = sumFlagDuration(vocalOverlapFlags, durations);
  const intentionalOverlapSec = sumFlagDuration(
    vocalOverlapFlags.map((value, index) => value && !unintentionalOverlapFlags[index]),
    durations,
  );
  const vocalOverlap: VocalOverlapReport = {
    threshold: silenceThreshold,
    overlapSec: normalizeZero(vocalOverlapSec),
    unintentionalOverlapSec: normalizeZero(sumFlagDuration(unintentionalOverlapFlags, durations)),
    intentionalOverlapSec: normalizeZero(intentionalOverlapSec),
    maxSimultaneousGain: normalizeZero(maxSimultaneousGain),
    intervals: buildIntervals(times, durations, vocalOverlapFlags, 'vocal-overlap', reasonArrays),
    unintentionalIntervals: buildIntervals(times, durations, unintentionalOverlapFlags, 'vocal-overlap', reasonArrays),
  };

  const tailAt = durationFinite ? durationSec : 0;
  const bGainByStem = {} as Record<SixStem, number>;
  let aGainMax = 0;
  for (const stem of SIX_STEMS) {
    aGainMax = Math.max(aGainMax, evaluateTrackState(prepared, durationSec, 'a', stem, tailAt).outputGain);
    bGainByStem[stem] = evaluateTrackState(prepared, durationSec, 'b', stem, tailAt).outputGain;
  }
  const bGainValues = SIX_STEMS.map((stem) => bGainByStem[stem]);
  const bGainMin = Math.min(...bGainValues);
  const bGainMax = Math.max(...bGainValues);
  const tailTolerances: Record<V3Param, number> = {
    gain: 0.01,
    hp: 1,
    lp: 100,
    pan: 0.01,
    echo: 0.005,
    reverb: 0.005,
    width: 0.01,
    air: 0.05,
    rate: 0.005,
  };
  const bParamDeviationMax = {} as Record<V3Param, number>;
  const residualBParams: V3Param[] = [];
  const hasBVocals = isFiniteNumber(bVocalStart) && bVocalStart >= 0;
  for (const param of Object.keys(V3_PARAM_DEFAULT) as V3Param[]) {
    const defaultValue = V3_PARAM_DEFAULT[param];
    let deviation = 0;
    if (param === 'width' || param === 'air') {
      const value = sampleDeckBusParam(prepared, 'b', param, tailAt);
      deviation = Math.abs(value - defaultValue);
    } else {
      for (const stem of SIX_STEMS) {
        if (param === 'gain' && !hasBVocals && stem === 'vocals') continue;
        const value = sampleDeckParam(prepared, durationSec, 'b', stem, param, tailAt);
        deviation = Math.max(deviation, Math.abs(value - defaultValue));
      }
    }
    bParamDeviationMax[param] = normalizeZero(deviation);
    if (deviation > tailTolerances[param] + EPS) residualBParams.push(param);
  }
  const tail: PlanTailAudit = {
    atSec: normalizeZero(tailAt),
    aGainMax: normalizeZero(aGainMax),
    bGainByStem,
    bGainMin: normalizeZero(bGainMin),
    bGainMax: normalizeZero(bGainMax),
    bParamDeviationMax,
    residualBParams,
    neutralBParams: residualBParams.length === 0,
  };

  const events = auditEvents(rawPlan, labels, hopSec, durationSec, options.baselineEvents, collector.invalidEventIndexes);
  const validityIssues = [
    ...collector.nonFinite,
    ...collector.outOfRange,
    ...collector.invalidCurves,
    ...collector.structure,
  ];
  const validity: PlanValidityReport = {
    ok: validityIssues.length === 0,
    nonFinite: collector.nonFinite,
    outOfRange: collector.outOfRange,
    invalidCurves: collector.invalidCurves,
    structure: collector.structure,
    issues: validityIssues,
  };

  const hasGap = Object.values(layers).some((item) => item.unintentionalGapSec > EPS);
  const inventsUnavailable = Object.values(layers).some((item) => item.inventsUnavailableContent) ||
    Object.values(tracks).some((item) => item.inventsUnavailableContent);
  const planId = typeof rawPlan['id'] === 'string' ? rawPlan['id'] : '';

  return {
    planId,
    durationSec: normalizeZero(durationSec),
    ok: validity.ok && !hasGap && !inventsUnavailable && !events.introducesUnavailableEvent,
    framing: {
      hopSec,
      frameCount,
      silenceThreshold,
      clippingGainThreshold,
      labelsUsed: Boolean(labels && labels.length > 0),
    },
    validity,
    clippingGain,
    tracks,
    layers,
    vocalOverlap,
    events,
    tail,
  };
}

// ── 可读报告 ───────────────────────────────────────────────────────────────

export function formatPlanAuditReport(report: PlanAuditReport): string {
  const lines: string[] = [];
  lines.push(`Plan ${report.planId || '(unnamed)'} ${report.durationSec.toFixed(2)}s | ${report.ok ? 'OK' : 'CHECK'}`);
  lines.push(
    `validity: nonFinite=${report.validity.nonFinite.length} outOfRange=${report.validity.outOfRange.length} ` +
    `invalidCurve=${report.validity.invalidCurves.length} structure=${report.validity.structure.length}`,
  );
  lines.push(
    `gain risk: potentialClipping=${report.clippingGain.potentialClipping} ` +
    `maxSingle=${report.clippingGain.maxSingleGain.toFixed(2)} maxPair=${report.clippingGain.maxPairedGain.toFixed(2)} ` +
    `frames=${report.clippingGain.exceedFrames}`,
  );
  lines.push('layer    handoff        gap(s)  rawSilent(s)  dip(dB)  cover  paused(s)  overlap(s)');
  for (const layer of FUNCTIONAL_LAYERS) {
    const item = report.layers[layer];
    lines.push(
      `${layer.padEnd(8)} ${item.handoff.padEnd(13)} ${formatSeconds(item.unintentionalGapSec).padStart(6)} ` +
      `${formatSeconds(item.rawSilentSec).padStart(12)}  ${formatDb(item.maxRelativeDipDb).padStart(7)}  ` +
      `${(item.coverage === null ? 'n/a' : item.coverage.toFixed(2)).padStart(5)}  ` +
      `${formatSeconds(item.intentionalPauseSec).padStart(9)}  ${formatSeconds(item.overlapSec).padStart(10)}`,
    );
  }
  lines.push('track    handoff        gap(s)  rawSilent(s)  overlap(s)');
  for (const stem of SIX_STEMS) {
    const item = report.tracks[stem];
    lines.push(
      `${stem.padEnd(8)} ${item.handoff.padEnd(13)} ${formatSeconds(item.unintentionalGapSec).padStart(6)} ` +
      `${formatSeconds(item.rawSilentSec).padStart(12)}  ${formatSeconds(item.overlapSec).padStart(10)}`,
    );
  }
  lines.push(
    `vocal overlap: total=${formatSeconds(report.vocalOverlap.overlapSec)}s ` +
    `unintentional=${formatSeconds(report.vocalOverlap.unintentionalOverlapSec)}s ` +
    `maxGain=${report.vocalOverlap.maxSimultaneousGain.toFixed(2)}`,
  );
  lines.push(
    `events: total=${report.events.total} invalid=${report.events.invalidCount} ` +
    `unavailable=${report.events.unavailableCount} introducedUnavailable=${report.events.introducesUnavailableEvent}`,
  );
  lines.push(
    `tail: A_gain=${report.tail.aGainMax.toFixed(3)} B_gain=[${report.tail.bGainMin.toFixed(3)}, ${report.tail.bGainMax.toFixed(3)}] ` +
    `residual=${report.tail.residualBParams.join(',') || 'none'}`,
  );
  return lines.join('\n');
}

// ── PCM 短时分析 ───────────────────────────────────────────────────────────

/** 单声道或双声道 Float32 PCM。双声道不先做单声道相加，保留真实左右声道功率。 */
export type PcmSignal = Float32Array | readonly Float32Array[];

export interface PcmAnalysisOptions {
  sampleRate: number;
  /** 默认 0.02 s。 */
  hopSec?: number;
  /** 默认 0.06 s（50–80 ms 窗）。 */
  windowSec?: number;
  bandEdgesHz?: Partial<AudioBandEdges>;
  /** 默认 1.0；绝对值达到该值的样本计为削顶。 */
  clippingThreshold?: number;
  /** dB 下限，默认 -120。 */
  dbFloor?: number;
}

export interface PcmClipSample {
  channel: number;
  index: number;
  tSec: number;
  value: number;
}

export interface PcmInvalidSample {
  channel: number;
  index: number;
  tSec: number;
  value: string;
}

export interface PcmFrameMeasurement {
  index: number;
  tSec: number;
  endSec: number;
  sampleStart: number;
  sampleCount: number;
  energy: number;
  rms: number;
  rmsDb: number;
  bands: Record<AudioBandName, number>;
  bandDb: Record<AudioBandName, number>;
  peakAbs: number;
  clippedSamples: number;
  invalidSamples: number;
  valid: boolean;
}

export interface PcmClippingReport {
  threshold: number;
  clipped: boolean;
  clippedSamples: number;
  clippedFrames: number;
  peakAbs: number;
  peakDb: number;
  firstClip: PcmClipSample | null;
}

export interface PcmOverallMeasurement {
  energy: number;
  rms: number;
  rmsDb: number;
  peakAbs: number;
  meanBandEnergy: Record<AudioBandName, number>;
  meanBandDb: Record<AudioBandName, number>;
  loudestFrameSec: number | null;
  loudestFrameDb: number;
  silentFrames: number;
}

export interface PcmAnalysisReport {
  ok: boolean;
  sampleRate: number;
  durationSec: number;
  channels: number;
  samplesPerChannel: number;
  hopSec: number;
  windowSec: number;
  frameCount: number;
  bandEdgesHz: AudioBandEdges;
  dbFloor: number;
  validSamples: boolean;
  invalidSamples: number;
  invalidSampleExamples: PcmInvalidSample[];
  clipping: PcmClippingReport;
  overall: PcmOverallMeasurement;
  frames: PcmFrameMeasurement[];
}

function isFloat32Array(value: unknown): value is Float32Array {
  return value instanceof Float32Array || Object.prototype.toString.call(value) === '[object Float32Array]';
}

function normalizeChannels(signal: PcmSignal): readonly Float32Array[] {
  let channels: readonly Float32Array[];
  if (isFloat32Array(signal)) {
    channels = [signal];
  } else if (Array.isArray(signal) && signal.length >= 1 && signal.length <= 2 && signal.every(isFloat32Array)) {
    channels = signal as readonly Float32Array[];
  } else {
    throw new TypeError('PCM 必须是 Float32Array，或包含 1–2 个 Float32Array 的数组');
  }
  const length = channels[0]!.length;
  for (let i = 1; i < channels.length; i += 1) {
    if (channels[i]!.length !== length) throw new RangeError('双声道样本数必须一致');
  }
  return channels;
}

function zeroBands(): Record<AudioBandName, number> {
  return { low: 0, lowMid: 0, highMid: 0, high: 0 };
}

function normalizeBandEdges(partial?: Partial<AudioBandEdges>): AudioBandEdges {
  const out: AudioBandEdges = {
    low: partial?.low ?? DEFAULT_AUDIO_BAND_EDGES.low,
    lowMid: partial?.lowMid ?? DEFAULT_AUDIO_BAND_EDGES.lowMid,
    highMid: partial?.highMid ?? DEFAULT_AUDIO_BAND_EDGES.highMid,
    high: partial?.high ?? DEFAULT_AUDIO_BAND_EDGES.high,
  };
  for (const band of AUDIO_BAND_NAMES) {
    const edge = out[band];
    if (!Array.isArray(edge) || edge.length !== 2) throw new RangeError(`${band} 频段必须为 [lo, hi]`);
    const lo = edge[0];
    const hi = edge[1];
    if (!isFiniteNumber(lo) || !isFiniteNumber(hi) || lo < 0 || hi <= lo) {
      throw new RangeError(`${band} 频段必须满足 0 <= lo < hi`);
    }
  }
  return out;
}

function nextPowerOfTwo(value: number): number {
  let size = 2;
  while (size < value) size <<= 1;
  return size;
}

interface FftTables {
  size: number;
  reverse: Uint32Array;
  cos: Float64Array;
  sin: Float64Array;
}

function createFftTables(size: number): FftTables {
  const reverse = new Uint32Array(size);
  let bits = 0;
  for (let n = size; n > 1; n >>>= 1) bits += 1;
  for (let i = 0; i < size; i += 1) {
    let x = i;
    let reversed = 0;
    for (let bit = 0; bit < bits; bit += 1) {
      reversed = (reversed << 1) | (x & 1);
      x >>>= 1;
    }
    reverse[i] = reversed;
  }
  const cos = new Float64Array(size / 2);
  const sin = new Float64Array(size / 2);
  for (let k = 0; k < size / 2; k += 1) {
    const angle = (2 * Math.PI * k) / size;
    cos[k] = Math.cos(angle);
    sin[k] = -Math.sin(angle);
  }
  return { size, reverse, cos, sin };
}

function fftInPlace(re: Float64Array, im: Float64Array, tables: FftTables): void {
  const { size, reverse, cos, sin } = tables;
  for (let i = 0; i < size; i += 1) {
    const j = reverse[i]!;
    if (j <= i) continue;
    const tr = re[i]!;
    const ti = im[i]!;
    re[i] = re[j]!;
    im[i] = im[j]!;
    re[j] = tr;
    im[j] = ti;
  }
  for (let length = 2; length <= size; length <<= 1) {
    const half = length >> 1;
    const step = size / length;
    for (let offset = 0; offset < size; offset += length) {
      for (let j = 0; j < half; j += 1) {
        const rootIndex = Math.floor(j * step);
        const wr = cos[rootIndex]!;
        const wi = sin[rootIndex]!;
        const evenIndex = offset + j;
        const oddIndex = evenIndex + half;
        const oddR = re[oddIndex]!;
        const oddI = im[oddIndex]!;
        const vr = oddR * wr - oddI * wi;
        const vi = oddR * wi + oddI * wr;
        const ur = re[evenIndex]!;
        const ui = im[evenIndex]!;
        re[evenIndex] = ur + vr;
        im[evenIndex] = ui + vi;
        re[oddIndex] = ur - vr;
        im[oddIndex] = ui - vi;
      }
    }
  }
}

function fillHannWindow(target: Float64Array, length: number): void {
  if (length <= 2) {
    for (let n = 0; n < length; n += 1) target[n] = 1;
    return;
  }
  for (let n = 0; n < length; n += 1) {
    target[n] = 0.5 * (1 - Math.cos((2 * Math.PI * n) / (length - 1)));
  }
}

/** 按 20 ms hop / 60 ms 窗测量能量、RMS 电平、四段频谱能量、峰值与削顶。 */
export function analyzePcm(signal: PcmSignal, options: PcmAnalysisOptions): PcmAnalysisReport {
  if (!options || !isFiniteNumber(options.sampleRate) || options.sampleRate <= 0) {
    throw new RangeError('sampleRate 必须为正有限数值');
  }
  const sampleRate = options.sampleRate;
  const requestedHop = options.hopSec ?? MIX_AUDIT_HOP_SEC;
  const requestedWindow = options.windowSec ?? MIX_AUDIT_WINDOW_SEC;
  const clippingThreshold = options.clippingThreshold ?? MIX_AUDIT_CLIPPING_THRESHOLD;
  const dbFloor = options.dbFloor ?? MIX_AUDIT_DB_FLOOR;
  if (!isFiniteNumber(requestedHop) || requestedHop <= 0) throw new RangeError('hopSec 必须为正有限数值');
  if (!isFiniteNumber(requestedWindow) || requestedWindow <= 0) throw new RangeError('windowSec 必须为正有限数值');
  if (!isFiniteNumber(clippingThreshold) || clippingThreshold <= 0) {
    throw new RangeError('clippingThreshold 必须为正有限数值');
  }
  if (!isFiniteNumber(dbFloor) || dbFloor >= 0) throw new RangeError('dbFloor 必须为负有限数值');

  const channels = normalizeChannels(signal);
  const channelCount = channels.length;
  const samplesPerChannel = channels[0]!.length;
  const durationSec = samplesPerChannel / sampleRate;
  const hopSamples = Math.max(1, Math.round(requestedHop * sampleRate));
  const windowSamples = Math.max(1, Math.round(requestedWindow * sampleRate));
  const actualHopSec = hopSamples / sampleRate;
  const actualWindowSec = windowSamples / sampleRate;
  const bandEdgesHz = normalizeBandEdges(options.bandEdgesHz);

  const sanitized: Float64Array[] = new Array(channelCount);
  const invalidSampleExamples: PcmInvalidSample[] = [];
  let invalidSamples = 0;
  let clippedSamples = 0;
  let peakAbs = 0;
  let firstClip: PcmClipSample | null = null;
  let totalSquares = 0;

  for (let ch = 0; ch < channelCount; ch += 1) {
    const input = channels[ch]!;
    const clean = new Float64Array(samplesPerChannel);
    sanitized[ch] = clean;
    for (let i = 0; i < samplesPerChannel; i += 1) {
      const raw = input[i]!;
      if (!Number.isFinite(raw)) {
        invalidSamples += 1;
        if (invalidSampleExamples.length < 8) {
          invalidSampleExamples.push({
            channel: ch,
            index: i,
            tSec: normalizeZero(i / sampleRate),
            value: Number.isNaN(raw) ? 'NaN' : raw > 0 ? '+Infinity' : '-Infinity',
          });
        }
        clean[i] = 0;
        continue;
      }
      const abs = Math.abs(raw);
      if (abs > peakAbs) peakAbs = abs;
      if (abs >= clippingThreshold) {
        clippedSamples += 1;
        if (!firstClip) {
          firstClip = { channel: ch, index: i, tSec: normalizeZero(i / sampleRate), value: raw };
        }
      }
      clean[i] = raw;
      totalSquares += raw * raw;
    }
  }

  const overallEnergy = samplesPerChannel > 0 && channelCount > 0
    ? totalSquares / (samplesPerChannel * channelCount)
    : 0;
  const overallRms = Math.sqrt(Math.max(0, overallEnergy));
  const frameCount = samplesPerChannel > 0 ? Math.ceil(samplesPerChannel / hopSamples) : 0;
  const frames: PcmFrameMeasurement[] = [];
  let clippedFrames = 0;
  let silentFrames = 0;
  const meanBandEnergy = zeroBands();
  let loudestFrameSec: number | null = null;
  let loudestFrameEnergy = -1;

  if (frameCount > 0) {
    const fftSize = nextPowerOfTwo(windowSamples);
    const fft = createFftTables(fftSize);
    const hann = new Float64Array(windowSamples);
    fillHannWindow(hann, windowSamples);
    const halfBins = fftSize / 2;
    const binBand = new Int8Array(halfBins + 1);
    binBand.fill(-1);
    const binWeight = new Float64Array(halfBins + 1);
    for (let k = 0; k <= halfBins; k += 1) {
      binWeight[k] = k === 0 || k === halfBins ? 1 : 2;
      const frequency = (k * sampleRate) / fftSize;
      for (let b = 0; b < AUDIO_BAND_NAMES.length; b += 1) {
        const [lo, hi] = bandEdgesHz[AUDIO_BAND_NAMES[b]!];
        const inBand = frequency >= lo - 1e-9 && (b === AUDIO_BAND_NAMES.length - 1 ? frequency <= hi + 1e-9 : frequency < hi - 1e-9);
        if (inBand) {
          binBand[k] = b;
          break;
        }
      }
    }

    const re = new Float64Array(fftSize);
    const im = new Float64Array(fftSize);
    const bandSpectrum = [0, 0, 0, 0];

    for (let frameIndex = 0; frameIndex < frameCount; frameIndex += 1) {
      const sampleStart = frameIndex * hopSamples;
      const sampleCount = Math.min(windowSamples, samplesPerChannel - sampleStart);
      let frameSquares = 0;
      const frameWindow = sampleCount === windowSamples ? hann : new Float64Array(sampleCount);
      if (sampleCount !== windowSamples) fillHannWindow(frameWindow, sampleCount);
      let frameWindowSq = 0;
      for (let n = 0; n < sampleCount; n += 1) frameWindowSq += frameWindow[n]! * frameWindow[n]!;
      const spectralScale = frameWindowSq > 0 ? 1 / (fftSize * frameWindowSq * channelCount) : 0;
      let frameInvalid = 0;
      let frameClipped = 0;
      let framePeak = 0;
      bandSpectrum[0] = 0;
      bandSpectrum[1] = 0;
      bandSpectrum[2] = 0;
      bandSpectrum[3] = 0;

      for (let ch = 0; ch < channelCount; ch += 1) {
        const input = channels[ch]!;
        const clean = sanitized[ch]!;
        re.fill(0);
        im.fill(0);
        for (let n = 0; n < sampleCount; n += 1) {
          const index = sampleStart + n;
          const raw = input[index]!;
          if (!Number.isFinite(raw)) {
            frameInvalid += 1;
          } else {
            const abs = Math.abs(raw);
            if (abs > framePeak) framePeak = abs;
            if (abs >= clippingThreshold) frameClipped += 1;
          }
          const value = clean[index]!;
          frameSquares += value * value;
          re[n] = value * frameWindow[n]!;
        }
        fftInPlace(re, im, fft);
        for (let k = 0; k <= halfBins; k += 1) {
          const bandIndex = binBand[k]!;
          if (bandIndex < 0) continue;
          const power = (re[k]! * re[k]! + im[k]! * im[k]!) * binWeight[k]!;
          bandSpectrum[bandIndex] = bandSpectrum[bandIndex]! + power;
        }
      }

      const energy = sampleCount > 0 ? frameSquares / (sampleCount * channelCount) : 0;
      const rms = Math.sqrt(Math.max(0, energy));
      const bands = zeroBands();
      const bandDb = zeroBands();
      for (let b = 0; b < AUDIO_BAND_NAMES.length; b += 1) {
        const name = AUDIO_BAND_NAMES[b]!;
        const value = Math.max(0, bandSpectrum[b]! * spectralScale);
        bands[name] = value;
        bandDb[name] = energyToDb(value, dbFloor);
        meanBandEnergy[name] += value;
      }
      if (frameClipped > 0) clippedFrames += 1;
      if (energy <= 1e-12) silentFrames += 1;
      if (energy > loudestFrameEnergy) {
        loudestFrameEnergy = energy;
        loudestFrameSec = normalizeZero(sampleStart / sampleRate);
      }
      frames.push({
        index: frameIndex,
        tSec: normalizeZero(sampleStart / sampleRate),
        endSec: normalizeZero((sampleStart + sampleCount) / sampleRate),
        sampleStart,
        sampleCount,
        energy: normalizeZero(energy),
        rms: normalizeZero(rms),
        rmsDb: linearToDb(rms, dbFloor),
        bands,
        bandDb,
        peakAbs: normalizeZero(framePeak),
        clippedSamples: frameClipped,
        invalidSamples: frameInvalid,
        valid: frameInvalid === 0,
      });
    }

    if (frameCount > 0) {
      for (const band of AUDIO_BAND_NAMES) meanBandEnergy[band] /= frameCount;
    }
  }

  const meanBandDb = zeroBands();
  for (const band of AUDIO_BAND_NAMES) meanBandDb[band] = energyToDb(meanBandEnergy[band], dbFloor);
  const clipping: PcmClippingReport = {
    threshold: clippingThreshold,
    clipped: clippedSamples > 0,
    clippedSamples,
    clippedFrames,
    peakAbs: normalizeZero(peakAbs),
    peakDb: linearToDb(peakAbs, dbFloor),
    firstClip: firstClip ? { ...firstClip } : null,
  };

  return {
    ok: invalidSamples === 0 && clippedSamples === 0,
    sampleRate,
    durationSec: normalizeZero(durationSec),
    channels: channelCount,
    samplesPerChannel,
    hopSec: actualHopSec,
    windowSec: actualWindowSec,
    frameCount,
    bandEdgesHz,
    dbFloor,
    validSamples: invalidSamples === 0,
    invalidSamples,
    invalidSampleExamples,
    clipping,
    overall: {
      energy: normalizeZero(overallEnergy),
      rms: normalizeZero(overallRms),
      rmsDb: linearToDb(overallRms, dbFloor),
      peakAbs: normalizeZero(peakAbs),
      meanBandEnergy,
      meanBandDb,
      loudestFrameSec,
      loudestFrameDb: energyToDb(Math.max(0, loudestFrameEnergy), dbFloor),
      silentFrames,
    },
    frames,
  };
}

// ── 带标签的过渡成片测量 ───────────────────────────────────────────────────

export interface SupportReferenceWindows {
  beforeSec?: readonly [number, number];
  afterSec?: readonly [number, number];
}

export interface TransitionPcmInput {
  sampleRate: number;
  mixed: PcmSignal;
  /** 可分的来源信号；用于低频双源叠加与尾段增益最小二乘估计。 */
  sourceA?: PcmSignal;
  sourceB?: PcmSignal;
  labels?: readonly MixAuditFrameLabel[];
  hopSec?: number;
  windowSec?: number;
  bandEdgesHz?: Partial<AudioBandEdges>;
  lowBandHz?: readonly [number, number];
  clippingThreshold?: number;
  dbFloor?: number;
  layerMetrics?: Partial<Record<FunctionalLayer, PcmMetric>>;
  /** 未指定时，在每段 expectedSupport 区间内取首尾各约 80 ms 的中位数作两侧支撑。 */
  supportReferences?: Partial<Record<FunctionalLayer, SupportReferenceWindows>>;
  silenceFloorDbfs?: number;
  dipToleranceDb?: number;
  lowActiveDbfs?: number;
  maxUnintentionalGapSec?: number;
  maxRelativeDipDb?: number;
  maxLowOverlapSec?: number;
  tailWindowSec?: number;
  tailExpectedGainA?: number;
  tailExpectedGainB?: number;
  tailGainToleranceDb?: number;
  tailAGainTolerance?: number;
}

export interface TransitionLayerReport {
  layer: FunctionalLayer;
  metric: PcmMetric;
  rawSilentSec: number;
  expectedSupportSec: number;
  intentionalPauseSec: number;
  unintentionalGapSec: number;
  maxGapSec: number;
  shortfallSec: number;
  coverage: number | null;
  supportBeforeDb: number | null;
  supportAfterDb: number | null;
  maxRelativeDipDb: number | null;
  maxDipAtSec: number | null;
  minRelativeLevelDb: number | null;
  rawSilentIntervals: AuditInterval[];
  intentionalPauseIntervals: AuditInterval[];
  unintentionalGapIntervals: AuditInterval[];
  shortfallIntervals: AuditInterval[];
}

export interface LowFrequencyOverlapReport {
  available: boolean;
  reason: string | null;
  lowBandHz: readonly [number, number];
  activeThresholdDbfs: number;
  overlapSec: number;
  overlapPeakAtSec: number | null;
  overlapPeakEnergy: number | null;
  overlapPeakDb: number | null;
  maxCombinedToSourceDb: number | null;
  maxConstructiveCoherenceDb: number | null;
  maxDestructiveCoherenceDb: number | null;
  minCoherenceDb: number | null;
  maxCoherenceDb: number | null;
  aActiveSec: number;
  bActiveSec: number;
  bothActiveSec: number;
  aOnlySec: number;
  bOnlySec: number;
  bTakeoverAtSec: number | null;
  bActiveInTail: boolean | null;
  overlapIntervals: AuditInterval[];
}

export type TailGainMethod =
  | 'two-source-ls'
  | 'b-projection'
  | 'a-projection'
  | 'b-fallback'
  | 'a-fallback'
  | 'unavailable';

export interface TailGainReport {
  windowStartSec: number;
  windowEndSec: number;
  sampleStart: number;
  sampleCount: number;
  tailEnergy: number;
  tailRms: number;
  tailRmsDb: number;
  method: TailGainMethod;
  estimatedGainA: number | null;
  estimatedGainB: number | null;
  estimatedGainADb: number | null;
  estimatedGainBDb: number | null;
  /** 主交接对象的尾段剩余增益；有 sourceB 时等于 estimatedGainB。 */
  remainingGain: number | null;
  remainingGainDb: number | null;
  expectedGainA: number;
  expectedGainB: number;
  bGainErrorDb: number | null;
  bGainMatchesExpected: boolean | null;
  aGainExcess: number | null;
  aGainMatchesExpected: boolean | null;
  fitResidualRatio: number | null;
}

export interface TransitionPcmVerdict {
  pass: boolean;
  failures: string[];
  thresholds: {
    silenceFloorDbfs: number;
    dipToleranceDb: number;
    lowActiveDbfs: number;
    maxUnintentionalGapSec: number;
    maxRelativeDipDb: number;
    maxLowOverlapSec: number | null;
    tailGainToleranceDb: number;
    tailAGainTolerance: number;
  };
}

export interface TransitionPcmReport {
  ok: boolean;
  sampleRate: number;
  durationSec: number;
  hopSec: number;
  windowSec: number;
  mixed: PcmAnalysisReport;
  sources: {
    a: PcmAnalysisReport | null;
    b: PcmAnalysisReport | null;
  };
  layers: Record<FunctionalLayer, TransitionLayerReport>;
  lowOverlap: LowFrequencyOverlapReport;
  tail: TailGainReport;
  verdict: TransitionPcmVerdict;
}

function normalizeMetric(metric: PcmMetric | undefined, fallback: PcmMetric): PcmMetric {
  if (metric === 'full') return metric;
  if (typeof metric === 'string') {
    return (AUDIO_BAND_NAMES as readonly string[]).includes(metric) ? metric as AudioBandName : fallback;
  }
  if (Array.isArray(metric)) {
    const valid = metric.filter((item): item is AudioBandName =>
      typeof item === 'string' && (AUDIO_BAND_NAMES as readonly string[]).includes(item),
    );
    if (valid.length > 0) return valid;
  }
  return fallback;
}

function normalizeLayerMetrics(
  overrides?: Partial<Record<FunctionalLayer, PcmMetric>>,
): Record<FunctionalLayer, PcmMetric> {
  const out = {} as Record<FunctionalLayer, PcmMetric>;
  for (const layer of FUNCTIONAL_LAYERS) {
    out[layer] = normalizeMetric(overrides?.[layer], DEFAULT_LAYER_PCM_METRICS[layer]);
  }
  return out;
}

function frameMetricEnergy(frame: PcmFrameMeasurement, metric: PcmMetric): number {
  if (metric === 'full') return frame.energy;
  if (typeof metric === 'string') return frame.bands[metric];
  let sum = 0;
  for (const band of metric) sum += frame.bands[band];
  return sum;
}

function windowReferenceEnergy(
  frames: readonly PcmFrameMeasurement[],
  energies: readonly number[],
  expected: readonly number[],
  window: readonly [number, number] | undefined,
  hopSec: number,
): number | null {
  if (!window || window.length !== 2) return null;
  const start = window[0];
  const end = window[1];
  if (!isFiniteNumber(start) || !isFiniteNumber(end) || end <= start) return null;
  const values: number[] = [];
  for (let i = 0; i < frames.length; i += 1) {
    const t = frames[i]!.tSec;
    if (t + hopSec <= start + EPS || t >= end - EPS) continue;
    const exp = expected[i]! > 0 ? expected[i]! : 1;
    values.push(energies[i]! / (exp * exp));
  }
  if (values.length === 0) return null;
  return percentile(values, 0.75);
}

function measureLayerPcm(
  layer: FunctionalLayer,
  metric: PcmMetric,
  mixed: PcmAnalysisReport,
  resolvedLabels: readonly ResolvedFrameLabel[],
  silenceFloorDbfs: number,
  dipToleranceDb: number,
  referenceWindows: SupportReferenceWindows | undefined,
): TransitionLayerReport {
  const frames = mixed.frames;
  const count = frames.length;
  const energies = new Array<number>(count);
  const dbfs = new Array<number>(count);
  const expectedValues = new Array<number>(count);
  const pauseFlags = new Array<boolean>(count);
  const rawSilentFlags = new Array<boolean>(count);
  const gapFlags = new Array<boolean>(count).fill(false);
  const shortfallFlags = new Array<boolean>(count).fill(false);
  const durations = new Array<number>(count);
  const reasons = new Array<readonly string[]>(count);

  for (let i = 0; i < count; i += 1) {
    const frame = frames[i]!;
    const label = resolvedLabels[i]!;
    const energy = Math.max(0, frameMetricEnergy(frame, metric));
    energies[i] = energy;
    dbfs[i] = energyToDb(energy, mixed.dbFloor);
    expectedValues[i] = label.expectedSupport[layer] ?? 0;
    pauseFlags[i] = label.intentionalPause.has(layer);
    rawSilentFlags[i] = dbfs[i]! < silenceFloorDbfs - EPS;
    durations[i] = Math.max(0, Math.min(mixed.hopSec, mixed.durationSec - frame.tSec));
    reasons[i] = label.reasons;
  }

  const times = frames.map((frame) => frame.tSec);
  const spans: Array<{ start: number; end: number }> = [];
  let spanStart = -1;
  for (let i = 0; i <= count; i += 1) {
    const active = i < count && expectedValues[i]! > 0;
    if (active && spanStart < 0) spanStart = i;
    if (!active && spanStart >= 0) {
      spans.push({ start: spanStart, end: i - 1 });
      spanStart = -1;
    }
  }

  const anchorFrames = Math.max(2, Math.round(0.08 / mixed.hopSec));
  const explicitBefore = windowReferenceEnergy(frames, energies, expectedValues, referenceWindows?.beforeSec, mixed.hopSec);
  const explicitAfter = windowReferenceEnergy(frames, energies, expectedValues, referenceWindows?.afterSec, mixed.hopSec);
  const spanReferences = new Array<number | null>(spans.length).fill(null);
  let supportBeforeDb: number | null = explicitBefore !== null && explicitBefore > 0
    ? energyToDb(explicitBefore, mixed.dbFloor)
    : null;
  let supportAfterDb: number | null = explicitAfter !== null && explicitAfter > 0
    ? energyToDb(explicitAfter, mixed.dbFloor)
    : null;

  for (let s = 0; s < spans.length; s += 1) {
    const span = spans[s]!;
    const scored: number[] = [];
    for (let i = span.start; i <= span.end; i += 1) {
      if (!pauseFlags[i]) scored.push(i);
    }
    let before = explicitBefore;
    let after = explicitAfter;
    if (before === null || after === null) {
      const k = Math.min(anchorFrames, scored.length);
      const firstFrames = scored.slice(0, k);
      const lastFrames = scored.slice(-k);
      if (k > 0 && before === null) {
        before = median(firstFrames.map((i) => energies[i]! / Math.pow(expectedValues[i]!, 2)));
      }
      if (k > 0 && after === null) {
        after = median(lastFrames.map((i) => energies[i]! / Math.pow(expectedValues[i]!, 2)));
      }
    }
    let reference: number | null = null;
    if (before !== null && after !== null && before > 0 && after > 0) reference = Math.sqrt(before * after);
    else if (before !== null && before > 0) reference = before;
    else if (after !== null && after > 0) reference = after;
    spanReferences[s] = reference;

    if (supportBeforeDb === null && before !== null && before > 0) supportBeforeDb = energyToDb(before, mixed.dbFloor);
    if (after !== null && after > 0) supportAfterDb = energyToDb(after, mixed.dbFloor);
  }

  let expectedSupportSec = 0;
  let intentionalPauseSec = 0;
  let comparableSec = 0;
  let coveredSec = 0;
  let maxRelativeDipDb: number | null = null;
  let maxDipAtSec: number | null = null;
  let minRelativeLevelDb: number | null = null;

  for (let s = 0; s < spans.length; s += 1) {
    const span = spans[s]!;
    const reference = spanReferences[s];
    for (let i = span.start; i <= span.end; i += 1) {
      if (pauseFlags[i]) continue;
      const duration = durations[i]!;
      expectedSupportSec += duration;
      gapFlags[i] = rawSilentFlags[i] === true;
      if (reference !== null && reference > 0) {
        const target = reference * Math.pow(expectedValues[i]!, 2);
        const relativeDb = energyRatioToDb(energies[i]!, target, mixed.dbFloor);
        if (relativeDb !== null) {
          comparableSec += duration;
          const dipDb = Math.max(0, -relativeDb);
          if (maxRelativeDipDb === null || dipDb > maxRelativeDipDb) {
            maxRelativeDipDb = dipDb;
            maxDipAtSec = times[i]!;
          }
          minRelativeLevelDb = minRelativeLevelDb === null ? relativeDb : Math.min(minRelativeLevelDb, relativeDb);
          if (dipDb > dipToleranceDb + EPS) shortfallFlags[i] = true;
          else coveredSec += duration;
        }
      }
    }
  }
  for (let i = 0; i < count; i += 1) {
    if (pauseFlags[i]) intentionalPauseSec += durations[i]!;
  }

  const rawSilentIntervals = buildIntervals(times, durations, rawSilentFlags, 'silence', reasons);
  const intentionalPauseIntervals = buildIntervals(times, durations, pauseFlags, 'intentional-pause', reasons);
  const unintentionalGapIntervals = buildIntervals(times, durations, gapFlags, 'unintentional-gap', reasons);
  const shortfallIntervals = buildIntervals(times, durations, shortfallFlags, 'shortfall', reasons);
  const maxGapSec = unintentionalGapIntervals.reduce((max, item) => Math.max(max, item.durationSec), 0);

  return {
    layer,
    metric,
    rawSilentSec: normalizeZero(sumFlagDuration(rawSilentFlags, durations)),
    expectedSupportSec: normalizeZero(expectedSupportSec),
    intentionalPauseSec: normalizeZero(intentionalPauseSec),
    unintentionalGapSec: normalizeZero(sumFlagDuration(gapFlags, durations)),
    maxGapSec: normalizeZero(maxGapSec),
    shortfallSec: normalizeZero(sumFlagDuration(shortfallFlags, durations)),
    coverage: comparableSec > 0 ? coveredSec / comparableSec : null,
    supportBeforeDb,
    supportAfterDb,
    maxRelativeDipDb: comparableSec > 0 ? normalizeZero(maxRelativeDipDb ?? 0) : null,
    maxDipAtSec,
    minRelativeLevelDb,
    rawSilentIntervals,
    intentionalPauseIntervals,
    unintentionalGapIntervals,
    shortfallIntervals,
  };
}

function emptyLowOverlapReport(
  lowBandHz: readonly [number, number],
  activeThresholdDbfs: number,
  reason: string,
): LowFrequencyOverlapReport {
  return {
    available: false,
    reason,
    lowBandHz,
    activeThresholdDbfs,
    overlapSec: 0,
    overlapPeakAtSec: null,
    overlapPeakEnergy: null,
    overlapPeakDb: null,
    maxCombinedToSourceDb: null,
    maxConstructiveCoherenceDb: null,
    maxDestructiveCoherenceDb: null,
    minCoherenceDb: null,
    maxCoherenceDb: null,
    aActiveSec: 0,
    bActiveSec: 0,
    bothActiveSec: 0,
    aOnlySec: 0,
    bOnlySec: 0,
    bTakeoverAtSec: null,
    bActiveInTail: null,
    overlapIntervals: [],
  };
}

function measureLowOverlap(
  mixed: PcmAnalysisReport,
  sourceA: PcmAnalysisReport | null,
  sourceB: PcmAnalysisReport | null,
  resolvedLabels: readonly ResolvedFrameLabel[],
  lowActiveDbfs: number,
): LowFrequencyOverlapReport {
  const lowBandHz = mixed.bandEdgesHz.low;
  if (!sourceA || !sourceB) {
    return emptyLowOverlapReport(lowBandHz, lowActiveDbfs, '需要同时提供 sourceA 与 sourceB');
  }
  if (sourceA.frames.length !== mixed.frames.length || sourceB.frames.length !== mixed.frames.length) {
    return emptyLowOverlapReport(lowBandHz, lowActiveDbfs, '来源信号与成片帧数不一致');
  }

  const count = mixed.frames.length;
  const times = mixed.frames.map((frame) => frame.tSec);
  const durations = mixed.frames.map((frame) => Math.max(0, Math.min(mixed.hopSec, mixed.durationSec - frame.tSec)));
  const overlapFlags = new Array<boolean>(count).fill(false);
  const aActiveFlags = new Array<boolean>(count).fill(false);
  const bActiveFlags = new Array<boolean>(count).fill(false);
  let overlapPeakAtSec: number | null = null;
  let overlapPeakEnergy: number | null = null;
  let maxCombinedToSourceDb: number | null = null;
  let maxConstructiveCoherenceDb: number | null = null;
  let maxDestructiveCoherenceDb: number | null = null;
  let minCoherenceDb: number | null = null;
  let maxCoherenceDb: number | null = null;
  let bTakeoverAtSec: number | null = null;
  let sawLowA = false;
  const fullWindowSamples = Math.round(mixed.windowSec * mixed.sampleRate);

  for (let i = 0; i < count; i += 1) {
    const lowA = Math.max(0, sourceA.frames[i]!.bands.low);
    const lowB = Math.max(0, sourceB.frames[i]!.bands.low);
    const aDb = energyToDb(lowA, mixed.dbFloor);
    const bDb = energyToDb(lowB, mixed.dbFloor);
    const aActive = aDb >= lowActiveDbfs - EPS;
    const bActive = bDb >= lowActiveDbfs - EPS;
    aActiveFlags[i] = aActive;
    bActiveFlags[i] = bActive;
    if (aActive) sawLowA = true;
    if (bActive && !aActive && sawLowA && bTakeoverAtSec === null) bTakeoverAtSec = times[i]!;

    const paused = resolvedLabels[i]?.intentionalPause.has('low') === true;
    if (aActive && bActive && !paused) {
      overlapFlags[i] = true;
      // 末尾不足一个完整窗的帧分辨率不同，只让完整窗参与相干度/峰值比较。
      const spectralReliable = count === 1 || mixed.frames[i]!.sampleCount >= fullWindowSamples - 1;
      if (spectralReliable) {
        const mixLow = Math.max(0, mixed.frames[i]!.bands.low);
        if (overlapPeakEnergy === null || mixLow > overlapPeakEnergy) {
          overlapPeakEnergy = mixLow;
          overlapPeakAtSec = times[i]!;
        }
        const coherence = energyRatioToDb(mixLow, lowA + lowB, mixed.dbFloor)!;
        const combinedToSource = energyRatioToDb(mixLow, Math.max(lowA, lowB), mixed.dbFloor)!;
        const destructive = Math.max(0, -coherence);
        if (maxCombinedToSourceDb === null || combinedToSource > maxCombinedToSourceDb) maxCombinedToSourceDb = combinedToSource;
        if (maxConstructiveCoherenceDb === null || coherence > maxConstructiveCoherenceDb) maxConstructiveCoherenceDb = coherence;
        if (maxDestructiveCoherenceDb === null || destructive > maxDestructiveCoherenceDb) maxDestructiveCoherenceDb = destructive;
        if (minCoherenceDb === null || coherence < minCoherenceDb) minCoherenceDb = coherence;
        if (maxCoherenceDb === null || coherence > maxCoherenceDb) maxCoherenceDb = coherence;
      }
    }
  }

  const overlapIntervals = buildIntervals(times, durations, overlapFlags, 'low-overlap');
  const bothActiveSec = sumFlagDuration(overlapFlags, durations);
  const aOnlyFlags = aActiveFlags.map((value, index) => value && !bActiveFlags[index]);
  const bOnlyFlags = bActiveFlags.map((value, index) => value && !aActiveFlags[index]);
  const lastB = count > 0 ? bActiveFlags[count - 1] === true : null;

  return {
    available: true,
    reason: null,
    lowBandHz,
    activeThresholdDbfs: lowActiveDbfs,
    overlapSec: normalizeZero(bothActiveSec),
    overlapPeakAtSec,
    overlapPeakEnergy: overlapPeakEnergy === null ? null : normalizeZero(overlapPeakEnergy),
    overlapPeakDb: overlapPeakEnergy === null ? null : energyToDb(overlapPeakEnergy, mixed.dbFloor),
    maxCombinedToSourceDb,
    maxConstructiveCoherenceDb,
    maxDestructiveCoherenceDb,
    minCoherenceDb,
    maxCoherenceDb,
    aActiveSec: normalizeZero(sumFlagDuration(aActiveFlags, durations)),
    bActiveSec: normalizeZero(sumFlagDuration(bActiveFlags, durations)),
    bothActiveSec: normalizeZero(bothActiveSec),
    aOnlySec: normalizeZero(sumFlagDuration(aOnlyFlags, durations)),
    bOnlySec: normalizeZero(sumFlagDuration(bOnlyFlags, durations)),
    bTakeoverAtSec,
    bActiveInTail: lastB,
    overlapIntervals,
  };
}

function estimateTailGains(
  mixedChannels: readonly Float32Array[],
  sourceAChannels: readonly Float32Array[] | undefined,
  sourceBChannels: readonly Float32Array[] | undefined,
  sampleRate: number,
  tailWindowSec: number,
  expectedGainA: number,
  expectedGainB: number,
  toleranceDb: number,
  aTolerance: number,
  dbFloor: number,
): TailGainReport {
  const length = mixedChannels[0]!.length;
  const channelCount = mixedChannels.length;
  const tailSamples = Math.max(1, Math.round(tailWindowSec * sampleRate));
  const sampleStart = Math.max(0, length - tailSamples);
  const sampleCount = Math.max(0, length - sampleStart);
  const windowStartSec = sampleStart / sampleRate;
  const windowEndSec = length / sampleRate;

  let mixSquares = 0;
  let sAA = 0;
  let sBB = 0;
  let sAB = 0;
  let mYA = 0;
  let mYB = 0;
  for (let ch = 0; ch < channelCount; ch += 1) {
    for (let i = sampleStart; i < length; i += 1) {
      const rawMix = mixedChannels[ch]![i]!;
      const mix = Number.isFinite(rawMix) ? rawMix : 0;
      mixSquares += mix * mix;
      if (sourceAChannels) {
        const rawA = sourceAChannels[ch]![i]!;
        const a = Number.isFinite(rawA) ? rawA : 0;
        sAA += a * a;
        mYA += mix * a;
        if (sourceBChannels) {
          const rawB = sourceBChannels[ch]![i]!;
          const b = Number.isFinite(rawB) ? rawB : 0;
          sBB += b * b;
          sAB += a * b;
          mYB += mix * b;
        }
      } else if (sourceBChannels) {
        const rawB = sourceBChannels[ch]![i]!;
        const b = Number.isFinite(rawB) ? rawB : 0;
        sBB += b * b;
        mYB += mix * b;
      }
    }
  }

  const tailEnergy = sampleCount > 0 ? mixSquares / (sampleCount * channelCount) : 0;
  const tailRms = Math.sqrt(Math.max(0, tailEnergy));
  let method: TailGainMethod = 'unavailable';
  let estimatedGainA: number | null = null;
  let estimatedGainB: number | null = null;
  const energyFloor = 1e-18;

  if (sourceAChannels && sourceBChannels) {
    const determinant = sAA * sBB - sAB * sAB;
    const product = sAA * sBB;
    if (sAA > energyFloor && sBB > energyFloor && determinant > 1e-8 * Math.max(product, energyFloor)) {
      estimatedGainA = (mYA * sBB - mYB * sAB) / determinant;
      estimatedGainB = (mYB * sAA - mYA * sAB) / determinant;
      method = 'two-source-ls';
    } else if (sBB > energyFloor) {
      estimatedGainB = mYB / sBB;
      method = 'b-fallback';
    } else if (sAA > energyFloor) {
      estimatedGainA = mYA / sAA;
      method = 'a-fallback';
    }
  } else if (sourceBChannels && sBB > energyFloor) {
    estimatedGainB = mYB / sBB;
    method = 'b-projection';
  } else if (sourceAChannels && sAA > energyFloor) {
    estimatedGainA = mYA / sAA;
    method = 'a-projection';
  }

  let fitResidualRatio: number | null = null;
  if (method !== 'unavailable') {
    let residualSquares = 0;
    for (let ch = 0; ch < channelCount; ch += 1) {
      for (let i = sampleStart; i < length; i += 1) {
        const rawMix = mixedChannels[ch]![i]!;
        const mix = Number.isFinite(rawMix) ? rawMix : 0;
        let estimate = 0;
        if (estimatedGainA !== null && sourceAChannels) {
          const rawA = sourceAChannels[ch]![i]!;
          estimate += estimatedGainA * (Number.isFinite(rawA) ? rawA : 0);
        }
        if (estimatedGainB !== null && sourceBChannels) {
          const rawB = sourceBChannels[ch]![i]!;
          estimate += estimatedGainB * (Number.isFinite(rawB) ? rawB : 0);
        }
        const residual = mix - estimate;
        residualSquares += residual * residual;
      }
    }
    fitResidualRatio = mixSquares > 0 ? residualSquares / mixSquares : residualSquares > 0 ? 1 : 0;
  }

  const gainADb = estimatedGainA === null ? null : linearToDb(Math.max(0, estimatedGainA), dbFloor);
  const gainBDb = estimatedGainB === null ? null : linearToDb(Math.max(0, estimatedGainB), dbFloor);
  let bGainErrorDb: number | null = null;
  if (estimatedGainB !== null && expectedGainB > 0) {
    bGainErrorDb = linearToDb(Math.max(0, estimatedGainB) / expectedGainB, dbFloor);
  }
  const bGainMatchesExpected = bGainErrorDb === null ? null : Math.abs(bGainErrorDb) <= toleranceDb + EPS;
  const aGainExcess = estimatedGainA === null ? null : Math.max(0, estimatedGainA - expectedGainA);
  const aGainMatchesExpected = estimatedGainA === null ? null : estimatedGainA <= expectedGainA + aTolerance + EPS;

  return {
    windowStartSec: normalizeZero(windowStartSec),
    windowEndSec: normalizeZero(windowEndSec),
    sampleStart,
    sampleCount,
    tailEnergy: normalizeZero(tailEnergy),
    tailRms: normalizeZero(tailRms),
    tailRmsDb: linearToDb(tailRms, dbFloor),
    method,
    estimatedGainA: estimatedGainA === null ? null : normalizeZero(estimatedGainA),
    estimatedGainB: estimatedGainB === null ? null : normalizeZero(estimatedGainB),
    estimatedGainADb: gainADb,
    estimatedGainBDb: gainBDb,
    remainingGain: estimatedGainB === null ? null : normalizeZero(estimatedGainB),
    remainingGainDb: gainBDb,
    expectedGainA,
    expectedGainB,
    bGainErrorDb,
    bGainMatchesExpected,
    aGainExcess,
    aGainMatchesExpected,
    fitResidualRatio,
  };
}

function positiveOption(value: number | undefined, fallback: number, name: string): number {
  if (value === undefined) return fallback;
  if (!isFiniteNumber(value) || value <= 0) throw new RangeError(`${name} 必须为正有限数值`);
  return value;
}

function nonNegativeOption(value: number | undefined, fallback: number, name: string): number {
  if (value === undefined) return fallback;
  if (!isFiniteNumber(value) || value < 0) throw new RangeError(`${name} 必须为非负有限数值`);
  return value;
}

function finiteOption(value: number | undefined, fallback: number, name: string): number {
  if (value === undefined) return fallback;
  if (!isFiniteNumber(value)) throw new RangeError(`${name} 必须为有限数值`);
  return value;
}

/**
 * 对一段带标签的过渡成片做测量。
 *
 * - 无意空档 = expectedSupport > 0、非 intentionalPause，且选择频段低于 silenceFloorDbfs 的帧。
 * - 相对下陷 = 当前帧能量相对同段首尾稳定支撑（几何平均）及 expectedSupport 比例的落差。
 * - 低频双源叠加需要 sourceA/sourceB 分开输入，能区分同相相加、异相抵消与不同频率相加。
 * - 尾段剩余增益用最后 tailWindowSec 内的混合信号对来源做最小二乘拟合。
 */
export function measureTransitionPcm(input: TransitionPcmInput): TransitionPcmReport {
  if (!input || !isFiniteNumber(input.sampleRate) || input.sampleRate <= 0) {
    throw new RangeError('sampleRate 必须为正有限数值');
  }
  const sampleRate = input.sampleRate;
  const mixedChannels = normalizeChannels(input.mixed);
  const sourceAChannels = input.sourceA ? normalizeChannels(input.sourceA) : undefined;
  const sourceBChannels = input.sourceB ? normalizeChannels(input.sourceB) : undefined;
  for (const [name, source] of [['sourceA', sourceAChannels], ['sourceB', sourceBChannels]] as const) {
    if (source && source[0]!.length !== mixedChannels[0]!.length) {
      throw new RangeError(`${name} 与 mixed 的样本数必须一致`);
    }
  }

  const hopSec = positiveOption(input.hopSec, MIX_AUDIT_HOP_SEC, 'hopSec');
  const windowSec = positiveOption(input.windowSec, MIX_AUDIT_WINDOW_SEC, 'windowSec');
  const dbFloor = input.dbFloor ?? MIX_AUDIT_DB_FLOOR;
  if (!isFiniteNumber(dbFloor) || dbFloor >= 0) throw new RangeError('dbFloor 必须为负有限数值');
  const clippingThreshold = positiveOption(input.clippingThreshold, MIX_AUDIT_CLIPPING_THRESHOLD, 'clippingThreshold');
  const silenceFloorDbfs = finiteOption(input.silenceFloorDbfs, -60, 'silenceFloorDbfs');
  const dipToleranceDb = nonNegativeOption(input.dipToleranceDb, 3, 'dipToleranceDb');
  const lowActiveDbfs = finiteOption(input.lowActiveDbfs, -50, 'lowActiveDbfs');
  const maxUnintentionalGapSec = nonNegativeOption(input.maxUnintentionalGapSec, 0.08, 'maxUnintentionalGapSec');
  const maxRelativeDipDb = nonNegativeOption(input.maxRelativeDipDb, 6, 'maxRelativeDipDb');
  const maxLowOverlapSec = input.maxLowOverlapSec === undefined
    ? null
    : nonNegativeOption(input.maxLowOverlapSec, 0, 'maxLowOverlapSec');
  const tailWindowSec = positiveOption(input.tailWindowSec, 0.1, 'tailWindowSec');
  const tailExpectedGainA = nonNegativeOption(input.tailExpectedGainA, 0, 'tailExpectedGainA');
  const tailExpectedGainB = nonNegativeOption(input.tailExpectedGainB, 1, 'tailExpectedGainB');
  const tailGainToleranceDb = nonNegativeOption(input.tailGainToleranceDb, 1.5, 'tailGainToleranceDb');
  const tailAGainTolerance = nonNegativeOption(input.tailAGainTolerance, 0.05, 'tailAGainTolerance');

  const bandEdgesHz = normalizeBandEdges(input.bandEdgesHz);
  if (input.lowBandHz) {
    bandEdgesHz.low = input.lowBandHz;
    normalizeBandEdges(bandEdgesHz);
  }
  const analysisOptions: PcmAnalysisOptions = {
    sampleRate,
    hopSec,
    windowSec,
    bandEdgesHz,
    clippingThreshold,
    dbFloor,
  };
  const mixed = analyzePcm(mixedChannels, analysisOptions);
  const sourceA = sourceAChannels ? analyzePcm(sourceAChannels, analysisOptions) : null;
  const sourceB = sourceBChannels ? analyzePcm(sourceBChannels, analysisOptions) : null;
  const resolvedLabels = resolveLabelsForFrames(
    mixed.frames.map((frame) => frame.tSec),
    input.labels,
    mixed.hopSec,
  );
  const layerMetrics = normalizeLayerMetrics(input.layerMetrics);
  const layers = {} as Record<FunctionalLayer, TransitionLayerReport>;
  for (const layer of FUNCTIONAL_LAYERS) {
    layers[layer] = measureLayerPcm(
      layer,
      layerMetrics[layer],
      mixed,
      resolvedLabels,
      silenceFloorDbfs,
      dipToleranceDb,
      input.supportReferences?.[layer],
    );
  }
  const lowOverlap = measureLowOverlap(mixed, sourceA, sourceB, resolvedLabels, lowActiveDbfs);
  const tail = estimateTailGains(
    mixedChannels,
    sourceAChannels,
    sourceBChannels,
    sampleRate,
    tailWindowSec,
    tailExpectedGainA,
    tailExpectedGainB,
    tailGainToleranceDb,
    tailAGainTolerance,
    dbFloor,
  );

  const failures: string[] = [];
  if (mixed.invalidSamples > 0) failures.push(`mixed:invalid-samples:${mixed.invalidSamples}`);
  if (mixed.clipping.clipped) failures.push(`mixed:clipping:${mixed.clipping.clippedSamples}`);
  if (sourceA && sourceA.invalidSamples > 0) failures.push(`source-a:invalid-samples:${sourceA.invalidSamples}`);
  if (sourceB && sourceB.invalidSamples > 0) failures.push(`source-b:invalid-samples:${sourceB.invalidSamples}`);
  for (const layer of FUNCTIONAL_LAYERS) {
    const item = layers[layer];
    if (item.unintentionalGapSec > maxUnintentionalGapSec + EPS) {
      failures.push(`layer:${layer}:unintentional-gap:${item.unintentionalGapSec.toFixed(3)}s`);
    }
    if (item.maxRelativeDipDb !== null && item.maxRelativeDipDb > maxRelativeDipDb + EPS) {
      failures.push(`layer:${layer}:relative-dip:${item.maxRelativeDipDb.toFixed(1)}dB`);
    }
  }
  if (maxLowOverlapSec !== null && lowOverlap.overlapSec > maxLowOverlapSec + EPS) {
    failures.push(`low-overlap:${lowOverlap.overlapSec.toFixed(3)}s`);
  }
  if (tail.bGainMatchesExpected === false) {
    failures.push(`tail:b-gain:${formatDb(tail.bGainErrorDb)}dB`);
  }
  if (tail.aGainMatchesExpected === false) {
    failures.push(`tail:a-gain:${tail.estimatedGainADb === null ? 'n/a' : tail.estimatedGainADb.toFixed(1)}dB`);
  }

  const verdict: TransitionPcmVerdict = {
    pass: failures.length === 0,
    failures,
    thresholds: {
      silenceFloorDbfs,
      dipToleranceDb,
      lowActiveDbfs,
      maxUnintentionalGapSec,
      maxRelativeDipDb,
      maxLowOverlapSec,
      tailGainToleranceDb,
      tailAGainTolerance,
    },
  };

  return {
    ok: verdict.pass,
    sampleRate,
    durationSec: mixed.durationSec,
    hopSec: mixed.hopSec,
    windowSec: mixed.windowSec,
    mixed,
    sources: { a: sourceA, b: sourceB },
    layers,
    lowOverlap,
    tail,
    verdict,
  };
}

// ── PCM 可读报告 ───────────────────────────────────────────────────────────

export function formatPcmAnalysisReport(report: PcmAnalysisReport, maxFrames = 40): string {
  const lines: string[] = [];
  lines.push(
    `PCM ${report.durationSec.toFixed(3)}s ${report.channels}ch @ ${report.sampleRate}Hz | ` +
    `hop=${(report.hopSec * 1000).toFixed(1)}ms window=${(report.windowSec * 1000).toFixed(1)}ms frames=${report.frameCount}`,
  );
  lines.push(
    `valid=${report.validSamples} invalid=${report.invalidSamples} ` +
    `clipped=${report.clipping.clipped}(${report.clipping.clippedSamples}) ` +
    `peak=${report.clipping.peakDb.toFixed(1)}dBFS overall=${report.overall.rmsDb.toFixed(1)}dBFS`,
  );
  lines.push('t(s)   level(dB)  low      lowMid   highMid  high     clip  invalid');
  const shown = Math.min(report.frames.length, Math.max(0, Math.floor(maxFrames)));
  for (let i = 0; i < shown; i += 1) {
    const frame = report.frames[i]!;
    lines.push(
      `${frame.tSec.toFixed(2).padStart(5)}  ${frame.rmsDb.toFixed(1).padStart(8)}  ` +
      `${frame.bandDb.low.toFixed(1).padStart(7)}  ${frame.bandDb.lowMid.toFixed(1).padStart(7)}  ` +
      `${frame.bandDb.highMid.toFixed(1).padStart(7)}  ${frame.bandDb.high.toFixed(1).padStart(7)}  ` +
      `${String(frame.clippedSamples).padStart(4)}  ${String(frame.invalidSamples).padStart(7)}`,
    );
  }
  if (shown < report.frames.length) lines.push(`... ${report.frames.length - shown} more frames`);
  return lines.join('\n');
}

export function formatTransitionPcmReport(report: TransitionPcmReport): string {
  const lines: string[] = [];
  lines.push(`Transition PCM ${report.durationSec.toFixed(2)}s | ${report.ok ? 'PASS' : 'FAIL'}`);
  lines.push(`failures: ${report.verdict.failures.length ? report.verdict.failures.join(', ') : 'none'}`);
  lines.push('layer    expected(s)  gap(s)  maxDip(dB)  cover  paused(s)  rawSilent(s)');
  for (const layer of FUNCTIONAL_LAYERS) {
    const item = report.layers[layer];
    lines.push(
      `${layer.padEnd(8)} ${formatSeconds(item.expectedSupportSec).padStart(11)} ` +
      `${formatSeconds(item.unintentionalGapSec).padStart(7)}  ${formatDb(item.maxRelativeDipDb).padStart(10)}  ` +
      `${(item.coverage === null ? 'n/a' : item.coverage.toFixed(2)).padStart(5)}  ` +
      `${formatSeconds(item.intentionalPauseSec).padStart(9)}  ${formatSeconds(item.rawSilentSec).padStart(12)}`,
    );
  }
  const low = report.lowOverlap;
  lines.push(
    `low overlap: available=${low.available} time=${formatSeconds(low.overlapSec)}s ` +
    `peak=${formatDb(low.overlapPeakDb)}dB constructive=${formatDb(low.maxConstructiveCoherenceDb)}dB ` +
    `cancel=${formatDb(low.maxDestructiveCoherenceDb)}dB B_takeover=${low.bTakeoverAtSec === null ? 'n/a' : low.bTakeoverAtSec.toFixed(3) + 's'}`,
  );
  lines.push(
    `tail: method=${report.tail.method} remainingGain=${report.tail.remainingGain === null ? 'n/a' : report.tail.remainingGain.toFixed(3)} ` +
    `(${formatDb(report.tail.remainingGainDb)}dB) error=${formatDb(report.tail.bGainErrorDb)}dB ` +
    `A=${report.tail.estimatedGainA === null ? 'n/a' : report.tail.estimatedGainA.toFixed(3)}`,
  );
  return lines.join('\n');
}

