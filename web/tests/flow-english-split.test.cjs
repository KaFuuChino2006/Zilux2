const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const vm = require('node:vm');
const src = path.resolve(__dirname, '../src');

function load(file) {
  const code = fs.readFileSync(file + '.ts', 'utf8');
  const { outputText } = ts.transpileModule(code, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const exports = {};
  vm.runInNewContext(outputText, { exports, require: id => load(path.resolve(path.dirname(file), id)) });
  return exports;
}

const lrc = load(path.join(src, 'online/lrc'));
const { scoreSong } = load(path.join(src, 'ui/letterStage/score'));

// 真实 QQ QRC 英文的两种空格写法：独立空白词（标题行）与挂在前一个词末尾（正文）。
const spacedToken = '[0,2380]Shape(0,476) (476,95)of(571,190) (761,95)You(856,286) (1142,95)-(1237,95) (1332,96)Ed(1428,190) (1618,95)Sheeran(1713,667)';
const trailingSpace = '[24530,2795]Take (24530,157)my (24687,255)hand (24942,537)stop (25479,319)put (25798,143)Van (25941,143)the (26084,191)Man (26275,143)on (26418,191)the (26609,205)jukebox(26814,511)';
const chinese = '[30000,2000]你(30000,300)好(30300,300)世(30600,300)界(30900,300)月(31200,300)亮(31500,300)';

const withSpaces = words => words.map((w, i) => `${i > 0 && w.spaceBefore ? ' ' : ''}${w.text}`).join('');
const scoreText = phrases => phrases.map(p => p.letters.map(g => `${g.spaceBefore ? ' ' : ''}${g.char}`).join('')).join('');

test('QRC 英文词间空格记到下一个词的 spaceBefore，两种写法都成立', () => {
  const [a] = lrc.parseQrcLyric(spacedToken);
  assert.equal(a.text, 'Shape of You - Ed Sheeran');
  assert.deepEqual(Array.from(a.words, w => w.text), ['Shape', 'of', 'You', '-', 'Ed', 'Sheeran']);
  assert.deepEqual(Array.from(a.words, w => !!w.spaceBefore), [false, true, true, true, true, true]);
  assert.equal(withSpaces(a.words), a.text);

  const [b] = lrc.parseQrcLyric(trailingSpace);
  assert.equal(b.text, 'Take my hand stop put Van the Man on the jukebox');
  assert.deepEqual(Array.from(b.words, w => w.text), ['Take', 'my', 'hand', 'stop', 'put', 'Van', 'the', 'Man', 'on', 'the', 'jukebox']);
  assert.deepEqual(Array.from(b.words, w => !!w.spaceBefore), [false, true, true, true, true, true, true, true, true, true, true]);
  assert.equal(withSpaces(b.words), b.text);
  assert.equal(b.words[0].startMs, 24530);
  assert.equal(b.words[10].endMs, 26814 + 511);
});

test('QRC 中文逐字不引入空格', () => {
  const [line] = lrc.parseQrcLyric(chinese);
  assert.equal(line.text, '你好世界月亮');
  assert.equal(line.words.length, 6);
  assert.ok(line.words.every(w => !w.spaceBefore));
});

test('拼合拆句：真实英文 QRC 行能拆成多条字幕，词间空格保留', () => {
  const lines = lrc.parseQrcLyric([spacedToken, trailingSpace].join('\n'));
  const song = {
    trackKey: 'qq:test', title: 'Shape of You', artist: 'Ed Sheeran',
    lines: lines.map(l => ({ text: l.text, timeMs: l.timeMs, durationMs: l.durationMs, words: l.words })),
  };
  const phrases = scoreSong(song, [], false, 'split', 5);
  const take = phrases.filter(p => p.startTime >= 24.5 && p.startTime < 26.8);
  assert.ok(take.length >= 2 && take.length <= 4, `expected 2-4 split captions, got ${take.length}`);
  assert.equal(scoreText(take), 'Take my hand stop put Van the Man on the jukebox');
  for (const p of take) {
    const text = p.letters.map(g => `${g.spaceBefore ? ' ' : ''}${g.char}`).join('').trim();
    assert.match(text, /^[A-Za-z]+(?: [A-Za-z]+)*$/, `caption should hold whole words: ${text}`);
  }
  const title = phrases.filter(p => p.startTime < 2.3);
  assert.ok(title.length >= 2, 'space-token style must split too');
  assert.equal(scoreText(title), 'Shape of You - Ed Sheeran');
});

test('拼合拆句：旧解析留下的逐字文档缺 spaceBefore 时按整行原文兜底', () => {
  const [b] = lrc.parseQrcLyric(trailingSpace);
  const legacyWords = b.words.map(w => ({ text: w.text, startMs: w.startMs, endMs: w.endMs }));
  const song = {
    trackKey: 'qq:test', title: '', artist: '',
    lines: [{ text: b.text, timeMs: b.timeMs, durationMs: b.durationMs, words: legacyWords }],
  };
  const phrases = scoreSong(song, [], false, 'split', 5);
  assert.ok(phrases.length >= 2, `expected split captions, got ${phrases.length}`);
  assert.equal(scoreText(phrases), b.text);
  for (const p of phrases) {
    const text = p.letters.map(g => `${g.spaceBefore ? ' ' : ''}${g.char}`).join('').trim();
    assert.match(text, /^[A-Za-z]+(?: [A-Za-z]+)*$/, `caption should hold whole words: ${text}`);
  }
});

test('拼合拆句：中文逐字仍按词拆且不加空格', () => {
  const [c] = lrc.parseQrcLyric(chinese);
  const song = {
    trackKey: 'qq:test', title: '', artist: '',
    lines: [{ text: c.text, timeMs: c.timeMs, durationMs: c.durationMs, words: c.words }],
  };
  const phrases = scoreSong(song, [], false, 'split', 5);
  assert.ok(phrases.length >= 2, `expected split captions, got ${phrases.length}`);
  assert.equal(scoreText(phrases), '你好世界月亮');
  assert.ok(phrases[0].letters.every(g => !g.spaceBefore));
});
