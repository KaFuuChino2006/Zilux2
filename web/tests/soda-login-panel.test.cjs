const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

// 汽水音乐（source === 'soda'）的登录面板：扫码被风控时降级成「从本机客户端导入 / 粘贴 Cookie」。
// 这里直接把 App.buildLoginPanel 抽出来跑，验证降级链路不会静默失败、也不会重复提交。
const source = ts.createSourceFile('app.ts', fs.readFileSync(path.join(__dirname, '../src/ui/app.ts'), 'utf8'), ts.ScriptTarget.Latest, true);
const appClass = source.statements.find(n => ts.isClassDeclaration(n) && n.name?.text === 'App');
const method = appClass.members.find(n => n.name?.getText(source) === 'buildLoginPanel');
const code = ts.transpileModule(`class Harness { ${method.getText(source)} } exports.Harness = Harness;`, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText;

const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };
const flush = async () => { for (let i = 0; i < 16; i++) await Promise.resolve(); };

class Node {
  constructor(tag, props, children) {
    this.tag = tag; this.children = children; this.events = {}; this.disabled = false;
    this.classes = new Set((props.class || '').split(' ').filter(Boolean)); Object.assign(this, props);
    this._text = props.text || '';
    this.classList = { add: (...c) => c.forEach(x => this.classes.add(x)), remove: (...c) => c.forEach(x => this.classes.delete(x)) };
  }
  set textContent(value) { this._text = value; this.children = []; }
  get textContent() { return this._text; }
  append(...nodes) { this.children.push(...nodes); }
  addEventListener(event, fn) { this.events[event] = fn; }
  querySelectorAll(selector) { return this.all().filter(n => n.tag === selector); }
  all() { return this.children.flatMap(n => [n, ...n.all()]); }
  async click() { if (!this.disabled) await this.events.click?.(); }
}

function harness(options = {}) {
  const login = deferred();
  const webLogins = [];
  const closeFlags = [];
  const cookieImports = [];
  let changed = 0;
  const timers = new Map(); let nextTimer = 0;
  const exports = {};
  vm.runInNewContext(code, {
    exports, console: { ...console, warn() {} }, Error,
    h: (tag, props, ...children) => new Node(tag, props, children.filter(Boolean)),
    accountOf: () => ({ loggedIn: false }),
    quickAccount: async () => ({ available: false, accounts: [] }),
    quickWebLogin: async () => { throw new Error('unused'); },
    webLogin: (platform, closeClient) => {
      webLogins.push(platform);
      closeFlags.push(closeClient === true);
      return login.promise;
    },
    importCookie: (platform, value) => { cookieImports.push([platform, value]); return Promise.resolve(); },
    refreshAccounts: async () => {},
    requestQr: async () => { throw new Error(options.qrError || '4031'); },
    pollLogin: async () => ({ state: 'pending' }),
    toast: () => {},
    SOURCE_LABEL: { qq: 'QQ 音乐', netease: '网易云', kugou: '酷狗音乐', soda: '汽水音乐' },
    window: {
      setTimeout: (fn) => { const id = ++nextTimer; timers.set(id, fn); return id; },
      setInterval: () => 0,
      clearInterval: () => {},
      clearTimeout: id => timers.delete(id),
      prompt: () => options.promptCookie ?? 'sessionid=abc; ttwid=xyz',
      confirm: () => options.confirm !== false,
    },
  });
  const app = new exports.Harness();
  app.refreshAccountDependentViews = () => {};
  app.syncAccount = () => {};
  app.likedCache = { clear() {} };
  const view = app.buildLoginPanel('soda', () => changed++);
  const find = cls => view.root.all().filter(n => n.classes.has(cls));
  const byText = text => view.root.all().filter(n => n._text === text);
  // 扫码请求挂在 entry 定时器上：手动触发一次，才看得到失败后的降级文案。
  const runTimers = async () => { for (const fn of [...timers.values()]) fn(); timers.clear(); await flush(); };
  return { ...view, find, byText, runTimers, webLogins, closeFlags, cookieImports, login, changed: () => changed };
}

test('汽水音乐：扫码失败时降级提示指向「从本机客户端导入」，而不是静默换扫码方式', async () => {
  const h = harness();
  await flush();
  const hints = h.find('login-scan-hint').map(n => n.textContent);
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
  h.dispose();
});

test('汽水音乐：导入本机登录态只提交一次，成功后刷新账号并回写提示', async () => {
  const h = harness();
  await flush();
  const button = h.byText('从本机客户端导入')[0];
  const pending = button.click();
  assert.deepEqual(h.webLogins, ['soda']);
  assert.ok(button.disabled, '导入过程中按钮要禁用，避免重复读取 cookie 库');
  assert.match(h.find('qr-note')[0].textContent, /正在读取本机汽水登录态/);
  h.login.resolve({ loggedIn: true }); await pending; await flush();
  assert.equal(h.changed(), 1);
  assert.equal(button.disabled, false);
  h.dispose();
});

test('汽水音乐：客户端占用 cookie 库时把宿主错误原样显示，不谎报成功', async () => {
  const h = harness();
  await flush();
  const button = h.byText('从本机客户端导入')[0];
  const pending = button.click();
  h.login.reject(new Error('汽水音乐正在运行，cookie 文件被占用；请先退出汽水音乐再导入。'));
  await pending; await flush();
  assert.equal(h.changed(), 0);
  assert.match(h.find('qr-note')[0].textContent, /导入失败：汽水音乐正在运行/);
  assert.equal(button.disabled, false);
  h.dispose();
});

test('汽水音乐：粘贴 Cookie 走 importCookie，不触发 WebView 登录弹窗', async () => {
  const h = harness({ promptCookie: ' sessionid=abc; ttwid=xyz ' });
  await flush();
  await h.byText('粘贴 Cookie')[0].click(); await flush();
  assert.deepEqual(h.cookieImports, [['soda', 'sessionid=abc; ttwid=xyz']]);
  assert.deepEqual(h.webLogins, []);
  h.dispose();
});

test('汽水音乐：客户端占着 cookie 库时可以一键关闭客户端再导入', async () => {
  const h = harness();
  await flush();
  const button = h.byText('关闭汽水音乐并导入')[0];
  assert.ok(button, '降级按钮里要有「关闭汽水音乐并导入」');
  const pending = button.click();
  assert.deepEqual(h.webLogins, ['soda']);
  assert.deepEqual(h.closeFlags, [true], '这条路径必须带 closeClient=true，否则宿主不会关客户端');
  assert.match(h.find('qr-note')[0].textContent, /正在关闭汽水音乐并读取登录态/);
  h.login.resolve({ loggedIn: true }); await pending; await flush();
  assert.equal(h.changed(), 1);
  assert.equal(button.disabled, false);
  h.dispose();
});

test('汽水音乐：关闭客户端的确认被取消时什么都不发', async () => {
  const h = harness({ confirm: false });
  await flush();
  await h.byText('关闭汽水音乐并导入')[0].click(); await flush();
  assert.deepEqual(h.webLogins, []);
  assert.equal(h.changed(), 0);
  h.dispose();
});
