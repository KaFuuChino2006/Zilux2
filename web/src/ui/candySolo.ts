import { outline } from './candyPrint';
import * as T from 'three';
import { clamp, ease, mix } from './candyScore';
import type { Mark } from './candyPhrasing';
import type { confectionery } from './candyJewels';
import type { wordPose } from './candyMotion';
const { sin, cos, PI } = Math;
type Letter = {
  time: number;
  text: string;
  x: number;
  y: number;
  advance: number;
  row: number;
  mark: Mark;
  mesh: T.Mesh<T.PlaneGeometry, T.MeshBasicMaterial>;
};
type Phrase = {
  lastGlyph: number;
  text: string;
  mark: Mark;
  x: number;
  y: number;
  span: number;
  row: number;
  start: number;
  end: number;
  power: number;
  progress: number;
};
type Pose = NonNullable<ReturnType<typeof wordPose>>;

// Sweep one continuous highlight through the actual glyph alpha masks.
function glaze(material: T.MeshBasicMaterial) {
  const shine = { value: new T.Vector2(-1, 0) };
  material.onBeforeCompile = (shader) => {
    shader.uniforms.candyFlash = shine;
    shader.fragmentShader =
      'uniform vec2 candyFlash;\n' +
      shader.fragmentShader.replace(
        '#include <map_fragment>',
        `
 #include <map_fragment>
 float d=abs(vMapUv.x+.21*(vMapUv.y-.5)-candyFlash.x);
 diffuseColor.rgb=mix(diffuseColor.rgb,vec3(1.,.987,.89),candyFlash.y*(1.-smoothstep(.0,.118,d)));
 `,
      );
  };
  return shine.value;
}
export function solos(
  letters: Letter[],
  em: number,
  group: T.Group,
  kit: ReturnType<typeof confectionery>,
  colors: string[],
  index: number,
) {
  const acts: Phrase[] = [];
  const links = letters.map((g, k) => {
    const { mark: m } = g;
    if (!m.key && !m.held && !m.repeat) return null;
    const last = acts.at(-1);
    let act = last;
    if (!act || act.row !== g.row || act.mark !== m) {
      act = {
        text: g.text,
        lastGlyph: g.time,
        mark: m,
        row: g.row,
        start: m.start,
        end: m.end,
        x: g.x,
        y: g.y,
        span: g.advance,
        power: 0,
        progress: 0,
      };
      acts.push(act);
    } else {
      const left = act.x - act.span * 0.5,
        right = g.x + g.advance * 0.5;
      act.text += g.text;
      act.lastGlyph = Math.max(g.time, act.lastGlyph);
      act.x = (left + right) * 0.5;
      act.y = (act.y + g.y) * 0.5;
      act.span = right - left;
    }
    const shine = glaze(g.mesh.material);
    // The two imprints share the letter texture and only live for one attack.
    const copies =
      m.repeat || m.key
        ? [0, 1].map((j) => {
            const copy = new T.Mesh(
              g.mesh.geometry,
              new T.MeshBasicMaterial({
                map: g.mesh.material.map,
                transparent: true,
                depthTest: false,
                depthWrite: false,
                color: colors[j ? 7 : 6],
              }),
            );
            copy.visible = false;
            copy.renderOrder = 158 + j + k * 0.0001;
            group.add(copy);
            return copy;
          })
        : [];
    return { act, shine, copies };
  });
  // A moving line of outlined type behind the stressed word. It uses only
  // the text of this onset, and begins after its last glyph has arrived.
  const banners = acts
    .filter((a) => a.mark.key)
    .slice(0, 6)
    .map((a) => {
      const stamp = outline(a.text + '  ' + a.text + '  ' + a.text);
      const texture = new T.CanvasTexture(stamp.image);
      texture.colorSpace = T.SRGBColorSpace;
      const face = new T.Mesh(
        letters[0].mesh.geometry,
        new T.MeshBasicMaterial({ map: texture, transparent: true, depthWrite: false, depthTest: false }),
      );
      face.visible = false;
      face.renderOrder = 84;
      group.add(face);
      return { a, face, ratio: stamp.ratio };
    });
  const make = kit.make;
  const stars = acts.length
    ? Array.from({ length: 9 }, (_, k) =>
        make(group, k === 0 ? 'star' : 'pearl', k % 2 ? '#fff6dc' : colors[7], 248 - k),
      )
    : [];
  const rays = acts.length
    ? Array.from({ length: 12 }, (_, k) =>
        make(group, k % 3 === 0 ? 'star' : 'strand', k % 3 === 1 ? '#fffef3' : colors[[6, 7, 2][k % 3]], 118 + k),
      )
    : [];
  const orbit = acts.some((a) => a.mark.held)
    ? [0, 1].map((k) => make(group, 'hoop', k ? '#fffef4' : colors[7], 133 + k))
    : [];
  const bits = [...stars, ...rays, ...orbit];
  const camera = { x: 0, y: 0, zoom: 0, yaw: 0, pitch: 0, roll: 0, light: 0 };
  function animate(ms: number, amount: number, alpha: number) {
    for (const m of bits) m.visible = false;
    camera.x = camera.y = camera.zoom = camera.yaw = camera.pitch = camera.roll = camera.light = 0;
    let best: Phrase | undefined,
      total = 0;
    for (const a of acts) {
      const age = ms - a.start,
        span = a.end - a.start;
      const { held, repeat, key } = a.mark;
      a.progress = clamp(age / Math.max(120, span));
      const end = held ? span : repeat ? Math.min(435, span) : Math.min(608, Math.max(245, span));
      a.power =
        amount *
        ease(age / (held ? 320 : repeat ? 170 : 215)) *
        (1 - ease((age - end + 48) / (held ? 282 : repeat ? 214 : 304)));
      if (!a.power) continue;
      if (!best || a.power > best.power) best = a;
      const p = a.progress,
        w = a.power;
      total += w;
      camera.x += a.x * w * (repeat ? 0.16 : 0.21);
      camera.y += a.y * w * 0.28;
      camera.zoom += w * (held ? 86 : key ? 145 : 64);
      camera.roll += w * (repeat ? (repeat.beat % 2 ? -0.052 : 0.052) : 0.056 * sin(p * PI));
      camera.pitch += w * (repeat ? 0.087 * sin(p * PI) : held ? 0.103 * sin(p * PI) : -0.04);
      camera.yaw += w * (held ? 0.17 * cos(p * PI) : key ? 0.105 * (index % 2 ? 1 : -1) : 0);
    }
    for (const { a, face, ratio } of banners) {
      const t = clamp((ms - a.lastGlyph - 65) / 780);
      const height = Math.min(359, em * 1.85);
      const direction = index % 2 ? 1 : -1;
      face.visible = t > 0 && t < 1 && a.power > 0.001;
      if (!face.visible) continue;
      face.scale.set(height * ratio, height * (0.6 + 0.4 * ease(t * 3)), 1);
      face.position.set(a.x * 0.53 + direction * (0.5 - t) * height * 1.7, a.y > 0 ? -315 : 315, -196);
      face.rotation.z = direction * 0.156;
      face.material.opacity = 0.64 * alpha * clamp(a.power) * ease(t * 4) * (1 - ease((t - 0.51) / 0.49));
    }
    const limit = 1 / Math.max(1, total);
    camera.x *= limit;
    camera.y *= limit;
    camera.zoom *= limit;
    camera.pitch *= limit;
    camera.roll *= limit;
    camera.yaw *= limit;
    camera.light = clamp(total);
    if (!best || alpha <= 0.001) return;
    const a = best,
      m = a.mark,
      age = ms - a.start,
      p = a.progress,
      power = clamp(a.power),
      opacity = power * alpha;
    const rx = a.span * 0.55 + em * 0.21,
      ry = em * 0.79;
    const sign = index % 2 ? 1 : -1;
    function place(obj: (typeof bits)[number], x: number, y: number, z: number, size: number, strength = 1) {
      obj.visible = true;
      const rate = 1 - z / 1292;
      obj.position.set(x * rate, y * rate, z);
      obj.scale.setScalar(size * rate);
      obj.material.uniforms.alpha.value = opacity * strength;
    }
    if (m.key || m.repeat) {
      const progress = 1 - (1 - clamp(age / 660)) ** 3;
      rays.forEach((obj, k) => {
        const angle = (k * PI) / 6 + 0.26 * progress + index;
        const range = 0.85 + 0.61 * progress;
        place(
          obj,
          a.x + rx * range * cos(angle),
          a.y + ry * range * sin(angle),
          -116 + 68 * sin(angle),
          em * (0.109 + 0.071 * sin(progress * PI)) * power,
          1 - 0.41 * progress,
        );
        obj.rotation.set(0.5 * cos(angle), 0.3 * sin(angle), angle - PI / 2);
        if (k % 3) obj.scale.y *= 1.94;
      });
    }
    if (m.held) {
      const spin = age * 0.0037 * sign;
      orbit.forEach((obj, k) => {
        place(obj, a.x, a.y, -92 - k * 28, 1, 0.82);
        const scale = (0.69 + 0.31 * power) * (1 + k * 0.17);
        obj.scale.set(1.45 * rx * scale, 1.56 * ry * scale, 0.41 * em);
        obj.rotation.set(0.82 + 0.24 * cos(spin), 0.24 * sin(spin), 0.24 * sin(spin + k * 0.57));
      });
      stars.forEach((obj, k) => {
        const angle = spin - k * 0.123 * sign;
        const z = 158 * sin(angle);
        // Depth ordering changes only outside the edges of the word.
        obj.renderOrder = z > 0 ? 246 : 146;
        place(
          obj,
          a.x + rx * 1.21 * cos(angle),
          a.y + ry * 1.04 * sin(angle),
          z,
          em * (k === 0 ? 0.188 : 0.076 * (1 - k / 11)),
          1 - k * 0.084,
        );
        obj.rotation.set(0.46 * sin(angle), angle, angle * 2);
      });
    } else if (m.repeat) {
      const rep = m.repeat;
      const target = acts.find((b) => b.mark.repeat?.group === rep.group && b.mark.repeat.beat === rep.beat + 1);
      const u = target ? clamp(age / Math.max(1, target.start - a.start)) : p;
      stars.forEach((obj, k) => {
        const t = clamp(u - k * 0.042);
        const x = mix(a.x, target?.x ?? a.x, ease(t));
        const y = mix(a.y, target?.y ?? a.y, ease(t)) + em * (0.71 + 0.47 * sin(t * PI));
        place(obj, x, y, 130 * sin(t * PI), em * (k === 0 ? 0.205 : 0.064 * (1 - k / 10)), 1 - k * 0.09);
        obj.rotation.set(0.3, t * PI, t * PI * 1.4);
      });
    }
  }
  function pose(k: number, g: Letter, v: Pose) {
    const link = links[k];
    if (!link) return;
    const { act: a, shine } = link;
    const { held, key, repeat } = a.mark;
    const power = a.power,
      p = a.progress;
    const part = (g.x - a.x) / a.span;
    const wave = sin(PI * (2 * p - part * 0.91));
    const lift = held ? 0.095 * wave : repeat ? 0.175 * sin(PI * p) : 0.067;
    const scale = power * (key ? 0.096 : held ? 0.064 : 0.074);
    v.x += (g.x - a.x) * scale;
    v.y += em * power * lift;
    v.z += power * (key ? 71 : held ? 44 : 58);
    v.rz += power * (held ? 0.054 * wave : repeat ? 0.084 * (repeat.beat % 2 ? -1 : 1) : 0.031);
    v.w *= 1 + scale;
    v.h *= 1 + scale + (held ? 0.073 * power * wave : 0);
    const t = held ? p * 1.43 - 0.21 : p * 1.44 - 0.22;
    shine.set(0.5 + ((t - 0.5) * a.span - (g.x - a.x)) / Math.max(v.w, 1), 0.84 * clamp(power));
  }
  function echo(k: number, g: Letter, age: number) {
    const link = links[k];
    if (!link) return;
    const mesh = g.mesh;
    link.copies.forEach((m, j) => {
      const t = clamp((age - 38 * j) / 536);
      m.visible = mesh.visible && t > 0 && t < 1 && link.act.power > 0.001;
      if (!m.visible) return;
      const sign = (link.act.mark.repeat?.beat ?? 0) % 2 ? -1 : 1;
      m.position.copy(mesh.position);
      m.position.x -= em * (j + 1) * 0.14 * t;
      m.position.y += sign * em * (0.24 + j * 0.18) * t;
      m.position.z -= t * (126 + j * 98);
      m.rotation.copy(mesh.rotation);
      m.rotation.z += sign * 0.126 * t;
      m.scale.copy(mesh.scale);
      m.material.opacity = mesh.material.opacity * clamp(link.act.power) * (1 - ease(t)) * 0.6;
    });
  }
  return {
    animate,
    camera,
    pose,
    echo,
    dispose() {
      for (const { face } of banners) {
        face.material.map?.dispose();
        face.material.dispose();
      }
      for (const m of bits) m.material.dispose();
      for (const link of links) link?.copies.forEach((m) => m.material.dispose());
    },
  };
}
