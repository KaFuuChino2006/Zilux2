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
