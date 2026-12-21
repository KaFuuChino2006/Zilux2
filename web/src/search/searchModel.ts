import type { OnlineTrack } from '../online/types';
import { isLinkableArtistName, resolveArtistRefs as resolveLinkArtistRefs, splitArtistNames as splitLinkArtistNames } from '../ui/artistLinks';

/** 搜索面板的三个独立分类（顺序与界面一致）。 */
export type SearchKind = 'songs' | 'artists' | 'playlists';

export const SEARCH_KINDS: readonly SearchKind[] = ['songs', 'artists', 'playlists'];

/** 歌手入口统一使用的数据形状（也由 artistPage.ts 对外导出）。 */
export interface ArtistTarget {
  name: string;
  id?: string | number;
  source?: string;
  avatar?: string;
  cover?: string;
  description?: string;
}

/** 歌曲行里可单独点击的歌手引用。 */
export interface ArtistRef {
  name: string;
  id?: string;
  source?: string;
  avatar?: string;
}

/** 搜索返回的歌曲：保留 OnlineTrack 的全部播放字段，补充规范化的歌手引用。 */
export type SearchTrack = OnlineTrack & {
  artists?: ArtistRef[];
};

export interface SearchArtist {
  key: string;
  id: string;
  source: string;
  name: string;
  avatar: string;
  cover: string;
  description: string;
  trackCount: number;
  albumCount: number;
  sources: string[];
  score: number;
}

export interface SearchPlaylist {
  key: string;
  id: string;
  source: string;
  title: string;
  cover: string;
  creator: string;
  description: string;
  trackCount: number;
  playCount: number;
  tags: string[];
}

export interface SearchAlbum {
  id: string;
  title: string;
  cover: string;
  year: string;
  count: number;
}

export interface ArtistDetail {
  id: string;
  source: string;
  name: string;
  avatar: string;
  cover: string;
  description: string;
  trackCount: number;
  hotTracks: SearchTrack[];
  albums: SearchAlbum[];
}

export interface PlaylistDetail {
  id: string;
  source: string;
  title: string;
  cover: string;
  creator: string;
  description: string;
  tags: string[];
  trackCount: number;
  playCount: number;
  tracks: SearchTrack[];
  /** 宿主/数据源是否声明还有后续分页。 */
  hasMore: boolean;
}

export interface SourceFailure {
  source: string;
  message: string;
}

export interface SearchPageResult<T> {
  items: T[];
  hasMore: boolean;
  total: number;
  failures: SourceFailure[];
  /** 实际返回了数据的来源（用于界面的聚合来源提示）。 */
  succeeded: string[];
}

export interface ArtistCandidate {
  source: string;
  id?: string | number;
  name?: string;
  avatar?: string;
  cover?: string;
  description?: string;
  trackCount?: number;
  albumCount?: number;
  /** 数据源给出的热度或相关度，数值越大越靠前。 */
  score?: number;
  /** 同一来源内的原始顺序，用于同分稳定排序。 */
  rank?: number;
}

export interface RawArtistSource {
  source: string;
  items?: unknown;
  error?: unknown;
}

export function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}

export function pickString(record: Record<string, unknown>, keys: readonly string[]): string {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
    if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  }
  return '';
}

export function pickId(record: Record<string, unknown>, keys: readonly string[]): string {
  return pickString(record, keys);
}

export function pickNumber(record: Record<string, unknown>, keys: readonly string[]): number {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === 'number' && Number.isFinite(value)) return Math.max(0, Math.round(value));
    if (typeof value === 'string' && value.trim()) {
      const parsed = Number(value.replace(/,/g, '').trim());
      if (Number.isFinite(parsed)) return Math.max(0, Math.round(parsed));
    }
  }
  return 0;
}

/** 将接口里的字符串/数字 id 统一成有限字符串；无效值返回空串。 */
export function toEntityId(value: unknown): string {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return /^[A-Za-z0-9_.:-]+$/.test(trimmed) ? trimmed : '';
  }
  return '';
}

/** 规范化名称：全半角统一、忽略大小写、空白和常见装饰标点。 */
export function normalizeName(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value
    .normalize('NFKC')
    .toLocaleLowerCase()
    .replace(/[\s·•.\-–—_'"‘’“”`()（）[\]【】《》<>]/g, '');
}

export function cleanText(value: unknown): string {
  return typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '';
}

/**
 * 歌手拆分与「歌曲下方多歌手链接」共用 artistLinks.ts 的同一套规则：
 * 字符串只在明确分隔符处切分，`AC/DC`、`Guns N' Roses`、`Simon & Garfunkel` 等不误拆；
 * 来源已经给出歌手数组时严格逐项读取（数组里的单个名字不再二次切分）。
 */
export function splitArtistNames(raw: unknown): string[] {
  if (typeof raw !== 'string') return [];
  return splitLinkArtistNames(raw)
    .map((name) => cleanText(name))
    .filter((name) => !!name && isLinkableArtistName(name));
}

export function normalizeArtistRefs(raw: unknown, source = ''): ArtistRef[] {
  const refs: ArtistRef[] = [];
  const seen = new Set<string>();
  const push = (nameValue: unknown, record?: { id?: unknown; source?: unknown; avatar?: unknown }) => {
    const name = cleanText(nameValue);
    if (!name || !isLinkableArtistName(name)) return;
    const id = record ? toEntityId(record.id) : '';
    const sourceId = cleanText(record?.source) || source;
    const avatar = cleanText(record?.avatar);
    const dedupe = `${normalizeName(name)}|${id}`;
    if (seen.has(dedupe)) return;
    seen.add(dedupe);
    const ref: ArtistRef = { name };
    if (id) ref.id = id;
    if (sourceId) ref.source = sourceId;
    if (avatar) ref.avatar = avatar;
    refs.push(ref);
  };
  const pushStructured = (item: unknown) => {
    const record = asRecord(item);
    const resolved = resolveLinkArtistRefs([record])[0];
    if (!resolved) return;
    // 旧宿主可能用 singerPic / singerAvatar 命名头像；链接规则已覆盖其余常见字段。
    const avatar = resolved.avatar || pickString(record, ['singerPic', 'singerAvatar', 'avatarUrl']);
    push(resolved.name, { id: resolved.id, source: resolved.source || source, avatar });
  };
  if (typeof raw === 'string' || typeof raw === 'number') {
    const text = typeof raw === 'string' ? raw : String(raw);
    for (const name of splitArtistNames(text)) push(name, { source });
  } else if (Array.isArray(raw)) {
    for (const item of raw) {
      if (typeof item === 'string' || typeof item === 'number') {
        // 结构化数组逐项保留，与 artistLinks.resolveArtistRefs 的 strict-array 行为一致。
        push(typeof item === 'string' ? item : String(item), { source });
      } else if (item && typeof item === 'object') {
        pushStructured(item);
      }
    }
  } else if (raw && typeof raw === 'object') {
    pushStructured(raw);
  }
  return refs;
}

/** 兼容后端已带 artists / singer / ar 等字段的歌曲，统一补齐 artists。 */
export function normalizeSearchTrack(track: OnlineTrack, artistRaw?: unknown): SearchTrack {
  const record = asRecord(track);
  let raw = artistRaw;
  if (raw === undefined) {
    if (Array.isArray(record.artists) || typeof record.artists === 'string') raw = record.artists;
    else if (Array.isArray(record.ar) || typeof record.ar === 'string') raw = record.ar;
    else if (Array.isArray(record.singer) || typeof record.singer === 'string') raw = record.singer;
    else if (record.singers !== undefined) raw = record.singers;
    else raw = record.artist;
  }
  let artists = normalizeArtistRefs(raw, cleanText(record.source));
  if (artists.length === 0) {
    const fallback = cleanText(track.artist);
    artists = normalizeArtistRefs(fallback, cleanText(record.source));
  }
  // 现有队列/播放器与旧列表仍读取字符串 artist；结构化来源（如 QQ 只给 singer）必须补齐展示文本。
  const artist = cleanText(track.artist) || artists.map((item) => item.name).join(' / ');
  return { ...track, artist, artists };
}

/** 给歌曲行准备展示文本（纯函数，可单测）。 */
export function trackArtistText(track: { artists?: ArtistRef[]; artist?: unknown }): string {
  const refs = track.artists ?? normalizeArtistRefs(track.artist);
  if (refs.length > 0) return refs.map((item) => item.name).join(' / ');
  return cleanText(track.artist) || '未知歌手';
}

/** 合并来自多个来源的同一歌手，并按「与关键词的相关度 + 数据源热度」排序。 */
export function mergeArtistCandidates(
  rawProviders: ReadonlyArray<{ source: string; items: ReadonlyArray<ArtistCandidate> }>,
  query: string,
  limit = 12,
): SearchArtist[] {
  const normalizedQuery = normalizeName(query);
  const buckets = new Map<string, SearchArtist & { bestRank: number }>();
  let sourceOrder = 0;
  for (const provider of rawProviders) {
    let rank = 0;
    for (const candidate of provider.items) {
      const name = cleanText(candidate.name);
      const normalized = normalizeName(name);
      if (!name || !normalized) continue;
      const source = cleanText(candidate.source) || provider.source;
      const sourceId = toEntityId(candidate.id);
      const key = normalized;
      const baseScore = normalizedQuery
        ? normalized === normalizedQuery
          ? 1000
          : normalized.startsWith(normalizedQuery)
            ? 700
            : normalized.includes(normalizedQuery)
              ? 550
              : normalizedQuery.includes(normalized) && normalized.length >= 2
                ? 350
                : 80
        : 100;
      const popularity = Number.isFinite(candidate.score) ? Math.max(0, Math.min(250, candidate.score ?? 0)) : 0;
      const score = baseScore + popularity + Math.max(0, 20 - rank) * 0.25;
      const rankValue = candidate.rank ?? rank;
      const existing = buckets.get(key);
      if (!existing) {
        buckets.set(key, {
          key,
          id: sourceId,
          source,
          name,
          avatar: cleanText(candidate.avatar) || cleanText(candidate.cover),
          cover: cleanText(candidate.cover) || cleanText(candidate.avatar),
          description: cleanText(candidate.description),
          trackCount: Math.max(0, Math.round(candidate.trackCount ?? 0)),
          albumCount: Math.max(0, Math.round(candidate.albumCount ?? 0)),
          sources: [source],
          score,
          bestRank: sourceOrder * 100 + rankValue,
        });
      } else {
        if (score > existing.score) {
          existing.score = score;
          if (sourceId) {
            existing.id = sourceId;
            existing.source = source;
          }
          if (cleanText(candidate.avatar)) existing.avatar = cleanText(candidate.avatar);
          if (cleanText(candidate.cover)) existing.cover = cleanText(candidate.cover);
        }
        if (!existing.id && sourceId) {
          existing.id = sourceId;
          existing.source = source;
        }
        if (!existing.avatar) existing.avatar = cleanText(candidate.avatar) || cleanText(candidate.cover);
        if (!existing.cover) existing.cover = cleanText(candidate.cover) || cleanText(candidate.avatar);
        if (cleanText(candidate.description).length > existing.description.length) {
          existing.description = cleanText(candidate.description);
        }
        if ((candidate.trackCount ?? 0) > existing.trackCount) existing.trackCount = Math.round(candidate.trackCount ?? 0);
        if ((candidate.albumCount ?? 0) > existing.albumCount) existing.albumCount = Math.round(candidate.albumCount ?? 0);
        if (!existing.sources.includes(source)) existing.sources.push(source);
      }
      rank += 1;
    }
    sourceOrder += 1;
  }
  return [...buckets.values()]
    .sort((a, b) => b.score - a.score || a.bestRank - b.bestRank || a.name.localeCompare(b.name, 'zh-CN'))
    .slice(0, Math.max(0, limit))
    .map(({ bestRank: _bestRank, ...artist }) => artist);
}

/** 由各源的原始歌手应答生成统一列表；单源错误不会影响其它源。 */
export function aggregateArtists(
  rawSources: ReadonlyArray<RawArtistSource>,
  query: string,
  limit = 12,
): SearchPageResult<SearchArtist> {
  const providers: Array<{ source: string; items: ArtistCandidate[] }> = [];
  const failures: SourceFailure[] = [];
  const succeeded: string[] = [];
  for (const entry of rawSources) {
    if (entry.error !== undefined && entry.error !== null) {
      failures.push({ source: entry.source, message: errorText(entry.error) });
      continue;
    }
    let items: unknown = entry.items;
    if (items && typeof items === 'object' && !Array.isArray(items)) {
      const record = asRecord(items);
      if (Array.isArray(record.artists)) items = record.artists;
      else if (Array.isArray(record.items)) items = record.items;
      else if (Array.isArray(record.list)) items = record.list;
    }
    const candidates: ArtistCandidate[] = [];
    if (Array.isArray(items)) {
      for (const item of items) {
        const record = asRecord(item);
        const name = pickString(record, ['name', 'artistName', 'singerName', 'title']);
        if (!name) continue;
        const candidate: ArtistCandidate = {
          source: entry.source,
          id: pickId(record, ['id', 'mid', 'artistId', 'singerId', 'code']),
          name,
          avatar: pickString(record, ['avatar', 'picUrl', 'img1v1Url', 'cover', 'img', 'singerPic', 'avatarUrl']),
          cover: pickString(record, ['cover', 'picUrl', 'avatar', 'img', 'singerPic', 'avatarUrl']),
          description: pickString(record, ['description', 'desc', 'briefDesc', 'introduction', 'intro']),
          trackCount: pickNumber(record, ['trackCount', 'songCount', 'musicSize', 'songNum']),
          albumCount: pickNumber(record, ['albumCount', 'albumSize', 'albumNum']),
          score: pickNumber(record, ['score', 'hot', 'heat', 'hotValue', 'fans']),
          rank: candidates.length,
        };
        candidates.push(candidate);
      }
    }
    succeeded.push(entry.source);
    providers.push({ source: entry.source, items: candidates });
  }
  const all = mergeArtistCandidates(providers, query, Number.MAX_SAFE_INTEGER);
  return {
    items: all.slice(0, Math.max(0, limit)),
    hasMore: false,
    total: all.length,
    failures,
    succeeded,
  };
}

function normalizeTags(value: unknown): string[] {
  const raw = Array.isArray(value) ? value.flat(Infinity) : typeof value === 'string' ? value.split(/[,，、;；/|]/) : [];
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item === 'string' || typeof item === 'number') {
      const name = cleanText(typeof item === 'number' ? String(item) : item);
      if (name && !out.includes(name)) out.push(name);
    }
  }
  return out;
}

/** 将发现页/详情/搜索结果中的歌单字段统一。无效数据返回 null。 */
export function normalizePlaylist(raw: unknown, fallbackSource = ''): SearchPlaylist | null {
  const record = asRecord(raw);
  const source = cleanText(record.source) || fallbackSource;
  const id = pickId(record, ['id', 'dissid', 'tid', 'playlistId', 'dirid']);
  const title = pickString(record, ['title', 'name', 'dissName', 'dissname', 'playlistName']);
  // 没有 id 或没有标题的记录无法打开详情。
  if (!id || !title) return null;
  const creatorRaw = record.creator;
  const creatorRecord = asRecord(creatorRaw);
  const creator =
    (typeof creatorRaw === 'string' ? cleanText(creatorRaw) : '') ||
    pickString(creatorRecord, ['name', 'nickname', 'nickName', 'title', 'uin']) ||
    pickString(record, ['creatorName', 'creator_name', 'nickname', 'nickName', 'author', 'nicknameStr']) ||
    '未知创建者';
  const playCount = pickNumber(record, ['playCount', 'playcount', 'play_count', 'listenerCount', 'listenCount', 'listen_num']);
  return {
    key: `${source}:${id}`,
    id,
    source,
    title,
    cover: pickString(record, ['cover', 'coverImgUrl', 'pic', 'imgurl', 'coverUrl', 'picUrl', 'artwork', 'logo']),
    creator,
    description: pickString(record, ['description', 'desc', 'introduction', 'intro', 'dissIntro']),
    trackCount: pickNumber(record, ['trackCount', 'count', 'songCount', 'total', 'total_song_num', 'song_cnt']),
    playCount,
    tags: normalizeTags([record.tags, record.tag, record.category]),
  };
}

/** 从歌单池里按标题 / 创建者 / 标签匹配；无匹配时不返回无关内容。 */
export function filterPlaylistPool(pool: ReadonlyArray<SearchPlaylist>, query: string, limit = 18): SearchPlaylist[] {
  const normalizedQuery = normalizeName(query);
  if (!normalizedQuery) return [];
  const matched: Array<{ item: SearchPlaylist; score: number; order: number }> = [];
  const seen = new Set<string>();
  pool.forEach((item, order) => {
    if (seen.has(item.key) || !item.title) return;
    const title = normalizeName(item.title);
    const creator = normalizeName(item.creator);
    const tags = item.tags.map(normalizeName).filter(Boolean);
    let score = 0;
    if (title === normalizedQuery) score = 1000;
    else if (title.startsWith(normalizedQuery)) score = 800;
    else if (title.includes(normalizedQuery)) score = 650;
    else if (creator === normalizedQuery) score = 500;
    else if (creator.includes(normalizedQuery)) score = 420;
    else if (tags.some((tag) => tag === normalizedQuery)) score = 360;
    else if (tags.some((tag) => tag.includes(normalizedQuery))) score = 300;
    if (score <= 0) return;
    seen.add(item.key);
    matched.push({ item, score: score + Math.min(99, Math.log10(item.playCount + 10) * 12), order });
  });
  matched.sort((a, b) => b.score - a.score || b.item.trackCount - a.item.trackCount || a.order - b.order);
  return matched.slice(0, Math.max(0, limit)).map((entry) => entry.item);
}

/** 纯函数：把已拿到的歌单池划分为命中与空结果；保留单源失败列表。 */
export function aggregatePlaylistPool(
  pool: ReadonlyArray<SearchPlaylist>,
  query: string,
  limit = 18,
): SearchPageResult<SearchPlaylist> {
  const items = filterPlaylistPool(pool, query, limit);
  const succeeded = new Set<string>();
  pool.forEach((item) => {
    if (normalizeName(item.title).includes(normalizeName(query))) succeeded.add(item.source);
  });
  return { items, hasMore: false, total: items.length, failures: [], succeeded: [...succeeded] };
}

/** 接口的 message / 字符串 / 对象错误统一转成可展示文案。 */
export function errorText(error: unknown): string {
  if (error instanceof Error && error.message.trim()) return error.message.trim();
  if (typeof error === 'string' && error.trim()) return error.trim();
  if (error && typeof error === 'object') {
    const record = asRecord(error);
    const message = pickString(record, ['message', 'error', 'msg', 'hint']);
    if (message) return message;
  }
  return '数据源暂时不可用';
}

/** 以「来源 + 相关度」交错合并歌曲列表，避免排序被单一平台包揽。 */
export function interleaveSongs<T>(
  groups: ReadonlyArray<{ source: string; items: ReadonlyArray<T> }>,
  limitPerSource = 50,
): T[] {
  const capped = groups.map((group) => group.items.slice(0, Math.max(0, limitPerSource)));
  const maxLength = capped.reduce((max, items) => Math.max(max, items.length), 0);
  const out: T[] = [];
  for (let index = 0; index < maxLength; index += 1) {
    for (const items of capped) {
      if (index < items.length) out.push(items[index]);
    }
  }
  return out;
}
