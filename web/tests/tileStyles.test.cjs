// Run with: node --test web/tests/tileStyles.test.cjs
// 首页内容插件主题协议：插件自己声明主题并负责主题的 DOM/交互；官方首页内容插件自带「原版磁贴」与「简约」两套主题。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { installDom, createTsLoader, flush } = require('./helpers/pluginTestKit.cjs');

const ROOT = path.resolve(__dirname, '..', '..');
const CSS_PATH = path.join(ROOT, 'web', 'src', 'styles', 'homeTiles.css');
const RUNTIME_PATH = path.join(ROOT, 'web', 'scripts', 'officialHomeThemeRuntime.js');
const PLUGIN_CSS_PATH = path.join(ROOT, 'web', 'scripts', 'officialHomeThemeStyles.css');
const KEPT_THEME_IDS = ['original', 'minimal'];
const REMOVED_THEME_MARKERS = {
  'minimal-player': '.zlx-min',
  'neon-console': '.zlx-neon',
  orbital: '.zlx-orbit',
  'holo-deck': '.zlx-holo',
  jukebox: '.zlx-juke',
  tape: '.zlx-tape',
  editorial: '.zlx-edit',
  ticket: '.zlx-ticket',
  constellation: '.zlx-star',
  kinetic: '.zlx-kinetic',
  dock: '.zlx-dock',
  'retro-os': '.zlx-retro',
  'split-flap': '.zlx-flap',
  'album-stack': '.zlx-stack',
  waveform: '.zlx-wave',
  'poster-wall': '.zlx-poster',
  zen: '.zlx-zen',
  terminal: '.zlx-term',
  aurora: '.zlx-aurora',
};
const REMOVED_THEME_IDS = Object.keys(REMOVED_THEME_MARKERS);

function read(rel) {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}

test('theme registry: plugin owns theme metadata, defaults to original, ignores invalid and duplicate ids', () => {
  const dom = installDom();
  try {
    const registry = createTsLoader().load('web/src/ui/tileRegistry.ts');
    assert.equal(registry.TILE_STYLES, undefined, '不再暴露全局通用样式表');
    assert.equal(registry.TILE_STYLE_IDS, undefined);
    const offA = registry.registerHomeTile('zilux2.test.alpha', 'Alpha', '1.0.0', {
      id: 'alpha', title: '未指定主题', render() { return { element: document.createElement('div') }; },
    });
    const themes = [
      { id: 'original', name: '原版磁贴', hint: 'hint original', chrome: 'bare' },
      { id: 'custom-a', name: '自定义 A', hint: 'hint custom-a', chrome: 'bare' },
      { id: 'custom-b', name: '自定义 B', hint: 'hint custom-b', chrome: 'bare' },
      { id: 'ORIGINAL', name: '重复', hint: '重复', chrome: 'bare' },
      { id: 'bad id!', name: '非法', hint: '非法', chrome: 'bare' },
    ];
    const offB = registry.registerHomeTile('zilux2.test.beta', 'Beta', '1.0.0', {
      id: 'beta', title: '多主题', themes, defaultTheme: 'missing-theme',
      render() { return { element: document.createElement('div') }; },
    });
    const tileA = registry.getHomeTile('zilux2.test.alpha', 'alpha');
    const tileB = registry.getHomeTile('zilux2.test.beta', 'beta');
    assert.equal(tileA.themes.length, 1);
    assert.equal(tileA.defaultTheme, 'original');
    assert.deepEqual([...tileB.themes.map((theme) => theme.id)], ['original', 'custom-a', 'custom-b']);
    assert.equal(tileB.defaultTheme, 'original', 'invalid default falls back to first valid theme');
    assert.ok(tileB.themes.every((theme) => theme.chrome === 'bare' && theme.hint));
    offA(); offB();
  } finally {
    dom.cleanup();
  }
});

test('official content plugins: 14 packages each ship the original theme plus the minimal theme', () => {
  const pluginsDir = path.join(ROOT, 'plugins');
  const dirs = fs.readdirSync(pluginsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name.startsWith('zilux2.home.'))
    .map((entry) => entry.name)
    .sort();
  assert.equal(dirs.length, 14);
  for (const dir of dirs) {
    const manifest = JSON.parse(read(`plugins/${dir}/plugin.json`));
    const entry = read(`plugins/${dir}/entry.js`);
    assert.equal(manifest.version, '2.2.0');
    assert.deepEqual(manifest.contributions.map((item) => item.replace('home.tile.', '')), [manifest.contributions[0].replace('home.tile.', '')]);
    const themeDefs = entry.match(/\{ id: '[^']+', name: '[^']+', hint: '[^']+', chrome: 'bare' \}/g) || [];
    assert.equal(themeDefs.length, 2, `${dir} 应自带两套主题（原版磁贴 + 简约）`);
    assert.ok(entry.includes("id: 'original', name: '原版磁贴'"), `${dir} 必须保留原版磁贴主题`);
    assert.ok(entry.includes("id: 'minimal', name: '简约'"), `${dir} 必须提供简约主题`);
    for (const id of KEPT_THEME_IDS) assert.ok(entry.includes(`id: '${id}'`), `${dir} 缺少主题 ${id}`);
    for (const id of REMOVED_THEME_IDS) {
      assert.equal(entry.includes(`id: '${id}'`), false, `${dir} 不应再含已删除主题 ${id}`);
      assert.equal(entry.includes(`zlx-theme-${id}`), false, `${dir} 不应再含已删除主题类 zlx-theme-${id}`);
    }
    assert.ok(entry.includes('const THEME_CSS = "') || entry.includes('const THEME_CSS = '));
    assert.ok(entry.includes('.zlx-orig'));
    assert.ok(entry.includes('.zlx-clean'), `${dir} 应包含简约主题的 .zlx-clean 样式`);
    for (const [id, marker] of Object.entries(REMOVED_THEME_MARKERS)) {
      assert.equal(entry.includes(marker), false, `${dir} 不应再含已删除主题 ${id} 的样式 ${marker}`);
    }
    assert.equal(entry.includes('defaultStyle'), false);
    assert.equal(entry.includes('styles: ['), false);
  }
  const hostCss = fs.readFileSync(CSS_PATH, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(hostCss, /data-tile-style/);
  for (const id of ['neon-console', 'orbital', 'holo-deck', 'jukebox', 'cinema', 'poster-wall']) {
    assert.equal(hostCss.includes(id), false, `宿主 CSS 不应再包含主题 ${id} 的实现`);
  }
  // 生成主题样式的源文件与运行时：原版磁贴 + 简约，旧 19 套主题的 id/marker 不得回流
  const pluginCss = fs.readFileSync(PLUGIN_CSS_PATH, 'utf8');
  const runtime = fs.readFileSync(RUNTIME_PATH, 'utf8');
  assert.ok(pluginCss.includes('.zlx-orig'));
  assert.ok(pluginCss.includes('.zlx-clean'));
  assert.ok(runtime.includes("id: 'original', name: '原版磁贴'"));
  assert.ok(runtime.includes("id: 'minimal', name: '简约'"));
  for (const [id, marker] of Object.entries(REMOVED_THEME_MARKERS)) {
    assert.equal(pluginCss.includes(marker), false, `主题样式源不应再含 ${marker}`);
    assert.equal(runtime.includes(`id: '${id}'`), false, `主题运行时不应再含 ${id}`);
  }
  assert.equal(pluginCss.includes('── 02'), false, '已删除的旧 19 套主题样式（── 02…）不应回流');
});

test('official plugin runtime: the original theme renders the original structure and play interactions', async () => {
  const dom = installDom();
  try {
    const entryPath = path.join(ROOT, 'plugins', 'zilux2.home.today', 'entry.js');
    const mod = await import(`${pathToFileURL(entryPath).href}?v=${Date.now()}`);
    const plays = [];
    const cleanups = [];
    let tileDefinition = null;
    const mockTracks = Array.from({ length: 9 }, (_, index) => ({
      id: `t${index + 1}`, source: 'netease', title: `测试歌曲 ${index + 1}`, artist: `歌手 ${index + 1}`,
      album: '测试专辑', durationMs: 180000 + index * 1000, cover: '', playable: true,
    }));
    const ctx = {
      plugin: { id: 'zilux2.home.today' },
      home: { registerTile(def) { tileDefinition = def; return () => {}; }, refreshTiles() {} },
      actions: {
        playTracks(tracks, index) { plays.push({ tracks, index }); },
        openQuick() {}, openSettings() {}, toast() {},
        onAuthChange() { return () => {}; },
      },
      platform: {
        enabled(id) { return id === 'netease' || id === 'qq'; },
        call(platform, api, op, params) {
          if (api === 'library' && op === 'feed') return Promise.resolve({ tracks: mockTracks.map((track) => ({ ...track, source: platform })) });
          return Promise.reject(new Error(`unexpected ${platform}/${api}/${op} ${JSON.stringify(params)}`));
        },
        onChanged() { return () => {}; },
      },
      onCleanup(fn) { cleanups.push(fn); },
      isActive: () => true,
    };
    await mod.activate(ctx);
    assert.ok(tileDefinition);
    assert.equal(tileDefinition.themes.length, 2, '官方首页内容插件自带原版磁贴与简约两套主题');
    assert.equal(tileDefinition.defaultTheme, 'original');
    assert.equal(tileDefinition.autoLayout, true);
    assert.equal(tileDefinition.themes[0].id, 'original');
    assert.equal(tileDefinition.themes[0].name, '原版磁贴');
    assert.equal(tileDefinition.themes[1].id, 'minimal');
    assert.equal(tileDefinition.themes[1].name, '简约');
    const style = document.head.querySelector('style[data-zlx-home-theme="zilux2.home.today"]');
    assert.ok(style, '插件应注入自己的主题样式');
    assert.ok(style.textContent.includes('.zlx-orig'), '主题样式应包含原版磁贴');
    assert.ok(style.textContent.includes('.zlx-clean'), '主题样式应包含简约主题');
    for (const marker of Object.values(REMOVED_THEME_MARKERS)) {
      assert.equal(style.textContent.includes(marker), false, `主题样式不应再含 ${marker}`);
    }

    const ctxFor = (theme) => ({
      tile: {
        id: tileDefinition.id, key: 'zilux2.home.today::today', pluginId: 'zilux2.home.today',
        pluginName: '今日推荐', title: tileDefinition.title, theme,
      },
      size: { w: 6, h: 2 }, getSetting: (_key, fallback) => fallback, setSetting() {},
      refresh() {}, toast() {}, openSettings() {},
    });
    const view = await tileDefinition.render(ctxFor('original'));
    assert.ok(view.element instanceof dom.window.HTMLElement);
    assert.equal(view.element.dataset.theme, 'original');
    assert.ok(view.element.classList.contains('zlx-orig'));
    assert.match(view.element.textContent, /今日推荐/);
    assert.match(view.element.textContent, /18 首/);

    const preview = tileDefinition.preview('original');
    assert.ok(preview instanceof dom.window.HTMLElement, '应能同步生成原版主题预览');
    assert.equal(preview.dataset.theme, 'original');
    assert.match(preview.textContent, /今日推荐|测试歌曲|夜航星|星海漫游/);

    // 已删除/未知的主题 id 一律回退到原版磁贴
    const fallbackView = await tileDefinition.render(ctxFor('minimal-player'));
    assert.equal(fallbackView.element.dataset.theme, 'original');
    assert.ok(fallbackView.element.classList.contains('zlx-orig'));
    const fallbackPreview = tileDefinition.preview('aurora');
    assert.equal(fallbackPreview.dataset.theme, 'original');

    // 原版主题的播放全部按钮应接到插件 actions.playTracks，而不是宿主通用样式层。
    const original = await tileDefinition.render(ctxFor('original'));
    const playAll = [...original.element.querySelectorAll('button')].find((button) => button.textContent.includes('播放全部'));
    assert.ok(playAll);
    playAll.click();
    assert.ok(plays.length >= 1);
    assert.equal(plays[plays.length - 1].index, 0);
    assert.ok(plays[plays.length - 1].tracks.length >= 1);

    for (const fn of cleanups) fn();
    assert.equal(document.head.querySelector('style[data-zlx-home-theme="zilux2.home.today"]'), null);
  } finally {
    dom.cleanup();
  }
});

test('playlist plugins use the original theme with playlist-specific content and click-to-play', async () => {
  const dom = installDom();
  try {
    const entryPath = path.join(ROOT, 'plugins', 'zilux2.home.playlists.recommend', 'entry.js');
    const mod = await import(`${pathToFileURL(entryPath).href}?v=${Date.now()}`);
    let def = null;
    const plays = [];
    const ctx = {
      plugin: { id: 'zilux2.home.playlists.recommend' },
      home: { registerTile(value) { def = value; return () => {}; }, refreshTiles() {} },
      actions: { playTracks(tracks, index) { plays.push({ tracks, index }); }, openQuick() {}, openSettings() {}, toast() {}, onAuthChange() { return () => {}; } },
      platform: {
        enabled() { return true; },
        call(platform, api, op, params) {
          if (op === 'recommendPlaylists') return Promise.resolve({ playlists: [
            { id: `${platform}-1`, title: `${platform} 精选歌单`, cover: '', count: 12, creator: '编辑' },
            { id: `${platform}-2`, title: `${platform} 晨间歌单`, cover: '', count: 8, creator: '编辑' },
          ] });
          if (op === 'playlist') return Promise.resolve({ tracks: [{ id: 's1', source: platform, title: '歌单第一首', artist: '歌手', durationMs: 200000 }] });
          return Promise.reject(new Error(`unexpected ${params && JSON.stringify(params)}`));
        },
        onChanged() { return () => {}; },
      },
      onCleanup() {}, isActive: () => true,
    };
    await mod.activate(ctx);
    assert.ok(def);
    assert.equal(def.themes.length, 2);
    assert.equal(def.themes[0].id, 'original');
    assert.equal(def.themes[1].id, 'minimal');
    const view = await def.render({
      tile: { id: def.id, key: 'zilux2.home.playlists.recommend::playlistGroup:recommend', pluginId: 'zilux2.home.playlists.recommend', pluginName: '每日推荐歌单', title: def.title, theme: 'original' },
      size: { w: 12, h: 4 }, getSetting: (_key, fallback) => fallback, setSetting() {}, refresh() {}, toast() {}, openSettings() {},
    });
    document.body.append(view.element);
    assert.equal(view.element.dataset.kind, 'playlists');
    assert.ok(view.element.classList.contains('zlx-orig-playlists'));
    assert.match(view.element.textContent, /精选歌单/);
    const playlistButton = view.element.querySelector('.zlx-orig-tile');
    assert.ok(playlistButton);
    playlistButton.click();
    await flush(10);
    assert.ok(plays.length >= 1, '点击歌单后拉取曲目并调用播放');
    assert.equal(plays[0].tracks[0].title, '歌单第一首');
  } finally {
    dom.cleanup();
  }
});
