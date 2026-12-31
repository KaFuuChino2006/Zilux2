import { ease } from './kineticMotion';
import { limit, type Poster } from './kineticScore';
import type { KineticSettings } from './kineticSettings';

// Use the outgoing shot's clock, independent of camera speed. Never start
// before frameAt has handed us the outgoing side of a short line.
export function exitClock(line: Poster, ms: number, handoff: number, o: KineticSettings) {
  if (!o.exitTime || !o.exitTravel || o.exit === 5) return 0;
  const duration = Math.min(6.2 * o.exitTime, (line.end - line.start) * 0.50);
  return limit(1 - (handoff - ms) / Math.max(1, duration));
}

export function exitPlan(time: number, shape: number, dx: number, dy: number, o: KineticSettings) {
  const length = Math.hypot(dx, dy);
  const style = o.exit || ([3, 14, 21, 22, 28, 32, 38, 40, 43, 46].includes(shape) ? 1 :
    [5, 11, 16, 24, 26, 29, 33, 34, 42, 44].includes(shape) ? 2 :
      [2, 8, 10, 13, 17, 19, 23, 27, 30, 36, 37, 41, 45, 47].includes(shape) ? 3 : 4);
  return {
    time, style, strength: o.exitTravel * 0.01,
    stagger: 0.72 * Math.tanh(o.exitStagger * 0.007),
    // Move with the image as the camera travels towards the next board.
    x: length ? -dx / length : -1, y: length ? -dy / length : 0,
  };
}

export type ExitPlan = ReturnType<typeof exitPlan>;

// Foreground marks peel away first. Rows depart in reading order, with
// the final syllable retaining the widest window for a late attack.
export function exitPhase(plan: ExitPlan, order: number) {
  const u = limit((plan.time - plan.stagger * order) / (1 - plan.stagger));
  return ease(u * (0.62 + 0.38 * u));
}

// Authored in poster space so the camera's roll and projection affect both
// the lettering and its decoration. The fold has a vanishingly thin edge.
export function exitTransform(
  g: CanvasRenderingContext2D, plan: ExitPlan, u: number,
  w: number, h: number, side: number, slope = 0,
) {
  if (u <= 0) return;
  const k = u * plan.strength;
  const x = plan.x * Math.cos(slope) + plan.y * Math.sin(slope);
  const y = plan.y * Math.cos(slope) - plan.x * Math.sin(slope);
  g.globalAlpha *= 1 - ease((u - 0.50) / 0.50);
  if (plan.style === 1) {
    g.translate(x * w * 0.29 * k, y * h * 0.29 * k);
    g.transform(1 + 0.12 * k, 0, x * 0.18 * k, 1, 0, 0);
  } else if (plan.style === 2) {
    g.translate(x * w * 0.063 * k, (y * 0.06 + side * 0.071) * h * k);
    g.transform(1, 0, side * 0.26 * k, Math.cos(Math.min(1, k) * 1.535), 0, 0);
  } else if (plan.style === 3) {
    g.translate((side * 0.29 + x * 0.08) * w * k, (y * 0.1 - side * 0.14) * h * k);
    g.rotate(-side * 0.115 * k);
  } else {
    const zoom = Math.exp(-1.45 * k);
    g.translate(x * w * 0.12 * k, y * h * 0.12 * k);
    g.rotate(-0.19 * k);
    g.scale(zoom, zoom);
  }
}
