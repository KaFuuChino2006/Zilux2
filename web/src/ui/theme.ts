/**
 * 主题 + 组件样式接口（换肤的唯一入口）。
 *
 * 约定：
 *   1) 颜色 / 圆角 / 阴影 / 动效全部走 CSS 变量（语义令牌），组件类里不写死颜色；
 *   2) 组件类名统一由 `ui.*` 生成，页面只做组合，不自己拼样式名；
 *   3) 新增主题 = 在 THEMES 里加一份令牌，再调 applyTheme()，组件代码零改动。
 *
 * 迁移状态：新页面（首页 / 后续新组件）已全部使用 `ui.*` + 语义令牌；
 * 旧组件里仍有少量写死的 rgba，会在后续迭代里逐个换成令牌（换行为不变）。
 */

import { COLOR_MODES, DEFAULT_SETTINGS, type ColorMode } from '../core/settings';
import {
  DEFAULT_COLOR_SCHEDULE,
  nextColorScheduleTransition,
  normalizeColorSchedule,
  resolveColorScheduleTheme,
  type ColorSchedule,
} from '../core/colorSchedule';

export type ThemeName = 'dark' | 'light';
export type { ColorMode };

export interface Theme {
  name: ThemeName;
  label: string;
  /** 语义令牌 → 值；applyTheme() 会逐个写到 :root */
  tokens: Record<string, string>;
}

const THEME_KEY = 'zilux2.theme';

const TYPE_TOKENS: Record<string, string> = {
  '--font-ui': "'Zilux2 Sans SC', 'PingFang SC', 'Microsoft YaHei', system-ui, sans-serif",
  '--font-num': "'Zilux2 Sans SC', ui-monospace, 'SF Mono', Menlo, monospace",
  '--radius-s': '8px',
  '--radius-m': '14px',
  '--radius-l': '20px',
  '--radius-pill': '999px',
  /* 统一运动令牌（数值与 src/ui/motion.ts 的 MOTION 一致，只在这里改）。 */
  '--motion-instant': '140ms',
  '--motion-quick': '200ms',
  '--motion-fast': '260ms',
  '--motion-base': '420ms',
  '--motion-slow': '620ms',
  '--motion-ease': 'cubic-bezier(.16, .84, .24, 1)',
  '--motion-rise-in': '14px',
  '--motion-rise-out': '10px',
  '--motion-stagger': '18ms',
  /* 旧令牌全部指向运动令牌：全站只有一处真源。 */
  '--ease': 'var(--motion-ease)',
  '--dur-fast': 'var(--motion-fast)',
  '--dur-mid': 'var(--motion-base)',
  '--dur-slow': 'var(--motion-slow)',
  /* 展开/收起（搜索药丸、播放条、面板弹出）：慢档 + 轻微回弹。 */
  '--dur-pop': 'var(--motion-slow)',
  '--ease-pop': 'cubic-bezier(.22, 1.16, .36, 1)',
};

const DARK: Theme = {
  name: 'dark',
  label: '深色',
  tokens: {
    ...TYPE_TOKENS,
    '--bg': '#08090c',
    '--bg-soft': '#0c0e13',
    '--surface': 'rgba(18, 19, 24, 0.72)',
    '--surface-strong': 'rgba(25, 27, 33, 0.94)',
    '--surface-hover': 'rgba(34, 36, 45, 0.92)',
    '--line': 'rgba(255, 255, 255, 0.08)',
    '--line-strong': 'rgba(255, 255, 255, 0.14)',
    '--text': '#f2f3f6',
    '--muted': '#858a95',
    '--accent': '#d98aa4',
    '--accent-soft': 'rgba(217, 138, 164, 0.16)',
    '--accent-strong': '#f2b6c8',
    '--accent-contrast': '#2a1119',
    '--rail-bg': 'rgba(18, 19, 24, 0.58)',
    '--panel': 'rgba(18, 19, 24, 0.72)',
    '--panel-solid': '#121318',
    '--panel-strong': '#252831',
    '--panel-raised': 'rgba(30, 31, 38, 0.86)',
    '--text-soft': '#c3c6ce',
    '--shadow': '0 18px 48px rgba(0, 0, 0, 0.55)',
    '--danger': '#ff6b6b',
    '--ink-rgb': '6 7 10',
    '--overlay-rgb': '255 255 255',
    '--shadow-1': '0 10px 28px rgba(0, 0, 0, 0.34)',
    '--shadow-2': '0 24px 64px rgba(0, 0, 0, 0.5)',
    '--scrim': 'rgba(4, 5, 8, 0.62)',
    /* 歌词页：深色主题用浅字（原设计）；浅色主题换成深字，见 LIGHT 同名令牌 */
    '--lyric-dim': 'rgb(255 255 255 / 0.42)',
    '--lyric-near': 'rgb(255 255 255 / 0.64)',
    '--lyric-active': '#ffffff',
    '--lyric-char': 'rgb(255 255 255 / 0.46)',
    '--lyric-char-active': '#ffffff',
    '--lyric-sung': '#c9942f',
    '--lyric-hot': '#e6a92e',
  },
};

const LIGHT: Theme = {
  name: 'light',
  label: '浅色',
  tokens: {
    ...TYPE_TOKENS,
    '--bg': '#ffffff',
    '--bg-soft': '#ffffff',
    '--surface': 'rgba(255, 255, 255, 0.82)',
    '--surface-strong': 'rgba(255, 255, 255, 0.96)',
    '--surface-hover': 'rgba(255, 255, 255, 0.98)',
    '--line': 'rgba(24, 26, 32, 0.14)',
    '--line-strong': 'rgba(24, 26, 32, 0.24)',
    '--text': '#1b1d23',
    '--muted': '#565c66',
    '--accent': '#cf7590',
    '--accent-soft': 'rgba(207, 117, 144, 0.16)',
    '--accent-strong': '#e39cb0',
    '--accent-contrast': '#fffaf7',
    '--rail-bg': 'rgba(255, 255, 255, 0.62)',
    '--panel': 'rgba(255, 255, 255, 0.74)',
    '--panel-solid': '#ffffff',
    '--panel-strong': '#ffffff',
    '--panel-raised': 'rgba(255, 255, 255, 0.9)',
    '--text-soft': '#3c4149',
    '--shadow': '0 18px 44px rgba(60, 48, 28, 0.16)',
    '--danger': '#d64545',
    '--ink-rgb': '255 255 255',
    '--overlay-rgb': '24 26 32',
    '--shadow-1': '0 10px 26px rgba(40, 33, 20, 0.12)',
    '--shadow-2': '0 24px 60px rgba(40, 33, 20, 0.18)',
    '--scrim': 'rgba(255, 255, 255, 0.72)',
    /* 歌词页（浅色）：浅底上必须用深字，否则「白字压白底」看不清 */
    '--lyric-dim': 'rgb(24 26 32 / 0.62)',
    '--lyric-near': 'rgb(24 26 32 / 0.8)',
    '--lyric-active': '#16181d',
    '--lyric-char': 'rgb(24 26 32 / 0.66)',
    '--lyric-char-active': '#16181d',
    '--lyric-sung': '#9a6a12',
    '--lyric-hot': '#8f5d00',
  },
};

export const THEMES: Record<ThemeName, Theme> = { dark: DARK, light: LIGHT };

/** 读回旧版缓存的主题（只作无宿主/未提供模式时的兼容回退，不再决定三态外观）。 */
function readLegacyTheme(): ThemeName {
  try {
    const saved = localStorage.getItem(THEME_KEY);
    if (saved === 'dark' || saved === 'light') return saved;
  } catch {
    /* localStorage 不可用：用默认值，不抛。 */
  }
  return 'light';
}

function normalizeColorMode(value: unknown, fallback: ColorMode = DEFAULT_SETTINGS.appearance.colorMode): ColorMode {
  return typeof value === 'string' && (COLOR_MODES as readonly string[]).includes(value)
    ? (value as ColorMode)
    : fallback;
}

function prefersDark(): boolean {
  return typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-color-scheme: dark)').matches;
}

/** 当前 Windows 的“应用模式”：深色任务栏不会改变应用，只有“应用使用深色模式”才映射到 dark。 */
export function systemTheme(): ThemeName {
  return prefersDark() ? 'dark' : 'light';
}

/**
 * 把五态偏好解析成实际生效的明暗；纯函数，便于预览/测试注入系统状态与本地时刻。
 * 「自动定时」「跟随日出日落」都按传入时段解析：dayStartTime（日出）起浅色，nightStartTime（日落）起深色；
 * 后者由 main.ts 把设置里缓存的 sunriseTime / sunsetTime 映射进来，未取得时已规范化为 07:00 / 19:00。
 */
export function resolveTheme(
  mode: ColorMode,
  system: ThemeName = systemTheme(),
  schedule: Partial<ColorSchedule> = DEFAULT_COLOR_SCHEDULE,
  now: Date = new Date(),
): ThemeName {
  const normalized = normalizeColorMode(mode);
  if (normalized === 'schedule' || normalized === 'sun') {
    return resolveColorScheduleTheme(now, schedule.dayStartTime, schedule.nightStartTime);
  }
  return normalized === 'system' ? system : normalized;
}

/**
 * 应用实际生效的明暗：写 dataset + 语义令牌，组件样式自动跟随。
 * 显式模式由 setColorMode 管理；这里只写旧的 zilux2.theme 兼容镜像。
 */
export function applyTheme(name: ThemeName): Theme {
  cancelAccentTween();
  const theme = THEMES[name] ?? THEMES.light;
  const root = document.documentElement;
  const previous = root.dataset.theme === 'light' || root.dataset.theme === 'dark' ? root.dataset.theme : null;
  const previousTheme = previous ? THEMES[previous] : null;
  root.dataset.theme = theme.name;
  root.style.colorScheme = theme.name;
  // 上一主题独有的令牌要撤掉，否则切回浅色后会残留深色值（例如选中滑块底色）。
  if (previousTheme && previousTheme !== theme) {
    for (const key of Object.keys(previousTheme.tokens)) {
      if (!(key in theme.tokens)) root.style.removeProperty(key);
    }
  }
  for (const [key, value] of Object.entries(theme.tokens)) {
    root.style.setProperty(key, value);
  }
  // 首帧防闪脚本写过一次内联底色；宿主主题接管后交还给 CSS 的 var(--bg)，自定义控制色也能带动它。
  root.style.removeProperty('background-color');
  // 明暗切换不能把自定义控制色/跟随封面色闪回主题默认色：立即把当前控制色按新主题重算并带入。
  // 仍由 zilux:theme-applied 的订阅方在同一轮事件里刷新目标色；首次尚未选色时不介入。
  if (appliedAccentHex !== null) writeAccentValues(accentTarget(appliedAccentHex));
  try {
    localStorage.setItem(THEME_KEY, theme.name);
  } catch {
    /* 忽略 */
  }
  if (previous !== theme.name) {
    window.dispatchEvent(new CustomEvent('zilux:theme-applied', { detail: { theme: theme.name, previous } }));
  }
  return theme;
}

export interface ThemeState {
  mode: ColorMode;
  /** Windows 当前的明暗（即 mode 为 system 时采用的值）。 */
  system: ThemeName;
  /** 页面最终生效的明暗。 */
  theme: ThemeName;
  /** 不透明的主背景色，供原生窗口边框/首帧同步。 */
  background: string;
}

const themeModeListeners = new Set<(state: ThemeState) => void>();
let activeMode: ColorMode = 'system';
let activeSchedule: ColorSchedule = { ...DEFAULT_COLOR_SCHEDULE };
let systemQuery: MediaQueryList | null = null;
let systemListenerBound = false;
let scheduleWakeBound = false;
let scheduleTimer: ReturnType<typeof setTimeout> | null = null;
let lastEmittedSignature = '';

function desiredThemeState(): ThemeState {
  const system = systemTheme();
  const themeName = resolveTheme(activeMode, system, activeSchedule, new Date());
  const theme = THEMES[themeName] ?? THEMES.light;
  return {
    mode: activeMode,
    system,
    theme: theme.name,
    background: theme.tokens['--bg'] ?? (theme.name === 'dark' ? '#08090c' : '#ffffff'),
  };
}

function transitionMotionAllowed(): boolean {
  if (typeof document === 'undefined' || document.hidden) return false;
  if (typeof document.documentElement.classList?.contains === 'function'
    && document.documentElement.classList.contains('reduce-motion')) return false;
  try {
    if (typeof window !== 'undefined'
      && typeof window.matchMedia === 'function'
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return false;
  } catch {
    /* 测试或旧运行时没有 matchMedia 时按可动画处理。 */
  }
  return typeof (document as Document & { startViewTransition?: unknown }).startViewTransition === 'function';
}

function writeThemeState(state: ThemeState): void {
  applyTheme(state.theme);
  const root = document.documentElement;
  root.dataset.colorMode = state.mode;
}

/**
 * 把新明暗落到 DOM。运行环境支持 View Transitions 时先冻结旧画面，再在回调里换主题令牌，
 * 由浏览器对整页做交叉淡入淡出（壁纸/歌词/输入焦点不受影响）；浏览器会跳过被打断的旧过渡。
 * 无 API、减少动效、窗口在后台时同步硬切，不留下等待中的视觉状态。
 */
function commitThemeState(state: ThemeState, animate: boolean, onApplied?: (applied: ThemeState) => void): void {
  const doc = typeof document !== 'undefined'
    ? document as Document & { startViewTransition?: (update: () => void) => { finished?: Promise<unknown> } }
    : null;
  const current = doc?.documentElement.dataset.theme;
  if (animate && doc?.startViewTransition && current !== state.theme && transitionMotionAllowed()) {
    try {
      const transition = doc.startViewTransition(() => {
        // 过渡排队/跳过期间状态可能又变过：回调执行时仍以最新解析结果为准，避免旧回调回滚。
        const latest = desiredThemeState();
        writeThemeState(latest);
        onApplied?.(latest);
      });
      transition.finished?.catch(() => {
        /* 快速连续切换会让旧过渡 finished 以 Abort 结束，这是正常的替换。 */
      });
      return;
    } catch {
      /* View Transition 启动失败（特殊嵌入/无合成器）时退回同步写入。 */
    }
  }
  writeThemeState(state);
  onApplied?.(state);
}

function clearScheduleTimer(): void {
  if (scheduleTimer !== null) {
    clearTimeout(scheduleTimer);
    scheduleTimer = null;
  }
}

function armScheduleTimer(): void {
  clearScheduleTimer();
  if ((activeMode !== 'schedule' && activeMode !== 'sun') || typeof setTimeout !== 'function') return;
  const now = new Date();
  const next = nextColorScheduleTransition(now, activeSchedule.dayStartTime, activeSchedule.nightStartTime);
  // 多等 60ms，避免定时器早于目标分钟零点醒来后立即原地重排。
  const delay = Math.max(50, Math.min(2_147_000_000, next.at.getTime() - now.getTime() + 60));
  const handle = setTimeout(handleScheduleBoundary, delay) as ReturnType<typeof setTimeout> & { unref?: () => void };
  scheduleTimer = handle;
  // Node 回归测试会真的加载本模块；不让一个未来才触发的定时器吊住测试进程。
  handle.unref?.();
}

function handleScheduleBoundary(): void {
  scheduleTimer = null;
  if (activeMode !== 'schedule' && activeMode !== 'sun') return;
  const before = document.documentElement.dataset.theme;
  const state = desiredThemeState();
  if (before !== state.theme) {
    commitThemeState(state, true, emitTheme);
  }
  armScheduleTimer();
}

/** 睡眠唤醒、从托盘回到前台或系统时间被调整后，不等旧定时器，立即按实际时间校正。 */
function handleScheduleWake(): void {
  if (activeMode !== 'schedule' && activeMode !== 'sun') return;
  clearScheduleTimer();
  handleScheduleBoundary();
}

function emitTheme(state: ThemeState): void {
  const signature = `${state.mode}|${state.theme}|${state.system}|${state.background}`;
  if (signature === lastEmittedSignature) return;
  lastEmittedSignature = signature;
  themeModeListeners.forEach((listener) => {
    try {
      listener(state);
    } catch (err) {
      console.warn('[theme] listener failed', err);
    }
  });
}

/** 订阅三态/系统明暗变化。回调拿到的 background 是该主题的基础底色。 */
export function onThemeChange(listener: (state: ThemeState) => void): () => void {
  themeModeListeners.add(listener);
  return () => themeModeListeners.delete(listener);
}

/** 读取最近一次由主题模块解析的状态。 */
export function getThemeState(): ThemeState {
  return desiredThemeState();
}

export function getColorMode(): ColorMode {
  return activeMode;
}

/** 页面此刻真实的主背景（含自定义控制色混入的底色），供原生 chromeColor 使用。 */
export function currentBackground(): string {
  const live = getComputedStyle(document.documentElement).getPropertyValue('--bg').trim();
  return live || getThemeState().background;
}

/**
 * 切换外观偏好。system 时立即解析 Windows 当前值；schedule 时按本地时间定时切换；
 * 手动 light / dark 会忽略系统切换，直到重新选回 system / schedule。
 * 传入 schedule 时同时更新自动定时的起止时间；实际明暗变化会走整页过渡。
 */
export function setColorMode(mode: ColorMode, schedule?: Partial<ColorSchedule>): ThemeState {
  const nextMode = normalizeColorMode(mode);
  const modeChanged = nextMode !== activeMode;
  const nextSchedule = normalizeColorSchedule(
    schedule?.dayStartTime ?? activeSchedule.dayStartTime,
    schedule?.nightStartTime ?? activeSchedule.nightStartTime,
    activeSchedule,
  );
  const scheduleChanged = nextSchedule.dayStartTime !== activeSchedule.dayStartTime
    || nextSchedule.nightStartTime !== activeSchedule.nightStartTime;
  activeMode = nextMode;
  activeSchedule = nextSchedule;
  const before = document.documentElement.dataset.theme;
  const state = desiredThemeState();
  const notify = (applied: ThemeState): void => {
    if (modeChanged || scheduleChanged || before !== applied.theme) emitTheme(applied);
  };
  // 即使解析出的明暗没变（如 light → system 且系统正好是浅色），偏好本身也变了，通知订阅方。
  commitThemeState(state, before !== state.theme, notify);
  armScheduleTimer();
  return state;
}

function handleSystemThemeChange(): void {
  if (activeMode !== 'system') return;
  const before = document.documentElement.dataset.theme;
  const state = desiredThemeState();
  if (before !== state.theme) {
    commitThemeState(state, true, emitTheme);
  }
}

/**
 * 启动主题：默认从系统开始跟随，并安装 Windows 明暗变化监听。
 * 主入口应在读取设置后传入 appearance.colorMode。
 */
export function initTheme(mode: ColorMode = 'system', schedule?: Partial<ColorSchedule>): ThemeName {
  activeMode = normalizeColorMode(mode);
  activeSchedule = normalizeColorSchedule(
    schedule?.dayStartTime ?? activeSchedule.dayStartTime,
    schedule?.nightStartTime ?? activeSchedule.nightStartTime,
    activeSchedule,
  );
  if (!systemListenerBound && typeof window.matchMedia === 'function') {
    systemQuery = window.matchMedia('(prefers-color-scheme: dark)');
    if (typeof systemQuery.addEventListener === 'function') {
      systemQuery.addEventListener('change', handleSystemThemeChange);
    } else {
      // 老版本 WebView2 只有已废弃的 addListener。
      systemQuery.addListener?.(handleSystemThemeChange);
    }
    systemListenerBound = true;
  }
  if (!scheduleWakeBound) {
    if (typeof document.addEventListener === 'function') {
      document.addEventListener('visibilitychange', () => {
        if (typeof document.hidden === 'boolean' && !document.hidden) handleScheduleWake();
      });
    }
    if (typeof window.addEventListener === 'function') {
      window.addEventListener('focus', handleScheduleWake);
      window.addEventListener('pageshow', handleScheduleWake);
    }
    scheduleWakeBound = true;
  }
  const state = desiredThemeState();
  writeThemeState(state);
  armScheduleTimer();
  return state.theme;
}

export function currentTheme(): ThemeName {
  const value = document.documentElement.dataset.theme;
  return value === 'dark' || value === 'light' ? value : readLegacyTheme();
}

/* -------------------------------------------------------------------------- */
/* 控制色（整站主题色）                                                        */
/* -------------------------------------------------------------------------- */

const ACCENT_KEY = 'zilux2.accentColor';
const FOLLOW_TRACK_KEY = 'zilux2.followTrackAccent';

/** 用户可自定义的「控制色」预设；空串 = 跟随当前主题默认金色。 */
export const ACCENT_PRESETS: ReadonlyArray<{ label: string; color: string }> = [
  { label: '默认粉', color: '' },
  { label: '樱粉', color: '#d98aa4' },
  { label: '薄荷', color: '#5fb99f' },
  { label: '天青', color: '#6f9fd8' },
  { label: '薰衣草', color: '#9182cc' },
  { label: '杏橙', color: '#d69a5e' },
  { label: '朱砂', color: '#d06a63' },
  { label: '青瓷', color: '#5aa8b8' },
];

/** 控制色会覆盖的语义令牌（顺序即声明顺序，重置时按主题令牌还原）。 */
const ACCENT_TOKENS = [
  '--accent',
  '--accent-strong',
  '--accent-soft',
  '--accent-contrast',
  '--bg',
  '--bg-soft',
  '--panel-solid',
] as const;

type Rgb = [number, number, number];

function parseHexRgb(hex: string): Rgb | null {
  const match = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!match) return null;
  const value = Number.parseInt(match[1], 16);
  return [(value >> 16) & 0xff, (value >> 8) & 0xff, value & 0xff];
}

function rgbToHex([r, g, b]: Rgb): string {
  const toHex = (v: number): string => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0');
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

function mixRgb(from: Rgb, to: Rgb, amount: number): Rgb {
  return [from[0] + (to[0] - from[0]) * amount, from[1] + (to[1] - from[1]) * amount, from[2] + (to[2] - from[2]) * amount];
}

function rgbLuma([r, g, b]: Rgb): number {
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
}

/** 读取已保存的控制色（'' = 跟随主题默认）。 */
export function readAccentColor(): string {
  try {
    const raw = localStorage.getItem(ACCENT_KEY) ?? '';
    const rgb = parseHexRgb(raw);
    return rgb ? rgbToHex(rgb) : '';
  } catch {
    return '';
  }
}

/**
 * 是否让整站控制色跟随当前歌曲封面。
 * 默认：老用户装过自定义控制色就保持关闭，不覆盖他的选择；没设过则默认开启。
 */
export function readFollowTrackTheme(): boolean {
  try {
    const raw = localStorage.getItem(FOLLOW_TRACK_KEY);
    if (raw === '1') return true;
    if (raw === '0') return false;
  } catch {
    /* 隐私模式：按默认值走 */
  }
  return readAccentColor() === '';
}

export function writeFollowTrackTheme(on: boolean): void {
  try {
    localStorage.setItem(FOLLOW_TRACK_KEY, on ? '1' : '0');
  } catch {
    /* 忽略写入失败 */
  }
}

/** 保存控制色；传 '' 表示恢复当前主题默认色。 */
export function writeAccentColor(hex: string): void {
  try {
    if (parseHexRgb(hex)) localStorage.setItem(ACCENT_KEY, rgbToHex(parseHexRgb(hex) as Rgb));
    else localStorage.removeItem(ACCENT_KEY);
  } catch {
    /* 忽略隐私模式写入失败 */
  }
}

/**
 * 应用控制色：一个颜色统一驱动按钮/高亮/描边，并给页面底色混一点同色相，
 * 保证整站"同一个控制色"而不会把文字对比度拉坏。
 */
type Rgba = [number, number, number, number];

function parseCssColor(value: string): Rgba | null {
  const hex = parseHexRgb(value);
  if (hex) return [hex[0], hex[1], hex[2], 1];
  const match = /^rgba?\(\s*([0-9.]+)\s*[, ]\s*([0-9.]+)\s*[, ]\s*([0-9.]+)(?:\s*[,/]\s*([0-9.]+))?\s*\)$/i.exec(value.trim());
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3]), match[4] === undefined ? 1 : Number(match[4])];
}

function cssColor(rgba: Rgba, key: string): string {
  const [r, g, b, a] = rgba;
  if (a < 0.999 || key === '--accent-soft') {
    return `rgba(${Math.round(r)}, ${Math.round(g)}, ${Math.round(b)}, ${Number(a.toFixed(3))})`;
  }
  return rgbToHex([r, g, b]);
}

function accentTarget(hex: string): Record<string, string> {
  const theme = THEMES[currentTheme()] ?? THEMES.light;
  const target: Record<string, string> = {};
  const rgb = parseHexRgb(hex);
  if (!rgb) {
    for (const key of ACCENT_TOKENS) target[key] = theme.tokens[key] ?? '';
    return target;
  }
  const light = currentTheme() === 'light';
  const baseBg = parseHexRgb(theme.tokens['--bg'] ?? '#ffffff') ?? [255, 255, 255];
  const baseBgSoft = parseHexRgb(theme.tokens['--bg-soft'] ?? '#ffffff') ?? [255, 255, 255];
  const basePanel = parseHexRgb(theme.tokens['--panel-solid'] ?? '#ffffff') ?? [255, 255, 255];
  const strong = light ? mixRgb(rgb, [255, 255, 255], 0.18) : mixRgb(rgb, [0, 0, 0], 0.18);
  target['--accent'] = rgbToHex(rgb);
  target['--accent-strong'] = rgbToHex(strong);
  target['--accent-soft'] = `rgba(${Math.round(rgb[0])}, ${Math.round(rgb[1])}, ${Math.round(rgb[2])}, 0.18)`;
  target['--accent-contrast'] = rgbLuma(rgb) > 0.62 ? '#1b1d23' : '#fffaf0';
  target['--bg'] = rgbToHex(mixRgb(baseBg, rgb, light ? 0 : 0.12));
  target['--bg-soft'] = rgbToHex(mixRgb(baseBgSoft, rgb, light ? 0 : 0.14));
  target['--panel-solid'] = rgbToHex(mixRgb(basePanel, rgb, light ? 0 : 0.1));
  return target;
}

let accentSeq = 0;
let accentRaf = 0;
/** 当前生效的非空控制色；null 表示跟随主题默认。明暗切换时用它同步带入新主题，避免先闪默认色。 */
let appliedAccentHex: string | null = null;

export function cancelAccentTween(): void {
  accentSeq += 1;
  if (accentRaf) {
    cancelAnimationFrame(accentRaf);
    accentRaf = 0;
  }
}

function writeAccentValues(target: Record<string, string>): void {
  const root = document.documentElement;
  for (const key of ACCENT_TOKENS) {
    const value = target[key];
    if (value) root.style.setProperty(key, value);
  }
}

function writeAccentTokens(target: Record<string, string>): void {
  writeAccentValues(target);
  window.dispatchEvent(new CustomEvent('zilux:accent-applied'));
}

/**
 * 应用控制色。`animate` 为 true 时用 rAF 在 1.1s 内插值所有语义令牌，
 * 而不是让 CSS 变量硬切——切歌时整站颜色是流过去的。
 */
export function applyAccentColor(hex: string, options: { animate?: boolean; durationMs?: number } = {}): void {
  const parsedAccent = parseHexRgb(hex);
  appliedAccentHex = parsedAccent ? rgbToHex(parsedAccent) : null;
  const target = accentTarget(hex);
  const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
  if (!options.animate || reduce || document.hidden) {
    cancelAccentTween();
    writeAccentTokens(target);
    return;
  }
  const root = document.documentElement;
  const computed = getComputedStyle(root);
  const from: Record<string, Rgba> = {};
  for (const key of ACCENT_TOKENS) {
    const parsed = parseCssColor(computed.getPropertyValue(key));
    if (!parsed) {
      cancelAccentTween();
      writeAccentTokens(target);
      return;
    }
    from[key] = parsed;
  }
  // 目标色只解析一次：原来每帧对 7 个令牌重新 parseCssColor，1.1s 里要解析近 500 次。
  const to: Record<string, Rgba> = {};
  for (const key of ACCENT_TOKENS) {
    const parsed = parseCssColor(target[key] ?? '');
    if (parsed) to[key] = parsed;
  }
  cancelAccentTween();
  const seq = accentSeq;
  const start = performance.now();
  const duration = Math.max(240, options.durationMs ?? 1100);
  const tick = (now: number): void => {
    if (seq !== accentSeq) return;
    const raw = Math.min(1, (now - start) / duration);
    const p = raw < 0.5 ? 4 * raw * raw * raw : 1 - Math.pow(-2 * raw + 2, 3) / 2;
    for (const key of ACCENT_TOKENS) {
      const a = from[key];
      const b = to[key];
      if (!b) continue;
      const mixed: Rgba = [a[0] + (b[0] - a[0]) * p, a[1] + (b[1] - a[1]) * p, a[2] + (b[2] - a[2]) * p, a[3] + (b[3] - a[3]) * p];
      root.style.setProperty(key, cssColor(mixed, key));
    }
    if (raw < 1) {
      accentRaf = requestAnimationFrame(tick);
    } else {
      accentRaf = 0;
      writeAccentTokens(target);
    }
  };
  accentRaf = requestAnimationFrame(tick);
}

/* -------------------------------------------------------------------------- */
/* 组件样式接口                                                                */
/* -------------------------------------------------------------------------- */

export function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(' ');
}

type ButtonVariant = 'primary' | 'ghost' | 'icon';
type Size = 'sm' | 'md' | 'lg';

interface ButtonOptions {
  variant?: ButtonVariant;
  size?: Size;
  extra?: string;
}

interface CardOptions {
  interactive?: boolean;
  flat?: boolean;
  extra?: string;
}

/**
 * 组件类名工厂：页面只调用这里的函数，换主题时不需要改页面。
 * 对应样式在 `styles/app.css` 的「组件层」里，全部引用语义令牌。
 */
export const ui = {
  page: (extra?: string): string => cx('ui-page', extra),
  heading: (): string => 'ui-heading',
  sub: (): string => 'ui-sub',
  section: (extra?: string): string => cx('ui-section', extra),
  sectionHead: (): string => 'ui-section-head',
  sectionTitle: (): string => 'ui-section-title',
  sectionMore: (): string => 'ui-section-more',
  card: (options: CardOptions = {}): string =>
    cx('ui-card', options.interactive !== false && 'is-interactive', options.flat && 'is-flat', options.extra),
  entry: (): string => 'ui-entry',
  entryIcon: (): string => 'ui-entry-icon',
  entryBody: (): string => 'ui-entry-body',
  entryTitle: (): string => 'ui-entry-title',
  entrySub: (): string => 'ui-entry-sub',
  btn: (options: ButtonOptions = {}): string =>
    cx('ui-btn', `ui-btn--${options.variant ?? 'ghost'}`, options.size && options.size !== 'md' ? `ui-btn--${options.size}` : '', options.extra),
  chip: (active = false, extra?: string): string => cx('ui-chip', active && 'is-active', extra),
  scroller: (extra?: string): string => cx('ui-scroller', extra),
  tile: (extra?: string): string => cx('ui-tile', extra),
  tileCover: (): string => 'ui-tile-cover',
  tileName: (): string => 'ui-tile-name',
  tileMeta: (): string => 'ui-tile-meta',
  empty: (): string => 'ui-empty',
  row: (current = false): string => cx('ui-row', current && 'is-current'),
  rowCover: (): string => 'ui-row-cover',
  rowBody: (): string => 'ui-row-body',
  rowName: (): string => 'ui-row-name',
  rowMeta: (): string => 'ui-row-meta',
  rowExtra: (): string => 'ui-row-extra',
  iconBox: (): string => 'ui-icon-box',
} as const;

export type Ui = typeof ui;
