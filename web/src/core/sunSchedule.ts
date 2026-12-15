/**
 * 「跟随日出日落」控制器：免密钥接入 Open-Meteo。
 * - 自动定位：ipwho.is 给出城市级坐标（不保存公网 IP），再向 Open-Meteo 查询今天的日出/日落；
 * - 手动地点：Open-Meteo Geocoding 搜索城市，坐标经本机设置持久化；
 * - 网络/解析失败保留已有缓存，并在界面显示原因与重试入口；没有缓存时主题回退 07:00 / 19:00。
 * - 只负责刷新缓存；真正的跨时刻切换、整页过渡、灵动岛与壁纸联动沿用 theme.ts / 原生定时器。
 */
import { getSettings, onSettingsChange, patchSettings, type Settings } from './settings';
import {
  isSunForecastDue,
  parseGeocodingResults,
  parseIpLocation,
  parseOpenMeteoForecast,
  type SunPlace,
} from './sunTimes';

export type SunScheduleStatus = 'idle' | 'loading' | 'ready' | 'error';

export interface SunScheduleUiState {
  status: SunScheduleStatus;
  /** 失败原因（仅在 status=error 时非空）；不包含网络细节里的密钥（本接口本来也无密钥）。 */
  error: string;
}

const AUTO_LOCATION_URL = 'https://ipwho.is/';
const GEOCODING_URL = 'https://geocoding-api.open-meteo.com/v1/search';
const FORECAST_URL = 'https://api.open-meteo.com/v1/forecast';
const REQUEST_TIMEOUT_MS = 9000;
const RETRY_COOLDOWN_MS = 60_000;
const REFRESH_POLL_MS = 60_000;

let state: SunScheduleUiState = { status: 'idle', error: '' };
const listeners = new Set<(next: SunScheduleUiState) => void>();
let initialized = false;
let inFlight: Promise<void> | null = null;
let nextRetryAt = 0;
let lastObservedMode = '';

function publish(next: SunScheduleUiState): void {
  state = next;
  listeners.forEach((listener) => {
    try {
      listener(state);
    } catch (error) {
      console.warn('[sun] listener failed', error);
    }
  });
}

export function getSunScheduleState(): SunScheduleUiState {
  return state;
}

export function onSunScheduleState(listener: (next: SunScheduleUiState) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

async function fetchJson(url: string): Promise<unknown> {
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS) : 0;
  try {
    const response = await fetch(url, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      cache: 'no-store',
      signal: controller?.signal,
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return await response.json();
  } finally {
    clearTimeout(timer);
  }
}

function describeFailure(error: unknown): string {
  if (error && typeof error === 'object' && (error as { name?: string }).name === 'AbortError') return '请求超时';
  // fetch 的 TypeError 可能来自不同 realm（嵌入页/测试沙箱），按 name 识别更稳妥。
  if (error && typeof error === 'object' && (error as { name?: string }).name === 'TypeError') return '网络不可用';
  if (error instanceof Error && error.message) return error.message;
  return '未知错误';
}

type SunAppearance = Settings['appearance'];
type LocationSource = 'auto' | 'manual';

function coordinatesOf(appearance: SunAppearance): { latitude: number; longitude: number } | null {
  const latitude = appearance.sunLatitude;
  const longitude = appearance.sunLongitude;
  return typeof latitude === 'number' && Number.isFinite(latitude)
    && typeof longitude === 'number' && Number.isFinite(longitude)
    ? { latitude, longitude } : null;
}

/** 请求返回时只允许写回仍与这次请求匹配的设置，避免慢响应覆盖用户刚选的新城市/新模式。 */
function stillMatchesCurrent(appearance: SunAppearance, source: LocationSource, coords: { latitude: number; longitude: number } | null): boolean {
  if (appearance.colorMode !== 'sun' || appearance.sunLocationSource !== source) return false;
  if (source === 'manual') {
    const current = coordinatesOf(appearance);
    // 初始就没有坐标的手动地点仍是“当前请求”：让刷新流程报缺少坐标并进入失败冷却，
    // 不能当成过期响应反复自动重试。响应带回坐标而当前地点已被清空时才算过期。
    if (!coords) return !current;
    if (!current) return false;
    return Math.abs(current.latitude - coords.latitude) < 0.0002
      && Math.abs(current.longitude - coords.longitude) < 0.0002;
  }
  return true;
}

/**
 * 获取/刷新日出日落。force=true 用于用户点「重新获取」，绕过 6 小时缓存与失败冷却；
 * 同一时刻只保留一个请求，避免重复消耗免费 API 配额。
 */
export function refreshSunTimes(force = false): Promise<void> {
  if (inFlight) return inFlight;
  const initial = getSettings().appearance;
  if (initial.colorMode !== 'sun') return Promise.resolve();
  // 直接刷新（如设置页点「重新获取」）也属于当前已处于日出日落模式；
  // 记录后，紧接着的同步不会误判为“刚从别的模式切进来”而清掉失败冷却。
  lastObservedMode = 'sun';
  const now = Date.now();
  if (!force && !isSunForecastDue(initial, now)) return Promise.resolve();
  if (!force && now < nextRetryAt) return Promise.resolve();

  inFlight = (async () => {
    const source: LocationSource = initial.sunLocationSource === 'manual' ? 'manual' : 'auto';
    let coords = source === 'manual' ? coordinatesOf(initial) : null;
    let autoLabel = '';
    publish({ status: 'loading', error: '' });
    let retryRelevant = false;
    try {
      if (!stillMatchesCurrent(getSettings().appearance, source, coords)) {
        retryRelevant = true;
        return;
      }
      if (source === 'auto') {
        const located = parseIpLocation(await fetchJson(AUTO_LOCATION_URL));
        if (!located) throw new Error('未能识别当前位置');
        coords = { latitude: located.latitude, longitude: located.longitude };
        autoLabel = located.label;
        const latest = getSettings().appearance;
        if (!stillMatchesCurrent(latest, source, coords)) {
          retryRelevant = true;
          return;
        }
      }
      if (!coords) throw new Error('缺少地点坐标');
      const query = new URLSearchParams({
        latitude: String(coords.latitude),
        longitude: String(coords.longitude),
        daily: 'sunrise,sunset',
        timezone: 'auto',
        forecast_days: '1',
        timeformat: 'unixtime',
      });
      const forecast = parseOpenMeteoForecast(await fetchJson(`${FORECAST_URL}?${query.toString()}`));
      if (!forecast) throw new Error('该地点今天没有可用的日出日落');
      const latest = getSettings().appearance;
      if (!stillMatchesCurrent(latest, source, coords)) {
        retryRelevant = true;
        return;
      }
      // 自动定位只在成功取得预报后写入城市显示名；坐标不写入前端设置，刷新时重新定位。
      const patch: Partial<SunAppearance> = {
        sunriseTime: forecast.sunriseTime,
        sunsetTime: forecast.sunsetTime,
        sunUpdatedAt: new Date().toISOString(),
        ...(source === 'auto' ? { sunLocation: autoLabel || latest.sunLocation || '当前位置' } : {}),
      };
      nextRetryAt = 0;
      patchSettings({ appearance: patch });
      publish({ status: 'ready', error: '' });
    } catch (error) {
      if (!stillMatchesCurrent(getSettings().appearance, source, coords)) {
        retryRelevant = true;
        return;
      }
      nextRetryAt = Date.now() + RETRY_COOLDOWN_MS;
      const reason = describeFailure(error);
      publish({
        status: 'error',
        error: source === 'auto'
          ? `自动定位失败（${reason}）`
          : `日出日落获取失败（${reason}）`,
      });
    } finally {
      inFlight = null;
      // try 里的 return 会先执行 finally 再直接返回，不能把重启排在 finally 之后。
      // 过期请求在这里释放串行锁后立即按当前设置重跑，避免改选/刷新被旧请求吞掉。
      if (retryRelevant) syncSunSchedule();
    }
  })();
  return inFlight;
}

/** 从设置同步刷新状态：只有当前为 sun 且缓存过期才联网；设置变化、窗口重新可见/聚焦时调用。 */
export function syncSunSchedule(): void {
  const appearance = getSettings().appearance;
  if (appearance.colorMode !== 'sun') {
    lastObservedMode = appearance.colorMode;
    return;
  }
  if (lastObservedMode !== 'sun') {
    // 刚切换到跟随日出日落：若此前失败过，重新给一次立即请求的机会。
    nextRetryAt = 0;
  }
  lastObservedMode = 'sun';
  if (Date.now() < nextRetryAt) return;
  if (!isSunForecastDue(appearance, Date.now())) return;
  void refreshSunTimes(false);
}

/** 主入口读完设置后调用：监听设置变化、窗口唤醒与跨日/过期轮询。 */
export function initSunSchedule(): void {
  if (initialized) return;
  initialized = true;
  lastObservedMode = getSettings().appearance.colorMode;
  onSettingsChange(() => syncSunSchedule());
  if (typeof window !== 'undefined') {
    window.addEventListener('focus', () => syncSunSchedule());
    window.addEventListener('pageshow', () => syncSunSchedule());
    window.setInterval(() => syncSunSchedule(), REFRESH_POLL_MS);
  }
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) syncSunSchedule();
    });
  }
  syncSunSchedule();
}

/** 搜索城市（Open-Meteo Geocoding，免密钥）；空输入直接返回空数组，失败时抛给界面显示。 */
export async function searchSunLocations(query: string): Promise<SunPlace[]> {
  const name = query.trim();
  if (!name) return [];
  const params = new URLSearchParams({ name, count: '6', language: 'zh', format: 'json' });
  return parseGeocodingResults(await fetchJson(`${GEOCODING_URL}?${params.toString()}`));
}

/** 选用手动城市：立即清空旧地点缓存并切到太阳模式；控制器随后查询新地点。 */
export function chooseSunLocation(place: SunPlace): void {
  nextRetryAt = 0;
  lastObservedMode = 'sun';
  patchSettings({
    appearance: {
      colorMode: 'sun',
      sunLocationSource: 'manual',
      sunLocation: place.label,
      sunLatitude: place.latitude,
      sunLongitude: place.longitude,
      sunriseTime: '',
      sunsetTime: '',
      sunUpdatedAt: '',
    },
  });
  syncSunSchedule();
}

/** 恢复按公网出口 IP 自动定位：丢弃手动地点缓存并立即重新获取。 */
export function useAutomaticSunLocation(): void {
  nextRetryAt = 0;
  lastObservedMode = 'sun';
  patchSettings({
    appearance: {
      colorMode: 'sun',
      sunLocationSource: 'auto',
      sunLocation: '',
      sunriseTime: '',
      sunsetTime: '',
      sunUpdatedAt: '',
    },
  });
  syncSunSchedule();
}
