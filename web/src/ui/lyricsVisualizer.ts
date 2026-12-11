/**
 * 软件底部的音频可视化。
 *
 * 它不再属于歌词页：挂在 body 上，固定贴住窗口底边、从左到右铺满；
 * 播放条（z-index 60）盖在它上面，所以看起来是「从控制条后面长出来」。
 *
 * 与「歌词样式」（classic / rise / wave / swing / typewriter / spin）正交 ——
 * 六种字幕动效都能各自配任意一种可视化，因此这里是独立的一份偏好，
 * 存在 localStorage 里，不进宿主设置。
 */

import { WallpaperVisualizer } from './wallpaperVisualizer';

export type LyricVisualStyle = 'off' | 'spectrum' | 'wave' | 'particles';

const STORE_KEY = 'zilux2.lyricVisualizer';
const PREFS_KEY = 'zilux2.lyricVisualizerPrefs';

/**
 * 可视化细节：条带高度 / 柱数 / 不透明度。
 * 与样式分开存，切样式不会把这些调参重置。
 */
export interface LyricVisualPrefs {
  /** 条带高度，占窗口高度的百分比（8–45） */
  height: number;
  /** 频谱柱数（16–128） */
  bars: number;
  /** 不透明度百分比（20–100） */
  opacity: number;
  /** 与播放条之间的间距，像素（0–40） */
  gap: number;
}

export const LYRIC_VIS_DEFAULT_PREFS: LyricVisualPrefs = { height: 24, bars: 64, opacity: 100, gap: 0 };
export const LYRIC_VIS_LIMITS = {
  height: { min: 8, max: 45 },
  bars: { min: 16, max: 128 },
  opacity: { min: 20, max: 100 },
  gap: { min: 0, max: 40 },
} as const;

function clampPref(key: keyof LyricVisualPrefs, value: number): number {
  const limit = LYRIC_VIS_LIMITS[key];
  return Math.min(limit.max, Math.max(limit.min, Math.round(value)));
}

export function lyricVisualPrefs(): LyricVisualPrefs {
  const fallback = { ...LYRIC_VIS_DEFAULT_PREFS };
  try {
    const raw = window.localStorage.getItem(PREFS_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<LyricVisualPrefs>;
    for (const key of Object.keys(fallback) as Array<keyof LyricVisualPrefs>) {
      const value = Number(parsed[key]);
      if (Number.isFinite(value)) fallback[key] = clampPref(key, value);
    }
    return fallback;
  } catch {
    return fallback;
  }
}

export function setLyricVisualPrefs(patch: Partial<LyricVisualPrefs>): LyricVisualPrefs {
  const next = { ...lyricVisualPrefs() };
  for (const key of Object.keys(next) as Array<keyof LyricVisualPrefs>) {
    const value = Number(patch[key]);
    if (Number.isFinite(value)) next[key] = clampPref(key, value);
  }
  try {
    window.localStorage.setItem(PREFS_KEY, JSON.stringify(next));
  } catch {
    /* 存储不可用就只在本次会话生效 */
  }
  shared?.apply();
  for (const listener of listeners) listener();
  return next;
}

export const LYRIC_VIS_STYLES: Array<{ id: LyricVisualStyle; label: string; hint: string }> = [
  { id: 'off', label: '关闭', hint: '软件底部不叠加音频可视化。' },
  { id: 'spectrum', label: '频谱', hint: '窗口最底部铺一排随音乐跳动的竖条。' },
  { id: 'wave', label: '波形', hint: '窗口最底部一条跟随声音起伏的波形线。' },
  { id: 'particles', label: '粒子', hint: '低频推动的粒子沿整个窗口底部上升，鼓点时更密。' },
];

const listeners = new Set<() => void>();

function isStyle(value: string | null): value is LyricVisualStyle {
  return value === 'off' || value === 'spectrum' || value === 'wave' || value === 'particles';
}

export function lyricVisualStyle(): LyricVisualStyle {
  try {
    const value = window.localStorage.getItem(STORE_KEY);
    return isStyle(value) ? value : 'off';
  } catch {
    return 'off';
  }
}

export function setLyricVisualStyle(style: LyricVisualStyle): void {
  try {
    window.localStorage.setItem(STORE_KEY, style);
  } catch {
    /* 存储不可用就只在本次会话生效 */
  }
  shared?.apply();
  for (const listener of listeners) listener();
}

export function onLyricVisualStyle(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** 单例：可视化只该有一份，切页不重建。 */
class LyricVisualizer {
  private readonly root: HTMLDivElement;
  private readonly visualizer: WallpaperVisualizer;
  private started = false;

  constructor() {
    this.root = document.createElement('div');
    this.root.className = 'lyric-vis';
    this.visualizer = new WallpaperVisualizer();
    this.root.append(this.visualizer.element);
    document.body.append(this.root);

    window.addEventListener('resize', () => this.resize());
    this.resize();
    this.apply();
  }

  apply(): void {
    const style = lyricVisualStyle();
    const prefs = lyricVisualPrefs();
    this.visualizer.configure(style !== 'off', style === 'off' ? 'spectrum' : style);
    this.visualizer.setTuning({
      bars: prefs.bars,
      heightRatio: prefs.height / 100,
      opacity: prefs.opacity / 100,
      // 贴住窗口底边；播放条自己会盖在画布上。
      bottomInset: 0,
    });
    this.root.dataset.style = style;
    this.syncRunning();
  }

  private resize(): void {
    this.visualizer.resize(window.innerWidth, window.innerHeight);
  }

  private syncRunning(): void {
    // 可视化是整窗底部的常驻层，不再依赖歌词页是否打开。
    const want = lyricVisualStyle() !== 'off';
    if (want === this.started) return;
    this.started = want;
    this.root.classList.toggle('is-active', want);
    if (want) {
      this.resize();
      this.visualizer.start();
    } else {
      this.visualizer.stop();
    }
  }
}

let shared: LyricVisualizer | null = null;
let bootObserver: MutationObserver | null = null;

function bootVisualizer(): void {
  bootObserver?.disconnect();
  bootObserver = null;
  shared ??= new LyricVisualizer();
}

/**
 * 等正常 App 挂上再建 canvas。
 * 桌面壁纸页没有 .app，不该把这份可视化带过去；正常页面则一次建好、常驻。
 */
function armVisualizer(): void {
  bootObserver?.disconnect();
  bootObserver = null;
  if (document.querySelector('.app')) {
    bootVisualizer();
    return;
  }
  bootObserver = new MutationObserver(() => {
    if (document.querySelector('.app')) armVisualizer();
  });
  bootObserver.observe(document.body, { childList: true, subtree: true });
}

/** 幂等：main.ts 里调一次即可。 */
export function startLyricVisualizer(): void {
  if (shared) return;
  armVisualizer();
}
