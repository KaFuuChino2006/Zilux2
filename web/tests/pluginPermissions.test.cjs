// 可从仓库根或 web 目录运行：node --test web/tests/pluginPermissions.test.cjs（路径以仓库根定位，不依赖 cwd）
// 真实加载 pluginActivation.ts，验证 permissions 是运行时边界：
// 未声明的 ctx.settings / ctx.quick / ctx.home / ctx.actions / ctx.storage / ctx.platform.call / ctx.platform.provide
// 一律抛出 PluginPermissionError，且不产生注册、存储、事件或动作副作用；声明后可正常使用并在停用时清理。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { installDom, createTsLoader, flush } = require('./helpers/pluginTestKit.cjs');

const PLUGIN_ID = 'test.permissions.probe';
const FULL_ID = 'test.permissions.full';

function basePlugin(overrides) {
  return {
    id: PLUGIN_ID, name: '权限探针', version: '1.0.0', author: 'Zilux2 Test', description: '',
    runtime: 'web', apiVersion: 1, manifestVersion: 1,
    permissions: [], contributions: ['home.tile.probe', 'platform.login.probe', 'platform.api.probe'],
    tags: [], dependencies: {}, enabled: true, entrySource: 'entry', entryError: '',
    updatedAt: '2026-12-25T00:00:00Z',
    ...overrides,
  };
}

function snapshotOf(plugins) {
  return { v: 1, type: 'pluginRuntime', event: 'snapshot', directory: 'C:/fake/plugins', error: '', notice: '', noticeKind: '', plugins };
}

function setup() {
  const dom = installDom();
  const sent = [];
  const messageListeners = [];
  window.chrome = {
    webview: {
      postMessage(message) { sent.push(message); },
      addEventListener(type, listener) { if (type === 'message') messageListeners.push(listener); },
    },
  };
  globalThis.chrome = window.chrome;
  const loader = createTsLoader();
  const runtime = loader.load('web/src/core/pluginRuntime.ts');
  const activation = loader.load('web/src/core/pluginActivation.ts');
  const platform = loader.load('web/src/core/pluginPlatform.ts');
  const settings = loader.load('web/src/ui/pluginSettingsRegistry.ts');
  const tiles = loader.load('web/src/ui/tileRegistry.ts');
  const push = (message) => { for (const listener of messageListeners) listener({ data: message }); };
  return { dom, sent, loader, runtime, activation, platform, settings, tiles, push };
}

test('permissions: undeclared capabilities throw PluginPermissionError without side effects', async () => {
  const { dom, loader, runtime, activation, platform, settings, tiles, push } = setup();
  let captured = null;
  let cleanups = 0;
  const actionCalls = [];
  const eventCounts = { quick: 0, tiles: 0 };
  const onQuick = () => { eventCounts.quick += 1; };
  const onTiles = () => { eventCounts.tiles += 1; };
  window.addEventListener('zilux:plugin-quick-refresh', onQuick);
  window.addEventListener('zilux:home-tiles-refresh', onTiles);
  activation.setPluginEntryLoaderForTests(async () => ({
    activate(ctx) {
      captured = ctx;
      ctx.onCleanup(() => { cleanups += 1; });
    },
  }));
  activation.setPluginActionHandlers({
    playTracks: () => actionCalls.push('playTracks'),
    openLogin: () => actionCalls.push('openLogin'),
    openSettings: () => actionCalls.push('openSettings'),
    openQuick: () => actionCalls.push('openQuick'),
    focusSearch: () => actionCalls.push('focusSearch'),
    toast: () => actionCalls.push('toast'),
  });
  try {
    activation.initializePluginActivations();
    push(snapshotOf([basePlugin()]));
    await activation.whenPluginActivationsReady();
    await flush(10);
    assert.equal(activation.isPluginActivated(PLUGIN_ID), true);
    assert.ok(captured, '插件应已激活并拿到 ctx');
    const { ctx } = { ctx: captured };
    const expectDenied = (fn, permission, action) => {
      assert.throws(fn, (error) => {
        assert.equal(error.name, 'PluginPermissionError');
        assert.equal(error.pluginId, PLUGIN_ID);
        assert.equal(error.permission, permission);
        assert.equal(error.action, action);
        assert.match(error.message, new RegExp(`未声明权限 ${permission.replace(/\./g, '\\.')}`));
        return true;
      });
    };

    // ctx.settings：读写/注册/订阅全部被拒，且默认值与存储都未被改动
    expectDenied(() => ctx.settings.get('flag', 'default'), 'plugin.settings', 'ctx.settings.get()');
    expectDenied(() => ctx.settings.set('flag', 'changed'), 'plugin.settings', 'ctx.settings.set()');
    expectDenied(() => ctx.settings.toggle({ key: 'probe-toggle', label: '不应出现', tab: 'play', default: true }), 'plugin.settings', 'ctx.settings.toggle()');
    expectDenied(() => ctx.settings.page({ key: 'probe-page', title: '不应出现', tab: 'play', fields: [] }), 'plugin.settings', 'ctx.settings.page()');
    let listenerCalled = false;
    expectDenied(() => ctx.settings.onChanged('flag', () => { listenerCalled = true; }), 'plugin.settings', 'ctx.settings.onChanged()');
    assert.equal(settings.hasPluginSetting(PLUGIN_ID, 'flag'), false);
    assert.equal(settings.pluginTogglesForTab('play').length, 0);
    assert.equal(settings.pluginQuickPages().length, 0);
    assert.equal(settings.pluginFullPages().length, 0);
    settings.setPluginSetting(PLUGIN_ID, 'flag', 'external');
    assert.equal(listenerCalled, false, '被拒的 onChanged 不应留下监听');

    // ctx.quick：不能绕过插件权限注册开关/页面、也不能触发刷新事件
    expectDenied(() => ctx.quick.toggle({ key: 'q-toggle', label: '不应出现', tab: 'play' }), 'plugin.quick', 'ctx.quick.toggle()');
    expectDenied(() => ctx.quick.page({ key: 'q-page', title: '不应出现', tab: 'play', fields: [] }), 'plugin.quick', 'ctx.quick.page()');
    expectDenied(() => ctx.quick.refresh(), 'plugin.quick', 'ctx.quick.refresh()');
    assert.equal(settings.pluginTogglesForTab('play').length, 0);
    assert.equal(settings.pluginQuickPages().length, 0);
    assert.equal(eventCounts.quick, 0);

    // ctx.platform：调用与声明平台都需要权限；只读查询不受限
    expectDenied(() => ctx.platform.call('netease', 'auth', 'status'), 'platform.call', 'ctx.platform.call()');
    expectDenied(() => ctx.platform.provide({ id: 'probe', name: 'Probe', apis: ['auth'], auth: { methods: ['none'] }, ops: { 'auth.status': { op: 'auth.status', label: '状态' } } }), 'platform.provide', 'ctx.platform.provide()');
    assert.deepEqual(platform.listPlatforms().map((item) => item.platform.id), []);
    assert.equal(ctx.platform.enabled('probe'), false);
    assert.equal(ctx.platform.callable('probe'), false);
    assert.equal(typeof ctx.platform.platforms(), 'object');
    assert.equal(platform.getPlatform('probe'), undefined);

    // ctx.home：注册卡片与刷新都被拒；注册表为空且无刷新事件
    expectDenied(() => ctx.home.registerTile({ id: 'probe', title: '不应出现', render: () => ({ element: document.createElement('div') }) }), 'home.tile', 'ctx.home.registerTile()');
    expectDenied(() => ctx.home.refreshTiles(), 'home.tile', 'ctx.home.refreshTiles()');
    assert.equal(tiles.listHomeTiles().length, 0);
    assert.equal(eventCounts.tiles, 0);

    // ctx.actions：所有界面动作与登录态订阅被拒，注入的 App 处理器一次都不应被调用
    expectDenied(() => ctx.actions.playTracks([{ id: 't1', title: '歌' }]), 'ui.actions', 'ctx.actions.playTracks()');
    expectDenied(() => ctx.actions.openLogin('netease'), 'ui.actions', 'ctx.actions.openLogin()');
    expectDenied(() => ctx.actions.openSettings('plugins'), 'ui.actions', 'ctx.actions.openSettings()');
    expectDenied(() => ctx.actions.openQuick('play'), 'ui.actions', 'ctx.actions.openQuick()');
    expectDenied(() => ctx.actions.focusSearch('周杰伦'), 'ui.actions', 'ctx.actions.focusSearch()');
    expectDenied(() => ctx.actions.toast('不应出现的提示', 'error'), 'ui.actions', 'ctx.actions.toast()');
    expectDenied(() => ctx.actions.onAuthChange(() => {}), 'ui.actions', 'ctx.actions.onAuthChange()');
    assert.deepEqual(actionCalls, []);

    // ctx.storage：不能读写删，本地存储不出现任何该插件的键
    expectDenied(() => ctx.storage.set('k', { a: 1 }), 'plugin.storage', 'ctx.storage.set()');
    expectDenied(() => ctx.storage.get('k', null), 'plugin.storage', 'ctx.storage.get()');
    expectDenied(() => ctx.storage.remove('k'), 'plugin.storage', 'ctx.storage.remove()');
    assert.equal(localStorage.getItem(`zilux2.pluginState.${PLUGIN_ID}.k`), null);
    const storageKeys = [];
    for (let index = 0; index < localStorage.length; index += 1) storageKeys.push(localStorage.key(index));
    assert.deepEqual(storageKeys.filter((key) => key.includes('pluginState')), []);

    // 基础能力（插件信息、isActive、onCleanup）不受权限限制；停用后清理回调执行
    assert.equal(ctx.plugin.id, PLUGIN_ID);
    assert.equal(ctx.isActive(), true);
    assert.deepEqual(ctx.plugin.permissions, []);
    push(snapshotOf([]));
    await activation.whenPluginActivationsReady();
    await flush(10);
    assert.equal(activation.isPluginActivated(PLUGIN_ID), false);
    assert.equal(cleanups, 1);
  } finally {
    window.removeEventListener('zilux:plugin-quick-refresh', onQuick);
    window.removeEventListener('zilux:home-tiles-refresh', onTiles);
    activation.setPluginEntryLoaderForTests(null);
    await flush(10);
    dom.cleanup();
  }
});

test('permissions: declared capabilities work and are all revoked on deactivation', async () => {
  const { dom, loader, runtime, activation, platform, settings, tiles, push, sent } = setup();
  let captured = null;
  const actionCalls = [];
  const eventCounts = { quick: 0, tiles: 0 };
  const onQuick = () => { eventCounts.quick += 1; };
  const onTiles = () => { eventCounts.tiles += 1; };
  window.addEventListener('zilux:plugin-quick-refresh', onQuick);
  window.addEventListener('zilux:home-tiles-refresh', onTiles);
  activation.setPluginEntryLoaderForTests(async () => ({
    activate(ctx) {
      let changed = null;
      ctx.settings.onChanged('flag', (value) => { changed = value; });
      ctx.settings.set('flag', 'on');
      ctx.settings.toggle({ key: 'full-toggle', label: '完整权限开关', tab: 'play', default: true });
      ctx.quick.page({ key: 'full-page', title: '完整权限页', tab: 'play', fields: [{ kind: 'note', key: 'n', label: '说明', text: 'ok' }] });
      ctx.quick.refresh();
      ctx.platform.provide({
        id: 'full', name: 'Full 平台', shortName: 'Full', apis: ['auth'], auth: { methods: ['none'] },
        ops: { 'auth.status': { op: 'auth.status', label: '状态' } },
      });
      ctx.home.registerTile({
        id: 'fulltile', title: '完整权限磁贴', icon: 'F',
        themes: [{ id: 'original', name: '原版磁贴', hint: '插件自带主题', chrome: 'card' }],
        defaultTheme: 'original',
        render: () => ({ element: document.createElement('div') }),
      });
      ctx.home.refreshTiles();
      ctx.storage.set('saved', { ok: true });
      const stored = ctx.storage.get('saved', null);
      ctx.actions.toast('权限内提示', 'success');
      ctx.actions.playTracks([{ id: 'p1', title: '歌曲' }]);
      let authListener = 0;
      ctx.actions.onAuthChange(() => { authListener += 1; });
      ctx.platform.onChanged(() => {});
      ctx.platform.call('full', 'auth', 'status', {}, { timeoutMs: 60 }).catch(() => {});
      captured = { ctx, getChanged: () => changed, stored };
    },
  }));
  activation.setPluginActionHandlers({
    playTracks: (list, index) => actionCalls.push(`playTracks:${list.length}:${index}`),
    openLogin: () => actionCalls.push('openLogin'),
    openSettings: () => actionCalls.push('openSettings'),
    openQuick: () => actionCalls.push('openQuick'),
    focusSearch: () => actionCalls.push('focusSearch'),
    toast: (text, kind) => actionCalls.push(`toast:${text}:${kind}`),
  });
  try {
    activation.initializePluginActivations();
    push(snapshotOf([basePlugin({
      id: FULL_ID, name: '完整权限插件',
      permissions: ['platform.login', 'platform.api', 'platform.call', 'platform.provide', 'plugin.quick', 'plugin.settings', 'home.tile', 'ui.actions', 'plugin.storage'],
      contributions: ['platform.login.full', 'platform.api.full', 'home.tile.fulltile'],
    })]));
    await activation.whenPluginActivationsReady();
    await flush(10);
    assert.equal(activation.isPluginActivated(FULL_ID), true);
    assert.ok(captured);
    assert.equal(settings.hasPluginSetting(FULL_ID, 'flag'), true);
    assert.equal(settings.getPluginSetting(FULL_ID, 'flag', ''), 'on');
    assert.equal(captured.getChanged(), 'on');
    assert.equal(settings.pluginTogglesForTab('play').filter((item) => item.pluginId === FULL_ID && item.spec.key === 'full-toggle').length, 1);
    assert.equal(settings.pluginPagesInTab('play').filter((item) => item.pluginId === FULL_ID && item.spec.key === 'full-page').length, 1);
    assert.equal(settings.pluginFullPages().filter((item) => item.pluginId === FULL_ID && item.spec.key === 'full-page').length, 1);
    assert.deepEqual(platform.listPlatforms().map((item) => item.platform.id), ['full']);
    assert.equal(captured.ctx.platform.enabled('full'), true);
    assert.equal(captured.ctx.platform.callable('full'), true);
    assert.equal(tiles.listHomeTiles().filter((item) => item.pluginId === FULL_ID && item.definition.id === 'fulltile').length, 1);
    assert.equal(tiles.listHomeTiles().find((item) => item.pluginId === FULL_ID && item.definition.id === 'fulltile').themes.length, 1);
    assert.deepEqual(captured.stored, { ok: true });
    assert.equal(localStorage.getItem(`zilux2.pluginState.${FULL_ID}.saved`), '{"ok":true}');
    assert.deepEqual(actionCalls, ['toast:权限内提示:success', 'playTracks:1:0']);
    assert.equal(eventCounts.quick, 1);
    assert.equal(eventCounts.tiles, 1);
    assert.ok(sent.some((message) => message.type === 'pluginPlatform' && message.pluginId === FULL_ID && message.platform === 'full' && message.op === 'status'), '有 platform.call 权限时应真正向宿主发出调用');
    captured.ctx.storage.remove('saved');
    assert.equal(localStorage.getItem(`zilux2.pluginState.${FULL_ID}.saved`), null);

    // 停用：平台/磁贴/页/开关全部撤销，宿主桥不再发出该插件的调用
    actionCalls.length = 0;
    push(snapshotOf([basePlugin({
      id: FULL_ID, name: '完整权限插件', enabled: false,
      permissions: ['platform.login', 'platform.api', 'platform.call', 'platform.provide', 'plugin.quick', 'plugin.settings', 'home.tile', 'ui.actions', 'plugin.storage'],
      contributions: ['platform.login.full', 'platform.api.full', 'home.tile.fulltile'],
    })]));
    await activation.whenPluginActivationsReady();
    await flush(70);
    assert.equal(activation.isPluginActivated(FULL_ID), false);
    assert.deepEqual(platform.listPlatforms(), []);
    assert.equal(tiles.listHomeTiles().length, 0);
    assert.equal(settings.pluginTogglesForTab('play').filter((item) => item.pluginId === FULL_ID).length, 0);
    assert.equal(settings.pluginQuickPages().filter((item) => item.pluginId === FULL_ID).length, 0);
    assert.equal(settings.pluginPagesInTab('play').filter((item) => item.pluginId === FULL_ID).length, 0);
    assert.equal(captured.ctx.isActive(), false);
  } finally {
    window.removeEventListener('zilux:plugin-quick-refresh', onQuick);
    window.removeEventListener('zilux:home-tiles-refresh', onTiles);
    activation.setPluginEntryLoaderForTests(null);
    await flush(70);
    dom.cleanup();
  }
});

test('permissions: contribution points require their matching permission in the frontend runtime too', () => {
  const { dom, runtime, push } = setup();
  try {
    assert.equal(runtime.contributionRequiredPermission('desktop.capsule'), 'desktop.capsule');
    assert.equal(runtime.contributionRequiredPermission('wallpaper.desktop'), 'desktop.wallpaper');
    assert.equal(runtime.contributionRequiredPermission('home.tile.liked'), 'home.tile');
    assert.equal(runtime.contributionRequiredPermission('platform.login.netease'), 'platform.login');
    assert.equal(runtime.contributionRequiredPermission('platform.api.netease'), 'platform.api');
    assert.equal(runtime.contributionRequiredPermission('lyric.effect.text'), 'lyric.effect');
    assert.equal(runtime.contributionRequiredPermission('custom.contribution'), null);
    const plugin = (permissions, contributions) => ({ permissions, contributions });
    assert.equal(runtime.pluginAllowsContribution(plugin([], ['desktop.capsule']), 'desktop.capsule'), false);
    assert.equal(runtime.pluginAllowsContribution(plugin(['plugin.quick'], ['desktop.capsule']), 'desktop.capsule'), false);
    assert.equal(runtime.pluginAllowsContribution(plugin(['desktop.capsule'], ['desktop.capsule']), 'desktop.capsule'), true);
    assert.equal(runtime.pluginAllowsContribution(plugin(['desktop.capsule'], ['home.tile.liked']), 'home.tile.liked'), false);

    runtime.refreshPlugins();
    push(snapshotOf([
      basePlugin({ id: 'test.frontend.no-permission', permissions: [], contributions: ['home.tile.probe', 'lyric.effect.text', 'desktop.capsule'] }),
      basePlugin({ id: 'test.frontend.with-permission', permissions: ['home.tile', 'lyric.effect', 'desktop.wallpaper'], contributions: ['home.tile.probe', 'lyric.effect.am', 'wallpaper.desktop'] }),
    ]));
    assert.equal(runtime.hasPluginContribution('home.tile.probe'), true);
    assert.equal(runtime.hasPluginContribution('lyric.effect.text'), false, '缺少 lyric.effect 权限的歌词贡献点不得进入专用运行时');
    assert.equal(runtime.hasPluginContribution('lyric.effect.am'), true);
    assert.equal(runtime.hasPluginContribution('wallpaper.desktop'), true);
    assert.equal(runtime.hasPluginContribution('desktop.capsule'), false, '缺少 desktop.capsule 权限的胶囊贡献点不得被前端采用');
    assert.deepEqual([...runtime.lyricEffectContributions().keys()], ['am'], '只有权限与贡献点都满足的歌词插件会被采用');
  } finally {
    dom.cleanup();
  }
});

test('permissions: official manifests declare every runtime capability they use', () => {
  const root = path.resolve(__dirname, '..', '..');
  const read = (id) => JSON.parse(fs.readFileSync(path.join(root, 'plugins', id, 'plugin.json'), 'utf8'));
  const exact = (manifest, permissions) => {
    assert.deepEqual([...manifest.permissions].sort(), [...permissions].sort(),
      `${manifest.id} 权限清单应与实际使用的能力一致`);
  };
  // 平台插件自带登录面板：除平台接口与登录方式外，还要用 ctx.platform.call 调自己声明的 auth 接口（platform.call）；
  // 不再带设置页权限（plugin.quick / ui.actions）。
  exact(read('zilux2.platform.netease'), ['platform.login', 'platform.api', 'platform.provide', 'platform.call']);
  exact(read('zilux2.platform.soda'), ['platform.login', 'platform.api', 'platform.provide', 'platform.call']);
  exact(read('zilux2.platform.local'), ['platform.login', 'platform.api', 'platform.provide']);
  exact(read('zilux2.home.liked.netease'), ['platform.call', 'home.tile', 'ui.actions']);
  exact(read('zilux2.home.today'), ['platform.call', 'home.tile', 'ui.actions']);
  // 桌面胶囊的设置页由插件自己注册（ctx.settings.page），因此还声明 plugin.settings
  exact(read('zilux2.desktop.capsule'), ['desktop.capsule', 'plugin.settings']);
  // 功能插件：投送（AirPlay）/ 手机遥控 / 动态壁纸。贡献点与权限一一对应：
  // feature.* 贡献 ↔ 同名权限（宿主门禁 + 端口权限）；ui.rail.* ↔ ui.rail；ui.quick.* ↔ ui.quick。
  exact(read('zilux2.airplay'), ['feature.airplay', 'ui.rail', 'ui.quick']);
  exact(read('zilux2.remote'), ['feature.remote', 'plugin.settings']);
  exact(read('zilux2.wallpaper'), ['feature.wallpaper', 'desktop.wallpaper', 'ui.rail', 'plugin.settings', 'ui.actions']);
  assert.equal(read('zilux2.platform.netease').version, '1.5.0');
  assert.equal(read('zilux2.home.today').version, '2.2.0');
  assert.equal(read('zilux2.desktop.capsule').version, '2.0.0');
});
