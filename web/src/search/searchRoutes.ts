import type { PlaylistTarget } from './searchApi';
import { SEARCH_KINDS, type ArtistTarget, type SearchKind } from './searchModel';

export type SearchRoute =
  | { kind: 'search'; q: string; tab: SearchKind }
  | { kind: 'artist'; target: ArtistTarget }
  | { kind: 'playlist'; target: PlaylistTarget };

const MAX_QUERY_LENGTH = 100;

function clean(value: unknown, max = 300): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

export function asSearchKind(value: unknown): SearchKind {
  return typeof value === 'string' && (SEARCH_KINDS as readonly string[]).includes(value) ? (value as SearchKind) : 'songs';
}

export function searchHash(q: string, tab: SearchKind = 'songs'): string {
  const params = new URLSearchParams();
  const query = clean(q, MAX_QUERY_LENGTH);
  if (query) params.set('q', query);
  if (tab !== 'songs') params.set('tab', tab);
  const suffix = params.toString();
  return `#/search${suffix ? `?${suffix}` : ''}`;
}

/** 歌手页只把可公开、轻量的定位字段写进 hash；头像/封面由详情接口重新获取。 */
export function artistHash(artist: ArtistTarget): string {
  const params = new URLSearchParams();
  const name = clean(artist.name, 160);
  if (name) params.set('name', name);
  const id = clean(artist.id, 100);
  if (id) params.set('id', id);
  const source = clean(artist.source, 32);
  if (source) params.set('source', source);
  return `#/search/artist?${params.toString()}`;
}

export function playlistHash(playlist: PlaylistTarget): string {
  const params = new URLSearchParams();
  params.set('source', clean(playlist.source, 32));
  params.set('id', clean(playlist.id, 180));
  const title = clean(playlist.title, 200);
  if (title) params.set('title', title);
  const creator = clean(playlist.creator, 120);
  if (creator) params.set('creator', creator);
  const description = clean(playlist.description, 600);
  if (description) params.set('desc', description);
  const count = Number.isFinite(playlist.trackCount) ? Math.max(0, Math.round(playlist.trackCount ?? 0)) : 0;
  if (count > 0) params.set('count', String(count));
  const playCount = Number.isFinite(playlist.playCount) ? Math.max(0, Math.round(playlist.playCount ?? 0)) : 0;
  if (playCount > 0) params.set('plays', String(playCount));
  const tags = (playlist.tags ?? []).map((tag) => clean(tag, 24)).filter(Boolean).slice(0, 8);
  if (tags.length > 0) params.set('tags', tags.join(','));
  return `#/search/playlist?${params.toString()}`;
}

function parseCount(value: string | null): number {
  if (!value) return 0;
  const parsed = Number(value.replace(/,/g, ''));
  return Number.isFinite(parsed) ? Math.max(0, Math.round(parsed)) : 0;
}

/** 解析本模块拥有的 hash；不属于搜索升级的 hash 返回 null（交还现有主应用路由）。 */
export function parseSearchHash(hash: string): SearchRoute | null {
  const raw = typeof hash === 'string' ? hash.replace(/^#/, '') : '';
  if (raw !== '/search' && !raw.startsWith('/search?') && !raw.startsWith('/search/')) return null;
  const [path, queryString = ''] = raw.split('?', 2);
  const params = new URLSearchParams(queryString);
  if (path === '/search') {
    return { kind: 'search', q: clean(params.get('q') ?? '', MAX_QUERY_LENGTH), tab: asSearchKind(params.get('tab') ?? 'songs') };
  }
  if (path === '/search/artist') {
    const name = clean(params.get('name'), 160);
    const id = clean(params.get('id'), 100);
    if (!name && !id) return null;
    const target: ArtistTarget = { name: name || `歌手 ${id}` };
    if (id) target.id = id;
    const source = clean(params.get('source'), 32);
    if (source) target.source = source;
    return { kind: 'artist', target };
  }
  if (path === '/search/playlist') {
    const source = clean(params.get('source'), 32);
    const id = clean(params.get('id'), 180);
    if (!source || !id) return null;
    const target: PlaylistTarget = {
      source,
      id,
      title: clean(params.get('title'), 200) || '歌单详情',
      creator: clean(params.get('creator'), 120),
      description: clean(params.get('desc'), 600),
      trackCount: parseCount(params.get('count')),
      playCount: parseCount(params.get('plays')),
      tags: clean(params.get('tags'), 300)
        .split(',')
        .map((tag) => tag.trim())
        .filter(Boolean)
        .slice(0, 8),
    };
    return { kind: 'playlist', target };
  }
  return null;
}

export function searchRouteKey(route: SearchRoute): string {
  if (route.kind === 'search') return `search:${route.tab}:${route.q.trim()}`;
  if (route.kind === 'artist') return `artist:${route.target.source ?? ''}:${route.target.id ?? ''}:${route.target.name}`;
  return `playlist:${route.target.source}:${route.target.id}`;
}

/** 后退目标：直接打开的详情页退到对应分类的搜索页；从应用内进入的详情页回到真实上一页。 */
export function fallbackRouteForDetail(route: SearchRoute): SearchRoute | null {
  if (route.kind === 'artist') return { kind: 'search', q: route.target.name, tab: 'artists' };
  if (route.kind === 'playlist') return { kind: 'search', q: route.target.title ?? '', tab: 'playlists' };
  return null;
}
