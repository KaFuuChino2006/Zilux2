import type { Layout } from './kineticLayout';

export interface LyricFocus {
  /** Page-space rest position of the current sung glyph, in layout pixels. */
  x: number;
  /** Positive values are below the page centre, matching canvas coordinates. */
  y: number;
  /** 0 in silence, 1 while a glyph is being sung; smooth at both ends. */
  active: number;
}

const limit = (x: number) => Math.min(1, Math.max(0, x));
const ease = (x: number) => {
  const u = limit(x);
  return u * u * (3 - 2 * u);
};

type Target = { at: number; end: number; x: number; y: number; count: number };
const tracks = new WeakMap<Layout, ReturnType<typeof planFocus>>();

// The layout is immutable. Plan in song time once, so seeking and playback at
// different frame rates always land on the same point of the same trajectory.
function planFocus(layout: Layout) {
  const cosS = Math.cos(layout.slope), sinS = Math.sin(layout.slope);
  const points: Target[] = [];
  for (const row of layout.groups) for (const cell of row.cells) {
    const u = row.x + cell.x, v = row.y + cell.y;
    const x = u * cosS - v * sinS, y = u * sinS + v * cosS;
    const last = points.at(-1);
    if (last && last.at === cell.at) {
      last.count++;
      last.x += (x - last.x) / last.count;
      last.y += (y - last.y) / last.count;
      last.end = Math.max(last.end, cell.end);
    } else {
      points.push({ at: cell.at, end: cell.end, x, y, count: 1 });
    }
  }
  let radius = 165, end = points[0]?.end ?? 0;
  const moves = [];
  for (let i = 1; i < points.length; i++) {
    const prev = points[i - 1], next = points[i];
    const dx = next.x - prev.x, dy = next.y - prev.y;
    // Use the same time radius across a line. Even in a rapid wrap to the
    // opposite margin the overlapping steps stay ordered and cannot overshoot.
    radius = Math.max(radius, Math.min(535, 150 + 0.24 * Math.hypot(dx, dy)));
    if (next.at <= end) radius = Math.max(radius, Math.min(395, (next.at - prev.at) * 0.7));
    moves.push({ dx, dy, start: Math.min(end, next.at), at: next.at });
    end = Math.max(end, next.end);
  }
  return { first: points[0], end, moves, radius };
}

export function lyricFocus(layout: Layout, ms: number, smoothing = 100): LyricFocus {
  let track = tracks.get(layout);
  if (!track) {
    track = planFocus(layout);
    tracks.set(layout, track);
  }
  const { first, moves, end } = track;
  if (!first) return { x: 0, y: 0, active: 0 };
  const radius = Math.max(80, track.radius * (smoothing * 0.01));
  let { x, y } = first;
  let active = ease((ms - first.at) / 180) * (1 - ease((ms - end) / 700));
  for (const move of moves) {
    if (ms <= move.start - radius) break;
    // Blend *across* the vocal boundary even if there is no silence. The
    // quintic step starts and ends with zero velocity and acceleration.
    const u = limit((ms - move.start + radius) / (move.at - move.start + 2 * radius));
    const mix = u ** 3 * (10 + u * (6 * u - 15));
    x += move.dx * mix;
    y += move.dy * mix;
    // Only a genuine rest releases the lens. Legato and overlapping words
    // keep a single continuous push instead of pumping once per syllable.
    if (ms > move.start && ms < move.at)
      active *= 1 - ease((ms - move.start) / 700) * ease((move.at - ms) / 700);
  }
  return { x, y, active };
}

// Player notifications arrive at a lower cadence than the canvas. Correct
// ordinary timing jitter gradually, but honour pauses and seeks immediately.
export function kineticClock(previous: number, measured: number, elapsed: number, rate: number) {
  if (!rate || elapsed <= 0 || elapsed > 250) return measured;
  const advance = elapsed * rate;
  const predicted = previous + advance;
  const delta = measured - predicted;
  if (Math.abs(delta) > 155) return measured;
  const bound = Math.abs(advance) * 0.38;
  const correction = delta * (1 - Math.exp(-elapsed / 96));
  return predicted + Math.max(-bound, Math.min(bound, correction));
}
