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
    livePump = 0,
    lastRafAt = 0,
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
    frame = 0;
    world?.dispose();
    world = undefined;
    root.replaceChildren();
    root.classList.remove('is-painted', 'is-ready', 'is-content');
  }
  function fail(error: unknown) {
    console.warn('[像素旅途] 无法绘制', error);
    // 与主动切换走同一条清理路径：停泵、退订、释放上下文并把 active 归零。
    // 这样首帧重试或手动重试可以重新 activate，不会留下一个 33ms 空转的定时器。
    deactivate();
    root.classList.add('is-failed');
  }
  function drawFrame(now: number) {
    if (!active || !world) return;
    // OBS 的透明窗/浏览器源经常被主窗口或游戏遮住。Chromium 会因此暂停或压低 rAF，
    // 但直播抓取仍需要连续画面；输出端不再按 document.hidden 自我停帧，而由活泵补帧。
    const canSleep = !document.documentElement.classList.contains('is-live-output');
    if (!song || !state || (canSleep && document.hidden) || !root.clientWidth || !root.clientHeight) return;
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
  function tick(now: number) {
    if (!active || !world) return;
    frame = requestAnimationFrame(tick);
    lastRafAt = performance.now();
    drawFrame(now);
  }
  function liveTick() {
    const now = performance.now();
    // rAF 正常时让浏览器自己控帧；只有窗口被遮挡而降频时才由 output 的 30Hz 泵接手。
    if (now - lastRafAt < 34) return;
    drawFrame(now);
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
    active = false;
    epoch++;
    window.clearInterval(livePump);
    livePump = 0;
    off();
    off = () => {};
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
      if (document.documentElement.classList.contains('is-live-output')) livePump = window.setInterval(liveTick, 33);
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
