import medians from './medians.txt?raw';
import { lyricFontStack } from '../lyricFont';
import { clamp, score, type Line } from './score';
import { chalk, type Settings } from './settings';

type Pen = CanvasRenderingContext2D;
type Point = { x: number; y: number };
type Stroke = { path: Path2D; points: Point[]; length: number };
let dictionary: Map<string, string> | undefined;

// Each record is one character and base64 [point count, x, y, ...] per stroke.
// Decode only the characters in the current line, in the original stroke order.
function strokes(char: string): Stroke[] {
  dictionary ??= new Map(medians.split('\n').slice(1).map(row => [row[0], row.slice(1)]));
  const record = dictionary.get(char);
  if (!record) return [];
  const bytes = atob(record);
  const result: Stroke[] = [];
  for (let i = 0; i < bytes.length;) {
    const count = bytes.charCodeAt(i++);
    const points: Point[] = [];
    const path = new Path2D();
    let length = 0;
    for (let j = 0; j < count; j++) {
      const x = bytes.charCodeAt(i++) / 256, y = bytes.charCodeAt(i++) / 256;
      const prev = points.at(-1);
      if (prev) {
        length += Math.hypot(x - prev.x, y - prev.y);
        path.lineTo(x, y);
      } else path.moveTo(x, y);
      points.push({ x, y });
    }
    if (length) result.push({ path, points, length });
  }
  return result;
}

function trace(c: Pen, lines: Stroke[], progress: number, total: number) {
  let left = total * progress;
  for (const { path, length, points } of lines) {
    if (left >= length) {
      c.stroke(path);
      left -= length;
      continue;
    }
    c.beginPath();
    c.moveTo(points[0].x, points[0].y);
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1], b = points[i];
      const d = Math.hypot(b.x - a.x, b.y - a.y);
      if (d > left) {
        const x = a.x + (b.x - a.x) * left / d, y = a.y + (b.y - a.y) * left / d;
        c.lineTo(x, y);
        c.stroke();
        return { x, y };
      }
      c.lineTo(b.x, b.y);
      left -= d;
    }
    break;
  }
}

export function grain(c: Pen) {
  const tile = document.createElement('canvas');
  tile.width = tile.height = 128;
  const pen = tile.getContext('2d')!;
  const dots = pen.createImageData(128, 128);
  let seed = 71;
  for (let i = 3; i < dots.data.length; i += 4) {
    seed = Math.imul(seed, 1664525) + 1013904223 | 0;
    dots.data[i] = ((seed >>> 0) / 4294967296) ** 4 * 202;
  }
  pen.putImageData(dots, 0, 0);
  return c.createPattern(tile, 'repeat')!;
}

// Local board coordinates are centred at (0, 0). A separate ink surface keeps
// grain and erasure off the painted scenery and lets us cache completed letters.
export function typeset(line: Line, next: number, maxWidth: number, options: Settings) {
  const sheet = document.createElement('canvas');
  sheet.width = Math.ceil(maxWidth * 2 + 48);
  sheet.height = 460;
  const c = sheet.getContext('2d')!;
  const pattern = grain(c);
  const family = lyricFontStack('"Ink Free", "KaiTi", "Kaiti SC", cursive', line.text, 'classroom');
  c.font = '100px ' + family;
  const chars = score(line, next).map((item, i) => {
    const paths = options.writing ? [] : strokes(item.text);
    const width = paths.length ? 1.04 : c.measureText(item.text).width / 100 + .025;
    const length = paths.reduce((sum, stroke) => sum + stroke.length, 0);
    return { ...item, paths, width, length, x: 0, y: 0, tilt: .038 * Math.sin(i * 37 + 1) };
  });
  const sum = (arr: typeof chars) => arr.reduce((s, g) => s + g.width, 0);
  const total = sum(chars);
  const sub = line.translation.trim();
  const height = sub ? 150 : 205;
  const rows = Math.min(3, Math.max(1, Math.ceil(total * 53 / maxWidth)));
  const groups: (typeof chars)[] = [];
  let first = 0;
  for (let r = 0; r < rows - 1; r++) {
    const target = sum(chars.slice(first)) / (rows - r);
    let cut = first + 1, best = Infinity, width = 0;
    for (let i = first; i < chars.length - 1; i++) {
      width += chars[i].width;
      const inside = /[a-z0-9]$/i.test(chars[i].text) && /^[a-z0-9]/i.test(chars[i + 1].text);
      const penalty = inside || /^[，。！？、,.!?]/.test(chars[i + 1].text) ? 2 : 0;
      const cost = Math.abs(width - target) + penalty;
      if (cost < best) { best = cost; cut = i + 1; }
    }
    groups.push(chars.slice(first, cut));
    first = cut;
  }
  groups.push(chars.slice(first));
  const size = Math.min(97 * options.size / 100, maxWidth / Math.max(.1, ...groups.map(sum)), height / (rows * 1.13));
  const center = sub ? -19 : 0;
  groups.forEach((group, r) => {
    let x = -sum(group) * size / 2;
    for (const g of group) {
      g.x = x + g.width * size / 2;
      g.y = center + (r - (rows - 1) / 2) * size * 1.13 + size * .022 * Math.sin(x * .74);
      x += g.width * size;
    }
  });
  const color = chalk[options.ink];
  const underline = Math.min(285, total * size * .51);
  const end = chars.reduce((last, g) => Math.max(last, g.end), line.timeMs);
  const origin = sheet.width / 4;
  c.scale(2, 2);
  c.translate(origin, 115);
  c.lineCap = c.lineJoin = 'round';
  c.textBaseline = 'middle';
  c.textAlign = 'center';

  function glyph(g: typeof chars[number], p: number, alpha: number) {
    if (!alpha || !g.text.trim()) return;
    c.save();
    c.translate(g.x, g.y);
    c.rotate(g.tilt);
    c.globalAlpha = alpha;
    c.fillStyle = c.strokeStyle = color;
    let tip: Point | undefined;
    if (g.paths.length) {
      c.scale(size, size);
      c.translate(-.5, -.5);
      c.lineWidth = Math.min(.064, .056 - g.paths.length * .00085 + .4 / size);
      const pt = trace(c, g.paths, p, g.length);
      if (pt) tip = { x: g.x + size * (pt.x - .5), y: g.y + size * (pt.y - .5) };
    } else {
      c.font = size + 'px ' + family;
      if (p < 1) {
        const w = g.width * size;
        c.beginPath();
        c.rect(-w / 2 - 4, -size, (w + 8) * p, size * 2);
        c.clip();
        tip = { x: g.x + w * (p - .5), y: g.y + size * Math.sin(p * 13) * .23 };
      }
      c.fillText(g.text, 0, 0);
    }
    c.restore();
    return tip;
  }

  const base = document.createElement('canvas');
  base.width = sheet.width;
  base.height = sheet.height;
  const cache = base.getContext('2d')!;
  let complete = -1;
  function draw(pen: Pen, ms: number, quiet: boolean) {
    const count = chars.findIndex(g => g.end > ms);
    const done = count < 0 ? chars.length : count;
    if (complete !== done) {
      c.clearRect(-origin, -115, origin * 2, 230);
      chars.forEach((g, i) => glyph(g, 1, i < done ? 1 : options.guide / 100));
      if (sub) {
        c.font = '31px ' + family;
        c.fillStyle = '#ffe5a0';
        c.fillText(sub, 0, Math.min(90, center + rows * size * .565 + 34), maxWidth);
      }
      cache.clearRect(0, 0, base.width, base.height);
      cache.drawImage(sheet, 0, 0);
      complete = done;
    }
    c.clearRect(-origin, -115, origin * 2, 230);
    c.drawImage(base, -origin, -115, origin * 2, 230);
    let tip: Point | undefined;
    for (let i = done; i < chars.length; i++) {
      const g = chars[i];
      if (g.start >= ms) continue;
      const p = clamp((ms - g.start) / Math.max(1, g.end - g.start));
      tip = glyph(g, p, 1) ?? tip;
    }
    if (!sub && rows === 1 && underline && options.doodles && ms >= end) {
      const p = quiet ? 1 : clamp((ms - end) / 360);
      c.save();
      c.translate(-underline * .5, size * .5 + 20);
      c.beginPath();
      c.rect(-2, -12, p * (underline + 36), 30);
      c.clip();
      c.strokeStyle = options.ink === 1 ? '#ffc1cf' : '#ffe493';
      c.lineWidth = 2.5;
      c.beginPath();
      c.moveTo(0, 3);
      c.quadraticCurveTo(underline * .48, -3, underline, 0);
      c.stroke();
      c.lineWidth = 1.4;
      c.beginPath();
      c.moveTo(underline * .28, 7);
      c.lineTo(underline * .93, 4);
      c.stroke();
      c.translate(underline + 17, 0);
      c.stroke(new Path2D('M0 -10 Q1 -1 8 0 Q1 1 0 10 Q-1 1 -8 0 Q-1 -1 0 -10'));
      c.restore();
    }
    c.save();
    c.globalCompositeOperation = 'destination-out';
    c.fillStyle = pattern;
    c.fillRect(-origin, -115, origin * 2, 230);
    // Start erasing just before the next line, after the final sung syllable.
    const eraseSpan = Math.min(310, (next - line.timeMs) * .14, next - end);
    if (!quiet && eraseSpan > 0 && next - ms < eraseSpan) {
      const edge = (1 - (next - ms) / eraseSpan) * (origin * 2 + 130) - origin;
      const wipe = c.createLinearGradient(edge - 130, 0, edge, 16);
      wipe.addColorStop(0, '#000');
      wipe.addColorStop(1, 'transparent');
      c.fillStyle = wipe;
      c.fillRect(-origin, -115, origin * 2, 230);
    }
    c.restore();
    pen.drawImage(sheet, -origin, -115, origin * 2, 230);
    if (tip && !quiet) {
      pen.save();
      pen.translate(tip.x, tip.y);
      pen.fillStyle = '#fff2b5';
      pen.shadowColor = '#ffe494';
      pen.shadowBlur = 8;
      pen.beginPath();
      pen.arc(0, 0, Math.max(2, size * .042), 0, Math.PI * 2);
      pen.fill();
      pen.shadowBlur = 0;
      for (let j = 0; j < 14; j++) {
        const age = (ms / 420 + j * .618) % 1;
        pen.globalAlpha = 1 - age;
        pen.fillRect(Math.sin(25 * j) * age * 26 - age * 13, age * age * 46 - age * (j % 5) * 5, 1.7, 1.7);
      }
      pen.restore();
    }
  }
  return { draw, end, compact: rows > 1 || !!sub || size > 113 };
}
