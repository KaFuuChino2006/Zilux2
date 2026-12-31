import { coverColorsOf, coverColorsOfUrl, type CoverColors } from './coverColors';
import type { LumiereSongInput, LumiereStage } from './lyricStage';
import { onPlayer, type PlayerState } from './player';
import { onLyricFont } from './lyricFont';
import { playbackPulse } from '../core/audioTap';
import { usesCover, candyKey, candyOptions, type CandyOptions } from './candySettings';
import type { candyWorld } from './candyWorld';
import { isLyricEffectTransparent, onLyricEffectTransparency } from './lyricTransparency';
import '../styles/lyricTransparencyD.css';

export function createCandyStage(): LumiereStage {
  const root = document.createElement('div');
  root.className = 'lyrics-stage is-candy';
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  let song: LumiereSongInput | null = null,
    state: PlayerState | null = null;
  let world: ReturnType<typeof candyWorld> | null = null;
  let active = false,
    disposed = false,
    dirty = true,
    epoch = 0,
    frame = 0,
    timer = 0,
    livePump = 0,
    lastRafAt = 0;
  let anchor = 0,
    last = 0,
    clock = 0,
    energy = 0,
    options = candyOptions();
  let cover: CoverColors | null = null,
    coverKey = '';
  function updateCover(song: LumiereSongInput, state: PlayerState) {
    if (!usesCover(options)) return;
    const url = state.track?.cover || song.coverUrl;
    const key = song.trackKey + '|' + (url ?? '');
    if (coverKey === key) return;
    coverKey = key;
    cover = null;
    dirty = true;
    if (!url) return;
    const load = state.track?.cover ? coverColorsOf(state.track) : coverColorsOfUrl(url);
    void load.then((colors) => {
      if (!disposed && coverKey === key) {
        cover = colors;
        dirty = true;
      }
    });
  }
  let off = () => {};
  const resize = () => {
    world?.resize(root.clientWidth, root.clientHeight);
    dirty = true;
  };
  const observer = new ResizeObserver(resize);
  const reset = () => {
    world?.clear();
    dirty = true;
  };
  const offFont = onLyricFont(reset);
  // 透明背景开关：舞台根节点同步类名供页面 / 预览容器切换底色；绘制在下一帧按 isLyricEffectTransparent 重算。
  function syncTransparency() {
    const on = isLyricEffectTransparent('candy');
    if (root.classList.contains('is-lyric-transparent') !== on) root.classList.toggle('is-lyric-transparent', on);
    const host = root.parentElement;
    if (host?.classList.contains('ts-preview-stage') && host.classList.contains('is-lyric-transparent') !== on)
      host.classList.toggle('is-lyric-transparent', on);
    const view = root.closest<HTMLElement>('.lyrics-view');
    if (view?.classList.contains('is-candy')) {
      const lit = on && root.classList.contains('is-on');
      if (view.classList.contains('is-lyric-transparent') !== lit) view.classList.toggle('is-lyric-transparent', lit);
    }
    dirty = true;
  }
  syncTransparency();
  const offTransparency = onLyricEffectTransparency((id) => {
    if (id !== 'candy') return;
    // 已停用的旧舞台不能再改歌词视图的透明类，避免切歌 / 切换效果时覆盖新舞台的状态。
    if (active) syncTransparency();
    else root.classList.toggle('is-lyric-transparent', isLyricEffectTransparent('candy'));
  });
  function configure(event: Event) {
    if (event instanceof StorageEvent && event.key !== candyKey) return;
    options = (event as CustomEvent<CandyOptions>).detail ?? candyOptions();
    dirty = true;
  }
  function clear() {
    cancelAnimationFrame(frame);
    frame = 0;
    world?.dispose();
    world = null;
    root.replaceChildren();
    root.classList.remove('is-painted', 'is-ready', 'is-content');
  }
  function fail(error: unknown) {
    console.warn('[糖果飞行] 场景不可用', error);
    // 停 rAF、直播泵、订阅与观察器，并让 active 归零，交给舞台看门狗或用户重新激活。
    deactivate();
    clearTimeout(timer);
    timer = 0;
    clear();
    root.classList.add('is-failed');
  }
  function drawFrame(now: number) {
    if (!active || !world) return;
    // 输出窗被遮挡/最小化时 Chromium 会压低 rAF；直播仍在采集，不能把渲染一起停掉。
    const canSleep = !document.documentElement.classList.contains('is-live-output');
    if (!song || !state || (canSleep && document.hidden) || !root.clientWidth || !root.clientHeight) return;
    updateCover(song, state);
    const dt = last ? now - last : 0;
    const rate = state.playing && !state.loading ? state.rate : 0;
    if (!dirty && ((!rate && clock === state.positionMs) || dt < 11)) return;
    const pos = state.positionMs + rate * Math.max(0, Math.min(260, now - anchor));
    const predict = clock + dt * rate;
    clock =
      last && rate && Math.abs(pos - predict) < 105 ? predict + (pos - predict) * (1 - Math.exp(-dt * 0.012)) : pos;
    last = now;
    dirty = false;
    if (rate) energy = Math.max(playbackPulse()?.level ?? 0, energy * Math.exp(-dt * 0.009));
    try {
      world.draw(song, clock + song.lyricOffsetMs, options, energy, reduced.matches, usesCover(options) ? cover : null);
      if (!root.classList.contains('is-painted')) root.classList.add('is-painted', 'is-ready', 'is-content');
    } catch (error) {
      fail(error);
    }
  }
  function tick(now: number) {
    if (!active || !world) return;
    frame = requestAnimationFrame(tick);
    lastRafAt = performance.now();
    drawFrame(now);
  }
  function liveTick() {
    const now = performance.now();
    // 正常 rAF 约 60Hz 时这里的 30Hz 泵自动让位，不重复计步；只有 rAF 被压低时才接手。
    if (now - lastRafAt < 34) return;
    drawFrame(now);
  }
  async function start(id: number) {
    try {
      if (!world) {
        const { candyWorld } = await import('./candyWorld');
        if (!active || epoch !== id) return;
        const canvas = document.createElement('canvas');
        world = candyWorld(canvas);
        canvas.addEventListener('webglcontextlost', () => {
          if (active && canvas.parentElement === root) fail('WebGL context lost');
        });
        root.replaceChildren(canvas);
      }
      resize();
      last = 0;
      frame = requestAnimationFrame(tick);
    } catch (error) {
      if (active && epoch === id) fail(error);
    }
  }
  function deactivate() {
    if (!active) return;
    active = false;
    epoch++;
    window.clearInterval(livePump);
    livePump = 0;
    off();
    off = () => {};
    observer.disconnect();
    cancelAnimationFrame(frame);
    frame = 0;
    root.classList.remove('is-on', 'is-failed');
    const view = root.closest<HTMLElement>('.lyrics-view');
    if (view?.classList.contains('is-candy')) view.classList.remove('is-lyric-transparent');
    timer = window.setTimeout(clear, 760);
  }
  document.fonts.addEventListener('loadingdone', reset);
  reduced.addEventListener('change', reset);
  window.addEventListener(candyKey, configure);
  window.addEventListener('storage', configure);
  return {
    root,
    setMode() {},
    setTheme() {},
    pulse() {},
    applyTextSettings: reset,
    setSong(input) {
      song = input;
      dirty = true;
      last = 0;
      energy = 0;
    },
    activate() {
      if (active || disposed) return;
      clearTimeout(timer);
      active = true;
      root.classList.add('is-on');
      syncTransparency();
      observer.observe(root);
      off = onPlayer((s) => {
        state = s;
        anchor = performance.now();
      });
      if (document.documentElement.classList.contains('is-live-output')) livePump = window.setInterval(liveTick, 33);
      void start(++epoch);
    },
    deactivate,
    dispose() {
      disposed = true;
      deactivate();
      clearTimeout(timer);
      clear();
      offFont();
      offTransparency();
      const host = root.parentElement;
      if (host?.classList.contains('ts-preview-stage')) host.classList.remove('is-lyric-transparent');
      const view = root.closest<HTMLElement>('.lyrics-view');
      if (view?.classList.contains('is-candy')) view.classList.remove('is-lyric-transparent');
      document.fonts.removeEventListener('loadingdone', reset);
      reduced.removeEventListener('change', reset);
      window.removeEventListener(candyKey, configure);
      window.removeEventListener('storage', configure);
    },
  };
}
