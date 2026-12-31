// Run with: node --test web/tests/classicHomeEditor.test.cjs
// 原版首页就地排版：点「排版」不重建、不位移原版 DOM；主题切换在所选卡片占位内就地挂载。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { installDom, createTsLoader, flush } = require('./helpers/pluginTestKit.cjs');

const THEMES_KEY = 'zilux2.home.themes.v1';

function setup() {
  const dom = installDom();
  const loader = createTsLoader();
  const registry = loader.load('web/src/ui/tileRegistry.ts');
  const { ClassicHomeEditor } = loader.load('web/src/ui/classicHomeEditor.ts');
  const seen = [];
  const off = registry.registerHomeTile('zilux2.home.today', '今日推荐', '2.0.2', {
    id: 'today',
    title: '今日推荐',
    order: 10,
    defaultSpan: { w: 12, h: 2 },
    minSpan: { w: 3, h: 2 },
    themes: [
      { id: 'original', name: '原版磁贴', hint: 'GitHub 原版卡片', chrome: 'bare' },
      { id: 'zen', name: '留白禅意', hint: '极简留白', chrome: 'bare' },
    ],
    defaultTheme: 'original',
    preview(themeId) {
      seen.push(`preview:${themeId}`);
      const el = document.createElement('div');
      el.className = `fake-preview fake-preview-${themeId}`;
      el.textContent = `preview:${themeId}`;
      return el;
    },
    render(ctx) {
      seen.push(`render:${ctx.tile.theme}`);
      const el = document.createElement('div');
      el.className = `fake-theme fake-theme-${ctx.tile.theme}`;
      el.textContent = `plugin:${ctx.tile.theme}`;
      return { element: el };
    },
  });
  const host = document.createElement('div');
  host.className = 'home-host';
  const page = document.createElement('div');
  page.className = 'ui-page home';
  page.innerHTML = '<section class="ui-section home-daily"><div class="daily-card" data-tile-id="today"><div class="original-content">GitHub 原版今日推荐</div></div></section>';
  host.append(page);
  document.body.append(host);
  const slot = page.querySelector('[data-tile-id="today"]');
  slot.getBoundingClientRect = () => ({
    left: 48, top: 140, right: 792, bottom: 301, width: 744, height: 161, x: 48, y: 140,
    toJSON() { return this; },
  });
  return { dom, loader, registry, ClassicHomeEditor, host, page, slot, off, seen };
}

test('点排版不重建、不移动原版 DOM，只出现悬浮工具栏与选中框', async () => {
  const { dom, ClassicHomeEditor, host, page, slot, off } = setup();
  const edits = [];
  const editor = new ClassicHomeEditor({ host, page, onEditChange: (on) => edits.push(on) });
  try {
    const beforeNode = page.querySelector('.original-content');
    const beforeHtml = page.innerHTML;
    const beforeRect = slot.getBoundingClientRect();
    const toolbar = host.querySelector('.home-edit-toolbar');
    assert.ok(toolbar, '应挂载悬浮工具栏');
    assert.equal(host.classList.contains('is-classic-editing'), false);

    editor.enter();
    assert.equal(editor.isEditing, true);
    assert.equal(host.classList.contains('is-classic-editing'), true);
    assert.equal(page.classList.contains('is-classic-editing'), true);
    assert.deepEqual(edits, [true]);
    assert.equal(page.contains(beforeNode), true, '原版节点必须原地保留');
    assert.equal(page.innerHTML, beforeHtml, '进入排版不得改写原版 DOM');
    assert.deepEqual({ ...slot.getBoundingClientRect(), toJSON: undefined }, { ...beforeRect, toJSON: undefined }, '卡片位置尺寸保持不变');
    assert.equal(slot.classList.contains('is-edit-selected'), false);

    // 点击卡片内的内容 = 选中整张卡片
    beforeNode.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true }));
    assert.equal(slot.classList.contains('is-edit-selected'), true);
    const inspector = toolbar.querySelector('.tile-inspector');
    assert.equal(inspector.classList.contains('has-selection'), true);
    assert.equal(toolbar.querySelector('.tile-selection-name').textContent, '今日推荐');
    assert.equal(toolbar.querySelector('.tile-selection-size').textContent, '744 × 161');
    assert.equal(toolbar.querySelector('.tile-theme-trigger-name').textContent, '原版磁贴');
    assert.equal(page.innerHTML.includes('GitHub 原版今日推荐'), true, '选中只加轮廓类，不改内容');

    editor.exit();
    assert.equal(editor.isEditing, false);
    assert.equal(host.classList.contains('is-classic-editing'), false);
    assert.equal(page.classList.contains('is-classic-editing'), false);
    assert.equal(slot.classList.contains('is-edit-selected'), false);
    assert.deepEqual(edits, [true, false]);
  } finally {
    editor.dispose();
    off();
    dom.cleanup();
  }
});

test('主题面板悬停预览、点击就地应用，原始内容保留在占位里，撤销与恢复原版可用', async () => {
  const { dom, ClassicHomeEditor, host, page, slot, off } = setup();
  localStorage.removeItem(THEMES_KEY);
  const editor = new ClassicHomeEditor({ host, page });
  try {
    editor.enter();
    const originalNode = page.querySelector('.original-content');
    originalNode.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true }));
    const trigger = host.querySelector('.tile-inspector .tile-theme-trigger');
    trigger.click();
    const popover = document.body.querySelector('.tile-theme-popover');
    assert.ok(popover, '点击主题按钮应打开主题面板');

    // 悬停原版主题：用当前卡片原版 DOM 快照做缩小预览
    popover.querySelector('.tile-theme-option[data-theme-id="original"]').dispatchEvent(new window.Event('pointerenter', { bubbles: false }));
    assert.ok(popover.querySelector('.tile-theme-preview-native'), '原版主题应显示真实原版快照预览');
    assert.equal(popover.querySelector('.tile-theme-preview-native .original-content').textContent, 'GitHub 原版今日推荐');
    assert.match(popover.querySelector('.tile-theme-preview-native-frame').style.transform, /scale\(0\.3/);

    // 悬停插件主题：调用插件 preview 生成真实数据预览
    const zenOption = popover.querySelector('.tile-theme-option[data-theme-id="zen"]');
    zenOption.dispatchEvent(new window.Event('pointerenter', { bubbles: false }));
    assert.equal(popover.querySelector('.tile-theme-preview-stage .fake-preview-zen').textContent, 'preview:zen');
    assert.equal(slot.classList.contains('is-themed-slot'), false, '悬停仅预览，不应用');

    // 点击应用
    zenOption.click();
    await flush(30);
    assert.equal(document.body.querySelector('.tile-theme-popover'), null);
    assert.equal(slot.classList.contains('is-themed-slot'), true);
    assert.equal(slot.querySelector(':scope > .slot-theme-mount .fake-theme-zen').textContent, 'plugin:zen');
    assert.equal(slot.contains(originalNode), true, '原版内容仍留在占位内（仅隐藏），保证尺寸位置不变');
    assert.equal(JSON.parse(localStorage.getItem(THEMES_KEY)).today, 'zen');
    assert.equal(trigger.querySelector('.tile-theme-trigger-name').textContent, '留白禅意');
    assert.equal(host.querySelector('.tile-reset-btn').hidden, false);

    // 退出排版后主题仍保留在页面上
    editor.exit();
    assert.equal(slot.classList.contains('is-themed-slot'), true);
    assert.equal(slot.querySelector('.fake-theme-zen').textContent, 'plugin:zen');

    // 撤销：回到原版主题
    editor.enter();
    host.querySelector('.tile-undo-btn').click();
    await flush(30);
    assert.equal(slot.classList.contains('is-themed-slot'), false);
    assert.equal(slot.querySelector('.slot-theme-mount'), null);
    assert.equal(JSON.parse(localStorage.getItem(THEMES_KEY) || '{}').today, undefined);

    // 再次应用 zen 后使用「恢复原版」
    originalNode.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true }));
    host.querySelector('.tile-inspector .tile-theme-trigger').click();
    document.body.querySelector('.tile-theme-option[data-theme-id="zen"]').click();
    await flush(30);
    assert.equal(slot.classList.contains('is-themed-slot'), true);
    host.querySelector('.tile-reset-btn').click();
    await flush(30);
    assert.equal(slot.classList.contains('is-themed-slot'), false);
    assert.equal(JSON.parse(localStorage.getItem(THEMES_KEY) || '{}').today, undefined);
    assert.equal(host.querySelector('.tile-reset-btn').hidden, true);
  } finally {
    editor.dispose();
    off();
    dom.cleanup();
  }
});

test('主题按卡片持久化：重新加载后 sync() 自动把插件主题挂回原版占位', async () => {
  const { dom, ClassicHomeEditor, host, page, slot, off, seen } = setup();
  localStorage.setItem(THEMES_KEY, JSON.stringify({ today: 'zen' }));
  const editor = new ClassicHomeEditor({ host, page });
  try {
    editor.sync();
    await flush(40);
    assert.equal(slot.classList.contains('is-themed-slot'), true);
    assert.equal(slot.querySelector('.fake-theme-zen').textContent, 'plugin:zen');
    assert.ok(seen.includes('render:zen'));
    assert.equal(page.querySelector('.original-content').textContent, 'GitHub 原版今日推荐');
  } finally {
    editor.dispose();
    off();
    dom.cleanup();
  }
});

test('Apple 风格三档尺寸预设：标准不改布局，小/大只在所属行生效，可撤销、恢复与持久化', async () => {
  const dom = installDom();
  const loader = createTsLoader();
  const registry = loader.load('web/src/ui/tileRegistry.ts');
  const { ClassicHomeEditor } = loader.load('web/src/ui/classicHomeEditor.ts');
  localStorage.removeItem('zilux2.home.sizes.v1');
  localStorage.removeItem(THEMES_KEY);
  const ids = ['today', 'radar', 'collection:netease', 'collection:qq', 'collection:kugou', 'collection:soda', 'recent', 'soda'];
  const offs = ids.map((id) => registry.registerHomeTile('zilux2.home.test.' + id.replace(/[^a-z]/g, ''), id, '2.0.2', {
    id,
    title: id,
    themes: [{ id: 'original', name: '原版磁贴', hint: '原版', chrome: 'bare' }],
    defaultTheme: 'original',
    render() {
      const el = document.createElement('div');
      el.textContent = 'theme:' + id;
      return { element: el };
    },
  }));
  const host = document.createElement('div');
  host.className = 'home-host';
  const page = document.createElement('div');
  page.className = 'ui-page home';
  page.innerHTML = [
    '<div class="home-daily-row">',
    '  <div class="daily-card" data-tile-id="today">原版今日推荐</div>',
    '  <div class="daily-card radar-card" data-tile-id="radar">原版雷达</div>',
    '</div>',
    '<div class="home-row">',
    '  <div class="home-collections">',
    '    <section class="home-liked" data-tile-id="collection:netease">A</section>',
    '    <section class="home-liked" data-tile-id="collection:qq">B</section>',
    '    <section class="home-liked" data-tile-id="collection:kugou">C</section>',
    '    <section class="home-liked" data-tile-id="collection:soda">D</section>',
    '  </div>',
    '  <section class="home-recent" data-tile-id="recent">R</section>',
    '</div>',
    '<section class="soda-listen" data-tile-id="soda">S</section>',
  ].join('');
  host.append(page);
  document.body.append(host);
  const q = (id) => page.querySelector(`[data-tile-id="${id}"]`);
  const editor = new ClassicHomeEditor({ host, page });
  try {
    editor.enter();
    assert.equal(page.querySelectorAll('.is-size-custom').length, 0, '默认标准档不接管任何一行布局');

    // 选中今日推荐：出现 Apple 风格三档分段控件，默认选中「标准」
    q('today').dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true }));
    const buttons = [...host.querySelectorAll('.home-size-presets .home-size-btn')];
    assert.deepEqual(buttons.map((b) => b.dataset.size), ['small', 'standard', 'large']);
    assert.equal(buttons[1].getAttribute('aria-pressed'), 'true');

    // 小号：今日推荐跨 16 列、雷达保持 24 列，行布局切到 48 列但卡片仍是原版 DOM
    buttons[0].click();
    assert.equal(q('today').dataset.sizePreset, 'small');
    assert.equal(q('today').style.getPropertyValue('--home-span'), '16');
    assert.equal(q('radar').style.getPropertyValue('--home-span'), '24');
    assert.equal(page.querySelector('.home-daily-row').classList.contains('is-size-custom'), true);
    assert.equal(q('today').textContent, '原版今日推荐');
    assert.deepEqual(JSON.parse(localStorage.getItem('zilux2.home.sizes.v1')), { today: 'small' });
    assert.equal(buttons[0].getAttribute('aria-pressed'), 'true');
    assert.equal(buttons[1].getAttribute('aria-pressed'), 'false');

    // 大号：占满整行 48 列
    buttons[2].click();
    assert.equal(q('today').style.getPropertyValue('--home-span'), '48');

    // 收藏卡：大号 12 列、最近播放 12 列、其余收藏标准 9 列
    q('collection:netease').dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true }));
    host.querySelector('.home-size-btn[data-size="large"]').click();
    assert.equal(page.querySelector('.home-row').classList.contains('is-size-custom'), true);
    assert.equal(q('collection:netease').style.getPropertyValue('--home-span'), '12');
    assert.equal(q('collection:qq').style.getPropertyValue('--home-span'), '9');
    assert.equal(q('recent').style.getPropertyValue('--home-span'), '9', '大号收藏卡占位变化后最近播放自动收窄到剩余 9 列，保持同一行');
    // 切回标准：这一行没有非标准尺寸时恢复原版 flex 布局
    host.querySelector('.home-size-btn[data-size="standard"]').click();
    assert.equal(page.querySelector('.home-row').classList.contains('is-size-custom'), false);
    assert.equal(q('collection:netease').style.getPropertyValue('--home-span'), '');
    assert.equal(q('recent').style.getPropertyValue('--home-span'), '');
    assert.equal(q('collection:netease').hasAttribute('data-size-preset'), false);

    // 明确选择最近播放「大」时必须放大到 16 列（放不下时允许换行），标准档再自适应剩余列
    q('recent').dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true }));
    host.querySelector('.home-size-btn[data-size="large"]').click();
    assert.equal(q('recent').style.getPropertyValue('--home-span'), '48', '大号最近播放放不下时换行并占满整行，不留大片空白');
    host.querySelector('.home-size-btn[data-size="standard"]').click();
    assert.equal(q('recent').style.getPropertyValue('--home-span'), '');
    q('collection:netease').dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true }));
    host.querySelector('.home-size-btn[data-size="large"]').click();
    assert.equal(q('recent').style.getPropertyValue('--home-span'), '9');
    host.querySelector('.home-size-btn[data-size="standard"]').click();
    assert.equal(page.querySelector('.home-row').classList.contains('is-size-custom'), false);

    // 整宽卡片（汽水音乐）：只标记档位，由 CSS 调高度
    q('soda').dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true }));
    host.querySelector('.home-size-btn[data-size="large"]').click();
    assert.equal(q('soda').dataset.sizePreset, 'large');
    assert.deepEqual(JSON.parse(localStorage.getItem('zilux2.home.sizes.v1')), { today: 'large', soda: 'large' });

    // 恢复原版：尺寸与主题全部清空；撤销可找回
    host.querySelector('.tile-reset-btn').click();
    assert.equal(q('today').hasAttribute('data-size-preset'), false);
    assert.equal(q('soda').hasAttribute('data-size-preset'), false);
    assert.equal(page.querySelectorAll('.is-size-custom').length, 0);
    assert.deepEqual(JSON.parse(localStorage.getItem('zilux2.home.sizes.v1')), {});
    host.querySelector('.tile-undo-btn').click();
    assert.equal(q('today').dataset.sizePreset, 'large');
    assert.equal(q('soda').dataset.sizePreset, 'large');
    assert.equal(page.querySelector('.home-daily-row').classList.contains('is-size-custom'), true);
  } finally {
    editor.dispose();
    for (const off of offs) off();
    dom.cleanup();
  }
});
