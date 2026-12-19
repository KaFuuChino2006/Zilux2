/**
 * 歌词页叠加可视化：三种一眼就认得出的基础声形 + 可调外观 + 一档强度。
 *
 * 它们都贴着播放条出现，直接叠在任意歌词页上，不打断歌词样式和手势：
 * - spectrum  频谱：从播放条后方升起的均衡器，可选圆润 / 方柱 / 菱晶
 * - wave      波形：底边的示波声纹，可选流光 / 丝带 / 镜像
 * - particles 粒子：播放条上方的星火，可选星火 / 花瓣 / 泡泡
 *
 * 每一档都独立记住自己的颜色模式（彩色渐变 / 纯色 / 跟随封面）、纯色色值、形状，
 * 以及透明度、比例、密度、粗细/光晕、流速等细节；全部只影响叠加层本身。
 */

export type VisualizerLayerId = 'spectrum' | 'wave' | 'particles';
export type VisualizerStyleId = 'off' | VisualizerLayerId;
export type VisualizerColorMode = 'colorful' | 'solid' | 'cover';
export type VisualizerShapeId =
  | 'pill' | 'bar' | 'diamond'
  | 'line' | 'ribbon' | 'mirror'
  | 'spark' | 'petal' | 'bubble';
export type VisualizerTuningKey = 'opacity' | 'scale' | 'density' | 'weight' | 'speed';

/** 上一版光层 id 的只读迁移表；写回时一律使用新 id。 */
const LEGACY_LAYER_IDS: Record<string, VisualizerLayerId> = {
  aurora: 'spectrum',
  ripple: 'wave',
  stardust: 'particles',
};

export interface VisualizerLook {
  colorMode: VisualizerColorMode;
  /** 纯色模式使用；彩色模式只记住它，切回纯色时恢复。 */
  color: string;
  shape: VisualizerShapeId;
  /** 整档叠加层的透明程度，10–100（默认 100）。 */
  opacity: number;
  /** 声形比例：频谱柱高 / 波形振幅 / 粒子大小。 */
  scale: number;
  /** 密疏程度：频谱柱数 / 波形波纹 / 粒子数量。 */
  density: number;
  /** 线条粗细或光晕强弱。 */
  weight: number;
  /** 流动速度：波形流速 / 粒子上升与喷泉冲力。 */
  speed: number;
}

export type VisualizerLooks = Record<VisualizerLayerId, VisualizerLook>;

export interface VisualizerPrefs {
  style: VisualizerStyleId;
  /** 0–100；实际绘制时映射到低、中、高三档能量增益。 */
  intensity: number;
  looks: VisualizerLooks;
}

export interface VisualizerShapeOption {
  id: VisualizerShapeId;
  label: string;
  hint: string;
}

export interface VisualizerTuningOption {
  key: VisualizerTuningKey;
  label: string;
  hint: string;
}

export const VISUALIZER_LAYERS: readonly {
  id: VisualizerLayerId;
  label: string;
  essence: string;
  hint: string;
}[] = [
  {
    id: 'spectrum',
    label: '频谱',
    essence: '从屏幕底边升起的均衡器',
    hint: '音柱贴着底边随声浪起伏，峰值标记慢慢落下，鼓点让整排轻轻弹起。',
  },
  {
    id: 'wave',
    label: '波形',
    essence: '贴着底边穿屏而过的示波声纹',
    hint: '一条声纹带着回响流动，低频推高波峰，亮珠顺着波形滑行。',
  },
  {
    id: 'particles',
    label: '粒子',
    essence: '踩着声浪升起的微光',
    hint: '粒子从屏幕底边缓缓上浮，鼓点触发三处小喷泉，低频越足跃得越高。',
  },
] as const;

export type VisualizerLayerMeta = (typeof VISUALIZER_LAYERS)[number];

export const VISUALIZER_SHAPES: Record<VisualizerLayerId, readonly VisualizerShapeOption[]> = {
  spectrum: [
    { id: 'pill', label: '圆润', hint: '圆润音柱随声浪起伏，亮帽与浮标在柱顶轻轻跟拍。' },
    { id: 'bar', label: '方柱', hint: '利落的方柱随声浪升降，细线标出峰值，鼓点让整排弹起。' },
    { id: 'diamond', label: '菱晶', hint: '菱形晶柱从底线向上生长，像一排随节拍明灭的切面水晶。' },
  ],
  wave: [
    { id: 'line', label: '流光', hint: '一条声纹带着两层回响流动，亮珠顺着波形滑行。' },
    { id: 'ribbon', label: '丝带', hint: '声纹舒展成一条丝带，宽度随呼吸涨落，边缘带着柔光。' },
    { id: 'mirror', label: '镜像', hint: '上下两股声纹沿中轴对称起伏，像一卷展开的声音心电图。' },
  ],
  particles: [
    { id: 'spark', label: '星火', hint: '星火从屏幕底边缓缓上浮，鼓点触发三处小喷泉。' },
    { id: 'petal', label: '花瓣', hint: '花瓣绕着自身旋转飘升，鼓点时被声浪轻轻抛向空中。' },
    { id: 'bubble', label: '泡泡', hint: '透亮的泡泡带着高光上浮，越强的低频把它们托得越高。' },
  ],
};

/** 每一档真正有意义的细节滑杆；标签贴合当前声形，数值统一用百分比。 */
export const VISUALIZER_TUNING: Record<VisualizerLayerId, readonly VisualizerTuningOption[]> = {
  spectrum: [
    { key: 'opacity', label: '透明度', hint: '整排音柱的显现程度；调低后只留若隐若现的声纹。' },
    { key: 'scale', label: '高度', hint: '音柱最高能长到多高，不影响歌词排版。' },
    { key: 'density', label: '密度', hint: '整屏音柱的数量：越密越细碎，越疏越像一张声音海报。' },
    { key: 'weight', label: '粗细', hint: '音柱的宽窄与柱间留白，两端始终贴住屏幕边缘。' },
  ],
  wave: [
    { key: 'opacity', label: '透明度', hint: '整条声纹的显现程度。' },
    { key: 'scale', label: '振幅', hint: '波峰和波谷能起伏到多高。' },
    { key: 'density', label: '波纹', hint: '横向经过屏幕的波纹数量。' },
    { key: 'weight', label: '粗细', hint: '主声纹、回响与丝带边缘的线条宽窄。' },
    { key: 'speed', label: '流速', hint: '声纹流动与亮珠滑行的快慢。' },
  ],
  particles: [
    { key: 'opacity', label: '透明度', hint: '整片粒子的显现程度。' },
    { key: 'scale', label: '大小', hint: '星火、花瓣与泡泡的尺寸。' },
    { key: 'density', label: '密度', hint: '粒子同时出现的数量与每拍喷出的个数。' },
    { key: 'weight', label: '光晕', hint: '粒子周围柔光的范围与明亮程度。' },
    { key: 'speed', label: '速度', hint: '粒子上升和鼓点喷泉冲出的力度。' },
  ],
};

export const VISUALIZER_COLOR_MODES: readonly { id: VisualizerColorMode; label: string }[] = [
  { id: 'colorful', label: '彩色' },
  { id: 'solid', label: '纯色' },
  { id: 'cover', label: '封面' },
];

export const VISUALIZER_COLOR_PRESETS: readonly { color: string; label: string }[] = [
  { color: '#69dcff', label: '天青' },
  { color: '#8ef0c8', label: '薄荷' },
  { color: '#b59cff', label: '雾紫' },
  { color: '#ff90c6', label: '樱粉' },
  { color: '#ffd07a', label: '琥珀' },
  { color: '#ffffff', label: '月白' },
];

const LOOK_DEFAULTS = { opacity: 100, scale: 100, density: 100, weight: 100, speed: 100 } as const;

export const VISUALIZER_LOOK_DEFAULTS: VisualizerLooks = {
  spectrum: { colorMode: 'colorful', color: '#69dcff', shape: 'pill', ...LOOK_DEFAULTS },
  wave: { colorMode: 'colorful', color: '#ff90c6', shape: 'line', ...LOOK_DEFAULTS },
  particles: { colorMode: 'colorful', color: '#ffd07a', shape: 'spark', ...LOOK_DEFAULTS },
};

export const VISUALIZER_DEFAULT_PREFS: VisualizerPrefs = { style: 'spectrum', intensity: 72, looks: VISUALIZER_LOOK_DEFAULTS };
export const VISUALIZER_LIMITS = {
  intensity: { min: 20, max: 100, step: 1, default: 72 },
  opacity: { min: 10, max: 100, step: 1, default: 100 },
  scale: { min: 50, max: 160, step: 1, default: 100 },
  density: { min: 50, max: 160, step: 1, default: 100 },
  weight: { min: 50, max: 180, step: 1, default: 100 },
  speed: { min: 40, max: 180, step: 1, default: 100 },
} as const;

const STYLE_IDS: readonly VisualizerStyleId[] = ['off', 'spectrum', 'wave', 'particles'];
const COLOR_MODES: readonly VisualizerColorMode[] = ['colorful', 'solid', 'cover'];

export function isVisualizerStyle(value: unknown): value is VisualizerStyleId {
  return typeof value === 'string' && (STYLE_IDS as readonly string[]).includes(value);
}

export function isVisualizerLayer(value: unknown): value is VisualizerLayerId {
  return value === 'spectrum' || value === 'wave' || value === 'particles';
}

export function isVisualizerColorMode(value: unknown): value is VisualizerColorMode {
  return typeof value === 'string' && (COLOR_MODES as readonly string[]).includes(value);
}

function normalizeVisualizerStyle(value: unknown): VisualizerStyleId {
  if (typeof value === 'string' && value in LEGACY_LAYER_IDS) return LEGACY_LAYER_IDS[value];
  return isVisualizerStyle(value) ? value : VISUALIZER_DEFAULT_PREFS.style;
}

export function visualizerLayer(id: VisualizerLayerId): (typeof VISUALIZER_LAYERS)[number] {
  return VISUALIZER_LAYERS.find((layer) => layer.id === id) ?? VISUALIZER_LAYERS[0];
}

export function visualizerShapes(layer: VisualizerLayerId): readonly VisualizerShapeOption[] {
  return VISUALIZER_SHAPES[layer] ?? VISUALIZER_SHAPES.spectrum;
}

export function visualizerTuning(layer: VisualizerLayerId): readonly VisualizerTuningOption[] {
  return VISUALIZER_TUNING[layer] ?? VISUALIZER_TUNING.spectrum;
}

export function visualizerShapeOption(layer: VisualizerLayerId, id: unknown): VisualizerShapeOption {
  const options = visualizerShapes(layer);
  return options.find((option) => option.id === id) ?? options[0];
}

export function normalizeVisualizerColor(value: unknown, fallback: string): string {
  if (typeof value !== 'string') return fallback;
  const raw = value.trim();
  if (/^#[0-9a-f]{6}$/i.test(raw)) return raw.toLowerCase();
  if (/^#[0-9a-f]{3}$/i.test(raw)) {
    return ('#' + raw.slice(1).split('').map((ch) => ch + ch).join('')).toLowerCase();
  }
  return fallback;
}

export function clampVisualizerIntensity(value: unknown): number {
  const number = Number(value);
  if (!Number.isFinite(number)) return VISUALIZER_DEFAULT_PREFS.intensity;
  const { min, max } = VISUALIZER_LIMITS.intensity;
  return Math.min(max, Math.max(min, Math.round(number)));
}

/** 细节值越界、NaN、旧存储缺字段时都落到该字段的默认值。 */
export function clampVisualizerTuning(key: VisualizerTuningKey, value: unknown): number {
  const limit = VISUALIZER_LIMITS[key];
  if (value === undefined || value === null || value === '') return limit.default;
  const number = Number(value);
  if (!Number.isFinite(number)) return limit.default;
  return Math.min(limit.max, Math.max(limit.min, Math.round(number)));
}

function normalizeVisualizerLook(layer: VisualizerLayerId, input: unknown): VisualizerLook {
  const fallback = VISUALIZER_LOOK_DEFAULTS[layer];
  const raw = input && typeof input === 'object' && !Array.isArray(input)
    ? (input as Partial<Record<keyof VisualizerLook, unknown>>)
    : {};
  return {
    colorMode: isVisualizerColorMode(raw.colorMode) ? raw.colorMode : fallback.colorMode,
    color: normalizeVisualizerColor(raw.color, fallback.color),
    shape: visualizerShapeOption(layer, raw.shape).id,
    opacity: clampVisualizerTuning('opacity', raw.opacity),
    scale: clampVisualizerTuning('scale', raw.scale),
    density: clampVisualizerTuning('density', raw.density),
    weight: clampVisualizerTuning('weight', raw.weight),
    speed: clampVisualizerTuning('speed', raw.speed),
  };
}

/** 所有外部输入（旧存储、损坏 JSON、越界值）都从这里收口成合法偏好。 */
export function normalizeVisualizerPrefs(input: unknown): VisualizerPrefs {
  const raw = input && typeof input === 'object' && !Array.isArray(input)
    ? (input as { style?: unknown; intensity?: unknown; looks?: unknown })
    : {};
  const rawLooks = raw.looks && typeof raw.looks === 'object' && !Array.isArray(raw.looks)
    ? (raw.looks as Record<string, unknown>)
    : {};
  const looks = {} as VisualizerLooks;
  for (const layer of VISUALIZER_LAYERS) {
    looks[layer.id] = normalizeVisualizerLook(layer.id, rawLooks[layer.id]);
  }
  return {
    style: normalizeVisualizerStyle(raw.style),
    intensity: raw.intensity === undefined
      ? VISUALIZER_DEFAULT_PREFS.intensity
      : clampVisualizerIntensity(raw.intensity),
    looks,
  };
}
