/**
 * 账号状态客户端（Account v1，docs/zilux2-account-login.md）。
 *
 * 账号操作（刷新快照 / 校验登录态 / 退出 / 导入 Cookie）统一走平台插件网关（core/accountGateway →
 * 宿主 PluginPlatformBroker 的 auth.status / auth.verify / auth.logout / auth.import）：提供这些接口的
 * 平台插件必须已安装且启用，内核不再直连宿主回环的 /api/account/*，也不认识任何平台的登录细节
 * （各平台的登录面板由平台插件自己的入口提供，见 platformLoginProviders）。
 * 无宿主时 ?mock=1 走内置假流程（Cookie 导入等），仅用于界面验收。
 */

import { host } from './bridge';
import { accountSourceIds } from '../online/sources';
import {
  OnlineError,
  isMockOnline,
  onlineReady,
  onOnlineChange,
} from '../online/client';
import { callAccountOp } from './accountGateway';

// 账号来源同样开放：具体平台由宿主 /api/sources 决定。
export type AccountSource = 'netease' | 'qq' | (string & {});

function accountSources(): AccountSource[] {
  return accountSourceIds() as AccountSource[];
}

export interface AccountInfo {
  source: AccountSource;
  loggedIn: boolean;
  nickname?: string;
  /** 已转 data URL，可直接用于 <img src> */
  avatarDataUrl?: string;
  /** true = 有会员权益；false = 无；null = 平台未提供/未知 */
  vip?: boolean | null;
  userId?: string;
  /** 宿主登录检测（第四十六轮）判定 cookie 已失效时为 true；正常账号不写该字段 */
  expired?: boolean;
  /** 失效原因（平台返回码 / 说明），仅 expired 时有值 */
  reason?: string;
}

/** 一次登录检测发现的问题（宿主后台验证或手动「检查登录状态」）。 */
export interface AccountIssue {
  source: AccountSource;
  reason: string;
  /** 发现时间（毫秒时间戳） */
  at: number;
}

export interface AccountState {
  sources: AccountInfo[];
}

type AccountListener = (changed: AccountSource | null, accounts: AccountInfo[]) => void;
type AccountIssueListener = (issue: AccountIssue) => void;

const cache = new Map<AccountSource, AccountInfo>();
const listeners = new Set<AccountListener>();
const issues = new Map<AccountSource, AccountIssue>();
const issueListeners = new Set<AccountIssueListener>();
let initialized = false;
let refreshing: Promise<void> | null = null;
let verifying: Promise<AccountIssue[]> | null = null;
let verifyTimer = 0;
/** 是否已经拿到过一次账号快照（/api/account、宿主 account 推送或 Cookie 导入）。 */
let snapshotLoaded = false;

/* ------------------------------------------------------------------ */
/* 对外状态                                                            */
/* ------------------------------------------------------------------ */

/** 读取当前账号态（两个源都会返回，未登录为 loggedIn:false）。 */
export function getAccounts(): AccountInfo[] {
  return accountSources().map((source) => cache.get(source) ?? { source, loggedIn: false });
}

/**
 * 账号快照是否已经落定。
 * 启动时在拿到第一份快照之前，「所有平台都未登录」只是未知：首页登录门卫据此
 * 先显示「正在加载…」，落定后再区分是「未登录引导」还是「登录后加载账号」。
 * 本地预览（?mock=1）没有宿主接口，按已落定处理（默认未登录）。
 */
export function accountSnapshotLoaded(): boolean {
  return snapshotLoaded || isMockOnline();
}

/** 读取单个源的账号态。 */
export function accountOf(source: AccountSource): AccountInfo {
  return cache.get(source) ?? { source, loggedIn: false };
}

/** 订阅账号态变化；changed 为 null 表示批量刷新（例如启动时首次加载）。 */
export function onAccountChange(cb: AccountListener): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

/** 最近一次登录检测发现的失效平台（按平台去重，重新登录/验证有效后自动清除）。 */
export function recentAccountIssues(): AccountIssue[] {
  return [...issues.values()];
}

/** 订阅「检测到登录失效」事件（宿主后台检测或手动检查都会触发）。 */
export function onAccountIssue(cb: AccountIssueListener): () => void {
  issueListeners.add(cb);
  return () => issueListeners.delete(cb);
}

/**
 * 登录状态检测（第四十六轮）：让宿主用已保存的 cookie 问平台是否还有效。
 * 失效的平台会记一条 issue 并回调订阅者，账号缓存同步为未登录。
 */
export async function verifyAccounts(): Promise<AccountIssue[]> {
  if (isMockOnline() || !onlineReady()) return [];
  if (verifying) return verifying;
  const task = (async (): Promise<AccountIssue[]> => {
    const found: AccountIssue[] = [];
    try {
      const resp = await callAccountOp<{
        sources?: Array<Partial<AccountInfo> & { status?: string; reason?: string }>;
      }>(null, 'verify', {}, { timeoutMs: 25000 });
      let changed = false;
      for (const item of resp.sources ?? []) {
        const info = normalize(item);
        if (!info) continue;
        // 校验接口只带 {source, loggedIn, status}，不含昵称/头像/会员：用合并更新，
        // 否则每次启动或打开账号面板做检测时都会把 /api/account 取回的资料覆盖成空，
        // 头像与昵称就会「无缘无故消失」。
        const previous = cache.get(info.source);
        if (item.status === 'expired') {
          // 后台定时检测与每次回到前台都会验证一遍：只有失效状态/原因真的变化时才记新 issue
          // 并通知订阅者，否则会反复弹出失效提示并触发整个首页的磁贴重新取数。
          const reason = info.reason ?? '登录已失效，请重新登录';
          const existing = issues.get(info.source);
          const unchanged = previous?.loggedIn === false
            && previous.expired === true
            && previous.reason === reason
            && existing?.reason === reason;
          const issue = unchanged && existing ? existing : recordIssue(info.source, reason);
          found.push(issue);
          cache.set(info.source, {
            ...(previous ?? info),
            source: info.source,
            loggedIn: false,
            expired: true,
            reason: issue.reason,
          });
          if (!unchanged) changed = true;
        } else if (item.status === 'valid') {
          const hadIssue = issues.has(info.source);
          clearIssue(info.source);
          cache.set(info.source, {
            ...(previous ?? info),
            source: info.source,
            loggedIn: true,
            expired: undefined,
            reason: undefined,
          });
          // 已是有效登录且没有待清除的失效记录：状态没有变化，不广播。
          const wasValid = previous?.loggedIn === true && previous.expired !== true && !previous.reason && !hadIssue;
          if (!wasValid) changed = true;
        }
      }
      if (changed) notify(null);
    } catch (err) {
      host.log('warn', `[account] verify failed: ${err instanceof Error ? err.message : String(err)}`);
    }
    return found;
  })();
  verifying = task;
  try {
    return await task;
  } finally {
    verifying = null;
  }
}

function recordIssue(source: AccountSource, reason: string): AccountIssue {
  const issue: AccountIssue = { source, reason, at: Date.now() };
  issues.set(source, issue);
  issueListeners.forEach((cb) => {
    try {
      cb(issue);
    } catch (err) {
      console.warn('[account] issue listener failed', err);
    }
  });
  return issue;
}

function clearIssue(source: AccountSource): void {
  issues.delete(source);
}

/** 启动后延迟做一次登录检测（宿主后台也会每 5 分钟查一次）。 */
function scheduleVerify(): void {
  if (verifyTimer) return;
  verifyTimer = window.setTimeout(() => {
    verifyTimer = 0;
    void verifyAccounts();
    // The host may still be downloading avatars when the first account snapshot arrives.
    const reloadAvatar = async (retry: boolean) => {
      const soda = cache.get('soda');
      if (!soda?.loggedIn || soda.avatarDataUrl) return;
      await refreshAccounts();
      if (retry && !cache.get('soda')?.avatarDataUrl) {
        window.setTimeout(() => void reloadAvatar(false), 22_000);
      }
    };
    void reloadAvatar(true);
  }, 4_000);
}

/* ------------------------------------------------------------------ */
/* 初始化与刷新                                                        */
/* ------------------------------------------------------------------ */

export function initAccount(): void {
  if (initialized) return;
  initialized = true;

  // 宿主主动推送的账号态变化（例如在其它窗口完成登录/登出）
  host.onMessage((msg) => {
    if (msg.type !== 'host' || msg.event !== 'account') return;
    applyPush(msg.payload);
  });

  if (isMockOnline()) return;

  onOnlineChange(() => {
    if (onlineReady()) {
      void refreshAccounts().then(() => scheduleVerify());
    }
  });
  if (onlineReady()) {
    void refreshAccounts().then(() => scheduleVerify());
  }
}

/** 用 /api/account 形态的数据整体覆盖本地缓存（缺失的源置为未登录）。 */
function applySources(items: Partial<AccountInfo>[] | undefined): void {
  snapshotLoaded = true;
  const next = new Map<AccountSource, AccountInfo>();
  for (const item of items ?? []) {
    const info = normalize(item);
    if (info) next.set(info.source, info);
  }
  for (const source of accountSources()) {
    if (!next.has(source)) next.set(source, { source, loggedIn: false });
  }
  cache.clear();
  next.forEach((value, key) => cache.set(key, value));
}

/** 拉取 /api/account 覆盖本地缓存。未连接宿主/演示模式时静默返回。 */
export async function refreshAccounts(): Promise<void> {
  if (isMockOnline() || !onlineReady()) return;
  // 已有请求在飞时直接等它，而不是立刻 return：否则启动动画里的账号检测会拿到空的缓存，
  // 把「已登录」误判成「未登录」，于是载入完还是落在登录选择页。
  if (refreshing) return refreshing;
  const task = (async (): Promise<void> => {
    try {
      const resp = await callAccountOp<{ sources?: Partial<AccountInfo>[] }>(null, 'status', {}, { timeoutMs: 20000 });
      applySources(resp.sources);
      notify(null);
    } catch (err) {
      host.log('warn', `[account] refresh failed: ${err instanceof Error ? err.message : String(err)}`);
      // 宿主这次没回上来：把快照按已落定处理（账号视为未登录）并广播一次，
      // 否则首页登录门卫会一直停在「正在加载…」；之后刷新成功会再广播纠回真实状态。
      if (!snapshotLoaded) {
        snapshotLoaded = true;
        notify(null);
      }
    }
  })();
  refreshing = task;
  try {
    await task;
  } finally {
    refreshing = null;
  }
}

/** 宿主推送：兼容 {sources:[...]} 与单条 {source,...} 两种形态。 */
function applyPush(payload: unknown): void {
  if (!payload || typeof payload !== 'object') return;
  snapshotLoaded = true;
  const record = payload as { sources?: unknown };
  if (Array.isArray(record.sources)) {
    const next = new Map<AccountSource, AccountInfo>();
    for (const item of record.sources) {
      const info = normalize(item as Partial<AccountInfo>);
      if (!info) continue;
      next.set(info.source, info);
      if (info.expired) {
        recordIssue(info.source, info.reason ?? '登录已失效，请重新登录');
      } else if (info.loggedIn) {
        clearIssue(info.source);
      }
    }
    for (const source of accountSources()) {
      if (!next.has(source)) next.set(source, { source, loggedIn: false });
    }
    cache.clear();
    next.forEach((value, key) => cache.set(key, value));
    notify(null);
    return;
  }
  const single = normalize(payload as Partial<AccountInfo>);
  if (!single) return;
  cache.set(single.source, single);
  if (single.expired) {
    recordIssue(single.source, single.reason ?? '登录已失效，请重新登录');
  } else if (single.loggedIn) {
    clearIssue(single.source);
  }
  notify(single.source);
}

/* ------------------------------------------------------------------ */
/* 扫码登录 API                                                        */
/* ------------------------------------------------------------------ */

// 各平台的扫码 / 本机 QQ 快捷登录 / 网页登录流程都在平台插件自己的登录面板里（见 core/pluginPlatform 的
// PlatformLoginHost）；内核账号层只保留账号状态、校验、退出与 Cookie 导入这四个网关操作。

export async function logout(source: AccountSource): Promise<void> {
  if (isMockOnline()) {
    cache.set(source, { source, loggedIn: false });
    notify(source);
    return;
  }
  await callAccountOp(source, 'logout', {}, { timeoutMs: 20000 });
  cache.set(source, { source, loggedIn: false });
  notify(source);
  void refreshAccounts();
}

/**
 * 浏览器 Cookie 手动导入（扫码风控失败时的兜底，docs/zilux2-account-login.md §9）。
 *
 * 走平台插件网关的 auth.import（宿主 Broker 把 cookie 参数放进 JSON 请求体，不进查询串）；
 * 成功返回与 /api/account 同构的数据，校验失败抛 invalid-cookie。Cookie 值只经网关传输，
 * 前端不打印、不回显。mock 模式下延时约 0.7 秒后直接模拟成功，便于界面验收。
 */
export async function importCookie(
  source: AccountSource,
  cookie: string,
): Promise<AccountState> {
  const trimmed = cookie.trim();
  if (!trimmed) {
    throw new OnlineError('invalid-cookie', '请先粘贴该平台的 Cookie');
  }
  if (isMockOnline()) {
    await new Promise<void>((resolve) => window.setTimeout(resolve, 650));
    const account: AccountInfo = {
      source,
      loggedIn: true,
      nickname: MOCK_NICKNAME[source],
      avatarDataUrl: mockAvatar(source),
      vip: source === 'netease',
      userId: source === 'netease' ? '90123456' : '10001',
    };
    cache.set(source, account);
    notify(source);
    return { sources: getAccounts() };
  }
  const resp = await callAccountOp<{ sources?: Partial<AccountInfo>[] }>(source, 'import', { cookie: trimmed }, { timeoutMs: 20000 });
  applySources(resp.sources);
  notify(null);
  return { sources: getAccounts() };
}

/* ------------------------------------------------------------------ */
/* 内部工具                                                            */
/* ------------------------------------------------------------------ */

function normalize(input: Partial<AccountInfo> | undefined): AccountInfo | null {
  if (!input || typeof input !== 'object') return null;
  const source: AccountSource | null =
    typeof input.source === 'string' && input.source ? (input.source.toLowerCase() as AccountSource) : null;
  if (!source) return null;
  const info: AccountInfo = { source, loggedIn: input.loggedIn === true };
  if (typeof input.nickname === 'string' && input.nickname.trim()) info.nickname = input.nickname;
  if (typeof input.avatarDataUrl === 'string' && input.avatarDataUrl.startsWith('data:image/')) {
    info.avatarDataUrl = input.avatarDataUrl;
  }
  info.vip = input.vip === true ? true : input.vip === false ? false : null;
  if (typeof input.userId === 'string' && input.userId) info.userId = input.userId;
  if (input.expired === true) info.expired = true;
  if (typeof input.reason === 'string' && input.reason.trim()) info.reason = input.reason;
  return info;
}

function notify(changed: AccountSource | null): void {
  const accounts = getAccounts();
  listeners.forEach((cb) => {
    try {
      cb(changed, accounts);
    } catch (err) {
      console.warn('[account] listener failed', err);
    }
  });
}

/* ------------------------------------------------------------------ */
/* mock：仅 ?mock=1（无宿主本地预览）时启用（Cookie 导入模拟成功）        */
/* ------------------------------------------------------------------ */

const MOCK_NICKNAME: Record<AccountSource, string> = {
  netease: '夜航星（演示）',
  qq: '星河漫游者（演示）',
};

/** 演示用头像：渐变底 + 首字。 */
function mockAvatar(source: AccountSource): string {
  const size = 112;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';
  const colors: [string, string] =
    source === 'netease' ? ['#ff6b6b', '#c2185b'] : ['#5df2ff', '#8b7bff'];
  const gradient = ctx.createLinearGradient(0, 0, size, size);
  gradient.addColorStop(0, colors[0]);
  gradient.addColorStop(1, colors[1]);
  ctx.fillStyle = gradient;
  ctx.beginPath();
  ctx.arc(size / 2, size / 2, size / 2, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = 'rgba(255,255,255,0.92)';
  ctx.font = '600 44px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(source === 'netease' ? '云' : 'Q', size / 2, size / 2 + 2);
  return canvas.toDataURL('image/png');
}




