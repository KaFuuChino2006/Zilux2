/** AM 样式（Apple Music 歌词舞台）的可调参数：保存在本地，面板里改完即时生效。 */

export interface AmSettings {
  /** 下一句跟上的延后时间，毫秒。 */
  step: number;
  /** 整块歌词移动一次的时长，毫秒。 */
  duration: number;
  /** 滚动手感的平滑系数：越小越跟手，越大越黏。 */
  smooth: number;
  /** 唱词所在的高度比例（0.15~0.5）。 */
  activeRatio: number;
  /** 整句抬升幅度（em）。 */
  lineLift: number;
  /** 逐词抬升幅度（em）。 */
  wordLift: number;
  /** 歌词字号缩放。 */
  fontScale: number;
  /** 行距。 */
  lineHeight: number;
  /** 未唱字的底色亮度。 */
  idle: number;
  /** 辉光强度。 */
  glow: number;
  /** 背景模糊半径，px。 */
  bgBlur: number;
  /** 背景饱和度。 */
  bgSat: number;
  /** 背景亮度倍数（只作用于封面虚化的背景层，不影响歌词和封面）。 */
  bgBright: number;
  /** 背景暗角浓度。 */
  bgDim: number;
  /** 背景旋转一圈的秒数；0 表示停止旋转。 */
  bgSpin: number;
  /** 上一句留在场上的不透明度。 */
  prevOpacity: number;
  /** 上一句留在场上的模糊半径，px。 */
  prevBlur: number;
  /** 上一句退场淡出时长，毫秒。 */
  exitMs: number;
  /** 长音高亮辉光的强度倍数。 */
  hotGlow: number;
  /** 长音词是否使用金色；关闭时保持普通歌词色。 */
  hotGold: boolean;
  /** 手动滚动后保持浏览的时间，秒。 */
  manualHold: number;
  /** 播放时封面放大倍数。 */
  coverZoom: number;
  /** 是否显示译文。 */
  showTrans: boolean;
  /** 是否显示句前三白点。 */
  showDots: boolean;
  /** 左右分层：auto 只在歌词带「名字：」前缀时分层；always 按句交替；off 关闭。 */
  duetMode: 'auto' | 'always' | 'off';
}

const KEY = 'zilux2.am-settings';

export const AM_SETTINGS_DEFAULT: AmSettings = {
  // 2026-12-09 按维护者当前调好的那套固化为默认值（原来是他本机保存值）。
  step: 100,
  duration: 660,
  smooth: 58,
  activeRatio: 0.26,
  lineLift: 0.16,
  wordLift: 0.1,
  fontScale: 1,
  lineHeight: 1.38,
  idle: 0.52,
  glow: 1.6,
  bgBlur: 72,
  bgSat: 2.35,
  // 原来的 CSS 固定亮度是 1.14，观感偏亮；默认压到 0.9，可在面板里 0.30~1.50 之间调。
  bgBright: 0.9,
  bgDim: 0.28,
  bgSpin: 96,
  prevOpacity: 0.36,
  prevBlur: 0.9,
  exitMs: 260,
  hotGlow: 1,
  hotGold: true,
  manualHold: 2,
  coverZoom: 1.045,
  showTrans: true,
  showDots: true,
  duetMode: 'auto',
};

export const AM_SETTINGS_RANGES: Array<{
  key: Exclude<keyof AmSettings, 'showTrans' | 'showDots' | 'hotGold' | 'duetMode'>;
  label: string;
  min: number;
  max: number;
  step: number;
  unit: string;
  hint: string;
}> = [
  { key: 'step', label: '抬升延后', min: 0, max: 800, step: 20, unit: 'ms', hint: '下一句比当前句晚多久开始抬升；越小越连贯，越大越有台阶感。' },
  { key: 'duration', label: '抬升时长', min: 200, max: 1400, step: 20, unit: 'ms', hint: '整块歌词移动一次用多久；长一点更柔，短一点更利落。' },
  { key: 'activeRatio', label: '唱词高度', min: 0.15, max: 0.5, step: 0.01, unit: '%', hint: '当前句停在窗口的哪个高度（比例）；越小越靠上。' },
  { key: 'lineLift', label: '整句抬升', min: 0.02, max: 0.3, step: 0.01, unit: 'em', hint: '当前句相对其它句多抬多少。' },
  { key: 'wordLift', label: '逐词抬升', min: 0.02, max: 0.16, step: 0.005, unit: 'em', hint: '每个词唱到时抬起的幅度。' },
  { key: 'fontScale', label: '字号缩放', min: 0.7, max: 1.4, step: 0.02, unit: '×', hint: '歌词字号整体缩放。' },
  { key: 'lineHeight', label: '行距', min: 1.15, max: 1.85, step: 0.01, unit: '', hint: '歌词行与行之间的距离。' },
  { key: 'idle', label: '未唱亮度', min: 0.2, max: 0.8, step: 0.02, unit: '', hint: '还没唱到的字有多亮。' },
  { key: 'glow', label: '辉光强度', min: 0, max: 2, step: 0.05, unit: '×', hint: '长音字的发光强度。' },
  { key: 'smooth', label: '滚轮跟随', min: 20, max: 200, step: 4, unit: '', hint: '滚轮和拖拽的跟随快慢：越小越跟手，越大越黏手。' },
  { key: 'bgBlur', label: '背景模糊', min: 40, max: 140, step: 4, unit: 'px', hint: '封面铺底后的模糊半径。' },
  { key: 'bgSat', label: '背景饱和', min: 1, max: 3, step: 0.05, unit: '×', hint: '背景颜色浓度。' },
  { key: 'bgBright', label: '背景亮度', min: 0.3, max: 1.5, step: 0.02, unit: '×', hint: '封面虚化背景的明暗倍数；调低压暗背景，调高提亮，只影响背景层，不改歌词与封面。' },
  { key: 'bgDim', label: '背景暗角', min: 0, max: 0.6, step: 0.02, unit: '', hint: '四周压暗的程度。' },
  { key: 'bgSpin', label: '背景旋转', min: 0, max: 240, step: 4, unit: 's/圈', hint: '背景旋转一圈的秒数；0 关闭旋转。' },
  { key: 'prevOpacity', label: '上一句亮度', min: 0.1, max: 0.8, step: 0.02, unit: '', hint: '刚唱完的上一句留在场上的亮度。' },
  { key: 'prevBlur', label: '上一句模糊', min: 0, max: 6, step: 0.1, unit: 'px', hint: '上一句留场时的模糊半径。' },
  { key: 'exitMs', label: '退场时长', min: 120, max: 800, step: 20, unit: 'ms', hint: '上一句从亮到暗的淡出时长。' },
  { key: 'hotGlow', label: '长音辉光', min: 0, max: 2, step: 0.05, unit: '×', hint: '长音词金色高亮的辉光半径倍数。' },
  { key: 'manualHold', label: '手动停留', min: 2, max: 15, step: 0.5, unit: 's', hint: '手动滚动/拖拽结束后，暂停自动跟随的时间。' },
  { key: 'coverZoom', label: '封面放大', min: 1, max: 1.08, step: 0.005, unit: '×', hint: '播放时封面放大的倍数。' },
];

// 数值项不设硬上下限（面板里可以连续微调或直接输入任意有限数值）；
// 这里只拒绝非有限数，定义里的 min/max/step 仅作为步进与提示参考。
function pick(value: unknown, fallback: number, _min?: number, _max?: number): number {
  void _min;
  void _max;
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

export function amSettings(): AmSettings {
  let saved: Partial<AmSettings> = {};
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) saved = JSON.parse(raw) as Partial<AmSettings>;
  } catch {
    saved = {};
  }
  const base = AM_SETTINGS_DEFAULT;
  const result: AmSettings = {
    step: pick(saved.step, base.step, 0, 800),
    duration: pick(saved.duration, base.duration, 200, 1400),
    smooth: pick(saved.smooth, base.smooth, 20, 200),
    activeRatio: pick(saved.activeRatio, base.activeRatio, 0.15, 0.5),
    lineLift: pick(saved.lineLift, base.lineLift, 0.02, 0.3),
    wordLift: pick(saved.wordLift, base.wordLift, 0.02, 0.16),
    fontScale: pick(saved.fontScale, base.fontScale, 0.7, 1.4),
    lineHeight: pick(saved.lineHeight, base.lineHeight, 1.15, 1.85),
    idle: pick(saved.idle, base.idle, 0.2, 0.8),
    glow: pick(saved.glow, base.glow, 0, 2),
    bgBlur: pick(saved.bgBlur, base.bgBlur, 40, 140),
    bgSat: pick(saved.bgSat, base.bgSat, 1, 3),
    bgBright: pick(saved.bgBright, base.bgBright, 0.3, 1.5),
    bgDim: pick(saved.bgDim, base.bgDim, 0, 0.6),
    bgSpin: pick(saved.bgSpin, base.bgSpin, 0, 240),
    prevOpacity: pick(saved.prevOpacity, base.prevOpacity, 0.1, 0.8),
    prevBlur: pick(saved.prevBlur, base.prevBlur, 0, 6),
    exitMs: pick(saved.exitMs, base.exitMs, 120, 800),
    hotGlow: pick(saved.hotGlow, base.hotGlow, 0, 2),
    hotGold: typeof saved.hotGold === 'boolean' ? saved.hotGold : base.hotGold,
    // 老默认值 6s 视为「没改过」，迁到新的 2s；用户手动调过的其它值保持。
    manualHold: saved.manualHold === 6 ? base.manualHold : pick(saved.manualHold, base.manualHold, 2, 15),
    coverZoom: pick(saved.coverZoom, base.coverZoom, 1, 1.08),
    showTrans: typeof saved.showTrans === 'boolean' ? saved.showTrans : base.showTrans,
    showDots: typeof saved.showDots === 'boolean' ? saved.showDots : base.showDots,
    duetMode: saved.duetMode === 'always' || saved.duetMode === 'off' ? saved.duetMode : base.duetMode,
  };
  if (saved.manualHold === 6) saveAmSettings(result);
  return result;
}

export function saveAmSettings(next: AmSettings): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    /* 忽略 */
  }
  window.dispatchEvent(new CustomEvent('zilux2:am-settings'));
}

export function resetAmSettings(): void {
  saveAmSettings({ ...AM_SETTINGS_DEFAULT });
}
