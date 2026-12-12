'use strict'
function plantBanks(){
 const blades=new T.BufferGeometry(),points=[],indices=[],colors=[],flex=[]
 function tuft(x,y,z,r,count,reed=false){
 for(let j=0;j<count;j++){
 let a=R(2*pi),u=cos(a),v=sin(a),dist=r*R(.07,.81)
 let h=R(.51,1.4)*r,w=R(.036,.108)*r,bend=R(.244,1.1)*r
 const bx=x+dist*u,bz=z+dist*v
 const low=new T.Color(pick([0x214738,0x457332,0x2c5f3f])),high=new T.Color(pick([0xaccc51,0x81ba46,0xd6d565,0x85ad38,0x679c4d]))
 for(let k=0;k<5;k++){
 const f=k/4,index=points.length/3,width=w*(1.001-f*f)
 for(let s of [-1,1]){
 points.push(bx+bend*u*f*f+s*v*width,y+h*(1.48*f-.48*f*f),bz+bend*v*f*f-s*u*width)
 colors.push(...low.clone().lerp(high,f).toArray())
 flex.push(h*f*f)
 }
 if(k)indices.push(index-2,index-1,index,index,index-1,index+1)
 }
 }
 if(reed)for(let j=0;j<3;j++){
 const X=x+R(-.13,.13),Z=z+R(-.13,.13),h=y+R(1.32,2.16)*r
 rod(0x658538,[x,y,z],[X,h,Z],.012)
 tube(0x87442b,X,h,Z,.035,.176)
 }
 }
 for(let s of [-1,1]){
 for(let i=0;i<90;i++){
 const x=R(-14.76,14.76)
 if(abs(x-bridge)<1.676||abs(x)>12.25&&s>0)continue
 const z=2.65+s*R(1.99,2.4)
 shape(ico,pick([0x757c62,0x68715e,0x9f9975]),x,-.654,z,.307,.145,.229,R(.41),R(6))
 tuft(x,-.574,z,R(.164,.468),16,R()<.26)
 }
 }
 for(let i=0;i<485;i++){
 const x=R(-14.75,14.75),z=pick([R(-.83,-.361),R(5.67,5.97),R(7.951,10.31),R(-10.32,-9.79),R(10.446,10.707)])
 if(abs(x-bridge)>1.79)tuft(x,.028,z,R(.073,.307),12)
 }
 blades.setAttribute('position',new T.Float32BufferAttribute(points,3))
 blades.setAttribute('color',new T.Float32BufferAttribute(colors,3))
 blades.setAttribute('flex',new T.Float32BufferAttribute(flex,1))
 blades.setIndex(indices);blades.computeVertexNormals()
 const wind={value:0}
 const grass=new T.MeshLambertMaterial({vertexColors:true,side:T.DoubleSide})
 grass.onBeforeCompile=shader=>{
 shader.uniforms.sway=wind
 shader.vertexShader='uniform float sway;attribute float flex;\n'+shader.vertexShader.replace('#include <begin_vertex>',`
 vec3 transformed=position;
 transformed.x+=flex*(.215*sin(sway*1.76+position.x*.79+position.z)+.084*sin(position.x*4.+sway*3.));`)
 }
 const lawn=new T.Mesh(blades,grass);lawn.receiveShadow=true;scene.add(lawn)
 const pad=new T.CylinderGeometry(1,1,.09,26,1,false,.21,5.99)
 for(let j=0;j<114;j++){
 let x=R(-14.89,14.89),z=pick([R(.57,1.308),R(3.979,4.711)])
 if(abs(x-bridge)<1.64)continue
 const r=R(.102,.267),h=R(-.561,-.537)
 place(x,h,z,R(6),()=>{
 shape(pad,pick([0x548647,0x4b9960,0x799e4b]),0,0,0,r,r,r)
 for(let n=1;n<=6;n++)rod(0x92b961,[0,.014,0],[sin(n)*r*.844,.014,cos(n)*r*.844],.0037)
 if(j%5===0){
 for(let n=0;n<16;n++){
 let a=2.4*n,d=n<9?.072:.035
 shape(sphere,n<9?0xff96b8:0xffdfde,sin(a)*d,.053+n*.003,cos(a)*d,.037,.085,.027,n<9?1.07:.466,a)
 }
 dot(0xfac854,0,.137,0,.041)
 }
 })
 }
 for(let i=0;i<213;i++){
 const x=R(-14.93,14.93),z=2.65+pick([-1,1])*R()**.44*2.52
 shape(rock,pick([0xffc1d3,0xffecf2,pink]),x,-.561,z,.048,.011,.028,0,R(6))
 }
 return wind
}
