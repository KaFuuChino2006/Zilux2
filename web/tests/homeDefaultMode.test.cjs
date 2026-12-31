// Run with: node --test web/tests/homeDefaultMode.test.cjs
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..', '..');
const APP = fs.readFileSync(path.join(ROOT, 'web', 'src', 'ui', 'app.ts'), 'utf8');
const CSS = fs.readFileSync(path.join(ROOT, 'web', 'src', 'styles', 'homeTiles.css'), 'utf8');
const HOME = fs.readFileSync(path.join(ROOT, 'web', 'src', 'ui', 'home.ts'), 'utf8');

test('首页始终是 GitHub 原版经典首页；点排版只在原版 DOM 上叠加就地编辑器，不重建页面', () => {
  assert.doesNotMatch(APP, /new TileBoard\(|tileBoard/);
  assert.doesNotMatch(APP, /pluginTileBoard|homeBoardMode|zilux2\.home\.(?:board|mode)\.v\d+/);
  assert.doesNotMatch(APP, /mode:\s*'native'/);
  assert.equal(APP.match(/new HomeView\(/g)?.length, 1);
  assert.match(APP, /this\.classicHome = new HomeView\(homeCallbacks\);/);
  assert.match(APP, /this\.homeHost\.append\(this\.classicHome\.root\);/);
  assert.doesNotMatch(APP, /this\.homeHost\.append\(this\.tileBoard\.root\)/);
  assert.match(APP, /this\.homeEditor = new ClassicHomeEditor\(\{\s*page: this\.classicHome\.root,/);
  assert.match(APP, /layoutFab\.querySelector\('button'\)\?\.addEventListener\('click', \(\) => this\.homeEditor\?\.enter\(\)\);/);
  assert.match(APP, /this\.classicHome\?\.update\(data\);\s*this\.homeEditor\?\.sync\(\);/);
  const EDITOR = fs.readFileSync(path.join(ROOT, 'web', 'src', 'ui', 'classicHomeEditor.ts'), 'utf8');
  assert.match(EDITOR, /export class ClassicHomeEditor/);
  assert.match(EDITOR, /进入排版：原版 DOM 保持不动，只显示悬浮工具栏和选中框/);
  assert.match(EDITOR, /slot\.classList\.add\('home-theme-slot', 'is-themed-slot'\);/);
});

test('旧版 19 套全局通用样式和配色皮肤入口已彻底删除', () => {
  const REGISTRY = fs.readFileSync(path.join(ROOT, 'web', 'src', 'ui', 'tileRegistry.ts'), 'utf8');
  const oldIds = [
    'poster', 'vinyl', 'cassette', 'magazine', 'newspaper', 'dashboard', 'sidebar', 'ticket', 'sticky',
    'terminal', 'crt', 'agenda', 'dock', 'mosaic', 'stack', 'binder', 'radio', 'bubble', 'capsule',
    'aurora', 'neon', 'paper', 'minimal', 'obsidian', 'sunset', 'ocean', 'sakura', 'forest', 'retro',
  ];
  assert.doesNotMatch(REGISTRY, /TILE_STYLES|TILE_STYLE_IDS|TileStyleId|tileStylePreset/);
  assert.match(REGISTRY, /DEFAULT_TILE_THEME_ID = 'original'/);
  assert.match(REGISTRY, /export interface HomeTileTheme/);
  assert.doesNotMatch(CSS, /data-tile-style/);
  // 退役的第二套首页实现（TileBoard 磁贴板 + HomeView 的 tiled/原生磁贴分支）已删除，只剩「原版首页 + 就地编辑器」一套。
  assert.equal(fs.existsSync(path.join(ROOT, 'web', 'src', 'ui', 'homeTiles.ts')), false, 'TileBoard 磁贴板（homeTiles.ts）已删除');
  assert.doesNotMatch(HOME, /registerNativeHomeTile|nativeHomeTileSpecs|this\.tiled|onNativeTilesChanged/, 'HomeView 不再有磁贴板分支');
  assert.match(HOME, /constructor\(callbacks: HomeCallbacks\) \{/, 'HomeView 只构造原版首页');
  for (const id of oldIds) {
    assert.equal(CSS.includes(`"${id}"`) && CSS.includes('data-tile-style'), false, `旧全局样式 ${id} 不应残留`);
  }
  assert.match(CSS, /\.tile\.is-bare-theme:not\(\.is-editing\) > \.tile-head\s*\{\s*display:\s*none;/);
  assert.match(CSS, /\.tile\.is-bare-theme > \.tile-body\s*\{\s*padding:\s*0;/);
});

test('官方首页是 14 个独立内容插件，每个插件自带原版磁贴与简约主题', () => {
  const pluginsDir = path.join(ROOT, 'plugins');
  const homeDirs = fs.readdirSync(pluginsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name.startsWith('zilux2.home.'))
    .map((entry) => entry.name)
    .sort();
  assert.equal(homeDirs.length, 14);
  for (const dir of homeDirs) {
    const manifest = JSON.parse(fs.readFileSync(path.join(pluginsDir, dir, 'plugin.json'), 'utf8'));
    const entry = fs.readFileSync(path.join(pluginsDir, dir, 'entry.js'), 'utf8');
    assert.equal(manifest.version, '2.2.0');
    assert.match(entry, /const HOME_THEMES = \[/);
    assert.match(entry, /themes: HOME_THEMES/);
    assert.match(entry, /id: 'original', name: '原版磁贴'/);
    assert.match(entry, /id: 'minimal', name: '简约'/);
    assert.doesNotMatch(entry, /minimal-player|极简播放器|霓虹控制台|全息甲板|极光玻璃/);
    assert.match(entry, /defaultTheme: 'original'/);
    assert.match(entry, /autoLayout: true/);
    assert.doesNotMatch(entry, /defaultStyle\s*:|styles\s*:\s*\[|ctx\.home\.styles/);
  }
});
