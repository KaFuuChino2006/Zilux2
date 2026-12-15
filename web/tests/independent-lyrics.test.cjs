const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const vm = require('node:vm');
const src = path.resolve(__dirname, '../src');

test('独立歌词效果、译词和设置预览不引用旧渲染器（含类型）', () => {
  const seen = new Set();
  function visit(file, parents = []) {
    if (seen.has(file)) return;
    const name = path.relative(src, file).replaceAll('\\', '/');
    const chain = [...parents, name];
    assert.doesNotMatch(name, /^ui\/(?:lumiere-folia\/|(?:lumiere|lumiereSettings|textSettingsPanel)\.ts$)/, chain.join(' → '));
    seen.add(file);
    const { importedFiles } = ts.preProcessFile(fs.readFileSync(file, 'utf8'), true, true);
    for (const { fileName } of importedFiles) {
      if (!fileName.startsWith('.')) continue;
      const base = path.resolve(path.dirname(file), fileName);
      const dependency = [base + '.ts', path.join(base, 'index.ts'), base].find(f => f.endsWith('.ts') && fs.existsSync(f));
      if (dependency) visit(dependency, chain);
    }
  }
  for (const file of ['online/lrc', 'ui/flow', 'ui/flowScene', 'ui/flowSettingsPanel', 'ui/overlapScene', 'ui/overlapSettingsPanel',
    'ui/wenflashSettingsPanel', 'ui/huayuSettingsPanel', 'ui/worldPreview', 'ui/harbor/window',
    'ui/candy', 'ui/room', 'ui/pixel', 'ui/vinyl', 'ui/zhiye', 'ui/zhaixing', 'ui/huayu']) {
    visit(path.join(src, file + '.ts'));
  }
});

function load(file) {
  const code = fs.readFileSync(file + '.ts', 'utf8');
  const { outputText } = ts.transpileModule(code, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const exports = {};
  vm.runInNewContext(outputText, { exports, require: id => load(path.resolve(path.dirname(file), id)) });
  return exports;
}

test('译词按时间差优先分配，等距、重复时间、窗口边界保持稳定', () => {
  const { pairByTime } = load(path.join(src, 'online/lrc'));
  const pair = (...args) => Array.from(pairByTime(...args));
  assert.deepEqual(pair([100, 105, 200], [104, 205], 5), [null, 0, 1]);
  assert.deepEqual(pair([100, 100, 110], [95, 105, 120], 10), [0, 1, 2]);
  assert.deepEqual(pair([50, 60], [55], 5), [0, null]);
  assert.deepEqual(pair([1, 2], [], 5), [null, null]);
  assert.deepEqual(pair([1], [1], -1), [null]);
  const duplicates = Array(5000).fill(888);
  assert.deepEqual(pair(duplicates, duplicates, 0), duplicates.map((_, i) => i));
});

test('分句尊重字素、词间空格和原始时间，洗牌可重放，片尾不参与拆句', () => {
  const { scoreSong } = load(path.join(src, 'ui/letterStage/score'));
  const song = { trackKey: 'a', title: '片尾曲名', artist: '歌手', lines: [
    { text: '词：作者', timeMs: 0, durationMs: 900, words: [] },
    { text: 'hello world', timeMs: 1000, durationMs: 2000, words: [
      { text: 'hello', startMs: 1000, endMs: 1800 },
      { text: 'world', startMs: 1900, endMs: 3000, spaceBefore: true },
    ] },
    { text: '朝🌤️暮月', timeMs: 4000, durationMs: 2000, words: [] },
  ] };
  const score = scoreSong(song, [], true, 'split', 2);
  const text = p => p.letters.map(g => g.char).join('');
  assert.deepEqual(Array.from(score, text), ['hello', 'world', '朝🌤️', '暮月', '片尾曲名', '歌手']);
  assert.equal(score[1].letters[0].startTime, 1.9);
  assert.equal(score[4].startTime, 8);
  assert.equal(score[5].holdUntil, Infinity);
  const shuffle = () => scoreSong(song, [], true, 'mixed', 2, 'all-random');
  assert.deepEqual(shuffle(), shuffle());
  assert.equal(scoreSong(song, [], false, 'split', 2).length, 4);
  const longLine = { ...song.lines[2], text: 'Keep every word together in a much longer line' };
  const parts = scoreSong({ ...song, lines: [longLine] }, [], false, 'split', 2);
  assert.equal(parts.length, 4);
  assert.equal(Array.from(parts, text).join(''), longLine.text);
  assert.ok(parts.slice(0, -1).every(p => text(p).endsWith(' ')));
  assert.equal(scoreSong({ ...song, lines: [] }, [], true, 'whole', 2).length, 0);
});

test('七种字形动作各有轨迹，入场落定和反向退场的起点完全重合', () => {
  const { LETTER_ENTRIES, letterPose, enterLetter } = load(path.join(src, 'ui/letterStage/motion'));
  const signatures = new Set();
  const rest = { x:0, y:0, rotation:0, scaleX:1, scaleY:1 };
  for (const enterStyle of LETTER_ENTRIES) {
    const g = { enterStyle, fontSize:80, enterX:-25, enterY:40, enterScale:.7, enterRotation:.54, rotation:.03 };
    const pose = phase => letterPose(g, phase, 1);
    signatures.add(JSON.stringify(pose(.32)));
    assert.equal(JSON.stringify(pose(1)), JSON.stringify(rest));
    assert.equal(JSON.stringify(letterPose(g, 0, 0)), JSON.stringify(rest));
    assert.equal(enterLetter(g, -.1, 1, 0).visible, false);
    assert.equal(enterLetter(g, .7, 1, 1).rotation, .03);
    for (let frame=0; frame<=60; frame++) {
      const p = letterPose(g, frame/60, 1.5);
      assert.ok(Object.values(p).every(Number.isFinite));
      assert.ok(p.scaleX > 0 && p.scaleY > 0);
    }
  }
  assert.equal(signatures.size, 7);
});

test('黑边连续接管快速短句，角度与角速度无跳变，回拖后角度一致', () => {
  const { matteTrack } = load(path.join(src, 'ui/letterStage/motion'));
  const cues = Array.from({length:32}, (_,i) => ({
    start:1+i*.14, end:1.9+i*.14, angle:Math.sin(i*1.8)*2.8,
  }));
  for (const overlap of [0,.07,.7,2]) {
    const at = matteTrack(cues, overlap);
    assert.equal(at(.5),0);
    const saved = at(2.04);
    for (const c of cues.slice(1)) {
      const t = c.start - Math.min(.105,overlap), dt=1e-6;
      const before = (at(t)-at(t-dt))/dt;
      const after = (at(t+dt)-at(t))/dt;
      assert.ok(Math.abs(after-before)<.001);
      assert.ok(Math.abs(at(t)-at(t-.001))<.01);
    }
    assert.equal(at(2.04), saved);
    assert.ok(Math.abs(Math.sin(at(20)-cues.at(-1).angle)) < .0001);
  }
});

test('两档均可保存凹面、平面和凸面，旧正值回到凹面', () => {
  const { parseWenflashSettings } = load(path.join(src,'ui/wenflashSettings'));
  const { normalizeOverlapSettings } = load(path.join(src,'ui/overlapSettings'));
  const { lensLabel } = load(path.join(src,'ui/letterStage/print'));
  for (const parse of [parseWenflashSettings, normalizeOverlapSettings]) {
    for (const [lensDistortion, expected] of [[-3,-2],[-.75,-.75],[0,0],[.75,.75],[3,2]]) {
      assert.equal(parse({lensDistortion}).lensDistortion, expected);
    }
  }
  assert.match(lensLabel(.75), /凹入/);
  assert.match(lensLabel(-.75), /凸出/);
  assert.equal(lensLabel(0), '平面');
});

test('重合逐字渐显独立于位移动画，适配快唱与回拖，文闪仍跟随短亮拍', () => {
  const { enterLetter } = load(path.join(src, 'ui/letterStage/motion'));
  const { normalizeOverlapSettings } = load(path.join(src, 'ui/overlapSettings'));
  const { glyphFadeSeconds } = normalizeOverlapSettings({});
  assert.equal(glyphFadeSeconds, .32);
  const letter = { startTime: 1, endTime: 1.5, rotation: 0 };
  const alpha = t => enterLetter(letter, t, 0, 1, glyphFadeSeconds).alpha;
  assert.deepEqual([-.1, 0, .08, .16, .24, .32, 1, .16].map(alpha),
    [0, 0, .15625, .5, .84375, 1, 1, .5]);
  assert.equal(enterLetter(letter, .055, 0, 1).alpha, 1);
  assert.equal(enterLetter(letter, -.01, 0, 1, 0).alpha, 0);
  assert.equal(enterLetter(letter, 0, 0, 1, 0).alpha, 1);
  assert.equal(enterLetter(letter, .4, 0, 1, .8).alpha, .5);
  letter.endTime = 1.08;
  assert.equal(alpha(.06), .5);
  assert.equal(alpha(.12), 1);
});

const stageClasses = (...names) => ({ contains: name => names.includes(name) });

test('效果等待歌词、数据暂时清空和迟到首帧均不触发重启', () => {
  const { LyricStageWatch } = load(path.join(src, 'ui/lyricStageWatch'));
  const watch = new LyricStageWatch('overlap');
  const waiting = stageClasses('is-on', 'is-ready', 'is-painted');
  const ready = stageClasses('is-on', 'is-ready', 'is-painted', 'is-content');
  assert.equal(watch.check(waiting, 'A', false, 0), 'waiting');
  assert.equal(watch.check(waiting, 'A', false, 10000), 'empty');
  assert.equal(watch.check(waiting, 'A', true, 12000), 'waiting');
  assert.equal(watch.check(ready, 'A', true, 12600), 'ready');
  assert.equal(watch.check(waiting, 'A', false, 13000), 'waiting');
  assert.equal(watch.check(ready, 'A', true, 13500), 'ready');
  assert.equal(new LyricStageWatch('am').check(stageClasses('is-on', 'is-painted'), 'A', true, 0), 'ready');
});

test('单次渲染失败只自动恢复一次，迟到的成功帧和下一首均能恢复', () => {
  const { LyricStageWatch } = load(path.join(src, 'ui/lyricStageWatch'));
  const watch = new LyricStageWatch('wenflash');
  const failure = stageClasses('is-on', 'is-ready', 'is-content', 'is-painted', 'is-failed');
  const ready = stageClasses('is-on', 'is-ready', 'is-content', 'is-painted');
  assert.equal(watch.check(failure, 'A', true, 0), 'waiting');
  assert.equal(watch.check(failure, 'A', true, 801), 'restart');
  assert.equal(watch.check(failure, 'A', true, 802), 'waiting');
  assert.equal(watch.check(failure, 'A', true, 2000), 'failed');
  assert.equal(watch.check(failure, 'A', true, 3000), 'failed');
  assert.equal(watch.check(ready, 'A', true, 4000), 'ready');
  assert.equal(watch.check(failure, 'B', true, 5000), 'waiting');
  assert.equal(watch.check(failure, 'B', true, 6000), 'restart');
});

test('播放效果独占画面，停用舞台的失败状态不能拉回双栏歌词', () => {
  const css = fs.readFileSync(path.join(src, 'styles/app.css'), 'utf8');
  assert.match(css, /\.lyrics-view\.is-lumiere-text \.lyrics-frame\s*\{[^}]*visibility:\s*hidden/);
  assert.doesNotMatch(css, /:has\(\.lyrics-stage\.is-failed\)/);
});

test('重合粒子和线稿始终使用有效的 24 位颜色', () => {
  const { inkNumber } = load(path.join(src, 'ui/letterStage/inkMath'));
  assert.equal(inkNumber('#ABC'), 0xaabbcc);
  assert.equal(inkNumber('#42a8df'), 0x42a8df);
  assert.equal(inkNumber('#000000'), 0);
  for (const color of ['', 'broken', 'hsl(183 42% 62%)', '#FFZZZZ']) {
    assert.equal(inkNumber(color), 0x808080);
  }
});
