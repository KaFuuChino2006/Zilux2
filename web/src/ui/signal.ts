import type { LumiereSongInput, LumiereStage } from './lyricStage';
import { onPlayer, type PlayerState } from './player';
import { onLyricFont } from './lyricFont';
import { playbackPulse } from '../core/audioTap';
import { signalKey, signalOptions } from './signalSettings';
import { signalScore } from './signalScore';
import { coverColorsOf, coverColorsOfUrl, type CoverColors } from './coverColors';
import type { SignalWorld } from './signalWorld';

export function createSignalStage(): LumiereStage {
  const root = document.createElement('div');
  root.className = 'lyrics-stage is-signal';
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  let song: LumiereSongInput | null = null,
    state: PlayerState | null = null;
  let score: ReturnType<typeof signalScore> | null = null,
    world: SignalWorld | null = null;
  let active = false,
    disposed = false,
    dirty = true,
    anchor = 0,
    last = 0,
    clock = 0,
    frame = 0,
    release = 0,
    pump = 0,
    lastFrame = 0;
  let load: AbortController | null = null;
  let settings = signalOptions();
  let cover: CoverColors | null = null, coverKey = '';
  function updateCover() {
    const track = state?.track;
    const url = track?.cover || song?.coverUrl;
    const key = settings.followCover && !settings.randomPalette && url && song ? song.trackKey + '|' + url : '';
    if (key === coverKey) return;
    coverKey = key;
    cover = null;
    dirty = true;
    if (!key) return;
    const loadColors = track?.cover ? coverColorsOf(track) : coverColorsOfUrl(url);
    void loadColors.then((colors) => {
      if (disposed || key !== coverKey) return;
      cover = colors;
      dirty = true;
    }).catch(() => {});
  }
  let off = () => {};
  const live = document.documentElement.classList.contains('is-live-output');
  const resize = () => {
    world?.resize();
    dirty = true;
  };
  const observer = new ResizeObserver(resize);
  const configure = (e?: Event) => {
    if (e instanceof StorageEvent && e.key !== signalKey) return;
    if (!e || e.type === signalKey || e.type === 'storage') {
      settings = signalOptions();
      if (active) updateCover();
    }
    score = null;
    dirty = true;
  };
  const offFont = onLyricFont(() => configure());
  window.addEventListener(signalKey, configure);
  window.addEventListener('storage', configure);
  document.fonts.addEventListener('loadingdone', configure);
  reduced.addEventListener('change', configure);
  function clear() {
    world?.dispose();
    world = null;
    root.replaceChildren();
    root.classList.remove('is-ready', 'is-painted', 'is-content');
  }
  function deactivate() {
    if (!active) return;
    active = false;
    load?.abort();
    load = null;
    cancelAnimationFrame(frame);
    window.clearInterval(pump);
    observer.disconnect();
    off();
    off = () => {};
    root.classList.remove('is-on', 'is-failed');
    release = window.setTimeout(clear, 760);
  }
  function fail(error: unknown) {
    console.warn('[失真频道] 舞台加载失败', error);
    deactivate();
    clearTimeout(release);
    clear();
    root.classList.add('is-failed');
  }
  function draw(now: number) {
    if (
      !active ||
      !world ||
      !song ||
      !state ||
      (!live && document.hidden) ||
      !root.clientWidth ||
      !root.clientHeight
    )
      return;
    const rate = state.playing && !state.loading ? state.rate : 0;
    const dt = last ? now - last : 0;
    if (!dirty && !world.needsFrame() && ((!rate && clock === state.positionMs) || dt < 10)) return;
    const pos = state.positionMs + rate * Math.max(0, Math.min(260, now - anchor));
    const predict = clock + dt * rate;
    clock =
      last && rate && Math.abs(pos - predict) < 105
        ? predict + (pos - predict) * (1 - Math.exp(-dt * 0.012))
        : pos;
    last = now;
    dirty = false;
    try {
      score ??= signalScore(song, settings, reduced.matches);
      const pulse = rate ? playbackPulse() : null;
      world.draw(score(clock, pulse ? Math.max(pulse.low, pulse.level * 0.55) : 0, cover));
      if (!root.classList.contains('is-painted')) root.classList.add('is-ready', 'is-content', 'is-painted');
    } catch (error) {
      fail(error);
    }
  }
  function tick(now: number) {
    if (!active || !world) return;
    frame = requestAnimationFrame(tick);
    lastFrame = performance.now();
    draw(now);
  }
  async function start(job: AbortController) {
    try {
      if (!world) {
        const { createSignalWorld } = await import('./signalWorld.js');
        if (job.signal.aborted) return;
        const canvas = document.createElement('canvas');
        const scene = await createSignalWorld(root, canvas, job.signal);
        if (job.signal.aborted) {
          scene.dispose();
          return;
        }
        world = scene;
        canvas.addEventListener('webglcontextlost', () => {
          if (active && world === scene) fail('WebGL context lost');
        });
        root.replaceChildren(canvas);
      }
      resize();
      last = 0;
      frame = requestAnimationFrame(tick);
      if (live)
        pump = window.setInterval(() => {
          const now = performance.now();
          if (now - lastFrame >= 34) draw(now);
        }, 33);
    } catch (error) {
      if (!job.signal.aborted) fail(error);
    }
  }
  return {
    root,
    setMode() {},
    setTheme() {},
    applyTextSettings: configure,
    pulse() {},
    setSong(input) {
      song = input;
      if (active) updateCover();
      last = 0;
      configure();
    },
    activate() {
      if (active || disposed) return;
      clearTimeout(release);
      active = true;
      root.classList.add('is-on');
      root.classList.remove('is-failed');
      observer.observe(root);
      off = onPlayer((s) => {
        if (state?.playing !== s.playing || state?.loading !== s.loading) dirty = true;
        const changed = state?.track?.cover !== s.track?.cover;
        state = s;
        if (changed) updateCover();
        anchor = performance.now();
      });
      updateCover();
      load = new AbortController();
      void start(load);
    },
    deactivate,
    dispose() {
      disposed = true;
      deactivate();
      clearTimeout(release);
      clear();
      offFont();
      window.removeEventListener(signalKey, configure);
      window.removeEventListener('storage', configure);
      document.fonts.removeEventListener('loadingdone', configure);
      reduced.removeEventListener('change', configure);
    },
  };
}
