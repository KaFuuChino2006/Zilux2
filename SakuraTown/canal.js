'use strict'
// Render the riverbed separately, then refract its image below the reflected street.
function createCanal(){
 const level=-.589,bed=new T.Scene(),floor=-1.73
 const underwater=new T.WebGLRenderTarget(1,1),reflection=new T.WebGLRenderTarget(1,1)
 const mirror=cam.clone(),clip=[new T.Plane(new V(0,1,0),-level)]
 const ambient=new T.HemisphereLight(0xe2ffff,0x68958a,1.9),key=new T.DirectionalLight(0xfff4c4,2.07)
 key.position.set(4,7,2);bed.add(key,ambient)
 const bottom=new T.Mesh(new T.PlaneGeometry(48,24),new T.ShaderMaterial({
 uniforms:{time:{value:0},hour:{value:0}},
 vertexShader:`varying vec2 w;varying float depth;void main(){w=position.xy;vec4 p=modelViewMatrix*vec4(position,1.);depth=-p.z;gl_Position=projectionMatrix*p;}`,
 fragmentShader:`varying vec2 w;varying float depth;uniform float time,hour;
 float hash(vec2 a){return fract(sin(dot(a,vec2(126.7,83.1)))*7348.171);}
 void main(){
 vec2 p=w*4.;
 float a=sin(p.y*.96+time*.65)+sin(p.x*1.16-time*.74);
 vec2 q=p+vec2(sin(p.y*.6+time*.53),cos(p.x*.81-time*.59))*.62;
 float caustic=abs(sin(q.x)+sin(q.y)+.35*cos(q.x+q.y+time*.5));
 vec3 c=mix(vec3(.082,.19,.154),vec3(.354,.43,.282),smoothstep(.6,3.4,abs(w.y)+a*.39));
 c+=.066*hash(floor(w*80.))+.028*a+.18*exp(-caustic*8.);
 gl_FragColor=vec4(mix(c*(1.-hour*.42),vec3(.048,.31,.287),smoothstep(59.3,62.3,depth)),1.);}`}))
 bottom.position.set(0,floor,2.65);bottom.rotation.x=-pi/2;bed.add(bottom)
 const stones=new T.InstancedMesh(ico,new T.MeshLambertMaterial(),2550)
 for(let j=0;j<stones.count;j++){
 const r=R(.039,.216),x=R(-16,16),z=2.65+pick([-1,1])*R()**.63*3.75
 dummy.position.set(x,floor+.009,z);dummy.scale.set(r,r*.58,r*R(.6,1.7));dummy.rotation.set(R(.42),R(6),R(.42));dummy.updateMatrix()
 stones.setMatrixAt(j,dummy.matrix);stones.setColorAt(j,new T.Color(pick([0x737c63,0xc2ab89,0x90af84,0x536862,0xac987d,0x62695d])))
 }
 bed.add(stones)
 // Tapered ribbon eelgrass
 const weedVertices=[],weedIndices=[],tones=[]
 for(let n=0;n<216;n++){
 const x=R(-15,15),z=2.65+pick([-1,1])*R(1.72,2.84)
 for(let j=0;j<6;j++){
 const h=R(.27,1.33),w=R(.017,.061),a=R(6.28)
 for(let k=0;k<=9;k++){
 const u=k/9,i=weedVertices.length/3
 for(let s of [-1,1]){
 weedVertices.push(x+cos(a)*u*.36+sin(u*6+a)*.079+s*w*(1.-u*u),floor+h*u,z+sin(a)*u*.33)
 tones.push(.04+u*.13,.155+u*.32,.084+u*.03)
 }
 if(k)weedIndices.push(i-2,i-1,i,i,i-1,i+1)
 }
 }
 }
 const plants=new T.BufferGeometry()
 plants.setAttribute('position',new T.Float32BufferAttribute(weedVertices,3))
 plants.setAttribute('color',new T.Float32BufferAttribute(tones,3))
 plants.setIndex(weedIndices);plants.computeVertexNormals()
 const leaf=new T.MeshLambertMaterial({side:T.DoubleSide,vertexColors:true})
 leaf.onBeforeCompile=shader=>{
 shader.uniforms.clock=bottom.material.uniforms.time
 shader.vertexShader='uniform float clock;\n'+shader.vertexShader.replace('#include <begin_vertex>','vec3 transformed=position;transformed.x+=.117*(position.y+1.73)*sin(clock*1.85+position.x+position.y*3.);')
 }
 bed.add(new T.Mesh(plants,leaf))
 const surface=new T.Mesh(new T.PlaneGeometry(30,5.31,152,32),new T.ShaderMaterial({
 uniforms:{time:{value:0},hour:{value:0},wet:{value:underwater.texture},town:{value:reflection.texture},eye:{value:new V()}},
 vertexShader:`uniform float time;varying vec2 world,uvScreen;
 void main(){
 world=vec2(position.x,2.65-position.y);
 vec3 p=position;
 p.z=.009*sin(world.y*5.+world.x*2.-time)+.006*sin(world.x*3.2-time*1.9);
 vec4 clip=projectionMatrix*modelViewMatrix*vec4(p,1.);
 uvScreen=clip.xy*.5+.5;gl_Position=clip;
 }`,
 fragmentShader:`uniform float time,hour;uniform sampler2D wet,town;
 uniform vec3 eye;varying vec2 world,uvScreen;
 float hash(vec2 a){a=fract(a*vec2(.1031,.11369));a+=dot(a,a.yx+19.19);return fract((a.x+a.y)*a.x);}
 float noise(vec2 p){
 vec2 f=fract(p),i=floor(p);f=f*f*(3.-2.*f);
 return mix(mix(hash(i),hash(i+vec2(1.,0.)),f.x),mix(hash(i+vec2(0.,1.)),hash(i+1.),f.x),f.y);
 }
 float waves(vec2 p){
 vec2 u=p-vec2(time*.35,.0);
 return noise(u*vec2(2.1,5.1))+.42*noise((u+time*.17)*vec2(5.,14.))+.15*noise(p*vec2(16.,39.)-time);
 }
 void main(){
 vec2 p=world;
 float w=waves(p);
 vec2 slope=vec2(waves(p+vec2(.028,0.)),waves(p+vec2(0.,.028)))-w;
 vec3 N=normalize(vec3(slope.x*.45,1.,slope.y*.42));
 float f=.094+.59*pow(1.-clamp(dot(eye,N),.0,1.),3.);
 vec2 offset=slope*.048;
 vec3 ref=texture2D(town,vec2(uvScreen.x,1.-uvScreen.y)+offset*1.34).rgb;
 vec3 sub=texture2D(wet,uvScreen+offset*.21).rgb;
 float edge=abs(p.y-2.65);
 vec3 tint=mix(vec3(.016,.226,.245),vec3(.114,.434,.32),smoothstep(1.,2.66,edge))*(1.-hour*.401);
 vec3 c=mix(sub*vec3(.86,.985,.95),tint,.245);
 float shade=smoothstep(1.,2.,abs(p.x+.86-.3*p.y*.21));
 c=mix(c*(.54+.46*shade),ref,f);
 float spec=pow(max(0.,dot(N,normalize(vec3(.103,1.,.108)))),195.);
 c+=vec3(1.,.955,.756)*(.49*spec)*shade*(1.-.36*hour);
 c+=smoothstep(2.43,2.59,edge+.138*w)*.096;
 gl_FragColor=vec4(c,1.);
 }`
 }))
 surface.rotation.x=-pi/2;surface.position.set(0,level,2.65);scene.add(surface)
 const lastMatrix=new T.Matrix4()
 let invalid=true
 let lastPaint=-9
 return {

 resize(w,h){
 underwater.setSize(w,h);reflection.setSize(Math.ceil(w*.5),Math.ceil(h*.5));invalid=true
 },
 refresh(){invalid=true},
 light(i){
 surface.material.uniforms.hour.value=bottom.material.uniforms.hour.value=i
 ambient.intensity=[1.86,1.35,.62][i];key.intensity=[2.44,1.73,.81][i]
 invalid=true
 },
 draw(t){
 bottom.material.uniforms.time.value=surface.material.uniforms.time.value=t

 cam.updateMatrixWorld()
 const m=new M().multiplyMatrices(cam.projectionMatrix,cam.matrixWorldInverse)
 if(!new T.Frustum().setFromProjectionMatrix(m).intersectsObject(surface))return
 const eye=surface.material.uniforms.eye.value
 cam.getWorldDirection(eye).negate()
 // 镜头不动时倒影原来是冻住的：花瓣和招牌换句都映不出来。改成镜头一动立刻重画，
 // 其余时间按 30fps 刷新；倒影本身降到 0.5 分辨率，重渲染的开销只有原来的四分之一。
 const moved=invalid||m.elements.some((v,i)=>Math.abs(v-lastMatrix.elements[i])>.00022)
 if(moved||t-lastPaint>1/30){
 lastPaint=t
 lastMatrix.copy(m);invalid=false
 mirror.copy(cam);mirror.position.y=2*level-cam.position.y
 mirror.lookAt(mirror.position.x-eye.x,mirror.position.y+eye.y,mirror.position.z-eye.z)
 surface.visible=false
 const shadows=renderer.shadowMap.needsUpdate
 renderer.shadowMap.needsUpdate=false
 renderer.clippingPlanes=clip
 renderer.setClearColor([0x9cdaeb,0xe3a281,0x374961][mode])
 renderer.setRenderTarget(reflection);renderer.render(scene,mirror)
 renderer.clippingPlanes=[];surface.visible=true
 renderer.shadowMap.needsUpdate=shadows
 }
 const ratio=eye.y/Math.sqrt(.433+.567*eye.y*eye.y)
 bed.scale.y=ratio;bed.position.y=level*(1-ratio)
 renderer.setClearColor(0x377976);renderer.setRenderTarget(underwater);renderer.render(bed,cam)
 bed.scale.y=1;bed.position.y=0
 }
 }
}
