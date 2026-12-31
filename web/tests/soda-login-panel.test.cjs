// Run with: node --test web/tests/soda-login-panel.test.cjs
// 汽水音乐平台插件自带的登录面板（plugins/zilux2.platform.soda/entry.js 的 login(host)）：
// 扫码被风控时降级成「从本机客户端导入 / 粘贴 Cookie / 关闭汽水音乐并导入」，验证降级链路
// 不会静默失败、也不会重复提交；面板只通过 ctx.platform.call 调自己声明的 auth 接口。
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

async function sodaHarness(options = {}) {
  const dom = installDom();
  const win = dom.window;
  const timers = new Map();
  let nextTimer = 0;
  win.setTimeout = (fn, delay) => { const id = ++nextTimer; timers.set(id, { fn, delay, repeat: false }); return id; };
  win.setInterval = (fn, delay) => { const id = ++nextTimer; timers.set(id, { fn, delay, repeat: true }); return id; };
  win.clearTimeout = (id) => timers.delete(id);
  win.clearInterval = (id) => timers.delete(id);
  win.prompt = () => options.promptCookie ?? 'sessionid=abc; ttwid=xyz';
  win.confirm = () => options.confirm !== false;

  const login = deferred();
  const webLogins = [];
  const closeFlags = [];
  const cookieImports = [];
  const ops = [];
  let refreshed = 0;
  let definition = null;
  const ctx = {
    platform: {
      provide: (def) => { definition = def; return () => {}; },
      call: (platform, api, op, params) => {
        ops.push(`${api}.${op}`);
        if (api !== 'auth') throw new Error(`unexpected api ${api}`);
        if (op === 'qr') return Promise.reject(new Error(options.qrError || '4031'));
        if (op === 'loginStatus') return Promise.resolve({ state: 'waiting' });
        if (op === 'web') {
          webLogins.push(platform);
          closeFlags.push(params.close === '1');
          return login.promise;
        }
        if (op === 'import') {
          cookieImports.push([platform, params.cookie]);
          return options.importCookie ? options.importCookie(platform, params.cookie) : Promise.resolve({});
        }
        throw new Error(`unexpected op ${op}`);
      },
    },
  };
  const mod = await importEntry('zilux2.platform.soda');
  assert.equal(typeof mod.activate, 'function');
  await mod.activate(ctx);
  assert.equal(typeof definition.login, 'function', 'soda 平台插件必须自带登录面板 definition.login(host)');
  const host = {
    source: 'soda',
    pluginId: 'zilux2.platform.soda',
    name: '汽水音乐',
    shortName: '汽水',
    account: () => options.account ?? { loggedIn: false },
    refreshAccounts: async () => { refreshed += 1; },
    onAccountChanged: () => () => {},
    drawQr: async () => {},
    toast: () => {},
    close: () => {},
  };
  const view = definition.login(host);
  const root = view.root;
  const find = (cls) => [...root.querySelectorAll(`.${cls}`)];
  const byText = (text) => [...root.querySelectorAll('button,div,span')].filter((node) => node.textContent === text);
  const flushMicro = async () => { for (let i = 0; i < 60; i += 1) await Promise.resolve(); };
  // 扫码请求挂在 160ms 的 auto-start 定时器上：手动触发一次，才看得到失败后的降级文案。
  const runTimers = async () => {
    for (const [id, timer] of [...timers.entries()]) {
      if (timer.repeat) continue;
      timers.delete(id);
      timer.fn();
    }
    await flushMicro();
  };
  return {
    dom, root, find, byText, runTimers, flushMicro, webLogins, closeFlags, cookieImports, ops, login,
    refreshed: () => refreshed,
    dispose: () => view.dispose?.(),
  };
}

test('汽水音乐：扫码失败时降级提示指向「从本机客户端导入」，而不是静默换扫码方式', async () => {
  const h = await sodaHarness();
  await h.flushMicro();
  const hints = h.find('login-scan-hint').map((n) => n.textContent);
  assert.deepEqual(hints, ['汽水音乐 App 扫一扫']);
  await h.runTimers();
  const note = h.find('qr-note')[0];
  assert.match(note.textContent, /扫码接口暂不可用（4031）/);
  assert.match(note.textContent, /从本机客户端导入/);
  assert.equal(h.byText('从本机客户端导入').length, 1);
  assert.equal(h.byText('粘贴 Cookie').length, 1);
  assert.equal(h.byText('关闭汽水音乐并导入').length, 1);
  // 汽水没有 QQ 快捷登录：那一行整块不能出现在面板里。
  assert.equal(h.byText('本机 QQ 快捷登录').length, 0);
  assert.ok(h.ops.every((op) => op === 'auth.qr' || op === 'auth.loginStatus'), '面板只调自己声明的 auth 接口');
  h.dispose();
  h.dom.cleanup();
});

test('汽水音乐：导入本机登录态只提交一次，成功后刷新账号并回写提示', async () => {
  const h = await sodaHarness();
  await h.flushMicro();
  const button = h.byText('从本机客户端导入')[0];
  button.click();
  await h.flushMicro();
  assert.deepEqual(h.webLogins, ['soda']);
  assert.deepEqual(h.closeFlags, [false]);
  assert.ok(button.disabled, '导入过程中按钮要禁用，避免重复读取 cookie 库');
  assert.match(h.find('qr-note')[0].textContent, /正在读取本机汽水登录态/);
  h.login.resolve({ loggedIn: true });
  await h.flushMicro();
  assert.equal(h.refreshed(), 1);
  assert.equal(button.disabled, false);
  h.dispose();
  h.dom.cleanup();
});

test('汽水音乐：客户端占用 cookie 库时把宿主错误原样显示，不谎报成功', async () => {
  const h = await sodaHarness();
  await h.flushMicro();
  const button = h.byText('从本机客户端导入')[0];
  button.click();
  await h.flushMicro();
  h.login.reject(new Error('汽水音乐正在运行，cookie 文件被占用；请先退出汽水音乐再导入。'));
  await h.flushMicro();
  assert.equal(h.refreshed(), 0);
  assert.match(h.find('qr-note')[0].textContent, /导入失败：汽水音乐正在运行/);
  assert.equal(button.disabled, false);
  h.dispose();
  h.dom.cleanup();
});

test('汽水音乐：粘贴 Cookie 走 auth.import（请求体参数），不触发 WebView 登录弹窗', async () => {
  const h = await sodaHarness({ promptCookie: ' sessionid=abc; ttwid=xyz ' });
  await h.flushMicro();
  h.byText('粘贴 Cookie')[0].click();
  await h.flushMicro();
  assert.deepEqual(h.cookieImports, [['soda', 'sessionid=abc; ttwid=xyz']]);
  assert.deepEqual(h.webLogins, []);
  h.dispose();
  h.dom.cleanup();
});

test('汽水音乐：客户端占着 cookie 库时可以一键关闭客户端再导入', async () => {
  const h = await sodaHarness();
  await h.flushMicro();
  const button = h.byText('关闭汽水音乐并导入')[0];
  assert.ok(button, '降级按钮里要有「关闭汽水音乐并导入」');
  button.click();
  await h.flushMicro();
  assert.deepEqual(h.webLogins, ['soda']);
  assert.deepEqual(h.closeFlags, [true], '这条路径必须带 close=1，否则宿主不会关客户端');
  assert.match(h.find('qr-note')[0].textContent, /正在关闭汽水音乐并读取登录态/);
  h.login.resolve({ loggedIn: true });
  await h.flushMicro();
  assert.equal(h.refreshed(), 1);
  assert.equal(button.disabled, false);
  h.dispose();
  h.dom.cleanup();
});

test('汽水音乐：关闭客户端的确认被取消时什么都不发', async () => {
  const h = await sodaHarness({ confirm: false });
  await h.flushMicro();
  h.byText('关闭汽水音乐并导入')[0].click();
  await h.flushMicro();
  assert.deepEqual(h.webLogins, []);
  assert.equal(h.refreshed(), 0);
  h.dispose();
  h.dom.cleanup();
});
