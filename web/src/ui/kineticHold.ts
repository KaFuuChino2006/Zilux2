import type { Cell, Group } from './kineticLayout';
import { angular, isTile } from './kineticDesigns';
import { ink as INK, paper as PAPER } from './kineticGeometry';

const TAU = Math.PI * 2;
const clamp = (x: number) => Math.min(1, Math.max(0, x));
const smooth = (x: number) => {
  const u = clamp(x);
  return u * u * (3 - 2 * u);
};
const easeOutBack = (x: number) => {
  const u = clamp(x);
  const c = 1.70158;
  return 1 + (c + 1) * (u - 1) ** 3 + c * (u - 1) ** 2;
};

// 0 picks a mode per layout so a song keeps rotating its hold-time gimmick.
export function resolveHoldMode(option: number, shape: number, color = 0) {
  if (option >= 1 && option <= 4) return option;
  if (option === 5) return 5;
  return 1 + ((((shape * 3 + color + 1) % 4) + 4) % 4);
}

function boxOf(c: Cell) {
  const half = Math.max(c.size * 0.34, c.width * c.size * 0.5);
  return { half, l: c.x - half, r: c.x + half };
}

function extent(row: Group) {
  let l = Infinity, r = -Infinity;
  for (const c of row.cells) {
    const box = boxOf(c);
    l = Math.min(l, box.l);
    r = Math.max(r, box.r);
  }
  if (!Number.isFinite(l)) return { l: -row.width * 0.5, r: row.width * 0.5, mid: 0 };
  return { l, r, mid: (l + r) * 0.5 };
}

// Continuous playhead across the row, including the silence between two beats.
function progressX(row: Group, ms: number) {
  const cells = row.cells;
  if (!cells.length) return 0;
  const first = boxOf(cells[0]);
  let x = first.l;
  for (let i = 0; i < cells.length; i++) {
    const c = cells[i], box = boxOf(c);
    if (ms >= c.end) {
      x = box.r;
      continue;
    }
    if (ms >= c.at) {
      x = box.l + (box.r - box.l) * smooth((ms - c.at) / Math.max(1, c.end - c.at));
      break;
    }
    const prev = cells[i - 1];
    if (prev && ms > prev.end) {
      const prevR = boxOf(prev).r;
      x = prevR + (box.l - prevR) * smooth((ms - prev.end) / Math.max(1, c.at - prev.end));
    } else x = box.l;
    break;
  }
  return x;
}

function focusCell(row: Group, ms: number) {
  const cells = row.cells;
  return cells.find((c) => ms >= c.at && ms < c.end)
    ?? cells.find((c) => ms < c.at)
    ?? cells[cells.length - 1];
}

function roundPath(g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  g.beginPath();
  g.roundRect(x, y, w, h, Math.min(r, Math.abs(w) * 0.5, Math.abs(h) * 0.5));
}

function roundFill(g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number, color: string) {
  roundPath(g, x, y, w, h, r);
  g.fillStyle = color;
  g.fill();
}

function roundStroke(g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number, color: string, lineWidth: number) {
  roundPath(g, x, y, w, h, r);
  g.strokeStyle = color;
  g.lineWidth = lineWidth;
  g.stroke();
}

function shapePath(g: CanvasRenderingContext2D, kind: number, r: number) {
  g.beginPath();
  switch (((kind % 6) + 6) % 6) {
    case 0:
      g.arc(0, 0, r, 0, TAU);
      break;
    case 1:
      g.moveTo(0, -r * 1.15);
      g.lineTo(r * 1.05, 0);
      g.lineTo(0, r * 1.15);
      g.lineTo(-r * 1.05, 0);
      g.closePath();
      break;
    case 2:
      g.roundRect(-r * 0.86, -r * 0.86, r * 1.72, r * 1.72, r * 0.3);
      break;
    case 3: {
      const t = r * 0.36;
      g.moveTo(-t, -r); g.lineTo(t, -r); g.lineTo(t, -t); g.lineTo(r, -t);
      g.lineTo(r, t); g.lineTo(t, t); g.lineTo(t, r); g.lineTo(-t, r);
      g.lineTo(-t, t); g.lineTo(-r, t); g.lineTo(-r, -t); g.lineTo(-t, -t);
      g.closePath();
      break;
    }
    case 4:
      g.moveTo(0, -r * 1.25);
      g.quadraticCurveTo(r * 0.12, -r * 0.12, r * 1.25, 0);
      g.quadraticCurveTo(r * 0.12, r * 0.12, 0, r * 1.25);
      g.quadraticCurveTo(-r * 0.12, r * 0.12, -r * 1.25, 0);
      g.quadraticCurveTo(-r * 0.12, -r * 0.12, 0, -r * 1.25);
      g.closePath();
      break;
    default:
      g.moveTo(0, -r * 1.1);
      g.lineTo(r * 1.05, r * 0.85);
      g.lineTo(-r * 1.05, r * 0.85);
      g.closePath();
      break;
  }
}

function symbol(
  g: CanvasRenderingContext2D, kind: number, x: number, y: number, r: number,
  fill: string, stroke = INK, spin = 0,
) {
  g.save();
  g.translate(x, y);
  g.rotate(spin);
  shapePath(g, kind, r);
  g.fillStyle = fill;
  g.fill();
  g.lineJoin = 'round';
  g.lineWidth = Math.max(2, r * 0.3);
  g.strokeStyle = stroke;
  g.stroke();
  g.restore();
}

// Mode 1 — a candy playhead travels across the sung lyric. Completed beats
// leave little geometric dots on the track, and the runner keeps bobbing
// through pauses and after the last word lands.
function chase(g: CanvasRenderingContext2D, row: Group, colors: string[], ms: number) {
  const { l, r } = extent(row);
  const s = row.size;
  const y = s * 0.69;
  const pad = s * 0.06;
  const x = Math.max(l, Math.min(r, progressX(row, ms)));
  const trackH = Math.max(7, s * 0.075);
  g.save();
  g.globalAlpha *= 0.2;
  roundFill(g, l - pad, y - trackH * 0.5, r - l + pad * 2, trackH, trackH * 0.5, INK);
  g.restore();
  if (x - l > 2) {
    roundFill(g, l - pad * 0.4, y - trackH * 0.68, x - l + pad * 0.8, trackH * 1.36, trackH * 0.68, INK);
    roundFill(g, l - pad * 0.1, y - trackH * 0.3, Math.max(0, x - l) + pad * 0.2, trackH * 0.6, trackH * 0.3, colors[1]);
  }
  for (const [i, c] of row.cells.entries()) {
    const started = ms >= c.at;
    const pop = started ? smooth((ms - c.at) / 260) : 0;
    const radius = s * (started ? 0.036 + 0.026 * pop : 0.042);
    g.save();
    g.globalAlpha *= started ? 0.96 : 0.42;
    symbol(g, i % 2 ? 1 : 0, c.x, y, radius, started ? (i % 2 ? colors[2] : PAPER) : PAPER);
    g.restore();
  }
  const bob = Math.sin(ms * 0.006) * s * 0.032;
  const runnerY = y - s * 0.155 + bob;
  for (let k = 2; k >= 1; k--) {
    g.save();
    g.globalAlpha *= 0.78 - (2 - k) * 0.12;
    symbol(g, k === 2 ? 4 : 1, x - k * s * 0.09, runnerY + Math.sin(ms * 0.006 - k * 0.7) * s * 0.02,
      s * (0.052 - k * 0.011), PAPER, INK, Math.sin(ms * 0.004 - k) * 0.3);
    g.restore();
  }
  const finished = ms >= (row.cells[row.cells.length - 1]?.end ?? Infinity);
  symbol(g, finished ? 4 : 1, x, runnerY, s * 0.108, colors[2], INK, Math.sin(ms * 0.0035) * 0.35);
  symbol(g, 0, x, runnerY, s * 0.034, colors[1], INK);
}

// Mode 2 — every beat stamps a new geometric token above its glyph and fills
// one slot below it. The next empty slot keeps pulsing until its word arrives.
function stamps(g: CanvasRenderingContext2D, row: Group, colors: string[], ms: number) {
  const s = row.size;
  const y = s * 0.69;
  const nextIndex = row.cells.findIndex((c) => ms < c.at);
  const fills = [colors[1], colors[2], colors[1], PAPER, colors[2], colors[1]];
  for (const [i, c] of row.cells.entries()) {
    const box = boxOf(c);
    const started = ms >= c.at;
    const age = ms - c.at;
    const slotW = Math.min(s * 0.34, Math.max(s * 0.16, box.half * 1.1));
    const slotH = Math.max(5, s * 0.078);
    let slotScale = 1;
    if (started) slotScale = 1 + 0.26 * Math.sin(clamp(age / 340) * Math.PI);
    else if (i === nextIndex) slotScale = 1 + 0.07 * Math.sin(ms * 0.006);
    g.save();
    g.translate(c.x, y);
    g.scale(slotScale, slotScale);
    if (started) {
      roundFill(g, -slotW / 2, -slotH / 2, slotW, slotH, slotH / 2, INK);
      roundFill(g, -slotW / 2 + slotH * 0.2, -slotH / 2 + slotH * 0.16, Math.max(1, slotW - slotH * 0.4),
        slotH * 0.56, slotH * 0.28, i % 2 ? colors[2] : colors[1]);
    } else {
      g.save();
      g.globalAlpha *= 0.32 + (i === nextIndex ? 0.18 : 0);
      roundFill(g, -slotW / 2, -slotH / 2, slotW, slotH, slotH / 2, PAPER);
      roundStroke(g, -slotW / 2, -slotH / 2, slotW, slotH, slotH / 2, INK, Math.max(2, slotH * 0.16));
      g.restore();
    }
    g.restore();
    const stampX = c.x + box.half * 0.55;
    const stampY = -s * 0.48;
    if (started) {
      const pop = easeOutBack(clamp(age / 380));
      g.save();
      g.translate(stampX, stampY + Math.sin(ms * 0.004 + i * 1.7) * s * 0.012);
      g.rotate((i % 2 ? 1 : -1) * 0.16 + (1 - clamp(age / 380)) * 0.5);
      g.scale(Math.max(0.001, pop), Math.max(0.001, pop));
      symbol(g, i, 0, 0, s * 0.095, fills[i % fills.length]);
      g.restore();
    } else if (i === nextIndex) {
      g.save();
      g.translate(stampX, stampY);
      g.globalAlpha *= 0.48 + 0.16 * Math.sin(ms * 0.006);
      g.setLineDash([s * 0.045, s * 0.04]);
      g.lineWidth = Math.max(2, s * 0.022);
      g.strokeStyle = INK;
      g.beginPath();
      g.arc(0, 0, s * 0.105, 0, TAU);
      g.stroke();
      g.restore();
    }
  }
}

// Mode 3 — the sung glyph itself gets a soft, slow bob while two geometric
// moons orbit it. Between beats the focus moves on to the next word.
function focusRing(g: CanvasRenderingContext2D, row: Group, colors: string[], ms: number, shape: number) {
  const focus = focusCell(row, ms);
  if (!focus) return;
  const box = boxOf(focus);
  const tile = [2, 8, 13, 17].includes(shape);
  const active = ms >= focus.at && ms < focus.end;
  const pulse = active ? 0.5 + 0.5 * Math.sin((ms - focus.at) * 0.0085) : 0.5 + 0.5 * Math.sin(ms * 0.005);
  const w = Math.max(box.half * 2 + row.size * (tile ? 0.24 : 0.08), row.size * (tile ? 1.14 : 0.86));
  const h = row.size * (tile ? 1.38 : 0.99 + 0.03 * pulse);
  const radius = row.size * (tile ? 0.3 : 0.28);
  g.save();
  g.translate(focus.x, focus.y);
  g.rotate((focus.tilt || 0) * 0.45);
  g.globalAlpha *= active ? 0.9 : 0.62;
  roundFill(g, -w / 2, -h / 2, w, h, radius, PAPER);
  roundStroke(g, -w / 2, -h / 2, w, h, radius, INK, Math.max(3, row.size * 0.048));
  g.globalAlpha *= 0.94;
  roundStroke(g, -w / 2 + row.size * 0.02, -h / 2 + row.size * 0.02, w - row.size * 0.04, h - row.size * 0.04,
    radius * 0.86, colors[1], Math.max(2, row.size * 0.024));
  g.restore();
}

function orbit(g: CanvasRenderingContext2D, row: Group, colors: string[], ms: number, shape: number) {
  const focus = focusCell(row, ms);
  if (!focus) return;
  const box = boxOf(focus);
  const tile = [2, 8, 13, 17].includes(shape);
  const angle = ms * 0.0042;
  const rx = box.half + row.size * (tile ? 0.3 : 0.2);
  const ry = row.size * (tile ? 0.68 : 0.44);
  for (let k = 0; k < 2; k++) {
    const a = angle + k * Math.PI;
    symbol(g, k ? 4 : 1, focus.x + Math.cos(a) * rx, focus.y + Math.sin(a) * ry,
      row.size * (k ? 0.055 : 0.07), k ? colors[1] : colors[2], INK, a);
  }
}

export function holdGlyphPose(mode: number, c: Cell, ms: number, hold: number) {
  if (mode !== 3 || hold <= 0 || ms < c.at || ms >= c.end) return null;
  const age = ms - c.at;
  const decay = 0.52 + 0.48 * Math.exp(-age / 1400);
  const wave = Math.sin(age * 0.0085);
  return {
    dy: (-Math.abs(wave) * 0.065 * decay - 0.012) * hold,
    tilt: wave * 0.035 * hold,
    scale: 1 + wave * 0.022 * hold,
  };
}

// Mode 4 — a small ticket under the row rewrites its symbol and step counter
// on every beat; a playhead spark keeps moving along the line between words.
function ticker(g: CanvasRenderingContext2D, row: Group, colors: string[], ms: number) {
  const s = row.size;
  const total = row.cells.length;
  const started = row.cells.filter((c) => ms >= c.at).length;
  const lastAt = started ? row.cells[started - 1].at : -Infinity;
  const bump = started ? 1 + 0.13 * Math.sin(clamp((ms - lastAt) / 300) * Math.PI) : 1;
  const bh = Math.max(18, s * 0.29);
  const bw = Math.max(s * 1.24, Math.min(s * 2.3, s * (0.56 + Math.min(total, 8) * 0.18)));
  g.save();
  g.translate(0, s * 0.82);
  g.scale(bump, bump);
  roundFill(g, -bw / 2 + s * 0.025, -bh / 2 + s * 0.035, bw, bh, bh / 2, colors[3]);
  roundFill(g, -bw / 2, -bh / 2, bw, bh, bh / 2, INK);
  roundFill(g, -bw / 2 + s * 0.035, -bh / 2 + s * 0.035, bw - s * 0.07, bh - s * 0.07, bh / 2,
    started % 2 ? colors[2] : PAPER);
  const discX = -bw / 2 + bh * 0.6;
  symbol(g, started, discX, 0, bh * 0.28, started % 2 ? colors[1] : colors[2], INK, Math.sin(ms * 0.004) * 0.42);
  const startX = discX + bh * 0.72;
  if (total <= 8) {
    const gap = bh * 0.38;
    for (const [i, c] of row.cells.entries()) {
      const on = ms >= c.at;
      const age = ms - c.at;
      const pop = on ? 1 + 0.4 * Math.sin(clamp(age / 260) * Math.PI) : 1;
      g.save();
      g.translate(startX + i * gap, 0);
      g.scale(pop, pop);
      symbol(g, on ? 0 : 1, 0, 0, bh * (on ? 0.12 : 0.1), on ? (i % 2 ? colors[1] : colors[2]) : PAPER);
      g.restore();
    }
  } else {
    g.fillStyle = INK;
    g.font = '900 ' + Math.round(bh * 0.4) + 'px "Arial Black","Microsoft YaHei",sans-serif';
    g.textAlign = 'left';
    g.textBaseline = 'middle';
    g.fillText(String(started).padStart(2, '0') + '/' + String(total).padStart(2, '0'), startX + bh * 0.1, bh * 0.02);
  }
  g.restore();
  const x = progressX(row, ms);
  symbol(g, started + 1, x, s * 0.61 + Math.sin(ms * 0.006) * s * 0.022, s * 0.072,
    started % 2 ? colors[1] : colors[2], INK, Math.sin(ms * 0.003) * 0.3);
}

// Keep the ornament on the type's own baseline, including the two slopes of
// the peak design. Short square marks fit in the leading between tight rows.
function geometricHold(g: CanvasRenderingContext2D, row: Group, colors: string[], ms: number, mode: number, shape: number) {
  const s = row.size, y = s * (isTile(shape) ? 0.57 : 0.52);
  const focus = focusCell(row, ms);
  if (!focus) return;
  const [, a, b] = colors;
  const stamp = (x: number, y: number, r: number, color: string) => {
    g.fillStyle = INK;
    g.fillRect(x - r, y - r, r * 2, r * 2);
    g.fillStyle = color;
    g.fillRect(x - r * 0.68, y - r * 0.68, r * 1.36, r * 1.36);
  };
  if (mode === 4) {
    const { l, r } = extent(row);
    const step = Math.min(s * 0.132, row.width * 0.87 / Math.max(1, row.cells.length));
    g.translate(0, y + s * 0.044);
    g.transform(1, 0, -0.36, 1, 0, 0);
    g.fillStyle = INK;
    g.fillRect(l - step * 0.3, -s * 0.061, r - l + step * 0.6, s * 0.122);
    for (const [i, c] of row.cells.entries()) {
      const box = boxOf(c);
      const width = Math.min(step * 0.74, Math.max(s * 0.052, (box.r - box.l) * 0.42));
      g.fillStyle = c.at > ms ? PAPER : i % 2 ? b : a;
      const height = s * (0.036 + 0.043 * Math.sin(Math.PI * clamp((ms - c.at) / 310)));
      g.fillRect(c.x - width / 2, -height, width, 2 * height);
    }
    return;
  }
  for (const c of row.cells) {
    if (mode === 3 && c !== focus) continue;
    const half = boxOf(c).half * 0.88;
    const age = ms - c.at;
    g.save();
    g.translate(c.x, c.y);
    g.rotate(c.tilt);
    if (mode === 1) {
      const t = smooth(age / Math.max(1, c.end - c.at));
      g.fillStyle = INK;
      g.fillRect(-half, y, half * 2, 0.047 * s);
      g.fillStyle = b;
      g.fillRect(-half, y + 0.01 * s, half * 2 * t, 0.027 * s);
      if (age >= 0) stamp(half * (2 * t - 1), y + 0.024 * s, s * 0.059, t < 1 ? b : a);
    } else if (mode === 2 && age >= 0) {
      g.translate(half * 0.87, -y * 0.89);
      g.rotate(c.index % 2 ? Math.PI / 4 : 0);
      stamp(0, 0, s * 0.091 * easeOutBack(age / 300), c.index % 2 ? b : a);
    } else if (mode === 3) {
      const inset = 0.034 * s * Math.sin(ms * 0.006);
      for (const j of [-1, 1]) {
        g.save();
        g.scale(j, j);
        g.translate(half + inset, -y);
        for (const size of [0.068, 0.033]) {
          const stroke = s * size;
          g.fillStyle = size > 0.04 ? INK : b;
          g.fillRect(-s * 0.17, -stroke / 2, s * 0.17 + stroke / 2, stroke);
          g.fillRect(-stroke / 2, 0, stroke, s * 0.17);
        }
        g.restore();
      }
    }
    g.restore();
  }
}

export function drawHoldBack(g: CanvasRenderingContext2D, row: Group, colors: string[], ms: number, mode: number, shape = 0) {
  if (mode === 3 && !angular(shape)) focusRing(g, row, colors, ms, shape);
}

export function drawHoldFront(g: CanvasRenderingContext2D, row: Group, colors: string[], ms: number, mode: number, shape = 0) {
  if (angular(shape)) return geometricHold(g, row, colors, ms, mode, shape);
  if (mode === 1) chase(g, row, colors, ms);
  else if (mode === 2) stamps(g, row, colors, ms);
  else if (mode === 3) orbit(g, row, colors, ms, shape);
  else if (mode === 4) ticker(g, row, colors, ms);
}
