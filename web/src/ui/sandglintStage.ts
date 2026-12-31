import { colors, read, storageKey, type Settings } from './sandglint/settings';
import { createControls, glyphCamera } from './sandglint/camera';
import { createDirector } from './sandglint/director';
import type { LumiereSongInput } from './lyricStage';
import type { CoverColors } from './coverColors';
import { onLyricFont } from './lyricFont';
import { isLyricEffectTransparent, onLyricEffectTransparency } from './lyricTransparency';
import '../styles/lyricTransparencyE.css';
import { compileScore, createLettering } from './sandglint/score';
import type { createRenderer } from './sandglint/render';

type Lines = LumiereSongInput['lines'];
type SandglintRenderer = Awaited<ReturnType<typeof createRenderer>>;
/** How long a manual gesture in follow mode holds the camera before auto resumes. */
const MANUAL_HOLD_MS = 2600;

/**
 * The shader programs take about half a second to link and the atlas/context
 * belong to the page rather than one lyrics-view instance. Keep one renderer
 * alive so turning the effect off/on or reopening the lyrics reuses it.
 */
type RendererCache = {
  canvas: HTMLCanvasElement;
  renderer?: SandglintRenderer;
  loading?: Promise<SandglintRenderer>;
  generation: number;
};
function createCache(): RendererCache {
  return { canvas: document.createElement('canvas'), generation: 0 };
}
const mainCache = createCache();

function loadRenderer(cache: RendererCache) {
  if (cache.renderer) return Promise.resolve(cache.renderer);
  if (cache.loading) return cache.loading;
  const generation = cache.generation;
  const canvas = cache.canvas;
  const loading = import('./sandglint/render')
    .then(({ createRenderer }) => createRenderer(canvas))
    .then(
      (next) => {
        if (cache.loading === loading) cache.loading = undefined;
        if (cache.generation !== generation || cache.canvas !== canvas) {
          next.dispose();
          throw Error('流麻闪粉渲染器已过期');
        }
        cache.renderer = next;
        return next;
      },
      (error) => {
        if (cache.loading === loading) cache.loading = undefined;
        throw error;
      },
    );
  cache.loading = loading;
  return loading;
}

// Compile the shader set after the home page settles, so the first time the
// user opens lyrics the sandglint renderer is already waiting in the cache.
let prewarmQueued = false;
function queuePrewarm() {
  if (prewarmQueued) return;
  prewarmQueued = true;
  const begin = () => {
    let mode = '';
    try {
      mode = localStorage.getItem('zilux2.lumiere') ?? '';
    } catch {
      return;
    }
    if (mode === 'sandglint' && !mainCache.renderer && !mainCache.loading) void loadRenderer(mainCache).catch(() => {});
  };
  window.setTimeout(() => {
    const idle = (window as Window & { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number })
      .requestIdleCallback;
    if (idle) idle(begin, { timeout: 1500 });
    else begin();
  }, 500);
}
if (document.readyState === 'complete') queuePrewarm();
else window.addEventListener('load', queuePrewarm, { once: true });

export function createSandglintStage(draft?: Settings, cameraChanged?: () => void) {
  const settings = draft ?? read();
  const root = document.createElement('div');
  root.className = 'lyrics-stage is-sandglint';
  // The main lyrics renderer is shared across closing/reopening the view. Every
  // settings preview owns a separate canvas/renderer so it can run beside it.
  const cache = draft ? createCache() : mainCache;
  const canvas = cache.canvas;
  root.append(canvas);
  const director = createDirector();
  let auto = settings.cameraMode === 1;
  let manualAuto = false;
  let holdUntil = 0;
  let controls!: ReturnType<typeof createControls>;
  controls = createControls(
    canvas,
    settings,
    cameraChanged,
    () => {
      if (!auto) return;
      if (!manualAuto) {
        manualAuto = true;
        controls.takeover(
          director.pose() ?? {
            yaw: settings.yaw,
            tilt: settings.tilt,
            zoom: settings.zoom,
            panX: 0,
            panY: 0,
            roll: 0,
          },
        );
      }
      holdUntil = performance.now() + MANUAL_HOLD_MS;
    },
    () => {
      if (!auto) return;
      manualAuto = false;
      holdUntil = 0;
      controls.cancel();
      director.reset();
      redraw = true;
    },
  );
  const lettering = createLettering();
  let palette = colors(settings, null);
  let cover: CoverColors | null = null;
  let signature = '',
    layout = '',
    redraw = true;
  function syncSettings() {
    const next = [
      settings.placement,
      settings.width,
      settings.height,
      settings.size,
      settings.font,
      settings.weight,
      settings.spacing,
      settings.rows,
      settings.tracking,
      settings.entry,
      settings.gather,
      settings.motion,
      settings.fade,
      settings.stretch,
      settings.sentence,
      settings.sentenceTilt,
      settings.sentenceTime,
      settings.release,
      settings.hold,
    ].join('/');
    if (next !== layout) {
      layout = next;
      lettering.clear();
    }
    const nextAuto = settings.cameraMode === 1;
    if (nextAuto !== auto) {
      auto = nextAuto;
      manualAuto = false;
      holdUntil = 0;
      director.reset();
      controls.cancel();
    }
    controls.sync();
    root.classList.toggle('is-free', !!settings.free);
    palette = colors(settings, cover);
    redraw = true;
  }
  syncSettings();
  // 透明背景：舞台根节点与设置面板预览宿主（.ts-preview-stage）同时切换类名，
  // 画布本身的 alpha 由 renderer 每帧读取同一标志决定；切换时强制重绘一帧。
  let transparent = false;
  let transparencyHost: Element | null = null;
  let transparencyView: Element | null = null;
  // 直播舞台外层 .lyrics-view 也挂透明标记：只在真实歌词舞台（存在 .lyrics-view
  // 祖先）且舞台激活（is-on）时生效；设置面板预览没有该祖先。
  function syncTransparencyView(on: boolean) {
    const view = root.parentElement?.closest('.lyrics-view') ?? null;
    if (view !== transparencyView) {
      if (transparencyView?.classList.contains('is-sandglint')) transparencyView.classList.remove('is-lyric-transparent');
      transparencyView = view;
    }
    if (view) view.classList.toggle('is-lyric-transparent', on && root.classList.contains('is-on'));
  }
  function syncTransparency() {
    const on = isLyricEffectTransparent('sandglint');
    const host = root.parentElement?.closest('.ts-preview-stage') ?? null;
    const changed = on !== transparent || host !== transparencyHost;
    if (changed) {
      if (transparencyHost && transparencyHost !== host) transparencyHost.classList.remove('is-lyric-transparent');
      root.classList.toggle('is-lyric-transparent', on);
      if (host) host.classList.toggle('is-lyric-transparent', on);
    }
    transparent = on;
    transparencyHost = host;
    syncTransparencyView(on);
    return changed;
  }
  syncTransparency();
  const offTransparency = onLyricEffectTransparency((id) => {
    if (id !== 'sandglint') return;
    redraw = true;
  });
  function reload(e: Event) {
    if (e instanceof StorageEvent && e.key !== storageKey) return;
    Object.assign(settings, read());
    syncSettings();
  }
  if (!draft) {
    window.addEventListener(storageKey, reload);
    window.addEventListener('storage', reload);
  }
  let renderer: SandglintRenderer | undefined;
  let active = false,
    alive = true,
    dirty = true;
  let source: Lines | undefined,
    offset = -1,
    lastTitle = '';
  let score: ReturnType<typeof compileScore> = [];
  let prev = -1,
    nextDraw = 0,
    lastDraw = 0,
    stamp = 0,
    lastPosition = NaN;
  function invalidate() {
    lettering.clear();
    dirty = true;
  }
  const off = onLyricFont(invalidate);
  document.fonts.addEventListener('loadingdone', invalidate);
  function start() {
    if (!alive || !active) return;
    const generation = cache.generation;
    loadRenderer(cache).then(
      (next) => {
        if (!alive || !active || cache.generation !== generation || cache.canvas !== canvas) return;
        renderer = next;
        root.classList.remove('is-failed');
        invalidate();
      },
      (error) => {
        if (!alive || !active || cache.generation !== generation) return;
        console.error('流麻闪粉初始化失败', error);
        root.classList.add('is-failed');
      },
    );
  }
  const lose = (e: Event) => {
    e.preventDefault();
    renderer = undefined;
    cache.renderer = undefined;
    cache.loading = undefined;
    cache.generation++;
    root.classList.remove('is-on', 'is-painted', 'is-ready', 'is-content');
  };
  const restore = () => {
    if (active) void start();
  };
  canvas.addEventListener('webglcontextlost', lose);
  canvas.addEventListener('webglcontextrestored', restore);
  function update(
    ms: number,
    playing: boolean,
    lines: Lines | undefined,
    first: number,
    title: string,
    album: CoverColors | null = null,
    _pulse?: number,
    external = false,
  ) {
    if (!active || !renderer || !root.clientWidth || !root.clientHeight || document.hidden) return;
    if (syncTransparency()) redraw = true;
    const now = performance.now();
    if (draft) {
      const key = JSON.stringify(draft);
      if (key !== signature) {
        signature = key;
        syncSettings();
      }
    }
    if (cover !== album) {
      cover = album;
      if (settings.followCover) {
        palette = colors(settings, cover);
        redraw = true;
      }
    }
    const ratio = Math.min(devicePixelRatio || 1, Math.sqrt(2150000 / (root.clientWidth * root.clientHeight)));
    const w = Math.max(2, 2 * Math.round((root.clientWidth * ratio) / 2)),
      h = Math.max(2, 2 * Math.round((root.clientHeight * ratio) / 2));
    if (w !== canvas.width || h !== canvas.height) {
      canvas.width = w;
      canvas.height = h;
      invalidate();
    }
    if (source !== lines || first !== offset || title !== lastTitle) {
      source = lines;
      offset = first;
      lastTitle = title;
      score = compileScore(lines ?? [], first, title);
      invalidate();
    }
    // A following camera is moving almost continuously. It can wake a paused
    // scene, but must not lift the frame budget on high-refresh displays.
    const period = 1000 / (settings.quality === 0 ? 30 : 60);
    const handBack = auto && manualAuto && !controls.interacting() && now >= holdUntil;
    if (!dirty && !redraw && !handBack) {
      if (!playing && ms === lastPosition && !cameraMoving()) return;
      if ((playing || ms === lastPosition) && now + 0.7 < nextDraw) return;
    }
    // Carry the fractional remainder across refreshes (e.g. 144 Hz -> 60 Hz).
    // Rebase after idle periods instead of trying to catch up on skipped frames.
    nextDraw = (dirty || redraw || Math.abs(now - nextDraw) >= period ? now : nextDraw) + period;
    if (ms !== lastPosition || !playing || dirty) {
      stamp = now;
      lastPosition = ms;
    }
    const time = Math.max(0, ms + (external && playing ? Math.min(120, now - stamp) : 0)) / 1000;
    const reset = dirty || time < prev - 0.08 || time - prev > 0.7;
    const dt = reset ? 0 : Math.max(0, time - prev);
    // In follow mode a manual gesture temporarily takes the camera over. Once
    // the pointer is released and the hold expires, hand the pose back to the
    // director so it glides to the automatic target from where the user left it.
    let handedBack = false;
    if (handBack) {
      const handed = controls.snapshot();
      manualAuto = false;
      controls.cancel();
      director.adopt(handed, now);
      handedBack = true;
    }
    const focus = lettering.focus(score, time, w / h, settings);
    const view = auto
      ? manualAuto
        ? controls.view(now)
        : director.view(now, time, settings, focus, reset && !handedBack)
      : controls.view(now);
    // Follow mode: lyrics are laid on the sheet through this fixed reference pose
    // and projected through the live camera, so they are real 3D geometry in the scene.
    const glyphView = auto ? glyphCamera(settings) : undefined;
    renderer.draw(
      time,
      dt,
      lettering.sample(score, time, w / h, settings, view, glyphView),
      reset,
      settings,
      view,
      palette,
      glyphView,
      reset || !playing ? 0 : (now - lastDraw) / (period * 60),
    );
    redraw = false;
    dirty = false;
    lastDraw = now;
    prev = time;
    if (!root.classList.contains('is-painted')) root.classList.add('is-ready', 'is-content', 'is-painted');
  }
  function cameraMoving() {
    return auto && !manualAuto ? director.needsFrame() : controls.needsFrame();
  }
  function deactivate() {
    if (!active) return;
    active = false;
    controls.cancel();
    director.reset();
    root.classList.remove('is-on', 'is-painted', 'is-ready', 'is-content');
    syncTransparencyView(isLyricEffectTransparent('sandglint'));
    // Do not dispose the renderer here: the cached canvas/programs are reused
    // on the next activation (or next lyrics view).
    invalidate();
  }
  return {
    root,
    update,
    needsFrame: () => cameraMoving() || dirty || redraw ||
      (manualAuto && !controls.interacting() && performance.now() >= holdUntil),
    activate() {
      if (active) return;
      active = true;
      redraw = true;
      root.classList.remove('is-failed');
      root.classList.add('is-on');
      syncTransparency();
      void start();
    },
    deactivate,
    dispose() {
      alive = false;
      deactivate();
      off();
      offTransparency();
      root.classList.remove('is-lyric-transparent');
      if (transparencyHost) transparencyHost.classList.remove('is-lyric-transparent');
      transparencyHost = null;
      if (transparencyView?.classList.contains('is-sandglint')) transparencyView.classList.remove('is-lyric-transparent');
      transparencyView = null;
      controls.dispose();
      window.removeEventListener(storageKey, reload);
      window.removeEventListener('storage', reload);
      canvas.removeEventListener('webglcontextlost', lose);
      canvas.removeEventListener('webglcontextrestored', restore);
      document.fonts.removeEventListener('loadingdone', invalidate);
      root.remove();
    },
  };
}
export type SandglintStage = ReturnType<typeof createSandglintStage>;
