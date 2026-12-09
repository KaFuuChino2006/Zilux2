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

export type ThemeName = 'dark' | 'light';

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

/** 读回上次选的主题；没有记录或值非法时回落到浅色（当前默认皮肤）。 */
function readTheme(): ThemeName {
  try {
    const saved = localStorage.getItem(THEME_KEY);
    if (saved === 'dark' || saved === 'light') return saved;
  } catch {
    /* localStorage 不可用：用默认值，不抛。 */
  }
  return 'light';
}

/** 应用主题：写 dataset + 令牌，组件样式自动跟随。 */
export function applyTheme(name: ThemeName): Theme {
  cancelAccentTween();
  const theme = THEMES[name] ?? THEMES.dark;
  const root = document.documentElement;
  root.dataset.theme = theme.name;
  for (const [key, value] of Object.entries(theme.tokens)) {
    root.style.setProperty(key, value);
  }
  try {
    localStorage.setItem(THEME_KEY, theme.name);
  } catch {
    /* 忽略 */
  }
  return theme;
}

export function initTheme(): ThemeName {
  return applyTheme(readTheme()).name;
}

export function currentTheme(): ThemeName {
  return (document.documentElement.dataset.theme as ThemeName | undefined) ?? 'light';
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

export function cancelAccentTween(): void {
  accentSeq += 1;
  if (accentRaf) {
    cancelAnimationFrame(accentRaf);
    accentRaf = 0;
  }
}

function writeAccentTokens(target: Record<string, string>): void {
  const root = document.documentElement;
  for (const key of ACCENT_TOKENS) {
    const value = target[key];
    if (value) root.style.setProperty(key, value);
  }
}

/**
 * 应用控制色。`animate` 为 true 时用 rAF 在 1.1s 内插值所有语义令牌，
 * 而不是让 CSS 变量硬切——切歌时整站颜色是流过去的。
 */
export function applyAccentColor(hex: string, options: { animate?: boolean; durationMs?: number } = {}): void {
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
