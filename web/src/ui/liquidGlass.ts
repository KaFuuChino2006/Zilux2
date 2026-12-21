import '../styles/liquid-glass.css';
import { h, icon } from './dom';
import {
  clearGlassInk,
  requestGlassInkRefresh,
  startGlassInkRuntime,
  stopGlassInkRuntime,
} from './glassInk';

const svgNS = 'http://www.w3.org/2000/svg';
let nextLens = 0;
let installations = 0;
const lensOwners = new WeakMap<HTMLElement, symbol>();

const frostKey = 'zilux2.glassFrost';
const defaultFrost = 10;
const refractionKey = 'zilux2.glassRefraction';
const defaultRefraction = 6;
const maxRefraction = 100;
const baseOpacityKey = 'zilux2.glassBaseOpacity';
const defaultBaseOpacity = 16;
const glassTargetSelector =
  '.topbar .search-dock, .topbar-peekbar :is(.peek-glass, .account-stack, .account-panel, .win-btns), ' +
  '.rail.nav-dock, .playerbar, .upnext-summary, .upnext-panel, .upnext-toast, .quick > .pb-quick, ' +
  '.quick .quick-panel, ' +
  '.stem-dl-card, .stem-dl-tab, .glass-preview-bar, .lyrics-close, .lyrics-transbar, ' +
  '.pb-seamless-hint, .am-glass';

function readFrost(): number {
  try {
    const raw = localStorage.getItem(frostKey);
    const value = Number(raw);
    if (raw?.trim() && Number.isFinite(value)) return Math.max(0, Math.min(100, Math.round(value)));
  } catch { /* Storage may be unavailable in a private window. */ }
  return defaultFrost;
}

// Keep the existing 1.2px lens at the default. The first part of the slider
// clears the blur, the rest adds diffusion; the shared base tint is controlled
// separately by applyGlassBaseOpacity.
export function applyGlassFrost(value = readFrost()) {
  const frost = Math.max(0, (value - defaultFrost) / (100 - defaultFrost));
  const blur = value <= defaultFrost ? value * 0.12 : 1.2 + frost * 22.8;
  const style = document.documentElement.style;
  style.setProperty('--glass-blur', blur.toFixed(2) + 'px');
  style.setProperty('--glass-frost', frost.toFixed(3));
  requestGlassInkRefresh(0);
}

function clampRefraction(value: number): number {
  return Math.max(0, Math.min(maxRefraction, Math.round(value)));
}

export function readGlassRefraction(): number {
  try {
    const raw = localStorage.getItem(refractionKey);
    const value = Number(raw);
    if (raw?.trim() && Number.isFinite(value)) return clampRefraction(value);
  } catch { /* Storage may be unavailable in a private window. */ }
  return defaultRefraction;
}

function applyRefractionBand(target: HTMLElement, range: number) {
  if (target.dataset.lensRange !== String(range)) target.dataset.lensRange = String(range);
  delete target.dataset.lensInset;
}

// Apply the shared refraction range to every live glass surface, including the
// player bar, dock, peek bar and the appearance preview.
export function applyGlassRefraction(value = readGlassRefraction()) {
  const range = clampRefraction(value);
  document.querySelectorAll<HTMLElement>(glassTargetSelector).forEach((target) => {
    applyRefractionBand(target, range);
  });
  return range;
}

function clampBaseOpacity(value: number): number {
  return Math.max(0, Math.min(100, Math.round(value)));
}

export function readGlassBaseOpacity(): number {
  try {
    const raw = localStorage.getItem(baseOpacityKey);
    const value = Number(raw);
    if (raw?.trim() && Number.isFinite(value)) return clampBaseOpacity(value);
  } catch { /* Storage may be unavailable in a private window. */ }
  return defaultBaseOpacity;
}

// Every liquid-glass surface shares one theme-aware base tint. Its opacity is
// independent from frost (blur) and refraction so readability can be tuned
// without turning the glass into a solid card.
export function applyGlassBaseOpacity(value = readGlassBaseOpacity()) {
  const opacity = clampBaseOpacity(value);
  document.documentElement.style.setProperty('--glass-base-alpha', (opacity / 100).toFixed(3));
  requestGlassInkRefresh(0);
  return opacity;
}

export function createGlassFrostField() {
  const initial = readFrost();
  const initialRange = readGlassRefraction();
  const initialBase = readGlassBaseOpacity();
  const output = h('span', { class: 'field-slider-value' });
  const slider = h('input', {
    class: 'slider', type: 'range', min: 0, max: 100, step: 1, value: initial,
    'aria-label': '液态玻璃磨砂强度',
  });
  const rangeOutput = h('span', { class: 'field-slider-value' });
  const rangeSlider = h('input', {
    class: 'slider', type: 'range', min: 0, max: maxRefraction, step: 1, value: initialRange,
    'aria-label': '液态玻璃折射范围（像素）',
  });
  const baseOutput = h('span', { class: 'field-slider-value' });
  const baseSlider = h('input', {
    class: 'slider', type: 'range', min: 0, max: 100, step: 1, value: initialBase,
    'aria-label': '液态玻璃底色不透明度',
  });
  const previewBar = h('div', { class: 'glass-preview-bar' }, icon('prev', 14), icon('playMain', 19), icon('next', 14));
  applyRefractionBand(previewBar, initialRange);
  const preview = h('div', { class: 'glass-preview', 'aria-hidden': 'true' },
    previewBar,
  );
  const field = h('div', { class: 'field set-row glass-frost-field' },
    h('div', { class: 'set-row-main' },
      h('div', { class: 'glass-frost-heading' },
        h('div', { class: 'field-label set-row-label', text: '液态玻璃' }), output),
      h('div', { class: 'glass-frost-range' },
        h('span', { text: '高透' }), slider, h('span', { text: '毛玻璃' })),
      h('div', { class: 'glass-refraction-field' },
        h('div', { class: 'glass-frost-heading' },
          h('div', { class: 'field-label set-row-label', text: '折射范围' }), rangeOutput),
        h('div', { class: 'glass-frost-range' },
          h('span', { text: '贴边' }), rangeSlider, h('span', { text: '向内' })),
        h('div', { class: 'field-hint glass-refraction-hint', text: '从边缘向内柔和衰减的宽度，最大 100 像素；0 为关闭。' }),
      ),
      h('div', { class: 'glass-base-field' },
        h('div', { class: 'glass-frost-heading' },
          h('div', { class: 'field-label set-row-label', text: '玻璃底色' }), baseOutput),
        h('div', { class: 'glass-frost-range' },
          h('span', { text: '透明' }), baseSlider, h('span', { text: '不透明' })),
        h('div', { class: 'field-hint glass-base-hint', text: '所有液态玻璃共用的主题底色；0% 完全透明，100% 不透明。' }),
      ),
    ),
    preview,
  );
  const paint = (value: number) => {
    output.textContent = value + '%';
    slider.style.setProperty('--fill', value + '%');
    slider.setAttribute('aria-valuetext', value === 0 ? '高透' : value === 100 ? '毛玻璃' : value + '%');
  };
  const paintRange = (value: number) => {
    rangeOutput.textContent = value + ' px';
    rangeSlider.style.setProperty('--fill', (value / maxRefraction) * 100 + '%');
    rangeSlider.setAttribute('aria-valuetext', value === 0 ? '关闭' : value + ' 像素');
  };
  const paintBase = (value: number) => {
    baseOutput.textContent = value + '%';
    baseSlider.style.setProperty('--fill', value + '%');
    baseSlider.setAttribute('aria-valuetext', value === 0 ? '完全透明' : value === 100 ? '不透明' : value + '%');
  };
  paint(initial);
  paintRange(initialRange);
  paintBase(initialBase);
  const update = () => {
    const value = slider.valueAsNumber;
    paint(value);
    applyGlassFrost(value);
    try { localStorage.setItem(frostKey, String(value)); } catch { /* Keep the live setting. */ }
  };
  const updateRange = () => {
    const value = rangeSlider.valueAsNumber;
    paintRange(value);
    try { localStorage.setItem(refractionKey, String(value)); } catch { /* Keep the live setting. */ }
    applyGlassRefraction(value);
  };
  const updateBase = () => {
    const value = baseSlider.valueAsNumber;
    paintBase(value);
    try { localStorage.setItem(baseOpacityKey, String(value)); } catch { /* Keep the live setting. */ }
    applyGlassBaseOpacity(value);
  };
  slider.addEventListener('input', update);
  rangeSlider.addEventListener('input', updateRange);
  baseSlider.addEventListener('input', updateBase);
  const reset = () => {
    slider.value = String(defaultFrost);
    update();
    rangeSlider.value = String(defaultRefraction);
    updateRange();
    baseSlider.value = String(defaultBaseOpacity);
    updateBase();
  };
  return { field, reset, dispose: installLiquidGlass(preview) };
}

function svg<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string>) {
  const element = document.createElementNS(svgNS, tag);
  for (const [key, value] of Object.entries(attrs)) element.setAttribute(key, value);
  return element;
}

type LensShape = 'rounded' | 'tab' | 'strip';
type LensMaps = { strip: string; left: string | null; right: string | null; scale: number };
// Width only affects the caps when they would overlap. Share the encoded
// maps across surfaces and openings, with a bound for slider/resize churn.
const mapCache = new Map<string, LensMaps>();

function lensSpan(width: number, radius: number, range: number): number {
  const depth = Math.min(radius * 0.32, 10) + range;
  return Math.max(1, Math.min(Math.max(radius, depth), width));
}

// Only the straight section stretches. Reusing the two caps keeps the normals
// circular even when the player springs past its expanded width.
function lensMaps(height: number, width: number, radius: number, shape: LensShape, range = 0) {
  const span = lensSpan(width, radius, range);
  const key = [shape, height, radius, span, range].join('/');
  const cached = mapCache.get(key);
  if (cached) {
    mapCache.delete(key);
    mapCache.set(key, cached);
    return cached;
  }
  const canvas = document.createElement('canvas');
  const h = (canvas.height = height * 2);
  // CPU-generated ImageData goes straight to PNG. Avoid a GPU round trip.
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return;
  // Red and green encode the lens normal, blue drives dispersion. `range`
  // extends the native edge bevel inward as one smooth gradient rather than
  // adding a second shifted band.
  const bevel = Math.min(radius * 0.32, 10);
  const base = bevel * 4;
  const eta = 1 / 1.5;
  const reach = base;
  const depthLimit = bevel + range;
  // A falloff wider than the corner radius needs wider caps, clamped to half
  // the element so the two sides never overlap on small controls.
  const cornerBlend = Math.max(2, radius * 0.6);

  const slice = (side: -1 | 0 | 1) => {
    const w = (canvas.width = side ? span : 2);
    const map = ctx.createImageData(w, h);
    for (let y = 0; y < h; y++) {
      const edgeY = Math.min(y + 0.5, h - (y + 0.5));
      const sy = y < h / 2 ? -1 : 1;
      for (let x = 0; x < w; x++) {
        let depth: number;
        let dx: number;
        let dy: number;
        if (side === 0) {
          // Straight stretch between the corners: the nearest edge is the top
          // or bottom one even when the shoulder runs deeper than the corner.
          depth = edgeY;
          dx = 0;
          dy = sy;
        } else {
          const edgeX = x + 0.5;
          const sx = side < 0 ? -1 : 1;
          if (edgeX < radius && edgeY < radius) {
            // Circular corner for the cap, becoming a rounded-rectangle SDF
            // once the shoulder passes the corner radius.
            const qx = radius - edgeX;
            const qy = radius - edgeY;
            const distance = Math.hypot(qx, qy);
            depth = Math.max(0, radius - distance);
            dx = distance ? (sx * qx) / distance : 0;
            dy = distance ? (sy * qy) / distance : 0;
          } else if (edgeX <= radius) {
            depth = edgeX;
            dx = sx;
            dy = 0;
          } else if (edgeY <= radius) {
            depth = edgeY;
            dx = 0;
            dy = sy;
          } else {
            // Deep left/right shoulders meet the top/bottom shoulders along
            // the corner diagonal. A hard nearest-edge switch produces a
            // visible 90-degree crease there once the refraction range grows
            // past the corner radius, so blend the two normals smoothly. The
            // blend widens with depth and vanishes at the corner arc itself.
            const minEdge = Math.min(edgeX, edgeY);
            const blend = cornerBlend * Math.max(0, Math.min(1, (minEdge - radius) / Math.max(1, radius)));
            let wx = edgeX <= edgeY ? 1 : 0;
            let wy = 1 - wx;
            depth = minEdge;
            if (blend > 0.01) {
              const h = Math.max(0, 1 - Math.abs(edgeX - edgeY) / blend);
              depth -= h * h * blend * 0.25;
              wx = edgeX <= edgeY ? 1 - h * 0.5 : h * 0.5;
              wy = 1 - wx;
            }
            dx = sx * wx;
            dy = sy * wy;
          }
        }
        // The refraction is anchored at the physical edge (where curved glass
        // naturally bends light most) and fades to flat over the full range.
        // Range 0 keeps the original compact edge bevel unchanged.
        let profile: number;
        if (range > 0) {
          const falloff = 1 - Math.max(0, Math.min(1, depth / depthLimit));
          profile = falloff * falloff * (3 - 2 * falloff);
        } else {
          profile = Math.max(0, 1 - depth / bevel);
        }
        const radial = 0.985 * profile;
        const nz = Math.sqrt(1 - radial * radial);
        // Project the refracted ray onto the backdrop plane.
        const transmittedZ = Math.sqrt(1 - eta * eta * radial * radial);
        const length = (base + bevel * nz) / (eta * radial * radial + transmittedZ * nz);
        const offset = (eta * nz - transmittedZ) * length * radial;
        // The right cap is laid out left-to-right from the inner seam to the
        // outer edge, so write its map in reverse column order. Without this
        // the right two corners get a horizontally mirrored bevel and show a
        // hard diagonal seam between the cap and the straight strip.
        const at = (y * w + (side === 1 ? w - 1 - x : x)) * 4;
        map.data[at] = 127.5 * (1 + (dx * offset) / reach);
        map.data[at + 1] = 127.5 * (1 + (dy * offset) / reach);
        map.data[at + 2] = 255;
        map.data[at + 3] = 255;
      }
    }
    ctx.putImageData(map, 0, 0);
    return canvas.toDataURL();
  };

  const maps = {
    strip: slice(0),
    left: shape === 'rounded' ? slice(-1) : null,
    right: shape === 'strip' ? null : slice(1),
    scale: reach,
  };
  if (mapCache.size >= 32) mapCache.delete(mapCache.keys().next().value!);
  mapCache.set(key, maps);
  return maps;
}

// Put the strip underneath the caps so fractional widths cannot expose a seam.
function lensSource(filter: SVGFilterElement, shape: LensShape) {
  const image = (result: string) => svg('feImage', { preserveAspectRatio: 'none', result });
  const strip = image(shape === 'strip' ? 'offsets' : 'strip');
  const left = shape === 'rounded' ? image('left') : null;
  const right = shape === 'strip' ? null : image('right');
  filter.append(strip);
  if (right) {
    const merge = svg('feMerge', { result: 'offsets' });
    if (left) filter.append(left);
    filter.append(right, merge);
    for (const part of left ? [strip, left, right] : [strip, right]) {
      merge.append(svg('feMergeNode', { in: part.result.baseVal }));
    }
  }
  return {
    setMaps(maps: LensMaps) {
      strip.setAttribute('href', maps.strip);
      if (left && maps.left) left.setAttribute('href', maps.left);
      if (right && maps.right) right.setAttribute('href', maps.right);
    },
    resize(width: number, height: number, cap: number) {
      for (const part of [strip, left, right]) {
        if (!part) continue;
        const w = String(part === strip ? width : cap);
        if (part.getAttribute('width') !== w) part.setAttribute('width', w);
        if (part.getAttribute('height') !== String(height)) part.setAttribute('height', String(height));
      }
      if (right && right.getAttribute('x') !== String(width - cap)) right.setAttribute('x', String(width - cap));
    },
  };
}

// Dispersion is a fixed fraction of each pixel's own refraction displacement:
// scale the R/G displacement vector around its neutral midpoint instead of
// adding a second diagonal pattern. Red and blue therefore stay on the same
// normal as refraction and fade to zero wherever refraction fades out.
function addRays(filter: SVGFilterElement, fast: boolean) {
  const dispersion = 0.042;
  const channels = fast ? ['red', 'cyan'] : ['red', 'green', 'blue'];
  const rays = channels.map((channel, i) => {
    const factor = channel === 'green' ? 1
      : channel === 'red' ? 1 + dispersion : 1 - dispersion;
    const map = factor === 1 ? 'offsets' : channel + 'Offsets';
    if (factor !== 1) {
      const bias = 0.5 * (1 - factor);
      filter.append(svg('feColorMatrix', {
        in: 'offsets', result: map,
        values: `${factor} 0 0 0 ${bias}  0 ${factor} 0 0 ${bias}  0 0 0 0 0  0 0 0 1 0`,
      }));
    }
    const ray = svg('feDisplacementMap', {
      in: 'SourceGraphic', in2: map, xChannelSelector: 'R', yChannelSelector: 'G',
    });
    const matrix = Array(20).fill(0);
    matrix[i * 6] = matrix[18] = 1;
    if (channel === 'cyan') matrix[12] = 1;
    filter.append(ray, svg('feColorMatrix', { values: matrix.join(' '), result: channel }));
    return ray;
  });
  filter.append(svg('feBlend', {
    in: 'red', in2: fast ? 'cyan' : 'green', mode: 'screen', result: 'combined',
  }));
  if (!fast) filter.append(svg('feBlend', { in: 'combined', in2: 'blue', mode: 'screen' }));
  return rays;
}

export function installLiquidGlass(root: HTMLElement) {
  if (++installations === 1) startGlassInkRuntime();
  const targets = root.querySelectorAll<HTMLElement>(glassTargetSelector);
  const defs = svg('svg', { width: '0', height: '0', 'aria-hidden': 'true' });
  defs.style.position = 'absolute';
  document.body.append(defs);
  const cleanups = Array.from(targets, (target) => {
    applyRefractionBand(target, readGlassRefraction());
    // Leave an already-owned target untouched so its cleanup stays with the
    // owner that created it.
    if (lensOwners.has(target)) return () => {};
    const token = Symbol('liquid-lens');
    lensOwners.set(target, token);
    const shape: LensShape = target.classList.contains('peek-glass') ? 'strip'
      : target.classList.contains('stem-dl-tab') ? 'tab' : 'rounded';
    const id = 'zilux-lens-' + ++nextLens;
    const bounds = {
      x: '0%',
      y: '0%',
      width: '100%',
      height: '100%',
      'color-interpolation-filters': 'sRGB',
    };
    const filter = svg('filter', { id, ...bounds });
    const source = lensSource(filter, shape);
    const fastFilter = svg('filter', { id: id + '-fast', ...bounds });
    const fastSource = lensSource(fastFilter, shape);
    const rays = [...addRays(filter, false), ...addRays(fastFilter, true)];
    defs.append(filter, fastFilter);
    let lastHeight = 0;
    let lastRadius = 0;
    let lastRange = -1;
    let lastCap = 0;
    let frameWidth = 0;
    let frameHeight = 0;
    let settle = 0;
    const refresh = (width: number, height: number, settled = false) => {
      window.clearTimeout(settle);
      if (!width || !height) return;
      const widthPx = Math.max(1, Math.round(width));
      const heightPx = Math.max(1, Math.round(height));
      const corner = shape === 'strip' ? height / 2 : parseFloat(getComputedStyle(target).borderTopRightRadius);
      const radius = Math.max(1, Math.round(Math.min(width, height, corner * 2)));
      const range = Math.max(0, Number(target.dataset.lensRange) || 0) * 2;
      const span = lensSpan(widthPx, radius, range);
      const cap = span / 2;
      source.resize(width, height, cap);
      fastSource.resize(width, height, cap);
      // During height transitions keep the existing lens fitted to the panel.
      // Generate exact normals once it settles, or immediately on shape changes.
      if (!settled && lastHeight && heightPx !== lastHeight && lastRadius === radius
        && lastRange === range && lastCap === cap) {
        settle = window.setTimeout(() => refresh(frameWidth, frameHeight, true), 64);
        return;
      }
      if (heightPx !== lastHeight || radius !== lastRadius
        || range !== lastRange || cap !== lastCap) {
        const maps = lensMaps(heightPx, widthPx, radius, shape, range);
        if (!maps) return;
        lastHeight = heightPx;
        lastRadius = radius;
        lastRange = range;
        lastCap = cap;
        source.setMaps(maps);
        fastSource.setMaps(maps);
        for (const ray of rays) ray.setAttribute('scale', String(maps.scale));
        target.style.setProperty('--lens-filter', 'url("#' + id + '")');
        target.style.setProperty('--lens-fast-filter', 'url("#' + id + '-fast")');
        target.classList.add('liquid-glass');
        requestGlassInkRefresh(0);
      }
    };
    const observer = new ResizeObserver(([entry]) => {
      const { inlineSize: width, blockSize: height } = entry.borderBoxSize[0];
      frameWidth = width;
      frameHeight = height;
      refresh(width, height);
    });
    // Range/inset changes must rebuild the displacement maps without waiting
    // for the target to resize (for example while dragging the settings slider).
    const rangeObserver = new MutationObserver(() => {
      if (frameWidth && frameHeight) refresh(frameWidth, frameHeight);
    });
    observer.observe(target, { box: 'border-box' });
    rangeObserver.observe(target, {
      attributes: true,
      attributeFilter: ['data-lens-range'],
    });
    return () => {
      window.clearTimeout(settle);
      observer.disconnect();
      rangeObserver.disconnect();
      if (lensOwners.get(target) === token) lensOwners.delete(target);
      clearGlassInk(target);
      target.classList.remove('liquid-glass');
      target.style.removeProperty('--lens-filter');
      target.style.removeProperty('--lens-fast-filter');
    };
  });
  return () => {
    if (!defs.parentNode) return;
    cleanups.forEach((cleanup) => cleanup());
    defs.remove();
    if (--installations === 0) stopGlassInkRuntime();
  };
}
