/**
 * 原版首页就地编辑器。
 *
 * 点「排版」不重建页面：GitHub 原版首页的 DOM、尺寸、位置保持原样，只在其上叠加
 * 悬浮工具栏、选中框与主题面板；切换主题时把插件主题就地挂到所选模块的原始占位上，
 * 其余模块继续由原版首页原样渲染。
 * 用户真正拖动或缩放某张卡片时，才把当前首页的实测位置/尺寸换算到 48 列网格
 * （行高 30px、间距 15px），之后每张卡片按网格坐标自由移动、缩放，持久化并支持撤销。
 */
import '../styles/homeTiles.css';
import '../styles/classicHomeEditor.css';
import { h } from './dom';
import { prefersReducedMotion } from './motion';
import { getPluginSetting, setPluginSetting } from './pluginSettingsRegistry';
import {
  listHomeTiles, onHomeTilesChanged, resolveHomeTileTheme,
  type RegisteredHomeTile, type TileRenderContext, type TileView,
} from './tileRegistry';

const THEMES_KEY = 'zilux2.home.themes.v1';
const SIZES_KEY = 'zilux2.home.sizes.v1';
const LAYOUT_KEY = 'zilux2.home.layout.v1';
const MAX_HISTORY = 40;
type SizePreset = 'small' | 'standard' | 'large';
const SIZE_PRESETS: ReadonlyArray<readonly [SizePreset, string]> = [['small', '小'], ['standard', '标准'], ['large', '大']];
const SWATCHES: ReadonlyArray<readonly [string, string]> = [
  ['#7c3aed', '#06b6d4'], ['#f8fafc', '#94a3b8'], ['#4ade80', '#0ea5e9'], ['#38bdf8', '#6366f1'],
  ['#22d3ee', '#a855f7'], ['#f59e0b', '#7c2d12'], ['#fde68a', '#b45309'], ['#f5f1e9', '#b91c1c'],
  ['#fb923c', '#e11d48'], ['#c4b5fd', '#4c1d95'], ['#f0ff52', '#111111'], ['#60a5fa', '#0f172a'],
  ['#6ee7b7', '#065f46'], ['#facc15', '#111827'], ['#c4b5fd', '#3b0764'], ['#56d5ff', '#082f49'],
  ['#f472b6', '#3b0764'], ['#eae5d9', '#4b5563'], ['#b7ffc6', '#052e16'], ['#a78bfa', '#22d3ee'],
];
const CHEVRON_SVG = '<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 6l4 4 4-4"/></svg>';
const UNDO_SVG = '<svg viewBox="0 0 20 20" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7.2 4.6 3.8 8l3.4 3.4"/><path d="M3.8 8h7.4a4.2 4.2 0 0 1 0 8.4H8.6"/></svg>';
const RESIZE_SVG = '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" aria-hidden="true"><path d="M13.5 6.5v7h-7"/><path d="M9.5 13.5l4-4"/></svg>';

/** 自由编排网格：48 列 × 30px 行高 × 15px 间距（与拖拽/缩放坐标共用一套换算）。 */
const GRID_COLUMNS = 48;
const GRID_GAP = 15;
const GRID_ROW_HEIGHT = 30;
const GRID_ROW_STRIDE = GRID_ROW_HEIGHT + GRID_GAP;
const MAX_FREE_ROWS = 2000;
const FREE_DRAG_THRESHOLD = 4;
/** 页面内容宽度小于该值时退回原版响应式布局，避免 48 列网格被挤成细条。 */
const MIN_FREE_CONTENT_WIDTH = 960;
/** 页面顶部留给顶栏与悬浮工具栏的默认空白（无历史 topPad 时的兜底）。 */
const DEFAULT_FREE_TOP_GAP = 120;

interface FreeLayoutItem {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface FreeSize {
  w: number;
  h: number;
}

type FreeTileKind = 'hero' | 'collection' | 'recent' | 'soda' | 'section';

interface GridMetrics {
  left: number;
  top: number;
  width: number;
  colStride: number;
  rowStride: number;
  /** 当前 grid-auto 顶部内边距（px，含自由编排时为避开顶栏写入的补偿）。 */
  padTop: number;
}

interface FreePressState {
  pointerId: number;
  id: string;
  slot: HTMLElement;
  startX: number;
  startY: number;
  /** 交互开始时是否还没有自由布局（取消时要整张网格撤掉）。 */
  fresh: boolean;
  snapshot: EditorSnapshot;
}

interface FreeDragState extends FreePressState {
  lastX: number;
  lastY: number;
  offsetX: number;
  offsetY: number;
  originX: number;
  originY: number;
  w: number;
  h: number;
  previewX: number;
  previewY: number;
}

interface FreeResizeState extends FreePressState {
  originW: number;
  originH: number;
  x: number;
  y: number;
  w: number;
  h: number;
  minW: number;
  minH: number;
  colStride: number;
  rowStride: number;
  /** 首次真正跨过半格后才抓取基线并进入网格，避免按下手柄就整页重排。 */
  active: boolean;
}

function clampInt(value: number, min: number, max: number): number {
  const n = Number.isFinite(value) ? Math.round(value) : min;
  return Math.min(max, Math.max(min, n));
}

function freeOverlaps(a: FreeLayoutItem, b: FreeLayoutItem): boolean {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

function freeTileKind(id: string): FreeTileKind {
  if (id === 'today' || id === 'radar') return 'hero';
  if (id.startsWith('collection:')) return 'collection';
  if (id === 'recent') return 'recent';
  if (id === 'soda') return 'soda';
  return 'section';
}

function sanitizeFreeItem(raw: unknown): FreeLayoutItem | null {
  if (!raw || typeof raw !== 'object') return null;
  const data = raw as Record<string, unknown>;
  const x = Number(data.x);
  const y = Number(data.y);
  const w = Number(data.w);
  const h = Number(data.h);
  if (![x, y, w, h].every(Number.isFinite)) return null;
  const cw = clampInt(w, 1, GRID_COLUMNS);
  const cx = clampInt(x, 0, GRID_COLUMNS - cw);
  const cy = clampInt(y, 0, MAX_FREE_ROWS - 1);
  const ch = clampInt(h, 1, MAX_FREE_ROWS - cy);
  return { x: cx, y: cy, w: cw, h: ch };
}

export interface ClassicHomeEditorOptions {
  page: HTMLElement;
  host: HTMLElement;
  onToast?: (text: string, kind?: 'info' | 'success' | 'warn' | 'error') => void;
  onOpenSettings?: (key?: string) => void;
  onEditChange?: (editing: boolean) => void;
}

interface MountedThemeView {
  theme: string;
  mount: HTMLElement;
  view?: TileView;
}

interface EditorSnapshot {
  themes: Record<string, string>;
  sizes: Record<string, SizePreset>;
  layout: Record<string, FreeLayoutItem>;
  baseline: Record<string, FreeLayoutItem>;
  topPad: number | null;
}

interface EditorPopover {
  root: HTMLElement;
  trigger: HTMLElement;
  record: RegisteredHomeTile;
  slot: HTMLElement;
  previewStage: HTMLElement;
  previewName: HTMLElement;
  previewHint: HTMLElement;
  options: Map<string, HTMLButtonElement>;
  previews: Map<string, HTMLElement>;
  activeTheme: string;
  cleanup: () => void;
}

export class ClassicHomeEditor {
  private readonly toolbar: HTMLElement;
  private readonly title: HTMLElement;
  private readonly hint: HTMLElement;
  private readonly inspector: HTMLElement;
  private readonly sizeLabel: HTMLElement;
  private readonly sizePresets: HTMLElement;
  private readonly sizeButtons = new Map<SizePreset, HTMLButtonElement>();
  private readonly themeDivider: HTMLElement;
  private readonly themeTrigger: HTMLButtonElement;
  private readonly undoButton: HTMLButtonElement;
  private readonly resetButton: HTMLButtonElement;
  private readonly doneButton: HTMLButtonElement;
  private editing = false;
  private selectedId: string | null = null;
  private popover: EditorPopover | null = null;
  private readonly themes = new Map<string, string>();
  private readonly sizes = new Map<string, SizePreset>();
  /** 自由编排：每张卡片在 48 列网格里的位置与尺寸；baseline 是首次进入自由编排时的原版尺寸。 */
  private readonly layout = new Map<string, FreeLayoutItem>();
  private readonly baseline = new Map<string, FreeLayoutItem>();
  /** 自由网格的顶部内边距（px）：把原版首页首张卡片上方的顶栏/标题留白折算进网格，避免第 0 行钻到顶栏底下。 */
  private topPad: number | null = null;
  private readonly basePadTop: number;
  private freePress: FreePressState | null = null;
  private freeDrag: FreeDragState | null = null;
  private freeResize: FreeResizeState | null = null;
  /** 拖动/缩放过程中的实时草稿布局：从交互开始时的基准布局重算，被压住的卡片当场让位。 */
  private freeDraft: Map<string, FreeLayoutItem> | null = null;
  /** 已经套到页面上的草稿位置，用来判断哪些卡片需要移动并做补间。 */
  private freeDraftApplied: Map<string, FreeLayoutItem> = new Map();
  private freeCaptureSlot: HTMLElement | null = null;
  private dragScrollRaf = 0;
  private freeLayoutApplied = false;
  private suppressClickAt = 0;
  private suppressClickId: string | null = null;
  private readonly resizeKnob: HTMLButtonElement;
  private readonly dropPreview: HTMLElement;
  private pageObserver?: ResizeObserver;
  private readonly history: EditorSnapshot[] = [];
  private readonly mountedViews = new Map<string, MountedThemeView>();
  private readonly renderTokens = new Map<string, number>();
  private generation = 0;
  private readonly prewarmedKeys = new Set<string>();
  private readonly disposers: Array<() => void> = [];

  private readonly onPageClick = (event: MouseEvent): void => {
    if (!this.editing) return;
    const target = event.target as HTMLElement | null;
    const slot = target?.closest<HTMLElement>('[data-tile-id]');
    // 拖动/缩放结束后浏览器补发的 click 不应再把落点当作一次点选。
    if (Date.now() - this.suppressClickAt < 350 && (!slot || slot.dataset.tileId === this.suppressClickId)) {
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      return;
    }
    if (!slot || !this.options.page.contains(slot)) return;
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();
    this.select(slot.dataset.tileId ?? null);
  };

  private readonly onKeyDown = (event: KeyboardEvent): void => {
    if (!this.editing) return;
    if (this.freeDrag || this.freeResize) {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        this.cancelFreeInteraction();
      }
      return;
    }
    if (event.key === 'Escape') {
      if (this.popover) {
        event.preventDefault();
        const trigger = this.popover.trigger;
        this.closePopover();
        trigger.focus({ preventScroll: true });
        return;
      }
      if ((event.target as HTMLElement | null)?.closest('input, textarea, select, [contenteditable="true"]')) return;
      event.preventDefault();
      this.exit();
      return;
    }
    if ((event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === 'z') {
      if ((event.target as HTMLElement | null)?.closest('input, textarea, select, [contenteditable="true"]')) return;
      if (this.history.length === 0) return;
      event.preventDefault();
      this.undo();
    }
  };

  private readonly onPagePointerDown = (event: PointerEvent): void => {
    if (!this.editing) return;
    if (this.freeDrag || this.freeResize) return;
    if (this.freePress && this.freePress.pointerId !== event.pointerId) return;
    if (event.isPrimary === false) return;
    this.freePress = null;
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    const target = event.target as HTMLElement | null;
    const slot = target?.closest<HTMLElement>('[data-tile-id]');
    if (!slot || !this.options.page.contains(slot)) return;
    const id = slot.dataset.tileId ?? '';
    if (!id) return;
    this.freePress = {
      pointerId: event.pointerId,
      id,
      slot,
      startX: event.clientX,
      startY: event.clientY,
      fresh: this.layout.size === 0,
      snapshot: this.snapshot(),
    };
  };

  private readonly onWindowPointerMove = (event: PointerEvent): void => {
    // 鼠标拖拽中途丢失 pointerup（切窗/系统弹窗/捕获被抢）时，回到页面继续移动会收到 buttons=0 的 pointermove：
    // 直接收回手势，避免悬停变成幽灵拖动或下一次点击误提交。
    if (event.pointerType === 'mouse' && event.buttons === 0 && (this.freePress || this.freeDrag || this.freeResize)) {
      this.freePress = null;
      if (this.freeDrag) this.finishFreeDrag(false);
      if (this.freeResize) this.finishFreeResize(false);
      return;
    }
    const resize = this.freeResize;
    if (resize && event.pointerId === resize.pointerId) {
      this.updateFreeResize(event);
      return;
    }
    const drag = this.freeDrag;
    if (drag && event.pointerId === drag.pointerId) {
      drag.lastX = event.clientX;
      drag.lastY = event.clientY;
      event.preventDefault();
      this.updateFreeDragPreview(drag);
      return;
    }
    const press = this.freePress;
    if (press && event.pointerId === press.pointerId) {
      if (Math.hypot(event.clientX - press.startX, event.clientY - press.startY) < FREE_DRAG_THRESHOLD) return;
      this.activateFreeDrag(press, event);
    }
  };

  private readonly onWindowPointerUp = (event: PointerEvent): void => {
    const resize = this.freeResize;
    if (resize && event.pointerId === resize.pointerId) {
      this.finishFreeResize(true);
      return;
    }
    const drag = this.freeDrag;
    if (drag && event.pointerId === drag.pointerId) {
      this.finishFreeDrag(true);
      return;
    }
    if (this.freePress && event.pointerId === this.freePress.pointerId) this.freePress = null;
  };

  private readonly onWindowBlur = (): void => {
    this.freePress = null;
    if (this.freeDrag || this.freeResize) this.cancelFreeInteraction();
  };

  private readonly onFreeLostCapture = (event: Event): void => {
    const pointerId = (event as PointerEvent).pointerId;
    if (this.freeDrag && this.freeDrag.pointerId === pointerId) this.finishFreeDrag(false);
  };

  private readonly onWindowPointerCancel = (event: PointerEvent): void => {
    const resize = this.freeResize;
    if (resize && event.pointerId === resize.pointerId) {
      this.finishFreeResize(false);
      return;
    }
    const drag = this.freeDrag;
    if (drag && event.pointerId === drag.pointerId) {
      this.finishFreeDrag(false);
      return;
    }
    if (this.freePress && event.pointerId === this.freePress.pointerId) this.freePress = null;
  };

  private readonly onPageScroll = (): void => {
    if (!this.editing) return;
    this.positionResizeKnob();
  };

  private readonly onWindowResize = (): void => {
    this.onPageResize();
  };

  private readonly tickFreeDragScroll = (): void => {
    this.dragScrollRaf = 0;
    const drag = this.freeDrag;
    if (!drag || !drag.slot.isConnected) return;
    const page = this.options.page;
    const rect = page.getBoundingClientRect();
    let delta = 0;
    if (drag.lastY < rect.top + 150) delta = -Math.min(18, Math.ceil((rect.top + 150 - drag.lastY) / 4));
    else if (drag.lastY > rect.bottom - 96) delta = Math.min(18, Math.ceil((drag.lastY - (rect.bottom - 96)) / 4));
    if (delta !== 0) {
      const before = page.scrollTop;
      page.scrollTop += delta;
      if (page.scrollTop !== before) this.updateFreeDragPreview(drag);
    }
    this.dragScrollRaf = requestAnimationFrame(this.tickFreeDragScroll);
  };

  constructor(private readonly options: ClassicHomeEditorOptions) {
    this.basePadTop = parseFloat(getComputedStyle(options.page).paddingTop) || 0;
    this.loadThemes();
    this.loadSizes();
    this.loadLayout();
    this.title = h('span', { class: 'tile-toolbar-title tile-selection-name', text: '排版' });
    this.hint = h('div', { class: 'tile-board-hint home-toolbar-subtitle', text: '点按卡片 · 拖动卡片移动 · 拖右下角缩放' });
    this.sizeLabel = h('span', { class: 'tile-selection-size' });
    this.sizeLabel.hidden = true;
    this.themeTrigger = h('button', {
      class: 'tile-theme-trigger',
      type: 'button',
      title: '选择卡片主题并预览',
      'aria-label': '选择卡片主题',
      'aria-haspopup': 'dialog',
      'aria-expanded': 'false',
    },
      h('span', { class: 'tile-theme-trigger-glyph', 'aria-hidden': 'true' }),
      h('span', { class: 'tile-theme-trigger-name' }),
      h('span', { class: 'tile-theme-trigger-arrow', html: CHEVRON_SVG, 'aria-hidden': 'true' }),
    ) as HTMLButtonElement;
    this.themeTrigger.addEventListener('pointerdown', (event) => event.stopPropagation());
    this.themeTrigger.addEventListener('click', (event) => {
      event.stopPropagation();
      this.togglePopover();
    });
    this.sizePresets = h('div', {
      class: 'home-size-presets',
      role: 'group',
      'aria-label': '卡片大小',
    });
    for (const [preset, label] of SIZE_PRESETS) {
      const button = h('button', {
        class: 'home-size-btn',
        type: 'button',
        'data-size': preset,
        'aria-pressed': 'false',
        title: preset === 'small' ? '小号卡片' : preset === 'large' ? '大号卡片' : 'GitHub 原版尺寸',
      },
        h('span', { class: 'home-size-glyph', 'aria-hidden': 'true' }),
        h('span', { text: label }),
      ) as HTMLButtonElement;
      button.addEventListener('click', () => this.setSelectedSize(preset));
      this.sizeButtons.set(preset, button);
      this.sizePresets.append(button);
    }
    this.themeDivider = h('span', { class: 'home-toolbar-divider', 'aria-hidden': 'true' });
    this.inspector = h('div', { class: 'tile-inspector' },
      this.sizePresets,
      this.themeDivider,
      this.themeTrigger,
    );
    this.undoButton = h('button', {
      class: 'tile-board-btn tile-undo-btn home-toolbar-icon-btn',
      type: 'button',
      html: UNDO_SVG,
      'aria-label': '撤销上一步修改',
      title: '撤销上一步主题修改（Ctrl+Z）',
    }) as HTMLButtonElement;
    this.undoButton.addEventListener('click', () => this.undo());
    this.resetButton = h('button', {
      class: 'tile-board-btn tile-reset-btn',
      type: 'button',
      text: '恢复原版',
      title: '把所有卡片恢复为 GitHub 原版主题与尺寸',
    }) as HTMLButtonElement;
    this.resetButton.addEventListener('click', () => this.resetThemes());
    this.doneButton = h('button', {
      class: 'tile-board-btn tile-edit-toggle is-on home-toolbar-done',
      type: 'button',
      text: '完成',
      title: '退出排版',
    }) as HTMLButtonElement;
    this.doneButton.addEventListener('click', () => this.exit());
    this.toolbar = h('div', {
      class: 'home-edit-toolbar',
      role: 'toolbar',
      'aria-label': '首页排版与主题',
    },
      h('div', { class: 'home-toolbar-lead' },
        h('div', { class: 'home-toolbar-heading' }, this.title, this.sizeLabel),
        this.hint,
      ),
      h('div', { class: 'home-toolbar-center' }, this.inspector),
      h('div', { class: 'tile-board-actions home-toolbar-actions' }, this.undoButton, this.resetButton, this.doneButton),
    );
    options.host.append(this.toolbar);
    this.resizeKnob = h('button', {
      class: 'home-free-resize',
      type: 'button',
      title: '拖动调整卡片大小',
      'aria-label': '拖动调整卡片大小',
    }) as HTMLButtonElement;
    this.resizeKnob.innerHTML = RESIZE_SVG;
    this.resizeKnob.hidden = true;
    this.resizeKnob.addEventListener('pointerdown', (event) => this.beginKnobResize(event));
    options.host.append(this.resizeKnob);
    this.dropPreview = h('div', { class: 'home-free-drop-preview', 'aria-hidden': 'true' });
    options.page.addEventListener('click', this.onPageClick, true);
    options.page.addEventListener('pointerdown', this.onPagePointerDown);
    options.page.addEventListener('scroll', this.onPageScroll, { passive: true });
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('pointermove', this.onWindowPointerMove, { passive: false });
    window.addEventListener('pointerup', this.onWindowPointerUp);
    window.addEventListener('pointercancel', this.onWindowPointerCancel);
    window.addEventListener('resize', this.onWindowResize);
    window.addEventListener('blur', this.onWindowBlur);
    if (typeof ResizeObserver === 'function') {
      this.pageObserver = new ResizeObserver(() => this.onPageResize());
      this.pageObserver.observe(options.page);
    }
    this.disposers.push(() => options.page.removeEventListener('click', this.onPageClick, true));
    this.disposers.push(() => options.page.removeEventListener('pointerdown', this.onPagePointerDown));
    this.disposers.push(() => options.page.removeEventListener('scroll', this.onPageScroll));
    this.disposers.push(() => window.removeEventListener('keydown', this.onKeyDown));
    this.disposers.push(() => window.removeEventListener('pointermove', this.onWindowPointerMove));
    this.disposers.push(() => window.removeEventListener('pointerup', this.onWindowPointerUp));
    this.disposers.push(() => window.removeEventListener('pointercancel', this.onWindowPointerCancel));
    this.disposers.push(() => window.removeEventListener('resize', this.onWindowResize));
    this.disposers.push(() => window.removeEventListener('blur', this.onWindowBlur));
    this.disposers.push(() => this.pageObserver?.disconnect());
    this.disposers.push(onHomeTilesChanged(() => this.sync()));
    this.updateToolbar();
  }

  get isEditing(): boolean {
    return this.editing;
  }

  /** 进入排版：原版 DOM 保持不动，只显示悬浮工具栏和选中框。 */
  enter(): void {
    if (this.editing) return;
    this.editing = true;
    this.options.host.classList.add('is-classic-editing');
    this.options.page.classList.add('is-classic-editing');
    this.options.onEditChange?.(true);
    this.prewarm();
    this.sync();
  }

  exit(): void {
    if (!this.editing) return;
    this.cancelFreeInteraction();
    this.closePopover();
    this.select(null);
    this.editing = false;
    this.options.host.classList.remove('is-classic-editing');
    this.options.page.classList.remove('is-classic-editing');
    this.options.onEditChange?.(false);
    this.positionResizeKnob();
    this.updateToolbar();
  }

  /** 原版首页数据刷新、DOM 重建后，把已保存的插件主题重新挂回对应卡片。 */
  sync(): void {
    this.abandonFreeInteraction();
    if (this.editing) this.prewarm();
    const generation = ++this.generation;
    for (const entry of this.mountedViews.values()) {
      try { entry.view?.dispose?.(); } catch { /* ignore */ }
    }
    this.mountedViews.clear();
    for (const record of listHomeTiles()) {
      const slot = this.findSlot(record.definition.id);
      if (!slot) continue;
      // 清理上一次同步留下的主题层（原版页面刷新后旧节点可能已随 DOM 重建）。
      slot.querySelectorAll(':scope > .slot-theme-mount').forEach((node) => node.remove());
      slot.classList.remove('is-themed-slot', 'home-theme-slot');
      const theme = this.themeFor(record);
      if (theme === record.defaultTheme) {
        continue;
      }
      void this.mountTheme(record, slot, theme, generation);
    }
    this.applyAllSizes();
    this.applyFreeLayout();
    if (this.selectedId) {
      const selected = this.findSlot(this.selectedId);
      if (selected && this.editing) selected.classList.add('is-edit-selected');
      else this.selectedId = null;
    }
    this.positionResizeKnob();
    this.updateToolbar();
  }

  dispose(): void {
    this.cancelFreeInteraction();
    this.closePopover();
    this.exit();
    for (const dispose of this.disposers.splice(0)) {
      try { dispose(); } catch { /* ignore */ }
    }
    for (const entry of this.mountedViews.values()) {
      try { entry.view?.dispose?.(); } catch { /* ignore */ }
    }
    this.mountedViews.clear();
    this.toolbar.remove();
    this.resizeKnob.remove();
    this.dropPreview.remove();
  }

  /* ------------------------------------------------------------------ */
  /* 主题状态与持久化                                                    */
  /* ------------------------------------------------------------------ */

  private loadThemes(): void {
    try {
      const raw = localStorage.getItem(THEMES_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw) as Record<string, unknown> | null;
      if (!parsed || typeof parsed !== 'object') return;
      for (const [id, value] of Object.entries(parsed)) {
        if (typeof value === 'string' && value.length <= 48) this.themes.set(id, value);
      }
    } catch { /* 忽略损坏的存储 */ }
  }

  private saveThemes(): void {
    try {
      const data: Record<string, string> = {};
      for (const [id, theme] of this.themes) data[id] = theme;
      localStorage.setItem(THEMES_KEY, JSON.stringify(data));
    } catch { /* ignore */ }
  }

  private loadSizes(): void {
    try {
      const raw = localStorage.getItem(SIZES_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw) as Record<string, unknown> | null;
      if (!parsed || typeof parsed !== 'object') return;
      for (const [id, value] of Object.entries(parsed)) {
        if (value === 'small' || value === 'large') this.sizes.set(id, value);
      }
    } catch { /* 忽略损坏的存储 */ }
  }

  private saveSizes(): void {
    try {
      const data: Record<string, SizePreset> = {};
      for (const [id, preset] of this.sizes) data[id] = preset;
      localStorage.setItem(SIZES_KEY, JSON.stringify(data));
    } catch { /* ignore */ }
  }

  private loadLayout(): void {
    try {
      const raw = localStorage.getItem(LAYOUT_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw) as { items?: Record<string, unknown>; baseline?: Record<string, unknown>; topPad?: unknown } | null;
      if (!parsed || typeof parsed !== 'object') return;
      if (parsed.items && typeof parsed.items === 'object') {
        for (const [id, value] of Object.entries(parsed.items)) {
          const item = sanitizeFreeItem(value);
          if (item) this.layout.set(id, item);
        }
      }
      if (parsed.baseline && typeof parsed.baseline === 'object') {
        for (const [id, value] of Object.entries(parsed.baseline)) {
          const item = sanitizeFreeItem(value);
          if (item) this.baseline.set(id, item);
        }
      }
      const topPad = Number(parsed.topPad);
      if (parsed.topPad !== undefined && Number.isFinite(topPad)) {
        this.topPad = clampInt(topPad, 0, 600);
      } else if (this.layout.size > 0) {
        // 兼容没有 topPad 的旧布局（此前把首张卡片上方的留白折进了行号）：
        // 整体上移到第 0 行起，并把空出的行高折算回顶部内边距，保持渲染位置一致。
        const minY = Math.min(
          ...[...this.layout.values(), ...this.baseline.values()].map((item) => item.y),
        );
        if (minY > 0) {
          for (const item of this.layout.values()) item.y = Math.max(0, item.y - minY);
          for (const item of this.baseline.values()) item.y = Math.max(0, item.y - minY);
        }
        this.topPad = Math.round(this.basePadTop + minY * GRID_ROW_STRIDE);
      }
    } catch { /* 忽略损坏的存储 */ }
  }

  private saveLayout(): void {
    try {
      if (this.layout.size === 0) {
        localStorage.removeItem(LAYOUT_KEY);
        return;
      }
      const items: Record<string, FreeLayoutItem> = {};
      for (const [id, item] of this.layout) items[id] = { ...item };
      const baseline: Record<string, FreeLayoutItem> = {};
      for (const [id, item] of this.baseline) baseline[id] = { ...item };
      const topPad = this.effectiveTopPad();
      localStorage.setItem(LAYOUT_KEY, JSON.stringify({ version: 1, items, baseline, topPad }));
    } catch { /* ignore */ }
  }

  private effectiveTopPad(): number {
    if (this.topPad !== null) return this.topPad;
    return Math.round(this.basePadTop + DEFAULT_FREE_TOP_GAP);
  }

  private snapshot(): EditorSnapshot {
    const themes: Record<string, string> = {};
    for (const [id, theme] of this.themes) themes[id] = theme;
    const sizes: Record<string, SizePreset> = {};
    for (const [id, preset] of this.sizes) sizes[id] = preset;
    const layout: Record<string, FreeLayoutItem> = {};
    for (const [id, item] of this.layout) layout[id] = { ...item };
    const baseline: Record<string, FreeLayoutItem> = {};
    for (const [id, item] of this.baseline) baseline[id] = { ...item };
    return { themes, sizes, layout, baseline, topPad: this.topPad };
  }

  /** 只把快照里的布局/尺寸状态拷回内存（不动主题，不落盘、不重同步）。 */
  private copyLayoutState(snapshot: EditorSnapshot): void {
    this.sizes.clear();
    for (const [id, preset] of Object.entries(snapshot.sizes)) this.sizes.set(id, preset);
    this.layout.clear();
    for (const [id, item] of Object.entries(snapshot.layout)) this.layout.set(id, { ...item });
    this.baseline.clear();
    for (const [id, item] of Object.entries(snapshot.baseline)) this.baseline.set(id, { ...item });
    this.topPad = typeof snapshot.topPad === 'number' && Number.isFinite(snapshot.topPad) ? snapshot.topPad : null;
  }

  private restoreSnapshot(snapshot: EditorSnapshot): void {
    this.themes.clear();
    for (const [id, theme] of Object.entries(snapshot.themes)) this.themes.set(id, theme);
    this.copyLayoutState(snapshot);
    this.saveThemes();
    this.saveSizes();
    this.saveLayout();
    this.sync();
  }

  private themeFor(record: RegisteredHomeTile): string {
    const saved = this.themes.get(record.definition.id);
    return resolveHomeTileTheme(record.themes, saved, record.defaultTheme).id;
  }

  private findRecord(id: string): RegisteredHomeTile | undefined {
    return listHomeTiles().find((record) => record.definition.id === id);
  }

  private findSlot(id: string): HTMLElement | null {
    return this.options.page.querySelector<HTMLElement>(`[data-tile-id="${id.replace(/"/g, '\\"')}"]`);
  }

  private hasCustomizations(): boolean {
    if (this.sizes.size > 0 || this.layout.size > 0) return true;
    for (const record of listHomeTiles()) {
      if (this.themeFor(record) !== record.defaultTheme) return true;
    }
    return false;
  }

  private sizePresetFor(id: string): SizePreset {
    return this.sizes.get(id) ?? 'standard';
  }

  private pushHistory(): void {
    this.history.push(this.snapshot());
    if (this.history.length > MAX_HISTORY) this.history.shift();
  }

  private pushSnapshot(snapshot: EditorSnapshot): void {
    this.history.push(snapshot);
    if (this.history.length > MAX_HISTORY) this.history.shift();
  }

  private setTheme(record: RegisteredHomeTile, themeId: string): void {
    const resolved = resolveHomeTileTheme(record.themes, themeId, record.defaultTheme);
    if (resolved.id !== themeId) return;
    if (this.themeFor(record) === resolved.id) return;
    this.pushHistory();
    if (resolved.id === record.defaultTheme) this.themes.delete(record.definition.id);
    else this.themes.set(record.definition.id, resolved.id);
    this.saveThemes();
    this.applySlot(record);
  }

  private undo(): void {
    const previous = this.history.pop();
    if (!previous) return;
    this.restoreSnapshot(previous);
    this.options.onToast?.('已撤销上一步修改', 'info');
  }

  private resetThemes(): void {
    if (!this.hasCustomizations()) return;
    this.pushHistory();
    this.themes.clear();
    this.sizes.clear();
    this.layout.clear();
    this.baseline.clear();
    this.topPad = null;
    this.saveThemes();
    this.saveSizes();
    this.saveLayout();
    this.sync();
    this.options.onToast?.('已恢复 GitHub 原版主题、尺寸与位置', 'info');
  }

  /* ------------------------------------------------------------------ */
  /* 尺寸预设：小 / 标准 / 大（标准 = GitHub 原版，不改任何布局）           */
  /* ------------------------------------------------------------------ */

  private setSelectedSize(preset: SizePreset): void {
    const id = this.selectedId;
    if (!id) return;
    if (this.freeLayoutActive()) {
      this.setFreePreset(id, preset);
      return;
    }
    if (this.sizePresetFor(id) === preset) return;
    this.pushHistory();
    if (preset === 'standard') this.sizes.delete(id);
    else this.sizes.set(id, preset);
    this.saveSizes();
    this.applyAllSizes();
    this.updateToolbar();
  }

  /** 把保存的尺寸档位映射为网格跨列，并只在某一行确实有非标准卡片时才接管该行布局。 */
  private applyAllSizes(): void {
    const page = this.options.page;
    for (const row of page.querySelectorAll<HTMLElement>('.is-size-custom')) row.classList.remove('is-size-custom');
    for (const slot of page.querySelectorAll<HTMLElement>('[data-tile-id]')) {
      slot.style.removeProperty('--home-span');
      const preset = this.sizes.get(slot.dataset.tileId ?? '');
      if (preset) slot.dataset.sizePreset = preset;
      else delete slot.dataset.sizePreset;
    }
    // 自由编排接管布局时由网格坐标决定位置与尺寸，不再切原版行内的 48 列跨列。
    if (this.layout.size > 0 && this.freeLayoutEnabled()) return;
    for (const row of page.querySelectorAll<HTMLElement>('.home-daily-row')) {
      const cards = [...row.children].filter((child): child is HTMLElement => child instanceof HTMLElement && !!child.dataset.tileId);
      if (!cards.some((card) => this.sizes.has(card.dataset.tileId ?? ''))) continue;
      row.classList.add('is-size-custom');
      const hasRadar = cards.some((card) => card.dataset.tileId === 'radar');
      for (const card of cards) {
        const preset = this.sizePresetFor(card.dataset.tileId ?? '');
        const span = preset === 'small' ? 16 : preset === 'large' ? 48 : (hasRadar ? 24 : 48);
        card.style.setProperty('--home-span', String(span));
      }
    }
    // 未登录 / 没有私人雷达时今日推荐是 .home-daily 的直接子卡（没有 .home-daily-row），同样支持档位。
    for (const section of page.querySelectorAll<HTMLElement>('.home-daily')) {
      if (section.querySelector(':scope > .home-daily-row')) continue;
      const cards = [...section.children].filter((child): child is HTMLElement => child instanceof HTMLElement && child.classList.contains('daily-card') && !!child.dataset.tileId);
      if (!cards.some((card) => this.sizes.has(card.dataset.tileId ?? ''))) continue;
      section.classList.add('is-size-custom');
      for (const card of cards) {
        const preset = this.sizePresetFor(card.dataset.tileId ?? '');
        const span = preset === 'small' ? 16 : preset === 'large' ? 48 : 48;
        card.style.setProperty('--home-span', String(span));
      }
    }
    for (const row of page.querySelectorAll<HTMLElement>('.home-row')) {
      const liked = [...row.querySelectorAll<HTMLElement>(':scope > .home-collections > .home-liked')];
      const recent = row.querySelector<HTMLElement>(':scope > .home-recent');
      const all = recent ? [...liked, recent] : liked;
      if (!all.some((slot) => this.sizes.has(slot.dataset.tileId ?? ''))) continue;
      row.classList.add('is-size-custom');
      const standardLiked = liked.length > 0 ? Math.floor((48 - 12) / liked.length) : 0;
      let likedTotal = 0;
      for (const slot of liked) {
        const preset = this.sizePresetFor(slot.dataset.tileId ?? '');
        const span = preset === 'small' ? 8 : preset === 'large' ? 12 : standardLiked;
        likedTotal += span;
        slot.style.setProperty('--home-span', String(span));
      }
      if (recent) {
        const preset = this.sizePresetFor(recent.dataset.tileId ?? '');
        let span = preset === 'small' ? 8 : preset === 'large' ? 16 : 12;
        const remaining = 48 - likedTotal;
        // 标准档自适应收藏卡留下的剩余列数（8–16 列）保持同一行；用户明确选小/大时严格按所选档位生效。
        if (preset === 'standard' && remaining >= 8) span = Math.min(16, Math.max(8, remaining));
        // 放不进当前行时换到下一行并占满整行，避免单独一行留下大片空白。
        if (likedTotal > 0 && likedTotal + span > 48) span = 48;
        recent.style.setProperty('--home-span', String(span));
      }
    }
  }

  /* ------------------------------------------------------------------ */
  /* 自由编排：48 列网格、拖动移动、右下角自由缩放、持久化与撤销            */
  /* ------------------------------------------------------------------ */

  private gridMetrics(): GridMetrics {
    const page = this.options.page;
    const rect = page.getBoundingClientRect();
    const styles = getComputedStyle(page);
    const padL = parseFloat(styles.paddingLeft) || 0;
    const padR = parseFloat(styles.paddingRight) || 0;
    const padT = parseFloat(styles.paddingTop) || 0;
    const borderL = parseFloat(styles.borderLeftWidth) || 0;
    const borderR = parseFloat(styles.borderRightWidth) || 0;
    const borderT = parseFloat(styles.borderTopWidth) || 0;
    const gutterTotal = Math.max(0, (page.offsetWidth || 0) - (page.clientWidth || 0) - borderL - borderR);
    const bothEdges = /both-edges/.test(styles.scrollbarGutter || '');
    const gutterLeft = bothEdges ? gutterTotal / 2 : 0;
    let width = rect.width > 0 ? rect.width - borderL - borderR - padL - padR - gutterTotal : 0;
    if (!(width > 1) && page.clientWidth > 0) width = page.clientWidth - padL - padR;
    width = Math.max(1, width);
    return {
      left: rect.left + borderL + gutterLeft + padL,
      top: rect.top + borderT + padT - (page.scrollTop || 0),
      width,
      colStride: (width + GRID_GAP) / GRID_COLUMNS,
      rowStride: GRID_ROW_STRIDE,
      padTop: padT,
    };
  }

  private freeLayoutEnabled(): boolean {
    return this.gridMetrics().width >= MIN_FREE_CONTENT_WIDTH;
  }

  private freeLayoutActive(): boolean {
    return this.layout.size > 0 && this.freeLayoutEnabled();
  }

  /** 首次进入自由编排：把当前原版首页的实测位置/尺寸换算到 48 列网格，作为原版基准。 */
  private captureFreeLayout(): boolean {
    const metrics = this.gridMetrics();
    if (metrics.width < MIN_FREE_CONTENT_WIDTH) return false;
    const measured: Array<{ id: string; order: number; left: number; top: number; w: number; h: number }> = [];
    let order = 0;
    for (const slot of this.options.page.querySelectorAll<HTMLElement>('[data-tile-id]')) {
      const id = slot.dataset.tileId ?? '';
      if (!id) continue;
      const rect = slot.getBoundingClientRect();
      if (rect.width < 24 || rect.height < 16) continue;
      const kind = freeTileKind(id);
      measured.push({
        id,
        order: order++,
        left: rect.left - metrics.left,
        // top 先取相对内容盒顶部的距离；后面扣掉首张卡片上方的顶栏留白，折算成网格顶部内边距。
        top: rect.top - metrics.top,
        w: Math.max(1, Math.round((rect.width + GRID_GAP) / metrics.colStride)),
        // 顶部大卡（今日推荐 / 私人雷达）向上取整，避免行高小于封面时被裁切。
        h: kind === 'hero'
          ? Math.max(4, Math.ceil((rect.height + GRID_GAP) / metrics.rowStride))
          : Math.max(1, Math.round((rect.height + GRID_GAP) / metrics.rowStride)),
      });
    }
    if (measured.length === 0) return false;
    const gap = clampInt(Math.min(...measured.map((entry) => entry.top)), 0, 240);
    const entries = measured.map((entry) => ({ ...entry, top: entry.top - gap }));
    // 同一视觉行按 top 聚类，行内按 left 顺序吸附列，避免四舍五入造成同排重叠。
    const sorted = [...entries].sort((a, b) => a.top - b.top || a.left - b.left || a.order - b.order);
    const rows: typeof entries[] = [];
    for (const entry of sorted) {
      const row = rows[rows.length - 1];
      if (row && Math.abs(row[0].top - entry.top) <= 24) row.push(entry);
      else rows.push([entry]);
    }
    const captured = new Map<string, FreeLayoutItem>();
    const placed: FreeLayoutItem[] = [];
    for (const row of rows) {
      const rowY = clampInt(Math.round(row[0].top / metrics.rowStride), 0, MAX_FREE_ROWS - 1);
      let cursor = 0;
      for (const entry of row.sort((a, b) => a.left - b.left || a.order - b.order)) {
        const x = clampInt(Math.max(cursor, Math.round(entry.left / metrics.colStride)), 0, GRID_COLUMNS - 1);
        const w = clampInt(entry.w, 1, GRID_COLUMNS - x);
        const h = clampInt(entry.h, 1, MAX_FREE_ROWS);
        let y = rowY;
        let guard = 0;
        while (guard++ < MAX_FREE_ROWS) {
          const hit = placed.filter((item) => freeOverlaps(item, { x, y, w, h }));
          if (hit.length === 0) break;
          y = Math.max(...hit.map((item) => item.y + item.h));
        }
        y = clampInt(y, 0, MAX_FREE_ROWS - h);
        const item: FreeLayoutItem = { x, y, w, h };
        captured.set(entry.id, item);
        placed.push(item);
        cursor = x + w;
      }
    }
    this.layout.clear();
    this.baseline.clear();
    for (const [id, item] of captured) {
      this.layout.set(id, { ...item });
      this.baseline.set(id, { ...item });
    }
    this.topPad = Math.round(metrics.padTop + gap);
    return true;
  }

  /** 确保页面进入自由编排网格；首次会先抓取基线，窗口过窄时返回 false。 */
  private ensureFreeLayout(): boolean {
    if (!this.freeLayoutEnabled()) return false;
    if (this.layout.size === 0 && !this.captureFreeLayout()) return false;
    this.applyAllSizes();
    this.applyFreeLayout();
    return true;
  }

  private defaultFreeSize(id: string): FreeSize {
    const base = this.baseline.get(id);
    if (base) return { w: base.w, h: base.h };
    const kind = freeTileKind(id);
    if (kind === 'hero') return { w: id === 'today' && !this.findSlot('radar') ? GRID_COLUMNS : 24, h: 4 };
    if (kind === 'collection') return { w: 8, h: 5 };
    if (kind === 'recent') return { w: 12, h: 5 };
    if (kind === 'soda') return { w: GRID_COLUMNS, h: 3 };
    return { w: GRID_COLUMNS, h: 5 };
  }

  private allocateFreeSlot(id: string): FreeLayoutItem {
    const size = this.defaultFreeSize(id);
    const placed = [...this.layout.values()];
    for (let y = 0; y < MAX_FREE_ROWS; y += 1) {
      for (let x = 0; x <= GRID_COLUMNS - size.w; x += 1) {
        const candidate: FreeLayoutItem = { x, y, w: size.w, h: size.h };
        if (!placed.some((item) => freeOverlaps(item, candidate))) return candidate;
      }
    }
    return { x: 0, y: Math.max(0, MAX_FREE_ROWS - size.h), w: size.w, h: size.h };
  }

  private applyFreePlacement(slot: HTMLElement, item: FreeLayoutItem): void {
    slot.style.gridColumn = `${item.x + 1} / span ${item.w}`;
    slot.style.gridRow = `${item.y + 1} / span ${item.h}`;
  }

  private cancelSlotAnimations(slot: HTMLElement): void {
    try {
      const animations = typeof slot.getAnimations === 'function' ? slot.getAnimations() : [];
      for (const animation of animations) animation.cancel();
    } catch { /* 旧内核不支持 WAAPI 时忽略 */ }
  }

  private applyFreeLayout(animate = false): void {
    const page = this.options.page;
    const active = this.freeLayoutActive();
    this.freeLayoutApplied = active;
    if (!active) {
      page.classList.remove('is-free-layout');
      page.style.removeProperty('padding-top');
      for (const slot of page.querySelectorAll<HTMLElement>('[data-tile-id]')) {
        slot.style.removeProperty('grid-column');
        slot.style.removeProperty('grid-row');
        slot.style.removeProperty('transform');
        slot.classList.remove('is-free-dragging', 'is-free-resizing');
      }
      return;
    }
    const first = animate ? this.captureTileRects() : null;
    page.classList.add('is-free-layout');
    page.style.paddingTop = `${this.effectiveTopPad()}px`;
    const dragSlot = this.freeDrag?.slot ?? null;
    const resizeSlot = this.freeResize?.slot ?? null;
    for (const slot of page.querySelectorAll<HTMLElement>('[data-tile-id]')) {
      if (slot !== dragSlot) {
        slot.classList.remove('is-free-dragging');
        slot.style.removeProperty('transform');
      }
      if (slot !== resizeSlot) slot.classList.remove('is-free-resizing');
      const id = slot.dataset.tileId ?? '';
      if (!id) continue;
      let item = this.layout.get(id);
      if (!item) {
        item = this.allocateFreeSlot(id);
        this.layout.set(id, item);
      }
      this.applyFreePlacement(slot, item);
    }
    if (first) this.playFreeFlip(first);
  }

  private captureTileRects(): Map<HTMLElement, DOMRect> {
    const rects = new Map<HTMLElement, DOMRect>();
    for (const slot of this.options.page.querySelectorAll<HTMLElement>('[data-tile-id]')) {
      // 正在播 FLIP 动画的卡片测到的是中途位置，先取消动画再量，避免基线/落位偏移。
      this.cancelSlotAnimations(slot);
      rects.set(slot, slot.getBoundingClientRect());
    }
    return rects;
  }

  private playFreeFlip(first: Map<HTMLElement, DOMRect>): void {
    if (prefersReducedMotion()) return;
    for (const [slot, before] of first) {
      if (!slot.isConnected) continue;
      const after = slot.getBoundingClientRect();
      const dx = before.left - after.left;
      const dy = before.top - after.top;
      if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) continue;
      if (typeof slot.animate !== 'function') continue;
      try {
        const animation = slot.animate(
          [{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'translate(0, 0)' }],
          { duration: 240, easing: 'cubic-bezier(.22,.8,.25,1)' },
        );
        // 动画被 cancel（拖拽抓取 / 下一轮排版）时 finished 以 AbortError 拒绝，吞掉避免未处理拒绝噪音。
        animation?.finished?.catch?.(() => {});
      } catch { /* 旧内核不支持 WAAPI 时直接落位 */ }
    }
  }

  private resolveCollisionsIn(items: Map<string, FreeLayoutItem>, anchorId: string): void {
    const queue = [anchorId];
    let guard = 0;
    while (queue.length && guard++ < 600) {
      const key = queue.shift() as string;
      const anchor = items.get(key);
      if (!anchor) continue;
      for (const [otherId, other] of items) {
        if (otherId === key) continue;
        if (!freeOverlaps(anchor, other)) continue;
        other.y = clampInt(anchor.y + anchor.h, 0, Math.max(0, MAX_FREE_ROWS - other.h));
        queue.push(otherId);
      }
    }
  }

  private resolveFreeCollisions(anchorId: string): void {
    this.resolveCollisionsIn(this.layout, anchorId);
  }

  private cloneLayoutMap(source: Map<string, FreeLayoutItem>): Map<string, FreeLayoutItem> {
    const copy = new Map<string, FreeLayoutItem>();
    for (const [id, item] of source) copy.set(id, { ...item });
    return copy;
  }

  /** 拖动中的草稿：把被拖卡片放到目标格，同尺寸同格的卡片互换，其余重叠卡片依次下推。 */
  private buildDragDraft(id: string, col: number, row: number): Map<string, FreeLayoutItem> | null {
    const draft = this.cloneLayoutMap(this.layout);
    const anchor = draft.get(id);
    if (!anchor) return null;
    const nx = clampInt(col, 0, GRID_COLUMNS - anchor.w);
    const ny = clampInt(row, 0, Math.max(0, MAX_FREE_ROWS - anchor.h));
    const originX = anchor.x;
    const originY = anchor.y;
    for (const [otherId, other] of draft) {
      if (otherId === id) continue;
      if (other.x === nx && other.y === ny && other.w === anchor.w && other.h === anchor.h) {
        other.x = originX;
        other.y = originY;
        break;
      }
    }
    anchor.x = nx;
    anchor.y = ny;
    this.resolveCollisionsIn(draft, id);
    return draft;
  }

  /** 缩放中的草稿：以新宽高为锚点，重叠的卡片实时下推。 */
  private buildResizeDraft(id: string, w: number, h: number): Map<string, FreeLayoutItem> | null {
    const draft = this.cloneLayoutMap(this.layout);
    const anchor = draft.get(id);
    if (!anchor) return null;
    anchor.w = w;
    anchor.h = h;
    this.resolveCollisionsIn(draft, id);
    return draft;
  }

  private beginDraftTracking(): void {
    this.freeDraftApplied = this.cloneLayoutMap(this.layout);
    this.freeDraft = null;
  }

  private clearDraftTracking(): void {
    this.freeDraft = null;
    this.freeDraftApplied = new Map();
  }

  private animateSlotMove(slot: HTMLElement, before: DOMRect): void {
    if (prefersReducedMotion()) return;
    const after = slot.getBoundingClientRect();
    const dx = before.left - after.left;
    const dy = before.top - after.top;
    if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) return;
    if (typeof slot.animate !== 'function') return;
    try {
      const animation = slot.animate(
        [{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'translate(0, 0)' }],
        { duration: 200, easing: 'cubic-bezier(.22,.8,.25,1)' },
      );
      animation?.finished?.catch?.(() => {});
    } catch { /* 旧内核不支持 WAAPI 时直接落位 */ }
  }

  /** 把草稿布局实时套到除被拖/被缩卡片之外的所有卡片上；位置有变化的卡片带 FLIP 补间。 */
  private applyDraftLayout(draft: Map<string, FreeLayoutItem>, skip: HTMLElement | null): void {
    for (const slot of this.options.page.querySelectorAll<HTMLElement>('[data-tile-id]')) {
      if (slot === skip) continue;
      const id = slot.dataset.tileId ?? '';
      const item = draft.get(id);
      if (!item) continue;
      const applied = this.freeDraftApplied.get(id);
      if (applied && applied.x === item.x && applied.y === item.y && applied.w === item.w && applied.h === item.h) continue;
      this.freeDraftApplied.set(id, { ...item });
      const before = slot.getBoundingClientRect();
      this.cancelSlotAnimations(slot);
      this.applyFreePlacement(slot, item);
      this.animateSlotMove(slot, before);
    }
  }

  /** 交互结束（取消 / 落回原位）时把其余卡片从草稿位置动画恢复到当前基准布局。 */
  private revertDraft(skip: HTMLElement | null): void {
    if (this.freeDraftApplied.size === 0) return;
    this.applyDraftLayout(this.layout, skip);
    this.clearDraftTracking();
  }

  private commitDraft(): void {
    const draft = this.freeDraft;
    if (!draft) return;
    this.layout.clear();
    for (const [id, item] of draft) this.layout.set(id, { ...item });
    this.clearDraftTracking();
  }

  private minFreeWidth(id: string): number {
    const base = this.baseline.get(id) ?? this.defaultFreeSize(id);
    const kind = freeTileKind(id);
    const contentMin = kind === 'hero' ? 440 : kind === 'collection' || kind === 'recent' ? 224 : 360;
    const columns = Math.ceil((contentMin + 16) * GRID_COLUMNS / Math.max(1, this.gridMetrics().width + 16));
    const record = this.findRecord(id);
    const declared = record?.definition.minSpan?.w ? record.definition.minSpan.w * 4 : 0;
    const floor = Math.max(6, declared || (kind === 'hero' ? 12 : kind === 'collection' || kind === 'recent' ? 8 : 12));
    return Math.max(1, Math.min(base.w, Math.max(floor, columns)));
  }

  private minFreeHeight(id: string): number {
    const base = this.baseline.get(id) ?? this.defaultFreeSize(id);
    const kind = freeTileKind(id);
    // 顶部大卡的高度由封面决定，压缩只会裁掉封面；只允许加高不缩小。
    if (kind === 'hero') return Math.max(1, base.h);
    const floor = kind === 'section' ? 4 : 3;
    return Math.max(1, Math.min(base.h, floor));
  }

  /** 自由编排下档位按钮的网格目标尺寸：保持原版预设的宽/高语义，标准 = 恢复抓取时的原版尺寸。 */
  private presetFreeSize(id: string, preset: SizePreset): FreeSize {
    const base = this.baseline.get(id) ?? this.defaultFreeSize(id);
    if (preset === 'standard') return { w: base.w, h: base.h };
    const kind = freeTileKind(id);
    if (kind === 'hero') return { w: preset === 'small' ? Math.min(base.w, 16) : Math.max(base.w, 48), h: base.h };
    if (kind === 'collection') return { w: preset === 'small' ? Math.min(base.w, 8) : Math.max(base.w, 12), h: base.h };
    if (kind === 'recent') return { w: preset === 'small' ? Math.min(base.w, 8) : Math.max(base.w, 16), h: base.h };
    if (kind === 'soda') return { w: base.w, h: preset === 'small' ? Math.min(base.h, 3) : Math.max(base.h, 5) };
    return { w: base.w, h: base.h };
  }

  private setFreePreset(id: string, preset: SizePreset): void {
    if (!this.ensureFreeLayout()) return;
    const item = this.layout.get(id);
    if (!item) return;
    const target = this.presetFreeSize(id, preset);
    const maxW = GRID_COLUMNS;
    const w = clampInt(target.w, Math.min(this.minFreeWidth(id), maxW), maxW);
    const h = clampInt(target.h, Math.min(this.minFreeHeight(id), MAX_FREE_ROWS), MAX_FREE_ROWS);
    if (this.sizePresetFor(id) === preset && item.w === w && item.h === h) return;
    const first = this.captureTileRects();
    this.pushHistory();
    if (preset === 'standard') this.sizes.delete(id);
    else this.sizes.set(id, preset);
    item.x = clampInt(item.x, 0, GRID_COLUMNS - w);
    item.w = w;
    item.h = h;
    this.resolveFreeCollisions(id);
    this.saveSizes();
    this.saveLayout();
    this.applyAllSizes();
    this.applyFreeLayout();
    this.playFreeFlip(first);
    this.positionResizeKnob();
    this.updateToolbar();
  }

  private activateFreeDrag(press: FreePressState, event: PointerEvent): void {
    this.freePress = null;
    if (!this.editing || this.freeDrag || this.freeResize) return;
    const slot = this.findSlot(press.id) ?? press.slot;
    if (!slot.isConnected) return;
    if (!this.ensureFreeLayout()) return;
    const item = this.layout.get(press.id);
    if (!item) return;
    // 选中卡片可能正处在上一轮碰撞下推的 FLIP 动画里：先取消动画再量位置，避免抓取偏移。
    this.cancelSlotAnimations(slot);
    const rect = slot.getBoundingClientRect();
    this.select(press.id);
    try { slot.setPointerCapture(event.pointerId); } catch { /* 不支持捕获时退回 window 监听 */ }
    slot.addEventListener('lostpointercapture', this.onFreeLostCapture);
    this.freeCaptureSlot = slot;
    this.freeDrag = {
      pointerId: press.pointerId,
      id: press.id,
      slot,
      startX: press.startX,
      startY: press.startY,
      lastX: event.clientX,
      lastY: event.clientY,
      offsetX: press.startX - rect.left,
      offsetY: press.startY - rect.top,
      originX: item.x,
      originY: item.y,
      w: item.w,
      h: item.h,
      previewX: item.x,
      previewY: item.y,
      fresh: press.fresh,
      snapshot: press.snapshot,
    };
    slot.classList.add('is-free-dragging');
    this.options.page.classList.add('is-free-dragging-tile');
    if (!this.dropPreview.isConnected) this.options.page.append(this.dropPreview);
    this.beginDraftTracking();
    this.updateDropPreview(this.freeDrag);
    this.updateFreeDragPreview(this.freeDrag);
    this.positionResizeKnob();
    if (this.dragScrollRaf) cancelAnimationFrame(this.dragScrollRaf);
    this.dragScrollRaf = requestAnimationFrame(this.tickFreeDragScroll);
    event.preventDefault();
  }

  private releaseFreeCapture(slot: HTMLElement, pointerId: number): void {
    if (this.freeCaptureSlot === slot) {
      slot.removeEventListener('lostpointercapture', this.onFreeLostCapture);
      this.freeCaptureSlot = null;
    }
    try { slot.releasePointerCapture(pointerId); } catch { /* ignore */ }
  }

  private updateDropPreview(drag: FreeDragState): void {
    this.dropPreview.style.gridColumn = `${drag.previewX + 1} / span ${drag.w}`;
    this.dropPreview.style.gridRow = `${drag.previewY + 1} / span ${drag.h}`;
  }

  private updateFreeDragPreview(drag: FreeDragState): void {
    if (!drag.slot.isConnected) {
      this.cancelFreeInteraction();
      return;
    }
    const metrics = this.gridMetrics();
    const desiredLeft = drag.lastX - drag.offsetX;
    const desiredTop = drag.lastY - drag.offsetY;
    const col = clampInt(Math.round((desiredLeft - metrics.left) / metrics.colStride), 0, GRID_COLUMNS - drag.w);
    const row = clampInt(Math.round((desiredTop - metrics.top) / metrics.rowStride), 0, Math.max(0, MAX_FREE_ROWS - drag.h));
    if (col !== drag.previewX || row !== drag.previewY) {
      drag.previewX = col;
      drag.previewY = row;
      drag.slot.style.gridColumn = `${col + 1} / span ${drag.w}`;
      drag.slot.style.gridRow = `${row + 1} / span ${drag.h}`;
      this.updateDropPreview(drag);
      this.updateDragDraft(drag);
    }
    const cellLeft = metrics.left + drag.previewX * metrics.colStride;
    const cellTop = metrics.top + drag.previewY * metrics.rowStride;
    drag.slot.style.transform = `translate3d(${desiredLeft - cellLeft}px, ${desiredTop - cellTop}px, 0) scale(1.02)`;
  }

  /** 拖动跨格时立刻重算草稿：被压住的卡片当场让位（同尺寸同格则互换）。 */
  private updateDragDraft(drag: FreeDragState): void {
    const draft = this.buildDragDraft(drag.id, drag.previewX, drag.previewY);
    if (!draft) return;
    this.freeDraft = draft;
    this.applyDraftLayout(draft, drag.slot);
  }

  private finishFreeDrag(commit: boolean): void {
    const drag = this.freeDrag;
    if (!drag) return;
    this.freeDrag = null;
    if (this.dragScrollRaf) {
      cancelAnimationFrame(this.dragScrollRaf);
      this.dragScrollRaf = 0;
    }
    this.releaseFreeCapture(drag.slot, drag.pointerId);
    this.dropPreview.remove();
    drag.slot.classList.remove('is-free-dragging');
    drag.slot.style.transform = '';
    this.options.page.classList.remove('is-free-dragging-tile');
    this.suppressClickAt = Date.now();
    this.suppressClickId = drag.id;
    const item = this.layout.get(drag.id);
    const moved = drag.previewX !== drag.originX || drag.previewY !== drag.originY;
    if (!commit || !item || !moved) {
      if (drag.fresh && this.layout.size > 0) {
        this.copyLayoutState(drag.snapshot);
        this.saveLayout();
        this.applyAllSizes();
        this.clearDraftTracking();
      } else {
        // 取消或落回原位：其余卡片从草稿位置动画回到原位。
        this.revertDraft(drag.slot);
      }
      this.applyFreeLayout();
      this.positionResizeKnob();
      this.updateToolbar();
      return;
    }
    this.pushSnapshot(drag.snapshot);
    if (!this.freeDraft) this.freeDraft = this.buildDragDraft(drag.id, drag.previewX, drag.previewY);
    this.commitDraft();
    this.saveLayout();
    this.applyFreeLayout();
    this.positionResizeKnob();
    this.updateToolbar();
  }

  private beginKnobResize(event: PointerEvent): void {
    if (!this.editing) return;
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    if (event.isPrimary === false) return;
    const id = this.selectedId;
    if (!id) return;
    event.preventDefault();
    event.stopPropagation();
    if (this.freePress || this.freeDrag || this.freeResize) return;
    if (!this.freeLayoutEnabled()) return;
    const slot = this.findSlot(id);
    if (!slot) return;
    const metrics = this.gridMetrics();
    try { this.resizeKnob.setPointerCapture(event.pointerId); } catch { /* 不支持捕获时退回 window 监听 */ }
    // 按下手柄时先不进入网格：等指针真正跨过半格再抓取基线，避免单击手柄整页闪一下重排。
    this.freeResize = {
      pointerId: event.pointerId,
      id,
      slot,
      startX: event.clientX,
      startY: event.clientY,
      fresh: this.layout.size === 0,
      snapshot: this.snapshot(),
      originW: 0,
      originH: 0,
      x: 0,
      y: 0,
      w: 0,
      h: 0,
      minW: 1,
      minH: 1,
      colStride: metrics.colStride,
      rowStride: metrics.rowStride,
      active: false,
    };
  }

  private updateFreeResize(event: PointerEvent): void {
    const state = this.freeResize;
    if (!state) return;
    event.preventDefault();
    const dw = Math.round((event.clientX - state.startX) / Math.max(1, state.colStride));
    const dh = Math.round((event.clientY - state.startY) / Math.max(1, state.rowStride));
    if (!state.active) {
      if (dw === 0 && dh === 0) return;
      if (!this.ensureFreeLayout()) {
        this.finishFreeResize(false);
        return;
      }
      const item = this.layout.get(state.id);
      if (!item) {
        this.finishFreeResize(false);
        return;
      }
      state.active = true;
      state.x = item.x;
      state.y = item.y;
      state.originW = item.w;
      state.originH = item.h;
      state.w = item.w;
      state.h = item.h;
      state.minW = this.minFreeWidth(state.id);
      state.minH = this.minFreeHeight(state.id);
      state.slot.classList.add('is-free-resizing');
      this.options.page.classList.add('is-free-resizing-tile');
      this.beginDraftTracking();
    }
    const maxW = GRID_COLUMNS - state.x;
    const maxH = Math.max(1, MAX_FREE_ROWS - state.y);
    const minW = Math.min(state.minW, maxW);
    const minH = Math.min(state.minH, maxH);
    const w = clampInt(state.originW + dw, minW, maxW);
    const h = clampInt(state.originH + dh, minH, maxH);
    if (w === state.w && h === state.h) return;
    state.w = w;
    state.h = h;
    state.slot.style.gridColumn = `${state.x + 1} / span ${w}`;
    state.slot.style.gridRow = `${state.y + 1} / span ${h}`;
    this.sizeLabel.textContent = `${Math.round(w * state.colStride - GRID_GAP)} × ${Math.round(h * state.rowStride - GRID_GAP)}`;
    // 缩放跨格的同帧里把重叠卡片实时下推，缩回去则恢复原位。
    const draft = this.buildResizeDraft(state.id, w, h);
    if (draft) {
      this.freeDraft = draft;
      this.applyDraftLayout(draft, state.slot);
    }
    this.positionResizeKnob();
  }

  private finishFreeResize(commit: boolean): void {
    const state = this.freeResize;
    if (!state) return;
    this.freeResize = null;
    try { this.resizeKnob.releasePointerCapture(state.pointerId); } catch { /* ignore */ }
    this.suppressClickAt = Date.now();
    this.suppressClickId = state.id;
    if (!state.active) {
      // 只是按了一下手柄、没有跨格：没有抓取也没有重排。
      this.positionResizeKnob();
      return;
    }
    state.slot.classList.remove('is-free-resizing');
    this.options.page.classList.remove('is-free-resizing-tile');
    const item = this.layout.get(state.id);
    const resized = state.w !== state.originW || state.h !== state.originH;
    if (!commit || !resized || !item) {
      if (state.fresh && this.layout.size > 0) {
        this.copyLayoutState(state.snapshot);
        this.saveLayout();
        this.applyAllSizes();
        this.clearDraftTracking();
      } else {
        this.revertDraft(state.slot);
      }
      this.applyFreeLayout();
      this.positionResizeKnob();
      this.updateToolbar();
      return;
    }
    this.pushSnapshot(state.snapshot);
    if (!this.freeDraft) this.freeDraft = this.buildResizeDraft(state.id, state.w, state.h);
    this.commitDraft();
    this.saveLayout();
    this.applyFreeLayout();
    this.positionResizeKnob();
    this.updateToolbar();
  }

  /** 只清理正在进行的拖动/缩放手势；首次进入自由编排时把布局退回交互前（原版）状态。 */
  private abandonFreeInteraction(): void {
    this.freePress = null;
    this.clearDraftTracking();
    const drag = this.freeDrag;
    if (drag) {
      this.freeDrag = null;
      if (this.dragScrollRaf) {
        cancelAnimationFrame(this.dragScrollRaf);
        this.dragScrollRaf = 0;
      }
      this.releaseFreeCapture(drag.slot, drag.pointerId);
      this.dropPreview.remove();
      drag.slot.classList.remove('is-free-dragging');
      drag.slot.style.transform = '';
      this.options.page.classList.remove('is-free-dragging-tile');
      if (drag.fresh) this.copyLayoutState(drag.snapshot);
    }
    const resize = this.freeResize;
    if (resize) {
      this.freeResize = null;
      try { this.resizeKnob.releasePointerCapture(resize.pointerId); } catch { /* ignore */ }
      if (resize.active) {
        resize.slot.classList.remove('is-free-resizing');
        this.options.page.classList.remove('is-free-resizing-tile');
        if (resize.fresh) this.copyLayoutState(resize.snapshot);
      }
    }
  }

  private cancelFreeInteraction(): void {
    const drag = this.freeDrag;
    const resize = this.freeResize;
    if (!drag && !resize) {
      this.abandonFreeInteraction();
      return;
    }
    const fresh = (drag?.fresh ?? resize?.fresh) === true;
    const mutated = !!drag || (resize?.active ?? false);
    this.abandonFreeInteraction();
    if (fresh && mutated) this.saveLayout();
    if (mutated) {
      this.applyAllSizes();
      this.applyFreeLayout();
      this.updateToolbar();
    }
    this.positionResizeKnob();
  }

  private readonly onPageResize = (): void => {
    if (this.layout.size > 0) {
      const active = this.freeLayoutActive();
      if (active !== this.freeLayoutApplied) {
        this.applyAllSizes();
        this.applyFreeLayout();
      }
    }
    this.positionResizeKnob();
  };

  private positionResizeKnob(): void {
    const knob = this.resizeKnob;
    const hide = (): void => {
      knob.classList.remove('is-visible');
      knob.hidden = true;
    };
    if (!this.editing || this.freeDrag) {
      hide();
      return;
    }
    const id = this.selectedId;
    if (!id || !this.freeLayoutEnabled()) {
      hide();
      return;
    }
    const slot = this.findSlot(id);
    if (!slot) {
      hide();
      return;
    }
    const hostRect = this.options.host.getBoundingClientRect();
    const pageRect = this.options.page.getBoundingClientRect();
    let right: number;
    let bottom: number;
    let top: number;
    if (this.freeLayoutApplied || (this.freeResize?.active ?? false)) {
      // 自由网格中直接从网格坐标算手柄位置：FLIP 动画进行中 getBoundingClientRect 量到的是中途位置。
      const resize = this.freeResize;
      const item = resize?.active
        ? { x: resize.x, y: resize.y, w: resize.w, h: resize.h }
        : this.layout.get(id);
      if (!item) {
        hide();
        return;
      }
      const metrics = this.gridMetrics();
      const left = metrics.left + item.x * metrics.colStride;
      top = metrics.top + item.y * metrics.rowStride;
      right = left + item.w * metrics.colStride - GRID_GAP;
      bottom = top + item.h * metrics.rowStride - GRID_GAP;
    } else {
      const rect = slot.getBoundingClientRect();
      if (rect.width < 2 || rect.height < 2) {
        hide();
        return;
      }
      right = rect.right;
      top = rect.top;
      bottom = rect.bottom;
    }
    if (bottom < pageRect.top + 12 || top > pageRect.bottom - 12) {
      hide();
      return;
    }
    knob.hidden = false;
    knob.classList.add('is-visible');
    knob.style.left = `${right - hostRect.left - 12}px`;
    knob.style.top = `${bottom - hostRect.top - 12}px`;
  }

  /* ------------------------------------------------------------------ */
  /* 原版卡片占位 + 插件主题就地渲染                                      */
  /* ------------------------------------------------------------------ */

  private contextFor(record: RegisteredHomeTile, themeId: string, slot: HTMLElement | null): TileRenderContext {
    const rect = slot?.getBoundingClientRect();
    const width = rect && rect.width > 20 ? rect.width : 720;
    const height = rect && rect.height > 20 ? rect.height : 200;
    return {
      tile: {
        id: record.definition.id,
        key: record.key,
        pluginId: record.pluginId,
        pluginName: record.pluginName,
        title: record.definition.title,
        theme: themeId,
      },
      size: { w: Math.max(2, Math.round(width / 110)), h: Math.max(1, Math.round(height / 55)) },
      getSetting: <T extends boolean | string | number>(key: string, fallback: T): T => getPluginSetting<T>(record.pluginId, key, fallback),
      setSetting: (key, value) => setPluginSetting(record.pluginId, key, value),
      refresh: () => {
        const theme = this.themeFor(record);
        if (theme !== record.defaultTheme) this.applySlot(record);
      },
      toast: (text, kind = 'info') => this.options.onToast?.(text, kind),
      openSettings: (key) => this.options.onOpenSettings?.(key),
    };
  }

  private applySlot(record: RegisteredHomeTile): void {
    const id = record.definition.id;
    const slot = this.findSlot(id);
    if (!slot) return;
    const previous = this.mountedViews.get(id);
    if (previous) {
      this.renderTokens.set(id, (this.renderTokens.get(id) ?? 0) + 1);
      try { previous.view?.dispose?.(); } catch { /* ignore */ }
      previous.mount.remove();
      this.mountedViews.delete(id);
    }
    slot.classList.remove('is-themed-slot', 'home-theme-slot');
    const theme = this.themeFor(record);
    if (theme === record.defaultTheme) {
      this.updateToolbar();
      return;
    }
    void this.mountTheme(record, slot, theme, this.generation);
    this.updateToolbar();
  }

  private async mountTheme(record: RegisteredHomeTile, slot: HTMLElement, themeId: string, generation: number): Promise<void> {
    const id = record.definition.id;
    const token = (this.renderTokens.get(id) ?? 0) + 1;
    this.renderTokens.set(id, token);
    slot.querySelectorAll(':scope > .slot-theme-mount').forEach((node) => node.remove());
    const mount = h('div', { class: 'slot-theme-mount' });
    slot.classList.add('home-theme-slot', 'is-themed-slot');
    slot.append(mount);
    this.mountedViews.set(id, { theme: themeId, mount });
    try {
      const view = await record.definition.render(this.contextFor(record, themeId, slot));
      const stale = generation !== this.generation || token !== (this.renderTokens.get(id) ?? 0) || !mount.isConnected;
      if (stale) {
        try { view?.dispose?.(); } catch { /* ignore */ }
        return;
      }
      const current = this.mountedViews.get(id);
      if (current && current.mount === mount) current.view = view;
      mount.replaceChildren(view.element);
    } catch (error) {
      console.warn(`[home-editor] 主题渲染失败 ${id}/${themeId}`, error);
      if (mount.isConnected) {
        mount.replaceChildren(h('div', { class: 'slot-theme-error' },
          h('strong', { text: '主题暂时无法加载' }),
          h('span', { text: '请稍后重试或换回原版主题' }),
        ));
      }
    }
  }

  /**
   * 预取各内容插件的真实数据，供主题面板悬停时生成与当前内容一致的预览图；只有单一主题的卡片没有可切换的预览。
   * 按卡片 key 记已预取：进入排版后才开始预取；插件/数据晚到时（sync）会补预取，失败的下次再试。
   */
  private prewarm(): void {
    const records = listHomeTiles();
    if (records.length === 0) return;
    for (const record of records) {
      if (record.themes.length <= 1 || !record.definition.preview) continue;
      if (this.prewarmedKeys.has(record.key)) continue;
      this.prewarmedKeys.add(record.key);
      try {
        const ctx = this.contextFor(record, record.defaultTheme, this.findSlot(record.definition.id));
        void Promise.resolve(record.definition.render(ctx))
          .then((view) => { try { view?.dispose?.(); } catch { /* ignore */ } })
          .catch(() => {
            // 预取失败只影响预览，不影响排版；下次同步时重试这一张
            this.prewarmedKeys.delete(record.key);
          });
      } catch {
        this.prewarmedKeys.delete(record.key);
      }
    }
  }

  /* ------------------------------------------------------------------ */
  /* 工具栏与选择                                                        */
  /* ------------------------------------------------------------------ */

  private select(id: string | null): void {
    if (this.selectedId) {
      const previous = this.findSlot(this.selectedId);
      previous?.classList.remove('is-edit-selected');
    }
    this.selectedId = id;
    if (id) {
      const slot = this.findSlot(id);
      if (!slot) {
        this.selectedId = null;
      } else {
        slot.classList.add('is-edit-selected');
      }
    }
    if (this.popover && this.popover.record.definition.id !== this.selectedId) this.closePopover();
    this.positionResizeKnob();
    this.updateToolbar();
  }

  private updateToolbar(): void {
    this.undoButton.disabled = this.history.length === 0;
    this.resetButton.hidden = !this.hasCustomizations();
    const canFree = this.freeLayoutEnabled();
    const narrowHint = '窗口较窄：加宽窗口后可拖动卡片移动与自由缩放';
    const record = this.selectedId ? this.findRecord(this.selectedId) : undefined;
    const slot = record ? this.findSlot(record.definition.id) : null;
    if (!record || !slot) {
      this.inspector.classList.remove('has-selection');
      this.title.textContent = '排版';
      this.sizeLabel.hidden = true;
      this.hint.hidden = false;
      this.hint.textContent = canFree ? '点按卡片 · 拖动卡片移动 · 拖右下角缩放' : narrowHint;
      return;
    }
    const preset = this.sizePresetFor(record.definition.id);
    for (const [key, button] of this.sizeButtons) button.setAttribute('aria-pressed', String(key === preset));
    // 只有一套主题时不显示主题选择器，避免出现无意义的空面板。
    const multiTheme = record.themes.length > 1;
    this.themeDivider.hidden = !multiTheme;
    this.themeTrigger.hidden = !multiTheme;
    if (!multiTheme && this.popover) this.closePopover();
    const resolved = resolveHomeTileTheme(record.themes, this.themeFor(record), record.defaultTheme);
    const rect = slot.getBoundingClientRect();
    this.title.textContent = record.definition.title;
    this.sizeLabel.hidden = false;
    this.sizeLabel.textContent = `${Math.round(rect.width)} × ${Math.round(rect.height)}`;
    this.hint.hidden = false;
    this.hint.textContent = !canFree
      ? narrowHint
      : preset === 'standard'
        ? '拖动卡片移动 · 拖右下角自由缩放 · 点按档位切换大小'
        : preset === 'small' ? '小号卡片 · 拖动卡片移动 · 拖右下角自由缩放' : '大号卡片 · 拖动卡片移动 · 拖右下角自由缩放';
    const glyph = this.themeTrigger.querySelector<HTMLElement>('.tile-theme-trigger-glyph');
    const name = this.themeTrigger.querySelector<HTMLElement>('.tile-theme-trigger-name');
    if (glyph) glyph.textContent = resolved.name.slice(0, 2);
    if (name) name.textContent = resolved.name;
    this.themeTrigger.dataset.theme = resolved.id;
    this.themeTrigger.title = `${resolved.name} · ${resolved.hint}`;
    this.themeTrigger.setAttribute('aria-label', `当前主题：${resolved.name}，点击切换并预览`);
    this.inspector.classList.add('has-selection');
  }

  /* ------------------------------------------------------------------ */
  /* 主题面板（悬停预览、点击应用）                                       */
  /* ------------------------------------------------------------------ */

  private togglePopover(): void {
    if (this.popover) {
      this.closePopover();
      return;
    }
    if (!this.editing || !this.selectedId) return;
    const record = this.findRecord(this.selectedId);
    const slot = record ? this.findSlot(record.definition.id) : null;
    if (record && slot && record.themes.length > 1) this.openPopover(record, slot);
  }

  private closePopover(restoreFocus = false): void {
    const popover = this.popover;
    if (!popover) return;
    this.popover = null;
    popover.cleanup();
    popover.root.remove();
    popover.trigger.setAttribute('aria-expanded', 'false');
    if (restoreFocus) popover.trigger.focus({ preventScroll: true });
  }

  private openPopover(record: RegisteredHomeTile, slot: HTMLElement): void {
    if (record.themes.length <= 1) return;
    this.closePopover();
    const trigger = this.themeTrigger;
    const titleRow = h('div', { class: 'tile-theme-popover-title' },
      h('strong', { text: '选择主题' }),
      h('span', { text: `${record.definition.title} · 悬停预览，点击应用` }),
    );
    const closeBtn = h('button', {
      class: 'tile-theme-popover-close',
      type: 'button',
      title: '关闭主题面板',
      'aria-label': '关闭主题面板',
      text: '×',
    }) as HTMLButtonElement;
    const header = h('header', { class: 'tile-theme-popover-head' }, titleRow, closeBtn);
    const list = h('div', {
      class: 'tile-theme-list',
      role: 'listbox',
      'aria-label': `${record.definition.title} 可用主题`,
    });
    const previewStage = h('div', { class: 'tile-theme-preview-stage', 'aria-live': 'polite' });
    const previewName = h('div', { class: 'tile-theme-preview-name' });
    const previewHint = h('div', { class: 'tile-theme-preview-hint' });
    const previewPane = h('aside', { class: 'tile-theme-preview-pane', 'aria-label': '主题预览' },
      previewStage, previewName, previewHint,
    );
    const root = h('div', {
      class: 'tile-theme-popover',
      role: 'dialog',
      'aria-label': `${record.definition.title} 主题选择与预览`,
    }, header, h('div', { class: 'tile-theme-popover-body' }, list, previewPane));
    const current = this.themeFor(record);
    const popover: EditorPopover = {
      root,
      trigger,
      record,
      slot,
      previewStage,
      previewName,
      previewHint,
      options: new Map(),
      previews: new Map(),
      activeTheme: current,
      cleanup: () => {},
    };
    this.popover = popover;

    for (const [index, theme] of record.themes.entries()) {
      const [from, to] = SWATCHES[index % SWATCHES.length];
      const swatch = h('span', { class: 'tile-theme-swatch', text: theme.name.slice(0, 2), 'aria-hidden': 'true' });
      swatch.style.setProperty('--swatch-a', from);
      swatch.style.setProperty('--swatch-b', to);
      const option = h('button', {
        class: 'tile-theme-option',
        type: 'button',
        role: 'option',
        'aria-selected': String(theme.id === current),
        'data-theme-id': theme.id,
        title: theme.hint,
      },
        swatch,
        h('span', { class: 'tile-theme-option-name', text: theme.name }),
        h('span', { class: 'tile-theme-option-current', text: theme.id === current ? '当前' : '' }),
      ) as HTMLButtonElement;
      option.addEventListener('pointerenter', () => this.showPreview(popover, theme.id));
      option.addEventListener('focus', () => this.showPreview(popover, theme.id));
      option.addEventListener('click', (event) => {
        event.stopPropagation();
        this.setTheme(record, theme.id);
        this.closePopover(true);
      });
      popover.options.set(theme.id, option);
      list.append(option);
    }

    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target as Node | null;
      if (target && (root.contains(target) || trigger.contains(target))) return;
      this.closePopover();
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        this.closePopover(true);
        return;
      }
      const active = document.activeElement as HTMLElement | null;
      if (!active || !root.contains(active)) return;
      const option = active.closest<HTMLButtonElement>('.tile-theme-option');
      if (!option) return;
      const ids = record.themes.map((theme) => theme.id);
      const index = ids.indexOf(popover.activeTheme);
      let next = index;
      if (event.key === 'ArrowRight' || event.key === 'ArrowDown') next = (index + 1 + ids.length) % ids.length;
      else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') next = (index - 1 + ids.length) % ids.length;
      else if (event.key === 'Home') next = 0;
      else if (event.key === 'End') next = ids.length - 1;
      else return;
      event.preventDefault();
      popover.options.get(ids[next])?.focus();
    };
    const onScroll = (event: Event): void => {
      const target = event.target as Node | null;
      if (target && root.contains(target)) return;
      this.closePopover();
    };
    const onResize = (): void => this.closePopover();
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown, true);
    document.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', onResize);
    closeBtn.addEventListener('click', () => this.closePopover(true));
    popover.cleanup = () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown, true);
      document.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', onResize);
    };

    root.style.visibility = 'hidden';
    document.body.append(root);
    const anchor = trigger.getBoundingClientRect();
    const panel = root.getBoundingClientRect();
    const viewportWidth = window.innerWidth || 1280;
    const viewportHeight = window.innerHeight || 800;
    root.style.left = `${Math.min(Math.max(12, anchor.left), Math.max(12, viewportWidth - panel.width - 12))}px`;
    let top = anchor.bottom + 10;
    if (top + panel.height > viewportHeight - 12) top = Math.max(12, anchor.top - panel.height - 10);
    root.style.top = `${top}px`;
    root.style.visibility = '';
    trigger.setAttribute('aria-expanded', 'true');
    this.showPreview(popover, current);
    requestAnimationFrame(() => root.classList.add('is-open'));
  }

  private showPreview(popover: EditorPopover, themeId: string): void {
    const resolved = resolveHomeTileTheme(popover.record.themes, themeId, popover.record.defaultTheme);
    popover.activeTheme = resolved.id;
    const current = this.themeFor(popover.record);
    for (const [id, option] of popover.options) {
      option.classList.toggle('is-previewing', id === resolved.id);
      option.setAttribute('aria-selected', String(id === current));
      const badge = option.querySelector<HTMLElement>('.tile-theme-option-current');
      if (badge) badge.textContent = id === current ? '当前' : '';
    }
    popover.previewName.textContent = resolved.name;
    popover.previewHint.textContent = resolved.hint;
    let preview = popover.previews.get(resolved.id);
    if (!preview) {
      preview = this.buildPreview(popover.record, popover.slot, resolved.id);
      popover.previews.set(resolved.id, preview);
    }
    popover.previewStage.replaceChildren(preview);
  }

  private buildPreview(record: RegisteredHomeTile, slot: HTMLElement, themeId: string): HTMLElement {
    const resolved = resolveHomeTileTheme(record.themes, themeId, record.defaultTheme);
    let preview: HTMLElement | null = null;
    if (resolved.id === record.defaultTheme) preview = this.buildOriginalPreview(slot);
    if (!preview) {
      try {
        const candidate = record.definition.preview?.(resolved.id);
        if (candidate instanceof HTMLElement) preview = candidate;
      } catch (error) {
        console.warn(`[home-editor] 主题预览失败 ${record.key}/${resolved.id}`, error);
      }
    }
    if (!preview) {
      const index = Math.max(0, record.themes.findIndex((theme) => theme.id === resolved.id));
      const [from, to] = SWATCHES[index % SWATCHES.length];
      preview = h('div', { class: 'tile-theme-preview-fallback' });
      preview.style.setProperty('--swatch-a', from);
      preview.style.setProperty('--swatch-b', to);
      preview.append(
        h('span', { class: 'tile-theme-preview-fallback-glyph', text: resolved.name.slice(0, 2) }),
        h('strong', { text: resolved.name }),
        h('small', { text: resolved.hint }),
      );
    } else {
      preview.classList.add('tile-theme-preview-rendered');
    }
    preview.setAttribute('aria-hidden', 'true');
    preview.querySelectorAll('a, button, input, select, textarea').forEach((node) => {
      node.setAttribute('tabindex', '-1');
      node.setAttribute('aria-hidden', 'true');
    });
    return preview;
  }

  /** 悬停「原版磁贴」主题时，用当前卡片原版 DOM 的真实快照做等比缩小预览。 */
  private buildOriginalPreview(slot: HTMLElement): HTMLElement | null {
    const rect = slot.getBoundingClientRect();
    const width = Math.round(rect.width);
    const height = Math.round(rect.height);
    if (width < 40 || height < 30) return null;
    const node = slot.cloneNode(true) as HTMLElement;
    node.classList.remove('is-themed-slot', 'is-edit-selected');
    node.querySelectorAll(':scope > .slot-theme-mount').forEach((child) => child.remove());
    node.style.width = `${width}px`;
    node.style.height = `${height}px`;
    node.style.pointerEvents = 'none';
    const wrap = h('div', { class: 'tile-theme-preview-native' });
    const frame = h('div', { class: 'tile-theme-preview-native-frame' });
    const scale = Math.min(278 / width, 170 / height, 1);
    frame.style.width = `${width}px`;
    frame.style.height = `${height}px`;
    frame.style.transform = `translate(-50%, -50%) scale(${scale})`;
    frame.append(node);
    wrap.append(frame);
    return wrap;
  }
}
