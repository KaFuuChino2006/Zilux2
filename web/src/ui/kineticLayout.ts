import { designs, isTile } from './kineticDesigns';
import { editorialRows } from './kineticEditorial';
import { lyricFontStack } from './lyricFont';
import type { Beat, Poster } from './kineticScore';
import type { KineticSettings } from './kineticSettings';
import type { ReadingPath } from './kineticMotion';

const fallback = '"Arial Black","OPPOSans H","Noto Sans CJK SC","Microsoft YaHei","PingFang SC",sans-serif';
export type Cell = Beat & {
  index: number;
  enter: number;
  width: number;
  dx: number;
  dy: number;
  x: number;
  y: number;
  tilt: number;
  size: number;
};
export type Group = {
  cells: Cell[];
  width: number;
  size: number;
  x: number;
  y: number;
  enter: number;
  custom?: boolean;
  motif?: RowMotif;
  panel?: { width: number; height: number; dark: boolean; shear: number; accent: boolean; columns?: number };
};
export type RowMotif =
  | { kind: 'specimen'; role: 'hero' | 'micro'; index: number; total: number }
  | { kind: 'score'; lane: number; index: number; total: number; base: number; amp: number }
  | { kind: 'slice'; row: number; total: number; side: number }
  | { kind: 'iso'; angle: number; segment: number; total: number; side: number }
  | { kind: 'perimeter'; side: number; index: number; total: number; single: boolean }
  | {
    kind: 'grid'; col: number; row: number; cols: number; rows: number; index: number; accent: boolean;
    side: number; fieldW: number; fieldH: number; fieldDx: number; fieldDy: number;
  }
  | { kind: 'extrude'; index: number; total: number; side: number }
  | { kind: 'wall'; index: number; total: number; invert: boolean; accent: boolean };
export interface Layout {
  font: string;
  shape: number;
  groups: Group[];
  slope: number;
  left: number;
  right: number;
  top: number;
  bottom: number;
  vertical: boolean;
  split: boolean;
  reading: ReadingPath;
}
const gap = (cell: Cell) => (cell.space ? 0.22 : 0);
const ems = (cells: Cell[]) => cells.reduce((s, c, i) => s + c.width + (i ? gap(c) : 0), 0);
const words = new Intl.Segmenter('zh', { granularity: 'word' });
const closing = /^[，。！？、：；…）】》」』”’.,!?:;)\]]/u;
const opening = /[（「『【《“‘(\[]$/u;

// Cost of starting a new row here. The lyrics' word timing takes priority
// over inferred word boundaries. Keep punctuation attached to its phrase.
function breakCosts(cells: Cell[], text: string) {
  const boundaries = new Set(Array.from(words.segment(text), (s) => s.index));
  let offset = 0;
  return cells.map((c, i) => {
    const start = c.word !== undefined || boundaries.has(offset);
    const pair = text.slice(offset - 1, offset + 1);
    offset += c.text.length;
    if (!i) return 0;
    const prev = cells[i - 1];
    if (closing.test(c.text) || opening.test(prev.text)) return 100;
    if (closing.test(prev.text)) return -2.4;
    if (c.space || c.at - prev.end > 145) return -1;
    if (/^[每这那上下第][一二三四五六七八九十两]$/u.test(pair) ||
        /^[一二三四五六七八九十两][个帧次只朵秒分钟天夜遍句道步段片场颗]$/u.test(pair)) return 6;
    if (/^[的了着过吗呢吧呀啊地得]$/u.test(c.text)) return 2.2;
    return c.joined ? 2.6 : start ? 0 : 1.25;
  });
}

// Balance the whole block at once so the last row cannot become a leftover
// syllable. The slight bias in a headline layout gives the key phrase more room.
function wrap(cells: Cell[], rows: number, costs: number[], bias: number | number[] = 1) {
  const n = cells.length;
  if (rows <= 1) return [cells];
  const unit = ems(cells) / rows;
  const best = Array.from({ length: rows + 1 }, () => new Float64Array(n + 1).fill(Infinity));
  const prev = Array.from({ length: rows + 1 }, () => new Int32Array(n + 1));
  best[0][0] = 0;
  for (let row = 1; row <= rows; row++) {
    const target = unit * (typeof bias !== 'number' ? bias[row - 1] :
      row === 1 ? bias : 1 + (1 - bias) / (rows - 1));
    for (let end = row; end <= n - rows + row; end++) {
      let width = 0;
      for (let i = end - 1; i >= row - 1; i--) {
        width += cells[i].width + (i + 1 < end ? gap(cells[i + 1]) : 0);
        if (width > target * 2.7 && i < end - 1 && best[row][end] < Infinity) break;
        if (!Number.isFinite(best[row - 1][i])) continue;
        const orphan = i === end - 1 && width < 1.5 && n >= 2 * rows ? 2.8 : 0;
        const cost = best[row - 1][i] + ((width - target) / Math.max(1, unit * 0.36)) ** 2
          + costs[cells[i].index] + orphan;
        if (cost < best[row][end]) {
          best[row][end] = cost;
          prev[row][end] = i;
        }
      }
    }
  }
  const lines: Cell[][] = [];
  let end = n;
  for (let row = rows; row > 0; row--) {
    const start = prev[row][end];
    lines.unshift(cells.slice(start, end));
    end = start;
  }
  return lines;
}

function group(cells: Cell[], size: number, x = 0, y = 0): Group {
  return { cells, width: ems(cells) * size, size, x, y, enter: Math.min(...cells.map((c) => c.enter)) };
}

// Fit text and its printed panel in the same coordinate system. Always append
// in reading order: the focus track, timed entrances and exits all depend on it.
function panelRows(shape: number, cells: Cell[], costs: number[], area: number, room: number, portrait: boolean) {
  const rows: Group[] = [];
  const n = cells.length;
  const add = (part: Cell[], x: number, y: number, w: number, h: number, dark: boolean,
    accent = false, shear = 0, cap = 456) => {
    const size = Math.min(cap, w / (ems(part) + 0.26), h * 0.82);
    const r = group(part, size, x, y);
    r.panel = { width: w, height: h, dark, shear, accent };
    rows.push(r);
    return r;
  };
  const linesFor = (part: Cell[], goal: number, max: number) =>
    Math.min(part.length, max, Math.max(1, Math.ceil(ems(part) / goal)));
  const gutter = Math.min(room, area) * 0.038;

  if (shape === 30 || shape === 34) {
    const fold = shape === 34;
    const count = fold ? (n < 4 ? Math.min(2, n) : n < 7 ? 2 : n < 13 ? 4 : 6) :
      n < 4 ? Math.min(2, n) : n < 8 ? 3 : n < 13 ? 4 : 5;
    const widths = fold ? 1 : count === 3 ? [1.02, 0.68, 1.3] :
      count === 4 ? [1.24, 0.76, 0.76, 1.24] : count === 5 ? [1.12, 0.68, 0.68, 1.12, 1.4] : [1.21, 0.79];
    const parts = wrap(cells, count, costs, widths);
    const bands = Math.ceil(count / 2);
    const space = fold ? gutter * 0.18 : gutter;
    const slope = fold && count > 1 ? Math.min(0.215, room * 0.54 / area) : 0;
    const depth = slope * area * 0.5;
    const h = (room - depth - space * (bands - 1)) / bands;
    for (let i = 0; i < count; i += 2) {
      const y = (i / 2 - (bands - 1) / 2) * (h + space);
      if (i + 1 === count) {
        add(parts[i], 0, y, area, h, fold, true);
      } else {
        const ratio = ems(parts[i]) / (ems(parts[i]) + ems(parts[i + 1]));
        const share = fold ? 0.5 : Math.min(0.68, Math.max(0.32, 0.5 * ratio + (i % 4 ? 0.18 : 0.32)));
        const left = (area - space) * share, right = area - space - left;
        add(parts[i], (left - area) / 2, y, left, h, fold || !i, false, slope);
        add(parts[i + 1], (area - right) / 2, y, right, h, !fold && !!i, false, -slope);
      }
    }
  } else if (shape === 31) {
    // A held vowel gets the lead. On untimed lines resolve ties toward the
    // centre, and never promote punctuation over an actual word.
    let hero = 0, best = -Infinity;
    cells.forEach((c, i) => {
      const score = (/^[\p{P}\p{Z}]+$/u.test(c.text) ? -1e6 : c.end - c.at) - Math.abs(i - (n - 1) / 2) * 15;
      if (score > best) { best = score; hero = i; }
    });
    let from = hero, to = hero + 1;
    if (from && costs[from] >= 1 && cells[from - 1].width < 1.4) from--;
    else if (to < n && costs[to] >= 1 && cells[to].width < 1.4) to++;
    while (to < n && closing.test(cells[to].text)) to++;
    const take = [cells.slice(0, from), cells.slice(from, to), cells.slice(to)].filter(part => part.length);
    const stack = portrait || cells[hero].width > 3.4;
    const span = (stack ? room : area) - gutter * (take.length - 1);
    let cursor = -(stack ? room : area) * 0.5;
    const share = take.length === 1 ? 1 : take.length === 2 ? 0.53 : 0.43;
    for (const part of take) {
      const accent = part.includes(cells[hero]);
      const extent = span * (accent ? share : (1 - share) / (take.length - 1));
      const w = stack ? area : extent, h = stack ? extent : room;
      const parts = wrap(part, accent ? 1 : linesFor(part, stack ? 5 : 2.75, stack ? 2 : 3), costs);
      const band = h / parts.length;
      parts.forEach((p, j) => {
        const x = stack ? 0 : cursor + extent / 2;
        const y = (stack ? cursor + extent / 2 : 0) + (j - (parts.length - 1) / 2) * band;
        const r = add(p, x, y, w, band * 0.94, !accent, accent, 0, accent ? 470 : Math.min(220, room * 0.31));
        if (!accent) r.panel!.height = r.size * 1.2;
      });
      cursor += extent + gutter;
    }
  } else if (shape === 33 && n >= 3) {
    const spine = cells.every(c => c.width < 1.4) && n >= 7;
    const parts = wrap(cells, 3, costs, [0.71, 1.58, 0.71]);
    const across = wrap(parts[1], linesFor(parts[1], portrait ? 4.6 : 8.2, 2), costs);
    const arms = (part: Cell[]) => spine && part.length <= 3 ? part.map(c => [c]) : [part];
    const above = arms(parts[0]), below = arms(parts[2]);
    const unit = (room - gutter * 2) / (above.length + below.length + across.length * 1.68);
    let y = -room / 2;
    for (const band of [above, across, below]) {
      const middle = band === across;
      const h = unit * (middle ? 1.68 : 1);
      for (const part of band) {
        const w = middle ? area : Math.min(area * 0.65, Math.max(h * 1.3, ems(part) * h * 0.93 + gutter));
        add(part, 0, y + h * 0.5, w, h, !middle, middle);
        y += h;
      }
      y += gutter;
    }
  } else if (shape === 39 && n > 1) {
    // Give the cadence a large final line. Stop at a word boundary whenever
    // possible and keep any closing punctuation on the same line.
    let cut = n - 1;
    while (cut > 1 && (costs[cut] > 0 || ems(cells.slice(cut)) < 1.4) && ems(cells.slice(cut - 1)) < 5.6) cut--;
    const prefix = cells.slice(0, cut), tail = cells.slice(cut);
    const head = wrap(prefix, linesFor(prefix, portrait ? 4.6 : 8.3, 3), costs);
    const h = room * (head.length === 1 ? 0.28 : 0.39);
    head.forEach((part, j) => {
      const w = Math.min(area, (ems(part) + 0.5) * h / head.length);
      add(part, (w - area) / 2, -room / 2 + h * (j + 0.5) / head.length, w, h / head.length, true);
    });
    const last = add(tail, 0, h / 2 + gutter / 2, area, room - h - gutter, true, true);
    last.panel!.width = Math.min(area, last.width + last.size * 0.3);
    last.x = (area - last.panel!.width) / 2;
  } else if (shape === 40) {
    // Billboard stairs: a left-aligned spine of bars widening downward.
    const count = Math.min(n, n <= 3 ? Math.max(1, n) : n <= 6 ? 3 : n <= 10 ? 4 : 5);
    const parts = wrap(cells, count, costs);
    const h = (room - gutter * (count - 1)) / count;
    parts.forEach((part, i) => {
      const t = count === 1 ? 1 : i / (count - 1);
      const w = area * (count === 1 ? 0.96 : 0.56 + 0.42 * t);
      add(part, (w - area) / 2, (i - (count - 1) / 2) * (h + gutter), w, h,
        i % 2 === 0, i === count - 1, 0, 430);
    });
  } else if (shape === 41) {
    // Ticket strips: centered text body with an alternating perforated stub.
    const count = Math.min(n, n <= 3 ? Math.max(1, n) : n <= 6 ? 3 : n <= 10 ? 4 : 5);
    const parts = wrap(cells, count, costs);
    const h = (room - gutter * (count - 1)) / count;
    const w = area * 0.78;
    parts.forEach((part, i) => {
      add(part, 0, (i - (count - 1) / 2) * (h + gutter), w, h, i % 2 === 0, false, 0, 420);
    });
  } else if (shape === 42) {
    // Prism facets: diamond-profile slats with alternating shear.
    const count = n <= 2 ? 1 : Math.min(n, n <= 5 ? 3 : n <= 9 ? 4 : 5);
    const widths = count === 3 ? [0.62, 1, 0.68] :
      count === 4 ? [0.56, 0.88, 1, 0.68] :
        count === 5 ? [0.48, 0.74, 1, 0.78, 0.56] : [0.92];
    const parts = wrap(cells, count, costs, widths);
    const h = (room - gutter * (count - 1)) / count;
    const tilt = count > 1 ? Math.min(0.14, room * 0.23 / area) : 0;
    parts.forEach((part, i) => {
      add(part, 0, (i - (count - 1) / 2) * (h + gutter), area * widths[i], h, i % 2 === 0,
        i === Math.floor(count / 2), (i % 2 ? 1 : -1) * tilt, 440);
    });
  } else if (shape === 43) {
    // Honeycomb bevels: staggered elongated hex cards.
    const count = Math.min(n, portrait
      ? (n <= 2 ? n : n <= 6 ? 3 : 4)
      : (n <= 2 ? n : n <= 5 ? 3 : n <= 8 ? 4 : 5));
    const parts = wrap(cells, count, costs);
    const h = (room - gutter * (count - 1)) / count;
    parts.forEach((part, i) => {
      const w = area * (count === 1 ? 0.88 : 0.82 + 0.06 * (i % 2));
      const r = add(part, (i % 2 ? 1 : -1) * area * (count === 1 ? 0.015 : 0.042),
        (i - (count - 1) / 2) * (h + gutter), w * 0.86, h, i % 2 === 0, false, 0, 430);
      r.panel!.width = w;
    });
  } else if (shape === 44) {
    // Corner-flag plaques: alternating folded corners and pennant tabs.
    const count = Math.min(n, n <= 3 ? Math.max(1, n) : n <= 6 ? 3 : n <= 9 ? 4 : 5);
    const parts = wrap(cells, count, costs);
    const h = (room - gutter * (count - 1)) / count;
    const w = area * 0.76;
    parts.forEach((part, i) => {
      add(part, 0, (i - (count - 1) / 2) * (h + gutter), w, h, i % 2 === 0, false, 0, 430);
    });
  } else if (shape === 45) {
    // Running-bond bricks: staggered rows with notched corners.
    const count = Math.min(n, n <= 3 ? Math.max(1, n) : n <= 6 ? 3 : n <= 10 ? 4 : 5);
    const parts = wrap(cells, count, costs);
    const h = (room - gutter * (count - 1)) / count;
    const w = area * 0.84;
    parts.forEach((part, i) => {
      add(part, (i % 2 ? 1 : -1) * area * 0.052,
        (i - (count - 1) / 2) * (h + gutter), w, h, i % 2 === 0, false, 0, 420);
    });
  } else if (shape === 46) {
    // Twin-direction arrow banners.
    const count = Math.min(n, n <= 3 ? Math.max(1, n) : n <= 6 ? 3 : n <= 9 ? 4 : 5);
    const parts = wrap(cells, count, costs);
    const h = (room - gutter * (count - 1)) / count;
    const w = area * 0.78;
    parts.forEach((part, i) => {
      add(part, 0, (i - (count - 1) / 2) * (h + gutter), w, h, i % 2 === 0, false, 0, 420);
    });
  } else if (shape === 47) {
    // Editorial card grid: two columns in landscape, one stack in portrait.
    const cols = portrait || n === 1 ? 1 : 2;
    const rows = cols === 1
      ? Math.min(n, n <= 2 ? n : n <= 5 ? 3 : n <= 8 ? 4 : 5)
      : Math.min(4, Math.max(1, Math.floor(n / 2)));
    const parts = wrap(cells, rows * cols, costs);
    const gap = gutter * 1.35;
    const cw = (area - gap * (cols - 1)) / cols;
    const rh = (room - gutter * (rows - 1)) / rows;
    for (let row = 0; row < rows; row++) {
      const y = (row - (rows - 1) / 2) * (rh + gutter);
      for (let col = 0; col < cols; col++) {
        const r = add(parts[row * cols + col], (col - (cols - 1) / 2) * (cw + gap), y, cw, rh,
          (row + col) % 2 === 0, false, 0, 430);
        r.panel!.columns = cols;
      }
    }
  } else {
    const target = portrait ? 4.4 : 8;
    const minimum = n <= 2 ? 1 : n <= 5 ? 2 : 3;
    const count = Math.max(minimum, linesFor(cells, target, 5));
    const bias = shape === 35 ? Array.from({ length: count }, (_, i) =>
      1.47 - 0.94 * i / Math.max(1, count - 1)) : 1;
    const parts = wrap(cells, count, costs, bias);
    const h = (room - (count - 1) * gutter) / count;
    parts.forEach((part, i) => {
      const side = i % 2 ? 1 : -1, u = i / Math.max(1, count - 1);
      const y = (i - (count - 1) / 2) * (h + gutter);
      const shrink = shape === 35 ? 0.55 * u : shape === 38 ? 0.18 : shape === 32 ? 0.12 : 0;
      const w = area * (1 - shrink);
      const x = shape === 35 || count === 1 ? 0 : side * (area - w) / 2;
      add(part, x, y, w, h, i % 2 === 0, shape === 39);
    });
  }
  return rows;
}

export function compose(
  g: CanvasRenderingContext2D,
  line: Poster,
  width: number,
  height: number,
  o: KineticSettings,
): Layout {
  const text = line.beats.map((b) => b.text).join('');
  const font = lyricFontStack(fallback, text, 'kinetic');
  const shape = o.layout ? o.layout - 1 : line.design;
  const count = line.beats.length;
  const tile = isTile(shape);
  const pad = shape === 17 || shape === 37 ? 0.39 : tile ? 0.32 : [1, 7, 15, 19].includes(shape) ? 0.145 : 0.092;
  const first = Math.min(...line.entrances);
  const last = Math.max(...line.entrances);
  const roomForEntry = line.end - first - Math.min(370, (line.end - line.start) * 0.29);
  const spread = Math.min(o.spread * 0.01, roomForEntry / Math.max(1, last - first));
  g.font = '900 160px ' + font;
  const base = g.measureText('Hx');
  const latinY = (base.actualBoundingBoxAscent - base.actualBoundingBoxDescent) / 320;
  const cells: Cell[] = line.beats.map((b, index) => {
    const m = g.measureText(b.text);
    const alpha = /^[\p{Script=Latin}\p{N}]/u.test(b.text);
    const punct = closing.test(b.text) || opening.test(b.text);
    return {
      ...b,
      index,
      enter: Math.min(
        line.timed ? Math.max(b.at - 120, line.entrances[index]) : Infinity,
        first + (line.entrances[index] - first) * spread,
      ),
      width: Math.max(0.36, (punct ? m.actualBoundingBoxLeft + m.actualBoundingBoxRight : m.width) / 160) + pad,
      dx: (m.actualBoundingBoxLeft - m.actualBoundingBoxRight) / 320,
      dy: alpha || /^[,.，。、]/u.test(b.text) ? latinY : (m.actualBoundingBoxAscent - m.actualBoundingBoxDescent) / 320,
      x: 0, y: 0, tilt: 0, size: 0,
    };
  });

  const costs = breakCosts(cells, text);
  const total = ems(cells);
  const portrait = width < height;
  const vertical = shape === 9 && count > 1 && cells.every((c) => c.width < 1.4);
  const area = Math.min(width * (portrait ? 0.78 : 0.742), 1940);
  // Reserve the lower lane for the player's shared translation bar.
  const room = Math.min(height * (line.subtitle ? 0.525 : 0.616), 1110);
  const groups: Group[] = [];
  let slope = designs[shape].slope;
  let split = false;
  if (shape >= 40) {
    groups.push(...editorialRows(shape, cells, costs, area, room, portrait, o.spacing * 0.01));
    split = shape === 40 || shape === 42;
  } else if (shape >= 30 && !tile) {
    groups.push(...panelRows(shape, cells, costs, area, room, portrait));
    split = shape === 30 || shape === 31 || shape === 34;
  } else if (vertical) {
    const columns = Math.ceil(count / (portrait ? 5 : 3));
    const parts = wrap(cells, columns, costs);
    const rows = Math.max(...parts.map((col) => col.length));
    const size = Math.min(358, area / (columns * 1.36), room / (rows * 1.16));
    parts.forEach((col, i) => {
      const x = ((columns - 1) * 0.5 - i) * 1.36 * size;
      col.forEach((cell, j) => groups.push(group([cell], size, x, (j - (col.length - 1) / 2) * 1.16 * size)));
    });
  } else if (shape === 29 && count >= 4 && cells.every(c => c.width < 1.4)) {
    // One short vertical closing phrase interlocks with the horizontal rows.
    const tail = Math.min(4, Math.max(2, Math.round(count * 0.3)));
    let cut = count - tail;
    if (cut > 2 && tail < 4 && costs[cut - 1] < costs[cut]) cut--;
    else if (tail > 2 && costs[cut + 1] < costs[cut]) cut++;
    const column = cells.slice(cut);
    const rows = wrap(cells.slice(0, cut), Math.min(cut, 5, Math.max(2, Math.ceil(cut / (portrait ? 3 : 5)))), costs);
    const colSize = Math.min(area * 0.24, room / (1.25 * column.length));
    const gutter = colSize * 0.46;
    const size = Math.min(room / (1.36 * rows.length),
      (area - colSize - gutter) / Math.max(...rows.map(ems)));
    const full = Math.max(...rows.map(ems)) * size + colSize + gutter;
    const seam = full / 2 - colSize - gutter;
    rows.forEach((row, i) => groups.push(group(row, size, seam - ems(row) * size / 2,
      (i - (rows.length - 1) / 2) * size * 1.36)));
    column.forEach((c, i) => groups.push(group([c], colSize, (full - colSize) / 2,
      (i - (column.length - 1) / 2) * colSize * 1.25)));
    split = true;
  } else if ((shape === 5 || shape === 24) && count >= 4 && !portrait) {
    const hero = shape === 24;
    const [phrase, rest] = wrap(cells, 2, costs, hero ? Math.min(0.57, 3.6 / count) : 0.64);
    const rows = wrap(rest, hero && rest.length >= 8 ? 3 :
      rest.length >= 4 || (rest.length >= 2 && ems(rest) > 4.5) ? 2 : 1, costs);
    const leftSize = Math.min(room * (hero ? 0.78 : 0.83), (area * (hero ? 0.38 : 0.445)) / ems(phrase));
    const rightSize = Math.min((area * (hero ? 0.52 : 0.47)) / Math.max(...rows.map(ems)),
      room / ((hero ? 1.38 : 1.27) * rows.length));
    const left = leftSize * ems(phrase);
    const right = Math.max(...rows.map(ems)) * rightSize;
    const gap = area * (hero ? 0.10 : 0.085);
    groups.push(group(phrase, leftSize, -(right + gap) / 2));
    rows.forEach((row, i) => groups.push(group(row, rightSize,
      (left + gap - right + ems(row) * rightSize) / 2, (i - (rows.length - 1) / 2) * rightSize * (hero ? 1.38 : 1.27))));
    split = true;
  } else {
    const measure = Math.max(4, Math.min(10.4, width / height * 5.35));
    const preferred = [10, 25, 26].includes(shape) && count >= 6 ? 3 :
      [0, 3, 5, 9, 10, 11, 16, 18, 21, 22, 23, 24, 26, 28, 29].includes(shape) && count >= 4 ? 2 : 1;
    const n = Math.min(count, 6, Math.max(preferred, Math.ceil(total / measure)));
    const bias = shape === 25 && n >= 3 ? Array.from({ length: n }, (_, i) =>
      i === 0 || i === n - 1 ? 0.75 : 1 + 0.5 / (n - 2)) :
      shape === 28 ? 1.28 : shape === 24 ? 0.72 : shape === 0 ? 1.13 : shape === 11 ? 0.87 : shape === 18 ? 1.22 : 1;
    const rows = wrap(cells, n, costs, bias);
    const leading = shape === 36 ? 1.96 : shape === 37 ? 1.77 : shape === 17 ? 1.64 : shape === 23 ? 1.365 : tile ? 1.415 : shape === 11 ? 1.51 :
      shape === 27 ? 1.54 : shape >= 22 ? 1.39 :
      [1, 3, 7, 14, 15, 16, 19, 21].includes(shape) ? 1.415 : 1.245;
    const heights = rows.map((row, i) => {
      const header = (shape === 0 || shape === 18) && i === 0 && n > 1;
      const fraction = shape === 25 ? (n > 2 && (i === 0 || i === n - 1) ? 0.52 : 0.86) :
        shape === 26 ? 0.66 : shape === 22 ? 0.74 : shape === 28 ? 0.89 :
        header ? 0.71 : shape === 10 ? 0.7 : shape === 11 ? 0.9 :
        [3, 14, 16, 18, 20, 21].includes(shape) ? 0.84 : 1;
      const cap = n > 1 ? 360 : tile ? 368 : 454;
      return Math.min(cap, (area * fraction) / ems(row));
    });
    const median = [...heights].sort((a, b) => a - b)[Math.floor((n - 1) / 2)];
    for (let i = 0; i < n; i++) {
      heights[i] = Math.min(heights[i], median * (shape === 0 ? 1.62 : 1.17));
    }
    if ((shape === 0 || shape === 18 || shape === 28) && n > 1)
      heights[0] = Math.min(heights[0], heights[1] * (shape === 28 ? 0.56 : shape === 18 ? 0.61 : 0.72));
    if (shape === 23) heights.fill(Math.min(...heights));
    if (shape === 25 && n >= 3) {
      heights[0] = Math.min(heights[0], heights[1] * 0.79);
      heights[n - 1] = Math.min(heights[n - 1], heights[n - 2] * 0.79);
    }
    const sum = heights.reduce((s, h) => s + h * leading, 0);
    const fit = Math.min(1, room / sum);
    let y = -sum * fit * 0.5;
    const block = Math.max(...rows.map((row, i) => ems(row) * heights[i] * fit));
    rows.forEach((row, i) => {
      const size = heights[i] * fit;
      const w = ems(row) * size;
      let x = 0;
      if (n > 1) {
        if (shape === 22) x = (i % 2 ? 1 : -1) * Math.min((area - w) * 0.5, size * 1.07);
        else if (shape === 26) x = (Math.min(area, block + size * 2.48) - w) * (i / (n - 1) - 0.5);
        else if (shape === 28) x = (w - block) / 2 + size * 0.085;
        else if (shape === 29) x = (block - w) / 2;
        else if (shape === 10) x = (Math.min(area, block + size * 1.88) - w) * (i / (n - 1) - 0.5);
        else if (shape === 16 || shape === 21)
          x = (i % 2 ? 1 : -1) * Math.min((area - w) * 0.5, size * (shape === 16 ? 1.14 : 0.86));
        else if (shape === 0 || shape === 5 || shape === 6) x = (w - block) / 2;
        else if (shape === 3 || shape === 11 || shape === 13)
          x = (i % 2 ? 1 : -1) * (Math.min(area, block + size * 0.72) - w) / 2;
      }
      groups.push(group(row, size, x, y + size * leading * 0.5));
      y += size * leading;
    });
  }

  let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity;
  const scale = o.size / 100;
  slope *= o.slant * 0.01 * (portrait || groups.length > 2 ? 0.58 : 1);
  for (const r of groups) {
    r.size *= scale;
    r.width *= scale;
    r.x *= scale;
    r.y = r.y * scale * o.leading * 0.01 - (line.subtitle ? 51 : 0);
    if (r.panel) {
      r.panel.height *= scale;
      r.panel.width *= scale;
      r.panel.shear *= o.slant * 0.01;
    }
    if (r.custom) {
      let minX = Infinity, maxX = -Infinity;
      for (const c of r.cells) {
        c.x *= scale;
        c.y *= scale;
        c.size *= scale;
        const cos = Math.abs(Math.cos(c.tilt)), sin = Math.abs(Math.sin(c.tilt));
        const hw = c.width * c.size * 0.5, hh = c.size * 0.57;
        const ex = cos * hw + sin * hh, ey = sin * hw + cos * hh;
        minX = Math.min(minX, c.x - ex);
        maxX = Math.max(maxX, c.x + ex);
        top = Math.min(top, r.y + c.y - ey);
        bottom = Math.max(bottom, r.y + c.y + ey);
      }
      r.width = Math.max(r.width, maxX - minX);
      left = Math.min(left, r.x + minX);
      right = Math.max(right, r.x + maxX);
      continue;
    }
    let cursor = -r.width / 2;
    let min = Infinity, max = -Infinity;
    for (const [j, c] of r.cells.entries()) {
      if (j) cursor += gap(c) * r.size;
      const advance = r.size * c.width;
      c.x = (cursor + advance / 2) * o.spacing * 0.01;
      cursor += advance;
      c.size = r.size;
      const u = (2 * cursor - advance) / r.width;
      if (r.panel?.shear) {
        c.y = c.x * r.panel.shear;
        c.tilt = Math.atan(r.panel.shear);
      } else if (shape === 36 && r.cells.length > 1) {
        c.y = (j % 2 ? 1 : -1) * r.size * 0.237;
      } else if (shape === 37) {
        const k = c.index % 5;
        c.y = [-0.054, 0.091, -0.08, 0.071, 0][k] * r.size;
        c.tilt = [-0.11, 0.064, -0.037, 0.095, -0.065][k] / Math.max(1, c.width * 0.58);
        c.size *= [1.04, 0.93, 1, 0.96, 1.025][k];
      } else if (shape === 27 && r.cells.length > 1) {
        const rise = Math.min(r.size * (groups.length === 1 ? 0.68 : 0.27), r.width * 0.135);
        c.y = (Math.abs(u) - 0.46) * rise;
        c.tilt = Math.abs(u) < 0.03 ? 0 : Math.sign(u) * Math.atan(2 * rise / r.width);
      } else if (shape === 15 || shape === 17) {
        const lift = Math.min(r.size * (shape === 17 ? 0.56 : 0.81), 156) * (groups.length === 1 ? 1 : 0.34);
        c.y = (u * u - 0.24) * lift + (shape === 15 && groups.length === 1 ? 0.12 * r.size : 0);
        c.tilt = Math.atan((shape === 17 ? 3.5 : 2.25) * u * lift / r.width);
      } else if (shape === 19) {
        const step = Math.max(1, Math.ceil(r.cells.length / 3));
        const jGroup = Math.min(2, Math.floor(j / step));
        const offset = groups.length === 1 ? 0.26 : 0.078;
        c.y = r.cells.length > 1 ? (jGroup % 2 ? 1 : -1) * r.size * offset : 0;
        c.tilt = (jGroup % 2 ? -1 : 1) * 0.062;
      } else if (shape === 1 && r.cells.length > 2) {
        const lift = Math.min(139, r.size * (groups.length === 1 ? 0.65 : 0.21));
        c.y = (u * u - 0.32) * lift;
        c.tilt = Math.atan((3.55 * u * lift) / r.width);
      } else if (shape === 7) {
        const lift = r.size * (groups.length === 1 ? 0.295 : 0.12);
        c.y = Math.sin(u * Math.PI) * lift;
        c.tilt = Math.atan(1.72 * Math.PI * Math.cos(u * Math.PI) * lift / r.width);
      } else if (shape === 2 && groups.length === 1) {
        c.y = -Math.round(u * 1.45) * r.size * 0.16;
      } else if (shape === 13 && groups.length === 1) {
        c.y = (j % 2 ? 1 : -1) * r.size * 0.085;
      } else if (shape === 43 && r.motif?.kind === 'iso') {
        c.y = c.x * Math.tan(r.motif.angle);
        c.tilt = r.motif.angle;
      }
      const half = c.size * (tile ? 0.66 : 0.55);
      const cos = Math.abs(Math.cos(c.tilt)), sin = Math.abs(Math.sin(c.tilt));
      const vertical = sin * advance * 0.5 + cos * half;
      min = Math.min(min, c.x - advance / 2);
      max = Math.max(max, c.x + advance / 2);
      top = Math.min(top, r.y + c.y - vertical);
      bottom = Math.max(bottom, r.y + c.y + vertical);
    }
    if (r.panel) r.panel.width += max - min - r.width;
    r.width = max - min;
    const center = (min + max) / 2;
    for (const c of r.cells) c.x -= center;
    r.x += center;
    if (r.panel) {
      r.y += center * r.panel.shear;
      for (const c of r.cells) c.y -= center * r.panel.shear;
      const half = (r.panel.height + Math.abs(r.panel.shear) * r.panel.width) / 2;
      top = Math.min(top, r.y - half);
      bottom = Math.max(bottom, r.y + half);
    }
    const blockWidth = r.panel?.width ?? r.width;
    left = Math.min(left, r.x - blockWidth / 2);
    right = Math.max(right, r.x + blockWidth / 2);
  }

  const start = groups[0], end = groups[groups.length - 1];
  const dx = end.x + end.cells[end.cells.length - 1].x - start.x - start.cells[0].x;
  const dy = end.y - start.y;
  const [head, second] = start.cells;
  const anchorX = start.x + (second && head.width < 1.5 ? (head.x + second.x) / 2 : head.x);
  const anchorY = start.y + head.y;
  const tail = end.cells[end.cells.length - 1], penultimate = end.cells.at(-2);
  const tailX = end.x + (penultimate && tail.width < 1.5 ? (penultimate.x + tail.x) / 2 : tail.x);
  const tailY = end.y + tail.y;
  const reading = {
    x: vertical ? (start.x === end.x ? 0 : -0.65) : 0.32 + 0.68 * Math.tanh(dx / (area * 0.51)),
    y: vertical ? 1 : Math.tanh(dy / (room * 0.48)) + Math.sin(slope),
    push: [0, 1, 4, 6, 9, 11, 13, 14, 17, 18, 21, 22, 24, 27, 29, 31, 32, 34, 36, 39, 40, 42, 44, 46, 47].includes(shape) ? 1 : -1,
    startX: (anchorX * Math.cos(slope) - anchorY * Math.sin(slope)) / width,
    startY: (anchorX * Math.sin(slope) + anchorY * Math.cos(slope)) / height,
    endX: (tailX * Math.cos(slope) - tailY * Math.sin(slope)) / width,
    endY: (tailX * Math.sin(slope) + tailY * Math.cos(slope)) / height,
  };
  return { font, shape, groups, slope, top, bottom, left, right, vertical, split, reading };
}
