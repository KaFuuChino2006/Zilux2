const test = require('node:test');
const assert = require('node:assert/strict');
const ts = require('typescript');
const fs = require('node:fs');
require.extensions['.ts'] = (mod, filename) => mod._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText, filename);
const { SIX_STEMS } = require('../src/audio/v3/types.ts');
const { compilePlan, interpolatePoints } = require('../src/audio/v3/plan.ts');
const { BLEND_RECIPES } = require('../src/audio/v3/recipes/blend.ts');
const { selectRecipe, signalsFromAnalysis } = require('../src/audio/v3/select.ts');
const { matchVocalPhrases } = require('../src/audio/v3/vocalMatch.ts');
const { stemActivity, analyzeSixStemSpan, stemFitMap, limitIntroBoost } = require('../src/audio/v3/stemFeatures.ts');
const { singingRangeFromLrcText } = require('../src/online/lyricRange.ts');

function raw(id, d = 12) {
  const p = BLEND_RECIPES.find(r => r.id === id).build({ a: {}, b: {}, bars: 6, durationSec: d, barSec: 2, beatSec: 0.5 });
  p.exchange = { beatSec: 0.5, looseBeat: false, clash: false, bBeatSec: 0.5, bOriginSec: 0 };
  p.stemActivity = Object.fromEntries(SIX_STEMS.map(k => [k, levels(d, () => 0.1, () => 0.1)]));
  p.stemFit = Object.fromEntries(SIX_STEMS.map(stem => [stem, 0.8]));
  return p;
}
function levels(d, a, b) {
  const sample = fn => Array.from({length: d * 20}, (_, i) => fn(i / 20));
  // 模拟独立归一化后，串音也接近满活动度的情况。
  return {a: sample(() => 1), b: sample(() => 1), rmsA: sample(a), rmsB: sample(b)};
}
const lane = (p, key) => p.automations.find(a => a.key === key).points;
const at = (p, key, t) => interpolatePoints(lane(p, key), t);
const crossing = (p, stem) => lane(p, 'b:' + stem + ':gain').find(pt => pt.v >= 0.7).t;

test('下一首只有低音、残音或孤立一击时，上一首的吉他要等到新钢琴真正进来', () => {
  for (const {id} of BLEND_RECIPES) for (const clash of [false, true]) {
    const p = raw(id);
    p.exchange.clash = clash;
    p.stemActivity.guitar = levels(12, () => 0.12, () => 0.0004);
    p.stemActivity.other = levels(12, () => 0, () => 0);
    p.stemActivity.piano = levels(12, () => 0, t => t >= 9 || t === 5 ? 0.12 : 0.001);
    const out = compilePlan(p);
    for (let i = 0; i <= 1200; i++) {
      const t = i / 100;
      const a = at(out, 'a:guitar:gain', t), b = t >= 9 ? at(out, 'b:piano:gain', t) : 0;
      assert.ok(a*a + b*b > 0.94 && a*a + b*b < 1.02, [id, t, a, b].join('/'));
    }
    p.stemActivity.piano.rmsB.fill(0);
    assert.ok(at(compilePlan(p), 'a:guitar:gain', 11.3) > 0.95);
  }
});

test('A 的器乐先停，B 的不同乐器要提前托住，不能让错峰点盖掉有声边界', () => {
  const p = raw('blend-stagger');
  p.stemActivity.other = levels(12, t => t < 3 ? 0.2 : 0, () => 0);
  p.stemActivity.guitar = levels(12, () => 0, () => 0);
  p.stemActivity.piano = levels(12, () => 0, () => 0.2);
  const out = compilePlan(p);
  assert.ok(at(out, 'b:piano:gain', 3) > 0.99);
});

test('八种日常手法在相同六轨上有不同的交接顺序、空间和滤波', () => {
  const plans = Object.fromEntries(BLEND_RECIPES.map(({id}) => [id, compilePlan(raw(id))]));
  const positions = Object.values(plans).map(p => ['drums','bass','other','piano'].map(s => crossing(p,s)).join('/'));
  assert.equal(new Set(positions).size, 8);
  assert.ok(crossing(plans['blend-drum-first'],'drums') < 4);
  assert.ok(crossing(plans['blend-bass-last'],'bass') > 9);
  const stagger = plans['blend-stagger'];
  assert.ok(crossing(stagger,'piano') - crossing(stagger,'other') > 2);
  const peak = (id, deck) => Math.max(...lane(plans[id], deck + ':other:reverb').map(pt => pt.v));
  assert.ok(peak('blend-reverb-bridge','b') > peak('blend-reverb-bridge','a'));
  assert.ok(peak('blend-reverb-tail','a') > peak('blend-reverb-tail','b') * 3);
  const sweep = plans['blend-gentle-lowpass'];
  assert.ok(at(sweep,'b:other:lp',3) < 6000);
  assert.equal(at(sweep,'b:other:lp',11.8),20000);
  for (const p of Object.values(plans)) {
    assert.ok(!p.automations.some(l => l.stem === 'bass' && l.param === 'reverb'));
    for (const l of p.automations) {
      assert.ok(l.points.every((q,i) => Number.isFinite(q.v) && q.t >= 0 && q.t <= p.durationSec && (!i || q.t > l.points[i - 1].t)), l.key);
    }
  }
});

test('近似贝斯可慢交接，异调短换，速度相差很大时鼓和贝斯同落 B 强拍', () => {
  const p = raw('blend-drum-first');
  const span = out => {
    const line = lane(out,'b:bass:gain');
    return line.at(-1).t - line[0].t;
  };
  p.stemFit.bass = 0.98;
  const similar = compilePlan(p);
  assert.ok(span(similar) >= 1.4);
  p.stemFit.bass = 0.32;
  const different = compilePlan(p);
  assert.ok(span(different) < 0.25);
  assert.ok(crossing(similar,'bass') < crossing(different,'bass'));
  p.stemFit.bass = 0.98;
  p.exchange.clash = true;
  assert.ok(span(compilePlan(p)) < 0.4);
  Object.assign(p.exchange, {looseBeat:true, bBeatSec:0.375, bDownbeatSec:0.14});
  const wide = compilePlan(p);
  const end = lane(wide,'b:drums:gain').at(-1).t;
  assert.equal(end, lane(wide,'b:bass:gain').at(-1).t);
  assert.ok(Math.abs((end - 0.14) / 1.5 - Math.round((end - 0.14) / 1.5)) < 1e-5);
});

test('不满四小节也选型，前奏局部活动与最近已用手法影响选择，保留完整的八小节', () => {
  const activity = { hopMs:250, vocal:[0,0,1,1], drum:[1,1,0,0], bass:[0,0,1,1] };
  const track = signalsFromAnalysis({bpm:120,key:0,energy:0.5,activity}, {durationSec:100,window:{start:0,seconds:0.5}});
  assert.deepEqual([track.drums,track.bass,track.vocalDensity],[1,0,0]);
  const opts = {a:track,b:track,aStartSec:97,bStartSec:0,maxDurationSec:3,seed:1};
  const choose = changes => selectRecipe(BLEND_RECIPES, {...opts,...changes});
  assert.equal(choose({}).recipe.id,'blend-drum-first');
  assert.notEqual(choose({recentIds:['blend-drum-first']}).recipe.id,'blend-drum-first');
  assert.notEqual(choose({looseBeat:true}).recipe.id,'blend-drum-first');
  const long = choose({aStartSec:84,maxDurationSec:16,minDurationSec:9.6});
  assert.equal(long.context.durationSec,16);
  assert.equal(long.context.bars,8);
});

function sound(seconds, tones) {
  const sampleRate = 24000;
  const data = new Float32Array(Math.round(sampleRate * seconds));
  for (const [start,end,hz,volume=0.15] of tones) {
    for (let i = Math.round(start*sampleRate); i < end*sampleRate; i++) data[i] = volume * Math.sin(2*Math.PI*i*hz/sampleRate);
  }
  const buffer = {numberOfChannels:1,sampleRate,length:data.length,getChannelData:()=>data};
  return {startSec:0,durationSec:seconds,stems:Object.fromEntries(SIX_STEMS.map(k=>[k,buffer]))};
}

test('音色分析只看实际播放片段，保留跨曲可比较的 RMS', () => {
  const source = sound(3, [[0,1,55],[1,3,1100,0.04]]);
  const a = analyzeSixStemSpan(source,0,1), b = analyzeSixStemSpan(source,1,2);
  assert.ok(a.bass.low > 0.68);
  assert.ok(stemFitMap(a,b).bass < 0.7);
  const upperBass = analyzeSixStemSpan(sound(1, [[0,1,158]]));
  assert.ok(stemFitMap(a,upperBass).bass < 0.8);
  assert.ok(stemFitMap(a,a).bass > 0.95);
  const {activity, levels} = stemActivity(source,0,3);
  assert.equal(activity.guitar[40],1);
  assert.ok(levels.guitar[40] < levels.guitar[4] / 3);
});

test('过滤署名与同拍翻译，保留开头八句内的字头和末字', () => {
  const lines = singingRangeFromLrcText('[00:00]作词：甲\n[00:03]风\n[00:03]wind\n[00:06]雨\n[00:09]光\n[00:12]落在山间');
  assert.deepEqual(lines.opening.map(x => x.head), ['风','雨','光','落在山间'.charAt(0)]);
  assert.equal(lines.ending,'间');
});

test('弱前奏中途恢复响度时，不叠加母带、前奏和器乐三路增益', () => {
  const p = raw('blend-smooth');
  for (const stem of SIX_STEMS) p.stemActivity[stem].rmsB.fill(0.002, 0, 80);
  Object.assign(p, {matchDb:15, introLiftDb:6, stemIntroLiftDb:4});
  limitIntroBoost(p);
  assert.ok(p.matchDb + p.introLiftDb + p.stemIntroLiftDb <= 1.01);
  for (const stem of SIX_STEMS) p.stemActivity[stem].rmsB.fill(0.01);
  Object.assign(p,{matchDb:3,introLiftDb:4,stemIntroLiftDb:4});
  limitIntroBoost(p);
  assert.equal(p.matchDb + p.introLiftDb + p.stemIntroLiftDb,9);
});

test('B 前奏无人声时，A 的长尾音保留到收口', () => {
  const p = raw('blend-vocal-window');
  p.stemActivity.vocals.b.fill(0);
  p.bVocalStartSec = Infinity;
  const out = compilePlan(p);
  assert.equal(at(out,'a:vocals:gain',11.9),1);
  assert.equal(at(out,'a:vocals:gain',12),0);
});

test('第三句音色匹配时前两句从 A 的空隙唱出，撞词或没有可靠人声则不移动入口', () => {
  const cues = {ending:'山', opening:[{offset:0,head:'海'},{offset:2,head:'风'},{offset:4,head:'山'}]};
  const b = sound(14, [[8,8.8,920],[10,10.6,1800],[12,12.9,340]]);
  const tail = [7,7.6,340];
  const choose = a => matchVocalPhrases(cues,a,b,0,0,8,1,7.6);
  const match = choose(sound(8, [tail]));
  assert.equal(match.line,3);
  assert.equal(match.offsetSec,4);
  assert.equal(match.passes.length,2);
  const p = raw('blend-vocal-window',8);
  Object.assign(p,{handoff:true,vocalHandoffLocked:true,vocalMatch:match,aVocalEndSec:match.endSec,bVocalStartSec:match.firstSec});
  const out = compilePlan(p);
  for (const t of [4.25,6.25,7.99]) assert.equal(at(out,'b:vocals:gain',t),1);
  assert.equal(at(out,'a:vocals:gain',7.45),1);
  for (let i=0; i<=800; i++) assert.equal(at(out,'a:vocals:gain',i/100) * at(out,'b:vocals:gain',i/100),0);
  assert.equal(choose(sound(8, [[4.2,4.6,300],tail])),undefined);
  assert.equal(choose(sound(8, [])),undefined);
  assert.equal(choose(sound(8, [[7,7.6,920]])),undefined);
});
