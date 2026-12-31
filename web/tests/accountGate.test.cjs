// Run with: node --test web/tests/accountGate.test.cjs
// 首页账号门卫（未登录引导页 / 登录后加载账号的等待页）：
// 状态切换、平台与账号展示、打断与收起，以及账号快照「已落定」的语义。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { installDom, createTsLoader, flush } = require('./helpers/pluginTestKit.cjs');

const META = {
  netease: { id: 'netease', label: '网易云音乐', short: '网' },
  qq: { id: 'qq', label: 'QQ 音乐', short: 'Q' },
  kugou: { id: 'kugou', label: '酷狗音乐', short: '酷' },
  soda: { id: 'soda', label: '汽水音乐', short: '汽' },
};

function setup() {
  const dom = installDom();
  let accounts = [];
  let ids = ['netease', 'qq', 'kugou', 'soda'];
  const loader = createTsLoader({
    'web/src/core/account.ts': { getAccounts: () => accounts.map((item) => ({ ...item })) },
    'web/src/core/pluginPlatform.ts': {
      // 平台登录模块自管：门卫只列已启用、自带登录面板的平台插件；测试里把 ids 里的平台都当作提供了登录面板。
      platformLoginProviders: () => ids.map((source) => ({ source, pluginId: `zilux2.platform.${source}`, pluginName: source, panel: () => null })),
    },
    'web/src/online/sources.ts': {
      accountSourceIds: () => ids.slice(),
      sourceMeta: (id) => META[id] ?? { id, label: id, short: id.slice(0, 1).toUpperCase() },
    },
  });
  const { AccountGate } = loader.load('web/src/ui/accountGate.ts');
  const calls = { login: [], local: 0 };
  const gate = new AccountGate({
    onLogin: (source) => calls.login.push(source ?? null),
    onLocal: () => {
      calls.local += 1;
    },
  });
  document.body.append(gate.root);
  return {
    dom,
    gate,
    calls,
    // 先 dispose（撤掉慢加载定时器与动画收尾 rAF），再关掉 happy-dom 窗口：
    // 否则 9s 定时器会把进程多挂十秒，动画 rAF 还会打到已还原的全局上。
    cleanup() {
      gate.dispose();
      dom.cleanup();
    },
    setAccounts(next) {
      accounts = next;
    },
    setIds(next) {
      ids = next;
    },
  };
}

test('未登录引导页：平台胶囊与登录 / 本地入口可用，收起可被重新显示打断', async () => {
  const { cleanup, gate, calls } = setup();
  try {
    assert.equal(gate.root.hidden, true, '初始隐藏');
    gate.setMode('login');
    assert.equal(gate.root.hidden, false);
    assert.equal(gate.root.dataset.mode, 'login');
    assert.equal(gate.root.getAttribute('aria-busy'), 'false');
    assert.equal(gate.root.getAttribute('aria-label'), '登录引导');
    // 大标题是当前时段的标准问候（夜深了 / 早上好 / … / 晚上好），不再写死一句固定文案
    const title = gate.root.querySelector('.account-gate-title').textContent;
    assert.ok(
      ['夜深了', '早上好', '上午好', '中午好', '下午好', '晚上好'].includes(title),
      `标题应为时段问候，实际是：${title}`,
    );

    const chips = gate.root.querySelectorAll('.account-gate-platform');
    assert.equal(chips.length, 4);
    assert.match(chips[0].textContent, /网易云音乐/);
    assert.ok(chips[0].querySelector('.source-dot.netease'));
    chips[1].click();
    gate.root.querySelector('.account-gate-login').click();
    gate.root.querySelector('.account-gate-local').click();
    assert.deepEqual(calls.login, ['qq', null], '点平台胶囊带平台登录，点主按钮走默认登录');
    assert.equal(calls.local, 1);

    // 入场在下一帧才补 is-visible 并跑入场动画
    await flush(60);
    assert.equal(gate.root.classList.contains('is-visible'), true);

    // 出场途中又切回 loading：打断旧的收起，最终保持可见
    gate.setMode(null);
    await flush(60);
    gate.setMode('loading');
    await flush(420);
    assert.equal(gate.root.hidden, false);
    assert.equal(gate.root.dataset.mode, 'loading');
    assert.equal(gate.root.getAttribute('aria-busy'), 'true');
    assert.equal(gate.root.getAttribute('aria-label'), '正在加载账号');
    assert.equal(gate.root.classList.contains('is-visible'), true, '被打断后重新露出，入场也要补回来');

    // 正常收起：出场动画结束后隐藏并清掉状态
    gate.setMode(null);
    await flush(420);
    assert.equal(gate.root.hidden, true);
    assert.equal(gate.root.dataset.mode, undefined);
  } finally {
    cleanup();
  }
});

test('启动时先「加载中」再「未登录」：入场帧之前切状态也照常露出来', async () => {
  // 回归：之前切换状态会把待执行的入场 rAF 作废，卡片停在 opacity: 0，用户只看到浮在壁纸上的字。
  const { cleanup, gate } = setup();
  try {
    gate.setMode('loading');
    gate.setMode('login'); // 同一帧内账号快照就到了
    await flush(80);
    assert.equal(gate.root.classList.contains('is-visible'), true);
    assert.equal(gate.root.dataset.mode, 'login');
  } finally {
    cleanup();
  }
});

test('登录后加载页：已登录账号的头像 / 昵称与文案跟着账号切换', async () => {
  const { cleanup, gate, setAccounts } = setup();
  try {
    setAccounts([
      { source: 'netease', loggedIn: true, nickname: '夜航星', avatarDataUrl: 'data:image/png;base64,AA==' },
      { source: 'qq', loggedIn: false },
    ]);
    gate.setMode('loading');
    assert.equal(gate.root.dataset.mode, 'loading');
    const chips = gate.root.querySelectorAll('.account-gate-account');
    assert.equal(chips.length, 1);
    assert.match(chips[0].textContent, /夜航星/);
    assert.ok(chips[0].querySelector('img'), '有头像就显示头像');
    const loadingSub = gate.root.querySelector('.account-gate-sub');
    assert.equal(loadingSub.getAttribute('aria-live'), 'polite', '慢速兜底文案替换时读屏能听到');
    assert.match(loadingSub.textContent, /正在同步 夜航星 的每日推荐与歌单/);
    assert.equal(gate.root.querySelector('.account-gate-loading-title').textContent, '正在加载…');

    // 同一状态重复调用只同步内容（账号换了就换胶囊与文案），不重放整张卡片的入场
    setAccounts([{ source: 'qq', loggedIn: true, nickname: '星河漫游者' }]);
    gate.setMode('loading');
    const next = gate.root.querySelectorAll('.account-gate-account');
    assert.equal(next.length, 1);
    assert.match(next[0].textContent, /星河漫游者/);
    assert.equal(next[0].querySelector('img'), null);
    assert.ok(next[0].querySelector('.account-dot.source-qq'), '没有头像用平台角标');

    // 没有任何账号（启动时快照还没到）也能加载：胶囊清空、文案回到通用提示
    setAccounts([]);
    gate.setMode('loading');
    assert.equal(gate.root.querySelectorAll('.account-gate-account').length, 0);
    assert.equal(
      gate.root.querySelector('.account-gate-sub').textContent,
      '正在同步账号与每日推荐，请稍候',
    );
    // 切回未登录：同一条副标题换回登录提示（抬头与面板是同一套）
    gate.setMode('login');
    assert.equal(
      gate.root.querySelector('.account-gate-sub').textContent,
      '登录音乐平台，同步每日推荐、我喜欢的音乐与歌单。',
    );
  } finally {
    cleanup();
  }
});

test('宿主平台清单晚到 / 变化时，引导页的平台胶囊跟着重排', async () => {
  const { cleanup, gate, setIds } = setup();
  try {
    gate.setMode('login');
    assert.equal(gate.root.querySelectorAll('.account-gate-platform').length, 4);
    setIds(['netease', 'qq']);
    window.dispatchEvent(new Event('zilux:sources-changed'));
    const chips = gate.root.querySelectorAll('.account-gate-platform');
    assert.equal(chips.length, 2);
    assert.match(chips[0].textContent, /网易云音乐/);
    assert.match(chips[1].textContent, /QQ 音乐/);
  } finally {
    cleanup();
  }
});

test('时段问候：按时辰给出夜深了 / 早上好 / 上午好 / 中午好 / 下午好 / 晚上好', () => {
  const dom = installDom();
  try {
    const loader = createTsLoader();
    const { timeGreeting, greetingFor, GREETING_POOLS } = loader.load('web/src/ui/timeGreeting.ts');
    assert.equal(timeGreeting(2), '夜深了');
    assert.equal(timeGreeting(7), '早上好');
    assert.equal(timeGreeting(10), '上午好');
    assert.equal(timeGreeting(12), '中午好');
    assert.equal(timeGreeting(16), '下午好');
    assert.equal(timeGreeting(22), '晚上好');
    assert.equal(GREETING_POOLS.length, 6);
    // 启动页仍从对应时段池里随机挑一句
    assert.ok(GREETING_POOLS[5].includes(greetingFor(22, 0)));
    assert.equal(greetingFor(22, 0), '晚上好');
    assert.equal(greetingFor(22, 0.999), GREETING_POOLS[5][GREETING_POOLS[5].length - 1]);
    // 门卫接入：标题取当前时段的标准问候，旧的固定文案已移除
    const gateSrc = fs.readFileSync(path.join(__dirname, '../src/ui/accountGate.ts'), 'utf8');
    assert.match(gateSrc, /timeGreeting\(new Date\(\)\.getHours\(\)\)/);
    assert.doesNotMatch(gateSrc, /每天都有推荐/);
    // 启动页共用同一套问候池
    const splash = fs.readFileSync(path.join(__dirname, '../src/ui/webSplash.ts'), 'utf8');
    assert.match(splash, /from '\.\/timeGreeting'/);
    assert.doesNotMatch(splash, /GREETING_POOLS\s*[:,=]/);
  } finally {
    dom.cleanup();
  }
});

test('已露着时登录页 → 加载页：只切 data-mode，不重播入场也不能漏掉状态更新', async () => {
  const { cleanup, gate } = setup();
  try {
    gate.setMode('login');
    await flush(60);
    assert.equal(gate.root.classList.contains('is-visible'), true);
    gate.setMode('loading');
    assert.equal(gate.root.dataset.mode, 'loading', '露着切 loading 也要更新 data-mode（面板交叉淡入靠它）');
    assert.equal(gate.root.getAttribute('aria-busy'), 'true');
    assert.equal(gate.root.getAttribute('aria-label'), '正在加载账号');
    assert.equal(gate.root.classList.contains('is-visible'), true, '不重播入场，直接保持可见');
    // 切回登录页同理
    gate.setMode('login');
    assert.equal(gate.root.dataset.mode, 'login');
    assert.equal(gate.root.getAttribute('aria-busy'), 'false');
    assert.equal(gate.root.getAttribute('aria-label'), '登录引导');
  } finally {
    cleanup();
  }
});

test('减少动效：收起立即隐藏，不等出场动画', async () => {
  const { cleanup, gate } = setup();
  try {
    document.documentElement.classList.add('reduce-motion');
    gate.setMode('login');
    await flush(40);
    assert.equal(gate.root.classList.contains('is-visible'), true);
    gate.setMode(null);
    assert.equal(gate.root.hidden, true, 'reduce-motion 下 hide 直接 finishHide');
  } finally {
    document.documentElement.classList.remove('reduce-motion');
    cleanup();
  }
});

test('OverlayAutoClose：到点自动收起；用户一碰浮层（pointerdown / keydown）或 cancel 就不关；新登录平台识别', async () => {
  const dom = installDom();
  try {
    const loader = createTsLoader({
      'web/src/core/account.ts': { getAccounts: () => [] },
      'web/src/online/sources.ts': {
        accountSourceIds: () => [],
        sourceMeta: (id) => ({ id, label: id, short: id.slice(0, 1).toUpperCase() }),
      },
    });
    const { OverlayAutoClose, gainedLoginSources } = loader.load('web/src/ui/accountGate.ts');
    const overlay = document.createElement('div');
    document.body.append(overlay);
    let closed = 0;
    const auto = new OverlayAutoClose(60);

    // 到点自动收起
    auto.schedule(overlay, () => {
      closed += 1;
    });
    await flush(110);
    assert.equal(closed, 1);

    // 用户按了一下浮层（捕获阶段）→ 取消，不关
    auto.schedule(overlay, () => {
      closed += 1;
    });
    overlay.dispatchEvent(new Event('pointerdown'));
    await flush(110);
    assert.equal(closed, 1, 'pointerdown 之后不再自动关闭');

    // 键盘操作同样取消
    auto.schedule(overlay, () => {
      closed += 1;
    });
    overlay.dispatchEvent(new Event('keydown'));
    await flush(110);
    assert.equal(closed, 1, 'keydown 之后不再自动关闭');

    // 显式 cancel（关浮层 / 退出登录）
    auto.schedule(overlay, () => {
      closed += 1;
    });
    auto.cancel();
    await flush(110);
    assert.equal(closed, 1);

    // 重新排期会替换上一次
    auto.schedule(overlay, () => {
      closed += 100;
    });
    auto.schedule(overlay, () => {
      closed += 1;
    });
    await flush(110);
    assert.equal(closed, 2, '只执行最后一次排期');

    // 新登录平台识别：空签名 → 有；已登过 → 不再算
    assert.deepEqual(gainedLoginSources('', ['netease']), ['netease']);
    assert.deepEqual(gainedLoginSources('netease', ['netease', 'qq']), ['qq']);
    assert.deepEqual(gainedLoginSources('netease,qq', ['netease']), []);
  } finally {
    dom.cleanup();
  }
});

test('加载态原位骨架：原平台胶囊 / 按钮 / 脚注处换成扫光占位块，抬头与面板不重建', () => {
  const { cleanup, gate } = setup();
  try {
    gate.setMode('login');
    const card = gate.root.querySelector('.account-gate-card');
    const title = gate.root.querySelector('.account-gate-title');
    assert.ok(card, '未登录态是一张欢迎面板');
    assert.ok(gate.root.querySelector('.account-gate-login-zone'));
    assert.ok(gate.root.querySelector('.account-gate-platforms').querySelectorAll('.account-gate-platform').length === 4);
    gate.setMode('loading');
    assert.equal(gate.root.dataset.mode, 'loading');
    const skeleton = gate.root.querySelector('.account-gate-skeleton');
    assert.ok(skeleton, '加载页要有骨架屏');
    assert.equal(skeleton.getAttribute('aria-hidden'), 'true');
    assert.equal(skeleton.querySelectorAll('.ags-chip').length, 4, '平台胶囊位换成 4 个占位胶囊');
    assert.equal(skeleton.querySelectorAll('.ags-btn').length, 2, '登录 / 本地曲库按钮位换成 2 个占位按钮');
    assert.ok(skeleton.querySelector('.ags-foot-line'), '脚注行占位');
    assert.equal(gate.root.querySelector('.account-gate-loading-title').textContent, '正在加载…');
    assert.equal(gate.root.querySelector('.account-gate-loader'), null, '旧转圈已移除');
    assert.equal(gate.root.querySelector('.account-gate-progress'), null, '旧进度条已移除');
    // 同一张欢迎面板换状态：卡片与问候大标题节点不重建
    assert.equal(gate.root.querySelector('.account-gate-card'), card);
    assert.equal(gate.root.querySelector('.account-gate-title'), title);
    // 右栏目录排版两态共用
    assert.ok(gate.root.querySelector('.account-gate-art .ag-index'));
    assert.equal(gate.root.querySelectorAll('.ag-entry').length, 4);
    gate.setMode('login');
    assert.equal(gate.root.dataset.mode, 'login');
    assert.equal(gate.root.querySelector('.account-gate-card'), card);
  } finally {
    cleanup();
  }
});

test('骨架与统一版面样式：占位块带左右扫光关键帧，登录 / 加载操作区在同一张面板内互斥切换', () => {
  const css = fs.readFileSync(path.join(__dirname, '../src/styles/accountGate.css'), 'utf8');
  assert.match(
    css,
    /@keyframes ags-sweep\s*\{\s*0%\s*\{\s*background-position:\s*100% 0;\s*\}\s*100%\s*\{\s*background-position:\s*0% 0;\s*\}\s*\}/,
    '扫光从左往右：background-position 100% → 0%',
  );
  assert.match(
    css,
    /\.ags-chip,\s*\.ags-btn,\s*\.ags-foot-line\s*\{[^}]*animation:\s*ags-sweep[^}]*infinite/,
  );
  assert.match(
    css,
    /\.account-gate\[data-mode="loading"\] \.account-gate-login-zone,\s*\.account-gate\[data-mode="login"\] \.account-gate-loading-zone\s*\{\s*display:\s*none;/,
    '两态只在同一张面板的操作区里互斥显示，不再各是一套页面',
  );
  assert.match(css, /@keyframes gate-zone-in/);
  assert.match(css, /@keyframes gate-pane-in/);
  assert.match(css, /\.account-gate\.is-slow \.ags-chip/);
  // 登录页不放小图标、也不再有粉色大色块拼贴（右栏是中性目录排版）
  assert.doesNotMatch(css, /\.ag-disc|\.ag-card-front|\.ag-cover-glyph|\.account-gate-mark/);
  assert.doesNotMatch(css, /account-gate-loading-mark/);
});

test('dispose 后移除节点，后续 setMode 不再生效', () => {
  const { cleanup, gate } = setup();
  try {
    gate.setMode('login');
    gate.dispose();
    assert.equal(gate.root.isConnected, false);
    gate.setMode('loading');
    assert.equal(gate.root.dataset.mode, 'login');
  } finally {
    cleanup();
  }
});

test('account.ts：账号快照落定前是未知；刷新失败也按已落定广播一次，避免门卫停在加载中', async () => {
  const dom = installDom();
  let fail = true;
  class OnlineError extends Error {
    constructor(code, message) {
      super(message);
      this.code = code;
    }
  }
  // 账号操作走平台插件网关（accountGateway.callAccountOp）；这里用桩替掉宿主 Broker。
  const loader = createTsLoader({
    'web/src/online/client.ts': {
      OnlineError,
      isMockOnline: () => false,
      onlineInfo: () => ({ port: 12345, token: 't', ready: true }),
      onlineReady: () => true,
      onOnlineChange: () => () => {},
    },
    'web/src/online/sources.ts': { accountSourceIds: () => ['netease', 'qq'], sourceLoginMode: () => 'qr' },
    'web/src/core/accountGateway.ts': {
      accountGatewayReady: async () => true,
      hasAccountProvider: () => true,
      callAccountOp: async (_source, op) => {
        if (fail) throw new TypeError('network down');
        if (op === 'status') return { sources: [{ source: 'netease', loggedIn: true, nickname: '夜航星' }] };
        throw new Error('unexpected op ' + op);
      },
    },
  });
  try {
    const account = loader.load('web/src/core/account.ts');
    assert.equal(account.accountSnapshotLoaded(), false, '初始是未知，不是「未登录」');
    const notified = [];
    account.onAccountChange((changed) => notified.push(changed));
    await account.refreshAccounts();
    assert.equal(account.accountSnapshotLoaded(), true, '请求失败也按已落定处理');
    assert.deepEqual(notified, [null], '失败兜底广播一次，让门卫从加载页切到未登录引导');
    fail = false;
    await account.refreshAccounts();
    assert.equal(account.accountOf('netease').loggedIn, true, '之后刷新成功继续纠回真实状态');
    assert.equal(notified.length, 2);
  } finally {
    dom.cleanup();
  }
});

test('account.ts：mock 预览没有宿主接口，快照按已落定处理（门卫直接显示未登录引导）', () => {
  const dom = installDom();
  class OnlineError extends Error {
    constructor(code, message) {
      super(message);
      this.code = code;
    }
  }
  const loader = createTsLoader({
    'web/src/online/client.ts': {
      OnlineError,
      isMockOnline: () => true,
      onlineInfo: () => ({ port: 0, token: 'mock', ready: true }),
      onlineReady: () => true,
      onOnlineChange: () => () => {},
    },
    'web/src/online/sources.ts': { accountSourceIds: () => ['netease', 'qq'], sourceLoginMode: () => 'qr' },
  });
  try {
    const account = loader.load('web/src/core/account.ts');
    assert.equal(account.accountSnapshotLoaded(), true, 'mock 模式下不再等 /api/account，直接算已落定');
  } finally {
    dom.cleanup();
  }
});

test('sources.ts：宿主平台清单落定时广播 zilux:sources-changed，引导页据此重排平台胶囊', () => {
  const dom = installDom();
  try {
    const loader = createTsLoader();
    const sources = loader.load('web/src/online/sources.ts');
    let fired = 0;
    const onChanged = () => {
      fired += 1;
    };
    window.addEventListener('zilux:sources-changed', onChanged);
    sources.initSourceDescriptors([
      { id: 'netease', label: '网易云音乐', loginMode: 'code' },
      { id: 'qq', label: 'QQ 音乐', loginMode: 'image' },
    ]);
    window.removeEventListener('zilux:sources-changed', onChanged);
    assert.equal(fired, 1);
    assert.deepEqual(sources.accountSourceIds(), ['netease', 'qq']);
  } finally {
    dom.cleanup();
  }
});

test('接线门禁：App 把门卫挂进首页宿主，未登录 / 加载中由门卫状态驱动', () => {
  const root = path.resolve(__dirname, '..');
  const app = fs.readFileSync(path.join(root, 'src/ui/app.ts'), 'utf8');
  const gateSrc = fs.readFileSync(path.join(root, 'src/ui/accountGate.ts'), 'utf8');
  const css = fs.readFileSync(path.join(root, 'src/styles/accountGate.css'), 'utf8');
  assert.match(app, /this\.accountGate = new AccountGate\(\{/);
  assert.match(app, /this\.homeHost\.append\(this\.accountGate\.root\);/);
  assert.match(app, /this\.homeHost\.classList\.toggle\('is-account-gate', mode !== null\);/);
  // 门卫状态决策：未登录看账号快照是否落定（含在线超时兜底），已登录看首页数据是否就绪
  assert.match(app, /const known = accountSnapshotLoaded\(\) \|\| this\.accountSnapshotTimedOut;/);
  assert.match(app, /mode = known \? 'login' : 'loading';/);
  assert.match(app, /mode = this\.homeAccountReady \? null : 'loading';/);
  assert.match(app, /this\.homeAccountReady = loggedIn && this\.loggedInNow\(\);/);
  assert.match(app, /this\.homeAccountReady = false;/);
  assert.match(app, /onAccountChange\(\(\) => this\.handleAccountChange\(\)\)/);
  // 首页取数按「登录态 + 平台组合」合并，平台组合变了另起一轮
  assert.match(app, /const key = `\$\{loggedIn \? 1 : 0\}:\$\{this\.loggedInKey\(\)\}`;/);
  assert.match(app, /if \(this\.homeLoadTask && this\.homeLoadTaskKey === key\) return this\.homeLoadTask;/);
  // 返回/前进回首页也要补门卫判定与首页取数
  assert.match(app, /if \(this\.loggedInNow\(\) && !this\.homeAccountReady\) void this\.loadHomeData\(\{ animate: false \}\);/);
  assert.ok((app.match(/this\.refreshAccountGate\(\)/g) || []).length >= 3, '门卫要在账号变化 / 首页进出 / 加载落定三处被同步');
  // 登录成功后自动收起浮层（行为见 OverlayAutoClose 单测）；关浮层时一并撤掉定时器
  assert.match(app, /const gained = gainedLoginSources\(this\.loggedInSig, sources\)\.length > 0;/);
  assert.match(app, /this\.scheduleLoginOverlayAutoClose\(\);/);
  assert.match(app, /this\.loginAutoClose\.schedule\(overlay, \(\) => \{/);
  assert.match(app, /this\.loginAutoClose\.cancel\(\);/);
  assert.match(app, /this\.cancelLoginOverlayAutoClose\(\);\s*this\.loginPaneDispose\?\.\(\);/);
  // 新登录一个平台：复位就绪态并自己补首页重取（不依赖登录面板回调）；首页层与内容页滚动判定避开装门卫的首页
  assert.match(app, /if \(!this\.homeHost\.classList\.contains\('is-hidden'\)\) void this\.showHome\(\{ force: true, inPlace: true \}\);/);
  assert.match(app, /el\.closest\('\.ui-page\.home, \.account-gate'\) !== null/);
  assert.match(app, /!this\.homeHost\.classList\.contains\('is-account-gate'\)/);
  assert.match(gateSrc, /'aria-live': 'polite'/);
  // 在线超时兜底 + 销毁清理 + 样式引入
  assert.match(app, /if \(!onlineReady\(\)\) this\.accountSnapshotTimedOut = true;/);
  assert.match(app, /this\.accountGate\?\.dispose\(\);/);
  assert.match(gateSrc, /import '\.\.\/styles\/accountGate\.css';/);
  assert.match(css, /\.home-host\.is-account-gate > \.ui-page\.home\s*\{[^}]*visibility: hidden;/);
  assert.match(css, /\.home-host\.is-account-gate > \.home-layout-fab\s*\{\s*display: none;/);
});
