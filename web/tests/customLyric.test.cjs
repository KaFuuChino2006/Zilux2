'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

/** 把 `web/src/online/customLyric.ts` 转译后跑在 vm 里（无浏览器依赖的纯函数模块）。 */
function load() {
  const file = path.join(__dirname, '..', 'src', 'online', 'customLyric.ts');
  const source = fs.readFileSync(file, 'utf8');
  const js = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
    fileName: file,
  }).outputText;
  const exports = {};
  const module = { exports };
  // 真实加载 `./lrc`（customLyric 会调用其中的 parseLrc）。
  const requireStub = (specifier) => {
    if (specifier === './lrc' || specifier.endsWith('/lrc')) {
      const lrcFile = path.join(__dirname, '..', 'src', 'online', 'lrc.ts');
      const lrcJs = ts.transpileModule(fs.readFileSync(lrcFile, 'utf8'), {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
        fileName: lrcFile,
      }).outputText;
      const lrcExports = {};
      const lrcModule = { exports: lrcExports };
      new Function('exports', 'require', 'module', lrcJs)(lrcExports, () => ({}), lrcModule);
      return lrcModule.exports;
    }
    throw new Error(`unexpected require: ${specifier}`);
  };
  new Function('exports', 'require', 'module', js)(exports, requireStub, module);
  return module.exports;
}

const mod = load();

test('parseCustomTime：分:秒、小数、方括号、全角、纯秒数', () => {
  const { parseCustomTime, formatCustomTime } = mod;
  assert.strictEqual(parseCustomTime('01:23.45'), 83450);
  assert.strictEqual(parseCustomTime('00:00.00'), 0);
  assert.strictEqual(parseCustomTime('00:05'), 5000);
  assert.strictEqual(parseCustomTime('1:02:03'), 62030, 'mm:ss:xx 风格的百分秒');
  assert.strictEqual(parseCustomTime('[00:12.5]'), 12500, '1 位小数按十分位补齐');
  assert.strictEqual(parseCustomTime(' 00:01.234 '), 1234, '3 位小数直接作毫秒');
  assert.strictEqual(parseCustomTime('01：02．05'), 62050, '全角冒号/句点兼容中文输入法');
  assert.strictEqual(parseCustomTime('83.45'), 83450, '纯秒数');
  assert.strictEqual(parseCustomTime('0'), 0);
  assert.strictEqual(parseCustomTime(''), null);
  assert.strictEqual(parseCustomTime('   '), null);
  assert.strictEqual(parseCustomTime('aa:bb'), null);
  assert.strictEqual(parseCustomTime('00:60.00'), null, '秒数必须小于 60');
  assert.strictEqual(parseCustomTime('-5'), null);
  assert.strictEqual(parseCustomTime('1:2:3:4'), null);

  assert.strictEqual(formatCustomTime(0), '00:00.00');
  assert.strictEqual(formatCustomTime(83450), '01:23.45');
  assert.strictEqual(formatCustomTime(61000), '01:01.00');
  assert.strictEqual(formatCustomTime(59999), '01:00.00', '按 10ms 四舍五入进位');
  assert.strictEqual(formatCustomTime(3_600_000), '60:00.00');
  assert.strictEqual(formatCustomTime(-10), '00:00.00');
  assert.strictEqual(formatCustomTime(Number.NaN), '00:00.00');
  assert.strictEqual(formatCustomTime(Number.POSITIVE_INFINITY), '00:00.00');

  // 往返：格式化的文本能被 parseCustomTime 读回同一个 10ms 对齐值
  for (const ms of [0, 10, 1000, 83450, 599990, 3_599_990]) {
    assert.strictEqual(parseCustomTime(formatCustomTime(ms)), Math.round(ms / 10) * 10, `往返 ${ms}`);
  }
});

test('LRC 时间标签与时间轴刻度格式', () => {
  const { formatLrcTime, formatRulerTime } = mod;
  assert.strictEqual(formatLrcTime(83450), '[01:23.45]');
  assert.strictEqual(formatLrcTime(0), '[00:00.00]');
  assert.strictEqual(formatRulerTime(0), '0:00');
  assert.strictEqual(formatRulerTime(61000), '1:01');
  assert.strictEqual(formatRulerTime(125_999), '2:05');
  assert.strictEqual(formatRulerTime(-5), '0:00');
  assert.strictEqual(formatRulerTime(Number.NaN), '0:00');
});

test('normalizeCustomLines：清洗、10ms 取整、稳定排序、同时间错开 10ms', () => {
  const { normalizeCustomLines } = mod;
  const input = [
    { timeMs: 5000, text: '  first\nline  ', translation: ' 译\t文 ' },
    { timeMs: 4996, text: 'second' },
    { timeMs: -20, text: 'third', translation: '   ' },
    { timeMs: 100, text: '   ' },
    { timeMs: 4999, text: '   ' },
  ];
  const snapshot = JSON.parse(JSON.stringify(input));
  const out = normalizeCustomLines(input);
  assert.deepStrictEqual(input, snapshot, '不能改动传入的数组');
  assert.deepStrictEqual(out, [
    { timeMs: 0, text: 'third' },
    { timeMs: 5000, text: 'first line', translation: '译 文' },
    { timeMs: 5010, text: 'second' },
  ]);
  assert.strictEqual(Object.prototype.hasOwnProperty.call(out[0], 'translation'), false, '空译文不保留键');
});

test('normalizeCustomLines：同时间戳的首行主歌词与多行连续顺延', () => {
  const { normalizeCustomLines } = mod;
  const out = normalizeCustomLines([
    { timeMs: 1000, text: 'A' },
    { timeMs: 1000, text: 'B' },
    { timeMs: 1003, text: 'C' },
    { timeMs: 2004, text: 'D' },
  ]);
  assert.deepStrictEqual(out, [
    { timeMs: 1000, text: 'A' },
    { timeMs: 1010, text: 'B' },
    { timeMs: 1020, text: 'C' },
    { timeMs: 2000, text: 'D' },
  ]);
});

test('parseCustomLyricText：空内容与只有元数据的输入返回空数组', () => {
  const { parseCustomLyricText } = mod;
  assert.deepStrictEqual(parseCustomLyricText(''), []);
  assert.deepStrictEqual(parseCustomLyricText('   \n\t\n'), []);
  assert.deepStrictEqual(parseCustomLyricText(null), []);
  assert.deepStrictEqual(parseCustomLyricText('[ti:标题]\n[ar:歌手]\n[by:someone]'), []);
  assert.deepStrictEqual(parseCustomLyricText('[00:01.00]\n[00:02.00]   '), []);
});

test('parseCustomLyricText：LRC 基础解析、BOM/CRLF 兼容', () => {
  const { parseCustomLyricText } = mod;
  const raw = '\uFEFF[ti:Song]\r\n[ar:Artist]\r\n[00:01.00]Hello\r\n[00:05.50]World\r\n';
  assert.deepStrictEqual(parseCustomLyricText(raw), [
    { timeMs: 1000, text: 'Hello' },
    { timeMs: 5500, text: 'World' },
  ]);
});

test('parseCustomLyricText：LRC 同时间戳第二行识别为翻译，重复原文不顺延为译文', () => {
  const { parseCustomLyricText } = mod;
  const bilingual = '[00:01.00]Hello\n[00:01.00]你好\n[00:05.50]World\n[00:05.50]世界';
  assert.deepStrictEqual(parseCustomLyricText(bilingual), [
    { timeMs: 1000, text: 'Hello', translation: '你好' },
    { timeMs: 5500, text: 'World', translation: '世界' },
  ]);
  const duplicated = '[00:02.00]La la\n[00:02.00]La la\n[00:04.00]Next';
  assert.deepStrictEqual(parseCustomLyricText(duplicated), [
    { timeMs: 2000, text: 'La la' },
    { timeMs: 2010, text: 'La la' },
    { timeMs: 4000, text: 'Next' },
  ]);
  // 一行多时间戳（副歌复用）应展开成多行
  const repeated = '[00:01.00][00:10.00]Chorus\n[00:05.00]Verse';
  assert.deepStrictEqual(parseCustomLyricText(repeated), [
    { timeMs: 1000, text: 'Chorus' },
    { timeMs: 5000, text: 'Verse' },
    { timeMs: 10000, text: 'Chorus' },
  ]);
  // 未排序的 LRC 要按时间排好
  const unsorted = '[00:08.00]C\n[00:02.00]A\n[00:05.00]B';
  assert.deepStrictEqual(
    parseCustomLyricText(unsorted).map((l) => [l.timeMs, l.text]),
    [[2000, 'A'], [5000, 'B'], [8000, 'C']],
  );
});

test('parseCustomLyricText：SRT 字幕取开始时间，多行正文首行作歌词其余合并为翻译', () => {
  const { parseCustomLyricText } = mod;
  const srt = [
    '1',
    '00:00:01,500 --> 00:00:03,000',
    '<i>Hello</i> world',
    '',
    '2',
    '00:00:05,250 --> 00:00:07,000',
    '你好',
    '世界',
    '&nbsp;',
    '',
  ].join('\r\n');
  assert.deepStrictEqual(parseCustomLyricText(srt), [
    { timeMs: 1500, text: 'Hello world' },
    { timeMs: 5250, text: '你好', translation: '世界' },
  ]);
  const withHours = '00:01:02,500 --> 00:01:04,000\n歌词\nlyrics\n\n00:01:05.000 --> 00:01:06.000\n第二句\n';
  assert.deepStrictEqual(parseCustomLyricText(withHours), [
    { timeMs: 62500, text: '歌词', translation: 'lyrics' },
    { timeMs: 65000, text: '第二句' },
  ]);
});

test('parseCustomLyricText：纯文本按歌曲时长均匀铺开时间', () => {
  const { parseCustomLyricText } = mod;
  const plain = '第一句\n\n第二句\n第三句\n';
  assert.deepStrictEqual(parseCustomLyricText(plain), [
    { timeMs: 0, text: '第一句' },
    { timeMs: 4000, text: '第二句' },
    { timeMs: 8000, text: '第三句' },
  ]);
  assert.deepStrictEqual(parseCustomLyricText('一\n二\n三\n四', { durationMs: 10000 }), [
    { timeMs: 0, text: '一' },
    { timeMs: 2500, text: '二' },
    { timeMs: 5000, text: '三' },
    { timeMs: 7500, text: '四' },
  ]);
  // 时长太短时每句至少间隔 500ms，仍按 10ms 对齐
  assert.deepStrictEqual(parseCustomLyricText('一\n二\n三\n四', { durationMs: 1200 }), [
    { timeMs: 0, text: '一' },
    { timeMs: 500, text: '二' },
    { timeMs: 1000, text: '三' },
    { timeMs: 1500, text: '四' },
  ]);
  // 无效时长退回默认 4 秒间隔
  assert.deepStrictEqual(
    parseCustomLyricText('甲\n乙', { durationMs: -1 }).map((l) => l.timeMs),
    [0, 4000],
  );
  // 纯文本里的元数据行要忽略
  const withMeta = '[ti:标题]\n[ar:歌手]\n[by:someone]\n正文一\n正文二';
  assert.deepStrictEqual(parseCustomLyricText(withMeta), [
    { timeMs: 0, text: '正文一' },
    { timeMs: 4000, text: '正文二' },
  ]);
  // 单行纯文本
  assert.deepStrictEqual(parseCustomLyricText('只有一句'), [{ timeMs: 0, text: '只有一句' }]);
});

test('serializeCustomLrc：元数据、双译文行、清洗元数据中的方括号与换行', () => {
  const { serializeCustomLrc } = mod;
  const text = serializeCustomLrc(
    [
      { timeMs: 5500, text: 'World' },
      { timeMs: 1000, text: 'Hello', translation: '你好' },
      { timeMs: 3000, text: '   ' },
    ],
    { title: 'A[B]C\ntitle', artist: 'Artist', album: '  Album  ' },
  );
  assert.strictEqual(
    text,
    [
      '[ti:A B C title]',
      '[ar:Artist]',
      '[al:Album]',
      '[by:Zilux2]',
      '[offset:0]',
      '[00:01.00]Hello',
      '[00:01.00]你好',
      '[00:05.50]World',
      '',
    ].join('\n'),
  );
  // 不传元数据时不输出 [ti]/[ar]/[al]，但保留软件标记与 offset
  const plain = serializeCustomLrc([{ timeMs: 10, text: 'A' }]);
  assert.strictEqual(plain, '[by:Zilux2]\n[offset:0]\n[00:00.01]A\n');
  assert.strictEqual(serializeCustomLrc([]), '[by:Zilux2]\n[offset:0]\n');
});

test('导出的 LRC 能原样导回（含翻译）', () => {
  const { serializeCustomLrc, parseCustomLyricText, normalizeCustomLines } = mod;
  const lines = normalizeCustomLines([
    { timeMs: 0, text: '前奏旁白' },
    { timeMs: 12340, text: '第一句', translation: 'First line' },
    { timeMs: 3599999, text: '最后一句' },
  ]);
  const lrc = serializeCustomLrc(lines, { title: 'Song', artist: 'Artist' });
  assert.deepStrictEqual(parseCustomLyricText(lrc), lines);
});

test('静态检查：歌词模块接入自定义歌词分支，界面挂载编辑器', () => {
  const lyricsSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'ui', 'lyrics.ts'), 'utf8');
  const pickerSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'ui', 'lyricPicker.ts'), 'utf8');
  const editorSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'ui', 'customLyricEditor.ts'), 'utf8');
  const has = (source, pattern, message) => assert.ok(pattern.test(source), message);
  has(lyricsSrc, /localStorage\.setItem\(CUSTOM_KEY/, '自定义歌词需落 localStorage（按曲目 key 区分）');
  has(lyricsSrc, /export function customLyricActiveOf/, '缺少 customLyricActiveOf');
  has(lyricsSrc, /export function saveCustomLyricDraft/, '缺少 saveCustomLyricDraft');
  has(lyricsSrc, /export function applyCustomLyric/, '缺少 applyCustomLyric');
  has(lyricsSrc, /manualLyricLabel = '自定义歌词'/, '自定义歌词源标记');
  has(pickerSrc, /id: 'custom', label: '自定义歌词'/, '歌词匹配弹窗缺少自定义歌词标签页');
  has(pickerSrc, /createCustomLyricEditor\(/, '歌词匹配弹窗未挂载编辑器');
  has(editorSrc, /import '\.\.\/styles\/custom-lyric\.css'/, '编辑器未引入样式');
  has(editorSrc, /serializeCustomLrc\(/, '编辑器未接入 LRC 导出');
});

test('逐词：拆词后的词时间按区间均分且首尾正确', () => {
  const { spreadCustomWords, joinCustomWords } = mod;
  const words = spreadCustomWords(
    [
      { text: 'Hello', timeMs: 0 },
      { text: 'world', timeMs: 0, spaceBefore: true },
      { text: '你好', timeMs: 0, spaceBefore: true },
      { text: '！', timeMs: 0 },
    ],
    1000,
    5000,
  );
  assert.deepStrictEqual(words, [
    { text: 'Hello', timeMs: 1000 },
    { text: 'world', timeMs: 2000, spaceBefore: true },
    { text: '你好', timeMs: 3000, spaceBefore: true },
    { text: '！', timeMs: 4000 },
  ]);
  assert.strictEqual(joinCustomWords(words), 'Hello world 你好！');
  // 开始时间按 10ms 对齐；空内容返回空
  assert.strictEqual(spreadCustomWords(words, 1004, 5000)[0].timeMs, 1000);
  assert.deepStrictEqual(spreadCustomWords([], 0, 1000), []);
  assert.deepStrictEqual(spreadCustomWords([{ text: '  ', timeMs: 0 }], 0, 1000), []);
});

test('逐词：自动分词能拼回原文，均匀铺开时间', () => {
  const { splitCustomWords, joinCustomWords, tokenizeCustomText } = mod;
  for (const text of ['Hello world, again', '今天天气很好，我们一起唱歌吧！', 'one two three four']) {
    const tokens = tokenizeCustomText(text);
    assert.ok(tokens.length > 0, `应能分词：${text}`);
    const words = splitCustomWords(text, 2000, 6000);
    assert.ok(words.length >= 2, `至少拆成两个词：${text}`);
    assert.strictEqual(words[0].timeMs, 2000);
    assert.ok(words.every((w) => w.timeMs >= 2000 && w.timeMs < 6000));
    for (let i = 1; i < words.length; i++) assert.ok(words[i].timeMs >= words[i - 1].timeMs);
    assert.strictEqual(joinCustomWords(words).replace(/\s+/g, ''), text.replace(/\s+/g, ''));
  }
  assert.deepStrictEqual(splitCustomWords('   ', 0, 1000), []);
  // 英文拆词保留词间空格，标点附着在前一个词上
  const en = tokenizeCustomText('Hello world, again');
  assert.deepStrictEqual(en.map((t) => t.text), ['Hello', 'world,', 'again']);
  assert.deepStrictEqual(en.map((t) => t.spaceBefore), [false, true, true]);
});

test('逐词：normalizeCustomLines 保留并约束词时间', () => {
  const { normalizeCustomLines, joinCustomWords } = mod;
  const lines = normalizeCustomLines([
    {
      timeMs: 1000,
      text: 'Hello world!',
      words: [
        { text: 'Hello', timeMs: 1500 },
        { text: 'world', timeMs: 1200, spaceBefore: true },
        { text: '!', timeMs: 9000 },
      ],
    },
    { timeMs: 2500, text: '下一句' },
  ]);
  assert.strictEqual(lines.length, 2);
  const [first, second] = lines;
  assert.strictEqual(first.text, 'Hello world!');
  assert.deepStrictEqual(first.words, [
    { text: 'Hello', timeMs: 1500 },
    { text: 'world', timeMs: 1500, spaceBefore: true },
    { text: '!', timeMs: 2490 },
  ]);
  assert.strictEqual(joinCustomWords(first.words), 'Hello world!');
  assert.strictEqual(second.words, undefined);

  // 词文本拼不回整行歌词时丢弃逐词信息，保留整行文本
  const mismatch = normalizeCustomLines([
    { timeMs: 500, text: '你好世界', words: [{ text: '你好', timeMs: 500 }, { text: '地球', timeMs: 900 }] },
  ]);
  assert.strictEqual(mismatch[0].text, '你好世界');
  assert.strictEqual(mismatch[0].words, undefined);

  // 按时间排序后词跟随移动；最后一行的词夹在默认行窗（4.2s）内
  const sorted = normalizeCustomLines([
    {
      timeMs: 4000,
      text: '后面',
      words: [
        { text: '后', timeMs: 9900 },
        { text: '面', timeMs: 10000 },
      ],
    },
    { timeMs: 800, text: '前面' },
  ]);
  assert.deepStrictEqual(sorted.map((l) => l.text), ['前面', '后面']);
  assert.deepStrictEqual(sorted[1].words, [
    { text: '后', timeMs: 8190 },
    { text: '面', timeMs: 8190 },
  ]);

  // 不修改传入对象
  const input = [
    { timeMs: 1000, text: 'A B', words: [{ text: 'A', timeMs: 1300 }, { text: 'B', timeMs: 1100, spaceBefore: true }] },
  ];
  const snapshot = JSON.stringify(input);
  normalizeCustomLines(input);
  assert.strictEqual(JSON.stringify(input), snapshot);
});

test('逐词：增强 LRC 导出后能原样导回', () => {
  const { serializeCustomLrc, parseCustomLyricText, normalizeCustomLines, splitCustomWords } = mod;
  const lines = normalizeCustomLines([
    {
      timeMs: 1000,
      text: 'Hello world, 你好！',
      words: [
        { text: 'Hello', timeMs: 1000 },
        { text: 'world,', timeMs: 1600, spaceBefore: true },
        { text: '你好！', timeMs: 2300, spaceBefore: true },
      ],
    },
    { timeMs: 5000, text: '下一句', translation: 'Next line' },
  ]);
  const lrc = serializeCustomLrc(lines);
  assert.ok(lrc.includes('[00:01.00]<00:01.00>Hello <00:01.60>world, <00:02.30>你好！\n'), lrc);
  assert.ok(lrc.includes('[00:05.00]下一句\n[00:05.00]Next line\n'), lrc);
  assert.deepStrictEqual(parseCustomLyricText(lrc), lines);

  // 纯文本导入 + 手工拆词后再导出/导回
  const plain = parseCustomLyricText('第一句\n第二句', { durationMs: 8000 });
  assert.deepStrictEqual(plain.map((line) => line.timeMs), [0, 4000]);
  const withWords = normalizeCustomLines(
    plain.map((line, index) => (index === 0 ? { ...line, words: splitCustomWords(line.text, line.timeMs, 4000) } : line)),
  );
  assert.ok(Array.isArray(withWords[0].words) && withWords[0].words.length > 0);
  assert.deepStrictEqual(parseCustomLyricText(serializeCustomLrc(withWords)), withWords);
});

test('静态检查：编辑器具备逐词编辑与可缩放时间轴，样式与界面控件对应', () => {
  const editorSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'ui', 'customLyricEditor.ts'), 'utf8');
  const cssSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'styles', 'custom-lyric.css'), 'utf8');
  const hasEditor = (pattern, message) => assert.ok(pattern.test(editorSrc), message);
  const hasCss = (pattern, message) => assert.ok(pattern.test(cssSrc), message);
  hasEditor(/import \{[^}]*splitCustomWords[^}]*\} from '\.\.\/online\/customLyric'/, '编辑器未引入逐词拆分');
  hasEditor(/import \{[^}]*spreadCustomWords[^}]*\} from '\.\.\/online\/customLyric'/, '编辑器未引入逐词均分');
  hasEditor(/const MIN_VIEW_SPAN_MS = \d+;/, '时间轴缺少最小可视跨度');
  hasEditor(/zoomAtRatio\(/, '缺少以鼠标为锚的缩放');
  hasEditor(/panByPixels\(/, '缺少拖动平移');
  hasEditor(/addEventListener\('wheel'/, '时间轴缺少滚轮缩放/平移');
  hasEditor(/addEventListener\('dblclick'/, '时间轴缺少双击适应');
  hasEditor(/data-word-key/, '词标记缺少稳定的数据键');
  hasEditor(/cl-tl-word/, '缺少时间轴词标记');
  hasEditor(/cl-words-row/, '缺少行内逐词编辑区');
  hasEditor(/cl-word-card/, '缺少右侧词编辑卡片');
  hasCss(/\.cl-tl-stage\{/, '缺少时间轴舞台样式');
  hasCss(/\.cl-tl-line\{/, '缺少行标记样式');
  hasCss(/\.cl-tl-word\{/, '缺少词标记样式');
  hasCss(/\.cl-tl-head\{/, '缺少播放头样式');
  hasCss(/\.cl-tl-mini\{/, '缺少时间轴缩略概览样式');
  hasCss(/\.cl-word\{/, '缺少行内词块样式');
  hasCss(/\.cl-word-card|\.cl-word-body\{/, '缺少词卡片样式');
});

test('静态检查：编辑器具备撤回 / 回撤（历史快照、合并、快捷键与工具栏）', () => {
  const root = path.join(__dirname, '..');
  const editorSrc = fs.readFileSync(path.join(root, 'src', 'ui', 'customLyricEditor.ts'), 'utf8');
  const domSrc = fs.readFileSync(path.join(root, 'src', 'ui', 'dom.ts'), 'utf8');
  const cssSrc = fs.readFileSync(path.join(root, 'src', 'styles', 'custom-lyric.css'), 'utf8');
  const hasEditor = (pattern, message) => assert.ok(pattern.test(editorSrc), message);
  hasEditor(/const HISTORY_LIMIT = \d+;/, '缺少历史上限常量');
  hasEditor(/const HISTORY_MERGE_MS = \d+;/, '缺少连续编辑合并窗口');
  hasEditor(/interface EditorSnapshot\b/, '缺少编辑器历史快照类型');
  hasEditor(/makeBtn\('撤回', 'undo', 'cl-undo'/, '工具栏缺少撤回按钮');
  hasEditor(/makeBtn\('回撤', 'redo', 'cl-redo'/, '工具栏缺少回撤按钮');
  hasEditor(/function noteEdit\(label: string, mergeKey: string \| null = null\)/, '缺少统一的编辑记账入口 noteEdit');
  hasEditor(/function undo\(\)/, '缺少 undo 实现');
  hasEditor(/function redo\(\)/, '缺少 redo 实现');
  hasEditor(/function rebaseCurrentHistory\(\)/, '保存并应用后需要重设历史基线');
  hasEditor(/function syncCurrentHistoryBaseline\(\)/, '撤销恢复后需要同步历史基线的保存状态');
  hasEditor(/redoBtn\.dataset\.historyAhead\s*=/, '回撤按钮需记录可回撤步数');
  hasEditor(/noteEdit\('清空自定义歌词'\)/, '清空歌词需要进入历史');
  hasEditor(/onWindowKeyDown/, '缺少键盘快捷键处理');
  hasEditor(/Ctrl\+Z/, '快捷键提示缺少 Ctrl+Z');
  hasEditor(/Ctrl\+Y/, '快捷键提示缺少 Ctrl+Y');
  hasEditor(/已撤回：/, '撤回后缺少提示');
  hasEditor(/已回撤：/, '回撤后缺少提示');
  hasEditor(/\.cl-undo[^']*',[^\n]*撤回|title = canUndo/, '撤回按钮需随历史状态启用/禁用');
  assert.ok(/undo:/.test(domSrc) && /redo:/.test(domSrc), '图标表缺少撤回 / 回撤图标');
  assert.ok(/\.cl-tool-sep\{/.test(cssSrc), '缺少工具栏分隔线样式');
  assert.ok(/\.cl-btn:disabled\{[^}]*not-allowed/.test(cssSrc), '禁用按钮需要可辨识的样式');
});

test('带逐词时间的行可直接修改整行歌词与行时间（保留未改动词、改动片段重新分词定时）', () => {
  const { tokenizeCustomText, spreadCustomWords, joinCustomWords } = mod;
  // 改动片段「月光的旅途」从原「星光」的开始时间 18100ms 起，到下一行 23000ms 之前重新均分
  const tokens = tokenizeCustomText('月光的旅途');
  assert.ok(tokens.length >= 2, '改动片段应被重新分词');
  const spread = spreadCustomWords(tokens, 18100, 23000);
  assert.strictEqual(spread[0].timeMs, 18100);
  assert.ok(spread.every((word, index) => index === 0 || word.timeMs > spread[index - 1].timeMs), '重新分配的词时间应递增');
  assert.ok(spread[spread.length - 1].timeMs < 23000, '词时间不应越过下一行');
  assert.strictEqual(joinCustomWords(spread).replace(/\s+/g, ''), '月光的旅途');

  const root = path.join(__dirname, '..');
  const editorSrc = fs.readFileSync(path.join(root, 'src', 'ui', 'customLyricEditor.ts'), 'utf8');
  const cssSrc = fs.readFileSync(path.join(root, 'src', 'styles', 'custom-lyric.css'), 'utf8');
  const hasEditor = (pattern, message) => assert.ok(pattern.test(editorSrc), message);
  hasEditor(/import \{[^}]*tokenizeCustomText[^}]*\} from '\.\.\/online\/customLyric'/, '编辑器未引入重新分词');
  hasEditor(/const LIVE_TIME_RE = /, '缺少完整时间格式的实时校验');
  hasEditor(/function renderWordChips\(/, '缺少词块列表渲染函数');
  hasEditor(/function reconcileWordsOnTextEdit\(/, '缺少整行文字修改后的词块对账逻辑');
  hasEditor(/lineEndForSplit\(row\)/, '改动片段的时间上限应取下一行起点或默认行窗口');
  hasEditor(/noteEdit\('修改歌词文本', `line-text:\$\{row\.key\}`\)/, '整行文字修改需进入撤回历史');
  hasEditor(/line-time:\$\{row\.key\}`, '修改行时间'/, '行时间输入需按行合并撤回并整体平移词时间');
  assert.ok(!/lyricInput\.readOnly\s*=/.test(editorSrc), '带词行的歌词输入框不应再被设为只读');
  assert.ok(!/classList\.add\('is-locked'\)/.test(editorSrc), '带词行的歌词输入框不应再被锁定样式');
  assert.ok(!/\.cl-lyric\.is-locked/.test(cssSrc), '样式表不应保留锁定整行歌词的规则');
});

test('歌词弹窗在任意窗口模式下都于视口内水平、垂直居中', () => {
  const root = path.join(__dirname, '..');
  const appCss = fs.readFileSync(path.join(root, 'src', 'styles', 'app.css'), 'utf8');
  const clCss = fs.readFileSync(path.join(root, 'src', 'styles', 'custom-lyric.css'), 'utf8');
  assert.ok(
    /\.lyric-picker\{inset:0;align-items:center;justify-content:center;padding:16px 18px;/.test(appCss),
    '歌词弹窗容器应始终占满视口并水平、垂直居中',
  );
  assert.ok(!/\.lyric-picker\{inset:auto 0 0/.test(appCss), '歌词弹窗不应再贴底定位');
  assert.ok(
    /@media\(max-width:900px\)\{\.lyric-picker\{padding:12px 10px\}/.test(appCss),
    '窄屏下歌词弹窗应保留四周内边距',
  );
  assert.ok(
    /\.lyric-picker\.is-custom \.lp-panel\{width:min\(1320px,95vw\);height:min\(90vh,840px\);max-height:calc\(100vh - 32px\)\}/.test(clCss),
    '自定义歌词面板高度应限制在视口内',
  );
  assert.ok(
    /\.lyric-picker\.is-custom \.lp-panel\{width:95vw;height:88vh;max-height:calc\(100vh - 24px\)\}/.test(clCss),
    '窄屏下自定义歌词面板高度应限制在视口内',
  );
});
