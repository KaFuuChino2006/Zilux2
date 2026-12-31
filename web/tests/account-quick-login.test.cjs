// Run with: node --test web/tests/account-quick-login.test.cjs
// 平台登录模块自管：真实执行官方平台插件自带的 login(host) 面板（plugins/zilux2.platform.*/entry.js）：
//  - 本机 QQ 快捷登录：只提交一次、不弹窗；失败留在面板内、轮询可恢复；
//  - 关闭面板后延迟返回的登录结果不再改界面、不再复活轮询；
//  - 网易云默认 QQ 扫码、切到 App 扫码换会话并忽略旧扫码回复；取不到码时明确失败；
//  - 扫码轮询串行、显示平台确认文案。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { installDom } = require('./helpers/pluginTestKit.cjs');

const pluginsRoot = path.resolve(__dirname, '..', '..', 'plugins');
const importEntry = (dir) => import(
  `data:text/javascript;base64,${Buffer.from(fs.readFileSync(path.join(pluginsRoot, dir, 'entry.js'), 'utf8'), 'utf8').toString('base64')}`
);
const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };

async function panelHarness(source = 'qq', options = {}) {
  const dom = installDom();
  const win = dom.window;
  const timers = new Map();
  let nextTimer = 0;
  win.setTimeout = (fn, delay) => { const id = ++nextTimer; timers.set(id, { fn, delay, repeat: false }); return id; };
  win.setInterval = (fn, delay) => { const id = ++nextTimer; timers.set(id, { fn, delay, repeat: true }); return id; };
  win.clearTimeout = (id) => timers.delete(id);
  win.clearInterval = (id) => timers.delete(id);
  let popups = 0;
  win.prompt = () => { popups += 1; return options.prompt ?? ''; };
  win.confirm = () => options.confirm !== false;

  const qrCalls = [];
  const pollCalls = [];
  const quickLogins = [];
  const toasts = [];
  const login = deferred();
  const polling = deferred();
  let refreshed = 0;
  let definition = null;
  const ctx = {
    platform: {
      provide: (def) => { definition = def; return () => {}; },
      call: (platform, api, op, params) => {
        if (api !== 'auth') throw new Error(`unexpected api ${api}`);
        if (op === 'qr') {
          qrCalls.push([platform, params.channel]);
          return options.requestQr
            ? options.requestQr(platform, params.channel)
            : Promise.resolve({ key: `qr-${qrCalls.length}`, mode: 'image', imageDataUrl: 'data:image/png;base64,AA==' });
        }
        if (op === 'loginStatus') {
          pollCalls.push([platform, params.key]);
          return options.pollLogin ? options.pollLogin(platform, params.key) : polling.promise;
        }
        if (op === 'quickAccount') {
          return options.quickAccount ? options.quickAccount(platform) : Promise.resolve({
            available: true,
            accounts: [
              { id: 'local-qq-A', nickname: 'A', avatarUrl: 'https://q1.qlogo.cn/a' },
              { id: 'local-qq-B', nickname: 'B', avatarUrl: 'https://q1.qlogo.cn/b' },
            ],
          });
        }
        if (op === 'quickLogin') { quickLogins.push([platform, params.accountId]); return login.promise; }
        if (op === 'logout') return Promise.resolve({ ok: true });
        throw new Error(`unexpected op ${op}`);
      },
    },
  };
  const mod = await importEntry(`zilux2.platform.${source}`);
  assert.equal(typeof mod.activate, 'function', `${source} entry must export activate(ctx)`);
  await mod.activate(ctx);
  assert.equal(typeof definition.login, 'function', `${source} 平台插件必须自带登录面板 definition.login(host)`);
  const host = {
    source,
    pluginId: `zilux2.platform.${source}`,
    name: source,
    shortName: source,
    account: () => options.account ?? { loggedIn: false },
    refreshAccounts: async () => { refreshed += 1; },
    onAccountChanged: () => () => {},
    drawQr: async () => {},
    toast: (text, kind) => toasts.push([text, kind]),
    close: () => {},
  };
  const view = definition.login(host);
  assert.ok(view && view.root, 'login(host) must return { root, dispose }');
  const root = view.root;
  const find = (cls) => [...root.querySelectorAll(`.${cls}`)];
  const buttons = (cls) => [...root.querySelectorAll(`button.${cls}`)];
  const flushMicro = async () => { for (let i = 0; i < 60; i += 1) await Promise.resolve(); };
  const startQr = async () => {
    const entry = [...timers.entries()].find(([, timer]) => timer.delay === 160);
    assert.ok(entry, 'QR auto-start timer must be scheduled');
    timers.delete(entry[0]);
    entry[1].fn();
    await flushMicro();
  };
  const tickPoll = async () => {
    const entry = [...timers.values()].find((timer) => timer.repeat);
    assert.ok(entry, 'QR polling interval must be scheduled');
    entry.fn();
    await flushMicro();
  };
  return {
    dom, root, find, buttons, timers, startQr, tickPoll, flushMicro,
    login, polling, qrCalls, pollCalls, quickLogins, toasts,
    refreshed: () => refreshed,
    popups: () => popups,
    dispose: () => view.dispose?.(),
  };
}

for (const source of ['qq', 'netease', 'kugou']) {
  test(`${source}: the clicked local account signs in once without a popup`, async () => {
    const h = await panelHarness(source);
    await h.flushMicro();
    await h.startQr();
    const quickButtons = h.buttons('login-quick-btn');
    assert.equal(quickButtons.length, 2);
    assert.equal(h.quickLogins.length, 0, 'discovery must not authorize');
    quickButtons[1].click();
    await h.flushMicro();
    quickButtons[0].click();
    await h.flushMicro();
    quickButtons[1].click();
    await h.flushMicro();
    assert.deepEqual(h.quickLogins, [[source, 'local-qq-B']]);
    assert.ok(quickButtons.every((b) => b.disabled));
    h.login.resolve();
    await h.flushMicro();
    assert.equal(h.refreshed(), 1);
    assert.equal(h.popups(), 0);
    assert.equal(h.find('qr-note')[0].textContent, '登录成功');
    h.dispose();
    assert.equal([...h.timers.values()].filter((t) => t.repeat).length, 0, 'no polling left after dispose');
    h.dom.cleanup();
  });
}

test('a QR response in flight cannot overwrite quick-login feedback; failure stays inline', async () => {
  const h = await panelHarness();
  await h.flushMicro();
  await h.startQr();
  await h.tickPoll();
  assert.equal(h.pollCalls.length, 1);
  h.buttons('login-quick-btn')[0].click();
  await h.flushMicro();
  h.polling.resolve({ state: 'scanned' });
  await h.flushMicro();
  assert.equal(h.find('qr-note')[0].textContent, '正在用本机 QQ 登录…');
  h.login.reject(new Error('请重试或扫码登录'));
  await h.flushMicro();
  assert.equal(h.find('qr-note')[0].textContent, '请重试或扫码登录');
  assert.equal(h.popups(), 0);
  assert.equal(h.refreshed(), 0);
  assert.ok([...h.timers.values()].some((t) => t.repeat), 'QR polling resumes after failure');
  assert.ok(h.buttons('login-quick-btn').every((b) => !b.disabled));
  h.dispose();
  h.dom.cleanup();
});

test('closing a panel during login prevents delayed UI updates and polling resurrection', async () => {
  const h = await panelHarness();
  await h.flushMicro();
  await h.startQr();
  h.buttons('login-quick-btn')[0].click();
  await h.flushMicro();
  h.dispose();
  h.login.reject(new Error('cancelled'));
  await h.flushMicro();
  assert.equal(h.refreshed(), 0);
  assert.equal(h.popups(), 0);
  assert.ok(![...h.timers.values()].some((t) => t.repeat));
  h.dom.cleanup();
});

test('NetEase defaults to a QQ QR; selecting its app replaces the session and ignores old scan replies', async () => {
  const h = await panelHarness('netease');
  await h.flushMicro();
  await h.startQr();
  assert.deepEqual(h.qrCalls, [['netease', 'ptlogin']]);
  assert.ok(h.find('login-qr-channel')[0].classList.contains('is-on'));
  await h.tickPoll();
  h.find('login-qr-channel')[1].click();
  await h.flushMicro();
  assert.deepEqual(h.qrCalls, [['netease', 'ptlogin'], ['netease', undefined]]);
  assert.ok(h.find('login-qr-channel')[1].classList.contains('is-on'));
  h.polling.resolve({ state: 'scanned', message: 'old QQ scan' });
  await h.flushMicro();
  assert.equal(h.find('qr-note')[0].textContent, '使用网易云音乐 App 扫一扫登录');
  assert.equal(h.find('login-scan-hint')[0].textContent, '网易云音乐 App 扫一扫');
  h.dispose();
  h.dom.cleanup();
});

test('failure to obtain a QQ QR stays explicit and never silently changes scan apps', async () => {
  const h = await panelHarness('netease', {
    requestQr: async (_platform, channel) => {
      if (channel === 'ptlogin') throw new Error('offline');
      return { key: 'app-key', mode: 'image', imageDataUrl: 'data:image/png;base64,AA==' };
    },
  });
  await h.flushMicro();
  await h.startQr();
  assert.equal(h.qrCalls.length, 1);
  assert.ok(h.find('login-qr-channel')[0].classList.contains('is-on'));
  assert.equal(h.popups(), 0);
  h.find('login-qr-channel')[1].click();
  await h.flushMicro();
  assert.equal(h.qrCalls.length, 2);
  assert.equal(h.find('qr-note')[0].textContent, '使用网易云音乐 App 扫一扫登录');
  h.dispose();
  h.dom.cleanup();
});

test('QR polling is serialized for each code and displays the platform confirmation message', async () => {
  const h = await panelHarness('netease');
  await h.flushMicro();
  await h.startQr();
  const tick = [...h.timers.values()].find((timer) => timer.repeat).fn;
  tick(); tick(); tick();
  await h.flushMicro();
  assert.equal(h.pollCalls.length, 1);
  h.polling.resolve({ state: 'scanned', message: '手机 QQ 已确认，正在完成网易云授权…' });
  await h.flushMicro();
  assert.equal(h.find('qr-note')[0].textContent, '手机 QQ 已确认，正在完成网易云授权…');
  h.dispose();
  h.dom.cleanup();
});

test('closing before a QR arrives cannot start a background polling loop', async () => {
  const qr = deferred();
  const h = await panelHarness('netease', { requestQr: () => qr.promise });
  await h.flushMicro();
  await h.startQr();
  h.dispose();
  qr.resolve({ key: 'late', mode: 'image', imageDataUrl: 'data:image/png;base64,AA==' });
  await h.flushMicro();
  assert.ok(![...h.timers.values()].some((t) => t.repeat));
  assert.equal(h.popups(), 0);
  h.dom.cleanup();
});
