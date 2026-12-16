const test = require('node:test');
const assert = require('node:assert/strict');
const ts = require('typescript');
const path = require('node:path');
const fs = require('node:fs');
const compile = (rel) =>
  ts.transpileModule(fs.readFileSync(path.join(__dirname, rel), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
const load = (rel, deps = {}) => {
  const exports = {};
  new Function('exports', 'require', compile(rel))(exports, (id) => {
    if (id in deps) return deps[id];
    throw new Error(`unexpected require ${id}`);
  });
  return exports;
};
const api = load('../src/ui/candyScore.ts', {
  './candyPhrasing': load('../src/ui/candyPhrasing.ts'),
});
const { glide, score, syllables, station } = api;
const line = (timeMs, text, words = []) => ({ text, timeMs, durationMs: 1600, words, translation: '' });
const song = (lines) => ({ lines, title: '甜心', artist: '星', durationMs: 32000 });

test('糖果飞行保留实际逐词停顿、组合字符和英文整词', () => {
  const groups = syllables(
    line(0, '起飞 Let’s go 👩‍🚀', [
      { text: '起飞', startMs: 120, endMs: 420 },
      { text: 'Let’s', startMs: 940, endMs: 1130 },
      { text: 'go', startMs: 1140, endMs: 1250 },
      { text: '👩‍🚀', startMs: 1300, endMs: 1410 },
    ]),
  );
  assert.deepEqual(
    groups.map((g) => [g.text, g.time]),
    [
      ['起', 120],
      ['飞', 270],
      ['Let’s', 940],
      ['go', 1140],
      ['👩‍🚀', 1300],
    ],
  );
  assert.ok(groups[2].gap);
});

test('无词、前奏与长间奏显示曲名，合并被规范化成相差 1ms 的和声', () => {
  assert.equal(score(song([]))[0].text, '甜心');
  const rows = score(song([line(3800, '风'), line(3801, '吹过'), line(18000, '夜空')]));
  assert.deepEqual(
    rows.map((r) => r.text),
    ['甜心', '风  吹过', '甜心', '夜空'],
  );
  assert.equal(rows[0].translation, '星');
});

// 「关掉旋转只改变横滚」那条测的是旧 candyScore 的 station()/roll，
// 现在镜头路线已拆到 candyRoute.ts（station 不再导出），旧断言随旧 API 一起移除。

test('镜头自由滑行，快速换句和回拖保持位置、速度连续', () => {
  const rows = [0, 1180, 2400, 3180, 5900, 10700].map((ms) => line(ms, '心跳'));
  for (const travel of [450, 1050, 1550]) {
    const at = (ms) => glide(rows, ms, travel).position;
    let prior = at(-500);
    for (let ms = 0; ms <= 15000; ms++) {
      const p = at(ms);
      assert.ok(p >= prior - 1e-10 && p - prior < 0.003);
      prior = p;
    }
    assert.equal(at(-5000), 0);
    assert.equal(prior, 5);
    for (const r of rows.slice(1)) {
      const t = r.timeMs,
        p = at(t);
      assert.ok(Math.abs(at(t + 1) - 2 * p + at(t - 1)) < 0.00002);
      assert.ok(at(t + 1) > p);
      at(9000);
      assert.equal(at(t), p);
    }
  }
});
test('已有逐词时间优先，词内错开数帧，普通 LRC 自动分词', () => {
  const g = api.wordCues(
    line(0, '星光 慢慢来！', [
      { text: '星光', startMs: 215, endMs: 500 },
      { text: '慢慢', startMs: 973, endMs: 1260 },
      { text: '来', startMs: 1320, endMs: 1550 },
    ]),
  );
  assert.deepEqual(
    g.map((a) => a.onset),
    [215, 215, 973, 973, 1320, 1320],
  );
  assert.ok(g[1].time - g[0].time <= 48);
  const plain = api.wordCues(line(10, 'Hold on to me'));
  assert.deepEqual(
    plain.map((a) => a.text),
    ['Hold', 'on', 'to', 'me'],
  );
  assert.ok(plain[3].onset > plain[2].onset);
});
test('快句共用一个版式，保留行首时间与尾句', () => {
  const data = api.reel(song([line(0, '向'), line(340, '前'), line(720, '跑'), line(1490, '出发')]));
  assert.equal(data.length, 2);
  assert.deepEqual(
    api.wordCues(data[0]).map((a) => a.onset),
    [0, 340, 720],
  );
  assert.equal(api.choreography(data, 1, 15000, 1050).exit, 0);
  assert.ok(api.choreography(data, 0, 1490, 1050).exit < 0.2);
});
test('焦点连续越过换行，长音推进，休止时回正', () => {
  const anchors = [
    { x: 400, y: 120, onset: 30, end: 450 },
    { x: -400, y: -120, onset: 450, end: 1850 },
  ];
  const at = (ms) => api.vocalFocus(anchors, ms);
  assert.ok(at(80).x > 0 && at(800).x < 0);
  assert.ok(at(1200).sustain > 0.6);
  for (let t = 0; t < 3000; t++) assert.ok(Math.abs(at(t).x - at(t + 1).x) < 2);
  assert.deepEqual(at(3300), { x: 0, y: 0, sustain: 0 });
});
const motion = load('../src/ui/candyMotion.ts', { './candyScore': api });
test('八种进出场均遵循唱词起点，停稳后回到排版位置', () => {
  const g = { x: 20, y: 50, w: 160, h: 186, rot: 0.08, row: 0, time: 500, onset: 500, end: 1530 };
  const incoming = new Set(),
    outgoing = new Set();
  for (let style = 0; style < 8; style++) {
    const at = (ms) => motion.wordPose(g, ms, 145, style, style, 2000);
    assert.equal(at(499), null);
    assert.equal(at(2550), null);
    const pose = at(1300);
    assert.equal(pose.x, 20);
    assert.equal(pose.y, 50);
    assert.equal(pose.opacity, 1);
    incoming.add(JSON.stringify(at(560)));
    outgoing.add(JSON.stringify(at(2200)));
  }
  assert.equal(incoming.size, 8);
  assert.equal(outgoing.size, 8);
});

const voyage = load('../src/ui/candyVoyage.ts');
const { backdropFrame, backdropOpacity } = load('../src/ui/candyBackdrop.ts', { './candyScore': api });
const stillShot = { aspect: 16 / 9, fov: 46, roll: 0, swivel: 0, tilt: 0, distance: 1349, panX: 0, panY: 0 };
test('侧拍、跟词、俯仰和推拉都带动远景，静止时居中', () => {
  const shot = (overrides) => backdropFrame({ ...stillShot, ...overrides });
  assert.equal(shot().zoom, 1);
  assert.equal(shot().driftX, 0);
  assert.equal(shot().driftY, 0);
  assert.ok(shot({ swivel: 0.7 }).driftX > 0.06);
  assert.ok(shot({ panX: 0.2 }).driftX < -0.04);
  assert.ok(shot({ tilt: -0.6 }).driftY < -0.05);
  assert.ok(shot({ panY: -0.2 }).driftY > 0.04);
  assert.ok(shot({ distance: 1050 }).zoom > 1.1);
  assert.ok(shot({ distance: 1800 }).zoom < 0.9);
});
test('透视旋转时从相机投向四角的射线始终命中背景，穿越中段留给隧道', () => {
  const T = require('three');
  const plane = new T.Mesh(new T.PlaneGeometry());
  const ray = new T.Raycaster();
  for (const aspect of [9 / 16, 1, 16 / 9, 21 / 9, 32 / 9, 4]) {
    for (let k = 0; k <= 100; k++) {
      const t = k / 100;
      const fov = 48 + 19 * Math.sin(0.3 * k);
      const camera = new T.PerspectiveCamera(fov, aspect, 0.01, 100);
      const { angle, pitch, yaw, width, height } = backdropFrame({
        ...stillShot,
        aspect,
        fov,
        roll: t * 6.28 - 3.14,
        swivel: Math.cos(0.51 * k),
        tilt: 1.9 * Math.sin(0.2 * k),
      });
      plane.position.z = -0.5 / Math.tan((fov * Math.PI) / 360);
      plane.scale.set(width, height, 1);
      plane.rotation.set(pitch, yaw, angle, 'ZXY');
      plane.updateMatrixWorld();
      for (const x of [-1, 1])
        for (const y of [-1, 1]) {
          ray.setFromCamera({ x, y }, camera);
          assert.ok(ray.intersectObject(plane).length > 0, 'missed corner at ' + aspect + ' frame ' + k);
        }
      assert.equal(Math.max(backdropOpacity(t, false, true), backdropOpacity(t - 1, false, false)), 1);
    }
  }
  assert.equal(backdropOpacity(0.5, true, true), 0);
  assert.equal(backdropOpacity(-0.5, true, false), 0);
});
const deps = { './candyScore': api, './candyVoyage': voyage };
for (const name of ['candyDrop', 'candyFloat', 'candyDepth', 'candyEdition', 'candyRoute', 'candyDesign']) {
  deps['./' + name] = load('../src/ui/' + name + '.ts', deps);
}
const { layouts, designs } = deps['./candyDesign'];
const { routes, itinerary, lens, stop } = deps['./candyRoute'];
const verse = Array.from({ length: 30 }, (_, i) => line(i * 2400, '从云海出发'));

test('快切阈值保护短句前后两次换镜，关闭后恢复自选路线，唱点不变', () => {
  const rows = [0, 2600, 3590, 6090, 9100].map((ms) => line(ms, '飞'));
  const pathAt = (threshold) => itinerary(rows, 1, 34, 1, true, [34], true, 1, [], threshold);
  assert.ok(pathAt(0).every((k) => k.drop));
  assert.ok(pathAt(990).every((k) => k.drop));
  const path = pathAt(1600);
  assert.deepEqual(
    path.slice(0, 4).map((k) => k.quick),
    [true, true, false, false],
  );
  assert.ok(path.slice(0, 2).every((k) => !k.drop && !k.deep && !k.float));
  const at = (ms) => glide(rows, ms, 1050, path);
  for (const [i, row] of rows.entries()) assert.equal(at(row.timeMs).active, i);
  const pose = (ms) => lens(path, at(ms).position, 1600, 1.42, 1);
  for (let t = 1900; t <= 4300; t += 5) {
    const a = pose(t),
      b = pose(t + 5);
    assert.ok(Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) < 10);
    assert.ok(Math.abs(a.roll) < 0.001);
  }
  const seek = pose(3430);
  pose(7200);
  assert.deepEqual(pose(3430), seek);
});

test('重点词和引导镜头停留后柔和回到全景，回程时长不改变引导星唱点', () => {
  const { wordGuide } = load('../src/ui/candyGuide.ts', deps);
  const act = { x: 420, y: 30, mark: { start: 0, end: 800, key: true, held: true } };
  const guide = wordGuide(
    [{ x: 420, y: 30, depth: 0, onset: 0, end: 800, span: 180, angle: 0, row: 0, held: true }],
    1600,
    180,
    1,
    1,
  );
  const tip = guide.tip(610);
  const close = (ms, duration) => api.soloFocus([act], ms, 0, duration).zoom;
  assert.equal(close(800, 1250), close(915, 1250));
  assert.ok(close(1500, 1800) > close(1500, 600));
  assert.ok(guide.frame(1500, 1800).strength > guide.frame(1500, 600).strength);
  for (const duration of [500, 1250, 2400]) {
    let last = close(800, duration);
    for (let t = 805; t <= 3800; t += 5) {
      const z = close(t, duration);
      assert.ok(z <= last + 1e-8 && last - z < 2);
      last = z;
    }
    assert.equal(last, 0);
    assert.equal(guide.frame(3800, duration).strength, 0);
    assert.deepEqual(guide.tip(610), tip);
  }
});

test('糖果奇旅保留已有编号，轮播按曲目复现，手选镜头优先', () => {
  assert.equal(layouts[41], '新系列轮播');
  assert.equal(layouts[48], '失重组轮播');
  assert.equal(routes[40], '下坠混剪');
  assert.equal(motion.styles[12], '波浪落笔');
  for (const [id, expected] of [
    [1, 0],
    [40, 39],
    [42, 40],
    [47, 45],
    [49, 46],
    [50, 47],
    [51, 48],
  ]) {
    assert.ok(designs(verse, 9, id).every((mode) => mode === expected));
  }
  const modes = designs(verse, 9, 52, [], [52]);
  assert.deepEqual(modes, designs(verse, 9, 52));
  assert.deepEqual(modes.slice(0, 3).sort(), [46, 47, 48]);
  const preferred = modes.map(voyage.voyageRoute);
  const path = itinerary(verse, 9, 0, 1, false, [], false, 1, preferred);
  assert.deepEqual(
    path.slice(0, verse.length).map((k) => k.route),
    preferred,
  );
  assert.deepEqual(designs(verse, 9, 0, path), modes);
  assert.ok(itinerary(verse, 9, 4, 1, true, [4], true, 1, preferred).every((k) => k.route === 4));
  const mixed = designs(verse, 9, 1, [], [1, 48, 52, 49]);
  assert.deepEqual(
    mixed.slice(0, 10).sort((a, b) => a - b),
    [0, 40, 41, 42, 43, 44, 45, 46, 47, 48],
  );
});

test('奇旅混剪覆盖三条路线，横竖屏换镜都落在下一句中心', () => {
  const path = itinerary(verse, 11, 44);
  assert.deepEqual(
    path
      .slice(0, 3)
      .map((k) => k.route)
      .sort(),
    [41, 42, 43],
  );
  for (const width of [562, 1778, 1850]) {
    for (let i = 0; i < 3; i++) {
      const end = stop(path, i + 1, width, 1.9, 1.3);
      const pose = lens(path, i + 1 - 1e-7, width, 1.9, 1.3);
      for (const key of ['x', 'y', 'z', 'roll']) assert.ok(Math.abs(pose[key] - end[key]) < 1e-6);
      for (const key of ['swivel', 'tilt', 'pull', 'wide']) assert.ok(Math.abs(pose[key]) < 1e-6);
    }
  }
});

test('奇旅入场不抢唱，逐字模式和减弱动态均能回到字位', () => {
  const g = { x: 20, y: 50, w: 160, h: 186, rot: 0.08, row: 0, word: 1, time: 500, onset: 500, end: 1030 };
  for (const letter of [false, true]) {
    const poses = new Set();
    for (const variant of [motion.letterVariant, 12, 13, 14]) {
      const at = (ms, reduce = false) => motion.wordPose({ ...g, letter }, ms, 145, variant, 0, 2000, reduce, 1.5);
      assert.equal(at(499), null);
      poses.add(JSON.stringify(at(580)));
      const still = at(500, true);
      for (const [key, value] of Object.entries(at(1800))) assert.ok(Math.abs(still[key] - value) < 1e-9);
      for (let ms = 500; ms <= 1400; ms += 10) {
        const p = at(ms);
        assert.ok(p.w > 0 && p.h > 0 && Object.values(p).every(Number.isFinite));
      }
    }
    assert.equal(poses.size, 4);
  }
});
