const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const ts=require('typescript');
function moduleCode(name){return ts.transpileModule(fs.readFileSync(path.join(__dirname,'../src/ui',name+'.ts'),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;}
function pure(name){const exports={};vm.runInNewContext(moduleCode(name),{exports,require:specifier=>pure(specifier.slice(2))});return exports;}
const song=id=>({trackKey:'qq:'+id,title:id,artist:'Artist',album:'',durationMs:20000,lyricOffsetMs:0,lines:[{text:id,timeMs:5000,durationMs:3000,words:[{text:id,startMs:5000,endMs:8000}]}]});
const flush=async()=>{for(let i=0;i<20;i++)await Promise.resolve();};
test('countdown has 12 deterministic styles, follows the lyric clock and fades on singing',()=>{
 const {FLOW_COUNTDOWN_STYLES,flowCueFrame}=pure('flowCountdown');assert.equal(FLOW_COUNTDOWN_STYLES.length,12);
 const input=song('A');assert.equal(flowCueFrame(input,1000),null);
 assert.equal(flowCueFrame(input,2100).count,3);assert.equal(flowCueFrame(input,3100).count,2);assert.equal(flowCueFrame(input,4100).count,1);
 assert.ok(flowCueFrame(input,5100).alpha<1);assert.equal(flowCueFrame(input,5220),null);
 assert.deepEqual(flowCueFrame(input,3500),flowCueFrame(input,3500));
 const delayed=song('late');delayed.lines[0].words[0].startMs=6000;
 assert.ok(flowCueFrame(delayed,5500));assert.equal(flowCueFrame(delayed,6220),null);
 const styles=new Set();for(let i=0;i<200;i++)styles.add(flowCueFrame(song(String(i)),3000).style);assert.equal(styles.size,12);
});
for(const mode of ['flow','overlap','wenflash'])test(mode+' hands off to the preloaded next surface',async()=>{
 let now=0,nextTrack={source:'qq',id:'B',title:'B',artist:'Artist'},state={track:{source:'qq',id:'A'},positionMs:6000,playing:true};
 const listeners=new Set(),raf=new Map(),scenes=[],themeModes=[];let nextRaf=0,loads=0;
 const node=()=>({style:{},classList:{add(){},remove(){},toggle(){}},append(){},remove(){}});
 const exports={};
 const makeSurface=(onPainted,_onError,recordUsage)=>{
    const value={root:node(),disposed:false,usage:recordUsage,positions:[],setSong:input=>value.song=input,setPalette(){},setTheme:theme=>value.theme=theme,refresh(){},setUsageRecording:enabled=>value.usage=enabled,resize:()=>Promise.resolve().then(onPainted),update:position=>value.positions.push(position),dispose:()=>{value.disposed=true;}};scenes.push(value);return value;
   };
 vm.runInNewContext(moduleCode('flow'),{
  exports,console,URLSearchParams,window:{location:{search:''}},document:{hidden:false,createElement:node},performance:{now:()=>now},
  requestAnimationFrame:fn=>{const id=++nextRaf;raf.set(id,fn);return id;},cancelAnimationFrame:id=>raf.delete(id),
  require:specifier=>{
   if(specifier==='./flowHandoff')return pure('flowHandoff');
   if(specifier==='./player')return {playerState:()=>state,lyricClockPositionMs:()=>state.positionMs,lyricClockRate:()=>state.rate??1,onPlayer:fn=>{listeners.add(fn);fn();return()=>listeners.delete(fn);},peekUpcoming:()=>nextTrack?{track:nextTrack}:null,getTransitionTarget:()=>null};
   if(specifier==='./pageLifecycle')return {pageVisible:()=>true,registerPage(){}};
   if(specifier==='./perfProbe')return {perfOn:()=>false,perfEvent(){},perfMark(){},perfMarkSlow(){},perfTime:(n,run)=>run(),perfTimeAsync:(n,run)=>run(),startPerfMonitor(){}};
   if(specifier==='./lyricStage')return {lumiereThemeForCover:(_bg,_palette,_text,fontMode)=>{if(fontMode)themeModes.push(fontMode);return {backgroundColor:'#000000',primaryColor:'#ffffff',accentColor:'#ffffff',secondaryColor:'#ffffff',fontFamily:fontMode?fontMode+' font':undefined,fontStyle:'sans',animationIntensity:1};}};
   if(specifier==='./lyricFont')return {lyricDominantLang:()=> 'en',lyricFontFamilyForMode:()=>''};
   if(specifier==='./crossfadeDeck')return {readCrossfadeDebug:()=>({phase:'prepared',nextTitle:'B',bStartFileMs:2500})};
   if(specifier==='./coverColors')return {coverColorsOf:async()=>({palette:['#123456']}),fallbackColors:()=>({palette:['#123456']})};
   if(specifier==='./overlapScene')return {createOverlapScene:makeSurface,createWenflashScene:makeSurface};
   if(specifier==='./lyricTransparency')return {isLyricEffectTransparent:()=>false,onLyricEffectTransparency:()=>()=>{}};
   throw new Error(specifier);
  },
 });
 const stage=exports.createFlowStage({
  createFlowScene(...args){assert.equal(mode,'flow','only 拼合 may use this renderer');return makeSurface(...args);},
  preloadLyricSong:async track=>{loads++;return song(track.id);},lyricsBackgroundMode:()=>'solid',
 });stage.setMode(mode);
 if(mode!=='flow'){
  stage.setSong({...song('A'),lines:[]});stage.activate();await flush();
  assert.equal(scenes.length,0);assert.equal(loads,0);
 }
 stage.setSong(song('A'));stage.activate();await flush();
 assert.ok(themeModes.includes(mode),mode+' must resolve its own font slot');
 assert.equal(scenes[0].theme.fontFamily,mode+' font',mode+' scene theme must carry its own font');
 listeners.forEach(fn=>fn());await flush();
 assert.equal(loads,1);assert.equal(scenes.length,2);assert.equal(scenes[1].song.trackKey,'qq:B');
 assert.ok(scenes[1].positions.includes(2500),'planned crossfade entry was not pre-rendered');assert.equal(scenes[1].usage,false);
 const step=time=>{now=time;const pending=[...raf.values()];raf.clear();pending.forEach(fn=>fn());};
 step(100);const oldPosition=scenes[0].positions.at(-1);
 state={...state,track:{source:'qq',id:'B'},positionMs:0};nextTrack=null;listeners.forEach(fn=>fn());
 stage.setSong({...song('B'),durationMs:20001});
 assert.equal(scenes[1].usage,true);assert.equal(scenes[0].usage,false);
 assert.equal(scenes.length,2,'duration refinement rebuilt the warmed scene');
 step(325);assert.ok(Number(scenes[1].root.style.opacity)>0&&Number(scenes[1].root.style.opacity)<1);
 assert.ok(scenes[0].positions.at(-1)>oldPosition,'outgoing animation stopped during handoff');
 assert.equal(Number(scenes[0].root.style.opacity),1);
 // 2026-11 起退场舞台不再销毁，而是留成 spare 复用（新建一只 Pixi 运行时≈430ms、复用≈0）。
 // 契约因此从「outgoing 被 dispose」改成「outgoing 被 retire：透明、停用录制、留在池里」。
 step(600);assert.equal(scenes[0].disposed,false,'retired surface must stay alive as spare');
 assert.equal(scenes[0].root.style.opacity,'0');assert.equal(scenes[0].usage,false);
 assert.equal(scenes[1].disposed,false);assert.equal(scenes[1].root.style.opacity,'1');
 nextTrack={source:'qq',id:'C',title:'C',artist:'Artist'};listeners.forEach(fn=>fn());await flush();
 assert.equal(scenes.length,2,'pooling must reuse the spare instead of building a third surface');
 assert.equal(scenes.filter(scene=>!scene.disposed).length,2);
 // 池里的热运行时由微任务直接确认并接班，不依赖下一次 rAF；被遮住的直播窗也能正常轮到 C。
 state={...state,track:{source:'qq',id:'C'},positionMs:0};nextTrack=null;listeners.forEach(fn=>fn());
 assert.equal(scenes[0].usage,true,'warm spare takes over without another rAF tick');
 assert.equal(scenes[1].usage,false,'the previous current surface steps down during handoff');
 step(650);assert.ok(scenes[0].positions.at(-1)>0,'promoted pooled surface is driven by the frame loop');
 state={...state,track:{source:'qq',id:'D'},positionMs:0};nextTrack=null;listeners.forEach(fn=>fn());stage.setSong(song('D'));await flush();
 assert.equal(scenes.filter(scene=>!scene.disposed).length,2,'manual skip created a third live surface');
 step(1200);assert.equal(scenes.filter(scene=>!scene.disposed).length,2,'after handoff exactly current + spare may stay alive');
 stage.dispose();assert.ok(scenes.every(scene=>scene.disposed));assert.equal(listeners.size,0);
});
