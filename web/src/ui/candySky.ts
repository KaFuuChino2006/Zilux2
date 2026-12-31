import * as T from 'three';
import type { backdropFrame } from './candyBackdrop';

export function candySky(scene: T.Scene, plane: T.PlaneGeometry) {
  const uniforms = {
    paper: { value: new T.Color() },
    sun: { value: new T.Color() },
    ice: { value: new T.Color() },
    drift: { value: new T.Vector2() },
    lens: { value: new T.Vector4() },
    time: { value: 0 },
    aspect: { value: 1 },
    light: { value: 0 },
  };
  const mat = new T.ShaderMaterial({
    depthWrite: false,
    depthTest: false,
    uniforms,
    vertexShader: `varying vec2 v;
 void main(){ v=uv; gl_Position=vec4(position.xy*2.,.999,1.); }`,
    fragmentShader: `uniform vec3 paper,sun,ice;
 uniform vec2 drift;
 uniform vec4 lens;
 uniform float time,aspect,light;
 varying vec2 v;
 void main(){
 vec2 p=(v-.5)*vec2(aspect,1.);
 p=mat2(lens.x,-lens.y,lens.y,lens.x)*p-lens.zw;
 p.x/=aspect;
 vec3 base=mix(paper,sun,smoothstep(.0,1.25,length(p-vec2(.4,.28))));
 base=mix(base,ice,.72*exp(-4.*dot(p+vec2(-.31,.23),p+vec2(-.31,.23))));
 float glow=.37*exp(-3.*dot(p,p));
 p.x*=aspect;
 for(int i=0;i<2;i++){
  float scale=3.5+4.*float(i);
  vec2 q=(p+drift*.19)*scale+vec2(.11,-.15)*time;
  vec2 id=floor(q);
  vec2 h=fract(sin(vec2(dot(id,vec2(17.89,93.71)),dot(id,vec2(77.78,16.84))))*3198.146);
  vec2 d=fract(q)-.28-.44*h;
  float r=length(d);
  glow+=(1.-smoothstep(.016,.06+.122*h.y,r))*(.12+.24*h.x);
  glow+=.34*exp(-1800.*r*r);
 }
 gl_FragColor=vec4(mix(base,vec3(1.),clamp(glow+.13*light,0.,1.)),1.);
 #include <colorspace_fragment>
 }`,
  });
  const sky = new T.Mesh(plane, mat);
  sky.frustumCulled = false;
  sky.renderOrder = -2000;
  scene.add(sky);
  const temp = new T.Color();
  return {
    setVisible(visible: boolean) {
      sky.visible = visible;
    },
    update(
      from: string[],
      to: string[],
      t: number,
      sec: number,
      aspect: number,
      x: number,
      y: number,
      light: number,
      frame: ReturnType<typeof backdropFrame>,
    ) {
      uniforms.paper.value.set(from[0]).lerp(temp.set(to[0]), t);
      uniforms.sun.value.set(from[1]).lerp(temp.set(to[1]), t);
      uniforms.ice.value.set(from[3]).lerp(temp.set(to[3]), t);
      uniforms.time.value = sec;
      uniforms.light.value = light;
      uniforms.aspect.value = aspect;
      uniforms.drift.value.set(x, y);
      uniforms.lens.value.set(
        Math.cos(frame.angle) / frame.zoom,
        Math.sin(frame.angle) / frame.zoom,
        frame.driftX,
        frame.driftY,
      );
    },
    dispose() {
      mat.dispose();
    },
  };
}
