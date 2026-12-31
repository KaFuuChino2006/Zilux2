import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import * as T from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { FXAAShader } from 'three/addons/shaders/FXAAShader.js';
import { isLyricEffectTransparent, onLyricEffectTransparency } from './lyricTransparency';
import '../styles/lyricTransparencyE.css';
import {
  createSpotlights,
  crtSample,
  lensSlip,
  lensTurnShader,
  randomSignalPalette,
  signalPalette,
  stageMist,
  stagePools,
  tuneScreen,
} from './signalFX';

// Keep the renderer and all GPU state local to this lyrics view.
export async function createSignalWorld(main, output, signal) {
  const base = new URL('signal-v5/', document.baseURI);
  const loader = new T.TextureLoader();
  const getStage = async () => {
    const res = await fetch(new URL('stage.bin', base), { signal });
    if (!res.ok) throw new Error('Stage data ' + res.status);
    const bytes = await res.arrayBuffer();
    signal.throwIfAborted();
    return new GLTFLoader().parseAsync(bytes, '');
  };
  const [gltf, imgs] = await Promise.all([
    getStage(),
    Promise.all(
      ['AvatarPlatform', 'TV'].flatMap((name) =>
        ['D', 'M', 'N'].map((k) => loader.loadAsync(new URL(name + '-' + k + '.png', base).href)),
      ),
    ),
  ]);
  signal.throwIfAborted();
  const model = gltf.scene;
  // GPU 持续掉帧时（gpuGuard 的 is-gpu-starved）自动降渲染分辨率与 Bloom 开销；
  // 恢复健康后回到原画质，不需要用户手动去关特效。
  let starved = document.documentElement.classList.contains('is-gpu-starved');
  let quality = starved ? 0.68 : 1;
  const size = () => {
    const width = Math.max(1, main.clientWidth),
      height = Math.max(1, main.clientHeight);
    const scale = Math.min(1920 / width, 1080 / height, devicePixelRatio) * quality;
    return [Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale))];
  };

  function canvas(w, h) {
    let c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    return c;
  }
  // alpha 从创建起就开启：透明背景模式只切换清屏 alpha 与可见对象，不重建上下文。
  const r = new T.WebGLRenderer({ antialias: false, alpha: true, powerPreference: 'high-performance', canvas: output });
  r.shadowMap.enabled = true;
  r.shadowMap.type = T.PCFSoftShadowMap;
  r.shadowMap.autoUpdate = false;
  r.shadowMap.needsUpdate = true;
  const gl = r.getContext();
  gl.getExtension('EXT_color_buffer_float');
  const supported = Array.from(gl.getInternalformatParameter(gl.RENDERBUFFER, gl.RGBA16F, gl.SAMPLES) || []);
  // 4× MSAA keeps the TV/speaker silhouettes clean on high-DPI displays.
  const msaa = supported.includes(4) ? 4 : supported.includes(2) ? 2 : 0;
  const [W, H] = size();
  r.setSize(W, H, false);
  const scene = new T.Scene(),
    cam = new T.PerspectiveCamera(39, W / H, 0.07, 44);
  scene.background = null;
  r.toneMapping = T.ACESFilmicToneMapping;
  r.toneMappingExposure = 1.04;
  const composer = new EffectComposer(r);
  // Render and resolve the scene once. Optical and output passes swap buffers twice per frame.
  composer.readBuffer.samples = msaa;
  const stageDepth = new T.DepthTexture(W, H, T.UnsignedIntType);
  composer.readBuffer.depthTexture = stageDepth;
  composer.readBuffer.resolveDepthBuffer = true;
  composer.writeBuffer.depthBuffer = false;
  composer.addPass(new RenderPass(scene, cam));
  const rig = createSpotlights(scene);
  const bloomStrength = 0.44;
  const bloom = new UnrealBloomPass(new T.Vector2(W, H), bloomStrength, 0.55, 0.62);
  // Use a soft knee so narrow strokes and moving specular highlights don't
  // abruptly lose their glow when they slip under the old brightness cutoff.
  bloom.highPassUniforms.smoothWidth.value = 0.36;
  // Run the bloom pyramid at full backing resolution: tiny moving specular
  // glints stay round and smooth instead of breaking into coarse blocks.
  const bloomScale = () => (starved ? 0.5 : 0.85);
  // Ceiling-lamp halos are drawn as depth-aware screen-space glows in the
  // optical pass. They never get sliced by the recessed canopy housing, yet
  // still disappear behind TVs/speakers that are closer to the camera.
  const lampGlowU = Array.from({ length: 7 }, () => new T.Vector4(0, 0, 0, 0));
  const lampColorU = Array.from({ length: 7 }, () => new T.Color(0, 0, 0));
  const lampDepthU = new Array(7).fill(0);
  const optical = new ShaderPass({
    uniforms: { tDiffuse: { value: null }, focusLoss: { value: 0 }, dip: { value: 0 }, pan: { value: 0 },
      lensFault: { value: new T.Vector2() },
      lensTurn: { value: new T.Vector3(0, 0, 0) },
      lampGlow: { value: lampGlowU }, lampColor: { value: lampColorU },
      lampDepth: { value: lampDepthU }, lampAspect: { value: W / H } },
    vertexShader:
      'varying vec2 coord;void main(){coord=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}',
    fragmentShader: `varying vec2 coord;uniform sampler2D tDiffuse;uniform float focusLoss,dip,pan;
uniform vec4 lampGlow[7];uniform vec3 lampColor[7];uniform float lampDepth[7];uniform float lampAspect;
${stageMist}
${lensSlip}
${lensTurnShader}
void main(){
 float split,scan;
 vec2 uv=slip(coord,split,scan);
 float tsplit;
 vec2 tuv=turnUV(uv,tsplit);
 vec2 q=coord-.5; vec3 c=texture2D(tDiffuse,tuv).rgb;
 if(tsplit>.0005){
   vec2 tdx=vec2(tsplit*.9,0.);
   c=vec3(texture2D(tDiffuse,clamp(tuv+tdx,.001,.999)).r,c.g,texture2D(tDiffuse,clamp(tuv-tdx,.001,.999)).b);
 }
 vec2 s=focusLoss*q*.037+vec2(pan*.014,0.);
 if(focusLoss+abs(pan)>.008){
 for(int k=1;k<6;k++){
 float u=float(k)*.2;
 vec2 d=vec2(cos(float(k)*2.4),sin(float(k)*2.4))*vec2(.0025,.0044)*focusLoss;
 c+=texture2D(tDiffuse,clamp(tuv+s*u+d,.001,.999)).rgb+texture2D(tDiffuse,clamp(tuv-s*u-d,.001,.999)).rgb;
 }c/=11.;
 }
 if(split>0.){
   vec2 dx=vec2(split,0.);
   vec3 ghost=vec3(texture2D(tDiffuse,clamp(tuv+dx,.001,.999)).r,texture2D(tDiffuse,clamp(tuv-dx,.001,.999)).gb);
   c=mix(c,ghost,.86*lensFault.x)*(1.+scan)+scan*vec3(.04,.09,.11);
 }
 c+=litMist(tuv,s);
 for(int i=0;i<7;i++){
   vec4 g=lampGlow[i];
   if(g.w>0.001){
     vec2 lp=(coord-g.xy)*vec2(lampAspect,1.)/max(g.z,0.0001);
     float rr=dot(lp,lp);
     if(rr<1.){
       float a=exp(-rr*26.)*.55+exp(-rr*6.5)*.27+exp(-rr*1.7)*.08;
       a*=1.-smoothstep(.62,1.,sqrt(rr));
       float ld=lampDepth[i];
       vec2 po=vec2(g.z*.22/lampAspect,g.z*.22);
       float occ=0.;
       occ+=smoothstep(ld-.0045,ld-.0008,texture2D(stageDepth,clamp(g.xy+vec2(0.,0.),0.,1.)).r);
       occ+=smoothstep(ld-.0045,ld-.0008,texture2D(stageDepth,clamp(g.xy+po,0.,1.)).r);
       occ+=smoothstep(ld-.0045,ld-.0008,texture2D(stageDepth,clamp(g.xy-po,0.,1.)).r);
       occ+=smoothstep(ld-.0045,ld-.0008,texture2D(stageDepth,clamp(g.xy+vec2(po.x,-po.y),0.,1.)).r);
       occ+=smoothstep(ld-.0045,ld-.0008,texture2D(stageDepth,clamp(g.xy+vec2(-po.x,po.y),0.,1.)).r);
       c+=lampColor[i]*a*g.w*occ*.2;
     }
   }
 }
 c=mix(c,vec3(dot(c,vec3(.21,.71,.08))),dip*.73);
 gl_FragColor=vec4(c*(1.-dip*.42)*(1.-.78*dot(q,q)),1.);
}`,
  });
  Object.assign(optical.uniforms, rig.uniforms, {
    // ShaderPass clones uniforms; rebind the shared arrays we write each frame.
    lampGlow: { value: lampGlowU },
    lampColor: { value: lampColorU },
    lampDepth: { value: lampDepthU },
    lampAspect: { value: W / H },
    stageDepth: { value: stageDepth },
    clipToView: { value: cam.projectionMatrixInverse },
    viewToWorld: { value: cam.matrixWorld },
  });
  composer.addPass(optical);
  composer.addPass(bloom);
  composer.addPass(new OutputPass());
  let fxaa;
  if (!msaa) {
    fxaa = new ShaderPass(FXAAShader);
    // The final pass draws directly to the screen. Keep the scene depth
    // texture attached to the same input target on every frame.
    fxaa.needsSwap = false;
    fxaa.uniforms.resolution.value.set(1 / W, 1 / H);
    composer.addPass(fxaa);
  }
  let bloomW = 0,
    bloomH = 0;
  const syncBloom = (w, h) => {
    const bw = Math.max(1, Math.round(w * bloomScale())),
      bh = Math.max(1, Math.round(h * bloomScale()));
    if (bw === bloomW && bh === bloomH) return;
    bloomW = bw;
    bloomH = bh;
    bloom.setSize(bw, bh);
  };
  syncBloom(W, H);

  const v = new T.Vector3();
  function point(col, x, y, z, power, dist) {
    let o = new T.PointLight(col, power, dist, 1.8);
    o.position.set(x, y, z);
    scene.add(o);
    return o;
  }
  function sun(col, x, y, z, power) {
    let o = new T.DirectionalLight(col, power);
    o.position.set(x, y, z);
    scene.add(o);
    return o;
  }
  const key = sun(0xa7d7ff, -4, 6, 4, 2.1);
  key.castShadow = true;
  key.shadow.mapSize.set(1024, 1024);
  key.shadow.normalBias = 0.006;
  key.shadow.bias = -0.00015;
  sun(0xabbfe9, 1, 4, -4, 2.35);
  sun(0xc0d6ff, 5, 1, 0, 1.35);
  scene.add(new T.HemisphereLight(0x8d99df, 0x575574, 0.92));
  const low = point(0x22b9ff, -0.9, 0.38, 2.34, 2.2, 2.7),
    side = point(0x426aff, -2.45, 2, 0.35, 14, 4),
    rim = point(0xff9436, 2.34, 2.6, 1, 8, 3.5);
  point(0xdce9ff, 0, 2.3, 2.4, 1.1, 2.1);
  const heat = { value: 0 },
    intensity = { value: 1 };
  let lastCover = null, palette = null;
  let randomModeActive = false, randomCueKey = '', lastRandomHues = null, randomRolls = 0;
  // Smoothly cross-fade the whole colour scheme (lights, screens and props) when
  // the palette changes, so random rolls never hard-cut.
  let fadePalette = null, fadeTarget = null, displayFace = null, displayWarm = null;
  let paletteDirty = true, displayDirty = true, paletteSettling = false;
  const PALETTE_FADE_K = 2.4;
  const fadeFace = (f) => ({
    lights: f.lights.map((c) => c.clone()),
    cream: new T.Color(f.cream), gold: new T.Color(f.gold), cold: new T.Color(f.cold),
    dark: new T.Color(f.dark), screen: new T.Color(f.screen), bulb: f.bulb.clone(),
  });
  const cloneFade = (p) => ({
    primary: p.primary.clone(), accent: p.accent.clone(),
    front: fadeFace(p.front), back: fadeFace(p.back),
  });
  const copyFace = (cur, to) => {
    for (let i = 0; i < cur.lights.length; i++) cur.lights[i].copy(to.lights[i]);
    cur.cream.copy(to.cream); cur.gold.copy(to.gold); cur.cold.copy(to.cold);
    cur.dark.copy(to.dark); cur.screen.copy(to.screen); cur.bulb.copy(to.bulb);
  };
  const copyFade = (cur, to) => {
    cur.primary.copy(to.primary); cur.accent.copy(to.accent);
    copyFace(cur.front, to.front); copyFace(cur.back, to.back);
  };
  const lerpFace = (cur, to, k) => {
    for (let i = 0; i < cur.lights.length; i++) cur.lights[i].lerp(to.lights[i], k);
    cur.cream.lerp(to.cream, k); cur.gold.lerp(to.gold, k); cur.cold.lerp(to.cold, k);
    cur.dark.lerp(to.dark, k); cur.screen.lerp(to.screen, k); cur.bulb.lerp(to.bulb, k);
  };
  const lerpFade = (cur, to, k) => {
    cur.primary.lerp(to.primary, k); cur.accent.lerp(to.accent, k);
    lerpFace(cur.front, to.front, k); lerpFace(cur.back, to.back, k);
  };
  const colorNear = (a, b, eps = 0.003) =>
    Math.abs(a.r - b.r) < eps && Math.abs(a.g - b.g) < eps && Math.abs(a.b - b.b) < eps;
  const faceNear = (a, b) =>
    colorNear(a.cream, b.cream) && colorNear(a.gold, b.gold) && colorNear(a.cold, b.cold) &&
    colorNear(a.dark, b.dark) && colorNear(a.screen, b.screen) && colorNear(a.bulb, b.bulb) &&
    a.lights.every((c, i) => colorNear(c, b.lights[i]));
  const fadeNear = (a, b) =>
    colorNear(a.primary, b.primary) && colorNear(a.accent, b.accent) &&
    faceNear(a.front, b.front) && faceNear(a.back, b.back);
  const hexFace = (f) => ({
    cream: '#' + f.cream.getHexString(), gold: '#' + f.gold.getHexString(),
    cold: '#' + f.cold.getHexString(), dark: '#' + f.dark.getHexString(),
    screen: '#' + f.screen.getHexString(),
  });
  const studio = { heat, intensity, coverLight: { value: new T.Vector4() } };
  const studioShader = `
    uniform float heat,intensity;
    uniform vec4 coverLight;
    vec3 studioTint(vec3 original, float gain) {
      return mix(original, coverLight.rgb * gain, coverLight.a);
    }
  `;
  // Portrait framing can see above the speaker wall during the low orbit.
  // Fade to the same colour on the wall and the ceiling, including the seam.
  const bg = new T.Mesh(
    new T.CylinderGeometry(10, 10, 30, 128),
    new T.ShaderMaterial({
      side: T.BackSide,
      uniforms: studio,
      vertexShader:
        'varying vec3 w;void main(){w=(modelMatrix*vec4(position,1.)).xyz;gl_Position=projectionMatrix*viewMatrix*vec4(w,1.);}',
      fragmentShader: `
varying vec3 w;${studioShader}
float outline(float r,float mid,float d){return 1.-smoothstep(.0,d,abs(r-mid));}
void main(){
vec3 ceiling=studioTint(vec3(.003,.007,.021),.014);
float h=max(0.,w.y);
if(h>=14.9){gl_FragColor=vec4(ceiling,1.);return;}
float a=atan(w.x,-w.z);
vec2 s=vec2(a*10.18591636,h/1.02);
vec2 uv=fract(s)-.5;
float l=length(uv),b=max(abs(uv.x),abs(uv.y));
float edge=outline(b,.459,.021)+outline(l,.32,.017)+.7*outline(l,.277,.019)+.7*outline(l,.12,.013);
float face=.85+.17*edge-.22*smoothstep(.45,.492,b)-.18*(1.-smoothstep(.12,.33,l))+.08*uv.y;
vec3 glow=studioTint(mix(vec3(.12,.33,.68),vec3(1.28,.425,.102),heat),1.05);
vec3 wall=vec3(.004,.014,.035)+vec3(.025,.048,.086)*exp(-h*.25)+vec3(.085,.086,.115)*exp(-.08*pow(h-6.,2.)-2.8*sin(a)*sin(a));
wall=studioTint(wall,.036+.085*exp(-h*.25)+.09*exp(-.08*(h-6.)*(h-6.)-2.8*sin(a)*sin(a)));
wall+=glow*intensity*(.66*exp(-h*.75)+.43*exp(-h*2.8)+3.5*exp(-h*21.));
wall*=mix(face,1.,.42+.58*smoothstep(3.,8.,h));
gl_FragColor=vec4(mix(wall,ceiling,smoothstep(8.,14.9,h)),1.);
}`.replace('pow(h-6.,2.)', '(h-6.)*(h-6.)'),
    }),
  );
  scene.add(bg);

  // Distinct fixed speaker stacks at two depths, inside the outer studio wall.
  // A single instanced draw, with per-cabinet driver size and edge trim.
  const stackLayout = [
    [-161, 7.1, 4, 1.22],
    [-136, 6.38, 3, 1.08],
    [-124, 8.51, 5, 1.05],
    [-95, 7.9, 3, 1.36],
    [-72, 6.9, 4, 1.15],
    [-54, 8.25, 3, 1.18],
    [-42, 6.4, 4, 1.04],
    [-27, 8.65, 2, 1.2],
    [9, 8.35, 3, 1.12],
    [31, 7.68, 3, 1.21],
    [47, 6.52, 4, 1.12],
    [61, 8.43, 5, 1.03],
    [86, 6.9, 3, 1.27],
    [109, 8.5, 4, 1.17],
    [123, 6.63, 4, 1.12],
    [141, 8.6, 3, 1.12],
    [153, 6.92, 3, 1.26],
    [179, 8.67, 2, 1.09],
  ];
  const stackCount = stackLayout.reduce((sum, row) => sum + row[2], 0);
  const stackShape = new T.BoxGeometry(1, 1, 0.84);
  const cabinetParams = new T.InstancedBufferAttribute(new Float32Array(stackCount * 3), 3);
  stackShape.setAttribute('cabinet', cabinetParams);
  const stackMat = new T.ShaderMaterial({
    uniforms: studio,
    vertexShader: `
 attribute vec3 cabinet;
 varying vec2 tc;
 varying vec3 info;
 varying float front,sideLit;
 void main(){
 tc=uv-.5;info=cabinet;
 front=step(.95,normal.z);sideLit=normal.y;
 gl_Position=projectionMatrix*modelViewMatrix*instanceMatrix*vec4(position,1.);
 }`,
    fragmentShader: `
 varying vec2 tc;varying vec3 info;varying float front,sideLit;
 ${studioShader}
 float band(float d,float radius,float w){return 1.-smoothstep(w,w+max(.001,fwidth(d)),abs(d-radius));}
 void main(){
 float rad=length(tc), edge=max(abs(tc.x),abs(tc.y));
 float cone=1.-smoothstep(.303,.32,rad);
 float bevel=band(edge,.474,.008)+.5*band(edge,.43,.004);
 float rim=band(rad,.355,.014)+band(rad,.316,.009)+band(rad,.133,.005);
 float screw=1.-smoothstep(.01,.021,length(abs(tc)-.401));
 float driver=.71-.38*cone+.34*rim+.13*bevel+.4*screw;
 driver+=.38*(1.-smoothstep(.025,.13,length(tc-vec2(-.025,.042))));
 driver+=.23*band(rad,.27,.038)*(.5-tc.y);
 float value=mix(.37+.18*bevel+.25*sideLit,driver,front);
 vec3 tint=studioTint(mix(vec3(.09,.165,.27),vec3(.34,.185,.15),heat),.34);
 vec3 body=vec3(.009,.017,.036)+tint*value*info.x*(.35+.65*intensity);
 vec3 lamp=studioTint(mix(vec3(.14,.52,.96),vec3(1.,.37,.055),heat),1.);
 float slit=band(tc.y,.446,.006)*(1.-smoothstep(.27,.285,abs(tc.x)));
 float pin=(1.-smoothstep(.012,.019,length(tc-vec2(.373,-.402))));
 body+=lamp*front*intensity*(slit*info.y*.51+pin*.66+info.z*.13*band(rad,.358,.006));
 gl_FragColor=vec4(body,1.);
 }`,
  });
  const stacks = new T.InstancedMesh(stackShape, stackMat, stackCount);
  const marker = new T.Object3D();
  let slot = 0;
  for (const [azimuth, radius, count, width] of stackLayout) {
    const yaw = (azimuth * Math.PI) / 180;
    for (let row = 0; row < count; row++) {
      marker.position.set(radius * Math.sin(yaw), width * (row + 0.5), -radius * Math.cos(yaw));
      marker.rotation.y = -yaw;
      marker.scale.set(width * 0.99, width * 0.983, width);
      marker.updateMatrix();
      stacks.setMatrixAt(slot, marker.matrix);
      cabinetParams.setXYZ(
        slot,
        (radius > 8 ? 0.21 : 0.32) * (1 - 0.075 * row),
        row === count - 1 ? 1 : 0,
        row === 1 ? 1 : 0,
      );
      slot++;
    }
  }
  scene.add(stacks);

  const floor = new T.Mesh(
    new T.PlaneGeometry(60, 60),
    new T.ShaderMaterial({
      uniforms: { ...studio, ...rig.uniforms },
      vertexShader:
        'varying vec3 w;void main(){w=(modelMatrix*vec4(position,1.)).xyz;gl_Position=projectionMatrix*viewMatrix*vec4(w,1.);}',
      fragmentShader: `varying vec3 w;${studioShader}
 ${stagePools}
 void main(){
 float r=length(w.xz);
 vec2 cell=w.xz*180.;
 float grain=fract(52.982*fract(dot(floor(cell),vec2(.06711056,.00583715))));
 grain=mix(grain,.5,smoothstep(.6,2.2,length(fwidth(cell))));
 vec3 col=studioTint(mix(vec3(.066,.129,.208),vec3(.34,.151,.071),heat),.32);
 float falloff=.019+.14*smoothstep(1.45,3.35,r)+.74*exp(-.95*abs(10.-r));
 gl_FragColor=vec4(vec3(.002,.004,.011)+(col*falloff*intensity+poolLight(w))*(.74+grain*.44),1.);
 }`,
    }),
  );
  floor.rotation.x = -Math.PI / 2;
  floor.position.y = -0.015;
  scene.add(floor);
  let seed = 14;
  function rand() {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  }
  const dust = new T.BufferGeometry(),
    pos = [];
  for (let i = 0; i < 680; i++) pos.push(rand() * 12 - 6, rand() * 6 - 0.3, rand() * 6 - 3);
  dust.setAttribute('position', new T.Float32BufferAttribute(pos, 3));
  let motes = new T.Points(
    dust,
    new T.PointsMaterial({
      color: 0x87bdff,
      size: 0.006,
      transparent: true,
      opacity: 0.52,
      depthWrite: false,
      blending: T.AdditiveBlending,
    }),
  );
  scene.add(motes);

  // 透明背景：跳过影棚圆柱墙面、音箱阵列与地面这层铺满画面的环境背景，
  // 保留电视/机身模型、桌面灯、光晕、尘埃与屏幕歌词前景。开关变化只改标志，
  // 由下一帧渲染统一切换清屏方式与对象可见性；暂停时 needsFrame 也会驱动重绘。
  let transparencyDirty = false;
  let transparencyView = null;
  // 直播舞台外层 .lyrics-view 也挂一份透明标记：只在真实歌词舞台（存在 .lyrics-view
  // 祖先）且舞台激活（is-on）时生效，设置面板预览没有该祖先，只影响预览外框自身。
  function syncTransparencyView(on) {
    const view = main.parentElement ? main.parentElement.closest('.lyrics-view') : null;
    if (view !== transparencyView) {
      if (transparencyView) transparencyView.classList.remove('is-lyric-transparent');
      transparencyView = view;
    }
    if (view) view.classList.toggle('is-lyric-transparent', on && main.classList.contains('is-on'));
  }
  function syncTransparency() {
    const on = isLyricEffectTransparent('signal');
    main.classList.toggle('is-lyric-transparent', on);
    syncTransparencyView(on);
    bg.visible = !on;
    stacks.visible = !on;
    floor.visible = !on;
    return on;
  }
  syncTransparency();
  const offTransparency = onLyricEffectTransparency((id) => {
    if (id !== 'signal') return;
    syncTransparency();
    transparencyDirty = true;
  });

  const screens = [];
  // 换句时舞台上有 4 块歌词屏 + 主屏，每块还要更新"上一句"纹理。过去 10 张
  // 大画布会在同一帧重绘并上传，造成每次换句一次 70ms+ 的掉帧。把主画布重绘
  // 和历史纹理刷新分帧做完，画质、纹理分辨率与 MSAA 均保持不变。
  // 每帧只允许向 GPU 上传一块大歌词画布（主画布重绘或历史纹理二选一）。
  // 主画面与历史画面全部同帧上传，是换句时 GPU 尖峰的主要来源。
  const paintBudget = { texture: 1 };
  let warm = false;
  const tvCool = { cream: '#ddf9ff', gold: '#ffcc21', cold: '#38c5ff', dark: '#04132a', screen: '#0b3562' };
  const tvWarm = { cream: '#fff3cb', gold: '#ffac18', cold: '#ff7030', dark: '#210911', screen: '#451807' };
  const clamp = (x) => Math.min(1, Math.max(0, x)),
    smooth = (x) => clamp(x) ** 2 * (3 - 2 * clamp(x));

  let tileFrame = 0;
  const glassTime = { value: 0 },
    boot = { value: 1 };
  function crtGlass(map, heroTiles = null) {
    const mat = new T.MeshBasicMaterial({ map });
    mat.fx = { value: new T.Vector4() };
    mat.handoff = { value: new T.Vector2() };
    mat.singing = { value: new T.Vector2() };
    mat.progress = { value: new T.Vector3(-1, -1, 0) };
    mat.ink = { value: new T.Color() };
    mat.style = { value: new T.Vector4(0, 0, 1, 0) };
    mat.faceX = new T.Vector3();
    mat.faceY = new T.Vector3();
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.signalFX = mat.fx;
      shader.uniforms.handoff = mat.handoff;
      shader.uniforms.singing = mat.singing;
      if (heroTiles) {
        for (let i = 0; i < 4; i++) {
          shader.uniforms['heroMain' + i] = { value: heroTiles.main[i] };
          shader.uniforms['heroPrev' + i] = { value: heroTiles.history[i] };
        }
        shader.uniforms.previousMap = { value: heroTiles.history[0] };
      } else {
        shader.uniforms.previousMap = { value: mat.history ?? map };
      }
      shader.uniforms.lyricWipe = mat.progress;
      shader.uniforms.ink = mat.ink;
      shader.uniforms.glitchStyle = mat.style;
      shader.uniforms.faceX = { value: mat.faceX };
      shader.uniforms.faceY = { value: mat.faceY };
      shader.uniforms.glassTime = glassTime;
      shader.uniforms.boot = boot;
      shader.vertexShader =
        'uniform vec3 faceX,faceY;varying vec3 gleamN;varying vec3 gleamV;\n' +
        shader.vertexShader.replace(
          '#include <project_vertex>',
          '#include <project_vertex>\n vec2 uvq=uv-.5;gleamN=normalMatrix*(cross(faceY,faceX)+faceX*uvq.x*.36+faceY*uvq.y*.33);gleamV=-mvPosition.xyz;',
        );
      const tileDefs = heroTiles
        ? 'uniform sampler2D heroMain0,heroMain1,heroMain2,heroMain3,heroPrev0,heroPrev1,heroPrev2,heroPrev3;\n' +
          'vec4 signalHero(sampler2D a,sampler2D b,sampler2D c,sampler2D d,vec2 uv,vec2 dx,vec2 dy){\n' +
          ' vec2 suv=clamp(uv,0.0,1.0); vec2 h=suv*2.0; vec2 idx=min(floor(h),vec2(1.0));\n' +
          ' vec2 luv=clamp(h-idx,0.0,1.0); vec2 gdx=dx*2.0; vec2 gdy=dy*2.0;\n' +
          ' vec4 ca=textureGrad(a,luv,gdx,gdy), cb=textureGrad(b,luv,gdx,gdy), cc=textureGrad(c,luv,gdx,gdy), cd=textureGrad(d,luv,gdx,gdy);\n' +
          ' vec4 top=mix(ca,cb,step(.5,idx.x)), bot=mix(cc,cd,step(.5,idx.x));\n' +
          ' return mix(top,bot,step(.5,idx.y));\n' +
          '}\n' +
          '#define signalMain(uv,dx,dy) signalHero(heroMain0,heroMain1,heroMain2,heroMain3,uv,dx,dy)\n' +
          '#define signalPrev(uv,dx,dy) signalHero(heroPrev0,heroPrev1,heroPrev2,heroPrev3,uv,dx,dy)\n'
        : '#define signalMain(uv,dx,dy) textureGrad(map,uv,dx,dy)\n' +
          '#define signalPrev(uv,dx,dy) textureGrad(previousMap,uv,dx,dy)\n';
      shader.fragmentShader =
        tileDefs +
        'uniform float glassTime,boot;uniform vec3 lyricWipe,ink; varying vec3 gleamN;varying vec3 gleamV;\n' +
        'uniform vec4 signalFX,glitchStyle;uniform vec2 handoff,singing;uniform sampler2D previousMap;\n' +
        shader.fragmentShader.replace('#include <map_fragment>', crtSample).replace(
          '#include <opaque_fragment>',
          `
 vec3 norm=normalize(gleamN);
 vec3 eye=normalize(gleamV);
 vec3 refl=reflect(-eye,norm);
 vec2 q=vMapUv-.5;
 float edge=dot(q,q);
 float pxPerScan=fwidth(vMapUv.y)*80.;
 float linescan=cos(502.654825*vMapUv.y)*(1.-smoothstep(.21,.57,pxPerScan));
 outgoingLight*=.82-.14*linescan;
 float f=1.-abs(dot(eye,norm));
 float strip=abs(refl.y+.23*refl.x-.53);
 float lightBar=.12*exp(-strip*31.)+.032*exp(-strip*4.);
 float tube=1.-smoothstep(.0,.023,abs(refl.y-.43-.21*refl.x));
 float scan=exp(-55.*abs(fract(vMapUv.y-glassTime*.38)-.5));
 outgoingLight*=1.-.49*edge+.05*scan;
 if(boot<1.){
 float tubeOpen=1.-smoothstep(.0,.014,abs(q.y)-boot*boot*.54);
 outgoingLight=outgoingLight*tubeOpen+vec3(.67,.89,1.)*exp(-abs(q.y)*140.)*(1.-boot)*3.;
 }
 outgoingLight+=vec3(.72,.86,1.)*(.007+.068*f*f+lightBar+.031*tube+.065*edge*edge);
 #include <opaque_fragment>`,
        );
    };
    // All CRT materials share the same onBeforeCompile() source text. Without
    // a distinct cache key the hero material reuses a side screen's compiled
    // program (one whole-screen texture) and stretches only tile 0 over the
    // big TV. Keep the tiled hero shader in its own program cache bucket.
    mat.customProgramCacheKey = () =>
      heroTiles ? 'zilux-signal-hero-tiles-1' : 'zilux-signal-crt-single-1';
    return mat;
  }

  function sideRound(g, x, y, w, h, r) {
    g.beginPath();
    g.moveTo(x + r, y);
    g.arcTo(x + w, y, x + w, y + h, r);
    g.arcTo(x + w, y + h, x, y + h, r);
    g.arcTo(x, y + h, x, y, r);
    g.arcTo(x, y, x + w, y, r);
    g.closePath();
  }
  function sideBurst(g, cx, cy, count, outer, inner, rot = 0) {
    g.beginPath();
    for (let i = 0; i < count * 2; i++) {
      const a = rot + (i * Math.PI) / count;
      const rr = i % 2 ? inner : outer;
      const x = cx + Math.cos(a) * rr;
      const y = cy + Math.sin(a) * rr;
      if (i === 0) g.moveTo(x, y);
      else g.lineTo(x, y);
    }
    g.closePath();
  }
  // Small non-lyric sets get their own rotating line-up of broadcast idents:
  // test cards, hazard stripes, mix tapes, mascots, barcodes, radar sweeps,
  // comic bursts, LED meters, scopes, standby cards and star badges.
  function paintSide(g, no, ticks, colors, index, number) {
    const { cream, gold, cold, dark, screen } = colors;
    const T = ticks;
    const n = Math.abs(no);
    const F = '"Yu Gothic","Microsoft YaHei","Noto Sans JP",Impact,sans-serif';
    g.save();
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillStyle = dark;
    g.fillRect(0, 0, 512, 400);
    if (number) {
      // Station ident: bold slanted number block over a dark ticker.
      g.fillStyle = gold;
      g.beginPath();
      g.moveTo(0, 0);
      g.lineTo(286, 0);
      g.lineTo(196, 300);
      g.lineTo(0, 300);
      g.closePath();
      g.fill();
      g.save();
      g.globalAlpha = 0.14;
      g.fillStyle = dark;
      for (let i = -2; i < 8; i++) {
        const yy = i * 52 + ((T * 5) % 52);
        g.beginPath();
        g.moveTo(0, yy);
        g.lineTo(300, yy - 76);
        g.lineTo(300, yy - 56);
        g.lineTo(0, yy + 20);
        g.closePath();
        g.fill();
      }
      g.restore();
      g.textAlign = 'left';
      g.font = 'italic 900 196px Impact,sans-serif';
      g.fillStyle = dark;
      g.fillText(String(index + 1).padStart(2, '0'), 22, 168);
      g.fillStyle = dark;
      g.fillRect(0, 300, 512, 100);
      g.fillStyle = gold;
      g.fillRect(0, 294, 512, 8);
      g.fillStyle = cream;
      g.font = 'italic 900 74px Impact,sans-serif';
      g.fillText('ON AIR', 24, 352);
      g.fillStyle = T % 10 < 6 ? gold : cold;
      g.beginPath();
      g.arc(444, 350, 20, 0, Math.PI * 2);
      g.fill();
      g.fillStyle = cream;
      g.font = '700 20px "Microsoft YaHei",sans-serif';
      g.fillText('ZILUX2 TV · CH ' + String(index + 1).padStart(2, '0'), 302, 32);
      g.restore();
      return;
    }
    // Channel-surf the small sets: every ~7 s a screen flips to its next
    // ident, staggered by channel number so the wall never switches in unison.
    const baseV = (((n * 5 + 3) % 12) + 12) % 12;
    const v = (baseV + Math.floor((T + ((n * 29) % 84)) / 84)) % 12;
    if (v === 0) {
      // Type poster: oversized slanted headline with offset stroke layers.
      const words = ['放送中', '深夜便', '電波良好', 'NO SIGNAL', 'ZERO', 'お届け中'];
      const word = words[n % words.length];
      const bob = Math.sin(T * 0.5) * 4;
      g.save();
      g.translate(256, 196);
      g.rotate(-0.08);
      g.globalAlpha = 0.2;
      g.fillStyle = gold;
      for (let i = -5; i < 6; i++) g.fillRect(-380, i * 58 + ((T * 6) % 58), 760, 22);
      g.globalAlpha = 1;
      let fs = 138;
      g.font = `italic 900 ${fs}px ${F}`;
      const mw = g.measureText(word).width;
      if (mw > 430) {
        fs = (fs * 430) / mw;
        g.font = `italic 900 ${fs}px ${F}`;
      }
      g.lineJoin = 'round';
      g.strokeStyle = cold;
      g.lineWidth = 18;
      g.strokeText(word, 12, 12 + bob);
      g.fillStyle = dark;
      g.fillText(word, 12, 12 + bob);
      g.strokeStyle = cream;
      g.lineWidth = 7;
      g.strokeText(word, -3, bob);
      g.fillStyle = gold;
      g.fillText(word, -3, bob);
      g.restore();
      g.fillStyle = cream;
      g.fillRect(0, 0, 512, 34);
      g.fillStyle = dark;
      g.font = 'italic 900 23px Impact,sans-serif';
      g.fillText('ZILUX2 BROADCAST', 256, 18);
      g.fillStyle = cold;
      g.fillRect(0, 358, 512, 42);
      g.save();
      g.beginPath();
      g.rect(0, 358, 512, 42);
      g.clip();
      g.fillStyle = dark;
      g.font = '700 22px "Microsoft YaHei",sans-serif';
      const msg = '◆ 深夜放送 ◆ SIGNAL ONLINE ◆ 请勿转台 ◆ ';
      const off = (T * 10) % 640;
      g.fillText(msg + msg, 320 - off, 380);
      g.restore();
    } else if (v === 1) {
      // Test card: bars, crosshair and a rolling scan band.
      const bars = [cream, gold, cold, cream, dark, gold, cold];
      for (let i = 0; i < 7; i++) {
        g.fillStyle = bars[i];
        g.fillRect((i * 512) / 7, 0, 512 / 7 + 1, 246);
      }
      g.fillStyle = dark;
      g.fillRect(0, 246, 512, 154);
      g.strokeStyle = cream;
      g.lineWidth = 8;
      g.beginPath();
      g.arc(256, 152, 92, 0, Math.PI * 2);
      g.moveTo(256, 58);
      g.lineTo(256, 288);
      g.moveTo(104, 152);
      g.lineTo(408, 152);
      g.stroke();
      g.fillStyle = cold;
      g.fillRect(148, 266, 216, 36);
      g.fillStyle = dark;
      g.font = 'italic 900 26px Impact,sans-serif';
      g.fillText('TV TEST / 検査', 256, 285);
      g.fillStyle = 'rgba(255,255,255,.2)';
      const roll = ((T * 14) % 470) - 30;
      g.fillRect(0, roll, 512, 12);
      g.strokeStyle = cream;
      g.lineWidth = 4;
      g.strokeRect(18, 18, 476, 364);
      g.fillStyle = gold;
      g.font = '700 20px "Microsoft YaHei",sans-serif';
      g.fillText('CH ' + String(10 + n).padStart(2, '0') + '  //  SIGNAL OK', 256, 338);
    } else if (v === 2) {
      // Hazard chevrons sliding behind a bold NEXT band.
      g.save();
      g.beginPath();
      g.rect(0, 0, 512, 400);
      g.clip();
      g.globalAlpha = 0.34;
      g.fillStyle = gold;
      const shift = (T * 7) % 64;
      for (let i = -8; i < 20; i++) {
        const x = i * 64 + shift;
        g.beginPath();
        g.moveTo(x, 0);
        g.lineTo(x + 34, 0);
        g.lineTo(x + 34 - 300, 400);
        g.lineTo(x - 300, 400);
        g.closePath();
        g.fill();
      }
      g.restore();
      g.fillStyle = dark;
      g.fillRect(0, 128, 512, 144);
      g.fillStyle = cream;
      g.fillRect(0, 128, 512, 6);
      g.fillRect(0, 266, 512, 6);
      const words = ['NEXT ▶', 'つづく', 'STAY TUNED', '次へ→'];
      const word = words[n % words.length];
      let fs = 76;
      g.font = `italic 900 ${fs}px ${F}`;
      const ww = g.measureText(word).width;
      if (ww > 400) {
        fs = (fs * 400) / ww;
        g.font = `italic 900 ${fs}px ${F}`;
      }
      g.fillStyle = cream;
      g.fillText(word, 256 + Math.sin(T * 0.8) * 6, 202);
      for (let i = 0; i < 5; i++) {
        g.fillStyle = i === Math.floor(T * 0.5) % 5 ? gold : cold;
        g.fillRect(216 + i * 20, 300, 12, 12);
      }
      g.fillStyle = cold;
      g.font = '700 20px "Microsoft YaHei",sans-serif';
      g.fillText('COMING UP · 放送予定', 256, 350);
    } else if (v === 3) {
      // Cassette tape with turning reels.
      g.globalAlpha = 0.35;
      g.fillStyle = screen;
      for (let r = 0; r < 11; r++) {
        for (let c = 0; c < 18; c++) {
          g.beginPath();
          g.arc(18 + c * 28, 20 + r * 36, 5, 0, Math.PI * 2);
          g.fill();
        }
      }
      g.globalAlpha = 1;
      g.strokeStyle = cream;
      g.lineWidth = 10;
      sideRound(g, 60, 72, 392, 232, 26);
      g.stroke();
      g.fillStyle = gold;
      sideRound(g, 92, 100, 328, 86, 10);
      g.fill();
      g.fillStyle = dark;
      g.font = 'italic 900 40px Impact,sans-serif';
      g.fillText('MIX TAPE', 256, 128);
      g.font = '700 20px "Microsoft YaHei",sans-serif';
      g.fillText('SIDE A  ·  ' + String(n).padStart(3, '0'), 256, 164);
      for (const cx of [166, 346]) {
        g.strokeStyle = cream;
        g.lineWidth = 6;
        g.beginPath();
        g.arc(cx, 250, 34, 0, Math.PI * 2);
        g.stroke();
        g.save();
        g.translate(cx, 250);
        g.rotate((T * 0.35 * (cx < 256 ? 1 : -1)));
        g.fillStyle = cream;
        for (let i = 0; i < 3; i++) {
          g.rotate((Math.PI * 2) / 3);
          g.fillRect(-4, -26, 8, 18);
        }
        g.beginPath();
        g.arc(0, 0, 8, 0, Math.PI * 2);
        g.fill();
        g.restore();
      }
      g.strokeStyle = cold;
      g.lineWidth = 5;
      sideRound(g, 216, 230, 80, 48, 10);
      g.stroke();
      g.fillStyle = cold;
      g.font = 'italic 900 22px Impact,sans-serif';
      g.fillText('PLAY ▶  012', 256, 350);
    } else if (v === 4) {
      // Winking retro-TV mascot over a halftone backdrop.
      g.globalAlpha = 0.24;
      g.fillStyle = gold;
      for (let r = 0; r < 8; r++) {
        for (let c = 0; c < 10; c++) {
          g.beginPath();
          g.arc(20 + c * 26, 22 + r * 24, 6, 0, Math.PI * 2);
          g.fill();
        }
      }
      g.globalAlpha = 1;
      const bob = Math.sin(T * 0.4) * 3;
      g.strokeStyle = cream;
      g.lineWidth = 8;
      g.beginPath();
      g.moveTo(232, 118 + bob);
      g.lineTo(192, 62 + bob);
      g.moveTo(282, 118 + bob);
      g.lineTo(322, 58 + bob);
      g.stroke();
      g.fillStyle = gold;
      g.beginPath();
      g.arc(192, 62 + bob, 10, 0, Math.PI * 2);
      g.arc(322, 58 + bob, 10, 0, Math.PI * 2);
      g.fill();
      g.fillStyle = cold;
      sideRound(g, 116, 116 + bob, 280, 196, 30);
      g.fill();
      g.fillStyle = dark;
      sideRound(g, 136, 136 + bob, 240, 156, 22);
      g.fill();
      g.fillStyle = cream;
      g.beginPath();
      g.arc(206, 196 + bob, 17, 0, Math.PI * 2);
      g.fill();
      if (T % 16 < 3) {
        g.fillRect(280, 197 + bob, 40, 8);
      } else {
        g.fillStyle = cold;
        g.beginPath();
        g.arc(300, 196 + bob, 17, 0, Math.PI * 2);
        g.fill();
        g.fillStyle = cream;
        g.beginPath();
        g.arc(300, 196 + bob, 8, 0, Math.PI * 2);
        g.fill();
      }
      g.strokeStyle = gold;
      g.lineWidth = 8;
      g.lineCap = 'round';
      g.beginPath();
      g.arc(256, 232 + bob, 46, 0.15 * Math.PI, 0.85 * Math.PI);
      g.stroke();
      g.lineCap = 'butt';
      g.fillStyle = cream;
      g.fillRect(184, 312 + bob, 22, 26);
      g.fillRect(306, 312 + bob, 22, 26);
      g.fillStyle = gold;
      g.fillRect(0, 354, 512, 46);
      g.fillStyle = dark;
      g.font = 'italic 900 24px Impact,sans-serif';
      g.fillText('KEEP WATCHING!!  //  TV-KUN', 256, 378, 470);
    } else if (v === 5) {
      // Sticker specimen card with barcode and a wobbling badge.
      g.save();
      g.translate(256, 200);
      g.rotate(-0.05 + Math.sin(T * 0.3) * 0.02);
      g.fillStyle = cream;
      sideRound(g, -196, -142, 392, 292, 18);
      g.fill();
      g.fillStyle = gold;
      g.fillRect(-196, -142, 392, 62);
      g.fillStyle = dark;
      g.font = 'italic 900 44px Impact,sans-serif';
      g.fillText('SIGNAL TAG', 0, -110);
      g.font = '700 22px "Microsoft YaHei",sans-serif';
      g.fillText('频道 ' + String(n).padStart(3, '0') + ' · SPECIMEN', 0, -56);
      let seed = n * 13 + 7;
      let x = -152;
      g.fillStyle = dark;
      while (x < 148) {
        seed = (seed * 37 + 11) % 97;
        const bw = 2 + (seed % 4);
        if (seed % 3) g.fillRect(x, -26, bw, 96);
        x += bw + 3;
      }
      g.font = '700 20px Impact,sans-serif';
      g.fillText('0 0 2 6 0 9 7 4 0 1', 0, 88);
      g.fillStyle = gold;
      g.fillRect(-196, 110, 392, 40);
      g.fillStyle = dark;
      g.font = 'italic 900 24px Impact,sans-serif';
      g.fillText('★  CERTIFIED LOUD  ★', 0, 131);
      g.save();
      g.translate(146, -136);
      g.rotate(0.35 + Math.sin(T * 0.3) * 0.08);
      g.fillStyle = cold;
      sideBurst(g, 0, 0, 12, 48, 23, 0);
      g.fill();
      g.fillStyle = dark;
      g.font = 'italic 900 24px Impact,sans-serif';
      g.fillText('ON!', 0, 1);
      g.restore();
      g.restore();
    } else if (v === 6) {
      // Radar sweep / lock-on target.
      const cx = 256,
        cy = 190;
      g.strokeStyle = cold;
      for (const [rr, ww, aa] of [
        [52, 5, 0.9],
        [94, 3, 0.55],
        [136, 3, 0.55],
      ]) {
        g.globalAlpha = aa;
        g.lineWidth = ww;
        g.beginPath();
        g.arc(cx, cy, rr, 0, Math.PI * 2);
        g.stroke();
      }
      g.globalAlpha = 1;
      g.lineWidth = 3;
      g.beginPath();
      g.moveTo(cx - 154, cy);
      g.lineTo(cx + 154, cy);
      g.moveTo(cx, cy - 154);
      g.lineTo(cx, cy + 154);
      g.stroke();
      g.save();
      g.translate(cx, cy);
      g.rotate(T * 0.22);
      g.globalAlpha = 0.22;
      g.fillStyle = cold;
      g.beginPath();
      g.moveTo(0, 0);
      g.arc(0, 0, 138, -0.55, 0);
      g.closePath();
      g.fill();
      g.globalAlpha = 1;
      g.strokeStyle = cream;
      g.lineWidth = 5;
      g.beginPath();
      g.moveTo(0, 0);
      g.lineTo(138, 0);
      g.stroke();
      g.restore();
      const blips = [
        [90, -52],
        [-68, 44],
        [30, 102],
        [-110, -20],
      ];
      for (let i = 0; i < blips.length; i++) {
        const p = (T * 0.5 + i) % 4;
        if (p < 2.4) {
          g.globalAlpha = Math.max(0, 1 - p / 2.4);
          g.fillStyle = i % 2 ? gold : cream;
          g.beginPath();
          g.arc(cx + blips[i][0], cy + blips[i][1], 8, 0, Math.PI * 2);
          g.fill();
        }
      }
      g.globalAlpha = 1;
      g.fillStyle = gold;
      g.fillRect(0, 0, 512, 34);
      g.fillStyle = dark;
      g.font = 'italic 900 22px Impact,sans-serif';
      g.fillText('TRACKING // 追尾中', 256, 18);
      g.fillStyle = cream;
      g.font = 'italic 900 22px Impact,sans-serif';
      g.fillText('LOCK ON  ' + (T % 2 ? '●' : '○'), 256, 374);
    } else if (v === 7) {
      // Comic sunburst with a badge.
      g.save();
      g.translate(256, 196);
      g.rotate(T * 0.06);
      for (let i = 0; i < 18; i++) {
        g.fillStyle = i % 2 ? gold : cold;
        g.globalAlpha = i % 2 ? 0.85 : 0.32;
        g.beginPath();
        g.moveTo(0, 0);
        g.arc(0, 0, 330, (i * Math.PI) / 9, ((i + 0.55) * Math.PI) / 9);
        g.closePath();
        g.fill();
      }
      g.globalAlpha = 1;
      g.restore();
      g.fillStyle = dark;
      for (let i = 0; i < 16; i++) {
        const a = (i * Math.PI) / 8 + T * 0.03;
        g.beginPath();
        g.arc(256 + Math.cos(a) * 176, 196 + Math.sin(a) * 176, 12 + (i % 3) * 6, 0, Math.PI * 2);
        g.fill();
      }
      g.save();
      g.translate(256, 196);
      g.rotate(-0.12 + Math.sin(T * 0.25) * 0.04);
      g.fillStyle = dark;
      sideRound(g, -128, -74, 256, 148, 26);
      g.fill();
      g.strokeStyle = cream;
      g.lineWidth = 9;
      sideRound(g, -128, -74, 256, 148, 26);
      g.stroke();
      g.fillStyle = cream;
      g.font = `italic 900 90px ${F}`;
      g.fillText(['BZ!', 'GO!', '!?', '押!'][n % 4], 0, 4);
      g.restore();
      g.fillStyle = cold;
      g.fillRect(0, 0, 512, 28);
      g.fillStyle = dark;
      g.font = '700 18px "Microsoft YaHei",sans-serif';
      g.fillText('超・刺激放送 / SUPER SIGNAL', 256, 15);
    } else if (v === 8) {
      // Segmented LED equalizer.
      g.fillStyle = cream;
      g.fillRect(28, 54, 456, 4);
      for (let i = 0; i < 22; i++) {
        const env = 0.5 + 0.5 * Math.sin(i * 1.9 + T * 0.55) * Math.sin(i * 0.37 + T * 0.31);
        const h = 26 + 250 * Math.pow(env, 1.35);
        const segs = Math.floor(h / 23);
        const x = 36 + i * 20;
        for (let s = 0; s < segs; s++) {
          g.fillStyle = s > 9 ? cream : s > 5 ? gold : cold;
          g.fillRect(x, 332 - s * 23, 14, 16);
        }
      }
      g.fillStyle = gold;
      g.fillRect(30, 342, 452, 4);
      g.font = 'italic 900 24px Impact,sans-serif';
      g.fillStyle = gold;
      g.fillText('AUDIO // LEVEL', 256, 26);
      g.fillStyle = cold;
      g.font = '700 18px "Microsoft YaHei",sans-serif';
      g.fillText('LO', 20, 365);
      g.fillText('HI', 490, 365);
    } else if (v === 9) {
      // Dual-trace oscilloscope with grid.
      g.strokeStyle = cold;
      g.globalAlpha = 0.22;
      g.lineWidth = 1.5;
      for (let x = 32; x <= 480; x += 32) {
        g.beginPath();
        g.moveTo(x, 64);
        g.lineTo(x, 336);
        g.stroke();
      }
      for (let y = 70; y <= 330; y += 32) {
        g.beginPath();
        g.moveTo(24, y);
        g.lineTo(488, y);
        g.stroke();
      }
      g.globalAlpha = 1;
      const wave = (freq, spd, amp, phase) => {
        g.beginPath();
        for (let x = 28; x <= 484; x += 8) {
          const u = (x - 28) / 456;
          const env = Math.sin(u * Math.PI);
          const y = 200 + Math.sin(u * freq - T * spd + phase) * amp * env * (0.55 + 0.45 * Math.sin(u * 5.2 + T * 0.4));
          if (x === 28) g.moveTo(x, y);
          else g.lineTo(x, y);
        }
        g.stroke();
      };
      g.lineJoin = 'round';
      g.lineCap = 'round';
      g.strokeStyle = gold;
      g.globalAlpha = 0.35;
      g.lineWidth = 14;
      wave(16, 1.3, 80, 0);
      g.globalAlpha = 1;
      g.strokeStyle = cream;
      g.lineWidth = 6;
      wave(16, 1.3, 80, 0);
      g.strokeStyle = cold;
      g.lineWidth = 3;
      wave(24, 1.7, 34, 1.2);
      g.lineCap = 'butt';
      g.fillStyle = gold;
      g.fillRect(0, 0, 512, 32);
      g.fillStyle = dark;
      g.font = 'italic 900 20px Impact,sans-serif';
      g.fillText('SCOPE // WAVE IN', 256, 16);
      g.fillStyle = cream;
      g.font = '700 20px "Microsoft YaHei",sans-serif';
      g.fillText('≈  ' + String(n).padStart(3, '0') + '  ≈', 256, 364);
    } else if (v === 10) {
      // Please stand by: bouncing dots over a loading meter.
      g.strokeStyle = gold;
      g.lineWidth = 8;
      sideRound(g, 48, 64, 416, 214, 30);
      g.stroke();
      g.fillStyle = gold;
      g.beginPath();
      g.arc(108, 122, 12, 0, Math.PI * 2);
      g.fill();
      g.fillStyle = cream;
      g.font = 'italic 900 44px Impact,sans-serif';
      g.fillText('PLEASE STAND BY', 256, 122, 360);
      g.font = '700 24px "Microsoft YaHei",sans-serif';
      g.fillText('少々お待ちください', 256, 172);
      for (let i = 0; i < 3; i++) {
        const b = Math.max(0, Math.sin(T * 0.55 - i * 0.8));
        g.fillStyle = i === 1 ? gold : cold;
        g.beginPath();
        g.arc(206 + i * 50, 232 - b * 18, 12, 0, Math.PI * 2);
        g.fill();
      }
      g.strokeStyle = cream;
      g.lineWidth = 5;
      sideRound(g, 86, 316, 340, 28, 14);
      g.stroke();
      const p = Math.max(22, (T * 5) % 320);
      g.fillStyle = cold;
      sideRound(g, 93, 323, p, 14, 7);
      g.fill();
      g.fillStyle = cream;
      g.font = 'italic 900 18px Impact,sans-serif';
      g.fillText('TUNING CHANNEL ...', 256, 368);
    } else {
      // Starburst badge with orbiting pixels.
      for (let i = 0; i < 9; i++) {
        for (let j = 0; j < 2; j++) {
          if ((i + j) % 2 === 0) {
            g.fillStyle = j ? gold : cold;
            g.fillRect(i * 26, j * 24, 26, 24);
            g.fillRect(486 - i * 26, 352 - j * 24, 26, 24);
          }
        }
      }
      g.save();
      g.translate(256, 196);
      g.rotate(T * 0.09);
      g.fillStyle = gold;
      sideBurst(g, 0, 0, 12, 172, 76, 0);
      g.fill();
      g.fillStyle = dark;
      sideBurst(g, 0, 0, 12, 114, 52, 0);
      g.fill();
      g.fillStyle = cream;
      sideBurst(g, 0, 0, 12, 88, 40, 0);
      g.fill();
      g.fillStyle = dark;
      g.font = 'italic 900 30px Impact,sans-serif';
      g.fillText('GO!', 0, 2);
      g.restore();
      for (let i = 0; i < 6; i++) {
        const a = T * 0.12 + i * 1.05;
        g.save();
        g.translate(256 + Math.cos(a) * 204, 196 + Math.sin(a) * 148);
        g.rotate(a);
        g.fillStyle = i % 2 ? cold : cream;
        g.fillRect(-8, -8, 16, 16);
        g.restore();
      }
    }
    g.restore();
  }
  // ---- 歌词电视随机背景（海报 / 封面 / 故障拼贴） -------------------------
  const lyricBackdrops = [
    'glow', 'sunburst', 'hazard', 'paper', 'mixtape', 'grid', 'barcode',
    'ink', 'echoType', 'street', 'night', 'glitch', 'heartbeat',
  ];
  const lyricHash = (a, b = 0, c = 0) => {
    let h = Math.imul((a | 0) ^ 0x9e3779b9, 0x85ebca6b) ^
      Math.imul(((b | 0) + 0x7f4a7c15) | 0, 0xc2b2ae35) ^
      Math.imul(((c | 0) + 0x165667b1) | 0, 0x27d4eb2f);
    h ^= h >>> 15; h = Math.imul(h, 0x2c1b3c6d); h ^= h >>> 12;
    h = Math.imul(h, 0x297a2d39); h ^= h >>> 15;
    return (h >>> 0) / 4294967296;
  };
  const lyricRgba = (hex, a) => {
    let c = String(hex || '#ffffff').replace('#', '');
    if (c.length === 3) c = c.split('').map((ch) => ch + ch).join('');
    const n = parseInt(c.slice(0, 6), 16);
    if (!Number.isFinite(n)) return 'rgba(255,255,255,' + a + ')';
    return 'rgba(' + ((n >> 16) & 255) + ',' + ((n >> 8) & 255) + ',' + (n & 255) + ',' + a + ')';
  };
  const lyricRound = (g, x, y, w, h, r) => {
    g.beginPath();
    g.moveTo(x + r, y);
    g.arcTo(x + w, y, x + w, y + h, r);
    g.arcTo(x + w, y + h, x, y + h, r);
    g.arcTo(x, y + h, x, y, r);
    g.arcTo(x, y, x + w, y, r);
    g.closePath();
  };
  const lyricBurst = (g, cx, cy, count, outer, inner, rot = 0) => {
    g.beginPath();
    for (let i = 0; i < count * 2; i++) {
      const a = rot + (i * Math.PI) / count;
      const rr = i % 2 ? inner : outer;
      const x = cx + Math.cos(a) * rr, y = cy + Math.sin(a) * rr;
      if (i === 0) g.moveTo(x, y); else g.lineTo(x, y);
    }
    g.closePath();
  };
  function lyricBackdropIndex(cue, no, override) {
    if (Number.isFinite(override) && override >= 0) {
      return Math.floor(override) % lyricBackdrops.length;
    }
    const start = Math.round(cue.start || 0);
    const text =
      String(cue.rows?.[0]?.text ?? '') + String(cue.rows?.[1]?.text ?? '') +
      (cue.tiles || []).map((t) => String(t.text ?? '')).join('');
    let pool = null;
    // 先按歌词意象给一组契合的氛围，再在这组里随机；不命中就完全随机。
    if (/[夜月星梦空云]/.test(text)) pool = ['night', 'grid', 'sunburst', 'ink'];
    if (/[光闪亮燃火阳照耀]/.test(text)) pool = ['sunburst', 'glitch', 'street', 'echoType'];
    if (/[心爱恋吻抱喜欢]/.test(text)) pool = ['heartbeat', 'sunburst', 'echoType'];
    if (/[电波信号失真噪频率]/.test(text)) pool = ['glitch', 'barcode', 'hazard', 'grid'];
    if (pool && lyricHash(no * 131 + 7, start, 0x51ed) < 0.66) {
      return lyricBackdrops.indexOf(pool[Math.floor(lyricHash(no * 37 + 3, start, 0x9e37) * pool.length) % pool.length]);
    }
    return Math.floor(lyricHash(no * 2654435761, start, 0x7f4a7c15) * lyricBackdrops.length) % lyricBackdrops.length;
  }
  function paintLyricBackdrop(g, index, cue, no, hero, tile, colors) {
    const { cream, gold, cold, dark, screen } = colors;
    const T = lyricBackdrops[index];
    const seedA = Math.round(cue.start || 0) + no * 977;
    const rnd = (k) => lyricHash(seedA, no * 131 + k * 17, k * 7919);
    const lyricText = hero
      ? String(cue.rows[0]?.text ?? '') + String(cue.rows[1]?.text ?? '')
      : String(cue.tiles?.[tile]?.text ?? '');
    if (T === 'glow') {
      const gr = g.createRadialGradient(256, 185, 0, 256, 190, 320);
      gr.addColorStop(0, screen); gr.addColorStop(0.62, dark); gr.addColorStop(1, '#010315');
      g.fillStyle = gr; g.fillRect(0, 0, 512, 400);
      const band = g.createRadialGradient(256, 210, 20, 256, 210, 285);
      band.addColorStop(0, lyricRgba(cold, 0.16)); band.addColorStop(0.55, lyricRgba(cold, 0.04));
      band.addColorStop(1, lyricRgba(cold, 0));
      g.fillStyle = band; g.fillRect(0, 0, 512, 400);
      return { ink: cream, sub: gold, accent: cold, wipe: gold, vignette: 1, shadow: null };
    }
    if (T === 'sunburst') {
      const bg = g.createLinearGradient(0, 0, 0, 400);
      bg.addColorStop(0, '#130a2a'); bg.addColorStop(0.55, '#2a0b3a'); bg.addColorStop(1, '#0a0820');
      g.fillStyle = bg; g.fillRect(0, 0, 512, 400);
      g.save(); g.beginPath(); g.rect(0, 0, 512, 400); g.clip();
      const rot = rnd(1) * Math.PI * 2;
      for (let i = 0; i < 20; i++) {
        const a0 = rot + (i * Math.PI) / 10, a1 = a0 + Math.PI / 20;
        g.beginPath(); g.moveTo(256, 440); g.arc(256, 440, 680, a0, a1); g.closePath();
        g.fillStyle = i % 2 ? lyricRgba(gold, 0.2) : lyricRgba('#ff4d9a', 0.13); g.fill();
      }
      const sx = 424, sy = 58, sr = 84;
      const sun = g.createLinearGradient(0, sy - sr, 0, sy + sr);
      sun.addColorStop(0, '#ffe770'); sun.addColorStop(0.5, '#ff9a3c'); sun.addColorStop(1, '#ff3d81');
      g.fillStyle = sun; g.beginPath(); g.arc(sx, sy, sr, 0, Math.PI * 2); g.fill();
      g.fillStyle = '#1a0a2c';
      for (let k = 0; k < 5; k++) g.fillRect(sx - sr - 4, sy + 16 + k * 15, sr * 2 + 8, 3 + k * 1.3);
      g.fillStyle = 'rgba(7,4,18,.78)';
      g.beginPath(); g.moveTo(0, 372);
      let xx = 0;
      while (xx < 512) {
        const bw = 18 + Math.floor(rnd(40 + xx) * 28);
        const bh = 14 + Math.floor(rnd(80 + xx) * 34);
        g.lineTo(xx, 372 - bh); g.lineTo(xx + bw, 372 - bh); g.lineTo(xx + bw, 372);
        xx += bw + 4;
      }
      g.lineTo(512, 400); g.lineTo(0, 400); g.closePath(); g.fill();
      g.restore();
      return { ink: '#fff7e0', sub: '#ffd23f', accent: '#ff5c9a', wipe: '#ffbb3f', vignette: 0.75, shadow: 'rgba(8,3,18,.8)' };
    }
    if (T === 'hazard') {
      g.fillStyle = '#0a0a0d'; g.fillRect(0, 0, 512, 400);
      g.save(); g.beginPath(); g.rect(0, 0, 512, 42); g.rect(0, 358, 512, 42); g.clip();
      g.fillStyle = '#f2c51d'; g.fillRect(0, 0, 512, 400);
      g.fillStyle = '#0a0a0d';
      for (let x = -60; x < 580; x += 34) {
        for (const y of [0, 358]) {
          g.beginPath(); g.moveTo(x, y + 42); g.lineTo(x + 17, y + 42); g.lineTo(x + 17 + 42, y); g.lineTo(x + 42, y); g.closePath(); g.fill();
        }
      }
      g.restore();
      g.fillStyle = '#111118'; g.fillRect(22, 52, 468, 296);
      g.strokeStyle = lyricRgba('#f2c51d', 0.55); g.lineWidth = 2; g.strokeRect(30, 60, 452, 280);
      g.strokeStyle = lyricRgba('#f2c51d', 0.9); g.lineWidth = 4;
      for (const [cx, cy, dx, dy] of [[30, 60, 1, 1], [482, 60, -1, 1], [30, 340, 1, -1], [482, 340, -1, -1]]) {
        g.beginPath(); g.moveTo(cx + dx * 26, cy); g.lineTo(cx, cy); g.lineTo(cx, cy + dy * 26); g.stroke();
      }
      g.fillStyle = lyricRgba('#f2c51d', 0.16); g.fillRect(0, 42, 12, 316); g.fillRect(500, 42, 12, 316);
      g.fillStyle = lyricRgba('#ff5a36', 0.5); g.fillRect(34, 64, 92, 5);
      return { ink: '#fff7d6', sub: '#f2c51d', accent: '#ff5a36', wipe: '#f2c51d', vignette: 0.85, shadow: 'rgba(0,0,0,.7)' };
    }
    if (T === 'paper') {
      const bg = g.createLinearGradient(0, 0, 512, 400);
      bg.addColorStop(0, '#d9cba8'); bg.addColorStop(0.5, '#c9b68c'); bg.addColorStop(1, '#9c8763');
      g.fillStyle = bg; g.fillRect(0, 0, 512, 400);
      g.fillStyle = 'rgba(27,26,36,.30)';
      for (let y = 18; y < 150; y += 14) {
        for (let x = 290; x < 520; x += 14) {
          const d = Math.max(0, 1 - Math.hypot(x - 470, y - 20) / 220);
          if (d > 0.15) { g.beginPath(); g.arc(x, y, 0.6 + 4.6 * d, 0, 6.283); g.fill(); }
        }
      }
      g.fillStyle = '#e3352b'; g.beginPath(); g.arc(26, 32, 92, 0, 6.283); g.fill();
      g.strokeStyle = '#e3352b'; g.lineWidth = 5; g.beginPath(); g.arc(26, 32, 108, 0, 6.283); g.stroke();
      g.save(); g.translate(0, 326);
      g.fillStyle = '#15141c'; g.beginPath(); g.moveTo(0, 74); g.lineTo(196, 74); g.lineTo(122, 0); g.lineTo(0, 0); g.closePath(); g.fill();
      g.fillStyle = '#e3352b'; g.beginPath(); g.moveTo(206, 74); g.lineTo(238, 74); g.lineTo(164, 0); g.lineTo(132, 0); g.closePath(); g.fill();
      g.restore();
      g.strokeStyle = '#15141c'; g.lineWidth = 3; g.beginPath(); g.moveTo(0, 352); g.lineTo(512, 304); g.stroke();
      g.fillStyle = 'rgba(21,20,28,.55)';
      g.fillRect(392, 352, 60, 8); g.fillRect(392, 366, 38, 8); g.fillRect(450, 366, 20, 8);
      return { ink: '#14131b', sub: '#7d1d16', accent: '#e3352b', wipe: '#e3352b', vignette: 0.12, shadow: null };
    }
    if (T === 'mixtape') {
      const bg = g.createLinearGradient(0, 0, 512, 400);
      bg.addColorStop(0, '#2a1408'); bg.addColorStop(0.55, '#171026'); bg.addColorStop(1, '#070b18');
      g.fillStyle = bg; g.fillRect(0, 0, 512, 400);
      g.save(); g.translate(256, 205); g.rotate(-0.085);
      lyricRound(g, -224, -132, 448, 264, 20); g.fillStyle = 'rgba(0,0,0,.32)'; g.fill();
      g.strokeStyle = lyricRgba(gold, 0.55); g.lineWidth = 4; lyricRound(g, -224, -132, 448, 264, 20); g.stroke();
      g.fillStyle = lyricRgba(gold, 0.18); g.fillRect(-224, 36, 448, 84);
      g.fillStyle = lyricRgba(cream, 0.10); g.fillRect(-224, -132, 448, 46);
      for (const rx of [-118, 118]) {
        g.strokeStyle = lyricRgba(cold, 0.30); g.lineWidth = 6;
        g.beginPath(); g.arc(rx, -88, 34, 0, 6.283); g.stroke();
        g.lineWidth = 3; g.beginPath(); g.arc(rx, -88, 12, 0, 6.283); g.stroke();
        for (let s = 0; s < 3; s++) {
          const a = s * 2.094 + rnd(rx + s);
          g.beginPath(); g.moveTo(rx + Math.cos(a) * 14, -88 + Math.sin(a) * 14);
          g.lineTo(rx + Math.cos(a) * 32, -88 + Math.sin(a) * 32); g.stroke();
        }
      }
      g.fillStyle = lyricRgba(dark, 0.8);
      for (const hx of [-70, 70]) { g.beginPath(); g.arc(hx, 88, 7, 0, 6.283); g.fill(); }
      g.restore();
      g.fillStyle = lyricRgba(cream, 0.05);
      g.beginPath(); g.moveTo(0, 42); g.lineTo(512, 6); g.lineTo(512, 34); g.lineTo(0, 70); g.closePath(); g.fill();
      return { ink: '#fff3d6', sub: '#ffbf3f', accent: '#ff7a45', wipe: '#ffb03a', vignette: 0.7, shadow: 'rgba(6,4,10,.75)' };
    }
    if (T === 'grid') {
      const bg = g.createLinearGradient(0, 0, 0, 400);
      bg.addColorStop(0, '#0a0620'); bg.addColorStop(0.55, '#1b0730'); bg.addColorStop(1, '#07172b');
      g.fillStyle = bg; g.fillRect(0, 0, 512, 400);
      const glow = g.createLinearGradient(0, 168, 0, 262);
      glow.addColorStop(0, 'rgba(255,61,154,0)'); glow.addColorStop(0.55, 'rgba(255,61,154,.32)');
      glow.addColorStop(0.75, 'rgba(49,200,255,.26)'); glow.addColorStop(1, 'rgba(49,200,255,0)');
      g.fillStyle = glow; g.fillRect(0, 160, 512, 110);
      g.save(); g.beginPath(); g.rect(0, 218, 512, 182); g.clip();
      g.strokeStyle = lyricRgba('#ff4d9a', 0.55); g.lineWidth = 1.5;
      for (let i = -12; i <= 12; i++) {
        g.beginPath(); g.moveTo(256 + i * 10, 218); g.lineTo(256 + i * 72, 400); g.stroke();
      }
      for (let j = 0; j < 7; j++) {
        const yy = 218 + Math.pow(j / 6, 1.8) * 182;
        g.beginPath(); g.moveTo(0, yy); g.lineTo(512, yy); g.stroke();
      }
      g.restore();
      const ring = g.createLinearGradient(0, 40, 0, 190);
      ring.addColorStop(0, '#31c8ff'); ring.addColorStop(1, '#ff4d9a');
      g.strokeStyle = ring; g.lineWidth = 6; g.globalAlpha = 0.55;
      g.beginPath(); g.arc(256, 122, 76, 0, 6.283); g.stroke();
      g.lineWidth = 2; g.beginPath(); g.arc(256, 122, 92, 0, 6.283); g.stroke();
      g.globalAlpha = 1;
      const panel = g.createLinearGradient(0, 66, 0, 352);
      panel.addColorStop(0, 'rgba(7,5,22,0)'); panel.addColorStop(0.28, 'rgba(7,5,22,.5)');
      panel.addColorStop(0.72, 'rgba(7,5,22,.5)'); panel.addColorStop(1, 'rgba(7,5,22,0)');
      g.fillStyle = panel; g.fillRect(0, 56, 512, 300);
      return { ink: '#f4fbff', sub: '#ff5ca8', accent: '#31e0d0', wipe: '#ff5ca8', vignette: 0.7, shadow: 'rgba(4,2,16,.8)' };
    }
    if (T === 'barcode') {
      const bg = g.createLinearGradient(0, 0, 512, 400);
      bg.addColorStop(0, '#061a2b'); bg.addColorStop(0.55, '#0a2436'); bg.addColorStop(1, '#05101c');
      g.fillStyle = bg; g.fillRect(0, 0, 512, 400);
      g.strokeStyle = lyricRgba(cold, 0.09); g.lineWidth = 1;
      for (let x = 0; x <= 512; x += 32) { g.beginPath(); g.moveTo(x, 0); g.lineTo(x, 400); g.stroke(); }
      for (let y = 0; y <= 400; y += 32) { g.beginPath(); g.moveTo(0, y); g.lineTo(512, y); g.stroke(); }
      g.fillStyle = lyricRgba(cold, 0.13);
      g.beginPath(); g.moveTo(0, 310); g.lineTo(512, 128); g.lineTo(512, 196); g.lineTo(0, 378); g.closePath(); g.fill();
      // 条形码标签块
      g.fillStyle = lyricRgba(cream, 0.06); g.fillRect(388, 66, 104, 300);
      g.fillStyle = lyricRgba(cream, 0.6);
      let bx = 398;
      while (bx < 480) {
        const bw = 1 + Math.floor(rnd(bx) * 4);
        if (rnd(bx + 50) > 0.34) g.fillRect(bx, 84, bw, 150);
        bx += bw + 2 + Math.floor(rnd(bx + 9) * 2);
      }
      g.fillStyle = lyricRgba(cream, 0.5);
      for (let i = 0; i < 12; i++) g.fillRect(396 + i * 7, 246 + (i % 3) * 8, 3, 2 + (i % 2) * 6);
      g.strokeStyle = lyricRgba(gold, 0.65); g.lineWidth = 2;
      for (const [cx, cy] of [[40, 46], [40, 356]]) {
        g.beginPath(); g.arc(cx, cy, 12, 0, 6.283); g.stroke();
        g.beginPath(); g.moveTo(cx - 20, cy); g.lineTo(cx + 20, cy); g.moveTo(cx, cy - 20); g.lineTo(cx, cy + 20); g.stroke();
      }
      g.strokeStyle = lyricRgba(cold, 0.35); g.lineWidth = 2; g.strokeRect(20, 20, 472, 360);
      g.fillStyle = lyricRgba(gold, 0.55); g.fillRect(24, 30, 54, 5); g.fillRect(24, 44, 34, 3);
      return { ink: '#f2fbff', sub: '#63d8ff', accent: '#ffc83d', wipe: '#63d8ff', vignette: 0.7, shadow: 'rgba(2,8,16,.75)' };
    }
    if (T === 'ink') {
      const bg = g.createRadialGradient(256, 196, 20, 256, 200, 340);
      bg.addColorStop(0, '#1a1621'); bg.addColorStop(0.6, '#0d0b12'); bg.addColorStop(1, '#050508');
      g.fillStyle = bg; g.fillRect(0, 0, 512, 400);
      g.save(); g.lineCap = 'round';
      g.strokeStyle = lyricRgba(cream, 0.15); g.lineWidth = 52;
      g.beginPath(); g.moveTo(48, 336); g.bezierCurveTo(150, 118, 330, 322, 470, 78); g.stroke();
      g.strokeStyle = lyricRgba(cold, 0.36); g.lineWidth = 9;
      g.beginPath(); g.moveTo(86, 360); g.bezierCurveTo(190, 152, 322, 352, 478, 116); g.stroke();
      g.strokeStyle = lyricRgba(gold, 0.25); g.lineWidth = 5;
      g.beginPath(); g.moveTo(60, 300); g.bezierCurveTo(160, 96, 318, 288, 452, 62); g.stroke();
      g.fillStyle = lyricRgba(cream, 0.2);
      for (let i = 0; i < 14; i++) {
        const rr = 1 + rnd(300 + i) * 5;
        g.beginPath(); g.arc(60 + rnd(400 + i) * 400, 80 + rnd(500 + i) * 270, rr, 0, 6.283); g.fill();
      }
      g.restore();
      // 朱红印章
      g.save(); g.translate(452, 330); g.rotate(0.06);
      g.fillStyle = '#c92f2a'; lyricRound(g, -24, -24, 48, 48, 6); g.fill();
      g.strokeStyle = '#f6e6d2'; g.lineWidth = 2; lyricRound(g, -18, -18, 36, 36, 3); g.stroke();
      g.fillStyle = '#f6e6d2'; g.font = 'bold 26px "Yu Gothic","Microsoft YaHei",sans-serif';
      g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('真', 0, 1);
      g.restore();
      return { ink: '#f7f0e0', sub: '#ffd166', accent: '#d13a30', wipe: '#ffd166', vignette: 0.75, shadow: 'rgba(0,0,0,.65)' };
    }
    if (T === 'echoType') {
      const bg = g.createLinearGradient(0, 0, 512, 400);
      bg.addColorStop(0, '#19062a'); bg.addColorStop(0.5, '#071226'); bg.addColorStop(1, '#2b0a24');
      g.fillStyle = bg; g.fillRect(0, 0, 512, 400);
      const glyph = (lyricText.replace(/\s+/g, '') || '失真').slice(0, 4);
      g.save(); g.font = 'italic 900 150px ' + (cue.font || 'Impact');
      g.textAlign = 'center'; g.textBaseline = 'middle'; g.lineJoin = 'round';
      for (let row = 0; row < 5; row++) {
        const yy = 30 + row * 88;
        for (let col = 0; col < 3; col++) {
          g.save();
          g.translate(78 + col * 178 + (row % 2 ? 64 : 0), yy);
          g.rotate((row % 2 ? -1 : 1) * 0.085);
          g.globalAlpha = 0.11 + 0.045 * ((row + col) % 3);
          g.strokeStyle = (row + col) % 2 ? gold : cold;
          g.lineWidth = 2.2; g.strokeText(glyph, 0, 0, 230);
          g.restore();
        }
      }
      g.restore();
      const panel = g.createLinearGradient(0, 62, 0, 356);
      panel.addColorStop(0, 'rgba(5,7,20,0)'); panel.addColorStop(0.25, 'rgba(5,7,20,.52)');
      panel.addColorStop(0.75, 'rgba(5,7,20,.52)'); panel.addColorStop(1, 'rgba(5,7,20,0)');
      g.fillStyle = panel; g.fillRect(0, 52, 512, 310);
      g.fillStyle = lyricRgba(gold, 0.55); g.fillRect(36, 30, 86, 4); g.fillRect(390, 370, 86, 4);
      return { ink: '#fff8ea', sub: '#ffd23f', accent: '#31c8ff', wipe: '#ffd23f', vignette: 0.65, shadow: 'rgba(0,0,0,.6)' };
    }
    if (T === 'street') {
      g.fillStyle = '#0b0b12'; g.fillRect(0, 0, 512, 400);
      g.save();
      // 斜切大色块
      g.fillStyle = '#ff3d81'; g.beginPath(); g.moveTo(0, 0); g.lineTo(246, 0); g.lineTo(118, 400); g.lineTo(0, 400); g.closePath(); g.fill();
      g.fillStyle = '#ffb62e'; g.beginPath(); g.moveTo(246, 0); g.lineTo(292, 0); g.lineTo(164, 400); g.lineTo(118, 400); g.closePath(); g.fill();
      g.fillStyle = '#196b8f'; g.beginPath(); g.moveTo(332, 0); g.lineTo(512, 0); g.lineTo(512, 152); g.lineTo(356, 152); g.closePath(); g.fill();
      g.fillStyle = '#221a3d'; g.beginPath(); g.moveTo(382, 248); g.lineTo(512, 200); g.lineTo(512, 400); g.lineTo(270, 400); g.closePath(); g.fill();
      // 黑白棋盘格
      g.save(); g.translate(356, 300); g.rotate(-0.22);
      for (let j = 0; j < 6; j++) for (let i = 0; i < 12; i++) {
        g.fillStyle = (i + j) % 2 ? 'rgba(255,225,77,.82)' : 'rgba(10,10,16,.85)';
        g.fillRect(-90 + i * 22, j * 22, 22, 22);
      }
      g.restore();
      // 中央深色斜带，保证文字可读
      g.fillStyle = 'rgba(6,6,16,.62)';
      g.beginPath(); g.moveTo(36, 70); g.lineTo(476, 34); g.lineTo(488, 340); g.lineTo(24, 360); g.closePath(); g.fill();
      g.restore();
      g.strokeStyle = 'rgba(255,255,255,.25)'; g.lineWidth = 2;
      g.beginPath(); g.moveTo(46, 88); g.lineTo(452, 58); g.stroke();
      g.fillStyle = '#0b0b12'; lyricRound(g, 396, 64, 86, 30, 4); g.fill();
      g.fillStyle = '#ffe14d'; g.fillRect(402, 71, 58, 5); g.fillRect(402, 81, 36, 4);
      return { ink: '#ffffff', sub: '#ffe14d', accent: '#ff3d81', wipe: '#ffe14d', vignette: 0.55, shadow: 'rgba(0,0,0,.7)' };
    }
    if (T === 'night') {
      const bg = g.createLinearGradient(0, 0, 0, 400);
      bg.addColorStop(0, '#050b1e'); bg.addColorStop(0.55, '#0d1b3e'); bg.addColorStop(1, '#1c2757');
      g.fillStyle = bg; g.fillRect(0, 0, 512, 400);
      for (let i = 0; i < 80; i++) {
        const x = rnd(600 + i) * 512, y = rnd(700 + i) * 400, rr = 0.6 + rnd(800 + i) * 1.6;
        g.fillStyle = lyricRgba('#eaf4ff', 0.25 + rnd(900 + i) * 0.6);
        g.beginPath(); g.arc(x, y, rr, 0, 6.283); g.fill();
      }
      // 月牙（奇偶填充）
      const mx = 418, my = 82, mr = 58;
      g.save(); g.beginPath(); g.arc(mx, my, mr, 0, Math.PI * 2); g.arc(mx - 20, my - 7, mr * 0.86, 0, Math.PI * 2, true);
      const mg = g.createLinearGradient(0, my - mr, 0, my + mr);
      mg.addColorStop(0, '#fff4c7'); mg.addColorStop(1, '#ffc65c');
      g.fillStyle = mg; g.fill('evenodd'); g.restore();
      g.fillStyle = 'rgba(220,235,255,.08)';
      lyricRound(g, -30, 122, 280, 28, 14); g.fill();
      lyricRound(g, 240, 172, 310, 24, 12); g.fill();
      lyricRound(g, 30, 286, 300, 26, 13); g.fill();
      g.strokeStyle = lyricRgba('#cfe8ff', 0.65); g.lineWidth = 2;
      g.beginPath(); g.moveTo(64, 74); g.lineTo(148, 52); g.stroke();
      g.fillStyle = '#cfe8ff'; g.beginPath(); g.arc(64, 74, 3, 0, 6.283); g.fill();
      g.fillStyle = 'rgba(5,8,22,.6)';
      g.beginPath(); g.moveTo(0, 374);
      let xx = 0;
      while (xx < 512) { const bw = 24 + Math.floor(rnd(1000 + xx) * 34); const bh = 12 + Math.floor(rnd(1200 + xx) * 26); g.lineTo(xx, 374 - bh); g.lineTo(xx + bw, 374 - bh); g.lineTo(xx + bw, 374); xx += bw + 3; }
      g.lineTo(512, 400); g.lineTo(0, 400); g.closePath(); g.fill();
      return { ink: '#eef6ff', sub: '#a8d8ff', accent: '#ffd166', wipe: '#a8d8ff', vignette: 0.7, shadow: 'rgba(2,6,20,.8)' };
    }
    if (T === 'glitch') {
      g.fillStyle = '#07070b'; g.fillRect(0, 0, 512, 400);
      const burst = (color, dx, dy, alpha) => {
        g.save(); g.translate(256 + dx, 198 + dy); g.rotate(0.12 + rnd(2) * 0.4);
        g.fillStyle = lyricRgba(color, alpha);
        lyricBurst(g, 0, 0, 9, 172, 72, rnd(3) * 6.283); g.fill(); g.restore();
      };
      burst('#ff2e5b', -11, 5, 0.5); burst('#2ee6ff', 11, -4, 0.5); burst('#ffe94d', 0, 0, 0.13);
      // 横向错位色带 / 像素条
      const bands = [[26, 10, '#ff2e5b', 0.55], [70, 5, '#2ee6ff', 0.5], [112, 14, '#ffe94d', 0.28], [302, 8, '#2ee6ff', 0.5], [340, 15, '#ff2e5b', 0.45], [378, 6, '#ffe94d', 0.5]];
      for (const [y, h, col, a] of bands) {
        const x0 = rnd(40 + y) * 190, w = 140 + rnd(60 + y) * 240;
        g.fillStyle = lyricRgba(col, a); g.fillRect(x0, y, w, h);
        g.fillStyle = lyricRgba(col, a * 0.5); g.fillRect(512 - x0 - w * 0.6, y + h + 3, w * 0.6, Math.max(2, h * 0.35));
      }
      // 杂讯块
      for (let i = 0; i < 16; i++) {
        const x = rnd(130 + i) * 480, y = rnd(160 + i) * 384;
        const w = 8 + rnd(190 + i) * 34, h = 3 + rnd(220 + i) * 6;
        g.fillStyle = lyricRgba(i % 2 ? '#ffffff' : cold, 0.1 + rnd(240 + i) * 0.22);
        g.fillRect(x, y, w, h);
      }
      const panel = g.createLinearGradient(0, 60, 0, 360);
      panel.addColorStop(0, 'rgba(4,4,10,0)'); panel.addColorStop(0.25, 'rgba(4,4,10,.58)');
      panel.addColorStop(0.75, 'rgba(4,4,10,.58)'); panel.addColorStop(1, 'rgba(4,4,10,0)');
      g.fillStyle = panel; g.fillRect(0, 50, 512, 312);
      return { ink: '#ffffff', sub: '#ffe94d', accent: '#ff2e5b', wipe: '#2ee6ff', vignette: 0.6, shadow: 'rgba(0,0,0,.65)' };
    }
    if (T === 'heartbeat') {
      const bg = g.createLinearGradient(0, 0, 512, 400);
      bg.addColorStop(0, '#240814'); bg.addColorStop(0.55, '#3b0d22'); bg.addColorStop(1, '#12050d');
      g.fillStyle = bg; g.fillRect(0, 0, 512, 400);
      g.fillStyle = lyricRgba('#ff8fb1', 0.16);
      for (let y = 16; y < 400; y += 22) for (let x = 16; x < 512; x += 22) { g.beginPath(); g.arc(x, y, 1.4, 0, 6.283); g.fill(); }
      // 大爱心轮廓
      g.save(); g.translate(256, 186); g.scale(1.12, 1.12);
      g.strokeStyle = lyricRgba('#ff6b9d', 0.35); g.lineWidth = 4;
      g.beginPath(); g.moveTo(0, 64);
      g.bezierCurveTo(-96, -6, -154, 44, -70, 104); g.bezierCurveTo(-30, 130, 0, 154, 0, 176);
      g.bezierCurveTo(0, 154, 30, 130, 70, 104); g.bezierCurveTo(154, 44, 96, -6, 0, 64); g.closePath(); g.stroke();
      g.restore();
      // 心电曲线
      const ecgY = 304;
      g.save(); g.lineJoin = 'round'; g.lineCap = 'round';
      g.strokeStyle = lyricRgba('#ff5c8a', 0.3); g.lineWidth = 8;
      g.beginPath(); g.moveTo(0, ecgY); g.lineTo(130, ecgY); g.lineTo(152, ecgY - 12); g.lineTo(170, ecgY + 14);
      g.lineTo(188, ecgY - 56); g.lineTo(208, ecgY + 38); g.lineTo(226, ecgY - 14); g.lineTo(246, ecgY);
      g.lineTo(330, ecgY); g.lineTo(350, ecgY - 10); g.lineTo(368, ecgY + 12); g.lineTo(384, ecgY - 44);
      g.lineTo(402, ecgY + 30); g.lineTo(418, ecgY - 10); g.lineTo(438, ecgY); g.lineTo(512, ecgY); g.stroke();
      g.strokeStyle = '#ffb3c9'; g.lineWidth = 3; g.shadowColor = '#ff4d7f'; g.shadowBlur = 14; g.stroke();
      g.restore();
      g.fillStyle = lyricRgba('#ff6b9d', 0.25); g.fillRect(32, 30, 120, 4); g.fillRect(360, 372, 120, 4);
      return { ink: '#fff2f5', sub: '#ff8fb1', accent: '#ff3d7f', wipe: '#ff8fb1', vignette: 0.7, shadow: 'rgba(20,3,10,.75)' };
    }
    // 兜底（不应到达）
    g.fillStyle = dark; g.fillRect(0, 0, 512, 400);
    return { ink: cream, sub: gold, accent: cold, wipe: gold, vignette: 1, shadow: null };
  }
  function crt(no) {
    const tile = [101, 2, 4, 5].indexOf(no),
      hero = no === 300,
      lyric = tile >= 0 || hero;
    let c, g, map, mat, history = null;
    let heroFull = null, heroHistFull = null, heroFullCtx = null, heroHistCtx = null;
    let heroMainTiles = null, heroHistTiles = null;
    if (hero) {
      // hero 大屏原稿按 1024×800 绘制，但拆成 2×2 的四张 512×400 纹理，
      // 逐帧拷贝并上传，避免单帧整张 1024×800 上传顶出 30ms 的 GPU 尖峰。
      heroFull = canvas(1024, 800);
      // 原稿留在 CPU 内存里绘制；Tile 画布仍由 GPU 承载，逐块上传。
      heroFullCtx = heroFull.getContext('2d', { willReadFrequently: true });
      heroHistFull = canvas(1024, 800);
      heroHistCtx = heroHistFull.getContext('2d', { willReadFrequently: true });
      const mkTile = () => {
        const cv = canvas(512, 400);
        const tx = new T.CanvasTexture(cv);
        tx.flipY = false;
        tx.colorSpace = T.SRGBColorSpace;
        tx.anisotropy = 4;
        return { cv, ctx: cv.getContext('2d'), tex: tx };
      };
      heroMainTiles = [mkTile(), mkTile(), mkTile(), mkTile()];
      heroHistTiles = [mkTile(), mkTile(), mkTile(), mkTile()];
      c = heroFull;
      g = heroFullCtx;
      map = heroMainTiles[0].tex;
      mat = crtGlass(map, {
        main: heroMainTiles.map((x) => x.tex),
        history: heroHistTiles.map((x) => x.tex),
      });
      mat.history = heroHistTiles[0].tex;
    } else {
      c = canvas(lyric ? 512 : 256, lyric ? 400 : 200);
      g = c.getContext('2d');
      map = new T.CanvasTexture(c);
      map.flipY = false;
      map.colorSpace = T.SRGBColorSpace;
      if (!lyric) {
        // Small side screens animate at a lower cadence; skip mipmaps so each
        // repaint only uploads one level and does not stall the frame.
        map.generateMipmaps = false;
        map.minFilter = T.LinearFilter;
        map.anisotropy = 1;
        g.scale(0.5, 0.5);
      } else {
        map.anisotropy = 4;
      }
      mat = crtGlass(map);
      // The previous cue is a second static texture, never a per-frame
      // canvas copy. Repaint from the score on seeks and palette changes.
      history = lyric ? canvas(c.width, c.height) : null;
      if (history) {
        mat.history = new T.CanvasTexture(history);
        mat.history.flipY = false;
        mat.history.colorSpace = T.SRGBColorSpace;
      }
    }
    let old = -1, lastColors = null,
      lastCue = null, lastBackdrop = null, lastPaintAt = 0;
    // pending: 等待重绘主画布的任务。
    // pendingHistory: 等待上传的历史纹理（upload=true 时位图已从主画布拷好）。
    let pending = null, pendingHistory = null;
    const heroMainQueue = [], heroHistQueue = [];
    const rows = [];
    const number = no === 1 || no === 202;
    const sidePhase = (((no * 0.6180339887) % 1) + 1) % 1;
    function follow(row, p, channel, reduced) {
      const count = row?.length - 1;
      let cursor = p >= 1 ? 2 : -1, energy = 0;
      if (count > 0 && p > 0 && p < 1) {
        const at = p * count;
        const i = Math.min(count - 1, Math.floor(at));
        cursor = row[i] + (row[i + 1] - row[i]) * (at - i);
        if (!reduced) energy = Math.sin(Math.PI * (at - i));
      }
      mat.progress.value.setComponent(channel, cursor);
      mat.singing.value.setComponent(channel, energy);
    }
    function update(frame) {
      const { index, cue, time: t, progress } = frame;
      const colors = displayFace ?? (warm ? tvWarm : tvCool);
      const backdrop = lyric ? frame.backdrop : undefined;
      const now = performance.now();
      if (hero) {
        const structural = old !== 0 || lastCue !== cue || lastBackdrop !== backdrop;
        const queueBusy = heroMainQueue.length > 0 || heroHistQueue.length > 0;
        if (structural) {
          pending = { cue, index, colors, backdrop };
        } else if (!pending && !queueBusy && lastColors !== colors && now - lastPaintAt >= 240) {
          pending = { cue, index, colors, backdrop };
        }
        if (!queueBusy && pending) {
          const job = pending;
          pending = null;
          // 换句时先把上一句的完成稿快照到历史源画布，再覆盖主原稿。
          const fresh = old === 0 && frame.previous &&
            (job.cue !== lastCue || job.backdrop !== lastBackdrop);
          if (fresh) {
            heroHistCtx.save();
            heroHistCtx.setTransform(1, 0, 0, 1, 0, 0);
            heroHistCtx.globalCompositeOperation = 'copy';
            heroHistCtx.drawImage(heroFull, 0, 0);
            heroHistCtx.restore();
            for (let i = 0; i < 4; i++) {
              heroHistQueue.push({ tile: heroHistTiles[i], src: heroHistFull, col: i % 2, row: i >> 1 });
            }
            mat.lastPrevious = frame.previous;
            mat.previousColors = job.colors;
            mat.lastBackdrop = job.backdrop;
          }
          old = 0;
          lastColors = job.colors;
          lastCue = job.cue;
          lastBackdrop = job.backdrop;
          rows.length = 0;
          paint(heroFullCtx, job.cue, job.index, 0, job.colors, rows, job.backdrop);
          for (let i = 0; i < 4; i++) {
            heroMainQueue.push({ tile: heroMainTiles[i], src: heroFull, col: i % 2, row: i >> 1 });
          }
          lastPaintAt = now;
          // 这一帧留给全尺寸原稿的 2D 绘制，不上传，也不让别的屏幕抢上传。
          paintBudget.texture = 0;
        } else if (!queueBusy && !pending && old === 0 && frame.previous) {
          const previousChanged = mat.lastPrevious !== frame.previous;
          const historyColorChanged =
            mat.previousColors !== colors || mat.lastBackdrop !== backdrop;
          if (previousChanged || (historyColorChanged && !paletteSettling)) {
            paint(heroHistCtx, frame.previous, index - 1, 0, colors, null, backdrop);
            for (let i = 0; i < 4; i++) {
              heroHistQueue.push({ tile: heroHistTiles[i], src: heroHistFull, col: i % 2, row: i >> 1 });
            }
            mat.lastPrevious = frame.previous;
            mat.previousColors = colors;
            mat.lastBackdrop = backdrop;
            paintBudget.texture = 0;
          }
        }
        // 逐帧上传：先主画布四块，再历史画布四块。
        if (paintBudget.texture > 0) {
          const queue = heroMainQueue.length ? heroMainQueue : heroHistQueue;
          if (queue.length) {
            const job = queue.shift();
            job.tile.ctx.save();
            job.tile.ctx.setTransform(1, 0, 0, 1, 0, 0);
            job.tile.ctx.globalCompositeOperation = 'copy';
            job.tile.ctx.drawImage(job.src, job.col * 512, job.row * 400, 512, 400, 0, 0, 512, 400);
            job.tile.ctx.restore();
            job.tile.tex.needsUpdate = true;
            paintBudget.texture--;
          }
        }
      } else if (lyric) {
        const structural = old !== 0 || lastCue !== cue || lastBackdrop !== backdrop;
        if (structural) {
          pending = { cue, index, colors, backdrop };
          // 此刻主画布仍是上一句的完成稿：先把位图拷进历史画布，但不上传 GPU。
          // 上传留到后面的空帧，避免主画布与历史纹理在同一帧一起顶到 GPU。
          if (old === 0 && history && frame.previous && (cue !== lastCue || backdrop !== lastBackdrop)) {
            const hg = history.getContext('2d');
            hg.save();
            hg.setTransform(1, 0, 0, 1, 0, 0);
            hg.globalCompositeOperation = 'copy';
            hg.drawImage(c, 0, 0);
            hg.restore();
            pendingHistory = { upload: true, previous: frame.previous, colors, backdrop };
          } else {
            pendingHistory = null;
          }
        } else if (!pending && lastColors !== colors) {
          // Palette fade changes the baked colors every frame. Repaint these
          // large canvases at a throttled, per-screen staggered cadence so a
          // color transition never triggers a repaint storm.
          const gap = hero ? 240 : 150 + ((no * 17) % 4) * 24;
          if (now - lastPaintAt >= gap) pending = { cue, index, colors, backdrop };
        }
        if (pending && paintBudget.texture > 0) {
          const job = pending;
          pending = null;
          old = 0;
          lastColors = job.colors;
          lastCue = job.cue;
          lastBackdrop = job.backdrop;
          rows.length = 0;
          paint(g, job.cue, job.index, 0, job.colors, rows, job.backdrop);
          map.needsUpdate = true;
          lastPaintAt = now;
          paintBudget.texture--;
        }
      } else {
        // Spread small-screen ident animation over phase-shifted ticks (~9 fps)
        // and never repaint just because a palette fade changed colors.
        const ticks = Math.floor(t * 9 + sidePhase);
        // Side CRTs repaint on phase-shifted ticks only. Forcing every side
        // screen to repaint on a cue change uploads all of them in one frame,
        // which stalls the stage right when the lyric cut animation starts.
        // Letting each screen catch up on its own tick keeps uploads spread.
        if (old !== ticks && paintBudget.texture > 0) {
          old = ticks;
          lastColors = colors;
          lastCue = cue;
          lastBackdrop = backdrop;
          rows.length = 0;
          paint(g, cue, index, ticks, colors, rows, backdrop);
          map.needsUpdate = true;
          lastPaintAt = now;
          paintBudget.texture--;
        }
      }
      if (!lyric) return;
      if (!hero) {
        const previousChanged = mat.lastPrevious !== frame.previous;
        const historyColorChanged =
          mat.previousColors !== colors || mat.lastBackdrop !== backdrop;
        if (
          !pending &&
          !pendingHistory &&
          old === 0 &&
          frame.previous &&
          (previousChanged || (historyColorChanged && !paletteSettling))
        ) {
          pendingHistory = { previous: frame.previous, index: index - 1, colors, backdrop };
        }
        if (pendingHistory && paintBudget.texture > 0) {
          const job = pendingHistory;
          pendingHistory = null;
          if (!job.upload) {
            paint(history.getContext('2d'), job.previous, job.index, 0, job.colors, null, job.backdrop);
          }
          mat.history.needsUpdate = true;
          mat.lastPrevious = job.previous;
          mat.previousColors = job.colors;
          mat.lastBackdrop = job.backdrop;
          paintBudget.texture--;
        }
      }
      mat.progress.value.z = hero && cue.rows[1].text ? 2 : 1;
      if (lastCue === cue) {
        follow(rows[0], progress[hero ? 4 : tile], 0, frame.reduced);
        if (hero) follow(rows[1], progress[5], 1, frame.reduced);
      }
    }
    function paint(g, cue, index, ticks, colors, metrics, backdrop) {
      const { cream, gold, cold, dark, screen } = colors;
      let style = null;
      g.save();
      g.translate(lyric ? c.width : 512, 0);
      g.scale(-1, 1);
      if (hero) g.scale(2, 2);
      g.fillStyle = dark;
      g.fillRect(0, 0, 512, 400);
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      if (lyric) {
        // 每个歌词屏按歌句与屏幕编号随机挑选背景：海报、警示条、磁带、
        // 扫描网格、条形码、水墨、重复字、街头色块、夜空、封面故障、心电等。
        style = paintLyricBackdrop(g, lyricBackdropIndex(cue, no, backdrop), cue, no, hero, tile, colors);
        mat.ink.value.set(style.wipe || style.sub || gold);
        function type(part, x, y, size) {
          const w = part.text || (hero ? '' : '✦');
          g.save();
          g.translate(x, y);
          g.transform(1, 0, -0.09, 1, 0, 0);
          if (style.shadow) {
            g.shadowColor = style.shadow;
            g.shadowBlur = 16;
            g.shadowOffsetX = 0;
            g.shadowOffsetY = 3;
          }
          g.font = size + 'px ' + cue.font;
          const ratio = Math.min(1, 435 / Math.max(1, g.measureText(w).width));
          g.font = Math.max(5, size * ratio) + 'px ' + cue.font;
          g.fillStyle = style.ink;
          g.fillText(w, 0, 0, 435);
          if (metrics) {
            const measure = g.measureText(w);
            const scale = Math.min(1, 435 / Math.max(1, measure.width));
            const origin = x + .09 * y;
            const left = origin - .5 * scale * measure.width;
            const stops = [(origin - scale * measure.actualBoundingBoxLeft - 5) / 512];
            let prefix = '';
            for (let i = 0; i + 1 < part.chars.length; i++) {
              prefix += part.chars[i].text;
              stops.push((left + scale * g.measureText(prefix).width) / 512);
            }
            stops.push((origin + scale * measure.actualBoundingBoxRight + 5) / 512);
            metrics.push(stops);
          }
          g.restore();
        }
        if (hero) {
          type(cue.rows[0], 253, cue.rows[1].text ? 136 : 200, cue.rows[1].text ? 134 : 200);
          type(cue.rows[1], 256, 262, 124);
          g.fillStyle = style.sub;
          g.fillRect(164, 54, 184, 3);
          g.fillRect(164, 345, 184, 3);
        } else {
          const part = cue.tiles[tile];
          type(part, 254, 206, part.chars.length <= 1 ? 298 : 241);
          for (let i = 0; i < 4; i++) {
            g.fillStyle = i === tile ? style.accent : style.sub;
            g.globalAlpha = i === tile ? 1 : 0.3;
            g.fillRect(172 + i * 43, 343, 35, 8);
          }
          g.globalAlpha = 1;
        }
      } else {
        paintSide(g, no, ticks, colors, index, number);
      }
      let grad = g.createRadialGradient(256, 190, 92, 256, 200, 335);
      grad.addColorStop(0, '#00163600');
      grad.addColorStop(1, lyric ? '#01041374' : '#010413df');
      g.fillStyle = grad;
      g.globalAlpha = style ? style.vignette : 1;
      g.fillRect(0, 0, 512, 400);
      g.globalAlpha = 1;

      g.restore();
    }
    screens.push({ no, mat, update, tile, hero, lyric });
    return mat;
  }

  model.scale.x = -1;
  scene.add(model);
  imgs.forEach((tex, i) => {
    tex.flipY = false;
    tex.wrapS = tex.wrapT = T.RepeatWrapping;
    if (i % 3 === 0) tex.colorSpace = T.SRGBColorSpace;
  });
  const body = model.getObjectByName('Tv2_GachaStage_Prop_TV_01').material;
  function surface(k) {
    return new T.MeshStandardMaterial({
      map: imgs[k],
      metalnessMap: imgs[k + 1],
      roughnessMap: imgs[k + 1],
      normalMap: imgs[k + 2],
    });
  }
  const rearBody = surface(3);

  model.traverse((o) => {
    if (!o.isMesh) return;
    if (o.name.startsWith('GachaStage_Prop_Line_02')) {
      // Decorative dangling cables across the TV tower: remove the whole
      // Line_02 cord bundle only; every TV, speaker and box stays intact.
      o.visible = false;
      return;
    }
    if (o.name === 'Tv101_GachaStage_Prop_TV_01') {
      o.geometry.translate(-0.57, -1.16, 0).rotateZ(0.32).translate(0.57, 1.16, 0);
    }
    if (o.name === 'GachaStage_Prop_Stage_01') o.material = surface(0);
    if (/^Tv[1237]$/.test(o.name)) o.material = body;
    if (/^Tv[456]$/.test(o.name)) o.material = rearBody;
    if (o.name === 'Tv6') {
      o.position.y = 0.384;
      o.position.z = -0.005;
    }
    o.receiveShadow = true;
    o.castShadow = true;
    const mat = o.material;
    mat.metalness = 0.23;
    // The TV gloss maps are very smooth (green median ~0.28). Moving spot
    // lights then turn every flat bevel into a hard little hot square; widen
    // the specular lobe so highlights glide smoothly across surfaces.
    mat.roughness = mat.roughnessMap ? 2.3 : 0.52;
    if (mat.normalMap)
      mat.onBeforeCompile = (s) => {
        s.fragmentShader = s.fragmentShader.replace(
          '#include <normal_fragment_maps>',
          T.ShaderChunk.normal_fragment_maps.replace(
            'vec3 mapN = texture2D( normalMap, vNormalMapUv ).xyz * 2.0 - 1.0;',
            'vec2 xyN=texture2D(normalMap,vNormalMapUv).ag*2.-1.;vec3 mapN=vec3(xyN,sqrt(max(0.0001,1.-dot(xyN,xyN))));',
          ),
        );
      };
    const m = o.name.match(/^Tv(\d+)_GachaStage_Prop_TV_0(\d)/),
      back = o.name.match(/^Tv(\d+)$/);
    if (o.name === 'Tv6X') {
      o.visible = false;
      return;
    }
    if (!m && !back) return;
    const num = m ? +m[1] : 200 + Number(back[1]);
    const [a, b] = m
      ? [
          [0, 0],
          [184, 544],
          [324, 544],
          [486, 480],
        ][+m[2]]
      : [[], [184, 544], [324, 544], [486, 480], [406, 288], [304, 288], [20, 288], [526, 544]][+back[1]];
    const start = a * 3,
      n = b * 3,
      geo = o.geometry;
    geo.clearGroups();
    geo.addGroup(0, start, 0);
    geo.addGroup(start, n, 1);
    geo.addGroup(start + n, geo.index.count - start - n, 0);
    o.material = [mat, crt(num)];
  });

  const source = model.getObjectByName('Tv2_GachaStage_Prop_TV_01'),
    geo = source.geometry.clone();
  geo.applyQuaternion(source.quaternion);
  const right = new T.Vector3(0.615, -0.024, 0.317).normalize(),
    up = new T.Vector3(0.068, 0.51, -0.094).normalize(),
    forward = right.clone().cross(up).normalize();
  up.crossVectors(forward, right);
  geo.applyMatrix4(new T.Matrix4().makeBasis(right, up, forward).invert());
  geo.center();
  const tv = new T.Mesh(geo, [source.material[0], crt(300)]);
  tv.rotation.y = Math.PI;
  tv.scale.set(1.94, 1.65, 1.18);
  geo.computeBoundingBox();
  tv.position.set(0, 0.641 - geo.boundingBox.min.y * tv.scale.y, -1.397);
  tv.castShadow = tv.receiveShadow = true;
  model.add(tv);
  // 主大屏优先更新；其余屏幕保持原有稳定顺序。
  screens.sort((a, b) => Number(b.hero) - Number(a.hero));
  const trim = new T.Mesh(new T.TorusGeometry(0.561, 0.009, 8, 96), new T.MeshBasicMaterial({ color: 0xffbc26 }));
  trim.rotation.x = Math.PI / 2;
  trim.position.set(0, 0.624, -1.387);
  model.add(trim);
  const focus = point(0xffbd54, 0, 2.26, -1.91, 0.8, 1.95);
  model.add(focus);

  // StageShelf in the supplied V5 has six coplanar lens fans and one central diffuser.
  const roof = model.getObjectByName('GachaStage_Prop_StageShelf_01');
  const lamps = [],
    shelf = roof.geometry,
    original = roof.material;
  const lightMats = [original],
    fans = [
      [964, 10],
      [1106, 10],
      [1248, 10],
      [1390, 10],
      [1532, 10],
      [1674, 10],
      [2028, 48],
    ];
  const disk = canvas(512, 512),
    d = disk.getContext('2d');
  let aura = d.createRadialGradient(256, 256, 0, 256, 256, 256);
  for (const [p, a] of [
    [0, 1],
    [0.05, 0.72],
    [0.14, 0.32],
    [0.28, 0.12],
    [0.53, 0.035],
    [1, 0],
  ])
    aura.addColorStop(p, 'rgba(255,255,255,' + a + ')');
  d.fillStyle = aura;
  d.fillRect(0, 0, 512, 512);
  const soft = new T.CanvasTexture(disk);
  function halo(parent, pt, size) {
    const mat = new T.SpriteMaterial({
      map: soft,
      transparent: true,
      depthWrite: false,
      blending: T.AdditiveBlending,
      opacity: 0.58,
    });
    const h = new T.Sprite(mat);
    parent.add(h);
    h.position.copy(pt);
    h.scale.setScalar(size);
    return h;
  }
  let prev = 0;
  const lampFlowPhase = { value: 0 },
    lampFlowAlt = { value: new T.Color(1, 0.36, 0.72) },
    lampFlowAmount = { value: 0.65 },
    lampPulse = { value: 0 };
  shelf.clearGroups();
  for (const [first, count] of fans) {
    const center = new T.Vector3(),
      normal = new T.Vector3(),
      tri = new T.Triangle(),
      p = new T.Vector3();
    for (let j = first; j < first + count; j++) {
      for (let k = 0; k < 3; k++)
        [tri.a, tri.b, tri.c][k].fromBufferAttribute(shelf.attributes.position, shelf.index.getX(j * 3 + k));
      center.add(tri.a).add(tri.b).add(tri.c);
      normal.add(tri.getNormal(p));
    }
    center.divideScalar(count * 3);
    normal.normalize();
    const ring = count === 48,
      power = { value: 1 },
      color = { value: new T.Color(1, 0.96, 0.86) },
      offset = { value: lamps.length * 0.55 };
    const bulb = new T.ShaderMaterial({
      uniforms: {
        power,
        color,
        ctr: { value: center.clone() },
        ring: { value: ring ? 1 : 0 },
        flowPhase: lampFlowPhase,
        flowAmount: lampFlowAmount,
        pulse: lampPulse,
        offset,
      },
      vertexShader:
        'varying vec3 v;void main(){v=position;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}',
      fragmentShader: `uniform vec3 ctr,color;uniform float power,ring,flowPhase,flowAmount,pulse,offset;varying vec3 v;
 void main(){
 vec2 a=(v-ctr).xy;float r=length(a);
 float rim=1.-smoothstep(.251,.263,r);
 float stripes=smoothstep(.005,.011,abs(abs(a.x)-abs(a.y)));
 float mask=mix(1.,smoothstep(.095,.103,r)*rim*(.012+.988*stripes),ring);
 float wave=.5+.5*sin(flowPhase+offset);
 vec3 lit=mix(color,vec3(1.),clamp(flowAmount*.05*wave*wave,0.,1.));
 float breathe=1.+pulse*(.35+.65*wave);
 gl_FragColor=vec4(mix(vec3(.047,.046,.063),lit*power*breathe,mask),1.);
 }`,
    });
    shelf.addGroup(prev * 3, (first - prev) * 3, 0);
    shelf.addGroup(first * 3, count * 3, lightMats.length);
    prev = first + count;
    lightMats.push(bulb);
    const size = ring ? 2.25 : 0.68;
    roof.updateWorldMatrix(true, false);
    const worldCenter = new T.Vector3();
    worldCenter.copy(center).applyMatrix4(roof.matrixWorld);
    const worldNormal = normal.clone().transformDirection(roof.matrixWorld);
    lamps.push({
      power,
      color,
      ring,
      size,
      center,
      normal,
      worldCenter,
      worldNormal,
      lift: ring ? 0.3 : 0.16,
      offset: offset.value,
      offsetU: offset,
    });
  }
  if (shelf.index.count > prev * 3) shelf.addGroup(prev * 3, shelf.index.count - prev * 3, 0);
  roof.material = lightMats;
  // Order the canopy lamps left to right (three fans, centre diffuser, three
  // fans). Each lamp runs the same slow colour cycle with a staggered phase,
  // so the colour change visibly travels lamp by lamp down the canopy.
  [...lamps].sort((a, b) => a.center.x - b.center.x).forEach((lamp, i) => {
    lamp.offset = i * 0.72;
    lamp.offsetU.value = lamp.offset;
  });
  const downlight = new T.SpotLight(0xffeadc, 5, 4, 1.14, 0.82, 1.6);
  downlight.position.set(0, 2.75, -0.85);
  downlight.target.position.set(0, 0.65, -1.47);
  model.add(downlight, downlight.target);
  const bounce = new T.PointLight(0xadc9ff, 2, 2.8, 1.3);
  bounce.position.set(0, 2.38, -1.41);
  model.add(bounce);
  // 辉光不只做后期泛光：在主体电视前放一盏随"辉光强度"变化的补光，
  // 让机壳、边框和下方音箱也能接到屏幕溢出的光。
  const glowWash = new T.PointLight(0xffffff, 0, 8.5, 1.4);
  glowWash.position.set(0, 1.45, 0.25);
  scene.add(glowWash);
  const glowWashPower = 11;
  const tint = new T.Color(),
    neutral = new T.Color(1, 1, 1);
  const lampToCam = new T.Vector3();
  const lampNdc = new T.Vector3();
  const mist = halo(model, new T.Vector3(0, 2.32, -1.0), 2.55);
  const cool = new T.Color(0.55, 0.71, 1),
    hot = new T.Color(1, 0.73, 0.58),
    flowCool = new T.Color(0.2, 0.62, 1),
    flowHot = new T.Color(1, 0.52, 0.18);
  const flowTint = new T.Color();
  const flowSample = new T.Color();
  const lampBase = new T.Color();
  const lampTint = new T.Color();
  function sampleFlow(p, base, out) {
    p = ((p % 1) + 1) % 1;
    if (p < 1 / 3) out.copy(base).lerp(lampFlowAlt.value, p * 3);
    else if (p < 2 / 3) out.copy(lampFlowAlt.value).lerp(flowTint, (p - 1 / 3) * 3);
    else out.copy(flowTint).lerp(base, (p - 2 / 3) * 3);
    return out;
  }
  // 台灯（GachaStage_Prop_Light_01，主电视右侧那盏）：模型自带灯头没有发光。
  // 不用贴片，直接从灯头网格里抽出真实的球形玻璃灯泡（两个半球壳，共 192 个
  // 三角面，世界坐标半径约 0.063），给它独立的发光材质，再补上光晕和聚光。
  const deskLampAxis = new T.Vector3(0.351, 0.281, -0.893).normalize();
  const deskLampCenter = new T.Vector3(0.8469, 1.9919, -1.3462);
  const deskLampTint = new T.Color(1, 0.86, 0.68);
  const deskLampMix = new T.Color();
  const deskLampMat = new T.MeshBasicMaterial({ color: 0xffe2b8, side: T.DoubleSide });
  const deskLampBulb = new T.Group();
  {
    const lampHead = model.getObjectByName('GachaStage_Prop_Light_01');
    if (lampHead?.isMesh) {
      lampHead.updateWorldMatrix(true, false);
      const src = lampHead.geometry;
      const srcPos = src.attributes.position;
      const srcIndex = src.index;
      const count = srcIndex ? srcIndex.count : srcPos.count;
      const positions = [];
      for (let t = 0; t < count; t += 3) {
        const ia = srcIndex ? srcIndex.getX(t) : t;
        const ib = srcIndex ? srcIndex.getX(t + 1) : t + 1;
        const ic = srcIndex ? srcIndex.getX(t + 2) : t + 2;
        const pts = [ia, ib, ic].map((i) => new T.Vector3().fromBufferAttribute(srcPos, i).applyMatrix4(lampHead.matrixWorld));
        if (!pts.every((p) => p.distanceTo(deskLampCenter) <= 0.07)) continue;
        for (const p of pts) {
          // 沿半径向外扩 1.5%，盖住原始暗色灯泡又避免闪烁。
          p.sub(deskLampCenter).multiplyScalar(1.015).add(deskLampCenter);
          positions.push(p.x, p.y, p.z);
        }
      }
      if (positions.length) {
        const bulbGeo = new T.BufferGeometry();
        bulbGeo.setAttribute('position', new T.Float32BufferAttribute(positions, 3));
        deskLampBulb.add(new T.Mesh(bulbGeo, deskLampMat));
      }
    }
  }
  scene.add(deskLampBulb);
  const deskLampHalo = halo(scene, deskLampCenter.clone().addScaledVector(deskLampAxis, 0.045), 0.62);
  const deskLampSpot = new T.SpotLight(0xffcf94, 0, 8, 0.56, 0.9, 1.5);
  deskLampSpot.position.copy(deskLampCenter).addScaledVector(deskLampAxis, 0.16);
  deskLampSpot.target.position.copy(deskLampCenter).addScaledVector(deskLampAxis, 2.2);
  scene.add(deskLampSpot, deskLampSpot.target);
  function illuminate(time, level, pulse, fade, glow, frame, stageBeat = 0) {
    tint.lerpColors(fadePalette?.front.bulb ?? cool, fadePalette?.back.bulb ?? hot, heat.value);
    if (fadePalette) flowTint.lerpColors(fadePalette.accent, fadePalette.primary, heat.value);
    else flowTint.lerpColors(flowHot, flowCool, heat.value);
    if (fadePalette) lampTint.lerpColors(fadePalette.primary, fadePalette.accent, heat.value);
    else lampTint.lerpColors(flowCool, flowHot, heat.value);
    const flowAmount = clamp(frame?.lampFlow ?? 0.65, 0, 1);
    const flowSpeed = Math.max(0, frame?.lampFlowSpeed ?? 1);
    const audio = clamp(frame?.audioPulse ?? 1, 0, 1.5);
    const audioOff = audio <= 0.0001;
    // 吊顶灯可单独选择律动来源：跟随声音用平滑低频响度，跟随节拍用鼓点包络。
    const beatPulse =
      frame?.lampSource === 'beat'
        ? clamp(stageBeat, 0, 1.25) * audio
        : clamp(bassLevel, 0, 1.2) * audio;
    const hitPulse = clamp(pulse, 0, 1.2) * audio;
    // 律动泵感：安静时压暗、鼓点/低频袭来时把灯芯、光晕和照射光一起推高，
    // 让"音频律动"在亮度上有清晰可见的明暗落差。
    // 关闭音频律动时不再压暗，而是以满律动的峰值亮度常亮，避免关闭后灯晕变暗。
    const pump = audioOff ? 2.1 : clamp(Math.max(0, beatPulse - 0.05) * 1.9 + hitPulse * 1.15, 0, 2.1);
    lampFlowPhase.value = time * 1.9 * flowSpeed;
    lampFlowAmount.value = flowAmount;
    if (fadePalette) lampFlowAlt.value.copy(fadePalette.accent);
    else lampFlowAlt.value.setRGB(1, 0.36, 0.72);
    lampPulse.value = 0.5 * pump;
    const mixK = clamp(flowAmount * 1.25, 0, 1);
    const tanHalf = Math.tan((cam.fov * Math.PI) / 360) * cam.zoom;
    for (let i = 0; i < lamps.length; i++) {
      const { power, color, ring, size, offset, worldCenter, worldNormal } = lamps[i];
      power.value = (ring ? 0.76 : 0.8) * level * (1 + 0.85 * pump);
      lampBase.copy(lampTint).lerp(neutral, ring ? 0 : 0.08);
      const p = ((((lampFlowPhase.value + offset) * 0.15915494) % 1) + 1) % 1;
      sampleFlow(p, lampBase, flowSample);
      color.value.copy(lampBase).lerp(flowSample, mixK);
      lampToCam.subVectors(cam.position, worldCenter);
      const dist = Math.max(0.001, lampToCam.length());
      const facing = worldNormal.dot(lampToCam) / dist;
      const face = smooth(clamp((facing - 0.05) / 0.22, 0, 1));
      lampNdc.copy(worldCenter).project(cam);
      const strength =
        (ring ? 0.5 : 0.36) *
        level *
        glow *
        (0.62 + 0.78 * pump) *
        face;
      if (strength > 0.001 && lampNdc.z > -1 && lampNdc.z < 1) {
        const pulseScale = 1 + 0.34 * pump;
        const radius = (size * pulseScale) / (4 * Math.max(0.16, dist) * tanHalf);
        lampGlowU[i].set(lampNdc.x * 0.5 + 0.5, lampNdc.y * 0.5 + 0.5, radius, strength);
        lampDepthU[i] = lampNdc.z * 0.5 + 0.5;
        lampColorU[i].copy(color.value);
      } else {
        lampGlowU[i].set(0, 0, 0, 0);
      }
    }
    mist.material.opacity = 0.1 * level * glow * (1 + 0.3 * pump);
    mist.material.color.copy(tint);
    downlight.color.copy(tint);
    downlight.intensity = 4.1 * level * glow * (1 + 0.55 * pump);
    bounce.color.copy(tint);
    bounce.intensity = 2.45 * level * glow * (1 + 0.5 * pump);
    focus.intensity = 0.8 * glow * (1 + 0.4 * pump);
    glowWash.color.copy(tint).lerp(neutral, 0.35);
    glowWash.intensity = glowWashPower * glow * level * (1 + 0.5 * pump);
    const deskLampPulse = 0.45 + 0.35 * level + 0.85 * pump;
    deskLampMix.copy(deskLampTint).lerp(tint, 0.22);
    deskLampMat.color.copy(deskLampMix).multiplyScalar(2.1 * deskLampPulse);
    deskLampHalo.material.color.copy(deskLampMix);
    deskLampHalo.material.opacity =
      0.34 * level * glow * (0.55 + 0.95 * pump);
    deskLampHalo.scale.setScalar(0.62 * (1 + 0.4 * pump));
    deskLampSpot.color.copy(deskLampMix);
    deskLampSpot.intensity = 16 * level * glow * (1 + 0.9 * pump);
    intensity.value = (0.73 + 0.35 * heat.value) * fade + pulse * 0.82;
  }

  // Offset each vertex around the reel's axis in the source coordinate system.
  const reels = [],
    cones = [],
    kick = { value: 0 };
  let driverMaterial;
  for (const o of model.children) {
    if (!o.isMesh) continue;
    const geo = o.geometry;
    if (o.name.includes('Prop_RecorderTape_')) {
      const pivot = new T.Vector3(1, 1, 0).normalize();
      const radial = new T.Vector3(1, -1, 0).normalize();
      const p = geo.attributes.position;
      let lo = Infinity,
        hi = -Infinity;
      for (let j = 0; j < p.count; j++) {
        const d = (p.getX(j) - p.getY(j)) * Math.SQRT1_2;
        lo = Math.min(d, lo);
        hi = Math.max(d, hi);
      }
      const center = radial.multiplyScalar((lo + hi) * 0.5);
      center.z = -1.30817;
      geo.translate(-center.x, -center.y, -center.z);
      o.position.add(center.applyQuaternion(o.quaternion));
      reels.push({ o, pivot, q: o.quaternion.clone() });
    }
    if (o.name.includes('Prop_Audio_02')) {
      const pos = geo.attributes.position,
        norm = geo.attributes.normal;
      const axis = new T.Vector3();
      const votes = new Map();
      let best = 0;
      for (let i = 0; i < pos.count; i++) {
        const nx = norm.getX(i),
          ny = norm.getY(i),
          nz = norm.getZ(i);
        if (Math.abs(nz) > 0.04) continue;
        const k = Math.round(nx * 90) * 200 + Math.round(ny * 90),
          n = 1 + (votes.get(k) || 0);
        votes.set(k, n);
        if (n > best) {
          axis.set(nx, ny, 0).normalize();
          best = n;
        }
      }
      let left = Infinity,
        right = -Infinity,
        top = Infinity,
        bottom = -Infinity;
      for (let j = 0; j < pos.count; j++) {
        const side = pos.getX(j) * axis.y - pos.getY(j) * axis.x;
        left = Math.min(left, side);
        right = Math.max(right, side);
        top = Math.min(top, pos.getZ(j));
        bottom = Math.max(bottom, pos.getZ(j));
      }
      const offsets = new Float32Array(pos.count * 3);
      let driven = false;
      for (let j = 0; j < pos.count; j++) {
        const u = pos.getX(j) * axis.y - pos.getY(j) * axis.x - (left + right) * 0.5;
        const radius = Math.hypot(u, pos.getZ(j) - (top + bottom) * 0.5);
        if (radius > 0.169) continue;
        const w = 0.018 * (1 - smooth((radius - 0.088) / 0.081));
        offsets[j * 3] = axis.x * w;
        offsets[j * 3 + 1] = axis.y * w;
        driven = true;
      }
      if (driven) {
        if (!driverMaterial) {
          driverMaterial = o.material.clone();
          const originalCompile = o.material.onBeforeCompile;
          driverMaterial.onBeforeCompile = (shader) => {
            originalCompile.call(driverMaterial, shader);
            shader.uniforms.kick = kick;
            shader.vertexShader =
              'attribute vec3 bassOffset;uniform float kick;\n' +
              shader.vertexShader.replace(
                '#include <begin_vertex>',
                'vec3 transformed = position + bassOffset*kick;',
              );
          };
        }
        o.material = driverMaterial;
        geo.setAttribute('bassOffset', new T.BufferAttribute(offsets, 3));
        cones.push(o);
      }
    }
  }
  // Static portions share the same coordinate system in V5.
  const batches = new Map();
  for (const o of model.children) {
    if (
      !o.isMesh ||
      !o.visible ||
      o.children.length ||
      Array.isArray(o.material) ||
      !o.name.startsWith('GachaStage_Prop_') ||
      reels.some((x) => x.o === o)
    )
      continue;
    if (!batches.has(o.material)) batches.set(o.material, []);
    batches.get(o.material).push(o);
  }
  for (const [material, objects] of batches) {
    if (objects.length < 2) continue;
    const parts = objects.map((o) => {
      o.updateMatrix();
      return o.geometry.clone().applyMatrix4(o.matrix);
    });
    const geo = mergeGeometries(parts);
    parts.forEach((p) => p.dispose());
    if (geo) {
      const batch = new T.Mesh(geo, material);
      batch.castShadow = batch.receiveShadow = true;
      for (const o of objects) model.remove(o);
      model.add(batch);
    }
  }
  const dotGeo = new T.SphereGeometry(0.0062, 8, 6),
    diodes = [];
  for (const o of [...model.children]) {
    if (!o.isMesh || !Array.isArray(o.material) || !o.material[1]?.faceX) continue;
    const geo = o.geometry,
      group = geo.groups[1],
      uv = geo.attributes.uv;
    const pointAt = (u, v) => {
      let least = Infinity,
        idx = 0;
      for (let i = group.start; i < group.start + group.count; i++) {
        const j = geo.index.getX(i),
          dd = (uv.getX(j) - u) ** 2 + (uv.getY(j) - v) ** 2;
        if (dd < least) {
          least = dd;
          idx = j;
        }
      }
      return new T.Vector3().fromBufferAttribute(geo.attributes.position, idx);
    };
    const origin = pointAt(0.5, 0.5),
      x = pointAt(0.99, 0.5).sub(pointAt(0.01, 0.5)),
      y = pointAt(0.5, 0.99).sub(pointAt(0.5, 0.01));
    const z = y.clone().cross(x).normalize();
    o.material[1].faceX.copy(x).normalize();
    o.material[1].faceY.copy(y).normalize();
    if (x.length() < 0.48) continue;
    const light = new T.Mesh(dotGeo, new T.MeshBasicMaterial({ color: 0xffffff }));
    light.position.copy(origin).addScaledVector(y, 0.557).addScaledVector(x, 0.284).addScaledVector(z, 0.009);
    o.add(light);
    diodes.push(light);
  }
  const twist = new T.Quaternion();
  function hardware(time, bass) {
    for (let j = 0; j < reels.length; j++) {
      const { o, pivot, q } = reels[j];
      o.quaternion.copy(q).multiply(twist.setFromAxisAngle(pivot, -time * (2.35 + j * 0.15)));
    }
    kick.value = bass;
    for (let j = 0; j < diodes.length; j++) {
      const energy = j % 4 === 0 || bass > 0.17 + (j % 4) * 0.14 ? 2.1 + 0.65 * bass : 0.24;
      const diode = diodes[j].material.color;
      if (fadePalette) diode.copy(j % 3 === 0 ? fadePalette.accent : fadePalette.primary);
      else diode.setHex(j % 3 === 0 ? 0xff5419 : 0x48ff99);
      diode.multiplyScalar(energy);
    }
    glassTime.value = time;
  }

  const lead = 1.38,
    spinSecs = 2.85;
  // Integrated velocity profiles with zero velocity and acceleration at both ends.
  // Keep the turn's long deceleration independent of the lens and the boom.
  function glide(x, tail = 0.7) {
    const u = clamp(x),
      u3 = u * u * u;
    const balanced = u3 * (10 + u * (6 * u - 15));
    const coast = u3 * (20 + u * (-45 + u * (36 - 10 * u)));
    return balanced + (coast - balanced) * tail;
  }
  function degrees(t) {
    return 180 * glide(t / 2.34, 0.94);
  }
  const mix = (a, b, t) => a + (b - a) * t;
  const fromCols = [0x6896ff, 0x79abff, 0xcfddff, 0x6a97de, 0x87bdff, 0x32dfff, 0xb2faff].map(
    (x) => new T.Color(x),
  );
  const toCols = [0xffb273, 0xff8030, 0xffefdf, 0xffaa63, 0xffcc70, 0xffb424, 0xffc471].map((x) => new T.Color(x));
  const targets = [
    side.color,
    rim.color,
    key.color,
    low.color,
    motes.material.color,
    trim.material.color,
    focus.color,
  ];
  let bassLevel = 0;

  const axisY = new T.Vector3(0, 1, 0),
    look = new T.Vector3();
  const zoomEase = (x) => glide(x, 0.63);
  // Pointer orbit layered over the automatic shot: drag orbits around the TV,
  // middle/right-drag pans, wheel zooms, double-click returns to the auto plan.
  // All offsets are relative to the auto rig (0 = untouched), so the director's
  // camera keeps running underneath while manual control stays available.
  const view = { yaw: 0, pitch: 0, zoom: 1, panX: 0, panY: 0 };
  const target = { yaw: 0, pitch: 0, zoom: 1, panX: 0, panY: 0 };
  const PIVOT = new T.Vector3(0, 1.5, -1.397);
  const FLOOR_Y = 0.06;
  const YAW_SENS = 0.0052,
    PITCH_SENS = 0.0036,
    EASE_K = 10;
  const PITCH_LO = -1.2,
    PITCH_HI = 1.05,
    ZOOM_MIN = 0.55,
    ZOOM_MAX = 2.0,
    PAN_LIMIT = 1.6;
  // After a manual orbit / pan / zoom, an idle camera glides back to the
  // automatic shot after three seconds without input.
  const AUTO_RESTORE_MS = 3000;
  const pitchBounds = { lo: PITCH_LO, hi: PITCH_HI };
  const camOffset = new T.Vector3(),
    lookOffset = new T.Vector3(),
    dirV = new T.Vector3(),
    rightV = new T.Vector3(),
    upV = new T.Vector3(),
    backV = new T.Vector3();
  let drag = null,
    settled = true,
    lastView = 0;
  // Wall-clock timestamp of the last manual camera input (separate from the
  // render delta clock stored in lastView above).
  let lastInput = 0;
  // 换句镜头撞击：沿用文闪的弹性包络（概率由 signalScore 用歌曲+句子哈希预先决定）。
  const impacts = [];
  const lastCamSample = new T.Vector3(),
    lastLookSample = new T.Vector3();
  let impactClock = null,
    haveCamSample = false;
  const impactOut = { pxX: 0, pxY: 0, roll: 0, zoom: 1 };
  function impactSpeedScale(speed, dampPercent, fromSpeed) {
    const damp = Math.min(2, Math.max(0, dampPercent / 100));
    if (damp <= 0) return 1;
    const from = Math.min(3000, Math.max(0, fromSpeed));
    const t = Math.min(1, Math.max(0, (speed - from) / 1900));
    return Math.min(1, Math.max(0, 1 - damp * t * t * (3 - 2 * t)));
  }
  function spawnImpact(plan, frame, speedPx) {
    const elastic = Math.max(0.2, frame.shakeElastic),
      damping = Math.max(0.15, frame.shakeDamping);
    const amplitude = impactSpeedScale(speedPx, frame.shakeSpeedDamp, frame.shakeSpeedFrom);
    const frequency = 0.68 + 0.32 * amplitude;
    const attack = Math.max(0.005, frame.shakeAttack);
    const swing = Math.max(0, frame.shakeSwing);
    const decay = Math.max(0.02, ((0.14 * elastic) / damping) * (0.55 + 0.45 * amplitude));
    const omega = swing < 0.02 ? 0 : ((46 / Math.sqrt(elastic)) * swing) * frequency;
    impacts.push({
      start: plan.at,
      angle: plan.angle,
      pxX: frame.shakeX * amplitude,
      pxY: frame.shakeY * amplitude,
      depth: (frame.shakeDepth / 100) * amplitude,
      z: frame.shakeZ * amplitude,
      rollDeg: frame.shakeRollDeg * amplitude,
      attack,
      decay,
      omega,
    });
    if (impacts.length > 6) impacts.shift();
  }
  function updateImpact(time, frame, speedPx) {
    impactOut.pxX = 0;
    impactOut.pxY = 0;
    impactOut.roll = 0;
    impactOut.zoom = 1;
    if (frame.reduced) {
      impacts.length = 0;
      impactClock = time;
      return impactOut;
    }
    if (impactClock === null) {
      impactClock = time;
    } else {
      const prev = impactClock,
        dt = time - prev;
      // 跳跃到别的进度（拖动、切歌、长时间停顿）不补放旧撞击，也不重复抽签。
      if (dt < -0.05 || dt > 0.6) {
        impacts.length = 0;
        impactClock = time;
      } else {
        if (dt > 0) {
          for (const plan of frame.impacts || []) {
            if (plan.at > prev && plan.at <= time) spawnImpact(plan, frame, speedPx);
          }
          impactClock = time;
        }
      }
    }
    for (let i = impacts.length - 1; i >= 0; i--) {
      const item = impacts[i],
        t = time - item.start,
        life = item.attack + item.decay * 6.5;
      if (t > life + 0.4) {
        impacts.splice(i, 1);
        continue;
      }
      if (t < 0) continue;
      const rise = Math.min(1, t / item.attack);
      const env = rise * rise * (3 - 2 * rise) * Math.exp(-Math.max(0, t - item.attack) / item.decay);
      const w = item.omega;
      const osc = w ? Math.sin(t * w) : 1;
      const oscY = w ? Math.sin(t * w + 0.55) : 1;
      const oscRoll = w ? Math.sin(t * w * 0.74 + 2.1) : 1;
      const oscDepth = w ? Math.sin(t * w * 0.65 + 1.4) : 1;
      const oscZ = w ? Math.sin(t * w * 0.85 + 0.9) : 1;
      impactOut.pxX += item.pxX * env * osc;
      impactOut.pxY += item.pxY * env * oscY;
      impactOut.roll +=
        ((item.rollDeg * Math.PI) / 180) * (Math.cos(item.angle) >= 0 ? 1 : -1) * env * oscRoll;
      impactOut.zoom *=
        (1 - item.depth * Math.max(0, Math.exp(-t / (item.decay * 0.5))) + item.depth * 0.6 * env * oscDepth) *
        (1 + (item.z / 2400) * env * oscZ);
    }
    return impactOut;
  }
  const numClamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const controls = new AbortController();
  // Full-frame lens distortion only plays during the automatic camera orbit
  // (never while the user drags). One gentle look is picked per orbit and
  // held for the whole turn, so the screen breathes smoothly without twitching.
  let turnEnergy = 0,
    turnSeed = 1,
    lastTurnMode = -1,
    turnWasActive = false;
  const hashTurn = (n) => {
    const s = Math.sin(n * 12.9898 + 1.37) * 43758.5453;
    return s - Math.floor(s);
  };
  function resetView() {
    target.yaw = 0;
    target.pitch = 0;
    target.zoom = 1;
    target.panX = 0;
    target.panY = 0;
    settled = false;
    lastInput = performance.now();
  }
  function startDrag(event) {
    if (!event.isPrimary) return;
    const pan = event.button === 1 || event.button === 2;
    if (event.button !== 0 && !pan) return;
    const rect = output.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    event.preventDefault();
    if (!drag) lastInput = performance.now();
    drag = {
      id: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      height: rect.height,
      pan,
      start: { ...target },
    };
    try {
      output.setPointerCapture(event.pointerId);
    } catch {}
  }
  function moveDrag(event) {
    if (!drag || event.pointerId !== drag.id) return;
    event.preventDefault();
    const dx = event.clientX - drag.x,
      dy = event.clientY - drag.y,
      b = drag.start;
    if (drag.pan) {
      // Content follows the pointer 1:1; camera and look point translate together.
      target.panX = numClamp(b.panX - (dx / drag.height) * 2, -PAN_LIMIT, PAN_LIMIT);
      target.panY = numClamp(b.panY + (dy / drag.height) * 2, -PAN_LIMIT, PAN_LIMIT);
    } else {
      target.yaw = b.yaw - dx * YAW_SENS;
      target.pitch = numClamp(b.pitch + dy * PITCH_SENS, pitchBounds.lo, pitchBounds.hi);
    }
    settled = false;
    lastInput = performance.now();
  }
  function endDrag(event) {
    if (!drag || (event && event.pointerId !== drag.id)) return;
    const id = drag.id;
    drag = null;
    lastInput = performance.now();
    try {
      if (output.hasPointerCapture?.(id)) output.releasePointerCapture(id);
    } catch {}
  }
  function wheelZoom(event) {
    if (event.ctrlKey) return;
    event.preventDefault();
    const dy =
      event.deltaMode === 1 ? event.deltaY * 30 : event.deltaMode === 2 ? event.deltaY * 300 : event.deltaY;
    const next = numClamp(target.zoom * Math.exp(-dy * 0.0013), ZOOM_MIN, ZOOM_MAX);
    if (next === target.zoom) return;
    target.zoom = next;
    settled = false;
    lastInput = performance.now();
  }
  output.addEventListener('pointerdown', startDrag, { signal: controls.signal });
  output.addEventListener('pointermove', moveDrag, { signal: controls.signal });
  output.addEventListener('pointerup', endDrag, { signal: controls.signal });
  output.addEventListener('pointercancel', endDrag, { signal: controls.signal });
  output.addEventListener('lostpointercapture', endDrag, { signal: controls.signal });
  output.addEventListener('wheel', wheelZoom, { signal: controls.signal, passive: false });
  output.addEventListener('contextmenu', (event) => event.preventDefault(), { signal: controls.signal });
  output.addEventListener('dblclick', resetView, { signal: controls.signal });
  function viewAwayFromHome() {
    return (
      Math.abs(target.yaw) > 0.0005 ||
      Math.abs(target.pitch) > 0.0005 ||
      Math.abs(target.zoom - 1) > 0.0005 ||
      Math.abs(target.panX) > 0.0005 ||
      Math.abs(target.panY) > 0.0005
    );
  }
  function needsFrame() {
    if (transparencyDirty) return true;
    // Start the idle restore from the moment input stops, even while the view
    // is still easing (low frame rates can stretch the settling animation).
    if (!drag && viewAwayFromHome() && performance.now() - lastInput >= AUTO_RESTORE_MS) resetView();
    if (drag || !settled) return true;
    const moving =
      Math.abs(target.yaw - view.yaw) > 0.0005 ||
      Math.abs(target.pitch - view.pitch) > 0.0005 ||
      Math.abs(target.zoom - view.zoom) > 0.0005 ||
      Math.abs(target.panX - view.panX) > 0.0005 ||
      Math.abs(target.panY - view.panY) > 0.0005;
    if (moving) return true;
    if (paletteSettling) return true;
    if (!viewAwayFromHome()) return false;
    // Keep polling while the 3s idle timer runs, even if playback is paused.
    return true;
  }
  // Occasional short CRT strobe bursts. Each 24 Hz slot rolls independently;
  // a hit opens a 2–4 tick burst alternating a dim frame and a hot overshoot.
  // Deterministic in (screen, time), so paused previews hold a steady frame.
  const hashFlicker = (n) => {
    const s = Math.sin(n * 12.9898 + 4.17) * 43758.5453;
    return s - Math.floor(s);
  };
  function tvFlicker(no, t, prob) {
    if (prob <= 0.0001) return 1;
    const tick = Math.floor(t * 24);
    const pSlot = prob * 0.034;
    for (let k = 0; k < 5; k++) {
      const s = tick - k;
      const h = hashFlicker(no * 3.17 + s * 13.71);
      if (h < pSlot) {
        const len = 2 + Math.floor(hashFlicker(no * 9.1 + s * 5.3) * 3);
        if (k < len) return k % 2 === 0 ? 0.3 : 1.26;
      }
    }
    return 1;
  }
  function render(frame) {
    const { face, elapsed, invert, intro, reduced } = frame;
    const time = reduced ? 0 : frame.time;
    tileFrame++;
    paintBudget.texture = 1;
    boot.value = smooth(0.16 + intro * 5.6);
    const spinning = elapsed >= 0,
      returning = face === 1;

    const swing = Math.sin((time * Math.PI) / 9.2);
    const rotTime = elapsed - (returning ? 0 : 0.34);
    const a = degrees(rotTime);
    const floatYaw = 0.042 * Math.sin(time * 0.7 - 0.9) + 0.014 * Math.sin(time * 1.07);
    const angle = Math.PI * (face + a / 180) + floatYaw;
    const speed = (degrees(rotTime + 0.008) - degrees(rotTime - 0.008)) / 0.016 / 230;
    const reveal = glide((rotTime - 0.84) / 1.6, 0.4);
    const rear = returning ? 1 - reveal : reveal;
    const wide = spinning ? (returning ? 1 - zoomEase((elapsed - 0.82) / 2.03) : zoomEase(elapsed / 1.62)) : face;
    const stageClock = spinning && !returning ? elapsed - lead : 4.6;
    const flash = Math.exp(-((stageClock - 0.84) ** 2) / 0.045) * rear;
    const hit = Math.exp(-((stageClock - 0.57) ** 2) / 0.029) * rear;
    const pull = Math.exp(-((stageClock - 0.69) ** 2) / 0.009) * rear;
    const fade = 1 - 0.39 * hit;
    const grade = spinning ? (returning ? 1 - glide(rotTime / 1.04) : glide((rotTime - 1.28) / 0.93)) : face;
    heat.value = invert ? 1 - grade : grade;
    warm = heat.value > 0.5;
    const nowMs = performance.now();
    const step = lastView ? Math.min(0.05, (nowMs - lastView) / 1000) : 0;
    lastView = nowMs;
    const ease = 1 - Math.exp(-EASE_K * step);
    if (frame.randomPalette === true) {
      // 随机配色：换歌或每进一句歌词都重新抽四种颜色，且避开上一组的正/背主色。
      const cueKey = `${frame.trackKey ?? ''}|${frame.index}|${frame.cue?.start ?? 0}`;
      if (!randomModeActive || cueKey !== randomCueKey) {
        const seed = Number.isFinite(frame.paletteSeed)
          ? frame.paletteSeed + (frame.index ?? 0) * 1.6180339887 + randomRolls * 0.137
          : Math.random();
        palette = randomSignalPalette(seed, lastRandomHues);
        lastRandomHues = { a: palette.hues[0], b: palette.hues[2] };
        randomRolls++;
        randomCueKey = cueKey;
        randomModeActive = true;
        lastCover = undefined;
        paletteDirty = true;
      }
    } else {
      randomModeActive = false;
      randomCueKey = '';
      lastRandomHues = null;
      if (lastCover !== frame.cover) {
        lastCover = frame.cover;
        palette = signalPalette(lastCover);
        paletteDirty = true;
      }
    }
    // 整组配色（灯光、电视画面、道具）做慢速颜色过渡，避免随机换色时硬切。
    if (palette) {
      if (paletteDirty || !fadeTarget) {
        fadeTarget = cloneFade(palette);
        paletteDirty = false;
        if (!fadePalette) {
          fadePalette = cloneFade(palette);
          paletteSettling = false;
          displayDirty = true;
        }
      }
      if (!fadeNear(fadePalette, fadeTarget)) {
        if (step > 0) lerpFade(fadePalette, fadeTarget, 1 - Math.exp(-PALETTE_FADE_K * step));
        if (fadeNear(fadePalette, fadeTarget)) {
          copyFade(fadePalette, fadeTarget);
          paletteSettling = false;
        } else paletteSettling = true;
        displayDirty = true;
      }
    } else if (fadePalette || fadeTarget) {
      fadePalette = null;
      fadeTarget = null;
      paletteSettling = false;
      displayDirty = true;
    }
    if (displayDirty || displayWarm !== warm) {
      displayFace = fadePalette ? hexFace(warm ? fadePalette.back : fadePalette.front) : null;
      displayWarm = warm;
      displayDirty = false;
    }
    const from = fadePalette?.front.lights ?? fromCols, to = fadePalette?.back.lights ?? toCols;
    for (let j = 0; j < targets.length; j++) targets[j].lerpColors(from[j], to[j], heat.value);
    const { r: red, g, b } = side.color;
    studio.coverLight.value.set(red, g, b, fadePalette ? 1 : 0);
    trim.material.color.multiplyScalar(2);
    // Orbit the static stage in world space.
    optical.uniforms.focusLoss.value = pull * 0.75;
    optical.uniforms.dip.value = hit * 0.86;
    optical.uniforms.pan.value = speed * 0.54;
    optical.uniforms.lensFault.value.set(frame.cameraGlitch, time);
    const beat = reduced ? 0 : clamp(frame.energy);
    bassLevel = mix(bassLevel, beat, beat > bassLevel ? 0.84 : 0.41);
    hardware(time, bassLevel);
    const focusIn = 1 - glide(intro / 1.43, 0.18);
    const drift = 0.105 * Math.sin(time * 0.79 + 0.27);
    const track = spinning ? Math.sin((Math.PI * elapsed) / spinSecs) ** 4 : 0;
    const vertical = mix(39, 45.5, wide) - 6 * focusIn;
    cam.fov =
      (2 * Math.atan(Math.tan((vertical * Math.PI) / 360) * Math.max(1, 1.32 / cam.aspect)) * 180) / Math.PI;
    cam.zoom = 1;
    cam.updateProjectionMatrix();
    const travel = 1.03 * wide - 0.98 * rear;
    cam.position.set(
      mix(-0.12 - 0.21 * swing, 0.045 * swing, wide) + 0.115 * track - 0.38 * focusIn,
      mix(1.53 + 0.075 * Math.cos(time * 0.86), 0.19 + 0.026 * Math.sin(time * 0.84), wide) +
        0.1 * rear +
        0.81 * focusIn,
      mix(4.45 + 0.115 * Math.sin(time * 1.26), 4.84, wide) + 0.37 * travel + drift - 2.06 * focusIn,
    );
    cam.position.applyAxisAngle(axisY, angle);
    look
      .set(
        mix(-0.026, 0.018 * swing, wide) - 0.7 * focusIn,
        mix(2.04, 1.46, wide) - 0.024 * rear + 0.35 * focusIn,
        1.22 - 0.21 * focusIn,
      )
      .applyAxisAngle(axisY, angle);
    // Manual orbit: rotate camera and look point rigidly about the TV so the
    // stage keeps its framing at any angle, then dolly about the same pivot.
    camOffset.copy(cam.position).sub(PIVOT);
    lookOffset.copy(look).sub(PIVOT);
    camOffset.applyAxisAngle(axisY, view.yaw);
    lookOffset.applyAxisAngle(axisY, view.yaw);
    dirV.copy(lookOffset).sub(camOffset).normalize();
    rightV.crossVectors(dirV, axisY).normalize();
    // Camera height while pitching is PIVOT.y + A cos p + B sin p, so solve
    // the allowed pitch interval that keeps the camera above the floor.
    backV.crossVectors(rightV, axisY);
    const A = camOffset.y,
      B = camOffset.dot(backV);
    const reach = Math.hypot(A, B) || 1;
    const need = numClamp((FLOOR_Y - PIVOT.y) / reach, -1, 1);
    const spread = Math.acos(need),
      center = Math.atan2(B, A);
    pitchBounds.lo = Math.max(PITCH_LO, center - spread);
    pitchBounds.hi = Math.min(PITCH_HI, center + spread);
    target.pitch = numClamp(target.pitch, pitchBounds.lo, pitchBounds.hi);
    view.pitch = numClamp(view.pitch, pitchBounds.lo, pitchBounds.hi);
    if (drag && !drag.pan) drag.start.pitch = numClamp(drag.start.pitch, pitchBounds.lo, pitchBounds.hi);
    view.yaw += (target.yaw - view.yaw) * ease;
    view.pitch += (target.pitch - view.pitch) * ease;
    view.zoom += (target.zoom - view.zoom) * ease;
    view.panX += (target.panX - view.panX) * ease;
    view.panY += (target.panY - view.panY) * ease;
    if (!drag && Math.abs(view.yaw) > Math.PI && Math.abs(target.yaw - view.yaw) < 0.03) {
      const turns = Math.round(view.yaw / (Math.PI * 2)) * Math.PI * 2;
      view.yaw -= turns;
      target.yaw -= turns;
    }
    if (
      !drag &&
      Math.abs(target.yaw - view.yaw) < 0.0005 &&
      Math.abs(target.pitch - view.pitch) < 0.0005 &&
      Math.abs(target.zoom - view.zoom) < 0.0005 &&
      Math.abs(target.panX - view.panX) < 0.0005 &&
      Math.abs(target.panY - view.panY) < 0.0005
    ) {
      view.yaw = target.yaw;
      view.pitch = target.pitch;
      view.zoom = target.zoom;
      view.panX = target.panX;
      view.panY = target.panY;
      settled = true;
    }
    camOffset.applyAxisAngle(rightV, -view.pitch);
    lookOffset.applyAxisAngle(rightV, -view.pitch);
    camOffset.multiplyScalar(1 / view.zoom);
    lookOffset.multiplyScalar(1 / view.zoom);
    cam.position.copy(PIVOT).add(camOffset);
    look.copy(PIVOT).add(lookOffset);
    dirV.subVectors(look, cam.position).normalize();
    rightV.crossVectors(dirV, axisY).normalize();
    upV.crossVectors(rightV, dirV).normalize();
    const halfH = look.distanceTo(cam.position) * Math.tan((cam.fov * Math.PI) / 360);
    const shiftX = view.panX * halfH,
      shiftY = view.panY * halfH;
    cam.position.addScaledVector(rightV, shiftX).addScaledVector(upV, shiftY);
    look.addScaledVector(rightV, shiftX).addScaledVector(upV, shiftY);
    // 与文闪相同的高速削弱：先量出这一帧目标机位在 1080 参考像素下的移动速度。
    let speedPx = 0;
    if (haveCamSample && step > 0.001) {
      const moved =
        cam.position.distanceTo(lastCamSample) + look.distanceTo(lastLookSample);
      speedPx = Math.min(6000, (moved * 0.5 * 1080) / (2 * Math.max(0.001, halfH) * step));
    }
    lastCamSample.copy(cam.position);
    lastLookSample.copy(look);
    haveCamSample = true;
    const impact = updateImpact(time, frame, speedPx);
    const pxWorld = halfH / 540;
    if (impact.pxX || impact.pxY) {
      const ix = impact.pxX * pxWorld,
        iy = -impact.pxY * pxWorld;
      cam.position.addScaledVector(rightV, ix).addScaledVector(upV, iy);
      look.addScaledVector(rightV, ix).addScaledVector(upV, iy);
    }
    cam.lookAt(look);
    cam.rotateZ(0.014 * swing * (1 - wide) + 0.009 * track - 0.032 * focusIn + impact.roll);
    if (Math.abs(impact.zoom - 1) > 0.0001) {
      cam.zoom = numClamp(impact.zoom, 0.5, 2);
      cam.updateProjectionMatrix();
    }
    cam.updateMatrixWorld();
    const autoSpin = spinning && !returning;
    const lensMs = Math.max(0, frame.turnMs ?? 900);
    const lensOn = autoSpin && elapsed * 1000 < lensMs;
    const turnMask = Number.isFinite(frame.turnStyles) ? Math.trunc(frame.turnStyles) & 255 : (1 << 2) | (1 << 3);
    const turnModes = [];
    for (let i = 0; i < 8; i++) if (turnMask & (1 << i)) turnModes.push(i);
    if (autoSpin && !turnWasActive) {
      turnSeed = 1 + Math.floor(Math.random() * 997);
      lastTurnMode = -1;
      turnEnergy = 0;
    }
    turnWasActive = autoSpin;
    turnEnergy = numClamp(turnEnergy + (lensOn ? step * 3.2 : -step * 3.4), 0, 1);
    const turnFx = clamp((frame.turnFx ?? 75) / 75, 0, 1.5);
    const turnPower = clamp(turnEnergy * turnFx * 0.4, 0, 0.6);
    if (autoSpin && (lastTurnMode < 0 || !(turnMask & (1 << lastTurnMode)))) {
      lastTurnMode = turnModes.length
        ? turnModes[Math.floor(hashTurn(turnSeed * 2.17) * turnModes.length) % turnModes.length]
        : -1;
    }
    const turnMode = turnModes.length && lastTurnMode >= 0 ? lastTurnMode : 0;
    optical.uniforms.lensTurn.value.set(turnModes.length ? turnPower : 0, turnMode, time + turnSeed * 3.7);
    const glow = frame.glow / 0.65;
    bloom.enabled = glow > 0;
    bloom.strength = bloomStrength * glow * (starved ? 0.72 : 1);
    const audio = clamp(frame.audioPulse ?? 1, 0, 1.5);
    const pan = clamp(Math.abs(speed));
    const rigBeat = rig.aim(time, angle + view.yaw, pan, heat.value, bassLevel, frame.spotlights * fade, fadePalette, beat, {
      styles: frame.lightStyles ?? 63,
      random: frame.lightRandom !== false,
      every: frame.lightEvery ?? 8,
      glide: frame.lightGlide ?? 0.8,
      audio,
      audioOff: audio <= 0.0001,
      styleSource: frame.styleSource ?? 'beat',
      beamSource: frame.beamSource ?? 'beat',
    });
    illuminate(time, (1 + flash * 0.81) * fade, flash, fade, glow, frame, rigBeat.flash);
    r.toneMappingExposure = (1 + 0.11 * flash) * (0.84 + 0.16 * fade);
    const flickerProb = clamp(frame.flicker ?? 0.3, 0, 1);
    for (const screen of screens) {
      const { no, mat, update, tile, hero, lyric } = screen;
      update(frame);
      tuneScreen(screen, frame, pan, bassLevel);
      let p = lyric ? 1.32 : 0.41 + 0.16 * bassLevel + 0.08 * Math.cos(time * Math.PI + no);
      if (tile >= 0) p += 0.32 * Math.sin(Math.PI * frame.progress[tile]);
      if (no === 1 || no === 202) p = 0.78;
      if (hero) p = (1.26 * fade + 0.18 * flash) * (0.75 + 0.25 * smooth((stageClock - 0.52) / 0.29));
      else if (no >= 200) p *= 0.22 + 0.77 * smooth((stageClock - 0.59) / 0.3);
      if (!reduced && flickerProb > 0.0001 && no !== 1 && no !== 202) {
        const f = tvFlicker(no, time, flickerProb);
        if (f !== 1) p *= hero ? 1 + (f - 1) * 0.55 : f;
      }
      mat.color.setScalar(p);
    }
    motes.rotation.y = (time * Math.PI) / 36.8;
    side.intensity = 4 + bassLevel * 1.5;
    rim.intensity = 3 + bassLevel * 1.2;

    if (syncTransparency()) {
      // 透明模式绕过强制 alpha=1 的 Optical/Bloom/Output 后处理链，
      // 直接以透明清屏渲染前景；Bloom 的亮部泛光与光学辉光随之省略。
      r.setClearColor(0x000000, 0);
      r.setRenderTarget(null);
      r.render(scene, cam);
    } else {
      r.setClearColor(0x000000, 1);
      composer.render();
    }
    transparencyDirty = false;
    return angle;
  }

  function resize() {
    const [w, h] = size();
    if (w !== output.width || h !== output.height) {
      r.setSize(w, h, false);
      cam.aspect = w / h;
      cam.updateProjectionMatrix();
      composer.setSize(w, h);
      optical.uniforms.lampAspect.value = w / h;
      if (fxaa) fxaa.uniforms.resolution.value.set(1 / w, 1 / h);
    }
    syncBloom(w, h);
  }
  const onGpuStarved = (event) => {
    const next = !!event.detail?.starved;
    if (next === starved) return;
    starved = next;
    quality = starved ? 0.68 : 1;
    resize();
  };
  window.addEventListener('zilux2:gpu-starved', onGpuStarved);
  function dispose() {
    window.removeEventListener('zilux2:gpu-starved', onGpuStarved);
    offTransparency();
    main.classList.remove('is-lyric-transparent');
    if (transparencyView) {
      if (transparencyView.classList.contains('is-signal')) transparencyView.classList.remove('is-lyric-transparent');
      transparencyView = null;
    }
    controls.abort();
    const resources = new Set([...imgs, soft]);
    scene.traverse((o) => {
      if (o.geometry) resources.add(o.geometry);
      if (o.isInstancedMesh) resources.add(o);
      for (const mat of Array.isArray(o.material) ? o.material : [o.material]) {
        if (!mat) continue;
        resources.add(mat);
        for (const v of Object.values(mat)) if (v?.isTexture) resources.add(v);
      }
    });
    for (const item of resources) item.dispose();
    for (const pass of composer.passes) pass.dispose?.();
    composer.dispose();
    r.dispose();
    r.forceContextLoss();
  }
  return {
    resize,
    draw: render,
    needsFrame,
    dispose,
    viewState: () => ({ ...view, target: { ...target }, settled, dragging: !!drag, lastInput }),
  };
}
