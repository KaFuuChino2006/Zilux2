import { H, fract, noise, type Frame, type Pen } from './pmvCamera';

const shadow = '#0b0b20', steel = '#1d1933', edge = '#b25867', amber = '#ffe49d';
const tau = Math.PI*2;
export function rect(g: Pen,x: number,y: number,w: number,h: number,fill: string | CanvasGradient) {
  g.fillStyle = fill;
  g.fillRect(x,y,w,h);
}
export function line(g: Pen, x: number,y: number,u: number,v: number,width: number,ink: string) {
  g.beginPath(); g.moveTo(x,y); g.lineTo(u,v);
  g.strokeStyle = ink; g.lineWidth = width; g.stroke();
}
export function circle(g: Pen, x: number,y: number,r: number,ink: string) {
  g.fillStyle = ink;
  g.beginPath(); g.arc(x,y,r,0,tau); g.fill();
}
export function bloom(g: Pen, x: number,y: number,w: number,h: number,ink: string) {
  g.save();
  g.translate(x,y); g.scale(w,h);
  const glow = g.createRadialGradient(0,0,0,0,0,1);
  glow.addColorStop(0,ink); glow.addColorStop(.32,ink+'60'); glow.addColorStop(1,ink+'00');
  rect(g,-1,-1,2,2,glow);
  g.restore();
}

function tile(w: number,h: number, paint: (g: Pen) => void) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  paint(c.getContext('2d')!);
  return c;
}

// Two independent repeatable skylines. Windows, rooftops and antennas are
// baked at full scale once; a camera pan only moves the two exposures.
function skyline(near: boolean) {
  return tile(2048,512,g => {
    const offset = near ? 701 : 19;
    const lamps = ['#ffe4b1','#ff935b','#96ccff','#f993ac','#bb8edd'];
    for (let i=0,x=0;x<2048;i++) {
      const k = offset+i*21;
      const w = Math.floor(18+noise(k)*58);
      const h = Math.floor(54+noise(k+1)**1.6*351+45*Math.cos(x*.017));
      const y = 512-h;
      const face = near ? ['#151630','#221d39','#10142f'][i%3] : '#44335c';
      rect(g,x,y,w,h,face);
      rect(g,x,y,w*.24,h,'#0709226c');
      rect(g,x+w-2,y,2,h,'#be6e815a');
      rect(g,x,y,w,1,'#e8849d80');
      rect(g,x+w*.24,y-7,w*.47,7,face);
      if (noise(k+2)>.62) {
        rect(g,x+w*.66,y-34,1,34,face);
        circle(g,x+w*.66,y-34,1.6,'#ff9160');
      }
      const strips = noise(k+3)>.72;
      const lamp = lamps[Math.floor(noise(k+4)*lamps.length)];
      for (let row=y+7;row<512;row+=8) {
        if (noise(k+row*2)>.77) continue;
        for (let u=4;u<w-4;u+=strips ? w : 7) {
          const value = noise(k+row*87+u);
          if (value<.45) continue;
          g.globalAlpha = .14+.75*value**5;
          rect(g,x+u,row,strips ? w-9 : 3.6,2.9,lamp);
        }
      }
      g.globalAlpha = 1;
      if (near && i%6 === 2) {
        rect(g,x-1,y+9,2,h*.4,'#ff4979');
        bloom(g,x,y+19,10,78,'#fa435c');
      }
      x+=w-1;
    }
  });
}

// Side elevation of an electric car. The glass is back-lit separately from
// the fuselage, so the riders read in silhouette even in the wide shot.
function carriage() {
  return tile(1072,300,g => {
    g.scale(2,2);
    g.translate(0,42);
    const shell = g.createLinearGradient(0,0,0,95);
    shell.addColorStop(0,'#c97c83'); shell.addColorStop(.08,'#332740');
    shell.addColorStop(.7,'#17172e'); shell.addColorStop(1,'#050f2a');
    rect(g,0,17,536,61,shadow);
    for (const x of [54,336]) {
      rect(g,x,-9,132,13,steel);
      rect(g,x+8,-12,116,4,steel);
      for (let k=0;k<15;k++) rect(g,x+5+k*8,-7,5,5,shadow);
    }
    line(g,252,-2,213,-21,3,shadow);
    line(g,213,-21,265,-37,3,shadow);
    line(g,230,-38,283,-38,3,shadow);
    g.beginPath(); g.roundRect(4,0,527,93,9);
    g.fillStyle=shell; g.fill();
    rect(g,6,8,522,2,'#d38587');
    rect(g,5,63,525,6,'#ce3e54');
    rect(g,5,71,525,1,'#ffab79');
    rect(g,6,87,523,5,shadow);
    for (const x of [30,396]) {
      rect(g,x,92,109,11,shadow);
      for (const dx of [21,86]) circle(g,x+dx,100,8,shadow);
    }
    rect(g,170,92,196,9,shadow);
    for (const x of [16,247,478]) {
      rect(g,x,12,40,74,shadow);
      for (const dx of [1,21]) {
        rect(g,x+dx,13,18,72,'#2c253b');
        rect(g,x+dx+3,20,12,32,'#f59765');
        rect(g,x+dx+3,21,12,4,'#ffefae');
      }
    }
    for (let i=0;i<8;i++) {
      const x = 64+i*45+(i>3 ? 51 : 0);
      const light = g.createLinearGradient(x,16,x+6,57);
      light.addColorStop(0,'#fff7cb'); light.addColorStop(.43,i%3 ? '#ffbf6d' : '#ffe095');
      light.addColorStop(1,'#e67461');
      rect(g,x-2,15,44,42,shadow);
      g.save();
      g.beginPath(); g.roundRect(x,17,40,37,3); g.clip();
      rect(g,x,16,40,40,light);
      rect(g,x,21,40,2,'#e6795280');
      rect(g,x+29,17,2,40,'#ab434840');
      for (let j=0;j<i%3;j++) {
        const u=x+10+j*18, v=29+noise(i+j)*14;
        circle(g,u,v,5,'#5c3342');
        g.beginPath(); g.roundRect(u-7,v+4,14,27,6); g.fill();
      }
      line(g,x+15,14,x,56,6,'#fffbd42e');
      g.restore();
      bloom(g,x+18,27,38,31,'#ffad49');
    }
    rect(g,188,10,33,4,'#ff7042');
  });
}

function repeat(g: Pen,c: HTMLCanvasElement,x: number,bottom: number,scale: number,w: number) {
  const step = c.width*scale;
  for (let left=((x+H)%step+step)%step-H-step;left<w+H;left+=step)
    g.drawImage(c,left,bottom-c.height*scale,step+.35,c.height*scale);
}

function hills(g: Pen, f: Frame) {
  for (let k=0;k<3;k++) {
    const y = f.horizon+1+k*3;
    const dx = (f.travel*(5+k*3)-f.pan*.27*k) % 600;
    g.fillStyle = ['#71397060','#52245790','#291934cc'][k];
    g.beginPath(); g.moveTo(-H,y);
    for (let i=-80;i<(f.w+H+dx)/9;i++) {
      const x=i*9-dx;
      const d = Math.min(1,Math.abs(x-f.sx)/(f.w*.58));
      const height = (d+.07)*(104-k*28)*(1+.24*Math.sin(i*.26+k)+.48*Math.cos(i*.076-k)+noise(k+i)*.16);
      g.lineTo(x,y-height);
    }
    g.lineTo(f.w+H,y); g.closePath(); g.fill();
  }
}

function tower(g: Pen,f: Frame) {
  g.save();
  g.translate(f.w*.84 + f.pan*.48,f.horizon);
  g.scale(f.scale*.98,f.scale*.98);
  const lit = '#ff7050';
  for (const side of [-1,1]) {
    g.save(); g.scale(side,1);
    g.beginPath(); g.moveTo(71,0); g.quadraticCurveTo(12,-143,7,-401);
    g.lineWidth=7; g.strokeStyle=steel; g.stroke();
    line(g,62,0,12,-210,3,lit);
    for (let i=0;i<14;i++) {
      const at=i*26, x=6+62*(1-i/15)**3;
      line(g,x,-at,-x,-at,3,steel);
      line(g,x,-at,-x*.79,-at-26,2,edge);
    }
    g.restore();
  }
  rect(g,-3,-528,6,140,steel);
  for (const [y,w] of [[-248,86],[-385,44]]) {
    rect(g,-w/2,y,w,19,shadow); rect(g,-w/2,y+4,w,3,amber);
    rect(g,-w/2-4,y-5,w+8,4,lit);
    bloom(g,0,y,w,19,'#ff583c');
  }
  for (let i=0;i<5;i++) rect(g,-4,-419-i*17,8,7,lit);
  if (Math.sin(f.time*4)>.05) bloom(g,0,-527,28,29,'#ff332c');
  circle(g,0,-527,3,amber);
  g.restore();
}

function wires(g: Pen,f: Frame,y: number,rate: number) {
  const sep = 1240;
  const phase = fract((f.travel*rate-f.pan*2)/sep);
  for (let k=-1;k<=(f.w+H)/sep+1;k++) {
    const x=(k-phase)*sep;
    for (let j=0;j<5;j++) {
      const v = y+[-59,-49,-22,47,57][j];
      g.beginPath(); g.moveTo(x,v); g.quadraticCurveTo(x+sep*.5,v+77+(j%3)*26,x+sep,v);
      g.lineWidth = j===0 ? 3.2 : 1.6; g.strokeStyle = '#0e0c23df'; g.stroke();
    }
    rect(g,x-10,y-99,19,H+280,shadow); rect(g,x+7,y-99,2,H+260,'#684055');
    for (const dy of [-43,9,63]) {
      rect(g,x-73,y+dy,146,8,shadow);
      for (const d of [-61,-39,39,61]) {
        rect(g,x+d-4,y+dy-15,8,16,shadow);
        rect(g,x+d-7,y+dy-12,14,4,shadow);
      }
      line(g,x-59,y+dy+4,x,y+dy+49,3,shadow);
      line(g,x+59,y+dy+4,x,y+dy+49,3,shadow);
    }
    rect(g,x-35,y+81,45,88,steel);
    for (let i=0;i<9;i++) rect(g,x-38,y+93+i*7,49,3,shadow);
  }
}

function bridge(g: Pen, f: Frame, train: HTMLCanvasElement, close: boolean) {
  const y = close ? 841 : f.horizon+47;
  const speed = close ? 165 : 43, pitch = close ? 564 : 226;
  const u = f.travel*speed-f.pan*.63;
  const ink = close ? shadow : '#1b122a';
  for (let i=-2; i < (f.w+H)/pitch+1; i++) {
    const x=(i-fract(u/pitch))*pitch;
    if (!close) {
      rect(g,x,y+9,19,350,ink);
      rect(g,x-6,y+50,31,15,ink);
      line(g,x+13,y+94,x+71,y+27,8,ink);
      line(g,x+6,y+94,x-52,y+27,8,ink);
      for (let n=0;n<10;n++) {
        const a=x+n*pitch/10;
        line(g,a,y+(n%2?27:9),a+pitch/10,y+(n%2?9:27),3,ink);
      }
    }
    const h = close ? 365 : 106;
    rect(g,x,y-h,close ? 7 : 3,h,ink);
    line(g,x,y-h,x+28,y-h,4,ink);
    line(g,x,y-h+30,x+26,y-h,2,ink);
    g.beginPath(); g.moveTo(x,y-h+6);
    g.quadraticCurveTo(x+pitch*.5,y-h+31,x+pitch,y-h+6);
    g.strokeStyle=ink; g.lineWidth=1.8; g.stroke();
  }
  rect(g,-H,y-2,f.w+2*H,11,ink); rect(g,-H,y+25,f.w+2*H,7,ink);
  rect(g,-H,y-4,f.w+2*H,2,'#ffad7a');
  if (close) {
    repeat(g,train,-f.travel*592+f.pan*.88,y,1.16,f.w);
    rect(g,-H,y+10,f.w+2*H,H,shadow);
  } else {
    const scale=.286, length=train.width*scale;
    const head = f.w*(.48+f.t*.46)+Math.sin(f.time*.37)*142;
    for (let k=1;k<=7;k++) g.drawImage(train,head-k*length,y-train.height*scale,length+.4,train.height*scale);
    rect(g,head-9,y-47,11,39,ink);
    circle(g,head,y-15,3,amber);
    bloom(g,head,y-15,39,26,'#ff9f35');
    bloom(g,head,y-15,108,4,'#fff984');
  }
}

function crossing(g: Pen, f: Frame) {
  g.save();
  const portrait = f.w<1010;
  g.translate(f.w*(portrait ? .8 : .756)+f.pan*.94,(portrait ? 665 : 425)+f.drift);
  const s = portrait ? f.scale*.74 : Math.min(1.25,f.scale+.11);
  g.scale(s,s);
  rect(g,-15,-251,30,1200,shadow);
  rect(g,-14,-246,4,1200,edge);
  for (let i=0;i<7;i++) rect(g,-14,172+i*81,26,40,'#db8145');
  for (const sign of [-1,1]) {
    g.save(); g.translate(0,-149); g.rotate(sign*.65);
    rect(g,-172,-21,344,42,shadow);
    rect(g,-170,-19,340,2,'#ffdcab');
    for (let i=-2;i<=2;i++) rect(g,i*75-18,-17,36,34,'#ffb040');
    for (const x of [-146,146]) circle(g,x,0,4,steel);
    g.restore();
  }
  rect(g,-125,50,250,25,shadow);
  rect(g,-127,48,245,3,edge);
  for (const sign of [-1,1]) {
    g.save(); g.translate(sign*79,59);
    const lit = sign === (Math.sin(f.time*4) > 0 ? 1 : -1);
    circle(g,0,0,70,edge); circle(g,0,2,69,shadow);
    circle(g,0,1,49,'#4c263d'); circle(g,0,0,46,lit ? '#ff3529' : '#250f23');
    g.beginPath(); g.arc(0,-3,56,Math.PI,tau); g.lineTo(48,-8);
    g.quadraticCurveTo(0,-41,-48,-8); g.fillStyle = shadow; g.fill();
    if (lit) {
      for (let x=-6;x<=6;x++) for (let y=-5;y<=6;y++)
        if (x*x+y*y<=39) circle(g,x*6.5,y*6.5,2.1,'#ffcb79');
      g.globalCompositeOperation = 'lighter';
      bloom(g,0,0,136,136,'#fc1c0b'); bloom(g,0,3,227,7,'#fe3721');
    }
    g.restore();
  }
  g.restore();
}

function cabin(g: Pen,f: Frame) {
  const w=f.w, x=w*.058;
  const rim = g.createLinearGradient(0,0,w,H);
  rim.addColorStop(0,'#33233b'); rim.addColorStop(.55,'#131325'); rim.addColorStop(1,'#48243e');
  g.save();
  g.translate(f.pan*.24, f.drift*.4);
  for (let i=0;i<4;i++) {
    g.beginPath(); g.rect(-H,-H,w+H*2,H*3);
    g.roundRect(x-i*7,108-i*7,w-2*x+14*i,622+14*i,56+i*4);
    g.fillStyle = ['#301e38','#9a5b65',shadow,rim][i];
    g.fill('evenodd');
  }
  rect(g,-130,28,w+260,9,'#96645c');
  rect(g,-130,39,w+260,6,'#ffe6b8');
  rect(g,-130,55,w+260,8,shadow);
  rect(g,-130,792,w+260,8,'#945561');
  for (const at of [x+w*.082,w-x-w*.082]) {
    g.save();
    g.translate(at,42);
    g.rotate(Math.sin(f.time*2.21)*.052-f.roll);
    rect(g,-13,-18,26,26,'#785066'); rect(g,-10,6,20,124,steel);
    rect(g,-10,8,3,122,'#ca9494');
    g.beginPath(); g.roundRect(-14,119,28,18,4); g.fillStyle = shadow; g.fill();
    for (const [width,color] of [[18,'#130e24'],[8,'#674357']] as const) {
      g.beginPath(); g.arc(0,165,38,0,tau);
      g.lineWidth=width; g.strokeStyle=color; g.stroke();
    }
    g.restore();
  }
  g.save();
  g.beginPath(); g.roundRect(x,108,w-2*x,622,56); g.clip();
  const shine = g.createLinearGradient(0,120,0,620);
  shine.addColorStop(0,'#5bb8ff32'); shine.addColorStop(.35,'#5468fe0a'); shine.addColorStop(1,'#7364c133');
  rect(g,0,94,w,640,shine);
  for (const k of [-.27,.34,.73]) line(g,w*k,144,w*(k+.32),154,12,'#ffe9c13b');
  for (let j=0;j<155;j++) {
    const dx=noise(j)*w, dy=126+fract(noise(j+5)+f.time*.035)*650;
    const size=noise(j+329)**3*3+.45;
    line(g,dx,dy,dx+size,dy-size*1.9,size,'#ffc8be80');
    circle(g,dx,dy+1,size*.6,'#d4f2ff99');
  }
  g.restore();
  g.restore();
}

function birds(g: Pen, f: Frame) {
  const close = f.cue.view === 'flight';
  const x = f.w*(.65-.16*Math.sin(f.time*.47));
  const y = close ? 267 : f.horizon-227;
  g.save();
  for (let i=0;i<12;i++) {
    const flap = Math.sin(f.time*(4+noise(i))+i);
    g.save();
    g.translate(x+noise(i)*352-145,y+noise(i+70)*152-61+flap*4);
    g.rotate(.26*Math.sin(i+f.time));
    const s=(close ? 1.85 : .58)*(.35+noise(i+133));
    g.scale(s,s);
    const wing = -5-8*flap;
    g.beginPath();
    g.moveTo(-15,wing); g.quadraticCurveTo(-6,wing-3,0,-2);
    g.quadraticCurveTo(7,wing-4,16,wing+1);
    g.quadraticCurveTo(6,wing+1,1,2);
    g.lineTo(-1,2); g.quadraticCurveTo(-8,wing+1,-15,wing);
    g.fillStyle = '#22152ee6'; g.fill();
    g.restore();
  }
  g.restore();
}

export function scenery() {
  let near: HTMLCanvasElement | undefined, far: HTMLCanvasElement | undefined, rail: HTMLCanvasElement | undefined;
  return (g: Pen, f: Frame) => {
    const {view} = f.cue;
    if (view === 'orbit') return;
    if (view === 'flight') { birds(g,f); return; }
    const city = view === 'city' || view === 'cabin';
    hills(g,f);
    if (view !== 'tide') {
      g.save();
      g.globalAlpha = city ? .84 : .55;
      repeat(g,far ??= skyline(false),-f.travel*12,f.horizon+7,city ? .59 : .23,f.w);
      g.globalAlpha=1;
      if (view === 'city') tower(g,f);
      if (city || view === 'express' || view === 'crossing') {
        rect(g,-H,f.horizon+65,f.w+2*H,H,steel);
        repeat(g,near ??= skyline(true),-f.travel*44+f.pan*.41,f.horizon+68,city ? .77 : .39,f.w);
        if (city) repeat(g,near,-f.travel*104+f.pan*1.22+350,1090,1.14,f.w);
      }
      g.restore();
    }
    if (view === 'bridge' || view === 'tide') birds(g,f);
    if (view === 'bridge' || view === 'express') bridge(g,f,rail ??= carriage(),view === 'express');
    if (view === 'cabin' || view === 'express' || view === 'crossing') wires(g,f,view === 'cabin' ? 207 : 93,view === 'cabin' ? 146 : 64);
    if (view === 'crossing') crossing(g,f);
    if (view === 'cabin') cabin(g,f);
  };
}
