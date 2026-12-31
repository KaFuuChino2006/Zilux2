import { cutHandle, kineticDefaults, type KineticSettings } from './kineticSettings';
import { limit } from './kineticScore';
import { railAlong, railBend, type CameraRoute } from './kineticRoutes';

export const focal = 1450;
const { sin, cos, exp, PI } = Math;
export function ease(t: number) {
  const u = limit(t);
  return u * u * (3 - 2 * u);
}

// A gentle slow-fast-slow clock for route rolls and swings. Unlike a strong
// smoothstep it keeps a broad, nearly even middle, so a full barrel roll or
// multi-wave swing does not pile all of its speed into one spike.
function phaseEase(t: number) {
  const u = limit(t), r = 0.22;
  const area = (x: number) => {
    if (x <= 0) return 0;
    if (x >= 1) return 1 - r;
    if (x < r) {
      const q = x / r;
      return r * (q ** 3 - 0.5 * q ** 4);
    }
    if (x > 1 - r) {
      const q = (1 - x) / r;
      return 1 - r - r * (q ** 3 - 0.5 * q ** 4);
    }
    return 0.5 * r + x - r;
  };
  return area(u) / (1 - r);
}

// cubic-bezier(x1, 0, x2, 1). Solve x(s) = elapsed time before sampling
// y(s) = 3s² - 2s³. Horizontal handles match the moving reading path at
// both ends without stopping the underlying camera.
function cutBezier(time: number, x1: number, x2: number) {
  if (time <= 0 || time >= 1) return limit(time);
  const c = 3 * x1, b = 3 * x2 - 2 * c, a = 1 - b - c;
  let s = time, lo = 0, hi = 1;
  for (let i = 0; i < 12; i++) {
    const error = ((a * s + b) * s + c) * s - time;
    if (Math.abs(error) < 1e-8) break;
    if (error < 0) lo = s;
    else hi = s;
    const candidate = s - error / ((3 * a * s + 2 * b) * s + c);
    s = candidate > lo && candidate < hi ? candidate : (lo + hi) * 0.5;
  }
  return s * s * (3 - 2 * s);
}

export function cutMotion(p: number, window: number, frames: number, focus = 100, brakeFocus = focus) {
  const u = limit(p);
  const x1 = cutHandle(focus), x2 = 1 - cutHandle(brakeFocus);
  const slide = cutBezier(u, x1, x2);
  const lag = Math.tanh((frames * 1000) / (60 * Math.max(1, window)) * 3.8);
  // Stagger changes the channel clocks, keeping the same S curve and endpoints.
  const shift = 4 * u * (1 - u) * lag;
  const channel = (offset: number) => shift ? cutBezier(u + shift * offset, x1, x2) : slide;
  const zoom = channel(0.19);
  const bank = channel(-0.135);
  return {
    time: u, slide, zoom, bank,
    lift: sin(PI * zoom),
    twist: sin(PI * bank),
    trail: sin(PI * channel(-0.2)),
  };
}

export type ReadingPath = {
  x: number; y: number; push: number; startX: number; startY: number; endX: number; endY: number;
};
export type View = {
  x: number; y: number; distance: number; roll: number;
  originX: number; originY: number; yaw?: number;
};
const distance = (z: number) => focal * exp(Math.max(-3, Math.min(3, z)));

// Follow the reading direction from the first phrase to the last. Each line
// has its own local rail. The two rails overlap during the hand-off.
export function flight(
  position: number,
  _ms: number,
  width: number,
  height: number,
  o: KineticSettings,
  amplitude: number,
  slope: number,
  path: ReadingPath = { x: 1, y: 0, push: 1, startX: 0, startY: 0, endX: 0, endY: 0 },
): View {
  const t = position - 0.5;
  const pace = o.pace * 0.01;
  const travel = amplitude * pace;
  const sweep = travel * o.sweep * 0.01;
  const lens = travel * o.zoom * 0.01;
  const open = (1 - ease((position + 0.09) / 0.68)) * o.follow * 0.01 * limit(o.spread * 0.01);
  return {
    originX: 0, originY: 0,
    x: width * sweep * (0.064 * path.x * t + 0.58 * path.startX * open),
    y: height * sweep * (0.064 * path.y * t + 0.51 * path.startY * open),
    distance: distance(-lens * (0.114 * path.push * t + (0.124 - 0.036 * path.push) * open)),
    roll: travel * o.spin * 0.01 * (0.033 * path.x * t - 0.12 * slope * open),
  };
}

const posterGap = (o: KineticSettings) => o.motion * 0.01 * (o.lineDistance * 0.01);

// The peak is just ahead of the new vocal. Long instrumental gaps cannot
// stretch a cut into seconds, and adjacent quick cuts never overlap.
export function cameraCut(ms: number, start: number, before: number, after: number, o: KineticSettings) {
  const span = Math.max(1, Math.min(12.6 * o.cutSpan, before * 0.88, after * 0.85));
  const lead = Math.min(54, span * 0.08);
  const vocalPhase = 0.5 + (ms - start + lead) / span;
  // Leave enough time for the first word to clear the edge on long moves.
  // Shift the whole camera window, keeping its duration and the letter clock.
  // (0.5 + 0.08 + 0.062) * 0.88 < 0.57, the standby interval in frameAt.
  const advance = 0.062 * ease((posterGap(o) - 0.84) / 0.94);
  const t = vocalPhase + advance;
  // Opacity and the letter pickup use elapsed time, not the steepest part of
  // the camera S curve. Changing the zoom ramp must not turn a fade into a cut.
  const phase = limit(t);
  const overlap = 1.5 * Math.tanh(o.overlap * 0.008);
  const pickup = (1 - ease((vocalPhase - 0.39) / 0.44)) * Math.min(192, 0.175 * span) * overlap;
  const handoff = start - lead + (0.12 - advance) * span;
  return { ...cutMotion(t, span, o.stagger, o.focus, o.brakeFocus), phase, overlap, pickup, handoff };
}

// Rebase the world at the outgoing poster for each cut. The two origins stay
// a fixed distance apart while one camera passes between their reading paths.
export function transfer(
  from: View,
  to: View,
  motion: ReturnType<typeof cutMotion>,
  route: CameraRoute,
  width: number,
  height: number,
  o: KineticSettings,
  strength: number,
  slope: number,
  reading: ReadingPath,
) {
  const { slide, lift, twist, zoom, trail, time, bank } = motion;
  const swing = phaseEase(time);
  const gap = posterGap(o);
  const spin = strength * o.spin * 0.01;
  let x = 1, y = 0, travel = slide, arc = 0, turn = 0, yaw = 0, extraRoll = 0;
  let dolly = 0.12 * lift, roll = 0.055 * twist;
  let reach = 1;
  const plain = route === 'up' || route === 'down' || route === 'left' || route === 'right';
  switch (route) {
    case 'pull':
      x = -1;
      y = -0.46;
      arc = 0.065 * trail;
      dolly = 0.29 * lift * o.pullDepth * 0.01;
      roll = x * 0.045 * twist * o.pullRoll * 0.01;
      break;
    case 'push':
      x = 1;
      y = -0.46;
      arc = 0.065 * trail;
      dolly = (0.24 * lift - 0.27 * trail) * o.pushDepth * 0.01;
      roll = x * 0.045 * twist * o.pushRoll * 0.01;
      break;
    case 'cross':
      y = 0.88 * o.crossSlope * 0.01;
      arc = 0.12 * trail * o.crossArc * 0.01;
      roll = Math.sign(y) * 0.111 * twist * o.crossRoll * 0.01;
      break;
    case 'rise':
      y = -0.88 * o.riseSlope * 0.01;
      arc = 0.12 * trail * o.riseArc * 0.01;
      roll = Math.sign(y) * 0.111 * twist * o.riseRoll * 0.01;
      break;
    case 'drop':
      x = o.dropDrift * 0.01; y = 1;
      arc = 0.05 * trail * o.dropArc * 0.01;
      break;
    case 'row':
      x = cos(slope); y = sin(slope) * width / height * o.rowTilt * 0.01;
      arc = 0.05 * trail * o.rowArc * 0.01;
      break;
    case 'arch':
      roll = 0.19 * sin(2 * PI * bank) * o.archRoll * 0.01;
      dolly = 0.22 * lift * o.archLift * 0.01;
      break;
    case 'slalom':
      x = 0; y = -1;
      roll = -0.24 * sin(2 * PI * bank) * o.slalomRoll * 0.01;
      dolly = 0.16 * lift * o.slalomLift * 0.01;
      break;
    case 'corner':
      y = 1;
      roll = -0.34 * twist * twist * o.cornerRoll * 0.01;
      dolly = 0.27 * lift * o.cornerLift * 0.01;
      break;
    case 'pivot':
      // A quarter turn in world space. The new board is already oriented
      // along the exit tangent, so the camera never has to roll back.
      y = 1;
      turn = o.pivotAngle * (PI / 180) * Math.max(-1, Math.min(1, spin / 0.85));
      roll = 0;
      dolly = 0.31 * lift * o.pivotLift * 0.01;
      break;
    case 'whip':
      x = -1; y = 0.07;
      travel -= 0.14 * sin(2 * PI * time) * sin(PI * time) * o.whipPull * 0.01;
      roll = 0.17 * sin(2 * PI * swing) * o.whipRoll * 0.01;
      dolly = (-0.13 * sin(2 * PI * time) ** 2 + 0.07 * lift) * o.whipLift * 0.01;
      break;
    case 'overview':
      x = -1; y = 0.66;
      dolly = (0.58 * lift + 0.21 * trail) * o.overviewHeight * 0.01;
      roll = -0.18 * twist * o.overviewRoll * 0.01;
      break;
    case 'portal':
      x = 0.64; y = -1;
      dolly = (0.32 * lift - 0.29 * trail) * o.portalDepth * 0.01;
      roll = 0.28 * twist * o.portalRoll * 0.01;
      break;
    case 'fold':
      yaw = o.foldAngle * (PI / 180) * Math.tanh(strength * 1.45);
      dolly = (0.28 * lift + 0.12 * trail) * o.foldDepth * 0.01;
      roll = -0.06 * twist * o.foldRoll * 0.01;
      break;
    case 'flip':
      // A full half turn around the vertical axis. Both pages stand edge-on
      // at the midpoint, so the printed spine carries the eye across.
      x = 1; y = 0;
      yaw = o.flipAngle * (PI / 180);
      dolly = -0.17 * lift * o.flipDepth * 0.01;
      roll = 0.04 * twist * o.flipRoll * 0.01;
      break;
    case 'barrel': {
      // Whole turns keep both ends upright; spin reverses and doubles them.
      x = 1; y = -0.12;
      const turns = Math.abs(spin) < 1e-6 ? 0 : Math.round(o.barrelTurns) * (spin < 0 ? -1 : 1);
      extraRoll = turns * PI * 2 * swing;
      dolly = (0.08 * lift - 0.2 * trail) * o.barrelDepth * 0.01;
      roll = 0.03 * twist;
      break;
    }
    case 'pulse':
      x = 1; y = -0.08;
      dolly = (-0.74 * lift - 0.08 * trail) * o.pulseDepth * 0.01;
      roll = 0.035 * twist * o.pulseRoll * 0.01;
      break;
    case 'spiral':
      x = 1; y = -0.12;
      dolly = (0.1 * lift - 0.18 * trail) * o.spiralDepth * 0.01;
      roll = 0.5 * sin(2 * PI * swing) * o.spiralRoll * 0.01;
      arc = 0.06 * trail;
      break;
    case 'zigzag':
      x = 1; y = 0.16;
      dolly = (0.2 * lift + 0.04 * trail) * o.zigzagDepth * 0.01;
      roll = 0.3 * sin(3 * PI * swing) * o.zigzagRoll * 0.01;
      break;
    case 'hop': {
      const hops = Math.max(0, Math.round(o.hopCount));
      const bounce = hops ? sin(PI * hops * slide) ** 2 : 0;
      x = 1; y = -0.05;
      dolly = (0.16 * bounce + 0.06 * lift) * o.hopDepth * 0.01;
      roll = 0.13 * sin(2 * PI * hops * swing) * o.hopRoll * 0.01;
      break;
    }
    case 'wave': {
      const waves = Math.max(0, Math.round(o.waveCount));
      x = 1; y = 0.1;
      dolly = (0.14 * lift - 0.06 * trail) * o.waveDepth * 0.01;
      roll = 0.34 * sin(PI * waves * swing) * o.waveRoll * 0.01;
      break;
    }
    case 'drift':
      x = 1; y = 0.44;
      travel -= 0.035 * sin(2 * PI * time) * sin(PI * time) * o.driftSlip * 0.01;
      dolly = (0.07 * lift - 0.13 * trail) * o.driftDepth * 0.01;
      roll = 0.66 * sin(PI * swing) * o.driftLean * 0.01;
      break;
    case 'up':
    case 'down':
    case 'left':
    case 'right':
      x = route === 'left' ? -1 : route === 'right' ? 1 : 0;
      y = route === 'up' ? -1 : route === 'down' ? 1 : 0;
      dolly = 0;
      reach = o.plainDistance * 0.01;
      roll = 0.045 * twist * o.plainRoll * 0.01;
      break;
  }
  // Measure in viewport units, including portrait canvases and dolly shots.
  const length = Math.hypot(x, y);
  const dx = width * gap * reach * x / length, dy = height * gap * reach * y / length;
  const bend = plain ? 0 : railBend(route, slide, o);
  const along = plain ? 0 : railAlong(route, slide, o);
  const px = dx * (travel + along) + width * gap * bend * y / length;
  const py = dy * (travel + along) - height * gap * bend * x / length;
  arc *= Math.min(1, gap);
  const tail = plain ? 0 : Math.min(1, gap) * 0.32 * lift * (1 - slide) * strength * o.sweep * 0.01;
  // Pull back most where the unoccupied space is widest. The staggered
  // dolly, banking and lateral motion still have separate velocity peaks.
  const clearance = plain ? 0 : Math.log1p(Math.max(0, gap - 0.65) * 0.42) * sin(PI * slide);
  const c = cos(turn), s = sin(turn);
  const yawMix = swing;
  const camera = {
    x: from.x * (1 - slide) + (c * to.x - s * to.y) * slide + width * (tail * reading.endX + arc * y / length),
    y: from.y * (1 - slide) + (s * to.x + c * to.y) * slide + height * (tail * reading.endY - arc * x / length),
    distance: (from.distance * (1 - zoom) + to.distance * zoom) *
      distance((clearance + dolly * strength) * o.zoom * 0.01) / focal,
    roll: from.roll * (1 - slide) + to.roll * slide + roll * spin + extraRoll - turn * swing,
  };
  // Project the common world camera into each board's local frame.
  return {
    from: { ...camera, originX: -px, originY: -py, yaw: yaw * yawMix },
    to: {
      x: c * camera.x + s * camera.y, y: c * camera.y - s * camera.x,
      originX: c * (dx - px) + s * (dy - py), originY: c * (dy - py) - s * (dx - px),
      distance: camera.distance, roll: camera.roll + turn, yaw: -yaw * (1 - yawMix),
    },
    dx, dy, gap,
  };
}

// One bounded entrance per sentence. Part of the interval is reserved for
// stagger so the last layer also reaches its final position before the cut.
export function settleTime(o: KineticSettings, span: number) {
  return Math.max(0, Math.min(2580, 0.86 * span) * o.settle * 0.01);
}

export function settleLead(duration: number) {
  return Math.min(265, duration * 0.11);
}

// Integral of a single velocity lobe: zero speed at both endpoints, one
// acceleration peak and an adjustable deceleration tail. No repeating phase.
export function arrival(progress: number, braking: number) {
  if (progress <= 0) return 0;
  if (progress >= 1) return 1;
  const power = 2 + 0.017 * braking;
  return limit(1 - (1 - progress) ** power * (1 + power * progress));
}

// The row reaches its target with zero velocity, then leans a little past it
// and returns. Both ends of the tail are flat, so the settle has no hard stop.
export function rowSway(elapsed: number, duration: number, o: KineticSettings) {
  if (!o.landing || elapsed <= 0) return 0;
  const stretch = Math.max(0.35, o.softness * 0.01);
  const span = Math.max(180, Math.min(1500, duration * 1.1 * stretch));
  const u = elapsed / span;
  if (u >= 1) return 0;
  const wave = sin(PI * u) * sin(2 * PI * u) * (1 - u);
  return -(o.landing * 0.01) * 0.22 * wave;
}

// Compress the fast part of the motion without cutting away the settling tail.
function launch(t: number, speed: number) {
  const gain = 1 + 0.009 * speed;
  return t * gain / (1 + (gain - 1) * t);
}

export function settle(age: number, duration: number, layer: number, o: KineticSettings) {
  if (!duration || !o.flow || age >= duration) return { remaining: 0, landed: 1, progress: 1 };
  const stagger = 0.68 * Math.tanh(o.layerStagger * 0.0034);
  const progress = limit((age / duration - stagger * layer / 3) / (1 - stagger));
  const travel = launch(progress, o.rush);
  const landed = arrival(travel, o.braking);
  // Keep the local sequence running after the large shapes have arrived.
  return { remaining: 1 - landed, landed, progress: 0.7 * progress + 0.3 * travel };
}

// Distances are fractions of the viewport. Every trajectory returns the
// identity at rest, including the curved and two-stage paths.
export function plateMotion(style: number, layer: number, dir: number, rest: number, flow: number) {
  const side = layer % 2 ? -1 : 1;
  const bank = layer < 2 ? -1 : 1;
  const depth = [0.78, 0.95, 1, 1.14][layer];
  const arc = 4 * rest * (1 - rest);
  let x = 0, y = 0, angle = 0, sx = 0, sy = 0;
  switch (style) {
    case 1:
      x = side * 0.65 * rest;
      y = -side * 0.49 * rest;
      angle = side * 0.22 * rest;
      break;
    case 2:
      x = bank * 0.27 * rest;
      y = side * 0.36 * rest;
      angle = side * 1.22 * rest;
      sx = sy = -0.28 * rest;
      break;
    case 3:
      x = side * 0.33 * rest;
      y = bank * 0.29 * rest;
      sx = sy = 1.46 * rest;
      angle = bank * 0.19 * rest;
      break;
    case 4:
      y = side * 0.58 * rest;
      sy = -0.94 * rest;
      sx = 0.32 * rest;
      angle = -side * 0.31 * rest;
      break;
    case 5:
      x = side * (layer < 2 ? 0.74 : 0.1) * rest;
      y = bank * (layer < 2 ? 0.16 : 0.86) * side * rest;
      angle = bank * 0.23 * rest;
      break;
    case 6:
      x = bank * 0.09 * arc;
      y = side * 0.91 * rest;
      sy = 0.33 * rest;
      break;
    case 7:
      x = [1, -1, -1, 1][layer] * 0.99 * rest;
      sx = 0.47 * arc;
      sy = -0.25 * arc;
      break;
    case 8:
      x = side * 0.64 * rest;
      y = bank * 0.78 * rest;
      angle = side * bank * 0.51 * rest;
      sx = sy = -0.54 * rest;
      break;
    case 9:
      x = bank * 0.72 * sin(rest * PI * 0.54);
      y = side * (0.46 * rest - 0.37 * arc);
      angle = bank * 0.83 * rest;
      break;
    case 10:
      x = side * 0.79 * ease(rest / 0.67);
      y = bank * 0.87 * ease((rest - 0.29) / 0.71);
      angle = -side * 0.13 * arc;
      break;
    case 11:
      x = bank * 0.23 * rest;
      y = side * 0.35 * rest;
      sx = sy = (layer === 0 || layer === 3 ? -0.94 : 1.85) * rest;
      angle = bank * 0.52 * rest;
      break;
    case 12:
      x = bank * (0.55 * rest + 0.12 * arc);
      y = side * 1.03 * rest;
      sx = -0.45 * arc;
      sy = 0.71 * arc;
      angle = side * 0.39 * arc;
      break;
  }
  const amount = flow * 0.01 * depth;
  return {
    x: x * dir * amount, y: y * amount, angle: angle * dir * amount,
    sx: Math.max(0.055, 1 + sx * amount), sy: Math.max(0.055, 1 + sy * amount),
  };
}

// Underdamped unit step with zero initial velocity. Vertical and lateral waves
// lag each other, allowing the bottom to land before the crown settles.
function response(t: number, damping: number) {
  if (t <= 0) return 0;
  return 1 - exp(-t * damping) * (cos(t) + damping * sin(t));
}
export function pop(
  elapsed: number,
  landingAge: number,
  duration: number,
  o: KineticSettings = kineticDefaults,
  ripple = 0,
  shaped = false,
) {
  const tempo = Math.min(1, Math.max(0.14, duration / 1460)) * o.softness * 0.01;
  const speed = 1 / Math.max(0.0001, tempo);
  const t = Math.max(0, elapsed) * speed / Math.max(0.0001, o.typeTime * 0.01);
  const landing = landingAge * speed;
  const spring = o.spring * 0.01;
  const damping = 0.56 * o.damping * 0.01;
  const intro = shaped ? 1 : ease(t / 260);
  const rebound = shaped ? 0 : response(t * 0.0118, damping) - intro;
  const attack = intro + spring * rebound;
  const breathe = (v: number) => response(v * 0.0125, damping) - response((v - 166) * 0.0125, damping);
  const prep = ease((landing + 194) / 135) * (1 - ease((landing + 59) / 130));
  const jump = (breathe(landing + 42) - 0.48 * prep + ripple * o.wave * 0.01) * spring;
  const tail = (breathe(landing - 33) - 0.42 * prep) * spring;
  const stretch =
    o.squash *
    0.01 *
    (0.165 * jump -
      0.093 * tail +
      (shaped ? 0 : 0.22 * spring * (response(t * 0.011, damping) - response((t - 75) * 0.011, damping))));
  const strain = Math.tanh(stretch) * 1.38;
  return {
    x: attack * exp(-0.69 * strain),
    y: attack * exp(strain),
    lift: o.bob * 0.01 * (-0.19 * jump - 0.097 * tail - 0.154 * spring * rebound),
    tilt: 0.078 * tail + 0.09 * spring * rebound,
    shear: 0.147 * (jump - tail) + 0.088 * strain,
    approach: shaped ? 0 : 1 - ease(t / 376),
  };
}

export const stillLetter = {
  x: 1, y: 1, lift: 0, tilt: 0, shear: 0, approach: 0, dx: 0, dy: 0, opacity: 1, reveal: 1, split: 0,
};

// Choose which glyphs receive the elastic overshoot. Index zero anchors the
// phrase, then every Nth glyph accents the rhythm; punctuation stays still.
export function bounceAccent(index: number, every: number, text: string) {
  const step = Math.round(every);
  return step > 0 && index % step === 0 && !/\p{P}/u.test(text);
}

// All seven styles derive position, squash and recoil from time since entry.
// The lyric timestamp is used for colour only. A finite envelope also lands
// the glyph exactly when damping is set to zero.
export function letterMotion(
  elapsed: number, span: number, o: KineticSettings, index: number, style: number, side: number, tilt: number,
  widthEm: number, heightEm: number, anchor: number, bounce = true,
) {
  const tempo = Math.min(1, Math.max(0.14, span / 1460)) * o.softness * 0.01;
  const clock = tempo * o.typeTime * 0.01;
  if (!clock || elapsed >= 790 * clock) return stillLetter;
  const local = elapsed / clock;
  const ripple = sin(index * 1.68) * 0.32 * sin(PI * limit(local / 358)) ** 2;
  const landingAge = (local - (style === 1 ? 163 : 132)) * tempo;
  // Elastic overshoot is a rhythm accent, not a per-glyph default. Letters
  // between accents still receive a gentle overshoot and long settle, scaled
  // by the landing control so the phrase never feels like it hits a wall.
  const springed = bounce ? o : { ...o, spring: o.spring * Math.max(0, o.landing) * 0.01 };
  const pose = { ...stillLetter, ...pop(elapsed, landingAge, span, springed, ripple, style !== 1) };
  const tail = 1 - ease((local - 426) / 364);
  pose.x = 1 + (pose.x - 1) * tail;
  pose.y = 1 + (pose.y - 1) * tail;
  pose.tilt *= tail;
  pose.shear *= tail;
  pose.lift *= tail;
  const t = launch(limit(local / 378), o.rush * 0.72);
  if (t === 1) return pose;
  const r = 1 - arrival(t, 95);
  const spring = sin(PI * t) ** 2 * springed.spring * 0.01;
  const travel = r - 0.075 * spring * t;
  const alternating = index % 2 ? 1 : -1;
  const reachX = Math.min(14, widthEm) * o.travel * 0.01;
  const reachY = Math.min(10, heightEm) * o.travel * 0.01;
  const lane = (index % 3 - 1) * 0.055;
  // Letters approach from the nearer margin and curve outside the baseline
  // before braking. This keeps them clear of already typeset neighbours.
  const edge = Math.sign(anchor) || alternating;
  const bend = -side * Math.min(1.48, heightEm * 0.28) * sin(PI * r) * o.travel * 0.01;
  pose.opacity = ease(t / 0.18);
  if (style === 1) {
    pose.dx = side * reachX * 0.093 * r;
    pose.dy = alternating * reachY * (0.36 + lane) * r;
  } else if (style === 2) {
    pose.dx = edge * reachX * (0.32 + lane) * travel;
    pose.dy = 0.72 * bend;
    pose.x *= 1 + 0.34 * travel;
    pose.y *= 1 - 0.33 * r;
    pose.shear += edge * 0.31 * travel;
  } else if (style === 3) {
    const angle = (PI / 2) * (1 - ease(t / 0.78)) - 0.21 * spring;
    pose.y *= cos(angle);
    pose.dy = -side * (1 - cos(angle)) * 0.52 - side * reachY * 0.33 * r;
    pose.dx = lane * reachX * r;
    pose.shear += side * 0.38 * sin(angle);
    pose.tilt += 0.09 * side * sin(angle);
  } else if (style === 4) {
    const a = side * 1.26 * travel;
    pose.dx = 0.34 * reachX * (sin(a + tilt) - sin(tilt));
    pose.dy = side * 0.44 * reachY * (cos(a + tilt) - cos(tilt)) - 0.21 * spring;
    pose.tilt -= side * a * 0.88;
    pose.x *= 1 - 0.76 * r;
    pose.y *= 1 - 0.76 * r;
  } else if (style === 5) {
    const scale = exp(0.81 * r - 0.13 * spring);
    pose.x *= scale;
    pose.y *= scale;
    pose.tilt += 0.19 * travel;
    pose.opacity = ease(t / 0.34);
    pose.dx = alternating * reachX * 0.18 * r;
    pose.dy = side * reachY * 0.29 * r;
  } else if (style === 6) {
    pose.dy = 0.83 * travel;
    pose.dx = side * 0.25 * reachX * r;
    pose.reveal = 1 - (1 - t) ** 2;
    pose.y *= 1 + 0.35 * travel;
  } else if (style === 7) {
    pose.split = side * (0.62 + 0.21 * reachX) * travel;
    pose.dy = alternating * reachY * 0.19 * r;
    pose.y *= 1 - 0.32 * r;
  } else if (style === 8) {
    pose.dx = edge * (0.56 + lane) * reachX * travel;
    pose.dy = bend + side * reachY * 0.065 * r;
    pose.x *= 1 + 0.49 * r;
    pose.shear += edge * 0.45 * r;
  } else if (style === 9) {
    pose.dy = alternating * reachY * (0.68 + lane) * travel;
    pose.dx = side * reachX * 0.08 * r;
    pose.x *= 1 - 0.34 * r;
    pose.y *= 1 + 0.56 * r;
    pose.tilt += alternating * 0.29 * r;
  } else if (style === 10) {
    const angle = side * alternating * (1.32 + lane) * r;
    pose.dx = 0.39 * reachX * sin(angle);
    pose.dy = side * reachY * (0.54 * (cos(angle) - 1) + 0.16 * sin(PI * r));
    pose.tilt -= angle;
    pose.x *= 1 - 0.55 * r;
    pose.y *= 1 - 0.55 * r;
  } else if (style === 11) {
    const scale = exp(-2.45 * r + 0.083 * spring);
    pose.x *= scale;
    pose.y *= scale;
    pose.dx = -side * reachX * (0.32 + lane) * r;
    pose.dy = alternating * reachY * 0.39 * r;
    pose.tilt += side * 0.54 * travel;
  }
  return pose;
}
