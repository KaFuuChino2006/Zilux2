import type { Layout } from './lettering';
import { smooth, type Lens, type Point, type Cue } from './score';

type Context = CanvasRenderingContext2D;
type Vertex = [number, number, number];

// Each fold has its own depth. Rotate the paper around the body axis and lift
// the two wing tips separately, so the silhouette changes with the camera.
function crane(g: Context, lens: Lens, center: Point, time: number, paper: boolean) {
  const angle = .36 * Math.sin(time * .85), c = Math.cos(angle), s = Math.sin(angle);
  const lift = 6 * Math.sin(time * 2.3);
  const vertices: Vertex[] = [
    [-46, -10, 0], [-31, -15, 1], [-25, -11, 0], [-17, 5, 0],
    [0, 19, 0], [14, 3, 2], [44, -17, 2], [1, -5, 0],
    [-12, -37 - lift, 24], [9, -35 - lift, -27], [-10, 5, -5], [5, 7, -7],
  ];
  const points = vertices.map(([x, y, z]) =>
    lens.project(center.x + x * c - z * s, center.y + y + x * .15, center.z + x * s + z * c));
  const facets = [
    [8, 3, 7, 1], [7, 5, 8, 3], [0, 1, 2, 0], [1, 3, 2, 2],
    [2, 3, 4, 1], [5, 6, 4, 2], [3, 4, 7, 3], [7, 4, 5, 0],
    [10, 7, 9, 2], [9, 7, 11, 4], [10, 11, 4, 1], [11, 10, 7, 3],
  ];
  const colors = paper
    ? ['#363842', '#5c606b', '#80818a', '#9c9da4', '#c1bfbc']
    : ['#66778c', '#9eafc1', '#cedae5', '#aab9cc', '#f1f6fa'];
  for (const [a, b, c, color] of facets) {
    g.fillStyle = colors[color];
    g.beginPath();
    g.moveTo(points[a].x, points[a].y);
    g.lineTo(points[b].x, points[b].y);
    g.lineTo(points[c].x, points[c].y);
    g.closePath();
    g.fill();
  }
}

function rings(g: Context, lens: Lens, center: Point, time: number, paper: boolean) {
  // Interleave near/far arcs of the two rings at their crossings.
  for (const front of [false, true]) {
    for (const side of [-1, 1]) {
      const p = lens.project(center.x + side * 13, center.y - side * 4, center.z - side * 6);
      const r = p.scale * 24;
      const shine = g.createLinearGradient(p.x - r, p.y - r, p.x + r, p.y + r);
      const stops = paper ? ['#80828d', '#32353c', '#bfbfbe', '#2b2f38'] :
        ['#8394ae', '#f9fdff', '#617692', '#dae8ff'];
      stops.forEach((color, i) => shine.addColorStop([0, .24, .53, 1][i], color));
      g.lineWidth = p.scale * 2.45;
      g.strokeStyle = shine;
      const start = side * Math.PI * .5 + (front ? Math.PI : 0);
      g.beginPath();
      g.ellipse(p.x, p.y, r, r * (.73 + .15 * Math.sin(time + side)), lens.roll + side * .84, start, start + Math.PI);
      g.stroke();
    }
  }
}


function watch(g: Context, paper: boolean, time: number) {
  g.save();
  g.rotate(.14);
  const silver = g.createLinearGradient(-45, -49, 59, 48);
  ['#999a9c', '#33343a', '#b3b5b9', '#53555c', '#1c1d24'].forEach((c, i) =>
    silver.addColorStop(i / 4, c));
  g.lineWidth = 4;
  g.strokeStyle = paper ? '#262832' : '#a3acb7';
  g.beginPath();
  g.arc(0, -56, 8, 0, 2 * Math.PI);
  g.stroke();
  g.fillStyle = silver;
  g.beginPath();
  g.arc(0, 0, 46, 0, 2 * Math.PI);
  if (paper) {
    g.shadowColor = '#161a2c78';
    g.shadowBlur = 13;
    g.shadowOffsetX = 13;
    g.shadowOffsetY = 26;
  }
  g.fill();
  g.shadowColor = 'transparent';
  g.stroke();
  g.fillStyle = '#aea99f';
  g.beginPath();
  g.arc(0, 0, 39, 0, 2 * Math.PI);
  g.fill();
  g.strokeStyle = '#222028';
  g.lineWidth = 2.5;
  for (let i = 0; i < 12; i++) {
    g.rotate(Math.PI / 6);
    g.beginPath();
    g.moveTo(0, -35);
    g.lineTo(0, -30);
    g.stroke();
  }
  g.beginPath();
  g.moveTo(-24, -11);
  g.lineTo(0, 0);
  g.lineTo(19, -22);
  g.stroke();
  g.rotate((time % 60) * Math.PI / 30);
  g.strokeStyle = '#831021';
  g.beginPath();
  g.moveTo(0, 8);
  g.lineTo(0, -31);
  g.stroke();
  g.restore();
}

function sprig(g: Context, paper: boolean, time: number) {
  const stem = paper ? '#3f4d3d' : '#9eb39e';
  const leaf = paper ? '#5e6d56' : '#a9bda9';
  g.save();
  g.rotate(-.12 + Math.sin(time * .7) * .05);
  g.lineCap = 'round';
  g.strokeStyle = stem;
  g.lineWidth = 2.1;
  g.beginPath();
  g.moveTo(0, 88);
  g.bezierCurveTo(-20, 44, 18, -18, 6, -94);
  g.stroke();
  for (let i = 0; i < 5; i++) {
    const t = .15 + i * .17;
    const y = 88 - t * 182;
    const x = 12 * Math.sin(t * Math.PI * 1.35) + 4 * (t - .5);
    const side = i % 2 ? 1 : -1, length = 42 - i * 3;
    g.save();
    g.translate(x, y);
    g.rotate(side * (.82 + t * .22));
    g.fillStyle = leaf;
    g.beginPath();
    g.moveTo(0, 0);
    g.bezierCurveTo(side * length * .35, -length * .38, side * length * .95, -length * .22, side * length, 0);
    g.bezierCurveTo(side * length * .72, length * .26, side * length * .25, length * .2, 0, 0);
    g.fill();
    g.strokeStyle = stem;
    g.lineWidth = 1.1;
    g.beginPath();
    g.moveTo(0, 0);
    g.lineTo(side * length * .78, 0);
    g.stroke();
    g.restore();
  }
  g.fillStyle = paper ? '#8b1c36' : '#c52a47';
  for (const [x, y, r] of [[5, -100, 4.2], [-7, -91, 3.1], [15, -88, 2.8]]) {
    g.beginPath();
    g.arc(x, y, r, 0, Math.PI * 2);
    g.fill();
  }
  g.restore();
}

function stars(g: Context, lens: Lens, layout: Layout, time: number, paper: boolean) {
  const { left, right, top, bottom, main } = layout;
  const spots = [
    { x: left - 72, y: top - 34, z: 22 }, { x: right + 76, y: top + 18, z: -18 },
    { x: left - 18, y: bottom + 42, z: -34 }, { x: right + 42, y: bottom - 10, z: 38 },
    { x: main.x + 118, y: top - 78, z: 4 },
  ];
  const points = spots.map(spot => lens.project(spot.x, spot.y, spot.z));
  const color = paper ? '#3f4450' : '#f5ead2';
  g.save();
  g.globalAlpha *= .28;
  g.strokeStyle = paper ? '#4a4f5b' : '#c6d2e6';
  g.lineWidth = 1.1;
  g.beginPath();
  points.forEach((point, i) => i ? g.lineTo(point.x, point.y) : g.moveTo(point.x, point.y));
  g.lineTo(points[0].x, points[0].y);
  g.stroke();
  g.restore();
  spots.forEach((spot, i) => {
    g.save();
    local(g, lens, spot.x, spot.y, spot.z);
    const pulse = .72 + .28 * Math.sin(time * 1.35 + i * 2.1);
    const radius = (i === 4 ? 21 : 14 + i * 1.5) * pulse;
    g.globalAlpha *= .55 + .4 * pulse;
    g.fillStyle = color;
    g.beginPath();
    g.moveTo(0, -radius);
    g.quadraticCurveTo(2.2, -2.2, radius, 0);
    g.quadraticCurveTo(2.2, 2.2, 0, radius);
    g.quadraticCurveTo(-2.2, 2.2, -radius, 0);
    g.quadraticCurveTo(-2.2, -2.2, 0, -radius);
    g.fill();
    g.beginPath();
    g.arc(radius * 1.5, -radius * .75, 1.8, 0, Math.PI * 2);
    g.fill();
    g.restore();
  });
}

function halo(g: Context, time: number, paper: boolean) {
  const ink = paper ? '#242834' : '#dbe6f6';
  const red = paper ? '#8b1c36' : '#c52a47';
  const base = g.globalAlpha;
  g.save();
  g.lineCap = 'round';
  g.strokeStyle = ink;
  g.lineWidth = 2;
  for (let i = 0; i < 2; i++) {
    g.globalAlpha = base * (paper ? .46 : .56) * (1 - i * .22);
    g.beginPath();
    const start = time * (.18 + i * .09) + i * Math.PI;
    g.arc(0, 0, 58 + i * 15, start, start + Math.PI * (.66 - i * .12));
    g.stroke();
  }
  const angle = time * .52;
  const px = Math.cos(angle) * 72, py = Math.sin(angle) * 51;
  const glow = g.createRadialGradient(px, py, 0, px, py, 27);
  glow.addColorStop(0, paper ? 'rgba(139,28,54,.4)' : 'rgba(255,188,198,.75)');
  glow.addColorStop(1, 'rgba(0,0,0,0)');
  g.globalAlpha = base;
  g.fillStyle = glow;
  g.fillRect(px - 28, py - 28, 56, 56);
  g.fillStyle = red;
  g.beginPath();
  g.arc(px, py, 4.1, 0, Math.PI * 2);
  g.fill();
  g.restore();
}

function local(g: Context, lens: Lens, x: number, y: number, z: number) {
  const p = lens.project(x, y, z), a = lens.project(x + 1, y, z), b = lens.project(x, y + 1, z);
  g.transform(a.x - p.x, a.y - p.y, b.x - p.x, b.y - p.y, p.x, p.y);
}

export function ornament(g: Context, lens: Lens, layout: Layout, cue: Cue,
  time: number, paper: boolean, alpha: number, progress: number) {
  const { prop } = cue.shot;
  if (prop === 'dust') return;
  const { left, right, top, bottom, main } = layout;
  const center = {
    x: (prop === 'watch' ? main.x - 14 : prop === 'halo' ? left - 108 : prop === 'sprig' ? right + 122 : right + 143)
      + Math.sin(time * 1.16) * 19,
    y: (prop === 'watch' ? top - 39 : prop === 'halo' ? top + 54 : prop === 'sprig' ? top + 24 : top - 15)
      + Math.cos(time * 1.36) * 17,
    z: 34 + Math.sin(time) * 36,
  };
  const ink = paper ? '#212531' : '#ced9ea';
  g.save();
  g.globalAlpha = alpha * .91;
  if (prop === 'stars') {
    stars(g, lens, layout, time, paper);
  } else if (prop === 'rings') {
    rings(g, lens, center, time, paper);
  } else if (prop === 'birds') {
    crane(g, lens, { ...center, x: center.x - 122, y: center.y - 36 }, time, paper);
    crane(g, lens, { ...center, x: left - 256, y: 125, z: -218 }, time + 1.6, paper);
  } else if (prop === 'quotes' || prop === 'corners') {
    local(g, lens, 0, 0, -4);
    for (const side of [-1, 1]) {
      g.save();
      if (side > 0) g.globalAlpha *= smooth((progress - .54) / .23);
      g.translate(side < 0 ? left - 40 : right + 40, side < 0 ? top + 5 : bottom - 5);
      g.scale(-side, -side);
      g.strokeStyle = ink;
      g.lineWidth = 2;
      if (prop === 'corners') {
        g.beginPath();
        g.moveTo(63, 0);
        g.quadraticCurveTo(0, -7, 0, 0);
        g.lineTo(0, 74);
        g.stroke();
      } else {
        g.font = 'bold 111px "Times New Roman",serif';
        g.fillStyle = paper ? '#720c1f' : '#c72145';
        g.fillText('“', 0, 57);
      }
      g.restore();
    }
  } else if (prop === 'cards' || prop === 'note') {
    for (const side of prop === 'note' ? [1] : [1, -1]) {
      g.save();
      local(g, lens, side === 1 ? center.x - 61 : left - 78, side === 1 ? center.y : 145,
        side === 1 ? 29 : -105);
      g.rotate(-.23 * side + .27 * Math.cos(time));
      g.scale(.28 + .72 * Math.abs(Math.sin(time * 1.51 + side)), 1);
      g.fillStyle = paper ? '#151721' : '#eeebe4';
      g.fillRect(-33, -23, 66, 46);
      g.lineWidth = 1.4;
      g.strokeStyle = paper ? '#a9afbf' : '#7d7772';
      g.beginPath();
      g.moveTo(-33, -23);
      g.lineTo(0, 4);
      g.lineTo(33, -23);
      g.stroke();
      g.fillStyle = '#821b2b';
      g.fillRect(-3, 0, 6, 6);
      g.restore();
    }
  } else {
    local(g, lens, center.x, center.y, center.z);
    g.fillStyle = g.strokeStyle = ink;
    if (prop === 'watch') watch(g, paper, time);
    if (prop === 'sprig') sprig(g, paper, time);
    if (prop === 'halo') halo(g, time, paper);
    if (prop === 'mask') {
      g.rotate(-.22);
      for (const side of [-1, 1]) {
        g.scale(side, 1);
        g.beginPath();
        g.moveTo(-2, 0);
        g.quadraticCurveTo(16, -16, 34, -11);
        g.quadraticCurveTo(35, 18, 1, 6);
        g.moveTo(8, 1);
        g.ellipse(17, 0, 9, 4, -.26, 0, Math.PI * 2);
        g.fill('evenodd');
      }
    }
    if (prop === 'snow') {
      g.strokeStyle = '#728797';
      g.rotate(time * .3);
      g.lineWidth = 2.3;
      for (let j = 0; j < 6; j++) {
        g.rotate(Math.PI / 3);
        g.beginPath();
        g.moveTo(0, 0);
        g.lineTo(0, 34);
        g.moveTo(-7, 24);
        g.lineTo(0, 17);
        g.lineTo(7, 24);
        g.stroke();
      }
    }
    if (prop === 'pulse') {
      g.lineWidth = 1.4;
      g.beginPath();
      g.moveTo(-65, 0);
      for (const [x, y] of [[-26, 0], [-16, -7], [-11, 1], [-5, 0], [0, 9], [6, -19], [13, 13],
        [18, -3], [23, 0], [29, 0], [34, -5], [43, 0], [65, 0]]) g.lineTo(x, y);
      g.stroke();
    }
  }
  g.restore();
}

// 这些线条本身已是整句的视觉主角，不再叠加末字旁的手绘下划线。
const soloLine = new Set(['knot', 'slash', 'tail', 'coil', 'braid', 'dotted', 'brush', 'bolt',
  'weave', 'frame', 'guide']);

export function accents(g: Context, lens: Lens, layout: Layout, cue: Cue,
  paper: boolean, alpha: number, progress: number) {
  const { line } = cue.shot;
  if (progress <= 0 || soloLine.has(line)) return;
  const last = layout.letters.at(-1)!;
  const red = paper ? '#8b1c36' : '#c52a47';
  const ink = paper ? '#272c39' : '#d1dcea';
  g.save();
  local(g, lens, last.x, last.y + last.size * .54, last.z);
  g.rotate(-.079);
  g.globalAlpha = alpha * .82;
  g.lineWidth = 1.76;
  g.lineCap = 'round';
  g.strokeStyle = ink;
  const k = smooth(progress);
  if (line === 'stitch') {
    for (const s of [1, -1]) {
      g.save();
      g.translate(s === 1 ? -5 : layout.left - last.x + 112, s === 1 ? -last.size * 1.18 : 4);
      g.rotate(.28 * s);
      g.beginPath();
      g.moveTo(-58, 0);
      g.lineTo(-58 + 116 * k, 0);
      g.stroke();
      for (let i = 0; i < 4 * k; i++) {
        g.strokeStyle = i === 2 ? red : ink;
        g.lineWidth = 3;
        g.beginPath();
        g.moveTo(-42 + i * 18, 6);
        g.lineTo(-31 + i * 18, -6);
        g.stroke();
      }
      g.restore();
    }
  } else if (line === 'loop' || cue.shot.prop === 'mask' || cue.shot.paper && !cue.shot.accent) {
    g.rotate(line === 'loop' ? .22 : 0);
    g.beginPath();
    g.moveTo(-114, -3);
    g.quadraticCurveTo(-113 + 76 * k, -8, -114 + 138 * k, 3);
    g.stroke();
    g.fillStyle = red;
    g.fillRect(-43, -5, 6, 6);
  } else if (line === 'split' || line === 'hook' || line === 'ramp' || cue.shot.prop === 'corners') {
    g.strokeStyle = red;
    g.beginPath();
    g.rect(-98, -21, 184 * k, 44);
    g.clip();
    g.beginPath();
    g.moveTo(-94, 4);
    g.bezierCurveTo(-43, -7, 88, -10, 38, -2);
    g.quadraticCurveTo(-19, 1, -51, 7);
    g.moveTo(-16, 7);
    g.lineTo(22, 4);
    g.stroke();
  }
  g.restore();
}
