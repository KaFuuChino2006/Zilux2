// 可从仓库根或 web 目录运行：node --test web/tests/homeRefreshCoalescing.test.cjs
// 回到前台/登录态变化时，多个磁贴插件各自请求刷新首页只能产生一轮刷新；
// 账号检测结果未变化时不应触发任何首页刷新。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { installDom, createTsLoader, flush } = require('./helpers/pluginTestKit.cjs');

class OnlineError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

test('one account change through several tile plugins triggers one home refresh; unchanged verify triggers none', async () => {
  const dom = installDom();
  const messageListeners = [];
  const posted = [];
  window.chrome = {
    webview: {
      postMessage(message) { posted.push(message); },
      addEventListener(type, listener) { if (type === 'message') messageListeners.push(listener); },
    },
  };
  globalThis.chrome = window.chrome;
  let verifyStatus = 'valid';
  let verifyRequests = 0;
  const loader = createTsLoader({
    'web/src/online/client.ts': {
      OnlineError,
      isMockOnline: () => false,
      onlineInfo: () => ({ port: 12345, token: 'test-token', ready: true }),
      onlineReady: () => true,
      onOnlineChange: () => () => {},
    },
    'web/src/online/sources.ts': { accountSourceIds: () => ['netease'], sourceLoginMode: () => 'qr' },
    // 账号操作走平台插件网关（accountGateway.callAccountOp）；这里用桩替掉宿主 Broker。
    'web/src/core/accountGateway.ts': {
      accountGatewayReady: async () => true,
      hasAccountProvider: () => true,
      callAccountOp: async (_source, op) => {
        if (op === 'verify') {
          verifyRequests += 1;
          return { sources: [{ source: 'netease', loggedIn: verifyStatus === 'valid', status: verifyStatus, reason: verifyStatus === 'expired' ? 'cookie 已过期' : undefined }] };
        }
        return { sources: [{ source: 'netease', loggedIn: true, nickname: '测试账号' }] };
      },
    },
  });
  let activation;
  let cleanupActivation = false;
  const onTilesRefresh = () => { refreshEvents += 1; };
  let refreshEvents = 0;
  try {
    const account = loader.load('web/src/core/account.ts');
    loader.load('web/src/core/pluginRuntime.ts');
    activation = loader.load('web/src/core/pluginActivation.ts');
    window.addEventListener('zilux:home-tiles-refresh', onTilesRefresh);
    const pluginIds = ['a', 'b', 'c', 'd'];
    const plugins = pluginIds.map((suffix) => ({
      id: `test.coalesce.${suffix}`, name: `磁贴插件 ${suffix}`, version: '1.0.0', author: 'Test', description: '',
      runtime: 'web', apiVersion: 1, manifestVersion: 1,
      permissions: ['home.tile', 'ui.actions'], contributions: [`home.tile.${suffix}`],
      tags: [], dependencies: {}, enabled: true, entrySource: 'entry', entryError: '',
      updatedAt: '2026-12-26T00:00:00Z',
    }));
    let authListeners = 0;
    activation.setPluginEntryLoaderForTests(async (source, pluginId) => ({
      activate(ctx) {
        authListeners += 1;
        // 与官方首页磁贴一致：每个插件在登录态变化时都请求刷新首页。
        ctx.actions.onAuthChange(() => {
          if (ctx.isActive()) ctx.home.refreshTiles();
        });
        ctx.home.registerTile({
          id: pluginId.split('.').pop(), title: pluginId,
          render() { return { element: document.createElement('div') }; },
        });
      },
    }));
    activation.initializePluginActivations();
    const push = (message) => { for (const listener of messageListeners) listener({ data: message }); };
    const snapshot = (list) => ({ v: 1, type: 'pluginRuntime', event: 'snapshot', directory: 'C:/fake/plugins', error: '', notice: '', noticeKind: '', plugins: list });
    push(snapshot(plugins));
    await activation.whenPluginActivationsReady();
    await flush(20);
    for (const plugin of plugins) assert.equal(activation.isPluginActivated(plugin.id), true);
    assert.equal(authListeners, plugins.length);
    assert.equal(refreshEvents, 0, 'activation alone must not request a home refresh');

    // 启动取得账号态：4 个订阅者都请求刷新，但只应派发 1 次首页刷新事件。
    await account.refreshAccounts();
    await flush(20);
    assert.equal(refreshEvents, 1, `one account change must dispatch one refresh event, got ${refreshEvents}`);

    // 模拟回到前台触发的 verify：账号有效且缓存一致 → 不通知 → 不刷新。
    const foundValid = await account.verifyAccounts();
    await flush(20);
    assert.deepEqual(foundValid, []);
    assert.equal(verifyRequests, 1);
    assert.equal(refreshEvents, 1, 'unchanged verify must not trigger any home refresh');

    // 账号真的失效：一次失效变化仍只引起一轮刷新。
    verifyStatus = 'expired';
    const foundExpired = await account.verifyAccounts();
    await flush(20);
    assert.equal(foundExpired.length, 1);
    assert.equal(refreshEvents, 2, 'a real expiry dispatches exactly one refresh event');

    // 同一失效再次被检测：不再刷新。
    await account.verifyAccounts();
    await flush(20);
    assert.equal(verifyRequests, 3);
    assert.equal(refreshEvents, 2, 'repeated expired verify must stay silent');
    assert.ok(posted.some((message) => message.type === 'pluginRuntime' && message.action === 'list'));

    // 停用全部插件后，登录态变化不再触发刷新。
    push(snapshot(plugins.map((plugin) => ({ ...plugin, enabled: false }))));
    await activation.whenPluginActivationsReady();
    await flush(30);
    verifyStatus = 'valid';
    await account.verifyAccounts();
    await flush(20);
    assert.equal(refreshEvents, 2, 'deactivated plugins must not refresh the home board');
    cleanupActivation = true;
  } finally {
    window.removeEventListener('zilux:home-tiles-refresh', onTilesRefresh);
    if (activation) {
      activation.setPluginEntryLoaderForTests(null);
      if (!cleanupActivation) {
        try { await activation.whenPluginActivationsReady(); } catch { /* ignore */ }
      }
    }
    dom.cleanup();
  }
});
