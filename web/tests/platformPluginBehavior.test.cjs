// Run with: node --test web/tests/platformPluginBehavior.test.cjs
// 真实执行官方平台插件 entry.js（data: URL ESM import）与内容磁贴 entry.js：
//  - 平台插件声明平台定义与登录方式，并在定义里自带登录面板 login(host)（模块自管）——
//    不再在设置界面注册平台登录页，也不调用宿主全局 openLogin；
//  - 平台停用时内容磁贴显示占位/引导，正常时只通过 ctx.platform.call 取数；
//  - 已删除的主题 id 回退到「原版磁贴」结构。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { installDom } = require('./helpers/pluginTestKit.cjs');

const pluginsRoot = path.resolve(__dirname, '..', '..', 'plugins');
const importEntry = (dir) => import(
  `data:text/javascript;base64,${Buffer.from(fs.readFileSync(path.join(pluginsRoot, dir, 'entry.js'), 'utf8'), 'utf8').toString('base64')}`
);
const entryOf = (dir) => fs.readFileSync(path.join(pluginsRoot, dir, 'entry.js'), 'utf8');

function makeContext() {
  const calls = {
    provide: [], quickPages: [], settingsPages: [], tiles: [], toasts: [], openSettings: [], openQuick: [],
    openLogin: [], platformCalls: [], played: [], refreshTiles: 0, platformListeners: 0, authListeners: 0,
  };
  const ctx = {
    plugin: { id: 'test', name: 'test', version: '1.1.0', author: '', description: '', contributions: [], permissions: [] },
    settings: { get: () => undefined, set: () => {}, onChanged: () => () => {}, toggle: () => () => {}, page: (spec) => { calls.settingsPages.push(spec); return () => {}; } },
    quick: {
      toggle: () => () => {},
      page: (spec) => { calls.quickPages.push(spec); return () => {}; },
      refresh: () => {},
    },
    platform: {
      provide: (definition) => { calls.provide.push(definition); return () => {}; },
      call: async (platform, api, op, params, options) => {
        calls.platformCalls.push({ platform, api, op, params, options });
        return ctx.__call(platform, api, op, params, options);
      },
      platforms: () => [], enabled: () => true, callable: () => true, displayName: () => '',
      onChanged: (listener) => { calls.platformListeners++; return () => { listener; }; },
    },
    home: {
      registerTile: (definition) => { calls.tiles.push(definition); return () => {}; },
      refreshTiles: () => { calls.refreshTiles++; },
    },
    actions: {
      toast: (...args) => { calls.toasts.push(args); },
      openSettings: (key) => { calls.openSettings.push(key); },
      openQuick: (tab) => { calls.openQuick.push(tab); },
      openLogin: (source) => { calls.openLogin.push(source); },
      onAuthChange: (listener) => { calls.authListeners++; return () => { listener; }; },
      playTracks: (tracks, index) => { calls.played.push({ tracks, index }); }, focusSearch: () => {},
    },
    storage: { get: () => undefined, set: () => {}, remove: () => {} },
    onCleanup: () => {}, isActive: () => true,
    __call: async () => ({}),
  };
  return { ctx, calls };
}

function findButton(root, label) {
  const buttons = [...root.querySelectorAll('button')];
  const button = buttons.find((item) => item.textContent.trim() === label);
  assert.ok(button, `button "${label}" not found; available: ${buttons.map((b) => b.textContent).join(' / ')}`);
  return button;
}

test('platform plugins only provide platform definitions and no longer register login settings pages', async () => {
  for (const key of ['netease', 'qq', 'kugou', 'soda', 'local']) {
    const dir = `zilux2.platform.${key}`;
    const { ctx, calls } = makeContext();
    const mod = await importEntry(dir);
    assert.equal(typeof mod.activate, 'function', `${dir} entry must export activate(ctx)`);
    await mod.activate(ctx);
    assert.equal(calls.provide.length, 1, `${dir} must provide exactly one platform definition`);
    const definition = calls.provide[0];
    assert.equal(definition.id, key);
    assert.ok(Array.isArray(definition.apis) && definition.apis.includes('auth'), `${dir} definition.apis must include auth`);
    assert.ok(definition.auth && Array.isArray(definition.auth.methods), `${dir} definition.auth.methods`);
    assert.ok(definition.ops && Object.keys(definition.ops).length >= 1, `${dir} definition.ops`);
    if (key === 'local') assert.equal(definition.login, undefined, `${dir} 本地曲库无需登录，不提供登录面板`);
    else assert.equal(typeof definition.login, 'function', `${dir} 平台插件必须自带登录面板 definition.login(host)`);
    assert.equal(calls.quickPages.length, 0, `${dir} 不应再在便捷设置里注册平台登录页`);
    assert.equal(calls.settingsPages.length, 0, `${dir} 不应再在完整设置里注册平台登录页`);
    assert.equal(calls.openLogin.length, 0, `${dir} must not call the host global openLogin action`);
    const entry = entryOf(dir);
    assert.equal(/ctx\.quick\.page|ctx\.settings\.page/.test(entry), false, `${dir} entry 不应再注册设置页`);
    assert.equal(/renderLogin|plugin-account|plugin-qr/.test(entry), false, `${dir} 的平台登录面板代码应已删除`);
    for (const forbidden of ['document.cookie', 'localStorage', 'MUSIC_U', 'access_token', 'refresh_token']) {
      assert.ok(!entry.includes(forbidden), `${dir} must not access credentials directly (${forbidden})`);
    }
  }
});

test('content tile guards on disabled platform and fetches liked tracks only through ctx.platform.call', async () => {
  const dom = installDom();
  const document = dom.document;
  const { ctx, calls } = makeContext();
  let platformEnabled = false;
  ctx.platform.enabled = (id) => platformEnabled && id === 'netease';
  ctx.__call = async (platform, api, op, params) => {
    assert.equal(platform, 'netease');
    assert.equal(platformEnabled, true, 'must never call the broker when the platform plugin is disabled');
    if (op === 'overview') return { sources: [{ source: 'netease', loggedIn: true, nickname: '云村测试', liked: { id: 'L1', count: 2 }, playlists: [] }] };
    if (op === 'playlist') {
      assert.equal(params.id, 'L1');
      return { tracks: [
        { id: 't1', title: '晴天', artist: '周杰伦', durationMs: 269000, source: 'netease' },
        { id: 't2', title: '稻香', artist: '周杰伦', durationMs: 223000, source: 'netease' },
      ] };
    }
    throw new Error('unexpected op ' + op);
  };
  const mod = await importEntry('zilux2.home.liked.netease');
  await mod.activate(ctx);
  assert.equal(calls.tiles.length, 1);
  const tile = calls.tiles[0];
  const rc = {
    tile: { id: tile.id, key: 'zilux2.home.liked.netease::collection:netease', pluginId: 'zilux2.home.liked.netease', pluginName: '网易云收藏', title: tile.title, theme: 'original' },
    size: { w: 2, h: 2 }, getSetting: (_k, fallback) => fallback, setSetting: () => {}, refresh: () => {}, toast: () => {}, openSettings: () => {},
  };

  const disabledView = await tile.render(rc);
  assert.ok(disabledView.element instanceof dom.window.HTMLElement);
  assert.match(disabledView.element.textContent, /平台插件未启用/);
  assert.equal(calls.platformCalls.length, 0, 'disabled platform: tile never calls the API');
  findButton(disabledView.element, '打开插件设置').click();
  assert.deepEqual(calls.openSettings, ['plugins']);

  platformEnabled = true;
  const view = await tile.render(rc);
  assert.match(view.element.textContent, /网易云收藏/);
  assert.match(view.element.textContent, /共 2 首/);
  findButton(view.element, '播放全部').click();
  assert.equal(calls.played.length, 1);
  assert.equal(calls.played[0].tracks.length, 2);
  assert.deepEqual(calls.platformCalls.map((item) => item.op), ['overview', 'playlist']);
  assert.equal(calls.platformCalls[0].platform, 'netease');
  assert.equal(calls.platformCalls[0].api, 'library');
  assert.equal(calls.platformCalls[1].params.id, 'L1');

  // 已删除的主题 id（minimal-player）回退到「原版磁贴」结构
  const fallbackView = await tile.render({ ...rc, tile: { ...rc.tile, theme: 'minimal-player' } });
  assert.equal(fallbackView.element.dataset.theme, 'original', '已删除的主题应回退到原版磁贴');
  assert.ok(fallbackView.element.classList.contains('zlx-orig'));
  assert.match(fallbackView.element.textContent, /网易云收藏/);
  dom.cleanup();
});

test('logged-out content tile shows login guidance that opens quick settings', async () => {
  const dom = installDom();
  const document = dom.document;
  const { ctx, calls } = makeContext();
  ctx.platform.enabled = () => true;
  ctx.__call = async (_platform, _api, op) => {
    if (op === 'overview') return { sources: [{ source: 'netease', loggedIn: false }] };
    throw new Error('unexpected op ' + op);
  };
  const mod = await importEntry('zilux2.home.liked.netease');
  await mod.activate(ctx);
  const tile = calls.tiles[0];
  const view = await tile.render({
    tile: { id: tile.id, key: 'zilux2.home.liked.netease::collection:netease', pluginId: 'zilux2.home.liked.netease', pluginName: '网易云收藏', title: tile.title, theme: 'original' },
    size: { w: 2, h: 2 }, getSetting: (_k, fallback) => fallback, setSetting: () => {}, refresh: () => {}, toast: () => {}, openSettings: () => {},
  });
  assert.match(view.element.textContent, /网易云音乐尚未登录/);
  findButton(view.element, '打开登录').click();
  assert.deepEqual(calls.openQuick, ['play']);
  dom.cleanup();
});
