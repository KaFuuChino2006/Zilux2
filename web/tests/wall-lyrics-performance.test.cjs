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

test('分类搜索提交：空关键词只提示，非空去空白后记录历史并打开歌曲分类页', async () => {
  const events = [];
  const app = harness('app.ts', 'App', ['commitSearch'], {
    window: { clearTimeout() { events.push('clear-timer'); } },
    recordSearch(keyword) { events.push(`record:${keyword}`); },
    openSearchOverlay(keyword, tab) { events.push(`open:${keyword}:${tab}`); },
    toast(message) { events.push(`toast:${message}`); },
  });
  Object.assign(app, {
    searchInput: { value: '  林一  ' }, searchSeq: 0, searchTimer: 1,
    closeSearchDock() { events.push('dock'); },
  });
  await app.commitSearch();
  assert.deepEqual(events, ['clear-timer', 'record:林一', 'dock', 'open:林一:songs']);
  assert.equal(app.searchSeq, 1);
  events.length = 0;
  app.searchInput.value = '   ';
  await app.commitSearch();
  assert.equal(events.length, 1);
  assert.match(events[0], /^toast:.+/);
});

test('搜索浮层打开时 Esc 和返回先交给搜索历史，不越过它关闭下层', () => {
  for (const key of ['escapeTopLayer', 'navigateBack']) {
    let handled = false;
    const events = [];
    const app = harness('app.ts', 'App', ['escapeTopLayer', 'navigateBack'], {
      isDownloadPanelOpen: () => false,
      backFromArtist() { events.push('detail'); return true; },
      searchController: {
        navigateBack() {
          events.push('search-page');
          if (handled) return false;
          handled = true;
          return true;
        },
      },
    });
    app.closeSearchDock = () => { app.searchDockOpen = false; events.push('search-dock'); };
    app.closeLyrics = () => { app.lyrics = null; events.push('lyrics'); };
    app.searchDockOpen = true;
    app.lyrics = {};
    app[key]();
    assert.deepEqual(events, ['search-page'], `${key} 应先让搜索历史消费返回`);
    assert.equal(app.searchDockOpen, true);
    assert.ok(app.lyrics);
  }
});

test('Esc 按搜索速览、歌词、详情的顺序逐层退出', () => {
  const events = [];
  const app = harness('app.ts', 'App', ['escapeTopLayer'], {
    isDownloadPanelOpen: () => false,
    backFromArtist() { events.push('detail'); return true; },
    searchController: { navigateBack: () => false },
  });
  app.closeSearchDock = () => { app.searchDockOpen = false; events.push('search'); };
  app.closeLyrics = () => { app.lyrics = null; events.push('lyrics'); };
  app.searchDockOpen = true;
  app.lyrics = {};
  app.escapeTopLayer();
  app.escapeTopLayer();
  app.escapeTopLayer();
  assert.deepEqual(events, ['search', 'lyrics', 'detail']);
});

test('鼠标返回：速览浮层优先关闭，之后按页面历史逐层回退歌词与详情', () => {
  const events = [];
  const app = harness('app.ts', 'App', ['navigateBack'], {
    isArtistPageOpen: () => false,
    isDownloadPanelOpen: () => false,
    searchController: { navigateBack: () => false },
  });
  app.stage = { querySelector: () => null };
  app.loginOverlay = null;
  app.sheet = null;
  app.settingsSheetRoot = null;
  app.closeSearchDock = () => { app.searchDockOpen = false; events.push('search'); };
  app.captureNavSnapshot = () => ({ tag: 'current' });
  app.navSignature = (snapshot) => snapshot.tag;
  // 历史栈顶是「打开歌词前」的快照：应用它等于退出歌词；再下一条是「打开详情前」，等于退出详情。
  app.applyNavSnapshot = (snapshot) => { events.push(snapshot.closes); };
  app.navForwardStack = [];
  app.navBackStack = [{ tag: 'before-detail', closes: 'detail' }, { tag: 'before-lyrics', closes: 'lyrics' }];
  app.searchDockOpen = true;
  app.navigateBack();
  app.navigateBack();
  app.navigateBack();
  assert.deepEqual(events, ['search', 'lyrics', 'detail']);
  assert.equal(app.navBackStack.length, 0);
});
