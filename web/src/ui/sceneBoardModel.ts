/**
 * 场景歌单 · 纯数据层（不碰 DOM / localStorage / 播放器，可在 node:test 里直接跑）。
 *
 * 设计口径：
 * - 只读 `listeningStats.ts` 已有的真实字段：key / source / title / artist / cover / ms / plays / lastAt。
 * - 不改听歌统计的存储结构；四列全部由同一份历史推导，每列的口径不同、排序权重不同。
 * - 所有时间都靠传入的 `now` 计算，便于测试与「按当下重新整理」。
 */

import type { OnlineSource } from '../online/types';

/** 一行听歌历史（结构与 listeningStats.ts 的 TrackListening 兼容）。 */
export interface SceneTrackRow {
  key: string;
  source: string;
  title: string;
  artist: string;
  cover: string;
  /** 累计收听时长（毫秒）。 */
  ms: number;
  /** 累计开播次数。 */
  plays: number;
  /** 最近一次收听的时间戳（毫秒）；0 表示未知。 */
  lastAt: number;
}

/** 送进现有播放队列 / 智能歌单的曲目形状（与 OnlineTrack 必需字段一致）。 */
export interface SceneTrackItem {
  source: OnlineSource;
  id: string;
  title: string;
  artist: string;
  album: string;
  durationMs: number;
  cover: string;
  playable: boolean;
}

export type SceneTrackColumnId = 'most' | 'recent' | 'stale';
export type SceneColumnId = SceneTrackColumnId | 'artists';

/** 曲目列里的一行：原始数据 + 可直接展示的指标 + 可播放的曲目。 */
export interface SceneTrackCard {
  rank: number;
  row: SceneTrackRow;
  track: SceneTrackItem;
  /** 该列的主指标（加粗、右对齐）。 */
  primary: string;
  /** 该列的副指标。 */
  secondary: string;
  /** 悬停提示：完整口径与日期。 */
  detail: string;
}

/** 歌手列里的一行：同一歌手的全部听歌记录聚合。 */
export interface SceneArtistCard {
  rank: number;
  name: string;
  ms: number;
  plays: number;
  trackCount: number;
  lastAt: number;
  /** 该歌手的听歌记录，按累计时长从多到少（点歌手行 = 从这个顺序开播）。 */
  tracks: SceneTrackRow[];
  primary: string;
  secondary: string;
  detail: string;
}

interface SceneColumnBase {
  title: string;
  /** 短口径标签（累计时长 / 近 14 天 …）。 */
  tag: string;
  /** 一句话解释排序规则。 */
  subtitle: string;
  /** 该列候选总数（可能大于已展示的 items 数量）。 */
  total: number;
  /** 这一列暂时没有内容时的说明。 */
  emptyText: string;
}

export interface SceneTrackColumnData extends SceneColumnBase {
  kind: 'tracks';
  id: SceneTrackColumnId;
  items: SceneTrackCard[];
}

export interface SceneArtistColumnData extends SceneColumnBase {
  kind: 'artists';
  id: 'artists';
  items: SceneArtistCard[];
}

export type SceneColumnData = SceneTrackColumnData | SceneArtistColumnData;

export interface RecentWindowChoice {
  /** 采用的窗口天数。 */
  days: number;
  /** 14 天窗口里不足 3 首，放宽到了更长的窗口。 */
  relaxed: boolean;
  /** 三个窗口里都没有记录，退回「全部记录按播放次数」。 */
  fallbackAll: boolean;
}

export interface SceneBoard {
  columns: [SceneTrackColumnData, SceneTrackColumnData, SceneTrackColumnData, SceneArtistColumnData];
  totalTracks: number;
  totalMs: number;
  totalPlays: number;
  /** 历史上最近一次收听时间；没有记录时为 0。 */
  lastAt: number;
  /** 历史里出现过的歌手总数（含未展示的）。 */
  artistCount: number;
  isEmpty: boolean;
  generatedAt: number;
  recent: RecentWindowChoice;
}

export const SCENE_DAY_MS = 86_400_000;
/** 「最近常听」优先看近 14 天，不足 3 首依次放宽到 30 / 90 天，仍没有记录才退回全部记录。 */
export const RECENT_WINDOW_DAYS = [14, 30, 90] as const;
export const RECENT_MIN_TRACKS = 3;
/** 「久未重听」：听过至少 2 次，且超过 30 天没再听。 */
export const STALE_AFTER_DAYS = 30;
export const STALE_MIN_PLAYS = 2;
/** 与 listeningStats.ts 的 TRACK_KEEP 对齐：场景页不再只取前 20 项，历史留档多少就展示多少。 */
export const MAX_TRACKS_PER_COLUMN = 2000;
/** 最爱的歌手同样不再只截前 12 位；上限与曲目历史留档一致。 */
export const MAX_ARTISTS = 2000;
export const UNKNOWN_ARTIST = '未知歌手';

function textOrder(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** 清洗并复制输入：丢弃没有有效收听时长或没有 key 的行，不修改调用方数据。 */
export function sanitizeRows(input: readonly SceneTrackRow[]): SceneTrackRow[] {
  const out: SceneTrackRow[] = [];
  if (!Array.isArray(input)) return out;
  for (const row of input) {
    if (!row || typeof row.key !== 'string' || row.key.length === 0) continue;
    const ms = typeof row.ms === 'number' && Number.isFinite(row.ms) && row.ms > 0 ? row.ms : 0;
    if (ms <= 0) continue;
    const plays =
      typeof row.plays === 'number' && Number.isFinite(row.plays) && row.plays > 0 ? Math.floor(row.plays) : 0;
    const lastAt =
      typeof row.lastAt === 'number' && Number.isFinite(row.lastAt) && row.lastAt > 0 ? row.lastAt : 0;
    out.push({
      key: row.key,
      source: typeof row.source === 'string' ? row.source : '',
      title: typeof row.title === 'string' ? row.title : '',
      artist: typeof row.artist === 'string' ? row.artist : '',
      cover: typeof row.cover === 'string' ? row.cover : '',
      ms,
      plays,
      lastAt,
    });
  }
  return out;
}

/** 历史行 → 现有播放队列 / 智能歌单可直接消费的曲目对象。 */
export function toSceneTrack(row: SceneTrackRow): SceneTrackItem {
  const source = row.source || 'local';
  const prefix = row.source ? `${row.source}:` : '';
  const sliced = prefix && row.key.startsWith(prefix) ? row.key.slice(prefix.length) : row.key;
  return {
    source,
    id: sliced || row.key,
    title: row.title || '未知歌曲',
    artist: row.artist || '',
    album: '',
    durationMs: 0,
    cover: row.cover || '',
    playable: true,
  };
}

/** 收听时长 → 紧凑中文（「不到 1 分钟」用秒表达，小时保留到分钟）。 */
export function formatListenDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '0 分钟';
  if (ms < 60_000) return `${Math.max(1, Math.floor(ms / 1000))} 秒`;
  const totalMinutes = Math.floor(ms / 60_000);
  if (totalMinutes < 60) return `${totalMinutes} 分钟`;
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return minutes === 0 ? `${hours} 小时` : `${hours} 小时 ${minutes} 分`;
}

export function formatPlays(plays: number): string {
  if (!Number.isFinite(plays) || plays <= 0) return '0 次';
  return `${Math.floor(plays)} 次`;
}

/** 最近一次收听 → 相对时间（「刚刚 / 12 分钟前 / 3 天前 / 2 个月前」）。 */
export function formatAgo(lastAt: number, now: number): string {
  if (!Number.isFinite(lastAt) || lastAt <= 0) return '时间未知';
  const diff = Number.isFinite(now) ? Math.max(0, now - lastAt) : 0;
  if (diff < 60_000) return '刚刚';
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < SCENE_DAY_MS) return `${Math.floor(diff / 3_600_000)} 小时前`;
  const days = Math.floor(diff / SCENE_DAY_MS);
  if (days < 30) return `${days} 天前`;
  if (days < 365) return `${Math.floor(days / 30)} 个月前`;
  return `${Math.floor(days / 365)} 年前`;
}

/** 完整日期时间（本地时区），用于悬停提示与摘要条。 */
export function formatFullDate(ts: number): string {
  if (!Number.isFinite(ts) || ts <= 0) return '暂无记录';
  const date = new Date(ts);
  const pad = (value: number): string => String(value).padStart(2, '0');
  return `${date.getFullYear()} 年 ${date.getMonth() + 1} 月 ${date.getDate()} 日 ${pad(date.getHours())}:${pad(
    date.getMinutes(),
  )}`;
}

/** 歌单名里的日期后缀，例如「12 月 20 日」。 */
export function formatMonthDay(ts: number): string {
  const date = new Date(Number.isFinite(ts) && ts > 0 ? ts : Date.now());
  return `${date.getMonth() + 1} 月 ${date.getDate()} 日`;
}

/** 把一列存成智能歌单时用的名字。 */
export function columnPlaylistName(title: string, now: number): string {
  return `场景 · ${title} · ${formatMonthDay(now)}`;
}

/* ------------------------------------------------------------------ */
/* 排序比较器                                                          */
/* ------------------------------------------------------------------ */

function compareMost(a: SceneTrackRow, b: SceneTrackRow): number {
  return b.ms - a.ms || b.plays - a.plays || b.lastAt - a.lastAt || textOrder(a.key, b.key);
}

function compareRecent(a: SceneTrackRow, b: SceneTrackRow): number {
  return b.plays - a.plays || b.ms - a.ms || b.lastAt - a.lastAt || textOrder(a.key, b.key);
}

function compareStale(a: SceneTrackRow, b: SceneTrackRow): number {
  // lastAt 越小 = 越久没听，排越前。
  return a.lastAt - b.lastAt || b.plays - a.plays || b.ms - a.ms || textOrder(a.key, b.key);
}

/* ------------------------------------------------------------------ */
/* 最近窗口                                                            */
/* ------------------------------------------------------------------ */

/** 最近一次收听落在 `days` 天窗口内的曲目数（按 lastAt 判断，不拆分窗口内的播放次数）。 */
export function countListenedWithin(rows: readonly SceneTrackRow[], now: number, days: number): number {
  if (!Number.isFinite(now) || !Number.isFinite(days) || days <= 0) return 0;
  const windowMs = days * SCENE_DAY_MS;
  let count = 0;
  for (const row of rows) {
    if (row.lastAt > 0 && now - row.lastAt <= windowMs) count += 1;
  }
  return count;
}

/**
 * 为「最近常听」选窗口：14 天里至少 3 首就用 14 天；否则依次放宽到 30 / 90 天；
 * 90 天内一首都没有时退回全部记录（fallbackAll），避免历史稍旧就整列空白。
 */
export function resolveRecentWindow(rows: readonly SceneTrackRow[], now: number): RecentWindowChoice {
  if (rows.length === 0) return { days: RECENT_WINDOW_DAYS[0], relaxed: false, fallbackAll: false };
  for (const days of RECENT_WINDOW_DAYS) {
    if (countListenedWithin(rows, now, days) >= RECENT_MIN_TRACKS) {
      return { days, relaxed: days !== RECENT_WINDOW_DAYS[0], fallbackAll: false };
    }
  }
  const widest = RECENT_WINDOW_DAYS[RECENT_WINDOW_DAYS.length - 1];
  if (countListenedWithin(rows, now, widest) > 0) return { days: widest, relaxed: true, fallbackAll: false };
  return { days: widest, relaxed: true, fallbackAll: true };
}

/* ------------------------------------------------------------------ */
/* 四列                                                                */
/* ------------------------------------------------------------------ */

function trackDetail(row: SceneTrackRow, note: string): string {
  return `${note} · 累计听了 ${formatListenDuration(row.ms)} · 播放 ${formatPlays(row.plays)} · 最近一次：${formatFullDate(
    row.lastAt,
  )}`;
}

function buildMostColumn(rows: readonly SceneTrackRow[], now: number): SceneTrackColumnData {
  const sorted = rows.slice().sort(compareMost);
  const picked = sorted.slice(0, MAX_TRACKS_PER_COLUMN);
  const items: SceneTrackCard[] = picked.map((row, index) => ({
    rank: index + 1,
    row,
    track: toSceneTrack(row),
    primary: formatListenDuration(row.ms),
    secondary: `${formatPlays(row.plays)} · ${formatAgo(row.lastAt, now)}`,
    detail: trackDetail(row, `常听第 ${index + 1} 名（按累计时长）`),
  }));
  return {
    kind: 'tracks',
    id: 'most',
    title: '常听',
    tag: '累计时长',
    subtitle: '按累计收听时长从多到少',
    items,
    total: sorted.length,
    emptyText: '还没有听歌记录。播放几首歌，这里会按累计时长从多到少排出来。',
  };
}

function buildRecentColumn(
  rows: readonly SceneTrackRow[],
  now: number,
  choice: RecentWindowChoice,
): SceneTrackColumnData {
  const windowMs = choice.days * SCENE_DAY_MS;
  const pool = choice.fallbackAll
    ? rows.slice()
    : rows.filter((row) => row.lastAt > 0 && now - row.lastAt <= windowMs);
  pool.sort(compareRecent);
  const picked = pool.slice(0, MAX_TRACKS_PER_COLUMN);
  const items: SceneTrackCard[] = picked.map((row, index) => ({
    rank: index + 1,
    row,
    track: toSceneTrack(row),
    primary: formatPlays(row.plays),
    secondary: `${formatListenDuration(row.ms)} · ${formatAgo(row.lastAt, now)}`,
    detail: trackDetail(
      row,
      choice.fallbackAll ? '近 90 天没有新记录，按全部记录的累计次数' : `近 ${choice.days} 天听过（按累计次数排）`,
    ),
  }));
  const tag = choice.fallbackAll ? '全部记录' : `近 ${choice.days} 天`;
  const subtitle = choice.fallbackAll
    ? `近 ${choice.days} 天没有新的收听记录，改看全部记录里播放次数最多的歌`
    : choice.relaxed
      ? `近 ${choice.days} 天只新听了 ${pool.length} 首，先按累计播放次数排这些歌`
      : `近 ${choice.days} 天听过的歌，按累计播放次数排`;
  const emptyText =
    choice.fallbackAll
      ? '播放几首歌，这里会先列出你循环最多的歌。'
      : `近 ${choice.days} 天还没有收听记录，去听几首就会出现在这里。`;
  return {
    kind: 'tracks',
    id: 'recent',
    title: '最近常听',
    tag,
    subtitle,
    items,
    total: pool.length,
    emptyText,
  };
}

function buildStaleColumn(rows: readonly SceneTrackRow[], now: number): SceneTrackColumnData {
  const threshold = STALE_AFTER_DAYS * SCENE_DAY_MS;
  const pool = rows.filter(
    (row) => row.lastAt > 0 && row.plays >= STALE_MIN_PLAYS && now - row.lastAt >= threshold,
  );
  pool.sort(compareStale);
  const picked = pool.slice(0, MAX_TRACKS_PER_COLUMN);
  const items: SceneTrackCard[] = picked.map((row, index) => {
    const days = Math.floor((now - row.lastAt) / SCENE_DAY_MS);
    return {
      rank: index + 1,
      row,
      track: toSceneTrack(row),
      primary: `${days} 天没听`,
      secondary: `${formatPlays(row.plays)} · ${formatListenDuration(row.ms)}`,
      detail: trackDetail(row, `已经 ${days} 天没重听`),
    };
  });
  return {
    kind: 'tracks',
    id: 'stale',
    title: '久未重听',
    tag: `${STALE_AFTER_DAYS} 天以上没听`,
    subtitle: `听过至少 ${STALE_MIN_PLAYS} 次、又超过 ${STALE_AFTER_DAYS} 天没再听的歌，最久没听的排前面`,
    items,
    total: pool.length,
    emptyText: `暂时没有久未重听的歌：同一首听过至少 ${STALE_MIN_PLAYS} 次、并且超过 ${STALE_AFTER_DAYS} 天没再听，才会排进这里。`,
  };
}

function artistNameOf(row: SceneTrackRow): string {
  const name = row.artist.trim();
  return name || UNKNOWN_ARTIST;
}

function buildArtistColumn(rows: readonly SceneTrackRow[]): SceneArtistColumnData {
  const groups = new Map<string, SceneArtistCard>();
  for (const row of rows) {
    const name = artistNameOf(row);
    let group = groups.get(name);
    if (!group) {
      group = { rank: 0, name, ms: 0, plays: 0, trackCount: 0, lastAt: 0, tracks: [], primary: '', secondary: '', detail: '' };
      groups.set(name, group);
    }
    group.ms += row.ms;
    group.plays += row.plays;
    group.trackCount += 1;
    group.lastAt = Math.max(group.lastAt, row.lastAt);
    group.tracks.push(row);
  }
  const sorted = Array.from(groups.values()).sort(
    (a, b) =>
      b.ms - a.ms || b.plays - a.plays || b.trackCount - a.trackCount || b.lastAt - a.lastAt || textOrder(a.name, b.name),
  );
  const picked = sorted.slice(0, MAX_ARTISTS);
  const items: SceneArtistCard[] = picked.map((group, index) => {
    const tracks = group.tracks.slice().sort(compareMost);
    return {
      ...group,
      rank: index + 1,
      tracks,
      primary: formatListenDuration(group.ms),
      secondary: `${formatPlays(group.plays)} · ${group.trackCount} 首`,
      detail: `听过 ${group.trackCount} 首 · 累计 ${formatListenDuration(group.ms)} · 播放 ${formatPlays(group.plays)} · 最近收听：${formatFullDate(group.lastAt)}`,
    };
  });
  return {
    kind: 'artists',
    id: 'artists',
    title: '最爱的歌手',
    tag: `${sorted.length} 位歌手`,
    subtitle: '把同一歌手的收听时长加起来，听得最久的排前面',
    items,
    total: sorted.length,
    emptyText: '还没有歌手记录。听几首带歌手信息的歌，这里会按累计收听时长排出你最常听的歌手。',
  };
}

/** 把听歌历史整理成四列歌单板（纯函数；不修改入参）。 */
export function buildSceneBoard(input: readonly SceneTrackRow[], now: number): SceneBoard {
  const rows = sanitizeRows(input);
  const nowSafe = Number.isFinite(now) && now > 0 ? now : Date.now();
  const most = buildMostColumn(rows, nowSafe);
  const recentChoice = resolveRecentWindow(rows, nowSafe);
  const recent = buildRecentColumn(rows, nowSafe, recentChoice);
  const stale = buildStaleColumn(rows, nowSafe);
  const artists = buildArtistColumn(rows);
  let totalMs = 0;
  let totalPlays = 0;
  let lastAt = 0;
  for (const row of rows) {
    totalMs += row.ms;
    totalPlays += row.plays;
    if (row.lastAt > lastAt) lastAt = row.lastAt;
  }
  return {
    columns: [most, recent, stale, artists],
    totalTracks: rows.length,
    totalMs,
    totalPlays,
    lastAt,
    artistCount: artists.total,
    isEmpty: rows.length === 0,
    generatedAt: nowSafe,
    recent: recentChoice,
  };
}

/** 曲目列（常听 / 最近常听 / 久未重听）整列播放或存歌单时的队列顺序。 */
export function queueOfTrackColumn(column: SceneTrackColumnData): SceneTrackItem[] {
  // 返回浅拷贝：调用方（播放队列 / 保存歌单）改动队列对象时不会污染列数据。
  return column.items.map((card) => ({ ...card.track }));
}

/** 歌手列整列播放时的队列：按歌手排名依次铺开，每位歌手内部按累计时长从多到少。 */
export function queueOfArtistColumn(column: SceneArtistColumnData): SceneTrackItem[] {
  const out: SceneTrackItem[] = [];
  for (const artist of column.items) {
    for (const row of artist.tracks) out.push(toSceneTrack(row));
  }
  return out;
}
