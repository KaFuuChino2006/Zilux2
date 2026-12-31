import type { TossMetal } from './tossSettings';

// 字形只在排版时栅格化；字面由多层金属反射、浮雕受光面、镜面高光和外发光合成。
type Layer = {
  ink: HTMLCanvasElement;
  depth: HTMLCanvasElement;
  hi: HTMLCanvasElement;
  lo: HTMLCanvasElement;
  spec: HTMLCanvasElement;
  rim: HTMLCanvasElement;
  x: number;
  y: number;
};
type Fragment = Layer & { vx: number; vy: number; spin: number; tile?: HTMLCanvasElement };
const limit = (x: number) => Math.max(0, Math.min(1, x));

export interface TossLook {
  flow: number;
  flowSpeed: number;
  shine: number;
  relief: number;
  glow: number;
  irid: number;
  /** 虹彩点缀主色：固定配色时是字面自带主色，跟随封面时混入封面主色。 */
  accent: string;
  scatter: number;
}

function surface(w: number, h: number) {
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(w);
  canvas.height = Math.ceil(h);
  return canvas;
}

function parseHex(color: string): [number, number, number] {
  let value = color.trim();
  if (value.startsWith('#')) value = value.slice(1);
  if (value.length === 3) value = value.split('').map((ch) => ch + ch).join('');
  const number = parseInt(value, 16);
  if (value.length !== 6 || !Number.isFinite(number)) return [255, 255, 255];
  return [(number >> 16) & 255, (number >> 8) & 255, number & 255];
}

export function mixTossColor(from: string, to: string, amount: number): string {
  const [r1, g1, b1] = parseHex(from);
  const [r2, g2, b2] = parseHex(to);
  const channel = (a: number, b: number) =>
    Math.round(a + (b - a) * limit(amount)).toString(16).padStart(2, '0');
  return `#${channel(r1, r2)}${channel(g1, g2)}${channel(b1, b2)}`;
}

function rgba(hex: string, alpha: number): string {
  const [r, g, b] = parseHex(hex);
  return `rgba(${r},${g},${b},${limit(alpha).toFixed(3)})`;
}

function masked(pixels: ImageData, color: string): HTMLCanvasElement {
  const canvas = surface(pixels.width, pixels.height);
  const ctx = canvas.getContext('2d')!;
  ctx.putImageData(pixels, 0, 0);
  ctx.globalCompositeOperation = 'source-in';
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, pixels.width, pixels.height);
  return canvas;
}

// 位移到最近透明像素的距离（三-四倒角）用来重建字面的圆角浮雕高度。
function distanceField(data: Uint8ClampedArray, w: number, h: number): { inside: Uint8Array; dist: Float32Array } {
  const size = w * h;
  const inside = new Uint8Array(size);
  const dist = new Float32Array(size);
  for (let p = 0; p < size; p++) {
    inside[p] = data[p * 4 + 3] > 24 ? 1 : 0;
    dist[p] = inside[p] ? 1e9 : 0;
  }
  for (let j = 0; j < h; j++) {
    for (let i = 0; i < w; i++) {
      const p = j * w + i;
      if (!inside[p]) continue;
      let d = dist[p];
      if (i > 0) d = Math.min(d, dist[p - 1] + 1);
      if (j > 0) {
        d = Math.min(d, dist[p - w] + 1);
        if (i > 0) d = Math.min(d, dist[p - w - 1] + 1.4142);
        if (i < w - 1) d = Math.min(d, dist[p - w + 1] + 1.4142);
      }
      dist[p] = d;
    }
  }
  for (let j = h - 1; j >= 0; j--) {
    for (let i = w - 1; i >= 0; i--) {
      const p = j * w + i;
      if (!inside[p]) continue;
      let d = dist[p];
      if (i < w - 1) d = Math.min(d, dist[p + 1] + 1);
      if (j < h - 1) {
        d = Math.min(d, dist[p + w] + 1);
        if (i < w - 1) d = Math.min(d, dist[p + w + 1] + 1.4142);
        if (i > 0) d = Math.min(d, dist[p + w - 1] + 1.4142);
      }
      dist[p] = d;
    }
  }
  return { inside, dist };
}

// 把字形拆成底色、厚度、受光、背光、镜面高光和边缘光几层；移走的点画也携带各自的高光。
function layer(pixels: ImageData, x: number, y: number, em: number, metal: TossMetal): Layer {
  const { width: w, height: h, data } = pixels;
  if (metal.pearl) {
    // Pearl uses a single coverage mask, including the detached strokes.
    const mask = masked(pixels, '#fff');
    return { ink: mask, depth: mask, hi: mask, lo: mask, spec: mask, rim: mask, x, y };
  }
  const ink = surface(w, h);
  ink.getContext('2d')!.putImageData(pixels, 0, 0);
  const depth = masked(pixels, metal.depth);
  const hi = new ImageData(w, h);
  const lo = new ImageData(w, h);
  const spec = new ImageData(w, h);
  const rim = new ImageData(w, h);
  const size = w * h;
  const { inside, dist } = distanceField(data, w, h);
  const bevel = Math.max(2, em * .036);
  const height = new Float32Array(size);
  for (let p = 0; p < size; p++) {
    if (!inside[p]) continue;
    const u = Math.min(1, dist[p] / bevel);
    height[p] = u * u * (3 - 2 * u);
  }
  // 轻微平滑高度，避免倒角法线出现像素级锯齿。
  const smoothH = new Float32Array(size);
  for (let j = 0; j < h; j++) {
    for (let i = 0; i < w; i++) {
      const p = j * w + i;
      if (!inside[p]) continue;
      let sum = 0;
      let count = 0;
      for (let dj = -1; dj <= 1; dj++) {
        const jj = j + dj;
        if (jj < 0 || jj >= h) continue;
        for (let di = -1; di <= 1; di++) {
          const ii = i + di;
          if (ii < 0 || ii >= w) continue;
          sum += height[jj * w + ii];
          count++;
        }
      }
      smoothH[p] = sum / count;
    }
  }
  const [er, eg, eb] = parseHex(metal.edge);
  const [sr, sg, sb] = parseHex(metal.shade);
  const [pr, pg, pb] = parseHex(metal.spec);
  const [rr, rg, rb] = parseHex(metal.rim);
  // 主光从左上方打来；倒角坡度换算成法线后按 Blinn-Phong 计算受光、背光与镜面高光。
  const lightLen = Math.hypot(.5, .74, .44);
  const lx = -.5 / lightLen, ly = -.74 / lightLen, lz = .44 / lightLen;
  const halfLen = Math.hypot(lx, ly, lz + 1);
  const hx = lx / halfLen, hy = ly / halfLen, hz = (lz + 1) / halfLen;
  const slope = bevel * 1.1;
  for (let j = 1; j < h - 1; j++) {
    for (let i = 1; i < w - 1; i++) {
      const p = j * w + i;
      if (!inside[p]) continue;
      const alpha = data[p * 4 + 3] / 255;
      const dx = (smoothH[p + 1] - smoothH[p - 1]) * slope;
      const dy = (smoothH[p + w] - smoothH[p - w]) * slope;
      const inv = 1 / Math.sqrt(dx * dx + dy * dy + 1);
      const nx = -dx * inv, ny = -dy * inv, nz = inv;
      const ndl = nx * lx + ny * ly + nz * lz;
      const diff = limit((ndl - lz) / (1 - lz));
      const dark = limit((lz - ndl) / (1 + lz));
      const ndh = Math.max(0, nx * hx + ny * hy + nz * hz);
      const glint = Math.pow(ndh, 26);
      const edge = Math.pow(1 - smoothH[p], 2.15);
      const rimW = edge * (.32 + .68 * diff);
      const k = p * 4;
      hi.data[k] = er; hi.data[k + 1] = eg; hi.data[k + 2] = eb;
      hi.data[k + 3] = Math.min(255, Math.round(diff * alpha * 255));
      lo.data[k] = sr; lo.data[k + 1] = sg; lo.data[k + 2] = sb;
      lo.data[k + 3] = Math.min(255, Math.round((dark * .9 + edge * dark * .55) * alpha * 255));
      spec.data[k] = pr; spec.data[k + 1] = pg; spec.data[k + 2] = pb;
      spec.data[k + 3] = Math.min(255, Math.round(glint * alpha * 255 * 1.35));
      rim.data[k] = rr; rim.data[k + 1] = rg; rim.data[k + 2] = rb;
      rim.data[k + 3] = Math.min(255, Math.round(rimW * alpha * 255));
    }
  }
  const hiCanvas = surface(w, h), loCanvas = surface(w, h), specCanvas = surface(w, h), rimCanvas = surface(w, h);
  hiCanvas.getContext('2d')!.putImageData(hi, 0, 0);
  loCanvas.getContext('2d')!.putImageData(lo, 0, 0);
  specCanvas.getContext('2d')!.putImageData(spec, 0, 0);
  rimCanvas.getContext('2d')!.putImageData(rim, 0, 0);
  return { ink, depth, hi: hiCanvas, lo: loCanvas, spec: specCanvas, rim: rimCanvas, x, y };
}

function glowOf(pixels: ImageData, em: number, metal: TossMetal): HTMLCanvasElement {
  const { width: w, height: h } = pixels;
  const canvas = surface(w, h);
  const ctx = canvas.getContext('2d')!;
  const silhouette = surface(w, h);
  silhouette.getContext('2d')!.putImageData(pixels, 0, 0);
  ctx.filter = `blur(${Math.max(2, em * .05)}px)`;
  ctx.drawImage(silhouette, 0, 0);
  ctx.filter = 'none';
  ctx.globalCompositeOperation = 'source-in';
  ctx.fillStyle = metal.glow;
  ctx.fillRect(0, 0, w, h);
  return canvas;
}

// 八邻域提取真实分离的点、撇、横和偏旁。保留相连的字身，避免把整字切成矩形碎片。
function separate(pixels: ImageData, em: number, seed: number, metal: TossMetal): Fragment[] {
  const { width: w, height: h, data } = pixels;
  const seen = new Uint8Array(w * h);
  const queue = new Int32Array(w * h);
  const parts: { start: number; end: number; x: number; y: number; w: number; h: number }[] = [];
  let end = 0;
  for (let p = 0; p < seen.length; p++) {
    if (seen[p] || !data[p * 4 + 3]) continue;
    const start = end;
    queue[end++] = p;
    seen[p] = 1;
    let x = w, y = h, right = 0, bottom = 0;
    for (let k = start; k < end; k++) {
      const col = queue[k] % w, row = Math.floor(queue[k] / w);
      x = Math.min(col, x); right = Math.max(right, col);
      y = Math.min(row, y); bottom = Math.max(bottom, row);
      for (let j = Math.max(0, row - 1); j <= Math.min(h - 1, row + 1); j++) {
        for (let i = Math.max(0, col - 1); i <= Math.min(w - 1, col + 1); i++) {
          const n = j * w + i;
          if (!seen[n] && data[n * 4 + 3]) {
            seen[n] = 1;
            queue[end++] = n;
          }
        }
      }
    }
    parts.push({ start, end, x, y, w: right - x + 1, h: bottom - y + 1 });
  }
  const pieces: Fragment[] = [];
  // 最大的连通笔画留在字身。其余点画和偏旁只在唱完后分开。
  parts.sort((a, b) => (b.end - b.start) - (a.end - a.start));
  for (const part of parts.slice(1)) {
    if (part.end - part.start < em * em * .00065) break;
    const bit = new ImageData(part.w, part.h);
    for (let i = part.start; i < part.end; i++) {
      const n = queue[i], k = (n % w - part.x + (Math.floor(n / w) - part.y) * part.w) * 4;
      bit.data[k] = bit.data[k + 1] = bit.data[k + 2] = 255;
      bit.data[k + 3] = data[n * 4 + 3];
      data[n * 4 + 3] = 0;
    }
    const phase = seed * 2.73 + pieces.length * 2.4;
    const side = Math.max(-1, Math.min(1, (part.x + part.w * .5 - w * .5) / (.43 * em)));
    pieces.push({
      ...layer(bit, part.x, part.y, em, metal),
      vx: side * 2.1 + 1.15 * Math.sin(phase),
      vy: .52 + 2.9 * Math.cos(phase * .83) ** 2,
      spin: 3.5 * Math.sin(phase * 1.31),
    });
    if (pieces.length === 8) break;
  }
  return pieces;
}

export class TossFace {
  private readonly ctx: CanvasRenderingContext2D;
  private readonly core: Layer;
  private readonly bits: Fragment[];
  private readonly glow: HTMLCanvasElement;
  private readonly em: number;
  private readonly seed: number;
  private readonly metal: TossMetal;
  readonly bounds: { x: number; y: number; width: number; height: number };
  scattered = false;

  constructor(el: HTMLSpanElement, text: string, base: number, size: number, width: number, seed: number, metal: TossMetal) {
    const em = this.em = Math.min(240, Math.floor(3072 / (width / base + .22)),
      Math.max(64, Math.ceil(size * Math.max(1.4, devicePixelRatio))));
    if (em < 16) throw new RangeError('Oversized lyric');
    this.seed = seed;
    this.metal = metal;
    const canvas = surface((width / base + .22) * em, em * 1.94);
    const w = canvas.width, h = canvas.height;
    const raster = surface(w, h).getContext('2d', { willReadFrequently: true })!;
    raster.font = el.style.fontWeight + ' ' + em + 'px ' + el.style.fontFamily;
    raster.textAlign = 'center';
    const metric = raster.measureText('Hg永');
    const baseline = (metric.actualBoundingBoxAscent - metric.actualBoundingBoxDescent) / 2;
    // 以实际墨迹的外接矩形作刚体，去掉字体行高和字面两侧的留白。
    const ink = raster.measureText(text);
    const ratio = Math.min(1, (width / base * em) / Math.max(1, ink.width));
    this.bounds = {
      x: (ink.actualBoundingBoxRight - ink.actualBoundingBoxLeft) * ratio / (2 * em),
      y: (baseline + (ink.actualBoundingBoxDescent - ink.actualBoundingBoxAscent) / 2) / em,
      width: (ink.actualBoundingBoxRight + ink.actualBoundingBoxLeft) * ratio / em,
      height: (ink.actualBoundingBoxAscent + ink.actualBoundingBoxDescent) / em,
    };
    raster.fillStyle = 'white';
    raster.fillText(text, w / 2, h / 2 + baseline, width / base * em);
    const pixels = raster.getImageData(0, 0, w, h);
    const silhouette = new ImageData(new Uint8ClampedArray(pixels.data), w, h);
    this.bits = separate(pixels, em, seed, metal);
    this.core = layer(pixels, 0, 0, em, metal);
    this.glow = glowOf(silhouette, em, metal);
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Canvas unavailable');
    this.ctx = context;
    canvas.className = 'toss-face';
    canvas.setAttribute('aria-hidden', 'true');
    canvas.style.width = w / em * base + 'px';
    canvas.style.height = h / em * base + 'px';
    el.append(canvas);
    el.classList.add('has-face');
  }

  paint(time: number, phase: number, singing: number, progress: number, scatter: boolean, look: TossLook) {
    const ctx = this.ctx, em = this.em, w = ctx.canvas.width, h = ctx.canvas.height;
    const metal = this.metal;
    const t = time * .001 * look.flowSpeed, p = this.seed;
    const apex = limit(1 - Math.abs(phase) / .53);
    const flow = Math.sin(t * 2.15 + p) * (.45 + apex * .55) * look.flow;
    const liquid = limit(.26 + singing * .66 + apex * .12);
    const parts = [this.core, ...this.bits];
    const draw = (key: 'ink' | 'depth' | 'hi' | 'lo' | 'spec' | 'rim', dx = 0, dy = 0) => {
      for (const part of parts) ctx.drawImage(part[key], part.x + dx, part.y + dy);
    };
    ctx.save();
    ctx.clearRect(0, 0, w, h);

    if (metal.pearl) {
      draw('ink');
      ctx.globalCompositeOperation = 'source-in';
      const y = h * .5 + em * flow * .055;
      const tint = mixTossColor('#c4d5ef', look.accent, .34 * look.irid);
      const silk = ctx.createLinearGradient(0, y - .49*em, .15*em, y + .53*em);
      silk.addColorStop(0, '#ffffff');
      silk.addColorStop(.44, mixTossColor('#eff5ff', '#fff5da', singing));
      silk.addColorStop(1, mixTossColor(tint, '#ffedc8', singing * .72));
      ctx.fillStyle = silk;
      ctx.fillRect(0,0,w,h);
      if (singing > .001) {
        const x = progress * (w + .55*em) - .275*em;
        const light = ctx.createLinearGradient(x-.48*em,0,x+.24*em,.18*em);
        light.addColorStop(0, '#fff5de00');
        light.addColorStop(.48, '#fffef5');
        light.addColorStop(1, '#fff5de00');
        ctx.globalCompositeOperation = 'source-atop';
        ctx.globalAlpha = limit(singing * look.shine);
        ctx.fillStyle = light;
        ctx.fillRect(0,0,w,h);
      }
      ctx.globalCompositeOperation = 'destination-over';
      ctx.globalAlpha = limit(.21 * look.relief);
      draw('ink',0,em*.009);
      if (!scatter && look.glow > 0) {
        ctx.globalAlpha = limit(look.glow * (.08 + .62 * singing));
        ctx.drawImage(this.glow,0,0);
      }
    } else {
      // 字后外发光只在主字身绘制，散落后的碎片沿用各自截取的灯面。
      if (!scatter && look.glow > 0) {
        ctx.globalCompositeOperation = 'lighter';
        ctx.globalAlpha = limit(look.glow * (.30 + .28 * singing + .22 * apex));
        ctx.drawImage(this.glow, 0, 0);
      }

      // 立体厚度：两层错位的字身把字面垫出厚度。
      ctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = limit(.6 + .16 * liquid);
      draw('depth', em * .008, em * .011);
      ctx.globalAlpha = limit(.36 + .14 * liquid);
      draw('depth', em * .018, em * .024);

      // 主字面：环境反射金属渐变。
      ctx.globalAlpha = 1;
      draw('ink');
      ctx.globalCompositeOperation = 'source-in';
      const cx = w / 2, cy = h / 2 + em * (.11 * flow + .18 * phase);
      const slope = em * (.14 * Math.sin(t * 1.34 + p) + phase * .16);
      const metalFill = ctx.createLinearGradient(cx - slope, cy - .66 * em, cx + slope, cy + .66 * em);
      for (const [offset, color] of metal.metal) metalFill.addColorStop(offset, color);
      ctx.fillStyle = metalFill;
      ctx.fillRect(0, 0, w, h);

      // 第二道环境反射：沿字面缓慢漂移的窄亮带，像液态金属表面滑过的天光。
      ctx.globalCompositeOperation = 'source-atop';
      const band = .5 + .36 * Math.sin(t * .9 + p * 1.3 + phase * 1.2);
      const bandFill = ctx.createLinearGradient(cx - em * 1.1, cy - em * .8, cx + em * 1.1, cy + em * .8);
      const stops: [number, number][] = [
        [0, 0], [limit(band - .22), 0], [limit(band - .08), .55], [limit(band + .05), .78], [limit(band + .22), 0], [1, 0],
      ];
      for (const [offset, alpha] of stops) bandFill.addColorStop(offset, rgba(metal.edge, alpha));
      ctx.globalAlpha = limit(.8 + .2 * apex);
      ctx.fillStyle = bandFill;
      ctx.fillRect(0, 0, w, h);

      // 虹彩薄膜：随演唱和抛物线顶点增强，中心混入封面主色 / 风格主色。
      if (look.irid > 0) {
        const [c1, c2, c3] = metal.irid;
        const irid = ctx.createLinearGradient(cx - em * 1.15, cy - em * .72, cx + em * 1.15, cy + em * .72);
        irid.addColorStop(0, c1);
        irid.addColorStop(.32, look.accent);
        irid.addColorStop(.66, c2);
        irid.addColorStop(1, c3);
        ctx.globalAlpha = limit(.42 * look.irid * (.35 + .65 * liquid));
        ctx.fillStyle = irid;
        ctx.fillRect(0, 0, w, h);
      }

      // 柔和泛白，压低金属渐变的硬对比。
      ctx.globalAlpha = limit(.45 + .25 * (1 - liquid));
      ctx.fillStyle = metal.wash;
      ctx.fillRect(0, 0, w, h);

      // 浮雕与高光层。
      ctx.globalCompositeOperation = 'source-over';
      if (look.relief > 0) {
        ctx.globalAlpha = limit(.95 * look.relief);
        draw('lo');
        ctx.globalAlpha = limit((.5 + .28 * liquid) * look.relief);
        draw('hi');
        ctx.globalAlpha = limit((.55 + .3 * liquid) * look.relief);
        draw('rim');
        ctx.globalAlpha = limit((.72 + .28 * liquid) * look.relief);
        draw('spec');
      }

      // 演唱时反光沿着字面从左扫到右，其余时间随抛物线变化。
      ctx.globalCompositeOperation = 'source-atop';
      const dx = progress > 0 && progress < 1 ? w * progress + (progress - .5) * .48 * em
        : w * (.5 + .85 * Math.sin(t * 1.7 + p * .35 + phase * 1.8));
      const shine = ctx.createLinearGradient(dx - .26 * em, 0, dx + .21 * em, em * .16);
      shine.addColorStop(0, '#ffffff00');
      shine.addColorStop(.42, '#ffffff66');
      shine.addColorStop(.52, '#ffffffd8');
      shine.addColorStop(.72, '#ffffff3d');
      shine.addColorStop(1, '#ffffff00');
      ctx.globalAlpha = limit(look.shine * liquid);
      ctx.fillStyle = shine;
      ctx.fillRect(0, 0, w, h);
      const glint = ctx.createLinearGradient(dx + .24 * em, 0, dx + .32 * em, em * .08);
      glint.addColorStop(0, '#ffffff00');
      glint.addColorStop(.5, '#ffffffcc');
      glint.addColorStop(1, '#ffffff00');
      ctx.globalAlpha = limit(look.shine * liquid * .8);
      ctx.fillStyle = glint;
      ctx.fillRect(0, 0, w, h);

      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = 'source-over';
    }
    ctx.restore();
    this.scattered = scatter;
    if (!scatter) {
      for (const bit of this.bits) bit.tile?.remove();
      return;
    }
    // 截取尾音这一帧的字面，保留每个偏旁原有的光泽。
    // 分离后的画布与字身同级，因此不会在原来字框的边缘截断。
    for (const bit of this.bits) {
      const tile = bit.tile ??= surface(bit.ink.width, bit.ink.height);
      const ink = tile.getContext('2d')!;
      ink.globalCompositeOperation = 'copy';
      ink.drawImage(bit.ink, 0, 0);
      ink.globalCompositeOperation = 'source-in';
      ink.drawImage(ctx.canvas, -bit.x, -bit.y);
      tile.className = 'toss-face';
      tile.setAttribute('aria-hidden', 'true');
      tile.style.width = tile.width / em + 'em';
      tile.style.height = tile.height / em + 'em';
      if (!tile.parentNode) ctx.canvas.parentElement!.append(tile);
    }
    if (this.bits.length) {
      ctx.globalCompositeOperation = 'destination-in';
      ctx.drawImage(this.core.ink, 0, 0);
      ctx.globalCompositeOperation = 'source-over';
    }
  }

  fall(seconds: number, strength = 1) {
    const { width, height } = this.ctx.canvas;
    for (const bit of this.bits) {
      if (!bit.tile) continue;
      const x = (bit.x + bit.ink.width / 2 - width / 2) / this.em + bit.vx * seconds * strength;
      const y = (bit.y + bit.ink.height / 2 - height / 2) / this.em + bit.vy * seconds * strength;
      bit.tile.style.transform = `translate3d(${x}em,${y}em,0) rotate(${bit.spin * seconds * strength}rad)`;
    }
  }
}
