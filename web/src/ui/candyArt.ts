import * as T from 'three';
import { bounce } from './candyMotion';
import { clamp, ease } from './candyScore';

export const ink = '#292063',
  cream = '#fffdf3';
export function surface(w: number, h = w) {
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(w);
  canvas.height = Math.ceil(h);
  return canvas.getContext('2d')!;
}

// Each field is one flat plane. Masks are in design pixels so the line
// weight, pattern pitch and corner radius survive stretching and trim paths.
type Shape = 'bar' | 'circle' | 'arc' | 'wave' | 'tick' | 'diamond' | 'flower' | 'ticket' | 'shard';
type Print = 'solid' | 'dots' | 'stripes' | 'grid' | 'check' | 'dash' | 'rays' | 'warp' | 'steps';
export interface Field {
  shape: Shape;
  color: string;
  x: number;
  y: number;
  w: number;
  h: number;
  z: number;
  angle: number;
  delay: number;
  print?: Print;
  pitch?: number;
  radius?: number;
  sweep?: number;
  spin?: number;
  speed?: number;
  opacity?: number;
}
const vertexShader = `
  varying vec2 v;
  void main() {
    v=uv;
    gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);
  }`;
const fragmentShader = `
  varying vec2 v;
  uniform vec2 size,ends;
  uniform vec3 tint;
  uniform float edge, alpha, pitch, shift, sweep;
  uniform int shape, pattern;
  float cover(float sd){
    float a=max(fwidth(sd)*.65,.32);
    return 1.-smoothstep(-a,a,sd);
  }
  void main(){
    vec2 p=(v-.5)*size;
    float d;
    float radius=min(size.x,size.y)*.5-1.;
    if (shape==1 || shape==2){
      d=length(p)-radius;
      if(shape==2){
        float a=atan(p.y,p.x);
        float center=(ends.x+ends.y)*sweep*.5;
        float delta=abs(mod(a-center+3.141593,6.283186)-3.141593);
        d=max(max(d,-d-edge),(delta-(ends.y-ends.x)*sweep*.5)*radius);
      }
    } else if(shape==3){
      float mid=sin(p.x*6.283185/pitch+shift*.08)*(size.y*.48-edge);
      d=abs(p.y-mid)-edge*.5;
    } else if(shape==4){
      vec2 q=abs(p);
      d=min(max(q.x-edge,q.y-radius),max(q.y-edge,q.x-radius));
    } else if(shape==5){
      vec2 q=sqrt(abs(p)/radius);
      d=(q.x+q.y-1.)*radius;
    } else if(shape==6){
      float theta=atan(p.y,p.x);
      d=length(p)-radius*(.85+.145*cos(theta*edge));
    } else if(shape==7){
      vec2 q=abs(p)-size*.5+edge;
      d=abs(length(max(q,0.))+min(max(q.x,q.y),0.)-edge+11.)-9.;
    } else if(shape==8) {
      vec2 q=abs(p)/(size*.5);
      d=(q.x+q.y-1.)*radius;
    } else {
      float r=min(edge,radius);
      vec2 q=abs(p)-size*.5+r+1.;
      d=length(max(q,0.))+min(max(q.x,q.y),0.)-r;
    }
    float mask=cover(d);
    if(shape==0 || shape==3)mask*=cover(max(ends.x-v.x,v.x-ends.y)*size.x);
    // Oversized strips and pattern fields can turn their far ends toward
    // the lens. Feather only those ends, keeping the inner design crisp.
    if(shape==0 && size.x>1750.){
      mask*=smoothstep(0.,.15,min(v.x-ends.x,ends.y-v.x));
      if(size.y>900.)mask*=smoothstep(0.,.14,min(v.y,1.-v.y));
    }
    vec2 cell=(p+vec2(shift,0.))/pitch;
    vec2 f=abs(fract(cell)-.5);
    if(pattern==1)mask*=cover((length(f)-.145)*pitch);
    else if(pattern==2)mask*=cover((abs(fract(cell.x+cell.y)-.5)-.21)*pitch);
    else if(pattern==3)mask*=cover(min(f.x,f.y)*pitch-1.25);
    else if(pattern==4){
      vec2 f2=fract(cell);
      float edge2=min(min(f2.x,1.-f2.x),min(f2.y,1.-f2.y))*pitch;
      mask*=cover(sign(sin(cell.x*3.14159)*sin(cell.y*3.14159))*edge2);
    }
    else if(pattern==5)mask*=cover((f.x-.28)*pitch);
    else if(pattern==6)mask*=cover(cos(atan(p.y,p.x)*pitch+shift*.02)+.14);
    else if(pattern==7){
      vec2 uv=cell+.31*sin(cell.yx*1.42);
      mask*=cover(sin(uv.x*3.14159)*sin(uv.y*3.14159));
    } else if(pattern==8) {
      mask*=cover((abs(fract(cell.y+abs(fract(cell.x)-.5)*.86)-.5)-.097)*pitch);
    }
    float glaze=.06+.20*smoothstep(.0,1.2,v.y+.25*(1.-v.x))+.18*exp(-abs(d+5.)*.17);
    gl_FragColor=vec4(mix(tint,vec3(1.),glaze),mask*alpha);
    #include <colorspace_fragment>
  }`;

export function layer(group: T.Group, geometry: T.PlaneGeometry, f: Field) {
  const uniforms = {
    shape: { value: ['bar', 'circle', 'arc', 'wave', 'tick', 'diamond', 'flower', 'ticket', 'shard'].indexOf(f.shape) },
    pattern: {
      value: ['solid', 'dots', 'stripes', 'grid', 'check', 'dash', 'rays', 'warp', 'steps'].indexOf(f.print ?? 'solid'),
    },
    size: { value: new T.Vector2(f.w, f.h) },
    tint: { value: new T.Color(f.color) },
    ends: { value: new T.Vector2(0, 1) },
    edge: { value: f.radius ?? 0 },
    sweep: { value: (f.sweep ?? 1) * Math.PI * 2 },
    pitch: { value: f.pitch ?? 32 },
    shift: { value: 0 },
    alpha: { value: f.opacity ?? 1 },
  };
  const material = new T.ShaderMaterial({
    uniforms,
    vertexShader,
    fragmentShader,
    transparent: true,
    depthTest: false,
    depthWrite: false,
  });
  const mesh = new T.Mesh(geometry, material);
  group.add(mesh);
  mesh.renderOrder = f.z;
  mesh.position.set(f.x, f.y, f.z);
  const trim = f.shape === 'arc' || f.shape === 'bar' || f.shape === 'wave';
  return {
    mesh,
    animate(
      enter: number,
      detail: number,
      exit: number,
      seconds: number,
      pulse: number,
      focusX = 0,
      focusY = 0,
      vocal = 0,
    ) {
      // Negative delays belong to the travelling camera, positive ones to
      // the held lyric. Small accents depart before the broad colour fields.
      const lead = f.delay < 0;
      const t = lead ? clamp((enter + f.delay) / 0.49) : clamp((detail - f.delay) / 0.29);
      const out = ease((exit - (lead ? 0.25 : 0.015) + Math.max(0, f.delay) * 0.11) / (lead ? 0.55 : 0.43));
      mesh.visible = t > 0 && out < 1;
      if (!mesh.visible) return;
      const a = ease(t);
      const pop = bounce(t, 0.52);
      // Proximity falloff localises the response to the sung word.
      const hit = vocal * Math.exp(-((f.x - focusX) ** 2 + (f.y - focusY) ** 2) / 330000);
      uniforms.alpha.value = f.opacity ?? 1;
      mesh.position.z = f.z + hit * 68;
      mesh.rotation.x = 0.065 * Math.sin(seconds * 0.7 + f.angle) * (1 + hit);
      mesh.position.x = f.x + (f.x - focusX) * 0.058 * hit;
      mesh.position.y = f.y + (f.y - focusY) * 0.074 * hit;
      const scale = trim ? 1 : pop * (1 - out) * (1 + pulse * (lead ? 0.022 : 0.075) + hit * 0.095);
      const thickness = f.shape === 'bar' && f.h < 165 ? clamp(t * 2) * (1 - out) : 1;
      mesh.scale.set(f.w * scale, f.h * scale * thickness * (trim ? 1 + hit * 0.14 : 1), 1);
      mesh.rotation.z = f.angle + (f.spin ?? 0) * seconds + (f.shape === 'arc' ? -0.52 * (1 - a) + 0.65 * out : 0);
      if (trim) uniforms.ends.value.set(out, a);
      uniforms.shift.value = (f.speed ?? 0) * seconds + hit * 12;
    },
    dispose() {
      material.dispose();
      group.remove(mesh);
    },
  };
}
