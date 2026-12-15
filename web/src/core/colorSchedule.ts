/**
 * 按本地时间自动切换明暗的纯函数（页面与 Node 测试共用，不依赖 DOM）。
 *
 * - 时间一律是 24 小时制 "HH:mm"，按运行设备的本地时区解释；
 * - [dayStartTime, nightStartTime) 是浅色时段，其余时间是深色时段；
 * - dayStartTime > nightStartTime 表示浅色时段跨过午夜（例如 20:00 → 次日 06:00）；
 * - 两个时间相同会让时段失去意义，归一到默认 07:00 / 19:00。
 */

export const DEFAULT_DAY_START_TIME = '07:00';
export const DEFAULT_NIGHT_START_TIME = '19:00';

export type ScheduledTheme = 'light' | 'dark';

export interface ColorSchedule {
  dayStartTime: string;
  nightStartTime: string;
}

export const DEFAULT_COLOR_SCHEDULE: Readonly<ColorSchedule> = Object.freeze({
  dayStartTime: DEFAULT_DAY_START_TIME,
  nightStartTime: DEFAULT_NIGHT_START_TIME,
});

/** "HH:mm" / "H:mm" → 当天分钟数；非法输入返回 null。 */
export function parseClockMinutes(value: unknown): number | null {
  if (typeof value !== 'string') return null;
  const match = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (!Number.isInteger(hours) || !Number.isInteger(minutes) || hours < 0 || hours > 23 || minutes < 0 || minutes > 59) {
    return null;
  }
  return hours * 60 + minutes;
}

export function formatClockMinutes(totalMinutes: number): string {
  const normalized = ((Math.round(totalMinutes) % 1440) + 1440) % 1440;
  const hours = Math.floor(normalized / 60);
  const minutes = normalized % 60;
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;
}

function normalizedFallback(fallback: ColorSchedule): { day: number; night: number } {
  const day = parseClockMinutes(fallback.dayStartTime) ?? parseClockMinutes(DEFAULT_DAY_START_TIME)!;
  let night = parseClockMinutes(fallback.nightStartTime) ?? parseClockMinutes(DEFAULT_NIGHT_START_TIME)!;
  if (day === night) {
    return {
      day: parseClockMinutes(DEFAULT_DAY_START_TIME)!,
      night: parseClockMinutes(DEFAULT_NIGHT_START_TIME)!,
    };
  }
  return { day, night };
}

/**
 * 归一化一对时间。单个字段损坏时只回退该字段；两个时间相同（或同时损坏）时回到
 * fallback（默认 07:00 / 19:00），绝不产出无法解释的“零时长白天/夜晚”。
 */
export function normalizeColorSchedule(
  dayStartTime: unknown,
  nightStartTime: unknown,
  fallback: ColorSchedule = DEFAULT_COLOR_SCHEDULE,
): ColorSchedule {
  const base = normalizedFallback(fallback);
  const parsedDay = parseClockMinutes(dayStartTime);
  const parsedNight = parseClockMinutes(nightStartTime);
  let day = parsedDay ?? base.day;
  let night = parsedNight ?? base.night;
  if (day === night) {
    if (parsedDay !== null && parsedNight === null) {
      day = base.day;
    } else if (parsedDay === null && parsedNight !== null) {
      night = base.night;
    } else {
      day = base.day;
      night = base.night;
    }
  }
  if (day === night) {
    day = parseClockMinutes(DEFAULT_DAY_START_TIME)!;
    night = parseClockMinutes(DEFAULT_NIGHT_START_TIME)!;
  }
  return { dayStartTime: formatClockMinutes(day), nightStartTime: formatClockMinutes(night) };
}

/** 本地时刻落在哪个时段；边界分钟整点生效（到 07:00 即浅色，到 19:00 即深色）。 */
export function resolveColorScheduleTheme(
  now: Date,
  dayStartTime: unknown = DEFAULT_DAY_START_TIME,
  nightStartTime: unknown = DEFAULT_NIGHT_START_TIME,
): ScheduledTheme {
  const schedule = normalizeColorSchedule(dayStartTime, nightStartTime);
  const day = parseClockMinutes(schedule.dayStartTime)!;
  const night = parseClockMinutes(schedule.nightStartTime)!;
  const current = now.getHours() * 60 + now.getMinutes();
  const inDaylight = day < night
    ? current >= day && current < night
    : current >= day || current < night;
  return inDaylight ? 'light' : 'dark';
}

export interface ColorScheduleTransition {
  /** 下一次切换后生效的明暗。 */
  theme: ScheduledTheme;
  /** 下一次切换的本地时刻（严格晚于传入的 now）。 */
  at: Date;
}

/**
 * 下一次定时切换。直接按本地年月日构造候选时刻，跨午夜与夏令时都由系统本地时钟处理；
 * 使用“本地日期 + 时分”而不是固定加 24h，避免夏令时切换日错过或提前一小时。
 */
export function nextColorScheduleTransition(
  now: Date,
  dayStartTime: unknown = DEFAULT_DAY_START_TIME,
  nightStartTime: unknown = DEFAULT_NIGHT_START_TIME,
): ColorScheduleTransition {
  const schedule = normalizeColorSchedule(dayStartTime, nightStartTime);
  const day = parseClockMinutes(schedule.dayStartTime)!;
  const night = parseClockMinutes(schedule.nightStartTime)!;
  const candidate = (minutes: number, theme: ScheduledTheme): ColorScheduleTransition => {
    const at = new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate(),
      Math.floor(minutes / 60),
      minutes % 60,
      0,
      0,
    );
    if (at.getTime() <= now.getTime()) at.setDate(at.getDate() + 1);
    return { theme, at };
  };
  const nextDaylight = candidate(day, 'light');
  const nextNight = candidate(night, 'dark');
  return nextNight.at.getTime() < nextDaylight.at.getTime() ? nextNight : nextDaylight;
}

/** 人性化显示倒计时，例如「7 小时 42 分钟」「12 分钟」「不到 1 分钟」；大于一天按小时显示。 */
export function formatScheduleCountdown(milliseconds: number): string {
  const totalMinutes = Math.ceil(Math.max(0, milliseconds) / 60_000);
  if (totalMinutes < 1) return '不到 1 分钟';
  const days = Math.floor(totalMinutes / 1440);
  const hours = Math.floor((totalMinutes % 1440) / 60);
  const minutes = totalMinutes % 60;
  const parts: string[] = [];
  if (days > 0) parts.push(`${days} 天`);
  if (hours > 0) parts.push(`${hours} 小时`);
  if (minutes > 0) parts.push(`${minutes} 分钟`);
  return parts.join(' ');
}
