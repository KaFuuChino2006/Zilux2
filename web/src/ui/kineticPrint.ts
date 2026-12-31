import { angular, designs } from './kineticDesigns';
import { editorialPrint } from './kineticEditorial';
import { geometricPrint, ink, paper } from './kineticGeometry';
import { panelPrint } from './kineticPanelPrint';
import { railAlong, railBend, type CameraRoute } from './kineticRoutes';
import type { KineticSettings } from './kineticSettings';
import type { Cell, Group, Layout } from './kineticLayout';
import { limit, type Poster } from './kineticScore';
import type { kineticCache } from './kineticCache';
import { arrival } from './kineticMotion';

const { PI, sin } = Math;
const tau = 2 * PI;
export { ink, paper };
export const night = (shape: number) => designs[shape].dark;
export const background = (shape: number, c: string[]) => night(shape) ? ink : shape === 4 ? c[1] : c[0];
type Context = CanvasRenderingContext2D;

function box(g: Context, x: number, y: number, w: number, h: number, color: string, r = 0) {
  g.fillStyle = color;
  if (!r) return g.fillRect(x, y, w, h);
  g.beginPath();
  g.roundRect(x, y, w, h, r);
  g.fill();
}

function circle(g: Context, x: number, y: number, r: number, color: string, line = 0) {
  g.beginPath();
  g.arc(x, y, r, 0, tau);
  if (line) {
    g.strokeStyle = color;
    g.lineWidth = line;
    g.stroke();
  } else {
    g.fillStyle = color;
    g.fill();
  }
}

function spark(g: Context, x: number, y: number, r: number, color: string) {
  g.save();
  g.translate(x, y);
  g.beginPath();
  g.moveTo(0, -r);
  for (let i = 0; i < 4; i++) {
    g.quadraticCurveTo(r * 0.075, -r * 0.075, r, 0);
    g.rotate(PI / 2);
  }
  g.fillStyle = color;
  g.fill();
  g.restore();
}

function rosette(g: Context, x: number, y: number, r: number, n: number, color: string, core: string) {
  g.save();
  g.translate(x, y);
  const thick = 2.85 * r / n;
  for (let i = 0; i < n; i++) {
    box(g, -thick / 2, -r, thick, r * 1.12, color, thick * 0.5);
    g.rotate(tau / n);
  }
  circle(g, 0, 0, r * 0.32, core);
  circle(g, 0, 0, r * 0.15, color);
  g.restore();
}

function checks(g: Context, x: number, y: number, w: number, h: number, cols: number, rows: number, color: string) {
  const dw = w / cols, dh = h / rows;
  g.fillStyle = color;
  g.beginPath();
  for (let i = 0; i < rows; i++)
    for (let j = i % 2; j < cols; j += 2) g.rect(x + dw * j, y + dh * i, dw + 0.5, dh + 0.5);
  g.fill();
}

// Print the route in world coordinates so the turn is already visible ahead
// of the camera. One path, independent of output resolution or song length.
function curvedPrint(
  g: Context, route: CameraRoute, dx: number, dy: number, width: number, height: number, gap: number,
  unit: number, colors: string[], density: number, o: KineticSettings,
) {
  const margin = (route === 'corner' ? 0.29 : route === 'zigzag' ? 0.28 : route === 'spiral' ? 0.14
    : route === 'hop' || route === 'wave' ? 0.2 : 0.38) / gap;
  g.lineJoin = 'round';
  g.lineCap = 'round';
  g.beginPath();
  for (let i = 0; i <= 40; i++) {
    const t = margin + (1 - 2 * margin) * (i / 40);
    const bend = railBend(route, t, o);
    const along = railAlong(route, t, o);
    const x = dx * (t + along) + dy * width / height * bend;
    const y = dy * (t + along) - dx * height / width * bend;
    if (i) g.lineTo(x, y);
    else g.moveTo(x, y);
  }
  function stripe(size: number, color: string) {
    g.lineWidth = size * unit;
    g.strokeStyle = color;
    g.stroke();
  }
  stripe(2.7, ink);
  stripe(2.35, route === 'corner' ? paper : colors[1]);
  if (route === 'arch') {
    stripe(1.56, colors[2]);
    stripe(0.73, paper);
  } else {
    const pitch = Math.max((width + height) * gap / 180, 1.22 * unit / Math.sqrt(density));
    g.lineCap = route === 'corner' ? 'butt' : 'round';
    g.setLineDash(route === 'hop' ? [pitch * 2.05, pitch * 1.15]
      : route === 'zigzag' ? [pitch * 0.52, pitch * 0.72]
        : [pitch, pitch * 1.55]);
    stripe(route === 'corner' ? 2.35 : 0.75, route === 'corner' ? colors[1] : colors[2]);
    g.setLineDash([]);
  }
}

// A twisted pair of dotted rails. It reads as the candy ribbon wrapping
// around the camera while the frame itself makes a full barrel turn.
function barrelPrint(
  g: Context, dx: number, dy: number, gap: number, unit: number, colors: string[], next: string[], density: number,
  o: KineticSettings,
) {
  const length = Math.hypot(dx, dy);
  if (length < unit * 4) return;
  const margin = Math.min(0.3, 0.32 / gap);
  const run = length * (1 - 2 * margin);
  g.save();
  g.translate(dx * margin, dy * margin);
  g.rotate(Math.atan2(dy, dx));
  box(g, 0, -unit * 0.62, run, unit * 1.24, ink, unit * 0.62);
  box(g, 0, -unit * 0.39, run, unit * 0.78, colors[2], unit * 0.39);
  const waves = Math.max(0, Math.round(o.barrelWaves));
  if (!waves) {
    g.restore();
    return;
  }
  const steps = Math.min(96, Math.max(28, Math.round(run / (unit * 1.1) * Math.sqrt(density))));
  for (let i = 0; i <= steps; i++) {
    const u = i / steps;
    const envelope = sin(PI * u);
    const r = unit * 0.48 * envelope;
    if (r < 0.2) continue;
    const x = run * u;
    const y = sin(u * waves * tau) * unit * 2.2 * envelope;
    circle(g, x, y, r, ink);
    circle(g, x, y, r * 0.6, i * 2 < steps ? colors[1] : next[1]);
    circle(g, x, -y, r, ink);
    circle(g, x, -y, r * 0.6, i * 2 < steps ? next[2] : colors[2]);
  }
  g.restore();
}

// The two pages meet as one tall card that collapses edge-on at the midpoint
// of the flip, then opens again in the next poster's colours.
function flipPrint(
  g: Context, dx: number, dy: number, size: number, unit: number, slide: number, colors: string[], next: string[],
  o: KineticSettings,
) {
  const turn = Math.cos((o.flipAngle * PI / 180) * slide);
  const open = Math.max(0.035, Math.abs(turn));
  const w = size * 0.5, h = size * 0.66;
  const front = turn >= 0;
  g.save();
  g.translate(dx * 0.5, dy * 0.5);
  g.save();
  g.scale(open, 1);
  box(g, -w / 2 - unit * 0.16, -h / 2 - unit * 0.16, w + unit * 0.32, h + unit * 0.32, ink, unit * 1.6);
  box(g, -w / 2, -h / 2, w, h, front ? colors[1] : next[1], unit * 1.3);
  box(g, -w / 2 + unit * 0.65, -h / 2 + unit * 0.65, w - unit * 1.3, h - unit * 1.3,
    front ? paper : ink, unit * 0.9);
  const cols = Math.max(3, Math.floor((w - unit * 2.3) / (unit * 1.7)));
  checks(g, -w / 2 + unit * 1.15, -h * 0.24, w - unit * 2.3, unit * 2.2, cols, 2,
    front ? colors[1] : next[2]);
  circle(g, 0, h * 0.18, unit * 2.3, ink);
  circle(g, 0, h * 0.18, unit * 1.55, front ? colors[2] : next[2]);
  g.restore();
  box(g, -unit * 0.27, -h / 2 - unit * 0.16, unit * 0.54, h + unit * 0.32, ink, unit * 0.25);
  box(g, -unit * 0.11, -h / 2, unit * 0.22, h, front ? colors[2] : next[2], unit * 0.1);
  g.restore();
}

// Nested frames grow past the lens as the camera punches in, giving the
// zoom route a visible tunnel of geometric borders instead of an empty gap.
function pulsePrint(
  g: Context, dx: number, dy: number, size: number, unit: number, slide: number, colors: string[], next: string[],
  o: KineticSettings,
) {
  g.save();
  g.translate(dx * 0.5, dy * 0.5);
  g.rotate(Math.atan2(dy, dx));
  const grow = 0.5 + 0.55 * slide;
  const frames = Math.min(8, Math.max(0, Math.round(o.pulseFrames)));
  const step = 0.58 / Math.max(1, frames);
  for (let i = 0; i < frames; i++) {
    const w = size * (0.17 + step * i) * grow;
    const h = w * 0.68;
    const r = unit * 1.9;
    g.lineWidth = unit * 0.92;
    g.strokeStyle = ink;
    g.beginPath();
    g.roundRect(-w, -h, w * 2, h * 2, r);
    g.stroke();
    g.lineWidth = unit * 0.58;
    g.strokeStyle = i % 2 ? next[1] : colors[1];
    g.beginPath();
    g.roundRect(-w, -h, w * 2, h * 2, r);
    g.stroke();
    if (i % 2 === 0) {
      for (const sx of [-1, 1]) {
        for (const sy of [-1, 1]) {
          circle(g, sx * w, sy * h, unit * 0.75, ink);
          circle(g, sx * w, sy * h, unit * 0.46, i === 0 ? colors[1] : next[1]);
        }
      }
    }
  }
  for (const side of [-1, 1]) {
    const x = side * size * (0.35 + 0.24 * slide);
    box(g, x - unit * 2.4, -unit * 0.28, unit * 4.8, unit * 0.56, ink, unit * 0.28);
    box(g, x - unit * 2.0, -unit * 0.13, unit * 4.0, unit * 0.26, side < 0 ? colors[2] : next[2], unit * 0.13);
  }
  g.restore();
}

// Perspective rings through the middle of the gap. Each passes the near
// plane once, behind both sets of lyrics.
function portalPrint(
  g: Context, dx: number, dy: number, size: number, unit: number, slide: number, colors: string[], next: string[],
  o: KineticSettings,
) {
  g.translate(dx * 0.5, dy * 0.5);
  const scale = Math.max(0, o.portalSize * 0.01);
  for (let i = 2; i >= 0; i--) {
    const distance = 0.72 + 0.105 * i - slide;
    if (distance < 0.035) continue;
    const radius = size * 0.122 * scale / distance;
    if (radius < 0.5) continue;
    const band = radius * 3.7 * unit / size;
    circle(g, 0, 0, radius, ink, band * 1.32);
    circle(g, 0, 0, radius, i === 1 ? paper : i ? next[1] : colors[2], band);
    if (i === 1) {
      g.setLineDash([tau * radius / 48, tau * radius / 48]);
      circle(g, 0, 0, radius, colors[1], band);
      g.setLineDash([]);
    }
  }
}

// Stationary print marks in the space between two posters. The ends sit
// outside the type, aligned with the last and first phrases across the path.
export function connectingPrint(
  g: Context, a: Layout, b: Layout, colors: string[], next: string[], width: number, height: number,
  dx: number, dy: number, gap: number, o: KineticSettings, movement: CameraRoute, slide: number,
) {
  const size = Math.min(width, height);
  const unit = size * Math.min(0.058, o.pattern * 0.00039);
  if (!unit || !o.density) return;
  g.globalAlpha *= limit(o.density * 0.012);
  if (movement === 'arch' || movement === 'slalom' || movement === 'corner' || movement === 'zigzag'
      || movement === 'hop' || movement === 'wave' || movement === 'drift' || movement === 'spiral')
    return curvedPrint(g, movement, dx, dy, width, height, gap, unit, colors, o.density * 0.01, o);
  if (movement === 'portal') return portalPrint(g, dx, dy, size, unit, slide, colors, next, o);
  if (movement === 'barrel') return barrelPrint(g, dx, dy, gap, unit, colors, next, o.density * 0.01, o);
  if (movement === 'flip') return flipPrint(g, dx, dy, size, unit, slide, colors, next, o);
  if (movement === 'pulse') return pulsePrint(g, dx, dy, size, unit, slide, colors, next, o);
  if (movement === 'fold') {
    // The two halves of the colour strip meet at the page spine.
    const run = dx * 0.5 - width * 0.35;
    g.translate(dx * 0.5, 0);
    for (const side of [-1, 1]) {
      g.save();
      g.transform(side, -0.13, 0, 1, 0, 0);
      box(g, 0, -1.9 * unit, run, unit * 3.8, ink);
      box(g, 0, -1.65 * unit, run, unit * 3.3, side < 0 ? colors[1] : next[2]);
      checks(g, 0, -unit, run, unit * 2, Math.min(60, Math.ceil(run / unit)), 2, paper);
      g.restore();
    }
    box(g, -0.11 * unit, -unit * 1.9, 0.22 * unit, unit * 3.8, ink);
    return;
  }
  const x = dx / width / gap, y = dy / height / gap;
  const offset = (u: number, v: number) => 0.24 * Math.tanh((x * v - y * u) * 4);
  const out = offset(a.reading.endX, a.reading.endY), into = offset(b.reading.startX, b.reading.startY);
  const startX = width * (0.42 * x - y * out), startY = height * (0.42 * y + x * out);
  const vx = dx - width * (0.42 * x + y * into) - startX;
  const vy = dy - height * (0.42 * y - x * into) - startY;
  const length = Math.hypot(vx, vy);
  if (length < 4 * unit) return;
  const steps = Math.min(56, Math.max(4, Math.round(length / (unit * 1.55) * Math.sqrt(o.density * 0.01))));
  const pitch = length / steps;
  g.translate(startX, startY);
  g.rotate(Math.atan2(vy, vx));
  const route = designs[a.shape].route;
  if (route === 7 || route === 1) {
    box(g, 0, -unit, length, unit * 2, paper);
    checks(g, 0, -unit, length, unit * 2, steps, 2, colors[1]);
    box(g, 0, unit * 1.25, length, unit * 0.18, ink);
  } else if (route === 0 || route === 2) {
    box(g, 0, -unit * 0.38, length, unit * 0.76, ink);
    box(g, 0, -unit * 0.18, length, unit * 0.36, colors[2]);
    for (let i = 1; i < steps; i += 3) {
      const r = Math.min(pitch, unit) * 0.88;
      circle(g, i * pitch, 0, r, ink);
      circle(g, i * pitch, 0, r * 0.68, i * 2 < steps ? colors[2] : next[2]);
    }
  } else {
    g.transform(1, 0, -0.4, 1, 0, 0);
    for (let i = 0; i < steps; i++) {
      const size = unit * (i % 4 ? 0.86 : 1.28);
      box(g, i * pitch, -size, pitch * 0.66, 2 * size, i % 4 ? (i * 2 < steps ? colors[1] : next[1]) : ink);
    }
  }
}

// The two dot fields are point reflections of one small high-resolution tile.
// The origin stays registered with the typography even as the camera moves.
export function printDots(
  g: Context | null, _line: Poster, l: Layout, colors: string[], width: number, height: number,
  resolution: number, o: KineticSettings, cache: ReturnType<typeof kineticCache>,
) {
  if (!o.halftone || !o.density || !o.pattern) return;
  const w = width / 2, h = height / 2, unit = Math.min(w, h);
  const density = o.density * 0.01;
  const pitch = unit * o.pattern * 0.01;
  const frequency = Math.max(0.34, Math.min(2.5, Math.sqrt(density)));
  const margin = Math.max(Math.abs(l.left), Math.abs(l.right));
  const radius = Math.max(Math.abs(l.top), Math.abs(l.bottom));
  const mirrored = [0, 3, 5, 6, 10, 11, 13].includes(l.shape);
  const square = angular(l.shape);
  const x = (mirrored ? -1 : 1) * Math.min(w * 0.86, Math.max(margin + unit * 0.105, w * 0.785));
  const y = Math.min(h * 0.82, Math.max(radius + unit * 0.14, h * 0.69));
  const size = Math.max(10, pitch * 0.04 / frequency);
  const n = Math.min(48, Math.ceil((unit * 0.43) / size));
  const half = Math.min(unit * 0.46, (n + 1) * size);
  const px = Math.min(1200, Math.ceil(2 * half * resolution * 1.35));
  // Share one dot tile between word shots that use the same layout, palette
  // and print settings instead of rasterizing it again for every word.
  const owner = [
    'screen', l.shape, night(l.shape) ? colors[0] : colors[3], width, height, resolution,
    o.density, o.pattern, o.halftone, l.left, l.right, l.top, l.bottom,
  ].map((value) => typeof value === 'number' ? Math.round(value * 10) : value).join('|');
  const tile = cache.plate(owner, 'screen', px, px, (target, iw, ih) => {
    target.setTransform(iw / (2 * half), 0, 0, ih / (2 * half), iw / 2, ih / 2);
    target.fillStyle = night(l.shape) ? colors[0] : colors[3];
    target.beginPath();
    for (let col = -n; col <= n; col++)
      for (let row = -n; row <= n; row++) {
        const u = size * (col + (row % 2) * 0.5), v = size * row;
        const f = Math.max(Math.abs(x + u) - margin, Math.abs(y + v) - radius);
        const r = size * 0.44 * limit(1 - (col * col + row * row) / (n * n)) *
          limit(f / (unit * 0.19)) * Math.min(1.28, Math.sqrt(o.halftone * 0.01));
        if (r < 0.7) continue;
        if (square) target.rect(u - r, v - r, 2 * r, 2 * r);
        else {
          target.moveTo(u + r, v);
          target.arc(u, v, r, 0, tau);
        }
      }
    target.fill();
  });
  if (!g) return;
  g.rotate(l.slope);
  g.globalAlpha *= limit(density * 1.3) * limit(o.halftone * 0.0057);
  g.drawImage(tile, x - half, y - half, half * 2, half * 2);
  g.scale(-1, -1);
  g.drawImage(tile, x - half, y - half, half * 2, half * 2);
}

// Each motif takes one path from its entrance pose to its print position.
// Detail offsets share the layer end time, independent of the vocal clock.
export function illustrate(
  g: Context, layer: number, width: number, height: number, l: Layout, colors: string[], o: KineticSettings,
  progress: number,
) {
  const { shape, left, right, top, bottom } = l;
  const [bg, a, b, d] = colors;
  const dark = night(shape);
  const contrast = dark ? paper : ink;
  const w = width / 2, h = height / 2;
  const unit = Math.min(w, h);
  const density = o.density * 0.01;
  const scale = o.pattern * 0.01;
  if (!scale || !density) return;
  const pitch = unit * scale;
  const frequency = Math.max(0.34, Math.min(2.5, Math.sqrt(density)));
  const mirrored = [0, 3, 5, 6, 10, 11, 13].includes(shape);
  const margin = Math.max(Math.abs(left), Math.abs(right));
  const radius = Math.max(Math.abs(top), Math.abs(bottom));
  const side = Math.max(margin + unit * 0.105, w * 0.785);
  const band = Math.max(radius + unit * 0.14, h * 0.69);
  g.save();
  g.rotate(l.slope);
  g.globalAlpha *= limit(density * 1.3);
  const stagger = 0.74 * Math.tanh(o.sequence * 0.0052);
  const direction = Math.sign(o.flow);
  const strength = Math.min(1, Math.abs(o.flow) * 0.01);
  const enter = (u: number) => {
    if (progress >= 1 || !strength) return 1;
    const order = direction < 0 ? 1 - limit(u) : limit(u);
    const t = (progress - order * stagger) / (1 - stagger);
    return 1 - strength * (1 - arrival(t, o.braking));
  };
  const remaining = (u: number) => 1 - enter(u);
  // Two mirrored accents form a diagonal through the block. The smaller
  // satellite always faces back along the baseline, never over the next word.
  if (layer === 3) {
    const amount = o.scatter * 0.01;
    if (amount > 0) {
      const r = Math.min(pitch * 0.126, unit * 0.19) * Math.sqrt(amount);
      g.globalAlpha *= limit(amount * 2);
      for (const j of [-1, 1]) {
        const sx = (mirrored ? 1 : -1) * j;
        const x = sx * Math.min(w * (shape === 2 || shape === 8 ? 0.65 : 0.75), margin + r * 1.4);
        const y = j * Math.min(h * 0.81, radius + r * 1.54);
        const f = enter(j < 0 ? 0.08 : 0.63);
        const scale = 0.17 + 0.83 * f;
        g.save();
        g.translate(x + sx * r * 1.6 * (1 - f), y + j * r * 2.1 * (1 - f));
        g.rotate(direction * j * 1.12 * (1 - f));
        g.scale(scale, scale);
        g.translate(-x, -y);
        if (angular(shape) || shape === 11) {
          const bar = r * 0.32;
          g.save();
          g.translate(sx * Math.min(w * 0.865, margin + 2.5 * r), j * radius * 0.61);
          g.transform(1, 0, -0.35, 1, 0, 0);
          for (let k = -1; k <= 1; k++) {
            const length = 1.16 * r * enter((k + 1) / 2);
            box(g, (2 * k - 0.5) * bar, -length / 2, bar, length, k ? contrast : a);
          }
          g.restore();
        } else if (shape === 4 || shape === 12 || shape === 8 || shape === 2) {
          rosette(g, x, y, r * 1.22, 10, contrast, b);
        } else {
          spark(g, x, y, r * 1.17, contrast);
          spark(g, x, y, r * 0.83, b);
          if (amount * density > 0.52) spark(g, x - sx * r * 1.45, y + j * r * 0.44, r * 0.48, contrast);
        }
        g.restore();
      }
    }
    g.restore();
    return;
  }

  if (shape >= 40) {
    editorialPrint(g, layer, l, colors, w, h, pitch, frequency, enter);
  } else if (shape >= 30) {
    panelPrint(g, layer, l, colors, w, h, pitch, frequency, enter);
  } else if (shape >= 22) {
    geometricPrint(g, layer, l, colors, w, h, pitch, frequency, enter);
  } else if (shape === 14) {
    // Racing lanes, opposing chevrons and slipstream lines follow the baseline.
    const size = Math.min(h * 0.25, pitch * 0.235);
    for (const j of [-1, 1]) {
      g.save();
      g.scale(j, j);
      const y = Math.max(h * 0.76, radius + size * 0.84);
      const n = Math.min(64, Math.ceil(3.3 * w / size));
      if (layer === 0) {
        box(g, -2 * w, y - size * 0.62, 4 * w, size * 1.24, a);
        box(g, -2 * w, y - size * 0.89, 4 * w, size * 0.11, ink);
        for (let i = 0; i < n; i++) {
          const x = -1.6 * w + i * size - w * remaining(i / n);
          g.beginPath();
          g.moveTo(x, y - 0.62 * size);
          g.lineTo(x + size * 0.53, y);
          g.lineTo(x, y + 0.62 * size);
          g.lineTo(x + 0.72 * size, y + 0.62 * size);
          g.lineTo(x + size * 1.25, y);
          g.lineTo(x + 0.72 * size, y - 0.62 * size);
          g.fillStyle = i % 4 ? b : ink;
          g.fill();
        }
      } else {
        for (let i = 0; i < 8; i++) {
          const len = w * (0.16 + (i % 3) * 0.067) * enter(i / 8);
          box(g, -1.1 * w, (i - 3.5) * size * 0.51, len, i % 3 ? 5 : 13, i % 2 ? a : ink);
        }
        box(g, -1.5 * w, y + 0.71 * size, 3 * w, 6, ink);
      }
      g.restore();
    }
  } else if (shape === 15) {
    // A striped arch and a checker floor use the same horizon.
    const floor = Math.max(h * 0.71, bottom + unit * 0.14);
    const r = Math.max(w * 0.715, margin + 0.056 * unit);
    const high = Math.max(h * 0.64, -top + 0.13 * unit);
    if (layer === 0) {
      g.save();
      g.translate(0, floor);
      g.scale(r / unit, (floor + high) / unit);
      g.lineWidth = pitch * 0.091;
      for (let i = 0; i < 6; i++) {
        const radius = unit + pitch * (0.092 * i + 0.52 * remaining(i / 6));
        g.beginPath();
        g.arc(0, 0, radius, PI, tau);
        g.strokeStyle = [ink, b, a, paper, d, b][i];
        g.stroke();
      }
      g.restore();
      box(g, -2 * w, floor, 4 * w, 2 * h, paper);
    } else {
      g.save();
      g.translate(0, floor + h * 0.48 * remaining(0.1));
      g.transform(1, 0, -0.51, 1, 0, 0);
      checks(g, -1.8 * w, 0, 3.6 * w, unit * 0.58, Math.min(88, Math.ceil(15 * w / pitch)), 4, a);
      box(g, -1.8 * w, -7, 3.6 * w, 12, ink);
      g.restore();
      for (const j of [-1, 1]) {
        rosette(g, j * r, floor, pitch * 0.21 * enter(j > 0 ? 0.76 : 0.25), 10, ink, b);
      }
    }
  } else if (shape === 16) {
    // The fold is anchored between the actual first two rows.
    const [first, second] = l.groups;
    const y = second ? (first.y + first.size * 0.59 + second.y - second.size * 0.59) / 2 : bottom + unit * 0.08;
    if (layer === 0) {
      const edge = y - h * 0.82 * remaining(0.05);
      box(g, -2 * w, edge - 3 * h, 4 * w, 3 * h, ink);
      box(g, -2 * w, edge, 4 * w, 9, a);
      for (const j of [-1, 1]) {
        g.save();
        g.translate(j * w * (0.87 + 0.64 * remaining(j > 0 ? 0.65 : 0.23)), y);
        g.scale(j, -j);
        for (let i = 0; i < 4; i++) {
          g.beginPath();
          g.moveTo(0, 0);
          g.arc(0, 0, pitch * (0.72 - 0.15 * i), PI / 2, PI);
          g.fillStyle = [a, paper, b, d][i];
          g.fill();
        }
        g.restore();
      }
    } else {
      for (const j of [-1, 1]) {
        g.save();
        g.scale(j, j);
        const line = h * 0.82;
        const n = Math.min(60, Math.ceil(11 * w / pitch));
        for (let i = 0; i < n; i++) {
          const x = (i / n - 0.5) * w * 2.4;
          const r = Math.min(pitch * 0.059, w / n) * enter(i / n);
          circle(g, x, line, r, i % 3 ? a : j < 0 ? paper : ink);
        }
        g.restore();
      }
    }
  } else if (shape === 17) {
    // A fan of alternating rounded spokes opens from a hinge below the cards.
    g.save();
    g.translate(0, h * 1.06);
    const count = Math.floor(8 * frequency);
    if (layer === 0) {
      for (let i = -count; i <= count; i++) {
        const u = i / count;
        const len = h * (1.74 + 0.11 * (i % 2)) * (0.24 + 0.76 * enter(Math.abs(u)));
        g.save();
        g.rotate(u * 1.4);
        const size = Math.min(pitch * 0.28, h * 1.86 / count);
        box(g, -size / 2, -len, size, len, i % 2 ? a : b, size / 2);
        g.restore();
      }
    } else {
      const r = unit * 0.51;
      circle(g, 0, 0, r, ink);
      circle(g, 0, 0, r * 0.83, paper);
      rosette(g, 0, 0, r * 0.77 * enter(0.59), 16, a, ink);
    }
    g.restore();
  } else if (shape === 18) {
    // One vanishing point for every rail. The near gates run past the edges.
    const rx = Math.max(w * 0.53, margin + unit * 0.16);
    const ry = Math.max(h * 0.58, radius + unit * 0.12);
    if (layer === 0) {
      for (let i = 6; i >= 0; i--) {
        const k = (1 + i * 0.18) * (0.24 + enter((6 - i) / 7) * 0.76);
        box(g, -rx * k, -ry * k, 2 * rx * k, 2 * ry * k, [ink, a, d, bg, ink, b, d][i], 0.075 * pitch * k);
      }
    } else {
      g.lineWidth = Math.min(10, pitch * 0.011);
      g.strokeStyle = b;
      for (const j of [-1, 1]) {
        g.beginPath();
        for (let k = -3; k <= 3; k++) {
          const q = k / 3;
          const t = 2.3 - 1.27 * enter(Math.abs(q));
          g.moveTo(j * t * rx, q * t * ry);
          g.lineTo(j * 2.4 * rx, q * 2.4 * ry);
          if (Math.abs(k) === 3) continue;
          g.moveTo(q * t * rx, j * t * ry);
          g.lineTo(q * 2.4 * rx, j * 2.4 * ry);
        }
        g.stroke();
      }
    }
  } else if (shape === 19) {
    // Folded track with circular joints and a different entry time per turn.
    const step = Math.max(w / 12, pitch * 0.37);
    const n = Math.ceil(1.6 * w / step);
    for (const j of [-1, 1]) {
      g.save();
      g.scale(j, j);
      const joint = (i: number) => band + (i % 2 ? -0.06 : 0.21) * unit
        + h * 0.54 * remaining((i + n) / (2 * n));
      if (layer === 0) {
        g.lineJoin = 'round';
        for (const k of [0, 1, 2]) {
          g.beginPath();
          for (let i = -n; i <= n; i++) g.lineTo(i * step, joint(i));
          g.lineWidth = Math.min(step * 0.84, pitch * 0.26) * [1, 0.83, 0.41][k];
          g.strokeStyle = [ink, a, b][k];
          g.stroke();
        }
      } else {
        for (let i = -n; i <= n; i++) {
          const r = Math.min(step * 0.39, pitch * 0.128);
          circle(g, i * step, joint(i), r, ink);
          circle(g, i * step, joint(i), r * 0.68, paper);
          circle(g, i * step, joint(i), r * 0.35, i % 2 ? a : ink);
        }
      }
      g.restore();
    }
  } else if (shape === 20) {
    const rx = Math.max(0.59 * w, margin + 0.05 * unit);
    const ry = Math.max(0.46 * h, radius + 0.06 * unit);
    const petals = 2 * Math.round(9 * frequency);
    if (layer === 0) {
      g.save();
      g.scale(rx / unit, ry / unit);
      for (let i = 0; i < petals; i++) {
        const k = 0.15 + 0.85 * enter(i / petals);
        g.rotate(tau / petals);
        circle(g, unit, 0, pitch * 0.34 * k, i % 2 ? b : bg);
      }
      circle(g, 0, 0, unit * 1.086, paper);
      circle(g, 0, 0, unit * 1.05, ink);
      circle(g, 0, 0, unit, d);
      g.restore();
    } else {
      for (let i = 0; i < petals; i++) {
        const angle = tau * i / petals;
        const k = 1.22 + 0.75 * remaining(i / petals);
        spark(g, rx * k * Math.cos(angle), ry * k * sin(angle), pitch * 0.083, ink);
      }
    }
  } else if (shape === 21) {
    const step = Math.max(w / 15, pitch * 0.37);
    const n = Math.ceil(1.6 * w / step);
    for (const j of [-1, 1]) {
      g.save();
      g.scale(j, j);
      g.transform(1, 0, 0.31, 1, 0, 0);
      for (let i = -n; i <= n; i++) {
        const x = i * step;
        const y = band + 0.13 * unit * (i % 2 ? 1 : -1) + h * 0.95 * remaining((i + n) / (2 * n));
        if (layer === 0) {
          box(g, x, y, step + 1, h, i % 2 ? a : ink);
          box(g, x, y, step + 1, 11, b);
        } else {
          const size = step * 0.46;
          checks(g, x + step * 0.27, y + 0.25 * step, size, size, 2, 2, paper);
        }
      }
      g.restore();
    }
  } else if (shape === 1 || shape === 4 || shape === 12) {
    // Orbital rail, sunburst and nested lozenges each share a single centre.
    const rx = Math.max(w * 0.62, margin + unit * 0.14);
    const ry = Math.max(h * 0.58, radius + unit * 0.13);
    g.save();
    g.scale(rx / unit, ry / unit);
    if (shape === 12) g.rotate(PI / 4);
    if (shape === 4 && layer === 0) {
      const count = Math.round(18 * frequency);
      g.beginPath();
      for (let i = 0; i < count; i++) {
        const angle = tau * (i + 0.245) / count;
        const half = tau * 0.245 / count * enter(i / count);
        g.moveTo(0, 0);
        g.arc(0, 0, unit * 5, angle - half, angle + half);
      }
      g.fillStyle = bg;
      g.fill();
      const iris = 1 + remaining(0.35) * 0.31;
      g.scale(iris, iris);
      circle(g, 0, 0, unit * 1.09, b);
      circle(g, 0, 0, unit * 1.025, ink);
      circle(g, 0, 0, unit, a);
    } else if (shape === 12) {
      for (let i = 6; i >= 0; i--) {
        const size = unit * 0.94 + i * pitch * 0.16 +
          pitch * 0.41 * remaining(1 - i / 6);
        if (layer === 0) box(g, -size, -size, size * 2, size * 2, [ink, d, a, bg, ink, a, d][i], size * 0.32);
        else if (i === 1 || i === 4) {
          g.beginPath();
          g.roundRect(-size, -size, size * 2, size * 2, size * 0.32);
          g.strokeStyle = i === 1 ? b : bg;
          g.lineWidth = i === 1 ? 9 : 4;
          g.stroke();
        }
      }
    } else if (layer === 0) {
      circle(g, 0, 0, unit, a);
      circle(g, 0, 0, unit, bg, 9);
      circle(g, 0, 0, unit + pitch * (0.26 + 0.34 * remaining(0.19)), d, pitch * 0.22);
      circle(g, 0, 0, unit + pitch * (0.48 + 0.42 * remaining(0.68)), bg, 5);
    } else {
      const n = 2 * Math.round(24 * frequency);
      const r = unit + pitch * (shape === 1 ? 0.24 : 0.14);
      g.rotate(-direction * 1.54 * remaining(0.68));
      for (let i = 0; i < n; i++) {
        const u = (i % (n / 2)) / (n / 2);
        const length = enter(u);
        if (shape === 1 && i % (n / 2) > n / 4) {
          if (i % (n / 2) === Math.floor(n * 0.31)) circle(g, r, 0, pitch * 0.083 * length, b);
        } else box(g, r, -4, pitch * length * (i % 3 ? 0.062 : 0.12), 8, i % 3 ? paper : b);
        g.rotate(tau / n);
      }
    }
    g.restore();
  } else if (shape === 7) {
    // Two nested ribbons use the same wavelength as the lettering.
    for (const j of [-1, 1]) {
      g.save();
      g.scale(j, j);
      const steps = layer === 0 ? [3, 2, 1, 0] : [-1];
      for (const i of steps) {
        g.beginPath();
        const phase = remaining(0.31 + i * 0.21);
        for (let k = -64; k <= 64; k++) {
          const x = k / 40 * w;
          const y = band + i * 0.113 * pitch + unit * (0.108 * sin(x * PI / Math.max(margin, w * 0.52)
            + direction * phase * 2.75) + phase * 0.44);
          g.lineTo(x, y);
        }
        g.lineWidth = i === -1 ? 6 : pitch * 0.117;
        g.strokeStyle = [ink, paper, b, a, d][i + 1];
        g.stroke();
      }
      g.restore();
    }
  } else if (shape === 5 && l.split) {
    // The divider sits exactly in the measured gap, with the left phrase
    // enclosed by a set of concentric arches and the right set on two rules.
    const first = l.groups[0];
    const edge = (first.x + first.width / 2 + l.groups[1].x - l.groups[1].width / 2) * 0.5;
    const rx = Math.max(1, Math.min((edge - first.x) * 0.9, w + first.x));
    const ry = Math.max(first.size * 0.76, h * 0.69);
    if (layer === 0) {
      const boundary = edge - w * 0.78 * remaining(0.08);
      box(g, -w * 2, -2 * h, w * 2 + boundary, 4 * h, b);
      box(g, boundary - 5, -2 * h, 10, 4 * h, ink);
      g.save();
      g.translate(first.x, first.y);
      const open = 0.32 + 0.68 * enter(0.32);
      g.scale(rx * open / unit, ry * open / unit);
      circle(g, 0, 0, unit, a);
      circle(g, 0, 0, unit, ink, unit * 0.024);
      circle(g, 0, 0, unit * 0.91, paper, unit * 0.017);
      g.restore();
    } else {
      for (const j of [-1, 1]) {
        const y = first.y + j * ry * 0.74;
        spark(g, first.x, y, pitch * 0.108 * enter(j > 0 ? 0.85 : 0.39), paper);
        const x = l.groups[1].x - l.groups[1].width / 2;
        const size = (right - x) * 0.05;
        const v = j * Math.max(band, ry);
        box(g, x, v - 5, (right - x) * enter(j > 0 ? 0.58 : 0), 10, ink);
        for (let i = 0; i < 4; i++) circle(g, x + size * (0.4 + i), v - 1.12 * j * size, size * 0.33 * enter(i / 3), i ? ink : a);
      }
    }
  } else if (shape === 13) {
    // Alternating lengths echo the stagger of the rectangular type blocks.
    const n = Math.min(44, Math.max(6, Math.round(2 * w / (pitch * 0.34) * frequency)));
    const step = w * 2 / n;
    for (const j of [-1, 1]) {
      g.save();
      g.scale(j, j);
      for (let i = -3; i <= n + 2; i++) {
        const x = -w + i * step;
        const u = j > 0 ? i / n : 1 - i / n;
        const y = band + step * ((i % 2 === 0 ? 0 : 0.29) + 1.34 * remaining(u));
        if (layer === 0) {
          box(g, x, y, step + 1, h, [ink, a, b, paper][(i + 4) % 4]);
          box(g, x, y, step + 1, step * 0.065, ink);
        } else {
          const c = i % 4 === 0 ? b : ink;
          if (i % 2 === 0) spark(g, x + step / 2, y + step * 0.53, step * 0.36, c);
          else checks(g, x, y + step * 0.11, step, step, 4, 4, c);
        }
      }
      g.restore();
    }
  } else if (shape === 9) {
    const offset = Math.max(unit * 0.07, (w - margin) * 0.12);
    const r = Math.min(pitch * 0.32, Math.max(1, (w - margin - offset) * 0.56));
    for (const j of [-1, 1]) {
      g.save();
      g.scale(j, j);
      const x = margin + offset;
      const y = -h * 0.63 + h * 1.17 * remaining(j === 1 ? 0 : 0.58);
      if (layer === 0) {
        box(g, x, y - r, 2 * r, 3 * h, ink, r);
        box(g, x + r * 0.08, y - r * 0.92, 1.84 * r, 3 * h, a, r);
        box(g, x + r * 0.39, y - r * 0.61, 1.22 * r, 3 * h, b, r);
        box(g, x + r * 0.66, y - r * 0.34, 0.68 * r, 3 * h, ink, r);
      } else {
        const n = Math.min(28, Math.ceil(h * frequency / (0.85 * r)));
        for (let i = 0; i < n; i++) circle(g, x + r, y + 2 * h * i / n, r * 0.19 * enter(i / n), i % 3 ? paper : bg);
      }
      g.restore();
    }
  } else if (shape === 2 || shape === 5 || shape === 8) {
    // Repeating modules snap to the two side columns. In portrait, use
    // the extra height as top/bottom gutters instead of squeezing the words.
    const portrait = w < h;
    const edge = portrait ? band : side;
    const end = portrait ? w : h;
    const target = Math.max(0.18 * unit, pitch * 0.371 / frequency);
    const n = Math.max(2, Math.ceil(2 * end / target));
    const s = 2 * end / n;
    for (const j of [-1, 1]) {
      g.save();
      if (portrait) g.rotate(PI * 0.5);
      g.scale(j, j);
      g.translate(edge, -end);
      if (layer === 0) {
        box(g, -s * 0.092, -end, s * 0.031, end * 4, ink);
        for (let i = -2; i < n + 2; i++) {
          for (let col = 0; col < 3; col++) {
            const k = (i + col + 9) % 4;
            const u = j > 0 ? i / n : 1 - i / n;
            const x = s * (col + 1.94 * remaining(u)), y = i * s;
            box(g, x, y, s + 1, s + 1, [a, ink, b, paper][k]);
            if (shape === 8) {
              checks(g, x, y, s, s, 2, 2, [b, paper, ink, a][k]);
            } else {
              g.save();
              g.translate(x + s / 2, y + s / 2);
              g.rotate(k * PI / 2);
              g.beginPath();
              g.moveTo(-s / 2, -s / 2);
              g.arc(-s / 2, -s / 2, s, 0, PI / 2);
              g.fillStyle = [b, a, ink, d][k];
              g.fill();
              g.restore();
            }
          }
        }
      } else {
        for (let i = 0; i < n; i += 2) {
          const y = (i + 0.5) * s;
          const u = j > 0 ? i / n : 1 - i / n;
          const x = s * (0.5 + 1.94 * remaining(u));
          if (shape === 8) circle(g, x, y, s * 0.164 * enter(u), ink);
          else spark(g, x, y, s * 0.31 * enter(u), i % 4 ? b : paper);
        }
      }
      g.restore();
    }
  } else {
    for (const j of [-1, 1]) {
      g.save();
      g.scale(j, j);
      if (shape === 0) {
        // A quarter-turn of nested colour at each end of the headline.
        const x = -Math.max(w * 0.94, margin), y = Math.max(h * 0.98, radius);
        const r = Math.min(0.87 * pitch, Math.hypot(x + margin, y - radius) + unit * 0.185);
        if (layer === 0) {
          for (const [i, color] of [ink, paper, a, b, ink].entries())
            circle(g, x, y, r * [1, 0.967, 0.858, 0.655, 0.434][i] * (0.26 + 0.74 * enter(i / 5)), color);
        } else {
          g.translate(x, y);
          g.rotate(direction * j * 1.87 * remaining(0.43));
          rosette(g, 0, 0, 0.375 * enter(0.6) * r, 12, b, a);
          for (let i = 0; i < 16; i++) {
            g.rotate(-PI / 32);
            box(g, 1.046 * r, 0, r * 0.093 * enter(i / 16), 5, ink);
          }
        }
      } else if (shape === 10) {
        // Continue the staircase into the empty upper-right / lower-left corner.
        const step = Math.min(0.34 * pitch, w * 0.16, 0.34 * unit);
        for (let i = 0; i < 7; i++) {
          const x = -Math.max(margin, w * 0.74) + (i - 1) * step;
          const y = (i - 1) * step + h * 0.28 + step * 2.2 * remaining(i / 6);
          if (layer === 0) {
            box(g, x, y, step + 1, 2 * h, a);
            box(g, x, y, step + 1, step * 0.15, bg);
          } else {
            box(g, x, y - step * 0.22, step + 1, step * 0.053, b);
            box(g, x, y - step * 0.22, step * 0.053, step + 1, b);
          }
        }
      } else if (shape === 11) {
        for (let i = 0; i < 3; i++) {
          const y = band + i * pitch * 0.158, r = pitch * 0.064;
          const x = w * (0.37 - i * 0.32 - 1.04 * remaining(i / 2));
          if (layer === 0) box(g, -2 * w, y - r, 2 * w + x + r, 2 * r, [ink, a, b][i], r);
          else for (let k = 0; k < 4; k++) circle(g, x + k * r * 3.1, y, r * 0.69, [b, paper, ink][i]);
        }
      } else {
        const y = Math.max(band, h * 0.735) + h * 0.4 * remaining(j > 0 ? 0.45 : 0.03);
        const s = pitch * (shape === 3 ? 0.246 : 0.144);
        if (layer === 0) {
          box(g, -2 * w, y, 4 * w, s, shape === 3 ? a : d);
          box(g, -2 * w, y - s * 0.26, 4 * w, s * 0.118, contrast);
          box(g, -2 * w, y + s * 1.18, 4 * w, s * 0.074, b);
        } else {
          g.translate(direction * w * 0.75 * remaining(j > 0 ? 0.65 : 0.12), y);
          g.transform(1, 0, -0.46, 1, 0, 0);
          if (shape === 3) checks(g, -1.6 * w, 0, 3.2 * w, s, Math.min(160, Math.ceil(6.4 * w / s)), 2, b);
          else {
            const n = Math.min(160, Math.ceil(1.6 * w / s));
            for (let i = -n; i < n; i++) box(g, i * s, 0, s * 0.56, s, i % 4 ? bg : paper);
          }
        }
      }
      g.restore();
    }
  }
  g.restore();
}

// Fill the space alongside a shorter line without inventing any extra text.
// The arrows read in the direction of the next phrase.
export function rowAccent(g: Context, row: Group, l: Layout, colors: string[], o: KineticSettings, t: number) {
  if (!o.density || !o.pattern || l.vertical || l.split || l.groups.length === 1 || l.shape >= 30 ||
      [14, 16, 17, 18, 21, 22, 25, 26, 27, 29].includes(l.shape)) return;
  const { size, width } = row;
  const before = row.x - width / 2 - l.left, after = l.right - row.x - width / 2;
  const w = Math.max(before, after) - size * (l.shape === 11 ? 0.93 : l.shape === 3 ? 0.71 : 0.39);
  if (w < size * 0.42) return;
  const r = Math.min(w * 0.42, size * 0.28 * o.pattern * 0.01);
  const x = (before > after ? -1 : 1) * (width / 2 + Math.max(before, after) / 2);
  const c = night(l.shape) ? colors[2] : ink;
  g.save();
  g.globalAlpha *= limit(t * o.density * 0.015);
  g.translate(x, 0);
  g.scale(t, t);
  if (l.shape === 0 || l.shape === 13 || l.shape === 23 || l.shape === 28) {
    box(g, -w / 2, -r, w, 2 * r, colors[2]);
    checks(g, -w / 2, -r, w, 2 * r, Math.min(44, Math.max(2, Math.round(w / r))), 2, c);
  } else if (!angular(l.shape) && w < size) {
    rosette(g, 0, 0, r, 9, c, colors[1]);
  } else {
    const n = Math.min(12, Math.max(2, Math.floor(w / (r * 1.25))));
    const step = w / n;
    g.lineWidth = r * 0.48;
    g.lineJoin = 'miter';
    for (let i = 0; i < n; i++) {
      const cx = (i - (n - 1) / 2) * step;
      g.beginPath();
      g.moveTo(cx - r * 0.45, -r);
      g.lineTo(cx + r * 0.46, 0);
      g.lineTo(cx - r * 0.45, r);
      g.strokeStyle = i === n - 1 ? colors[1] : c;
      g.stroke();
    }
  }
  g.restore();
}

// Keep the outline copies registered with the type. They expand only on the
// dedicated overprint design. Other layouts use a narrow offset ink edge.
export function echoes(
  g: Context, layout: Layout, ms: number, colors: string[], o: KineticSettings,
  outline: (g: Context, c: Cell, color: string, x: number, y: number, width: number) => void,
) {
  if (o.echo <= 0) return;
  const hero = layout.shape === 6 && layout.groups.length === 1;
  const n = Math.min(5, Math.ceil(o.echo / (hero ? 54 : 130)));
  const opacity = g.globalAlpha;
  const color = night(layout.shape) ? colors[0] : colors[3];
  g.save();
  g.rotate(layout.slope);
  g.font = '900 160px ' + layout.font;
  g.lineJoin = 'round';
  for (const row of layout.groups) {
    for (const c of row.cells) {
      if (ms < c.enter) continue;
      const local = o.typeTime > 0 ? (ms - c.enter) * 100 / o.typeTime : Infinity;
      g.save();
      g.translate(row.x + c.x, row.y + c.y);
      g.rotate(c.tilt);
      g.scale(c.size / 160, c.size / 160);
      for (let j = 1; j <= n; j++) {
        const q = limit((local - 185 - j * 42) / 315);
        if (!q) continue;
        g.globalAlpha = opacity * q * limit(o.echo * (hero ? 0.0054 : 0.0031) / j);
        const offset = hero ? j * 41 : j * 10;
        outline(g, c, color, c.dx * 160 + offset * 0.68, c.dy * 160 + offset, 3.5);
        if (hero) outline(g, c, color, c.dx * 160 - offset * 0.68, c.dy * 160 - offset, 3.5);
      }
      g.restore();
    }
  }
  g.restore();
}
