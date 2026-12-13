import { clamp, ease } from './candyScore';
const { sin, cos, PI } = Math;

// Append-only IDs, also used by the saved camera selection.
export const PLUNGE = 34,
  SLIP = 35,
  SPIRAL = 36,
  SKIP = 37,
  COMET = 38,
  TUMBLE = 39,
  DROP_MIX = 40;
export const dropNames = ['凌空骤落', '云间侧滑', '螺旋坠井', '二段踏空', '流星斜坠', '糖纸翻落', '下坠混剪'];
export const isDrop = (id: number) => id >= PLUNGE && id < DROP_MIX;

export function dropSpan(id: number, gap: number) {
  // Horizontal displacement in frame widths. Short phrases keep a clear landing.
  const length = 0.37 + 0.63 * ease((gap - 830) / 1410);
  return [
    [0, -5300, -90],
    [0.42, -4910, -590],
    [0, -5650, -300],
    [0.12, -4650, 80],
    [0.82, -5860, -1090],
    [0.19, -5090, -410],
  ][id - PLUNGE].map((v) => v * length);
}

// A hanging beat, accelerating descent, then a short cushion at the bottom.
// The two-step version catches on a cloud before falling the rest of the way.
export function dropProgress(id: number, t: number) {
  const x = clamp((t - 0.105) / 0.815);
  if (id === SKIP) return 0.36 * ease(x / 0.54) + 0.64 * ease((x - 0.45) / 0.55);
  const u = x * (0.59 + 0.41 * x);
  return u * u * (3 - 2 * u);
}

// Both the lens and the scenery use this centre line. No discontinuity in
// position or heading when the next shot has a different direction.
export function dropBend(id: number, dir: number, u: number, width: number) {
  const s = sin(PI * u),
    w = sin(2 * PI * u),
    side = dir * width;
  switch (id) {
    case SLIP:
      return { x: side * 0.27 * w, z: -220 * s };
    case SPIRAL:
      return { x: side * 0.24 * s * cos(2 * PI * u), z: 390 * s * w };
    case SKIP:
      return { x: side * 0.14 * w, z: 159 * w };
    case COMET:
      return { x: -side * 0.23 * s, z: 270 * s };
    case TUMBLE:
      return { x: side * 0.16 * w, z: -315 * s };
    default:
      return { x: 0, z: 0 };
  }
}

export function descent(id: number, dir: number, t: number, width: number) {
  const u = dropProgress(id, t),
    s = sin(PI * u),
    wave = sin(2 * PI * u);
  const lift = sin(PI * clamp(t / 0.29)) ** 2;
  const lean = sin(PI * clamp((t - 0.02) / 0.91)) ** 2;
  const arc = dropBend(id, dir, u, width);
  const bank =
    id === SPIRAL
      ? 1.23 * s
      : id === TUMBLE
        ? 0.92 * wave
        : id === SLIP
          ? -0.44 * wave
          : id === COMET
            ? -0.58 * s
            : id === SKIP
              ? 0.24 * wave
              : 0.078 * wave;
  const pitch = id === TUMBLE ? 0.64 * wave : id === SKIP ? 0.15 * sin(4 * PI * u) * s : 0.19 * s;
  return {
    ...arc,
    u,
    bank: dir * bank,
    y: 88 * lift,
    tilt: 0.38 * lean + pitch - 0.08 * lift,
    swivel: dir * (id === SPIRAL ? 0.36 * wave : id === SLIP ? 0.32 * s : id === COMET ? -0.35 * s : 0.045 * wave),
    free: 1 - lean,
    pull: -84 * lift + (id === TUMBLE ? 291 : 105) * s,
    wide: (id === PLUNGE ? 33 : id === COMET ? 36 : 26) * lean - 3 * lift,
  };
}

type Stamp = (
  color: string,
  x: number,
  y: number,
  z: number,
  w: number,
  h?: number,
  d?: number,
  rx?: number,
  ry?: number,
  rz?: number,
) => void;

// World-space depth layers. The near strands clear the lens first and
// the distant tiers stay visible through the centre while looking down.
export function dropScenery(
  id: number,
  dir: number,
  dx: number,
  dy: number,
  dz: number,
  width: number,
  colors: string[],
  sec: number,
  pulse: number,
  gate: Stamp,
  star: Stamp,
  pearl: Stamp,
  baton: Stamp,
  streak: Stamp,
  stripe: Stamp,
) {
  const size = Math.max(0.54, Math.min(1.15, Math.sqrt(width / 1590)));
  const white = colors[5];
  function at(u: number) {
    const b = dropBend(id, dir, u, width);
    return { x: dx * u + b.x, y: dy * u, z: dz * u + b.z };
  }
  const tiers = Math.max(4, Math.min(13, Math.round(-dy / 670)));
  const coil = id === SPIRAL,
    diagonal = id === COMET;
  for (let j = 0; j < tiers; j++) {
    const u = (j + 0.5) / tiers,
      { x, y, z } = at(u);
    const sign = j % 2 ? 1 : -1;
    const a = u * PI * 2 * dir;
    const r = size * (716 + 92 * cos(2.5 * j));
    const tint = colors[j % 5],
      ice = colors[(j + 2) % 5];
    const drift = 27 * sin(sec * 1.13 + j);
    // Elliptical horizontal hoops, stars and a landing pad half way down.
    if (coil || id === PLUNGE || j % 3 === 1) {
      gate(tint, x, y, z + 54, r * 1.34, r * 0.89, r, PI / 2 + 0.16 * sin(a), 0.17 * sign, 0.35 * a);
      gate(white, x, y - 68, z + 54, r * 1.26, r * 0.83, r * 0.39, PI / 2 + 0.16 * sin(a), 0.17 * sign, 0.35 * a);
    }
    if (j % 2 === 0 || id === TUMBLE) {
      const sx = x - sign * r * 0.61;
      star(
        ice,
        sx,
        y + drift,
        z - 362,
        282 * size,
        282 * size,
        255,
        0.37 * cos(a),
        0.32 * sign,
        sign * (j + sec * 0.47),
      );
    }
    for (const edge of [-1, 1]) {
      const far = edge === sign;
      const side = x + edge * r * (far ? 1.19 : 0.78);
      const depth = z + (far ? -558 : 239);
      const angle = diagonal ? -dir * 0.43 : id === SLIP ? edge * 0.37 * cos(a) : 0.1 * edge;
      // Scalloped banks of marshmallow clouds and their candy-stick supports.
      if (!coil && (far || id === SKIP || id === SLIP)) {
        for (let k = -2; k <= 2; k++) {
          const rad = size * (189 - 35 * Math.abs(k)) * (1 + 0.055 * pulse);
          pearl(
            k === -2 ? tint : far ? colors[(j + 3) % 5] : white,
            side + k * 146 * size,
            y + drift - 32 * Math.abs(k),
            depth + 27 * k,
            rad * 1.21,
            rad,
            rad,
          );
        }
        stripe(ice, side, y - 321, depth - 69, 155 * size, 338, 155 * size, 0.02, 0, angle);
      } else {
        const spin = a * 1.68 + (edge < 0 ? PI : 0);
        const px = coil ? x + r * cos(spin) : side,
          pz = coil ? z + 0.85 * r * sin(spin) : depth;
        stripe(ice, px, y, pz, 105 * size, 241, 105 * size, 0.08, 0, coil ? -0.56 * dir * sin(spin) : angle);
        pearl(white, px, y + 264, pz, 81 * size);
      }
      baton(tint, x + edge * r * 1.5, y, z - 1165, 391 * size, 655, 397 * size, 0, 0, angle * 0.73);
    }
    // Bright ticks at the back make the vertical acceleration readable.
    for (let n = -2; n <= 2; n++) {
      baton(
        n === 0 ? white : ice,
        x + n * 158 * size,
        y + 65 * Math.abs(n),
        z - 985,
        39 * size,
        109 * size,
        42 * size,
        0,
        0,
        n === 0 ? 0 : Math.sign(n) * 0.89,
      );
    }
  }
  if (id === SKIP) {
    const { x, y, z } = at(0.36);
    star(white, x, y - 264, z - 105, 794 * size, 563 * size, 550, 1.22, 0, sec * 0.24);
    gate(colors[2], x, y - 282, z, 959 * size, 709 * size, 700, 1.28);
  }
  for (let j = 0; j < 96; j++) {
    const u = (j * 0.618034) % 1,
      { x, y, z } = at(u);
    const side = j % 2 ? 1 : -1,
      angle = j * 2.39996;
    const near = j % 3 === 1;
    const radius = (near ? 0.19 : 0.37) + 0.17 * (1 + cos(angle));
    const px = x + side * width * radius;
    const pz = z + (near ? 630 : -66) + 238 * sin(angle);
    const w = 2.3 + 3.8 * (1 + cos(j * 1.39));
    streak(
      j % 4 ? white : colors[j % 5],
      px,
      y,
      pz,
      w,
      68 + 114 * (1 + cos(j * 1.77)),
      w,
      0,
      0,
      diagonal ? -dir * 0.18 : 0,
    );
    if (j % 2 === 0) pearl(colors[j % 5], x + 0.68 * (px - x), y, pz - 197, 16 + 13 * (1 + sin(angle)));
  }
}
