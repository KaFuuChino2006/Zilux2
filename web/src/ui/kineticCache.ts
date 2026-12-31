import type { Cell } from './kineticLayout';
import type { Poster } from './kineticScore';

type Context = CanvasRenderingContext2D;
const glyphBudget = 9_000_000;
const plateBudget = 5_000_000;
const platePosters = 3;

export function kineticCache() {
  const stamps = new Map<string, HTMLCanvasElement>();
  const plates = new Map<Poster | string, Map<string, HTMLCanvasElement>>();
  let pixels = 0;
  let platePixels = 0;
  let scale = 1;

  function dropPoster(line: Poster | string) {
    const layers = plates.get(line);
    if (!layers) return;
    for (const image of layers.values()) {
      platePixels -= image.width * image.height;
      image.width = 0;
    }
    plates.delete(line);
  }

  function clear() {
    for (const canvas of stamps.values()) canvas.width = 0;
    for (const line of Array.from(plates.keys())) dropPoster(line);
    stamps.clear();
    plates.clear();
    pixels = 0;
    platePixels = 0;
  }

  // Rasterize the ink once per glyph and colour state. The camera, spring and
  // karaoke transformations are applied when compositing the stamp.
  function glyph(g: Context, c: Cell, style: string, padding: number, paint: (target: Context) => void, split = 0) {
    const font = g.font;
    const width = Math.ceil(Math.max(160, c.width * 160) + padding * 2);
    const height = Math.ceil(185 + padding * 2);
    // Cache at the final glyph size, including headroom for a punch-in. A small
    // copy from an earlier sentence must never get reused for a headline.
    const resolution = Math.min(4, Math.max(1, Math.ceil(c.size * scale / 64) / 2), 2150 / width, 920 / height);
    const key = [font, c.text, width, height, resolution, style].join('|');
    let image = stamps.get(key);
    if (!image) {
      if (resolution < 0.45) {
        paint(g);
        return;
      }
      image = document.createElement('canvas');
      image.width = Math.ceil(width * resolution);
      image.height = Math.ceil(height * resolution);
      const target = image.getContext('2d');
      if (!target) {
        paint(g);
        return;
      }
      target.translate(image.width / 2, image.height / 2);
      target.scale(image.width / width, image.height / height);
      target.font = font;
      target.lineJoin = 'round';
      paint(target);
      pixels += image.width * image.height;
      while (pixels > glyphBudget && stamps.size) {
        const oldest = stamps.keys().next().value!;
        const old = stamps.get(oldest)!;
        pixels -= old.width * old.height;
        old.width = 0;
        stamps.delete(oldest);
      }
      stamps.set(key, image);
    } else {
      stamps.delete(key);
      stamps.set(key, image);
    }
    if (Math.abs(split) < 0.1) {
      g.drawImage(image, -width / 2, -height / 2, width, height);
    } else {
      const half = image.height / 2;
      g.drawImage(image, 0, 0, image.width, half, split - width / 2, -height / 2, width, height / 2 + 0.35);
      g.drawImage(image, 0, half, image.width, half, -split - width / 2, 0, width, height / 2);
    }
  }

  // Only dense screen dots need a bitmap. All contours, bars and accents are
  // drawn as vector paths after the camera transform.
  function plate(
    line: Poster | string,
    key: string,
    pixelWidth: number,
    pixelHeight: number,
    paint: (target: Context, width: number, height: number) => void,
  ) {
    let layers = plates.get(line);
    if (layers) {
      plates.delete(line);
      plates.set(line, layers);
    } else {
      layers = new Map();
      plates.set(line, layers);
    }
    const width = Math.max(1, Math.round(pixelWidth));
    const height = Math.max(1, Math.round(pixelHeight));
    const stamp = key + ':' + width + 'x' + height;
    let image = layers.get(stamp);
    if (!image) {
      image = document.createElement('canvas');
      image.width = width;
      image.height = height;
      const target = image.getContext('2d');
      if (!target) throw new Error('2D plate canvas unavailable');
      paint(target, width, height);
      layers.set(stamp, image);
      platePixels += width * height;
    }
    while (plates.size > platePosters || (platePixels > plateBudget && plates.size > 1)) {
      const oldest = plates.keys().next().value!;
      if (oldest === line) break;
      dropPoster(oldest);
    }
    return image;
  }

  function outline(g: Context, c: Cell, color: string, x: number, y: number, width: number) {
    g.save();
    g.translate(x - c.dx * 160, y - c.dy * 160);
    glyph(g, c, 'outline' + color + ':' + width, 10, (target) => {
      target.strokeStyle = color;
      target.lineWidth = width;
      target.strokeText(c.text, c.dx * 160, c.dy * 160);
    });
    g.restore();
  }
  return { glyph, plate, clear, outline, setScale(value: number) { scale = value; } };
}
