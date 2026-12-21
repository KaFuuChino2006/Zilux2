/**
 * 音频可视化画布（软件底部通栏）。
 *
 * 用一个 fixed 在窗口底部的 <canvas> 画，30 帧上限自适应（掉帧就降采样），
 * 数据源是 audioFrame()（宿主 30Hz 推 bins[64]/bands[8]/level/peak）。
 * 所有样式都只占底部一条带子，不再有整屏的圆环/粒子。
 */

import { audioFrame, type AudioFrame } from '../core/audio';
import { onBeat } from '../core/beatClock';
import { getSettings, onSettingsChange } from '../core/settings';

export type VisualizerStyle = 'spectrum' | 'wave' | 'particles';

/**
 * 可视化的可调项（歌词页「可视化细节」用；壁纸页没有 UI 入口，用默认值）。
 * - bars：频谱柱数
 * - heightRatio：条带高度占可用高度的比例
 * - opacity：整体不透明度系数
 * - bottomInset：底部让位（像素），给播放条留位置，条带不再压住它
 */
export interface VisualizerTuning {
  bars: number;
  heightRatio: number;
  opacity: number;
  bottomInset: number;
}

const DEFAULT_TUNING: VisualizerTuning = { bars: 64, heightRatio: 0.32, opacity: 1, bottomInset: 0 };

interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  size: number;
}

const MAX_PARTICLES = 260;
/**
 * 目标帧率上限；掉帧时自动往下退，最低 24。
 * 20 → 30 是实测取舍：52fps 的 canvas 重绘要额外 3.9% CPU（4.8% → 8.7%），
 * 30fps 视觉上几乎无差，但把余量留给了壁纸本身。
 */
let targetFps = 30;
let lastFrameAt = 0;

export class WallpaperVisualizer {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private style: VisualizerStyle = 'spectrum';
  private enabled = false;
  private running = false;
  private width = 0;
  private height = 0;
  private fullWidth = 0;
  private fullHeight = 0;
  private particles: Particle[] = [];
  private spawnCursor = 0;
  private tuning: VisualizerTuning = { ...DEFAULT_TUNING };
  private beatFlash = 0;
  private frameCount = 0;
  private slowWindows = 0;

  constructor() {
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'wp-visualizer';
    const ctx = this.canvas.getContext('2d', { alpha: true, desynchronized: true });
    if (!ctx) throw new Error('wallpaper visualizer: 2d context unavailable');
    this.ctx = ctx;

    onBeat((event) => {
      if (!getSettings().playback.audioReactive) return;
      this.beatFlash = Math.min(1, Math.max(0.2, event.strength));
      if (this.style === 'particles') this.burst(event.strength);
    });

    // 「音频反应」关掉时立刻停画并清空，不留最后一帧；重新打开再恢复。
    onSettingsChange(({ playback }, { previous }) => {
      if (playback.audioReactive === previous.playback.audioReactive) return;
      if (!playback.audioReactive) this.stop();
      else if (this.enabled) this.start();
    });
  }

  get element(): HTMLCanvasElement {
    return this.canvas;
  }

  configure(enabled: boolean, style: string): void {
    this.enabled = enabled;
    const next = (['spectrum', 'wave', 'particles'] as const).includes(style as VisualizerStyle)
      ? (style as VisualizerStyle)
      : 'spectrum';
    const changed = next !== this.style;
    this.style = next;
    if (changed) {
      this.particles = [];
      if (this.fullWidth > 0) this.resize(this.fullWidth, this.fullHeight);
    }
    if (!enabled) this.stop();
  }

  /** 调参：只改绘制参数，不重建 canvas；尺寸相关的变化会立刻重算一次。 */
  setTuning(patch: Partial<VisualizerTuning>): void {
    const next: VisualizerTuning = { ...this.tuning };
    if (Number.isFinite(patch.bars)) next.bars = Math.max(8, Math.min(128, Math.round(patch.bars as number)));
    if (Number.isFinite(patch.heightRatio)) {
      next.heightRatio = Math.max(0.08, Math.min(0.6, patch.heightRatio as number));
    }
    if (Number.isFinite(patch.opacity)) next.opacity = Math.max(0.1, Math.min(1, patch.opacity as number));
    if (Number.isFinite(patch.bottomInset)) next.bottomInset = Math.max(0, Math.round(patch.bottomInset as number));
    const sizeChanged =
      next.heightRatio !== this.tuning.heightRatio || next.bottomInset !== this.tuning.bottomInset;
    this.tuning = next;
    if (sizeChanged && this.fullWidth > 0) this.resize(this.fullWidth, this.fullHeight);
  }

  /**
   * 所有样式都只画底部一条带子：canvas 面积小，clearRect 便宜，
   * 也不会在整屏铺一层半透明粒子挡住页面内容。
   * bottomInset 保留给调用方微调离底距离；底栏可视化固定传 0。
   */
  resize(width: number, height: number): void {
    if (width < 2 || height < 2) return;
    this.fullWidth = width;
    this.fullHeight = height;
    const inset = Math.min(this.tuning.bottomInset, Math.max(0, height - 120));
    const usable = Math.max(80, height - inset);
    const drawHeight = Math.max(96, Math.round(usable * this.tuning.heightRatio));
    const dpr = Math.min(1.5, window.devicePixelRatio || 1);
    this.width = width;
    this.height = drawHeight;
    this.canvas.width = Math.round(width * dpr);
    this.canvas.height = Math.round(drawHeight * dpr);
    this.canvas.style.width = `${width}px`;
    this.canvas.style.height = `${drawHeight}px`;
    this.canvas.style.top = `${height - inset - drawHeight}px`;
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  start(): void {
    if (this.running || !this.enabled || !getSettings().playback.audioReactive) return;
    this.running = true;
    lastFrameAt = 0;
    requestAnimationFrame(this.frame);
  }

  stop(): void {
    this.running = false;
    this.ctx.clearRect(0, 0, this.width, this.height);
  }

  private readonly frame = (now: number): void => {
    if (!this.running) return;
    requestAnimationFrame(this.frame);

    // 帧率上限（自适应）：间隔不够就跳过这一帧，只清空重画很便宜。
    const interval = 1000 / targetFps;
    if (lastFrameAt !== 0 && now - lastFrameAt < interval) return;
    const delta = lastFrameAt === 0 ? interval : now - lastFrameAt;
    lastFrameAt = now;

    // 掉帧检测：连续 30 帧都超出预算就退一档，最低 24fps。
    if (delta > interval * 1.6) {
      if (++this.slowWindows >= 30 && targetFps > 24) {
        targetFps = Math.max(24, targetFps - 8);
        this.slowWindows = 0;
      }
    } else if (this.slowWindows > 0) {
      this.slowWindows--;
    }

    this.frameCount++;
    const frame = audioFrame();
    this.draw(frame, now);
  };

  private draw(frame: AudioFrame, now: number): void {
    const { ctx, width, height } = this;
    if (width < 2 || height < 2) return;
    ctx.clearRect(0, 0, width, height);
    if (this.beatFlash > 0) this.beatFlash = Math.max(0, this.beatFlash - 0.02);

    const level = frame.level || 0;
    const bands = frame.bands.length >= 8 ? frame.bands : new Array(8).fill(0);
    const bins = frame.bins.length > 0 ? frame.bins : new Array(64).fill(0);
    ctx.save();
    ctx.globalAlpha = Math.min(1, (0.55 + level * 0.4) * this.tuning.opacity);

    if (this.style === 'spectrum') this.drawSpectrum(bins, level);
    else if (this.style === 'wave') this.drawWave(bins, now);
    else this.drawParticles(bands, level, now);

    ctx.restore();
  }

  /** 频谱条：底部若干根柱子（数量可调），左右对称留白，越高越亮。 */
  private drawSpectrum(bins: number[], level: number): void {
    const { ctx, width, height } = this;
    const count = Math.max(8, Math.round(this.tuning.bars));
    const gap = count > 96 ? 1 : 2;
    const barWidth = Math.max(1, (width - gap * (count - 1)) / count);
    const baseY = height - 14;
    const maxHeight = height * 0.82;

    for (let i = 0; i < count; i += 1) {
      // 柱子数可调（16..128），bins 固定 64 段：按比例取样，避免超出部分永远为 0。
      const sample = bins[Math.min(bins.length - 1, Math.floor((i / count) * bins.length))] ?? 0;
      const value = Math.min(1, sample * (1 + level * 0.5));
      const h = Math.max(2, value * maxHeight);
      const alpha = 0.25 + value * 0.75;
      ctx.fillStyle = `rgba(255,255,255,${alpha.toFixed(3)})`;
      ctx.fillRect(i * (barWidth + gap), baseY - h, barWidth, h);
    }
  }

  /** 波形：一条随 bins 起伏的折线，横向铺满。 */
  private drawWave(bins: number[], now: number): void {
    const { ctx, width, height } = this;
    const midY = height * 0.78;
    const amplitude = height * 0.1 * (1 + this.beatFlash * 0.5);
    ctx.beginPath();
    ctx.lineWidth = 2;
    ctx.strokeStyle = 'rgba(255,255,255,0.72)';
    const points = 96;
    for (let i = 0; i <= points; i += 1) {
      const t = i / points;
      const sample = bins[Math.floor(t * (bins.length - 1))] ?? 0;
      const wobble = Math.sin(t * Math.PI * 4 + now / 420) * 0.25;
      const y = midY - (sample + wobble * 0.15) * amplitude;
      const x = t * width;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }

  /** 粒子：从整个窗口底边向上飘，低音越强越密。 */
  private drawParticles(bands: number[], level: number, now: number): void {
    const { ctx } = this;
    const bass = (bands[1] ?? 0) * 0.6 + (bands[2] ?? 0) * 0.4;
    // 持续补充，让粒子始终铺满整条底边；低音只决定密度和上升速度。
    if (this.particles.length < MAX_PARTICLES) {
      this.spawn(this.particles.length < 150 ? 5 : 3, bass);
    }

    ctx.fillStyle = 'rgba(255,255,255,0.95)';
    const dt = 1 / 60;
    this.particles = this.particles.filter((p) => {
      p.life -= dt * 0.72;
      if (p.life <= 0) return false;
      p.x += p.vx * dt * 60;
      p.y += p.vy * dt * 60;
      p.vy += 0.06;
      const radius = p.size * (0.6 + p.life * 0.6);
      // 外圈柔光 + 内核，两层圆比 shadowBlur 便宜，也更干净。
      ctx.globalAlpha = Math.max(0, p.life) * 0.16;
      ctx.beginPath();
      ctx.arc(p.x, p.y, radius * 2.3, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = Math.max(0, p.life) * 0.9;
      ctx.beginPath();
      ctx.arc(p.x, p.y, radius, 0, Math.PI * 2);
      ctx.fill();
      return true;
    });
    ctx.globalAlpha = 1;
    void now;
    void level;
  }

  private burst(strength: number): void {
    if (this.style !== 'particles') return;
    this.spawn(6 + Math.round(strength * 14), strength);
  }

  private spawn(count: number, energy: number): void {
    const { width, height } = this;
    if (width < 2 || height < 2) return;
    for (let i = 0; i < count; i += 1) {
      if (this.particles.length >= MAX_PARTICLES) break;
      const angle = -Math.PI / 2 + (Math.random() - 0.5) * 0.9;
      const speed = 1 + Math.random() * 2.4 * (0.6 + energy);
      // 黄金分割步进把新粒子均匀撒到整条窗口宽度上，避免随机聚成一堆。
      this.spawnCursor = (this.spawnCursor + 0.61803398875) % 1;
      const lane = (this.spawnCursor + (i / Math.max(1, count)) * 0.61803398875) % 1;
      this.particles.push({
        x: (lane + (Math.random() - 0.5) * 0.012) * this.fullWidth,
        // 在底边上方一段距离出生，整条带子都有粒子，而不是全挤在屏幕最下沿。
        y: height * (0.74 + Math.random() * 0.16),
        vx: Math.cos(angle) * speed * 0.75,
        vy: Math.sin(angle) * speed * 1.35,
        life: 1.35 + Math.random() * 0.65,
        size: 1.6 + Math.random() * 2.4,
      });
    }
  }
}
