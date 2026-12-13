import { clamp, ease } from './candyScore';
const { sin, cos, PI } = Math;
export const HALO = 16,
  HELIX = 17,
  FALL = 18,
  PRISM = 19,
  BACK = 20,
  VALLEY = 21,
  DEEP_MIX = 22;
export const deepNames = ['星环超跃', '螺旋糖道', '云端俯冲', '万花棱镜', '逆向升空', '漂移峡谷', '纵深混剪'];
export const isDeep = (id: number) => id >= HALO && id <= VALLEY;
export function depthSpan(id: number, gap: number) {
  const distance = [5350, 5040, 6100, 4830, -4900, 5840][id - HALO];
  return -distance * (0.41 + 0.59 * ease((gap - 880) / 1270));
}

// Shared by the track, rails and camera. Coordinates are local to a single
// flight to keep floating point precision on long playlists.
export function centre(id: number, dir: number, u: number) {
  const s = sin(PI * u);
  switch (id) {
    case HELIX:
      return { x: dir * 495 * s * sin(PI * 2 * u), y: 415 * s * cos(PI * 2 * u) };
    case FALL:
      return { x: dir * 324 * s, y: -1480 * ease(u) + 347 * sin(PI * 2 * u) * s };
    case PRISM:
      return { x: dir * 268 * s, y: 190 * s };
    case BACK:
      return { x: dir * 244 * s, y: 465 * s };
    case VALLEY:
      return { x: dir * 824 * sin(2 * PI * u) * s, y: 296 * s * cos(PI * 2 * u) };
    default:
      return { x: 0, y: 0 };
  }
}

// The timeline is already eased. A gentler cubic avoids multiplying two
// steep velocity peaks halfway down the tunnel.
export function flightProgress(t: number) {
  const u = clamp((t - 0.055) / 0.9);
  return u * u * (3 - 2 * u);
}
export function flight(id: number, dir: number, t: number, depth: number) {
  const u = flightProgress(t);
  const s = sin(PI * u),
    wave = sin(2 * PI * u);
  const { x, y } = centre(id, dir, u);
  // Use a short look-ahead normalized by the actual distance travelled,
  // so the view bends into the next turn even with a custom depth setting.
  const ahead = centre(id, dir, clamp(u + 0.105));
  const k = clamp(s * 2) * Math.min(0.0012, 5.4 / Math.abs(depth));
  const swivel = (x - ahead.x) * k,
    tilt = (y - ahead.y) * k;
  const bank =
    id === HELIX
      ? 0.95 * s
      : id === FALL
        ? 0.29 * wave
        : id === PRISM
          ? -0.66 * s
          : id === BACK
            ? 0.27 * s
            : id === VALLEY
              ? -0.53 * wave
              : 0;
  return {
    x,
    y,
    u,
    bank,
    swivel,
    tilt,
    free: 1 - ease(Math.min(1 - t, t) * 4.9),
    pull: (id === BACK ? 144 : -132) * s,
    wide: s * (id === HALO ? 33 : id === FALL ? 38 : id === PRISM ? 26 : 29),
  };
}
