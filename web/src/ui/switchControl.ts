/**
 * 全软件统一的「切换控件」内核：分段控件 / 分段滑块 / 选项卡 / 开关。
 *
 * 基准是便捷设置底部切换（.quick-tabs）：选中项底下有一枚白色药丸滑块，
 * 由同一条弹簧缓动跟随，布局尺寸变化时直接吸附、不重播动画。
 *
 * 两种用法：
 *  1. 声明式（推荐新代码）：createSegmented / createSwitch 直接生成标准结构和行为。
 *  2. 自动接管（存量 DOM）：installSwitchControls 在 body 上观察，把已知的
 *     .quick-tabs / .quick-seg-slider / .seg / .ts-seg / .pill-switch /
 *     .settings-nav / .settings-subtabs-track 等控件绑定到同一内核，补齐滑块、
 *     ARIA、方向键 / Home / End、禁用跳过、动态节点与 reduced-motion。
 *
 * 状态来源：老代码大多用 .is-on / .is-active 切换选中，也有只写 aria-pressed 的；
 * 绑定后优先按 class 识别（一旦该组用过 class 状态就记住），否则读 aria-*。
 */
import { h } from './dom';
import { takeLocalThumbOrigin } from './localViewMotion';
import { prefersReducedMotion } from './motion';

export type SwitchValue = string | number | boolean;
export type SwitchKind = 'tabs' | 'radio' | 'pressed';
export type SwitchOrientation = 'horizontal' | 'vertical' | 'both';

interface ThumbGeometry {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** 与便捷设置基准一致的弹簧曲线：滑块位移 / 宽高 260ms，显隐 180ms。 */
export const SWITCH_MOTION = [
  'transform 260ms cubic-bezier(.34,1.56,.64,1)',
  'width 260ms cubic-bezier(.34,1.56,.64,1)',
  'height 260ms cubic-bezier(.34,1.56,.64,1)',
  'opacity 180ms ease',
].join(', ');

const THUMB_ATTR = 'data-switch-thumb';

interface TrackRule {
  selector: string;
  option: string;
  kind: SwitchKind | 'auto';
  /** 药丸滑块的 class；null = 该组用各自选项底色表示选中（没有滑动滑块）。 */
  thumbClass: string | null;
  orientation: SwitchOrientation | 'auto';
  /** 泛化规则（role=tablist / radiogroup）在没有选项时不提前占位。 */
  generic?: boolean;
}

/** 顺序即优先级：具体控件类在前，role 兜底在后。 */
const TRACK_RULES: TrackRule[] = [
  { selector: '.quick-tabs', option: '.quick-tab', kind: 'tabs', thumbClass: 'quick-thumb', orientation: 'horizontal' },
  { selector: '.quick-seg-slider', option: '.quick-seg-btn', kind: 'auto', thumbClass: 'quick-seg-thumb', orientation: 'horizontal' },
  { selector: '.seg', option: '.seg-btn', kind: 'auto', thumbClass: 'seg-thumb', orientation: 'horizontal' },
  { selector: '.ts-seg', option: '.ts-seg-btn', kind: 'radio', thumbClass: 'seg-thumb', orientation: 'both' },
  { selector: '.pill-switch', option: '.pill-switch-btn', kind: 'pressed', thumbClass: 'pill-switch-thumb', orientation: 'horizontal' },
  { selector: '.settings-nav', option: '.settings-nav-btn', kind: 'tabs', thumbClass: 'settings-nav-thumb', orientation: 'vertical' },
  { selector: '.settings-subtabs-track', option: '.settings-subtab', kind: 'tabs', thumbClass: 'settings-subtabs-thumb', orientation: 'horizontal' },
  // 下面这些没有独立滑块：选中态由各自的底色 / 描边表达，只统一行为与无障碍。
  { selector: '.search-tabs', option: '.search-tab', kind: 'tabs', thumbClass: null, orientation: 'horizontal' },
  { selector: '.disc-tabs', option: '.disc-tab', kind: 'tabs', thumbClass: null, orientation: 'horizontal' },
  { selector: '.lp-tabs', option: '.lp-tab', kind: 'tabs', thumbClass: null, orientation: 'horizontal' },
  { selector: '.theme-swatches', option: '.theme-swatch:not(.is-custom)', kind: 'radio', thumbClass: null, orientation: 'horizontal' },
  { selector: '.room-preset-chips', option: '.room-preset-chip', kind: 'radio', thumbClass: null, orientation: 'horizontal' },
  { selector: '[role="tablist"]', option: '[role="tab"]', kind: 'tabs', thumbClass: null, orientation: 'auto', generic: true },
  { selector: '[role="radiogroup"]', option: '[role="radio"]', kind: 'radio', thumbClass: null, orientation: 'auto', generic: true },
];

const TRACK_SELECTOR = TRACK_RULES.map((rule) => rule.selector).join(',');
const KNOWN_THUMBS = ['quick-thumb', 'quick-seg-thumb', 'seg-thumb', 'pill-switch-thumb', 'settings-nav-thumb', 'settings-subtabs-thumb'];

/** 已绑定的控件：seg -> handle。自动接管与命令式创建共用。 */
const handles = new WeakMap<HTMLElement, TrackHandle>();

interface TrackConfig {
  /** 实时取当前选项（动态追加的按钮也要算进来）。 */
  options: () => HTMLElement[];
  kind: SwitchKind | 'auto';
  orientation: SwitchOrientation | 'auto';
  /** 已有的滑块（没有滑块的无障碍组传 null）。 */
  thumb: HTMLElement | null;
  ariaLabel?: string;
}

interface TrackHandle {
  refresh(animate?: boolean, forceInstant?: boolean): void;
  destroy(): void;
}

function ruleFor(track: HTMLElement): TrackRule | undefined {
  return TRACK_RULES.find((rule) => track.matches(rule.selector));
}

function measureOption(seg: HTMLElement, option: HTMLElement): ThumbGeometry | null {
  if (!seg.isConnected || !option.isConnected) return null;
  const width = option.offsetWidth;
  const height = option.offsetHeight;
  if (!width || !height) return null;
  let left = option.offsetLeft;
  let top = option.offsetTop;
  if (option.offsetParent !== seg) {
    // 选项被中间层包住时，用视口矩形换算成相对轨道的内容坐标（含滚动偏移）。
    const rect = option.getBoundingClientRect();
    const base = seg.getBoundingClientRect();
    left = rect.left - base.left - seg.clientLeft + seg.scrollLeft;
    top = rect.top - base.top - seg.clientTop + seg.scrollTop;
  }
  return { left, top, width, height };
}

function sameGeometry(a: ThumbGeometry, b: ThumbGeometry): boolean {
  return a.left === b.left && a.top === b.top && a.width === b.width && a.height === b.height;
}

/** 统一几何：用 translate3d 移动，left/top 归零，宽高逐像素贴合选项。 */
function setThumbGeometry(thumb: HTMLElement, g: ThumbGeometry): void {
  thumb.style.left = '0px';
  thumb.style.top = '0px';
  thumb.style.right = 'auto';
  thumb.style.bottom = 'auto';
  thumb.style.width = `${g.width}px`;
  thumb.style.height = `${g.height}px`;
  thumb.style.transform = `translate3d(${g.left}px, ${g.top}px, 0)`;
}

function isDisabledOption(option: HTMLElement): boolean {
  return (option as HTMLButtonElement).disabled === true
    || option.getAttribute('aria-disabled') === 'true'
    || option.classList.contains('is-disabled');
}

function syncAttr(el: HTMLElement, name: string, value: string): void {
  if (el.getAttribute(name) !== value) el.setAttribute(name, value);
}

function isButton(el: HTMLElement): boolean {
  return el.tagName === 'BUTTON';
}

/** 把一条轨道接到内核上。返回句柄；重复绑定返回已有句柄。 */
function bindTrack(seg: HTMLElement, config: TrackConfig): TrackHandle {
  const existing = handles.get(seg);
  if (existing) return existing;

  seg.setAttribute('data-switch-bound', '1');
  seg.dataset.segThumb = 'ready';

  // 一次点击会触发多条 class 变更回调，用 takeRecords 丢掉自己写出的 aria 变更，避免空转。
  let destroyed = false;
  let lastActive: HTMLElement | null = null;
  let lastGeometry: ThumbGeometry | null = null;
  let lastScrolledActive: HTMLElement | null = null;
  let usesClassState = seg.dataset.switchClass === '1';
  let kind: SwitchKind = config.kind === 'auto' ? 'radio' : config.kind;
  let orientation: SwitchOrientation = config.orientation === 'auto' ? 'horizontal' : config.orientation;

  // 本地「歌曲 / 歌手」会整组重建分段控件：新滑块从旧滑块的位置起步，才能被全局缓动接住。
  let pendingOrigin = takeLocalThumbOrigin(seg);

  let thumb = config.thumb;

  const resolveActive = (list: HTMLElement[]): HTMLElement | null => {
    if (list.some((o) => o.classList.contains('is-on') || o.classList.contains('is-active'))) {
      usesClassState = true;
      seg.dataset.switchClass = '1';
    }
    if (usesClassState) {
      return list.find((o) => o.classList.contains('is-on'))
        ?? list.find((o) => o.classList.contains('is-active'))
        ?? null;
    }
    return list.find((o) => o.getAttribute('aria-checked') === 'true')
      ?? list.find((o) => o.getAttribute('aria-pressed') === 'true')
      ?? list.find((o) => o.getAttribute('aria-selected') === 'true')
      ?? null;
  };

  const place = (animate: boolean, forceInstant = false, active: HTMLElement | null = resolveActive(config.options())): void => {
    if (!thumb) return;
    if (!active) {
      thumb.style.opacity = '0';
      thumb.removeAttribute('data-switch-visible');
      lastActive = null;
      lastGeometry = null;
      return;
    }
    const geo = measureOption(seg, active);
    if (!geo) return;
    // 同一目标、同一几何：不重写任何样式（避免无关的 class 变更把进行中的动画打断）。
    if (active === lastActive && lastGeometry && sameGeometry(geo, lastGeometry)) return;
    // 与应用「减少动效」共用同一判定：设置写入 html.reduce-motion 后，指示条不再滑动弹跳。
    const reduce = prefersReducedMotion();
    const hasPendingOrigin = lastActive === null && pendingOrigin !== null;
    // 本地「歌曲 / 歌手」整组重建：首帧绑定按「不播入场」调用，但只要带旧滑块起点，仍要从起点滑到新选中项。
    const moving = (animate || hasPendingOrigin) && !reduce && (hasPendingOrigin || (lastActive !== null && lastActive !== active));
    // 面板宽度补间、强制刷新：直接落位。同目标仅几何变化（resize）时 moving 为 false，也会直接跟随。
    const instant = forceInstant || seg.classList.contains('is-width-animating') || !!seg.closest('.is-width-animating');
    const origin = lastActive === null ? pendingOrigin : null;
    if (lastActive === null) pendingOrigin = null;
    if (origin) {
      // 先把滑块无动画摆在旧位置，再交给与其它分段一致的内联过渡滑到新选中项。
      thumb.style.transition = 'none';
      setThumbGeometry(thumb, origin);
      thumb.style.opacity = '1';
      void thumb.offsetWidth;
    }
    thumb.style.transition = moving && !instant ? SWITCH_MOTION : 'none';
    setThumbGeometry(thumb, geo);
    thumb.style.opacity = '1';
    thumb.setAttribute('data-switch-visible', '');
    lastActive = active;
    lastGeometry = geo;
  };

  const ensureVisible = (option: HTMLElement, smooth: boolean): void => {
    const geo = measureOption(seg, option);
    if (!geo) return;
    const style = getComputedStyle(seg);
    const inset = 10;
    const canY = /(auto|scroll)/.test(style.overflowY) && seg.scrollHeight > seg.clientHeight + 2;
    const canX = /(auto|scroll)/.test(style.overflowX) && seg.scrollWidth > seg.clientWidth + 2;
    if (canY) {
      let target = seg.scrollTop;
      if (geo.top < target + inset) target = geo.top - inset;
      else if (geo.top + geo.height > target + seg.clientHeight - inset) target = geo.top + geo.height + inset - seg.clientHeight;
      target = Math.min(Math.max(target, 0), seg.scrollHeight - seg.clientHeight);
      if (Math.abs(target - seg.scrollTop) > 1) seg.scrollTo({ top: target, behavior: smooth ? 'smooth' : 'auto' });
    }
    if (canX) {
      let target = seg.scrollLeft;
      if (geo.left < target + inset) target = geo.left - inset;
      else if (geo.left + geo.width > target + seg.clientWidth - inset) target = geo.left + geo.width + inset - seg.clientWidth;
      target = Math.min(Math.max(target, 0), seg.scrollWidth - seg.clientWidth);
      if (Math.abs(target - seg.scrollLeft) > 1) seg.scrollTo({ left: target, behavior: smooth ? 'smooth' : 'auto' });
    }
  };

  const resolveKind = (opts: HTMLElement[]): SwitchKind => {
    if (config.kind !== 'auto') return config.kind;
    if (seg.getAttribute('role') === 'tablist') return 'tabs';
    if (opts.some((o) => o.hasAttribute('aria-pressed'))) return 'pressed';
    return 'radio';
  };

  const applyAria = (opts: HTMLElement[], active: HTMLElement | null): void => {
    const enabled = opts.filter((o) => !isDisabledOption(o));
    const roving = active && !isDisabledOption(active) ? active : (enabled[0] ?? null);
    for (const option of opts) {
      if (isButton(option) && !option.hasAttribute('type')) option.setAttribute('type', 'button');
      const on = option === active;
      if (kind === 'pressed') {
        syncAttr(option, 'aria-pressed', on ? 'true' : 'false');
      } else if (kind === 'tabs') {
        syncAttr(option, 'role', 'tab');
        syncAttr(option, 'aria-selected', on ? 'true' : 'false');
        syncAttr(option, 'tabindex', option === roving ? '0' : '-1');
      } else {
        syncAttr(option, 'role', 'radio');
        syncAttr(option, 'aria-checked', on ? 'true' : 'false');
        syncAttr(option, 'tabindex', option === roving ? '0' : '-1');
      }
    }
  };

  const applyContainerAria = (): void => {
    if (kind === 'tabs') {
      if (seg.getAttribute('role') !== 'tablist') syncAttr(seg, 'role', 'tablist');
      if (orientation === 'vertical') syncAttr(seg, 'aria-orientation', 'vertical');
      else if (seg.getAttribute('aria-orientation') === 'vertical' && orientation === 'horizontal') seg.removeAttribute('aria-orientation');
    } else if (kind === 'radio') {
      const role = seg.getAttribute('role');
      if (!role || role === 'group') syncAttr(seg, 'role', 'radiogroup');
      if (orientation === 'vertical') syncAttr(seg, 'aria-orientation', 'vertical');
    } else if (!seg.hasAttribute('role')) {
      syncAttr(seg, 'role', 'group');
    }
    if (config.ariaLabel && seg.getAttribute('aria-label') !== config.ariaLabel) {
      seg.setAttribute('aria-label', config.ariaLabel);
    }
    seg.setAttribute('data-switch-kind', kind);
    seg.setAttribute('data-switch-orientation', orientation);
  };

  const refresh = (animate = false, forceInstant = false): void => {
    if (destroyed) return;
    const opts = config.options().filter((o) => o !== thumb && (o === seg || !o.hasAttribute(THUMB_ATTR)));
    kind = resolveKind(opts);
    orientation = config.orientation !== 'auto'
      ? config.orientation
      : (seg.getAttribute('aria-orientation') === 'vertical' ? 'vertical' : 'horizontal');
    applyContainerAria();
    const active = resolveActive(opts);
    applyAria(opts, active);
    if (active && active !== lastScrolledActive) {
      const hadActive = lastScrolledActive !== null;
      lastScrolledActive = active;
      // 首次绑定直接就位，不把列表从顶部哐当滚到当前项；之后切换才平滑跟随。
      ensureVisible(active, hadActive && animate && !prefersReducedMotion());
    }
    place(animate, forceInstant, active);
    mutationObserver.takeRecords();
  };

  const move = (from: HTMLElement, dir: 1 | -1, opts: HTMLElement[]): void => {
    const enabled = opts.filter((o) => !isDisabledOption(o));
    if (!enabled.length) return;
    const index = enabled.indexOf(from);
    const next = index < 0
      ? enabled[dir === 1 ? 0 : enabled.length - 1]
      : enabled[(index + dir + enabled.length) % enabled.length];
    if (!next || next === from) return;
    next.click();
    next.focus({ preventScroll: true });
  };

  const onKeydown = (event: KeyboardEvent): void => {
    if (destroyed || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
    const target = event.target as HTMLElement | null;
    if (!target || !seg.contains(target)) return;
    const opts = config.options();
    const current = opts.find((o) => o === target || o.contains(target));
    if (!current) return;
    const key = event.key;
    if ((key === 'Enter' || key === ' ' || key === 'Spacebar') && !isButton(current)) {
      event.preventDefault();
      event.stopPropagation();
      current.click();
      return;
    }
    const vertical = orientation === 'vertical' || orientation === 'both';
    const horizontal = orientation === 'horizontal' || orientation === 'both';
    const enabled = opts.filter((o) => !isDisabledOption(o));
    if (!enabled.length) return;
    if (key === 'ArrowRight' && horizontal) {
      event.preventDefault();
      event.stopPropagation();
      move(current, 1, opts);
    } else if (key === 'ArrowLeft' && horizontal) {
      event.preventDefault();
      event.stopPropagation();
      move(current, -1, opts);
    } else if (key === 'ArrowDown' && vertical) {
      event.preventDefault();
      event.stopPropagation();
      move(current, 1, opts);
    } else if (key === 'ArrowUp' && vertical) {
      event.preventDefault();
      event.stopPropagation();
      move(current, -1, opts);
    } else if (key === 'Home' || key === 'End') {
      event.preventDefault();
      event.stopPropagation();
      const next = key === 'Home' ? enabled[0] : enabled[enabled.length - 1];
      if (next && next !== current) {
        next.click();
        next.focus({ preventScroll: true });
      }
    }
  };

  const mutationObserver = new MutationObserver((records) => {
    if (destroyed) return;
    let relevant = false;
    for (const record of records) {
      if (record.type === 'childList') {
        relevant = true;
        break;
      }
      if (record.type === 'attributes' && record.target !== thumb) {
        relevant = true;
        break;
      }
    }
    if (relevant) refresh(true);
  });
  mutationObserver.observe(seg, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['class', 'disabled', 'hidden', 'aria-checked', 'aria-selected', 'aria-pressed', 'aria-expanded'],
  });

  const resizeObserver = typeof ResizeObserver !== 'undefined'
    ? new ResizeObserver(() => {
      if (!destroyed) refresh(true);
    })
    : null;
  resizeObserver?.observe(seg);
  seg.addEventListener('keydown', onKeydown);

  const destroy = (): void => {
    if (destroyed) return;
    destroyed = true;
    mutationObserver.disconnect();
    resizeObserver?.disconnect();
    seg.removeEventListener('keydown', onKeydown);
    seg.removeAttribute('data-switch-bound');
    seg.removeAttribute('data-switch-kind');
    seg.removeAttribute('data-switch-orientation');
    delete seg.dataset.segThumb;
    if (thumb) {
      thumb.style.opacity = '';
      thumb.style.transition = '';
      thumb.removeAttribute(THUMB_ATTR);
      thumb.removeAttribute('data-switch-visible');
      thumb = null;
    }
    handles.delete(seg);
  };

  const handle: TrackHandle = { refresh, destroy };
  handles.set(seg, handle);
  refresh(false);
  return handle;
}

/* ------------------------------------------------------------------ */
/* 自动接管存量 DOM                                                     */
/* ------------------------------------------------------------------ */

function findOrInjectThumb(seg: HTMLElement, rule: TrackRule): HTMLElement | null {
  if (!rule.thumbClass) return null;
  const existing = Array.from(seg.children).find((child): child is HTMLElement =>
    child instanceof HTMLElement && (child.hasAttribute(THUMB_ATTR) || KNOWN_THUMBS.some((name) => child.classList.contains(name)) || child.classList.contains(rule.thumbClass as string)));
  if (existing) {
    existing.setAttribute(THUMB_ATTR, '');
    existing.setAttribute('aria-hidden', 'true');
    if (!existing.classList.contains(rule.thumbClass)) existing.classList.add(rule.thumbClass);
    return existing;
  }
  const thumb = h('div', { class: rule.thumbClass, [THUMB_ATTR]: '', 'aria-hidden': 'true' });
  seg.prepend(thumb);
  return thumb;
}

function optionsFor(seg: HTMLElement, rule: TrackRule): HTMLElement[] {
  const found: HTMLElement[] = [];
  for (const el of Array.from(seg.querySelectorAll<HTMLElement>(rule.option))) {
    if (el.hasAttribute(THUMB_ATTR) || el.closest(TRACK_SELECTOR) !== seg) continue;
    found.push(el);
  }
  return found;
}

function bindAutoTrack(seg: HTMLElement, rule: TrackRule): void {
  const thumb = findOrInjectThumb(seg, rule);
  bindTrack(seg, {
    options: () => optionsFor(seg, rule),
    kind: rule.kind,
    orientation: rule.orientation,
    thumb,
  });
}

function destroyTrackTree(node: Node): void {
  if (!(node instanceof HTMLElement)) return;
  const tracked: HTMLElement[] = [];
  if (handles.has(node)) tracked.push(node);
  node.querySelectorAll<HTMLElement>('[data-switch-bound]').forEach((el) => {
    if (handles.has(el)) tracked.push(el);
  });
  for (const el of tracked) handles.get(el)?.destroy();
}

function enhanceTrackTree(node: Element, force: boolean): void {
  if (!(node instanceof HTMLElement)) return;
  const consider = (el: HTMLElement): void => {
    if (handles.has(el) || !el.matches(TRACK_SELECTOR)) return;
    const rule = ruleFor(el);
    if (!rule) return;
    if (rule.generic && !force && optionsFor(el, rule).length < 2) return;
    bindAutoTrack(el, rule);
  };
  consider(node);
  node.querySelectorAll<HTMLElement>(TRACK_SELECTOR).forEach(consider);
}

export interface SwitchHub {
  /** 重新同步范围内所有已绑定控件（面板重建、字体就绪、宽度补间前后调用）。 */
  refresh(animate?: boolean): void;
  destroy(): void;
}

export interface InstallSwitchOptions {
  /** 初始扫描范围，默认整个 document.body。 */
  observeRoot?: HTMLElement;
}

/** 安装全局自动接管：新增节点自动接入，移除节点自动释放观察器。 */
export function installSwitchControls(options: InstallSwitchOptions = {}): SwitchHub {
  const observeRoot = options.observeRoot ?? document.body;
  let destroyed = false;
  enhanceTrackTree(observeRoot, true);
  const observer = new MutationObserver((records) => {
    if (destroyed) return;
    for (const record of records) {
      record.removedNodes.forEach((removed) => {
        if (!removed.isConnected) destroyTrackTree(removed);
      });
      record.addedNodes.forEach((added) => {
        if (added.nodeType === Node.ELEMENT_NODE && added.isConnected) enhanceTrackTree(added as Element, false);
      });
    }
  });
  observer.observe(observeRoot, { childList: true, subtree: true });
  const fonts = typeof document !== 'undefined' ? document.fonts : undefined;
  let fontsAlive = true;
  fonts?.ready.then(() => {
    if (!destroyed && fontsAlive) refreshTree(observeRoot, false);
  }).catch(() => { /* 字体就绪失败不影响控件 */ });
  return {
    refresh(animate = false): void {
      refreshTree(observeRoot, animate);
    },
    destroy(): void {
      if (destroyed) return;
      destroyed = true;
      fontsAlive = false;
      observer.disconnect();
      destroyTrackTree(observeRoot);
    },
  };
}

function refreshTree(root: HTMLElement, animate: boolean): void {
  if (handles.has(root)) handles.get(root)?.refresh(animate);
  root.querySelectorAll<HTMLElement>('[data-switch-bound]').forEach((el) => handles.get(el)?.refresh(animate));
}

/**
 * 同步范围内所有切换控件。
 * animate=false（默认）直接落位，适合面板宽度补间 / 字体变化 / 布局重排之后；
 * animate=true 让选中项已变化的控件走弹簧过渡（一般由控件自身的 class 变更自动触发，无需手调）。
 */
export function refreshSwitchControls(root: Element | Document = document, animate = false): void {
  const query = root instanceof Document ? root.documentElement : root;
  if (!(query instanceof HTMLElement)) return;
  refreshTree(query, animate === true);
}

/** 元素是否已接入统一内核。 */
export function isSwitchControlled(el: Element): boolean {
  return el instanceof HTMLElement && handles.has(el);
}

/* ------------------------------------------------------------------ */
/* 命令式 API：新代码直接生成统一结构                                    */
/* ------------------------------------------------------------------ */

export interface SegmentedItem<T extends SwitchValue = string> {
  value: T;
  label: string;
  title?: string;
  disabled?: boolean;
  /** 额外属性（data-qa、data-length、data-enabled…）。 */
  attrs?: Record<string, string>;
}

export interface SegmentedOptions<T extends SwitchValue = string> {
  items: ReadonlyArray<SegmentedItem<T>>;
  value?: T;
  onChange?: (value: T) => void;
  /** 视觉家族，默认 'quick-seg-slider'（便捷设置同款滑块）。 */
  className?: string;
  /** 覆盖按钮 class（默认按家族推导：quick-tab / quick-seg-btn / seg-btn / ts-seg-btn）。 */
  itemClass?: string;
  /** 覆盖滑块 class。 */
  thumbClass?: string;
  ariaLabel?: string;
  ariaKind?: SwitchKind;
  orientation?: SwitchOrientation;
  rootAttrs?: Record<string, string>;
  /**
   * 每次激活某一项（含再次点击当前已选项）都回调；语义与 onChange（仅值变化才回调）不同。
   * 与 selectOnClick:false 搭配时由调用方在异步流程结束后用 setValue 驱动选中态。
   */
  onPick?: (value: T) => void;
  /** 默认 true：点击即切换自身选中态；false 时只触发 onPick，由调用方 setValue。 */
  selectOnClick?: boolean;
  /** 按钮上阻止 pointerdown 冒泡（快捷设置等面板里防止拖拽/失焦逻辑误触）。 */
  guardPointer?: boolean;
}

export interface SegmentedControl<T extends SwitchValue = string> {
  root: HTMLDivElement;
  buttons: Array<{ value: T; button: HTMLButtonElement }>;
  getValue(): T | undefined;
  setValue(value: T, opts?: { animate?: boolean; silent?: boolean }): void;
  setDisabled(disabled: boolean): void;
  refresh(animate?: boolean): void;
  destroy(): void;
}

function familyOf(className: string): { item: string; thumb: string } {
  const tokens = className.split(/\s+/);
  if (tokens.includes('quick-tabs')) return { item: 'quick-tab', thumb: 'quick-thumb' };
  if (tokens.includes('ts-seg')) return { item: 'ts-seg-btn', thumb: 'seg-thumb' };
  if (tokens.includes('seg')) return { item: 'seg-btn', thumb: 'seg-thumb' };
  return { item: 'quick-seg-btn', thumb: 'quick-seg-thumb' };
}

export function createSegmented<T extends SwitchValue = string>(options: SegmentedOptions<T>): SegmentedControl<T> {
  const className = options.className ?? 'quick-seg-slider';
  const family = familyOf(className);
  const itemClass = options.itemClass ?? family.item;
  const thumbClass = options.thumbClass ?? family.thumb;
  const root = h('div', {
    class: `sw-seg ${className}`,
    'data-switch': 'segmented',
    ...(options.rootAttrs ?? {}),
  });
  const thumb = h('div', { class: thumbClass, [THUMB_ATTR]: '', 'aria-hidden': 'true' });
  root.append(thumb);

  interface Entry { item: SegmentedItem<T>; button: HTMLButtonElement; }
  const entries: Entry[] = [];
  let current: T | undefined = options.value;
  let handle: TrackHandle | null = null;
  const selectOnClick = options.selectOnClick !== false;

  for (const item of options.items) {
    const button = h('button', {
      type: 'button',
      class: itemClass,
      ...(item.title ? { title: item.title } : {}),
      ...(item.attrs ?? {}),
    }, item.label);
    if (item.disabled) {
      button.disabled = true;
      button.setAttribute('aria-disabled', 'true');
    }
    if (options.guardPointer) {
      button.addEventListener('pointerdown', (event) => {
        event.preventDefault();
        event.stopPropagation();
      });
    }
    button.addEventListener('click', () => {
      if (button.disabled || button.getAttribute('aria-disabled') === 'true') return;
      if (!selectOnClick) {
        options.onPick?.(item.value);
        return;
      }
      if (Object.is(current, item.value)) {
        handle?.refresh(true);
        options.onPick?.(item.value);
        return;
      }
      setValue(item.value, { animate: true });
      options.onPick?.(item.value);
    });
    entries.push({ item, button });
    root.append(button);
  }

  const paint = (animate: boolean): void => {
    for (const entry of entries) {
      entry.button.classList.toggle('is-on', Object.is(current, entry.item.value));
    }
    if (typeof current === 'boolean') root.classList.toggle('is-on', current === true);
    handle?.refresh(animate);
  };

  const setValue = (value: T, opts: { animate?: boolean; silent?: boolean } = {}): void => {
    const changed = !Object.is(current, value);
    current = value;
    paint(opts.animate !== false);
    if (changed && !opts.silent) options.onChange?.(value);
  };

  const control: SegmentedControl<T> = {
    root,
    buttons: entries.map((entry) => ({ value: entry.item.value, button: entry.button })),
    getValue: () => current,
    setValue,
    setDisabled(disabled: boolean): void {
      root.classList.toggle('is-disabled', disabled);
      for (const entry of entries) entry.button.disabled = disabled || entry.item.disabled === true;
      handle?.refresh(false);
    },
    refresh(animate = false): void {
      handle?.refresh(animate);
    },
    destroy(): void {
      handle?.destroy();
      handle = null;
    },
  };

  handle = bindTrack(root, {
    options: () => entries.map((entry) => entry.button),
    kind: options.ariaKind ?? 'radio',
    orientation: options.orientation ?? 'horizontal',
    thumb,
    ariaLabel: options.ariaLabel,
  });
  paint(false);
  return control;
}

export interface SwitchOptions {
  value?: boolean;
  onChange?: (value: boolean) => void;
  className?: string;
  ariaLabel?: string;
  disabled?: boolean;
  labels?: [string, string];
  titles?: [string, string];
  rootAttrs?: Record<string, string>;
}

export interface SwitchControl {
  root: HTMLDivElement;
  buttons: [HTMLButtonElement, HTMLButtonElement];
  getValue(): boolean;
  setValue(value: boolean, opts?: { animate?: boolean; silent?: boolean }): void;
  setDisabled(disabled: boolean): void;
  refresh(animate?: boolean): void;
  destroy(): void;
}

/**
 * 统一开关：结构与 .pill-switch 兼容（root.is-on + 两枚 .pill-switch-btn + 滑块）。
 * onClick 语义与旧 pillSwitch 一致：只有值真的变化才回调。
 */
export function createSwitch(options: SwitchOptions = {}): SwitchControl {
  let current = options.value === true;
  let disabled = options.disabled === true;
  const labels = options.labels ?? ['关', '开'];
  const root = h('div', {
    class: `pill-switch sw-switch${options.className ? ` ${options.className}` : ''}`,
    ...(options.rootAttrs ?? {}),
  });
  if (options.ariaLabel) root.setAttribute('aria-label', options.ariaLabel);
  const thumb = h('div', { class: 'pill-switch-thumb', [THUMB_ATTR]: '', 'aria-hidden': 'true' });
  root.append(thumb);
  const buttons = [0, 1].map((index) => h('button', {
    type: 'button',
    class: 'pill-switch-btn',
    ...(options.titles?.[index] ? { title: options.titles[index] } : {}),
  }, labels[index])) as [HTMLButtonElement, HTMLButtonElement];
  for (const button of buttons) root.append(button);

  let handle: TrackHandle | null = null;
  const paint = (animate: boolean): void => {
    root.classList.toggle('is-on', current);
    buttons[0].classList.toggle('is-on', !current);
    buttons[1].classList.toggle('is-on', current);
    root.classList.toggle('is-disabled', disabled);
    handle?.refresh(animate);
  };
  const setValue = (value: boolean, opts: { animate?: boolean; silent?: boolean } = {}): void => {
    const next = value === true;
    const changed = next !== current;
    current = next;
    paint(opts.animate !== false);
    if (changed && !opts.silent) options.onChange?.(next);
  };
  buttons.forEach((button, index) => {
    button.addEventListener('click', () => {
      if (disabled || button.disabled) return;
      setValue(index === 1, { animate: true });
    });
  });
  handle = bindTrack(root, {
    options: () => buttons,
    kind: 'pressed',
    orientation: 'horizontal',
    thumb,
  });
  paint(false);
  return {
    root,
    buttons,
    getValue: () => current,
    setValue,
    setDisabled(next: boolean): void {
      disabled = next === true;
      for (const button of buttons) button.disabled = disabled;
      paint(false);
    },
    refresh(animate = false): void {
      handle?.refresh(animate);
    },
    destroy(): void {
      handle?.destroy();
      handle = null;
    },
  };
}
