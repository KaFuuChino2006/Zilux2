/**
 * 「BETA」文字效果舞台。
 *
 * 这是 textfx 引擎的展厅：一整块暗底 + 真实歌词 + 只有字，不放封面、不放装饰、不放机芯。
 * 舞台本身只做四件事：管尺寸、管播放时钟、把设置翻译成引擎参数、把 frame 交给 paintFrame。
 * 所有出入场 / 打断 / 折行 / 逐字染色都在 textfx/engine.ts，换 preset 不用改这里。
 */

import { playerState } from './player';
import type { LumiereSongInput, LumiereStage } from './lumiere';
import type { Theme } from './lumiere-folia/types';
import { TEXTBETA_SETTINGS_EVENT, textBetaExitPresetFor, textBetaPresetFor, textBetaSettings, type TextBetaSettings } from './textbetaSettings';
import { textPresetById } from './textfx/presets';
import type { TextPreset } from './textfx/types';
import { createTextEngine, paintFrame } from './textfx/engine';
import { splitOptionsOf, splitSong } from './textfx/split';

const TEARDOWN_MS = 700;

export function createTextBetaStage(): LumiereStage {
  const root = document.createElement('div');
  root.className = 'lyrics-stage is-textbeta';
  const canvas = document.createElement('canvas');
  canvas.className = 'textbeta-canvas';
  root.append(canvas);
  const ctx = canvas.getContext('2d');

  let disposed = false;
  let active = false;
  let raf = 0;
  let teardownTimer = 0;
  let painted = false;
  let settings: TextBetaSettings = textBetaSettings();

  let width = 1;
  let height = 1;
  let dpr = 1;

  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

  // 预设是静态表，按 id 缓存一份，逐字查表时不重复线性搜索。
  const presetCache = new Map<string, TextPreset>();
  const presetOf = (id: string): TextPreset => {
    let preset = presetCache.get(id);
    if (!preset) {
      preset = textPresetById(id);
      presetCache.set(id, preset);
    }
    return preset;
  };

  /*
   * ── 播放时钟：自己走，再慢慢对齐播放器 ──
   * 播放器每 100ms 才报一次位置，硬贴上去会让时间一顿一顿，入场也会被跳过。
   * 所以播放时按帧自己往前走，只用很小的比例往真实位置靠；差得太多（跳播）才硬对一次。
   * 暂停时直接贴住真实位置，拖动进度条也立刻跟上。
   */
  let clockMs = 0;
  let clockNow = 0;
  let lastReported = -1;
  let lastAdvanceAt = 0;
  const clockAt = (now: number): number => {
    const state = playerState();
    const reported = Number.isFinite(state.positionMs) ? Math.max(0, state.positionMs) : 0;
    const step = clockNow > 0 ? Math.min(200, Math.max(0, now - clockNow)) : 0;
    clockNow = now;
    const advancing = lastReported >= 0 && reported !== lastReported;
    if (advancing) lastAdvanceAt = now;
    lastReported = reported;
    /*
     * 播放器每 100–250ms 才报一次位置，报的还可能是「上一拍」的值。
     * 以前只要这一帧没前进就当成暂停，把时钟按回收到的位置 —— 一次后退几十到一百多毫秒，
     * 位姿跟着往回退，看着就是「抽一下」、入场也像被削短了。
     * 现在：位置还在变就当在播；真的不动了（连续 420ms 没有前进）才把时钟对齐。
     */
    const frozen = !state.playing && !advancing && now - lastAdvanceAt > 420;
    if (frozen) {
      clockMs = reported;
      return clockMs;
    }
    clockMs += step;
    const delta = reported - clockMs;
    if (Math.abs(delta) > 400) clockMs = reported;
    else if (delta > 0) clockMs += Math.min(6, delta * 0.15);
    else clockMs += Math.max(-0.6, delta * 0.06);
    return Math.max(0, clockMs);
  };

  const engine = createTextEngine({
    // 整句预设 = 池子第一个（面板上不再单独选），池子空了才回落到存档里的 preset。
    preset: () => presetOf(settings.pool[0] ?? settings.preset),
    // 逐字分配：手工指定 > 轮换 / 打散 > 整句预设，规则在 textbetaSettings 里。
    presetFor: (index, count) => presetOf(textBetaPresetFor(settings, index, count)),
    // 出场是另一组：每个字从退场池里抽一个，和入场池互不影响。
    exitPresetFor: (index) => presetOf(textBetaExitPresetFor(settings, index)),
    // 每套动效自己的参数覆盖（面板里单选一个时调的那几根滑杆）。
    tuneFor: (id) => settings.tuning[id],
    motionScale: () => settings.motionScale,
    // 每套动效自己的出入场速度曲线（cubic-bezier，面板里那两张图）。
    curveFor: (id, phase) => settings.curves[id]?.[phase],
    springFor: (id, phase) => settings.springs[id]?.[phase],
    springsEnabled: () => settings.springsEnabled,
    timingFor: (index) => settings.timing[String(index)],
    lineTimingFor: (lineStart) => settings.lineTiming[String(lineStart)],
    // 闪烁入场：和基础动效无关的一段固定节奏，只乘 alpha。
    exitSpread: () => (settings.exitSpreadOn ? settings.exitSpreadMs : 0),
    blurFx: () => settings.enterBlurOn || settings.exitBlurOn
      ? {
        enterPx: settings.enterBlurOn ? settings.enterBlurPx : 0,
        enterMs: settings.enterBlurMs,
        exitPx: settings.exitBlurOn ? settings.exitBlurPx : 0,
        exitMs: settings.exitBlurMs,
      }
      : null,
    blink: () => settings.blinkEnabled
      ? { times: settings.blinkTimes, spanMs: settings.blinkSpanMs, gapRatio: settings.blinkGapRatio, random: settings.blinkRandom, chance: settings.blinkChance }
      : null,
    layout: () => ({
      sizeScale: settings.sizeScale,
      letterSpacing: settings.letterSpacing,
      showTranslation: settings.showTranslation,
      enterMs: settings.enterMs,
      exitMs: settings.exitMs,
      softFocus: settings.softFocus,
    }),
    viewport: () => ({ width, height }),
    reducedMotion: () => reducedMotion.matches,
  });

  const resize = (): void => {
    const rect = root.getBoundingClientRect();
    width = Math.max(1, rect.width || window.innerWidth);
    height = Math.max(1, rect.height || window.innerHeight);
    dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.max(1, Math.round(width * dpr));
    canvas.height = Math.max(1, Math.round(height * dpr));
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;
    engine.invalidate();
  };
  const sizeObserver = new ResizeObserver(() => {
    resize();
    if (active) draw(performance.now());
  });
  sizeObserver.observe(root);

  const draw = (now: number): void => {
    if (!ctx) {
      root.classList.add('is-failed');
      return;
    }
    const frame = engine.sample(now, clockAt(now));
    if (!frame) {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);
      return;
    }
    paintFrame(ctx, frame, dpr);
    if (!painted) {
      painted = true;
      root.classList.add('is-ready', 'is-painted', 'is-content');
    }
  };

  const loop = (): void => {
    if (disposed || !active) return;
    draw(performance.now());
    raf = window.requestAnimationFrame(loop);
  };

  const start = (): void => {
    if (raf) return;
    clockNow = 0;
    lastAdvanceAt = 0;
    resize();
    raf = window.requestAnimationFrame(loop);
  };
  const stop = (): void => {
    if (raf) {
      window.cancelAnimationFrame(raf);
      raf = 0;
    }
  };

  const onSettings = (): void => {
    settings = textBetaSettings();
    engine.invalidate();
    resize();
    if (active) draw(performance.now());
  };
  window.addEventListener(TEXTBETA_SETTINGS_EVENT, onSettings);

  const teardown = (): void => {
    teardownTimer = 0;
    if (active) return;
    painted = false;
    root.classList.remove('is-ready', 'is-painted', 'is-content');
    if (ctx) {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
    }
  };

  resize();

  return {
    root,
    setMode() {},
    setSong(next: LumiereSongInput | null) {
      engine.setSong(splitSong(next, splitOptionsOf(settings)));
      if (active) draw(performance.now());
    },
    activate() {
      if (disposed) return;
      active = true;
      root.classList.add('is-on');
      if (teardownTimer) {
        window.clearTimeout(teardownTimer);
        teardownTimer = 0;
      }
      start();
    },
    deactivate() {
      active = false;
      stop();
      root.classList.remove('is-on');
      if (!teardownTimer) teardownTimer = window.setTimeout(teardown, TEARDOWN_MS);
    },
    pulse() {},
    applyTextSettings() {},
    setTheme(_theme: Theme | null) {
      // BETA 是纯字展厅，不跟主题色走：底与字色都固定，方便对比预设。
    },
    dispose() {
      disposed = true;
      active = false;
      stop();
      if (teardownTimer) window.clearTimeout(teardownTimer);
      teardownTimer = 0;
      window.removeEventListener(TEXTBETA_SETTINGS_EVENT, onSettings);
      sizeObserver.disconnect();
      engine.dispose();
      root.remove();
    },
  };
}
