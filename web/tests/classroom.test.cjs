const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createTsLoader, installDom } = require('./helpers/pluginTestKit.cjs');
const loader = createTsLoader();
loader.mock('web/src/ui/classroom/architecture.ts', { boardY: 1.91 });
const { cameraRig } = loader.load('web/src/ui/classroom/camera.ts');
const { Vector3 } = require('three');
const { score, lineIndex, sample } = loader.load('web/src/ui/classroom/score.ts');
const line = { text: '下课 了', timeMs: 9000, durationMs: 4000, words: [
  { text: '下课', startMs: 9200, endMs: 9800 },
  { text: '了', startMs: 11000, endMs: 12400 },
] };

test('粉笔保留词间停顿，空格不占用发音时间', () => {
  const [a,b,space,c] = score(line);
  assert.equal(a.start, 9200);
  assert.equal(b.start, 9500);
  assert.equal(space.text, ' ');
  assert.ok(b.end < 9800);
  assert.equal(c.start, 11000);
  assert.ok(c.end < 12400);
});

test('合成词和不匹配的词回退到整行，按字素切分且不越过下句', () => {
  for (const data of [
    { ...line, words: line.words.map(w => ({ ...w, synthetic: true })) },
    { ...line, text: '铃声☀️' },
    { ...line, text: 'áb🎶', words: [] },
  ]) {
    const chars = score(data, 10300).filter(g => g.text.trim());
    assert.equal(chars.length, 3);
    assert.equal(chars[0].start, 9000);
    assert.ok(chars[2].end < 10300);
  }
});

test('跳播与倒退不依赖前一帧的进度', () => {
  const { lines } = sample();
  assert.equal(lineIndex([], 0), -1);
  assert.equal(lineIndex(lines, 20000), 4);
  assert.equal(lineIndex(lines, -90), -1);
  assert.equal(lineIndex(lines, 4800), 1);
  assert.equal(lineIndex(lines, 4799), 0);
});

test('三个机位推拉时黑板歌词留在视锥内，宽屏和竖屏均可读', () => {
  const rig = cameraRig(new EventTarget(), () => {});
  for (const angle of [0, 1, 2]) for (const aspect of [.56, 1, 4/3, 16/9, 21/9]) {
    for (const zoom of [0, 26, 52]) for (let t = 0; t < 30; t += .5) {
      rig.pose(aspect, t, { angle, motion: 1, zoom }, false, false);
      rig.camera.updateMatrixWorld();
      const edge = Math.min(873, 908 * aspect) * 5.42 / 2220;
      for (const x of [-edge, edge]) for (const dy of [-.535, .535]) {
        const p = new Vector3(x, 1.91 + dy, .17).project(rig.camera);
        assert.ok(Math.max(Math.abs(p.x), Math.abs(p.y)) < 1,
          JSON.stringify({angle, aspect, zoom, t, p}));
      }
    }
  }
  rig.dispose();
});

test('移动机位产生近大远小的视差，双击可复位，释放后不再响应', () => {
  const target = new EventTarget();
  let updates = 0;
  const rig = cameraRig(target, () => updates++);
  const project = () => {
    rig.pose(16/9, 0, { angle: 1, motion: 0, zoom: 0 }, false, false);
    rig.camera.updateMatrixWorld();
    return [.17, 5].map(z => new Vector3(1, 1, z).project(rig.camera).x);
  };
  const original = project();
  const wheel = () => target.dispatchEvent(Object.assign(new Event('wheel'), { deltaY: -300 }));
  wheel();
  const moved = project();
  assert.ok(moved[1] - original[1] > moved[0] - original[0]);
  target.dispatchEvent(new Event('dblclick'));
  assert.deepEqual(project(), original);
  rig.dispose();
  wheel();
  assert.equal(updates, 2);
});

test('恢复越界或损坏的教室设置', () => {
  const dom = installDom();
  try {
    const { defaults, settings, settingsKey } = loader.load('web/src/ui/classroom/settings.ts');
    localStorage.setItem(settingsKey, '{');
    assert.deepEqual(settings(), defaults);
    localStorage.setItem(settingsKey, JSON.stringify({ zoom: 750, wind: -3, ink: 'red', size: 1 }));
    assert.deepEqual(settings(), { ...defaults, zoom: 52, wind: 0, size: 65 });
  } finally { dom.cleanup(); }
});
