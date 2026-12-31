// Run with: node --test web/tests/pluginActivationLifecycle.test.cjs
// 真实执行 pluginDependencies.ts + pluginRuntime.ts + pluginActivation.ts（宿主消息经 chrome.webview 桥注入）：
// 依赖约束/环检测、插件解析后按拓扑顺序激活、前置失败时依赖者不启动并回滚已注册资源、
// 平台插件停用（即使快照里磁贴仍标记启用）时平台/磁贴/设置全部注销、恢复启用与版本变更重激活、
// 前置插件被移除时依赖者停用、版本约束在运行时门控、启用/停用命令的宿主消息形状。
// 仅用 setPluginEntryLoaderForTests 替换 Blob 动态 import 这一不可在 Node 中执行的加载步骤。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const ts = require('typescript');
const { installDom, createTsLoader, flush } = require('./helpers/pluginTestKit.cjs');

const ALPHA = 'test.platform.alpha';
const BETA = 'test.platform.beta';
const LIKED = 'test.home.alpha.liked';
const DAILY = 'test.home.alpha.daily';
const BETA_TILE = 'test.home.beta.liked';
const INDEPENDENT = 'test.home.gamma.notes';

function makePlugin(overrides) {
  return {
    id: 'test.plugin', name: '测试插件', version: '1.0.0', author: 'Zilux2 Test', description: '',
    runtime: 'web', apiVersion: 1, manifestVersion: 1,
    permissions: [], contributions: [], tags: [], updatedAt: '2026-12-25T00:00:00Z',
    enabled: true, dependencies: {}, entrySource: '', entryError: '',
    ...overrides,
  };
}

function platformEntrySource(id, failing) {
  const register = failing
    ? `ctx.platform.provide({ id: '${id}', name: 'Beta 音乐', shortName: 'Beta', apis: ['auth'], auth: { methods: ['qr'] }, ops: { 'auth.status': { op: 'auth.status', label: '登录状态' } } });
  ctx.onCleanup(() => P.events.push('cleanup:' + ctx.plugin.id));`
    : `ctx.platform.provide({
    id: '${id}', name: 'Alpha 音乐', shortName: 'Alpha',
    apis: ['auth', 'library'],
    auth: { methods: ['qr', 'web'] },
    ops: { 'auth.status': { op: 'auth.status', label: '登录状态' }, 'library.liked': { op: 'library.liked', label: '我喜欢的音乐' } },
  });
  ctx.settings.toggle({ key: 'alpha-enabled', label: 'Alpha 演示开关', hint: '默认开启', default: true, tab: 'play', onChange: (value) => P.events.push('toggle:' + ctx.plugin.id + ':' + value) });
  ctx.onCleanup(() => P.events.push('cleanup:' + ctx.plugin.id));`;
  const tail = failing
    ? `P.events.push('throw:' + ctx.plugin.id); throw new Error('boom');`
    : `return () => P.events.push('returned-dispose:' + ctx.plugin.id);`;
  return `
export async function activate(ctx) {
  const P = globalThis.__pluginProbe;
  P.events.push('activate:' + ctx.plugin.id + ':self=' + ctx.platform.enabled('${id}'));
  ${register}
  ${tail}
}
export function deactivate() {
  globalThis.__pluginProbe.events.push('deactivate:${id}');
}
`;
}

function tileEntrySource(tileId, title, providerId) {
  return `
export async function activate(ctx) {
  const P = globalThis.__pluginProbe;
  P.events.push('activate:' + ctx.plugin.id + ':provider=' + ctx.platform.enabled('${providerId}'));
  ctx.home.registerTile({
    id: '${tileId}', title: '${title}', subtitle: '行为测试磁贴', icon: 'T',
    themes: [
      { id: 'original', name: '原版磁贴', hint: '插件自带主题一', chrome: 'card' },
      { id: 'studio', name: '工作台', hint: '插件自带主题二', chrome: 'bare' },
    ],
    defaultTheme: 'original',
    render(context) {
      const el = document.createElement('div');
      el.textContent = context.tile.theme + ':' + context.size.w + 'x' + context.size.h;
      return { element: el };
    },
  });
  ctx.onCleanup(() => P.events.push('cleanup:' + ctx.plugin.id));
  return () => P.events.push('returned-dispose:' + ctx.plugin.id);
}
export function deactivate() {
  globalThis.__pluginProbe.events.push('deactivate:' + '${tileId}' + ':' + '${providerId}');
}
`;
}

function esmToCjs(source, filename) {
  return ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
    fileName: filename,
  }).outputText;
}

function makeEntryLoader() {
  const loaded = [];
  function loader(source, pluginId) {
    loaded.push(pluginId);
    const module = { exports: {} };
    const code = esmToCjs(source, `${pluginId}.entry.js`);
    const wrapper = vm.runInThisContext(`(function (exports, require, module) {\n${code}\n})`, { filename: `${pluginId}.entry.js` });
    wrapper(module.exports, (spec) => { throw new Error(`入口模块不应在激活阶段 require 外部模块: ${spec}`); }, module);
    return Promise.resolve(module.exports);
  }
  return { loader, loaded };
}

function indexOfEvent(events, prefix) {
  return events.findIndex((event) => event.startsWith(prefix));
}

test('frontend dependency model: constraints, problems, cycles, cascade', () => {
  const loader = createTsLoader();
  const deps = loader.load('web/src/core/pluginDependencies.ts');

  assert.deepEqual([...deps.parseVersion('1.2')], [1, 2, 0, 0]);
  assert.equal(deps.parseVersion('1.2.x'), null);
  assert.equal(deps.satisfies('1.2.3', '^1.0.0'), true);
  assert.equal(deps.satisfies('2.0.0', '^1.0.0'), false);
  assert.equal(deps.satisfies('0.2.5', '^0.2.3'), true);
  assert.equal(deps.satisfies('0.3.0', '^0.2.3'), false);
  assert.equal(deps.satisfies('1.2.9', '~1.2.0'), true);
  assert.equal(deps.satisfies('1.3.0', '~1.2.0'), false);
  assert.equal(deps.satisfies('1.9.5', '>=1.2.0 <2.0.0'), true);
  assert.equal(deps.satisfies('2.0.0', '>=1.2.0 <2.0.0'), false);
  assert.equal(deps.satisfies('2.1.0', '1.0.0 || >=2.0.0'), true);
  assert.equal(deps.satisfies('1.5.0', '1.0.0 || >=2.0.0'), false);
  assert.equal(deps.satisfies('1.5.0', 'nonsense'), false);
  assert.equal(deps.isValidConstraint('>= 1.0.0'), false);
  assert.equal(deps.isValidPluginId('../evil'), false);

  const base = [
    { id: 'base', version: '1.2.0', enabled: true, dependencies: {} },
    { id: 'child', version: '1.0.0', enabled: true, dependencies: { base: '^1.0.0' } },
    { id: 'grand', version: '1.0.0', enabled: true, dependencies: { child: '>=1.0.0' } },
  ];
  assert.equal(deps.dependencyProblem(base[1], base), '');
  assert.equal(deps.dependenciesReady(base[2], base), true);
  assert.deepEqual(deps.activePlugins(base).map((item) => item.id), ['base', 'child', 'grand']);

  // 前置版本不满足 / 缺失 / 自依赖
  const badVersion = { id: 'x', version: '1.0.0', dependencies: { base: '^2.0.0' } };
  assert.match(deps.dependencyProblem(badVersion, base), /版本 1\.2\.0 不满足约束 \^2\.0\.0/);
  assert.match(deps.dependencyProblem({ id: 'x', version: '1.0.0', dependencies: { ghost: '1.0.0' } }, base), /缺少前置插件/);
  assert.match(deps.dependencyProblem({ id: 'x', version: '1.0.0', dependencies: { X: '1.0.0' } }, base), /不能依赖自身/);

  // 停用前置 → 级联不可用；自己不启用也不可用
  const disabledBase = base.map((item) => (item.id === 'base' ? { ...item, enabled: false } : item));
  assert.deepEqual(deps.activePlugins(disabledBase).map((item) => item.id), []);
  assert.equal(deps.isPluginActive({ ...base[0], enabled: false }, base), false);
  assert.deepEqual([...deps.cascadeDisableIds('base', base)], ['child', 'grand']);

  // 环：A↔B，即使都 enabled 也不可用
  const cyclic = [
    { id: 'a', version: '1.0.0', enabled: true, dependencies: { b: '>=1.0.0' } },
    { id: 'b', version: '1.0.0', enabled: true, dependencies: { a: '>=1.0.0' } },
    { id: 'c', version: '1.0.0', enabled: true, dependencies: {} },
  ];
  assert.equal(deps.dependenciesReady(cyclic[0], cyclic), false);
  assert.deepEqual(deps.activePlugins(cyclic).map((item) => item.id), ['c']);
});

test('plugin activation lifecycle: ordered activation, failure rollback, cascade deactivation, re-activation', async () => {
  const dom = installDom();
  // 测试里故意放入一个 activate 会抛错的平台插件来验证回滚；它的 console.error 属于预期输出，这里静音。
  const originalConsoleError = console.error;
  console.error = () => {};
  let exit = 0;
  try {
    const sent = [];
    const messageListeners = [];
    const webview = {
      postMessage(message) { sent.push(message); },
      addEventListener(type, listener) { if (type === 'message') messageListeners.push(listener); },
    };
    window.chrome = { webview };
    globalThis.chrome = window.chrome;

    const loader = createTsLoader();
    const runtime = loader.load('web/src/core/pluginRuntime.ts');
    const activation = loader.load('web/src/core/pluginActivation.ts');
    const platform = loader.load('web/src/core/pluginPlatform.ts');
    const settings = loader.load('web/src/ui/pluginSettingsRegistry.ts');
    const tiles = loader.load('web/src/ui/tileRegistry.ts');

    const probe = { events: [] };
    globalThis.__pluginProbe = probe;

    const entries = makeEntryLoader();
    activation.setPluginEntryLoaderForTests(entries.loader);

    const alphaSource = platformEntrySource('alpha', false);
    const betaSource = platformEntrySource('beta', true);
    const likedSource = tileEntrySource('liked', '我喜欢', 'alpha');
    const dailySource = tileEntrySource('daily', '每日推荐', 'alpha');
    const betaTileSource = tileEntrySource('liked', 'Beta 喜欢', 'beta');
    const notesSource = tileEntrySource('notes', '独立便签', 'none');

    const PLATFORM_PERMISSIONS = ['platform.login', 'platform.api', 'platform.provide', 'plugin.settings'];
    const plugins = {
      [ALPHA]: makePlugin({
        id: ALPHA, name: 'Alpha 平台', version: '1.2.0',
        permissions: PLATFORM_PERMISSIONS, contributions: [`platform.login.alpha`, `platform.api.alpha`],
        entrySource: alphaSource,
        platform: { id: 'alpha', apis: ['auth', 'library'], authMethods: ['qr', 'web'], ops: ['auth.status', 'library.liked'] },
      }),
      [BETA]: makePlugin({
        id: BETA, name: 'Beta 平台', version: '1.0.0',
        permissions: PLATFORM_PERMISSIONS, contributions: [`platform.login.beta`, `platform.api.beta`],
        entrySource: betaSource,
        platform: { id: 'beta', apis: ['auth'], authMethods: ['qr'], ops: ['auth.status'] },
      }),
      [LIKED]: makePlugin({
        id: LIKED, name: 'Alpha 我喜欢', version: '1.0.0',
        permissions: ['platform.call', 'home.tile'], contributions: ['home.tile.liked'],
        dependencies: { [ALPHA]: '>=1.0.0' }, entrySource: likedSource,
      }),
      [DAILY]: makePlugin({
        id: DAILY, name: 'Alpha 每日推荐', version: '1.0.0',
        permissions: ['platform.call', 'home.tile'], contributions: ['home.tile.daily'],
        dependencies: { [ALPHA]: '^1.0.0' }, entrySource: dailySource,
      }),
      [BETA_TILE]: makePlugin({
        id: BETA_TILE, name: 'Beta 我喜欢', version: '1.0.0',
        permissions: ['platform.call', 'home.tile'], contributions: ['home.tile.liked'],
        dependencies: { [BETA]: '>=1.0.0' }, entrySource: betaTileSource,
      }),
      [INDEPENDENT]: makePlugin({
        id: INDEPENDENT, name: '独立便签', version: '1.0.0',
        permissions: ['home.tile'], contributions: ['home.tile.notes'], entrySource: notesSource,
      }),
    };

    function snapshotOf(list) {
      return { v: 1, type: 'pluginRuntime', event: 'snapshot', directory: 'C:/fake/plugins', error: '', notice: '', noticeKind: '', plugins: list };
    }
    function push(message) {
      for (const listener of messageListeners) listener({ data: message });
    }
    async function settle(condition, label) {
      const deadline = Date.now() + 4000;
      while (Date.now() < deadline) {
        if (condition()) {
          await activation.whenPluginActivationsReady();
          await flush(5);
          return;
        }
        await flush(5);
      }
      await activation.whenPluginActivationsReady();
      assert.ok(condition(), `等待超时：${label}`);
    }
    function tileKeys() {
      return tiles.listHomeTiles().map((tile) => tile.key).sort();
    }
    function clearProbe() {
      probe.events.length = 0;
    }

    // 1) 初始化：只发一次 list 请求，重复初始化幂等
    activation.initializePluginActivations();
    const listenersAfterFirstInit = messageListeners.length;
    assert.ok(listenersAfterFirstInit >= 1, '初始化后应至少有一个 webview 消息监听（pluginRuntime）');
    activation.initializePluginActivations();
    const listRequests = sent.filter((message) => message.type === 'pluginRuntime' && message.action === 'list');
    assert.equal(listRequests.length, 1);
    assert.equal(listRequests[0].v, 1);
    assert.equal(messageListeners.length, listenersAfterFirstInit, '重复初始化不应叠加 webview 消息监听');
    assert.equal(activation.hostAvailableForPlugins(), true);

    // 2) 首轮宿主快照：alpha 平台、两个依赖它的磁贴、独立磁贴、损坏的 beta 平台与依赖它的磁贴
    push(snapshotOf([plugins[ALPHA], plugins[BETA], plugins[LIKED], plugins[DAILY], plugins[BETA_TILE], plugins[INDEPENDENT]]));
    await settle(
      () => activation.isPluginActivated(LIKED) && activation.isPluginActivated(DAILY) && activation.isPluginActivated(INDEPENDENT)
        && activation.pluginActivationErrors()[BETA] === 'boom'
        && Boolean(activation.pluginActivationErrors()[BETA_TILE]),
      '首轮激活完成',
    );

    assert.equal(runtime.getPluginRuntimeState().loaded, true);
    assert.deepEqual(activation.listActivatedPlugins().sort(), [ALPHA, DAILY, INDEPENDENT, LIKED].sort());
    assert.equal(activation.isPluginActivated(BETA), false);
    assert.equal(activation.isPluginActivated(BETA_TILE), false);
    assert.match(activation.pluginActivationErrors()[BETA_TILE], /test\.platform\.beta/);
    assert.match(activation.pluginActivationErrors()[BETA_TILE], /未能激活/);
    assert.equal(activation.isPluginActivated(ALPHA), true);

    // 激活顺序：alpha 必须先于两个依赖它的磁贴；重复 / 依赖者不应出现在激活日志里
    const alphaActivate = indexOfEvent(probe.events, `activate:${ALPHA}:`);
    assert.ok(alphaActivate >= 0);
    assert.ok(probe.events.includes(`activate:${ALPHA}:self=false`), 'provide 之前平台尚未注册');
    assert.ok(alphaActivate < indexOfEvent(probe.events, `activate:${LIKED}:provider=true`));
    assert.ok(alphaActivate < indexOfEvent(probe.events, `activate:${DAILY}:provider=true`));
    assert.ok(probe.events.includes(`activate:${INDEPENDENT}:provider=false`));
    assert.ok(indexOfEvent(probe.events, `activate:${BETA}:`) >= 0);
    assert.ok(probe.events.includes(`activate:${BETA}:self=false`));
    assert.ok(probe.events.includes(`cleanup:${BETA}`), 'activate 抛错后已注册资源必须被回滚清理');
    assert.ok(!probe.events.some((event) => event.includes(BETA_TILE)), '前置失败的依赖者入口不应被执行');
    assert.deepEqual([...new Set(entries.loaded)].sort(), [ALPHA, BETA, DAILY, INDEPENDENT, LIKED].sort());
    assert.ok(!entries.loaded.includes(BETA_TILE), '前置激活失败的依赖者不应被加载入口');

    // 平台注册表：alpha 已注册且声明完整；beta 失败后被回滚
    const platformIds = () => platform.listPlatforms().map((item) => item.platform.id).sort();
    assert.deepEqual(platformIds(), ['alpha']);
    const alphaPlatform = platform.getPlatform('alpha');
    assert.equal(alphaPlatform.pluginId, ALPHA);
    assert.equal(alphaPlatform.pluginVersion, '1.2.0');
    assert.deepEqual(alphaPlatform.platform.auth.methods, ['qr', 'web']);
    assert.ok('auth.status' in alphaPlatform.platform.ops && 'library.liked' in alphaPlatform.platform.ops);

    // 便捷设置开关：默认值生效、变更回调触发、值可读回
    const alphaToggle = () => settings.pluginTogglesForTab('play').find((item) => item.pluginId === ALPHA && item.spec.key === 'alpha-enabled');
    assert.ok(alphaToggle(), '平台插件注册的便捷开关应出现在 play 页签');
    assert.equal(alphaToggle().getValue(), true);
    assert.equal(settings.getPluginSetting(ALPHA, 'alpha-enabled', false), true);
    alphaToggle().setValue(false);
    assert.equal(alphaToggle().getValue(), false);
    assert.equal(settings.getPluginSetting(ALPHA, 'alpha-enabled', true), false);
    alphaToggle().setValue(true);
    assert.equal(alphaToggle().getValue(), true);

    // 磁贴注册表：两个 alpha 磁贴 + 独立磁贴；主题由插件自己声明；beta 磁贴未注册
    assert.deepEqual(tileKeys(), [`${DAILY}::daily`, `${INDEPENDENT}::notes`, `${LIKED}::liked`].sort());
    const likedTile = tiles.getHomeTile(LIKED, 'liked');
    assert.deepEqual(likedTile.themes.map((theme) => theme.id), ['original', 'studio']);
    assert.equal(likedTile.defaultTheme, 'original');
    assert.equal(likedTile.pluginVersion, '1.0.0');

    // 3) 宿主级联停用 alpha 平台（这里故意让快照里的磁贴仍标记 enabled:true，验证前端自保）
    clearProbe();
    push(snapshotOf([
      { ...plugins[ALPHA], enabled: false }, plugins[BETA],
      { ...plugins[LIKED], enabled: true }, { ...plugins[DAILY], enabled: true },
      plugins[BETA_TILE], plugins[INDEPENDENT],
    ]));
    await settle(() => !activation.isPluginActivated(ALPHA) && !activation.isPluginActivated(LIKED) && !activation.isPluginActivated(DAILY), '平台停用级联');
    await flush(10);
    assert.deepEqual(activation.listActivatedPlugins().sort(), [INDEPENDENT]);
    assert.deepEqual(platformIds(), []);
    assert.equal(alphaToggle(), undefined, '平台停用后插件便捷开关应被注销');
    assert.deepEqual(tileKeys(), [`${INDEPENDENT}::notes`]);
    assert.equal(tiles.getHomeTile(LIKED, 'liked'), undefined);
    for (const id of [ALPHA, LIKED, DAILY]) {
      assert.ok(probe.events.includes(`cleanup:${id}`), `${id} 的清理回调应被调用`);
      assert.ok(indexOfEvent(probe.events, `returned-dispose:${id}`) >= 0);
    }
    // 平台先于其磁贴停用；每个插件内部顺序：deactivate 导出 → activate 返回的 dispose → onCleanup
    const alphaDeactivate = probe.events.indexOf(`deactivate:alpha`);
    const likedDeactivate = probe.events.indexOf(`deactivate:liked:alpha`);
    assert.ok(alphaDeactivate >= 0 && likedDeactivate >= 0);
    assert.ok(alphaDeactivate < likedDeactivate, '平台必须先于磁贴停用');
    assert.ok(likedDeactivate < probe.events.indexOf(`returned-dispose:${LIKED}`));
    assert.ok(probe.events.indexOf(`returned-dispose:${LIKED}`) < probe.events.indexOf(`cleanup:${LIKED}`));
    assert.ok(!probe.events.includes(`deactivate:${INDEPENDENT}`), '独立插件不受级联影响');

    // 4) 只恢复 alpha 平台（磁贴仍 enabled:false）：仅平台重新激活，磁贴不启动
    clearProbe();
    push(snapshotOf([
      { ...plugins[ALPHA], enabled: true }, plugins[BETA],
      { ...plugins[LIKED], enabled: false }, { ...plugins[DAILY], enabled: false },
      plugins[BETA_TILE], plugins[INDEPENDENT],
    ]));
    await settle(() => activation.isPluginActivated(ALPHA) && platformIds().length === 1, '恢复平台');
    await flush(10);
    assert.deepEqual(activation.listActivatedPlugins().sort(), [ALPHA, INDEPENDENT].sort());
    assert.ok(probe.events.includes(`activate:${ALPHA}:self=false`));
    assert.ok(!probe.events.some((event) => event.startsWith(`activate:${LIKED}`)), '仍停用的磁贴不应被平台恢复顺带激活');
    assert.ok(!probe.events.some((event) => event.startsWith(`activate:${DAILY}`)));
    assert.ok(alphaToggle(), '平台恢复后开关重新注册');
    assert.equal(alphaToggle().getValue(), true, '开关注册时应重新写入默认值');
    assert.deepEqual(tileKeys(), [`${INDEPENDENT}::notes`]);

    // 5) 再启用两个磁贴：平台保持激活（不重跑入口），磁贴按拓扑顺序重新注册
    clearProbe();
    push(snapshotOf([
      { ...plugins[ALPHA], enabled: true }, plugins[BETA],
      { ...plugins[LIKED], enabled: true }, { ...plugins[DAILY], enabled: true },
      plugins[BETA_TILE], plugins[INDEPENDENT],
    ]));
    await settle(() => activation.isPluginActivated(LIKED) && activation.isPluginActivated(DAILY), '恢复磁贴');
    assert.deepEqual(activation.listActivatedPlugins().slice().sort(), [ALPHA, DAILY, INDEPENDENT, LIKED].sort());
    assert.ok(!probe.events.some((event) => event.startsWith(`activate:${ALPHA}`)), '平台未变化不应重复激活');
    assert.ok(probe.events.includes(`activate:${LIKED}:provider=true`));
    assert.ok(probe.events.includes(`activate:${DAILY}:provider=true`));
    assert.deepEqual(tileKeys(), [`${DAILY}::daily`, `${INDEPENDENT}::notes`, `${LIKED}::liked`].sort());
    assert.deepEqual(platformIds(), ['alpha']);

    // 6) 磁贴包更新（updatedAt 改变）：只重新激活被更新的磁贴，前置平台不重启
    clearProbe();
    push(snapshotOf([
      { ...plugins[ALPHA], enabled: true }, plugins[BETA],
      { ...plugins[LIKED], enabled: true, updatedAt: '2026-12-26T00:00:00Z' },
      { ...plugins[DAILY], enabled: true },
      plugins[BETA_TILE], plugins[INDEPENDENT],
    ]));
    await settle(() => probe.events.includes(`activate:${LIKED}:provider=true`) && activation.isPluginActivated(LIKED), '更新后重激活');
    assert.ok(probe.events.includes(`deactivate:liked:alpha`));
    assert.ok(probe.events.includes(`cleanup:${LIKED}`));
    assert.ok(!probe.events.some((event) => event.startsWith(`activate:${ALPHA}`)));
    assert.ok(!probe.events.some((event) => event.startsWith(`activate:${DAILY}`)));
    assert.deepEqual(tileKeys(), [`${DAILY}::daily`, `${INDEPENDENT}::notes`, `${LIKED}::liked`].sort());

    // 7) 宿主快照里移除 alpha 平台（即便磁贴仍标记启用）：依赖者失效并停用
    clearProbe();
    push(snapshotOf([
      plugins[BETA], { ...plugins[LIKED], enabled: true }, { ...plugins[DAILY], enabled: true },
      plugins[BETA_TILE], plugins[INDEPENDENT],
    ]));
    await settle(() => !activation.isPluginActivated(ALPHA) && !activation.isPluginActivated(LIKED) && !activation.isPluginActivated(DAILY), '移除平台');
    await flush(10);
    assert.deepEqual(activation.listActivatedPlugins().sort(), [INDEPENDENT]);
    assert.deepEqual(platformIds(), []);
    assert.equal(alphaToggle(), undefined);
    assert.deepEqual(tileKeys(), [`${INDEPENDENT}::notes`]);
    assert.equal(activation.pluginActivationErrors()[BETA], 'boom');

    // 8) 前置版本不满足约束（alpha 2.0.0）：>=1.0.0 的 liked 仍可激活，^1.0.0 的 daily 被门控
    clearProbe();
    push(snapshotOf([
      { ...plugins[ALPHA], version: '2.0.0' }, plugins[BETA],
      { ...plugins[LIKED], enabled: true }, { ...plugins[DAILY], enabled: true },
      plugins[BETA_TILE], plugins[INDEPENDENT],
    ]));
    await settle(() => activation.isPluginActivated(LIKED), '版本约束门控');
    await flush(10);
    assert.deepEqual(activation.listActivatedPlugins().sort(), [ALPHA, INDEPENDENT, LIKED].sort());
    assert.equal(activation.isPluginActivated(DAILY), false);
    assert.ok(!tileKeys().includes(`${DAILY}::daily`), '版本不满足约束的磁贴不应注册');
    assert.ok(tileKeys().includes(`${LIKED}::liked`));
    assert.equal(platform.getPlatform('alpha').pluginVersion, '2.0.0');

    // 9) 启停命令桥：发送 setEnabled，toggling 中二次点击被拒绝，宿主 result 后解锁并展示错误提示
    assert.equal(runtime.setPluginEnabled({ id: ALPHA, version: '2.0.0' }, false), true);
    const toggleMessage = sent[sent.length - 1];
    assert.equal(toggleMessage.type, 'pluginRuntime');
    assert.equal(toggleMessage.action, 'setEnabled');
    assert.equal(toggleMessage.id, ALPHA);
    assert.equal(toggleMessage.enabled, false);
    assert.equal(runtime.getPluginRuntimeState().toggling, `${ALPHA}@2.0.0`);
    assert.equal(runtime.setPluginEnabled({ id: ALPHA, version: '2.0.0' }, true), false, '启停进行中不应重复发送');
    push({ v: 1, type: 'pluginRuntime', event: 'result', action: 'setEnabled', ok: false, message: '模拟宿主拒绝' });
    assert.equal(runtime.getPluginRuntimeState().toggling, null);
    assert.equal(runtime.getPluginRuntimeState().notice, '模拟宿主拒绝');
    assert.equal(runtime.getPluginRuntimeState().noticeKind, 'error');
    assert.equal(runtime.setPluginEnabled({ id: ALPHA, version: '2.0.0' }, false), true);
    assert.equal(runtime.getPluginRuntimeState().toggling, `${ALPHA}@2.0.0`);

    // 排空最后一条 result 触发的同步，避免测试环境清理后仍有排队中的异步任务访问 DOM
    await flush(10);
    await activation.whenPluginActivationsReady();
    await flush(10);
  } catch (error) {
    exit = 1;
    throw error;
  } finally {
    console.error = originalConsoleError;
    try { delete globalThis.__pluginProbe; } catch { /* ignore */ }
    dom.cleanup();
    void exit;
  }
});
