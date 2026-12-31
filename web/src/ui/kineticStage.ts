import { onLyricFont } from './lyricFont';
import type { LumiereSongInput, LumiereStage } from './lyricStage';
import { onPlayer, type PlayerState } from './player';
import { coverColorsOf, coverColorsOfUrl, type CoverColors } from './coverColors';
import { kineticScene } from './kineticScene';
import { kineticClock } from './kineticFocus';
import { kineticKey, kineticSettings } from './kineticSettings';
import { isLyricEffectTransparent, onLyricEffectTransparency } from './lyricTransparency';

export function createKineticStage(): LumiereStage {
  const root = document.createElement('div');
  root.className = 'lyrics-stage is-kinetic';
  const quiet = matchMedia('(prefers-reduced-motion: reduce)');
  const live = document.documentElement.classList.contains('is-live-output');
  let song: LumiereSongInput | null = null;
  let state: PlayerState | null = null;
  let scene: ReturnType<typeof kineticScene> | undefined;
  let active = false,
    disposed = false,
    dirty = true;
  let anchor = 0,
    frame = 0,
    timer = 0,
    last = 0,
    clock = 0;
  let options = kineticSettings();
  let cover: CoverColors | null = null,
    coverUrl = '',
    coverTicket = 0;
  let unsubscribe = () => {};
  let width = 0,
    height = 0;
  const resize = () => {
    width = root.clientWidth;
    height = root.clientHeight;
    scene?.resize(width, height, 1);
    dirty = true;
  };
  const observer = new ResizeObserver(resize);
  const refresh = () => {
    options = kineticSettings();
    root.classList.toggle('is-lyric-transparent', isLyricEffectTransparent('kinetic'));
    ensureCover();
    scene?.invalidate();
    dirty = true;
  };
  function ensureCover() {
    if (options.palette !== 9) return;
    const track = state?.track;
    const url = song?.coverUrl || track?.cover || '';
    if (!url) {
      cover = null;
      coverUrl = '';
      return;
    }
    if (url === coverUrl) return;
    coverUrl = url;
    const ticket = ++coverTicket;
    const load = track?.cover === url ? coverColorsOf(track) : coverColorsOfUrl(url);
    void load.then((colors) => {
      if (disposed || ticket !== coverTicket) return;
      cover = colors;
      scene?.invalidate();
      dirty = true;
    }).catch(() => {
      if (!disposed && ticket === coverTicket) cover = null;
    });
  }
  function storage(e: StorageEvent) {
    if (!e.key || e.key === kineticKey) refresh();
  }
  const offFont = onLyricFont(refresh);
  const offTransparency = onLyricEffectTransparency((id) => {
    if (id === 'kinetic') refresh();
  });
  function deactivate() {
    active = false;
    cover = null;
    coverUrl = '';
    coverTicket++;
    unsubscribe();
    unsubscribe = () => {};
    observer.disconnect();
    cancelAnimationFrame(frame);
    window.clearInterval(timer);
    scene?.dispose();
    scene = undefined;
    state = null;
    root.replaceChildren();
    root.classList.remove('is-on', 'is-painted', 'is-ready', 'is-content');
  }
  function fail(error: unknown) {
    console.warn('[跃格] 无法绘制歌词', error);
    deactivate();
    root.classList.add('is-failed');
  }
  function paint(now: number) {
    if (!active || !scene || !song || !state || (!live && document.hidden)) return;
    const speed = state.playing && !state.loading ? state.rate : 0;
    const dt = now - last;
    if (!dirty && (dt < 5 || (!speed && state.positionMs === clock))) return;
    if (!width || !height) return;
    // The settings preview has its own renderer. Don't render the same animation
    // a second time at full rate underneath the modal.
    if (!live && !dirty && document.getElementById('kinetic-settings')) return;
    const measured = state.positionMs + speed * Math.min(260, Math.max(0, now - anchor));
    clock = kineticClock(clock, measured, last ? dt : 0, speed);
    last = now;
    dirty = false;
    try {
      scene.draw(song, clock + song.lyricOffsetMs, options, quiet.matches, options.palette === 9 ? cover : null);
      if (!root.classList.contains('is-painted')) root.classList.add('is-painted', 'is-ready', 'is-content');
    } catch (error) {
      fail(error);
    }
  }
  function tick(now: number) {
    if (!active) return;
    frame = requestAnimationFrame(tick);
    paint(now);
  }
  document.fonts.addEventListener('loadingdone', refresh);
  quiet.addEventListener('change', refresh);
  window.addEventListener(kineticKey, refresh);
  window.addEventListener('storage', storage);
  return {
    root,
    setMode() {},
    setTheme() {},
    pulse() {},
    applyTextSettings: refresh,
    setSong(input) {
      song = input;
      cover = null;
      coverUrl = '';
      coverTicket++;
      dirty = true;
      last = 0;
      ensureCover();
    },
    activate() {
      if (active || disposed) return;
      try {
        const canvas = document.createElement('canvas');
        scene = kineticScene(canvas);
        root.replaceChildren(canvas);
        root.classList.remove('is-failed');
        root.classList.add('is-on');
        active = true;
        last = 0;
        refresh();
        resize();
        observer.observe(root);
        unsubscribe = onPlayer((s) => {
          if (!state || state.positionMs !== s.positionMs || state.playing !== s.playing || state.loading !== s.loading)
            anchor = performance.now();
          state = s;
          ensureCover();
        });
        if (live)
          timer = window.setInterval(() => {
            if (performance.now() - last > 32) paint(performance.now());
          }, 33);
        frame = requestAnimationFrame(tick);
      } catch (error) {
        fail(error);
      }
    },
    deactivate,
    dispose() {
      disposed = true;
      deactivate();
      offFont();
      offTransparency();
      document.fonts.removeEventListener('loadingdone', refresh);
      quiet.removeEventListener('change', refresh);
      window.removeEventListener(kineticKey, refresh);
      window.removeEventListener('storage', storage);
    },
  };
}
