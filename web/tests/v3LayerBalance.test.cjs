const test = require('node:test');
const assert = require('node:assert/strict');
const ts = require('typescript');
const fs = require('node:fs');
require.extensions['.ts'] = (mod, filename) => mod._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText, filename);
const { SIX_STEMS } = require('../src/audio/v3/types.ts');
const { BLEND_RECIPES } = require('../src/audio/v3/recipes/blend.ts');
const { compilePlan, interpolatePoints } = require('../src/audio/v3/plan.ts');
const { analyzeMixFeatures, motionFromLevels } = require('../src/audio/v3/mixFeatures.ts');
const { measureStemCoherence } = require('../src/audio/v3/mixFeatures.ts');
const LB = require('../src/audio/v3/layerBalance.ts');
const { auditCompiledPlan } = require('../src/audio/v3/mixAudit.ts');

function raw(id = 'blend-smooth', d = 12) {
  const p = BLEND_RECIPES.find(r => r.id === id).build({a:{},b:{},bars:6,durationSec:d,barSec:2,beatSec:.5});
  p.exchange = { beatSec:.5, looseBeat:false, clash:false, bBeatSec:.5, bOriginSec:0, bDownbeatSec:0 };
  p.stemFit = Object.fromEntries(SIX_STEMS.map(k => [k,.8]));
  return p;
}
function flat(d, value, change) {
  return Array.from({length:Math.round(d*20)}, (_,i) => change ? change(i/20) : value);
}
function attachFeatures(p, opts = {}) {
  const d = p.durationSec;
  const make = (deck, stem) => {
    const rms = flat(d, 0.1, opts[deck + stem]);
    return { activity: rms.map(v => v > .001 ? 1 : 0), levels: rms };
  };
  const a = {}, b = {}, act = {};
  for (const stem of SIX_STEMS) {
    a[stem] = make('a', stem); b[stem] = make('b', stem);
    act[stem] = {a:a[stem].activity,b:b[stem].activity,rmsA:a[stem].levels,rmsB:b[stem].levels};
  }
  p.stemActivity = act;
  const bassProfile = {rmsDb:-14,low:.8,mid:.16,high:.04,sub:.45,centroid:110};
  const coherence = {};
  for (const stem of SIX_STEMS) coherence[stem] = {value:opts.coherence ?? 0,frames:30,confidence:.8};
  const pack = record => ({
    activity: Object.fromEntries(SIX_STEMS.map(stem => [stem, record[stem].activity])),
    levels: Object.fromEntries(SIX_STEMS.map(stem => [stem, record[stem].levels])),
    peak: .2,
  });
  p.mixFeatures = analyzeMixFeatures({durationSec:d,bRate:1,a:pack(a),b:pack(b),bassA:bassProfile,bassB:bassProfile,coherence});
  if (opts.after) opts.after(p);
  return p;
}
const lane = (p,key) => p.automations.find(a => a.key === key).points;
const at = (p,key,t) => interpolatePoints(lane(p,key),t);
const close = (a,b,e=0.015) => assert.ok(Math.abs(a-b) <= e, a + ' vs ' + b);

test('运动特征区分持续垫底、稀疏进入、残响和静音', () => {
  const duration = 4, n = 80;
  const solid = motionFromLevels(Array(n).fill(1), Array(n).fill(.1), duration, .2);
  assert.equal(solid.duty, 1);
  assert.equal(solid.longestGapSec, 0);
  assert.ok(solid.continuitySec >= 3.9);
  assert.equal(solid.confidence, 1);
  const late = motionFromLevels(Array.from({length:n},(_,i)=>i<50?0:1),
    Array.from({length:n},(_,i)=>i<50?1e-5:.1),duration,.2);
  assert.ok(late.firstActiveSec >= 2.49 && late.firstActiveSec <= 2.51);
  assert.equal(late.lastActiveSec, 4);
  assert.ok(late.duty >= .37 && late.duty <= .39);
  const ghost = motionFromLevels(Array(n).fill(1), Array(n).fill(.0001), duration, .2);
  assert.equal(ghost.duty, 0);
  assert.equal(ghost.firstActiveSec, null);
  const oneClick = motionFromLevels(Array.from({length:n},(_,i)=>i===20?1:0), Array.from({length:n},(_,i)=>i===20?.1:0),duration,.2);
  assert.equal(oneClick.duty,.013);
  assert.equal(oneClick.longestGapSec,0);
  assert.ok(oneClick.continuitySec <= .051);
});

test('策略由内容决定，低相似、冲突、错拍与相干有不同理由', () => {
  const base = {role:'harmony',stem:'piano',fit:.9,aligned:true,clash:false,hasFeatures:true,
    sustainedA:true,sustainedB:true,pulseA:0,pulseB:0,coherent:0,coherenceConfidence:0};
  assert.equal(LB.chooseTransferMode({...base,hasFeatures:false}).mode,'legacy');
  assert.equal(LB.chooseTransferMode(base).mode,'gradual');
  assert.equal(LB.chooseTransferMode({...base,fit:.3}).mode,'handoff');
  assert.equal(LB.chooseTransferMode({...base,clash:true}).mode,'handoff');
  assert.equal(LB.chooseTransferMode({...base,role:'pulse',stem:'drums',pulseA:.8,pulseB:.8}).reason,'pulse-sparse-late-entry');
  assert.equal(LB.chooseTransferMode({...base,role:'pulse',stem:'drums',aligned:false}).reason,'pulse-off-grid-late-entry');
  assert.equal(LB.chooseTransferMode({...base,role:'low',stem:'bass',fit:.95,clash:true}).reason,'bass-harmony-conflict-short-swap');
  assert.equal(LB.chooseTransferMode({...base,role:'low',stem:'bass',fit:.95,coherent:-.7,coherenceConfidence:.8}).reason,'low-counterphase-swap');
  assert.equal(LB.chooseTransferMode({...base,role:'low',stem:'bass',fit:.95,coherent:.8,coherenceConfidence:.8}).reason,'low-same-signal-short-swap');
  assert.equal(LB.chooseTransferMode({...base,role:'harmony',coherent:.8,coherenceConfidence:.8}).mode,'coherent');
});

test('渐进替换让 B 更早轻声进入，后接型让 A 留得更久，二者都由内容选择', () => {
  const common = {window:{from:4,to:8},duration:12,lead:1,preview:.2};
  const [ag,bg] = LB.transferGains({...common,mode:'gradual',exponent:.78});
  const [ah,bh] = LB.transferGains({...common,mode:'handoff',exponent:1.5,preview:.035});
  assert.equal(bg[0].v,0); assert.equal(bg.at(-1).v,1); assert.equal(ag.at(-1).v,0);
  assert.ok(bg.some(p => Math.abs(p.t-5)<.3));
  assert.ok(LB.powerAt(bg,5.2) > LB.powerAt(bh,5.2));
  assert.ok(LB.powerAt(ah,4.8) > LB.powerAt(ag,4.8));
  for (const t of [4.2,5,6,7,7.9]) {
    const pa = LB.powerAt(ag,t) ** 2 + LB.powerAt(bg,t) ** 2;
    close(pa,1,.004);
  }
});

test('相干正相关的相似声音降低叠加增益，避免等功率把响度抬高', () => {
  const common = {window:{from:4,to:8},duration:12,lead:1,preview:.12,mode:'coherent',exponent:.9};
  const [a0,b0] = LB.transferGains({...common,coherence:0});
  const [a1,b1] = LB.transferGains({...common,coherence:.8});
  for (const t of [5,6,7]) {
    const p0 = LB.powerAt(a0,t)**2 + LB.powerAt(b0,t)**2;
    const p1 = LB.powerAt(a1,t)**2 + LB.powerAt(b1,t)**2;
    const actual0 = Math.max(.08,p0 + 0*Math.sqrt(p0)*Math.sqrt(p0) + 2*0*LB.powerAt(a0,t)*LB.powerAt(b0,t));
    const actual1 = LB.powerAt(a1,t)**2 + LB.powerAt(b1,t)**2 + 2*.8*LB.powerAt(a1,t)*LB.powerAt(b1,t);
    assert.ok(LB.powerAt(a1,t) <= LB.powerAt(a0,t)+.001);
    assert.ok(LB.powerAt(b1,t) <= LB.powerAt(b0,t)+.001);
    assert.ok(actual1 <= 1.09, 'coherent actual power ' + actual1 + ' baseline ' + p0 + '/' + actual0);
    assert.ok(actual1 >= .78, 'coherent actual power collapsed ' + actual1);
  }
});

test('贝斯先在较高频带进入，A 保持底频到拍点，随后极短交叉才交出所有权', () => {
  const input = {window:{from:4,to:6},duration:12,lead:1,preview:.2,mode:'gradual',exponent:.76,swapAt:5.42};
  const [a,b] = LB.bassTransferGains(input);
  const f = LB.transferFilters('low','gradual',{...input,swapAt:5.42});
  assert.equal(LB.powerAt(a,5.3),1);
  assert.ok(LB.powerAt(b,5.3) > .55 && LB.powerAt(b,5.3) < .67);
  const bBefore = interpolatePoints(f.bHp,5.3), aBefore = interpolatePoints(f.aHp,5.3);
  assert.ok(aBefore <= 21, 'A 底频仍全开');
  assert.ok(bBefore >= 120, 'B 此时只带泛音');
  assert.equal(LB.powerAt(a,5.42),1);
  assert.ok(LB.powerAt(b,5.42) >= .65);
  const after = 5.42 + .085;
  assert.ok(LB.powerAt(b,after+.005) >= .999);
  assert.ok(LB.powerAt(a,after+.005) <= .33);
  assert.ok(interpolatePoints(f.aHp,after+.005) >= 110);
  assert.ok(interpolatePoints(f.bHp,after+.005) <= 30);
  assert.equal(interpolatePoints(f.aHp,12),20);
  assert.equal(interpolatePoints(f.bHp,12),20);
  for (const points of [a,b,f.aHp,f.bHp]) for (let i=1;i<points.length;i++) assert.ok(points[i].t > points[i-1].t);
});

test('真实特征进入计划后：相似持续的贝斯走长融合，冲突贝斯在实际拍点短换', () => {
  const p = attachFeatures(raw('blend-smooth',12));
  p.stemFit.bass = .95;
  const out = compilePlan(p);
  assert.equal(auditCompiledPlan(out).validity.ok,true);
  const trace = out.layerTrace;
  assert.equal(trace.length,5);
  const bassTrace = trace.find(x => x.stem === 'bass');
  assert.equal(bassTrace.mode,'gradual');
  assert.equal(bassTrace.reason,'bass-similar-sustained-gradual');
  assert.equal(out.automations.some(a => a.deck === 'a' && a.stem === 'other' && a.param === 'lp'),true);
  for (const l of out.automations) for (let i=1;i<l.points.length;i++) {
    assert.ok(l.points.every(q => Number.isFinite(q.v) && q.t >= 0 && q.t <= out.durationSec));
    assert.ok(l.points[i].t > l.points[i-1].t, l.key);
  }
  const hpB = lane(out,'b:bass:hp');
  const swapPoint = hpB.find(q => q.v >= 125 && q.v <= 140);
  assert.ok(swapPoint, '缺交换拍点');
  const beat = p.exchange.bBeatSec;
  assert.ok(Math.abs(swapPoint.t / beat - Math.round(swapPoint.t / beat)) < .002, '实际低音交换不在 B 拍点 ' + swapPoint.t);
  // A 的增益交给高频余迹之前一直保持满量，B 的预热与独立高通同时存在。
  assert.equal(at(out,'a:bass:gain',swapPoint.t),1);
  assert.ok(at(out,'b:bass:gain',swapPoint.t) >= .6 && at(out,'b:bass:gain',swapPoint.t) <= .71);
  assert.ok(at(out,'a:bass:gain',swapPoint.t+.1) <= .35);
  assert.ok(at(out,'b:bass:gain',swapPoint.t+.1) >= .99);

  const q = raw('blend-smooth',12);
  q.exchange.clash = true;
  q.stemFit.bass = .95;
  attachFeatures(q);
  const short = compilePlan(q);
  const tb = short.layerTrace.find(x => x.stem === 'bass');
  assert.equal(tb.mode,'owner-swap');
  assert.ok(tb.reason.includes('conflict'));
  assert.ok(tb.to - tb.from < bassTrace.to - bassTrace.from);
  const ahp = lane(short,'a:bass:hp');
  const opened = ahp.find(q => q.v >25);
  assert.ok(opened && Math.abs(opened.t / .5 - Math.round(opened.t / .5)) < .21);
});

test('缺失特征的旧计划和无效特征都不生成 NaN，且结果确定', () => {
  const old = compilePlan(raw('blend-smooth',6));
  assert.ok(old.automations.every(l => l.points.every(q => Number.isFinite(q.v))));
  const p1 = attachFeatures(raw('blend-smooth',6));
  const a = compilePlan(p1);
  const p2 = attachFeatures(raw('blend-smooth',6));
  const b = compilePlan(p2);
  assert.deepEqual(a.automations,b.automations);
  const bad = LB.chooseTransferMode({role:'harmony',stem:'other',fit:NaN,aligned:true,clash:false,hasFeatures:true,
    sustainedA:false,sustainedB:false,pulseA:NaN,pulseB:NaN,coherent:NaN,coherenceConfidence:NaN});
  assert.equal(typeof bad.mode,'string');
});

function sineSpan(freq, sign = 1, seconds = 2, amplitude = .12) {
  const sampleRate = 16000;
  const data = new Float32Array(Math.round(sampleRate * seconds));
  for (let i = 0; i < data.length; i++) data[i] = sign * amplitude * Math.sin(2 * Math.PI * freq * i / sampleRate);
  const buffer = {numberOfChannels:1,sampleRate,length:data.length,getChannelData:()=>data};
  return {startSec:0,durationSec:seconds,stems:Object.fromEntries(SIX_STEMS.map(k => [k,buffer]))};
}

test('相干测量区分同相、反相和静音，不让完全相同低频被等功率加倍', () => {
  const same = sineSpan(220), opposite = sineSpan(220,-1), other = sineSpan(311), silent = sineSpan(220,0);
  const a = measureStemCoherence(same,same,0,0,1.6,1,'other');
  const b = measureStemCoherence(same,opposite,0,0,1.6,1,'other');
  const c = measureStemCoherence(same,other,0,0,1.6,1,'other');
  const d = measureStemCoherence(same,silent,0,0,1.6,1,'other');
  assert.ok(a.value > .97 && a.confidence > .5, JSON.stringify(a));
  assert.ok(b.value < -.97 && b.confidence > .5, JSON.stringify(b));
  assert.ok(Math.abs(c.value) < .18, JSON.stringify(c));
  assert.equal(d.value,0); assert.equal(d.confidence,0);
  const positive = LB.chooseTransferMode({role:'harmony',stem:'other',fit:.9,aligned:true,clash:false,hasFeatures:true,
    sustainedA:true,sustainedB:true,pulseA:0,pulseB:0,coherent:a.value,coherenceConfidence:a.confidence});
  const negative = LB.chooseTransferMode({role:'harmony',stem:'other',fit:.9,aligned:true,clash:false,hasFeatures:true,
    sustainedA:true,sustainedB:true,pulseA:0,pulseB:0,coherent:b.value,coherenceConfidence:b.confidence});
  assert.equal(positive.mode,'coherent');
  assert.equal(negative.mode,'handoff');
});

test('B 的低频只在部分拍点出现时，底频换手落在真实有低音的一拍', () => {
  const p = attachFeatures(raw('blend-smooth',12));
  p.stemFit.bass = .95;
  const rmsB = new Array(240).fill(0);
  rmsB[110] = .1; rmsB[111] = .1; // 5.50s 至 5.60s
  p.stemActivity.bass.rmsB = rmsB;
  const out = compilePlan(p);
  const swap = lane(out,'b:bass:hp').find(q => q.v >= 125 && q.v <= 140);
  assert.ok(swap, '应有低频交换拍点 ' + JSON.stringify({trace:out.layerTrace,hp:lane(out,'b:bass:hp')}));
  const frame = Math.round(swap.t / 12 * rmsB.length);
  assert.ok(Math.max(rmsB[frame - 1] || 0, rmsB[frame] || 0, rmsB[frame + 1] || 0) > 0,
    '换手拍点 ' + swap.t + ' 没有 B 的低频');
  assert.ok(Math.abs(swap.t - 5.5) < .08, '应落向唯一可听的 B 低音拍 ' + swap.t);
});

test('进入窗口没有任何真实低频时保留 A 的低频托底，不伪造 B 的低音交接', () => {
  const p = attachFeatures(raw('blend-smooth',12));
  p.stemFit.bass = .95;
  p.mixFeatures.bassB.valid = false;
  p.mixFeatures.bassB.sustained = false;
  p.stemActivity.bass.rmsB.fill(0);
  const out = compilePlan(p);
  const trace = out.layerTrace.find(x => x.stem === 'bass');
  assert.equal(trace.mode,'hold');
  assert.equal(trace.reason,'bass-no-incoming-content-hold-a');
  for (const t of [0,3,6,9,10]) {
    assert.equal(at(out,'a:bass:gain',t),1);
    assert.equal(at(out,'b:bass:gain',t),0);
    assert.equal(at(out,'a:bass:hp',t),20);
    assert.equal(at(out,'b:bass:hp',t),20);
  }
});

