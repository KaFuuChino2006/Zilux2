/**
 * 歌词页「播放效果 · 唱片」包装层。
 *
 * 观感全部在 ui/vinylScene.ts 里（暖褐聆听室 + 33⅓ 转黑胶 + 黄铜唱臂 + 漂浮尘埃），
 * 这里只负责把场景接到应用上：
 *   - 用 playerState()/onPlayer() 的锚点时钟算出当前播放位置，交给场景逐帧驱动；
 *   - 从 playbackAnalyser 取低频能量，让唱片随音乐轻轻起伏；
 *   - 维护 .lyrics-stage 的样式契约（is-on / is-ready / is-content / is-painted），
 *     画布出像之后歌词页的 CSS 才会把 DOM 歌词藏起来；
 *   - 离场后延迟拆掉画布，避免来回切效果时反复创建/销毁。
 *
 * 和房间档一样：场景不依赖 WebGL，真有异常就给 root 挂 is-failed，
 * 歌词页的 CSS 会把 DOM 歌词放回来，不至于黑屏。
 */

import { playbackAnalyser } from '../core/audioTap';
import { getSettings } from '../core/settings';
import { lyricClockPositionMs, lyricClockRate, onPlayer, playerState } from './player';
import type { LumiereMode, LumiereSongInput } from './lyricStage';
import type { RoomLyricTint } from './roomScene';
import { createVinylScene } from './vinylScene';
import type { VinylScene, VinylSceneSong } from './vinylScene';
import { normalizeVinylSettings, vinylStyleSettings, type VinylStyleSettings } from './vinylSettings';
import { currentLyricBackgroundTint } from './lyricBackgroundTint';

/** 当前活着的唱片场景：设置面板改参数时直接推给它们（可能同时有歌词页舞台和面板预览）。 */
const liveScenes = new Set<VinylScene>();

/** 把观感参数推给所有正在跑的唱片场景（没有就什么都不做，下次创建会读持久值）。 */
export function applyVinylStyleSettings(settings?: VinylStyleSettings): void {
  const resolved = settings ? normalizeVinylSettings(settings) : vinylStyleSettings();
  for (const scene of liveScenes) scene.setStyle(resolved);
}

/** 上方「歌词颜色」数据的提供者（由 ui/lyrics.ts 注册，避免本模块反向依赖歌词页）。 */
let lyricTintProvider: (() => RoomLyricTint | null) | null = () => {
  const tint = currentLyricBackgroundTint();
  if (tint.mode === 'solid') {
    return { mode: 'solid', palette: ['#c9a068', '#e8d4ae', '#ffcf8a'] };
  }
  return { mode: tint.mode, palette: tint.palette };
};

/** 当前生效的「歌词颜色」（面板预览用）。 */
export function currentVinylLyricTint(): RoomLyricTint | null {
  return lyricTintProvider ? lyricTintProvider() : null;
}

/** 注册/注销「歌词颜色」提供者；歌词页模块启动时调一次即可。 */
export function setVinylLyricTintProvider(provider: (() => RoomLyricTint | null) | null): void {
  lyricTintProvider = provider;
  for (const scene of liveScenes) scene.setLyricTint(provider ? provider() : null);
}

export interface VinylStage {
  readonly root: HTMLDivElement;
  setMode(mode: LumiereMode): void;
  setSong(input: LumiereSongInput | null): void;
  activate(): void;
  deactivate(): void;
  dispose(): void;
  refreshAppearance(): void;
}

/**
 * 歌词页每来一次播放器状态更新都会重建一份 song 对象（onPlayer 是高频回调），
 * 但内容其实几乎不变。这里用签名挡掉重复的 setSong —— 场景重建歌词 DOM 不便宜，
 * 不挡住会让整机卡顿。
 */
/** 歌词正文摘要：同曲换源/补翻译时行数与首末时间可能不变，签名必须带上正文。 */
function lyricsTextDigest(lines: LumiereSongInput['lines']): string {
  if (lines.length === 0) return '0';
  let hash = 0x811c9dc5;
  for (const line of lines) {
    const text = `${line.text}\u0000${line.translation}`;
    for (let index = 0; index < text.length; index += 1) {
      hash ^= text.charCodeAt(index);
      hash = Math.imul(hash, 0x01000193) >>> 0;
    }
  }
  return `${lines.length}:${hash.toString(16)}`;
}

function songSignature(input: LumiereSongInput | null): string {
  if (!input) return '';
  const first = input.lines[0];
  const last = input.lines[input.lines.length - 1];
  return `${input.trackKey}|${input.title}|${input.artist}|${input.durationMs}|${input.lyricOffsetMs}|${input.lines.length}|${first?.timeMs ?? 0}|${last?.timeMs ?? 0}|${input.coverUrl ?? ''}|${lyricsTextDigest(input.lines)}`;
}

/** 把歌词导出的数据结构转成场景输入（结构一致，只是把类型换成场景自己的）。 */
function toSceneSong(input: LumiereSongInput): VinylSceneSong {
  return {
    trackKey: input.trackKey,
    title: input.title,
    artist: input.artist,
    album: input.album,
    coverUrl: input.coverUrl ?? '',
    durationMs: input.durationMs,
    lyricOffsetMs: Number.isFinite(input.lyricOffsetMs) ? input.lyricOffsetMs : 0,
    lines: input.lines,
  };
}

export function createVinylStage(): VinylStage {
  const root = document.createElement('div');
  root.className = 'lyrics-stage is-vinyl';

  let disposed = false;
  let active = false;
  let mode: LumiereMode = 'off';
  let song: LumiereSongInput | null = null;
  let songKey = '';
  let scene: VinylScene | null = null;
  let raf = 0;
  let teardownTimer = 0;
  let painted = false;

  /* ── 播放时钟 / 音频 ──────────────────────────────────────── */

  let anchorMs = 0;
  let anchorAt = 0;
  let playing = false;
  let playbackRate = 1;
  let analyser: AnalyserNode | null = null;
  let freq: Uint8Array<ArrayBuffer> | null = null;

  const syncPlayer = (): void => {
    const state = playerState();
    anchorMs = lyricClockPositionMs();
    anchorAt = performance.now();
    playing = state.playing;
    playbackRate = lyricClockRate();
  };

  const unsubscribe = onPlayer(() => {
    syncPlayer();
  });

  const updateAudio = (): number => {
    // 「视觉随音乐」关闭：不读频谱，场景保持静态（能量恒 0）。
    if (!getSettings().playback.audioReactive) return 0;
    try {
      if (!analyser) analyser = playbackAnalyser();
      if (!analyser) return 0;
      if (!freq || freq.length !== analyser.frequencyBinCount) {
        freq = new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount));
      }
      analyser.getByteFrequencyData(freq);
      let sum = 0;
      const upto = Math.max(1, Math.floor(freq.length * 0.12));
      for (let i = 0; i < upto; i += 1) sum += freq[i] ?? 0;
      return sum / upto / 255;
    } catch {
      return 0;
    }
  };

  /* ── 场景生命周期 ─────────────────────────────────────────── */

  const buildScene = (): void => {
    if (scene || disposed) return;
    try {
      scene = createVinylScene({
        style: vinylStyleSettings(),
        onPainted: () => {
          if (painted || disposed) return;
          painted = true;
          root.classList.add('is-ready', 'is-painted');
          if ((song?.lines.length ?? 0) > 0) root.classList.add('is-content');
        },
      });
      root.appendChild(scene.root);
      liveScenes.add(scene);
      scene.resize();
      scene.setSong(song ? toSceneSong(song) : null);
      if (lyricTintProvider) scene.setLyricTint(lyricTintProvider());
      root.classList.remove('is-failed');
    } catch (error) {
      scene = null;
      root.classList.add('is-failed');
      console.error('[vinyl] 场景创建失败', error);
    }
  };

  const teardownScene = (): void => {
    if (!scene) return;
    liveScenes.delete(scene);
    scene.dispose();
    scene = null;
    painted = false;
    root.classList.remove('is-ready', 'is-content', 'is-painted');
  };

  /** 离场时撤销歌词页的透明覆盖类；若已有别的激活舞台接管，则保留它的状态。 */
  const releasePageTransparency = (view: HTMLElement | null): void => {
    if (view && !view.querySelector('.lyrics-stage.is-on.is-lyric-transparent')) {
      view.classList.remove('is-lyric-transparent');
    }
  };

  /* ── 每帧 ─────────────────────────────────────────────────── */

  let frameFailure: unknown = null;

  const renderFrame = (): void => {
    if (!active || disposed || !scene) return;
    const now = performance.now();
    const rawPosition = anchorMs + (playing ? (now - anchorAt) * playbackRate : 0);
    const positionMs = Number.isFinite(rawPosition) ? Math.max(0, rawPosition) : 0;
    // 单帧异常不能让整条 rAF 链停掉：一旦抛错，画布就永久冻在那一帧。
    try {
      const energy = updateAudio();
      scene.update(positionMs, playing, energy);
      if (lyricTintProvider) scene.setLyricTint(lyricTintProvider());
    } catch (error) {
      if (frameFailure !== error) {
        frameFailure = error;
        console.error('[vinyl] 帧更新失败', error);
        (window as unknown as { __vinylFrameError?: string }).__vinylFrameError = String(
          (error as Error)?.stack ?? error,
        );
      }
    }
    raf = window.requestAnimationFrame(() => {
      renderFrame();
    });
  };

  /* ── 对外接口 ─────────────────────────────────────────────── */

  return {
    root,

    setMode(next: LumiereMode): void {
      mode = next;
    },

    setSong(input: LumiereSongInput | null): void {
      const nextKey = songSignature(input);
      if (nextKey === songKey) {
        song = input;
        return;
      }
      songKey = nextKey;
      song = input;
      root.classList.toggle('is-content', (input?.lines.length ?? 0) > 0);
      if (scene) scene.setSong(input ? toSceneSong(input) : null);
    },

    activate(): void {
      if (disposed) return;
      if (teardownTimer) {
        window.clearTimeout(teardownTimer);
        teardownTimer = 0;
      }
      if (active) return;
      active = true;
      root.classList.add('is-on');
      buildScene();
      syncPlayer();
      if (!raf) {
        raf = window.requestAnimationFrame(() => {
          renderFrame();
        });
      }
    },

    deactivate(): void {
      if (!active) return;
      active = false;
      root.classList.remove('is-on');
      releasePageTransparency(root.closest<HTMLElement>('.lyrics-view'));
      if (raf) {
        window.cancelAnimationFrame(raf);
        raf = 0;
      }
      if (teardownTimer) window.clearTimeout(teardownTimer);
      teardownTimer = window.setTimeout(() => {
        teardownTimer = 0;
        if (active || disposed) return;
        teardownScene();
      }, 700);
    },

    dispose(): void {
      const view = root.closest<HTMLElement>('.lyrics-view');
      disposed = true;
      unsubscribe();
      if (teardownTimer) window.clearTimeout(teardownTimer);
      teardownTimer = 0;
      if (raf) window.cancelAnimationFrame(raf);
      raf = 0;
      teardownScene();
      void mode;
      root.remove();
      releasePageTransparency(view);
    },

    refreshAppearance(): void {
      applyVinylStyleSettings();
    },
  };
}
