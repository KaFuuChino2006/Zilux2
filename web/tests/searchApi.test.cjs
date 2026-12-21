// Run with: node --test web/tests/searchApi.test.cjs
// 搜索升级 · API 层单测（web/src/search/searchApi.ts）：
// 通过转译 + 注入依赖 mock 验证并发、单源失败宽容、分页、字段适配与详情降级。
// 不发起任何真实网络请求。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

const SRC_DIR = path.resolve(__dirname, '../src');
const API_FILE = path.join(SRC_DIR, 'search/searchApi.ts');
const MODEL_FILE = path.join(SRC_DIR, 'search/searchModel.ts');
const ARTIST_LINKS_FILE = path.join(SRC_DIR, 'ui/artistLinks.ts');

let cachedArtistLinks = null;
function loadArtistLinks() {
  if (cachedArtistLinks) return cachedArtistLinks;
  const source = fs.readFileSync(ARTIST_LINKS_FILE, 'utf8');
  const js = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const module = { exports: {} };
  new Function('exports', 'module', 'require', js)(module.exports, module, (id) => {
    throw new Error(`artistLinks 不应有运行时依赖: ${id}`);
  });
  cachedArtistLinks = module.exports;
  return cachedArtistLinks;
}

function loadApi(overrides = {}) {
  const modelSource = fs.readFileSync(MODEL_FILE, 'utf8');
  const modelJs = ts.transpileModule(modelSource, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const modelModule = { exports: {} };
  new Function('exports', 'module', 'require', modelJs)(modelModule.exports, modelModule, (id) => {
    if (id === '../ui/artistLinks') return loadArtistLinks();
    throw new Error(`searchModel 不应有运行时依赖: ${id}`);
  });
  const model = modelModule.exports;

  const calls = {
    searchOnline: [],
    discoverArtist: [],
    discoverPlaylists: [],
    recommendedPlaylists: [],
    libraryPlaylist: [],
    discoverCover: [],
  };
  let inFlight = 0;
  let maxInFlight = 0;
  const trackConcurrency = (promise) => {
    inFlight += 1;
    maxInFlight = Math.max(maxInFlight, inFlight);
    return Promise.resolve(promise).finally(() => {
      inFlight -= 1;
    });
  };
  const delay = (ms, value) => new Promise((resolve) => setTimeout(() => resolve(value), ms));
  const rejectAfter = (ms, error) => new Promise((_, reject) => setTimeout(() => reject(error), ms));

  class MockOnlineError extends Error {}
  const onlineClient = {
    OnlineError: overrides.OnlineError || MockOnlineError,
    isMockOnline: overrides.isMockOnline || (() => false),
    searchOnline: (source, query, limit) => {
      calls.searchOnline.push({ source, query, limit });
      if (overrides.searchOnline) return trackConcurrency(overrides.searchOnline(source, query, limit));
      return Promise.resolve({ tracks: [] });
    },
  };
  const sourceState = { ids: overrides.sourceIds || ['local', 'netease', 'qq', 'kugou'] };
  const onlineSources = {
    sourceIds: () => {
      return sourceState.ids;
    },
    sourceMeta: (source) => {
      const labels = { netease: '网易云音乐', qq: 'QQ 音乐', kugou: '酷狗音乐', soda: '汽水音乐' };
      return { id: source, label: labels[source] || '' };
    },
  };
  const discover = {
    DiscoverSource: undefined,
    discoverCover: (value) => {
      calls.discoverCover.push(value);
      if (overrides.discoverCover) return overrides.discoverCover(value);
      return value ? `cover:${value}` : '';
    },
    fetchArtist: (source, id, limit) => {
      calls.discoverArtist.push({ source, id, limit });
      return overrides.fetchDiscoverArtist ? overrides.fetchDiscoverArtist(source, id, limit) : Promise.resolve({});
    },
    fetchPlaylists: (source, category, order, offset, limit) => {
      calls.discoverPlaylists.push({ source, category, order, offset, limit });
      return trackConcurrency(
        overrides.fetchDiscoverPlaylists
          ? overrides.fetchDiscoverPlaylists(source, category, order, offset, limit)
          : Promise.resolve({ playlists: [] }),
      );
    },
    fetchRecommendedPlaylists: (source, offset, limit) => {
      calls.recommendedPlaylists.push({ source, offset, limit });
      return trackConcurrency(
        overrides.fetchRecommendedPlaylists
          ? overrides.fetchRecommendedPlaylists(source, offset, limit)
          : Promise.resolve({ playlists: [] }),
      );
    },
  };
  const library = {
    fetchPlaylist: (source, id, offset, limit) => {
      calls.libraryPlaylist.push({ source, id, offset, limit });
      return overrides.fetchLibraryPlaylist
        ? overrides.fetchLibraryPlaylist(source, id, offset, limit)
        : Promise.reject(new Error('unexpected fetchPlaylist call'));
    },
  };
  const modules = {
    '../online/client': onlineClient,
    '../online/sources': onlineSources,
    '../online/discover': discover,
    '../core/library': library,
    './searchModel': model,
  };
  const apiSource = fs.readFileSync(API_FILE, 'utf8');
  const apiJs = ts.transpileModule(apiSource, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText;
  const apiModule = { exports: {} };
  const unexpected = [];
  new Function('exports', 'module', 'require', apiJs)(apiModule.exports, apiModule, (id) => {
    if (Object.prototype.hasOwnProperty.call(modules, id)) return modules[id];
    unexpected.push(id);
    throw new Error(`searchApi 单测缺少 mock: ${id}`);
  });
  return {
    api: apiModule.exports,
    model,
    calls,
    sourceState,
    unexpected,
    concurrency: () => ({ inFlight, maxInFlight }),
    delay,
    rejectAfter,
    onlineClient,
  };
}

const json = (value) => JSON.parse(JSON.stringify(value));

test('searchableSources / sourceLabelFor / 重导出：排除 local，空列表回退，来源名可展示', () => {
  const h = loadApi();
  assert.deepEqual(h.api.searchableSources(), ['netease', 'qq', 'kugou']);
  h.sourceState.ids = ['local'];
  assert.deepEqual(h.api.searchableSources(), ['netease', 'qq'], '宿主未登记远程来源时回退到网易云/QQ');
  h.sourceState.ids = [];
  assert.deepEqual(h.api.searchableSources(), ['netease', 'qq']);

  assert.equal(h.api.sourceLabelFor('netease'), '网易云音乐');
  assert.equal(h.api.sourceLabelFor('qq'), 'QQ 音乐');
  assert.equal(h.api.sourceLabelFor('unknown-source'), 'unknown-source');
  assert.equal(h.api.sourceLabelFor(''), '音乐来源');
  assert.equal(h.api.isMockOnline, h.onlineClient.isMockOnline);
  assert.equal(h.api.OnlineError, h.onlineClient.OnlineError);
  assert.deepEqual(h.unexpected, []);
});

test('searchSongs：并行请求、单源失败宽容、字段归一、交错去重与 offset/limit 分页', async () => {
  const h = loadApi({
    searchOnline: (source, query, limit) => {
      if (source === 'netease') {
        return h.delay(15, {
          tracks: [
            { id: 'n1', title: '千里之外', artist: '周杰伦 / 费玉清', artistId: 101, album: '依然范特西', durationMs: 250000, source: 'netease', playable: true },
            { id: 'n2', title: '青花瓷', artist: '周杰伦', artistId: 101, source: 'netease' },
            { id: 'n1', title: '重复记录', artist: '周杰伦', source: 'netease' },
            { id: 'n3', title: '兰亭序', artist: '周杰伦', source: 'netease' },
          ],
        });
      }
      if (source === 'qq') {
        return h.delay(5, {
          tracks: [
            { id: 'q1', title: '夜曲', singer: [{ name: '周杰伦', mid: 'qq-jay' }], artistId: 'qq-jay', source: 'qq' },
            { id: 'q2', title: '稻香', artist: '周杰伦', source: 'qq' },
          ],
        });
      }
      if (source === 'kugou') return h.rejectAfter(8, new Error('酷狗超时'));
      return Promise.resolve({ tracks: [] });
    },
  });

  const page1 = await h.api.searchSongs('  周杰伦  ', { limit: 3 });
  assert.equal(h.concurrency().maxInFlight, 3, '三个来源应同时进行请求');
  assert.deepEqual(h.calls.searchOnline.slice(0, 3).map((item) => [item.source, item.query, item.limit]), [
    ['netease', '周杰伦', 3],
    ['qq', '周杰伦', 3],
    ['kugou', '周杰伦', 3],
  ]);
  assert.deepEqual(json(page1.items.map((item) => `${item.source}:${item.id}`)), ['netease:n1', 'qq:q1', 'netease:n2']);
  assert.equal(page1.total, 5, '去重后总数 3 + 2');
  assert.equal(page1.hasMore, true);
  assert.deepEqual(json(page1.succeeded), ['netease', 'qq']);
  assert.deepEqual(json(page1.failures), [{ source: 'kugou', message: '酷狗超时' }]);

  const first = page1.items[0];
  assert.equal(first.title, '千里之外');
  assert.equal(first.artist, '周杰伦 / 费玉清');
  assert.equal(first.playable, true);
  assert.equal(first.durationMs, 250000);
  assert.deepEqual(json(first.artists), [
    { name: '周杰伦', id: '101', source: 'netease' },
    { name: '费玉清', source: 'netease' },
  ], '宿主只回传首个歌手 id 时补齐到首位，其余歌手仍保留独立名字');
  assert.deepEqual(json(page1.items[1].artists), [{ name: '周杰伦', id: 'qq-jay', source: 'qq' }]);
  assert.equal(page1.items[1].artist, '周杰伦', '原始 artist 字段保留给现有播放/队列逻辑');

  const page2 = await h.api.searchSongs('周杰伦', { limit: 3, offset: 3 });
  assert.deepEqual(json(page2.items.map((item) => `${item.source}:${item.id}`)), ['qq:q2', 'netease:n3']);
  assert.equal(page2.total, 5);
  assert.equal(page2.hasMore, false);
  assert.equal(h.calls.searchOnline[3].limit, 6, '下一页按 offset+limit 拉取足够的单源候选');
  assert.deepEqual(json(page2.succeeded), ['netease', 'qq']);
  assert.equal(page2.failures[0].source, 'kugou');
  assert.deepEqual(h.unexpected, []);
});

test('searchSongs：空关键词不发请求、全源失败返回空列表并逐源记录、支持限定 sources', async () => {
  const h = loadApi({
    searchOnline: (source) => {
      if (source === 'netease') return Promise.reject(new Error('网易云 502'));
      if (source === 'qq') return h.rejectAfter(1, 'QQ 限流');
      return h.delay(1, { tracks: [{ id: 'k1', title: '晴天', artist: '周杰伦' }] });
    },
  });
  const empty = await h.api.searchSongs('   ');
  assert.deepEqual(json(empty), { items: [], hasMore: false, total: 0, failures: [], succeeded: [] });
  assert.equal(h.calls.searchOnline.length, 0, '空白查询不应打上游');

  const allFail = await h.api.searchSongs('周杰伦', { sources: ['netease', 'qq', 'netease'] });
  assert.deepEqual(json(allFail), {
    items: [],
    hasMore: false,
    total: 0,
    failures: [
      { source: 'netease', message: '网易云 502' },
      { source: 'qq', message: 'QQ 限流' },
    ],
    succeeded: [],
  });
  assert.deepEqual(h.calls.searchOnline.map((item) => item.source), ['netease', 'qq'], '重复 sources 去重，且不额外请求未选来源');

  const single = await h.api.searchSongs('晴天', { sources: ['kugou'] });
  assert.deepEqual(json(single.items.map((item) => item.id)), ['k1']);
  assert.equal(single.items[0].source, 'kugou', '缺 source 的曲目按请求来源补齐');
  assert.deepEqual(json(single.succeeded), ['kugou']);
  assert.deepEqual(json(single.failures), []);

  const noSources = await h.api.searchSongs('晴天', { sources: [] });
  assert.equal(noSources.total, 1, '空 sources 表示使用全部可搜索来源，kugou 的晴天仍会返回');
  assert.deepEqual(h.calls.searchOnline.map((item) => item.source), ['netease', 'qq', 'kugou', 'netease', 'qq', 'kugou']);
  assert.deepEqual(h.calls.searchOnline.slice(3).map((item) => item.source), ['netease', 'qq', 'kugou'], '空 sources 回退到全部可搜索来源');
});

test('collectArtistCandidates：从歌曲抽歌手、按名字聚合、关键词命中优先且保留 id/头像', () => {
  const h = loadApi();
  const tracks = [
    { source: 'netease', id: '1', title: 'a', artist: '周杰伦 / 费玉清', artists: [{ name: '周杰伦', id: '101', avatar: 'http://a/jay.jpg' }, { name: '费玉清', id: '456' }] },
    { source: 'netease', id: '2', title: 'b', artist: '周杰伦', artists: [{ name: '周杰伦', id: '101' }] },
    { source: 'netease', id: '3', title: 'c', artist: '周杰伦', artists: [{ name: '周杰伦' }] },
  ];
  const candidates = h.api.collectArtistCandidates('netease', tracks, '周杰伦');
  assert.equal(candidates[0].name, '周杰伦');
  assert.equal(candidates[0].id, '101');
  assert.equal(candidates[0].avatar, 'http://a/jay.jpg');
  assert.equal(candidates[0].trackCount, 3);
  assert.equal(candidates[0].score, 141, '3 次出现 * 18 + 3 次主唱 * 9 + 名字命中 60');
  assert.equal(candidates[1].name, '费玉清');
  assert.equal(candidates[1].id, '456');
  assert.equal(candidates[1].trackCount, 1);
  assert.ok(candidates[0].score > candidates[1].score);
  assert.deepEqual(h.unexpected, []);
});

test('searchArtists：并行拉歌曲抽取歌手、跨源合并、真实来源 id、分页与单源失败宽容', async () => {
  const h = loadApi({
    searchOnline: (source, query, limit) => {
      if (source === 'netease') {
        return h.delay(10, {
          tracks: [
            { id: 'n1', title: '千里之外', artist: '周杰伦', artistId: 101 },
            { id: 'n2', title: '青花瓷', artist: [{ name: '周杰伦', id: 101 }, { name: '方文山', id: 109 }] },
            { id: 'n3', title: '屋顶', artist: '周杰伦 / 温岚', artistId: 101 },
            { id: 'n4', title: '夜的第七章', artist: '周杰伦 / 费玉清', artistId: 101 },
          ],
        });
      }
      if (source === 'qq') {
        return h.delay(5, {
          tracks: [
            { id: 'q1', title: '晴天', artist: '周杰伦', artistId: 'qq-jay' },
            { id: 'q2', title: '稻香', artist: '周杰伦', artistId: 'qq-jay' },
          ],
        });
      }
      return h.rejectAfter(2, new Error('酷狗不可用'));
    },
  });

  const page1 = await h.api.searchArtists('  周杰伦 ', { limit: 2 });
  assert.equal(h.concurrency().maxInFlight, 3, '歌手搜索同样并行拉取各源歌曲');
  assert.deepEqual(h.calls.searchOnline.map((item) => [item.source, item.query, item.limit]), [
    ['netease', '周杰伦', 50],
    ['qq', '周杰伦', 50],
    ['kugou', '周杰伦', 50],
  ]);
  assert.equal(page1.total, 4);
  assert.equal(page1.items.length, 2);
  assert.equal(page1.hasMore, true);
  assert.deepEqual(json(page1.items.map((item) => item.name)), ['周杰伦', '方文山']);
  assert.equal(page1.items[0].id, '101');
  assert.equal(page1.items[0].source, 'netease');
  assert.equal(page1.items[0].trackCount, 4);
  assert.deepEqual(json(page1.items[0].sources), ['netease', 'qq'], '同名歌手跨源合并并记录来源');
  assert.equal(page1.items[1].source, 'netease');
  assert.equal(page1.items[1].id, '109', '第二歌手从结构化 artists 列表获得 id');
  assert.deepEqual(json(page1.succeeded), ['netease', 'qq']);
  assert.deepEqual(json(page1.failures), [{ source: 'kugou', message: '酷狗不可用' }]);
  assert.equal('bestRank' in page1.items[0], false);

  const page2 = await h.api.searchArtists('周杰伦', { limit: 2, offset: 2 });
  assert.equal(page2.total, 4);
  assert.equal(page2.items.length, 2);
  assert.equal(page2.hasMore, false);
  assert.deepEqual(json(page2.items.map((item) => item.name)), ['温岚', '费玉清']);
  assert.ok(page2.items.every((item) => !page1.items.some((prev) => prev.name === item.name)), '两页不应重复');

  const before = h.calls.searchOnline.length;
  const empty = await h.api.searchArtists('   ');
  assert.deepEqual(json(empty), { items: [], hasMore: false, total: 0, failures: [], succeeded: [] });
  assert.equal(h.calls.searchOnline.length, before);
  assert.deepEqual(h.unexpected, []);
});

test('searchPlaylists：公开歌单池并行加载、按标题/创建者/标签过滤、封面适配、分页与单源失败', async () => {
  const h = loadApi({
    fetchDiscoverPlaylists: (source) => {
      if (source === 'netease') {
        return h.delay(10, {
          playlists: [
            { id: 1, name: '周杰伦 · 华语精选', coverImgUrl: 'http://n/c1.jpg', creator: { nickname: '晚风' }, trackCount: '30', playCount: 5000, tags: ['华语'] },
            { id: 2, name: '爵士周末', coverImgUrl: 'http://n/c2.jpg', creator: { nickname: 'Miles' }, trackCount: 12, playCount: 90000, tags: ['爵士'] },
            { id: 3, name: '怀旧金曲', coverImgUrl: 'http://n/c3.jpg', creator: { nickname: '老友' }, trackCount: 44, playCount: 100, tags: ['周杰伦', '怀旧'] },
          ],
        });
      }
      return h.rejectAfter(4, new Error('QQ 歌单接口 502'));
    },
    fetchRecommendedPlaylists: () =>
      h.delay(6, {
        playlists: [
          { id: 's1', name: '我的周杰伦歌单', cover: 'http://s/c1.jpg', nickname: '汽水用户', song_cnt: 20, listen_num: 100, tags: ['华语'] },
          { id: 's2', name: '夜跑电台', creator: '周杰伦', song_cnt: 8, listen_num: 300 },
        ],
      }),
  });

  const page1 = await h.api.searchPlaylists('  周杰伦 ', { limit: 2 });
  assert.deepEqual(h.calls.discoverPlaylists, [
    { source: 'netease', category: '全部', order: 'hot', offset: 0, limit: 60 },
    { source: 'qq', category: '全部', order: 'hot', offset: 0, limit: 60 },
  ]);
  assert.deepEqual(h.calls.recommendedPlaylists, [{ source: 'soda', offset: 0, limit: 60 }]);
  assert.equal(h.concurrency().maxInFlight, 3, '三个公开歌单池应并行加载');
  assert.equal(page1.total, 4);
  assert.equal(page1.items.length, 2);
  assert.equal(page1.hasMore, true);
  assert.deepEqual(json(page1.succeeded), ['netease', 'soda']);
  assert.deepEqual(json(page1.failures), [{ source: 'qq', message: 'QQ 歌单接口 502' }]);
  assert.ok(page1.items.every((item) => item.title !== '爵士周末'), '未命中关键词的高热歌单不应混入');
  const first = page1.items[0];
  assert.equal(first.key, 'netease:1');
  assert.equal(first.title, '周杰伦 · 华语精选');
  assert.equal(first.cover, 'cover:http://n/c1.jpg', '封面经 discoverCover 适配');
  assert.equal(first.creator, '晚风');
  assert.equal(first.trackCount, 30);
  assert.equal(first.playCount, 5000);
  assert.deepEqual(json(first.tags), ['华语']);

  const page2 = await h.api.searchPlaylists('周杰伦', { limit: 2, offset: 2 });
  assert.equal(page2.total, 4);
  assert.equal(page2.items.length, 2);
  assert.equal(page2.hasMore, false);
  const keys1 = new Set(page1.items.map((item) => item.key));
  assert.ok(page2.items.every((item) => !keys1.has(item.key)), '第二页与第一页不重复');
  assert.deepEqual(json(page2.items.map((item) => item.key)).sort(), ['netease:3', 'soda:s2'].sort());

  const tagHit = await h.api.searchPlaylists('爵士');
  assert.deepEqual(json(tagHit.items.map((item) => item.key)), ['netease:2'], '标签命中且不被高热无关内容淹没');
  const creatorHit = await h.api.searchPlaylists('miles');
  assert.deepEqual(json(creatorHit.items.map((item) => item.key)), ['netease:2'], '创建者大小写无关命中');
  const none = await h.api.searchPlaylists('不存在的歌单关键词');
  assert.equal(none.total, 0);
  assert.deepEqual(json(none.items), []);
  assert.deepEqual(json(none.failures), [{ source: 'qq', message: 'QQ 歌单接口 502' }], '空结果仍保留上游失败原因');

  const before = h.calls.discoverPlaylists.length;
  const beforeRec = h.calls.recommendedPlaylists.length;
  const empty = await h.api.searchPlaylists('   ');
  assert.equal(empty.total, 0);
  assert.equal(h.calls.discoverPlaylists.length, before);
  assert.equal(h.calls.recommendedPlaylists.length, beforeRec);
  assert.deepEqual(h.unexpected, []);
});

test('searchPlaylists：全源失败/限定来源/结果不含重复与无效项', async () => {
  const failAll = loadApi({
    fetchDiscoverPlaylists: (source) => Promise.reject(new Error(`${source} 爆了`)),
    fetchRecommendedPlaylists: () => Promise.reject(new Error('soda 爆了')),
  });
  const allFail = await failAll.api.searchPlaylists('周杰伦');
  assert.equal(allFail.total, 0);
  assert.deepEqual(json(allFail.succeeded), []);
  assert.deepEqual(json(allFail.failures), [
    { source: 'netease', message: 'netease 爆了' },
    { source: 'qq', message: 'qq 爆了' },
    { source: 'soda', message: 'soda 爆了' },
  ]);

  const oneSource = loadApi({
    fetchDiscoverPlaylists: () =>
      Promise.resolve({
        playlists: [
          { id: 9, name: '周杰伦精选', creator: 'A' },
          { id: 9, name: '周杰伦精选', creator: 'A' },
          { name: '缺 id 的周杰伦歌单', creator: 'B' },
          { id: 10, creator: 'C' },
          { id: 11, name: '无关歌单', creator: '周杰伦粉丝' },
        ],
      }),
    fetchRecommendedPlaylists: () => Promise.reject(new Error('不应请求汽水')),
  });
  const res = await oneSource.api.searchPlaylists('周杰伦', { sources: ['netease'] });
  assert.equal(res.total, 2, '无效项被过滤，重复项保留但内容相同');
  assert.deepEqual(json(res.items.map((item) => item.title)), ['周杰伦精选', '无关歌单']);
  assert.deepEqual(oneSource.calls.discoverPlaylists.map((item) => item.source), ['netease']);
  assert.equal(oneSource.calls.recommendedPlaylists.length, 0, '限定 sources 时不加载未选来源');
  assert.deepEqual(json(res.succeeded), ['netease']);
  assert.deepEqual(json(res.failures), []);
  assert.deepEqual(oneSource.unexpected, []);
});

test('fetchArtistDetail：网易云/QQ 已有 id 时直接拉详情，统一曲目/专辑/封面字段', async () => {
  const h = loadApi({
    fetchDiscoverArtist: (source, id) => {
      assert.equal(source, 'netease');
      assert.equal(id, '101');
      return Promise.resolve({
        id: '101',
        source: 'netease',
        name: '周杰伦',
        avatar: 'http://n/jay.jpg',
        description: '华语流行歌手',
        hotSongs: [
          { id: 'n1', title: '青花瓷', artist: '周杰伦', artistId: 101, durationMs: 230000 },
          { id: 'n2', title: '千里之外', artists: [{ name: '周杰伦', id: 101 }, { name: '费玉清', id: 456 }], album: '依然范特西' },
        ],
        albums: [
          { id: 'al1', title: '依然范特西', cover: 'http://n/al.jpg', year: 2006, count: 10 },
          { id: 'al2', title: '七里香', cover: '' },
        ],
      });
    },
  });
  const detail = await h.api.fetchArtistDetail({ name: '周杰伦', source: 'netease', id: 101, description: '搜索侧简介', avatar: 'http://search/a.jpg' });
  assert.deepEqual(h.calls.discoverArtist, [{ source: 'netease', id: '101', limit: 50 }]);
  assert.equal(h.calls.searchOnline.length, 0, '已有真实 id 时无需再搜歌曲解析');
  assert.equal(detail.id, '101');
  assert.equal(detail.source, 'netease');
  assert.equal(detail.name, '周杰伦');
  assert.equal(detail.description, '华语流行歌手');
  assert.equal(detail.avatar, 'cover:http://n/jay.jpg');
  assert.equal(detail.cover, 'cover:http://n/jay.jpg');
  assert.equal(detail.trackCount, 2);
  assert.equal(detail.hotTracks[0].source, 'netease');
  assert.equal(detail.hotTracks[0].artists[0].id, '101');
  assert.deepEqual(json(detail.hotTracks[1].artists.map((item) => item.name)), ['周杰伦', '费玉清']);
  assert.deepEqual(json(detail.albums), [
    { id: 'al1', title: '依然范特西', cover: 'cover:http://n/al.jpg', year: 2006, count: 10 },
    { id: 'al2', title: '七里香', cover: '' },
  ]);
  assert.equal(JSON.stringify(detail).includes('http://search/a.jpg'), false);
  assert.deepEqual(h.unexpected, []);
});

test('fetchArtistDetail：缺 id / 非详情源时先解析真实来源 id，单源失败仍可继续、详情异常向上传递', async () => {
  const h = loadApi({
    searchOnline: (source, query, limit) => {
      if (source === 'netease') return Promise.reject(new Error('netease 超时'));
      if (source === 'qq') {
        return Promise.resolve({
          tracks: [
            { id: 'q1', title: '晴天', artist: '周杰伦', artistId: 'qq-jay' },
            { id: 'q2', title: '稻香', artist: '周杰伦', artistId: 'qq-jay' },
          ],
        });
      }
      return Promise.resolve({ tracks: [] });
    },
    fetchDiscoverArtist: (source, id) => {
      return Promise.resolve({
        id,
        source,
        name: '周杰伦',
        avatar: 'http://q/jay.jpg',
        hotSongs: [{ id: 'q1', title: '晴天', artist: '周杰伦', artistId: id }],
        albums: [],
      });
    },
  });
  const detail = await h.api.fetchArtistDetail(' 周杰伦 ');
  assert.deepEqual(h.calls.searchOnline.map((item) => [item.source, item.query, item.limit]), [
    ['netease', '周杰伦', 20],
    ['qq', '周杰伦', 20],
  ]);
  assert.deepEqual(h.calls.discoverArtist, [{ source: 'qq', id: 'qq-jay', limit: 50 }]);
  assert.equal(detail.source, 'qq');
  assert.equal(detail.id, 'qq-jay');
  assert.equal(detail.name, '周杰伦');
  assert.equal(detail.avatar, 'cover:http://q/jay.jpg');
  assert.equal(detail.description, '');
  assert.equal(detail.hotTracks.length, 1);
  assert.equal(detail.albums.length, 0);

  const bad = loadApi({
    fetchDiscoverArtist: () => Promise.reject(new Error('歌手详情接口 503')),
  });
  await assert.rejects(bad.api.fetchArtistDetail({ name: '周杰伦', source: 'netease', id: '101' }), /歌手详情接口 503/);

  const h2 = loadApi({
    searchOnline: () =>
      Promise.resolve({
        tracks: [{ id: 'x1', title: '富士山下', artist: [{ name: '陈奕迅', mid: 'eason-n' }, { name: '王菲', mid: 'faye' }] }],
      }),
    fetchDiscoverArtist: (source, id) => Promise.resolve({ id, source, name: '陈奕迅', hotSongs: [], albums: [] }),
  });
  const byName = await h2.api.fetchArtistDetail({ name: '陈奕迅', source: 'kugou', id: 'kg-77', avatar: 'http://k/ava.jpg' });
  assert.deepEqual(h2.calls.discoverArtist, [{ source: 'netease', id: 'eason-n', limit: 50 }]);
  assert.equal(byName.source, 'netease', '非详情源解析到真实来源后返回详情来源');
  assert.equal(byName.id, 'eason-n');
  assert.equal(byName.avatar, 'cover:http://k/ava.jpg', '详情无头像时回退搜索上下文头像');
  assert.equal(h2.calls.searchOnline.every((item) => item.limit === 20), true);
  assert.deepEqual(h.unexpected, []);
});

test('fetchArtistDetail：无详情源退化按名字搜歌并只保留该歌手（含合作）的曲目；空名/无结果报错', async () => {
  const h = loadApi({
    searchOnline: (source, query, limit) => {
      if (limit === 20) {
        return Promise.resolve({ tracks: [{ id: 'miss', title: '无关', artist: '其他歌手', artistId: 'other' }] });
      }
      if (source === 'netease') {
        return h.delay(4, { tracks: [{ id: 'n1', title: '素颜', artist: '许嵩', artistId: 555 }] });
      }
      if (source === 'qq') return Promise.reject(new Error('QQ 暂时失败'));
      if (source === 'kugou') {
        return h.delay(2, {
          tracks: [
            { id: 'k1', title: '有何不可', artist: '许嵩', artistId: 'kg-88' },
            { id: 'k2', title: '无关歌曲', artist: '别人 / 许嵩的粉丝', artistId: 'other' },
          ],
        });
      }
      return Promise.resolve({ tracks: [] });
    },
  });
  const detail = await h.api.fetchArtistDetail({ name: '许嵩', source: 'kugou', id: 'kg-88', description: '创作歌手', avatar: 'http://k/xu.jpg' });
  assert.equal(h.calls.discoverArtist.length, 0, '未解析到网易云/QQ 歌手 id 时不应调用其歌手详情');
  const fallbackCalls = h.calls.searchOnline.filter((item) => item.limit === 50);
  assert.deepEqual(fallbackCalls.map((item) => [item.source, item.query]), [
    ['netease', '许嵩'],
    ['qq', '许嵩'],
    ['kugou', '许嵩'],
  ]);
  assert.equal(detail.id, 'kg-88');
  assert.equal(detail.source, 'kugou');
  assert.equal(detail.name, '许嵩');
  assert.equal(detail.description, '创作歌手');
  assert.equal(detail.avatar, 'cover:http://k/xu.jpg');
  assert.equal(detail.trackCount, 2);
  assert.deepEqual(json(detail.hotTracks.map((item) => item.id)).sort(), ['k1', 'n1'].sort(), '只保留名字匹配的歌手曲目，过滤“许嵩的粉丝”等非同名项');
  assert.deepEqual(json(detail.albums), []);
  assert.deepEqual(h.unexpected, []);

  const none = loadApi({ searchOnline: () => Promise.resolve({ tracks: [] }) });
  await assert.rejects(none.api.fetchArtistDetail({ name: '隐身歌手', source: 'kugou' }), /暂未找到这位歌手的歌曲或专辑信息/);
  await assert.rejects(none.api.fetchArtistDetail({ name: '   ', source: 'netease', id: '1' }), /歌手信息不完整/);
  await assert.rejects(none.api.fetchArtistDetail({}), /歌手信息不完整/);
  assert.equal(none.calls.discoverArtist.length, 0);
});

test('fetchPlaylistDetail：复用曲库歌单接口分页，搜索上下文优先、封面/曲目归一、缺省值', async () => {
  const h = loadApi({
    fetchLibraryPlaylist: (source, id, offset, limit) => {
      if (id === '987') {
        return Promise.resolve({
          id: '987',
          source: 'netease',
          cover: 'http://lib/cover.jpg',
          count: 100,
          hasMore: true,
          tracks: [
            { id: 't1', title: '晴天', artist: '周杰伦', artistId: 101, durationMs: 269000 },
            { id: 't2', title: '夜曲', artists: [{ name: '周杰伦', id: 101 }], album: '十一月的萧邦' },
          ],
        });
      }
      if (id === 'p1') {
        return Promise.resolve({ id: 'p1', source: 'qq', cover: '', count: 0, tracks: [], hasMore: false });
      }
      if (id === 'tpl') {
        return Promise.resolve({ id: 'tpl', source: 'qq', title: '接口返回的标题', cover: '', count: 7, tracks: [{ id: 'x', title: 'X', artist: 'Y' }], hasMore: false });
      }
      return Promise.reject(new Error('歌单不存在或无版权'));
    },
  });
  const detail = await h.api.fetchPlaylistDetail(
    {
      source: 'netease',
      id: '987',
      title: '周杰伦精选',
      cover: 'http://search/cover.jpg',
      creator: '晚风',
      description: '慢慢听的华语歌',
      trackCount: 100,
      playCount: 5000,
      tags: ['华语', '周杰伦'],
    },
    { offset: 20, limit: 2 },
  );
  assert.deepEqual(h.calls.libraryPlaylist, [{ source: 'netease', id: '987', offset: 20, limit: 2 }]);
  assert.equal(detail.id, '987');
  assert.equal(detail.source, 'netease');
  assert.equal(detail.title, '周杰伦精选');
  assert.equal(detail.creator, '晚风');
  assert.equal(detail.description, '慢慢听的华语歌');
  assert.deepEqual(json(detail.tags), ['华语', '周杰伦']);
  assert.equal(detail.trackCount, 100);
  assert.equal(detail.playCount, 5000);
  assert.equal(detail.cover, 'cover:http://lib/cover.jpg');
  assert.equal(detail.hasMore, true);
  assert.equal(detail.tracks.length, 2);
  assert.equal(detail.tracks[0].artists[0].id, '101');
  assert.equal(detail.tracks[1].artists[0].name, '周杰伦');

  const minimal = await h.api.fetchPlaylistDetail({ source: 'qq', id: 'p1' });
  assert.equal(minimal.title, '未命名歌单');
  assert.equal(minimal.creator, '未知创建者');
  assert.equal(minimal.description, '');
  assert.equal(minimal.trackCount, 0);
  assert.equal(minimal.playCount, 0);
  assert.equal(minimal.cover, '');
  assert.equal(minimal.hasMore, false);
  assert.deepEqual(json(minimal.tracks), []);
  assert.equal(h.calls.libraryPlaylist[1].offset, 0);
  assert.equal(h.calls.libraryPlaylist[1].limit, 200, '默认分页大小 200，最大 500');

  const tpl = await h.api.fetchPlaylistDetail({ source: 'qq', id: 'tpl' });
  assert.equal(tpl.title, '接口返回的标题');
  assert.equal(tpl.trackCount, 7, '搜索上下文没有数量时回退接口 count');
  assert.equal(tpl.source, 'qq');

  await assert.rejects(h.api.fetchPlaylistDetail({ source: 'netease', id: 'missing' }), /歌单不存在或无版权/);
  const before = h.calls.libraryPlaylist.length;
  await assert.rejects(h.api.fetchPlaylistDetail({ source: '', id: '1' }), /歌单信息不完整/);
  await assert.rejects(h.api.fetchPlaylistDetail({ source: 'qq', id: '' }), /歌单信息不完整/);
  await assert.rejects(h.api.fetchPlaylistDetail(null), /歌单信息不完整/);
  assert.equal(h.calls.libraryPlaylist.length, before, '参数不完整时不应发起请求');
  assert.deepEqual(h.unexpected, []);
});
