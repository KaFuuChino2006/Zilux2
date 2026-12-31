const { test } = require('node:test');
const assert = require('node:assert/strict');
const { installDom, createTsLoader } = require('./helpers/pluginTestKit.cjs');

const plugin = {
  id: 'org.test.hello', name: 'Hello', version: '1.10.0', author: 'Market Team', description: 'Example',
  permissions: ['player.read', 'storage'], contributions: ['panel'], tags: ['演示'], apiVersion: 1,
  download: 'https://github.com/example/sample.zplug', sha256: 'a'.repeat(64), size: 400, canInstall: true,
};
function setup(t, installed = [], marketPlugins = [plugin]) {
  const dom = installDom();
  const listeners = [], sent = [];
  window.chrome = { webview: {
    addEventListener(name, fn) { if (name === 'message') listeners.push(fn); },
    postMessage(payload) { sent.push(payload); },
  } };
  const loader = createTsLoader({ 'web/src/core/pluginActivation.ts': {
    whenPluginActivationsReady: async () => {}, pluginActivationErrors: () => ({}),
  } });
  const panel = loader.load('web/src/ui/pluginSettingsSection.ts').buildPluginSettingsSection();
  document.body.append(panel.element);
  t.after(() => { panel.dispose(); dom.cleanup(); });
  const send = (event, data) => listeners.forEach(fn => fn({ data: { v: 1, type: 'pluginRuntime', event, ...data } }));
  const find = label => {
    const result = panel.element.querySelector('button[aria-label="' + label + '"]');
    assert.ok(result, 'missing button ' + label);
    return result;
  };
  const click = label => find(label).click();
  send('snapshot', { plugins: installed, directory: 'plugins' });
  const load = () => {
    click('插件市场');
    assert.equal(sent.at(-1).action, 'marketList');
    send('marketResult', { action: 'marketList', index: { plugins: marketPlugins, skipped: 0 } });
  };
  return { root: panel.element, sent, click, send, find, load };
}

test('市场搜索、权限确认、进度与取消，安装请求不传入 URL', t => {
  const { root, sent, click, send, load } = setup(t);
  load();
  const search = root.querySelector('input[type=search]');
  for (const [query, count] of [['MARKET 演示', 1], ['missing', 0], ['player.read', 1]]) {
    search.value = query;
    search.dispatchEvent(new Event('input'));
    assert.equal(root.querySelectorAll('article').length, count);
  }
  click('安装');
  assert.match(root.querySelector('dialog').textContent, /storage/);
  assert.match(root.querySelector('dialog').textContent, /HTML/);
  click('下载并安装');
  assert.deepEqual(sent.at(-1), { v: 1, type: 'pluginRuntime', action: 'marketInstall',
    id: plugin.id, version: plugin.version, sha256: plugin.sha256 });
  send('marketProgress', { id: plugin.id, received: 200, total: 400 });
  assert.match(root.textContent, /50%/);
  click('取消');
  assert.equal(sent.at(-1).action, 'marketCancel');
  send('marketResult', { action: 'marketInstall', notice: '已取消' });
  click('详情');
  click('仅下载 .zplug');
  assert.equal(sent.at(-1).action, 'marketSave');
  send('marketResult', { action: 'marketSave', error: 'SHA-256 校验失败' });
  assert.match(root.querySelector('[role=alert]').textContent, /校验失败/);
});

test('版本按数字比较，更新后快照移除待更新项，不降级覆盖', t => {
  const { root, click, send, load } = setup(t, [{ ...plugin, version: '1.9.0', permissions: ['player.read'], sandboxed: true }]);
  load();
  click('可更新');
  click('更新至 1.10.0');
  assert.match(root.querySelector('dialog').textContent, /新增权限storage/);
  click('确认更新');
  send('snapshot', { plugins: [plugin], notice: '已导入' });
  send('marketResult', { action: 'marketInstall' });
  assert.equal(root.querySelectorAll('article').length, 0);
  send('snapshot', { plugins: [{ ...plugin, version: '2.0.0' }] });
  click('插件市场');
  assert.doesNotMatch(root.querySelector('article').textContent, /更新至/);
});

test('级联停用需确认，禁用缺依赖的开关，卸载检查含停用的依赖者', t => {
  const base = { id: 'org.base', version: '1.0.0', name: 'Base' };
  const child = { id: 'org.child', name: 'Child', version: '1.0.0', dependencies: { 'org.base': '>=1.0' } };
  const { root, click, send, find, sent } = setup(t, [base, child]);
  click('停用 Base');
  assert.match(root.querySelector('dialog').textContent, /Child/);
  click('一起停用');
  assert.equal(sent.at(-1).action, 'setEnabled');
  send('snapshot', { plugins: [base, child].map(p => ({ ...p, enabled: false })) });
  assert.ok(find('启用 Child').disabled);
  click('详情');
  assert.ok(find('卸载').disabled);
  send('snapshot', { plugins: [base] });
  click('卸载');
  click('确认卸载');
  assert.equal(sent.at(-1).action, 'remove');
});

test('市场同步失败后可重试，离线仍可管理本地，收藏和紧凑模式可用', t => {
  const { root, click, send, sent, find } = setup(t, [plugin]);
  click('插件市场');
  send('marketResult', { action: 'marketList', error: '网络不可用' });
  click('重新获取');
  assert.equal(sent.at(-1).action, 'marketList');
  send('marketResult', { action: 'marketList', error: '网络不可用' });
  click('已安装');
  click('收藏');
  assert.ok(find('取消收藏'));
  click('切换紧凑视图');
  assert.ok(root.classList.contains('is-compact'));
  click('本地导入');
  assert.equal(sent.at(-1).action, 'import');
});

test('官方商店插件标明受信任运行时，安装请求仍只引用市场索引中的 id、版本与摘要', t => {
  const official = {
    ...plugin, id: 'zilux2.lyric.effect.fixture', name: '官方歌词效果', permissions: ['lyric.effect'],
    contributions: ['lyric.effect.fixture'], tags: ['歌词效果', '官方'],
    download: 'https://raw.githubusercontent.com/KaFuuChino2006/zilux2-plugins/main/packages/zilux2.lyric.effect.fixture-1.10.0.zplug',
  };
  const { root, sent, click, send, load } = setup(t, [], [official]);
  load();
  assert.match(root.querySelector('article').textContent, /官方歌词效果/);
  click('安装');
  assert.match(root.querySelector('dialog').textContent, /官方插件.*受信任的官方运行时/);
  assert.doesNotMatch(root.querySelector('dialog').textContent, /按沙箱规则加载/);
  click('下载并安装');
  assert.deepEqual(sent.at(-1), { v: 1, type: 'pluginRuntime', action: 'marketInstall',
    id: official.id, version: official.version, sha256: official.sha256 });
  send('marketResult', { action: 'marketInstall' });
});
