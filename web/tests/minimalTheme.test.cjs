// Run with: node --test web/tests/minimalTheme.test.cjs
// 简约主题（zlx-clean）：仿 QQ 音乐 / 网易云音乐的「左侧导航栏 + 右侧内容」常规磁贴。
// 覆盖四个家族（曲目 / 歌单 / 汽水 / 空态）的 DOM 构图、点击交互、预览与样式门禁。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { installDom, flush } = require('./helpers/pluginTestKit.cjs');

const ROOT = path.resolve(__dirname, '..', '..');
const RUNTIME_PATH = path.join(ROOT, 'web', 'scripts', 'officialHomeThemeRuntime.js');
const CSS_PATH = path.join(ROOT, 'web', 'scripts', 'officialHomeThemeStyles.css');
const entryOf = (dir) => fs.readFileSync(path.join(ROOT, 'plugins', dir, 'entry.js'), 'utf8');
const importEntry = (dir, tag) => import(`data:text/javascript;base64,${Buffer.from(entryOf(dir), 'utf8').toString('base64')}`)
  .then((mod) => mod);

function rcFor(tile, theme) {
  return {
    tile: { id: tile.id, key: `zilux2.home.test::${tile.id}`, pluginId: 'zilux2.home.test', pluginName: tile.title, title: tile.title, theme },
    size: { w: 6, h: 2 },
    getSetting: (_key, fallback) => fallback,
    setSetting() {},
    refresh() {},
    toast() {},
    openSettings() {},
  };
}

function makeCtx(id, platform, call) {
  const record = { tile: null, plays: [], quick: [], settings: [], toasts: [] };
  const ctx = {
    plugin: { id },
    home: { registerTile(def) { record.tile = def; return () => {}; }, refreshTiles() {} },
    actions: {
      playTracks(tracks, index) { record.plays.push({ tracks, index }); },
      openQuick(tab) { record.quick.push(tab); },
      openSettings(key) { record.settings.push(key); },
      toast(...args) { record.toasts.push(args); },
      onAuthChange() { return () => {}; },
    },
    platform: {
      enabled(pid) { return typeof platform === 'function' ? platform(pid) : pid === platform; },
      call(pid, api, op, params) { return Promise.resolve(call(pid, api, op, params || {})); },
      onChanged() { return () => {}; },
    },
    onCleanup() {},
    isActive: () => true,
  };
  return { ctx, record };
}

test('简约主题 · 曲目卡：左侧标题与操作栏 + 右侧曲目列表，点歌/播放全部/预览都可用', async () => {
  const dom = installDom();
  try {
    const mockTracks = Array.from({ length: 40 }, (_, index) => ({
      id: `t${index + 1}`, source: 'netease', title: `测试歌曲 ${index + 1}`, artist: `歌手 ${index + 1}`,
      album: '测试专辑', durationMs: 180000 + index * 1000, cover: '', playable: true,
    }));
    const { ctx, record } = makeCtx('zilux2.home.today', (pid) => pid === 'netease' || pid === 'qq', (pid, api, op) => {
      if (api === 'library' && op === 'feed') return { tracks: mockTracks.map((track) => ({ ...track, source: pid })) };
      throw new Error(`unexpected ${pid}/${api}/${op}`);
    });
    const mod = await importEntry('zilux2.home.today');
    await mod.activate(ctx);
    const def = record.tile;
    assert.equal(def.themes.length, 2);
    const view = await def.render(rcFor(def, 'minimal'));
    const root = view.element;

    assert.equal(root.dataset.theme, 'minimal');
    assert.equal(root.dataset.kind, 'tracks');
    assert.equal(root.dataset.variant, 'daily');
    assert.ok(root.classList.contains('zlx-clean'), '简约主题根节点应有 zlx-clean');
    assert.ok(root.classList.contains('zlx-clean-tracks'));
    assert.ok(root.classList.contains('zlx-theme-minimal'));

    // 左侧导航栏在右内容区之前（左侧排布 + 右侧内容）
    const shell = root.querySelector(':scope > .zlx-clean-shell');
    assert.ok(shell, '应有 .zlx-clean-shell 容器');
    assert.equal(shell.children.length, 2);
    assert.ok(shell.children[0].classList.contains('zlx-clean-side'), '左栏是 aside.zlx-clean-side');
    assert.ok(shell.children[1].classList.contains('zlx-clean-main'), '右栏是 .zlx-clean-main');
    assert.equal(shell.children[0].tagName, 'ASIDE');

    const side = shell.children[0];
    assert.equal(side.querySelector('.zlx-clean-title').textContent, '今日推荐');
    assert.match(side.querySelector('.zlx-clean-kicker').textContent, /每日推荐/);
    assert.match(side.querySelector('.zlx-clean-meta').textContent, /首/);
    const mark = side.querySelector('.zlx-clean-mark');
    assert.ok(mark.classList.contains('is-date'), '今日推荐用日历牌 mark（日 / 月）');
    assert.match(mark.querySelector('.zlx-clean-mark-day').textContent, /^\d{1,2}$/);
    assert.match(mark.querySelector('.zlx-clean-mark-month').textContent, /^\d{1,2} 月$/);
    const actionButtons = [...side.querySelectorAll('.zlx-clean-actions .zlx-clean-btn')];
    assert.deepEqual(actionButtons.map((b) => b.querySelector('.zlx-clean-btn-label').textContent), ['播放全部', '刷新内容']);
    assert.ok(actionButtons[0].classList.contains('is-primary'));
    assert.equal(actionButtons[0].querySelector('.zlx-clean-btn-ico').textContent, '▶');

    // 右栏：曲目行为全量可滚动列表（不静默截断），带序号/封面/标题/歌手/来源/时长
    const rows = [...shell.children[1].querySelectorAll('.zlx-clean-row')];
    assert.equal(rows.length, 80, '今日推荐合并两个平台的 40+40 首曲目，全部进入可滚动列表');
    assert.equal(rows[0].querySelector('.zlx-clean-row-name').textContent, '测试歌曲 1');
    assert.equal(rows[0].querySelector('.zlx-clean-row-idx').textContent, '01');
    assert.ok(rows[0].querySelector('.zlx-clean-thumb'), '每行带小封面');
    assert.match(rows[0].querySelector('.zlx-clean-row-src').textContent, /网易云|QQ 音乐/);
    assert.match(rows[0].querySelector('.zlx-clean-row-dur').textContent, /^3:0\d$/);

    rows[1].click();
    assert.equal(record.plays.length, 1);
    assert.equal(record.plays[0].index, 1);
    assert.ok(record.plays[0].tracks.length >= 40, '点击曲目按完整列表的索引播放');
    actionButtons[0].click();
    assert.equal(record.plays[record.plays.length - 1].index, 0, '播放全部从第 0 首开始');

    // 预览：同步返回同一套简约卡片；原版与未知主题维持原逻辑
    const preview = def.preview('minimal');
    assert.ok(preview instanceof dom.window.HTMLElement);
    assert.equal(preview.dataset.theme, 'minimal');
    assert.ok(preview.querySelector('.zlx-clean-shell .zlx-clean-side'));
    const originalPreview = def.preview('original');
    assert.equal(originalPreview.dataset.theme, 'original');
    assert.ok(originalPreview.classList.contains('zlx-orig'));
    const unknownPreview = def.preview('minimal-player');
    assert.equal(unknownPreview.dataset.theme, 'original', '未知/已删除主题回退原版磁贴');

    // 原版主题仍可用（未被破坏）
    const original = await def.render(rcFor(def, 'original'));
    assert.equal(original.element.dataset.theme, 'original');
    assert.ok(original.element.classList.contains('zlx-orig'));
  } finally {
    dom.cleanup();
  }
});

test('简约主题 · 歌单卡：左侧分类导航 + 右侧歌单封面网格，点击歌单走 busy 态并拉取播放', async () => {
  const dom = installDom();
  try {
    const { ctx, record } = makeCtx('zilux2.home.playlists.recommend', () => true, (pid, api, op) => {
      if (op === 'recommendPlaylists') {
        return { playlists: [
          { id: `${pid}-1`, title: `${pid} 精选歌单`, cover: '', count: 12, creator: '编辑' },
          { id: `${pid}-2`, title: `${pid} 晨间歌单`, cover: '', count: 8, creator: '编辑' },
        ] };
      }
      if (op === 'playlist') return { tracks: [{ id: 's1', source: pid, title: '歌单第一首', artist: '歌手', durationMs: 200000 }] };
      throw new Error(`unexpected ${pid}/${api}/${op}`);
    });
    const mod = await importEntry('zilux2.home.playlists.recommend');
    await mod.activate(ctx);
    const def = record.tile;
    const view = await def.render(rcFor(def, 'minimal'));
    const root = view.element;
    assert.equal(root.dataset.theme, 'minimal');
    assert.equal(root.dataset.kind, 'playlists');
    assert.ok(root.classList.contains('zlx-clean-playlists'));

    const side = root.querySelector('.zlx-clean-side');
    const cats = [...side.querySelectorAll('.zlx-clean-cats .zlx-clean-cat')];
    assert.deepEqual(cats.map((c) => c.querySelector('.zlx-clean-cat-text').textContent), ['每日推荐歌单', '多平台精选']);
    assert.ok(cats[0].classList.contains('is-on'), '第一个分类默认选中');
    assert.equal(cats[1].classList.contains('is-on'), false);
    assert.equal(cats[0].tagName, 'SPAN', '分类导航是只读静态标签，不伪装成按钮');
    assert.equal(cats[0].closest('.zlx-clean-cats')?.getAttribute('aria-hidden'), 'true', '静态分类导航对读屏隐藏');
    const actions = [...side.querySelectorAll('.zlx-clean-actions .zlx-clean-btn')];
    assert.deepEqual(actions.map((b) => b.querySelector('.zlx-clean-btn-label').textContent), ['播放第一张', '刷新内容']);

    const tiles = [...root.querySelectorAll('.zlx-clean-grid .zlx-clean-pl')];
    assert.equal(tiles.length, 6, '多平台推荐歌单合并成 6 张');
    assert.equal(tiles[0].querySelector('.zlx-clean-pl-name').textContent, 'netease 精选歌单');
    assert.ok(tiles[0].querySelector('.zlx-clean-pl-cover'), '封面元素存在（无图时用 fallback）');
    assert.ok(tiles[0].querySelector('.zlx-clean-pl-play'), '带悬停播放徽标');
    assert.match(tiles[0].querySelector('.zlx-clean-pl-meta').textContent, /12 首/);
    assert.equal(tiles[0].querySelector('.zlx-clean-pl-badge').textContent, '网易云');

    // 点击歌单：插件用 event.currentTarget 做 busy 态 → 必须是 tile 按钮本身
    tiles[0].click();
    assert.equal(tiles[0].disabled, true, '点击后立即禁用当前歌单按钮');
    assert.ok(tiles[0].classList.contains('is-busy'));
    await flush(10);
    assert.ok(record.plays.length >= 1, '拉取歌单曲目后调用播放');
    assert.equal(record.plays[0].tracks[0].title, '歌单第一首');
    assert.equal(tiles[0].disabled, false, '播放完成后恢复按钮');

    const preview = def.preview('minimal');
    assert.equal(preview.dataset.theme, 'minimal');
    assert.equal(preview.querySelectorAll('.zlx-clean-pl').length, 6);
  } finally {
    dom.cleanup();
  }
});

test('简约主题 · 汽水卡：左侧三种模式导航（可点）+ 右侧场景电台卡，无场景时显示提示', async () => {
  const dom = installDom();
  try {
    const scenes = [
      { id: 's1', title: '场景一', cover: '' },
      { id: 's2', title: '场景二', cover: '' },
    ];
    let withScenes = true;
    const { ctx, record } = makeCtx('zilux2.home.soda', 'soda', (pid, api, op, params) => {
      if (op === 'sodaListen') {
        if (params.radio) return { tracks: [{ id: `r-${params.radio}`, source: 'soda', title: `电台 ${params.radio}`, artist: '汽水', durationMs: 100000 }] };
        return { scenes: withScenes ? scenes : [] };
      }
      if (api === 'library' && op === 'feed') {
        return { tracks: [
          { id: 'd1', source: 'soda', title: '今日推荐第一首', artist: '汽水', durationMs: 120000 },
          { id: 'd2', source: 'soda', title: '今日推荐第二首', artist: '汽水', durationMs: 130000 },
        ] };
      }
      throw new Error(`unexpected ${pid}/${api}/${op}`);
    });
    const mod = await importEntry('zilux2.home.soda');
    await mod.activate(ctx);
    const def = record.tile;
    const view = await def.render(rcFor(def, 'minimal'));
    const root = view.element;
    assert.equal(root.dataset.theme, 'minimal');
    assert.equal(root.dataset.kind, 'soda');
    assert.ok(root.classList.contains('zlx-clean-soda'));

    const modes = [...root.querySelectorAll('.zlx-clean-side .zlx-clean-modes .zlx-clean-mode')];
    assert.deepEqual(modes.map((m) => m.querySelector('.zlx-clean-mode-name').textContent), ['今日推荐', '听歌模式', '无限漫游']);
    assert.ok(modes[0].classList.contains('is-on'));
    assert.ok(modes.every((m) => m.tagName === 'BUTTON'), '汽水模式是真实按钮（左栏导航）');

    const sceneButtons = [...root.querySelectorAll('.zlx-clean-main .zlx-clean-scenes .zlx-clean-scene')];
    assert.deepEqual(sceneButtons.map((s) => s.querySelector('.zlx-clean-scene-name').textContent), ['场景一', '场景二']);
    assert.ok(root.querySelector('.zlx-clean-main .zlx-clean-bodyhead .zlx-clean-btn'), '右栏头部带刷新操作');

    // 点左侧「今日推荐」→ 播放今日歌单；点「听歌模式」→ 电台
    modes[0].click();
    assert.equal(record.plays[record.plays.length - 1].tracks[0].title, '今日推荐第一首');
    modes[1].click();
    assert.equal(modes[1].classList.contains('is-on'), true, '点击的模式高亮为当前项');
    assert.equal(modes[0].classList.contains('is-on'), false);
    await flush(10);
    assert.equal(record.plays[record.plays.length - 1].tracks[0].title, '电台 s1');
    // 点右侧场景卡
    sceneButtons[1].click();
    await flush(10);
    assert.equal(record.plays[record.plays.length - 1].tracks[0].title, '电台 s2');

    // 没有场景时右栏显示提示
    withScenes = false;
    const bare = await def.render(rcFor(def, 'minimal'));
    assert.equal(bare.element.querySelectorAll('.zlx-clean-scene').length, 0);
    assert.match(bare.element.querySelector('.zlx-clean-note').textContent, /暂无场景电台/);
  } finally {
    dom.cleanup();
  }
});

test('简约主题 · 空态：保留左侧栏 + 右侧居中提示与动作按钮；未知/已删主题回退原版空态', async () => {
  const dom = installDom();
  try {
    const { ctx, record } = makeCtx('zilux2.home.liked.netease', 'netease', (_pid, _api, op) => {
      if (op === 'overview') return { sources: [{ source: 'netease', loggedIn: false }] };
      throw new Error(`unexpected ${op}`);
    });
    const mod = await importEntry('zilux2.home.liked.netease');
    await mod.activate(ctx);
    const def = record.tile;
    const view = await def.render(rcFor(def, 'minimal'));
    const root = view.element;
    assert.equal(root.dataset.theme, 'minimal');
    assert.ok(root.classList.contains('zlx-clean'));
    assert.ok(root.classList.contains('zlx-clean-empty'));
    assert.ok(root.classList.contains('zlx-theme-minimal'));
    assert.equal(root.classList.contains('zlx-empty'), false, '简约空态不复用原版 .zlx-empty 类');
    assert.equal(root.classList.contains('zlx-empty-theme'), false, '简约空态不复用原版 .zlx-empty-theme 类');
    const side = root.querySelector('.zlx-clean-side');
    assert.equal(side.querySelector('.zlx-clean-title').textContent, '网易云收藏');
    const main = root.querySelector('.zlx-clean-main');
    assert.ok(main.classList.contains('zlx-clean-main-blank'));
    assert.match(main.querySelector('.zlx-clean-blank-title').textContent, /网易云音乐尚未登录/);
    assert.match(main.querySelector('.zlx-clean-blank-text').textContent, /登录后/);
    const action = main.querySelector('.zlx-clean-blank .zlx-clean-btn');
    assert.ok(action.classList.contains('is-primary'));
    assert.equal(action.querySelector('.zlx-clean-btn-label').textContent, '打开登录');
    action.click();
    assert.deepEqual(record.quick, ['play']);

    // 已删除主题 id（minimal-player）在空态也回退到原版空态，而不是简约
    const fallback = await def.render(rcFor(def, 'minimal-player'));
    assert.equal(fallback.element.dataset.theme, 'original');
    assert.ok(fallback.element.classList.contains('zlx-empty-theme'));
    assert.ok(fallback.element.classList.contains('zlx-theme-original'));
    assert.equal(fallback.element.classList.contains('zlx-clean'), false);
    assert.match(fallback.element.textContent, /网易云音乐尚未登录/);
  } finally {
    dom.cleanup();
  }
});

test('简约主题样式与运行时门禁：左侧栏/右内容网格、容器查询分档、明暗令牌、无旧主题回流', () => {
  const runtime = fs.readFileSync(RUNTIME_PATH, 'utf8');
  const css = fs.readFileSync(CSS_PATH, 'utf8');
  // 运行时：按 model.theme 精确分派；未知 id 回退原版
  assert.ok(runtime.includes("model.theme === 'minimal' ? 'minimal' : 'original'"));
  for (const fn of ['zlxCleanTracks', 'zlxCleanPlaylists', 'zlxCleanSoda', 'zlxCleanEmpty', 'zlxCleanShell', 'zlxCleanTrackRow', 'zlxCleanPlaylistTile', 'zlxCleanScene']) {
    assert.ok(runtime.includes(`function ${fn}(`), `缺少函数 ${fn}`);
  }
  // 样式：左侧导航栏 + 右侧内容的基本构图
  assert.match(css, /\.zlx-clean-shell\s*\{[^}]*display:\s*grid;[^}]*grid-template-columns:/);
  assert.match(css, /\.zlx-clean-side\s*\{[^}]*border-right:\s*1px solid/);
  assert.match(css, /\.zlx-clean-btn\.is-primary\s*\{[^}]*background:\s*var\(--cln-accent\)/);
  assert.match(css, /\.zlx-clean-cat\.is-on::before\s*\{[^}]*background:\s*var\(--cln-accent\)/);
  assert.match(css, /html\[data-theme="light"\] \.zlx-card\.zlx-clean\s*\{/);
  assert.match(css, /--cln-accent:\s*var\(--accent/);
  // 容器查询分档（紧凑高度 / 极矮汽水条 / 窄卡 / 小卡 / 宽且高显示表头）
  for (const query of [
    '@container (max-height: 260px)',
    '@container (max-height: 190px)',
    '@container (max-height: 140px)',
    '@container (max-width: 620px)',
    '@container (max-width: 340px)',
    '@container (min-width: 621px) and (min-height: 261px)',
  ]) {
    assert.ok(css.includes(query), `缺少容器查询 ${query}`);
  }
  // 旧的 19 套主题样式不得回流；也不要用 .zlx-min 前缀（已被删除主题 minimal-player 占用禁用标记）
  assert.equal(css.includes('.zlx-min'), false);
  assert.equal(css.includes('── 02'), false);
  // 长列表不截断：运行时里不应再有 slice 上限
  assert.equal(runtime.includes('.slice(0, 36)'), false);
  assert.equal(runtime.includes('.slice(0, 24)'), false);
});
