import type { LumiereSongInput, LumiereStage, StageTheme } from '../lyricStage';
import { lyricClockPositionMs, lyricClockRate, onPlayer } from '../player';
import { kineticClock } from '../kineticFocus';
import { onLyricFont } from '../lyricFont';
import { isLyricEffectTransparent } from '../lyricTransparency';
import { inkflightScene } from './scene';
import { inkflightKey, inkflightSettings } from './settings';

export function createInkflightStage(): LumiereStage {
  const root = document.createElement('div');
  root.className = 'lyrics-stage is-inkflight';
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const live = document.documentElement.classList.contains('is-live-output');
  let song: LumiereSongInput | null = null;
  let scene: ReturnType<typeof inkflightScene> | undefined;
  let options = inkflightSettings();
  let palette: string[] | null = null;
  let disposed = false, frame = 0, timer = 0, last = 0, position = NaN;
  let playing = false, unsubscribe: (() => void) | undefined;

  function resize() { scene?.resize(root.clientWidth, root.clientHeight); }
  const observer = new ResizeObserver(resize);
  function refresh() {
    options = inkflightSettings();
    scene?.invalidate();
  }
  function storage(event: StorageEvent) {
    if (!event.key || event.key === inkflightKey) refresh();
  }
  function deactivate() {
    cancelAnimationFrame(frame);
    window.clearInterval(timer);
    unsubscribe?.();
    unsubscribe = undefined;
    last = 0;
    observer.disconnect();
    scene?.dispose();
    scene = undefined;
    root.replaceChildren();
    root.classList.remove('is-on', 'is-painted', 'is-content', 'is-ready', 'is-paper', 'is-lyric-transparent');
  }
  function fail(error: unknown) {
    deactivate();
    root.classList.add('is-failed');
    console.warn('[浮光手迹] 画面加载失败', error);
  }
  function paint(now: number) {
    if (!scene || !song || (!live && document.hidden)) return;
    // Use the same audible deck and offset as the lyrics page, including seeks,
    // rate changes and the externally supplied clock in a background window.
    const measured = lyricClockPositionMs() + song.lyricOffsetMs;
    if (!scene.needsFrame() && ((!playing && measured === position) || now - last < 5 ||
        (!live && document.getElementById('inkflight-settings')))) return;
    if (!root.clientWidth || !root.clientHeight) return;
    const ms = kineticClock(position, measured, last ? now - last : 0, playing ? lyricClockRate() : 0);
    try {
      root.classList.toggle('is-lyric-transparent', isLyricEffectTransparent('inkflight'));
      scene.draw(song, ms, options, reduced.matches);
      last = now;
      position = ms;
      if (!root.classList.contains('is-painted')) root.classList.add('is-painted', 'is-content', 'is-ready');
    } catch (error) { fail(error); }
  }
  function tick(now: number) {
    if (!scene) return;
    frame = requestAnimationFrame(tick);
    paint(now);
  }
  const offFont = onLyricFont(refresh);
  document.fonts.addEventListener('loadingdone', refresh);
  reduced.addEventListener('change', refresh);
  window.addEventListener('storage', storage);
  window.addEventListener(inkflightKey, refresh);

  return {
    root, setMode() {}, pulse() {}, applyTextSettings: refresh,
    setTheme(_theme: StageTheme, nextPalette?: string[] | null) {
      palette = nextPalette ? [...nextPalette] : null;
      scene?.setPalette(palette);
    },
    setSong(input) {
      if (song === input) return;
      song = input;
      last = 0;
      position = NaN;
      scene?.invalidate();
      if (!song) root.classList.remove('is-painted', 'is-content', 'is-ready');
    },
    activate() {
      if (scene || disposed) return;
      try {
        const canvas = document.createElement('canvas');
        scene = inkflightScene(canvas);
        scene.setPalette(palette);
        root.replaceChildren(canvas);
        root.classList.remove('is-failed');
        root.classList.add('is-on');
        refresh();
        resize();
        observer.observe(root);
        unsubscribe = onPlayer(state => {
          const active = state.playing && !state.loading;
          if (playing !== active) last = 0;
          playing = active;
        });
        frame = requestAnimationFrame(tick);
        if (live) timer = window.setInterval(() => {
          const now = performance.now();
          if (now - last >= 32) paint(now);
        }, 33);
      } catch (error) { fail(error); }
    },
    deactivate,
    dispose() {
      disposed = true;
      deactivate();
      song = null;
      offFont();
      document.fonts.removeEventListener('loadingdone', refresh);
      reduced.removeEventListener('change', refresh);
      window.removeEventListener('storage', storage);
      window.removeEventListener(inkflightKey, refresh);
    },
  };
}
