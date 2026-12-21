// Run with: node --test web/tests/artistLinks.test.cjs
// 歌曲多歌手链接 · 纯数据层（web/src/ui/artistLinks.ts）单测。
// 加载方式沿用仓库其它模型测试：typescript.transpileModule 后执行，断言模块无运行时依赖。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

const MODEL_FILE = path.resolve(__dirname, '../src/ui/artistLinks.ts');

function loadModel() {
  const source = fs.readFileSync(MODEL_FILE, 'utf8');
  const js = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const module = { exports: {} };
  const unexpected = [];
  const run = new Function('exports', 'module', 'require', js);
  run(module.exports, module, (id) => {
    unexpected.push(id);
    return {};
  });
  assert.deepEqual(unexpected, [], 'artistLinks 应为纯函数模块，不应在运行时 require 其它模块');
  return module.exports;
}

const M = loadModel();
const names = (raw) => M.splitArtistNames(raw);
const refNames = (input) => M.resolveArtistRefs(input).map((ref) => ref.name);

/* ------------------------------------------------------------------ */
/* 字符串切分                                                          */
/* ------------------------------------------------------------------ */

test('常见分隔符：/ 、 feat. ft. featuring & ; 全都能逐个切分', () => {
  assert.deepEqual(names('周杰伦 / 费玉清'), ['周杰伦', '费玉清']);
  assert.deepEqual(names('周杰伦、费玉清、林俊杰'), ['周杰伦', '费玉清', '林俊杰']);
  assert.deepEqual(names('陈奕迅 feat. 王菲'), ['陈奕迅', '王菲']);
  assert.deepEqual(names('A feat. B'), ['A', 'B']);
  assert.deepEqual(names('A Feat. B'), ['A', 'B']);
  assert.deepEqual(names('A ft. B'), ['A', 'B']);
  assert.deepEqual(names('A FT. B'), ['A', 'B']);
  assert.deepEqual(names('A featuring B'), ['A', 'B']);
  assert.deepEqual(names('A & B'), ['A', 'B']);
  assert.deepEqual(names('A&B'), ['A', 'B']);
  assert.deepEqual(names('A ＆ B'), ['A', 'B']);
  assert.deepEqual(names('A; B'), ['A', 'B']);
  assert.deepEqual(names('A；B'), ['A', 'B']);
  assert.deepEqual(names('A / B / C'), ['A', 'B', 'C']);
});

test('混合分隔符与空白：名字去首尾空白，空片段不产生歌手', () => {
  assert.deepEqual(names('周杰伦 / 费玉清、  林俊杰  & 五月天'), ['周杰伦', '费玉清', '林俊杰', '五月天']);
  assert.deepEqual(names('A feat. B & C'), ['A', 'B', 'C']);
  assert.deepEqual(names('A / B feat. C'), ['A', 'B', 'C']);
  assert.deepEqual(names('  A   /   B  '), ['A', 'B']);
  assert.deepEqual(names('A /  / B'), ['A', 'B'], '连续分隔符不应留下 "/" 碎片');
  assert.deepEqual(names(' / '), []);
  assert.deepEqual(names('A / '), ['A']);
  assert.deepEqual(names('/ B'), ['B']);
});

test('保留原文：歌手片段 + 分隔片段拼接严格等于原始字符串', () => {
  const samples = [
    '周杰伦 / 费玉清',
    '周杰伦、费玉清、林俊杰',
    '陈奕迅 feat. 王菲',
    'A&B',
    'A & B',
    'A  ft.  B ； C',
    '  A / B  ',
    'AC/DC',
    'Guns N\' Roses',
    '周杰伦',
    '   ',
    '/ ',
  ];
  for (const raw of samples) {
    const parts = M.splitArtistText(raw);
    assert.equal(parts.map((part) => part.text).join(''), raw, `拼接应还原原文: ${JSON.stringify(raw)}`);
    const joinedArtists = parts.filter((part) => part.type === 'artist').map((part) => part.text);
    assert.deepEqual(joinedArtists, names(raw));
  }
  const parts = M.splitArtistText('周杰伦 / 费玉清');
  assert.deepEqual(parts, [
    { type: 'artist', text: '周杰伦' },
    { type: 'separator', text: ' / ' },
    { type: 'artist', text: '费玉清' },
  ]);
});

test('保守切分：单个名字里的 /、撇号、点号、连字符、大小写不被误拆', () => {
  assert.deepEqual(names('AC/DC'), ['AC/DC']);
  assert.deepEqual(names('ac/dc'), ['ac/dc']);
  assert.deepEqual(names('Guns N\' Roses'), ['Guns N\' Roses']);
  assert.deepEqual(names('A/B'), ['A/B'], '无空白的斜杠不拆');
  assert.deepEqual(names('A／B'), ['A／B'], '无空白的全角斜杠不拆');
  assert.deepEqual(names('S.H.E'), ['S.H.E']);
  assert.deepEqual(names('P!nk'), ['P!nk']);
  assert.deepEqual(names('A-Lin'), ['A-Lin']);
  assert.deepEqual(names('Tyler, The Creator'), ['Tyler, The Creator']);
  assert.deepEqual(names('Mötley Crüe'), ['Mötley Crüe']);
  assert.deepEqual(names('周杰伦'), ['周杰伦']);
  assert.deepEqual(names('五月天'), ['五月天']);
  assert.deepEqual(names('A feathered B'), ['A feathered B'], 'feat 必须是独立词');
  assert.deepEqual(names('A ftp. B'), ['A ftp. B'], 'ft. 必须是完整缩写');
});

test('& 保护名单：常见带 & 的单个组合整体保留，同时不影响其他组合切分', () => {
  assert.deepEqual(names('Simon & Garfunkel'), ['Simon & Garfunkel']);
  assert.deepEqual(names('simon & garfunkel'), ['simon & garfunkel']);
  assert.deepEqual(names('Hall & Oates'), ['Hall & Oates']);
  assert.deepEqual(names('Hall & Oates、Daryl Hall'), ['Hall & Oates', 'Daryl Hall']);
  assert.deepEqual(names('Simon & Garfunkel feat. X'), ['Simon & Garfunkel', 'X']);
  assert.deepEqual(names('A & Simon & Garfunkel'), ['A', 'Simon & Garfunkel']);
  assert.deepEqual(names('The Mamas & the Papas / Cass Elliot'), ['The Mamas & the Papas', 'Cass Elliot']);
  assert.deepEqual(names('Simon & Garfunkel & Friends'), ['Simon & Garfunkel', 'Friends']);
  assert.deepEqual(names('Earth & Fire'), ['Earth', 'Fire'], '不在保护名单里的 & 仍按常见协作分隔处理');
});

/* ------------------------------------------------------------------ */
/* 数组来源：严格逐个                                                   */
/* ------------------------------------------------------------------ */

test('结构化数组（网易云 ar[]）：严格按数组逐个，带 id / 头像 / source', () => {
  const track = {
    artist: '周杰伦 / 费玉清',
    source: 'netease',
    ar: [
      { id: 6452, name: '周杰伦', picUrl: 'https://img/jay.jpg' },
      { id: 10001, name: '费玉清' },
    ],
  };
  assert.deepEqual(M.resolveArtistRefs(track), [
    { name: '周杰伦', id: '6452', source: 'netease', avatar: 'https://img/jay.jpg' },
    { name: '费玉清', id: '10001', source: 'netease' },
  ]);
});

test('结构化数组（QQ singer[]）：带 mid / 字符串 id，且名字里的 & 或 / 不再二次拆分', () => {
  const track = {
    artist: 'A & B / C',
    source: 'qq',
    singer: [
      { id: 11, mid: 'mid-a', name: 'A & B', picUrl: 'https://img/a.jpg' },
      { id: 12, mid: 'mid-b', name: 'C/D' },
    ],
  };
  assert.deepEqual(M.resolveArtistRefs(track), [
    { name: 'A & B', id: '11', source: 'qq', avatar: 'https://img/a.jpg' },
    { name: 'C/D', id: '12', source: 'qq' },
  ]);
});

test('通用 artists[] / singers[] 与字符串项、数值 id、空项处理', () => {
  assert.deepEqual(M.resolveArtistRefs({ artists: [{ id: 7, name: 'A', source: 'qq' }, 'B', null, { name: '  ' }, { name: 'C' }] }), [
    { name: 'A', id: '7', source: 'qq' },
    { name: 'B' },
    { name: 'C' },
  ]);
  assert.deepEqual(M.resolveArtistRefs({ singers: ['甲', '乙'], source: 'netease' }), [
    { name: '甲', source: 'netease' },
    { name: '乙', source: 'netease' },
  ]);
  // 数组存在但为空：回退字符串切分
  assert.deepEqual(M.resolveArtistRefs({ artist: '甲 / 乙', ar: [], source: 'netease' }), [
    { name: '甲', source: 'netease' },
    { name: '乙', source: 'netease' },
  ]);
  // 首字段为空、次字段有值：用有值的那个
  assert.deepEqual(M.resolveArtistRefs({ artist: '甲', ar: [], singer: [{ id: 1, name: '甲' }, { id: 2, name: '乙' }] }), [
    { name: '甲', id: '1' },
    { name: '乙', id: '2' },
  ]);
});

test('仅字符串来源：曲目级 artistId / artistAvatar / source 只归首位歌手', () => {
  const track = { artist: '甲 feat. 乙', artistId: 99, artistAvatar: 'https://img/a.jpg', source: 'qq' };
  assert.deepEqual(M.resolveArtistRefs(track), [
    { name: '甲', source: 'qq', id: '99', avatar: 'https://img/a.jpg' },
    { name: '乙', source: 'qq' },
  ]);
  // 单个名字时同样带上 id/头像
  assert.deepEqual(M.resolveArtistRefs({ artist: '甲', artistId: 5, source: 'netease' }), [
    { name: '甲', source: 'netease', id: '5' },
  ]);
});

test('空值与异常输入：返回空数组，不抛错', () => {
  for (const input of [null, undefined, '', '   ', '/', '、', {}, { artist: '' }, { artist: '   ' }, { ar: [] }, 42, true]) {
    const refs = M.resolveArtistRefs(input);
    assert.ok(Array.isArray(refs));
    assert.equal(refs.length, 0, `应为空: ${JSON.stringify(input)}`);
  }
  assert.deepEqual(M.resolveArtistRefs(['A / B', { id: 2, name: 'C' }]), [
    { name: 'A / B' },
    { name: 'C', id: '2' },
  ]);
});

/* ------------------------------------------------------------------ */
/* 展示片段                                                            */
/* ------------------------------------------------------------------ */

test('展示片段：字符串来源保留原文、原始分隔符，每个歌手片段带自己的 ArtistRef', () => {
  const raw = '周杰伦  /  费玉清、林俊杰 feat. 五月天 & A&B';
  const display = M.resolveArtistDisplay({ artist: raw, source: 'netease' });
  assert.equal(display.text, raw);
  assert.equal(display.structured, false);
  assert.deepEqual(display.parts.map((part) => part.text).join(''), raw);
  const artists = display.parts.filter((part) => part.type === 'artist');
  assert.deepEqual(artists.map((part) => part.artist.name), ['周杰伦', '费玉清', '林俊杰', '五月天', 'A', 'B']);
  assert.ok(artists.every((part) => part.artist.source === 'netease'));
  // 相邻分隔合并：顿号 + feat 之间的空白也保留在 separator 文本里
  const separators = display.parts.filter((part) => part.type === 'separator').map((part) => part.text);
  assert.ok(separators.includes('  /  '));
  assert.ok(separators.includes('、'));
});

test('展示片段：结构化数组与原文名字一致时沿用原文与分隔符，但 id/头像来自数组', () => {
  const display = M.resolveArtistDisplay({
    artist: '周杰伦 / 费玉清',
    source: 'netease',
    ar: [
      { id: 1, name: '周杰伦', picUrl: 'jay.jpg' },
      { id: 2, name: '费玉清' },
    ],
  });
  assert.equal(display.structured, true);
  assert.equal(display.text, '周杰伦 / 费玉清');
  assert.deepEqual(display.parts, [
    { type: 'artist', text: '周杰伦', artist: { name: '周杰伦', id: '1', source: 'netease', avatar: 'jay.jpg' } },
    { type: 'separator', text: ' / ' },
    { type: 'artist', text: '费玉清', artist: { name: '费玉清', id: '2', source: 'netease' } },
  ]);
});

test('展示片段：结构化名字与原文对不上或只有数组无字符串时，回退为按数组逐字重建', () => {
  const mismatch = M.resolveArtistDisplay({
    artist: '周杰伦、费玉清（合唱版）',
    ar: [{ id: 1, name: '周杰伦' }, { id: 2, name: '费玉清' }],
  });
  assert.equal(mismatch.structured, true);
  assert.equal(mismatch.text, '周杰伦 / 费玉清');
  assert.deepEqual(mismatch.parts.map((part) => part.text), ['周杰伦', ' / ', '费玉清']);
  assert.deepEqual(mismatch.refs.map((ref) => ref.id), ['1', '2']);

  // 数组只有一个名字，但字符串里像有多个：严格按数组，只生成一个按钮
  const single = M.resolveArtistDisplay({ artist: 'A&B', singer: [{ id: 3, name: 'A&B' }] });
  assert.equal(single.text, 'A&B');
  assert.deepEqual(single.parts, [{ type: 'artist', text: 'A&B', artist: { name: 'A&B', id: '3' } }]);

  // 只有数组，没有任何字符串
  const onlyArray = M.resolveArtistDisplay({ ar: [{ name: '甲' }, { name: '乙' }] });
  assert.equal(onlyArray.text, '甲 / 乙');
  assert.deepEqual(onlyArray.parts.filter((part) => part.type === 'artist').map((part) => part.artist.name), ['甲', '乙']);
});

test('展示片段：单个名字原文保持不变（含前后空白之外的原样字符）', () => {
  for (const raw of ['AC/DC', 'Guns N\' Roses', 'Simon & Garfunkel', '周杰伦']) {
    const display = M.resolveArtistDisplay(raw);
    assert.equal(display.text, raw);
    assert.equal(display.refs.length, 1);
    assert.deepEqual(display.parts, [{ type: 'artist', text: raw, artist: { name: raw } }]);
  }
  const spaced = M.resolveArtistDisplay('  周杰伦  ');
  assert.equal(spaced.text, '  周杰伦  ', '带首尾空白的原文也原样保留在展示片段里');
  assert.equal(spaced.refs[0].name, '周杰伦');
});

test('展示片段：空输入与占位文案', () => {
  assert.deepEqual(M.resolveArtistDisplay(null), { refs: [], parts: [], text: '', structured: false });
  assert.deepEqual(M.resolveArtistDisplay(undefined), { refs: [], parts: [], text: '', structured: false });
  assert.deepEqual(M.resolveArtistDisplay(''), { refs: [], parts: [], text: '', structured: false });
  assert.deepEqual(M.resolveArtistDisplay({ artist: '   ' }), {
    refs: [],
    parts: [{ type: 'separator', text: '   ' }],
    text: '   ',
    structured: false,
  });
  const unknown = M.resolveArtistDisplay({ artist: '未知歌手' });
  assert.equal(unknown.text, '未知歌手');
  assert.equal(unknown.refs.length, 1);
  assert.equal(M.isLinkableArtistName('未知歌手'), false);
});

test('isLinkableArtistName：过滤占位与纯分隔符碎片，保留真实名字', () => {
  for (const name of ['未知歌手', '未知艺人', '未知艺术家', 'Various Artists', 'unknown artist', '  ', '', '/', '／', '&', '、', ' / ']) {
    assert.equal(M.isLinkableArtistName(name), false, `不应可点: ${JSON.stringify(name)}`);
  }
  for (const name of ['周杰伦', 'AC/DC', 'Simon & Garfunkel', 'Guns N\' Roses', 'A&B', '!!!', '未知数']) {
    assert.equal(M.isLinkableArtistName(name), true, `应可点: ${JSON.stringify(name)}`);
  }
  assert.equal(M.isLinkableArtistName(42), false);
});

test('artistRefKey：同源同 id 同名稳定，不同来源/无名可区分', () => {
  assert.equal(M.artistRefKey({ name: 'A', source: 'qq', id: '1' }), M.artistRefKey({ name: 'A', source: 'qq', id: '1' }));
  assert.notEqual(M.artistRefKey({ name: 'A', source: 'qq', id: '1' }), M.artistRefKey({ name: 'A', source: 'netease', id: '1' }));
  assert.notEqual(M.artistRefKey({ name: 'A' }), M.artistRefKey({ name: 'B' }));
});

test('结构化数组与展示原文同时存在：逐个用数组，展示保留原文分隔符', () => {
  // 搜索归一化后的曲目：artists[] 提供真实 id，artist 字符串保留原始写法。
  const raw = '林一 / 苏晚、陈默';
  const display = M.resolveArtistDisplay({
    artist: raw,
    artists: [
      { name: '林一', id: '101', source: 'netease' },
      { name: '苏晚', id: '102', source: 'netease' },
      { name: '陈默', id: '103', source: 'netease' },
    ],
  });
  assert.equal(display.text, raw);
  assert.equal(display.structured, true);
  assert.deepEqual(display.refs.map((r) => [r.name, r.id]), [['林一', '101'], ['苏晚', '102'], ['陈默', '103']]);
  assert.deepEqual(display.parts, [
    { type: 'artist', text: '林一', artist: { name: '林一', id: '101', source: 'netease' } },
    { type: 'separator', text: ' / ' },
    { type: 'artist', text: '苏晚', artist: { name: '苏晚', id: '102', source: 'netease' } },
    { type: 'separator', text: '、' },
    { type: 'artist', text: '陈默', artist: { name: '陈默', id: '103', source: 'netease' } },
  ]);
  assert.equal(display.parts.map((p) => p.text).join(''), raw);
  // 其它原始写法（feat./&、名字内含斜杠）同样原样保留。
  const featRaw = '林一 feat. 顾星河 & 周深';
  assert.equal(
    M.resolveArtistDisplay({ artist: featRaw, artists: [{ name: '林一' }, { name: '顾星河' }, { name: '周深' }] }).text,
    featRaw,
  );
  const acdcRaw = '林一 / AC/DC';
  const acdc = M.resolveArtistDisplay({ artist: acdcRaw, artists: [{ name: '林一' }, { name: 'AC/DC' }] });
  assert.equal(acdc.text, acdcRaw);
  assert.deepEqual(acdc.refs.map((r) => r.name), ['林一', 'AC/DC']);
  // 只有数组、没有原文：按数组顺序用 ' / ' 拼接，不丢歌手。
  const arrayOnly = M.resolveArtistDisplay({ artists: [{ name: '甲', id: '1' }, { name: '乙', id: '2' }] });
  assert.equal(arrayOnly.text, '甲 / 乙');
  assert.equal(arrayOnly.structured, true);
});
