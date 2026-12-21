// Automatic ink (text/icon) contrast for every liquid-glass surface.
//
// The glass itself stays untouched: we sample what is actually behind each
// visible surface (smartphone-sized HTML/CSS backdrop estimate, readable
// canvas/media pixels when available), compose its base tint, and flip the
// local semantic colour tokens when dark ink would win or lose legibility.

type RGB = [number, number, number];
type InkMode = 'light' | 'dark';

// 自动墨色只需要跟随背景缓慢变化：滚动/背景切换/歌词图片变化统一等下一次
// 3 秒周期采样，不再现场读取画布或图片像素。只有新挂载玻璃、主题切换等
// 离散的界面变化才允许在短暂合并后补采一次，避免新面板出现明显错色。
const INK_SCAN_INTERVAL_MS = 3000;
const INK_URGENT_GAP_MS = 450;
const LIGHT_INK_LUM = 0.90;
const DARK_INK_LUM = 0.012;
const INK_ANIM_MS = 620;
const INK_HOLD_MS = 520;
const INK_EASE = 'cubic-bezier(.22,.61,.36,1)';
const accentOriginals = new WeakMap<HTMLElement, Record<string, string>>();
const inkAnimations = new WeakMap<HTMLElement, Animation>();
const inkFlipAt = new WeakMap<HTMLElement, number>();
const BG_IMAGE_CACHE_LIMIT = 32;
const BG_GRID = 64;
const bgImageGrids = new Map<string, ImageGrid | 'pending' | null>();

interface ImageGrid {
  w: number;
  h: number;
  natW: number;
  natH: number;
  data: Uint8ClampedArray;
}

// Registered with @property in liquid-glass.css so Web Animations can
// interpolate these tokens smoothly when the local ink mode flips.
const ANIMATED_TOKENS = [
  '--glass-tint',
  '--text', '--text-soft', '--muted', '--line', '--line-strong',
  '--overlay-rgb', '--ink-rgb',
  '--surface', '--surface-strong', '--surface-hover',
  '--panel', '--panel-solid', '--panel-strong', '--panel-raised', '--rail-bg',
  '--lens-line', '--lens-edge',
  '--accent', '--accent-strong', '--accent-soft', '--accent-contrast',
  '--glass-note-bg', '--glass-note-line',
  '--glass-src-netease', '--glass-src-netease-bg',
  '--glass-src-qq', '--glass-src-qq-bg',
  '--glass-src-kugou', '--glass-src-kugou-bg',
] as const;

let started = false;
let interval = 0;
let bindings: AbortController | null = null;
let timer = 0;
let timerAt = 0;
let lastScan = 0;
let rootObserver: MutationObserver | null = null;
let documentObserver: MutationObserver | null = null;
let lyricsObserver: MutationObserver | null = null;
let observedLyricsView: HTMLElement | null = null;

// 画布/视频采样回读复用同一块 4×4 暂存画布，并且同一轮 refreshGlassInk 里同一个
// 媒体元素只读一次：以前每个玻璃面、每个采样点都 document.createElement('canvas')
// 再 drawImage + getImageData，12 个玻璃面 5 个采样点就会反复强制 GPU 同步。
const MEDIA_READBACK_SIZE = 4;
let readbackContext: CanvasRenderingContext2D | null = null;
let readbackAttempted = false;
let scanMediaCache = new Map<Element, Map<string, RGB | null>>();
// 不保留 drawing buffer 的 WebGL 画布合成后已清空，读回只会卡住主线程并得到全透明，
// 直接按「不可用」处理（与原先读到全透明后回退 CSS 背景的结果一致）。按画布缓存探测结果。
const opaqueCanvasCache = new WeakMap<HTMLCanvasElement, boolean>();

function readbackScratch(): CanvasRenderingContext2D | null {
  if (readbackAttempted) return readbackContext;
  readbackAttempted = true;
  try {
    const canvas = document.createElement('canvas');
    canvas.width = MEDIA_READBACK_SIZE;
    canvas.height = MEDIA_READBACK_SIZE;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (ctx) {
      readbackContext = ctx;
    }
  } catch {
    readbackContext = null;
  }
  return readbackContext;
}

/**
 * 没有 preserveDrawingBuffer 的 WebGL 画布在合成之后读回必为空。
 * 查询已有上下文类型不会新建 2D 上下文；只有真正碰过 WebGL 的画布才会拿到 context。
 */
function skipsCanvasReadback(el: HTMLCanvasElement): boolean {
  const cached = opaqueCanvasCache.get(el);
  if (cached !== undefined) return cached;
  let skip = false;
  try {
    const gl = (el.getContext('webgl2') ?? el.getContext('webgl')) as WebGL2RenderingContext | WebGLRenderingContext | null;
    if (gl) {
      const attributes = gl.getContextAttributes();
      skip = !(attributes && attributes.preserveDrawingBuffer);
    }
  } catch {
    skip = false;
  }
  opaqueCanvasCache.set(el, skip);
  return skip;
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

function parseCssColor(input: string): { rgb: RGB; alpha: number } | null {
  if (!input) return null;
  const value = input.trim().toLowerCase();
  const hex = value.match(/^#([0-9a-f]{3,8})$/i);
  if (hex) {
    const raw = hex[1];
    if (raw.length === 3 || raw.length === 4) {
      const r = parseInt(raw[0] + raw[0], 16);
      const g = parseInt(raw[1] + raw[1], 16);
      const b = parseInt(raw[2] + raw[2], 16);
      const a = raw.length === 4 ? parseInt(raw[3] + raw[3], 16) / 255 : 1;
      return { rgb: [r, g, b], alpha: a };
    }
    if (raw.length === 6 || raw.length === 8) {
      const r = parseInt(raw.slice(0, 2), 16);
      const g = parseInt(raw.slice(2, 4), 16);
      const b = parseInt(raw.slice(4, 6), 16);
      const a = raw.length === 8 ? parseInt(raw.slice(6, 8), 16) / 255 : 1;
      return { rgb: [r, g, b], alpha: a };
    }
  }
  const rgb = value.match(/rgba?\(([^)]+)\)/i);
  if (rgb) {
    const parts = rgb[1].split(/[\s,/]+/).filter(Boolean);
    if (parts.length >= 3) {
      const parse = (part: string) => part.endsWith('%') ? parseFloat(part) * 2.55 : parseFloat(part);
      let alpha = parts[3] !== undefined ? (parts[3].endsWith('%') ? parseFloat(parts[3]) / 100 : parseFloat(parts[3])) : 1;
      if (!Number.isFinite(alpha)) alpha = 1;
      return {
        rgb: [clampByte(parse(parts[0])), clampByte(parse(parts[1])), clampByte(parse(parts[2]))],
        alpha: clamp01(alpha),
      };
    }
  }
  return null;
}

function clampByte(v: number): number {
  return Math.max(0, Math.min(255, Math.round(v)));
}

function mixRgb(a: RGB, b: RGB, t: number): RGB {
  const k = clamp01(t);
  return [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];
}

function toLinear(channel: number): number {
  const c = channel / 255;
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function relativeLuminance(rgb: RGB): number {
  return 0.2126 * toLinear(rgb[0]) + 0.7152 * toLinear(rgb[1]) + 0.0722 * toLinear(rgb[2]);
}

function toHex(rgb: RGB): string {
  return '#' + rgb.map((v) => clampByte(v).toString(16).padStart(2, '0')).join('');
}

function contrast(inkLum: number, surfaceLum: number): number {
  return (Math.max(inkLum, surfaceLum) + 0.05) / (Math.min(inkLum, surfaceLum) + 0.05);
}

function averageGradientColors(backgroundImage: string): { rgb: RGB; alpha: number } | null {
  if (!backgroundImage || backgroundImage === 'none') return null;
  const tokens = backgroundImage.match(/rgba?\([^)]*\)|#[0-9a-f]{3,8}/gi);
  if (!tokens || !tokens.length) return null;
  let r = 0;
  let g = 0;
  let b = 0;
  let sumA = 0;
  let maxA = 0;
  let count = 0;
  for (const token of tokens) {
    const parsed = parseCssColor(token);
    if (!parsed || parsed.alpha < 0.04) continue;
    r += parsed.rgb[0];
    g += parsed.rgb[1];
    b += parsed.rgb[2];
    sumA += parsed.alpha;
    maxA = Math.max(maxA, parsed.alpha);
    count += 1;
  }
  if (!count) return null;
  return {
    rgb: [r / count, g / count, b / count],
    alpha: clamp01(Math.max(sumA / count, maxA) * 0.9),
  };
}

function themeFallback(): RGB {
  const root = document.documentElement;
  const bg = parseCssColor(getComputedStyle(root).getPropertyValue('--bg'))
    ?? parseCssColor(getComputedStyle(document.body).backgroundColor);
  if (bg && bg.alpha > 0.4) return bg.rgb;
  return document.documentElement.dataset.theme === 'dark' ? [8, 9, 12] : [255, 255, 255];
}

function cssBackgroundUrl(backgroundImage: string): string | null {
  const match = backgroundImage.match(/url\(\s*(?:"([^"]+)"|'([^']+)'|([^)]+))\s*\)/i);
  if (!match) return null;
  return (match[1] || match[2] || match[3] || '').trim() || null;
}

// CSS cover backgrounds / full-bleed <img> layers are painted behind
// pointer-events:none layers and can be cross-origin from the app origin, so
// they never show up in elementsFromPoint as readable pixels. Decode each URL
// once into a small colour grid (not one global mean) so every glass surface
// can look up the colour at its own position.
function sampleGridAt(grid: ImageGrid, u: number, v: number): RGB {
  const cx = Math.max(0, Math.min(grid.w - 1, Math.floor(clamp01(u) * grid.w)));
  const cy = Math.max(0, Math.min(grid.h - 1, Math.floor(clamp01(v) * grid.h)));
  let r = 0;
  let g = 0;
  let b = 0;
  let count = 0;
  for (let dy = -2; dy <= 2; dy += 1) {
    const y = Math.max(0, Math.min(grid.h - 1, cy + dy));
    for (let dx = -2; dx <= 2; dx += 1) {
      const x = Math.max(0, Math.min(grid.w - 1, cx + dx));
      const i = (y * grid.w + x) * 4;
      if (grid.data[i + 3] < 12) continue;
      r += grid.data[i];
      g += grid.data[i + 1];
      b += grid.data[i + 2];
      count += 1;
    }
  }
  return count ? [r / count, g / count, b / count] : [128, 128, 128];
}

function rememberBackgroundGrid(url: string): ImageGrid | null {
  if (!url) return null;
  const cached = bgImageGrids.get(url);
  if (cached === 'pending') return null;
  if (cached !== undefined) return cached;
  if (bgImageGrids.size >= BG_IMAGE_CACHE_LIMIT) bgImageGrids.clear();
  bgImageGrids.set(url, 'pending');
  let triedPlain = false;
  const commit = (image: HTMLImageElement): void => {
    let grid: ImageGrid | null = null;
    try {
      if (image.naturalWidth && image.naturalHeight) {
        const canvas = document.createElement('canvas');
        canvas.width = BG_GRID;
        canvas.height = BG_GRID;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (ctx) {
          ctx.drawImage(image, 0, 0, BG_GRID, BG_GRID);
          grid = {
            w: BG_GRID,
            h: BG_GRID,
            natW: image.naturalWidth,
            natH: image.naturalHeight,
            data: ctx.getImageData(0, 0, BG_GRID, BG_GRID).data,
          };
        }
      }
    } catch {
      grid = null;
    }
    bgImageGrids.set(url, grid);
    requestGlassInkRefresh(80);
  };
  const load = (anonymous: boolean): void => {
    const image = new Image();
    if (anonymous) image.crossOrigin = 'anonymous';
    image.onload = () => commit(image);
    image.onerror = () => {
      if (anonymous && !triedPlain && !/^(data|blob):/i.test(url)) {
        triedPlain = true;
        load(false);
        return;
      }
      bgImageGrids.set(url, null);
      requestGlassInkRefresh(80);
    };
    image.src = url;
  };
  load(!/^(data|blob):/i.test(url));
  return null;
}

function positionFraction(
  raw: string | undefined,
  container: number,
  drawn: number,
): number {
  const first = (raw || '50%').trim().split(/[\s,]+/)[0] || '50%';
  const lower = first.toLowerCase();
  if (lower === 'left' || lower === 'top') return 0;
  if (lower === 'right' || lower === 'bottom') return 1;
  if (lower === 'center') return 0.5;
  if (first.endsWith('%')) {
    const value = parseFloat(first) / 100;
    return Number.isFinite(value) ? value : 0.5;
  }
  if (first.endsWith('px')) {
    const diff = container - drawn;
    const value = parseFloat(first);
    return Number.isFinite(value) && Math.abs(diff) > 0.5 ? value / diff : 0.5;
  }
  return 0.5;
}

function backgroundFit(size: string): 'cover' | 'contain' | 'fill' {
  const value = (size || '').toLowerCase();
  if (value.includes('contain')) return 'contain';
  if (value.includes('fill') || value.includes('100%')) return 'fill';
  return 'cover';
}

function objectFit(value: string): 'cover' | 'contain' | 'fill' {
  const fit = (value || '').toLowerCase();
  if (fit === 'contain' || fit === 'scale-down') return 'contain';
  if (fit === 'fill') return 'fill';
  return 'cover';
}

function imagePointColor(
  grid: ImageGrid,
  w: number,
  h: number,
  px: number,
  py: number,
  fit: 'cover' | 'contain' | 'fill',
  posX: string | undefined,
  posY: string | undefined,
): RGB | null {
  const iw = grid.natW || grid.w;
  const ih = grid.natH || grid.h;
  let dw = w;
  let dh = h;
  if (fit !== 'fill') {
    const scale = fit === 'contain'
      ? Math.min(w / iw, h / ih)
      : Math.max(w / iw, h / ih);
    dw = iw * scale;
    dh = ih * scale;
  }
  const ox = (w - dw) * positionFraction(posX, w, dw);
  const oy = (h - dh) * positionFraction(posY, h, dh);
  const u = (px - ox) / Math.max(1, dw);
  const v = (py - oy) / Math.max(1, dh);
  if (u < -0.01 || u > 1.01 || v < -0.01 || v > 1.01) return null;
  return sampleGridAt(grid, u, v);
}

function pointInElement(
  el: HTMLElement,
  cs: CSSStyleDeclaration,
  x: number,
  y: number,
): { w: number; h: number; px: number; py: number } | null {
  const rect = el.getBoundingClientRect();
  if (x < rect.left - 0.5 || x > rect.right + 0.5 || y < rect.top - 0.5 || y > rect.bottom + 0.5) return null;
  const w = el.offsetWidth || rect.width;
  const h = el.offsetHeight || rect.height;
  if (w < 1 || h < 1) return null;
  let sx = 1;
  let sy = 1;
  const transform = cs.transform;
  if (transform && transform !== 'none') {
    const matrix2d = transform.match(/^matrix\(([^)]+)\)$/);
    const matrix3d = transform.match(/^matrix3d\(([^)]+)\)$/);
    const parts = (matrix2d ?? matrix3d)?.[1].split(',').map((part) => parseFloat(part));
    if (parts && parts.length >= 6) {
      if (matrix2d) {
        sx = Math.hypot(parts[0], parts[1]) || 1;
        sy = Math.hypot(parts[2], parts[3]) || 1;
      } else if (parts.length >= 16) {
        sx = Math.hypot(parts[0], parts[1], parts[2]) || 1;
        sy = Math.hypot(parts[4], parts[5], parts[6]) || 1;
      }
    }
  }
  const cx = rect.left + rect.width / 2;
  const cy = rect.top + rect.height / 2;
  const px = w / 2 + (x - cx) / sx;
  const py = h / 2 + (y - cy) / sy;
  if (px < -1 || py < -1 || px > w + 1 || py > h + 1) return null;
  return { w, h, px, py };
}

function sampleElementBackgroundAt(
  el: HTMLElement,
  cs: CSSStyleDeclaration,
  x: number,
  y: number,
): RGB | null {
  const url = cssBackgroundUrl(cs.backgroundImage);
  if (!url) return null;
  const pt = pointInElement(el, cs, x, y);
  if (!pt) return null;
  const grid = rememberBackgroundGrid(url);
  if (!grid) return null;
  return imagePointColor(
    grid,
    pt.w,
    pt.h,
    pt.px,
    pt.py,
    backgroundFit(cs.backgroundSize),
    cs.backgroundPositionX,
    cs.backgroundPositionY,
  );
}

interface AppBgLayerInfo {
  url: string;
  opacity: number;
  brightness: number;
  el: HTMLElement;
  cs: CSSStyleDeclaration;
}

interface AppBgFrame {
  rect: DOMRect;
  groupOpacity: number;
  overlay: { rgb: RGB; alpha: number } | null;
  layers: AppBgLayerInfo[];
}

function readAppBackground(): AppBgFrame | null {
  const app = document.querySelector<HTMLElement>('.app.is-app-bg');
  if (!app) return null;
  const bg = app.querySelector<HTMLElement>('.app-bg');
  if (!bg) return null;
  const cs = getComputedStyle(bg);
  if (cs.display === 'none' || Number(cs.opacity) < 0.04) return null;
  const rect = bg.getBoundingClientRect();
  const layers: AppBgLayerInfo[] = [];
  for (const fade of bg.querySelectorAll<HTMLElement>('.app-bg-fade')) {
    const fadeAlpha = Number(getComputedStyle(fade).opacity);
    if (!(fadeAlpha > 0.03)) continue;
    const layer = fade.querySelector<HTMLElement>('.app-bg-layer');
    if (!layer) continue;
    const layerStyle = getComputedStyle(layer);
    if (layerStyle.display === 'none') continue;
    const layerOpacity = Number(layerStyle.opacity);
    const alpha = clamp01((Number.isFinite(layerOpacity) ? layerOpacity : 1) * fadeAlpha);
    if (alpha < 0.03) continue;
    const url = cssBackgroundUrl(layerStyle.backgroundImage);
    if (!url) continue;
    const brightness = layerStyle.filter.match(/brightness\(([\d.]+)\)/);
    layers.push({
      url,
      opacity: alpha,
      brightness: brightness ? Math.max(0, Number(brightness[1])) : 1,
      el: layer,
      cs: layerStyle,
    });
  }
  const overlay = parseCssColor(getComputedStyle(bg, '::after').backgroundColor);
  const groupOpacity = Number(cs.opacity);
  return {
    rect,
    groupOpacity: Number.isFinite(groupOpacity) ? clamp01(groupOpacity) : 1,
    overlay: overlay && overlay.alpha > 0.02 ? overlay : null,
    layers,
  };
}

function backgroundAtPoint(
  x: number,
  y: number,
  bg: AppBgFrame,
  base: RGB,
): RGB {
  let color = base;
  for (const layer of bg.layers) {
    const sample = sampleElementBackgroundAt(layer.el, layer.cs, x, y);
    if (!sample) continue;
    const adjusted: RGB = [
      sample[0] * layer.brightness,
      sample[1] * layer.brightness,
      sample[2] * layer.brightness,
    ];
    color = mixRgb(color, adjusted, layer.opacity);
  }
  if (bg.overlay) color = mixRgb(color, bg.overlay.rgb, bg.overlay.alpha);
  return mixRgb(base, color, bg.groupOpacity);
}

function resolveElementColor(
  el: Element,
  baseColor: RGB = themeFallback(),
  x = 0,
  y = 0,
): RGB | null {
  const layers: Array<{ rgb: RGB; alpha: number }> = [];
  let covered = 0;
  let node: Element | null = el;
  let guard = 0;
  while (node && guard++ < 12 && covered < 0.88) {
    // The app shell itself is just the final fallback; stepping past it would
    // ignore the painted cover background layers behind the glass.
    if (node === document.body || node === document.documentElement || node.classList.contains('app')) break;
    const cs = getComputedStyle(node);
    if (cs.display === 'none' || cs.visibility === 'hidden') {
      node = node.parentElement;
      continue;
    }
    const opacity = Number(cs.opacity);
    if (Number.isFinite(opacity) && opacity < 0.05) {
      node = node.parentElement;
      continue;
    }
    const bg = parseCssColor(cs.backgroundColor);
    if (bg && bg.alpha > 0.02) {
      const a = clamp01(bg.alpha * (Number.isFinite(opacity) ? opacity : 1));
      if (a > 0.02) {
        layers.push({ rgb: bg.rgb, alpha: a });
        covered = covered + a * (1 - covered);
      }
    }
    if (covered < 0.86 && cs.backgroundImage && cs.backgroundImage.includes('url(') && node instanceof HTMLElement) {
      const sampled = sampleElementBackgroundAt(node, cs, x, y);
      if (sampled) {
        const a = clamp01(Number.isFinite(opacity) ? opacity : 1);
        layers.push({ rgb: sampled, alpha: a });
        covered = 1;
        break;
      }
    }
    if (covered < 0.86 && cs.backgroundImage && cs.backgroundImage !== 'none' && !cs.backgroundImage.includes('url(')) {
      const grad = averageGradientColors(cs.backgroundImage);
      if (grad) {
        const a = clamp01(grad.alpha * (Number.isFinite(opacity) ? opacity : 1) * 1.15);
        if (a > 0.04) {
          layers.push({ rgb: grad.rgb, alpha: a });
          covered = covered + a * (1 - covered);
        }
      }
    }
    node = node.parentElement;
  }
  if (!layers.length) return null;
  let color = baseColor;
  for (let i = layers.length - 1; i >= 0; i -= 1) {
    color = mixRgb(color, layers[i].rgb, layers[i].alpha);
  }
  return color;
}

function mediaColorAt(el: Element, x: number, y: number, cache: Map<Element, Map<string, RGB | null>> = scanMediaCache): RGB | null {
  if (el instanceof HTMLImageElement) {
    if (!el.complete || !el.naturalWidth) return null;
    const src = el.currentSrc || el.src;
    if (!src) return null;
    const grid = rememberBackgroundGrid(src);
    if (!grid) return null;
    const cs = getComputedStyle(el);
    const pt = pointInElement(el, cs, x, y);
    if (!pt) return null;
    const pos = (cs.objectPosition || '50% 50%').trim().split(/\s+/);
    return imagePointColor(
      grid,
      pt.w,
      pt.h,
      pt.px,
      pt.py,
      objectFit(cs.objectFit || 'fill'),
      pos[0],
      pos[1] || '50%',
    );
  }
  if (!(el instanceof HTMLCanvasElement || el instanceof HTMLVideoElement)) return null;
  // 无 preserveDrawingBuffer 的 WebGL 画布合成后已清空：跳过昂贵的同步回读，
  // 让上层像读到透明像素一样回退到 CSS 背景。
  if (el instanceof HTMLCanvasElement && skipsCanvasReadback(el)) return null;
  const iw = el instanceof HTMLCanvasElement ? el.width : el.videoWidth;
  const ih = el instanceof HTMLCanvasElement ? el.height : el.videoHeight;
  if (!iw || !ih) return null;
  if (el instanceof HTMLVideoElement && el.readyState < 2) return null;
  try {
    const cs = getComputedStyle(el);
    const pt = pointInElement(el, cs, x, y);
    if (!pt) return null;
    const fit = objectFit(cs.objectFit || 'fill');
    let dw = pt.w;
    let dh = pt.h;
    if (fit !== 'fill') {
      const scale = fit === 'contain' ? Math.min(pt.w / iw, pt.h / ih) : Math.max(pt.w / iw, pt.h / ih);
      dw = iw * scale;
      dh = ih * scale;
    }
    const pos = (cs.objectPosition || '50% 50%').trim().split(/\s+/);
    const ox = (pt.w - dw) * positionFraction(pos[0], pt.w, dw);
    const oy = (pt.h - dh) * positionFraction(pos[1], pt.h, dh);
    const u = (pt.px - ox) / Math.max(1, dw);
    const v = (pt.py - oy) / Math.max(1, dh);
    if (u < 0 || u > 1 || v < 0 || v > 1) return null;
    const sx = Math.max(0, Math.min(iw - 1, Math.floor(u * iw)));
    const sy = Math.max(0, Math.min(ih - 1, Math.floor(v * ih)));
    const sw = Math.max(1, Math.min(8, Math.round(iw * 0.02)));
    const sh = Math.max(1, Math.min(8, Math.round(ih * 0.02)));
    const sx0 = Math.max(0, Math.min(iw - sw, sx - (sw >> 1)));
    const sy0 = Math.max(0, Math.min(ih - sh, sy - (sh >> 1)));
    const regionKey = `${sx0},${sy0},${sw},${sh}`;
    const seen = cache.get(el);
    if (seen && seen.has(regionKey)) return seen.get(regionKey) ?? null;
    const remember = (value: RGB | null): RGB | null => {
      let bucket = cache.get(el);
      if (!bucket) {
        bucket = new Map();
        cache.set(el, bucket);
      }
      bucket.set(regionKey, value);
      return value;
    };
    const ctx = readbackScratch();
    if (!ctx) return null;
    ctx.drawImage(el as CanvasImageSource, sx0, sy0, sw, sh, 0, 0, 4, 4);
    const pixels = ctx.getImageData(0, 0, 4, 4).data;
    let r = 0;
    let g = 0;
    let b = 0;
    let alpha = 0;
    let count = 0;
    let maxChannel = 0;
    let minChannel = 255;
    for (let i = 0; i < pixels.length; i += 4) {
      const a = pixels[i + 3];
      if (a < 12) continue;
      r += pixels[i];
      g += pixels[i + 1];
      b += pixels[i + 2];
      alpha += a;
      count += 1;
      maxChannel = Math.max(maxChannel, pixels[i], pixels[i + 1], pixels[i + 2]);
      minChannel = Math.min(minChannel, pixels[i], pixels[i + 1], pixels[i + 2]);
    }
    if (!count) return remember(null);
    const avgAlpha = alpha / count / 255;
    // A WebGL canvas without preserveDrawingBuffer reads back as transparent
    // or zero-black. Treat it as unavailable and fall through to CSS behind.
    if (avgAlpha <= 0.03 || (maxChannel === 0 && minChannel === 0)) return remember(null);
    return remember([r / count / avgAlpha, g / count / avgAlpha, b / count / avgAlpha]);
  } catch {
    return null;
  }
}

function opacityOf(cs: CSSStyleDeclaration): number {
  const value = Number(cs.opacity);
  return Number.isFinite(value) ? clamp01(value) : 1;
}

function layerVisible(cs: CSSStyleDeclaration): boolean {
  return cs.display !== 'none' && cs.visibility !== 'hidden' && opacityOf(cs) > 0.04;
}

function cssFilterColor(input: RGB, filter: string): RGB {
  let color: RGB = [input[0], input[1], input[2]];
  if (!filter || filter === 'none') return color;
  const re = /(brightness|contrast|saturate|grayscale|invert)\(([^)]+)\)/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(filter))) {
    const raw = match[2].trim();
    const amount = raw.endsWith('%') ? parseFloat(raw) / 100 : parseFloat(raw);
    if (!Number.isFinite(amount)) continue;
    const kind = match[1].toLowerCase();
    if (kind === 'brightness') {
      color = [color[0] * amount, color[1] * amount, color[2] * amount];
    } else if (kind === 'contrast') {
      color = [
        (color[0] - 127.5) * amount + 127.5,
        (color[1] - 127.5) * amount + 127.5,
        (color[2] - 127.5) * amount + 127.5,
      ];
    } else if (kind === 'saturate') {
      const lum = 0.2126 * color[0] + 0.7152 * color[1] + 0.0722 * color[2];
      color = [
        lum + (color[0] - lum) * amount,
        lum + (color[1] - lum) * amount,
        lum + (color[2] - lum) * amount,
      ];
    } else if (kind === 'grayscale') {
      const f = clamp01(amount);
      const lum = 0.2126 * color[0] + 0.7152 * color[1] + 0.0722 * color[2];
      color = [
        color[0] + (lum - color[0]) * f,
        color[1] + (lum - color[1]) * f,
        color[2] + (lum - color[2]) * f,
      ];
    } else if (kind === 'invert') {
      const f = clamp01(amount);
      color = [
        color[0] + (255 - color[0] * 2) * f,
        color[1] + (255 - color[1] * 2) * f,
        color[2] + (255 - color[2] * 2) * f,
      ];
    }
  }
  return [clampByte(color[0]), clampByte(color[1]), clampByte(color[2])];
}

function lyricsPaletteColor(view: HTMLElement): RGB | null {
  const cs = getComputedStyle(view);
  let sum: RGB = [0, 0, 0];
  let count = 0;
  for (let i = 1; i <= 4; i += 1) {
    const raw = cs.getPropertyValue(`--lyrics-ink-palette-${i}`).trim();
    if (!raw) continue;
    const parsed = parseCssColor(raw);
    if (!parsed) continue;
    sum = [sum[0] + parsed.rgb[0], sum[1] + parsed.rgb[1], sum[2] + parsed.rgb[2]];
    count += 1;
  }
  if (!count) return null;
  return [sum[0] / count, sum[1] / count, sum[2] / count];
}

function baseAtPoint(x: number, y: number, scan: InkScan): RGB {
  const bg = scan.background;
  if (!bg) return scan.base;
  const inside = x >= bg.rect.left && x <= bg.rect.right && y >= bg.rect.top && y <= bg.rect.bottom;
  return inside ? backgroundAtPoint(x, y, bg, scan.base) : scan.base;
}

function styledLayerColor(
  el: Element,
  x: number,
  y: number,
  mediaCache: Map<Element, Map<string, RGB | null>>,
): { rgb: RGB; alpha: number } | null {
  const cs = getComputedStyle(el);
  if (!layerVisible(cs)) return null;
  const raw = mediaColorAt(el, x, y, mediaCache);
  if (!raw) return null;
  return { rgb: cssFilterColor(raw, cs.filter), alpha: opacityOf(cs) };
}

function amStageBackdropAt(
  stage: HTMLElement,
  x: number,
  y: number,
  base: RGB,
  mediaCache: Map<Element, Map<string, RGB | null>>,
  palette: RGB | null,
): RGB {
  let color = base;
  const bg = stage.querySelector<HTMLElement>('.am-bg');
  if (bg) {
    const cs = getComputedStyle(bg);
    if (layerVisible(cs)) {
      const solid = parseCssColor(cs.backgroundColor);
      if (solid && solid.alpha > 0.01) color = mixRgb(color, solid.rgb, clamp01(solid.alpha * opacityOf(cs)));
      const grad = averageGradientColors(cs.backgroundImage);
      if (grad) color = mixRgb(color, grad.rgb, clamp01(grad.alpha * opacityOf(cs)));
    }
  }
  let sampledArt = false;
  for (const el of stage.querySelectorAll<HTMLElement>('.am-bg-art')) {
    if (el.closest('.liquid-glass')) continue;
    const layer = styledLayerColor(el, x, y, mediaCache);
    if (!layer) continue;
    sampledArt = true;
    color = mixRgb(color, layer.rgb, layer.alpha);
  }
  // Blanket wash / haze layers sit between the artwork and the stage text.
  for (const el of stage.querySelectorAll<HTMLElement>('.am-wash, .am-veil, .am-glow')) {
    const cs = getComputedStyle(el);
    if (!layerVisible(cs)) continue;
    const alpha = opacityOf(cs);
    const grad = averageGradientColors(cs.backgroundImage);
    if (grad) {
      color = mixRgb(color, grad.rgb, clamp01(grad.alpha * alpha));
      continue;
    }
    const solid = parseCssColor(cs.backgroundColor);
    if (solid && solid.alpha > 0.01) color = mixRgb(color, solid.rgb, clamp01(solid.alpha * alpha));
  }
  if (!sampledArt) {
    const fallback: RGB = palette ? mixRgb(palette, [15, 18, 27], 0.76) : [16, 19, 26];
    color = mixRgb(color, fallback, 0.94);
  }
  return color;
}

function lyricsStageColorAt(
  stage: HTMLElement,
  x: number,
  y: number,
  base: RGB,
  mediaCache: Map<Element, Map<string, RGB | null>>,
  palette: RGB | null,
): RGB {
  let color = base;
  let sampledMedia = false;
  // Room/pixel/card stages can contain readable <img>/2D canvas artwork.
  for (const el of stage.querySelectorAll<Element>('img, video, canvas')) {
    if (el.closest('.liquid-glass')) continue;
    const layer = styledLayerColor(el, x, y, mediaCache);
    if (!layer) continue;
    sampledMedia = true;
    color = mixRgb(color, layer.rgb, layer.alpha);
  }
  if (sampledMedia) return color;
  // WebGL / iframe stages do not expose their draw buffer (or their scene is a
  // separate document). Estimate the stage tone from the track's published
  // palette so theme/track/color switches still drive ink contrast.
  const hasScene = !!stage.querySelector('canvas, iframe, video')
    || stage.classList.contains('is-signal')
    || stage.classList.contains('is-candy')
    || stage.classList.contains('is-pixel');
  if (!hasScene) return color;
  let tone: RGB = palette ?? (document.documentElement.dataset.theme === 'dark' ? [28, 32, 42] : [242, 238, 246]);
  if (stage.classList.contains('is-signal') || stage.classList.contains('is-pixel')) {
    tone = mixRgb(tone, [6, 10, 18], 0.82);
  } else if (stage.classList.contains('is-candy')) {
    tone = mixRgb(tone, [250, 240, 255], 0.25);
  }
  return mixRgb(color, tone, 0.92);
}

function lyricsBackdropAt(
  view: HTMLElement,
  x: number,
  y: number,
  scan: InkScan,
  mediaCache: Map<Element, Map<string, RGB | null>>,
): RGB {
  let color = baseAtPoint(x, y, scan);
  const viewStyle = getComputedStyle(view);
  if (layerVisible(viewStyle)) {
    const bg = parseCssColor(viewStyle.backgroundColor);
    if (bg && bg.alpha > 0.02) color = mixRgb(color, bg.rgb, clamp01(bg.alpha * opacityOf(viewStyle)));
  }
  const palette = lyricsPaletteColor(view);
  const bgLayer = view.querySelector<HTMLElement>(':scope > .lyrics-bg');
  if (bgLayer) {
    const cs = getComputedStyle(bgLayer);
    if (layerVisible(cs)) {
      let rgb = sampleElementBackgroundAt(bgLayer, cs, x, y);
      if (!rgb && cs.backgroundImage && cs.backgroundImage !== 'none' && !cs.backgroundImage.includes('url(')) {
        rgb = averageGradientColors(cs.backgroundImage)?.rgb ?? null;
      }
      if (rgb) {
        color = mixRgb(color, cssFilterColor(rgb, cs.filter), opacityOf(cs));
      } else if (palette && cs.backgroundImage.includes('url(')) {
        color = mixRgb(color, palette, clamp01(opacityOf(cs) * 0.92));
      }
    }
  }
  let stage: HTMLElement | null = null;
  let stageOpacity = 0;
  for (const child of Array.from(view.children)) {
    if (!(child instanceof HTMLElement)) continue;
    if (!child.matches('.am-stage, .lyrics-stage')) continue;
    const cs = getComputedStyle(child);
    if (!layerVisible(cs)) continue;
    const opacity = opacityOf(cs);
    const active = child.classList.contains('is-painted') || child.classList.contains('is-on') || opacity > 0.55;
    if (active && opacity >= stageOpacity) {
      stage = child;
      stageOpacity = opacity;
    }
  }
  if (stage) {
    if (stage.classList.contains('am-stage')) {
      color = amStageBackdropAt(stage, x, y, color, mediaCache, palette);
    } else {
      color = lyricsStageColorAt(stage, x, y, color, mediaCache, palette);
    }
  }
  const scrim = view.querySelector<HTMLElement>(':scope > .lyrics-scrim');
  if (scrim) {
    const cs = getComputedStyle(scrim);
    if (layerVisible(cs)) {
      const opacity = opacityOf(cs);
      const grad = averageGradientColors(cs.backgroundImage);
      if (grad) {
        color = mixRgb(color, grad.rgb, clamp01(grad.alpha * opacity));
      } else {
        const solid = parseCssColor(cs.backgroundColor);
        if (solid && solid.alpha > 0.01) color = mixRgb(color, solid.rgb, clamp01(solid.alpha * opacity));
      }
    }
  }
  return color;
}

function inkGroupRoot(target: HTMLElement): HTMLElement {
  const panel = target.closest<HTMLElement>('.account-panel, .quick-panel, .upnext-panel, .upnext-toast');
  if (panel) return panel;
  const top = target.closest<HTMLElement>('.topbar-peekbar');
  if (top) return top;
  const wrap = target.closest<HTMLElement>('.playerbar-wrap');
  if (wrap) return wrap;
  const lyrics = target.closest<HTMLElement>('.lyrics-view');
  if (lyrics) return lyrics;
  const stem = target.closest<HTMLElement>('.stem-dl');
  if (stem) return stem;
  const preview = target.closest<HTMLElement>('.glass-preview');
  if (preview) return preview;
  return target;
}

function ignoredForSampling(el: Element, target: HTMLElement): boolean {
  if (el === target || target.contains(el)) return true;
  if (el.classList.contains('liquid-glass') || el.closest('.liquid-glass')) return true;
  return false;
}

interface InkScan {
  base: RGB;
  background: AppBgFrame | null;
}

function sampleAt(target: HTMLElement, x: number, y: number, scan: InkScan, mediaCache: Map<Element, Map<string, RGB | null>> = scanMediaCache): RGB | null {
  const stack = document.elementsFromPoint(x, y);
  if (!stack.length) return null;
  const bg = scan.background;
  const inside = bg && x >= bg.rect.left && x <= bg.rect.right && y >= bg.rect.top && y <= bg.rect.bottom;
  const baseColor = inside && bg ? backgroundAtPoint(x, y, bg, scan.base) : scan.base;
  const targetIndex = stack.findIndex((el) => el === target || target.contains(el));
  const candidates = targetIndex >= 0 ? stack.slice(targetIndex) : stack;
  for (const el of candidates) {
    if (ignoredForSampling(el, target)) continue;
    if (el instanceof HTMLImageElement || el instanceof HTMLCanvasElement || el instanceof HTMLVideoElement) {
      const media = mediaColorAt(el, x, y, mediaCache);
      if (media) return media;
      // The media failed (cross-origin, WebGL readback); keep looking at the
      // next element in the stack instead of treating it as black.
      continue;
    }
    if (el instanceof HTMLElement) {
      const elStyle = getComputedStyle(el);
      if (elStyle.backgroundImage && elStyle.backgroundImage.includes('url(')) {
        const sampled = sampleElementBackgroundAt(el, elStyle, x, y);
        if (sampled) return sampled;
      }
    }
    const color = resolveElementColor(el, baseColor, x, y);
    if (color) return color;
  }
  return baseColor;
}

function samplePoints(rect: DOMRect): Array<[number, number]> {
  const left = Math.max(rect.left, 2);
  const top = Math.max(rect.top, 2);
  const right = Math.min(rect.right, window.innerWidth - 2);
  const bottom = Math.min(rect.bottom, window.innerHeight - 2);
  const width = right - left;
  const height = bottom - top;
  if (width < 6 || height < 6) return [];
  const insetX = Math.min(width * 0.08, 16);
  const insetY = Math.min(height * 0.14, 10);
  const innerL = left + insetX;
  const innerR = right - insetX;
  const innerT = top + insetY;
  const innerB = bottom - insetY;
  if (height < 86) {
    const y = (innerT + innerB) / 2;
    return [0.1, 0.3, 0.5, 0.7, 0.9].map((f) => [innerL + (innerR - innerL) * f, y] as [number, number]);
  }
  const xMid = (innerL + innerR) / 2;
  const yLow = innerT + (innerB - innerT) * 0.3;
  const yHigh = innerT + (innerB - innerT) * 0.7;
  if (width < 220) return [[xMid, yLow], [xMid, yHigh], [xMid, (innerT + innerB) / 2]];
  return [
    [innerL + (innerR - innerL) * 0.18, yLow],
    [innerR - (innerR - innerL) * 0.18, yLow],
    [xMid, (innerT + innerB) / 2],
    [innerL + (innerR - innerL) * 0.18, yHigh],
    [innerR - (innerR - innerL) * 0.18, yHigh],
  ];
}

function medianSurfaceLuminance(samples: RGB[], tint: { rgb: RGB; alpha: number } | null): number | null {
  if (!samples.length) return null;
  const lums = samples.map((backdrop) => {
    const surface = tint && tint.alpha > 0.005
      ? mixRgb(backdrop, tint.rgb, tint.alpha)
      : backdrop;
    return relativeLuminance(surface);
  }).sort((a, b) => a - b);
  return lums[Math.floor(lums.length / 2)];
}

function chooseInk(surfaceLum: number, current: string | undefined): InkMode {
  const lightContrast = contrast(LIGHT_INK_LUM, surfaceLum);
  const darkContrast = contrast(surfaceLum, DARK_INK_LUM);
  if (current === 'light') {
    return darkContrast > lightContrast * 1.08 ? 'dark' : 'light';
  }
  if (current === 'dark') {
    return lightContrast > darkContrast * 1.08 ? 'light' : 'dark';
  }
  return lightContrast > darkContrast ? 'light' : 'dark';
}

function adjustedAccent(accent: RGB, mode: InkMode, surfaceLum: number): RGB {
  let color = accent;
  for (let guard = 0; guard < 40; guard += 1) {
    const lum = relativeLuminance(color);
    const ratio = (Math.max(lum, surfaceLum) + 0.05) / (Math.min(lum, surfaceLum) + 0.05);
    if (ratio >= 4.6) break;
    color = mixRgb(color, mode === 'light' ? [255, 255, 255] : [0, 0, 0], 0.08);
  }
  return color.map(clampByte) as RGB;
}

function applyAccent(target: HTMLElement, mode: InkMode, surfaceLum: number, accent?: RGB) {
  if (!accent) return;
  const adjusted = adjustedAccent(accent, mode, surfaceLum);
  const key = toHex(adjusted) + mode;
  if (target.dataset.glassAccent === key) return;
  if (!accentOriginals.has(target)) {
    accentOriginals.set(target, {
      '--accent': target.style.getPropertyValue('--accent'),
      '--accent-strong': target.style.getPropertyValue('--accent-strong'),
      '--accent-soft': target.style.getPropertyValue('--accent-soft'),
      '--accent-contrast': target.style.getPropertyValue('--accent-contrast'),
    });
  }
  target.dataset.glassAccent = key;
  target.style.setProperty('--accent', toHex(adjusted));
  target.style.setProperty('--accent-strong', toHex(mixRgb(adjusted, mode === 'light' ? [255, 255, 255] : [0, 0, 0], mode === 'light' ? 0.24 : 0.18)));
  target.style.setProperty('--accent-soft', `rgba(${Math.round(adjusted[0])}, ${Math.round(adjusted[1])}, ${Math.round(adjusted[2])}, 0.18)`);
  target.style.setProperty('--accent-contrast', mode === 'light' ? '#14171f' : '#fffaf7');
}

function applyMode(target: HTMLElement, mode: InkMode, surfaceLum: number, accent?: RGB) {
  const previous = target.dataset.glassInk;
  const flip = previous !== undefined && previous !== mode;
  let before: Record<string, string> | null = null;
  if (flip) {
    // Read first so a mid-flight re-flip starts from the current animated
    // colour rather than snapping back to either endpoint.
    before = readInkTokens(target);
    const active = inkAnimations.get(target);
    if (active) {
      active.cancel();
      inkAnimations.delete(target);
    }
  }
  if (previous !== mode) target.dataset.glassInk = mode;
  const lumText = surfaceLum.toFixed(3);
  if (target.dataset.glassLum !== lumText) target.dataset.glassLum = lumText;
  applyAccent(target, mode, surfaceLum, accent);
  if (before) {
    const after = readInkTokens(target);
    animateInkTokens(target, before, after);
  }
}

function readInkTokens(target: HTMLElement): Record<string, string> {
  const cs = getComputedStyle(target);
  const out: Record<string, string> = {};
  for (const key of ANIMATED_TOKENS) out[key] = cs.getPropertyValue(key).trim();
  return out;
}

function animateInkTokens(target: HTMLElement, before: Record<string, string>, after: Record<string, string>) {
  if (typeof window !== 'undefined') {
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (reduce) return;
  }
  const from: Record<string, string> = {};
  const to: Record<string, string> = {};
  let count = 0;
  for (const key of ANIMATED_TOKENS) {
    const a = before[key];
    const b = after[key];
    if (a && b && a !== b) {
      from[key] = a;
      to[key] = b;
      count += 1;
    }
  }
  if (!count) return;
  const animation = target.animate([from, to] as Keyframe[], {
    duration: INK_ANIM_MS,
    easing: INK_EASE,
  });
  inkAnimations.set(target, animation);
  const done = () => {
    if (inkAnimations.get(target) === animation) inkAnimations.delete(target);
  };
  animation.onfinish = done;
  animation.oncancel = done;
}

function clearAccent(target: HTMLElement) {
  const originals = accentOriginals.get(target);
  if (originals) {
    for (const [key, value] of Object.entries(originals)) {
      if (value) target.style.setProperty(key, value);
      else target.style.removeProperty(key);
    }
    accentOriginals.delete(target);
  }
  delete target.dataset.glassAccent;
}

export function clearGlassInk(target: HTMLElement) {
  const active = inkAnimations.get(target);
  if (active) {
    active.cancel();
    inkAnimations.delete(target);
  }
  clearAccent(target);
  delete target.dataset.glassInk;
  delete target.dataset.glassLum;
}

export function refreshGlassInk() {
  if (typeof document === 'undefined' || document.hidden || document.documentElement.classList.contains('is-host-parked')) return;
  syncLyricsObserver();
  const mediaCache = new Map<Element, Map<string, RGB | null>>();
  scanMediaCache = mediaCache;
  const base = themeFallback();
  const scan: InkScan = {
    base, background: readAppBackground(),
  };
  const accent = parseCssColor(getComputedStyle(document.documentElement).getPropertyValue('--accent'))?.rgb;
  // 玻璃墨色由主题决定，而不是由背后的壁纸亮度决定：浅色主题下所有玻璃统一为「浅底深字」，
  // 深色主题下统一为「深底浅字」。否则浅色主题遇到深色封面/照片时，设置弹窗、快捷设置、
  // 搜索坞等会各自变成深色块，切回浅色后界面看起来仍然一片黑。背景亮度只用于强调色对比度。
  const theme = document.documentElement.dataset.theme;
  const forcedInk: InkMode | null = theme === 'dark' ? 'light' : theme === 'light' ? 'dark' : null;
  const updates: Array<{ target: HTMLElement; mode: InkMode; surfaceLum: number }> = [];
  const groups = new Map<HTMLElement, {
    lyrics: boolean;
    members: HTMLElement[];
    samples: RGB[];
    tint: { rgb: RGB; alpha: number } | null;
  }>();
  const targets = document.querySelectorAll<HTMLElement>('.liquid-glass');
  for (const target of targets) {
    if (!target.isConnected) continue;
    if (target.closest('.is-mini,.is-mini-entering,.is-mini-exiting')) continue;
    const cs = getComputedStyle(target);
    if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) < 0.06) continue;
    const rect = target.getBoundingClientRect();
    const visibleWidth = Math.min(rect.right, window.innerWidth) - Math.max(rect.left, 0);
    const visibleHeight = Math.min(rect.bottom, window.innerHeight) - Math.max(rect.top, 0);
    if (visibleWidth < 8 || visibleHeight < 8) continue;
    const tint = parseCssColor(cs.backgroundColor);
    const root = inkGroupRoot(target);
    let group = groups.get(root);
    if (!group) {
      group = {
        lyrics: root.classList.contains('lyrics-view'),
        members: [],
        samples: [],
        tint: null,
      };
      groups.set(root, group);
    }
    group.members.push(target);
    if (tint && tint.alpha > 0.004 && (!group.tint || tint.alpha > group.tint.alpha)) group.tint = tint;
    if (group.lyrics) {
      for (const [x, y] of samplePoints(rect)) {
        const sample = lyricsBackdropAt(root, x, y, scan, mediaCache);
        if (sample) group.samples.push(sample);
      }
    } else {
      for (const [x, y] of samplePoints(rect)) {
        const sample = sampleAt(root, x, y, scan, mediaCache);
        if (sample) group.samples.push(sample);
      }
    }
  }
  for (const [root, group] of groups) {
    if (!group.samples.length || !group.members.length) continue;
    const surfaceLum = medianSurfaceLuminance(group.samples, group.tint);
    if (surfaceLum === null) continue;
    const current = group.members.map((member) => member.dataset.glassInk).find(Boolean);
    const mode = forcedInk ?? chooseInk(surfaceLum, current);
    if (!forcedInk && current && mode !== current) {
      const now = performance.now();
      const lastFlip = inkFlipAt.get(root);
      if (lastFlip !== undefined && now - lastFlip < INK_HOLD_MS) continue;
      inkFlipAt.set(root, now);
    }
    for (const target of group.members) {
    updates.push({ target, mode, surfaceLum });
    }
  }
  for (const { target, mode, surfaceLum } of updates) applyMode(target, mode, surfaceLum, accent);
}

function scheduleInkScan(at: number) {
  if (typeof window === 'undefined') return;
  if (document.hidden) return;
  const now = performance.now();
  const when = Math.max(now, at);
  if (timer) {
    if (timerAt <= when) return;
    window.clearTimeout(timer);
  }
  timerAt = when;
  timer = window.setTimeout(() => {
    timer = 0;
    timerAt = 0;
    if (document.hidden) return;
    lastScan = performance.now();
    refreshGlassInk();
  }, Math.max(0, when - now));
}

// 离散 UI 变化（新玻璃挂载、主题/调色板切换、滑块改动）：略作合并后补采一次。
export function requestGlassInkRefresh(delay = 40) {
  if (typeof window === 'undefined' || document.hidden) return;
  const now = performance.now();
  const since = lastScan > 0 ? Math.max(0, lastScan + INK_URGENT_GAP_MS - now) : 0;
  scheduleInkScan(now + since + Math.max(0, delay));
}

// 背景/滚动相关变化：只等下一次固定周期，不立刻读取像素。
function requestGlassInkPassive() {
  if (typeof window === 'undefined' || document.hidden) return;
  const now = performance.now();
  scheduleInkScan(lastScan > 0 ? lastScan + INK_SCAN_INTERVAL_MS : now);
}

function syncLyricsObserver() {
  if (typeof document === 'undefined') return;
  const view = document.querySelector<HTMLElement>('.lyrics-view');
  if (view === observedLyricsView) return;
  lyricsObserver?.disconnect();
  lyricsObserver = null;
  observedLyricsView = view;
  if (!view) return;
  lyricsObserver = new MutationObserver((records) => {
    let relevant = false;
    for (const record of records) {
      if (record.type === 'attributes') {
        const el = record.target;
        if (!(el instanceof Element)) continue;
        if (el === view
          || el.matches('.lyrics-bg, .lyrics-stage, .am-stage, .am-bg, .am-bg-art, .lyrics-scrim, .am-wash, .am-veil, .am-glow')) {
          relevant = true;
          break;
        }
      } else if (record.type === 'childList') {
        if (record.target === view) {
          relevant = true;
          break;
        }
        for (const node of [...record.addedNodes, ...record.removedNodes]) {
          if (node instanceof Element && (node.matches('.lyrics-stage, .am-stage, .am-bg-art')
            || !!node.querySelector('.lyrics-stage, .am-stage, .am-bg-art'))) {
            relevant = true;
            break;
          }
        }
        if (relevant) break;
      }
    }
    if (relevant) requestGlassInkPassive();
  });
  lyricsObserver.observe(view, { attributes: true, childList: true, subtree: true });
}

export function startGlassInkRuntime() {
  if (started || typeof window === 'undefined') return;
  started = true;
  bindings = new AbortController();
  const { signal } = bindings;
  rootObserver = new MutationObserver(() => requestGlassInkRefresh(60));
  rootObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'style', 'class'] });
  documentObserver = new MutationObserver((records) => {
    let relevant = false;
    for (const record of records) {
      if (record.type !== 'childList') continue;
      for (const node of [...record.addedNodes, ...record.removedNodes]) {
        if (node instanceof Element && (node.matches('.lyrics-view, .liquid-glass, .am-bg-art')
          || !!node.querySelector('.lyrics-view, .liquid-glass'))) {
          relevant = true;
          break;
        }
      }
      if (relevant) break;
    }
    if (relevant) requestGlassInkRefresh(60);
  });
  documentObserver.observe(document.body, { childList: true, subtree: true });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) requestGlassInkRefresh(0);
  }, { signal });
  interval = window.setInterval(() => {
    if (!document.hidden) requestGlassInkPassive();
  }, INK_SCAN_INTERVAL_MS);
  requestGlassInkRefresh(0);
}

export function stopGlassInkRuntime() {
  if (!started) return;
  started = false;
  bindings?.abort();
  bindings = null;
  window.clearInterval(interval);
  rootObserver?.disconnect();
  rootObserver = null;
  documentObserver?.disconnect();
  documentObserver = null;
  lyricsObserver?.disconnect();
  lyricsObserver = null;
  observedLyricsView = null;
  if (timer) {
    clearTimeout(timer);
    timer = 0;
    timerAt = 0;
  }
}
