/**
 * 歌词效果插件装载器：消费 pluginRuntime 的安装清单与入口源码，
 * 从插件包自己的 entry.js 装载效果（效果实现与设置面板都在包里）；卸载只收窄可用集合，不影响核心默认歌词页。
 */
import { getPluginRuntimeState, ingestPluginRuntimeMessage, lyricEffectContributions, pluginRuntimeAvailable, refreshPlugins, subscribePluginRuntime, type InstalledPlugin } from '../core/pluginRuntime';
import { knownLyricEffectIds, setInstalledLyricEffects } from './lyricEffectRegistry';

const loaded = new Map<string, string>();
let initialized = false;
let lastSignature = '';
let queue: Promise<void> = Promise.resolve();

function signatureOf(effects: Map<string, InstalledPlugin>): string {
  return [...effects].map(([id, plugin]) => `${id}:${plugin.id}@${plugin.version}:${plugin.entrySource?.length ?? 0}`).join('|');
}

/** 插件入口与共享内核 chunk 同在 dist/assets：所有相对依赖（含 Vite 的预加载表）都指向应用资源源。 */
function makeImportable(source: string): string {
  const assetBase = new URL('./assets/', document.baseURI).href;
  return source.replace(/(["'])\.\/([^"']+)\1/g, (_match, quote: string, file: string) =>
    `${quote}${new URL(file, assetBase).href}${quote}`);
}

async function loadOne(id: string, plugin: InstalledPlugin): Promise<void> {
  if (plugin.runtime !== 'web' || plugin.apiVersion !== 1) {
    throw new Error(`插件 ${plugin.id} 的运行时版本不受支持`);
  }
  // 官方内置与第三方效果走同一条路：只从插件包里的 entry.js 装载（模块自管，代码随包安装/卸载）。
  if (!plugin.entrySource) throw new Error(plugin.entryError || `插件 ${plugin.id} 没有可执行的入口模块`);
  const blobUrl = URL.createObjectURL(new Blob([makeImportable(plugin.entrySource)], { type: 'text/javascript' }));
  try {
    await import(/* @vite-ignore */ blobUrl);
  } finally {
    URL.revokeObjectURL(blobUrl);
  }
  if (!knownLyricEffectIds().includes(id)) {
    throw new Error(`插件 ${plugin.id} 没有注册贡献点 lyric.effect.${id}`);
  }
}

function reconcile(): void {
  const snapshot = getPluginRuntimeState();
  if (!snapshot.loaded && !pluginRuntimeAvailable()) {
    // 浏览器开发模式没有桌面宿主，直接使用原始 Vite 入口预载的全部效果。
    setInstalledLyricEffects(null);
    return;
  }
  if (!snapshot.loaded) return;
  const effects = lyricEffectContributions(snapshot);
  const signature = signatureOf(effects);
  if (signature === lastSignature) return;
  lastSignature = signature;

  queue = queue.then(async () => {
    const active = new Set<string>();
    for (const [id, plugin] of effects) {
      const stamp = `${plugin.id}@${plugin.version}:${plugin.entrySource?.length ?? 0}`;
      try {
        if (loaded.get(id) !== stamp) {
          await loadOne(id, plugin);
          loaded.set(id, stamp);
        }
        active.add(id);
      } catch (error) {
        loaded.delete(id);
        console.error(`[lyric-effect] 无法装载 ${plugin.id}`, error);
      }
    }
    for (const id of [...loaded.keys()]) if (!effects.has(id)) loaded.delete(id);
    setInstalledLyricEffects(active);
  }).catch((error) => {
    console.error('[lyric-effect] 插件同步失败', error);
  });
}

export function initializeLyricEffectPlugins(): void {
  if (initialized) return;
  initialized = true;
  subscribePluginRuntime(reconcile);
  if (pluginRuntimeAvailable()) refreshPlugins();
  else reconcile();
}

/**
 * 直播舞台页（OBS 浏览器源 / 手机遥控 /r/live/）没有 WebView2 宿主桥：
 * 效果清单与入口源码由舞台同源的只读端点 plugins 提供（宿主只下发内置歌词效果），
 * 解析后与主界面共用同一套加载与去重逻辑；入口相对 assets/ 的依赖也走同源静态资源。
 */
export function initializeLiveLyricEffectPlugins(): void {
  if (initialized) return;
  initialized = true;
  subscribePluginRuntime(reconcile);
  reconcile();
  void (async () => {
    try {
      const response = await fetch(new URL('plugins', document.baseURI), { cache: 'no-store' });
      if (!response.ok) throw new Error('HTTP ' + response.status);
      if (!ingestPluginRuntimeMessage(await response.json())) throw new Error('插件清单格式不正确');
    } catch (error) {
      console.warn('[lyric-effect] 舞台插件清单读取失败', error);
    }
  })();
}

/** 测试与诊断：等待当前这轮插件装载完成。 */
export function whenLyricEffectsReady(): Promise<void> {
  return queue;
}
