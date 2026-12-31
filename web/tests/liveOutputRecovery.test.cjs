// 行为回归：真实执行直播输出相关状态机，而不是只检查源码关键字。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

const uiDir = path.join(__dirname, '..', 'src', 'ui');
const transpile = (file) => ts.transpileModule(fs.readFileSync(path.join(uiDir, file), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const flush = async () => { for (let i = 0; i < 24; i++) await Promise.resolve(); };

function classSet(initial = '') {
  let names = new Set(initial.split(/\s+/).filter(Boolean));
  return {
    add(...values) { values.forEach((v) => names.add(v)); },
    remove(...values) { values.forEach((v) => names.delete(v)); },
    contains(value) { return names.has(value); },
    [Symbol.iterator]() { return names[Symbol.iterator](); },
    toggle(value, force) {
      const on = force === undefined ? !names.has(value) : Boolean(force);
      if (on) names.add(value); else names.delete(value);
      return on;
    },
  };
}

function element(tag = 'div') {
  let classList = classSet();
  const events = new Map();
  const style = {
    setProperty(name, value) { style[name] = String(value); },
    removeProperty(name) { delete style[name]; },
  };
  const node = {
    tagName: tag.toUpperCase(), style, dataset: {}, children: [], parentElement: null, hidden: false,
    clientWidth: 960, clientHeight: 300, classList, closest() { return null; }, querySelector() { return null; },
    append(...children) { for (const child of children) { child.parentElement = node; node.children.push(child); } },
    replaceChildren(...children) {
      for (const old of node.children) old.parentElement = null;
      node.children = [...children];
      for (const child of children) child.parentElement = node;
    },
    remove() { node.parentElement = null; },
    insertBefore(child, before) {
      const index = node.children.indexOf(before);
      child.parentElement = node;
      if (index < 0) node.children.push(child);
      else node.children.splice(index, 0, child);
      return child;
    },
    querySelectorAll() { return []; },
    addEventListener(type, fn) { if (!events.has(type)) events.set(type, new Set()); events.get(type).add(fn); },
    removeEventListener(type, fn) { events.get(type)?.delete(fn); },
    fire(type) { for (const fn of events.get(type) ?? []) fn({ type }); },
    get firstChild() { return node.children[0] ?? null; },
  };
  // className 写入与 classList 是同一份存储；读回供断言查看。
  Object.defineProperty(node, 'className', {
    get: () => [...classList].join(' '),
    set(value) { classList = classSet(String(value)); node.classList = classList; },
    enumerable: true,
  });
  return node;
}

function environment() {
  const env = { now: 0, hidden: false };
  const timers = { intervals: new Map(), timeouts: new Map(), seq: 0 };
  const raf = new Map();
  let rafSeq = 0;
  const doc = {
    visibilityState: 'visible', hidden: false, documentElement: element('html'),
    createElement: (tag) => element(tag),
    fonts: { addEventListener() {}, removeEventListener() {} },
    addEventListener() {}, removeEventListener() {},
  };
  Object.defineProperty(doc, 'hidden', { get: () => env.hidden });
  doc.documentElement.classList.add('is-live-output');
  const win = {
    location: { search: '' },
    setInterval(fn, ms) { const id = ++timers.seq; timers.intervals.set(id, { fn, ms }); return id; },
    clearInterval(id) { timers.intervals.delete(id); },
    setTimeout(fn, ms) { const id = ++timers.seq; timers.timeouts.set(id, { fn, ms }); return id; },
    clearTimeout(id) { timers.timeouts.delete(id); },
    addEventListener() {}, removeEventListener() {},
  };
  const sandbox = {
    console: { warn() {}, log() {}, error() {} },
    window: win, document: doc, performance: { now: () => env.now },
    URLSearchParams, URL,
    requestAnimationFrame(fn) { const id = ++rafSeq; raf.set(id, fn); return id; },
    cancelAnimationFrame(id) { raf.delete(id); },
    setInterval: win.setInterval, clearInterval: win.clearInterval,
    setTimeout: win.setTimeout, clearTimeout: win.clearTimeout,
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    ResizeObserver: class { observe() {} disconnect() {} },
    exports: {},
  };
  return {
    env, timers, raf, doc, sandbox,
    load(file, requireMock) {
      sandbox.require = requireMock;
      sandbox.exports = {};
      vm.runInNewContext(transpile(file), sandbox, { filename: file });
      return sandbox.exports;
    },
    tickIntervals() { for (const [id, timer] of [...timers.intervals]) if (timers.intervals.has(id)) timer.fn(); },
    stepRaf() { for (const [id, fn] of [...raf]) { raf.delete(id); fn(env.now); } },
  };
}

const song = (id) => ({
  trackKey: 'qq:' + id, title: id, artist: 'Artist', album: '', durationMs: 20000, lyricOffsetMs: 0,
  lines: [{ text: id, timeMs: 0, durationMs: 3000, words: [{ text: id, startMs: 0, endMs: 3000 }] }],
});

function playbackMock() {
  const listeners = new Set();
  const state = { track: { source: 'qq', id: 'A', title: 'A' }, positionMs: 0, durationMs: 20000, playing: true, rate: 1, loading: false };
  return {
    state, listeners,
    api: {
      onPlayer(fn) { listeners.add(fn); fn(state); return () => listeners.delete(fn); },
      playerState: () => state, lyricClockPositionMs: () => state.positionMs, lyricClockRate: () => state.rate ?? 1,
      peekUpcoming: () => null, getTransitionTarget: () => null,
    },
  };
}

test('live flow output never joins page suspension and its pump survives hidden→visible', async () => {
  const e = environment();
  const registered = [];
  const playback = playbackMock();
  const scenes = [];
  const makeSurface = (painted, _failed, recording) => {
    const root = element();
    const scene = { root, usage: recording, positions: [], disposed: false,
      setSong() {}, setTheme() {}, setPalette() {}, refresh() {},
      setUsageRecording(value) { scene.usage = value; },
      resize() { void Promise.resolve().then(painted); },
      update(position) { scene.positions.push(position); },
      dispose() { scene.disposed = true; },
    };
    scenes.push(scene);
    return scene;
  };
  const mocks = {
    './pageLifecycle': { registerPage(name, hooks) { registered.push({ name, hooks }); }, pageVisible: () => true },
    './player': playback.api,
    './flowHandoff': { flowSongSignature: (input) => `${input.trackKey}|${input.lines.length}`, flowHandoffFrame: () => ({ outgoingAlpha: 0, incomingAlpha: 1, outgoingX: 0, incomingX: 0, done: true }) },
    './crossfadeDeck': { readCrossfadeDebug: () => ({ phase: 'idle', nextTitle: '', bStartFileMs: 0 }) },
    './coverColors': { coverColorsOf: async () => ({ palette: ['#123456'] }), fallbackColors: () => ({ palette: ['#123456'] }) },
    './overlapScene': { createOverlapScene: makeSurface, createWenflashScene: makeSurface },
    './lyricTransparency': { isLyricEffectTransparent: () => false, onLyricEffectTransparency: () => () => {} },
    './perfProbe': { perfEvent() {}, perfMark() {}, perfMarkSlow() {}, perfOn: () => false, perfTime: (_n, run) => run(), perfTimeAsync: (_n, run) => run(), startPerfMonitor() {} },
    './lyricStage': { lumiereThemeForCover: () => ({ backgroundColor: '#000', primaryColor: '#fff', accentColor: '#fff', secondaryColor: '#fff', fontStyle: 'sans', animationIntensity: 1 }) },
  };
  const { createFlowStage } = e.load('flow.ts', (name) => mocks[name]);
  const stage = createFlowStage({
    createFlowScene() { throw new Error('wenflash mode must not call the flow renderer'); },
    preloadLyricSong: async (track) => song(track.id),
    lyricsBackgroundMode: () => 'solid',
  });
  stage.setMode('wenflash');
  stage.setSong(song('A'));
  stage.activate();
  await flush();
  assert.equal(registered.length, 0, '直播窗没有注册普通页面的 suspend/resume 生命周期');
  assert.equal(scenes.length, 1);
  assert.equal(e.timers.intervals.size, 1);
  e.env.now = 50;
  e.tickIntervals();
  assert.equal(scenes[0].positions.at(-1), 50, 'first live-pump tick draws even with no rAF callback');
  e.env.hidden = true;
  e.env.now = 100;
  e.tickIntervals();
  assert.equal(scenes[0].positions.at(-1), 100, 'hiding the live window must not suspend its pump');
  e.env.hidden = false;
  e.env.now = 150;
  e.stepRaf();
  assert.equal(scenes[0].positions.at(-1), 150, 'returning to visible resumes normal rAF frames');
  stage.dispose();
  assert.equal(e.timers.intervals.size, 0);
});

function flowHarness() {
  const e = environment();
  const playback = playbackMock();
  const failure = { update: false };
  const scenes = [];
  const target = { track: null };
  const makeSurface = (painted) => {
    const root = element();
    const scene = { root, positions: [], disposed: 0,
      setSong(input) { scene.input = input; }, setTheme() {}, setPalette() {},
      setUsageRecording() {}, resize() { void Promise.resolve().then(painted); },
      update(position) { if (failure.update) throw new Error('draw failed'); scene.positions.push(position); },
      dispose() { scene.disposed++; },
    };
    scenes.push(scene);
    return scene;
  };
  const mocks = {
    './pageLifecycle': { registerPage() {}, pageVisible: () => true },
    './player': { ...playback.api, peekUpcoming: () => target.track ? { track: target.track } : null },
    './flowHandoff': { flowSongSignature: (input) => `${input.trackKey}|${input.lines.length}`, flowHandoffFrame: () => ({ outgoingAlpha: 0, incomingAlpha: 1, outgoingX: 0, incomingX: 0, done: true }) },
    './crossfadeDeck': { readCrossfadeDebug: () => ({ phase: 'idle', nextTitle: '', bStartFileMs: 0 }) },
    './coverColors': { coverColorsOf: async () => ({ palette: ['#123456'] }), fallbackColors: () => ({ palette: ['#123456'] }) },
    './overlapScene': { createOverlapScene: makeSurface, createWenflashScene: makeSurface },
    './lyricTransparency': { isLyricEffectTransparent: () => false, onLyricEffectTransparency: () => () => {} },
    './perfProbe': { perfEvent() {}, perfMark() {}, perfMarkSlow() {}, perfOn: () => false, perfTime: (_n, run) => run(), perfTimeAsync: (_n, run) => run(), startPerfMonitor() {} },
    './lyricStage': { lumiereThemeForCover: () => ({ backgroundColor: '#000', primaryColor: '#fff', accentColor: '#fff', secondaryColor: '#fff', fontStyle: 'sans', animationIntensity: 1 }) },
  };
  const { createFlowStage } = e.load('flow.ts', (name) => mocks[name]);
  const stage = createFlowStage({
    createFlowScene: () => makeSurface(() => {}),
    preloadLyricSong: async (track) => song(track.id),
    lyricsBackgroundMode: () => 'solid',
  });
  const notify = () => { for (const listener of [...playback.listeners]) listener(); };
  const play = (id) => { playback.state.track = { source: 'qq', id, title: id }; notify(); };
  return { e, stage, scenes, failure, target, play, notify, playback };
}

test('live flow releases its pump after a draw exception and can activate a fresh renderer', async () => {
  const h = flowHarness();
  const { e, stage, scenes, failure } = h;
  stage.setMode('wenflash');
  stage.setSong(song('A'));
  stage.activate();
  await flush();
  assert.equal(scenes.length, 1);
  assert.equal(e.timers.intervals.size, 1);
  failure.update = true;
  e.env.now = 50;
  e.tickIntervals();
  assert.equal(scenes[0].disposed, 1);
  assert.equal(e.timers.intervals.size, 0, 'a failed draw must not leave its live pump spinning');
  assert.equal(e.raf.size, 0, 'a failed draw must not schedule another rAF');
  assert.equal(h.playback.listeners.size, 0, 'failure releases player subscriptions');
  assert.equal(stage.root.classList.contains('is-failed'), true);
  assert.equal(stage.root.classList.contains('is-on'), false);
  failure.update = false;
  stage.activate();
  await flush();
  assert.equal(scenes.length, 2, 'retry builds a fresh scene rather than reusing the disposed one');
  assert.equal(e.timers.intervals.size, 1);
  e.env.now = 100;
  e.tickIntervals();
  assert.ok(scenes[1].positions.length > 0);
  assert.equal(stage.root.classList.contains('is-painted'), true);
  stage.dispose();
});

test('live flow reuses a warmed spare and promotes it while rAF never fires', async () => {
  const h = flowHarness();
  const { e, stage, scenes, target, play, notify } = h;
  stage.setMode('wenflash');
  stage.setSong(song('A'));
  stage.activate();
  await flush();
  assert.equal(scenes.length, 1);
  assert.equal(scenes[0].input.trackKey, 'qq:A');

  // 预载 B；B 自己先作为冷启动备场。
  target.track = { source: 'qq', id: 'B', title: 'B' };
  notify();
  await flush();
  assert.equal(scenes.length, 2);

  // 进入 B，让 A 成为退场画面；退场结束前不预载下一首。
  target.track = { source: 'qq', id: 'C', title: 'C' };
  play('B');
  await flush();
  assert.equal(scenes.length, 2);

  // 只让直播泵运行：A 在淡出完成后成为热备场，C 随即复用它。
  e.env.now = 50;
  e.tickIntervals();
  await flush();
  assert.equal(scenes.length, 2, 'C reuses the retired A runtime');
  assert.equal(scenes[0].disposed, 0);
  assert.equal(scenes[0].input.trackKey, 'qq:C');

  // 进入 C；下一帧 B 退为热备场，再由泵完成 D 的换歌与就绪确认。
  target.track = { source: 'qq', id: 'D', title: 'D' };
  play('C');
  await flush();
  e.env.now = 100;
  e.tickIntervals();
  await flush();
  assert.equal(scenes.length, 2, 'D reuses the retired B runtime');
  assert.equal(scenes[1].disposed, 0);
  assert.equal(scenes[1].input.trackKey, 'qq:D');

  // 进入 D：确认泵更新过的新歌被提升到台上，而不必等待 rAF 回调补 ready。
  target.track = null;
  play('D');
  await flush();
  e.env.now = 150;
  e.tickIntervals();
  assert.equal(stage.root.children[1], scenes[1].root);
  assert.equal(scenes[1].root.style.opacity, '1');
  assert.ok(scenes[1].positions.length > 0);
  assert.equal(stage.root.classList.contains('is-painted'), true);
  stage.dispose();
});

function effectMocks(playback, factory) {
  const mocks = {
    './player': playback.api,
    './lyricFont': { onLyricFont: () => () => {} },
    '../core/audioTap': { playbackPulse: () => ({ level: 0 }) },
    './coverColors': { coverColorsOf: async () => ({ palette: ['#112233'] }), coverColorsOfUrl: async () => ({ palette: ['#112233'] }) },
    './lyricTransparency': { isLyricEffectTransparent: () => false, onLyricEffectTransparency: () => () => {} },
  };
  return { ...mocks, ...factory.module() };
}

test('pixel stage failure clears its live pump and can activate again on retry', async () => {
  const e = environment();
  const playback = playbackMock();
  const worlds = [];
  const failure = { draw: false };
  const factory = {
    name: 'pixel',
    module: () => ({ './pixelWorld': { pixelWorld(canvas) {
      const world = { canvas, draws: 0, disposed: 0, resize() {}, invalidate() {},
        draw() { if (failure.draw) throw new Error('renderer failed'); world.draws++; },
        dispose() { world.disposed++; },
      };
      worlds.push(world);
      return world;
    } } }),
  };
  const settings = { pixelKey: 'pixel-test', pixelOptions: () => ({}) };
  const { createPixelStage } = e.load('pixel.ts', (name) => name === './pixelSettings' ? settings : ({ ...effectMocks(playback, factory)[name] }));
  const stage = createPixelStage();
  stage.setSong(song('A'));
  stage.activate();
  await flush();
  assert.equal(worlds.length, 1);
  assert.equal(e.timers.intervals.size, 1);
  e.env.now = 50;
  e.tickIntervals();
  assert.equal(worlds[0].draws, 1, 'normal live frame is painted by the pump');
  failure.draw = true;
  e.env.now = 84;
  e.tickIntervals();
  assert.equal(worlds[0].disposed, 1);
  assert.equal(e.timers.intervals.size, 0, 'failure must not leave a 33ms pump running');
  assert.equal(playback.listeners.size, 0, 'failure releases the player subscription');
  assert.equal(stage.root.classList.contains('is-failed'), true);
  assert.equal(stage.root.classList.contains('is-on'), false);
  failure.draw = false;
  stage.activate();
  await flush();
  assert.equal(worlds.length, 2, 'watchdog/manual retry creates a fresh renderer');
  assert.equal(e.timers.intervals.size, 1);
  e.env.now = 150;
  e.tickIntervals();
  assert.ok(worlds[1].draws > 0);
  assert.equal(stage.root.classList.contains('is-painted'), true);
  stage.dispose();
});

test('candy stage clears its pump and delayed timer on context loss, then recovers', async () => {
  const e = environment();
  const playback = playbackMock();
  const worlds = [];
  const factory = {
    name: 'candy',
    module: () => ({ './candyWorld': { candyWorld(canvas) {
      const world = { canvas, draws: 0, disposed: 0, resize() {}, clear() {}, invalidate() {},
        draw() { world.draws++; },
        dispose() { world.disposed++; },
      };
      worlds.push(world);
      return world;
    } } }),
  };
  const settings = { usesCover: () => false, candyKey: 'candy-test', candyOptions: () => ({}) };
  const { createCandyStage } = e.load('candy.ts', (name) => name === './candySettings' ? settings : ({ ...effectMocks(playback, factory)[name] }));
  const stage = createCandyStage();
  stage.setSong(song('A'));
  stage.activate();
  await flush();
  assert.equal(worlds.length, 1);
  assert.equal(e.timers.intervals.size, 1);
  e.env.now = 50;
  e.tickIntervals();
  assert.equal(worlds[0].draws, 1);
  const canvas = worlds[0].canvas;
  assert.equal(canvas.parentElement, stage.root);
  canvas.fire('webglcontextlost');
  assert.equal(worlds[0].disposed, 1);
  assert.equal(e.timers.intervals.size, 0, 'context loss must not leave a dead live pump');
  assert.equal(e.timers.timeouts.size, 0, 'failure cancels the deferred teardown timer');
  assert.equal(playback.listeners.size, 0);
  assert.equal(stage.root.classList.contains('is-failed'), true);
  stage.activate();
  await flush();
  assert.equal(worlds.length, 2);
  assert.equal(e.timers.intervals.size, 1);
  e.env.now = 150;
  e.tickIntervals();
  assert.ok(worlds[1].draws > 0);
  assert.equal(stage.root.classList.contains('is-painted'), true);
  stage.dispose();
});

test('clock compensation advances only playing frames and clamps bad delay/rate values', () => {
  const env = environment();
  const clock = env.load('liveOutputClock.ts', () => ({}));
  assert.equal(clock.liveFrameAgeMs(1000, 1160, true), 160);
  assert.equal(clock.liveFrameAgeMs(1000, 1000, false), 0, 'paused frames must not advance');
  assert.equal(clock.liveFrameAgeMs(2000, 1500, true), 0, 'wall clock rollback is not negative age');
  assert.equal(clock.liveFrameAgeMs(0, 99999, true), 1000, 'a stale/corrupt frame cannot leap forward');
  assert.equal(clock.liveFrameAgeMs(undefined, 1500, true), 0);
  assert.equal(clock.liveFrameAgeMs(NaN, 1500, true), 0);
  assert.equal(clock.livePositionAtArrival(10000, 160, 1), 10160);
  assert.equal(clock.livePositionAtArrival(10000, 160, 1.25), 10200);
  assert.equal(clock.livePositionAtArrival(10000, 160, -2), 10000, 'negative rates clamp to zero instead of moving backwards');
  assert.equal(clock.livePositionAtArrival(10000, 0, 1), undefined, 'no age means preserve paused sample');
  assert.equal(clock.livePositionAtArrival('bad', 100, 1), undefined);
});

test('clock high-water releases real backward seeks but ignores a slightly later duplicate snapshot', () => {
  const env = environment();
  const { liveClockJumped } = env.load('liveOutputClock.ts', () => ({}));
  // 实际播放头 10280ms，主窗 seek 到 9000ms：新位置落在高水位后方，必须立即重置。
  assert.equal(liveClockJumped(9000, 10000, 10280), true);
  // 同一播放位置在回退后的下一张快照略晚才到达：只是一个小幅向前更新，不应反复重置。
  assert.equal(liveClockJumped(9100, 9000, 9000), false);
  assert.equal(liveClockJumped(18000, 10000, 10000), true, 'large forward seek');
  assert.equal(liveClockJumped(8000, 10000, 10000), true, 'large backward seek');
});

// 从真实发布器取出一帧（而不是手写测试专用结构），再交给接收端实际使用的
// 到达补偿/首帧锚定函数。这样发布端字段名一旦漂移，回归会直接失败。
function capturePublishedLiveFrame() {
  let wallNow = 1700000000000;
  let perfNow = 100;
  let playerListener = null;
  let posted = null;
  const timeouts = new Map();
  let timerSeq = 0;
  const storage = new Map();
  storage.set('zilux2.lyricFont.mode.am', JSON.stringify({ main: 'Noto Serif SC' }));
  storage.set('zilux2.lyricText.am', JSON.stringify({ fontSize: 72, weight: 700, bold: false, slant: 0, shadow: 0, glow: 0, glowSize: 0, tracking: 0 }));
  const warnings = [];
  const track = { source: 'qq', id: 'A', title: 'A', artist: 'Artist', durationMs: 20000, cover: '' };
  const doc = song('A');
  const state = {
    track, index: 0, queue: [track], positionMs: 10000, durationMs: 20000,
    playing: true, rate: 1.25, loading: false,
    streamInfo: { source: 'qq', id: 'A', requested: 'flac', quality: 'flac', bitrate: 1411, format: 'flac' },
    streamQuality: 'flac',
  };
  const win = {
    localStorage: {
      getItem: (key) => storage.has(key) ? storage.get(key) : null,
      setItem: (key, value) => { storage.set(key, String(value)); },
      removeItem: (key) => { storage.delete(key); },
    },
    chrome: { webview: { postMessage(message) {
      if (message?.type === 'liveLyricsState') posted = message;
    } } },
    setTimeout(fn) { const id = ++timerSeq; timeouts.set(id, fn); return id; },
    clearTimeout(id) { timeouts.delete(id); },
    setInterval() { return 1; },
  };
  const sandbox = {
    window: win, console: { warn(...args) { warnings.push(args.map(String).join(' ')); }, log() {}, error() {} }, exports: {},
    performance: { now: () => perfNow }, Date: { now: () => wallNow },
  };
  const sourceFile = path.join(__dirname, '..', 'src', 'core', 'liveLyricsOutput.ts');
  const source = ts.transpileModule(fs.readFileSync(sourceFile, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const mocks = {
    './settings': {
      getSettings: () => ({ liveLyrics: { enabled: true, width: 960, height: 300, background: 'transparent', solidColor: '#101014' } }),
      onSettingsChange: () => () => {},
    },
    '../ui/player': { onPlayer(fn) { playerListener = fn; return () => {}; }, playerState: () => state },
    '../ui/lyrics': { currentLyricDoc: () => doc, loadLyricDoc: async () => doc, onLyricMatch: () => () => {} },
    './audioTap': { audioSpectrum: () => ({ bands: [0.1, 0.2], level: 0.3 }) },
    './bridge': { host: { onMessage() {} } },
    '../ui/lyricEffectRegistry': { availableLumiereModes: () => ['pixel', 'candy', 'signal', 'flow', 'wenflash', 'overlap', 'text', 'room', 'sakura', 'vinyl', 'huayu', 'am', 'zhiye', 'zhaixing', 'toss', 'kinetic', 'pmv', 'inkflight'].map((id) => ({ id, label: id, hint: '' })) },
  };
  sandbox.require = (name) => mocks[name];
  vm.runInNewContext(source, sandbox, { filename: sourceFile });
  sandbox.exports.installLiveLyricsPublisher();
  assert.equal(typeof playerListener, 'function');
  playerListener(state);
  assert.ok(timeouts.size > 0, 'player update must schedule a live frame');
  for (const fn of [...timeouts.values()]) fn();
  assert.ok(posted, `host must receive the live frame (${warnings.join('; ')})`);
  return { envelope: posted, frame: JSON.parse(JSON.stringify(posted.state)) };
}

function browserSourceHarness(frame, withInitialFrame, overrides = {}) {
  const e = environment();
  const clockApi = e.load('liveOutputClock.ts', () => ({}));
  const plain = (value) => JSON.parse(JSON.stringify(value));
  let wallNow = frame.sentAt + 180;
  let fetches = 0;
  e.sandbox.Date = { now: () => wallNow };
  e.sandbox.getComputedStyle = () => ({ opacity: '0' });
  const storage = new Map();
  const doc = e.doc;
  doc.body = element('body');
  doc.getElementById = () => null;
  doc.querySelectorAll = () => [];
  doc.fonts.ready = Promise.resolve();
  const win = e.sandbox.window;
  const fetchMock = async () => {
    fetches += 1;
    if (fetches === 1 && !withInitialFrame) throw new Error('state endpoint not ready');
    return { ok: true, json: async () => JSON.parse(JSON.stringify(frame)) };
  };
  e.sandbox.fetch = fetchMock;
  Object.assign(win, {
    location: { search: '', pathname: '/live/test-token/', href: 'http://127.0.0.1:48620/live/test-token/' },
    localStorage: {
      getItem: (key) => storage.has(key) ? storage.get(key) : null,
      setItem: (key, value) => { storage.set(key, String(value)); },
      removeItem: (key) => { storage.delete(key); },
    },
    innerWidth: 960, innerHeight: 300,
    requestAnimationFrame: e.sandbox.requestAnimationFrame,
    cancelAnimationFrame: e.sandbox.cancelAnimationFrame,
    fetch: fetchMock,
  });
  const clockWrites = [];
  const appliedTracks = [];
  const appliedStreams = [];
  const hostListeners = [];
  class LyricsView {
    constructor() { this.root = element(); }
    applyExternalDoc(next) { this.doc = next; }
    applyExternalSpectrum(next) { this.spectrum = next; }
    refreshSharedStyle() {}
  }
  const mocks = {
    './liveOutputClock': clockApi,
    // 直播舞台页（OBS / 手机遥控）从同源只读端点装载歌词效果插件；单测里只要确认调用入口存在。
    './lyricEffectRuntime': { initializeLyricEffectPlugins() {}, initializeLiveLyricEffectPlugins() {} },
    './lyricFont': { reloadLyricFont() {}, onLyricFont: () => () => {} },
    '../core/bridge': { host: { ready() {}, onMessage(fn) { hostListeners.push(fn); }, postMessage() {} } },
    './pageLifecycle': { onWindowActivity: () => () => {} },
    '../wallpaper/client': {
      pageImmersiveEnabled: () => false, refreshPageWallpaperSwitches: async () => {},
    },
    '../core/settings': {
      getSettings: () => ({ general: { backgroundLyrics: false }, liveLyrics: { width: 960, height: 300, background: 'transparent', solidColor: '#101014' } }),
      loadSettings: async () => {}, onSettingsChange: () => () => {},
    },
    '../online/client': { initOnline() {}, onlineEndpoint: () => '', onOnlineChange: () => () => {} },
    './bgLyricsCover': {
      BG_BLUR_KEY: 'blur', BG_BLUR_PX: { off: 0, soft: 1, medium: 2, strong: 3 }, BG_COVER_KEY: 'cover',
      BG_FILL_KEY: 'fill', BG_WALL_DIM_KEY: 'dim', BG_WALL_DIM_ALPHA: { off: 0, soft: 0, medium: 0, strong: 0 },
      bgLyricsBlurLevel: () => 'off', bgLyricsWallDim: () => 'off', bgLyricsCoverStyle: () => 'wallpaper',
      bgLyricsFillMode: () => 'edge', effectiveBgLyricsCoverStyle: () => 'wallpaper', lumiereEffectOn: () => false,
    },
    './lyrics': {
      currentLyricDoc: () => null, LyricsView, loadLyricDoc: async () => null,
      reloadSharedLyricSettings() {}, setExternalLyricMode() {}, onLyricMatch: () => () => {},
    },
    './lyricStage': { lumiereMode: () => 'off' },
    './player': {
      applyExternalPlayback(snapshot) {
        if (Object.prototype.hasOwnProperty.call(snapshot, 'positionMs') && snapshot.track === undefined) {
          clockWrites.push({ ...snapshot });
        }
        if (snapshot.track) appliedTracks.push(snapshot.track);
        if (Object.prototype.hasOwnProperty.call(snapshot, 'streamInfo')) appliedStreams.push({ ...snapshot });
      },
      getTransitionTarget: () => null, onPlayer: () => () => {}, peekUpcoming: () => null,
      playerState: () => ({ track: frame.track }), setExternalPlaybackCommandSink() {},
    },
    './crossfadeDeck': { readCrossfadeDebug: () => ({ phase: 'idle', nextTitle: '', bStartFileMs: 0 }) },
    ...overrides,
  };
  const bg = e.load('backgroundLyrics.ts', (name) => mocks[name]);
  return { e, bg, clockApi, clockWrites, appliedTracks, appliedStreams, hostListeners, plain, get fetches() { return fetches; } };
}

test('publisher→browser consumer shares top-level sentAt and compensates a real emitted frame', () => {
  const { envelope, frame } = capturePublishedLiveFrame();
  assert.equal(envelope.type, 'liveLyricsState');
  assert.equal(frame.version, 2);
  assert.ok(Number.isFinite(frame.sentAt));
  assert.equal(frame.sentAt, 1700000000000, 'the capture clock is fixed for this contract fixture');
  assert.equal('sentAtMs' in frame, false, 'there must not be a second top-level timestamp');
  assert.equal('sentAt' in frame.media, false, 'media must not pretend to carry the frame timestamp');
  assert.equal(frame.media.playing, true);
  assert.equal(frame.media.positionMs, 10000);
  assert.equal(frame.media.rate, 1.25);
  assert.equal(frame.media.streamInfo.quality, 'flac', 'publisher must keep the real stream quality for AM badges');
  assert.equal(frame.media.streamQuality, 'flac');
  assert.equal(frame.styles['zilux2.lyricFont.mode.am'], '{"main":"Noto Serif SC"}', 'per-effect fonts must reach the browser source');
  assert.ok(frame.styles['zilux2.lyricText.am'], 'per-effect text settings must reach the browser source');
  assert.equal(frame.styles['zilux2.lyricFont.mode.candy'], null, 'absent per-effect keys must still be explicitly cleared');
  const clock = environment().load('liveOutputClock.ts', () => ({}));
  const receivedAt = frame.sentAt + 180;
  const arrived = clock.liveMediaAtArrival(frame.media, frame.sentAt, receivedAt);
  assert.equal(arrived.positionMs, 10225, '10000 + 180ms × 1.25 must use the frame top-level sentAt');
  assert.equal(frame.media.positionMs, 10000, 'compensation must not mutate the captured wire media (or double-apply)');
  assert.deepEqual(JSON.parse(JSON.stringify(clock.liveClockAtArrival(frame.media, frame.sentAt, receivedAt))), {
    positionMs: 10225, durationMs: 20000, playing: true, transitioning: false,
  });
  const paused = { ...frame.media, playing: false, sentAt: undefined };
  assert.equal(clock.liveMediaAtArrival(paused, frame.sentAt, receivedAt).positionMs, 10000, 'paused frames keep their sampled position');
});

test('desktop lyrics initialize effects and move the wallpaper immediately on mode changes', async () => {
  let initialized = 0;
  let mode = 'text';
  const { e, bg } = browserSourceHarness({ sentAt: 0 }, false, {
    './lyricEffectRuntime': { initializeLyricEffectPlugins() { initialized++; } },
    './lyricStage': { lumiereMode: () => mode },
  });
  const listeners = [];
  const win = e.sandbox.window;
  win.location = new URL('https://zilux2.local/index.html?scene=backgroundLyrics');
  win.addEventListener = (type, fn) => { if (type === 'storage') listeners.push(fn); };
  const wallpaper = element();
  e.doc.body.append(wallpaper);
  e.doc.getElementById = (id) => id === 'wallpaper-root' ? wallpaper : null;
  await bg.bootBackgroundLyricsScene();
  assert.equal(initialized, 1);
  const view = wallpaper.parentElement;
  assert.ok(view.classList.contains('is-background-lyrics'));
  for (const next of ['off', 'am', 'text', 'off']) {
    mode = next;
    for (const listener of listeners) listener({ key: 'zilux2.lumiere' });
    assert.equal(e.doc.documentElement.classList.contains('is-bg-motion'), mode !== 'off');
    assert.equal(wallpaper.parentElement, mode === 'off' ? e.doc.body : view);
  }
});

test('browser source first frame anchors the shared clock before its first clock publication', async () => {
  const { frame } = capturePublishedLiveFrame();
  const h = browserSourceHarness(frame, true);
  await h.bg.bootBackgroundLyricsScene();
  await flush();
  assert.equal(h.fetches, 1);
  assert.equal(h.clockWrites.length, 1, 'boot must publish one real initial clock sample');
  assert.deepEqual(h.plain(h.clockWrites[0]), {
    positionMs: 10225, durationMs: 20000, playing: true, transitioning: false,
  });
  assert.ok(h.clockWrites.every((sample) => !(sample.positionMs === 0 && sample.durationMs === 0 && sample.playing === false)));
  assert.equal(h.appliedTracks.length >= 1 && h.appliedTracks[0].id, 'A');
  assert.equal(h.appliedStreams.at(-1)?.streamInfo?.quality, 'flac', 'first live frame must seed AM stream quality before the view reads it');
  assert.equal(h.appliedStreams.at(-1)?.streamQuality, 'flac');
});

test('browser source never emits a zero placeholder while its initial state request is unavailable', async () => {
  const { frame } = capturePublishedLiveFrame();
  const h = browserSourceHarness(frame, false);
  await h.bg.bootBackgroundLyricsScene();
  await flush();
  assert.equal(h.fetches, 1);
  assert.equal(h.clockWrites.length, 0, 'without a first frame the clock stays unanchored and silent');
  const poll = [...h.e.timers.intervals.values()].find((timer) => timer.ms === 160);
  assert.ok(poll, 'browser source must schedule its first poll');
  await poll.fn();
  await flush();
  assert.equal(h.fetches, 2);
  assert.deepEqual(h.plain(h.clockWrites[0]), {
    positionMs: 10225, durationMs: 20000, playing: true, transitioning: false,
  });
  assert.ok(h.clockWrites.every((sample) => sample.positionMs > 0 && sample.playing === true));
});
