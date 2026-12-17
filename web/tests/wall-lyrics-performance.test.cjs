const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

// Run the actual UI methods with a controlled animation clock and no network.
function harness(file, name, members, globals) {
  const source = ts.createSourceFile(file, fs.readFileSync(path.join(__dirname, '../src/ui', file), 'utf8'), ts.ScriptTarget.Latest, true);
  const cls = source.statements.find(n => ts.isClassDeclaration(n) && n.name?.text === name);
  const body = members.map(key => cls.members.find(n => n.name?.getText(source) === key).getText(source)).join('\n');
  const code = ts.transpileModule('class Harness { ' + body + ' } new Harness()', {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText;
  return vm.runInNewContext(code, globals);
}

test('分页追加共用完整队列，保留旧行，切页后停止建行', () => {
  const frames = [];
  const rows = [{ index: 0 }];
  const first = rows[0];
  const list = {
    isConnected: true,
    get childElementCount() { return rows.length; },
    append(fragment) { rows.push(...fragment.children); },
  };
  const app = harness('app.ts', 'App', ['pendingLists', 'appendTrackRows'], {
    requestAnimationFrame: fn => frames.push(fn),
    playerState: () => ({}),
    document: { createDocumentFragment: () => ({ children: [], append(row) { this.children.push(row); } }) },
  });
  const tracks = Array.from({ length: 201 }, (_, i) => i);
  app.buildTrackRow = (queue, index) => ({ queue, index });
  app.appendTrackRows(list, tracks);
  assert.ok(rows.length > 1 && rows.length < tracks.length);
  tracks.push(201, 202);
  app.appendTrackRows(list, tracks);
  assert.equal(frames.length, 1);
  while (frames.length) frames.shift()();
  assert.equal(rows[0], first);
  assert.deepEqual(rows.map(r => r.index), tracks);
  assert.ok(rows.slice(1).every(r => r.queue === tracks));
  tracks.push(...Array(200).fill(0));
  app.appendTrackRows(list, tracks);
  list.isConnected = false;
  const count = rows.length;
  frames.shift()();
  assert.equal(rows.length, count);
  assert.equal(frames.length, 0);
});

test('歌词首次定位直接落位，连续换句先读完旧位置再续播，只动画当前行附近', () => {
  let writing = false;
  const view = harness('lyrics.ts', 'LyricsView', ['followAnimations', 'cancelFollowAnimations', 'applyOffset'], {
    getComputedStyle() {
      assert.equal(writing, false, '交错读写会触发重复布局');
      return { top: '-125px' };
    },
  });
  view.linesEl = { style: {} };
  view.lineEls = Array.from({ length: 120 }, () => ({
    style: { set top(value) { writing = true; } },
    animate(frames, options) {
      return { frames, options, cancel() { writing = true; } };
    },
  }));
  view.manualShift = 0;
  view.activeIndex = 30;
  view.followTop = NaN;
  view.autoOffset = -100;
  view.applyOffset(true);
  assert.equal(view.followAnimations.size, 0);
  view.autoOffset = -150;
  view.applyOffset(true);
  const line = view.lineEls[31];
  const old = view.followAnimations.get(line);
  assert.equal(view.followAnimations.size, 17);
  writing = false;
  view.activeIndex = 31;
  view.autoOffset = -200;
  view.applyOffset(true);
  old.onfinish();
  const current = view.followAnimations.get(line);
  assert.equal(current.frames[0].top, '-125px');
  assert.equal(current.frames[1].top, '-200px');
  assert.equal(current.options.duration, 520);
  assert.equal(view.followAnimations.get(view.lineEls[32]).options.delay, 70);
  view.cancelFollowAnimations();
  assert.equal(view.followAnimations.size, 0);
});

test('喜欢墙分帧时续页和单张封面异常均不会截断 198 首的队列', () => {
  const frames = [], nodes = [];
  const app = harness('app.ts','App',['pendingPosters','appendPosters'],{
    requestAnimationFrame: fn => frames.push(fn), playerState: () => ({}),
    console: {warn() {}},
    h: () => ({style: {setProperty() {}}, addEventListener() {}, fallback: true}),
    document: {createDocumentFragment: () => ({nodes: [], append(n) {this.nodes.push(n);}})},
  });
  const grid = {isConnected:true, get childElementCount(){return nodes.length;}, append(frag){nodes.push(...frag.nodes);}};
  app.wallMotion = () => ({isVisible: () => false});
  app.posterNode = (track, index) => {
    if (index === 72) throw Error('broken cover');
    return {index, style:{setProperty() {}}};
  };
  const queue = Array.from({length:196},(_,i)=>({title:String(i)}));
  app.appendPosters(grid,queue,0,queue);
  const extra = [{title:'196'},{title:'197'}];
  queue.push(...extra);
  app.appendPosters(grid,extra,196,queue);
  assert.equal(frames.length,1);
  for(let i=0;i<12 && frames.length;i++) frames.shift()();
  assert.equal(frames.length,0);
  assert.equal(nodes.length,198);
  assert.ok(nodes.every((node,i)=>i===72 ? node.fallback : node.index===i));
});

test('融合收藏按来源续页，失败重试不跳过曲目', async () => {
  const calls = [];
  const app = harness('app.ts','App',['primeLikedPager','loadMoreWall'],{
    console:{warn() {}},
    fetchPlaylist:async (source,id,offset)=>{
      calls.push([source,offset]);
      if(source==='b' && calls.length===2) throw Error('offline');
      return {tracks:[{source,id:'next'}],hasMore:false};
    },
  });
  app.likedCache = new Map([['a',{id:'a',tracks:Array(120),hasMore:true}],['b',{id:'b',tracks:Array(78),hasMore:true}]]);
  app.wallHost = {querySelector:()=>null};
  app.wall = {kind:'liked', tracks:[]};
  app.primeLikedPager(['a','b']);
  await app.loadMoreWall();
  await app.loadMoreWall();
  assert.deepEqual(calls,[['a',120],['b',78],['b',78]]);
  assert.equal(app.wall.tracks.length,2);
  assert.equal(app.wallPager.entries.length,0);
});
