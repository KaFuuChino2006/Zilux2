import type { InkflightSettings } from './settings';
import { smooth, type Cue, type Guide, type Point } from './score';
import type { Layout } from './lettering';
import { sampleStrand, threadClock, type Thread } from './thread';

export type Geometry = { layout: Layout; thread: Thread };

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
function wrapPi(angle: number) {
  let a = angle % (Math.PI * 2);
  if (a > Math.PI) a -= Math.PI * 2;
  if (a < -Math.PI) a += Math.PI * 2;
  return a;
}

// 线头：按各股弧长加权的质心。多股线（丝带/分叉/排线/取景框）取质心，
// split 的两股向心收拢时质心自然落在中间。
function tipAt(geometry: Geometry, f: number, retreat: number): Point | null {
  let x = 0, y = 0, z = 0, mass = 0;
  for (const strand of geometry.thread) {
    const point = sampleStrand(strand, strand.total * f * (1 - .33 * retreat));
    const weight = Math.max(1e-3, strand.total);
    x += point.x * weight; y += point.y * weight; z += point.z * weight; mass += weight;
  }
  if (!mass) return null;
  return { x: x / mass, y: y / mass, z: z / mass };
}

/**
 * 路线 6「线条引导」的单句镜头偏移量。纯函数：只读 cue、缓存的 layout/thread 几何、
 * ms 与设置。线头还在画外或停笔后权重回落，镜头回到基础手持呼吸。
 */
export function guideForCue(cue: Cue, geometry: Geometry, ms: number,
  options: InkflightSettings, width: number, height: number, quiet: boolean): Guide | null {
  const { thread, layout } = geometry;
  if (!thread.length) return null;
  const span = Math.max(1, cue.end - cue.start);
  const line = cue.shot.line;
  const clock = threadClock(cue, ms, options, quiet);
  const attached = clock.attached;
  const lastBeat = cue.beats.at(-1)?.at ?? cue.end;
  const retreat = !quiet && line === 'split' ?
    smooth(((ms - lastBeat) / Math.max(1, cue.end - lastBeat) - .27) / .69) : 0;
  const f = attached ? smooth((ms - cue.start) / (span * .92)) : clock.draw;
  const head = tipAt(geometry, f, retreat);
  if (!head) return null;
  const back = tipAt(geometry, Math.max(0, f - .14), retreat) ?? head;
  const back2 = tipAt(geometry, Math.max(0, f - .3), retreat) ?? back;
  const chordX = head.x - back.x, chordY = head.y - back.y;
  const chord = Math.hypot(chordX, chordY);
  const ux = chord > 1e-3 ? chordX / chord : 0;
  const uy = chord > 1e-3 ? chordY / chord : 0;
  const thetaHead = Math.atan2(chordY, chordX);
  const thetaBack = Math.atan2(back.y - back2.y, back.x - back2.x);
  const kappa = chord > 1e-3 && Math.hypot(back.x - back2.x, back.y - back2.y) > 1e-3
    ? clamp(wrapPi(thetaHead - thetaBack) * 1.2, -1.2, 1.2) : 0;

  // 文字四周的安全框：镜头最多把文字整体挪走这么多，保证字不出画、仍可读。
  const extX = Math.max(-layout.left, layout.right);
  const extY = Math.max(-layout.top, layout.bottom);
  const safeX = Math.max(60, Math.min(150, width * .45 - extX - 18));
  const safeY = Math.max(40, Math.min(100, height * .45 - extY - 16));
  const hx = safeX * Math.tanh(head.x / safeX);
  const hy = safeY * Math.tanh(head.y / safeY);
  // 线头还在画内才跟：起笔/收笔甩到画外时权重归零，镜头回到基础手持呼吸。
  const ratio = Math.max(Math.abs(head.x) / (width * .42), Math.abs(head.y) / (height * .42));
  const stage = 1 - smooth((ratio - 1.02) / .35);
  const penEnd = clock.entrance + clock.duration * options.drawTime / 100;
  const time = attached
    ? smooth((ms - cue.start + 140) / Math.min(380, span * .35))
    : line === 'frame' ? 1 : 1 - .55 * smooth((ms - penEnd) / Math.max(260, span * .28));
  const weight = clamp(stage * time, 0, 1);
  const bump = smooth(f / .42) * (1 - smooth((f - .58) / .42));

  let side = -.62 * hx;
  let up = -.46 * hy;
  let roll = .10 * kappa - .24 * ux * uy;
  let yaw = -.14 * ux;
  let pitch = -.14 * uy;
  let logZoom = .07 * bump - .05 * clamp(head.z / 90, -1, 1) * bump - .08 * retreat;
  if (line === 'hatch') { side *= .7; up *= .8; roll *= .6; }
  if (line === 'slash' || line === 'stitch' || line === 'guide') { side *= 1.2; yaw *= 1.15; }
  if (line === 'ramp') { up *= 1.15; pitch *= 1.2; }
  if (line === 'orbit' || line === 'coil') roll += .06 * Math.sin(Math.PI * 2 * f);
  if (line === 'frame') {
    // 取景框：先轻轻拉远让框落位，再随框合拢推近；画面回正。
    const k = smooth((f - .25) / .6);
    side *= k; up *= k; yaw *= k; pitch *= k;
    roll = 0;
    logZoom = -.07 * (1 - smooth(f / .4)) + .085 * bump;
  }
  const w = weight;
  return {
    side: clamp(side * w, -safeX * 1.1, safeX * 1.1),
    up: clamp(up * w, -safeY * 1.1, safeY * 1.1),
    roll: clamp(roll * w, -.14, .14),
    yaw: clamp(yaw * w, -.13, .13),
    pitch: clamp(pitch * w, -.12, .12),
    logZoom: clamp(logZoom * w, -.18, .18),
    ux: chord > 1e-3 ? ux * w : 0,
    uy: chord > 1e-3 ? uy * w : 0,
    weight: w,
  };
}

/** 句间 cut：旧句的引导按 hand 交棒给新句，中段整体收敛 35% 给切镜自身让路。 */
export function blendGuides(a: Guide, b: Guide, hand: number, slide: number): Guide {
  const mute = 1 - .35 * 4 * slide * (1 - slide);
  const pure = hand <= 0 ? a : hand >= 1 ? b : null;
  if (pure) {
    if (mute === 1) return pure;
    return {
      side: pure.side * mute, up: pure.up * mute, roll: pure.roll * mute, yaw: pure.yaw * mute,
      pitch: pure.pitch * mute, logZoom: pure.logZoom * mute, ux: pure.ux, uy: pure.uy,
      weight: pure.weight * mute,
    };
  }
  const keep = 1 - hand;
  const pick = (key: 'side' | 'up' | 'roll' | 'yaw' | 'pitch' | 'logZoom') =>
    (a[key] * keep + b[key] * hand) * mute;
  const weightA = a.weight * keep, weightB = b.weight * hand;
  const denom = weightA + weightB;
  const ux = denom > 1e-4 ? (a.ux * weightA + b.ux * weightB) / denom : 0;
  const uy = denom > 1e-4 ? (a.uy * weightA + b.uy * weightB) / denom : 0;
  return {
    side: pick('side'), up: pick('up'), roll: pick('roll'), yaw: pick('yaw'), pitch: pick('pitch'),
    logZoom: pick('logZoom'), ux, uy, weight: Math.min(1, denom) * mute,
  };
}
