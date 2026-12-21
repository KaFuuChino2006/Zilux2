'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

const ROOT = path.resolve(__dirname, '..');
const read = (...parts) => fs.readFileSync(path.join(ROOT, ...parts), 'utf8');

function loadTs(rel, globals = {}) {
  const file = path.join(ROOT, rel);
  const exports = {};
  const context = { exports, console, queueMicrotask, ...globals };
  vm.runInNewContext(
    ts.transpileModule(fs.readFileSync(file, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText,
    context,
    { filename: file },
  );
  return exports;
}

const local = loadTs('src/ui/localViewMotion.ts');

test('本地歌曲 / 歌手目标都纳入歌曲墙的逐块运动选择器', () => {
  assert.match(local.LOCAL_WALL_ITEMS, /\.artist-card/);
  assert.match(local.LOCAL_WALL_ITEMS, /\.artist-hero/);
  const app = read('src', 'ui', 'app.ts');
  const wallItems = app.match(/const WALL_ITEMS =([\s\S]*?);/);
  assert.ok(wallItems, 'WALL_ITEMS 常量要能找到');
  assert.match(wallItems[1], /LOCAL_WALL_ITEMS/);
  assert.doesNotMatch(app, /artist-grid\$\{skipEnter \? '' : ' is-reveal'\}/);
  const css = read('src', 'styles', 'app.css');
  assert.doesNotMatch(css, /\.artist-grid\.is-reveal\s*\{/);
  assert.doesNotMatch(css, /animation:\s*wall-reveal\b/, '不再引用不存在的 wall-reveal 关键帧');
});

test('只有切换到另一个子视图才记住滚动位置', () => {
  assert.equal(local.shouldKeepLocalScroll('songs', 'artists'), true);
  assert.equal(local.shouldKeepLocalScroll('artists', 'songs'), true);
  assert.equal(local.shouldKeepLocalScroll('songs', 'songs'), false);
  assert.equal(local.shouldKeepLocalScroll('artists', 'artists'), false);
});

test('滚动位置在新一屏挂完的微任务里恢复，且只写一次', async () => {
  const host = { scrollTop: 0 };
  let writes = 0;
  Object.defineProperty(host, 'scrollTop', {
    get: () => host._top ?? 0,
    set: (value) => { writes += 1; host._top = value; },
  });
  local.restoreLocalWallScroll(host, 184.5, { token: 7, currentToken: () => 7, isVisible: () => true });
  assert.equal(host.scrollTop, 0, '调用当下还没写，等 DOM 挂完');
  await Promise.resolve();
  assert.equal(host.scrollTop, 184.5);
  assert.equal(writes, 1);
});

function makeFrameQueue() {
  const frames = [];
  return {
    frames,
    requestAnimationFrame: (callback) => {
      frames.push(callback);
      return frames.length;
    },
    step() {
      const callback = frames.shift();
      assert.ok(callback, '应还有待执行的一帧');
      callback(0);
    },
  };
}

test('分帧补海报时等到列表够高再恢复目标，达到目标就停', async () => {
  const queue = makeFrameQueue();
  const progressive = loadTs('src/ui/localViewMotion.ts', { requestAnimationFrame: queue.requestAnimationFrame });
  const style = { scrollBehavior: 'smooth' };
  let maxTop = 74;
  let pending = true;
  let writes = 0;
  let top = 0;
  const host = {
    style,
    get scrollTop() { return top; },
    set scrollTop(value) { writes += 1; top = Math.max(0, Math.min(value, maxTop)); },
  };
  progressive.restoreLocalWallScroll(host, 600, {
    token: 9,
    currentToken: () => 9,
    isVisible: () => true,
    isPending: () => pending,
  });
  await Promise.resolve();
  assert.equal(writes, 0, '排帧前先等本次铺场的同步批次都登记完');
  assert.equal(queue.frames.length, 1);
  assert.equal(style.scrollBehavior, 'smooth');

  queue.step();
  assert.equal(writes, 1, '首批 24 张时总高度只够滚到 74，浏览器会夹住');
  assert.equal(top, 74);
  assert.equal(style.scrollBehavior, 'smooth', '临时关掉平滑滚动后必须还原');
  assert.equal(queue.frames.length, 1, '列表还在补批次，下一帧继续恢复');

  maxTop = 836;
  queue.step();
  assert.equal(writes, 2);
  assert.equal(top, 600, '第二批挂上后立即落回目标位置');
  assert.equal(queue.frames.length, 0, '已达目标，不再追帧');
  assert.equal(style.scrollBehavior, 'smooth');
  pending = false;
});

test('检查帧开始时列表已够高，就一步直接落到目标不经过临时夹取', async () => {
  const queue = makeFrameQueue();
  const progressive = loadTs('src/ui/localViewMotion.ts', { requestAnimationFrame: queue.requestAnimationFrame });
  const style = { scrollBehavior: 'smooth' };
  let writes = 0;
  let top = 0;
  const host = {
    style,
    get scrollTop() { return top; },
    set scrollTop(value) { writes += 1; top = Math.min(value, 836); },
  };
  progressive.restoreLocalWallScroll(host, 600, {
    token: 4,
    currentToken: () => 4,
    isVisible: () => true,
    isPending: () => true,
  });
  await Promise.resolve();
  assert.equal(writes, 0);
  assert.equal(queue.frames.length, 1);
  queue.step();
  assert.equal(writes, 1);
  assert.equal(top, 600);
  assert.equal(queue.frames.length, 0);
  assert.equal(style.scrollBehavior, 'smooth');
});

test('目标高于最终可滚范围时，在批次结束后停止重试', async () => {
  const queue = makeFrameQueue();
  const progressive = loadTs('src/ui/localViewMotion.ts', { requestAnimationFrame: queue.requestAnimationFrame });
  const style = { scrollBehavior: 'smooth' };
  let pending = true;
  let writes = 0;
  let top = 0;
  const host = {
    style,
    get scrollTop() { return top; },
    set scrollTop(value) { writes += 1; top = Math.min(value, 74); },
  };
  progressive.restoreLocalWallScroll(host, 600, {
    token: 3,
    currentToken: () => 3,
    isVisible: () => true,
    isPending: () => pending,
  });
  await Promise.resolve();
  queue.step();
  assert.equal(writes, 1);
  assert.equal(queue.frames.length, 1);
  pending = false;
  queue.step();
  assert.equal(writes, 2);
  assert.equal(top, 74);
  assert.equal(queue.frames.length, 0, '批次已结束，不再无限追帧');
  assert.equal(style.scrollBehavior, 'smooth');
});

test('等待补海报期间 token 过期或离开墙面就停止', async () => {
  const queue = makeFrameQueue();
  const progressive = loadTs('src/ui/localViewMotion.ts', { requestAnimationFrame: queue.requestAnimationFrame });
  const style = { scrollBehavior: 'smooth' };
  let writes = 0;
  let top = 0;
  let token = 5;
  let visible = true;
  const host = {
    style,
    get scrollTop() { return top; },
    set scrollTop(value) { writes += 1; top = Math.min(value, 74); },
  };
  progressive.restoreLocalWallScroll(host, 600, {
    token: 5,
    currentToken: () => token,
    isVisible: () => visible,
    isPending: () => true,
  });
  await Promise.resolve();
  queue.step();
  assert.equal(writes, 1);
  assert.equal(queue.frames.length, 1);
  token = 6;
  queue.step();
  assert.equal(writes, 1, '过期铺场不能再写滚动位置');
  assert.equal(queue.frames.length, 0);
  assert.equal(style.scrollBehavior, 'smooth');

  token = 5;
  visible = false;
  progressive.restoreLocalWallScroll(host, 500, {
    token: 5,
    currentToken: () => token,
    isVisible: () => visible,
    isPending: () => true,
  });
  await Promise.resolve();
  assert.equal(queue.frames.length, 0);
  assert.equal(writes, 1, '已离开墙面不能再写滚动位置');
});

test('过期 token、已离开墙面与无效位置不写 scrollTop', async () => {
  for (const guards of [
    { token: 7, currentToken: () => 8, isVisible: () => true },
    { token: 7, currentToken: () => 7, isVisible: () => false },
  ]) {
    let writes = 0;
    const host = { set scrollTop(value) { writes += 1; void value; } };
    local.restoreLocalWallScroll(host, 120, guards);
    await Promise.resolve();
    assert.equal(writes, 0);
  }
  for (const bad of [0, -10, Number.NaN, Number.POSITIVE_INFINITY]) {
    let writes = 0;
    const host = { set scrollTop(value) { writes += 1; void value; } };
    local.restoreLocalWallScroll(host, bad, { token: 1, currentToken: () => 1, isVisible: () => true });
    await Promise.resolve();
    assert.equal(writes, 0, `位置 ${bad} 不应回写`);
  }
});

test('歌曲 / 歌手切换走完整墙面换场并保留滚动', () => {
  const app = read('src', 'ui', 'app.ts');
  assert.match(app, /private renderWall\(skipEnter = false, showStage = true, keepScroll = false\): void/);
  assert.match(app, /const localPlan = keepScroll && sameLayer \? this\.localSwitchPlan : null;/);
  assert.match(app, /if \(!keepScroll\) forgetLocalWallScroll\(this\.wallHost\);/);
  assert.match(app, /const restoreTop = keepScroll && sameLayer \? localPlan\?\.scrollTop \?\? 0 : null;/);
  assert.match(app, /const paintedMode = this\.localMode;/);
  assert.match(app, /rememberLocalWallScroll\(this\.wallHost, paintedMode, this\.wallHost\.scrollTop\);/);
  assert.match(app, /const keepScroll = shouldKeepLocalScroll\(paintedMode, id\);/);
  assert.match(app, /const segOrigin = captureLocalThumbOrigin\(modes\);/);
  assert.match(app, /this\.localSwitchPlan = \{\s*mode: id,\s*scrollTop: readLocalWallScroll\(this\.wallHost, id\),\s*segOrigin,\s*\};/);
  assert.match(app, /this\.renderWall\(false, true, keepScroll\);/);
  assert.match(app, /localSegOrigin: LocalSwitchPlan\['segOrigin'\] = null/);
  assert.match(app, /if \(localSegOrigin\) encodeLocalThumbOrigin\(modes, localSegOrigin\);/);
  assert.match(app, /this\.wallMotion\(\)\.finishNow\(\);/);
  assert.match(app, /restoreLocalWallScroll\(this\.wallHost, restoreScrollTop, \{[\s\S]*?token: paintToken[\s\S]*?currentToken: \(\) => this\.wallSwapToken[\s\S]*?isVisible: \(\) => this\.stageLayer === this\.wallHost/);
  assert.match(app, /let wallPosterGrid: HTMLElement \| null = null;/);
  assert.match(app, /isPending: \(\) => wallPosterGrid !== null && this\.pendingPosters\.has\(wallPosterGrid\)/);
  assert.match(app, /wallPosterGrid = grid;/);
  const openArtist = app.slice(app.indexOf('private openLocalArtist('), app.indexOf('private localArtistAvatar('));
  assert.match(openArtist, /this\.renderWall\(\);/);
});

test('分段指示条整组重建时从旧滑块起步，并沿用全局减少动效', () => {
  const app = read('src', 'ui', 'app.ts');
  // 分段滑块已统一收进 switchControl.ts：起点续接与减少动效契约在共享内核里，app 只负责安装。
  const seg = read('src', 'ui', 'switchControl.ts');
  assert.match(app, /installSwitchControls\(\{ observeRoot: document\.body \}\)/);
  assert.match(seg, /let pendingOrigin = takeLocalThumbOrigin\(seg\);/);
  assert.match(seg, /const reduce = prefersReducedMotion\(\);/);
  assert.doesNotMatch(seg, /window\.matchMedia|matchMedia\(/);
  assert.match(seg, /const hasPendingOrigin = lastActive === null && pendingOrigin !== null;/);
  assert.match(seg, /const moving = \(animate \|\| hasPendingOrigin\) && !reduce && \(hasPendingOrigin \|\| \(lastActive !== null && lastActive !== active\)\);/);
  // 首帧绑定 refresh(false) 消费 pendingOrigin 时，必须仍能按 SWITCH_MOTION 从旧起点过渡，而不是瞬时落位。
  assert.match(seg, /thumb\.style\.transition = moving && !instant \? SWITCH_MOTION : 'none';/);
  assert.match(seg, /if \(origin\) \{[\s\S]*?thumb\.style\.transition = 'none';[\s\S]*?void thumb\.offsetWidth;/);
});

test('滚动位置按宿主与歌曲 / 歌手分别记忆，离开重铺时清空', () => {
  const songsHost = {};
  const otherHost = {};
  assert.equal(local.readLocalWallScroll(songsHost, 'songs'), 0);
  local.rememberLocalWallScroll(songsHost, 'songs', 640.5);
  local.rememberLocalWallScroll(songsHost, 'artists', 212);
  local.rememberLocalWallScroll(otherHost, 'songs', 37);
  assert.equal(local.readLocalWallScroll(songsHost, 'songs'), 640.5);
  assert.equal(local.readLocalWallScroll(songsHost, 'artists'), 212);
  assert.equal(local.readLocalWallScroll(otherHost, 'songs'), 37);
  assert.equal(local.readLocalWallScroll(otherHost, 'artists'), 0);
  local.rememberLocalWallScroll(songsHost, 'songs', -5);
  assert.equal(local.readLocalWallScroll(songsHost, 'songs'), 0);
  local.rememberLocalWallScroll(songsHost, 'songs', Number.NaN);
  local.rememberLocalWallScroll(songsHost, 'songs', Number.POSITIVE_INFINITY);
  assert.equal(local.readLocalWallScroll(songsHost, 'songs'), 0);
  local.forgetLocalWallScroll(songsHost);
  assert.equal(local.readLocalWallScroll(songsHost, 'songs'), 0);
  assert.equal(local.readLocalWallScroll(songsHost, 'artists'), 0);
  assert.equal(local.readLocalWallScroll(otherHost, 'songs'), 37);
});

test('滑块起点可捕获、编码、一次性消费，非法几何被拒绝', () => {
  const makeSeg = (thumb) => ({
    dataset: {},
    querySelector: (selector) => (selector === '.seg-thumb' ? thumb : null),
  });
  assert.equal(local.captureLocalThumbOrigin(null), null);
  assert.equal(local.captureLocalThumbOrigin(makeSeg(null)), null);
  assert.equal(local.captureLocalThumbOrigin(makeSeg({ offsetLeft: 2, offsetTop: 2, offsetWidth: 0, offsetHeight: 27 })), null);
  const seg = makeSeg({ offsetLeft: 2, offsetTop: 3, offsetWidth: 58, offsetHeight: 27 });
  const origin = local.captureLocalThumbOrigin(seg);
  assert.equal(origin.left, 2);
  assert.equal(origin.top, 3);
  assert.equal(origin.width, 58);
  assert.equal(origin.height, 27);
  local.encodeLocalThumbOrigin(seg, origin);
  assert.equal(typeof seg.dataset.segThumbOrigin, 'string');
  // 统一切换内核（switchControl.ts）用 translate3d 定位：offsetLeft/Top 为 0，起点仍须读到真实落点。
  const translated = makeSeg({
    offsetLeft: 0,
    offsetTop: 0,
    offsetWidth: 62,
    offsetHeight: 27,
    style: { transform: 'translate3d(66px, 2px, 0px)' },
  });
  const translatedOrigin = local.captureLocalThumbOrigin(translated);
  assert.equal(translatedOrigin.left, 66);
  assert.equal(translatedOrigin.top, 2);
  assert.equal(translatedOrigin.width, 62);
  assert.equal(translatedOrigin.height, 27);
  const translated2d = makeSeg({
    offsetLeft: 0,
    offsetTop: 0,
    offsetWidth: 62,
    offsetHeight: 27,
    style: { transform: 'translate(4px, -1px)' },
  });
  const translated2dOrigin = local.captureLocalThumbOrigin(translated2d);
  assert.equal(translated2dOrigin.left, 4);
  assert.equal(translated2dOrigin.top, -1);
  assert.equal(translated2dOrigin.width, 62);
  assert.equal(translated2dOrigin.height, 27);
  const taken = local.takeLocalThumbOrigin(seg);
  assert.equal(taken.left, 2);
  assert.equal(taken.top, 3);
  assert.equal(taken.width, 58);
  assert.equal(taken.height, 27);
  assert.equal(Object.prototype.hasOwnProperty.call(seg.dataset, 'segThumbOrigin'), false);
  assert.equal(local.takeLocalThumbOrigin(seg), null, '起点只消费一次');
  for (const bad of ['{bad json', 'null', '[]', '{"left":2,"top":3,"width":58}', '{"left":"2","top":3,"width":58,"height":27}', '{"left":2,"top":3,"width":0,"height":27}']) {
    seg.dataset.segThumbOrigin = bad;
    assert.equal(local.takeLocalThumbOrigin(seg), null, `应拒绝 ${bad}`);
    assert.equal(Object.prototype.hasOwnProperty.call(seg.dataset, 'segThumbOrigin'), false, '坏起点也要消费掉');
  }
  seg.dataset.segThumbOrigin = JSON.stringify(origin);
  local.encodeLocalThumbOrigin(seg, null);
  assert.equal(Object.prototype.hasOwnProperty.call(seg.dataset, 'segThumbOrigin'), false);
});

test('全局减少动效同时约束 JS 入场/离场，并能在中途收场', () => {
  const motion = read('src', 'ui', 'motion.ts');
  assert.match(motion, /document\.documentElement\.classList\.contains\('reduce-motion'\)/);
  const app = read('src', 'ui', 'app.ts');
  assert.match(app, /if \(settings\.appearance\.reduceMotion && !previous\.appearance\.reduceMotion\) this\.wallEntrance\?\.finishNow\(\);/);
  const block = read('src', 'ui', 'blockEntrance.ts');
  assert.match(block, /finishNow\(\): void \{\s*this\.stopEnter\(\);\s*this\.clearMotionClasses\(\);\s*this\.finishLeave\(\);\s*for \(const motion of this\.titleInstances\) motion\.stop\(\);\s*\}/);
});

test('prefersReducedMotion 合并系统偏好与设置同步的根类', () => {
  const make = (system, rootReduced) => loadTs('src/ui/motion.ts', {
    window: { matchMedia: () => ({ matches: system }) },
    document: { documentElement: { classList: { contains: (name) => rootReduced && name === 'reduce-motion' } } },
  }).prefersReducedMotion;
  assert.equal(make(false, false)(), false);
  assert.equal(make(false, true)(), true, '设置开减少动效（html.reduce-motion）时必须停动画');
  assert.equal(make(true, false)(), true, '系统减少动效仍生效');
  assert.equal(make(true, true)(), true);
  const noWindow = loadTs('src/ui/motion.ts', {}).prefersReducedMotion;
  assert.equal(noWindow(), false);
});
