import {effectPreview} from './effectPreview';
import { h, icon, toast } from './dom';
import { installSettingsSections } from './settingsSections';
import { flowCoverPalette } from './flow';
import type { LumiereSongInput } from './lyricStage';
import { createFlowScene } from './flowScene';
import { FLOW_CURVES, FLOW_DEFAULTS, FLOW_RANGES, FLOW_SWITCHES, flowSettings, normalizeFlowSettings, saveFlowSettings, type FlowCurveKey, type FlowSettings } from './flowSettings';
import { FLOW_CURVE_DEFAULTS } from './flowMotion';
import { OVERLAP_DEFAULTS, OVERLAP_RANGES, fxSnapshotSettings, saveFxSnapshot, type OverlapSettings } from './overlapSettings';
import {
 FLOW_COMPOSITION_COUNT,
 FLOW_COMPOSITION_ORDER,
 FLOW_MG_STYLES,
 FLOW_ORIGINAL_STYLES,
} from './flowMg';

const FLOW_SECTIONS = [
  {id: 'preset', label: '预设', titles: ['风格预设', '配色']},
  {id: 'lyrics', label: '歌词', titles: ['歌词']},
  {id: 'motion', label: '运镜', titles: ['运镜']},
  {id: 'exit', label: '退场', titles: ['退场与镜头']},
  {id: 'composition', label: '构图', titles: ['构图']},
  {id: 'print', label: '画质', titles: ['印刷与画质']},
];

/** 拼合以前跟着重合走的退场/镜头参数；现在存自己那份，只在这里调。 */
const FLOW_FX_KEYS = new Set(['exitSeconds', 'holdFade', 'ghostDrift', 'keywordGlow']);

function demo():LumiereSongInput {
 const texts=['让色彩随歌声流动','穿过每一束光','把未说完的话折成纸页','We move into another morning','直到整个世界慢慢安静'];
 return {trackKey:'flow-settings-demo',title:'色彩与构成',artist:'Zilux2',album:'',durationMs:24000,lyricOffsetMs:0,lines:texts.map((text,i)=>({text,translation:'',timeMs:1000+i*4400,durationMs:4000,words:Array.from(text).map((text,j,chars)=>({text,startMs:1000+i*4400+j*3600/chars.length,endMs:1000+i*4400+(j+1)*3600/chars.length}))}))};
}
let opened:HTMLElement|null=null;
export function openFlowSettingsSheet():void {
 if(opened)return;
 const previousFocus=document.activeElement as HTMLElement|null;
 let draft=flowSettings(),fxDraft:OverlapSettings=fxSnapshotSettings('flow'),disposed=false,pending=0,galleryScroll=0;
 const timeline=effectPreview(demo(),'advance');
 const rows=h('div',{class:'ts-groups'});
 const preview=h('div',{class:'ts-preview-stage',style:'position:relative'});
 const status=h('div',{class:'ts-preview-hint',text:'独立预览 · 修改参数只作用于这里，保存后应用到播放器'});
 const scene=createFlowScene(undefined,error=>{status.textContent=`预览不可用：${error instanceof Error?error.message:String(error)}`;},false,fxDraft);
 preview.append(scene.root);scene.setStyle(draft);scene.setPalette(flowCoverPalette());
 const update=()=>{draft=normalizeFlowSettings(draft);clearTimeout(pending);pending=window.setTimeout(()=>{if(!disposed){scene.setFx(fxDraft);scene.setStyle(draft);timeline.redraw();}},120);};
 function group(title:string){const content=h('div',{class:'ts-group'},h('div',{class:'ts-group-title',text:title}));rows.append(content);return content;}
 function segments(parent:HTMLElement,label:string,choices:readonly (readonly [string,string])[],current:string,pick:(id:string)=>void){
 const host=h('div',{class:'ts-seg',style:'flex-wrap:wrap'});
 for(const [id,text]of choices){const b=h('button',{class:`ts-seg-btn${id===current?' is-on':''}`,type:'button',text});b.onclick=()=>{host.querySelectorAll('button').forEach(item=>item.classList.toggle('is-on',item===b));pick(id);update();};host.append(b);}
 parent.append(h('div',{class:'ts-row'},h('div',{class:'ts-row-head'},h('span',{class:'ts-label',text:label})),host));
 }
 function render(){
 const oldGallery=rows.querySelector('.flow-mg-gallery');
 if(oldGallery)galleryScroll=oldGallery.scrollTop;
 rows.replaceChildren();
 const presets=group('风格预设');
 const presetNames=['封面彩绘','黑白印刷','霓虹信号','柔和纸艺'];
 presetNames.forEach((name,i)=>{const b=h('button',{class:'ts-btn',text:name,style:'margin:4px'});b.onclick=()=>{draft=normalizeFlowSettings(i===0?FLOW_DEFAULTS:i===1?{...FLOW_DEFAULTS,background:'original',text:'original',inversion:true,mgMix:.4,postProcessGrain:.4}:i===2?{...FLOW_DEFAULTS,background:'custom',text:'custom',paper:'#10142f',ink:'#9bffe7',accent:'#fa4eb8',mgSelection:[24,25,27],mgMix:1,postProcessRgbShift:.2,intensity:1.3}:{...FLOW_DEFAULTS,background:'custom',text:'custom',paper:'#eee0ca',ink:'#3d3646',accent:'#bc806e',mgSelection:[4,6],mgMix:1,glyphMotion:.5,intensity:.5,postProcessGrain:.1});render();update();};presets.append(b);});
 const color=group('配色');
 const modes=[['cover','封面'],['lyrics','随段落'],['custom','自定义'],['original','黑白']] as const;
 segments(color,'背景颜色',modes,draft.background,id=>{draft.background=id as FlowSettings['background'];});
 segments(color,'歌词颜色',modes,draft.text,id=>{draft.text=id as FlowSettings['text'];});
 for(const [key,label]of [['paper','背景底色'],['ink','歌词颜色'],['accent','几何强调色']] as const){const input=h('input',{type:'color',value:draft[key],'aria-label':label}) as HTMLInputElement;input.oninput=()=>{draft[key]=input.value;update();};color.append(h('div',{class:'ts-row'},h('div',{class:'ts-row-head'},h('span',{class:'ts-label',text:label}),input)));}
 color.append(h('div',{class:'ts-hint',text:'自定义颜色在对应的「自定义」档生效；随段落按歌词分镜换色，不分析情绪。'}));
 for(const name of ['歌词','运镜','构图','印刷与画质']){
 const section=group(name);
 if(name==='运镜'){
  segments(section,'运镜方式',[['mixed','多角度随机'],['horizontal','左右划入'],['vertical','上下划入'],['diagonal','四角划入'],['rotation','旋转']],draft.motion,id=>{draft.motion=id as FlowSettings['motion'];render();});
  if(draft.motion==='horizontal')segments(section,'划入方向',[['random','随机'],['left','从左划入'],['right','从右划入']],draft.horizontalDirection,id=>{draft.horizontalDirection=id as FlowSettings['horizontalDirection'];});
  if(draft.motion==='vertical')segments(section,'划入方向',[['random','随机'],['up','从上划入'],['down','从下划入']],draft.verticalDirection,id=>{draft.verticalDirection=id as FlowSettings['verticalDirection'];});
  if(draft.motion==='diagonal')segments(section,'划入方向',[['random','随机'],['top-left','左上'],['top-right','右上'],['bottom-left','左下'],['bottom-right','右下']],draft.diagonalDirection,id=>{draft.diagonalDirection=id as FlowSettings['diagonalDirection'];});
  if(draft.motion==='rotation')segments(section,'旋转方向',[['random','随机'],['clockwise','顺时针'],['counterclockwise','逆时针']],draft.rotationDirection,id=>{draft.rotationDirection=id as FlowSettings['rotationDirection'];});
   if(draft.motion==='rotation'||draft.motion==='mixed')segments(section,'旋转时缩放',[['random','随机'],['in','逐渐放大'],['out','逐渐缩小'],['none','保持大小']],draft.rotationZoom,id=>{draft.rotationZoom=id as FlowSettings['rotationZoom'];});
   section.append(h('div',{class:'ts-hint',text:'划入方向按画面进入的边缘命名；随机按镜头抽取，固定方向会持续保持。原「默认运镜」现为「上下划入」。'}));

   // 运动曲线：内容进出场与镜头各用一条 cubic-bezier，和樱花/零散/文闪一样直接拖控制点。
   const curveHint=h('div',{class:'ts-hint',text:'运动曲线（CSS cubic-bezier）：横轴是时间进度，纵轴是走完的比例；向左上弯是「先快后慢」（缓出，内容进场默认），向右下弯是「先慢后快」（缓入），拖两个控制点调整。'});
   section.append(curveHint);
   const curvePresets:[string,readonly [number,number,number,number]][]=[
     ['缓出',[.215,.61,.355,1]],
     ['顺滑',[.16,.92,.22,1]],
     ['标准',[.353,.001,.45,1]],
     ['利落',[.42,.92,.55,1]],
     ['急停',[.62,.02,.2,1]],
   ];
   const redrawCurves:Array<()=>void>=[];
   const presetRow=h('div',{class:'ts-seg',style:'flex-wrap:wrap'});
   for(const [name,curve]of curvePresets){
     const b=h('button',{class:'ts-seg-btn',type:'button',text:name});
     b.onclick=()=>{for(const key of FLOW_CURVES)draft[key]=[...curve] as [number,number,number,number];redrawCurves.forEach(draw=>draw());presetRow.querySelectorAll('button').forEach(item=>item.classList.toggle('is-on',item===b));update();};
     presetRow.append(b);
   }
   section.append(h('div',{class:'ts-row'},h('div',{class:'ts-row-head'},h('span',{class:'ts-label',text:'曲线预设'})),presetRow));
   const curveFields:[FlowCurveKey,string,string][]=[
     ['contentCurve','内容进场曲线','版画与文字进场、换版时的位移和显隐'],
     ['exitCurve','文字退场曲线','文字退场 / 消散的节奏（慢起加速或缓停）'],
     ['cameraCurve','镜头移动曲线','镜头平移与旋转的推进节奏'],
     ['cameraZoomCurve','镜头缩放曲线','推近 / 拉远的缩放节奏'],
   ];
   for(const [field,label,note]of curveFields){
     const cw=640,chh=240,inset=20;
     const canvas=h('canvas',{width:String(cw),height:String(chh),style:'display:block;width:100%;height:auto;touch-action:none;cursor:crosshair','aria-label':label}) as HTMLCanvasElement;
     const gw=cw-inset*2,gh=chh-inset*2;
     const px=(x:number)=>inset+x*gw;
     const py=(y:number)=>inset+(1.4-y)*gh/1.8;
     const draw=()=>{
       const ctx=canvas.getContext('2d');
       if(!ctx)return;
       const css=getComputedStyle(canvas);
       const ink=(css.getPropertyValue('--line-strong')||css.getPropertyValue('--muted')||'').trim()||'#888';
       const accent=(css.getPropertyValue('--accent')||'').trim()||'#3fae9c';
       ctx.clearRect(0,0,cw,chh);
       ctx.save();
       ctx.globalAlpha=.22;
       ctx.strokeStyle=ink;
       ctx.lineWidth=1;
       ctx.beginPath();
       for(let i=0;i<=8;i+=1){
         const gx=inset+i*gw/8,gy=inset+i*gh/8;
         ctx.moveTo(gx,inset);ctx.lineTo(gx,inset+gh);
         ctx.moveTo(inset,gy);ctx.lineTo(inset+gw,gy);
       }
       ctx.stroke();
       ctx.restore();
       // 对角虚线：曲线贴着它走就是匀速。
       ctx.save();
       ctx.globalAlpha=.4;
       ctx.strokeStyle=ink;
       ctx.lineWidth=1.5;
       ctx.setLineDash([6,6]);
       ctx.beginPath();
       ctx.moveTo(px(0),py(0));ctx.lineTo(px(1),py(1));
       ctx.stroke();
       ctx.restore();
       const [x1,y1,x2,y2]=draft[field];
       ctx.save();
       ctx.globalAlpha=.6;
       ctx.strokeStyle=ink;
       ctx.lineWidth=2;
       ctx.beginPath();
       ctx.moveTo(px(0),py(0));ctx.lineTo(px(x1),py(y1));
       ctx.moveTo(px(1),py(1));ctx.lineTo(px(x2),py(y2));
       ctx.stroke();
       ctx.restore();
       ctx.save();
       ctx.strokeStyle=accent;
       ctx.fillStyle=accent;
       ctx.lineWidth=4;
       ctx.lineCap='round';
       ctx.beginPath();
       ctx.moveTo(px(0),py(0));
       ctx.bezierCurveTo(px(x1),py(y1),px(x2),py(y2),px(1),py(1));
       ctx.stroke();
       for(const [x,y,r]of [[0,0,4],[x1,y1,9],[x2,y2,9],[1,1,4]] as const){
         ctx.beginPath();
         ctx.arc(px(x),py(y),r,0,Math.PI*2);
         ctx.fill();
       }
       ctx.restore();
     };
     let handle=-1;
     const moveHandle=(event:PointerEvent)=>{
       if(handle<0||!canvas.hasPointerCapture(event.pointerId))return;
       const box=canvas.getBoundingClientRect();
       const cx=(event.clientX-box.left)/box.width*cw;
       const cy=(event.clientY-box.top)/box.height*chh;
       const next=[...draft[field]] as [number,number,number,number];
       next[handle*2]=Math.max(0,Math.min(1,(cx-inset)/gw));
       next[handle*2+1]=Math.max(-0.4,Math.min(1.4,1.4-(cy-inset)/gh*1.8));
       draft[field]=next;
       draw();
       update();
     };
     canvas.onpointerdown=event=>{
       if(event.button!==0)return;
       const box=canvas.getBoundingClientRect();
       const cx=(event.clientX-box.left)/box.width*cw;
       const cy=(event.clientY-box.top)/box.height*chh;
       const [x1,y1,x2,y2]=draft[field];
       const d0=Math.hypot(cx-px(x1),cy-py(y1));
       const d1=Math.hypot(cx-px(x2),cy-py(y2));
       if(Math.min(d0,d1)>48)return;
       event.preventDefault();
       handle=d0<=d1?0:1;
       canvas.setPointerCapture(event.pointerId);
       moveHandle(event);
     };
     canvas.onpointermove=moveHandle;
     const release=(event:PointerEvent)=>{handle=-1;if(canvas.hasPointerCapture(event.pointerId))canvas.releasePointerCapture(event.pointerId);};
     canvas.onpointerup=release;
     canvas.onpointercancel=release;
     redrawCurves.push(draw);
     const resetCurve=h('button',{class:'ts-btn is-quiet',type:'button',text:'重置此曲线'});
     resetCurve.onclick=()=>{draft[field]=[...FLOW_CURVE_DEFAULTS[field]] as [number,number,number,number];draw();update();};
     section.append(h('div',{class:'ts-row'},h('div',{class:'ts-row-head'},h('span',{class:'ts-label',text:label}),resetCurve)),h('div',{class:'ts-hint',text:note}),canvas);
     draw();
   }
  }
 if(name==='构图'){
 segments(section,'播放方式',[['rotate','随机轮换'],['overlay','叠加播放']],draft.mgPlayback,id=>{draft.mgPlayback=id as FlowSettings['mgPlayback'];render();});
 const allIds=()=>FLOW_COMPOSITION_ORDER;
 const auto=h('button',{class:`ts-btn${!draft.mgSelection.length?' is-primary':''}`,text:'自动搭配'});auto.onclick=()=>{draft.mgSelection=[];draft.mgVariant=-1;render();update();};section.append(auto);
 const all=h('button',{class:'ts-btn',text:draft.mgPlayback==='rotate'?'全部轮换':'全部叠加',style:'margin-left:6px'});all.onclick=()=>{draft.mgSelection=allIds();draft.mgVariant=-1;render();update();};section.append(all);
 section.append(h('div',{class:'ts-hint',text:`共 ${FLOW_COMPOSITION_COUNT} 款构图 · 在下方滚动浏览，点击可多选`}));
 const gallery=h('div',{class:'flow-mg-gallery',tabindex:'0',role:'group','aria-label':'构图选择，可滚动浏览'});
 const names=new Map<number,string>();
 FLOW_ORIGINAL_STYLES.forEach(style=>names.set(style.id,style.name));
 FLOW_MG_STYLES.forEach(style=>names.set(style.id,style.name));
 const appendComposition=(index:number)=>{const id=FLOW_COMPOSITION_ORDER[index];const selected=draft.mgSelection.includes(id);const label=`${String(index+1).padStart(2,'0')} · ${names.get(id)??'?'}`;const b=h('button',{class:`ts-seg-btn${selected?' is-on':''}`,'data-composition-id':String(id),'aria-pressed':String(selected),text:`${selected?'✓ ':''}${label}`,title:draft.mgPlayback==='rotate'?'点击加入或移出轮换列表':'点击加入或移出叠加列表'});b.onclick=()=>{draft.mgSelection=selected?draft.mgSelection.filter(v=>v!==id):[...draft.mgSelection,id];draft.mgVariant=-1;render();rows.querySelector<HTMLButtonElement>(`[data-composition-id="${id}"]`)?.focus({preventScroll:true});update();};gallery.append(b);};
 FLOW_COMPOSITION_ORDER.forEach((_,index)=>appendComposition(index));section.append(gallery);gallery.scrollTop=galleryScroll;
 if(draft.mgSelection.length){
  const playback=draft.mgPlayback==='rotate'?'从选择范围内加权随机，每个镜头一种，避免连续重复':'所选构图同时叠加';
  section.append(h('div',{class:'ts-hint',text:`已选 ${draft.mgSelection.length} 款，${playback}。`}));
 }else{
  section.append(h('div',{class:'ts-hint',text:draft.mgPlayback==='rotate'?`在 ${FLOW_COMPOSITION_COUNT} 款构图中加权随机：越久没出现，概率越高；显示后降低权重。预览不计入播放记录。`:`自动叠加：${Math.round(draft.mgMix*100)}% 镜头叠加构图，其余保留镜头自带构图。`}));
 }
 }
 for(const [key,label,min,max,step,category]of FLOW_RANGES){if(category!==name||(key==='mgLayers'&&draft.mgPlayback!=='overlay')||(key==='mgMix'&&draft.mgPlayback==='rotate'))continue;const value=h('span',{class:'ts-value',text:draft[key].toFixed(2)});const input=h('input',{class:'ts-range',type:'range',min:String(min),max:String(max),step:String(step),value:String(draft[key]),'aria-label':label}) as HTMLInputElement;input.oninput=()=>{draft[key]=Number(input.value);value.textContent=draft[key].toFixed(2);update();};section.append(h('div',{class:'ts-row'},h('div',{class:'ts-row-head'},h('span',{class:'ts-label',text:label}),value),input));}
 for(const [key,label,category]of FLOW_SWITCHES){if(category!==name)continue;segments(section,label,[['on','开'],['off','关']],draft[key]?'on':'off',id=>{draft[key]=id==='on';});}
 }
 const fx=group('退场与镜头');
 for(const [key,label,min,max,step]of OVERLAP_RANGES){
  if(!FLOW_FX_KEYS.has(key))continue;
  const current=Number(fxDraft[key]);
  const value=h('span',{class:'ts-value',text:current.toFixed(2)});
  const input=h('input',{class:'ts-range',type:'range',min:String(min),max:String(max),step:String(step),value:String(current),'aria-label':`${label}（拼合独立）`}) as HTMLInputElement;
  input.oninput=()=>{const next=Number(input.value);fxDraft={...fxDraft,[key]:next} as OverlapSettings;value.textContent=next.toFixed(2);scene.setFx(fxDraft);timeline.redraw();};
  fx.append(h('div',{class:'ts-row'},h('div',{class:'ts-row-head'},h('span',{class:'ts-label',text:label}),value),input));
 }
 fx.append(h('div',{class:'ts-hint',text:'这组以前跟着「重合」走，调重合会顺手改掉拼合；现在存拼合自己的一份，只在这里改，两边互不影响。'}));
 installSettingsSections(rows, FLOW_SECTIONS);
 }
 const root=h('div',{class:'sheet text-sheet vinyl-sheet flow-sheet',id:'flow-settings'});
 const close=()=>{if(disposed)return;disposed=true;timeline.dispose();clearTimeout(pending);scene.dispose();document.removeEventListener('keydown',key,true);root.remove();opened=null;previousFocus?.focus();};
 const key=(e:KeyboardEvent)=>{if(e.key==='Escape'){e.preventDefault();e.stopPropagation();close();}};
 const reset=h('button',{class:'ts-btn is-quiet',text:'恢复默认'});reset.onclick=()=>{draft={...FLOW_DEFAULTS};fxDraft={...OVERLAP_DEFAULTS};render();update();};
 const cancel=h('button',{class:'ts-btn',text:'取消'});cancel.onclick=close;
 const save=h('button',{class:'ts-btn is-primary',text:'保存'});save.onclick=()=>{saveFxSnapshot('flow',fxDraft);saveFlowSettings(draft);toast('拼合设置已保存');close();};
 const exit=h('button',{class:'icon-btn',title:'关闭'},icon('close',16));exit.onclick=close;
 root.append(h('div',{class:'ts-panel',role:'dialog','aria-modal':'true','aria-label':'拼合设置'},
 h('div',{class:'sheet-head lp-head ts-head'},h('div',{class:'lp-head-text'},h('div',{class:'sheet-title',text:'拼合设置'}),h('div',{class:'lp-head-song',text:`拼合`})),exit),
 h('div',{class:'ts-body'},h('div',{class:'ts-preview-col'},h('div',{class:'ts-preview-label',text:'实时预览'}),preview,status,h('div',{class:'ts-preview-note',text:`${FLOW_COMPOSITION_COUNT} 种构图 · 自由多选，支持轮换与叠加 · 暂停、拖动进度可检查任意时刻`})),h('div',{class:'ts-left'},rows)),
 h('div',{class:'ts-foot'},h('div',{class:'ts-foot-status',text:'保存后立即应用；取消不会改动原设置'}),h('div',{class:'ts-foot-actions'},reset,cancel,save))));
 root.onpointerdown=e=>{if(e.target===root)close();};render();document.body.append(root);opened=root;document.addEventListener('keydown',key,true);exit.focus();scene.resize();
 timeline.mount(root, song=>scene.setSong(song),ms=>scene.update(ms));
}
