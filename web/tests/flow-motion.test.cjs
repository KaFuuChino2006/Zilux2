const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const ts=require('typescript');

function harness(){
 const store=new Map(),cache=new Map(),events=[];
 function load(name){
  if(cache.has(name))return cache.get(name);
  const exports={};cache.set(name,exports);
  const source=fs.readFileSync(path.join(__dirname,'../src/ui',name+'.ts'),'utf8');
  vm.runInNewContext(ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,{
   exports,console,localStorage:{getItem:key=>store.get(key)??null,setItem:(key,value)=>store.set(key,value)},
   window:{dispatchEvent:event=>events.push(event)},CustomEvent:class{constructor(type,options){this.type=type;this.detail=options.detail;}},
   require:specifier=>specifier==='./stageHash'?load('stageHash'):specifier==='./flowMotion'?load('flowMotion'):specifier==='./flowMg'?{FLOW_COMPOSITION_COUNT:160}:{},
  });
  return exports;
 }
 return {load,store,events};
}
const shot=()=>({id:'shot-a',camera:{x:0,y:0,zoom:1,rotation:0},cameraEnd:{x:0,y:0,zoom:1,rotation:0}});
test('legacy name migrates to vertical; direction choices survive normalization',()=>{
 const {load}=harness();const {normalizeFlowSettings}=load('flowSettings');
 assert.equal(normalizeFlowSettings({motion:'original'}).motion,'vertical');
 const settings=normalizeFlowSettings({motion:'rotation',rotationDirection:'counterclockwise',rotationZoom:'out',horizontalDirection:'right',verticalDirection:'down'});
 assert.equal(settings.rotationDirection,'counterclockwise');assert.equal(settings.horizontalDirection,'right');assert.equal(settings.verticalDirection,'down');
 assert.equal(settings.rotationZoom,'out');assert.equal(normalizeFlowSettings({rotationZoom:'bad'}).rotationZoom,'random');
 assert.equal(normalizeFlowSettings({horizontalDirection:'broken'}).horizontalDirection,'random');
});
test('fixed slide labels match the actual incoming viewport edge',()=>{
 const {load}=harness();const {applyFlowMotion}=load('flowMotion');
 for(const [motion,key,direction,axis,sign]of [
  ['horizontal','horizontalDirection','left','x',-1],['horizontal','horizontalDirection','right','x',1],
  ['vertical','verticalDirection','up','y',-1],['vertical','verticalDirection','down','y',1],
 ])for(let seed=0;seed<30;seed++){
  const value=shot();applyFlowMotion(value,{motion,[key]:direction},String(seed));
  const entrance={x:-Math.cos(value.flowAngle),y:-Math.sin(value.flowAngle)};
  assert.ok(entrance[axis]*sign>0.99);assert.equal(value.cameraMotion,'slide');
 }
});
test('slide handoff keeps the old and new spreads on one continuous camera',()=>{
 const {load}=harness();const {slidePoses,SLIDE_TRAVEL}=load('flowMotion');
 const width=1280,height=720,intensity=1.4,angle=Math.PI/2;
 const start=slidePoses(angle,0,width,height,intensity);
 const end=slidePoses(angle,1,width,height,intensity);
 const mid=slidePoses(angle,0.5,width,height,intensity);
 assert.ok(Math.abs(start.incoming.y+SLIDE_TRAVEL*intensity*height)<1e-6);
 assert.ok(Math.abs(start.outgoing.y)<1e-6);
 assert.ok(Math.abs(end.incoming.y)<1e-6);
 assert.ok(Math.abs(end.outgoing.y-SLIDE_TRAVEL*intensity*height)<1e-6);
 // 两版间距在整段换版期间保持恒定：同一架镜头，不是各滑各的。
 assert.ok(Math.abs((mid.outgoing.y-mid.incoming.y)-SLIDE_TRAVEL*intensity*height)<1e-6);
 // 进度超界时钳制：不会把画板甩到无穷远。
 assert.deepEqual(slidePoses(angle,2,width,height,intensity),end);
 assert.deepEqual(slidePoses(angle,-1,width,height,intensity),start);
});
test('clockwise and counterclockwise remain fixed across shots and random uses both',()=>{
 const {load}=harness();const {applyFlowMotion}=load('flowMotion');const signs=new Set();
 for(let seed=0;seed<100;seed++){
  for(const [direction,sign]of [['clockwise',1],['counterclockwise',-1]]){
   const value=shot();applyFlowMotion(value,{motion:'rotation',rotationDirection:direction},String(seed));
   assert.equal(value.cameraMotion,'rotation');assert.ok((value.cameraEnd.rotation-value.camera.rotation)*sign>0);
   assert.equal(value.camera.x,0);assert.equal(value.cameraEnd.y,0);
  }
  const value=shot();applyFlowMotion(value,{motion:'rotation',rotationDirection:'random'},String(seed));
  signs.add(Math.sign(value.cameraEnd.rotation-value.camera.rotation));
 }
 assert.equal(signs.size,2);
});
test('weighted shuffle varies its first item, avoids adjacent repeats and is seek stable',()=>{
 const {load,store}=harness();const {createFlowPicker}=load('flowRotation');const history={step:0,shown:{}};const starts=new Set();
 for(let seed=0;seed<100;seed++){
  const a=createFlowPicker([0,1,2,3,4],String(seed),history),b=createFlowPicker([0,1,2,3,4],String(seed),history);
  let last=-1;
  for(let i=0;i<100;i++){const next=a();assert.equal(next,b());if(!i)starts.add(next);assert.notEqual(next,last);last=next;}
 }
 assert.equal(starts.size,5);assert.equal(store.size,0);assert.equal(history.step,0);
});
test('unshown probabilities rise, showing lowers weight; persisted history survives reload',()=>{
 const {load,store}=harness();const {readFlowHistory,flowWeight,recordFlowCompositions,createFlowPicker}=load('flowRotation');
 recordFlowCompositions([0]);const first=readFlowHistory();const before=flowWeight(first,1);
 for(let i=0;i<20;i++)recordFlowCompositions([0]);
 const later=readFlowHistory();assert.ok(flowWeight(later,1)>before);
 const staleWeight=flowWeight(later,1);recordFlowCompositions([1]);
 assert.ok(flowWeight(readFlowHistory(),1)<staleWeight);
 assert.ok(store.size>0);
 let rare=0;
 const history={step:100,shown:{0:{count:10,last:100},1:{count:10,last:0}}};
 for(let seed=0;seed<2000;seed++)if(createFlowPicker([0,1],String(seed),history)()===1)rare++;
 assert.ok(rare>1900,`stale composition chosen only ${rare}/2000 times`);
});

test('renderer rotates in place in the selected direction and seeks reproduce the same frame',()=>{
 const cache=new Map();
 function pure(file){
  if(cache.has(file))return cache.get(file);
  const exports={};cache.set(file,exports);
  const source=fs.readFileSync(file,'utf8');
  vm.runInNewContext(ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,{
   exports,require:specifier=>pure(path.resolve(path.dirname(file),specifier+'.ts')),
  });return exports;
 }
 const {cameraAt,applyFlowMotion}=harness().load('flowMotion');
 const frame=(value,time)=>cameraAt(value,time/4,1280,720,1,.6,.56);
 for(const [direction,sign]of [['clockwise',1],['counterclockwise',-1]]){
  const value={...shot(),startTime:0,endTime:4};applyFlowMotion(value,{motion:'rotation',rotationDirection:direction},'renderer');
  let last=-Infinity;
  for(let i=0;i<=40;i++){
   const result=frame(value,i/10);assert.equal(result.x,640);assert.equal(result.y,360);
   assert.ok(result.rotation*sign>=last);last=result.rotation*sign;
  }
  assert.deepEqual(frame(value,2),frame(value,2));
 }
 const slide={...shot(),startTime:0,endTime:4};applyFlowMotion(slide,{motion:'horizontal',horizontalDirection:'left'},'renderer');
 assert.ok(frame(slide,0).x<640);assert.ok(frame(slide,0.5).x>frame(slide,0).x);
 const catalogue=pure(path.join(__dirname,'../src/ui/flowMg.ts'));
 for(const id of catalogue.FLOW_COMPOSITION_ORDER){
  for(const [direction,sign]of [['clockwise',1],['counterclockwise',-1]])for(const zoom of ['in','out','none']){
   const value={...shot(),id:`composition-${id}`,startTime:0,endTime:4};
   applyFlowMotion(value,{motion:'rotation',rotationDirection:direction,rotationZoom:zoom},'all-compositions');
   const frames=[0,0.15,0.5,1,2,3,4].map(time=>frame(value,time));
   for(let i=1;i<frames.length;i++){
    assert.ok((frames[i].rotation-frames[i-1].rotation)*sign>0,`rotation stalled/reversed for ${id}`);
    assert.equal(frames[i].x,640);assert.equal(frames[i].y,360);
    if(zoom==='in')assert.ok(frames[i].scale>frames[i-1].scale);
    else if(zoom==='out')assert.ok(frames[i].scale<frames[i-1].scale);
    else assert.equal(frames[i].scale,frames[i-1].scale);
   }
   assert.ok((frames.at(-1).rotation-frames[0].rotation)*sign>0.9,`rotation too weak for ${id}`);
  }
 }
});

test('scene records only rendered shots and applies same-window/cross-window settings even when paused',async()=>{
 const base=harness();const rotation=base.load('flowRotation');const motion=base.load('flowMotion');
 const settings={motion:'horizontal',horizontalDirection:'random',wholeLineLyrics:true,mgSelection:[0,1,2],mgPlayback:'rotate',showBlocks:true};
 let savedSettings={...settings};const handlers=new Map(),swaps=[];
 const frames=new Map();let frame=0;
 const pump=()=>{const list=[...frames.values()];frames.clear();list.forEach(fn=>fn());};
 const exports={};
 const source=fs.readFileSync(path.join(__dirname,'../src/ui/flowScene.ts'),'utf8');
 vm.runInNewContext(ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,{
  exports,console,crypto:{getRandomValues:array=>array},
  requestAnimationFrame:fn=>{frames.set(++frame,fn);return frame;},cancelAnimationFrame:id=>frames.delete(id),
  ResizeObserver:class {observe(){} disconnect(){}},
   document:{hidden:false,fonts:{ready:Promise.resolve()},createElement:()=>({clientWidth:1280,clientHeight:720,style:{},isConnected:true,classList:{add(){},remove(){},toggle(){},contains(){return false;}},prepend(){},remove(){}})},
  window:{addEventListener:(name,fn)=>{if(!handlers.has(name))handlers.set(name,new Set());handlers.get(name).add(fn);},removeEventListener:(name,fn)=>handlers.get(name)?.delete(fn)},
  require:specifier=>{
   if(specifier==='./flowRotation')return rotation;
   if(specifier==='./flowSettings')return {FLOW_SETTINGS_EVENT:'zilux2:flow-settings',FLOW_SETTINGS_KEY:'zilux2.flowSettings',flowSettings:()=>({...savedSettings}),normalizeFlowSettings:value=>value};
   if(specifier==='./flowCountdown')return {createFlowCountdown:()=>({update(){}})};
   if(specifier==='./flowHandoff')return {flowSongSignature:JSON.stringify};
   if(specifier==='./lyricFont')return {modeFont:()=>({})};
   if(specifier==='./overlapSettings')return {fxSnapshotSettings:()=>({})};
   if(specifier==='./collage/artwork')return {coverInks:()=>[]};
   if(specifier==='./collage/timeline')return {buildSpreads:(_,s)=>[0,1,2].map(i=>({id:String(i),ids:[i],start:i,move:motion.moveFor(String(i),s,'seed')}))};
   if(specifier==='./collage/press')return {createPress:(_,app,plan)=>{
    swaps.push(plan[0].move);
    return {dispose(){},render:t=>({row:plan[Math.floor(t)]})};
   }};
   if(specifier==='pixi.js')return {Application:class {renderer={resize(){}};async init(){} destroy(){}}};
   if(specifier==='./lyricTransparency')return {isLyricEffectTransparent:()=>false,onLyricEffectTransparency:()=>()=>{}};
   throw Error(specifier);
  }
 });
 const song={trackKey:'test',lyricOffsetMs:0};
 const preview=exports.createFlowScene(undefined,undefined,false);preview.setSong(song);await preview.ready();preview.update(500);
 assert.equal(rotation.readFlowHistory().step,0);preview.dispose();
 const scene=exports.createFlowScene();scene.setSong(song);await scene.ready();
 assert.equal(rotation.readFlowHistory().step,0);
 scene.update(500);assert.equal(rotation.readFlowHistory().step,1);
 for(let i=0;i<100;i++)scene.update(500);
 assert.equal(rotation.readFlowHistory().step,1);
 scene.update(1500);assert.equal(rotation.readFlowHistory().step,2);
 scene.setPalette(['#ffffff']);await Promise.resolve();await Promise.resolve();scene.update(1500);
 assert.equal(rotation.readFlowHistory().step,2);
 const send=(name,event)=>handlers.get(name)?.forEach(fn=>fn(event));
 send('zilux2:flow-settings',{detail:{...settings,motion:'rotation',rotationDirection:'clockwise',rotationZoom:'out'}});
 pump();await Promise.resolve();await Promise.resolve();
 assert.equal(swaps.at(-1).cameraMotion,'rotation');
 assert.ok(swaps.at(-1).camera.zoom>swaps.at(-1).cameraEnd.zoom);
 savedSettings={...settings,motion:'vertical',verticalDirection:'down'};
 const count=swaps.length;send('storage',{key:'unrelated'});assert.equal(swaps.length,count);
 send('storage',{key:'zilux2.flowSettings'});pump();await Promise.resolve();await Promise.resolve();
 assert.equal(swaps.at(-1).cameraMotion,'slide');
 assert.ok(swaps.at(-1).camera.y>0);
 scene.dispose();assert.equal(handlers.get('storage').size,0);assert.equal(handlers.get('zilux2:flow-settings').size,0);
});

test('save persists the normalized draft and broadcasts that exact snapshot',()=>{
 const {load,store,events}=harness();const settings=load('flowSettings');
 const result=settings.saveFlowSettings(settings.normalizeFlowSettings({motion:'rotation',rotationDirection:'counterclockwise',rotationZoom:'out',mgSelection:[1,2,3]}));
 const saved=JSON.parse(store.get('zilux2.flowSettings'));
 assert.equal(saved.motion,'rotation');assert.equal(saved.rotationZoom,'out');assert.deepEqual(saved.mgSelection,[1,2,3]);
 assert.equal(events.at(-1).type,'zilux2:flow-settings');assert.equal(events.at(-1).detail,result);
});

test('movement curves are cubic-bezier and drive the camera with slow-fast-slow easing',()=>{
 const {load}=harness();
 const {cameraAt,applyFlowMotion,flowCurveValue}=load('flowMotion');
 const {normalizeFlowSettings}=load('flowSettings');
 const settings=normalizeFlowSettings(null);
 assert.deepEqual([...settings.contentCurve],[0.215,0.61,0.355,1]);
 assert.deepEqual([...settings.exitCurve],[0.65,0,0.35,1]);
 assert.deepEqual([...settings.cameraCurve],[0.42,0,0.58,1]);
 assert.deepEqual([...settings.cameraZoomCurve],[0.42,0,0.58,1]);
 // 非法曲线回落默认，越界控制点夹回 x∈[0,1]、y∈[-0.4,1.4]
 assert.deepEqual([...normalizeFlowSettings({contentCurve:[2,-9,0.4,2]}).contentCurve],[1,-0.4,0.4,1.4]);
 assert.deepEqual([...normalizeFlowSettings({cameraCurve:'bad'}).cameraCurve],[0.42,0,0.58,1]);
 assert.deepEqual([...normalizeFlowSettings({cameraZoomCurve:[.1,0,.9,1,2]}).cameraZoomCurve],[0.42,0,0.58,1]);
 assert.deepEqual([...normalizeFlowSettings({exitCurve:[2,-9,0.4,2]}).exitCurve],[1,-0.4,0.4,1.4]);
 assert.deepEqual([...normalizeFlowSettings({exitCurve:'bad'}).exitCurve],[0.65,0,0.35,1]);
 const ease=p=>flowCurveValue(settings.cameraCurve,p);
 // 两端慢（起点/终点斜率接近 0）、中段快，证明是慢-快-慢的缓动曲线
 assert.ok(ease(0.05)<0.05);
 assert.ok(ease(0.95)>0.95);
 assert.ok((ease(0.01)-ease(0))/0.01<0.35);
 assert.ok((ease(1)-ease(0.99))/0.01<0.35);
 assert.ok((ease(0.51)-ease(0.49))/0.02>1);
 assert.equal(ease(0),0);assert.equal(ease(1),1);
 // 内容进场默认是缓出（先快后慢）：前 10% 走完明显多于 10%，末段速度趋近 0；旧默认存档升级后同样迁到缓出
 const content=p=>flowCurveValue(settings.contentCurve,p);
 assert.ok(content(0.1)>0.2);
 assert.ok(content(0.9)>0.9);
 assert.ok((content(0.25)-content(0.2))/0.05>(content(0.95)-content(0.9))/0.05);
 assert.ok((content(1)-content(0.99))/0.01<0.35);
 assert.deepEqual([...normalizeFlowSettings({contentCurve:[0.353,0.001,0.45,1]}).contentCurve],[0.215,0.61,0.355,1]);
 // 退场曲线默认是慢起—中段加速—缓停：首尾斜率接近 0，中段斜率显著大于 1，和进场曲线分开调。
 const closing=p=>flowCurveValue(settings.exitCurve,p);
 assert.ok((closing(0.05)-closing(0))/0.05<0.35);
 assert.ok((closing(1)-closing(0.95))/0.05<0.35);
 assert.ok((closing(0.55)-closing(0.45))/0.1>1);
 assert.ok(closing(0.1)<0.2);
 assert.equal(closing(0),0);assert.equal(closing(1),1);
 const frame=(value,time)=>cameraAt(value,time/4,1280,720,1,settings.cameraCurve,settings.cameraZoomCurve);
 for(const [direction,sign]of [['clockwise',1],['counterclockwise',-1]]){
  const value={...shot(),startTime:0,endTime:4};
  applyFlowMotion(value,{motion:'rotation',rotationDirection:direction,rotationZoom:'in'},'curve');
  let last=-Infinity,lastScale=-Infinity;
  for(let i=0;i<=40;i++){
   const result=frame(value,i/10);
   assert.equal(result.x,640);assert.equal(result.y,360);
   assert.ok(result.rotation*sign>=last);last=result.rotation*sign;
   assert.ok(result.scale>lastScale);lastScale=result.scale;
  }
  assert.deepEqual(frame(value,2),frame(value,2));
 }
 const slide={...shot(),startTime:0,endTime:4};
 applyFlowMotion(slide,{motion:'horizontal',horizontalDirection:'left'},'curve');
 assert.ok(frame(slide,0).x<640);assert.ok(frame(slide,0.5).x>frame(slide,0).x);
 // 滑动镜头沿 flow 方向单向前进并推近到位：起点偏上游、终点回到正中原始比例，
 // 不再每版来回反打（原地上下/左右拼动）。
 const vertical={...shot(),startTime:0,endTime:4};
 applyFlowMotion(vertical,{motion:'vertical',verticalDirection:'up'},'curve');
 const path=[0,0.25,0.5,0.75,1].map(t=>cameraAt(vertical,t,1280,720,1,settings.cameraCurve,settings.cameraZoomCurve));
 for(let i=1;i<path.length;i++){
  assert.ok(path[i].y>path[i-1].y,'slide camera keeps moving in one direction');
  assert.ok(path[i].scale>path[i-1].scale,'slide camera pushes in');
 }
 assert.ok(path[0].y<360);assert.ok(path[0].scale<1);
 assert.ok(Math.abs(path.at(-1).x-640)<1e-6&&Math.abs(path.at(-1).y-360)<1e-6);
 assert.ok(Math.abs(path.at(-1).scale-1)<1e-9&&path.at(-1).rotation===0);
});
