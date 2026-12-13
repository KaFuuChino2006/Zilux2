import { coverColorsOf, coverColorsOfUrl, type CoverColors } from './coverColors';
import type { LumiereSongInput, LumiereStage } from './lumiere';
import { onPlayer, type PlayerState } from './player';
import { onLyricFont } from './lyricFont';
import { playbackPulse } from '../core/audioTap';
import { candyKey, candyOptions, type CandyOptions } from './candySettings';
import type { candyWorld } from './candyWorld';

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
    timer = 0;
  let anchor = 0,
    last = 0,
    clock = 0,
    energy = 0,
    options = candyOptions();
  let cover: CoverColors | null = null,
    coverKey = '';
  function updateCover(song: LumiereSongInput, state: PlayerState) {
    if (options.palette !== 4) return;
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
  function configure(event: Event) {
    if (event instanceof StorageEvent && event.key !== candyKey) return;
    options = (event as CustomEvent<CandyOptions>).detail ?? candyOptions();
    dirty = true;
  }
  function clear() {
    world?.dispose();
    world = null;
    root.replaceChildren();
    root.classList.remove('is-painted', 'is-ready', 'is-content');
  }
  function fail(error: unknown) {
    console.warn('[糖果飞行] 场景不可用', error);
    cancelAnimationFrame(frame);
    clear();
    root.classList.add('is-failed');
  }
  function tick(now: number) {
    if (!active || !world) return;
    frame = requestAnimationFrame(tick);
    if (!song || !state || document.hidden || !root.clientWidth || !root.clientHeight) return;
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
      world.draw(
        song,
        clock + song.lyricOffsetMs,
        options,
        energy,
        reduced.matches,
        options.palette === 4 ? cover : null,
      );
      if (!root.classList.contains('is-painted')) root.classList.add('is-painted', 'is-ready', 'is-content');
    } catch (error) {
      fail(error);
    }
  }
  async function start(id: number) {
    try {
      if (!world) {
        const { candyWorld } = await import('./candyWorld');
        if (!active || epoch !== id) return;
        const canvas = document.createElement('canvas');
        world = candyWorld(canvas);
        canvas.addEventListener('webglcontextlost', () => {
          if (canvas.parentElement === root) fail('WebGL context lost');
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
    off();
    observer.disconnect();
    cancelAnimationFrame(frame);
    root.classList.remove('is-on', 'is-failed');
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
      observer.observe(root);
      off = onPlayer((s) => {
        state = s;
        anchor = performance.now();
      });
      void start(++epoch);
    },
    deactivate,
    dispose() {
      disposed = true;
      deactivate();
      clearTimeout(timer);
      clear();
      offFont();
      document.fonts.removeEventListener('loadingdone', reset);
      reduced.removeEventListener('change', reset);
      window.removeEventListener(candyKey, configure);
      window.removeEventListener('storage', configure);
    },
  };
}
