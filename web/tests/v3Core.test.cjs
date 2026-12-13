'use strict';
/**
 * V3 六轨核心纯函数单测（task-2）。
 *
 * 覆盖：
 * - compilePlan 的「同 key 合并 + 同时刻后写覆盖 + 时间排序 + 值域夹紧」；
 * - 事件的 at/kind 排序与 slice 字段夹紧；
 * - SixStemDeck 的 width 矩阵系数（M/S 宽度在 0..1 时左右与 cross 的增益）；
 * - 计划时间 → AudioContext 时间的换算。
 *
 * 这些是听感事故的高危点：合并错会丢自动化，夹紧错会把喇叭推到爆音，
 * cross 系数错会让宽度 0 时单声道抵消一半音量。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const vm = require('node:vm');

const root = path.join(__dirname, '..');

/** 把一组 TS 源编译进同一个 CommonJS 沙箱（互相 require 走内存映射）。 */
function loadModules(entries) {
  const cache = new Map();
  const load = (file) => {
    if (cache.has(file)) return cache.get(file).exports;
    const source = fs.readFileSync(file, 'utf8');
    const js = ts.transpileModule(source, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText;
    const module = { exports: {} };
    cache.set(file, module);
    const sandbox = {
      module,
      exports: module.exports,
      require: (request) => {
        if (!request.startsWith('.')) return require(request);
        const resolved = path.resolve(path.dirname(file), request);
        for (const candidate of [resolved, `${resolved}.ts`, path.join(resolved, 'index.ts')]) {
          if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return load(candidate);
        }
        throw new Error(`无法解析模块：${request}（来自 ${file}）`);
      },
      console,
      Math,
      Number,
      Array,
      Object,
      JSON,
      Map,
      Set,
      Error,
      TypeError,
    };
    vm.runInNewContext(js, sandbox, { filename: file });
    return module.exports;
  };
  const out = {};
  for (const [name, file] of Object.entries(entries)) out[name] = load(path.join(root, ...file.split('/')));
  return out;
}

const { plan, deck, select, transitionMath, tail, adaptive } = loadModules({
  plan: 'src/audio/v3/plan.ts',
  deck: 'src/audio/v3/deck.ts',
  select: 'src/audio/v3/select.ts',
  transitionMath: 'src/ui/transitionMath.ts',
  tail: 'src/audio/v3/tail.ts',
  adaptive: 'src/audio/v3/adaptive.ts',
});
const { compilePlan, timeToCtx, interpolatePoints, V3_PARAM_RANGE, V3_PARAM_DEFAULT, clampParamValue } = plan;
const { widthMatrixGains } = deck;

/** 最小合法计划；事件/自动化由用例覆盖。 */
function makePlan(overrides = {}) {
  return {
    id: 'test-plan',
    family: 'structural',
    bars: 8,
    durationSec: 8,
    intent: 'test',
    signature: ['a', 'b', 'c'],
    automations: [],
    events: [],
    ...overrides,
  };
}

test('compilePlan：同 key 合并，同时刻后写覆盖，点按时间排序', () => {
  const compiled = compilePlan(
    makePlan({
      // 豁免人声换手，专注验证同键合并。
      signature: ['vocal-call-response', 'merge', 'test'],
      automations: [
        { deck: 'a', stem: 'drums', param: 'gain', points: [{ t: 2, v: 0.2 }, { t: 1, v: 0.1 }] },
        {
          deck: 'a',
          stem: 'drums',
          param: 'gain',
          points: [{ t: 1, v: 0.9 }, { t: 3, v: 1.5 }, { t: 0, v: -1 }],
        },
      ],
    }),
  );
  const drumAutos = compiled.automations.filter((x) => x.deck === 'a' && x.stem === 'drums' && x.param === 'gain');
  assert.equal(drumAutos.length, 1);
  const auto = drumAutos[0];
  assert.equal(auto.key, 'a:drums:gain');
  assert.equal(JSON.stringify(auto.points.map((p) => p.t).slice(0, 4)), JSON.stringify([0, 1, 2, 3]));
  // 同时刻 t=1：后写覆盖先写；值已按参数区间夹紧（gain 上限 8，留尾段补偿余量）。
  assert.equal(JSON.stringify(auto.points.map((p) => p.v).slice(0, 4)), JSON.stringify([0, 0.9, 0.2, 1.5]));
});

test('compilePlan：8 个参数都按冻结区间夹紧', () => {
  const cases = {
    gain: [9, 8],
    hp: [1, 20],
    lp: [50_000, 20_000],
    pan: [-3, -1],
    echo: [4, 4],
    reverb: [-2, 0],
    width: [2, 1],
    rate: [0.001, 0.05],
  };
  for (const [param, [input, expected]] of Object.entries(cases)) {
    assert.equal(clampParamValue(param, input), expected, `${param} 上限/下限夹紧`);
    assert.equal(V3_PARAM_RANGE[param][0], expected === input ? V3_PARAM_RANGE[param][0] : V3_PARAM_RANGE[param][0]);
    // 计划值走同一条夹紧路径
    const compiled = compilePlan(
      makePlan({ automations: [{ deck: 'a', stem: 'drums', param, points: [{ t: 1, v: input }] }] }),
    );
    assert.equal(compiled.automations[0].points[0].v, expected, `${param} 计划值夹紧`);
  }
  assert.equal(V3_PARAM_DEFAULT.width, 1);
  assert.equal(V3_PARAM_DEFAULT.rate, 1);
});

test('compilePlan：事件按 at 排序，同时刻 stop → slice → synth，slice 字段夹紧', () => {
  const compiled = compilePlan(
    makePlan({
      events: [
        { kind: 'synth', at: 2, duration: 1, voice: 'impact', gain: 4 },
        {
          kind: 'slice',
          deck: 'a',
          stem: 'drums',
          at: 1,
          offset: -5,
          duration: 0,
          gain: 3,
          rate: 9,
          pan: -4,
        },
        { kind: 'stop', deck: 'a', at: 1 },
        { kind: 'slice', deck: 'b', stem: 'bass', at: 0.5, offset: 0, duration: 1 },
      ],
    }),
  );
  assert.equal(
    JSON.stringify(compiled.events.map((e) => [e.at, e.kind])),
    JSON.stringify([
      [0.5, 'slice'],
      [1, 'stop'],
      [1, 'slice'],
      [2, 'synth'],
    ]),
  );
  const firstSlice = compiled.events.find((e) => e.kind === 'slice' && e.at === 1);
  assert.ok(firstSlice, '存在 at=1 的 slice');
  assert.equal(firstSlice.offset, 0);
  assert.equal(firstSlice.duration, 0.01);
  assert.equal(firstSlice.gain, 1);
  assert.equal(firstSlice.rate, 2);
  assert.equal(firstSlice.pan, -1);
  const synth = compiled.events[3];
  assert.equal(synth.gain, 1);
  assert.ok(compiled.durationSec === 8);
});

test('compilePlan：事件超出 duration 被裁掉，duration 不接受负值', () => {
  const dropped = compilePlan(
    makePlan({
      durationSec: 4,
      events: [{ kind: 'stop', deck: 'a', at: 8 }],
    }),
  );
  assert.equal(dropped.durationSec, 4);
  assert.equal(dropped.events.length, 0);

  const negative = compilePlan(
    makePlan({
      durationSec: -3,
      events: [{ kind: 'stop', deck: 'a', at: 0.4 }],
    }),
  );
  assert.equal(negative.durationSec, 0);
  // normalizePlan 的窗口是 [0, duration + 0.5]，0.4 的事件保留但 at 夹到 0。
  assert.equal(negative.events.length, 1);
  assert.equal(negative.events[0].at, 0);
});

test('widthMatrixGains：width 0 等增益，width 1 全分离，中间连续', () => {
  const at = (width) => {
    const g = widthMatrixGains(width);
    return [g.left, g.right, g.cross];
  };
  assert.equal(JSON.stringify(at(0)), JSON.stringify([0.5, 0.5, 0.5]));
  assert.equal(JSON.stringify(at(1)), JSON.stringify([1, 1, 0]));
  assert.equal(JSON.stringify(at(0.5)), JSON.stringify([0.75, 0.75, 0.25]));
  // 越界也夹紧
  assert.equal(JSON.stringify(at(2)), JSON.stringify(at(1)));
  assert.equal(JSON.stringify(at(-1)), JSON.stringify(at(0)));
});

test('timeToCtx：计划秒加上过渡锚点，负时间夹到 0 相对锚点', () => {
  assert.equal(timeToCtx(0, 12.5), 12.5);
  assert.equal(timeToCtx(3.25, 12.5), 15.75);
  assert.equal(timeToCtx(-2, 12.5), 12.5);
});

test('长计划 ≥9s：六轨错峰、A 各自保持到本轨起点、B 末点接管、早期 stop 被忽略', () => {
  const compiled = compilePlan(
    makePlan({
      durationSec: 12,
      automations: [
        { deck: 'a', stem: '*', param: 'gain', points: [{ t: 0, v: 1 }, { t: 2, v: 0 }] },
        { deck: 'b', stem: '*', param: 'gain', points: [{ t: 0, v: 0 }, { t: 8, v: 1 }] },
      ],
      events: [
        { kind: 'stop', deck: 'a', at: 4 },
        { kind: 'stop', deck: 'a', stem: 'vocals', at: 7 },
      ],
    }),
  );
  const starts = { drums: 0.36, bass: 0.40, other: 0.48, guitar: 0.56, piano: 0.60 };
  for (const [stem, startFrac] of Object.entries(starts)) {
    const a = compiled.automations.find((x) => x.deck === 'a' && x.stem === stem && x.param === 'gain');
    const b = compiled.automations.find((x) => x.deck === 'b' && x.stem === stem && x.param === 'gain');
    assert.ok(a && b, `${stem} 有 A/B 基线`);
    assert.ok(interpolatePoints(a.points, 12 * (startFrac - 0.02)) >= 0.999, `A ${stem} 本轨起点前仍满`);
    assert.ok(interpolatePoints(a.points, 11.99) <= 0.03, `A ${stem} 窗口末收完`);
    assert.ok(interpolatePoints(b.points, 0.4) <= 0.01, `B ${stem} 早段接近 0`);
    assert.ok(interpolatePoints(b.points, 11.9) >= 0.99, `B ${stem} 窗口末接管`);
    if (stem === 'bass') {
      // 2026-12-11：B bass 不再卡到 50% 才进，也不整段躺在平线上；
      // 从 entry 开始缓慢爬升，到 50% 时已经可闻但仍低于 15%。
      const ramp = [1, 2, 3, 4, 5, 6].map((t) => interpolatePoints(b.points, t));
      for (let i = 1; i < ramp.length; i += 1) {
        assert.ok(ramp[i] > ramp[i - 1], `B bass 低音应持续上升：${ramp.join(', ')}`);
      }
      assert.ok(ramp.at(-1) <= 0.15, `B bass 未到换点前不得超过 15%，实得 ${ramp.at(-1)}`);
      const aHp = compiled.automations.find((x) => x.deck === 'a' && x.stem === 'bass' && x.param === 'hp');
      assert.ok(aHp && interpolatePoints(aHp.points, 6) <= 21, 'A bass 不能被提前高通削薄');
    } else assert.ok(interpolatePoints(b.points, 12 * 0.5) > 0.01, `B ${stem} 中段已开始抬`);
  }
  const drumsB = compiled.automations.find((x) => x.deck === 'b' && x.stem === 'drums' && x.param === 'gain');
  assert.equal(JSON.stringify(drumsB.points.slice(0, 2)), JSON.stringify([
    { t: 0, v: 0, curve: 'hold' },
    { t: 0.3, v: 0, curve: 'hold' },
  ]));
  assert.equal(compiled.events.some((e) => e.kind === 'stop' && e.deck === 'a' && !e.stem && e.at === 4), false);
});

test('长计划逐轨换手：stemTiming 决定每条轨的起止，不再套固定表', () => {
  const compiled = compilePlan(
    makePlan({
      durationSec: 12,
      stemTiming: {
        drums: { enterPct: 0.10, endPct: 0.50, weight: 0.9 },
        other: { enterPct: 0.45, endPct: 0.95, weight: 0.4 },
      },
    }),
  );
  const aDrums = compiled.automations.find((x) => x.deck === 'a' && x.stem === 'drums' && x.param === 'gain');
  const aOther = compiled.automations.find((x) => x.deck === 'a' && x.stem === 'other' && x.param === 'gain');
  const bDrums = compiled.automations.find((x) => x.deck === 'b' && x.stem === 'drums' && x.param === 'gain');
  const bOther = compiled.automations.find((x) => x.deck === 'b' && x.stem === 'other' && x.param === 'gain');
  assert.ok(aDrums && aOther && bDrums && bOther);
  assert.ok(interpolatePoints(aDrums.points, 1.0) >= 0.99, 'drums 在 aExit 前保持整条');
  assert.ok(interpolatePoints(aOther.points, 6.05) >= 0.9, 'other 在 50% 仍在高位');
  assert.ok(interpolatePoints(aDrums.points, 6.05) <= 0.05, 'drums 在自己 endPct 前收完');
  assert.ok(interpolatePoints(bDrums.points, 6.05) >= 0.95, 'drums 在 endPct 接管');
  assert.ok(interpolatePoints(bOther.points, 6.05) <= 0.15, 'other 在 A 未退净时仍低');
  const bRev = compiled.automations.find((x) => x.deck === 'b' && x.stem === 'drums' && x.param === 'reverb');
  assert.ok(bRev, '交换区间混响曲线必须存在');
  const aRev = compiled.automations.find((x) => x.deck === 'a' && x.stem === 'drums' && x.param === 'reverb');
  assert.ok(aRev, 'A 轨也要有交换区间混响');
  assert.ok(interpolatePoints(aRev.points, 2.35) >= 0.15, 'A 混响在交叉点达到峰值');
  assert.ok(interpolatePoints(bRev.points, 1.5) <= 0.01, 'B 混响在入场前不进入');
  assert.ok(interpolatePoints(bRev.points, 2.35) >= 0.12, 'B 混响在交叉点达到峰值');
  assert.ok(interpolatePoints(bRev.points, 12) <= 0.01, '过渡结束混响回 0');
});

test('临界点音色交叉：B hp 降到 40Hz 补低频，A lp 轻收到 18k', () => {
  const compiled = compilePlan(
    makePlan({
      durationSec: 20,
      bars: 12,
      bVocalStartSec: 0,
      stemTiming: {
        drums: { enterPct: 0.1, aExitPct: 0.8, endPct: 0.95, weight: 0.9, beta: 1.2, aExitHp: 180 },
        bass: { enterPct: 0.2, aExitPct: 0.85, endPct: 0.97, weight: 0.8, beta: 1.3, aExitHp: 180 },
        other: { enterPct: 0.15, aExitPct: 0.82, endPct: 0.96, weight: 0.7, beta: 1.2, aExitHp: 180 },
        vocals: { enterPct: 0.3, aExitPct: 0.9, endPct: 0.98, weight: 0.5, beta: 1.4, aExitHp: 180 },
        guitar: { enterPct: 0.1, aExitPct: 0.8, endPct: 0.95, weight: 0.6, beta: 1.2, aExitHp: 180 },
        piano: { enterPct: 0.2, aExitPct: 0.85, endPct: 0.97, weight: 0.6, beta: 1.2, aExitHp: 180 },
      },
      automations: [
        { deck: 'a', stem: '*', param: 'gain', points: [{ t: 0, v: 1 }, { t: 20, v: 1 }] },
        { deck: 'b', stem: '*', param: 'gain', points: [{ t: 0, v: 0 }, { t: 20, v: 1 }] },
      ],
    }),
  );
  const bHp = compiled.automations.find((x) => x.deck === 'b' && x.stem === 'drums' && x.param === 'hp');
  const aLp = compiled.automations.find((x) => x.deck === 'a' && x.stem === 'drums' && x.param === 'lp');
  assert.ok(bHp && aLp, '音色交叉曲线必须存在');
  assert.ok(Math.abs(interpolatePoints(bHp.points, 16) - 40) < 1, `B hp=${interpolatePoints(bHp.points, 16)}`);
  assert.ok(Math.abs(interpolatePoints(aLp.points, 16) - 18000) < 1, `A lp=${interpolatePoints(aLp.points, 16)} pts=${JSON.stringify(aLp.points)}`);
  assert.ok(Math.abs(bHp.points[bHp.points.length - 1].v - 20) < 1, 'B hp 在结束时回到 20Hz');
  assert.ok(Math.abs(aLp.points[aLp.points.length - 1].v - 18000) < 1, 'A lp 保持出曲衰减，不强行抬回 20k');
});

test('大 BPM 差回落标准过渡；整倍/整半仍走 V3', () => {
  const { shouldFallbackWideBpm } = loadModules({ ad: 'src/audio/v3/adaptive.ts' }).ad;
  assert.equal(shouldFallbackWideBpm(64, 128), false, '2:1 仍走 V3');
  assert.equal(shouldFallbackWideBpm(128, 64), false, '1:2 仍走 V3');
  assert.equal(shouldFallbackWideBpm(128, 100), true, '128→100 差 22% 应回落');
  assert.equal(shouldFallbackWideBpm(128, 132), false, '3% 仍走 V3');
});

test('自适应原型：风格/人声/倍速上下文落到不同原型，权重和为 1', () => {
  const base = {
    bpmRatio: 1, keyShift: 0, energyDeltaDb: 0, vocalA: 0.3, vocalB: 0.3,
    fitMean: 0.7, transientA: 0.4, transientB: 0.4, tiltA: 0, tiltB: 0,
    handoff: false, roomSec: 18,
  };
  const smooth = adaptive.classifyAdaptive(base);
  assert.equal(smooth.prototype, 'continuous');
  assert.ok(smooth.enterScale >= 0.95 && smooth.enterScale <= 1.05);

  const drumRecipe = adaptive.classifyAdaptive({ ...base, recipeId: 'blend-drum-first' });
  assert.ok((drumRecipe.stemBias?.drums?.enter ?? 0) < 0, 'drum-first 把鼓的进入点往前推');
  assert.ok((drumRecipe.stemBias?.bass?.enter ?? 0) > 0, 'drum-first 把贝斯往后压');

  const vocal = adaptive.classifyAdaptive({ ...base, handoff: true, vocalA: 0.85, vocalB: 0.85 });
  assert.equal(vocal.prototype, 'vocal-window');
  assert.ok(vocal.exitScale > 1);
  assert.ok(vocal.betaAdd > 0);

  const double = adaptive.classifyAdaptive({ ...base, bpmRatio: 2, fitMean: 0.3 });
  assert.equal(double.prototype, 'double-time');
  assert.ok(double.enterScale < 0.98);

  const sum = Object.values(double.weights).reduce((a, b) => a + b, 0);
  assert.ok(Math.abs(sum - 1) < 0.001);
});

test('六轨真实 fit 越低，自适应过渡越湿/越软', () => {
  const base = adaptive.classifyAdaptive({ bpmRatio: 1, keyShift: 0, energyDeltaDb: 0, vocalA: 0.4, vocalB: 0.4, fitMean: 0.7, transientA: 0.3, transientB: 0.3, tiltA: 0, tiltB: 0, handoff: false, roomSec: 20, styleTag: 'pop' });
  const low = adaptive.refineAdaptiveForFit(base, 0.35);
  const high = adaptive.refineAdaptiveForFit(base, 0.95);
  assert.ok(low.wetAdd > base.wetAdd, `${low.wetAdd} <= ${base.wetAdd}`);
  assert.ok(high.wetAdd < base.wetAdd, `${high.wetAdd} >= ${base.wetAdd}`);
  assert.ok(low.betaAdd > high.betaAdd);
  assert.ok(low.widthAdd <= high.widthAdd);
});

test('Apple 先验按真实小节换算，放不下时取最小 bars', () => {
  const house = adaptive.appleStyleFor('house', 1, false, 14.03, 1.846);
  assert.ok(house.bars <= 8, `house bars=${house.bars}`);
  const tight = adaptive.appleStyleFor('house', 1, false, 10, 1.846);
  assert.equal(tight.bars, 8);
});

test('Apple 先验优先使用 BPM/energy 反推的粗曲风', () => {
  const base = { bpmRatio: 1, keyShift: 0, energyDeltaDb: 0, vocalA: 0.4, vocalB: 0.4, fitMean: 0.7, transientA: 0.3, transientB: 0.3, tiltA: 0, tiltB: 0, handoff: false, roomSec: 20, styleTag: 'electronic', recipeId: undefined };
  const techno = adaptive.classifyAdaptive({ ...base, genre: 'techno' });
  assert.ok([8, 9, 12, 6].includes(techno.appleStyle), `techno apple=${techno.appleStyle}`);
  const dnb = adaptive.classifyAdaptive({ ...base, genre: 'dnb' });
  assert.ok([6, 7, 17].includes(dnb.appleStyle), `dnb apple=${dnb.appleStyle}`);
});

test('Apple 窗口先验最多 8 小节；唱词固定 8 小节', () => {
  assert.equal(adaptive.mergeAppleWindowBars(8, 4, false), 8);
  assert.equal(adaptive.mergeAppleWindowBars(8, 10, false), 8);
  assert.equal(adaptive.mergeAppleWindowBars(4, 16, false), 8);
  assert.equal(adaptive.mergeAppleWindowBars(16, 16, false), 8);
  assert.equal(adaptive.mergeAppleWindowBars(8, 16, true), 8);
});

test('Apple 24 风格：按风格标签与可用空间筛 bars，未知标签不抛', () => {
  const house = adaptive.appleStyleFor('house', 1, false, 20);
  assert.ok(house && house.bars <= 10, `house bars=${house?.bars}`);
  const techno = adaptive.appleStyleFor('techno', 1, false, 20);
  assert.ok(techno && techno.bars <= 10);
  const unknown = adaptive.appleStyleFor('no-such-style', 1, false, 20);
  assert.ok(unknown && unknown.id >= 0);
  const tight = adaptive.appleStyleFor('pop', 1, false, 4);
  assert.ok(tight && tight.bars >= 2);
});

test('自适应窗口档位：2/4/8 小节，最多 8 小节', () => {
  assert.equal(adaptive.chooseWindowBars(34, 2), 8);
  assert.equal(adaptive.chooseWindowBars(16.1, 2), 8);
  assert.equal(adaptive.chooseWindowBars(9, 2), 4);
  assert.equal(adaptive.chooseWindowBars(30, 2, true), 8);
  assert.equal(adaptive.chooseWindowBars(3, 2), 2);
});

test('beta 时间 warp：A 退净前 B 只垫底，退净后 B 才用 warp 抬满', () => {
  const compiled = compilePlan(
    makePlan({
      durationSec: 12,
      stemTiming: {
        drums: { enterPct: 0.10, aExitPct: 0.50, endPct: 0.90, weight: 0.6, beta: 1.4 },
      },
    }),
  );
  const a = compiled.automations.find((x) => x.deck === 'a' && x.stem === 'drums' && x.param === 'gain');
  const b = compiled.automations.find((x) => x.deck === 'b' && x.stem === 'drums' && x.param === 'gain');
  assert.ok(a && b);
  assert.ok(interpolatePoints(b.points, 6.2) <= 0.15, 'B 在 A 未退净前只垫底');
  assert.ok(interpolatePoints(a.points, 6.2) >= 0.9, 'A 在 50% 仍完整');
  for (const t of [6.2, 7, 8, 9, 10.2]) {
    const ga = interpolatePoints(a.points, t);
    const gb = interpolatePoints(b.points, t);
    // 串行接力允许中间出现低电平，但不允许 A/B 同时高于 15%。
    assert.ok(!(ga > 0.15 && gb > 0.15), `${t}s 处 A=${ga.toFixed(3)} / B=${gb.toFixed(3)} 不应同时高于 15%`);
  }
  assert.ok(interpolatePoints(a.points, 10.2) <= 0.05, 'A 在 B 接管前退净');
  assert.ok(interpolatePoints(b.points, 11.5) >= 0.99, 'B 在末段接管');
});

test('长计划 A 唱满整段：B 人声静音到 A 让位，最后 0.9s 只留 12% 再抬满', () => {
  const compiled = compilePlan(
    makePlan({
      durationSec: 20,
      aVocalEndSec: 19.5,
      bVocalStartSec: 0,
      automations: [{ deck: 'a', stem: 'vocals', param: 'gain', points: [{ t: 0, v: 1 }, { t: 20, v: 1 }] }],
    }),
  );
  const b = compiled.automations.find((x) => x.deck === 'b' && x.stem === 'vocals' && x.param === 'gain');
  assert.ok(b, 'B 人声曲线必须存在');
  assert.ok(interpolatePoints(b.points, 7) <= 0.001, 'B 人声 35% 仍静音');
  assert.ok(interpolatePoints(b.points, 10) <= 0.001, 'B 人声 50% 仍静音');
  assert.ok(interpolatePoints(b.points, 18.5) <= 0.001, 'B 人声在 A 退净前不铺底');
  assert.ok(Math.abs(interpolatePoints(b.points, 19.0) - 0.12) < 0.01, 'A 退净后 B 只留 12%');
  assert.ok(Math.abs(interpolatePoints(b.points, 19.3) - 0.12) < 0.01, 'B 保持 12% 到抬升点');
  assert.ok(interpolatePoints(b.points, 19.85) >= 0.99, 'B 人声最后 0.55s 抬满');
  const a = compiled.automations.find((x) => x.deck === 'a' && x.stem === 'vocals' && x.param === 'gain');
  assert.ok(interpolatePoints(a.points, 19.0) <= 0.001, 'A 人声在 B 抬升前收干净');
  assert.equal(a.points[a.points.length - 1].v, 0, 'A 人声在窗口末保持 0');
});

test('唱词衔接：B 人声全程静音到终点，A/B 在终点前 1.2s 交叉', () => {
  const compiled = compilePlan(
    makePlan({
      durationSec: 14,
      handoff: true,
      aVocalEndSec: 13.8,
      bVocalStartSec: 0,
      automations: [
        { deck: 'a', stem: 'vocals', param: 'gain', points: [{ t: 0, v: 1 }, { t: 14, v: 1 }] },
      ],
    }),
  );
  const a = compiled.automations.find((x) => x.deck === 'a' && x.stem === 'vocals' && x.param === 'gain');
  const b = compiled.automations.find((x) => x.deck === 'b' && x.stem === 'vocals' && x.param === 'gain');
  assert.ok(a && b);
  assert.ok(interpolatePoints(a.points, 12.4) >= 0.99, 'A 在 88.6% 前仍满');
  assert.ok(interpolatePoints(a.points, 14) <= 0.01, 'A 在终点收干净');
  assert.ok(interpolatePoints(b.points, 4.9) <= 0.01, 'B 人声 35% 仍静音');
  assert.ok(interpolatePoints(b.points, 7) <= 0.01, 'B 人声 50% 仍静音');
  assert.ok(interpolatePoints(b.points, 12.4) <= 0.01, 'B 人声保持静音到交换点');
  assert.ok(interpolatePoints(b.points, 14) >= 0.99, 'B 首句终点满人声');
});

test('长计划 B 中段只垫底，不再提前铺到 15%', () => {
  const compiled = compilePlan(
    makePlan({
      durationSec: 12,
      bVocalStartSec: Number.POSITIVE_INFINITY,
      automations: [],
    }),
  );
  const b = compiled.automations.find((x) => x.deck === 'b' && x.stem === 'drums' && x.param === 'gain');
  assert.ok(b, 'B drums 必须由基线补出');
  const mid = interpolatePoints(b.points, 6);
  assert.ok(mid <= 0.15, `50% 只能垫底，实际 ${mid.toFixed(3)}`);
  assert.ok(mid <= 0.08, `50% 应低于旧 15% 平台，实际 ${mid.toFixed(3)}`);
  assert.ok(interpolatePoints(b.points, 11.9) >= 0.99, 'B 在窗口末接管');
});

test('唱词衔接：开发者台 B 人声 lane 不能覆盖 handoff 静音', () => {
  const compiled = compilePlan(
    makePlan({
      durationSec: 14,
      handoff: true,
      vocalHandoffLocked: true,
      aVocalEndSec: 13.8,
      bVocalStartSec: 0,
      lab: { lanes: { b: { vocals: { enterPct: 0.4, level: 0.8, fadePct: 0.4 } } } },
      automations: [],
    }),
  );
  const b = compiled.automations.find((x) => x.deck === 'b' && x.stem === 'vocals' && x.param === 'gain');
  assert.ok(b, 'B 人声曲线存在');
  assert.ok(interpolatePoints(b.points, 7) <= 0.01, '50% 仍静音');
  assert.ok(interpolatePoints(b.points, 14) >= 0.99, '终点才抬满');
});

test('长计划 B 没写 gain：基线仍从 0.12 起，不被默认 1 顶住；echo 保留 recipe', () => {
  const compiled = compilePlan(
    makePlan({
      durationSec: 12,
      bVocalStartSec: Number.POSITIVE_INFINITY,
      automations: [
        { deck: 'a', stem: '*', param: 'gain', points: [{ t: 0, v: 1 }, { t: 12, v: 1 }] },
        { deck: 'b', stem: '*', param: 'echo', points: [{ t: 0, v: 0.7 }, { t: 6, v: 0.2 }] },
      ],
    }),
  );
  const b = compiled.automations.find((x) => x.deck === 'b' && x.stem === 'drums' && x.param === 'gain');
  assert.ok(b, 'B drums 必须由基线补出');
  assert.equal(JSON.stringify(b.points.slice(0, 2)), JSON.stringify([
    { t: 0, v: 0, curve: 'hold' },
    { t: 0.3, v: 0, curve: 'hold' },
  ]));
  assert.ok(interpolatePoints(b.points, 0.45) <= 0.01, 'B 未被默认 1 顶住');
  assert.ok(interpolatePoints(b.points, 4) > 0.02 && interpolatePoints(b.points, 4) < 0.9, 'B 中段只垫入');
  assert.ok(interpolatePoints(b.points, 11.8) > 0.9, 'B 在本轨换手点后接管');
  const echo = compiled.automations.find((x) => x.deck === 'b' && x.stem === '*' && x.param === 'echo');
  assert.ok(Math.abs(interpolatePoints(echo.points, 6) - 0.2) < 0.01, 'echo 中段保留 recipe');
  assert.ok(Math.abs(interpolatePoints(echo.points, 12) - 0) < 0.001, 'echo 结束时退干净');
});

test('短计划 <9s：不铺长交换基线，wildcard 与早期 stop 原样保留', () => {
  const compiled = compilePlan(
    makePlan({
      durationSec: 8,
      automations: [{ deck: 'a', stem: '*', param: 'gain', points: [{ t: 0, v: 1 }, { t: 2, v: 0 }] }],
      events: [{ kind: 'stop', deck: 'a', at: 3 }],
    }),
  );
  const wildcard = compiled.automations.filter((x) => x.deck === 'a' && x.stem === '*' && x.param === 'gain');
  assert.equal(wildcard.length, 1);
  assert.equal(wildcard[0].stem, '*');
  assert.equal(compiled.events.some((e) => e.kind === 'stop' && e.deck === 'a' && e.at === 3), true);
});

test('barsFor：窗口内取最大档，放不下返回 0', () => {
  const { barsFor } = select;
  const recipe = { bars: [4, 8] };
  // 8 小节 × 2s = 16s：16s 窗口取 8 小节，8s 窗口退到 4 小节。
  assert.equal(barsFor(recipe, 16, 2), 8);
  assert.equal(barsFor(recipe, 15.9, 2), 8);
  assert.equal(barsFor(recipe, 8, 2), 4);
  assert.equal(barsFor(recipe, 7, 2), 0);
  // 12 小节档在 24s 窗口必须优先于 8/6/4，而不是被最小档挤掉。
  assert.equal(barsFor({ bars: [12, 8, 6, 4] }, 24, 2), 12);
});

test('长交换门槛：90BPM/4 小节 10.67s 不套基线，6 小节 16s 与 174BPM/8 小节 11s 必须套', () => {
  const compiled = (bars, durationSec) =>
    compilePlan(
      makePlan({
        bars,
        durationSec,
        automations: [
          { deck: 'a', stem: '*', param: 'gain', points: [{ t: 0, v: 1 }, { t: 2, v: 0 }] },
          { deck: 'b', stem: '*', param: 'gain', points: [{ t: 0, v: 0 }, { t: durationSec, v: 1 }] },
        ],
        events: [{ kind: 'stop', deck: 'a', at: 2 }],
      }),
    );

  // 90 BPM 的 4 小节 = 10.67s：这是短切，不能被拉到 95% 后 B 0.2s 抢进。
  const short = compiled(4, 10.67);
  assert.equal(short.automations.some((x) => x.deck === 'b' && x.stem === 'drums' && x.param === 'gain'), false, '短切不能生成逐轨基线');
  assert.equal(short.automations.find((x) => x.deck === 'b' && x.param === 'gain').stem, '*');
  assert.equal(short.events.some((e) => e.kind === 'stop' && e.deck === 'a' && e.at === 2), true, '短切保留 recipe 原 stop');

  // 90 BPM 的 6 小节 = 16s：时长过 12s，必须铺长交换。
  const six = compiled(6, 16);
  const sixB = six.automations.find((x) => x.deck === 'b' && x.stem === 'drums' && x.param === 'gain');
  assert.ok(sixB, '90BPM/6 小节有逐轨基线');
  assert.ok(interpolatePoints(sixB.points, 0.8) <= 0.08, '90BPM/6 小节 B 早段只允许极低电平');
  assert.ok(sixB.points.some((p) => p.t > 1 && p.v > 0.005), '90BPM/6 小节 B 后段微抬');

  // 174 BPM 的 8 小节只有 11s：靠 bars>=8 也必须铺长交换。
  const eight = compiled(8, 11.03);
  const eightB = eight.automations.find((x) => x.deck === 'b' && x.stem === 'drums' && x.param === 'gain');
  assert.ok(eightB, '174BPM/8 小节有逐轨基线');
  assert.ok(interpolatePoints(eightB.points, 0.5) <= 0.12, '174BPM/8 小节 B 早段仍接近 0');
  assert.ok(eightB.points.some((p) => p.t > 1 && p.v > 0.005), '174BPM/8 小节 B 后段微抬');
});

test('真实人声边界：A 6s 收声、B 2s 首句 → B 等 A 退净后才抬', () => {
  const compiled = compilePlan(
    makePlan({
      durationSec: 15,
      bars: 6,
      aVocalEndSec: 6,
      bVocalStartSec: 2,
      automations: [
        { deck: 'a', stem: '*', param: 'gain', points: [{ t: 0, v: 1 }, { t: 15, v: 1 }] },
        { deck: 'b', stem: '*', param: 'gain', points: [{ t: 0, v: 0 }, { t: 15, v: 1 }] },
      ],
    }),
  );
  const b = compiled.automations.find((x) => x.deck === 'b' && x.stem === 'vocals' && x.param === 'gain');
  const a = compiled.automations.find((x) => x.deck === 'a' && x.stem === 'vocals' && x.param === 'gain');
  assert.ok(interpolatePoints(b.points, 6.1) <= 0.001, 'B 人声在 A 退净前保持静音');
  assert.ok(Math.abs(interpolatePoints(b.points, 6.2) - 0.12) < 0.01, 'A 退净后 B 只留 12%');
  assert.ok(interpolatePoints(b.points, 6.55) <= 0.15, 'B 保持 12% 到抬升点');
  assert.ok(interpolatePoints(b.points, 7.1) >= 0.99, 'B 用 0.55s 抬满');
  assert.equal(interpolatePoints(a.points, 6.2), 0, 'A 人声在 6.2s 后收掉');
});

test('真实人声边界：A 无 vocal → B 可从 2s 进；B 无 vocal → B 人声全程 0', () => {
  const noA = compilePlan(
    makePlan({
      durationSec: 15,
      bars: 6,
      aVocalEndSec: 0,
      bVocalStartSec: 2,
      automations: [
        { deck: 'a', stem: '*', param: 'gain', points: [{ t: 0, v: 1 }, { t: 15, v: 1 }] },
        { deck: 'b', stem: '*', param: 'gain', points: [{ t: 0, v: 0 }, { t: 15, v: 1 }] },
      ],
    }),
  );
  const noAB = noA.automations.find((x) => x.deck === 'b' && x.stem === 'vocals' && x.param === 'gain');
  assert.ok(interpolatePoints(noAB.points, 1.9) <= 0.001, 'B 首句前保持静音');
  assert.ok(Math.abs(interpolatePoints(noAB.points, 2.1) - 0.12) < 0.01, 'B 首句只留 12%');
  assert.ok(interpolatePoints(noAB.points, 2.35) <= 0.15, 'B 保持 12% 到抬升点');
  assert.ok(interpolatePoints(noAB.points, 2.9) >= 0.99, 'B 用 0.55s 抬满');
  assert.ok(interpolatePoints(noAB.points, 15) >= 0.99, 'B 人声终点保持满');

  const noB = compilePlan(
    makePlan({
      durationSec: 15,
      bars: 6,
      aVocalEndSec: 6,
      bVocalStartSec: Number.POSITIVE_INFINITY,
      automations: [
        { deck: 'a', stem: '*', param: 'gain', points: [{ t: 0, v: 1 }, { t: 15, v: 1 }] },
        { deck: 'b', stem: '*', param: 'gain', points: [{ t: 0, v: 0 }, { t: 15, v: 1 }] },
      ],
    }),
  );
  const noBB = noB.automations.find((x) => x.deck === 'b' && x.stem === 'vocals' && x.param === 'gain');
  assert.ok(noBB.points.every((p) => p.v <= 0.001), 'B 无人声时 vocals 必须保持 0');
});

test('B 高频让位：60% 前只压 16k 以上空气，90% 已全开并保持', () => {
  const compiled = compilePlan(
    makePlan({
      durationSec: 20,
      // recipe 想在开头就把 B 的镲片/空气全开：编译期必须压到 60% 以后。
      automations: [
        { deck: 'b', stem: 'drums', param: 'lp', points: [{ t: 0, v: 20000 }, { t: 4, v: 20000 }] },
      ],
    }),
  );
  for (const stem of ['drums', 'bass', 'other', 'vocals', 'guitar', 'piano']) {
    const lp = compiled.automations.find((x) => x.deck === 'b' && x.stem === stem && x.param === 'lp');
    assert.ok(lp, `B ${stem} 有 lp 让位曲线`);
    assert.ok(interpolatePoints(lp.points, 10) <= 16001, `B ${stem} 50% 只压空气`);
    assert.ok(interpolatePoints(lp.points, 12) <= 16001, `B ${stem} 60% 只压空气`);
    assert.ok(interpolatePoints(lp.points, 16) > 17000, `B ${stem} 80% 已打开大半`);
    assert.ok(interpolatePoints(lp.points, 20) >= 19999, `B ${stem} 窗口末全开`);
  }
});

test('B 高频让位：recipe 更暗时保持更暗，不被统一抬到 16k', () => {
  const compiled = compilePlan(
    makePlan({
      durationSec: 20,
      automations: [
        { deck: 'b', stem: 'bass', param: 'lp', points: [{ t: 0, v: 360 }, { t: 4, v: 20000 }] },
      ],
    }),
  );
  const lp = compiled.automations.find((x) => x.deck === 'b' && x.stem === 'bass' && x.param === 'lp');
  assert.ok(lp);
  assert.equal(interpolatePoints(lp.points, 10), 360);
  assert.ok(interpolatePoints(lp.points, 20) >= 19999);
});


test('长计划：A 的 lp/hp 整段保持全开', () => {
  const compiled = compilePlan(
    makePlan({
      durationSec: 12,
      automations: [
        { deck: 'a', stem: '*', param: 'lp', points: [{ t: 0, v: 20000 }, { t: 3, v: 800 }] },
        { deck: 'a', stem: 'guitar', param: 'hp', points: [{ t: 0, v: 20 }, { t: 4, v: 1200 }] },
      ],
    }),
  );
  const lp = compiled.automations.find((x) => x.deck === 'a' && x.stem === 'guitar' && x.param === 'lp')
    ?? compiled.automations.find((x) => x.deck === 'a' && x.stem === '*' && x.param === 'lp');
  const hp = compiled.automations.find((x) => x.deck === 'a' && x.stem === 'guitar' && x.param === 'hp');
  assert.ok(lp && hp);
  assert.ok(interpolatePoints(lp.points, 7) >= 19999, 'A 高频全开');
  assert.ok(interpolatePoints(lp.points, 11.9) >= 19999, '窗口末 A 仍全开');
  assert.ok(interpolatePoints(hp.points, 7) <= 21, 'A 低频全开');
  assert.ok(interpolatePoints(hp.points, 11.9) <= 21, '窗口末 A 仍全开');
});

test('自适应空气感：airDb 写 B 高架，结束回 0', () => {
  const compiled = compilePlan(
    makePlan({
      durationSec: 12,
      adaptive: {
        prototype: 'drop-lift', confidence: 0.7,
        enterScale: 1, exitScale: 1, betaAdd: 0, wetAdd: 0, airDb: 3, widthAdd: 0,
        weights: {},
      },
    }),
  );
  const air = compiled.automations.find((x) => x.deck === 'b' && x.param === 'air');
  assert.ok(air, 'air automation exists');
  assert.ok(interpolatePoints(air.points, 0.05) <= 0.1, '开头不抬空气');
  assert.ok(interpolatePoints(air.points, 7.44) >= 2.9, '中后段抬到 airDb');
  assert.ok(interpolatePoints(air.points, 11.9) <= 0.2, '结束回 0');
});

test('A 出曲高通：只在 aExit 之后抬升，前段保持 20Hz', () => {
  const compiled = compilePlan(
    makePlan({
      durationSec: 12,
      stemTiming: {
        drums: { enterPct: 0.08, aExitPct: 0.8, endPct: 0.98, weight: 0.9, beta: 1, aExitHp: 120 },
      },
    }),
  );
  const hp = compiled.automations.find((x) => x.deck === 'a' && x.stem === 'drums' && x.param === 'hp');
  assert.ok(hp);
  assert.ok(interpolatePoints(hp.points, 6) <= 21, 'A 前段仍全频');
  assert.ok(interpolatePoints(hp.points, 11.9) >= 110, 'A 退出段抬到 aExitHp');
});

test('开发者台 lab 覆盖：A 保持/B 进场/高频起点/混响倍率都进入编译计划', () => {
  const compiled = compilePlan(
    makePlan({
      durationSec: 12,
      lab: {
        aHoldPct: 0.7,
        aGonePct: 0.95,
        bEntryLevel: 0.25,
        bFullPct: 0.9,
        highLiftStartPct: 0.7,
        reverbScale: 2,
        curve: 'exp',
      },
      automations: [
        { deck: 'a', stem: 'reverb', param: 'reverb', points: [{ t: 0, v: 0.1 }, { t: 6, v: 0.2 }] },
      ],
    }),
  );
  const drumsA = compiled.automations.find((x) => x.deck === 'a' && x.stem === 'drums' && x.param === 'gain');
  const drumsB = compiled.automations.find((x) => x.deck === 'b' && x.stem === 'drums' && x.param === 'gain');
  const lpB = compiled.automations.find((x) => x.deck === 'b' && x.stem === 'drums' && x.param === 'lp');
  const rev = compiled.automations.find((x) => x.deck === 'a' && x.stem === 'reverb' && x.param === 'reverb');
  assert.ok(drumsA && drumsB && lpB && rev);
  assert.ok(interpolatePoints(drumsA.points, 4.8) >= 0.999, 'A 40% 前仍满');
  assert.strictEqual(drumsA.points[1].curve, 'exp', '主交换曲线按开发者台设置');
  { const v = interpolatePoints(drumsA.points, 12); assert.ok(v <= 0.02, `A 在末点收完 actual=${v}`); }
  assert.ok(interpolatePoints(drumsB.points, 0.5) <= 0.12, 'B 0.5s 仍接近 0');
  assert.ok(interpolatePoints(drumsB.points, 11.3) >= 0.24, 'B 在交换点达到手调电平');
  assert.ok(interpolatePoints(lpB.points, 7.2) <= 16001, '高频 70% 前只压空气');
  assert.ok(interpolatePoints(lpB.points, 11.99) >= 19000, '高频到结束才全开');
  assert.ok(Math.abs(interpolatePoints(rev.points, 6) - 0.56) < 0.001, '混响按 2× 且在最终总线再 +40% 提量');
});


test('BPM 回速：V3 用 5s，标准用 2.4s，速率相同不拖尾', () => {
  const { rateReleaseMs } = transitionMath;
  assert.equal(rateReleaseMs(0.68, 1, true), 5000);
  assert.equal(rateReleaseMs(0.68, 1, false), 2400);
  assert.equal(rateReleaseMs(1, 1, true), 2400);
});

test('开发者台混响倍率：干手法也会补出可听的 B 侧送出', () => {
  const compiled = compilePlan(makePlan({ durationSec: 12, lab: { reverbScale: 2 } }));
  const reverbs = compiled.automations.filter((x) => x.param === 'reverb');
  assert.equal(reverbs.length, 5);
  assert.ok(reverbs.every((x) => x.deck === 'b' && x.stem !== 'bass'));
  assert.ok(reverbs[0].points.some((p) => p.v > 0.1));
});

test('12 轨手动覆盖：入场时间/电平/淡变/HP/LP/PAN/ECHO/REVERB 逐轨生效', () => {
  const compiled = compilePlan(
    makePlan({
      durationSec: 12,
      lab: {
        lanes: {
          a: { drums: { enterPct: 0.75, level: 0.9, fadePct: 0.15, hp: 120, lp: 8000, pan: -0.4, echo: 0.2, reverb: 0.3 } },
          b: { vocals: { enterPct: 0.5, level: 0.5, fadePct: 0.3 } },
        },
      },
    }),
  );
  const aGain = compiled.automations.find((x) => x.deck === 'a' && x.stem === 'drums' && x.param === 'gain');
  const aHp = compiled.automations.find((x) => x.deck === 'a' && x.stem === 'drums' && x.param === 'hp');
  const aPan = compiled.automations.find((x) => x.deck === 'a' && x.stem === 'drums' && x.param === 'pan');
  const bVoc = compiled.automations.find((x) => x.deck === 'b' && x.stem === 'vocals' && x.param === 'gain');
  assert.ok(aGain && aHp && aPan && bVoc);
  assert.ok(Math.abs(interpolatePoints(aGain.points, 8.4) - 0.9) < 0.01, 'A 75% 前保持 90%');
  assert.ok(interpolatePoints(aGain.points, 10.8) <= 0.01, 'A 90% 收完');
  assert.equal(aHp.points[0].v, 120);
  assert.equal(aPan.points[0].v, -0.4);
  assert.ok(interpolatePoints(bVoc.points, 5.9) <= 0.01, 'B 50% 才进');
  assert.ok(interpolatePoints(bVoc.points, 9.6) >= 0.99, 'B 80% 接管到 1');
});

test('V3 尾段补偿：aUnfade 抬 A 六轨 gain，不碰 B', () => {
  const compiled = compilePlan(
    makePlan({
      durationSec: 10,
      bars: 4,
      automations: [{ deck: 'a', stem: '*', param: 'gain', points: [{ t: 0, v: 1 }, { t: 10, v: 1 }] }],
      aUnfade: [{ ms: 5000, liftDb: 6 }],
    }),
  );
  const aGain = compiled.automations.find((x) => x.deck === 'a' && x.param === 'gain');
  assert.ok(aGain);
  assert.ok(interpolatePoints(aGain.points, 0) < 1.01);
  assert.ok(Math.abs(interpolatePoints(aGain.points, 5) - 1.995) < 0.02, '5s 抬 6dB');
  assert.ok(compiled.automations.filter((x) => x.deck === 'b' && x.param === 'gain').every((x) => x.points.every((p) => p.v <= 1.001)));
});

test('母带强渐隐：A 保持到窗口末、尾段 aUnfade 抬回到正常，B 在渐隐段内接管', () => {
  const compiled = compilePlan(
    makePlan({
      durationSec: 15,
      bars: 8,
      tailHandoffStartSec: 11,
      aUnfade: [
        { ms: 11_000, liftDb: 0 },
        { ms: 12_500, liftDb: 6 },
        { ms: 14_000, liftDb: 12 },
        { ms: 15_000, liftDb: 15 },
      ],
      automations: [{ deck: 'a', stem: '*', param: 'gain', points: [{ t: 0, v: 1 }, { t: 15, v: 1 }] }],
    }),
  );
  const aDrums = compiled.automations.find((x) => x.deck === 'a' && x.stem === 'drums' && x.param === 'gain');
  const bDrums = compiled.automations.find((x) => x.deck === 'b' && x.stem === 'drums' && x.param === 'gain');
  assert.ok(aDrums && bDrums);
  assert.ok(interpolatePoints(aDrums.points, 10.5) >= 0.99, 'A 在渐隐前保持满');
  assert.ok(interpolatePoints(bDrums.points, 0.35) <= 0.01, 'B 早段仍接近静音');
  assert.ok(interpolatePoints(bDrums.points, 13) > 0.1, 'B 在渐隐段开始接管');
  assert.ok(interpolatePoints(bDrums.points, 14.9) >= 0.99, 'B 到窗口末满');
  assert.ok(interpolatePoints(aDrums.points, 14.9) <= 0.75, 'A 在最后 0.8s 让位');
});


test('母带强渐隐：剔除段不参与过渡窗口，终点停在 fadeStart 之前', () => {
  const { resolveV3LongEnd } = tail;
  const base = {
    trackEndFileMs: 190_380,
    audibleEndFileMs: 188_467,
    currentFileMs: 169_000,
  };
  const trimmed = resolveV3LongEnd({
    ...base,
    tail: { fadeStartMs: 184_100, fadeEndMs: 187_900, dropDb: 17.2 },
  });
  assert.equal(trimmed.trimmed, true);
  assert.equal(trimmed.endFileMs, 183_980, '窗口终点 = fadeStart-120ms');
  assert.ok(trimmed.endFileMs < 184_100, '渐变开始点不进入窗口');
  assert.ok(trimmed.endFileMs < 187_900, '渐变结束点不进入窗口');

  const noTail = resolveV3LongEnd({ ...base, tail: null });
  assert.equal(noTail.trimmed, false);
  assert.equal(noTail.endFileMs, 188_467);
});

test('整倍/整半 BPM 不折成 0.5×，移调补偿保持在 1 个半音内', () => {
  const { planTempoPolicy } = loadModules({ tempo: 'src/core/automix/tempoPolicy.ts' }).tempo;
  const { sixTrackPitchShift } = loadModules({ pitch: 'src/audio/v3/pitchWorklet.ts' }).pitch;
  const oct = planTempoPolicy(64, 128);
  assert.equal(oct.mode, 'octave');
  assert.ok(Math.abs(oct.bRate - 1) <= 0.045, `bRate=${oct.bRate}`);
  assert.ok(Math.abs(sixTrackPitchShift(0, oct.bRate)) <= 0.78);
});

test('六轨 pitch：1 半音视为检测误差、三全音不移调，只保留 tempo 补偿', () => {
  const { sixTrackPitchShift, PITCH_KEY_DEADBAND, PITCH_KEY_TRITONE } = loadModules({
    pitch: 'src/audio/v3/pitchWorklet.ts',
  }).pitch;
  assert.equal(PITCH_KEY_DEADBAND, 1);
  assert.equal(PITCH_KEY_TRITONE, 6);
  assert.equal(sixTrackPitchShift(-1, 1), 0);
  assert.equal(sixTrackPitchShift(1, 1), 0);
  assert.equal(sixTrackPitchShift(-6, 1), 0);
  assert.equal(sixTrackPitchShift(6, 1), 0);
  assert.equal(sixTrackPitchShift(-3, 0.5), 12, '调性照旧贴，但速率补偿仍要保住');
});

test('六轨 pitch：调性差 + tempoRate 移调补偿，并在 ±12 半音封顶', () => {
  const { sixTrackPitchShift } = loadModules({ pitch: 'src/audio/v3/pitchWorklet.ts' }).pitch;
  assert.equal(sixTrackPitchShift(-3, 1), 3);
  assert.equal(sixTrackPitchShift(0, 0.5), 12);
  assert.equal(sixTrackPitchShift(0, 2), -12);
  assert.equal(sixTrackPitchShift(-3, 0.5), 12);
  assert.equal(sixTrackPitchShift(-3, 1, true), 3);
  assert.ok(Math.abs(sixTrackPitchShift(-3, 0.991) - 3.1565) < 0.001, '小数速率补 0.1565 半音');
});

test('母带匹配：用 B 的前 4 秒 introDb，而不是整首平均', () => {
  const { sixTrackMatchDb } = loadModules({ features: 'src/audio/v3/stemFeatures.ts' }).features;
  const make = (rms, intro) => Object.fromEntries(
    ['drums', 'bass', 'other', 'vocals', 'guitar', 'piano'].map((stem) => [stem, {
      rmsDb: rms, introDb: intro, low: 0.33, mid: 0.33, high: 0.34, centroid: 1000,
    }]),
  );
  assert.equal(sixTrackMatchDb(make(-14, -14), make(-10, -30)), 15);
  assert.equal(sixTrackMatchDb(make(-14, -14), make(-10, -14)), 0);
  assert.equal(sixTrackMatchDb(make(-20, -20), make(-10, -10)), -10);
  assert.equal(sixTrackMatchDb(make(-20, -14), make(-10, -14)), 0, '默认用 A 的 introDb');
  assert.equal(sixTrackMatchDb(make(-20, -14), make(-10, -14), 'rmsDb'), -6, '可显式用整首 RMS');
});

test('自适应 enter/exit 倍率真的改变编译时间线', () => {
  const timing = {
    drums: { enterPct: 0.2, aExitPct: 0.6, endPct: 0.85, weight: 0.8, beta: 1.2 },
  };
  const make = (exitScale) => plan.compilePlan(makePlan({
    durationSec: 20,
    bars: 8,
    stemTiming: timing,
    adaptive: {
      prototype: 'continuous', confidence: 1,
      enterScale: 1, exitScale, betaAdd: 0, wetAdd: 0, airDb: 0, widthAdd: 0,
      stemBias: {}, weights: {},
    },
  }));
  const firstDrop = (compiled) => {
    const auto = compiled.automations.find((x) => x.deck === 'a' && x.stem === 'drums' && x.param === 'gain');
    assert.ok(auto, 'A drums gain 必须存在');
    const point = auto.points.find((p) => p.v < 0.99);
    assert.ok(point, 'A drums 必须有退出点');
    return point.t;
  };
  const fast = firstDrop(make(0.7));
  const slow = firstDrop(make(1.15));
  assert.ok(slow > fast + 2, `exitScale 应改变 A drums 退出时间：fast=${fast}, slow=${slow}`);
});

test('开发台混响倍率在真实长计划上不被交换包络覆盖', () => {
  const compiled = compilePlan(makePlan({
    durationSec: 12,
    stemTiming: { drums: { enterPct: 0.1, endPct: 0.8, weight: 0.8 } },
    lab: { reverbScale: 2 },
    automations: [
      { deck: 'a', stem: 'drums', param: 'reverb', points: [{ t: 0, v: 0.2 }, { t: 12, v: 0.2 }] },
    ],
  }));
  const rev = compiled.automations.find((x) => x.deck === 'a' && x.stem === 'drums' && x.param === 'reverb');
  assert.ok(rev, 'A drums reverb 必须存在');
  assert.ok(Math.abs(interpolatePoints(rev.points, 6) - 0.56) < 0.001, 'recipe 0.2 × reverbLift 1.4 × lab 2 = 0.56');
});

test('自适应 wetAdd 在交换包络之后仍加到 B 混响', () => {
  const compiled = compilePlan(makePlan({
    durationSec: 12,
    stemTiming: { drums: { enterPct: 0.1, endPct: 0.8, weight: 0.8 } },
    adaptive: {
      prototype: 'continuous', confidence: 1,
      enterScale: 1, exitScale: 1, betaAdd: 0, wetAdd: 0.3, airDb: 0, widthAdd: 0,
      stemBias: {}, weights: {},
    },
  }));
  const rev = compiled.automations.find((x) => x.deck === 'b' && x.stem === 'drums' && x.param === 'reverb');
  assert.ok(rev, 'B drums reverb 必须存在');
  assert.ok(interpolatePoints(rev.points, 4.8) > 0.1, `wetAdd 应进入 B 混响，实测 ${interpolatePoints(rev.points, 4.8)}`);
});
