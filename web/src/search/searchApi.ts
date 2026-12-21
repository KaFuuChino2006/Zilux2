/**
 * 搜索升级 API 层：
 * - 歌曲：并行调用宿主 /api/search（网易云 / QQ / 酷狗 / 汽水等已启用来源），单源失败宽容；
 * - 歌手：从各源歌曲结果的歌手字段抽取并合并，详情复用发现页歌手接口；
 * - 歌单：宿主暂无独立的歌单关键词搜索接口，因此从公开歌单广场池按标题/创建者/标签过滤，
 *   详情复用个人库的 /api/library/playlist（公开歌单匿名可读）。
 *
 * 所有函数只返回统一的数据结构（见 searchModel.ts），不直接操作 DOM。
 */

import { OnlineError, isMockOnline, searchOnline } from '../online/client';
import type { OnlineTrack } from '../online/types';
import { sourceIds } from '../online/sources';
import {
  discoverCover,
  fetchArtist as fetchDiscoverArtist,
  fetchPlaylists as fetchDiscoverPlaylists,
  fetchRecommendedPlaylists,
  type DiscoverSource,
} from '../online/discover';
import { fetchPlaylist as fetchLibraryPlaylist } from '../core/library';
import {
  aggregateArtists,
  asRecord,
  errorText,
  filterPlaylistPool,
  interleaveSongs,
  normalizeArtistRefs,
  normalizeName,
  normalizePlaylist,
  normalizeSearchTrack,
  pickId,
  pickNumber,
  pickString,
  type ArtistCandidate,
  type ArtistDetail,
  type ArtistTarget,
  type PlaylistDetail,
  type RawArtistSource,
  type SearchArtist,
  type SearchPageResult,
  type SearchPlaylist,
  type SearchTrack,
  type SourceFailure,
} from './searchModel';
import { sourceMeta } from '../online/sources';

export interface SearchSongsOptions {
  limit?: number;
  offset?: number;
  sources?: string[];
}

export interface SearchArtistsOptions {
  limit?: number;
  offset?: number;
  sources?: string[];
}

export interface SearchPlaylistsOptions {
  limit?: number;
  offset?: number;
  sources?: string[];
}

export interface PlaylistTarget {
  source: string;
  id: string;
  title?: string;
  cover?: string;
  creator?: string;
  description?: string;
  trackCount?: number;
  playCount?: number;
  tags?: string[];
  key?: string;
}

const MAX_QUERY_LENGTH = 100;
const MAX_SEARCH_LIMIT = 50;
const DISCOVER_PLAYLIST_SOURCES: readonly DiscoverSource[] = ['netease', 'qq'];

function normalizeQuery(query: string): string {
  return typeof query === 'string' ? query.trim().slice(0, MAX_QUERY_LENGTH) : '';
}

function clampInt(value: number | undefined, fallback: number, min: number, max: number): number {
  const numeric = typeof value === 'number' && Number.isFinite(value) ? Math.trunc(value) : fallback;
  return Math.max(min, Math.min(max, numeric));
}

/** 当前可用于歌曲搜索的来源（按宿主登记的可见、已启用来源）。 */
export function searchableSources(): string[] {
  const list = sourceIds().filter((id) => id !== 'local');
  return list.length > 0 ? list : ['netease', 'qq'];
}

function emptyPage<T>(failures: SourceFailure[] = [], succeeded: string[] = []): SearchPageResult<T> {
  return { items: [], hasMore: false, total: 0, failures, succeeded };
}

function safeErrorText(error: unknown): string {
  return errorText(error);
}

function normalizeTrackForSearch(track: OnlineTrack, fallbackSource: string): SearchTrack {
  const raw = asRecord(track);
  const source = (typeof raw.source === 'string' && raw.source) || fallbackSource;
  const normalized = normalizeSearchTrack({ ...track, source });
  const artistId = pickId(raw, ['artistId', 'artist_id']);
  if (artistId && normalized.artists && normalized.artists.length > 0 && !normalized.artists[0].id) {
    normalized.artists[0] = { ...normalized.artists[0], id: artistId, source };
  }
  return normalized;
}

/**
 * 歌曲搜索：各来源并行请求，按来源交错合并去重，支持 offset/limit 分页。
 * 任一来源失败只记入 failures；其余来源仍正常返回。
 */
export async function searchSongs(query: string, options: SearchSongsOptions = {}): Promise<SearchPageResult<SearchTrack>> {
  const q = normalizeQuery(query);
  if (!q) return emptyPage<SearchTrack>();
  const offset = clampInt(options.offset, 0, 0, 100_000);
  const limit = clampInt(options.limit, 12, 1, 50);
  const requestedSources = Array.isArray(options.sources) && options.sources.length > 0 ? options.sources : searchableSources();
  const sources = [...new Set(requestedSources.filter((item): item is string => typeof item === 'string' && item.length > 0))];
  if (sources.length === 0) return emptyPage<SearchTrack>();
  // 宿主单源上限 50 首；需要凑够 offset+limit 时必须一次取回足够多的总量（宿主无 offset 参数）。
  const perSourceLimit = Math.min(MAX_SEARCH_LIMIT, offset + limit);

  const settled = await Promise.allSettled(sources.map((source) => searchOnline(source, q, perSourceLimit)));
  const groups: Array<{ source: string; items: SearchTrack[] }> = [];
  const failures: SourceFailure[] = [];
  const succeeded: string[] = [];
  settled.forEach((result, index) => {
    const source = sources[index];
    if (result.status === 'rejected') {
      failures.push({ source, message: safeErrorText(result.reason) });
      return;
    }
    succeeded.push(source);
    const rawTracks = Array.isArray(result.value?.tracks) ? result.value.tracks : [];
    const seen = new Set<string>();
    const items: SearchTrack[] = [];
    for (const rawTrack of rawTracks) {
      if (!rawTrack || typeof rawTrack !== 'object') continue;
      const track = normalizeTrackForSearch(rawTrack as OnlineTrack, source);
      const dedupe = `${track.source}:${track.id || `${track.title}|${track.artist}`}`;
      if (seen.has(dedupe)) continue;
      seen.add(dedupe);
      items.push(track);
    }
    groups.push({ source, items });
  });
  const merged = interleaveSongs(groups, MAX_SEARCH_LIMIT);
  const items = merged.slice(offset, offset + limit);
  return {
    items,
    hasMore: offset + limit < merged.length,
    total: merged.length,
    failures,
    succeeded,
  };
}

/** 从歌曲列表的歌手字段抽取某个来源的候选歌手（同源按规范化名字聚合）。 */
export function collectArtistCandidates(source: string, tracks: ReadonlyArray<SearchTrack>, query: string): ArtistCandidate[] {
  const q = normalizeName(query);
  const buckets = new Map<string, ArtistCandidate & { frequency: number; primary: number }>();
  for (const track of tracks) {
    const refs = track.artists && track.artists.length > 0 ? track.artists : normalizeArtistRefs(track.artist, source);
    refs.forEach((ref, index) => {
      const normalized = normalizeName(ref.name);
      if (!normalized) return;
      const existing = buckets.get(normalized);
      const isPrimary = index === 0;
      if (!existing) {
        buckets.set(normalized, {
          source: ref.source || source,
          id: ref.id,
          name: ref.name,
          avatar: ref.avatar,
          cover: ref.avatar,
          description: '',
          trackCount: 1,
          albumCount: 0,
          score: 0,
          frequency: 1,
          primary: isPrimary ? 1 : 0,
        });
      } else {
        existing.frequency += 1;
        if (isPrimary) existing.primary += 1;
        if (!existing.id && ref.id) {
          existing.id = ref.id;
          existing.source = ref.source || source;
        }
        if (!existing.avatar && ref.avatar) {
          existing.avatar = ref.avatar;
          existing.cover = ref.avatar;
        }
      }
    });
  }
  const queryMatches = (name: string | undefined) => {
    if (!name) return false;
    const normalized = normalizeName(name);
    return !!q && (normalized === q || normalized.includes(q) || q.includes(normalized));
  };
  return [...buckets.values()]
    .map((entry, rank) => {
      // 名字命中关键词的歌手（含客串）优先，其次按在本源曲目中的出现频率与主唱次数排序。
      const score = entry.frequency * 18 + entry.primary * 9 + (queryMatches(entry.name) ? 60 : 0);
      return {
        source: entry.source,
        id: entry.id,
        name: entry.name,
        avatar: entry.avatar,
        cover: entry.cover,
        description: '',
        trackCount: entry.frequency,
        albumCount: 0,
        score: Math.min(250, score),
        rank,
      } satisfies ArtistCandidate;
    })
    .sort((a, b) => (b.score ?? 0) - (a.score ?? 0) || (a.rank ?? 0) - (b.rank ?? 0));
}

/**
 * 歌手搜索：并行拉取各来源的歌曲命中，抽取歌手并跨源合并（同名去重、相关度 + 热度排序）。
 * 网易云 / QQ 的歌手候选带真实 id，可继续进入独立歌手页拉取详情。
 */
export async function searchArtists(query: string, options: SearchArtistsOptions = {}): Promise<SearchPageResult<SearchArtist>> {
  const q = normalizeQuery(query);
  if (!q) return emptyPage<SearchArtist>();
  const offset = clampInt(options.offset, 0, 0, 10_000);
  const limit = clampInt(options.limit, 12, 1, 30);
  const requestedSources = Array.isArray(options.sources) && options.sources.length > 0 ? options.sources : searchableSources();
  const sources = [...new Set(requestedSources.filter((item): item is string => typeof item === 'string' && item.length > 0))];
  if (sources.length === 0) return emptyPage<SearchArtist>();
  // 歌手来自单源前 50 首匹配歌曲的歌手字段，一次取满以保证结果稳定。
  const settled = await Promise.allSettled(sources.map((source) => searchOnline(source, q, MAX_SEARCH_LIMIT)));
  const rawSources: RawArtistSource[] = [];
  settled.forEach((result, index) => {
    const source = sources[index];
    if (result.status === 'rejected') {
      rawSources.push({ source, error: result.reason });
      return;
    }
    const tracks = Array.isArray(result.value?.tracks)
      ? result.value.tracks.filter((item): item is OnlineTrack => !!item && typeof item === 'object').map((track) => normalizeTrackForSearch(track, source))
      : [];
    rawSources.push({ source, items: collectArtistCandidates(source, tracks, q) });
  });
  const all = aggregateArtists(rawSources, q, 1_000);
  return {
    items: all.items.slice(offset, offset + limit),
    hasMore: offset + limit < all.total,
    total: all.total,
    failures: all.failures,
    succeeded: all.succeeded,
  };
}

function playlistFromPoolItem(raw: unknown, fallbackSource: string): SearchPlaylist | null {
  const item = normalizePlaylist(raw, fallbackSource);
  if (!item) return null;
  item.cover = discoverCover(item.cover);
  return item;
}

interface PlaylistPoolLoad {
  pool: SearchPlaylist[];
  failures: SourceFailure[];
  succeeded: string[];
}

/** 并行加载公开歌单池：网易云/QQ 热门歌单各一页 + 汽水推荐歌单。 */
async function loadPlaylistPool(sources?: string[]): Promise<PlaylistPoolLoad> {
  const allowed = sources && sources.length > 0 ? new Set(sources) : null;
  const jobs: Array<Promise<{ source: string; raw: unknown }>> = [];
  for (const source of DISCOVER_PLAYLIST_SOURCES) {
    if (allowed && !allowed.has(source)) continue;
    jobs.push(
      fetchDiscoverPlaylists(source, '全部', 'hot', 0, 60).then((res) => ({ source, raw: res.playlists })),
    );
  }
  if (!allowed || allowed.has('soda')) {
    jobs.push(fetchRecommendedPlaylists('soda', 0, 60).then((res) => ({ source: 'soda', raw: res.playlists })));
  }
  const settled = await Promise.allSettled(jobs);
  const pool: SearchPlaylist[] = [];
  const failures: SourceFailure[] = [];
  const succeeded: string[] = [];
  settled.forEach((result, index) => {
    // 每个任务都包了 source 字段；失败时从任务闭包外无法读取，用固定顺序还原来源。
    const fallbackOrder = [
      ...DISCOVER_PLAYLIST_SOURCES.filter((source) => !allowed || allowed.has(source)),
      ...(!allowed || allowed.has('soda') ? ['soda'] : []),
    ];
    const source = fallbackOrder[index] ?? 'playlist';
    if (result.status === 'rejected') {
      failures.push({ source, message: safeErrorText(result.reason) });
      return;
    }
    const payload = result.value;
    succeeded.push(payload.source || source);
    const rawList = Array.isArray(payload.raw) ? payload.raw : [];
    for (const raw of rawList) {
      const item = playlistFromPoolItem(raw, payload.source || source);
      if (item) pool.push(item);
    }
  });
  return { pool, failures, succeeded };
}

/**
 * 歌单搜索：从公开歌单池按标题 / 创建者 / 标签过滤，相关度 + 热度排序。
 * 宿主不提供歌单词搜索接口；未命中时返回空列表（不伪造结果），单源失败会放在 failures。
 */
export async function searchPlaylists(query: string, options: SearchPlaylistsOptions = {}): Promise<SearchPageResult<SearchPlaylist>> {
  const q = normalizeQuery(query);
  if (!q) return emptyPage<SearchPlaylist>();
  const offset = clampInt(options.offset, 0, 0, 10_000);
  const limit = clampInt(options.limit, 18, 1, 60);
  const loaded = await loadPlaylistPool(options.sources);
  const matched = filterPlaylistPool(loaded.pool, q, 1_000);
  return {
    items: matched.slice(offset, offset + limit),
    hasMore: offset + limit < matched.length,
    total: matched.length,
    failures: loaded.failures,
    succeeded: loaded.succeeded,
  };
}

function isDiscoverDetailSource(source: string): source is DiscoverSource {
  return source === 'netease' || source === 'qq';
}

function primaryTrack(track: DiscoverLikeTrack, source: string): SearchTrack {
  return normalizeTrackForSearch(track as OnlineTrack, source);
}

type DiscoverLikeTrack = OnlineTrack & { artistId?: string; albumId?: string };

function normalizeDiscoverArtistTracks(tracks: ReadonlyArray<DiscoverLikeTrack>, source: string): SearchTrack[] {
  return tracks.map((track) => primaryTrack(track, source));
}

function sameArtistName(a: string, b: string): boolean {
  const left = normalizeName(a);
  const right = normalizeName(b);
  return !!left && !!right && left === right;
}

/** 通过歌曲搜索解析某位歌手在可拉详情的来源（网易云/QQ）中的 id。 */
async function resolveDiscoverArtist(target: ArtistTarget): Promise<{ source: DiscoverSource; id: string } | null> {
  const sources: DiscoverSource[] = isDiscoverDetailSource(target.source || '')
    ? [target.source as DiscoverSource]
    : ['netease', 'qq'];
  const settled = await Promise.allSettled(sources.map((source) => searchOnline(source, target.name, 20)));
  for (let index = 0; index < settled.length; index += 1) {
    const result = settled[index];
    if (result.status !== 'fulfilled') continue;
    const source = sources[index];
    const tracks = Array.isArray(result.value?.tracks) ? result.value.tracks : [];
    for (const raw of tracks) {
      const track = normalizeTrackForSearch(raw as OnlineTrack, source);
      const refs = track.artists ?? [];
      const matchIndex = refs.findIndex((ref) => sameArtistName(ref.name, target.name));
      if (matchIndex < 0) continue;
      const ref = refs[matchIndex];
      let id = ref.id || '';
      if (!id && matchIndex === 0) id = pickId(asRecord(raw), ['artistId', 'artist_id']);
      if (id) return { source, id };
    }
  }
  return null;
}

async function searchFallbackArtistTracks(name: string): Promise<SearchTrack[]> {
  const result = await searchSongs(name, { limit: 50 });
  const matched = result.items.filter((track) => {
    const refs = track.artists ?? normalizeArtistRefs(track.artist, track.source);
    return refs.some((ref) => sameArtistName(ref.name, name));
  });
  return matched;
}

/**
 * 歌手独立页数据：优先调用发现页歌手详情（简介/头像/热门歌曲/专辑），
 * 对没有详情接口的来源（酷狗/汽水等）退化为按名字聚合的歌曲列表。
 */
export async function fetchArtistDetail(target: ArtistTarget | string): Promise<ArtistDetail> {
  const artist: ArtistTarget = typeof target === 'string' ? { name: target } : target;
  const name = typeof artist.name === 'string' ? artist.name.trim() : '';
  if (!name) throw new Error('歌手信息不完整，无法打开');
  const targetSource = typeof artist.source === 'string' ? artist.source : '';
  const targetId = artist.id === undefined || artist.id === null ? '' : String(artist.id).trim();
  let resolved: { source: DiscoverSource; id: string } | null = null;
  if (isDiscoverDetailSource(targetSource) && targetId) resolved = { source: targetSource, id: targetId };
  else resolved = await resolveDiscoverArtist({ ...artist, name, source: targetSource, id: targetId });

  if (resolved) {
    const detail = await fetchDiscoverArtist(resolved.source, resolved.id, 50);
    const hotTracks = Array.isArray(detail.hotSongs)
      ? normalizeDiscoverArtistTracks(detail.hotSongs as DiscoverLikeTrack[], resolved.source)
      : [];
    return {
      id: detail.id || resolved.id,
      source: detail.source || resolved.source,
      name: detail.name || name,
      avatar: discoverCover(detail.avatar || detail.cover || artist.avatar || artist.cover),
      cover: discoverCover(detail.cover || detail.avatar || artist.cover || artist.avatar),
      description: detail.description || artist.description || '',
      trackCount: hotTracks.length,
      hotTracks,
      albums: (Array.isArray(detail.albums) ? detail.albums : []).map((album) => ({
        id: album.id,
        title: album.title,
        cover: discoverCover(album.cover),
        year: album.year,
        count: album.count,
      })),
    };
  }

  // 无发现详情可用：按名字跨源搜索并仅保留确实由该歌手（含合作）演唱的曲目。
  const hotTracks = await searchFallbackArtistTracks(name);
  if (hotTracks.length === 0) throw new Error('暂未找到这位歌手的歌曲或专辑信息');
  const first = hotTracks[0];
  return {
    id: targetId || first.artists?.[0]?.id || '',
    source: targetSource || first.source,
    name,
    avatar: discoverCover(artist.avatar || artist.cover || ''),
    cover: discoverCover(artist.cover || artist.avatar || first.cover || ''),
    description: artist.description || '',
    trackCount: hotTracks.length,
    hotTracks,
    albums: [],
  };
}

function normalizePlaylistTarget(target: PlaylistTarget | SearchPlaylist): PlaylistTarget {
  const record = asRecord(target);
  return {
    source: pickString(record, ['source']),
    id: pickString(record, ['id']),
    title: pickString(record, ['title']),
    cover: pickString(record, ['cover']),
    creator: pickString(record, ['creator']),
    description: pickString(record, ['description']),
    trackCount: pickNumber(record, ['trackCount', 'count']),
    playCount: pickNumber(record, ['playCount']),
    tags: Array.isArray(record.tags) ? record.tags.filter((tag): tag is string => typeof tag === 'string') : [],
  };
}

/**
 * 歌单独立页数据：宿主 /api/library/playlist（公开歌单可分页读取）。
 * 标题/创建者等元数据优先取搜索上下文，宿主只返回曲目与计数。
 */
export async function fetchPlaylistDetail(
  target: PlaylistTarget | SearchPlaylist,
  options: { offset?: number; limit?: number } = {},
): Promise<PlaylistDetail> {
  const info = normalizePlaylistTarget(target);
  if (!info.source || !info.id) throw new Error('歌单信息不完整，无法打开');
  const offset = clampInt(options.offset, 0, 0, 100_000);
  const limit = clampInt(options.limit, 200, 1, 500);
  const detail = await fetchLibraryPlaylist(info.source, info.id, offset, limit);
  const tracks = Array.isArray(detail.tracks)
    ? detail.tracks.map((track) => normalizeTrackForSearch(track, detail.source || info.source))
    : [];
  return {
    id: detail.id || info.id,
    source: detail.source || info.source,
    title: info.title || detail.title || '未命名歌单',
    cover: discoverCover(detail.cover || info.cover || ''),
    creator: info.creator || '未知创建者',
    description: info.description || '',
    tags: info.tags ?? [],
    trackCount: info.trackCount || detail.count || tracks.length,
    playCount: info.playCount || 0,
    tracks,
    hasMore: !!detail.hasMore,
  };
}

export { OnlineError, isMockOnline };

/** 供详情页提示来源名称（纯同步）。 */
export function sourceLabelFor(source: string): string {
  return sourceMeta(source).label || source || '音乐来源';
}
