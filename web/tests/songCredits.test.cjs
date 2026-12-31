const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createTsLoader } = require('./helpers/pluginTestKit.cjs');
const loader = createTsLoader({ 'web/src/ui/lyricFont.ts': { lyricFontStack: () => 'sans-serif' } });
const ui = name => loader.load('web/src/ui/' + name + '.ts');
const { songWithCredits, songCredit, closingStart, vocalLines } = ui('songCredits');
const line = (text, timeMs, durationMs = 2500, words = []) => ({ text, timeMs, durationMs, words, translation: '' });
const first = line('窗前', 7700);
const last = line('明天', 14700, 4200, [{ text: '明天', startMs: 14700, endMs: 17700 }]);
const song = { trackKey: 'test', title: '海风来信', artist: '林夏', album: '蓝色海岸',
  lines: [first, last], durationMs: 26500, lyricOffsetMs: 0 };
const modes = ['candy','signal','kinetic','huayu','zhiye','zhaixing','moonfall','sandglint','toss','sakura','classroom'];

test('歌曲信息只进入对应舞台，正文、逐字时间和共享文档保持原样', () => {
  const before = JSON.stringify(song);
  for (const mode of modes) {
    const score = songWithCredits(song, mode);
    const a = score.lines.indexOf(first), b = score.lines.indexOf(last);
    assert.ok(a > 0 && b === a + 1, mode);
    const opening = score.lines.slice(0, a), closing = score.lines.slice(b + 1);
    for (const cards of [opening, closing]) {
      const content = cards.map(c => c.text + c.translation).join('');
      for (const value of [song.title, song.artist, song.album]) assert.ok(content.includes(value), mode);
      assert.ok(cards.every(c => c.songCard && c.durationMs > 0), mode);
    }
    assert.equal(opening.at(-1).timeMs + opening.at(-1).durationMs, first.timeMs);
    assert.equal(closing[0].timeMs, 18400);
    assert.equal(closing.at(-1).timeMs + closing.at(-1).durationMs, song.durationMs);
  }
  for (const mode of ['am','off','vinyl']) assert.equal(songWithCredits(song, mode), song);
  assert.equal(JSON.stringify(song), before);
});

test('短前奏、重叠长音和歌词偏移不会抢唱词', () => {
  const fast = { ...song, lines: [line('开口', 450), last], durationMs: 18500 };
  for (const mode of modes) assert.deepEqual(songWithCredits(fast, mode).lines, fast.lines);
  const duet = line('和声', 13000, 1500, [{ text: '和声', startMs: 13000, endMs: 19200 }]);
  assert.equal(closingStart([duet, last], song.durationMs), 19900);
  const shifted = { ...song, lyricOffsetMs: 720 };
  assert.equal(songWithCredits(shifted, 'signal').lines[0].timeMs, 720);
  assert.equal(songWithCredits(shifted, 'zhaixing').lines[0].timeMs, -720);
  const noTime = songWithCredits({ ...song, durationMs: 0 }, 'sakura');
  assert.ok(noTime.lines.every(l => Number.isFinite(l.durationMs)));
});

test('制作信息、空白行和同名专辑不重复，缺少元数据时不造空卡', () => {
  const tagged = { ...song, lines: [line(song.title, 0), line('作词：某人', 1200), first, last, line('混音：某人', 20100)] };
  assert.deepEqual(vocalLines(tagged), song.lines);
  assert.ok(songWithCredits(tagged, 'toss', false).lines.includes(tagged.lines[1]));
  assert.equal(songCredit({ ...song, album: song.title }).byline, song.artist);
  const empty = { ...song, title: '', artist: '', album: '' };
  assert.equal(songWithCredits(empty, 'toss'), empty);
});

test('拼合、文闪和像素旅途沿用自身的版面和出字时间', () => {
  const { buildSpreads, spreadAt } = ui('collage/timeline');
  const settings = ui('flowSettings').normalizeFlowSettings({});
  const plan = buildSpreads(song, settings, 'seed', { step: 0, shown: {} });
  for (const [time, card] of [[3,true],[8,false],[22,true],[3,true]]) assert.equal(plan[spreadAt(plan,time)].card, card);
  const score = ui('letterStage/score').scoreSong(song, [], true, 'split', 3);
  assert.ok(score[0].holdUntil < first.timeMs / 1000);
  assert.equal(score.at(-1).card, true);
  assert.ok(score.at(-1).letters.map(g => g.char).join('').includes(song.album));
  const pixel = ui('pixelScore').plan(song);
  for (const row of [pixel[0], pixel.at(-1)]) {
    assert.equal(row.title, true);
    assert.equal(row.sub, '林夏 · 蓝色海岸');
  }
});

test('失真频道主屏两行、糖果副标题与跃格海报都能从尾奏跳回片头', () => {
  const { signalScore } = ui('signalScore');
  const display = signalScore(songWithCredits(song,'signal'),ui('signalSettings').signalDefaults,true);
  for (const t of [2600,20700,2600]) assert.deepEqual(display(t,0).cue.rows.map(r => r.text), [song.title,'林夏 · 蓝色海岸']);
  const candy = ui('candyScore').score(songWithCredits(song,'candy'));
  assert.equal(candy.length, 4);
  assert.equal(candy.at(-1).translation, '林夏 · 蓝色海岸');
  const posters = ui('kineticScore').compilePosters(songWithCredits(song,'kinetic'));
  assert.equal(posters.length, 6);
});

test('文闪曲目信息在最后一字落位后仍然整行居中', () => {
  const { resolveLyricAnchor, resolveLyricCoverageZoom } = ui('letterStage/camera');
  const glyphs = [100, 400, 700].map((baseX, i) => ({
    baseX, baseY: 225, motion: { startTime: i },
    display: { width: 90, height: 100, scale: { x: 1, y: 1 } },
  }));
  const source = { glyphs, songCard: true };
  const frame = t => resolveLyricAnchor(source, t, 800, 450, { gain: 1, clamp: false });
  assert.deepEqual(frame(4), { x: 0, y: 0 });
  assert.equal(resolveLyricCoverageZoom(source, 0, 800, 450), resolveLyricCoverageZoom(source, 4, 800, 450));
});
