import * as T from 'three';
import { cream, surface } from './candyArt';
import { tools } from './candyMurals';
import { ease } from './candyScore';
import { BALLOON, LAGOON, SUNSET } from './candyVoyage';

type Print = (image: HTMLCanvasElement, order: number) => T.Mesh<T.PlaneGeometry, T.MeshBasicMaterial>;
const { sin, cos, PI } = Math;

// Overscan lets the camera look past the edges of the lyric composition.
// Paint once per board. All moving objects use the same plane and disposal
// path as the candy lettering.
function horizon(mode: number, colors: string[], width: number) {
  const c = surface(1536, 1024);
  c.scale(0.512, 0.512);
  c.translate(1500, 1000);
  const { box, fade, orb, path, star } = tools(c);
  const [paper, base, fruit, ice, , shade, syrup, jam, ink] = colors;
  const sky = (...stops: string[]) => box(-1500, -1000, 3000, 2000, 0, fade(0, -680, 0, 1400, ...stops));
  if (mode === BALLOON) {
    sky('#60c9fc', '#a9e7ff', paper, '#fff2bf', base);
    const x = -0.21 * width;
    for (const r of [292, 228, 179]) orb(x, -298, r, '#fff5bc48');
    orb(x, -298, 149, fade(x, -432, 0, 298, cream, '#ffe68a'));
    for (let j = 0; j < 3; j++) {
      const y = 430 + j * 80;
      const color = [cream, fruit, base][j];
      box(-1500, y, 3000, 700, 0, color);
      for (let k = -13; k <= 13; k++) orb(k * 130 + j * 43, y, 110 + 38 * sin(5 * k + j), color);
    }
    // Fine contrails and distant clouds.
    for (let j = 0; j < 21; j++) {
      const x = 1320 * sin(j * 21.5),
        y = 372 * cos(j * 4.6);
      box(x, y, 76 + 60 * sin(j), 9, 5, '#ffffff92');
      if (j % 3 === 0) box(x + 56, y - 19, 85, 7, 4, '#ffffff9c');
    }
  } else if (mode === LAGOON) {
    sky('#fcfff1', '#69ecf1', '#328dd4', '#3543a0', ink);
    for (let j = -9; j <= 9; j++) {
      const x = 126 * j,
        w = 55 + 39 * sin(j * 7);
      path(`M${x} -740 h${w} l${w - 420} 1180 h${-2 * w} Z`, fade(0, -640, 0, 985, '#ffffff88', '#ffffff00'));
    }
    for (let j = 0; j < 145; j++) {
      const x = sin(j * 94.58) * 1180,
        y = 633 * cos(j * 4.24);
      orb(x, y, 1.5 + (j % 5), '#deffff92');
      if (j % 7 === 0) orb(x, y, 13, '#deffff72', 3);
    }
    for (let j = -14; j <= 14; j++) {
      const x = j * 90,
        y = 573 + 52 * sin(j);
      orb(x, y, 115 + 52 * cos(j * 5), '#27387b');
      for (let k = 0; k < 3; k++) {
        const h = 120 + 112 * sin(j * 9 + k);
        path(`M${x} ${y} q-68 -99 ${k * 44 - 56} ${-h} q45 65 ${56 - k * 44} ${h}`, [shade, '#397cc0', '#3756a6'][k]);
      }
    }
    box(-1500, 558, 3000, 600, 0, '#27387b');
  } else {
    sky('#191546', '#46308b', jam, '#ff8f9a', ink);
    const x = width * 0.17;
    const halo = c.createRadialGradient(x, -135, 163, x, -135, 570);
    halo.addColorStop(0, '#ff8446b8');
    halo.addColorStop(1, '#ff698000');
    orb(x, -135, 570, halo);
    c.save();
    c.beginPath();
    c.arc(x, -135, 284, 0, 2 * PI);
    c.clip();
    const gold = fade(0, -428, 0, 560, '#ffffbf', '#ffbb4f', '#ff4d90');
    box(x - 300, -430, 600, 241, 0, gold);
    for (let j = 0; j < 10; j++) box(x - 300, -184 + j * 35, 600, 29 - j * 2, 0, gold);
    c.restore();
    for (let row = 0; row < 2; row++) {
      for (let j = -25; j <= 25; j++) {
        const x = j * 64 + 33 * row;
        const y =
          92 - (0.29 + Math.min(1, (Math.abs(x) / width) * 2)) * (122 + 112 * sin(j * 3.7 + row * 2)) + row * 53;
        const color = row ? '#251c58' : '#513179';
        box(x, y, 67, 1000, 0, color);
        box(x, y, 65, 4, 0, row ? syrup : ice);
        if (j % 4 === 0) {
          box(x + 13, y - 59, 4, 62, 1, color);
          orb(x + 15, y - 60, 4, '#ff88a7');
        }
        for (let k = 0; k < 15; k++) {
          if (sin(j * k + k + row) > 0)
            box(x + 9 + (k % 3) * 17, y + 14 + Math.floor(k / 3) * 15, 10, 5, 1, k % 4 ? '#dfa6ff9f' : cream);
        }
      }
    }
  }
  for (let j = 0; j < 62; j++) star(1090 * sin(74 * j), -578 + 492 * cos(j * 1.7), 5 + (j % 6) * 3, cream);
  return c.canvas;
}

function aerostat(color: string, shade: string) {
  const c = surface(360, 496);
  const { path, orb, box, fade, star } = tools(c);
  c.translate(180, 174);
  const panel = 'M0 -154 C-182 -154 -218 26 -54 166 H54 C218 26 182 -154 0 -154';
  path('M-51 136 L-32 244 M51 136 L32 244 M-17 138 L-11 244 M17 138 L11 244', shade, 5);
  path(panel, cream, 13);
  path(panel, fade(-148, -140, 248, 320, cream, color, shade));
  for (const dir of [-1, 1]) {
    c.save();
    c.scale(dir, 1);
    path(
      'M0 -154 C99 -154 144 16 35 166 L14 166 C63 -18 42 -154 0 -154',
      fade(0, -108, 0, 311, cream, '#fff2e4', '#ffbc8e'),
    );
    path('M0 24 Q42 98 91 29 Q125 66 146 -8', cream, 5);
    for (const [x, y] of [
      [43, 58],
      [91, 29],
      [124, 40],
    ])
      orb(x, y, 9, '#ffce46');
    c.restore();
  }
  orb(-44, -22, 107, '#ffffffb0', 10, 3.42, 4.45);
  box(-55, 153, 110, 32, 15, shade);
  box(-47, 227, 94, 66, 21, cream, 9);
  box(-47, 227, 94, 66, 21, fade(0, 235, 0, 60, '#ffc259', '#dc6962'));
  box(-54, 220, 108, 21, 10, shade);
  star(0, 264, 23, cream);
  return c.canvas;
}

function cloud(color: string) {
  const c = surface(760, 324);
  const { path, fade } = tools(c);
  const outline =
    'M84 298 C-25 298 -10 120 115 162 C95 48 242 33 279 88 C354 -44 561 26 549 157 C617 113 664 166 663 190 C773 158 776 298 684 298Z';
  path(outline, cream, 9);
  path(outline, fade(0, 129, 0, 192, cream, '#ffeaf3', color));
  path('M40 236 Q60 280 115 235 Q186 306 261 240 Q356 292 476 229 Q564 274 642 233', '#ffffff8a', 10);
  return c.canvas;
}

function medusa(color: string, accent: string) {
  const c = surface(392, 576);
  const { path, fade, orb, star } = tools(c);
  c.translate(196, 202);
  for (let j = -3; j <= 3; j++) {
    const x = j * 41,
      d = 212 + 98 * cos(j * 1.79);
    const line = `M${x} -31 c-115 144 109 131 14 ${d}`;
    path(line, fade(0, 0, 0, d, color, '#fffaff77'), j % 2 ? 21 : 8);
    path(line, '#fffaffb0', 3);
    orb(x + 14, d - 31, 7, cream);
  }
  const dome =
    'M-174 0 C-169 -246 169 -246 174 0 Q150 58 111 16 Q73 74 38 29 Q0 76 -38 29 Q-73 74 -111 16 Q-150 58 -174 0';
  path(dome, fade(-124, -169, 192, 190, cream, color, accent + 'bc', color));
  path(dome, '#ffffffea', 7);
  path('M-140 -58 Q-112 -138 -39 -151', cream, 13);
  for (let j = -3; j <= 3; j++) orb(43 * j, -9 - 3 * j * j, 9 + (j % 2) * 4, '#ffffffb3');
  star(69, -93, 38, cream);
  star(111, -71, 15, cream);
  return c.canvas;
}

function highway(colors: string[]) {
  const c = surface(1536, 256);
  const { box, fade } = tools(c);
  c.translate(768, 0);
  box(-768, 0, 1536, 256, 0, fade(-768, 0, 1536, 0, '#21174d', '#563381', '#21174d'));
  c.shadowBlur = 9;
  c.shadowColor = '#eb72ff';
  for (let x = -768; x <= 768; x += 48) box(x, 0, 1.6, 256, 0, '#fa8def');
  for (let y = 0; y < 256; y += 64) box(-768, y, 1536, 3, 0, '#d999ff');
  box(-101, 0, 202, 256, 0, fade(-101, 0, 202, 0, colors[5], '#241951', colors[5]));
  for (const dir of [-1, 1]) {
    box(dir * 105 - 3, 0, 6, 256, 0, '#ffeb86');
    box(dir * 98 - 1, 0, 2, 256, 0, cream);
    for (let y = 0; y < 256; y += 128) box(dir * 35 - 2, y, 4, 62, 0, '#90eaff');
  }
  return c.canvas;
}

export function scenery(mode: number, width: number, colors: string[], print: Print, index: number) {
  const background = print(horizon(mode, colors, width), -1500);
  // 地形/公路这类贴地背景层与远景画板同属「效果自绘的背景」，透明模式下要一起隐藏。
  const ground: T.Mesh[] = [];
  const unit = Math.min(1, Math.sqrt(width / 1390));
  const side = index % 2 ? -1 : 1;
  const objects: ((time: number, energy: number, alpha: number, phase: number) => void)[] = [];
  if (mode === SUNSET) {
    const road = print(highway(colors), -720);
    ground.push(road);
    const map = road.material.map!;
    map.wrapT = T.RepeatWrapping;
    map.repeat.y = 6;
    road.scale.set(6200, 6200, 1);
    road.rotation.x = -PI / 2;
    road.position.set(0, -329, -2020);
    objects.push((time, energy, alpha, phase) => {
      map.offset.y = time * 0.72;
      road.material.opacity = alpha * (1 - ease((Math.abs(phase) - 0.19) / 0.34));
      road.material.color.setScalar(1 + energy * 0.36);
    });
  } else {
    const balloon = mode === BALLOON;
    for (let j = 0; j < 4; j++) {
      const color = colors[[6, 2, 7, 3][j]];
      const mesh = print(balloon ? aerostat(color, colors[5]) : medusa(color, colors[7]), -110 + j);
      const dir = side * (j % 2 ? -1 : 1);
      const size = [148, 102, 292, 234][j] * unit;
      const z = [-311, -205, 72, 128][j],
        factor = 1 - z / 1349;
      const x = dir * width * [0.24, 0.18, 0.454, 0.424][j];
      const y = width < 860 ? [-412, 442, 342, -359][j] : [-304, 345, 158, -196][j];
      objects.push((time, energy, alpha) => {
        const a = time * (balloon ? 0.69 : 1.21) + 2.28 * j + index;
        const flex = balloon ? 0 : 0.082 * sin(2.4 * a) + energy * 0.065;
        const lift = balloon ? 47 * sin(a) : 78 * sin(a) + 24 * cos(2.4 * a);
        mesh.position.set(factor * (x + unit * 44 * cos(a * 0.81)), factor * (y + lift + 28 * energy), z + 44 * cos(a));
        mesh.rotation.set(0.09 * sin(a), 0.23 * cos(a), (balloon ? 0.105 : 0.245) * cos(a));
        mesh.scale.set(size * factor * (1 + flex), size * factor * (balloon ? 1.38 : 1.47) * (1 - flex), 1);
        mesh.material.opacity = alpha;
      });
    }
    if (balloon) {
      for (const dir of [-1, 1]) {
        const puff = print(cloud(colors[1]), -63 + dir);
        puff.scale.set(947, 404, 1);
        objects.push((time, energy, alpha) => {
          puff.position.set(width * dir * 0.39 + 78 * sin(time * 0.41), -458 + 38 * cos(time + dir) + 18 * energy, 120);
          puff.material.opacity = alpha;
        });
      }
    }
  }
  return {
    background,
    setBackgroundVisible(visible: boolean) {
      background.visible = visible;
      for (const mesh of ground) mesh.visible = visible;
    },
    animate(seconds: number, enter: number, opacity: number, hit: number, pulse: number, phase: number) {
      const alpha = opacity * ease(enter / 0.66);
      for (const update of objects) update(seconds, hit * 0.64 + pulse * 0.36, alpha, phase);
    },
  };
}
