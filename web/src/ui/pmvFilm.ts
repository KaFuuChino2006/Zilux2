import { camera, fract, H, noise, smooth, world, type Frame, type Pen } from './pmvCamera';
import { compose, gleam, lettering } from './pmvLettering';
import { bloom, circle, line, rect, scenery } from './pmvSet';
import { sky, type Shutter } from './pmvSky';
import type { Score, Shot } from './pmvScore';

function meteor(g: Pen,x: number,y: number,r: number,blue: boolean) {
  g.save();
  g.translate(x,y);
  g.rotate(-.42);
  g.scale(r,r);
  const core=blue ? '#8deeff' : '#ffb37c';
  for (let j=0;j<4;j++) {
    const gradient = g.createLinearGradient(0,0,780,0);
    gradient.addColorStop(0,'#fffeea');
    gradient.addColorStop(.17,j%2 ? '#f48db3' : core);
    gradient.addColorStop(1,core+'00');
    g.globalAlpha=j===0 ? .28 : .78;
    g.beginPath();
    g.moveTo(-7,0);
    g.quadraticCurveTo(256,j===0 ? -35 : 2+j*1.1,822,-122+j*21);
    g.quadraticCurveTo(256,j===0 ? 41 : j*1.1-2,0,3);
    g.fillStyle=gradient; g.fill();
  }
  for (let j=0;j<48;j++) {
    const t=noise(j);
    const dy=-112*t*t+noise(j+65)*64*t;
    g.globalAlpha=1-t*.95;
    line(g,t*720,dy,t*720+noise(j+8)*23,dy-t*4,1.7,core);
  }
  g.globalAlpha=1;
  bloom(g,0,0,107,36,core);
  g.rotate(.42);
  gleam(g,0,0,16,core);
  g.restore();
}

function skyLights(g: Pen,f: Frame) {
  const {view}=f.cue;
  if (view==='cabin' || view==='express' || view==='crossing') return;
  g.save();
  g.globalCompositeOperation='lighter';
  const big = view==='flight';
  const number = big ? 10 : 4;
  for (let i=0;i<number;i++) {
    const t=fract(f.time*(.054+noise(i+44)*.085)+noise(i+6));
    const x=f.w*(1.32-t*1.65+noise(i-45)*.32);
    const y=36+noise(i+92)*190+(t-.5)*f.w*.68;
    const len=(big ? 460 : 215)*noise(i+81);
    const grad=g.createLinearGradient(x,y,x+len,y-len*.4);
    grad.addColorStop(0,'#fff8e3d4'); grad.addColorStop(1,'#9bdbff00');
    g.strokeStyle=grad;
    g.lineWidth=i%3===0 ? 1.9 : 1;
    g.beginPath(); g.moveTo(x,y); g.lineTo(x+len,y-len*.4); g.stroke();
    circle(g,x,y,1.6,'#fff0cf');
  }
  if (view==='flight' || view==='tide' || view==='bridge') {
    const progress= f.quiet ? .5 : f.t;
    const x=f.w*((big ? .84 : .94)-progress*(big ? .53 : .34));
    const y=(big ? 144 : 55)+progress*(big ? 365 : 165);
    meteor(g,x,y,big ? 1.24 : .56, f.night>.53 || big);
  }
  g.restore();
}

// Perspective is a function of depth, not a stream of accumulated particles.
// Seeking backwards therefore restores the very same streaks and glints.
function sparks(g: Pen, f: Frame) {
  const {w,cue,time,side}=f;
  const orbit=cue.view==='orbit';
  const burst=orbit || f.next?.cut==='rush' && f.leave>0;
  const speed=orbit ? .36 : .077;
  g.save();
  g.globalCompositeOperation='lighter';
  g.translate(w*.5,H*.5);
  const field=Math.max(510,w*.59);
  const count=burst ? 297 : 63;
  for (let i=0;i<count;i++) {
    const z=fract(noise(i+14)-time*speed*(.47+noise(i+61)));
    const angle=6.283*noise(i+51)+time*.042;
    const radius=(.037+noise(i+11)*.55)/(.21+z);
    const x=field*Math.cos(angle)*radius, y=533*Math.sin(angle)*radius;
    if (Math.abs(x)>field+45 || Math.abs(y)>554) continue;
    const glow=noise(i+235);
    g.globalAlpha=smooth(z*4)*smooth((1-z)*4)*(.29+glow*.62)*(burst ? 1 : .73);
    const size=(.7+glow*1.9)/(.44+z);
    const ink=i%4 ? '#ffbb74' : '#8fe1ff';
    if (burst) {
      const trail=(.016+f.lead*.41+f.leave*.67+f.beat*.062)/(.5+z);
      line(g,x,y,x*(1+trail),y*(1+trail),size*.57,ink);
      if (i%9===0) gleam(g,x,y,size*3,ink);
    } else {
      const dx=x+Math.sin(time+i)*32*side;
      if (i%8===0) bloom(g,dx,y,size*5,size*5,ink);
      else circle(g,dx,y,size*.75,ink);
    }
  }
  g.restore();
}

// Wipes share one mask between the shader and the foreground. The three
// strips are different moments of the same cut, not copies of the lyrics.
export function transition(score: Score,f: Frame) {
  if (f.quiet) return;
  const entering = f.ms-f.cue.cameraIn < 185;
  const next = entering ? f.cue : f.next;
  if (!next || next.cut==='match' || next.cut==='rush') return;
  const boundary = next.cameraIn;
  const half = next.cut==='pillar' ? 133 : 175;
  const delta = f.ms-boundary;
  if (Math.abs(delta)>=half) return;
  const stepped = next.cut==='streak';
  const slope = stepped ? H*.39 : -H*.06;
  const offset = stepped ? f.w*.245 : 0;
  const margin = Math.abs(slope)*.5+offset+85;
  const x = (f.w+2*margin)*smooth((delta+half)/(2*half))-margin;
  const before = entering ? camera(score,boundary-1,f.w,false) : f;
  const after = entering ? f : camera(score,boundary,f.w,false);
  return { before,after,mask:{ x,slope,offset } };
}

function gate(g: Pen,w: number,m: Shutter,edge: boolean) {
  g.beginPath();
  const n=m.offset ? 3 : 1;
  for (let i=0;i<n;i++) {
    const y=i*H/n;
    const x=m.x+m.slope*(.5-i/n)+m.offset*(i-1);
    const v=y+H/n,u=x-m.slope/n;
    if (edge) {
      if (n===1) {
        line(g,x,y,u,v,126,'#0b0b2196');
        line(g,x,y,u,v,85,'#0d0c23');
        line(g,x+30,y,u+30,v,6,'#ba5355');
      } else {
        line(g,x,y,u,v,10,'#120a28');
        line(g,x-2,y,u-2,v,2,'#ffdc9c');
      }
      if (i) line(g,x-m.offset,y,x,y,4,'#140e29');
    } else {
      g.moveTo(-w,y); g.lineTo(x,y); g.lineTo(u,v); g.lineTo(-w,v); g.closePath();
    }
  }
  if (!edge) g.clip();
}

export function pmvFilm(canvas: HTMLCanvasElement, background: HTMLCanvasElement, refresh: () => void) {
  const g = canvas.getContext('2d')!;
  const backdrop = sky(background,refresh);
  const paintSet = scenery();
  let last: Shot | undefined, layout: ReturnType<typeof compose> | undefined;
  function scene(f: Frame,mask?: Shutter) {
    g.save();
    if (mask) {
      gate(g,f.w,mask,false);
      g.clearRect(0,0,f.w,H);
    }
    backdrop.draw(g,f,mask);
    world(g,f);
    skyLights(g,f);
    paintSet(g,f);
    g.restore();
  }
  return {
    invalidate() { last=undefined; },
    dispose() { backdrop.dispose(); },
    draw(score: Score, ms: number, quiet: boolean) {
      const scale=canvas.height/H;
      const w=canvas.width/scale;
      const f=camera(score,ms,w,quiet);
      g.setTransform(scale,0,0,scale,0,0);
      g.clearRect(0,0,w,H);
      const cut=transition(score,f);
      if (cut) {
        scene(cut.before);
        scene(cut.after,cut.mask);
        gate(g,w,cut.mask,true);
      } else scene(f);

      const shade=g.createLinearGradient(0,0,0,H);
      shade.addColorStop(0,'#06091d87'); shade.addColorStop(.19,'#07072100');
      shade.addColorStop(.73,'#07072100'); shade.addColorStop(1,'#040519ba');
      rect(g,0,0,w,H,shade);
      sparks(g,f);
      if (!layout || last!==f.cue) {
        layout=compose(g,f.cue,w);
        last=f.cue;
      }
      lettering(g,layout,f);
    },
  };
}
