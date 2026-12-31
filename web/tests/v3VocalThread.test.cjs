const test = require('node:test');
const assert = require('node:assert/strict');
const ts = require('typescript');
const fs = require('node:fs');

require.extensions['.ts'] = (mod, filename) => mod._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText, filename);

const { SIX_STEMS } = require('../src/audio/v3/types.ts');
const { planVocalThread, DEFAULT_VOCAL_THREAD_POLICY } = require('../src/audio/v3/vocalThread.ts');

const SAMPLE_RATE = 24000;
const TAU = Math.PI * 2;

// Formant targets make the synthetic harmonics behave like different sung vowels.
const VOWELS = {
  a: [[730, 0.55, 95], [1090, 0.38, 120], [2440, 0.12, 170]],
  i: [[270, 0.56, 65], [2290, 0.4, 110], [3010, 0.14, 150]],
  u: [[320, 0.58, 55], [760, 0.28, 85], [2250, 0.08, 150]],
  e: [[530, 0.52, 70], [1840, 0.38, 105], [2480, 0.12, 150]],
};

function formantWeight(frequency, vowel) {
  let weight = 0.012;
  for (const [center, gain, width] of VOWELS[vowel]) {
    const d = (frequency - center) / width;
    weight += gain * Math.exp(-0.5 * d * d);
  }
  return weight;
}

function envelopeAt(t, duration, attack, release) {
  const rise = attack > 0 ? Math.sin(Math.PI * 0.5 * Math.min(1, t / attack)) : 1;
  const fall = release > 0 ? Math.sin(Math.PI * 0.5 * Math.min(1, (duration - t) / release)) : 1;
  return rise * rise * fall * fall;
}

function addVoice(data, phrase) {
  const {
    start, end, vowel, pitch, amp = 0.075, attack = 0.035, release = 0.055,
  } = phrase;
  const duration = end - start;
  const [f0, f1 = f0] = pitch;
  const maxHarmonic = Math.max(1, Math.min(12, Math.floor(5600 / Math.max(f0, f1))));
  const weights = [];
  let weightSum = 0;
  for (let k = 1; k <= maxHarmonic; k += 1) {
    const averageFrequency = k * (f0 + f1) * 0.5;
    const weight = formantWeight(averageFrequency, vowel);
    weights.push(weight);
    weightSum += weight;
  }
  const i0 = Math.max(0, Math.round(start * SAMPLE_RATE));
  const i1 = Math.min(data.length, Math.round(end * SAMPLE_RATE));
  for (let i = i0; i < i1; i += 1) {
    const t = i / SAMPLE_RATE - start;
    const u = Math.min(1, Math.max(0, t / duration));
    const frequency = f0 + (f1 - f0) * u;
    const phase = TAU * (f0 * t + 0.5 * (f1 - f0) * t * t / duration);
    let value = 0;
    for (let k = 1; k <= maxHarmonic; k += 1) {
      value += weights[k - 1] * Math.sin(k * phase + 0.07 * k * k);
    }
    data[i] += amp * envelopeAt(t, duration, attack, release) * value / weightSum;
    // A little direct fundamental keeps quiet, low-register phrases measurable.
    data[i] += amp * 0.08 * envelopeAt(t, duration, attack, release) * Math.sin(phase);
    void frequency;
  }
}

// Inharmonic partials intentionally defeat a stable autocorrelation pitch, while
// retaining a repeatable spectral envelope for the degraded timbre-only path.
function addNoiseVowel(data, phrase) {
  const { start, end, vowel, amp = 0.055, attack = 0.04, release = 0.06 } = phrase;
  const duration = end - start;
  const components = [];
  let state = 0x51f15e;
  let total = 0;
  for (let i = 0; i < 34; i += 1) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    const frequency = 115 + (state / 0xffffffff) * 4400;
    const weight = formantWeight(frequency, vowel);
    components.push({ frequency, weight, phase: (state % 6283) / 1000 });
    total += weight;
  }
  const i0 = Math.max(0, Math.round(start * SAMPLE_RATE));
  const i1 = Math.min(data.length, Math.round(end * SAMPLE_RATE));
  for (let i = i0; i < i1; i += 1) {
    const t = i / SAMPLE_RATE - start;
    let value = 0;
    for (const component of components) {
      value += component.weight * Math.sin(TAU * component.frequency * t + component.phase);
    }
    data[i] += amp * envelopeAt(t, duration, attack, release) * value / total;
  }
}

function addGhost(data, ghost) {
  const { start, end, frequency = 920, amp = 0.0022, decay = 0 } = ghost;
  const i0 = Math.max(0, Math.round(start * SAMPLE_RATE));
  const i1 = Math.min(data.length, Math.round(end * SAMPLE_RATE));
  for (let i = i0; i < i1; i += 1) {
    const t = i / SAMPLE_RATE - start;
    const level = decay > 0 ? amp * Math.exp(-t / decay) : amp;
    data[i] += level * Math.sin(TAU * frequency * t);
  }
}

function makeSpan(duration, phrases = [], ghosts = []) {
  const data = new Float32Array(Math.round(duration * SAMPLE_RATE));
  for (const phrase of phrases) {
    if (phrase.kind === 'band-noise') addNoiseVowel(data, phrase);
    else addVoice(data, phrase);
  }
  for (const ghost of ghosts) addGhost(data, ghost);
  const buffer = {
    numberOfChannels: 1,
    sampleRate: SAMPLE_RATE,
    length: data.length,
    duration: data.length / SAMPLE_RATE,
    getChannelData: () => data,
  };
  return {
    startSec: 0,
    durationSec: duration,
    stems: Object.fromEntries(SIX_STEMS.map(stem => [stem, buffer])),
  };
}

function cues(entries) {
  return entries.map(([startSec, endSec, extra = {}]) => ({ startSec, endSec, ...extra }));
}

function fixture() {
  const aPhrases = [
    { start: 1.0, end: 1.7, vowel: 'u', pitch: [175, 190], attack: 0.09 },
    { start: 6.85, end: 7.28, vowel: 'i', pitch: [220, 330], attack: 0.035 },
  ];
  // This ghost sits in the intended A gap, below the stem noise floor.
  const aGhosts = [{ start: 5.95, end: 6.58, frequency: 1460, amp: 0.0024, decay: 0.45 }];
  const bPhrases = [
    { start: 7.45, end: 8.15, vowel: 'a', pitch: [300, 180], attack: 0.025 },
    { start: 9.0, end: 9.85, vowel: 'i', pitch: [220, 330], attack: 0.035 },
  ];
  return { aPhrases, aGhosts, bPhrases };
}

function requestFor(aPhrases, bPhrases, overrides = {}) {
  const durationSec = overrides.durationSec ?? 8.5;
  const spanA = overrides.spanA ?? makeSpan(9.2, aPhrases, overrides.aGhosts ?? []);
  const spanB = overrides.spanB ?? makeSpan(11.4, bPhrases, overrides.bGhosts ?? []);
  return {
    spanA,
    spanB,
    a: {
      planStartSec: 0,
      rate: 1,
      phrases: overrides.aCues ?? cues(aPhrases.filter(p => p.kind !== 'band-noise').map(p => [p.start, p.end])),
      targetEndSec: overrides.aTargetEndSec ?? aPhrases.at(-1).end,
    },
    b: {
      planStartSec: 0,
      rate: 1,
      phrases: overrides.bCues ?? cues(bPhrases.filter(p => p.kind !== 'band-noise').map(p => [p.start, p.end])),
      defaultTargetIndex: 0,
    },
    durationSec,
    policy: overrides.policy,
  };
}

test('默认首句最合适时保留默认入口，句界和保护时间来自实际人声', () => {
  const { aPhrases, aGhosts, bPhrases } = fixture();
  bPhrases[0] = { start: 7.45, end: 8.15, vowel: 'i', pitch: [220, 330], attack: 0.035 };
  bPhrases[1] = { start: 9.0, end: 10.05, vowel: 'a', pitch: [300, 170], attack: 0.08 };
  const input = requestFor(aPhrases, bPhrases, { aGhosts });
  const plan = planVocalThread(input);
  assert.ok(plan);
  assert.equal(plan.moved, false);
  assert.equal(plan.targetIndex, 0);
  assert.equal(plan.entryOffsetSec, 0);
  assert.equal(plan.passes.length, 0);
  assert.equal(plan.phrases[0].disposition, 'target');
  assert.ok(Math.abs(plan.phrases[0].sourceStartSec - 7.45) < 0.06);
  assert.ok(Math.abs(plan.phrases[0].sourceEndSec - 8.15) < 0.06);
  assert.ok(Math.abs(plan.aEndSec - 7.28) < 0.06);
  assert.ok(plan.targetStartSec >= plan.aEndSec + DEFAULT_VOCAL_THREAD_POLICY.handoffGuardSec - 1e-6);
  assert.equal(plan.protection.entries.length, 1);
  assert.equal(plan.protection.entries[0].kind, 'target');
  assert.equal(DEFAULT_VOCAL_THREAD_POLICY.version, 'vocal-thread-2026.12-1');
});

test('后续整句明显更合适且前句完整落入 A 空隙时移动入口并保留所有完整唱句', () => {
  const { aPhrases, aGhosts, bPhrases } = fixture();
  const plan = planVocalThread(requestFor(aPhrases, bPhrases, { aGhosts }));
  assert.ok(plan);
  assert.equal(plan.moved, true);
  assert.equal(plan.targetIndex, 1);
  assert.ok(Math.abs(plan.entryOffsetSec - 1.55) < 0.08);
  assert.ok(Math.abs(plan.entryShiftSec - plan.entryOffsetSec) < 1e-12);
  assert.equal(plan.passes.length, 1);
  assert.equal(plan.passes[0].phraseIndex, 0);
  assert.ok(plan.passes[0].start > 5.75 && plan.passes[0].end < 6.75);
  assert.ok(plan.passes[0].protectStart < plan.passes[0].start);
  assert.ok(plan.passes[0].protectEnd > plan.passes[0].end);
  assert.ok(plan.passes[0].end < plan.targetStartSec);
  assert.ok(plan.aEndSec + plan.protection.handoffGuardSec <= plan.targetStartSec + 1e-6);
  assert.equal(plan.firstSec, plan.passes[0].start);
  assert.equal(plan.line, 2);
  assert.equal(plan.phrases[0].disposition, 'prefix-pass');
  assert.equal(plan.phrases[1].disposition, 'target');
  assert.ok(plan.phrases[0].visibleStartSec !== null && plan.phrases[0].visibleEndSec !== null);
  assert.ok(plan.phrases[1].visibleStartSec !== null && plan.phrases[1].visibleEndSec !== null);
  assert.ok(plan.score > plan.baselineScore + DEFAULT_VOCAL_THREAD_POLICY.minAdvanceScore);
  assert.ok(plan.reasons.some(reason => reason.startsWith('moved to phrase[1]')));
  assert.deepEqual(plan.protection.entries.map(entry => entry.kind), ['pass', 'target']);
  assert.ok(plan.protection.entries[0].protectEndSec <= plan.protection.entries[1].protectStartSec + 1e-6);
});

test('前置句撞上 A 正在唱的词时拒绝整个后续方案并回到默认首句', () => {
  const { aPhrases, bPhrases } = fixture();
  const collision = { start: 5.98, end: 6.32, vowel: 'e', pitch: [190, 205], attack: 0.02 };
  const aWithCollision = [aPhrases[0], collision, aPhrases[1]];
  const plan = planVocalThread(requestFor(aWithCollision, bPhrases));
  assert.ok(plan);
  assert.equal(plan.targetIndex, 0);
  assert.equal(plan.moved, false);
  assert.equal(plan.entryOffsetSec, 0);
  assert.equal(plan.passes.length, 0);
  assert.ok(plan.reasons.some(reason => reason.includes('overlaps A vocals')));
  assert.equal(plan.phrases.filter(phrase => phrase.disposition === 'prefix-pass').length, 0);
});

test('歌词错位、半句边界和只有残响的候选都被过滤，不能切入后续目标', () => {
  const { aPhrases, bPhrases } = fixture();
  const bWithBadCues = [
    bPhrases[0],
    bPhrases[1],
    { start: 10.6, end: 11.3, vowel: 'u', pitch: [180, 190] },
  ];
  const bCues = cues([
    [7.45, 8.15],
    [9.22, 10.07], // actual phrase is 220 ms earlier
    [10.45, 11.15], // only low-level residual exists here
  ]);
  const bGhosts = [{ start: 10.45, end: 11.15, frequency: 780, amp: 0.0025, decay: 0.5 }];
  const plan = planVocalThread(requestFor(aPhrases, bWithBadCues, { bCues, bGhosts }));
  assert.ok(plan);
  assert.equal(plan.targetIndex, 0);
  assert.equal(plan.moved, false);
  assert.equal(plan.phrases[1].disposition, 'invalid');
  assert.equal(plan.phrases[2].disposition, 'invalid');
  assert.equal(plan.phrases[1].sourceStartSec, null);
  assert.ok(plan.reasons.some(reason => reason.includes('voiced boundaries miss the cue')));
});

test('连续两句没有换气边界时不能把中间点当作完整句', () => {
  const a = [{ start: 6.85, end: 7.28, vowel: 'i', pitch: [220, 330] }];
  const b = [
    { start: 7.45, end: 8.2, vowel: 'i', pitch: [220, 330], release: 0 },
    { start: 8.2, end: 8.8, vowel: 'a', pitch: [300, 180], attack: 0 },
  ];
  const input = requestFor(a, b, { bCues: cues([[7.45, 8.15], [8.15, 8.8]]) });
  assert.equal(planVocalThread(input), undefined);
});

test('不同八度但相对音高轨迹一致时优先于音区接近却走向相反的句', () => {
  const a = [
    { start: 1.0, end: 1.7, vowel: 'u', pitch: [175, 190] },
    { start: 6.85, end: 7.28, vowel: 'e', pitch: [220, 330] },
  ];
  const b = [
    { start: 7.45, end: 8.15, vowel: 'e', pitch: [330, 220] },
    { start: 9.0, end: 9.85, vowel: 'e', pitch: [440, 660] },
  ];
  const plan = planVocalThread(requestFor(a, b));
  assert.ok(plan);
  assert.equal(plan.moved, true);
  assert.equal(plan.targetIndex, 1);
  assert.ok(plan.acoustic.aTarget.pitch, 'A pitch should be reliable');
  assert.ok(plan.acoustic.bTarget.pitch, 'B pitch should be reliable');
  assert.ok(plan.acoustic.bTarget.pitch.medianHz / plan.acoustic.aTarget.pitch.medianHz > 1.6);
  assert.ok(plan.acoustic.bTarget.pitch.contour[7] > plan.acoustic.bTarget.pitch.contour[0]);
  assert.ok(plan.acoustic.aTarget.pitch.contour[7] > plan.acoustic.aTarget.pitch.contour[0]);
});

test('音高不可靠时自动降级为音色和起止包络，不虚构音高', () => {
  const a = [{ start: 6.85, end: 7.28, vowel: 'i', kind: 'band-noise' }];
  const b = [
    { start: 7.45, end: 8.15, vowel: 'i', kind: 'band-noise' },
    { start: 9.0, end: 9.85, vowel: 'a', pitch: [220, 190] },
  ];
  const input = requestFor(a, b, {
    aCues: cues([[6.85, 7.28]]),
    bCues: cues([[7.45, 8.15], [9.0, 9.85]]),
  });
  const plan = planVocalThread(input);
  assert.ok(plan);
  assert.equal(plan.targetIndex, 0);
  assert.equal(plan.acoustic.aTarget.pitch, undefined);
  assert.ok(plan.acoustic.degraded.some(reason => reason.includes('pitch unavailable')));
  assert.ok(plan.score > 0 && Number.isFinite(plan.score));
});

test('同一输入重复规划结果逐字段一致，且不修改调用方候选', () => {
  const { aPhrases, aGhosts, bPhrases } = fixture();
  const input = requestFor(aPhrases, bPhrases, { aGhosts });
  const before = JSON.stringify(input.b.phrases);
  const first = planVocalThread(input);
  const second = planVocalThread(input);
  const third = planVocalThread(input);
  assert.ok(first);
  assert.deepEqual(second, first);
  assert.deepEqual(third, first);
  assert.equal(JSON.stringify(input.b.phrases), before);
});
