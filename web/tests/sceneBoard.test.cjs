// Run with: node --test web/tests/sceneBoard.test.cjs
// 「场景歌单」四列歌单板 · 纯数据层（web/src/ui/sceneBoardModel.ts）单测。
// 加载方式沿用仓库其它模型测试：typescript.transpileModule + vm.runInNewContext。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

const MODEL_FILE = path.resolve(__dirname, '../src/ui/sceneBoardModel.ts');

function loadModel() {
  const source = fs.readFileSync(MODEL_FILE, 'utf8');
  const js = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const module = { exports: {} };
  const unexpected = [];
  // 用 new Function 在宿主 realm 执行转译结果：纯函数模块不依赖浏览器全局，
  // 且产出的数组/对象与测试同一 realm，可直接 deepStrictEqual。
  const run = new Function('exports', 'module', 'require', js);
  run(module.exports, module, (id) => {
    // 纯数据层不允许有运行时 import：一旦出现立即记下来，测试末尾统一断言。
    unexpected.push(id);
    return {};
  });
  assert.deepEqual(unexpected, [], '场景歌单模型应为纯函数模块，不应在运行时 require 其它模块');
  return module.exports;
}

const M = loadModel();
const DAY = 86_400_000;
const NOW = 1_700_000_000_000; // 固定时间戳，避免测试依赖真实时钟

function row(over = {}) {
  return {
    key: 'netease:default',
    source: 'netease',
    title: '默认歌曲',
    artist: '默认歌手',
    cover: '',
    ms: 60_000,
    plays: 1,
    lastAt: NOW - DAY,
    ...over,
  };
}

function detailed() {
  return [
    // 周杰伦 · 晴天：累计最久，2 天前还在听
    row({ key: 'netease:a', source: 'netease', title: '晴天', artist: '周杰伦', ms: 3_000_000, plays: 6, lastAt: NOW - 2 * DAY }),
    // 周杰伦 · 稻香：听过 3 次，60 天没听 → 进「久未重听」
    row({ key: 'netease:b', source: 'netease', title: '稻香', artist: ' 周杰伦 ', ms: 1_800_000, plays: 3, lastAt: NOW - 60 * DAY }),
    // 邓紫棋 · 光年之外：近 30 天里播放次数最多
    row({ key: 'qq:c', source: 'qq', title: '光年之外', artist: '邓紫棋', ms: 2_400_000, plays: 9, lastAt: NOW - 3 * DAY }),
    // 周杰伦 · 夜曲：只听过 1 次 → 不进「久未重听」
    row({ key: 'local:d', source: 'local', title: '夜曲', artist: '周杰伦', ms: 600_000, plays: 1, lastAt: NOW - 40 * DAY }),
    // 邓紫棋 · 泡沫：听过 2 次，100 天没听 → 比《稻香》更久没听，排前面
    row({ key: 'qq:e', source: 'qq', title: '泡沫', artist: '邓紫棋', ms: 1_200_000, plays: 2, lastAt: NOW - 100 * DAY }),
    // 没有歌手、没有最近收听时间、0 次播放但有时长 → 归到「未知歌手」，不进任何按时间筛选的列
    row({ key: 'netease:f', source: 'netease', title: '无封面', artist: '', ms: 300_000, plays: 0, lastAt: 0 }),
    // 陈奕迅 · 重复听：14 天外、30 天内 → 让「最近常听」从 14 天放宽到 30 天
    row({ key: 'netease:g', source: 'netease', title: '重复听', artist: '陈奕迅', ms: 2_000_000, plays: 12, lastAt: NOW - 25 * DAY }),
  ];
}

function colIds(board) {
  return board.columns.map((column) => column.id);
}

function keysOf(column) {
  return column.items.map((item) => (column.kind === 'artists' ? item.name : item.row.key));
}

/* ------------------------------ 常量与空历史 ------------------------------ */

test('常量口径：四个窗口/阈值与上限保持文档一致', () => {
  assert.equal(M.SCENE_DAY_MS, DAY);
  assert.deepEqual([...M.RECENT_WINDOW_DAYS], [14, 30, 90]);
  assert.equal(M.RECENT_MIN_TRACKS, 3);
  assert.equal(M.STALE_AFTER_DAYS, 30);
  assert.equal(M.STALE_MIN_PLAYS, 2);
  assert.equal(M.MAX_TRACKS_PER_COLUMN, 2000);
  assert.equal(M.MAX_ARTISTS, 2000);
  assert.equal(M.UNKNOWN_ARTIST, '未知歌手');
});

test('空历史：isEmpty、四列为空、统计为零、队列为空', () => {
  const board = M.buildSceneBoard([], NOW);
  assert.equal(board.isEmpty, true);
  assert.equal(board.totalTracks, 0);
  assert.equal(board.totalMs, 0);
  assert.equal(board.totalPlays, 0);
  assert.equal(board.lastAt, 0);
  assert.equal(board.artistCount, 0);
  assert.equal(board.generatedAt, NOW);
  assert.deepEqual(colIds(board), ['most', 'recent', 'stale', 'artists']);
  assert.deepEqual(board.recent, { days: 14, relaxed: false, fallbackAll: false });
  for (const column of board.columns) {
    assert.equal(column.items.length, 0);
    assert.equal(column.total, 0);
    assert.ok(column.emptyText.length > 0, '每列都要有非空空态说明');
    assert.ok(column.subtitle.length > 0, '每列都要有排序口径说明');
  }
  assert.deepEqual(M.queueOfTrackColumn(board.columns[0]), []);
  assert.deepEqual(M.queueOfTrackColumn(board.columns[1]), []);
  assert.deepEqual(M.queueOfTrackColumn(board.columns[2]), []);
  assert.deepEqual(M.queueOfArtistColumn(board.columns[3]), []);
});

/* --------------------------------- 格式化 -------------------------------- */

test('formatListenDuration：秒 / 分钟 / 小时+分钟，异常值归零', () => {
  assert.equal(M.formatListenDuration(0), '0 分钟');
  assert.equal(M.formatListenDuration(-5), '0 分钟');
  assert.equal(M.formatListenDuration(NaN), '0 分钟');
  assert.equal(M.formatListenDuration(Infinity), '0 分钟');
  assert.equal(M.formatListenDuration(500), '1 秒');
  assert.equal(M.formatListenDuration(59_999), '59 秒');
  assert.equal(M.formatListenDuration(60_000), '1 分钟');
  assert.equal(M.formatListenDuration(59 * 60_000 + 59_999), '59 分钟');
  assert.equal(M.formatListenDuration(3_600_000), '1 小时');
  assert.equal(M.formatListenDuration(3_660_000), '1 小时 1 分');
  assert.equal(M.formatListenDuration(7_500_000), '2 小时 5 分');
  assert.equal(M.formatListenDuration(11_300_000), '3 小时 8 分');
});

test('formatPlays：非负整数次数，异常值按 0 次', () => {
  assert.equal(M.formatPlays(0), '0 次');
  assert.equal(M.formatPlays(-3), '0 次');
  assert.equal(M.formatPlays(NaN), '0 次');
  assert.equal(M.formatPlays(1), '1 次');
  assert.equal(M.formatPlays(12), '12 次');
  assert.equal(M.formatPlays(7.9), '7 次');
});

test('formatAgo：刚刚 / 分钟 / 小时 / 天 / 个月 / 年，未知与未来时间', () => {
  assert.equal(M.formatAgo(0, NOW), '时间未知');
  assert.equal(M.formatAgo(NaN, NOW), '时间未知');
  assert.equal(M.formatAgo(NOW, NOW), '刚刚');
  assert.equal(M.formatAgo(NOW - 59_999, NOW), '刚刚');
  assert.equal(M.formatAgo(NOW + 10 * DAY, NOW), '刚刚'); // 时钟回拨不出现负数
  assert.equal(M.formatAgo(NOW - 60_000, NOW), '1 分钟前');
  assert.equal(M.formatAgo(NOW - 59 * 60_000, NOW), '59 分钟前');
  assert.equal(M.formatAgo(NOW - 3_600_000, NOW), '1 小时前');
  assert.equal(M.formatAgo(NOW - DAY + 1, NOW), '23 小时前');
  assert.equal(M.formatAgo(NOW - DAY, NOW), '1 天前');
  assert.equal(M.formatAgo(NOW - 29 * DAY, NOW), '29 天前');
  assert.equal(M.formatAgo(NOW - 30 * DAY, NOW), '1 个月前');
  assert.equal(M.formatAgo(NOW - 100 * DAY, NOW), '3 个月前');
  assert.equal(M.formatAgo(NOW - 365 * DAY, NOW), '1 年前');
  assert.equal(M.formatAgo(NOW - 800 * DAY, NOW), '2 年前');
});

test('日期与歌单名：本地时区格式、空时间戳兜底', () => {
  assert.equal(M.formatFullDate(0), '暂无记录');
  assert.equal(M.formatFullDate(NaN), '暂无记录');
  const tsLocal = new Date(2026, 11, 20, 9, 5).getTime();
  assert.equal(M.formatFullDate(tsLocal), '2026 年 12 月 20 日 09:05');
  const tsDec = new Date(2026, 11, 20, 23, 59).getTime();
  assert.equal(M.formatMonthDay(tsDec), '12 月 20 日');
  assert.equal(M.columnPlaylistName('常听', tsDec), '场景 · 常听 · 12 月 20 日');
  const tsJan = new Date(2026, 0, 3, 8, 0).getTime();
  assert.equal(M.formatMonthDay(tsJan), '1 月 3 日');
});

/* --------------------------------- 清洗/转换 ------------------------------- */

test('sanitizeRows：丢弃无 key / 无有效时长的行，异常字段归零，不改入参', () => {
  const input = [
    row({ key: '', ms: 1000 }),
    row({ key: 'netease:noms', ms: 0 }),
    row({ key: 'netease:neg', ms: -100 }),
    row({ key: 'netease:nan', ms: NaN }),
    row({ key: 'netease:inf', ms: Infinity }),
    row({ key: 'qq:ok', plays: -4, lastAt: NaN, artist: undefined, cover: null, title: 123 }),
    row({ key: 'netease:playfrac', ms: 5000, plays: 3.9, lastAt: NOW }),
    null,
    undefined,
  ];
  const snapshot = JSON.stringify(input);
  const out = M.sanitizeRows(input);
  assert.equal(JSON.stringify(input), snapshot, '不得修改调用方数组');
  assert.deepEqual(out.map((r) => r.key), ['qq:ok', 'netease:playfrac']);
  assert.deepEqual(out[0], { key: 'qq:ok', source: 'netease', title: '', artist: '', cover: '', ms: 60_000, plays: 0, lastAt: 0 });
  assert.equal(out[1].plays, 3);
  assert.deepEqual(M.sanitizeRows(null), []);
  assert.deepEqual(M.sanitizeRows('not-array'), []);
});

test('toSceneTrack：还原 source / 去掉 source 前缀得到 id，标题兜底', () => {
  assert.deepEqual(M.toSceneTrack(row({ key: 'netease:abc123', source: 'netease', title: '晴天', artist: '周杰伦', cover: 'https://img/a.jpg' })), {
    source: 'netease',
    id: 'abc123',
    title: '晴天',
    artist: '周杰伦',
    album: '',
    durationMs: 0,
    cover: 'https://img/a.jpg',
    playable: true,
  });
  // id 自身含冒号：只去掉第一个 source 前缀
  assert.equal(M.toSceneTrack(row({ key: 'qq:a:b:c', source: 'qq' })).id, 'a:b:c');
  // 没有 source 历史行 → 当归到本地，key 原样作为 id
  assert.equal(M.toSceneTrack(row({ key: 'raw-key', source: '' })).source, 'local');
  assert.equal(M.toSceneTrack(row({ key: 'raw-key', source: '' })).id, 'raw-key');
  // key 没有带 source 前缀时，id 保持完整 key
  assert.equal(M.toSceneTrack(row({ key: 'bare-id', source: 'netease' })).id, 'bare-id');
  // 标题为空兜底
  const fallback = M.toSceneTrack(row({ key: 'netease:x', title: '' }));
  assert.equal(fallback.title, '未知歌曲');
  assert.equal(fallback.playable, true);
});

/* --------------------------------- 综合夹具 ------------------------------- */

test('综合夹具：四列顺序、主副指标、汇总口径全部可复现', () => {
  const rows = detailed();
  const snapshot = JSON.stringify(rows);
  const board = M.buildSceneBoard(rows, NOW);
  assert.equal(JSON.stringify(rows), snapshot, 'buildSceneBoard 不得改动入参或行对象');

  assert.deepEqual(colIds(board), ['most', 'recent', 'stale', 'artists']);
  assert.equal(board.isEmpty, false);
  assert.equal(board.totalTracks, 7);
  assert.equal(board.totalMs, 3_000_000 + 1_800_000 + 2_400_000 + 600_000 + 1_200_000 + 300_000 + 2_000_000);
  assert.equal(M.formatListenDuration(board.totalMs), '3 小时 8 分');
  assert.equal(board.totalPlays, 6 + 3 + 9 + 1 + 2 + 0 + 12);
  assert.equal(board.lastAt, NOW - 2 * DAY);
  assert.equal(board.artistCount, 4);
  assert.equal(board.generatedAt, NOW);
  assert.deepEqual(board.recent, { days: 30, relaxed: true, fallbackAll: false });

  const [most, recent, stale, artists] = board.columns;

  // ① 常听：累计时长从多到少
  assert.equal(most.kind, 'tracks');
  assert.equal(most.title, '常听');
  assert.equal(most.tag, '累计时长');
  assert.equal(most.subtitle, '按累计收听时长从多到少');
  assert.equal(most.total, 7);
  assert.deepEqual(keysOf(most), ['netease:a', 'qq:c', 'netease:g', 'netease:b', 'qq:e', 'local:d', 'netease:f']);
  assert.deepEqual(most.items.map((c) => c.rank), [1, 2, 3, 4, 5, 6, 7]);
  assert.deepEqual(most.items.map((c) => c.primary), ['50 分钟', '40 分钟', '33 分钟', '30 分钟', '20 分钟', '10 分钟', '5 分钟']);
  assert.equal(most.items[0].secondary, '6 次 · 2 天前');
  assert.equal(most.items[2].secondary, '12 次 · 25 天前');
  assert.equal(most.items[6].secondary, '0 次 · 时间未知');
  assert.match(most.items[0].detail, /常听第 1 名（按累计时长）/);
  assert.match(most.items[0].detail, /累计听了 50 分钟/);
  assert.match(most.items[0].detail, /播放 6 次/);
  assert.match(most.items[0].detail, /最近一次：\d{4} 年 \d{1,2} 月 \d{1,2} 日 \d{2}:\d{2}/);
  assert.equal(most.items[0].track.id, 'a');
  assert.equal(most.items[0].track.source, 'netease');

  // ② 最近常听：14 天只有 2 首 → 放宽到 30 天，按累计次数排
  assert.equal(recent.kind, 'tracks');
  assert.equal(recent.title, '最近常听');
  assert.equal(recent.tag, '近 30 天');
  assert.equal(recent.subtitle, '近 30 天只新听了 3 首，先按累计播放次数排这些歌');
  assert.equal(recent.total, 3);
  assert.deepEqual(keysOf(recent), ['netease:g', 'qq:c', 'netease:a']);
  assert.deepEqual(recent.items.map((c) => c.primary), ['12 次', '9 次', '6 次']);
  assert.equal(recent.items[0].secondary, '33 分钟 · 25 天前');
  assert.equal(recent.items[1].secondary, '40 分钟 · 3 天前');
  assert.equal(recent.items[2].secondary, '50 分钟 · 2 天前');
  assert.match(recent.items[0].detail, /近 30 天听过（按累计次数排）/);

  // ③ 久未重听：至少 2 次且 30 天以上没听，最久没听排前
  assert.equal(stale.kind, 'tracks');
  assert.equal(stale.title, '久未重听');
  assert.equal(stale.tag, '30 天以上没听');
  assert.equal(stale.total, 2);
  assert.deepEqual(keysOf(stale), ['qq:e', 'netease:b']);
  assert.deepEqual(stale.items.map((c) => c.primary), ['100 天没听', '60 天没听']);
  assert.equal(stale.items[0].secondary, '2 次 · 20 分钟');
  assert.equal(stale.items[1].secondary, '3 次 · 30 分钟');
  assert.match(stale.items[0].detail, /已经 100 天没重听/);

  // ④ 最爱的歌手：同名歌手（含前后空格）合并，按累计时长排
  assert.equal(artists.kind, 'artists');
  assert.equal(artists.title, '最爱的歌手');
  assert.equal(artists.tag, '4 位歌手');
  assert.equal(artists.total, 4);
  assert.deepEqual(keysOf(artists), ['周杰伦', '邓紫棋', '陈奕迅', '未知歌手']);
  const [jay, gem, eason, unknown] = artists.items;
  assert.equal(jay.ms, 5_400_000);
  assert.equal(jay.plays, 10);
  assert.equal(jay.trackCount, 3);
  assert.equal(jay.lastAt, NOW - 2 * DAY);
  assert.equal(jay.primary, '1 小时 30 分');
  assert.equal(jay.secondary, '10 次 · 3 首');
  assert.deepEqual(jay.tracks.map((r) => r.key), ['netease:a', 'netease:b', 'local:d'], '歌手内部曲目按累计时长排');
  assert.match(jay.detail, /听过 3 首 · 累计 1 小时 30 分 · 播放 10 次 · 最近收听：/);
  assert.equal(gem.ms, 3_600_000);
  assert.equal(gem.plays, 11);
  assert.equal(gem.trackCount, 2);
  assert.equal(gem.primary, '1 小时');
  assert.equal(gem.secondary, '11 次 · 2 首');
  assert.deepEqual(gem.tracks.map((r) => r.key), ['qq:c', 'qq:e']);
  assert.equal(eason.primary, '33 分钟');
  assert.equal(eason.secondary, '12 次 · 1 首');
  assert.equal(unknown.name, '未知歌手');
  assert.equal(unknown.primary, '5 分钟');
  assert.equal(unknown.secondary, '0 次 · 1 首');
  assert.equal(unknown.lastAt, 0);
});

test('整列播放队列：曲目列按展示顺序，歌手列按歌手排名铺开且组内时长降序', () => {
  const board = M.buildSceneBoard(detailed(), NOW);
  const [most, recent, stale, artists] = board.columns;
  assert.deepEqual(M.queueOfTrackColumn(most).map((t) => t.id), ['a', 'c', 'g', 'b', 'e', 'd', 'f']);
  assert.deepEqual(M.queueOfTrackColumn(recent).map((t) => t.id), ['g', 'c', 'a']);
  assert.deepEqual(M.queueOfTrackColumn(stale).map((t) => t.id), ['e', 'b']);
  const artistQueue = M.queueOfArtistColumn(artists);
  assert.deepEqual(artistQueue.map((t) => t.id), ['a', 'b', 'd', 'c', 'e', 'g', 'f']);
  assert.deepEqual(artistQueue.map((t) => t.source), ['netease', 'netease', 'local', 'qq', 'qq', 'netease', 'netease']);
  // 队列里的每个对象都满足现有 OnlineTrack 必需字段
  for (const track of artistQueue) {
    for (const field of ['source', 'id', 'title', 'artist', 'album', 'cover']) {
      assert.equal(typeof track[field], 'string');
    }
    assert.equal(typeof track.durationMs, 'number');
    assert.equal(track.playable, true);
  }
  // 队列返回副本：改队列不污染列数据
  const queue = M.queueOfTrackColumn(stale);
  queue[0].title = '被改了';
  assert.equal(stale.items[0].track.title, '泡沫');
  assert.equal(stale.items[0].row.title, '泡沫');
});

/* ------------------------------- 常听：并列规则 ---------------------------- */

test('常听排序：时长优先，其次次数、最近收听，最后按 key 稳定兜底', () => {
  const rows = [
    row({ key: 'k:low', ms: 1000, plays: 100, lastAt: NOW }),
    row({ key: 'k:moreplays', ms: 5000, plays: 3, lastAt: NOW - 5 * DAY }),
    row({ key: 'k:fewerplays', ms: 5000, plays: 2, lastAt: NOW }),
    row({ key: 'k:newer', ms: 5000, plays: 2, lastAt: NOW - DAY }),
    row({ key: 'k:older', ms: 5000, plays: 2, lastAt: NOW - 2 * DAY }),
    row({ key: 'k:tie-b', ms: 5000, plays: 2, lastAt: NOW - 2 * DAY }),
    row({ key: 'k:tie-a', ms: 5000, plays: 2, lastAt: NOW - 2 * DAY }),
  ];
  const board = M.buildSceneBoard(rows, NOW);
  assert.deepEqual(keysOf(board.columns[0]), [
    'k:moreplays',
    'k:fewerplays',
    'k:newer',
    // NOW-2d：older / tie-b / tie-a 三者完全并列 → 按 key 字典序
    'k:older',
    'k:tie-a',
    'k:tie-b',
    'k:low',
  ]);
  // 播放次数为 0、时长为正的记录仍然进入常听
  const zeroPlays = M.buildSceneBoard([row({ key: 'k:z', ms: 1000, plays: 0, lastAt: 0 })], NOW);
  assert.deepEqual(keysOf(zeroPlays.columns[0]), ['k:z']);
  assert.equal(zeroPlays.columns[0].items[0].secondary, '0 次 · 时间未知');
  assert.equal(M.formatAgo(zeroPlays.columns[0].items[0].row.lastAt, NOW), '时间未知');
});

/* ------------------------------ 最近常听：窗口 ----------------------------- */

test('最近常听：14 天满 3 首直接用 14 天；标签/副标题随之变化', () => {
  const rows = [
    row({ key: 'n:a', ms: 1000, plays: 2, lastAt: NOW - 1 * DAY }),
    row({ key: 'n:b', ms: 9000, plays: 5, lastAt: NOW - 5 * DAY }),
    row({ key: 'n:c', ms: 5000, plays: 3, lastAt: NOW - 13 * DAY }),
    row({ key: 'n:old', ms: 99_000, plays: 99, lastAt: NOW - 15 * DAY }),
  ];
  const board = M.buildSceneBoard(rows, NOW);
  assert.deepEqual(board.recent, { days: 14, relaxed: false, fallbackAll: false });
  const recent = board.columns[1];
  assert.equal(recent.tag, '近 14 天');
  assert.equal(recent.subtitle, '近 14 天听过的歌，按累计播放次数排');
  assert.deepEqual(keysOf(recent), ['n:b', 'n:c', 'n:a'], '只收 14 天内听过的歌，按累计次数排');
  assert.equal(recent.total, 3);
  // 常听列仍然包含窗口外的老歌
  assert.equal(board.columns[0].items[0].row.key, 'n:old');
  assert.match(recent.items[0].detail, /近 14 天听过（按累计次数排）/);
});

test('最近常听：14 天窗口边界（正好 14 天算在内，多 1 毫秒不算）', () => {
  const rows = [
    row({ key: 'n:edge', ms: 1000, plays: 1, lastAt: NOW - 14 * DAY }),
    row({ key: 'n:just-out', ms: 1000, plays: 50, lastAt: NOW - 14 * DAY - 1 }),
    row({ key: 'n:third', ms: 1000, plays: 1, lastAt: NOW - 20 * DAY }),
  ];
  const board = M.buildSceneBoard(rows, NOW);
  // 14 天内只有 1 首（满 3 首才直接用）→ 放宽到 30 天，这时三首都在窗口内
  assert.deepEqual(board.recent, { days: 30, relaxed: true, fallbackAll: false });
  // just-out 次数最高；edge 与 third 同为 1 次/1000ms → 最近收听的 edge 在前
  assert.deepEqual(keysOf(board.columns[1]), ['n:just-out', 'n:edge', 'n:third']);
  assert.equal(board.columns[1].tag, '近 30 天');
  assert.equal(board.columns[1].subtitle, '近 30 天只新听了 3 首，先按累计播放次数排这些歌');
  // countListenedWithin 直接验证边界
  assert.equal(M.countListenedWithin(rows, NOW, 14), 1);
  assert.equal(M.countListenedWithin(rows, NOW, 30), 3);
  assert.equal(M.countListenedWithin(rows, NOW, 0), 0);
  assert.equal(M.countListenedWithin(rows, NOW, -1), 0);
  assert.equal(M.countListenedWithin(rows, NaN, 14), 0);
  // 90 天内总共只有 2 首（不足 3 首）→ 不再继续放宽，直接退回全部记录
  const twoRows = rows.slice(0, 2);
  assert.deepEqual(M.resolveRecentWindow(twoRows, NOW), { days: 90, relaxed: true, fallbackAll: false });
});

test('最近常听：30 天不够 3 首但有记录 → 用 90 天且不放宽标签', () => {
  const rows = [
    row({ key: 'n:a', ms: 1000, plays: 1, lastAt: NOW - 45 * DAY }),
    row({ key: 'n:b', ms: 2000, plays: 7, lastAt: NOW - 89 * DAY }),
    row({ key: 'n:c', ms: 99_000, plays: 99, lastAt: NOW - 91 * DAY }),
  ];
  const board = M.buildSceneBoard(rows, NOW);
  assert.deepEqual(board.recent, { days: 90, relaxed: true, fallbackAll: false });
  const recent = board.columns[1];
  assert.equal(recent.tag, '近 90 天');
  assert.equal(recent.total, 2);
  assert.equal(recent.subtitle, '近 90 天只新听了 2 首，先按累计播放次数排这些歌');
  assert.deepEqual(keysOf(recent), ['n:b', 'n:a']);
  assert.equal(recent.items[0].primary, '7 次');
  assert.equal(recent.items[0].secondary, '2 秒 · 2 个月前');
});

test('最近常听：90 天内一首都没有 → 退回全部记录按次数排，并明确标注', () => {
  const rows = [
    row({ key: 'n:a', ms: 1000, plays: 2, lastAt: NOW - 200 * DAY }),
    row({ key: 'n:b', ms: 5000, plays: 8, lastAt: NOW - 400 * DAY }),
    row({ key: 'n:none', ms: 3000, plays: 5, lastAt: 0 }),
  ];
  const board = M.buildSceneBoard(rows, NOW);
  assert.deepEqual(board.recent, { days: 90, relaxed: true, fallbackAll: true });
  const recent = board.columns[1];
  assert.equal(recent.tag, '全部记录');
  assert.equal(recent.subtitle, '近 90 天没有新的收听记录，改看全部记录里播放次数最多的歌');
  assert.deepEqual(keysOf(recent), ['n:b', 'n:none', 'n:a'], '全部记录里按累计次数排，不按最近时间');
  assert.equal(recent.items[0].primary, '8 次');
  assert.equal(recent.items[0].secondary, '5 秒 · 1 年前');
  assert.equal(recent.items[1].primary, '5 次');
  assert.equal(recent.items[1].secondary, '3 秒 · 时间未知');
  assert.match(recent.items[0].detail, /近 90 天没有新记录，按全部记录的累计次数/);
  // resolveRecentWindow 空历史/非空历史的口径
  assert.deepEqual(M.resolveRecentWindow([], NOW), { days: 14, relaxed: false, fallbackAll: false });
});

test('最近常听排序：次数优先，其次时长、最近收听，最后按 key', () => {
  const rows = [
    row({ key: 'n:lessplays', ms: 99_000, plays: 2, lastAt: NOW }),
    row({ key: 'n:longer', ms: 9000, plays: 4, lastAt: NOW - 9 * DAY }),
    row({ key: 'n:shorter', ms: 1000, plays: 4, lastAt: NOW }),
    row({ key: 'n:newer', ms: 9000, plays: 4, lastAt: NOW - DAY }),
    row({ key: 'n:older', ms: 9000, plays: 4, lastAt: NOW - 2 * DAY }),
    row({ key: 'n:tie-z', ms: 9000, plays: 4, lastAt: NOW - 2 * DAY }),
  ];
  const board = M.buildSceneBoard(rows, NOW);
  assert.deepEqual(board.recent, { days: 14, relaxed: false, fallbackAll: false });
  assert.deepEqual(keysOf(board.columns[1]), [
    'n:newer',
    'n:older',
    'n:tie-z',
    'n:longer',
    'n:shorter',
    'n:lessplays',
  ]);
});

/* ------------------------------ 久未重听：门槛 ----------------------------- */

test('久未重听：门槛 = 至少 2 次且满 30 天，边界精确，最久没听排前', () => {
  const rows = [
    row({ key: 's:exact30', ms: 1000, plays: 2, lastAt: NOW - 30 * DAY }), // 刚好满 30 天 → 收
    row({ key: 's:almost30', ms: 1000, plays: 50, lastAt: NOW - 30 * DAY + 1 }), // 差 1 毫秒 → 不收
    row({ key: 's:once', ms: 1000, plays: 1, lastAt: NOW - 300 * DAY }), // 只听过 1 次 → 不收
    row({ key: 's:unknown', ms: 1000, plays: 3, lastAt: 0 }), // 时间未知 → 不收
    row({ key: 's:oldest', ms: 3000, plays: 2, lastAt: NOW - 200 * DAY }),
  ];
  const board = M.buildSceneBoard(rows, NOW);
  const stale = board.columns[2];
  assert.equal(stale.title, '久未重听');
  assert.equal(stale.tag, '30 天以上没听');
  assert.equal(stale.subtitle, '听过至少 2 次、又超过 30 天没再听的歌，最久没听的排前面');
  assert.deepEqual(keysOf(stale), ['s:oldest', 's:exact30']);
  assert.equal(stale.total, 2);
  assert.equal(stale.items[0].primary, '200 天没听');
  assert.equal(stale.items[1].primary, '30 天没听');
  assert.equal(stale.items[0].secondary, '2 次 · 3 秒');
  assert.match(stale.emptyText, /同一首听过至少 2 次、并且超过 30 天没再听/);
});

test('久未重听并列：同样久没听时，次数多、时长多、key 小的在前', () => {
  const sameDay = NOW - 50 * DAY;
  const rows = [
    row({ key: 's:a-moreplays', ms: 1000, plays: 5, lastAt: sameDay }),
    row({ key: 's:b-longer', ms: 9000, plays: 2, lastAt: sameDay }),
    row({ key: 's:c-shorter', ms: 1000, plays: 2, lastAt: sameDay }),
    row({ key: 's:d-tie-y', ms: 1000, plays: 2, lastAt: sameDay }),
    row({ key: 's:e-recent', ms: 1_000_000, plays: 99, lastAt: NOW - 31 * DAY }),
  ];
  const board = M.buildSceneBoard(rows, NOW);
  // 50 天前的四条在前（次数多→时长多→key 小），31 天前的那条 lastAt 更大，排最后
  assert.deepEqual(keysOf(board.columns[2]), [
    's:a-moreplays',
    's:b-longer',
    's:c-shorter',
    's:d-tie-y',
    's:e-recent',
  ]);
});

/* ------------------------------ 最爱的歌手：聚合 --------------------------- */

test('最爱的歌手：聚合口径、并列规则（时长→次数→曲目数→最近收听→名称）', () => {
  const rows = [
    // 甲：两首各 50 秒，合计 100 秒，2 次，2 首
    row({ key: 'x:1', artist: '甲', ms: 50_000, plays: 1, lastAt: NOW - 10 * DAY }),
    row({ key: 'x:2', artist: '甲', ms: 50_000, plays: 1, lastAt: NOW - 1 * DAY }),
    // 乙：一首 100 秒，2 次，1 首；最近收听比丙近
    row({ key: 'y:1', artist: '乙', ms: 100_000, plays: 2, lastAt: NOW - DAY }),
    // 丙：一首 100 秒，2 次，1 首；最近收听更早
    row({ key: 'z:1', artist: '丙', ms: 100_000, plays: 2, lastAt: NOW - 5 * DAY }),
    // 丁、戊：时长/次数/曲目数/最近收听全部相同 → 按名称排序（textOrder，码点序）
    row({ key: 'w:1', artist: '丁', ms: 100_000, plays: 2, lastAt: NOW - 2 * DAY }),
    row({ key: 'v:1', artist: '戊', ms: 100_000, plays: 2, lastAt: NOW - 2 * DAY }),
    // 己：同名带空格，应并入「甲」
    row({ key: 'x:3', artist: '  甲 ', ms: 10_000, plays: 0, lastAt: 0 }),
  ];
  const board = M.buildSceneBoard(rows, NOW);
  const artists = board.columns[3];
  assert.equal(board.artistCount, 5);
  assert.equal(artists.total, 5);
  const order = artists.items.map((a) => a.name);
  const jia = artists.items[0];
  assert.equal(jia.name, '甲');
  assert.equal(jia.ms, 110_000);
  assert.equal(jia.plays, 2);
  assert.equal(jia.trackCount, 3);
  assert.equal(jia.primary, '1 分钟');
  assert.equal(jia.secondary, '2 次 · 3 首');
  assert.deepEqual(jia.tracks.map((r) => r.key), ['x:2', 'x:1', 'x:3'], '组内按累计时长降序，同长同次数按最近收听（x:2 更新），0 次曲目排最后');
  // 甲（合并后时长最高）第一；乙最近收听更新排第二；丁/戊时间相同按名称码点（丁 U+4E01 < 戊 U+620A）；丙最近收听最早排最后
  assert.deepEqual(order, ['甲', '乙', '丁', '戊', '丙']);

  // 次数并列、时长不同 → 时长高的在前
  const tieBreak = M.buildSceneBoard([
    row({ key: 'p:1', artist: 'A', ms: 5000, plays: 2, lastAt: NOW }),
    row({ key: 'p:2', artist: 'B', ms: 9000, plays: 2, lastAt: NOW - 9 * DAY }),
  ], NOW);
  assert.deepEqual(tieBreak.columns[3].items.map((a) => a.name), ['B', 'A']);
});

test('全量展示：曲目列不再截前 20、歌手列不再截前 12，列内条目与整列队列覆盖全部候选', () => {
  const rows = [];
  for (let i = 1; i <= 25; i += 1) {
    rows.push(row({
      key: `cap:${String(i).padStart(2, '0')}`,
      title: `歌曲 ${i}`,
      artist: `歌手 ${String(i).padStart(2, '0')}`,
      ms: i * 1000,
      plays: i,
      lastAt: NOW - i * 3_600_000,
    }));
  }
  const board = M.buildSceneBoard(rows, NOW);
  const [most, recent] = board.columns;
  assert.equal(most.items.length, 25);
  assert.equal(most.total, 25);
  assert.equal(most.items[0].row.key, 'cap:25');
  assert.equal(most.items[24].row.key, 'cap:01');
  assert.equal(recent.items.length, 25);
  assert.equal(recent.total, 25);
  assert.equal(recent.items[0].row.key, 'cap:25', '最近常听按播放次数（25 次）排第一');
  assert.equal(M.queueOfTrackColumn(most).length, 25, '整列播放覆盖全部曲目');
  const artists = board.columns[3];
  assert.equal(artists.items.length, 25);
  assert.equal(artists.total, 25);
  assert.equal(board.artistCount, 25, '摘要里的歌手数与列内歌手卡片一致');
  assert.equal(artists.tag, '25 位歌手');
  assert.equal(artists.items[0].name, '歌手 25');
  assert.equal(artists.items[24].name, '歌手 01');
  assert.equal(M.queueOfArtistColumn(artists).length, 25);
});

test('只有 1 首记录时：常听/最近常听照常展示，久未重听空列有引导，歌手列正常', () => {
  const board = M.buildSceneBoard([row({ key: 'qq:only', source: 'qq', title: '唯一一首', artist: '某人', ms: 120_000, plays: 1, lastAt: NOW - 3_600_000 })], NOW);
  assert.equal(board.isEmpty, false);
  assert.deepEqual(keysOf(board.columns[0]), ['qq:only']);
  assert.deepEqual(board.recent, { days: 90, relaxed: true, fallbackAll: false });
  assert.deepEqual(keysOf(board.columns[1]), ['qq:only']);
  assert.equal(board.columns[1].subtitle, '近 90 天只新听了 1 首，先按累计播放次数排这些歌');
  assert.equal(board.columns[2].items.length, 0);
  assert.equal(board.columns[2].total, 0);
  assert.match(board.columns[2].emptyText, /暂时没有久未重听的歌/);
  assert.equal(board.columns[3].total, 1);
  assert.equal(board.columns[3].items[0].primary, '2 分钟');
  assert.equal(board.columns[3].items[0].secondary, '1 次 · 1 首');
  // 歌手列最近收听文案由 lastAt 驱动
  assert.equal(M.formatAgo(board.columns[3].items[0].lastAt, NOW), '1 小时前');
});

test('全部行被清洗掉（时长为 0 等）时按空历史处理', () => {
  const board = M.buildSceneBoard([row({ key: 'bad', ms: 0 }), row({ key: 'bad2', ms: NaN }), row({ key: '', ms: 1000 })], NOW);
  assert.equal(board.isEmpty, true);
  assert.equal(board.totalTracks, 0);
  assert.equal(board.artistCount, 0);
  assert.equal(board.lastAt, 0);
});
