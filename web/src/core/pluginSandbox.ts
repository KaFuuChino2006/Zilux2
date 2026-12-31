/**
 * 第三方插件沙箱（父页面侧）。
 *
 * 用户导入的第三方插件（宿主快照 sandboxed=true）不再在主页面 Blob import，而是放进
 * <iframe sandbox="allow-scripts">（不透明来源、无 allow-same-origin、无 allow-popups/forms）。
 * iframe 里的代码无法访问宿主 DOM、localStorage、Cookie 或 window.chrome.webview；它只能：
 *   1) 通过带 instanceId 的 postMessage 调用本文件的 RPC 分发器，分发器按插件清单权限逐项鉴权；
 *   2) 发送声明式界面树，由 sandboxTree.renderSandboxTree 以白名单标签/属性渲染；
 *   3) 调平台 API 时由父页面用该插件自己的 id 和宿主签发的 bridgeToken 发请求（令牌永不进 iframe）。
 *
 * 随程序分发的官方插件（宿主 bundled → sandboxed=false）继续走主页面受信任运行时。
 */
import QRCode from 'qrcode';
import '../styles/sandbox-ui.css';
import { sandboxBootstrap } from './sandboxBootstrap';
import { renderSandboxTree } from './sandboxTree';
import {
  PlatformError, callPlatform, hasFrontendPlatform, listPlatforms, onPlatformsChanged, platformDisplayName,
  registerPlatform, subscribePlatformAvailability,
  type PlatformCallOptions, type PlatformDefinition,
} from './pluginPlatform';
import type { InstalledPlugin } from './pluginRuntime';
import {
  getPluginSetting, onPluginSettingChanged, registerPluginPage, registerPluginToggle, setPluginSetting,
  type PluginFieldSpec, type PluginFieldValue, type PluginPageSpec, type PluginToggleSpec,
} from '../ui/pluginSettingsRegistry';
import {
  normalizeHomeTileThemes, registerHomeTile,
  type HomeTileDefinition, type TileRenderContext, type TileSpan,
} from '../ui/tileRegistry';
import { readPluginState, removePluginState, writePluginState } from './pluginStateStore';
import {
  registerPluginQuickTab, registerPluginRail,
  type PluginQuickTabHandle, type PluginQuickTabHost, type PluginQuickTabSpec,
  type PluginRailHandle, type PluginRailHost, type PluginRailSpec,
} from './pluginSlots';
import { hostPortPermission, invokeHostPort, onHostPort } from './hostPort';

export type SandboxToastKind = 'info' | 'success' | 'warn' | 'error';

/** 父页面提供给沙箱插件的宿主侧能力（由 pluginActivation 注入，内部已有权限与存活校验）。 */
export interface SandboxHostBridge {
  playTracks(tracks: Array<Record<string, unknown>>, index: number): void;
  openLogin(source?: string): void;
  openSettings(key?: string): void;
  openQuick(tab?: string): void;
  focusSearch(query?: string): void;
  toast(text: string, kind?: SandboxToastKind): void;
  onAuthChange(listener: () => void): () => void;
  refreshQuick(): void;
  refreshHomeTiles(): void;
}

export interface SandboxedPluginHandle {
  dispose(): void;
}

interface SandboxBootstrapConfig {
  instanceId: string;
  plugin: {
    id: string;
    name: string;
    version: string;
    author: string;
    description: string;
    contributions: string[];
    permissions: string[];
  };
  entrySourceBase64: string;
  entryError: string;
}

/** 与 pluginActivation.PluginPermissionError 相同的对外文案，避免循环依赖。 */
export class SandboxPermissionError extends Error {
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

type Reply = Record<string, unknown>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function pluginValue(value: unknown, field: string): PluginFieldValue {
  if (typeof value === 'boolean' || typeof value === 'string') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  throw new Error(`${field} 必须是 boolean、string 或有限 number`);
}

function toastKind(value: unknown): SandboxToastKind {
  return value === 'success' || value === 'warn' || value === 'error' ? value : 'info';
}

function requireKey(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value || value.length > 200) throw new Error(`${field} 必须是 1–200 字符的字符串`);
  return value;
}

/** 只接受能 JSON 序列化的纯数据，并限制单次体积，避免函数/循环对象进入宿主流程。 */
function cloneData<T>(value: T, field: string, maxBytes = 262144): T {
  let text: string | undefined;
  try {
    text = JSON.stringify(value);
  } catch {
    throw new Error(`${field} 必须是可 JSON 序列化的纯数据`);
  }
  if (text === undefined) throw new Error(`${field} 不能是 undefined/函数`);
  if (text.length > maxBytes) throw new Error(`${field} 体积超过上限（${maxBytes} 字节）`);
  return JSON.parse(text) as T;
}

function serializeError(error: unknown): { message: string; code?: string } {
  if (error && typeof error === 'object') {
    const source = error as { message?: unknown; code?: unknown };
    const message = typeof source.message === 'string' && source.message ? source.message : '沙箱插件调用失败';
    const code = typeof source.code === 'string' && source.code ? source.code : undefined;
    return code ? { message, code } : { message };
  }
  return { message: String(error) };
}

function encodeBase64Utf8(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  const chunk = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunk) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunk));
  }
  return btoa(binary);
}

function inlineJsonForScript(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

function randomInstanceId(): string {
  const bytes = new Uint8Array(16);
  try { crypto.getRandomValues(bytes); } catch {
    for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  }
  return `zx-${Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')}`;
}

function clampSpan(raw: unknown): TileSpan | undefined {
  if (!isRecord(raw)) return undefined;
  const w = finiteNumber(raw.w);
  const h = finiteNumber(raw.h);
  if (w === undefined || h === undefined) return undefined;
  return { w: Math.max(1, Math.min(12, Math.round(w))), h: Math.max(1, Math.min(32, Math.round(h))) };
}

export class SandboxedPluginSession {
  private readonly iframe: HTMLIFrameElement;
  private readonly instanceId: string;
  private disposed = false;
  private activationStarted = false;
  private startResolve: ((handle: SandboxedPluginHandle) => void) | null = null;
  private startReject: ((error: Error) => void) | null = null;
  private requestSeq = 0;
  private targetSeq = 0;
  private regSeq = 0;
  private readonly requests = new Map<number, { resolve: (value: Reply) => void; reject: (reason: unknown) => void }>();
  private readonly registrations = new Map<number, () => void>();
  private readonly targets = new Map<string, HTMLElement>();
  private readonly tileCtxs = new Map<string, TileRenderContext>();
  private readonly handle: SandboxedPluginHandle = { dispose: () => this.dispose() };
  private settingsSubscribed = false;
  private platformChangedSubscribed = false;
  private availabilitySubscribed = false;
  private authSubscribed = false;
  private readonly slotHosts = new Map<string, Partial<PluginRailHost> & Partial<PluginQuickTabHost>>();
  private readonly hostPortSubscriptions = new Map<string, () => void>();

  constructor(
    private readonly plugin: InstalledPlugin,
    private readonly disposers: Array<() => void>,
    private readonly isActive: () => boolean,
    private readonly bridge: SandboxHostBridge,
  ) {
    this.instanceId = randomInstanceId();
    this.iframe = document.createElement('iframe');
    this.iframe.className = 'zp-sandbox-frame';
    this.iframe.setAttribute('sandbox', 'allow-scripts');
    this.iframe.setAttribute('aria-hidden', 'true');
    this.iframe.setAttribute('tabindex', '-1');
    this.iframe.title = `插件沙箱：${plugin.name || plugin.id}`;
    const config: SandboxBootstrapConfig = {
      instanceId: this.instanceId,
      plugin: {
        id: plugin.id,
        name: plugin.name || plugin.id,
        version: plugin.version,
        author: plugin.author || '',
        description: plugin.description || '',
        contributions: [...plugin.contributions],
        permissions: [...plugin.permissions],
      },
      entrySourceBase64: encodeBase64Utf8(plugin.entrySource || ''),
      entryError: plugin.entryError || '',
    };
    const script = `(${sandboxBootstrap.toString()})(${inlineJsonForScript(config)});`;
    this.iframe.srcdoc = `<!DOCTYPE html><html><head><meta charset="utf-8"></head><body style="margin:0;background:transparent"><script>${script}</script></body></html>`;
  }

  get sandboxElement(): HTMLIFrameElement {
    return this.iframe;
  }

  start(): Promise<SandboxedPluginHandle> {
    return new Promise<SandboxedPluginHandle>((resolve, reject) => {
      this.startResolve = resolve;
      this.startReject = reject;
      try {
        window.addEventListener('message', this.onWindowMessage);
        (document.body || document.documentElement).appendChild(this.iframe);
      } catch (error) {
        this.fail(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  private get pluginName(): string {
    return this.plugin.name || this.plugin.id;
  }

  private toPlugin(message: Record<string, unknown>): void {
    if (this.disposed) return;
    const target = this.iframe.contentWindow;
    if (!target) return;
    try {
      target.postMessage({ __ziluxSandbox: 'to-plugin', instanceId: this.instanceId, ...message }, '*');
    } catch (error) {
      console.warn(`[plugin-sandbox] 向 ${this.plugin.id} 发送消息失败`, error);
    }
  }

  private notify(channel: string, extra: Record<string, unknown> = {}): void {
    this.toPlugin({ kind: 'notify', channel, ...extra });
  }

  private request(op: string, params: Record<string, unknown>): Promise<Reply> {
    return new Promise<Reply>((resolve, reject) => {
      if (this.disposed || !this.isActive()) { reject(new Error('插件已停用')); return; }
      const id = ++this.requestSeq;
      this.requests.set(id, { resolve, reject });
      const target = this.iframe.contentWindow;
      if (!target) { this.requests.delete(id); reject(new Error('插件沙箱尚未挂载')); return; }
      try {
        target.postMessage({ __ziluxSandbox: 'to-plugin', instanceId: this.instanceId, kind: 'request', id, op, params }, '*');
      } catch (error) {
        this.requests.delete(id);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  private fail(error: Error): void {
    if (this.startReject) {
      const reject = this.startReject;
      this.startResolve = null;
      this.startReject = null;
      reject(error);
    }
    this.dispose();
  }

  private async handleReady(): Promise<void> {
    if (this.activationStarted || this.disposed) return;
    this.activationStarted = true;
    try {
      await this.request('activate', {});
      if (this.disposed) return;
      const resolve = this.startResolve;
      this.startResolve = null;
      this.startReject = null;
      resolve?.(this.handle);
    } catch (error) {
      this.fail(error instanceof Error ? error : new Error(String(error)));
    }
  }

  /** 由 pluginActivation 的 deactivate 调用；同步清理界面/监听，iframe 稍后移除以便收到 deactivate。 */
  dispose(): void {
    if (this.disposed) return;
    const target = this.iframe.contentWindow;
    try {
      target?.postMessage({ __ziluxSandbox: 'to-plugin', instanceId: this.instanceId, kind: 'deactivate' }, '*');
    } catch { /* ignore */ }
    this.disposed = true;
    if (this.startReject) {
      const reject = this.startReject;
      this.startResolve = null;
      this.startReject = null;
      reject(new Error('插件已停用'));
    }
    window.removeEventListener('message', this.onWindowMessage);
    for (const pending of this.requests.values()) {
      try { pending.reject(new Error('插件已停用')); } catch { /* ignore */ }
    }
    this.requests.clear();
    this.targets.clear();
    this.tileCtxs.clear();
    this.registrations.clear();
    this.slotHosts.clear();
    this.hostPortSubscriptions.clear();
    window.setTimeout(() => {
      try { this.iframe.remove(); } catch { /* ignore */ }
    }, 60);
  }

  private showTargetError(container: HTMLElement, error: unknown): void {
    if (!container.isConnected) return;
    const box = document.createElement('div');
    box.className = 'zp-error';
    box.textContent = serializeError(error).message;
    container.replaceChildren(box);
  }

  private invokeHandler(handlerId: number, targetId: string | null, payload: unknown): void {
    this.toPlugin({ kind: 'invoke', handlerId, targetId, payload: payload ?? {} });
  }

  /** 立即执行注册回调（把贡献点真正注册进宿主注册表），并记住它返回的注销函数。 */
  private trackRegistration(register: () => () => void): { regId: number } {
    const regId = ++this.regSeq;
    let dispose: () => void = () => undefined;
    try {
      dispose = register();
    } catch (error) {
      throw error instanceof Error ? error : new Error(String(error));
    }
    let done = false;
    const wrapped = (): void => {
      if (done) return;
      done = true;
      this.registrations.delete(regId);
      try { dispose(); } catch (error) { console.warn(`[plugin-sandbox] ${this.plugin.id} 注销注册失败`, error); }
    };
    this.registrations.set(regId, wrapped);
    this.disposers.push(wrapped);
    return { regId };
  }

  private trackSubscription(off: () => void): void {
    this.disposers.push(off);
  }

  private requirePermission(permission: string, action: string): void {
    if (!this.plugin.permissions.includes(permission)) {
      throw new SandboxPermissionError(this.plugin.id, this.pluginName, permission, action);
    }
  }

  private hasContribution(candidates: string[]): boolean {
    if (!this.plugin.contributions.length) return true;
    return candidates.some((candidate) => this.plugin.contributions.includes(candidate));
  }

  private buildToggleSpec(metaRaw: unknown): PluginToggleSpec {
    if (!isRecord(metaRaw)) throw new Error('插件注册的开关配置无效');
    const key = requireKey(metaRaw.key, 'toggle.key');
    const label = optionalString(metaRaw.label);
    if (!label) throw new Error('插件注册的开关缺少 label');
    const spec: PluginToggleSpec = {
      key,
      label,
      hint: optionalString(metaRaw.hint),
      tab: optionalString(metaRaw.tab),
      default: typeof metaRaw.default === 'boolean' ? metaRaw.default : undefined,
      order: finiteNumber(metaRaw.order),
      visible: () => metaRaw.visible !== false,
    };
    const handle = finiteNumber(metaRaw.onChangeHandle);
    if (handle !== undefined) {
      spec.onChange = (value: boolean) => { this.invokeHandler(handle, null, { value }); };
    }
    return spec;
  }

  private buildPageSpec(metaRaw: unknown): PluginPageSpec {
    if (!isRecord(metaRaw)) throw new Error('插件注册的设置页配置无效');
    const key = requireKey(metaRaw.key, 'page.key');
    const title = optionalString(metaRaw.title);
    if (!title) throw new Error('插件注册的设置页缺少 title');
    const pageHint = optionalString(metaRaw.hint);
    const fields: PluginFieldSpec[] = [];
    for (const raw of Array.isArray(metaRaw.fields) ? metaRaw.fields : []) {
      if (!isRecord(raw)) continue;
      const kind = optionalString(raw.kind) || '';
      const label = optionalString(raw.label) || '';
      const hint = optionalString(raw.hint);
      const order = finiteNumber(raw.order);
      const visible = (): boolean => raw.visible !== false;
      const changeHandle = finiteNumber(raw.onChangeHandle);
      const change = (value: PluginFieldValue): void => {
        if (changeHandle !== undefined) this.invokeHandler(changeHandle, null, { value });
      };
      if (kind === 'toggle') {
        fields.push({
          kind: 'toggle', key: requireKey(raw.key, 'toggle 字段 key'), label: label || requireKey(raw.key, 'toggle 字段 label'),
          hint, default: typeof raw.default === 'boolean' ? raw.default : undefined, order, visible,
          onChange: changeHandle !== undefined ? (value: boolean) => change(value) : undefined,
        });
      } else if (kind === 'select') {
        const options = (Array.isArray(raw.options) ? raw.options : [])
          .filter((option): option is Record<string, unknown> => isRecord(option))
          .map((option) => ({ value: String(option.value ?? ''), label: String(option.label ?? option.value ?? ''), hint: optionalString(option.hint) }));
        fields.push({
          kind: 'select', key: requireKey(raw.key, 'select 字段 key'), label, hint,
          default: optionalString(raw.default), options, order, visible,
          onChange: changeHandle !== undefined ? (value: string) => change(value) : undefined,
        });
      } else if (kind === 'text') {
        fields.push({
          kind: 'text', key: requireKey(raw.key, 'text 字段 key'), label, hint,
          default: optionalString(raw.default), placeholder: optionalString(raw.placeholder), order, visible,
          onChange: changeHandle !== undefined ? (value: string) => change(value) : undefined,
        });
      } else if (kind === 'number') {
        fields.push({
          kind: 'number', key: requireKey(raw.key, 'number 字段 key'), label, hint,
          default: finiteNumber(raw.default), min: finiteNumber(raw.min), max: finiteNumber(raw.max),
          step: finiteNumber(raw.step), unit: optionalString(raw.unit), order, visible,
          onChange: changeHandle !== undefined ? (value: number) => change(value) : undefined,
        });
      } else if (kind === 'button') {
        const handle = finiteNumber(raw.onClickHandle);
        if (handle === undefined) continue;
        fields.push({
          kind: 'button', key: requireKey(raw.key, 'button 字段 key'), label, hint,
          buttonLabel: optionalString(raw.buttonLabel), order, visible,
          onClick: () => { this.invokeHandler(handle, null, {}); },
        });
      } else if (kind === 'note') {
        fields.push({
          kind: 'note', key: optionalString(raw.key), label, text: optionalString(raw.text), hint, order, visible,
        });
      } else if (kind === 'custom') {
        const handle = finiteNumber(raw.renderHandle);
        if (handle === undefined) continue;
        fields.push({
          kind: 'custom', key: optionalString(raw.key), label: label || undefined, hint, order, visible,
          render: (host) => {
            const targetId = `field:${this.instanceId}:${++this.targetSeq}`;
            const container = document.createElement('div');
            container.className = 'zp-field';
            this.targets.set(targetId, container);
            void this.request('field.render', {
              handle, targetId, host: { pluginId: host.pluginId, pluginName: host.pluginName },
            }).then((reply) => {
              if (this.disposed || !this.targets.has(targetId)) return;
              renderSandboxTree(container, reply.tree, (handlerId, payload) => {
                this.invokeHandler(handlerId, targetId, payload);
              });
            }).catch((error) => { if (!this.disposed) this.showTargetError(container, error); });
            return {
              element: container,
              dispose: () => {
                this.targets.delete(targetId);
                if (!this.disposed) void this.request('field.dispose', { targetId }).catch(() => undefined);
              },
            };
          },
        });
      }
    }
    const spec: PluginPageSpec = {
      key,
      title,
      label: optionalString(metaRaw.label),
      hint: pageHint,
      order: finiteNumber(metaRaw.order),
      quick: typeof metaRaw.quick === 'boolean' ? metaRaw.quick : undefined,
      full: typeof metaRaw.full === 'boolean' ? metaRaw.full : undefined,
      tab: optionalString(metaRaw.tab),
      section: optionalString(metaRaw.section),
      icon: optionalString(metaRaw.icon),
      visible: () => metaRaw.visible !== false,
      fields,
    };
    const pageChange = finiteNumber(metaRaw.onChangeHandle);
    if (pageChange !== undefined) {
      spec.onChange = (changedKey: string, value: PluginFieldValue) => {
        this.invokeHandler(pageChange, null, { key: changedKey, value });
      };
    }
    return spec;
  }

  private buildTileDefinition(metaRaw: unknown): HomeTileDefinition {
    if (!isRecord(metaRaw)) throw new Error('磁贴定义无效');
    const id = requireKey(metaRaw.id, 'tile.id');
    const title = optionalString(metaRaw.title) || id;
    const definition: HomeTileDefinition = {
      id,
      title,
      subtitle: optionalString(metaRaw.subtitle),
      icon: optionalString(metaRaw.icon),
      defaultSpan: clampSpan(metaRaw.defaultSpan),
      minSpan: clampSpan(metaRaw.minSpan),
      themes: normalizeHomeTileThemes(metaRaw.themes),
      defaultTheme: optionalString(metaRaw.defaultTheme),
      autoLayout: metaRaw.autoLayout === true ? true : undefined,
      refreshable: typeof metaRaw.refreshable === 'boolean' ? metaRaw.refreshable : undefined,
      render: async (tileCtx) => {
        const targetId = `tile:${this.instanceId}:${++this.targetSeq}`;
        const ctxId = `tilectx:${this.instanceId}:${++this.targetSeq}`;
        const container = document.createElement('div');
        container.className = 'zp-tile-view';
        this.targets.set(targetId, container);
        this.tileCtxs.set(ctxId, tileCtx);
        try {
          const reply = await this.request('tile.render', {
            key: `${this.plugin.id}::${id}`,
            ctxId,
            targetId,
            tile: {
              id: tileCtx.tile.id, key: tileCtx.tile.key, pluginId: tileCtx.tile.pluginId,
              pluginName: tileCtx.tile.pluginName, title: tileCtx.tile.title, theme: tileCtx.tile.theme,
            },
            size: { w: tileCtx.size.w, h: tileCtx.size.h },
          });
          if (!this.disposed && this.targets.has(targetId)) {
            renderSandboxTree(container, reply.tree, (handlerId, payload) => {
              this.invokeHandler(handlerId, targetId, payload);
            });
          }
        } catch (error) {
          if (!this.disposed) this.showTargetError(container, error);
        }
        return {
          element: container,
          refresh: async () => {
            if (this.disposed) return;
            try { await this.request('tile.refresh', { ctxId }); } catch (error) {
              console.warn(`[plugin-sandbox] ${this.plugin.id} 磁贴刷新失败`, error);
            }
          },
          onResize: (size: TileSpan) => {
            if (this.disposed) return;
            void this.request('tile.resize', { ctxId, size: { w: size.w, h: size.h } })
              .catch((error) => console.warn(`[plugin-sandbox] ${this.plugin.id} 磁贴尺寸通知失败`, error));
          },
          dispose: () => {
            this.targets.delete(targetId);
            this.tileCtxs.delete(ctxId);
            if (!this.disposed) void this.request('tile.dispose', { ctxId }).catch(() => undefined);
          },
        };
      },
    };
    return definition;
  }

  /** 渲染一个沙箱槽位（导航入口 / 快捷页签）：父页面建容器，iframe 返回声明式界面树。 */
  private openSandboxSlot(
    kind: 'rail' | 'quickTab', renderHandle: number,
    info: { kind: string; key: string; open: boolean; pageName?: string },
    host: PluginRailHost | PluginQuickTabHost | null,
  ): { element: HTMLElement; targetId: string } {
    const targetId = `${kind}:${this.instanceId}:${++this.targetSeq}`;
    const container = document.createElement('div');
    container.className = 'zp-slot-view';
    this.targets.set(targetId, container);
    if (host) this.slotHosts.set(targetId, host);
    const request = kind === 'rail'
      ? this.request('rail.render', { handle: renderHandle, targetId, host: info })
      : this.request('quickTab.render', { handle: renderHandle, targetId, key: info.key });
    void request.then((reply) => {
      if (this.disposed || !this.targets.has(targetId)) return;
      renderSandboxTree(container, reply.tree, (handlerId, payload) => {
        this.invokeHandler(handlerId, targetId, payload);
      });
    }).catch((error) => { if (!this.disposed) this.showTargetError(container, error); });
    return { element: container, targetId };
  }

  private closeSandboxSlot(kind: 'rail' | 'quickTab', targetId: string): void {
    if (!this.targets.has(targetId)) return;
    this.targets.delete(targetId);
    this.slotHosts.delete(targetId);
    if (!this.disposed) {
      void this.request(kind === 'rail' ? 'rail.dispose' : 'quickTab.dispose', { targetId }).catch(() => undefined);
    }
  }

  private sandboxSlotLifecycle(kind: 'rail' | 'quickTab', targetId: string, op: string): void {
    if (this.disposed) return;
    void this.request(`${kind}.${op}`, { targetId }).catch(() => undefined);
  }

  private buildRailSpec(metaRaw: unknown): PluginRailSpec {
    if (!isRecord(metaRaw)) throw new Error('导航入口配置无效');
    const id = requireKey(metaRaw.id, 'rail.id');
    const renderHandle = finiteNumber(metaRaw.renderHandle);
    const clickHandle = finiteNumber(metaRaw.onClickHandle);
    const kindRaw = optionalString(metaRaw.kind);
    const kind: 'popover' | 'page' | 'action' = kindRaw === 'page' || kindRaw === 'action' ? kindRaw : 'popover';
    const spec: PluginRailSpec = {
      id,
      label: optionalString(metaRaw.label) || id,
      icon: optionalString(metaRaw.icon),
      order: finiteNumber(metaRaw.order),
      kind,
      guide: optionalString(metaRaw.guide),
      pageName: optionalString(metaRaw.pageName),
      onClick: clickHandle !== undefined ? () => { this.invokeHandler(clickHandle, null, {}); } : undefined,
    };
    if (renderHandle !== undefined) {
      spec.render = (host: PluginRailHost): PluginRailHandle => {
        const slot = this.openSandboxSlot('rail', renderHandle, { kind: host.kind, key: host.key, open: host.isOpen(), pageName: host.pageName }, host);
        return {
          element: slot.element,
          activate: () => this.sandboxSlotLifecycle('rail', slot.targetId, 'activate'),
          deactivate: () => this.sandboxSlotLifecycle('rail', slot.targetId, 'deactivate'),
          mount: () => { this.sandboxSlotLifecycle('rail', slot.targetId, 'mount'); },
          reveal: () => { this.sandboxSlotLifecycle('rail', slot.targetId, 'reveal'); },
          leave: () => { this.sandboxSlotLifecycle('rail', slot.targetId, 'leave'); },
          refresh: () => { this.sandboxSlotLifecycle('rail', slot.targetId, 'refresh'); },
          dispose: () => this.closeSandboxSlot('rail', slot.targetId),
        };
      };
    }
    return spec;
  }

  private buildQuickTabSpec(metaRaw: unknown): PluginQuickTabSpec {
    if (!isRecord(metaRaw)) throw new Error('快捷页签配置无效');
    const key = requireKey(metaRaw.key, 'quickTab.key');
    const renderHandle = finiteNumber(metaRaw.renderHandle);
    if (renderHandle === undefined) throw new Error('ctx.ui.quickTab() 需要提供 render(host)');
    return {
      key,
      label: optionalString(metaRaw.label) || key,
      order: finiteNumber(metaRaw.order),
      hint: optionalString(metaRaw.hint),
      render: (host: PluginQuickTabHost): PluginQuickTabHandle => {
        const slot = this.openSandboxSlot('quickTab', renderHandle, { kind: 'quick', key, open: true }, host);
        return {
          element: slot.element,
          activate: () => this.sandboxSlotLifecycle('quickTab', slot.targetId, 'activate'),
          deactivate: () => this.sandboxSlotLifecycle('quickTab', slot.targetId, 'deactivate'),
          dispose: () => this.closeSandboxSlot('quickTab', slot.targetId),
        };
      },
    };
  }

  private async dispatch(method: string, p: Record<string, unknown>): Promise<unknown> {
    switch (method) {
      case 'settings.get': {
        this.requirePermission('plugin.settings', 'ctx.settings.get()');
        const key = requireKey(p.key, 'settings.get key');
        const fallback = pluginValue(p.fallback, 'settings.get fallback');
        return getPluginSetting(this.plugin.id, key, fallback);
      }
      case 'settings.set': {
        this.requirePermission('plugin.settings', 'ctx.settings.set()');
        const key = requireKey(p.key, 'settings.set key');
        setPluginSetting(this.plugin.id, key, pluginValue(p.value, 'settings.set value'));
        return true;
      }
      case 'settings.subscribe': {
        this.requirePermission('plugin.settings', 'ctx.settings.onChanged()');
        if (!this.settingsSubscribed) {
          this.settingsSubscribed = true;
          this.trackSubscription(onPluginSettingChanged((pluginId, key, value) => {
            if (pluginId === this.plugin.id) this.notify('settingsChanged', { key, value });
          }));
        }
        return true;
      }
      case 'settings.toggle': {
        this.requirePermission('plugin.settings', 'ctx.settings.toggle()');
        const spec = this.buildToggleSpec(p.spec);
        return this.trackRegistration(() => registerPluginToggle(this.plugin.id, this.pluginName, spec));
      }
      case 'settings.page': {
        this.requirePermission('plugin.settings', 'ctx.settings.page()');
        const spec = this.buildPageSpec(p.spec);
        return this.trackRegistration(() => registerPluginPage(this.plugin.id, this.pluginName, spec));
      }
      case 'quick.toggle': {
        this.requirePermission('plugin.quick', 'ctx.quick.toggle()');
        const spec = this.buildToggleSpec(p.spec);
        return this.trackRegistration(() => registerPluginToggle(this.plugin.id, this.pluginName, spec));
      }
      case 'quick.page': {
        this.requirePermission('plugin.quick', 'ctx.quick.page()');
        const spec = this.buildPageSpec(p.spec);
        return this.trackRegistration(() => registerPluginPage(this.plugin.id, this.pluginName, spec));
      }
      case 'quick.refresh': {
        this.requirePermission('plugin.quick', 'ctx.quick.refresh()');
        this.bridge.refreshQuick();
        return true;
      }
      case 'registration.dispose': {
        const regId = finiteNumber(p.regId);
        if (regId === undefined) throw new Error('registration.dispose 需要 regId');
        this.registrations.get(regId)?.();
        return true;
      }
      case 'platform.call': {
        this.requirePermission('platform.call', 'ctx.platform.call()');
        const target = requireKey(p.platform, 'platform.call platform');
        const api = requireKey(p.api, 'platform.call api');
        const op = requireKey(p.op, 'platform.call op');
        const params = isRecord(p.params) ? cloneData(p.params, 'platform.call params', 131072) : {};
        const options: PlatformCallOptions = {};
        if (isRecord(p.options)) {
          const timeoutMs = finiteNumber(p.options.timeoutMs);
          if (timeoutMs !== undefined) options.timeoutMs = Math.max(1000, Math.min(700000, timeoutMs));
        }
        return callPlatform(this.plugin.id, target, api, op, params, options);
      }
      case 'platform.provide': {
        this.requirePermission('platform.provide', 'ctx.platform.provide()');
        if (!isRecord(p.definition)) throw new PlatformError('bad_request', '平台插件需要通过 provide() 声明平台定义');
        const definition = cloneData(p.definition, 'platform.provide definition', 65536) as unknown as PlatformDefinition;
        if (typeof definition.id !== 'string' || !definition.id || typeof definition.name !== 'string' || !definition.name) {
          throw new PlatformError('bad_request', '平台插件需要声明平台 id 与 name');
        }
        const allowed = this.hasContribution([
          `platform.login.${definition.id}`, `platform.api.${definition.id}`, `platform.${definition.id}`, 'platform.login',
        ]);
        if (!allowed) {
          throw new PlatformError('forbidden', `插件 ${this.plugin.id} 未在清单声明 platform.login.${definition.id} / platform.api.${definition.id} 贡献点`);
        }
        return this.trackRegistration(() => registerPlatform(this.plugin.id, this.pluginName, this.plugin.version, definition));
      }
      case 'platform.query': {
        const what = optionalString(p.what) || '';
        const target = optionalString(p.target) || '';
        if (what === 'platforms') {
          return listPlatforms().map((item) => ({
            id: item.platform.id, name: item.platform.name || item.platform.id,
            pluginId: item.pluginId, enabled: true, callable: true,
          }));
        }
        if (what === 'enabled' || what === 'callable') {
          return listPlatforms().some((item) => item.platform.id === target) || hasFrontendPlatform(target);
        }
        if (what === 'displayName') return platformDisplayName(target);
        throw new Error('未知的 platform.query 请求');
      }
      case 'platform.onChanged': {
        if (!this.platformChangedSubscribed) {
          this.platformChangedSubscribed = true;
          this.trackSubscription(onPlatformsChanged(() => this.notify('platformChanged')));
        }
        return true;
      }
      case 'platform.subscribeAvailability': {
        if (!this.availabilitySubscribed) {
          this.availabilitySubscribed = true;
          this.trackSubscription(subscribePlatformAvailability(() => this.notify('availability')));
        }
        return true;
      }
      case 'home.registerTile': {
        this.requirePermission('home.tile', 'ctx.home.registerTile()');
        const meta = p.meta;
        if (!isRecord(meta)) throw new Error('磁贴注册缺少元数据');
        const id = requireKey(meta.id, 'tile.id');
        const allowed = this.hasContribution([`home.tile.${id}`, 'home.tile']);
        if (!allowed) throw new Error(`插件 ${this.plugin.id} 未在清单声明 home.tile.${id} 贡献点`);
        const definition = this.buildTileDefinition(meta);
        return this.trackRegistration(() => registerHomeTile(this.plugin.id, this.pluginName, this.plugin.version, definition));
      }
      case 'home.refreshTiles': {
        this.requirePermission('home.tile', 'ctx.home.refreshTiles()');
        this.bridge.refreshHomeTiles();
        return true;
      }
      case 'actions.playTracks': {
        this.requirePermission('ui.actions', 'ctx.actions.playTracks()');
        if (!Array.isArray(p.tracks) || !p.tracks.length) return false;
        const tracks = cloneData(p.tracks, 'actions.playTracks tracks', 262144) as Array<Record<string, unknown>>;
        const index = finiteNumber(p.index) ?? 0;
        this.bridge.playTracks(tracks, Math.max(0, Math.min(tracks.length - 1, Math.round(index))));
        return true;
      }
      case 'actions.openLogin': {
        this.requirePermission('ui.actions', 'ctx.actions.openLogin()');
        this.bridge.openLogin(optionalString(p.source));
        return true;
      }
      case 'actions.openSettings': {
        this.requirePermission('ui.actions', 'ctx.actions.openSettings()');
        this.bridge.openSettings(optionalString(p.key));
        return true;
      }
      case 'actions.openQuick': {
        this.requirePermission('ui.actions', 'ctx.actions.openQuick()');
        this.bridge.openQuick(optionalString(p.tab));
        return true;
      }
      case 'actions.focusSearch': {
        this.requirePermission('ui.actions', 'ctx.actions.focusSearch()');
        this.bridge.focusSearch(optionalString(p.query));
        return true;
      }
      case 'actions.toast': {
        this.requirePermission('ui.actions', 'ctx.actions.toast()');
        const text = typeof p.text === 'string' ? p.text.slice(0, 1000) : '';
        if (!text) return false;
        this.bridge.toast(text, toastKind(p.kind));
        return true;
      }
      case 'actions.onAuthChange': {
        this.requirePermission('ui.actions', 'ctx.actions.onAuthChange()');
        if (!this.authSubscribed) {
          this.authSubscribed = true;
          this.trackSubscription(this.bridge.onAuthChange(() => this.notify('authChanged')));
        }
        return true;
      }
      case 'storage.get': {
        this.requirePermission('plugin.storage', 'ctx.storage.get()');
        const key = requireKey(p.key, 'storage.get key');
        return readPluginState<unknown>(this.plugin.id, key, p.fallback);
      }
      case 'storage.set': {
        this.requirePermission('plugin.storage', 'ctx.storage.set()');
        const key = requireKey(p.key, 'storage.set key');
        if (p.value === undefined) throw new Error('storage.set value 不能是 undefined');
        writePluginState(this.plugin.id, key, cloneData(p.value, 'storage.set value'));
        return true;
      }
      case 'storage.remove': {
        this.requirePermission('plugin.storage', 'ctx.storage.remove()');
        removePluginState(this.plugin.id, requireKey(p.key, 'storage.remove key'));
        return true;
      }
      case 'ui.qrImage': {
        if (!this.plugin.permissions.includes('plugin.settings') && !this.plugin.permissions.includes('plugin.quick')) {
          throw new SandboxPermissionError(this.plugin.id, this.pluginName, 'plugin.settings', 'host.qrImage()');
        }
        const content = typeof p.content === 'string' ? p.content : '';
        if (!content || content.length > 4096) throw new Error('qrImage(content) 需要 1–4096 字符的文本');
        const rawSize = finiteNumber(p.size) ?? 168;
        const size = Math.max(64, Math.min(512, Math.round(rawSize)));
        const dataUrl = await QRCode.toDataURL(content, { margin: 1, width: size });
        return { dataUrl };
      }
      case 'tile.invoke': {
        const ctxId = optionalString(p.ctxId) || '';
        const ctx = this.tileCtxs.get(ctxId);
        if (!ctx) throw new Error('磁贴上下文已失效');
        const action = optionalString(p.action) || '';
        if (action === 'getSetting') {
          const key = requireKey(p.key, 'tile getSetting key');
          return ctx.getSetting(key, pluginValue(p.fallback, 'tile getSetting fallback'));
        }
        if (action === 'setSetting') {
          ctx.setSetting(requireKey(p.key, 'tile setSetting key'), pluginValue(p.value, 'tile setSetting value'));
          return true;
        }
        if (action === 'refresh') { ctx.refresh(); return true; }
        if (action === 'toast') { ctx.toast(typeof p.text === 'string' ? p.text.slice(0, 1000) : '', toastKind(p.kind)); return true; }
        if (action === 'openSettings') { ctx.openSettings(optionalString(p.key)); return true; }
        throw new Error('未知的磁贴上下文中操作');
      }
      case 'ui.rail': {
        this.requirePermission('ui.rail', 'ctx.ui.rail()');
        const spec = this.buildRailSpec(p.spec);
        const allowed = this.hasContribution([`ui.rail.${spec.id}`, 'ui.rail']);
        if (!allowed) throw new Error(`插件 ${this.plugin.id} 未在清单声明 ui.rail.${spec.id} 贡献点`);
        return this.trackRegistration(() => registerPluginRail(this.plugin.id, this.pluginName, this.plugin.version, spec));
      }
      case 'ui.quickTab': {
        this.requirePermission('ui.quick', 'ctx.ui.quickTab()');
        const spec = this.buildQuickTabSpec(p.spec);
        const allowed = this.hasContribution([`ui.quick.${spec.key}`, 'ui.quick']);
        if (!allowed) throw new Error(`插件 ${this.plugin.id} 未在清单声明 ui.quick.${spec.key} 贡献点`);
        return this.trackRegistration(() => registerPluginQuickTab(this.plugin.id, this.pluginName, this.plugin.version, spec));
      }
      case 'ui.slotHost': {
        const targetId = optionalString(p.targetId) || '';
        const host = this.slotHosts.get(targetId);
        if (!host) return false;
        const op = optionalString(p.op) || '';
        if (op === 'open') host.open?.();
        else if (op === 'close') host.close?.();
        else if (op === 'setStreaming') host.setStreaming?.(p.value === true);
        else if (op === 'setBadge') host.setBadge?.(typeof p.value === 'string' && p.value ? p.value.slice(0, 12) : null);
        else if (op === 'refresh') host.refresh?.();
        else throw new Error('未知的槽位宿主操作');
        return true;
      }
      case 'host.invoke': {
        const port = requireKey(p.port, 'host.invoke port');
        const permission = hostPortPermission(port);
        if (!permission) throw new Error(`未知宿主端口：${port}`);
        this.requirePermission(permission, `ctx.host.invoke('${port}')`);
        const action = requireKey(p.action, 'host.invoke action');
        const params = isRecord(p.params) ? cloneData(p.params, 'host.invoke params', 65536) : {};
        const timeoutMs = isRecord(p.options) ? finiteNumber(p.options.timeoutMs) : undefined;
        return invokeHostPort(port, action, params, timeoutMs);
      }
      case 'host.subscribe': {
        const port = requireKey(p.port, 'host.subscribe port');
        const permission = hostPortPermission(port);
        if (!permission) throw new Error(`未知宿主端口：${port}`);
        this.requirePermission(permission, `ctx.host.on('${port}')`);
        if (!this.hostPortSubscriptions.has(port)) {
          const off = onHostPort(port, (payload) => { this.notify('hostEvent', { port, payload }); });
          this.hostPortSubscriptions.set(port, off);
          this.trackSubscription(off);
        }
        return true;
      }
      default:
        throw new Error(`未知的沙箱 RPC 方法：${method}`);
    }
  }

  private async handleRpc(id: number, methodRaw: unknown, paramsRaw: unknown): Promise<void> {
    try {
      if (this.disposed || !this.isActive()) throw new Error('插件已停用');
      const method = typeof methodRaw === 'string' ? methodRaw : '';
      const params = isRecord(paramsRaw) ? paramsRaw : {};
      const result = await this.dispatch(method, params);
      this.toPlugin({ kind: 'reply', id, ok: true, result: result === undefined ? null : result });
    } catch (error) {
      this.toPlugin({ kind: 'reply', id, ok: false, error: serializeError(error) });
    }
  }

  private readonly onWindowMessage = (event: MessageEvent): void => {
    if (this.disposed) return;
    const frameWindow = this.iframe.contentWindow;
    if (!frameWindow || event.source !== frameWindow) return;
    const data: unknown = event.data;
    if (!isRecord(data) || data.__ziluxSandbox !== 'to-parent' || data.instanceId !== this.instanceId) return;
    const kind = data.kind;
    if (kind === 'ready') { void this.handleReady(); return; }
    if (kind === 'fatal') {
      const err = isRecord(data.error) ? data.error : {};
      this.fail(new Error(typeof err.message === 'string' && err.message ? err.message : '沙箱插件加载失败'));
      return;
    }
    if (kind === 'rpc') {
      const id = finiteNumber(data.id);
      if (id === undefined) return;
      void this.handleRpc(id, data.method, data.params);
      return;
    }
    if (kind === 'response') {
      const id = finiteNumber(data.id);
      if (id === undefined) return;
      const pending = this.requests.get(id);
      if (!pending) return;
      this.requests.delete(id);
      if (data.ok === true) {
        pending.resolve(isRecord(data.result) ? data.result : {});
      } else {
        const err = isRecord(data.error) ? data.error : {};
        const error = new Error(typeof err.message === 'string' && err.message ? err.message : '沙箱请求失败') as Error & { code?: string };
        if (typeof err.code === 'string' && err.code) error.code = err.code;
        pending.reject(error);
      }
      return;
    }
    if (kind === 'uiUpdate') {
      const targetId = typeof data.targetId === 'string' ? data.targetId : '';
      const target = this.targets.get(targetId);
      if (!target) return;
      renderSandboxTree(target, data.tree, (handlerId, payload) => {
        this.invokeHandler(handlerId, targetId, payload);
      });
      return;
    }
    if (kind === 'uiError') {
      const target = this.targets.get(typeof data.targetId === 'string' ? data.targetId : '');
      if (target) {
        this.showTargetError(target, new Error(typeof data.message === 'string' && data.message ? data.message : '插件界面更新失败'));
      }
      return;
    }
    if (kind === 'handlerError') {
      console.warn(`[plugin-sandbox] ${this.plugin.id} 事件处理失败`, typeof data.message === 'string' ? data.message : '');
    }
  };
}

/** 启动一个沙箱插件会话：加载 bootstrap、执行插件 activate 并等待就绪；失败会清理 iframe 并抛出原因。 */
export async function startSandboxedPlugin(
  plugin: InstalledPlugin,
  disposers: Array<() => void>,
  isActive: () => boolean,
  bridge: SandboxHostBridge,
): Promise<SandboxedPluginHandle> {
  const session = new SandboxedPluginSession(plugin, disposers, isActive, bridge);
  return session.start();
}
