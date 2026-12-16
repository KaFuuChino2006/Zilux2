import type { confectionery } from './candyJewels';
import * as T from 'three';
import { surface, cream as white } from './candyArt';
import { tools, mural } from './candyMurals';
import { clamp, ease } from './candyScore';
import { bounce } from './candyMotion';
import type { compose } from './candyEdition';

type Print = (image: HTMLCanvasElement, order: number) => T.Mesh<T.PlaneGeometry, T.MeshBasicMaterial>;
type Letter = ReturnType<typeof compose>['glyphs'][number] & { mesh: ReturnType<Print> };
const { cos, sin, PI, max, min } = Math;

function ferrisStand(colors: string[]) {
  const c = surface(768, 768);
  const { path, box, fade } = tools(c);
  c.translate(384, 64);
  const legs = 'M-302 632 L0 0 L302 632';
  path(legs, colors[5] + '66', 64);
  path(legs, white, 54);
  path(legs, fade(0, 0, 0, 620, colors[2], white, colors[1]), 29);
  box(-361, 608, 722, 70, 35, white);
  box(-350, 619, 700, 48, 24, colors[1]);
  return c.canvas;
}

function wheel(id: number, colors: string[]) {
  const c = surface(936);
  const { orb, turn, box, fade, star } = tools(c);
  c.translate(468, 468);
  if (id === 28) {
    orb(0, 0, 450, fade(-341, -370, 710, 746, colors[8], colors[5], colors[4], colors[8], colors[5]));
    for (let j = 0; j < 32; j++) orb(0, 0, 180 + j * 8, white + '60', j % 4 ? 1 : 4);
    for (const a of [0, PI]) {
      c.beginPath();
      c.moveTo(0, 0);
      c.arc(0, 0, 449, a, a + 0.44);
      c.fillStyle = '#ffffff52';
      c.fill();
    }
    orb(0, 0, 164, colors[2]);
    orb(0, 0, 144, white, 5);
    orb(0, 0, 29, white);
    star(-22, -79, 43, white);
  } else {
    for (const r of [221, 362, 400]) orb(0, 0, r, white, 16);
    orb(0, 0, 379, colors[7], 13);
    for (let k = 0; k < 12; k++)
      turn(0, 0, (k * PI) / 6, () => {
        box(-7, 0, 14, 396, 7, white);
        orb(0, 390, 56, colors[1 + (k % 4)]);
        orb(0, 390, 51, white, 8);
        star(0, 390, 35, white);
      });
    orb(0, 0, 63, colors[6]);
    star(0, 0, 45, white);
  }
  return c.canvas;
}

function badge(id: number, colors: string[], n: number, ratio: number) {
  const c = surface(Math.min(3072, Math.max(88, Math.round(280 * ratio))), 280);
  const { box, path, orb, fade, star, turn } = tools(c);
  const w = c.canvas.width,
    flavor = colors[(n % 4) + 1],
    edge = colors[5];
  const gloss = fade(0, 0, w, 280, white, flavor, colors[2], white);
  switch (id) {
    case 25: {
      box(12, 18, w - 24, 209, 84, edge + '88');
      box(12, 7, w - 24, 209, 84, white);
      box(22, 17, w - 44, 188, 76, gloss);
      const x = n % 2 ? w * 0.77 : w * 0.23;
      c.translate(x, 186);
      c.scale(n % 2 ? -1 : 1, 1);
      path('M-24 0 Q-15 41 -54 80 Q30 62 66 0', white);
      break;
    }
    case 26:
      box(6, 19, w - 12, 257, 23, edge);
      box(6, 4, w - 12, 253, 23, white);
      box(14, 16, w - 28, 203, 17, gloss);
      box(w * 0.32, 231, w * 0.36, 8, 4, flavor);
      break;
    case 29:
      box(12, 7, w - 24, 266, 72, white);
      box(20, 15, w - 40, 250, 63, gloss);
      orb(w / 2, 25, 10, edge);
      break;
    case 30:
      box(8, 29, w - 16, 247, 9, edge + '69');
      box(7, 21, w - 16, 246, 8, white);
      box(21, 37, w - 44, 186, 4, gloss);
      turn(w * 0.48, 23, n % 2 ? -0.089 : 0.11, () => box(-77, -18, 154, 36, 3, colors[3] + 'db'));
      for (let j = 0; j < 3; j++) star(w * 0.5 + (j - 1) * 32, 245, 13, colors[6]);
      break;
    case 31:
      c.translate(w / 2, 140);
      c.scale(w / 280, 1);
      orb(0, 0, 133, fade(-63, -127, 172, 269, '#ffffffeb', flavor + 'a1', white + '6d', colors[4] + 'db', white));
      orb(0, 0, 132, white, 6);
      orb(0, 0, 115, white, 10, 3.7, 4.34);
      orb(-24, -112, 8, white);
      break;
    case 38:
      box(6, 6, w - 12, 268, 36, gloss);
      box(12, 12, w - 24, 256, 30, white, 8);
      break;
  }
  return c.canvas;
}

export function theatre(
  id: number,
  letters: Letter[],
  width: number,
  em: number,
  colors: string[],
  print: Print,
  group: T.Group,
  kit: ReturnType<typeof confectionery>,
) {
  const background = print(mural(id, colors), -440);
  const spin = id === 28 || id === 36 ? print(wheel(id, colors), -297) : null;
  const stand = id === 36 ? print(ferrisStand(colors), -298) : null;
  const hub = spin ? new T.Object3D() : null;
  if (hub && spin) {
    group.add(hub);
    hub.position.set(-width * (id === 28 ? 0.453 : 0.372), id === 28 ? 0 : 19, -202);
    hub.add(spin);
    if (stand) {
      // The stand's apex is at (384, 64). Keep it exactly at the centre
      // of the 936px wheel, even when viewed edge-on or during a bounce.
      stand.scale.set(768 / 936, 768 / 936, 1);
      stand.position.y = (64 - 384) / 936;
      hub.add(stand);
    }
  }
  const byLine = id === 25 || id === 30;
  const cards: [Letter, ...Letter[]][] = [];
  if ([25, 26, 29, 30, 31, 38].includes(id)) {
    for (const g of letters) {
      const prev = cards.at(-1);
      if (prev && prev[0].row === g.row && (byLine || g.word === prev[0].word)) prev.push(g);
      else cards.push([g]);
    }
  }
  const plates = cards.slice(0, 30).map((set, j) => {
    const first = set[0],
      last = set.at(-1)!;
    const x = (last.x + last.advance / 2 + first.x - first.advance / 2) / 2,
      y = (first.y + last.y) / 2;
    const rot = first.rot;
    const span = (last.x - first.x + (first.advance + last.advance) * 0.5) / max(0.8, cos(rot));
    const h = max(...set.map((g) => g.h));
    const w = span + em * (byLine ? 1.12 : id === 31 ? 0.88 : 0.58),
      height = h * (byLine ? 1.27 : id === 31 ? 1.18 : 1.05);
    const mesh = print(badge(id, colors, j, w / height), 142 + j * 0.01);
    return { first, set, x, y, rot, w, height, mesh };
  });
  const pendants = plates
    .filter((p) => id === 29 && p.first.row % 8 === 0)
    .map((p) => ({ p, cord: kit.make(group, 'strand', white, 102) }));
  const trail = [24, 27, 32, 33, 34, 37, 39].includes(id)
    ? Array.from({ length: 13 }, (_, k) =>
        kit.make(group, k === 0 ? 'star' : 'pearl', k === 0 ? colors[6] : k % 3 ? white : colors[2], 107 + k),
      )
    : [];
  const cues = letters.filter((l, j) => j === 0 || l.onset !== letters[j - 1].onset);
  const reflected =
    id === 35
      ? letters.map((g) => {
          const m = new T.Mesh(
            g.mesh.geometry,
            new T.MeshBasicMaterial({
              map: g.mesh.material.map,
              transparent: true,
              depthTest: false,
              depthWrite: false,
              color: colors[3],
            }),
          );
          m.renderOrder = 105;
          g.mesh.parent!.add(m);
          return m;
        })
      : [];
  return {
    background,
    animate(ms: number, seconds: number, motion: number, enter: number, exit: number, opacity: number, hit: number) {
      const fade = opacity * (motion ? ease(enter * 1.94) * (1 - ease((exit - 0.26) / 0.66)) : 1);
      if (spin && hub) {
        const progress = motion ? bounce(clamp((enter - 0.16) * 1.54), 0.53) : 1;
        const r = (id === 28 ? 1012 : 948) * min(1, Math.sqrt(width / 1470)) * progress * (1 + hit * 0.071);
        hub.scale.set(r, r, 1);
        spin.rotation.z = (id === 28 ? -0.76 : 0.24) * seconds + hit * 0.086;
        if (stand) stand.material.opacity = fade;
        spin.material.opacity = fade;
      }
      for (const [j, { first, set, x, y, rot, w, height, mesh }] of plates.entries()) {
        const age = ms - first.onset;
        const inTime = motion ? clamp((age + 67) / 425) : Number(age >= 0);
        const out = motion ? ease((exit - 0.034 * (j % 4)) / 0.58) : 0;
        mesh.visible = inTime > 0 && out < 1;
        if (!mesh.visible) continue;
        let response = 0;
        for (const g of set) response = max(response, sin(PI * clamp((ms - g.onset) / 437)));
        const pop = bounce(inTime, 0.72) * (1 - out);
        const lift = motion * response;
        const depth = (first.depth + set[set.length - 1].depth) * 0.5 - 36;
        const factor = 1 - depth / 1292;
        const offset = id === 30 ? -0.034 * height : id === 25 ? -0.092 * height : id === 26 ? -0.111 * height : 0;
        mesh.position.set(
          x * factor,
          (y + offset + em * ((id === 26 ? -0.21 : 0.046) * lift - (1 - pop) * 0.29)) * factor,
          depth,
        );
        mesh.rotation.set(
          (1 - pop) * (id === 30 ? -1.3 : 0.57),
          id === 38 ? (j % 2 ? 1 : -1) * (0.36 + 0.55 * (1 - pop)) : 0,
          rot + (1 - pop) * (j % 2 ? 0.18 : -0.18),
        );
        mesh.scale.set(w * factor * pop, height * factor * pop * (1 + lift * 0.06), 1);
        mesh.material.opacity = opacity * ease(inTime * 3);
      }
      pendants.forEach(({ p, cord }) => {
        const top = p.mesh.position.y + p.height * 0.4;
        cord.visible = p.mesh.visible;
        cord.position.set(p.mesh.position.x, (top + 812) / 2, p.mesh.position.z - 7);
        cord.scale.set(8, max(1, (812 - top) / 2), 8);
        cord.material.uniforms.alpha.value = p.mesh.material.opacity;
      });
      if (trail.length) {
        // The path advances one segment per onset and slows on a held word.
        let distance = 0;
        for (const cue of cues) distance += ease((ms - cue.onset) / max(315, min(840, cue.end - cue.onset)));
        const head = motion ? distance / cues.length : 1;
        trail.forEach((m, k) => {
          const u = clamp(head - 0.018 * k);
          const wave = sin(u * 2 * PI);
          let x = width * 0.87 * (u - 0.5),
            y = 316 + 87 * wave;
          switch (id) {
            case 24:
              y = 297 + x * 0.105 + 53 * sin(3 * PI * u);
              break;
            case 27:
              x = width * 0.372 * wave;
              y = 209 * sin(4 * PI * u);
              break;
            case 32:
              y = x * 0.266 - 271;
              break;
            case 33:
              y = -242 + 86 * sin(u * PI * 2) ** 2;
              break;
            case 34:
              y = 284 + 53 * sin(9 * PI * u);
              break;
            case 37:
              y = -280 + 104 * sin(8 * PI * u) ** 7;
              break;
            case 39:
              x = -x;
              y = 388 + x * 0.19 - 73 * wave;
              break;
          }
          const z = 37 * cos(u * PI * 3);
          m.visible = u > 0;
          m.position.set(x, y, z);
          m.scale.setScalar((k ? 18 - k * 0.88 : 56) * min(1, width / 1150) * (1 + 0.23 * hit));
          m.rotation.set(0.32, seconds, PI * 2 * u);
          m.material.uniforms.alpha.value = fade * (1 - k * 0.049);
        });
      }
      reflected.forEach((m, k) => {
        const g = letters[k].mesh;
        m.visible = g.visible;
        if (!m.visible) return;
        m.position.set(g.position.x, -326 - g.position.y * 0.42, g.position.z - 68);
        m.rotation.set(-g.rotation.x, g.rotation.y, -g.rotation.z);
        m.scale.set(g.scale.x, -g.scale.y * 0.42, 1);
        m.material.opacity = g.material.opacity * 0.42;
      });
    },
    dispose() {
      for (const m of reflected) m.material.dispose();
      for (const m of trail) m.material.dispose();
      for (const p of pendants) p.cord.material.dispose();
    },
  };
}
