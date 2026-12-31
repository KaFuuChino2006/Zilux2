// Run with: node --test web/tests/officialPlugins.test.cjs
// 官方插件（平台登录/API、首页内容磁贴、桌面胶囊）的契约检查：
//  - 平台插件清单声明 platform.login.<id> / platform.api.<id>，并在 platform 段自述登录方式与 ops；
//  - 真正执行入口 activate(ctx)，验证它向 ctx.platform.provide 提供的定义与清单一致，
//    且不再在设置界面注册平台登录页（登录统一走宿主登录浮层与「设置 → 账号」）；
//  - 内容磁贴插件只通过 ctx.platform.call(...) 取数，并在 dependencies 中声明依赖平台插件，自带「原版磁贴」与「简约」两套主题；
//  - 桌面胶囊由 desktop.capsule 贡献插件提供，宿主凭该贡献门控 OSD，且不重复注册桌面胶囊设置页。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const project = path.resolve(__dirname, '..', '..');
const pluginsRoot = path.join(project, 'plugins');
const read = (relative) => fs.readFileSync(path.join(project, relative), 'utf8');
const pluginDirs = () => fs.readdirSync(pluginsRoot, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
const manifestOf = (dir) => JSON.parse(fs.readFileSync(path.join(pluginsRoot, dir, 'plugin.json'), 'utf8'));
const entryOf = (dir) => fs.readFileSync(path.join(pluginsRoot, dir, 'entry.js'), 'utf8');
const importEntry = (dir) => import(`data:text/javascript;base64,${Buffer.from(entryOf(dir), 'utf8').toString('base64')}`);

function makeMockCtx() {
  const calls = {
    provide: [], quickPages: [], quickToggles: [], tiles: [], settingsPages: [],
    toasts: [], openSettings: [], openQuick: [], openLogin: [], platformCalls: [],
    authListeners: [], platformListeners: [], refreshTiles: 0, cleanup: [],
  };
  const ctx = {
    plugin: { id: 'test', name: 'test', version: '1.0.0', author: '', description: '', contributions: [], permissions: [] },
    settings: {
      get: () => undefined, set: () => {}, onChanged: () => () => {},
      toggle: (spec) => { calls.quickToggles.push(spec); return () => {}; },
      page: (spec) => { calls.settingsPages.push(spec); return () => {}; },
    },
    quick: {
      toggle: (spec) => { calls.quickToggles.push(spec); return () => {}; },
      page: (spec) => { calls.quickPages.push(spec); return () => {}; },
      refresh: () => {},
    },
    platform: {
      provide: (definition) => { calls.provide.push(definition); return () => {}; },
      call: async (...args) => { calls.platformCalls.push(args); return {}; },
      platforms: () => [], enabled: () => true, callable: () => true, displayName: () => '',
      onChanged: (listener) => { calls.platformListeners.push(listener); return () => {}; },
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
      onAuthChange: (listener) => { calls.authListeners.push(listener); return () => {}; },
      playTracks: () => {}, focusSearch: () => {},
    },
    storage: { get: () => undefined, set: () => {}, remove: () => {} },
    onCleanup: (fn) => { calls.cleanup.push(fn); },
    isActive: () => true,
  };
  return { ctx, calls };
}

const platformDirs = pluginDirs().filter((d) => d.startsWith('zilux2.platform.'));
const homeDirs = pluginDirs().filter((d) => d.startsWith('zilux2.home.'));

test('platform plugins declare login + API contributions and their platform descriptor matches the manifest', async () => {
  assert.deepEqual([...platformDirs].sort(), [
    'zilux2.platform.kugou', 'zilux2.platform.local', 'zilux2.platform.netease', 'zilux2.platform.qq', 'zilux2.platform.soda',
  ]);
  for (const dir of platformDirs) {
    const manifest = manifestOf(dir);
    const key = dir.slice('zilux2.platform.'.length);
    assert.equal(manifest.id, dir);
    assert.equal(manifest.runtime, 'web');
    assert.equal(manifest.apiVersion, 1);
    assert.equal(manifest.entry, 'entry.js');
    assert.equal(manifest.version, '1.5.0');
    // 需要登录的平台：自带登录面板，通过 ctx.platform.call 调自己声明的 auth 接口（platform.call）。
    // 本地曲库无需登录，不提供登录面板，也不需要 platform.call。
    const loginFree = manifest.platform.auth.methods.length === 1 && manifest.platform.auth.methods[0] === 'none';
    assert.deepEqual([...manifest.permissions].sort(), loginFree
      ? ['platform.api', 'platform.login', 'platform.provide']
      : ['platform.api', 'platform.call', 'platform.login', 'platform.provide'],
      `${dir} 只需要声明平台接口、登录方式与登录面板用到的 platform.call，不再需要设置页（plugin.quick / ui.actions）权限`);
    assert.ok(manifest.contributions.includes(`platform.login.${key}`), `${dir} must contribute platform.login.${key}`);
    assert.ok(manifest.contributions.includes(`platform.api.${key}`), `${dir} must contribute platform.api.${key}`);
    assert.ok(!('dependencies' in manifest) || !manifest.dependencies || Object.keys(manifest.dependencies).length === 0,
      `${dir} should not depend on other plugins`);

    const declared = manifest.platform;
    assert.ok(declared && typeof declared === 'object', `${dir} manifest must carry a platform section`);
    assert.equal(declared.id, key);
    assert.ok(Array.isArray(declared.apis) && declared.apis.includes('auth'), `${dir} platform.apis must include auth`);
    assert.ok(Array.isArray(declared.auth?.methods) && declared.auth.methods.length > 0, `${dir} platform.auth.methods must not be empty`);
    for (const method of declared.auth.methods) assert.ok(['qr', 'web', 'cookie', 'none'].includes(method), `${dir} auth method ${method}`);
    assert.ok(declared.ops && typeof declared.ops === 'object' && Object.keys(declared.ops).length >= 2, `${dir} platform.ops required`);
    for (const [opName, op] of Object.entries(declared.ops)) {
      assert.ok(op.method === 'GET' || op.method === 'POST', `${dir} ${opName} method`);
      assert.ok(typeof op.path === 'string' && op.path.startsWith('/api/'), `${dir} ${opName} path`);
      assert.ok(['session', 'qr', 'web', 'cookie', 'none'].includes(op.auth), `${dir} ${opName} auth`);
    }
    // 平台自持登录：需要登录的平台必须声明 auth.status / auth.logout / auth.verify；本地曲库（none）只需 auth.status
    const requiredOps = loginFree ? ['auth.status'] : ['auth.status', 'auth.verify', 'auth.logout'];
    for (const requiredOp of requiredOps) {
      assert.ok(requiredOp in declared.ops, `${dir} must declare ${requiredOp}`);
    }
    if (declared.auth.methods.includes('qr')) {
      assert.ok('auth.qr' in declared.ops && 'auth.loginStatus' in declared.ops, `${dir} qr login needs auth.qr + auth.loginStatus`);
      assert.equal(declared.ops['auth.qr'].auth, 'qr');
    }
    if ('auth.quickAccount' in declared.ops || 'auth.quickLogin' in declared.ops) {
      assert.ok('auth.quickAccount' in declared.ops && 'auth.quickLogin' in declared.ops, `${dir} 本机 QQ 快捷登录需要同时声明 quickAccount + quickLogin`);
      assert.equal(declared.ops['auth.quickAccount'].auth, 'qr');
      assert.equal(declared.ops['auth.quickLogin'].auth, 'qr');
    }
    if ('auth.import' in declared.ops) {
      assert.ok(declared.auth.methods.includes('cookie'), `${dir} auth.import 需要在 auth.methods 声明 cookie`);
      assert.equal(declared.ops['auth.import'].auth, 'cookie');
      assert.equal(declared.ops['auth.import'].method, 'POST');
      assert.deepEqual(declared.ops['auth.import'].body, ['cookie'], `${dir} 粘贴导入的 cookie 参数走 JSON 请求体`);
      for (const [opName, op] of Object.entries(declared.ops)) {
        if (op.body !== undefined) {
          assert.equal(op.method, 'POST', `${dir} ${opName} 只有 POST 接口可以声明 body`);
          assert.ok(Array.isArray(op.body) && op.body.every((name) => /^[A-Za-z_][A-Za-z0-9_]{0,39}$/.test(name)), `${dir} ${opName} body 必须是参数名数组`);
        }
      }
    }
    if (declared.auth.methods.includes('web')) assert.ok('auth.web' in declared.ops, `${dir} web login needs auth.web`);

    // 实际执行入口：provide 的定义必须与清单声明一致；设置界面不再注册平台登录页
    const { ctx, calls } = makeMockCtx();
    const mod = await importEntry(dir);
    assert.equal(typeof mod.activate, 'function', `${dir} entry must export activate(ctx)`);
    await mod.activate(ctx);
    assert.equal(calls.provide.length, 1, `${dir} must provide exactly one platform definition`);
    const definition = calls.provide[0];
    assert.equal(definition.id, key);
    assert.deepEqual(definition.apis, declared.apis, `${dir} definition.apis must match manifest`);
    assert.deepEqual(definition.auth?.methods, declared.auth.methods, `${dir} definition.auth.methods must match manifest`);
    assert.deepEqual(Object.keys(definition.ops || {}).sort(), Object.keys(declared.ops).sort(),
      `${dir} definition.ops must match manifest platform.ops`);
    if (loginFree) {
      assert.equal(definition.login, undefined, `${dir} 本地曲库无需登录，不提供登录面板`);
    } else {
      assert.equal(typeof definition.login, 'function', `${dir} 必须提供自己的登录面板（definition.login(host)）`);
    }
    assert.equal(calls.openLogin.length, 0, `${dir} must not rely on the host global openLogin action`);
    assert.equal(calls.quickPages.length, 0, `${dir} must not register a login page in quick settings`);
    assert.equal(calls.settingsPages.length, 0, `${dir} must not register a login page in full settings`);
    const entry = entryOf(dir);
    assert.equal(entry.includes('ctx.quick.page'), false, `${dir} entry should not register a settings page`);
    assert.equal(entry.includes('ctx.settings.page'), false, `${dir} entry should not register a settings page`);
    if (loginFree) {
      assert.ok(entry.includes('library.recentMerged'), `${dir} must advertise the merged recent-play API`);
    } else {
      assert.ok(entry.includes('library.overview') && entry.includes('discover.charts'),
        `${dir} must advertise library + discover data operations`);
      if (declared.auth.methods.includes('qr')) assert.ok(entry.includes('auth.qr'), `${dir} must advertise auth.qr`);
      assert.ok(entry.includes('auth.web'), `${dir} must advertise auth.web`);
    }
    for (const forbidden of ['document.cookie', 'localStorage', 'MUSIC_U', 'access_token', 'refresh_token']) {
      assert.ok(!entry.includes(forbidden), `${dir} must not access credentials directly (${forbidden})`);
    }
  }

  // 宿主侧真实鉴权（见 tests/host-rules）：不再有硬编码平台白名单，按清单声明鉴权并检查启停/依赖/权限
  const broker = read('src/Zilux2/PluginPlatformBroker.cs');
  assert.ok(broker.includes('PluginPlatformPolicy.Authorize'), 'host broker must authorize through PluginPlatformPolicy');
  assert.ok(!broker.includes('"netease"') && !broker.includes('"kugou"') && !broker.includes('"qq"'),
    'host broker must not hardcode platform whitelists');
  const policy = read('src/Zilux2/PluginPlatformPolicy.cs');
  assert.ok(policy.includes('"platform.call"'), 'host policy must require platform.call for data calls');
  assert.ok(policy.includes('"platform.login." + platform'), 'host policy must require the provider login contribution');
  assert.ok(policy.includes('"platform.api." + platform'), 'host policy must require the provider API contribution');
  const vault = read('src/Zilux2/PluginCredentialVault.cs');
  assert.ok(vault.includes('plugin-data') && vault.includes('account.json') && vault.includes('public static void Purge'),
    'credentials must live in the per-plugin credential vault and be purgeable on uninstall');
});

test('content tile plugins own one home card each, fetch data only through platform APIs and ship original + minimal themes', async () => {
  assert.equal(homeDirs.length, 14, 'expected the 14 original-home module plugins');
  for (const dir of homeDirs) {
    const manifest = manifestOf(dir);
    assert.equal(manifest.id, dir);
    assert.equal(manifest.runtime, 'web');
    assert.equal(manifest.version, '2.2.0');
    assert.ok(manifest.permissions.includes('platform.call'), `${dir} must declare platform.call permission`);
    assert.ok(manifest.permissions.includes('home.tile'), `${dir} must declare home.tile permission`);
    assert.ok(manifest.contributions.some((c) => c.startsWith('home.tile.')), `${dir} must contribute a home.tile.<id>`);
    const deps = manifest.dependencies || {};
    const platformDeps = Object.keys(deps).filter((id) => id.startsWith('zilux2.platform.'));
    for (const platformId of platformDeps) {
      assert.equal(typeof deps[platformId], 'string', `${dir} dependency ${platformId} needs a version constraint`);
      assert.ok(pluginDirs().includes(platformId), `${dir} depends on unknown plugin ${platformId}`);
    }
    const entry = entryOf(dir);
    assert.ok(entry.includes('ctx.home.registerTile('), `${dir} must register a home tile`);
    assert.ok(/ctx\.platform\.call\s*\(/.test(entry), `${dir} must fetch content through ctx.platform.call`);
    assert.ok(entry.includes('const HOME_THEMES = [') && entry.includes('themes: HOME_THEMES'), `${dir} must ship its own theme list`);
    assert.ok(entry.includes("defaultTheme: 'original'"), `${dir} must default to the original card theme`);
    assert.ok(entry.includes('autoLayout: true'), `${dir} joins the canonical home flow layout`);
    for (const removed of ['minimal-player', 'neon-console', 'orbital', 'holo-deck', 'aurora']) {
      assert.equal(entry.includes(removed), false, `${dir} 不应再包含已删除的主题 ${removed}`);
    }
    for (const forbidden of ['document.cookie', 'localStorage', 'MUSIC_U', 'access_token', 'refresh_token']) {
      assert.ok(!entry.includes(forbidden), `${dir} must not access credentials directly (${forbidden})`);
    }

    const { ctx, calls } = makeMockCtx();
    const mod = await importEntry(dir);
    await mod.activate(ctx);
    assert.equal(calls.tiles.length, 1, `${dir} must register exactly one tile`);
    const tile = calls.tiles[0];
    assert.ok(typeof tile.id === 'string' && tile.id.length > 0, `${dir} tile id`);
    assert.ok(typeof tile.title === 'string' && tile.title.length > 0, `${dir} tile title`);
    assert.equal(typeof tile.render, 'function', `${dir} tile render`);
    assert.equal(tile.themes.length, 2, `${dir} tile must expose the original theme plus the minimal theme`);
    assert.equal(tile.themes[0].id, 'original');
    assert.equal(tile.themes[0].name, '原版磁贴');
    assert.equal(tile.themes[1].id, 'minimal');
    assert.equal(tile.themes[1].name, '简约');
    assert.equal(tile.defaultTheme, 'original');
    assert.equal(tile.autoLayout, true);
    assert.equal(typeof tile.order, 'number', `${dir} tile order keeps the canonical home sequence`);
    assert.ok(tile.defaultSpan && tile.defaultSpan.w >= 2 && tile.defaultSpan.h >= 1, `${dir} tile defaultSpan`);
    assert.equal(calls.openLogin.length, 0, `${dir} must not open host global login`);
    assert.ok(calls.platformListeners.length >= 1 && calls.authListeners.length >= 1,
      `${dir} should refresh its tile when auth or platform availability changes`);
    assert.ok(calls.cleanup.length >= 0);
  }
});

test('capsule plugin owns the desktop.capsule contribution and provides its own settings page', async () => {
  const dir = 'zilux2.desktop.capsule';
  const manifest = manifestOf(dir);
  assert.equal(manifest.id, 'zilux2.desktop.capsule');
  assert.equal(manifest.version, '2.0.0');
  assert.deepEqual(manifest.contributions, ['desktop.capsule']);
  assert.deepEqual([...manifest.permissions].sort(), ['desktop.capsule', 'plugin.settings']);
  // 插件入口（TS 源）在激活时注册自己的「设置 → 桌面胶囊」页（ctx.settings.page + 自定义渲染），
  // 设置页里不再有内置的 osd 面板；停用 / 卸载后页面随注册注销一起消失。
  const { installDom, createTsLoader } = require('./helpers/pluginTestKit.cjs');
  const dom = installDom();
  try {
    const loader = createTsLoader();
    const mod = loader.load('web/src/featureEntries/capsule.ts');
    const pages = [];
    const ctx = {
      plugin: {
        id: manifest.id, name: manifest.name, version: manifest.version, author: 'Zilux2', description: '',
        contributions: manifest.contributions, permissions: manifest.permissions,
      },
      settings: { page: (spec) => { pages.push(spec); return () => {}; } },
      host: { invoke: async () => ({ settings: {} }), on: () => () => {}, available: () => true },
      onCleanup: () => {}, isActive: () => true,
    };
    mod.activate(ctx);
    assert.equal(pages.length, 1, '「设置 → 桌面胶囊」页由插件自己注册');
    assert.equal(pages[0].key, 'capsule');
    assert.equal(pages[0].fields[0].kind, 'custom', '胶囊设置页用插件自定义渲染（总开关 / 预设 / 各子项 / 停留时长）');
  } finally {
    dom.cleanup();
  }
  const app = read('web/src/ui/app.ts');
  assert.ok(!app.includes("key: 'osd', label: '桌面胶囊'"), '壳里不再内置桌面胶囊设置页');
  const host = read('src/Zilux2/MainWindow.xaml.cs');
  assert.ok(host.includes('OsdEffectiveEnabled => _osdSettings.Enabled && _capsulePluginAvailable'));
  assert.ok(host.includes('FindPluginContribution(PluginContributions.DesktopCapsule)'));
  assert.ok(read('src/Zilux2/PluginCatalogService.cs').includes('public const string DesktopCapsule = "desktop.capsule"'));
  assert.ok(read('src/Zilux2/WebViewHost.cs').includes('_window.RefreshFeaturePluginActivation();'));
});

test('official plugin packaging script covers platform, home and desktop plugins', () => {
  const script = read('web/scripts/package-official-plugins.ps1');
  assert.ok(script.includes('zilux2.platform.*'));
  assert.ok(script.includes('zilux2.home.*'));
  assert.ok(script.includes('zilux2.desktop.*'));
});
