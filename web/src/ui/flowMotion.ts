import type { FlowSettings } from './flowSettings';
import { flowHash } from './stageHash';
export { flowHash };

export type FlowCurve = [number, number, number, number];

/** 滑动换版的行进距离（按画幅计）：新版从上游滑到正中，旧版从正中滑到下游。 */
export const SLIDE_TRAVEL = 0.55;

/** 滑动换版两版共享同一条镜头：同一进度下新版与旧版位移对称，两版之间保持固定间距。
 *  progress 传已按镜头曲线缓动的进度（0→1），旧版在 0 时居中、1 时退到下游。 */
export function slidePoses(angle:number, progress:number, width:number, height:number, intensity:number) {
  const p = Math.min(1, Math.max(0, progress));
  const dx = Math.cos(angle) * width * SLIDE_TRAVEL * intensity;
  const dy = Math.sin(angle) * height * SLIDE_TRAVEL * intensity;
  return {incoming:{x:-dx*(1-p), y:-dy*(1-p)}, outgoing:{x:dx*p, y:dy*p}};
}

/** 拼合的运动曲线，都是 CSS 语义的 cubic-bezier(x1,y1,x2,y2) 控制点。 */
export const FLOW_CURVE_DEFAULTS: Record<'contentCurve' | 'exitCurve' | 'cameraCurve' | 'cameraZoomCurve', FlowCurve> = {
  // 内容进场：从快到慢的缓出曲线——起手就带着速度滑入，整段持续减速、平缓落位。
  contentCurve: [0.215, 0.61, 0.355, 1],
  // 文字退场：慢起、加速、缓停。先轻轻抽离再被带走，不抢下一句的进场。
  exitCurve: [0.65, 0, 0.35, 1],
  // 镜头平移/旋转：对称的慢起慢停，后半段不再提前收住。
  cameraCurve: [0.42, 0, 0.58, 1],
  // 镜头缩放：对称的慢进慢出。
  cameraZoomCurve: [0.42, 0, 0.58, 1],
};

export function readFlowCurve(value: unknown, fallback: readonly number[]): FlowCurve {
  if (!Array.isArray(value) || value.length !== 4) return [...fallback] as FlowCurve;
  const nums = value.map((item) => Number(item));
  if (!nums.every((item) => Number.isFinite(item))) return [...fallback] as FlowCurve;
  return [
    Math.min(1, Math.max(0, nums[0]!)),
    Math.min(1.4, Math.max(-0.4, nums[1]!)),
    Math.min(1, Math.max(0, nums[2]!)),
    Math.min(1.4, Math.max(-0.4, nums[3]!)),
  ];
}

/** cubic-bezier(x1,y1,x2,y2) → 进度。x 保持单调，二分反解，y 允许轻微过冲。 */
export function flowCurveValue(curve: readonly number[], progress: number): number {
  const p = Math.min(1, Math.max(0, progress));
  if (p <= 0) return 0;
  if (p >= 1) return 1;
  const x1 = curve[0] ?? 0.215, y1 = curve[1] ?? 0.61, x2 = curve[2] ?? 0.355, y2 = curve[3] ?? 1;
  const curveX = (t: number): number => 3 * (1 - t) * (1 - t) * t * x1 + 3 * (1 - t) * t * t * x2 + t * t * t;
  const curveY = (t: number): number => 3 * (1 - t) * (1 - t) * t * y1 + 3 * (1 - t) * t * t * y2 + t * t * t;
  let lo = 0, hi = 1, t = p;
  // 高精度反解：曲线进场起手阶段斜率很大，x 上 1e-4 的误差会被放大成
  // 速度抖动（帧间看着像轻微卡顿），这里收紧到 1e-7 并给足迭代。
  for (let i = 0; i < 32; i += 1) {
    const guess = curveX(t);
    if (Math.abs(guess - p) < 1e-7) break;
    if (guess < p) lo = t;
    else hi = t;
    t = (lo + hi) / 2;
  }
  return curveY(t);
}

/** cubic-bezier 曲线的局部斜率 d(进度)/d(时间)。入场/句内/退场的速度衔接用它对齐端点。 */
export function flowCurveSlope(curve: readonly number[], progress: number): number {
  const p = Math.min(1, Math.max(0, progress));
  const x1 = curve[0] ?? 0.215, y1 = curve[1] ?? 0.61, x2 = curve[2] ?? 0.355, y2 = curve[3] ?? 1;
  const at = (t: number): number => {
    const dx = 3 * (1 - t) * (1 - t) * x1 + 6 * (1 - t) * t * (x2 - x1) + 3 * t * t * (1 - x2);
    const dy = 3 * (1 - t) * (1 - t) * y1 + 6 * (1 - t) * t * (y2 - y1) + 3 * t * t * (1 - y2);
    return Math.abs(dx) < 1e-7 ? 0 : dy / dx;
  };
  if (p <= 0) return at(0);
  if (p >= 1) return at(1);
  const curveX = (t: number): number => 3 * (1 - t) * (1 - t) * t * x1 + 3 * (1 - t) * t * t * x2 + t * t * t;
  let lo = 0, hi = 1, t = p;
  for (let i = 0; i < 28; i += 1) {
    const guess = curveX(t);
    if (Math.abs(guess - p) < 1e-6) break;
    if (guess < p) lo = t;
    else hi = t;
    t = (lo + hi) / 2;
  }
  return at(t);
}

/** Names describe the edge the artwork enters from, in screen coordinates. */
export function applyFlowMotion(shot:FlowMove,settings:FlowSettings,seed:string):void {
 const sample=flowHash(`${seed}:${shot.id}:motion`);
 const choose=<T>(items:readonly T[])=>items[sample%items.length]!;
 let direction:string;
 if(settings.motion==='horizontal')direction=settings.horizontalDirection==='random'?choose(['left','right']):settings.horizontalDirection;
 else if(settings.motion==='vertical')direction=settings.verticalDirection==='random'?choose(['up','down']):settings.verticalDirection;
 else if(settings.motion==='diagonal')direction=settings.diagonalDirection==='random'?choose(['top-left','top-right','bottom-left','bottom-right']):settings.diagonalDirection;
 else if(settings.motion==='rotation')direction=settings.rotationDirection==='random'?choose(['clockwise','counterclockwise']):settings.rotationDirection;
 else direction=choose(['left','right','up','down','top-left','top-right','bottom-left','bottom-right','clockwise','counterclockwise']);
 shot.cameraMotion=direction==='clockwise'||direction==='counterclockwise'?'rotation':'slide';
 if(shot.cameraMotion==='rotation'){
  const sign=direction==='clockwise'?1:-1;
  const zoom=settings.rotationZoom==='random'||!settings.rotationZoom
    ? (flowHash(`${seed}:${shot.id}:rotation-zoom`)%2===0?'in':'out') : settings.rotationZoom;
  shot.flowAngle=0;
  shot.rotationSign=sign;
  shot.camera={x:0,y:0,zoom:zoom==='in'?1.04:zoom==='out'?1.32:1.14,rotation:-sign*0.26};
  shot.cameraEnd={x:0,y:0,zoom:zoom==='in'?1.32:zoom==='out'?1.04:1.14,rotation:sign*0.24};
  return;
 }
  const angles:Record<string,number>={left:0,right:Math.PI,up:Math.PI/2,down:-Math.PI/2,'top-left':Math.PI/4,'top-right':Math.PI*3/4,'bottom-left':-Math.PI/4,'bottom-right':-Math.PI*3/4};
  shot.flowAngle=angles[direction]!;
  // 单向前进的镜头单位：位移、推近幅度都按「强度 1」给足（0.55 画幅 + 0.72→1 推近），
  // 强度滑块再整体放大。终点回到正中/原始比例，句内停留时画面不会偏在一边。
  shot.camera.x=-Math.cos(shot.flowAngle)*SLIDE_TRAVEL;shot.camera.y=-Math.sin(shot.flowAngle)*SLIDE_TRAVEL;
  shot.camera.zoom=0.72;
  shot.cameraEnd.x=0;shot.cameraEnd.y=0;
  shot.cameraEnd.zoom=1;
  shot.camera.rotation=shot.cameraEnd.rotation=0;
  shot.rotationSign=undefined;
}

type Camera = {x:number;y:number;zoom:number;rotation:number};
export interface FlowMove {
  id:string;
  camera:Camera;
  cameraEnd:Camera;
  cameraMotion:'rotation'|'slide';
  flowAngle:number;
  rotationSign?:number;
}

export function moveFor(id:string, settings:FlowSettings, seed:string):FlowMove {
  const start={x:0,y:0,zoom:1,rotation:0};
  const move:FlowMove={id,camera:start,cameraEnd:{...start},flowAngle:0,cameraMotion:'slide'};
  applyFlowMotion(move,settings,seed);
  return move;
}

/** 绝对时间采样，不依赖上一帧的位移，拖到同一时刻会得到同样的镜头。 */
export function cameraAt(move:FlowMove, progress:number, width:number, height:number,
  intensity:number, panCurve:number|readonly number[], zoomCurve:number|readonly number[]) {
  const p=Math.min(1,Math.max(0,progress));
  // 曲线参数走 cubic-bezier；旧的数值参数保留五次 smootherstep 混合，兼容旧调用。
  const travel=(curve:number|readonly number[])=>{
    if(Array.isArray(curve))return flowCurveValue(curve,p);
    const amount=curve as number;
    const w=Math.min(1,Math.max(0,amount)*1.6);
    const quintic=p*p*p*(p*(p*6-15)+10);
    return p+w*(quintic-p);
  };
  const pan=travel(panCurve),zoom=travel(zoomCurve);
  const a=move.camera,b=move.cameraEnd;
  return {
    x:width*(.5+intensity*(a.x+(b.x-a.x)*pan)),
    y:height*(.5+intensity*(a.y+(b.y-a.y)*pan)),
    scale:1+intensity*(a.zoom-1+(b.zoom-a.zoom)*zoom),
    rotation:(move.rotationSign??0)*intensity*(pan-.5)*1.24,
  };
}

export type FlowPose = {x:number;y:number;scale:number;rotation:number};

/** 连续漂移镜头：多条不可公度的慢波叠加，任何时刻都有速度，拖到同一时刻得到同一结果。
 *  返回相对正中的平移/滚转/呼吸缩放增量，由各层按深度系数响应。 */
export function flowDrift(seed:string, time:number, width:number, height:number, intensity:number, amount=1):FlowPose {
  const phase=(k:number)=>Math.PI*2*(flowHash(`${seed}:drift:${k}`)/4294967295);
  const strength=intensity*amount;
  return {
    // 振幅与频率都抬到肉眼可感的量级：句内任何时刻都有持续位移，
    // 同时保持慢速、可读，不变成抖动。
    x: width*.034*strength*(Math.sin(time*.47+phase(0))*.62+Math.sin(time*.81+phase(1))*.38),
    y: height*.040*strength*(Math.sin(time*.41+phase(2))*.62+Math.sin(time*.73+phase(3))*.38),
    scale: 1+.055*strength*(Math.sin(time*.31+phase(6))*.6+Math.sin(time*.53+phase(7))*.4),
    rotation: .065*strength*(Math.sin(time*.37+phase(4))*.64+Math.sin(time*.59+phase(5))*.36),
  };
}

/** 视差层：同一架镜头下，远处图层（depth<1）的平移/缩放/旋转都按比例减小。 */
export function layerPose(pose:FlowPose, depth:number, width:number, height:number):FlowPose {
  return {
    x: width*.5+(pose.x-width*.5)*depth,
    y: height*.5+(pose.y-height*.5)*depth,
    scale: 1+(pose.scale-1)*depth,
    rotation: pose.rotation*depth,
  };
}
