import type { CoverColors } from '../coverColors';

export const storageKey = 'zilux2.sandglint.settings';
const settingsVersion = 5;
export const palettes = [
  ['原彩', '#ff7511', '#1c40ff', '#ff2113', '#0eff8e', '#7513ff'],
  ['琥珀', '#ff9b35', '#ffd983', '#ff6740', '#fff3b0', '#ffb441'],
  ['冰川', '#7ddaff', '#809aff', '#77ffe1', '#3aa2ff', '#bac5ff'],
  ['霞光', '#ff719b', '#ffb577', '#f192ff', '#fd7890', '#ff985b'],
  ['青瓷', '#63f9c3', '#42bfc7', '#91f099', '#72effa', '#4bae8a'],
  ['月白', '#f1f6ff', '#f1f6ff', '#f1f6ff', '#f1f6ff', '#f1f6ff'],
] as const;
export const choices = {
  entry: [
    '文字入场',
    0,
    ['逐字混合', '盖印', '侧滑', '上浮', '弹出', '折展', '摆入', '旋入'],
  ],
  release: ['融化顺序', 0, ['逐词融化', '整句融化']],
  sentence: ['整句入场', 1, ['关闭', '开启']],
  showLyrics: ['显示歌词', 1, ['关闭', '开启']],
  font: ['备用字体', 0, ['黑体', '宋体', '圆体', '楷体']],
  placement: ['排版位置', 0, ['错落排列', '居中', '靠左', '靠右']],
  followCover: ['配色方式', 0, ['固定配色', '跟随封面']],
  palette: ['色板', 0, palettes.map((p) => p[0])],
  flow: ['流动方向', 0, ['循环变化', '上升', '横流', '下沉', '涡流']],
  free: ['自由视角', 1, ['锁定', '开启']],
  cameraMode: ['运镜方式', 1, ['原有视角', '跟随运镜']],
  quality: ['画质', 1, ['节能', '均衡', '精细']],
} as const;
export const sliders = {
  motion: ['逐字动态', 100, 0, 150, 5, '%'],
  fade: ['逐字渐显', 500, 0, 800, 20, ' ms'],
  stretch: ['落定拉伸', 150, 0, 150, 5, '%'],
  elastic: ['弹性大小', 150, 0, 200, 5, '%'],
  elasticSoft: ['弹性柔和度', 80, 0, 100, 5, '%'],
  sentenceTilt: ['整句倾角', 0, 0, 45, 1, '°'],
  sentenceTime: ['整句时长', 2200, 800, 4500, 100, ' ms'],
  hold: ['最短停留', 1550, 0, 3200, 50, ' ms'],
  dissolve: ['融化时长', 1600, 400, 3500, 50, ' ms'],
  fresh: ['融化亮度', 100, 0, 180, 5, '%'],
  swirl: ['词尾涡流', 0, 0, 200, 5, '%'],
  size: ['字号', 94, 45, 155, 1, '%'],
  weight: ['字重', 700, 300, 900, 100, ''],
  tracking: ['字间距', 4, 0, 14, 1, '%'],
  spacing: ['词间距', 100, 30, 220, 5, '%'],
  rows: ['行距', 99, 85, 160, 1, '%'],
  width: ['每行宽度', 79, 40, 93, 1, '%'],
  height: ['纵向位置', 46, 18, 78, 1, '%'],
  shadow: ['文字阴影', 18, 0, 100, 2, '%'],
  bevel: ['笔画立体感', 30, 0, 100, 5, '%'],
  tint: ['文字色彩', 34, 0, 100, 2, '%'],
  sceneTint: ['背景染色', 65, 0, 100, 5, '%'],
  light: ['背景亮度', 90, 20, 160, 5, '%'],
  speed: ['流速', 100, 0, 180, 5, '%'],
  persistence: ['颜料留存', 45, 5, 100, 5, ' 秒'],
  ink: ['底色补充', 100, 0, 180, 5, '%'],
  flakes: ['微片大小', 85, 40, 170, 5, '%'],
  sparkle: ['闪烁强度', 35, -150, 150, 5, '%'],
  bloom: ['辉光', 90, 0, 180, 5, '%'],
  grain: ['胶片颗粒', 55, 0, 150, 5, '%'],
  yaw: ['水平旋转', -1, -180, 180, 1, '°'],
  tilt: ['俯视角度', 88, 27, 88, 1, '°'],
  zoom: ['缩放', 100, 50, 260, 1, '%'],
  panX: ['横向平移', 0, -300, 300, 1, '%'],
  panY: ['纵向平移', 0, -300, 300, 1, '%'],
  sensitivity: ['操作灵敏度', 100, 20, 200, 5, '%'],
  camFollow: ['跟随镜头', 150, 0, 150, 5, '%'],
  camSwing: ['环绕摆动', 8, 0, 25, 0.5, '°'],
  camNod: ['俯仰呼吸', 4, 0, 18, 0.5, '°'],
  camRoll: ['镜头倾斜', 2.5, 0, 10, 0.5, '°'],
  camSwell: ['句内推近', 7, 0, 15, 0.5, '%'],
  camRelax: ['间奏拉远', 6, 0, 15, 0.5, '%'],
  camOverlap: ['镜头错帧', 800, 0, 2000, 50, ' ms'],
  camKick: ['换句冲击', 45, 0, 120, 5, '%'],
  camSoft: ['运镜柔和', 56, 10, 150, 2, '%'],
  camHandheld: ['手持呼吸', 50, 0, 150, 5, '%'],
  focus: ['对焦偏移', 0, -100, 100, 1, '%'],
  aperture: ['景深虚化', 80, 0, 180, 5, '%'],
} as const;
export type Settings = Record<keyof typeof sliders | keyof typeof choices, number>;
const fields = { ...sliders, ...choices };
export const defaults = Object.fromEntries(
  Object.entries(fields).map(([key, row]) => [key, row[1]]),
) as Settings;
export function read() {
  const s = { ...defaults };
  try {
    const data = JSON.parse(localStorage.getItem(storageKey) || '{}');
    const version = Number(data?.version) || 1;
    for (const k of Object.keys(fields) as (keyof Settings)[]) {
      const row = fields[k],
        v = data?.[k];
      if (!Number.isFinite(v)) continue;
      if (typeof row[2] === 'number') s[k] = Math.max(row[2], Math.min(row[3]!, v));
      else if (Number.isInteger(v) && v >= 0 && v < row[2].length) s[k] = v;
    }
    // v1 默认值迁到扁平水墨样式；只迁移一次，保存过后仍可手动调回旧数值。
    if (version < 2) {
      if (data?.weight === 500) s.weight = defaults.weight;
      if (data?.shadow === 48) s.shadow = defaults.shadow;
      if (data?.bevel === 30) s.bevel = defaults.bevel;
    }
    // v2 的旧默认值迁到当前默认配方；显式改过的其他数值保持不变。
    if (version < 3) {
      if (data?.motion === 82) s.motion = defaults.motion;
      if (data?.fade === 320) s.fade = defaults.fade;
      if (data?.stretch === 132) s.stretch = defaults.stretch;
      if (data?.elastic === 100) s.elastic = defaults.elastic;
      if (data?.elasticSoft === 50) s.elasticSoft = defaults.elasticSoft;
      if (data?.sentenceTilt === 10) s.sentenceTilt = defaults.sentenceTilt;
      if (data?.shadow === 0) s.shadow = defaults.shadow;
      if (data?.bevel === 0) s.bevel = defaults.bevel;
      if (data?.flakes === 100) s.flakes = defaults.flakes;
      if (data?.sparkle === 50) s.sparkle = defaults.sparkle;
    }
    // v4 的旧默认值迁到当前默认配方（零涡流、俯视 88°、跟随 150%、景深 80% 等）；
    // 只替换仍是旧默认值的项，显式改过的其他数值保持不变。
    if (version < 5) {
      if (data?.swirl === 100) s.swirl = defaults.swirl;
      if (data?.yaw === 0) s.yaw = defaults.yaw;
      if (data?.tilt === 36) s.tilt = defaults.tilt;
      if (data?.camFollow === 80) s.camFollow = defaults.camFollow;
      if (data?.aperture === 100) s.aperture = defaults.aperture;
    }
  } catch {}
  return s;
}
export function save(s: Settings) {
  try {
    localStorage.setItem(storageKey, JSON.stringify({ ...s, version: settingsVersion }));
  } catch {
    return false;
  }
  window.dispatchEvent(new Event(storageKey));
  return true;
}

export function colors(s: Settings, cover: CoverColors | null) {
  const auto =
    s.followCover && cover
      ? [...new Set([cover.dominant, ...cover.palette])].filter((x) => /^#[a-f\d]{6}$/i.test(x))
      : [];
  const swatches = auto.length ? auto : palettes[s.palette].slice(1);
  const result = new Float32Array(15);
  for (let i = 0; i < 5; i++) {
    const n = parseInt(swatches[i % swatches.length].slice(1), 16);
    const rgb = [n >> 16, (n >> 8) & 255, n & 255];
    const hi = Math.max(...rgb);
    result.set(
      rgb.map((c) => (auto.length ? 1 - (hi - c) / Math.max(hi, 42) : c / 255)),
      3 * i,
    );
  }
  const toRgb = (hex: string): [number, number, number] => {
    const n = parseInt(hex.slice(1), 16);
    return [n >> 16, (n >> 8) & 255, n & 255];
  };
  const mix = (a: string, b: string, t: number): Float32Array => {
    const [ar, ag, ab] = toRgb(a),
      [br, bg, bb] = toRgb(b);
    return new Float32Array([(ar + (br - ar) * t) / 255, (ag + (bg - ag) * t) / 255, (ab + (bb - ab) * t) / 255]);
  };
  const ink = mix(swatches[0], '#ffffff', 0.6);
  const accent = mix(swatches[1 % swatches.length], swatches[1 % swatches.length], 0);
  return { rgb: result, ink, accent, tint: auto.length || s.palette ? s.sceneTint * 0.01 : 0 };
}
