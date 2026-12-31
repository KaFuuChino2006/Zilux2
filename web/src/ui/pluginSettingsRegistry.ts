/**
 * 插件设置扩展注册表。
 *
 * 插件只通过 activate(ctx) 里的 `ctx.settings` / `ctx.quick` 调用注册：
 *  - ctx.quick.toggle({ tab, key, label, hint, default, order, onChange })
 *      在便捷设置已有页签里追加一个开关（结构与内置 .quick-cell + pillSwitch 完全一致）。
 *  - ctx.settings.page({ key, title, hint, quick, full, tab, fields, onChange })
 *      新增一页设置：默认同时出现在便捷设置（独立页签）与完整设置弹窗（左侧入口）。
 *      `tab` 给已有便捷页签名时，设置项直接并入那一页；`quick:false` 只进完整设置，`full:false` 只进便捷设置。
 *  - ctx.settings.get / set / onDidChange 读写本插件命名空间下的值。
 *
 * 样式全部复用宿主现有类：quick-page-note / quick-section / quick-grid / quick-cell / quick-cell-title /
 * quick-cell-head / quick-cell-hint / quick-seg-slider / pill-switch；完整设置页复用 section / section-title /
 * field / set-row / set-row-main / set-row-label / set-row-hint / set-row-control / set-switch / seg。
 */
import { h } from './dom';
import QRCode from 'qrcode';
import { createSegmented, createSwitch, refreshSwitchControls, type SegmentedControl, type SwitchControl } from './switchControl';

export type PluginFieldValue = boolean | string | number;
export type PluginSettingListener = (pluginId: string, key: string, value: PluginFieldValue) => void;

export interface DisposerSink {
  add(fn: () => void): void;
}

export interface PluginToggleSpec {
  /** 本插件内唯一的设置键。 */
  key: string;
  label: string;
  hint?: string;
  /** 便捷设置里要并入的页签：cover / lyrics / visualizer / bgLyrics / play / sound / preview / transition / download。默认 play。 */
  tab?: string;
  default?: boolean;
  order?: number;
  /** 该开关只在这些条件下显示（返回 false 时渲染层隐藏）。 */
  visible?: () => boolean;
  onChange?: (value: boolean) => void;
}

export type PluginSelectOption = { value: string; label: string; hint?: string };

/** 插件自定义设置区域拿到的宿主统一能力：卡片壳由宿主提供，内部交互统一复用宿主控件。 */
export interface PluginCustomFieldHost {
  pluginId: string;
  pluginName: string;
  /** 挂载容器（已位于统一的快捷设置卡片 / 完整设置行内）。 */
  body: HTMLElement;
  get<T extends PluginFieldValue>(key: string, fallback: T): T;
  set(key: string, value: PluginFieldValue): void;
  /** 让当前打开的便捷设置立即重绘（例如登录态变化后）。 */
  refresh(): void;
  createSwitch(options: { value: boolean; ariaLabel?: string; onChange: (next: boolean) => void }): SwitchControl;
  createSegmented<T extends string>(options: {
    items: Array<{ value: T; label: string; title?: string }>;
    value: T;
    onChange: (next: T) => void;
    className?: string;
    guardPointer?: boolean;
    ariaLabel?: string;
  }): SegmentedControl<T>;
  button(label: string, onClick: () => void | Promise<void>, options?: { className?: string; title?: string }): HTMLButtonElement;
  /** 把一段文本（例如平台登录二维码 content）编码成统一尺寸的二维码图片，供插件登录面板展示。 */
  qrImage(content: string, size?: number): Promise<HTMLImageElement>;
}

export type PluginCustomFieldResult = HTMLElement | { element: HTMLElement; dispose?: () => void } | void;

export type PluginCustomFieldSpec = {
  kind: 'custom';
  key?: string;
  label?: string;
  hint?: string;
  order?: number;
  visible?: () => boolean;
  /** 由插件自己渲染一块统一风格的设置区域（例如平台账号登录面板）。 */
  render: (host: PluginCustomFieldHost) => PluginCustomFieldResult;
};

export type PluginFieldSpec =
  | { kind: 'toggle'; key: string; label: string; hint?: string; default?: boolean; order?: number; visible?: () => boolean; onChange?: (value: boolean) => void }
  | { kind: 'select'; key: string; label: string; hint?: string; default?: string; options: PluginSelectOption[]; order?: number; visible?: () => boolean; onChange?: (value: string) => void }
  | { kind: 'text'; key: string; label: string; hint?: string; default?: string; placeholder?: string; order?: number; visible?: () => boolean; onChange?: (value: string) => void }
  | { kind: 'number'; key: string; label: string; hint?: string; default?: number; min?: number; max?: number; step?: number; unit?: string; order?: number; visible?: () => boolean; onChange?: (value: number) => void }
  | { kind: 'button'; key: string; label: string; hint?: string; buttonLabel?: string; order?: number; visible?: () => boolean; onClick: () => void | Promise<void> }
  | { kind: 'note'; key?: string; label: string; text?: string; hint?: string; order?: number; visible?: () => boolean }
  | PluginCustomFieldSpec;

export interface PluginPageSpec {
  key: string;
  title: string;
  /** 页签 / 设置入口上的短标签，缺省用 title。 */
  label?: string;
  hint?: string;
  order?: number;
  /** 是否出现在便捷设置；缺省 true（当给了 tab 时表示并入已有页签，而不是新开页签）。 */
  quick?: boolean;
  /** 是否出现在完整设置弹窗；缺省 true。 */
  full?: boolean;
  /** 并入已有的便捷设置页签（cover / lyrics / visualizer / bgLyrics / play / sound / preview / transition / download）。 */
  tab?: string;
  /** 完整设置弹窗的左侧入口名，缺省用 title。 */
  section?: string;
  icon?: string;
  fields: PluginFieldSpec[];
  visible?: () => boolean;
  onChange?: (key: string, value: PluginFieldValue) => void;
}

export interface RegisteredQuickToggle {
  pluginId: string;
  pluginName: string;
  order: number;
  spec: PluginToggleSpec & { tab: string };
  getValue(): boolean;
  setValue(value: boolean): void;
}

export interface RegisteredPluginPage {
  pluginId: string;
  pluginName: string;
  order: number;
  spec: PluginPageSpec;
}

const STORE_KEY = 'zilux2.pluginSettings.v1';
const QUICK_TABS = new Set(['cover', 'lyrics', 'visualizer', 'bgLyrics', 'play', 'sound', 'preview', 'transition', 'download']);

type ValueStore = Record<string, Record<string, PluginFieldValue>>;
let store: ValueStore = loadStore();
let changeSeq = 0;

function loadStore(): ValueStore {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return {};
    const out: ValueStore = {};
    for (const [pluginId, values] of Object.entries(parsed as Record<string, unknown>)) {
      if (!values || typeof values !== 'object') continue;
      const clean: Record<string, PluginFieldValue> = {};
      for (const [key, value] of Object.entries(values as Record<string, unknown>)) {
        if (typeof value === 'boolean' || typeof value === 'string' || (typeof value === 'number' && Number.isFinite(value))) {
          clean[key] = value;
        }
      }
      out[pluginId] = clean;
    }
    return out;
  } catch {
    return {};
  }
}

function saveStore(): void {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(store));
  } catch {
    // 存不了时保留内存值，本次会话仍可用。
  }
}

const valueListeners = new Set<PluginSettingListener>();
const defListeners = new Set<() => void>();
const quickDefsChangedListeners = new Set<() => void>();

/** 注册定义变化（页面/开关增删、插件上下线、名称变化）时通知便捷设置与完整设置刷新页签结构。 */
export function onPluginQuickSettingsChanged(listener: () => void): () => void {
  quickDefsChangedListeners.add(listener);
  return () => quickDefsChangedListeners.delete(listener);
}

/** 任意插件设置值变化。 */
export function onPluginSettingChanged(listener: PluginSettingListener): () => void {
  valueListeners.add(listener);
  return () => valueListeners.delete(listener);
}

function notifyDefs(): void {
  for (const listener of [...defListeners]) {
    try { listener(); } catch (error) { console.warn('[plugin-settings] listener failed', error); }
  }
  for (const listener of [...quickDefsChangedListeners]) {
    try { listener(); } catch (error) { console.warn('[plugin-settings] quick listener failed', error); }
  }
}

export function getPluginSetting<T extends PluginFieldValue>(pluginId: string, key: string, fallback: T): T {
  const value = store[pluginId]?.[key];
  if (typeof value === typeof fallback) {
    if (typeof value === 'number' && !Number.isFinite(value)) return fallback;
    return value as T;
  }
  return fallback;
}

export function hasPluginSetting(pluginId: string, key: string): boolean {
  return typeof store[pluginId]?.[key] !== 'undefined';
}

export function setPluginSetting(pluginId: string, key: string, value: PluginFieldValue): void {
  if (!pluginId || !key) return;
  if (typeof value === 'number' && !Number.isFinite(value)) return;
  const bucket = (store[pluginId] ??= {});
  if (bucket[key] === value) return;
  bucket[key] = value;
  saveStore();
  changeSeq += 1;
  for (const listener of [...valueListeners]) {
    try { listener(pluginId, key, value); } catch (error) { console.warn('[plugin-settings] value listener failed', error); }
  }
}

/** 仅测试/重置用：清空全部插件设置值（不清定义）。 */
export function resetPluginSettingValues(): void {
  store = {};
  saveStore();
  for (const listener of [...valueListeners]) {
    try { listener('*', '*', 0); } catch { /* ignore */ }
  }
}

/* ------------------------------------------------------------------ */
/* 定义注册                                                             */
/* ------------------------------------------------------------------ */

interface ToggleRecord {
  pluginId: string;
  pluginName: string;
  order: number;
  spec: PluginToggleSpec & { tab: string };
  setValue(value: boolean): void;
}

const toggles = new Map<string, ToggleRecord>();
const pages = new Map<string, RegisteredPluginPage>();

const recordId = (pluginId: string, key: string): string => `${pluginId}::${key}`;

export function registerPluginToggle(pluginId: string, pluginName: string, spec: PluginToggleSpec): () => void {
  if (!spec || typeof spec.key !== 'string' || !spec.key || typeof spec.label !== 'string' || !spec.label) return () => undefined;
  const tab = typeof spec.tab === 'string' && QUICK_TABS.has(spec.tab) ? spec.tab : 'play';
  const id = recordId(pluginId, spec.key);
  const record: ToggleRecord = {
    pluginId,
    pluginName: pluginName || pluginId,
    order: Number.isFinite(spec.order) ? Number(spec.order) : 100,
    spec: { ...spec, tab },
    setValue(value: boolean) {
      setPluginSetting(pluginId, spec.key, value === true);
      // 把变化同步给同一开关的其它渲染实例（例如完整设置与快捷设置同时可见）。
      for (const entry of [...toggleEls.get(id) ?? []]) {
        if (entry.control.getValue() !== (value === true)) entry.control.setValue(value === true, { silent: true, animate: true });
      }
    },
  };
  toggles.set(id, record);
  // 已持久化的值不覆盖；若从未写过且声明了默认值，记下默认值以便 get 直接读取。
  if (!hasPluginSetting(pluginId, spec.key) && typeof spec.default === 'boolean') {
    store[pluginId] = { ...(store[pluginId] ?? {}), [spec.key]: spec.default };
    saveStore();
  }
  notifyDefs();
  return () => {
    if (toggles.get(id) === record) {
      toggles.delete(id);
      notifyDefs();
    }
  };
}

export function registerPluginPage(pluginId: string, pluginName: string, spec: PluginPageSpec): () => void {
  if (!spec || typeof spec.key !== 'string' || !spec.key || typeof spec.title !== 'string' || !spec.title || !Array.isArray(spec.fields)) {
    return () => undefined;
  }
  const id = recordId(pluginId, spec.key);
  const record: RegisteredPluginPage = {
    pluginId,
    pluginName: pluginName || pluginId,
    order: Number.isFinite(spec.order) ? Number(spec.order) : 100,
    spec: {
      ...spec,
      label: spec.label || spec.title,
      section: spec.section || spec.title,
      quick: spec.quick !== false,
      full: spec.full !== false,
    },
  };
  pages.set(id, record);
  for (const field of spec.fields) {
    if ('key' in field && typeof field.key === 'string' && field.key && 'default' in field && typeof field.default !== 'undefined'
      && !hasPluginSetting(pluginId, field.key)) {
      store[pluginId] = { ...(store[pluginId] ?? {}), [field.key]: field.default };
    }
  }
  saveStore();
  notifyDefs();
  return () => {
    if (pages.get(id) === record) {
      pages.delete(id);
      notifyDefs();
    }
  };
}

/** 插件卸载或升级前调用：清掉该插件注册的全部开关与页面。 */
export function unregisterPluginSettings(pluginId: string): void {
  let changed = false;
  for (const [id, record] of [...toggles]) {
    if (record.pluginId === pluginId) { toggles.delete(id); changed = true; }
  }
  for (const [id, record] of [...pages]) {
    if (record.pluginId === pluginId) { pages.delete(id); changed = true; }
  }
  if (changed) notifyDefs();
}

/** 已有便捷页签里追加的开关（按注册顺序稳定排序）。 */
export function pluginTogglesForTab(tab: string): RegisteredQuickToggle[] {
  return [...toggles.values()]
    .filter((record) => record.spec.tab === tab)
    .sort((a, b) => a.order - b.order || a.pluginName.localeCompare(b.pluginName) || a.spec.label.localeCompare(b.spec.label))
    .map((record) => ({
      pluginId: record.pluginId,
      pluginName: record.pluginName,
      order: record.order,
      spec: record.spec,
      getValue: () => getPluginSetting(record.pluginId, record.spec.key, record.spec.default === true),
      setValue: (value: boolean) => record.setValue(value),
    }));
}

/** 已并入某个已有便捷页签的页面（不新开页签）。 */
export function pluginPagesInTab(tab: string): RegisteredPluginPage[] {
  return [...pages.values()]
    .filter((record) => record.spec.quick !== false && record.spec.tab === tab)
    .sort((a, b) => a.order - b.order || a.spec.title.localeCompare(b.spec.title));
}

/** 在便捷设置里拥有独立页签的页面。 */
export function pluginQuickPages(): RegisteredPluginPage[] {
  return [...pages.values()]
    .filter((record) => record.spec.quick !== false && !record.spec.tab)
    .sort((a, b) => a.order - b.order || a.spec.title.localeCompare(b.spec.title));
}

/** 是否还有某个便捷页签的插件内容（用于决定是否显示「更多」等）。 */
export function quickTabHasPluginContent(tab: string): boolean {
  return pluginTogglesForTab(tab).length > 0 || pluginPagesInTab(tab).length > 0;
}

export function pluginQuickPageByTabKey(tabKey: string): RegisteredPluginPage | undefined {
  const key = tabKey.startsWith('plugin:') ? tabKey.slice('plugin:'.length) : tabKey;
  return [...pages.values()].find((record) => record.spec.quick !== false && !record.spec.tab
    && (record.spec.key === key || `${record.pluginId}::${record.spec.key}` === key));
}

/** 完整设置弹窗里的插件页面。 */
export function pluginFullPages(): RegisteredPluginPage[] {
  return [...pages.values()]
    .filter((record) => record.spec.full !== false)
    .sort((a, b) => a.order - b.order || a.spec.title.localeCompare(b.spec.title));
}

export function pluginFullPage(pageKey: string): RegisteredPluginPage | undefined {
  const key = pageKey.startsWith('plugin:') ? pageKey.slice('plugin:'.length) : pageKey;
  return [...pages.values()].find((record) => record.spec.full !== false
    && (record.spec.key === key || `${record.pluginId}::${record.spec.key}` === key));
}

/* ------------------------------------------------------------------ */
/* 渲染                                                                 */
/* ------------------------------------------------------------------ */

interface ToggleEl { pluginId: string; key: string; control: SwitchControl }
const toggleEls = new Map<string, Set<ToggleEl>>();

function trackToggle(id: string, entry: ToggleEl, sink?: DisposerSink): SwitchControl {
  let set = toggleEls.get(id);
  if (!set) { set = new Set(); toggleEls.set(id, set); }
  set.add(entry);
  sink?.add(() => {
    const current = toggleEls.get(id);
    current?.delete(entry);
    if (current && current.size === 0) toggleEls.delete(id);
  });
  return entry.control;
}

function fieldVisible(field: { visible?: () => boolean }): boolean {
  if (typeof field.visible !== 'function') return true;
  try { return field.visible() !== false; } catch { return true; }
}

function makeToggleControl(pluginId: string, pluginName: string, key: string, label: string, initial: boolean, onChange: (next: boolean) => void, sink?: DisposerSink): SwitchControl {
  const control = createSwitch({
    value: initial,
    ariaLabel: label,
    onChange: (next) => {
      setPluginSetting(pluginId, key, next);
      for (const entry of [...toggleEls.get(recordId(pluginId, key)) ?? []]) {
        if (entry.control !== control && entry.control.getValue() !== next) entry.control.setValue(next, { silent: true, animate: true });
      }
      onChange(next);
    },
  });
  void pluginName;
  return trackToggle(recordId(pluginId, key), { pluginId, key, control }, sink);
}

/** 便捷设置（quick）里的单个开关卡片。 */
function buildQuickToggleCell(pluginId: string, pluginName: string, key: string, label: string, hint: string | undefined, initial: boolean, onChange: (next: boolean) => void, sink?: DisposerSink): HTMLElement {
  const control = makeToggleControl(pluginId, pluginName, key, label, initial, onChange, sink);
  const cell = h(
    'div',
    { class: 'quick-cell is-wide plugin-quick-cell', 'data-plugin-id': pluginId, 'data-setting-key': key },
    h('div', { class: 'quick-cell-head' }, h('div', { class: 'quick-cell-title', text: label }), control.root),
  );
  if (hint) cell.append(h('div', { class: 'quick-cell-hint', text: hint }));
  return cell;
}

/** 便捷设置里的字段（非开关）：分段 / 文本 / 数字 / 按钮 / 说明。 */
function buildCustomHost(pluginId: string, pluginName: string, body: HTMLElement): PluginCustomFieldHost {
  return {
    pluginId,
    pluginName,
    body,
    get: <T extends PluginFieldValue>(key: string, fallback: T): T => getPluginSetting(pluginId, key, fallback),
    set: (key: string, value: PluginFieldValue): void => setPluginSetting(pluginId, key, value),
    refresh: (): void => { window.dispatchEvent(new CustomEvent('zilux:plugin-quick-refresh')); },
    createSwitch: (options) => createSwitch({ value: options.value, ariaLabel: options.ariaLabel, onChange: options.onChange }),
    createSegmented: <T extends string>(options: {
      items: Array<{ value: T; label: string; title?: string }>;
      value: T;
      onChange: (next: T) => void;
      className?: string;
      guardPointer?: boolean;
      ariaLabel?: string;
    }): SegmentedControl<T> => createSegmented<T>({
      items: options.items,
      value: options.value,
      onChange: options.onChange,
      className: options.className ?? 'quick-seg-slider',
      guardPointer: options.guardPointer ?? true,
      ariaLabel: options.ariaLabel,
    }),
    button: (label: string, onClick: () => void | Promise<void>, options?: { className?: string; title?: string }): HTMLButtonElement => {
      const button = h('button', { class: options?.className ? `plugin-btn ${options.className}` : 'plugin-btn', type: 'button' }) as HTMLButtonElement;
      button.textContent = label;
      if (options?.title) button.title = options.title;
      button.addEventListener('click', () => {
        try { void Promise.resolve(onClick()).catch((error) => console.warn('[plugin-settings] custom action failed', error)); }
        catch (error) { console.warn('[plugin-settings] custom action failed', error); }
      });
      return button;
    },
    qrImage: async (content: string, size = 176): Promise<HTMLImageElement> => {
      const dataUrl = await QRCode.toDataURL(content, { width: Math.max(96, Math.min(360, Math.round(size))), margin: 1, errorCorrectionLevel: 'M' });
      const img = h('img', { class: 'plugin-qr-img', alt: '登录二维码' }) as HTMLImageElement;
      img.src = dataUrl;
      return img;
    },
  };
}

function renderCustomField(pluginId: string, pluginName: string, field: PluginCustomFieldSpec, body: HTMLElement, sink?: DisposerSink): void {
  const host = buildCustomHost(pluginId, pluginName, body);
  try {
    const result = field.render(host);
    if (result instanceof HTMLElement) {
      body.append(result);
    } else if (result && result.element instanceof HTMLElement) {
      body.append(result.element);
      if (typeof result.dispose === 'function') sink?.add(result.dispose);
    }
  } catch (error) {
    console.warn('[plugin-settings] custom field render failed', error);
    body.append(h('div', { class: 'quick-cell-hint', text: '插件设置区域渲染失败：' + (error instanceof Error ? error.message : String(error)) }));
  }
}

function buildQuickField(pluginId: string, pluginName: string, field: PluginFieldSpec, sink?: DisposerSink): HTMLElement | null {
  if (!fieldVisible(field)) return null;
  switch (field.kind) {
    case 'toggle': {
      const initial = getPluginSetting(pluginId, field.key, field.default === true);
      return buildQuickToggleCell(pluginId, pluginName, field.key, field.label, field.hint, initial, field.onChange ?? (() => undefined), sink);
    }
    case 'select': {
      const initial = getPluginSetting(pluginId, field.key, field.default ?? field.options[0]?.value ?? '');
      const control: SegmentedControl<string> = createSegmented<string>({
        className: 'quick-seg-slider',
        guardPointer: true,
        items: field.options.map((option) => ({ value: option.value, label: option.label, title: option.hint })),
        value: initial,
        onChange: (next) => {
          setPluginSetting(pluginId, field.key, next);
          field.onChange?.(next);
        },
      });
      const cell = h(
        'div',
        { class: 'quick-cell is-wide plugin-quick-cell', 'data-plugin-id': pluginId, 'data-setting-key': field.key },
        h('div', { class: 'quick-cell-title', text: field.label }),
        control.root,
      );
      if (field.hint) cell.append(h('div', { class: 'quick-cell-hint', text: field.hint }));
      return cell;
    }
    case 'text': {
      const input = h('input', { class: 'updates-input plugin-field-input', type: 'text', placeholder: field.placeholder ?? '', value: getPluginSetting(pluginId, field.key, field.default ?? '') });
      input.value = getPluginSetting(pluginId, field.key, field.default ?? '');
      input.addEventListener('change', () => {
        setPluginSetting(pluginId, field.key, input.value);
        field.onChange?.(input.value);
      });
      const cell = h('div', { class: 'quick-cell is-wide plugin-quick-cell', 'data-plugin-id': pluginId, 'data-setting-key': field.key },
        h('div', { class: 'quick-cell-title', text: field.label }), input);
      if (field.hint) cell.append(h('div', { class: 'quick-cell-hint', text: field.hint }));
      return cell;
    }
    case 'number': {
      const initial = getPluginSetting(pluginId, field.key, typeof field.default === 'number' ? field.default : 0);
      const input = h('input', {
        class: 'updates-input plugin-field-input',
        type: 'number',
        min: field.min ?? '',
        max: field.max ?? '',
        step: field.step ?? 1,
      });
      input.value = String(initial);
      const read = (): number => {
        const raw = Number(input.value);
        if (!Number.isFinite(raw)) return initial;
        let value = raw;
        if (typeof field.min === 'number') value = Math.max(field.min, value);
        if (typeof field.max === 'number') value = Math.min(field.max, value);
        return value;
      };
      input.addEventListener('change', () => {
        const value = read();
        input.value = String(value);
        setPluginSetting(pluginId, field.key, value);
        field.onChange?.(value);
      });
      const cell = h('div', { class: 'quick-cell is-wide plugin-quick-cell', 'data-plugin-id': pluginId, 'data-setting-key': field.key },
        h('div', { class: 'quick-cell-title', text: field.label }),
        h('div', { class: 'plugin-number-row' }, input, field.unit ? h('span', { class: 'quick-cell-hint', text: field.unit }) : null));
      if (field.hint) cell.append(h('div', { class: 'quick-cell-hint', text: field.hint }));
      return cell;
    }
    case 'button': {
      const run = (): void => {
        try { void Promise.resolve(field.onClick()).catch((error) => console.warn('[plugin-settings] action failed', error)); }
        catch (error) { console.warn('[plugin-settings] action failed', error); }
      };
      const button = h('button', { class: 'plugin-btn', type: 'button', text: field.buttonLabel || field.label });
      button.addEventListener('click', run);
      const cell = h('div', { class: 'quick-cell is-wide plugin-quick-cell', 'data-plugin-id': pluginId, 'data-setting-key': field.key },
        h('div', { class: 'quick-cell-title', text: field.label }), button);
      if (field.hint) cell.append(h('div', { class: 'quick-cell-hint', text: field.hint }));
      return cell;
    }
    case 'note': {
      const cell = h('div', { class: 'quick-cell is-wide plugin-quick-cell', 'data-plugin-id': pluginId },
        h('div', { class: 'quick-cell-title', text: field.label }));
      if (field.text) cell.append(h('div', { class: 'quick-cell-hint', text: field.text }));
      if (field.hint) cell.append(h('div', { class: 'quick-cell-hint', text: field.hint }));
      return cell;
    }
    case 'custom': {
      const cell = h('div', {
        class: 'quick-cell is-wide plugin-quick-cell plugin-custom-cell',
        'data-plugin-id': pluginId,
        ...(field.key ? { 'data-setting-key': field.key } : {}),
      });
      if (field.label) cell.append(h('div', { class: 'quick-cell-title', text: field.label }));
      if (field.hint) cell.append(h('div', { class: 'quick-cell-hint', text: field.hint }));
      const body = h('div', { class: 'plugin-custom-body' });
      cell.append(body);
      renderCustomField(pluginId, pluginName, field, body, sink);
      return cell;
    }
    default:
      return null;
  }
}

/** 便捷设置里某个内置页签的插件追加区：先并入该页的插件页面，再追加独立开关。 */
export function appendPluginQuickTabContributions(body: HTMLElement, sink: DisposerSink | undefined, tab: string): void {
  const tabPages = pluginPagesInTab(tab).filter((record) => !record.spec.visible || fieldVisible(record.spec as { visible?: () => boolean }));
  const togglesForTab = pluginTogglesForTab(tab).filter((record) => fieldVisible(record.spec));
  if (tabPages.length === 0 && togglesForTab.length === 0) return;

  const groups = new Map<string, { title: string; nodes: HTMLElement[] }>();
  const push = (pluginId: string, pluginName: string, title: string, node: HTMLElement | null): void => {
    if (!node) return;
    const group = groups.get(pluginId) ?? { title: title || pluginName, nodes: [] };
    group.nodes.push(node);
    groups.set(pluginId, group);
  };

  for (const record of tabPages) {
    const wrap = buildPageFields(record, 'quick', sink);
    if (wrap) push(record.pluginId, record.pluginName, record.spec.title, wrap);
  }
  for (const record of togglesForTab) {
    const cell = buildQuickToggleCell(
      record.pluginId,
      record.pluginName,
      record.spec.key,
      record.spec.label,
      record.spec.hint,
      record.getValue(),
      (next) => record.spec.onChange?.(next),
      sink,
    );
    push(record.pluginId, record.pluginName, record.pluginName, cell);
  }

  for (const [, group] of groups) {
    const grid = h('div', { class: 'quick-grid plugin-quick-grid' });
    for (const node of group.nodes) grid.append(node);
    const sectionEl = h(
      'div',
      { class: 'plugin-quick-section' },
      h('div', { class: 'quick-section' }, h('span', { class: 'quick-section-title', text: group.title })),
      grid,
    );
    body.append(sectionEl);
  }
  refreshSwitchControls(body, false);
}

function buildPageFields(record: RegisteredPluginPage, mode: 'quick' | 'full', sink?: DisposerSink): HTMLElement | null {
  const { pluginId, pluginName, spec } = record;
  const nodes: HTMLElement[] = [];
  for (const field of [...spec.fields].sort((a, b) => (a.order ?? 100) - (b.order ?? 100))) {
    if (!fieldVisible(field)) continue;
    if (mode === 'quick') {
      if (field.kind === 'note') {
        nodes.push(h('div', { class: 'quick-cell is-wide plugin-quick-cell' },
          h('div', { class: 'quick-cell-title', text: field.label }),
          field.text ? h('div', { class: 'quick-cell-hint', text: field.text }) : null,
          field.hint ? h('div', { class: 'quick-cell-hint', text: field.hint }) : null));
      } else {
        const node = buildQuickField(pluginId, pluginName, field, sink);
        if (node) nodes.push(node);
      }
    } else {
      const node = buildFullField(pluginId, pluginName, spec, field, sink);
      if (node) nodes.push(node);
    }
  }
  if (nodes.length === 0) return null;
  if (mode === 'quick') {
    const grid = h('div', { class: 'quick-grid plugin-quick-grid' });
    for (const node of nodes) grid.append(node);
    return grid;
  }
  const wrap = h('div', { class: 'plugin-full-fields' });
  for (const node of nodes) wrap.append(node);
  return wrap;
}

function buildFullField(pluginId: string, pluginName: string, page: PluginPageSpec, field: PluginFieldSpec, sink?: DisposerSink): HTMLElement | null {
  if (!fieldVisible(field)) return null;
  const row = (label: string, hint: string | undefined, control: HTMLElement | null, stacked = false): HTMLElement => {
    const wrap = h('div', { class: `field set-row plugin-full-row${stacked ? ' is-stacked' : ''}` });
    const main = h('div', { class: 'set-row-main' }, h('div', { class: 'field-label set-row-label', text: label }), hint ? h('div', { class: 'field-hint set-row-hint', text: hint }) : null);
    wrap.append(main);
    if (control) wrap.append(h('div', { class: 'set-row-control' }, control));
    return wrap;
  };
  switch (field.kind) {
    case 'toggle': {
      const initial = getPluginSetting(pluginId, field.key, field.default === true);
      const control = makeToggleControl(pluginId, pluginName, field.key, field.label, initial, (next) => {
        page.onChange?.(field.key, next);
        field.onChange?.(next);
      }, sink);
      control.root.classList.add('set-switch');
      return row(field.label, field.hint, control.root);
    }
    case 'select': {
      const initial = getPluginSetting(pluginId, field.key, field.default ?? field.options[0]?.value ?? '');
      const control: SegmentedControl<string> = createSegmented<string>({
        className: 'seg',
        items: field.options.map((option) => ({ value: option.value, label: option.label, title: option.hint })),
        value: initial,
        onChange: (next) => {
          setPluginSetting(pluginId, field.key, next);
          page.onChange?.(field.key, next);
          field.onChange?.(next);
        },
      });
      return row(field.label, field.hint, control.root, true);
    }
    case 'text': {
      const input = h('input', { class: 'updates-input plugin-field-input', type: 'text', placeholder: field.placeholder ?? '' });
      input.value = getPluginSetting(pluginId, field.key, field.default ?? '');
      input.addEventListener('change', () => {
        setPluginSetting(pluginId, field.key, input.value);
        page.onChange?.(field.key, input.value);
        field.onChange?.(input.value);
      });
      return row(field.label, field.hint, input, true);
    }
    case 'number': {
      const initial = getPluginSetting(pluginId, field.key, typeof field.default === 'number' ? field.default : 0);
      const input = h('input', { class: 'updates-input plugin-field-input', type: 'number', min: field.min ?? '', max: field.max ?? '', step: field.step ?? 1 });
      input.value = String(initial);
      input.addEventListener('change', () => {
        let value = Number(input.value);
        if (!Number.isFinite(value)) value = initial;
        if (typeof field.min === 'number') value = Math.max(field.min, value);
        if (typeof field.max === 'number') value = Math.min(field.max, value);
        input.value = String(value);
        setPluginSetting(pluginId, field.key, value);
        page.onChange?.(field.key, value);
        field.onChange?.(value);
      });
      return row(field.label, field.hint, field.unit ? h('div', { class: 'plugin-number-row' }, input, h('span', { class: 'field-hint', text: field.unit })) : input, true);
    }
    case 'button': {
      const button = h('button', { class: 'plugin-btn', type: 'button', text: field.buttonLabel || field.label });
      button.addEventListener('click', () => {
        try { void Promise.resolve(field.onClick()).catch((error) => console.warn('[plugin-settings] action failed', error)); }
        catch (error) { console.warn('[plugin-settings] action failed', error); }
      });
      return row(field.label, field.hint, button);
    }
    case 'note': {
      return h('div', { class: 'plugin-full-note' }, h('div', { class: 'field-label set-row-label', text: field.label }),
        field.text ? h('div', { class: 'field-hint set-row-hint', text: field.text }) : null,
        field.hint ? h('div', { class: 'field-hint set-row-hint', text: field.hint }) : null);
    }
    case 'custom': {
      const wrap = h('div', { class: 'field set-row plugin-full-row is-stacked plugin-custom-row' });
      if (field.label || field.hint) {
        wrap.append(h('div', { class: 'set-row-main' },
          field.label ? h('div', { class: 'field-label set-row-label', text: field.label }) : null,
          field.hint ? h('div', { class: 'field-hint set-row-hint', text: field.hint }) : null));
      }
      const body = h('div', { class: 'plugin-custom-body set-row-control' });
      wrap.append(body);
      renderCustomField(pluginId, pluginName, field, body, sink);
      return wrap;
    }
    default:
      return null;
  }
}

/** 便捷设置里的独立插件页签内容。找不到页面（插件刚被卸载）时给出占位提示。 */
export function renderPluginQuickTabPage(body: HTMLElement, sink: DisposerSink | undefined, pageKey: string): boolean {
  const record = pluginQuickPageByTabKey(pageKey);
  if (!record) {
    body.append(h('div', { class: 'quick-grid' }, h('div', { class: 'quick-cell is-wide is-disabled' },
      h('div', { class: 'quick-cell-title', text: '插件不可用' }),
      h('div', { class: 'quick-cell-hint', text: '提供这页设置的插件当前未启用或已卸载。' }))));
    return false;
  }
  body.append(h('div', { class: 'plugin-quick-title-row' },
    h('span', { class: 'plugin-quick-badge', text: record.pluginName }),
    ...(record.spec.hint ? [h('span', { class: 'quick-cell-hint', text: record.spec.hint })] : [])));
  const node = buildPageFields(record, 'quick', sink);
  if (node) body.append(node);
  else body.append(h('div', { class: 'quick-grid' }, h('div', { class: 'quick-cell is-wide is-disabled' }, h('div', { class: 'quick-cell-hint', text: '这页暂时没有可显示的设置项。' }))));
  refreshSwitchControls(body, false);
  return true;
}

export function pluginQuickTabNote(pageKey: string): string {
  const record = pluginQuickPageByTabKey(pageKey);
  if (!record) return '插件设置页：提供该页的插件当前未启用。';
  return record.spec.hint || `${record.pluginName} · ${record.spec.title}`;
}

/** 完整设置弹窗里的插件页面节点。 */
export function buildPluginFullSettingsPage(pageKey: string, sink?: DisposerSink): HTMLElement {
  const record = pluginFullPage(pageKey);
  const root = h('div', { class: 'section plugin-full-section' });
  if (!record) {
    root.append(h('div', { class: 'section-title', text: '插件设置' }), h('div', { class: 'field-hint', text: '提供这页设置的插件当前未启用或已卸载。' }));
    return root;
  }
  root.append(h('div', { class: 'section-title', text: record.spec.title }));
  const meta = h('div', { class: 'plugin-full-meta' }, h('span', { class: 'plugin-quick-badge', text: record.pluginName }));
  if (record.spec.hint) meta.append(h('span', { class: 'field-hint', text: record.spec.hint }));
  root.append(meta);
  const node = buildPageFields(record, 'full', sink);
  if (node) root.append(node);
  else root.append(h('div', { class: 'field-hint', text: '这页暂时没有可显示的设置项。' }));
  refreshSwitchControls(root, false);
  return root;
}

/** 调试/诊断用：当前值快照。 */
export function pluginSettingsDiagnostics(): { toggles: number; pages: number; seq: number } {
  return { toggles: toggles.size, pages: pages.size, seq: changeSeq };
}
