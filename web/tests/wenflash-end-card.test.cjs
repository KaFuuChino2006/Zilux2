const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const ts=require('typescript');

const uiRoot=path.join(__dirname,'../src/ui');
const loadCache=new Map();
function load(file){
 if(loadCache.has(file))return loadCache.get(file);
 const exports={};loadCache.set(file,exports);
 const source=ts.transpileModule(fs.readFileSync(file,'utf8'),{
  compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022},
 }).outputText;
 vm.runInNewContext(source,{
  exports,console,Number,Math,RegExp,Object,Array,Map,Set,String,Symbol,
  require:specifier=>{
   const target=path.resolve(path.dirname(file),specifier.endsWith('.ts')?specifier:specifier+'.ts');
   return load(target);
  },
 });
 return exports;
}
const endCard=()=>load(path.join(uiRoot,'wenflashEndCard.ts'));
const program=()=>load(path.join(uiRoot,'letterStage/score.ts'));

const line=(text,start,end,extra={})=>({startTime:start,endTime:end,fullText:text,words:[],...extra});
const lyrics=()=>[line('第一句',1,3),line('第二句',4,6),line('最后一句',7,9)];

test('片尾卡接在最后一句之后 2 秒，曲名一行、歌手一行，间隔 0.6 秒',()=>{
 const lines=lyrics();
 const start=endCard().appendWenflashEndCard(lines,'夜に駆ける','YOASOBI');
 assert.equal(start,3);
 assert.equal(lines[3].fullText,'夜に駆ける');
 assert.equal(lines[3].startTime,11);
 assert.equal(lines[3].endTime,11+1.1);
 assert.equal(lines[4].startTime,lines[3].endTime+0.6);
 assert.equal(lines[4].endTime,lines[4].startTime+7*0.16);
 // 合成行没有逐字时间：交给字形时间轴按行长均匀铺开，和普通歌词同一条路
 assert.equal(lines[3].words.length,0);
});

test('只有歌名或只有歌手时只补一行',()=>{
 const lines=lyrics();
 const start=endCard().appendWenflashEndCard(lines,'','  ');
 assert.equal(start,-1);
 assert.equal(lines.length,3);
 const only=lyrics();
 assert.equal(endCard().appendWenflashEndCard(only,'夜に駆ける',null),3);
 assert.equal(only.length,4);
});

test('片尾卡靠 blockIndex 独占一段，不动已经带分段标记的歌词',()=>{
 const plain=lyrics();
 endCard().appendWenflashEndCard(plain,'歌名','歌手');
 assert.equal(plain[2].blockIndex,0);
 assert.equal(plain[3].blockIndex,1);
 assert.equal(plain[4].blockIndex,1);

 const marked=lyrics().map(item=>({...item,blockIndex:7}));
 endCard().appendWenflashEndCard(marked,'歌名','歌手');
 assert.equal(marked[2].blockIndex,7);
 assert.equal(marked[3].blockIndex,8);
});

test('片尾独占一页，整句和拆句均保留每一行的演唱时长',()=>{
 const lines=lyrics().map(l=>({text:l.fullText,words:[],timeMs:l.startTime*1000,durationMs:(l.endTime-l.startTime)*1000}));
 for(const layout of ['whole','split','mixed']){
  const built=program().scoreSong({trackKey:'track',lines,title:'夜に駆ける',artist:'YOASOBI'},[],true,layout,3);
  const card=built.filter(p=>p.card);
  assert.equal(card.length,2);
  assert.ok(card.every(p=>p.page===card[0].page&&p.holdUntil===Infinity));
  assert.ok(built.filter(p=>!p.card).every(p=>p.page<card[0].page&&p.holdUntil<card[0].startTime));
  assert.ok(Math.abs(card.at(-1).lyricEndTime-13.82)<1e-6);
 }
});
