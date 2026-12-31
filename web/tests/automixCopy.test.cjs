// 进度卡与提示文案回归：V3 过渡改称「AutoMix分析中」，不再对用户露出「六轨」「V3 过渡」字样。
// 运行：node --test web/tests/automixCopy.test.cjs
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const repoRoot = path.resolve(__dirname, '..', '..');
const read = (rel) => fs.readFileSync(path.join(repoRoot, rel), 'utf8');

test('进度卡：V3 过渡 → AutoMix分析中，阶段说明不再出现六轨/V3', () => {
  const app = read('web/src/ui/app.ts');
  const start = app.indexOf('private syncProgressDock(');
  const end = app.indexOf('private ', start + 10);
  assert.ok(start > 0 && end > start, '找到 syncProgressDock 方法');
  const dock = app.slice(start, end);
  assert.equal((dock.match(/title: 'AutoMix分析中'/g) || []).length, 3, '进行中 / 就绪 / 失败三张卡统一标题');
  assert.ok(dock.includes("stage: '分析完成 · 等待切入'"), '就绪卡去掉「六轨」');
  assert.ok(dock.includes("stage: '未就绪 · 已回落标准过渡'"), '失败卡去掉「V3」');
  assert.ok(dock.includes("'AutoMix 模型校验中'") && dock.includes("'AutoMix 模型下载中'"));
  for (const banned of ['V3 过渡', '六轨已就绪', 'V3 未就绪', 'V3 模型']) {
    assert.ok(!dock.includes(banned), `进度卡不应再出现「${banned}」`);
  }
});

test('过渡提示与失败原因：模型/引擎文案统一为 AutoMix', () => {
  const deck = read('web/src/ui/crossfadeDeck.ts');
  assert.ok(deck.includes("toast('AutoMix 模型首次下载中（约 258 MB），本次过渡先用等功率；下载完成后自动生效')"));
  assert.ok(deck.includes("toast('AutoMix 模型已就绪，下次过渡自动生效')"));
  assert.ok(deck.includes("toast('AutoMix 模型不可用，已回退等功率过渡', 'error')"));
  assert.ok(deck.includes("noteFailure('AutoMix 模型不可用')"));
  assert.ok(deck.includes("noteFailure('AutoMix 引擎未就绪')"));
  assert.ok(deck.includes("debug.autoNote = 'AutoMix 正在分析…'"));
  const deckLines = deck.split('\n').filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line)).join('\n');
  assert.ok(!deckLines.includes('六轨模型'), '面向播放的提示不再出现「六轨模型」');
  const engine = read('web/src/audio/v3/engine.ts');
  assert.ok(!engine.includes('六轨无有效音频'), '引擎错误信息不再出现「六轨」');
});
