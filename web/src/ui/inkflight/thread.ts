import type { InkflightSettings } from './settings';
import { limit } from '../kineticScore';
import { mix, smooth, type Cue, type Lens, type Point } from './score';
import type { Layout } from './lettering';

type Context = CanvasRenderingContext2D;
type Vertex = [number, number, number];
type Bead = Point & { s: number; size: number; star: boolean };
type Strand = { points: Point[]; length: number[]; total: number; reverse: boolean; beads?: Bead[] };
export type Thread = Strand[];
export type ThreadClock = { draw: number; head: number; entrance: number; duration: number; attached: boolean };

// Sample a chain of cubic curves in object space and store arc length.
// The pen advances by distance so a tight loop doesn't stall at either cusp.
function strand(start: Vertex, curves: Vertex[][], reverse = false): Strand {
  const points: Point[] = [{ x: start[0], y: start[1], z: start[2] }];
  const length = [0];
  let total = 0;
  for (const [b, c, d] of curves) {
    for (let j = 1; j <= 26; j++) {
      const t = j / 26, u = 1 - t;
      const at = (k: number) => u ** 3 * start[k] + 3 * u * t * (u * b[k] + t * c[k]) + t ** 3 * d[k];
      const x = at(0), y = at(1), z = at(2), prev = points.at(-1)!;
      total += Math.hypot(x - prev.x, y - prev.y, z - prev.z);
      points.push({ x, y, z });
      length.push(total);
    }
    start = d;
  }
  return { points, length, total, reverse };
}

function chain(points: Point[], reverse = false): Strand {
  const length = [0];
  let total = 0;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i];
    total += Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);
    length.push(total);
  }
  return { points, length, total: Math.max(total, 1e-4), reverse };
}

function polyline(vertices: Vertex[], reverse = false): Strand {
  return chain(vertices.map(([x, y, z]) => ({ x, y, z })), reverse);
}

// Catmull-Rom through a vertex list: a smooth thread that still passes
// through every glyph center (used by the needle-and-thread weave).
function spline(vertices: Vertex[], samples = 8, reverse = false): Strand {
  const n = vertices.length;
  if (n < 2) return polyline(vertices, reverse);
  const points: Point[] = [{ x: vertices[0][0], y: vertices[0][1], z: vertices[0][2] }];
  for (let i = 0; i < n - 1; i++) {
    const p0 = vertices[Math.max(0, i - 1)], p1 = vertices[i];
    const p2 = vertices[i + 1], p3 = vertices[Math.min(n - 1, i + 2)];
    for (let j = 1; j <= samples; j++) {
      const t = j / samples, t2 = t * t, t3 = t2 * t;
      const at = (k: number) => .5 * (2 * p1[k] + (-p0[k] + p2[k]) * t
        + (2 * p0[k] - 5 * p1[k] + 4 * p2[k] - p3[k]) * t2 + (-p0[k] + 3 * p1[k] - 3 * p2[k] + p3[k]) * t3);
      points.push({ x: at(0), y: at(1), z: at(2) });
    }
  }
  return chain(points, reverse);
}

// A helix wound around the sentence: parameter along x, circular in y/z.
function helix(x0: number, x1: number, cy: number, ry: number, rz: number,
  turns: number, phase: number): Strand {
  const steps = Math.max(72, Math.round(turns * 36));
  const points: Point[] = [];
  const sweep = Math.PI * 2 * turns;
  for (let i = 0; i <= steps; i++) {
    const u = i / steps;
    const angle = phase + sweep * u;
    points.push({ x: mix(x0, x1, u), y: cy + Math.sin(angle) * ry, z: Math.cos(angle) * rz });
  }
  return chain(points);
}

function ellipse(cx: number, cy: number, rx: number, ry: number, depth: number,
  tilt: number, from: number, to: number): Strand {
  const points: Point[] = [];
  const length = [0];
  let total = 0, previous: Point | undefined;
  const steps = 72;
  for (let i = 0; i <= steps; i++) {
    const angle = from + (to - from) * i / steps;
    const x = rx * Math.cos(angle), y = ry * Math.sin(angle);
    const point = {
      x: cx + x * Math.cos(tilt) - y * Math.sin(tilt),
      y: cy + x * Math.sin(tilt) + y * Math.cos(tilt),
      z: Math.sin(angle) * depth,
    };
    if (previous) {
      total += Math.hypot(point.x - previous.x, point.y - previous.y, point.z - previous.z);
      length.push(total);
    }
    points.push(point);
    previous = point;
  }
  return { points, length, total, reverse: false };
}

// Beads along a strand: fixed arc-length steps, deterministic size variation,
// every sixth a four-point star. Computed once with the route.
function beads(path: Strand, gap: number): Bead[] {
  const out: Bead[] = [];
  const count = Math.max(3, Math.floor(path.total / gap));
  for (let i = 0; i <= count; i++) {
    const s = (path.total * i) / count;
    const p = sample(path, s);
    const f = Math.sin(i * 12.9898 + 4.1414) * 43758.5453;
    const noise = f - Math.floor(f);
    out.push({ ...p, s, size: .68 + .62 * noise, star: i % 6 === 3 });
  }
  return out;
}

function sample(strand: Strand, distance: number): Point {
  const { points, length, total } = strand;
  const d = Math.max(0, Math.min(total, distance));
  let lo = 0, hi = length.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (length[mid] <= d) lo = mid;
    else hi = mid;
  }
  const span = length[hi] - length[lo];
  const t = span > 1e-6 ? (d - length[lo]) / span : 0;
  const a = points[lo], b = points[hi];
  return { x: mix(a.x, b.x, t), y: mix(a.y, b.y, t), z: mix(a.z, b.z, t) };
}

/** The mean of every strand's tip at an arc-length fraction (0..1). */
export function threadHead(path: Thread, progress: number): Point | null {
  if (!path.length) return null;
  const p = limit(progress);
  let x = 0, y = 0, z = 0;
  for (const item of path) {
    const point = sample(item, item.total * p);
    x += point.x; y += point.y; z += point.z;
  }
  return { x: x / path.length, y: y / path.length, z: z / path.length };
}

/** Point on a single strand at an arbitrary arc distance. */
export function sampleStrand(strand: Thread[number], distance: number): Point {
  return sample(strand, distance);
}

// 显式 boolean 返回类型：避免 TS 把箭头函数推断成类型谓词而把其它分支的 line 收窄掉。
// 穿针：线头跟着每一拍往下缝——唱到第 k 个字，线头正好穿过第 k 个字。
function weaveReveal(cue: Cue, ms: number): number {
  const { beats } = cue;
  const n = Math.max(1, beats.length);
  const first = beats[0]?.at ?? cue.start;
  const last = beats.at(-1)?.at ?? cue.end;
  const start = first - 180;
  const end = Math.max(last + 60, Math.min(cue.end - 120, last + 180));
  if (ms <= start) return 0;
  if (ms >= end) return 1;
  const at = (k: number) => Math.min(end, beats[k].at + 90);
  if (ms < at(0)) return smooth((ms - start) / Math.max(60, at(0) - start)) / (n + 1);
  for (let k = 0; k < n; k++) {
    const from = at(k), to = k + 1 < n ? at(k + 1) : end;
    if (ms <= to) {
      const a = (k + 1) / (n + 1), b = k + 2 > n ? 1 : (k + 2) / (n + 1);
      const u = to > from ? (ms - from) / (to - from) : 1;
      return a + (b - a) * smooth(u);
    }
  }
  return 1;
}

const attachedLine = (line: string): boolean => line === 'loop' || line === 'tail' || line === 'bookmark';
const crossingLine = (line: string): boolean => line === 'knot' || line === 'hook';
const orbitalLine = (line: string): boolean => line === 'orbit' || line === 'coil' || line === 'braid';
const cuttingLine = (line: string): boolean => line === 'slash' || line === 'stitch' || line === 'weave' || line === 'bolt';

/**
 * Shared clock for the thread stroke and the camera guide. `draw` is the
 * stroke reveal (0..1) used by drawThread; `head` is where the pen head sits
 * along the strand for the camera: attached lines (loop/tail) sweep the whole
 * cue, everything else follows its own stroke reveal.
 */
export function threadClock(cue: Cue, ms: number, options: InkflightSettings, quiet: boolean): ThreadClock {
  const { beats, focus, shot } = cue;
  const span = Math.max(1, cue.end - cue.start);
  const at = beats[focus]?.at ?? cue.start;
  const line = shot.line;
  const attached = attachedLine(line);
  const crossing = crossingLine(line);
  const orbit = orbitalLine(line);
  const cut = cuttingLine(line);
  const entrance =
    orbit ? cue.start - 410 :
    line === 'hatch' ? at - 300 :
    crossing ? cue.start - (line === 'hook' ? 545 : 230) :
    line === 'frame' ? cue.start - 330 :
    line === 'dotted' ? at - 460 :
    line === 'guide' ? at - 430 :
    at - (cut ? 305 : 537);
  const duration =
    orbit ? Math.min(1550, .95 * span) :
    line === 'hatch' ? Math.min(720, .7 * span) :
    crossing ? Math.min(1480, .95 * span) :
    line === 'frame' ? Math.min(1020, .82 * span) :
    line === 'dotted' ? Math.min(1120, .86 * span) :
    line === 'brush' ? Math.min(960, .8 * span) :
    line === 'bolt' ? Math.min(560, .52 * span) :
    line === 'guide' ? Math.min(940, .82 * span) :
    line === 'weave' ? Math.min(980, .82 * span) :
    Math.min(920, .78 * span);
  const draw = quiet || attached ? 1
    : line === 'weave'
      ? weaveReveal(cue, entrance + (ms - entrance) / Math.max(.1, options.drawTime / 100))
      : smooth((ms - entrance) / (duration * options.drawTime / 100));
  const head = quiet ? 1 : attached ? smooth((ms - cue.start) / span) : draw;
  return { draw, head, entrance, duration, attached };
}

export function route(cue: Cue, layout: Layout, width: number): Thread {
  const { upper, main, letters, left, right, top, bottom } = layout;
  const x = main.x, y = main.y;
  const r = Math.max(width * .84, 1060);
  const u = upper.x, v = upper.y;
  const last = letters.at(-1)!;
  const end = last.x, low = last.y;
  const turn = Number.isFinite(cue.turn) ? Math.max(0, Math.min(1, cue.turn)) : 0;
  switch (cue.shot.line) {
    case 'loop': {
      const m = letters[Math.min(1, letters.length - 1)];
      const a = m.x, b = m.y;
      return [strand([-r, b + 358, -83], [
        [[-560, b + 82, -61], [a - 179, b + 112, -70], [a - 116, b + 19, 11]],
        [[a - 76, b - 47, 59], [a - 54, b - 187, 71], [a + 87, b - 136, 20]],
        [[a + 245, b - 80, -11], [a + 150, b + 72, -44], [a + 72, b + 105, -47]],
        [[a - 29, b + 178, -38], [x + 25, y + 32, 40], [right + 75, y - 43, 83]],
        [[right + 192, y - 89, 51], [r * .65, y - 152, -2], [r, y - 70, -87]],
      ])];
    }
    case 'hook':
      return [strand([-r, v - 113, 65], [
        [[-469, v - 90, 54], [u + 283, v - 104, 111], [right + 71, v + 9, 48]],
        [[right + 212, v + 193, 6], [x - 12, y + 167, 62], [x - 131, y + 83, 30]],
        [[x - 214, y + 27, 12], [x - 91, y - 10, -38], [x - 28, y + 23, -15]],
      ])];
    case 'knot':
      return [strand([left - 116, -383, -24], [
        [[left + 57, -234, -11], [u + 23, 8, 66], [x + 28, 8, 56]],
        [[end + 234, 8, 48], [end + 113, low + 205, -46], [end - 69, low + 127, -19]],
        [[end - 293, low + 28, 32], [u + 234, -70, 76], [u + 67, -134, 45]],
        [[u - 97, -204, 26], [left + 56, -54, -35], [left - 10, -91, -38]],
      ])];
    case 'slash':
    case 'stitch':
      return [strand([-r, y + 397, -22], [
        [[-403, y + 124, 18], [x - 223, y + 91, 42], [x, y - 3, 21]],
        [[x + 218, y - 66, -65], [r * .61, y - 241, -5], [r, y - 468, 15]],
      ])];
    case 'tail':
      return [strand([u - 377, -784, 86], [
        [[u + 551, -555, 41], [u - 54, -273, 78], [u + 68, -139, 13]],
        [[u + 142, -86, -23], [x + 268, -144, 61], [r, -75, 63]],
      ])];
    case 'ramp': {
      const sign = cue.shot.prop === 'birds' ? -1 : 1;
      return [strand([-r, y - sign * 144, 66], [
        [[-457, y - sign * 90, 62], [x - 205, y - sign * 122, 51], [x - 146, y - 37, 52]],
        [[x - 38, y + 108, -7], [end + 15, y + 98, 87], [end + 94, y + 83, 55]],
        [[end + 208, y + 57, 57], [end + 226, y + sign * 287, -27], [r, y + sign * 244, -33]],
      ])];
    }
    case 'split':
      return [
        strand([-r, y + 126, -11], [
          [[-290, y + 52, 48], [x - 198, y + 87, 40], [x - 126, y + 5, 40]],
          [[x - 56, y - 58, -34], [x - 66, y + 6, -57], [x - 17, y + 10, -47]],
        ]),
        strand([r, y - 235, -42], [
          [[r * .51, y - 94, 4], [x + 208, y + 176, 21], [x + 128, y + 41, 30]],
          [[x + 98, y - 41, 56], [x + 81, y - 53, 24], [x + 23, y - 59, -2]],
        ], true),
      ];
    case 'orbit': {
      const rx = Math.max(340, (right - left) / 2 + 145), ry = 214;
      return [
        ellipse(x, y, rx, ry, 92, -.13, 0, Math.PI * 2),
        ellipse(x, y, rx + 18, ry + 18, 98, -.13, -Math.PI * .96, -Math.PI * .44),
      ];
    }
    case 'ribbon':
      return [
        strand([-r, y + 185, -25], [
          [[-420, y + 80, -15], [x - 220, y + 130, 20], [x + 10, y + 92, 45]],
          [[x + 210, y + 55, 20], [r * .62, y - 55, -10], [r, y - 110, -35]],
        ]),
        strand([-r, y + 217, -35], [
          [[-420, y + 112, -25], [x - 220, y + 162, 10], [x + 10, y + 124, 35]],
          [[x + 210, y + 87, 10], [r * .62, y - 23, -20], [r, y - 78, -45]],
        ]),
      ];
    case 'hatch': {
      const lines: Strand[] = [];
      for (let i = 0; i < 7; i++) {
        const side = i % 2 ? 1 : -1;
        const bx = side > 0 ? right + 34 + i * 20 : left - 34 - i * 20;
        const by = top - 86 + i * 35;
        lines.push(strand([bx, by, -42 + i * 12], [
          [[bx + side * 45, by - 22, -12 + i * 10],
            [bx + side * 98, by + 7, 28 - i * 7],
            [bx + side * 142, by + 46, 8 + i * 8]],
        ]));
      }
      return lines;
    }
    // 盘香：螺旋线圈绕整句而过；前半圈在字后、后半圈回到字前。
    case 'coil': {
      const half = Math.max(330, (right - left) / 2 + 205);
      const ry = Math.max(116, (bottom - top) / 2 + 58);
      const turns = 3.8 + turn * 2.2;
      return [helix(-half, half, y, ry, 104, turns, Math.PI * (.5 + turn * .5))];
    }
    // 交缠：两股线一前一后拧成辫子，一路拧过整句。
    case 'braid': {
      const turns = 2.4 + turn * 1.4;
      const steps = Math.max(96, Math.round(turns * 48));
      const amp = 68, depth = 86;
      const a: Point[] = [], b: Point[] = [];
      for (let i = 0; i <= steps; i++) {
        const t = i / steps;
        const px = mix(-r, r, t);
        const angle = Math.PI * 2 * turns * t + Math.PI * .22;
        a.push({ x: px, y: y + Math.sin(angle) * amp, z: Math.cos(angle) * depth });
        b.push({ x: px, y: y - Math.sin(angle) * amp, z: -Math.cos(angle) * depth });
      }
      return [chain(a), chain(b)];
    }
    // 星屑：一串光点沿弧线依次亮起，间或绽成四角星。
    case 'dotted': {
      const base = bottom + 34;
      const path = strand([left - 168, base, -40], [
        [[left + 46, base + 90, 24], [x - 122, base + 66, 42], [x + 26, y + 20, 16]],
        [[right - 104, y - 44, -24], [right + 84, top - 6, 14], [right + 176, top - 26, 42]],
      ]);
      path.beads = beads(path, 27);
      return [path];
    }
    // 飞白：毛笔一横的粗细顿挫，收笔处拆成干笔飞丝。
    case 'brush': {
      const base = bottom + Math.max(40, (bottom - y) * .3 + 36);
      return [strand([left - 88, base + 10, 14], [
        [[left + (x - left) * .42, base - 28, 30], [x + (right - x) * .44, base - 14, 22], [right + 122, base - 30, 10]],
      ])];
    }
    // 惊雷：折线闪电横贯画面，带两道分叉。
    case 'bolt': {
      const amp = Math.max(66, Math.min(120, (bottom - top) / 2 + 28));
      const spans = 8 + Math.round(turn * 3);
      const vertices: Vertex[] = [];
      for (let i = 0; i <= spans; i++) {
        const edge = i === 0 || i === spans;
        const side = i % 2 ? -1 : 1;
        const taper = edge ? .14 : .58 + .42 * (((i * 37 + Math.round(turn * 100)) % 5) / 5);
        vertices.push([mix(-r, r, i / spans), y + (edge ? 0 : side) * amp * taper, 34 * Math.sin(i * 1.7 + turn * 6)]);
      }
      const forkAt = Math.min(vertices.length - 2, 3 + Math.round(turn * 2));
      const base = vertices[forkAt];
      const dir = turn > .5 ? 1 : -1;
      const second = vertices[Math.min(vertices.length - 2, forkAt + 3)];
      return [
        polyline(vertices),
        polyline([base, [base[0] + 146, base[1] + dir * 96, base[2] - 18], [base[0] + 262, base[1] + dir * 54, base[2] + 16]]),
        polyline([second, [second[0] + 128, second[1] - dir * 84, second[2] + 14], [second[0] + 232, second[1] - dir * 42, second[2] - 12]]),
      ];
    }
    // 穿针：红线逐字穿针引线，一会在字前、一会在字后。
    case 'weave': {
      const first = letters[0];
      const points: Vertex[] = [[left - 250, first.y + first.size * .08, -64]];
      for (let i = 0; i < letters.length; i++) {
        const l = letters[i];
        const side = i % 2 ? 1 : -1;
        points.push([l.x, l.y + side * l.size * .1, side * 62]);
      }
      points.push([right + 250, low - last.size * .06, 64]);
      return [spline(points, 8)];
    }
    // 取景：四角取景框依次落位，右上角亮起一枚红点。
    case 'frame': {
      const mx = 58, my = 50, arm = 58;
      const l = left - mx, rt = right + mx, t = top - my, b = bottom + my;
      return [
        polyline([[l + arm, t, 16], [l, t, 16], [l, t + arm, 16]]),
        polyline([[rt - arm, t, 16], [rt, t, 16], [rt, t + arm, 16]]),
        polyline([[rt, b - arm, 16], [rt, b, 16], [rt - arm, b, 16]]),
        polyline([[l + arm, b, 16], [l, b, 16], [l, b - arm, 16]]),
      ];
    }
    // 书签：一条竖直垂落的红绸带从字后穿过，末端剪燕尾，随呼吸轻摆。
    case 'bookmark': {
      const points: Point[] = [];
      const steps = 16;
      for (let i = 0; i <= steps; i++) {
        points.push({ x: x + Math.sin(turn * 2.1) * 12, y: mix(top - 420, bottom + 260, i / steps), z: -46 });
      }
      return [chain(points)];
    }
    // 引路：从画面一角斜穿焦点、指向另一角的引导线，带刻度与箭头。
    // 两端收在画幅内（而不是像 slash 那样甩到画外），箭头和刻度才看得见。
    case 'guide': {
      const dir = cue.shot.bank > 0 ? -1 : 1;
      const edge = Math.min(width * .5, Math.max(width * .44, Math.abs(right) + 180));
      return [strand([-edge, y + dir * 250, -30], [
        [[-edge * .58, y + dir * 118, 16], [left - 60, y + dir * 66, 34], [x - 34, y + dir * 4, 22]],
        [[right - 40, y - dir * 38, 4], [right + 130, y - dir * 128, 20], [edge, y - dir * 248, -18]],
      ])];
    }
    default: return [];
  }
}

function strandColor(line: string, segment: number, red: string, ink: string, accentRed: string) {
  if (line === 'ribbon' || line === 'braid') return segment > 0 ? ink : red;
  if (line === 'orbit') return segment === 0 ? ink : red;
  if (line === 'hatch') return segment % 3 === 1 ? red : ink;
  if (line === 'bolt') return segment === 0 ? red : ink;
  if (line === 'frame') return accentRed;
  return red;
}

function drawStar(g: Context, x: number, y: number, radius: number, spin: number) {
  g.save();
  g.translate(x, y);
  g.rotate(spin);
  g.beginPath();
  for (let i = 0; i < 8; i++) {
    const scale = i % 2 ? radius * .32 : radius;
    const angle = (i * Math.PI) / 4;
    const px = Math.cos(angle) * scale, py = Math.sin(angle) * scale;
    if (i) g.lineTo(px, py);
    else g.moveTo(px, py);
  }
  g.closePath();
  g.fill();
  g.restore();
}

function drawBeads(g: Context, path: Thread, lens: Lens, options: InkflightSettings,
  t: number, draw: number, paper: boolean, alpha: number, front: boolean) {
  const red = paper ? '#8b1c36' : '#c52a47';
  const ink = paper ? '#3b4353' : '#dbe5f4';
  const stroke = Math.max(.5, options.stroke / 100);
  for (const strand of path) {
    const dots = strand.beads;
    if (!dots) continue;
    const total = Math.max(1, strand.total);
    for (let i = 0; i < dots.length; i++) {
      const bead = dots[i];
      if ((bead.z < -15) !== front) continue;
      const reveal = smooth((draw * total - bead.s) / 62);
      if (reveal <= .01) continue;
      const ripple = Math.sin(t * 2.4 + (bead.s / total) * 6.3) * 2.2;
      const p = lens.project(bead.x, bead.y + ripple, bead.z);
      const breathe = .8 + .2 * Math.sin(t * 2.1 + i * 1.7);
      const scale = Math.max(.35, Math.min(5, p.scale));
      const radius = bead.size * 4.4 * scale * stroke * reveal * breathe;
      if (radius < .25) continue;
      g.globalAlpha = alpha * reveal * (paper ? .82 : .94);
      g.fillStyle = paper ? (bead.star ? red : ink) : (bead.star ? '#ffd3da' : red);
      if (bead.star) drawStar(g, p.x, p.y, radius * 2.2, t * .55 + i);
      else {
        g.beginPath();
        g.arc(p.x, p.y, radius, 0, Math.PI * 2);
        g.fill();
      }
      if (!paper && !bead.star) {
        g.globalAlpha = alpha * reveal * .6;
        g.fillStyle = '#ffe9ec';
        g.beginPath();
        g.arc(p.x, p.y, radius * .34, 0, Math.PI * 2);
        g.fill();
      }
    }
  }
}

function brushPress(u: number) {
  const rise = smooth(u / .1);
  const swell = .42 + .58 * Math.pow(Math.sin(Math.PI * Math.min(1, u * 1.02)), .62);
  const taper = 1 - .86 * smooth((u - .68) / .32);
  return rise * swell * taper;
}

function drawBrush(g: Context, path: Thread, lens: Lens, options: InkflightSettings,
  t: number, draw: number, paper: boolean, alpha: number) {
  const body = path[0];
  if (!body) return;
  const { total } = body;
  const tipLen = total * draw;
  if (tipLen <= 2) return;
  const red = paper ? '#8b1c36' : '#c52a47';
  const base = (options.stroke / 100) * 15.5;
  const solidEnd = Math.min(tipLen, total * .8);
  const nodes: Array<{ x: number; y: number; nx: number; ny: number; half: number }> = [];
  function node(s: number) {
    const p0 = sample(body!, s), p1 = sample(body!, Math.min(total, s + 5));
    const a = lens.project(p0.x, p0.y, p0.z), b = lens.project(p1.x, p1.y, p1.z);
    let tx = b.x - a.x, ty = b.y - a.y;
    const len = Math.hypot(tx, ty) || 1;
    tx /= len; ty /= len;
    const u = s / total;
    const scale = Math.max(.35, Math.min(5, a.scale));
    const wave = 1 + .06 * Math.sin(t * 1.4 + u * 6.1);
    const lift = 1 - .8 * smooth((s - (tipLen - 16)) / 16);
    const half = base * brushPress(u) * scale * wave * lift;
    nodes.push({ x: a.x, y: a.y, nx: -ty, ny: tx, half });
  }
  const solidCount = Math.max(2, Math.ceil(solidEnd / 16));
  for (let i = 0; i <= solidCount; i++) node((solidEnd * i) / solidCount);
  g.save();
  g.globalAlpha = alpha * (paper ? .9 : .95);
  g.fillStyle = red;
  g.beginPath();
  nodes.forEach((n, i) => {
    const px = n.x + n.nx * n.half, py = n.y + n.ny * n.half;
    if (i) g.lineTo(px, py);
    else g.moveTo(px, py);
  });
  for (let i = nodes.length - 1; i >= 0; i--) {
    const n = nodes[i];
    g.lineTo(n.x - n.nx * n.half, n.y - n.ny * n.half);
  }
  g.closePath();
  g.fill();
  if (!paper) {
    g.globalAlpha = alpha * .34;
    g.fillStyle = '#ffd9df';
    g.beginPath();
    nodes.forEach((n, i) => {
      const px = n.x + n.nx * n.half * .28, py = n.y + n.ny * n.half * .28;
      if (i) g.lineTo(px, py);
      else g.moveTo(px, py);
    });
    for (let i = nodes.length - 1; i >= 0; i--) {
      const n = nodes[i];
      g.lineTo(n.x - n.nx * n.half * .28, n.y - n.ny * n.half * .28);
    }
    g.closePath();
    g.fill();
  }
  if (tipLen > solidEnd + 2) {
    const tailCount = Math.max(2, Math.ceil((tipLen - solidEnd) / 10));
    for (const lane of [-1, 0, 1]) {
      const pts: Array<{ x: number; y: number; nx: number; ny: number; w: number }> = [];
      for (let i = 0; i <= tailCount; i++) {
        const s = solidEnd + ((tipLen - solidEnd) * i) / tailCount;
        const p0 = sample(body, s), p1 = sample(body, Math.min(total, s + 4));
        const a = lens.project(p0.x, p0.y, p0.z), b = lens.project(p1.x, p1.y, p1.z);
        let tx = b.x - a.x, ty = b.y - a.y;
        const len = Math.hypot(tx, ty) || 1;
        tx /= len; ty /= len;
        const u = s / total;
        const scale = Math.max(.42, Math.min(5, a.scale));
        const half = base * .9 * scale * (1 - smooth((u - .8) / .2) * .86);
        const off = lane * half * .55;
        pts.push({ x: a.x - ty * off, y: a.y + tx * off, nx: -ty, ny: tx, w: half * (lane === 0 ? .34 : .24) });
      }
      g.globalAlpha = alpha * (lane === 0 ? .88 : .7);
      g.fillStyle = red;
      g.beginPath();
      pts.forEach((n, i) => {
        if (i) g.lineTo(n.x + n.nx * n.w, n.y + n.ny * n.w);
        else g.moveTo(n.x + n.nx * n.w, n.y + n.ny * n.w);
      });
      for (let i = pts.length - 1; i >= 0; i--) {
        const n = pts[i];
        g.lineTo(n.x - n.nx * n.w, n.y - n.ny * n.w);
      }
      g.closePath();
      g.fill();
    }
  }
  g.restore();
}

function drawGuideMarks(g: Context, strand: Strand, lens: Lens, tip: number, total: number,
  t: number, accentRed: string, ink: string, front: boolean, alpha: number, options: InkflightSettings) {
  if (tip <= 4 || total <= 1) return;
  const stroke = Math.max(.5, options.stroke / 100);
  const step = 88;
  for (let s = step * .55; s <= tip; s += step) {
    const p = sample(strand, s), q = sample(strand, Math.min(total, s + 5));
    if ((p.z < -15) !== front) continue;
    const a = lens.project(p.x, p.y, p.z), b = lens.project(q.x, q.y, q.z);
    let tx = b.x - a.x, ty = b.y - a.y;
    const len = Math.hypot(tx, ty) || 1;
    tx /= len; ty /= len;
    const scale = Math.max(.5, Math.min(2.6, a.scale));
    const half = 7.4 * scale * stroke;
    g.globalAlpha = alpha * .62;
    g.strokeStyle = ink;
    g.lineWidth = 1.5 * Math.max(.6, Math.min(2.2, a.scale * .8));
    g.beginPath();
    g.moveTo(a.x + ty * half, a.y - tx * half);
    g.lineTo(a.x - ty * half, a.y + tx * half);
    g.stroke();
  }
  const head = sample(strand, tip), back = sample(strand, Math.max(0, tip - 22));
  if ((head.z < -15) !== front) return;
  const hp = lens.project(head.x, head.y, head.z), bp = lens.project(back.x, back.y, back.z);
  let tx = hp.x - bp.x, ty = hp.y - bp.y;
  const len = Math.hypot(tx, ty) || 1;
  tx /= len; ty /= len;
  const scale = Math.max(.55, Math.min(2.8, hp.scale));
  const wing = 16 * scale * stroke * (1 + .07 * Math.sin(t * 3.1));
  g.globalAlpha = alpha * .92;
  g.strokeStyle = accentRed;
  g.lineWidth = 2.8 * scale * stroke;
  g.beginPath();
  for (const side of [1, -1]) {
    g.moveTo(hp.x, hp.y);
    g.lineTo(hp.x - tx * wing - ty * wing * .62 * side, hp.y - ty * wing + tx * wing * .62 * side);
  }
  g.stroke();
}

function drawFrameDot(g: Context, strand: Strand, lens: Lens, t: number, alpha: number, red: string) {
  const corner = sample(strand, strand.total * .5);
  const p = lens.project(corner.x - 30, corner.y + 32, corner.z);
  const scale = Math.max(.55, Math.min(2.4, p.scale));
  const pulse = .5 + .45 * Math.abs(Math.sin(t * 2.4));
  g.save();
  g.globalAlpha = alpha * pulse;
  g.fillStyle = red;
  g.beginPath();
  g.arc(p.x, p.y, 5.2 * scale, 0, Math.PI * 2);
  g.fill();
  g.restore();
}

function drawBookmark(g: Context, path: Thread, lens: Lens, cue: Cue, options: InkflightSettings,
  ms: number, t: number, paper: boolean, alpha: number, quiet: boolean) {
  const body = path[0];
  if (!body) return;
  const total = body.total;
  const stroke = Math.max(.5, options.stroke / 100);
  const base = 12.5 * stroke;
  const drop = quiet ? 1 : smooth((ms - (cue.start - 260)) / 620);
  const fall = (1 - drop) * -460;
  const steps = 22;
  const nodes: Array<{ x: number; y: number; nx: number; ny: number; tx: number; ty: number; half: number; scale: number }> = [];
  for (let i = 0; i <= steps; i++) {
    const f = i / steps, s = total * f;
    const p0 = sample(body, s), p1 = sample(body, Math.min(total, s + 6));
    const swayX = quiet ? 0 : 15 * f ** 1.6 * Math.sin(t * 1.05 + .4) + 5 * f ** 2.4 * Math.sin(t * 2.1);
    const swayZ = quiet ? 0 : 14 * f ** 1.5 * Math.sin(t * .9 + 1);
    const a = lens.project(p0.x + swayX, p0.y + fall, p0.z + swayZ);
    const b = lens.project(p1.x + swayX, p1.y + fall, p1.z + swayZ);
    let tx = b.x - a.x, ty = b.y - a.y;
    const len = Math.hypot(tx, ty) || 1;
    tx /= len; ty /= len;
    const scale = Math.max(.4, Math.min(4.5, a.scale));
    nodes.push({ x: a.x, y: a.y, nx: -ty, ny: tx, tx, ty, half: base * scale, scale });
  }
  g.save();
  g.globalAlpha = alpha * (paper ? .92 : .96);
  g.fillStyle = paper ? '#442938' : '#a41432';
  g.beginPath();
  nodes.forEach((n, i) => {
    const px = n.x + n.nx * n.half, py = n.y + n.ny * n.half;
    if (i) g.lineTo(px, py);
    else g.moveTo(px, py);
  });
  const tail = nodes[nodes.length - 1];
  const cut = 24 * tail.scale * Math.max(.6, stroke);
  g.lineTo(tail.x + tail.tx * cut + tail.nx * tail.half, tail.y + tail.ty * cut + tail.ny * tail.half);
  g.lineTo(tail.x + tail.tx * cut * .12, tail.y + tail.ty * cut * .12);
  g.lineTo(tail.x + tail.tx * cut - tail.nx * tail.half, tail.y + tail.ty * cut - tail.ny * tail.half);
  for (let i = nodes.length - 1; i >= 0; i--) {
    const n = nodes[i];
    g.lineTo(n.x - n.nx * n.half, n.y - n.ny * n.half);
  }
  g.closePath();
  g.fill();
  if (!paper) {
    // 暗夜：丝带左侧一道丝光，随摆动明暗变化。
    g.globalAlpha = alpha * (.26 + .1 * Math.sin(t * 1.3));
    g.fillStyle = '#ffd0d8';
    g.beginPath();
    nodes.forEach((n, i) => {
      const px = n.x + n.nx * n.half * .62, py = n.y + n.ny * n.half * .62;
      if (i) g.lineTo(px, py);
      else g.moveTo(px, py);
    });
    for (let i = nodes.length - 1; i >= 0; i--) {
      const n = nodes[i];
      g.lineTo(n.x + n.nx * n.half * .22, n.y + n.ny * n.half * .22);
    }
    g.closePath();
    g.fill();
  }
  g.restore();
}

export function drawThread(g: Context, path: Thread, lens: Lens, cue: Cue, options: InkflightSettings,
  ms: number, paper: boolean, alpha: number, quiet: boolean, front: boolean) {
  if (!path.length || alpha < .005) return;
  const { beats, focus, shot } = cue;
  const line = shot.line;
  const at = beats[focus]?.at ?? cue.start;
  const last = beats.at(-1)?.at ?? cue.end;
  const clock = threadClock(cue, ms, options, quiet);
  const draw = clock.draw;
  if (draw <= 0) return;
  const t = quiet ? 0 : (ms - cue.start) * .001;
  const red = paper ? '#442938' : '#a41432';
  const ink = paper ? '#3b4353' : '#dbe5f4';
  const accentRed = paper ? '#8b1c36' : '#c52a47';
  g.save();
  g.lineCap = 'round';
  g.lineJoin = 'round';
  if (line === 'dotted') {
    drawBeads(g, path, lens, options, t, draw, paper, alpha, front);
    g.restore();
    return;
  }
  if (line === 'brush') {
    if (front) drawBrush(g, path, lens, options, t, draw, paper, alpha);
    g.restore();
    return;
  }
  if (line === 'bookmark') {
    if (!front) drawBookmark(g, path, lens, cue, options, ms, t, paper, alpha, quiet);
    g.restore();
    return;
  }
  const cut = cuttingLine(line);
  const retreat = !quiet && line === 'split' ?
    smooth(((ms - last) / Math.max(1, cue.end - last) - .27) / .69) : 0;
  const flicker = line === 'bolt' ? .84 + .16 * Math.sin(t * 41) * Math.sin(t * 27 + 1.3) : 1;
  const rippleAmp = cut || line === 'hatch' ? 1.4 : line === 'frame' ? 2 :
    orbitalLine(line) ? 2.8 : line === 'weave' ? 1.6 : line === 'guide' ? 5 : 9;
  for (let segment = 0; segment < path.length; segment++) {
    const strand = path[segment];
    const { points, length, total, reverse } = strand;
    const localDraw = line === 'frame'
      ? smooth((draw - segment * (.45 / Math.max(1, path.length - 1))) / .55) : draw;
    if (localDraw <= 0) continue;
    const tip = localDraw * total * (1 - .33 * retreat);
    const wake = clock.attached || !cut || line === 'weave' ? 0 : total * .11 * smooth((ms - at - 95) / 436);
    let previous: Point | undefined, started = false;
    const color = strandColor(line, segment, red, ink, accentRed);
    const section = front ? -.12 : .05;
    for (let i = 0; i < points.length; i++) {
      const point = points[i];
      const f = length[i] / total;
      const ripple = Math.sin(t * 2.8 + f * 7.9) * rippleAmp;
      const pull = retreat * f ** 4;
      const p = lens.project(point.x + (reverse ? 1 : -1) * 114 * pull,
        point.y + ripple - (reverse ? 75 : -34) * pull, point.z);
      if (previous && length[i] >= wake && length[i - 1] <= tip && (point.z < -15) === front) {
        const part = limit((tip - length[i - 1]) / Math.max(.01, length[i] - length[i - 1]));
        const dist = Math.min(1, Math.min(f, 1.025 - f) * 8);
        const bright = Math.max(0, Math.cos(f * 36 - t * 4.4)) ** 11;
        const bulk = options.stroke / 100 * Math.min(6, p.scale ** .85) * (paper ? 1.42 : 2.74)
          * (front ? 1.12 : 1) * (line === 'frame' ? 1.3 : line === 'weave' ? 1.25 : 1);
        const px = mix(previous.x, p.x, part), py = mix(previous.y, p.y, part);
        g.globalAlpha = alpha * flicker * limit((paper ? .65 : .86) + section + bright * .11) * (.54 + .46 * dist);
        g.strokeStyle = color;
        g.lineWidth = Math.max(.81, bulk * (.65 + .35 * dist));
        g.beginPath();
        g.moveTo(previous.x, previous.y);
        g.lineTo(px, py);
        g.stroke();
        if (!paper && (bright > .04 || bulk > 4)) {
          g.strokeStyle = color === red ? '#ffbcc6' : '#ffffff';
          g.globalAlpha *= (.16 + bright * .74);
          g.lineWidth = bulk * .29;
          g.stroke();
        }
        started = true;
      }
      previous = p;
      if (started && length[i] > tip) break;
    }
    if (line === 'guide') drawGuideMarks(g, strand, lens, tip, total, t, accentRed, ink, front, alpha, options);
    if (line === 'frame' && segment === 1 && front && localDraw > .6) {
      drawFrameDot(g, strand, lens, t, alpha * smooth((localDraw - .55) / .25), accentRed);
    }
  }
  g.restore();
}
