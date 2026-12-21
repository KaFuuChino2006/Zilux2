// Run with: node --test web/tests/statsModel.test.cjs
// 收听档案派生模型：全部用真实结构的 ListeningStats 夹具验证，不依赖浏览器。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');

function loadTs(file) {
  const source = fs.readFileSync(file, 'utf8');
  const js = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    fileName: file,
  }).outputText;
  const loaded = new Module(file, module);
  loaded.filename = file;
  loaded.paths = Module._nodeModulePaths(path.dirname(file));
  loaded._compile(js, file);
  return loaded.exports;
}

const model = loadTs(path.resolve(__dirname, '../src/ui/statsModel.ts'));
const MIN = 60_000;
const NOW = new Date(2026, 11, 20, 21, 30, 0);

function track(overrides) {
  return {
    key: 'netease:1',
    source: 'netease',
    title: '晴天',
    artist: '周杰伦',
    cover: '',
    ms: 10 * MIN,
    plays: 1,
    lastAt: 1_700_000_000_000,
    ...overrides,
  };
}

function fixture() {
  const tracks = [
    track({ key: 'netease:1', title: '晴天', artist: ' 周杰伦 ', ms: 180 * MIN, plays: 8 }),
    track({ key: 'qq:2', source: 'qq', title: '夜曲', artist: '周杰伦', ms: 90 * MIN, plays: 12 }),
    track({ key: 'netease:3', title: '光年之外', artist: '邓紫棋', ms: 60 * MIN, plays: 10 }),
    track({ key: 'local:4', source: 'local', title: 'Nocturne', artist: '', ms: 30 * MIN, plays: 1 }),
    track({ key: 'kugou:5', source: 'kugou', title: '刚开播的歌', artist: '尚未计时', ms: 0, plays: 3 }),
    track({ key: 'netease:6', title: '稻香', artist: '周杰伦', ms: 24 * MIN, plays: 3, lastAt: 1_700_000_111_000 }),
  ];
  const hours = new Array(24).fill(0);
  hours[8] = 30 * MIN;
  hours[9] = 60 * MIN;
  hours[14] = 30 * MIN;
  hours[21] = 180 * MIN;
  hours[23] = 45 * MIN;
  return {
    totalMs: 384 * MIN,
    plays: 37,
    updatedAt: NOW.getTime(),
    days: {
      '2026-11-01': 120 * MIN,
      '2026-11-30': 90 * MIN,
      '2026-12-13': 24 * MIN,
      '2026-12-16': 15 * MIN,
      '2026-12-18': 60 * MIN,
      '2026-12-19': 30 * MIN,
      '2026-12-20': 45 * MIN,
    },
    tracks: Object.fromEntries(tracks.map((row) => [row.key, row])),
    hours,
  };
}

test('日序列：90 天连续补零、本地日期正确、范围汇总互不串味', () => {
  const stats = fixture();
  const archive = model.buildArchiveStats(stats, { now: NOW });
  assert.equal(archive.days.length, 90);
  assert.equal(archive.days[0].day, '2026-09-22');
  assert.equal(archive.days[89].day, '2026-12-20');
  assert.equal(archive.days[89].isToday, true);
  assert.equal(archive.days[89].weekday, 0);
  assert.equal(archive.days[0].ms, 0);
  assert.equal(archive.days[69].ms, 90 * MIN);

  const d14 = model.summarizeRange(archive.days.slice(-14));
  assert.equal(d14.days, 14);
  assert.equal(d14.totalMs, 174 * MIN);
  assert.equal(d14.activeDays, 5);
  assert.equal(d14.peak.day, '2026-12-18');
  assert.equal(d14.avgMs, (174 * MIN) / 14);
  assert.equal(d14.avgActiveMs, (174 * MIN) / 5);

  const d30 = model.summarizeRange(archive.days.slice(-30));
  assert.equal(d30.totalMs, 264 * MIN);
  assert.equal(d30.activeDays, 6);
  assert.equal(d30.peak.day, '2026-11-30');

  const d90 = model.summarizeRange(archive.days);
  assert.equal(d90.totalMs, 384 * MIN);
  assert.equal(d90.activeDays, 7);
  assert.equal(d90.peak.day, '2026-11-01');
  assert.deepEqual(model.summarizeRange([]), { days: 0, totalMs: 0, activeDays: 0, avgMs: 0, avgActiveMs: 0, peak: null });
});

test('总览：累计、平均、连续天数与年度切片全部来自真实字段', () => {
  const stats = fixture();
  const snapshot = JSON.stringify(stats);
  const archive = model.buildArchiveStats(stats, { now: NOW });
  assert.equal(JSON.stringify(stats), snapshot, '纯函数不得修改入参');
  assert.equal(archive.isEmpty, false);
  assert.equal(archive.totalMs, 384 * MIN);
  assert.equal(archive.plays, 37);
  assert.equal(archive.trackCount, 5);
  assert.equal(archive.artistCount, 2);
  assert.equal(archive.activeDays, 7);
  assert.equal(archive.firstDay, '2026-11-01');
  assert.equal(archive.lastActiveDay, '2026-12-20');
  assert.equal(archive.avgMsPerPlay, (384 * MIN) / 37);
  assert.equal(archive.avgActiveDayMs, (384 * MIN) / 7);
  assert.equal(archive.todayMs, 45 * MIN);
  assert.equal(archive.recent7Ms, 150 * MIN);
  assert.equal(archive.recent30Ms, 264 * MIN);
  assert.equal(archive.bestDay.day, '2026-11-01');
  assert.equal(archive.bestDay.ms, 120 * MIN);
  assert.deepEqual(archive.streak, { current: 3, longest: 3 });
  assert.equal(archive.trend.direction, 'up');
  assert.equal(archive.trend.deltaMs, 126 * MIN);
  assert.equal(archive.trend.pct, 525);
  assert.deepEqual(
    { year: archive.year.year, ms: archive.year.ms, activeDays: archive.year.activeDays, firstDay: archive.year.firstDay, lastDay: archive.year.lastDay },
    { year: 2026, ms: 384 * MIN, activeDays: 7, firstDay: '2026-11-01', lastDay: '2026-12-20' },
  );
  assert.equal(archive.year.peak.day, '2026-11-01');
});

test('连续天数：今天未听延续到昨天，断档归零；最长记录按日期连续性计算', () => {
  const stats = fixture();
  const nextDay = new Date(2026, 11, 21, 8, 0, 0);
  const nextArchive = model.buildArchiveStats(stats, { now: nextDay });
  // 12-21 当天没听，但 12-18/19/20 连续 3 天 -> 当前连续仍为 3。
  assert.deepEqual(nextArchive.streak, { current: 3, longest: 3 });

  const afterGap = model.buildArchiveStats(stats, { now: new Date(2026, 11, 23, 8, 0, 0) });
  assert.deepEqual(afterGap.streak, { current: 0, longest: 3 });

  const quietWeek = model.buildArchiveStats(stats, { now: new Date(2026, 11, 28, 8, 0, 0) });
  assert.equal(quietWeek.recent7Ms, 0);
  assert.equal(quietWeek.trend.previous7Ms, 150 * MIN);
  assert.equal(quietWeek.trend.direction, 'down');
  assert.equal(quietWeek.trend.pct, -100);

  const longer = fixture();
  longer.days['2026-12-21'] = 10 * MIN;
  longer.days['2026-12-22'] = 10 * MIN;
  const longArchive = model.buildArchiveStats(longer, { now: new Date(2026, 11, 22, 8, 0, 0) });
  assert.deepEqual(longArchive.streak, { current: 5, longest: 5 });
});

test('趋势：上周空白且本周有播放算新起点，两周皆空算持平', () => {
  const fresh = fixture();
  fresh.days = { '2026-12-20': 20 * MIN, '2026-12-19': 10 * MIN };
  const archive = model.buildArchiveStats(fresh, { now: NOW });
  assert.equal(archive.recent7Ms, 30 * MIN);
  assert.equal(archive.trend.previous7Ms, 0);
  assert.equal(archive.trend.pct, null);
  assert.equal(archive.trend.direction, 'new');

  const empty = fixture();
  empty.days = {};
  const emptyArchive = model.buildArchiveStats(empty, { now: NOW });
  assert.equal(emptyArchive.trend.direction, 'flat');
  assert.equal(emptyArchive.trend.pct, null);
  assert.equal(emptyArchive.streak.current, 0);
  assert.equal(emptyArchive.streak.longest, 0);
  assert.equal(emptyArchive.bestDay, null);
  assert.equal(emptyArchive.activeDays, 0);
  assert.equal(emptyArchive.year.firstDay, '');
});

test('星期分布：周一到周日顺序、周末/工作日拆分、峰值与占比', () => {
  const analysis = model.buildWeekdayAnalysis(fixture());
  assert.deepEqual(analysis.slots.map((slot) => slot.label), ['周一', '周二', '周三', '周四', '周五', '周六', '周日']);
  assert.deepEqual(analysis.slots.map((slot) => slot.ms), [90 * MIN, 0, 15 * MIN, 0, 60 * MIN, 30 * MIN, 189 * MIN]);
  assert.equal(analysis.totalMs, 384 * MIN);
  assert.equal(analysis.weekdayMs, 165 * MIN);
  assert.equal(analysis.weekendMs, 219 * MIN);
  assert.equal(analysis.peak.label, '周日');
  const shareSum = analysis.slots.reduce((sum, slot) => sum + slot.share, 0);
  assert.ok(Math.abs(shareSum - 1) < 1e-9);
  assert.equal(analysis.slots[0].share, 90 / 384);
  assert.equal(model.buildWeekdayAnalysis({ days: {} }).peak, null);
});

test('时段分析：24 小时占比、峰值时段与节律标签；缺失/异常数据不伪造', () => {
  const hours = fixture().hours;
  const analysis = model.buildHourAnalysis(hours);
  assert.equal(analysis.available, true);
  assert.equal(analysis.slots.length, 24);
  assert.equal(analysis.totalMs, 345 * MIN);
  assert.equal(analysis.peak.hour, 21);
  assert.equal(analysis.peak.share, 180 / 345);
  assert.equal(analysis.periodLabel, '晚间时段（18–22 时）');
  assert.deepEqual(analysis.top.map((slot) => slot.hour), [21, 9, 23]);
  assert.equal(analysis.slots[21].rangeLabel, '21:00 – 22:00');
  assert.equal(analysis.slots[23].rangeLabel, '23:00 – 24:00');
  assert.equal(analysis.slots[0].label, '00 时');

  for (const missing of [undefined, null, [], new Array(23).fill(1), new Array(25).fill(1), new Array(24).fill(0), new Array(24).fill(-5)]) {
    const empty = model.buildHourAnalysis(missing);
    assert.equal(empty.available, false);
    assert.equal(empty.totalMs, 0);
    assert.equal(empty.peak, null);
    assert.equal(empty.top.length, 0);
    assert.equal(empty.slots.length, 24);
    assert.ok(empty.slots.every((slot) => slot.ms === 0 && slot.share === 0));
    assert.equal(empty.periodLabel, '时段分布');
  }

  const late = new Array(24).fill(0);
  late[23] = 10 * MIN;
  late[2] = Number.NaN;
  assert.equal(model.buildHourAnalysis(late).periodLabel, '夜间时段（22–05 时）');
  const boundaryChecks = [
    [0, '夜间时段（22–05 时）'], [4, '夜间时段（22–05 时）'],
    [5, '清晨时段（05–09 时）'], [8, '清晨时段（05–09 时）'],
    [9, '上午时段（09–12 时）'], [11, '上午时段（09–12 时）'],
    [12, '下午时段（12–18 时）'], [17, '下午时段（12–18 时）'],
    [18, '晚间时段（18–22 时）'], [21, '晚间时段（18–22 时）'],
    [22, '夜间时段（22–05 时）'],
  ];
  for (const [hour, label] of boundaryChecks) {
    const values = new Array(24).fill(0);
    values[hour] = 1;
    assert.equal(model.buildHourAnalysis(values).periodLabel, label, `hour ${hour}`);
  }
});

test('来源构成：只统计已记录时长的曲目，按平台归并，占比合计为 1', () => {
  const archive = model.buildArchiveStats(fixture(), { now: NOW });
  assert.deepEqual(archive.sources.map((source) => source.source), ['netease', 'qq', 'local']);
  assert.deepEqual(archive.sources.map((source) => source.ms), [264 * MIN, 90 * MIN, 30 * MIN]);
  assert.equal(archive.sources[0].trackCount, 3);
  assert.equal(archive.sources[0].plays, 21);
  assert.ok(Math.abs(archive.sources[0].share - 264 / 384) < 1e-9);
  assert.ok(Math.abs(archive.sources.reduce((sum, source) => sum + source.share, 0) - 1) < 1e-9);
  assert.ok(!archive.sources.some((source) => source.source === 'kugou'), '仅开播未计时的曲目不计入时长来源');
});

test('Top 歌曲：按时长/按次数两套排序，次数榜保留刚开播曲目，时长榜过滤零时长', () => {
  const archive = model.buildArchiveStats(fixture(), { now: NOW });
  assert.deepEqual(archive.topTracksByTime.map((row) => row.key), ['netease:1', 'qq:2', 'netease:3', 'local:4', 'netease:6']);
  assert.deepEqual(archive.topTracksByTime.map((row) => row.rank), [1, 2, 3, 4, 5]);
  assert.equal(archive.topTracksByTime[0].share, 180 / 384);
  assert.deepEqual(archive.topTracksByPlays.map((row) => row.key), ['qq:2', 'netease:3', 'netease:1', 'netease:6', 'kugou:5', 'local:4']);
  assert.equal(archive.topTracksByPlays[4].ms, 0, '同次数时已计时长更长的曲目在前');
  assert.equal(archive.topTracksByPlays[4].plays, 3);

  const limited = model.buildArchiveStats(fixture(), { now: NOW, trackLimit: 3, artistLimit: 1 });
  assert.equal(limited.topTracksByTime.length, 3);
  assert.equal(limited.topTracksByPlays.length, 3);
  assert.equal(limited.topArtists.length, 1);
});

test('Top 歌手：按原始歌手串归并去空白、子曲排序、代表曲目与占比', () => {
  const archive = model.buildArchiveStats(fixture(), { now: NOW });
  assert.equal(archive.topArtists.length, 2);
  const [jay, gem] = archive.topArtists;
  assert.equal(jay.name, '周杰伦');
  assert.equal(jay.rank, 1);
  assert.equal(jay.ms, 294 * MIN);
  assert.equal(jay.plays, 23);
  assert.equal(jay.trackCount, 3);
  assert.equal(jay.topTrack.key, 'netease:1');
  assert.equal(jay.source, 'netease');
  assert.equal(jay.share, 294 / 384);
  assert.equal(gem.name, '邓紫棋');
  assert.equal(gem.rank, 2);
  assert.equal(gem.topTrack.key, 'netease:3');
  assert.ok(!archive.topArtists.some((artist) => artist.name === ''));
});

test('空档案：零值结构稳定，不是伪造的模型数据', () => {
  const archive = model.buildArchiveStats(
    { totalMs: 0, plays: 0, updatedAt: 0, days: {}, tracks: {} },
    { now: NOW },
  );
  assert.equal(archive.isEmpty, true);
  assert.equal(model.buildHourAnalysis(undefined).available, false);
  assert.equal(archive.days.length, 90);
  assert.ok(archive.days.every((day) => day.ms === 0));
  assert.equal(archive.weekday.slots.length, 7);
  assert.equal(archive.topTracksByTime.length, 0);
  assert.equal(archive.topTracksByPlays.length, 0);
  assert.equal(archive.topArtists.length, 0);
  assert.equal(archive.sources.length, 0);
  assert.equal(archive.year.ms, 0);
  assert.equal(archive.year.peak, null);
});

test('日期解析与格式化：严格校验、容错、时长/占比格式', () => {
  assert.deepEqual(model.parseDayKey('2026-12-20'), { year: 2026, month: 12, day: 20, weekday: 0 });
  assert.equal(model.parseDayKey('2026-02-30'), null);
  assert.equal(model.parseDayKey('2026-13-01'), null);
  assert.equal(model.parseDayKey('2026-1-1'), null);
  assert.equal(model.parseDayKey('not-a-day'), null);
  assert.equal(model.formatMonthDay('2026-12-20'), '12 月 20 日');
  assert.equal(model.formatMonthDayWeekday('2026-12-20'), '12 月 20 日 · 周日');
  assert.equal(model.formatDotDate('2026-12-20'), '12.20');
  assert.equal(model.formatSlashDate('2026-12-20'), '12/20');
  assert.equal(model.formatDotDate('oops'), 'oops');

  assert.deepEqual(model.formatHeroTime(2 * 3600_000 + 3 * MIN), { value: '2', unit: '小时', rest: '3', restUnit: '分钟' });
  assert.deepEqual(model.formatHeroTime(90_000), { value: '1', unit: '分钟', rest: '30', restUnit: '秒' });
  assert.deepEqual(model.formatHeroTime(5_000), { value: '5', unit: '秒', rest: '', restUnit: '' });
  assert.deepEqual(model.formatHeroTime(500), { value: '<1', unit: '秒', rest: '', restUnit: '' });
  assert.deepEqual(model.formatHeroTime(0), { value: '0', unit: '秒', rest: '', restUnit: '' });
  assert.equal(model.formatHeroTime(1234 * 3600_000 + 5 * MIN).value, '1,234');
  assert.equal(model.formatHeroTime(59 * MIN + 59_000).rest, '59');

  assert.equal(model.formatStatDuration(0), '0 分钟');
  assert.equal(model.formatStatDuration(500), '不到 1 秒');
  assert.equal(model.formatStatDuration(59_400), '59 秒');
  assert.equal(model.formatStatDuration(90_000), '1 分钟');
  assert.equal(model.formatStatDuration(3600_000), '1 小时');
  assert.equal(model.formatStatDuration(5_400_000), '1 小时 30 分钟');
  assert.equal(model.formatStatDuration(59 * MIN + 59_000), '59 分钟');
  assert.equal(model.formatStatCompact(0), '0 分');
  assert.equal(model.formatStatCompact(400), '1 秒');
  assert.equal(model.formatStatCompact(59_600), '1 分钟');
  assert.equal(model.formatStatCompact(59 * MIN + 30_000), '1 小时');
  assert.equal(model.formatStatCompact(2 * 3600_000 + 14 * MIN), '2 小时 14 分');
  assert.equal(model.formatStatCompact(90 * MIN), '1 小时 30 分');
  assert.equal(model.formatStatPercent(0), '0%');
  assert.equal(model.formatStatPercent(0.0004), '<0.1%');
  assert.equal(model.formatStatPercent(0.765625, 0), '77%');
  assert.equal(model.formatStatPercent(0.765625, 1), '76.6%');
  assert.equal(model.formatStatPercent(Number.NaN), '0%');
});
