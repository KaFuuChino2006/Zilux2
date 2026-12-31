import { createFlowCountdown } from './flowCountdown';
import { flowSongSignature } from './flowHandoff';
import { FLOW_SETTINGS_EVENT, FLOW_SETTINGS_KEY, flowSettings, normalizeFlowSettings, type FlowSettings } from './flowSettings';
import { readFlowHistory, recordFlowCompositions } from './flowRotation';
import type { LumiereSongInput, StageTheme } from './lyricStage';
import { fxSnapshotSettings, type OverlapSettings } from './overlapSettings';
import { buildSpreads } from './collage/timeline';
import { coverInks, type Pixi } from './collage/artwork';
import { createPress } from './collage/press';
import { isLyricEffectTransparent, onLyricEffectTransparency } from './lyricTransparency';
import type { Application } from 'pixi.js';

export function createFlowScene(onPainted?:()=>void, onError?:(error:unknown)=>void,
  record=true, preview?:OverlapSettings) {
  const root=document.createElement('div');
  root.className='zl-flow-scene';
  root.style.cssText='position:absolute;inset:0;overflow:hidden;background:#100f13';
  const countdown=createFlowCountdown(root);
  let style=flowSettings(), fx=preview??fxSnapshotSettings('flow');
  let song:LumiereSongInput|null=null, signature='', font='';
  let colors:string[]=[];
  let history=readFlowHistory(),seed='';
  const seen=new Set<string>();
  let app:Application|undefined, pixi:Pixi|undefined, press:ReturnType<typeof createPress>|undefined;
  let loading:Promise<void>|undefined;
  let renderedAt=Number.NaN;
  let lastPrint:ReturnType<ReturnType<typeof createPress>['render']>|undefined;
  let disposed=false, painted=false, dirty=true, frame=0, position=0;
  /** 透明背景模式：根底色/纸底/纸片层全部跳过，只留歌词与前景；独立于用户背景设置。 */
  function syncTransparency():boolean{
    const on=isLyricEffectTransparent('flow');
    root.classList.toggle('is-lyric-transparent',on);
    root.style.background=on?'transparent':'#100f13';
    const host=root.parentElement;
    if(host?.classList.contains('ts-preview-stage'))host.classList.toggle('is-lyric-transparent',on);
    return on;
  }
  let transparentNow=syncTransparency();
  const fail=(error:unknown)=>{
    if(disposed)return;
    if(onError)onError(error);
    else console.error('[拼合] 无法绘制',error);
  };
  const resize=new ResizeObserver(()=>{
    if(app && (root.clientWidth!==app.screen.width || root.clientHeight!==app.screen.height)) invalidate();
  });

  function draw(playback=false){
    cancelAnimationFrame(frame);
    frame=0;
    if(disposed)return;
    const transparent=syncTransparency();
    if(!app || !pixi || !root.clientWidth || !root.clientHeight)return;
    try {
      const transparencyChanged=transparent!==transparentNow;
      transparentNow=transparent;
      if(dirty){
        renderedAt=Number.NaN;
        dirty=false;
        press?.dispose();
        press=undefined;
        const resolution=style.postProcessTextureCompression?Math.min(1,style.textureResolution):style.textureResolution;
        app.renderer.resize(root.clientWidth,root.clientHeight,resolution);
        if(song){
          const plan=buildSpreads(song,style,seed,history);
          press=createPress(pixi,app,plan,song,style,fx,coverInks(colors),font||'Microsoft YaHei');
        }
      }
      if(!press || !song){
        countdown.update(null,0,'#ffffff');
        app.render();
        return;
      }
      const ms=position+song.lyricOffsetMs;
      if(renderedAt!==ms || !lastPrint || transparencyChanged){
        lastPrint=press.render(ms/1000);
        renderedAt=ms;
        countdown.update(song,ms,lastPrint.color);
      }
      const {row}=lastPrint;
      if(!painted){painted=true;onPainted?.();}
      if(playback && record && !preview && style.showBlocks && !document.hidden && root.isConnected
        && ms>=row.start*1000 && !seen.has(row.id)){
        seen.add(row.id);
        recordFlowCompositions(row.ids);
      }
    } catch(error) {fail(error);}
  }

  async function initialize(){
    const [engine]=await Promise.all([import('pixi.js'),document.fonts.ready]);
    if(disposed)return;
    pixi=engine;
    const instance=new engine.Application();
    await instance.init({preference:'webgl',antialias:true,useBackBuffer:true,backgroundAlpha:0,autoStart:false,autoDensity:true});
    // 播放、预载和面板共用 Pixi 缓存。关闭一块画布不能释放其它画布仍在用的纹理。
    if(disposed){instance.destroy({removeView:true,releaseGlobalResources:false},{children:true});return;}
    app=instance;
    root.prepend(instance.canvas);
    resize.observe(root);
    draw();
  }
  function ready(){
    if(disposed || !root.isConnected)return Promise.resolve();
    return loading??=initialize().catch(fail);
  }
  function invalidate(){
    dirty=true;
    if(!disposed && app && !frame)frame=requestAnimationFrame(()=>draw());
  }
  function setStyle(value:FlowSettings){
    style=normalizeFlowSettings(value);
    invalidate();
  }
  function local(event:Event){
    fx=fxSnapshotSettings('flow');
    setStyle((event as CustomEvent<FlowSettings>).detail??flowSettings());
  }
  function storage(event:StorageEvent){
    if(!event.key || event.key===FLOW_SETTINGS_KEY || event.key==='zilux2.flow.fxSnapshot.v1'){
      fx=fxSnapshotSettings('flow',true);
      setStyle(flowSettings());
    }
  }
  if(!preview){
    window.addEventListener(FLOW_SETTINGS_EVENT,local);
    window.addEventListener('storage',storage);
  }
  // 拨动「透明背景」开关时即使暂停预览也立刻重画一帧，让纸底/纸片层马上出现或消失。
  const offTransparency=onLyricEffectTransparency(id=>{
    if(id==='flow' && !disposed)draw(false);
  });
  return {
    root,ready,setStyle,refresh:invalidate,
    setFx(next:OverlapSettings){fx=next;invalidate();},
    setUsageRecording(enabled:boolean){record=enabled;},
    setPalette(next:string[]){
      if(next.join('|')===colors.join('|'))return;
      colors=next.slice();
      invalidate();
    },
    setTheme(theme:StageTheme){
      const next=theme.fontFamily?.trim()??'';
      if(font!==next){font=next;invalidate();}
    },
    setSong(next:LumiereSongInput|null){
      const key=JSON.stringify([flowSongSignature(next),next?.durationMs]);
      if(signature===key)return;
      if(song?.trackKey!==next?.trackKey){
        history=readFlowHistory();
        seed=crypto.getRandomValues(new Uint32Array(1))[0].toString(36);
        seen.clear();
      }
      song=next;
      signature=key;
      invalidate();
    },
    update(ms:number){
      if(disposed)return;
      position=Number.isFinite(ms)?ms:0;
      if(app)draw(true);
      else void ready();
    },
    resize(){if(app)invalidate();else void ready();},
    dispose(){
      if(disposed)return;
      disposed=true;
      cancelAnimationFrame(frame);
      window.removeEventListener(FLOW_SETTINGS_EVENT,local);
      window.removeEventListener('storage',storage);
      offTransparency();
      resize.disconnect();
      press?.dispose();
      app?.destroy({removeView:true,releaseGlobalResources:false},{children:true});
      const host=root.parentElement;
      if(host?.classList.contains('ts-preview-stage'))host.classList.remove('is-lyric-transparent');
      root.remove();
    },
  };
}
