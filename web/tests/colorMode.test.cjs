// Run with: node --test web/tests/colorMode.test.cjs
// 主题三态解析、系统跟随、手动覆盖与语义令牌切换的回归测试（不启动浏览器）。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

function harness({
  systemDark = false,
  now = Date.now(),
  viewTransitions = false,
  autoRunTransitions = true,
  reduceMotion = false,
  motionAllowedOnRoot,
} = {}) {
  const source = fs.readFileSync(path.resolve(__dirname, '../src/ui/theme.ts'), 'utf8');
  const js = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  const media = {
    matches: systemDark,
    listeners: [],
    addEventListener(type, listener) { if (type === 'change') this.listeners.push(listener); },
  };
  const storage = new Map();
  const properties = new Map();
  const events = [];
  const root = {
    dataset: {},
    hidden: false,
    classList: {
      contains(name) {
        if (name !== 'reduce-motion') return false;
        return motionAllowedOnRoot === undefined ? reduceMotion : !motionAllowedOnRoot;
      },
    },
    style: {
      colorScheme: '',
      backgroundColor: '',
      setProperty(key, value) { properties.set(key, String(value)); },
      getPropertyValue(key) { return properties.get(key) ?? ''; },
      removeProperty(key) {
        if (key === 'background-color') {
          const had = this.backgroundColor !== '';
          this.backgroundColor = '';
          return had ? '' : '';
        }
        const previous = properties.get(key) ?? '';
        properties.delete(key);
        return previous;
      },
    },
  };
  const localStorage = {
    getItem(key) { return storage.has(key) ? storage.get(key) : null; },
    setItem(key, value) { storage.set(key, String(value)); },
    removeItem(key) { storage.delete(key); },
  };
  class CustomEvent {
    constructor(type, options = {}) { this.type = type; this.detail = options.detail; }
  }
  const window = {
    matchMedia(query) {
      if (query === '(prefers-color-scheme: dark)') return media;
      if (query === '(prefers-reduced-motion: reduce)') return { matches: reduceMotion, addEventListener() {}, addListener() {} };
      return { matches: false, addEventListener() {}, addListener() {} };
    },
    dispatchEvent(event) { events.push(event); return true; },
    _listeners: new Map(),
    addEventListener(type, listener) {
      if (!this._listeners.has(type)) this._listeners.set(type, []);
      this._listeners.get(type).push(listener);
    },
    emit(type) {
      for (const listener of this._listeners.get(type) || []) listener({ type });
    },
  };
  const transitions = [];
  const document = {
    documentElement: root,
    hidden: false,
    addEventListener() {},
  };
  if (viewTransitions) {
    document.startViewTransition = (update) => {
      const entry = { update, ran: false, run() { if (!entry.ran) { entry.ran = true; update(); } } };
      transitions.push(entry);
      if (autoRunTransitions) entry.run();
      return { finished: Promise.resolve() };
    };
  }
  const clock = { now, timers: new Map(), nextTimerId: 1 };
  class MockDate extends Date {
    constructor(...args) {
      super(...(args.length ? args : [clock.now]));
    }
    static now() { return clock.now; }
  }
  const fakeSetTimeout = (fn, delay = 0) => {
    const id = clock.nextTimerId++;
    const handle = { id, fn, at: clock.now + Number(delay), unref() { return handle; }, ref() { return handle; } };
    clock.timers.set(id, handle);
    return handle;
  };
  const fakeClearTimeout = (handle) => {
    if (handle && typeof handle === 'object') clock.timers.delete(handle.id);
  };
  clock.advance = (ms) => {
    const target = clock.now + ms;
    for (;;) {
      const due = [...clock.timers.values()].filter((h) => h.at <= target).sort((a, b) => a.at - b.at || a.id - b.id)[0];
      if (!due) break;
      clock.timers.delete(due.id);
      clock.now = due.at;
      due.fn();
    }
    clock.now = target;
  };
  const sandbox = {
    window, document, localStorage, CustomEvent, console,
    Date: MockDate,
    getComputedStyle: () => root.style,
    cancelAnimationFrame() {}, requestAnimationFrame() { return 1; },
    performance: { now: () => 0 },
    setTimeout: fakeSetTimeout, clearTimeout: fakeClearTimeout,
  };
  vm.createContext(sandbox);
  const module = { exports: {} };
  const scheduleSource = fs.readFileSync(path.resolve(__dirname, '../src/core/colorSchedule.ts'), 'utf8');
  const scheduleJs = ts.transpileModule(scheduleSource, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  const scheduleModule = { exports: {} };
  new vm.Script(`(function(require, module, exports){${scheduleJs}\n})`, { filename: 'colorSchedule.ts' })
    .runInContext(sandbox)(() => { throw new Error('colorSchedule is dependency-free'); }, scheduleModule, scheduleModule.exports);
  const colorSchedule = scheduleModule.exports;
  const fakeRequire = (id) => {
    if (id === '../core/settings') {
      return {
        COLOR_MODES: ['system', 'light', 'dark', 'schedule', 'sun'],
        DEFAULT_SETTINGS: { appearance: { colorMode: 'system' } },
      };
    }
    if (id === '../core/colorSchedule') return colorSchedule;
    throw new Error(`unexpected require: ${id}`);
  };
  const load = new vm.Script(`(function(require, module, exports){${js}\n})`, { filename: 'theme.ts' }).runInContext(sandbox);
  load(fakeRequire, module, module.exports);
  return { theme: module.exports, media, root, storage, properties, events, window, document, transitions, clock, colorSchedule };
}

test('three color modes resolve against the supplied Windows app theme', () => {
  const { theme } = harness();
  assert.equal(theme.resolveTheme('system', 'light'), 'light');
  assert.equal(theme.resolveTheme('system', 'dark'), 'dark');
  assert.equal(theme.resolveTheme('light', 'dark'), 'light');
  assert.equal(theme.resolveTheme('dark', 'light'), 'dark');
  // 非法缓存/旧脚本参数按默认 system 回退，不会把未知字符串写进 DOM。
  assert.equal(theme.resolveTheme('midnight', 'dark'), 'dark');
  assert.equal(theme.resolveTheme(undefined, 'light'), 'light');
});

test('system mode follows Windows changes live and notifies subscribers', () => {
  const { theme, media, root, events } = harness({ systemDark: false });
  assert.equal(theme.initTheme(), 'light');
  assert.equal(root.dataset.theme, 'light');
  assert.equal(root.dataset.colorMode, 'system');
  assert.equal(media.listeners.length, 1, 'must subscribe to prefers-color-scheme');
  const appliedBefore = events.filter((e) => e.type === 'zilux:theme-applied').length;
  const seen = [];
  const unsubscribe = theme.onThemeChange((state) => seen.push(state));

  media.matches = true;
  media.listeners[0]({ matches: true });
  assert.equal(root.dataset.theme, 'dark');
  assert.equal(root.style.colorScheme, 'dark');
  assert.equal(seen.length, 1);
  assert.deepEqual({ ...seen[0] }, { mode: 'system', system: 'dark', theme: 'dark', background: '#08090c' });
  const applied = events.filter((e) => e.type === 'zilux:theme-applied');
  assert.equal(applied.length, appliedBefore + 1);
  assert.equal(applied.at(-1).detail.previous, 'light');

  // 同一个系统值重复上报不应刷屏。
  media.listeners[0]({ matches: true });
  assert.equal(seen.length, 1);
  unsubscribe();
  media.matches = false;
  media.listeners[0]({ matches: false });
  assert.equal(root.dataset.theme, 'light');
  assert.equal(seen.length, 1, 'unsubscribed listener stays silent');
});

test('manual override ignores Windows changes until returning to system', () => {
  const { theme, media, root, events } = harness({ systemDark: false });
  theme.initTheme('system');
  const appliedBefore = events.filter((e) => e.type === 'zilux:theme-applied').length;
  const seen = [];
  theme.onThemeChange((state) => seen.push(state));

  const dark = theme.setColorMode('dark');
  assert.deepEqual({ ...dark }, { mode: 'dark', system: 'light', theme: 'dark', background: '#08090c' });
  assert.equal(root.dataset.theme, 'dark');
  assert.equal(root.dataset.colorMode, 'dark');
  media.matches = true;
  media.listeners[0]({ matches: true });
  assert.equal(root.dataset.theme, 'dark', 'manual dark wins over the system change');

  const light = theme.setColorMode('light');
  assert.equal(light.theme, 'light');
  assert.equal(light.mode, 'light');
  assert.equal(light.system, 'dark');
  assert.equal(seen.length, 2);

  const back = theme.setColorMode('system');
  assert.equal(back.theme, 'dark');
  assert.equal(back.mode, 'system');
  assert.equal(back.background, '#08090c');
  assert.equal(seen.length, 3);
  assert.equal(events.filter((e) => e.type === 'zilux:theme-applied').length, appliedBefore + 3);
  assert.ok(events.length >= 3);
});

test('preference change emits state even when the effective theme stays the same', () => {
  const { theme, root, events } = harness({ systemDark: false });
  theme.initTheme('system');
  const seen = [];
  theme.onThemeChange((state) => seen.push(state));
  const appliedBefore = events.filter((e) => e.type === 'zilux:theme-applied').length;

  const state = theme.setColorMode('light');
  assert.equal(state.theme, 'light');
  assert.equal(seen.length, 1, 'host must learn that colorMode became light');
  assert.equal(root.dataset.colorMode, 'light');
  assert.equal(events.filter((e) => e.type === 'zilux:theme-applied').length, appliedBefore,
    'no redundant theme-applied event when only the preference changes');
});

test('dark and light write complete, contrasting semantic tokens', () => {
  const { theme, root, properties, storage } = harness({ systemDark: false });
  theme.initTheme('light');
  assert.equal(properties.get('--bg'), '#ffffff');
  assert.equal(properties.get('--text'), '#1b1d23');
  assert.equal(properties.get('--panel-solid'), '#ffffff');
  assert.equal(root.style.colorScheme, 'light');
  assert.equal(storage.get('zilux2.theme'), 'light');

  theme.applyTheme('dark');
  assert.equal(root.dataset.theme, 'dark');
  assert.equal(properties.get('--bg'), '#08090c');
  assert.equal(properties.get('--text'), '#f2f3f6');
  assert.equal(properties.get('--panel-solid'), '#121318');
  assert.equal(properties.get('--surface-strong'), 'rgba(25, 27, 33, 0.94)');
  assert.equal(properties.get('--lyric-active'), '#ffffff');
  assert.equal(root.style.colorScheme, 'dark');
  assert.equal(storage.get('zilux2.theme'), 'dark');
  assert.equal(properties.get('--motion-base'), '420ms', 'shared motion token is preserved');
});

test('dark to light drops dark-only tokens and the preload inline background', () => {
  const { theme, root, properties } = harness({ systemDark: true });
  assert.deepEqual(
    Object.keys(theme.THEMES.light.tokens).sort(),
    Object.keys(theme.THEMES.dark.tokens).sort(),
    'both themes must define the same semantic token set',
  );
  // index.html 在首帧前写过内联底色；系统深色启动后再选浅色，这个值不能留下。
  root.style.backgroundColor = '#08090c';
  theme.initTheme('system');
  assert.equal(properties.get('--panel-strong'), '#252831');
  assert.equal(root.style.backgroundColor, '');

  root.style.backgroundColor = '#08090c';
  theme.setColorMode('light');
  assert.equal(root.dataset.theme, 'light');
  assert.equal(properties.get('--panel-strong'), '#ffffff', 'light selection thumbs use the solid light token');
  assert.equal(properties.get('--bg'), '#ffffff');
  assert.equal(root.style.backgroundColor, '', 'stale preload background is cleared when light takes over');

  // 将来新增只在单主题出现的令牌时，也要在切主题时清掉旧值。
  theme.THEMES.light.tokens['--test-only-light'] = '#abcdef';
  theme.THEMES.dark.tokens['--test-only-dark'] = '#123456';
  theme.applyTheme('dark');
  assert.equal(properties.has('--test-only-light'), false);
  theme.applyTheme('light');
  assert.equal(properties.has('--test-only-dark'), false);
});

test('getThemeState and currentBackground report the resolved theme', () => {
  const { theme } = harness({ systemDark: true });
  theme.initTheme('system');
  assert.deepEqual({ ...theme.getThemeState() }, { mode: 'system', system: 'dark', theme: 'dark', background: '#08090c' });
  assert.equal(theme.currentBackground(), '#08090c');
  assert.equal(theme.getColorMode(), 'system');
  theme.setColorMode('light');
  assert.equal(theme.currentBackground(), '#ffffff');
  assert.equal(theme.currentTheme(), 'light');
});

test('theme changes carry a custom accent synchronously instead of flashing the default accent', () => {
  const { theme, root, properties, events } = harness({ systemDark: false });
  theme.initTheme('light');
  theme.applyAccentColor('#00b894');
  assert.equal(properties.get('--accent'), '#00b894');
  const accentEvents = events.filter((e) => e.type === 'zilux:accent-applied').length;

  theme.applyTheme('dark');
  assert.equal(root.dataset.theme, 'dark');
  assert.equal(properties.get('--accent'), '#00b894', 'custom control color survives the handoff');
  assert.notEqual(properties.get('--bg'), '#08090c', 'base background is mixed from the carried accent for the new palette');
  assert.equal(events.filter((e) => e.type === 'zilux:accent-applied').length, accentEvents,
    'handoff rides the theme event, without an extra accent-applied notification');

  theme.applyTheme('light');
  assert.equal(root.dataset.theme, 'light');
  assert.equal(properties.get('--accent'), '#00b894', 'switching back also keeps the custom accent');

  // 显式恢复默认控制色后，明暗切换继续使用各主题自己的默认强调色。
  theme.applyAccentColor('');
  theme.applyTheme('dark');
  assert.equal(properties.get('--accent'), '#d98aa4');
  theme.applyTheme('light');
  assert.equal(properties.get('--accent'), '#cf7590');
});

test('schedule mode resolves local daytime, night and cross-midnight windows', () => {
  const { theme } = harness();
  const dayNight = { dayStartTime: '07:00', nightStartTime: '19:00' };
  const at = (h, m) => new Date(2026, 11, 15, h, m, 0, 0);
  assert.equal(theme.resolveTheme('schedule', 'dark', dayNight, at(6, 59)), 'dark');
  assert.equal(theme.resolveTheme('schedule', 'dark', dayNight, at(7, 0)), 'light');
  assert.equal(theme.resolveTheme('schedule', 'dark', dayNight, at(18, 59)), 'light');
  assert.equal(theme.resolveTheme('schedule', 'dark', dayNight, at(19, 0)), 'dark');
  assert.equal(theme.resolveTheme('schedule', 'light', dayNight, at(23, 59)), 'dark');

  // 浅色开始晚于深色开始时，浅色时段跨过午夜：20:00 → 次日 06:00。
  const crossMidnight = { dayStartTime: '20:00', nightStartTime: '06:00' };
  assert.equal(theme.resolveTheme('schedule', 'dark', crossMidnight, at(5, 59)), 'light');
  assert.equal(theme.resolveTheme('schedule', 'dark', crossMidnight, at(6, 0)), 'dark');
  assert.equal(theme.resolveTheme('schedule', 'dark', crossMidnight, at(19, 59)), 'dark');
  assert.equal(theme.resolveTheme('schedule', 'dark', crossMidnight, at(20, 0)), 'light');
  assert.equal(theme.resolveTheme('schedule', 'dark', crossMidnight, at(0, 0)), 'light');
  // 自动定时不受 Windows 当前是深是浅影响。
  assert.equal(theme.resolveTheme('schedule', 'light', dayNight, at(21, 0)), 'dark');
});

test('schedule clock parsing, normalization, next transition and countdown are defensive', () => {
  const { colorSchedule: s } = harness();
  assert.equal(s.parseClockMinutes('00:00'), 0);
  assert.equal(s.parseClockMinutes('7:05'), 425);
  assert.equal(s.parseClockMinutes('24:00'), null);
  assert.equal(s.parseClockMinutes('12:60'), null);
  assert.equal(s.parseClockMinutes('abc'), null);
  assert.equal(s.formatClockMinutes(1441), '00:01');
  assert.deepEqual({ ...s.normalizeColorSchedule('6:30', '22:15') }, { dayStartTime: '06:30', nightStartTime: '22:15' });
  assert.deepEqual({ ...s.normalizeColorSchedule('25:00', '22:15') }, { dayStartTime: '07:00', nightStartTime: '22:15' });
  assert.deepEqual({ ...s.normalizeColorSchedule('08:00', '08:00') }, { dayStartTime: '07:00', nightStartTime: '19:00' });
  assert.deepEqual({ ...s.normalizeColorSchedule('bad', 'bad') }, { dayStartTime: '07:00', nightStartTime: '19:00' });
  assert.deepEqual(
    { ...s.normalizeColorSchedule('10:00', 'bad', { dayStartTime: '09:00', nightStartTime: '21:00' }) },
    { dayStartTime: '10:00', nightStartTime: '21:00' },
  );

  const nextMorning = s.nextColorScheduleTransition(new Date(2026, 11, 15, 21, 30), '07:00', '19:00');
  assert.equal(nextMorning.theme, 'light');
  assert.equal(nextMorning.at.getTime(), new Date(2026, 11, 16, 7, 0).getTime());
  // 恰逢切换边界（即 now 不早于候选）时顺延到下一天，不在原地空转。
  const exact = s.nextColorScheduleTransition(new Date(2026, 11, 15, 19, 0), '07:00', '19:00');
  assert.equal(exact.theme, 'light');
  assert.equal(exact.at.getTime(), new Date(2026, 11, 16, 7, 0).getTime());
  const nextDaylight = s.nextColorScheduleTransition(new Date(2026, 11, 15, 6, 59), '07:00', '19:00');
  assert.equal(nextDaylight.theme, 'light');
  assert.equal(nextDaylight.at.getTime(), new Date(2026, 11, 15, 7, 0).getTime());
  const nextNight = s.nextColorScheduleTransition(new Date(2026, 11, 15, 12, 0), '07:00', '19:00');
  assert.equal(nextNight.theme, 'dark');
  assert.equal(nextNight.at.getTime(), new Date(2026, 11, 15, 19, 0).getTime());
  assert.equal(s.formatScheduleCountdown(0), '不到 1 分钟');
  assert.equal(s.formatScheduleCountdown(15_000), '1 分钟');
  assert.equal(s.formatScheduleCountdown(12 * 60_000), '12 分钟');
  assert.equal(s.formatScheduleCountdown((7 * 60 + 42) * 60_000), '7 小时 42 分钟');
});

test('scheduled boundary switches the theme automatically and arms the next boundary', () => {
  const { theme, root, events, clock, window } = harness({
    now: new Date(2026, 11, 15, 18, 59, 59, 950).getTime(),
  });
  const seen = [];
  theme.onThemeChange((state) => seen.push({ ...state }));
  assert.equal(theme.initTheme('schedule', { dayStartTime: '07:00', nightStartTime: '19:00' }), 'light');
  assert.equal(root.dataset.colorMode, 'schedule');
  assert.equal(clock.timers.size, 1, 'must arm one timer for the next boundary');
  const firstTimer = [...clock.timers.values()][0];
  assert.ok(firstTimer.at >= new Date(2026, 11, 15, 19, 0, 0, 60).getTime(), 'timer waits until just after 19:00');

  clock.advance(109);
  assert.equal(root.dataset.theme, 'light', 'must not flip before the boundary');
  clock.advance(1);
  assert.equal(root.dataset.theme, 'dark');
  assert.equal(root.dataset.colorMode, 'schedule');
  assert.equal(seen.length, 1);
  assert.deepEqual(seen[0], { mode: 'schedule', system: 'light', theme: 'dark', background: '#08090c' });
  assert.equal(events.filter((e) => e.type === 'zilux:theme-applied').at(-1).detail.previous, 'light');
  assert.equal(clock.timers.size, 1, 'the next morning boundary is armed after firing');
  assert.ok([...clock.timers.values()][0].at >= new Date(2026, 11, 16, 7, 0, 0, 60).getTime());

  // 久置后唤醒（错过定时器）：立即按真实本地时刻校正，不等到明天。
  clock.now = new Date(2026, 11, 16, 7, 0, 5).getTime();
  window.emit('focus');
  assert.equal(root.dataset.theme, 'light', 'focusing the app catches up a missed boundary');
  assert.equal(seen.at(-1).theme, 'light');
  assert.equal(clock.timers.size, 1);

  // 切到固定手动模式必须取消定时器，不再被时间表影响。
  theme.setColorMode('light');
  assert.equal(clock.timers.size, 0);
});

test('changing schedule times while in schedule mode applies immediately and re-arms', () => {
  const { theme, root, clock, window } = harness({
    now: new Date(2026, 11, 15, 20, 0, 0).getTime(),
  });
  assert.equal(theme.initTheme('schedule', { dayStartTime: '07:00', nightStartTime: '19:00' }), 'dark');
  // 用户把浅色开始提前到 20:00：当前正处浅色时段（跨午夜），立刻变浅。
  const state = theme.setColorMode('schedule', { dayStartTime: '20:00', nightStartTime: '06:00' });
  assert.equal(state.theme, 'light');
  assert.equal(root.dataset.theme, 'light');
  assert.equal(clock.timers.size, 1);
  assert.equal([...clock.timers.values()][0].at, new Date(2026, 11, 16, 6, 0, 0, 60).getTime());
  // 仅系统明暗改变时 schedule 不跟随 Windows。
  clock.now = new Date(2026, 11, 15, 20, 30, 0).getTime();
  window.emit('pageshow');
  assert.equal(root.dataset.theme, 'light');
});

test('sun mode follows cached sunrise and sunset, crosses both boundaries and re-arms after midnight', () => {
  const { theme, root, events, clock, window } = harness({
    now: new Date(2026, 11, 15, 17, 48, 0).getTime() - 1,
  });
  const seen = [];
  theme.onThemeChange((state) => seen.push({ ...state }));
  assert.equal(theme.initTheme('sun', { dayStartTime: '07:12', nightStartTime: '17:48' }), 'light');
  assert.equal(root.dataset.colorMode, 'sun');
  assert.equal(clock.timers.size, 1, 'one timer armed for today’s sunset');
  const sunsetTimer = [...clock.timers.values()][0];
  assert.ok(sunsetTimer.at >= new Date(2026, 11, 15, 17, 48, 0, 60).getTime());

  clock.advance(60);
  assert.equal(root.dataset.theme, 'light', 'must not flip before the boundary grace has elapsed');
  clock.advance(1);
  assert.equal(root.dataset.theme, 'dark', 'sunset turns the page dark');
  assert.equal(root.dataset.colorMode, 'sun');
  assert.equal(seen.length, 1);
  assert.deepEqual(seen[0], { mode: 'sun', system: 'light', theme: 'dark', background: '#08090c' });
  assert.equal(events.filter((e) => e.type === 'zilux:theme-applied').at(-1).detail.previous, 'light');
  assert.equal(clock.timers.size, 1, 'next sunrise is armed across midnight');
  assert.ok([...clock.timers.values()][0].at >= new Date(2026, 11, 16, 7, 12, 0, 60).getTime());

  // 休眠错过日出后重新聚焦：立即按缓存的明日/今日时刻校正，不跟随 Windows 明暗。
  clock.now = new Date(2026, 11, 16, 7, 12, 5).getTime();
  window.emit('focus');
  assert.equal(root.dataset.theme, 'light', 'sunrise turns the page back to light');
  assert.equal(seen.at(-1).mode, 'sun');
  assert.equal(seen.at(-1).theme, 'light');
  theme.setColorMode('dark');
  assert.equal(clock.timers.size, 0, 'manual mode cancels solar timers');
});

test('sun mode applies refreshed forecast times immediately and normalizes invalid pairs', () => {
  const { theme, root, clock } = harness({ now: new Date(2026, 11, 15, 18, 50).getTime() });
  assert.equal(theme.initTheme('sun', { dayStartTime: '06:45', nightStartTime: '18:30' }), 'dark', '18:50 is after the cached sunset');
  const refreshed = theme.setColorMode('sun', { dayStartTime: '06:45', nightStartTime: '18:30' });
  assert.equal(refreshed.theme, 'dark');
  assert.equal([...clock.timers.values()][0].at, new Date(2026, 11, 16, 6, 45, 0, 60).getTime());

  // 新缓存把日落改到 19:05：已过 19:05 时应立即变深，尚未到时仍保持浅色。
  clock.now = new Date(2026, 11, 15, 19, 4, 0).getTime();
  assert.equal(theme.setColorMode('sun', { dayStartTime: '06:45', nightStartTime: '19:05' }).theme, 'light');
  clock.now = new Date(2026, 11, 15, 19, 5, 0).getTime();
  assert.equal(theme.setColorMode('sun', { dayStartTime: '06:45', nightStartTime: '19:05' }).theme, 'dark');
  // 缺一/非法/相等时回退到 07:00–19:00，白天为浅色且不会安装坏定时器。
  clock.now = new Date(2026, 11, 15, 12, 0, 0).getTime();
  assert.equal(theme.setColorMode('sun', { dayStartTime: 'bad', nightStartTime: '19:00' }).theme, 'light');
  assert.equal([...clock.timers.values()][0].at, new Date(2026, 11, 15, 19, 0, 0, 60).getTime());
  assert.equal(theme.setColorMode('sun', { dayStartTime: '08:00', nightStartTime: '08:00' }).theme, 'light');
  assert.equal([...clock.timers.values()][0].at, new Date(2026, 11, 15, 19, 0, 0, 60).getTime());
  assert.equal(root.dataset.colorMode, 'sun');
});

test('real theme changes go through a View Transition, while reduce-motion and hidden fall back to instant', () => {
  const normal = harness({
    viewTransitions: true,
    autoRunTransitions: false,
    now: new Date(2026, 11, 15, 20, 0).getTime(),
  });
  const seen = [];
  normal.theme.onThemeChange((state) => seen.push({ ...state }));
  normal.theme.initTheme('light');
  const switched = normal.theme.setColorMode('dark');
  assert.equal(switched.theme, 'dark');
  assert.equal(normal.transitions.length, 1, 'one page-level transition is requested');
  assert.equal(normal.root.dataset.theme, 'light', 'old frame is held until the browser runs the update callback');
  assert.equal(seen.length, 0);
  normal.transitions[0].run();
  assert.equal(normal.root.dataset.theme, 'dark');
  assert.equal(seen.length, 1);
  assert.equal(seen[0].theme, 'dark');
  // 偏好变了但实际明暗没变：不空跑过渡。
  normal.theme.setColorMode('schedule', { dayStartTime: '07:00', nightStartTime: '19:00' });
  assert.equal(normal.transitions.length, 1);
  normal.theme.setColorMode('dark');
  assert.equal(normal.transitions.length, 1);

  const reduced = harness({ viewTransitions: true, reduceMotion: true });
  reduced.theme.initTheme('light');
  reduced.theme.setColorMode('dark');
  assert.equal(reduced.transitions.length, 0, 'prefers-reduced-motion skips the crossfade');
  assert.equal(reduced.root.dataset.theme, 'dark', 'reduced motion applies synchronously');

  const classReduced = harness({ viewTransitions: true, motionAllowedOnRoot: false });
  classReduced.theme.initTheme('light');
  classReduced.theme.setColorMode('dark');
  assert.equal(classReduced.transitions.length, 0, 'the app reduce-motion class also skips the crossfade');
  assert.equal(classReduced.root.dataset.theme, 'dark');

  const hidden = harness({ viewTransitions: true });
  hidden.document.hidden = true;
  hidden.theme.initTheme('light');
  hidden.theme.setColorMode('dark');
  assert.equal(hidden.transitions.length, 0, 'background windows switch instantly');
  assert.equal(hidden.root.dataset.theme, 'dark');
});

test('a pending theme transition reports the latest state when the user reverses the switch', () => {
  const ctx = harness({
    viewTransitions: true,
    autoRunTransitions: false,
    now: new Date(2026, 11, 15, 20, 0).getTime(),
  });
  const seen = [];
  ctx.theme.onThemeChange((state) => seen.push({ mode: state.mode, theme: state.theme }));
  ctx.theme.initTheme('light');
  ctx.theme.setColorMode('dark');
  assert.equal(ctx.transitions.length, 1);
  assert.equal(ctx.root.dataset.theme, 'light', 'first transition still holds the old frame');

  // 淡入尚未开始就切回浅色：DOM 已是浅色，晚到的旧过渡回调不得再把深色状态报给宿主。
  ctx.theme.setColorMode('light');
  assert.equal(ctx.root.dataset.theme, 'light');
  assert.deepEqual(seen.at(-1), { mode: 'light', theme: 'light' });
  ctx.transitions[0].run();
  assert.equal(ctx.root.dataset.theme, 'light');
  assert.deepEqual(seen.at(-1), { mode: 'light', theme: 'light' });
  assert.equal(seen.some((state) => state.theme === 'dark'), false);
});

test('theme transition stylesheet has a full-page crossfade that honors reduced motion', () => {
  const css = fs.readFileSync(path.resolve(__dirname, '../src/styles/theme-modes.css'), 'utf8');
  assert.match(css, /::view-transition-new\(root\)\s*\{[^}]*zilux-theme-reveal\s+560ms/s);
  assert.match(css, /@keyframes zilux-theme-reveal\s*\{[\s\S]*?from\s*\{\s*opacity:\s*0;[\s\S]*?to\s*\{\s*opacity:\s*1;/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)\s*\{\s*::view-transition-new\(root\)\s*\{\s*animation-duration:\s*0\.001ms;/);
});

test('first-paint preload resolves a saved automatic schedule before theme.ts loads', () => {
  const html = fs.readFileSync(path.resolve(__dirname, '../index.html'), 'utf8');
  const script = /<script>\s*([\s\S]*?)<\/script>/.exec(html);
  assert.ok(script, 'inline first-paint script must exist');

  const preload = (now, appearance, systemDark = false) => {
    const root = { dataset: {}, style: {} };
    class FrozenDate extends Date {
      constructor(...args) {
        super(...(args.length ? args : [now]));
      }
    }
    vm.runInNewContext(script[1], {
      Date: FrozenDate,
      document: { documentElement: root },
      window: { matchMedia: () => ({ matches: systemDark }) },
      localStorage: {
        getItem: (key) => (key === 'zilux2.settings' ? JSON.stringify({ appearance }) : null),
      },
    });
    return root;
  };
  const at = (hours, minutes) => new Date(2026, 11, 15, hours, minutes).getTime();

  // 系统是浅色、夜晚定时应为深色：首帧不能再先画成浅色。
  const night = preload(at(20, 0), { colorMode: 'schedule', dayStartTime: '07:00', nightStartTime: '19:00' });
  assert.equal(night.dataset.colorMode, 'schedule');
  assert.equal(night.dataset.theme, 'dark');
  assert.equal(night.style.colorScheme, 'dark');
  assert.equal(night.style.backgroundColor, '#08090c');

  const day = preload(at(12, 30), { colorMode: 'schedule', dayStartTime: '07:00', nightStartTime: '19:00' }, true);
  assert.equal(day.dataset.theme, 'light');
  assert.equal(day.style.colorScheme, 'light');
  assert.equal(day.style.backgroundColor, '#ffffff');

  const crossed = { colorMode: 'schedule', dayStartTime: '20:00', nightStartTime: '06:00' };
  assert.equal(preload(at(21, 0), crossed).dataset.theme, 'light');
  assert.equal(preload(at(5, 59), crossed).dataset.theme, 'light');
  assert.equal(preload(at(6, 0), crossed).dataset.theme, 'dark');

  // 非法/相等时间与运行时规范化一致：首帧按安全默认时段判断。
  assert.equal(preload(at(20, 0), { colorMode: 'schedule', dayStartTime: '19:00', nightStartTime: '19:00' }).dataset.theme, 'dark');
  assert.equal(preload(at(7, 30), { colorMode: 'schedule', dayStartTime: 'bad', nightStartTime: '08:00' }).dataset.theme, 'light');
  // 日出日落模式：首帧按缓存日出/日落判断，缺字段或非成对时回退默认时段。
  const winterSun = { colorMode: 'sun', sunriseTime: '07:12', sunsetTime: '17:48' };
  assert.equal(preload(at(12, 0), winterSun, true).dataset.theme, 'light');
  assert.equal(preload(at(18, 0), winterSun).dataset.theme, 'dark');
  assert.equal(preload(at(18, 0), winterSun).dataset.colorMode, 'sun');
  assert.equal(preload(at(20, 0), { colorMode: 'sun', sunriseTime: '06:00', sunsetTime: 'bad' }).dataset.theme, 'dark', 'incomplete cache falls back to the default 07:00–19:00 window');
  assert.equal(preload(at(7, 30), { colorMode: 'sun', sunriseTime: '06:00' }).dataset.theme, 'light', 'incomplete cache falls back to the default 07:00 sunrise');
  // 固定深色/浅色和跟随系统仍保持原语义。
  assert.equal(preload(at(12, 0), { colorMode: 'dark' }).dataset.theme, 'dark');
  assert.equal(preload(at(23, 0), { colorMode: 'system' }, true).dataset.theme, 'dark');
});
