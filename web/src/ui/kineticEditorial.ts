import type { Cell, Group, Layout, RowMotif } from './kineticLayout';
import { ink, paper, poly, rect } from './kineticGeometry';

type Context = CanvasRenderingContext2D;

const gapEm = (cell: Cell) => (cell.space ? 0.22 : 0);
const measure = (cells: Cell[]) => cells.reduce((sum, cell, i) => sum + cell.width + (i ? gapEm(cell) : 0), 0);
const enterOf = (cells: Cell[]) => Math.min(...cells.map((cell) => cell.enter));

// Editorial layouts keep the same sentence balancing as the row composer,
// while allowing their own word hierarchy and reading geometry.
function wrapCells(cells: Cell[], rows: number, costs: number[]) {
  const n = cells.length;
  rows = Math.min(n, Math.max(1, rows));
  if (rows <= 1 || n <= 1) return [cells];
  const unit = measure(cells) / rows;
  const best = Array.from({ length: rows + 1 }, () => new Float64Array(n + 1).fill(Infinity));
  const prev = Array.from({ length: rows + 1 }, () => new Int32Array(n + 1));
  best[0][0] = 0;
  for (let row = 1; row <= rows; row++) {
    for (let end = row; end <= n - rows + row; end++) {
      let width = 0;
      for (let i = end - 1; i >= row - 1; i--) {
        width += cells[i].width + (i + 1 < end ? gapEm(cells[i + 1]) : 0);
        if (width > unit * 2.7 && i < end - 1 && best[row][end] < Infinity) break;
        if (!Number.isFinite(best[row - 1][i])) continue;
        const orphan = i === end - 1 && width < 1.5 && n >= 2 * rows ? 2.8 : 0;
        const value = best[row - 1][i] + ((width - unit) / Math.max(1, unit * 0.36)) ** 2
          + (costs[cells[i].index] ?? 0) + orphan;
        if (value < best[row][end]) {
          best[row][end] = value;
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

function makeGroup(
  cells: Cell[], size: number, x: number, y: number, motif: RowMotif, custom = false,
): Group {
  const width = measure(cells) * size;
  return { cells, width, size, x, y, enter: enterOf(cells), motif, custom };
}

function specimen(cells: Cell[], costs: number[], area: number, room: number, portrait: boolean) {
  const n = cells.length;
  if (!n) return [];
  const unit = measure(cells);
  let cut = 1;
  if (n > 1) {
    let width = 0, best = Infinity;
    const target = unit * (portrait ? 0.39 : 0.43);
    for (let i = 1; i < n; i++) {
      width += cells[i - 1].width + (i > 1 ? gapEm(cells[i - 1]) : 0);
      const score = Math.abs(width - target) + Math.max(0, costs[i] ?? 0) * unit * 0.055;
      if (score < best) { best = score; cut = i; }
    }
  }
  const hero = cells.slice(0, cut), micro = cells.slice(cut);
  const heroWidth = micro.length ? area * (portrait ? 0.84 : 0.66) : area * 0.9;
  const microWidth = micro.length ? area * (portrait ? 0.8 : 0.27) : 0;
  const rows = Math.min(hero.length, portrait || hero.length > 3 ? 2 : 1);
  const heroParts = wrapCells(hero, rows, costs);
  const singleHero = !micro.length && heroParts.length === 1;
  let sizes = heroParts.map((part) => Math.min(455, heroWidth / Math.max(0.5, measure(part)),
    room * (singleHero ? 0.64 : heroParts.length === 1 ? 0.45 : 0.29)));
  let heroHeight = sizes.reduce((sum, size) => sum + size * 0.94, 0) + room * 0.018 * Math.max(0, rows - 1);
  if (heroHeight > room * 0.66) {
    const fit = room * 0.66 / Math.max(1, heroHeight);
    sizes = sizes.map((size) => size * fit);
    heroHeight *= fit;
  }
  const heroCenter = micro.length ? (portrait ? -room * 0.13 : -room * 0.065) : 0;
  let cursor = heroCenter - heroHeight / 2;
  const groups: Group[] = [];
  heroParts.forEach((part, i) => {
    const size = sizes[i], width = measure(part) * size;
    const indent = heroParts.length > 1 && i ? Math.min(area * 0.07, heroWidth * 0.11) : 0;
    const left = -area / 2 + area * 0.012 + indent;
    const x = singleHero ? -area * 0.045
      : Math.max(-area / 2 + width / 2, Math.min(area / 2 - width / 2, left + width / 2));
    groups.push(makeGroup(part, size, x, cursor + size * 0.47,
      { kind: 'specimen', role: 'hero', index: i, total: heroParts.length }));
    cursor += size * 0.94 + room * 0.018;
  });
  if (micro.length) {
    const target = portrait ? 4.1 : 2.15;
    const count = Math.min(micro.length, Math.min(portrait ? 3 : 4,
      Math.max(1, Math.ceil(measure(micro) / target))));
    const parts = wrapCells(micro, count, costs);
    let size = Math.min(166, microWidth / Math.max(0.5, Math.max(...parts.map(measure))),
      (portrait ? room * 0.31 : room * 0.35) / Math.max(1, parts.length * 1.36));
    size = Math.max(22, size);
    const fit = Math.min(1, (portrait ? room * 0.34 : room * 0.4) /
      Math.max(1, (parts.length - 1) * size * 1.3 + size));
    size *= fit;
    const height = (parts.length - 1) * size * 1.3 + size;
    const center = portrait ? room * 0.235 : room * 0.165;
    let y = center - height / 2 + size * 0.47;
    for (const [i, part] of parts.entries()) {
      const width = measure(part) * size;
      const x = portrait ? 0.012 * area : area / 2 - width / 2 - area * 0.012;
      groups.push(makeGroup(part, size, x, y,
        { kind: 'specimen', role: 'micro', index: i, total: parts.length }));
      y += size * 1.3;
    }
  }
  return groups;
}

function rhythmScore(
  cells: Cell[], costs: number[], area: number, room: number, portrait: boolean, spacing: number,
) {
  const n = cells.length;
  if (!n) return [];
  if (n === 1) {
    const cell = cells[0];
    const size = Math.min(room * 0.43, area * 0.86 / Math.max(0.6, cell.width));
    return [makeGroup(cells, size, 0, -room * 0.025,
      { kind: 'score', lane: 0, index: 0, total: 1, base: 0.58, amp: 0 })];
  }
  const lanes = portrait ? (n <= 3 ? 1 : n <= 8 ? 2 : 3) : (n <= 4 ? 1 : n <= 9 ? 2 : 3);
  const parts = wrapCells(cells, lanes, costs);
  const bandHeight = room * 0.82 / parts.length;
  const longest = Math.max(1, ...cells.map((cell) => Math.max(1, cell.end - cell.at)));
  const groups: Group[] = [];
  parts.forEach((part, lane) => {
    const pace = part.map((cell) => 0.78 + 0.34 * Math.sqrt(Math.max(1, cell.end - cell.at) / longest));
    const gapCoef = 0.35 + 0.12 * Math.max(0, spacing);
    const units = part.reduce((sum, cell, i) => sum + cell.width * pace[i], 0)
      + gapCoef * Math.max(0, part.length - 1);
    const base = Math.min(room * (part.length <= 2 ? 0.28 : 0.23), area * 0.86 / Math.max(0.8, units));
    const gap = gapCoef * base;
    const used = part.reduce((sum, cell, i) => sum + cell.width * base * pace[i], 0)
      + gap * Math.max(0, part.length - 1);
    let cursor = -used / 2;
    const laneY = -room * 0.41 + (lane + 0.5) * bandHeight;
    const baseline = laneY + bandHeight * (0.2 + 0.08 * (lane % 2));
    part.forEach((cell, index) => {
      const size = base * pace[index];
      const width = cell.width * size;
      const ratio = Math.sqrt(Math.max(1, cell.end - cell.at) / longest);
      const amp = (part.length === 1 ? 0 : bandHeight * 0.13 * (0.35 + 0.65 * ratio))
        * (index % 2 ? -1 : 1);
      const x = cursor + width / 2;
      const y = laneY + amp;
      cursor += width + gap + (cell.space ? gap * 0.2 : 0);
      groups.push(makeGroup([cell], size, x, y, {
        kind: 'score', lane, index, total: part.length,
        base: (baseline - y) / Math.max(1, size), amp: amp / Math.max(1, size),
      }));
    });
  });
  return groups;
}

function slicedStack(cells: Cell[], costs: number[], area: number, room: number, portrait: boolean) {
  const n = cells.length;
  if (!n) return [];
  let rows = n === 1 ? 1 : portrait ? (n <= 3 ? 2 : n <= 7 ? 3 : 4)
    : (n <= 3 ? 2 : n <= 7 ? 3 : n <= 11 ? 4 : 5);
  rows = Math.min(rows, n);
  const parts = wrapCells(cells, rows, costs);
  const factors = [0.94, 0.66, 0.98, 0.72, 0.9];
  let sizes = parts.map((part, i) => Math.min(438, area * factors[i % factors.length] /
    Math.max(0.6, measure(part))));
  const gap = room * 0.01;
  let total = sizes.reduce((sum, size) => sum + size, 0) + gap * Math.max(0, parts.length - 1);
  const fit = Math.min(1, room * 0.84 / Math.max(1, total));
  sizes = sizes.map((size) => size * fit);
  total = sizes.reduce((sum, size) => sum + size, 0) + gap * Math.max(0, parts.length - 1);
  let y = -total / 2;
  return parts.map((part, i): Group => {
    const size = sizes[i], width = measure(part) * size;
    const side = i % 2 ? 1 : -1;
    const x = parts.length === 1 ? 0 : side * (area - width) / 2;
    const group = makeGroup(part, size, x, y + size * 0.48,
      { kind: 'slice', row: i, total: parts.length, side });
    y += size + gap;
    return group;
  });
}

function isometricBeams(
  cells: Cell[], costs: number[], area: number, room: number, portrait: boolean,
) {
  const n = cells.length;
  if (!n) return [];
  const count = n === 1 ? 1 : n === 2 ? 2 : 3;
  const parts = wrapCells(cells, Math.min(count, n), costs);
  const spread = portrait ? 0.2 : 0.25;
  const angles = parts.map((_, i) => (i % 2 ? 1 : -1) * spread);
  if (portrait || parts.length === 1) {
    const widest = Math.max(...parts.map(measure));
    let size = Math.min(450, area * 0.76 / Math.max(0.6, widest));
    if (parts.length > 1) size = Math.min(size, room * 0.78 / (parts.length * 1.08));
    const step = parts.length > 1 ? room * 0.76 / (parts.length - 0.2) : 0;
    return parts.map((part, i) => {
      const x = parts.length === 1 ? 0 : (i % 2 ? 1 : -1) * area * 0.07;
      const y = (i - (parts.length - 1) / 2) * step;
      return makeGroup(part, size, x, y, {
        kind: 'iso', angle: angles[i], segment: i, total: parts.length, side: i % 2 ? 1 : -1,
      });
    });
  }
  const centers: { x: number; y: number; w: number; angle: number }[] = [];
  let px = 0, py = 0;
  parts.forEach((part, i) => {
    const width = measure(part), angle = angles[i], slope = Math.tan(angle);
    centers.push({ x: px + width / 2, y: py + width * 0.5 * slope, w: width, angle });
    px += width;
    py += width * slope;
  });
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const item of centers) {
    const slope = Math.abs(Math.tan(item.angle));
    const half = item.w / 2;
    minX = Math.min(minX, item.x - half);
    maxX = Math.max(maxX, item.x + half);
    minY = Math.min(minY, item.y - half * slope - 0.58);
    maxY = Math.max(maxY, item.y + half * slope + 0.58);
  }
  const size = Math.min(450, area * 0.86 / Math.max(1, maxX - minX),
    room * 0.68 / Math.max(1, maxY - minY));
  const midX = (minX + maxX) / 2, midY = (minY + maxY) / 2;
  return parts.map((part, i) => {
    const item = centers[i];
    return makeGroup(part, size, (item.x - midX) * size, (item.y - midY) * size, {
      kind: 'iso', angle: item.angle, segment: i, total: parts.length, side: i % 2 ? 1 : -1,
    });
  });
}

function perimeterCorridor(
  cells: Cell[], costs: number[], area: number, room: number, portrait: boolean, spacing: number,
) {
  const n = cells.length;
  if (!n) return [];
  if (n === 1) {
    const cell = cells[0];
    const size = Math.min(455, room * 0.43, area * 0.76 / Math.max(0.6, cell.width));
    return [makeGroup(cells, size, 0, 0,
      { kind: 'perimeter', side: -1, index: 0, total: 1, single: true })];
  }
  const count = Math.min(4, n);
  const order = count === 2 ? [0, 2] : count === 3 ? [0, 1, 2] : [0, 1, 2, 3];
  const parts = wrapCells(cells, count, costs);
  const frameWidth = Math.min(area * 0.84, 1160);
  const frameHeight = Math.min(room * 0.84, portrait ? Math.min(area * 1.02, room * 0.86) : area * 0.58);
  const tracking = 0.08 * Math.max(0, spacing);
  let size = Math.min(room * 0.2, area * 0.13);
  parts.forEach((part, i) => {
    const side = order[i];
    const available = side % 2 === 0
      ? frameWidth * (count === 2 ? 0.82 : 0.72)
      : frameHeight * 0.64;
    const units = part.reduce((sum, cell) => sum + cell.width, 0) + tracking * Math.max(0, part.length - 1);
    size = Math.min(size, available / Math.max(0.6, units));
  });
  size = Math.max(22, size);
  const origins = [[0, -frameHeight / 2], [frameWidth / 2, 0], [0, frameHeight / 2], [-frameWidth / 2, 0]];
  const groups: Group[] = [];
  const usable: Cell[] = [];
  parts.forEach((part, i) => {
    const side = order[i], gap = tracking * size;
    const total = part.reduce((sum, cell) => sum + cell.width * size, 0) + gap * Math.max(0, part.length - 1);
    let cursor = -total / 2;
    for (const cell of part) {
      usable.push(cell);
      const width = cell.width * size;
      const along = cursor + width / 2;
      cursor += width + gap;
      cell.size = size;
      if (side === 0) { cell.x = along; cell.y = 0; cell.tilt = 0; }
      else if (side === 1) { cell.x = 0; cell.y = along; cell.tilt = Math.PI / 2; }
      else if (side === 2) { cell.x = -along; cell.y = 0; cell.tilt = Math.PI; }
      else { cell.x = 0; cell.y = -along; cell.tilt = -Math.PI / 2; }
    }
    const [x, y] = origins[side];
    groups.push({
      cells: part, width: total, size, x, y, enter: enterOf(part),
      motif: { kind: 'perimeter', side, index: i, total: count, single: false }, custom: true,
    });
  });
  return groups;
}

const landscapeGrid: Record<number, number[][]> = {
  1: [[0, 0, 12, 6]],
  2: [[0, 0, 7, 6], [7, 0, 5, 6]],
  3: [[0, 0, 7, 3], [7, 0, 5, 3], [0, 3, 12, 3]],
  4: [[0, 0, 7, 3], [7, 0, 5, 3], [0, 3, 5, 3], [5, 3, 7, 3]],
  5: [[0, 0, 5, 3], [5, 0, 7, 3], [0, 3, 4, 3], [4, 3, 4, 3], [8, 3, 4, 3]],
};
const portraitGrid: Record<number, number[][]> = {
  1: [[0, 0, 6, 10]],
  2: [[0, 0, 6, 4], [0, 4, 6, 6]],
  3: [[0, 0, 6, 3], [0, 3, 3, 4], [3, 3, 3, 4]],
  4: [[0, 0, 6, 3], [0, 3, 3, 3], [3, 3, 3, 3], [0, 6, 6, 4]],
  5: [[0, 0, 6, 2], [0, 2, 3, 3], [3, 2, 3, 3], [0, 5, 6, 2], [0, 7, 6, 3]],
};

function modularFields(cells: Cell[], costs: number[], area: number, room: number, portrait: boolean) {
  const n = cells.length;
  if (!n) return [];
  const target = n === 1 ? 1 : n === 2 ? 2 : n <= 4 ? 3 : n <= 6 ? 4 : 5;
  const parts = wrapCells(cells, Math.min(n, target), costs);
  const cols = portrait ? 6 : 12, rows = portrait ? 10 : 6;
  const table = (portrait ? portraitGrid : landscapeGrid)[parts.length] ?? landscapeGrid[1];
  const fieldHeight = room * 0.84;
  const groups: Group[] = [];
  parts.forEach((part, i) => {
    const [col, row, spanX, spanY] = table[i % table.length];
    const x0 = -area / 2 + col / cols * area;
    const y0 = -fieldHeight / 2 + row / rows * fieldHeight;
    const cellWidth = spanX / cols * area, cellHeight = spanY / rows * fieldHeight;
    const padX = Math.min(cellWidth * 0.075, area * 0.024);
    const padY = Math.min(cellHeight * 0.12, room * 0.03);
    const size = Math.min(430, (cellWidth - padX * 2) / Math.max(0.6, measure(part)),
      (cellHeight - padY * 2) * 0.68);
    const width = measure(part) * size;
    const side = parts.length === 1 ? 0 : (i % 2 ? 1 : -1);
    const tx = parts.length === 1 ? 0 : side < 0 ? x0 + padX + width / 2 : x0 + cellWidth - padX - width / 2;
    const ty = parts.length === 1 ? 0 : y0 + cellHeight / 2 + (i % 2 ? -cellHeight * 0.025 : cellHeight * 0.025);
    const accent = parts.length > 1 && (i === 1 || (parts.length >= 5 && i === 3));
    groups.push(makeGroup(part, size, tx, ty, {
      kind: 'grid', col, row, cols, rows, index: i, accent, side,
      fieldW: cellWidth / Math.max(1, size), fieldH: cellHeight / Math.max(1, size),
      fieldDx: (x0 + cellWidth / 2 - tx) / Math.max(1, size),
      fieldDy: (y0 + cellHeight / 2 - ty) / Math.max(1, size),
    }));
  });
  return groups;
}

function extrudedTotem(cells: Cell[], costs: number[], area: number, room: number, portrait: boolean) {
  const n = cells.length;
  if (!n) return [];
  if (n === 1) {
    const cell = cells[0];
    const size = Math.min(455, room * 0.43, area * 0.76 / Math.max(0.6, cell.width));
    return [makeGroup(cells, size, 0, -room * 0.015,
      { kind: 'extrude', index: 0, total: 1, side: 1 })];
  }
  const rows = portrait ? Math.min(n, n <= 3 ? n : 3) : Math.min(n, n <= 3 ? n : n <= 6 ? 3 : n <= 10 ? 4 : 5);
  const parts = wrapCells(cells, rows, costs);
  const factors = [0.7, 0.9, 1.12, 0.95, 0.78];
  let sizes = parts.map((part, i) => Math.min(438, area * factors[i % factors.length] /
    Math.max(0.6, measure(part))));
  const gap = room * 0.012;
  let total = sizes.reduce((sum, size) => sum + size, 0) + gap * Math.max(0, parts.length - 1);
  const fit = Math.min(1, room * 0.84 / Math.max(1, total));
  sizes = sizes.map((size) => size * fit);
  total = sizes.reduce((sum, size) => sum + size, 0) + gap * Math.max(0, parts.length - 1);
  let y = -total / 2;
  return parts.map((part, i) => {
    const size = sizes[i];
    const group = makeGroup(part, size, 0, y + size * 0.48,
      { kind: 'extrude', index: i, total: parts.length, side: i % 2 ? 1 : -1 });
    y += size + gap;
    return group;
  });
}

function justifiedWall(cells: Cell[], costs: number[], area: number, room: number, portrait: boolean, spacing: number) {
  const n = cells.length;
  if (!n) return [];
  const rows = n === 1 ? 1 : portrait ? (n <= 3 ? 2 : n <= 7 ? 3 : 4)
    : (n <= 4 ? 2 : n <= 8 ? 3 : n <= 12 ? 4 : 5);
  const parts = wrapCells(cells, Math.min(n, rows), costs);
  const scale = Math.max(0.55, Math.min(1.1, spacing));
  const targetWidth = area * 0.95 * scale;
  const widest = Math.max(...parts.map(measure));
  let size = Math.min(440, room * 0.82 / ((parts.length - 1) * 0.93 + 1), targetWidth / Math.max(0.6, widest));
  if (parts.length === 1) size = Math.min(size, room * 0.43);
  size = Math.max(20, size);
  const step = size * 0.93;
  const top = -(parts.length - 1) * step / 2;
  return parts.map((part, i): Group => {
    const rawWidth = part.reduce((sum, cell) => sum + cell.width * size, 0);
    const width = part.length === 1 ? rawWidth : Math.max(rawWidth, targetWidth);
    const extra = part.length > 1 ? (width - rawWidth) / (part.length - 1) : 0;
    let cursor = -width / 2;
    for (const cell of part) {
      const advance = cell.width * size;
      cell.size = size;
      cell.tilt = 0;
      cell.x = cursor + advance / 2;
      cell.y = 0;
      cursor += advance + extra;
    }
    return {
      cells: part, width, size, x: 0, y: top + i * step, enter: enterOf(part), custom: true,
      motif: { kind: 'wall', index: i, total: parts.length, invert: i % 2 === 1, accent: false },
    };
  });
}

export function editorialRows(
  shape: number, cells: Cell[], costs: number[], area: number, room: number, portrait: boolean, spacing: number,
): Group[] {
  if (shape === 40) return specimen(cells, costs, area, room, portrait);
  if (shape === 41) return rhythmScore(cells, costs, area, room, portrait, spacing);
  if (shape === 42) return slicedStack(cells, costs, area, room, portrait);
  if (shape === 43) return isometricBeams(cells, costs, area, room, portrait);
  if (shape === 44) return perimeterCorridor(cells, costs, area, room, portrait, spacing);
  if (shape === 45) return modularFields(cells, costs, area, room, portrait);
  if (shape === 46) return extrudedTotem(cells, costs, area, room, portrait);
  return justifiedWall(cells, costs, area, room, portrait, spacing);
}

function bar(g: Context, color: string, x: number, y: number, w: number, h: number) {
  rect(g, color, x, y, w, h);
}

function triangle(g: Context, color: string, x: number, y: number, size: number, side: number) {
  poly(g, color, x, y - size, x + side * size * 1.45, y, x, y + size);
}

// All marks live in row-local em units so they stay registered while the
// camera pushes, rolls and re-composes the page.
export function editorialRow(
  g: Context, row: Group, index: number, shape: number, colors: string[], amount: number,
) {
  if (!row.motif || amount <= 0) return;
  const motif = row.motif;
  const [, a, b, d] = colors;
  const dark = shape === 41 || shape === 43 || shape === 45 || shape === 47;
  const contrast = dark ? paper : ink;
  const size = row.size;
  const half = row.width / Math.max(1, size) * 0.5;
  g.save();
  g.scale(size, size);
  if (shape === 40) {
    const shift = motif.kind === 'specimen' ? (motif.role === 'micro' ? 1 : -1) : -1;
    g.translate((1 - amount) * half * shift, 0);
    g.scale(Math.max(0.001, amount), 1);
    if (motif.kind === 'specimen' && motif.role === 'hero') {
      bar(g, a, -half - 0.13, -0.48, 0.085, 0.94);
      bar(g, contrast, -half - 0.052, 0.405, half * 2 + 0.22, 0.042);
      bar(g, index ? b : d, half * 0.72, 0.475, Math.max(0.2, half * 0.62), 0.035);
      poly(g, contrast, -half - 0.02, -0.6, half * 0.42, -0.6, half * 0.42, -0.54, -half + 0.04, -0.54);
      poly(g, contrast, -half * 0.38, 0.6, half + 0.12, 0.6, half + 0.12, 0.53, -half * 0.38 + 0.1, 0.53);
      bar(g, b, half + 0.06, -0.43, 0.11, 0.11);
    } else if (motif.kind === 'specimen') {
      bar(g, index % 2 ? a : b, -half - 0.17, -0.11, 0.1, 0.22);
      bar(g, contrast, -half, 0.39, half * 2 + 0.14, 0.026);
      bar(g, index % 2 ? d : a, half * 0.72, 0.44, 0.15, 0.035);
      bar(g, contrast, -half - 0.02, -0.45, 0.045, 0.17);
    }
  } else if (shape === 41 && motif.kind === 'score') {
    g.scale(Math.max(0.001, amount), 1);
    const baseline = motif.base;
    const foot = Math.max(0.04, 0.07 + 0.018 * (index % 3));
    const stemTop = Math.min(0.44, baseline), stemHeight = Math.max(0.05, Math.abs(baseline - 0.44));
    bar(g, index % 2 ? b : a, -0.024, stemTop, 0.048, stemHeight);
    bar(g, index % 2 ? a : b, -half - 0.1, baseline - foot, half * 2 + 0.2, foot * 2);
    bar(g, ink, -half - 0.1, baseline + foot, half * 2 + 0.2, 0.018);
    bar(g, b, -half, 0.44, half * 2, 0.035);
    bar(g, index % 3 ? a : paper, -half * 0.65, 0.52, half * 0.34, 0.055);
    bar(g, index % 2 ? paper : a, half * 0.12, 0.52, half * 0.36, 0.055);
    poly(g, a, half + 0.08, baseline - 0.065, half + 0.21, baseline, half + 0.08, baseline + 0.065);
    poly(g, paper, half + 0.13, baseline - 0.028, half + 0.2, baseline, half + 0.13, baseline + 0.028);
  } else if (shape === 42 && motif.kind === 'slice') {
    g.translate((1 - amount) * motif.side * (half + 0.4), 0);
    g.scale(Math.max(0.001, amount), 1);
    const reach = half + 2.6;
    const colorsInk = motif.row % 2 ? [d, a, b] : [a, b, d];
    const ys = [-0.34, 0.0, 0.34];
    ys.forEach((yy, i) => {
      const thick = i === 1 ? 0.2 : 0.17;
      const notch = 0.22 + i * 0.035;
      poly(g, colorsInk[i],
        -reach, yy - thick / 2 + notch,
        -reach + notch, yy - thick / 2,
        reach - notch, yy - thick / 2,
        reach, yy - thick / 2 + notch,
        reach - notch * 0.45, yy + thick / 2,
        -reach + notch * 0.45, yy + thick / 2);
      bar(g, i === 1 ? paper : ink, reach - notch * 1.8, yy - thick * 0.12, notch * 0.8, thick * 0.24);
    });
    bar(g, contrast, -half - 0.12, 0.49, half * 2 + 0.24, 0.026);
    bar(g, contrast, -half * 0.68, -0.53, half * 0.36, 0.045);
    bar(g, index % 2 ? b : a, half * 0.36, -0.53, half * 0.34, 0.045);
  } else if (shape === 43 && motif.kind === 'iso') {
    const slope = Math.tan(motif.angle);
    g.translate((1 - amount) * motif.side * half, 0);
    g.scale(Math.max(0.001, amount), 1);
    g.transform(1, 0, slope, 1, 0, 0);
    const w = half + 0.1;
    poly(g, ink, -w, 0.39, w, 0.39, w + 0.18, 0.59, -w + 0.18, 0.59);
    poly(g, index % 2 ? b : a, -w, 0.32, w, 0.32, w + 0.24, 0.5, -w + 0.24, 0.5);
    poly(g, motif.side > 0 ? d : b, -w, 0.32, -w + 0.25, 0.32, -w + 0.05, 0.5, -w + 0.24, 0.5);
    for (let j = 0; j < 3; j++) {
      const x = -w * 0.7 + j * w * 0.68;
      bar(g, ink, x, 0.33, 0.075, 0.24);
      bar(g, paper, x + 0.018, 0.35, 0.032, 0.13);
    }
    bar(g, index % 2 ? paper : a, -w + 0.22, 0.65, Math.max(0.3, half * 0.64), 0.05);
    triangle(g, b, w + 0.33, 0.5, 0.095, motif.side);
  } else if (shape === 44 && motif.kind === 'perimeter') {
    if (motif.single) {
      const w = half + 0.28, h = 0.74;
      for (const sx of [-1, 1]) for (const sy of [-1, 1]) {
        bar(g, a, sx * w - (sx > 0 ? 0.28 : 0), sy * h - (sy > 0 ? 0.075 : 0), 0.28, 0.075);
        bar(g, a, sx * w - (sx > 0 ? 0.075 : 0), sy * h - (sy > 0 ? 0.28 : 0), 0.075, 0.28);
      }
      bar(g, contrast, -half, 0.57, half * 2, 0.045);
      bar(g, index % 2 ? b : d, half * 0.58, -0.67, half * 0.42, 0.055);
      bar(g, b, -half + 0.24, 0.65, 0.11, 0.11);
      return void g.restore();
    }
    g.save();
    g.rotate(motif.side === 1 ? Math.PI / 2 : motif.side === 3 ? -Math.PI / 2 : motif.side === 2 ? Math.PI : 0);
    g.translate((1 - amount) * motif.side * half, 0);
    g.scale(Math.max(0.001, amount), 1);
    const w = half + 0.16;
    poly(g, contrast, -w, 0.42, w, 0.42, w - 0.14, 0.59, -w + 0.14, 0.59);
    poly(g, index % 2 ? a : b, -w, 0.37, w, 0.37, w - 0.19, 0.51, -w + 0.19, 0.51);
    triangle(g, index % 2 ? b : a, w + 0.02, 0.44, 0.11, 1);
    for (let j = 0; j < 2; j++) {
      const x = -w + 0.26 + j * 0.23;
      poly(g, ink, x, 0.37, x + 0.18, 0.37, x + 0.09, 0.51, x - 0.09, 0.51);
    }
    g.restore();
  } else if (shape === 45 && motif.kind === 'grid') {
    if (motif.accent) {
      const cx = motif.fieldDx, cy = motif.fieldDy;
      g.translate(cx, cy);
      g.scale(Math.max(0.001, amount), Math.max(0.001, amount));
      const w = motif.fieldW / 2, h = motif.fieldH / 2;
      bar(g, d, -w + 0.08, -h + 0.08, w * 2, h * 2);
      bar(g, b, -w, -h, w * 2, h * 2);
      poly(g, a, -w, -h, -w + Math.min(0.46, motif.fieldW * 0.2), -h,
        -w, -h + Math.min(0.46, motif.fieldH * 0.32));
      bar(g, ink, -w, h - 0.075, w * 2, 0.075);
    } else {
      g.translate((1 - amount) * half * motif.side, 0);
      g.scale(Math.max(0.001, amount), 1);
      bar(g, index % 2 ? a : b, -half - 0.04, 0.46, half * 2 + 0.08, 0.052);
      const markerX = motif.side < 0 ? -half - 0.18 : half + 0.07;
      bar(g, b, markerX, 0.4, 0.11, 0.11);
      bar(g, contrast, markerX + (motif.side < 0 ? 0.02 : 0.055), 0.445, 0.17, 0.026);
      bar(g, index % 2 ? b : a, -half + half * 0.64, -0.52, half * 0.32, 0.04);
    }
  } else if (shape === 46 && motif.kind === 'extrude') {
    g.translate((1 - amount) * motif.side * half, 0);
    g.scale(Math.max(0.001, amount), 1);
    const w = half + 0.12, dx = motif.side * 0.34;
    poly(g, d, -w, 0.33, w, 0.33, w + dx, 0.52, -w + dx, 0.52);
    poly(g, index % 2 ? a : b, -w, 0.42, w, 0.42, w + dx, 0.6, -w + dx, 0.6);
    poly(g, ink, -w, 0.42, -w + 0.24, 0.42, -w + dx + 0.24, 0.6, -w + dx, 0.6);
    for (let j = 0; j < 3; j++) {
      const x = -w * 0.67 + j * w * 0.64 + dx * 0.35;
      bar(g, ink, x, 0.45, 0.075, 0.12);
      bar(g, paper, x + 0.018, 0.467, 0.033, 0.07);
    }
    bar(g, index % 2 ? paper : a, -half + 0.06, -0.58, Math.max(0.3, half * 0.5), 0.05);
    triangle(g, b, motif.side > 0 ? half + 0.12 : -half - 0.12, -0.555, 0.075, -motif.side);
  } else if (shape === 47 && motif.kind === 'wall') {
    g.scale(Math.max(0.001, amount), 1);
    const wide = half + 9;
    if (motif.invert) {
      bar(g, ink, -wide, -0.56, wide * 2, 1.12);
      bar(g, paper, -wide, -0.53, wide * 2, 1.06);
      bar(g, a, -wide, -0.53, wide * 2, 0.055);
      bar(g, a, -wide, 0.475, wide * 2, 0.055);
      for (const sx of [-1, 1]) {
        const x = sx * (half + 0.02) - (sx > 0 ? 0.26 : 0);
        poly(g, d, x, -0.34, x + 0.26, -0.2, x, 0.2, x + 0.17, 0.2, x + 0.17, -0.2);
      }
    } else {
      bar(g, a, -half - 0.16, 0.34, half * 2 + 0.32, 0.16);
      bar(g, index % 2 ? b : d, -half - 0.16, 0.5, half * 2 + 0.32, 0.045);
      bar(g, b, -half - 0.16, 0.27, half * 0.32, 0.07);
      bar(g, index % 2 ? d : b, half * 0.72, 0.27, half * 0.44, 0.07);
      if (motif.total === 1) {
        bar(g, a, -wide, -0.72, wide * 2, 0.16);
        bar(g, b, -wide, -0.56, wide * 2, 0.045);
        bar(g, d, -wide, 0.56, wide * 2, 0.13);
      }
    }
  }
  g.restore();
}

// Print apparatus outside the type block. Every style uses a different
// geometric system instead of wrapping the lyric in another panel silhouette.
export function editorialPrint(
  g: Context, layer: number, l: Layout, colors: string[], w: number, h: number, pitch: number,
  frequency: number, enter: (u: number) => number,
) {
  const { shape, groups, left, right, top, bottom } = l;
  const [, a, b, d] = colors;
  const dark = shape === 41 || shape === 43 || shape === 45 || shape === 47;
  const contrast = dark ? paper : ink;
  const base = layer === 0;
  const unit = Math.min(w, h);
  const xEdge = Math.min(w * 0.93, Math.max(Math.abs(left), right) + unit * 0.075);
  const yEdge = Math.min(h * 0.91, Math.max(Math.abs(top), bottom) + unit * 0.075);
  g.save();
  g.lineJoin = 'miter';
  if (shape === 40) {
    const arm = unit * 0.095, weight = Math.max(3, unit * 0.016);
    for (const sx of [-1, 1]) for (const sy of [-1, 1]) {
      const f = enter(sx > 0 ? 0.2 : 0.62);
      const xx = sx * (xEdge + (1 - f) * unit * 0.12), yy = sy * yEdge;
      bar(g, contrast, xx - (sx > 0 ? 0 : arm), yy - weight / 2, arm, weight);
      bar(g, contrast, xx - weight / 2, yy - (sy > 0 ? 0 : arm), weight, arm);
    }
    const rx = Math.max(xEdge + unit * 0.14, w * 0.74);
    for (let i = 0; i < 5; i++) {
      const f = enter(i / 5);
      const len = unit * (0.09 + 0.028 * (i % 2)) * f;
      if (base) bar(g, [a, b, d, paper][i % 4], rx - len, -h * 0.5 + i * unit * 0.095, len, unit * 0.046);
      else bar(g, contrast, rx - len * 0.46, -h * 0.5 + i * unit * 0.095 + unit * 0.014, len * 0.34, unit * 0.018);
    }
    for (let i = 0; i < 4; i++) {
      const f = enter(0.25 + i / 5);
      const y = h * 0.22 - i * unit * 0.085;
      const len = unit * (0.18 + 0.035 * i) * f;
      if (base) poly(g, i % 2 ? a : b, -rx, y, -rx + len, y - unit * 0.065, -rx + len, y + unit * 0.065);
      else bar(g, ink, -rx + len * 0.34, y - unit * 0.018, len * 0.42, unit * 0.036);
    }
  } else if (shape === 41) {
    const lanes = new Map<number, { min: number; max: number; y: number }>();
    for (const row of groups) {
      if (row.motif?.kind !== 'score') continue;
      const y = row.y + row.motif.base * row.size;
      const prev = lanes.get(row.motif.lane);
      const half = row.width / 2;
      if (!prev) lanes.set(row.motif.lane, { min: row.x - half, max: row.x + half, y });
      else {
        prev.min = Math.min(prev.min, row.x - half);
        prev.max = Math.max(prev.max, row.x + half);
        prev.y = (prev.y + y) / 2;
      }
    }
    if (base) {
      g.globalAlpha *= 0.34;
      const step = Math.max(unit * 0.075, pitch * 0.72 / Math.max(1, frequency));
      for (let x = -w + step * 0.5; x <= w; x += step) {
        bar(g, d, x, -h, Math.max(1.5, unit * 0.004), h * 2);
      }
      g.globalAlpha /= 0.34;
      for (const [lane, value] of lanes) {
        const f = enter(Math.min(0.82, 0.1 + lane * 0.19));
        const lx = Math.min(value.min, -xEdge + unit * 0.1) - (1 - f) * unit * 0.16;
        const rx = Math.max(value.max, xEdge - unit * 0.1) + (1 - f) * unit * 0.16;
        bar(g, lane % 2 ? a : b, lx, value.y - unit * 0.012, rx - lx, unit * 0.024);
        bar(g, ink, lx, value.y + unit * 0.012, rx - lx, unit * 0.009);
      }
    } else {
      for (const [lane, value] of lanes) {
        for (let i = 0; i < 7; i++) {
          const f = enter(i / 7);
          const x = -xEdge + (xEdge * 2) * i / 6;
          const hh = unit * (0.025 + 0.022 * ((i + lane) % 3)) * f;
          bar(g, i % 3 ? b : a, x - unit * 0.012, value.y - unit * 0.03 - hh, unit * 0.024, hh);
        }
      }
      const meterCount = Math.min(24, Math.max(9, Math.round(frequency * 13)));
      for (const sx of [-1, 1]) {
        const x = sx * (w * 0.92);
        for (let i = 0; i < meterCount; i++) {
          const f = enter((i + (sx > 0 ? 0.3 : 0)) / meterCount);
          const y = -h * 0.62 + i * (h * 1.18 / meterCount);
          const len = unit * (0.045 + 0.035 * ((i * 5) % 3)) * f;
          bar(g, i % 5 === 0 ? a : i % 2 ? b : contrast, x - (sx > 0 ? len : 0), y, len, h * 0.022);
        }
      }
    }
  } else if (shape === 42) {
    g.save();
    g.transform(1, 0, -0.24, 1, 0, 0);
    const count = Math.min(9, Math.max(4, Math.round(frequency * 5)));
    for (let i = 0; i < count; i++) {
      const f = enter(i / count);
      const side = i % 2 ? 1 : -1;
      const y = -h * 0.74 + i * (h * 1.48 / count);
      const len = unit * (0.24 + 0.06 * (i % 3)) * f;
      const x = side < 0 ? -w : w - len;
      if (base) {
        bar(g, [a, b, d][i % 3], x, y, len, unit * 0.11);
        bar(g, ink, x + (side < 0 ? len * 0.66 : len * 0.12), y + unit * 0.032, len * 0.22, unit * 0.046);
      } else {
        for (let j = 0; j < 4; j++) {
          const bw = unit * 0.025 * f;
          bar(g, contrast, x + len * (0.12 + j * 0.2), y - unit * 0.045, bw, unit * 0.03);
        }
      }
    }
    g.restore();
    for (const sx of [-1, 1]) {
      const x = sx * w * 0.88;
      g.setLineDash([unit * 0.045, unit * 0.036]);
      g.lineWidth = Math.max(2, unit * 0.009);
      g.strokeStyle = base ? d : a;
      g.globalAlpha *= 0.75;
      g.beginPath();
      g.moveTo(x, -h);
      g.lineTo(x, h);
      g.stroke();
      g.setLineDash([]);
      g.globalAlpha /= 0.75;
      for (let i = 0; i < 5; i++) {
        const f = enter((i + (sx > 0 ? 0.4 : 0)) / 5);
        bar(g, contrast, x - unit * 0.06, -h * 0.72 + i * h * 0.34, unit * 0.12 * f, unit * 0.022);
      }
    }
  } else if (shape === 43) {
    const span = Math.max(w, h) * 1.7, step = Math.max(unit * 0.1, pitch * 0.6);
    if (base) {
      g.globalAlpha *= 0.55;
      g.strokeStyle = d;
      g.lineWidth = Math.max(2, unit * 0.006);
      for (const sign of [-1, 1]) {
        for (let i = -8; i <= 8; i++) {
          const off = i * step;
          g.beginPath();
          g.moveTo(-span, -span * sign * Math.tan(0.3) + off);
          g.lineTo(span, span * sign * Math.tan(0.3) + off);
          g.stroke();
        }
      }
      g.globalAlpha /= 0.55;
    }
    for (const sx of [-1, 1]) for (const sy of [-1, 1]) {
      const f = enter(sx > 0 ? 0.36 : 0.08);
      const bx = sx * (xEdge + unit * 0.16) - (sx > 0 ? unit * 0.28 : 0);
      const by = sy * (yEdge + unit * 0.13) - (sy > 0 ? unit * 0.11 : 0);
      const depth = unit * 0.18 * f;
      if (base) {
        poly(g, ink, bx, by, bx + unit * 0.28, by, bx + unit * 0.28 + sx * depth, by + unit * 0.21,
          bx + sx * depth, by + unit * 0.21);
        poly(g, sy > 0 ? a : b, bx + unit * 0.025, by + unit * 0.025, bx + unit * 0.235, by + unit * 0.025,
          bx + unit * 0.235 + sx * depth, by + unit * 0.165, bx + unit * 0.025 + sx * depth, by + unit * 0.165);
      } else {
        for (let j = 0; j < 3; j++) {
          const px = bx + unit * (0.07 + j * 0.07);
          bar(g, ink, px + sx * depth * 0.45, by + unit * 0.055, unit * 0.035, unit * 0.055);
        }
      }
    }
  } else if (shape === 44) {
    const arm = unit * 0.14, weight = Math.max(4, unit * 0.025);
    for (const sx of [-1, 1]) for (const sy of [-1, 1]) {
      const f = enter(sx > 0 ? 0.25 : 0.68);
      const xx = sx * xEdge, yy = sy * yEdge;
      const len = arm * (0.35 + 0.65 * f);
      bar(g, contrast, xx - (sx > 0 ? 0 : len), yy - weight / 2, len, weight);
      bar(g, contrast, xx - weight / 2, yy - (sy > 0 ? 0 : len), weight, len);
      if (base) bar(g, sx * sy > 0 ? a : b, xx - (sx > 0 ? unit * 0.035 : unit * 0.008),
        yy - (sy > 0 ? unit * 0.008 : unit * 0.035), unit * 0.043, unit * 0.043);
    }
    const activeSides = new Set(groups.map((row) => row.motif?.kind === 'perimeter' ? row.motif.side : -2));
    if (groups.length > 1) {
      const core = Math.min(unit * 0.105, xEdge * 0.22, yEdge * 0.42);
      g.save();
      g.scale(Math.max(0.001, enter(0.32)), Math.max(0.001, enter(0.32)));
      for (let i = 3; i >= 0; i--) {
        const r = core * (1 - i * 0.2);
        bar(g, ink, -r, -r, r * 2, r * 2);
        bar(g, [a, b, d, paper][i], -r + unit * 0.018, -r + unit * 0.018,
          r * 2 - unit * 0.036, r * 2 - unit * 0.036);
      }
      g.rotate(Math.PI / 4);
      const r = core * 0.42;
      poly(g, a, 0, -r, r, 0, 0, r, -r, 0);
      poly(g, ink, 0, -r * 0.46, r * 0.46, 0, 0, r * 0.46, -r * 0.46, 0);
      g.restore();
      for (const [side, dx, dy] of [[0, 0, -1], [1, 1, 0], [2, 0, 1], [3, -1, 0]] as const) {
        if (!activeSides.has(side)) continue;
        g.save();
        g.scale(Math.max(0.001, enter(0.45 + side * 0.08)), Math.max(0.001, enter(0.45 + side * 0.08)));
        for (let j = 0; j < 4; j++) {
          const q = core * 1.45 + j * unit * 0.055;
          const thick = unit * (0.09 - j * 0.013);
          if (dx === 0) {
            bar(g, j % 2 ? a : contrast, -thick / 2, dy * q - (dy < 0 ? thick : 0), thick, thick);
          } else {
            bar(g, j % 2 ? a : contrast, dx * q - (dx < 0 ? thick : 0), -thick / 2, thick, thick);
          }
        }
        g.restore();
      }
    } else {
      for (const sx of [-1, 1]) {
        for (let j = 0; j < 3; j++) {
          const f = enter(0.3 + j * 0.12);
          const r = unit * (0.07 + j * 0.035) * f;
          const x = sx * (w * 0.84);
          bar(g, ink, x - r / 2, -r / 2, r, r);
          bar(g, j % 2 ? a : b, x - r * 0.32, -r * 0.32, r * 0.64, r * 0.64);
        }
      }
    }
  } else if (shape === 45) {
    const gridW = Math.min(w * 0.94, xEdge + unit * 0.08);
    const gridH = Math.min(h * 0.9, yEdge + unit * 0.06);
    if (base) {
      g.globalAlpha *= 0.48;
      g.strokeStyle = d;
      g.lineWidth = Math.max(1.5, unit * 0.005);
      for (let i = 0; i <= 12; i++) {
        const x = -gridW + (gridW * 2) * i / 12;
        g.beginPath(); g.moveTo(x, -gridH); g.lineTo(x, gridH); g.stroke();
      }
      for (let i = 0; i <= 6; i++) {
        const y = -gridH + (gridH * 2) * i / 6;
        g.beginPath(); g.moveTo(-gridW, y); g.lineTo(gridW, y); g.stroke();
      }
      g.globalAlpha /= 0.48;
      const blocks = [
        [-gridW - unit * 0.13, -gridH * 0.58, unit * 0.08, gridH * 0.48, a],
        [gridW + unit * 0.035, -gridH * 0.16, unit * 0.1, gridH * 0.3, b],
        [-gridW + unit * 0.08, gridH + unit * 0.055, gridW * 0.38, unit * 0.075, b],
        [gridW * 0.32, -gridH - unit * 0.095, gridW * 0.34, unit * 0.06, a],
      ] as const;
      blocks.forEach(([x, y, bw, bh, color], i) => {
        const f = enter(0.08 + i * 0.16);
        bar(g, color, x, y, bw * f, bh);
      });
    } else {
      for (let i = 0; i <= 12; i += 3) {
        for (let j = 0; j <= 6; j += 2) {
          const x = -gridW + (gridW * 2) * i / 12;
          const y = -gridH + (gridH * 2) * j / 6;
          const q = unit * 0.032 * enter((i + j) / 18);
          bar(g, contrast, x - q / 2, y - q / 2, q, q);
          if ((i + j) % 4 === 0) {
            bar(g, a, x - q * 1.4, y - q * 0.25, q * 0.65, q * 0.5);
            bar(g, a, x + q * 0.75, y - q * 0.25, q * 0.65, q * 0.5);
          }
        }
      }
    }
  } else if (shape === 46) {
    const slant = 0.55;
    for (const sx of [-1, 1]) {
      for (let i = 0; i < 3; i++) {
        const f = enter((i + (sx > 0 ? 0.35 : 0)) / 3);
        const xx = sx * (Math.max(w * 0.7, xEdge + unit * 0.08) + i * unit * 0.045);
        const yy = (sx > 0 ? 1 : -1) * unit * (0.25 + i * 0.09);
        g.save();
        g.translate(xx, yy);
        g.scale(Math.max(0.001, f), 1);
        if (base) {
          poly(g, i === 1 ? a : i === 0 ? b : d,
            -unit * 0.3, -unit * 0.045, unit * 0.16, -unit * 0.045,
            unit * 0.3, unit * 0.045, -unit * 0.16, unit * 0.045);
          poly(g, ink, unit * 0.07, -unit * 0.045, unit * 0.16, -unit * 0.045,
            unit * 0.3, unit * 0.045, unit * 0.21, unit * 0.045);
        } else {
          for (let j = 0; j < 4; j++) {
            bar(g, contrast, -unit * 0.22 + j * unit * 0.105, -unit * 0.015,
              unit * 0.035, unit * 0.03);
          }
        }
        g.restore();
      }
    }
    g.save();
    g.globalAlpha *= 0.55;
    g.setLineDash([unit * 0.06, unit * 0.035]);
    g.lineWidth = Math.max(2, unit * 0.008);
    g.strokeStyle = d;
    for (const sign of [-1, 1]) {
      g.beginPath();
      g.moveTo(-w, sign * h * 0.6 - w * slant);
      g.lineTo(w, sign * h * 0.6 + w * slant);
      g.stroke();
    }
    g.setLineDash([]);
    g.restore();
  } else if (shape === 47) {
    const vertical = Math.min(12, Math.max(5, Math.round(frequency * 7)));
    for (const sx of [-1, 1]) {
      const x = sx > 0 ? w * 0.915 : -w * 0.955;
      for (let i = 0; i < vertical; i++) {
        const f = enter((i + (sx > 0 ? 0.3 : 0)) / vertical);
        const y = -h + i * (h * 2 / vertical);
        const bh = (h * 2 / vertical) * (0.68 + 0.12 * (i % 2));
        if (base) {
          bar(g, [a, b, d, paper][i % 4], x, y, unit * 0.038, bh * f);
          bar(g, ink, x + (sx > 0 ? unit * 0.012 : unit * 0.026), y + bh * 0.12, unit * 0.009, bh * 0.62 * f);
        } else {
          for (let j = 0; j < 2; j++) {
            bar(g, i % 2 ? b : a, x - sx * unit * 0.035 * (j + 1), y + bh * (0.18 + j * 0.34),
              unit * 0.026 * f, unit * 0.028);
          }
        }
      }
    }
    const steps = Math.min(20, Math.max(8, Math.round(frequency * 12)));
    for (const sy of [-1, 1]) {
      const y = sy > 0 ? h * 0.92 : -h * 0.955;
      for (let i = 0; i < steps; i++) {
        const f = enter((i + (sy > 0 ? 0.4 : 0)) / steps);
        const x = -w + i * (w * 2 / steps);
        const ww = (w * 2 / steps) * 0.78;
        if (base) {
          bar(g, [b, a, d, paper][i % 4], x, y, ww * f, unit * 0.035);
        } else if (i % 3 === 0) {
          bar(g, ink, x + ww * 0.2, y + unit * 0.01, unit * 0.025, unit * 0.016);
        }
      }
    }
    for (const sx of [-1, 1]) for (const sy of [-1, 1]) {
      const f = enter(0.1);
      const s = unit * 0.16 * f;
      poly(g, sy * sx > 0 ? a : b, sx * w, sy * h, sx * (w - s), sy * h, sx * w, sy * (h - s));
      poly(g, ink, sx * w, sy * (h - s * 0.3), sx * (w - s * 0.3), sy * h, sx * w, sy * h);
    }
  }
  g.restore();
}
