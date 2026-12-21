/**
 * 在线歌手页 / 专辑页。
 *
 * 入口：所有歌曲行/卡片/播放条里的歌手名；歌手页里的专辑卡。
 * 视觉语言对齐 Zilux2 推荐式：大标题、编号、封面残影、错位卡片，
 * 但不复制推荐式的布局，保证歌手/专辑信息仍然是主角。
 */
import { fetchAlbum, fetchArtist, type DiscoverArtistAlbum, type DiscoverTrack } from '../online/discover';
import { onlineEndpoint, searchOnline } from '../online/client';
import { onPlayer, playQueue, type PlayerState } from './player';
import type { OnlineSource, OnlineTrack } from '../online/types';
import { SOURCE_LABEL } from '../online/sources';
import { onlineArtwork } from '../online/artwork';

const NAME_SOURCES: OnlineSource[] = ['netease', 'qq', 'kugou', 'mvmp3'];

let page: HTMLElement | null = null;
let albumPage: HTMLElement | null = null;
let onPageClose: (() => void) | null = null;
let pageToken = 0;
let albumToken = 0;
let albumUnsubscribe: (() => void) | null = null;
let pageUnsubscribe: (() => void) | null | undefined = null;

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function fmtDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '--:--';
  const total = Math.round(ms / 1000);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

function sourceLabel(source: string): string {
  return SOURCE_LABEL[source as keyof typeof SOURCE_LABEL] ?? source;
}

function trackKey(track: { source: string; id: string }): string {
  return `${track.source}:${track.id}`;
}

function artistMatches(track: OnlineTrack, name: string): boolean {
  const wanted = name.trim().toLowerCase();
  if (!wanted) return false;
  return (track.artist || '')
    .toLowerCase()
    .split(/\s*[/、,，&]\s*/)
    .some((part) => part === wanted || part.includes(wanted) || wanted.includes(part));
}

function fromDiscover(track: DiscoverTrack): OnlineTrack {
  return {
    source: track.source,
    id: track.id,
    title: track.title,
    artist: track.artist,
    album: track.album,
    durationMs: track.durationMs,
    cover: track.cover,
    playable: track.playable,
  };
}

function coverCss(url?: string): string {
  return url ? `url("${url.replace(/"/g, '\\"')}")` : 'none';
}

/** 没有歌手 id 时的名字兜底：跨平台搜同名歌，过滤出该歌手。 */
async function loadByName(
  name: string,
  preferredSource?: string,
): Promise<{ tracks: OnlineTrack[]; source: OnlineSource | null }> {
  const order = preferredSource && NAME_SOURCES.includes(preferredSource as OnlineSource)
    ? [preferredSource as OnlineSource, ...NAME_SOURCES.filter((item) => item !== preferredSource)]
    : NAME_SOURCES;
  const results = await Promise.allSettled(
    order.map((source) => searchOnline(source, name, 30)),
  );
  const all: OnlineTrack[] = [];
  const seen = new Set<string>();
  results.forEach((result) => {
    if (result.status !== 'fulfilled') return;
    result.value.tracks.forEach((track) => {
      if (!track.playable || !artistMatches(track, name)) return;
      const key = trackKey(track);
      if (seen.has(key)) return;
      seen.add(key);
      all.push(track);
    });
  });
  // 优先按「歌手名完全等于」排序，再按来源原始顺序。
  all.sort((a, b) => Number(!artistMatches(a, name)) - Number(!artistMatches(b, name)));
  return { tracks: all.slice(0, 30), source: all[0]?.source ?? null };
}

function addTopBack(host: HTMLElement): void {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'artist-page-topback';
  button.title = '返回';
  button.innerHTML = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M10.2 3.2 5.2 8l5 4.8" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg><span>歌手</span>';
  button.addEventListener('click', (event) => {
    event.stopPropagation();
    backFromArtist();
  });
  host.append(button);
}

function showAlbum(open: boolean): void {
  if (!page) return;
  page.inert = open;
  const label = page.parentElement?.querySelector('.artist-page-topback span');
  if (label) label.textContent = open ? '专辑' : '歌手';
}

export function closeArtistPage(): void {
  if (!page) return;
  const host = page.parentElement;
  pageUnsubscribe?.();
  pageUnsubscribe = null;
  page = null;
  pageToken += 1;
  closeAlbumPage();
  host?.remove();
  onPageClose?.();
  onPageClose = null;
}

function closeAlbumPage(): void {
  albumUnsubscribe?.();
  albumUnsubscribe = null;
  albumPage?.remove();
  albumPage = null;
  albumToken += 1;
  showAlbum(false);
}

function renderSectionHead(index: string, title: string, meta: string): HTMLElement {
  const head = el('div', 'artist-page-section-head');
  const left = el('div', 'artist-page-section-title');
  left.append(el('span', 'artist-page-section-index', index), el('h2', '', title));
  head.append(left, el('span', 'artist-page-section-meta', meta));
  return head;
}

function renderHeader(
  host: HTMLElement,
  name: string,
  source: OnlineSource | null,
  image: string,
  meta: string,
  chips: string[] = [],
): void {
  const hero = el('div', 'artist-page-hero');
  hero.style.setProperty('--artist-cover', coverCss(image));
  const wash = el('div', 'artist-page-hero-wash');
  const rail = el('span', 'artist-page-hero-rail', 'ZILUX / ARTIST FILE');
  const index = el('span', 'artist-page-hero-index', '01');
  const avatar = el('div', 'artist-page-avatar');
  if (image) avatar.style.backgroundImage = coverCss(image);
  const info = el('div', 'artist-page-info');
  info.append(
    el('div', 'artist-page-kicker', `歌手 · ${source ? sourceLabel(source) : 'ZILUX'}`),
    el('h1', 'artist-page-name', name),
    el('p', 'artist-page-meta', meta),
  );
  if (chips.length) {
    const chipRow = el('div', 'artist-page-chips');
    chips.forEach((chip) => chipRow.append(el('span', 'artist-page-chip', chip)));
    info.append(chipRow);
  }
  hero.append(wash, rail, index, avatar, info);
  host.append(hero);
}

function renderArtistPlayAll(host: HTMLElement, tracks: OnlineTrack[]): void {
  const info = host.querySelector<HTMLElement>('.artist-page-hero .artist-page-info');
  if (!info) return;
  const list = tracks.slice(0, 50);
  info.querySelector('.artist-page-actions')?.remove();
  const actions = el('div', 'artist-page-actions');
  const button = el('button', 'artist-page-play-all');
  button.type = 'button';
  button.disabled = list.length === 0;
  button.innerHTML = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M5 3.4v9.2L12.4 8 5 3.4Z" fill="currentColor"/></svg><span>全部播放</span>';
  button.addEventListener('click', (event) => {
    event.stopPropagation();
    if (list.length === 0) return;
    playQueue(list, 0, true);
  });
  actions.append(button);
  info.append(actions);
}

function renderSongs(
  host: HTMLElement,
  tracks: OnlineTrack[],
  title = '热门歌曲',
  index = '01',
): (() => void) | undefined {
  const section = el('section', 'artist-page-section');
  section.append(renderSectionHead(index, title, `${tracks.length} 首`));
  if (tracks.length === 0) {
    section.append(el('p', 'artist-page-empty', '没有找到可播放的歌曲。'));
    host.append(section);
    return undefined;
  }
  const list = el('div', 'artist-page-songs');
  const queue = tracks.slice(0, 50);
  const rows: Array<{ row: HTMLElement; track: OnlineTrack }> = [];
  queue.forEach((track, i) => {
    const row = el('button', 'artist-page-song');
    row.type = 'button';
    row.title = `播放 ${track.title}`;
    const indexEl = el('span', 'artist-page-song-index', String(i + 1).padStart(2, '0'));
    const cover = el('span', 'artist-page-song-cover');
    if (track.cover) cover.style.backgroundImage = coverCss(onlineArtwork(track, 96));
    const info = el('span', 'artist-page-song-info');
    info.append(
      el('b', '', track.title || '未知歌曲'),
      el('small', '', `${track.artist || '未知歌手'}${track.album ? ` · ${track.album}` : ''}`),
    );
    const album = el('span', 'artist-page-song-album', track.album || '');
    const duration = el('span', 'artist-page-song-time', fmtDuration(track.durationMs));
    row.append(indexEl, cover, info, album, duration);
    row.addEventListener('click', (event) => {
      event.stopPropagation();
      playQueue(queue, i, true);
    });
    row.addEventListener('contextmenu', (event) => {
      event.preventDefault();
      event.stopPropagation();
      document.dispatchEvent(new CustomEvent('zilux:track-menu', {
        detail: { track, queue, index: i, x: event.clientX, y: event.clientY },
      }));
    });
    rows.push({ row, track });
    list.append(row);
  });
  section.append(list);
  host.append(section);
  let previous: string | undefined;
  return onPlayer((player: PlayerState) => {
    const current = player.track ? trackKey(player.track) : '';
    if (current === previous) return;
    previous = current;
    rows.forEach(({ row, track }) => {
      row.classList.toggle('is-playing', !!current && trackKey(track) === current);
    });
  });
}

function renderAlbums(
  host: HTMLElement,
  albums: DiscoverArtistAlbum[],
  source: string,
): void {
  if (!albums || albums.length === 0) return;
  const section = el('section', 'artist-page-section artist-page-albums-section');
  section.append(renderSectionHead('02', '专辑', `${albums.length} 张`));
  const grid = el('div', 'artist-page-albums');
  albums.forEach((album, i) => {
    const card = el('button', 'artist-page-album');
    card.type = 'button';
    card.title = `打开专辑 ${album.title}`;
    card.dataset.albumId = album.id;
    const cover = el('div', 'artist-page-album-cover');
    if (album.cover) cover.style.backgroundImage = coverCss(album.cover);
    const number = el('span', 'artist-page-album-index', String(i + 1).padStart(2, '0'));
    cover.append(number);
    const name = el('b', '', album.title || '未知专辑');
    const meta = el('small', '', `${Number(album.year) > 0 ? album.year : '年份未知'}${Number(album.count) > 0 ? ` · ${album.count} 首` : ''}`);
    const hint = el('span', 'artist-page-album-hint', '打开专辑  ↗');
    card.append(cover, name, meta, hint);
    card.addEventListener('click', () => {
      void openAlbumPage(source, album.id, album.title);
    });
    grid.append(card);
  });
  section.append(grid);
  host.append(section);
}

/**
 * 打开歌手页。name 必填；id 只有 netease/qq 才有。
 * source 只是展示用，名字兜底会跨平台搜。
 */
export async function openArtistPage(
  stage: HTMLElement,
  onClose: () => void,
  source: string,
  name: string,
  id?: string | null,
): Promise<void> {
  const cleanName = name.trim();
  if (!cleanName) return;
  closeArtistPage();
  onPageClose = onClose;
  const token = ++pageToken;
  const host = el('div', 'artist-host');
  const root = el('div', 'artist-page');
  root.setAttribute('role', 'region');
  root.setAttribute('aria-label', `歌手 ${cleanName}`);
  const body = el('div', 'artist-page-body');
  root.append(body);
  host.append(root);
  addTopBack(host);
  stage.append(host);
  page = root;

  const imageName = cleanName.split(/\s*\/\s*/)[0] || cleanName;
  const fallbackImage = onlineEndpoint('/api/artist/image', { name: imageName });
  const detailSource = id && (source === 'netease' || source === 'qq')
    ? (source as 'netease' | 'qq')
    : null;

  if (detailSource && id) {
    try {
      const detail = await fetchArtist(detailSource, id, 50);
      if (token !== pageToken) return;
      const description = detail.description ? detail.description.replace(/\s+/g, ' ').trim().slice(0, 110) : '';
      renderHeader(
        body,
        detail.name || cleanName,
        detail.source,
        detail.avatar || detail.cover || fallbackImage,
        description || '来自平台的歌手资料',
        [`${detail.hotSongs.length} 首热门`, `${detail.albums.length} 张专辑`],
      );
      const playable = detail.hotSongs.filter((track) => track.playable).map(fromDiscover);
      renderArtistPlayAll(body, playable);
      pageUnsubscribe?.();
      pageUnsubscribe = renderSongs(body, playable, '热门歌曲', '01');
      renderAlbums(body, detail.albums, detail.source);
      if (playable.length === 0) {
        const fallback = await loadByName(cleanName, source);
        if (token === pageToken && fallback.tracks.length > 0) {
          renderArtistPlayAll(body, fallback.tracks);
          pageUnsubscribe?.();
          pageUnsubscribe = renderSongs(body, fallback.tracks, '同名歌曲', '01');
        }
      }
      return;
    } catch {
      // 平台没有该歌手资料时走名字兜底。
    }
  }

  const loading = el('p', 'artist-page-empty', '正在聚合这个歌手的歌…');
  body.append(loading);
  try {
    const fallback = await loadByName(cleanName, source);
    if (token !== pageToken) return;
    loading.remove();
    renderHeader(
      body,
      cleanName,
      (fallback.source ?? (source as OnlineSource)) as OnlineSource,
      fallbackImage,
      fallback.tracks.length > 0
        ? `${fallback.tracks.length} 首可播放 · 按歌手名聚合`
        : '这个名字暂时没有可播放的歌曲',
      fallback.tracks.length > 0 ? [`${fallback.tracks.length} 首可播放`] : [],
    );
    renderArtistPlayAll(body, fallback.tracks);
    pageUnsubscribe?.();
    pageUnsubscribe = renderSongs(body, fallback.tracks, fallback.tracks.length > 0 ? '同名歌曲' : '歌曲', '01');
  } catch {
    loading.textContent = '加载歌手页失败，请稍后重试。';
  }
}

/** 在歌手页上叠加专辑页；返回只关专辑，歌手页仍在下面。 */
async function openAlbumPage(
  source: string,
  id: string,
  fallbackTitle = '专辑',
): Promise<void> {
  const host = page?.parentElement;
  if (!id || !host) return;
  albumUnsubscribe?.();
  albumUnsubscribe = null;
  albumPage?.remove();
  const token = ++albumToken;
  const root = el('div', 'artist-page artist-page--album');
  root.setAttribute('role', 'region');
  root.setAttribute('aria-label', `专辑 ${fallbackTitle}`);
  const body = el('div', 'artist-page-body');
  root.append(body);
  host.append(root);
  albumPage = root;
  showAlbum(true);

  const loading = el('p', 'artist-page-empty', '正在打开专辑…');
  body.append(loading);
  try {
    const album = await fetchAlbum(source, id);
    if (token !== albumToken) return;
    loading.remove();
    const hero = el('div', 'artist-page-hero artist-page-hero--album');
    hero.style.setProperty('--artist-cover', coverCss(album.cover));
    const wash = el('div', 'artist-page-hero-wash');
    const rail = el('span', 'artist-page-hero-rail', 'ZILUX / ALBUM FILE');
    const index = el('span', 'artist-page-hero-index', '02');
    const avatar = el('div', 'artist-page-avatar artist-page-avatar--album');
    if (album.cover) avatar.style.backgroundImage = coverCss(album.cover);
    const info = el('div', 'artist-page-info');
    const description = (album.description || '').replace(/\s+/g, ' ').trim();
    info.append(
      el('div', 'artist-page-kicker', `专辑 · ${sourceLabel(album.source)}${album.year ? ` · ${album.year}` : ''}`),
      el('h1', 'artist-page-name', album.title || fallbackTitle),
      el('p', 'artist-page-meta', `${album.artist || '未知歌手'}${album.year ? ` · ${album.year}` : ''}`),
    );
    const chips = el('div', 'artist-page-chips');
    chips.append(el('span', 'artist-page-chip', `${album.tracks.length} 首`));
    if (album.year) chips.append(el('span', 'artist-page-chip', album.year));
    const playable = album.tracks.filter((track) => track.playable).map(fromDiscover);
    const actions = el('div', 'artist-page-actions');
    const playAll = el('button', 'artist-page-play-all');
    playAll.type = 'button';
    playAll.disabled = playable.length === 0;
    playAll.innerHTML = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M5 3.4v9.2L12.4 8 5 3.4Z" fill="currentColor"/></svg><span>全部播放</span>';
    playAll.addEventListener('click', (event) => {
      event.stopPropagation();
      if (playable.length === 0) return;
      playQueue(playable, 0, true);
    });
    actions.append(playAll);
    info.append(chips, actions);
    hero.append(wash, rail, index, avatar, info);
    body.append(hero);
    if (description) {
      const note = el('section', 'artist-page-album-note');
      note.append(el('span', 'artist-page-album-note-label', '专辑手记 / NOTE'));
      const text = el('p', 'artist-page-album-note-text', description);
      note.append(text);
      if (description.length > 180) {
        const more = el('button', 'artist-page-album-note-more', '展开全部');
        more.type = 'button';
        more.addEventListener('click', () => {
          const expanded = note.classList.toggle('is-expanded');
          more.textContent = expanded ? '收起' : '展开全部';
        });
        note.append(more);
      }
      body.append(note);
    }
    albumUnsubscribe = renderSongs(
      body,
      playable,
      '曲目',
      '01',
    ) ?? null;
  } catch {
    loading.textContent = '这张专辑暂时打不开，请稍后重试。';
  }
}

/** 返回只退出一层，保留底下的页面和滚动位置。 */
export function backFromArtist(): boolean {
  if (!page) return false;
  if (albumPage) closeAlbumPage();
  else closeArtistPage();
  return true;
}

export function isArtistPageOpen(): boolean {
  return page !== null;
}
