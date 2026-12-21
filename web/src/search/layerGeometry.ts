/**
 * 「搜索升级」层几何（纯函数）：
 * 搜索层自身从窗口最上沿铺到最下沿（背景完整覆盖整窗），层内滚动区再按
 * 全局顶栏下沿 / 播放条上沿留出上下安全距离，让顶栏搜索框与底部播放条
 * 仍浮在搜索层上方可见可点；不改动任何层外界面元素。
 */
export interface SearchLayerViewport {
  width: number;
  height: number;
}

export interface SearchLayerBounds {
  left: number;
  width: number;
  top: number;
  height: number;
  bottomInset: number;
  /** 层内滚动内容为全局顶栏让出的上内边距（px） */
  contentTop: number;
  /** 层内滚动内容为底部播放条让出的下内边距（px） */
  contentBottom: number;
}

function finite(value: number, fallback: number): number {
  return Number.isFinite(value) ? value : fallback;
}

/**
 * @param viewport 窗口可视区域（window.innerWidth / innerHeight）
 * @param topbar   全局顶栏的下沿（getBoundingClientRect().bottom）
 * @param player   全局播放条的上沿（getBoundingClientRect().top）
 */
export function computeSearchLayerBounds(
  viewport: SearchLayerViewport,
  topbar: { bottom: number },
  player: { top: number },
): SearchLayerBounds {
  const width = Math.max(0, Math.floor(finite(viewport.width, 0)));
  const viewportHeight = Math.max(0, Math.floor(finite(viewport.height, 0)));
  // 顶栏下沿向上取整 → 内容从顶栏下面开始，不被顶栏盖住。
  const contentTop = Math.min(viewportHeight, Math.max(0, Math.ceil(finite(topbar.bottom, 0))));
  // 播放条上沿向下取整 → 内容在播放条上面结束；缺失测量值时按 60px 底部安全距离降级。
  const fallbackPlayerTop = viewportHeight - Math.min(60, viewportHeight);
  const playerTop = Math.max(contentTop, Math.min(viewportHeight, Math.floor(finite(player.top, fallbackPlayerTop))));
  const contentBottom = Math.max(0, viewportHeight - playerTop);
  return {
    left: 0,
    width,
    // 层本身永远覆盖整个视口（上下左右都到窗口边），由搜索层自己的背景完整铺满。
    top: 0,
    height: viewportHeight,
    bottomInset: 0,
    contentTop,
    contentBottom,
  };
}

/** 把算出的边界转成可直接写入层元素的样式（只使用 px，避免受局部包含块影响）。 */
export function searchLayerGeometryStyle(bounds: SearchLayerBounds): Record<string, string> {
  return {
    left: `${bounds.left}px`,
    top: `${bounds.top}px`,
    width: `${bounds.width}px`,
    height: `${bounds.height}px`,
    bottom: 'auto',
    '--zs-layer-top': `${bounds.contentTop}px`,
    '--zs-layer-bottom': `${bounds.contentBottom}px`,
  };
}
