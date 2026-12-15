// Run with: node --test web/tests/sunSchedule.test.cjs
// 「跟随日出日落」离线回归：固定 API 响应与时钟，不发起真实网络请求。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

const ROOT = path.resolve(__dirname, '..');

function compile(relativePath) {
  const file = path.join(ROOT, relativePath);
  return ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
}

function instantiate(relativePath, sandbox, mocks) {
  const module = { exports: {} };
  const load = new vm.Script(`(function(require, module, exports){${compile(relativePath)}\n})`, { filename: relativePath })
    .runInContext(sandbox);
  load((id) => {
    if (mocks[id]) return mocks[id];
    throw new Error(`unexpected require: ${id} (from ${relativePath})`);
  }, module, module.exports);
  return module.exports;
}

function dateWithLocalClock(hour, minute, day = 15) {
  return new Date(2026, 11, day, hour, minute, 0, 0);
}

function forecastPayload(sunriseAt, sunsetAt) {
  return {
    latitude: 31.23,
    longitude: 121.47,
    daily: {
      time: [Math.floor(sunriseAt / 1000)],
      sunrise: [Math.floor(sunriseAt / 1000)],
      sunset: [Math.floor(sunsetAt / 1000)],
    },
  };
}

function flush(rounds = 12) {
  return (async () => {
    for (let i = 0; i < rounds; i += 1) await new Promise((resolve) => setImmediate(resolve));
  })();
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

function loadPure() {
  const sandbox = { console, Date };
  vm.createContext(sandbox);
  const colorSchedule = instantiate('src/core/colorSchedule.ts', sandbox, {});
  const sunTimes = instantiate('src/core/sunTimes.ts', sandbox, { './colorSchedule': colorSchedule });
  return { sunTimes, colorSchedule };
}

function createControllerHarness({ appearance = {}, now = dateWithLocalClock(12, 0).getTime() } = {}) {
  const baseAppearance = {
    colorMode: 'sun',
    dayStartTime: '07:00',
    nightStartTime: '19:00',
    sunriseTime: '',
    sunsetTime: '',
    sunLocation: '',
    sunLocationSource: 'auto',
    sunLatitude: null,
    sunLongitude: null,
    sunUpdatedAt: '',
    ...appearance,
  };
  let current = { appearance: baseAppearance };
  const settingsListeners = new Set();
  const clock = { now };
  class MockDate extends Date {
    constructor(...args) {
      super(...(args.length ? args : [clock.now]));
    }
    static now() { return clock.now; }
  }
  const fakeSetTimeout = (fn) => ({ fn, unref() {} });
  const fakeClearTimeout = () => {};
  const windowEvents = new Map();
  const intervals = [];
  const window = {
    addEventListener(type, listener) { windowEvents.set(type, listener); },
    setInterval(fn, ms) { intervals.push({ fn, ms }); return intervals.length; },
  };
  const documentEvents = new Map();
  const document = {
    hidden: false,
    addEventListener(type, listener) { documentEvents.set(type, listener); },
  };
  const settings = {
    getSettings: () => current,
    onSettingsChange(listener) {
      settingsListeners.add(listener);
      return () => settingsListeners.delete(listener);
    },
    patchSettings(patch) {
      const next = { ...current.appearance, ...patch.appearance };
      if (next.sunLocationSource !== 'manual') {
        next.sunLatitude = null;
        next.sunLongitude = null;
      }
      current = { ...current, appearance: next };
      for (const listener of settingsListeners) listener(current, { origin: 'local' });
      return current;
    },
  };
  const calls = [];
  let fetchImpl = async () => { throw new Error('fetch responder not configured'); };
  const fetchStub = (url, init) => {
    calls.push({ url: String(url), init });
    return fetchImpl(String(url), init);
  };
  const sandbox = {
    console, URLSearchParams, AbortController, Date: MockDate, window, document,
    setTimeout: fakeSetTimeout, clearTimeout: fakeClearTimeout, fetch: fetchStub,
  };
  vm.createContext(sandbox);
  const colorSchedule = instantiate('src/core/colorSchedule.ts', sandbox, {});
  const sunTimes = instantiate('src/core/sunTimes.ts', sandbox, { './colorSchedule': colorSchedule });
  const controller = instantiate('src/core/sunSchedule.ts', sandbox, { './settings': settings, './sunTimes': sunTimes });
  return {
    sunTimes, controller, settings, clock, calls, intervals, windowEvents, documentEvents,
    get appearance() { return current.appearance; },
    setFetch(fn) { fetchImpl = fn; },
  };
}

const jsonResponse = (payload) => ({ ok: true, status: 200, json: async () => payload });

test('forecast parser converts Open-Meteo unixtime into local paired clock times and rejects incomplete data', () => {
  const { sunTimes } = loadPure();
  const sunriseAt = dateWithLocalClock(6, 42).getTime();
  const sunsetAt = dateWithLocalClock(17, 8).getTime();
  const parsed = sunTimes.parseOpenMeteoForecast(forecastPayload(sunriseAt, sunsetAt));
  assert.deepEqual({ ...parsed }, {
    sunriseAt, sunsetAt, sunriseTime: '06:42', sunsetTime: '17:08',
  });
  assert.equal(sunTimes.parseOpenMeteoForecast({ daily: { sunrise: [sunriseAt / 1000], sunset: [null] } }), null);
  assert.equal(sunTimes.parseOpenMeteoForecast({ daily: { sunrise: [sunriseAt / 1000], sunset: [sunriseAt / 1000] } }), null);
  // 同一分钟对齐会形成零长度时段，同样不可用。
  assert.equal(sunTimes.parseOpenMeteoForecast(forecastPayload(sunriseAt, sunriseAt + 20_000)), null);
  assert.equal(sunTimes.parseOpenMeteoForecast({ daily: { sunrise: ['0'], sunset: ['1'] } }), null);
});

test('IP and city geocoding parsers validate coordinates, build readable labels and cap results', () => {
  const { sunTimes } = loadPure();
  const ip = sunTimes.parseIpLocation({
    success: true, city: '上海', region: '上海市', country: '中国', latitude: '31.2304', longitude: 121.4737,
  });
  assert.deepEqual({ ...ip }, { label: '上海 · 上海市 · 中国', latitude: 31.2304, longitude: 121.4737 });
  assert.equal(sunTimes.parseIpLocation({ success: false, latitude: 1, longitude: 2 }), null);
  assert.equal(sunTimes.parseIpLocation({ success: true, latitude: 91, longitude: 2 }), null);

  const results = Array.from({ length: 9 }, (_, index) => ({
    id: index + 1, name: index === 0 ? 'Tokyo' : `City ${index}`, admin1: 'Tokyo', country: 'Japan',
    latitude: 35.6895, longitude: 139.6917,
  }));
  results.splice(1, 0, { name: 'Broken', latitude: 120, longitude: 0 }, { name: 'Missing' });
  const places = sunTimes.parseGeocodingResults({ results });
  assert.equal(places.length, 6);
  assert.deepEqual({ ...places[0] }, { id: '1', label: 'Tokyo · Japan', latitude: 35.6895, longitude: 139.6917 });
  assert.deepEqual([...sunTimes.parseGeocodingResults({ results: 'nope' })], []);
  assert.deepEqual([...sunTimes.parseGeocodingResults(null)], []);
});

test('forecast cache expires at local midnight, after six hours or when the clock is rolled back', () => {
  const { sunTimes } = loadPure();
  const updated = dateWithLocalClock(18, 0);
  const base = {
    colorMode: 'sun', sunriseTime: '06:42', sunsetTime: '18:10', sunLocationSource: 'auto',
    sunLatitude: null, sunLongitude: null, sunUpdatedAt: updated.toISOString(),
  };
  assert.equal(sunTimes.isSunForecastDue(base, updated.getTime() + 5 * 60 * 60 * 1000), false);
  assert.equal(sunTimes.isSunForecastDue(base, updated.getTime() + 6 * 60 * 60 * 1000), true);
  assert.equal(sunTimes.isSunForecastDue(base, updated.getTime() - 11_000), true);
  assert.equal(sunTimes.isSunForecastDue({ ...base, sunUpdatedAt: '' }, updated.getTime()), true);
  assert.equal(sunTimes.isSunForecastDue({ ...base, colorMode: 'schedule' }, updated.getTime()), false);
  assert.equal(sunTimes.isSunForecastDue({ ...base, sunriseTime: '', sunsetTime: '' }, updated.getTime()), true);
  // 手动地点没有有效坐标时，即便缓存时间很新也必须重新获取。
  assert.equal(sunTimes.isSunForecastDue({
    ...base, sunLocationSource: 'manual', sunLatitude: null, sunLongitude: 121.47,
  }, updated.getTime()), true);
  const beforeMidnight = new Date(2026, 11, 15, 23, 30).toISOString();
  assert.equal(sunTimes.isSunForecastDue({ ...base, sunUpdatedAt: beforeMidnight }, dateWithLocalClock(0, 5, 16).getTime()), true);
});

test('automatic mode geolocates, fetches the forecast once, persists cache and refreshes only when due', async () => {
  const h = createControllerHarness();
  const sunriseAt = dateWithLocalClock(6, 42).getTime();
  const sunsetAt = dateWithLocalClock(18, 10).getTime();
  h.setFetch(async (url) => {
    if (url.startsWith('https://ipwho.is/')) {
      return jsonResponse({ success: true, city: '上海', region: '上海市', country: '中国', latitude: 31.2304, longitude: 121.4737 });
    }
    if (url.startsWith('https://api.open-meteo.com/v1/forecast')) {
      return jsonResponse(forecastPayload(sunriseAt, sunsetAt));
    }
    throw new Error(`unexpected URL ${url}`);
  });
  h.controller.initSunSchedule();
  await flush();
  assert.equal(h.appearance.sunriseTime, '06:42');
  assert.equal(h.appearance.sunsetTime, '18:10');
  assert.equal(h.appearance.sunLocation, '上海 · 上海市 · 中国');
  assert.equal(h.appearance.sunLocationSource, 'auto');
  assert.equal(h.appearance.sunLatitude, null);
  assert.equal(h.appearance.sunLongitude, null);
  assert.equal(h.appearance.sunUpdatedAt, new Date(h.clock.now).toISOString());
  assert.deepEqual({ ...h.controller.getSunScheduleState() }, { status: 'ready', error: '' });
  assert.equal(h.calls.length, 2);
  const forecastUrl = new URL(h.calls[1].url);
  assert.equal(forecastUrl.searchParams.get('latitude'), '31.2304');
  assert.equal(forecastUrl.searchParams.get('longitude'), '121.4737');
  assert.equal(forecastUrl.searchParams.get('daily'), 'sunrise,sunset');
  assert.equal(forecastUrl.searchParams.get('timezone'), 'auto');
  assert.equal(forecastUrl.searchParams.get('timeformat'), 'unixtime');
  assert.equal(h.intervals[0].ms, 60_000);

  // 六小时内不重复消耗接口。
  h.clock.now += 60 * 60 * 1000;
  h.windowEvents.get('focus')();
  await flush();
  assert.equal(h.calls.length, 2);

  // 过期后由唤醒事件刷新，并重新根据公网出口定位。
  h.clock.now += 5 * 60 * 60 * 1000 + 1;
  h.windowEvents.get('focus')();
  await flush();
  assert.equal(h.calls.length, 4);
  assert.ok(h.calls[2].url.startsWith('https://ipwho.is/'));
  assert.equal(h.controller.getSunScheduleState().status, 'ready');
});

test('network failure falls back with a reason, keeps old cache and respects the retry cooldown', async () => {
  const sunriseAt = dateWithLocalClock(6, 42).getTime();
  const sunsetAt = dateWithLocalClock(18, 10).getTime();
  const h = createControllerHarness({
    appearance: {
      sunriseTime: '06:42', sunsetTime: '18:10', sunLocation: '旧地点',
      sunUpdatedAt: new Date(dateWithLocalClock(12, 0).getTime() - 7 * 60 * 60 * 1000).toISOString(),
    },
  });
  h.setFetch(async () => { throw new TypeError('network down'); });
  await h.controller.refreshSunTimes(false);
  assert.deepEqual({ ...h.controller.getSunScheduleState() }, { status: 'error', error: '自动定位失败（网络不可用）' });
  assert.equal(h.appearance.sunriseTime, '06:42', 'last good forecast remains usable');
  assert.equal(h.appearance.sunsetTime, '18:10');
  assert.equal(h.calls.length, 1);

  h.controller.syncSunSchedule();
  await flush();
  assert.equal(h.calls.length, 1, 'cooldown suppresses immediate hammering');
  h.clock.now += 60_001;
  h.setFetch(async (url) => url.startsWith('https://ipwho.is/')
    ? jsonResponse({ success: true, city: '杭州', latitude: 30.2741, longitude: 120.1551 })
    : jsonResponse(forecastPayload(sunriseAt, sunsetAt)));
  h.controller.syncSunSchedule();
  await flush();
  assert.equal(h.calls.length, 3);
  assert.equal(h.controller.getSunScheduleState().status, 'ready');
  assert.equal(h.appearance.sunLocation, '杭州');
});

test('city search encodes the query and choosing a manual place fetches that exact coordinate', async () => {
  const h = createControllerHarness();
  const sunriseAt = dateWithLocalClock(6, 51).getTime();
  const sunsetAt = dateWithLocalClock(16, 55).getTime();
  h.setFetch(async (url) => {
    if (url.startsWith('https://geocoding-api.open-meteo.com/v1/search')) {
      return jsonResponse({ results: [{ id: 1850147, name: '东京', admin1: '东京都', country: '日本', latitude: 35.6895, longitude: 139.6917 }] });
    }
    if (url.startsWith('https://api.open-meteo.com/v1/forecast')) return jsonResponse(forecastPayload(sunriseAt, sunsetAt));
    throw new Error(`unexpected URL ${url}`);
  });
  const places = await h.controller.searchSunLocations('  东京  ');
  assert.equal(places.length, 1);
  const searchUrl = new URL(h.calls[0].url);
  assert.equal(searchUrl.searchParams.get('name'), '东京');
  assert.equal(searchUrl.searchParams.get('count'), '6');
  assert.equal(searchUrl.searchParams.get('language'), 'zh');
  assert.equal(h.calls.length, 1, 'searching alone must not start a forecast request or change location');

  h.controller.chooseSunLocation(places[0]);
  await flush();
  assert.equal(h.appearance.colorMode, 'sun');
  assert.equal(h.appearance.sunLocationSource, 'manual');
  assert.equal(h.appearance.sunLocation, '东京 · 东京都 · 日本');
  assert.equal(h.appearance.sunLatitude, 35.6895);
  assert.equal(h.appearance.sunLongitude, 139.6917);
  assert.equal(h.appearance.sunriseTime, '06:51');
  assert.equal(h.appearance.sunsetTime, '16:55');
  assert.equal(h.calls.length, 2);
  const forecastUrl = new URL(h.calls[1].url);
  assert.equal(forecastUrl.searchParams.get('latitude'), '35.6895');
  assert.equal(forecastUrl.searchParams.get('longitude'), '139.6917');
  assert.ok(!h.calls.some(({ url }) => url.startsWith('https://ipwho.is/')));
});

test('a slow automatic lookup cannot overwrite a city chosen while it was in flight', async () => {
  const manualForecast = deferred();
  const autoIp = deferred();
  const h = createControllerHarness();
  const rise = dateWithLocalClock(7, 3).getTime();
  const set = dateWithLocalClock(17, 46).getTime();
  h.setFetch((url) => {
    if (url.startsWith('https://ipwho.is/')) return autoIp.promise;
    if (url.startsWith('https://api.open-meteo.com/v1/forecast')) {
      return new URL(url).searchParams.get('latitude') === '31.2304'
        ? Promise.resolve(jsonResponse(forecastPayload(dateWithLocalClock(5, 1).getTime(), dateWithLocalClock(19, 59).getTime())))
        : manualForecast.promise;
    }
    return Promise.reject(new Error(`unexpected URL ${url}`));
  });
  const automatic = h.controller.refreshSunTimes(true);
  await flush();
  assert.equal(h.calls.length, 1);
  // 用户在自动定位仍等待时改选北京。
  h.controller.chooseSunLocation({ id: 'bj', label: '北京 · 北京市 · 中国', latitude: 39.9042, longitude: 116.4074 });
  autoIp.resolve(jsonResponse({ success: true, city: '上海', latitude: 31.2304, longitude: 121.4737 }));
  await automatic;
  await flush();
  assert.equal(h.calls.length, 2, `stale automatic lookup must not call forecast for the old coordinates: ${JSON.stringify({
    calls: h.calls.map(({ url }) => url), appearance: h.appearance, state: h.controller.getSunScheduleState(),
  })}`);
  const manualCall = new URL(h.calls[1].url);
  assert.equal(manualCall.searchParams.get('latitude'), '39.9042');
  assert.equal(manualCall.searchParams.get('longitude'), '116.4074');
  assert.equal(h.appearance.sunLocation, '北京 · 北京市 · 中国');
  assert.equal(h.appearance.sunLocationSource, 'manual');
  manualForecast.resolve(jsonResponse(forecastPayload(rise, set)));
  await flush();
  assert.equal(h.appearance.sunriseTime, '07:03');
  assert.equal(h.appearance.sunsetTime, '17:46');
  assert.equal(h.appearance.sunLocation, '北京 · 北京市 · 中国');
  assert.equal(h.controller.getSunScheduleState().status, 'ready');
});

test('a manual place without coordinates enters error cooldown instead of an async retry loop', async () => {
  const h = createControllerHarness({
    appearance: { sunLocationSource: 'manual', sunLocation: '损坏的地点', sunLatitude: null, sunLongitude: null },
  });
  h.setFetch(async () => { throw new Error('must not perform network I/O'); });
  await h.controller.refreshSunTimes(true);
  await flush(30);
  assert.equal(h.calls.length, 0);
  assert.deepEqual({ ...h.controller.getSunScheduleState() }, { status: 'error', error: '日出日落获取失败（缺少地点坐标）' });
  h.controller.syncSunSchedule();
  await flush(30);
  assert.equal(h.calls.length, 0);
});

test('settings normalization keeps sun cache paired, clamps/masks location data and migrates old settings', () => {
  const storage = new Map();
  const sandbox = {
    console,
    Date,
    document: { documentElement: { dataset: {}, classList: { toggle() {} } } },
    window: {
      localStorage: { getItem: (k) => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, String(v)), removeItem: (k) => storage.delete(k) },
      setTimeout: () => 1, clearTimeout() {}, dispatchEvent() {},
    },
    CustomEvent: class { constructor(type, options = {}) { this.type = type; this.detail = options.detail; } },
  };
  vm.createContext(sandbox);
  const colorSchedule = instantiate('src/core/colorSchedule.ts', sandbox, {});
  const bridge = { hostAvailable: () => false, host: {} };
  const settings = instantiate('src/core/settings.ts', sandbox, { './bridge': bridge, './colorSchedule': colorSchedule });

  const old = settings.normalizeSettings({ appearance: { colorMode: 'dark' } });
  assert.equal(old.appearance.colorMode, 'dark');
  assert.equal(old.appearance.sunriseTime, '');
  assert.equal(old.appearance.sunsetTime, '');
  assert.equal(old.appearance.sunLocationSource, 'auto');
  assert.equal(old.appearance.sunLatitude, null);

  const manual = settings.normalizeSettings({
    appearance: {
      colorMode: 'sun', sunriseTime: '6:05', sunsetTime: '18:30', sunLocation: '  东京 · 日本  ',
      sunLocationSource: 'manual', sunLatitude: 35.68951234, sunLongitude: 139.69171234,
      sunUpdatedAt: '2026-12-15T04:00:00+08:00',
    },
  });
  assert.equal(manual.appearance.colorMode, 'sun');
  assert.equal(manual.appearance.sunriseTime, '06:05');
  assert.equal(manual.appearance.sunsetTime, '18:30');
  assert.equal(manual.appearance.sunLocation, '东京 · 日本');
  assert.equal(manual.appearance.sunLatitude, 35.6895);
  assert.equal(manual.appearance.sunLongitude, 139.6917);
  assert.equal(manual.appearance.sunUpdatedAt, '2026-12-14T20:00:00.000Z');

  const automatic = settings.normalizeSettings({
    appearance: {
      colorMode: 'sun', sunriseTime: '06:05', sunsetTime: '18:30', sunLocationSource: 'auto',
      sunLatitude: 31.23, sunLongitude: 121.47, sunUpdatedAt: '2026-12-15T04:00:00Z',
    },
  });
  assert.equal(automatic.appearance.sunLatitude, null, 'automatic mode never persists client coordinates');
  assert.equal(automatic.appearance.sunLongitude, null);

  const invalid = settings.normalizeSettings({
    appearance: {
      colorMode: 'sun', sunriseTime: '25:99', sunsetTime: '18:30', sunUpdatedAt: '2026-12-15T04:00:00Z',
      sunLocationSource: 'manual', sunLatitude: '31.23bad', sunLongitude: 500,
    },
  });
  assert.equal(invalid.appearance.sunriseTime, '');
  assert.equal(invalid.appearance.sunsetTime, '', 'half a forecast is discarded');
  assert.equal(invalid.appearance.sunUpdatedAt, '', 'invalid cache clears update timestamp');
  assert.equal(invalid.appearance.sunLatitude, null);
  assert.equal(invalid.appearance.sunLongitude, null);
  // 缺少新字段的旧定时配置不受影响。
  const legacySchedule = settings.normalizeSettings({ appearance: { colorMode: 'schedule', dayStartTime: '08:10', nightStartTime: '20:20' } });
  assert.equal(legacySchedule.appearance.dayStartTime, '08:10');
  assert.equal(legacySchedule.appearance.nightStartTime, '20:20');
  assert.equal(legacySchedule.appearance.sunriseTime, '');
});
