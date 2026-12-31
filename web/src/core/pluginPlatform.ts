/**
 * 平台插件注册表 + 统一调用端口。
 *
 * 第三方平台（网易云 / QQ 音乐 / 酷狗 / 汽水…）由「平台插件」承载：登录流程、账号态、
 * 以及平台数据 API 的声明都放在同一个插件包里（contribution: platform.login.<id>）。
 * 首页的收藏 / 推荐 / 歌单等「内容插件」不直接接触 Cookie 或第三方域名，
 * 只调用 ctx.platform.call(platform, api, op, params) → 宿主 PluginPlatformBroker 校验后
 * 以本机回环令牌访问 /api/account、/api/library/*、/api/discover/* 并返回 JSON。
 *
 * 凭据（Cookie / token）只在宿主进程内使用，永不下发到内容插件。
 */
import { host, hostAvailable, postMessage } from './bridge';
import { getPluginRuntimeState, subscribePluginRuntime } from './pluginRuntime';

export interface PlatformOpInfo {
  op: string;
  label?: string;
  description?: string;
}

export interface PlatformAuthInfo {
  methods?: Array<'qr' | 'cookie' | 'web' | 'quick' | string>;
  supportsQr?: boolean;
}

/** 平台登录面板拿到的账号快照（来自内核账号仓，只读）。 */
export interface PlatformLoginAccount {
  loggedIn: boolean;
  nickname?: string;
  avatarDataUrl?: string;
  vip?: boolean | null;
  userId?: string;
  expired?: boolean;
  reason?: string;
}

/**
 * 平台登录面板的宿主端口：内核登录浮层只提供外壳（平台列表 + 面板容器）与这些端口能力，
 * 面板的 DOM、二维码、轮询与按钮全部由平台插件自己实现（模块自管）。
 */
export interface PlatformLoginHost {
  source: string;
  pluginId: string;
  name: string;
  shortName: string;
  /** 当前账号状态。 */
  account(): PlatformLoginAccount;
  /** 登录/退出后让内核重新拉取账号快照，并刷新依赖账号的界面。 */
  refreshAccounts(): Promise<void>;
  /** 订阅账号态变化；返回取消订阅函数。 */
  onAccountChanged(listener: () => void): () => void;
  /** 把二维码内容画到宿主给的 canvas 上（统一尺寸与配色）。 */
  drawQr(canvas: HTMLCanvasElement, content: string): Promise<void>;
  toast(text: string, kind?: 'info' | 'success' | 'warn' | 'error'): void;
  /** 关闭登录浮层。 */
  close(): void;
}

export interface PlatformLoginHandle {
  root: HTMLElement;
  dispose?: () => void;
}

/** 平台登录面板工厂：返回整个面板的根节点与释放函数。 */
export type PlatformLoginPanel = (host: PlatformLoginHost) => PlatformLoginHandle | null | undefined;

export interface PlatformDefinition {
  /** 平台唯一 id，如 netease / qq / kugou / soda。 */
  id: string;
  /** 展示名，如 网易云音乐。 */
  name: string;
  shortName?: string;
  description?: string;
  /** 声明支持的 API 命名空间，如 ['auth', 'library', 'discover']。 */
  apis?: string[];
  /** 声明支持的操作；宿主会按同一份白名单校验。 */
  ops?: Record<string, PlatformOpInfo | string>;
  auth?: PlatformAuthInfo;
  /** 平台登录面板（模块自管）：有它的平台才会出现在登录浮层的平台列表里。 */
  login?: PlatformLoginPanel;
}

export interface RegisteredPlatform {
  platform: PlatformDefinition;
  pluginId: string;
  pluginName: string;
  pluginVersion: string;
}

export class PlatformError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'PlatformError';
    this.code = code;
  }
}

const platforms = new Map<string, RegisteredPlatform>();
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of [...listeners]) {
    try { listener(); } catch (error) { console.warn('[plugin-platform] listener failed', error); }
  }
}

export function onPlatformsChanged(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function registerPlatform(pluginId: string, pluginName: string, pluginVersion: string, definition: PlatformDefinition): () => void {
  if (!definition || typeof definition.id !== 'string' || !definition.id || typeof definition.name !== 'string' || !definition.name) {
    return () => undefined;
  }
  const record: RegisteredPlatform = {
    platform: { ...definition },
    pluginId,
    pluginName: pluginName || pluginId,
    pluginVersion,
  };
  platforms.set(definition.id, record);
  emit();
  return () => {
    if (platforms.get(definition.id) === record) {
      platforms.delete(definition.id);
      emit();
    }
  };
}

export function listPlatforms(): RegisteredPlatform[] {
  return [...platforms.values()];
}

export function getPlatform(id: string): RegisteredPlatform | undefined {
  return platforms.get(id);
}

export interface PlatformLoginProvider {
  source: string;
  pluginId: string;
  pluginName: string;
  panel: PlatformLoginPanel;
}

/**
 * 已启用平台插件提供的登录面板（按 provide() 登记顺序）。
 * 内核登录浮层据此列平台并挂载对应的插件面板；插件停用/卸载后 provide() 被撤销，面板随之消失。
 */
export function platformLoginProviders(): PlatformLoginProvider[] {
  const result: PlatformLoginProvider[] = [];
  for (const item of platforms.values()) {
    if (typeof item.platform.login !== 'function') continue;
    result.push({ source: item.platform.id, pluginId: item.pluginId, pluginName: item.pluginName, panel: item.platform.login });
  }
  return result;
}

/** 平台插件是否已启用（以 contribution platform.login.<id> 为准，与宿主校验一致）。 */
export function isPlatformEnabled(id: string): boolean {
  return getPluginRuntimeState().plugins.some((plugin) => plugin.contributions.includes(`platform.login.${id}`));
}

export function platformDisplayName(id: string): string {
  return platforms.get(id)?.platform.name || ({ netease: '网易云音乐', qq: 'QQ 音乐', kugou: '酷狗音乐', soda: '汽水音乐' } as Record<string, string>)[id] || id;
}

/* ------------------------------------------------------------------ */
/* 调用                                                                 */
/* ------------------------------------------------------------------ */

export interface PlatformCallOptions {
  timeoutMs?: number;
}

const pending = new Map<string, { resolve: (value: unknown) => void; reject: (error: Error) => void; timer: number }>();
let bridgeInstalled = false;
let requestSeq = 0;

function handleHostMessage(message: Record<string, unknown>): void {
  if (message.type !== 'pluginPlatform' || message.event !== 'result') return;
  const requestId = typeof message.requestId === 'string' ? message.requestId : '';
  const entry = pending.get(requestId);
  if (!entry) return;
  pending.delete(requestId);
  window.clearTimeout(entry.timer);
  if (message.ok === true) {
    entry.resolve(message.data);
    return;
  }
  const error = (message.error && typeof message.error === 'object' ? message.error : {}) as { code?: unknown; message?: unknown };
  entry.reject(new PlatformError(typeof error.code === 'string' ? error.code : 'platform-error', typeof error.message === 'string' ? error.message : '平台接口调用失败'));
}

function installBridge(): void {
  if (bridgeInstalled) return;
  bridgeInstalled = true;
  host.onMessage(handleHostMessage);
}

/** 前端内置平台（如本地曲库）或测试用的处理器。 */
export type FrontendPlatformHandler = (api: string, op: string, params: Record<string, unknown>, context: { pluginId: string }) => unknown | Promise<unknown>;
const frontendHandlers = new Map<string, FrontendPlatformHandler>();

export function registerFrontendPlatformHandler(platform: string, handler: FrontendPlatformHandler): () => void {
  frontendHandlers.set(platform, handler);
  emit();
  return () => {
    if (frontendHandlers.get(platform) === handler) frontendHandlers.delete(platform);
  };
}

/** 是否注册了前端内置处理器（如 local 本地曲库），这类平台不依赖宿主上的平台插件。 */
export function hasFrontendPlatform(platform: string): boolean {
  return frontendHandlers.has(platform);
}

/** 宿主是否提供该平台（用于 UI 状态判断，不等于已登录）。 */
export function platformCallable(platform: string): boolean {
  if (frontendHandlers.has(platform)) return true;
  if (!hostAvailable()) return false;
  return isPlatformEnabled(platform) || platforms.has(platform);
}

export async function callPlatform<T = unknown>(
  pluginId: string,
  platform: string,
  api: string,
  op: string,
  params: Record<string, unknown> = {},
  options: PlatformCallOptions = {},
): Promise<T> {
  if (!platform || !api || !op) throw new PlatformError('bad-request', '平台调用缺少 platform / api / op');
  const frontend = frontendHandlers.get(platform);
  if (frontend) {
    try {
      return (await frontend(api, op, params ?? {}, { pluginId })) as T;
    } catch (error) {
      if (error instanceof PlatformError) throw error;
      throw new PlatformError('platform-error', error instanceof Error ? error.message : String(error));
    }
  }
  if (!hostAvailable()) throw new PlatformError('host-unavailable', '当前页面没有连接到 Zilux2 桌面宿主，无法访问平台服务。');
  installBridge();
  const requestId = `pp-${Date.now().toString(36)}-${(requestSeq += 1).toString(36)}`;
  const timeoutMs = options.timeoutMs ?? 30000;
  const bridgeToken = getPluginRuntimeState().plugins.find((item) => item.id === pluginId)?.bridgeToken ?? '';
  return new Promise<T>((resolve, reject) => {
    const timer = window.setTimeout(() => {
      pending.delete(requestId);
      reject(new PlatformError('timeout', '平台接口请求超时'));
    }, timeoutMs);
    pending.set(requestId, {
      resolve: (value) => resolve(value as T),
      reject,
      timer,
    });
    const sent = postMessage({
      v: 1,
      type: 'pluginPlatform',
      action: 'call',
      requestId,
      pluginId,
      bridgeToken,
      platform,
      api,
      op,
      params: params ?? {},
    });
    if (!sent) {
      pending.delete(requestId);
      window.clearTimeout(timer);
      reject(new PlatformError('host-unavailable', '当前页面无法向宿主发送平台调用请求。'));
    }
  });
}

/** 兼容订阅：插件上下线变化时通知（用于首页磁贴/登录入口占位态刷新）。 */
export function subscribePlatformAvailability(listener: () => void): () => void {
  const offRegistry = onPlatformsChanged(listener);
  const offRuntime = subscribePluginRuntime(() => listener());
  return () => {
    offRegistry();
    offRuntime();
  };
}
