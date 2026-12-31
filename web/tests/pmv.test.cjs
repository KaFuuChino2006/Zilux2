const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createTsLoader } = require('./helpers/pluginTestKit.cjs');
const loader = createTsLoader({
  'web/src/ui/lyricFont.ts': { lyricFontStack: (stack, text, mode) => {
    assert.equal(mode, 'pmv');
    return stack;
  } },
  'web/src/ui/pmvSky.ts': {},
});
const { pmvScore } = loader.load('web/src/ui/pmvScore.ts');
const { camera } = loader.load('web/src/ui/pmvCamera.ts');
const { transition } = loader.load('web/src/ui/pmvFilm.ts');
const { compose } = loader.load('web/src/ui/pmvLettering.ts');
const { songWithCredits } = loader.load('web/src/ui/songCredits.ts');
const line = (text, timeMs, durationMs = 2600, words = []) =>
  ({ text, timeMs, durationMs, words, translation: '远处的灯' });
const song = (lines, overrides = {}) => ({
  trackKey:'local:123', title:'夜航', artist:'海风', album:'', lyricOffsetMs:0,
  lines, durationMs:0, ...overrides,
});

test('分镜保留原唱时间、连写英文、标点和完整的 emoji', () => {
  const input = song([line("星光， don't go 👩‍🚀",0,3200,[
    {text:'星光',startMs:75,endMs:525},
    {text:"don't",startMs:910,endMs:1550},
    {text:'go',startMs:1600,endMs:2100},
    {text:'👩‍🚀',startMs:2500,endMs:3100},
  ])]);
  const [shot] = pmvScore(input).shots;
  assert.equal(shot.text,input.lines[0].text);
  assert.deepEqual(shot.words.map(w=>w.text),['星','光','，',"don't",'go','👩‍🚀']);
  assert.deepEqual(shot.words.map(w=>w.at),[75,300,300,910,1600,2500]);
  assert.equal(shot.words.at(-1).end,3100);
  assert.equal(shot.subtitle,'远处的灯');
});

test('真实拍点只平移一次，低置信度分析回退到歌词时钟', () => {
  const input=song([line('沿海列车',250)],{lyricOffsetMs:250});
  const analysis={bpm:100,bpmConfidence:.86,beatsMs:[120,600,1150],downbeats:[120]};
  const score=pmvScore(input,analysis);
  assert.equal(score.phase(370),0);
  assert.equal(score.phase(610),.5);
  assert.equal(score.phase(850),0);
  assert.equal(score.step,600);
  const plain=pmvScore(input,{ ...analysis,bpmConfidence:.09 });
  assert.equal(plain.step,500);
  assert.equal(plain.phase(500),.5);
});

test('分镜只在长句的发声边界切换，合唱与连唱的时间不被重排', () => {
  const text='慢慢穿过沿海公路，灯火映在蓝色的海面';
  const words=Array.from(text,(text,i)=>({text,startMs:i*260,endMs:(i+1)*260}));
  const score=pmvScore(song([line(text,0,5000,words)]));
  assert.equal(score.shots.length,2);
  assert.equal(score.shots[0].text,'慢慢穿过沿海公路，');
  assert.equal(score.shots[1].start,9*260);
  assert.equal(score.shots.map(s=>s.text).join(''),text);
  assert.equal(score.index(9*260-1),0);
  assert.equal(score.index(9*260),1);
  const duet=song([line('远方',10),line('星海',11),line('来',580),line('吧',1030),line('天亮',1560)]);
  const before=structuredClone(duet);
  const {shots}=pmvScore(duet);
  assert.equal(shots[0].text,'远方 星海');
  assert.equal(shots[0].cameraOut,1560);
  assert.equal(shots[2].cameraIn,10);
  assert.equal(shots[1].view,shots[0].view);
  assert.deepEqual(before,duet);
});

test('主歌和高潮对应不同景别，画面按歌曲时间可复现', () => {
  const input=song([line('第一句',0),line('向星海出发',2600),line('下一句',5200)],{lyricOffsetMs:375});
  const score=pmvScore(input,{bpm:120,bpmConfidence:.8,sections:[{label:'climax',startMs:2200,endMs:2500}]});
  const frame=camera(score,2620,1600,false);
  assert.equal(frame.cue.view,'orbit');
  assert.equal(frame.cue.cut,'rush');
  assert.ok(frame.lead>.5);
  camera(score,6930,1600,false);
  assert.deepEqual(camera(score,2620,1600,false),frame);
  const quiet=camera(score,2620,1600,true);
  assert.deepEqual([quiet.lead,quiet.beat,quiet.roll,quiet.pan,quiet.zoom],[0,0,0,0,1]);
  assert.equal(quiet.time,camera(score,4875,1600,true).time);
  assert.equal(transition(score,quiet),undefined);
});

test('前奏、间奏、纯音乐使用曲目信息，带偏移的片头不重复', () => {
  const input=songWithCredits(song([line('开始',5200,1200),line('继续',12000,1900)],
    {durationMs:20900,lyricOffsetMs:1400}),'pmv');
  const score=pmvScore(input);
  assert.equal(score.shots[0].start,1400);
  assert.equal(score.shots.at(-1).end,22300);
  assert.deepEqual(score.shots.map(s=>s.text),['夜航','开始','夜航','继续','夜航']);
  const music=pmvScore(song([],{durationMs:52000,lyricOffsetMs:-220})).shots;
  assert.ok(music.every(s=>s.card && s.text==='夜航' && s.subtitle==='海风'));
  assert.ok(new Set(music.map(s=>s.view)).size>=4);
  assert.equal(music[0].start,-220);
  assert.equal(music.at(-1).end,51780);
  assert.equal(pmvScore(song([],{title:''})).shots[0].text,'ZILUX');
});

test('跨越转场时两边使用同一组镜头，减弱动态时直接换句', () => {
  const input=song(Array.from({length:12},(_,i)=>line('窗外'+i,i*2600)));
  const score=pmvScore(input);
  for(const kind of ['streak','pillar']){
    const cut=score.shots.find(s=>s.cut===kind);
    assert.ok(cut);
    const samples=[-50,0,50].map(t=>transition(score,camera(score,cut.start+t,1600,false)));
    assert.ok(samples.every(s=>s.before.cue.end===cut.start && s.after.cue===cut));
    assert.ok(samples[0].mask.x<samples[1].mask.x && samples[1].mask.x<samples[2].mask.x);
    assert.equal(transition(score,camera(score,cut.start,1600,true)),undefined);
  }
});

test('长句、混排、竖排和双行翻译在竖屏到超宽屏中留出阅读空间', () => {
  const g={measureText(t){return {width:Array.from(t).length*100,actualBoundingBoxAscent:80,actualBoundingBoxDescent:12}}};
  const lines=['落','黄昏在铁轨上燃烧','隔着玻璃听见海浪','A little blue light','光 👩‍🚀 星海','我们越过漫长的夜'];
  for (const text of lines) {
    const shot=pmvScore(song([line(text,0)])).shots[0];
    for (const w of [405,675,1024,1440,1600,3200]) for (const side of [-1,1]) {
      for(const view of ['bridge','crossing','tide','cabin','flight','city','express','orbit']){
        const layout=compose(g,{...shot,side,view,subtitle:'夜晚的微风吹来一束来自遥远星系的光'},w);
        assert.equal(layout.cells.length,shot.words.length);
        for(const cell of layout.cells){
          const x=layout.baseX+cell.x, y=layout.baseY+cell.y;
          assert.ok(x-cell.size/2>0 && x+cell.size/2<w,view+' '+w+' '+text);
          assert.ok(y-layout.em/2>0 && y+layout.em/2<760);
        }
        assert.ok(layout.caption.rows.length<=2 && layout.caption.size>0);
      }
    }
  }
});
