const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

function load() {
  const file = path.resolve(__dirname, '../src/ui/playlistIO.ts');
  const source = fs.readFileSync(file, 'utf8');
  const module = { exports: {} };
  vm.runInNewContext(
    ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText,
    { module, exports: module.exports },
    { filename: file },
  );
  return module.exports;
}

const io = load();
const track = (id, title, artist, source = 'netease', extra = {}) => ({
  source, id, title, artist, album: 'Album', durationMs: 215000, cover: '', playable: true, ...extra,
});

test('JSON 导出再导入无损还原曲目', () => {
  const list = [track('1', '光', '甲'), track('2', '夜间飞行', '乙', 'qq', { durationMs: 180500 })];
  const parsed = io.parsePlaylist(io.exportPlaylistJson('夜行', list), 'fallback.json');
  assert.equal(parsed.name, '夜行');
  assert.equal(parsed.entries.length, 2);
  assert.deepEqual(JSON.parse(JSON.stringify(parsed.entries.map((e) => e.track))), list);
});

test('M3U 扩展信息保留平台/ID，普通 M3U 生成搜索条目', () => {
  const rich = io.parsePlaylist(io.exportPlaylistM3u('混合', [track('9', '回声', '丙', 'qq')]), 'x.m3u8');
  assert.equal(rich.name, '混合');
  assert.equal(rich.entries[0].track.source, 'qq');
  assert.equal(rich.entries[0].track.id, '9');

  const plain = io.parsePlaylist('#EXTM3U\n#EXTINF:184,歌手 - 歌名\nhttp://example.invalid/a.mp3\n', '普通歌单.m3u8');
  assert.equal(plain.name, '普通歌单');
  assert.deepEqual(JSON.parse(JSON.stringify(plain.entries[0].query)), { title: '歌名', artist: '歌手', durationMs: 184000 });
});

test('跨平台同歌与同平台重复均判重，不同歌继续追加', () => {
  const old = [track('1', '光 - 现场', '甲')];
  const result = io.mergePlaylist(old, [
    track('1', '光 - 现场', '甲'),
    track('777', '光 现场', '甲', 'qq'),
    track('8', '新歌', '丁', 'qq'),
  ]);
  assert.equal(result.added, 1);
  assert.equal(result.duplicates, 2);
  assert.equal(result.tracks.length, 2);
  assert.equal(result.tracks[1].title, '新歌');
});

test('拒绝空文件和未知类型，单个坏条目不影响其它歌曲', () => {
  assert.throws(() => io.parsePlaylist('   '), /为空/);
  assert.throws(() => io.parsePlaylist('{"kind":"other","tracks":[]}'), /不是 Zilux2/);
  const parsed = io.parsePlaylist(JSON.stringify({ tracks: [null, { source: 'netease', id: '3', title: '好' }, { title: '待搜索', artist: '某人' }] }));
  assert.equal(parsed.entries.length, 2);
  assert.equal(parsed.entries[1].query.title, '待搜索');
});
