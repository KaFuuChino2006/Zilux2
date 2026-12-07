const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const ts=require('typescript');

// The layout only needs a measured word unit; stub the canvas-backed measure module so the
// arrangement math can run in plain Node.
function layoutLoader(){
 const cache=new Map();
 const measure={
  createTemperaMeasureContext:()=>({}),
  buildTemperaWordUnit:(_ctx,segment,lineIndex,segmentIndex,fontSize,scale)=>({
   lineIndex,segmentIndex,text:segment.text,startOffset:segment.startOffset,endOffset:segment.endOffset,
   leadingGap:0,scale,width:segment.graphemes.length*fontSize*0.5,
   glyphs:segment.graphemes.map((glyph,index)=>({
    char:glyph.char,startTime:glyph.startTime,endTime:glyph.endTime,
    offset:index*fontSize*0.5,width:fontSize*0.5,
   })),
   startTime:segment.startTime,endTime:segment.endTime,
  }),
 };
 function load(file){
  if(cache.has(file))return cache.get(file);
  const exports={};cache.set(file,exports);
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(file,'utf8'),{
   compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022},
  }).outputText,{
   exports,console,
   require:specifier=>specifier==='./temperaMeasure'
    ? measure
    : load(path.resolve(path.dirname(file),specifier.endsWith('.ts')?specifier:specifier+'.ts')),
  });
  return exports;
 }
 return ()=>load(path.join(__dirname,'../src/ui/lumiere-folia/components/visualizer/tempera/temperaLayout.ts'));
}

const line=(lineIndex, count=3)=>({
 text:'一二三'.slice(0,count),startOffset:0,endOffset:count,isWordLike:true,
 startTime:lineIndex*3,endTime:lineIndex*3+2.5,
 graphemes:Array.from({length:count},(_,index)=>({
  char:'一二三'[index],startTime:lineIndex*3+index*0.5,endTime:lineIndex*3+index*0.5+0.4,
 })),
});
const lines=[[line(0)],[line(1)]];

function layout(overrides={}){
 const {resolveTemperaLayout}=layoutLoader()();
 return resolveTemperaLayout({
  lines,shotKind:'duo-split',width:1280,height:720,baseFontSize:64,
  fontFamily:'sans-serif',fontWeight:700,seed:42,centered:true,...overrides,
 });
}

test('vertical arrangement turns each lyric line into a top-to-bottom column without retiming',()=>{
 const placements=layout({arrangement:'vertical'});
 assert.equal(placements.length,6);
 for(const lineIndex of [0,1]){
  const column=placements.filter(item=>item.lineIndex===lineIndex);
  assert.equal(column.length,3);
  assert.ok(column.every(item=>Math.abs(item.x-column[0].x)<1e-6),'one column per lyric line');
  assert.ok(column[1].y>column[0].y&&column[2].y>column[1].y,'glyphs run downwards');
  assert.deepEqual(Array.from(column, item=>item.char),['一','二','三'],'character order is unchanged');
  assert.deepEqual(Array.from(column, item=>[item.startTime,item.endTime]),[[lineIndex*3,lineIndex*3+0.4],[lineIndex*3+0.5,lineIndex*3+0.9],[lineIndex*3+1,lineIndex*3+1.4]]);
 }
 assert.ok(placements.filter(item=>item.lineIndex===0)[0].x<placements.filter(item=>item.lineIndex===1)[0].x,'columns read left to right');
});

test('mixed arrangement alternates horizontal and vertical by lyric line',()=>{
 const {resolveTemperaArrangement}=layoutLoader()();
 assert.equal(resolveTemperaArrangement('mixed',0),'horizontal');
 assert.equal(resolveTemperaArrangement('mixed',1),'vertical');
 assert.equal(resolveTemperaArrangement('mixed',2),'horizontal');
 assert.equal(resolveTemperaArrangement('graphic',3),'graphic');
});

test('graphic arrangement spreads the same glyphs along a seeded trajectory',()=>{
 const placements=layout({arrangement:'graphic',graphicShape:'ring'});
 assert.equal(placements.length,6);
 assert.deepEqual(Array.from(placements, item=>[item.char,item.startTime,item.endTime]),lines.flat().flatMap(item=>item.graphemes.map(glyph=>[glyph.char,glyph.startTime,glyph.endTime])),'glyph text and timing are unchanged');
 assert.ok(new Set(placements.map(item=>`${item.x.toFixed(2)}:${item.y.toFixed(2)}`)).size>2,'ring spreads positions');
 assert.deepEqual(Array.from(placements, item=>[item.char,item.startTime,item.endTime]),Array.from(layout({arrangement:'graphic',graphicShape:'ring'}), item=>[item.char,item.startTime,item.endTime]),'same seed and shape are stable');
 const wave=layout({arrangement:'graphic',graphicShape:'wave'});
 assert.notDeepEqual(Array.from(wave, item=>`${item.x}:${item.y}`),Array.from(placements, item=>`${item.x}:${item.y}`),'shape changes the trajectory');
 assert.equal(wave.length,6);
});

test('chained horizontal lines start under the previous last glyph with left edges aligned',()=>{
 const placements=layout({arrangement:'horizontal',chained:true});
 assert.equal(placements.length,6);
 const first=placements.filter(item=>item.lineIndex===0);
 const second=placements.filter(item=>item.lineIndex===1);
 const last=first[first.length-1];
 const firstNext=second[0];
 const lastLeft=last.x-last.width/2;
 const nextLeft=firstNext.x-firstNext.width/2;
 assert.ok(Math.abs(nextLeft-lastLeft)<1e-6,'next first glyph left edge follows previous last glyph');
 assert.ok(firstNext.y>last.y,'next line sits below the previous line');
 assert.ok(second[1].x>second[0].x&&second[2].x>second[1].x,'the next line still reads left to right');
});

test('random next-line placement scatters every line and seeds each sentence apart',()=>{
 const follow=layout({arrangement:'horizontal',chained:true});
 const random=layout({arrangement:'horizontal',chained:true,linePlacement:'random'});
 for(const lineIndex of [0,1]){
  const line=random.filter(item=>item.lineIndex===lineIndex);
  const chained=follow.filter(item=>item.lineIndex===lineIndex);
  assert.notDeepEqual(Array.from(line,item=>[item.x,item.y]),Array.from(chained,item=>[item.x,item.y]),`line ${lineIndex} leaves the chained spot`);
  assert.ok(line.every(item=>item.x>=0&&item.x<=1280&&item.y>=0&&item.y<=720),`line ${lineIndex} stays inside the frame`);
 }
 const first=random.filter(item=>item.lineIndex===0).map(item=>[item.x,item.y]);
 const second=random.filter(item=>item.lineIndex===1).map(item=>[item.x,item.y]);
 assert.notDeepEqual(first,second,'different sentences land on different spots');
 assert.deepEqual(Array.from(second),Array.from(layout({arrangement:'horizontal',chained:true,linePlacement:'random'}).filter(item=>item.lineIndex===1).map(item=>[item.x,item.y])),'same seed and sentence keep the same spot');
});

test('chained vertical lines start under the previous last glyph and keep one column',()=>{
 const placements=layout({arrangement:'vertical',chained:true});
 assert.equal(placements.length,6);
 const first=placements.filter(item=>item.lineIndex===0);
 const second=placements.filter(item=>item.lineIndex===1);
 const last=first[first.length-1];
 const firstNext=second[0];
 assert.ok(Math.abs((firstNext.x-firstNext.width/2)-(last.x-last.width/2))<1e-6,'next first glyph left edge follows previous last glyph');
 assert.ok(firstNext.y>last.y,'next line sits below the previous line');
 assert.ok(second.every(item=>Math.abs(item.x-second[0].x)<1e-6),'the next line stays a single column');
});


test('directional chain places the next line around the previous line box',()=>{
 const follow=layout({arrangement:'horizontal',chained:true});
 const followFirst=follow.filter(item=>item.lineIndex===0);
 const followSecond=follow.filter(item=>item.lineIndex===1);
 const south=layout({arrangement:'horizontal',chained:true,linePlacement:'direction',lineDirection:'south'});
 const southSecond=south.filter(item=>item.lineIndex===1);
 assert.ok(Math.abs((southSecond[0].x-southSecond[0].width/2)-(followSecond[0].x-followSecond[0].width/2))<1e-6,'south keeps the old chain');
 assert.ok(Math.abs((southSecond[0].y)-(followSecond[0].y))<1e-6,'south keeps the old vertical step');

 const east=layout({arrangement:'horizontal',chained:true,linePlacement:'direction',lineDirection:'east'});
 const eastFirst=east.filter(item=>item.lineIndex===0);
 const eastSecond=east.filter(item=>item.lineIndex===1);
 const firstRight=Math.max(...eastFirst.map(item=>item.x+item.width/2));
 const lastTop=Math.min(...eastFirst.map(item=>item.y-item.fontSize/2));
 const lastBottom=Math.max(...eastFirst.map(item=>item.y+item.fontSize/2));
 assert.ok(eastSecond[0].x-eastSecond[0].width/2>=firstRight-1e-6,'east starts at the previous line right edge');
 assert.ok(eastSecond[0].y>lastTop&&eastSecond[0].y<lastBottom,'east is vertically centred on the previous line');

 const north=layout({arrangement:'horizontal',chained:true,linePlacement:'direction',lineDirection:'north'});
 const northFirst=north.filter(item=>item.lineIndex===0);
 const northSecond=north.filter(item=>item.lineIndex===1);
 const firstTop=Math.min(...northFirst.map(item=>item.y-item.fontSize/2));
 const secondBottom=Math.max(...northSecond.map(item=>item.y+item.fontSize/2));
 assert.ok(secondBottom<=firstTop+1e-6,'north sits above the previous line');

 const rotated=layout({arrangement:'horizontal',chained:true,linePlacement:'direction',lineDirection:'south',lineDirectionMode:'rotate'});
 const rotatedFirst=rotated.filter(item=>item.lineIndex===0);
 const rotatedSecond=rotated.filter(item=>item.lineIndex===1);
 assert.ok(rotatedSecond[0].x-rotatedSecond[0].width/2>=Math.max(...rotatedFirst.map(item=>item.x+item.width/2))-1e-6,'rotate 45° turns south into south-east');
 assert.ok(rotatedSecond[0].y>=Math.max(...rotatedFirst.map(item=>item.y+item.fontSize/2))-1e-6,'rotated line also drops below');
});

test('chained and graphic layouts retain seeded per-character size accents', () => {
 const {resolveTemperaLayout} = layoutLoader()();
 for (const arrangement of ['horizontal', 'vertical', 'graphic']) {
  const styles = new Set();
  for (let seed = 0; seed < 32; seed++) {
   const options = {lines: [[line(0)]], shotKind: 'duo-split', width: 1280, height: 720,
    baseFontSize: 64, fontFamily: 'sans-serif', fontWeight: 700, centered: true, chained: true, arrangement, seed};
   const sizes = () => Array.from(resolveTemperaLayout(options), glyph => glyph.fontSize);
   const first = sizes();
   assert.deepEqual(first, sizes());
   styles.add(new Set(first).size > 1);
  }
  assert.equal(styles.size, 2, arrangement + ' has both uniform and accented phrases');
 }
});

test('shuffle next-line placement flips modes with per-mode spans',()=>{
 const {resolveShufflePhase}=layoutLoader()();
 const ranges={direction:{min:5,max:5},random:{min:2,max:2}};
 const at=t=>resolveShufflePhase(42,ranges,t);
 assert.equal(at(0).placement,'direction','first span follows the direction chain');
 assert.equal(at(4.9).placement,'direction');
 assert.equal(at(0).direction,at(4.9).direction,'one direction for the whole span');
 assert.equal(at(5).placement,'random','the random span starts after the direction span');
 assert.equal(at(6.9).placement,'random','random span keeps its own length');
 assert.equal(at(7).placement,'direction','then the direction span comes back');
 assert.equal(at(0).span,5);
 assert.equal(at(5).span,2);

 const mixed={direction:{min:4,max:4},random:{min:8,max:8}};
 const spans=[];
 let prev=null;
 for(let t=0;t<60;t+=0.05){
  const phase=resolveShufflePhase(9,mixed,t);
  if(phase.placement!==prev){spans.push([phase.placement,phase.span]);prev=phase.placement;}
 }
 assert.ok(spans.length>5,'the mode keeps switching across the song');
 spans.forEach(([placement,span])=>{
  assert.equal(span,placement==='direction'?4:8,'each style keeps its own dwell time');
 });
 for(let i=1;i<spans.length;i+=1) assert.notEqual(spans[i][0],spans[i-1][0],'the two styles alternate');
});

test('shuffle layout stays reproducible and leaves the pure direction chain',()=>{
 const shuffle=layout({arrangement:'horizontal',chained:true,linePlacement:'shuffle',
  lineShuffleDirMin:0.5,lineShuffleDirMax:0.5,lineShuffleRandMin:0.5,lineShuffleRandMax:0.5});
 const again=layout({arrangement:'horizontal',chained:true,linePlacement:'shuffle',
  lineShuffleDirMin:0.5,lineShuffleDirMax:0.5,lineShuffleRandMin:0.5,lineShuffleRandMax:0.5});
 assert.deepEqual(Array.from(again,item=>[item.x,item.y]),Array.from(shuffle,item=>[item.x,item.y]),'same seed keeps the same spots');
 const direction=layout({arrangement:'horizontal',chained:true,linePlacement:'direction',lineDirection:'south'});
 assert.notDeepEqual(Array.from(shuffle,item=>[item.x,item.y]),Array.from(direction,item=>[item.x,item.y]),'at least one span uses the random spot');
});

test('shuffle timeline uses one song-wide seed instead of the per-shot seed',()=>{
 const anchor={left:200,bottom:400,lineLeft:200,lineRight:520,lineTop:340,lineBottom:400,centerX:360,centerY:370,fontSize:64};
 // line(3) 从 9s 起：0-5s 方向链、5-7s 画面随机、7-12s 又回到方向链。
 const spot=(seed,extra={})=>{
  const {resolveTemperaLayout}=layoutLoader()();
  return resolveTemperaLayout({
   lines:[[line(3)]],shotKind:'duo-split',width:1280,height:720,baseFontSize:64,
   fontFamily:'sans-serif',fontWeight:700,seed,centered:true,arrangement:'horizontal',chained:true,
   previousLineAnchor:anchor,linePlacement:'shuffle',
   lineShuffleDirMin:5,lineShuffleDirMax:5,lineShuffleRandMin:2,lineShuffleRandMax:2,
   lineShuffleSeed:42,...extra,
  }).map(glyph=>[Math.round(glyph.x*100)/100,Math.round(glyph.y*100)/100]);
 };
 // 字宽会被镜头 seed 微调，但相位与方向必须只跟整首歌的 seed 走：y 落点一致就说明同一段、同一方向。
 assert.equal(spot(1)[0][1],spot(999)[0][1],'same song seed keeps the same phase and direction across shots');
 assert.ok(Math.abs(spot(1)[0][0]-spot(999)[0][0])<48,'the anchor, not the shot seed, decides the column');
 const anchored=spot(1);
 const random=spot(1,{linePlacement:'random'});
 assert.notDeepEqual(anchored,random,'the direction span is still anchored, not a random spot');
});

test('shuffle selects the phase at the earliest visible glyph even with random entry order',()=>{
 const phrase=line(0);
 phrase.graphemes.forEach((glyph,i)=>{glyph.startTime=[5.2,4.9,5.1][i];});
 const opts={lines:[[phrase]],chained:true,linePlacement:'shuffle',previousLineAnchor:{
  left:200,bottom:400,lineLeft:200,lineRight:520,lineTop:340,lineBottom:400,centerX:360,centerY:370,fontSize:64},
  lineShuffleDirMin:5,lineShuffleDirMax:5,lineShuffleRandMin:5,lineShuffleRandMax:5};
 assert.equal(layout(opts)[0].screenPlacement,false);
 phrase.graphemes[1].startTime=5;
 assert.equal(layout(opts)[0].screenPlacement,true);
 const {resolveShufflePhase}=layoutLoader()();
 const ranges={direction:{min:.5,max:.5},random:{min:.5,max:.5}};
 assert.equal(resolveShufflePhase(42,ranges,300).placement,'direction');
});

test('timed direction keeps a single direction until each seeded deadline',()=>{
 const {resolveShufflePhase}=layoutLoader()();
 const ranges={direction:{min:2,max:5},random:{min:.5,max:.5}};
 const at=t=>resolveShufflePhase(189,ranges,t,true);
 let t=0, previous=null;
 for(let i=0;i<32;i++){
  const phase=at(t);
  assert.equal(phase.placement,'direction');
  assert.ok(phase.span>=2 && phase.span<=5);
  assert.notEqual(phase.direction,previous);
  assert.equal(at(t+phase.span-.001).direction,phase.direction);
  previous=phase.direction;
  t+=phase.span;
 }
});
