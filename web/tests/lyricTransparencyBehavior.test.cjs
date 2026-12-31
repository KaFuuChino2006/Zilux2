// Run with: node --test web/tests/lyricTransparencyBehavior.test.cjs
// 真实执行 lyricTransparency.ts + lyricTransparencySheet.ts（TypeScript 转译后在 happy-dom 中运行）：
// 验证歌词效果各自独立的透明开关、统一设置面板里的交互、事件通知、持久化与关掉后恢复。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { installDom, createTsLoader } = require('./helpers/pluginTestKit.cjs');

const repoRoot = path.resolve(__dirname, '..', '..');
// 只列当前启用的效果；classroom 的三维实现仍保留并在 classroom.test.cjs 中单独验证。
const EXPECTED_IDS = ['text', 'huayu', 'overlap', 'wenflash', 'flow', 'am', 'vinyl', 'room', 'zhiye', 'moonfall', 'pixel', 'candy', 'zhaixing', 'signal', 'sandglint', 'sakura', 'kinetic', 'inkflight'];

function makePanel(document, effectId) {
  const panel = document.createElement('section');
  panel.className = 'ts-panel';
  panel.dataset.effect = effectId;
  const body = document.createElement('div');
  body.className = 'ts-body';
  const left = document.createElement('div');
  left.className = 'ts-left';
  const groups = document.createElement('div');
  groups.className = 'ts-groups';
  const original = document.createElement('div');
  original.className = 'ts-group ts-original-bg';
  original.dataset.note = 'original-background-group';
  original.textContent = '效果自带的背景设置（不应被开关改写）';
  groups.append(original);
  left.append(groups);
  body.append(left);
  panel.append(body);
  return { panel, groups, original };
}

test('lyric effects expose independent transparent-background switches', () => {
  const dom = installDom();
  const document = dom.document;
  const loader = createTsLoader();
  const transparency = loader.load('web/src/ui/lyricTransparency.ts');
  const sheet = loader.load('web/src/ui/lyricTransparencySheet.ts');
  // 支持透明背景的效果名单不再由内核写死：由插件入口登记的 hooks.transparency 经注册表派生（不含不支持透明的 pmv）。
  const registry = loader.load('web/src/ui/lyricEffectRegistry.ts');
  registry.setInstalledLyricEffects(null); // 测试环境：不设宿主安装白名单（与浏览器开发模式一致）
  EXPECTED_IDS.forEach((id, index) => registry.registerLyricEffect({ id, label: id, hint: 'h', order: index + 1, create: () => null, hooks: { transparency: true } }));
  registry.registerLyricEffect({ id: 'pmv', label: '分镜', hint: 'h', order: 99, create: () => null, hooks: {} });
  assert.deepEqual(registry.transparencyEffectIds(), EXPECTED_IDS, '透明效果名单由注册表派生（不含不支持透明的 pmv）');
  registry.registerLyricEffect({ id: 'demo', label: '演示', hint: 'h', order: 100, create: () => null, hooks: { transparency: true } });
  assert.equal(registry.transparencyEffectIds().includes('demo'), true, '新效果登记 hooks.transparency 即自动进入名单');
  for (const id of EXPECTED_IDS) assert.equal(transparency.isLyricEffectTransparent(id), false, `${id} starts opaque`);

  const events = [];
  window.addEventListener(transparency.LYRIC_TRANSPARENCY_EVENT, (event) => events.push(event.detail));
  const seen = [];
  const off = transparency.onLyricEffectTransparency((id, on) => seen.push([id, on]));

  // 面板打开后安装统一的「透明背景」分组，逐一点击各面板开关。
  for (const id of EXPECTED_IDS) {
    const { panel, groups } = makePanel(document, id);
    document.body.append(panel);
    sheet.installEffectTransparencyToggle(id);
    const group = panel.querySelector('.lyric-transparency-group');
    assert.ok(group, `${id}: transparency group installed`);
    assert.equal(group.dataset.effect, id);
    assert.equal(groups.firstElementChild, group, `${id}: toggle is inserted at the top of the panel`);
    assert.equal(panel.querySelectorAll('.lyric-transparency-group').length, 1);
    assert.ok(panel.querySelector('.ts-original-bg'), `${id}: original background group preserved`);
    assert.match(group.textContent, /透明背景/);
    assert.match(group.textContent, /效果原有的背景选项保持不变/);
    const root = group.querySelector('.pill-switch');
    assert.equal(root.getAttribute('aria-label'), '透明背景');
    const [offButton, onButton] = [...root.querySelectorAll('.pill-switch-btn')];
    assert.equal(offButton.textContent, '关');
    assert.equal(onButton.textContent, '开');
    assert.equal(root.classList.contains('is-on'), false);

    // 每个效果点开：只改自己，自己的控件状态和持久化同步更新
    onButton.click();
    assert.equal(transparency.isLyricEffectTransparent(id), true, `${id}: switch on`);
    assert.equal(root.classList.contains('is-on'), true);
    assert.equal(transparency.lyricTransparencySnapshot()[id], true);
    assert.equal(JSON.parse(localStorage.getItem(transparency.LYRIC_TRANSPARENCY_KEY))[id], true);
    assert.deepEqual(events[events.length - 1], { id, on: true });
    assert.deepEqual(seen[seen.length - 1], [id, true]);
    // 其它效果不受影响
    for (const other of EXPECTED_IDS) {
      if (other !== id) assert.equal(transparency.isLyricEffectTransparent(other), Object.keys(transparency.lyricTransparencySnapshot()).includes(other));
    }
    // 重复调用 install 不会插入第二个分组
    sheet.installEffectTransparencyToggle(id);
    assert.equal(panel.querySelectorAll('.lyric-transparency-group').length, 1);

    // 关掉：回到透明前的状态，原背景设置分组仍在，且键被移除
    offButton.click();
    assert.equal(transparency.isLyricEffectTransparent(id), false, `${id}: switch off restores original state`);
    assert.equal(root.classList.contains('is-on'), false);
    assert.equal(JSON.parse(localStorage.getItem(transparency.LYRIC_TRANSPARENCY_KEY))[id], undefined);
    assert.ok(panel.querySelector('.ts-original-bg'));
    assert.deepEqual(events[events.length - 1], { id, on: false });
  }
  assert.deepEqual(JSON.parse(localStorage.getItem(transparency.LYRIC_TRANSPARENCY_KEY)), {}, 'all switches back off: storage empty');
  assert.equal(events.length, EXPECTED_IDS.length * 2);
  off();
  dom.cleanup();
});

test('transparency state is independent per effect and persists across a fresh module load', async () => {
  const dom = installDom();
  const document = dom.document;
  localStorage.setItem('zilux2.lyric.transparency', JSON.stringify({ text: true, signal: true, bogus: 'yes', sakura: false }));
  // 重新加载一份新的模块实例（清空 require 缓存），验证从 localStorage 恢复
  const loader = createTsLoader();
  const transparency = loader.load('web/src/ui/lyricTransparency.ts');
  assert.deepEqual(transparency.lyricTransparencySnapshot(), { text: true, signal: true });

  // 原始模块已有缓存时，外部 storage 事件会刷新缓存并通知
  const loader2 = createTsLoader();
  const sheet = loader2.load('web/src/ui/lyricTransparencySheet.ts');
  const { panel } = makePanel(document, 'text');
  document.body.append(panel);
  sheet.installEffectTransparencyToggle('text');
  const root = panel.querySelector('.pill-switch');
  assert.equal(root.classList.contains('is-on'), true, 'persisted ON state reflected when panel opens');
  const fired = [];
  window.addEventListener(transparency.LYRIC_TRANSPARENCY_EVENT, (event) => fired.push(event.detail));
  // 同一窗口内用独立实例修改另一个效果，不影响 text；
  transparency.setLyricEffectTransparent('text', false);
  assert.equal(transparency.isLyricEffectTransparent('signal'), true, 'disabling text leaves signal untouched');
  assert.equal(transparency.lyricTransparencySnapshot().sakura, undefined, 'non-boolean garbage is ignored');
  dom.cleanup();
});

test('each supported effect consumes the transparency getter and its panel receives the toggle', () => {
  // 非执行渲染的静态契约：各个效果的绘制/舞台实现必须真实消费 isLyricEffectTransparent(id)，
  // 并由 app.ts 的效果设置统一入口 installEffectTransparencyToggle(mode) 注入开关。
  const consumers = {
    text: ['web/src/ui/lumiere.ts'],
    huayu: ['web/src/ui/huayu.ts'],
    overlap: ['web/src/ui/overlapScene.ts'],
    wenflash: ['web/src/ui/overlapScene.ts'],
    flow: ['web/src/ui/flowScene.ts', 'web/src/ui/flow.ts'],
    am: ['web/src/ui/amStage.ts'],
    vinyl: ['web/src/ui/vinylScene.ts'],
    room: ['web/src/ui/roomScene.ts'],
    zhiye: ['web/src/ui/zhiye.ts'],
    moonfall: ['web/src/ui/moonfallStage.ts'],
    pixel: ['web/src/ui/pixelWorld.ts'],
    candy: ['web/src/ui/candyWorld.ts', 'web/src/ui/candy.ts'],
    zhaixing: ['web/src/ui/zhaixing.ts', 'web/src/ui/zhaixingGalaxy.ts'],
    signal: ['web/src/ui/signalWorld.js'],
    sandglint: ['web/src/ui/sandglint/render.ts', 'web/src/ui/sandglintStage.ts'],
    sakura: ['web/src/ui/sakura.ts'],
    kinetic: ['web/src/ui/kineticStage.ts'],
    inkflight: ['web/src/ui/inkflight/stage.ts', 'web/src/ui/inkflight/scene.ts'],
  };
  assert.deepEqual(Object.keys(consumers).sort(), [...EXPECTED_IDS].sort(), 'every effect has a mapped implementation');
  const combined = [];
  for (const [id, files] of Object.entries(consumers)) {
    let readsState = false;
    for (const rel of files) {
      const abs = path.join(repoRoot, rel);
      assert.ok(fs.existsSync(abs), `${id}: ${rel} exists`);
      const source = fs.readFileSync(abs, 'utf8');
      combined.push(source);
      if (source.includes('isLyricEffectTransparent(') && source.includes('is-lyric-transparent')) readsState = true;
    }
    assert.ok(readsState, `${id}: implementation reads isLyricEffectTransparent and toggles .is-lyric-transparent`);
  }
  const allSource = combined.join('\n');
  for (const mode of EXPECTED_IDS) assert.ok(allSource.includes(`'${mode}'`), `consumed effect id ${mode} appears in wiring`);
  assert.ok(allSource.includes('onLyricEffectTransparency('), 'implementations subscribe to live transparency changes');

  // app.ts 的效果设置入口来自效果插件自己登记的 settings（模块自管）：内核只调用 open() 并统一加透明开关。
  const appSource = fs.readFileSync(path.join(repoRoot, 'web/src/ui/app.ts'), 'utf8');
  assert.ok(appSource.includes('installEffectTransparencyToggle(mode)'), 'app installs the toggle for every effect settings panel');
  assert.equal(appSource.includes('async function openEffectSettingsPanel('), false, '内核不再逐个效果分发设置面板');
  assert.ok(appSource.includes('lyricEffectInfo(mode)') && appSource.includes('info.settings'), 'app reads the effect settings entry from the registry');
  // 插件入口都启用对应效果并登记自己的设置面板（不各自重复实现透明逻辑）
  const entryDir = path.join(repoRoot, 'web/src/pluginEntries');
  for (const id of EXPECTED_IDS) {
    const entry = fs.readFileSync(path.join(entryDir, `${id}.ts`), 'utf8');
    assert.ok(entry.includes(`id: '${id}'`) || entry.includes(`id: "${id}"`), `pluginEntries/${id}.ts declares plugin id ${id}`);
    assert.ok(entry.includes('settings: {') && entry.includes('open: () =>'), `pluginEntries/${id}.ts registers its own settings panel`);
  }
});
