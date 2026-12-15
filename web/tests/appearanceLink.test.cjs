// Run with: node --test web/tests/appearanceLink.test.cjs
// 外观联动：快速切换明暗时，旧主题请求不能丢弃新主题，也不能最后覆盖新主题的预设。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

function harness() {
  const source = fs.readFileSync(path.resolve(__dirname, '../src/ui/wallpaperAutoPreset.ts'), 'utf8');
  const js = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  let theme = 'light';
  const observers = [];
  let fetchOptionsImpl = async () => ({ ok: true, options: { appearanceLink: true } });
  let fetchPresetsImpl = async () => ({
    ok: true,
    items: [
      { id: 701, name: '静夜暗色', kind: 'appearance', payload: { assetId: 701 } },
      { id: 702, name: '晨光亮色', kind: 'appearance', payload: { assetId: 702 } },
      { id: 800, name: '手动场景', kind: 'manual', payload: { assetId: 800 } },
    ],
  });
  let patchOptionsImpl = async () => ({ ok: true, options: {} });
  const sandbox = {
    console,
    document: { documentElement: {} },
    MutationObserver: class {
      constructor(callback) { this.callback = callback; }
      observe() { observers.push(this.callback); }
      disconnect() {}
    },
  };
  vm.createContext(sandbox);
  const module = { exports: {} };
  const fakeRequire = (id) => {
    if (id === '../wallpaper/client') {
      return {
        fetchOptions: (...args) => fetchOptionsImpl(...args),
        fetchPresets: (...args) => fetchPresetsImpl(...args),
        patchOptions: (...args) => patchOptionsImpl(...args),
      };
    }
    if (id === './theme') return { currentTheme: () => theme };
    throw new Error(`unexpected require: ${id}`);
  };
  new vm.Script(`(function(require, module, exports){${js}\n})`, { filename: 'wallpaperAutoPreset.ts' })
    .runInContext(sandbox)(fakeRequire, module, module.exports);
  return {
    link: module.exports.startAppearanceLink,
    setTheme(next) {
      theme = next;
      for (const callback of observers) callback();
    },
    setFetchOptions(fn) { fetchOptionsImpl = fn; },
    setFetchPresets(fn) { fetchPresetsImpl = fn; },
    setPatchOptions(fn) { patchOptionsImpl = fn; },
  };
}

async function flush() {
  for (let i = 0; i < 12; i += 1) await new Promise((resolve) => setImmediate(resolve));
}

test('a theme switch during option loading is not dropped and only the latest preset is written', async () => {
  const h = harness();
  const firstOptions = deferred();
  let optionReads = 0;
  const patches = [];
  h.setFetchOptions(() => {
    optionReads += 1;
    return optionReads === 1 ? firstOptions.promise : Promise.resolve({ ok: true, options: { appearanceLink: true } });
  });
  h.setPatchOptions(async (patch) => { patches.push(patch); return { ok: true, options: {} }; });
  h.link();

  h.setTheme('dark');
  h.setTheme('light');
  firstOptions.resolve({ ok: true, options: { appearanceLink: true } });
  await flush();

  assert.equal(optionReads, 2, 'the queued light pass runs after the stale dark read finishes');
  assert.deepEqual(patches.map((patch) => patch.assetId), [702], 'stale dark preset is skipped; final light preset wins');
});

test('a theme switch while a preset write is in flight converges to the latest theme', async () => {
  const h = harness();
  const firstPatch = deferred();
  const patches = [];
  let committed = null;
  h.setPatchOptions(async (patch) => {
    patches.push(patch.assetId);
    if (patches.length === 1) await firstPatch.promise;
    committed = patch.assetId;
    return { ok: true, options: {} };
  });
  h.link();

  h.setTheme('dark');
  await flush();
  assert.deepEqual(patches, [701], 'dark preset request is in flight');

  h.setTheme('light');
  firstPatch.resolve();
  await flush();

  assert.deepEqual(patches, [701, 702], 'the queued light pass is not discarded by the busy flag');
  assert.equal(committed, 702, 'the last write matches the latest theme');
});
