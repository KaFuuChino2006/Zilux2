// 收听统计采样：验证 24 小时时段从本版本起累计、落盘，并兼容没有 hours 的旧档案。
// 运行：node --test web/tests/listeningStats.test.cjs
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const modUrl = pathToFileURL(path.resolve(__dirname, '../src/ui/listeningStats.ts')).href;
const store = new Map();
Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  value: {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => { store.set(key, String(value)); },
    removeItem: (key) => { store.delete(key); },
  },
});

const track = {
  id: '4242',
  key: 'netease:4242',
  source: 'netease',
  title: '采样测试曲',
  artist: '测试歌手',
  cover: '',
  ms: 0,
  plays: 0,
  lastAt: 0,
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const sum = (values) => values.reduce((total, value) => total + value, 0);

test('recordListenTime 累计 24 小时时段并最终落盘，reset 不复活旧统计', async () => {
  const mod = await import(modUrl);
  mod.resetListeningStats();
  mod.recordListenStart(track);
  mod.recordListenTime(track, 61_500);
  const hourAfterFirst = new Date().getHours();
  mod.recordListenTime(track, 3_500);
  const hourFinal = new Date().getHours();
  const snap = mod.readListeningStats();
  assert.equal(snap.plays, 1);
  assert.equal(snap.totalMs, 65_000);
  assert.equal(snap.hours.length, 24);
  assert.equal(sum(snap.hours), 65_000);
  // 不假设测试期间不会跨整点：总桶恒等于总时长，最后一次增量必落在当时的整点桶。
  assert.equal(snap.hours[hourAfterFirst] >= 61_500, true);
  assert.equal(snap.hours[hourFinal] >= 3_500, true);

  await sleep(1_950);
  const persisted = JSON.parse(store.get(mod.LISTENING_STATS_KEY));
  assert.equal(persisted.totalMs, 65_000);
  assert.equal(persisted.hours.length, 24);
  assert.equal(sum(persisted.hours), 65_000);

  mod.resetListeningStats();
  assert.equal(store.has(mod.LISTENING_STATS_KEY), false);
  assert.equal(mod.readListeningStats().hours, undefined);
});

test('旧 localStorage 没有 hours：照常读取，不补造，下一次实际播放才创建采样桶', async () => {
  store.delete('zilux2.listeningStats');
  const legacy = {
    totalMs: 240_000,
    plays: 4,
    updatedAt: 1_700_000_000_000,
    days: { '2026-12-19': 240_000 },
    tracks: {
      'netease:4242': { ...track, ms: 240_000, plays: 4, lastAt: 1_700_000_000_000 },
    },
  };
  store.set('zilux2.listeningStats', JSON.stringify(legacy));
  // 带查询串导入得到独立的新模块实例，确保它从 localStorage 重新读取旧档案。
  const mod = await import(`${modUrl}?legacy=1`);
  const before = mod.readListeningStats();
  assert.equal(before.totalMs, 240_000);
  assert.equal(before.plays, 4);
  assert.equal(before.hours, undefined);

  const hour = new Date().getHours();
  mod.recordListenTime(track, 2_000);
  const after = mod.readListeningStats();
  assert.equal(after.totalMs, 242_000);
  assert.equal(after.tracks['netease:4242'].ms, 242_000);
  assert.equal(after.hours.length, 24);
  assert.equal(after.hours[hour], 2_000);
  assert.equal(sum(after.hours), 2_000);

  await sleep(1_950);
  const persisted = JSON.parse(store.get('zilux2.listeningStats'));
  assert.equal(persisted.totalMs, 242_000);
  assert.equal(sum(persisted.hours), 2_000);
  mod.resetListeningStats();
  assert.equal(store.has('zilux2.listeningStats'), false);
});
