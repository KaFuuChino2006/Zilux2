export const signalKey = 'zilux2.signal';
export type PulseSource = 'sound' | 'beat';
export type SignalSwitchMode = 'mix' | 'sync' | 'sweep';
export interface SignalOptions {
  chance: number;
  restMs: number;
  invert: boolean;
  followCover: boolean;
  /** 随机配色：每换一句随机抽几种颜色重组舞台（优先于冷暖/封面）。 */
  randomPalette: boolean;
  glitch: number;
  /** Probability (%) of a short random CRT strobe burst on any TV. */
  flicker: number;
  cameraGlitch: number;
  /** Intensity of the full-frame lens distortion played during auto orbit. */
  turnFx: number;
  /** Bitmask of enabled lens looks (bit 0..7; default = prism + barrel). */
  turnStyles: number;
  /** How long (ms) the lens distortion stays on after an auto orbit starts. */
  turnMs: number;
  transition: number;
  spotlights: number;
  glow: number;
  lightStyles: number;
  lightRandom: boolean;
  lightEvery: number;
  lightGlide: number;
  lampFlow: number;
  lampFlowSpeed: number;
  audioPulse: number;
  /** Which signal drives each rhythm layer; chosen independently. */
  lampSource: PulseSource;
  beamSource: PulseSource;
  styleSource: PulseSource;
  /** 换句镜头撞击：与文闪同一套弹性参数。 */
  shakeChance: number;
  shakeElastic: number;
  shakeX: number;
  shakeY: number;
  shakeZ: number;
  shakeDepth: number;
  shakeRollDeg: number;
  shakeAttack: number;
  shakeSwing: number;
  shakeAt: number;
  shakeDamping: number;
  shakeSpeedDamp: number;
  shakeSpeedFrom: number;
  /** 歌词电视换画面：逐词触发概率、同时/顺序模式与顺序间隔（毫秒）。 */
  wordSwitch: number;
  switchMode: SignalSwitchMode;
  sweepGap: number;
  /** 歌词电视背景：-1 = 自动随机，0..12 = 固定主题（见 signalWorld 的 lyricBackdrops）。 */
  backdrop: number;
}
export const signalDefaults: SignalOptions = {
  chance: 35,
  restMs: 0,
  invert: false,
  followCover: false,
  randomPalette: true,
  glitch: 80,
  flicker: 30,
  cameraGlitch: 55,
  turnFx: 75,
  turnStyles: (1 << 2) | (1 << 3),
  turnMs: 900,
  transition: 80,
  spotlights: 100,
  glow: 75,
  lightStyles: 63,
  lightRandom: true,
  lightEvery: 8,
  lightGlide: 40,
  lampFlow: 100,
  lampFlowSpeed: 200,
  audioPulse: 150,
  lampSource: 'sound',
  beamSource: 'sound',
  styleSource: 'sound',
  shakeChance: 40,
  shakeElastic: 3.4,
  shakeX: 51,
  shakeY: 73,
  shakeZ: 18,
  shakeDepth: 0,
  shakeRollDeg: 6.5,
  shakeAttack: 0.32,
  shakeSwing: 0.4,
  shakeAt: 0,
  shakeDamping: 1.85,
  shakeSpeedDamp: 161,
  shakeSpeedFrom: 20,
  wordSwitch: 45,
  switchMode: 'mix',
  sweepGap: 65,
  backdrop: -1,
};

export function signalOptions(): SignalOptions {
  let raw: Partial<SignalOptions> & { minGap?: number } = {};
  try {
    raw = JSON.parse(localStorage.getItem(signalKey) || '{}') ?? {};
  } catch {}
  function percent(
    key:
      | 'chance'
      | 'glitch'
      | 'flicker'
      | 'cameraGlitch'
      | 'turnFx'
      | 'transition'
      | 'spotlights'
      | 'glow'
      | 'lightGlide'
      | 'lampFlow'
      | 'audioPulse',
    max = 100,
  ) {
    const value = raw[key];
    return typeof value === 'number' && Number.isFinite(value)
      ? Math.min(max, Math.max(0, value))
      : signalDefaults[key];
  }
  const styles = raw.lightStyles;
  let every = raw.lightEvery;
  // The first release shipped with a 4-beat hold, which felt rushed. Migrate
  // that old default once; afterwards an explicit choice of 4 is respected.
  const lightV2Key = signalKey + '.lightV2';
  let lightV2 = true;
  try {
    lightV2 = localStorage.getItem(lightV2Key) === '1';
    if (!lightV2) {
      if (every === 4) every = signalDefaults.lightEvery;
      localStorage.setItem(lightV2Key, '1');
    }
  } catch {}
  const flowSpeed = raw.lampFlowSpeed;
  const range = (key: keyof SignalOptions, lo: number, hi: number, fallback: number) => {
    const value = raw[key];
    return typeof value === 'number' && Number.isFinite(value) ? Math.min(hi, Math.max(lo, value)) : fallback;
  };
  // Older versions gated on both neighbouring lines. Preserve extra spacing
  // requested above the old default, without excluding short lines.
  const rest = raw.restMs ?? (typeof raw.minGap === 'number' ? raw.minGap - 3200 : 0);
  return {
    chance: percent('chance'),
    restMs: Number.isFinite(rest) ? Math.min(8000, Math.max(0, rest)) : signalDefaults.restMs,
    invert: raw.randomPalette === true ? false : raw.invert === true,
    followCover: raw.randomPalette === true ? false : raw.followCover === true,
    randomPalette: typeof raw.randomPalette === 'boolean' ? raw.randomPalette : signalDefaults.randomPalette,
    glitch: percent('glitch'),
    flicker: percent('flicker'),
    cameraGlitch: percent('cameraGlitch'),
    turnFx: percent('turnFx'),
    turnStyles:
      typeof raw.turnStyles === 'number' && Number.isFinite(raw.turnStyles)
        ? Math.trunc(raw.turnStyles) & 255
        : signalDefaults.turnStyles,
    turnMs: range('turnMs', 100, 4000, signalDefaults.turnMs),
    transition: percent('transition'),
    spotlights: percent('spotlights'),
    glow: percent('glow'),
    lightStyles:
      typeof styles === 'number' && Number.isFinite(styles) ? (Math.trunc(styles) & 63) || 63 : signalDefaults.lightStyles,
    lightRandom: raw.lightRandom !== false,
    lightEvery:
      typeof every === 'number' && Number.isFinite(every)
        ? Math.min(16, Math.max(1, Math.round(every)))
        : signalDefaults.lightEvery,
    lightGlide: percent('lightGlide'),
    lampFlow: percent('lampFlow'),
    lampFlowSpeed:
      typeof flowSpeed === 'number' && Number.isFinite(flowSpeed)
        ? Math.min(200, Math.max(0, flowSpeed))
        : signalDefaults.lampFlowSpeed,
    audioPulse: percent('audioPulse', 150),
    lampSource: raw.lampSource === 'sound' || raw.lampSource === 'beat' ? raw.lampSource : signalDefaults.lampSource,
    beamSource: raw.beamSource === 'sound' || raw.beamSource === 'beat' ? raw.beamSource : signalDefaults.beamSource,
    styleSource: raw.styleSource === 'sound' || raw.styleSource === 'beat' ? raw.styleSource : signalDefaults.styleSource,
    shakeChance: range('shakeChance', 0, 100, signalDefaults.shakeChance),
    shakeElastic: range('shakeElastic', 0.3, 5, signalDefaults.shakeElastic),
    shakeX: range('shakeX', 0, 320, signalDefaults.shakeX),
    shakeY: range('shakeY', 0, 320, signalDefaults.shakeY),
    shakeZ: range('shakeZ', 0, 400, signalDefaults.shakeZ),
    shakeDepth: range('shakeDepth', 0, 24, signalDefaults.shakeDepth),
    shakeRollDeg: range('shakeRollDeg', 0, 8, signalDefaults.shakeRollDeg),
    shakeAttack: range('shakeAttack', 0.01, 0.6, signalDefaults.shakeAttack),
    shakeSwing: range('shakeSwing', 0, 4, signalDefaults.shakeSwing),
    shakeAt: range('shakeAt', 0, 100, signalDefaults.shakeAt),
    shakeDamping: range('shakeDamping', 0.2, 6, signalDefaults.shakeDamping),
    shakeSpeedDamp: range('shakeSpeedDamp', 0, 200, signalDefaults.shakeSpeedDamp),
    shakeSpeedFrom: range('shakeSpeedFrom', 0, 3000, signalDefaults.shakeSpeedFrom),
    wordSwitch: range('wordSwitch', 0, 100, signalDefaults.wordSwitch),
    switchMode: raw.switchMode === 'sync' || raw.switchMode === 'sweep' ? raw.switchMode : 'mix',
    sweepGap: range('sweepGap', 0, 250, signalDefaults.sweepGap),
    backdrop:
      typeof raw.backdrop === 'number' && Number.isFinite(raw.backdrop) && raw.backdrop >= 0
        ? Math.min(12, Math.floor(raw.backdrop))
        : signalDefaults.backdrop,
  };
}
