import type { Group, Layout } from './kineticLayout';

type Context = CanvasRenderingContext2D;
export const ink = '#241945', paper = '#FFF8E7';

export function rect(g: Context, color: string, x: number, y: number, w: number, h: number) {
  g.fillStyle = color;
  g.fillRect(x, y, w, h);
}

export function poly(g: Context, color: string, ...xy: number[]) {
  g.beginPath();
  g.moveTo(xy[0], xy[1]);
  for (let i = 2; i < xy.length; i += 2) g.lineTo(xy[i], xy[i + 1]);
  g.closePath();
  g.fillStyle = color;
  g.fill();
}

// The paper travels with the row, including its entrance and its release.
// Draw in em units so the cuts track the type on narrow and wide screens.
export function geometricRow(g: Context, row: Group, i: number, shape: number, colors: string[], amount: number) {
  if (amount <= 0) return;
  const [, a, b, d] = colors;
  const side = i % 2 ? -1 : 1;
  const w = row.width / row.size * 0.5;
  g.save();
  g.scale(row.size, row.size);
  g.translate((amount - 1) * w * side, 0);
  g.scale(amount, 1);
  if (shape === 22) {
    g.scale(side, 1);
    const edge = w + 0.17;
    const bolt = (color: string) => poly(g, color,
      -edge - 0.25, -0.58, edge + 0.39, -0.58, edge, -0.02, edge + 0.29, -0.02,
      edge - 0.04, 0.59, -edge - 0.46, 0.59, -edge, -0.07, -edge - 0.3, -0.07);
    g.save();
    g.translate(0.065, 0.077);
    bolt(side > 0 ? a : ink);
    g.restore();
    bolt(side > 0 ? ink : paper);
    poly(g, side > 0 ? b : a, edge + 0.12, -0.56, edge + 0.36, -0.56, edge - 0.03, -0.05);
  } else if (shape === 26) {
    g.scale(side, 1);
    const e = w + 0.16;
    poly(g, d, -e, -0.52, -e - 0.32, -0.34, -e - 0.32, 0.79, -e + 0.28, 0.56);
    poly(g, a, e, -0.54, e + 0.32, -0.73, e + 0.32, 0.34, e, 0.56);
    rect(g, side > 0 ? ink : paper, -e, -0.56, 2 * e, 1.12);
    rect(g, side > 0 ? b : ink, -e, 0.56, 2 * e, 0.047);
    poly(g, side > 0 ? paper : d, -e, -0.56, -e, -0.29, -e - 0.32, -0.34);
  } else if ((shape === 24 || shape === 28) && !i) {
    const l = -w - 0.105, r = w + 0.105;
    poly(g, shape === 24 ? d : a, l, -0.5, r + 0.07, -0.5, r + 0.07, 0.65, l + 0.21, 0.65);
    poly(g, ink, l, -0.38, l + 0.21, -0.59, r, -0.59, r, 0.38, r - 0.21, 0.59, l, 0.59);
    poly(g, b, l, -0.58, l + 0.14, -0.58, l, -0.44);
  } else if (shape === 24 || shape === 28) {
    rect(g, ink, -w - 0.075, -0.46, 0.047, 0.92);
    rect(g, a, -w - 0.075, -0.46, 0.047, 0.28);
  } else if (shape === 29) {
    rect(g, a, w + 0.058, -0.49, 0.05, 0.98);
    rect(g, b, w + 0.058, 0.34, 0.05, 0.15);
  }
  g.restore();
}

// The underprint and registration marks share the measured edges of the
// actual lyric. Opposing print runs use the same origin, rotated 180 degrees.
export function geometricPrint(
  g: Context, layer: number, l: Layout, colors: string[], w: number, h: number, pitch: number,
  frequency: number, enter: (u: number) => number,
) {
  const { shape, left, right, top, bottom, groups } = l;
  const [bg, a, b, d] = colors;
  const base = layer === 0;
  const unit = Math.min(w, h);
  const s = Math.min(unit * 0.32, pitch * 0.215);
  const rx = Math.max(Math.abs(left), right, 0.46 * w);
  const ry = Math.max(Math.abs(top), bottom, 0.37 * h);
  const n = Math.max(4, Math.min(40, Math.round(10 * frequency * unit / pitch)));
  if (shape === 24) {
    // A cut along the gutter between the display word and the smaller type.
    if (!l.split) g.rotate(Math.PI / 2);
    const first = groups[0];
    const edge = l.split ? (first.x + first.width / 2 + groups[1].x - groups[1].width / 2) / 2 :
      groups[1] ? (first.y + first.size * 0.61 + groups[1].y - groups[1].size * 0.55) / 2 : 0;
    const span = l.split ? h : w;
    const x = edge - (1 - enter(0.12)) * w;
    if (base) {
      rect(g, b, x - 4 * w, -2 * span, 4 * w, 4 * span);
      rect(g, ink, x - 0.046 * s, -2 * span, s * 0.092, 4 * span);
      poly(g, a, x, -span * 1.5, x, -0.48 * span, x - 1.38 * span, -1.5 * span);
      poly(g, a, x - span * 1.74, -0.2 * span, x - 0.24 * span, span * 1.3, x - span * 1.74, span * 1.3);
    } else {
      for (let j = -n; j <= n; j++) {
        const y = span * j / n, len = s * (j % 4 ? 0.16 : 0.39) * enter(Math.abs(j) / n);
        rect(g, ink, x - len, y, len, s * 0.04);
      }
    }
    return;
  }
  if (shape === 25) {
    // Nested diamonds expand from the centre of the widest line.
    const x = rx * 1.39 + s, y = ry * 1.36 + s;
    const bands = [ink, a, paper, d, b, a, ink];
    if (base) {
      for (let i = bands.length - 1; i >= 0; i--) {
        const k = (1 + 0.103 * i) * (0.21 + 0.79 * enter(1 - i / 6));
        poly(g, bands[i], 0, -y * k, x * k, 0, 0, y * k, -x * k, 0);
      }
    } else {
      for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (let j = 1; j < n; j++) {
        const u = j / n, px = sx * x * u * 1.052, py = sy * y * (1 - u) * 1.052;
        const r = Math.min(s * 0.18, y / n * 0.4) * enter(u);
        poly(g, j % 2 ? ink : b, px, py - r, px + r, py, px, py + r, px - r, py);
      }
    }
    return;
  }
  for (const sign of [-1, 1]) {
    g.save();
    g.scale(sign, sign);
    const edge = Math.max(h * 0.63, ry + 0.42 * s);
    const offset = 1 - enter(sign < 0 ? 0.08 : 0.43);
    if (shape === 22) {
      // A stepped lightning slash on each diagonal, with two parallel keylines.
      g.translate(w * offset, h * 0.57 * offset);
      const bolt = (y: number, color: string) => poly(g, color, -2 * w, y + s * 1.6, -0.12 * w, y - 0.36 * s,
        -0.24 * w, y + 0.58 * s, 1.6 * w, y - s * 1.05, 1.6 * w, 2 * h, -2 * w, 2 * h);
      if (base) {
        bolt(edge, ink);
        bolt(edge + 0.085 * s, b);
        bolt(edge + 0.28 * s, a);
      } else {
        g.transform(1, 0, -0.62, 1, w * 0.8, edge + s * 0.18);
        for (let j = 0; j < n; j++)
          rect(g, j % 3 ? ink : paper, -j * s * 0.25, 0, s * 0.111, s * 0.73 * enter(j / n));
      }
    } else if (shape === 23) {
      // Two rows of half-square triangles, keyed to the square type tiles.
      const step = Math.max(w / 18, Math.min(1.2 * s / frequency, h * 0.24));
      const count = Math.ceil(w * 1.4 / step);
      for (let j = -count; j < count; j++) {
        const x = step * j, f = enter((j + count) / (count * 2));
        const y = edge + step * (2 * (1 - f) + (j % 2 ? 0 : 0.21));
        const k = (j + count) % 4;
        if (base) {
          rect(g, [a, b, paper, ink][k], x, y, step + 1, 2 * h);
          poly(g, [ink, d, b, a][k], x, y, x + step, y + step, x, y + step);
          poly(g, [b, ink, a, paper][k], x + step, y + step, x + step, y + 2 * step, x, y + 2 * step);
        } else {
          rect(g, ink, x, y - step * 0.09, step * f, step * 0.045);
          if (j % 2) rect(g, paper, x + step * 0.14, y + step * 0.67, step * 0.19, step * 0.19);
        }
      }
    } else if (shape === 26) {
      const step = Math.min(1.54 * s, 0.25 * w);
      const count = Math.min(32, Math.ceil(w * 1.6 / step));
      for (let j = 0; j <= count; j++) {
        const u = j / count;
        const x = -1.32 * w + step * j;
        const y = 0.25 * h + 0.87 * h * u + h * (1 - enter(u));
        if (base) {
          rect(g, j % 2 ? a : d, x, y, step + 1, h * 2);
          poly(g, j % 2 ? b : ink, x, y, x + step, y, x, y + step);
        } else {
          rect(g, ink, x, y - 0.11 * s, step, 0.045 * s);
          rect(g, paper, x, y + step, step, 0.055 * s);
        }
      }
    } else if (shape === 27) {
      // Parallel peaks follow the two straight baselines of the type.
      g.scale(sign, 1);
      const y = edge + offset * h;
      if (base) {
        for (const [j, color] of [ink, a, b, paper, d].entries()) {
          const v = y + (j - 1) * s * 0.41;
          poly(g, color, -1.6 * w, v + 0.7 * h, 0, v, 1.6 * w, v + 0.7 * h, 1.6 * w, 2.4 * h, -1.6 * w, 2.4 * h);
        }
      } else {
        for (let j = -n; j <= n; j++) {
          const u = j / n, x = w * u, v = y + Math.abs(u) * h * 0.4375;
          const r = Math.min(s * 0.18, w / n * 0.36) * enter(Math.abs(u));
          poly(g, j % 2 ? ink : paper, x - r, v + 0.37 * s, x + r, v + 0.37 * s, x, v + 0.37 * s - r * 1.7);
        }
      }
    } else if (shape === 28) {
      const x = rx + s * (0.71 + offset * 2), y = ry + s * 0.74;
      if (base) {
        rect(g, d, x, -2 * h, 2 * w, 4 * h);
        rect(g, b, -2 * w, y + h * offset, 4 * w, 2 * h);
        rect(g, ink, -x, y, 2 * x, s * 0.07);
        rect(g, ink, x, -y, s * 0.07, 2 * y);
      } else {
        for (let j = 0; j < 3 * n; j++) {
          const u = j / (3 * n), bar = s * (j % 5 ? 0.13 : 0.4) * enter(u);
          rect(g, ink, (2 * u - 1) * x, y - bar, s * 0.031, bar);
          rect(g, j % 3 ? paper : bg, x + s * 0.18, (2 * u - 1) * y, bar, s * 0.045);
        }
      }
    } else if (shape === 29) {
      const x = rx + 0.49 * s + w * offset, y = ry + 0.52 * s;
      for (let j = 0; j < 4; j++) {
        const u = x + s * 0.41 * j, v = y + s * 0.41 * j;
        if (base) {
          const color = [a, b, paper, d][j];
          rect(g, color, -u, v, u * 2, s * 0.29);
          rect(g, color, u, -v * 0.51, s * 0.29, 1.51 * v + s * 0.29);
        } else {
          const r = s * 0.29 * enter(j / 4);
          rect(g, j % 2 ? b : paper, u, -v * 0.51 - s * 0.49, r, r);
          rect(g, ink, u - r, v, r, r);
        }
      }
    }
    g.restore();
  }
}
