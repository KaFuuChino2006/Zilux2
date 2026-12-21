/**
 * 本地曲库「歌曲 / 歌手」子视图切换的动效接线。
 *
 * 入场、出场、错帧与缓动都由全局 BlockEntrance 决定，这里只提供本地策略：
 * 1. 歌手网格卡片与歌手详情 hero 也是歌曲墙的逐块运动目标；
 * 2. 同层切换时各记各的滚动位置——歌曲滚到中段去看歌手再回来，不能从顶部重找；
 * 3. 分段指示条随新一屏重建时，把旧滑块的落点带过去，让全局样式/缓动继续接管滑动；
 *    减少动效、快速连点或过期铺场时一律不做额外补偿。
 */

export type LocalLibraryMode = 'songs' | 'artists';

/** 追加到 app.ts 歌曲墙 WALL_ITEMS 的本地歌手目标。 */
export const LOCAL_WALL_ITEMS = '.artist-card, .artist-hero';

/** 只有真的换了子视图才需要记住离场前的滚动位置。 */
export function shouldKeepLocalScroll(previous: LocalLibraryMode, next: LocalLibraryMode): boolean {
  return previous !== next;
}

export interface LocalThumbOrigin {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface LocalSwitchPlan {
  /** 本次要切的子视图；只有真正铺出同模式的新一屏时才消费指示条起点。 */
  mode: LocalLibraryMode;
  /** 目标子视图上次停留的滚动位置；没记忆过就是 0。 */
  scrollTop: number;
  /** 旧滑块相对轨道的几何；实际看到的就是新滑块动画的起点。 */
  segOrigin: LocalThumbOrigin | null;
}

/** 每个墙面宿主各存两种子视图的位置；离开本地页/重新铺同一屏时用 forget 清掉，避免带回旧位置。 */
const localScrollMemory = new WeakMap<HTMLElement, Record<LocalLibraryMode, number>>();

function validThumbOrigin(left: number, top: number, width: number, height: number): LocalThumbOrigin | null {
  if (![left, top, width, height].every(Number.isFinite) || width <= 0 || height <= 0) return null;
  return { left, top, width, height };
}

export function rememberLocalWallScroll(host: HTMLElement, mode: LocalLibraryMode, scrollTop: number): void {
  if (!Number.isFinite(scrollTop)) return;
  let memory = localScrollMemory.get(host);
  if (!memory) {
    memory = { songs: 0, artists: 0 };
    localScrollMemory.set(host, memory);
  }
  memory[mode] = Math.max(0, scrollTop);
}

export function readLocalWallScroll(host: HTMLElement, mode: LocalLibraryMode): number {
  return localScrollMemory.get(host)?.[mode] ?? 0;
}

export function forgetLocalWallScroll(host: HTMLElement): void {
  localScrollMemory.delete(host);
}

/**
 * 旧的 offset* 定位与统一切换内核的 translate3d 定位都读成同一套几何。
 * 只解析内联 transform（内核写的目标落点），不读正在播放的 computed transform，
 * 这样上一段滑动/回弹还没结束时起点仍是它要落到的位置，也不会把缩放动画算进宽高。
 */
function inlineTranslateOffset(style: { transform?: string } | undefined): { left: number; top: number } {
  const raw = style?.transform?.trim();
  if (!raw || raw === 'none') return { left: 0, top: 0 };
  const match = /^translate3d\(([^,]+),([^,]+),/.exec(raw) ?? /^translate\(([^,]+),([^)]+)\)/.exec(raw);
  if (!match) return { left: 0, top: 0 };
  const left = Number.parseFloat(match[1]!);
  const top = Number.parseFloat(match[2]!);
  if (!Number.isFinite(left) || !Number.isFinite(top)) return { left: 0, top: 0 };
  return { left, top };
}

/** 取旧分段控件里滑块的位置（offset* / 内联 translate3d 均不含 is-pop 的缩放，刚点过快切也不会把起点量歪）。 */
export function captureLocalThumbOrigin(seg: HTMLElement | null): LocalThumbOrigin | null {
  const thumb = seg?.querySelector<HTMLElement>('.seg-thumb');
  if (!thumb) return null;
  const offset = inlineTranslateOffset(thumb.style);
  return validThumbOrigin(
    thumb.offsetLeft + offset.left,
    thumb.offsetTop + offset.top,
    thumb.offsetWidth,
    thumb.offsetHeight,
  );
}

export function encodeLocalThumbOrigin(seg: HTMLElement, origin: LocalThumbOrigin | null): void {
  if (origin) seg.dataset.segThumbOrigin = JSON.stringify(origin);
  else delete seg.dataset.segThumbOrigin;
}

/** 读取并立刻消费起点，避免新控件以后因尺寸变化再次从旧位置滑一遍。 */
export function takeLocalThumbOrigin(seg: HTMLElement): LocalThumbOrigin | null {
  const raw = seg.dataset.segThumbOrigin;
  delete seg.dataset.segThumbOrigin;
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Partial<LocalThumbOrigin> | null;
    if (!value || typeof value !== 'object') return null;
    if ([value.left, value.top, value.width, value.height].some((part) => typeof part !== 'number')) return null;
    return validThumbOrigin(value.left as number, value.top as number, value.width as number, value.height as number);
  } catch {
    return null;
  }
}

export interface LocalScrollRestoreGuards {
  /** 本次铺场的 wallSwapToken。 */
  token: number;
  /** 当前最新铺场 token；期间发生过新铺场时旧回写必须放弃。 */
  currentToken: () => number;
  /** 墙面此刻是否仍露在舞台上。 */
  isVisible: () => boolean;
  /**
   * 新一屏是否仍在分帧补内容（本地「歌曲」海报网格每帧补一批）。
   * 同步挂完的场景不传；传了就先等下一帧，再按需等到网格补齐，避免在列表尚短时被浏览器夹到临时最大滚动值。
   */
  isPending?: () => boolean;
}

/**
 * 新一屏的 DOM 挂完后再恢复滚动位置。
 * 传 0 / 非有限值无需回写；页面已离开或期间又有新铺场时自动作废。
 */
export function restoreLocalWallScroll(
  host: HTMLElement,
  scrollTop: number,
  guards: LocalScrollRestoreGuards,
): void {
  if (!Number.isFinite(scrollTop) || scrollTop <= 0) return;
  const writeInstant = (): void => {
    // 墙面为了滚动顺滑设了 scroll-behavior: smooth；恢复位置要一步到位，
    // 否则会被当成一次平滑滚动，在分帧补列表期间被中断在半路。
    const style = host.style;
    const previousBehavior = style?.scrollBehavior;
    if (style) style.scrollBehavior = 'auto';
    host.scrollTop = scrollTop;
    if (style) style.scrollBehavior = previousBehavior ?? '';
  };
  if (!guards.isPending) {
    queueMicrotask(() => {
      if (guards.token !== guards.currentToken() || !guards.isVisible()) return;
      writeInstant();
    });
    return;
  }
  const scheduleFrame =
    typeof requestAnimationFrame === 'function'
      ? requestAnimationFrame
      : (callback: FrameRequestCallback): number => {
          queueMicrotask(() => callback(0));
          return 0;
        };
  const restoreWhenReady = (): void => {
    if (guards.token !== guards.currentToken() || !guards.isVisible()) return;
    writeInstant();
    // 网格还不够高时浏览器会把 scrollTop 夹到当前最大值；等下一批海报挂上再补一次。
    // 批次全部结束仍未达到目标（目标超出最终可滚范围）就到此为止，不无限追帧。
    if (Math.abs(host.scrollTop - scrollTop) > 1 && guards.isPending?.()) {
      scheduleFrame(restoreWhenReady);
    }
  };
  // 等本次铺场的同步流程走完（海报首批和下一批的 rAF 都已登记）再排检查帧：
  // 这样下一帧先补一批海报、再检查高度，列表已够高时可一步落位，不会先画一帧被夹住的临时位置。
  queueMicrotask(() => {
    if (guards.token !== guards.currentToken() || !guards.isVisible()) return;
    scheduleFrame(restoreWhenReady);
  });
}
