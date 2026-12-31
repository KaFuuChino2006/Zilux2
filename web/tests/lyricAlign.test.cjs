'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

/** 把 `web/src/online/lyricAlign.ts` 转译后在 Node 里运行（只依赖 localStorage 与可 stub 的 client）。 */
function load(fetchResult, opts = {}) {
  const file = path.join(__dirname, '..', 'src', 'online', 'lyricAlign.ts');
  const js = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
    fileName: file,
  }).outputText;
  const exports = {};
  const module = { exports };
  const requireStub = (specifier) => {
    if (specifier === './client' || specifier.endsWith('/client')) {
      return {
        api: async (apiPath, params, timeoutMs, method, payload) => {
          opts.calls?.push({ path: apiPath, params, timeoutMs, method, payload });
          return fetchResult;
        },
        isMockOnline: () => opts.mock === true,
        onlineReady: () => opts.onlineReady !== false,
      };
    }
    return {};
  };
  new Function('exports', 'require', 'module', js)(exports, requireStub, module);
  return module.exports;
}

function setStorage(value, mode = null, trust = null) {
  globalThis.window = {
    localStorage: {
      getItem: (key) => {
        if (key === 'zilux2.lyricAlign.enabled') return value;
        if (key === 'zilux2.lyricAlign.mode') return mode;
        if (key === 'zilux2.lyricAlign.trust') return trust;
        return null;
      },
      setItem: () => undefined,
    },
  };
}

function makeDoc() {
  return {
    kind: 'lrc',
    trackKey: 'netease:1',
    revision: 5,
    lines: [
      {
        timeMs: 1000,
        durationMs: 2000,
        text: '我们一起唱',
        translation: '',
        words: [
          { text: '我', startMs: 1000, endMs: 1400, synthetic: true },
          { text: '们', startMs: 1400, endMs: 1800, synthetic: true },
          { text: '一', startMs: 1800, endMs: 2200, synthetic: true },
          { text: '起', startMs: 2200, endMs: 2600, synthetic: true },
          { text: '唱', startMs: 2600, endMs: 3000, synthetic: true },
        ],
      },
      {
        timeMs: 4000,
        durationMs: 2000,
        text: 'hello world',
        translation: '',
        words: [
          { text: 'hello', startMs: 4000, endMs: 4700 },
          { text: 'world', startMs: 4700, endMs: 5400 },
        ],
      },
      {
        timeMs: 7000,
        durationMs: 2000,
        text: '没有词时间',
        translation: '',
        words: [],
      },
    ],
  };
}

function trusted(index, text, words, startMs, endMs) {
  return {
    index,
    trusted: true,
    confidence: 0.2,
    startMs,
    endMs,
    words: words.map(([word, start, end]) => ({ text: word, startMs: start, endMs: end, start: 0, end: 0 })),
  };
}

test('兜底模式只对没有真实逐字的歌词生效；仅用模型模式任何有歌词文本的文档都对齐', () => {
  const mod = load(null);
  const doc = makeDoc();
  // 只有均分占位逐字、没有真实逐字歌词的文档（兜底模式的对象）
  const lineOnly = { ...doc, lines: [doc.lines[0]] };
  setStorage('0');
  assert.equal(mod.needsAutoAlign(doc), false);
  setStorage('1');
  // 默认是兜底模式：已经有真实逐字歌词（平台 QRC/YRC 或跨平台匹配）的文档不交给模型
  assert.equal(mod.lyricAlignMode(), 'fallback');
  assert.equal(mod.needsAutoAlign(doc), false);
  // 没有真实逐字歌词的文档：兜底模式交给模型拆词
  assert.equal(mod.needsAutoAlign(lineOnly), true);
  // 平台自带真实逐字的文档，兜底模式下也不交给模型
  const qrc = { ...doc, kind: 'qrc' };
  assert.equal(mod.canAutoAlign(qrc), true);
  assert.equal(mod.needsAutoAlign(qrc), false);
  // 仅用模型模式：忽略平台/跨平台逐字，任何有歌词文本的文档都交给模型
  setStorage('1', 'only');
  assert.equal(mod.lyricAlignMode(), 'only');
  assert.equal(mod.needsAutoAlign(doc), true);
  assert.equal(mod.needsAutoAlign(lineOnly), true);
  assert.equal(mod.needsAutoAlign(qrc), true);
  // 已经对齐过的文档不再重复请求
  assert.equal(mod.needsAutoAlign({ ...doc, aligned: true }), false);
  // 用户的自定义歌词不受开关影响（逐词时间以编辑器保存的为准）
  assert.equal(mod.needsAutoAlign({ ...doc, custom: true }), false);
  // 没有歌词文本的文档不能对齐
  assert.equal(mod.canAutoAlign({ kind: 'none', trackKey: '', lines: [] }), false);
});

test('模型使用方式读写 localStorage，默认兜底', () => {
  const mod = load(null);
  const data = {};
  globalThis.window = {
    localStorage: {
      getItem: (key) => (key in data ? data[key] : null),
      setItem: (key, value) => {
        data[key] = String(value);
      },
    },
  };
  assert.equal(mod.lyricAlignMode(), 'fallback');
  mod.setLyricAlignMode('only');
  assert.equal(mod.lyricAlignMode(), 'only');
  mod.setLyricAlignMode('fallback');
  assert.equal(mod.lyricAlignMode(), 'fallback');
});

test('置信度过滤：默认开启走可信阈值，关闭后请求带 ignoreTrust', async () => {
  const calls = [];
  const mod = load(
    { ok: true, trackKey: 'netease:1', model: 'm', offsetMs: null, lines: [], stats: { trustedLines: 0, totalLines: 3, elapsedMs: 0, cached: false } },
    { calls },
  );
  const track = { source: 'netease', id: '1', title: 't', artist: 'a' };
  setStorage('1', 'only');
  assert.equal(mod.lyricAlignTrustEnabled(), true);
  await mod.requestLyricAlign(track, makeDoc());
  assert.equal(calls.length, 1);
  assert.equal('ignoreTrust' in calls[0].payload, false);
  setStorage('1', 'only', '0');
  assert.equal(mod.lyricAlignTrustEnabled(), false);
  await mod.requestLyricAlign(track, makeDoc());
  assert.equal(calls.length, 2);
  assert.equal(calls[1].payload.ignoreTrust, true);
});

test('对齐结果：可信行写入词时间，不可信行保留原有逐词时间', () => {
  const mod = load(null);
  const doc = makeDoc();
  const res = {
    ok: true,
    trackKey: 'netease:1',
    model: 'zilux2-lyric-align-v2',
    offsetMs: 0,
    lines: [
      trusted(0, '我们一起唱', [['我们', 1100, 1700], ['一起', 1700, 2300], ['唱', 2300, 3100]], 1100, 3100),
      { index: 1, trusted: false, confidence: 0.01, startMs: null, endMs: null, words: [] },
      { index: 2, trusted: false, confidence: 0, startMs: null, endMs: null, words: [] },
    ],
    stats: { trustedLines: 1, totalLines: 3, elapsedMs: 10, cached: false },
  };
  const out = mod.buildAlignedDoc(doc, res);
  assert.ok(out, '应返回新文档');
  assert.equal(out.aligned, true);
  assert.equal(out.align.model, 'zilux2-lyric-align-v2');
  assert.equal(out.align.trustedLines, 1);
  assert.ok(out.revision > doc.revision, '修订号要递增以触发歌词重绘');
  // 行级时间戳始终以原歌词为准：模型只补行内逐词时间，不能把行起点改到 1100
  assert.equal(out.lines[0].timeMs, 1000);
  assert.equal(out.lines[0].durationMs, 2000);
  // 词持续到下一个词开始，末词延续到本行窗口结束（原行 durationMs：1000+2000=3000）
  assert.deepEqual(
    out.lines[0].words.map((w) => [w.text, w.startMs, w.endMs]),
    [['我们', 1100, 1700], ['一起', 1700, 2300], ['唱', 2300, 3000]],
  );
  assert.equal(out.lines[0].words.some((w) => w.synthetic), false);
  // 不可信行：保留原有逐词时间（平台逐字原样保留，空词保持为空），不把整行打回整行显示
  assert.deepEqual(out.lines[1].words, [
    { text: 'hello', startMs: 4000, endMs: 4700 },
    { text: 'world', startMs: 4700, endMs: 5400 },
  ]);
  assert.deepEqual(out.lines[2].words, []);
  assert.equal(out.lines[1].text, 'hello world');
  // 原文档不被修改
  assert.equal(doc.lines[1].words.length, 2);
});

test('模型把行起点算偏（标题行被塞进前奏）时只夹取行内词时间，不改行时间、不破坏单调', () => {
  const mod = load(null);
  const doc = makeDoc();
  doc.lines.unshift({
    timeMs: 0,
    durationMs: 1,
    text: '歌名 - 歌手',
    translation: '',
    words: [],
  });
  // 模拟整曲无锚点 DP 的结果：标题行（原 timeMs=1）被对齐到 6760ms，词也落在后面；
  // 后续可信行整体比官方时间晚 600ms。
  const res = {
    ok: true,
    trackKey: 'netease:1',
    model: 'm',
    offsetMs: null,
    lines: [
      trusted(0, '歌名 - 歌手', [['歌名 - 歌手', 6760, 7400]], 6760, 7400),
      trusted(1, '我们一起唱', [['我们', 1600, 2200], ['一起', 2200, 2800], ['唱', 2800, 3600]], 1600, 3600),
      { index: 2, trusted: false, confidence: 0, startMs: null, endMs: null, words: [] },
      { index: 3, trusted: false, confidence: 0, startMs: null, endMs: null, words: [] },
    ],
    stats: { trustedLines: 2, totalLines: 4, elapsedMs: 10, cached: false },
  };
  const out = mod.buildAlignedDoc(doc, res);
  assert.ok(out);
  // 标题行的模型时间 6760 远在本行窗口（0..1ms）之外 → 该行保留原样，时间仍是 0
  assert.equal(out.lines[0].timeMs, 0);
  assert.deepEqual(out.lines[0].words, []);
  // 行时间保持单调递增，原 LRC 时间戳不被改写
  const times = out.lines.map((line) => line.timeMs);
  for (let i = 1; i < times.length; i += 1) assert.ok(times[i] > times[i - 1], `line ${i} time regressed: ${times}`);
  assert.equal(out.lines[1].timeMs, 1000);
  // 词被夹进本行窗口 [1000, 3000]，且首词不会早于行起点、末词不越过行尾
  for (const word of out.lines[1].words) {
    assert.ok(word.startMs >= 1000 && word.startMs < 3000, `word start out of window: ${word.text}@${word.startMs}`);
    assert.ok(word.endMs <= 3000 && word.endMs > word.startMs);
  }
  // 不可信行保持原逐词时间
  assert.deepEqual(out.lines[2].words, [
    { text: 'hello', startMs: 4000, endMs: 4700 },
    { text: 'world', startMs: 4700, endMs: 5400 },
  ]);
});

test('模型把首词放到行尾之后（对错行）时整行不采纳', () => {
  const mod = load(null);
  const doc = makeDoc();
  const res = {
    ok: true,
    trackKey: 'netease:1',
    model: 'm',
    offsetMs: null,
    lines: [trusted(0, '我们一起唱', [['我们', 3500, 4000], ['一起', 4000, 4500], ['唱', 4500, 5000]], 3500, 5000)],
    stats: { trustedLines: 1, totalLines: 3, elapsedMs: 1, cached: false },
  };
  assert.equal(mod.buildAlignedDoc(doc, res), null);
});

test('0 行可信时返回 null，保持原歌词不变', () => {
  const mod = load(null);
  const doc = makeDoc();
  const res = {
    ok: true,
    trackKey: 'netease:1',
    model: 'zilux2-lyric-align-v2',
    offsetMs: null,
    lines: doc.lines.map((_, index) => ({
      index, trusted: false, confidence: 0, startMs: null, endMs: null, words: [],
    })),
    stats: { trustedLines: 0, totalLines: 3, elapsedMs: 10, cached: false },
  };
  assert.equal(mod.buildAlignedDoc(doc, res), null);
  // 原本有逐词时间的行不受影响
  assert.equal(doc.lines[0].words.length, 5);
  assert.equal(doc.lines[1].words.length, 2);
});

test('可信行的词拼不回原文时按不可信处理（无其它可信行时返回 null）', () => {
  const mod = load(null);
  const doc = makeDoc();
  const res = {
    ok: true,
    trackKey: 'netease:1',
    model: 'm',
    offsetMs: null,
    lines: [
      trusted(0, '我们一起唱', [['我们', 1000, 1500], ['唱', 1500, 2000]], 1000, 2000),
    ],
    stats: { trustedLines: 1, totalLines: 3, elapsedMs: 1, cached: false },
  };
  const out = mod.buildAlignedDoc(doc, res);
  assert.equal(out, null);
});

test('副句旧的逐词时间一并清掉；响应无效时返回 null 保持原歌词', () => {
  const mod = load(null);
  const doc = makeDoc();
  doc.lines[0].secondary = '和声';
  doc.lines[0].secondaryWords = [{ text: '和', startMs: 1000, endMs: 1500 }];
  const res = {
    ok: true,
    trackKey: 'netease:1',
    model: 'm',
    offsetMs: null,
    lines: [trusted(0, '我们一起唱', [['我们', 1000, 1500], ['一起', 1500, 2000], ['唱', 2000, 2500]], 1000, 2500)],
    stats: { trustedLines: 1, totalLines: 3, elapsedMs: 1, cached: false },
  };
  const out = mod.buildAlignedDoc(doc, res);
  assert.ok(out);
  assert.deepEqual(out.lines[0].secondaryWords, []);
  assert.equal(out.lines[0].secondary, '和声');
  assert.equal(mod.buildAlignedDoc(doc, null), null);
  assert.equal(mod.buildAlignedDoc(doc, { ok: false, lines: [] }), null);
});

test('requestLyricAlignLines 按顺序把行送给宿主并带上曲目信息（自定义歌词编辑器「模型逐词」用）', async () => {
  const calls = [];
  const mod = load({ ok: true, lines: [], stats: {} }, { calls });
  const track = { source: 'local', id: 'local-1', title: 't', artist: 'a' };
  const res = await mod.requestLyricAlignLines(
    track,
    [
      { timeMs: 1234.6, text: '第一行' },
      { timeMs: 2000, text: '' },
      { timeMs: 3000, text: 'second' },
    ],
    'a/b.mp3',
  );
  assert.ok(res);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].path, '/api/lyric-align');
  assert.equal(calls[0].method, 'POST');
  assert.equal(calls[0].timeoutMs, 180_000);
  assert.deepEqual(calls[0].payload, {
    source: 'local',
    id: 'local-1',
    rel: 'a/b.mp3',
    lines: [
      { timeMs: 1235, text: '第一行' },
      { timeMs: 2000, text: '' },
      { timeMs: 3000, text: 'second' },
    ],
  });
  // 在线曲目不传 rel
  await mod.requestLyricAlignLines(
    { source: 'netease', id: '123', title: 't', artist: 'a' },
    [{ timeMs: 0, text: 'hello' }],
    null,
  );
  assert.deepEqual(calls[1].payload, { source: 'netease', id: '123', lines: [{ timeMs: 0, text: 'hello' }] });
  // 强制逐词：带 ignoreTrust 标记，让宿主跳过可信阈值
  await mod.requestLyricAlignLines({ source: 'netease', id: '123', title: 't', artist: 'a' }, [{ timeMs: 0, text: 'hello' }], null, true);
  assert.deepEqual(calls[2].payload, {
    source: 'netease',
    id: '123',
    lines: [{ timeMs: 0, text: 'hello' }],
    ignoreTrust: true,
  });
  // 没有任何歌词文本时不发请求
  const empty = await mod.requestLyricAlignLines(track, [{ timeMs: 0, text: '   ' }], 'a/b.mp3');
  assert.equal(empty, null);
  assert.equal(calls.length, 3);
  // 宿主接口未就绪 / 演示模式直接返回 null
  assert.equal(await load(null, { onlineReady: false }).requestLyricAlignLines(track, [{ timeMs: 0, text: 'x' }]), null);
  assert.equal(await load(null, { mock: true }).requestLyricAlignLines(track, [{ timeMs: 0, text: 'x' }]), null);
});
