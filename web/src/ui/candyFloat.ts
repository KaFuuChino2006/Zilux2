import { ease } from './candyScore';
const { sin, PI } = Math;

// Route ids are persisted by the player. The last choice shuffles all six.
export const LIFT = 27,
  MOON = 28,
  FEATHER = 29,
  ROLL = 30,
  TIDE = 31,
  SPACE = 32,
  FLOAT_MIX = 33;
export const floatNames = ['失重上浮', '绕月滑行', '羽毛慢落', '云中侧翻', '潮汐回荡', '星海漫步', '失重漫游'];
export const isFloat = (id: number) => id >= LIFT && id < FLOAT_MIX;
export const floatLayouts = ['浮空阶梯', '弦月星轨', '落羽信笺', '双子星桥', '潮汐丝带', '星尘透镜'];
export const firstFloat = 40;

export function floatSpan(route: number) {
  // x in frame widths, y and z in design pixels
  return [
    [0.17, 697, -214],
    [0.54, 158, -274],
    [0.13, -686, 133],
    [0.47, 342, -116],
    [0.58, -127, 167],
    [0.23, 196, -776],
  ][route - LIFT];
}
export function floatBend(route: number, dir: number, u: number, width: number) {
  const s = sin(PI * u),
    wave = sin(2 * PI * u);
  switch (route) {
    case LIFT:
      return { x: -dir * width * 0.079 * s, y: 0, z: 86 * wave };
    case MOON:
      return { x: 0, y: 267 * s, z: 264 * s };
    case FEATHER:
      return { x: dir * width * 0.093 * wave, y: 0, z: 124 * s };
    case ROLL:
      return { x: dir * width * 0.065 * s, y: -173 * s, z: 132 * s };
    case TIDE:
      return { x: 0, y: 154 * wave, z: -122 * s };
    default:
      return { x: dir * width * 0.106 * s, y: -106 * wave, z: 0 };
  }
}
export function floatLens(route: number, dir: number, s: number, wave: number) {
  switch (route) {
    case LIFT:
      return { twist: -0.16 * s, tilt: 0.22 * s, swivel: dir * 0.12 * wave, pull: 94 * s, wide: 1.3 * s };
    case MOON:
      return { twist: 0.19 * wave, tilt: 0.16 * s, swivel: -dir * 0.52 * s, pull: 146 * s, wide: 0 };
    case FEATHER:
      return { twist: 0.24 * wave, tilt: -0.17 * s, swivel: dir * 0.17 * wave, pull: 118 * s, wide: 0 };
    case ROLL:
      return { twist: 0.83 * s, tilt: 0.13 * wave, swivel: dir * 0.23 * s, pull: 204 * s, wide: 1.6 * s };
    case TIDE:
      return { twist: -0.23 * s, tilt: 0.16 * wave, swivel: dir * 0.2 * wave, pull: 127 * wave, wide: 0 };
    default:
      return { twist: -0.28 * s, tilt: -0.11 * wave, swivel: dir * 0.24 * s, pull: 58 * wave, wide: 3.2 * s };
  }
}

// Carry the sway over a hold, feathering it out only on a different route.
export function buoyancy(path: readonly { float: boolean }[], position: number) {
  const i = Math.floor(position),
    t = position - i;
  if (path[i].float) return 1;
  if (t < 0.5 && path[i - 1]?.float) return 1 - ease(t * 2.6);
  return path[i + 1]?.float ? ease(1 - (1 - t) * 2.6) : 0;
}
