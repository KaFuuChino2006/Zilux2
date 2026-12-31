const test = require('node:test');
const assert = require('node:assert/strict');
const ts = require('typescript');
const fs = require('node:fs');
require.extensions['.ts'] = (mod, filename) => mod._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText, filename);
const { BLEND_RECIPES } = require('../src/audio/v3/recipes/blend.ts');
const { compilePlan, interpolatePoints } = require('../src/audio/v3/plan.ts');

function plan() {
  const p = BLEND_RECIPES.find(r => r.id === 'blend-vocal-window').build({a:{},b:{},bars:4,durationSec:8,barSec:2,beatSec:.5});
  p.handoff = p.vocalHandoffLocked = true;
  p.exchange = {beatSec:.5,looseBeat:false,clash:false};
  p.aVocalEndSec = 6.0;
  p.bVocalStartSec = 7.8;
  p.vocalMatch = {line:2,score:.9,offsetSec:2,endSec:6,firstSec:7.8,passes:[{start:2.5,end:3.3}]};
  p.vocalThread = {
    passes:[{phraseIndex:0,ordinal:0,start:2.5,end:3.3,protectStart:2.36,protectEnd:3.44}],
    protection:{leadGuardSec:.14,tailGuardSec:.14,handoffGuardSec:.12,entries:[]},
  };
  return p;
}
const lane=(p,key)=>p.automations.find(a=>a.key===key).points;
const at=(p,key,t)=>interpolatePoints(lane(p,key),t);

test('多句人声保护时间真正进入执行计划，应答句完整且 A/B 不同时发声', () => {
  const out = compilePlan(plan());
  for (const t of [2.2,2.36,2.4,2.46,2.5,2.9,3.3,3.35,3.44]) {
    const a = at(out,'a:vocals:gain',t), b = at(out,'b:vocals:gain',t);
    assert.ok(a * b < 1e-9, 'overlap at '+t+' A='+a+' B='+b);
  }
  assert.equal(at(out,'a:vocals:gain',2.36),1);
  assert.equal(at(out,'b:vocals:gain',2.36),0);
  assert.equal(at(out,'a:vocals:gain',2.5),0);
  assert.ok(at(out,'b:vocals:gain',2.5) > .999);
  assert.ok(at(out,'b:vocals:gain',3.3) > .999);
  assert.equal(at(out,'a:vocals:gain',3.44),1);
  assert.equal(at(out,'b:vocals:gain',3.44),0);
  // 应答以后恢复 A 收尾，最终目标句开始前 B 已经到全音量。
  assert.equal(at(out,'a:vocals:gain',5.9),1);
  assert.equal(at(out,'b:vocals:gain',5.9),0);
  assert.ok(at(out,'b:vocals:gain',7.8) > .999);
  assert.equal(at(out,'a:vocals:gain',7.8),0);
});

test('没有验证过的保护信息时仍走旧的逐句兼容路径', () => {
  const p = plan();
  delete p.vocalThread;
  const out = compilePlan(p);
  assert.ok(at(out,'b:vocals:gain',2.5) > .999);
  assert.equal(at(out,'a:vocals:gain',2.5),0);
  assert.ok(at(out,'b:vocals:gain',7.8) > .999);
});

