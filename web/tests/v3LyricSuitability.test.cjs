'use strict';
/**
 * 歌词衔接适用性单测（task-10）。
 *
 * 只测纯判断，不碰歌词时间轴 / 音频：
 * - 适合的一对（A 有末句、B 首句 2.5s、BPM 接近）；
 * - B 纯器乐；
 * - B 首句 0.2s（一进歌就唱）；
 * - BPM 2x；
 * - B 首句 20s（允许，截前奏）/ 40s（超过 30s 上限）；
 * - B 首句前有人声墙；
 * - A 尾段几乎无人声。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const vm = require('node:vm');

const root = path.join(__dirname, '..');

function loadModules(entries) {
  const cache = new Map();
  const load = (file) => {
    if (cache.has(file)) return cache.get(file).exports;
    const source = fs.readFileSync(file, 'utf8');
    const js = ts.transpileModule(source, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText;
    const module = { exports: {} };
    cache.set(file, module);
    const sandbox = {
      module,
      exports: module.exports,
      require: (request) => {
        if (!request.startsWith('.')) return require(request);
        const resolved = path.resolve(path.dirname(file), request);
        for (const candidate of [resolved, `${resolved}.ts`, path.join(resolved, 'index.ts')]) {
          if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return load(candidate);
        }
        throw new Error(`无法解析模块：${request}（来自 ${file}）`);
      },
      console,
      Math,
      Number,
      Array,
      Object,
      JSON,
      Map,
      Set,
      Error,
      TypeError,
    };
    vm.runInNewContext(js, sandbox, { filename: file });
    return module.exports;
  };
  const out = {};
  for (const [name, file] of Object.entries(entries)) out[name] = load(path.join(root, ...file.split('/')));
  return out;
}

const { evaluateLyricHandoff } = loadModules({
  suitability: 'src/audio/v3/lyricSuitability.ts',
}).suitability;

const HOP = 250;

/** 只构造模块实际读取的字段；BeatAnalysis 的其余必填项不影响纯函数。 */
function analysis({ bpm, vocal, audibleEndMs, hopMs = HOP }) {
  return {
    bpm,
    bpmConfidence: 0.9,
    barCount: 100,
    audibleEndMs,
    activity: { hopMs, vocal, drum: [], bass: [] },
  };
}

function vocalCurve(lengthMs, activeWindows) {
  const out = new Array(Math.ceil(lengthMs / HOP)).fill(0);
  for (const [fromMs, toMs, value = 0.6] of activeWindows) {
    for (let i = Math.floor(fromMs / HOP); i < Math.ceil(toMs / HOP) && i < out.length; i += 1) {
      out[i] = value;
    }
  }
  return out;
}

const A_LEN = 120_000;
const B_LEN = 120_000;
const A_START = 100_000;
const B_START = 5_000;
const A_END = 112_000;

const aGood = () => analysis({
  bpm: 120,
  audibleEndMs: A_END,
  vocal: vocalCurve(A_LEN, [[104_000, A_END, 0.6]]),
});
const bGood = () => analysis({
  bpm: 126,
  audibleEndMs: B_LEN,
  vocal: vocalCurve(B_LEN, [[7_500, 40_000, 0.6]]),
});

const baseInput = () => ({
  aAnalysis: aGood(),
  bAnalysis: bGood(),
  aStartMs: A_START,
  bStartMs: B_START,
  bVocalRelMs: 2_500,
  windowMs: 12_000,
});

test('适合：A 有末句、B 首句 2.5s、BPM 接近 → use=true，score 0.55–0.95', () => {
  const result = evaluateLyricHandoff(baseInput());
  assert.equal(result.use, true);
  assert.ok(result.score >= 0.55 && result.score <= 0.95, `score=${result.score}`);
  assert.equal(result.metrics.bVocalPresent, true);
  assert.equal(result.metrics.bVocalRelSec, 2.5);
  assert.equal(result.metrics.bpmRatio, 1.05);
  assert.ok(result.reasons.length >= 3);
  assert.ok(result.reasons.some((r) => r.includes('末句')));
});

test('B 纯器乐（无人声曲线/无唱句）→ use=false，score<0.55', () => {
  const input = baseInput();
  input.bAnalysis.activity.vocal = [];
  input.bVocalRelMs = Number.POSITIVE_INFINITY;
  const result = evaluateLyricHandoff(input);
  assert.equal(result.use, false);
  assert.ok(result.score < 0.55);
  assert.equal(result.metrics.bVocalPresent, false);
  assert.ok(result.reasons[0].includes('B 缺少人声活动度') || result.reasons[0].includes('纯器乐'));
});

test('B 首句 0.2s（一进歌就唱）→ 不适合', () => {
  const input = baseInput();
  input.bVocalRelMs = 200;
  input.bAnalysis = analysis({
    bpm: 126,
    audibleEndMs: B_LEN,
    vocal: vocalCurve(B_LEN, [[5_200, 40_000, 0.6]]),
  });
  const result = evaluateLyricHandoff(input);
  assert.equal(result.use, false);
  assert.ok(result.score < 0.55);
  assert.ok(result.reasons[0].includes('早于 0.8s'), `reasons=${result.reasons.join(' | ')}`);
});

test('BPM 2x → 不适合', () => {
  const input = baseInput();
  input.bAnalysis.bpm = 240;
  const result = evaluateLyricHandoff(input);
  assert.equal(result.use, false);
  assert.ok(result.score < 0.55);
  assert.equal(result.metrics.bpmRatio, 2);
  assert.ok(result.reasons[0].includes('BPM 比 2.00'));
});

test('B 首句 20s → 适合：从首句前截一段前奏，不再按窗口上限拒绝', () => {
  const input = baseInput();
  input.bVocalRelMs = 20_000;
  input.bAnalysis = analysis({
    bpm: 126,
    audibleEndMs: B_LEN,
    vocal: vocalCurve(B_LEN, [[B_START + 20_000, 70_000, 0.6]]),
  });
  const result = evaluateLyricHandoff(input);
  assert.equal(result.use, true);
  assert.ok(result.score >= 0.55, `score=${result.score}`);
  assert.equal(result.metrics.bVocalRelSec, 20);
  assert.equal(result.metrics.bVocalLatestSec, 30);
});

test('B 首句 40s → 不适合（超过 30s 可对齐上限）', () => {
  const input = baseInput();
  input.bVocalRelMs = 40_000;
  input.bAnalysis = analysis({
    bpm: 126,
    audibleEndMs: B_LEN,
    vocal: vocalCurve(B_LEN, [[B_START + 40_000, 100_000, 0.6]]),
  });
  const result = evaluateLyricHandoff(input);
  assert.equal(result.use, false);
  assert.ok(result.score < 0.55);
  assert.equal(result.metrics.bVocalLatestSec, 30);
  assert.ok(result.reasons[0].includes('晚于可对齐上限'), `reasons=${result.reasons.join(' | ')}`);
});

test('B 首句前有人声墙 → 不适合', () => {
  const input = baseInput();
  input.bVocalRelMs = 5_000;
  input.bAnalysis = analysis({
    bpm: 126,
    audibleEndMs: B_LEN,
    vocal: vocalCurve(B_LEN, [[B_START, 40_000, 0.7]]),
  });
  const result = evaluateLyricHandoff(input);
  assert.equal(result.use, false);
  assert.ok(result.score < 0.55);
  assert.equal(result.metrics.bVocalWall, 1);
  assert.ok(result.reasons[0].includes('人声墙'));
});

test('A 尾段几乎无人声 → 不适合', () => {
  const input = baseInput();
  input.aAnalysis = analysis({
    bpm: 120,
    audibleEndMs: A_END,
    vocal: vocalCurve(A_LEN, [[104_000, 104_500, 0.15]]),
  });
  const result = evaluateLyricHandoff(input);
  assert.equal(result.use, false);
  assert.ok(result.score < 0.55);
  assert.ok(result.reasons[0].includes('尾 8s 人声密度'));
});

test('输入缺 activity 不抛异常，按不适合回退', () => {
  const result = evaluateLyricHandoff({
    aAnalysis: { bpm: 120 },
    bAnalysis: { bpm: 120 },
    aStartMs: 0,
    bStartMs: 0,
    bVocalRelMs: 2_000,
  });
  assert.equal(result.use, false);
  assert.ok(result.score < 0.55);
  assert.ok(result.reasons.length > 0);
});
