const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const vm = require('node:vm');

function loadTs(relative) {
  const file = path.resolve(__dirname, relative);
  const source = fs.readFileSync(file, 'utf8');
  const output = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    reportDiagnostics: true,
  });
  assert.equal((output.diagnostics || []).length, 0);
  const mod = { exports: {} };
  vm.runInNewContext(output.outputText, { module: mod, exports: mod.exports });
  return mod.exports;
}

const { coverGradient } = loadTs('../src/ui/visualizer/coverPalette.ts');
const model = loadTs('../src/ui/visualizer/model.ts');

const luma = (rgb) => 0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2];

test('封面色展开：3 个代表色生成 5 个不同的有效渐变停靠色', () => {
  const out = coverGradient(['#173b6e', '#f4a261', '#2a9d8f']);
  assert.equal(out.length, 5);
  for (const rgb of out) {
    assert.equal(rgb.length, 3);
    for (const channel of rgb) assert.ok(Number.isInteger(channel) && channel >= 0 && channel <= 255);
  }
  assert.equal(new Set(out.map((rgb) => rgb.join(','))).size, 5);
  // 末站由封面第三主色驱动，而不是停留在第一个代表色。
  assert.ok(out[4][1] > out[4][0] && out[4][1] > out[4][2]);
  assert.notDeepEqual(out[4], out[1]);
  assert.deepEqual(coverGradient(['#173b6e', '#f4a261', '#2a9d8f']), out);
});

test('封面色展开：1–2 个颜色也补成可用五色，重复与非法色去重过滤', () => {
  const single = coverGradient(['#123a66']);
  const pair = coverGradient(['#e63946', '#457b9d']);
  assert.equal(single.length, 5);
  assert.equal(pair.length, 5);
  assert.ok(new Set(single.map((rgb) => rgb.join(','))).size >= 4);
  assert.ok(new Set(pair.map((rgb) => rgb.join(','))).size >= 4);
  const dedup = coverGradient(['#ff0000', '#ff0000', '#00ff00', '#0000ff', '#ffffff']);
  assert.equal(dedup.length, 5);
  // 第 3 个有效且不重复的颜色是蓝色，进入末站。
  assert.ok(dedup[4][2] > dedup[4][0]);
  assert.ok(dedup[2][1] > dedup[2][0]);
});

test('封面色展开：无效输入返回 null，交给内置五色回退', () => {
  assert.equal(coverGradient([]), null);
  assert.equal(coverGradient(null), null);
  assert.equal(coverGradient([null, undefined, 'red', '#12345', '#zzzzzz']), null);
});

test('封面色展开：偏暗颜色被托亮，灰色按冷灰蓝处理而不随机偏红', () => {
  const dark = coverGradient(['#050505']);
  assert.equal(dark.length, 5);
  for (const rgb of dark) {
    assert.ok(luma(rgb) > 88, `luma too low: ${rgb}`);
    assert.ok(rgb[2] >= rgb[0], `gray should stay cool: ${rgb}`);
  }
  const navy = coverGradient(['#020814']);
  for (const rgb of navy) assert.ok(Math.max(...rgb) > 150, `navy stop too dull: ${rgb}`);
});

test('封面色模式：规范化按档位接受 cover 并保留该档颜色/形状/细节', () => {
  assert.ok(model.VISUALIZER_COLOR_MODES.some((mode) => mode.id === 'cover' && mode.label === '封面'));
  assert.equal(model.isVisualizerColorMode('cover'), true);
  const p = model.normalizeVisualizerPrefs({
    style: 'particles',
    intensity: 88,
    looks: {
      particles: { colorMode: 'cover', color: '#ABC', shape: 'petal', opacity: 45, density: 130 },
      wave: { colorMode: 'cover', shape: 'ribbon' },
      spectrum: { colorMode: 'solid', color: '#ff90c6', shape: 'diamond' },
    },
  });
  assert.equal(p.looks.particles.colorMode, 'cover');
  assert.equal(p.looks.particles.color, '#aabbcc');
  assert.equal(p.looks.particles.shape, 'petal');
  assert.equal(p.looks.particles.opacity, 45);
  assert.equal(p.looks.particles.density, 130);
  assert.equal(p.looks.wave.colorMode, 'cover');
  assert.equal(p.looks.wave.shape, 'ribbon');
  assert.equal(p.looks.spectrum.colorMode, 'solid');
  assert.equal(p.looks.spectrum.shape, 'diamond');
  assert.equal(model.normalizeVisualizerPrefs({ looks: { wave: { colorMode: 'cloud' } } }).looks.wave.colorMode, 'colorful');
});
