const test = require('node:test');
const assert = require('node:assert/strict');
const ts = require('typescript');
const fs = require('node:fs');

require.extensions['.ts'] = (mod, filename) => mod._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText, filename);

const {
  TEMPO_BRIDGE_POLICY,
  anchorErrorMs,
  beatAnchorAt,
  beatPhaseErrorMs,
  decideTempoBridge,
  snapBeatAnchor,
  snapTempoAnchor,
} = require('../src/audio/v3/tempoBridge.ts');

function deck(overrides = {}) {
  return {
    bpm: 120,
    beatConfidence: 0.95,
    downbeatConfidence: 0.9,
    style: 'house',
    percussive: 0.4,
    vocal: 0.1,
    tempoStability: 0.9,
    ...overrides,
  };
}

function decide(a = {}, b = {}, options = {}) {
  return decideTempoBridge({ a: deck(a), b: deck(b), ...options });
}

function closeTo(actual, expected, eps = 1e-9, message = '') {
  assert.ok(Number.isFinite(actual) && Math.abs(actual - expected) <= eps,
    `${message || 'value'} ${actual} != ${expected}`);
}

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

test('1.5% 内严格锁定，死区内不变速，超过 1.5% 才进入实验类别', () => {
  const exact = decide();
  assert.equal(exact.relation, 'locked-near');
  assert.equal(exact.targetRate, 1);
  assert.equal(exact.rateMode, 'fixed');
  assert.equal(exact.allowFullBeatLock, true);
  assert.equal(exact.anchorPolicy.rounding, 'beat');
  assert.equal(exact.anchorPolicy.gridSec, 0.5);
  assert.deepEqual([exact.anchorPolicy.strideA, exact.anchorPolicy.strideB], [1, 1]);
  assert.deepEqual(exact.reasonCodes, ['near_deadband']);

  const micro = decide({}, { bpm: 121 });
  assert.equal(micro.relation, 'locked-near');
  assert.equal(micro.targetRate, 120 / 121);
  assert.equal(micro.allowFullBeatLock, true);
  assert.ok(micro.reasonCodes.includes('near_strict_stretch'));

  const deadband = decide({ bpm: 120.2 }, { bpm: 120 });
  assert.equal(deadband.relation, 'locked-near');
  assert.equal(deadband.targetRate, 1);
  assert.deepEqual(deadband.reasonCodes, ['near_deadband']);

  const deadbandEdge = decide({ bpm: 120.24 }, { bpm: 120 });
  assert.equal(deadbandEdge.relation, 'locked-near');
  closeTo(deadbandEdge.targetRate, 120.24 / 120);
  assert.ok(deadbandEdge.reasonCodes.includes('near_strict_stretch'));

  const reliableEdge = decide({ bpm: 121.8 }, { bpm: 120 });
  assert.equal(reliableEdge.relation, 'locked-near');
  closeTo(reliableEdge.targetRate, 121.8 / 120);
  assert.equal(reliableEdge.allowFullBeatLock, true);
  assert.ok(reliableEdge.reasonCodes.includes('near_strict_stretch'));

  const justOutside = decide({ bpm: 121.83 }, { bpm: 120 });
  assert.equal(justOutside.relation, 'experimental-stretch');
  assert.equal(justOutside.targetRate, 1);
  assert.equal(justOutside.allowFullBeatLock, false);
  assert.equal(justOutside.anchorPolicy.rounding, 'none');
  assert.ok(justOutside.reasonCodes.includes('experimental_gate_disabled'));

  const cappedLegacyRange = decide({ bpm: 121 }, { bpm: 120 }, { range: 0.005 });
  assert.equal(cappedLegacyRange.relation, 'experimental-stretch');
  assert.equal(cappedLegacyRange.targetRate, 1);
  assert.equal(cappedLegacyRange.allowFullBeatLock, false);
  const legacyRange = decide({ bpm: 121 }, { bpm: 120 }, { range: 0.01 });
  assert.equal(legacyRange.relation, 'locked-near');
  closeTo(legacyRange.targetRate, 121 / 120);
  const disabledRangeDeadband = decide({ bpm: 120.2 }, { bpm: 120 }, { range: 0 });
  assert.equal(disabledRangeDeadband.relation, 'locked-near');
  assert.equal(disabledRangeDeadband.targetRate, 1);
  assert.equal(disabledRangeDeadband.allowFullBeatLock, true);
});

test('1.5% 到 4% 只在显式启用且特征合格时做固定小幅拉伸', () => {
  const disabled = decide({}, { bpm: 122 });
  assert.equal(disabled.relation, 'experimental-stretch');
  assert.equal(disabled.targetRate, 1);
  assert.equal(disabled.allowFullBeatLock, false);
  assert.equal(disabled.anchorPolicy.allowSnap, false);
  assert.deepEqual(disabled.reasonCodes, ['experimental_band', 'experimental_gate_disabled']);
  assert.equal(disabled.diagnostics.experimentalGateOpen, false);
  assert.equal(disabled.diagnostics.experimentalEligible, true);
  assert.equal(disabled.diagnostics.experimentalActive, false);

  const active = decide({}, { bpm: 122 }, { enableExperimentalStretch: true });
  assert.equal(active.relation, 'experimental-stretch');
  closeTo(active.targetRate, 120 / 122);
  assert.equal(active.allowFullBeatLock, true);
  assert.equal(active.anchorPolicy.rounding, 'beat');
  assert.equal(active.anchorPolicy.gridSec, 0.5);
  assert.ok(active.reasonCodes.includes('experimental_stretch_enabled'));
  assert.ok(!active.reasonCodes.includes('experimental_gate_disabled'));
  assert.equal(active.diagnostics.experimentalGateOpen, true);
  assert.equal(active.diagnostics.experimentalEligible, true);
  assert.equal(active.diagnostics.experimentalActive, true);

  const upperEdge = decide({}, { bpm: 125 }, { enableExperimentalStretch: true });
  assert.equal(upperEdge.relation, 'experimental-stretch');
  closeTo(upperEdge.targetRate, 120 / 125);
  assert.equal(upperEdge.allowFullBeatLock, true);

  const beyond = decide({}, { bpm: 125.01 }, { enableExperimentalStretch: true });
  assert.equal(beyond.relation, 'far');
  assert.equal(beyond.targetRate, 1);
  assert.equal(beyond.allowFullBeatLock, false);

  const edgeFeatures = {
    beatConfidence: 0.85,
    downbeatConfidence: 0.75,
    tempoStability: 0.8,
    vocal: 0.35,
    percussive: 0.85,
  };
  const inclusive = decide(edgeFeatures, { ...edgeFeatures, bpm: 122 }, { enableExperimentalStretch: true });
  assert.equal(inclusive.relation, 'experimental-stretch');
  assert.equal(inclusive.diagnostics.experimentalActive, true);
  assert.equal(inclusive.allowFullBeatLock, true);
});

test('实验档受置信度、稳定性、人声、打击乐与播放速率边界共同限制', () => {
  const cases = [
    [{ beatConfidence: 0.8 }, 'experimental_beat_confidence_low'],
    [{ downbeatConfidence: 0.7 }, 'experimental_downbeat_confidence_low'],
    [{ tempoStability: 0.7 }, 'experimental_stability_low'],
    [{ vocal: 0.8 }, 'experimental_vocal_risk'],
    [{ vocal: undefined }, 'experimental_vocal_missing'],
    [{ vocal: 'bad' }, 'experimental_vocal_risk'],
    [{ percussive: 0.95 }, 'experimental_percussive_risk'],
    [{ percussive: -0.1 }, 'experimental_percussive_risk'],
  ];
  for (const [overrides, expectedReason] of cases) {
    const result = decide({}, { bpm: 122, ...overrides }, { enableExperimentalStretch: true });
    assert.equal(result.relation, 'experimental-stretch', expectedReason);
    assert.equal(result.targetRate, 1, expectedReason);
    assert.equal(result.allowFullBeatLock, false, expectedReason);
    assert.equal(result.anchorPolicy.rounding, 'none', expectedReason);
    assert.equal(result.diagnostics.experimentalGateOpen, true, expectedReason);
    assert.equal(result.diagnostics.experimentalEligible, false, expectedReason);
    assert.equal(result.diagnostics.experimentalActive, false, expectedReason);
    assert.ok(result.reasonCodes.includes(expectedReason), result.reasonCodes.join(','));
  }

  const rateBlocked = decide({ bpm: 122 }, { bpm: 120 }, {
    enableExperimentalStretch: true,
    baseRate: 1.99,
  });
  assert.equal(rateBlocked.relation, 'experimental-stretch');
  assert.equal(rateBlocked.targetRate, 1);
  assert.equal(rateBlocked.allowFullBeatLock, false);
  assert.ok(rateBlocked.reasonCodes.includes('rate_limit_blocked'));
  assert.equal(rateBlocked.diagnostics.experimentalEligible, false);
});

test('节拍或下拍置信不足时返回 unknown 并关闭锁定与锚点', () => {
  const lowBeat = decide({ beatConfidence: 0.69 });
  assert.equal(lowBeat.relation, 'unknown');
  assert.equal(lowBeat.targetRate, 1);
  assert.equal(lowBeat.allowFullBeatLock, false);
  assert.equal(lowBeat.anchorPolicy.rounding, 'none');
  assert.deepEqual(lowBeat.reasonCodes, ['beat_confidence_low']);
  assert.equal(lowBeat.diagnostics.lockScore, 0);

  const lowDownbeat = decide({ downbeatConfidence: 0.59 });
  assert.equal(lowDownbeat.relation, 'unknown');
  assert.deepEqual(lowDownbeat.reasonCodes, ['downbeat_confidence_low']);
  assert.equal(lowDownbeat.allowFullBeatLock, false);

  const inclusive = decide({ beatConfidence: 0.7, downbeatConfidence: 0.6 });
  assert.equal(inclusive.relation, 'locked-near');
  assert.equal(inclusive.allowFullBeatLock, true);
});

test('半速/倍速走层级网格，固定 rate 保持原速附近且绝不折成 2 倍播放', () => {
  const half = decide({ bpm: 120 }, { bpm: 60 });
  assert.equal(half.relation, 'half-double');
  assert.equal(half.targetRate, 1);
  assert.equal(half.allowFullBeatLock, true);
  assert.equal(half.anchorPolicy.rounding, 'hierarchy');
  assert.equal(half.anchorPolicy.gridSec, 1);
  assert.deepEqual([half.anchorPolicy.strideA, half.anchorPolicy.strideB], [2, 1]);
  assert.deepEqual(half.reasonCodes, ['octave_relation', 'half_double_native']);

  const double = decide({ bpm: 120 }, { bpm: 240 });
  assert.equal(double.relation, 'half-double');
  assert.equal(double.targetRate, 1);
  assert.equal(double.anchorPolicy.gridSec, 0.5);
  assert.deepEqual([double.anchorPolicy.strideA, double.anchorPolicy.strideB], [1, 2]);

  const reverse = decide({ bpm: 60 }, { bpm: 120 });
  assert.equal(reverse.relation, 'half-double');
  assert.equal(reverse.targetRate, 1);
  assert.equal(reverse.anchorPolicy.gridSec, 1);
  assert.deepEqual([reverse.anchorPolicy.strideA, reverse.anchorPolicy.strideB], [1, 2]);

  const closeDouble = decide({ bpm: 120 }, { bpm: 242 });
  assert.equal(closeDouble.relation, 'half-double');
  closeTo(closeDouble.targetRate, 240 / 242);
  assert.ok(Math.abs(closeDouble.targetRate - 1) <= TEMPO_BRIDGE_POLICY.reliableMaxDeviation + 1e-9);
  assert.ok(closeDouble.targetRate > 0.98 && closeDouble.targetRate < 1.02, '绝不能输出 0.5x 或 2x');
  assert.ok(closeDouble.reasonCodes.includes('half_double_micro_adjust'));
  assert.equal(closeDouble.anchorPolicy.rounding, 'hierarchy');

  const tooFarForOctaveLock = decide({ bpm: 120 }, { bpm: 244 });
  assert.equal(tooFarForOctaveLock.relation, 'experimental-stretch');
  assert.equal(tooFarForOctaveLock.targetRate, 1);
  assert.equal(tooFarForOctaveLock.allowFullBeatLock, false);

  const quadruple = decide({ bpm: 120 }, { bpm: 480 });
  assert.equal(quadruple.relation, 'far');
  assert.equal(quadruple.targetRate, 1);
  assert.equal(quadruple.allowFullBeatLock, false);
  assert.ok(quadruple.reasonCodes.includes('octave_multiple_unsupported'));
});

test('远速不硬对拍，不输出滑速字段', () => {
  for (const bpm of [100, 180, 90]) {
    const far = decide({ bpm: 120 }, { bpm });
    assert.equal(far.relation, 'far', String(bpm));
    assert.equal(far.targetRate, 1, String(bpm));
    assert.equal(far.rateMode, 'fixed', String(bpm));
    assert.equal(far.allowFullBeatLock, false, String(bpm));
    assert.equal(far.anchorPolicy.rounding, 'none', String(bpm));
    assert.equal(far.diagnostics.lockScore, 0, String(bpm));
    assert.ok(far.reasonCodes.includes('far_tempo'), String(bpm));
  }
  const far = decide({ bpm: 120 }, { bpm: 100 });
  assert.equal('rateCurve' in far, false);
  assert.equal('tempoCurve' in far, false);
});

test('非法 BPM、置信度和缺失结构确定性返回 unknown，不抛异常', () => {
  for (const bpm of [0, -120, Number.NaN, Number.POSITIVE_INFINITY, 39.99, undefined, '120', null]) {
    const result = decide({ bpm });
    assert.equal(result.relation, 'unknown', String(bpm));
    assert.deepEqual(result.reasonCodes, ['bpm_invalid'], String(bpm));
    assert.equal(result.targetRate, 1);
    assert.equal(result.allowFullBeatLock, false);
  }

  for (const beatConfidence of [-0.01, 1.01, Number.NaN, Number.POSITIVE_INFINITY, '0.9', undefined]) {
    const result = decide({ beatConfidence });
    assert.equal(result.relation, 'unknown');
    assert.ok(result.reasonCodes.includes('beat_confidence_invalid'));
  }

  for (const downbeatConfidence of [-0.01, 1.01, Number.NaN, Number.NEGATIVE_INFINITY, '0.9', undefined]) {
    const result = decide({ downbeatConfidence });
    assert.equal(result.relation, 'unknown');
    assert.ok(result.reasonCodes.includes('downbeat_confidence_invalid'));
  }

  for (const malformed of [null, undefined, {}, { a: null, b: null }]) {
    const result = decideTempoBridge(malformed);
    assert.equal(result.relation, 'unknown');
    assert.equal(result.targetRate, 1);
    assert.equal(result.allowFullBeatLock, false);
    assert.deepEqual(result.reasonCodes, ['bpm_invalid', 'beat_confidence_invalid', 'downbeat_confidence_invalid']);
  }
});

test('相同冻结输入完全确定，结果对象互不共享且不修改输入', () => {
  const input = deepFreeze({
    a: deck({ bpm: 120 }),
    b: deck({ bpm: 122, style: 'techno' }),
    enableExperimentalStretch: true,
    baseRate: 1,
  });
  const before = JSON.stringify(input);
  const first = decideTempoBridge(input);
  const second = decideTempoBridge(input);
  assert.deepEqual(first, second);
  assert.notEqual(first, second);
  assert.notEqual(first.anchorPolicy, second.anchorPolicy);
  assert.notEqual(first.reasonCodes, second.reasonCodes);
  assert.equal(JSON.stringify(input), before);
  assert.deepEqual(Object.keys(first), [
    'relation', 'targetRate', 'rateMode', 'allowFullBeatLock', 'anchorPolicy',
    'reasonCodes', 'diagnostics', 'policyVersion',
  ]);
  assert.equal(first.policyVersion, TEMPO_BRIDGE_POLICY.version);
});

test('节拍锚点与相位误差由直接索引计算，边界和非法参数稳定返回 null', () => {
  assert.equal(beatAnchorAt(10, 0.5, 200000), 100010);
  closeTo(beatAnchorAt(10, 0.3, 3), 10.9, 1e-12);
  for (const args of [[NaN, 0.5, 1], [0, 0, 1], [0, -0.5, 1], [0, 0.5, 1.5], [0, 0.5, NaN], [Infinity, 0.5, 1]]) {
    assert.equal(beatAnchorAt(...args), null);
  }

  closeTo(beatPhaseErrorMs(11.6, 10, 0.5), 100, 1e-9);
  assert.equal(beatPhaseErrorMs(11.5, 10, 0.5), 0);
  closeTo(beatPhaseErrorMs(11.25, 10, 0.5), -250, 1e-9);
  assert.equal(beatPhaseErrorMs(NaN, 0, 0.5), null);
  assert.equal(beatPhaseErrorMs(0, 0, 0), null);

  const snap = snapBeatAnchor(11.6, 10, 0.5);
  assert.equal(snap.anchorSec, 11.5);
  assert.equal(snap.index, 3);
  closeTo(snap.shiftMs, -100, 1e-9);
  closeTo(snap.absErrorMs, 100, 1e-9);
  assert.equal(snap.withinTolerance, false);
  assert.equal(snap.clamped, false);
  closeTo(snap.shiftMs, -beatPhaseErrorMs(11.6, 10, 0.5), 1e-9);

  const tolerated = snapBeatAnchor(11.6, 10, 0.5, { toleranceMs: 100 });
  assert.equal(tolerated.withinTolerance, true);
  const tie = snapBeatAnchor(2.5, 0, 1);
  assert.equal(tie.index, 3, '半格平局固定向上取后一个网格点');
  closeTo(tie.shiftMs, 500, 1e-9);

  const bounded = snapBeatAnchor(0.09, 0, 0.5, { minSec: 0.25, maxSec: 1.25, toleranceMs: 500 });
  assert.equal(bounded.anchorSec, 0.5);
  assert.equal(bounded.index, 1);
  assert.equal(bounded.clamped, true);
  assert.equal(bounded.withinTolerance, true);
  assert.equal(snapBeatAnchor(0.15, 0, 0.5, { minSec: 0.1, maxSec: 0.2 }), null);
  assert.equal(snapBeatAnchor(0.5, 0, 0.5, { minSec: 1, maxSec: 0.5 }), null);
  assert.equal(snapBeatAnchor(0.5, 0, 0.5, { toleranceMs: -1 }), null);
  assert.equal(snapBeatAnchor(NaN, 0, 0.5), null);
  assert.equal(snapBeatAnchor(0.5, 0, 0), null);

  closeTo(anchorErrorMs(10.025, 10), 25, 1e-9);
  closeTo(anchorErrorMs(10, 10.025), -25, 1e-9);
  assert.equal(anchorErrorMs(Infinity, 0), null);
});

test('策略感知的锚点函数只在允许锁定时取整，并支持按小节放大网格', () => {
  const near = decide({ bpm: 120 }, { bpm: 121 });
  const snapped = snapTempoAnchor(near, 0.6, 0, { toleranceMs: 120 });
  assert.equal(snapped.anchorSec, 0.5);
  assert.equal(snapped.gridSec, 0.5);
  closeTo(snapped.shiftMs, -100, 1e-9);
  assert.equal(snapped.withinTolerance, true);

  const bars = snapTempoAnchor(near, 5.8, 0, { gridScale: 4 });
  assert.equal(bars.gridSec, 2);
  assert.equal(bars.anchorSec, 6);
  closeTo(bars.shiftMs, 200, 1e-9);

  const half = decide({ bpm: 120 }, { bpm: 240 });
  const halfBar = snapTempoAnchor(half, 3.1, 0, { gridScale: 4 });
  assert.equal(halfBar.gridSec, 2);
  assert.equal(halfBar.anchorSec, 4);
  assert.equal(halfBar.index, 2);

  const gatedOff = decide({ bpm: 120 }, { bpm: 122 });
  assert.equal(snapTempoAnchor(gatedOff, 0.6, 0), null);
  const far = decide({ bpm: 120 }, { bpm: 100 });
  assert.equal(snapTempoAnchor(far, 0.6, 0), null);
  const unknown = decide({ beatConfidence: 0.2 });
  assert.equal(snapTempoAnchor(unknown, 0.6, 0), null);
  assert.equal(snapTempoAnchor(near, 0.6, 0, { gridScale: 0 }), null);
  assert.equal(snapTempoAnchor(near, 0.6, 0, { gridScale: Number.NaN }), null);
  assert.equal(snapTempoAnchor(near, 0.6, 0, { toleranceMs: Number.NaN }), null);
  assert.equal(snapTempoAnchor(near, 0.6, 0, { minSec: 2, maxSec: 1 }), null);
});
