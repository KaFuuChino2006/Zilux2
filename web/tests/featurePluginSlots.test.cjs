// Run with: node --test web/tests/featurePluginSlots.test.cjs
// 功能插件端口层回归：
//   - pluginSlots：ctx.ui.rail / ctx.ui.quickTab 注册表的校验、排序、注销与重名保护；
//   - hostPort：ctx.host.invoke/on 的请求应答、事件推送与旧 AirPlay 事件兼容；
//   - pluginActivation（受信任运行时）：权限与贡献点双重校验、激活时注册、停用/卸载时注销；
//   - pluginSandbox（第三方沙箱）：同一个 ctx.ui / ctx.host 接口在沙箱里声明式渲染并按权限放行，
//     保证第三方插件与官方插件走同一套接口接入。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const { installDom, createTsLoader, flush } = require('./helpers/pluginTestKit.cjs');

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const webPath = (relative) => path.join(REPO_ROOT, 'web', relative);

async function waitFor(check, label, { timeout = 3000 } = {}) {
  const startedAt = Date.now();
  for (;;) {
    try {
      const value = await check();
      if (value) return value;
    } catch (error) {
      if (Date.now() - startedAt > timeout) throw error;
    }
    if (Date.now() - startedAt > timeout) throw new Error(`等待超时：${label}`);
    await flush(5);
  }
}

function makePlugin(overrides) {
  return {
    id: 'test.feature.airplay', name: '测试投送', version: '1.0.0', author: 'Zilux2 Test', description: '',
    runtime: 'web', apiVersion: 1, manifestVersion: 1,
    permissions: ['feature.airplay', 'ui.rail', 'ui.quick'], contributions: ['feature.airplay', 'ui.rail.airplay', 'ui.quick.airplay'],
    tags: [], updatedAt: '2026-12-31T00:00:00Z', enabled: true, dependencies: {}, entrySource: '', entryError: '',
    ...overrides,
  };
}

test('slot registry: rail/quickTab validation, ordering, duplicate protection, unregister', () => {
  const dom = installDom();
  try {
    const loader = createTsLoader();
    const slots = loader.load('web/src/core/pluginSlots.ts');
    let events = 0;
    const off = slots.onPluginSlotsChanged(() => { events += 1; });

    const el = () => document.createElement('div');
    // 非法输入直接拒绝
    assert.throws(() => slots.registerPluginRail('p1', 'P1', '1.0.0', { id: 'bad id!', label: 'x', render: el }), /id/);
    assert.throws(() => slots.registerPluginRail('p1', 'P1', '1.0.0', { id: 'ok', label: 'x' }), /render/);
    assert.throws(() => slots.registerPluginRail('p1', 'P1', '1.0.0', { id: 'ok', label: 'x', kind: 'action' }), /onClick/);
    assert.throws(() => slots.registerPluginQuickTab('p1', 'P1', '1.0.0', { key: 'cover', label: 'x', render: el }), /内置页签/);
    assert.throws(() => slots.registerPluginQuickTab('p1', 'P1', '1.0.0', { key: 'plugin:ok', label: 'x', render: el }), /保留前缀/);
    assert.throws(() => slots.registerPluginQuickTab('p1', 'P1', '1.0.0', { key: 'ok', label: 'x' }), /render/);

    // 排序：按 order 升序，缺省 60 / 100
    const offA = slots.registerPluginRail('p1', 'P1', '1.0.0', { id: 'b', label: 'B', order: 70, render: el });
    const offB = slots.registerPluginRail('p1', 'P1', '1.0.0', { id: 'a', label: 'A', order: 50, render: el });
    const offC = slots.registerPluginRail('p1', 'P1', '1.0.0', { id: 'c', label: 'C', render: el });
    assert.deepEqual(slots.pluginRailSlots().map((item) => item.spec.id), ['a', 'c', 'b']);
    assert.equal(slots.pluginRailSlots()[1].key, 'plugin:p1::c');
    assert.equal(slots.pluginRailSlot('plugin:p1::a')?.pluginId, 'p1');

    // 快捷页签：跨插件重名拒绝；同插件重注册替换（同一个 key 由同一插件更新）
    const offTab = slots.registerPluginQuickTab('p1', 'P1', '1.0.0', { key: 'airplay', label: '投送', order: 85, render: el });
    assert.throws(() => slots.registerPluginQuickTab('p2', 'P2', '1.0.0', { key: 'airplay', label: '抢名', render: el }), /已被插件 p1 占用/);
    assert.equal(slots.pluginQuickTabSlot('airplay')?.pluginName, 'P1');

    // 注销：只移除自己的记录，并通知壳
    const before = events;
    offB();
    offA();
    offC();
    offTab();
    assert.equal(slots.pluginRailSlots().length, 0);
    assert.equal(slots.pluginQuickTabSlot('airplay'), null);
    assert.ok(events > before, '注册 / 注销都应触发 onPluginSlotsChanged');

    // 兜底：unregisterPluginSlots 一次清掉某插件的全部槽位
    slots.registerPluginRail('p3', 'P3', '1.0.0', { id: 'x', label: 'X', render: el });
    slots.registerPluginQuickTab('p3', 'P3', '1.0.0', { key: 'p3tab', label: '页', render: el });
    slots.unregisterPluginSlots('P3');
    assert.equal(slots.pluginRailSlots().length, 0);
    assert.equal(slots.pluginQuickTabSlot('p3tab'), null);
    off();
  } finally {
    dom.cleanup();
  }
});

test('pluginRuntime: feature / ui slot contribution rules require matching permissions', () => {
  const dom = installDom();
  try {
    const loader = createTsLoader();
    const runtime = loader.load('web/src/core/pluginRuntime.ts');
    const rule = (contribution) => runtime.contributionRequiredPermission(contribution);
    assert.equal(rule('feature.airplay'), 'feature.airplay');
    assert.equal(rule('feature.remote'), 'feature.remote');
    assert.equal(rule('feature.wallpaper'), 'feature.wallpaper');
    assert.equal(rule('ui.rail.airplay'), 'ui.rail');
    assert.equal(rule('ui.quick.airplay'), 'ui.quick');
    assert.equal(rule('desktop.capsule'), 'desktop.capsule');
    assert.equal(rule('wallpaper.desktop'), 'desktop.wallpaper');
    const plugin = (permissions, contributions) => ({ permissions, contributions });
    assert.equal(runtime.pluginAllowsContribution(plugin(['ui.rail'], ['ui.rail.airplay']), 'ui.rail.airplay'), true);
    assert.equal(runtime.pluginAllowsContribution(plugin(['ui.rail'], ['ui.rail.airplay']), 'ui.quick.airplay'), false);
    assert.equal(runtime.pluginAllowsContribution(plugin(['ui.quick'], ['ui.rail.airplay']), 'ui.rail.airplay'), false);
    assert.equal(runtime.pluginAllowsContribution(plugin([], ['feature.airplay']), 'feature.airplay'), false);
  } finally {
    dom.cleanup();
  }
});

function makeHostBridgeEnv() {
  const sent = [];
  const messageListeners = [];
  const webview = {
    postMessage(message) { sent.push(message); },
    addEventListener(type, listener) { if (type === 'message') messageListeners.push(listener); },
  };
  window.chrome = { webview };
  globalThis.chrome = window.chrome;
  const push = (message) => { for (const listener of [...messageListeners]) listener({ data: message }); };
  return { sent, push, messageListeners };
}

function esmLoader() {
  return function loader(source, pluginId) {
    const code = ts.transpileModule(source, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
      fileName: `${pluginId}.entry.js`,
    }).outputText;
    const module = { exports: {} };
    const wrapper = vm.runInThisContext(`(function (exports, require, module) {\n${code}\n})`, { filename: `${pluginId}.entry.js` });
    wrapper(module.exports, (spec) => { throw new Error(`入口模块不应 require 外部模块: ${spec}`); }, module);
    return Promise.resolve(module.exports);
  };
}

test('trusted runtime: ctx.ui.rail / ctx.ui.quickTab / ctx.host invoke+on register on activate and clean up on deactivate', async () => {
  const dom = installDom();
  try {
    const env = makeHostBridgeEnv();
    const loader = createTsLoader();
    const runtime = loader.load('web/src/core/pluginRuntime.ts');
    const activation = loader.load('web/src/core/pluginActivation.ts');
    const slots = loader.load('web/src/core/pluginSlots.ts');
    const hostPort = loader.load('web/src/core/hostPort.ts');
    loader.load('web/src/core/pluginPlatform.ts');
    loader.load('web/src/ui/pluginSettingsRegistry.ts');
    loader.load('web/src/ui/tileRegistry.ts');
    activation.setPluginEntryLoaderForTests(esmLoader());
    hostPort.resetHostPortForTests();

    const probe = { events: [], railHost: null, quickHost: null };
    globalThis.__slotProbe = probe;

    const entrySource = `
export async function activate(ctx) {
  const P = globalThis.__slotProbe;
  ctx.ui.rail({
    id: 'airplay', label: '投送', icon: 'airplay', kind: 'popover', order: 60, popoverClass: 'airplay-pop',
    render(host) {
      P.railHost = host;
      const el = document.createElement('div');
      el.className = 'demo-rail-panel';
      el.textContent = 'rail:' + host.kind + ':' + host.key;
      return {
        element: el,
        activate() { P.events.push('rail:activate'); host.setStreaming(true); },
        deactivate() { P.events.push('rail:deactivate'); host.setStreaming(false); },
      };
    },
  });
  ctx.ui.quickTab({
    key: 'airplay', label: '投送', order: 85, hint: '投送页',
    render(host) {
      P.quickHost = host;
      const el = document.createElement('div');
      el.className = 'demo-quick-tab';
      el.textContent = 'tab';
      return { element: el, activate() { P.events.push('tab:activate'); }, deactivate() { P.events.push('tab:deactivate'); } };
    },
  });
  ctx.host.on('airplay', (payload) => P.events.push('event:' + JSON.stringify(payload)));
  P.invokeState = 'pending';
  ctx.host.invoke('airplay', 'scan', { force: true }).then((data) => {
    P.invokeState = 'ok:' + JSON.stringify(data);
  }, (error) => {
    P.invokeState = 'err:' + (error && error.code) + ':' + (error && error.message);
  });
}
`;
    const plugin = makePlugin({ entrySource });
    activation.initializePluginActivations();
    env.push({ v: 1, type: 'pluginRuntime', event: 'snapshot', directory: 'C:/fake/plugins', error: '', plugins: [plugin] });
    await waitFor(() => activation.isPluginActivated(plugin.id), '插件激活');

    // 槽位注册：rail 与 quickTab 都进了注册表，key 带插件命名空间
    const rails = slots.pluginRailSlots();
    assert.equal(rails.length, 1);
    assert.equal(rails[0].key, 'plugin:test.feature.airplay::airplay');
    assert.equal(rails[0].spec.popoverClass, 'airplay-pop');
    const tab = slots.pluginQuickTabSlot('airplay');
    assert.ok(tab, 'quickTab 应按 key 注册');
    assert.equal(tab.pluginName, '测试投送');

    // render(host) 拿到完整宿主句柄：壳随后调用返回的 activate/deactivate
    const railHostCalls = [];
    const host = {
      kind: 'popover', key: rails[0].key, pageName: 'slot:test.feature.airplay:airplay', open: false,
      isOpen() { return this.open; }, open() { this.open = true; }, close() { this.open = false; },
      setStreaming(on) { railHostCalls.push(on); }, setBadge(text) { railHostCalls.push('badge:' + text); },
    };
    const handle = rails[0].spec.render(host);
    assert.equal(handle.element.className, 'demo-rail-panel');
    assert.equal(handle.element.textContent, 'rail:popover:plugin:test.feature.airplay::airplay');
    handle.activate();
    handle.deactivate();
    assert.deepEqual(railHostCalls, [true, false]);
    assert.deepEqual(probe.events.slice(0, 2), ['rail:activate', 'rail:deactivate']);
    const quickHandle = tab.spec.render({ refresh() {} });
    assert.equal(quickHandle.element.className, 'demo-quick-tab');
    quickHandle.activate();
    quickHandle.deactivate();
    assert.deepEqual(probe.events.slice(2, 4), ['tab:activate', 'tab:deactivate']);

    // ctx.host.invoke → 页面发出 hostPort 消息；宿主应答后 promise 兑现
    const request = env.sent.find((message) => message.type === 'hostPort');
    assert.ok(request, 'ctx.host.invoke 应通过 hostPort 消息发给宿主');
    assert.equal(request.port, 'airplay');
    assert.equal(request.action, 'scan');
    assert.deepEqual(request.params, { force: true });
    env.push({ v: 1, type: 'hostPort', id: request.id, port: 'airplay', ok: true, data: { devices: [] } });
    await waitFor(() => probe.invokeState !== 'pending', 'invoke 结果');
    assert.equal(probe.invokeState, 'ok:{"devices":[]}');

    // 宿主事件：统一端口事件与旧 AirPlay 事件名都被转发给 ctx.host.on('airplay')
    env.push({ v: 1, type: 'host', event: 'port', port: 'airplay', payload: { type: 'status', state: 'scanning' } });
    env.push({ v: 1, type: 'host', event: 'airplay', payload: { state: 'streaming' } });
    env.push({ v: 1, type: 'host', event: 'airplayOccupancy', payload: { occupied: true } });
    await flush(10);
    const events = probe.events.filter((item) => item.startsWith('event:'));
    assert.deepEqual(events.map((item) => JSON.parse(item.slice(6))), [
      { type: 'status', state: 'scanning' },
      { state: 'streaming', type: 'status' },
      { occupied: true, type: 'occupancy' },
    ]);

    // 插件停用（宿主快照 enabled=false）：槽位立刻注销、事件监听解除
    env.push({ v: 1, type: 'pluginRuntime', event: 'snapshot', directory: 'C:/fake/plugins', error: '', plugins: [{ ...plugin, enabled: false }] });
    await waitFor(() => !activation.isPluginActivated(plugin.id), '插件停用');
    assert.equal(slots.pluginRailSlots().length, 0, '停用后 rail 槽位应注销');
    assert.equal(slots.pluginQuickTabSlot('airplay'), null, '停用后 quickTab 槽位应注销');
    const eventsBefore = probe.events.length;
    env.push({ v: 1, type: 'host', event: 'port', port: 'airplay', payload: { type: 'status', state: 'idle' } });
    await flush(10);
    assert.equal(probe.events.length, eventsBefore, '停用后不应再收到端口事件');
  } finally {
    delete globalThis.__slotProbe;
    try { delete window.chrome; delete globalThis.chrome; } catch { /* ignore */ }
    dom.cleanup();
  }
});

test('trusted runtime: missing permissions / contributions / unknown ports are rejected with readable errors', async () => {
  const dom = installDom();
  try {
    const env = makeHostBridgeEnv();
    const loader = createTsLoader();
    loader.load('web/src/core/pluginRuntime.ts');
    const activation = loader.load('web/src/core/pluginActivation.ts');
    const slots = loader.load('web/src/core/pluginSlots.ts');
    const hostPort = loader.load('web/src/core/hostPort.ts');
    loader.load('web/src/core/pluginPlatform.ts');
    loader.load('web/src/ui/pluginSettingsRegistry.ts');
    loader.load('web/src/ui/tileRegistry.ts');
    activation.setPluginEntryLoaderForTests(esmLoader());
    hostPort.resetHostPortForTests();

    const probe = { errors: [] };
    globalThis.__slotErrorProbe = probe;
    // 插件声明了 ui.rail 权限与 feature.airplay 权限，但没声明 ui.rail.demo 贡献点，也没声明 ui.quick 权限
    const entrySource = `
export async function activate(ctx) {
  const P = globalThis.__slotErrorProbe;
  try { ctx.ui.rail({ id: 'demo', label: '演示', render: () => document.createElement('div') }); } catch (error) { P.errors.push('rail-contribution:' + error.message); }
  try { ctx.ui.quickTab({ key: 'demo', label: '演示', render: () => document.createElement('div') }); } catch (error) { P.errors.push('quick-permission:' + error.name + ':' + error.permission); }
  try { ctx.host.on('nope', () => {}); } catch (error) { P.errors.push('bad-port:' + error.code); }
  try { await ctx.host.invoke('remote', 'status'); } catch (error) { P.errors.push('no-permission:' + error.name + ':' + error.permission); }
}
`;
    const plugin = makePlugin({ id: 'test.feature.partial', entrySource, permissions: ['ui.rail', 'feature.airplay'], contributions: ['ui.rail.other'] });
    activation.initializePluginActivations();
    env.push({ v: 1, type: 'pluginRuntime', event: 'snapshot', directory: 'C:/fake/plugins', error: '', plugins: [plugin] });
    await waitFor(() => activation.isPluginActivated(plugin.id), '插件激活');
    await waitFor(() => probe.errors.length === 4, '四类错误都返回');
    assert.match(probe.errors[0], /^rail-contribution:.*未在清单声明 ui\.rail\.demo 贡献点/);
    assert.equal(probe.errors[1], 'quick-permission:PluginPermissionError:ui.quick');
    assert.equal(probe.errors[2], 'bad-port:bad_port');
    assert.equal(probe.errors[3], 'no-permission:PluginPermissionError:feature.remote');
    assert.equal(slots.pluginRailSlots().length, 0, '被拒绝的注册不应留下槽位');
    assert.equal(slots.pluginQuickTabSlot('demo'), null);
    assert.equal(env.sent.filter((message) => message.type === 'hostPort').length, 0, '未通过权限检查时不应向宿主发请求');
  } finally {
    delete globalThis.__slotErrorProbe;
    try { delete window.chrome; delete globalThis.chrome; } catch { /* ignore */ }
    dom.cleanup();
  }
});

test('sandbox runtime: third-party plugin uses the same ctx.ui / ctx.host API with declarative rendering', async () => {
  const dom = installDom();
  const env = makeHostBridgeEnv();
  try {
    const loader = createTsLoader();
    const sandbox = loader.load(webPath('src/core/pluginSandbox.ts'));
    const slots = loader.load(webPath('src/core/pluginSlots.ts'));
    const hostPort = loader.load(webPath('src/core/hostPort.ts'));
    loader.load(webPath('src/ui/pluginSettingsRegistry.ts'));
    loader.load(webPath('src/core/pluginStateStore.ts'));
    loader.load(webPath('src/ui/tileRegistry.ts'));
    hostPort.resetHostPortForTests();

    const entrySource = `
export function activate(ctx) {
  const h = ctx.ui.h;
  ctx.ui.rail({
    id: 'demo', label: '沙箱演示', icon: 'airplay', kind: 'popover', order: 66,
    render(host) {
      return h('div', { class: 'zp-demo-panel' },
        h('button', { class: 'zp-demo-stream', onClick: () => host.setStreaming(true) }, '开始'),
        h('span', { class: 'zp-demo-open' }, host.isOpen() ? 'open' : 'closed'));
    },
  });
  ctx.ui.quickTab({
    key: 'sandboxdemo', label: '沙箱页', order: 95,
    render(host) {
      return h('div', { class: 'zp-demo-tab' }, h('button', { class: 'zp-demo-refresh', onClick: () => host.refresh() }, '刷新'));
    },
  });
  ctx.host.on('airplay', (payload) => { globalThis.__sandboxSlotProbe.events.push(payload); });
  ctx.host.invoke('airplay', 'scan', { once: true }).then((data) => { globalThis.__sandboxSlotProbe.result = data; });
}
`;
    const plugin = {
      id: 'com.example.slot.demo', name: '沙箱槽位演示', version: '1.0.0', author: 'Third Party', description: '',
      runtime: 'web', apiVersion: 1, manifestVersion: 1,
      permissions: ['ui.rail', 'ui.quick', 'feature.airplay'],
      contributions: ['ui.rail.demo', 'ui.quick.sandboxdemo', 'feature.airplay'],
      tags: [], updatedAt: '2026-12-31T00:00:00Z', enabled: true, dependencies: {},
      entrySource, entryError: '', sandboxed: true, bridgeToken: 'token-slot-demo',
    };
    const bridge = {
      playTracks() {}, openLogin() {}, openSettings() {}, openQuick() {}, focusSearch() {}, toast() {},
      onAuthChange: () => () => {}, refreshQuick() {}, refreshHomeTiles() {},
    };
    const disposers = [];
    const session = new sandbox.SandboxedPluginSession(plugin, disposers, () => true, bridge);
    const iframeListeners = [];
    const fakeIframe = { contentWindow: null, remove() {} };
    const fakeWindow = { postMessage(message) { for (const listener of [...iframeListeners]) listener({ source: parentProxy, data: message }); } };
    fakeIframe.contentWindow = fakeWindow;
    const parentProxy = { postMessage(message) { session.onWindowMessage({ source: fakeWindow, data: message }); } };
    const win = { parent: parentProxy, addEventListener(type, listener) { if (type === 'message') iframeListeners.push(listener); } };
    let importedModule = null;
    const context = vm.createContext({
      window: win,
      __import: async () => importedModule,
      URL: { createObjectURL: () => 'blob:slot-test', revokeObjectURL: () => {} },
      Blob: class BlobStub { constructor(parts, options) { this.parts = parts; this.options = options; } },
      atob: (data) => Buffer.from(String(data), 'base64').toString('binary'),
      TextDecoder,
      console: { warn() {}, error() {}, info() {}, log() {} },
      __sandboxSlotProbe: { events: [], result: null },
    });
    const transformed = entrySource.replace(/^export\s+function\s+activate\s*\(/m, 'function activate(');
    importedModule = { activate: vm.runInContext(`(function(){ ${transformed}\n; return activate; })()`, context) };
    const bootstrapSource = fs.readFileSync(webPath('src/core/sandboxBootstrap.ts'), 'utf8');
    const compiled = ts.transpileModule(bootstrapSource, {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
      fileName: 'sandboxBootstrap.ts',
    }).outputText;
    const bootSource = compiled.replace(/^export\s+function\s+sandboxBootstrap/m, 'function sandboxBootstrap').trim();
    const config = {
      instanceId: session.instanceId,
      plugin: {
        id: plugin.id, name: plugin.name, version: plugin.version, author: plugin.author, description: '',
        contributions: [...plugin.contributions], permissions: [...plugin.permissions],
      },
      entrySourceBase64: Buffer.from(entrySource, 'utf8').toString('base64'),
      entryError: '',
    };
    const startPromise = session.start();
    session.iframe.remove();
    session.iframe = fakeIframe;
    const script = `(${bootSource})(${JSON.stringify(config)});`.replace('await import(blobUrl)', 'await __import(blobUrl)');
    vm.runInContext(script, context, { filename: 'sandbox-bootstrap-slot-vm.js' });
    await startPromise;

    // 沙箱插件的 ctx.ui.rail / ctx.ui.quickTab 进了同一张注册表
    const rail = slots.pluginRailSlot(`plugin:${plugin.id}::demo`);
    assert.ok(rail, '沙箱插件的 rail 槽位应注册到同一张表');
    assert.equal(rail.spec.label, '沙箱演示');
    const tab = slots.pluginQuickTabSlot('sandboxdemo');
    assert.ok(tab, '沙箱插件的 quickTab 槽位应注册到同一张表');

    // 壳用同一套宿主句柄 render：返回容器，声明式界面树异步渲染进去，事件回到 iframe
    const hostCalls = [];
    const railHost = {
      kind: 'popover', key: rail.key, pageName: 'slot:com.example.slot.demo:demo', isOpen: () => false,
      open() {}, close() {}, setStreaming(on) { hostCalls.push(['streaming', on]); }, setBadge(text) { hostCalls.push(['badge', text]); },
    };
    const handle = rail.spec.render(railHost);
    assert.ok(handle.element instanceof HTMLElement);
    await waitFor(() => handle.element.querySelector('button.zp-demo-stream'), '沙箱 rail 声明式渲染');
    assert.match(handle.element.textContent, /closed/);
    handle.element.querySelector('button.zp-demo-stream').click();
    await waitFor(() => hostCalls.length === 1, '槽位宿主调用回到父页面');
    assert.deepEqual(hostCalls[0], ['streaming', true]);

    const refreshCalls = [];
    const quickHandle = tab.spec.render({ refresh: () => refreshCalls.push(1) });
    await waitFor(() => quickHandle.element.querySelector('button.zp-demo-refresh'), '沙箱 quickTab 声明式渲染');
    quickHandle.element.querySelector('button.zp-demo-refresh').click();
    await waitFor(() => refreshCalls.length === 1, 'quickTab host.refresh');

    // ctx.host.invoke / on：沙箱内与外层共用 hostPort 通道
    const request = env.sent.find((message) => message.type === 'hostPort' && message.port === 'airplay');
    assert.ok(request, '沙箱插件的 ctx.host.invoke 应发出 hostPort 请求');
    assert.equal(request.action, 'scan');
    assert.deepEqual(request.params, { once: true });
    env.push({ v: 1, type: 'hostPort', id: request.id, port: 'airplay', ok: true, data: { ok: 1 } });
    await waitFor(() => context.__sandboxSlotProbe.result !== null, '沙箱 invoke 兑现');
    assert.deepEqual(JSON.parse(JSON.stringify(context.__sandboxSlotProbe.result)), { ok: 1 });
    env.push({ v: 1, type: 'host', event: 'port', port: 'airplay', payload: { type: 'status', state: 'scanning' } });
    await waitFor(() => context.__sandboxSlotProbe.events.length === 1, '沙箱 host.on 收到事件');
    assert.deepEqual(JSON.parse(JSON.stringify(context.__sandboxSlotProbe.events[0])), { type: 'status', state: 'scanning' });

    // 停用：注册的槽位随 disposers 注销
    session.dispose();
    for (const dispose of disposers.splice(0).reverse()) {
      try { dispose(); } catch { /* ignore */ }
    }
    await flush(80);
    assert.equal(slots.pluginRailSlot(`plugin:${plugin.id}::demo`), null, '沙箱插件停用后 rail 槽位应注销');
    assert.equal(slots.pluginQuickTabSlot('sandboxdemo'), null, '沙箱插件停用后 quickTab 槽位应注销');
  } finally {
    try { delete window.chrome; delete globalThis.chrome; } catch { /* ignore */ }
    dom.cleanup();
  }
});
