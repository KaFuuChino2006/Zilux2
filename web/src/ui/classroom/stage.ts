import type { LyricEffectFrame } from '../lyricEffectRegistry';
import type { LumiereStage } from '../lyricStage';
import { isLyricEffectTransparent } from '../lyricTransparency';
import { classroomScene } from './scene';
import { settings, settingsKey } from './settings';
import './style.css';

export function createClassroomStage(): LumiereStage & { update(frame: LyricEffectFrame): void } {
  const root = document.createElement('div');
  root.className = 'lyrics-stage is-classroom';
  const canvas = document.createElement('canvas');
  root.append(canvas);
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  let scene: ReturnType<typeof classroomScene> | undefined;
  let options = settings();
  let lastTime = NaN, lastSong: LyricEffectFrame['timedSong'] = null;
  const refresh = () => {
    options = settings();
    scene?.invalidate();
  };
  const storage = (e: StorageEvent) => { if (!e.key || e.key === settingsKey) refresh(); };
  const resize = () => scene?.resize(root.clientWidth, root.clientHeight);
  const observer = new ResizeObserver(resize);

  function deactivate() {
    observer.disconnect();
    window.removeEventListener(settingsKey, refresh);
    window.removeEventListener('storage', storage);
    document.fonts.removeEventListener('loadingdone', refresh);
    reduced.removeEventListener('change', refresh);
    scene?.dispose();
    scene = undefined;
    lastSong = null;
    root.classList.remove('is-on', 'is-ready', 'is-content', 'is-painted', 'is-lyric-transparent');
  }

  return {
    root, setMode() {}, setTheme() {}, setSong() {}, pulse() {}, applyTextSettings: refresh,
    activate() {
      if (scene) return;
      scene = classroomScene(canvas);
      root.classList.remove('is-failed');
      root.classList.add('is-on');
      refresh();
      resize();
      observer.observe(root);
      window.addEventListener(settingsKey, refresh);
      window.addEventListener('storage', storage);
      document.fonts.addEventListener('loadingdone', refresh);
      reduced.addEventListener('change', refresh);
    },
    update(f) {
      if (!scene || !root.clientWidth || !root.clientHeight) return;
      if (!f.timedSong || !f.timedLines) {
        lastSong = null;
        root.classList.remove('is-ready', 'is-content', 'is-painted');
        return;
      }
      const ms = (f.playing && !f.external ? f.displayPositionMs : f.statePositionMs) + f.offsetMs;
      const transparent = isLyricEffectTransparent('classroom');
      if (!scene.needsFrame() && lastSong === f.timedSong && lastTime === ms &&
          root.classList.contains('is-lyric-transparent') === transparent) return;
      try {
        scene.draw(f.timedSong, ms, options, reduced.matches);
        lastSong = f.timedSong;
        lastTime = ms;
        root.classList.toggle('is-lyric-transparent', transparent);
        if (!root.classList.contains('is-painted')) root.classList.add('is-ready', 'is-content', 'is-painted');
      } catch (error) {
        deactivate();
        root.classList.add('is-failed');
        console.warn('[放学以后] 黑板绘制失败', error);
      }
    },
    deactivate,
    dispose() { deactivate(); root.remove(); },
  };
}
