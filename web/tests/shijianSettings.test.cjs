const { test } = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const ts = require(path.join(__dirname, '..', 'node_modules', 'typescript'));
const fs = require('node:fs');

function load() {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'ui', 'shijianSettings.ts'), 'utf8');
  const js = ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
  const mod = { exports: {} };
  new Function('exports', 'require', 'module', js)(mod.exports, require, mod);
  return mod.exports;
}

const S = load();

test('旧存档缺镜头字段时回退到偏稳的默认值', () => {
  const value = S.normalizeShijianSettings({ clockScale: 1.02, movementSpeed: 0.8, lineAlpha: 0.9, sizeScale: 1.1 });
  assert.equal(value.cameraElasticity, 0.7);
  assert.equal(value.cameraDamping, 1.25);
  assert.equal(value.cameraDrift, 0.4);
  assert.equal(value.pointerElasticity, 0.7);
  assert.equal(value.clockScale, 1.02);
});

test('镜头手感字段被夹在各自区间内', () => {
  const low = S.normalizeShijianSettings({ cameraElasticity: -3, cameraDamping: -1, cameraDrift: -2, pointerElasticity: -4 });
  assert.equal(low.cameraElasticity, 0.2);
  assert.equal(low.cameraDamping, 0.5);
  assert.equal(low.cameraDrift, 0);
  assert.equal(low.pointerElasticity, 0.3);

  const high = S.normalizeShijianSettings({ cameraElasticity: 9, cameraDamping: 9, cameraDrift: 9, pointerElasticity: 9 });
  assert.equal(high.cameraElasticity, 2);
  assert.equal(high.cameraDamping, 2);
  assert.equal(high.cameraDrift, 1.5);
  assert.equal(high.pointerElasticity, 2);
});
