/**
 * 日出日落的纯数据层：解析 Open-Meteo / IP 定位 / 城市搜索响应，并判断缓存是否过期。
 * 不直接联网，便于在 Node 回归中固定响应做确定性测试。
 */
import { formatClockMinutes } from './colorSchedule';
import type { Settings } from './settings';

export interface SunForecast {
  /** 绝对时刻（UTC 毫秒），用于比较今天/明天与测试跨时区换算。 */
  sunriseAt: number;
  sunsetAt: number;
  /** 已换到本机时区的 HH:mm；夜间/白天按本机时钟递推，跨时区时天然形成跨午夜时段。 */
  sunriseTime: string;
  sunsetTime: string;
}

export interface SunPlace {
  id: string;
  label: string;
  latitude: number;
  longitude: number;
}

export interface SunAutoLocation {
  label: string;
  latitude: number;
  longitude: number;
}

export const SUN_FORECAST_MAX_AGE_MS = 6 * 60 * 60 * 1000;

function finite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function coordinate(value: unknown, limit: number): number | null {
  const numeric = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  if (!finite(numeric) || Math.abs(numeric) > limit) return null;
  return Math.round(numeric * 10000) / 10000;
}

function unixSeconds(value: unknown): number | null {
  const numeric = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  if (!finite(numeric) || numeric <= 0) return null;
  // Open-Meteo 的 unixtime 为秒；防御性拒绝明显不是秒级的脏值。
  const ms = numeric * 1000;
  return Number.isFinite(ms) && ms > Date.UTC(2000, 0, 1) && ms < Date.UTC(2100, 0, 1) ? ms : null;
}

/** 解析 daily=sunrise,sunset&timeformat=unixtime。缺少合法成对时刻（如极昼/极夜）返回 null。 */
export function parseOpenMeteoForecast(payload: unknown): SunForecast | null {
  if (!payload || typeof payload !== 'object') return null;
  const daily = (payload as { daily?: unknown }).daily;
  if (!daily || typeof daily !== 'object') return null;
  const sunrise = (daily as { sunrise?: unknown }).sunrise;
  const sunset = (daily as { sunset?: unknown }).sunset;
  if (!Array.isArray(sunrise) || !Array.isArray(sunset)) return null;
  const sunriseAt = unixSeconds(sunrise[0]);
  const sunsetAt = unixSeconds(sunset[0]);
  if (sunriseAt === null || sunsetAt === null || sunriseAt === sunsetAt) return null;
  const rise = new Date(sunriseAt);
  const set = new Date(sunsetAt);
  const sunriseTime = formatClockMinutes(rise.getHours() * 60 + rise.getMinutes());
  const sunsetTime = formatClockMinutes(set.getHours() * 60 + set.getMinutes());
  // 日期变更线附近可能恰好取整到同一分钟；定时规则要求至少留出一分钟的不同时段。
  if (sunriseTime === sunsetTime) return null;
  return { sunriseAt, sunsetAt, sunriseTime, sunsetTime };
}

function placeLabel(...parts: unknown[]): string {
  const values: string[] = [];
  for (const part of parts) {
    if (typeof part !== 'string') continue;
    const text = part.trim();
    if (text && !values.includes(text)) values.push(text);
  }
  return values.join(' · ').slice(0, 80);
}

/** 解析 ipwho.is 的粗定位；只取城市级显示名与坐标，不保存公网 IP。 */
export function parseIpLocation(payload: unknown): SunAutoLocation | null {
  if (!payload || typeof payload !== 'object') return null;
  const data = payload as Record<string, unknown>;
  if (data.success === false) return null;
  const latitude = coordinate(data.latitude, 90);
  const longitude = coordinate(data.longitude, 180);
  const label = placeLabel(data.city, data.region, data.country) || '当前位置';
  if (latitude === null || longitude === null) return null;
  return { label, latitude, longitude };
}

/** 解析 Open-Meteo Geocoding 结果（城市/地区搜索，免密钥）。 */
export function parseGeocodingResults(payload: unknown): SunPlace[] {
  if (!payload || typeof payload !== 'object') return [];
  const results = (payload as { results?: unknown }).results;
  if (!Array.isArray(results)) return [];
  const places: SunPlace[] = [];
  for (const raw of results) {
    if (!raw || typeof raw !== 'object') continue;
    const item = raw as Record<string, unknown>;
    const latitude = coordinate(item.latitude, 90);
    const longitude = coordinate(item.longitude, 180);
    const label = placeLabel(item.name, item.admin1, item.country);
    if (latitude === null || longitude === null || !label) continue;
    places.push({
      id: String(item.id ?? `${latitude},${longitude},${label}`),
      label,
      latitude,
      longitude,
    });
    if (places.length >= 6) break;
  }
  return places;
}

/** 缓存需要刷新：缺少年/非法更新时间的缓存、跨过本机午夜、超过 6 小时，或系统时钟被明显回拨。 */
export function isSunForecastDue(
  appearance: Pick<Settings['appearance'], 'colorMode' | 'sunriseTime' | 'sunsetTime' | 'sunLocationSource' | 'sunLatitude' | 'sunLongitude' | 'sunUpdatedAt'>,
  nowMs: number = Date.now(),
): boolean {
  if (appearance.colorMode !== 'sun') return false;
  if (!appearance.sunriseTime || !appearance.sunsetTime) return true;
  if (appearance.sunLocationSource === 'manual') {
    const lat = appearance.sunLatitude;
    const lon = appearance.sunLongitude;
    if (!finite(lat) || !finite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return true;
  }
  const updated = Date.parse(appearance.sunUpdatedAt);
  if (!Number.isFinite(updated)) return true;
  const age = nowMs - updated;
  if (age < -10_000 || age >= SUN_FORECAST_MAX_AGE_MS) return true;
  const before = new Date(updated);
  const now = new Date(nowMs);
  return before.getFullYear() !== now.getFullYear()
    || before.getMonth() !== now.getMonth()
    || before.getDate() !== now.getDate();
}
