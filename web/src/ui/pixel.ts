import type { LumiereSongInput, LumiereStage } from './lyricStage';
import { onPlayer, type PlayerState } from './player';
import { onLyricFont } from './lyricFont';
import { playbackPulse } from '../core/audioTap';
import { pixelKey, pixelOptions } from './pixelSettings';
import type { pixelWorld } from './pixelWorld';

export function createPixelStage(): LumiereStage {
  const root = document.createElement('div');
  root.className = 'lyrics-stage is-pixel';
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  let song: LumiereSongInput | null = null,
    state: PlayerState | null = null;
  let world: ReturnType<typeof pixelWorld> | undefined;
  let options = pixelOptions(),
    active = false,
    disposed = false,
    dirty = true;
  let frame = 0,
    anchor = 0,
    last = 0,
    clock = 0,
    epoch = 0;
  let off = () => {};
  function resize() {
    world?.resize(root.clientWidth, root.clientHeight);
    dirty = true;
  }
  const observer = new ResizeObserver(resize);
  function reset() {
    world?.invalidate();
    dirty = true;
  }
  function configure(e: Event) {
    if (e instanceof StorageEvent && e.key !== pixelKey) return;
    options = pixelOptions();
    dirty = true;
  }
  function clear() {
    cancelAnimationFrame(frame);
    world?.dispose();
    world = undefined;
    root.replaceChildren();
    root.classList.remove('is-painted', 'is-ready', 'is-content');
  }
  function fail(error: unknown) {
    console.warn('[像素旅途] 无法绘制', error);
    clear();
    root.classList.add('is-failed');
  }
  function tick(now: number) {
    if (!active || !world) return;
    frame = requestAnimationFrame(tick);
    if (!song || !state || document.hidden || !root.clientWidth || !root.clientHeight) return;
    const rate = state.playing && !state.loading ? state.rate : 0;
    const dt = now - last;
    if (!dirty && ((!rate && clock === state.positionMs) || dt < (reduced.matches ? 40 : 15))) return;
    const pos = state.positionMs + rate * Math.max(0, Math.min(260, now - anchor));
    const next = clock + dt * rate;
    clock = last && rate && Math.abs(next - pos) < 90 ? pos + (next - pos) * Math.exp(-dt * 0.016) : pos;
    last = now;
    dirty = false;
    try {
      world.draw(song, clock + song.lyricOffsetMs, options, rate ? (playbackPulse()?.level ?? 0) : 0, reduced.matches);
      if (!root.classList.contains('is-painted')) root.classList.add('is-ready', 'is-content', 'is-painted');
    } catch (error) {
      fail(error);
    }
  }
  async function start(id: number) {
    try {
      const { pixelWorld } = await import('./pixelWorld');
      if (!active || id !== epoch) return;
      const canvas = document.createElement('canvas');
      world = pixelWorld(canvas);
      root.replaceChildren(canvas);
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
    root.classList.remove('is-on', 'is-failed');
    clear();
  }
  const offFont = onLyricFont(reset);
  document.fonts.addEventListener('loadingdone', reset);
  reduced.addEventListener('change', reset);
  window.addEventListener(pixelKey, configure);
  window.addEventListener('storage', configure);
  return {
    root,
    setMode() {},
    setTheme() {},
    pulse() {},
    applyTextSettings: reset,
    setSong(input) {
      song = input;
      last = 0;
      dirty = true;
    },
    activate() {
      if (disposed || active) return;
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
      offFont();
      document.fonts.removeEventListener('loadingdone', reset);
      reduced.removeEventListener('change', reset);
      window.removeEventListener(pixelKey, configure);
      window.removeEventListener('storage', configure);
    },
  };
}
