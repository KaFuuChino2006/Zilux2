// Run with: node --test web/tests/accountGateway.test.cjs
// 账号网关（core/accountGateway.ts）：内核账号操作不再直连宿主 /api/account/*，
// 而是以「声明了对应 auth.* 接口的已启用平台插件」身份走平台网关（callPlatform → 宿主 Broker）。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { installDom, createTsLoader } = require('./helpers/pluginTestKit.cjs');

function plugin(id, platform, ops, overrides = {}) {
  return {
    id, name: id, version: '1.5.0', author: 'Zilux2', description: '', runtime: 'web', apiVersion: 1, manifestVersion: 1,
    permissions: ['platform.login', 'platform.api', 'platform.provide', 'platform.call'],
    contributions: [`platform.login.${platform}`, `platform.api.${platform}`],
    tags: [], updatedAt: '', enabled: true, dependencies: {},
    platform: { id: platform, apis: ['auth'], authMethods: ['qr'], ops },
    ...overrides,
  };
}

function harness(plugins, state = {}) {
  const calls = [];
  const runtime = {
    loaded: state.loaded !== false,
    loading: false,
    directory: '',
    plugins,
    bundles: [],
    error: '', notice: '', noticeKind: 'info', importing: false, removing: null, toggling: null,
  };
  const loader = createTsLoader({
    'web/src/core/pluginRuntime.ts': {
      getPluginRuntimeState: () => runtime,
      refreshPlugins: () => { runtime.listRequested = true; },
      subscribePluginRuntime: (listener) => { listener(runtime); return () => {}; },
    },
    'web/src/core/pluginPlatform.ts': {
      callPlatform: async (pluginId, platform, api, op, params, options) => {
        calls.push({ pluginId, platform, api, op, params, options });
        return { ok: true, op };
      },
      PlatformError: class PlatformError extends Error {
        constructor(code, message) { super(message); this.name = 'PlatformError'; this.code = code; }
      },
    },
  });
  const gateway = loader.load('web/src/core/accountGateway.ts');
  return { gateway, calls, runtime };
}

const ALL_OPS = ['auth.status', 'auth.verify', 'auth.logout', 'auth.qr', 'auth.loginStatus'];

test('账号网关：按 ops 声明挑选已启用的平台插件并以其身份走 Broker', async () => {
  const { gateway, calls } = harness([
    plugin('zilux2.platform.netease', 'netease', ALL_OPS),
    plugin('zilux2.platform.kugou', 'kugou', [...ALL_OPS, 'auth.import']),
    plugin('zilux2.platform.local', 'local', ['auth.status', 'library.recentMerged'], { permissions: ['platform.login', 'platform.api', 'platform.provide'] }),
    // 没声明平台的其它插件不影响选择
    plugin('zilux2.home.today', 'today', ['auth.status'], { platform: undefined, contributions: ['home.tile.today'] }),
  ]);

  // 全局操作（刷新快照 / 校验）挑第一个声明了该 auth.* 接口的已启用平台插件
  assert.equal(gateway.hasAccountProvider(null, 'status'), true);
  assert.equal(gateway.hasAccountProvider(null, 'verify'), true);
  assert.deepEqual(await gateway.callAccountOp(null, 'status', {}, { timeoutMs: 20000 }), { ok: true, op: 'status' });
  assert.deepEqual(calls.at(-1), {
    pluginId: 'zilux2.platform.netease', platform: 'netease', api: 'auth', op: 'status', params: {}, options: { timeoutMs: 20000 },
  });

  // 按平台找：酷狗声明了 auth.import 才允许走 Cookie 导入；网易云没有声明 → 无从调用
  assert.equal(gateway.hasAccountProvider('kugou', 'import'), true);
  assert.equal(gateway.hasAccountProvider('netease', 'import'), false);
  await gateway.callAccountOp('kugou', 'import', { cookie: 'a=b' }, { timeoutMs: 5000 });
  assert.deepEqual(calls.at(-1), {
    pluginId: 'zilux2.platform.kugou', platform: 'kugou', api: 'auth', op: 'import', params: { cookie: 'a=b' }, options: { timeoutMs: 5000 },
  });
  await assert.rejects(gateway.callAccountOp('netease', 'import', { cookie: 'x' }), /platform-unavailable|没有已启用的平台插件/);
  await gateway.callAccountOp('netease', 'logout');
  assert.equal(calls.at(-1).pluginId, 'zilux2.platform.netease');
  assert.equal(calls.at(-1).op, 'logout');
});

test('账号网关：平台插件停用 / 卸载后其账号操作不可用', async () => {
  const enabled = harness([plugin('zilux2.platform.netease', 'netease', ALL_OPS)]);
  assert.equal(enabled.gateway.hasAccountProvider('netease', 'logout'), true);
  const disabled = harness([plugin('zilux2.platform.netease', 'netease', ALL_OPS, { enabled: false })]);
  assert.equal(disabled.gateway.hasAccountProvider('netease', 'logout'), false);
  assert.equal(disabled.gateway.hasAccountProvider(null, 'verify'), false);
  await assert.rejects(disabled.gateway.callAccountOp('netease', 'logout', {}, {}), /没有已启用的平台插件/);
  assert.equal(disabled.calls.length, 0, '停用的平台插件不会被调用');
  const none = harness([]);
  assert.equal(none.gateway.hasAccountProvider(null, 'status'), false);
  await assert.rejects(none.gateway.callAccountOp(null, 'status'), /没有已启用的平台插件/);
});

test('账号网关：插件快照未到时等宿主推送（ready 后快照与在线服务同批到达）', async () => {
  const dom = installDom();
  const listeners = [];
  let loaded = false;
  let refreshed = 0;
  const loader = createTsLoader({
    'web/src/core/pluginRuntime.ts': {
      getPluginRuntimeState: () => ({ loaded, plugins: loaded ? [plugin('zilux2.platform.netease', 'netease', ALL_OPS)] : [] }),
      refreshPlugins: () => { refreshed += 1; },
      subscribePluginRuntime: (listener) => { listeners.push(listener); return () => {}; },
    },
    'web/src/core/pluginPlatform.ts': {
      callPlatform: async (pluginId, platform, api, op) => ({ pluginId, op }),
      PlatformError: class PlatformError extends Error {},
    },
  });
  const gateway = loader.load('web/src/core/accountGateway.ts');
  const pending = gateway.callAccountOp(null, 'status', {}, { timeoutMs: 1000 });
  assert.equal(refreshed, 1, '快照未到时会主动请求宿主重新下发插件清单');
  // 宿主推送快照
  loaded = true;
  for (const listener of listeners) listener({ loaded: true });
  try {
    assert.deepEqual(await pending, { pluginId: 'zilux2.platform.netease', op: 'status' });
  } finally {
    dom.cleanup();
  }
});
