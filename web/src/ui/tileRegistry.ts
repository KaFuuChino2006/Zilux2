/**
 * 首页内容卡片注册表。
 *
 * 每个首页模块由可安装插件注册，插件自己声明主题清单、主题含义与渲染函数。
 * 宿主只负责布局、拖拽、尺寸、主题选择与生命周期；不再维护一套全局通用换肤样式。
 */
import type { PluginFieldValue } from './pluginSettingsRegistry';

export type TileThemeChrome = 'card' | 'bare';

export interface HomeTileTheme {
  id: string;
  name: string;
  hint: string;
  /** bare：浏览态隐藏宿主标题栏，由主题自己接管整张卡片。 */
  chrome: TileThemeChrome;
}

export const DEFAULT_TILE_THEME_ID = 'original';
export const DEFAULT_TILE_THEME: HomeTileTheme = {
  id: DEFAULT_TILE_THEME_ID,
  name: '原版磁贴',
  hint: '插件默认主题',
  chrome: 'card',
};

const THEME_ID_RE = /^[a-z0-9][a-z0-9._-]{0,47}$/i;
const MAX_TILE_THEMES = 40;

function cleanText(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

/** 把插件声明的主题整理成宿主可安全保存、展示的清单。 */
export function normalizeHomeTileThemes(input: unknown): HomeTileTheme[] {
  if (!Array.isArray(input)) return [{ ...DEFAULT_TILE_THEME }];
  const themes: HomeTileTheme[] = [];
  const seen = new Set<string>();
  for (const raw of input) {
    if (!raw || typeof raw !== 'object') continue;
    const item = raw as Record<string, unknown>;
    const id = cleanText(item.id, 48);
    if (!THEME_ID_RE.test(id) || seen.has(id.toLowerCase())) continue;
    const name = cleanText(item.name, 48) || id;
    const hint = cleanText(item.hint, 180) || name;
    const chrome: TileThemeChrome = item.chrome === 'bare' ? 'bare' : 'card';
    seen.add(id.toLowerCase());
    themes.push({ id, name, hint, chrome });
    if (themes.length >= MAX_TILE_THEMES) break;
  }
  return themes.length ? themes : [{ ...DEFAULT_TILE_THEME }];
}

export function resolveHomeTileTheme(themes: readonly HomeTileTheme[], id: string | undefined, fallbackId?: string): HomeTileTheme {
  if (id) {
    const found = themes.find((theme) => theme.id === id);
    if (found) return found;
  }
  if (fallbackId) {
    const preferred = themes.find((theme) => theme.id === fallbackId);
    if (preferred) return preferred;
  }
  return themes[0] ?? DEFAULT_TILE_THEME;
}

export interface TileSpan {
  w: number;
  h: number;
}

export interface TileRenderContext {
  tile: {
    id: string;
    key: string;
    pluginId: string;
    pluginName: string;
    title: string;
    theme: string;
  };
  /** 当前格数，方便磁贴根据大小换排版（例如小磁贴只显示 3 首）。 */
  size: TileSpan;
  getSetting<T extends PluginFieldValue>(key: string, fallback: T): T;
  setSetting(key: string, value: PluginFieldValue): void;
  refresh(): void;
  toast(text: string, kind?: 'info' | 'success' | 'warn' | 'error'): void;
  openSettings(key?: string): void;
}

export interface TileView {
  element: HTMLElement;
  refresh?(): void | Promise<void>;
  /** 磁贴被拖拽缩放后宿主主动通知新的格数，方便磁贴调整信息密度。 */
  onResize?(size: TileSpan): void;
  dispose?(): void;
}

export interface HomeTileDefinition {
  /** 磁贴短标识，对应清单贡献 `home.tile.<id>`。 */
  id: string;
  title: string;
  subtitle?: string;
  /** 头部小图标（emoji 或 1–2 个字符）。 */
  icon?: string;
  /** 默认占几列几行（列：1–12，行：一行 76px）。 */
  defaultSpan?: TileSpan;
  minSpan?: TileSpan;
  /** 插件提供的主题清单；缺省只有宿主基础主题 "original"。 */
  themes?: HomeTileTheme[];
  defaultTheme?: string;
  /** 是否加入首页默认流式排版并支持自动尺寸/位置（官方首页模块使用）。 */
  autoLayout?: boolean;
  /** 是否在头部显示刷新按钮（默认 true）。 */
  refreshable?: boolean;
  /** 宿主接管内部原生模块（保留给旧测试与兼容路径）。 */
  native?: boolean;
  /** 原生磁贴排序（越小越靠前）。 */
  order?: number;
  /**
   * 可选的主题预览：宿主主题面板悬停主题时调用。插件用当前卡片真实数据
   * 同步返回一个缩小的 DOM 预览，不应在这里发网络请求或创建定时器。
   */
  preview?(themeId: string): HTMLElement | null;
  render(ctx: TileRenderContext): TileView | Promise<TileView>;
}

export interface RegisteredHomeTile {
  key: string;
  pluginId: string;
  pluginName: string;
  pluginVersion: string;
  themes: HomeTileTheme[];
  defaultTheme: string;
  definition: HomeTileDefinition & { themes: HomeTileTheme[]; defaultTheme: string };
}

export const HOME_GRID_COLUMNS = 12;
export const HOME_TILE_MAX_ROWS = 32;
export const HOME_TILE_MIN_SPAN: TileSpan = { w: 2, h: 1 };
/** 原版首页磁贴保留的内部命名空间，与已安装插件 id 不重叠。 */
export const NATIVE_HOME_PLUGIN_ID = 'zilux2.native-home';

const tiles = new Map<string, RegisteredHomeTile>();
const listeners = new Set<() => void>();

export function homeTileKey(pluginId: string, tileId: string): string {
  return `${pluginId}::${tileId}`;
}

function emit(): void {
  for (const listener of [...listeners]) {
    try { listener(); } catch (error) { console.warn('[home-tiles] listener failed', error); }
  }
}

export function onHomeTilesChanged(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function registerHomeTile(
  pluginId: string,
  pluginName: string,
  pluginVersion: string,
  definition: HomeTileDefinition,
): () => void {
  if (!pluginId || !definition || typeof definition.id !== 'string' || !definition.id.trim()) return () => undefined;
  if (typeof definition.render !== 'function') return () => undefined;
  const id = definition.id.trim();
  const key = homeTileKey(pluginId, id);
  const themes = normalizeHomeTileThemes(definition.themes);
  const wantedDefault = cleanText(definition.defaultTheme, 48);
  const defaultTheme = resolveHomeTileTheme(themes, wantedDefault).id;
  const normalizedDefinition = {
    ...definition,
    id,
    title: definition.title || id,
    themes,
    defaultTheme,
  };
  const record: RegisteredHomeTile = {
    key,
    pluginId,
    pluginName: pluginName || pluginId,
    pluginVersion: pluginVersion || '',
    themes,
    defaultTheme,
    definition: normalizedDefinition,
  };
  tiles.set(key, record);
  emit();
  return () => {
    if (tiles.get(key) === record) {
      tiles.delete(key);
      emit();
    }
  };
}

/** 注册原版首页模块磁贴（由 HomeView 持有数据并渲染，卸载首页时统一释放）。 */
export function registerNativeHomeTile(definition: HomeTileDefinition): () => void {
  return registerHomeTile(NATIVE_HOME_PLUGIN_ID, 'Zilux2 原版首页', '', { ...definition, native: true });
}

export function unregisterPluginTiles(pluginId: string): void {
  let changed = false;
  for (const [key, record] of [...tiles]) {
    if (record.pluginId === pluginId) {
      tiles.delete(key);
      changed = true;
    }
  }
  if (changed) emit();
}

export function listHomeTiles(): RegisteredHomeTile[] {
  return [...tiles.values()]
    .filter((record) => !record.definition.native)
    .sort((a, b) => (a.definition.order ?? 1000) - (b.definition.order ?? 1000)
      || a.definition.title.localeCompare(b.definition.title, 'zh-Hans-CN'));
}

/** 原版首页磁贴按声明顺序排布，保证首次进入磁贴视图与老版首页模块顺序一致。 */
export function listNativeHomeTiles(): RegisteredHomeTile[] {
  return [...tiles.values()]
    .filter((record) => record.definition.native)
    .sort((a, b) => (a.definition.order ?? 0) - (b.definition.order ?? 0)
      || a.definition.title.localeCompare(b.definition.title, 'zh-Hans-CN'));
}

export function getHomeTile(pluginId: string, tileId: string): RegisteredHomeTile | undefined {
  return tiles.get(homeTileKey(pluginId, tileId));
}

export function getHomeTileByKey(key: string): RegisteredHomeTile | undefined {
  return tiles.get(key);
}
