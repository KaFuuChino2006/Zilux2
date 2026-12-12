'use strict';
const T=THREE,$=id=>document.getElementById(id),V=T.Vector3,M=T.Matrix4,pi=Math.PI,{sin,cos,abs,sqrt}=Math
const embedded=document.body.hasAttribute('data-zilux')
let seed=72389
function R(a=1,b){seed=seed*16807%2147483647;return b===undefined?a*seed/2147483647:a+(b-a)*seed/2147483647}
const pick=a=>a[Math.floor(R(a.length))]
const renderer=new T.WebGLRenderer({antialias:true,alpha:false}),canvas=renderer.domElement,scene=new T.Scene(),cam=new T.OrthographicCamera(-20,20,12,-12,.1,135)
document.body.append(canvas)
renderer.shadowMap.enabled=true;renderer.shadowMap.type=T.PCFSoftShadowMap
renderer.shadowMap.autoUpdate=false;renderer.shadowMap.needsUpdate=true
const sun=new T.DirectionalLight(0xffecd1,2.18),hemi=new T.HemisphereLight(0xfff7ee,0xffe2da,1.62)
sun.position.set(9,21,12);sun.castShadow=true
Object.assign(sun.shadow.camera,{left:-26,right:26,bottom:-27,top:22,near:1,far:65})
sun.shadow.mapSize.set(3072,3072);sun.shadow.bias=-.00019;sun.shadow.normalBias=.018
scene.add(sun,hemi)
const dummy=new T.Object3D(),up=new V(0,1,0),cube=new T.BoxGeometry(),ico=new T.DodecahedronGeometry(1,0),rock=new T.IcosahedronGeometry(),sphere=new T.SphereGeometry(1,10,7),cyl=new T.CylinderGeometry(1,1,1,10),cone=new T.CylinderGeometry(.68,1,1,8),vase=new T.CylinderGeometry(1,.73,1,10),ring=new T.TorusGeometry(1,.086,6,22),plane=new T.PlaneGeometry()
const ramp=new T.DataTexture(new Uint8Array([45,95,159,194,228,255]),6,1,T.RedFormat);ramp.needsUpdate=true
const matte=new T.MeshToonMaterial({gradientMap:ramp}),lit=new T.MeshBasicMaterial(),foliage=new T.MeshLambertMaterial(),glass=new T.MeshBasicMaterial({transparent:true,opacity:.13,depthWrite:false}),lights=[]
// Keep the stepped sun shading. Nearby lamps need continuous angular falloff:
// sampling the toon ramp for a point light draws concentric rings on flat roofs.
matte.onBeforeCompile=shader=>{
 const direct=T.ShaderChunk.lights_fragment_begin.replace(
  /RE_Direct\( directLight,[^;]+;/,
  `reflectedLight.directDiffuse += BRDF_Lambert(material.diffuseColor)
   * directLight.color * (.09 + .91 * pow(saturate(.5 + .5 * dot(geometryNormal,directLight.direction)),1.25));`)
 shader.fragmentShader=shader.fragmentShader.replace('#include <lights_fragment_begin>',direct)
}
let local=new M(),section=0
const groups=new Map(),sections=[]
function place(x,y,z,angle,fn){
 const save=local
 local=save.clone().multiply(new M().makeRotationY(angle).setPosition(x,y,z));fn();local=save
}
function shape(g,c,x,y,z,w,h,d,rx=0,ry=0,rz=0,m=matte){
 dummy.position.set(x,y,z);dummy.scale.set(w,h,d)
 if(rx instanceof T.Quaternion)dummy.quaternion.copy(rx)
 else dummy.rotation.set(rx,ry,rz,'YXZ')
 dummy.updateMatrix()
 let key=g.id+'-'+m.id+'-'+section
 if(!groups.has(key))groups.set(key,{g,m,section,items:[]})
 groups.get(key).items.push([dummy.matrix.clone().premultiply(local),c])
}
const box=(...a)=>shape(cube,...a),dot=(c,x,y,z,r,h=r,d=r,m=matte)=>shape(sphere,c,x,y,z,r,h,d,0,0,0,m),tube=(c,x,y,z,r,h,m=matte)=>shape(cyl,c,x,y,z,r,h,r,0,0,0,m)
function rod(c,a,b,r,g=cyl,m=matte){
 const p=new V(...a),d=new V(...b).sub(p)
 p.addScaledVector(d,.5);shape(g,c,p.x,p.y,p.z,r,d.length(),r,new T.Quaternion().setFromUnitVectors(up,d.normalize()),0,0,m)
}
function line(c,pts,r){for(let i=1;i<pts.length;i++)rod(c,pts[i-1],pts[i],r)}
function texture(w,h,fn){
 let el=document.createElement('canvas');el.width=w;el.height=h;fn(el.getContext('2d'),w,h)
 let t=new T.CanvasTexture(el);t.colorSpace=T.SRGBColorSpace;t.anisotropy=8;return t
}
const ink=0x30363e,iron=0x425d5b,wood=0x82533d,oak=0xc28a55,paper=0xffedcc,red=0xb54235,teal=0x216764,gold=0xf1b34a,pink=0xff87ac,white=0xfff7df,stone=0x928e82,soil=0x503840
const greens=[0x31664a,0x3f8450,0x6e9d40,0x92bb4b,0xb5cd50],flowers=[0xff6689,0xffc54a,0xfff6eb,0xf389b7,0xbf81ff],mix=[red,teal,gold,oak,paper,0x73899e,0x7f4a59]
const haloMap=texture(128,128,k=>{
 let g=k.createRadialGradient(64,64,0,64,64,64)
 g.addColorStop(0,'#fff5cd');g.addColorStop(.2,'#ffae4777');g.addColorStop(1,'#ff841300');k.fillStyle=g;k.fillRect(0,0,128,128)
})
const haloMat=new T.SpriteMaterial({map:haloMap,transparent:true,opacity:.43,depthWrite:false,blending:T.AdditiveBlending})
const haloSprites=[]  // 街灯/灯笼/招牌的光晕，律动时一起亮起来
function halo(x,y,z,r){
 const spr=new T.Sprite(haloMat);spr.position.set(x,y,z).applyMatrix4(local);spr.scale.setScalar(r);spr.userData.section=section;spr.userData.base=r;scene.add(spr);lights.push(spr);haloSprites.push(spr)
}
function lamp(x,y,z,r=.15){
 dot(0xffda83,x,y,z,r,r*1.32,r,lit)
 for(let j=-3;j<=3;j++)tube(abs(j)===3?ink:0xed713c,x,y+r*j*.41,z,r*(1.025-j*j*.064),r*(abs(j)==3?.23:.036))
 halo(x,y,z,r*10)
}
const boards=[],maps=new Map(),posters=[]
function sign(text,x,y,z,w,h,bg='#234e4a',fg='#fff3c8',key=-1){
 const id=[text,bg,fg,w,h,key].join('|')
 if(!maps.has(id)){
 const vertical=h>w*1.35
 const W=Math.round(1024*w/Math.max(w,h)),H=Math.round(1024*h/Math.max(w,h))
 const t=texture(W,H,()=>{})
 let m=new T.MeshBasicMaterial({map:t})
 const state={text,font:'"SimSun","Songti SC",serif',fx:null,canvas:t.image}
 function plate(k){
 k.fillStyle=bg;k.fillRect(0,0,W,H);k.fillStyle=fg;k.strokeStyle=fg;k.lineWidth=3;k.strokeRect(8,8,W-16,H-16)
 k.textAlign='center';k.textBaseline='middle'
 }
 function paint(k,str,font){plate(k);glyphs(k,str,font)}
 /**
 * 只画字、不碰底板：换句时新旧两句各自平移淡入淡出，板面本身保持不动。
 */
 // 一次排版算出每个字的位置：静态绘制和换句动画共用同一份布局，fit 逻辑不会两处漂移。
 function layout(k,str,font){
 if(vertical){
  const letters=Array.from(str.replace(/\s+/g,''))
  const size=Math.min(W*.74,H*.815/Math.max(1,letters.length))
  k.font='bold '+size+'px '+font
  const chars=letters.map((ch,i)=>({ch,x:W/2,y:H/2+(i-(letters.length-1)/2)*size*1.12,k:i,rowLen:letters.length,row:0}))
  return {vertical:true,size,chars}
 }
 k.font='bold 100px '+font
 const fit=line=>W*.91*100/Math.max(1,k.measureText(line).width)
 let rows=[str],size=Math.min(H*.69,fit(str))
 if(key>=0&&size<H*.35){
  const chars=Array.from(str)
  let split=Math.floor(chars.length/2)
  for(let d=0;d<chars.length*.16;d++){
   const boundary=[split-d,split+d].find(i=>/\s/.test(chars[i]))
   if(boundary!==undefined){split=boundary;break}
  }
  rows=[chars.slice(0,split).join('').trim(),chars.slice(split).join('').trim()]
  size=Math.min(H*.35,...rows.map(fit))
 }
 k.font='bold '+size+'px '+font
 const out=[]
 rows.forEach((line,i)=>{
  const chars=Array.from(line)
  const advance=k.measureText(line).width
  const widths=chars.map(ch=>k.measureText(ch).width)
  const sum=widths.reduce((a,b)=>a+b,0)||1
  const scale=advance/sum
  const y=H*.52+(i-(rows.length-1)/2)*size*1.14
  let x=W*.5-advance/2
  for(let j=0;j<chars.length;j++){
   const w=widths[j]*scale
   out.push({ch:chars[j],x:x+w/2,y,k:j,rowLen:chars.length,row:i})
   x+=w
  }
 })
 return {vertical:false,size,chars:out}
 }
 function drawLayout(k,L,style){
 const base=k.globalAlpha
 for(let i=0;i<L.chars.length;i++){
  const c=L.chars[i],s=style?style(i,c):null
  const a=s&&s.alpha!==undefined?s.alpha:1
  if(a<=.004)continue
  k.globalAlpha=base*a
  k.fillText(c.ch,c.x+(s&&s.dx||0),c.y+(s&&s.dy||0))
 }
 k.globalAlpha=base
 }
 function glyphs(k,str,font){drawLayout(k,layout(k,str,font))}
 function draw(str,font='"SimSun","Songti SC",serif'){
 const k=t.image.getContext('2d')
 paint(k,str,font);state.text=str;state.font=font;state.fx=null;t.needsUpdate=true
 }
 /**
 * 换句：旧字往左划出并淡掉，新字从右侧划入，0.62s 完成，和歌词行切换的节奏对齐。
 * 竖排站牌改成上下滑动；底板和描边始终留在原地，只有字在动。
 */
 function turn(str,font='"SimSun","Songti SC",serif'){
 if(str===state.text&&!state.fx)return
 const k=state.canvas.getContext('2d')
 const fromLayout=layout(k,state.text,state.font)
 const toLayout=layout(k,str,font)
 state.fx={from:state.text,fromLayout,toLayout,vertical:toLayout.vertical,str,font,p:0}
 state.text=str;state.font=font
 }
 function tick(dt){
 const fx=state.fx;if(!fx)return
 // 预览页调试用：window.__sakuraSlow=8 可以放慢换句，方便抓中间帧。
 const slow=window.__sakuraSlow||1
 fx.p=Math.min(1,fx.p+dt/slow/.62)
 const p0=fx.p,k=state.canvas.getContext('2d')
 plate(k)
 k.save();k.beginPath();k.rect(5,5,W-10,H-10);k.clip()
 // 旧句在 0.3 内淡掉并轻轻让开，新句逐字错峰滑入：位移短、缓出、不带扫光，
 // 读起来是「字浮上来」而不是「整块牌子翻页」。
 const outP=Math.min(1,p0/.24)
 if(fx.from&&outP<1&&fx.fromLayout.chars.length){
  // 旧句往上让开并淡掉：0.3 内走完，和新句错开，不会两句话叠在同一处。
  const fade=Math.pow(1-outP,2)
  const dy=fx.vertical?H*.1*outP:-H*.1*outP
  k.globalAlpha=fade;drawLayout(k,fx.fromLayout,()=>({dx:0,dy}));k.globalAlpha=1
 }
 if(fx.toLayout.chars.length){
  // 错峰按行内序号走：多行歌词时每行同时起跳，不会出现「第一行上台、第二行闪入」。
  // 步长同时受 0.03 和「0.5/(行字数-1)」约束，保证最后一个字也在 p=1 之前收干净。
  const dur=fx.vertical?.42:.46
  drawLayout(k,fx.toLayout,(i,c)=>{
   const n=Math.max(1,c.rowLen||fx.toLayout.chars.length)
   const step=Math.min(.03,.5/Math.max(1,n-1))
   const cp=Math.max(0,Math.min(1,(p0-(c.k||0)*step)/dur))
   const e=1-Math.pow(1-cp,3)
   return {dx:0,dy:(fx.vertical?-1:1)*H*.13*(1-e),alpha:e}
  })
 }
 k.restore()
 t.needsUpdate=true
 if(fx.p>=1){state.fx=null;draw(fx.str,fx.font)}
 }
 draw(text);maps.set(id,m)
 if(key>=0){
 // 记下牌面四角的世界坐标：桌面背景要按「牌子在屏幕哪一块」放开鼠标命中。
 const zz=z+.069,xi=w*.5,yi=h*.5
 boards[key]={draw,turn,tick,text,state,w,h,quad:[[x-xi,y-yi],[x+xi,y-yi],[x-xi,y+yi],[x+xi,y+yi]].map(([qx,qy])=>new T.Vector3(qx,qy,zz).applyMatrix4(local))}
 }
 }
 box(ink,x,y,z,w+.09,h+.09,.13)
 shape(plane,0xffffff,x,y,z+.069,w,h,1,0,0,0,maps.get(id))
}
function bush(x,y,z,s,flower=0,count=8){
 for(let i=0;i<count;i++){
 let a=R(6.29),r=R(.93)*s,X=x+cos(a)*r,Z=z+sin(a)*r,Y=y+s*R(.12,.55)
 shape(rock,pick(greens),X,Y,Z,s*.38,s*R(.24,.65),s*.4,R(),a,0,foliage)
 if(flower&&R()<.68)shape(ico,flower,X,Y+s*.45,Z,.14*s,.14*s,.14*s)
 }
}
function planter(x,y,z,r=.21,c=0xb76545){
 shape(vase,c,x,y+.58*r,z,r,r*1.16,r)
 tube(c,x,y+1.11*r,z,1.1*r,.19*r);tube(soil,x,y+1.22*r,z,.94*r,.03)
 tube(c,x,y+.124*r,z,r*.788,r*.103)
 vines.pot(x,y+r*1.23,z,r)
}
const vines=makeVines()
const {ivy,trail}=vines
// This proxy writes only to the sun's shadow map, never to camera color or depth.
const canopyShadow=new T.MeshBasicMaterial({colorWrite:false,depthWrite:false})
const canopyTime={value:0}
// Botanical silhouette cards sit among three-dimensional branches.
function leafCard(bloom){
 const map=texture(192,192,k=>{
 let s=194
 const u=()=>((s=s*48271%2147483647)/2147483647)
 for(let i=0;i<68;i++){
 let a=u()*6.28,r=Math.sqrt(u())*79
 k.save();k.translate(96+cos(a)*r,96+sin(a)*r);k.rotate(a+u())
 k.fillStyle=bloom?['#fff0f2','#ffffff','#ffadcc','#ffd2e2'][i%4]:['#f3ffd2','#ffffff','#9dc885','#cfea8f'][i%4]
 if(bloom){
 for(let j=0;j<5;j++){
 k.rotate(1.257);k.beginPath();k.ellipse(0,5,4,6,0,0,6.29);k.fill()
 }
 k.fillStyle='#e8868b';k.fillRect(-2,-2,4,4)
 }else{
 k.beginPath();k.moveTo(-13,0);k.quadraticCurveTo(1,-12,17,0);k.quadraticCurveTo(0,12,-13,0);k.fill()
 }
 k.restore()
 }
 })
 const m=new T.MeshBasicMaterial({map,alphaTest:.36,side:T.DoubleSide})
 m.onBeforeCompile=shader=>{
 shader.uniforms.canopyTime=canopyTime
 shader.vertexShader='uniform float canopyTime;\n'+shader.vertexShader.replace('#include <project_vertex>' ,`
 vec4 origin=instanceMatrix[3];
 float phase=origin.x*.91+origin.z*.72+origin.y*.63;
 origin.x+=.043*sin(1.59*canopyTime+phase)+.012*sin(3.81*canopyTime+phase*3.);
 origin.y+=.018*cos(1.35*canopyTime+phase);
 vec4 mvPosition=modelViewMatrix*origin;
 float a=phase*4.+.074*sin(2.32*canopyTime+phase);
 mvPosition.xy+=mat2(cos(a),sin(a),-sin(a),cos(a))*position.xy*length(instanceMatrix[0].xyz);
 gl_Position=projectionMatrix*mvPosition;`)
 }
 return m
}
const blooms=leafCard(true),leaves=leafCard(false)
function tree(x,y,z,S,hero=false,green=false){
 const P=hero?6.68:0
 const barkPos=[],barkColor=[],faces=[]
 function limb(points,r0,r1,n=9){
 const curve=new T.CatmullRomCurve3(points.map(p=>new V(...p)))
 const sides=10,frames=curve.computeFrenetFrames(n,false)
 for(let k=0;k<=n;k++){
 const f=k/n,axis=curve.getPointAt(f),offset=barkPos.length/3
 const radius=r1+(r0-r1)*(1-f)**1.32
 for(let j=0;j<sides;j++){
 const a=2*pi*j/sides,scale=radius*(1+.087*sin(5*a+.61*f)+.055*sin(3*a-3*f))
 const point=axis.clone().addScaledVector(frames.normals[k],cos(a)*scale).addScaledVector(frames.binormals[k],sin(a)*scale)
 barkPos.push(...point.toArray())
 barkColor.push(...new T.Color(j%3?0x714337:0x593d37).multiplyScalar(.86+.19*sin(a*3.1+f)).toArray())
 if(k){
 const u=offset+j,v=offset+(j+1)%sides
 faces.push(u-sides,v-sides,v,u-sides,v,u)
 }
 }
 }
 return curve
 }
 place(x,y,z,0,()=>{
 const trunk=limb([[0,-.11,0],[.08*S,.57*S,-.035*S],[.145*S,S*1.29,.069*S],[-.137*S,2.04*S+P*.51,.13*S],[0,2.54*S+P,-.057*S],[.285*S,3.53*S+P,.134*S]],S*.389,S*.094,28)
 for(let j=0;j<9;j++){
 const a=j*2.4,root=trunk.getPointAt(.47*S/trunk.getLength())
 limb([root.toArray(),[.32*S*cos(a),.154*S,.32*S*sin(a)],[cos(a+.17)*S*.72,.054,sin(a+.17)*S*.72],[cos(a)*S*1.04,-.08,sin(a)*S*1.04]],.175*S,.019*S,8)
 }
 for(let j=0;j<(hero?23:12);j++){
 const a=j*2.4,r=(j%3===0?.8:1.72)*R(.82,1.26),X=cos(a)*r*S,Z=sin(a)*r*S,Y=P+S*(4.68-r*.76+R(-.33,.59))
 const start=trunk.getPointAt((P+S*(1.36+.82*(j%5)/5))/trunk.getLength())
 const mid=[X*.51,Y-S*R(.64,1.3),Z*.53]
 const branch=limb([start.toArray(),[start.x+X*.26,start.y+.454*S,start.z+Z*.199],mid,[X*.862,Y-.566*S,Z*.786],[X,Y,Z]],S*(j%3?.146:.109),.028*S,14)
 const fork=branch.getPointAt(.64)
 limb([fork.toArray(),[X*.696+cos(a+1)*S*.32,Y-.398*S,Z*.817],[X+.58*S*cos(a+1),Y+.221*S,Z+.527*S*sin(a+1)]],.078*S,.016*S)
 for(let k=0;k<5;k++){
 let A=X+R(-.66,.66)*S,B=Y+R(-.31,.36)*S,C=Z+R(-.65,.65)*S,l=R(.57,1)*S
 let color=green?pick(greens):pick([0xffb0c3,0xffcad6,0xff91ac,0xffd5dc])
 shape(ico,color,A,B,C,l*.81,l*.56,l*.79,R(),R(),0,canopyShadow)
 // Inner leaf clusters fill the gaps between the outer sprays, including side views.
 const crown=green?leaves:blooms
 for(let n=0;n<9;n++){
 const theta=n*2.4+A+C,offset=l*.46,shade=new T.Color(color).multiplyScalar(.55+.22*cos(theta))
 shape(plane,shade,A+offset*sin(theta),B+offset*(n-4)*.148,C+offset*cos(theta),l*.975,l*.975,1,0,0,0,crown)
 }
 for(let f=0;f<(hero?53:32);f++){
 const ang=f*2.39996+A+B+R(-.178,.178),v=2*(f+R(.13,.87))/(hero?53:32)-1
 const o=sqrt(1-v*v)*l,q=l*R(.402,.811)
 shape(plane,green?pick(greens):pick(v<-.23?[0xee7298,0xff8eb4]:[0xffe3e9,0xffbdcf,0xfff4ea,0xffa9bd]),A+o*cos(ang),B+v*l*.72,C+o*sin(ang),q,q,1,R(),R(),0,green?leaves:blooms)
 }
 }
 if(hero||j%4===0)ivy(X*1.11,Y-.144*S,Z*1.11,R(.6,hero?5.5:1.32),green?0:pink)
 }
 const geometry=new T.BufferGeometry()
 geometry.setAttribute('position',new T.Float32BufferAttribute(barkPos,3))
 geometry.setAttribute('color',new T.Float32BufferAttribute(barkColor,3))
 geometry.setIndex(faces);geometry.computeVertexNormals()
 const barkMesh=new T.Mesh(geometry,new T.MeshLambertMaterial({vertexColors:true,side:T.DoubleSide}))
 barkMesh.applyMatrix4(local);barkMesh.castShadow=barkMesh.receiveShadow=true
 barkMesh.userData.section=section;sections.push(barkMesh);scene.add(barkMesh)
 })
}
// Layered model base, retaining stones, moss and brick sidewalks
box(0x3d393d,0,-1.94,5,30.54,.46,31.54)
box(0xc79760,0,-1.71,5,30.42,.09,31.42)
box(0x594642,0,-1.47,5,30.25,.42,31.25)
for(let [z,d] of [[-5.25,10.5],[12.9,15.2]]){
 box(0x686258,0,-.71,z,30,1.12,d)
 box(0x8b9e55,0,-.105,z,30,.18,d)
}
for(let s of [-1,1]){
 const z=s<0?-.15:5.45
 for(let i=0;i<38;i++){
 const x=-14.6+i*.79
 for(let j=0;j<3;j++)box(pick([0x786f65,0x696761,0x8e8879,0x6a6d63]),x,-.245-j*.417,z,.78,.407,.39+R(.12))
 box(pick([0xafa892,0xc9bfa5]),x,.02,z,.777,.128,.54)
 if(abs(x+.75)>2){
 if(R()<.18)bush(x,-.49,z-s*.293,.16,pick(flowers),4)
 if(i%3===0)ivy(x,.04,z-s*.29,.68)
 }
 }
}
for(let j=0;j<7;j++)for(let i=0;i<50;i++){
 const x=-14.7+i*.6
 box(pick([0xbfb495,0xd7c9ac,0xc5bca7,0xc3b9a8]),x,-.046,-.6-j*.456,.59,.144,.443)
}
for(let j=0;j<5;j++)for(let i=0;i<50;i++)box(pick([0xb4aca0,0xc6bb9d,0xb1aa8c]),-14.7+i*.6,-.06,5.82+j*.45,.589,.148,.438)
for(let j=0;j<560;j++){
 let x=R(-15,15),z=pick([R(-1,-.38),R(5.62,6.04),R(7.9,10.42),R(-10.4,-9.65)])
 if(j%4===0)bush(x,.034,z,R(.075,.206),pick(flowers),5)
}
for(let j=0;j<1400;j++){
 let x=R(-15,15),z=pick([R(-3.6,-.45),R(5.68,7.9)])
 shape(rock,pick([0xffb6cc,white,pink]),x,.039,z,.045,.012,.023,0,R(6))
}
function shelf(x,y,z,w=1.8){
 box(wood,x,y+1,z-.18,w,2,.06)
 for(let s of [-1,1])box(wood,x+s*w*.5,y+1,z,.06,2,.42)
 for(let i=0;i<6;i++){
 const Y=y+.05+i*.38
 box(oak,x,Y,z,w,.055,.45)
 if(i<5)for(let p=-w/2+.08;p<w/2-.05;p+=.112){
 const h=R(.19,.33),Z=z+R(.02,.07)
 box(pick(mix),x+p,Y+h/2+.03,Z,.105,h,.264)
 box(paper,x+p,Y+h*.65,Z+.136,.075,.015,.01)
 }
 }
}
function chair(x,y,z,a,c=teal){
 place(x,y,z,a,()=>{
 for(let s of [-1,1])for(let t of [-1,1])box(wood,s*.224,.24,t*.21,.05,.48,.05)
 box(c,0,.49,0,.594,.115,.54)
 for(let s of [-1,1])box(wood,s*.241,.73,-.24,.052,.61,.057)
 box(c,0,.906,-.241,.58,.231,.089)
 })
}
function table(x,y,z,c=teal){
 tube(ink,x,y+.409,z,.065,.8);tube(ink,x,y+.074,z,.31,.07)
 tube(oak,x,y+.814,z,.64,.089)
 for(let s of [-1,1]){
 chair(x+s*.94,y,z,-s*pi/2,c)
 tube(white,x+s*.33,y+.87,z,.14,.034)
 shape(vase,c,x+s*.33,y+.965,z,.093,.16,.093)
 tube(wood,x+s*.33,y+1.048,z,.075,.009)
 }
 planter(x,y+.86,z-.201,.112)
}
function rail(x,y,z,w,h=.76,c=iron){
 for(let j=0;j<=w+.01;j+=w/Math.ceil(w/.31))box(c,x+j,y+h*.5,z,.032,h,.033)
 for(let a of [.12,h])box(c,x+w/2,y+a,z,w+.04,.052,.056)
}
function pend(x,y,z,h){
 rod(ink,[x,y,z],[x,y-h,z],.016);shape(cone,teal,x,y-h,z,.262,.17,.262)
 dot(0xffdd89,x,y-h-.128,z,.115,.124,.115,lit);halo(x,y-h-.15,z,1.86)
}
function cooling(x,y,z){
 box(0xddd6bc,x,y+.39,z,1.26,.76,.61)
 shape(cyl,iron,x-.15,y+.4,z+.316,.316,.04,.316,pi/2)
 for(let j=0;j<12;j++)box(stone,x-.15,y+.4,z+.35,.604,.017,.02,0,0,j*pi/12)
 for(let j=0;j<7;j++)box(iron,x+.411,y+.24+j*.054,z+.313,.212,.018,.021)
 line(stone,[[x+.5,y+.25,z],[x+.9,y+.25,z],[x+.9,y,z-.5]],.045)
}
function staircase(x,y,z){
 for(let j=0;j<15;j++){
 box(oak,x,y+j*.18,z+j*.257,1.01,.136,.28)
 if(j%2==0)box(iron,x-.46,y+j*.18+.38,z+j*.257,.046,.83,.046)
 }
 rod(iron,[x-.46,y+.8,z],[x-.46,y+3.32,z+3.6],.046)
}
function windowGrid(x,y,z,w,h,n,c=iron){
 box(0xc6faff,x,y+h*.5,z,w,h,.026,0,0,0,glass)
 for(let j=0;j<=n;j++)box(c,x-w/2+j*w/n,y+h*.5,z,.053,h,.086)
 for(let d of [0,.79,1])box(c,x,y+d*h,z,w,.066,.085)
}
function counter(x,z,w,c){
 box(c,x,.55,z,w,1.02,.83)
 for(let j=-w*.46;j<w*.48;j+=.15)box(wood,x+j,.55,z+.424,.054,.91,.048)
 box(oak,x,1.104,z,w+.156,.12,1)
 box(ink,x+w*.27,1.34,z,.46,.34,.281);box(0x87d5ad,x+w*.27,1.36,z+.146,.391,.229,.022)
 planter(x-w*.34,1.169,z,.164)
}
function bicycle(x,y,z,c=red){
 place(x,y,z,0,()=>{
 for(let s of [-1,1]){
 shape(ring,ink,s*.55,.36,0,.34,.34,.34)
 for(let j=0;j<10;j++)box(stone,s*.55,.36,0,.641,.012,.012,0,0,j*pi/10)
 }
 line(c,[[-.55,.36,0],[-.18,.829,0],[.37,.77,0],[0,.36,0],[-.55,.36,0]],.035)
 rod(c,[0,.36,0],[-.21,.92,0],.032);rod(iron,[.55,.36,0],[.31,1.05,0],.034)
 box(wood,-.206,.945,0,.281,.074,.169);box(ink,.31,1.061,0,.062,.053,.449)
 box(oak,.61,.82,0,.301,.24,.343)
 })
}
// Three-storey reading garden, open central atrium
place(-7.61,.04,-6.81,0,()=>{
 for(let j=0;j<24;j++)box(j%3?0xb0865c:0xc49662,0,.037,-2.817+j*.248,7.881,.11,.24)
 for(let j=0;j<2;j++){
 box(j?0xc99e6a:0x884743,.06,.098+j*.004,.11,2.286-j*.128,.009,1.71-j*.128)
 }
 // Exposed roots in the cutaway
 tube(wood,-.32,.262,-.056,.361,.431)
 for(let j=0;j<7;j++)rod(wood,[-.32,.354,-.056],[-.32+cos(j)*.72,.099,sin(j)*.72],.085,cone)
 for(let floor=0;floor<3;floor++){
 let y=floor*2.7
 section=floor===0?0:1
 box(0xb8b499,0,y+1.35,-2.95,8,2.68,.16)
 for(let s of [-1,1]){
 box(0xbeb299,s*3.98,y+1.36,-1.88,.16,2.7,2.15)
 for(let j of [-2.84,0,2.94])box(iron,s*3.917,y+1.35,j,.173,2.7,.18)
 place(s*3.94,y,-.64,s*pi/2,()=>windowGrid(-1.76*s,.19,0,3.84,2.27,4))
 }
 for(let X of [-3.85,-1.41,1.28,3.85])box(iron,X,y+1.34,2.95,.15,2.67,.15)
 for(let X of [-2.47,.12,2.54])shelf(X,y+.107,-2.61,2.3)
 staircase(3.07,y+.18,-1.73)
 if(floor===0){
 counter(-2.1,1.53,2.9,teal)
 shelf(-2.38,.11,-.48,1.94)
 for(let j=0;j<6;j++)box(pick(mix),-2.35,1.202+j*.067,1.55,.46,.066,.314,0,R(-.31,.31))
 table(1.36,.09,1.29)
 }else{
 table(-2.24,y+.096,1.68,floor==1?red:teal)
 table(1.18,y+.096,1.46,0x966641)
 rail(-3.92,y+.05,3.16,7.88)
 }
 for(let j of [-2.72,.08,2.525])pend(j,y+2.69,1.553,R(.45,.78))
 section=1
 box(0xdecfae,0,y+2.659,2.109,8.43,.205,2.45)
 box(0xc6b997,0,y+2.659,-2.01,8.42,.21,2.13)
 for(let s of [-1,1])box(0xcbbb99,s*2.69,y+2.659,0,3.033,.21,2.05)
 box(iron,0,y+2.53,3.276,8.48,.103,.156)
 for(let j=0;j<8;j++)planter(-3.59+j*.96,y+2.78,3.051,R(.16,.29))
 trail(-4.08,y+2.74,3.322,1.74,2.38);trail(1.6,y+2.74,3.322,2.36,2.82)
 if(floor===0)windowGrid(-2.59,.2,3.02,2.45,2.11,4)
 }
 rail(-4.12,8.17,3.15,8.24,.76);rail(-4.12,8.17,-2.93,8.24,.76)
 for(let s of [-1,1])place(s*4,8.15,0,pi/2,()=>{rail(-3,0,0,6);trail(-3,0,0,5.98,2.83)})
 for(let j=0;j<18;j++)bush(R(-3.8,3.8),8.15,R(-2.76,2.66),R(.25,.68),pick(flowers))
 tree(-.32,0,-.056,1.61,true)
 sign('森 川 書 房',-.39,2.462,3.581,6.12,.815,'#164c46','#ffe9ba',2)
 sign('古 本 喫 茶',-3.72,4.71,3.574,.72,3.35,'#943a38')
 section=0
 for(let j=0;j<4;j++)planter(-3.64+j*.56,.024,3.65,.243)
 bicycle(2.48,.019,3.69)
})
function paintPosterArt(k,i){
 k.fillStyle=['#ea9969','#487474','#354466'][i];k.fillRect(0,0,256,384)
 k.fillStyle='#ffe1ad';k.beginPath();k.arc(147,117,66,0,7);k.fill()
 for(let j=0;j<4;j++){
 k.fillStyle=['#c58772','#966572','#4f5568','#28364a'][j];k.beginPath();k.moveTo(0,384)
 for(let p=0;p<=256;p++)k.lineTo(p,183+j*39+sin(p*.025+i+j)*46+cos(p*.041+j)*21)
 k.lineTo(256,384);k.fill()
 }
 k.fillStyle='#fff4d1';k.font='bold 42px SimSun,serif';k.textAlign='center';k.fillText(['春日列车','月下之海','夜 樱'][i],128,335)
 k.font='12px serif';k.fillText('SAKURAGAWA   /   04 . 12',128,364)
 k.textAlign='left'
}
/** 下一首的真实封面：cover 裁剪铺满，底部压一层渐隐 + 小字，保持原来海报的版式。 */
function paintPosterCover(k,img,title){
 const sw=img.width||1,sh=img.height||1,s=Math.max(256/sw,384/sh)
 const w=sw*s,h=sh*s
 k.save();k.beginPath();k.rect(0,0,256,384);k.clip()
 k.drawImage(img,(256-w)/2,(384-h)/2,w,h)
 const g=k.createLinearGradient(0,384*.58,0,384)
 g.addColorStop(0,'rgba(18,14,26,0)');g.addColorStop(1,'rgba(10,8,16,.9)')
 k.fillStyle=g;k.fillRect(0,0,256,384)
 k.fillStyle='#fff4d1';k.textAlign='center'
 k.font='bold 30px SimSun,serif'
 k.fillText(Array.from((title||'').trim()).slice(0,10).join(''),128,344)
 k.font='11px serif'
 k.fillText('SAKURAGAWA   /   NEXT',128,366)
 k.textAlign='left';k.restore()
}
/** 三个影院门面海报位：i=0..2，随队列第 2/3/4 首换真实封面，切换走同一套上刷换场。 */
function posterCovers(list){
 for(let i=0;i<3;i++){
 const rec=posters[i];if(!rec)continue
 const item=list&&list[i],url=item&&item.url?String(item.url):''
 if(url===rec.url)continue
 rec.url=url
 const prev=document.createElement('canvas');prev.width=256;prev.height=384
 prev.getContext('2d').drawImage(rec.t.image,0,0)
 if(!url){rec.fx={prev,img:null,title:'',p:0};continue}
 const img=new Image();img.crossOrigin='anonymous'
 const stamp=url
 img.onload=()=>{if(rec.url===stamp)rec.fx={prev,img,title:(item&&item.title)||'',p:0}}
 img.onerror=()=>{if(rec.url===stamp)rec.fx={prev,img:null,title:'',p:0}}
 img.src=url
 }
}
function poster(x,y,z,w,h,i){
 const t=texture(256,384,k=>{
 k.fillStyle=['#ea9969','#487474','#354466'][i];k.fillRect(0,0,256,384)
 k.fillStyle='#ffe1ad';k.beginPath();k.arc(147,117,66,0,7);k.fill()
 for(let j=0;j<4;j++){
 k.fillStyle=['#c58772','#966572','#4f5568','#28364a'][j];k.beginPath();k.moveTo(0,384)
 for(let p=0;p<=256;p++)k.lineTo(p,183+j*39+sin(p*.025+i+j)*46+cos(p*.041+j)*21)
 k.lineTo(256,384);k.fill()
 }
 })
 box(ink,x,y,z,w+.12,h+.12,.09)
 shape(plane,white,x,y,z+.05,w,h,1,0,0,0,new T.MeshBasicMaterial({map:t}))
 const rec={t,url:'',fx:null,tick:null}
 rec.tick=dt=>{
 const fx=rec.fx;if(!fx)return
 fx.p=Math.min(1,fx.p+dt/.62)
 const e=fx.p*fx.p*(3-2*fx.p)
 const k=t.image.getContext('2d')
 k.clearRect(0,0,256,384);k.drawImage(fx.prev,0,0)
 k.save();k.beginPath();k.rect(0,0,256,Math.round(384*e)+1);k.clip()
 fx.img?paintPosterCover(k,fx.img,fx.title):paintPosterArt(k,i)
 k.restore()
 const y=384*e,band=36
 const g=k.createLinearGradient(0,y-band,0,y)
 g.addColorStop(0,'rgba(255,246,214,0)')
 g.addColorStop(1,'rgba(255,246,214,'+(.5*Math.sin(Math.PI*Math.min(1,e*1.6)) + .05).toFixed(3)+')')
 k.fillStyle=g;k.fillRect(0,y-band,256,band)
 t.needsUpdate=true
 if(fx.p>=1){
 rec.fx=null
 k.clearRect(0,0,256,384)
 fx.img?paintPosterCover(k,fx.img,fx.title):paintPosterArt(k,i)
 t.needsUpdate=true
 }
 }
 posters[i]=rec
}
// Cinema with seats, projector, ticket window and illuminated rooftop frame
place(3.78,.04,-6.87,0,()=>{
 box(0x8f5147,0,.06,0,6.56,.11,5.75)
 box(wood,0,2.55,-2.83,6.62,5.1,.178)
 box(white,0,2.66,-2.72,4.57,2.66,.14,0,0,0,lit)
 poster(0,2.57,-2.6,1.66,2.25,2)
 for(let s of [-1,1]){
 box(red,s*2.67,2.5,-2.53,.67,4.98,.28)
 for(let j=0;j<4;j++)tube(0x832638,s*(2.39+j*.18),2.56,-2.376,.104,4.61)
 for(let j=0;j<4;j++)for(let k=0;k<3;k++)chair(s*(.69+k*.75),.151+j*.102,-1.21+j*.81,pi,red)
 }
 for(let j=0;j<4;j++)box(soil,0,.066+j*.052,-1.21+j*.81,5.96,j*.104+.14,.81)
 box(red,0,.178,2.308,.507,.033,1.014)
 for(let s of [-1,1]){
 box(gold,s*.235,.199,2.308,.024,.013,1.014)
 for(let j=0;j<5;j++)dot(0xffbd43,s*2.84,.193,j*.797-1.185,.069,.05,.069,lit)
 }
 box(ink,-2.571,.692,2.294,.461,1.143,.429)
 box(iron,-2.571,1.394,2.231,.578,.351,.796)
 shape(cyl,ink,-2.571,1.391,1.789,.155,.284,.155,pi/2)
 for(let j of [-1,1])shape(cyl,ink,-2.571,1.778,2.228+j*.225,.213,.124,.213,0,0,pi/2)
 section=2
 for(let s of [-1,1]){
 box(0xc48866,s*3.191,2.56,0,.214,5.06,5.65)
 for(let j=0;j<12;j++)box(0xf5c987,s*3.302,j*.419+.223,0,.04,.033,5.59)
 for(let j of [-2.62,0,2.62])box(paper,s*3.234,2.57,j,.268,5.15,.31)
 }
 box(0xde906a,0,3.768,2.76,6.48,2.74,.26)
 for(let j=0;j<3;j++)poster((j-1)*1.65,3.812,2.924,1.246,1.776,j)
 for(let x of [-2.965,-2.689,2.689,2.965])box(paper,x,3.72,2.958,.119,2.875,.25)
 for(let s of [-1,1]){
 box(teal,s*2.42,1.22,2.671,1.604,2.42,.192)
 windowGrid(s*2.42,.96,2.808,1.42,1.1,3,paper)
 box(wood,s*2.42,.937,3.011,1.622,.111,.61)
 lamp(s*2.99,1.751,3.29,.155)
 }
 box(0xc14e37,0,2.517,3.29,6.99,.741,1.412)
 for(let y of [2.169,2.893])box(gold,0,y,3.3,7.1,.081,1.55)
 sign('光 影 座   •   本 日 上 映',0,2.535,4.035,5.59,.54,'#ffeecc','#893837')
 for(let j=0;j<30;j++)dot(0xffdf8e,-3.365+j*.232,2.157,4.087,.043,.043,.043,lit)
 box(0xc9bfa4,0,5.137,0,6.81,.286,5.93)
 for(let x of [-2.81,-1.46,1.46,2.81]){
 box(iron,x,6.123,1.87,.12,2.136,.158)
 rod(iron,[x,5.239,.02],[x,7.083,1.85],.065)
 }
 sign('光 影 座',0,6.719,2.014,7.32,1.513,'#752f36','#ffefcc',0)
 for(let y of [5.889,7.55])box(gold,0,y,2.082,7.53,.079,.16)
 for(let j=0;j<29;j++)for(let y of [5.901,7.534])dot(0xffe093,-3.618+j*.259,y,2.183,.043,.043,.043,lit)
 for(let x of [-2.62,0,2.62]){
 line(ink,[[x,7.32,1.774],[x,7.864,1.774],[x,7.864,2.621]],.029)
 pend(x,7.906,2.602,.09)
 }
 cooling(-2,5.29,-1.51);cooling(-.49,5.29,-1.51)
 trail(-3.39,5.29,2.99,1.31,2.1);trail(1.86,5.29,2.99,1.536,2.84)
 section=0
})
place(10.85,.04,-6.458,0,()=>{
 box(wood,0,.069,0,5.64,.136,5.671)
 box(0xe7cf9f,0,1.64,-2.663,5.634,3.254,.2)
 for(let x of [-1.81,0,1.81]){
 box(wood,x,1.236,-2.491,1.726,2.158,.174)
 for(let row=0;row<4;row++){
 const y=.251+row*.534
 box(oak,x,y,-2.289,1.72,.068,.485)
 for(let j=0;j<4;j++){
 let X=x-.625+j*.418,c=pick(mix)
 if(row%2){
 tube(c,X,y+.241,-2.235,.164,.391);tube(gold,X,y+.439,-2.235,.169,.067)
 box(white,X,y+.244,-2.077,.091,.189,.019)
 }else{
 dot(c,X,y+.196,-2.235,.178,.165,.183);tube(paper,X,y+.366,-2.235,.086,.077)
 }
 }
 }
 }
 for(let j=0;j<17;j++)box(j%3?0xb68454:0xc39365,0,.142,-2.567+j*.324,5.41,.017,.315)
 dot(teal,-.396,1.415,-.677,.312,.254,.253)
 tube(gold,-.396,1.646,-.677,.175,.053)
 shape(ring,teal,-.127,1.407,-.677,.149,.17,.143)
 rod(teal,[-.563,1.391,-.677],[-.838,1.621,-.677],.081)
 for(let j=0;j<3;j++)shape(vase,white,j*.243+.21,1.248,-.519,.101,.151,.104)
 table(-1.31,.166,1.33);table(1.26,.166,1.33,red);counter(.1,-.661,3.931,wood)
 section=3
 for(let s of [-1,1]){
 box(wood,s*2.7,1.584,0,.174,3.22,5.683)
 for(let x of [1.076,2.721])box(wood,s*x,1.533,2.703,.172,3.061,.174)
 windowGrid(s*1.902,.16,2.73,1.58,2.41,4,wood)
 box(ink,0,3.672,s*1.589,6.266,.186,3.616,.494*s)
 for(let j=-17;j<=17;j++)shape(cyl,0x4a5661,j*.18,3.819,s*1.582,.082,3.649,.082,pi/2+s*.494)
 box(iron,0,2.88,s*3.198,6.47,.18,.23)
 lamp(s*1.213,1.878,3.187,.328)
 rod(ink,[s*1.213,2.217,3.187],[s*1.213,2.91,3.187],.026)
 for(let j=0;j<13;j++)box(wood,s*2.731,3+j*.12,0,.139,.122,5.54-j*.413)
 }
 for(let j=-4;j<=4;j++)box(teal,j*.588,2.415,3,.574,.695,.114)
 sign('青 葉 茶 寮',0,2.6,3.238,2.951,.767,'#563832')
 box(ink,0,4.696,0,6.683,.233,.321)
 trail(-3.01,2.989,3.32,1.61,1.825);trail(1.474,2.989,3.32,1.477,1.755)
 section=0
 for(let x of [-2.441,1.876,2.393])planter(x,0,3.54,.274)
})
// Stone stairs, curved vermilion footbridge and bronze finials
const bridge=-.82
for(let j=0;j<=36;j++){
 const z=-.546+j*.177,h=.129+.794*sin(pi*j/36)
 box(j%2?0xb97049:0xb17650,bridge,h,z,2.986,.135,.172,-.382*cos(pi*j/36))
 for(let s of [-1,1]){
 let x=bridge+s*1.358
 for(let y of [-.17,.278,.615,.928])box(y<0?0x82342d:red,x,h+y,z,.154,y<0?.285:.098,.206,-.383*cos(pi*j/36))
 if(j%2===0)box(red,x,h+.465,z,.073,.91,.075)
 if(j%6===0){
 box(red,x,h+.547,z,.186,1.184,.194)
 for(let y of [.146,.94,1.139])box(ink,x,h+y,z,.211,.109,.222)
 dot(gold,x,h+1.239,z,.112,.161,.112)
 if(j===0||j===36){
 box(iron,x,h+1.406,z,.093,.915,.093);lamp(x,h+1.933,z,.197);box(ink,x,h+2.221,z,.51,.131,.51)
 }
 }
 }
}

for(let [x,w] of [[-14.89,12.21],[1.07,13.84]]){
 rail(x,.08,-.208,w,.695)
 for(let j=x;j<x+w;j+=1.584){
 box(stone,j,.445,-.231,.211,.828,.234);box(paper,j,.885,-.231,.248,.087,.255)
 if(R()<.74)ivy(j,j>1.5 && j<9.25 ? .115 : .805,.07,1.279,pink)
 }
}
sign('桜 川   •   春 の 市',5.386,.56,.127,7.721,.949,'#175456','#fff1c3',1)
for(let j of [1.643,9.131])box(wood,j,.456,-.031,.167,1.598,.155)
for(let z of [-7,-4,-1])for(let x of [-2.48,.492]){
 box(stone,x,.126,z,.25,.264,1.11)
 bush(x,.239,z,.42,pick(flowers))
}
for(let j=0;j<15;j++)box(0xc2baa0,bridge,.021,-3.953-j*.436,2.644,.117,.414)
section=4
tree(-13.28,0,-5.94,1.08,false,true)
tree(-1.247,0,-8.783,1.17)
tree(7.686,0,-8.61,1.37,false,true)
tree(13.631,0,-3.176,.98)
section=0
tree(-13.697,0,7.63,1.11)
tree(13.358,0,8.315,1.188,false,true)
for(let j=0;j<38;j++)bush(-14.5+j*.78,.037,-10.21,.396,pick(flowers))
for(let j=0;j<32;j++)bush(pick([-14.344,14.279]),0,R(-10,-1),R(.346,.724),pick(flowers))
// Disused local bus, now a tiny flower market annex
place(-8.426,.037,8.41,-.052,()=>{
 for(let x of [-1.86,1.86])for(let s of [-1,1]){
 shape(cyl,ink,x,.434,s*1.011,.478,.296,.478,pi/2)
 shape(cyl,stone,x,.434,s*1.176,.299,.054,.299,pi/2)
 shape(cyl,iron,x,.434,s*1.214,.136,.036,.136,pi/2)
 for(let j=0;j<6;j++)dot(paper,x+.204*cos(j*pi/3),.434+.204*sin(j*pi/3),s*1.213,.024)
 }
 box(teal,0,.903,0,6.004,.855,2.213);box(paper,0,1.36,0,5.98,.264,2.214)
 box(paper,0,2.522,0,5.993,.24,2.193);box(teal,0,2.679,0,5.941,.134,2.146)
 for(let s of [-1,1]){
 box(wood,0,1.146,s*1.116,5.98,.069,.043)
 for(let j=0;j<7;j++){
 const X=-2.558+j*.849
 box(iron,X-.41,1.952,s*1.063,.076,1.026,.084)
 box(0xace8ec,X,1.941,s*1.065,.802,.901,.024,0,0,0,glass)
 box(iron,X,2.204,s*1.063,.852,.046,.077)
 planter(X,1.491,s*.884,.189)
 }
 box(iron,2.945,1.945,s*1.064,.084,1.102,.1)
 box(stone,3.014,.556,0,.137,.176,2.29)
 shape(cyl,white,3.042,.956,s*.794,.151,.116,.151,0,0,pi/2,lit)
 box(iron,2.992,1.928,s*.972,.12,1.156,.11)
 }
 box(ink,3.008,.918,0,.054,.414,1.013)
 for(let j=0;j<5;j++)box(stone,3.046,.761+j*.08,0,.059,.022,1)
 for(let j=0;j<4;j++)chair(-1.99+j*1.17,1.395,0,pi/2)
 sign('花　見　循　環',0,.856,1.134,2.55,.417,'#ffeac3','#264a45')
 place(3.042,2.469,0,pi/2,()=>sign('03   桜 川',0,0,0,1.498,.356))
 cooling(-1.537,2.753,.06)
 trail(-2.886,2.765,1.079,3.98,2.508)
 for(let j=0;j<12;j++)bush(R(-2.676,2.777),2.748,R(-.83,.811),R(.237,.617),pick(flowers))
})
tube(iron,-4.22,1.165,8.866,.058,2.33)
shape(cyl,red,-4.22,2.29,8.866,.398,.116,.398,pi/2)
sign('桜 川',-4.22,2.269,8.937,.651,.247,'#fff2d3','#6d3834')
sign('時刻表',-4.22,1.243,8.938,.537,.812,'#ffefd2','#445651')
bicycle(-3.139,0,9.688,teal)
function bench(x,z){
 for(let j=0;j<4;j++)box(oak,x,.466,z+j*.126,1.999,.076,.114)
 for(let j=0;j<3;j++)box(oak,x,.719+j*.131,z-.069,1.998,.117,.077)
 for(let s of [-1,1]){
 box(iron,x+.744*s,.471,z-.089,.059,.991,.065)
 box(iron,x+.744*s,.231,z+.371,.062,.464,.062)
 }
}
bench(2.475,7.94);bench(5.144,-1.618)
place(8.716,.021,8.257,0,()=>{
 for(let s of [-1,1])for(let t of [-1,1])box(wood,s*2.035,1.162,t*1.028,.084,2.379,.094)
 for(let j=0;j<15;j++){
 box(j%2?white:0xd96554,-2.239+j*.32,2.429,0,.316,.107,2.852,.158)
 box(j%2?white:0xd96554,-2.239+j*.32,2.076,1.396,.314,.311,.102)
 }
 sign('川 辺 生 花 店',0,2.256,1.468,2.35,.566,'#28584a')
 for(let j=0;j<3;j++){
 box(wood,0,.22+j*.311,.991-j*.556,4.046,.301,.571)
 for(let i=0;i<8;i++)planter(-1.751+i*.501,.377+j*.312,.989-j*.556,.217,pick(mix))
 }
 for(let s of [-1,1]){lamp(s*1.663,1.659,1.235,.194);planter(s*2.27,.028,1.31,.352)}
})
for(let x of [-12.43,7.69]){
 for(let j=0;j<6;j++)planter(x+R(-.43,.46),0,R(-3.066,-1.293),R(.145,.31))
}
// Sagging wires, lamps, glowing festival garlands
function cable(a,b,h,r,lanterns=false){
 let prev=a
 for(let j=1;j<=28;j++){
 const p=a.map((v,i)=>v+(b[i]-v)*j/28)
 p[1]-=h*sin(pi*j/28)
 rod(ink,prev,p,r)
 if(lanterns&&j%3===1)lamp(p[0],p[1]-.17,p[2],.118)
 if(j%9===4)ivy(...p,.55)
 prev=p
 }
}
for(let x of [-13.696,-3.165,7.861,14.139]){
 tube(0x665548,x,2.678,-1.189,.098,5.341)
 for(let h of [4.659,5.07]){
 box(iron,x,h,-1.189,.085,.106,1.39)
 for(let s of [-1,1])tube(paper,x,h+.115,-1.189+s*.546,.073,.172)
 }
 line(ink,[[x,3.522,-1.189],[x,3.869,-.406],[x,3.869,.128]],.034)
 pend(x,3.926,.097,.124);ivy(x,4.663,-1.083,3.147)
}
section=4
for(let [x,X] of [[-13.696,-3.165],[7.861,14.139]]){
 for(let s of [-1,1])cable([x,5.231,-1.189+s*.546],[X,5.231,-1.189+s*.546],.591,.013)
 const lampHeight=x<0?4.93:4.126
 cable([x,lampHeight,-1.189],[X,lampHeight,-1.189],.435,.014,true)
}
section=0
for(let x of [-13.839,12.514]){
 for(let j=0;j<13;j++)box(oak,x,-.11,3.591+j*.165,1.986,.116,.159)
 for(let s of [-1,1])for(let z of [3.626,5.264]){tube(wood,x+.896*s,-.351,z,.098,1.221);tube(iron,x+.896*s,.174,z,.107,.079)}
}
function cat(x,y,z,c){
 dot(c,x,y+.244,z,.178,.25,.181);dot(c,x,y+.534,z,.22,.192,.196)
 for(let s of [-1,1]){
 shape(cone,c,x+s*.134,y+.713,z,.076,.151,.067)
 dot(ink,x+s*.083,y+.548,z+.172,.021,.034,.021)
 }
 line(c,[[x,y+.113,z],[x-.249,y+.119,z],[x-.368,y+.242,z],[x-.364,y+.46,z]],.048)
}
cat(-13.461,-.041,4.198,white)
cat(-6.722,2.818,8.619,0xeb9550)
const wind=plantBanks()
box(0x276267,0,-1.423,2.65,30,.332,5.31)
for(let x of [-14.978,14.978])box(0x388f92,x,-.946,2.65,.033,.711,5.3)
// Service alleys: downpipes, glazed sashes, laundry and access ladder.
const windowLight=new T.MeshBasicMaterial({color:0x415b62})
function sash(x,y,z,w,h){
 if(section>=5&&Math.floor((x+y)*4)%3)box(0xffffff,x,y,z,w,h,.085,0,0,0,windowLight)
 else box(0x415b62,x,y,z,w,h,.085)
 for(let j=-1;j<=1;j++){
 box(paper,x+w*j*.5,y,z+.05,.055,h+.09,.063)
 box(paper,x,y+h*j*.5,z+.061,w+.061,.046,.054)
 }
 box(wood,x,y-h*.5,z+.138,w+.151,.094,.326)
}
for(const [id,X,Z,W,H] of [[1,-7.61,-9.866,8,8.1],[2,3.78,-9.838,6.58,5.17],[3,10.85,-9.241,5.44,3.14]]){
 section=id
 place(X,0,Z,pi,()=>{
 for(let i=0;i<(id===1?3:id===2?2:1);i++){
 const y=1.46+i*2.636
 for(let x of [-W*.296,0,W*.296]){
 sash(x,y,.072,W*.205,1.129)
 box(wood,x,y-.526,.284,1.266,.143,.267)
 for(let j=0;j<4;j++)vines.pot(x-.462+j*.302,y-.45,.271,.133)
 }
 box(iron,0,y+1.03,.114,W,.086,.177)
 if(id!==3)cooling(-W*.214,y-.974,.206)
 }
 for(let s of [-1,1]){
 tube(iron,s*(W/2-.209),H*.5,.178,.067,H)
 for(let j=.36;j<H;j+=1.68)tube(stone,s*(W/2-.209),j,.178,.09,.119)
 }
 if(id===1){
 cable([-2.86,5.424,.439],[2.86,5.424,.439],.178,.021)
 for(let j=0;j<6;j++){
 const x=-2.271+j*.909,y=5.424-.178*cos(x*.54),c=pick([teal,red,paper,0x92b5cd])
 box(c,x,y-.444,.445,.664,.857,.044)
 box(white,x,y-.721,.478,.662,.063,.028)
 for(let s of [-1,1])box(oak,x+s*.219,y,.452,.048,.16,.062)
 }
 }
 if(id===2){
 for(let u of [-1,1])box(iron,1.166+u*.287,2.746,.4,.061,5.644,.085)
 for(let j=0;j<16;j++)box(iron,1.166,.401+j*.321,.4,.62,.043,.049)
 }
 trail(-W/2,H+.082,.22,W-.173,2.33)
 })
}
section=0
// A narrow stone edge, trailing ground cover and a brass name plaque
for(let i=0;i<39;i++){
 let x=-14.64+i*.77
 box(pick([0x878373,0x737672,0x969785]),x,-.195,20.372,.758,.352,.282)
 if(R()<.61)ivy(x,-.055,20.536,R(.27,1.19),pink)
 if(R()<.74)bush(x,.041,10.137,.212,pick(flowers))
}
for(let j=0;j<26;j++){
 let x=R(-13,14)
 if(abs(x-bridge)>2.3)ivy(x,.06,5.21,R(.319,.76))
}
sign('桜 川 旧 町   •   ０１',0,-.889,20.653,4.982,.736,'#90683e','#ffe2a5')
for(let s of [-1,1])dot(gold,s*2.615,-.889,20.64,.069)
for(let j=0;j<23;j++)bush(R(-4.34,5.17),.04,R(9.634,10.242),R(.18,.418),pick(flowers))
for(let x of [-13.697,13.358])for(let j=0;j<17;j++){
 let a=j*2.402
 bush(x+cos(a)*.936,.061,(x<0?7.63:8.315)+sin(a)*.822,R(.188,.472),pick(flowers))
}
for(let j=0;j<49;j++){
 let x=R(-14,14),z=R(-9,-3.94)
 if(abs(x+2.633)<.522||abs(x-7.46)<.49)bush(x,.091,z,.281,pink)
}
section=1
for(let j=0;j<13;j++){
 let X=-11.49+R(7.356)
 ivy(X,8.136,-3.418,R(.54,3.424),pick([pink,0x9c4376,0]))
}
southDistrict()
vines.finish()
for(const {g,m,items,section:id} of groups.values()){
 const mesh=new T.InstancedMesh(g,m,items.length)
 items.forEach(([mat,c],i)=>{mesh.setMatrixAt(i,mat);mesh.setColorAt(i,new T.Color(c))})
 mesh.castShadow=m===matte||m===foliage||m===canopyShadow;mesh.receiveShadow=m===matte||m===foliage
 mesh.userData.section=id
 sections.push(mesh);scene.add(mesh)
}
groups.clear()
// Orthographic depth shading and fine contour lines
const rt=new T.WebGLRenderTarget(1,1,{depthTexture:new T.DepthTexture(1,1)})
const quadScene=new T.Scene(),screenCam=new T.OrthographicCamera(-1,1,1,-1,0,2)
const shader=new T.ShaderMaterial({
 uniforms:{pic:{value:rt.texture},dep:{value:rt.depthTexture},texel:{value:new T.Vector2()},pixel:{value:.02},hour:{value:0},gain:{value:1},warm:{value:0}},
 vertexShader:'varying vec2 v; void main(){v=uv;gl_Position=vec4(position.xy,0.,1.);}',
 fragmentShader:`varying vec2 v;
 uniform sampler2D pic,dep;uniform vec2 texel;uniform float hour,pixel,gain,warm;
 float z(vec2 uv){return texture2D(dep,uv).x*134.9;}
 void main(){
 vec3 col=texture2D(pic,v).rgb;
 float d=z(v);
 float f=distance(vec2(.47,.48),v);
 if(d>134.7){
 vec3 a=mix(vec3(1.,.91,.698),vec3(1.,.652,.43),min(hour,1.));
 vec3 b=mix(vec3(.44,.681,.657),vec3(.596,.321,.41),min(hour,1.));
 vec3 c=mix(a,b,smoothstep(.12,.84,f+v.y*.13));
 col=mix(c,mix(vec3(.109,.132,.173),vec3(.014,.023,.057),f*1.45),max(hour-1.,0.));
 }else{
 float occ=0.,edge=0.;
 vec2 dir=vec2(1.,0.);
 for(int i=0;i<8;i++){
 vec2 stepUV=dir*texel;
 float delta=d-z(v+stepUV);
 edge+=smoothstep(pixel*2.2,pixel*9.,delta);
 for(int k=1;k<=2;k++){
 float r=float(k*k)*2.35;
 float a=d-z(v+stepUV*r);
 float b=d-z(v-stepUV*r);
 occ+=smoothstep(.02,.25,(a+b)*.52)*(1.-smoothstep(.32,1.6,max(a,b)));
 }
 dir=mat2(.7071,.7071,-.7071,.7071)*dir;
 }
 col*=1.-min(.45,occ*.039);
 col=mix(col,vec3(.029,.018,.034),min(edge*.096,.56));
 col=pow(col,vec3(.96))*(1.06-.24*f);
 }
 // 曝光与色温在最后一步统一压，招牌、水面、天空一起受影响，不会只亮一半。
 col*=gain;
 col=vec3(col.r*(1.+warm*.16),col.g*(1.+warm*.03),col.b*(1.-warm*.16));
 float grain=fract(sin(dot(v,vec2(178.1,312.5)))*827.2);
 gl_FragColor=vec4(col+(grain-.5)*.008,1.);
 #include <colorspace_fragment>
 }`})
quadScene.add(new T.Mesh(new T.PlaneGeometry(2,2),shader))
const canal=createCanal()
const petals=new T.InstancedMesh(rock,lit,1550)
const flakes=Array.from({length:1550},(_,i)=>{
 petals.setColorAt(i,new T.Color(pick([0xffe9f1,0xffb7c8,0xff91af])))
 return [R(-14.5,12.6),R(-9.8,9.7),R(12),R(.48,1.13),R(.045,.092)]
})
petals.frustumCulled=false;scene.add(petals)
let t=0,mode=0,heavy=false,lyrics=0,lastLine=-1,auto=false,phase=0,cut=0
// 镜头缓动系数：拖动/定版用 10（跟手），随机版位切镜头时降到 1.2 慢慢飘过去。
let easeK=10,lastText='',shakeOn=true,shakeAmp=1,shakeRoll=1,lastRoll=0
const example=['风把花寄往春天','沿着小河慢慢走','旧车站还亮着灯','等你从桥那头来']
let lines=example,start=0
$('edit').onclick=()=>{
 $('text').value=lines.join('\n');$('editor').showModal()
}
$('close').onclick=()=>$('editor').close()
$('original').onclick=()=>$('text').value=example.join('\n')
$('apply').onclick=()=>{
 const newLines=$('text').value.split(/\r?\n/).map(s=>s.trim()).filter(Boolean)
 lines=newLines.length?newLines:example
 start=t;lastLine=-1
 $('editor').close()
 if(lyrics===3)$('signs').selectedIndex=0
 $('signs').dispatchEvent(new Event('change'))
}
function updateSigns(){
 if(embedded)return
 const index=Math.floor((t-start)/5)%lines.length
 if(lastLine===index)return
 canal.refresh()
 boards.forEach(({draw,text},i)=>draw(i===lyrics?lines[index]:text));lastLine=index
}
// 光影：基础强度由 timeOfDay 记下来，之后调的是倍率，换时段也不会把用户调的值丢掉。
let baseSun=1,baseHemi=1,baseHalo=1,baseGlow=1
let lightExp=1,lightAmb=1,lightGlow=1,lightTint=0,reactive=false,lightGain=1,pulseNow=0,pulseSm=0,pulseSlow=0,pulseBeat=0,haloScale=-1
function applyLight(){
 // 律动只驱动三样：暖灯、色彩冷暖、曝光。天光/环境光/招牌光晕保持不动。
 const beat=reactive?pulseBeat*lightGain:0
 sun.intensity=baseSun*lightAmb
 hemi.intensity=baseHemi*lightAmb
 haloMat.opacity=Math.min(2,baseHalo*(.55+lightGlow*.75)*(reactive?Math.min(1.9,.3+beat*1.5):1))
 // 暖灯律动时从 0 起跳：没有鼓点就是暗的，鼓点来了整片窗格一起亮。
 glowRooms.forEach(o=>{o.intensity=reactive?baseGlow*lightGlow*Math.min(1.7,beat*2.6):baseGlow*lightGlow})
 shader.uniforms.gain.value=lightExp*(1+beat*.4)
 shader.uniforms.warm.value=Math.max(-1,Math.min(1,lightTint+(reactive?beat*.6:0)))
}
function timeOfDay(i){
 mode=i
 windowLight.color.set([0x415b62,0xdb9354,0xffba65][i])
 for(let [j,id] of ['day','dusk','night'].entries())$(id).classList.toggle('on',i==j)
 document.body.classList.toggle('night',i==2)
 shader.uniforms.hour.value=i;canal.light(i)
 blooms.color.set([0xffffff,0xffc3b5,0x906e95][i]);leaves.color.set([0xffffff,0xfba585,0x556f82][i]);sun.color.set([0xffefd8,0xffad6b,0x999dff][i]);sun.intensity=[2.23,2.11,.54][i]
 hemi.color.set([0xfffcff,0xffc2ce,0x99acff][i]);hemi.groundColor.set([0xf7dcdb,0xe4a391,0x9772ab][i])
 hemi.intensity=[1.76,1.59,.89][i];haloMat.opacity=[.58,.93,1.22][i]
 baseSun=sun.intensity;baseHemi=hemi.intensity;baseHalo=haloMat.opacity
 glowRooms.forEach(o=>o.intensity=[3.1,6.5,10.3][i])
 baseGlow=[3.1,6.5,10.3][i]
 applyLight()
}
const glowRooms=[[-10.48,2.1,15.6],[10.6,2.1,15.6],[-7.4,1.87,-5.25],[-7.8,5.11,-5.23],[4.07,2.21,-3.44],[10.81,1.94,-4.97]].map(p=>{
 const lamp=new T.PointLight(0xffb455,3.1,5.5,1.5)
 lamp.position.set(...p);scene.add(lamp);return lamp
})
timeOfDay(0)
function openHouse(id){
 cut=id;canal.refresh()
 for(let o of [...sections,...lights]){
 const group=o.userData.section
 o.visible=!id||(group!==id&&group!==4)
 }
 renderer.shadowMap.needsUpdate=true
 $('exit').hidden=!id
}
const views=[[0,5.19,4.21,.206,.536,.708],[-7.47,3.92,-5.15,.21,.477,2.42],[3.75,4.196,-5.58,-.21,.426,2.95],[10.85,1.945,-5.279,-.177,.508,3.64],[-.86,1.224,2.81,.66,.719,3.298],[8.76,1.369,8.91,-.733,.489,5.04],[-8.168,1.264,8.451,.669,.657,3.78],[5.22,-.57,2.65,.18,1.038,5.67],[0,4.51,16.22,3.19,.615,1.121],[-10.482,5.37,17.396,3.626,.598,1.622],[10.603,5.763,17.396,2.696,.621,1.54],[0,1.003,17.241,3.585,.532,3.35],[-5.289,6.93,-3.46,.283,.182,7.71],[8.55,.958,9.11,-.762,.493,8.323]]
let current=views[0].slice(),goal=current.slice(),world=40,H=22
function stop(){auto=false;$('play').classList.remove('on')}
function go(i,inside=false){
 document.body.classList.toggle('detail',i!==0)
 stop();$('spots').selectedIndex=i;goal=views[i].slice()
 openHouse(inside?(i>=9?i-4:i):0)
 if(inside){
 goal[1]=1.04;goal[2]-=1.23;goal[3]=.054;goal[4]=.85;goal[5]=3.13
 if(i>=9){goal[2]=17.396;goal[3]=pi;goal[5]=3.67}
 }
}
// Zilux drives the sign from the player's clock. The preview keeps its own sample timer.
let framing=-1
// 随机版位换房子：一句话上台后短暂停一下，再用三次缓动飘过去。
// 以前用指数趋近，第一帧就吃掉三成行程，看上去是「啪」一下瞬移，末段又拖尾。
let glide=null,houseLines=0,pendingBoard=null
// 缓动曲线：CSS 那种三次贝塞尔，控制点由「设置 → 镜头缓动」给，末端斜率小，停下才柔和。
let easeCurve=[.33,1,.45,1],easeDur=1.8
function bezierX(t,x1,x2){
 let lo=0,hi=1,u=t
 for(let i=0;i<24;i++){
  const x=3*(1-u)*(1-u)*u*x1+3*(1-u)*u*u*x2+u*u*u
  if(Math.abs(x-t)<1e-4)break
  if(x<t)lo=u;else hi=u
  u=(lo+hi)/2
 }
 return u
}
function easeAt(p){
 const [x1,y1,x2,y2]=easeCurve
 if(p<=0)return 0
 if(p>=1)return 1
 const u=bezierX(p,x1,x2)
 return 3*(1-u)*(1-u)*u*y1+3*(1-u)*u*u*y2+u*u*u
}
function glideTo(to,dur,delay){
 glide=to?{from:current.slice(),to:to.slice(),t0:performance.now()+delay*1000,dur:dur*1000}:null
}
function boardGoal(which){
 if(framing===2)return views[0].slice()
 const [x,y,z,yaw,pitch,width]=[
 [3.78,6.759,-4.856,-.103,.28,7.32],
 [5.386,.56,.127,-.14,.49,7.721],
 [-8,2.502,-3.229,.268,.38,6.12]
 ][which]
 // 镜头尺度：特写用原来街景的尺寸，街景再往外收一点，全镇单独走 views[0]。
 return [x,y,z,yaw,pitch,Math.min(world*(framing===0 ? .43 : .32)/width,H/3.5)]
}
function frameBoard(){goal=boardGoal(lyrics)}
// 嵌入播放器里按真实帧间隔自适应：先降画质档，档位耗尽再退回 30fps。
let notch=0,budget=16,fpsT0=0,fpsN=0,nextDue=0,bootAt=0,bad=0
// 固定 16ms 的节拍会把高刷屏（144/240Hz）硬砍成 60fps，看上去就是「被限帧」。
// 启动时量一次屏幕刷新率，节拍跟着刷新率走。
// 用户明确选了 60/120 时 fpsLocked=true，低帧降级只降画质不动上限；「跟随屏幕」才按刷新率自适应。
let refresh=60,fpsCap=60,fpsLocked=true
function pace(){
 fpsCap=Math.max(30,Math.min(fpsCap,fpsLocked?120:240))
 budget=1000/fpsCap;nextDue=0
}
const QUALITY=[1,.85,.72],SUPER=[1.5,1.15,.85]
function applyQuality(){
 // 嵌入时按窗口原生像素渲染（以前封顶 1920×1260，2K 窗里是放大显示，放大视角就出锯齿）；
 // 性能交给上面的自适应档位兜底。
 const base=embedded?Math.min(Math.max(devicePixelRatio,1),2,2560/innerWidth,1600/innerHeight):Math.min(Math.max(devicePixelRatio,1.24),1.72,2420/innerWidth)
 renderer.setPixelRatio(base*QUALITY[notch])
 renderer.setSize(innerWidth,innerHeight)
 const size=renderer.getDrawingBufferSize(new T.Vector2())
 const ss=SUPER[notch]||1
 canal.resize(size.x,size.y)
 // 离屏层带深度贴图，开不了 MSAA（three 的多重采样会丢掉深度纹理），改成超采样后在
 // 最后那一遍 quad 里缩小回画布尺寸，几何边缘就平滑了。
 rt.setSize(Math.round(size.x*ss),Math.round(size.y*ss))
 shader.uniforms.texel.value.set(1/rt.width,1/rt.height)
}
function resize(){
 if(!innerWidth||!innerHeight)return
 const ratio=innerWidth/innerHeight
 world=Math.max(38.8,25.98*ratio);H=world/ratio
 cam.left=-world/2;cam.right=world/2;cam.top=H/2;cam.bottom=-H/2
 if(framing>=0)frameBoard()
 applyQuality()
}
 onresize=()=>{if(embedded){notch=0;fpsT0=0;bad=0;fpsCap=fpsLocked?fpsCap:refresh;pace()}resize()};resize()
// 量一次屏幕刷新率：取 30 帧间隔的中位数，避开首帧和偶尔的长帧。
if(embedded)(()=>{
 let prev=0,n=0;const gaps=[]
 const step=t=>{if(prev)gaps.push(t-prev);prev=t;if(++n<31)return requestAnimationFrame(step)
  gaps.sort((a,b)=>a-b)
  const med=gaps[Math.floor(gaps.length/2)]||1000/60
 refresh=Math.max(30,Math.min(360,1000/med));fpsCap=fpsLocked?fpsCap:refresh;pace()}
 requestAnimationFrame(step)
})()
$('spots').onchange=e=>go(e.target.selectedIndex)
$('signs').onchange=e=>{
 lyrics=e.target.selectedIndex;lastLine=-1
 if(lyrics===0){go(2);goal=[3.78,6.05,-4.82,-.138,.325,3.68]}
 if(lyrics===1){go(4);goal=[5.3,.59,0,-.23,.61,3.64]}
 if(lyrics===2){go(1);goal=[-8,2.502,-3.229,.268,.38,3.86]}
}
$('home').onclick=$('exit').onclick=()=>go(0)
$('snow').onclick=()=>{heavy=!heavy;$('snow').classList.toggle('on',heavy)}
$('clean').onclick=()=>document.body.classList.toggle('clean')
canvas.ondblclick=$('clean').onclick
$('play').onclick=()=>{
 if(auto)return stop()
 go(0);phase=0;auto=true;$('play').classList.add('on')
}
;['day','dusk','night'].forEach((s,i)=>$(s).onclick=()=>timeOfDay(i))
onkeydown=e=>{
 if($('editor').open)return
 if(e.key.toLowerCase()==='h')$('clean').click()
 if(e.key==='Escape'){document.body.classList.remove('clean');go(0)}
 if(e.key===' '&&e.target===document.body)$('play').click()
}
canvas.oncontextmenu=e=>e.preventDefault()
const clamp=T.MathUtils.clamp
let drag=null
const hits=[[-7.61,4,-6.81,8.14,8,6.36],[3.78,3.21,-6.87,6.6,6.5,5.98],[10.85,1.91,-6.458,5.9,4.1,5.92],[-.82,.71,2.66,3.01,1.66,6.3],[8.716,1.315,8.257,4.6,2.75,2.87],[-8.426,1.35,8.41,6.06,2.835,2.225],[-10.482,5.27,17.396,6.26,10.55,5.22],[10.603,5.91,17.396,6.26,11.8,5.22],[0,1,17.241,3.1,1.9,3.1]].map(([x,y,z,w,h,d],i)=>{
 const m=new T.Mesh(new T.BoxGeometry(w,h,d))
 m.position.set(x,y,z);m.updateMatrixWorld();m.userData.n=i>=6?i+3:i+1;return m
})
canvas.onpointerdown=e=>{
 canvas.setPointerCapture(e.pointerId);beginDrag(e)
}
function beginDrag(e){
 stop()
 easeK=10
 // 手动接管就丢掉自动运镜的缓入，不然两边同时改相机，手感会打架。
 glide=null
 drag=[e.clientX,e.clientY,e.button===1||e.button===2,goal.slice()]
}
canvas.onpointermove=moveDrag
function moveDrag(e){
 if(!drag)return
 let [x,y,pan,b]=drag,dx=e.clientX-x,dy=e.clientY-y
 if(pan){
 let f=world/innerWidth/b[5]
 goal[0]=clamp(b[0]-dx*f*cos(b[3]),-15,15);goal[2]=clamp(b[2]+dx*f*sin(b[3]),-11,21)
 goal[1]=clamp(b[1]+dy*f,-1,14)
 }else{
 goal[3]=b[3]-dx*.0059;goal[4]=clamp(b[4]+dy*.004,.068,1.503)
 }
}
canvas.onpointercancel=()=>drag=null
canvas.onpointerup=e=>{
 if(drag&&!drag[2]&&Math.hypot(e.clientX-drag[0],e.clientY-drag[1])<4){
 let ray=new T.Raycaster()
 ray.setFromCamera({x:e.clientX/innerWidth*2-1,y:1-e.clientY/innerHeight*2},cam)
 let i=ray.intersectObjects(hits).find(hit=>hit.distance>=cam.near)?.object.userData.n
 if(i)go(i,(i<=3||i===9||i===10)&&cut!==(i>=9?i-4:i))
 }
 drag=null
}
canvas.onwheel=zoom
function zoom(e){
 stop()
 glide=null
 let old=goal[5],next=clamp(old*Math.exp(-e.deltaY*.00142),.65,14),a=goal[3],b=goal[4]
 let x=(e.clientX/innerWidth-.5)*world*(1/old-1/next),y=(.5-e.clientY/innerHeight)*H*(1/old-1/next)
 goal[0]=clamp(goal[0]+cos(a)*x-sin(a)*sin(b)*y,-16,16)
 goal[1]=clamp(goal[1]+cos(b)*y,-1,15)
 goal[2]=clamp(goal[2]-sin(a)*x-cos(a)*sin(b)*y,-11,21)
 goal[5]=next
}
let last=performance.now(),frames=0
function render(now){
 if(embedded){
  if(document.hidden){requestAnimationFrame(render);return}
  if(budget){
   if(now<nextDue){requestAnimationFrame(render);return}
   nextDue+=budget
   if(now-nextDue>budget)nextDue=now+budget
  }
  if(!bootAt)bootAt=now
  if(!fpsT0){fpsT0=now;fpsN=0}
  fpsN++
  if(now-bootAt>2500&&now-fpsT0>1200){
   if(fpsN*1000/(now-fpsT0)<Math.min(fpsCap,120)*.7){if(++bad>1){bad=0
    // 先降画质（超采样档位）；画质降到底再动帧率，且只有「跟随屏幕」允许自动降帧。
    if(notch<QUALITY.length-1){notch++;applyQuality()}
    else if(!fpsLocked&&fpsCap>61){fpsCap=Math.max(60,Math.round(refresh/2));pace()}
    else if(!fpsLocked)budget=33
   }}else bad=0
   fpsT0=now;fpsN=0
  }
 }
 let dt=Math.min(.25,(now-last)*.001);last=now;t+=dt
 if(auto){
 phase+=dt*.128
 goal[3]=phase+.126;goal[4]=.553+.038*sin(phase*.97)
 goal[5]=.615+.064*cos(phase*4.);goal[0]=.48*sin(phase*1.3)
 }
 if(glide){
  const g=glide
  // 错帧：新句子先上台，镜头原地等一会儿再起步，两个动作不同拍。
  if(now>=g.t0){
   // 纯贝塞尔：位置只由曲线决定，末帧正好落在 1，中途不做任何加速补偿，
   // 所以不会再出现「看着停了又窜一段」。
   const p=g.dur>0?Math.min(1,(now-g.t0)/g.dur):1
   const target=easeAt(p)
   // 低帧率兜底：单帧推进量给个上限，宁可多飘一两帧，也不一帧跳完。
   const e=Math.max(g.e||0,Math.min(target,(g.e||0)+.12))
   g.e=e
   current=g.from.map((v,i)=>v+(g.to[i]-v)*e)
  }
  if(g.e>=.999){glide=null;current=g.to.slice()}
 }else{
  current=current.map((n,i)=>T.MathUtils.lerp(n,goal[i],1-Math.exp(-easeK*dt)))
 }
 // 缓动追上目标后回到跟手系数，免得拖动时镜头发飘。
 if(!glide&&easeK<9.9&&current.every((n,i)=>Math.abs(n-goal[i])<.02))easeK=10
 let [x,y,z,a,b,q]=current,roll=0
 // 手持微晃：几个不成倍数的低频正弦叠在一起，只在画面上「呼吸」。
 // SHAKE 是总幅度：1 = 老版本（约 3cm / 0.3°），现在放到 2.5 倍，想再调只改这一个数。
 if(shakeOn){
  const s=t,SHAKE=2.5*shakeAmp
  x+=(Math.sin(s*.37)*.08+Math.sin(s*.63+1.7)*.038)*SHAKE
  y+=Math.sin(s*.29+2.4)*.055*SHAKE
  z+=Math.cos(s*.41+.8)*.07*SHAKE
  a+=(Math.sin(s*.53+1.1)*.0052+Math.sin(s*.97+.4)*.0023)*SHAKE
  b+=(Math.cos(s*.47+2.2)*.0042+Math.sin(s*.83+1.3)*.0019)*SHAKE
  // Roll 轴：绕视线方向轻转，幅度单独可调，和位移晃动一样是几个慢速正弦叠加。
  roll=(Math.sin(s*.43+1.5)*.0062+Math.sin(s*.79+.7)*.0027)*2.5*shakeRoll
 }
 lastRoll=roll
 // 律动：目标值来自宿主推过来的音频能量，这里只做一快一慢的双向平滑，避免跟着鼓点抖。
 {const k=v=>1-Math.exp(-dt/v)
 if(reactive){
  pulseSlow+=(pulseNow-pulseSlow)*k(.85)
  // 常亮部分不抬亮度：只取「超出慢包络的偏离」，这样灯是闪的而不是整体发白。
  const dev=Math.max(0,pulseNow-pulseSlow)
  pulseSm+=(dev-pulseSm)*k(.03)
  const hit=dev*3.4
  pulseBeat+=(Math.max(hit,pulseBeat*.82)-pulseBeat)*k(.02)
 }else{
  pulseSm+=(0-pulseSm)*k(.24);pulseSlow+=(0-pulseSlow)*k(.85);pulseBeat+=(0-pulseBeat)*k(.12)
 }}
 applyLight()
 // 街灯与灯笼的光晕：跟着鼓点涨缩，让「灯在闪」不只是窗格的事。
 {const sc=reactive?Math.min(1.9,pulseBeat*lightGain):0
  if(sc!==haloScale){haloScale=sc;const k=1+sc*.34;haloSprites.forEach(o=>o.scale.setScalar(o.userData.base*k))}}
 cam.zoom=q;cam.updateProjectionMatrix()
 cam.position.set(x+59*cos(b)*sin(a),y+59*sin(b),z+59*cos(b)*cos(a));cam.lookAt(x,y,z);if(roll)cam.rotateZ(roll)
 shader.uniforms.pixel.value=world/q/rt.width
 updateSigns()
 boards.forEach(b=>b&&b.tick&&b.tick(dt))
 posters.forEach(p=>p&&p.tick&&p.tick(dt))
 canopyTime.value=t
 wind.value=t
 vines.animate(t,dt,heavy)
 canal.draw(t)
 petals.count=heavy?1550:435
 for(let i=0;i<petals.count;i++){
 const [x,z,h,v,l]=flakes[i],a=t*v+i
 dummy.position.set(x+sin(a)*.737+cos(t*.45+z),11.9-((t*v+h)%12.46),z+sin(.63*a))
 dummy.scale.set(l,.261*l,.649*l);dummy.rotation.set(a*1.65,a,2*a);dummy.updateMatrix();petals.setMatrixAt(i,dummy.matrix)
 }
 petals.instanceMatrix.needsUpdate=true
 renderer.setRenderTarget(rt)
 renderer.render(scene,cam)
 renderer.setRenderTarget(null);renderer.render(quadScene,screenCam)
 frames++
 if(embedded)window.sakura.painted=true
 requestAnimationFrame(render)
}
if(embedded){
 const fail=()=>{window.sakura.failed=true}
 window.addEventListener('error',fail)
 canvas.addEventListener('webglcontextlost',fail)
 renderer.debug.onShaderError=fail
 window.sakura={
 painted:false,failed:false,stats(){return{frames,budget,notch,refresh:Math.round(refresh),cap:Math.round(1000/budget)}},
 beginDrag,moveDrag,zoom,reset:()=>{glide=null;easeK=10;frameBoard()},covers:posterCovers,
 // 律动：宿主每帧推一次音频能量（0~1.5），场景自己平滑后叠到灯光上。
 pulse(v){pulseNow=Math.max(0,Math.min(1.5,Number(v)||0))},
 // 调试：导出海报贴图画布，核对换封面后的实际像素。
 posterImage(i){const p=posters[i];return p?p.t.image.toDataURL('image/png'):''},
 boardImage(){const b=boards[lyrics];return b&&b.state&&b.state.canvas?b.state.canvas.toDataURL('image/png'):''},
 // 调试：换场动画的进度（1=没在动画），预览页用它确认动画真的在推进。
 fx(){
 const out={turn:1,posters:[]}
 const live=boards[lyrics]
 if(live&&live.state&&live.state.fx)out.turn=live.state.fx.p
 for(let i=0;i<3;i++){const p=posters[i];out.posters.push(p&&p.fx?p.fx.p:1)}
 return out
 },
 // 调试：当前相机姿态与缓动系数，用来核对「随机版位慢速切镜头」和手持微晃的幅度。
 camInfo(){
 const c=cam.position
 return {x:+c.x.toFixed(3),y:+c.y.toFixed(3),z:+c.z.toFixed(3),zoom:+cam.zoom.toFixed(4),easeK,board:lyrics,framing,shake:shakeOn,roll:+lastRoll.toFixed(5),shakeAmp,shakeRoll,cap:Math.round(1000/budget),glide:!!glide,glideE:glide?+(glide.e||0).toFixed(3):null,houseLines,
 light:{exp:lightExp,amb:lightAmb,glow:lightGlow,tint:lightTint,reactive,gain:lightGain,pulse:+pulseSm.toFixed(3),beat:+pulseBeat.toFixed(3),glow:+glowRooms[0].intensity.toFixed(3),sunI:+sun.intensity.toFixed(3),halo:+haloMat.opacity.toFixed(3),haloScale:+haloScale.toFixed(3),gain:+shader.uniforms.gain.value.toFixed(3),warm:+shader.uniforms.warm.value.toFixed(3)}}
 },
  // 桌面背景：只把牌子本身报成可交互热区，别整窗吃掉桌面图标。
  // 牌面四角建镇时就存了世界坐标，这里直接投影成屏幕包围盒，镜头怎么飘都对得上。
  hitRect(){
  const b=boards[lyrics]
  if(!b||!b.quad)return null
  let x0=1,y0=1,x1=0,y1=0
  for(const v of b.quad){
   const p=v.clone().project(cam)
   if(!isFinite(p.x)||!isFinite(p.y))return null
   const sx=(p.x+1)/2,sy=(1-p.y)/2
   x0=Math.min(x0,sx);x1=Math.max(x1,sx);y0=Math.min(y0,sy);y1=Math.max(y1,sy)
  }
  // 一点点外扩，边缘那几个像素也拖得动。
  const pad=.012
  const x=Math.max(0,Math.min(.98,x0-pad)),y=Math.max(0,Math.min(.98,y0-pad))
  const w=Math.min(1-x,Math.max(.02,x1-x0+pad*2)),h=Math.min(1-y,Math.max(.02,y1-y0+pad*2))
  if(!(w>0)||!(h>0))return null
  return {x:+x.toFixed(4),y:+y.toFixed(4),w:+w.toFixed(4),h:+h.toFixed(4)}
  },
  endDrag(){drag=null},
 present(text,font,board,hour,view){
 const first=framing<0
 if(mode!==hour)timeOfDay(hour)
 if(board!==3)pendingBoard=null
 const lineChanged=text!==lastText;lastText=text
 // 随机版位（board===3）：一个房子待 2~4 句再挪窝，镜头用缓动飘过去。
 // 同一句内不换，避免一句歌词两行来回跳；本句就是这套房子的最后一句时，
 // 不等下一句上台，先把镜头提前送到下一块牌子（pendingBoard），下一句直接落在新牌子上。
 let next=board,prerolled=false
 if(board===3){
 if(first||lineChanged){
  if(pendingBoard!==null){
   next=pendingBoard;pendingBoard=null;prerolled=true
   houseLines=2+Math.floor(Math.random()*3)
  }else if(first||houseLines<=0){
   const pool=[0,1,2].filter(i=>i!==lyrics)
   next=pool[Math.floor(Math.random()*pool.length)]
   houseLines=2+Math.floor(Math.random()*3)
  }else{next=lyrics;houseLines--}
 }else next=lyrics
 if(!first&&lineChanged&&!prerolled&&next===lyrics&&houseLines<=1){
  const pool=[0,1,2].filter(i=>i!==lyrics)
  pendingBoard=pool[Math.floor(Math.random()*pool.length)]
  // goal 同步指过去：缓动走完以后镜头停在新牌子上，不会被旧目标拉回来。
  goal=boardGoal(pendingBoard)
  glideTo(goal,easeDur*.95,.85)
 }
 }
 if(next!==lyrics||framing!==view){
 if(next!==lyrics)boards[lyrics].draw(boards[lyrics].text)
 lyrics=next;framing=view
 frameBoard()
 if(prerolled){if(!glide)glideTo(goal,easeDur*.68,0)}
 else if(board===3&&!first)glideTo(goal,easeDur,.1)
 else glideTo(goal,easeDur*.78,0)
 }
 boards[lyrics].turn(text,font)
 canal.refresh()
 if(first){current=goal.slice();requestAnimationFrame(render)}
 },
 // 宿主设置：帧率上限（0=跟随屏幕刷新率）与手持微晃开关。
 settings(o){
 if(o&&typeof o.shake==='boolean')shakeOn=o.shake
 if(o&&typeof o.shakeAmp==='number'&&isFinite(o.shakeAmp))shakeAmp=Math.max(0,Math.min(8,o.shakeAmp))
 if(o&&typeof o.shakeRoll==='number'&&isFinite(o.shakeRoll))shakeRoll=Math.max(0,Math.min(8,o.shakeRoll))
 if(o&&typeof o.fps==='number'){fpsLocked=o.fps>0;fpsCap=o.fps>0?o.fps:refresh;pace()}
 if(o&&Array.isArray(o.ease)&&o.ease.length===4&&o.ease.every(n=>typeof n==='number'))easeCurve=o.ease.slice()
 if(o&&typeof o.dur==='number'&&o.dur>.2)easeDur=Math.min(4,o.dur)
 // 光影：倍率式调节，基础值来自当前时段，所以「薄暮 + 亮度 1.4」换到入夜仍然成立。
 if(o&&typeof o.exp==='number'&&isFinite(o.exp))lightExp=Math.max(.3,Math.min(2.5,o.exp))
 if(o&&typeof o.amb==='number'&&isFinite(o.amb))lightAmb=Math.max(0,Math.min(3,o.amb))
 if(o&&typeof o.glow==='number'&&isFinite(o.glow))lightGlow=Math.max(0,Math.min(3,o.glow))
 if(o&&typeof o.tint==='number'&&isFinite(o.tint))lightTint=Math.max(-1,Math.min(1,o.tint))
 if(o&&typeof o.reactive==='boolean')reactive=o.reactive
 if(o&&typeof o.gain==='number'&&isFinite(o.gain))lightGain=Math.max(0,Math.min(3,o.gain))
 applyLight()
 return {shake:shakeOn,shakeAmp,shakeRoll,cap:Math.round(1000/budget),ease:easeCurve.slice(),dur:easeDur,exp:lightExp,amb:lightAmb,glow:lightGlow,tint:lightTint,reactive,gain:lightGain,pulse:+pulseSm.toFixed(3)}
 },
 dispose(){renderer.dispose();renderer.forceContextLoss()}
 }
}else requestAnimationFrame(render)




