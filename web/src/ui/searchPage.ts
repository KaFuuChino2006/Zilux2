/**
 * 「搜索升级」视图层：分类搜索、结果列表与独立歌手 / 歌单详情页。
 *
 * 路由采用与主应用兼容的轻量 hash：
 *   #/search?q=关键词&tab=songs|artists|playlists
 *   #/search/artist?name=...&id=...&source=...
 *   #/search/playlist?source=...&id=...&title=...
 * 浮层挂在 .stage 内（保留顶栏与底部播放器），所有状态可被浏览器前进/后退还原。
 */

import '../styles/searchExperience.css';
import { toast } from './dom';
import { playQueue, queueAppend } from './player';
import { artistLine } from './artistLinksView';
import { sourceMeta } from '../online/sources';
import {
  fetchArtistDetail,
  fetchPlaylistDetail,
  searchArtists,
  searchPlaylists,
  searchSongs,
  searchableSources,
  sourceLabelFor,
  type PlaylistTarget,
} from '../search/searchApi';
import {
  SEARCH_KINDS,
  errorText,
  type ArtistDetail,
  type ArtistTarget,
  type PlaylistDetail,
  type SearchArtist,
  type SearchKind,
  type SearchPageResult,
  type SearchPlaylist,
  type SearchTrack,
  type SourceFailure,
} from '../search/searchModel';
import {
  artistHash,
  fallbackRouteForDetail,
  parseSearchHash,
  playlistHash,
  searchHash,
  type SearchRoute,
} from '../search/searchRoutes';
import { computeSearchLayerBounds, searchLayerGeometryStyle } from '../search/layerGeometry';

/* ------------------------------------------------------------------ */
/* 小工具                                                              */
/* ------------------------------------------------------------------ */

function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className = '',
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

const ICON_PATHS: Record<string, string> = {
  arrowLeft: '<path d="M19 12H5m7-7-7 7 7 7"/>',
  arrowRight: '<path d="M5 12h14m-7-7 7 7-7 7"/>',
  arrowDown: '<path d="M12 5v14m-7-7 7 7 7-7"/>',
  arrowUpRight: '<path d="M7 17 17 7M8 7h9v9"/>',
  home: '<path d="M3.5 11.5 12 4l8.5 7.5"/><path d="M5.5 10v10h13V10M9.8 20v-5.6h4.4V20"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.6-3.6"/>',
  play: '<path fill="currentColor" stroke="none" d="M8 5.2v13.6L19 12z"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  retry: '<path d="M20 12a8 8 0 1 1-2.35-5.65M20 4v6h-6"/>',
  disc: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="2.6"/>',
  mic: '<rect x="9" y="3" width="6" height="12" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3M8 21h8"/>',
  music: '<path d="M9 18V5l11-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="17" cy="16" r="3"/>',
  list: '<path d="M4 6h11M4 12h11M4 18h7"/><circle cx="18" cy="17" r="2.6"/><path d="M20.6 17V8"/>',
  sparkles: '<path d="m12 3 1.7 4.8L18.5 9.5l-4.8 1.7L12 16l-1.7-4.8L5.5 9.5l4.8-1.7zM19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8zM5 3l.6 1.5L7 5l-1.4.6L5 7l-.6-1.4L3 5l1.4-.5z"/>',
  warning: '<path d="M12 4 2.8 20h18.4z"/><path d="M12 10v4M12 17.2v.2"/>',
  headphones: '<path d="M4 14v-2a8 8 0 0 1 16 0v2"/><rect x="2.5" y="13" width="4.5" height="7" rx="2"/><rect x="17" y="13" width="4.5" height="7" rx="2"/>',
  link: '<path d="M10 13a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1.7 1.7M14 11a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1.7-1.7"/>',
};

function icon(name: string, className = ''): SVGSVGElement {
  const template = document.createElement('template');
  template.innerHTML = `<svg class="zs-ic${className ? ` ${className}` : ''}" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${ICON_PATHS[name] ?? ''}</svg>`;
  return template.content.firstElementChild as SVGSVGElement;
}

function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '--:--';
  const totalSeconds = Math.round(ms / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}

function formatCount(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '0';
  if (value >= 100_000_000) return `${(value / 100_000_000).toFixed(1).replace(/\.0$/, '')}亿`;
  if (value >= 10_000) return `${(value / 10_000).toFixed(1).replace(/\.0$/, '')}万`;
  return value.toLocaleString('zh-CN');
}

function firstLetter(name: string): string {
  const first = Array.from(name.trim())[0] ?? '音';
  return first.toLocaleUpperCase();
}

function artBox(className: string, src: string, name: string): HTMLDivElement {
  const box = h('div', `zs-art ${className}`);
  const letter = h('span', 'zs-art-letter', firstLetter(name));
  box.append(letter);
  if (src) {
    const img = document.createElement('img');
    img.alt = '';
    img.loading = 'lazy';
    img.decoding = 'async';
    img.draggable = false;
    img.addEventListener('load', () => box.classList.add('has-img'));
    img.addEventListener('error', () => {
      box.classList.remove('has-img');
      img.remove();
    });
    img.src = src;
    box.prepend(img);
  }
  return box;
}

function sourceChip(source: string, compact = false): HTMLSpanElement {
  const meta = sourceMeta(source);
  const chip = h('span', `zs-source-chip${compact ? ' is-compact' : ''}`);
  chip.style.setProperty('--zs-src', meta.accent || '#d9c08d');
  chip.append(h('i', 'zs-source-dot'), document.createTextNode(meta.label || source || '音乐来源'));
  return chip;
}

function playableTracks(tracks: ReadonlyArray<SearchTrack>): SearchTrack[] {
  return tracks.filter((track) => track.playable !== false);
}

function playFromList(tracks: ReadonlyArray<SearchTrack>, startIndex = 0): void {
  if (tracks.length === 0) {
    toast('这个列表里还没有歌曲', 'info');
    return;
  }
  const start = Math.max(0, Math.min(tracks.length - 1, startIndex));
  if (tracks[start].playable === false) {
    toast(`「${tracks[start].title}」暂时无法播放`, 'error');
    return;
  }
  playQueue(tracks.slice() as SearchTrack[], start, true);
}

function addTrackToQueue(track: SearchTrack): void {
  const added = queueAppend(track);
  toast(added ? `已把「${track.title}」加入播放队列` : `「${track.title}」已在播放队列中`, 'info');
}

function failureNotice(failures: SourceFailure[]): HTMLElement | null {
  if (failures.length === 0) return null;
  const notice = h('div', 'zs-notice');
  notice.setAttribute('role', 'status');
  notice.append(icon('warning'));
  const labels = failures.map((item) => sourceLabelFor(item.source)).join('、');
  const detail = failures.map((item) => `${sourceLabelFor(item.source)}：${item.message}`).join('；');
  notice.title = detail;
  notice.append(h('span', '', `部分来源暂未返回结果（${labels}），已展示其余来源的内容。`));
  return notice;
}

function mergeUnique<T>(existing: ReadonlyArray<T>, incoming: ReadonlyArray<T>, keyOf: (item: T) => string): T[] {
  const seen = new Set(existing.map(keyOf));
  const out = existing.slice();
  for (const item of incoming) {
    const key = keyOf(item);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* 状态                                                                */
/* ------------------------------------------------------------------ */

type LoadStatus = 'idle' | 'loading' | 'ready' | 'loading-more' | 'error';

class KindState<T> {
  items: T[] = [];
  status: LoadStatus = 'idle';
  error = '';
  moreError = '';
  failures: SourceFailure[] = [];
  succeeded: string[] = [];
  hasMore = false;
  total = 0;
  query = '';
  token = 0;
}

interface StoredHistoryState {
  __zs?: boolean;
  depth?: number;
  fromApp?: boolean;
}

const SONG_PAGE = 12;
const ARTIST_PAGE = 12;
const PLAYLIST_PAGE = 18;
const PLAYLIST_DETAIL_PAGE = 200;

const TAB_META: Record<SearchKind, { label: string }> = {
  songs: { label: '歌曲' },
  artists: { label: '歌手' },
  playlists: { label: '歌单' },
};

const KIND_UNIT: Record<SearchKind, string> = { songs: '首', artists: '位', playlists: '个' };

export class SearchController {
  private overlay: HTMLElement | null = null;
  private panelEl: HTMLElement | null = null;
  private route: SearchRoute | null = null;
  private query = '';
  private activeTab: SearchKind = 'songs';
  private states = {
    songs: new KindState<SearchTrack>(),
    artists: new KindState<SearchArtist>(),
    playlists: new KindState<SearchPlaylist>(),
  };
  private artistDetail: {
    status: 'idle' | 'loading' | 'ready' | 'error';
    data: ArtistDetail | null;
    error: string;
    targetKey: string;
    token: number;
  } = { status: 'idle', data: null, error: '', targetKey: '', token: 0 };
  private playlistDetail: {
    status: 'idle' | 'loading' | 'ready' | 'error';
    data: PlaylistDetail | null;
    error: string;
    targetKey: string;
    token: number;
    loadingMore: boolean;
    moreError: string;
  } = { status: 'idle', data: null, error: '', targetKey: '', token: 0, loadingMore: false, moreError: '' };
  private bound = false;
  private lastHash = '';
  private returningHome = false;
  private opener: HTMLElement | null = null;
  private lastSearchQuery = '';
  private lastSearchTab: SearchKind = 'songs';
  /** 顶栏速览里选中的平台（'all' 表示融合搜索）；进入分类搜索后沿用，并真正传给搜索接口。 */
  private sourceFilter = 'all';
  private geometryFrame = 0;

  constructor() {
    this.installListeners();
    this.syncInitialLocation();
  }

  isOverlayOpen(): boolean {
    return !!this.overlay && !!this.route;
  }

  getActiveTab(): SearchKind {
    return this.activeTab;
  }

  /** 当前搜索路由的查询词；详情页返回空串，顶栏据此同步输入框。 */
  getQuery(): string {
    return this.route?.kind === 'search' ? this.query : '';
  }

  getSource(): string {
    return this.sourceFilter;
  }

  private apiSources(): string[] | undefined {
    return this.sourceFilter && this.sourceFilter !== 'all' ? [this.sourceFilter] : undefined;
  }

  /** 切换搜索平台：不清输入框，只重置结果并按当前分类重新请求。 */
  setSource(source: string): void {
    const next = typeof source === 'string' && source && source !== 'all' ? source : 'all';
    if (next === this.sourceFilter) return;
    this.sourceFilter = next;
    if (this.route?.kind !== 'search') return;
    for (const kind of SEARCH_KINDS) this.states[kind].token += 1;
    this.resetAllStates();
    this.renderSearch();
    if (this.query) this.ensureTab(this.activeTab);
  }

  getRouteKind(): SearchRoute['kind'] | null {
    return this.route?.kind ?? null;
  }

  /** 壳层统一后退入口：返回 true 表示浮层已消费本次后退。 */
  navigateBack(): boolean {
    if (!this.route) return false;
    this.back();
    return true;
  }

  /** 壳层统一前进入口：返回 true 表示浮层已消费本次前进。 */
  navigateForward(): boolean {
    if (!this.route) return false;
    history.forward();
    return true;
  }

  /* ---------------------------- 路由与历史 ---------------------------- */

  private installListeners(): void {
    if (this.bound) return;
    this.bound = true;
    window.addEventListener('popstate', this.onLocationChange);
    window.addEventListener('hashchange', this.onLocationChange);
    window.addEventListener('resize', this.onViewportResize);
    window.addEventListener('keydown', this.onKeyDown, true);
  }

  private readHistory(): StoredHistoryState {
    const state = history.state as StoredHistoryState | null;
    return state && typeof state === 'object' ? state : {};
  }

  private hashFor(route: SearchRoute): string {
    if (route.kind === 'search') return searchHash(route.q, route.tab);
    if (route.kind === 'artist') return artistHash(route.target);
    return playlistHash(route.target);
  }

  private showRoute(route: SearchRoute, options: { resetScroll?: boolean; focus?: boolean } = {}): void {
    this.route = route;
    if (route.kind === 'search') {
      this.query = route.q;
      this.activeTab = route.tab;
      this.lastSearchQuery = route.q;
      this.lastSearchTab = route.tab;
      this.syncGlobalSearchQuery();
      this.renderSearch();
      this.ensureTab(route.tab);
      if (options.focus) this.focusInputSoon();
    } else if (route.kind === 'artist') {
      this.renderArtist(route.target);
      this.focusDetailSoon();
    } else {
      this.renderPlaylist(route.target);
      this.focusDetailSoon();
    }
    if (options.resetScroll !== false) {
      const scroller = this.currentScroller();
      if (scroller) scroller.scrollTop = 0;
    }
  }

  private syncInitialLocation(): void {
    const route = parseSearchHash(location.hash);
    if (!route) return;
    const state = this.readHistory();
    if (state.__zs !== true) {
      try {
        history.replaceState({ __zs: true, depth: 0, fromApp: false } satisfies StoredHistoryState, '', location.hash);
      } catch {
        /* 某些嵌入环境不允许 replaceState，仍可正常展示直达页面 */
      }
    }
    this.lastHash = location.hash;
    this.showRoute(route, { focus: route.kind === 'search' });
  }

  private onLocationChange = (): void => {
    // 详情页再次搜索可能与最初的搜索同名，回首页需先处理历史跳转。
    if (this.returningHome) {
      this.finishHomeNavigation();
      return;
    }
    if (location.hash === this.lastHash) return;
    this.lastHash = location.hash;
    const route = parseSearchHash(location.hash);
    if (!route) {
      this.hideOverlay(false);
      return;
    }
    this.showRoute(route, { focus: route.kind === 'search' });
  };

  private onKeyDown = (event: KeyboardEvent): void => {
    if (!this.overlay) return;
    if (event.isComposing) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopImmediatePropagation();
      this.back();
      return;
    }
    const mod = event.ctrlKey || event.metaKey;
    const key = event.key.toLowerCase();
    if (mod && key === 'f') {
      event.preventDefault();
      event.stopImmediatePropagation();
      this.focusOrReturnToSearch();
      return;
    }
    if (event.key === '/' && !mod && !event.altKey) {
      const target = event.target as HTMLElement | null;
      const editing =
        !!target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable);
      if (editing) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (this.route?.kind === 'search') this.focusInputSoon();
    }
  };

  private syncBackgroundInert(): void {
    const app = document.querySelector<HTMLElement>('.app');
    if (!app) return;
    const open = !!this.overlay?.isConnected && !!this.route;
    // 兼容旧版本遗留：搜索层不再让整个应用 inert，否则全局顶栏与播放条会被一并冻结。
    if (app.inert || app.hasAttribute('inert') || app.dataset.zsScrim === '1') {
      app.removeAttribute('inert');
      app.inert = false;
      delete app.dataset.zsScrim;
    }
    // 独立类名：只表达「全屏搜索/详情页覆盖中」。顶栏搜索速览浮层仍用 is-search-open，
    // 两者不能共用，否则点一下搜索框就会把主内容与导航条一起藏掉。
    app.classList.toggle('is-search-layer-open', open);
    app.classList.toggle('is-search-away', false);
    // 只让背景主内容不可交互/不进入无障碍树；全局顶栏搜索框与底部播放条保持在层外可操作。
    const main = app.querySelector<HTMLElement>(':scope > .main');
    if (main) main.inert = open;
  }

  private syncLayerGeometry(): void {
    const layer = this.overlay;
    if (!layer || !layer.isConnected) return;
    // 搜索层必须在 .app 的层叠上下文内（z=25），全局顶栏 z=85 与播放条 z=60 才会正常浮在它上方。
    // hash 直达时搜索控制器可能比 .app 先初始化，这里一旦宿主就绪就把它挂回 .app。
    let app = layer.parentElement?.closest<HTMLElement>('.app') ?? null;
    if (!app) {
      const host = document.querySelector<HTMLElement>('.app');
      if (!host) return;
      host.append(layer);
      app = host;
    }
    const topbarEl = app.querySelector<HTMLElement>(':scope > .topbar');
    const playerEl = app.querySelector<HTMLElement>('.playerbar-wrap .playerbar, .playerbar-wrap');
    const viewport = { width: window.innerWidth, height: window.innerHeight };
    const topbarRect = topbarEl?.getBoundingClientRect();
    const playerRect = playerEl?.getBoundingClientRect();
    const bounds = computeSearchLayerBounds(
      viewport,
      { bottom: topbarRect && topbarRect.height > 0 ? topbarRect.bottom : 84 },
      { top: playerRect && playerRect.height > 0 ? playerRect.top : viewport.height - 60 },
    );
    const style = searchLayerGeometryStyle(bounds);
    layer.style.left = style.left;
    layer.style.top = style.top;
    layer.style.width = style.width;
    layer.style.height = style.height;
    layer.style.bottom = style.bottom;
    layer.style.setProperty('--zs-layer-top', style['--zs-layer-top']);
    layer.style.setProperty('--zs-layer-bottom', style['--zs-layer-bottom']);
  }

  /** 真正负责滚动的元素：搜索页是 .zs-main，歌手/歌单详情是 .zs-detail；.zs-layer 自己铺满整窗不滚动。 */
  private currentScroller(): HTMLElement | null {
    const layer = this.overlay;
    if (!layer) return null;
    return layer.querySelector<HTMLElement>(':scope > .zs-main, :scope > .zs-detail');
  }

  private onViewportResize = (): void => {
    if (!this.overlay || this.geometryFrame) return;
    this.geometryFrame = window.requestAnimationFrame(() => {
      this.geometryFrame = 0;
      this.syncLayerGeometry();
    });
  };

  private focusOrReturnToSearch(): void {
    if (this.route?.kind === 'search') {
      this.focusInputSoon();
      return;
    }
    if (!this.route) return;
    const fallback = fallbackRouteForDetail(this.route) ?? { kind: 'search', q: this.lastSearchQuery, tab: this.lastSearchTab } as SearchRoute;
    const hash = this.hashFor(fallback);
    this.replaceRoute(fallback, hash);
  }

  private ensureOverlay(): HTMLElement {
    if (this.overlay && this.overlay.isConnected) {
      this.syncLayerGeometry();
      this.syncBackgroundInert();
      return this.overlay;
    }
    const layer = h('div', 'zs-layer');
    layer.dataset.zs = 'search-experience';
    layer.tabIndex = -1;
    // 挂在软件壳 .app 内：搜索层自身铺满整窗（背景覆盖到窗口上下沿），层内滚动区为
    // 全局顶栏与播放条留出让位；全局顶栏、播放条保持原样浮在上方可见、可点。
    const app = document.querySelector<HTMLElement>('.app');
    (app ?? document.body).append(layer);
    this.overlay = layer;
    this.syncLayerGeometry();
    this.syncBackgroundInert();
    if (!app) {
      // 首屏 hash 直达：等 .app 壳创建后再把搜索层挂进去，保证全局控件始终在层上方。
      const mount = (attempt = 0): void => {
        if (!this.overlay?.isConnected || !this.route) return;
        const host = document.querySelector<HTMLElement>('.app');
        if (host) {
          if (this.overlay.parentElement !== host) host.append(this.overlay);
          this.syncLayerGeometry();
          this.syncBackgroundInert();
          return;
        }
        if (attempt < 40) window.setTimeout(() => mount(attempt + 1), 50);
      };
      mount();
    }
    return layer;
  }

  /** 让键盘/读屏焦点进入独立详情主区域（hash 直达与历史前进/后退同样生效）。 */
  private focusDetailSoon(): void {
    window.requestAnimationFrame(() => {
      if (!this.route || this.route.kind === 'search') return;
      const layer = this.overlay;
      if (!layer || !layer.isConnected) return;
      this.syncLayerGeometry();
      this.syncBackgroundInert();
      try {
        // 详情页也沿用全局顶栏搜索条：只展开、不抢走详情页的焦点。
        document.dispatchEvent(new CustomEvent('zilux:focus-global-search', { detail: { select: false, focus: false } }));
      } catch {
        /* 非浏览器环境忽略 */
      }
      try {
        layer.focus({ preventScroll: true });
      } catch {
        /* ignore */
      }
    });
  }

  /** 通知壳层收起顶栏速览搜索（经由 app.ts 的 zilux:close-search-dock 监听器恢复完整状态）。 */
  private closeQuickSearch(): void {
    try {
      document.dispatchEvent(new CustomEvent('zilux:close-search-dock'));
    } catch {
      /* 非浏览器环境忽略 */
    }
  }

  private hideOverlay(restoreFocus: boolean): void {
    const hadOverlay = !!this.overlay || !!this.route;
    if (this.overlay) {
      this.overlay.remove();
    }
    this.overlay = null;
    this.panelEl = null;
    this.route = null;
    this.syncBackgroundInert();
    this.artistDetail.status = 'idle';
    this.artistDetail.token += 1;
    this.playlistDetail.status = 'idle';
    this.playlistDetail.token += 1;
    this.resetState(this.states.songs, '');
    this.resetState(this.states.artists, '');
    this.resetState(this.states.playlists, '');
    for (const kind of SEARCH_KINDS) this.states[kind].token += 1;
    if (restoreFocus && this.opener && this.opener.isConnected && !this.opener.closest('.search-wrap')) {
      try {
        this.opener.focus({ preventScroll: true });
      } catch {
        /* 打开者可能已被移除 */
      }
    }
    this.opener = null;
    // 浮层退出时让顶栏搜索回到折叠状态；保留在详情/搜索之间的返回则不会走到这里。
    if (hadOverlay) this.closeQuickSearch();
  }

  private resetState<T>(state: KindState<T>, query: string): void {
    state.items = [];
    state.status = 'idle';
    state.error = '';
    state.moreError = '';
    state.failures = [];
    state.succeeded = [];
    state.hasMore = false;
    state.total = 0;
    state.query = query;
  }

  /** 从搜索入口打开一个干净的搜索页（顶栏提交、旧搜索入口、历史直达共用）。 */
  openSearchPage(query = '', tab: SearchKind = 'songs', source = 'all'): void {
    this.sourceFilter = typeof source === 'string' && source && source !== 'all' ? source : 'all';
    const route: SearchRoute = { kind: 'search', q: query.trim().slice(0, 100), tab };
    const hash = this.hashFor(route);
    this.closeQuickSearch();
    this.ensureOverlay();
    if (this.route) {
      // 浮层已打开：在同一条历史记录内切换到新搜索，不堆积无意义的历史。
      const state = this.readHistory();
      const next: StoredHistoryState = state.__zs
        ? { ...state }
        : { __zs: true, depth: 0, fromApp: true };
      try {
        history.replaceState(next, '', hash);
      } catch {
        /* ignore */
      }
      this.lastHash = location.hash;
      this.resetAllStates();
      this.showRoute(route, { focus: true });
      return;
    }
    this.opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    try {
      history.pushState({ __zs: true, depth: 0, fromApp: true } satisfies StoredHistoryState, '', hash);
    } catch {
      /* 非浏览器环境仍可展示 */
    }
    this.lastHash = location.hash;
    this.resetAllStates();
    this.showRoute(route, { focus: true });
  }

  private resetAllStates(): void {
    for (const kind of SEARCH_KINDS) {
      this.states[kind].token += 1;
      this.resetState(this.stateFor(kind), '');
    }
  }

  private replaceRoute(route: SearchRoute, hash: string): void {
    const state = this.readHistory();
    const next: StoredHistoryState = state.__zs
      ? { ...state }
      : { __zs: true, depth: 0, fromApp: false };
    try {
      history.replaceState(next, '', hash);
    } catch {
      /* ignore */
    }
    this.lastHash = location.hash;
    this.resetAllStates();
    this.showRoute(route, { focus: route.kind === 'search' });
  }

  /** 打开独立歌手页的统一入口（搜索、歌曲行歌手链接、外部调用共用）。 */
  openArtist(artist: ArtistTarget): boolean {
    if (!artist || typeof artist.name !== 'string' || !artist.name.trim()) return false;
    const target: ArtistTarget = { name: artist.name.trim() };
    if (artist.id !== undefined && artist.id !== null && String(artist.id).trim()) target.id = String(artist.id).trim();
    if (typeof artist.source === 'string' && artist.source.trim()) target.source = artist.source.trim();
    if (typeof artist.avatar === 'string' && artist.avatar.trim()) target.avatar = artist.avatar.trim();
    if (typeof artist.cover === 'string' && artist.cover.trim()) target.cover = artist.cover.trim();
    if (typeof artist.description === 'string' && artist.description.trim()) target.description = artist.description.trim();
    const route: SearchRoute = { kind: 'artist', target };
    this.pushDetailRoute(route);
    return true;
  }

  openPlaylistPage(playlist: PlaylistTarget | SearchPlaylist): boolean {
    if (!playlist || !playlist.id || !playlist.source) return false;
    const target: PlaylistTarget = { ...playlist };
    const route: SearchRoute = { kind: 'playlist', target };
    this.pushDetailRoute(route);
    return true;
  }

  private pushDetailRoute(route: SearchRoute): void {
    // 从速览搜索浮层点歌手/歌单时，先收起搜索弹层，避免它盖住独立详情页。
    this.closeQuickSearch();
    this.ensureOverlay();
    const state = this.readHistory();
    const hash = this.hashFor(route);
    let next: StoredHistoryState;
    if (this.route) {
      next = {
        __zs: true,
        depth: typeof state.depth === 'number' ? state.depth + 1 : 1,
        fromApp: !!state.fromApp,
      };
    } else {
      const active = document.activeElement;
      // 触发按钮位于即将隐藏的速览弹层内时不保留该焦点，避免返回后聚焦到不可见元素。
      const insideQuickDock = active instanceof Element && !!active.closest('.search-pop, .search-dock');
      this.opener = active instanceof HTMLElement && !insideQuickDock ? active : null;
      next = { __zs: true, depth: 0, fromApp: true };
    }
    try {
      history.pushState(next, '', hash);
    } catch {
      /* ignore */
    }
    this.lastHash = location.hash;
    this.showRoute(route, { resetScroll: true });
  }

  /** 返回：有真实上一页就退历史；直达详情页回对应分类搜索；直达搜索页则退出浮层。 */
  back(): void {
    if (!this.route || this.returningHome) return;
    const state = this.readHistory();
    if (state.__zs && ((typeof state.depth === 'number' && state.depth > 0) || state.fromApp)) {
      history.back();
      return;
    }
    const fallback = fallbackRouteForDetail(this.route);
    if (fallback) {
      this.replaceRoute(fallback, this.hashFor(fallback));
      return;
    }
    this.closeOverlay();
  }

  /** 彻底退出搜索浮层（直达搜索页时直接清理当前 hash）。 */
  closeOverlay(): void {
    if (!this.route) return;
    const state = this.readHistory();
    if (state.__zs && ((typeof state.depth === 'number' && state.depth > 0) || state.fromApp)) {
      history.back();
      return;
    }
    this.finishClose(true);
  }

  private finishClose(restoreFocus: boolean): void {
    if (parseSearchHash(location.hash)) {
      try {
        history.replaceState({}, '', `${location.pathname}${location.search}`);
      } catch {
        /* 宿主不允许改写地址时仍关闭浮层。 */
      }
    }
    this.lastHash = location.hash;
    this.hideOverlay(restoreFocus);
  }

  /** 一次退完搜索和详情历史；直达链接只退到本应用的首条记录。 */
  exitToHome(): void {
    if (!this.route || this.returningHome) return;
    const state = this.readHistory();
    const steps = state.__zs ? (state.depth ?? 0) + (state.fromApp ? 1 : 0) : 0;
    if (steps > 0 && steps < history.length) {
      this.returningHome = true;
      try {
        history.go(-steps);
        return;
      } catch {
        /* 受限宿主中直接清理当前搜索页。 */
      }
    }
    this.finishHomeNavigation();
  }

  private finishHomeNavigation(): void {
    this.returningHome = false;
    this.finishClose(false);
    document.dispatchEvent(new CustomEvent('zilux:search-go-home'));
  }

  closeArtistPage(): void {
    if (this.route?.kind === 'artist') this.back();
  }

  /* ------------------------------ 搜索页 ------------------------------ */

  private focusInputSoon(): void {
    window.requestAnimationFrame(() => {
      if (this.route?.kind !== 'search') return;
      this.syncLayerGeometry();
      this.syncBackgroundInert();
      try {
        // 顶栏全局搜索框是唯一输入：只请求它展开、回填并聚焦，层内不再绘制第二个搜索框。
        document.dispatchEvent(new CustomEvent('zilux:focus-global-search', { detail: { select: true } }));
      } catch {
        /* 非浏览器环境忽略 */
      }
    });
  }

  private syncGlobalSearchQuery(): void {
    try {
      document.dispatchEvent(new CustomEvent('zilux:search-query-sync', { detail: { query: this.query } }));
    } catch {
      /* 非浏览器环境忽略 */
    }
  }

  submitSearch(rawQuery: string): void {
    const query = typeof rawQuery === 'string' ? rawQuery.trim().slice(0, 100) : '';
    this.query = query;
    this.lastSearchQuery = query;
    const route: SearchRoute = { kind: 'search', q: query, tab: this.activeTab };
    const hash = this.hashFor(route);
    const state = this.readHistory();
    const next: StoredHistoryState = state.__zs ? { ...state } : { __zs: true, depth: 0, fromApp: !!this.overlay };
    try {
      history.replaceState(next, '', hash);
    } catch {
      /* ignore */
    }
    this.lastHash = location.hash;
    this.route = route;
    this.syncGlobalSearchQuery();
    this.resetAllStates();
    this.renderSearch();
    if (query) this.ensureTab(this.activeTab);
  }

  selectTab(tab: SearchKind, focusTab = false): void {
    if (!SEARCH_KINDS.includes(tab)) return;
    if (this.activeTab === tab && this.route?.kind === 'search') {
      if (focusTab) this.focusTabButton(tab);
      return;
    }
    this.activeTab = tab;
    this.lastSearchTab = tab;
    if (this.route?.kind === 'search') {
      // 输入框里已经改写但尚未提交的文字也应带进新分类，不能只切换旧结果。
      const liveInput = document.querySelector<HTMLInputElement>('.search-dock .search-dock-input');
      const typed = liveInput ? liveInput.value.trim().slice(0, 100) : this.query;
      if (typed !== this.query) {
        this.submitSearch(typed);
        this.focusTabButton(tab);
        return;
      }
      const route: SearchRoute = { kind: 'search', q: this.query, tab };
      const hash = this.hashFor(route);
      const state = this.readHistory();
      try {
        history.replaceState(state.__zs ? state : { __zs: true, depth: 0, fromApp: true }, '', hash);
      } catch {
        /* ignore */
      }
      this.lastHash = location.hash;
      this.route = route;
    }
    // 切 tab 只更新面板与 tab 状态，不重建搜索框（避免丢失查询与输入焦点）。
    this.updateTabs();
    this.renderResults();
    if (focusTab) this.focusTabButton(tab);
    this.ensureTab(tab);
  }

  private focusTabButton(tab: SearchKind): void {
    window.requestAnimationFrame(() => {
      const button = this.overlay?.querySelector<HTMLButtonElement>(`[data-zs-tab="${tab}"]`);
      button?.focus({ preventScroll: true });
    });
  }

  private stateFor(kind: SearchKind): KindState<SearchTrack | SearchArtist | SearchPlaylist> {
    return this.states[kind] as unknown as KindState<SearchTrack | SearchArtist | SearchPlaylist>;
  }

  private isCurrent(kind: SearchKind, token: number, query: string): boolean {
    const state = this.stateFor(kind);
    return state.token === token && state.query === query && this.query === query && this.route?.kind === 'search';
  }

  private applyPage<T>(state: KindState<T>, result: SearchPageResult<T>): void {
    state.items = result.items.slice();
    state.hasMore = result.hasMore;
    state.total = result.total;
    state.failures = result.failures.slice();
    state.succeeded = result.succeeded.slice();
    state.error = '';
    state.moreError = '';
    state.status = 'ready';
  }

  private ensureTab(kind: SearchKind): void {
    const state = this.stateFor(kind);
    const q = this.query;
    if (!q) {
      if (state.query !== '' || state.status !== 'idle') {
        state.token += 1;
        this.resetState(state, '');
      }
      this.renderResults();
      return;
    }
    if (state.query === q && state.status !== 'idle') return;
    state.token += 1;
    this.resetState(state, q);
    state.token += 1;
    const token = state.token;
    state.status = 'loading';
    this.renderResults();
    void this.loadTab(kind, token, q);
  }

  private async loadTab(kind: SearchKind, token: number, q: string): Promise<void> {
    const state = this.stateFor(kind);
    try {
      if (kind === 'songs') {
        const result = await searchSongs(q, { limit: SONG_PAGE, offset: 0, ...(this.apiSources() ? { sources: this.apiSources() } : {}) });
        if (!this.isCurrent(kind, token, q)) return;
        this.applyPage(this.states.songs, result);
      } else if (kind === 'artists') {
        const result = await searchArtists(q, { limit: ARTIST_PAGE, offset: 0, ...(this.apiSources() ? { sources: this.apiSources() } : {}) });
        if (!this.isCurrent(kind, token, q)) return;
        this.applyPage(this.states.artists, result);
      } else {
        const result = await searchPlaylists(q, { limit: PLAYLIST_PAGE, offset: 0, ...(this.apiSources() ? { sources: this.apiSources() } : {}) });
        if (!this.isCurrent(kind, token, q)) return;
        this.applyPage(this.states.playlists, result);
      }
    } catch (error) {
      if (!this.isCurrent(kind, token, q)) return;
      state.status = 'error';
      state.error = errorText(error);
    }
    this.updateTabs();
    this.renderResults();
  }

  loadMore(kind: SearchKind = this.activeTab): void {
    const state = this.stateFor(kind);
    const q = this.query;
    if (!q || state.query !== q || state.status !== 'ready' || !state.hasMore) return;
    const token = state.token;
    state.status = 'loading-more';
    state.moreError = '';
    this.renderResults();
    void this.loadMoreTab(kind, token, q);
  }

  private async loadMoreTab(kind: SearchKind, token: number, q: string): Promise<void> {
    const state = this.stateFor(kind);
    const offset = state.items.length;
    try {
      if (kind === 'songs') {
        const result = await searchSongs(q, { limit: SONG_PAGE, offset, ...(this.apiSources() ? { sources: this.apiSources() } : {}) });
        if (!this.isCurrent(kind, token, q)) return;
        state.items = mergeUnique(state.items as SearchTrack[], result.items, (item) => `${item.source}:${item.id || `${item.title}|${item.artist}`}`) as typeof state.items;
        state.hasMore = result.hasMore;
        state.total = result.total;
        state.failures = result.failures.slice();
      } else if (kind === 'artists') {
        const result = await searchArtists(q, { limit: ARTIST_PAGE, offset, ...(this.apiSources() ? { sources: this.apiSources() } : {}) });
        if (!this.isCurrent(kind, token, q)) return;
        state.items = mergeUnique(state.items as SearchArtist[], result.items, (item) => `${item.source}:${item.key}`) as typeof state.items;
        state.hasMore = result.hasMore;
        state.total = result.total;
        state.failures = result.failures.slice();
      } else {
        const result = await searchPlaylists(q, { limit: PLAYLIST_PAGE, offset, ...(this.apiSources() ? { sources: this.apiSources() } : {}) });
        if (!this.isCurrent(kind, token, q)) return;
        state.items = mergeUnique(state.items as SearchPlaylist[], result.items, (item) => `${item.key}`) as typeof state.items;
        state.hasMore = result.hasMore;
        state.total = result.total;
        state.failures = result.failures.slice();
      }
      state.moreError = '';
      state.status = 'ready';
    } catch (error) {
      if (!this.isCurrent(kind, token, q)) return;
      state.error = '';
      state.moreError = errorText(error);
      state.status = 'ready';
    }
    this.renderResults();
  }

  retry(kind: SearchKind = this.activeTab): void {
    const state = this.stateFor(kind);
    if (!this.query) return;
    if (state.status === 'ready' && state.moreError) {
      this.loadMore(kind);
      return;
    }
    state.token += 1;
    this.resetState(state, '');
    this.ensureTab(kind);
  }

  /* ------------------------------ 渲染搜索 ------------------------------ */

  private backButton(className: string): HTMLButtonElement {
    const back = h('button', className);
    back.type = 'button';
    back.title = '返回上一页（Esc）';
    back.setAttribute('aria-keyshortcuts', 'Escape');
    back.append(icon('arrowLeft'), h('span', '', '返回'));
    back.addEventListener('click', () => this.back());
    return back;
  }

  private renderSearch(): void {
    const layer = this.ensureOverlay();
    layer.className = 'zs-layer';
    layer.dataset.zsView = 'search';
    layer.dataset.zsOpen = '1';
    layer.setAttribute('aria-label', '搜索');
    this.panelEl = null;
    const q = this.query;

    const main = h('main', 'zs-main');
    const hero = h('section', 'zs-hero');
    const h1 = h('h1', 'zs-hero-title');
    if (q) {
      h1.title = q;
      h1.append(document.createTextNode('搜索'), h('em', 'zs-accent-text', `「${q}」`));
    } else {
      h1.append(document.createTextNode('搜索'));
    }
    const backBtn = this.backButton('zs-hero-action');
    backBtn.dataset.zsClose = '1';
    const homeBtn = h('button', 'zs-hero-action');
    homeBtn.type = 'button';
    homeBtn.dataset.zsHome = '1';
    homeBtn.title = '退出搜索并回到首页';
    homeBtn.append(icon('home'), h('span', '', '回首页'));
    homeBtn.addEventListener('click', () => this.exitToHome());
    const head = h('div', 'zs-hero-head');
    head.append(backBtn, h1, homeBtn);
    hero.append(head);
    this.panelEl = h('section', 'zs-panel');
    this.panelEl.id = 'zs-panel';
    this.panelEl.setAttribute('role', 'tabpanel');
    this.panelEl.setAttribute('aria-live', 'polite');

    const toolbar = h('div', 'zs-toolbar');
    const tablist = h('div', 'zs-tabs');
    tablist.setAttribute('role', 'tablist');
    tablist.setAttribute('aria-label', '搜索分类');
    for (const kind of SEARCH_KINDS) {
      const meta = TAB_META[kind];
      const button = h('button', 'zs-tab');
      button.type = 'button';
      button.dataset.zsTab = kind;
      button.id = `zs-tab-${kind}`;
      button.setAttribute('role', 'tab');
      button.setAttribute('aria-controls', 'zs-panel');
      button.append(
        h('span', 'zs-tab-label', meta.label),
        h('span', 'zs-tab-count', ''),
      );
      button.addEventListener('click', () => this.selectTab(kind));
      tablist.append(button);
    }
    tablist.addEventListener('keydown', (event) => {
      const keys = ['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp', 'Home', 'End'];
      if (!keys.includes(event.key)) return;
      event.preventDefault();
      event.stopPropagation();
      const current = SEARCH_KINDS.indexOf(this.activeTab);
      let next = current;
      if (event.key === 'ArrowRight' || event.key === 'ArrowDown') next = (current + 1) % SEARCH_KINDS.length;
      else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') next = (current - 1 + SEARCH_KINDS.length) % SEARCH_KINDS.length;
      else if (event.key === 'Home') next = 0;
      else if (event.key === 'End') next = SEARCH_KINDS.length - 1;
      this.selectTab(SEARCH_KINDS[next], true);
    });
    const sources = searchableSources();
    const toolbarNote = h('div', 'zs-toolbar-note');
    const filterLabel = this.sourceFilter === 'all' ? '' : sourceLabelFor(this.sourceFilter);
    toolbarNote.append(
      h('i', 'zs-live-dot'),
      h('span', '', filterLabel ? `仅搜索 ${filterLabel}` : `${sources.length} 个已启用来源`),
    );
    if (filterLabel) toolbarNote.classList.add('is-filtered');
    toolbar.append(tablist, toolbarNote);
    hero.append(toolbar);
    main.append(hero, this.panelEl);
    layer.replaceChildren(main);
    main.scrollTop = 0;
    this.updateTabs();
    this.renderResults();
  }

  private updateTabs(): void {
    if (!this.overlay) return;
    for (const kind of SEARCH_KINDS) {
      const button = this.overlay.querySelector<HTMLButtonElement>(`[data-zs-tab="${kind}"]`);
      if (!button) continue;
      const active = kind === this.activeTab;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-selected', active ? 'true' : 'false');
      button.tabIndex = active ? 0 : -1;
      const state = this.stateFor(kind);
      const count = button.querySelector<HTMLElement>('.zs-tab-count');
      if (!count) continue;
      if (!this.query) count.textContent = '';
      else if (state.status === 'loading') count.textContent = '···';
      else if (state.status === 'error') count.textContent = '—';
      else if (state.status === 'ready' || state.status === 'loading-more') count.textContent = formatCount(state.total);
      else count.textContent = '';
    }
  }

  private renderResults(): void {
    if (!this.overlay || !this.panelEl || this.route?.kind !== 'search') return;
    const kind = this.activeTab;
    const state = this.stateFor(kind);
    const panel = this.panelEl;
    panel.dataset.zsKind = kind;
    panel.setAttribute('aria-labelledby', `zs-tab-${kind}`);
    const fragment = document.createDocumentFragment();
    if (!this.query) {
      fragment.append(this.buildCuePanel());
    } else if (state.query !== this.query || state.status === 'idle') {
      fragment.append(this.buildLoading(kind));
    } else if (state.status === 'loading') {
      fragment.append(this.buildLoading(kind));
    } else if (state.status === 'error') {
      fragment.append(
        this.buildError(
          `${TAB_META[kind].label}搜索遇到点问题`,
          state.error || '数据源暂时不可用，请稍后再试。',
          () => this.retry(kind),
        ),
      );
    } else {
      fragment.append(this.buildReady(kind, state));
    }
    panel.replaceChildren(fragment);
  }

  private buildCuePanel(): HTMLElement {
    const wrap = h('div', 'zs-cue');
    wrap.append(h('p', 'zs-cue-empty', '在顶部搜索框输入关键词，即可搜索歌曲、歌手或歌单。'));
    return wrap;
  }

  private buildLoading(kind: SearchKind): HTMLElement {
    const wrap = h('div', 'zs-loading');
    wrap.setAttribute('role', 'status');
    wrap.setAttribute('aria-busy', 'true');
    const label = h('div', 'zs-loading-label');
    label.append(h('span', 'zs-spinner'), document.createTextNode(`正在搜索${TAB_META[kind].label}…`));
    wrap.append(label);
    const skeleton = h('div', `zs-skeleton-wrap zs-skeleton-${kind}`);
    const count = kind === 'songs' ? 5 : kind === 'artists' ? 4 : 6;
    for (let index = 0; index < count; index += 1) {
      const item = h('div', 'zs-skeleton-item');
      if (kind === 'songs') {
        item.append(h('i', 'zs-sk zs-sk-round'), h('i', 'zs-sk zs-sk-title'), h('i', 'zs-sk zs-sk-sub'), h('i', 'zs-sk zs-sk-pill'));
      } else if (kind === 'artists') {
        item.append(h('i', 'zs-sk zs-sk-avatar'), h('div', 'zs-sk-stack', ''));
        item.lastElementChild?.append(h('i', 'zs-sk zs-sk-title'), h('i', 'zs-sk zs-sk-sub'));
      } else {
        item.append(h('i', 'zs-sk zs-sk-cover'), h('i', 'zs-sk zs-sk-title'), h('i', 'zs-sk zs-sk-sub'));
      }
      skeleton.append(item);
    }
    wrap.append(skeleton);
    return wrap;
  }

  private buildError(title: string, message: string, retry: () => void): HTMLElement {
    const state = h('div', 'zs-state zs-state-error');
    state.setAttribute('role', 'alert');
    const badge = h('div', 'zs-state-icon');
    badge.append(icon('warning'));
    state.append(badge, h('h2', '', title), h('p', '', message));
    const btn = h('button', 'zs-btn zs-btn-primary');
    btn.type = 'button';
    btn.append(icon('retry'), document.createTextNode('重新加载'));
    btn.addEventListener('click', retry);
    state.append(btn);
    return state;
  }

  private buildEmpty(kind: SearchKind): HTMLElement {
    const state = h('div', 'zs-state zs-state-empty');
    const badge = h('div', 'zs-state-icon');
    badge.append(icon(kind === 'songs' ? 'music' : kind === 'artists' ? 'mic' : 'list'));
    const title = h('h2', '', `暂时没有找到与「${this.query}」相关的${TAB_META[kind].label}`);
    const tip = h(
      'p',
      '',
      kind === 'songs'
        ? '试试更短的关键词，或检查歌手名、歌曲名是否有错别字。也可以切到歌手分类找找看。'
        : kind === 'artists'
          ? '当前来源的曲目里没有匹配到这位歌手。换一个更完整的名字，或切换到歌曲重新搜索。'
          : '歌单分类目前从公开歌单广场按标题、创建者和标签匹配。试试更宽泛的主题词，例如「华语」「夜晚」「摇滚」。',
    );
    const actions = h('div', 'zs-state-actions');
    const edit = h('button', 'zs-btn zs-btn-primary');
    edit.type = 'button';
    edit.append(icon('search'), document.createTextNode('换个关键词'));
    edit.addEventListener('click', () => this.focusInputSoon());
    actions.append(edit);
    const altKind: SearchKind | null = kind === 'songs' ? 'artists' : kind === 'artists' ? 'songs' : null;
    if (altKind) {
      const alt = h('button', 'zs-btn zs-btn-ghost');
      alt.type = 'button';
      alt.append(document.createTextNode(`改为搜索${TAB_META[altKind].label}`), icon('arrowRight'));
      alt.addEventListener('click', () => this.selectTab(altKind));
      actions.append(alt);
    }
    state.append(badge, title, tip, actions);
    return state;
  }

  private buildReady(kind: SearchKind, state: KindState<SearchTrack | SearchArtist | SearchPlaylist>): HTMLElement {
    const wrap = h('div', 'zs-results');
    const meta = TAB_META[kind];
    const head = h('div', 'zs-results-head');
    const left = h('div', 'zs-results-summary');
    left.append(h('strong', '', meta.label), h('span', '', `共 ${formatCount(state.total)} ${KIND_UNIT[kind]}`));
    const right = h('div', 'zs-results-origin');
    const sourceNames = state.succeeded.slice(0, 3).map(sourceLabelFor).join(' · ');
    right.append(h('i', 'zs-origin-dot'), h('span', '', sourceNames || '多来源聚合'));
    head.append(left, right);
    wrap.append(head);
    const notice = failureNotice(state.failures);
    if (notice) wrap.append(notice);
    if (state.items.length === 0) {
      wrap.append(this.buildEmpty(kind));
      return wrap;
    }
    if (kind === 'songs') {
      const list = h('div', 'zs-song-list');
      list.setAttribute('role', 'list');
      list.setAttribute('aria-label', '歌曲搜索结果');
      const songs = state.items as SearchTrack[];
      songs.forEach((track, index) => list.append(this.buildSongRow(track, index, songs)));
      wrap.append(list);
    } else if (kind === 'artists') {
      const grid = h('div', 'zs-artist-grid');
      const artists = state.items as SearchArtist[];
      artists.forEach((artist, index) => grid.append(this.buildArtistCard(artist, index)));
      wrap.append(grid);
    } else {
      const grid = h('div', 'zs-playlist-grid');
      const playlists = state.items as SearchPlaylist[];
      playlists.forEach((playlist, index) => grid.append(this.buildPlaylistCard(playlist, index)));
      wrap.append(grid);
    }
    wrap.append(this.buildFooter(kind, state));
    return wrap;
  }

  private buildFooter(kind: SearchKind, state: KindState<SearchTrack | SearchArtist | SearchPlaylist>): HTMLElement {
    const footer = h('div', 'zs-results-footer');
    if (state.hasMore) {
      if (state.moreError) {
        const error = h('div', 'zs-more-error');
        error.setAttribute('role', 'alert');
        error.append(icon('warning'), document.createTextNode(`加载更多失败：${state.moreError}`));
        footer.append(error);
      }
      const btn = h('button', 'zs-more-btn');
      btn.type = 'button';
      btn.dataset.zsMore = kind;
      if (state.status === 'loading-more') {
        btn.disabled = true;
        btn.append(h('span', 'zs-spinner zs-spinner-sm'), document.createTextNode('正在加载更多…'));
      } else {
        btn.append(
          icon(state.moreError ? 'retry' : 'arrowDown'),
          document.createTextNode(state.moreError ? `重试加载更多${TAB_META[kind].label}` : `加载更多${TAB_META[kind].label}`),
        );
      }
      btn.addEventListener('click', () => this.loadMore(kind));
      footer.append(btn);
    } else {
      const end = h('div', 'zs-end');
      end.append(h('span', 'zs-end-line'), h('span', '', `已展示全部 ${formatCount(state.total)} ${KIND_UNIT[kind]}`), h('span', 'zs-end-line'));
      footer.append(end);
    }
    return footer;
  }

  private buildSongRow(track: SearchTrack, index: number, list: SearchTrack[]): HTMLElement {
    const row = h('article', 'zs-song');
    row.setAttribute('role', 'listitem');
    row.dataset.zsTrack = `${track.source}:${track.id}`;
    row.dataset.playable = track.playable === false ? '0' : '1';

    const play = h('button', 'zs-song-play');
    play.type = 'button';
    play.title = `播放 ${track.title}`;
    play.setAttribute('aria-label', `播放 ${track.title} - ${track.artist || ''}`);
    play.append(
      h('span', 'zs-song-num', String(index + 1).padStart(2, '0')),
      icon('play', 'zs-song-playicon'),
      h('span', 'zs-eq', ''),
    );
    play.addEventListener('click', () => playFromList(list, index));
    row.append(play);

    const art = artBox('zs-art--sm', track.cover, track.title);
    row.append(art);

    const main = h('div', 'zs-song-main');
    const titleLine = h('div', 'zs-song-titleline');
    const titleBtn = h('button', 'zs-song-title', track.title || '未命名歌曲');
    titleBtn.type = 'button';
    titleBtn.title = track.title;
    titleBtn.addEventListener('click', () => playFromList(list, index));
    titleLine.append(titleBtn);
    titleLine.append(sourceChip(track.source, true));
    if (track.vip === true) titleLine.append(h('span', 'zs-vip-tag', 'VIP'));
    if (track.playable === false) titleLine.append(h('span', 'zs-unplayable-tag', '暂无音源'));
    main.append(titleLine);
    // 多歌手逐个可点：复用 artistLinksView 的统一按钮（它内部调用 openArtistPage）。
    try {
      const artists = artistLine('div', 'zs-song-artists', track as never);
      main.append(artists);
    } catch {
      const plain = h('div', 'zs-song-artists zs-song-artists--plain');
      (track.artists ?? []).forEach((ref, refIndex) => {
        if (refIndex > 0) plain.append(h('span', 'artist-sep', ' / '));
        const btn = h('button', 'artist-link', ref.name);
        btn.type = 'button';
        btn.addEventListener('click', (event) => {
          event.stopPropagation();
          this.openArtist(ref);
        });
        plain.append(btn);
      });
      main.append(plain);
    }
    row.append(main);

    const album = h('div', 'zs-song-album');
    album.textContent = track.album || '未知专辑';
    album.title = track.album || '';
    row.append(album);
    row.append(h('span', 'zs-song-duration', formatDuration(track.durationMs)));

    const add = h('button', 'zs-song-add');
    add.type = 'button';
    add.title = '加入播放队列';
    add.setAttribute('aria-label', `把 ${track.title} 加入播放队列`);
    add.append(icon('plus'));
    add.addEventListener('click', () => addTrackToQueue(track));
    row.append(add);
    return row;
  }

  private buildArtistCard(artist: SearchArtist, index: number): HTMLButtonElement {
    const card = h('button', 'zs-artist-card');
    card.type = 'button';
    card.dataset.zsArtist = artist.key;
    card.dataset.artistName = artist.name;
    card.dataset.artistSource = artist.source;
    if (artist.id) card.dataset.artistId = artist.id;
    card.setAttribute('aria-label', `打开歌手 ${artist.name} 的主页`);
    card.append(h('span', 'zs-card-index', String(index + 1).padStart(2, '0')));
    const portrait = h('div', 'zs-artist-portrait');
    portrait.append(artBox('zs-art--portrait', artist.avatar || artist.cover, artist.name));
    card.append(portrait);
    const info = h('div', 'zs-artist-info');
    const name = h('h3', 'zs-artist-name', artist.name);
    const desc = h(
      'p',
      'zs-artist-desc',
      artist.description || `在 ${Math.max(1, artist.trackCount)} 首相关歌曲中被发现`,
    );
    const foot = h('div', 'zs-artist-foot');
    const sourceWrap = h('span', 'zs-artist-sources');
    for (const source of artist.sources.slice(0, 3)) sourceWrap.append(sourceChip(source, true));
    const arrow = h('span', 'zs-artist-go');
    arrow.append(icon('arrowUpRight'));
    foot.append(sourceWrap, arrow);
    info.append(name, desc, foot);
    card.append(info);
    card.addEventListener('click', () => {
      this.openArtist({ name: artist.name, id: artist.id || undefined, source: artist.source || undefined, avatar: artist.avatar || undefined, cover: artist.cover || undefined });
    });
    return card;
  }

  private buildPlaylistCard(playlist: SearchPlaylist, index: number): HTMLButtonElement {
    const card = h('button', 'zs-playlist-card');
    card.type = 'button';
    card.dataset.zsPlaylist = playlist.key;
    card.dataset.playlistSource = playlist.source;
    card.dataset.playlistId = playlist.id;
    card.setAttribute('aria-label', `打开歌单 ${playlist.title}`);
    const cover = h('div', 'zs-playlist-cover-wrap');
    cover.append(artBox('zs-art--cover', playlist.cover, playlist.title));
    cover.append(h('span', 'zs-card-index', String(index + 1).padStart(2, '0')));
    const hoverPlay = h('span', 'zs-playlist-hoverplay');
    hoverPlay.setAttribute('aria-hidden', 'true');
    hoverPlay.append(icon('play'));
    cover.append(hoverPlay);
    const count = h('span', 'zs-playlist-count');
    count.append(icon('headphones'), document.createTextNode(`${formatCount(playlist.trackCount)} 首`));
    cover.append(count);
    const info = h('div', 'zs-playlist-info');
    const title = h('h3', 'zs-playlist-title', playlist.title);
    title.title = playlist.title;
    info.append(title, h('p', 'zs-playlist-creator', `by ${playlist.creator || '未知创建者'}`));
    const foot = h('div', 'zs-playlist-foot');
    foot.append(sourceChip(playlist.source, true));
    if (playlist.playCount > 0) foot.append(h('span', 'zs-playlist-plays', `${formatCount(playlist.playCount)} 次播放`));
    info.append(foot);
    card.append(cover, info);
    card.addEventListener('click', () => {
      this.openPlaylistPage(playlist);
    });
    return card;
  }

  /* --------------------------- 歌手独立详情页 --------------------------- */

  /** 歌单仍沿用标题行内的轻量返回按钮。 */
  private detailBackButton(): HTMLButtonElement {
    const back = this.backButton('zs-detail-back');
    back.dataset.zsBack = '1';
    return back;
  }

  private renderArtist(target: ArtistTarget): void {
    const layer = this.ensureOverlay();
    layer.className = 'zs-layer zs-layer-detail';
    layer.dataset.zsView = 'artist';
    layer.dataset.zsOpen = '1';
    layer.setAttribute('aria-label', `歌手 ${target.name}`);
    const body = h('main', 'zs-detail zs-artist-detail');
    const nav = h('div', 'zs-artist-nav');
    const back = this.backButton('zs-hero-action');
    back.dataset.zsBack = '1';
    nav.append(back);
    body.append(nav);
    layer.replaceChildren(body);
    const key = `artist:${target.source ?? ''}:${target.id ?? ''}:${target.name}`;
    if (this.artistDetail.targetKey !== key || this.artistDetail.status === 'idle') {
      this.artistDetail.token += 1;
      const token = this.artistDetail.token;
      this.artistDetail = { status: 'loading', data: null, error: '', targetKey: key, token };
      void this.loadArtistDetail(target, key, token);
    }
    this.renderArtistContent(target, body);
  }

  private async loadArtistDetail(target: ArtistTarget, key: string, token: number): Promise<void> {
    try {
      const detail = await fetchArtistDetail(target);
      if (this.artistDetail.token !== token || this.route?.kind !== 'artist') return;
      const currentKey = `artist:${this.route.target.source ?? ''}:${this.route.target.id ?? ''}:${this.route.target.name}`;
      if (currentKey !== key) return;
      this.artistDetail = { status: 'ready', data: detail, error: '', targetKey: key, token };
    } catch (error) {
      if (this.artistDetail.token !== token || this.route?.kind !== 'artist') return;
      const currentKey = `artist:${this.route.target.source ?? ''}:${this.route.target.id ?? ''}:${this.route.target.name}`;
      if (currentKey !== key) return;
      this.artistDetail = { status: 'error', data: null, error: errorText(error), targetKey: key, token };
    }
    const body = this.overlay?.querySelector<HTMLElement>('.zs-artist-detail');
    if (this.route?.kind === 'artist' && body) this.renderArtistContent(this.route.target, body);
  }

  private renderArtistContent(target: ArtistTarget, body: HTMLElement): void {
    body.querySelector(':scope > .zs-detail-loading')?.remove();
    const state = this.artistDetail;
    if (state.status === 'loading' || state.status === 'idle') {
      body.append(this.buildDetailLoading('歌手主页', '正在加载热门歌曲与专辑…'));
    } else if (state.status === 'error' || !state.data) {
      const error = this.buildError('歌手主页加载失败', state.error || '暂时无法获取这位歌手的信息，请稍后再试。', () => {
        const route = this.route;
        if (route?.kind !== 'artist') return;
        this.artistDetail.status = 'idle';
        this.renderArtist(route.target);
      });
      body.append(error);
    } else {
      body.append(this.buildArtistDetail(state.data, target));
    }
  }

  private buildDetailLoading(title: string, message: string): HTMLElement {
    const wrap = h('div', 'zs-detail-loading');
    wrap.setAttribute('role', 'status');
    wrap.setAttribute('aria-busy', 'true');
    const label = h('div', 'zs-loading-label');
    label.append(h('span', 'zs-spinner'), document.createTextNode(`${title} · ${message}`));
    const hero = h('div', 'zs-detail-loading-hero');
    hero.append(h('i', 'zs-sk zs-sk-hero-art'), h('div', 'zs-sk-stack'));
    hero.lastElementChild?.append(h('i', 'zs-sk zs-sk-eyebrow'), h('i', 'zs-sk zs-sk-hero-title'), h('i', 'zs-sk zs-sk-title'), h('i', 'zs-sk zs-sk-sub'), h('i', 'zs-sk zs-sk-pill'));
    wrap.append(label, hero);
    const lines = h('div', 'zs-skeleton-wrap zs-skeleton-songs');
    for (let index = 0; index < 4; index += 1) {
      const item = h('div', 'zs-skeleton-item');
      item.append(h('i', 'zs-sk zs-sk-round'), h('i', 'zs-sk zs-sk-title'), h('i', 'zs-sk zs-sk-sub'));
      lines.append(item);
    }
    wrap.append(lines);
    return wrap;
  }

  private buildArtistDetail(detail: ArtistDetail, target: ArtistTarget): HTMLElement {
    const wrap = h('div', 'zs-detail-content');
    const avatar = detail.avatar || detail.cover || target.avatar || target.cover || '';
    const hero = h('section', 'zs-artist-hero');
    const portrait = h('div', 'zs-detail-portrait-wrap');
    portrait.append(artBox('zs-art--detail-portrait', avatar, detail.name));
    const copy = h('div', 'zs-detail-copy');
    const name = h('h1', 'zs-detail-title', detail.name);
    const description = h(
      'p',
      'zs-detail-desc',
      detail.description || '暂无简介',
    );
    const meta = h('div', 'zs-detail-meta');
    const hotCount = h('span', 'zs-meta-item');
    hotCount.append(h('strong', '', String(detail.hotTracks.length)), document.createTextNode(' 首热门歌曲'));
    const albumCount = h('span', 'zs-meta-item');
    albumCount.append(h('strong', '', String(detail.albums.length)), document.createTextNode(' 张专辑'));
    meta.append(hotCount, h('i', 'zs-meta-dot'), albumCount);
    sourceChip(detail.source);
    meta.append(sourceChip(detail.source));
    const actions = h('div', 'zs-detail-actions');
    const playBtn = h('button', 'zs-btn zs-btn-primary zs-btn-lg');
    playBtn.type = 'button';
    playBtn.dataset.zsAction = 'play-artist';
    playBtn.append(icon('play'), document.createTextNode('播放热门'));
    playBtn.disabled = playableTracks(detail.hotTracks).length === 0;
    playBtn.addEventListener('click', () => playFromList(detail.hotTracks, 0));
    actions.append(playBtn);
    copy.append(name, description, meta, actions);
    hero.append(portrait, copy);
    wrap.append(hero);

    const songsSection = h('section', 'zs-detail-section');
    const songsHead = h('header', 'zs-section-head');
    const songsTitle = h('div', 'zs-section-title');
    songsTitle.append(h('span', 'zs-section-index', '01'), h('h2', '', '热门歌曲'), h('span', 'zs-section-count', `${detail.hotTracks.length} 首`));
    songsHead.append(songsTitle);
    songsSection.append(songsHead);
    if (detail.hotTracks.length > 0) {
      const list = h('div', 'zs-song-list zs-song-list--detail');
      list.setAttribute('role', 'list');
      list.setAttribute('aria-label', `${detail.name} 的热门歌曲`);
      detail.hotTracks.forEach((track, index) => list.append(this.buildSongRow(track, index, detail.hotTracks)));
      songsSection.append(list);
    } else {
      songsSection.append(this.buildInlineEmpty('music', '暂时没有可展示的热门歌曲', '这位歌手在公开来源中还没有可播放的热门曲目。'));
    }
    wrap.append(songsSection);

    const albumsSection = h('section', 'zs-detail-section');
    const albumsHead = h('header', 'zs-section-head');
    const albumsTitle = h('div', 'zs-section-title');
    albumsTitle.append(h('span', 'zs-section-index', '02'), h('h2', '', '专辑'), h('span', 'zs-section-count', `${detail.albums.length} 张`));
    albumsHead.append(albumsTitle);
    albumsSection.append(albumsHead);
    if (detail.albums.length > 0) {
      const grid = h('div', 'zs-album-grid');
      detail.albums.forEach((album) => {
        const card = h('article', 'zs-album-card');
        card.append(artBox('zs-art--album', album.cover, album.title));
        const info = h('div', 'zs-album-info');
        info.append(h('h3', 'zs-album-title', album.title));
        const sub = [album.year, album.count > 0 ? `${album.count} 首` : ''].filter(Boolean).join(' · ') || '专辑';
        info.append(h('p', 'zs-album-sub', sub));
        card.append(info);
        grid.append(card);
      });
      albumsSection.append(grid);
    } else {
      albumsSection.append(this.buildInlineEmpty('disc', '暂未收录专辑信息', '当前来源没有返回这位歌手的专辑列表。'));
    }
    wrap.append(albumsSection);
    return wrap;
  }

  private buildInlineEmpty(iconName: string, title: string, desc: string): HTMLElement {
    const empty = h('div', 'zs-inline-empty');
    const badge = h('div', 'zs-inline-empty-icon');
    badge.append(icon(iconName));
    const copy = h('div', '');
    copy.append(h('h3', '', title), h('p', '', desc));
    empty.append(badge, copy);
    return empty;
  }

  /* --------------------------- 歌单独立详情页 --------------------------- */

  private renderPlaylist(target: PlaylistTarget): void {
    const layer = this.ensureOverlay();
    layer.className = 'zs-layer zs-layer-detail';
    layer.dataset.zsView = 'playlist';
    layer.dataset.zsOpen = '1';
    layer.setAttribute('aria-label', `歌单 ${target.title || ''}`);
    const key = `playlist:${target.source}:${target.id}`;
    if (this.playlistDetail.targetKey !== key || this.playlistDetail.status === 'idle') {
      this.playlistDetail.token += 1;
      const token = this.playlistDetail.token;
      this.playlistDetail = {
        status: 'loading',
        data: null,
        error: '',
        targetKey: key,
        token,
        loadingMore: false,
        moreError: '',
      };
      void this.loadPlaylistDetail(target, key, token);
    }
    this.renderPlaylistContent(target, layer);
  }

  private async loadPlaylistDetail(target: PlaylistTarget, key: string, token: number): Promise<void> {
    try {
      const detail = await fetchPlaylistDetail(target, { offset: 0, limit: PLAYLIST_DETAIL_PAGE });
      if (this.playlistDetail.token !== token || this.route?.kind !== 'playlist') return;
      if (`playlist:${this.route.target.source}:${this.route.target.id}` !== key) return;
      this.playlistDetail = {
        status: 'ready',
        data: detail,
        error: '',
        targetKey: key,
        token,
        loadingMore: false,
        moreError: '',
      };
    } catch (error) {
      if (this.playlistDetail.token !== token || this.route?.kind !== 'playlist') return;
      if (`playlist:${this.route.target.source}:${this.route.target.id}` !== key) return;
      this.playlistDetail = {
        status: 'error',
        data: null,
        error: errorText(error),
        targetKey: key,
        token,
        loadingMore: false,
        moreError: '',
      };
    }
    if (this.route?.kind === 'playlist') this.renderPlaylistContent(this.route.target, this.overlay ?? this.ensureOverlay());
  }

  private renderPlaylistContent(target: PlaylistTarget, layer: HTMLElement): void {
    layer.replaceChildren();
    const body = h('main', 'zs-detail zs-playlist-detail');
    const state = this.playlistDetail;
    if (state.status === 'loading' || state.status === 'idle') {
      const loading = this.buildDetailLoading('歌单', '正在整理曲目…');
      const stateRow = h('div', 'zs-detail-state-row');
      stateRow.append(this.detailBackButton());
      loading.prepend(stateRow);
      body.append(loading);
    } else if (state.status === 'error' || !state.data) {
      body.append(
        this.buildError('歌单加载失败', state.error || '暂时无法获取这个歌单，请稍后再试。', () => {
          const route = this.route;
          if (route?.kind !== 'playlist') return;
          this.playlistDetail.status = 'idle';
          this.renderPlaylist(route.target);
        }),
      );
      const backWrap = h('div', 'zs-state-actions zs-state-actions-center');
      backWrap.append(this.detailBackButton());
      body.append(backWrap);
    } else {
      body.append(this.buildPlaylistDetail(state.data, target));
    }
    layer.append(body);
  }

  private buildPlaylistDetail(detail: PlaylistDetail, target: PlaylistTarget): HTMLElement {
    const wrap = h('div', 'zs-detail-content');
    const coverUrl = detail.cover || target.cover || '';
    const hero = h('section', 'zs-playlist-hero');
    const coverWrap = h('div', 'zs-playlist-detail-cover');
    coverWrap.append(artBox('zs-art--detail-cover', coverUrl, detail.title));
    const copy = h('div', 'zs-detail-copy');
    const title = h('h1', 'zs-detail-title', detail.title);
    const titleRow = h('div', 'zs-detail-title-row');
    titleRow.append(title, this.detailBackButton());
    const desc = h('p', 'zs-detail-desc', detail.description || '暂无简介');
    const meta = h('div', 'zs-detail-meta');
    const creator = h('span', 'zs-meta-item zs-meta-creator');
    creator.append(h('strong', '', `by ${detail.creator || '未知创建者'}`));
    const count = h('span', 'zs-meta-item');
    count.append(h('strong', '', String(detail.trackCount || detail.tracks.length)), document.createTextNode(' 首歌曲'));
    meta.append(creator, h('i', 'zs-meta-dot'), count);
    if (detail.playCount > 0) {
      meta.append(h('i', 'zs-meta-dot'));
      const plays = h('span', 'zs-meta-item');
      plays.append(h('strong', '', formatCount(detail.playCount)), document.createTextNode(' 次播放'));
      meta.append(plays);
    }
    const tagsWrap = h('div', 'zs-detail-tags');
    tagsWrap.append(sourceChip(detail.source));
    detail.tags.slice(0, 5).forEach((tag) => tagsWrap.append(h('span', 'zs-tag', `# ${tag}`)));
    meta.append(tagsWrap);
    const actions = h('div', 'zs-detail-actions');
    const playAll = h('button', 'zs-btn zs-btn-primary zs-btn-lg');
    playAll.type = 'button';
    playAll.dataset.zsAction = 'play-playlist';
    playAll.append(icon('play'), document.createTextNode('播放全部'));
    playAll.disabled = playableTracks(detail.tracks).length === 0;
    playAll.addEventListener('click', () => playFromList(detail.tracks, 0));
    actions.append(playAll);
    copy.append(titleRow, desc, meta, actions);
    hero.append(coverWrap, copy);
    wrap.append(hero);

    const tracksSection = h('section', 'zs-detail-section');
    const head = h('header', 'zs-section-head');
    const titleWrap = h('div', 'zs-section-title');
    titleWrap.append(h('span', 'zs-section-index', '01'), h('h2', '', '歌曲列表'), h('span', 'zs-section-count', `${detail.tracks.length} 首已加载`));
    head.append(titleWrap);
    tracksSection.append(head);
    if (detail.tracks.length === 0) {
      tracksSection.append(this.buildInlineEmpty('music', '这个歌单暂时没有歌曲', '换一个歌单看看，或稍后重试。'));
    } else {
      const list = h('div', 'zs-song-list zs-song-list--detail');
      list.setAttribute('role', 'list');
      list.setAttribute('aria-label', `${detail.title} 的歌曲列表`);
      detail.tracks.forEach((track, index) => list.append(this.buildSongRow(track, index, detail.tracks)));
      tracksSection.append(list);
      const foot = h('div', 'zs-results-footer');
      if (this.playlistDetail.moreError) {
        const error = h('div', 'zs-more-error');
        error.setAttribute('role', 'alert');
        error.append(icon('warning'), document.createTextNode(`加载更多失败：${this.playlistDetail.moreError}`));
        foot.append(error);
      }
      if (detail.hasMore) {
        const more = h('button', 'zs-more-btn');
        more.type = 'button';
        more.dataset.zsMore = 'playlist-detail';
        more.disabled = this.playlistDetail.loadingMore;
        if (this.playlistDetail.loadingMore) more.append(h('span', 'zs-spinner zs-spinner-sm'), document.createTextNode('正在加载更多…'));
        else more.append(icon('arrowDown'), document.createTextNode('加载更多歌曲'));
        more.addEventListener('click', () => this.loadMorePlaylist());
        foot.append(more);
      } else {
        const end = h('div', 'zs-end');
        end.append(h('span', 'zs-end-line'), h('span', '', `已展示全部 ${detail.tracks.length} 首歌曲`), h('span', 'zs-end-line'));
        foot.append(end);
      }
      tracksSection.append(foot);
    }
    wrap.append(tracksSection);
    return wrap;
  }

  private async loadMorePlaylist(): Promise<void> {
    const route = this.route;
    const state = this.playlistDetail;
    if (route?.kind !== 'playlist' || state.status !== 'ready' || !state.data || !state.data.hasMore || state.loadingMore) return;
    const token = state.token;
    const key = state.targetKey;
    const data = state.data;
    state.loadingMore = true;
    state.moreError = '';
    const keepScrollTop = this.currentScroller()?.scrollTop ?? 0;
    this.renderPlaylistContent(route.target, this.overlay ?? this.ensureOverlay());
    const scrollerAfterRender = this.currentScroller();
    if (scrollerAfterRender) scrollerAfterRender.scrollTop = keepScrollTop;
    try {
      const next = await fetchPlaylistDetail(route.target, { offset: data.tracks.length, limit: PLAYLIST_DETAIL_PAGE });
      if (this.playlistDetail.token !== token || this.route?.kind !== 'playlist' || this.playlistDetail.targetKey !== key) return;
      data.tracks = mergeUnique(data.tracks, next.tracks, (item) => `${item.source}:${item.id || `${item.title}|${item.artist}`}`);
      data.hasMore = next.hasMore;
      data.trackCount = next.trackCount || data.trackCount;
      this.playlistDetail.loadingMore = false;
      this.playlistDetail.moreError = '';
    } catch (error) {
      if (this.playlistDetail.token !== token || this.route?.kind !== 'playlist' || this.playlistDetail.targetKey !== key) return;
      this.playlistDetail.loadingMore = false;
      this.playlistDetail.moreError = errorText(error);
    }
    if (this.route?.kind === 'playlist' && this.overlay) {
      this.renderPlaylistContent(this.route.target, this.overlay);
      const scroller = this.currentScroller();
      if (scroller) scroller.scrollTop = keepScrollTop;
    }
  }
}

/** 全局单例：搜索浮层、歌手页与歌单页共用同一份状态机和历史记录。 */
export const searchController = new SearchController();

/** 供主应用（顶栏搜索提交 / 搜索按钮 / main.ts 快捷键）调用的入口。 */
export function openSearchPage(query = '', tab: SearchKind = 'songs', source = 'all'): void {
  searchController.openSearchPage(query, tab, source);
}

export function isSearchOverlayOpen(): boolean {
  return searchController.isOverlayOpen();
}
