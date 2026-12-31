/**
 * 首页账号门卫：未登录引导页 / 登录后加载账号的等待页——同一套版面框架。
 *
 * 未登录时首页不直接展示推荐内容：.home-host 里盖一张欢迎面板（左：品牌字标、时段问候、
 * 平台与登录入口；右：登录后同步内容的目录式排版）。
 * 登录成功后（以及启动时带着已登录账号进来），在首页数据落定前同一张面板换状态：
 * 问候抬头不动，副标题换成同步说明，左下的平台 / 按钮 / 脚注原位换成带左右扫光的骨架块；
 * 数据回来由 App 收起门卫，首页内容登场。只在首页舞台内显示。
 */
import { getAccounts } from '../core/account';
import { platformLoginProviders } from '../core/pluginPlatform';
import { accountSourceIds, sourceMeta } from '../online/sources';
import { h, icon } from './dom';
import { MOTION, cancel, enter, leave, prefersReducedMotion } from './motion';
import { timeGreeting } from './timeGreeting';
import '../styles/accountGate.css';

export type AccountGateMode = 'login' | 'loading';

export interface AccountGateCallbacks {
  /** 点「登录」按钮（不带平台）或某个平台胶囊（带平台 id）。 */
  onLogin(source?: string): void;
  /** 「先逛逛本地曲库」：不登录直接去本地曲库页。 */
  onLocal(): void;
}

/** 加载超过这么久就换一句安抚文案（网络慢时别让用户以为卡死了）。 */
const SLOW_LOADING_MS = 9_000;
const LOGIN_TEXT = '登录音乐平台，同步每日推荐、我喜欢的音乐与歌单。';
const LOADING_TEXT = '正在同步账号与每日推荐，请稍候';
const SLOW_LOADING_TEXT = '网络有点慢，仍在继续加载，请稍候';

/** 宿主平台清单变化时重排平台胶囊（清单在在线服务就绪后异步下发）。 */
const SOURCES_CHANGED_EVENT = 'zilux:sources-changed';

/** 从已登录平台签名里找出这次新登录的平台（空签名表示之前一个都没登录）。 */
export function gainedLoginSources(prevSig: string, sources: string[]): string[] {
  const seen = new Set(prevSig.split(','));
  return sources.filter((source) => source.length > 0 && !seen.has(source));
}

/**
 * 登录浮层「登录成功后稍作停留再自动收起」：
 * 用户一碰浮层（pointerdown / keydown 捕获）就取消，免得替正在操作的人关掉浮层。
 */
export class OverlayAutoClose {
  private timer = 0;
  private detach: (() => void) | null = null;

  constructor(private readonly delayMs: number) {}

  /** 对这张浮层排一次自动收起；重复调用会先撤掉上一次。 */
  schedule(overlay: HTMLElement, close: () => void): void {
    this.cancel();
    const cancel = (): void => this.cancel();
    overlay.addEventListener('pointerdown', cancel, true);
    overlay.addEventListener('keydown', cancel, true);
    this.detach = () => {
      overlay.removeEventListener('pointerdown', cancel, true);
      overlay.removeEventListener('keydown', cancel, true);
    };
    this.timer = window.setTimeout(() => {
      this.cancel();
      close();
    }, this.delayMs);
  }

  cancel(): void {
    if (this.timer) {
      window.clearTimeout(this.timer);
      this.timer = 0;
    }
    this.detach?.();
    this.detach = null;
  }
}

/* ------------------------------------------------------------------ */
/* 加载态骨架：原登录操作区（平台胶囊 / 按钮 / 脚注行）原位换成扫光占位块   */
/* ------------------------------------------------------------------ */

function skChip(width: number): HTMLElement {
  return h('i', { class: 'ags-chip', style: `width:${width}px` });
}

function skZone(): HTMLElement {
  return h(
    'div',
    { class: 'account-gate-skeleton', 'aria-hidden': 'true' },
    h('span', { class: 'ags-row ags-chip-row' }, skChip(112), skChip(96), skChip(96), skChip(96)),
    h(
      'span',
      { class: 'ags-row ags-btn-row' },
      h('i', { class: 'ags-btn ags-btn-primary' }),
      h('i', { class: 'ags-btn ags-btn-ghost' }),
    ),
    h('i', { class: 'ags-foot-line' }),
  );
}

/* ------------------------------------------------------------------ */
/* 右栏：克制的目录式排版（中性玻璃 + 细线 + 文字层级，不用大色块）        */
/* ------------------------------------------------------------------ */

const ART_ENTRIES: Array<{ name: string; note: string }> = [
  { name: '每日推荐', note: '每天 6:00 更新' },
  { name: '私人雷达', note: '按你的口味生成' },
  { name: '我喜欢的音乐', note: '多平台收藏同步' },
  { name: '最近播放', note: '跨平台收听记录' },
];

function gateArt(): HTMLElement {
  const rows = ART_ENTRIES.map((entry, index) =>
    h(
      'li',
      { class: 'ag-entry' },
      h('span', { class: 'ag-num', text: String(index + 1).padStart(2, '0') }),
      h('span', { class: 'ag-name', text: entry.name }),
      h('span', { class: 'ag-note', text: entry.note }),
    ),
  );
  return h(
    'div',
    { class: 'account-gate-art', 'aria-hidden': 'true' },
    h('span', { class: 'ag-ring' }),
    h(
      'div',
      { class: 'ag-index' },
      h(
        'div',
        { class: 'ag-index-head' },
        h('span', { class: 'ag-kicker', text: '登录后同步' }),
        h('span', { class: 'ag-rule' }),
      ),
      h('ol', { class: 'ag-list' }, ...rows),
    ),
  );
}

export class AccountGate {
  readonly root: HTMLDivElement;
  /** 入场 / 出场动画挂在这层（整张欢迎面板淡入淡出）。 */
  private readonly body: HTMLDivElement;
  private readonly platformsEl: HTMLDivElement;
  private readonly accountsEl: HTMLDivElement;
  private readonly titleEl: HTMLHeadingElement;
  /** 抬头副标题：未登录时是登录提示，加载时换成同步说明（aria-live 让读屏跟上）。 */
  private readonly subEl: HTMLParagraphElement;
  private readonly callbacks: AccountGateCallbacks;

  private mode: AccountGateMode | null = null;
  private platformSig = '';
  private accountSig = '';
  /** 收起动画的序号：收起途中又被重新显示时，旧的收尾回调据此作废。 */
  private hideToken = 0;
  private slowTimer = 0;
  private slow = false;
  private disposed = false;

  constructor(callbacks: AccountGateCallbacks) {
    this.callbacks = callbacks;

    const loginButton = h(
      'button',
      { class: 'btn is-primary account-gate-login', type: 'button' },
      icon('user', 18),
      h('span', { text: '登录' }),
    );
    loginButton.addEventListener('click', () => this.callbacks.onLogin());
    const localButton = h(
      'button',
      { class: 'btn account-gate-local', type: 'button' },
      icon('folder', 16),
      h('span', { text: '先逛逛本地曲库' }),
    );
    localButton.addEventListener('click', () => this.callbacks.onLocal());

    this.platformsEl = h('div', {
      class: 'account-gate-platforms',
      role: 'group',
      'aria-label': '可登录的音乐平台',
    });
    this.accountsEl = h('div', { class: 'account-gate-accounts' });

    const loginZone = h(
      'div',
      { class: 'account-gate-login-zone' },
      this.platformsEl,
      h('div', { class: 'account-gate-actions' }, loginButton, localButton),
      h('p', { class: 'account-gate-foot', text: '登录信息只保存在本机 · 随时可在「设置 → 账号」管理' }),
    );
    const loadingZone = h(
      'div',
      { class: 'account-gate-loading-zone' },
      h(
        'div',
        { class: 'account-gate-loading-head' },
        h('span', { class: 'account-gate-loading-title', text: '正在加载…' }),
        this.accountsEl,
      ),
      skZone(),
    );

    const welcome = h(
      'section',
      { class: 'account-gate-welcome', 'aria-label': '未登录' },
      (this.titleEl = h('h1', { class: 'account-gate-title', text: timeGreeting(new Date().getHours()) })),
      // 副标题两种状态共用一处：登录提示 ↔ 同步说明；慢速兜底文案会就地替换，aria-live 让读屏也能听到。
      (this.subEl = h('p', { class: 'account-gate-sub', text: LOGIN_TEXT, 'aria-live': 'polite' })),
      h('div', { class: 'account-gate-zone' }, loginZone, loadingZone),
    );
    const card = h('div', { class: 'account-gate-card' }, welcome, gateArt());

    this.body = h('div', { class: 'account-gate-body' }, card);
    this.root = h(
      'div',
      { class: 'account-gate', hidden: true, role: 'region', 'aria-label': '登录引导', 'aria-busy': 'false' },
      this.body,
    );
    window.addEventListener(SOURCES_CHANGED_EVENT, this.onSourcesChanged);
  }

  private readonly onSourcesChanged = (): void => {
    if (this.mode === 'login') this.syncPlatforms();
  };

  /**
   * 显示为 login / loading；传 null 收起。
   * 同一状态重复调用只同步内容（平台清单/账号头像可能后到），不重放动画；
   * 收起途中又切回来会打断旧动画（hideToken 让旧的收尾回调失效）。
   */
  setMode(mode: AccountGateMode | null): void {
    if (this.disposed) return;
    if (mode === this.mode) {
      if (mode === 'login') {
        this.syncGreeting();
        this.syncPlatforms();
        this.syncCopy();
      } else if (mode === 'loading') {
        this.syncLoading();
      }
      return;
    }
    const prev = this.mode;
    this.mode = mode;
    if (mode === null) {
      this.hide(prev);
      return;
    }
    this.show(mode);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.mode = null;
    this.hideToken += 1;
    this.stopSlowTimer();
    window.removeEventListener(SOURCES_CHANGED_EVENT, this.onSourcesChanged);
    cancel(this.body);
    this.root.remove();
  }

  /* ------------------------------------------------------------------ */
  /* 显示 / 收起                                                        */
  /* ------------------------------------------------------------------ */

  private show(mode: AccountGateMode): void {
    const token = ++this.hideToken;
    this.root.hidden = false;
    this.root.dataset.mode = mode;
    this.root.setAttribute('aria-label', mode === 'loading' ? '正在加载账号' : '登录引导');
    this.root.setAttribute('aria-busy', mode === 'loading' ? 'true' : 'false');
    // 问候抬头两种状态共用：露面 / 切状态都按此刻重算。
    this.syncGreeting();
    if (mode === 'login') {
      this.stopSlowTimer();
      this.slow = false;
      this.syncPlatforms();
      this.syncCopy();
    } else {
      this.syncLoading();
      this.armSlowTimer();
    }
    // 已经露着（is-visible）：登录 ↔ 加载只是面板内操作区换状态，不重播入场。
    if (this.root.classList.contains('is-visible')) return;
    // 从隐藏态（或收起途中）出场：先让内容处于待入场状态，下一帧再补背景光晕并跑入场动画，
    // 避免 hidden 刚撤掉那一帧内容以满透明度闪一下。
    // 注意这里不认 prev：启动时「加载中 → 未登录」常在入场那一帧之前就切完，仍要照常露出来。
    this.root.classList.remove('is-visible');
    requestAnimationFrame(() => {
      if (this.hideToken !== token || this.mode === null || this.disposed) return;
      this.root.classList.add('is-visible');
      if (prefersReducedMotion()) cancel(this.body);
      else void enter(this.body, { duration: MOTION.base, rise: 18, blur: 0 });
    });
  }

  private hide(prev: AccountGateMode | null): void {
    this.stopSlowTimer();
    this.slow = false;
    const token = ++this.hideToken;
    const wasVisible = this.root.classList.contains('is-visible');
    this.root.classList.remove('is-visible');
    // 还没露出来（入场那一帧还没跑）就被收起：不用演出场，直接藏；
    // 否则 leave() 会从满透明度放一遍「出场」，反而闪一下。
    if (prev === null || !wasVisible || prefersReducedMotion()) {
      cancel(this.body);
      this.finishHide();
      return;
    }
    void leave(this.body, { duration: MOTION.fast, rise: 10, blur: 0 }).then(() => {
      if (this.hideToken !== token || this.mode !== null || this.disposed) return;
      this.finishHide();
    });
  }

  private finishHide(): void {
    this.root.hidden = true;
    this.root.classList.remove('is-visible', 'is-slow');
    delete this.root.dataset.mode;
    this.root.setAttribute('aria-busy', 'false');
  }

  /* ------------------------------------------------------------------ */
  /* 内容同步                                                           */
  /* ------------------------------------------------------------------ */

  /** 大标题跟着当前时段走（夜深了 / 早上好 / … / 晚上好）；每次露面都按此刻重算。 */
  private syncGreeting(): void {
    const text = timeGreeting(new Date().getHours());
    if (this.titleEl.textContent !== text) this.titleEl.textContent = text;
  }

  /** 抬头副标题：未登录 = 登录提示；加载 = 正在同步哪个账号。 */
  private syncCopy(): void {
    if (this.mode === 'login') {
      this.subEl.textContent = LOGIN_TEXT;
      return;
    }
    const accounts = getAccounts().filter((item) => item.loggedIn);
    const names = accounts.map((item) => item.nickname || sourceMeta(item.source).label);
    this.subEl.textContent = this.slow
      ? SLOW_LOADING_TEXT
      : names.length > 0
        ? `正在同步 ${names.join('、')} 的每日推荐与歌单`
        : LOADING_TEXT;
  }

  /** 未登录态：可登录的平台胶囊（只列已启用、自带登录面板的平台插件；宿主平台清单变化时重排）。 */
  private syncPlatforms(): void {
    const providers = new Set(platformLoginProviders().map((provider) => provider.source));
    const ids = accountSourceIds().filter((id) => providers.has(id));
    const sig = ids.map((id) => `${id}:${sourceMeta(id).label}:${sourceMeta(id).short}`).join('|');
    if (sig === this.platformSig) return;
    this.platformSig = sig;
    this.platformsEl.textContent = '';
    for (const id of ids) {
      const meta = sourceMeta(id);
      const chip = h(
        'button',
        {
          class: 'account-gate-platform',
          type: 'button',
          title: `登录${meta.label}`,
          'aria-label': `登录${meta.label}`,
        },
        h('span', { class: `source-dot ${id}`, text: meta.short }),
        h('span', { text: meta.label }),
      );
      chip.addEventListener('click', () => this.callbacks.onLogin(id));
      this.platformsEl.append(chip);
    }
    this.platformsEl.hidden = ids.length === 0;
  }

  /** 加载态：已登录账号的头像与昵称（让用户知道正在同步哪个账号）。 */
  private syncLoading(): void {
    const accounts = getAccounts().filter((item) => item.loggedIn);
    const sig = accounts
      .map((item) => `${item.source}:${item.nickname ?? ''}:${item.avatarDataUrl ? 1 : 0}`)
      .join('|');
    if (sig !== this.accountSig) {
      this.accountSig = sig;
      this.accountsEl.textContent = '';
      for (const account of accounts) {
        const meta = sourceMeta(account.source);
        const avatar = account.avatarDataUrl
          ? h('img', { src: account.avatarDataUrl, alt: '' })
          : h('span', { class: `account-dot source-${account.source}`, text: meta.short });
        this.accountsEl.append(
          h('span', { class: 'account-gate-account' }, avatar, h('span', { text: account.nickname || meta.label })),
        );
      }
      this.accountsEl.hidden = accounts.length === 0;
    }
    this.syncCopy();
    this.root.classList.toggle('is-slow', this.slow);
  }

  private armSlowTimer(): void {
    this.stopSlowTimer();
    this.slow = false;
    this.slowTimer = window.setTimeout(() => {
      this.slowTimer = 0;
      this.slow = true;
      if (this.mode === 'loading') this.syncLoading();
    }, SLOW_LOADING_MS);
  }

  private stopSlowTimer(): void {
    if (this.slowTimer) {
      window.clearTimeout(this.slowTimer);
      this.slowTimer = 0;
    }
  }
}
