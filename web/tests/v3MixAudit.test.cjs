'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');

require.extensions['.ts'] = (mod, filename) => mod._compile(
  ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText,
  filename,
);

const { SIX_STEMS } = require('../src/audio/v3/types.ts');
const {
  auditCompiledPlan,
  analyzePcm,
  measureTransitionPcm,
  formatPlanAuditReport,
  formatPcmAnalysisReport,
  formatTransitionPcmReport,
  FUNCTIONAL_LAYERS,
} = require('../src/audio/v3/mixAudit.ts');

function plan(overrides = {}) {
  return {
    id: 'mix-audit-test',
    family: 'structural',
    bars: 4,
    durationSec: 2,
    automations: [],
    events: [],
    intent: 'measure test',
    signature: ['a', 'b', 'c'],
    ...overrides,
  };
}

function auto(deck, stem, param, points) {
  return {
    key: `${deck}:${stem}:${param}`,
    deck,
    stem,
    param,
    points: points.map((point) => ({ t: point.t, v: point.v, curve: point.curve ?? 'linear' })),
  };
}

function flat(deck, stem, param, value, duration = 2) {
  return auto(deck, stem, param, [
    { t: 0, v: value, curve: 'hold' },
    { t: duration, v: value, curve: 'hold' },
  ]);
}

function event(kind, fields, order = 0) {
  return { kind, order, ...fields };
}

function sine(samples, sampleRate, frequency, amplitude = 1, phase = 0) {
  const out = new Float32Array(samples);
  for (let i = 0; i < samples; i += 1) {
    out[i] = amplitude * Math.sin((2 * Math.PI * frequency * i) / sampleRate + phase);
  }
  return out;
}

function near(actual, expected, tolerance, message) {
  assert.ok(
    Number.isFinite(actual) && Math.abs(actual - expected) <= tolerance,
    `${message ?? 'near'}: expected ${expected} +/- ${tolerance}, got ${actual}`,
  );
}

function assertFiniteNumbers(value, path = 'report', seen = new Set()) {
  if (typeof value === 'number') {
    assert.ok(Number.isFinite(value), `${path} must be finite, got ${value}`);
    return;
  }
  if (!value || typeof value !== 'object' || seen.has(value)) return;
  seen.add(value);
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      assert.ok(i in value, `${path}[${i}] must not be a sparse hole`);
      assertFiniteNumbers(value[i], `${path}[${i}]`, seen);
    }
    return;
  }
  for (const [key, child] of Object.entries(value)) assertFiniteNumbers(child, `${path}.${key}`, seen);
}

test('正常换手：功能层连续、无多余静音、尾部恢复干净', () => {
  const automations = [];
  for (const stem of SIX_STEMS) {
    automations.push(auto('a', stem, 'gain', [
      { t: 0, v: 1, curve: 'hold' },
      { t: 0.2, v: 1, curve: 'linear' },
      { t: 0.8, v: 0, curve: 'hold' },
      { t: 2, v: 0, curve: 'hold' },
    ]));
    automations.push(auto('b', stem, 'gain', [
      { t: 0, v: 0, curve: 'hold' },
      { t: 0.2, v: 0, curve: 'linear' },
      { t: 0.8, v: 1, curve: 'hold' },
      { t: 2, v: 1, curve: 'hold' },
    ]));
  }
  const compiled = plan({ automations });
  const report = auditCompiledPlan(compiled, { labels: [{ t: 0, endSec: 2, expectedSupport: { harmony: 1 } }] });
  assert.equal(report.ok, true);
  assert.equal(report.validity.ok, true);
  assert.equal(report.layers.harmony.unintentionalGapSec, 0);
  assert.equal(report.layers.harmony.handoff, 'a-to-b');
  near(report.layers.harmony.handoffAtSec, 0.5, 0.03, 'harmony handoff crossing');
  near(report.layers.harmony.maxRelativeDipDb, 0, 1e-6, 'linear complementary handoff dip');
  assert.equal(report.layers.harmony.coverage, 1);
  assert.equal(report.tracks.guitar.handoff, 'a-to-b');
  assert.equal(report.tracks.piano.handoff, 'a-to-b');
  assert.equal(report.clippingGain.potentialClipping, false);
  near(report.tail.aGainMax, 0, 1e-9, 'A tail gain');
  near(report.tail.bGainMin, 1, 1e-9, 'B tail min gain');
  near(report.tail.bGainMax, 1, 1e-9, 'B tail max gain');
  assert.deepEqual(report.tail.residualBParams, []);
  const text = formatPlanAuditReport(report);
  assert.match(text, /harmony/);
  assert.match(text, /tail:/);

  // 和声功能允许 A 的吉他交给 B 的钢琴，不需要同名乐器才能覆盖同一层。
  const crossInstrument = auditCompiledPlan(plan({
    automations: [
      auto('a', 'guitar', 'gain', [
        { t: 0, v: 1, curve: 'hold' },
        { t: 0.2, v: 1, curve: 'linear' },
        { t: 0.8, v: 0, curve: 'hold' },
        { t: 2, v: 0, curve: 'hold' },
      ]),
      auto('b', 'piano', 'gain', [
        { t: 0, v: 0, curve: 'hold' },
        { t: 0.2, v: 0, curve: 'linear' },
        { t: 0.8, v: 1, curve: 'hold' },
        { t: 2, v: 1, curve: 'hold' },
      ]),
      flat('a', 'other', 'gain', 0),
      flat('a', 'piano', 'gain', 0),
      flat('b', 'other', 'gain', 0),
      flat('b', 'guitar', 'gain', 0),
    ],
  }), { labels: [{ t: 0, endSec: 2, expectedSupport: { harmony: 1 } }] });
  assert.equal(crossInstrument.layers.harmony.handoff, 'a-to-b');
  assert.equal(crossInstrument.layers.harmony.unintentionalGapSec, 0);
  assert.equal(crossInstrument.tracks.guitar.handoff, 'a-only');
  assert.equal(crossInstrument.tracks.piano.handoff, 'b-only');
});

test('提前抽空伴奏坏例：和声层出现长期无意空档并判失败', () => {
  const compiled = plan({
    automations: [
      auto('a', 'guitar', 'gain', [
        { t: 0, v: 1, curve: 'hold' },
        { t: 0.3, v: 1, curve: 'linear' },
        { t: 0.4, v: 0, curve: 'hold' },
        { t: 2, v: 0, curve: 'hold' },
      ]),
      auto('b', 'piano', 'gain', [
        { t: 0, v: 0, curve: 'hold' },
        { t: 1.3, v: 0, curve: 'linear' },
        { t: 1.5, v: 1, curve: 'hold' },
        { t: 2, v: 1, curve: 'hold' },
      ]),
      flat('a', 'other', 'gain', 0),
      flat('a', 'piano', 'gain', 0),
      flat('b', 'other', 'gain', 0),
      flat('b', 'guitar', 'gain', 0),
    ],
  });
  const report = auditCompiledPlan(compiled, { labels: [{ t: 0, endSec: 2, expectedSupport: { harmony: 1 } }] });
  const harmony = report.layers.harmony;
  assert.equal(report.ok, false);
  assert.equal(harmony.handoff, 'a-then-b');
  assert.equal(harmony.unintentionalGapIntervals.length, 1);
  assert.ok(harmony.unintentionalGapSec > 0.8 && harmony.unintentionalGapSec < 1.0, harmony.unintentionalGapSec);
  assert.ok(harmony.maxGapSec > 0.8, harmony.maxGapSec);
  assert.ok(harmony.maxRelativeDipDb > 30, harmony.maxRelativeDipDb);
  assert.ok(harmony.coverage < 0.7, harmony.coverage);
  assert.ok(harmony.shortfallSec > 0.8, harmony.shortfallSec);
});

test('有意停顿豁免规划空档，也豁免带残响尾音的 PCM 片段', () => {
  const compiled = plan({
    automations: [
      auto('a', 'guitar', 'gain', [
        { t: 0, v: 1, curve: 'hold' },
        { t: 0.4, v: 0, curve: 'hold' },
        { t: 2, v: 0, curve: 'hold' },
      ]),
      auto('b', 'piano', 'gain', [
        { t: 0, v: 0, curve: 'hold' },
        { t: 0.8, v: 1, curve: 'hold' },
        { t: 2, v: 1, curve: 'hold' },
      ]),
      flat('a', 'other', 'gain', 0),
      flat('a', 'piano', 'gain', 0),
      flat('b', 'other', 'gain', 0),
      flat('b', 'guitar', 'gain', 0),
    ],
  });
  const planLabels = [
    { t: 0, endSec: 2, expectedSupport: { harmony: 1 } },
    { t: 0.4, endSec: 0.8, intentionalPause: ['harmony'], reason: 'drop before piano' },
  ];
  const planReport = auditCompiledPlan(compiled, { labels: planLabels });
  assert.equal(planReport.ok, true);
  assert.equal(planReport.layers.harmony.unintentionalGapSec, 0);
  near(planReport.layers.harmony.intentionalPauseSec, 0.4, 0.021, 'plan pause duration');
  near(planReport.layers.harmony.maxRelativeDipDb, 0, 1e-6, 'paused plan dip excluded');
  assert.equal(planReport.layers.harmony.intentionalPauseIntervals[0].reason, 'drop before piano');

  const sampleRate = 48000;
  const durationSec = 1.2;
  const length = Math.round(sampleRate * durationSec);
  const sourceA = sine(length, sampleRate, 220, 0.25);
  const sourceB = sine(length, sampleRate, 440, 0.25);
  const mixed = new Float32Array(length);
  for (let i = 0; i < length; i += 1) {
    const t = i / sampleRate;
    const gainA = t < 0.4 ? 1 : t < 0.48 ? 1 - (t - 0.4) / 0.08 : 0;
    const gainB = t < 0.72 ? 0 : t < 0.8 ? (t - 0.72) / 0.08 : 1;
    // 旧的 A 在有意停顿里留下衰减残响，不能被当作“真实伴奏已接上”。
    const reverbTail = t >= 0.42 ? 0.05 * Math.exp(-(t - 0.42) / 0.11) * Math.sin(2 * Math.PI * 220 * t) : 0;
    mixed[i] = gainA * sourceA[i] + gainB * sourceB[i] + reverbTail;
  }
  const report = measureTransitionPcm({
    sampleRate,
    mixed,
    labels: [
      { t: 0, endSec: durationSec, expectedSupport: { harmony: 1 } },
      { t: 0.4, endSec: 0.8, intentionalPause: ['harmony'], reason: 'reverb-only break' },
    ],
  });
  const harmony = report.layers.harmony;
  assert.equal(report.ok, true, report.verdict.failures.join('; '));
  assert.equal(harmony.unintentionalGapSec, 0);
  near(harmony.intentionalPauseSec, 0.4, 0.021, 'PCM pause duration');
  assert.ok(harmony.maxRelativeDipDb !== null && harmony.maxRelativeDipDb < 3, String(harmony.maxRelativeDipDb));
  assert.match(formatTransitionPcmReport(report), /PASS/);
});

test('NaN、越界、无效曲线和塌缩滤波被完整报告且不修改计划', () => {
  const broken = plan({
    durationSec: 2,
    automations: [
      auto('a', 'guitar', 'gain', [
        { t: -0.1, v: NaN, curve: 'linear' },
        { t: 1.2, v: 1, curve: 'linear' },
        { t: 0.5, v: 9, curve: 'exp' },
        { t: 1.0, v: 0, curve: 'hold' },
        { t: 2.5, v: 1, curve: 'bogus' },
      ]),
      flat('a', 'guitar', 'hp', 5000, 2),
      flat('a', 'guitar', 'lp', 1000, 2),
    ],
    events: [
      event('slice', { deck: 'a', stem: 'guitar', at: NaN, offset: -1, duration: 0, gain: 2, rate: 9, pan: 2 }),
      event('synth', { voice: 'sub-drop', at: 1, duration: 0.4, gain: 1 }),
    ],
  });
  const before = JSON.stringify(broken, (key, value) => (Number.isNaN(value) ? 'NaN' : value));
  const report = auditCompiledPlan(broken);
  const codes = new Set(report.validity.issues.map((issue) => issue.code));
  assert.equal(report.ok, false);
  assert.equal(report.validity.ok, false);
  assert.ok(report.validity.nonFinite.length >= 2, JSON.stringify(report.validity.nonFinite));
  assert.ok(report.validity.outOfRange.length >= 5, JSON.stringify(report.validity.outOfRange));
  for (const code of ['INVALID_CURVE', 'INVALID_EXP_CURVE', 'UNSORTED_POINTS', 'INVALID_FILTER_RANGE']) {
    assert.ok(codes.has(code), `missing ${code}`);
  }
  assert.equal(report.events.invalidCount, 1);
  assert.equal(report.events.items[0].unavailableReason, 'invalid-event');
  assertFiniteNumbers(report);
  assert.equal(JSON.stringify(broken, (key, value) => (Number.isNaN(value) ? 'NaN' : value)), before);
});

test('潜在削顶增益：单轨 >1 或 A+B 配对增益 >1 都会列出峰值', () => {
  const compiled = plan({
    durationSec: 1,
    automations: [
      flat('a', 'guitar', 'gain', 2, 1),
      flat('b', 'guitar', 'gain', 1, 1),
      flat('a', 'other', 'gain', 0, 1),
    ],
  });
  const report = auditCompiledPlan(compiled);
  assert.equal(report.validity.ok, true);
  assert.equal(report.clippingGain.potentialClipping, true);
  assert.equal(report.clippingGain.threshold, 1);
  near(report.clippingGain.maxSingleGain, 2, 1e-9, 'max single gain');
  near(report.clippingGain.maxPairedGain, 3, 1e-9, 'max paired gain');
  assert.equal(report.clippingGain.exceedFrames, 50);
  assert.equal(report.clippingGain.peaks[0].kind, 'pair');
  near(report.clippingGain.peaks[0].combinedGain, 3, 1e-9, 'top clipping peak');
});

test('人声重叠按实际双 deck 支撑统计，标签只豁免指定区间', () => {
  const compiled = plan({
    durationSec: 1,
    automations: [flat('a', 'vocals', 'gain', 1, 1), flat('b', 'vocals', 'gain', 1, 1)],
  });
  const report = auditCompiledPlan(compiled, {
    labels: [{ t: 0.5, endSec: 0.75, allowVocalOverlap: true, reason: 'intentional ad-lib' }],
  });
  near(report.vocalOverlap.overlapSec, 1, 1e-9, 'total vocal overlap');
  near(report.vocalOverlap.intentionalOverlapSec, 0.25, 0.021, 'intentional vocal overlap');
  near(report.vocalOverlap.unintentionalOverlapSec, 0.75, 0.021, 'unintentional vocal overlap');
  near(report.vocalOverlap.maxSimultaneousGain, 2, 1e-9, 'simultaneous vocal gain');
  assert.equal(report.vocalOverlap.unintentionalIntervals.length, 2);
});

test('不可用事件：标记缺失来源/层时只把相对基线新增的事件判为引入', () => {
  const labels = [{
    t: 0,
    endSec: 2,
    available: { harmony: false, low: false, pulse: true },
    availableStems: { guitar: false, bass: false },
  }];
  const missingEvents = [
    event('slice', { deck: 'b', stem: 'guitar', at: 0.4, offset: 0, duration: 0.5 }, 0),
    event('synth', { voice: 'sub-drop', at: 1, duration: 0.4 }, 1),
  ];
  const compiled = plan({
    events: [
      ...missingEvents,
      event('synth', { voice: 'noise-riser', at: 0.2, duration: 0.8 }, 2),
      event('stop', { deck: 'a', stem: 'guitar', at: 2 }, 3),
    ],
  });
  const first = auditCompiledPlan(compiled, { labels });
  assert.equal(first.events.total, 4);
  assert.equal(first.events.unavailableCount, 2);
  assert.equal(first.events.addedUnavailableCount, 2);
  assert.equal(first.events.introducesUnavailableEvent, true);
  assert.equal(first.ok, false);
  assert.equal(first.events.items[0].availability, 'unavailable');
  assert.equal(first.events.items[1].availability, 'unavailable');
  assert.equal(first.events.items[2].availability, 'not-source-dependent');

  const withBaseline = auditCompiledPlan(compiled, { labels, baselineEvents: missingEvents });
  assert.equal(withBaseline.events.unavailableCount, 2);
  assert.equal(withBaseline.events.addedUnavailableCount, 0);
  assert.equal(withBaseline.events.introducesUnavailableEvent, false);

  const newlyAdded = plan({
    events: [
      ...missingEvents,
      event('slice', { deck: 'b', stem: 'piano', at: 1.2, offset: 0, duration: 0.3 }, 2),
    ],
  });
  const addedReport = auditCompiledPlan(newlyAdded, { labels, baselineEvents: missingEvents });
  assert.equal(addedReport.events.addedUnavailableCount, 1);
  assert.equal(addedReport.events.introducesUnavailableEvent, true);
});

test('PCM 频段、双声道功率、静音、NaN/Infinity 与削顶测量', () => {
  const sampleRate = 48000;
  const length = Math.round(0.6 * sampleRate);
  const low = analyzePcm(sine(length, sampleRate, 100, 0.25), { sampleRate });
  assert.equal(low.frameCount, 30);
  near(low.hopSec, 0.02, 1e-9, 'default hop');
  near(low.windowSec, 0.06, 1e-9, 'default window');
  near(low.frames[5].energy, 0.03125, 0.004, '100Hz sine energy');
  near(low.frames[5].bands.low, 0.03125, 0.004, 'low band sine energy');
  assert.ok(low.frames[5].bands.low > low.frames[5].bands.lowMid * 20);

  const mid = analyzePcm(sine(length, sampleRate, 1000, 0.2), { sampleRate });
  near(mid.frames[5].bands.highMid, 0.02, 0.004, 'high-mid sine energy');
  assert.ok(mid.frames[5].bands.highMid > mid.frames[5].bands.low * 20);
  const high = analyzePcm(sine(length, sampleRate, 8000, 0.1), { sampleRate });
  near(high.frames[5].bands.high, 0.005, 0.0015, 'high sine energy');

  const monoLow = sine(length, sampleRate, 100, 0.25);
  const antiStereo = monoLow.map((value) => -value);
  const stereo = analyzePcm([monoLow, antiStereo], { sampleRate });
  assert.equal(stereo.channels, 2);
  near(stereo.frames[5].energy, 0.03125, 0.004, 'anti-phase stereo still carries power');
  near(stereo.frames[5].bands.low, 0.03125, 0.004, 'anti-phase stereo low band');

  const silence = analyzePcm(new Float32Array(Math.round(0.2 * sampleRate)), { sampleRate });
  assert.equal(silence.ok, true);
  assert.equal(silence.overall.energy, 0);
  assert.equal(silence.overall.rmsDb, -120);
  assert.equal(silence.frames[0].bands.low, 0);

  const dirty = new Float32Array(Math.round(0.1 * sampleRate));
  dirty[10] = 1.0;
  dirty[20] = -1.25;
  dirty[30] = NaN;
  dirty[40] = Infinity;
  const dirtyReport = analyzePcm(dirty, { sampleRate });
  assert.equal(dirtyReport.validSamples, false);
  assert.equal(dirtyReport.invalidSamples, 2);
  assert.equal(dirtyReport.clipping.clipped, true);
  assert.equal(dirtyReport.clipping.clippedSamples, 2);
  assert.equal(dirtyReport.clipping.peakAbs, 1.25);
  assert.equal(dirtyReport.clipping.firstClip.index, 10);
  assert.equal(dirtyReport.invalidSampleExamples[0].value, 'NaN');
  assert.equal(dirtyReport.ok, false);
  assertFiniteNumbers(dirtyReport);

  const again = analyzePcm(sine(length, sampleRate, 100, 0.25), { sampleRate });
  assert.deepEqual(low, again);
  assert.equal(JSON.stringify(low), JSON.stringify(again));
  const text = formatPcmAnalysisReport(low, 3);
  assert.match(text, /lowMid/);
  assert.match(text, /more frames/);
});

test('PCM 正常换手通过，提前抽空伴奏失败，尾段增益未恢复会单独报错', () => {
  const sampleRate = 48000;
  const durationSec = 1.2;
  const length = Math.round(sampleRate * durationSec);
  const sourceA = sine(length, sampleRate, 220, 0.25);
  const sourceB = sine(length, sampleRate, 440, 0.25);
  const labels = [{ t: 0, endSec: durationSec, expectedSupport: { harmony: 1 } }];

  const normalMixed = new Float32Array(length);
  for (let i = 0; i < length; i += 1) {
    const t = i / sampleRate;
    const gainA = t < 1 ? Math.cos((Math.PI / 2) * t) : 0;
    const gainB = t < 1 ? Math.sin((Math.PI / 2) * t) : 1;
    normalMixed[i] = gainA * sourceA[i] + gainB * sourceB[i];
  }
  const normal = measureTransitionPcm({ sampleRate, mixed: normalMixed, sourceA, sourceB, labels });
  assert.equal(normal.ok, true, normal.verdict.failures.join('; '));
  assert.equal(normal.layers.harmony.unintentionalGapSec, 0);
  assert.ok(normal.layers.harmony.maxRelativeDipDb !== null && normal.layers.harmony.maxRelativeDipDb < 1.5);
  assert.ok(normal.layers.harmony.coverage > 0.95);
  assert.equal(normal.tail.method, 'two-source-ls');
  near(normal.tail.estimatedGainB, 1, 0.02, 'tail B gain estimate');
  assert.ok(normal.tail.estimatedGainA !== null && Math.abs(normal.tail.estimatedGainA) < 0.02);
  assert.equal(normal.tail.bGainMatchesExpected, true);
  assert.equal(normal.tail.aGainMatchesExpected, true);
  assert.ok(normal.tail.fitResidualRatio < 1e-4);

  const badMixed = new Float32Array(length);
  for (let i = 0; i < length; i += 1) {
    const t = i / sampleRate;
    const gainA = t < 0.25 ? 1 : t < 0.35 ? 1 - (t - 0.25) / 0.1 : 0;
    const gainB = t < 0.9 ? 0 : t < 1.0 ? (t - 0.9) / 0.1 : 1;
    badMixed[i] = gainA * sourceA[i] + gainB * sourceB[i];
  }
  const bad = measureTransitionPcm({ sampleRate, mixed: badMixed, sourceA, sourceB, labels });
  const harmony = bad.layers.harmony;
  assert.equal(bad.ok, false);
  assert.ok(harmony.unintentionalGapSec > 0.45, harmony.unintentionalGapSec);
  assert.ok(harmony.maxRelativeDipDb !== null && harmony.maxRelativeDipDb > 30, String(harmony.maxRelativeDipDb));
  assert.ok(harmony.coverage < 0.8, String(harmony.coverage));
  assert.equal(harmony.unintentionalGapIntervals.length, 1);
  assert.ok(bad.verdict.failures.some((item) => item.includes('layer:harmony:unintentional-gap')));
  assert.equal(bad.tail.bGainMatchesExpected, true);

  const weakTailMixed = new Float32Array(length);
  for (let i = 0; i < length; i += 1) {
    const t = i / sampleRate;
    const gainA = t < 1 ? Math.cos((Math.PI / 2) * t) : 0;
    const gainB = (t < 1 ? Math.sin((Math.PI / 2) * t) : 1) * (t >= 1.05 ? 0.25 : 1);
    weakTailMixed[i] = gainA * sourceA[i] + gainB * sourceB[i];
  }
  const weakTail = measureTransitionPcm({
    sampleRate,
    mixed: weakTailMixed,
    sourceA,
    sourceB,
    // 只看已完成的换手段，把尾段剩余增益的变化单独留给 tail 报告。
    labels: [{ t: 0, endSec: 1.0, expectedSupport: { harmony: 1 } }],
  });
  assert.ok(weakTail.tail.remainingGain !== null && Math.abs(weakTail.tail.remainingGain - 0.25) < 0.03);
  assert.equal(weakTail.tail.bGainMatchesExpected, false);
  assert.ok(weakTail.tail.bGainErrorDb !== null && weakTail.tail.bGainErrorDb < -10);
  assert.equal(weakTail.ok, false);
  assert.ok(weakTail.verdict.failures.some((item) => item.startsWith('tail:b-gain')));
});

test('低频双源叠加：同相增厚、反相抵消、不同频率相加与双静音可区分', () => {
  const sampleRate = 48000;
  const length = Math.round(0.8 * sampleRate);
  const sourceA = sine(length, sampleRate, 50, 0.2);
  const samePhase = sine(length, sampleRate, 50, 0.2);
  const sum = new Float32Array(length);
  for (let i = 0; i < length; i += 1) sum[i] = sourceA[i] + samePhase[i];
  const inPhase = measureTransitionPcm({ sampleRate, mixed: sum, sourceA, sourceB: samePhase });
  assert.equal(inPhase.lowOverlap.available, true);
  near(inPhase.lowOverlap.overlapSec, 0.8, 0.021, 'in-phase overlap duration');
  near(inPhase.lowOverlap.maxConstructiveCoherenceDb, 3.01, 0.35, 'coherent +3 dB');
  near(inPhase.lowOverlap.maxCombinedToSourceDb, 6.02, 0.45, 'double coherent energy');
  assert.equal(inPhase.lowOverlap.bActiveInTail, true);
  assert.ok(inPhase.lowOverlap.overlapPeakAtSec !== null);
  assert.equal(inPhase.lowOverlap.overlapIntervals.length, 1);

  const inverted = samePhase.map((value) => -value);
  const cancelled = new Float32Array(length);
  for (let i = 0; i < length; i += 1) cancelled[i] = sourceA[i] + inverted[i];
  const antiPhase = measureTransitionPcm({ sampleRate, mixed: cancelled, sourceA, sourceB: inverted });
  near(antiPhase.lowOverlap.overlapSec, 0.8, 0.021, 'anti-phase overlap duration');
  assert.ok(antiPhase.lowOverlap.maxDestructiveCoherenceDb >= 30, String(antiPhase.lowOverlap.maxDestructiveCoherenceDb));
  assert.ok(antiPhase.lowOverlap.maxCombinedToSourceDb <= -30, String(antiPhase.lowOverlap.maxCombinedToSourceDb));
  assert.equal(antiPhase.mixed.overall.energy, 0);

  const sourceB = sine(length, sampleRate, 100, 0.2);
  const mixedFreq = new Float32Array(length);
  for (let i = 0; i < length; i += 1) mixedFreq[i] = sourceA[i] + sourceB[i];
  const different = measureTransitionPcm({ sampleRate, mixed: mixedFreq, sourceA, sourceB });
  assert.ok(different.lowOverlap.minCoherenceDb !== null && Math.abs(different.lowOverlap.minCoherenceDb) < 1.0);
  assert.ok(different.lowOverlap.maxCoherenceDb !== null && Math.abs(different.lowOverlap.maxCoherenceDb) < 1.0);
  near(different.lowOverlap.maxCombinedToSourceDb, 3.01, 0.45, 'independent frequencies add power');
  assert.ok(different.lowOverlap.maxDestructiveCoherenceDb < 0.5);

  const silence = new Float32Array(length);
  const quiet = measureTransitionPcm({ sampleRate, mixed: silence, sourceA: silence, sourceB: silence });
  assert.equal(quiet.lowOverlap.available, true);
  assert.equal(quiet.lowOverlap.overlapSec, 0);
  assert.equal(quiet.lowOverlap.overlapPeakAtSec, null);
  assert.equal(quiet.lowOverlap.maxConstructiveCoherenceDb, null);
  assert.equal(quiet.lowOverlap.overlapIntervals.length, 0);
  assert.equal(quiet.lowOverlap.bActiveInTail, false);
});

test('报告确定性：重复测量完全一致且所有数值有限', () => {
  const compiled = plan({
    durationSec: 1,
    automations: [
      auto('a', 'vocals', 'gain', [{ t: 0, v: 1 }, { t: 1, v: 0 }]),
      auto('b', 'vocals', 'gain', [{ t: 0, v: 0 }, { t: 1, v: 1 }]),
    ],
    events: [event('stop', { deck: 'a', stem: 'vocals', at: 1 })],
  });
  const planLabels = [
    { t: 0, endSec: 1, expectedSupport: { vocals: 1 } },
    { t: 0.45, endSec: 0.55, intentionalPause: ['vocals'], reason: 'breath' },
  ];
  const p1 = auditCompiledPlan(compiled, { labels: planLabels });
  const p2 = auditCompiledPlan(compiled, { labels: planLabels });
  assert.deepEqual(p1, p2);
  assert.equal(JSON.stringify(p1), JSON.stringify(p2));
  assertFiniteNumbers(p1);

  const sampleRate = 24000;
  const length = Math.round(0.5 * sampleRate);
  const a = sine(length, sampleRate, 180, 0.2);
  const b = sine(length, sampleRate, 420, 0.2);
  const mixed = new Float32Array(length);
  for (let i = 0; i < length; i += 1) {
    const t = i / sampleRate;
    mixed[i] = Math.cos((Math.PI / 2) * (t / 0.5)) * a[i] + Math.sin((Math.PI / 2) * (t / 0.5)) * b[i];
  }
  const input = {
    sampleRate,
    mixed,
    sourceA: a,
    sourceB: b,
    labels: [{ t: 0, endSec: 0.5, expectedSupport: { harmony: 1 } }],
  };
  const m1 = measureTransitionPcm(input);
  const m2 = measureTransitionPcm(input);
  assert.deepEqual(m1, m2);
  assert.equal(JSON.stringify(m1), JSON.stringify(m2));
  assertFiniteNumbers(m1);
  assert.deepEqual(FUNCTIONAL_LAYERS, ['pulse', 'low', 'harmony', 'vocals']);
});
