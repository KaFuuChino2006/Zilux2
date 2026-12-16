import { PLUNGE, DROP_MIX, isDrop, dropNames, dropSpan, descent, dropProgress } from './candyDrop';
import {
  floatNames,
  FLOAT_MIX,
  LIFT,
  SPACE,
  ROLL,
  FEATHER,
  isFloat,
  floatSpan,
  floatBend,
  floatLens,
} from './candyFloat';
import { BACK, DEEP_MIX, FALL, HALO, VALLEY, deepNames, depthSpan, flight, isDeep } from './candyDepth';
import { ease, mix, clamp } from './candyScore';
import { UPDRAFT, CURRENT, EXPRESS, VOYAGE_MIX, voyageRoutes } from './candyVoyage';
const { sin, PI } = Math;
// Internal transition only. Keep the picked route for matching layouts.
export const QUICK = -1;

// These numbers are also the saved settings. Append new routes at the end.
export const DIVE = 1,
  DROP = 2,
  FLIP = 3,
  SLIDE = 4,
  RISE = 5,
  REVEAL = 6,
  ORBIT = 7,
  HINGE = 8,
  SKIM = 9,
  SWING = 10,
  SLALOM = 11,
  QUARTER = 12,
  GATE = 13,
  CRANE = 14,
  MATCH = 15,
  DOLLY = 23,
  FAN = 24,
  EIGHT = 25,
  SLING = 26;
export const routes = [
  '自动运镜',
  '纵深穿越',
  '下落回弹',
  '立体翻转',
  '横向滑行',
  '螺旋升起',
  '反向拉远',
  '绕轨侧拍',
  '天幕翻页',
  '贴地掠过',
  '钟摆换边',
  'S 弯穿梭',
  '四分之一转',
  '双翼开合',
  '高空俯瞰',
  '词间接力',
  ...deepNames,
  '变焦拉镜',
  '扇页轮转',
  '八字绕行',
  '蓄力甩镜',
  ...floatNames,
  ...dropNames,
  ...voyageRoutes,
];
export function trackSeed(key: string) {
  let s = 101;
  for (const ch of key) s = (Math.imul(31, s) + ch.charCodeAt(0)) | 0;
  return s >>> 0;
}

// Draw every item once, preferring a change of family and keeping items near
// the end of the previous round away from the beginning of the next.
export function deck(count: number, seed: number, family: (k: number) => number, firstGroup?: number) {
  const pool: number[] = [],
    recent: number[] = [];
  return (prefer?: (k: number) => number) => {
    if (!pool.length) for (let j = 1; j <= count; j++) pool.push(j);
    let best = 0,
      score = -Infinity;
    for (const [j, id] of pool.entries()) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      const rank =
        seed / 4294967296 +
        (prefer?.(id) ?? 0) -
        (recent.includes(id) ? 10 : 0) -
        (recent.length && family(recent[0]) === family(id) ? 3 : 0) +
        (!recent.length && family(id) === firstGroup ? 2 : 0);
      if (rank > score) {
        score = rank;
        best = j;
      }
    }
    const id = pool.splice(best, 1)[0];
    recent.unshift(id);
    recent.length = Math.min(recent.length, Math.max(1, Math.floor(count / 3)));
    return id;
  };
}
export const depthRoute = (id: number) => id === DIVE || id === DEEP_MIX || isDeep(id);
export function rotationPool(items: readonly number[], seed: number) {
  const ids = [...new Set(items)];
  const draw = deck(ids.length, seed, (k) => k);
  return () => (ids.length === 0 ? 0 : ids.length === 1 ? ids[0] : ids[draw() - 1]);
}
const families = [0, 1, 2, 3, 4, 5, 1, 4, 3, 2, 4, 2, 5, 1, 4, 1];
export function itinerary(
  lines: readonly { timeMs: number }[],
  seed: number,
  choice: number,
  depth = 1,
  enabled = true,
  selected: readonly number[] = [],
  drops = true,
  height = 1,
  preferred: readonly number[] = [],
  quickCut = 0,
) {
  let x = 0,
    y = 0,
    z = 0,
    roll = 0;
  const journeys = [UPDRAFT, CURRENT, EXPRESS];
  const regular = [
    ...Array.from({ length: MATCH }, (_, i) => i + 1).filter((id) => enabled || id !== DIVE),
    DOLLY,
    FAN,
    EIGHT,
    SLING,
    ...journeys,
  ];
  const normal = (n: number) => regular[n - 1];
  const pool = (selected.length ? selected : [choice]).filter(
    (id) => id > 0 && (enabled || !depthRoute(id)) && (drops || !(isDrop(id) || id === DROP_MIX)),
  );
  const pick = rotationPool(
    pool.flatMap((id) =>
      id === VOYAGE_MIX
        ? journeys
        : id === DEEP_MIX
          ? Array.from({ length: VALLEY - HALO + 1 }, (_, i) => HALO + i)
          : id === FLOAT_MIX
            ? Array.from({ length: FLOAT_MIX - LIFT }, (_, i) => LIFT + i)
            : id === DROP_MIX
              ? Array.from({ length: DROP_MIX - PLUNGE }, (_, i) => PLUNGE + i)
              : [id],
    ),
    seed ^ 0x58bb,
  );
  const fixed = pool.length === 1 ? pool[0] : 0;
  const draw = deck(regular.length, seed, (k) => {
    const id = normal(k);
    if (id >= UPDRAFT) return [2, 4, 5][id - UPDRAFT];
    return families[id] ?? [1, 3, 5, 4][id - DOLLY];
  });
  const deep = deck(VALLEY - HALO + 1, seed ^ 0x43afd1, (k) => k, 1);
  const floats = deck(FLOAT_MIX - LIFT, seed ^ 0xb64c9, (k) => k);
  const falls = deck(DROP_MIX - PLUNGE, seed ^ 0x79e36, (k) => k, 1);
  let lastDrop = -5,
    lastFlight = -4,
    lastFloat = -3;
  return Array.from({ length: lines.length + 1 }, (_, i) => {
    const gap = (lines[i + 1]?.timeMs ?? Infinity) - (lines[i]?.timeMs ?? 0);
    // Leave a gentler move between long runs. Prefer longer musical phrases,
    // but keep occasional depth moves in a fast verse.
    const due = enabled && i - lastDrop >= 2 && (i - lastFlight >= 4 || (i - lastFlight >= 3 && gap > 1750));
    const selectedRoute = pool.length > 1 || fixed === VOYAGE_MIX ? pick() : fixed || preferred[i];
    const falling =
      selectedRoute === DROP_MIX ||
      (!selectedRoute && drops && !due && i - lastFlight >= 2 && i - lastDrop >= 7 && gap >= 1580);
    const drift =
      selectedRoute === FLOAT_MIX ||
      (!selectedRoute && !due && i - lastFloat >= 5 && (gap >= 1520 || i - lastFloat >= 7));
    const route = falling
      ? PLUNGE - 1 + falls()
      : drift
        ? LIFT - 1 + floats()
        : selectedRoute === DEEP_MIX || (!selectedRoute && due)
          ? HALO - 1 + deep()
          : selectedRoute ||
            normal(
              draw((k) =>
                gap < 1450
                  ? [SLIDE, SWING, REVEAL, MATCH, DROP].includes(normal(k))
                    ? 0.55
                    : -0.27
                  : normal(k) > MATCH
                    ? 0.54
                    : 0,
              ),
            );
    const dir = trackSeed(seed + '|' + i) % 7 < 3 ? 1 : -1;
    const nextGap = (lines[i + 2]?.timeMs ?? Infinity) - (lines[i + 1]?.timeMs ?? 0);
    const span = Math.min(gap, nextGap);
    const quick = span < quickCut;
    const key = {
      x,
      y,
      z,
      roll,
      route: quick ? QUICK : route,
      designRoute: route,
      dir,
      deep: !quick && isDeep(route),
      float: !quick && isFloat(route),
      drop: !quick && isDrop(route),
      quick,
    };
    if (quick) {
      // Reduce distance instead of running the next lyric late. No tunnel
      // or large change of bank on either side of a very short line.
      const step = 0.12 + 0.17 * clamp(span / quickCut);
      x += dir * step;
      y += 155 * step * sin(i * 1.7);
      z -= 264 * step;
      roll *= 0.42;
      return key;
    }
    if (isDeep(route)) lastFlight = i;
    if (key.drop) {
      lastDrop = i;
      const [dx, dy, dz] = dropSpan(route, gap);
      x += dir * dx;
      y += dy * height;
      z += dz;
      roll = 0;
      return key;
    }
    if (key.float) {
      lastFloat = i;
      const [dx, dy, dz] = floatSpan(route);
      x += dir * dx;
      y += dy;
      z += dz;
      roll = 0.112 * sin(i * 1.4 + 0.69);
      return key;
    }
    if (key.deep) {
      z += depthSpan(route, gap) * depth;
      if (route === FALL) y -= 1480;
      return key;
    }
    switch (route) {
      case UPDRAFT:
        x += dir * 0.29;
        y += 804;
        z -= 158;
        break;
      case CURRENT:
        x += dir * 0.65;
        y -= 290;
        z += 115;
        break;
      case EXPRESS:
        x += dir * 0.46;
        z -= 740;
        break;
      case DOLLY:
        z -= 463;
        break;
      case FAN:
        x += dir * 0.49;
        y += 491;
        z -= 176;
        break;
      case EIGHT:
        x += dir * 0.61;
        z -= 308;
        break;
      case SLING:
        x += dir * 0.88;
        y -= 316;
        z -= 198;
        break;
      case DIVE:
        z -= 1060;
        break;
      case DROP:
        y -= 874;
        z -= 74;
        break;
      case FLIP:
        x += dir * 0.68;
        z -= 150;
        break;
      case RISE:
        x += dir * 0.52;
        y += 838;
        z += 296;
        break;
      case REVEAL:
        z += 723;
        break;
      case ORBIT:
        x += dir * 0.49;
        y -= 114;
        z -= 295;
        break;
      case HINGE:
        y += 756;
        z -= 112;
        break;
      case SKIM:
        x += dir * 0.68;
        y -= 435;
        z -= 483;
        break;
      case SWING:
        x += dir * 0.88;
        break;
      case SLALOM:
        y -= 975;
        z -= 380;
        break;
      case QUARTER:
        x += dir * 0.37;
        y += 550;
        z -= 128;
        break;
      case GATE:
        z -= 695;
        break;
      case CRANE:
        x += dir * 0.72;
        y += 236;
        z += 76;
        break;
      case MATCH:
        z -= 95;
        break;
      default:
        x += dir * 0.93;
        y += 244 * sin(i * 1.26);
        z += 115;
    }
    if (!axial(route)) roll = 0.164 * sin(i * 1.67 + 0.5);
    return key;
  });
}
export type Path = ReturnType<typeof itinerary>;
export const axial = (route: number) => [DIVE, REVEAL, GATE, MATCH, DOLLY].includes(route);
export function stop(path: Path, i: number, width: number, spacing: number, bank: number) {
  const k = path[i];
  return { ...k, x: k.x * width * spacing, y: k.y * spacing, z: k.z * spacing, roll: k.roll * bank };
}

// The same centreline drives the lens and the string of pearls visible
// between sets. All offsets vanish at both ends.
export function bend(route: number, dir: number, u: number, width: number) {
  const s = sin(PI * u),
    wave = sin(2 * PI * u);
  if (isFloat(route)) return floatBend(route, dir, u, width);
  switch (route) {
    case UPDRAFT:
      return { x: -dir * width * 0.14 * s, y: -108 * wave, z: 225 * s };
    case CURRENT:
      return { x: dir * width * 0.085 * wave, y: -243 * s + 108 * wave, z: 186 * wave };
    case EXPRESS:
      return { x: -dir * width * 0.155 * s, y: -126 * s, z: 115 * wave };
    case FAN:
      return { x: dir * 0.104 * width * s, y: -255 * s, z: 163 * s };
    case EIGHT:
      return { x: -dir * 0.156 * width * wave, y: 243 * sin(4 * PI * u) * s, z: -152 * s };
    case SLING:
      return { x: -dir * width * 0.174 * wave, y: 118 * wave, z: 133 * wave };
    case RISE:
      return { x: dir * s * width * 0.135, y: 0, z: -230 * s };
    case DROP: {
      const land = clamp((u - 0.28) / 0.72);
      return { x: 0, y: sin(land * PI) ** 2 * sin(PI * land * 2.6) * 94, z: 0 };
    }
    case SLIDE:
      return { x: 0, y: s * dir * 134, z: 0 };
    case ORBIT:
      return { x: dir * width * 0.084 * wave, y: 192 * s, z: 256 * s };
    case SKIM:
      return { x: 0, y: -270 * s, z: -121 * s };
    case SWING:
      return { x: 0, y: -382 * s, z: 150 * s };
    case SLALOM:
      return { x: dir * width * 0.176 * wave, y: 0, z: -102 * s };
    case QUARTER:
      return { x: dir * width * 0.19 * s, y: -163 * s, z: 0 };
    case CRANE:
      return { x: 0, y: 230 * s, z: 128 * s };
    default:
      return { x: 0, y: 0, z: 0 };
  }
}
export function lens(path: Path, p: number, width: number, spacing: number, bank: number) {
  const i = Math.floor(p),
    t = p - i;
  const a = stop(path, i, width, spacing, bank),
    b = stop(path, i + 1, width, spacing, bank);
  const { route, dir } = a;
  if (a.quick) {
    const u = t * t * (3 - 2 * t) + 0.057 * sin(2 * PI * t) * sin(PI * t);
    const arc = sin(PI * t) ** 2;
    return {
      x: mix(a.x, b.x, u),
      y: mix(a.y, b.y, u),
      z: mix(a.z, b.z, u),
      roll: mix(a.roll, b.roll, u),
      swivel: dir * 0.045 * arc,
      tilt: 0,
      pull: 55 * arc,
      free: 1 - 0.46 * arc,
      focus: 0,
      wide: 0,
      u,
    };
  }
  if (a.drop) {
    const f = descent(route, dir, t, width);
    return {
      x: mix(a.x, b.x, f.u) + f.x,
      y: mix(a.y, b.y, f.u) + f.y,
      z: mix(a.z, b.z, f.u) + f.z,
      roll: mix(a.roll, b.roll, f.u) + bank * f.bank,
      swivel: f.swivel,
      tilt: f.tilt,
      free: f.free,
      pull: f.pull,
      focus: 0,
      u: f.u,
      wide: f.wide,
    };
  }
  if (a.deep) {
    const f = flight(route, dir, t, b.z - a.z);
    return {
      x: a.x + f.x,
      y: a.y + f.y * spacing,
      z: mix(a.z, b.z, f.u),
      roll: a.roll + bank * dir * f.bank,
      swivel: f.swivel,
      tilt: f.tilt * spacing,
      free: f.free,
      pull: f.pull,
      focus: 0,
      u: f.u,
      wide: f.wide,
    };
  }
  // Start the wide sweeps earlier so they have time to settle by the first word.
  const broad = [ORBIT, SLALOM, CRANE, QUARTER, SWING, HINGE].includes(route);
  const u = a.float
    ? t * t * (3 - 2 * t) + 0.063 * sin(2 * PI * t) * sin(PI * t)
    : broad
      ? t * t * (3 - 2 * t) + 0.105 * sin(2 * PI * t) * sin(PI * t)
      : t * t * (3 - 2 * t);
  const s = sin(PI * u),
    wave = sin(2 * PI * u),
    offset = bend(route, dir, u, width);
  let swivel = 0,
    tilt = 0,
    twist = 0,
    pull = 180 * s,
    free = 1,
    focus = 0,
    wide = 0;
  if (a.float) {
    ({ swivel, tilt, twist, pull, wide } = floatLens(route, dir, s, wave));
    free = 1 - 0.74 * s;
  }
  switch (route) {
    case UPDRAFT:
      tilt = -0.43 * wave;
      swivel = dir * 0.24 * s;
      twist = 0.18 * wave;
      pull = 158 * s;
      free = 1 - s;
      wide = 4 * s;
      break;
    case CURRENT:
      tilt = 0.29 * s;
      swivel = -dir * 0.49 * wave;
      twist = -0.46 * s;
      pull = 190 * s - 95 * wave;
      wide = -3 * s;
      free = 1 - 0.8 * s;
      break;
    case EXPRESS:
      swivel = -dir * 0.42 * s;
      tilt = -0.27 * s;
      twist = 0.35 * wave;
      pull = -205 * s;
      wide = 13 * s * s;
      free = 1 - s;
      break;
    case DOLLY:
      pull = 674 * s;
      wide = -15 * s;
      free = 1 - s;
      twist = 0.136 * wave;
      break;
    case FAN:
      tilt = 0.26 * s;
      twist = 0.62 * s;
      swivel = -dir * 0.3 * s;
      pull = 316 * s;
      break;
    case EIGHT:
      swivel = dir * 0.41 * wave;
      tilt = 0.21 * sin(4 * PI * u) * s;
      twist = -0.39 * wave;
      pull = 327 * s;
      break;
    case SLING:
      swivel = dir * 0.33 * s;
      twist = 0.27 * wave;
      pull = 226 * wave;
      break;
    case DIVE:
      free = 1 - ease(Math.min(t, 1 - t) * 3.7);
      pull = 0;
      break;
    case DROP:
      tilt = -0.245 * s;
      twist = 0.048 * s;
      pull = 104 * s;
      break;
    case FLIP:
      swivel = dir * 0.33 * s;
      twist = 0.145 * s;
      pull = 316 * s;
      break;
    case RISE:
      tilt = 0.14 * s;
      twist = 0.69 * s;
      break;
    case REVEAL:
      pull = 374 * s;
      free = 1 - s;
      break;
    case ORBIT:
      swivel = dir * 0.89 * s;
      tilt = 0.27 * wave;
      twist = -0.16 * s;
      pull = 314 * s;
      break;
    case HINGE:
      tilt = 0.45 * s;
      pull = 282 * s;
      twist = 0.06 * wave;
      break;
    case SKIM:
      tilt = -0.74 * s;
      swivel = -0.27 * dir * s;
      pull = -118 * s;
      twist = -0.21 * s;
      break;
    case SWING:
      twist = 0.52 * wave;
      tilt = -0.22 * s;
      pull = 262 * s;
      break;
    case SLALOM:
      twist = -0.35 * wave;
      swivel = 0.33 * dir * wave;
      pull = 146 * s;
      break;
    case QUARTER:
      twist = 1.18 * s;
      pull = 292 * s;
      break;
    case GATE:
      swivel = dir * 0.14 * wave;
      pull = -166 * s;
      free = 1 - s;
      break;
    case CRANE:
      tilt = 0.97 * s;
      swivel = dir * 0.28 * wave;
      pull = 756 * s;
      twist = 0.19 * s;
      break;
    case MATCH:
      focus = s;
      free = 1 - s;
      pull = -425 * s;
      twist = -0.12 * wave;
      break;
  }
  return {
    x: mix(a.x, b.x, u) + offset.x,
    y: mix(a.y, b.y, u) + offset.y,
    z: mix(a.z, b.z, u) + offset.z,
    roll: mix(a.roll, b.roll, u) + bank * dir * twist,
    swivel,
    tilt,
    free,
    pull,
    focus,
    wide,
    u,
  };
}

// Continue the incoming direction through the landing. Sample the end of
// this actual route, including its bends, zoom and roll. Limiting the offset
// in frame units keeps a long tunnel as gentle as a short lateral pan.
export function followThrough(
  pose: ReturnType<typeof lens>,
  path: Path,
  active: number,
  width: number,
  spacing: number,
  bank: number,
  strength: number,
) {
  if (active === 0 || !strength) return;
  const end = stop(path, active, width, spacing, bank);
  const incoming = lens(path, active - 0.17, width, spacing, bank);
  const carry = (delta: number, limit: number, gain = 0.33) => strength * limit * Math.tanh((gain * delta) / limit);
  pose.x += carry(end.x - incoming.x, width * 0.034);
  pose.y += carry(end.y - incoming.y, path[active - 1].drop ? 83 : 35);
  pose.roll += carry(end.roll - incoming.roll, 0.029, 0.27);
  pose.swivel += carry(-incoming.swivel, 0.035, 0.31);
  pose.tilt += carry(-incoming.tilt, 0.031, 0.31);
  pose.pull += carry(end.z - incoming.z - incoming.pull, 58, 0.36);
  pose.wide += carry(-incoming.wide, 1.05, 0.19);
}

// Motion of each composition relative to the moving camera.
export function boardPose(path: Path, i: number, phase: number, bank: number) {
  const leaving = phase >= 0;
  const key = path[leaving ? i : i - 1] ?? path[i];
  const { route, dir } = key,
    side = leaving ? 1 : -1;
  const t = clamp(Math.abs(phase)),
    turn = ease((t - 0.05) / 0.81),
    fade = ease((t - 0.4) / 0.51);
  let x = 0,
    y = 0,
    z = 0,
    rx = 0,
    ry = 0,
    rz = 0,
    scale = 1,
    opacity = 1 - (leaving ? fade : ease((t - 0.28) / 0.62));
  if (key.drop) {
    const u = dropProgress(route, leaving ? t : 1 - t);
    const peel = leaving ? ease(u / 0.24) : ease((1 - u) / 0.32);
    opacity = 1 - ease(((leaving ? u : 1 - u) - 0.12) / 0.26);
    rx = side * 0.56 * peel;
    rz = side * dir * 0.18 * peel * bank;
    z = -119 * peel;
    scale = 1 - 0.13 * peel;
  }
  if (key.deep) {
    if (route === BACK) {
      opacity = leaving ? 1 - ease((t - 0.43) / 0.31) : 1 - ease((t - 0.16) / 0.195);
      if (leaving) rz = -dir * 0.31 * turn * bank;
    } else {
      opacity = leaving ? 1 - ease((t - 0.18) / 0.215) : 1 - ease((t - 0.52) / 0.39);
    }
  }
  if (key.float) {
    const lift = route === FEATHER ? -1 : 1;
    rx = -side * lift * 0.22 * turn;
    ry = side * dir * 0.34 * turn;
    rz = -dir * side * (route === ROLL ? 0.52 : 0.15) * turn * bank;
    y = side * lift * 69 * turn;
    z = -109 * turn;
    opacity = 1 - ease((t - 0.32) / 0.53);
    if (route === SPACE && leaving) {
      opacity = 1 - ease((t - 0.21) / 0.32);
      x = -dir * 370 * turn;
    }
  }
  if (route === DIVE && leaving) opacity = 1 - ease((t - 0.29) / 0.3);
  if (route === QUICK) {
    opacity = 1 - ease((t - 0.28) / 0.42);
    ry = side * dir * 0.12 * turn;
    scale = 1 - 0.07 * turn;
  }
  if (route === UPDRAFT) {
    rx = -side * 0.48 * turn;
    rz = side * dir * 0.16 * turn * bank;
  }
  if (route === CURRENT) {
    ry = -side * dir * 0.51 * turn;
    y = side * 93 * turn;
  }
  if (route === EXPRESS) {
    ry = side * dir * 0.73 * turn;
    x = -side * dir * turn * 204;
    opacity = 1 - ease((t - (leaving ? 0.19 : 0.47)) / 0.34);
  }
  if (route === FLIP) {
    ry = side * dir * turn * 1.63;
    z = -160 * turn;
  }
  if (route === DROP && !leaving) {
    rx = t * 0.54;
    y = -118 * sin(t * PI * 2.8) * Math.min(1, t * 3.6);
  }
  if (route === RISE && leaving) rx = -0.61 * t;
  if (route === REVEAL) {
    if (leaving) {
      scale = 1 - 0.61 * turn;
      rz = -dir * turn * 0.37 * bank;
      opacity = 1 - ease((t - 0.29) / 0.39);
    } else {
      opacity = 1 - ease((t - 0.2) / 0.49);
      z = -176 * turn;
    }
  }
  if (route === ORBIT) {
    ry = -side * dir * 0.77 * turn;
    z = -158 * turn;
  }
  if (route === HINGE) {
    rx = -side * 1.75 * turn;
    y = side * 126 * sin(turn * PI);
    z = -248 * turn;
  }
  if (route === SKIM) {
    rx = side * 0.56 * turn;
    rz = dir * 0.21 * turn * bank;
  }
  if (route === SWING) rz = -side * dir * 0.69 * turn * bank;
  if (route === SLALOM) ry = side * dir * 0.54 * turn;
  if (route === QUARTER) {
    rz = -side * dir * 0.87 * turn * bank;
    rx = -side * 0.44 * turn;
  }
  if (route === GATE && leaving) opacity = 1 - ease((t - 0.36) / 0.36);
  if (route === CRANE) {
    rx = -0.48 * turn;
    rz = dir * side * 0.26 * turn * bank;
  }
  if (route === DOLLY) {
    z = -148 * turn;
    scale = 1 - 0.4 * turn;
    ry = side * dir * 0.34 * turn;
    opacity = 1 - ease((t - 0.28) / 0.44);
  }
  if (route === FAN) {
    rx = side * 0.67 * turn;
    ry = -side * dir * turn;
    rz = side * dir * 1.08 * turn * bank;
    z = -194 * turn;
  }
  if (route === EIGHT) {
    ry = -side * dir * 0.65 * turn;
    rx = 0.47 * turn;
  }
  if (route === SLING) {
    rz = side * dir * 0.42 * turn * bank;
    ry = 0.51 * dir * turn;
  }
  if (route === MATCH) {
    opacity = 1 - ease((t - 0.3) / 0.41);
    z = -103 * turn;
  }
  return { x, y, z, rx, ry, rz, scale, opacity };
}
