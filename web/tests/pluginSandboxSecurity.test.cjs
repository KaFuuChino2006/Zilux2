// Run with: node --test web/tests/pluginSandboxSecurity.test.cjs
// 第三方插件沙箱回归：
//  1) 声明式界面树白名单：拒绝 script/iframe/锚点/on* 属性/style/javascript: 图片/任意 class，只渲染 zp-*；
//  2) 父页面 RPC 分发器按 plugin.json permissions 逐项鉴权，未声明的存储/设置/动作/平台/界面能力不产生副作用；
//  3) iframe sandbox 只给 allow-scripts（没有 allow-same-origin / popups / forms），入口源码经 JSON 转义内联；
//  4) 父页只接受来自该 iframe contentWindow 且 instanceId 匹配的消息。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { installDom, createTsLoader } = require('./helpers/pluginTestKit.cjs');

const REPO_ROOT = path.resolve(__dirname, '../..');
const webPath = (relative) => path.join(REPO_ROOT, 'web', relative);

function stripComments(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
}

function makePlugin(overrides = {}) {
  return {
    id: 'com.example.sandboxed',
    name: '沙箱样例',
    version: '1.0.0',
    author: 'Test',
    description: 'sandbox fixture',
    runtime: 'web',
    apiVersion: 1,
    manifestVersion: 1,
    permissions: [],
    contributions: [],
    tags: [],
    updatedAt: '2026-12-25T00:00:00Z',
    enabled: true,
    dependencies: {},
    entrySource: 'export async function activate(ctx) {}',
    entryError: '',
    sandboxed: true,
    bridgeToken: 'token-abc123',
    ...overrides,
  };
}

test('sandbox tree: only whitelisted tags/attributes/events render; hostile markup is dropped or escaped', () => {
  const dom = installDom();
  try {
    const loader = createTsLoader();
    const { renderSandboxTree } = loader.load(webPath('src/core/sandboxTree.ts'));
    const container = document.createElement('div');
    const events = [];
    const hostile = [
      { tag: 'script', attrs: {}, children: ['window.__sandboxExecuted = true'] },
      { tag: 'iframe', attrs: { src: 'https://evil.example/frame' } },
      { tag: 'a', attrs: { href: 'javascript:alert(1)' }, children: ['恶意链接'] },
      { tag: 'img', attrs: { src: 'javascript:alert(1)', onerror: 'alert(2)' } },
      { tag: 'img', attrs: { src: 'data:image/svg+xml;base64,PHN2Zz4=' } },
      { tag: 'img', attrs: { src: 'data:image/png;base64,AAAA', onerror: 9, class: 'zp-qr' } },
      {
        tag: 'div',
        attrs: {
          id: 'host-id', style: 'background:url(https://evil.example/x.png)', 'data-x': '1',
          class: 'evil zp-row evil-btn',
          onmouseover: 9,
        },
        on: { click: 'alert(1)', mouseover: 9, dblclick: 9 },
        children: [
          {
            tag: 'button',
            attrs: { type: 'button', class: 'zp-btn evil', 'aria-label': '安全按钮' },
            on: { click: 5, dblclick: 9 },
            children: ['点我'],
          },
          { tag: 'input', attrs: { type: 'checkbox', checked: true }, on: { change: 7 } },
        ],
      },
      '文本 <b>不是标签</b>',
    ];
    const count = renderSandboxTree(container, hostile, (handlerId, payload) => events.push({ handlerId, payload }));
    assert.ok(count > 0);
    assert.equal(container.querySelector('script'), null);
    assert.equal(container.querySelector('iframe'), null);
    assert.equal(container.querySelector('a'), null);
    assert.equal(container.querySelector('b'), null);
    assert.equal(container.querySelector('style'), null);
    assert.equal(container.querySelector('#host-id'), null);
    const images = container.querySelectorAll('img');
    const imagesWithSrc = [...images].filter((image) => image.hasAttribute('src'));
    assert.equal(imagesWithSrc.length, 1, '只有合法 https/data:image 位图的图片节点会带 src');
    assert.equal(imagesWithSrc[0].getAttribute('src'), 'data:image/png;base64,AAAA');
    assert.equal(imagesWithSrc[0].getAttribute('class'), 'zp-qr');
    for (const image of images) {
      assert.equal(image.hasAttribute('onerror'), false);
      if (image !== imagesWithSrc[0]) assert.equal(image.hasAttribute('src'), false, 'javascript:/SVG data 图片 src 被拒绝');
      assert.equal(image.getAttribute('draggable'), 'false');
      assert.equal(image.getAttribute('referrerpolicy'), 'no-referrer');
    }
    const div = container.querySelector('div');
    assert.ok(div);
    assert.equal(div.getAttribute('class'), 'zp-row', '只有 zp-* 令牌会保留，evil 被移除');
    assert.equal(div.hasAttribute('style'), false);
    assert.equal(div.hasAttribute('id'), false);
    assert.equal(div.hasAttribute('data-x'), false);
    assert.equal(div.hasAttribute('onclick'), false);
    assert.match(container.textContent, /文本 <b>不是标签<\/b>/, '文本节点按纯文本渲染');
    assert.equal(container.querySelector('b'), null);
    const button = container.querySelector('button');
    assert.ok(button);
    assert.equal(button.getAttribute('type'), 'button');
    assert.equal(button.getAttribute('aria-label'), '安全按钮');
    button.dispatchEvent(new Event('click', { bubbles: true }));
    button.dispatchEvent(new Event('dblclick', { bubbles: true }));
    assert.deepEqual(events, [{ handlerId: 5, payload: { type: 'click' } }], '只转发白名单事件和数字 handler 编号');
    const checkbox = container.querySelector('input');
    assert.equal(checkbox.getAttribute('type'), 'checkbox');
    assert.equal(checkbox.getAttribute('checked'), '');
    checkbox.checked = true;
    checkbox.dispatchEvent(new Event('change', { bubbles: true }));
    assert.equal(events[1].handlerId, 7);
    assert.equal(events[1].payload.type, 'change');
    assert.equal(events[1].payload.checked, true);
  } finally {
    dom.cleanup();
  }
});

test('sandbox tree: excessive depth or node count fails closed with an error node', () => {
  const dom = installDom();
  try {
    const loader = createTsLoader();
    const { renderSandboxTree } = loader.load(webPath('src/core/sandboxTree.ts'));
    const container = document.createElement('div');
    let deep = { tag: 'span', children: ['深层'] };
    for (let i = 0; i < 40; i += 1) deep = { tag: 'div', children: [deep] };
    renderSandboxTree(container, deep, () => {});
    assert.match(container.textContent, /嵌套层数超过上限/);
    assert.equal(container.children.length, 1, '失败时只保留错误提示节点');
    assert.ok(container.firstElementChild.classList.contains('zp-error'));
    assert.equal(container.querySelector('span'), null, '失败时不保留已构造的中间树');

    const wide = Array.from({ length: 4100 }, () => ({ tag: 'span', children: ['x'] }));
    const container2 = document.createElement('div');
    renderSandboxTree(container2, wide, () => {});
    assert.match(container2.textContent, /节点数量超过上限/);
    assert.equal(container2.children.length, 1);
    assert.ok(container2.firstElementChild.classList.contains('zp-error'));
    assert.equal(container2.querySelector('span'), null);
  } finally {
    dom.cleanup();
  }
});

test('sandbox session: iframe has only allow-scripts, escapes inline entrySource, and RPC enforces manifest permissions', async () => {
  const dom = installDom();
  try {
    const loader = createTsLoader();
    const sandbox = loader.load(webPath('src/core/pluginSandbox.ts'));
    const settings = loader.load(webPath('src/ui/pluginSettingsRegistry.ts'));
    const tiles = loader.load(webPath('src/ui/tileRegistry.ts'));

    const calls = [];
    const bridge = {
      playTracks: (...args) => calls.push(['playTracks', args]),
      openLogin: (...args) => calls.push(['openLogin', args]),
      openSettings: (...args) => calls.push(['openSettings', args]),
      openQuick: (...args) => calls.push(['openQuick', args]),
      focusSearch: (...args) => calls.push(['focusSearch', args]),
      toast: (...args) => calls.push(['toast', args]),
      onAuthChange: () => () => {},
      refreshQuick: () => {},
      refreshHomeTiles: () => {},
    };

    // 无权限的第三方插件：storage / actions / settings / platform / 界面注册全部被拒绝，且无副作用。
    const restricted = makePlugin({
      id: 'com.example.sandboxed.restricted',
      name: '<script>parent.__sandboxPwned = 1</script>',
      permissions: [],
      contributions: [],
      entrySource: "export async function activate() { return '</script><img src=x onerror=alert(1)>'; }",
    });
    const posted = [];
    const fakeWindow = { postMessage: (message) => { posted.push(message); } };
    const session = new sandbox.SandboxedPluginSession(restricted, [], () => true, bridge);
    const element = session.sandboxElement;
    assert.equal(element.getAttribute('sandbox'), 'allow-scripts');
    assert.equal(element.getAttribute('srcdoc').includes('allow-same-origin'), false);
    const srcdoc = element.getAttribute('srcdoc');
    assert.ok(srcdoc.includes('__ziluxSandbox'), 'srcdoc 内联了 bootstrap');
    assert.equal(srcdoc.includes('<script>parent.__sandboxPwned'), false, '插件名称里的 </script> 注入必须被转义');
    assert.equal(srcdoc.includes("</script><img src=x"), false, '入口源码里的 </script> 注入必须被转义');
    assert.ok(srcdoc.includes('\\u003c/script>'), '入口源码以 JSON unicode 转义后内联');
    session.iframe = { contentWindow: fakeWindow, remove() {} };
    const lastReply = () => posted.filter((message) => message.kind === 'reply').at(-1);

    let rpcId = 0;
    const rpc = async (method, params = {}) => {
      rpcId += 1;
      posted.length = 0;
      await session.handleRpc(rpcId, method, params);
      const reply = lastReply();
      assert.ok(reply && reply.id === rpcId, `${method} 应有 reply`);
      return reply;
    };

    let reply = await rpc('storage.set', { key: 'secret', value: 1 });
    assert.equal(reply.ok, false);
    assert.match(reply.error.message, /未声明权限 plugin\.storage/);
    assert.equal(window.localStorage.getItem(`zilux2.pluginState.${restricted.id}.secret`), null, '未授权 RPC 不应写存储');

    reply = await rpc('settings.set', { key: 'enabled', value: false });
    assert.equal(reply.ok, false);
    assert.match(reply.error.message, /未声明权限 plugin\.settings/);
    assert.equal(settings.getPluginSetting(restricted.id, 'enabled', true), true);

    reply = await rpc('actions.toast', { text: '不应出现', kind: 'success' });
    assert.equal(reply.ok, false);
    assert.match(reply.error.message, /未声明权限 ui\.actions/);
    assert.equal(calls.length, 0, '未授权动作不应触达宿主 bridge');

    reply = await rpc('platform.call', { platform: 'netease', api: 'library', op: 'liked', params: {} });
    assert.equal(reply.ok, false);
    assert.match(reply.error.message, /未声明权限 platform\.call/);

    reply = await rpc('ui.qrImage', { content: 'https://example.invalid/login', size: 160 });
    assert.equal(reply.ok, false);
    assert.match(reply.error.message, /未声明权限 plugin\.settings/);

    reply = await rpc('home.registerTile', { meta: { id: 'hello', title: '伪造磁贴' } });
    assert.equal(reply.ok, false);
    assert.match(reply.error.message, /未声明权限 home\.tile/);
    assert.equal(tiles.getHomeTile(restricted.id, 'hello'), undefined);

    // 父页消息入口：来源窗口或 instanceId 不匹配的 rpc 直接丢弃。
    let handled = 0;
    const originalHandleRpc = session.handleRpc.bind(session);
    session.handleRpc = async () => { handled += 1; };
    session.onWindowMessage({ source: {}, data: { __ziluxSandbox: 'to-parent', instanceId: session.instanceId, kind: 'rpc', id: 1, method: 'storage.set', params: { key: 'a', value: 1 } } });
    session.onWindowMessage({ source: fakeWindow, data: { __ziluxSandbox: 'to-parent', instanceId: 'other-instance', kind: 'rpc', id: 1, method: 'storage.set', params: { key: 'a', value: 1 } } });
    session.onWindowMessage({ source: fakeWindow, data: { kind: 'rpc', id: 1, method: 'storage.set', params: { key: 'a', value: 1 } } });
    assert.equal(handled, 0, '非本 iframe 或 instanceId 不符的消息不能进入 RPC 分发器');
    session.onWindowMessage({ source: fakeWindow, data: { __ziluxSandbox: 'to-parent', instanceId: session.instanceId, kind: 'rpc', id: 1, method: 'storage.set', params: { key: 'a', value: 1 } } });
    assert.equal(handled, 1);
    session.handleRpc = originalHandleRpc;
    session.dispose();
    await new Promise((resolve) => setTimeout(resolve, 80));

    // 已声明权限的第三方插件：同样的 RPC 现在按规则工作。
    const allowed = makePlugin({
      id: 'com.example.sandboxed.allowed',
      name: '授权样例',
      permissions: ['plugin.storage', 'plugin.settings', 'plugin.quick', 'ui.actions', 'home.tile', 'platform.call'],
      contributions: ['home.tile.hello'],
    });
    const posted2 = [];
    const fakeWindow2 = { postMessage: (message) => { posted2.push(message); } };
    const session2 = new sandbox.SandboxedPluginSession(allowed, [], () => true, bridge);
    session2.iframe = { contentWindow: fakeWindow2, remove() {} };
    let rpcId2 = 0;
    const rpc2 = async (method, params = {}) => {
      rpcId2 += 1;
      posted2.length = 0;
      await session2.handleRpc(rpcId2, method, params);
      const out = posted2.filter((message) => message.kind === 'reply').at(-1);
      assert.ok(out && out.id === rpcId2, `${method} 应有 reply`);
      return out;
    };

    reply = await rpc2('storage.set', { key: 'prefs', value: { volume: 0.6, muted: false } });
    assert.equal(reply.ok, true);
    assert.deepEqual(JSON.parse(window.localStorage.getItem(`zilux2.pluginState.${allowed.id}.prefs`)), { volume: 0.6, muted: false });
    reply = await rpc2('storage.get', { key: 'prefs', fallback: null });
    assert.equal(reply.ok, true);
    assert.deepEqual(reply.result, { volume: 0.6, muted: false });
    reply = await rpc2('storage.get', { key: 'missing', fallback: 'fb' });
    assert.equal(reply.result, 'fb');
    reply = await rpc2('storage.remove', { key: 'prefs' });
    assert.equal(reply.ok, true);
    assert.equal(window.localStorage.getItem(`zilux2.pluginState.${allowed.id}.prefs`), null);

    reply = await rpc2('settings.set', { key: 'enabled', value: false });
    assert.equal(reply.ok, true);
    assert.equal(settings.getPluginSetting(allowed.id, 'enabled', true), false, '有 plugin.settings 时可写插件设置');
    reply = await rpc2('settings.get', { key: 'enabled', fallback: true });
    assert.equal(reply.result, false);

    reply = await rpc2('actions.toast', { text: '来自沙箱', kind: 'success' });
    assert.equal(reply.ok, true);
    assert.deepEqual(calls, [['toast', ['来自沙箱', 'success']]]);
    reply = await rpc2('actions.playTracks', { tracks: [{ id: 't1', title: '歌' }], index: 0 });
    assert.equal(reply.ok, true);
    assert.equal(calls[1][0], 'playTracks');

    reply = await rpc2('ui.qrImage', { content: 'https://example.invalid/login', size: 128 });
    assert.equal(reply.ok, true, JSON.stringify(reply.error || {}));
    assert.match(reply.result.dataUrl, /^data:image\/png;base64,/);

    // 贡献点不匹配的磁贴 id 即使声明了 home.tile 也不能注册。
    reply = await rpc2('home.registerTile', { meta: { id: 'other', title: '未声明贡献' } });
    assert.equal(reply.ok, false);
    assert.match(reply.error.message, /home\.tile\.other/);
    assert.equal(tiles.getHomeTile(allowed.id, 'other'), undefined);

    reply = await rpc2('home.registerTile', { meta: { id: 'hello', title: '沙箱磁贴', defaultSpan: { w: 3, h: 2 } } });
    assert.equal(reply.ok, true, JSON.stringify(reply.error || {}));
    const registered = tiles.getHomeTile(allowed.id, 'hello');
    assert.ok(registered, '声明了权限与 home.tile.hello 贡献后可注册磁贴');
    assert.equal(registered.definition.title, '沙箱磁贴');
    reply = await rpc2('registration.dispose', { regId: reply.result.regId });
    assert.equal(reply.ok, true);
    assert.equal(tiles.getHomeTile(allowed.id, 'hello'), undefined, 'registration.dispose 应注销磁贴');

    // 未注册任何平台定义时 platform.call 不再被权限门拦截，而是走到平台层（此处应返回平台不可用类错误，而非权限错误）。
    reply = await rpc2('platform.call', { platform: 'netease', api: 'library', op: 'liked', params: {} });
    assert.ok(reply.ok === false || reply.ok === true);
    if (reply.ok === false) assert.doesNotMatch(reply.error.message, /未声明权限 platform\.call/);

    reply = await rpc2('no.such.method', {});
    assert.equal(reply.ok, false);
    assert.match(reply.error.message, /未知的沙箱 RPC 方法/);
    session2.dispose();
    await new Promise((resolve) => setTimeout(resolve, 80));

    // 静态边界核对：bootstrap 不自带宿主直通路径；父页用 this.plugin.id 绑定平台调用身份。
    const bootCode = stripComments(fs.readFileSync(webPath('src/core/sandboxBootstrap.ts'), 'utf8'));
    for (const forbidden of ['chrome.webview', 'localStorage', 'document.cookie', 'PARENT.document']) {
      assert.equal(bootCode.includes(forbidden), false, `sandboxBootstrap 不应使用 ${forbidden}`);
    }
    const sandboxCode = stripComments(fs.readFileSync(webPath('src/core/pluginSandbox.ts'), 'utf8'));
    assert.match(sandboxCode, /setAttribute\('sandbox', 'allow-scripts'\)/);
    assert.equal(sandboxCode.includes('allow-same-origin'), false);
    assert.match(sandboxCode, /callPlatform\(this\.plugin\.id, target, api, op, params, options\)/, '平台调用身份来自宿主创建的会话，而不是插件消息');
    assert.equal(/sandboxed\s*\?\?/.test(sandboxCode), false);
  } finally {
    dom.cleanup();
  }
});
