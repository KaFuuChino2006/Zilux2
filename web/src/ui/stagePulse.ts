import { audioSpectrum, playbackAnalyser } from '../core/audioTap';
import { cachedAnalysis } from '../online/analysis';
import { getSettings } from '../core/settings';
import { playerState } from './player';

const SECTION_GLOW: Record<string, number> = {
  intro: 0.1,
  outro: 0.08,
  climax: 0.48,
};

/**
 * 结构驱动的舞台光效：用宿主分析出的段落（intro/climax/outro）和强拍位置，
 * 让背景光晕随「歌曲结构」变化，而不是只跟着音量抖。
 *
 * 返回卸载函数：调用后停止 rAF、移除监听与节点（歌词页反复打开/关闭时不会叠加循环）。
 */
export function installStagePulse(target: HTMLElement): () => void {
  const el = document.createElement('div');
  el.className = 'stage-pulse';
  target.append(el);

  let frame = 0;
  let wakeTimer = 0;
  let disposed = false;
  let lastPaint = 0;
  let currentKey = '';
  let barMs = 2400;

  // 音频律动：对齐「AM 长音辉光」的柔和观感 —— 起音也淡入（300ms）、回落更慢（1150ms），
  // 峰值压低，低频连续轰鸣时不闪。原来「起音那一帧直接顶到 0.88」就是听着像频闪的原因。
  const GLOW_ATTACK_MS = 300;
  const GLOW_RELEASE_MS = 1150;
  const GLOW_PEAK = 0.42;
  const GLOW_ONSET_PEAK = 0.58;
  const GLOW_ONSET_COOLDOWN_MS = 700;
  let lastGlowAt = 0;
  let bassPrev = 0;
  let lastPulseAt = 0;
  let glowValue = 0;

  // 停放（收进托盘）/ 页面隐藏时整体休眠：rAF 一续订，合成器就要按显示器刷新率出帧
  // （本机 200Hz），哪怕画面完全静止也是实打实的 CPU。醒来由 500ms 轮询接管。
  const asleep = (): boolean =>
    document.hidden || document.documentElement.classList.contains('is-host-parked');

  const startWake = (): void => {
    if (wakeTimer || disposed) return;
    wakeTimer = window.setInterval(() => {
      if (disposed) {
        window.clearInterval(wakeTimer);
        wakeTimer = 0;
        return;
      }
      if (asleep()) return;
      // 没有可动画的东西（暂停/没有结构分析）时继续睡着：这时候 rAF 一续订就只是
      // 每帧白算一遍再写一个不变的 0，纯浪费。播放或分析一到，这一轮轮询就会接手。
      if (!hasWork()) return;
      window.clearInterval(wakeTimer);
      wakeTimer = 0;
      frame = requestAnimationFrame(paint);
    }, 500);
  };

  const hasWork = (): boolean => {
    const state = playerState();
    if (!state.playing || !state.track) return false;
    return Boolean(cachedAnalysis(state.track)?.analysis);
  };

  // 只在真正写着色时才碰样式：0.002 的量化肉眼看不出（辉光是全屏叠层，
  // 每次写 opacity 都会让合成器重算一层全屏），但能省掉绝大部分帧。
  let lastOpacity = -1;
  const paintOpacity = (value: number): void => {
    const quantized = Math.round(value / 0.002) * 0.002;
    if (quantized === lastOpacity) return;
    lastOpacity = quantized;
    el.style.opacity = quantized.toFixed(3);
  };
  let lastStage = '';
  const paintStage = (stage: 'idle' | 'live' | 'static'): void => {
    if (stage === lastStage) return;
    lastStage = stage;
    document.documentElement.dataset.stage = stage;
  };

  const paint = (time: number): void => {
    frame = 0;
    if (disposed) return;
    if (asleep()) {
      paintOpacity(0);
      paintStage('idle');
      startWake();
      return;
    }
    frame = requestAnimationFrame(paint);
    if (time - lastPaint < 33) return; // ~30fps
    lastPaint = time;

    const state = playerState();
    const analysis = state.track ? cachedAnalysis(state.track)?.analysis : null;
    // 「视觉随音乐」关闭：结构光保留静态亮度，但不再做强拍脉冲。
    const reactive = getSettings().playback.audioReactive;
    const key = state.track ? `${state.track.source}:${state.track.id}` : '';
    if (key !== currentKey) {
      currentKey = key;
      const bpm = analysis?.bpm ?? 100;
      barMs = (60000 / Math.max(50, Math.min(220, bpm))) * 4;
    }
    if (!state.playing || !analysis) {
      paintOpacity(0);
      paintStage('idle');
      // 整条循环停掉：暂停期间不需要每帧醒来，恢复播放由 500ms 轮询唤醒。
      if (frame) cancelAnimationFrame(frame);
      frame = 0;
      startWake();
      return;
    }
    paintStage(reactive ? 'live' : 'static');


    let base = 0.18;
    const section = (analysis.sections ?? []).find(
      (item) => state.positionMs >= item.startMs && state.positionMs < item.endMs,
    );
    if (section?.label) base = SECTION_GLOW[section.label] ?? 0.22;

    // 「AM 长音辉光」那套：低频能量做触发，起音直接顶上去、尾音指数回落。
    // 原来这里是「按小节位置线性衰减」＝固定每小节呼吸一次，跟歌本身没关系，所以听着像节拍器。
    const dt = Math.min(120, Math.max(0, time - lastGlowAt));
    lastGlowAt = time;
    let low = 0;
    if (reactive) {
      let spectrum = audioSpectrum();
      // 频谱消费者可能比音频图先就位：链路已建但 analyser 还没挂时补一次。
      if (!spectrum && playbackAnalyser()) spectrum = audioSpectrum();
      if (spectrum) low = spectrum.bands[0] * 0.72 + spectrum.bands[1] * 0.28;
    }
    // 只认「明显的新起音」：门限抬高 + 冷却 700ms，低频轰鸣里不会连续触发。
    const onset = reactive && low > 0.26 && low - bassPrev > 0.05 && time - lastPulseAt > GLOW_ONSET_COOLDOWN_MS;
    let target = reactive ? Math.min(GLOW_PEAK, Math.max(0, (low - 0.18) / 0.7) * GLOW_PEAK) : 0;
    if (onset) {
      lastPulseAt = time;
      target = Math.max(target, Math.min(GLOW_ONSET_PEAK, GLOW_ONSET_PEAK * 0.7 + low * 0.3));
    }
    bassPrev += (low - bassPrev) * (onset ? 0.24 : 0.06);
    // 起音也走指数淡入（不再一帧顶到峰值），回落时间常数 1150ms。
    const tau = target > glowValue ? GLOW_ATTACK_MS : GLOW_RELEASE_MS;
    glowValue += (target - glowValue) * (1 - Math.exp(-dt / tau));
    if (glowValue < 0.002) glowValue = 0;

    // 结构底光（段落决定亮多少）+ 音频触发的瞬时增益。
    let pulse = 0;
    const downbeats = analysis.downbeats ?? [];
    if (!reactive && downbeats.length > 0) {
      let lo = 0;
      let hi = downbeats.length - 1;
      let at = -1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (downbeats[mid] <= state.positionMs) {
          at = mid;
          lo = mid + 1;
        } else {
          hi = mid - 1;
        }
      }
      if (at >= 0) {
        const since = state.positionMs - downbeats[at];
        if (since >= 0 && since < barMs) pulse = Math.max(0, 1 - since / barMs);
      }
    }

    const glow = Math.min(0.78, base * 0.9 + pulse * 0.34 + glowValue * 0.42);
    paintOpacity(glow);
  };

  const onBeforeUnload = (): void => {
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
  };
  window.addEventListener('beforeunload', onBeforeUnload);
  frame = requestAnimationFrame(paint);

  return () => {
    if (disposed) return;
    disposed = true;
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    if (wakeTimer) window.clearInterval(wakeTimer);
    wakeTimer = 0;
    window.removeEventListener('beforeunload', onBeforeUnload);
    el.remove();
    if (document.documentElement.dataset.stage === 'live' || document.documentElement.dataset.stage === 'static') {
      document.documentElement.dataset.stage = 'idle';
    }
  };
}
