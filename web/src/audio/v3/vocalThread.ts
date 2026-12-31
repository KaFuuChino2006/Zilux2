/**
 * M4 independent vocal-thread planner.
 *
 * Pure, deterministic TypeScript: PCM is read from the already loaded vocal
 * stem buffers, all phrase times in the request are source-file seconds, and
 * all returned timeline seconds are relative to the plan start. No DOM or
 * network service is consulted.
 */

import type { SixStemSpan } from './types';

export interface VocalPhraseCandidate {
  /** Source-file seconds where the lyric/timed phrase starts. */
  startSec: number;
  /** Source-file seconds where the lyric/timed phrase ends. */
  endSec: number;
  /** Alignment confidence in 0..1. Missing means a normal, trusted cue. */
  confidence?: number;
  /** Optional text is carried for diagnostics and is never interpreted. */
  text?: string;
  /** Explicitly incomplete cues are rejected instead of repaired by cutting. */
  complete?: boolean;
}

export interface VocalThreadPolicy {
  readonly version: string;
  readonly hopSec: number;
  readonly frameWindowSec: number;
  readonly absoluteFloorRms: number;
  readonly peakFloorRatio: number;
  readonly noiseFloorFactor: number;
  readonly hysteresisRatio: number;
  readonly breathMergeSec: number;
  readonly minPhraseSec: number;
  readonly maxPhraseSec: number;
  readonly boundaryToleranceSec: number;
  readonly minConfidence: number;
  readonly leadGuardSec: number;
  readonly tailGuardSec: number;
  readonly handoffGuardSec: number;
  readonly maxCandidates: number;
  readonly minAdvanceScore: number;
  readonly movePenalty: number;
  readonly targetWeight: number;
  readonly contextWeight: number;
  readonly timingWeight: number;
  readonly spectralBands: number;
  readonly cepstralCoefficients: number;
  readonly maxSpectralFrames: number;
  readonly maxPitchFrames: number;
  readonly pitchMinHz: number;
  readonly pitchMaxHz: number;
  readonly pitchMinConfidence: number;
}

/** Central, versioned starting point. Calibrate against real songs in M6. */
export const DEFAULT_VOCAL_THREAD_POLICY: VocalThreadPolicy = Object.freeze({
  version: 'vocal-thread-2026.12-1',
  hopSec: 0.02,
  frameWindowSec: 0.03,
  absoluteFloorRms: 0.004,
  peakFloorRatio: 0.12,
  noiseFloorFactor: 1.8,
  hysteresisRatio: 0.48,
  breathMergeSec: 0.16,
  minPhraseSec: 0.28,
  maxPhraseSec: 12,
  boundaryToleranceSec: 0.14,
  minConfidence: 0.5,
  leadGuardSec: 0.14,
  tailGuardSec: 0.14,
  handoffGuardSec: 0.12,
  maxCandidates: 8,
  minAdvanceScore: 0.07,
  movePenalty: 0.01,
  targetWeight: 0.82,
  contextWeight: 0.12,
  timingWeight: 0.06,
  spectralBands: 24,
  cepstralCoefficients: 8,
  maxSpectralFrames: 32,
  maxPitchFrames: 24,
  pitchMinHz: 70,
  pitchMaxHz: 900,
  pitchMinConfidence: 0.72,
});

export interface VocalPitchProfile {
  confidence: number;
  medianHz: number;
  /** Eight equally spaced semitone offsets from the phrase median. */
  contour: number[];
  startSemitone: number;
  endSemitone: number;
  rangeSemitone: number;
  /** Fitted change across the phrase, in semitones. */
  slopeSemitone: number;
}

export interface VocalAcousticProfile {
  /** Voiced duration, excluding filtered silence and gaps. */
  durationSec: number;
  /** Mean log-spaced spectral envelope, with per-frame level removed. */
  logBands: number[];
  /** DCT-II approximation of the log envelope; c0 is omitted. */
  cepstrum: number[];
  onsetEnvelope: number[];
  tailEnvelope: number[];
  onsetBrightness: number;
  tailBrightness: number;
  /** Present only when enough reliable autocorrelation frames exist. */
  pitch?: VocalPitchProfile;
}

export interface VocalThreadRequest {
  spanA: SixStemSpan;
  spanB: SixStemSpan;
  a: {
    /** Source-file second at plan t=0. */
    planStartSec: number;
    /** Source seconds consumed per plan second. Defaults to 1. */
    rate?: number;
    /** Optional A tail cues. Actual vocal-stem frames remain authoritative. */
    phrases?: readonly VocalPhraseCandidate[];
    /** Plan-relative end of A's last target phrase. */
    targetEndSec: number;
  };
  b: {
    /** Source-file second at the unshifted plan t=0. */
    planStartSec: number;
    /** Source seconds consumed per plan second. Defaults to 1. */
    rate?: number;
    /** Ordered source-file phrase cues from the opening of B. */
    phrases: readonly VocalPhraseCandidate[];
    /** Input-array index of the existing/default target. Defaults to 0. */
    defaultTargetIndex?: number;
  };
  durationSec: number;
  policy?: Partial<VocalThreadPolicy>;
}

export type VocalPhraseDisposition =
  | 'prefix-pass'
  | 'target'
  | 'continuation'
  | 'outside-window'
  | 'muted-before-default'
  | 'invalid';

export interface VocalThreadPhrase {
  /** Index in request.b.phrases. */
  index: number;
  /** Position after deterministic source-order sorting. */
  ordinal: number;
  text?: string;
  declaredStartSec: number;
  declaredEndSec: number;
  /** Actual voiced boundaries in source seconds; null when rejected. */
  sourceStartSec: number | null;
  sourceEndSec: number | null;
  /** Timeline interval under the selected entry shift; null when rejected. */
  plannedStartSec: number | null;
  plannedEndSec: number | null;
  /** Intersection with [0, durationSec]; null when no audio is visible. */
  visibleStartSec: number | null;
  visibleEndSec: number | null;
  disposition: VocalPhraseDisposition;
  confidence: number;
  acoustic?: VocalAcousticProfile;
}

export interface VocalThreadPass {
  /** Index in request.b.phrases. */
  phraseIndex: number;
  ordinal: number;
  /** Plan seconds where B's actual voiced phrase starts and ends. */
  start: number;
  end: number;
  /** A must stay quiet throughout this protected interval. */
  protectStart: number;
  protectEnd: number;
}

export interface VocalProtectionWindow {
  phraseIndex: number;
  ordinal: number;
  kind: 'pass' | 'target';
  voiceStartSec: number;
  voiceEndSec: number;
  guardBeforeSec: number;
  guardAfterSec: number;
  protectStartSec: number;
  protectEndSec: number;
}

export interface VocalThreadResult {
  /** Index in request.b.phrases. */
  targetIndex: number;
  targetOrdinal: number;
  targetPhrase: VocalThreadPhrase;
  /** Source-file seconds to add to request.b.planStartSec. */
  entryOffsetSec: number;
  /** Alias with the same source-second unit as entryOffsetSec. */
  offsetSec: number;
  /** Plan-time movement caused by entryOffsetSec at request.b.rate. */
  entryShiftSec: number;
  aEndSec: number;
  /** Old VocalMatch compatibility alias for aEndSec. */
  endSec: number;
  targetStartSec: number;
  targetEndSec: number;
  /** First audible B entry: first complete pass, otherwise the target. */
  firstSec: number;
  /** Old VocalMatch compatibility field: target ordinal + 1. */
  line: number;
  phrases: VocalThreadPhrase[];
  passes: VocalThreadPass[];
  score: number;
  baselineScore: number;
  gain: number;
  moved: boolean;
  reasons: string[];
  protection: {
    leadGuardSec: number;
    tailGuardSec: number;
    handoffGuardSec: number;
    entries: VocalProtectionWindow[];
  };
  acoustic: {
    aTarget: VocalAcousticProfile;
    bTarget: VocalAcousticProfile;
    degraded: string[];
  };
}

type PolicyProjection = { -readonly [K in keyof VocalThreadPolicy]: VocalThreadPolicy[K] };

interface Pcm {
  sampleRate: number;
  channels: Float32Array[];
  startSec: number;
  endSec: number;
  length: number;
}

interface ActivityFrame {
  centerSec: number;
  rms: number;
}

interface ActivityRun {
  startSec: number;
  endSec: number;
  confidence: number;
  frames: ActivityFrame[];
}

interface ActivityMap {
  pcm: Pcm;
  frames: ActivityFrame[];
  runs: ActivityRun[];
  noiseFloor: number;
  highThreshold: number;
  lowThreshold: number;
}

/** 预取阶段一次过渡只读同一个窗口；默认策略的结果可在句段检测与规划之间复用。 */
const defaultActivityCache = new WeakMap<SixStemSpan, { pcm: Pcm; activity?: ActivityMap }>();

function defaultActivity(span: SixStemSpan): { pcm: Pcm; activity?: ActivityMap } | undefined {
  const cached = defaultActivityCache.get(span);
  if (cached) return cached;
  const pcm = readPcm(span);
  if (!pcm) return undefined;
  const entry: { pcm: Pcm; activity?: ActivityMap } = { pcm };
  defaultActivityCache.set(span, entry);
  return entry;
}

function cachedDefaultActivity(span: SixStemSpan, policy: PolicyProjection): ActivityMap | undefined {
  const entry = defaultActivity(span);
  if (!entry) return undefined;
  if (!entry.activity) entry.activity = mapActivity(entry.pcm, policy);
  return entry.activity;
}

interface ValidPhrase {
  index: number;
  ordinal: number;
  text?: string;
  declaredStartSec: number;
  declaredEndSec: number;
  startSec: number;
  endSec: number;
  confidence: number;
  acoustic: VocalAcousticProfile;
  runs: ActivityRun[];
}

interface Comparison {
  score: number;
  timbre: number;
  envelope: number;
  duration: number;
  pitch?: number;
  degraded: boolean;
}

interface TargetEvaluation {
  ordinal: number;
  target: ValidPhrase;
  passes: ValidPhrase[];
  passWindows: { phrase: ValidPhrase; start: number; end: number; protectStart: number; protectEnd: number; timing: number }[];
  targetStartSec: number;
  targetEndSec: number;
  entryOffsetSec: number;
  finalScore: number;
  contextScore: number;
  timingScore: number;
  totalScore: number;
  comparison: Comparison;
}

const EPS = 1e-7;

function clamp(value: number, lo: number, hi: number): number {
  return value < lo ? lo : value > hi ? hi : value;
}

function clamp01(value: number): number {
  return clamp(value, 0, 1);
}

function finite(value: number | undefined): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function safePolicy(overrides: Partial<VocalThreadPolicy> | undefined): PolicyProjection {
  const base = DEFAULT_VOCAL_THREAD_POLICY;
  const p: PolicyProjection = { ...base, ...overrides, version: base.version };
  p.hopSec = clamp(p.hopSec, 0.005, 0.05);
  p.frameWindowSec = clamp(p.frameWindowSec, p.hopSec, 0.08);
  p.breathMergeSec = clamp(p.breathMergeSec, 0.02, 0.4);
  p.minPhraseSec = clamp(p.minPhraseSec, 0.1, 3);
  p.maxPhraseSec = Math.max(p.minPhraseSec, p.maxPhraseSec);
  p.boundaryToleranceSec = clamp(p.boundaryToleranceSec, 0.03, 0.35);
  p.leadGuardSec = clamp(p.leadGuardSec, 0.03, 0.4);
  p.tailGuardSec = clamp(p.tailGuardSec, 0.03, 0.4);
  p.handoffGuardSec = clamp(p.handoffGuardSec, 0.03, 0.5);
  p.maxCandidates = Math.max(1, Math.floor(clamp(p.maxCandidates, 1, 16)));
  p.spectralBands = Math.round(clamp(p.spectralBands, 12, 40));
  p.cepstralCoefficients = Math.round(clamp(p.cepstralCoefficients, 4, p.spectralBands - 1));
  p.maxSpectralFrames = Math.round(clamp(p.maxSpectralFrames, 8, 64));
  p.maxPitchFrames = Math.round(clamp(p.maxPitchFrames, 8, 40));
  const total = p.targetWeight + p.contextWeight + p.timingWeight;
  if (!(total > 0)) {
    p.targetWeight = base.targetWeight;
    p.contextWeight = base.contextWeight;
    p.timingWeight = base.timingWeight;
  } else {
    p.targetWeight /= total;
    p.contextWeight /= total;
    p.timingWeight /= total;
  }
  return p;
}

function readPcm(span: SixStemSpan): Pcm | undefined {
  try {
    const buffer = span.stems?.vocals;
    if (!buffer || !(buffer.numberOfChannels > 0) || !(buffer.sampleRate > 0) || !(buffer.length > 0)) return undefined;
    const sampleRate = buffer.sampleRate;
    const rawLength = buffer.length;
    const declared = finite(span.durationSec) && span.durationSec > 0 ? Math.round(span.durationSec * sampleRate) : rawLength;
    const length = Math.min(rawLength, Math.max(1, declared));
    const count = Math.min(2, buffer.numberOfChannels);
    const channels: Float32Array[] = [];
    for (let c = 0; c < count; c += 1) {
      const data = buffer.getChannelData(c);
      if (!data || data.length < length) return undefined;
      channels.push(data);
    }
    const startSec = finite(span.startSec) ? span.startSec : 0;
    return { sampleRate, channels, startSec, endSec: startSec + length / sampleRate, length };
  } catch {
    return undefined;
  }
}

function sourceToIndex(pcm: Pcm, sourceSec: number): number {
  return Math.round((sourceSec - pcm.startSec) * pcm.sampleRate);
}

function rmsAt(pcm: Pcm, centerSec: number, windowSec: number): number {
  const half = Math.max(1, Math.round(windowSec * pcm.sampleRate * 0.5));
  const center = sourceToIndex(pcm, centerSec);
  const lo = Math.max(0, center - half);
  const hi = Math.min(pcm.length, center + half);
  if (!(hi > lo)) return 0;
  const stride = Math.max(1, Math.floor(pcm.sampleRate / 12000));
  let sum = 0;
  let count = 0;
  for (const data of pcm.channels) {
    for (let i = lo; i < hi; i += stride) {
      const sample = data[i];
      sum += sample * sample;
      count += 1;
    }
  }
  return count ? Math.sqrt(sum / count) : 0;
}

function percentile(sorted: readonly number[], q: number): number {
  if (sorted.length === 0) return 0;
  const at = clamp(q, 0, 1) * (sorted.length - 1);
  const lo = Math.floor(at);
  const hi = Math.ceil(at);
  if (lo === hi) return sorted[lo];
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (at - lo);
}

function mapActivity(pcm: Pcm, policy: PolicyProjection): ActivityMap | undefined {
  const usable = pcm.endSec - pcm.startSec;
  const hops = Math.floor(usable / policy.hopSec);
  if (!(hops > 0)) return undefined;
  const frames: ActivityFrame[] = [];
  for (let i = 0; i < hops; i += 1) {
    const centerSec = pcm.startSec + (i + 0.5) * policy.hopSec;
    frames.push({ centerSec, rms: rmsAt(pcm, centerSec, policy.frameWindowSec) });
  }
  const sorted = frames.map(frame => frame.rms).sort((a, b) => a - b);
  const peak = percentile(sorted, 0.97);
  if (!(peak >= policy.absoluteFloorRms * 1.2)) {
    return { pcm, frames, runs: [], noiseFloor: peak, highThreshold: Infinity, lowThreshold: Infinity };
  }
  const lowBackground = percentile(sorted, 0.1);
  // A completely steady low signal is separation hiss/bleed, not a sung phrase.
  if (peak < policy.absoluteFloorRms * 4 && peak / Math.max(lowBackground, 1e-9) < 1.35) {
    return { pcm, frames, runs: [], noiseFloor: lowBackground, highThreshold: Infinity, lowThreshold: Infinity };
  }
  const cappedNoise = Math.min(lowBackground, peak * 0.2);
  const highThreshold = Math.max(policy.absoluteFloorRms, peak * policy.peakFloorRatio, cappedNoise * policy.noiseFloorFactor);
  const lowThreshold = Math.max(policy.absoluteFloorRms, cappedNoise * 1.15, highThreshold * policy.hysteresisRatio);

  const halfWindow = policy.frameWindowSec * 0.5;
  const rawRuns: { first: number; last: number; high: boolean }[] = [];
  let current: { first: number; last: number; high: boolean } | undefined;
  for (let i = 0; i < frames.length; i += 1) {
    const value = frames[i].rms;
    if (value >= lowThreshold) {
      if (!current) current = { first: i, last: i, high: value >= highThreshold };
      else {
        current.last = i;
        current.high = current.high || value >= highThreshold;
      }
    } else if (current) {
      const next = frames[i + 1];
      const silentGap = (i - current.last) * policy.hopSec;
      if (!next || silentGap > policy.breathMergeSec) {
        rawRuns.push(current);
        current = undefined;
      }
    }
  }
  if (current) rawRuns.push(current);

  // Merge nearby low-level islands only when the intervening gap is a breath.
  const merged: { first: number; last: number; high: boolean }[] = [];
  for (const run of rawRuns) {
    const previous = merged.at(-1);
    if (previous) {
      const gap = (run.first - previous.last - 1) * policy.hopSec;
      if (gap <= policy.breathMergeSec) {
        previous.last = run.last;
        previous.high = previous.high || run.high;
        continue;
      }
    }
    merged.push({ ...run });
  }

  const runs: ActivityRun[] = [];
  for (const run of merged) {
    const startSec = Math.max(pcm.startSec, frames[run.first].centerSec - halfWindow);
    const endSec = Math.min(pcm.endSec, frames[run.last].centerSec + halfWindow);
    if (!run.high || endSec - startSec < policy.minPhraseSec * 0.5) continue;
    const voiced = frames.slice(run.first, run.last + 1);
    const mean = voiced.reduce((sum, frame) => sum + frame.rms, 0) / Math.max(1, voiced.length);
    const confidence = clamp01(1 - lowThreshold / Math.max(mean, lowThreshold + 1e-9));
    runs.push({ startSec, endSec, confidence, frames: voiced });
  }
  return { pcm, frames, runs, noiseFloor: lowBackground, highThreshold, lowThreshold };
}

function validatePhrase(
  candidate: VocalPhraseCandidate,
  index: number,
  ordinal: number,
  activity: ActivityMap,
  policy: PolicyProjection,
): { phrase?: ValidPhrase; reason?: string } {
  const { startSec, endSec } = candidate;
  if (!finite(startSec) || !finite(endSec) || !(endSec > startSec)) return { reason: 'invalid time range' };
  if (candidate.complete === false) return { reason: 'cue marked incomplete' };
  const confidence = finite(candidate.confidence) ? clamp01(candidate.confidence) : 1;
  if (confidence < policy.minConfidence) return { reason: `confidence ${confidence.toFixed(2)} below ${policy.minConfidence.toFixed(2)}` };
  const duration = endSec - startSec;
  if (duration < policy.minPhraseSec) return { reason: `phrase shorter than ${policy.minPhraseSec.toFixed(2)}s` };
  if (duration > policy.maxPhraseSec) return { reason: `phrase longer than ${policy.maxPhraseSec.toFixed(1)}s` };
  if (startSec < activity.pcm.startSec - 0.02 || endSec > activity.pcm.endSec + 0.02) {
    return { reason: 'phrase is not fully present in the loaded vocal span' };
  }
  const overlapping = activity.runs.filter(run =>
    Math.min(run.endSec, endSec) - Math.max(run.startSec, startSec) > policy.hopSec);
  if (overlapping.length === 0) return { reason: 'no voiced frames above the stem noise floor' };
  const first = overlapping[0];
  const last = overlapping[overlapping.length - 1];
  const onsetError = Math.abs(first.startSec - startSec);
  const endError = Math.abs(last.endSec - endSec);
  if (onsetError > policy.boundaryToleranceSec || endError > policy.boundaryToleranceSec) {
    return {
      reason: `voiced boundaries miss the cue by ${Math.max(onsetError, endError).toFixed(2)}s`,
    };
  }
  const voicedRuns = overlapping.filter(run => run.endSec - run.startSec >= policy.hopSec);
  const voicedDuration = voicedRuns.reduce((sum, run) => sum + run.endSec - run.startSec, 0);
  if (voicedDuration < policy.minPhraseSec) return { reason: 'voiced portion is too short after removing residual tails' };
  const acoustic = extractFromPcm(voicedRuns, activity.pcm, policy);
  if (!acoustic) return { reason: 'not enough stable spectrum for an acoustic profile' };
  const runConfidence = voicedRuns.reduce((sum, run) => sum + run.confidence, 0) / Math.max(1, voicedRuns.length);
  return {
    phrase: {
      index,
      ordinal,
      text: candidate.text,
      declaredStartSec: startSec,
      declaredEndSec: endSec,
      startSec: first.startSec,
      endSec: last.endSec,
      confidence: clamp01(confidence * (0.65 + 0.35 * runConfidence)),
      acoustic,
      runs: voicedRuns,
    },
  };
}

function profileFromRun(run: ActivityRun, pcm: Pcm, policy: PolicyProjection, index: number, ordinal: number): ValidPhrase | undefined {
  const acoustic = extractFromPcm([run], pcm, policy);
  if (!acoustic) return undefined;
  return {
    index,
    ordinal,
    declaredStartSec: run.startSec,
    declaredEndSec: run.endSec,
    startSec: run.startSec,
    endSec: run.endSec,
    confidence: run.confidence,
    acoustic,
    runs: [run],
  };
}

function fft(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i += 1) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let size = 2; size <= n; size <<= 1) {
    const angle = -2 * Math.PI / size;
    const wRe = Math.cos(angle);
    const wIm = Math.sin(angle);
    const half = size >> 1;
    for (let start = 0; start < n; start += size) {
      let curRe = 1;
      let curIm = 0;
      for (let j = 0; j < half; j += 1) {
        const even = start + j;
        const odd = even + half;
        const oddRe = re[odd] * curRe - im[odd] * curIm;
        const oddIm = re[odd] * curIm + im[odd] * curRe;
        re[odd] = re[even] - oddRe;
        im[odd] = im[even] - oddIm;
        re[even] += oddRe;
        im[even] += oddIm;
        const nextRe = curRe * wRe - curIm * wIm;
        curIm = curRe * wIm + curIm * wRe;
        curRe = nextRe;
      }
    }
  }
}

function nearestPowerOfTwo(value: number, lo: number, hi: number): number {
  let n = lo;
  while (n < hi && n < value) n <<= 1;
  return Math.min(hi, n);
}

function frameMono(pcm: Pcm, centerSec: number, sampleCount: number): Float64Array {
  const out = new Float64Array(sampleCount);
  const center = sourceToIndex(pcm, centerSec);
  const start = center - Math.floor(sampleCount / 2);
  const channels = pcm.channels;
  for (let i = 0; i < sampleCount; i += 1) {
    let value = 0;
    let count = 0;
    const at = start + i;
    if (at >= 0 && at < pcm.length) {
      for (const channel of channels) {
        value += channel[at];
        count += 1;
      }
    }
    out[i] = count ? value / count : 0;
  }
  return out;
}

function pickEvenly<T>(values: readonly T[], count: number): T[] {
  if (values.length <= count) return values.slice();
  const out: T[] = [];
  for (let i = 0; i < count; i += 1) {
    const at = Math.round(i * (values.length - 1) / Math.max(1, count - 1));
    out.push(values[at]);
  }
  return out;
}

function average(values: readonly number[]): number {
  return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0;
}

function spectralFrame(
  pcm: Pcm,
  centerSec: number,
  fftSize: number,
  bandRanges: readonly [number, number][],
): { bands: number[]; brightness: number } | undefined {
  const samples = frameMono(pcm, centerSec, fftSize);
  let energy = 0;
  for (const sample of samples) energy += sample * sample;
  if (energy / fftSize < 1e-10) return undefined;
  const re = new Float64Array(fftSize);
  const im = new Float64Array(fftSize);
  for (let i = 0; i < fftSize; i += 1) {
    const hann = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / (fftSize - 1));
    re[i] = samples[i] * hann;
  }
  fft(re, im);
  const power = new Float64Array(fftSize / 2);
  for (let k = 1; k < fftSize / 2; k += 1) power[k] = re[k] * re[k] + im[k] * im[k];
  const raw = bandRanges.map(([lo, hi]) => {
    let sum = 0;
    for (let k = lo; k <= hi; k += 1) sum += power[k] ?? 0;
    return Math.max(sum, 1e-15);
  });
  const strongest = Math.max(...raw);
  // Empty inter-harmonic bands must not turn into 150 dB holes. A 40 dB floor
  // keeps sparse high-octave harmonics comparable with denser low-register ones.
  const logs = raw.map(value => Math.log10(Math.max(value, strongest * 1e-4)));
  const mean = average(logs);
  const bands = logs.map(value => clamp(value - mean, -6, 6));
  let weighted = 0;
  let total = 0;
  for (let i = 0; i < raw.length; i += 1) {
    // Compare against the frame's dynamic range so quiet frames do not dominate.
    const rel = raw[i] / Math.max(...raw);
    weighted += rel * i / Math.max(1, raw.length - 1);
    total += rel;
  }
  return { bands, brightness: total > 0 ? weighted / total : 0 };
}

function dctProfile(bands: readonly number[], count: number): number[] {
  const n = bands.length;
  const out: number[] = [];
  for (let c = 1; c <= count; c += 1) {
    let sum = 0;
    for (let k = 0; k < n; k += 1) sum += bands[k] * Math.cos(Math.PI * c * (k + 0.5) / n);
    out.push(2 * sum / n);
  }
  return out;
}

// A sung phrase at a higher octave has fewer harmonics per log band. A small
// Gaussian neighbourhood smooths that sampling comb while keeping formants.
function smoothBands(bands: readonly number[]): number[] {
  const out = new Array<number>(bands.length).fill(0);
  for (let i = 0; i < bands.length; i += 1) {
    let sum = 0;
    let weight = 0;
    for (let d = -2; d <= 2; d += 1) {
      const j = i + d;
      if (j < 0 || j >= bands.length) continue;
      const w = Math.exp(-0.5 * (d / 1.15) ** 2);
      sum += bands[j] * w;
      weight += w;
    }
    out[i] = sum / weight;
  }
  return out;
}

function resampleEnvelope(values: readonly number[], count: number): number[] {
  if (values.length === 0) return Array.from({ length: count }, () => 0);
  const out: number[] = [];
  for (let i = 0; i < count; i += 1) {
    const at = i * Math.max(0, values.length - 1) / Math.max(1, count - 1);
    const lo = Math.floor(at);
    const hi = Math.ceil(at);
    out.push(values[lo] + (values[hi] - values[lo]) * (at - lo));
  }
  return out;
}

function temporalEnvelopes(pcm: Pcm, runs: readonly ActivityRun[]): { onset: number[]; tail: number[] } {
  const start = runs[0].startSec;
  const end = runs.at(-1)!.endSec;
  const span = end - start;
  const edge = clamp(Math.min(0.28, span * 0.32), 0.08, 0.28);
  const count = 10;
  const onsetValues: number[] = [];
  const tailValues: number[] = [];
  for (let i = 0; i < count; i += 1) {
    onsetValues.push(rmsAt(pcm, start + edge * (i + 0.5) / count, edge / count));
    tailValues.push(rmsAt(pcm, end - edge + edge * (i + 0.5) / count, edge / count));
  }
  const voicedFrames = runs.flatMap(run => run.frames.map(frame => frame.rms));
  const reference = Math.max(1e-9, percentile(voicedFrames.sort((a, b) => a - b), 0.75));
  const scale = (value: number) => clamp(value / reference, 0, 1.5) / 1.5;
  return {
    onset: resampleEnvelope(onsetValues.map(scale), 8),
    tail: resampleEnvelope(tailValues.map(scale), 8),
  };
}

function estimatePitch(
  pcm: Pcm,
  voicedCenters: readonly number[],
  policy: PolicyProjection,
): VocalPitchProfile | undefined {
  if (voicedCenters.length === 0 || pcm.sampleRate < 4000) return undefined;
  const chosen = pickEvenly(voicedCenters, policy.maxPitchFrames);
  const decimation = Math.max(1, Math.floor(pcm.sampleRate / 12000));
  const dsRate = pcm.sampleRate / decimation;
  const minLag = Math.max(2, Math.floor(dsRate / policy.pitchMaxHz));
  const maxLag = Math.ceil(dsRate / policy.pitchMinHz);
  const compareLength = Math.max(96, Math.floor(dsRate * 0.03));
  const needed = compareLength + maxLag + 2;
  const valid: { position: number; hz: number; confidence: number }[] = [];

  for (let f = 0; f < chosen.length; f += 1) {
    const source = frameMono(pcm, chosen[f], needed * decimation);
    const down = new Float64Array(needed);
    for (let i = 0; i < needed; i += 1) {
      let sum = 0;
      for (let j = 0; j < decimation; j += 1) sum += source[i * decimation + j] ?? 0;
      down[i] = sum / decimation;
    }
    const mean = average(Array.from(down));
    for (let i = 0; i < down.length; i += 1) down[i] -= mean;
    let refEnergy = 0;
    for (let i = 0; i < compareLength; i += 1) refEnergy += down[i] * down[i];
    if (refEnergy < 1e-9 * compareLength) continue;
    const scores = new Float64Array(maxLag + 1);
    let best = -1;
    for (let lag = minLag; lag <= maxLag; lag += 1) {
      let cross = 0;
      let lagEnergy = 0;
      for (let i = 0; i < compareLength; i += 1) {
        const b = down[i + lag];
        cross += down[i] * b;
        lagEnergy += b * b;
      }
      const r = lagEnergy > 1e-12 ? cross / Math.sqrt(refEnergy * lagEnergy) : 0;
      scores[lag] = r;
      if (r > best) best = r;
    }
    let chosenLag = -1;
    let chosenScore = -1;
    // Prefer the first strong periodicity peak, avoiding octave-down errors.
    for (let lag = minLag + 1; lag < maxLag; lag += 1) {
      const r = scores[lag];
      if (r >= scores[lag - 1] && r >= scores[lag + 1] && r >= Math.max(policy.pitchMinConfidence, best * 0.88)) {
        chosenLag = lag;
        chosenScore = r;
        break;
      }
    }
    if (chosenLag < 0) continue;
    const left = scores[chosenLag - 1];
    const mid = scores[chosenLag];
    const right = scores[chosenLag + 1];
    const denom = left - 2 * mid + right;
    const shift = Math.abs(denom) > 1e-9 ? clamp(0.5 * (left - right) / denom, -0.5, 0.5) : 0;
    const hz = dsRate / (chosenLag + shift);
    if (hz >= policy.pitchMinHz && hz <= policy.pitchMaxHz) {
      valid.push({ position: f / Math.max(1, chosen.length - 1), hz, confidence: clamp01(chosenScore) });
    }
  }

  const minimumFrames = Math.min(6, Math.max(3, Math.ceil(chosen.length * 0.5)));
  if (valid.length < minimumFrames) return undefined;
  const meanConfidence = average(valid.map(item => item.confidence));
  const coverage = valid.length / chosen.length;
  const confidence = meanConfidence * coverage;
  if (confidence < policy.pitchMinConfidence) return undefined;
  const sortedHz = valid.map(item => item.hz).sort((a, b) => a - b);
  const medianHz = percentile(sortedHz, 0.5);
  const semis = valid.map(item => ({ ...item, semi: 12 * Math.log2(item.hz / medianHz) }));
  const contour = new Array<number>(8).fill(0);
  const weights = new Array<number>(8).fill(0);
  for (const item of semis) {
    const at = clamp01(item.position) * 7;
    const lo = Math.floor(at);
    const hi = Math.ceil(at);
    const frac = at - lo;
    contour[lo] += item.semi * (1 - frac) * item.confidence;
    weights[lo] += (1 - frac) * item.confidence;
    if (hi !== lo) {
      contour[hi] += item.semi * frac * item.confidence;
      weights[hi] += frac * item.confidence;
    }
  }
  for (let i = 0; i < contour.length; i += 1) contour[i] = weights[i] > 0 ? contour[i] / weights[i] : 0;
  // Fill isolated empty bins from neighbours, then centre around zero.
  for (let i = 1; i < contour.length - 1; i += 1) if (weights[i] === 0) contour[i] = (contour[i - 1] + contour[i + 1]) * 0.5;
  if (weights[0] === 0) contour[0] = contour[1];
  if (weights[7] === 0) contour[7] = contour[6];
  const contourMean = average(contour);
  for (let i = 0; i < contour.length; i += 1) contour[i] -= contourMean;
  let n = 0;
  let sx = 0;
  let sy = 0;
  let sxx = 0;
  let sxy = 0;
  for (const item of semis) {
    n += 1;
    sx += item.position;
    sy += item.semi;
    sxx += item.position * item.position;
    sxy += item.position * item.semi;
  }
  const denom = n * sxx - sx * sx;
  const slope = Math.abs(denom) > 1e-9 ? (n * sxy - sx * sy) / denom : 0;
  const rawMin = Math.min(...semis.map(item => item.semi));
  const rawMax = Math.max(...semis.map(item => item.semi));
  return {
    confidence,
    medianHz,
    contour,
    startSemitone: contour[0],
    endSemitone: contour[7],
    rangeSemitone: rawMax - rawMin,
    slopeSemitone: slope,
  };
}

function extractFromPcm(runs: readonly ActivityRun[], pcm: Pcm, policy: PolicyProjection): VocalAcousticProfile | undefined {
  if (!(runs.length > 0) || !(pcm.sampleRate > 0)) return undefined;
  const voicedCenters = runs.flatMap(run => run.frames.filter(frame => frame.rms >= 0).map(frame => frame.centerSec));
  const spectralTimes = pickEvenly(voicedCenters, policy.maxSpectralFrames);
  const fftSize = nearestPowerOfTwo(Math.ceil(pcm.sampleRate * 0.035), 256, 2048);
  const upperHz = Math.min(7600, pcm.sampleRate * 0.45);
  const lowerHz = Math.min(80, upperHz * 0.2);
  const binHz = pcm.sampleRate / fftSize;
  const bandRanges: [number, number][] = [];
  const ratio = Math.pow(upperHz / lowerHz, 1 / policy.spectralBands);
  for (let b = 0; b < policy.spectralBands; b += 1) {
    const loHz = lowerHz * Math.pow(ratio, b);
    const hiHz = lowerHz * Math.pow(ratio, b + 1);
    let lo = Math.max(1, Math.floor(loHz / binHz));
    let hi = Math.max(lo, Math.min(fftSize / 2 - 1, Math.ceil(hiHz / binHz) - 1));
    if (hi < lo) {
      lo = clamp(Math.round(Math.sqrt(loHz * hiHz) / binHz), 1, fftSize / 2 - 1);
      hi = lo;
    }
    bandRanges.push([lo, hi]);
  }
  const frames: { bands: number[]; brightness: number; time: number }[] = [];
  for (const time of spectralTimes) {
    const frame = spectralFrame(pcm, time, fftSize, bandRanges);
    if (frame) frames.push({ ...frame, time });
  }
  if (frames.length < Math.min(4, spectralTimes.length)) return undefined;
  const averaged = new Array<number>(policy.spectralBands).fill(0);
  for (const frame of frames) for (let b = 0; b < averaged.length; b += 1) averaged[b] += frame.bands[b] / frames.length;
  const logBands = smoothBands(averaged);
  const envelope = temporalEnvelopes(pcm, runs);
  const firstTime = runs[0].startSec;
  const lastTime = runs.at(-1)!.endSec;
  const span = Math.max(0.01, lastTime - firstTime);
  const onsetFrames = frames.filter(frame => frame.time - firstTime <= span * 0.25);
  const tailFrames = frames.filter(frame => lastTime - frame.time <= span * 0.25);
  const onsetBrightness = average((onsetFrames.length ? onsetFrames : frames.slice(0, 1)).map(frame => frame.brightness));
  const tailBrightness = average((tailFrames.length ? tailFrames : frames.slice(-1)).map(frame => frame.brightness));
  const voiceDuration = runs.reduce((sum, run) => sum + run.endSec - run.startSec, 0);
  const pitch = estimatePitch(pcm, voicedCenters, policy);
  return {
    durationSec: voiceDuration,
    logBands,
    cepstrum: dctProfile(logBands, policy.cepstralCoefficients),
    onsetEnvelope: envelope.onset,
    tailEnvelope: envelope.tail,
    onsetBrightness,
    tailBrightness,
    pitch,
  };
}

function mae(a: readonly number[], b: readonly number[]): number {
  const n = Math.min(a.length, b.length);
  if (!n) return 0;
  let sum = 0;
  for (let i = 0; i < n; i += 1) sum += Math.abs(a[i] - b[i]);
  return sum / n;
}

function cosine(a: readonly number[], b: readonly number[]): number {
  let dot = 0;
  let aa = 0;
  let bb = 0;
  for (let i = 0; i < Math.min(a.length, b.length); i += 1) {
    dot += a[i] * b[i];
    aa += a[i] * a[i];
    bb += b[i] * b[i];
  }
  return aa > 1e-12 && bb > 1e-12 ? clamp(dot / Math.sqrt(aa * bb), -1, 1) : 0;
}

function shapeSimilarity(a: readonly number[], b: readonly number[], scale: number): number {
  const cos = clamp01((cosine(a, b) + 1) * 0.5);
  const close = Math.exp(-mae(a, b) / scale);
  return cos * 0.5 + close * 0.5;
}

function compareProfiles(a: VocalAcousticProfile, b: VocalAcousticProfile): Comparison {
  const bands = shapeSimilarity(a.logBands, b.logBands, 2.6);
  const cep = shapeSimilarity(a.cepstrum, b.cepstrum, 1.8);
  const timbre = bands * 0.7 + cep * 0.3;
  const onset = Math.exp(-mae(a.onsetEnvelope, b.onsetEnvelope) / 0.45);
  const tail = Math.exp(-mae(a.tailEnvelope, b.tailEnvelope) / 0.45);
  const brightness = Math.exp(-Math.abs(a.onsetBrightness - b.onsetBrightness) / 0.22);
  const envelope = onset * 0.45 + tail * 0.35 + brightness * 0.2;
  const duration = Math.exp(-Math.abs(Math.log(a.durationSec / b.durationSec)) / 0.85);
  let pitch: number | undefined;
  if (a.pitch && b.pitch) {
    const contour = Math.exp(-mae(a.pitch.contour, b.pitch.contour) / 2.4);
    const slope = Math.exp(-Math.abs(a.pitch.slopeSemitone - b.pitch.slopeSemitone) / 5.5);
    const octaves = Math.abs(Math.log2(a.pitch.medianHz / b.pitch.medianHz));
    const register = Math.exp(-octaves * 0.16);
    pitch = contour * 0.72 + slope * 0.18 + register * 0.1;
    return {
      score: timbre * 0.46 + envelope * 0.2 + pitch * 0.28 + duration * 0.06,
      timbre,
      envelope,
      duration,
      pitch,
      degraded: false,
    };
  }
  return {
    score: timbre * 0.62 + envelope * 0.3 + duration * 0.08,
    timbre,
    envelope,
    duration,
    degraded: true,
  };
}

function format(value: number): string {
  return value.toFixed(3);
}

function validateCandidateBound(
  candidate: VocalPhraseCandidate,
  index: number,
  ordinal: number,
  activity: ActivityMap,
  policy: PolicyProjection,
): { phrase?: ValidPhrase; reason?: string } {
  const basic = validatePhrase(candidate, index, ordinal, activity, policy);
  if (!basic.phrase) return basic;
  const acoustic = extractFromPcm(basic.phrase.runs, activity.pcm, policy);
  if (!acoustic) return { reason: 'not enough stable spectrum for an acoustic profile' };
  return { phrase: { ...basic.phrase, acoustic } };
}

function boundsOverlap(aStart: number, aEnd: number, bStart: number, bEnd: number): boolean {
  return Math.min(aEnd, bEnd) - Math.max(aStart, bStart) > EPS;
}

interface ContextScore {
  score: number;
  previousSim: number;
  nextSim: number;
}

function contextScoreFor(
  bPhrase: ValidPhrase,
  aContext: readonly ValidPhrase[],
  aStart: number,
  aRate: number,
  bStart: number,
  bRate: number,
  entryOffset: number,
): ContextScore {
  const planStart = (bPhrase.startSec - bStart - entryOffset) / bRate;
  const planEnd = (bPhrase.endSec - bStart - entryOffset) / bRate;
  const mapped = aContext.map(phrase => ({
    phrase,
    start: (phrase.startSec - aStart) / aRate,
    end: (phrase.endSec - aStart) / aRate,
  }));
  const previous = mapped.filter(item => item.end <= planStart + 0.02).sort((x, y) => y.end - x.end)[0];
  const next = mapped.filter(item => item.start >= planEnd - 0.02).sort((x, y) => x.start - y.start)[0];
  const sims: number[] = [];
  const previousSim = previous ? compareProfiles(previous.phrase.acoustic, bPhrase.acoustic).score : undefined;
  const nextSim = next ? compareProfiles(next.phrase.acoustic, bPhrase.acoustic).score : undefined;
  if (previousSim !== undefined) sims.push(previousSim);
  if (nextSim !== undefined) sims.push(nextSim);
  if (sims.length === 0) return { score: 0.5, previousSim: 0.5, nextSim: 0.5 };
  const best = Math.max(...sims);
  const mean = average(sims);
  return {
    score: best * 0.65 + mean * 0.35,
    previousSim: previousSim ?? mean,
    nextSim: nextSim ?? mean,
  };
}

function timingSlackForPass(
  protectStart: number,
  protectEnd: number,
  aRunsPlan: readonly { start: number; end: number }[],
): number | undefined {
  for (const run of aRunsPlan) {
    if (boundsOverlap(protectStart, protectEnd, run.start, run.end)) return undefined;
  }
  let gapStart = 0;
  let gapEnd = Number.POSITIVE_INFINITY;
  for (const run of aRunsPlan) {
    if (run.end <= protectStart + EPS) gapStart = Math.max(gapStart, run.end);
    if (run.start >= protectEnd - EPS) gapEnd = Math.min(gapEnd, run.start);
  }
  return Math.max(0, Math.min(protectStart - gapStart, gapEnd - protectEnd));
}

function visiblePlacement(
  phrase: ValidPhrase,
  ordinal: number,
  selectedOrdinal: number,
  defaultOrdinal: number,
  bStart: number,
  bRate: number,
  entryOffset: number,
  duration: number,
): VocalThreadPhrase {
  const plannedStartSec = (phrase.startSec - bStart - entryOffset) / bRate;
  const plannedEndSec = (phrase.endSec - bStart - entryOffset) / bRate;
  const visibleStartSec = Math.max(0, plannedStartSec);
  const visibleEndSec = Math.min(duration, plannedEndSec);
  const hasVisible = visibleEndSec > visibleStartSec + 1e-6;
  let disposition: VocalPhraseDisposition;
  if (ordinal < defaultOrdinal) disposition = 'muted-before-default';
  else if (ordinal < selectedOrdinal) disposition = 'prefix-pass';
  else if (ordinal === selectedOrdinal) disposition = 'target';
  else if (plannedStartSec < duration - EPS) disposition = 'continuation';
  else disposition = 'outside-window';
  return {
    index: phrase.index,
    ordinal,
    text: phrase.text,
    declaredStartSec: phrase.declaredStartSec,
    declaredEndSec: phrase.declaredEndSec,
    sourceStartSec: phrase.startSec,
    sourceEndSec: phrase.endSec,
    plannedStartSec,
    plannedEndSec,
    visibleStartSec: hasVisible ? visibleStartSec : null,
    visibleEndSec: hasVisible ? visibleEndSec : null,
    disposition,
    confidence: phrase.confidence,
    acoustic: phrase.acoustic,
  };
}

function invalidPlacement(candidate: VocalPhraseCandidate, index: number, ordinal: number): VocalThreadPhrase {
  const confidence = finite(candidate.confidence) ? clamp01(candidate.confidence) : 1;
  return {
    index,
    ordinal,
    text: candidate.text,
    declaredStartSec: finite(candidate.startSec) ? candidate.startSec : 0,
    declaredEndSec: finite(candidate.endSec) ? candidate.endSec : 0,
    sourceStartSec: null,
    sourceEndSec: null,
    plannedStartSec: null,
    plannedEndSec: null,
    visibleStartSec: null,
    visibleEndSec: null,
    disposition: 'invalid',
    confidence,
  };
}

/**
 * Validate actual sung boundaries, enumerate candidate target phrases, and
 * return the complete short vocal thread. Returns undefined when the default
 * phrase or A's actual final phrase cannot be verified.
 */
export function planVocalThread(request: VocalThreadRequest): VocalThreadResult | undefined {
  try {
    const policy = safePolicy(request.policy);
    const duration = request.durationSec;
    const aRate = finite(request.a?.rate) && request.a.rate > 0 ? request.a.rate : 1;
    const bRate = finite(request.b?.rate) && request.b.rate > 0 ? request.b.rate : 1;
    if (!(duration > 0) || !finite(request.a?.planStartSec) || !finite(request.b?.planStartSec)) return undefined;
    if (!finite(request.a?.targetEndSec) || !Array.isArray(request.b?.phrases) || request.b.phrases.length === 0) return undefined;

    const allowCache = request.policy === undefined;
    const cachedA = allowCache ? defaultActivity(request.spanA) : undefined;
    const cachedB = allowCache ? defaultActivity(request.spanB) : undefined;
    const pcmA = cachedA?.pcm ?? readPcm(request.spanA);
    const pcmB = cachedB?.pcm ?? readPcm(request.spanB);
    if (!pcmA || !pcmB) return undefined;
    const activityA = allowCache ? cachedDefaultActivity(request.spanA, policy) : mapActivity(pcmA, policy);
    const activityB = allowCache ? cachedDefaultActivity(request.spanB, policy) : mapActivity(pcmB, policy);
    if (!activityA || !activityB || activityA.runs.length === 0 || activityB.runs.length === 0) return undefined;

    const aPlanStart = request.a.planStartSec;
    const bPlanStart = request.b.planStartSec;
    const declaredTargetEndSource = aPlanStart + request.a.targetEndSec * aRate;

    // Validate optional A tail cues; the actual activity run is still required
    // to end at the supplied A target boundary.
    const validatedA: ValidPhrase[] = [];
    for (let i = 0; i < (request.a.phrases?.length ?? 0); i += 1) {
      const result = validateCandidateBound(request.a.phrases![i], i, i, activityA, policy);
      if (result.phrase) validatedA.push(result.phrase);
    }
    const targetAs = validatedA
      .filter(phrase => Math.abs(phrase.endSec - declaredTargetEndSource) <= Math.max(policy.boundaryToleranceSec * aRate, 0.12 * aRate))
      .sort((x, y) => Math.abs(x.endSec - declaredTargetEndSource) - Math.abs(y.endSec - declaredTargetEndSource));

    let aTarget: ValidPhrase | undefined = targetAs[0];
    if (!aTarget) {
      const nearestRun = activityA.runs
        .filter(run => Math.abs(run.endSec - declaredTargetEndSource) <= policy.boundaryToleranceSec * aRate)
        .sort((x, y) => Math.abs(x.endSec - declaredTargetEndSource) - Math.abs(y.endSec - declaredTargetEndSource))[0];
      if (nearestRun) {
        const profile = profileFromRun(nearestRun, pcmA, policy, -1, 0);
        if (profile) aTarget = { ...profile, declaredStartSec: nearestRun.startSec, declaredEndSec: nearestRun.endSec };
      }
    }
    if (!aTarget) return undefined;
    const aEndSec = (aTarget.endSec - aPlanStart) / aRate;
    if (!(aEndSec >= 0) || Math.abs(aEndSec - request.a.targetEndSec) > policy.boundaryToleranceSec * aRate) return undefined;

    // Any actual A voice after the claimed final phrase means the target end is
    // stale or cuts a continuing sentence, so no B entry is allowed to rely on it.
    const laterA = activityA.runs.some(run => {
      const start = (run.startSec - aPlanStart) / aRate;
      return run.startSec > aTarget!.endSec + 0.03 && start < duration + policy.tailGuardSec;
    });
    if (laterA) return undefined;

    const aRunsPlan = activityA.runs
      .map(run => ({ start: (run.startSec - aPlanStart) / aRate, end: (run.endSec - aPlanStart) / aRate }))
      .filter(run => run.end > -policy.leadGuardSec && run.start < duration + policy.tailGuardSec);

    const aContext: ValidPhrase[] = [];
    const seenA: { start: number; end: number }[] = [];
    for (const phrase of [...validatedA, aTarget]) {
      if (seenA.some(item => Math.abs(item.start - phrase.startSec) < 0.03 && Math.abs(item.end - phrase.endSec) < 0.03)) continue;
      seenA.push({ start: phrase.startSec, end: phrase.endSec });
      aContext.push(phrase);
    }
    aContext.sort((x, y) => x.startSec - y.startSec || x.index - y.index);

    const defaultIndex = Number.isInteger(request.b.defaultTargetIndex) ? request.b.defaultTargetIndex! : 0;
    if (defaultIndex < 0 || defaultIndex >= request.b.phrases.length) return undefined;

    // Stable source ordering. Input indices remain stable in every diagnostic.
    const orderedInput = request.b.phrases.map((candidate, index) => ({ candidate, index }));
    orderedInput.sort((x, y) => {
      const xs = finite(x.candidate.startSec) ? x.candidate.startSec : Number.POSITIVE_INFINITY;
      const ys = finite(y.candidate.startSec) ? y.candidate.startSec : Number.POSITIVE_INFINITY;
      return xs - ys || x.index - y.index;
    });

    const nodes: ({ valid: true; phrase: ValidPhrase; ordinal: number } | { valid: false; index: number; ordinal: number; candidate: VocalPhraseCandidate; reason: string })[] = [];
    for (let ordinal = 0; ordinal < orderedInput.length; ordinal += 1) {
      const { candidate, index } = orderedInput[ordinal];
      const checked = validateCandidateBound(candidate, index, ordinal, activityB, policy);
      if (checked.phrase) nodes.push({ valid: true, phrase: checked.phrase, ordinal });
      else nodes.push({ valid: false, index, ordinal, candidate, reason: checked.reason ?? 'invalid phrase' });
    }
    // Reject overlapping/duplicate cues rather than silently reordering words.
    for (let i = 1; i < nodes.length; i += 1) {
      const prev = nodes[i - 1];
      const cur = nodes[i];
      if (prev.valid && cur.valid && cur.phrase.startSec < prev.phrase.endSec - 0.02) {
        nodes[i] = { valid: false, index: cur.phrase.index, ordinal: cur.ordinal, candidate: request.b.phrases[cur.phrase.index], reason: 'overlaps the previous ordered phrase' };
      }
    }

    const defaultNode = nodes.find(node => node.valid && node.phrase.index === defaultIndex);
    if (!defaultNode || !defaultNode.valid) return undefined;
    const defaultOrdinal = defaultNode.phrase.ordinal;
    const defaultStartPlan = (defaultNode.phrase.startSec - bPlanStart) / bRate;
    if (!(defaultStartPlan >= -0.02) || defaultStartPlan > duration + policy.handoffGuardSec) return undefined;
    if (defaultStartPlan < aEndSec + policy.handoffGuardSec) return undefined;

    const degraded: string[] = [];
    if (!aTarget.acoustic.pitch) degraded.push('pitch unavailable for A target; timbre and envelope used');

    const aRunsForOverlap = aRunsPlan;
    const maxOrdinal = Math.min(nodes.length - 1, defaultOrdinal + policy.maxCandidates - 1);
    const evaluations: TargetEvaluation[] = [];
    const rejectedReasons: string[] = [];

    for (let targetOrdinal = defaultOrdinal; targetOrdinal <= maxOrdinal; targetOrdinal += 1) {
      const node = nodes[targetOrdinal];
      if (!node || !node.valid) {
        if (targetOrdinal > defaultOrdinal) rejectedReasons.push(`phrase[${node?.index ?? '?'}] skipped: ${node && !node.valid ? node.reason : 'unavailable'}`);
        continue;
      }
      const target = node.phrase;
      const entryOffset = targetOrdinal === defaultOrdinal ? 0 : target.startSec - defaultNode.phrase.startSec;
      if (targetOrdinal > defaultOrdinal && !(entryOffset > 0.02)) {
        rejectedReasons.push(`phrase[${target.index}] rejected: does not follow the default phrase in time`);
        continue;
      }
      const targetStart = (target.startSec - bPlanStart - entryOffset) / bRate;
      const targetEnd = (target.endSec - bPlanStart - entryOffset) / bRate;
      if (targetStart < aEndSec + policy.handoffGuardSec - EPS) {
        rejectedReasons.push(`phrase[${target.index}] rejected: enters before A's actual tail plus handoff guard`);
        continue;
      }
      if (targetStart > duration + 0.02 || targetStart < -0.02) {
        rejectedReasons.push(`phrase[${target.index}] rejected: target falls outside the transition window`);
        continue;
      }
      let validPrefix = true;
      let missingBetween = false;
      for (let ordinal = defaultOrdinal; ordinal < targetOrdinal; ordinal += 1) {
        const intermediate = nodes[ordinal];
        if (!intermediate?.valid) {
          missingBetween = true;
          rejectedReasons.push(`phrase[${intermediate?.index ?? '?'}] rejected: incomplete cue between default and target cannot be skipped`);
          break;
        }
      }
      if (missingBetween) continue;

      const passes: ValidPhrase[] = [];
      const passWindows: TargetEvaluation['passWindows'] = [];
      for (let ordinal = defaultOrdinal; ordinal < targetOrdinal; ordinal += 1) {
        const candidate = nodes[ordinal];
        if (!candidate.valid) { validPrefix = false; break; }
        const phrase = candidate.phrase;
        const start = (phrase.startSec - bPlanStart - entryOffset) / bRate;
        const end = (phrase.endSec - bPlanStart - entryOffset) / bRate;
        const protectStart = start - policy.leadGuardSec;
        const protectEnd = end + policy.tailGuardSec;
        if (start < 0 || end > duration || end > targetStart + EPS) {
          rejectedReasons.push(`phrase[${phrase.index}] rejected: preceding phrase is not fully inside the timeline before the target`);
          validPrefix = false;
          break;
        }
        if (protectStart < -EPS || protectEnd > duration + EPS) {
          rejectedReasons.push(`phrase[${phrase.index}] rejected: protection margin leaves the transition window`);
          validPrefix = false;
          break;
        }
        const slack = timingSlackForPass(protectStart, protectEnd, aRunsForOverlap);
        if (slack === undefined) {
          rejectedReasons.push(`phrase[${phrase.index}] rejected: overlaps A vocals inside the protected gap`);
          validPrefix = false;
          break;
        }
        const previousWindow = passWindows.at(-1);
        if (previousWindow && protectStart < previousWindow.protectEnd - EPS) {
          rejectedReasons.push(`phrase[${phrase.index}] rejected: protection margins of consecutive passes collide`);
          validPrefix = false;
          break;
        }
        if (protectEnd > targetStart - policy.handoffGuardSec + EPS) {
          rejectedReasons.push(`phrase[${phrase.index}] rejected: tail guard runs into the final target handoff`);
          validPrefix = false;
          break;
        }
        passes.push(phrase);
        passWindows.push({
          phrase,
          start,
          end,
          protectStart,
          protectEnd,
          timing: 0.72 + 0.28 * (1 - Math.exp(-slack / 0.25)),
        });
      }
      if (!validPrefix) continue;

      // Every actual B voiced run that would occur between plan t=0 and the
      // target must belong to a complete scheduled pass. This rejects hidden
      // fragments, shifted cues, and muting an unlisted word.
      const shiftedStart = bPlanStart + entryOffset;
      const stray = activityB.runs.find(run => {
        const start = (run.startSec - shiftedStart) / bRate;
        const end = (run.endSec - shiftedStart) / bRate;
        if (!(end > 0 && start < targetStart - 0.02)) return false;
        return !passWindows.some(pass => run.startSec >= pass.phrase.startSec - 0.04 && run.endSec <= pass.phrase.endSec + 0.04);
      });
      if (stray) {
        rejectedReasons.push(`phrase[${target.index}] rejected: unlisted B vocal activity would have to be muted before the target`);
        continue;
      }

      const comparison = compareProfiles(aTarget.acoustic, target.acoustic);
      if (!target.acoustic.pitch) degraded.push(`pitch unavailable for phrase[${target.index}]; comparison degraded`);
      const contextScores = passWindows.map(window => contextScoreFor(
        window.phrase, aContext, aPlanStart, aRate, bPlanStart, bRate, entryOffset,
      ).score);
      const contextScore = contextScores.length ? average(contextScores) : 0.6;
      const targetTiming = Math.exp(-Math.max(0, targetStart - aEndSec - policy.handoffGuardSec - 0.8) / 1.2);
      const timingScore = passWindows.length
        ? (passWindows.reduce((sum, pass) => sum + pass.timing, 0) + targetTiming) / (passWindows.length + 1)
        : targetTiming;
      const totalScore = policy.targetWeight * comparison.score
        + policy.contextWeight * contextScore
        + policy.timingWeight * timingScore
        - (targetOrdinal > defaultOrdinal ? policy.movePenalty : 0);
      evaluations.push({
        ordinal: targetOrdinal,
        target,
        passes,
        passWindows,
        targetStartSec: targetStart,
        targetEndSec: targetEnd,
        entryOffsetSec: entryOffset,
        finalScore: comparison.score,
        contextScore,
        timingScore,
        totalScore,
        comparison,
      });
    }

    const baseline = evaluations.find(item => item.ordinal === defaultOrdinal);
    if (!baseline) return undefined;
    let selected = baseline;
    // Strict improvement with an explicit margin. Equal scores retain baseline.
    for (const candidate of evaluations) {
      if (candidate.ordinal <= defaultOrdinal) continue;
      if (candidate.totalScore > baseline.totalScore + policy.minAdvanceScore + EPS
        && candidate.totalScore > selected.totalScore + EPS) {
        selected = candidate;
      }
    }
    const moved = selected.ordinal > defaultOrdinal;
    const gain = selected.totalScore - baseline.totalScore;
    if (!moved && defaultOrdinal < maxOrdinal) {
      const best = evaluations
        .filter(item => item.ordinal > defaultOrdinal)
        .sort((x, y) => y.totalScore - x.totalScore || x.ordinal - y.ordinal)[0];
      if (best) {
        const advantage = best.totalScore - baseline.totalScore;
        rejectedReasons.unshift(advantage > 0
          ? `later phrases did not clear the ${format(policy.minAdvanceScore)} advantage margin (best +${format(advantage)})`
          : `later phrases scored below the default by ${format(-advantage)}`);
      }
    }

    const selectedOffset = selected.entryOffsetSec;
    const phrases: VocalThreadPhrase[] = [];
    for (const node of nodes) {
      if (!node.valid) {
        phrases.push(invalidPlacement(request.b.phrases[node.index], node.index, node.ordinal));
      } else {
        phrases.push(visiblePlacement(
          node.phrase,
          node.ordinal,
          selected.ordinal,
          defaultOrdinal,
          bPlanStart,
          bRate,
          selectedOffset,
          duration,
        ));
      }
    }
    phrases.sort((x, y) => x.ordinal - y.ordinal);
    const targetPhrase = phrases.find(item => item.ordinal === selected.ordinal && item.disposition === 'target');
    if (!targetPhrase) return undefined;

    const passes: VocalThreadPass[] = selected.passWindows.map(window => ({
      phraseIndex: window.phrase.index,
      ordinal: window.phrase.ordinal,
      start: window.start,
      end: window.end,
      protectStart: window.protectStart,
      protectEnd: window.protectEnd,
    }));
    const entries: VocalProtectionWindow[] = [
      ...selected.passWindows.map(window => ({
        phraseIndex: window.phrase.index,
        ordinal: window.phrase.ordinal,
        kind: 'pass' as const,
        voiceStartSec: window.start,
        voiceEndSec: window.end,
        guardBeforeSec: policy.leadGuardSec,
        guardAfterSec: policy.tailGuardSec,
        protectStartSec: window.protectStart,
        protectEndSec: window.protectEnd,
      })),
      {
        phraseIndex: selected.target.index,
        ordinal: selected.target.ordinal,
        kind: 'target',
        voiceStartSec: selected.targetStartSec,
        voiceEndSec: selected.targetEndSec,
        guardBeforeSec: policy.handoffGuardSec,
        guardAfterSec: policy.tailGuardSec,
        protectStartSec: selected.targetStartSec - policy.handoffGuardSec,
        protectEndSec: selected.targetEndSec + policy.tailGuardSec,
      },
    ];
    const firstSec = passes.length ? passes[0].start : selected.targetStartSec;
    const reasons: string[] = [];
    if (moved) {
      reasons.push(`moved to phrase[${selected.target.index}]: target ${format(selected.finalScore)}, context ${format(selected.contextScore)}, timing ${format(selected.timingScore)}, gain +${format(gain)}`);
      for (const pass of selected.passWindows) {
        reasons.push(`phrase[${pass.phrase.index}] complete in A gap ${format(pass.protectStart)}-${format(pass.protectEnd)}s`);
      }
      if (selected.comparison.degraded) reasons.push('pitch contour unavailable; timbre and envelope fallback used');
    } else {
      reasons.push(`kept default phrase ordinal ${defaultOrdinal}: gain ${format(gain)} below move margin ${format(policy.minAdvanceScore)}`);
    }
    reasons.push(...rejectedReasons.slice(0, 8));

    return {
      targetIndex: selected.target.index,
      targetOrdinal: selected.target.ordinal,
      targetPhrase,
      entryOffsetSec: selectedOffset,
      offsetSec: selectedOffset,
      entryShiftSec: selectedOffset / bRate,
      aEndSec,
      endSec: aEndSec,
      targetStartSec: selected.targetStartSec,
      targetEndSec: selected.targetEndSec,
      firstSec,
      line: selected.target.ordinal + 1,
      phrases,
      passes,
      score: selected.totalScore,
      baselineScore: baseline.totalScore,
      gain,
      moved,
      reasons,
      protection: {
        leadGuardSec: policy.leadGuardSec,
        tailGuardSec: policy.tailGuardSec,
        handoffGuardSec: policy.handoffGuardSec,
        entries,
      },
      acoustic: {
        aTarget: aTarget.acoustic,
        bTarget: selected.target.acoustic,
        degraded: [...new Set(degraded)],
      },
    };
  } catch {
    return undefined;
  }
}

export interface DetectedVocalPhrase {
  /** Source-file seconds of real voiced audio, already separated from residual noise. */
  startSec: number;
  endSec: number;
  confidence: number;
}

/**
 * 从已经解码的人声分轨检测完整发声段。供实时引擎把 LRC 的字头对齐到真实音频，
 * 每个发声段仍由 planVocalThread 按完整句和保护边缘重新验证。
 */
export function detectVocalPhrases(span: SixStemSpan): DetectedVocalPhrase[] {
  try {
    const policy = safePolicy(undefined);
    const activity = cachedDefaultActivity(span, policy);
    if (!activity) return [];
    return activity.runs
      .filter(run => Number.isFinite(run.startSec) && Number.isFinite(run.endSec) && run.endSec > run.startSec)
      .map(run => ({ startSec: run.startSec, endSec: run.endSec, confidence: run.confidence }));
  } catch {
    return [];
  }
}
