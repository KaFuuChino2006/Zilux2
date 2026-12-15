const test = require('node:test');
const assert = require('node:assert/strict');
const ts = require('typescript');
const fs = require('node:fs');
require.extensions['.ts'] = (mod, filename) => mod._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText, filename);
const { SIX_STEMS } = require('../src/audio/v3/types.ts');
const { v3Tempo, stretchSixStems } = require('../src/audio/v3/tempo.ts');
const { compilePlan, interpolatePoints } = require('../src/audio/v3/plan.ts');
const { BLEND_RECIPES } = require('../src/audio/v3/recipes/blend.ts');
const { sixTrackMatchDb } = require('../src/audio/v3/stemFeatures.ts');

test('自动六轨只做可信的小幅对拍，半倍/双倍不改变原速', () => {
  const pulse = (bpm, bpmConfidence = 1) => ({ bpm, bpmConfidence });
  for (const b of [60, 120, 240]) assert.deepEqual(v3Tempo(pulse(120), pulse(b), 0.12), {rate: 1, locked: true});
  for (const b of [0, NaN, 50, 83, 109, 135, 260]) assert.deepEqual(v3Tempo(pulse(120), pulse(b), 0.12), {rate: 1, locked: false});
  assert.equal(v3Tempo(pulse(120), pulse(121), 0.08).rate, 120 / 121);
  assert.equal(v3Tempo(pulse(120), pulse(121), 0.005).rate, 1);
  assert.equal(v3Tempo(pulse(120), pulse(121), 0).rate, 1);
  assert.equal(v3Tempo(pulse(120), pulse(121), 0.08, 0.5).rate, 1);
  assert.equal(v3Tempo(pulse(121), pulse(120), 0.08, 2).rate, 1);
  assert.equal(v3Tempo(pulse(120), pulse(121, 0.6), 0.08).rate, 1);
  assert.equal(v3Tempo(pulse(118.2), pulse(120), 0.08).rate, 0.985);
});

const ctx = { createBuffer(numberOfChannels, length, sampleRate) {
  const data = Array.from({length: numberOfChannels}, () => new Float32Array(length));
  return { sampleRate, length, numberOfChannels, duration: length / sampleRate, getChannelData: i => data[i] };
}};
const sr = 44100;
function makeSpan() {
  const stems = Object.fromEntries(SIX_STEMS.map((name, index) => {
    const buffer = ctx.createBuffer(2, 3 * sr, sr);
    for (let i = 0; i < buffer.length; i++) {
      const x = Math.sin(2 * Math.PI * 440 * i / sr) / (index + 1);
      buffer.getChannelData(0)[i] = x;
      buffer.getChannelData(1)[i] = -x;
    }
    return [name, buffer];
  }));
  return { startSec: 42, durationSec: 3, stems };
}

test('预拉伸保留 440Hz 音高、六轨相位和声道，原速不分配，可中断', async () => {
  const input = makeSpan();
  assert.equal(await stretchSixStems(ctx, input, 1), input);
  await assert.rejects(stretchSixStems(ctx, input, 0.99, AbortSignal.abort()), {name: 'AbortError'});
  for (const rate of [0.985, 1.012, 1.25, 0.75]) {
    const out = await stretchSixStems(ctx, input, rate);
    assert.equal(out.startSec, 42);
    const ref = out.stems.drums.getChannelData(0);
    assert.equal(ref.length, Math.round(3 * sr / rate));
    for (const [i, name] of SIX_STEMS.entries()) {
      for (const ch of [0, 1]) {
        const samples = out.stems[name].getChannelData(ch);
        for (let n = 0; n < samples.length; n += 113) {
          assert.ok(Math.abs(samples[n] * (i + 1) - (ch ? -1 : 1) * ref[n]) < 1e-6);
        }
      }
    }
    for (const t of [0.02, out.durationSec * 0.42, out.durationSec - 0.55]) {
      const begin = Math.round(t * sr);
      const rising = [];
      for (let n = begin; n < begin + sr / 2; n++) if (ref[n] <= 0 && ref[n + 1] > 0) rising.push(n);
      const hz = sr * (rising.length - 1) / (rising.at(-1) - rising[0]);
      assert.ok(Math.abs(hz - 440) < 0.25, rate + 'x ' + hz + 'Hz');
    }
  }
});

function makePlan(recipe, d, looseBeat, clash) {
  const p = recipe.build({ a: {}, b: {}, bars: d >= 12 ? 8 : 2, durationSec: d, barSec: 2, beatSec: 0.5, beatsPerBar: 4, seed: 1 });
  p.exchange = { looseBeat, clash, beatSec: 0.5, bBeatSec: 0.45, bOriginSec: -0.12 };
  p.stemTiming = Object.fromEntries(SIX_STEMS.map(stem => [stem, { enterPct: 0.15, aExitPct: 0.52, endPct: 0.8, weight: 0.8, beta: 1.1 }]));
  p.aVocalEndSec = 0.2 * d;
  p.bVocalStartSec = 0.5 * d;
  return p;
}
const at = (plan, deck, stem, t) => interpolatePoints(plan.automations.find(x => x.key === deck + ':' + stem + ':gain').points, t);
test('逐轨按实际发声交接，反相立体声、迟进钢琴和早停贝斯均保留', () => {
  const { stemActivity } = require('../src/audio/v3/stemFeatures.ts');
  const left = makeSpan(), right = makeSpan();
  for (const ch of [0, 1]) {
    left.stems.bass.getChannelData(ch).fill(0, Math.round(0.8 * sr));
    right.stems.piano.getChannelData(ch).fill(0, 0, Math.round(2.3 * sr));
  }
  const a = stemActivity(left, 42, 3).activity;
  const b = stemActivity(right, 42, 3).activity;
  assert.equal(b.piano[42], 0);
  assert.equal(b.piano[50], 1);
  assert.equal(stemActivity(right, 43, 1.5, 1.1).activity.piano[25], 1);
  for (const recipe of BLEND_RECIPES) {
    const p = makePlan(recipe, 3, false, false);
    p.stemActivity = Object.fromEntries(SIX_STEMS.map(k => [k, {a:a[k],b:b[k]}]));
    const out = compilePlan(p);
    for (let i = 0; i < 300; i++) {
      const t = i / 100;
      for (const stem of ['bass','piano']) {
        const leftGain = stem === 'bass' && t >= 0.8 ? 0 : at(out, 'a', stem, t);
        const rightGain = stem === 'piano' && t < 2.3 ? 0 : at(out, 'b', stem, t);
        assert.ok(leftGain**2 + rightGain**2 > 0.94, [recipe.id,stem,t].join('/'));
      }
    }
  }
});

test('清唱开场与上一首重叠时，实测换气点优先于粗略的无人声判断', () => {
  const p = makePlan(BLEND_RECIPES[0], 6, false, false);
  p.aVocalEndSec = 6;
  p.bVocalStartSec = Infinity;
  const line = Array(120).fill(1).fill(0, 38, 43);
  p.stemActivity = { vocals: {a:line,b:line} };
  const out = compilePlan(p);
  assert.equal(at(out,'a','vocals',1.85), 1);
  assert.equal(at(out,'b','vocals',2.2), 1);
  for (let i = 0; i < 600; i++) {
    const power = at(out,'a','vocals',i/100)**2 + at(out,'b','vocals',i/100)**2;
    assert.ok(Math.abs(power - 1) < 0.011);
  }
});

test('唱词衔接保留 A 末字，B 首字前已到全音量，避免双主唱', () => {
  for (const first of [0.25, 1.2, 4, 12]) {
    const d = Math.max(1.2, first);
    const p = makePlan(BLEND_RECIPES[0], d, true, false);
    p.handoff = p.vocalHandoffLocked = true;
    p.aVocalEndSec = Math.max(0.05, first - 0.35);
    p.bVocalStartSec = first;
    const out = compilePlan(p);
    assert.equal(at(out, 'a', 'vocals', p.aVocalEndSec), 1);
    assert.equal(at(out, 'b', 'vocals', first - 0.01), 1);
    for (let i = 0; i < d * 200; i++) {
      assert.equal(at(out, 'a', 'vocals', i/200) * at(out, 'b', 'vocals', i/200), 0);
    }
  }
});

test('8 种日常手法 / 短中长窗口 / 对拍及错拍，逐轨检查功率、重叠和人声首尾', () => {
  assert.equal(BLEND_RECIPES.length, 8);
  for (const recipe of BLEND_RECIPES) for (const d of [3, 7.5, 16]) {
    for (const loose of [false, true]) for (const clash of [false, true]) {
      const p = compilePlan(makePlan(recipe, d, loose, clash));
      for (const stem of SIX_STEMS) {
        const gain = (deck, t) => at(p, deck, stem, t);
        const tag = [recipe.id, d, loose, clash, stem].join('/');
        assert.equal(gain('a', 0), 1, tag);
        assert.equal(gain('b', 0), 0, tag);
        assert.equal(gain('a', d), 0, tag);
        assert.equal(gain('b', d), 1, tag);
        if (stem === 'vocals') {
          assert.equal(gain('a', d * 0.2), 1, tag);
          assert.equal(gain('b', d * 0.5), 1, tag);
          continue;
        }
        let overlap = 0;
        for (let i = 0; i <= 400; i++) {
          const t = i * d / 400;
          const a = gain('a', t), b = gain('b', t);
          const power = a*a + b*b;
          assert.ok(power > (stem === 'bass' ? 0.76 : 0.94) && power < 1.01, tag + ' t=' + t + ' power=' + power);
          if (a > 0.1 && b > 0.1) overlap += d / 400;
        }
        if (stem === 'bass') assert.ok(overlap < 0.55, tag);
        if (loose && stem === 'drums') assert.ok(overlap < 0.25, tag);
        if (clash && ['guitar', 'other', 'piano'].includes(stem)) assert.ok(overlap < 0.82, tag);
      }
    }
  }
});
test('A 纯伴奏时不吞 B 的第一句；歌词锁定与自定义增益仍然优先', () => {
  const p = makePlan(BLEND_RECIPES[0], 12, true, true);
  p.aVocalEndSec = 0;
  p.bVocalStartSec = 0;
  const out = compilePlan(p);
  assert.equal(at(out, 'b', 'vocals', 0), 1);
  assert.equal(at(out, 'a', 'vocals', 0), 0);
  p.vocalHandoffLocked = true;
  p.handoff = true;
  p.bVocalStartSec = 12;
  p.lab = { aGonePct: 0.8, bFullPct: 0.9 };
  assert.deepEqual(compilePlan(p).automations, compilePlan({...p, exchange: undefined}).automations);
});
test('静音的钢琴和吉他不把总线抬高十几 dB', () => {
  const a = Object.fromEntries(SIX_STEMS.map(stem => [stem, {rmsDb: -18}]));
  const b = {...a, piano: {rmsDb: -90}, guitar: {rmsDb: -90}};
  assert.ok(Math.abs(sixTrackMatchDb(a,b) - 1.761) < 0.001);
  assert.equal(sixTrackMatchDb(a, Object.fromEntries(SIX_STEMS.map(stem => [stem, {rmsDb:-90}]))), 0);
});

test('短前奏的歌词锁定在首字之前交接，不能等窗口结束才放人声', () => {
  const p = makePlan(BLEND_RECIPES[0], 1.2, true, true);
  p.handoff = p.vocalHandoffLocked = p.exchange.earlyLyric = true;
  p.bVocalStartSec = 0.25;
  const out = compilePlan(p);
  assert.equal(at(out, 'b', 'vocals', 0.25), 1);
  assert.equal(at(out, 'a', 'vocals', 0.25), 0);
  for (let i = 0; i < 120; i++) {
    assert.equal(at(out,'a','vocals',i/100) * at(out,'b','vocals',i/100), 0);
  }
});

test('六轨的滤波、宽度、空气感和混响提前归位，给效果尾音留时间', () => {
  const { V3_PARAM_DEFAULT } = require('../src/audio/v3/plan.ts');
  for (const recipe of BLEND_RECIPES) for (const duration of [1.2, 3, 7.5, 16]) {
    const raw = makePlan(recipe,duration,false,false);
    raw.adaptive = { enterScale:1, exitScale:1, betaAdd:0, wetAdd:0.15, airDb:3, widthAdd:-0.18, stemBias:{}, weights:{} };
    const p = compilePlan(raw);
    assert.ok(p.dryAtSec < duration - 0.09);
    for (const lane of p.automations) {
      if (lane.param === 'gain' || lane.param === 'rate') continue;
      const wet = ['echo','reverb'].includes(lane.param);
      if (lane.deck !== 'b' && !wet) continue;
      const t = p.dryAtSec - (wet ? Math.min(0.4,duration * 0.06) : 0);
      assert.ok(Math.abs(interpolatePoints(lane.points,t) - V3_PARAM_DEFAULT[lane.param]) < 1e-4, lane.key);
      for (const point of lane.points.filter(pt => pt.t >= t)) {
        assert.equal(point.v, V3_PARAM_DEFAULT[lane.param], recipe.id + '/' + lane.key);
      }
    }
  }
});
