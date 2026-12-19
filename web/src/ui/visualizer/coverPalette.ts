/**
 * 把封面提取出的 1–3 个代表色展开成 5 个渐变停靠色。
 *
 * 封面取色经常给出偏暗、偏灰的原始像素色；直接铺到玻璃质感的高光层上会显脏。
 * 这里只做两件事：把明度/饱和度托到可读的区间，再用 5 个平滑停靠色把封面
 * 主色、次色串成一条完整的渐变。输入没有有效颜色时返回 null，由调用方回退
 * 到内置的五色渐变。
 */

export type CoverRgb = [number, number, number];

interface Hsl {
  h: number;
  s: number;
  l: number;
}

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

function parseHex(hex: unknown): CoverRgb | null {
  if (typeof hex !== 'string') return null;
  const match = /^#([0-9a-f]{6})$/i.exec(hex.trim());
  if (!match) return null;
  const value = Number.parseInt(match[1], 16);
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255];
}

function rgbToHsl([r, g, b]: CoverRgb): Hsl {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const d = max - min;
  const l = (max + min) / 2;
  if (d < 1e-6) return { h: 0, s: 0, l };
  const s = d / (1 - Math.abs(2 * l - 1));
  let h: number;
  if (max === rn) h = ((gn - bn) / d) % 6;
  else if (max === gn) h = (bn - rn) / d + 2;
  else h = (rn - gn) / d + 4;
  return { h: (h * 60 + 360) % 360, s, l };
}

function hslToRgb({ h, s, l }: Hsl): CoverRgb {
  const hue = ((h % 360) + 360) % 360;
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
  const m = l - c / 2;
  let r = 0;
  let g = 0;
  let b = 0;
  if (hue < 60) [r, g, b] = [c, x, 0];
  else if (hue < 120) [r, g, b] = [x, c, 0];
  else if (hue < 180) [r, g, b] = [0, c, x];
  else if (hue < 240) [r, g, b] = [0, x, c];
  else if (hue < 300) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];
  return [
    Math.round(clamp((r + m) * 255, 0, 255)),
    Math.round(clamp((g + m) * 255, 0, 255)),
    Math.round(clamp((b + m) * 255, 0, 255)),
  ];
}

function hueDistance(a: number, b: number): number {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
}

function mixHsl(a: Hsl, b: Hsl, t: number): Hsl {
  let delta = b.h - a.h;
  if (delta > 180) delta -= 360;
  if (delta < -180) delta += 360;
  return {
    h: (a.h + delta * t + 360) % 360,
    s: a.s + (b.s - a.s) * t,
    l: a.l + (b.l - a.l) * t,
  };
}

function lift(color: Hsl, dl: number, dh = 0, ds = 1): Hsl {
  return {
    h: (color.h + dh + 360) % 360,
    s: clamp(color.s * ds, 0.34, 0.94),
    l: clamp(color.l + dl, 0.42, 0.76),
  };
}

function normalizedBase(color: Hsl): Hsl {
  // 无彩色像素不随机取红/绿；统一按冷灰蓝托起，仍保留“低饱和”的封面气质。
  if (color.s < 0.12) return { h: 212, s: 0.16, l: clamp(color.l, 0.46, 0.68) };
  return { h: color.h, s: clamp(color.s, 0.4, 0.9), l: clamp(color.l, 0.44, 0.7) };
}

function separated(prev: Hsl, current: Hsl): Hsl {
  const dh = hueDistance(prev.h, current.h);
  const dl = current.l - prev.l;
  if (dh < 20 && Math.abs(dl) < 0.11) {
    const shift = prev.h > 180 ? -20 : 20;
    return {
      h: (current.h + shift + 360) % 360,
      s: current.s,
      l: clamp(current.l + (prev.l > 0.55 ? -0.1 : 0.1), 0.42, 0.74),
    };
  }
  return current;
}

/**
 * @param palette 封面取色结果；可传 dominant + 调色板，按顺序取前 3 个有效且不重复的颜色。
 * @returns 恰好 5 个 RGB；没有任何有效色时返回 null。
 */
export function coverGradient(palette: readonly (string | null | undefined)[]): CoverRgb[] | null {
  const bases: Hsl[] = [];
  const seen = new Set<string>();
  if (!Array.isArray(palette)) return null;
  for (const raw of palette) {
    if (bases.length >= 3) break;
    const rgb = parseHex(raw);
    if (!rgb) continue;
    const key = rgb.join(',');
    if (seen.has(key)) continue;
    seen.add(key);
    bases.push(normalizedBase(rgbToHsl(rgb)));
  }
  if (bases.length === 0) return null;

  if (bases.length === 1) {
    const c = bases[0];
    return [
      hslToRgb(lift(c, 0.16, -16, 0.9)),
      hslToRgb(c),
      hslToRgb(lift(c, 0.06, 10)),
      hslToRgb(lift(c, 0.12, 26, 0.95)),
      hslToRgb(lift(c, 0.02, 8)),
    ];
  }

  const a = bases[0];
  const b = separated(a, bases[1]);
  if (bases.length === 2) {
    return [
      hslToRgb(lift(a, 0.13, -5, 0.88)),
      hslToRgb(a),
      hslToRgb(mixHsl(a, b, 0.5)),
      hslToRgb(b),
      hslToRgb(lift(b, 0.12, 6, 0.94)),
    ];
  }

  const c = separated(b, bases[2]);
  return [
    hslToRgb(lift(a, 0.13, -5, 0.88)),
    hslToRgb(a),
    hslToRgb(b),
    hslToRgb(mixHsl(b, c, 0.55)),
    hslToRgb(c),
  ];
}
