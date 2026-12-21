// Run with: node --test web/tests/searchLayout.test.cjs
// 「搜索升级」整窗搜索层 + 层内滚动区的几何与样式契约（纯函数，不依赖 DOM/浏览器）。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

const SRC_DIR = path.resolve(__dirname, '../src');
const GEOMETRY_FILE = path.join(SRC_DIR, 'search/layerGeometry.ts');
const PAGE_FILE = path.join(SRC_DIR, 'ui/searchPage.ts');
const STYLE_FILE = path.join(SRC_DIR, 'styles/searchExperience.css');
const RESPONSIVE_FILE = path.join(SRC_DIR, 'styles/responsive-layout.css');

function loadGeometry() {
  const source = fs.readFileSync(GEOMETRY_FILE, 'utf8');
  const js = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const module = { exports: {} };
  const unexpected = [];
  new Function('exports', 'module', 'require', js)(module.exports, module, (id) => {
    unexpected.push(id);
    return {};
  });
  assert.deepEqual(unexpected, [], 'layerGeometry 必须是纯函数模块，不应有运行时依赖');
  return module.exports;
}

const G = loadGeometry();

test('computeSearchLayerBounds：搜索层自身铺满整窗，上下让位只作用于层内滚动内容', () => {
  const bounds = G.computeSearchLayerBounds({ width: 1416, height: 868 }, { bottom: 84 }, { top: 808 });
  assert.deepEqual(bounds, {
    left: 0,
    width: 1416,
    top: 0,
    height: 868,
    bottomInset: 0,
    contentTop: 84,
    contentBottom: 60,
  });
});

test('computeSearchLayerBounds：四边都贴窗口边（整窗背景由搜索层自己绘制）', () => {
  for (const width of [900, 1200, 1416, 1500, 1600, 1920]) {
    const bounds = G.computeSearchLayerBounds({ width, height: 960 }, { bottom: 84 }, { top: 900 });
    assert.equal(bounds.left, 0);
    assert.equal(bounds.width, width);
    assert.ok(bounds.left + bounds.width === width, '层右沿应等于窗口右沿');
    assert.equal(bounds.top, 0);
    assert.equal(bounds.height, 960);
    assert.equal(bounds.top + bounds.height, 960, '层下沿应等于窗口下沿');
  }
});

test('computeSearchLayerBounds：层内滚动内容在播放条上沿结束，底部让位量随播放条位置变化', () => {
  for (const playerTop of [720, 808, 868, 900, 960]) {
    const bounds = G.computeSearchLayerBounds({ width: 1500, height: 940 }, { bottom: 84 }, { top: playerTop });
    assert.equal(bounds.contentTop, 84);
    assert.equal(bounds.contentBottom, Math.max(0, 940 - Math.min(playerTop, 940)));
    assert.ok(bounds.contentTop + bounds.contentBottom <= 940, '上下让位之和不超过窗口高度');
    assert.equal(bounds.height, 940, '层自身始终整窗高，不被让位量裁短');
  }
});

test('computeSearchLayerBounds：让位取整方向安全（顶栏向上取整、播放条向下取整）', () => {
  const bounds = G.computeSearchLayerBounds({ width: 1416.9, height: 868.8 }, { bottom: 84.2 }, { top: 808.9 });
  assert.equal(bounds.width, 1416);
  assert.equal(bounds.height, 868);
  assert.equal(bounds.contentTop, 85, '顶栏下沿应 ceil，内容不钻到顶栏下面');
  assert.equal(bounds.contentBottom, 60, '播放条上沿应 floor（868 - 808）');
});

test('computeSearchLayerBounds：上下让位冲突时不产生负高度', () => {
  const tight = G.computeSearchLayerBounds({ width: 800, height: 600 }, { bottom: 84 }, { top: 84 });
  assert.equal(tight.contentTop, 84);
  assert.equal(tight.contentBottom, 516);
  assert.equal(tight.height, 600);
  const overlap = G.computeSearchLayerBounds({ width: 800, height: 600 }, { bottom: 110 }, { top: 90 });
  assert.equal(overlap.contentTop, 110);
  assert.equal(overlap.contentBottom, 490, '播放条上沿被顶栏下沿顶住，让位量不为负');
  assert.ok(overlap.contentBottom >= 0);
});

test('computeSearchLayerBounds：异常/缺失测量值安全降级，不产生 NaN/负尺寸', () => {
  const fallback = G.computeSearchLayerBounds(
    { width: Number.NaN, height: 800 },
    { bottom: Number.NaN },
    { top: Number.NaN },
  );
  assert.deepEqual(fallback, {
    left: 0,
    width: 0,
    top: 0,
    height: 800,
    bottomInset: 0,
    contentTop: 0,
    contentBottom: 60,
  });
  const clamped = G.computeSearchLayerBounds({ width: -10, height: 700 }, { bottom: 900 }, { top: 650 });
  assert.ok(clamped.width >= 0 && clamped.height >= 0 && clamped.contentBottom >= 0);
  assert.equal(clamped.width, 0);
  assert.equal(clamped.height, 700);
  assert.equal(clamped.contentTop, 700);
  assert.equal(clamped.contentBottom, 0);
});

test('searchLayerGeometryStyle：行内样式把层铺满整窗，CSS 变量只提供上下让位量', () => {
  const bounds = { left: 0, width: 1500, top: 0, height: 960, bottomInset: 0, contentTop: 84, contentBottom: 60 };
  assert.deepEqual(G.searchLayerGeometryStyle(bounds), {
    left: '0px',
    top: '0px',
    width: '1500px',
    height: '960px',
    bottom: 'auto',
    '--zs-layer-top': '84px',
    '--zs-layer-bottom': '60px',
  });
});

test('布局契约：搜索层自己从顶铺到底，滚动与让位都在搜索层内部完成，不动层外元素', () => {
  const css = fs.readFileSync(STYLE_FILE, 'utf8');
  const layerBlock = css.match(/\.zs-layer\s*\{([^}]*)\}/);
  assert.ok(layerBlock, '应存在 .zs-layer 规则');
  const body = layerBlock[1];
  assert.match(body, /position\s*:\s*absolute/);
  assert.match(body, /left\s*:\s*0/);
  assert.match(body, /right\s*:\s*0/);
  assert.match(body, /top\s*:\s*0/);
  assert.match(body, /bottom\s*:\s*0/);
  assert.match(body, /overflow-y\s*:\s*hidden/);
  assert.match(css, /\.zs-main\s*\{[^}]*overflow-y\s*:\s*auto/);
  assert.match(css, /\.zs-detail\s*\{[^}]*overflow-y\s*:\s*auto/);
  assert.match(css, /\.zs-main\s*\{[^}]*padding:[^;]*var\(--zs-layer-top/);
  assert.match(css, /\.zs-detail\s*\{[^}]*padding:[^;]*var\(--zs-layer-top/);
  assert.match(css, /\.app\.is-search-layer-open\s*>\s*\.main\s*\{[^}]*visibility\s*:\s*hidden/);
  assert.match(css, /\.app\.is-search-layer-open[^{]*\.rail[^{]*\{[^}]*display\s*:\s*none\s*!important/);
  // 顶栏搜索速览（is-search-open）只弹历史浮层，绝不能隐藏主内容或导航条。
  assert.doesNotMatch(css, /\.app\.is-search-open\s*>\s*\.main\b/);
  assert.doesNotMatch(css, /\.app\.is-search-open[^{]*\.(?:main|rail)\b[^{]*\{/);
  // 顶栏搜索速览时导航条必须淡出让位（它的 z-index 110 高于顶栏 85，留在场上会盖住浮层）；
  // 这里只让位导航条，主内容仍然保持可见。
  const responsiveCss = fs.readFileSync(RESPONSIVE_FILE, 'utf8');
  assert.match(responsiveCss, /\.app\.is-search-open\s*>\s*\.rail\.nav-dock,\s*\.app\.is-search-open\s*>\s*\.rail\.nav-dock\.is-pinned\s*\{[^}]*opacity\s*:\s*0\s*!important[^}]*visibility\s*:\s*hidden/);
  // 不在 app / 顶栏 / 播放条上叠色块或改配色（上一版 ::after 铺底方案已废弃）。
  assert.doesNotMatch(css, /\.app\.is-search-layer-open::after/);
  assert.doesNotMatch(css, /\.app\.is-search-layer-open\s*\{/);
  assert.doesNotMatch(css, /\.app\.is-search-layer-open[^{]*\.(?:topbar|playerbar)\b[^{]*\{/);
  assert.doesNotMatch(css, /box-shadow\s*:\s*0\s+0\s+0\s+100vmax/);
});

test('壳层契约：只 inert 主区域，不 inert 整个 .app；层只挂到 .app 且无重复搜索框/关闭按钮', () => {
  const page = fs.readFileSync(PAGE_FILE, 'utf8');
  assert.match(page, /document\.querySelector<HTMLElement>\(['"]\.app['"]\)/);
  assert.match(page, /\(app \?\? document\.body\)\.append\(layer\)/);
  assert.doesNotMatch(page, /\bapp\.inert\s*=\s*open/, '不得把整个 .app 设为 inert');
  assert.doesNotMatch(page, /\bapp\.setAttribute\(['"]inert['"]/);
  assert.doesNotMatch(page, /\bapp\.toggleAttribute\(['"]inert['"]/);
  assert.match(page, /main\.inert\s*=\s*open/, '只允许主内容区随搜索层 inert');
  // 层内不再出现第二套搜索框、独立页头或右侧关闭按钮。
  assert.doesNotMatch(page, /zs-searchbox|zs-search-input|zs-search-submit|zs-detail-bar|zs-icon-btn/);
  assert.match(page, /detailBackButton\(\): HTMLButtonElement/);
  assert.match(page, /zs-detail-title-row/);
  assert.match(page, /zs-detail-back/);
});
