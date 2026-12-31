import { pageVisible, registerPage } from './pageLifecycle';
import type { LumiereMode, LumiereSongInput, LumiereStage } from './lyricStage';
import { lumiereThemeForCover } from './lyricStage';
import { isLyricEffectTransparent, onLyricEffectTransparency } from './lyricTransparency';
import { lyricClockPositionMs, lyricClockRate, onPlayer, playerState, peekUpcoming, getTransitionTarget } from './player';
import type { OnlineTrack } from '../online/types';
import { coverColorsOf, fallbackColors } from './coverColors';
import { flowHandoffFrame, flowSongSignature } from './flowHandoff';
import { readCrossfadeDebug } from './crossfadeDeck';
import type { StageTheme as Theme } from './lyricStage';

import { createOverlapScene, createWenflashScene } from './overlapScene';
import { perfEvent, perfMark, perfOn } from './perfProbe';

let previewPalette:string[]=[];
export function flowCoverPalette():string[]{return [...previewPalette];}
export type FlowStage = Pick<LumiereStage,'root'|'setMode'|'setSong'|'activate'|'deactivate'|'dispose'> & {setPalette(colors:string[]):void;setTheme(theme:Theme):void};
interface PlaybackSurface {
 readonly root:HTMLElement;
 update(positionMs:number):void;
 dispose():void;
 setSong(input:LumiereSongInput|null):void;
 setTheme(theme:Theme):void;
 setPalette(colors:string[]):void;
 resize():void;
 setUsageRecording(enabled:boolean):void;
}
interface StageServices {
 createFlowScene(painted:()=>void, failed:(e:unknown)=>void, record:boolean):PlaybackSurface;
 preloadLyricSong(track:OnlineTrack):Promise<LumiereSongInput>;
 lyricsBackgroundMode():Parameters<typeof lumiereThemeForCover>[0];
}
type Slot={scene:PlaybackSurface;song:LumiereSongInput;signature:string;colors:string[];ready:boolean;warmed:boolean;failed:boolean;position:number;expectedPosition:number;stamp:number};

/** At most two surfaces: the playing scene and one prepared/retiring neighbour. */
export function createFlowStage({createFlowScene,preloadLyricSong,lyricsBackgroundMode}:StageServices):FlowStage {
 const root=document.createElement('div');root.className='lyrics-stage is-flow';
 let overlap: 'overlap' | 'wenflash' | false = false;
 let current:Slot|null=null,standby:Slot|null=null,outgoing:Slot|null=null;
 // 切歌最贵的一步不是换歌本身，是「为下一首新建一整只 Pixi 运行时」：新 WebGL 上下文 +
 // 云母/字形图集冷启动，实测一个 102 镜头的段落首帧要 430ms，而同一只运行时里重建同一段
 // 只要 17ms。所以退场的舞台不销毁，留一只当备胎，下一首直接在这只热运行时里换歌。
 let spare:Slot|null=null;
 let song:LumiereSongInput|null=null,palette:string[]=[],theme:Theme|null=null;
  let active=false,disposed=false,raf=0,token=0,pendingKey='',retryAt=0;
  let anchor=0,stamp=0,playing=false,playbackRate=1,transitionAt=0;
  /** 外层的 .lyrics-stage.is-flow 跟着当前档位（flow / overlap / wenflash）挂透明覆盖类，供页面级 CSS 恢复壁纸层。 */
  const syncTransparency=()=>{const on=isLyricEffectTransparent(overlap||'flow');root.classList.toggle('is-lyric-transparent',on);};
  const offTransparency=onLyricEffectTransparency(()=>syncTransparency());
  syncTransparency();
  let liveTimer=0,lastFrameAt=0;
 let cueCheckedAt=-Infinity,cue= {phase:'idle',nextTitle:'',bStartFileMs:0};
 let unsubscribe:(()=>void)|null=null;
 const activeMode=()=>overlap||'flow';
 const withModeFont=(base:Theme,input:LumiereSongInput|null):Theme=>{
  const text=input?.lines.map(line=>line.text).join(' ')??'';
  const font=lumiereThemeForCover('solid',null,text,activeMode()).fontFamily;
  if(font)return {...base,fontFamily:font};
  const next={...base};delete next.fontFamily;return next;
 };
 const currentKey=()=>{const track=playerState().track;return track?`${track.source}:${track.id}`:'';};
  const background=new URLSearchParams(window.location.search).get('scene')==='backgroundLyrics';
  const liveOutput=typeof document!=='undefined'&&document.documentElement?.classList?.contains('is-live-output')===true;
 const release=(slot:Slot|null)=>{if(!slot)return;perfEvent('flow.release');const startedAt=perfOn()?performance.now():0;slot.scene.dispose();if(startedAt)perfMark('flow.release.dispose',startedAt);};
 const takeSpare=():Slot|null=>{const slot=spare;spare=null;return slot;};
 /** 退场舞台不销毁：藏起来留作备胎，下一首直接在这只热运行时里换歌，省掉整只运行时的冷启动。 */
 const retire=(slot:Slot|null)=>{if(!slot)return;if(spare&&spare!==slot){release(slot);return;}perfEvent('flow.retire');slot.ready=false;slot.position=0;slot.expectedPosition=0;slot.scene.setUsageRecording(false);slot.scene.root.style.opacity='0';slot.scene.root.style.transform='';spare=slot;};

 function promote(slot:Slot){
  if(!active||!slot.ready||slot.song.trackKey!==currentKey()||slot===current)return;
  perfEvent('flow.promote');
  release(outgoing);outgoing=current;current=slot;if(standby===slot)standby=null;
  current.scene.setUsageRecording(true);
  if(outgoing){outgoing.scene.setUsageRecording(false);outgoing.stamp=performance.now();}
  transitionAt=performance.now();
  root.classList.remove('is-failed');root.classList.add('is-ready','is-painted','is-content');
 }
 function createSlot(input:LumiereSongInput,colors:string[],forcedTheme?:Theme):Slot{
  const pooled=takeSpare();
  if(pooled){
   const startedAt=perfOn()?performance.now():0;
   pooled.song=input;pooled.signature=flowSongSignature(input);pooled.colors=[...colors];
    pooled.ready=false;pooled.failed=false;pooled.position=0;pooled.expectedPosition=0;pooled.stamp=performance.now();
   pooled.scene.setPalette(colors);
   const pooledTheme=forcedTheme??theme;if(pooledTheme)pooled.scene.setTheme(withModeFont(pooledTheme,input));
   pooled.scene.setSong(input);
    // 复用的运行时不会再触发 onPainted。已经画过的热运行时在微任务里同步换歌并推一帧，
    // 不向 rAF 借“已经画好”的确认：直播窗被遮挡时 rAF 可能整段停住，画面仍要照常切歌。
    const confirmPooled=()=>{
     if(disposed)return;
     if(pooled.failed){
      if(pooled===standby){standby=null;release(pooled);pendingKey='';retryAt=performance.now()+3000;}
      else if(pooled===current){current=null;release(pooled);root.classList.add('is-failed');root.classList.remove('is-ready','is-painted');}
      else if(pooled===spare){spare=null;release(pooled);}
      return;
     }
     if(pooled!==current&&pooled!==standby)return;
     if(pooled.warmed)pooled.scene.update(pooled.expectedPosition);
     if(disposed||pooled.failed||(pooled!==current&&pooled!==standby))return;
     pooled.ready=true;
     if(pooled===current){root.classList.remove('is-failed');root.classList.add('is-ready','is-painted');}
     else if(pooled.song.trackKey===currentKey())promote(pooled);
    };
    if(pooled.warmed)void Promise.resolve().then(confirmPooled);
    else requestAnimationFrame(confirmPooled);
   if(startedAt)perfMark('flow.reuseSlot',startedAt);
   return pooled;
  }
  let slot:Slot;
  const makeScene=overlap==='wenflash'?createWenflashScene:overlap?createOverlapScene:createFlowScene;
  const scene=makeScene(()=>{
   slot.warmed=true;slot.failed=false;slot.ready=true;
   if(slot===current){root.classList.remove('is-failed');root.classList.add('is-ready','is-painted');}
   else if(slot===standby&&slot.song.trackKey===currentKey())promote(slot);
  },(error:unknown)=>{
   slot.failed=true;
   console.warn('[flow] scene preparation failed',error);
   if(slot===standby){standby=null;release(slot);pendingKey='';retryAt=performance.now()+3000;}
   else if(slot===current){current=null;release(slot);retryAt=performance.now()+3000;root.classList.add('is-failed');root.classList.remove('is-ready','is-painted');}
   else if(slot===spare){spare=null;release(slot);}
  },false);
  slot={scene,song:input,signature:flowSongSignature(input),colors:[...colors],ready:false,warmed:false,failed:false,position:0,expectedPosition:0,stamp:performance.now()};
  {const startedAt=perfOn()?performance.now():0;scene.root.style.opacity='0';root.append(scene.root);scene.setPalette(colors);const slotTheme=forcedTheme??theme;if(slotTheme)scene.setTheme(withModeFont(slotTheme,input));scene.setSong(input);scene.resize();if(startedAt)perfMark('flow.createSlot',startedAt);}
  return slot;
 }
 /** 预建备场时就把「这首歌自己的主题」算出来：切歌瞬间歌词页再推一次主题时签名相同，
  *  scene.setTheme 直接短路，省掉一次整场清空重建（大段落重建能到 200ms 以上）。 */
 const themeForSong=(input:LumiereSongInput,colors:string[]):Theme=>withModeFont(
  lumiereThemeForCover(lyricsBackgroundMode(),colors,input.lines.map(line=>line.text).join(' ')),input);
 function accept(input:LumiereSongInput){perfEvent('flow.accept');
  if(!active||input.trackKey!==currentKey()||(overlap&&!input.lines.length))return;
  const signature=flowSongSignature(input);
  if(current?.song.trackKey===input.trackKey){
   if(current.signature!==signature){current.song=input;current.signature=signature;current.scene.setSong(input);}
   return;
  }
  if(standby?.song.trackKey===input.trackKey){
   if(standby.signature!==signature){standby.song=input;standby.signature=signature;standby.scene.setSong(input);}
   if(standby.ready)promote(standby);
   return;
  }
  if(!current){current=createSlot(input,palette,themeForSong(input,palette));current.scene.root.style.opacity='1';current.scene.setUsageRecording(true);return;}
  ++token;pendingKey='';retire(outgoing);outgoing=null;retire(standby);standby=createSlot(input,palette,themeForSong(input,palette));
 }
 function prepareUpcoming(){
  if(!active||disposed||outgoing||(overlap&&!current?.ready)||performance.now()<retryAt)return;
  const key=currentKey();
  if(current&&current.song.trackKey!==key)return;
  let target=getTransitionTarget()??peekUpcoming()?.track??null;
  let expectedPosition=0;
  if(background){
   try{const snapshot=JSON.parse(localStorage.getItem('zilux2.flowUpcoming')||'null');if(!snapshot||snapshot.forTrack!==key)return;target=snapshot.track??null;expectedPosition=Math.max(0,Number(snapshot.positionMs)||0);}catch{return;}
  }else{
   if(performance.now()-cueCheckedAt>=500){cue=readCrossfadeDebug();cueCheckedAt=performance.now();}
   if(target&&(cue.phase==='prepared'||cue.phase==='fading')&&cue.nextTitle===target.title)expectedPosition=Math.max(0,cue.bStartFileMs-(target.startAt??0)*1000);
  }
  const nextKey=target?`${target.source}:${target.id}`:'';
  if(!target||nextKey===key){if(pendingKey||standby){++token;retire(standby);standby=null;pendingKey='';}return;}
  if(standby?.song.trackKey===nextKey){standby.expectedPosition=expectedPosition;return;}
  if(nextKey===pendingKey)return;
  const request=++token;pendingKey=nextKey;retire(standby);standby=null;
  void Promise.all([
   preloadLyricSong(target),
   coverColorsOf(target).catch(()=>null),
  ]).then(([input,colors])=>{
   if(!active||disposed||request!==token)return;
   const palette=(colors??fallbackColors(`${target.title}|${target.artist}`)).palette;
   standby=createSlot(input,palette,themeForSong(input,palette));
   standby.expectedPosition=expectedPosition;standby.scene.update(expectedPosition);
  }).catch(error=>{
   if(request!==token)return;pendingKey='';retryAt=performance.now()+3000;
   console.warn('[flow] upcoming song preparation failed',error);
  });
 }
  const sync=()=>{
   const state=playerState();anchor=lyricClockPositionMs();stamp=performance.now();playing=state.playing;playbackRate=lyricClockRate();
  if(standby?.ready&&standby.song.trackKey===currentKey())promote(standby);
  prepareUpcoming();
 };
  const frame=(fromLivePump=false)=>{
   raf=0;if(!active||disposed)return;
   try{
    if(!document.hidden||liveOutput){
    const now=performance.now(),key=currentKey();
    if(!fromLivePump)lastFrameAt=now;
    if(current?.song.trackKey!==key&&(!standby||standby.song.trackKey!==key)&&song?.trackKey===key&&now>=retryAt)accept(song);
    if(current){
      const position=current.song.trackKey===key?anchor+(playing?(now-stamp)*playbackRate:0):current.position+(playing?(now-current.stamp)*playbackRate:0);
     current.position=position;current.stamp=now;current.scene.update(position);
     // update 可能同步触发 onError 释放当前场景，不能在同一帧继续访问它。
     if(current && outgoing){
      const mix=flowHandoffFrame(now-transitionAt);
      outgoing.scene.update(outgoing.position+(playing?(now-outgoing.stamp)*playbackRate:0));
      outgoing.scene.root.style.opacity=String(mix.outgoingAlpha);outgoing.scene.root.style.transform=`translateX(${mix.outgoingX}px)`;
      current.scene.root.style.opacity=String(mix.incomingAlpha);current.scene.root.style.transform=`translateX(${mix.incomingX}px)`;
      if(mix.done){perfEvent('flow.handoff.done');retire(outgoing);outgoing=null;current.scene.root.style.transform='';pendingKey='';prepareUpcoming();}
     }else if(current){current.scene.root.style.opacity='1';current.scene.root.style.transform='';}
    }
    if(standby&&(!standby.ready||standby.position!==standby.expectedPosition)){standby.position=standby.expectedPosition;standby.scene.update(standby.expectedPosition);}
   }
    raf=requestAnimationFrame(() => frame());
   }catch(error){
    console.error('[flow] scene frame failed',error);
    // 不再把已经抛错的场景留在 rAF/直播泵里空转；释放运行时，由舞台监控决定是否重试。
    deactivate();root.classList.add('is-failed');
   }
  };
  // 被游戏/主窗遮住的输出窗 rAF 会被 WebView2 降频；直播仍在取帧，用独立 30Hz 泵接手。
  // 和 pixi/candy 的活泵一样，只记录 rAF 路径的时间戳：泵自己的帧不能反过来让下一次泵误以为 rAF 还活着。
  const liveTick=()=>{if(!active||disposed)return;const now=performance.now();if(now-lastFrameAt<28)return;cancelAnimationFrame(raf);raf=0;frame(true);};
  const startLivePump=()=>{if(liveOutput&&active&&!disposed&&!liveTimer)liveTimer=window.setInterval(liveTick,33);};
  const stopLivePump=()=>{if(liveTimer)window.clearInterval(liveTimer);liveTimer=0;};
  /** 歌词页不在台上：整条 rAF 停掉（切回来先 sync() 对齐播放位置，视觉不跳）。 */
  const suspend=()=>{cancelAnimationFrame(raf);raf=0;stopLivePump();};
  const resume=()=>{if(!active||disposed||raf)return;sync();raf=requestAnimationFrame(() => frame());startLivePump();};
 // 直播输出不受舞台页签/窗口可见性调度：被主窗或游戏遮住时 rAF 可以暂停，但 30Hz 活泵必须继续。
 if(!liveOutput){
  registerPage('lyrics',{onShow:resume,onHide:suspend});
  if(!pageVisible('lyrics'))suspend();
 }
  const deactivate=()=>{
   active=false;++token;pendingKey='';cancelAnimationFrame(raf);raf=0;stopLivePump();unsubscribe?.();unsubscribe=null;
  release(current);release(standby);release(outgoing);release(spare);current=standby=outgoing=null;spare=null;
  root.classList.remove('is-on','is-ready','is-painted');
 };
 return {
  root,
  setPalette(colors){previewPalette=[...colors];palette=[...colors];const key=currentKey();for(const slot of [current,standby])if(slot?.song.trackKey===key&&JSON.stringify(slot.colors)!==JSON.stringify(colors)){slot.colors=[...colors];slot.scene.setPalette(colors);}},
  setMode(mode:LumiereMode){const next=(mode==='overlap'||mode==='wenflash'?mode:false) as false|'overlap'|'wenflash';if(next!==overlap){deactivate();overlap=next;}syncTransparency();},
  // 换歌滑出的旧画面不该被重新上色：它只剩 450ms，重建一次整场却正好落在切歌帧上。
  setTheme(next:Theme){perfEvent('flow.stage.setTheme');theme=next;for(const slot of [current,standby])if(slot)slot.scene.setTheme(withModeFont(next,slot.song));},
  setSong(input){song=input;if(input)accept(input);root.classList.toggle('is-content',!!input&&(!overlap||input.lines.length>0));},
  activate(){
   if(active||disposed)return;active=true;root.classList.remove('is-failed');root.classList.add('is-on');
   sync();if(song)accept(song);unsubscribe=onPlayer(sync);lastFrameAt=performance.now();frame();startLivePump();
  },
  deactivate,
  dispose(){disposed=true;deactivate();offTransparency();root.classList.remove('is-lyric-transparent');root.remove();},
 };
}
