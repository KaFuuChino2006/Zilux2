import type { Mark } from './candyPhrasing';
import { BALLOON, LAGOON, SUNSET } from './candyVoyage';

export const firstEdition = 24;
export const editionNames = [
  '糖霜邮局',
  '果汁对话',
  '跳跳琴键',
  '蝴蝶绸带',
  '水晶唱盘',
  '垂珠字帘',
  '双拍相纸',
  '泡泡星系',
  '流星滑道',
  '薄荷书页',
  '焦糖布丁',
  '镜面舞池',
  '糖果摩天轮',
  '心动电波',
  '折扇糖纸',
  '星夜摇曲',
];
export const cycleEdition = firstEdition + editionNames.length + 1;
export function affinity(id: number, text: string) {
  const long = text.length > 11,
    latin = /[a-zA-Z]/.test(text);
  if (id === 29) return latin || long ? -0.72 : 0.55;
  if ([25, 30, 33, 38].includes(id)) return text.length >= 5 ? 0.22 : -0.33;
  if ([26, 31, 35, 36].includes(id)) return long ? -0.26 : 0.26;
  return 0;
}
type Token = {
  text: string;
  word: number;
  image: HTMLCanvasElement;
  mark: Mark;
  time: number;
  onset: number;
  end: number;
  span: number;
  scale: number;
  space: number;
  w: number;
  h: number;
  pad: number;
};

// Compose in em units first. The final fit includes the rotated ink, generous
// edge allowances for the sugar coating and the reserved translation lane.
export function compose(tokens: Token[], mode: number, width: number, translated: boolean) {
  const portrait = width < 890;
  const vertical =
    mode === 29 &&
    tokens.length >= 2 &&
    tokens.length <= 18 &&
    tokens.every((g) => g.w <= 1.24 && !/[a-zA-Z]/.test(g.text));
  const count = tokens.at(-1)!.word + 1;
  const { min, max, sin, cos, abs, PI } = Math;
  const points: { g: Token; x: number; y: number; rot: number; z: number; row: number }[] = [];
  const spaced = [25, 26, 29, 30, 31, 38, 40, 42, 43].includes(mode);
  const hero = tokens.find((g) => g.mark.key || g.mark.held)?.word ?? Math.floor((count - 1) * 0.5);
  for (const g of tokens) {
    const i = g.word;
    let factor = 1;
    if (mode === 24) factor = i === 0 ? 1.28 : 0.94;
    if (mode === 27 || mode === 37) factor = i === hero ? 1.41 : 0.86;
    if (mode === 28) factor = i === 0 ? 1.32 : 0.91;
    if (mode === 31) factor = 1 + 0.14 * cos(i * 2.6);
    if (mode === 32) factor = 0.78 + (0.52 * (i + 1)) / count;
    if (mode === 34) factor = i === count - 1 ? 1.25 : 0.92;
    if (mode === 39) factor = i === hero ? 1.26 : 1;
    if (mode === 40) factor = 0.84 + (0.33 * (i + 1)) / count;
    if (mode === 41) factor = i === hero ? 1.29 : 0.93;
    if (mode === 42) factor = 1.23 - (0.42 * i) / count;
    if (mode === 43) factor = i === hero ? 1.32 : 0.96;
    if (mode === 44) factor = 1 + 0.16 * sin(i * 1.77);
    if (mode === 45) factor = count < 2 ? 1 : 1.38 - 0.59 * Math.abs((2 * i) / (count - 1) - 1);
    g.scale = min(vertical ? 1.12 : 1.45, g.scale * factor);
    g.span = g.w * g.scale;
    if (spaced && g.time === g.onset) g.space += mode === 31 ? 0.62 : 0.33;
    if (mode === 38 || mode === 26) g.space += 0.105;
  }
  if (vertical) {
    const columns: Token[][] = [];
    // Keep the same sung word on one string of beads where it fits.
    const limit = portrait ? 5 : 3;
    let column: Token[] = [];
    for (let start = 0; start < tokens.length; ) {
      let end = start + 1;
      while (end < tokens.length && tokens[end].onset === tokens[start].onset) end++;
      const part = tokens.slice(start, end);
      if (column.length && column.length + part.length > limit) {
        columns.push(column);
        column = [];
      }
      while (part.length > limit) columns.push(part.splice(0, limit));
      column.push(...part);
      start = end;
    }
    if (column.length) columns.push(column);
    columns.forEach((col, j) =>
      col.forEach((g, k) => {
        const x = ((columns.length - 1) / 2 - j) * 1.75;
        const y = ((col.length - 1) / 2 - k) * 1.55 + 0.31 * cos(j * 2.64);
        points.push({ g, x, y, row: j * 8 + k, rot: 0.035 * sin(j * 2 + k), z: 54 * cos(2 * j) });
      }),
    );
  } else {
    const widthOf = (row: Token[]) => row.reduce((n, g, j) => n + g.span + (j ? g.space : 0), 0);
    const tiled = (mode === 30 || mode === 33) && !portrait && count >= 2 && widthOf(tokens) < 16;
    const double = [24, 25, 28, 30, 33, 34, 38, 40, 42, 43].includes(mode) && count > 1 && widthOf(tokens) > 3.2;
    const total = widthOf(tokens);
    const targetWidth = portrait
      ? 4.85
      : [26, 31, 32, 35, 36, 37, 41, 44, 45, BALLOON, LAGOON, SUNSET].includes(mode)
        ? 11.4
        : 8;
    const n = tiled ? 2 : min(portrait ? 5 : 4, max(double ? 2 : 1, Math.ceil(total / targetWidth)));
    const rows: Token[][] = [];
    let cursor = 0;
    for (let j = 0; j < n && cursor < tokens.length; j++) {
      const left = tokens.slice(cursor);
      if (j === n - 1) {
        rows.push(left);
        break;
      }
      const desired = widthOf(left) / (n - j);
      let best = 0,
        cost = Infinity,
        w = 0;
      for (let k = 0; k < left.length - 1; k++) {
        const g = left[k];
        w += g.span + (k ? g.space : 0);
        if (/^[!！?？，。,、.」]/.test(left[k + 1].text)) continue;
        const c = abs(w - desired) + (g.onset === left[k + 1].onset ? 1.5 : 0);
        if (c < cost) {
          cost = c;
          best = k + 1;
        }
        if (w > desired + 2) break;
      }
      if (!best) {
        rows.push(left);
        break;
      }
      rows.push(left.slice(0, best));
      cursor += best;
    }
    const spans = rows.map(widthOf);
    rows.forEach((row, j) => {
      const sign = j % 2 ? 1 : -1,
        lines = rows.length;
      const step = [25, 30, 31, 38, 40, 42, 43, 44].includes(mode) ? 2.23 : 1.89;
      let y0 = ((lines - 1) * 0.5 - j) * step,
        x0 = 0,
        tilt = 0;
      if (mode === 24) tilt = 0.108;
      if (mode === 25) {
        x0 = sign * 1.41;
        tilt = -sign * 0.065;
      }
      if (mode === 28) {
        x0 = spans[j] * 0.5;
        tilt = -0.077;
      }
      if (mode === 32) {
        x0 = sign * 0.68;
        tilt = 0.26;
      }
      if (mode === 34) {
        x0 = -spans[j] * 0.5;
        tilt = 0.02;
      }
      if (mode === 38) {
        tilt = 0.13 * sign;
        x0 = sign * 0.75;
      }
      if (mode === 40) {
        x0 = -sign * 1.41;
        tilt = Math.min(0.21, 1 / spans[j]);
      }
      if (mode === 42) {
        x0 = sign * 1.32;
        tilt = -Math.min(0.18, 0.85 / spans[j]);
      }
      if (mode === 43) {
        x0 = sign * 0.58;
        tilt = sign * Math.min(0.19, 0.91 / spans[j]);
      }
      if (tiled && lines === 2) {
        x0 = sign * (spans[1 - j] / 2 + 0.68);
        y0 = mode === 30 ? -sign * 0.63 : 0;
        tilt = mode === 30 ? -sign * 0.14 : sign * 0.115;
      }
      let pen = -spans[j] / 2;
      row.forEach((g, k) => {
        if (k) pen += g.space;
        const d = pen + g.span * 0.5,
          q = (2 * d) / spans[j],
          beat = g.word;
        pen += g.span;
        let h = 0,
          rot = 0,
          z = sign * 32;
        switch (mode) {
          case BALLOON:
            h = 0.45 - 0.68 * q * q + 0.22 * q;
            rot = 0.07 - 0.29 * q;
            z = 88 - 184 * q * q;
            break;
          case LAGOON:
            h = 0.34 * sin(q * PI - 0.7);
            rot = 0.21 * cos(q * PI - 0.7);
            z = 116 * sin(q * PI + 0.7);
            break;
          case SUNSET:
            h = 0.39 * q;
            rot = 0.09;
            z = -124 * q;
            break;
          case 40: // Stagger alternating clusters at different depths.
            h = 0.17 * sin(beat * 2.46);
            z = sign * 104 + q * 67;
            break;
          case 41:
            h = 0.96 * q * q + 0.26 * q;
            rot = 0.42 * q + 0.07;
            z = 107 - 292 * q * q;
            break;
          case 42:
            h = 0.31 * cos(q * 3.5);
            rot = -0.18 * sin(q * 3.5);
            z = -q * 132 - sign * 58;
            break;
          case 43:
            h = -sign * 0.48 * q * q;
            rot = -sign * 0.29 * q;
            z = sign * 117 * cos(q * 2.1);
            break;
          case 44:
            h = 0.48 * sin(3.67 * q + 0.5);
            rot = 0.296 * cos(q * 3.67 + 0.5);
            z = -163 * cos(3.67 * q + 0.5);
            break;
          case 45:
            h = 0.32 * cos(q * PI) + 0.14 * sin(beat * 3);
            rot = -0.186 * sin(q * PI);
            z = 212 * cos(q * PI);
            break;
          case 25:
            z = sign * 75;
            break;
          case 26:
            h = beat % 2 ? 0.36 : -0.29;
            rot = 0.07 * sin(beat * 3.7);
            z = beat % 2 ? 74 : -67;
            break;
          case 27:
            h = 0.46 * q * q;
            rot = 0.23 * q;
            z = 103 * cos(q * PI);
            break;
          case 28:
            z = 97 * q;
            break;
          case 29:
            h = 0.49 * cos(beat * 2.5);
            z = 76 * sin(beat * 1.7);
            break;
          case 30:
            z = sign * 82;
            break;
          case 31:
            h = 0.51 * sin(beat * 2.32 + 0.6);
            rot = 0.153 * cos(beat * 2.32 + 0.6);
            z = 93 * sin(beat * 3.8);
            break;
          case 32:
            z = q * 147;
            break;
          case 33:
            z = -sign * q * 94;
            break;
          case 35:
            h = 0.11 * sin(beat * 2.8);
            z = -abs(q) * 102;
            break;
          case 36:
            h = 0.49 - 1.13 * q * q;
            rot = -0.41 * q;
            z = -139 * q * q;
            break;
          case 37:
            h = 0.35 * sin(beat * 2.62);
            rot = 0.09 * cos(beat * 2.62);
            z = beat === hero ? 112 : -37;
            break;
          case 38:
            h = (beat % 2 ? 1 : -1) * 0.125;
            rot = 0.12 * cos(beat * PI);
            z = 83 * cos(beat * PI);
            break;
          case 39:
            h = 0.46 * sin(q * 2.4);
            rot = 0.185 * cos(q * 2.4);
            z = 93 * sin(q * 2.4);
            break;
        }
        if (lines > 1 && !tiled) {
          h *= 0.51;
          rot *= 0.59;
        }
        points.push({ g, x: x0 + d * cos(tilt), y: y0 + d * sin(tilt) + h, rot: rot + tilt, z, row: j });
      });
    });
  }
  let left = Infinity,
    right = -Infinity,
    top = -Infinity,
    bottom = Infinity;
  for (const { g, x, y, rot } of points) {
    const hw = g.span * 0.5 + 0.1 + abs(sin(rot)) * g.scale * 0.48;
    const hh = 0.61 * g.scale + abs(sin(rot)) * g.span * 0.5;
    left = min(left, x - hw);
    right = max(right, x + hw);
    top = max(top, y + hh);
    bottom = min(bottom, y - hh);
  }
  const fit = mode === 28 ? 0.61 : mode === 30 ? 0.635 : mode === 33 ? 0.68 : spaced ? 0.645 : 0.684;
  const height = mode === 35 ? 369 : mode === 30 ? 435 : translated ? 484 : 548;
  const em = min(328, (width * (portrait ? 0.7 : fit)) / (right - left), height / (top - bottom));
  const sx = portrait ? 0 : width * (mode === 28 ? 0.094 : mode === 36 ? 0.035 : mode === 39 ? 0.042 : 0);
  const sy = (translated ? 44 : 0) + (mode === 35 ? 74 : mode === 34 ? -48 : mode === 39 ? -18 : 0);
  const glyphs = points.map(({ g, x, y, rot, z, row }) => ({
    text: g.text,
    word: g.word,
    row,
    mark: g.mark,
    image: g.image,
    time: g.time,
    onset: g.onset,
    end: g.end,
    advance: g.span * em,
    x: (x - (left + right) / 2) * em + sx,
    y: (y - (top + bottom) / 2) * em + sy,
    rot,
    depth: z,
    w: (g.w + g.pad) * g.scale * em,
    h: g.h * g.scale * em,
  }));
  return { glyphs, em, bottom: sy - ((top - bottom) * em) / 2 };
}
