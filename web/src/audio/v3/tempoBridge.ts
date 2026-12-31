/**
 * V3 tempo/beat relationship decisions and deterministic anchor math.
 *
 * This module is pure TypeScript with no DOM or audio-node dependency. A decision
 * always describes one fixed playback rate for the whole transition. It does not
 * model tempo curves or sliding speed.
 *
 * Coordinates used by the anchor helpers are transition playback seconds. When a
 * deck is pre-stretched at a fixed rate, its beat period in this clock is
 * `60 / (bpm * rate)`. Callers should pass B's detected beat/downbeat mapped into
 * that same clock as `originSec`.
 */

export const TEMPO_BRIDGE_POLICY = Object.freeze({
  version: 'v3-tempo-bridge-1',
  minBpm: 40,
  minBeatConfidence: 0.7,
  minDownbeatConfidence: 0.6,
  reliableDeadband: 0.002,
  reliableMaxDeviation: 0.015,
  experimentalMaxDeviation: 0.04,
  experimentalMinBeatConfidence: 0.85,
  experimentalMinDownbeatConfidence: 0.75,
  experimentalMinStability: 0.8,
  experimentalMaxVocal: 0.35,
  experimentalMaxPercussive: 0.85,
  anchorToleranceMs: 30,
  minCombinedRate: 0.5,
  maxCombinedRate: 2,
} as const);

export type TempoRelation =
  | 'locked-near'
  | 'experimental-stretch'
  | 'half-double'
  | 'far'
  | 'unknown';

export type TempoReasonCode =
  | 'bpm_invalid'
  | 'beat_confidence_invalid'
  | 'beat_confidence_low'
  | 'downbeat_confidence_invalid'
  | 'downbeat_confidence_low'
  | 'near_deadband'
  | 'near_strict_stretch'
  | 'rate_limit_blocked'
  | 'octave_relation'
  | 'half_double_native'
  | 'half_double_micro_adjust'
  | 'octave_multiple_unsupported'
  | 'far_tempo'
  | 'experimental_band'
  | 'experimental_gate_disabled'
  | 'experimental_beat_confidence_low'
  | 'experimental_downbeat_confidence_low'
  | 'experimental_stability_low'
  | 'experimental_vocal_missing'
  | 'experimental_vocal_risk'
  | 'experimental_percussive_risk'
  | 'experimental_stretch_enabled';

export type TempoAnchorRounding = 'none' | 'beat' | 'hierarchy';

export interface TempoAnchorPolicy {
  /** How transition boundaries may be rounded on the shared grid. */
  rounding: TempoAnchorRounding;
  /** Shared grid period in transition playback seconds. 0 when snapping is off. */
  gridSec: number;
  /** Native beats of A represented by one shared grid step. */
  strideA: number;
  /** Native beats of B represented by one shared grid step. */
  strideB: number;
  /** Maximum absolute anchor displacement accepted as on-grid. */
  toleranceMs: number;
  /** True only when callers may use this policy to snap transition boundaries. */
  allowSnap: boolean;
  /** The grid origin is taken from B's detected beat or downbeat. */
  reference: 'none' | 'b';
}

export interface TempoDeckInput {
  bpm: number;
  /** Reliability of the detected beat grid, normalized to 0..1. */
  beatConfidence: number;
  /** Reliability of the detected bar phase/downbeats, normalized to 0..1. */
  downbeatConfidence: number;
  /** Optional descriptive style. It only adjusts diagnostic scores. */
  style?: string;
  /** Optional transient/percussion density, normalized to 0..1. */
  percussive?: number;
  /** Optional vocal density, normalized to 0..1. */
  vocal?: number;
  /** Optional tempo stability, normalized to 0..1. */
  tempoStability?: number;
}

export interface TempoBridgeInput {
  a: TempoDeckInput;
  b: TempoDeckInput;
  /** Explicit opt-in required before the 1.5%..4% experimental band can stretch. */
  enableExperimentalStretch?: boolean;
  /** Legacy tempoRange compatibility. It can only tighten the 1.5% strict ceiling. */
  range?: number;
  /** Existing V3 base playback rate. Used only to keep B's combined rate in [0.5, 2]. */
  baseRate?: number;
}

export interface TempoBridgeDiagnostics {
  /** Folded A/B BPM ratio before taking the fixed B rate. Null for invalid BPM. */
  foldedRatio: number | null;
  /** Power-of-two shift removed before folding. +/-1 denotes a half/double candidate. */
  octaveShift: number | null;
  /** Absolute distance of the folded ratio from 1. */
  ratioDeviation: number | null;
  /** Lower of the two decks' beat confidences. */
  beatConfidence: number;
  /** Lower of the two decks' downbeat confidences. */
  downbeatConfidence: number;
  /** Weighted 0..1 summary of beat and downbeat confidence. */
  tempoConfidence: number;
  /** Lower supplied tempo stability, with a neutral fallback for missing optional data. */
  stability: number;
  /** Worst vocal load, with conservative values for missing or invalid features. */
  vocalLoad: number;
  /** Worst percussion load, with conservative values for missing or invalid features. */
  percussiveLoad: number;
  /** 0..1 feature suitability score used for diagnostics and ranking. */
  featureFit: number;
  /** 0..1 confidence that the geometric tempo relation can be locked. */
  lockScore: number;
  experimentalGateOpen: boolean;
  /** For an experimental-band decision, checks pass independent of the explicit enable flag. */
  experimentalEligible: boolean;
  experimentalActive: boolean;
}

export interface TempoBridgeDecision {
  relation: TempoRelation;
  /** Fixed B playback multiplier for the entire transition. A remains at base rate. */
  targetRate: number;
  /** Always fixed; the bridge never emits a sliding tempo curve. */
  rateMode: 'fixed';
  allowFullBeatLock: boolean;
  anchorPolicy: TempoAnchorPolicy;
  reasonCodes: TempoReasonCode[];
  diagnostics: TempoBridgeDiagnostics;
  policyVersion: string;
}

export interface BeatSnapOptions {
  /** Inclusive lower bound for a snapped anchor, in transition playback seconds. */
  minSec?: number;
  /** Inclusive upper bound for a snapped anchor, in transition playback seconds. */
  maxSec?: number;
  /** Overrides the default 30 ms tolerance. */
  toleranceMs?: number;
}

export interface TempoSnapOptions extends BeatSnapOptions {
  /** Number of policy grid steps per snap point. Use 4 for bar-aligned events. */
  gridScale?: number;
}

export interface BeatAnchorResult {
  requestedSec: number;
  anchorSec: number;
  /** Direct grid index. Incremental stepping is never used, so error cannot accumulate. */
  index: number;
  gridSec: number;
  /** Signed displacement `anchorSec - requestedSec`, in milliseconds. */
  shiftMs: number;
  /** Absolute displacement in milliseconds. */
  absErrorMs: number;
  withinTolerance: boolean;
  /** True when minSec/maxSec moved the chosen anchor away from the nearest grid point. */
  clamped: boolean;
}

const EPS = 1e-9;

type DeckRecord = Partial<Record<keyof TempoDeckInput, unknown>>;

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' ? value as Record<string, unknown> : {};
}

function asDeck(value: unknown): DeckRecord {
  return asRecord(value) as DeckRecord;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isUnit(value: unknown): value is number {
  return isFiniteNumber(value) && value >= 0 && value <= 1;
}

function isBpm(value: unknown): value is number {
  return isFiniteNumber(value) && value >= TEMPO_BRIDGE_POLICY.minBpm;
}

function clamp01(value: number): number {
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

function round6(value: number): number {
  const rounded = Math.round(value * 1e6) / 1e6;
  return rounded === 0 ? 0 : rounded;
}

function round9(value: number): number {
  const rounded = Math.round(value * 1e9) / 1e9;
  return rounded === 0 ? 0 : rounded;
}

function cleanZero(value: number): number {
  return value === 0 ? 0 : value;
}

interface UnitCheck {
  valid: boolean;
  value: number;
}

function checkUnit(value: unknown): UnitCheck {
  return isUnit(value) ? { valid: true, value } : { valid: false, value: 0 };
}

interface OptionalUnitCheck {
  state: 'missing' | 'valid' | 'invalid';
  value: number;
}

function checkOptionalUnit(value: unknown): OptionalUnitCheck {
  if (value === undefined || value === null) return { state: 'missing', value: 0 };
  return isUnit(value)
    ? { state: 'valid', value }
    : { state: 'invalid', value: 1 };
}

function noneAnchor(): TempoAnchorPolicy {
  return {
    rounding: 'none',
    gridSec: 0,
    strideA: 0,
    strideB: 0,
    toleranceMs: 0,
    allowSnap: false,
    reference: 'none',
  };
}

function beatAnchor(gridSec: number): TempoAnchorPolicy {
  return {
    rounding: 'beat',
    gridSec,
    strideA: 1,
    strideB: 1,
    toleranceMs: TEMPO_BRIDGE_POLICY.anchorToleranceMs,
    allowSnap: true,
    reference: 'b',
  };
}

function hierarchyAnchor(bpmA: number, bpmB: number, targetRate: number): TempoAnchorPolicy {
  const beatA = 60 / bpmA;
  const beatB = 60 / (bpmB * targetRate);
  const gridSec = Math.max(beatA, beatB);
  return {
    rounding: 'hierarchy',
    gridSec,
    strideA: Math.max(1, Math.round(gridSec / beatA)),
    strideB: Math.max(1, Math.round(gridSec / beatB)),
    toleranceMs: TEMPO_BRIDGE_POLICY.anchorToleranceMs,
    allowSnap: true,
    reference: 'b',
  };
}

const STYLE_EXPERIMENTAL_FIT: Readonly<Record<string, number>> = {
  house: 0.95,
  techno: 0.95,
  electronic: 0.95,
  edm: 0.95,
  dance: 0.95,
  hiphop: 0.85,
  trap: 0.85,
  dnb: 0.85,
  funk: 0.85,
  latin: 0.85,
  rock: 0.65,
  pop: 0.55,
  ambient: 0.5,
  cinematic: 0.45,
};

function styleFit(deck: DeckRecord): number {
  if (typeof deck.style !== 'string') return 0.6;
  const style = deck.style.trim().toLowerCase();
  return STYLE_EXPERIMENTAL_FIT[style] ?? 0.6;
}

function candidateLockScore(tempoConfidence: number, deviation: number): number {
  const proximity = clamp01(1 - deviation / TEMPO_BRIDGE_POLICY.experimentalMaxDeviation);
  return round6(clamp01(tempoConfidence * (0.4 + 0.6 * proximity)));
}

/**
 * Decide the fixed-rate tempo strategy for one A -> B transition.
 *
 * The 1.5% reliable range and the stricter 1.5%..4% experimental range are
 * independent from the explicit experimental enable flag. An experimental
 * candidate that fails its gate is still labelled `experimental-stretch`, but it
 * keeps rate 1 and disables full-transition beat locking.
 */
export function decideTempoBridge(input: TempoBridgeInput): TempoBridgeDecision {
  const source = asRecord(input);
  const deckA = asDeck(source.a);
  const deckB = asDeck(source.b);

  const bpmA = isBpm(deckA.bpm) ? deckA.bpm : null;
  const bpmB = isBpm(deckB.bpm) ? deckB.bpm : null;
  const beatA = checkUnit(deckA.beatConfidence);
  const beatB = checkUnit(deckB.beatConfidence);
  const downA = checkUnit(deckA.downbeatConfidence);
  const downB = checkUnit(deckB.downbeatConfidence);

  const beatConfidence = beatA.valid && beatB.valid ? Math.min(beatA.value, beatB.value) : 0;
  const downbeatConfidence = downA.valid && downB.valid ? Math.min(downA.value, downB.value) : 0;
  const tempoConfidence = round6(clamp01(0.65 * beatConfidence + 0.35 * downbeatConfidence));

  const vocalChecks = [checkOptionalUnit(deckA.vocal), checkOptionalUnit(deckB.vocal)];
  const percussiveChecks = [checkOptionalUnit(deckA.percussive), checkOptionalUnit(deckB.percussive)];
  const stabilityChecks = [checkOptionalUnit(deckA.tempoStability), checkOptionalUnit(deckB.tempoStability)];

  const vocalLoad = Math.max(...vocalChecks.map((check) => check.state === 'valid' ? check.value : check.state === 'invalid' ? 1 : 0.5));
  const percussiveLoad = Math.max(...percussiveChecks.map((check) => check.state === 'valid' ? check.value : check.state === 'invalid' ? 1 : 0.5));
  const stabilityValues = stabilityChecks.map((check) => check.state === 'valid' ? check.value : check.state === 'invalid' ? 0 : 0.85);
  const stability = Math.min(...stabilityValues);
  const styleAverage = (styleFit(deckA) + styleFit(deckB)) / 2;
  const vocalFit = clamp01(1 - vocalLoad / 0.7);
  const percussiveFit = clamp01(1 - percussiveLoad);
  const featureFit = round6(clamp01(
    0.4 * vocalFit + 0.25 * percussiveFit + 0.2 * clamp01(stability) + 0.15 * styleAverage,
  ));

  const gateOpen = source.enableExperimentalStretch === true;
  const rawRange = source.range;
  const strictMaxDeviation = isFiniteNumber(rawRange) && rawRange >= 0
    ? Math.min(rawRange, TEMPO_BRIDGE_POLICY.reliableMaxDeviation)
    : rawRange === undefined
      ? TEMPO_BRIDGE_POLICY.reliableMaxDeviation
      : 0;
  const rawBaseRate = source.baseRate;
  const baseRateInvalid = rawBaseRate !== undefined && !(isFiniteNumber(rawBaseRate) && rawBaseRate > 0);
  const baseRate = baseRateInvalid ? 1 : isFiniteNumber(rawBaseRate) ? rawBaseRate : 1;
  const rateAllowed = (rate: number): boolean => {
    if (baseRateInvalid || !Number.isFinite(rate) || rate <= 0) return false;
    const combined = baseRate * rate;
    return combined >= TEMPO_BRIDGE_POLICY.minCombinedRate - EPS
      && combined <= TEMPO_BRIDGE_POLICY.maxCombinedRate + EPS;
  };

  const invalidReasons: TempoReasonCode[] = [];
  if (bpmA === null || bpmB === null) invalidReasons.push('bpm_invalid');
  if (!beatA.valid || !beatB.valid) invalidReasons.push('beat_confidence_invalid');
  else if (beatConfidence < TEMPO_BRIDGE_POLICY.minBeatConfidence - EPS) invalidReasons.push('beat_confidence_low');
  if (!downA.valid || !downB.valid) invalidReasons.push('downbeat_confidence_invalid');
  else if (downbeatConfidence < TEMPO_BRIDGE_POLICY.minDownbeatConfidence - EPS) invalidReasons.push('downbeat_confidence_low');

  if (invalidReasons.length > 0 || bpmA === null || bpmB === null) {
    return {
      relation: 'unknown',
      targetRate: 1,
      rateMode: 'fixed',
      allowFullBeatLock: false,
      anchorPolicy: noneAnchor(),
      reasonCodes: invalidReasons,
      diagnostics: {
        foldedRatio: null,
        octaveShift: null,
        ratioDeviation: null,
        beatConfidence,
        downbeatConfidence,
        tempoConfidence,
        stability: round6(clamp01(stability)),
        vocalLoad: round6(clamp01(vocalLoad)),
        percussiveLoad: round6(clamp01(percussiveLoad)),
        featureFit,
        lockScore: 0,
        experimentalGateOpen: gateOpen,
        experimentalEligible: false,
        experimentalActive: false,
      },
      policyVersion: TEMPO_BRIDGE_POLICY.version,
    };
  }

  const rawRatio = bpmA / bpmB;
  let octaveShift: number;
  let foldedRatio: number;
  if (Number.isFinite(rawRatio) && rawRatio > 0) {
    octaveShift = Math.round(Math.log2(rawRatio));
    foldedRatio = rawRatio / 2 ** octaveShift;
  } else {
    const logRatio = Math.log2(bpmA) - Math.log2(bpmB);
    octaveShift = Math.round(logRatio);
    foldedRatio = 2 ** (logRatio - octaveShift);
  }
  const ratioDeviation = Math.abs(foldedRatio - 1);
  const diagnosticsBase = {
    foldedRatio: round9(foldedRatio),
    octaveShift,
    ratioDeviation: round9(ratioDeviation),
    beatConfidence,
    downbeatConfidence,
    tempoConfidence,
    stability: round6(clamp01(stability)),
    vocalLoad: round6(clamp01(vocalLoad)),
    percussiveLoad: round6(clamp01(percussiveLoad)),
    featureFit,
    lockScore: candidateLockScore(tempoConfidence, ratioDeviation),
    experimentalGateOpen: gateOpen,
    experimentalEligible: false,
    experimentalActive: false,
  };

  const wantsMicroAdjust = ratioDeviation >= TEMPO_BRIDGE_POLICY.reliableDeadband - EPS;

  if (Math.abs(octaveShift) > 1 && ratioDeviation <= TEMPO_BRIDGE_POLICY.experimentalMaxDeviation + EPS) {
    return {
      relation: 'far',
      targetRate: 1,
      rateMode: 'fixed',
      allowFullBeatLock: false,
      anchorPolicy: noneAnchor(),
      reasonCodes: ['octave_multiple_unsupported', 'far_tempo'],
      diagnostics: { ...diagnosticsBase, lockScore: 0 },
      policyVersion: TEMPO_BRIDGE_POLICY.version,
    };
  }

  if (!wantsMicroAdjust
    || ratioDeviation <= strictMaxDeviation + EPS) {
    const rateBlocked = wantsMicroAdjust && !rateAllowed(foldedRatio);
    const targetRate = wantsMicroAdjust && !rateBlocked ? foldedRatio : 1;
    const allow = !rateBlocked;
    if (Math.abs(octaveShift) === 1) {
      const reasonCodes: TempoReasonCode[] = [
        'octave_relation',
        wantsMicroAdjust ? 'half_double_micro_adjust' : 'half_double_native',
      ];
      if (rateBlocked) reasonCodes.push('rate_limit_blocked');
      return {
        relation: 'half-double',
        targetRate,
        rateMode: 'fixed',
        allowFullBeatLock: allow,
        anchorPolicy: allow ? hierarchyAnchor(bpmA, bpmB, targetRate) : noneAnchor(),
        reasonCodes,
        diagnostics: diagnosticsBase,
        policyVersion: TEMPO_BRIDGE_POLICY.version,
      };
    }

    const reasonCodes: TempoReasonCode[] = wantsMicroAdjust
      ? ['near_strict_stretch']
      : ['near_deadband'];
    if (rateBlocked) reasonCodes.push('rate_limit_blocked');
    return {
      relation: 'locked-near',
      targetRate,
      rateMode: 'fixed',
      allowFullBeatLock: allow,
      anchorPolicy: allow ? beatAnchor(60 / bpmA) : noneAnchor(),
      reasonCodes,
      diagnostics: diagnosticsBase,
      policyVersion: TEMPO_BRIDGE_POLICY.version,
    };
  }

  if (ratioDeviation <= TEMPO_BRIDGE_POLICY.experimentalMaxDeviation + EPS) {
    const blockers: TempoReasonCode[] = [];
    if (beatConfidence < TEMPO_BRIDGE_POLICY.experimentalMinBeatConfidence - EPS) {
      blockers.push('experimental_beat_confidence_low');
    }
    if (downbeatConfidence < TEMPO_BRIDGE_POLICY.experimentalMinDownbeatConfidence - EPS) {
      blockers.push('experimental_downbeat_confidence_low');
    }
    if (stabilityChecks.some((check) => check.state === 'invalid')
      || stability + EPS < TEMPO_BRIDGE_POLICY.experimentalMinStability) {
      blockers.push('experimental_stability_low');
    }
    if (vocalChecks.some((check) => check.state === 'missing')) {
      blockers.push('experimental_vocal_missing');
    }
    if (vocalChecks.some((check) => check.state === 'invalid')
      || vocalChecks.some((check) => check.state === 'valid' && check.value > TEMPO_BRIDGE_POLICY.experimentalMaxVocal + EPS)) {
      blockers.push('experimental_vocal_risk');
    }
    if (percussiveChecks.some((check) => check.state === 'invalid')
      || percussiveChecks.some((check) => check.state === 'valid' && check.value > TEMPO_BRIDGE_POLICY.experimentalMaxPercussive + EPS)) {
      blockers.push('experimental_percussive_risk');
    }
    if (!rateAllowed(foldedRatio)) blockers.push('rate_limit_blocked');

    const eligible = blockers.length === 0;
    const active = gateOpen && eligible;
    const reasonCodes: TempoReasonCode[] = ['experimental_band'];
    if (!gateOpen) reasonCodes.push('experimental_gate_disabled');
    if (active) reasonCodes.push('experimental_stretch_enabled');
    else reasonCodes.push(...blockers);

    const targetRate = active ? foldedRatio : 1;
    return {
      relation: 'experimental-stretch',
      targetRate,
      rateMode: 'fixed',
      allowFullBeatLock: active,
      anchorPolicy: active ? beatAnchor(60 / bpmA) : noneAnchor(),
      reasonCodes,
      diagnostics: {
        ...diagnosticsBase,
        experimentalEligible: eligible,
        experimentalActive: active,
      },
      policyVersion: TEMPO_BRIDGE_POLICY.version,
    };
  }

  return {
    relation: 'far',
    targetRate: 1,
    rateMode: 'fixed',
    allowFullBeatLock: false,
    anchorPolicy: noneAnchor(),
    reasonCodes: ['far_tempo'],
    diagnostics: { ...diagnosticsBase, lockScore: 0 },
    policyVersion: TEMPO_BRIDGE_POLICY.version,
  };
}

/**
 * Evaluate one anchor directly from its grid origin and index.
 * This never steps from a previous beat, so large indices do not accumulate drift.
 */
export function beatAnchorAt(originSec: number, gridSec: number, index: number): number | null {
  if (!isFiniteNumber(originSec) || !isFiniteNumber(gridSec) || gridSec <= 0
    || !Number.isInteger(index) || !Number.isSafeInteger(index)) return null;
  const anchor = originSec + gridSec * index;
  return Number.isFinite(anchor) ? cleanZero(anchor) : null;
}

/**
 * Signed phase residual of `timeSec` against the nearest grid anchor.
 * Positive means the requested time is late relative to the anchor.
 */
export function beatPhaseErrorMs(timeSec: number, originSec: number, gridSec: number): number | null {
  if (!isFiniteNumber(timeSec) || !isFiniteNumber(originSec) || !isFiniteNumber(gridSec) || gridSec <= 0) return null;
  const rawIndex = (timeSec - originSec) / gridSec;
  if (!Number.isFinite(rawIndex)) return null;
  const nearestIndex = Math.round(rawIndex);
  if (!Number.isSafeInteger(nearestIndex)) return null;
  const anchor = beatAnchorAt(originSec, gridSec, nearestIndex);
  return anchor === null ? null : cleanZero((timeSec - anchor) * 1000);
}

/**
 * Signed timing error of an actual anchor against an expected anchor.
 * Positive means the actual anchor is later.
 */
export function anchorErrorMs(actualSec: number, expectedSec: number): number | null {
  if (!isFiniteNumber(actualSec) || !isFiniteNumber(expectedSec)) return null;
  return cleanZero((actualSec - expectedSec) * 1000);
}

/**
 * Snap a target time to the nearest beat-grid anchor. Half-way ties round toward
 * the later grid index. Optional bounds select the nearest grid point inside the
 * inclusive range, or return null when the range contains no grid point.
 */
export function snapBeatAnchor(
  targetSec: number,
  originSec: number,
  gridSec: number,
  options: BeatSnapOptions = {},
): BeatAnchorResult | null {
  if (!isFiniteNumber(targetSec) || !isFiniteNumber(originSec) || !isFiniteNumber(gridSec) || gridSec <= 0) return null;
  const source = asRecord(options);
  const minSec = source.minSec === undefined ? undefined : source.minSec;
  const maxSec = source.maxSec === undefined ? undefined : source.maxSec;
  const toleranceRaw = source.toleranceMs === undefined ? TEMPO_BRIDGE_POLICY.anchorToleranceMs : source.toleranceMs;
  if ((minSec !== undefined && !isFiniteNumber(minSec))
    || (maxSec !== undefined && !isFiniteNumber(maxSec))
    || !isFiniteNumber(toleranceRaw) || toleranceRaw < 0) return null;
  if (minSec !== undefined && maxSec !== undefined && minSec > maxSec) return null;

  const rawIndex = (targetSec - originSec) / gridSec;
  if (!Number.isFinite(rawIndex)) return null;
  const nearestIndex = Math.round(rawIndex);
  if (!Number.isSafeInteger(nearestIndex)) return null;

  let lowIndex = -Number.MAX_SAFE_INTEGER;
  let highIndex = Number.MAX_SAFE_INTEGER;
  if (minSec !== undefined) lowIndex = Math.ceil((minSec - originSec) / gridSec - EPS);
  if (maxSec !== undefined) highIndex = Math.floor((maxSec - originSec) / gridSec + EPS);
  if (!Number.isSafeInteger(lowIndex) || !Number.isSafeInteger(highIndex) || lowIndex > highIndex) return null;

  const index = Math.min(highIndex, Math.max(lowIndex, nearestIndex));
  const anchorSec = beatAnchorAt(originSec, gridSec, index);
  if (anchorSec === null) return null;
  if (minSec !== undefined && anchorSec < minSec - EPS) return null;
  if (maxSec !== undefined && anchorSec > maxSec + EPS) return null;

  const shiftMs = cleanZero((anchorSec - targetSec) * 1000);
  const absErrorMs = cleanZero(Math.abs(shiftMs));
  return {
    requestedSec: targetSec,
    anchorSec,
    index,
    gridSec,
    shiftMs,
    absErrorMs,
    withinTolerance: absErrorMs <= toleranceRaw + EPS,
    clamped: index !== nearestIndex,
  };
}

/**
 * Snap with the grid selected by a decision. Closed policies return null. Use
 * `gridScale: 4` to anchor bars, or 2 for two-step phrases, in shared-grid units.
 */
export function snapTempoAnchor(
  decision: TempoBridgeDecision,
  targetSec: number,
  originSec: number,
  options: TempoSnapOptions = {},
): BeatAnchorResult | null {
  const source = asRecord(decision);
  const policy = asRecord(source.anchorPolicy);
  if (source.allowFullBeatLock !== true || policy.allowSnap !== true || policy.rounding === 'none') return null;
  if (!isFiniteNumber(policy.gridSec) || policy.gridSec <= 0) return null;
  const optionRecord = asRecord(options);
  const gridScale = optionRecord.gridScale === undefined ? 1 : optionRecord.gridScale;
  if (!isFiniteNumber(gridScale) || gridScale <= 0) return null;
  const gridSec = policy.gridSec * gridScale;
  if (!Number.isFinite(gridSec) || gridSec <= 0) return null;
  const toleranceMs = isFiniteNumber(policy.toleranceMs) && policy.toleranceMs >= 0
    ? policy.toleranceMs
    : TEMPO_BRIDGE_POLICY.anchorToleranceMs;
  return snapBeatAnchor(targetSec, originSec, gridSec, {
    minSec: optionRecord.minSec as number | undefined,
    maxSec: optionRecord.maxSec as number | undefined,
    toleranceMs: optionRecord.toleranceMs === undefined ? toleranceMs : optionRecord.toleranceMs as number,
  });
}
