// 浮光手迹（inkflight）：分镜序列契约、示例曲覆盖、新线条几何/绘制、线条引导运镜、设置与插件元数据。
// 运行：node --test web/tests/inkflightLines.test.cjs
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { installDom, createTsLoader } = require('./helpers/pluginTestKit.cjs');

const repoRoot = path.resolve(__dirname, '..', '..');
const NEW_LINES = ['coil', 'guide', 'braid', 'weave', 'dotted', 'brush', 'bookmark', 'bolt', 'frame'];

function layoutOf(n) {
  const letters = Array.from({ length: n }, (_, i) => ({
    x: (i - (n - 1) / 2) * 120, y: 0, z: 0, size: 150, width: .9,
    beat: null, font: '', kind: 'pen', angle: 0, hero: true, accent: false, order: i, px: 200, images: [],
  }));
  const left = letters[0].x - 70, right = letters[n - 1].x + 70;
  return {
    letters, upper: { x: 0, y: 0, z: 0 },
    main: { x: 0, y: 0, z: 0, left, right, top: -80, bottom: 80, width: right - left },
    left, right, top: -100, bottom: 100,
  };
}

function cueOf(shot, n, start = 0, end = 1000, focus = 0) {
  const step = (end - start) / (n + 1);
  const beats = Array.from({ length: n }, (_, i) => ({
    text: '字', space: false, joined: false,
    at: start + i * step, end: start + (i + 1) * step,
  }));
  return { start, end, beats, focus, shot, turn: .37, final: false, paper: !!shot.paper, index: 2 };
}

// 记录式 2D 上下文：任何 NaN/Infinity 参数都会当场抛错，方法调用被计数。
function fakeCtx() {
  const stat = { draw: 0, stroke: 0, fill: 0, arc: 0, save: 0, restore: 0 };
  const props = {};
  const check = (name, args) => {
    for (const value of args) {
      if (typeof value === 'number' && !Number.isFinite(value)) throw new Error(`${name} got non-finite ${value}`);
    }
    stat.draw++;
    if (name in stat) stat[name]++;
  };
  const ctx = new Proxy({}, {
    get(_target, key) {
      if (typeof key !== 'string') return undefined;
      if (key in props) return props[key];
      if (key === 'createLinearGradient' || key === 'createRadialGradient') return () => ({ addColorStop() {} });
      return (...args) => check(key, args);
    },
    set(_target, key, value) {
      if (typeof value === 'number' && !Number.isFinite(value)) throw new Error(`set ${String(key)} = ${value}`);
      props[key] = value;
      return true;
    },
  });
  return { ctx, stat };
}

const fakeLens = {
  x: 0, y: 0, z: 0, roll: 0, yaw: 0, pitch: 0,
  project: (x, y, z) => ({ x: x * .5 + 640, y: y * .5 + 360, z, scale: .6 }),
};

test('分镜序列：40 镜、开场与收尾不动、新线条全部排进示例曲可见槽位', () => {
  const { sequence, LINES, MOVES, LAYOUTS, DECORATIONS } = createTsLoader().load('web/src/ui/inkflight/shots.ts');
  assert.equal(sequence.length, 40);
  assert.deepEqual({ ...sequence[0] }, {
    move: 'pull', layout: 'duo', top: 'pen', main: 'song', line: 'loop', prop: 'rings',
    bank: -24, near: 1.55, far: .88, paper: false, accent: false, release: false,
  }, '第 0 镜保持 intro 可用的开场镜头');
  const last = sequence.at(-1);
  assert.equal(last.move, 'arc');
  assert.equal(last.line, 'split');
  assert.equal(last.release, true, '末镜保留放散收尾');
  assert.equal(last.paper, false, '末镜收在暗夜');
  for (let i = 0; i < sequence.length; i++) {
    const s = sequence[i];
    assert.ok(MOVES.includes(s.move), `move ${s.move}`);
    assert.ok(LAYOUTS.includes(s.layout), `layout ${s.layout}`);
    assert.ok(LINES.includes(s.line), `line ${s.line}`);
    assert.ok(DECORATIONS.includes(s.prop), `prop ${s.prop}`);
    assert.ok(['pen', 'brush', 'song', 'sans'].includes(s.top) && ['pen', 'brush', 'song', 'sans'].includes(s.main));
    assert.ok(Number.isFinite(s.bank) && Math.abs(s.bank) <= 60);
    assert.ok(s.near > .7 && s.near < 1.7 && s.far > .7 && s.far < 1.7);
    if (i > 0) assert.notEqual(s.move, 'pull', '只有开场镜用 pull（会跳过首字入场）');
  }
  // 相邻镜头不重复线条/运镜/饰物（layout 只允许经典镜头 36→37 原有的 stack 相接）。
  for (let i = 1; i < sequence.length; i++) {
    assert.notEqual(sequence[i].line, sequence[i - 1].line, `相邻同线条 @${i}`);
    assert.notEqual(sequence[i].move, sequence[i - 1].move, `相邻同运镜 @${i}`);
    assert.notEqual(sequence[i].prop, sequence[i - 1].prop, `相邻同饰物 @${i}`);
  }
  // 9 条新线条全部出现，且都排在示例曲会播到的 0..16 镜里。
  for (const line of NEW_LINES) {
    assert.ok(sequence.some((s) => s.line === line), `${line} 出现在序列中`);
    assert.ok(sequence.slice(0, 17).some((s) => s.line === line), `${line} 排进前 17 镜`);
  }
  // 纸白成块但不拖太长（≤4 连）。
  let run = 0;
  for (const s of sequence) {
    run = s.paper ? run + 1 : 0;
    assert.ok(run <= 4, '纸白连续镜头不超过 4 个');
  }
});

test('示例曲 v2：18 个镜头，槽位 [0..16, 39]，9 条新线条全覆盖', () => {
  const loader = createTsLoader();
  const { sample } = loader.load('web/src/ui/inkflight/demo.ts');
  const { scoreInkflight } = loader.load('web/src/ui/inkflight/score.ts');
  const { sequence } = loader.load('web/src/ui/inkflight/shots.ts');
  const song = sample();
  assert.equal(song.durationMs, 22030);
  const cues = scoreInkflight(song);
  assert.equal(cues.length, 18);
  const slots = cues.map((c) => sequence.indexOf(c.shot));
  assert.deepEqual(slots, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 39]);
  const texts = cues.map((c) => c.beats.map((b) => b.text).join(''));
  assert.equal(texts[6], '越过这座城市，', '长句在逗号处拆成两镜');
  assert.equal(texts[7], '穿过云层');
  assert.equal(texts[11], '把一束微光，');
  assert.equal(texts[12], '藏进梦里');
  assert.equal(texts[16], '我们穿过夜色，');
  assert.equal(texts[17], '奔向那束光');
  assert.equal(cues.at(-1).final, true, '收尾长句触发 final 替换');
  assert.equal(cues.at(-1).shot.line, 'split');
  // 前 17 镜里 9 条新线条全部露脸。
  const seen = new Set(cues.map((c) => c.shot.line));
  for (const line of NEW_LINES) assert.ok(seen.has(line), `示例曲可见 ${line}`);
  // 每镜时间连续且单调。
  for (let i = 0; i < cues.length; i++) {
    assert.ok(cues[i].end > cues[i].start);
    if (i) assert.equal(cues[i].start, cues[i - 1].end);
  }
});

test('route()：每条线在 1/2/5/6 字布局上都能给出有限、单调的几何，none 为空', () => {
  const loader = createTsLoader();
  const { sequence, LINES } = loader.load('web/src/ui/inkflight/shots.ts');
  const { route } = loader.load('web/src/ui/inkflight/thread.ts');
  const seen = new Set();
  for (const shot of sequence) {
    seen.add(shot.line);
    for (const n of [1, 2, 5, 6]) {
      for (const focus of [0, Math.min(2, n - 1)]) {
        const cue = cueOf(shot, n, 4000, 5200, focus);
        const layout = layoutOf(n);
        const path = route(cue, layout, 1280);
        if (shot.line === 'none') {
          assert.equal(path.length, 0, 'none 不产生线');
          continue;
        }
        assert.ok(path.length >= 1, `${shot.line} n=${n} 至少一股`);
        for (const strand of path) {
          assert.ok(strand.points.length > 1, `${shot.line} 有点`);
          assert.ok(strand.total > 0, `${shot.line} 弧长 > 0`);
          let prev = -1;
          for (let i = 0; i < strand.points.length; i++) {
            const p = strand.points[i];
            assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z), `${shot.line} 点有限`);
            assert.ok(strand.length[i] >= prev, `${shot.line} 弧长单调`);
            prev = strand.length[i];
          }
          assert.ok(Math.abs(strand.length.at(-1) - strand.total) < 1e-6);
        }
        const again = route(cue, { ...layout }, 1280);
        assert.deepEqual(again.map((s) => s.total), path.map((s) => s.total), `${shot.line} 纯函数`);
      }
    }
  }
  // 全部声明过的线条都至少在序列里出现一次（除 none 外都是视觉线条）。
  for (const line of LINES) assert.ok(seen.has(line), `序列覆盖 ${line}`);
});

test('threadClock / threadHead：循环与书签整句扫过线头，织线逐拍推进，静止模式画满', () => {
  const loader = createTsLoader();
  const { sequence } = loader.load('web/src/ui/inkflight/shots.ts');
  const { route, threadClock, threadHead } = loader.load('web/src/ui/inkflight/thread.ts');
  const { defaults } = loader.load('web/src/ui/inkflight/settings.ts');
  const byLine = (line) => sequence.find((s) => s.line === line);
  // loop 属于整句扫过型：draw 恒为 1，head 从 0 走到 1。
  const loop = cueOf(byLine('loop'), 4, 1000, 2000, 1);
  const loopPath = route(loop, layoutOf(4), 1280);
  assert.equal(threadClock(loop, 1100, defaults, false).draw, 1);
  const h0 = threadClock(loop, 1000, defaults, false).head;
  const h1 = threadClock(loop, 2000, defaults, false).head;
  assert.ok(h0 < .01 && h1 > .99, 'loop 线头整句走完');
  const start = threadHead(loopPath, 0), end = threadHead(loopPath, 1);
  assert.ok(start && end && Number.isFinite(start.x) && Number.isFinite(end.x));
  // bookmark 也属于整句扫过型（书签从字下垂落）。
  const bookmark = cueOf(byLine('bookmark'), 5, 1000, 2000, 2);
  const bClock = threadClock(bookmark, 1500, defaults, false);
  assert.equal(bClock.draw, 1);
  assert.ok(bClock.head > .25 && bClock.head < .75);
  // weave 逐拍推进：随 ms 单调不减；静止(quiet)时画满。
  const weaveShot = byLine('weave');
  const weave = cueOf(weaveShot, 6, 1000, 2200, 2);
  const weavePath = route(weave, layoutOf(6), 1280);
  let prev = -1;
  for (const ms of [900, 1050, 1200, 1400, 1700, 2100, 2300]) {
    const d = threadClock(weave, ms, defaults, false).draw;
    assert.ok(d >= prev - 1e-9, `weave draw 单调 @${ms}`);
    assert.ok(d >= 0 && d <= 1);
    prev = d;
  }
  assert.ok(threadClock(weave, 2300, defaults, false).draw > .95, 'weave 收尾画完');
  assert.equal(threadClock(weave, 1300, defaults, true).draw, 1, 'quiet 画满');
  assert.ok(weavePath[0].total > 0);
  // split 的线头是两股质心：在整段中间附近。
  const split = cueOf(byLine('split'), 4, 0, 1000, 2);
  const splitHead = threadHead(route(split, layoutOf(4), 1280), .5);
  assert.ok(Number.isFinite(splitHead.x) && Number.isFinite(splitHead.y));
});

test('drawThread：新线条在假画布上跑通前后两遍，不产生 NaN；书签只在背层、飞白只在前面', () => {
  const loader = createTsLoader();
  const { sequence } = loader.load('web/src/ui/inkflight/shots.ts');
  const { route, drawThread } = loader.load('web/src/ui/inkflight/thread.ts');
  const { defaults } = loader.load('web/src/ui/inkflight/settings.ts');
  const { accents } = loader.load('web/src/ui/inkflight/ornaments.ts');
  for (const line of NEW_LINES) {
    const shot = sequence.find((s) => s.line === line);
    for (const n of [1, 5]) {
      for (const [paper, front] of [[false, false], [false, true], [true, false], [true, true]]) {
        const cue = cueOf(shot, n, 1000, 2000, Math.min(2, n - 1));
        const path = route(cue, layoutOf(n), 1280);
        const { ctx, stat } = fakeCtx();
        const options = { ...defaults, thread: 1, objects: 1, stroke: 100, drawTime: 100 };
        drawThread(ctx, path, fakeLens, cue, options, 1600, paper, 1, false, front);
        drawThread(ctx, path, fakeLens, cue, options, 1100, paper, 1, true, front);
        assert.ok(stat.save === stat.restore, `${line} save/restore 配对`);
        const paint = stat.stroke + stat.fill + stat.arc;
        if (line === 'bookmark') {
          assert.ok(front ? paint === 0 : paint > 0, '书签只在背层绘制');
        } else if (line === 'brush') {
          assert.ok(front ? paint > 0 : paint === 0, '飞白只在前面绘制');
        } else {
          assert.ok(paint > 0, `${line} 有绘制`);
        }
      }
    }
    // 新线条自带整句主线，不再叠加 accents 手绘下划线；经典 loop 仍会画。
    const cue = cueOf(shot, 5, 1000, 2000, 2);
    const { ctx, stat } = fakeCtx();
    accents(ctx, fakeLens, layoutOf(5), cue, true, 1, .8);
    assert.equal(stat.stroke + stat.fill, 0, `${line} 不再画 accents 下划线`);
  }
  const loopShot = sequence.find((s) => s.line === 'loop');
  const { ctx, stat } = fakeCtx();
  accents(ctx, fakeLens, layoutOf(5), cueOf(loopShot, 5, 1000, 2000, 2), true, 1, .8);
  assert.ok(stat.stroke + stat.fill > 0, '经典 loop 的 accents 下划线保留');
});

// 真实排版需要 canvas measureText；这里用与真实 Layout 同结构的近似布局，
// route()/guideForCue() 只读这些锚点，足够覆盖几何与引导逻辑。
function fakeLayoutFor(cue) {
  const beats = cue.beats;
  const n = Math.max(1, beats.length);
  const size = 150;
  const letters = Array.from({ length: n }, (_, i) => ({
    x: (i - (n - 1) / 2) * size * 1.05, y: 0, z: 0, size, width: .95,
    beat: beats[i], font: '', kind: 'pen', angle: 0, hero: i >= cue.focus, accent: false, order: i, px: 200, images: [],
  }));
  const left = letters[0].x - size * .5, right = letters[n - 1].x + size * .5;
  return {
    letters, upper: { x: 0, y: 0, z: 0 },
    main: { x: 0, y: 0, z: 0, left, right, top: -size * .5, bottom: size * .5, width: right - left },
    left, right, top: -size * .55, bottom: size * .55,
  };
}

test('线条引导运镜：guideForCue 有界、线头在画外时权重为 0；blendGuides 端点吻合', () => {
  {
    const loader = createTsLoader();
    const { sample } = loader.load('web/src/ui/inkflight/demo.ts');
    const { sequence } = loader.load('web/src/ui/inkflight/shots.ts');
    const { scoreInkflight } = loader.load('web/src/ui/inkflight/score.ts');
    const { route } = loader.load('web/src/ui/inkflight/thread.ts');
    const { defaults } = loader.load('web/src/ui/inkflight/settings.ts');
    const { guideForCue, blendGuides } = loader.load('web/src/ui/inkflight/guide.ts');
    const song = sample();
    const cues = scoreInkflight(song);
    const o = defaults;
    const W = 1280 / .72, H = 720 / .72;
    const geometry = (cue) => {
      const layout = fakeLayoutFor(cue);
      return { layout, thread: route(cue, layout, W) };
    };
    for (const cue of cues) {
      const geo = geometry(cue);
      for (const ms of [cue.start - 500, cue.start, cue.start + (cue.end - cue.start) * .3,
        cue.start + (cue.end - cue.start) * .6, cue.end]) {
        const g = guideForCue(cue, geo, ms, o, W, H, false);
        if (!g) continue;
        for (const key of ['side', 'up', 'roll', 'yaw', 'pitch', 'logZoom', 'ux', 'uy', 'weight']) {
          assert.ok(Number.isFinite(g[key]), `${cue.shot.line}@${Math.round(ms)} ${key} finite`);
        }
        assert.ok(g.weight >= 0 && g.weight <= 1);
        assert.ok(Math.abs(g.side) <= 165.01 && Math.abs(g.up) <= 110.01, '平移被安全框夹住');
        assert.ok(Math.abs(g.roll) <= .1401 && Math.abs(g.yaw) <= .1301 && Math.abs(g.pitch) <= .1201);
        assert.ok(Math.abs(g.logZoom) <= .1801);
        const again = guideForCue(cue, geo, ms, o, W, H, false);
        assert.deepEqual(again, g, '纯函数');
      }
      // 起点在画外/整句扫过型：入场前不抢镜（loop 恒 0；hook 起笔在画外）。
      if (cue.shot.line === 'loop' || cue.shot.line === 'hook') {
        const before = guideForCue(cue, geo, cue.start - 500, o, W, H, false);
        assert.ok(before && before.weight === 0, `${cue.shot.line} 入场前权重为 0`);
      }
    }
    // 没有线（none）或隐藏红线：没有引导。
    const noneShot = sequence.find((s) => s.line === 'none');
    const noneCue = { ...cues[0], shot: noneShot };
    assert.equal(guideForCue(noneCue, { layout: geometry(cues[0]).layout, thread: [] }, noneCue.start + 200, o, W, H, false), null);
    // 交接混合：hand=0 取旧句、hand=1 取新句（slide 端点 mute=1）。
    const a = { side: -30, up: 12, roll: .05, yaw: -.08, pitch: .02, logZoom: .04, ux: .6, uy: -.2, weight: .8 };
    const b = { side: 20, up: -9, roll: -.03, yaw: .06, pitch: -.01, logZoom: -.02, ux: -.4, uy: .5, weight: .5 };
    assert.deepEqual(blendGuides(a, b, 0, 0), a);
    assert.deepEqual(blendGuides(a, b, 1, 1), b);
    const mid = blendGuides(a, b, .5, .5);
    assert.ok(Math.abs(mid.weight - .65 * .65) < 1e-9, 'cut 中段引导收敛 35%');
  }
});

test('camera route 6：同 ms 重放一致、motion=0 时恒等投影、与旧路线不同、全曲数值有界', () => {
  {
    const loader = createTsLoader();
    const { sample } = loader.load('web/src/ui/inkflight/demo.ts');
    const { scoreInkflight, frameAt, camera } = loader.load('web/src/ui/inkflight/score.ts');
    const { route } = loader.load('web/src/ui/inkflight/thread.ts');
    const { defaults } = loader.load('web/src/ui/inkflight/settings.ts');
    const { guideForCue, blendGuides } = loader.load('web/src/ui/inkflight/guide.ts');
    const song = sample();
    const cues = scoreInkflight(song);
    const W = 1280 / .72, H = 720 / .72;
    const geo = new Map();
    const geometry = (cue) => {
      if (!geo.has(cue)) {
        const layout = fakeLayoutFor(cue);
        geo.set(cue, { layout, thread: route(cue, layout, W) });
      }
      return geo.get(cue);
    };
    const guideAt = (frame, ms, o) => {
      const ga = guideForCue(frame.a, geometry(frame.a), ms, o, W, H, false);
      const gb = frame.a === frame.b ? ga : guideForCue(frame.b, geometry(frame.b), ms, o, W, H, false);
      if (!ga && !gb) return undefined;
      if (!gb || frame.a === frame.b) return ga ?? undefined;
      if (!ga) return gb;
      const blend = (() => {
        const t = Math.min(1, Math.max(0, (frame.cut.slide - .08) / .84));
        return t * t * (3 - 2 * t);
      })();
      return blendGuides(ga, gb, blend, frame.cut.slide);
    };
    // route 6 在若干采样点与旧路线 5 明显不同。
    let differed = 0;
    for (const ms of [600, 1500, 2700, 3850, 5800, 8600, 11530, 12500, 15600]) {
      const frame = frameAt(cues, ms, 1, defaults);
      const g = guideAt(frame, ms, defaults);
      const rig5 = camera(frame, ms, { ...defaults, route: 5 });
      const rig6 = camera(frame, ms, { ...defaults, route: 6 }, g);
      const p5 = rig5.plane(frame.a).project(0, 0, 0), p6 = rig6.plane(frame.a).project(0, 0, 0);
      if (Math.abs(p5.x - p6.x) > 2 || Math.abs(p5.y - p6.y) > 2 || Math.abs(p5.scale - p6.scale) > .02) differed++;
      // 同 ms 重放逐值一致（纯函数，无跨帧状态）。
      const rigA = camera(frame, ms, { ...defaults, route: 6 }, g);
      const pAgain = rigA.plane(frame.a).project(0, 0, 0);
      assert.deepEqual(pAgain, p6);
    }
    assert.ok(differed >= 7, `线条引导应在多数镜头上明显区别于持续后拉（${differed}/9）`);
    // motion = 0（以及 quiet 等价路径）：镜头完全恒等，文字不受引导影响。
    const still = { ...defaults, route: 6, motion: 0 };
    const frame = frameAt(cues, 1500, 0, still);
    const g0 = guideAt(frame, 1500, still);
    const rig0 = camera(frame, 1500, still, g0);
    const rigPlain = camera(frame, 1500, still, undefined);
    for (const point of [[100, 50, 0], [-220, -90, 0]]) {
      const a = rig0.plane(frame.a).project(...point);
      const b = rig0.field.project(...point);
      assert.equal(a.x, point[0]); assert.equal(a.y, point[1]); assert.equal(a.scale, 1);
      assert.equal(b.x, point[0]); assert.equal(b.y, point[1]); assert.equal(b.scale, 1);
      assert.deepEqual(rig0.plane(frame.a).project(...point), rigPlain.plane(frame.a).project(...point));
    }
    // 全曲 60ms 网格：route 6 全程有限、投影比例有界；route 0..5 也保持有限。
    for (const route0 of [0, 1, 2, 3, 4, 5, 6]) {
      const o = { ...defaults, route: route0 };
      for (let ms = 0; ms <= song.durationMs; ms += 60) {
        const f = frameAt(cues, ms, 1, o);
        const g = route0 === 6 ? guideAt(f, ms, o) : undefined;
        const rig = camera(f, ms, o, g);
        for (const cue of f.a === f.b ? [f.a] : [f.a, f.b]) {
          const p = rig.plane(cue).project(0, 0, 0);
          assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.scale), `route ${route0} @${ms}`);
          assert.ok(p.scale > .05 && p.scale < 12, `route ${route0} @${ms} scale ${p.scale}`);
        }
        const fp = rig.field.project(0, 0, 0);
        assert.ok(Number.isFinite(fp.x) && Number.isFinite(fp.y));
      }
    }
  }
});

test('设置：运镜路线范围放宽到 0..6，默认仍是 5，保存的 6 能读回来', () => {
  const dom = installDom();
  try {
    const loader = createTsLoader();
    const settings = loader.load('web/src/ui/inkflight/settings.ts');
    assert.deepEqual([...settings.ranges.route], [0, 6]);
    assert.equal(settings.defaults.route, 5, '默认路线保持「持续后拉」');
    localStorage.setItem(settings.inkflightKey, JSON.stringify({ route: 6 }));
    assert.equal(settings.inkflightSettings().route, 6);
    localStorage.setItem(settings.inkflightKey, JSON.stringify({ route: 9 }));
    assert.equal(settings.inkflightSettings().route, 6, '越界数值被夹到新上限');
    localStorage.setItem(settings.inkflightKey, JSON.stringify({ route: -3 }));
    assert.equal(settings.inkflightSettings().route, 0);
  } finally {
    dom.cleanup();
  }
  const panel = fs.readFileSync(path.join(repoRoot, 'web/src/ui/inkflight/panel.ts'), 'utf8');
  assert.ok(panel.includes('线条引导'), '设置面板列出「线条引导」');
  assert.ok(/\[0, 1, 2, 3, 4, 5, 6\]/.test(panel), '路线选项 id 到 6');
});

test('插件元数据：版本与生成器同步、入口注册与清单一致', () => {
  const generator = fs.readFileSync(path.join(repoRoot, 'web/scripts/generate-lyric-effect-plugins.mjs'), 'utf8');
  const manifest = JSON.parse(fs.readFileSync(path.join(repoRoot, 'plugins/lyric.effect.inkflight/plugin.json'), 'utf8'));
  const entry = fs.readFileSync(path.join(repoRoot, 'web/src/pluginEntries/inkflight.ts'), 'utf8');
  assert.equal(manifest.id, 'zilux2.lyric.effect.inkflight');
  assert.deepEqual(manifest.contributions, ['lyric.effect.inkflight']);
  const version = /\binkflight: '([0-9.]+)'/.exec(generator);
  assert.ok(version, '生成器里写明了 inkflight 版本');
  assert.equal(manifest.version, version[1], 'plugin.json 与生成器版本一致');
  assert.ok(Number(version[1].split('.')[0]) >= 1 && version[1] !== '1.5.3', '功能新增需要升版本，旧安装机才会重装');
  const hint = /id: 'inkflight', label: '浮光手迹', hint: '([^']+)'/.exec(generator);
  assert.ok(hint, '生成器里有浮光手迹的 hint');
  assert.ok(manifest.description.startsWith(hint[1]), 'plugin.json 描述来自生成器 hint');
  assert.ok(entry.includes(hint[1]), '插件入口 hint 同步');
  assert.ok(entry.includes("id: 'inkflight'"), '入口注册 inkflight');
  for (const word of ['盘香', '引路', '飞白', '书签', '惊雷', '取景', '线条引导']) {
    assert.ok(hint[1].includes(word), `hint 提到 ${word}`);
  }
});
