export const settingsKey = 'zilux2.classroom';
export const defaults = { quality: 1, angle: 0, zoom: 0, motion: 1, wind: 100, light: 0, ink: 0, guide: 28, size: 100, doodles: 1, writing: 0 };
export type Settings = typeof defaults;
export const chalk = ['#fffbe7', '#ffe581', '#ffb6c7', '#98f3ef'];

export function settings(): Settings {
  const value = { ...defaults };
  const max = { quality: 1, angle: 2, zoom: 52, motion: 1, wind: 150, light: 2, ink: 3, guide: 75, size: 135, doodles: 1, writing: 1 };
  try {
    const raw = JSON.parse(localStorage.getItem(settingsKey) || '{}');
    for (const key of Object.keys(value) as (keyof Settings)[]) {
      if (Number.isInteger(raw[key])) value[key] = Math.max(key === 'size' ? 65 : 0, Math.min(max[key], raw[key]));
    }
  } catch { /* storage unavailable */ }
  return value;
}
