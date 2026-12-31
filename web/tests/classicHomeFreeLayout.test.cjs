// Run with: node --test web/tests/classicHomeFreeLayout.test.cjs
// 原版首页就地编辑器 · 自由编排：48 列网格里拖动移动、右下角手柄自由缩放、
// 碰撞下推、撤销/恢复、持久化与重载恢复；默认仍保持原版首页 DOM。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { installDom, createTsLoader } = require('./helpers/pluginTestKit.cjs');

const LAYOUT_KEY = 'zilux2.home.layout.v1';
const SIZES_KEY = 'zilux2.home.sizes.v1';
const COL_STRIDE = 30; // 页面宽 1425：(1425 + 15) / 48 = 30
const ROW_STRIDE = 45;

function rect(x, y, w, h) {
  return { left: x, top: y, width: w, height: h, right: x + w, bottom: y + h, x, y, toJSON() { return this; } };
}

function parseSpan(value) {
  const match = /^(\d+)\s*\/\s*span\s+(\d+)$/.exec(value || '');
  return match ? { start: Number(match[1]) - 1, span: Number(match[2]) } : null;
}

function registerTile(registry, id, title, minSpan = { w: 2, h: 2 }) {
  return registry.registerHomeTile(`zilux2.test.${id.replace(/[^a-z]/g, '')}`, title, '2.0.3', {
    id,
    title,
    order: 10,
    defaultSpan: { w: 6, h: 2 },
    minSpan,
    themes: [{ id: 'original', name: '原版磁贴', hint: '原版', chrome: 'bare' }],
    defaultTheme: 'original',
    render() {
      const el = document.createElement('div');
      el.textContent = `theme:${id}`;
      return { element: el };
    },
  });
}

const HTML = `
  <section class="ui-section home-daily">
    <div class="home-daily-row">
      <div class="daily-card" data-tile-id="today"><h2 class="daily-title">今日推荐</h2></div>
      <div class="daily-card radar-card" data-tile-id="radar"><h2 class="daily-title">私人雷达</h2></div>
    </div>
  </section>
  <div class="home-row">
    <div class="home-collections">
      <section class="home-liked" data-tile-id="collection:netease">网易云收藏</section>
      <section class="home-liked" data-tile-id="collection:qq">QQ 收藏</section>
    </div>
    <section class="home-recent" data-tile-id="recent">最近播放</section>
  </div>
  <section class="home-provider" data-tile-id="provider:netease">网易云推荐</section>
`;

// 原版经典布局：today(0,0,24×4) + radar(24,0,24×4)；收藏(0/9,5,9×5) + recent(18,5,12×5)；推荐(0,10,48×5)
const BASE_RECTS = {
  today: [0, 0, 705, 165],
  radar: [720, 0, 705, 165],
  'collection:netease': [0, 225, 255, 210],
  'collection:qq': [270, 225, 255, 210],
  recent: [540, 225, 345, 210],
  'provider:netease': [0, 450, 1425, 210],
};

function setup({ pageWidth = 1425, html = HTML, rects = BASE_RECTS } = {}) {
  const dom = installDom();
  const loader = createTsLoader();
  const registry = loader.load('web/src/ui/tileRegistry.ts');
  const { ClassicHomeEditor } = loader.load('web/src/ui/classicHomeEditor.ts');
  localStorage.clear();
  const offs = [
    registerTile(registry, 'today', '今日推荐', { w: 3, h: 2 }),
    registerTile(registry, 'radar', '私人雷达', { w: 3, h: 2 }),
    registerTile(registry, 'collection:netease', '网易云收藏'),
    registerTile(registry, 'collection:qq', 'QQ 收藏'),
    registerTile(registry, 'recent', '最近播放'),
    registerTile(registry, 'provider:netease', '网易云推荐', { w: 4, h: 3 }),
  ];
  const host = document.createElement('div');
  host.className = 'home-host';
  const page = document.createElement('div');
  page.className = 'ui-page home';
  page.innerHTML = html;
  host.append(page);
  document.body.append(host);
  const state = { width: pageWidth, scrollTop: 0 };
  const pageRect = () => rect(0, 0, state.width, 900);
  host.getBoundingClientRect = pageRect;
  page.getBoundingClientRect = pageRect;
  Object.defineProperty(page, 'scrollTop', {
    configurable: true,
    get: () => state.scrollTop,
    set: (value) => { state.scrollTop = value; },
  });
  for (const slot of page.querySelectorAll('[data-tile-id]')) {
    const id = slot.dataset.tileId;
    slot.getBoundingClientRect = () => {
      const col = parseSpan(slot.style.gridColumn);
      const row = parseSpan(slot.style.gridRow);
      const padTop = parseFloat(page.style.paddingTop) || 0;
      if (col && row) {
        return rect(
          col.start * COL_STRIDE,
          padTop + row.start * ROW_STRIDE,
          col.span * COL_STRIDE - 15,
          row.span * ROW_STRIDE - 15,
        );
      }
      const [x, y, w, h] = rects[id] || [0, 0, 100, 100];
      return rect(x, y, w, h);
    };
  }
  const editors = [];
  const makeEditor = () => {
    const editor = new ClassicHomeEditor({ host, page });
    editors.push(editor);
    return editor;
  };
  return {
    dom, registry, ClassicHomeEditor, host, page, state, makeEditor, editors, offs,
    slot: (id) => page.querySelector(`[data-tile-id="${id}"]`),
    layout: () => {
      const raw = localStorage.getItem(LAYOUT_KEY);
      return raw ? JSON.parse(raw) : null;
    },
    cleanup() {
      for (const editor of editors) { try { editor.dispose(); } catch { /* ignore */ } }
      for (const off of offs) { try { off(); } catch { /* ignore */ } }
      dom.cleanup();
    },
  };
}

function pointer(target, type, x, y, pointerId = 1) {
  const event = new window.PointerEvent(type, {
    bubbles: true, cancelable: true, clientX: x, clientY: y, pointerId, button: 0,
    buttons: type === 'pointerup' ? 0 : 1,
    pointerType: 'mouse',
    isPrimary: true,
  });
  target.dispatchEvent(event);
  return event;
}

function drag(slot, from, to) {
  pointer(slot, 'pointerdown', from[0], from[1]);
  pointer(window, 'pointermove', to[0], to[1]);
  pointer(window, 'pointerup', to[0], to[1]);
}

function click(el) {
  el.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true }));
}

function assertNoOverlap(items) {
  const list = Object.entries(items);
  for (let i = 0; i < list.length; i += 1) {
    for (let j = i + 1; j < list.length; j += 1) {
      const [aId, a] = list[i];
      const [bId, b] = list[j];
      const hit = a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
      assert.equal(hit, false, `${aId} 与 ${bId} 不应重叠`);
    }
  }
}

test('拖动卡片进入自由网格：改位置、碰撞下推、持久化、重载恢复、撤销回原版', () => {
  const env = setup();
  const editor = env.makeEditor();
  try {
    editor.enter();
    assert.equal(env.page.classList.contains('is-free-layout'), false, '未拖动前保持原版首页布局');
    // 拖动今日推荐右下 60px / 90px：列 0→2、行 0→2
    drag(env.slot('today'), [100, 50], [160, 140]);
    assert.equal(env.page.classList.contains('is-free-layout'), true);
    assert.equal(env.slot('today').style.gridColumn, '3 / span 24');
    assert.equal(env.slot('today').style.gridRow, '3 / span 4');
    assert.equal(env.slot('today').classList.contains('is-free-dragging'), false);
    assert.equal(env.page.querySelector('.home-free-drop-preview'), null, '落点预览应随放手移除');

    const saved = env.layout();
    assert.deepEqual(saved.items.today, { x: 2, y: 2, w: 24, h: 4 });
    assert.deepEqual(saved.items.radar, { x: 24, y: 6, w: 24, h: 4 }, '被压住的雷达卡应下推到今日推荐下方');
    assert.deepEqual(saved.items.recent, { x: 18, y: 10, w: 12, h: 5 }, '雷达下推后再把同排的最近播放继续下推');
    assert.deepEqual(saved.items['provider:netease'], { x: 0, y: 15, w: 48, h: 5 });
    assert.deepEqual(saved.baseline.today, { x: 0, y: 0, w: 24, h: 4 }, '原版基线也要持久化');
    assertNoOverlap(saved.items);
    assert.equal(env.slot('radar').style.gridRow, '7 / span 4');

    // 撤销：回到交互前（原版首页，无自由网格）
    click(env.host.querySelector('.tile-undo-btn'));
    assert.equal(env.page.classList.contains('is-free-layout'), false);
    assert.equal(env.layout(), null);
    assert.equal(env.slot('today').style.gridColumn, '');

    // 再拖一次并模拟重启：新编辑器实例 sync() 后按存储恢复网格
    drag(env.slot('today'), [100, 50], [160, 140]);
    assert.ok(env.layout());
    editor.dispose();
    const reloaded = env.makeEditor();
    reloaded.sync();
    assert.equal(env.page.classList.contains('is-free-layout'), true);
    assert.equal(env.slot('today').style.gridColumn, '3 / span 24');
    assert.equal(env.slot('radar').style.gridRow, '7 / span 4');
    assert.equal(env.host.querySelector('.tile-reset-btn').hidden, false, '有自由布局时应显示恢复原版');
  } finally {
    env.cleanup();
  }
});

test('右下角手柄自由缩放：实时改列宽行高、碰撞下推、持久化，撤销与取消都能回原版', () => {
  const env = setup();
  const editor = env.makeEditor();
  try {
    editor.enter();
    const netease = env.slot('collection:netease');
    click(netease);
    const knob = env.host.querySelector('.home-free-resize');
    assert.ok(knob, '应挂载右下角缩放手柄');
    assert.equal(knob.classList.contains('is-visible'), true);
    assert.equal(knob.hidden, false);
    assert.equal(knob.style.left, `${255 - 12}px`, '手柄贴在选中卡片右下角');
    assert.equal(knob.style.top, `${225 + 210 - 12}px`);

    // 先取消一次：pointercancel 后不能留下网格或存储
    pointer(knob, 'pointerdown', 300, 400);
    pointer(window, 'pointermove', 360, 445);
    assert.equal(netease.style.gridColumn, '1 / span 11');
    pointer(window, 'pointercancel', 360, 445);
    assert.equal(env.page.classList.contains('is-free-layout'), false, '取消缩放后回到原版布局');
    assert.equal(env.layout(), null);
    assert.equal(netease.style.gridColumn, '');

    // 正式缩放：宽 +3 列（90px / 30）、高 +1 行（45px / 45）
    click(netease);
    pointer(knob, 'pointerdown', 300, 400);
    pointer(window, 'pointermove', 390, 445);
    assert.equal(netease.style.gridColumn, '1 / span 12');
    assert.equal(netease.style.gridRow, '6 / span 6');
    pointer(window, 'pointerup', 390, 445);

    const saved = env.layout();
    assert.deepEqual(saved.items['collection:netease'], { x: 0, y: 5, w: 12, h: 6 });
    assert.deepEqual(saved.items['collection:qq'], { x: 9, y: 11, w: 9, h: 5 }, '被压住的相邻收藏卡应下推');
    assert.deepEqual(saved.items.recent, { x: 18, y: 5, w: 12, h: 5 }, '右侧最近播放不受左侧缩放影响');
    assert.deepEqual(saved.items['provider:netease'], { x: 0, y: 16, w: 48, h: 5 });
    assertNoOverlap(saved.items);

    // 撤销：回到缩放前（原版）
    click(env.host.querySelector('.tile-undo-btn'));
    assert.equal(env.page.classList.contains('is-free-layout'), false);
    assert.equal(env.layout(), null);
    assert.equal(netease.style.gridColumn, '');
  } finally {
    env.cleanup();
  }
});

test('自由编排下小/标准/大档位映射到网格宽高，并计入撤销', () => {
  const env = setup();
  const editor = env.makeEditor();
  try {
    editor.enter();
    // 先竖直拖动 1 行（不与其他卡片重叠），进入自由编排
    drag(env.slot('today'), [100, 50], [100, 95]);
    assert.equal(env.slot('today').style.gridRow, '2 / span 4');
    assert.deepEqual(env.layout().items.today, { x: 0, y: 1, w: 24, h: 4 });

    click(env.slot('today'));
    click(env.host.querySelector('.home-size-btn[data-size="small"]'));
    assert.deepEqual(env.layout().items.today, { x: 0, y: 1, w: 16, h: 4 });
    assert.equal(env.slot('today').style.gridColumn, '1 / span 16');
    assert.equal(env.slot('today').dataset.sizePreset, 'small');
    assert.deepEqual(JSON.parse(localStorage.getItem(SIZES_KEY)), { today: 'small' });

    click(env.host.querySelector('.home-size-btn[data-size="large"]'));
    assert.deepEqual(env.layout().items.today, { x: 0, y: 1, w: 48, h: 4 });
    assert.equal(env.slot('today').style.gridColumn, '1 / span 48');
    assert.equal(env.slot('radar').style.gridRow, '6 / span 4', '大号今日推荐压住雷达后应把雷达下推');

    click(env.host.querySelector('.home-size-btn[data-size="standard"]'));
    assert.deepEqual(env.layout().items.today, { x: 0, y: 1, w: 24, h: 4 }, '标准档恢复抓取时的原版尺寸');
    assert.equal(env.slot('today').hasAttribute('data-size-preset'), false);
    assert.deepEqual(JSON.parse(localStorage.getItem(SIZES_KEY)), {});

    click(env.host.querySelector('.tile-undo-btn'));
    assert.deepEqual(env.layout().items.today, { x: 0, y: 1, w: 48, h: 4 });
    assert.equal(env.slot('today').dataset.sizePreset, 'large');
  } finally {
    env.cleanup();
  }
});

test('恢复原版清空自由布局、尺寸与存储，页面回到原版 DOM 状态', () => {
  const env = setup();
  const editor = env.makeEditor();
  try {
    editor.enter();
    drag(env.slot('today'), [100, 50], [160, 140]);
    assert.ok(env.layout());
    click(env.host.querySelector('.tile-reset-btn'));
    assert.equal(env.page.classList.contains('is-free-layout'), false);
    assert.equal(env.layout(), null);
    assert.deepEqual(JSON.parse(localStorage.getItem(SIZES_KEY)), {});
    for (const slot of env.page.querySelectorAll('[data-tile-id]')) {
      assert.equal(slot.style.gridColumn, '');
      assert.equal(slot.style.gridRow, '');
      assert.equal(slot.hasAttribute('data-size-preset'), false);
    }
    assert.equal(env.host.querySelector('.tile-reset-btn').hidden, true);
    // 仍可撤销回刚才的自由布局
    click(env.host.querySelector('.tile-undo-btn'));
    assert.equal(env.page.classList.contains('is-free-layout'), true);
    assert.deepEqual(env.layout().items.today, { x: 2, y: 2, w: 24, h: 4 });
  } finally {
    env.cleanup();
  }
});

test('自由布局下新出现的卡片自动落位且不与既有卡片重叠；窗口过窄时退回原版布局', () => {
  const env = setup();
  localStorage.setItem(LAYOUT_KEY, JSON.stringify({
    version: 1,
    items: {
      today: { x: 0, y: 0, w: 24, h: 4 },
      radar: { x: 24, y: 0, w: 24, h: 4 },
    },
    baseline: {
      today: { x: 0, y: 0, w: 24, h: 4 },
      radar: { x: 24, y: 0, w: 24, h: 4 },
    },
  }));
  const editor = env.makeEditor();
  try {
    editor.sync();
    assert.equal(env.page.classList.contains('is-free-layout'), true);
    // 未在布局里的卡片（收藏 / 最近播放 / 推荐）依次找空位落入，互不重叠
    assert.match(env.slot('provider:netease').style.gridRow, /^10 \/ span 5$/);
    assert.equal(env.slot('provider:netease').style.gridColumn, '1 / span 48');
    assert.equal(env.slot('collection:netease').style.gridRow, '5 / span 5');
    assert.equal(env.slot('collection:netease').style.gridColumn, '1 / span 8');
    assert.equal(env.slot('recent').style.gridRow, '5 / span 5');
    assert.equal(env.slot('recent').style.gridColumn, '17 / span 12');

    // 窗口变窄：退回原版响应式布局，保留存储；再变宽恢复自由网格
    env.state.width = 800;
    window.dispatchEvent(new window.Event('resize'));
    assert.equal(env.page.classList.contains('is-free-layout'), false);
    assert.equal(env.slot('today').style.gridColumn, '');
    env.state.width = 1425;
    window.dispatchEvent(new window.Event('resize'));
    assert.equal(env.page.classList.contains('is-free-layout'), true);
    assert.equal(env.slot('today').style.gridColumn, '1 / span 24');
  } finally {
    env.cleanup();
  }
});

test('首次抓取保留首张卡片上方的顶栏留白：topPad 写进存储并随网格生效/清除', () => {
  const rects = {
    today: [0, 90, 705, 165],
    radar: [720, 90, 705, 165],
    'collection:netease': [0, 315, 255, 210],
    'collection:qq': [270, 315, 255, 210],
    recent: [540, 315, 345, 210],
    'provider:netease': [0, 540, 1425, 210],
  };
  const env = setup({ rects });
  const editor = env.makeEditor();
  try {
    editor.enter();
    drag(env.slot('today'), [100, 100], [100, 145]);
    const saved = env.layout();
    assert.equal(saved.topPad, 90, '首张卡片上方的 90px 留白折算为网格顶部内边距');
    assert.equal(env.page.style.paddingTop, '90px');
    assert.deepEqual(saved.baseline.today, { x: 0, y: 0, w: 24, h: 4 }, '基线从网格第 0 行起算，留白交给 padding');
    assert.deepEqual(saved.items.today, { x: 0, y: 1, w: 24, h: 4 });

    // 模拟重载：新实例 sync() 后仍应用同一顶部留白
    editor.dispose();
    const reloaded = env.makeEditor();
    reloaded.sync();
    assert.equal(env.page.style.paddingTop, '90px');
    assert.equal(env.slot('today').style.gridRow, '2 / span 4');

    // 恢复原版：清掉内联 padding，回到原版布局
    click(env.host.querySelector('.tile-reset-btn'));
    assert.equal(env.page.style.paddingTop, '');
    assert.equal(env.page.classList.contains('is-free-layout'), false);
  } finally {
    env.cleanup();
  }
});

test('鼠标拖拽丢失 pointerup 后回到页面悬停不会继续幽灵拖动或误提交', () => {
  const env = setup();
  const editor = env.makeEditor();
  try {
    editor.enter();
    const today = env.slot('today');
    pointer(today, 'pointerdown', 100, 50);
    pointer(window, 'pointermove', 160, 140);
    assert.equal(env.page.classList.contains('is-free-dragging-tile'), true);
    // 丢 up 后回到窗口：buttons=0 的 pointermove 应取消手势
    window.dispatchEvent(new window.PointerEvent('pointermove', {
      bubbles: true, cancelable: true, clientX: 200, clientY: 200, pointerId: 1, button: 0, buttons: 0, pointerType: 'mouse', isPrimary: true,
    }));
    assert.equal(env.page.classList.contains('is-free-dragging-tile'), false);
    assert.equal(env.page.classList.contains('is-free-layout'), false, '未提交的首次抓取应被撤销');
    assert.equal(env.layout(), null);
    assert.equal(today.classList.contains('is-free-dragging'), false);
    assert.equal(today.style.transform, '');
  } finally {
    env.cleanup();
  }
});

test('按下缩放手柄但不移动不会触发整页重排；缩放到原尺寸松手也不会写入布局', () => {
  const env = setup();
  const editor = env.makeEditor();
  try {
    editor.enter();
    click(env.slot('collection:netease'));
    const knob = env.host.querySelector('.home-free-resize');
    assert.equal(knob.classList.contains('is-visible'), true);

    // 只按下 + 松开：不应出现网格
    pointer(knob, 'pointerdown', 300, 400);
    pointer(window, 'pointerup', 300, 400);
    assert.equal(env.page.classList.contains('is-free-layout'), false);
    assert.equal(env.layout(), null);

    // 放大后再缩回原尺寸松手：同样不应提交
    pointer(knob, 'pointerdown', 300, 400);
    pointer(window, 'pointermove', 390, 445);
    assert.equal(env.page.classList.contains('is-free-layout'), true, '真正跨格后才进入网格');
    pointer(window, 'pointermove', 300, 400);
    pointer(window, 'pointerup', 300, 400);
    assert.equal(env.layout(), null);
    assert.equal(env.page.classList.contains('is-free-layout'), false);
    assert.equal(env.slot('collection:netease').style.gridColumn, '');
  } finally {
    env.cleanup();
  }
});

test('拖动进行中第二个指针按下不会抢占当前拖动', () => {
  const env = setup();
  const editor = env.makeEditor();
  try {
    editor.enter();
    pointer(env.slot('today'), 'pointerdown', 100, 50);
    pointer(window, 'pointermove', 160, 140);
    assert.equal(env.page.classList.contains('is-free-dragging-tile'), true);
    // 第二根手指按在另一张卡上并移动：应被忽略
    env.slot('radar').dispatchEvent(new window.PointerEvent('pointerdown', {
      bubbles: true, cancelable: true, clientX: 800, clientY: 300, pointerId: 2, button: 0, buttons: 1, pointerType: 'touch', isPrimary: false,
    }));
    window.dispatchEvent(new window.PointerEvent('pointermove', {
      bubbles: true, cancelable: true, clientX: 700, clientY: 400, pointerId: 2, button: 0, buttons: 1, pointerType: 'touch', isPrimary: false,
    }));
    // 第一根指针正常结束后仍按原拖动提交
    pointer(window, 'pointerup', 160, 140);
    const saved = env.layout();
    assert.ok(saved);
    assert.deepEqual(saved.items.today, { x: 2, y: 2, w: 24, h: 4 });
    assert.equal(env.slot('radar').classList.contains('is-free-dragging'), false);
    assert.equal(env.slot('today').classList.contains('is-free-dragging'), false);
  } finally {
    env.cleanup();
  }
});

test('经典排版下未登录的独占今日推荐卡也支持小/标准/大档位', () => {
  const html = '<section class="ui-section home-daily"><div class="daily-card" data-tile-id="today">今日推荐</div></section>';
  const env = setup({ html, rects: { today: [0, 0, 1425, 165] } });
  const editor = env.makeEditor();
  try {
    editor.enter();
    click(env.slot('today'));
    click(env.host.querySelector('.home-size-btn[data-size="small"]'));
    const section = env.page.querySelector('.home-daily');
    assert.equal(section.classList.contains('is-size-custom'), true);
    assert.equal(env.slot('today').dataset.sizePreset, 'small');
    assert.equal(env.slot('today').style.getPropertyValue('--home-span'), '16');
    click(env.host.querySelector('.home-size-btn[data-size="large"]'));
    assert.equal(env.slot('today').style.getPropertyValue('--home-span'), '48');
    click(env.host.querySelector('.home-size-btn[data-size="standard"]'));
    assert.equal(section.classList.contains('is-size-custom'), false);
    assert.equal(env.slot('today').style.getPropertyValue('--home-span'), '');
  } finally {
    env.cleanup();
  }
});

test('没有 topPad 的旧布局自动上移到第 0 行并把留白折算回顶部内边距', () => {
  const env = setup();
  localStorage.setItem(LAYOUT_KEY, JSON.stringify({
    version: 1,
    items: {
      today: { x: 0, y: 3, w: 24, h: 5 },
      radar: { x: 24, y: 3, w: 24, h: 5 },
      recent: { x: 0, y: 8, w: 12, h: 5 },
    },
    baseline: {
      today: { x: 0, y: 3, w: 24, h: 5 },
      radar: { x: 24, y: 3, w: 24, h: 5 },
      recent: { x: 0, y: 8, w: 12, h: 5 },
    },
  }));
  const editor = env.makeEditor();
  try {
    editor.sync();
    // 3 行（135px）留白折算进 padding-top；原本第 3 行的今日推荐变成第 0 行
    assert.equal(env.page.style.paddingTop, '135px');
    assert.equal(env.slot('today').style.gridRow, '1 / span 5');
    assert.equal(env.slot('radar').style.gridRow, '1 / span 5');
    assert.equal(env.slot('recent').style.gridRow, '6 / span 5', '其余卡片整体上移同样行数，相对位置不变');
  } finally {
    env.cleanup();
  }
});

test('拖动过程中其余卡片实时让位：预览跨格即下推，拖回原位即复原，松手才落盘', () => {
  const env = setup();
  const editor = env.makeEditor();
  try {
    editor.enter();
    pointer(env.slot('today'), 'pointerdown', 100, 50);
    // 跨到 (2,2)：还没松手，雷达/收藏/最近播放/推荐就应已让位
    pointer(window, 'pointermove', 160, 140);
    assert.equal(env.page.classList.contains('is-free-dragging-tile'), true);
    assert.equal(env.layout(), null, '未松手前不应写入存储');
    assert.equal(env.slot('radar').style.gridRow, '7 / span 4');
    assert.equal(env.slot('collection:netease').style.gridRow, '7 / span 5');
    assert.equal(env.slot('collection:qq').style.gridRow, '7 / span 5');
    assert.equal(env.slot('recent').style.gridRow, '11 / span 5');
    assert.equal(env.slot('provider:netease').style.gridRow, '16 / span 5');

    // 拖回原位：让位的卡片实时复原
    pointer(window, 'pointermove', 100, 50);
    assert.equal(env.slot('radar').style.gridRow, '1 / span 4');
    assert.equal(env.slot('collection:netease').style.gridRow, '6 / span 5');
    assert.equal(env.slot('recent').style.gridRow, '6 / span 5');
    assert.equal(env.slot('provider:netease').style.gridRow, '11 / span 5');
    assert.equal(env.page.classList.contains('is-free-layout'), true, '拖回原位但尚未松手时仍在编排态');

    // 再拖走并松手：按当前草稿提交
    pointer(window, 'pointermove', 160, 140);
    pointer(window, 'pointerup', 160, 140);
    const saved = env.layout();
    assert.deepEqual(saved.items.today, { x: 2, y: 2, w: 24, h: 4 });
    assert.deepEqual(saved.items.radar, { x: 24, y: 6, w: 24, h: 4 });
    assert.deepEqual(saved.items['collection:netease'], { x: 0, y: 6, w: 9, h: 5 });
    assert.deepEqual(saved.items.recent, { x: 18, y: 10, w: 12, h: 5 });
    assert.deepEqual(saved.items['provider:netease'], { x: 0, y: 15, w: 48, h: 5 });
    assertNoOverlap(saved.items);
    assert.equal(env.slot('provider:netease').classList.contains('is-free-dragging'), false);
  } finally {
    env.cleanup();
  }
});

test('拖到另一张同尺寸卡片的格子时，拖动中实时互换位置', () => {
  const env = setup();
  const editor = env.makeEditor();
  try {
    editor.enter();
    const netease = env.slot('collection:netease');
    pointer(netease, 'pointerdown', 127.5, 330);
    // 右移 9 列正好落在 QQ 收藏（9,5,9×5）的格子上
    pointer(window, 'pointermove', 127.5 + 270, 330);
    assert.equal(env.slot('collection:qq').style.gridColumn, '1 / span 9', '被换位的卡片实时挪到原格');
    assert.equal(netease.style.gridColumn, '10 / span 9');
    assert.equal(env.layout(), null);
    pointer(window, 'pointerup', 127.5 + 270, 330);
    const saved = env.layout();
    assert.deepEqual(saved.items['collection:netease'], { x: 9, y: 5, w: 9, h: 5 });
    assert.deepEqual(saved.items['collection:qq'], { x: 0, y: 5, w: 9, h: 5 });
    assert.equal(env.slot('collection:qq').style.gridColumn, '1 / span 9');
  } finally {
    env.cleanup();
  }
});

test('缩放手柄拖动时重叠卡片实时下推，缩回原尺寸即复原', () => {
  const env = setup();
  const editor = env.makeEditor();
  try {
    editor.enter();
    click(env.slot('collection:netease'));
    const knob = env.host.querySelector('.home-free-resize');
    pointer(knob, 'pointerdown', 300, 400);
    // 宽 +3 列、高 +1 行：还没松手，QQ 收藏与推荐区应已让位
    pointer(window, 'pointermove', 390, 445);
    assert.equal(env.slot('collection:netease').style.gridColumn, '1 / span 12');
    assert.equal(env.slot('collection:qq').style.gridRow, '12 / span 5');
    assert.equal(env.slot('provider:netease').style.gridRow, '17 / span 5');
    assert.equal(env.slot('recent').style.gridRow, '6 / span 5', '与放大卡片无重叠的最近播放不动');
    assert.equal(env.layout(), null);

    // 拖回原尺寸：让位的卡片实时复原；再放大并松手才提交
    pointer(window, 'pointermove', 300, 400);
    assert.equal(env.slot('collection:qq').style.gridRow, '6 / span 5');
    assert.equal(env.slot('provider:netease').style.gridRow, '11 / span 5');
    pointer(window, 'pointermove', 390, 445);
    pointer(window, 'pointerup', 390, 445);
    const saved = env.layout();
    assert.deepEqual(saved.items['collection:netease'], { x: 0, y: 5, w: 12, h: 6 });
    assert.deepEqual(saved.items['collection:qq'], { x: 9, y: 11, w: 9, h: 5 });
    assert.deepEqual(saved.items['provider:netease'], { x: 0, y: 16, w: 48, h: 5 });
    assertNoOverlap(saved.items);
  } finally {
    env.cleanup();
  }
});

test('拖动中按 Esc 取消：已实时让位的卡片回到原位，不留网格与存储', () => {
  const env = setup();
  const editor = env.makeEditor();
  try {
    editor.enter();
    pointer(env.slot('today'), 'pointerdown', 100, 50);
    pointer(window, 'pointermove', 160, 140);
    assert.equal(env.slot('radar').style.gridRow, '7 / span 4', '实时让位已发生');
    window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    assert.equal(env.page.classList.contains('is-free-layout'), false);
    assert.equal(env.page.classList.contains('is-free-dragging-tile'), false);
    assert.equal(env.layout(), null);
    for (const slot of env.page.querySelectorAll('[data-tile-id]')) {
      assert.equal(slot.style.gridColumn, '');
      assert.equal(slot.style.gridRow, '');
      assert.equal(slot.classList.contains('is-free-dragging'), false);
    }
    pointer(window, 'pointerup', 160, 140);
    assert.equal(env.layout(), null);
  } finally {
    env.cleanup();
  }
});

test('全局「减少动效」开启时拖动/缩放不播让位动画（关闭时正常播放）', () => {
  const env = setup();
  const editor = env.makeEditor();
  const animated = [];
  try {
    for (const slot of env.page.querySelectorAll('[data-tile-id]')) {
      slot.animate = () => {
        animated.push(slot.dataset.tileId);
        return { finished: Promise.resolve(), cancel() {} };
      };
    }
    editor.enter();
    // 默认（未开启减少动效）：拖动跨格与松手落位都会触发让位 FLIP 动画
    pointer(env.slot('today'), 'pointerdown', 100, 50);
    pointer(window, 'pointermove', 160, 140);
    assert.ok(animated.length > 0, '未开启减少动效时应播放让位动画');
    pointer(window, 'pointerup', 160, 140);
    click(env.host.querySelector('.tile-reset-btn'));
    animated.length = 0;

    // 打开全局「减少动效」：settings.ts 会把 html.reduce-motion 挂上
    document.documentElement.classList.add('reduce-motion');
    pointer(env.slot('today'), 'pointerdown', 100, 50);
    pointer(window, 'pointermove', 160, 140);
    assert.equal(env.slot('radar').style.gridRow, '7 / span 4', '让位位置照常更新，只是不做动画');
    assert.equal(animated.length, 0, '减少动效开启时不应调用 WAAPI 动画');
    pointer(window, 'pointerup', 160, 140);
    assert.equal(animated.length, 0, '落位也不应播放动画');

    // 缩放时让位同理：位置更新、无动画
    click(env.slot('collection:netease'));
    const knob = env.host.querySelector('.home-free-resize');
    pointer(knob, 'pointerdown', 300, 400);
    pointer(window, 'pointermove', 390, 445);
    assert.equal(env.slot('collection:qq').style.gridRow, '13 / span 5');
    assert.equal(animated.length, 0);
    pointer(window, 'pointerup', 390, 445);
    assert.equal(animated.length, 0);
  } finally {
    document.documentElement.classList.remove('reduce-motion');
    env.cleanup();
  }
});
