const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

async function harness() {
  const events = [];
  let receive;
  const host = {
    onMessage(fn) { receive = fn; },
    requestSettings() { send({}); },
    patchSettings() {},
    resetSettings() {},
  };
  function send(state) { receive({ type: 'host', event: 'settings', state }); }
  function load(name) {
    const source = fs.readFileSync(path.resolve(__dirname, '../src/core', name + '.ts'), 'utf8');
    const { outputText } = ts.transpileModule(source, { compilerOptions: {
      module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
    }});
    const exports = {};
    vm.runInNewContext(outputText, {
      exports,
      require: id => id === './bridge' ? { host, hostAvailable: () => true } : load(id),
      window: { setTimeout, clearTimeout, dispatchEvent(event) { events.push(event.type); } },
      document: { documentElement: { dataset: {}, classList: { toggle() {} } } },
      CustomEvent: class { constructor(type) { this.type = type; } },
    });
    return exports;
  }
  const settings = load('settings');
  await settings.loadSettings();
  return { ...settings, events, send };
}

test('音效只在初始化或音效参数变化时广播，宿主回执不重复准备下一首', async () => {
  const { getSettings, patchSettings, onSettingsChange, send, events } = await harness();
  const initial = getSettings();
  let changes = 0;
  onSettingsChange(() => changes++);
  patchSettings({ appearance: { motionBlur: 2 } });
  patchSettings({ playback: { volume: 0.33 } });
  const state = getSettings();
  send(structuredClone(state));
  assert.equal(getSettings().shortcuts, initial.shortcuts);
  assert.equal(getSettings().liveLyrics, initial.liveLyrics);
  assert.equal(changes, 2);
  assert.deepEqual(events, ['zilux:playback-fx']);
  patchSettings({ playback: { eqGains: [3, ...state.playback.eqGains.slice(1)] } });
  send(structuredClone(getSettings()));
  assert.equal(changes, 3);
  assert.deepEqual(events, ['zilux:playback-fx', 'zilux:playback-fx']);
});

test('滑杆快速连续修改后，延迟快照按字段确认并允许新的外部设置生效', async () => {
  const { getSettings, patchSettings, send } = await harness();
  const initial = getSettings();
  for (let i = 1; i <= 60; i++) patchSettings({ playback: { volume: i / 100 } });
  patchSettings({ general: { desktopLyrics: true } });
  send({ ...initial, playback: { ...initial.playback, volume: 0.12 } });
  assert.equal(getSettings().playback.volume, 0.6);
  assert.equal(getSettings().general.desktopLyrics, true);
  send({ ...initial, playback: { ...initial.playback, volume: 0.6 } });
  send({ ...initial, playback: { ...initial.playback, volume: 0.92 } });
  assert.equal(getSettings().playback.volume, 0.92);
  assert.equal(getSettings().general.desktopLyrics, true);
  send(structuredClone(getSettings()));
  send(initial);
  assert.equal(getSettings().general.desktopLyrics, false);
});
