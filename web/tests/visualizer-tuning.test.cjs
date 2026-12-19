const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const vm = require('node:vm');

function loadModel() {
  const file = path.resolve(__dirname, '../src/ui/visualizer/model.ts');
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

const m = loadModel();
const plain = (value) => JSON.parse(JSON.stringify(value));

test('可视化细节默认值：旧外观自动补齐五项 100%', () => {
  const p = m.normalizeVisualizerPrefs({ style: 'spectrum', intensity: 72, looks: { spectrum: { colorMode: 'solid', color: '#ff90c6', shape: 'diamond' } } });
  assert.deepEqual(
    { opacity: p.looks.spectrum.opacity, scale: p.looks.spectrum.scale, density: p.looks.spectrum.density, weight: p.looks.spectrum.weight, speed: p.looks.spectrum.speed },
    { opacity: 100, scale: 100, density: 100, weight: 100, speed: 100 },
  );
  assert.equal(p.looks.spectrum.colorMode, 'solid');
  assert.equal(p.looks.spectrum.shape, 'diamond');
  assert.deepEqual(plain(p.looks.wave), plain(m.VISUALIZER_LOOK_DEFAULTS.wave));
  assert.deepEqual(plain(p.looks.particles), plain(m.VISUALIZER_LOOK_DEFAULTS.particles));
});

test('可视化细节选项：每档只给有意义且不重复的滑杆', () => {
  const keys = (layer) => [...m.visualizerTuning(layer)].map((o) => o.key);
  assert.deepEqual(keys('spectrum'), ['opacity', 'scale', 'density', 'weight']);
  assert.deepEqual(keys('wave'), ['opacity', 'scale', 'density', 'weight', 'speed']);
  assert.deepEqual(keys('particles'), ['opacity', 'scale', 'density', 'weight', 'speed']);
  for (const layer of ['spectrum', 'wave', 'particles']) {
    const opts = m.visualizerTuning(layer);
    assert.equal(new Set(opts.map((o) => o.key)).size, opts.length);
    for (const o of opts) {
      const limit = m.VISUALIZER_LIMITS[o.key];
      assert.ok(limit.min <= limit.default && limit.default <= limit.max);
      assert.ok(o.label.length > 0 && o.hint.length > 0);
    }
  }
  assert.equal(m.VISUALIZER_LIMITS.opacity.min, 10);
  assert.equal(m.VISUALIZER_LIMITS.scale.max, 160);
  assert.equal(m.VISUALIZER_LIMITS.density.min, 50);
  assert.equal(m.VISUALIZER_LIMITS.weight.max, 180);
  assert.equal(m.VISUALIZER_LIMITS.speed.min, 40);
});

test('可视化细节清洗：越界、空白、NaN、数字字符串和小数都收口', () => {
  const p = m.normalizeVisualizerPrefs({ style: 'wave', intensity: 999, looks: {
    spectrum: { opacity: 5, scale: 999, density: -20, weight: 'x', speed: 20 },
    wave: { opacity: '', scale: '135', density: 74.6, weight: null, speed: NaN },
    particles: { opacity: 0.2, scale: 50, density: 160, weight: 180, speed: 40 },
  } });
  assert.deepEqual(plain(p.looks.spectrum), { colorMode: 'colorful', color: '#69dcff', shape: 'pill', opacity: 10, scale: 160, density: 50, weight: 100, speed: 40 });
  assert.deepEqual(
    { opacity: p.looks.wave.opacity, scale: p.looks.wave.scale, density: p.looks.wave.density, weight: p.looks.wave.weight, speed: p.looks.wave.speed },
    { opacity: 100, scale: 135, density: 75, weight: 100, speed: 100 },
  );
  assert.deepEqual(
    { opacity: p.looks.particles.opacity, scale: p.looks.particles.scale, density: p.looks.particles.density, weight: p.looks.particles.weight, speed: p.looks.particles.speed },
    { opacity: 10, scale: 50, density: 160, weight: 180, speed: 40 },
  );
  assert.equal(p.intensity, 100);
  assert.equal(p.style, 'wave');
});

test('可视化清洗：未知颜色、形状、损坏结构与旧层名回退', () => {
  const p = m.normalizeVisualizerPrefs({ style: 'aurora', intensity: 'abc', looks: {
    spectrum: { colorMode: 'solid', color: '#ABC', shape: 'nope' },
    wave: { colorMode: 'solid', color: 'javascript:alert(1)', shape: 'mirror' },
    particles: 'bad',
  } });
  assert.equal(p.style, 'spectrum');
  assert.equal(p.intensity, 72);
  assert.equal(p.looks.spectrum.color, '#aabbcc');
  assert.equal(p.looks.spectrum.shape, 'pill');
  assert.equal(p.looks.wave.color, '#ff90c6');
  assert.equal(p.looks.wave.shape, 'mirror');
  assert.deepEqual(plain(p.looks.particles), plain(m.VISUALIZER_LOOK_DEFAULTS.particles));
  assert.deepEqual(plain(m.normalizeVisualizerPrefs(null)), plain(m.VISUALIZER_DEFAULT_PREFS));
  assert.deepEqual(m.normalizeVisualizerPrefs({ style: 'ripple' }).style, 'wave');
  assert.deepEqual(m.normalizeVisualizerPrefs({ style: 'stardust' }).style, 'particles');
  assert.deepEqual(m.normalizeVisualizerPrefs({ style: 'off' }).style, 'off');
});

test('可视化默认常量不被清洗结果污染', () => {
  const p = m.normalizeVisualizerPrefs({ looks: { spectrum: { opacity: 35 } } });
  p.looks.spectrum.opacity = 10;
  p.looks.spectrum.color = '#000000';
  assert.equal(m.VISUALIZER_LOOK_DEFAULTS.spectrum.opacity, 100);
  assert.equal(m.VISUALIZER_LOOK_DEFAULTS.spectrum.color, '#69dcff');
  assert.equal(m.VISUALIZER_DEFAULT_PREFS.looks.spectrum.opacity, 100);
});
