const { test } = require('node:test');
const assert = require('node:assert/strict');
const ts = require('typescript');
const fs = require('node:fs');
const path = require('node:path');

const api = loadFeature('zhaixingTiming');

function cues(text, words = []) {
  return api.stellarCues({ timeMs: 1000, durationMs: 3000, text, words }).filter((c) => c.ch.trim());
}
test('摘星保留不等长逐字时间和停顿，回拖时按同一时间线恢复', () => {
  const glyphs = cues('摘  星', [
    { text: '摘', startMs: 1090, endMs: 1250 },
    { text: '星', startMs: 2580, endMs: 3750 },
  ]);
  assert.deepEqual(
    glyphs.map((c) => [c.start, c.duration]),
    [
      [90, 160],
      [1580, 1170],
    ],
  );
  const shown = (t) =>
    glyphs
      .filter((c) => c.start <= t)
      .map((c) => c.ch)
      .join('');
  assert.deepEqual([0, 90, 1579, 1580, 120].map(shown), ['', '摘', '摘', '摘星', '摘']);
});
test('中文词组在词内分拍，英文单词保持完整', () => {
  const glyphs = cues('星河 Go', [
    { text: '星河', startMs: 1000, endMs: 1900 },
    { text: 'Go', startMs: 2450, endMs: 3200, spaceBefore: true },
  ]);
  assert.deepEqual(
    glyphs.map((c) => c.start),
    [0, 450, 1450, 1450],
  );
});
test('无逐字信息时按字素分配句长，空格不占拍，组合字符不拆开', () => {
  const glyphs = cues('a\u0301 🌌 星');
  assert.deepEqual(
    glyphs.map((c) => [c.ch, c.start]),
    [
      ['a\u0301', 0],
      ['🌌', 1000],
      ['星', 2000],
    ],
  );
});
test('错位和越界时间降级到句内分配，末字仍在下一句之前抵达', () => {
  for (const words of [
    [{ text: '月', startMs: 1800, endMs: 2100 }],
    [{ text: '银河', startMs: 4300, endMs: 4400 }],
  ])
    assert.deepEqual(
      cues('银河', words).map((c) => c.start),
      [0, 1500],
    );
});

function loadFeature(name, deps = {}) {
  const body = fs.readFileSync(path.join(__dirname, '../src/ui/', name + '.ts'), 'utf8');
  const exports = {};
  new Function(
    'exports',
    'require',
    ts.transpileModule(body, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText,
  )(exports, (id) => deps[id]);
  return exports;
}
const { createFocusPicker } = loadFeature('zhaixingFocus', { './keywords': loadFeature('keywords') });
function focus(title, texts) {
  const lines = texts.map((text) => ({ text, words: [], timeMs: 1000, durationMs: 3000 }));
  const pick = createFocusPicker({ title, lines });
  const letters = api.stellarCues(lines[0]);
  const range = pick(texts[0], letters);
  return range
    ? letters
        .slice(range.from, range.to)
        .map((c) => c.ch)
        .join('')
    : '';
}
test('摘星优先突出歌名，跨空格和表情时仍对准字形', () => {
  assert.equal(focus('银河', ['🌌 我从银河摘下一颗星']), '银河');
  assert.equal(focus('Moonlight', ['in the Moonlight I dream']), 'Moonlight');
});
test('摘星识别反复出现的整词并跳过虚词', () => {
  assert.equal(focus('', ['a lonely station with starlight', 'starlight echoes']), 'starlight');
  assert.equal(focus('', ['我和你']), '');
  assert.equal(focus('', ['让它沿着夜色飞向你']), '夜色');
  assert.equal(focus('', ['作曲：银河']), '');
});
