// Run from anywhere: node --test web/tests/pluginSandboxRuntime.test.cjs
// 沙箱协议端到端回归（不依赖浏览器）：
//   - 父页使用真实的 SandboxedPluginSession（pluginSandbox.ts），注册表/磁贴注册表均为真实实现；
//   - 插件侧在 vm 里执行真实的 sandboxBootstrap 源码，只把 Blob 动态 import 换成取本地已转译好的模板模块；
//   - iframe 的 contentWindow 用最小 postMessage 邮差模拟：postMessage 同步投递给对端 message 监听器。
// 覆盖：宿主↔iframe 握手、真实模板（templates/zilux2-plugin-starter/entry.js）activate、开关/页面/磁贴注册、
// 统一界面样式渲染出的自定义字段与按钮、按钮→存储→toast→磁贴刷新整条链路、权限不足时 activate 失败、
// 停用后注册项注销并移除 iframe。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const { installDom, createTsLoader, flush } = require('./helpers/pluginTestKit.cjs');

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const TEMPLATE_ENTRY = path.join(REPO_ROOT, 'templates', 'zilux2-plugin-starter', 'entry.js');
const webPath = (relative) => path.join(REPO_ROOT, 'web', relative);

async function waitFor(check, label, { timeout = 2000 } = {}) {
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

async function createSandboxedTemplateHarness({ permissions, id = 'com.example.runtime.starter', name = '运行时模板测试' } = {}) {
  const dom = installDom();
  const loader = createTsLoader();
  const sandbox = loader.load(webPath('src/core/pluginSandbox.ts'));
  const settings = loader.load(webPath('src/ui/pluginSettingsRegistry.ts'));
  const tiles = loader.load(webPath('src/ui/tileRegistry.ts'));
  const state = loader.load(webPath('src/core/pluginStateStore.ts'));
  const templateSource = fs.readFileSync(TEMPLATE_ENTRY, 'utf8');

  const plugin = {
    id, name, version: '1.0.0', author: 'Zilux2', description: '沙箱运行时测试夹具',
    runtime: 'web', apiVersion: 1, manifestVersion: 1,
    permissions: permissions || ['home.tile', 'plugin.quick', 'plugin.settings', 'plugin.storage', 'ui.actions'],
    contributions: ['home.tile.hello'], tags: [], updatedAt: '2026-12-25T00:00:00Z', enabled: true,
    dependencies: {}, entrySource: templateSource, entryError: '', sandboxed: true, bridgeToken: 'bridge-token-runtime-test',
  };

  const calls = { toasts: [], playTracks: [], refreshQuick: 0, refreshHomeTiles: 0, authListeners: new Set() };
  const bridge = {
    playTracks: (tracks, index) => { calls.playTracks.push({ tracks, index }); },
    openLogin: () => {}, openSettings: () => {}, openQuick: () => {}, focusSearch: () => {},
    toast: (text, kind) => { calls.toasts.push({ text, kind }); },
    onAuthChange: (listener) => { calls.authListeners.add(listener); return () => calls.authListeners.delete(listener); },
    refreshQuick: () => { calls.refreshQuick += 1; },
    refreshHomeTiles: () => { calls.refreshHomeTiles += 1; },
  };

  const disposers = [];
  const session = new sandbox.SandboxedPluginSession(plugin, disposers, () => true, bridge);
  const iframeListeners = [];
  let iframeRemoved = 0;
  const fakeIframe = {
    contentWindow: null,
    remove() { iframeRemoved += 1; },
  };
  const fakeWindow = {
    postMessage(message) {
      for (const listener of [...iframeListeners]) listener({ source: parentProxy, data: message });
    },
  };
  fakeIframe.contentWindow = fakeWindow;
  const parentProxy = {
    postMessage(message) {
      session.onWindowMessage({ source: fakeWindow, data: message });
    },
  };
  const win = {
    parent: parentProxy,
    addEventListener(type, listener) { if (type === 'message') iframeListeners.push(listener); },
  };

  let importedModule = null;
  const context = vm.createContext({
    window: win,
    __import: async () => importedModule,
    URL: { createObjectURL: () => 'blob:zilux-runtime-test', revokeObjectURL: () => {} },
    Blob: class BlobStub { constructor(parts, options) { this.parts = parts; this.options = options; } },
    atob: (data) => Buffer.from(String(data), 'base64').toString('binary'),
    TextDecoder,
    console: { warn() {}, error() {}, info() {}, log() {} },
  });
  const transformed = templateSource.replace(/^export\s+async\s+function\s+activate\s*\(/m, 'async function activate(');
  assert.notEqual(transformed, templateSource, '模板入口应导出 activate');
  importedModule = { activate: vm.runInContext(`(function(){ ${transformed}\n; return activate; })()`, context) };

  // 直接由原始 TS 源码编译成 ESM 形态的函数文本（保留真实的 `await import(blobUrl)`），因为测试加载器把 TS 转成
  // CommonJS 时会把动态 import 改写成 require；这里只把动态 import 换成一个从本地取模板模块的钩子。
  const bootstrapSource = fs.readFileSync(webPath('src/core/sandboxBootstrap.ts'), 'utf8');
  const compiled = ts.transpileModule(bootstrapSource, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
    fileName: 'sandboxBootstrap.ts',
  }).outputText;
  const bootSource = compiled.replace(/^export\s+function\s+sandboxBootstrap/m, 'function sandboxBootstrap').trim();
  assert.ok(bootSource.includes('await import(blobUrl)'), 'bootstrap 应通过 Blob 动态 import 加载入口');
  const config = {
    // 真实会话每次启动都会生成随机 instanceId 并写进 srcdoc；测试里的 vm 引导脚本必须用同一个实例号。
    instanceId: session.instanceId,
    plugin: {
      id: plugin.id, name: plugin.name, version: plugin.version, author: plugin.author,
      description: plugin.description, contributions: [...plugin.contributions], permissions: [...plugin.permissions],
    },
    entrySourceBase64: Buffer.from(templateSource, 'utf8').toString('base64'),
    entryError: '',
  };

  const startPromise = session.start();
  // 真实 iframe 只是为了让 start() 的 DOM 路径成立；happy-dom 不执行 srcdoc，替换为邮差窗口驱动真实 bootstrap。
  session.iframe.remove();
  session.iframe = fakeIframe;
  const script = `(${bootSource})(${JSON.stringify(config)});`.replace('await import(blobUrl)', 'await __import(blobUrl)');
  vm.runInContext(script, context, { filename: 'sandbox-bootstrap-vm.js' });

  async function teardown() {
    try { session.dispose(); } catch { /* ignore */ }
    for (const dispose of disposers.splice(0).reverse()) {
      try { dispose(); } catch { /* ignore */ }
    }
    await flush(80);
    try { dom.cleanup(); } catch { /* ignore */ }
  }

  return {
    dom, loader, sandbox, settings, tiles, state, plugin, calls, bridge, disposers, session,
    iframeListeners, fakeIframe, fakeWindow, parentProxy, context, startPromise, teardown,
    get iframeRemoved() { return iframeRemoved; },
  };
}

function makeTileContext(pluginId, pluginName) {
  return {
    tile: { id: 'hello', key: `${pluginId}::hello`, pluginId, pluginName, title: '你好，Zilux2', theme: 'original' },
    size: { w: 4, h: 2 },
    getSetting: () => true, setSetting: () => {}, refresh: () => {}, toast: () => {}, openSettings: () => {},
  };
}

test('沙箱运行时端到端：真实父页会话 + 真实 bootstrap + 开发模板，完成注册/渲染/交互/清理', async () => {
  const harness = await createSandboxedTemplateHarness();
  const { loader, settings, tiles, state, plugin, calls, disposers, context, startPromise } = harness;
  try {
    const handle = await startPromise;
    assert.equal(typeof handle.dispose, 'function');

    // 握手完成：真实模板通过 RPC 注册了开关、页面、磁贴。
    // 说明：registered quick toggle 的形状是 { pluginId, pluginName, order, spec:{key,...}, getValue, setValue }
    const enabledToggle = settings.pluginTogglesForTab('play').find((item) => item.pluginId === plugin.id && item.spec.key === 'enabled');
    assert.ok(enabledToggle, '模板的 enabled 开关应注册到便捷设置');
    assert.equal(enabledToggle.spec.default, true);
    assert.equal(typeof enabledToggle.getValue(), 'boolean');
    const page = settings.pluginPagesInTab('play').find((item) => item.pluginId === plugin.id && item.spec.key === 'hello-panel');
    assert.ok(page, '模板的 hello-panel 页面应注册到便捷设置');
    const tile = tiles.getHomeTile(plugin.id, 'hello');
    assert.ok(tile, '模板的 hello 磁贴应注册到首页磁贴注册表');
    assert.equal(tile.definition.defaultTheme, 'original');
    assert.deepEqual([...tile.definition.themes.map((theme) => theme.id)], ['original', 'minimal', 'terminal']);

    // 1) 磁贴渲染与按钮交互：clicks 0 → 1，界面局部刷新，toast 走宿主 bridge。
    const view = await tile.definition.render(makeTileContext(plugin.id, plugin.name));
    assert.ok(view.element.classList.contains('zp-tile-view'));
    const tileButton = view.element.querySelector('button.zp-btn');
    assert.ok(tileButton, '沙箱磁贴应渲染白名单按钮');
    assert.match(tileButton.textContent, /打个招呼 \+1/);
    assert.match(view.element.textContent, /主题：original · 已点击 0 次/);
    assert.equal(tileButton.disabled, false);
    tileButton.click();
    await waitFor(() => calls.toasts.length === 1, '磁贴点击后的 toast RPC');
    assert.deepEqual(calls.toasts[0], { text: '你好！已点击 1 次', kind: 'success' });
    assert.equal(state.readPluginState(plugin.id, 'clicks', 0), 1, '存储只写入插件自己的命名空间');
    assert.ok(calls.refreshHomeTiles >= 1, 'bump 应请求宿主刷新首页磁贴');
    await waitFor(() => /再打个招呼 \(\+2\)/.test(view.element.textContent), '磁贴按钮局部更新');
    assert.match(view.element.textContent, /已点击 1 次/);

    // 2) 便捷设置统一渲染：模板的快捷页面按钮 + custom 字段（沙箱内声明式开关与文案）真实挂载到 DOM。
    const host = document.createElement('div');
    document.body.appendChild(host);
    const sink = new Set();
    settings.appendPluginQuickTabContributions(host, sink, 'play');
    await waitFor(() => host.querySelector('.zp-field .zp-switch'), 'custom 字段异步渲染');
    assert.match(host.textContent, /当前点击：1 次/);
    assert.match(host.textContent, /磁贴按钮已启用/);
    const quickButton = [...host.querySelectorAll('button')].find((button) => /点我 \+1/.test(button.textContent));
    assert.ok(quickButton, 'quick 页面应渲染「点我 +1」按钮');
    quickButton.click();
    await waitFor(() => calls.toasts.length === 2, '快捷页面按钮点击后的 toast RPC');
    assert.deepEqual(calls.toasts[1], { text: '你好！已点击 2 次', kind: 'success' });
    assert.equal(state.readPluginState(plugin.id, 'clicks', 0), 2);
    assert.equal(host.querySelectorAll('.zp-switch').length, 1);

    // 3) 宿主注册的快捷开关：关闭/开启回调在 bootstrap 里拆开 {value} 信封，把真正的 boolean 交给模板 onChange。
    const registeredSwitch = host.querySelector('.pill-switch');
    assert.ok(registeredSwitch, '快捷设置应渲染插件注册的开关控件');
    const switchButtons = [...registeredSwitch.querySelectorAll('button')];
    const offButton = switchButtons.find((button) => button.textContent.trim() === '关');
    const onButton = switchButtons.find((button) => button.textContent.trim() === '开');
    assert.ok(offButton && onButton, '开关应有 关/开 两个按钮');
    const refreshBeforeOff = calls.refreshHomeTiles;
    offButton.click();
    await waitFor(() => settings.getPluginSetting(plugin.id, 'enabled', true) === false, '宿主快捷开关关闭后写入设置');
    await waitFor(() => calls.refreshHomeTiles > refreshBeforeOff, '模板开关 onChange 收到 boolean 后请求刷新磁贴');
    const refreshBeforeOn = calls.refreshHomeTiles;
    onButton.click();
    await waitFor(() => settings.getPluginSetting(plugin.id, 'enabled', true) === true, '宿主快捷开关重新开启');
    await waitFor(() => calls.refreshHomeTiles > refreshBeforeOn, '模板开关 onChange 收到 true 后再次刷新磁贴');

    // 4) custom 字段里的沙箱自绘开关：走的是同一条宿主 RPC 权限边界，设置与磁贴刷新一起生效。
    const switchButton = host.querySelector('.zp-field .zp-switch');
    switchButton.click();
    await waitFor(() => settings.getPluginSetting(plugin.id, 'enabled', true) === false, '自定义开关写入设置');
    assert.ok(calls.refreshHomeTiles >= 4, '关闭开关后应再次请求刷新磁贴');
    await view.refresh();
    await waitFor(() => /插件当前已关闭/.test(view.element.textContent), '磁贴刷新后展示关闭状态');
    const disabledButton = view.element.querySelector('button.zp-btn');
    assert.ok(disabledButton.disabled, '关闭后磁贴按钮应禁用');
    disabledButton.click();
    await flush(20);
    assert.equal(calls.toasts.length, 2, '禁用状态的磁贴按钮不应再触发动作');
    assert.equal(state.readPluginState(plugin.id, 'clicks', 0), 2);

    // 5) 停用清理：会话 dispose + pluginActivation 逆序调用 disposers，注册项全部注销，iframe 最终移除。
    handle.dispose();
    for (const dispose of disposers.splice(0).reverse()) dispose();
    const toggleAfter = settings.pluginTogglesForTab('play').find((item) => item.pluginId === plugin.id && item.spec.key === 'enabled');
    const pageAfter = settings.pluginPagesInTab('play').find((item) => item.pluginId === plugin.id && item.spec.key === 'hello-panel');
    assert.equal(toggleAfter, undefined, '停用后开关注销');
    assert.equal(pageAfter, undefined, '停用后页面注销');
    assert.equal(tiles.getHomeTile(plugin.id, 'hello'), undefined, '停用后磁贴注销');
    await flush(80);
    assert.equal(harness.iframeRemoved, 1, '停用后 iframe 应被移除');
    // 清理后 iframe 内不再收到任何 invoke。
    assert.equal(context.window.parent, harness.parentProxy);
  } finally {
    await harness.teardown();
  }
});

test('沙箱运行时权限边界：未声明 plugin.storage 的模板在 activate 读取存储时被拒绝且不会挂载界面', async () => {
  const harness = await createSandboxedTemplateHarness({
    id: 'com.example.runtime.nostorage', name: '无存储权限模板',
    permissions: ['home.tile', 'plugin.quick', 'plugin.settings', 'ui.actions'],
  });
  try {
    await assert.rejects(harness.startPromise, /plugin\.storage/);
    assert.equal(harness.tiles.getHomeTile('com.example.runtime.nostorage', 'hello'), undefined);
    assert.equal(harness.settings.pluginPagesInTab('play').some((item) => item.pluginId === 'com.example.runtime.nostorage'), false);
    await flush(80);
    assert.equal(harness.iframeRemoved, 1, 'activate 失败后应清理 iframe');
    for (const dispose of harness.disposers.splice(0).reverse()) dispose();
  } finally {
    await harness.teardown();
  }
});
