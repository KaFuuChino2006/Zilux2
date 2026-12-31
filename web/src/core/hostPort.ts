/**
 * 宿主功能端口（host port）的页面侧通道。
 *
 * 功能插件（AirPlay 投送 / 桌面胶囊 / 手机遥控 / 动态壁纸……）与第三方插件都通过
 * `ctx.host.invoke(port, action, params)` 调用宿主里已有的原生能力，并用
 * `ctx.host.on(port, listener)` 订阅宿主推送。通道只有一条：
 *   页面 → 宿主：{ v:1, type:'hostPort', id, port, action, params }
 *   宿主 → 页面：{ v:1, type:'hostPort', id, ok, data | error, code }        （请求应答）
 *                { v:1, type:'host', event:'port', port, payload }             （事件推送）
 *
 * 端口是否真正可用由宿主的贡献点门禁决定：对应功能插件未安装/停用时，宿主拒绝调用
 * 并返回 code='feature_disabled'；页面侧在调用前先检查插件权限（permission 表）。
 */
import { host, hostAvailable, postMessage, type HostMessage } from './bridge';

export type HostPortName = 'airplay' | 'capsule' | 'remote';

/** 端口 → 插件清单必须声明的权限（与 plugin.json 的 permissions 对应）。 */
export const HOST_PORT_PERMISSIONS: Readonly<Record<HostPortName, string>> = {
  airplay: 'feature.airplay',
  capsule: 'desktop.capsule',
  remote: 'feature.remote',
};

export function isHostPort(port: string): port is HostPortName {
  return Object.prototype.hasOwnProperty.call(HOST_PORT_PERMISSIONS, port);
}

export function hostPortPermission(port: string): string | null {
  return isHostPort(port) ? HOST_PORT_PERMISSIONS[port] : null;
}

export class HostPortError extends Error {
  constructor(message: string, public readonly code: string = 'failed') {
    super(message);
    this.name = 'HostPortError';
  }
}

interface PendingCall {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: number;
}

const pending = new Map<number, PendingCall>();
const portListeners = new Map<string, Set<(payload: unknown) => void>>();
let seq = 0;
let listening = false;

function ensureListening(): void {
  if (listening || !hostAvailable()) return;
  listening = true;
  host.onMessage(onHostMessage);
}

/** 旧版 AirPlay 事件名 → 统一端口事件对象里的 type 字段。 */
const LEGACY_AIRPLAY_EVENTS: Record<string, string> = {
  airplay: 'status',
  airplayStats: 'stats',
  airplayCommand: 'command',
  airplayPlaybackState: 'playbackState',
  airplayOccupancy: 'occupancy',
  audioApps: 'audioApps',
};

export function onHostPort(port: string, listener: (payload: unknown) => void): () => void {
  if (!isHostPort(port)) {
    console.warn(`[host-port] 未知端口 ${port}`);
    return () => undefined;
  }
  ensureListening();
  let set = portListeners.get(port);
  if (!set) {
    set = new Set();
    portListeners.set(port, set);
  }
  set.add(listener);
  return () => {
    const current = portListeners.get(port);
    if (!current) return;
    current.delete(listener);
    if (!current.size) portListeners.delete(port);
  };
}

function emitPort(port: string, payload: unknown): void {
  const set = portListeners.get(port);
  if (!set) return;
  for (const listener of [...set]) {
    try { listener(payload); } catch (error) { console.warn(`[host-port] ${port} 事件回调抛错`, error); }
  }
}

function onHostMessage(message: HostMessage): void {
  if (message.type === 'hostPort') {
    const id = typeof message.id === 'number' ? message.id : NaN;
    const call = pending.get(id);
    if (!call) return;
    pending.delete(id);
    window.clearTimeout(call.timer);
    if (message.ok === true) {
      call.resolve(message.data);
    } else {
      const text = typeof message.error === 'string' && message.error ? message.error : '宿主端口调用失败';
      const code = typeof message.code === 'string' && message.code ? message.code : 'failed';
      call.reject(new HostPortError(text, code));
    }
    return;
  }
  if (message.type !== 'host') return;
  if (message.event === 'port') {
    const port = typeof message.port === 'string' ? message.port : '';
    if (port) emitPort(port, message.payload);
    return;
  }
  // 兼容旧宿主：AirPlay 的历史事件名按端口事件统一成 { type, ...payload } 再分发。
  if (typeof message.event === 'string' && Object.prototype.hasOwnProperty.call(LEGACY_AIRPLAY_EVENTS, message.event)) {
    const type = LEGACY_AIRPLAY_EVENTS[message.event];
    const payload = message.payload;
    const body = payload && typeof payload === 'object' && !Array.isArray(payload)
      ? { ...(payload as Record<string, unknown>), type }
      : { type, value: payload };
    emitPort('airplay', body);
  }
}

export function hostPortAvailable(): boolean {
  return hostAvailable();
}

/** 调用宿主端口。超时（默认 30 秒）或宿主不存在时 reject(HostPortError)。 */
export function invokeHostPort<T = unknown>(
  port: string, action: string, params: Record<string, unknown> = {}, timeoutMs = 30000,
): Promise<T> {
  if (!isHostPort(port)) return Promise.reject(new HostPortError(`未知宿主端口：${port}`, 'bad_port'));
  if (typeof action !== 'string' || !action.trim()) return Promise.reject(new HostPortError('action 不能为空', 'bad_request'));
  if (!hostAvailable()) return Promise.reject(new HostPortError('当前页面没有连接到 Zilux2 桌面宿主', 'no_host'));
  ensureListening();
  const id = ++seq;
  return new Promise<T>((resolve, reject) => {
    const timer = window.setTimeout(() => {
      pending.delete(id);
      reject(new HostPortError(`宿主端口 ${port}.${action} 超时`, 'timeout'));
    }, Math.max(1000, Math.min(11 * 60 * 1000, timeoutMs)));
    pending.set(id, { resolve: resolve as (value: unknown) => void, reject, timer });
    const ok = postMessage({ v: 1, type: 'hostPort', id, port, action, params });
    if (!ok) {
      pending.delete(id);
      window.clearTimeout(timer);
      reject(new HostPortError('当前页面没有连接到 Zilux2 桌面宿主', 'no_host'));
    }
  });
}

/** 测试用：清空待应答队列与事件监听。 */
export function resetHostPortForTests(): void {
  for (const call of pending.values()) window.clearTimeout(call.timer);
  pending.clear();
  portListeners.clear();
  seq = 0;
  listening = false;
}
