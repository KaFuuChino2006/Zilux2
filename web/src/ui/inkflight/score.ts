import { sequence, type Shot } from './shots';
import { compilePosters, frameAt as readingPosition, limit, type Beat } from '../kineticScore';
import { cameraCut, cutMotion } from '../kineticMotion';
import { cutHandle, kineticDefaults } from '../kineticSettings';
import type { InkflightSettings } from './settings';
import { flowCurveValue } from '../flowMotion';
import type { LumiereSongInput } from '../lyricStage';

export type Cue = {
  index: number;
  start: number;
  end: number;
  beats: Beat[];
  focus: number;
  shot: Shot;
  turn: number;
  final: boolean;
  paper: boolean;
};

export function smooth(t: number) {
  const u = limit(t);
  return u * u * (3 - 2 * u);
}
export const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const closing = /^[，。！？、：；…）】》」』”’.,!?:;)\]]/u;
const opening = /[（「『【《“‘(\[]$/u;
const western = /^[\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}\p{N}]/u;
const han = new Intl.Segmenter('zh', { granularity: 'word' });

function hashText(text: string) {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function turnAngle(seed: number, index: number) {
  let value = Math.imul((seed ^ Math.imul(index + 1, 374761393)) >>> 0, 668265263);
  value ^= value >>> 13;
  value = Math.imul(value, 1274126177);
  value ^= value >>> 16;
  return (value >>> 0) / 4294967296;
}

function weight(b: Beat) {
  return (b.space ? .32 : 0) + (closing.test(b.text) ? .5 : western.test(b.text) ? b.text.length * .52 : 1);
}

// Prefer a word boundary or a breath. Reserve the last phrase for the nearer plane.
function breaks(beats: Beat[]) {
  const text = beats.map(b => (b.space ? ' ' : '') + b.text).join('');
  const edges = new Set(Array.from(han.segment(text), token => token.index));
  let offset = 0;
  return beats.map((b, i) => {
    const prev = beats[i - 1];
    const start = offset;
    offset += b.text.length + Number(b.space);
    if (!prev || closing.test(b.text) || opening.test(prev.text)) return Infinity;
    if (closing.test(prev.text)) return -1.4;
    if (b.space || b.at - prev.end >= 180) return -.5;
    if (/^[的地得了着吗呢啊吧]$/u.test(b.text)) return 3;
    return edges.has(start) ? 0 : 1.9;
  });
}

function focusAt(beats: Beat[]) {
  const n = beats.length;
  if (n <= 2 || (n === 3 && !beats.some(b => b.space))) return 0;
  const cost = breaks(beats);
  const target = western.test(beats[n - 1].text) ? 3.2 : 2.1;
  let focus = 0, best = Infinity, width = 0;
  for (let i = n - 1; i > 0; i--) {
    width += weight(beats[i]);
    const penalty = Math.abs(width - target) + cost[i] + (n >= 4 && i === 1 ? 2 : 0);
    if (penalty < best) { best = penalty; focus = i; }
  }
  return focus;
}


const span = (cue: Cue) => Math.max(1, cue.end - cue.start);

export function scoreInkflight(song: LumiereSongInput): Cue[] {
  const cues: Cue[] = [];
  let count = 0;
  const songSeed = hashText(song.trackKey || song.title || 'inkflight');
  const firstVocal = song.lines.find(l => l.text.trim() && !l.songCard)?.timeMs ?? 0;
  for (const line of compilePosters(song)) {
    const { beats } = line;
    const cost = breaks(beats);
    const intro = line.start < firstVocal;
    let from = 0;
    while (from < beats.length) {
      const start = from ? beats[from].at : line.start;
      const total = beats.slice(from).reduce((v, beat) => v + weight(beat), 0);
      let to = beats.length;
      // Keep short syllable runs together. Split longer lines at a breath or
      // word boundary, with enough time on both sides for the camera to settle.
      if (!intro && total > 7 && line.end - start > 1680) {
        const target = total / Math.ceil(total / 6.8);
        let width = 0, best = Infinity;
        for (let i = from + 1; i < beats.length; i++) {
          width += weight(beats[i - 1]);
          const t = beats[i].at;
          if (t - start < 780 || line.end - t < 760 || total - width < 2 || width < 2) continue;
          const penalty = Math.abs(width - target) + cost[i] + Math.max(0, t - start - 2100) / 1050;
          if (penalty < best) { best = penalty; to = i; }
        }
      }
      const part = beats.slice(from, to);
      const shot = sequence[intro ? 0 : count++ % sequence.length];
      const end = beats[to]?.at ?? line.end;
      const focus = shot.layout === 'duo' && part.length >= 4 && part.length <= 6 &&
        !part.some(b => western.test(b.text) || closing.test(b.text)) ? 2 : focusAt(part);
      cues.push({ start, end, beats: part, index: cues.length, shot, turn: turnAngle(songSeed, cues.length), final: false,
        paper: shot.paper, focus });
      from = to;
    }
  }
  // A sustained final word gets a separate pull-back and a broken thread.
  const last = cues.at(-1);
  if (last && cues.length > 3 && span(last) > 2300) {
    last.final = true;
    last.shot = sequence[sequence.length - 1];
    last.paper = false;
  }
  return cues;
}

// Use 拼合's pan handles with 跃格's separate dolly and bank clocks.
// Its duration guard keeps two adjacent transitions from overlapping.
const rest = { ...cutMotion(0, 1, 0), phase: 0, pickup: 0 };

export function frameAt(cues: Cue[], ms: number, motion: number, o: InkflightSettings) {
  const { a, b } = readingPosition(cues, ms, motion > 0);
  const current = b && ms >= b.start ? b : a;
  const glide = { ...kineticDefaults, cutSpan: o.cutMs / 12.6, stagger: o.stagger, lineDistance: 150,
    focus: o.focus, brakeFocus: o.brakeFocus };
  if (b) {
    const cut = cameraCut(ms, b.start, span(a), span(b), glide);
    if (cut.phase > 0 && cut.phase < 1)
      return { a, b, current, cues, motion, cut, next: b };
  }
  return { a: current, b: current, current, cues, motion, cut: rest, next: cues[current.index + 1] };
}

export type FlightFrame = ReturnType<typeof frameAt>;
export type Point = { x: number; y: number; z: number };
export type Projection = Point & { scale: number };

// 路线 6「线条引导」的镜头偏移量（已乘权重、已限幅）。side/up 是屏幕上内容的位移，
// roll/yaw/pitch 折进镜头角度，logZoom 同时作用于文字平面与粒子/窗影；ux/uy 是
// 线头行进方向，供暗夜↔纸白的弧光沿线条方向扫过。全部为歌曲时间 ms 的纯函数。
export type Guide = {
  side: number; up: number; roll: number; yaw: number; pitch: number;
  logZoom: number; ux: number; uy: number; weight: number;
};
const focal = 1180;
const rad = Math.PI / 180;

// A rigid transform followed by perspective division. The anchor can travel
// between letters without scaling the anchor's distance from the optical axis.
function lens(x: number, y: number, z: number, roll: number, yaw: number, pitch: number,
  shiftX = 0, shiftY = 0, worldZ = 0) {
  const cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch);
  const cr = Math.cos(roll), sr = Math.sin(roll);
  function project(px: number, py: number, pz: number): Projection {
    const dx = px - x, dy = py - y, side = cy * dx - sy * (pz - worldZ);
    const forward = sy * dx + cy * (pz - worldZ);
    const up = cp * dy - sp * forward;
    const depth = sp * dy + cp * forward - z;
    const scale = focal / Math.max(72, focal + depth);
    return { x: (side * cr - up * sr + shiftX) * scale,
      y: (up * cr + side * sr + shiftY) * scale, z: depth, scale };
  }
  return { project, x, y, z: z + worldZ, roll, yaw, pitch };
}

export type Lens = ReturnType<typeof lens>;

// Signed separation of the two lyric planes, the outgoing bank, and the
// rotation about the vertical axis. Z controls the apparent depth of the pass.
const moves: Record<Shot['move'], [number, number, number, number, number]> = {
  pull:  [ 390,  210, 1120,  -38,  .61],
  drop:  [ 138,  526,  180,   -9, -.24],
  arc:   [ 363,  465,  395,   27,  .34],
  turn:  [-478,  154,  405,   24, 1.49],
  bank:  [-244,  493,  225,   82,  .72],
  dive:  [ 275, -102, 1258,   32, -.54],
  rise:  [  96, -532,  120,  -23,  .17],
  track: [ 238,  487,  154,    8, -.18],
};


// Evaluate overlapping keys in absolute song time. A long and a short
// phrase share the same overlap at their boundary, even after seeking.
function rail(cues: Cue[], index: number, ms: number, overlap: number, ease: (p: number) => number) {
  const start = Math.max(0, index - 2);
  let value = start;
  for (let i = start; i <= index + 2 && i < cues.length; i++) {
    const cue = cues[i], duration = span(cue);
    const before = i ? overlap * Math.min(span(cues[i - 1]), duration) : 0;
    const after = cues[i + 1] ? overlap * Math.min(span(cues[i + 1]), duration) : 0;
    value += ease((ms - cue.start + before) / (duration + before + after));
  }
  return value;
}

// A closed cubic Bézier path. Its parameter is always the camera clock.
function arc(t: number) {
  const q = t - Math.floor(t);
  const u = 2 * (q < .5 ? q : 1 - q);
  return 1 - 2 * u * u * (3 - 2 * u);
}

const routes = [1, 2, 4, 3, 1, 5, 2, 3, 4, 5, 1];
function routeWeight(route: number, p: number, id: number, ease: (v: number) => number) {
  if (route) return Number(route === id);
  const section = p / 3.5, i = Math.floor(section);
  const from = routes[(i % routes.length + routes.length) % routes.length];
  const to = routes[((i + 1) % routes.length + routes.length) % routes.length];
  return mix(+(from === id), +(to === id), ease((section - i - .63) / .37));
}

export function camera(frame: FlightFrame, ms: number, o: InkflightSettings, guide?: Guide) {
  const { a, b, cut, motion, cues, current } = frame;
  const { slide, zoom, bank } = cut;
  const { route } = o;
  // 路线 6「线条引导」：routeWeight 对 1..5 全返回 0，镜头改由线头牵引。
  const g = route === 6 && guide ? guide : null;
  const curve = [cutHandle(o.focus), 0, 1 - cutHandle(o.brakeFocus), 1];
  const ease = (v: number) => flowCurveValue(curve, v);
  const bow = (t: number) => 4 * t * (1 - t);
  const lift = bow(zoom), twist = bow(bank), trail = bow(slide);
  const [dx, dy, dz, tilt, panAngle] = moves[b.shot.move];
  const dir = b.shot.bank < 0 ? 1 : -1;
  // The three tracks are evaluated in song space, even between cuts.
  const lag = o.stagger * 1000 / 60;
  const track = (offset: number) => rail(cues, current.index, ms + offset, o.overlap / 100, ease);
  const path = track(0), dolly = track(lag), bend = track(-lag);
  const weightAt = (p: number, id: number) => routeWeight(route, p, id, ease);
  const push = weightAt(dolly, 1), orbit = weightAt(path, 2);
  const spiral = weightAt(bend, 3), crane = weightAt(path, 4);
  const back = weightAt(dolly, 5);
  const forward = limit(push + back + spiral);
  const phase = path / 3.25, rollPhase = bend / 3.25;
  const side = arc(phase - .25) * (46 + orbit * 121) + spiral * 97 * arc(phase * 1.37);
  const up = arc(phase) * (29 + crane * 112) + spiral * 92 * arc(phase * 1.37 - .25);
  const bankAngle = arc(rollPhase - .25) * (.036 + orbit * .072) + spiral * .15 * arc(rollPhase * 1.37);
  const yawAngle = arc(rollPhase) * (.060 + orbit * .18);
  const pitchAngle = arc(phase - .25) * (.038 + crane * .145);
  const panGain = motion * o.pan / 100, spinGain = motion * o.roll / 100;
  const angleGain = motion * o.angle / 100, zoomGain = motion * o.zoom / 100;
  const swayGain = spinGain * .62, tumbleGain = angleGain * .68;
  const cursor = path * .73 + (a.index + slide) * .27;
  // Optional extra camera rotation: the incoming sentence gets a random roll
  // angle and the camera follows that same angle while the base route keeps
  // running underneath.
  const turnRange = Math.max(0, Math.min(360, o.turnAngle)) * Math.PI / 180;
  const turnRoll = (cue: Cue) => cue.turn * turnRange;
  let followTurn = 0;
  if (o.level) {
    const from = turnRoll(a), to = turnRoll(b);
    if (a === b) followTurn = from;
    else {
      const delta = ((to - from + Math.PI) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2) - Math.PI;
      followTurn = from + delta * slide;
    }
  }
  // 引导量先并入共享的镜头累加器，再分给平面与粒子/窗影，三处看到同一台镜头；
  // 线头离开画面（权重为 0）时基础手持呼吸恢复原样。
  const bed = g ? 1 - .85 * g.weight : 1;
  const sideOut = side * bed + (g ? g.side : 0);
  const upOut = up * bed + (g ? g.up : 0);
  const bankOut = bankAngle * bed + (g ? g.roll : 0);
  const yawOut = yawAngle * bed + (g ? g.yaw : 0);
  const pitchOut = pitchAngle * bed + (g ? g.pitch : 0);
  const field = lens(-sideOut * panGain, -upOut * panGain, 0,
    (bankOut + twist * tilt * rad * .075) * swayGain - followTurn, (yawOut + twist * panAngle * .045) * tumbleGain,
    (pitchOut + lift * dy * .0001) * tumbleGain, 0, 0,
    (cursor * 260 + dolly * 275 + (g ? g.logZoom * focal : 0)) * zoomGain * (route === 5 ? -1 : 1));

  function plane(cue: Cue) {
    const { shot, beats } = cue;
    const duration = span(cue), local = ms - cue.start;
    const u = path - cue.index;
    const incoming = a !== b && cue === b;
    // 线条引导时五条路线权重为 0（cross=1），切镜的横移/侧摆按比例收一收，
    // 让位给线头牵引，也避免旧句在换句时被甩出画面。
    const sweep = g ? .45 : 1;
    const travel = (incoming ? 1 - slide : -slide) * sweep;
    const swivel = (incoming ? 1 - bank : -bank) * sweep;
    const lean = shot.bank * rad, turn = Math.sign(lean);
    const macro = !route && !cue.index && shot.move === 'pull' ?
      1 - ease(local / Math.min(940, duration * .83)) : 0;
    const last = beats.at(-1)!.at;
    const closing = cue.final && !route ? ease((ms - last - 64) / Math.max(250, cue.end - last - 64)) : 0;
    // Successive lyric planes sit at different depths on the same moving
    // track. They share the lens velocity, including during the cross-over.
    const distance = dolly - cue.index - .52;
    const speed = .27 + push * .44 + spiral * .26 - back * .94;
    const bias = Math.log(Math.sqrt(shot.near * shot.far)) * (1 - forward) * .55;
    const pass = (incoming ? 1 - zoom : -zoom) * dz / focal * (1 - forward) * .42;
    // Only the incoming sentence starts deeper and travels forward. Letting
    // the outgoing one rush toward the lens makes the whole cut feel like it
    // zooms in and then snaps back to a smaller size.
    const sentenceGap = a !== b && incoming
      ? -(1 - slide) * (o.sentenceDepth / 100) * .28 : 0;
    // Hold the outgoing plane's screen size while it fades, so the new line
    // advances from depth instead of making the old one balloon first.
    const hold = a !== b && !incoming ? slide * Math.max(0, speed + dz / focal * (1 - forward) * .42) : 0;
    let logZoom = distance * speed + bias - pass + sentenceGap - hold + Math.log(1 + macro * 3.4) - closing * .72;
    if (g) logZoom += g.logZoom;
    const range = Math.exp(-logZoom * zoomGain);
    const cross = 1 - .68 * (push + back) - .34 * spiral;
    const roll = bankOut + lean * (.16 - .24 * u) * cross
      + (incoming ? swivel * lean * .07 : -swivel * tilt * rad * dir * .07) * cross;
    const yaw = yawOut + turn * (.05 - .1 * u) * cross
      - swivel * panAngle * dir * (incoming ? .07 : .17) * cross + macro * .89;
    const pitch = pitchOut - travel * dy * .00018 * cross;
    const x = sideOut + (travel * dx * dir + trail * dy * .11) * cross;
    const y = upOut + (travel * dy - lift * dx * .14) * cross;
    // Keep the lens centered on its own rail. It never pans to chase the
    // currently playing word or release point.
    const ownTurn = cue.turn * turnRange;
    const relativeTurn = o.level
      ? Math.atan2(Math.sin(ownTurn - followTurn), Math.cos(ownTurn - followTurn)) : 0;
    // 默认 level=1 时 planeRoll 只取 relativeTurn，引导的滚转要单独并进去。
    const planeRoll = o.level
      ? relativeTurn + (g ? g.roll * swayGain : 0) : roll * swayGain;
    return lens(0, 0, focal * (1 - range), planeRoll, yaw * tumbleGain,
      pitch * tumbleGain, x * panGain * range, y * panGain * range);
  }
  return { plane, field };
}
