import type { CoverColors } from './coverColors';

// Hue in degrees, saturation and lightness in display space.
function tint(h: number, s: number, l: number) {
  const a = s * Math.min(l, 1 - l);
  const channel = (n: number) => {
    const k = (n + ((h + 720) % 360) / 30) % 12;
    return Math.round(255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))))
      .toString(16)
      .padStart(2, '0');
  };
  return '#' + channel(0) + channel(8) + channel(4);
}

function hueOf(hex: string) {
  const n = parseInt(hex.slice(1), 16);
  const r = n >> 16,
    g = (n >> 8) & 255,
    b = n & 255;
  const high = Math.max(r, g, b),
    range = high - Math.min(r, g, b);
  const hue = range ? 60 * (high === r ? (g - b) / range : high === g ? 2 + (b - r) / range : 4 + (r - g) / range) : 0;
  return { hue: (hue + 360) % 360, range };
}

export function paletteFor(index: number, choice: number, art: CoverColors | null, seed: number) {
  const presets = [
    [342, 22, 198, 266],
    [188, 221, 340, 263],
    [264, 313, 182, 215],
    [32, 352, 163, 322],
    [326, 280, 30, 206],
    [213, 171, 312, 254],
  ];
  let [h, a, b, c] = presets[choice >= 0 && choice < 4 ? choice : index % presets.length];
  let sat = 0.73;
  if (choice === 4) {
    const samples = art ? [art.dominant, ...art.palette].map(hueOf) : [];
    const source = samples.find((s) => s.range > 23);
    const center = source?.hue ?? (seed >>> 0) % 360;
    const delta = samples
      .map((s) => ({ d: ((s.hue - center + 540) % 360) - 180, r: s.range }))
      .find((s) => s.r > 20 && Math.abs(s.d) > 14 && Math.abs(s.d) < 50)?.d;
    const step = delta ?? 32;
    h = center + [0, 9, -8, 5, -12, 3][index % 6];
    a = h + step;
    b = h - step * 0.89;
    c = h + step * 0.56;
    sat = source?.range ? Math.min(0.76, 0.52 + source.range / 820) : 0.48;
  }
  // Pastel fields, baked shadow, syrup, second flavour and a dark keyline.
  const shadow = choice === 4 ? h - 19 : c;
  return [
    tint(h, sat, 0.895),
    tint(h, sat, 0.772),
    tint(a, sat + 0.03, 0.827),
    tint(b, sat - 0.06, 0.797),
    tint(c, sat - 0.13, 0.712),
    tint(shadow, 0.38, 0.455),
    tint(h, sat, 0.562),
    tint(choice === 4 ? a : c, sat - 0.04, 0.596),
    tint(shadow, 0.37, 0.315),
  ];
}
