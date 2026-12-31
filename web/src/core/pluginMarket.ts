import { host, hostAvailable, postMessage } from './bridge';
import { satisfies } from './pluginDependencies';
import type { InstalledPlugin } from './pluginRuntime';

export interface MarketPlugin extends Pick<InstalledPlugin,
  'id' | 'name' | 'version' | 'author' | 'description' | 'apiVersion' | 'permissions' | 'contributions' | 'tags'> {
  download: string;
  sha256: string;
  size?: number;
  homepage?: string;
  license?: string;
  canInstall: boolean;
}

type Action = 'marketList' | 'marketInstall' | 'marketSave';
interface MarketState {
  plugins: MarketPlugin[];
  updatedAt: string;
  checkedAt: number;
  skipped: number;
  action: Action | null;
  item?: MarketPlugin;
  received: number;
  total: number;
  committing: boolean;
  notice: string;
  error: string;
}

// Progress is independent of the runtime snapshot. Closing settings does not
// cancel an install or cause every active plugin to reconcile on each chunk.
export const market: Readonly<MarketState> = {
  plugins: [], updatedAt: '', checkedAt: 0, skipped: 0, action: null,
  received: 0, total: 0, committing: false, notice: '', error: '',
};
const listeners = new Set<() => void>();
let listening = false;

function update(changes: Partial<MarketState>): void {
  Object.assign(market, changes);
  for (const listener of listeners) listener();
}

export function subscribeMarket(callback: () => void): () => void {
  if (!listening && hostAvailable()) {
    listening = true;
    host.onMessage(message => {
      if (message.type !== 'pluginRuntime' || !market.action) return;
      if (message.event === 'marketProgress' && market.item?.id === message.id) {
        update(message.committing ? { committing: true } : {
          received: Number(message.received), total: Number(message.total) || market.item?.size || 0,
        });
      }
      if (message.action !== market.action) return;
      if (message.event === 'result' && !message.ok) {
        update({ action: null, item: undefined, error: '请更新 Zilux2 桌面宿主后再使用插件市场。' });
      }
      if (message.event !== 'marketResult') return;
      const index = message.index as { plugins: MarketPlugin[]; updatedAt: string; skipped: number } | null;
      update({
        ...(market.action === 'marketList' && Array.isArray(index?.plugins)
          ? { plugins: index.plugins, checkedAt: Date.now(), updatedAt: index.updatedAt || '', skipped: index.skipped } : {}),
        action: null, item: undefined, committing: false,
        notice: String(message.notice || ''), error: String(message.error || ''),
      });
    });
  }
  listeners.add(callback);
  return () => listeners.delete(callback);
}

export function requestMarket(action: Action, item?: MarketPlugin): void {
  if (market.action || !hostAvailable()) return;
  update({ action, item, received: 0, total: item?.size || 0, error: '', notice: '', committing: false });
  if (!postMessage({ v: 1, type: 'pluginRuntime', action, id: item?.id, version: item?.version, sha256: item?.sha256 })) {
    update({ action: null, error: '无法连接到桌面宿主。' });
  }
}

export function cancelMarket(): void {
  if (market.action && !market.committing) postMessage({ v: 1, type: 'pluginRuntime', action: 'marketCancel' });
}

export function dismissMarketNotice(): void {
  update({ error: '', notice: '' });
}

/** 官方商店条目使用保留的 zilux2.* 命名空间，并由宿主核对官方仓库固定下载地址。 */
export function isOfficialMarketPlugin(item: Pick<MarketPlugin, 'id'>): boolean {
  return item.id.startsWith('zilux2.');
}

export function hasUpdate(local?: InstalledPlugin, remote?: MarketPlugin): boolean {
  return !!local && local.sandboxed !== false && !!remote?.canInstall && satisfies(remote.version, '>' + local.version);
}
