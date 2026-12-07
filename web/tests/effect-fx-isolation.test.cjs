'use strict';
// 重合影棚参数按效果分家：调重合不得改到拼合 / 文闪，反之亦然。
// 这里直接加载 overlapSettings.ts，用假 localStorage 验证「快照只抄一次、之后各读各的」。
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

const FLOW_DEFAULTS = {
  background: 'cover', text: 'cover', paper: '#15263f', ink: '#fff0cd', accent: '#ee729d',
  motion: 'mixed', intensity: 1, inversion: false, horizontalDirection: 'random',
  verticalDirection: 'random', rotationDirection: 'random', diagonalDirection: 'random',
  rotationZoom: 'random', sizeScale: 1, fontWeight: 800, glyphMotion: 1, glyphSettleStretch: 0.5,
  wholeLineLyrics: false, showBlocks: true, showDecor: true, showCornerMarks: true,
  enableTransitions: true, textureResolution: 1.5, postProcessTextureCompression: false,
  postProcessGrain: 0.2, postProcessContrast: 0, postProcessRgbShift: 0, postProcessVignette: 0.85,
  postProcessLensDistortion: 0.3, mgPlayback: 'rotate', mgSelection: [], mgLayers: 3, mgMix: 0.65,
  mgDensity: 1, mgScale: 1, mgOpacity: 0.8, mgStagger: 0.65, mgFamily: 'all', mgVariant: -1,
};

function harness() {
  const store = new Map();
  const exports = {};
  const source = fs.readFileSync(path.join(__dirname, '../src/ui/overlapSettings.ts'), 'utf8');
  vm.runInNewContext(ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, {
    exports,
    console,
    localStorage: {
      getItem: key => (store.has(key) ? store.get(key) : null),
      setItem: (key, value) => store.set(key, String(value)),
      removeItem: key => store.delete(key),
    },
    window: { dispatchEvent() {}, addEventListener() {}, removeEventListener() {} },
    CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init?.detail; } },
    require: specifier => {
      if (specifier === './flowSettings') return { FLOW_DEFAULTS };
      throw new Error(specifier);
    },
  });
  return { api: exports, store };
}

test('重合影棚参数按效果分家：快照只抄一次，之后互不影响', () => {
  const { api, store } = harness();
  const base = api.overlapSettings();

  // 重合档读的是 live：保存后立刻生效。
  api.saveOverlapSettings({ ...base, exitSeconds: 2, keywordGlow: 0.9 });
  assert.equal(api.overlapFx().exitSeconds, 2);

  // 拼合第一次用到时抄一份自己的，抄到的就是当时的 2。
  api.setFxOwner('flow');
  assert.equal(api.overlapFx().exitSeconds, 2);
  assert.ok(store.has('zilux2.flow.fxSnapshot.v1'), '拼合应有自己的快照键');

  // 再调重合：拼合不再跟着变。
  api.saveOverlapSettings({ ...base, exitSeconds: 3, keywordGlow: 0.1 });
  api.setFxOwner('overlap');
  assert.equal(api.overlapFx().exitSeconds, 3);
  api.setFxOwner('flow');
  assert.equal(api.overlapFx().exitSeconds, 2, '调重合不应改拼合');
  assert.equal(api.overlapFx().keywordGlow, 0.9, '调重合不应改拼合的辉光');

  // 文闪同理：抄一次当时的 3，之后重合改成 4 也不影响。
  api.setFxOwner('wenflash');
  assert.equal(api.overlapFx().exitSeconds, 3);
  api.saveOverlapSettings({ ...base, exitSeconds: 4 });
  assert.equal(api.overlapFx().exitSeconds, 3, '调重合不应改文闪');
  assert.ok(store.has('zilux2.wenflash.fxSnapshot.v1'), '文闪应有自己的快照键');

  // 面板预览读 draft，不碰播放器那一份。
  api.setPreviewFx({ ...base, exitSeconds: 1.5 });
  api.setFxOwner('preview');
  assert.equal(api.overlapFx().exitSeconds, 1.5);
  api.setPreviewFx(null);
  api.setFxOwner('overlap');
  assert.equal(api.overlapFx().exitSeconds, 4, '关掉预览后回到重合自己的值');

  // 拼合面板保存自己那组退场参数：只写拼合的键，重合与文闪都不动。
  const close = (a, b) => Math.abs(a - b) < 1e-6;
  const saved = api.saveFxSnapshot('flow', { exitSeconds: 1.2, holdFade: 0.1 });
  assert.ok(close(saved.exitSeconds, 1.2), `退场应为 1.2，实为 ${saved.exitSeconds}`);
  assert.ok(close(saved.holdFade, 0.1));
  assert.ok(close(api.fxSnapshotSettings('flow').exitSeconds, 1.2));
  assert.equal(api.overlapSettings().exitSeconds, 4, '拼合保存不得改重合存档');
  api.setFxOwner('wenflash');
  assert.equal(api.overlapFx().exitSeconds, 3, '拼合保存不得改文闪');
  api.setFxOwner('overlap');
  assert.equal(JSON.parse(store.get('zilux2.overlapSettings')).exitSeconds, 4);
});
