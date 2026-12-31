/**
 * 「场景歌单」页 · 视图层：把 sceneBoardModel 的纯数据排成一份「收听小报」。
 *
 * 视觉语言沿用首页的「印刷纸卡」（responsive-layout.css 的 daily-card）：
 * 报头 + 数字账条 + 四张各带专色的编辑纸卡（栏目签斜切、半调网点、同心声纹、
 * 右上排线、画格封面、衬线页码）。四张卡片的专色就是首页四类卡片用过的
 * 青绿 / 玫瑰 / 灰蓝 / 淡紫；深色主题按首页同样的规则换成深纸面与浅墨色。
 *
 * 只负责本页 DOM；排序口径全部在 sceneBoardModel.ts，测试直接测那一层。
 */
import '../styles/scene-board.css';
import { h, icon, toast } from './dom';
import { onlineArtwork } from '../online/artwork';
import { createSmartPlaylist } from './smartPlaylists';
import { onPlayer, playerState } from './player';
import type { OnlineTrack } from '../online/types';
import {
  buildSceneBoard,
  columnPlaylistName,
  formatAgo,
  formatFullDate,
  formatListenDuration,
  formatPlays,
  MAX_TRACKS_PER_COLUMN,
  queueOfArtistColumn,
  queueOfTrackColumn,
  type SceneArtistCard,
  type SceneBoard,
  type SceneColumnData,
  type SceneColumnId,
  type SceneTrackColumnId,
  type SceneTrackCard,
  type SceneTrackRow,
} from './sceneBoardModel';

export interface SceneBoardHandle {
  root: HTMLElement;
  /** 重新读取听歌历史并按当下重排（保留仍存在的列的展开状态）。 */
  refresh(): void;
  dispose(): void;
}

export interface SceneBoardOptions {
  /** 读取本机听歌历史（每次整理/刷新时调用）。 */
  readRows: () => SceneTrackRow[];
  /** 从 `queue[index]` 起播：接到主应用现有的起播入口（含悬停试听接管）。 */
  play: (queue: OnlineTrack[], index: number) => void;
  /** 空态引导：打开本地曲库。 */
  openLibrary: () => void;
  /** 摘要条入口：打开收听统计。 */
  openStats: () => void;
  /** 行右键：复用主应用曲目菜单（下一首播放 / 加入队列 / 收藏 / 加入歌单等）。 */
  openMenu?: (x: number, y: number, track: OnlineTrack, queue: OnlineTrack[], index: number) => void;
}

/** 每张「版」的版头小标：版号、英文刊头、空态用的线描图标。 */
interface PlateMeta {
  no: string;
  en: string;
  iconName: string;
}

const PLATES: Record<SceneColumnId, PlateMeta> = {
  most: { no: '01', en: 'Most Played', iconName: 'headphones' },
  recent: { no: '02', en: 'On Repeat', iconName: 'sparkle' },
  stale: { no: '03', en: 'Long Unheard', iconName: 'clock' },
  artists: { no: '04', en: 'Beloved Voices', iconName: 'star' },
};

/** 宽屏每列默认展示的条数；窄屏（≤760px）默认只展示 6 条，其余折叠。 */
const WIDE_PREVIEW_ROWS = 12;
const COMPACT_PREVIEW_ROWS = 6;
/** 展开后的虚拟列表：固定行高（与 scene-board.css 中展开态的行高一致）+ 视口外上下各多渲染几行。 */
const VIRTUAL_ROW_HEIGHT = 58;
const VIRTUAL_OVERSCAN_ROWS = 8;
const VIRTUAL_VIEWPORT_MIN = 420;
const COMPACT_QUERY = '(max-width: 760px)';

interface ColumnViewState {
  id: SceneColumnId;
  total: number;
  open: boolean;
  section: HTMLElement;
  list: HTMLElement;
  /** 单行构建器：展开态的虚拟窗口按行号增量更新，只造新进窗口的几行。 */
  buildRow: (index: number) => HTMLElement;
  /** 当前窗口里已挂载的行：行号 → 节点。行留在窗口里就复用同一节点（封面不重新请求/解码）。 */
  rows: Map<number, HTMLElement>;
  topSpacer: HTMLElement | null;
  bottomSpacer: HTMLElement | null;
  start: number;
  end: number;
  raf: number;
}

function padRank(rank: number): string {
  return String(rank).padStart(2, '0');
}

/**
 * 把「212 小时 7 分」「3,738 次」这类指标拆成「衬线大数字 + 小号单位」。
 * 只改排版，不改文案：拼回来的文字与 model 给的 primary / 统计口径完全一致。
 */
function buildFigure(text: string): HTMLElement {
  const wrap = h('span', { class: 'sb-fig' });
  for (const part of text.split(/(\d[\d,]*)/)) {
    if (!part) continue;
    const isNum = /^\d/.test(part);
    const value = part.trim();
    if (value) wrap.append(h('span', { class: isNum ? 'sb-fig-num' : 'sb-fig-unit', text: value }));
  }
  return wrap;
}

function buildStatCell(label: string, value: HTMLElement): HTMLElement {
  return h(
    'div',
    { class: 'sb-stat' },
    h('span', { class: 'sb-stat-label', text: label }),
    h('span', { class: 'sb-stat-value' }, value),
  );
}

export function createSceneBoardView(options: SceneBoardOptions): SceneBoardHandle {
  const root = h('div', { class: 'scene-board' });
  const expanded = new Set<SceneColumnId>();
  const columnStates = new Map<SceneColumnId, ColumnViewState>();
  const unsubs: Array<() => void> = [];
  let board: SceneBoard = buildSceneBoard(options.readRows(), Date.now());
  let disposed = false;

  const compact = typeof window.matchMedia === 'function' ? window.matchMedia(COMPACT_QUERY) : null;

  /* ---------------------------- 播放状态高亮 ---------------------------- */

  function syncNowPlaying(): void {
    if (disposed) return;
    const state = playerState();
    const track = state.track;
    const currentKey = track ? `${track.source}:${track.id}` : '';
    const playing = state.playing;
    for (const row of root.querySelectorAll<HTMLElement>('.sb-row')) {
      const playKey = row.dataset.playKey ?? '';
      const trackKey = row.dataset.trackKey ?? '';
      const on = !!currentKey && (playKey === currentKey || trackKey === currentKey);
      const wantPlaying = on && playing;
      // 只在真的变了时才写：滚动时每帧都会同步一遍，白写的 class / 属性会白白触发样式失效检查。
      if (row.classList.contains('is-current') !== on) row.classList.toggle('is-current', on);
      if (row.classList.contains('is-playing') !== wantPlaying) row.classList.toggle('is-playing', wantPlaying);
      if (on) {
        if (row.getAttribute('aria-current') !== 'true') row.setAttribute('aria-current', 'true');
      } else if (row.hasAttribute('aria-current')) {
        row.removeAttribute('aria-current');
      }
    }
  }

  /* ------------------------------ 交互动作 ------------------------------ */

  function startQueue(queue: OnlineTrack[], index: number): void {
    if (queue.length === 0) {
      toast('这一列还没有歌曲，先去听几首吧');
      return;
    }
    const safe = Math.max(0, Math.min(index, queue.length - 1));
    options.play(queue.slice(), safe);
  }

  function saveColumn(col: SceneColumnData, queue: OnlineTrack[]): void {
    if (queue.length === 0) {
      toast('这一列还没有歌曲，存不成歌单');
      return;
    }
    const playlist = createSmartPlaylist(columnPlaylistName(col.title, Date.now()), queue);
    toast(`已存为智能歌单「${playlist.name}」· ${playlist.tracks.length} 首`);
  }

  function refreshBoard(notify: boolean): void {
    if (disposed) return;
    board = buildSceneBoard(options.readRows(), Date.now());
    render();
    if (notify) toast(board.isEmpty ? '还没有听歌记录，先去听几首吧' : '已按最新的听歌记录重新整理');
  }

  /* ------------------------------ 折叠 / 按需加载 ------------------------------ */

  function currentBase(): number {
    return compact?.matches ? COMPACT_PREVIEW_ROWS : WIDE_PREVIEW_ROWS;
  }

  function cancelVirtualFrame(state: ColumnViewState): void {
    if (state.raf) {
      cancelAnimationFrame(state.raf);
      state.raf = 0;
    }
  }

  /** 折叠态：只渲染默认预览的十来个行，回到正常页面流。 */
  function renderPreview(state: ColumnViewState, base = currentBase()): void {
    cancelVirtualFrame(state);
    state.list.classList.remove('is-virtual');
    state.list.scrollTop = 0;
    state.rows.clear();
    state.topSpacer = null;
    state.bottomSpacer = null;
    const count = Math.min(state.total, base);
    state.start = 0;
    state.end = count;
    const frag = document.createDocumentFragment();
    for (let index = 0; index < count; index += 1) frag.append(state.buildRow(index));
    state.list.replaceChildren(frag);
  }

  /**
   * 展开态：按滚动位置只把视口附近的行放进 DOM（上下各留 OVERSCAN 行缓冲）。
   * 2000 项时 DOM 里也只有二三十行，滚动时用上下占位块撑出完整滚动高度。
   *
   * 滚动更新只增删进出窗口的那几行（同一行号始终复用同一个节点、同一张封面）：
   * 若每帧整窗重建，滚一行就要重造二三十个行节点并重新解码同样多的封面，
   * 主线程会被样式重算 / 布局 / 绘制吃满，展开后的列表滚动明显发卡。
   */
  function renderVirtual(state: ColumnViewState, force = false): void {
    if (!state.open || state.total <= 0) return;
    const list = state.list;
    const rowHeight = VIRTUAL_ROW_HEIGHT;
    const scrollTop = Math.max(0, list.scrollTop);
    const viewHeight = Math.max(VIRTUAL_VIEWPORT_MIN, list.clientHeight || 0);
    const firstVisible = Math.floor(scrollTop / rowHeight);
    const lastVisible = Math.ceil((scrollTop + viewHeight) / rowHeight);
    const start = Math.max(0, firstVisible - VIRTUAL_OVERSCAN_ROWS);
    const end = Math.min(state.total, lastVisible + VIRTUAL_OVERSCAN_ROWS);
    if (!force && start === state.start && end === state.end) return;
    state.start = start;
    state.end = end;
    if (!state.topSpacer || !state.bottomSpacer) {
      state.topSpacer = h('div', { class: 'sb-spacer', 'aria-hidden': 'true' });
      state.bottomSpacer = h('div', { class: 'sb-spacer', 'aria-hidden': 'true' });
    }
    const topSpacer = state.topSpacer;
    const bottomSpacer = state.bottomSpacer;
    // 1) 移出窗口的行先摘掉（占位块的高度随后补齐，整表总高始终 = total × rowHeight）。
    for (const [index, node] of state.rows) {
      if (index < start || index >= end) {
        node.remove();
        state.rows.delete(index);
      }
    }
    // 2) 新进入窗口的行才构建节点；仍在窗口里的行原地复用。
    for (let index = start; index < end; index += 1) {
      if (state.rows.has(index)) continue;
      state.rows.set(index, state.buildRow(index));
    }
    // 3) 占位块归位并更新高度；不读布局（本任务里最终总高与滚动前一致，scrollTop 不会被夹跳）。
    if (bottomSpacer.parentNode !== list) list.appendChild(bottomSpacer);
    topSpacer.style.height = `${start * rowHeight}px`;
    bottomSpacer.style.height = `${(state.total - end) * rowHeight}px`;
    // 4) 从后往前核对顺序：只有位置不对的节点才移动（新行插到下一个行号节点 / 底部占位块前）。
    let cursor: Node = bottomSpacer;
    for (let index = end - 1; index >= start; index -= 1) {
      const node = state.rows.get(index) as HTMLElement;
      if (node.nextSibling !== cursor) list.insertBefore(node, cursor);
      cursor = node;
    }
    if (topSpacer.nextSibling !== cursor) list.insertBefore(topSpacer, cursor);
    syncNowPlaying();
  }

  function applyLimits(): void {
    if (disposed) return;
    const base = currentBase();
    for (const state of columnStates.values()) {
      const open = state.open;
      state.section.classList.toggle('is-expanded', open);
      const more = state.section.querySelector<HTMLElement>('.sb-more');
      if (!more) continue;
      more.hidden = state.total <= base;
      const text = more.querySelector<HTMLElement>('.sb-more-text');
      if (text) {
        text.textContent = open ? `收起全部（${state.total} 项）` : `展开全部 ${state.total} 项`;
      }
      more.setAttribute('aria-expanded', open ? 'true' : 'false');
      more.removeAttribute('aria-busy');
      if (open) more.title = '在列内滚动时按需加载，只渲染眼前这些行';
      else more.removeAttribute('title');
    }
    syncNowPlaying();
  }

  function onCompactChange(): void {
    if (disposed) return;
    const base = currentBase();
    for (const state of columnStates.values()) {
      if (state.open) renderVirtual(state, true);
      else renderPreview(state, base);
    }
    applyLimits();
  }

  function toggleColumn(id: SceneColumnId): void {
    const state = columnStates.get(id);
    if (!state) return;
    if (state.open) {
      state.open = false;
      expanded.delete(id);
      state.section.classList.remove('is-expanded');
      renderPreview(state);
      applyLimits();
      return;
    }
    state.open = true;
    expanded.add(id);
    state.section.classList.add('is-expanded');
    state.list.classList.add('is-virtual');
    state.list.scrollTop = 0;
    state.start = -1;
    state.end = -1;
    // 从预览行切到虚拟窗口：先清掉预览行，后续由 renderVirtual 按行号增量维护。
    state.list.replaceChildren();
    state.rows.clear();
    state.topSpacer = null;
    state.bottomSpacer = null;
    renderVirtual(state, true);
    applyLimits();
  }

  /* ------------------------------ 行渲染 ------------------------------- */

  /** 两行排版：第一行「歌名 ……… 主指标」，第二行「歌手 ……… 副指标」，像账本/菜单的对齐。 */
  function buildRowBody(title: string, primary: string, artist: string, secondary: string): HTMLElement {
    return h(
      'span',
      { class: 'sb-main' },
      h(
        'span',
        { class: 'sb-line sb-line-top' },
        h('span', { class: 'sb-title', text: title }),
        h('span', { class: 'sb-primary', text: primary }),
      ),
      h(
        'span',
        { class: 'sb-line sb-line-bottom' },
        h('span', { class: 'sb-artist', text: artist }),
        h('span', { class: 'sb-secondary', text: secondary }),
      ),
    );
  }

  function buildTrackRow(card: SceneTrackCard, queue: OnlineTrack[], columnId: SceneTrackColumnId): HTMLButtonElement {
    const row = card.row;
    const title = row.title || '未知歌曲';
    const artist = row.artist || '未知歌手';
    const index = card.rank - 1;
    const img = h('img', {
      class: 'sb-cover-img',
      src: onlineArtwork(card.track, 96),
      alt: '',
      loading: 'lazy',
      decoding: 'async',
      draggable: 'false',
    });
    img.addEventListener('error', () => img.classList.add('is-broken'));
    const button = h(
      'button',
      {
        class: 'sb-row',
        type: 'button',
        'data-col-row': columnId,
        'data-track-key': row.key,
        'data-play-key': `${card.track.source}:${card.track.id}`,
        title: `${title} · ${artist}\n${card.detail}`,
      },
      h(
        'span',
        { class: 'sb-rank', 'aria-hidden': 'true' },
        h('span', { class: 'sb-rank-num', text: padRank(card.rank) }),
        h('span', { class: 'sb-eq' }, h('i', null), h('i', null), h('i', null)),
      ),
      h(
        'span',
        { class: 'sb-cover', 'aria-hidden': 'true' },
        h('span', { class: 'sb-cover-fallback' }, icon('music', 16)),
        img,
        h('span', { class: 'sb-cover-play' }, icon('play', 15)),
      ),
      buildRowBody(title, card.primary, artist, card.secondary),
    );
    button.addEventListener('click', () => startQueue(queue, index));
    const openMenu = options.openMenu;
    if (openMenu) {
      button.addEventListener('contextmenu', (event) => {
        event.preventDefault();
        openMenu(event.clientX, event.clientY, card.track, queue.slice(), index);
      });
    }
    return button;
  }

  function buildArtistRow(
    card: SceneArtistCard,
    offset: number,
    now: number,
    queue: OnlineTrack[],
  ): HTMLButtonElement {
    const initial = Array.from(card.name.trim())[0] || '♪';
    const button = h(
      'button',
      {
        class: 'sb-row sb-artist-row',
        type: 'button',
        'data-col-row': 'artists',
        title: `${card.name}\n${card.detail}\n点击从这位歌手听得最多的歌开始播放`,
      },
      h(
        'span',
        { class: 'sb-rank', 'aria-hidden': 'true' },
        h('span', { class: 'sb-rank-num', text: padRank(card.rank) }),
        h('span', { class: 'sb-eq' }, h('i', null), h('i', null), h('i', null)),
      ),
      h(
        'span',
        { class: 'sb-cover sb-artist-avatar', 'aria-hidden': 'true' },
        h('span', { class: 'sb-avatar-initial', text: initial }),
        h('span', { class: 'sb-cover-play' }, icon('play', 15)),
      ),
      buildRowBody(card.name, card.primary, `最近收听 · ${formatAgo(card.lastAt, now)}`, card.secondary),
    );
    button.addEventListener('click', () => startQueue(queue, offset));
    const openMenu = options.openMenu;
    if (openMenu) {
      button.addEventListener('contextmenu', (event) => {
        event.preventDefault();
        const track = queue[offset];
        if (track) openMenu(event.clientX, event.clientY, track, queue.slice(), offset);
      });
    }
    return button;
  }

  /* ------------------------------ 列渲染 ------------------------------- */

  function buildColumn(col: SceneColumnData, now: number): HTMLElement {
    const plate = PLATES[col.id];
    const queue: OnlineTrack[] = col.kind === 'artists' ? queueOfArtistColumn(col) : queueOfTrackColumn(col);
    const hasItems = queue.length > 0;

    const playAll = h(
      'button',
      {
        class: 'sb-action sb-action-play',
        type: 'button',
        title: hasItems ? `从头播放「${col.title}」整列（${queue.length} 首）` : '这一列还没有歌曲',
        disabled: !hasItems,
      },
      icon('play', 13),
      h('span', { text: '播放整列' }),
    );
    playAll.addEventListener('click', () => startQueue(queue, 0));

    const save = h(
      'button',
      {
        class: 'sb-action sb-action-save',
        type: 'button',
        title: hasItems ? '把这一列存为智能歌单，之后可在「我的歌单」里找到' : '这一列还没有歌曲',
        disabled: !hasItems,
      },
      icon('plus', 13),
      h('span', { text: '存为歌单' }),
    );
    save.addEventListener('click', () => saveColumn(col, queue));

    const countText = col.kind === 'artists' ? `${col.total} 位` : `${col.total} 首`;
    const section = h(
      'section',
      { class: 'sb-col', 'data-col': col.id, 'aria-labelledby': `sb-col-title-${col.id}` },
      h(
        'header',
        { class: 'sb-col-head' },
        h(
          'div',
          { class: 'sb-col-kicker-row' },
          h(
            'span',
            { class: 'sb-kicker' },
            h('span', { class: 'sb-kicker-no', text: `N° ${plate.no}` }),
            h('span', { class: 'sb-kicker-tag', text: col.tag }),
          ),
        ),
        h(
          'div',
          { class: 'sb-col-title-row' },
          h('h2', { class: 'sb-col-title', id: `sb-col-title-${col.id}`, text: col.title }),
          h('span', { class: 'sb-col-en', 'aria-hidden': 'true', text: plate.en }),
          h('span', { class: 'sb-col-count', text: countText }),
        ),
        h('p', { class: 'sb-col-sub', text: col.subtitle, title: col.subtitle }),
        h('div', { class: 'sb-col-actions' }, playAll, save),
      ),
    );

    if (!hasItems) {
      section.append(
        h(
          'div',
          { class: 'sb-col-empty' },
          h('span', { class: 'sb-empty-mark', 'aria-hidden': 'true' }, icon(plate.iconName, 18)),
          h('p', { text: col.emptyText }),
        ),
      );
      return section;
    }

    const list = h('div', { class: 'sb-list' });
    const total = col.items.length;
    let offsets: number[] = [];
    if (col.kind === 'artists') {
      let offset = 0;
      for (const card of col.items) {
        offsets.push(offset);
        offset += card.tracks.length;
      }
    }
    const buildRow = (index: number): HTMLElement =>
      col.kind === 'artists'
        ? buildArtistRow(col.items[index], offsets[index], now, queue)
        : buildTrackRow(col.items[index], queue, col.id);
    section.append(list);
    const state: ColumnViewState = {
      id: col.id,
      total,
      open: expanded.has(col.id),
      section,
      list,
      buildRow,
      rows: new Map(),
      topSpacer: null,
      bottomSpacer: null,
      start: -1,
      end: -1,
      raf: 0,
    };
    columnStates.set(col.id, state);
    list.addEventListener(
      'scroll',
      () => {
        if (!state.open || state.raf || disposed || columnStates.get(state.id) !== state) return;
        state.raf = requestAnimationFrame(() => {
          state.raf = 0;
          if (disposed || columnStates.get(state.id) !== state) return;
          renderVirtual(state);
        });
      },
      { passive: true },
    );

    if (total > COMPACT_PREVIEW_ROWS) {
      const text = h('span', { class: 'sb-more-text', text: `展开全部 ${total} 项` });
      const more: HTMLElement = h(
        'button',
        { class: 'sb-more', type: 'button', 'aria-expanded': 'false' },
        text,
        icon('chevronDown', 14),
      );
      more.addEventListener('click', () => toggleColumn(col.id));
      section.append(h('div', { class: 'sb-col-foot' }, more));
    }
    return section;
  }

  /* ---------------------------- 报头 / 账条 ----------------------------- */

  function buildMasthead(now: number): HTMLElement {
    const refresh = h(
      'button',
      { class: 'sb-tool', type: 'button', title: '重新读取本机听歌记录，并按最新数据重新排序' },
      icon('refresh', 14),
      h('span', { text: '重新整理' }),
    );
    refresh.addEventListener('click', () => refreshBoard(true));

    const stats = h(
      'button',
      { class: 'sb-tool', type: 'button', title: '打开「收听统计」查看更完整的记录' },
      icon('chart', 14),
      h('span', { text: '收听统计' }),
    );
    stats.addEventListener('click', () => options.openStats());

    const recentMoment = h(
      'span',
      { class: 'sb-stat-moment' },
      h('span', { class: 'sb-stat-ago', text: formatAgo(board.lastAt, now) }),
      h('span', { class: 'sb-stat-date', text: formatFullDate(board.lastAt) }),
    );

    return h(
      'section',
      { class: 'sb-brief', 'aria-label': '听歌记录摘要' },
      h(
        'div',
        { class: 'sb-mast' },
        h(
          'div',
          { class: 'sb-mast-brand' },
          h('span', { class: 'sb-stamp', 'aria-hidden': 'true', text: 'Z' }),
          h(
            'div',
            { class: 'sb-mast-copy' },
            h(
              'span',
              { class: 'sb-mast-name' },
              h('span', { class: 'sb-mast-zilux', text: 'ZILUX' }),
              h('span', { class: 'sb-mast-dash', 'aria-hidden': 'true' }),
              h('span', { class: 'sb-mast-journal', text: 'Listening Journal' }),
            ),
            h('span', {
              class: 'sb-mast-sub',
              text:
                board.totalTracks >= MAX_TRACKS_PER_COLUMN
                  ? `本机听歌记录 · 按真实收听排序 · 明细最多留档 ${MAX_TRACKS_PER_COLUMN} 首（已满）`
                  : '本机听歌记录 · 按真实收听排序',
            }),
          ),
        ),
        h('div', { class: 'sb-mast-actions' }, refresh, stats),
      ),
      h(
        'div',
        { class: 'sb-ledger', role: 'group', 'aria-label': '收听数字' },
        buildStatCell('记录歌曲', buildFigure(`${board.totalTracks} 首`)),
        buildStatCell('累计收听', buildFigure(formatListenDuration(board.totalMs))),
        buildStatCell('共播放', buildFigure(formatPlays(board.totalPlays))),
        buildStatCell('听过歌手', buildFigure(`${board.artistCount} 位`)),
        buildStatCell('最近收听', recentMoment),
      ),
    );
  }

  /* ------------------------------- 空态 -------------------------------- */

  function buildEmptyState(): HTMLElement {
    const library = h(
      'button',
      { class: 'sb-empty-primary', type: 'button' },
      icon('play', 15),
      h('span', { text: '去本地曲库听几首' }),
    );
    library.addEventListener('click', () => options.openLibrary());

    const recheck = h(
      'button',
      { class: 'sb-empty-ghost', type: 'button', title: '如果你刚在别的页面听过歌，点这里重新读取记录' },
      icon('refresh', 14),
      h('span', { text: '重新检查记录' }),
    );
    recheck.addEventListener('click', () => refreshBoard(true));

    const stats = h('button', { class: 'sb-empty-link', type: 'button', text: '先看看收听统计' });
    stats.addEventListener('click', () => options.openStats());

    // 四张「待填的票根」：直接用真实列定义生成，告诉用户这页之后会长出哪四栏。
    const tickets = board.columns.map((col) => {
      const plate = PLATES[col.id];
      return h(
        'div',
        { class: `sb-ticket sb-ticket--${col.id}` },
        h(
          'span',
          { class: 'sb-ticket-top' },
          h('span', { class: 'sb-ticket-no', text: `N° ${plate.no}` }),
          h('span', { class: 'sb-ticket-dots', 'aria-hidden': 'true' }),
        ),
        h('span', { class: 'sb-ticket-name', text: col.title }),
        h('span', { class: 'sb-ticket-en', text: plate.en }),
        h(
          'span',
          { class: 'sb-ticket-lines', 'aria-hidden': 'true' },
          h('i', { class: 'is-long' }),
          h('i', { class: 'is-mid' }),
          h('i', { class: 'is-short' }),
        ),
      );
    });

    return h(
      'section',
      { class: 'sb-empty', 'aria-labelledby': 'sb-empty-title' },
      h('div', { class: 'sb-empty-art', 'aria-hidden': 'true' }, h('div', { class: 'sb-empty-deck' }, ...tickets)),
      h(
        'div',
        { class: 'sb-empty-copy' },
        h('span', { class: 'sb-empty-kicker', text: '从第一首开始' }),
        h('h2', { class: 'sb-empty-title', id: 'sb-empty-title', text: '还没有听歌记录' }),
        h('p', {
          class: 'sb-empty-text',
          text: '你在这里播放过的每一首歌，都会自动记下播放次数、收听时长和最近一次收听的时间。听上几首，这里就会变成只属于你的四列歌单：常听、最近常听、久未重听，还有最爱的歌手。',
        }),
        h('div', { class: 'sb-empty-actions' }, library, recheck, stats),
        h('p', { class: 'sb-empty-note', text: '听歌记录只保存在这台设备上，不会上传。' }),
      ),
    );
  }

  /* ------------------------------- 总装 -------------------------------- */

  function render(): void {
    const now = board.generatedAt;
    for (const state of columnStates.values()) cancelVirtualFrame(state);
    columnStates.clear();
    root.textContent = '';
    root.dataset.state = board.isEmpty ? 'empty' : 'ready';
    root.dataset.recentWindow = board.recent.fallbackAll ? 'all' : String(board.recent.days);
    if (board.isEmpty) {
      root.append(buildEmptyState());
      return;
    }
    root.append(buildMasthead(now));
    const cols = h('div', { class: 'sb-cols' });
    for (const col of board.columns) cols.append(buildColumn(col, now));
    root.append(cols);
    const base = currentBase();
    for (const state of columnStates.values()) {
      if (state.open) {
        state.section.classList.add('is-expanded');
        state.list.classList.add('is-virtual');
        state.list.scrollTop = 0;
        renderVirtual(state, true);
      } else {
        renderPreview(state, base);
      }
    }
    applyLimits();
  }

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    for (const state of columnStates.values()) cancelVirtualFrame(state);
    columnStates.clear();
    for (const off of unsubs.splice(0)) {
      try {
        off();
      } catch {
        /* 卸载时的清理错误不影响其余订阅释放 */
      }
    }
    compact?.removeEventListener('change', onCompactChange);
    root.remove();
  }

  unsubs.push(onPlayer(() => syncNowPlaying()));
  compact?.addEventListener('change', onCompactChange);
  render();

  return { root, refresh: () => refreshBoard(false), dispose };
}
