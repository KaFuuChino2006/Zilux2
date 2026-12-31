export const inkflightKey = 'zilux2.inkflight.settings';
export const defaults = { light: 0, coverColor: 1, route: 5, level: 1, turnAngle: 0, size: 100, motion: 100, depth: 100, dust: 100, thread: 1, objects: 1,
  focus: 0, brakeFocus: 512.6, stagger: 5, cutMs: 960, overlap: 32,
  pan: 130, zoom: 160, roll: 100, follow: 0, angle: 100, sentenceDepth: 0,
  shadow: 55, softness: 65, windowSize: 100, windowTilt: 21, parallax: 100, panes: 2,
  entry: 0, flip: 100, typeTime: 100, bounce: 100, shine: 45, stroke: 100, drawTime: 100,
};
export type InkflightSettings = typeof defaults;
export const ranges = {
  light: [0, 2], coverColor: [0, 1], level: [0, 1], turnAngle: [0, 360], size: [65, 140], motion: [0, 135], depth: [0, 160],
  dust: [0, 150], thread: [0, 1], objects: [0, 1], route: [0, 6],
  focus: [0, 5950], brakeFocus: [0, 5950], stagger: [-20, 20], cutMs: [300, 1800], overlap: [8, 65],
  pan: [0, 160], zoom: [0, 160], roll: [0, 160], follow: [0, 150], angle: [0, 140], sentenceDepth: [0, 220],
  shadow: [0, 100], softness: [0, 100], windowSize: [50, 180], windowTilt: [-65, 65],
  parallax: [0, 180], panes: [1, 3], entry: [0, 6], flip: [0, 125], typeTime: [40, 175], bounce: [0, 200],
  shine: [0, 180], stroke: [25, 250], drawTime: [40, 180],
} as const;

export function inkflightSettings(): InkflightSettings {
  const options = { ...defaults };
  try {
    const raw = JSON.parse(localStorage.getItem(inkflightKey) || '{}');
    for (const key of Object.keys(defaults) as (keyof InkflightSettings)[]) {
      const [lo, hi] = ranges[key];
      if (Number.isFinite(raw?.[key])) options[key] = Math.max(lo, Math.min(hi, key === 'focus' || key === 'brakeFocus' ? raw[key] : Math.round(raw[key])));
    }
  } catch { /* 损坏的设置恢复到初始效果。 */ }
  return options;
}
