import { ease } from './candyScore';

type Shot = {
  aspect: number;
  fov: number;
  roll: number;
  swivel: number;
  tilt: number;
  distance: number;
  panX: number;
  panY: number;
};

// Intersect the four corner rays with the tilted mural in camera space.
// All lengths are in viewport heights. The rotations must match ZXY below.
export function backdropFrame({ aspect, fov, roll, swivel, tilt, distance, panX, panY }: Shot) {
  const { sin, cos, tan, atan, tanh, abs, max, PI } = Math;
  const focal = 0.5 / tan((fov * PI) / 360);
  const angle = -0.58 * atan(roll);
  const c = cos(angle),
    s = sin(angle);
  // Limit the tilt on very wide lenses so no corner ray runs parallel to the plane.
  const gain = Math.min(0.43, (0.72 * focal) / Math.hypot(aspect, 1));
  const pitch = -gain * atan(tilt);
  const yaw = -gain * atan(swivel);
  const cx = cos(pitch),
    cy = cos(yaw),
    sx = sin(pitch),
    sy = sin(yaw);
  let width = 0,
    height = 0;
  for (const u of [-aspect, aspect])
    for (const v of [-1, 1]) {
      const x = c * u + s * v,
        y = c * v - s * u;
      const depth = 1 / (1 - ((x * sy) / cy - y * sx) / (2 * focal * cx));
      const localX = (x * depth) / cy;
      const localY = (y * depth - sx * sy * localX) / cx;
      width = max(width, abs(localX));
      height = max(height, abs(localY));
    }
  return {
    angle,
    pitch,
    yaw,
    width: width + 0.012,
    height: height + 0.012,
    zoom: 1 + 0.19 * tanh((1349 - distance) / 435 + (46 - fov) / 25),
    driftX: 0.108 * tanh(swivel * 1.65 - panX * 3.2),
    driftY: 0.106 * tanh(tilt * 1.65 - panY * 3.2),
  };
}

export function backdropOpacity(phase: number, tunnel: boolean, nextPainted: boolean) {
  const distance = Math.abs(phase);
  if (distance >= 1) return 0;
  // Leave room for the tunnel. For a dissolve keep the departing layer
  // opaque until its successor covers it, avoiding a flash of the base sky.
  if (tunnel) return 1 - ease((distance - 0.12) / 0.23);
  if (phase >= 0 && nextPainted) return 1 - ease((distance - 0.73) / 0.27);
  return 1 - ease((distance - 0.27) / 0.46);
}
