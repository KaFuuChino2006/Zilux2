import fragment from './pmvSky.glsl?raw';
import { H, noise, world, type Frame, type Pen } from './pmvCamera';

function program(gl: WebGL2RenderingContext) {
  const program = gl.createProgram()!;
  const vertex = `#version 300 es
    void main() {
      vec2 p=vec2((gl_VertexID<<1)&2,gl_VertexID&2);
      gl_Position=vec4(p*2.-1.,0.,1.);
    }`;
  for (const [kind, text] of [[gl.VERTEX_SHADER,vertex],[gl.FRAGMENT_SHADER,fragment]] as const) {
    const shader = gl.createShader(kind)!;
    gl.shaderSource(shader,text);
    gl.compileShader(shader);
    gl.attachShader(program,shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program,gl.LINK_STATUS)) {
    const error = gl.getAttachedShaders(program)?.map(s => gl.getShaderInfoLog(s)).join(' ');
    gl.deleteProgram(program);
    throw Error(error || 'Sky program');
  }
  gl.useProgram(program);
  const location = (key: string) => gl.getUniformLocation(program,key);
  const camera = location('camera'), sun = location('sun'), pan = location('pan');
  const light = location('light'), resolution = location('resolution');
  const wipe = location('wipe'), flight = location('flight');
  const texture = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D,texture);
  const data = new Uint8Array(256*256*4);
  let state = 781;
  for (let i=0; i<data.length; i++) {
    state = (Math.imul(state,1664525)+1013904223)>>>0;
    data[i] = state>>>24;
  }
  gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,256,256,0,gl.RGBA,gl.UNSIGNED_BYTE,data);
  gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR);
  return {
    draw(f: Frame,mask?: Shutter) {
      gl.viewport(0,0,gl.drawingBufferWidth,gl.drawingBufferHeight);
      gl.uniform2f(resolution,gl.drawingBufferWidth,gl.drawingBufferHeight);
      gl.uniform4f(camera,f.w,f.horizon,f.zoom,f.roll);
      gl.uniform4f(pan,f.pan,f.drift,f.side,f.cue.seed*.11);
      gl.uniform4f(sun,f.sx,f.sy,f.radius,+f.planet);
      gl.uniform4f(light,f.time,f.night,f.beat,+(f.cue.view === 'orbit'));
      gl.uniform1f(flight,f.cue.view==='flight' ? 1-f.night*.6 : 0);
      gl.uniform3f(wipe,mask?.x ?? f.w+1,mask?.slope ?? 0,mask?.offset ?? 0);
      gl.drawArrays(gl.TRIANGLES,0,3);
    },
    dispose() { gl.deleteProgram(program); gl.deleteTexture(texture); },
  };
}

// WebView2 may disable WebGL after a driver reset. Keep the stage and its
// playhead alive, including the horizon and lighting used by the foreground.
function fallback(g: Pen, f: Frame) {
  const {w, horizon, sx, sy, radius, night} = f;
  g.save();
  g.fillStyle = '#081333';
  g.fillRect(0,0,w,H);
  world(g,f);
  const ramp = g.createLinearGradient(0,0,0,horizon);
  ramp.addColorStop(0,'#071134');
  ramp.addColorStop(.48,night > .55 ? '#23377c' : '#674588');
  ramp.addColorStop(.85,night > .55 ? '#b6538d' : '#ff705b');
  ramp.addColorStop(1,'#ffd391');
  g.fillStyle = ramp;
  g.fillRect(-H,-H,w+2*H,horizon+H);
  for (let i=1;i<380;i++) {
    g.fillStyle = i%5 ? '#ffeac858' : '#c4efffc0';
    g.fillRect(noise(i)*w,noise(-i)*horizon,i%3+1,1.5);
  }
  const glow = g.createRadialGradient(sx,sy,radius*.78,sx,sy,radius*2.3);
  glow.addColorStop(0,'#fff5d9'); glow.addColorStop(.22,'#ffa77a9c'); glow.addColorStop(1,'#ff826600');
  g.fillStyle = glow;
  g.fillRect(-H,-H,w+2*H,horizon+H);
  g.fillStyle = f.planet ? '#252554' : '#fffbdb';
  g.beginPath(); g.arc(sx,sy,radius,0,Math.PI*2); g.fill();
  if (f.planet) {
    g.strokeStyle = '#ffdbae88'; g.lineWidth = 8;
    g.beginPath(); g.ellipse(sx,sy,radius*1.8,radius*.32,-.36,0,Math.PI*2); g.stroke();
  }
  const sea = g.createLinearGradient(0,horizon,0,H+140);
  sea.addColorStop(0,'#f88767'); sea.addColorStop(.45,'#523674'); sea.addColorStop(1,'#0b163b');
  g.fillStyle = sea;
  g.fillRect(-H,horizon,w+2*H,H);
  g.fillStyle = '#ffddafad';
  for (let i=1;i<=120;i++) g.fillRect(sx+(noise(i)-.5)*radius*2,horizon+noise(i+71)*340,noise(i-20)*75,2);
  g.restore();
}

export interface Shutter { x: number; slope: number; offset: number; }

export function sky(canvas: HTMLCanvasElement, refresh: () => void) {
  const gl = canvas.getContext('webgl2',{ alpha:false, depth:false, antialias:false });
  let renderer: ReturnType<typeof program> | undefined;
  function setup() {
    if (!gl) return;
    try { renderer = program(gl); }
    catch (error) { console.warn('[分镜] 使用二维天空',error); }
    refresh();
  }
  function lost(e: Event) {
    e.preventDefault();
    renderer = undefined;
    refresh();
  }
  setup();
  canvas.addEventListener('webglcontextlost',lost);
  canvas.addEventListener('webglcontextrestored',setup);
  return {
    draw(g: Pen,f: Frame,mask?: Shutter) {
      if (renderer) renderer.draw(f,mask);
      else fallback(g,f);
    },
    dispose() {
      canvas.removeEventListener('webglcontextlost',lost);
      canvas.removeEventListener('webglcontextrestored',setup);
      renderer?.dispose();
    },
  };
}
