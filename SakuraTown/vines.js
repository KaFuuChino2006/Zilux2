'use strict'

// Build the vines in their own batches so the leaf tips can flutter while the
// stems stay attached to the same point on each balcony.
function makeVines(){
 const time={value:0},gust={value:1}
 const batches=new Map()
 let state=97815
 function rand(a=0,b=1){
  state=state*16807%2147483647
  return a+(b-a)*state/2147483647
 }
 const choose=values=>values[Math.floor(rand(0,values.length))]
 const greens=[0x336d50,0x468752,0x599444,0x76aa48,0x96bd50]
 const young=[0x97c953,0xacce51,0xd2db65]
 function pigment(petal){
  return texture(192,256,(k,w,h)=>{
   const tone=k.createLinearGradient(0,0,0,h)
   tone.addColorStop(0,petal?'#ffefee':'#b3c39a')
   tone.addColorStop(.48,petal?'#ffffff':'#f5ffea')
   tone.addColorStop(1,petal?'#fff6cd':'#edffaf')
   k.fillStyle=tone;k.fillRect(0,0,w,h)
   k.fillStyle=petal?'#ae174635':'#19483825';k.fillRect(w/2,0,w/2,h)
   k.lineCap='round'
   for(const side of [-1,1]){
    k.strokeStyle=petal?'#fff5c863':'#ffffc1dc'
    for(let j=0;j<6;j++){
     const y=23+35*j
     k.lineWidth=3.8-j*.29
     k.beginPath();k.moveTo(96,y)
     k.bezierCurveTo(96+side*21,y+18,96+side*65,y+18,96+side*93,y+40)
     k.stroke()
     k.lineWidth=1.2
     k.beginPath();k.moveTo(96+side*35,y+16)
     k.quadraticCurveTo(96+side*41,y+31,96+side*78,y+43);k.stroke()
    }
    k.lineWidth=5;k.strokeStyle='#f6ffe155';k.beginPath()
    k.moveTo(96+side*95,0);k.lineTo(96+side*95,h);k.stroke()
   }
   k.fillStyle=petal?'#fff5d147':'#ffffacce'
   k.beginPath();k.moveTo(90,0);k.lineTo(102,0);k.lineTo(96,256);k.fill()
  })
 }
 function blade(petal){
  const g=new T.BufferGeometry(),pos=[],uv=[],index=[]
  const breadth=petal?[.08,.23,.46,.67,.87,1,.94,.64,.16]:[.12,.81,1,.95,.82,.677,.485,.25,.015]
  for(let j=0;j<=8;j++){
   const f=j/8
   for(let i=0;i<5;i++){
    const a=i*.5-1,k=pos.length/3
    const curl=(petal?.18:.31)*f*f-.12*f
    const fold=abs(a)*breadth[j]
    pos.push(a*breadth[j]*.41,-f+(!petal&&j===1?.116*abs(a):0),curl+(petal?.11:-.112)*fold)
    uv.push(i/4,1-f)
    if(i&&j)index.push(k-6,k-1,k,k-6,k,k-5)
   }
  }
  g.setAttribute('position',new T.Float32BufferAttribute(pos,3))
  g.setAttribute('uv',new T.Float32BufferAttribute(uv,2))
  g.setIndex(index);g.computeVertexNormals()
  return g
 }
 const leaf=blade(false),petal=blade(true),stem=new T.CylinderGeometry(1,1,1,5)
 function paint(map){
  const m=new T.MeshLambertMaterial({map,side:T.DoubleSide})
  m.onBeforeCompile=shader=>{
   shader.uniforms.vineTime=time;shader.uniforms.vineGust=gust
   shader.vertexShader='uniform float vineTime, vineGust; attribute vec4 anchor;\n'+shader.vertexShader.replace('#include <project_vertex>',`
    vec4 vinePosition=instanceMatrix*vec4(transformed,1.);
    float drop=max(0.,anchor.y-vinePosition.y);
    float phase=vineTime*1.67+anchor.x*.76+anchor.z*.47;
    float wave=sin(phase-drop*.65)+.48*sin(phase*1.74+anchor.y*.83-drop);
    float bend=min(1.55,drop)*(.087+.023*sin(vineTime*.72+anchor.x));
    vec3 drift=vec3(wave,.052*wave*wave,.46*cos(phase*.92-drop*.68))*bend;
    float tip=max(0.,-position.y)*anchor.w;
    float flicker=sin(phase*2.32+instanceMatrix[3].x*4.7+instanceMatrix[3].y*6.);
    drift+=vec3(.042*flicker,.024*sin(phase+flicker),.06*flicker)*tip*tip;
    vinePosition.xyz+=drift*vineGust;
    vec4 mvPosition=modelViewMatrix*vinePosition;
    gl_Position=projectionMatrix*mvPosition;`)
  }
  return m
 }
 const green=paint(pigment(false)),pinkPetal=paint(pigment(true)),plain=paint(null)
 let root
 function emit(g,c,x,y,z,w,h,d,rotation){
  const key=g.id+'-'+section
  if(!batches.has(key))batches.set(key,{g,group:section,items:[],anchors:[]})
  const batch=batches.get(key)
  dummy.position.set(x,y,z);dummy.scale.set(w,h,d)
  if(rotation.isQuaternion)dummy.quaternion.copy(rotation)
  else dummy.rotation.set(...rotation,'YXZ')
  dummy.updateMatrix()
  batch.items.push([dummy.matrix.clone().premultiply(local),c])
  batch.anchors.push(root.x,root.y,root.z,g===leaf?h*3.7:g===petal?.18:0)
 }
 function twig(a,b,r){
  const delta=b.clone().sub(a),mid=a.clone().lerp(b,.5)
  emit(stem,0x586934,mid.x,mid.y,mid.z,r,delta.length()+.004,r,new T.Quaternion().setFromUnitVectors(up,delta.normalize()))
 }
 function bloom(p,r,c){
  const phase=rand(0,pi)
  for(let j=0;j<5;j++)emit(petal,c,p.x,p.y,p.z,r*.819,r,r,[-.16,0,phase+j*2*pi/5])
  emit(rock,0xffd26a,p.x,p.y,p.z+.012,r*.32,r*.32,r*.21,[0,0,0])
 }
 function ivy(x,y,z,h,fl=0){
  root=new V(x,y,z).applyMatrix4(local)
  let prev=new V(x,y,z)
  const phase=rand(0,2*pi),n=Math.max(3,Math.ceil(h/.105))
  const sway=rand(.035,.108),slant=rand(-.124,.124)
  for(let j=1;j<=n;j++){
   const f=j/n
   const p=new V(x+slant*f+sway*(sin(phase+j*.492)-sin(phase)),y-f*h,z+.049*sin(j*.539)+.048)
   twig(prev,p,.012-.006*f)
   const side=j%2?1:-1
   const scale=rand(.196,.278)*(1-.52*f)
   const angle=side*rand(.53,1.28)
   const base=p.clone().add(new V(.04*side,-.014,.024))
   twig(p,base,.0065)
   emit(leaf,choose(f>.83?young:greens),base.x,base.y,base.z,scale,scale,scale,[rand(-.61,.045),rand(-.83,.83),angle])
   if(rand()<.5)emit(leaf,choose(greens),p.x,p.y,p.z,scale*.82,scale*.81,scale,[-.36,rand(-.8,.8),-angle*.94])
   if(fl&&rand()<.294){
    const bud=p.clone().add(new V(-side*.059,-.026,.115))
    twig(p,bud,.005)
    bloom(bud,rand(.048,.081),fl)
    if(rand()<.38)bloom(bud.clone().add(new V(.039,-.085,-.012)),.044,0xffc6cf)
   }
   prev=p
  }
 }
 function trail(x,y,z,length,h){
  let p=new V(x,y,z)
  for(let j=0;j<length;j+=rand(.126,.227)){
   const q=new V(x+j,y+.045+.031*sin(8*j),z+.043)
   root=q.clone().applyMatrix4(local)
   twig(p,q,.018)
   for(let k=0;k<6;k++){
    const a=2.4*k+rand(-.28,.28),s=rand(.146,.283)
    emit(leaf,choose(k%4?greens:young),q.x,q.y,q.z,s,s,s,[rand(-1.31,-.34),rand(-.95,.95),a])
   }
   if(rand()<.33)bloom(q.clone().add(new V(.055,.065,.177)),rand(.063,.103),choose([0xffaac5,0xfff6e6,0xed739d]))
   if(rand()<.64)ivy(q.x,q.y,q.z+.059,rand(.264,h),choose([0,0,0,0xff80ad,0xef6089]))
   p=q
  }
 }
 function pot(x,y,z,r){
  root=new V(x,y,z).applyMatrix4(local)
  const type=choose([0,1,2,3]),offset=rand(0,2*pi)
  const hue=choose([0xff91b0,0xfff2bb,0xffab28,0xdd5080,0xd9aeff])
  const palettes=[greens,[0x377761,0x378951,0x79a644,0xaacf6c],
   [0x387c70,0x579a76,0x7fba8f,0xb1d488],[0x2e693b,0x34844e,0x609c46,0x8fc349]]
  for(let j=0;j<7;j++){
   const a=j*2.4,d=rand(.53,.82)*r,b=rand(.065,.131)*r
   emit(rock,choose([0xb49a78,0x715542,0x8e7856]),x+d*cos(a),y,z+d*sin(a),b,b*.66,b,[.37,a,.5])
  }
  // Wide foliage, upright blades, succulent rosettes and flowering stems.
  const count=[13,21,24,12][type]
  for(let j=0;j<count;j++){
   const f=j/count,a=offset+2.4*j+rand(-.18,.18)
   const length=r*([1.14,1.74,1.32,1.06][type]-f*.54)*rand(.87,1.12)
   const width=length*[.81,.214,.558,.695][type]
   const foot=1-f,rad=r*foot*(type===2?.13:.38)
   const base=new V(x+rad*cos(a),y,z+rad*sin(a))
   const h=r*(type===3?rand(.36,1.04):type===0?.28+f*.67:.09+f*.199)
   const tip=base.clone().add(new V(h*.41*cos(a),h,h*.41*sin(a)))
   twig(base,tip,r*.037)
   const angle=[-1.22,-1.98,-1.47,-1.21][type]-f*1.26
   const palette=palettes[type]
   const color=palette[Math.min(palette.length-1,Math.floor((f*.72+rand(0,.32))*palette.length))]
   emit(leaf,color,tip.x,tip.y,tip.z,width,length,length,[angle,pi/2-a,rand(-.22,.22)])
   if((type===3&&j%2===0)||(type===0&&j%4===0)){
    const head=tip.clone().add(new V(0,r*rand(.62,1.09),r*.135))
    twig(tip,head,.032*r)
    bloom(head,r*rand(.302,.45),hue)
   }
  }
 }
 function finish(){
  for(const {g,group,items,anchors} of batches.values()){
   const geo=g.clone()
   geo.setAttribute('anchor',new T.InstancedBufferAttribute(new Float32Array(anchors),4))
   const mesh=new T.InstancedMesh(geo,g===leaf?green:g===petal?pinkPetal:plain,items.length)
   items.forEach(([mat,c],i)=>{mesh.setMatrixAt(i,mat);mesh.setColorAt(i,new T.Color(c))})
   mesh.userData.section=group
   mesh.receiveShadow=true
   sections.push(mesh);scene.add(mesh)
  }
  batches.clear()
 }
 function animate(t,dt,heavy){
  time.value=t
  gust.value=T.MathUtils.lerp(gust.value,heavy?1.7:1,1-Math.exp(-dt*2.2))
 }
 return {ivy,trail,pot,finish,animate}
}
