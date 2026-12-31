/**
 * 页面可见性注册表：谁在台上、谁在台下，只由这一个文件说了算。
 *
 * 背景：这个应用里每个「页面」都是常驻 DOM（home / wall / daily / wallpaper 四个舞台层
 * 只是互相加 `is-hidden`，歌词页是打开时新建、关闭时 dispose），所以「看不见」不等于
 * 「不跑」。rAF、setInterval、视频解码、canvas 推进、CSS 动画都不会因为 `is-hidden`
 * 自己停下，只有 `display:none` 才会——而这几层为了做交叉淡入不能 display:none。
 *
 * 用法（约定，Lead 定的签名）：
 *   registerPage('wallpaper', { onShow: () => …, onHide: () => … })
 *   setVisiblePages(['wall'])          // 舞台层切换时调用，只对状态变化的页面回调
 *
 * 语义：
 * - `active` 保存「当前在台上的页面集合」（交叉淡入期间可能有两层，所以是集合不是单值）。
 * - 窗口自身不可见（最小化 / 锁屏 / visibilityState === 'hidden'）时，所有页面一律算不可见；
 *   窗口回到可见时按当前 active 集合重新派发一次 onShow。这是唯一绝对无感的降载点：
 *   用户肉眼看不到窗口时，rAF 停掉不会有任何观感变化，恢复时引擎自己从播放位置对齐。
 * - 重复 set 同一份列表是 no-op（`switchStageLayer` 每次重绘都会调一次，不能每次都回调）。
 */
export type PageName = 'home' | 'wall' | 'daily' | 'wallpaper' | 'lyrics' | (string & {});

export interface PageHooks {
  onShow(): void;
  onHide(): void;
}

/** 内置页面名（固定顺序，用于稳定回调顺序）；插件整页舞台层用 slot:<pluginId>:<id> 这类任意名字。 */
const PAGE_NAMES: readonly PageName[] = ['home', 'wall', 'daily', 'wallpaper', 'lyrics'];

const hooks = new Map<string, PageHooks>();
/** 当前在台上的页面。交叉淡入期间会有两层同时在里面。 */
const active = new Set<PageName>();

let windowActive = typeof document === 'undefined' || document.visibilityState !== 'hidden';

/** 窗口自己是否可见（最小化 / 锁屏时为 false）。 */
export function windowIsActive(): boolean {
  return windowActive;
}


function isPageName(value: string): value is PageName {
  return typeof value === 'string' && value.length > 0 && value.length <= 120;
}

/** 某个页面此刻是否真的「看得见」：既在台上，窗口本身也可见。 */
export function pageVisible(name: PageName): boolean {
  return windowActive && active.has(name);
}

/** 当前有没有任何一个页面看得见（都没有 = 这窗口整个在空转）。 */
export function anyPageVisible(): boolean {
  if (!windowActive) return false;
  for (const name of active) if (active.has(name)) return true;
  return false;
}

/**
 * 注册一个页面的显隐回调。注册那一刻就按当前状态同步一次，
 * 避免订阅方在「页面一直没切换过」的情况下永远收不到 onShow。
 */
export function registerPage(name: PageName, pageHooks: PageHooks): void {
  hooks.set(name, pageHooks);
  if (pageVisible(name)) pageHooks.onShow();
  else pageHooks.onHide();
}

export function unregisterPage(name: PageName): void {
  hooks.delete(name);
}

/**
 * 声明「现在在台上的是哪几页」。只对状态真正变化的页面回调，同一份列表重复调用是 no-op。
 */
export function setVisiblePages(list: readonly string[]): void {
  const before = new Set(active);
  active.clear();
  for (const item of list) if (isPageName(item)) active.add(item);
  let changed = before.size !== active.size;
  if (!changed) {
    for (const name of active) if (!before.has(name)) { changed = true; break; }
  }
  if (!changed) return;
  for (const name of new Set<PageName>([...PAGE_NAMES, ...before, ...active])) {
    const was = windowActive && before.has(name);
    const now = pageVisible(name);
    if (was === now) continue;
    const pageHooks = hooks.get(name);
    if (!pageHooks) continue;
    if (now) pageHooks.onShow();
    else pageHooks.onHide();
  }
}

/** 窗口可见性变化：整页集体暂停 / 恢复。 */
function syncWindowActive(): void {
  const next = document.visibilityState !== 'hidden';
  if (next === windowActive) return;
  windowActive = next;
  for (const name of new Set<PageName>([...PAGE_NAMES, ...active])) {
    const pageHooks = hooks.get(name);
    if (!pageHooks) continue;
    if (pageVisible(name)) pageHooks.onShow();
    else pageHooks.onHide();
  }
  for (const listener of windowListeners) listener(windowActive);
}

const windowListeners = new Set<(active: boolean) => void>();

/**
 * 订阅窗口自身可见性（不含页面维度）。给那些不属于某一个页面的常驻引擎用，
 * 比如被两个窗口共用的歌词渲染循环：窗口不可见时整条 rAF 停掉，回来再续。
 * 回调会立刻收到一次当前值。
 */
export function onWindowActivity(listener: (active: boolean) => void): () => void {
  windowListeners.add(listener);
  listener(windowActive);
  return () => {
    windowListeners.delete(listener);
  };
}

if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', syncWindowActive);
}
