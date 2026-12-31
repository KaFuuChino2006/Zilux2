import { designs, entries, exits, idles, lettering } from './kineticDesigns';
import { cameraRoutes } from './kineticRoutes';
import { routeDefaults, routeRanges } from './kineticRouteSettings';
export const kineticKey = 'zilux2.kinetic.settings';
// Only menus have a last choice. Numeric bounds describe the convenient slider span.
const baseDefaults = {
  palette: 0,
  layout: 0,
  posterSeries: 0,
  // 新用户的默认观感：按语言自动拆词、每镜约三个词；仍可在「自动拆词」中切回逐字排版。
  wordSplit: 1,
  wordChunk: 3,
  wordGroup: 3,
  route: 0,
  routeMix: 0,
  routeMixMask: 0,
  entry: 0,
  exit: 0,
  exitTime: 100,
  exitTravel: 100,
  exitStagger: 100,
  lettering: 0,
  finish: 0,
  idle: 0,
  typeTime: 100,
  sequence: 100,
  braking: 100,
  overlap: 100,
  size: 100,
  spacing: 100,
  leading: 100,
  slant: 100,
  outline: 100,
  offset: 100,
  density: 110,
  pattern: 100,
  scatter: 100,
  halftone: 100,
  echo: 100,
  flow: 100,
  travel: 100,
  rush: 100,
  settle: 100,
  layerStagger: 100,
  spring: 100,
  softness: 115,
  damping: 100,
  squash: 100,
  landing: 24,
  bounceEvery: 3,
  bob: 100,
  wave: 100,
  spread: 100,
  motion: 100,
  lineDistance: 180,
  spin: 85,
  stagger: 7,
  zoom: 100,
  sweep: 100,
  parallax: 100,
  focus: 100,
  brakeFocus: 100,
  cutSpan: 100,
  follow: 100,
  track: 60,
  trackSmooth: 100,
  pace: 100,
  // 与文闪「印刷与画质」保持同一套默认观感。
  lensDistortion: 0.75,
  rgbShift: 0,
  grain: 0.05,
  contrast: 0,
  vignette: 0,
};
export const kineticDefaults = { ...baseDefaults, ...routeDefaults };
export type KineticSettings = typeof kineticDefaults;
const menuMax = {
  palette: 9, layout: designs.length, posterSeries: 1, wordSplit: 1, route: cameraRoutes.length - 1, routeMix: 1,
  entry: entries.length - 1, lettering: lettering.length - 1, finish: 4, idle: idles.length - 1,
  exit: exits.length - 1,
};
export type KineticMenu = keyof typeof menuMax;
export type KineticControl = Exclude<keyof KineticSettings, KineticMenu>;
const baseRanges: Record<Exclude<keyof typeof baseDefaults, KineticMenu>, [number, number]> = {
  typeTime: [0, 240],
  routeMixMask: [0, 268435455],
  wordChunk: [1, 6],
  wordGroup: [1, 8],
  exitTime: [0, 240],
  exitTravel: [0, 250],
  exitStagger: [0, 250],
  sequence: [0, 260],
  braking: [0, 260],
  overlap: [0, 200],
  size: [1, 220],
  spacing: [0, 300],
  leading: [0, 240],
  slant: [-250, 250],
  outline: [0, 300],
  offset: [-250, 300],
  density: [0, 260],
  pattern: [0, 250],
  scatter: [0, 300],
  halftone: [0, 250],
  echo: [0, 250],
  flow: [-300, 300],
  travel: [-250, 250],
  rush: [0, 250],
  settle: [0, 300],
  layerStagger: [0, 300],
  spring: [0, 300],
  softness: [1, 300],
  damping: [0, 300],
  squash: [0, 250],
  landing: [0, 160],
  bounceEvery: [0, 12],
  bob: [-250, 250],
  wave: [0, 250],
  spread: [0, 160],
  motion: [0, 250],
  lineDistance: [0, 360],
  spin: [-250, 250],
  stagger: [-30, 30],
  zoom: [-260, 260],
  sweep: [-250, 250],
  parallax: [0, 240],
  focus: [0, 260],
  brakeFocus: [0, 260],
  cutSpan: [0, 200],
  follow: [0, 230],
  track: [-200, 250],
  trackSmooth: [1, 250],
  pace: [-300, 300],
  lensDistortion: [-2, 2],
  rgbShift: [0, 1],
  grain: [0, 1],
  contrast: [0, 1],
  vignette: [0, 2],
};
export const kineticRanges: Record<KineticControl, [number, number]> = { ...baseRanges, ...routeRanges };
export function kineticNumber(key: KineticControl, v: number) {
  if (!Number.isFinite(v)) return kineticDefaults[key];
  const min = kineticRanges[key][0];
  if (min < 0) return v;
  if (min > 0 && v <= 0) return kineticDefaults[key];
  return Math.max(0, v);
}

// Each strength controls a horizontal Bézier handle. At 100% both spans
// are 0.70. Even large typed values keep the time axis strictly increasing.
export const cutHandle = (strength: number) => 0.9 - 30 / (50 + Math.max(0, strength));
export function handleStrength(span: number) {
  const length = Math.max(0.30, Math.min(0.895, span));
  return Math.round((30 / (0.9 - length) - 50) * 10) / 10;
}

export function kineticSettings(): KineticSettings {
  const settings = { ...kineticDefaults };
  try {
    const input = JSON.parse(localStorage.getItem(kineticKey) || '{}');
    for (const key of Object.keys(kineticRanges) as KineticControl[])
      settings[key] = kineticNumber(key, input?.[key]);
    // Older presets used one strength for both halves of the cut.
    if (!Number.isFinite(input?.brakeFocus)) settings.brakeFocus = settings.focus;
    for (const key of Object.keys(menuMax) as KineticMenu[]) {
      const max = menuMax[key];
      const value = input?.[key];
      if (Number.isInteger(value) && value >= 0 && value <= max) settings[key] = value;
    }
  } catch {
    /* Isolated preview storage can be unavailable. */
  }
  return settings;
}
