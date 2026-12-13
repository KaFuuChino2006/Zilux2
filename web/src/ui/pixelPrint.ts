import { lyricFontStack } from './lyricFont';
import { box, sheet, random, type Pen } from './pixelArt';
import type { Verse } from './pixelScore';
import { clamp, ease } from './candyScore';

const ink = '#211c42';
const paint = [
  ['#fffefa', '#eeefff', '#a8bafa', '#33285b'],
  ['#fff8bb', '#ffcf56', '#ff9248', '#5e2441'],
  ['#ffffff', '#fffde4', '#ffed89', '#912a38'],
  ['#edffff', '#8fffee', '#46d2ec', '#1e3068'],
];
function typeface(text: string, size: number) {
  return (
    (/[\u3000-\u9fff]/u.test(text) ? '500 ' : '700 ') +
    size +
    'px ' +
    lyricFontStack('"Microsoft YaHei", "Segoe UI", sans-serif', text, 'pixel')
  );
}

// Rasterise at a small native size, then snap the ink to a hard one-pixel mask.
// Each stamp contains four colour states with a bevel and a stepped drop shadow.
function stamp(text: string, size: number) {
  const pad = 6;
  const m = sheet(1, 1);
  const font = typeface(text, size);
  m.font = font;
  const length = Math.max(1, Math.ceil(m.measureText(text).width));
  const w = length + pad * 2,
    h = Math.ceil(size * 1.35) + pad * 2;
  m.canvas.width = w;
  m.canvas.height = h;
  m.font = font;
  m.fillStyle = '#fff';
  m.textBaseline = 'middle';
  m.fillText(text, pad, h / 2);
  const pixels = m.getImageData(0, 0, w, h);
  for (let i = 3; i < pixels.data.length; i += 4) pixels.data[i] = pixels.data[i] > 96 ? 255 : 0;
  m.putImageData(pixels, 0, 0);
  const atlas = sheet(w, h * (paint.length + 2));
  for (const [i, p] of paint.entries()) {
    const y = i * h;
    const face = sheet(w, h);
    face.drawImage(m.canvas, 0, 0);
    face.globalCompositeOperation = 'source-in';
    box(face, 0, 0, w, h, p[1]);
    face.globalCompositeOperation = 'source-atop';
    box(face, 0, 0, w, h * 0.39, p[0]);
    box(face, 0, h * 0.58, w, h, p[2]);
    const shadow = sheet(w, h);
    for (let j = -2; j <= 2; j++)
      for (let k = -2; k <= 2; k++)
        if (Math.abs(j) + Math.abs(k) < 4) {
          shadow.drawImage(m.canvas, j, k);
          shadow.drawImage(m.canvas, j + 1, k + 3);
        }
    shadow.globalCompositeOperation = 'source-in';
    box(shadow, 0, 0, w, h, ink);
    atlas.drawImage(shadow.canvas, 0, y);
    if (i === 0) {
      atlas.drawImage(shadow.canvas, 0, h * paint.length);
      box(shadow, 0, 0, w, h, '#514385');
      atlas.drawImage(shadow.canvas, 0, h * (paint.length + 1));
    }
    shadow.clearRect(0, 0, w, h);
    shadow.globalCompositeOperation = 'source-over';
    shadow.drawImage(m.canvas, 0, 0);
    shadow.globalCompositeOperation = 'source-in';
    box(shadow, 0, 0, w, h, p[3]);
    atlas.drawImage(shadow.canvas, 0, y + 1);
    atlas.drawImage(shadow.canvas, 1, y + 1);
    atlas.drawImage(face.canvas, 0, y);
    face.canvas.width = shadow.canvas.width = 0;
  }
  m.canvas.width = 0;
  return { image: atlas.canvas, w, h };
}

export function measureNote(text: string, meter: Pen) {
  meter.font = typeface(text, 40);
  return meter.measureText(text).width / 40;
}
export function compose(row: Verse, w: number, h: number, act: number, size: number) {
  const m = sheet(1, 1),
    base = act === 1 ? 42 : 38;
  const run = row.notes.map((n) => {
    m.font = typeface(n.text, base);
    const width = m.measureText(n.text).width / base;
    return { width, gap: n.gap ? 0.36 : 0 };
  });
  const step = act === 1 ? 0.135 : 0.17;
  const span = (from: number, to: number) =>
    run.slice(from, to).reduce((s, g, j) => s + g.width + (j ? step + g.gap : 0), 0);
  const total = span(0, run.length);
  const limit = w * 0.84;
  let font = (h * (row.title ? 0.128 : act === 1 ? 0.218 : act === 2 ? 0.118 : 0.147) * size) / 100;
  let cut = run.length;
  if (total * font > limit * (act === 1 ? 1.03 : 1.28) && run.length >= 2) {
    let d = Infinity,
      acc = 0;
    for (let i = 1; i < run.length; i++) {
      acc += run[i - 1].width + (i > 1 ? step + run[i - 1].gap : 0);
      const cost = Math.abs(total / 2 - acc) + (/^[\p{P}]/u.test(row.notes[i].text) ? 2 : 0);
      if (cost < d) {
        d = cost;
        cut = i;
      }
    }
  }
  const two = cut < run.length;
  const widest = Math.max(span(0, cut), span(cut, run.length));
  font = Math.min(font, limit / Math.max(0.1, widest), h * (two ? (act === 0 ? 0.126 : 0.157) : 0.24));
  const mid = h * (act === 2 ? 0.41 : act === 1 ? 0.48 : 0.51);
  const dy = font * (act === 0 ? 2.14 : 1.35);
  const baseY = mid - (two ? dy / 2 : 0);
  let x = 0;
  const glyphs = run.map((g, i) => {
    const second = i >= cut;
    if (i === 0 || i === cut) x = (w - span(i, second ? run.length : cut) * font) / 2;
    else x += (step + g.gap) * font;
    const cx = x + (g.width * font) / 2;
    x += g.width * font;
    const wave = act === 0 ? Math.round(Math.sin(i * 1.18 + row.index) * font * (two ? 0.075 : 0.18)) : 0;
    const y = baseY + (second ? dy : 0) + wave;
    return { x: cx, y, width: g.width * font, top: y - font * 0.45, second };
  });
  const floor = mid + (two ? dy * 0.5 : 0) + font * (act === 0 ? 0.91 : 0.75);
  return { glyphs, font, base, act, floor, two };
}
export type Layout = ReturnType<typeof compose>;
export function printer() {
  const cache = new Map<string, ReturnType<typeof stamp>>();
  function draw(
    c: Pen,
    text: string,
    x: number,
    y: number,
    size: number,
    base: number,
    state: number,
    scatter: number,
    seed: number,
    kind: number,
  ) {
    const key = base + ':' + text;
    let tile = cache.get(key);
    if (!tile) {
      if (cache.size >= 180) {
        const old = cache.keys().next().value!;
        cache.get(old)!.image.width = 0;
        cache.delete(old);
      }
      tile = stamp(text, base);
      cache.set(key, tile);
    }
    const { image, w, h } = tile;
    const scale = size / base;
    x = Math.round(x - (w * scale) / 2);
    y = Math.round(y - (h * scale) / 2);
    if (scatter <= 0) {
      c.drawImage(image, 0, h * state, w, h, x, y, Math.round(w * scale), Math.round(h * scale));
      return;
    }
    if (scatter >= 1) return;
    const rng = random(seed * 433);
    const prev = c.globalAlpha;
    for (let j = 0; j < h; j += 6)
      for (let i = 0; i < w; i += 6) {
        const f = ease(scatter * 1.32 - rng() * 0.32);
        const dx = (rng() - 0.5) * size * (kind === 1 ? 3 : 0.68);
        const dy = (kind === 1 ? rng() - 0.5 : kind === 2 ? -rng() : rng()) * size * 2.4;
        c.globalAlpha = prev * (1 - clamp(f * 1.5 - 0.5));
        const a = Math.min(w, i + 6),
          b = Math.min(h, j + 6);
        c.drawImage(
          image,
          i,
          state * h + j,
          a - i,
          b - j,
          x + Math.round(i * scale + dx * f),
          y + Math.round(j * scale + dy * f),
          Math.round(a * scale) - Math.round(i * scale),
          Math.round(b * scale) - Math.round(j * scale),
        );
      }
    c.globalAlpha = prev;
  }
  function clear() {
    cache.forEach((v) => (v.image.width = 0));
    cache.clear();
  }
  return { draw, clear };
}
