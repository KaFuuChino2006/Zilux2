// Run with: node --test web/tests/recommendPlaylists.test.cjs
// 推荐歌单聚合：四平台各自请求、汽水字段适配、单平台失败隔离。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

const ROOT = path.resolve(__dirname, '..');

function loadRecommend(deps) {
  const file = path.join(ROOT, 'src', 'ui', 'recommend.ts');
  const exports = {};
  const sandbox = {
    exports,
    console: deps.console ?? console,
    require: (id) => deps.modules[id] ?? {},
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(
    ts.transpileModule(fs.readFileSync(file, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText,
    sandbox,
    { filename: file },
  );
  return exports;
}

const playlist = (source, id, extra = {}) => ({
  source,
  id,
  title: `${source}-${id}`,
  cover: `https://img.example/${source}/${id}.jpg`,
  count: 1000,
  creator: '整理人',
  ...extra,
});

test('四平台一次并发读取：QQ/网易云/酷狗走热歌单，汽水走推荐歌单', async () => {
  const hotCalls = [];
  const recommendCalls = [];
  let pending = 0;
  let peak = 0;
  const wait = async (fn) => {
    pending += 1;
    peak = Math.max(peak, pending);
    await new Promise((resolve) => setImmediate(resolve));
    pending -= 1;
    return fn();
  };
  const recommend = loadRecommend({
    modules: {
      '../online/client': {
        fetchHotPlaylists: (source, limit) => wait(() => {
          hotCalls.push([source, limit]);
          return Array.from({ length: limit }, (_, index) => playlist(source, String(index + 1)));
        }),
      },
      '../online/discover': {
        fetchRecommendedPlaylists: (source, offset, limit) => wait(() => {
          recommendCalls.push([source, offset, limit]);
          return { source, cat: '每日推荐', playlists: [playlist('soda', 's1')], hasMore: false };
        }),
      },
    },
  });
  const sections = await recommend.fetchRecommendSections();
  assert.deepEqual(Array.from(sections, (item) => item.source), ['qq', 'netease', 'kugou', 'soda']);
  assert.deepEqual(hotCalls, [['qq', 40], ['netease', 40], ['kugou', 40]]);
  assert.deepEqual(recommendCalls, [['soda', 0, 30]], '汽水请求 offset 0、limit 30');
  assert.ok(peak >= 2, '四个平台应并发读取，而不是串行等待');
  for (const section of sections) {
    assert.equal(section.failed, false);
    assert.equal(section.items.length, section.source === 'soda' ? 1 : 40);
    assert.equal(section.items[0].source, section.source);
    assert.equal(section.items.every((item) => item.source === section.source), true);
  }
});

test('汽水卡片适配为 LibraryPlaylist：source=soda、保留字段、空值省略', async () => {
  const hot = async (source, limit) => Array.from({ length: limit }, (_, i) => playlist(source, `h${i}`));
  const recommend = loadRecommend({
    modules: {
      '../online/client': { fetchHotPlaylists: hot },
      '../online/discover': {
        fetchRecommendedPlaylists: async () => ({
          source: 'soda',
          cat: '每日推荐',
          hasMore: false,
          playlists: [
            playlist('soda', 'full', { title: '完整卡片' }),
            { source: 'soda', id: 'bare', title: '裸卡片', cover: '', count: 0, creator: '' },
            { source: 'soda', id: 'bad-count', title: '缺数量', count: Number.NaN },
          ],
        }),
      },
    },
  });
  const soda = (await recommend.fetchRecommendSections()).find((item) => item.source === 'soda');
  assert.equal(soda.label, '汽水音乐');
  assert.equal(soda.failed, false);
  assert.equal(soda.items.length, 3);
  assert.equal(soda.items[0].source, 'soda');
  assert.equal(soda.items[0].title, '完整卡片');
  assert.equal(soda.items[0].cover, 'https://img.example/soda/full.jpg');
  assert.equal(soda.items[0].creator, '整理人');
  assert.equal(soda.items[1].cover, undefined);
  assert.equal(soda.items[1].creator, undefined);
  assert.equal(soda.items[1].count, 0);
  assert.equal(soda.items[2].count, 0);
  assert.equal(soda.items[2].creator, undefined);
});

test('某平台失败只清空并标记该分区，其余平台仍返回内容，函数不 reject', async () => {
  const warnings = [];
  const recommend = loadRecommend({
    console: { warn: (...args) => warnings.push(args.join(' ')) },
    modules: {
      '../online/client': {
        fetchHotPlaylists: async (source, limit) => {
          if (source === 'kugou') throw new Error('need login');
          return [playlist(source, `${source}-1`)];
        },
      },
      '../online/discover': {
        fetchRecommendedPlaylists: async () => ({ playlists: [playlist('soda', 's1')], hasMore: false }),
      },
    },
  });
  const sections = await recommend.fetchRecommendSections();
  const bySource = Object.fromEntries(sections.map((item) => [item.source, item]));
  assert.equal(bySource.kugou.failed, true);
  assert.equal(bySource.kugou.items.length, 0);
  assert.equal(bySource.qq.failed, false);
  assert.equal(bySource.qq.items.length, 1);
  assert.equal(bySource.netease.items.length, 1);
  assert.equal(bySource.soda.items.length, 1);
  assert.equal(warnings.some((line) => line.includes('kugou')), true);
});

test('热歌单与推荐歌单超出上限时按分区 limit 截断', async () => {
  const recommend = loadRecommend({
    modules: {
      '../online/client': {
        fetchHotPlaylists: async (source) => Array.from({ length: 60 }, (_, i) => playlist(source, String(i))),
      },
      '../online/discover': {
        fetchRecommendedPlaylists: async () => ({
          playlists: Array.from({ length: 45 }, (_, i) => playlist('soda', String(i))),
          hasMore: false,
        }),
      },
    },
  });
  const sections = await recommend.fetchRecommendSections();
  assert.deepEqual(Array.from(sections, (item) => item.items.length), [40, 40, 40, 30]);
  assert.equal(recommend.RECOMMEND_PREVIEW_COUNT, 12);
});
