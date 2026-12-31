'use strict';
// 动态壁纸专项回归（对应独立复核里的「设置失效缺少可复现验证」）：
//   1) 设置入口：开关提交 → 宿主回填 → 控件状态同步；
//   2) 页面内渲染层：宿主推图层状态 → 真实 DOM 元素/滤镜/显隐/页面搬迁；
//   3) 视频层：暂停、挂起、托盘停放时只按需 play/pause，不重复打断解码；
//   4) 静态契约：主入口、设置页入口与宿主载荷构造保持接通。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { installDom, createTsLoader, flush } = require('./helpers/pluginTestKit.cjs');

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const WEB_SRC = path.join(REPO_ROOT, 'web', 'src');
const UI_SRC = path.join(WEB_SRC, 'ui');

function baseOptions(over = {}) {
  return {
    enabled: true,
    inAppEnabled: true,
    desktopEnabled: false,
    pageNormal: true,
    pageImmersive: false,
    pageRoom: false,
    pageLogin: false,
    closeToTray: false,
    autoClose: false,
    audioEnabled: false,
    ...over,
  };
}

function findRow(root, label) {
  return Array.from(root.querySelectorAll('.set-row'))
    .find((row) => row.querySelector('.set-row-label')?.textContent === label);
}

test('动态壁纸设置入口：软件内背景层开关提交、宿主归一化回填、外部事件刷新与音轨开关', async (t) => {
  const dom = installDom();
  t.after(() => dom.cleanup());
  const options = baseOptions();
  const calls = [];
  let normalize = null;
  const clientMock = {
    fetchOptions: async () => ({ options: { ...options } }),
    patchOptions: async (patch) => {
      calls.push({ ...patch });
      Object.assign(options, patch);
      if (normalize) normalize(options);
      window.dispatchEvent(new window.Event('zilux:wallpaper-options'));
      return { options: { ...options } };
    },
  };
  const loader = createTsLoader({
    [path.join(WEB_SRC, 'wallpaper', 'client.ts')]: clientMock,
  });
  const { WallpaperSettingsPanel } = loader.load(path.join(UI_SRC, 'wallpaperSettings.ts'));
  const panel = new WallpaperSettingsPanel(() => {}, false);
  document.body.appendChild(panel.root);
  await panel.mount();

  const basicTab = panel.root.querySelector('.settings-nav-btn[data-group="basic"]');
  assert.ok(basicTab, '设置面板应有「基础」分组');
  basicTab.click();

  const inAppRow = findRow(panel.root, '软件内背景层');
  assert.ok(inAppRow, '基础分组应渲染「软件内背景层」开关');
  assert.equal(inAppRow.querySelector('.pill-switch').classList.contains('is-on'), true);

  inAppRow.querySelectorAll('.pill-switch-btn')[0].click();
  await flush(25);
  assert.deepEqual(calls.at(-1), { inAppEnabled: false });
  assert.equal(findRow(panel.root, '软件内背景层').querySelector('.pill-switch').classList.contains('is-on'), false);

  findRow(panel.root, '软件内背景层').querySelectorAll('.pill-switch-btn')[1].click();
  await flush(25);
  assert.deepEqual(calls.at(-1), { inAppEnabled: true });
  assert.equal(findRow(panel.root, '软件内背景层').querySelector('.pill-switch').classList.contains('is-on'), true);

  // 宿主会把「总开关关掉」归一化成「软件内层也关」：面板必须按响应回填，而不是只信本地点击值。
  normalize = (next) => {
    if (next.enabled === false) next.inAppEnabled = false;
  };
  findRow(panel.root, '启用动态壁纸').querySelectorAll('.pill-switch-btn')[0].click();
  await flush(25);
  assert.deepEqual(calls.at(-1), { enabled: false });
  assert.equal(findRow(panel.root, '启用动态壁纸').querySelector('.pill-switch').classList.contains('is-on'), false);
  assert.equal(findRow(panel.root, '软件内背景层').querySelector('.pill-switch').classList.contains('is-on'), false);

  findRow(panel.root, '启用动态壁纸').querySelectorAll('.pill-switch-btn')[1].click();
  await flush(25);
  assert.deepEqual(calls.at(-1), { enabled: true });
  assert.equal(findRow(panel.root, '启用动态壁纸').querySelector('.pill-switch').classList.contains('is-on'), true);
  assert.equal(findRow(panel.root, '软件内背景层').querySelector('.pill-switch').classList.contains('is-on'), false);

  // 别的入口（快捷设置 / 壁纸页）改了同一份 options：260ms 防抖后应就地回填。
  options.inAppEnabled = true;
  window.dispatchEvent(new window.Event('zilux:wallpaper-options'));
  await flush(340);
  assert.equal(findRow(panel.root, '软件内背景层').querySelector('.pill-switch').classList.contains('is-on'), true);

  const audioTab = panel.root.querySelector('.settings-nav-btn[data-group="audio"]');
  assert.ok(audioTab, '设置面板应有「声音」分组');
  audioTab.click();
  const audioRow = findRow(panel.root, '播放壁纸音轨');
  assert.ok(audioRow, '声音分组应渲染「播放壁纸音轨」开关');
  assert.equal(audioRow.querySelector('.pill-switch').classList.contains('is-on'), false);
  audioRow.querySelectorAll('.pill-switch-btn')[1].click();
  await flush(25);
  assert.deepEqual(calls.at(-1), { audioEnabled: true });
  assert.equal(findRow(panel.root, '播放壁纸音轨').querySelector('.pill-switch').classList.contains('is-on'), true);

  panel.dispose();
  panel.root.remove();
  await flush(10);
});

function baseLayer(over = {}) {
  return {
    assetId: 7,
    kind: 'image',
    visible: true,
    paused: false,
    suspended: false,
    mediaUrl: '/api/wallpaper/v2/media/7',
    transition: 'none',
    transitionMs: 0,
    brightness: 0,
    contrast: 0,
    saturation: 0,
    blur: 0,
    pictureBlur: 0,
    fitMode: 'cover',
    audioEnabled: false,
    audioVolume: 40,
    dim: 0,
    speed: 1,
    pictureZoom: 1,
    overlayEnabled: false,
    fps: 0,
    ...over,
  };
}

function setupLayer(t, providedDom = null) {
  const dom = providedDom ?? installDom();
  if (typeof dom.document.getAnimations !== 'function') dom.document.getAnimations = () => [];
  t.after(async () => {
    await flush(5);
    dom.cleanup();
  });

  const app = document.createElement('div');
  app.className = 'app';
  const lyrics = document.createElement('div');
  lyrics.className = 'lyrics-view';
  app.appendChild(lyrics);
  document.body.appendChild(app);

  const state = { immersive: false, normal: true, room: false, login: false, known: true, refreshed: 0 };
  const listeners = { layer: null, bridge: null, beat: null };
  const endpoint = (value) => {
    if (!value) return value;
    const text = String(value);
    if (/^https?:\/\//i.test(text)) return text;
    return `http://127.0.0.1:9999${text.startsWith('/') ? text : `/${text}`}`;
  };
  const bridgeMock = {
    host: {
      onMessage(listener) { listeners.bridge = listener; },
      log() {},
    },
    onWallpaperLayer(listener) {
      listeners.layer = listener;
      return () => { listeners.layer = null; };
    },
  };
  const wallpaperClientMock = {
    pageImmersiveEnabled: () => state.immersive,
    pageSwitchesKnown: () => state.known,
    pageWallpaperAllowed: (kind) => state[kind] === true,
    refreshPageWallpaperSwitches: () => { state.refreshed++; },
  };
  const beatClockMock = {
    onBeat(listener) { listeners.beat = listener; return () => {}; },
    startBeatClock() {},
  };
  const loader = createTsLoader({
    [path.join(WEB_SRC, 'core', 'bridge.ts')]: bridgeMock,
    [path.join(WEB_SRC, 'online', 'client.ts')]: { onlineEndpoint: endpoint },
    [path.join(WEB_SRC, 'core', 'beatClock.ts')]: beatClockMock,
    [path.join(WEB_SRC, 'core', 'settings.ts')]: { getSettings: () => ({ playback: { audioReactive: false } }) },
    [path.join(WEB_SRC, 'wallpaper', 'client.ts')]: wallpaperClientMock,
  });
  const mod = loader.load(path.join(UI_SRC, 'wallpaperLayer.ts'));
  const layer = mod.startWallpaperLayer();
  t.after(() => {
    try { layer.stop(); } catch { /* ignore */ }
  });
  return { dom, app, lyrics, state, listeners, endpoint, mod, layer };
}

test('页面内壁纸层（图片）：建层、去重、滤镜合并与就地更新', async (t) => {
  const h = setupLayer(t);
  const root = document.getElementById('wallpaper-root');
  assert.ok(root, '启动后应存在 #wallpaper-root');
  assert.equal(h.layer.element, root);
  assert.ok(h.dom.document.documentElement.classList.contains('has-wallpaper-root'));
  assert.equal(typeof h.listeners.layer, 'function', '壁纸层应订阅宿主图层推送');
  assert.equal(typeof h.listeners.bridge, 'function', '单例应监听宿主 windowState');

  h.listeners.layer(baseLayer());
  await flush(25);
  const frame = root.querySelector('.wp-layer-frame');
  const img = frame?.querySelector('img.wp-layer-media');
  assert.ok(frame && img, '图片图层应渲染 .wp-layer-frame > img.wp-layer-media');
  assert.equal(img.getAttribute('src'), h.endpoint('/api/wallpaper/v2/media/7'));
  assert.ok(img.classList.contains('is-kenburns'));
  assert.equal(root.classList.contains('is-hidden'), false);
  assert.equal(h.dom.window.__wpLayer.el, img);
  assert.match(h.dom.window.__wpLayer.key, /^7:image:/);

  // 同一状态重复推送：不重建 <img>（避免 4K 壁纸周期性闪动）。
  h.listeners.layer(baseLayer());
  await flush(25);
  assert.equal(root.querySelector('.wp-layer-frame'), frame);
  assert.equal(root.querySelector('.wp-layer-frame img.wp-layer-media'), img);
  assert.equal(root.querySelectorAll('.wp-layer-frame').length, 1);

  // 画面参数：图片模糊/亮度/对比度/饱和度与背景模糊合并写在同一个 filter 里。
  h.listeners.layer(baseLayer({
    pictureBlur: 6,
    brightness: 20,
    contrast: -10,
    saturation: 30,
    blur: 2,
    fitMode: 'contain',
    dim: 0.4,
  }));
  await flush(25);
  const expectedFilter = 'blur(6.0px) brightness(1.2) contrast(0.9) saturate(1.3) blur(2px)';
  assert.equal(root.querySelector('.wp-layer-frame img.wp-layer-media'), img, '只改样式不重建元素');
  assert.equal(img.style.filter, expectedFilter);
  assert.equal(img.dataset.filter, expectedFilter);
  assert.equal(img.style.objectFit, 'contain');
  assert.equal(root.querySelector('.wp-layer-dim').style.opacity, '0.4');

  // 只改 dim：不应覆写/丢掉其它滤镜。
  h.listeners.layer(baseLayer({
    pictureBlur: 6,
    brightness: 20,
    contrast: -10,
    saturation: 30,
    blur: 2,
    fitMode: 'contain',
    dim: 0.2,
  }));
  await flush(25);
  assert.equal(img.style.filter, expectedFilter);
  assert.equal(root.querySelector('.wp-layer-dim').style.opacity, '0.2');
});

test('页面切换：歌词页搬迁、透明沉浸开关、隐藏/恢复、挂起与卸载', async (t) => {
  const h = setupLayer(t);
  const root = h.layer.element;
  const docEl = h.dom.document.documentElement;
  h.listeners.layer(baseLayer());
  await flush(25);
  assert.equal(root.parentElement, h.dom.document.body);
  assert.equal(root.classList.contains('is-hidden'), false);

  // 进入歌词页且未开「沉浸播放页显示壁纸」：壁纸层挪进歌词视图并在过渡后隐藏。
  h.app.classList.add('is-lyrics-open');
  h.mod.syncPageWallpaperClass();
  assert.equal(root.parentElement, h.lyrics, '歌词页应把壁纸层搬进 .lyrics-view');
  assert.equal(h.app.classList.contains('is-wallpaper-immersive'), false);
  h.layer.refreshVisibility();
  assert.equal(root.classList.contains('is-fading'), true);
  assert.equal(root.classList.contains('is-hidden'), false);
  // MutationObserver 在 120ms 防抖后重算显隐时会重挂 420ms 的淡出计时器，所以等 620ms。
  await flush(620);
  assert.equal(root.classList.contains('is-hidden'), true);
  assert.equal(docEl.classList.contains('is-wallpaper-root-hidden'), true);

  // 打开「沉浸播放页显示壁纸」：同一层立刻恢复可见并挂上沉浸类。
  h.state.immersive = true;
  h.layer.refreshVisibility();
  assert.equal(root.classList.contains('is-hidden'), false);
  h.mod.syncPageWallpaperClass();
  assert.equal(h.app.classList.contains('is-wallpaper-immersive'), true);
  assert.equal(docEl.classList.contains('is-wallpaper-root-hidden'), false);

  // 退出歌词页：壁纸层搬回 body，沉浸类撤掉。
  h.app.classList.remove('is-lyrics-open');
  h.mod.syncPageWallpaperClass();
  assert.equal(root.parentElement, h.dom.document.body);
  assert.equal(h.app.classList.contains('is-wallpaper-immersive'), false);

  // 关掉沉浸开关再进歌词页：.app 的 class 变化由 MutationObserver（120ms 防抖）触发重算显隐。
  h.state.immersive = false;
  h.app.classList.add('is-lyrics-open');
  h.mod.syncPageWallpaperClass();
  await flush(45);
  assert.equal(root.classList.contains('is-hidden'), false, '搬迁本身不应立刻硬切隐藏');
  await flush(140);
  assert.equal(root.classList.contains('is-fading'), true, '观察器防抖后应触发淡出');
  await flush(450);
  assert.equal(root.classList.contains('is-hidden'), true);

  // 回到常规页：观察器再触发显示。
  h.app.classList.remove('is-lyrics-open');
  h.mod.syncPageWallpaperClass();
  await flush(180);
  assert.equal(root.classList.contains('is-hidden'), false);

  // 全屏挂起：只藏画面不销毁元素；恢复后立刻显示。
  h.listeners.layer(baseLayer({ suspended: true }));
  await flush(25);
  assert.equal(root.querySelector('.wp-layer-frame img.wp-layer-media') !== null, true);
  await flush(450);
  assert.equal(root.classList.contains('is-hidden'), true);
  h.listeners.layer(baseLayer({ suspended: false }));
  await flush(25);
  assert.equal(root.classList.contains('is-hidden'), false);

  // 宿主明确推 visible:false 且未暂停 = 总开关/软件内层关闭：销毁媒体并隐藏；
  // 再次打开时同一壁纸重新出现并显示。
  h.listeners.layer(baseLayer({ visible: false }));
  await flush(25);
  assert.equal(root.querySelector('.wp-layer-frame'), null);
  assert.equal(root.classList.contains('is-hidden'), true);
  h.listeners.layer(baseLayer());
  await flush(25);
  assert.ok(root.querySelector('.wp-layer-frame img.wp-layer-media'));
  assert.equal(root.classList.contains('is-hidden'), false);

  // 窗口收进托盘 / 回来：给 html 挂停放标记，不销毁壁纸。
  h.listeners.bridge({ type: 'host', event: 'windowState', parked: true });
  assert.equal(docEl.classList.contains('is-host-parked'), true);
  h.listeners.bridge({ type: 'host', event: 'windowState', parked: false });
  assert.equal(docEl.classList.contains('is-host-parked'), false);

  h.layer.stop();
  assert.equal(root.querySelector('.wp-layer-frame'), null);
  assert.equal(root.classList.contains('is-hidden'), true);
});

test('页面内壁纸层（视频）：暂停/挂起/托盘停放不重复 play/pause', async (t) => {
  const dom = installDom();
  const videoProto = dom.window.HTMLVideoElement.prototype;
  const counters = { play: 0, pause: 0 };
  Object.defineProperty(videoProto, 'paused', {
    configurable: true,
    get() { return this.__paused !== false; },
  });
  Object.defineProperty(videoProto, 'readyState', {
    configurable: true,
    get() { return 4; },
  });
  videoProto.play = function play() { counters.play++; this.__paused = false; return Promise.resolve(); };
  videoProto.pause = function pause() { counters.pause++; this.__paused = true; };

  const h = setupLayer(t, dom);
  const root = h.layer.element;
  const docEl = dom.document.documentElement;
  const videoState = (over = {}) => baseLayer({
    kind: 'video',
    mediaUrl: '/api/wallpaper/v2/media/9',
    ...over,
  });

  h.listeners.layer(videoState());
  await flush(25);
  const video = root.querySelector('video.wp-layer-media');
  assert.ok(video, '视频图层应渲染 video.wp-layer-media');
  assert.equal(counters.play, 1);
  assert.equal(root.classList.contains('is-hidden'), false);

  // 重复推送：不重建元素，也不重新 play 打断解码节奏。
  h.listeners.layer(videoState());
  await flush(25);
  assert.equal(root.querySelector('video.wp-layer-media'), video);
  assert.equal(counters.play, 1);
  assert.equal(counters.pause, 0);

  // 用户暂停：pause 一次且不隐藏；重复暂停不重复 pause。
  h.listeners.layer(videoState({ paused: true }));
  await flush(25);
  assert.equal(counters.pause, 1);
  assert.equal(root.classList.contains('is-hidden'), false);
  h.listeners.layer(videoState({ paused: true }));
  await flush(25);
  assert.equal(counters.pause, 1);

  // 继续播放：play 一次。
  h.listeners.layer(videoState({ paused: false }));
  await flush(25);
  assert.equal(counters.play, 2);

  // 全屏挂起：视频暂停并淡出隐藏。
  h.listeners.layer(videoState({ suspended: true }));
  await flush(25);
  assert.equal(counters.pause, 2);
  await flush(450);
  assert.equal(root.classList.contains('is-hidden'), true);

  // 取消挂起：恢复播放并显示。
  h.listeners.layer(videoState({ suspended: false }));
  await flush(25);
  assert.equal(counters.play, 3);
  assert.equal(root.classList.contains('is-hidden'), false);

  // 窗口停放：只暂停一次；回来续播一次。
  h.listeners.bridge({ type: 'host', event: 'windowState', parked: true });
  assert.equal(counters.pause, 3);
  assert.equal(docEl.classList.contains('is-host-parked'), true);
  h.listeners.bridge({ type: 'host', event: 'windowState', parked: false });
  assert.equal(counters.play, 4);
  assert.equal(docEl.classList.contains('is-host-parked'), false);
});

test('静态契约：壁纸设置入口与页面内渲染链路保持接通（由动态壁纸功能插件接管）', () => {
  const main = fs.readFileSync(path.join(WEB_SRC, 'main.ts'), 'utf8');
  assert.ok(!main.includes('startWallpaperLayer'), 'main.ts 不再直接启动壁纸层：由「动态壁纸」功能插件在激活时挂载');
  assert.ok(!main.includes('refreshPageWallpaperSwitches'), '页面壁纸开关随插件激活一起读取');

  // 壁纸功能插件入口：整页 rail（WallpaperView）+ 设置页（WallpaperSettingsPanel）+ 页面壁纸层随启停挂载/释放。
  const entry = fs.readFileSync(path.join(WEB_SRC, 'featureEntries', 'wallpaper.ts'), 'utf8');
  assert.match(entry, /import \{[^}]*startWallpaperLayer[^}]*\} from '\.\.\/ui\/wallpaperLayer'/);
  assert.match(entry, /startWallpaperLayer\(\);/);
  assert.match(entry, /refreshPageWallpaperSwitches\(\);/);
  assert.match(entry, /stopWallpaperLayer\(\)/);
  assert.match(entry, /new WallpaperView\(/);
  assert.match(entry, /new WallpaperSettingsPanel\(\(\) => \{\}, true\)/);
  assert.match(entry, /void panel\.mount\(\);/);
  assert.match(entry, /kind: 'page'/);

  const manifest = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'plugins', 'zilux2.wallpaper', 'plugin.json'), 'utf8'));
  assert.equal(manifest.id, 'zilux2.wallpaper');
  assert.equal(manifest.entry, 'desktop-wallpaper.html');
  assert.equal(manifest.webEntry, 'entry.js');
  assert.ok(manifest.contributions.includes('feature.wallpaper') && manifest.contributions.includes('wallpaper.desktop'));

  const app = fs.readFileSync(path.join(UI_SRC, 'app.ts'), 'utf8');
  assert.ok(!app.includes("node: wallpaperPane"), '设置里的壁纸 pane 改由插件注册，壳不再内置');
  assert.ok(!app.includes('new WallpaperView('), '壁纸整页由插件渲染，壳不再内置 WallpaperView');
  assert.match(app, /pluginStage: this\.pluginStageForLayer\(this\.stageLayer\)/);

  const layer = fs.readFileSync(path.join(UI_SRC, 'wallpaperLayer.ts'), 'utf8');
  assert.match(layer, /function suspendInAppLayer\(\): boolean \{\s*return false;/);
  assert.match(layer, /function pageAllowsWallpaper\(\): boolean/);
  assert.match(layer, /export function syncPageWallpaperClass\(\): void/);
  assert.match(layer, /export function stopWallpaperLayer\(\): void/);

  const host = fs.readFileSync(path.join(REPO_ROOT, 'src', 'Zilux2', 'Wallpaper', 'WallpaperHost.cs'), 'utf8');
  assert.match(host, /public WallpaperLayerPayload\? BuildLayerPayload\(\)/);
  assert.match(host, /new WallpaperLayerPayload\(/);
  assert.match(host, /internal sealed record WallpaperLayerPayload\(/);
});
