/**
 * 插件界面槽位注册表：导航栏入口（rail）与快捷设置页签（quick tab）。
 *
 * 官方插件（主页面受信任运行时，pluginActivation）与第三方沙箱插件（pluginSandbox）
 * 都通过同一张注册表接入：激活时 ctx.ui.rail() / ctx.ui.quickTab() 注册，停用/卸载时
 * 由激活层注销。壳（app.ts）订阅 onPluginSlotsChanged 动态增删按钮、浮层、舞台层与页签；
 * 正在打开中的浮层 / 页签 / 页面在提供它的插件下线时自动收起并回退到安全位置。
 */
export type PluginRailKind = 'popover' | 'page' | 'action';

/** 传给插件 render() 的宿主句柄：控制由壳管理的浮层 / 舞台层。 */
export interface PluginRailHost {
  readonly kind: PluginRailKind;
  /** slot 注册表里的完整 key（plugin:<pluginId>::<id>）。 */
  readonly key: string;
  /** page 模式的页面可见性名字（与 registerPage 同名）；popover 模式同样给出但不使用。 */
  readonly pageName: string;
  /** 浮层当前是否展开（page 模式恒为 true）。 */
  isOpen(): boolean;
  open(): void;
  close(): void;
  /** 导航按钮上的「正在工作」状态（例如投送进行中）。 */
  setStreaming(on: boolean): void;
  /** 导航按钮上的角标文字；null 清除。 */
  setBadge(text: string | null): void;
}

/** render() 的返回：元素 + 可选生命周期。popover 模式用 activate/deactivate，page 模式用 mount/reveal/leave/refresh。 */
export interface PluginRailHandle {
  element: HTMLElement;
  activate?(): void;
  deactivate?(): void;
  mount?(): Promise<void> | void;
  reveal?(): Promise<void> | void;
  leave?(): Promise<void> | void;
  refresh?(): Promise<void> | void;
  dispose?(): void;
}

export interface PluginRailSpec {
  /** 插件内唯一 id（字母数字下划线连字符）。 */
  id: string;
  label: string;
  icon?: string;
  /** 在导航栏里的排序权重，缺省 60；内置入口占 10–90。 */
  order?: number;
  /** popover（点击弹浮层）/ page（整页舞台层）/ action（点击直接回调）。缺省 popover。 */
  kind?: PluginRailKind;
  guide?: string;
  /** page 模式下给页面的可见性名字（供 registerPage 使用），缺省 slot:<pluginId>:<id>。 */
  pageName?: string;
  /** 浮层外套上追加的类名（如 'airplay-pop'），只允许字母数字、连字符、下划线与空格。 */
  popoverClass?: string;
  render?(host: PluginRailHost): PluginRailHandle | HTMLElement | void;
  onClick?(): void;
}

export interface PluginQuickTabHost {
  /** 请求壳重绘当前页签内容（异步拉到新数据时用）。 */
  refresh(): void;
}

export interface PluginQuickTabHandle {
  element: HTMLElement;
  activate?(): void;
  deactivate?(): void;
  dispose?(): void;
}

export interface PluginQuickTabSpec {
  /** 页签 key（字母数字下划线连字符），不能与内置页签或其他插件重复。 */
  key: string;
  label: string;
  /** 在快捷设置页签条里的排序权重，缺省 100；内置页签占 10–90。 */
  order?: number;
  hint?: string;
  render(host: PluginQuickTabHost): PluginQuickTabHandle | HTMLElement;
}

export interface RegisteredPluginRail {
  pluginId: string;
  pluginName: string;
  pluginVersion: string;
  key: string;
  seq: number;
  spec: PluginRailSpec;
}

export interface RegisteredPluginQuickTab {
  pluginId: string;
  pluginName: string;
  pluginVersion: string;
  key: string;
  seq: number;
  spec: PluginQuickTabSpec;
}

export const BUILTIN_QUICK_TAB_KEYS: readonly string[] = [
  'cover', 'lyrics', 'visualizer', 'bgLyrics', 'play', 'sound', 'preview', 'transition', 'download',
];

const SAFE_ID = /^[A-Za-z0-9_-]{1,40}$/;

const rails = new Map<string, RegisteredPluginRail>();
const quickTabs = new Map<string, RegisteredPluginQuickTab>();
const listeners = new Set<() => void>();
let seq = 0;

function emit(): void {
  for (const listener of [...listeners]) {
    try { listener(); } catch (error) { console.warn('[plugin-slots] listener failed', error); }
  }
}

export function railSlotKey(pluginId: string, id: string): string {
  return `plugin:${pluginId}::${id}`;
}

export function onPluginSlotsChanged(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function cleanLabel(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`${field} 不能为空`);
  const text = value.trim();
  if (text.length > 24) throw new Error(`${field} 过长（最多 24 字）`);
  return text;
}

function cleanOrder(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(-1000, Math.min(1000, value)) : undefined;
}

export function registerPluginRail(
  pluginId: string, pluginName: string, pluginVersion: string, spec: PluginRailSpec,
): () => void {
  if (!spec || typeof spec !== 'object') throw new Error('ctx.ui.rail() 需要配置对象');
  const id = typeof spec.id === 'string' ? spec.id.trim() : '';
  if (!SAFE_ID.test(id)) throw new Error('ctx.ui.rail() 的 id 必须是 1–40 位字母、数字、下划线或连字符');
  const label = cleanLabel(spec.label, 'ctx.ui.rail() 的 label');
  const kind: PluginRailKind = spec.kind === 'page' || spec.kind === 'action' ? spec.kind : 'popover';
  if (kind !== 'action' && typeof spec.render !== 'function') {
    throw new Error(`ctx.ui.rail()（${kind}）需要提供 render(host)`);
  }
  if (kind === 'action' && typeof spec.onClick !== 'function' && typeof spec.render !== 'function') {
    throw new Error('ctx.ui.rail()（action）需要提供 onClick()');
  }
  const key = railSlotKey(pluginId, id);
  const record: RegisteredPluginRail = {
    pluginId,
    pluginName,
    pluginVersion,
    key,
    seq: ++seq,
    spec: {
      id, label, kind,
      icon: typeof spec.icon === 'string' ? spec.icon.slice(0, 40) : undefined,
      order: cleanOrder(spec.order),
      guide: typeof spec.guide === 'string' ? spec.guide.slice(0, 80) : undefined,
      pageName: typeof spec.pageName === 'string' && spec.pageName.trim() ? spec.pageName.trim().slice(0, 80) : undefined,
      popoverClass: typeof spec.popoverClass === 'string' && /^[A-Za-z0-9 _-]{1,60}$/.test(spec.popoverClass.trim())
        ? spec.popoverClass.trim() : undefined,
      render: typeof spec.render === 'function' ? spec.render : undefined,
      onClick: typeof spec.onClick === 'function' ? spec.onClick : undefined,
    },
  };
  rails.set(key, record);
  emit();
  return () => {
    if (rails.get(key) !== record) return;
    rails.delete(key);
    emit();
  };
}

export function registerPluginQuickTab(
  pluginId: string, pluginName: string, pluginVersion: string, spec: PluginQuickTabSpec,
): () => void {
  if (!spec || typeof spec !== 'object') throw new Error('ctx.ui.quickTab() 需要配置对象');
  const key = typeof spec.key === 'string' ? spec.key.trim() : '';
  if (key.startsWith('plugin:')) throw new Error('ctx.ui.quickTab() 的 key 不能以 plugin: 开头（保留前缀）');
  if (!SAFE_ID.test(key)) throw new Error('ctx.ui.quickTab() 的 key 必须是 1–40 位字母、数字、下划线或连字符');
  if (BUILTIN_QUICK_TAB_KEYS.includes(key)) throw new Error(`ctx.ui.quickTab() 的 key「${key}」与内置页签重名`);
  const label = cleanLabel(spec.label, 'ctx.ui.quickTab() 的 label');
  if (typeof spec.render !== 'function') throw new Error('ctx.ui.quickTab() 需要提供 render(host)');
  const existing = quickTabs.get(key);
  if (existing && existing.pluginId.toLowerCase() !== pluginId.toLowerCase()) {
    throw new Error(`ctx.ui.quickTab() 的 key「${key}」已被插件 ${existing.pluginId} 占用`);
  }
  const record: RegisteredPluginQuickTab = {
    pluginId,
    pluginName,
    pluginVersion,
    key,
    seq: ++seq,
    spec: {
      key, label,
      order: cleanOrder(spec.order),
      hint: typeof spec.hint === 'string' ? spec.hint.slice(0, 120) : undefined,
      render: spec.render,
    },
  };
  quickTabs.set(key, record);
  emit();
  return () => {
    if (quickTabs.get(key) !== record) return;
    quickTabs.delete(key);
    emit();
  };
}

export function unregisterPluginSlots(pluginId: string): void {
  let changed = false;
  const lower = pluginId.toLowerCase();
  for (const [key, record] of [...rails]) {
    if (record.pluginId.toLowerCase() === lower) { rails.delete(key); changed = true; }
  }
  for (const [key, record] of [...quickTabs]) {
    if (record.pluginId.toLowerCase() === lower) { quickTabs.delete(key); changed = true; }
  }
  if (changed) emit();
}

export function pluginRailSlots(): RegisteredPluginRail[] {
  return [...rails.values()].sort((a, b) => (a.spec.order ?? 60) - (b.spec.order ?? 60) || a.seq - b.seq);
}

export function pluginRailSlot(key: string): RegisteredPluginRail | null {
  return rails.get(key) ?? null;
}

export function pluginQuickTabSlots(): RegisteredPluginQuickTab[] {
  return [...quickTabs.values()].sort((a, b) => (a.spec.order ?? 100) - (b.spec.order ?? 100) || a.seq - b.seq);
}

export function pluginQuickTabSlot(key: string): RegisteredPluginQuickTab | null {
  return quickTabs.get(key) ?? null;
}

export function pluginSlotsDiagnostics(): { rails: string[]; quickTabs: string[] } {
  return { rails: [...rails.keys()], quickTabs: [...quickTabs.keys()] };
}
