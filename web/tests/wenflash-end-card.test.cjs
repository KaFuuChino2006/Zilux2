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
const program=()=>load(path.join(uiRoot,'lumiere-folia/components/visualizer/tempera/temperaProgram.ts'));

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

test('编译成节目后片尾卡是独立的 outro 段落，歌词段落不被侵占',()=>{
 const lines=lyrics();
 const cardLineStart=endCard().appendWenflashEndCard(lines,'夜に駆ける','YOASOBI');
 for(const options of [{wholeLineLyrics:true},{wholeLineLyrics:false,shortPhrases:true,phraseSize:3}]){
  const built=program().compileTemperaProgram(lines,'track',options);
  const tail=built.paragraphs.at(-1);
  assert.equal(tail.kind,'outro');
  assert.equal(tail.boundary,'metadata');
  const cardShots=tail.shots.filter(shot=>shot.slices.length&&shot.slices.every(slice=>slice.lineIndex>=cardLineStart));
  assert.ok(cardShots.length>=2,'片尾卡每一行至少一个镜头');
  const lyricParagraphs=built.paragraphs.slice(0,-1);
  assert.ok(lyricParagraphs.every(paragraph=>paragraph.shots.every(shot=>shot.slices.every(slice=>slice.lineIndex<cardLineStart))));
  // 卡片的每一行都在自己写完的时刻收尾，不再等下一句歌词
  assert.ok(Math.abs(cardShots.at(-1).lyricEndTime-13.82)<1e-6);
 }
});
