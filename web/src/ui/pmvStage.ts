import type { LumiereSongInput, LumiereStage } from './lyricStage';
import { analysisForTrack, onPlayer, type PlayerState } from './player';
import { cachedAnalysis } from '../online/analysis';
import { onLyricFont } from './lyricFont';
import { pmvScore } from './pmvScore';
import { pmvFilm } from './pmvFilm';

export function createPmvStage(): LumiereStage & { update(clockMs: number): void } {
  const root = document.createElement('div');
  root.className = 'lyrics-stage is-pmv';
  const background = document.createElement('canvas');
  const canvas = document.createElement('canvas');
  canvas.style.cssText = 'position:absolute;inset:0';
  root.append(background, canvas);
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const live = document.documentElement.classList.contains('is-live-output');
  let song: LumiereSongInput | null = null, state: PlayerState | null = null;
  let film: ReturnType<typeof pmvFilm> | undefined, score: ReturnType<typeof pmvScore> | undefined;
  let active = false, dirty = true, ticket = 0, timer = 0, last = 0;
  let position = NaN, disposed = false;
  let off = () => {};
  function refresh() {
    dirty = true;
    film?.invalidate();
  }
  function resize() {
    const w = root.clientWidth, h = root.clientHeight;
    if (!w || !h) return;
    const scale = Math.min(window.devicePixelRatio || 1, Math.sqrt(3200000 / (w*h)));
    canvas.width = Math.max(1, Math.round(w*scale));
    canvas.height = Math.max(1, Math.round(h*scale));
    // The two layers share a camera, but text stays sharp at high DPI.
    const skyScale = Math.min(scale, Math.sqrt(1555200 / (w*h)));
    background.width = Math.max(1, Math.round(w*skyScale));
    background.height = Math.max(1, Math.round(h*skyScale));
    refresh();
  }
  const observer = new ResizeObserver(resize);
  function load() {
    const id = ++ticket;
    score = undefined;
    dirty = true;
    if (!active || !song) return;
    const input = song;
    const track = state?.track;
    const matched = track && input.trackKey === track.source + ':' + track.id ? track : null;
    const cached = matched ? cachedAnalysis(matched)?.analysis : undefined;
    score = pmvScore(input, cached);
    if (matched && !cached) {
      void analysisForTrack(matched).then(result => {
        if (ticket !== id || !result.analysis) return;
        score = pmvScore(input, result.analysis);
        refresh();
      }).catch(() => { /* The lyric clock remains usable without host analysis. */ });
    }
  }
  function update(clockMs: number) {
    if (!active || !state || !song || !score || !film || (!live && document.hidden)) return;
    if (!root.clientWidth || !root.clientHeight) return;
    const ms = clockMs + song.lyricOffsetMs;
    const now = performance.now();
    if (!dirty && (ms === position || now-last < (reduced.matches ? 32 : 9))) return;
    position = ms;
    last = now;
    dirty = false;
    try {
      film.draw(score, ms, reduced.matches);
      if (!root.classList.contains('is-painted')) root.classList.add('is-ready','is-content','is-painted');
    } catch (error) {
      console.warn('[分镜] 绘制失败', error);
      deactivate();
      root.classList.add('is-failed');
    }
  }
  function deactivate() {
    if (!active) return;
    active = false;
    ticket++;
    off();
    observer.disconnect();
    window.clearInterval(timer);
    film?.dispose();
    film = score = undefined;
    state = null;
    canvas.width = canvas.height = 1;
    background.width = background.height = 1;
    root.classList.remove('is-on','is-painted','is-content','is-ready');
  }
  const offFont = onLyricFont(refresh);
  reduced.addEventListener('change',refresh);
  document.fonts.addEventListener('loadingdone',refresh);
  return {
    root, update, setMode() {}, setTheme() {}, pulse() {}, applyTextSettings: refresh,
    setSong(s) {
      if (song === s) return;
      song = s;
      load();
      if (!s) root.classList.remove('is-painted','is-ready','is-content');
    },
    activate() {
      if (active || disposed) return;
      active = true;
      root.classList.remove('is-failed');
      root.classList.add('is-on');
      observer.observe(root);
      resize();
      film = pmvFilm(canvas, background, refresh);
      off = onPlayer(s => {
        const changedTrack = state?.track?.id !== s.track?.id || state?.track?.source !== s.track?.source;
        state = s;
        if (changedTrack) load();
      });
      if (!score) load();
      // A hidden browser source may not receive the lyrics page's animation frames.
      if (live) timer = window.setInterval(() => {
        if (state && document.hidden && performance.now()-last > 32) update(state.positionMs);
      }, 33);
    },
    deactivate,
    dispose() {
      disposed = true;
      deactivate();
      offFont();
      reduced.removeEventListener('change', refresh);
      document.fonts.removeEventListener('loadingdone',refresh);
      song = null;
    },
  };
}
