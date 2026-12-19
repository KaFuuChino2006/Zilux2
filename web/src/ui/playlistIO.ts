import type { OnlineTrack } from '../online/types';

export interface PlaylistFile {
  app: 'Zilux2';
  kind: 'zilux2-playlist';
  version: 1;
  exportedAt: string;
  name: string;
  tracks: OnlineTrack[];
}

export type PlaylistEntry =
  | { track: OnlineTrack }
  | { query: { title: string; artist: string; durationMs: number } };

export interface ParsedPlaylist {
  format: 'json' | 'm3u';
  name: string;
  entries: PlaylistEntry[];
}

export interface MergeResult {
  tracks: OnlineTrack[];
  added: number;
  duplicates: number;
}

const SOURCE_RE = /^[a-z0-9_-]{2,24}$/i;

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : typeof value === 'number' ? String(value) : '';
}

function durationOf(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
}

function normKey(value: string): string {
  return value.normalize('NFKC').toLowerCase().replace(/[\s\-_·・—–]+/g, '').replace(/[()（）[\]【】]/g, '');
}

export function trackKey(track: Pick<OnlineTrack, 'source' | 'id' | 'title' | 'artist'>): string {
  if (track.id) return `id:${track.source}:${track.id}`;
  return `meta:${normKey(track.title)}\u0000${normKey(track.artist)}`;
}

function metaKey(track: Pick<OnlineTrack, 'title' | 'artist'>): string {
  return `${normKey(track.title)}\u0000${normKey(track.artist)}`;
}

/** 只接受可安全重建播放项的字段；缺少平台 ID 的条目返回 null，交给上层搜索匹配。 */
export function normalizeTrack(raw: unknown): OnlineTrack | null {
  if (!raw || typeof raw !== 'object') return null;
  const src = raw as Record<string, unknown>;
  const source = text(src.source);
  const id = text(src.id);
  const title = text(src.title);
  const artist = text(src.artist);
  if (!title && !id) return null;
  if (!SOURCE_RE.test(source) || !id) return null;
  const track: OnlineTrack = {
    source,
    id,
    title: title || id,
    artist,
    album: text(src.album),
    durationMs: durationOf(src.durationMs),
    cover: text(src.cover),
    playable: src.playable !== false,
  };
  if (typeof src.vip === 'boolean' || src.vip === null) track.vip = src.vip as boolean | null;
  const startAt = Number(src.startAt);
  if (Number.isFinite(startAt) && startAt > 0) track.startAt = startAt;
  const artistId = text(src.artistId);
  if (artistId) track.artistId = artistId;
  return track;
}

function queryEntry(raw: unknown): PlaylistEntry | null {
  if (!raw || typeof raw !== 'object') return null;
  const src = raw as Record<string, unknown>;
  const title = text(src.title);
  const artist = text(src.artist);
  if (!title) return null;
  return { query: { title, artist, durationMs: durationOf(src.durationMs) } };
}

export function exportPlaylistJson(name: string, tracks: readonly OnlineTrack[]): string {
  const file: PlaylistFile = {
    app: 'Zilux2',
    kind: 'zilux2-playlist',
    version: 1,
    exportedAt: new Date().toISOString(),
    name: name || '当前播放队列',
    tracks: [...tracks],
  };
  return JSON.stringify(file, null, 2);
}

export function exportPlaylistM3u(name: string, tracks: readonly OnlineTrack[]): string {
  const lines = ['#EXTM3U', `#PLAYLIST:${(name || '当前播放队列').replace(/[\r\n]+/g, ' ')}`];
  for (const track of tracks) {
    const seconds = Math.round((track.durationMs || 0) / 1000);
    const label = [track.artist, track.title].filter(Boolean).join(' - ');
    lines.push(`#EXTINF:${seconds},${label.replace(/[\r\n]+/g, ' ')}`);
    // 保留平台与 ID，Zilux2 重新导入时可无损还原；不写入任何鉴权地址或 Cookie。
    lines.push(`#ZILUX2:${JSON.stringify(track)}`);
    lines.push(`zilux2://${encodeURIComponent(track.source)}/${encodeURIComponent(track.id)}`);
  }
  return `${lines.join('\n')}\n`;
}

function entriesFromArray(value: unknown): PlaylistEntry[] {
  if (!Array.isArray(value)) return [];
  const out: PlaylistEntry[] = [];
  for (const raw of value) {
    const track = normalizeTrack(raw);
    if (track) {
      out.push({ track });
      continue;
    }
    const query = queryEntry(raw);
    if (query) out.push(query);
  }
  return out;
}

function parseM3u(raw: string, fileName: string): ParsedPlaylist {
  const entries: PlaylistEntry[] = [];
  let name = fileName.replace(/\.(m3u8?|txt)$/i, '').trim() || '导入的歌单';
  let pending: { title: string; artist: string; durationMs: number } | null = null;
  let pendingSource = '';
  let pendingId = '';
  for (const rawLine of raw.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (line.startsWith('#PLAYLIST:')) {
      const title = line.slice('#PLAYLIST:'.length).trim();
      if (title) name = title;
      continue;
    }
    if (line.startsWith('#EXTINF:')) {
      const comma = line.indexOf(',');
      const seconds = Number(line.slice(8, comma < 0 ? undefined : comma).trim());
      const label = comma < 0 ? '' : line.slice(comma + 1).trim();
      const sep = label.indexOf(' - ');
      pending = {
        title: sep >= 0 ? label.slice(sep + 3).trim() : label,
        artist: sep >= 0 ? label.slice(0, sep).trim() : '',
        durationMs: Number.isFinite(seconds) && seconds > 0 ? Math.round(seconds * 1000) : 0,
      };
      pendingSource = '';
      pendingId = '';
      continue;
    }
    if (line.startsWith('#ZILUX2:')) {
      try {
        const track = normalizeTrack(JSON.parse(line.slice(8)));
        if (track) {
          entries.push({ track });
          pending = null;
          pendingSource = '';
          pendingId = '';
        }
      } catch {
        /* 损坏的单条扩展注释不拖累其余歌单 */
      }
      continue;
    }
    if (line.startsWith('#')) continue;
    const match = /^zilux2:\/\/([^/]+)\/(.+)$/i.exec(line);
    if (match) {
      try {
        pendingSource = decodeURIComponent(match[1]);
        pendingId = decodeURIComponent(match[2]);
      } catch {
        pendingSource = match[1];
        pendingId = match[2];
      }
      continue;
    }
    if (!pending) continue;
    if (pendingSource && pendingId) {
      entries.push({ track: normalizeTrack({ ...pending, source: pendingSource, id: pendingId })! });
    } else if (pending.title) {
      entries.push({ query: pending });
    }
    pending = null;
    pendingSource = '';
    pendingId = '';
  }
  if (pending && pendingSource && pendingId) {
    const track = normalizeTrack({ ...pending, source: pendingSource, id: pendingId });
    if (track) entries.push({ track });
  } else if (pending && pending.title) {
    entries.push({ query: pending });
  }
  return { format: 'm3u', name, entries };
}

export function parsePlaylist(raw: string, fileName = ''): ParsedPlaylist {
  const source = raw.replace(/^\uFEFF/, '').trim();
  if (!source) throw new Error('文件为空');
  if (source.startsWith('{') || source.startsWith('[')) {
    let data: unknown;
    try {
      data = JSON.parse(source);
    } catch {
      throw new Error('JSON 格式无法解析');
    }
    const obj = data && typeof data === 'object' && !Array.isArray(data) ? (data as Record<string, unknown>) : null;
    const kind = obj ? text(obj.kind) : '';
    if (obj && kind && kind !== 'zilux2-playlist') throw new Error('不是 Zilux2 歌单文件');
    const tracksRaw = Array.isArray(data)
      ? data
      : obj && Array.isArray(obj.tracks)
        ? obj.tracks
        : obj && Array.isArray(obj.items)
          ? obj.items
          : null;
    if (!tracksRaw) throw new Error('文件里没有曲目列表');
    const entries = entriesFromArray(tracksRaw);
    if (entries.length === 0) throw new Error('文件里没有可识别的歌曲');
    const fallbackName = fileName.replace(/\.json$/i, '').trim() || '导入的歌单';
    return { format: 'json', name: (obj && text(obj.name)) || fallbackName, entries };
  }
  const playlist = parseM3u(source, fileName);
  if (playlist.entries.length === 0) throw new Error('M3U 里没有可识别的歌曲');
  return playlist;
}

/** 按平台 ID 去重；不同平台以规范化歌名+歌手判重，避免同一首歌在队列里出现两遍。 */
export function mergePlaylist(existing: readonly OnlineTrack[], incoming: readonly OnlineTrack[]): MergeResult {
  const ids = new Set(existing.map((track) => trackKey(track)));
  const metas = new Set(existing.map((track) => metaKey(track)));
  const tracks = [...existing];
  let added = 0;
  let duplicates = 0;
  for (const track of incoming) {
    const id = trackKey(track);
    const meta = metaKey(track);
    if (ids.has(id) || (meta !== '\u0000' && metas.has(meta))) {
      duplicates += 1;
      continue;
    }
    ids.add(id);
    if (meta !== '\u0000') metas.add(meta);
    tracks.push(track);
    added += 1;
  }
  return { tracks, added, duplicates };
}

export function playlistQuery(entry: Extract<PlaylistEntry, { query: unknown }>): string {
  return [entry.query.artist, entry.query.title].filter(Boolean).join(' ').trim();
}
