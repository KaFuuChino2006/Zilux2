const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createTsLoader, installDom } = require('./helpers/pluginTestKit.cjs');
const { compilePosters, frameAt } = createTsLoader().load('web/src/ui/kineticScore.ts');
const song = (lines) => ({ title: 'Title', artist: 'Artist', lines, durationMs: 12000 });
const line = (text, timeMs, durationMs = 2500, words = []) => ({
  text,
  timeMs,
  durationMs,
  words,
  translation: '',
});

test('kinetic preserves real word timings, punctuation, graphemes and Latin words', () => {
  const words = [
    { text: '风', startMs: 200, endMs: 500 },
    { text: 'GO', startMs: 730, endMs: 1280 },
  ];
  const [p] = compilePosters(song([line('风， GO 👩‍🚀', 0, 1800, words)]));
  assert.deepEqual(
    p.beats.map((b) => b.text),
    ['风', '，', 'GO', '👩‍🚀'],
  );
  assert.deepEqual(p.beats.map((b) => b.at).slice(0, 3), [200, 200, 730]);
  assert.equal(p.beats[2].end, 1280);
  assert.equal(p.beats[2].space, true);
});

test('跃格自动拆词按词组拆成镜头，保留真实字词时间和标点归属', () => {
  const text = '跟着光的方向，直到天亮';
  const words = Array.from(text, (text, i) => ({
    text,
    startMs: 100 + i * 120,
    endMs: 100 + (i + 1) * 120,
  }));
  const songInput = song([line(text, 0, 2600, words), line('结束', 3000)]);
  const posters = compilePosters(songInput, false, 1, 3, 3);
  const shots = posters.slice(0, 2);
  assert.deepEqual(
    shots.map((p) => p.beats.map((b) => b.text).join('')),
    ['跟着光的方向，', '直到天亮'],
  );
  assert.deepEqual(
    posters.slice(0, 2).flatMap((p) => p.beats.map((b) => b.text)),
    ['跟着', '光', '的', '方向，', '直到', '天亮'],
  );
  assert.deepEqual(shots.map((p) => p.beats.length), [4, 2]);
  assert.ok(shots.every((p) => p.timed));
  assert.equal(shots[0].beats[0].at, 100);
  assert.equal(shots[0].beats[0].end, 340);
  assert.equal(shots[0].start, 0);
  assert.equal(shots[0].end, 940);
  assert.equal(shots[1].start, 940);
  assert.equal(shots[1].end, 3000);
  for (const shot of shots) {
    assert.equal(shot.entrances.length, shot.beats.length);
    assert.ok(shot.entrances.every((at, i) => Number.isFinite(at) && at <= shot.beats[i].at));
  }
  assert.equal(frameAt(posters, shots[1].start, true).b, shots[1]);
  // 每镜词数设为 1 时仍可回到一词一镜头。
  const perWord = compilePosters(songInput, false, 1, 3, 1);
  assert.deepEqual(
    perWord.slice(0, 6).map((p) => p.beats[0].text),
    ['跟着', '光', '的', '方向，', '直到', '天亮'],
  );
  assert.ok(perWord.slice(0, 6).every((p) => p.beats.length === 1));
});

test('跃格自动拆词保留英文、空格和表情，并按颗粒度均衡拆分长词', () => {
  const text = '风， GO 👩‍🚀 时光倒流';
  const posters = compilePosters(song([line(text, 0, 2600)]), false, 1, 3, 1);
  assert.deepEqual(posters.map((p) => p.beats[0].text), ['风，', 'GO', '👩‍🚀', '时光', '倒流']);
  assert.deepEqual(posters.map((p) => p.beats[0].space), [false, true, true, true, false]);
  const loose = compilePosters(song([line(text, 0, 2600)]), false, 1, 4, 1);
  assert.deepEqual(loose.map((p) => p.beats[0].text), ['风，', 'GO', '👩‍🚀', '时光倒流']);
  const [plain] = compilePosters(song([line('风， GO', 0, 1800)]));
  assert.deepEqual(plain.beats.map((b) => b.text), ['风', '，', 'GO']);
});

test('跃格自动拆词按语言分词，韩语、日语等整词可分组镜头也可逐词成镜', () => {
  const cases = [
    ['안녕하세요 세상아 반가워요', ['안녕하세요', '세상아', '반가워요']],
    ['사랑해, 너를 언제나!', ['사랑해,', '너를', '언제나!']],
    ['ありがとう 心臓に 届け', ['ありがとう', '心臓', 'に', '届け']],
    ['君のことが好きです', ['君', 'の', 'こと', 'が', '好き', 'です']],
    ["Start Me Up don't stop", ['Start', 'Me', 'Up', "don't", 'stop']],
    ['สวัสดีครับ ยินดีต้อนรับ', ['สวัสดี', 'ครับ', 'ยินดี', 'ต้อนรับ']],
    ['Привет, мир как дела!', ['Привет,', 'мир', 'как', 'дела!']],
    ['مرحبا بكم في عالمنا', ['مرحبا', 'بكم', 'في', 'عالمنا']],
  ];
  for (const [text, expected] of cases) {
    const posters = compilePosters(song([line(text, 0, 3200)]), false, 1, 3, 1);
    assert.deepEqual(posters.map((p) => p.beats.map((b) => b.text).join('')), expected, text);
    assert.ok(posters.every((p) => p.beats.length === 1), text);
  }
  // 默认每镜约 3 个词：韩语 3 词合成一个镜头，日语 4 词拆成两个镜头。
  const koGrouped = compilePosters(song([line('안녕하세요 세상아 반가워요', 0, 3200)]), false, 1, 3, 3);
  assert.equal(koGrouped.length, 1);
  assert.deepEqual(koGrouped[0].beats.map((b) => b.text), ['안녕하세요', '세상아', '반가워요']);
  assert.deepEqual(koGrouped[0].beats.map((b) => b.space), [false, true, true]);
  const jaGrouped = compilePosters(song([line('ありがとう 心臓に 届け', 0, 3200)]), false, 1, 3, 3);
  assert.equal(jaGrouped.length, 2);
  assert.deepEqual(
    jaGrouped.flatMap((p) => p.beats.map((b) => b.text)),
    ['ありがとう', '心臓', 'に', '届け'],
  );
  const enGrouped = compilePosters(song([line("Start Me Up don't stop", 0, 3200)]), false, 1, 3, 3);
  assert.equal(enGrouped.length, 2);
  assert.deepEqual(
    enGrouped.map((p) => p.beats.map((b) => b.text)),
    [['Start', 'Me', 'Up'], ["don't", 'stop']],
  );
  // 拆词颗粒只拆分中文长词；把颗粒调到 1 时，韩语和日语词语仍保持完整。
  const ko = compilePosters(song([line('안녕하세요 세상아', 0, 2500)]), false, 1, 1, 1);
  assert.deepEqual(ko.map((p) => p.beats[0].text), ['안녕하세요', '세상아']);
  const ja = compilePosters(song([line('ありがとう 心臓に', 0, 2500)]), false, 1, 1, 1);
  assert.deepEqual(ja.map((p) => p.beats[0].text), ['ありがとう', '心臓', 'に']);
  const zh = compilePosters(song([line('时光倒流', 0, 2500)]), false, 1, 4, 1);
  assert.deepEqual(zh.map((p) => p.beats[0].text), ['时光倒流']);
});

test('跃格拆词设置独立持久化并支持超出滑块范围的手动输入', () => {
  const dom = installDom();
  try {
    const settings = createTsLoader().load('web/src/ui/kineticSettings.ts');
    assert.equal(settings.kineticDefaults.wordSplit, 1);
    assert.equal(settings.kineticDefaults.wordChunk, 3);
    assert.equal(settings.kineticDefaults.wordGroup, 3);
    assert.equal(settings.kineticDefaults.routeMix, 0);
    assert.equal(settings.kineticDefaults.routeMixMask, 0);
    assert.equal('wordGap' in settings.kineticDefaults, false);
    localStorage.setItem(
      settings.kineticKey,
      JSON.stringify({ wordSplit: 0, wordChunk: 2, wordGroup: 4, routeMix: 1, routeMixMask: 12345 }),
    );
    const tuned = settings.kineticSettings();
    assert.equal(tuned.wordSplit, 0);
    assert.equal(tuned.wordChunk, 2);
    assert.equal(tuned.wordGroup, 4);
    assert.equal(tuned.routeMix, 1);
    assert.equal(tuned.routeMixMask, 12345);
    localStorage.setItem(
      settings.kineticKey,
      '{"wordSplit":9,"wordChunk":0,"wordGroup":0,"routeMix":9,"routeMixMask":-5}',
    );
    const cleaned = settings.kineticSettings();
    assert.equal(cleaned.wordSplit, 1);
    assert.equal(cleaned.wordChunk, 3);
    assert.equal(cleaned.wordGroup, 3);
    assert.equal(cleaned.routeMix, 0);
    assert.equal(cleaned.routeMixMask, 0);
    localStorage.setItem(settings.kineticKey, '{"wordSplit":1,"wordChunk":12,"wordGroup":20}');
    const extreme = settings.kineticSettings();
    assert.equal(extreme.wordChunk, 12);
    assert.equal(extreme.wordGroup, 20);
  } finally {
    dom.cleanup();
  }
});

test('跃格拆词镜头按词组切分时间轴，普通歌词生效且曲目信息卡保持整卡', () => {
  const dom = installDom();
  try {
    const loader = createTsLoader();
    const { compose } = loader.load('web/src/ui/kineticLayout.ts');
    const { kineticDefaults } = loader.load('web/src/ui/kineticSettings.ts');
    const { planRoutes } = loader.load('web/src/ui/kineticRoutes.ts');
    const text = '跟着光的方向';
    const words = Array.from(text, (text, i) => ({
      text, startMs: 100 + i * 200, endMs: 300 + i * 200,
    }));
    const songInput = song([line(text, 0, 2600, words), line('结束', 3000)]);
    const posters = compilePosters(songInput, false, 1, 3, 1);
    const shots = posters.slice(0, 4);
    assert.deepEqual(shots.map((p) => p.beats[0].text), ['跟着', '光', '的', '方向']);
    assert.deepEqual(shots.map((p) => [p.start, p.end]), [[0, 500], [500, 700], [700, 900], [900, 3000]]);
    assert.ok(shots.every((p) => p.beats.length === 1));
    const g = {
      font: '',
      measureText: (text) => {
        const width = [...text].length * 160;
        return {
          width,
          actualBoundingBoxLeft: 0,
          actualBoundingBoxRight: width,
          actualBoundingBoxAscent: 120,
          actualBoundingBoxDescent: 20,
        };
      },
    };
    for (const shape of [0, 30, 31, 34, 39]) {
      for (const shot of shots) {
        const layout = compose(g, shot, 1600, 1000, { ...kineticDefaults, layout: shape + 1 });
        assert.equal(
          layout.groups.flatMap((row) => row.cells).map((c) => c.text).join(''),
          shot.beats[0].text,
        );
      }
    }
    const grouped = compilePosters(songInput, false, 1, 3, 3);
    assert.equal(grouped.slice(0, 2).length, 2);
    assert.deepEqual(
      grouped.slice(0, 2).flatMap((p) => p.beats.map((b) => b.text)),
      ['跟着', '光', '的', '方向'],
    );
    assert.ok(grouped.slice(0, 2).some((p) => p.beats.length > 1));
    assert.equal(planRoutes(grouped, 0).length, grouped.length - 1);
    const card = {
      ...line('Artist Name', 0, 2500),
      songCard: true,
      words: [{ text: 'Artist Name', startMs: 0, endMs: 1200 }],
    };
    const cards = compilePosters(song([card]), false, 1, 3);
    assert.equal(cards.length, 1);
    assert.deepEqual(cards[0].beats.map((b) => b.text), ['Artist', 'Name']);
  } finally {
    dom.cleanup();
  }
});

test('新增 8 套编排机制保持旧编号并覆盖完整绘制路径', () => {
  const dom = installDom();
  try {
    const loader = createTsLoader();
    const { designs } = loader.load('web/src/ui/kineticDesigns.ts');
    const { compose } = loader.load('web/src/ui/kineticLayout.ts');
    const { editorialRow, editorialPrint } = loader.load('web/src/ui/kineticEditorial.ts');
    const { kineticDefaults } = loader.load('web/src/ui/kineticSettings.ts');
    assert.equal(designs.length, 48);
    assert.equal(designs[30].name, '漫画分镜');
    assert.equal(designs[39].name, '巨字压轴');
    assert.deepEqual(
      designs.slice(40).map((design) => design.name),
      ['字阶标本', '节拍字谱', '切片字带', '轴测字梁', '回字回廊', '模数切格', '挤出活字', '齐边字墙'],
    );
    const colors = ['#f7d64a', '#f5533d', '#fff7e9', '#a32b42'];
    const target = {
      font: '', fillStyle: '', strokeStyle: '', lineWidth: 1, lineJoin: '', lineCap: '', globalAlpha: 1,
    };
    const g = new Proxy(target, {
      get(object, key) {
        if (key in object) return object[key];
        if (key === 'measureText') return (text) => {
          const width = [...text].length * 160;
          return {
            width, actualBoundingBoxLeft: 0, actualBoundingBoxRight: width,
            actualBoundingBoxAscent: 120, actualBoundingBoxDescent: 20,
          };
        };
        if (key === 'createLinearGradient' || key === 'createRadialGradient') return () => ({ addColorStop() {} });
        return () => {};
      },
      set(object, key, value) { object[key] = value; return true; },
    });
    const kinds = {
      40: 'specimen', 41: 'score', 42: 'slice', 43: 'iso',
      44: 'perimeter', 45: 'grid', 46: 'extrude', 47: 'wall',
    };
    for (const shape of [40, 41, 42, 43, 44, 45, 46, 47]) {
      for (const count of [1, 3, 6]) {
        const beats = ['跟', '着', '光', '的', '方', '向'].slice(0, count).map((text, index) => ({
          text, space: false, joined: false, at: index * 300, end: index * 300 + 280, word: index,
        }));
        const poster = {
          start: 0, end: count * 360, beats, subtitle: '', design: shape, color: 0,
          entrances: beats.map((_, index) => index * 80), timed: true,
        };
        const layout = compose(g, poster, 1600, 1000, { ...kineticDefaults, layout: shape + 1 });
        assert.equal(
          layout.groups.flatMap((row) => row.cells).map((cell) => cell.text).join(''),
          beats.map((beat) => beat.text).join(''),
        );
        assert.ok(layout.groups.every((row) => row.motif?.kind === kinds[shape]), `${shape} motif`);
        assert.ok(layout.groups.every((row) => Number.isFinite(row.x) && Number.isFinite(row.y)), `${shape} group`);
        for (const row of layout.groups) {
          assert.ok(row.cells.every((cell) => Number.isFinite(cell.x) && Number.isFinite(cell.y)
            && Number.isFinite(cell.size) && Number.isFinite(cell.tilt)), `${shape} cell`);
          editorialRow(g, row, row.cells[0].index, shape, colors, 0.8);
        }
        if (shape === 40 && count === 6) {
          const sizes = layout.groups.map((row) => row.size);
          assert.ok(Math.max(...sizes) / Math.min(...sizes) > 1.45, 'specimen creates a real scale hierarchy');
        }
        if (shape === 43 && count > 1) {
          assert.ok(layout.groups.some((row) => row.motif.kind === 'iso' && Math.abs(row.motif.angle) > 0.1));
          assert.ok(layout.groups.some((row) => row.cells.some((cell) => Math.abs(cell.tilt) > 0.1)));
        }
        if (shape === 44 && count === 3) {
          assert.ok(layout.groups.some((row) => row.custom));
          assert.ok(layout.groups.some((row) => row.cells.some((cell) => Math.abs(cell.tilt) > 1.4)));
        }
        for (const layer of [0, 1]) editorialPrint(g, layer, layout, colors, 800, 500, 60, 1.4, (u) => u);
      }
    }
  } finally {
    dom.cleanup();
  }
});

test('kinetic splits long lines without losing words and restores the same frame after seeking', () => {
  const text = '跟着光的方向，越过每一道缝隙，直到天空慢慢亮起来。';
  const posters = compilePosters(song([line(text, 0, 6500), line('再见', 7000)]));
  assert.ok(posters.length >= 3);
  assert.equal(
    posters
      .flatMap((p) => p.beats)
      .map((b) => b.text)
      .join(''),
    text + '再见',
  );
  const t = posters[1].start;
  const f = frameAt(posters, t, true);
  assert.equal(f.b, posters[1]);
  assert.equal(frameAt(posters, t, false).a, posters[1]);
  frameAt(posters, 10000, true);
  assert.deepEqual(frameAt(posters, t, true), f);
});
test('kinetic handles an instrumental, lead-in, simultaneous lines and quick cuts', () => {
  assert.equal(compilePosters(song([]))[0].subtitle, 'Artist');
  const frames = compilePosters(song([line('左', 2200), line('右', 2200), line('上', 2520), line('下', 2840)]));
  assert.equal(frames.length, 4);
  assert.equal(frames[1].beats.length, 2);
  for (const t of [2360, 2680]) assert.ok(frameAt(frames, t, true).b);
});
test('kinetic mode and settings persist independently of the other plugins', () => {
  const dom = installDom();
  try {
    const loader = createTsLoader();
    const mode = loader.load('web/src/ui/lyricStage.ts');
    const settings = loader.load('web/src/ui/kineticSettings.ts');
    mode.setLumiereMode('kinetic');
    mode.reloadLumiereMode();
    assert.equal(mode.lumiereMode(), 'kinetic');
    localStorage.setItem('zilux2.candy', '{"motion":11}');
    assert.deepEqual(settings.kineticSettings(), settings.kineticDefaults);
    localStorage.setItem(
      settings.kineticKey,
      '{"motion":999,"layout":-1,"size":null,"stagger":-77.4,"spring":960.5,"softness":0}',
    );
    const x = settings.kineticSettings();
    assert.equal(x.motion, 999);
    assert.equal(x.layout, 0);
    assert.equal(x.size, 100);
    assert.equal(x.stagger, -77.4);
    assert.equal(x.spring, 960.5);
    assert.equal(x.softness, settings.kineticDefaults.softness);
    assert.equal(localStorage.getItem('zilux2.candy'), '{"motion":11}');
  } finally {
    dom.cleanup();
  }
});

test('跃格印刷与画质沿用文闪的默认观感并独立持久化', () => {
  const dom = installDom();
  try {
    const loader = createTsLoader();
    const settings = loader.load('web/src/ui/kineticSettings.ts');
    const flash = loader.load('web/src/ui/wenflashSettings.ts').defaultWenflashSettings();
    for (const key of ['lensDistortion', 'rgbShift', 'grain', 'contrast', 'vignette']) {
      assert.equal(settings.kineticDefaults[key], flash[key], key);
    }
    localStorage.setItem(
      settings.kineticKey,
      '{"lensDistortion":-1.25,"rgbShift":0.35,"grain":0.4,"contrast":0.2,"vignette":1.1}',
    );
    assert.deepEqual(
      (({ lensDistortion, rgbShift, grain, contrast, vignette }) => ({
        lensDistortion, rgbShift, grain, contrast, vignette,
      }))(settings.kineticSettings()),
      { lensDistortion: -1.25, rgbShift: 0.35, grain: 0.4, contrast: 0.2, vignette: 1.1 },
    );
    localStorage.setItem(settings.kineticKey, '{"rgbShift":-2,"grain":-3,"contrast":null,"vignette":4}');
    const sanitized = settings.kineticSettings();
    assert.equal(sanitized.rgbShift, 0);
    assert.equal(sanitized.grain, 0);
    assert.equal(sanitized.contrast, settings.kineticDefaults.contrast);
    assert.equal(sanitized.vignette, 4, '跃格仍允许手动输入超出滑块的数值');
  } finally {
    dom.cleanup();
  }
});

test('print shader inputs are clamped to the same safe spans as 文闪', () => {
  const { kineticPrintUniforms, lensLabel } = createTsLoader().load('web/src/ui/kineticPost.ts');
  assert.deepEqual(
    kineticPrintUniforms({ lensDistortion: -9, rgbShift: 3, grain: -2, contrast: 5, vignette: 8 }),
    { lensDistortion: -2, rgbShift: 1, grain: 0, contrast: 1, vignette: 2 },
  );
  assert.deepEqual(
    kineticPrintUniforms({ lensDistortion: NaN, rgbShift: Infinity, grain: undefined }),
    { lensDistortion: 0, rgbShift: 0, grain: 0, contrast: 0, vignette: 0 },
  );
  assert.equal(lensLabel(0), '平面');
  assert.match(lensLabel(0.75), /凹入/);
  assert.match(lensLabel(-0.75), /凸出/);
});

test('entrances vary across repeated lines, finish in the lyric interval and survive a seek', () => {
  const lyrics = song(Array.from({ length: 14 }, (_, i) => line('在圆心再次相遇', i * 1800, 1720)));
  const posters = compilePosters(lyrics);
  assert.deepEqual(posters, compilePosters(lyrics));
  assert.equal(new Set(posters.map((p) => p.design)).size, 14);
  const variants = new Set();
  for (const p of posters) {
    const times = p.entrances;
    assert.equal(new Set(times).size, p.beats.length);
    assert.ok(Math.max(...times) < p.start + 1720 - 310);
    assert.ok(Math.max(...times) > p.start + 750);
    variants.add(
      times
        .map((_, i) => i)
        .sort((a, b) => times[a] - times[b])
        .join(','),
    );
  }
  assert.ok(variants.size >= 4);
});

test('shuffled words stay in their original position and appear by their real attack', () => {
  for (const duration of [280, 1450, 4000]) {
    const text = '向左转半圈';
    const step = duration / text.length;
    const words = Array.from(text, (text, i) => ({ text, startMs: i * step, endMs: (i + 1) * step }));
    const [p] = compilePosters(song([line(text, 0, duration, words), line('结束', duration)]));
    assert.equal(p.beats.map((b) => b.text).join(''), text);
    assert.deepEqual(
      p.beats.map((b) => b.at),
      words.map((w) => w.startMs),
    );
    assert.ok(p.entrances.every((at, i) => at <= words[i].startMs));
    assert.ok(p.entrances.some((t, i) => i && t < p.entrances[i - 1]));
    assert.ok(Math.max(...p.entrances) < duration);
  }
});

test('independent camera channels meet at the edges and the letters squash, stretch and settle', () => {
  const { cutMotion, pop, flight } = createTsLoader().load('web/src/ui/kineticMotion.ts');
  for (const p of [0, 1]) {
    const f = cutMotion(p, 930, 8);
    assert.ok(Math.abs(f.slide - p) < 1e-8);
    assert.ok(Math.abs(f.zoom - p) < 1e-8);
    for (const x of [f.lift, f.twist, f.trail]) assert.ok(Math.abs(x) < 1e-8);
  }
  const f = cutMotion(0.5, 930, 6);
  assert.notEqual(f.zoom, f.slide);
  assert.notEqual(f.twist, f.lift);

  const { kineticDefaults: o } = createTsLoader().load('web/src/ui/kineticSettings.ts');
  assert.equal(pop(0, -120, 2000, o).x, 0);
  assert.ok(pop(1400, -42, 2000, o).y < 1);
  assert.ok(pop(1400, 123, 2000, o).y > 1.09);
  assert.ok(pop(1400, 335, 2000, o).y < 1);
  assert.ok(Math.abs(pop(2400, 2200, 3000, o).y - 1) < 0.0001);
  assert.ok(pop(146, 0, 2100, { ...o, softness: 200 }).y < pop(146, 0, 2100, o).y);
  const at = (t) => flight(t / 7300, t, 1600, 900, o, 1, 0);
  for (let i = 0; i < 8000; i += 50) assert.notDeepEqual(at(i), at(i + 50));
});
test('the flight covers the entire lyric, with a continuous position and slope even between unequal lines', () => {
  const score = compilePosters(song([line('零', 0), line('一', 950), line('二', 6950), line('三', 7320)]));
  const at = (t) => frameAt(score, t, true);
  for (let i = 950; i <= 7320; i += 27) {
    assert.ok(at(i).b);
    assert.ok(at(i + 1).position > at(i).position);
  }
  for (const t of [950, 6950, 7320]) {
    const v0 = at(t).position - at(t - 0.01).position;
    const v1 = at(t + 0.01).position - at(t).position;
    assert.ok(Math.abs(v0 - v1) < 1e-8);
    assert.ok(v0 > 0);
  }
  assert.equal(at(3950).window > 2500, true);
  assert.equal(frameAt(score, 3950, false).b, null);
});

test('a long song rotates through every camera route, including the new gestures', () => {
  const routes = createTsLoader().load('web/src/ui/kineticRoutes.ts');
  const names = routes.cameraRoutes.map((route) => route[0]);
  for (const added of ['flip', 'barrel', 'pulse', 'spiral', 'zigzag', 'hop', 'wave', 'drift'])
    assert.ok(names.includes(added), added);
  assert.ok(names.length >= 23);
  // Appending must keep every stored menu index from older versions working.
  assert.deepEqual(names.slice(0, 15), [
    'auto', 'pull', 'push', 'cross', 'row', 'rise', 'drop', 'arch', 'slalom', 'corner',
    'pivot', 'whip', 'overview', 'portal', 'fold',
  ]);
  const texts = ['在圆心再次相遇', '向左转半圈', '跟着光的方向', '把这一秒拉长', '跳过每一道缝隙'];
  const posters = compilePosters(song(Array.from({ length: 160 }, (_, i) => line(texts[i % texts.length], i * 3000, 2800))));
  const planned = new Set(routes.planRoutes(posters, 0));
  assert.equal(planned.size, names.length - 1);
});

test('all camera routes leave and enter exactly upright and keep distinct mid-flight motion', () => {
  const loader = createTsLoader();
  const { cameraRoutes } = loader.load('web/src/ui/kineticRoutes.ts');
  const { cutMotion, transfer } = loader.load('web/src/ui/kineticMotion.ts');
  const { kineticDefaults: o } = loader.load('web/src/ui/kineticSettings.ts');
  const from = { x: 12, y: -7, distance: 1450, roll: 0.03, originX: 0, originY: 0 };
  const to = { x: -8, y: 5, distance: 1450, roll: -0.02, originX: 0, originY: 0 };
  const reading = { x: 1, y: 0, push: 1, startX: 0, startY: 0, endX: 0, endY: 0 };
  const mid = new Set();
  for (const [key] of cameraRoutes) {
    if (key === 'auto') continue;
    for (const edge of [0, 1]) {
      const view = edge ? 'to' : 'from';
      const path = transfer(from, to, cutMotion(edge, 900, 7, o.focus, o.brakeFocus), key, 1600, 900, o, 1, 0, reading);
      const actual = path[view], expected = edge ? to : from;
      assert.ok(Math.abs(actual.x - expected.x) < 1e-6, key + ' x ' + edge);
      assert.ok(Math.abs(actual.y - expected.y) < 1e-6, key + ' y ' + edge);
      assert.ok(Math.abs(actual.distance - expected.distance) < 1e-6, key + ' distance ' + edge);
      const turns = Math.round((actual.roll - expected.roll) / (Math.PI * 2));
      assert.ok(Math.abs(actual.roll - expected.roll - turns * Math.PI * 2) < 1e-6, key + ' roll ' + edge);
      assert.ok(Math.abs(actual.originX) + Math.abs(actual.originY) < 1e-6, key + ' origin ' + edge);
      assert.ok(Math.abs(actual.yaw || 0) < 1e-6, key + ' yaw ' + edge);
    }
    const path = transfer(from, to, cutMotion(0.5, 900, 7, o.focus, o.brakeFocus), key, 1600, 900, o, 1, 0, reading);
    for (const value of [path.to.x, path.to.y, path.to.distance, path.to.roll, path.to.yaw || 0])
      assert.ok(Number.isFinite(value), key + ' finite');
    mid.add([path.to.x, path.to.y, path.to.distance, path.to.roll, path.to.yaw || 0, path.to.originX, path.to.originY]
      .map((value) => Math.round(value * 100)).join('/'));
  }
  assert.equal(mid.size, cameraRoutes.length - 1);
});

test('新增的上下左右移动路线沿对应方向直线平移', () => {
  const loader = createTsLoader();
  const { cutMotion, transfer } = loader.load('web/src/ui/kineticMotion.ts');
  const { kineticDefaults: o } = loader.load('web/src/ui/kineticSettings.ts');
  const from = { x: 0, y: 0, distance: 1450, roll: 0, originX: 0, originY: 0 };
  const to = { ...from };
  const reading = { x: 1, y: 0, push: 1, startX: 0, startY: 0, endX: 0, endY: 0 };
  const motion = cutMotion(0.5, 900, 7, o.focus, o.brakeFocus);
  const dirs = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] };
  for (const [route, [x, y]] of Object.entries(dirs)) {
    const path = transfer(from, to, motion, route, 1600, 1000, o, 1, 0, reading);
    const along = path.to.originX * x + path.to.originY * y;
    const side = path.to.originX * -y + path.to.originY * x;
    assert.ok(along > 50, route + ' moves in its direction');
    assert.ok(Math.abs(side) < 1e-6, route + ' stays on one axis');
    assert.ok(Math.abs(path.to.distance - 1450) < 1e-6, route + ' does not dolly by default');
    assert.ok(Math.abs(path.to.roll) < 1e-9, route + ' does not roll by default');
  }
  const base = transfer(from, to, motion, 'up', 1600, 1000, o, 1, 0, reading);
  const half = transfer(from, to, motion, 'up', 1600, 1000, { ...o, plainDistance: 50 }, 1, 0, reading);
  assert.ok(Math.abs(half.to.originY) < Math.abs(base.to.originY));
  const tilted = transfer(from, to, motion, 'up', 1600, 1000, { ...o, plainRoll: 100 }, 1, 0, reading);
  assert.ok(Math.abs(tilted.to.roll) > 1e-4);
});

test('多选运镜只在勾选的路线池里自由组合，单条路线也可固定', () => {
  const loader = createTsLoader();
  const { cameraRoutes, planRoutes } = loader.load('web/src/ui/kineticRoutes.ts');
  const { compilePosters } = loader.load('web/src/ui/kineticScore.ts');
  const texts = ['在圆心再次相遇', '向左转半圈', '跟着光的方向', '把这一秒拉长', '跳过每一道缝隙'];
  const song = {
    title: 'Title', artist: 'Artist', durationMs: 240000,
    lines: texts.map((text, i) => ({ text, timeMs: i * 3000, durationMs: 2800, words: [], translation: '' })),
  };
  const posters = compilePosters(song, false, 1, 3, 3);
  const bitOf = (key) => 1 << (cameraRoutes.findIndex(([item]) => item === key) - 1);
  const pool = ['up', 'left', 'pull', 'flip'];
  const mask = pool.reduce((value, key) => value | bitOf(key), 0);
  const planned = planRoutes(posters, 0, mask);
  assert.equal(planned.length, posters.length - 1);
  assert.ok(planned.every((route) => pool.includes(route)));
  assert.equal(new Set(planned).size, pool.length);
  const single = planRoutes(posters, 0, bitOf('down'));
  assert.equal(single.length, posters.length - 1);
  assert.ok(single.every((route) => route === 'down'));
});

test('accent glyphs bounce harder while every landing keeps a soft overshoot', () => {
  const loader = createTsLoader();
  const { bounceAccent, letterMotion, rowSway } = loader.load('web/src/ui/kineticMotion.ts');
  const { kineticDefaults: o } = loader.load('web/src/ui/kineticSettings.ts');
  assert.deepEqual(Array.from({ length: 10 }, (_, i) => i).filter((i) => bounceAccent(i, 3, '字')), [0, 3, 6, 9]);
  assert.equal(bounceAccent(0, 3, '，'), false);
  assert.equal(Array.from({ length: 10 }, (_, i) => i).filter((i) => bounceAccent(i, 0, '字')).length, 0);
  assert.equal(Array.from({ length: 10 }, (_, i) => i).filter((i) => bounceAccent(i, 1, '字')).length, 10);
  const springy = letterMotion(280, 2200, o, 0, 2, 1, 0, 8, 2, 0, true);
  const calm = letterMotion(280, 2200, o, 0, 2, 1, 0, 8, 2, 0, false);
  assert.ok(springy.y > 1.1);
  assert.ok(calm.y > 1.015 && calm.y < 1.08, 'intermediate glyphs keep a small overshoot');
  assert.ok(calm.y < springy.y);
  const still = letterMotion(280, 2200, { ...o, landing: 0 }, 0, 2, 1, 0, 8, 2, 0, false);
  assert.ok(still.y <= 1.001, 'landing 0 returns to an exact stop');
  const gentle = rowSway(120, 393, o);
  const stronger = rowSway(120, 393, { ...o, landing: 60 });
  assert.ok(gentle < 0, 'the row passes the target before returning');
  assert.ok(Math.abs(stronger) > Math.abs(gentle));
  assert.equal(rowSway(600, 393, o), 0, 'the overshoot ends smoothly at rest');
  assert.equal(rowSway(120, 393, { ...o, landing: 0 }), 0);
});

test('bounce spacing persists with zero and large typed intervals', () => {
  const dom = installDom();
  try {
    const settings = createTsLoader().load('web/src/ui/kineticSettings.ts');
    assert.equal(settings.kineticDefaults.bounceEvery, 3);
    localStorage.setItem(settings.kineticKey, '{"bounceEvery":0}');
    assert.equal(settings.kineticSettings().bounceEvery, 0);
    localStorage.setItem(settings.kineticKey, '{"bounceEvery":24}');
    assert.equal(settings.kineticSettings().bounceEvery, 24);
    localStorage.setItem(settings.kineticKey, '{"bounceEvery":-2}');
    assert.equal(settings.kineticSettings().bounceEvery, 0);
    localStorage.setItem(settings.kineticKey, '{"landing":0,"palette":9,"hopCount":7,"pulseDepth":240}');
    const tuned = settings.kineticSettings();
    assert.equal(tuned.landing, 0);
    assert.equal(tuned.palette, 9);
    assert.equal(tuned.hopCount, 7);
    assert.equal(tuned.pulseDepth, 240);
    localStorage.setItem(settings.kineticKey, '{"palette":10}');
    assert.equal(settings.kineticSettings().palette, 0);
  } finally {
    dom.cleanup();
  }
});

test('every camera route exposes persisted tuning without changing the others', () => {
  const loader = createTsLoader();
  const { cameraRoutes, railAlong, railBend } = loader.load('web/src/ui/kineticRoutes.ts');
  const { routeControlSpecs, routePanels, routeDefaults, routeRanges } = loader.load('web/src/ui/kineticRouteSettings.ts');
  const { kineticDefaults, kineticRanges } = loader.load('web/src/ui/kineticSettings.ts');
  const { cutMotion, transfer } = loader.load('web/src/ui/kineticMotion.ts');
  assert.deepEqual(routeDefaults, Object.fromEntries(
    Object.entries(routeControlSpecs).map(([key, spec]) => [key, spec.default]),
  ));
  for (const [key, value] of Object.entries(routeDefaults)) {
    assert.equal(kineticDefaults[key], value, key + ' default');
    assert.deepEqual(kineticRanges[key], routeRanges[key], key + ' range');
  }
  for (const [route] of cameraRoutes) {
    if (route === 'auto') continue;
    assert.ok(routePanels[route].length >= 2, route + ' controls');
    for (const key of routePanels[route]) {
      assert.ok(key in routeControlSpecs, route + '.' + key);
      assert.ok(Number.isFinite(kineticDefaults[key]), route + '.' + key + ' default');
    }
  }
  // Shape tuning reaches both the camera and the printed bridge.
  assert.equal(railBend('arch', 0.5, { ...kineticDefaults, archHeight: 0 }), 0);
  assert.ok(railBend('arch', 0.5, { ...kineticDefaults, archHeight: 200 }) > railBend('arch', 0.5, kineticDefaults));
  const fourHops = railBend('hop', 0.125, { ...kineticDefaults, hopCount: 4 });
  assert.ok(fourHops > 0);
  assert.ok(Math.abs(railBend('hop', 0.5, { ...kineticDefaults, hopCount: 4 })) < 1e-9);
  assert.ok(Math.abs(railAlong('spiral', 0.25, { ...kineticDefaults, spiralRadius: 0 })) < 1e-9);
  // Camera routes consume their own controls.
  const from = { x: 0, y: 0, distance: 1450, roll: 0, originX: 0, originY: 0 };
  const to = { x: 0, y: 0, distance: 1450, roll: 0, originX: 0, originY: 0 };
  const reading = { x: 1, y: 0, push: 1, startX: 0, startY: 0, endX: 0, endY: 0 };
  const mid = (route, opts) => transfer(from, to, cutMotion(0.5, 900, 7, opts.focus, opts.brakeFocus),
    route, 1600, 900, opts, 1, 0, reading);
  const pulse100 = mid('pulse', kineticDefaults), pulse0 = mid('pulse', { ...kineticDefaults, pulseDepth: 0 });
  assert.ok(pulse100.to.distance < pulse0.to.distance, 'pulse depth controls the punch-in');
  const turn90 = mid('pivot', kineticDefaults), turn180 = mid('pivot', { ...kineticDefaults, pivotAngle: 180 });
  assert.ok(Math.abs(turn180.to.roll - turn90.to.roll) > 0.5, 'pivot angle changes the turn');
});

test('cover palettes follow the artwork while grayscale and missing covers fall back', () => {
  const { kineticCoverPalette, kineticPalettes } = createTsLoader().load('web/src/ui/kineticPalette.ts');
  const art = { dominant: '#e04b6a', palette: ['#283c99', '#f2d15c'] };
  const followed = kineticCoverPalette(0, art);
  assert.equal(followed.length, 4);
  assert.ok(followed.every((color) => /^#[0-9a-f]{6}$/i.test(color)));
  assert.notDeepEqual(followed, kineticPalettes[0]);
  assert.notDeepEqual(kineticCoverPalette(1, art), kineticCoverPalette(0, art));
  const gray = { dominant: '#888888', palette: ['#777777', '#999999'] };
  assert.deepEqual(kineticCoverPalette(2, gray), kineticPalettes[2]);
  assert.deepEqual(kineticCoverPalette(3, null), kineticPalettes[3]);
});

test('hold-time creative modes stay deterministic, varied and safe for every layout', () => {
  const { resolveHoldMode, drawHoldBack, drawHoldFront, holdGlyphPose } = createTsLoader().load('web/src/ui/kineticHold.ts');
  assert.equal(resolveHoldMode(5, 0, 0), 5);
  for (const mode of [1, 2, 3, 4]) assert.equal(resolveHoldMode(mode, 0, 0), mode);
  const auto = new Set();
  for (let shape = 0; shape < 12; shape++) {
    for (let color = 0; color < 4; color++) {
      const mode = resolveHoldMode(0, shape, color);
      assert.ok(mode >= 1 && mode <= 4);
      auto.add(mode);
    }
  }
  assert.equal(auto.size, 4);
  const cell = (text, x, at, end, index) => ({
    text, index, at, end, space: false, joined: false, enter: 0, width: 1, dx: 0, dy: 0, x, y: 0, tilt: 0, size: 100,
  });
  const row = { size: 100, width: 300, x: 0, y: 0, enter: 0, cells: [cell('向', -100, 0, 420, 0), cell('左', 0, 500, 900, 1), cell('转', 100, 1000, 1400, 2)] };
  const colors = ['#FFD54D', '#FA5135', '#FFF7E9', '#A32B42'];
  const stats = { ops: 0 };
  const target = { globalAlpha: 1, font: '', fillStyle: '', strokeStyle: '', lineWidth: 1, lineJoin: '', lineCap: '', textAlign: '', textBaseline: '' };
  const g = new Proxy(target, {
    get(object, key) {
      if (key in object) return object[key];
      return (...args) => {
        stats.ops++;
        if (key === 'measureText') return { width: 10 };
        return undefined;
      };
    },
    set(object, key, value) { object[key] = value; return true; },
  });
  for (const shape of [0, 2]) {
    for (const mode of [1, 2, 3, 4]) {
      for (const ms of [0, 260, 700, 1500, 2600]) {
        drawHoldBack(g, row, colors, ms, mode, shape);
        drawHoldFront(g, row, colors, ms, mode, shape);
      }
    }
  }
  assert.ok(stats.ops > 400);
  const pose = holdGlyphPose(3, row.cells[0], 300, 1);
  assert.ok(pose && pose.dy < 0 && pose.scale > 0.9 && pose.scale < 1.1);
  assert.equal(holdGlyphPose(3, row.cells[0], 600, 1), null);
  assert.equal(holdGlyphPose(2, row.cells[0], 300, 1), null);
  assert.equal(holdGlyphPose(3, row.cells[0], 300, 0), null);
});

test('hold mode persists and rejects unknown menu values', () => {
  const dom = installDom();
  try {
    const settings = createTsLoader().load('web/src/ui/kineticSettings.ts');
    assert.equal(settings.kineticDefaults.idle, 0);
    localStorage.setItem(settings.kineticKey, '{"idle":5}');
    assert.equal(settings.kineticSettings().idle, 5);
    localStorage.setItem(settings.kineticKey, '{"idle":99}');
    assert.equal(settings.kineticSettings().idle, 0);
  } finally {
    dom.cleanup();
  }
});

test('camera swings ease to rest at both cut edges and hop landings are round', () => {
  const loader = createTsLoader();
  const { cameraRoutes, railBend } = loader.load('web/src/ui/kineticRoutes.ts');
  const { cutMotion, transfer } = loader.load('web/src/ui/kineticMotion.ts');
  const { kineticDefaults: o } = loader.load('web/src/ui/kineticSettings.ts');
  const from = { x: 0, y: 0, distance: 1450, roll: 0, originX: 0, originY: 0 };
  const to = { ...from };
  const reading = { x: 1, y: 0, push: 1, startX: 0, startY: 0, endX: 0, endY: 0 };
  const at = (route, p) => transfer(from, to, cutMotion(p, 1260, 7, o.focus, o.brakeFocus), route, 1600, 1000, o, 1, 0, reading).from;
  for (const [route] of cameraRoutes) {
    if (route === 'auto') continue;
    for (const [edge, near] of [[0, 0.001], [1, 0.999]]) {
      const a = at(route, edge), b = at(route, near);
      const delta = Math.abs(b.originX - a.originX) / 1600 + Math.abs(b.originY - a.originY) / 1000
        + Math.abs(b.roll - a.roll) + Math.abs(b.x - a.x) / 1600 + Math.abs(b.y - a.y) / 1000
        + Math.abs((b.yaw || 0) - (a.yaw || 0));
      assert.ok(delta < 1e-3, route + ' edge ' + edge + ' moves too abruptly: ' + delta);
    }
  }
  const hopNearLanding = railBend('hop', 0.51, o);
  assert.ok(hopNearLanding > 0 && hopNearLanding < 0.005, 'hop lands with a rounded contact');
  assert.ok(Math.abs(hopNearLanding - railBend('hop', 0.49, o)) < 1e-9);
});

test('lyric focus follows the sung glyph smoothly through beats and silences', () => {
  const { lyricFocus } = createTsLoader().load('web/src/ui/kineticFocus.ts');
  const cell = (x, at, end) => ({ x, y: 0, at, end });
  const layout = { slope: 0, groups: [{ x: 0, y: 0, cells: [cell(-200, 0, 400), cell(0, 500, 900), cell(200, 1000, 1400)] }] };
  assert.deepEqual(lyricFocus(layout, 200), { x: -200, y: 0, active: 1 });
  const gap = lyricFocus(layout, 450);
  assert.ok(gap.x > -200 && gap.x < 0, 'focus crosses the silence between words');
  assert.ok(gap.active > 0 && gap.active < 1);
  assert.deepEqual(lyricFocus(layout, 700), { x: 0, y: 0, active: 1 });
  const after = lyricFocus(layout, 2200);
  assert.equal(after.x, 200);
  assert.equal(after.active, 0);
  let previous = null, maxStep = 0;
  for (let ms = 0; ms <= 1500; ms += 10) {
    const current = lyricFocus(layout, ms);
    assert.ok(Number.isFinite(current.x) && Number.isFinite(current.y));
    if (previous) maxStep = Math.max(maxStep, Math.hypot(current.x - previous.x, current.y - previous.y));
    previous = current;
  }
  assert.ok(maxStep > 5 && maxStep < 40, 'focus moves, but never jumps: ' + maxStep);
});
