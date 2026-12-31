/**
 * 通用插件激活层。
 *
 * 宿主通过 pluginRuntime 推送已安装插件与入口源码；歌词效果、动态桌面壁纸这类
 * 专用场景由各自运行时装载，其余 Web 插件（第三方平台、首页内容磁贴、桌面胶囊……）
 * 统一在这里激活：入口模块导出 `activate(ctx)`，ctx 是插件 SDK。
 */
import { host, hostAvailable } from './bridge';
import {
  getPluginRuntimeState, pluginRuntimeAvailable, refreshPlugins, subscribePluginRuntime,
  type InstalledPlugin,
} from './pluginRuntime';
import {
  PlatformError, callPlatform, hasFrontendPlatform, listPlatforms, onPlatformsChanged, platformDisplayName,
  registerPlatform, subscribePlatformAvailability, type PlatformCallOptions, type PlatformDefinition,
} from './pluginPlatform';
import {
  getPluginSetting, onPluginSettingChanged, registerPluginPage, registerPluginToggle, setPluginSetting,
  unregisterPluginSettings, type PluginFieldValue, type PluginPageSpec, type PluginToggleSpec,
} from '../ui/pluginSettingsRegistry';
import {
  registerHomeTile, unregisterPluginTiles, type HomeTileDefinition,
} from '../ui/tileRegistry';
import { onAccountChange } from './account';
import { activePlugins, dependencyProblem } from './pluginDependencies';
import { startSandboxedPlugin, type SandboxHostBridge } from './pluginSandbox';
import { readPluginState, removePluginState, writePluginState } from './pluginStateStore';
import {
  registerPluginQuickTab, registerPluginRail, unregisterPluginSlots,
  type PluginQuickTabSpec, type PluginRailSpec,
} from './pluginSlots';
import {
  HostPortError, hostPortAvailable, hostPortPermission, invokeHostPort, onHostPort,
  type HostPortName,
} from './hostPort';

export { readPluginState, removePluginState, writePluginState };

export interface PluginSettingsApi {
  get<T extends PluginFieldValue>(key: string, fallback: T): T;
  set(key: string, value: PluginFieldValue): void;
  /** 在便捷设置里加一个开关（默认并入「播放」页签，可用 tab 指定内置页签）。 */
  toggle(spec: PluginToggleSpec): () => void;
  /** 在便捷设置里加一个设置页：带 tab 并入对应内置页签，不带 tab 成为独立页签。 */
  page(spec: PluginPageSpec): () => void;
  onChanged(key: string, listener: (value: PluginFieldValue) => void): () => void;
}

export interface PluginQuickApi {
  toggle(spec: PluginToggleSpec): () => void;
  page(spec: PluginPageSpec): () => void;
  /** 让已经打开的便捷设置立刻重绘（插件异步拉到新数据时用）。 */
  refresh(): void;
}

export interface PluginPlatformApi {
  call<T = unknown>(
    platform: string, api: string, op: string, params?: Record<string, unknown>, options?: PlatformCallOptions,
  ): Promise<T>;
  /** 平台插件声明自己实现的登录 / 信息获取 API（宿主会校验清单贡献点）。 */
  provide(definition: PlatformDefinition): () => void;
  platforms(): Array<{ id: string; name: string; pluginId: string; enabled: boolean; callable: boolean }>;
  enabled(platform: string): boolean;
  callable(platform: string): boolean;
  displayName(platform: string): string;
  onChanged(listener: () => void): () => void;
  subscribeAvailability(listener: () => void): () => void;
}

export interface PluginHomeApi {
  registerTile(definition: HomeTileDefinition): () => void;
  /** 让磁贴板重绘（例如登录后内容插件想立刻刷新所有磁贴）。 */
  refreshTiles(): void;
}

export interface PluginTrackInput {
  id: string;
  title: string;
  artist?: string;
  album?: string;
  cover?: string;
  source?: string;
  durationMs?: number;
  [key: string]: unknown;
}

export interface PluginActionsApi {
  /** 立即播放一组歌（不会替换成首页推荐队列）。 */
  playTracks(tracks: PluginTrackInput[], index?: number): void;
  openLogin(source?: string): void;
  openSettings(key?: string): void;
  focusSearch(query?: string): void;
  toast(text: string, kind?: 'info' | 'success' | 'warn' | 'error'): void;
  /** 账号登录态变化（登录 / 退出 / 过期）时回调。 */
  onAuthChange(listener: () => void): () => void;
  /** 打开便捷设置（可指定内置页签）。 */
  openQuick(tab?: string): void;
}

export interface PluginStorageApi {
  get<T>(key: string, fallback: T): T;
  set(key: string, value: unknown): void;
  remove(key: string): void;
}

/**
 * 界面槽位：导航栏入口与快捷设置页签。插件激活时注册，停用/卸载时自动注销；
 * 壳随之增减按钮、浮层、舞台层与页签，并收起正在显示的那一项。
 */
export interface PluginUiApi {
  /** 在导航栏（rail）加一个入口：popover 浮层 / page 整页舞台层 / action 直接回调。 */
  rail(spec: PluginRailSpec): () => void;
  /** 在快捷设置加一个页签，内容由插件渲染。 */
  quickTab(spec: PluginQuickTabSpec): () => void;
}

/**
 * 宿主功能端口：调用宿主原生能力（投送 / 胶囊 / 遥控）并订阅其推送。
 * 清单里必须声明对应权限（feature.airplay / desktop.capsule / feature.remote）；
 * 对应功能插件未启用时宿主会拒绝调用（HostPortError.code === 'feature_disabled'）。
 */
export interface PluginHostApi {
  invoke<T = unknown>(
    port: HostPortName | string, action: string, params?: Record<string, unknown>, options?: { timeoutMs?: number },
  ): Promise<T>;
  on(port: HostPortName | string, listener: (payload: unknown) => void): () => void;
  available(): boolean;
}

export interface PluginContext {
  plugin: {
    id: string;
    name: string;
    version: string;
    author: string;
    description: string;
    contributions: string[];
    permissions: string[];
  };
  settings: PluginSettingsApi;
  quick: PluginQuickApi;
  platform: PluginPlatformApi;
  home: PluginHomeApi;
  actions: PluginActionsApi;
  storage: PluginStorageApi;
  ui: PluginUiApi;
  host: PluginHostApi;
  onCleanup(fn: () => void): void;
  isActive(): boolean;
}

export interface PluginActionHandlers {
  playTracks?: (tracks: PluginTrackInput[], index?: number) => void;
  openLogin?: (source?: string) => void;
  openSettings?: (key?: string) => void;
  openQuick?: (tab?: string) => void;
  focusSearch?: (query?: string) => void;
  toast?: (text: string, kind?: 'info' | 'success' | 'warn' | 'error') => void;
}

type Disposer = () => void;

interface ActivePlugin {
  stamp: string;
  disposers: Disposer[];
  /** 激活闭包里的存活标记：停用一开始就置 false，使清理回调与导出 deactivate 中的 ctx.isActive() 立刻返回 false。 */
  markInactive: () => void;
  deactivate?: () => void;
}

const SKIP_PREFIXES = ['lyric.effect.', 'wallpaper.desktop'];

/**
 * 插件能力权限（plugin.json → permissions）。前端运行时在每次调用受控能力前检查，
 * 未声明的能力直接抛出本错误且不产生任何副作用（不注册设置/磁贴、不写存储、不触发界面动作）。
 */
export class PluginPermissionError extends Error {
  constructor(
    public readonly pluginId: string,
    public readonly pluginName: string,
    public readonly permission: string,
    public readonly action: string,
  ) {
    super(`插件「${pluginName}」未声明权限 ${permission}，不能调用 ${action}。请在 plugin.json 的 permissions 中添加 ${permission} 后重新导入插件。`);
    this.name = 'PluginPermissionError';
  }
}

const active = new Map<string, ActivePlugin>();
const activationErrors = new Map<string, string>();
const authListeners = new Set<() => void>();
let actionHandlers: PluginActionHandlers = {};
let initialized = false;
let initializedAccountListener = false;
let queue: Promise<void> = Promise.resolve();

/** 由 App 在构造时注入播放 / 打开设置 / 轻提示等宿主能力。 */
export function setPluginActionHandlers(handlers: PluginActionHandlers): void {
  actionHandlers = { ...actionHandlers, ...handlers };
}

export function getPluginActionHandlers(): PluginActionHandlers {
  return actionHandlers;
}

function emitAuthChange(): void {
  for (const listener of [...authListeners]) {
    try { listener(); } catch (error) { console.warn('[plugin-activation] auth listener failed', error); }
  }
}

function stampOf(plugin: InstalledPlugin): string {
  return `${plugin.id}@${plugin.version}:${plugin.updatedAt}:${plugin.entrySource?.length ?? 0}:${plugin.name}`;
}

function isActivatable(plugin: InstalledPlugin): boolean {
  if (plugin.runtime !== 'web' || plugin.apiVersion !== 1) return false;
  if (!plugin.entrySource) return false;
  if (!plugin.contributions.length) return false;
  return plugin.contributions.some((contribution) => !SKIP_PREFIXES.some((prefix) => contribution === prefix || contribution.startsWith(prefix)));
}

type PluginEntryLoader = (source: string, pluginId: string) => Promise<Record<string, unknown>>;
let entryLoaderForTests: PluginEntryLoader | null = null;

/**
 * 自动化测试接缝：替换「Blob URL + 动态 import」的模块加载器，让行为测试能在 Node/happy-dom 里
 * 驱动真实的同步、依赖门控、激活与级联停用流程。传 null 恢复默认加载器；正常运行时始终为 null。
 */
export function setPluginEntryLoaderForTests(loader: PluginEntryLoader | null): void {
  entryLoaderForTests = loader;
}

function makeImportable(source: string): string {
  const assetBase = new URL('./assets/', document.baseURI).href;
  return source.replace(/(["'])\.\/([^"']+)\1/g, (_match, quote: string, file: string) =>
    `${quote}${new URL(file, assetBase).href}${quote}`);
}

function hasContribution(plugin: InstalledPlugin, candidates: string[]): boolean {
  if (!plugin.contributions.length) return true;
  return candidates.some((candidate) => plugin.contributions.includes(candidate));
}

function refreshQuick(): void {
  window.dispatchEvent(new CustomEvent('zilux:plugin-quick-refresh'));
}

let homeTilesRefreshQueued = false;

function refreshHomeTiles(): void {
  // 每个磁贴插件都会订阅登录态/平台变化并请求刷新首页；同一轮变化里合并为一次全板刷新，
  // 避免「多个内容插件各发一次事件 × 每块磁贴都刷新」造成的重复请求风暴。
  if (homeTilesRefreshQueued) return;
  homeTilesRefreshQueued = true;
  queueMicrotask(() => {
    homeTilesRefreshQueued = false;
    window.dispatchEvent(new CustomEvent('zilux:home-tiles-refresh'));
  });
}

function buildContext(plugin: InstalledPlugin, disposers: Disposer[], isActive: () => boolean): PluginContext {
  const pluginId = plugin.id;
  const pluginName = plugin.name || plugin.id;
  const grantedPermissions = new Set(plugin.permissions);
  const requirePermission = (permission: string, action: string): void => {
    if (!grantedPermissions.has(permission)) {
      throw new PluginPermissionError(pluginId, pluginName, permission, action);
    }
  };

  const settings: PluginSettingsApi = {
    get<T extends PluginFieldValue>(key: string, fallback: T): T {
      requirePermission('plugin.settings', 'ctx.settings.get()');
      return getPluginSetting<T>(pluginId, key, fallback);
    },
    set(key: string, value: PluginFieldValue): void {
      requirePermission('plugin.settings', 'ctx.settings.set()');
      setPluginSetting(pluginId, key, value);
    },
    toggle(spec: PluginToggleSpec): Disposer {
      requirePermission('plugin.settings', 'ctx.settings.toggle()');
      const off = registerPluginToggle(pluginId, pluginName, spec);
      disposers.push(off);
      return off;
    },
    page(spec: PluginPageSpec): Disposer {
      requirePermission('plugin.settings', 'ctx.settings.page()');
      const off = registerPluginPage(pluginId, pluginName, spec);
      disposers.push(off);
      return off;
    },
    onChanged(key: string, listener: (value: PluginFieldValue) => void): Disposer {
      requirePermission('plugin.settings', 'ctx.settings.onChanged()');
      const off = onPluginSettingChanged((changedPluginId, changedKey, value) => {
        if (changedPluginId !== pluginId) return;
        if (key && changedKey !== key) return;
        listener(value);
      });
      disposers.push(off);
      return off;
    },
  };

  const quick: PluginQuickApi = {
    toggle(spec: PluginToggleSpec): Disposer {
      requirePermission('plugin.quick', 'ctx.quick.toggle()');
      const off = registerPluginToggle(pluginId, pluginName, spec);
      disposers.push(off);
      return off;
    },
    page(spec: PluginPageSpec): Disposer {
      requirePermission('plugin.quick', 'ctx.quick.page()');
      const off = registerPluginPage(pluginId, pluginName, spec);
      disposers.push(off);
      return off;
    },
    refresh(): void {
      requirePermission('plugin.quick', 'ctx.quick.refresh()');
      refreshQuick();
    },
  };

  const platform: PluginPlatformApi = {
    call<T = unknown>(
      target: string, api: string, op: string, params: Record<string, unknown> = {}, options: PlatformCallOptions = {},
    ): Promise<T> {
      requirePermission('platform.call', 'ctx.platform.call()');
      return callPlatform<T>(pluginId, target, api, op, params, options);
    },
    provide(definition: PlatformDefinition): Disposer {
      requirePermission('platform.provide', 'ctx.platform.provide()');
      if (!definition || typeof definition.id !== 'string' || !definition.id) {
        throw new PlatformError('bad_request', '平台插件需要通过 provide() 声明平台 id');
      }
      const allowed = hasContribution(plugin, [
        `platform.login.${definition.id}`, `platform.api.${definition.id}`, `platform.${definition.id}`, 'platform.login',
      ]);
      if (!allowed) {
        throw new PlatformError('forbidden', `插件 ${pluginId} 未在清单声明 platform.login.${definition.id} / platform.api.${definition.id} 贡献点`);
      }
      const off = registerPlatform(pluginId, pluginName, plugin.version, definition);
      disposers.push(off);
      return off;
    },
    platforms() {
      return listPlatforms().map((item) => ({
        id: item.platform.id,
        name: item.platform.name || item.platform.id,
        pluginId: item.pluginId,
        enabled: true,
        callable: true,
      }));
    },
    enabled(target: string): boolean {
      // 平台插件在「便捷设置」里关掉后 provide() 被撤销，这里随之变成 false；前端内置平台（local）始终可用。
      return listPlatforms().some((item) => item.platform.id === target) || hasFrontendPlatform(target);
    },
    callable(target: string): boolean {
      return listPlatforms().some((item) => item.platform.id === target) || hasFrontendPlatform(target);
    },
    displayName(target: string): string {
      return platformDisplayName(target);
    },
    onChanged(listener: () => void): Disposer {
      const off = onPlatformsChanged(listener);
      disposers.push(off);
      return off;
    },
    subscribeAvailability(listener: () => void): Disposer {
      const off = subscribePlatformAvailability(listener);
      disposers.push(off);
      return off;
    },
  };

  const home: PluginHomeApi = {
    registerTile(definition: HomeTileDefinition): Disposer {
      requirePermission('home.tile', 'ctx.home.registerTile()');
      if (!definition || typeof definition.id !== 'string' || !definition.id) {
        throw new Error('registerTile() 需要磁贴 id');
      }
      const allowed = hasContribution(plugin, [`home.tile.${definition.id}`, 'home.tile']);
      if (!allowed) {
        throw new Error(`插件 ${pluginId} 未在清单声明 home.tile.${definition.id} 贡献点`);
      }
      const off = registerHomeTile(pluginId, pluginName, plugin.version, definition);
      disposers.push(off);
      return off;
    },
    refreshTiles(): void {
      requirePermission('home.tile', 'ctx.home.refreshTiles()');
      refreshHomeTiles();
    },
  };

  const actions: PluginActionsApi = {
    playTracks(tracks: PluginTrackInput[], index = 0): void {
      requirePermission('ui.actions', 'ctx.actions.playTracks()');
      if (!Array.isArray(tracks) || !tracks.length) return;
      if (actionHandlers.playTracks) actionHandlers.playTracks(tracks, index);
      else console.warn('[plugin-activation] playTracks 尚未接入宿主播放器');
    },
    openLogin(source?: string): void {
      requirePermission('ui.actions', 'ctx.actions.openLogin()');
      actionHandlers.openLogin?.(source);
    },
    openSettings(key?: string): void {
      requirePermission('ui.actions', 'ctx.actions.openSettings()');
      actionHandlers.openSettings?.(key);
    },
    openQuick(tab?: string): void {
      requirePermission('ui.actions', 'ctx.actions.openQuick()');
      actionHandlers.openQuick?.(tab);
    },
    focusSearch(query?: string): void {
      requirePermission('ui.actions', 'ctx.actions.focusSearch()');
      actionHandlers.focusSearch?.(query);
    },
    toast(text: string, kind: 'info' | 'success' | 'warn' | 'error' = 'info'): void {
      requirePermission('ui.actions', 'ctx.actions.toast()');
      if (actionHandlers.toast) actionHandlers.toast(text, kind);
      else console.info('[plugin]', text);
    },
    onAuthChange(listener: () => void): Disposer {
      requirePermission('ui.actions', 'ctx.actions.onAuthChange()');
      authListeners.add(listener);
      const off = () => { authListeners.delete(listener); };
      disposers.push(off);
      return off;
    },
  };

  const storage: PluginStorageApi = {
    get<T>(key: string, fallback: T): T {
      requirePermission('plugin.storage', 'ctx.storage.get()');
      return readPluginState<T>(pluginId, key, fallback);
    },
    set(key: string, value: unknown): void {
      requirePermission('plugin.storage', 'ctx.storage.set()');
      writePluginState(pluginId, key, value);
    },
    remove(key: string): void {
      requirePermission('plugin.storage', 'ctx.storage.remove()');
      removePluginState(pluginId, key);
    },
  };

  const ui: PluginUiApi = {
    rail(spec: PluginRailSpec): Disposer {
      requirePermission('ui.rail', 'ctx.ui.rail()');
      if (!spec || typeof spec.id !== 'string' || !spec.id.trim()) {
        throw new Error('ctx.ui.rail() 需要 id');
      }
      const allowed = hasContribution(plugin, [`ui.rail.${spec.id.trim()}`, 'ui.rail']);
      if (!allowed) {
        throw new Error(`插件 ${pluginId} 未在清单声明 ui.rail.${spec.id.trim()} 贡献点`);
      }
      const off = registerPluginRail(pluginId, pluginName, plugin.version, spec);
      disposers.push(off);
      return off;
    },
    quickTab(spec: PluginQuickTabSpec): Disposer {
      requirePermission('ui.quick', 'ctx.ui.quickTab()');
      if (!spec || typeof spec.key !== 'string' || !spec.key.trim()) {
        throw new Error('ctx.ui.quickTab() 需要 key');
      }
      const allowed = hasContribution(plugin, [`ui.quick.${spec.key.trim()}`, 'ui.quick']);
      if (!allowed) {
        throw new Error(`插件 ${pluginId} 未在清单声明 ui.quick.${spec.key.trim()} 贡献点`);
      }
      const off = registerPluginQuickTab(pluginId, pluginName, plugin.version, spec);
      disposers.push(off);
      return off;
    },
  };

  const host: PluginHostApi = {
    invoke<T = unknown>(
      port: HostPortName | string, action: string, params: Record<string, unknown> = {}, options: { timeoutMs?: number } = {},
    ): Promise<T> {
      const permission = hostPortPermission(port);
      if (!permission) return Promise.reject(new HostPortError(`未知宿主端口：${port}`, 'bad_port'));
      try {
        requirePermission(permission, `ctx.host.invoke('${port}')`);
      } catch (error) {
        return Promise.reject(error instanceof Error ? error : new Error(String(error)));
      }
      return invokeHostPort<T>(port, action, params, options.timeoutMs);
    },
    on(port: HostPortName | string, listener: (payload: unknown) => void): Disposer {
      const permission = hostPortPermission(port);
      if (!permission) throw new HostPortError(`未知宿主端口：${port}`, 'bad_port');
      requirePermission(permission, `ctx.host.on('${port}')`);
      if (typeof listener !== 'function') throw new Error('ctx.host.on() 需要回调函数');
      const off = onHostPort(port, listener);
      disposers.push(off);
      return off;
    },
    available(): boolean {
      return hostPortAvailable();
    },
  };

  return {
    plugin: {
      id: plugin.id,
      name: plugin.name,
      version: plugin.version,
      author: plugin.author,
      description: plugin.description,
      contributions: [...plugin.contributions],
      permissions: [...plugin.permissions],
    },
    settings,
    quick,
    platform,
    home,
    actions,
    storage,
    ui,
    host,
    onCleanup(fn: () => void): void {
      if (typeof fn === 'function') disposers.push(fn);
    },
    isActive,
  };
}

async function activatePlugin(plugin: InstalledPlugin, stamp: string): Promise<void> {
  if (!plugin.entrySource) throw new Error(plugin.entryError || `插件 ${plugin.id} 没有可执行的入口模块`);
  const disposers: Disposer[] = [];
  let alive = true;
  const entry: ActivePlugin = { stamp, disposers, markInactive: () => { alive = false; } };
  // 第三方（宿主快照 sandboxed=true）插件在隔离 iframe 中执行；它的入口源码不会在主页面 import。
  if (plugin.sandboxed === true) {
    const bridge: SandboxHostBridge = {
      playTracks: (tracks, index) => { actionHandlers.playTracks?.(tracks as unknown as PluginTrackInput[], index); },
      openLogin: (source) => { actionHandlers.openLogin?.(source); },
      openSettings: (key) => { actionHandlers.openSettings?.(key); },
      openQuick: (tab) => { actionHandlers.openQuick?.(tab); },
      focusSearch: (query) => { actionHandlers.focusSearch?.(query); },
      toast: (text, kind) => {
        if (actionHandlers.toast) actionHandlers.toast(text, kind);
        else console.info(`[plugin:${plugin.id}] ${text}`);
      },
      onAuthChange: (listener) => {
        authListeners.add(listener);
        return () => { authListeners.delete(listener); };
      },
      refreshQuick,
      refreshHomeTiles,
    };
    try {
      const handle = await startSandboxedPlugin(plugin, disposers, () => alive, bridge);
      entry.deactivate = () => { handle.dispose(); };
      active.set(plugin.id, entry);
      activationErrors.delete(plugin.id);
      host.log('info', `[plugin] 已激活 ${plugin.id}@${plugin.version}（沙箱）`);
      return;
    } catch (error) {
      alive = false;
      entry.deactivate = undefined;
      for (const dispose of disposers.reverse()) {
        try { dispose(); } catch { /* 清理失败不覆盖原始错误 */ }
      }
      throw error;
    }
  }
  const importableSource = makeImportable(plugin.entrySource);
  let module: Record<string, unknown>;
  if (entryLoaderForTests) {
    module = await entryLoaderForTests(importableSource, plugin.id);
  } else {
    const blobUrl = URL.createObjectURL(new Blob([importableSource], { type: 'text/javascript' }));
    try {
      module = await import(/* @vite-ignore */ blobUrl) as Record<string, unknown>;
    } finally {
      URL.revokeObjectURL(blobUrl);
    }
  }
  const activate = (module.activate ?? (module.default as { activate?: unknown } | undefined)?.activate);
  if (typeof activate !== 'function') {
    throw new Error(`插件 ${plugin.id} 的入口缺少 activate(ctx) 导出`);
  }
  const ctx = buildContext(plugin, disposers, () => alive);
  try {
    const result = await (activate as (context: PluginContext) => unknown)(ctx);
    if (typeof result === 'function') disposers.push(result as Disposer);
    const deactivate = module.deactivate ?? (module.default as { deactivate?: unknown } | undefined)?.deactivate;
    if (typeof deactivate === 'function') entry.deactivate = () => { (deactivate as () => unknown)(); };
    active.set(plugin.id, entry);
    activationErrors.delete(plugin.id);
    host.log('info', `[plugin] 已激活 ${plugin.id}@${plugin.version}`);
  } catch (error) {
    alive = false;
    entry.deactivate = undefined;
    for (const dispose of disposers.reverse()) {
      try { dispose(); } catch { /* 清理失败不覆盖原始错误 */ }
    }
    throw error;
  }
}

function deactivatePlugin(pluginId: string): void {
  const entry = active.get(pluginId);
  if (!entry) return;
  active.delete(pluginId);
  entry.markInactive();
  try { entry.deactivate?.(); } catch (error) { console.warn(`[plugin-activation] ${pluginId} deactivate 失败`, error); }
  for (const dispose of entry.disposers.reverse()) {
    try { dispose(); } catch (error) { console.warn(`[plugin-activation] ${pluginId} 清理失败`, error); }
  }
  unregisterPluginSettings(pluginId);
  unregisterPluginTiles(pluginId);
  unregisterPluginSlots(pluginId);
}

async function syncNow(): Promise<void> {
  const snapshot = getPluginRuntimeState();
  if (!snapshot.loaded) return;
  // 依赖模型：只激活「未停用 + 全部前置插件已装且满足版本 + 依赖闭环」的插件，
  // 并按拓扑顺序（前置先激活）依次 activate；停用或依赖断裂的插件及其依赖者都会被停用。
  const desiredList = activePlugins(snapshot.plugins).filter((plugin) => isActivatable(plugin));
  const byId = new Map(desiredList.map((plugin) => [plugin.id.toLowerCase(), plugin]));
  const depthOf = (plugin: InstalledPlugin, memo: Map<string, number>, visiting: Set<string>): number => {
    const key = plugin.id.toLowerCase();
    const known = memo.get(key);
    if (known !== undefined) return known;
    if (visiting.has(key)) return 0; // 环：由 dependenciesReady 拦截，这里不递归爆栈
    visiting.add(key);
    let depth = 0;
    for (const depId of Object.keys(plugin.dependencies ?? {})) {
      const dep = byId.get(depId.toLowerCase());
      if (dep) depth = Math.max(depth, depthOf(dep, memo, visiting));
    }
    visiting.delete(key);
    memo.set(key, depth + 1);
    return depth + 1;
  };
  const depthMemo = new Map<string, number>();
  const desired = new Map<string, { plugin: InstalledPlugin; stamp: string }>();
  const ordered = [...desiredList]
    .map((plugin) => ({ plugin, depth: depthOf(plugin, depthMemo, new Set()) }))
    .sort((a, b) => a.depth - b.depth || a.plugin.id.localeCompare(b.plugin.id));
  for (const { plugin } of ordered) desired.set(plugin.id, { plugin, stamp: stampOf(plugin) });
  for (const [id, entry] of [...active]) {
    const next = desired.get(id);
    if (!next || next.stamp !== entry.stamp) deactivatePlugin(id);
  }
  for (const { plugin } of ordered) {
    const id = plugin.id;
    const stamp = stampOf(plugin);
    if (active.has(id)) continue;
    // 前置插件必须已经真正激活成功，否则不启动依赖者（例如前置的 activate 抛错）。
    const missingDependency = Object.keys(plugin.dependencies ?? {}).find((depId) => {
      const dep = byId.get(depId.toLowerCase());
      return !dep || !active.has(dep.id);
    });
    if (missingDependency) {
      const message = dependencyProblem(plugin, snapshot.plugins) || `前置插件「${missingDependency}」未能激活，无法启用「${id}」。`;
      activationErrors.set(id, message);
      host.log('warn', `[plugin] 跳过激活 ${id}: ${message}`);
      continue;
    }
    try {
      await activatePlugin(plugin, stamp);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      activationErrors.set(id, message);
      console.error(`[plugin-activation] 无法激活 ${id}`, error);
      host.log('warn', `[plugin] 激活失败 ${id}: ${message}`);
    }
  }
}

function scheduleSync(): void {
  queue = queue.then(syncNow).catch((error) => {
    console.error('[plugin-activation] 插件同步失败', error);
  });
}

/** 在 app.mount 之后调用一次；之后随 pluginRuntime 快照自动激活 / 停用插件。 */
export function initializePluginActivations(): void {
  if (initialized) return;
  initialized = true;
  if (!initializedAccountListener) {
    initializedAccountListener = true;
    onAccountChange(() => emitAuthChange());
  }
  subscribePluginRuntime(() => scheduleSync());
  if (pluginRuntimeAvailable()) refreshPlugins();
  else scheduleSync();
}

/** 测试与诊断：等待当前这一轮插件同步结束。 */
export function whenPluginActivationsReady(): Promise<void> {
  return queue;
}

export function isPluginActivated(pluginId: string): boolean {
  return active.has(pluginId);
}

export function listActivatedPlugins(): string[] {
  return [...active.keys()];
}

export function pluginActivationErrors(): Record<string, string> {
  return Object.fromEntries(activationErrors);
}

export function hostAvailableForPlugins(): boolean {
  return hostAvailable();
}
