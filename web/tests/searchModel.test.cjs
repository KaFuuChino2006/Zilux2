// Run with: node --test web/tests/searchModel.test.cjs
// 搜索升级 · 纯数据模型单测（web/src/search/searchModel.ts）：
// 归一化、多来源合并、歌单池过滤、分页交错与错误文案。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

const MODEL_FILE = path.resolve(__dirname, '../src/search/searchModel.ts');
const ARTIST_LINKS_FILE = path.resolve(__dirname, '../src/ui/artistLinks.ts');

let cachedArtistLinks = null;
function loadArtistLinks() {
  if (cachedArtistLinks) return cachedArtistLinks;
  const source = fs.readFileSync(ARTIST_LINKS_FILE, 'utf8');
  const js = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const module = { exports: {} };
  const unexpected = [];
  new Function('exports', 'module', 'require', js)(module.exports, module, (id) => {
    unexpected.push(id);
    return {};
  });
  assert.deepEqual(unexpected, [], 'artistLinks 纯数据层运行时不应 require 其它模块');
  cachedArtistLinks = module.exports;
  return cachedArtistLinks;
}

function loadModel() {
  const source = fs.readFileSync(MODEL_FILE, 'utf8');
  const js = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const module = { exports: {} };
  const unexpected = [];
  new Function('exports', 'module', 'require', js)(module.exports, module, (id) => {
    // 歌手拆分与多歌手链接统一走 artistLinks.ts 的纯规则；只放行这一项纯依赖。
    if (id === '../ui/artistLinks') return loadArtistLinks();
    unexpected.push(id);
    return {};
  });
  assert.deepEqual(unexpected, [], 'searchModel 除纯数据层 artistLinks 外不应有运行时依赖');
  return module.exports;
}

const M = loadModel();

test('normalizeName / cleanText / toEntityId：统一全半角、大小写、空白与危险 id', () => {
  assert.equal(M.normalizeName('  ＪＡＹ · 周杰伦  '), 'jay周杰伦');
  assert.equal(M.normalizeName('Guns N\' Roses'), 'gunsnroses');
  assert.equal(M.normalizeName('Ａ－Lin'), 'alin');
  assert.equal(M.normalizeName(null), '');
  assert.equal(M.normalizeName(123), '');
  assert.equal(M.cleanText('  A   B\t C '), 'A B C');
  assert.equal(M.cleanText(12), '');
  assert.equal(M.toEntityId(12345), '12345');
  assert.equal(M.toEntityId('  00123  '), '00123');
  assert.equal(M.toEntityId('abc-1.2_3:4'), 'abc-1.2_3:4');
  assert.equal(M.toEntityId('../../etc/passwd'), '');
  assert.equal(M.toEntityId('a b'), '');
  assert.equal(M.toEntityId(''), '');
  assert.equal(M.toEntityId(NaN), '');
  assert.equal(M.toEntityId({}), '');
});

test('splitArtistNames / normalizeArtistRefs：字符串、对象数组、分隔符与去重', () => {
  assert.deepEqual(M.splitArtistNames('周杰伦 / 费玉清、林俊杰 feat. 五月天'), ['周杰伦', '费玉清', '林俊杰', '五月天']);
  assert.deepEqual(M.splitArtistNames('顾星河 & 周深'), ['顾星河', '周深'], '& 与多歌手链接规则一致');
  assert.deepEqual(M.splitArtistNames('AC/DC'), ['AC/DC'], '无空格斜杠是名字本体');
  assert.deepEqual(M.splitArtistNames("Guns N' Roses"), ["Guns N' Roses"]);
  assert.deepEqual(M.splitArtistNames('Simon & Garfunkel'), ['Simon & Garfunkel'], '受保护组合不误拆');
  assert.deepEqual(M.splitArtistNames(['B / C']), [], '数组不按字符串二次切分（与 artistLinks 一致）');
  const refs = M.normalizeArtistRefs(
    [
      { name: '周杰伦', id: 101, picUrl: 'http://img/jay.jpg' },
      { name: '费玉清', id: 'f1', singerPic: 'http://img/fei.jpg' },
      { name: '周杰伦', id: 101 },
    ],
    'netease',
  );
  assert.deepEqual(refs, [
    { name: '周杰伦', id: '101', source: 'netease', avatar: 'http://img/jay.jpg' },
    { name: '费玉清', id: 'f1', source: 'netease', avatar: 'http://img/fei.jpg' },
  ]);
  assert.deepEqual(M.normalizeArtistRefs('周杰伦 / 费玉清', 'qq'), [
    { name: '周杰伦', source: 'qq' },
    { name: '费玉清', source: 'qq' },
  ]);
  assert.deepEqual(M.normalizeArtistRefs('  ', 'qq'), []);
  assert.deepEqual(M.normalizeArtistRefs([{ name: 'A', id: 'x y' }], ''), [{ name: 'A' }], '非法 id 不应作为可请求参数');
});

test('normalizeSearchTrack：兼容 artists / ar / singer / singers / artist，并保留播放字段', () => {
  const base = { id: 't1', source: 'netease', title: '千里之外', artist: '周杰伦 / 费玉清', album: '依然范特西', durationMs: 240000, playable: true };
  const fromArtist = M.normalizeSearchTrack(base);
  assert.equal(fromArtist.id, 't1');
  assert.equal(fromArtist.title, '千里之外');
  assert.equal(fromArtist.playable, true);
  assert.deepEqual(fromArtist.artists.map((item) => item.name), ['周杰伦', '费玉清']);

  const fromAr = M.normalizeSearchTrack({ ...base, artist: '别的名字', ar: [{ name: 'A-Lin', id: 55 }, { name: 'Guest', id: 66 }] });
  assert.deepEqual(fromAr.artists, [
    { name: 'A-Lin', id: '55', source: 'netease' },
    { name: 'Guest', id: '66', source: 'netease' },
  ], '后端已给结构化 ar 时不应再按 artist 文本覆盖');

  const fromSinger = M.normalizeSearchTrack({ ...base, source: 'qq', singer: [{ name: '陈奕迅', mid: 'eason' }, { name: '王菲', mid: 'faye' }] });
  assert.deepEqual(fromSinger.artists, [
    { name: '陈奕迅', id: 'eason', source: 'qq' },
    { name: '王菲', id: 'faye', source: 'qq' },
  ]);

  const fromSingers = M.normalizeSearchTrack({ ...base, singers: 'A & B' });
  assert.deepEqual(fromSingers.artists.map((item) => item.name), ['A', 'B'], '& 连接的歌手逐位可点');
  const fromAmp = M.normalizeSearchTrack({ ...base, artist: '顾星河 & 周深' });
  assert.deepEqual(fromAmp.artists.map((item) => item.name), ['顾星河', '周深'], '搜索归一化与多歌手链接拆分一致');
  const fromProtected = M.normalizeSearchTrack({ ...base, artist: "AC/DC、Guns N' Roses、Simon & Garfunkel" });
  assert.deepEqual(fromProtected.artists.map((item) => item.name), ['AC/DC', "Guns N' Roses", 'Simon & Garfunkel']);
  const fromStructuredNames = M.normalizeSearchTrack({ ...base, artist: '林一 / 顾星河', artists: ['林一 / 顾星河'] });
  assert.deepEqual(fromStructuredNames.artists.map((item) => item.name), ['林一 / 顾星河'], '来源数组严格逐项保留');
  assert.equal(M.trackArtistText({ artists: [] }), '未知歌手');
  assert.equal(M.trackArtistText({ artist: '周杰伦' }), '周杰伦');
  assert.equal(M.trackArtistText({ artists: [{ name: 'A' }, { name: 'B' }] }), 'A / B');
});

test('mergeArtistCandidates：同名跨源合并、相关度与热度排序、保留真实来源 id', () => {
  const artists = M.mergeArtistCandidates(
    [
      {
        source: 'netease',
        items: [
          { name: '周杰伦', id: 101, avatar: 'http://n/jay.jpg', score: 100, trackCount: 8 },
          { name: '周杰伦', id: '', score: 20, trackCount: 3 },
          { name: '林俊杰', id: 202, score: 230 },
          { name: '', id: 1 },
        ],
      },
      {
        source: 'qq',
        items: [
          { name: '周杰伦', id: 'qq-jay', avatar: 'http://q/jay.jpg', score: 200, trackCount: 12 },
          { name: '费玉清', id: 'qq-fei', score: 100 },
        ],
      },
    ],
    '周杰伦',
    10,
  );
  assert.equal(artists.length, 3);
  assert.equal(artists[0].name, '周杰伦');
  assert.equal(artists[0].source, 'qq', '热度更高的来源应成为详情来源');
  assert.equal(artists[0].id, 'qq-jay');
  assert.deepEqual(Array.from(artists[0].sources), ['netease', 'qq']);
  assert.equal(artists[0].trackCount, 12);
  assert.equal(artists[0].avatar, 'http://q/jay.jpg');
  assert.equal(artists[0].description, '');
  assert.equal(artists[0].albumCount, 0);
  assert.equal('bestRank' in artists[0], false, '内部排序字段不应泄漏到响应');

  const limited = M.mergeArtistCandidates([{ source: 'netease', items: [{ name: 'A' }, { name: 'B' }] }], '', 1);
  assert.deepEqual(limited.map((item) => item.name), ['A']);
  assert.deepEqual(Array.from(limited[0].sources), ['netease']);
});

test('aggregateArtists：原始对象数组字段适配，单源错误隔离且不污染其它来源', () => {
  const result = M.aggregateArtists(
    [
      {
        source: 'netease',
        items: [
          { id: 11, name: '王菲', picUrl: 'http://n/wan.jpg', briefDesc: '华语歌手', musicSize: '320', albumSize: 40, hot: 900 },
        ],
      },
      { source: 'qq', error: new Error('QQ 上游 502') },
      { source: 'kugou', items: { info: [], artists: [{ singerName: '王菲', singerId: 'kg-9', singerPic: 'http://k/wan.jpg', songNum: 12 }] } },
      { source: 'soda', items: 'not-an-array' },
    ],
    '王菲',
    10,
  );
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].name, '王菲');
  assert.equal(result.items[0].description, '华语歌手');
  assert.equal(result.items[0].trackCount, 320);
  assert.equal(result.items[0].albumCount, 40);
  assert.equal(result.items[0].score, 1255);
  assert.deepEqual(Array.from(result.items[0].sources), ['netease', 'kugou']);
  assert.deepEqual(Array.from(result.failures), [{ source: 'qq', message: 'QQ 上游 502' }]);
  assert.deepEqual(Array.from(result.succeeded), ['netease', 'kugou', 'soda']);
  assert.equal(result.total, 1);
  assert.equal(result.hasMore, false);
});

test('normalizePlaylist：适配多来源字段、创建者对象、标签与缺 id 过滤', () => {
  const netease = M.normalizePlaylist(
    {
      id: 987,
      name: '华语 · 深夜书房',
      coverImgUrl: 'http://img/pl.jpg',
      creator: { nickname: '晚风', userId: 3 },
      description: '适合夜晚的华语歌',
      trackCount: '42',
      playCount: 123456,
      tags: ['华语', '夜晚', '华语'],
      tag: '治愈',
    },
    'netease',
  );
  assert.equal(netease.key, 'netease:987');
  assert.equal(netease.id, '987');
  assert.equal(netease.source, 'netease');
  assert.equal(netease.title, '华语 · 深夜书房');
  assert.equal(netease.cover, 'http://img/pl.jpg');
  assert.equal(netease.creator, '晚风');
  assert.equal(netease.description, '适合夜晚的华语歌');
  assert.equal(netease.trackCount, 42);
  assert.equal(netease.playCount, 123456);
  assert.deepEqual(Array.from(netease.tags), ['华语', '夜晚', '治愈']);

  const qq = M.normalizePlaylist({
    dissid: 456,
    dissname: 'QQ 精选',
    logo: 'http://img/qq.jpg',
    nickname: '音乐馆',
    song_cnt: '18',
    listen_num: 2000,
  }, 'qq');
  assert.equal(qq.key, 'qq:456');
  assert.equal(qq.title, 'QQ 精选');
  assert.equal(qq.cover, 'http://img/qq.jpg');
  assert.equal(qq.creator, '音乐馆');
  assert.equal(qq.trackCount, 18);
  assert.equal(qq.playCount, 2000);
  assert.deepEqual(Array.from(qq.tags), []);
  assert.equal(M.normalizePlaylist({ name: '没有 id' }, 'qq'), null);
  assert.equal(M.normalizePlaylist({ id: '9' }, 'qq'), null, '没有标题无法展示，应过滤');
  assert.equal(M.normalizePlaylist(null), null);
});

test('filterPlaylistPool：按标题/创建者/标签匹配与排序，不返回无关内容或重复项', () => {
  const mk = (source, id, title, extra = {}) => ({
    key: `${source}:${id}`,
    id: String(id),
    source,
    title,
    cover: '',
    creator: '未知创建者',
    description: '',
    trackCount: 10,
    playCount: 0,
    tags: [],
    ...extra,
  });
  const pool = [
    mk('netease', '1', '周杰伦精选', { playCount: 1000 }),
    mk('netease', '2', '周杰伦', { playCount: 1 }),
    mk('qq', '3', '我的周杰伦歌单', { playCount: 99999 }),
    mk('soda', '4', '夜跑电台', { creator: '周杰伦', playCount: 20 }),
    mk('qq', '5', '华语金曲', { tags: ['周杰伦', '怀旧'], playCount: 50 }),
    mk('netease', '6', '爵士周末', { tags: ['爵士'], creator: 'Miles', playCount: 500000 }),
    mk('netease', '1', '周杰伦精选', { playCount: 1000 }),
  ];
  const hits = M.filterPlaylistPool(pool, '周杰伦', 20);
  assert.deepEqual(Array.from(hits, (item) => item.id), ['2', '1', '3', '4', '5']);
  assert.deepEqual(Array.from(M.filterPlaylistPool(pool, 'miles', 20), (item) => item.id), ['6']);
  assert.deepEqual(Array.from(M.filterPlaylistPool(pool, '怀旧', 20), (item) => item.id), ['5']);
  assert.deepEqual(Array.from(M.filterPlaylistPool(pool, '周杰伦', 2), (item) => item.id), ['2', '1']);
  assert.deepEqual(Array.from(M.filterPlaylistPool(pool, '不存在', 20)), []);
  assert.deepEqual(Array.from(M.filterPlaylistPool(pool, '   ', 20)), []);
  assert.deepEqual(Array.from(M.filterPlaylistPool(pool, '爵士', 20), (item) => item.id), ['6'], '只命中标题或标签，不因热度把无关项带出');
});

test('aggregatePlaylistPool / interleaveSongs / errorText：分页无损、按来源交错、错误可展示', () => {
  const item = (id) => ({ key: `s:${id}`, id: String(id), source: 's', title: `t${id}`, cover: '', creator: '', description: '', trackCount: 0, playCount: 0, tags: [] });
  const agg = M.aggregatePlaylistPool([item(1), item(2)], 't', 1);
  assert.equal(agg.items.length, 1);
  assert.equal(agg.total, 1);
  assert.equal(agg.hasMore, false);
  assert.equal(agg.failures.length, 0);

  const merged = M.interleaveSongs([
    { source: 'netease', items: ['n1', 'n2', 'n3'] },
    { source: 'qq', items: ['q1', 'q2'] },
    { source: 'kugou', items: [] },
  ], 2);
  assert.deepEqual(Array.from(merged), ['n1', 'q1', 'n2', 'q2']);
  assert.deepEqual(Array.from(M.interleaveSongs([], 10)), []);

  assert.equal(M.errorText(new Error('  超时  ')), '超时');
  assert.equal(M.errorText('  接口异常 '), '接口异常');
  assert.equal(M.errorText({ message: '无版权' }), '无版权');
  assert.equal(M.errorText({ error: '上游挂了' }), '上游挂了');
  assert.equal(M.errorText({}), '数据源暂时不可用');
  assert.equal(M.errorText(null), '数据源暂时不可用');
});
