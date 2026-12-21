/**
 * 歌词页实时可视化（Canvas 2D）。
 *
 * 它只是 LyricsView 内部的一张 pointer-events:none 画布，贴在歌词页上，
 * 把三种最基础的声形做出颜色、层次和一点小心思，而不是铺满整屏的场景：
 * - spectrum  频谱：从播放条后方升起的彩光均衡器，柱顶有光泽，峰值浮标会落下
 * - wave      波形：贴着底边流动的彩色示波声纹，带两层回响和一颗滑行的亮珠
 * - particles 粒子：从播放条上方升起的彩色星火，鼓点触发三处小喷泉
 *
 * 对页面本身零干预：不拦截鼠标/滚轮/触摸，不重排歌词，不改变任何歌词样式。
 */

import { audioFrame, type AudioFrame } from '../../core/audio';
import { playbackAnalyser, playbackTempo } from '../../core/audioTap';
import { getSettings, onSettingsChange } from '../../core/settings';
import { coverColorsOf } from '../coverColors';
import { onPlayer } from '../player';
import type { OnlineTrack } from '../../online/types';
import { coverGradient } from './coverPalette';
import { PlaybackFrameReader } from './playbackAudio';
import { onVisualizerPrefs, visualizerPrefs } from './store';
import {
  VISUALIZER_LOOK_DEFAULTS,
  normalizeVisualizerColor,
  type VisualizerLayerId,
  type VisualizerLook,
  type VisualizerPrefs,
} from './model';

export interface LyricsOverlayHandle {
  root: HTMLDivElement;
  destroy(): void;
}

function systemReducedMotion(): boolean {
  return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
}

type Rgb = readonly [number, number, number];

interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  gravity: number;
  drag: number;
  age: number;
  life: number;
  fadeIn: number;
  size: number;
  color: number;
  alpha: number;
  swayAmp: number;
  swayFreq: number;
  phase: number;
  tail: number;
}

interface AudioState {
  level: number;
  low: number;
  mid: number;
  high: number;
  pulse: number;
  energy: number;
  live: boolean;
}

const TAU = Math.PI * 2;
const BAR_COUNT = 64;

/** 青 → 长春花蓝 → 紫罗兰 → 玫红 → 琥珀。在亮底和暗底上都能读出颜色。 */
const PALETTE: readonly Rgb[] = [
  [62, 205, 255],
  [124, 128, 255],
  [208, 104, 255],
  [255, 94, 162],
  [255, 170, 86],
];
const PALETTE_STOPS = [0, 0.28, 0.55, 0.8, 1];

const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value));
const clamp01 = (value: number): number => clamp(value, 0, 1);
const fract = (value: number): number => value - Math.floor(value);
const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
const rgba = (color: Rgb, alpha: number): string =>
  `rgba(${color[0]},${color[1]},${color[2]},${clamp01(alpha).toFixed(3)})`;
const mixRgb = (color: Rgb, toward: Rgb, t: number): Rgb => [
  Math.round(lerp(color[0], toward[0], t)),
  Math.round(lerp(color[1], toward[1], t)),
  Math.round(lerp(color[2], toward[2], t)),
];
const WHITE: Rgb = [255, 255, 255];

function parseHexColor(hex: string): Rgb {
  const normalized = normalizeVisualizerColor(hex, '#69dcff');
  const value = parseInt(normalized.slice(1), 16);
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255];
}

function seeded(i: number): number {
  const x = Math.sin(i * 127.1 + 311.7) * 43758.5453123;
  return x - Math.floor(x);
}

function paletteAt(t: number, palette: readonly Rgb[] = PALETTE): Rgb {
  const v = clamp01(t) * (palette.length - 1);
  const i = Math.min(palette.length - 2, Math.floor(v));
  return mixRgb(palette[i], palette[i + 1], v - i);
}

function paletteIndexAt(t: number, palette: readonly Rgb[] = PALETTE): number {
  return Math.round(clamp01(t) * (palette.length - 1));
}

function paletteGradient(
  ctx: CanvasRenderingContext2D,
  x0: number,
  x1: number,
  alpha: number,
  lighten = 0,
  palette: readonly Rgb[] = PALETTE,
): CanvasGradient {
  const gradient = ctx.createLinearGradient(x0, 0, x1, 0);
  for (let i = 0; i < palette.length; i += 1) {
    const color = lighten > 0 ? mixRgb(palette[i], [255, 255, 255], lighten) : palette[i];
    gradient.addColorStop(PALETTE_STOPS[i], rgba(color, alpha));
  }
  return gradient;
}

function roundRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
): void {
  const r = Math.max(0, Math.min(radius, width / 2, height / 2));
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + width - r, y);
  ctx.arcTo(x + width, y, x + width, y + r, r);
  ctx.lineTo(x + width, y + height - r);
  ctx.arcTo(x + width, y + height, x + width - r, y + height, r);
  ctx.lineTo(x + r, y + height);
  ctx.arcTo(x, y + height, x, y + height - r, r);
  ctx.lineTo(x, y + r);
  ctx.arcTo(x, y, x + r, y, r);
  ctx.closePath();
}

function glowSprite(color: Rgb, size = 64): HTMLCanvasElement {
  const sprite = document.createElement('canvas');
  sprite.width = size;
  sprite.height = size;
  const ctx = sprite.getContext('2d');
  if (ctx) {
    const middle = size / 2;
    const gradient = ctx.createRadialGradient(middle, middle, 0, middle, middle, middle);
    gradient.addColorStop(0, rgba(color, 1));
    gradient.addColorStop(0.26, rgba(color, 0.64));
    gradient.addColorStop(0.58, rgba(color, 0.2));
    gradient.addColorStop(1, rgba(color, 0));
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, size, size);
  }
  return sprite;
}

class LyricOverlay implements LyricsOverlayHandle {
  readonly root: HTMLDivElement;
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D | null;
  private sprites: HTMLCanvasElement[];
  /** 当前生效的五色渐变：内置彩色，或由当前歌曲封面展开的 5 个停靠色。 */
  private palette: readonly Rgb[] = PALETTE;
  /** 纯色光晕按色值缓存；拖动取色器不会每帧重建。 */
  private readonly solidSprites = new Map<string, HTMLCanvasElement>();
  private readonly unsets: Array<() => void> = [];
  private readonly resizeObserver: ResizeObserver | null = null;
  private prefs: VisualizerPrefs;
  private reactive: boolean;
  private reduceMotion: boolean;
  private running = false;
  private destroyed = false;
  private raf = 0;
  private lastLoopAt = 0;
  private clock = 0;
  private width = 0;
  private height = 0;
  private dpr = 1;
  private justBeat = false;
  private previousBeat = false;
  private lastStyle: VisualizerPrefs['style'];
  /** 当前曲目封面取色结果（dominant + palette）；null 表示无封面或提取失败。 */
  private coverColors: readonly string[] | null = null;
  private coverKey = '';
  private coverToken = 0;
  private playing = false;
  private readonly localReader = new PlaybackFrameReader();
  private localSilenceMs = 0;
  private audioSource: 'host' | 'local' = 'host';
  private readonly barLevels = new Float32Array(BAR_COUNT);
  private readonly barPeaks = new Float32Array(BAR_COUNT);
  private particles: Particle[] = [];
  private spawnSerial = 0;
  private spawnCarry = 0;
  private readonly signal: AudioState = {
    level: 0.1,
    low: 0.09,
    mid: 0.07,
    high: 0.035,
    pulse: 0,
    energy: 0.09,
    live: false,
  };

  constructor() {
    this.prefs = visualizerPrefs();
    this.lastStyle = this.prefs.style;
    const settings = getSettings();
    this.reactive = settings.playback.audioReactive;
    this.reduceMotion = settings.appearance.reduceMotion || systemReducedMotion();

    this.root = document.createElement('div');
    this.root.className = 'lyrics-overlay';
    this.root.setAttribute('aria-hidden', 'true');
    this.root.dataset.style = this.prefs.style;
    this.root.dataset.active = 'false';
    this.root.dataset.intensity = String(this.prefs.intensity);
    this.root.dataset.coverState = 'none';
    this.root.dataset.palette = 'builtin';

    this.canvas = document.createElement('canvas');
    this.canvas.className = 'lyrics-overlay-canvas';
    this.canvas.setAttribute('aria-hidden', 'true');
    this.root.append(this.canvas);
    this.ctx = this.canvas.getContext('2d', { alpha: true, desynchronized: true });
    this.sprites = PALETTE.map((color) => glowSprite(color));

    if (!this.ctx) return;

    this.unsets.push(
      onPlayer((state) => {
        if (this.playing !== state.playing) {
          this.playing = state.playing;
          this.localSilenceMs = 0;
          this.localReader.reset();
        }
        this.syncCover(state.track);
      }),
      onVisualizerPrefs(() => {
        const next = visualizerPrefs();
        const styleChanged = next.style !== this.lastStyle;
        this.prefs = next;
        if (styleChanged) {
          this.lastStyle = next.style;
          this.particles = [];
          this.barPeaks.fill(0);
          this.spawnCarry = 0;
          this.justBeat = false;
          this.previousBeat = false;
        }
        this.apply();
      }),
      onSettingsChange((current, { previous }) => {
        if (current.playback.audioReactive === previous.playback.audioReactive &&
            current.appearance.reduceMotion === previous.appearance.reduceMotion) return;
        this.reactive = current.playback.audioReactive;
        this.reduceMotion = current.appearance.reduceMotion || systemReducedMotion();
        this.apply();
      }),
    );

    const onResize = (): void => this.resize();
    window.addEventListener('resize', onResize, { passive: true });
    this.unsets.push(() => window.removeEventListener('resize', onResize));
    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(onResize);
      this.resizeObserver.observe(this.root);
    }
    // 系统的「减少动态效果」和应用内开关任一开启都只画一帧；运行中切换也立即生效。
    const motionQuery = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    if (motionQuery) {
      const onMotionPreference = (): void => {
        this.reduceMotion = getSettings().appearance.reduceMotion || motionQuery.matches;
        this.apply();
      };
      motionQuery.addEventListener?.('change', onMotionPreference);
      this.unsets.push(() => motionQuery.removeEventListener?.('change', onMotionPreference));
    }
    // 初挂载时位置为 0×0，等浏览器排版后再测；重复调用是幂等的。
    requestAnimationFrame(onResize);
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.coverToken += 1;
    this.stopLoop();
    this.resizeObserver?.disconnect();
    for (const unset of this.unsets.splice(0)) unset();
    this.particles = [];
    this.root.remove();
  }

  private resize(): void {
    if (this.destroyed) return;
    const rect = this.root.getBoundingClientRect();
    const width = Math.round(rect.width);
    const height = Math.round(rect.height);
    if (width < 2 || height < 2) {
      if (this.width !== 0 || this.height !== 0) {
        this.width = 0;
        this.height = 0;
        this.apply();
      }
      return;
    }
    const dpr = Math.min(1.5, window.devicePixelRatio || 1);
    if (width === this.width && height === this.height && dpr === this.dpr) return;
    this.width = width;
    this.height = height;
    this.dpr = dpr;
    this.canvas.width = Math.max(1, Math.round(width * dpr));
    this.canvas.height = Math.max(1, Math.round(height * dpr));
    this.ctx?.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.barPeaks.fill(0);
    this.particles = [];
    this.spawnCarry = 0;
    this.spawnSerial = 0;
    this.apply();
  }

  private apply(): void {
    if (this.destroyed || !this.ctx) return;
    this.syncPalette();
    const active = this.prefs.style !== 'off'
      && this.reactive
      && this.width >= 2
      && this.height >= 2;
    this.root.dataset.style = this.prefs.style;
    this.root.dataset.active = String(active);
    this.root.dataset.intensity = String(this.prefs.intensity);
    if (this.prefs.style === 'off') {
      delete this.root.dataset.colorMode;
      delete this.root.dataset.shape;
      delete this.root.dataset.opacity;
      this.root.style.removeProperty('--vis-opacity');
    } else {
      const look = this.lookFor(this.prefs.style);
      this.root.dataset.colorMode = look.colorMode;
      this.root.dataset.shape = look.shape;
      this.root.dataset.opacity = String(look.opacity);
      this.root.style.setProperty('--vis-opacity', String(clamp(look.opacity, 0, 100) / 100));
    }

    if (!active) {
      this.stopLoop();
      this.clear();
      return;
    }
    if (this.reduceMotion) {
      this.stopLoop();
      this.clock = 0;
      this.resetSignal();
      this.holdStillPose();
      if (this.prefs.style === 'particles') this.seedStaticParticles();
      this.drawFrame(0.016);
      return;
    }
    if (!this.running) this.startLoop();
  }

  /** 只在曲目身份变化时重新取色；播放进度 tick 不触发任何提取。 */
  private syncCover(track: OnlineTrack | null): void {
    const key = track ? `${track.source}:${track.id}:${track.cover ?? ''}` : '';
    if (key === this.coverKey) return;
    this.coverKey = key;
    const token = ++this.coverToken;
    if (!track || !track.cover) {
      this.coverColors = null;
      this.root.dataset.coverState = track ? 'fallback' : 'none';
      this.apply();
      return;
    }
    this.root.dataset.coverState = 'loading';
    coverColorsOf(track).then((colors) => {
      if (this.destroyed || token !== this.coverToken) return;
      if (!colors) {
        this.coverColors = null;
        this.root.dataset.coverState = 'fallback';
        this.apply();
        return;
      }
      this.coverColors = [colors.dominant, ...colors.palette];
      this.root.dataset.coverState = 'ready';
      this.apply();
    }).catch(() => {
      if (this.destroyed || token !== this.coverToken) return;
      this.coverColors = null;
      this.root.dataset.coverState = 'fallback';
      this.apply();
    });
  }

  /** 封面模式且成功取到颜色时，切换到封面展开的五色渐变；其他情况回退内置彩色。 */
  private syncPalette(): void {
    let next: readonly Rgb[] = PALETTE;
    let fromCover = false;
    if (this.prefs.style !== 'off') {
      const look = this.lookFor(this.prefs.style);
      if (look.colorMode === 'cover' && this.coverColors) {
        const gradient = coverGradient(this.coverColors);
        if (gradient) {
          next = gradient;
          fromCover = true;
        }
      }
    }
    this.root.dataset.palette = fromCover ? 'cover' : 'builtin';
    if (next === this.palette) return;
    this.palette = next;
    this.sprites = next.map((color) => glowSprite(color));
  }

  private clear(): void {
    const ctx = this.ctx;
    if (!ctx) return;
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    ctx.restore();
  }

  private startLoop(): void {
    if (this.running || this.destroyed) return;
    this.running = true;
    this.lastLoopAt = performance.now();
    this.raf = requestAnimationFrame(this.frame);
  }

  private stopLoop(): void {
    this.running = false;
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
  }

  private readonly frame = (now: number): void => {
    if (!this.running || this.destroyed) return;
    this.raf = requestAnimationFrame(this.frame);
    const elapsed = now - this.lastLoopAt;
    if (elapsed < 30) return; // 33fps 上限：叠加层不抢歌词页滚动和封面过渡的帧预算
    this.lastLoopAt = now;
    const dt = clamp(elapsed / 1000, 0.008, 0.06);
    this.clock += dt;
    this.updateSignal(dt);
    this.drawFrame(dt);
  };

  private idleBarValue(index: number, time: number): number {
    return 0.12 + 0.048 * Math.sin(time * 0.95 + index * 0.34)
      + 0.028 * Math.sin(time * 0.57 + index * 0.77 + 1.6);
  }

  private resetSignal(): void {
    this.signal.level = 0.1;
    this.signal.low = 0.09;
    this.signal.mid = 0.07;
    this.signal.high = 0.035;
    this.signal.pulse = 0;
    this.signal.energy = 0.09;
    this.signal.live = false;
    this.previousBeat = false;
    this.justBeat = false;
    this.spawnCarry = 0;
    for (let i = 0; i < BAR_COUNT; i += 1) {
      const value = Math.max(0.03, this.idleBarValue(i, 0));
      this.barLevels[i] = value;
      this.barPeaks[i] = value;
    }
  }

  /** 低动态模式只画静帧：给三种声形一个有起伏、能看清层次的定格姿态。 */
  private holdStillPose(): void {
    const sig = this.signal;
    sig.level = 0.24;
    sig.low = 0.27;
    sig.mid = 0.19;
    sig.high = 0.12;
    sig.pulse = 0.12;
    sig.energy = 0.22;
    for (let i = 0; i < BAR_COUNT; i += 1) {
      const value = clamp(
        0.2 + 0.15 * Math.sin(i * 0.46 + 0.4) + 0.08 * Math.sin(i * 0.83 + 1.7),
        0.07,
        0.55,
      );
      this.barLevels[i] = value;
      this.barPeaks[i] = Math.min(0.78, value + 0.1 + 0.08 * Math.sin(i * 0.37));
    }
  }

  private updateSignal(dt: number): void {
    let frame: AudioFrame | null = null;
    let source: 'host' | 'local' = 'host';
    if (this.reactive) {
      if (this.playing) {
        const analyser = playbackAnalyser();
        if (analyser) {
          const local = this.localReader.read(analyser, playbackTempo(), performance.now());
          // 本地播放图（EQ 后、输出前）是首选：切换扬声器/耳机/蓝牙只改出口，不换分析源。
          // 极少数没有经过本地图的音轨，或刚开始缓冲本地还没出声时，才回退到宿主系统环回。
          this.localSilenceMs = local.audible ? 0 : this.localSilenceMs + dt * 1000;
          if (local.audible || this.localSilenceMs < 650) {
            frame = local.frame;
            source = 'local';
          } else {
            frame = audioFrame();
          }
        } else {
          frame = audioFrame();
        }
      } else {
        frame = audioFrame();
      }
    }
    if (source !== this.audioSource) {
      this.audioSource = source;
      this.previousBeat = false;
      if (source === 'host') this.localReader.reset();
    }
    if (!this.reactive) this.localSilenceMs = 0;
    const bands = frame?.bands ?? [];
    const bins = frame?.bins ?? [];
    let rawLow = 0;
    let rawMid = 0;
    let rawHigh = 0;
    let rawLevel = 0;

    if (bands.length >= 8) {
      rawLow = (bands[0] || 0) * 0.5 + (bands[1] || 0) * 0.35 + (bands[2] || 0) * 0.15;
      rawMid = (bands[2] || 0) * 0.35 + (bands[3] || 0) * 0.35 + (bands[4] || 0) * 0.3;
      rawHigh = (bands[5] || 0) * 0.35 + (bands[6] || 0) * 0.35 + (bands[7] || 0) * 0.3;
      rawLevel = Number(frame?.level) > 0 ? Number(frame?.level) : (rawLow + rawMid + rawHigh) / 3;
    } else if (bins.length > 0) {
      const average = (from: number, to: number): number => {
        const end = Math.min(to, bins.length);
        if (end <= from) return 0;
        let sum = 0;
        for (let i = from; i < end; i += 1) sum += Number(bins[i]) || 0;
        return sum / (end - from);
      };
      rawLow = average(0, 6);
      rawMid = average(6, 22);
      rawHigh = average(22, bins.length);
      rawLevel = Number(frame?.level) > 0 ? Number(frame?.level) : (rawLow + rawMid + rawHigh) / 3;
    }

    let binEnergy = 0;
    for (let i = 0; i < bins.length; i += 1) binEnergy += Number(bins[i]) || 0;
    const audible = Boolean(frame)
      && (rawLevel > 0.004 || rawLow + rawMid + rawHigh > 0.025 || binEnergy > 0.18);

    const k = this.prefs.intensity / 100;
    const gain = 0.72 + k * 0.8;
    let targetLevel: number;
    let targetLow: number;
    let targetMid: number;
    let targetHigh: number;
    if (audible) {
      targetLevel = clamp(rawLevel * gain, 0, 1.55);
      targetLow = clamp(rawLow * gain, 0, 1.55);
      targetMid = clamp(rawMid * gain, 0, 1.55);
      targetHigh = clamp(rawHigh * gain, 0, 1.55);
    } else {
      // 待机时只是很轻的呼吸，不假装有鼓点；歌词页仍保有自己的氛围。
      const breath = 0.5 + 0.5 * Math.sin(this.clock * 0.62);
      targetLevel = 0.085 + 0.03 * breath;
      targetLow = 0.08 + 0.032 * breath;
      targetMid = 0.065 + 0.022 * (0.5 + 0.5 * Math.sin(this.clock * 0.48 + 1.3));
      targetHigh = 0.03 + 0.018 * (0.5 + 0.5 * Math.sin(this.clock * 0.8 + 2.1));
    }

    const smooth = (current: number, target: number, up: number, down: number): number => {
      const rate = target > current ? up : down;
      return current + (target - current) * (1 - Math.exp(-dt * rate));
    };
    const sig = this.signal;
    sig.level = smooth(sig.level, targetLevel, 13, 4.2);
    sig.low = smooth(sig.low, targetLow, 14, 4.4);
    sig.mid = smooth(sig.mid, targetMid, 13, 4.2);
    sig.high = smooth(sig.high, targetHigh, 16, 4.8);
    sig.pulse *= Math.exp(-dt * 3.7);
    sig.live = audible;

    const strength = clamp(Number(frame?.strength) || 0, 0, 1.5);
    if (frame?.beat && !this.previousBeat && audible) {
      sig.pulse = Math.max(sig.pulse, 0.5 + strength * 0.33 + targetLow * 0.08);
      this.justBeat = true;
    }
    this.previousBeat = Boolean(frame?.beat);
    if (!audible) this.justBeat = false;
    sig.energy = clamp(sig.low * 0.42 + sig.mid * 0.3 + sig.high * 0.2 + sig.level * 0.28, 0, 1.6);

    // 64 根频谱柱各自做快攻慢放；对数向取样让中高频也有戏份。
    const n = bins.length;
    for (let i = 0; i < BAR_COUNT; i += 1) {
      const f = i / (BAR_COUNT - 1);
      let target: number;
      if (audible && n > 0) {
        const idx = Math.min(n - 1, Math.floor(Math.pow(f, 1.42) * (n - 1)));
        const rawValue = Math.max(0, Number(bins[idx]) || 0);
        const tilt = 0.74 + 0.46 * f;
        target = clamp(rawValue * tilt * gain, 0, 1.15);
        target = Math.max(target, 0.025 + 0.02 * f);
      } else {
        target = Math.max(0.04, this.idleBarValue(i, this.clock));
      }
      const current = this.barLevels[i];
      const rate = target > current ? 19 : 5.2;
      this.barLevels[i] = current + (target - current) * (1 - Math.exp(-dt * rate));
    }
  }

  private drawFrame(dt: number): void {
    const ctx = this.ctx;
    if (!ctx || this.width < 2 || this.height < 2 || this.prefs.style === 'off') return;
    const { width: w, height: h } = this;
    ctx.save();
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    if (this.prefs.style === 'spectrum') this.drawSpectrum(ctx, dt);
    else if (this.prefs.style === 'wave') this.drawWave(ctx);
    else this.drawParticles(ctx, dt);
    ctx.restore();
    this.justBeat = false;
  }

  private lookFor(layer: VisualizerLayerId): VisualizerLook {
    return this.prefs.looks[layer] ?? VISUALIZER_LOOK_DEFAULTS[layer];
  }

  private colorFor(layer: VisualizerLayerId, u: number): Rgb {
    const look = this.lookFor(layer);
    return look.colorMode === 'solid' ? parseHexColor(look.color) : paletteAt(u, this.palette);
  }

  /** 线性渐变（彩色）或单色（纯色）的描边/填充笔触。 */
  private strokeFor(
    ctx: CanvasRenderingContext2D,
    layer: VisualizerLayerId,
    x0: number,
    x1: number,
    alpha: number,
    lighten = 0,
  ): string | CanvasGradient {
    const look = this.lookFor(layer);
    if (look.colorMode === 'solid') {
      const color = parseHexColor(look.color);
      return rgba(lighten > 0 ? mixRgb(color, WHITE, lighten) : color, alpha);
    }
    return paletteGradient(ctx, x0, x1, alpha, lighten, this.palette);
  }

  private solidSprite(hex: string, size = 64): HTMLCanvasElement {
    const normalized = normalizeVisualizerColor(hex, '#69dcff');
    let sprite = this.solidSprites.get(normalized);
    if (!sprite) {
      sprite = glowSprite(parseHexColor(normalized), size);
      if (this.solidSprites.size > 32) {
        const oldest = this.solidSprites.keys().next().value;
        if (oldest) this.solidSprites.delete(oldest);
      }
      this.solidSprites.set(normalized, sprite);
    }
    return sprite;
  }

  private spriteFor(layer: VisualizerLayerId, colorIndex: number): HTMLCanvasElement {
    const look = this.lookFor(layer);
    if (look.colorMode === 'solid') return this.solidSprite(look.color);
    return this.sprites[((colorIndex % this.sprites.length) + this.sprites.length) % this.sprites.length];
  }

  private sampleBars(u: number): number {
    const position = clamp01(u) * (BAR_COUNT - 1);
    const i0 = Math.floor(position);
    const i1 = Math.min(BAR_COUNT - 1, i0 + 1);
    return lerp(this.barLevels[i0], this.barLevels[i1], position - i0);
  }

  /* ───────────────────────────── 频谱 · Spectrum ───────────────────────────── */

  private drawSpectrum(ctx: CanvasRenderingContext2D, dt: number): void {
    const w = this.width;
    const h = this.height;
    const sig = this.signal;
    const k = this.prefs.intensity / 100;
    const intensity = 0.72 + k * 0.38;
    const pulse = clamp(sig.pulse, 0, 1.5);
    const look = this.lookFor('spectrum');
    const shape = look.shape;
    const solid = look.colorMode === 'solid';
    const scale = clamp(look.scale / 100, 0.5, 1.6);
    const density = clamp(look.density / 100, 0.5, 1.6);
    const weight = clamp(look.weight / 100, 0.5, 1.8);
    const solidColor = parseHexColor(look.color);
    const lightSolid = solid && (0.299 * solidColor[0] + 0.587 * solidColor[1] + 0.114 * solidColor[2]) > 205;
    const outline = lightSolid ? 'rgba(24,22,52,0.30)' : null;
    const baseCount = shape === 'diamond'
      ? Math.round(clamp(w / 28, 22, 46))
      : Math.round(clamp(w / 23, 26, 56));
    const count = Math.round(clamp(baseCount * density, 12, 94));
    // 满幅铺开：最左柱贴住左缘、最右柱贴住右缘，只保留柱与柱之间的间隙。
    const slot = w / count;
    const baseGapFactor = shape === 'diamond' ? 0.30 : shape === 'bar' ? 0.28 : 0.34;
    const gap = Math.min(slot * 0.62, Math.max(1.4, (slot * baseGapFactor) / weight));
    const barWidth = Math.max(1.5, (w - gap * (count - 1)) / count);
    const baseY = h;
    const maxHeight = clamp(h * 0.245, 132, 236);
    const trackHeight = Math.min(h * 0.58, maxHeight * (0.86 + k * 0.22) * scale);
    const barRadius = shape === 'pill'
      ? barWidth / 2
      : shape === 'bar'
        ? Math.min(3.4, barWidth * 0.24)
        : 0;
    const barFill = solid
      ? rgba(mixRgb(solidColor, WHITE, 0.06), 1)
      : paletteGradient(ctx, 0, w, 1, 0.06, this.palette);
    const barLight = solid
      ? rgba(mixRgb(solidColor, WHITE, 0.32), 1)
      : paletteGradient(ctx, 0, w, 1, 0.3, this.palette);

    // 播放条后方的一层彩光，给整排音柱一点舞台感，但不遮歌词。
    const glowAlpha = (0.055 + sig.low * 0.045 + pulse * 0.025) * intensity * (solid ? 0.82 : 1);
    const glowSize = clamp(w * 0.38, 180, 520);
    for (let g = 0; g < this.palette.length; g += 1) {
      const gx = w * (0.08 + g * 0.21);
      this.drawSprite(
        ctx,
        'spectrum',
        g,
        gx,
        baseY - 24,
        glowSize,
        glowAlpha * (g === 0 || g === this.palette.length - 1 ? 0.65 : 1),
      );
    }

    // 不在音柱后面铺半透明底槽或背板：声形直接贴着歌词页生长，柔光只留在柱脚附近。
    const bounce = 1 + pulse * 0.085;
    for (let i = 0; i < count; i += 1) {
      const u = count > 1 ? i / (count - 1) : 0;
      const value = clamp(this.sampleBars(u), 0, 1.15);
      const height = Math.max(shape === 'diamond' ? 6 : 3, Math.min(trackHeight, value * trackHeight * bounce));
      const x = i * (barWidth + gap);
      const y = baseY - height;
      const centerX = x + barWidth / 2;

      if (shape === 'diamond') {
        // 菱晶：细长菱形晶柱，从底线向上生长；左上是受光切面，右下是反光切面。
        const midY = y + height * 0.42;
        ctx.beginPath();
        ctx.moveTo(centerX, y);
        ctx.lineTo(x + barWidth, midY);
        ctx.lineTo(centerX, baseY);
        ctx.lineTo(x, midY);
        ctx.closePath();
        ctx.fillStyle = barFill;
        ctx.fill();
        if (outline) {
          ctx.strokeStyle = outline;
          ctx.lineWidth = 1;
          ctx.stroke();
        }
        if (height > 12) {
          ctx.fillStyle = `rgba(255,255,255,${(0.2 + 0.12 * pulse).toFixed(3)})`;
          ctx.beginPath();
          ctx.moveTo(centerX, y + 1.8);
          ctx.lineTo(x + barWidth * 0.33, midY - 0.8);
          ctx.lineTo(centerX, midY + height * 0.22);
          ctx.closePath();
          ctx.fill();

          ctx.save();
          ctx.globalAlpha = 0.34;
          ctx.fillStyle = barLight;
          ctx.beginPath();
          ctx.moveTo(centerX, baseY - 2);
          ctx.lineTo(centerX, midY + height * 0.24);
          ctx.lineTo(x + barWidth * 0.67, midY + 0.8);
          ctx.closePath();
          ctx.fill();
          ctx.restore();
        }
      } else {
        // 圆润：柔和胶囊；方柱：干脆的窄矩形 + 细亮帽。
        ctx.fillStyle = barFill;
        roundRectPath(ctx, x, y, barWidth, height, barRadius);
        ctx.fill();
        if (outline) {
          ctx.strokeStyle = outline;
          ctx.lineWidth = 1;
          ctx.stroke();
        }

        if (height > 12) {
          ctx.fillStyle = `rgba(255,255,255,${(0.22 + 0.12 * pulse).toFixed(3)})`;
          const hlW = Math.max(1, barWidth * (shape === 'bar' ? 0.1 : 0.16));
          const hlX = x + barWidth * (shape === 'bar' ? 0.16 : 0.19);
          const hlY = y + (shape === 'bar' ? 3 : 4);
          const hlH = Math.max(1, height - (shape === 'bar' ? 6 : 10));
          roundRectPath(ctx, hlX, hlY, hlW, hlH, Math.min(hlW / 2, barRadius));
          ctx.fill();
        }
        const capHeight = shape === 'bar' ? Math.min(4.2, height * 0.18) : Math.min(6.5, height * 0.24);
        ctx.fillStyle = `rgba(255,255,255,${(0.5 + 0.22 * pulse).toFixed(3)})`;
        roundRectPath(
          ctx,
          x + (shape === 'bar' ? 1 : 0.5),
          y + (shape === 'bar' ? 1 : 0.8),
          Math.max(1, barWidth - (shape === 'bar' ? 2 : 1)),
          capHeight,
          shape === 'bar' ? Math.min(1.6, barRadius) : barWidth / 2,
        );
        ctx.fill();
      }

      // 峰值浮标：被柱子顶上去之后慢慢落下来；菱晶用一枚小菱形浮标。
      const peakIndex = Math.round(u * (BAR_COUNT - 1));
      let peak = this.barPeaks[peakIndex] ?? value;
      if (peak < value) peak = value;
      else peak = Math.max(value, peak - dt * (0.22 + peak * 0.2));
      this.barPeaks[peakIndex] = peak;
      if (peak > value + 0.025) {
        const peakY = baseY - Math.min(1.15, peak) * trackHeight * bounce;
        const peakColor = lightSolid
          ? ([54, 60, 92] as Rgb)
          : mixRgb(this.colorFor('spectrum', u), WHITE, 0.42);
        ctx.fillStyle = rgba(peakColor, 0.92);
        if (shape === 'diamond') {
          ctx.save();
          ctx.translate(centerX, peakY - 4.5);
          ctx.rotate(Math.PI / 4);
          ctx.fillRect(-2.3, -2.3, 4.6, 4.6);
          ctx.restore();
        } else if (shape === 'bar') {
          ctx.fillRect(x + barWidth * 0.08, peakY - 1.2, barWidth * 0.84, 2.4);
        } else {
          roundRectPath(ctx, x + barWidth * 0.08, peakY - 1.2, barWidth * 0.84, 2.3, 1.15);
          ctx.fill();
        }
        if (peak > 0.12) {
          this.drawSprite(
            ctx,
            'spectrum',
        solid ? 0 : paletteIndexAt(u, this.palette),
            centerX,
            peakY,
            14 + peak * 16 + pulse * 12,
            (0.12 + pulse * 0.22 + sig.high * 0.1) * intensity * (solid ? 0.85 : 1),
          );
        }
      }
    }
  }

  /* ───────────────────────────── 波形 · Wave ───────────────────────────── */

  private floorY(): number {
    return this.height;
  }

  private waveShape(u: number, timeOffset: number, density = 1, speed = 1): number {
    const spectral = clamp(this.sampleBars(u), 0, 1.25);
    const t = this.clock * speed + timeOffset;
    const low = this.signal.low;
    const cycle = (1.55 + low * 0.5) * density;
    return (
      Math.sin(TAU * (cycle * u + t * 0.19)) * 0.62
      + Math.sin(TAU * (cycle * 2.04 * u - t * 0.115) + 0.9) * 0.25
      + Math.sin(TAU * (4.6 * density * u + t * 0.07) + 0.35) * 0.13
    ) * (0.4 + 0.6 * spectral);
  }

  private drawWave(ctx: CanvasRenderingContext2D): void {
    const w = this.width;
    const h = this.height;
    const sig = this.signal;
    const k = this.prefs.intensity / 100;
    const intensity = 0.7 + k * 0.45;
    const pulse = clamp(sig.pulse, 0, 1.5);
    const look = this.lookFor('wave');
    const scale = clamp(look.scale / 100, 0.5, 1.6);
    const density = clamp(look.density / 100, 0.5, 1.6);
    const weight = clamp(look.weight / 100, 0.5, 1.8);
    const speed = clamp(look.speed / 100, 0.4, 1.8);
    const t = this.clock * speed;
    const lw = (base: number): number => Math.max(0.6, base * weight);
    const floor = this.floorY();
    // 波形、丝带与镜像都以窗口底边为地面，不再悬空在底部留白之上。
    const baseY = floor - clamp(h * 0.032, 16, 30);
    const amplitude = Math.min(
      h * 0.3,
      clamp(h * 0.088, 40, 86)
        * clamp(0.38 + sig.low * 0.72 + sig.level * 0.34 + pulse * 0.46, 0, 1.65)
        * (0.78 + k * 0.32)
        * scale,
    );
    const shape = look.shape;
    const solid = look.colorMode === 'solid';
    const solidColor = parseHexColor(look.color);

    // 底边三团很淡的柔光，让波形后面有颜色但不糊成一条亮带。
    const glowAlpha = (0.055 + sig.low * 0.05 + pulse * 0.025) * intensity * (solid ? 0.82 : 1);
    this.drawSprite(ctx, 'wave', 0, w * 0.14, baseY + 4, clamp(w * 0.3, 180, 420), glowAlpha);
    this.drawSprite(ctx, 'wave', 3, w * 0.5, baseY + 2, clamp(w * 0.3, 180, 420), glowAlpha * 0.9);
    this.drawSprite(ctx, 'wave', 4, w * 0.86, baseY + 4, clamp(w * 0.3, 180, 420), glowAlpha * 0.85);

    // 一根极细的中轴基准线，像示波器的零线；两端淡出。
    const axis = ctx.createLinearGradient(0, 0, w, 0);
    if (solid) {
      axis.addColorStop(0, rgba(solidColor, 0));
      axis.addColorStop(0.12, rgba(solidColor, 0.32));
      axis.addColorStop(0.88, rgba(solidColor, 0.3));
      axis.addColorStop(1, rgba(solidColor, 0));
    } else {
      axis.addColorStop(0, rgba(this.palette[0], 0));
      axis.addColorStop(0.12, rgba(this.palette[0], 0.32));
      axis.addColorStop(0.5, rgba(this.palette[3], 0.36));
      axis.addColorStop(0.88, rgba(this.palette[4], 0.3));
      axis.addColorStop(1, rgba(this.palette[4], 0));
    }
    ctx.strokeStyle = axis;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, baseY);
    ctx.lineTo(w, baseY);
    ctx.stroke();

    const x0 = -8;
    const x1 = w + 8;
    const samples = Math.round(clamp(w / 10, 84, 150));
    // 用相邻采样的中点作锚、采样点作控制点：声纹再密也保持丝滑，不会有折线台阶。
    const smoothThrough = (points: Array<[number, number]>): void => {
      if (points.length < 3) {
        for (let i = 1; i < points.length; i += 1) ctx.lineTo(points[i][0], points[i][1]);
        return;
      }
      for (let i = 1; i < points.length - 1; i += 1) {
        const mx = (points[i][0] + points[i + 1][0]) / 2;
        const my = (points[i][1] + points[i + 1][1]) / 2;
        ctx.quadraticCurveTo(points[i][0], points[i][1], mx, my);
      }
      const last = points[points.length - 1];
      ctx.lineTo(last[0], last[1]);
    };
    const trace = (points: Array<[number, number]>): void => {
      ctx.beginPath();
      ctx.moveTo(points[0][0], points[0][1]);
      smoothThrough(points);
    };
    const fillBand = (top: Array<[number, number]>, bottom: Array<[number, number]>): void => {
      ctx.beginPath();
      ctx.moveTo(top[0][0], top[0][1]);
      smoothThrough(top);
      ctx.lineTo(bottom[bottom.length - 1][0], bottom[bottom.length - 1][1]);
      smoothThrough([...bottom].reverse());
      ctx.closePath();
    };

    // 一颗亮珠把整条波形当成滑轨；到达两端自然淡出后重新出发。
    const lead = fract(t * 0.082 * (0.8 + k * 0.35) + 0.08);
    const edge = Math.pow(Math.sin(Math.PI * lead), 0.5);
    const drawBead = (yAt: (u: number) => number, strength = 1): void => {
      if (edge <= 0.03 || strength <= 0.02) return;
      for (let trail = 3; trail >= 1; trail -= 1) {
        const u = lead - trail * 0.013;
        if (u <= 0) continue;
        const x = lerp(x0, x1, u);
        const y = yAt(u);
        this.drawSprite(
          ctx,
          'wave',
          solid ? 0 : paletteIndexAt(u, this.palette),
          x,
          y,
          20 - trail * 3,
          0.16 * edge * strength * (1 - trail * 0.2),
        );
      }
      const tx = lerp(x0, x1, lead);
      const ty = yAt(lead);
      this.drawSprite(ctx, 'wave', solid ? 0 : paletteIndexAt(lead, this.palette), tx, ty, 30 + pulse * 12, 0.72 * edge * strength);
      ctx.beginPath();
      ctx.fillStyle = `rgba(255,255,255,${(0.88 * edge * Math.min(1, strength + 0.1)).toFixed(3)})`;
      ctx.arc(tx, ty, 2.1 + pulse * 0.6, 0, TAU);
      ctx.fill();
    };

    if (shape === 'mirror') {
      // 镜像：上下两股声纹沿中线对称起伏，像一册舒展的声音心电图。
      const centerY = floor - clamp(h * 0.085, 42, 72) - amplitude * 0.2;
      const maxHalf = Math.min(h * 0.17, (8 + amplitude * 0.64) * (0.72 + k * 0.2));
      const halfAt = (u: number): number => {
        const body = Math.abs(this.waveShape(u, 0, density, speed));
        return maxHalf * (0.24 + 0.76 * Math.min(1.25, body));
      };
      const upperY = (u: number): number => Math.max(10, centerY - halfAt(u));
      const lowerY = (u: number): number => Math.min(floor - 2, centerY + halfAt(u));
      const upper: Array<[number, number]> = [];
      const lower: Array<[number, number]> = [];
      for (let i = 0; i <= samples; i += 1) {
        const u = i / samples;
        const x = lerp(x0, x1, u);
        upper.push([x, upperY(u)]);
        lower.push([x, lowerY(u)]);
      }

      fillBand(upper, lower);
      ctx.fillStyle = this.strokeFor(ctx, 'wave', x0, x1, 0.23 * intensity, 0.08);
      ctx.fill();

      // 两道轮廓先铺一层柔光，再勾出清晰边线。
      trace(upper);
      ctx.strokeStyle = this.strokeFor(ctx, 'wave', x0, x1, 0.15 * intensity, 0.1);
      ctx.lineWidth = lw(11 + pulse * 3);
      ctx.stroke();
      trace(lower);
      ctx.strokeStyle = this.strokeFor(ctx, 'wave', x0, x1, 0.12 * intensity, 0.1);
      ctx.lineWidth = lw(9 + pulse * 2.5);
      ctx.stroke();

      // 中轴细线让“镜像”一眼可读。
      ctx.strokeStyle = this.strokeFor(ctx, 'wave', x0, x1, 0.3 * intensity, 0.12);
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x0, centerY);
      ctx.lineTo(x1, centerY);
      ctx.stroke();

      trace(lower);
      ctx.strokeStyle = this.strokeFor(ctx, 'wave', x0, x1, 0.86, 0.16);
      ctx.lineWidth = lw(2.1 + pulse * 0.55);
      ctx.stroke();
      trace(upper);
      ctx.strokeStyle = this.strokeFor(ctx, 'wave', x0, x1, 1, 0.08);
      ctx.lineWidth = lw(2.6 + pulse * 0.7);
      ctx.stroke();
      trace(upper);
      ctx.strokeStyle = 'rgba(255,255,255,0.44)';
      ctx.lineWidth = lw(0.9);
      ctx.stroke();
      trace(lower);
      ctx.strokeStyle = 'rgba(255,255,255,0.26)';
      ctx.lineWidth = lw(0.8);
      ctx.stroke();

      drawBead(lowerY, 0.68);
      drawBead(upperY, 1);
      return;
    }

    if (shape === 'ribbon') {
      // 丝带：声纹不再是一条线，而是一条有宽度、会呼吸的透明彩带。
      const thicknessAt = (u: number): number => {
        const breath = 0.72 + 0.28 * Math.sin(TAU * (t * 0.22 - u * 1.45) + 0.7);
        return clamp((7 + amplitude * 0.16 + sig.low * 12) * (0.8 + k * 0.3) * breath, 4, 30) * weight;
      };
      const topY = (u: number): number => {
        const raw = baseY + this.waveShape(u, 0, density, speed) * amplitude;
        return Math.max(-8, Math.min(raw, floor + 2 - thicknessAt(u)));
      };
      const top: Array<[number, number]> = [];
      const bottom: Array<[number, number]> = [];
      for (let i = 0; i <= samples; i += 1) {
        const u = i / samples;
        const x = lerp(x0, x1, u);
        const y = topY(u);
        top.push([x, y]);
        bottom.push([x, y + thicknessAt(u)]);
      }

      trace(top);
      ctx.strokeStyle = this.strokeFor(ctx, 'wave', x0, x1, 0.14 * intensity, 0.12);
      ctx.lineWidth = lw(15 + pulse * 5 + sig.low * 8);
      ctx.stroke();

      fillBand(top, bottom);
      ctx.fillStyle = this.strokeFor(ctx, 'wave', x0, x1, 0.44 * intensity, 0.08);
      ctx.fill();

      // 上缘是一条明亮主线，下缘是浅一档的丝边。
      trace(top);
      ctx.strokeStyle = 'rgba(21,17,46,0.18)';
      ctx.lineWidth = lw(4.4 + pulse * 0.8);
      ctx.stroke();
      trace(bottom);
      ctx.strokeStyle = this.strokeFor(ctx, 'wave', x0, x1, 0.62 * intensity, 0.32);
      ctx.lineWidth = lw(1.5);
      ctx.stroke();
      trace(top);
      ctx.strokeStyle = this.strokeFor(ctx, 'wave', x0, x1, 1, 0.08);
      ctx.lineWidth = lw(2.8 + pulse * 0.8);
      ctx.stroke();
      trace(top);
      ctx.strokeStyle = 'rgba(255,255,255,0.46)';
      ctx.lineWidth = lw(0.9);
      ctx.stroke();
      drawBead(topY, 1);
      return;
    }

    // 流光：原来的单条声纹 + 两层回响 + 柔和倒影。
    const main: Array<[number, number]> = [];
    const echoA: Array<[number, number]> = [];
    const echoB: Array<[number, number]> = [];
    for (let i = 0; i <= samples; i += 1) {
      const u = i / samples;
      const x = lerp(x0, x1, u);
      main.push([x, baseY + this.waveShape(u, 0, density, speed) * amplitude]);
      echoA.push([x, baseY + 6 + this.waveShape(u, -0.72, density, speed) * amplitude * 0.58]);
      echoB.push([x, baseY - 4 + this.waveShape(u, 0.62, density, speed) * amplitude * 0.33]);
    }

    const fill = ctx.createLinearGradient(0, baseY - amplitude, 0, baseY + amplitude * 0.86);
    if (solid) {
      const lifted = mixRgb(solidColor, WHITE, 0.24);
      fill.addColorStop(0, rgba(solidColor, 0.045 * intensity));
      fill.addColorStop(0.42, rgba(solidColor, 0.14 * intensity));
      fill.addColorStop(0.56, rgba(lifted, 0.18 * intensity));
      fill.addColorStop(1, rgba(solidColor, 0.045 * intensity));
    } else {
      fill.addColorStop(0, rgba(paletteAt(0.15, this.palette), 0.055 * intensity));
      fill.addColorStop(0.42, rgba(paletteAt(0.48, this.palette), 0.14 * intensity));
      fill.addColorStop(0.56, rgba(paletteAt(0.72, this.palette), 0.18 * intensity));
      fill.addColorStop(1, rgba(paletteAt(0.96, this.palette), 0.055 * intensity));
    }
    ctx.beginPath();
    ctx.moveTo(main[0][0], main[0][1]);
    for (let i = 1; i < main.length; i += 1) ctx.lineTo(main[i][0], main[i][1]);
    for (let i = main.length - 1; i >= 0; i -= 1) {
      ctx.lineTo(main[i][0], baseY - (main[i][1] - baseY) * 0.82);
    }
    ctx.closePath();
    ctx.fillStyle = fill;
    ctx.fill();

    trace(echoA);
    ctx.strokeStyle = this.strokeFor(ctx, 'wave', x0, x1, 0.34 * intensity, 0.16);
    ctx.lineWidth = lw(1.35);
    ctx.stroke();
    trace(echoB);
    ctx.strokeStyle = this.strokeFor(ctx, 'wave', x0, x1, 0.2 * intensity, 0.28);
    ctx.lineWidth = lw(1.05);
    ctx.stroke();

    trace(main);
    ctx.strokeStyle = 'rgba(21,17,46,0.25)';
    ctx.lineWidth = lw(6.2 + pulse * 1.1);
    ctx.stroke();
    ctx.strokeStyle = this.strokeFor(ctx, 'wave', x0, x1, 1, 0.08);
    ctx.lineWidth = lw(3.1 + pulse * 0.9 + clamp(sig.high * 0.5, 0, 0.4));
    ctx.stroke();
    ctx.strokeStyle = 'rgba(255,255,255,0.58)';
    ctx.lineWidth = lw(1.0);
    ctx.stroke();

    drawBead((u: number): number => baseY + this.waveShape(u, 0, density, speed) * amplitude, 1);
  }

  /* ───────────────────────────── 粒子 · Particles ───────────────────────────── */

  private maxParticles(): number {
    const density = clamp(this.lookFor('particles').density / 100, 0.5, 1.6);
    return Math.round(clamp(this.width / 7.5, 72, 176) * density);
  }

  private spawnRisingParticle(): void {
    const w = this.width;
    const h = this.height;
    const floor = this.floorY();
    const sig = this.signal;
    const k = this.prefs.intensity / 100;
    const motion = clamp(this.lookFor('particles').speed / 100, 0.4, 1.8);
    const s = this.spawnSerial;
    this.spawnSerial += 1;
    const lane = fract(s * 0.61803398875 + seeded(s * 5.7) * 0.12);
    const x = clamp(lane * w + (seeded(s * 3.1) - 0.5) * w * 0.03, 6, w - 6);
    const sizeScale = clamp(h / 900, 0.82, 1.2);
    const life = 2.5 + seeded(s * 5.3 + 2) * 2.7;
    this.particles.push({
      x,
      y: floor + 2 + seeded(s * 2.31 + 3) * 10,
      vx: (seeded(s * 7.1 + 5) - 0.5) * 18,
      vy: -(20 + seeded(s * 4.7 + 9) * 44) * (0.82 + sig.low * 0.45) * (0.8 + k * 0.35) * sizeScale * motion,
      gravity: (4 + seeded(s * 6.7 + 8) * 8) * motion,
      drag: 0.35,
      age: 0,
      life,
      fadeIn: 0.32,
      size: 1.6 + seeded(s * 3.9 + 1) * 2.5 * (0.85 + k * 0.25),
      color: paletteIndexAt(clamp01(x / w + (seeded(s * 9.1) - 0.5) * 0.26), this.palette),
      alpha: 0.6 + seeded(s * 3.3 + 6) * 0.34,
      swayAmp: 4 + seeded(s * 2.9 + 7) * 8,
      swayFreq: 0.8 + seeded(s * 8.3 + 1) * 1.6,
      phase: seeded(s * 6.1 + 4) * TAU,
      tail: 0.028,
    });
  }

  private spawnParticlesBurst(pulse: number, k: number): void {
    const w = this.width;
    const h = this.height;
    const floor = this.floorY();
    const cap = this.maxParticles();
    const scale = clamp(h / 900, 0.82, 1.18);
    const look = this.lookFor('particles');
    const density = clamp(look.density / 100, 0.5, 1.6);
    const motion = clamp(look.speed / 100, 0.4, 1.8);
    const gravity = 108 * scale * motion;
    const origins = w < 640 ? [0.26, 0.74] : [0.16, 0.5, 0.84];
    for (let oi = 0; oi < origins.length; oi += 1) {
      const originX = origins[oi] * w + (seeded(oi * 7.7 + pulse * 3 + this.clock * 11) - 0.5) * w * 0.045;
      const count = Math.max(2, Math.round((7 + pulse * 8 + k * 5) * density));
      for (let n = 0; n < count; n += 1) {
        if (this.particles.length >= cap) return;
        const s = this.spawnSerial;
        this.spawnSerial += 1;
        const angle = -Math.PI / 2 + (seeded(s * 2.17 + 3) - 0.5) * 1.22;
        const speed = (92 + seeded(s * 4.31 + 6) * 158) * (0.78 + k * 0.32) * scale * motion;
        const life = 1.5 + seeded(s * 3.57 + 7) * 1.1;
        this.particles.push({
          x: originX + (seeded(s * 5.1) - 0.5) * 18,
          y: floor + 4 + seeded(s * 8.3) * 8,
          vx: Math.cos(angle) * speed,
          vy: Math.sin(angle) * speed,
          gravity,
          drag: 0.45,
          age: 0,
          life,
          fadeIn: 0.1,
          size: 1.9 + seeded(s * 9.71 + 2) * 2.4 * (0.85 + k * 0.3),
          color: paletteIndexAt(clamp01(originX / w + (seeded(s * 6.13 + 5) - 0.5) * 0.28), this.palette),
          alpha: 0.78 + seeded(s * 7.7 + 1) * 0.2,
          swayAmp: 2 + seeded(s * 2.3 + 8) * 3.5,
          swayFreq: 1.1 + seeded(s * 4.1) * 1.4,
          phase: seeded(s * 6.9) * TAU,
          tail: 0.05,
        });
      }
    }
  }

  private seedStaticParticles(): void {
    const w = this.width;
    const h = this.height;
    const floor = this.floorY();
    const origins = w < 640 ? [0.26, 0.74] : [0.16, 0.5, 0.84];
    const density = clamp(this.lookFor('particles').density / 100, 0.5, 1.6);
    const count = Math.round(clamp(w / 60, 16, 26) * density);
    const particles: Particle[] = [];
    for (let i = 0; i < count; i += 1) {
      const ox = origins[i % origins.length];
      const progress = seeded(i * 3.17 + 2);
      const rise = Math.min(h * 0.36, (26 + progress * h * 0.27) * (0.9 + seeded(i * 7.3 + 1) * 0.3));
      const drift = (seeded(i * 5.3 + 4) - 0.5) * Math.min(w * 0.1, 120) * progress;
      const x = clamp(ox * w + drift + (seeded(i * 2.1) - 0.5) * 16, 12, w - 12);
      const y = floor - rise;
      const life = 2.4;
      particles.push({
        x,
        y,
        vx: (seeded(i * 8.1) - 0.5) * 30,
        vy: -(25 + seeded(i * 9.3) * 60),
        gravity: 0,
        drag: 0,
        age: life * 0.32,
        life,
        fadeIn: 0.25,
        size: 1.4 + seeded(i * 3.9 + 6) * 2.3,
        color: paletteIndexAt(clamp01(x / w + (seeded(i * 8.7) - 0.5) * 0.22), this.palette),
        alpha: 0.65 + seeded(i * 4.4) * 0.22,
        swayAmp: 0,
        swayFreq: 1,
        phase: seeded(i) * TAU,
        tail: 0.035,
      });
    }
    this.particles = particles;
  }

  private drawParticles(ctx: CanvasRenderingContext2D, dt: number): void {
    const w = this.width;
    const sig = this.signal;
    const k = this.prefs.intensity / 100;
    const intensity = 0.72 + k * 0.42;
    const floor = this.floorY();
    const cap = this.maxParticles();
    const look = this.lookFor('particles');
    const shape = look.shape;
    const solid = look.colorMode === 'solid';
    const sizeScale = clamp(look.scale / 100, 0.5, 1.6);
    const density = clamp(look.density / 100, 0.5, 1.6);
    const glowWeight = clamp(look.weight / 100, 0.5, 1.8);
    const haloScale = 0.72 + 0.28 * glowWeight;
    const haloAlpha = clamp(0.55 + 0.45 * glowWeight, 0.5, 1.45);
    const solidColor = parseHexColor(look.color);
    const lightSolid = solid && (0.299 * solidColor[0] + 0.587 * solidColor[1] + 0.114 * solidColor[2]) > 205;
    const colorOf = (p: Particle): Rgb => (solid ? solidColor : (this.palette[p.color] ?? this.palette[0]));

    if (!this.reduceMotion) {
      if (this.justBeat && sig.live) this.spawnParticlesBurst(clamp(sig.pulse, 0, 1.5), k);
      const rate = (17 + (sig.live ? sig.low * 34 + sig.mid * 14 : 0)) * (0.78 + k * 0.42) * density;
      this.spawnCarry += dt * rate;
      let spawnCount = Math.min(5, Math.floor(this.spawnCarry));
      this.spawnCarry -= Math.floor(this.spawnCarry);
      while (spawnCount > 0 && this.particles.length < cap) {
        this.spawnRisingParticle();
        spawnCount -= 1;
      }
      if (this.particles.length > cap) this.particles.splice(0, this.particles.length - cap);
      for (let i = this.particles.length - 1; i >= 0; i -= 1) {
        const p = this.particles[i];
        p.age += dt;
        if (p.age >= p.life) {
          this.particles.splice(i, 1);
          continue;
        }
        p.vy += p.gravity * dt;
        p.vx *= Math.exp(-dt * p.drag);
        p.x += (p.vx + Math.sin(p.age * p.swayFreq + p.phase) * p.swayAmp) * dt;
        p.y += p.vy * dt;
        if (p.y > floor + 26 || p.x < -24 || p.x > w + 24) this.particles.splice(i, 1);
      }
    }

    // 贴着窗口底边的柔光与满幅细亮线，粒子像是从底边升上来的。
    const glowAlpha = (0.05 + sig.low * 0.042 + clamp(sig.pulse, 0, 1.5) * 0.025)
      * intensity
      * (solid ? 0.82 : 1)
      * clamp(0.62 + 0.38 * glowWeight, 0.65, 1.35);
    for (let g = 0; g < this.palette.length; g += 1) {
      this.drawSprite(ctx, 'particles', g, w * (0.1 + g * 0.2), floor + 6, clamp(w * 0.3, 170, 400), glowAlpha);
    }
    ctx.strokeStyle = this.strokeFor(ctx, 'particles', 0, w, (0.18 + clamp(sig.pulse, 0, 1.5) * 0.1) * intensity, 0.16);
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(0, floor - 0.6);
    ctx.lineTo(w, floor - 0.6);
    ctx.stroke();

    for (let i = 0; i < this.particles.length; i += 1) {
      const p = this.particles[i];
      const progress = clamp01(p.age / p.life);
      const alpha = p.alpha * clamp01(p.age / p.fadeIn) * Math.pow(1 - progress, 1.2) * intensity;
      if (alpha < 0.01) continue;
      const color = colorOf(p);
      const spriteIndex = solid ? 0 : p.color;
      const ps = p.size * sizeScale;

      if (shape === 'petal') {
        // 花瓣：沿自身的速度方向旋转，缓缓上浮；鼓点把它抛得更高、转得更快。
        const fast = p.gravity > 20;
        const rot = Math.atan2(p.vy, p.vx) + Math.PI / 2
          + Math.sin(p.age * p.swayFreq + p.phase) * (fast ? 0.95 : 0.5);
        const len = Math.max(10, ps * 4.4);
        const wid = Math.max(3.6, ps * 1.85);
        this.drawSprite(ctx, 'particles', spriteIndex, p.x, p.y, ps * 8.2 * haloScale, alpha * 0.38 * haloAlpha);

        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(rot);
        ctx.beginPath();
        ctx.moveTo(0, -len / 2);
        ctx.bezierCurveTo(wid * 1.15, -len * 0.18, wid * 0.95, len * 0.28, 0, len / 2);
        ctx.bezierCurveTo(-wid * 0.95, len * 0.28, -wid * 1.15, -len * 0.18, 0, -len / 2);
        ctx.closePath();
        ctx.fillStyle = rgba(color, alpha * 0.86);
        ctx.fill();
        if (lightSolid) {
          ctx.strokeStyle = rgba([24, 22, 52], alpha * 0.38);
          ctx.lineWidth = 0.85;
          ctx.stroke();
        }
        // 叶脉 + 左侧受光面，让每一片都像有正反面。
        ctx.fillStyle = rgba(mixRgb(color, WHITE, 0.5), alpha * 0.34);
        ctx.beginPath();
        ctx.ellipse(-wid * 0.28, -len * 0.08, Math.max(0.55, wid * 0.22), Math.max(1, len * 0.3), -0.16, 0, TAU);
        ctx.fill();
        ctx.strokeStyle = rgba(mixRgb(color, WHITE, 0.64), alpha * 0.58);
        ctx.lineWidth = 0.75;
        ctx.beginPath();
        ctx.moveTo(0, -len * 0.32);
        ctx.quadraticCurveTo(wid * 0.12, 0, 0, len * 0.34);
        ctx.stroke();
        ctx.restore();
        continue;
      }

      if (shape === 'bubble') {
        // 泡泡：半透明薄膜 + 一圈亮边 + 左上高光，越轻越透亮。
        const fast = p.gravity > 20;
        const radius = Math.max(3.4, ps * (fast ? 2.15 : 2.45));
        this.drawSprite(ctx, 'particles', spriteIndex, p.x, p.y, radius * 7 * haloScale, alpha * 0.34 * haloAlpha);

        ctx.beginPath();
        ctx.arc(p.x, p.y, radius, 0, TAU);
        ctx.fillStyle = rgba(mixRgb(color, WHITE, 0.12), alpha * 0.3);
        ctx.fill();
        ctx.strokeStyle = lightSolid
          ? rgba([40, 44, 72], alpha * 0.72)
          : rgba(mixRgb(color, WHITE, 0.28), alpha * 0.95);
        ctx.lineWidth = Math.max(1.15, radius * 0.22);
        ctx.stroke();

        ctx.beginPath();
        ctx.arc(p.x, p.y, radius * 0.7, Math.PI * 1.04, Math.PI * 1.48);
        ctx.strokeStyle = rgba(WHITE, alpha * 0.82);
        ctx.lineWidth = Math.max(0.8, radius * 0.2);
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(p.x - radius * 0.34, p.y - radius * 0.36, Math.max(0.5, radius * 0.18), 0, TAU);
        ctx.fillStyle = rgba(WHITE, alpha * 0.9);
        ctx.fill();
        continue;
      }

      // 星火：一小截彗尾 + 光晕 + 白核，鼓点喷泉的快速粒子会拖出星芒。
      ctx.strokeStyle = rgba(color, alpha * 0.56);
      ctx.lineWidth = Math.max(1.3, ps * 1.05);
      ctx.beginPath();
      ctx.moveTo(p.x - p.vx * p.tail, p.y - p.vy * p.tail);
      ctx.lineTo(p.x, p.y);
      ctx.stroke();

      this.drawSprite(ctx, 'particles', spriteIndex, p.x, p.y, ps * 10.5 * haloScale, alpha * 0.8 * haloAlpha);
      ctx.beginPath();
      ctx.fillStyle = rgba(mixRgb(color, WHITE, 0.7), Math.min(1, alpha * 1.16));
      ctx.arc(p.x, p.y, Math.max(0.85, ps * 0.9), 0, TAU);
      ctx.fill();

      if (ps > 2.4 && alpha > 0.2) {
        const arm = ps * 2.4;
        ctx.strokeStyle = `rgba(255,255,255,${(alpha * 0.3).toFixed(3)})`;
        ctx.lineWidth = 0.8;
        ctx.beginPath();
        ctx.moveTo(p.x - arm, p.y);
        ctx.lineTo(p.x + arm, p.y);
        ctx.moveTo(p.x, p.y - arm);
        ctx.lineTo(p.x, p.y + arm);
        ctx.stroke();
      }
    }
  }

  private drawSprite(
    ctx: CanvasRenderingContext2D,
    layer: VisualizerLayerId,
    colorIndex: number,
    x: number,
    y: number,
    size: number,
    alpha: number,
  ): void {
    if (alpha <= 0.002 || size <= 0) return;
    const sprite = this.spriteFor(layer, colorIndex);
    ctx.globalAlpha = clamp01(alpha);
    ctx.drawImage(sprite, x - size / 2, y - size / 2, size, size);
    ctx.globalAlpha = 1;
  }
}

/** 每个 LyricsView 创建一个；随视图销毁，不占用全局单例或定时器。 */
export function createLyricsOverlay(): LyricsOverlayHandle {
  return new LyricOverlay();
}
