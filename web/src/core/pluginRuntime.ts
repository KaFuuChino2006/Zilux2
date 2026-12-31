/**
 * 插件宿主的唯一前端端口。
 *
 * 目录、运行时代码、导入与卸载都走同一条 pluginRuntime 消息与同一份快照；
 * 各功能只订阅自己需要的贡献点，不再直接监听宿主消息或自行拼请求。
 */
import { host, hostAvailable, postMessage } from './bridge';
import { isPluginActive } from './pluginDependencies';

export interface InstalledPlugin {
  id: string;
  name: string;
  version: string;
  author: string;
  description: string;
  runtime: string;
  apiVersion: number;
  manifestVersion: number | null;
  permissions: string[];
  contributions: string[];
  tags: string[];
  updatedAt: string;
  /** 宿主持久化的启停状态（默认启用）；停用后其上所有贡献点不再生效。 */
  enabled: boolean;
  /** 清单声明的插件依赖：插件 id → 版本约束。 */
  dependencies: Record<string, string>;
  /** 平台插件在清单里声明能力时的摘要（非平台插件没有该字段）。 */
  platform?: {
    id: string;
    apis: string[];
    authMethods: string[];
    ops: string[];
  };
  /** 宿主从已校验的安装目录读出的入口模块源码；不含本地私有路径。 */
  entrySource?: string;
  entryError?: string;
  /** 宿主标记：随程序分发的官方包为 false（受信主页面运行时）；用户导入的第三方包为 true（必须隔离运行）。 */
  sandboxed?: boolean;
  /** 宿主签发的通道令牌，只交给主页面；隔离 iframe 内的代码永远拿不到。 */
  bridgeToken?: string;
}

export interface PluginRuntimeState {
  loaded: boolean;
  loading: boolean;
  directory: string;
  plugins: InstalledPlugin[];
  bundles: Pick<InstalledPlugin, 'id' | 'version' | 'name'>[];
  error: string;
  notice: string;
  noticeKind: 'info' | 'success' | 'error';
  importing: boolean;
  removing: string | null;
  toggling: string | null;
}

const state: PluginRuntimeState = {
  loaded: false,
  loading: false,
  directory: '',
  plugins: [],
  bundles: [],
  error: '',
  notice: '',
  noticeKind: 'info',
  importing: false,
  removing: null,
  toggling: null,
};

const listeners = new Set<(snapshot: PluginRuntimeState) => void>();
let bridgeInstalled = false;

function emit(): void {
  for (const listener of listeners) {
    try { listener(state); } catch (error) { console.warn('[plugin-runtime] listener failed', error); }
  }
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string' && item.length > 0) : [];
}

function readPlugin(raw: unknown): InstalledPlugin | null {
  if (!raw || typeof raw !== 'object') return null;
  const item = raw as Record<string, unknown>;
  const id = text(item.id);
  const version = text(item.version);
  if (!id || !version) return null;
  const plugin: InstalledPlugin = {
    id,
    name: text(item.name) || id,
    version,
    author: text(item.author),
    description: text(item.description),
    runtime: text(item.runtime),
    apiVersion: typeof item.apiVersion === 'number' && Number.isFinite(item.apiVersion) ? item.apiVersion : 0,
    manifestVersion: typeof item.manifestVersion === 'number' && Number.isFinite(item.manifestVersion) ? item.manifestVersion : null,
    permissions: strings(item.permissions),
    contributions: strings(item.contributions),
    tags: strings(item.tags),
    updatedAt: text(item.updatedAt),
    enabled: item.enabled !== false,
    dependencies: {},
  };
  if (item.dependencies && typeof item.dependencies === 'object' && !Array.isArray(item.dependencies)) {
    for (const [depId, constraint] of Object.entries(item.dependencies as Record<string, unknown>)) {
      if (typeof constraint === 'string') plugin.dependencies[depId] = constraint;
    }
  }
  if (item.platform && typeof item.platform === 'object') {
    const platform = item.platform as Record<string, unknown>;
    const platformId = text(platform.id);
    if (platformId) {
      plugin.platform = {
        id: platformId,
        apis: strings(platform.apis),
        authMethods: strings(platform.authMethods),
        ops: strings(platform.ops),
      };
    }
  }
  const entrySource = text(item.entrySource);
  if (entrySource) plugin.entrySource = entrySource;
  const entryError = text(item.entryError);
  if (entryError) plugin.entryError = entryError;
  if (typeof item.sandboxed === 'boolean') plugin.sandboxed = item.sandboxed;
  const bridgeToken = text(item.bridgeToken);
  if (bridgeToken) plugin.bridgeToken = bridgeToken;
  return plugin;
}

function handleMessage(message: Record<string, unknown>): void {
  if (message.type !== 'pluginRuntime') return;
  if (message.event === 'bundles') {
    state.bundles = Array.isArray(message.bundles)
      ? message.bundles.map(readPlugin).filter((item): item is InstalledPlugin => item !== null) : [];
    emit();
    return;
  }
  if (message.event === 'snapshot') {
    state.directory = text(message.directory);
    state.plugins = Array.isArray(message.plugins)
      ? message.plugins.map(readPlugin).filter((item): item is InstalledPlugin => item !== null)
      : [];
    state.error = text(message.error);
    const notice = text(message.notice);
    if (notice) {
      state.notice = notice;
      state.noticeKind = message.noticeKind === 'error' ? 'error' : message.noticeKind === 'info' ? 'info' : 'success';
    }
    state.loaded = true;
    state.loading = false;
    state.importing = false;
    state.removing = null;
    state.toggling = null;
    emit();
    return;
  }
  if (message.event === 'result') {
    const action = text(message.action);
    const ok = message.ok === true;
    const cancelled = message.cancelled === true;
    const detail = text(message.message);
    if (action === 'remove') state.removing = null;
    if (action === 'setEnabled') state.toggling = null;
    if (action === 'import' || action === 'restoreBundle') {
      state.importing = false;
      if (!ok && !cancelled) {
        state.notice = detail || '导入插件包失败。';
        state.noticeKind = 'error';
      }
    } else if (!ok) {
      state.notice = detail || '操作没有完成。';
      state.noticeKind = 'error';
    }
    emit();
  }
}

function send(action: string, extra: Record<string, unknown> = {}): boolean {
  if (!hostAvailable()) {
    state.error = '当前页面没有连接到 Zilux2 桌面宿主，无法读取插件目录。';
    state.loading = false;
    state.importing = false;
    emit();
    return false;
  }
  if (!bridgeInstalled) {
    bridgeInstalled = true;
    host.onMessage(handleMessage);
  }
  return postMessage({ v: 1, type: 'pluginRuntime', action, ...extra });
}

export function pluginRuntimeAvailable(): boolean {
  return hostAvailable();
}

/**
 * 浏览器舞台（OBS 浏览器源 / 手机遥控 /r/live/）没有 WebView2 宿主桥：
 * 由同源只读端点提供与主界面同构的插件快照，喂进同一份状态与订阅者。
 */
export function ingestPluginRuntimeMessage(message: unknown): boolean {
  if (!message || typeof message !== 'object') return false;
  const record = message as Record<string, unknown>;
  if (record.type !== 'pluginRuntime' || record.event !== 'snapshot' || !Array.isArray(record.plugins)) return false;
  handleMessage(record);
  return true;
}

export function getPluginRuntimeState(): Readonly<PluginRuntimeState> {
  return state;
}

export function subscribePluginRuntime(listener: (snapshot: PluginRuntimeState) => void): () => void {
  if (!bridgeInstalled && hostAvailable()) {
    bridgeInstalled = true;
    host.onMessage(handleMessage);
  }
  listeners.add(listener);
  if (state.loaded) listener(state);
  return () => listeners.delete(listener);
}

export function refreshPlugins(): void {
  state.loading = true;
  state.notice = '';
  emit();
  send('list');
}

export function importPluginPackage(): void {
  if (state.importing) return;
  state.importing = true;
  state.notice = '';
  emit();
  if (!send('import')) {
    state.importing = false;
    emit();
  }
}

export function openPluginDirectory(): void {
  state.notice = '';
  send('openDirectory');
}

export function listBundledPlugins(): void {
  send('listBundles');
}

export function restoreBundledPlugin(id: string, version: string): void {
  if (state.importing) return;
  state.importing = true;
  state.notice = '';
  if (!send('restoreBundle', { id, version })) state.importing = false;
  emit();
}

export function revealPlugin(plugin: Pick<InstalledPlugin, 'id' | 'version'>): void {
  state.notice = '';
  send('reveal', { id: plugin.id, version: plugin.version });
}

export function uninstallPlugin(plugin: Pick<InstalledPlugin, 'id' | 'version'>): void {
  if (state.removing) return;
  state.removing = `${plugin.id}@${plugin.version}`;
  state.notice = '';
  emit();
  if (!send('remove', { id: plugin.id, version: plugin.version })) {
    state.removing = null;
    emit();
  }
}

/** 启用/停用已安装插件。启停由宿主持久化并按依赖规则强制；停用会级联停用依赖者。 */
export function setPluginEnabled(plugin: Pick<InstalledPlugin, 'id' | 'version'>, enabled: boolean): boolean {
  if (state.toggling) return false;
  state.toggling = `${plugin.id}@${plugin.version}`;
  state.notice = '';
  emit();
  if (!send('setEnabled', { id: plugin.id, enabled })) {
    state.toggling = null;
    emit();
    return false;
  }
  return true;
}

export function clearPluginNotice(): void {
  state.notice = '';
  emit();
}

/**
 * 贡献点配套权限（与宿主 PluginContributions.PermissionRules、scripts/validate-plugin.mjs 同一张表）。
 * 宿主在导入、快照与原生激活查询时已强制校验；前端再校验一次，避免异常快照让缺少权限的贡献点被专用运行时采用。
 */
const CONTRIBUTION_PERMISSION_RULES: Array<{ prefix: string; permission: string; exact: boolean }> = [
  { prefix: 'desktop.capsule', permission: 'desktop.capsule', exact: true },
  { prefix: 'wallpaper.desktop', permission: 'desktop.wallpaper', exact: true },
  { prefix: 'feature.airplay', permission: 'feature.airplay', exact: true },
  { prefix: 'feature.remote', permission: 'feature.remote', exact: true },
  { prefix: 'feature.wallpaper', permission: 'feature.wallpaper', exact: true },
  { prefix: 'ui.rail.', permission: 'ui.rail', exact: false },
  { prefix: 'ui.quick.', permission: 'ui.quick', exact: false },
  { prefix: 'home.tile.', permission: 'home.tile', exact: false },
  { prefix: 'platform.login.', permission: 'platform.login', exact: false },
  { prefix: 'platform.api.', permission: 'platform.api', exact: false },
  { prefix: 'lyric.effect.', permission: 'lyric.effect', exact: false },
];

/** 按贡献点推导必须声明的权限；未列入表内的自定义贡献点返回 null（不额外限制）。 */
export function contributionRequiredPermission(contribution: string): string | null {
  const name = contribution.trim().toLowerCase();
  for (const rule of CONTRIBUTION_PERMISSION_RULES) {
    if (rule.exact ? name === rule.prefix : name.startsWith(rule.prefix) && name.length > rule.prefix.length) {
      return rule.permission;
    }
  }
  return null;
}

/** 插件是否声明了某贡献点且同时声明了它要求的权限。 */
export function pluginAllowsContribution(plugin: Pick<InstalledPlugin, 'permissions' | 'contributions'>, contribution: string): boolean {
  if (!plugin.contributions.some((item) => item.toLowerCase() === contribution.toLowerCase())) return false;
  const required = contributionRequiredPermission(contribution);
  return required === null || plugin.permissions.some((item) => item.toLowerCase() === required);
}

export function hasPluginContribution(contribution: string, snapshot = state): boolean {
  return snapshot.plugins.some((plugin) => isPluginActive(plugin, snapshot.plugins) && pluginAllowsContribution(plugin, contribution));
}

export function lyricEffectContributions(snapshot = state): Map<string, InstalledPlugin> {
  const effects = new Map<string, InstalledPlugin>();
  for (const plugin of snapshot.plugins) {
    if (!isPluginActive(plugin, snapshot.plugins)) continue;
    for (const contribution of plugin.contributions) {
      if (!contribution.startsWith('lyric.effect.') || !pluginAllowsContribution(plugin, contribution)) continue;
      effects.set(contribution.slice('lyric.effect.'.length), plugin);
    }
  }
  return effects;
}
