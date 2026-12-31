import type { InkflightSettings } from './settings';
import { limit } from '../kineticScore';
import { smooth, type Lens } from './score';

type Context = CanvasRenderingContext2D;

function sprite(width: number, height: number, paint: (g: Context) => void) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  paint(canvas.getContext('2d')!);
  return canvas;
}

function beam(g: Context, x: number, y: number, width: number, height: number, angle: number, color: string) {
  g.save();
  g.translate(x, y);
  g.rotate(angle);
  g.scale(width, height);
  const light = g.createRadialGradient(0, 0, 0, 0, 0, 1);
  light.addColorStop(0, color);
  light.addColorStop(1, color.slice(0, 7) + '00');
  g.fillStyle = light;
  g.fillRect(-1, -1, 2, 2);
  g.restore();
}

// The wall stays still. The projected window is a separate layer.
function backdrop(paper: boolean) {
  return sprite(960, 600, g => {
    g.fillStyle = paper ? '#dad7d5' : '#040406';
    g.fillRect(0, 0, 960, 600);
    if (paper) {
      beam(g, 520, 221, 581, 382, .11, '#fffcf4fa');
      beam(g, 443, 150, 360, 446, -.4, '#fffefaad');
      beam(g, 519, 389, 450, 83, .17, '#faf9f380');
    } else {
      beam(g, 496, 284, 407, 252, -.15, '#14223a4e');
      beam(g, 292, 61, 252, 498, -.27, '#27375058');
      beam(g, 321, 95, 127, 472, -.38, '#41587726');
      beam(g, 253, 34, 49, 306, -.34, '#7895b822');
      beam(g, 343, 68, 32, 300, -.47, '#00030e32');
      beam(g, 262, 35, 173, 150, .05, '#54698933');
      beam(g, 670, 358, 355, 145, -.35, '#23354b24');
      beam(g, 544, 559, 527, 161, 0, '#000004ce');
    }
    const film = g.getImageData(0, 0, 960, 600);
    // Fixed grain stays still on pause and after a seek.
    let seed = 7;
    for (let i = 0; i < film.data.length; i += 4) {
      seed = Math.imul(seed, 1664525) + 1013904223 | 0;
      const d = seed / 1073741824 * (paper ? .96 : .61);
      for (let j = 0; j < 3; j++) film.data[i + j] += d;
    }
    g.putImageData(film, 0, 0);
  });
}

function flake(paper: boolean, soft: boolean) {
  return sprite(144, 96, g => {
    g.translate(72, 48);
    if (soft) g.filter = 'blur(5px)';
    const grad = g.createLinearGradient(-46, 0, 47, 0);
    grad.addColorStop(0, paper ? '#b4b1ac' : '#475871');
    grad.addColorStop(.37, paper ? '#747582' : '#f2f8ff');
    grad.addColorStop(.63, paper ? '#b3b0b2' : '#9fafca');
    grad.addColorStop(1, paper ? '#464b58' : '#d4dfed');
    g.fillStyle = grad;
    g.beginPath();
    g.moveTo(-49, 13);
    g.bezierCurveTo(-22, 7, -12, -24, 48, -12);
    g.bezierCurveTo(12, -7, 14, 17, -49, 13);
    g.fill();
    g.strokeStyle = paper ? '#44485880' : '#ffffffad';
    g.lineWidth = 1.7;
    g.quadraticCurveTo(-5, -9, 48, -12);
    g.stroke();
  });
}

const wrap = (v: number, step: number) => v - Math.floor(v / step) * step;

// A single blurred silhouette includes the wall around the opening,
// the outer frame, and the narrow mullions. Cache it at wall resolution.
function windowMask(o: InkflightSettings) {
  return sprite(1024, 832, g => {
    const cols = [0, 2, 3, 5][o.panes], rows = o.panes === 3 ? 1 : 2;
    const width = 880 / cols, height = 686 / rows;
    g.filter = 'blur(' + (1 + o.softness * .23) + 'px)';
    g.fillStyle = '#070912';
    g.beginPath();
    g.rect(-110, -110, 1244, 1052);
    for (let i = 0; i < cols; i++) for (let j = 0; j < rows; j++) {
      g.rect(72 + i * width + 10, 73 + j * height + 12, width - 20, height - 24);
    }
    g.fill('evenodd');
  });
}

export function atmosphere() {
  let mask: HTMLCanvasElement | undefined, maskKey = '';
  const night = backdrop(false), day = backdrop(true);
  const flakes = [flake(false, false), flake(false, true), flake(true, false), flake(true, true)];
  const points = [false, true].map(paper => sprite(64, 64, g => {
    beam(g, 32, 32, 32, 32, 0, paper ? '#3439479c' : '#96b1e072');
    beam(g, 32, 32, 14, 14, 0, paper ? '#232836fa' : '#eff6fffa');
  }));
  let seed = 3417;
  const rnd = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
  const field = Array.from({ length: 405 }, (_, i) => ({
    x: rnd() * 3700, y: rnd() * 2140, z: rnd() * 3440,
    size: i % 7 === 0 ? 32 + rnd() * 72 : 2.3 + 8.8 * rnd() ** 3,
    phase: rnd() * 6.28, spin: .33 + rnd() * 1.45, speed: rnd() * 28 + 8,
    flake: i % 7 === 0,
  }));
  function background(g: Context, w: number, h: number, paper: boolean,
    view: { x: number; y: number; yaw: number; pitch: number; roll: number },
    o: InkflightSettings, accent: readonly [number, number, number], time: number) {
    g.drawImage(paper ? day : night, -w / 2, -h / 2, w, h);
    // Scene washes and bokeh drift behind the wall. Each lyric section gets
    // its own tint, so the palette changes as the song moves forward.
    const [r, gc, b] = accent;
    const span = Math.max(w, h);
    const wash = (x: number, y: number, radius: number, alpha: number, color: string) => {
      const glow = g.createRadialGradient(x, y, 0, x, y, radius);
      glow.addColorStop(0, color.replace('ALPHA', alpha.toFixed(3)));
      glow.addColorStop(.52, color.replace('ALPHA', (alpha * .34).toFixed(3)));
      glow.addColorStop(1, color.replace('ALPHA', '0'));
      g.fillStyle = glow;
      g.fillRect(-w / 2, -h / 2, w, h);
    };
    g.save();
    g.globalCompositeOperation = paper ? 'source-over' : 'screen';
    const drift = view.x * .11 + view.yaw * 55, rise = view.y * .11 + view.pitch * 55;
    wash(-w * .2 + Math.sin(time * .31) * w * .07 + drift,
      -h * .17 + Math.cos(time * .27) * h * .06 + rise, span * .74,
      paper ? .11 : .22, `rgba(${r},${gc},${b},ALPHA)`);
    wash(w * .26 + Math.cos(time * .21 + 1.1) * w * .06 - drift,
      h * .2 + Math.sin(time * .24 + .6) * h * .05 - rise, span * .62,
      paper ? .08 : .14, `rgba(${255 - r},${255 - gc},${255 - b},ALPHA)`);
    for (let i = 0; i < 4; i++) {
      const phase = time * (.16 + i * .025) + i * 2.1;
      const bx = Math.cos(phase) * w * (.24 + i * .025) + drift * (.35 + i * .12);
      const by = Math.sin(phase * 1.27 + i) * h * (.2 + i * .02) + rise * (.25 + i * .1);
      const radius = Math.min(w, h) * (.13 + i * .024);
      const alpha = (paper ? .04 : .075) * (.7 + .3 * Math.sin(phase * 1.9));
      wash(bx, by, radius, alpha, i % 2 ? 'rgba(255,249,236,ALPHA)' : `rgba(${r},${gc},${b},ALPHA)`);
    }
    g.restore();
    const vignette = g.createRadialGradient(0, 0, Math.min(w, h) * .22, 0, 0, span * .7);
    vignette.addColorStop(0, 'rgba(0,0,0,0)');
    vignette.addColorStop(1, paper ? 'rgba(66,49,43,.11)' : 'rgba(0,2,10,.42)');
    g.fillStyle = vignette;
    g.fillRect(-w / 2, -h / 2, w, h);
    if (!o.shadow) return;
    const key = o.softness + '/' + o.panes;
    if (!mask || maskKey !== key) {
      mask = windowMask(o);
      maskKey = key;
    }
    const k = o.parallax / 100;
    // The window is fixed to the wall. Camera motion only adds a small drift;
    // size and roll belong to the viewport and the user's window settings.
    const scale = Math.max(w / 867, h / 665) * o.windowSize / 100;
    const driftX = w * .032 * Math.tanh((view.x * .16 - view.yaw * 105) * k / (w * .032));
    const driftY = h * .032 * Math.tanh((view.y * .16 - view.pitch * 105) * k / (h * .032));
    g.save();
    g.translate(-.07 * w + driftX, -.125 * h + driftY);
    g.rotate(o.windowTilt * Math.PI / 180);
    g.transform(scale, -.135 * scale, -.18 * scale, scale, 0, 0);
    // Extend the wall beyond the mask for extreme zooms and portrait windows.
    g.globalAlpha = o.shadow / 100 * (paper ? .39 : .88);
    g.fillStyle = '#070912';
    g.beginPath();
    g.rect(-10000, -10000, 20000, 20000);
    g.rect(-511, -415, 1022, 830);
    g.fill('evenodd');
    g.drawImage(mask, 1, 1, 1022, 830, -511, -415, 1022, 830);
    g.restore();
  }
  function particles(g: Context, lens: Lens, time: number, w: number, h: number,
    paper: boolean, amount: number, depth: number, front: boolean) {
    const count = Math.round(amount * 270);
    for (let i = 0; i < count; i++) {
      const s = field[i];
      const z = wrap(s.z - lens.z + 940, 3440) - 940;
      if ((z < -235) !== front) continue;
      const phase = s.phase + time * s.spin;
      const x = wrap(s.x + 44 * Math.sin(phase * .55) - lens.x, 3700) - 1850;
      const y = wrap(s.y + time * s.speed - lens.y, 2140) - 1070;
      const p = lens.project(lens.x + x, lens.y + y, lens.z + z);
      if (Math.abs(p.x) > w * .5 + 110 || Math.abs(p.y) > h * .5 + 110 || p.scale >= 5) continue;
      const fog = smooth((z + 940) / 340) * (1 - smooth((z - 900) / 1600));
      const center = smooth((Math.hypot(p.x, p.y) - 110) / 330);
      const twinkle = .18 + .57 * (.5 + .5 * Math.cos(phase * 1.26)) ** 2;
      const alpha = limit(twinkle * fog * (.10 + .9 * center) * (paper ? .49 : 1) * (s.flake ? 1.58 : 1));
      if (alpha < .022) continue;
      const blur = limit(depth * Math.abs(p.z) / 710);
      const size = s.size * p.scale;
      if (s.flake) {
        g.save();
        g.translate(p.x, p.y);
        g.rotate(phase * .51 + lens.roll);
        g.scale(1, .18 + .82 * Math.abs(Math.cos(phase)));
        const id = paper ? 2 : 0;
        g.globalAlpha = alpha * (1 - blur);
        g.drawImage(flakes[id], -size * .75, -size * .50, size * 1.5, size);
        g.globalAlpha = alpha * blur;
        g.drawImage(flakes[id + 1], -size * .75, -size * .50, size * 1.5, size);
        g.restore();
      } else {
        const d = size * (1 + blur * .9);
        g.globalAlpha = alpha;
        g.drawImage(points[Number(paper)], p.x - d, p.y - d, d * 2, d * 2);
      }
    }
    g.globalAlpha = 1;
  }
  return { background, particles };
}
