import type { LumiereSongInput, LumiereStage } from './lyricStage';
import { onPlayer, type PlayerState } from './player';
import { stellarCues } from './zhaixingTiming';
import { coverColorsOf, coverColorsOfUrl, type CoverColors } from './coverColors';
import { onLyricFont, lyricFontStack } from './lyricFont';
import { readGalaxySettings, settingsEvent, type GalaxySettings } from './zhaixingSettings';
import { isLyricEffectTransparent, onLyricEffectTransparency } from './lyricTransparency';
import '../styles/lyricTransparencyD.css';

import type { createGalaxy } from './zhaixingGalaxy';

interface Preview {
  settings: () => GalaxySettings;
  clock: (now: number) => number;
  paused?: () => boolean;
}

export function createZhaixingStage(preview?: Preview): LumiereStage {
  const root = document.createElement('div');
  root.className = 'lyrics-stage is-zhaixing';
  const ink = document.createElement('canvas');
  const ctx = ink.getContext('2d')!;
  root.append(ink);
  const reduce = matchMedia('(prefers-reduced-motion: reduce)');
  let settings = preview?.settings() ?? readGalaxySettings();
  let song: LumiereSongInput | null = null;
  let scene: ReturnType<typeof createGalaxy> | null = null;
  let backdrop: HTMLCanvasElement | null = null;

  // 透明背景模式：根节点 / 预览宿主 / 歌词视图上的状态类，供 WebGL 清屏与 CSS 背景规则共同使用。
  function syncTransparency() {
    const on = isLyricEffectTransparent('zhaixing');
    if (root.classList.contains('is-lyric-transparent') !== on) root.classList.toggle('is-lyric-transparent', on);
    const host = root.parentElement;
    if (host?.classList.contains('ts-preview-stage') && host.classList.contains('is-lyric-transparent') !== on)
      host.classList.toggle('is-lyric-transparent', on);
    const view = root.closest<HTMLElement>('.lyrics-view');
    if (view?.classList.contains('is-zhaixing')) {
      const lit = on && root.classList.contains('is-on');
      if (view.classList.contains('is-lyric-transparent') !== lit) view.classList.toggle('is-lyric-transparent', lit);
    }
  }
  syncTransparency();
  const offTransparency = onLyricEffectTransparency((id) => {
    if (id !== 'zhaixing' || !active || disposed) return;
    syncTransparency();
    invalidate();
  });

  let active = false,
    disposed = false;
  let generation = 0,
    frame = 0,
    release = 0;
  let w = 0,
    h = 0,
    ratio = 0;
  let last = 0,
    time = 0;
  let position = 0,
    anchor = 0,
    rate = 0;
  let unsubscribe = () => {};
  let smoothed = 0;
  let track: PlayerState['track'] = null;
  let coverUrl = '';
  let colors: CoverColors | null = null;
  function syncCover() {
    const url = settings.followCover ? (preview ? song?.coverUrl : track?.cover) || '' : '';
    if (url === coverUrl) return;
    coverUrl = url;
    if (!url) {
      colors = null;
      return;
    }
    // 保留上一首的颜色直到新色板就绪，快速切歌时忽略过期的取色结果。
    void (preview ? coverColorsOfUrl(url) : coverColorsOf(track)).then((value) => {
      if (!disposed && coverUrl === url) colors = value;
    });
  }
  let fallbackLine: LumiereSongInput['lines'][number] | undefined;
  let fallbackCues: ReturnType<typeof stellarCues> = [];

  const invalidate = () => {
    scene?.invalidate();
  };
  const offFont = onLyricFont(invalidate);
  const update = () => {
    settings = preview?.settings() ?? readGalaxySettings();
    invalidate();
  };
  document.fonts.addEventListener('loadingdone', invalidate);
  window.addEventListener(settingsEvent, update);
  function resize() {
    w = root.clientWidth;
    h = root.clientHeight;
    ratio = Math.min(2, window.devicePixelRatio || 1, Math.sqrt(6000000 / Math.max(1, w * h)));
    if (!w || !h) return;
    if (scene) {
      scene.resize(w, h, ratio);
      return;
    }
    ink.width = Math.round(w * ratio);
    ink.height = Math.round(h * ratio);
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);

    invalidate();
  }
  const observer = new ResizeObserver(resize);

  function tick(now: number) {
    if (!active) return;
    frame = requestAnimationFrame(tick);
    if (!w || !h || document.hidden) return;
    const elapsed = (now - (last || now)) / 1000;
    const dt = Math.min(0.08, elapsed);
    if (last && dt < 0.006) return;
    if (last && !preview && dt < 0.065 && document.getElementById('zhaixing-settings')) return;
    const next = preview?.settings() ?? settings;
    if (settings.scale !== next.scale || settings.next !== next.next || settings.emphasis !== next.emphasis)
      invalidate();
    settings = next;
    syncCover();
    const quiet = reduce.matches;
    if (quiet && last && dt < 0.045) return;
    last = now;
    const paused = preview?.paused?.() ?? false;
    if (!quiet && !paused) time += dt;
    const clock = preview ? preview.clock(now) : position + Math.min(250, Math.max(0, now - anchor)) * rate;
    // 播放器回调与显示刷新不同步。小幅误差平滑校正，暂停、切歌和拖动进度直接对齐。
    const predicted = smoothed + elapsed * 1000 * rate;
    const error = clock - predicted;
    if (!preview && rate > 0 && elapsed > 0 && elapsed < 0.08 && Math.abs(error) < 110) {
      smoothed = Math.max(smoothed, predicted + error * (1 - Math.exp(-dt * 10)));
    } else smoothed = clock;
    const ms = smoothed - (song?.lyricOffsetMs || 0);
    if (scene) scene.render(time, quiet ? 0 : dt, settings, song, ms, quiet, colors, paused);
    else {
      ctx.clearRect(0, 0, w, h);
      const line = song?.lines.filter((l) => l.timeMs <= ms).at(-1);
      const text = line?.text ?? song?.title ?? '';
      ctx.fillStyle = '#fff';
      ctx.textAlign = 'center';
      ctx.font = Math.min(h * 0.067, 62) + 'px ' + lyricFontStack('serif', text, 'zhaixing');
      if (line !== fallbackLine) {
        fallbackLine = line;
        fallbackCues = line ? stellarCues(line) : [];
      }
      const shown = line
        ? fallbackCues
            .filter((c) => c.start <= ms - line.timeMs)
            .map((c) => c.ch)
            .join('')
        : text;
      const width = ctx.measureText(text).width;
      const scale = Math.min(1, (w * 0.88) / Math.max(1, width));
      ctx.save();
      ctx.translate(w / 2, h * 0.49);
      ctx.scale(scale, 1);
      ctx.textAlign = 'left';
      ctx.fillText(shown, -width / 2, 0);
      ctx.restore();
    }
    if (!root.classList.contains('is-painted')) root.classList.add('is-ready', 'is-painted', 'is-content');
  }

  // Three.js 按需加载。舞台在加载期间可能已关闭、切换或重开。
  async function mount(id: number) {
    if (!backdrop) {
      const canvas = document.createElement('canvas');
      try {
        const { createGalaxy } = await import('./zhaixingGalaxy');
        if (!active || id !== generation) return;
        if (canvas.getContext('webgl2', { alpha: true, premultipliedAlpha: true, depth: true })) {
          scene = createGalaxy(canvas, !!preview);
        }
      } catch (err) {
        console.warn('[摘星] 无法初始化银河，保留歌词', err);
      }
      if (!active || id !== generation) return;
      backdrop = canvas;
      if (scene) root.replaceChildren(canvas);
    }
    resize();
    last = 0;
    frame = requestAnimationFrame(tick);
  }
  function clear() {
    scene?.dispose();
    scene = null;
    backdrop?.remove();
    backdrop = null;
    root.replaceChildren(ink);
    ink.width = ink.height = 1;
    invalidate();
    root.classList.remove('is-ready', 'is-painted', 'is-content');
  }
  function deactivate() {
    if (!active) return;
    active = false;
    generation++;
    cancelAnimationFrame(frame);
    unsubscribe();
    observer.disconnect();
    root.classList.remove('is-on');
    const view = root.closest<HTMLElement>('.lyrics-view');
    if (view?.classList.contains('is-zhaixing')) view.classList.remove('is-lyric-transparent');
    release = window.setTimeout(clear, 720);
  }
  return {
    root,
    setMode() {},
    setTheme() {},
    pulse() {},
    applyTextSettings: invalidate,
    setSong(input) {
      song = input;
      last = 0;
      fallbackLine = undefined;
      fallbackCues = [];
      invalidate();
    },
    activate() {
      if (active || disposed) return;
      active = true;
      clearTimeout(release);
      if (!preview) {
        unsubscribe = onPlayer((state) => {
          track = state.track;
          position = state.positionMs;
          anchor = performance.now();
          rate = state.playing && !state.loading ? state.rate : 0;
        });
      }
      root.classList.add('is-on');
      syncTransparency();
      observer.observe(root);
      void mount(++generation);
    },
    deactivate,
    dispose() {
      disposed = true;
      deactivate();
      clearTimeout(release);
      clear();
      offTransparency();
      const host = root.parentElement;
      if (host?.classList.contains('ts-preview-stage')) host.classList.remove('is-lyric-transparent');
      const view = root.closest<HTMLElement>('.lyrics-view');
      if (view?.classList.contains('is-zhaixing')) view.classList.remove('is-lyric-transparent');
      offFont();
      window.removeEventListener(settingsEvent, update);
      document.fonts.removeEventListener('loadingdone', invalidate);
      root.remove();
    },
  };
}
