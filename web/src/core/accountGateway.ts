/**
 * 账号网关：内核的账号操作（刷新快照 / 校验登录态 / 退出登录 / 导入 Cookie）统一走平台插件网关
 * （pluginPlatform.callPlatform → 宿主 PluginPlatformBroker），不再直连宿主回环的 /api/account/*。
 *
 * 这样「平台登录归平台插件管」在账号操作上也是同一套路径：提供方插件必须已安装、已启用，
 * 并在清单 platform.ops 里声明对应 auth.* 接口（auth.status / auth.verify / auth.logout / auth.import），
 * 宿主 PluginPlatformPolicy 逐项鉴权、凭据仓按插件所有者放行；平台插件停用后它的账号操作随之不可用。
 */
import { getPluginRuntimeState, refreshPlugins, subscribePluginRuntime } from './pluginRuntime';
import { callPlatform, PlatformError } from './pluginPlatform';

export type AccountGatewayOp = 'status' | 'verify' | 'logout' | 'import';

interface AccountProvider {
  pluginId: string;
  platform: string;
}

/** 能代为执行某个账号操作（auth.<op>）的已启用平台插件；source 非空时只找该平台的插件。 */
function providers(source: string | null, op: AccountGatewayOp): AccountProvider[] {
  const list: AccountProvider[] = [];
  for (const plugin of getPluginRuntimeState().plugins) {
    if (!plugin.enabled || !plugin.platform) continue;
    if (!plugin.contributions.some((contribution) => contribution.startsWith('platform.login.'))) continue;
    if (source !== null && plugin.platform.id !== source) continue;
    if (!plugin.platform.ops.includes(`auth.${op}`)) continue;
    list.push({ pluginId: plugin.id, platform: plugin.platform.id });
  }
  return list;
}

/** 当前是否有已启用的平台插件能执行这个账号操作（不需要调用）。 */
export function hasAccountProvider(source: string | null, op: AccountGatewayOp): boolean {
  return providers(source, op).length > 0;
}

let readyPromise: Promise<boolean> | null = null;

/**
 * 等插件运行期快照就绪：宿主在页面 ready 后推送已安装插件清单（pluginRuntime snapshot）。
 * 在线服务就绪与插件快照同批推送，早到的账号刷新要等它到了才知道该找哪个平台插件。
 */
export function accountGatewayReady(timeoutMs = 4000): Promise<boolean> {
  if (getPluginRuntimeState().loaded) return Promise.resolve(true);
  if (readyPromise) return readyPromise;
  readyPromise = new Promise<boolean>((resolve) => {
    let done = false;
    let off: () => void = () => {};
    const finish = (ok: boolean): void => {
      if (done) return;
      done = true;
      off();
      window.clearTimeout(timer);
      readyPromise = null;
      resolve(ok);
    };
    off = subscribePluginRuntime((snapshot) => {
      if (snapshot.loaded) finish(true);
    });
    const timer = window.setTimeout(() => finish(getPluginRuntimeState().loaded), timeoutMs);
    refreshPlugins();
  });
  return readyPromise;
}

/**
 * 以「提供该平台账号能力的平台插件」身份调用宿主 Broker 的 auth.<op> 接口。
 * 找不到提供方（平台插件被停用 / 卸载 / 没声明该接口）时抛 platform-unavailable。
 */
export async function callAccountOp<T = unknown>(
  source: string | null,
  op: AccountGatewayOp,
  params: Record<string, unknown> = {},
  options: { timeoutMs?: number } = {},
): Promise<T> {
  await accountGatewayReady();
  const provider = providers(source, op)[0];
  if (!provider) {
    throw new PlatformError('platform-unavailable', `没有已启用的平台插件提供账号接口 auth.${op}${source ? `（${source}）` : ''}。`);
  }
  return callPlatform<T>(provider.pluginId, provider.platform, 'auth', op, params, options);
}
