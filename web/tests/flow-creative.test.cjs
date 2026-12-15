const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const ts=require('typescript');
const cache=new Map();
function load(file){
 file=path.resolve(file);if(cache.has(file))return cache.get(file);
 const exports={};cache.set(file,exports);
 vm.runInNewContext(ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,{
  exports,require:specifier=>load(path.resolve(path.dirname(file),specifier+'.ts')),
 });return exports;
}
const mg=load(path.join(__dirname,'../src/ui/flowMg.ts'));
const creative=load(path.join(__dirname,'../src/ui/flowMgCreative.ts'));
class Graphics {
 constructor(){this.commands=[];}
}
for(const method of ['poly','rect','roundRect','circle','ellipse','arc','moveTo','lineTo','bezierCurveTo','quadraticCurveTo','closePath'])Graphics.prototype[method]=function(...args){
 for(const value of args.flat())if(typeof value==='number')assert.ok(Number.isFinite(value),`${method} received nonfinite coordinate`);
 this.commands.push([method,...args]);return this;
};
Graphics.prototype.fill=function(style){this.style={fill:true,...style};return this;};
Graphics.prototype.stroke=function(style){this.style={fill:false,...style};return this;};
function drawing(variant,width=1280,height=720,density=1){
 const nodes=[];
 const ctx={width,height,seed:42,flowAngle:Math.PI/3,palette:{blockA:'#7c8fff',blockB:'#ee729d',blockC:'#65d7bf',accent:'#ffc577'},pixi:{Graphics},
  createGroup:()=>({scale:{set(){}}}),add:(node,options)=>nodes.push({commands:node.commands,style:node.style,options})};
 mg.drawFlowMg(ctx,{variant,density,scale:1,opacity:.8,stagger:.65});return nodes;
}
test('40 creative and 50 solid geometry constructions append without moving saved IDs',()=>{
 assert.equal(creative.FLOW_CREATIVE_NAMES.length,40);assert.equal(new Set(creative.FLOW_CREATIVE_NAMES).size,40);
 assert.equal(mg.FLOW_MG_STYLES[71].name,'空间折线');
 assert.equal(mg.FLOW_MG_STYLES[72].variant,72);assert.equal(mg.FLOW_MG_STYLES[72].id,193);
 const geometry=load(path.join(__dirname,'../src/ui/flowMgGeometry.ts'));
 assert.equal(geometry.FLOW_GEOMETRY_NAMES.length,50);assert.equal(new Set(geometry.FLOW_GEOMETRY_NAMES).size,50);
 assert.equal(mg.FLOW_MG_STYLES[111].name,'机械虹膜');assert.equal(mg.FLOW_MG_STYLES[112].id,233);
 assert.equal(mg.FLOW_COMPOSITION_COUNT,283);assert.equal(new Set(mg.FLOW_COMPOSITION_ORDER).size,283);
 for(const style of mg.FLOW_MG_STYLES)assert.equal(mg.flowMgVariantForId(style.id),style.variant);
});
test('all 50 solid geometries produce different filled assemblies within the node budget',()=>{
 const signatures=new Set();
 for(let variant=112;variant<162;variant++){
  for(const [width,height]of [[1280,720],[720,1280]])for(const density of [.4,1,1.6]){
   const nodes=drawing(variant,width,height,density);
   assert.ok(nodes.length>=4&&nodes.length<=60,`solid node budget ${variant}: ${nodes.length}`);
   assert.ok(nodes.every(node=>node.style.fill),`unfilled node in solid construction ${variant}`);
  }
  signatures.add(JSON.stringify(drawing(variant).map(node=>node.commands)));
 }
 assert.equal(signatures.size,50);
 if(process.env.FLOW_GEOMETRY_OUT)fs.writeFileSync(process.env.FLOW_GEOMETRY_OUT,JSON.stringify(Array.from({length:50},(_,i)=>({variant:112+i,name:mg.FLOW_MG_STYLES[112+i].name,nodes:drawing(112+i)}))));
});
test('all 40 render distinct finite bounded geometry in landscape and portrait',()=>{
 const signatures=new Set(),contact=[];
 for(let variant=72;variant<112;variant++){
  for(const [width,height]of [[1280,720],[720,1280]])for(const density of [.4,1,1.6]){
   const nodes=drawing(variant,width,height,density);
   assert.ok(nodes.length>=6&&nodes.length<=72,`node budget ${variant}: ${nodes.length}`);
   assert.ok(nodes.every(node=>node.commands.length>0&&node.commands.length<160));
   for(const node of nodes){
    assert.ok(node.options.delay>=0&&node.options.delay<1);
    for(const command of node.commands)for(const value of command.slice(1).flat())if(typeof value==='number')assert.ok(Math.abs(value)<Math.max(width,height)*4);
   }
  }
  const nodes=drawing(variant);
  signatures.add(JSON.stringify(nodes.map(node=>node.commands)));
  assert.deepEqual(nodes,drawing(variant));
  contact.push({variant,name:mg.FLOW_MG_STYLES[variant].name,nodes});
 }
 assert.equal(signatures.size,40);
 if(process.env.FLOW_CONTACT_OUT)fs.writeFileSync(process.env.FLOW_CONTACT_OUT,JSON.stringify(contact));
});

test('121 个纸片编号在横竖画幅下保留各自的轮廓与安全色号',()=>{
 const {cutPaper}=load(path.join(__dirname,'../src/ui/collage/forms.ts'));
 assert.equal(mg.FLOW_ORIGINAL_STYLES.length,121);
 for(const density of [.4,1,1.6]){
  const signatures=new Set();
  for(const {id} of mg.FLOW_ORIGINAL_STYLES){
   const pieces=[];
   cutPaper(id-mg.FLOW_ORIGINAL_START,density,(points,swatch,line)=>{
    assert.ok(points.length>=6 && !(points.length%2));
    assert.ok(points.every(Number.isFinite));
    assert.ok(swatch>=0 && swatch<=4 && Number.isInteger(swatch));
    assert.ok(Number.isFinite(line) && line>=0);
    pieces.push([points,line]);
   });
   assert.ok(pieces.length>0 && pieces.length<=100);
   if(density===1)signatures.add(JSON.stringify(pieces));
  }
  if(density===1)assert.equal(signatures.size,121);
 }
});

test('拼合的选中构图、回拖、英文空格、无歌词片尾均由曲目时钟决定',()=>{
 const {buildSpreads,spreadAt,typeset}=load(path.join(__dirname,'../src/ui/collage/timeline.ts'));
 const {normalizeFlowSettings}=load(path.join(__dirname,'../src/ui/flowSettings.ts'));
 const settings=normalizeFlowSettings({mgSelection:[33,282,33,283,-1],mgPlayback:'overlay',wholeLineLyrics:true});
 const song={trackKey:'A',title:'夜色',artist:'Zilux',durationMs:32000,lines:[
  {text:'the wide world',words:[],timeMs:1000,durationMs:2000},
  {text:'春天',words:[],timeMs:8400,durationMs:2000}
 ]};
 const history={step:0,shown:{}};
 const plan=buildSpreads(song,settings,'seed',history);
 const at=t=>plan[spreadAt(plan,t)];
 const first=at(1.2);
 assert.deepEqual(Array.from(first.ids),[33,282]);
 assert.equal(first.letters[3].spaceBefore,true);
 assert.equal(at(4).letters.length,0);
 assert.equal(at(9).letters[0].char,'春');
 assert.ok(at(25).card);
 assert.equal(at(1.2),first);
 for(const [w,h] of [[1280,720],[540,960]]){
  const run=typeset(first,w,h,1.6,()=>.8);
  assert.ok(run.every(g=>Math.abs(g.x)+g.size*.4<w*.5));
 }
 const empty=buildSpreads({...song,lines:[]},settings,'seed',history);
 assert.ok(empty.length>2 && empty.at(-1).card);
 assert.equal(history.step,0);
});

test('拼合换版等到下一句开口：lead 是开口之后的转场时长，旧版在下一句开口时才退出',()=>{
 const {buildSpreads}=load(path.join(__dirname,'../src/ui/collage/timeline.ts'));
 const {normalizeFlowSettings}=load(path.join(__dirname,'../src/ui/flowSettings.ts'));
 const settings=normalizeFlowSettings({wholeLineLyrics:true});
 const song={trackKey:'B',title:'转场',artist:'Zilux',durationMs:30000,lines:[
  {text:'一',words:[],timeMs:1000,durationMs:1500},
  {text:'二',words:[],timeMs:3000,durationMs:1500},
  {text:'三',words:[],timeMs:3600,durationMs:1500},
 ]};
 const plan=buildSpreads(song,settings,'seed',{step:0,shown:{}});
 assert.equal(plan[0].lead,0);
 for(let i=1;i<plan.length;i++){
  const gap=plan[i].start-plan[i-1].start;
  assert.ok(plan[i].lead>0 && plan[i].lead<=1.15,`lead 应在 0~1.15 秒之间，实际 ${plan[i].lead}`);
  assert.ok(plan[i].lead<=gap,`lead 不能超过句距 ${gap}`);
  // 旧版的 until 就是下一句的开口时刻，退场不会提前。
 assert.equal(plan[i-1].until,plan[i].start);
 }
});

test('换版镜头：二维临界阻尼缓出滑入画面中心，同版轨迹连续且可回拖',()=>{
 const {spreadTrack,spreadExitAngle}=load(path.join(__dirname,'../src/ui/collage/timeline.ts'));
 const plan=[
  {id:'a',ids:[0],start:0,until:2,lead:0,card:false,move:{flowAngle:0,cameraMotion:'slide'}},
  {id:'b',ids:[1],start:2,until:4,lead:.4,card:false,move:{flowAngle:Math.PI/2,cameraMotion:'slide'}},
  {id:'c',ids:[2],start:4,until:6,lead:.4,card:false,move:{flowAngle:Math.PI,cameraMotion:'slide'}},
 ];
 const start=spreadTrack(plan,1,2);
 assert.ok(Math.abs(start.x)<1e-6 && Math.abs(start.y+1)<1e-6,'入场瞬间在版面的入场边界');
 const early=spreadTrack(plan,1,2.2), mid=spreadTrack(plan,1,3.0), hold=spreadTrack(plan,1,3.95);
 assert.ok(early.y>-1 && early.y<0 && mid.y>early.y && mid.y<0,'向下滑入时应单调靠近画面中心');
 assert.ok(Math.abs(hold.y)<.03,`长句持镜应居中，实际 y=${hold.y}`);
 assert.ok(Math.abs(mid.x)<1e-6,'垂直入场不该有横向漂移');
 // 句界处旧版的位置与速度与下一时刻连续，没有停住后重新起步的断点
 const eps=1e-3;
 const before=spreadTrack(plan,0,2-eps), at=spreadTrack(plan,0,2);
 assert.ok(Math.abs(before.x-at.x)<1e-3 && Math.abs(before.y-at.y)<1e-3,'换版处位移必须连续');
 assert.ok(Math.abs(before.velocityX-at.velocityX)<.02 && Math.abs(before.velocityY-at.velocityY)<.02,'换版处速度必须连续');
 assert.ok(Math.abs(spreadExitAngle(plan,0)-Math.PI/2)<1e-9,'A 的退场方向取 B 的入场方向');
 const after=spreadTrack(plan,0,3);
 assert.ok(after.y>at.y+.2,`旧版应沿 B 的方向被推出去：${at.y} -> ${after.y}`);
 assert.ok(Math.hypot(after.x,after.y)>Math.hypot(at.x,at.y));
 // 同一时刻重复求值必须完全一致（可回拖）。
 assert.deepEqual(spreadTrack(plan,1,2.9),spreadTrack(plan,1,2.9));
});

test('快速连续换句：轨迹连续、速度不归零，不需要停稳就能进入下一版',()=>{
 const {spreadTrack,spreadActive,handoffSpan}=load(path.join(__dirname,'../src/ui/collage/timeline.ts'));
 const plan=[
  {id:'a',ids:[0],start:0,until:2,lead:0,card:false,move:{flowAngle:0,cameraMotion:'slide'}},
  {id:'b',ids:[1],start:2,until:2.12,lead:.4,card:false,move:{flowAngle:Math.PI/2,cameraMotion:'slide'}},
  {id:'c',ids:[2],start:2.12,until:2.24,lead:.4,card:false,move:{flowAngle:Math.PI,cameraMotion:'slide'}},
  {id:'d',ids:[3],start:2.24,until:4,lead:.4,card:false,move:{flowAngle:-Math.PI/2,cameraMotion:'slide'}},
 ];
 const eps=1e-4;
 for(let i=0;i<plan.length-1;i++){
  const boundary=plan[i+1].start;
  const before=spreadTrack(plan,i,boundary-eps), at=spreadTrack(plan,i,boundary);
  assert.ok(Math.abs(before.x-at.x)<.01 && Math.abs(before.y-at.y)<.01,`版 ${i} 在换句处位移跳变`);
  assert.ok(Math.abs(before.velocityX-at.velocityX)<.05 && Math.abs(before.velocityY-at.velocityY)<.05,`版 ${i} 在换句处速度跳变`);
 }
 // b、c 两句只有 0.12 秒，交接时仍在快速运动，不会先刹停
 for(const i of [1,2]){
  const at=spreadTrack(plan,i,plan[i].until);
  assert.ok(Math.hypot(at.velocityX,at.velocityY)>1,`快速换句时版 ${i} 的速度不应归零：${Math.hypot(at.velocityX,at.velocityY)}`);
  assert.ok(handoffSpan(plan,i)>0 && handoffSpan(plan,i)<=.3);
 }
 // 连续快速换句期间多版同时在画面上流动，按时间顺序排列且不跳
 const live=spreadActive(plan,2.24);
 assert.deepEqual(Array.from(live),Array.from(live,()=>live[0]).map((v,k)=>v+k));
 assert.ok(live.length>=3,`快速连续换句时应同时保留多版过渡：${live}`);
 let last=spreadTrack(plan,1,2.02);
 for(let t=2.04;t<2.5;t+=.02){
  const cur=spreadTrack(plan,1,t);
  assert.ok(Number.isFinite(cur.x)&&Number.isFinite(cur.y));
  assert.ok(Math.hypot(cur.x-last.x,cur.y-last.y)<.12,`快速段版 1 位移跳变 t=${t}`);
  last=cur;
 }
});

test('内容入场缓出：速度持续衰减且单调，不被句界打断',()=>{
 const {spreadTrack}=load(path.join(__dirname,'../src/ui/collage/timeline.ts'));
 const plan=[
  {id:'a',ids:[0],start:0,until:2,lead:0,card:false,move:{flowAngle:0,cameraMotion:'slide'}},
  {id:'b',ids:[1],start:2,until:4,lead:.4,card:false,move:{flowAngle:Math.PI/2,cameraMotion:'slide'}},
  {id:'c',ids:[2],start:4,until:6,lead:.4,card:false,move:{flowAngle:Math.PI,cameraMotion:'slide'}},
 ];
 const speed=(index,t)=>Math.hypot(spreadTrack(plan,index,t).velocityX,spreadTrack(plan,index,t).velocityY);
 let prev=Infinity;
 for(let t=2.05;t<3.9;t+=.05){
  const v=speed(1,t);
  assert.ok(v<=prev+1e-6,`入场速度不应回升：t=${t.toFixed(2)} ${prev} -> ${v}`);
  assert.ok(v>0,`入场期间速度不应归零：t=${t.toFixed(2)}`);
  prev=v;
 }
 assert.ok(speed(1,2.05)>speed(1,3.0)&&speed(1,3.0)>speed(1,3.9),'入场应持续减速');
 assert.ok(speed(1,2.05)>2,'入场起步应有明显速度，不是慢启动');
 const a=spreadTrack(plan,1,3.5), b=spreadTrack(plan,1,3.9);
 assert.ok(Math.abs(b.y)<Math.abs(a.y)&&Math.abs(b.y)<.05,'长句后段应几乎停在画面正中');
});

test('句内持镜居中：长句后段留在画面中心，没有停稳后再次起步',()=>{
 const {spreadTrack}=load(path.join(__dirname,'../src/ui/collage/timeline.ts'));
 const plan=[
  {id:'a',ids:[0],start:0,until:4,lead:0,card:false,move:{flowAngle:0,cameraMotion:'slide'}},
  {id:'b',ids:[1],start:4,until:6,lead:.4,card:false,move:{flowAngle:Math.PI/2,cameraMotion:'slide'}},
 ];
 const start=spreadTrack(plan,0,.5), mid=spreadTrack(plan,0,2), late=spreadTrack(plan,0,3.8);
 assert.ok(Math.abs(start.x)>Math.abs(mid.x)&&Math.abs(mid.x)>Math.abs(late.x),'位移应持续向中心收敛');
 assert.ok(Math.abs(late.x)<1e-2,`长句后段必须居中，实际 x=${late.x}`);
 assert.ok(late.velocityX>0&&late.velocityX<mid.velocityX*.5,'速度持续衰减，不出现停稳后的二次起步');
 const eps=1e-3;
 const v=(t)=>(spreadTrack(plan,0,t+eps).x-spreadTrack(plan,0,t).x)/eps;
 assert.ok(Math.abs(v(2.2)-v(2.0))<.02,'中段速度平滑变化');
 assert.ok(v(3.80)>0&&v(3.80)<.05);
});

test('拼合运镜随机：每句按自己的 id 取方向，随机模式下同一首歌不会全部同向',()=>{
 const {buildSpreads,moveFor}=(()=>{
  const timeline=load(path.join(__dirname,'../src/ui/collage/timeline.ts'));
  const motion=load(path.join(__dirname,'../src/ui/flowMotion.ts'));
  return {...timeline,moveFor:motion.moveFor};
 })();
 const {normalizeFlowSettings}=load(path.join(__dirname,'../src/ui/flowSettings.ts'));
 const lines=Array.from({length:12},(_,i)=>({text:'字',words:[],timeMs:1000+i*1200,durationMs:900}));
 const song={trackKey:'R',title:'随机',artist:'Zilux',durationMs:20000,lines};
 const history={step:0,shown:{}};
 for(const [key,value] of [['motion','mixed'],['motion','horizontal'],['horizontalDirection','random']]){
  const settings=normalizeFlowSettings({wholeLineLyrics:true,[key]:value});
  const plan=buildSpreads(song,settings,'seed-random',history);
  const shapes=new Set(plan.map(row=>`${row.move.cameraMotion}:${Math.round(row.move.flowAngle*100)}:${row.move.rotationSign??0}`));
  assert.ok(shapes.size>1,`${key}=${value} 时每句运镜没有变化：${[...shapes].join(',')}`);
 }
 // 同一行 id 的运镜可复现（回拖/重建一致）
 const settings=normalizeFlowSettings({wholeLineLyrics:true,motion:'mixed'});
 const plan=buildSpreads(song,settings,'seed-random',history);
 assert.equal(plan[3].move.flowAngle,moveFor(plan[3].id,settings,'seed-random').flowAngle);
 assert.equal(plan[3].move.cameraMotion,moveFor(plan[3].id,settings,'seed-random').cameraMotion);
});

test('连续漂移与视差层：任何时刻都有位移、确定且远端图层位移更小',()=>{
 const motion=load(path.join(__dirname,'../src/ui/flowMotion.ts'));
 const a=motion.flowDrift('seed',1.2,1280,720,1,1);
 const b=motion.flowDrift('seed',1.45,1280,720,1,1);
 const again=motion.flowDrift('seed',1.2,1280,720,1,1);
 assert.deepEqual(a,again);
 const moved=Math.abs(a.x-b.x)+Math.abs(a.y-b.y)+Math.abs(a.rotation-b.rotation);
 assert.ok(moved>1e-4,`漂移在 0.25 秒内应有可见变化，实际 ${moved}`);
 const pose={x:700,y:400,scale:1.1,rotation:.1};
 const near=motion.layerPose(pose,1,1280,720);
 const far=motion.layerPose(pose,.5,1280,720);
 assert.ok(near.x===700&&near.y===400&&near.scale===1.1&&near.rotation===.1,'深度 1 的图层保持原位移与缩放');
 assert.ok(Math.abs(far.x-640)<Math.abs(near.x-640),'远端图层向画面中心收缩');
 assert.ok(far.rotation<near.rotation&&far.scale<near.scale);
});

test('A 退场沿用 B 的入场方向：从当前位置沿 B 的推动方向被推出去',()=>{
 const {spreadExit,spreadExitAngle,spreadTrack}=load(path.join(__dirname,'../src/ui/collage/timeline.ts'));
 const plan=[
  {id:'a',ids:[0],start:0,until:2,lead:0,card:false,move:{flowAngle:0,cameraMotion:'slide'}},
  {id:'b',ids:[1],start:2,until:4,lead:.4,card:false,move:{flowAngle:Math.PI/2,cameraMotion:'slide'}},
  {id:'c',ids:[2],start:4,until:6,lead:.4,card:false,move:{flowAngle:Math.PI,cameraMotion:'rotation'}},
 ];
 // B 从上方进入（向下推）→ A 也在当前位置被向下推出去
 assert.ok(Math.abs(spreadExitAngle(plan,0)-Math.PI/2)<1e-9,'A 的退场方向应取 B 的入场方向');
 // B 的下一版是旋转运镜（没有入场方向）→ B 退回自己的方向
 assert.ok(Math.abs(spreadExitAngle(plan,1)-Math.PI/2)<1e-9,'下一版是旋转运镜时退回自己的方向');
 // 最后一版没有下一版
 assert.ok(Math.abs(spreadExitAngle(plan,2)-Math.PI)<1e-9,'最后一版保持自己的方向');
 // 旋转版的退场推力：句尾为 0（速度连续），窗口内 0..1，结束后到位
 assert.equal(spreadExit(plan,0,2),0,'句尾瞬间推力必须为 0，不能从中心跳起');
 const mid=spreadExit(plan,0,2+.5);
 assert.ok(mid>0&&mid<1,`退场应连续推进：${mid}`);
 assert.ok(spreadExit(plan,0,20)>.999,'退场窗口结束应走完行程');
 // 滑出版：A 在下一句开口时从当时的位移/速度连续转向 B 的方向
 const at=spreadTrack(plan,0,2), later=spreadTrack(plan,0,3);
 assert.ok(later.y>at.y+.2,`A 应沿 B 的入场方向被推出去：${at.y} -> ${later.y}`);
});

test('文字退场手势：按版本种子固定、覆盖六种，不会每帧跳变',()=>{
 const {spreadExitStyle}=load(path.join(__dirname,'../src/ui/collage/timeline.ts'));
 const {flowHash}=load(path.join(__dirname,'../src/ui/flowMotion.ts'));
 const seen=new Set();
 for(let i=0;i<48;i++){
  const seed=flowHash('spread-'+i);
  const style=spreadExitStyle(seed);
  assert.ok(Number.isInteger(style)&&style>=0&&style<=5,`退场样式必须落在 0..5 的六种手势：${style}`);
  assert.equal(spreadExitStyle(seed),style,'同一版反复渲染应选到同一种退场手势');
  seen.add(style);
 }
 assert.ok(seen.size>=5,`48 个版本应覆盖多种退场手势：${[...seen]}`);
});
