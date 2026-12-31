/**
 * 插件私有存储（localStorage 命名空间 zilux2.pluginState.<pluginId>.<key>）。
 *
 * 受信任的官方插件通过 ctx.storage 访问；沙箱第三方插件只能经由父页面的 RPC 分发器
 * 调用这里的函数，且必须先通过 plugin.storage 权限检查。
 */
const STORAGE_PREFIX = 'zilux2.pluginState.';

function storageKey(pluginId: string, key: string): string {
  return `${STORAGE_PREFIX}${pluginId}.${key}`;
}

export function readPluginState<T>(pluginId: string, key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(storageKey(pluginId, key));
    if (raw === null || raw === undefined) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function writePluginState(pluginId: string, key: string, value: unknown): void {
  try { localStorage.setItem(storageKey(pluginId, key), JSON.stringify(value)); } catch { /* 配额满时忽略 */ }
}

export function removePluginState(pluginId: string, key: string): void {
  try { localStorage.removeItem(storageKey(pluginId, key)); } catch { /* ignore */ }
}
