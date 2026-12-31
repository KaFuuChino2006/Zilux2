import type { Cell, Group, Layout } from './kineticLayout';
import { ink, paper, poly, rect } from './kineticGeometry';

type Context = CanvasRenderingContext2D;

function chevron(g: Context, x: number, y: number, r: number, color: string) {
  poly(g, color, x - r, y - r, x, y - r, x + r, y, x, y + r, x - r, y + r, x, y);
}

function cross(g: Context, x: number, y: number, r: number, color: string) {
  rect(g, color, x - r, y - 0.31 * r, r * 2, r * 0.62);
  rect(g, color, x - 0.31 * r, y - r, r * 0.62, r * 2);
}

function hexagon(g: Context, x: number, y: number, rx: number, ry: number, color: string) {
  poly(g, color, x - rx, y, x - rx * 0.5, y - ry, x + rx * 0.5, y - ry,
    x + rx, y, x + rx * 0.5, y + ry, x - rx * 0.5, y + ry);
}

// The keyline, backing and glyph all use the same local coordinates. These
// two designs have a cut edge on each letter instead of a full row plate.
export function cutoutTile(g: Context, c: Cell, shape: number, colors: string[], active: boolean) {
  const [, a, b, d] = colors;
  const w = (c.width - 0.095) * 80;
  const zip = shape === 36;
  const dark = zip ? c.y <= 0 : [0, 3, 5].includes(c.index % 6);
  const face = dark ? (active ? d : ink) : active || c.index % 3 === 1 ? b : paper;
  g.save();
  if (zip) {
    g.scale(1, dark ? 1 : -1);
    const tab = Math.min(w * 0.65, 33);
    const draw = (color: string, pad: number) => poly(g, color,
      -w - pad, -96 - pad, w + pad, -96 - pad, w + pad, 90 + pad, tab + pad, 90 + pad,
      tab + pad, 114 + pad, -tab - pad, 114 + pad, -tab - pad, 90 + pad, -w - pad, 90 + pad);
    draw(ink, 5);
    draw(face, 0);
    rect(g, dark ? b : a, -tab, 90, 2 * tab, 24);
    rect(g, dark ? b : ink, -w, -96, w * 2, 7);
  } else {
    const k = c.index % 4;
    const notch = Math.min(36, w * 0.56);
    const sheet = (color: string) => poly(g, color,
      -w, -92 + (k === 0 ? notch : 0), -w + notch, -94, w - notch, -96,
      w, k === 1 ? -60 : -89, w - 4, 96 - (k === 2 ? notch : 0), w - notch, 95,
      -w + notch, 94, -w + 3, k === 3 ? 62 : 92);
    g.save();
    g.translate(7, 10);
    sheet(dark ? a : ink);
    g.restore();
    sheet(face);
    g.lineWidth = 3;
    g.lineJoin = 'miter';
    g.strokeStyle = ink;
    g.stroke();
    if (k % 2 === 0) {
      g.translate(0, -94);
      g.rotate(k ? 0.088 : -0.088);
      rect(g, k ? b : a, -w * 0.45, -9, w * 0.9, 18);
      rect(g, ink, -w * 0.32, -3, 4, 9);
    }
  }
  g.restore();
  return dark ? active ? b : paper : active ? d : ink;
}

export function printPanel(g: Context, row: Group, i: number, shape: number, colors: string[], amount: number) {
  const p = row.panel;
  if (!p || amount <= 0) return;
  const [, a, b, d] = colors;
  const w = p.width / 2, h = p.height / 2, s = Math.min(h, w);
  const side = i % 2 ? -1 : 1;
  const face = p.dark ? ink : paper;
  const accent = p.dark ? b : a;
  const slack = Math.max(0, w - row.width / 2);
  g.save();
  g.transform(1, p.shear, 0, 1, 0, 0);
  if (shape === 33 && !p.accent) g.scale(1, amount);
  else {
    const pivot = shape === 34 ? side : shape === 31 || shape === 35 ? 0 : -side;
    g.translate(pivot * (1 - amount) * w, 0);
    g.scale(amount, 1);
  }
  if (shape === 30) {
    const notch = s * 0.22;
    rect(g, ink, -w, -h, 2 * w, 2 * h);
    const l = w - 0.058 * s, t = h - 0.058 * s;
    poly(g, p.dark ? d : p.accent ? b : paper,
      -l, -t + notch, -l + notch, -t, l, -t, l, t - notch, l - notch, t, -l, t);
    for (const sign of [-1, 1]) {
      g.save();
      g.scale(sign, sign);
      poly(g, accent, -w, -h, -w + notch * 1.55, -h, -w, -h + notch * 1.55);
      const len = Math.min(slack, s * 1.5);
      for (let j = 0; j < 3; j++) {
        const y = h * (0.31 + j * 0.16);
        poly(g, accent, -w, y, -w + len * (j === 1 ? 0.86 : 0.52), y - s * 0.13, -w, y + s * 0.08);
      }
      g.restore();
    }
  } else if (shape === 31) {
    if (p.accent) {
      const notch = s * 0.26;
      const stamp = (color: string) => poly(g, color, -w, -h + notch, -w + notch, -h, w, -h,
        w, h - notch, w - notch, h, -w, h);
      g.save();
      g.translate(s * 0.067, s * 0.073);
      stamp(a);
      g.restore();
      stamp(b);
      for (const sign of [-1, 1]) cross(g, sign * (w - notch * 0.6), -sign * (h - notch * 0.6), notch * 0.29, ink);
    } else {
      rect(g, ink, -w, -h, 2 * w, 2 * h);
      rect(g, b, -w, h * 0.93, 2 * w, h * 0.07);
    }
  } else if (shape === 32) {
    const tip = Math.min(slack, s * 0.34);
    const blade = (color: string) => poly(g, color, -w + tip, -h, w + tip, -h, w - tip, h, -w - tip, h);
    g.save();
    g.translate(s * 0.13, s * 0.09);
    blade(d);
    g.restore();
    blade(face);
    g.transform(1, 0, -tip / h, 1, 0, 0);
    for (const sign of [-1, 1]) {
      for (let j = 1; j <= 3; j++)
        rect(g, accent, sign * (w - j * slack * 0.195) - slack * 0.042, -h, slack * 0.084, 2 * h);
    }
  } else if (shape === 33) {
    rect(g, p.accent ? b : ink, -w, -h, w * 2, h * 2);
    if (p.accent) {
      rect(g, ink, -w, -h, w * 2, 0.055 * s);
      rect(g, ink, -w, h - 0.055 * s, w * 2, 0.055 * s);
      for (const sign of [-1, 1]) cross(g, sign * (w - slack / 2), 0, Math.min(s * 0.33, slack * 0.39), ink);
    } else {
      for (const sign of [-1, 1]) rect(g, a, sign * (w - s * 0.087), -h, s * 0.045, 2 * h);
    }
  } else if (shape === 34) {
    rect(g, p.dark ? d : paper, -w, -h, w * 2, h * 2);
    rect(g, a, side * (w - s * 0.064) - 0.055 * s, -h, 0.11 * s, 2 * h);
    rect(g, accent, -w, -h, w * 2, 0.051 * s);
    rect(g, p.dark ? paper : ink, -w, h - s * 0.055, w * 2, 0.055 * s);
    const r = Math.min(slack * 0.44, s * 0.31);
    poly(g, accent, -side * w, h, -side * w, h - r * 2, -side * (w - r * 2), h);
  } else if (shape === 35) {
    const t = Math.min(h * 0.61, slack * 0.84);
    poly(g, face, -w - t, -h, w + t, -h, w - t, h, -w + t, h);
    for (const sign of [-1, 1])
      poly(g, accent, sign * (w + t), -h, sign * (w - t * 0.6), -h, sign * (w - t), h);
  } else if (shape === 38) {
    const tip = Math.min(s * 0.57, slack);
    g.scale(side, 1);
    poly(g, p.dark ? d : b, -w, -h, w - tip, -h, w, 0, w - tip, h, -w, h, -w + tip, 0);
    rect(g, paper, -w, -h, 2 * w - tip, h * 0.055);
    rect(g, a, -w, h - 0.075 * h, 2 * w - tip, h * 0.075);
    for (let j = 0; j < 3; j++) chevron(g, w - (0.28 + j * 0.235) * slack, 0, Math.min(0.107 * slack, s * 0.35), accent);
  } else if (shape === 39) {
    const t = s * 0.13;
    if (p.accent) {
      rect(g, a, -w + t, -h + t, w * 2, h * 2);
      rect(g, ink, -w, -h, 2 * w, 2 * h);
      rect(g, b, -w, h - t, w * 2, t);
    } else {
      rect(g, d, -w, -h, w * 2, h * 2);
      rect(g, b, -w, -h, t, 2 * h);
    }
  } else if (shape === 40) {
    // Stepped plate: two rectangular stair notches and printed riser marks.
    const step = Math.min(h * 0.46, w * 0.11);
    const plateFace = p.accent ? b : p.dark ? d : paper;
    const outline = (color: string, dx = 0, dy = 0) => {
      poly(g, color,
        -w + dx, -h + dy,
        w - step + dx, -h + dy,
        w - step + dx, -h + step + dy,
        w + dx, -h + step + dy,
        w + dx, h + dy,
        -w + step + dx, h + dy,
        -w + step + dx, h - step + dy,
        -w + dx, h - step + dy);
      g.lineWidth = Math.max(2, s * 0.035);
      g.strokeStyle = ink;
      g.stroke();
    };
    g.save();
    g.translate(s * 0.06, s * 0.085);
    outline(p.dark ? a : ink);
    g.restore();
    outline(ink);
    const k = Math.max(2.5, s * 0.052);
    poly(g, plateFace,
      -w + k, -h + k,
      w - step - k, -h + k,
      w - step - k, -h + step + k * 0.1,
      w - k, -h + step + k * 0.1,
      w - k, h - k,
      -w + step + k, h - k,
      -w + step + k, h - step - k * 0.1,
      -w + k, h - step - k * 0.1);
    const q = Math.max(3, Math.min(step * 0.34, s * 0.14));
    rect(g, accent, -w + step * 1.1, -h + step * 0.42, q, q);
    rect(g, accent, w - step * 0.55 - q, -h + step * 1.46, q * 1.35, q * 0.45);
    rect(g, ink, w - step * 0.72, h - step * 0.56, q * 0.5, q * 0.5);
    rect(g, accent, -w + k * 1.7, h - k * 2.1, Math.min(w * 0.42, s * 2.2), Math.max(2.5, s * 0.055));
  } else if (shape === 41) {
    // Ticket body plus perforated stub, barcode and square punch holes.
    g.save();
    g.scale(side, 1);
    const stub = Math.min(w * 0.28, h * 0.86);
    const plateFace = p.dark ? d : paper;
    const plateAccent = p.dark ? b : a;
    g.save();
    g.translate(s * 0.065, s * 0.085);
    rect(g, p.dark ? a : ink, -w, -h, 2 * w + stub, 2 * h);
    g.restore();
    rect(g, plateFace, -w, -h, 2 * w, 2 * h);
    rect(g, plateAccent, w, -h, stub, 2 * h);
    g.lineWidth = Math.max(2.5, s * 0.036);
    g.strokeStyle = ink;
    g.strokeRect(-w, -h, 2 * w + stub, 2 * h);
    rect(g, ink, w - s * 0.025, -h, Math.max(2, s * 0.05), 2 * h);
    const holes = Math.max(6, Math.round((2 * h) / Math.max(8, s * 0.32)));
    for (let j = 0; j < holes; j++) {
      const hy = -h + (j + 0.5) * (2 * h / holes);
      rect(g, paper, w - s * 0.075, hy - s * 0.06, s * 0.15, s * 0.12);
    }
    const bars = Math.max(3, Math.min(6, Math.floor(stub / Math.max(7, s * 0.19))));
    const bx = w + stub * 0.18;
    const bw = Math.max(2.2, s * 0.075);
    const gap = Math.min(bw * 1.65, (stub * 0.62) / Math.max(1, bars));
    for (let j = 0; j < bars; j++) {
      const hh = h * (0.34 + 0.24 * ((j * 3) % 4) / 3);
      rect(g, ink, bx + j * gap, -hh, bw, hh * 2);
    }
    const cut = Math.min(h * 0.52, stub * 0.36);
    poly(g, p.dark ? paper : ink, w + stub - cut, h, w + stub, h, w + stub, h - cut);
    rect(g, accent, -w, -h, 2 * w, s * 0.16);
    rect(g, ink, -w + s * 0.3, -h + s * 0.26, s * 0.18, s * 0.18);
    rect(g, plateAccent, w - s * 0.48, h - s * 0.48, s * 0.2, s * 0.2);
    g.restore();
  } else if (shape === 42) {
    // Prism slab with chamfered corners and triangular accent facets.
    const cut = Math.min(h * 0.95, w * 0.16);
    const plateFace = p.accent ? b : p.dark ? d : paper;
    const plateAccent = p.accent ? a : p.dark ? b : a;
    const prism = (color: string, inset = 0) => {
      const l = w - inset, t = h - inset, c = Math.max(2, cut - inset * 0.3);
      poly(g, color,
        -l + c * 0.25, -t,
        l - c, -t,
        l, -t + c,
        l - c * 0.2, t,
        -l + c, t,
        -l, t - c);
      g.lineWidth = Math.max(2.5, s * 0.034);
      g.strokeStyle = ink;
      g.stroke();
    };
    g.save();
    g.translate(s * 0.06, s * 0.085);
    poly(g, p.dark ? a : ink, -w, -h, w - cut, -h, w, -h + cut, w, h, -w + cut, h, -w, h - cut);
    g.restore();
    prism(ink);
    const k = Math.max(3, s * 0.055);
    prism(plateFace, k);
    poly(g, plateAccent, w - cut - k * 0.8, -h + k, w - k, -h + k, w - k, -h + cut + k * 0.2);
    poly(g, plateAccent, -w + k, h - k, -w + cut + k * 0.8, h - k, -w + k, h - cut - k * 0.2);
    rect(g, ink, -w + cut * 0.72, -h + k * 2.2, Math.min(w * 0.34, s * 2.0), Math.max(2, s * 0.045));
    rect(g, ink, w - cut * 0.72 - Math.min(w * 0.34, s * 2.0), h - k * 2.2 - Math.max(2, s * 0.045), Math.min(w * 0.34, s * 2.0), Math.max(2, s * 0.045));
  } else if (shape === 43) {
    // Elongated hex bevel with square studs at both pointed ends.
    const cut = Math.min(h * 1.05, w * 0.2);
    const plateFace = p.dark ? d : paper;
    const plateAccent = p.dark ? b : a;
    const body = (color: string, dx = 0, dy = 0) => poly(g, color,
      -w + cut + dx, -h + dy, w - cut + dx, -h + dy,
      w + dx, -h * 0.34 + dy, w + dx, h * 0.34 + dy,
      w - cut + dx, h + dy, -w + cut + dx, h + dy,
      -w + dx, h * 0.34 + dy, -w + dx, -h * 0.34 + dy);
    g.save();
    g.translate(s * 0.065, s * 0.085);
    body(ink);
    g.restore();
    body(ink);
    const k = Math.max(3, s * 0.055);
    poly(g, plateFace,
      -w + cut + k * 0.4, -h + k,
      w - cut - k * 0.4, -h + k,
      w - k, -h * 0.34,
      w - k, h * 0.34,
      w - cut - k * 0.4, h - k,
      -w + cut + k * 0.4, h - k,
      -w + k, h * 0.34,
      -w + k, -h * 0.34);
    for (const sx of [-1, 1]) {
      g.save();
      g.translate(sx * (w - cut * 0.68), 0);
      g.rotate(Math.PI / 4);
      const q = Math.min(cut * 0.46, h * 0.23);
      rect(g, sx < 0 ? plateAccent : ink, -q / 2, -q / 2, q, q);
      g.restore();
    }
    const bar = Math.min(w * 0.46, s * 2.2);
    rect(g, plateAccent, -w + cut * 1.15, -h + k * 0.85, bar, Math.max(2.2, s * 0.052));
    rect(g, plateAccent, w - cut * 1.15 - bar, h - k * 0.85 - Math.max(2.2, s * 0.052), bar, Math.max(2.2, s * 0.052));
  } else if (shape === 44) {
    // Folded flag plaque with a pennant tab on alternating sides.
    g.save();
    g.scale(side, 1);
    const cut = Math.min(h * 1.15, w * 0.26);
    const flag = Math.min(h * 0.95, w * 0.28);
    const plateFace = p.dark ? d : paper;
    const plateAccent = p.dark ? b : a;
    const body = (color: string, dx = 0, dy = 0) => poly(g, color,
      -w + cut + dx, -h + dy, w + dx, -h + dy, w + dx, h + dy, -w + dx, h + dy, -w + dx, -h + cut + dy);
    const pennant = (color: string, scaleY: number, tip: number) => poly(g, color,
      w - 1, -h * scaleY, w + tip, 0, w - 1, h * scaleY);
    g.save();
    g.translate(s * 0.06, s * 0.085);
    pennant(p.dark ? a : ink, 0.58, flag);
    body(p.dark ? a : ink);
    g.restore();
    pennant(ink, 0.6, flag + Math.max(1.5, s * 0.03));
    pennant(plateAccent, 0.5, flag - Math.max(1, s * 0.02));
    body(ink);
    const k = Math.max(3, s * 0.055);
    poly(g, plateFace,
      -w + cut + k * 0.35, -h + k,
      w - k, -h + k,
      w - k, h - k,
      -w + k, h - k,
      -w + k, -h + cut + k * 0.35);
    poly(g, plateAccent, -w + k, -h + cut, -w + cut, -h + k, -w + cut * 0.82, -h + cut * 0.64);
    rect(g, ink, -w + cut * 0.38, h - k * 1.9, cut * 0.56, Math.max(2, s * 0.055));
    const r = Math.min(s * 0.07, h * 0.13);
    rect(g, ink, w - r * 2.5, -r, r * 1.1, r * 1.1);
    rect(g, plateAccent, w - r * 2.34, -r * 0.83, r * 0.78, r * 0.78);
    g.restore();
  } else if (shape === 45) {
    // Brick plate with a notched corner, mortar ticks and painted studs.
    g.save();
    g.scale(side, 1);
    const cut = Math.min(h * 0.42, w * 0.12);
    const plateFace = p.dark ? d : paper;
    const plateAccent = p.dark ? b : a;
    const brick = (color: string, dx = 0, dy = 0) => poly(g, color,
      -w + dx, -h + dy, w - cut + dx, -h + dy, w - cut + dx, -h + cut + dy,
      w + dx, -h + cut + dy, w + dx, h + dy, -w + dx, h + dy);
    g.save();
    g.translate(s * 0.065, s * 0.085);
    brick(p.dark ? a : ink);
    g.restore();
    brick(ink);
    const k = Math.max(3, s * 0.055);
    poly(g, plateFace,
      -w + k, -h + k,
      w - cut - k * 0.3, -h + k,
      w - cut - k * 0.3, -h + cut + k * 0.15,
      w - k, -h + cut + k * 0.15,
      w - k, h - k,
      -w + k, h - k);
    const q = Math.max(3, Math.min(s * 0.085, h * 0.13));
    for (let j = 0; j < 3; j++) rect(g, plateAccent, -w + k * 2 + j * q * 2.05, h - k - q * 1.15, q, q);
    for (let j = 0; j < 2; j++) rect(g, ink, w - cut - k * 0.25 - q * 1.9 - j * q * 2, -h + k * 1.75, q, q * 0.72);
    rect(g, plateAccent, -w + k * 1.2, -h + k * 1.25, Math.min(w * 0.42, s * 2.1), Math.max(2.2, s * 0.052));
    g.restore();
  } else if (shape === 46) {
    // Directional arrow banner with a notched tail and inner arrowhead.
    g.save();
    g.scale(side, 1);
    const tip = Math.min(h * 0.9, w * 0.28);
    const tail = Math.min(h * 0.34, w * 0.12);
    const plateFace = p.dark ? d : paper;
    const plateAccent = p.dark ? b : a;
    const arrow = (color: string, dx = 0, dy = 0) => poly(g, color,
      -w + tail + dx, -h * 0.76 + dy,
      w - tip * 0.15 + dx, -h * 0.76 + dy,
      w + tip + dx, dy,
      w - tip * 0.15 + dx, h * 0.76 + dy,
      -w + tail + dx, h * 0.76 + dy,
      -w + dx, h * 0.42 + dy,
      -w + tail * 0.42 + dx, dy,
      -w + dx, -h * 0.42 + dy);
    g.save();
    g.translate(s * 0.065, s * 0.085);
    arrow(p.dark ? a : ink);
    g.restore();
    arrow(ink);
    const k = Math.max(3, s * 0.055);
    poly(g, plateFace,
      -w + tail + k * 0.42, -h * 0.76 + k,
      w - tip * 0.15 - k * 0.3, -h * 0.76 + k,
      w + tip - k, 0,
      w - tip * 0.15 - k * 0.3, h * 0.76 - k,
      -w + tail + k * 0.42, h * 0.76 - k,
      -w + k, h * 0.42,
      -w + tail * 0.42 + k * 0.45, 0,
      -w + k, -h * 0.42);
    poly(g, plateAccent, w - tip * 0.12, -h * 0.3, w + tip * 0.4, 0, w - tip * 0.12, h * 0.3);
    rect(g, plateAccent, -w + tail + k * 1.25, -h * 0.76 + k * 1.85, Math.min(w * 0.4, s * 2.1), Math.max(2.2, s * 0.055));
    const q = Math.max(3, Math.min(s * 0.085, h * 0.11));
    rect(g, ink, w - tip * 0.46 - q / 2, -q / 2, q, q);
    g.restore();
  } else if (shape === 47) {
    // Editorial card with a cut corner facing the centre gutter.
    g.save();
    g.scale(side, 1);
    const cut = Math.min(h * 0.52, w * 0.2);
    const plateFace = p.dark ? d : paper;
    const plateAccent = p.dark ? b : a;
    const card = (color: string, dx = 0, dy = 0) => poly(g, color,
      -w + dx, -h + dy, w - cut + dx, -h + dy, w + dx, -h + cut + dy, w + dx, h + dy, -w + dx, h + dy);
    g.save();
    g.translate(s * 0.06, s * 0.085);
    card(ink);
    g.restore();
    card(ink);
    const k = Math.max(3, s * 0.055);
    poly(g, plateFace, -w + k, -h + k, w - cut - k * 0.2, -h + k, w - k, -h + cut + k * 0.15, w - k, h - k, -w + k, h - k);
    rect(g, plateAccent, -w + k * 1.25, -h + k * 1.25, Math.min(cut * 0.7, s * 0.62), Math.min(cut * 0.7, s * 0.62));
    rect(g, plateAccent, -w + k, h - k * 1.95, Math.min(w * 0.48, s * 2.0), Math.max(2.2, s * 0.055));
    for (let j = 0; j < 3; j++) rect(g, ink, w - k * 1.85 - j * k * 0.95, h - k * 1.95, k * 0.45, k * 0.72);
    g.restore();
  }
  g.restore();
}

// Anchor the two moving print layers to the type area. No bitmap rescaling
// is needed when a fold, zoom or sideways cut brings the margins into view.
export function panelPrint(
  g: Context, layer: number, l: Layout, colors: string[], w: number, h: number, pitch: number,
  frequency: number, enter: (u: number) => number,
) {
  const { shape, groups, left, right, top, bottom } = l;
  const [bg, a, b, d] = colors;
  const base = layer === 0;
  const unit = Math.min(w, h);
  const s = Math.min(0.34 * unit, pitch * 0.19);
  const n = Math.max(5, Math.min(36, Math.round(11 * frequency * unit / pitch)));
  const x = Math.max(Math.abs(left), right, 0.48 * w);
  const y = Math.max(Math.abs(top), bottom, 0.45 * h);
  if (shape === 30 || shape === 31) {
    // A comic impact converges on the panel junction or the sustained word.
    const lead = groups.find(r => r.panel?.accent) ?? groups[0];
    const cx = shape === 30 ? groups[0].x < 0 ? groups[0].x + groups[0].panel!.width / 2 : 0 : lead.x;
    const cy = shape === 30 ? (top + bottom) / 2 : lead.y;
    g.translate(cx, cy);
    const count = n * 3;
    const reach = Math.hypot(w, h) * 2.5;
    for (let j = 0; j < count; j++) {
      g.rotate(2 * Math.PI / count);
      const f = enter((j * 7 % count) / count);
      const outer = reach * (0.14 + 0.86 * f);
      const inner = unit * ((j % 3 ? 0.54 : 0.31) + 1.7 * (1 - f));
      if (inner >= outer) continue;
      const t = reach * (base ? 2.22 : 0.46) / count;
      const color = shape === 30 ? (j % 3 ? b : a) : (j % 2 ? d : a);
      if (base) poly(g, color, inner, 0, outer, -t, outer, t);
      else if (!(j % 3)) poly(g, shape === 30 ? ink : b, inner, 0, outer, -t, outer, t);
    }
    return;
  }
  if (shape === 38) {
    // Link successive baselines with squared hairpin turns outside the words.
    for (const [i, row] of groups.entries()) {
      const side = i % 2 ? -1 : 1;
      const other = groups[i + 1];
      const end = other ? other.y : bottom + 0.62 * s;
      const f = enter(i / groups.length);
      const rail = side * (x + s * (0.49 + (1 - f) * 2));
      g.beginPath();
      g.moveTo(row.x, row.y);
      g.lineTo(rail, row.y);
      g.lineTo(rail, end);
      g.lineTo(other?.x ?? -rail, end);
      g.lineJoin = 'miter';
      g.lineWidth = base ? s * 0.55 : s * 0.17;
      g.strokeStyle = base ? a : b;
      if (!base) g.setLineDash([s * 0.24 / frequency, s * 0.23 / frequency]);
      g.stroke();
    }
    return;
  }
  if (shape === 47 && (groups[0]?.panel?.columns ?? 1) === 2) {
    // A printed centre spine separates the two editorial columns.
    const spineW = Math.min(s * 0.56, unit * 0.045);
    const startY = top - s * 0.24, totalH = bottom - top + s * 0.48;
    rect(g, ink, -spineW / 2, startY, spineW, totalH);
    const steps = Math.max(4, Math.min(14, Math.round(totalH / Math.max(1, s * 0.54))));
    for (let j = 0; j < steps; j++) {
      const f = enter(j / steps);
      const yy = startY + (j + 0.5) * (totalH / steps);
      const hh = Math.min(s * 0.25, (totalH / steps) * 0.46) * f;
      if (hh <= 0.5) continue;
      rect(g, base ? [a, b, paper, d][j % 4] : (j % 2 ? paper : b),
        -spineW * 0.24, yy - hh / 2, spineW * 0.48, hh);
    }
  }
  for (const side of [-1, 1]) {
    g.save();
    g.scale(side, side);
    const offset = (1 - enter(side < 0 ? 0.1 : 0.56)) * h;
    const edge = y + 0.28 * s + offset;
    if (shape === 32) {
      g.transform(1, 0, -0.48, 1, 0, 0);
      if (base) {
        rect(g, a, -2 * w, edge, w * 4, h);
        rect(g, ink, -2 * w, edge + s * 0.26, w * 4, s * 0.46);
        rect(g, b, -w, edge - s * 0.13, w * 2, s * 0.08);
      } else {
        for (let j = -n; j <= n; j++) {
          const len = s * (j % 3 ? 1.1 : 1.9) * enter((j / n + 1) / 2);
          rect(g, j % 3 ? b : paper, j * w / n, edge, w / n * 0.41, len);
        }
      }
    } else if (shape === 33) {
      const r = Math.min(0.44 * w, 0.74 * h);
      const step = r * 2 / n;
      g.translate(w * 0.74 + offset, -h * 0.61);
      if (base) {
        cross(g, 0, 0, r, ink);
        cross(g, 0, 0, r * 0.91, b);
        cross(g, 0, 0, r * 0.72, a);
        cross(g, 0, 0, r * 0.47, bg);
      } else for (let j = 0; j < n; j++)
        cross(g, -r + step * (j + 0.5), 0, step * 0.34 * enter(j / n), ink);
    } else if (shape === 34) {
      const slope = groups[0].panel!.shear || 0.18;
      for (const sign of [-1, 1]) {
        g.save();
        g.transform(sign, -slope, 0, 1, 0, edge + slope * x * 0.42);
        if (base) {
          rect(g, sign > 0 ? a : d, 0, 0, w * 1.6, h);
          rect(g, sign > 0 ? b : paper, 0, s * 0.22, 1.6 * w, s * 0.16);
        } else {
          for (let j = 0; j < n; j++) {
            const v = w / n;
            rect(g, ink, j * v, -s * 0.12, v * 0.23, s * enter(j / n));
          }
        }
        g.restore();
      }
    } else if (shape === 35) {
      g.scale(1, side);
      for (let j = 0; j < 5; j++) {
        const u = j / 5;
        const t = (x + s * (0.24 + j * 0.49)) + w * (1 - enter(u));
        const end = t - 0.52 * x;
        const size = base ? 0.45 * s : 0.063 * s;
        poly(g, base ? [ink, a, b, d, paper][j] : ink,
          t + x * 0.35, -2 * y, end - x * 0.35, y * 2, end - x * 0.35 + size, y * 2, t + x * 0.35 + size, -2 * y);
      }
    } else if (shape === 36) {
      const step = w * 2.6 / (2 * n);
      if (base) rect(g, ink, -2 * w, edge + 0.55 * s, 4 * w, h);
      for (let j = 0; j < 2 * n; j++) {
        const t = (j - n) * step;
        const v = edge + s * (j % 2 ? 0.19 : -0.12) + h * (1 - enter(j / (2 * n)));
        if (base) {
          rect(g, j % 2 ? d : a, t, v, step * 0.92, h);
          rect(g, ink, t + step * 0.18, v - 0.18 * s, step * 0.56, s * 0.18);
        } else rect(g, j % 2 ? paper : b, t + step * 0.1, v + s * 0.12, step * 0.72, s * 0.28);
      }
    } else if (shape === 37) {
      g.rotate(0.087 * side);
      if (base) {
        rect(g, ink, -2 * w, edge, w * 4, 2 * h);
        rect(g, a, -2 * w, edge + s * 0.12, 4 * w, s * 0.57);
        for (let j = -n; j < n; j++) {
          const t = j * w / n;
          poly(g, ink, t, edge, t + w / n, edge, t + w / n * 0.37, edge - s * (j % 2 ? 0.095 : 0.21));
        }
      } else {
        const step = w / n;
        for (let j = -n; j < n; j++) {
          const f = enter((j + n) / (2 * n));
          rect(g, j % 4 ? b : paper, step * j, edge + s * (j % 2 ? 0.13 : 0.41), step * f, s * 0.28);
        }
      }
    } else if (shape === 39) {
      const last = groups[groups.length - 1], head = groups[0];
      const y = side > 0 ? last.y : -head.y;
      const edgeX = side > 0 ? last.x - last.panel!.width / 2 : -head.x - head.panel!.width / 2;
      const end = edgeX - s * 0.28 - offset;
      const r = Math.min(h * 0.22, s * 1.17);
      if (base) {
        rect(g, d, -2 * w, y - r, end + 2 * w, r * 2);
        rect(g, ink, -2 * w, y + 1.11 * r, end + 2 * w, r * 0.09);
      } else for (let j = 0; j < n; j++) {
        const t = end - (j + 0.6) * r * 1.14;
        chevron(g, t, y, r * 0.69 * enter(j / n), j % 3 ? b : paper);
      }
    } else if (shape === 40) {
      const u = Math.min(s, Math.max(8, (h - edge) / 2.4));
      for (let j = 0; j < 4; j++) {
        const f = enter(j / 4);
        const bw = w * (0.34 + j * 0.13);
        const xx = -w * 0.88 + (1 - f) * u * 1.4;
        const yy = edge + j * u * 0.56;
        if (base) {
          rect(g, ink, xx - 2, yy - 2, bw + 4, u * 0.46 + 4);
          rect(g, [a, b, d, paper][j % 4], xx, yy, bw, u * 0.46);
          rect(g, ink, xx + bw * 0.18, yy + u * 0.14, bw * 0.44, u * 0.17);
        } else {
          rect(g, j % 2 ? paper : b, xx + bw * 0.55, yy + u * 0.13, bw * 0.26 * f, u * 0.2);
        }
      }
      const pips = Math.min(12, Math.max(5, Math.round(w * 1.8 / Math.max(8, u * 0.72))));
      for (let j = 0; j < pips; j++) {
        const px = -w * 0.9 + j * (w * 1.8 / pips);
        const len = u * (j % 3 ? 0.34 : 0.58) * enter((j + 0.2) / pips);
        if (base) rect(g, j % 2 ? a : d, px, edge + u * 1.85, u * 0.34, u * 0.16);
        else rect(g, paper, px + u * 0.06, edge + u * 1.85 - len * 0.4, u * 0.12, Math.max(1, len));
      }
    } else if (shape === 41) {
      const u = Math.min(s, Math.max(10, (h - edge) / 1.8));
      const bandH = u * 0.62;
      const holes = Math.min(34, Math.max(8, Math.round(w * 3.2 / Math.max(8, u * 0.7))));
      g.save();
      g.transform(1, 0, -0.34, 1, 0, 0);
      if (base) {
        rect(g, ink, -2 * w, edge, 4 * w, bandH);
        rect(g, a, -2 * w, edge + bandH * 0.18, 4 * w, bandH * 0.64);
        for (let j = 0; j < holes; j++)
          rect(g, ink, -1.6 * w + j * (w * 3.2 / holes), edge + bandH * 0.32, bandH * 0.26, bandH * 0.26);
      } else {
        for (let j = 0; j < holes; j++) {
          const f = enter(j / holes);
          const bx = -1.6 * w + j * (w * 3.2 / holes);
          const bh = bandH * (j % 3 ? 0.42 : 0.7) * f;
          rect(g, j % 2 ? paper : b, bx + bandH * 0.18, edge + bandH * 0.9, bandH * 0.2, Math.max(1, bh));
        }
      }
      g.restore();
    } else if (shape === 42) {
      const u = Math.min(s, Math.max(10, (h - edge) / 2.0));
      const count = Math.min(20, Math.max(6, Math.round(w * 2.2 / Math.max(8, u * 0.85))));
      const span = w * 2.25, tw = span / count;
      g.save();
      g.transform(1, 0, -0.42, 1, 0, 0);
      if (base) {
        rect(g, ink, -span / 2, edge, span, u * 0.26);
        rect(g, a, -span / 2, edge + u * 0.08, span, u * 0.1);
      }
      for (let j = 0; j < count; j++) {
        const f = enter(j / count);
        const x = -span / 2 + j * tw;
        const dir = j % 2 ? -1 : 1;
        const hh = u * (0.46 + 0.14 * (j % 3)) * f;
        if (base) poly(g, j % 4 === 0 ? ink : [a, b, paper, d][j % 4],
          x, edge + u * 0.34, x + tw * 0.9, edge + u * 0.34, x + tw * 0.45, edge + u * 0.34 + dir * hh);
        else poly(g, j % 2 ? paper : b,
          x + tw * 0.27, edge + u * 0.38, x + tw * 0.63, edge + u * 0.38, x + tw * 0.45, edge + u * 0.38 + dir * hh * 0.52);
      }
      g.restore();
    } else if (shape === 43) {
      const u = Math.min(s, Math.max(10, (h - edge) / 2.8));
      const rx = u * 0.52, ry = rx * 0.82;
      const cells: [number, number][] = [
        [0, 0], [rx * 2.1, 0], [rx * 1.05, -ry * 1.9], [rx * 1.05, ry * 1.9], [rx * 3.15, 0],
      ];
      for (const sy of [-1, 1]) {
        g.save();
        g.translate(w * 0.62, sy * y * 0.64);
        for (const [ci, [cx, cy]] of cells.entries()) {
          const f = enter((ci / cells.length + (sy > 0 ? 0 : 0.35)) % 1);
          const px = cx + (1 - f) * rx * 1.6, py = cy;
          if (base) {
            hexagon(g, px, py, rx, ry, [a, b, ink, d, paper][ci % 5]);
            hexagon(g, px, py, rx * 0.3, ry * 0.3, ci % 2 ? ink : paper);
          } else {
            hexagon(g, px, py, rx * 0.58, ry * 0.58, ci % 2 ? paper : b);
          }
        }
        g.restore();
      }
    } else if (shape === 44) {
      const u = Math.min(s, Math.max(10, (h - edge) / 1.8));
      const count = Math.min(16, Math.max(6, Math.round(w * 2.4 / Math.max(8, u * 0.9))));
      const span = w * 2.4, step = span / count;
      g.save();
      g.transform(1, 0, -0.28, 1, 0, 0);
      if (base) rect(g, ink, -span / 2, edge + u * 0.08, span, u * 0.16);
      for (let j = 0; j < count; j++) {
        const f = enter(j / count);
        const x = -span / 2 + (j + 0.5) * step;
        const len = u * (0.6 + 0.12 * (j % 2)) * f;
        if (base) poly(g, j % 3 === 0 ? ink : [a, b, paper][j % 3],
          x - step * 0.36, edge + u * 0.2, x + step * 0.36, edge + u * 0.2, x, edge + u * 0.2 + len);
        else poly(g, j % 2 ? paper : b,
          x - step * 0.2, edge + u * 0.28, x + step * 0.2, edge + u * 0.28, x, edge + u * 0.28 + len * 0.52);
      }
      g.restore();
    } else if (shape === 45) {
      const u = Math.min(s, Math.max(10, (h - edge) / 2.2));
      const bh = u * 0.42, gap = u * 0.14;
      const courses = Math.max(1, Math.min(3, Math.floor((h - edge) / (bh + gap))));
      const bw = Math.min(u * 1.8, w * 0.36);
      for (let k = 0; k < courses; k++) {
        const count = Math.min(18, Math.max(5, Math.ceil(w * 2.4 / (bw + gap))));
        const shift = k % 2 ? bw * 0.5 : 0;
        for (let j = -1; j < count; j++) {
          const x = -1.2 * w + j * (bw + gap) + shift;
          const f = enter((j + k + 1) / (count + courses));
          if (base) {
            rect(g, [ink, a, b, d, paper, ink][(j + k * 2 + 6) % 6],
              x, edge + k * (bh + gap), bw * (0.86 + 0.1 * f), bh);
            rect(g, paper, x + bw * 0.16, edge + k * (bh + gap) + bh * 0.24, bh * 0.24, bh * 0.24);
          } else {
            rect(g, (j + k) % 2 ? b : paper, x + bw * 0.2, edge + k * (bh + gap) + bh * 0.48,
              bw * 0.62 * f, bh * 0.16);
          }
        }
      }
    } else if (shape === 46) {
      const u = Math.min(s, Math.max(10, (h - edge) / 1.8));
      const count = Math.min(16, Math.max(6, Math.round(w * 2.4 / Math.max(8, u * 1.15))));
      const span = w * 2.4, step = span / count;
      g.save();
      g.transform(1, 0, -0.34, 1, 0, 0);
      for (let j = 0; j < count; j++) {
        const f = enter(j / count);
        const x = -span / 2 + j * step;
        if (base) {
          rect(g, ink, x + step * 0.06, edge, step * 0.82, u * 0.7);
          rect(g, j % 2 ? a : b, x + step * 0.14, edge + u * 0.1, step * 0.56, u * 0.5);
          poly(g, j % 2 ? b : paper, x + step * 0.14, edge + u * 0.1,
            x + step * 0.7 - step * 0.1 * f, edge + u * 0.35, x + step * 0.14, edge + u * 0.6);
        } else {
          poly(g, j % 2 ? paper : b, x + step * 0.2, edge + u * 0.2,
            x + step * 0.46, edge + u * 0.35, x + step * 0.2, edge + u * 0.5);
        }
      }
      g.restore();
    } else if (shape === 47) {
      const u = Math.min(s, Math.max(10, (h - edge) / 1.7));
      const count = Math.min(14, Math.max(5, Math.round(w * 2.4 / Math.max(8, u * 1.15))));
      const span = w * 2.4, step = span / count;
      g.save();
      g.transform(1, 0, -0.42, 1, 0, 0);
      for (let j = 0; j < count; j++) {
        const f = enter(j / count);
        const x = -span / 2 + j * step;
        if (base) {
          rect(g, [ink, a, b, d][j % 4], x, edge, step * 0.68, u * 0.22);
          if (j % 2 === 0) rect(g, ink, x + step * 0.22, edge + u * 0.38, step * 0.36, u * 0.14);
        } else {
          rect(g, j % 2 ? paper : b, x + step * 0.14, edge - u * 0.12, step * 0.44 * f, u * 0.12);
        }
      }
      g.restore();
    }
    g.restore();
  }
}
