export const tossKey = 'zilux2.toss.settings';
export const tossEvent = 'zilux2:toss-settings';

/** 字面风格：金属环境反射色板 + 倒角、外发光与虹彩颜色。 */
export interface TossMetal {
  pearl?: boolean;
  name: string;
  swatch: string;
  /** 字面环境反射渐变（位置 0–1 + 颜色）。 */
  metal: ReadonlyArray<readonly [number, string]>;
  /** 字面泛白 wash（rgba）。 */
  wash: string;
  /** 浮雕受光面的高光色。 */
  edge: string;
  /** 浮雕背光面的阴影响色。 */
  shade: string;
  /** 镜面点状高光色。 */
  spec: string;
  /** 轮廓边缘光色。 */
  rim: string;
  /** 字后外发光色。 */
  glow: string;
  /** 立体厚度 / 投影色。 */
  depth: string;
  /** 虹彩三色：青 / 品 / 暖（跟随封面时会插入封面主色）。 */
  irid: readonly [string, string, string];
  /** 未跟随封面时的默认点缀主色。 */
  accent: string;
}

const legacyMetals: readonly TossMetal[] = [
  {
    name: '液态铬银',
    swatch: 'linear-gradient(125deg,#50688f,#f6fbff 34%,#34465f 52%,#fff4e2 70%,#9fb6d6)',
    metal: [[0, '#4d658c'], [.11, '#b9cfea'], [.23, '#f7fcff'], [.35, '#8ba6ca'], [.43, '#2e3f58'],
      [.495, '#c9dbf2'], [.54, '#ffffff'], [.61, '#f4e9d8'], [.72, '#a7bcd9'], [.84, '#415776'],
      [.93, '#cfe1f5'], [1, '#fbfdff']],
    wash: 'rgba(240,248,255,0.16)', edge: '#ffffff', shade: '#0a1630', spec: '#ffffff',
    rim: '#d6edff', glow: '#8ecbff', depth: '#17253d', irid: ['#6fe6ff', '#b48cff', '#ffc27a'], accent: '#8fd0ff',
  },
  {
    name: '香槟金',
    swatch: 'linear-gradient(125deg,#5c421f,#ffe08a 34%,#4a3212 54%,#fff8df 72%,#d7a447)',
    metal: [[0, '#5a401d'], [.12, '#d6a247'], [.24, '#fff2c2'], [.36, '#b7832e'], [.44, '#452e10'],
      [.505, '#ffdc84'], [.55, '#fffdf0'], [.63, '#f4cd7a'], [.75, '#ad7c2a'], [.87, '#593e16'],
      [.95, '#ffe6a4'], [1, '#fff8de']],
    wash: 'rgba(255,240,205,0.18)', edge: '#fff6d8', shade: '#332009', spec: '#fffdf5',
    rim: '#ffe8b2', glow: '#ffc266', depth: '#3a260c', irid: ['#ffd36e', '#ff9d6c', '#ffe9b8'], accent: '#ffd88a',
  },
  {
    name: '玫瑰金',
    swatch: 'linear-gradient(125deg,#6f4654,#ffc9bd 34%,#4e2c3a 54%,#fffaf5 72%,#e7a9a8)',
    metal: [[0, '#6b4351'], [.12, '#e7a9a8'], [.24, '#fff2ed'], [.36, '#c87f7c'], [.44, '#472735'],
      [.505, '#ffc5b9'], [.55, '#fffaf5'], [.63, '#f2b0a8'], [.75, '#ac6868'], [.87, '#55313f'],
      [.95, '#ffd6c8'], [1, '#fff5ee']],
    wash: 'rgba(255,235,225,0.18)', edge: '#fff3ec', shade: '#331420', spec: '#fffaf7',
    rim: '#ffd2c3', glow: '#ff8fa2', depth: '#3d1a28', irid: ['#ffb3c2', '#ffcf9f', '#d9b8ff'], accent: '#ffb9b0',
  },
  {
    name: '极光虹彩',
    swatch: 'linear-gradient(125deg,#1f6f7d,#5fe0c7 30%,#c4b8ff 58%,#ff8fd8 80%,#e8fff7)',
    metal: [[0, '#1c6a78'], [.12, '#5fe0c7'], [.24, '#e8fff7'], [.36, '#46b6c8'], [.44, '#1c3a70'],
      [.505, '#9bf4e6'], [.55, '#ffffff'], [.63, '#c2b5ff'], [.75, '#7ed4ff'], [.87, '#2a5787'],
      [.95, '#d8fff8'], [1, '#f7fffc']],
    wash: 'rgba(230,255,250,0.16)', edge: '#f2fffb', shade: '#0a2433', spec: '#ffffff',
    rim: '#b6fff0', glow: '#6effdd', depth: '#112e42', irid: ['#6fffe0', '#8a7dff', '#ff8fd8'], accent: '#8df5e0',
  },
  {
    name: '暗夜霓虹',
    swatch: 'linear-gradient(125deg,#121737,#2f48b8 30%,#7fe7ff 52%,#a07bff 74%,#141b46)',
    metal: [[0, '#11163a'], [.14, '#2f48b8'], [.26, '#7fe7ff'], [.38, '#243a8a'], [.45, '#0a0f2c'],
      [.51, '#56edff'], [.55, '#f2fdff'], [.63, '#9f7bff'], [.75, '#4a6aff'], [.87, '#131a44'],
      [.95, '#d2ebff'], [1, '#9da6ff']],
    wash: 'rgba(190,225,255,0.12)', edge: '#d6f6ff', shade: '#04071a', spec: '#ffffff',
    rim: '#7af3ff', glow: '#7d85ff', depth: '#090f2c', irid: ['#5ff0ff', '#ff6bd6', '#b18cff'], accent: '#8aa8ff',
  },
];

export const tossMetals: readonly TossMetal[] = [
  {
    name: '月白珠光', pearl: true,
    swatch: 'linear-gradient(130deg,#8fabc9,#f5fbff 42%,#fff4da 70%,#b9d4ed)',
    metal: [[0, '#ffffff'], [.52, '#f4f7ff'], [1, '#b7cbe3']],
    wash: '#fffbef', edge: '#ffffff', shade: '#10172e', spec: '#fff9eb',
    rim: '#e7f1ff', glow: '#c3dbff', depth: '#151a33', irid: ['#b0d9ff','#eee4ff','#ffeacd'], accent: '#ffdfa9',
  },
  ...legacyMetals.slice(1),
  legacyMetals[0],
];

export function tossMetal(index: number): TossMetal {
  return tossMetals[Math.max(0, Math.min(tossMetals.length - 1, Math.round(index)))] ?? tossMetals[0];
}

// Label, initial value, minimum, maximum, step, displayed unit.
export const sliders = {
  bgBlur: ['背景模糊', 68, 0, 140, 2, 'px'],
  bgBright: ['背景亮度', 76, 20, 150, 2, '%'],
  bgDim: ['背景压暗', 34, 0, 75, 2, '%'],
  flow: ['金属流动', 100, 0, 200, 5, '%'],
  flowSpeed: ['流动速度', 100, 0, 250, 5, '%'],
  shine: ['高光扫过', 110, 0, 200, 5, '%'],
  relief: ['立体倒角', 110, 0, 200, 5, '%'],
  glow: ['外发光', 70, 0, 200, 5, '%'],
  irid: ['虹彩强度', 70, 0, 200, 5, '%'],
  size: ['歌词大小', 100, 65, 135, 5, '%'],
  spacing: ['字距', 100, 60, 160, 5, '%'],
  float: ['抛物线高度', 100, 60, 150, 5, '%'],
  sway: ['摆动幅度', 100, 0, 200, 5, '%'],
  scatter: ['散落幅度', 55, 25, 200, 5, '%'],
  bounce: ['碰撞力度', 100, 25, 200, 5, '%'],
} as const;

export const choices = {
  backdrop: ['背景', 0, ['封面模糊', '关闭']],
  style: ['字面风格', 0, tossMetals.map((metal) => metal.name)],
  followCover: ['点缀取色', 1, ['固定配色', '跟随封面']],
  rows: ['分行', 0, ['自动', '单行', '双行']],
  trail: ['逐字光轨', 1, ['关闭', '开启']],
  scatterOn: ['整句散落', 1, ['关闭', '开启']],
  drag: ['拖拽互动', 1, ['关闭', '开启']],
  collide: ['碰撞弹开', 1, ['关闭', '开启']],
} as const;

export type TossSettings = Record<keyof typeof sliders | keyof typeof choices, number>;
const fields = { ...sliders, ...choices };
export const tossDefaults = Object.fromEntries(
  Object.entries(fields).map(([key, row]) => [key, row[1]]),
) as TossSettings;

export function normalizeTossSettings(data: unknown): TossSettings {
  const out = { ...tossDefaults };
  if (!data || typeof data !== 'object') return out;
  const source = data as Record<string, unknown>;
  const number = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
  for (const key of Object.keys(sliders) as (keyof typeof sliders)[]) {
    const value = source[key];
    if (!number(value)) continue;
    const [, , min, max] = sliders[key];
    out[key] = Math.max(min, Math.min(max, value));
  }
  for (const key of Object.keys(choices) as (keyof typeof choices)[]) {
    const value = source[key];
    const names: readonly string[] = choices[key][2];
    if (number(value) && Number.isInteger(value) && value >= 0 && value < names.length) out[key] = value;
  }
  return out;
}

export function readTossSettings(): TossSettings {
  try {
    return normalizeTossSettings(JSON.parse(localStorage.getItem(tossKey) || '{}'));
  } catch {
    return { ...tossDefaults };
  }
}

export function saveTossSettings(draft: TossSettings): boolean {
  const value = normalizeTossSettings(draft);
  Object.assign(draft, value);
  try {
    localStorage.setItem(tossKey, JSON.stringify(value));
  } catch {
    return false;
  }
  window.dispatchEvent(new Event(tossEvent));
  return true;
}
