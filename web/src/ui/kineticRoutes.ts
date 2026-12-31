import { designs } from './kineticDesigns';
import type { Poster } from './kineticScore';

type RouteTune = {
  archHeight?: number;
  slalomWidth?: number;
  cornerArc?: number;
  zigzagWidth?: number;
  hopHeight?: number;
  hopCount?: number;
  waveHeight?: number;
  waveCount?: number;
  driftCurve?: number;
  spiralRadius?: number;
};
const pct = (value: number | undefined, fallback = 100) => (Number.isFinite(value) ? Number(value) : fallback) * 0.01;
const countOf = (value: number | undefined, fallback: number) =>
  Math.max(0, Math.round(Number.isFinite(value) ? Number(value) : fallback));

// Positions are persisted. Keep the original six manual choices in order.
export const cameraRoutes = [
  ['auto', '自动搭配', '按排版和句长轮换，连续短句优先走简单路线。选择下面任一项可固定换镜方式。'],
  ['pull', '纵深拉远', '镜头后退，向左上方带出下一句。'],
  ['push', '纵深推进', '先让开字面，再从右上方向首词推近。'],
  ['cross', '斜向穿越', '沿右下方斜线越过两句之间的色带。'],
  ['row', '沿行横移', '跟随上一句的基线向右横移。'],
  ['rise', '斜向上升', '从句尾沿斜线向右上方抬升。'],
  ['drop', '纵向下落', '顺着竖向排版从上往下移动。'],
  ['arch', '弧线飞越', '从上一句上方绕出一道拱弧，再降到下一句。'],
  ['slalom', 'S 形穿梭', '镜头向上穿行，沿两段反向弯道左右倾转。'],
  ['corner', '直角转弯', '先往右横移，在圆角处转向下方，连续接到下一句。'],
  ['pivot', '转轴接力', '两句沿不同角度排开，镜头转向下一句的阅读方向。旋转可调节转角。'],
  ['whip', '回拉甩镜', '先向右蓄力，再快速向左甩出，略过落点后收稳。'],
  ['overview', '俯瞰换位', '大幅拉高镜头，让两句同时入画，再俯冲到首词。'],
  ['portal', '圆环穿越', '沿两句之间的圆环推进。透明背景下只保留镜头运动。'],
  ['fold', '折页换面', '镜头绕过立体折角，上一句侧转，下一句转到正面。'],
  ['flip', '翻面换页', '镜头绕竖轴把上一句翻到侧立，下一句再从背面转回正面。'],
  ['barrel', '桶滚推进', '镜头一边向前推进一边整圈滚转，绕过一周后正向落在下一句。'],
  ['pulse', '冲刺变焦', '镜头向前猛冲、画面短暂放大，再退回标准景别对准下一句。'],
  ['spiral', '螺旋旋入', '镜头沿两句之间的环形轨道旋转推进，绕完一圈后收进下一句。'],
  ['zigzag', '折线连跳', '镜头先向上折、再向下折、最后向上回正，沿两段圆角折线落到下一句。'],
  ['hop', '弹跳飞跃', '镜头像糖果一样连续弹跳两次，越过中间的空隙落在下一句。'],
  ['wave', '波浪穿行', '镜头一边前进一边上下起伏三次，像穿过一条连续的波浪轨道。'],
  ['drift', '侧倾漂移', '镜头压低贴地滑行，大角度倾斜压弯，再回正对准下一句。'],
  ['up', '向上移动', '镜头沿画面垂直向上直线平移，平移幅度和轻微倾斜可在下方调整。'],
  ['down', '向下移动', '镜头沿画面垂直向下直线平移，平移幅度和轻微倾斜可在下方调整。'],
  ['left', '向左移动', '镜头沿画面水平向左直线平移，平移幅度和轻微倾斜可在下方调整。'],
  ['right', '向右移动', '镜头沿画面水平向右直线平移，平移幅度和轻微倾斜可在下方调整。'],
] as const;
export type CameraRoute = Exclude<(typeof cameraRoutes)[number][0], 'auto'>;

// These are the original art-direction codes attached to poster layouts.
const preferred: Record<number, CameraRoute[]> = {
  0: ['arch', 'drift', 'pull', 'portal', 'pivot', 'flip'],
  1: ['row', 'whip', 'fold', 'corner', 'zigzag', 'wave'],
  2: ['portal', 'push', 'overview', 'pivot', 'spiral', 'pulse', 'flip'],
  3: ['rise', 'corner', 'whip', 'slalom', 'zigzag', 'barrel'],
  4: ['cross', 'slalom', 'fold', 'arch', 'wave', 'drift', 'hop'],
  5: ['row', 'zigzag', 'corner', 'wave', 'fold', 'hop'],
  6: ['arch', 'portal', 'spiral', 'overview', 'pulse', 'flip', 'barrel'],
  7: ['slalom', 'drop', 'spiral', 'corner', 'overview', 'hop', 'flip'],
};
const dramatic = new Set<CameraRoute>([
  'pivot', 'portal', 'fold', 'overview', 'whip', 'flip', 'barrel', 'pulse', 'spiral', 'zigzag', 'hop',
]);
const winding = new Set<CameraRoute>(['corner', 'slalom', 'zigzag', 'wave', 'drift']);

// Choose once per song/layout. A seek, resize or palette change never rolls
// a different camera. Give unused moves priority without repeating big moves.
export function planRoutes(posters: Poster[], layout: number, mask = 0) {
  const candidates = cameraRoutes.slice(1) as ReadonlyArray<readonly [CameraRoute, string, string]>;
  const selected = new Set<CameraRoute>(
    candidates.filter((_, index) => (mask & (1 << index)) !== 0).map(([key]) => key),
  );
  const pool = selected.size ? selected : null;
  const repeat = pool !== null && pool.size === 1;
  const result: CameraRoute[] = [];
  const last = new Map<CameraRoute, number>();
  for (let i = 0; i + 1 < posters.length; i++) {
    const a = posters[i], b = posters[i + 1];
    const span = Math.min(a.end - a.start, b.end - b.start);
    const shape = layout ? layout - 1 : a.design;
    const matches = preferred[designs[shape].route];
    let best = -Infinity;
    let choice: CameraRoute = 'row';
    if (pool) choice = candidates.find(([key]) => pool.has(key))?.[0] ?? 'row';
    for (const [key] of candidates) {
      if (pool && !pool.has(key)) continue;
      if (!repeat && key === result[i - 1]) continue;
      if (!pool && dramatic.has(key) && (span < 1050 || dramatic.has(result[i - 1]))) continue;
      if (!pool && span < 560 && winding.has(key)) continue;
      const age = i - (last.get(key) ?? -14);
      const fit = matches.indexOf(key);
      // The cap stays wider than the route list so every move, including the
      // later additions, eventually wins a tie on least-recent use.
      let score = Math.min(36, age) + (fit < 0 ? 0 : 6 - fit);
      if (key === 'corner' && (shape === 2 || shape === 10 || shape === 19)) score += 4;
      if (key === 'pivot' && (shape === 9) !== ((layout ? shape : b.design) === 9)) score += 7;
      if (key === 'overview' && a.beats.length + b.beats.length > 20) score += 6;
      if (age <= 3) score -= 20;
      if (score > best) {
        best = score;
        choice = key;
      }
    }
    last.set(choice, i);
    result.push(choice);
  }
  return result;
}

// Signed transverse displacement in units of the distance between posters.
// The camera and the printed path use the same geometry.
export function railBend(route: CameraRoute, t: number, tune: RouteTune = {}) {
  const u = Math.min(1, Math.max(0, t));
  if (route === 'arch') return 0.98 * pct(tune.archHeight) * u * (1 - u);
  if (route === 'slalom') return 0.132 * pct(tune.slalomWidth) * Math.sin(2 * Math.PI * u);
  if (route === 'corner') {
    const x = 2 * u - 1;
    return 0.5 * pct(tune.cornerArc) * (Math.sqrt(1.04) - Math.sqrt(x * x + 0.04));
  }
  if (route === 'zigzag') {
    const width = 0.3 * pct(tune.zigzagWidth);
    const third = u * 3;
    if (third < 1) return width * smooth(third);
    if (third < 2) return width - 2 * width * smooth(third - 1);
    return -width + width * smooth(third - 2);
  }
  if (route === 'hop') {
    const hops = countOf(tune.hopCount, 2);
    // sin² keeps the landing point smooth (zero vertical velocity) instead of
    // bouncing off a hard cusp at each touchdown.
    return hops ? 0.31 * pct(tune.hopHeight) * Math.sin(Math.PI * hops * u) ** 2 : 0;
  }
  if (route === 'wave') {
    const waves = countOf(tune.waveCount, 3);
    return waves ? 0.12 * pct(tune.waveHeight) * Math.sin(Math.PI * waves * u) : 0;
  }
  if (route === 'drift') return -0.78 * pct(tune.driftCurve) * u * (1 - u);
  if (route === 'spiral') return 0.15 * pct(tune.spiralRadius) * Math.sin(2 * Math.PI * u);
  return 0;
}

// Displacement along the straight direction between two posters. Only a loop
// needs it: a negative value lets the camera circle forward without moving back.
export function railAlong(route: CameraRoute, t: number, tune: RouteTune = {}) {
  if (route !== 'spiral') return 0;
  const u = Math.min(1, Math.max(0, t));
  return 0.15 * pct(tune.spiralRadius) * (Math.cos(2 * Math.PI * u) - 1);
}

function smooth(t: number) {
  const u = Math.min(1, Math.max(0, t));
  return u * u * (3 - 2 * u);
}
