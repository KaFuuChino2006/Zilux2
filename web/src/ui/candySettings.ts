import { guides } from './candyGuide';
import { routes } from './candyRoute';
import { layouts } from './candyDesign';
import { styles } from './candyMotion';
export const candyKey = 'zilux2.candy';
export const reveals = ['自动混合', '逐词', '逐字母'];
export const holds = ['自动轮换', '果冻摇晃', '汽泡鼓起', '丝带起伏', '手风琴', '吊糖钟摆', '星环螺旋'];
export const defaults = {
  deepEnabled: true,
  dropEnabled: true,
  dropHeight: 1,
  guide: 0,
  guideIds: [] as number[],
  guidance: 1,
  guideStar: 0.8,
  routeIds: [] as number[],
  layoutIds: [] as number[],
  styleIds: [] as number[],
  holdIds: [] as number[],
  hold: 0,
  paletteIds: [] as number[],
  reveal: 0,
  route: 0,
  flightSpeed: 0.8,
  expression: 1,
  keywords: '',
  depth: 1,
  layout: 0,
  spring: 1,
  jelly: 1,
  cameraSpring: 1,
  levity: 1,
  travel: 1050,
  quickCut: 1600,
  returnTime: 1250,
  bank: 1,
  pull: 1,
  beat: 1,
  palette: -1,
  follow: 1,
  response: 1,
  style: 0,
  splitChance: 0.55,
  maxParts: 3,
  spacing: 1.42,
};
export type CandyOptions = typeof defaults;
export const sliders = [
  ['splitChance', '自动拆句概率', 0, 1, 0.05],
  ['maxParts', '每句最多', 2, 5, 1],
  ['flightSpeed', '穿梭速度', 0.55, 1.2, 0.05],
  ['expression', '唱词演绎', 0, 1.3, 0.05],
  ['dropHeight', '下坠高度', 0.55, 1.5, 0.05],
  ['depth', '纵深距离', 0.55, 1.65, 0.05],
  ['spacing', '画面间距', 1, 1.9, 0.01],
  ['spring', '文字弹性', 0, 1.5, 0.05],
  ['jelly', '长音动效强度', 0, 1.5, 0.05],
  ['cameraSpring', '镜头回弹', 0, 1.5, 0.05],
  ['levity', '漂浮幅度', 0, 1.5, 0.05],
  ['travel', '换镜时长', 450, 1550, 50],
  ['quickCut', '快切阈值', 0, 3200, 100],
  ['returnTime', '回到全景时长', 500, 2400, 50],
  ['bank', '旋转幅度', 0, 1.3, 0.05],
  ['pull', '推拉幅度', 0, 1.5, 0.05],
  ['guidance', '逐词引导幅度', 0, 1.4, 0.05],
  ['guideStar', '引导星亮度', 0, 1, 0.05],
  ['follow', '唱词跟随', 0, 1.5, 0.05],
  ['response', '背景响应', 0, 1.5, 0.05],
  ['beat', '音乐律动', 0, 1.5, 0.05],
] as const;
export function candyOptions(): CandyOptions {
  const result = { ...defaults };
  try {
    const v = JSON.parse(localStorage.getItem(candyKey) || '{}');
    for (const [key, , min, max] of sliders)
      if (Number.isFinite(v[key])) result[key] = Math.min(max, Math.max(min, v[key]));
    if (typeof v.keywords === 'string') result.keywords = v.keywords.slice(0, 160);
    if (Number.isInteger(v.layout) && layouts[v.layout]) result.layout = v.layout;
    if (Number.isInteger(v.route) && routes[v.route]) result.route = v.route;
    if (Number.isInteger(v.reveal) && reveals[v.reveal]) result.reveal = v.reveal;
    if (Number.isInteger(v.style) && styles[v.style]) result.style = v.style;
    if (Number.isInteger(v.palette) && v.palette >= -1 && v.palette <= 4) result.palette = v.palette;
    if (typeof v.dropEnabled === 'boolean') result.dropEnabled = v.dropEnabled;
    if (typeof v.deepEnabled === 'boolean') result.deepEnabled = v.deepEnabled;
    // The scalar fields keep old profiles readable. An empty pool means automatic.
    for (const [field, pool, min, length] of [
      ['guide', 'guideIds', 1, guides.length],
      ['route', 'routeIds', 1, routes.length],
      ['layout', 'layoutIds', 1, layouts.length],
      ['style', 'styleIds', 1, styles.length],
      ['hold', 'holdIds', 1, holds.length],
      ['palette', 'paletteIds', 0, 5],
    ] as const) {
      const raw: unknown[] = Array.isArray(v[pool]) ? v[pool] : [result[field]];
      result[pool] = [
        ...new Set(
          raw.filter((n): n is number => typeof n === 'number' && Number.isInteger(n) && n >= min && n < length),
        ),
      ];
      result[field] = result[pool][0] ?? min - 1;
    }
  } catch {}
  return result;
}

export const usesCover = (opts: CandyOptions) => opts.palette === 4 || opts.paletteIds?.includes(4);
