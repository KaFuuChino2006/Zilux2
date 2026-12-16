const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

function load(name) {
  const api = {};
  const code = fs.readFileSync(path.join(__dirname, '../src/ui', name + '.ts'), 'utf8');
  const { outputText } = ts.transpileModule(code, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  new Function('exports', 'require', outputText)(api, (id) => {
    if (id === './letterStage/inkMath') {
      return {
        hashStageSeed(text) {
          let h = 2166136261;
          for (const ch of String(text)) h = Math.imul(h ^ ch.charCodeAt(0), 16777619) >>> 0;
          return h >>> 0;
        },
      };
    }
    assert.equal(id, './lyricFont');
    return { lyricFontStack: () => 'sans-serif' };
  });
  return api;
}

const { signalScore } = load('signalScore');
const { signalDefaults } = load('signalSettings');
const fast = {
  trackKey: 'fast', durationMs: 12000, lyricOffsetMs: 0,
  lines: Array.from({ length: 24 }, (_, i) => ({
    timeMs: i * 500, durationMs: 500, text: '第' + i + '句', words: [],
  })),
};
// 免费调色会优先于封面；这组镜头用例固定走非随机配色，避免默认值变化影响断言。
const options = { ...signalDefaults, chance: 100, randomPalette: false };

test('半秒换句不重置或加速环绕，往返后跳回同一时刻画面一致', () => {
  const at = signalScore(fast, options, false);
  const first = at(1250, 0);
  for (let ms = 250; ms < 3100; ms += 25) {
    const frame = at(ms, 0);
    assert.equal(frame.index, Math.floor(ms / 500));
    assert.equal(frame.face, 0);
    assert.equal(frame.elapsed, (ms - 250) / 1000);
  }
  assert.equal(at(3100, 0).face, 1);
  assert.equal(at(3100, 0).elapsed, -1);
  assert.equal(at(3250, 0).elapsed, 0);
  assert.equal(at(6100, 0).face, 0);
  assert.deepEqual(at(1250, 0), first);
});

test('额外停留只影响镜头，关闭环绕和减少动态效果均保留换词', () => {
  const at = signalScore(fast, { ...options, restMs: 1800 }, false);
  assert.equal(at(4750, 0).elapsed, -1);
  assert.equal(at(5250, 0).elapsed, 0);
  for (const score of [signalScore(fast, options, true), signalScore(fast, { ...options, chance: 0 }, false)]) {
    assert.equal(score(1500, 0).elapsed, -1);
    assert.deepEqual(score(1500, 0).progress, at(1500, 0).progress);
    assert.equal(score(1500, 0).index, 3);
  }
});

test('封面模式和歌词偏移不会改变原本的镜头速度', () => {
  const draft = { ...options, followCover: true };
  const cover = { dominant: '#ed5199', palette: ['#ed5199', '#43c590'] };
  const at = signalScore({ ...fast, lyricOffsetMs: 100 }, draft, false);
  assert.equal(at(1150, 0, cover).cover, cover);
  assert.equal(at(1150, 0, cover).elapsed, 1);
  draft.followCover = false;
  assert.equal(at(1150, 0, cover).cover, null);
  assert.equal(at(1150, 0, cover).index, 2);
});
