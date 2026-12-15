/**
 * V3 长过渡验收测试（task-9）。
 *
 * 1) 长窗口 harness 的纯函数：包络、首响、末响、gain 插值；
 * 2) 渲染产物结构：40 条 × 128/90/174 BPM，时长 = maxBars × 4 × 60 / BPM，
 *    每条都有 B-only / B-nonvocal / B-vocal 对照；
 * 3) 测量产物结构：B 首响、A 80%、A 末句人声字段齐全。
 *
 * 未渲染时只跑纯函数 + 文件存在性，不误报失败。
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT = path.resolve(__dirname, '..', '..');
const TOOLS = path.join(ROOT, 'tools', 'v3-accept');
const MANIFEST = path.join(ROOT, 'tmp', 'v3accept', 'long-manifest.json');
const METRICS = path.join(ROOT, 'tmp', 'v3accept', 'long-metrics.json');
const BPMS = [128, 90, 174];

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

const HARNESS_PRESENT = fs.existsSync(path.join(TOOLS, 'longMetrics.mjs'))
  && fs.existsSync(path.join(TOOLS, 'longEntry.ts'));

test('longMetrics: 包络、首响、末响、gain 插值', { skip: !HARNESS_PRESENT && '验收 harness 为本地工具，不在发布仓库中' }, async () => {
  const mod = await import(pathToFileURL(path.join(TOOLS, 'longMetrics.mjs')).href);
  const env = mod.rmsEnvelope([new Float32Array([0, 0, 0, 0, 1, 1, 1, 1, 0, 0, 0, 0])], 10, 0.1);
  assert.equal(env.length, 12);
  const norm = mod.normalizeEnvelope(env);
  assert.equal(Math.max(...norm), 1);
  assert.equal(mod.firstAtOrAbove(norm, 0.25, 0.1), 0.4);
  assert.equal(mod.lastAtOrAbove(norm, 0.25, 0.1), 0.7);
  assert.equal(mod.valueAt(norm, 0.5, 0.1), norm[5]);
  assert.equal(mod.firstAtOrAbove(mod.normalizeEnvelope([0, 0, 0]), 0.25, 0.1), null);
  assert.equal(mod.gainAtPoints([[0, 1], [2, 0]], 1), 0.5);
  assert.equal(mod.gainAtPoints([], 1), 1);
});

test('长窗口 harness 文件齐全', { skip: !HARNESS_PRESENT && '验收 harness 为本地工具，不在发布仓库中' }, () => {
  for (const name of ['longEntry.ts', 'longMetrics.mjs', 'bundle-long.mjs', 'render-long.mjs', 'measure-longform.py', 'v3long.html']) {
    assert.ok(fs.existsSync(path.join(TOOLS, name)), `缺少 ${name}`);
  }
  assert.ok(fs.existsSync(path.join(ROOT, 'web/src/audio/v3/index.ts')), '缺少 recipe registry');
  assert.ok(fs.existsSync(path.join(ROOT, 'web/src/audio/v3/deck.ts')), '缺少 deck.ts');
});

test('长窗口渲染 manifest：40 条 × 3 BPM，时长与 max bars 一致', { skip: !fs.existsSync(MANIFEST) && '尚未渲染：tmp/v3accept/long-manifest.json 不存在' }, (t) => {
  const manifest = readJson(MANIFEST);
  const cases = manifest.cases || [];
  if (manifest.smoke || (cases.length !== 120 && (manifest.bpms || []).length < 3)) {
    t.skip(`冒烟清单（${cases.length} 条 / BPM ${(manifest.bpms || []).join(',')}），全量后必须 120 条`);
    return;
  }
  assert.equal(cases.length, 120, `期望 120 条（40×3），实际 ${cases.length}`);
  const ids = new Set(cases.map((c) => `${c.bpm}/${c.id}`));
  assert.equal(ids.size, 120, '存在重复 bpm/id');
  assert.deepEqual([...new Set(cases.map((c) => c.bpm))].sort((a, b) => a - b), [...BPMS].sort((a, b) => a - b));
  const capSec = manifest.capSec ?? 30;
  for (const c of cases) {
    const expected = c.bars * 4 * 60 / c.bpm;
    assert.ok(Math.abs(c.durationSec - expected) < 0.01, `${c.bpm}/${c.id} 时长 ${c.durationSec} != ${expected}`);
    const options = (c.availableBars || [c.maxBars]).slice().sort((a, b) => a - b);
    const fits = options.filter((bars) => bars * 4 * 60 / c.bpm <= capSec + 1e-6);
    const expectedBars = fits.length ? fits[fits.length - 1] : options[0];
    assert.equal(c.bars, expectedBars, `${c.bpm}/${c.id} bars ${c.bars} 不是 cap ${capSec}s 内的最大档（options=${options.join(',')}）`);
    assert.ok(c.durationSec > 4, `${c.bpm}/${c.id} 时长异常：${c.durationSec}s`);
    assert.ok(c.controls && c.controls.bOnly, `${c.bpm}/${c.id} 缺 B-only 对照`);
    assert.ok(c.controls.bNonVocal && c.controls.bVocal, `${c.bpm}/${c.id} 缺 B 非人声/人声对照`);
    assert.ok(c.controls.aOnly && c.controls.aVocal, `${c.bpm}/${c.id} 缺 A 对照`);
    assert.ok(c.sha256 && c.bytes > 44, `${c.bpm}/${c.id} 缺 wav 摘要`);
  }
  const failures = manifest.failures || [];
  assert.equal(failures.length, 0, `渲染失败：${failures.map((f) => `${f.bpm}/${f.id}:${f.error}`).join('; ')}`);
});

test('长窗口测量：B 首响 / A 80% / A 末句人声字段', { skip: !fs.existsSync(METRICS) && '尚未测量：tmp/v3accept/long-metrics.json 不存在' }, (t) => {
  const payload = readJson(METRICS);
  const cases = payload.cases || [];
  if (cases.length !== 120 && cases.length > 0) {
    t.skip(`冒烟测量（${cases.length} 条），全量后必须 120 条`);
    return;
  }
  assert.equal(cases.length, 120, `期望 120 条测量，实际 ${cases.length}`);
  for (const c of cases) {
    assert.ok('bNonVocalFirst' in c, `${c.bpm}/${c.id} 缺 bNonVocalFirst`);
    assert.ok('bNonVocalFirstBed' in c, `${c.bpm}/${c.id} 缺 bNonVocalFirstBed`);
    assert.ok('bVocalFirst' in c, `${c.bpm}/${c.id} 缺 bVocalFirst`);
    assert.ok('vocalOverlapSec' in c, `${c.bpm}/${c.id} 缺 vocalOverlapSec`);
    assert.ok(c.aAt80 && 'gain' in c.aAt80 && 'envelope' in c.aAt80, `${c.bpm}/${c.id} 缺 A 80%`);
    assert.ok('aLastVocal' in c, `${c.bpm}/${c.id} 缺 A 末句人声`);
    assert.ok(c.bOnly && typeof c.bOnly.nonzero === 'boolean', `${c.bpm}/${c.id} 缺 B-only 非零判定`);
    assert.ok(c.peakDbfs <= 0.5, `${c.bpm}/${c.id} peak 字段异常：${c.peakDbfs}`);
    assert.ok(Array.isArray(c.shortTermLufs) && c.shortTermLufs.length > 0, `${c.bpm}/${c.id} 缺短时 LUFS 序列`);
  }
  const errors = payload.errors || [];
  assert.equal(errors.length, 0, `测量错误：${errors.map((e) => `${e.bpm}/${e.id}:${e.error}`).join('; ')}`);
});
