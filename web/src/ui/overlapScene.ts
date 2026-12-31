import { createLetterScene } from './letterStage/scene';
import { currentWenflashSettings, wenflashBackdropColor, wenflashBackdropMode, wenflashLayout, WENFLASH_SPLIT_EVENT } from './wenflashSettings';
import {
  OVERLAP_SETTINGS_EVENT,
  overlapBackdropColor,
  overlapFx,
  overlapSettings,
  overlapStyleOf,
  setFxOwner,
  setOverlapFx,
  type FxOwner,
  type OverlapSettings,
} from './overlapSettings';
import { onPlayer, playerState } from './player';
import { onlineArtwork } from '../online/artwork';
import { isLyricEffectTransparent, onLyricEffectTransparency } from './lyricTransparency';
import type { StageTheme as Theme } from './lyricStage';

export function createWenflashScene(onPainted: () => void, onError: (error: unknown) => void) {
  return createOverlapScene(onPainted, onError, false, true);
}

export function createOverlapScene(onPainted: () => void, onError: (error: unknown) => void, _recordUsage = false, glyphsOnly = false, preview?: (run:()=>void)=>void) {
  // 重合影棚参数按效果分家：重合读面板刚存的 live，文闪读自己那份快照。
  const owner: FxOwner = glyphsOnly ? 'wenflash' : 'overlap';
  setFxOwner(owner);
  if (!glyphsOnly) setOverlapFx(overlapSettings());
  const styleOf = (value: OverlapSettings) => {
    if (!glyphsOnly) return overlapStyleOf(value);
    const layout = wenflashLayout();
    const win = currentWenflashSettings();
    // 文闪的纸、墨、点缀色与字重/字号/强度/字形动效来自它自己的那份参数，不再借重合的：
    // 以前这里用重合的 value，于是调重合的字重字号会连文闪一起改。
    const own = overlapFx();
    return {
      ...overlapStyleOf({...own, splitLyrics: layout !== 'whole'}),
      wenflashLayout: layout,
      postProcessLensDistortion: win.lensDistortion,
      postProcessRgbShift: win.rgbShift,
      postProcessGrain: win.grain,
      postProcessContrast: win.contrast,
      postProcessVignette: win.vignette,
    };
  };
  const type = createLetterScene(onPainted, onError, styleOf(overlapSettings()), glyphsOnly, owner, preview);
  // 文闪「背景来源＝封面」的底：自己画，不借用页面那层 .lyrics-bg。
  // 画布类效果在桌面背景歌词窗里既没有 .lyrics-bg（被 opacity:0 关掉），
  // 也没有别的封面层，所以这一层必须挂在 canvas 之下、跟着换歌换。
  const bgLyricsScene = () => document.documentElement.classList.contains('is-bg-lyrics-scene');
  // 主题底色取应用自己的语义令牌：--bg-soft 就是 .lyrics-view 的底色，
  // 亮色主题下它会被覆盖成米白，所以不能写死深色。
  const themeBackdropColor = (): string => {
    const styles = getComputedStyle(document.documentElement);
    const soft = styles.getPropertyValue('--bg-soft').trim();
    const base = styles.getPropertyValue('--bg').trim();
    return soft || base || '#0d0e12';
  };
  const coverLayer = document.createElement('div');
  coverLayer.className = 'flow-cover-backdrop';
  coverLayer.hidden = true;
  type.root.insertBefore(coverLayer, type.root.firstChild);
  // 与软件内 `.lyrics-scrim` 同款压暗层：只有重合「跟随主题」在背景歌词窗里同步封面时用。
  const coverScrim = document.createElement('div');
  coverScrim.className = 'flow-cover-scrim';
  coverScrim.hidden = true;
  type.root.insertBefore(coverScrim, coverLayer.nextSibling);
  let coverUrl = '';
  // 透明背景模式按效果 id 独立判断（重合 'overlap' / 文闪 'wenflash'）：
  // 只跳过本场景自绘的封面层、压暗层和根底色，不改用户的背景来源设置。
  let transparentApplied: boolean | null = null;
  const applyTransparencyClasses = (on: boolean): void => {
    type.root.classList.toggle('is-lyric-transparent', on);
    const host = type.root.parentElement;
    if (host?.classList.contains('ts-preview-stage')) host.classList.toggle('is-lyric-transparent', on);
  };
  // 需要自己垫封面底的两档：
  // 1) 文闪「背景来源＝封面」——文闪一路都自己画；
  // 2) 重合「跟随主题」在桌面背景歌词窗里——软件内靠页面那层 .lyrics-bg，
  //    背景歌词窗把它关了，于是要和软件内同步就得在这里补一张同样的封面底。
  const coverWanted = (): boolean => {
    if (glyphsOnly) return wenflashBackdropMode() === 'cover';
    return overlapSettings().backdrop === 'theme' && bgLyricsScene();
  };
  const syncCoverBackdrop = (): void => {
    const wanted = coverWanted() && !isLyricEffectTransparent(owner);
    coverLayer.classList.toggle('is-lyrics-sync', !glyphsOnly);
    coverScrim.hidden = !(wanted && !glyphsOnly);
    if (!wanted) {
      coverLayer.hidden = true;
      coverLayer.style.backgroundImage = 'none';
      coverUrl = '';
      return;
    }
    const track = playerState().track;
    const url = track ? onlineArtwork(track, 720) : '';
    if (url !== coverUrl) {
      coverUrl = url;
      coverLayer.style.backgroundImage = url ? `url("${url}")` : 'none';
    }
    coverLayer.hidden = !url;
  };
  // 换歌要换封面：两档都订阅（重合只在背景歌词窗里真的会画）。
  const stopCoverWatch = onPlayer(() => syncCoverBackdrop());
  // 桌面背景歌词窗（壁纸模式）：页面把 .lyrics-view 的底色与 .lyrics-bg 都关成透明，
  // 免得挡住桌面壁纸。画布效果在这一窗里就没有「底下那层」了，需要自己垫。
const paintBackdrop = () => {
    const transparent = isLyricEffectTransparent(owner);
    transparentApplied = transparent;
    applyTransparencyClasses(transparent);
    syncCoverBackdrop();
    if (transparent) {
      type.root.style.backgroundColor = 'transparent';
      if (glyphsOnly) document.documentElement.classList.remove('is-wenflash-cover');
      return;
    }
    if (!glyphsOnly) {
      const mode = overlapSettings().backdrop;
      // 「跟随主题」在软件内是透明的：让 .lyrics-view 自己的底色/封面透上来。
      // 桌面背景歌词窗没有那层底色，透明等于把壁纸透出来 —— 这一档改为自己垫主题底色。
      type.root.style.backgroundColor = mode === 'theme'
        ? (bgLyricsScene() ? themeBackdropColor() : 'transparent')
        : overlapBackdropColor(mode);
      return;
    }
    const mode = wenflashBackdropMode();
    // 「封面」这一档以前什么都不画，指望歌词页自己的 .lyrics-bg 透上来；
    // 桌面背景歌词窗为了不挡壁纸把那一层关掉了，于是整页透明、壁纸直接透出来。
    // 现在自己在本场景里垫一层封面（见上面的 coverLayer），不再依赖页面那层。
    // 同时挂一个类：桌面背景窗默认给舞台加 mix-blend-mode:screen（让壁纸透上来），
    // 有封面当底时那会把壁纸一起「透过」封面，必须在这一档切回 normal。
    document.documentElement.classList.toggle('is-wenflash-cover', mode === 'cover');
    type.root.style.backgroundColor = mode === 'custom'
      ? wenflashBackdropColor()
      : mode === 'black'
        ? '#000000'
        : mode === 'white'
          ? '#ffffff'
          : 'transparent';
  };
  const syncTransparency = (): void => {
    const on = isLyricEffectTransparent(owner);
    applyTransparencyClasses(on);
    if (on !== transparentApplied) paintBackdrop();
  };
  // 拨动开关时立刻重画背景层并同步预览宿主类；update 里也会兜底同步（见下）。
  const stopTransparencyWatch = onLyricEffectTransparency((id) => {
    if (id === owner) syncTransparency();
  });
  const refreshSplit = () => {
    const update = () => {
      setFxOwner(owner);
      type.setStyle(styleOf(overlapFx()));
      paintBackdrop();
    };
    if (preview) preview(update);
    else update();
  };
  if (glyphsOnly) window.addEventListener(WENFLASH_SPLIT_EVENT, refreshSplit);
  paintBackdrop();
  // Saving the panel re-seeds the stage: the palette and the type come through the style, while
  // the seeded choices (turn chance, scatter, specks) are re-read when the program recompiles.
  const refresh = (event: Event) => {
    const saved = (event as CustomEvent<OverlapSettings>).detail ?? overlapSettings();
    setOverlapFx(saved);
    type.setStyle(styleOf(saved));
    paintBackdrop();
  };
  // 只有重合档听重合的保存事件；文闪的参数已经独立，不再因为「重合改了」重排整场。
  if (!glyphsOnly) window.addEventListener(OVERLAP_SETTINGS_EVENT, refresh);

  // 手动镜头（与「零散」同一套手感）：按住画面拖动 = 平移舞台；滚轮 = 推近/拉远。
  // 松手后偏移归零，由运行时用更长的时常数滑回去，所以「放开就回正」也是平滑的。
  const bindManualCamera = (): (() => void) => {
    const host = type.root;
    // 舞台本身是 pointer-events:none（DOM 歌词要让出点击），挂在 stage 里一个事件都收不到
    // ——「零散」当年踩过同一个坑。这里挂 document，事件来了再判断落点是否在歌词页里，
    // 这样也不依赖「创建时 root 已经插进 DOM」这个时序。
    const surface: HTMLElement | Document = document;
    const lyricsView = (): HTMLElement | null => host.closest('.lyrics-view') as HTMLElement | null;
    const inView = (target: EventTarget | null): boolean => {
      const view = lyricsView();
      return Boolean(view && target instanceof Node && view.contains(target));
    };
    let dragging = false;
    let pointerId = -1;
    let startX = 0;
    let startY = 0;
    let offsetX = 0;
    let offsetY = 0;
    let zoom = 1;
    let wheelTimer = 0;
    const restore = () => type.setManualCamera(0, 0, 1);
    const ignored = (target: EventTarget | null): boolean => {
      const node = target as HTMLElement | null;
      if (!node || !node.closest) return false;
      // 面板、播放条、歌词占位这些自己有点击语义，别被镜头拖动吃掉。
      return Boolean(node.closest('button,a,input,select,textarea,[role="button"],.playerbar,.lyrics-head,.lyrics-sub,.ts-sheet,.overlap-panel'));
    };
    const down = (event: PointerEvent) => {
      if (event.button !== 0 || ignored(event.target) || !inView(event.target)) return;
      dragging = true;
      pointerId = event.pointerId;
      startX = event.clientX;
      startY = event.clientY;
      const view = lyricsView();
      try { (view ?? host).setPointerCapture(pointerId); } catch { /* 捕获失败不影响拖动 */ }
    };
    const move = (event: PointerEvent) => {
      if (!dragging || event.pointerId !== pointerId) return;
      const w = host.clientWidth || window.innerWidth || 1;
      const h = host.clientHeight || window.innerHeight || 1;
      // 拖到哪儿画面跟到哪儿，但留一半画面在身上，别拖成空场。
      offsetX = Math.max(-w * 0.5, Math.min(w * 0.5, event.clientX - startX));
      offsetY = Math.max(-h * 0.5, Math.min(h * 0.5, event.clientY - startY));
      type.setManualCamera(offsetX, offsetY, zoom);
    };
    const up = (event: PointerEvent) => {
      if (!dragging || (event.pointerId !== pointerId && event.type !== 'pointercancel')) return;
      dragging = false;
      if (pointerId >= 0) {
        try { (lyricsView() ?? host).releasePointerCapture(pointerId); } catch { /* 已释放 */ }
      }
      pointerId = -1;
      offsetX = 0;
      offsetY = 0;
      type.setManualCamera(0, 0, zoom);
    };
    const wheel = (event: WheelEvent) => {
      if (!inView(event.target)) return;
      const delta = event.deltaMode === 1 ? event.deltaY * 16 : event.deltaMode === 2 ? event.deltaY * 400 : event.deltaY;
      zoom = Math.max(0.5, Math.min(2.4, zoom * Math.exp(-delta * 0.0015)));
      type.setManualCamera(dragging ? offsetX : 0, dragging ? offsetY : 0, zoom);
      window.clearTimeout(wheelTimer);
      // 停手 140ms 后按自己的节奏缓回 1 倍；拖动中改的是偏移，回正仍交给运行时。
      wheelTimer = window.setTimeout(() => { zoom = 1; type.setManualCamera(dragging ? offsetX : 0, dragging ? offsetY : 0, 1); }, 140);
    };
    surface.addEventListener('pointerdown', down);
    surface.addEventListener('pointermove', move);
    surface.addEventListener('pointerup', up);
    surface.addEventListener('pointercancel', up);
    surface.addEventListener('wheel', wheel, { passive: false });
    return () => {
      window.clearTimeout(wheelTimer);
      surface.removeEventListener('pointerdown', down);
      surface.removeEventListener('pointermove', move);
      surface.removeEventListener('pointerup', up);
      surface.removeEventListener('pointercancel', up);
      surface.removeEventListener('wheel', wheel);
      restore();
    };
  };
  // 重合与文闪共用这一套手动镜头：两层各自有自己的镜头跟随，这里只叠一层额外的
  // 屏幕偏移与远近，互不干扰参数。
  const unbindManualCamera = bindManualCamera();
  // 换歌/重排不会重建 root，指针监听一直有效。
  return {
    ...type,
    update(ms: number) {
      syncTransparency();
      type.update(ms);
    },
    refreshStyle: refreshSplit,
    setUsageRecording() {},
    setTheme(theme: Theme) {
      type.setTheme({ ...theme, backgroundColor: '#000000' });
      paintBackdrop();
    },
    dispose() {
      unbindManualCamera();
      stopCoverWatch();
      stopTransparencyWatch();
      applyTransparencyClasses(false);
      coverLayer.remove();
      if (glyphsOnly) document.documentElement.classList.remove('is-wenflash-cover');
      if (glyphsOnly) window.removeEventListener(WENFLASH_SPLIT_EVENT, refreshSplit);
      else window.removeEventListener(OVERLAP_SETTINGS_EVENT, refresh);
      setFxOwner('overlap');
      type.dispose();
    },
  };
}
