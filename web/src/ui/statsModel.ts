/**
 * 收听统计的纯派生模型：不读写浏览器存储，不操作 DOM，可在 Node 里直接单测。
 * 所有展示数字都由 ListeningStats 里的真实记录推算，缺少的维度保持为空，不编造数据。
 */
import type { ListeningStats, TrackListening } from './listeningStats';

export const STATS_DAY_COUNT = 90;
export const STATS_RANGES = [14, 30, 90] as const;
export type StatsRange = (typeof STATS_RANGES)[number];
export type TrackSort = 'time' | 'plays';

export const WEEKDAY_LABELS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'] as const;
const WEEKDAY_ORDER = [1, 2, 3, 4, 5, 6, 0] as const;

export interface DayActivity {
  /** 本地日期 YYYY-MM-DD */
  day: string;
  ms: number;
  /** Date#getDay(): 0=周日 */
  weekday: number;
  isToday: boolean;
}

export interface RangeSummary {
  days: number;
  totalMs: number;
  activeDays: number;
  avgMs: number;
  avgActiveMs: number;
  peak: DayActivity | null;
}

export interface WeekdayStat {
  weekday: number;
  label: string;
  ms: number;
  share: number;
}

export interface WeekdayAnalysis {
  slots: WeekdayStat[];
  totalMs: number;
  peak: WeekdayStat | null;
  weekdayMs: number;
  weekendMs: number;
}

export interface HourSlot {
  hour: number;
  label: string;
  rangeLabel: string;
  ms: number;
  share: number;
}

export interface HourAnalysis {
  available: boolean;
  slots: HourSlot[];
  totalMs: number;
  peak: HourSlot | null;
  top: HourSlot[];
  periodLabel: string;
}

export interface SourceStat {
  source: string;
  ms: number;
  share: number;
  plays: number;
  trackCount: number;
}

export interface TrackStat extends TrackListening {
  rank: number;
  /** 占累计时长的比例（0..1） */
  share: number;
}

export interface ArtistStat {
  rank: number;
  name: string;
  ms: number;
  share: number;
  plays: number;
  trackCount: number;
  topTrack: TrackListening;
  /** 代表曲目的来源，用于打开对应平台的歌手页 */
  source: string;
}

export interface ListeningTrend {
  recent7Ms: number;
  previous7Ms: number;
  deltaMs: number;
  /** 上一周期为 0 时无法计算百分比，为 null */
  pct: number | null;
  direction: 'up' | 'down' | 'flat' | 'new';
}

export interface YearSlice {
  year: number;
  ms: number;
  activeDays: number;
  firstDay: string;
  lastDay: string;
  peak: DayActivity | null;
}

export interface ArchiveStats {
  generatedAt: number;
  isEmpty: boolean;
  totalMs: number;
  plays: number;
  trackCount: number;
  artistCount: number;
  activeDays: number;
  firstDay: string;
  lastActiveDay: string;
  lastUpdatedAt: number;
  todayMs: number;
  recent7Ms: number;
  recent30Ms: number;
  avgMsPerPlay: number;
  /** 留存日中有音乐日子的平均，与日明细口径一致 */
  avgActiveDayMs: number;
  streak: { current: number; longest: number };
  bestDay: DayActivity | null;
  trend: ListeningTrend;
  year: YearSlice;
  days: DayActivity[];
  weekday: WeekdayAnalysis;
  hours: HourAnalysis;
  sources: SourceStat[];
  topTracksByTime: TrackStat[];
  topTracksByPlays: TrackStat[];
  topArtists: ArtistStat[];
}

export interface ArchiveOptions {
  now?: Date | number;
  trackLimit?: number;
  artistLimit?: number;
}

export interface HeroTime {
  value: string;
  unit: string;
  rest: string;
  restUnit: string;
}

const pad2 = (value: number): string => String(value).padStart(2, '0');

function cleanMs(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
}

function cleanCount(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}

function resolveNow(now?: Date | number): Date {
  const value = now === undefined ? new Date() : new Date(now instanceof Date ? now.getTime() : now);
  return Number.isNaN(value.getTime()) ? new Date() : value;
}

function startOfDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

function addDays(date: Date, delta: number): Date {
  const next = startOfDay(date);
  next.setDate(next.getDate() + delta);
  return next;
}

function dateKey(date: Date): string {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

export function toDayKey(date: Date): string {
  return dateKey(date);
}

export interface ParsedDay {
  year: number;
  month: number;
  day: number;
  weekday: number;
}

/** 严格解析 YYYY-MM-DD；不存在的日期（如 2026-02-30）返回 null。 */
export function parseDayKey(key: string): ParsedDay | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(year, month - 1, day);
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) return null;
  return { year, month, day, weekday: date.getDay() };
}

function dayMapOf(stats: Pick<ListeningStats, 'days'>): Record<string, number> {
  const result: Record<string, number> = Object.create(null);
  const raw = stats && typeof stats.days === 'object' && stats.days ? stats.days : {};
  for (const [key, value] of Object.entries(raw)) {
    if (!parseDayKey(key)) continue;
    const ms = cleanMs(value);
    if (ms > 0) result[key] = ms;
  }
  return result;
}

/** 生成最近 count 天（含今天）的连续日序列，从左到右由旧到新。 */
export function buildDaySeries(
  stats: Pick<ListeningStats, 'days'>,
  count: number = STATS_DAY_COUNT,
  now?: Date | number,
): DayActivity[] {
  const today = startOfDay(resolveNow(now));
  const total = Math.max(1, Math.floor(Number.isFinite(count) ? count : STATS_DAY_COUNT));
  const map = dayMapOf(stats);
  const series: DayActivity[] = [];
  for (let offset = total - 1; offset >= 0; offset -= 1) {
    const date = addDays(today, -offset);
    series.push({
      day: dateKey(date),
      ms: map[dateKey(date)] ?? 0,
      weekday: date.getDay(),
      isToday: offset === 0,
    });
  }
  return series;
}

export function summarizeRange(series: readonly DayActivity[]): RangeSummary {
  let totalMs = 0;
  let activeDays = 0;
  let peak: DayActivity | null = null;
  for (const day of series) {
    const ms = cleanMs(day.ms);
    totalMs += ms;
    if (ms > 0) {
      activeDays += 1;
      if (!peak || ms > peak.ms) peak = day;
    }
  }
  const days = series.length;
  return {
    days,
    totalMs,
    activeDays,
    avgMs: days > 0 ? totalMs / days : 0,
    avgActiveMs: activeDays > 0 ? totalMs / activeDays : 0,
    peak,
  };
}

export function buildWeekdayAnalysis(stats: Pick<ListeningStats, 'days'>): WeekdayAnalysis {
  const byDay = [0, 0, 0, 0, 0, 0, 0];
  for (const [key, raw] of Object.entries(dayMapOf(stats))) {
    const parsed = parseDayKey(key);
    if (parsed) byDay[parsed.weekday] += cleanMs(raw);
  }
  const totalMs = byDay.reduce((sum, value) => sum + value, 0);
  const slots: WeekdayStat[] = WEEKDAY_ORDER.map((weekday) => ({
    weekday,
    label: WEEKDAY_LABELS[weekday],
    ms: byDay[weekday],
    share: totalMs > 0 ? byDay[weekday] / totalMs : 0,
  }));
  let peak: WeekdayStat | null = null;
  for (const slot of slots) {
    if (slot.ms > 0 && (!peak || slot.ms > peak.ms)) peak = slot;
  }
  let weekdayMs = 0;
  let weekendMs = 0;
  for (let weekday = 0; weekday < 7; weekday += 1) {
    if (weekday === 0 || weekday === 6) weekendMs += byDay[weekday];
    else weekdayMs += byDay[weekday];
  }
  return { slots, totalMs, peak, weekdayMs, weekendMs };
}

function periodLabelForHour(hour: number | null): string {
  if (hour === null) return '时段分布';
  if (hour >= 22 || hour <= 4) return '夜间时段（22–05 时）';
  if (hour <= 8) return '清晨时段（05–09 时）';
  if (hour <= 11) return '上午时段（09–12 时）';
  if (hour <= 17) return '下午时段（12–18 时）';
  return '晚间时段（18–22 时）';
}

/** hours 缺失或长度不是 24 时返回 available=false；不把缺失当作零点参与占比。 */
export function buildHourAnalysis(hours?: readonly number[] | null): HourAnalysis {
  const raw: number[] = [];
  if (Array.isArray(hours) && hours.length === 24) {
    for (let hour = 0; hour < 24; hour += 1) raw.push(cleanMs(hours[hour]));
  }
  const totalMs = raw.reduce((sum, value) => sum + value, 0);
  const available = raw.length === 24 && totalMs > 0;
  const values = available ? raw : new Array<number>(24).fill(0);
  const slots: HourSlot[] = values.map((ms, hour) => ({
    hour,
    label: `${pad2(hour)} 时`,
    rangeLabel: `${pad2(hour)}:00 – ${hour === 23 ? '24' : pad2(hour + 1)}:00`,
    ms,
    share: totalMs > 0 ? ms / totalMs : 0,
  }));
  let peak: HourSlot | null = null;
  for (const slot of slots) {
    if (slot.ms > 0 && (!peak || slot.ms > peak.ms)) peak = slot;
  }
  const top = available
    ? slots
        .filter((slot) => slot.ms > 0)
        .slice()
        .sort((a, b) => b.ms - a.ms || a.hour - b.hour)
        .slice(0, 3)
    : [];
  return {
    available,
    slots,
    totalMs: available ? totalMs : 0,
    peak,
    top,
    periodLabel: periodLabelForHour(peak ? peak.hour : null),
  };
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function buildArchiveStats(stats: ListeningStats, options: ArchiveOptions = {}): ArchiveStats {
  const nowDate = resolveNow(options.now);
  const today = startOfDay(nowDate);
  const todayKey = dateKey(today);
  const trackLimit = Math.max(1, Math.floor(options.trackLimit ?? 10));
  const artistLimit = Math.max(1, Math.floor(options.artistLimit ?? 8));
  const totalMs = cleanMs(stats.totalMs);
  const plays = cleanCount(stats.plays);
  const days = buildDaySeries(stats, STATS_DAY_COUNT, nowDate);
  const weekday = buildWeekdayAnalysis(stats);
  const dayMap = dayMapOf(stats);
  const activeKeys = Object.keys(dayMap).sort(compareText);

  let streakLongest = 0;
  let run = 0;
  let previousKey: string | null = null;
  for (const key of activeKeys) {
    const parsed = parseDayKey(key);
    if (!parsed) continue;
    if (previousKey) {
      const previous = parseDayKey(previousKey);
      const consecutive = previous ? dateKey(addDays(new Date(previous.year, previous.month - 1, previous.day), 1)) === key : false;
      run = consecutive ? run + 1 : 1;
    } else {
      run = 1;
    }
    streakLongest = Math.max(streakLongest, run);
    previousKey = key;
  }
  let streakCurrent = 0;
  let cursor = dayMap[todayKey] ? today : addDays(today, -1);
  while (dayMap[dateKey(cursor)]) {
    streakCurrent += 1;
    cursor = addDays(cursor, -1);
    if (streakCurrent > activeKeys.length) break;
  }

  let bestDay: DayActivity | null = null;
  const activeSeries = days.filter((day) => day.ms > 0);
  for (const day of activeSeries) {
    if (!bestDay || day.ms > bestDay.ms) bestDay = day;
  }
  for (const key of activeKeys) {
    const parsed = parseDayKey(key);
    if (!parsed) continue;
    const ms = dayMap[key];
    if (!bestDay || ms > bestDay.ms) {
      bestDay = { day: key, ms, weekday: parsed.weekday, isToday: key === todayKey };
    }
  }

  const recent7Ms = days.slice(-7).reduce((sum, day) => sum + day.ms, 0);
  const previous7Ms = days.slice(-14, -7).reduce((sum, day) => sum + day.ms, 0);
  const recent30Ms = days.slice(-30).reduce((sum, day) => sum + day.ms, 0);
  const deltaMs = recent7Ms - previous7Ms;
  let direction: ListeningTrend['direction'];
  let pct: number | null;
  if (previous7Ms <= 0) {
    direction = recent7Ms > 0 ? 'new' : 'flat';
    pct = null;
  } else {
    pct = (deltaMs / previous7Ms) * 100;
    direction = deltaMs > 0 ? 'up' : deltaMs < 0 ? 'down' : 'flat';
  }
  const trend: ListeningTrend = { recent7Ms, previous7Ms, deltaMs, pct, direction };

  const currentYear = today.getFullYear();
  const yearDays = days.filter((day) => day.day.startsWith(`${currentYear}-`));
  let yearPeak: DayActivity | null = null;
  let yearActive = 0;
  let yearFirst = '';
  let yearLast = '';
  let yearMs = 0;
  for (const day of yearDays) {
    yearMs += day.ms;
    if (day.ms > 0) {
      yearActive += 1;
      if (!yearFirst) yearFirst = day.day;
      yearLast = day.day;
      if (!yearPeak || day.ms > yearPeak.ms) yearPeak = day;
    }
  }
  const year: YearSlice = {
    year: currentYear,
    ms: yearMs,
    activeDays: yearActive,
    firstDay: yearFirst,
    lastDay: yearLast,
    peak: yearPeak,
  };

  const rawTracks = stats.tracks && typeof stats.tracks === 'object' ? stats.tracks : {};
  const rows: TrackListening[] = [];
  for (const [key, value] of Object.entries(rawTracks)) {
    if (!value || typeof value !== 'object') continue;
    const row = value as Partial<TrackListening>;
    rows.push({
      key,
      source: typeof row.source === 'string' ? row.source : '',
      title: typeof row.title === 'string' ? row.title : '',
      artist: typeof row.artist === 'string' ? row.artist : '',
      cover: typeof row.cover === 'string' ? row.cover : '',
      ms: cleanMs(row.ms),
      plays: cleanCount(row.plays),
      lastAt: typeof row.lastAt === 'number' && Number.isFinite(row.lastAt) ? row.lastAt : 0,
    });
  }
  const validRows = rows.map((row) => ({
    ...row,
    title: typeof row.title === 'string' ? row.title.trim() : '',
    artist: typeof row.artist === 'string' ? row.artist.trim() : '',
    source: typeof row.source === 'string' ? row.source : '',
    cover: typeof row.cover === 'string' ? row.cover : '',
    ms: cleanMs(row.ms),
    plays: cleanCount(row.plays),
    lastAt: typeof row.lastAt === 'number' && Number.isFinite(row.lastAt) ? row.lastAt : 0,
  }));
  const listenedRows = validRows.filter((row) => row.ms > 0);
  const sourceMap = new Map<string, SourceStat>();
  let rowsMs = 0;
  for (const row of listenedRows) {
    rowsMs += row.ms;
    const source = row.source || 'unknown';
    const current = sourceMap.get(source) ?? { source, ms: 0, share: 0, plays: 0, trackCount: 0 };
    current.ms += row.ms;
    current.plays += row.plays;
    current.trackCount += 1;
    sourceMap.set(source, current);
  }
  const sources = Array.from(sourceMap.values())
    .map((item) => ({ ...item, share: rowsMs > 0 ? item.ms / rowsMs : 0 }))
    .sort((a, b) => b.ms - a.ms || b.trackCount - a.trackCount || compareText(a.source, b.source));

  const shareBase = Math.max(totalMs, rowsMs);
  const trackStat = (row: TrackListening, index: number): TrackStat => ({
    ...row,
    rank: index + 1,
    share: shareBase > 0 ? row.ms / shareBase : 0,
  });
  const byTime = listenedRows
    .slice()
    .sort((a, b) => b.ms - a.ms || b.plays - a.plays || b.lastAt - a.lastAt || compareText(a.title, b.title))
    .slice(0, trackLimit)
    .map(trackStat);
  const byPlays = validRows
    .filter((row) => row.plays > 0 || row.ms > 0)
    .slice()
    .sort((a, b) => b.plays - a.plays || b.ms - a.ms || b.lastAt - a.lastAt || compareText(a.title, b.title))
    .slice(0, trackLimit)
    .map(trackStat);

  interface ArtistAccumulator {
    name: string;
    ms: number;
    plays: number;
    trackCount: number;
    topTrack: TrackListening;
  }
  const artistMap = new Map<string, ArtistAccumulator>();
  for (const row of listenedRows) {
    const name = row.artist.trim();
    if (!name) continue;
    const current = artistMap.get(name);
    if (!current) {
      artistMap.set(name, { name, ms: row.ms, plays: row.plays, trackCount: 1, topTrack: row });
    } else {
      current.ms += row.ms;
      current.plays += row.plays;
      current.trackCount += 1;
      if (
        row.ms > current.topTrack.ms ||
        (row.ms === current.topTrack.ms && (row.plays > current.topTrack.plays || (row.plays === current.topTrack.plays && compareText(row.title, current.topTrack.title) < 0)))
      ) {
        current.topTrack = row;
      }
    }
  }
  const allArtists = Array.from(artistMap.values()).sort(
    (a, b) => b.ms - a.ms || b.plays - a.plays || b.trackCount - a.trackCount || compareText(a.name, b.name),
  );
  const topArtists: ArtistStat[] = allArtists.slice(0, artistLimit).map((artist, index) => ({
    rank: index + 1,
    name: artist.name,
    ms: artist.ms,
    share: shareBase > 0 ? artist.ms / shareBase : 0,
    plays: artist.plays,
    trackCount: artist.trackCount,
    topTrack: artist.topTrack,
    source: artist.topTrack.source,
  }));

  const activeDayCount = activeKeys.length;
  let activeDayMs = 0;
  for (const day of activeSeries) activeDayMs += day.ms;
  const firstDay = activeKeys[0] ?? '';
  const lastActiveDay = activeKeys[activeKeys.length - 1] ?? '';
  const hours = buildHourAnalysis(stats.hours);
  const lastUpdatedAt = typeof stats.updatedAt === 'number' && Number.isFinite(stats.updatedAt) ? stats.updatedAt : 0;

  return {
    generatedAt: nowDate.getTime(),
    isEmpty: totalMs <= 0 && plays <= 0,
    totalMs,
    plays,
    trackCount: listenedRows.length,
    artistCount: allArtists.length,
    activeDays: activeDayCount,
    firstDay,
    lastActiveDay,
    lastUpdatedAt,
    todayMs: dayMap[todayKey] ?? 0,
    recent7Ms,
    recent30Ms,
    avgMsPerPlay: plays > 0 ? totalMs / plays : 0,
    avgActiveDayMs: activeDayCount > 0 ? activeDayMs / activeDayCount : 0,
    streak: { current: streakCurrent, longest: streakLongest },
    bestDay,
    trend,
    year,
    days,
    weekday,
    hours,
    sources,
    topTracksByTime: byTime,
    topTracksByPlays: byPlays,
    topArtists,
  };
}

/** 用于大号主数字：自动选择小时/分钟/秒，并拆出需要弱化的余数。 */
export function formatHeroTime(ms: number): HeroTime {
  const safe = cleanMs(ms);
  if (safe >= 3_600_000) {
    const hours = Math.floor(safe / 3_600_000);
    const minutes = Math.floor((safe % 3_600_000) / 60_000);
    return { value: hours.toLocaleString('en-US'), unit: '小时', rest: String(minutes), restUnit: '分钟' };
  }
  if (safe >= 60_000) {
    const minutes = Math.floor(safe / 60_000);
    const seconds = Math.floor((safe % 60_000) / 1000);
    return { value: minutes.toLocaleString('en-US'), unit: '分钟', rest: String(seconds), restUnit: '秒' };
  }
  if (safe > 0 && safe < 1000) return { value: '<1', unit: '秒', rest: '', restUnit: '' };
  return { value: String(Math.floor(safe / 1000)), unit: '秒', rest: '', restUnit: '' };
}

/** 读数区/悬浮提示用的完整中文时长，向下取整，不虚报。 */
export function formatStatDuration(ms: number): string {
  const safe = cleanMs(ms);
  if (safe <= 0) return '0 分钟';
  if (safe < 1000) return '不到 1 秒';
  const totalSeconds = Math.floor(safe / 1000);
  if (totalSeconds < 60) return `${totalSeconds} 秒`;
  const totalMinutes = Math.floor(totalSeconds / 60);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours <= 0) return `${minutes} 分钟`;
  return minutes > 0 ? `${hours} 小时 ${minutes} 分钟` : `${hours} 小时`;
}

/** 紧凑时长：用于事实卡、榜单和轴标签，分钟四舍五入并正确进位。 */
export function formatStatCompact(ms: number): string {
  const safe = cleanMs(ms);
  if (safe <= 0) return '0 分';
  if (safe < 60_000) {
    const seconds = Math.round(safe / 1000);
    return seconds >= 60 ? '1 分钟' : `${Math.max(1, seconds)} 秒`;
  }
  const totalMinutes = Math.round(safe / 60_000);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours <= 0) return `${minutes} 分钟`;
  return minutes > 0 ? `${hours} 小时 ${minutes} 分` : `${hours} 小时`;
}

export function formatStatPercent(fraction: number, digits = 1): string {
  if (!Number.isFinite(fraction) || fraction <= 0) return '0%';
  const pct = fraction * 100;
  if (pct < 0.1) return '<0.1%';
  return `${pct.toFixed(digits)}%`;
}

export function formatMonthDay(day: string): string {
  const parsed = parseDayKey(day);
  return parsed ? `${parsed.month} 月 ${parsed.day} 日` : day;
}

export function formatMonthDayWeekday(day: string): string {
  const parsed = parseDayKey(day);
  if (!parsed) return day;
  return `${parsed.month} 月 ${parsed.day} 日 · ${WEEKDAY_LABELS[parsed.weekday]}`;
}

export function formatDotDate(day: string): string {
  const parsed = parseDayKey(day);
  return parsed ? `${parsed.month}.${pad2(parsed.day)}` : day;
}

export function formatSlashDate(day: string): string {
  const parsed = parseDayKey(day);
  return parsed ? `${pad2(parsed.month)}/${pad2(parsed.day)}` : day;
}
