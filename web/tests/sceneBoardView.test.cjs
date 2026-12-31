// Run with: node --test web/tests/sceneBoardView.test.cjs
// 「场景歌单」视图层（web/src/ui/sceneBoard.ts）· 展开列虚拟窗口的增量更新：
// 滚动时只增删进出窗口的行、留在窗口里的行复用同一节点（不重建、不重新请求封面）。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { installDom, createTsLoader, flush } = require('./helpers/pluginTestKit.cjs');

const DAY = 86_400_000;
const NOW = Date.now();

function makeRows(count = 80) {
  const rows = [];
  for (let i = 0; i < count; i += 1) {
    rows.push({
      key: `qq:t${i}`,
      source: 'qq',
      title: `歌曲 ${i}`,
      artist: `歌手 ${i % 7}`,
      cover: '',
      ms: 60_000 + i * 3_000,
      plays: 2 + (i % 9),
      lastAt: NOW - (count - i) * (i % 20 === 0 ? 45 : 2) * DAY,
    });
  }
  return rows;
}

function setup(rows = makeRows()) {
  const dom = installDom();
  const loader = createTsLoader({
    'web/src/online/artwork.ts': { onlineArtwork: () => 'data:image/gif;base64,R0lGODlhAQABAAAAACw=' },
    'web/src/ui/smartPlaylists.ts': { createSmartPlaylist: (name, tracks) => ({ name, tracks }) },
    'web/src/ui/player.ts': { onPlayer: () => () => {}, playerState: () => ({ track: null, playing: false }) },
  });
  const { createSceneBoardView } = loader.load('web/src/ui/sceneBoard.ts');
  const played = [];
  const view = createSceneBoardView({
    readRows: () => rows,
    play: (queue, index) => played.push([queue.length, index]),
    openLibrary: () => {},
    openStats: () => {},
  });
  document.body.append(view.root);
  return { dom, view, played };
}

function listOf(root, col = 'most') {
  return root.querySelector(`.sb-col[data-col="${col}"] .sb-list`);
}

function rowKeys(list) {
  return [...list.querySelectorAll('.sb-row')].map((row) => row.dataset.playKey || row.dataset.trackKey);
}

test('展开列：按视口窗口只渲染附近的二十来行，上下占位块撑出完整滚动高度', () => {
  const { dom, view } = setup();
  try {
    const most = view.root.querySelector('.sb-col[data-col="most"]');
    assert.equal(most.querySelectorAll('.sb-list:not(.is-virtual) .sb-row').length, 12, '折叠态只渲染 12 行预览');
    assert.equal(most.querySelector('.sb-spacer'), null, '折叠态没有占位块');

    most.querySelector('.sb-more').click();
    const list = listOf(view.root);
    assert.equal(list.classList.contains('is-virtual'), true);
    // 视口 420px（happy-dom 无布局高度时取最小值）→ 可见 8 行 + 上下缓冲 8 行 = 16 行
    const rows = list.querySelectorAll('.sb-row');
    assert.equal(rows.length, 16, '2000 项展开后 DOM 里也只有一屏窗口的行');
    const spacers = [...list.querySelectorAll('.sb-spacer')];
    assert.equal(spacers.length, 2);
    assert.equal(list.firstElementChild, spacers[0], '顶部占位块在最前');
    assert.equal(list.lastElementChild, spacers[1], '底部占位块在最后');
    assert.equal(spacers[0].style.height, '0px');
    assert.equal(spacers[1].style.height, `${(80 - 16) * 58}px`);
    assert.equal(list.querySelectorAll('.sb-row')[0].querySelector('.sb-rank-num').textContent, '01');
  } finally {
    view.dispose();
    dom.cleanup();
  }
});

test('滚动窗口：只增删进出窗口的行，留在窗口里的行复用同一节点（封面不重建）', async () => {
  const { dom, view } = setup();
  try {
    const most = view.root.querySelector('.sb-col[data-col="most"]');
    most.querySelector('.sb-more').click();
    const list = listOf(view.root);
    const before = new Map([...list.querySelectorAll('.sb-row')].map((row) => [row.dataset.playKey, row]));
    assert.equal(before.size, 16);

    // 滚到第 20 行附近：窗口 [12, 36) —— 旧窗口 [0, 16) 里的第 12~15 行应原样复用
    list.scrollTop = 58 * 20;
    list.dispatchEvent(new Event('scroll'));
    await flush(80);
    const after = new Map([...list.querySelectorAll('.sb-row')].map((row) => [row.dataset.playKey, row]));
    assert.equal(after.size, 24, '窗口变长到 24 行（12..35）');
    const keys = rowKeys(list);
    assert.deepEqual(keys.slice(0, 3), ['qq:t67', 'qq:t66', 'qq:t65'], '从第 13 名（t67）接上，顺序不乱');
    assert.equal(keys.length, 24);
    assert.equal(keys[keys.length - 1], 'qq:t44', '窗口末尾补到第 36 名（t44）');
    const reused = 'qq:t67'; // 旧窗口第 13 行
    assert.equal(after.get(reused), before.get(reused), '仍在窗口里的行复用同一个 DOM 节点');
    assert.equal(after.has('qq:t79'), false, '滚出窗口的行被移除');
    assert.equal(after.has('qq:t63'), true, '新进窗口的行已补上（旧窗口只到 t64）');
    assert.equal(after.has('qq:t43'), false, '窗口外的行不渲染');
    const spacers = [...list.querySelectorAll('.sb-spacer')];
    assert.equal(spacers[0].style.height, `${12 * 58}px`);
    assert.equal(spacers[1].style.height, `${(80 - 36) * 58}px`);
    assert.equal(list.firstElementChild, spacers[0]);
    assert.equal(list.lastElementChild, spacers[1]);
    assert.equal(list.querySelectorAll('.sb-row')[0].querySelector('.sb-rank-num').textContent, '13');
  } finally {
    view.dispose();
    dom.cleanup();
  }
});

test('滚到底：窗口收在末尾，底部占位块归零；同一帧重复 scroll 不重复处理', async () => {
  const { dom, view } = setup();
  try {
    const most = view.root.querySelector('.sb-col[data-col="most"]');
    most.querySelector('.sb-more').click();
    const list = listOf(view.root);
    list.scrollTop = 80 * 58;
    list.dispatchEvent(new Event('scroll'));
    list.dispatchEvent(new Event('scroll'));
    await flush(80);
    const keys = rowKeys(list);
    assert.equal(keys.length, 8, '末尾窗口只剩 72..79 这 8 行');
    assert.equal(keys[keys.length - 1], 'qq:t0', '最后一行是第 80 名（t0）');
    const spacers = [...list.querySelectorAll('.sb-spacer')];
    assert.equal(spacers[0].style.height, `${72 * 58}px`);
    assert.equal(spacers[1].style.height, '0px');
    assert.equal(list.querySelectorAll('.sb-row').length, 8);
  } finally {
    view.dispose();
    dom.cleanup();
  }
});

test('收起展开：回到 12 行预览并清掉虚拟占位；再次展开重新从顶部开窗', async () => {
  const { dom, view } = setup();
  try {
    const most = view.root.querySelector('.sb-col[data-col="most"]');
    const more = most.querySelector('.sb-more');
    more.click();
    const list = listOf(view.root);
    list.scrollTop = 58 * 30;
    list.dispatchEvent(new Event('scroll'));
    await flush(60);

    more.click();
    assert.equal(list.classList.contains('is-virtual'), false);
    assert.equal(list.querySelectorAll('.sb-spacer').length, 0);
    assert.equal(list.querySelectorAll('.sb-row').length, 12);

    list.scrollTop = 58 * 30;
    more.click();
    assert.equal(list.classList.contains('is-virtual'), true);
    const keys = rowKeys(list);
    assert.equal(keys[0], 'qq:t79', '重新展开从第一名开始');
    assert.equal(list.querySelectorAll('.sb-row').length, 16);
    assert.equal(list.querySelectorAll('.sb-spacer')[0].style.height, '0px');
  } finally {
    view.dispose();
    dom.cleanup();
  }
});

test('行内封面图异步解码；播放态同步只在真的变化时才写 class / 属性', async () => {
  const src = require('node:fs').readFileSync(require('node:path').resolve(__dirname, '../src/ui/sceneBoard.ts'), 'utf8');
  assert.match(src, /decoding: 'async'/);
  assert.match(src, /if \(row\.classList\.contains\('is-current'\) !== on\) row\.classList\.toggle\('is-current', on\);/);
  assert.match(src, /else if \(row\.hasAttribute\('aria-current'\)\) \{\s*row\.removeAttribute\('aria-current'\);/);

  const { dom, view } = setup();
  try {
    const most = view.root.querySelector('.sb-col[data-col="most"]');
    most.querySelector('.sb-more').click();
    const list = listOf(view.root);
    const row = list.querySelector('.sb-row');
    assert.equal(row.classList.contains('is-current'), false);
    assert.equal(row.hasAttribute('aria-current'), false);
  } finally {
    view.dispose();
    dom.cleanup();
  }
});
