import { outline } from './candyPrint';
import * as T from 'three';
import { clamp, ease, mix, soloFocus } from './candyScore';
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
  jelly?: ReturnType<typeof jellySurface>;
  mesh: T.Mesh<T.PlaneGeometry, T.MeshBasicMaterial>;
};
type Phrase = {
  style: number;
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

// All layers of the same glyph use this surface. Reconstruct from UVs so
// pausing, seeking and turning the effect off never leave a distorted glyph.
export function jellySurface() {
  const geometry = new T.PlaneGeometry(1, 1, 10, 12);
  const vertices = geometry.getAttribute('position') as T.BufferAttribute;
  const uv = geometry.getAttribute('uv');
  vertices.setUsage(T.DynamicDrawUsage);
  let bent = false;
  function wobble(age: number, part: number, amount: number, aspect: number, style: number) {
    if (!amount && !bent) return;
    bent = !!amount;
    // Weight shifts first at the foot. The crown lags and sways farther.
    const phase = age * 0.0116 + 0.19 * sin(age * 0.005) - part * 1.52;
    const side = amount * Math.min(1.24, aspect);
    const squash = amount * (0.087 * sin(phase - 0.48) + 0.026 * sin(2 * phase - 0.92));
    const swell = amount * (0.54 + 0.46 * sin(age * 0.0076 - part * 2));
    const twist = 0.44 * amount * sin(phase * 0.67);
    for (let row = 0; row <= 12; row++) {
      const h = 1 - row / 12;
      const bend = side * (0.009 + h * h * 0.094) * sin(phase - 1.18 * h);
      const width = 1 + squash * (0.52 + 2.8 * h * (1 - h));
      const y = (h - 0.19) / (1 + squash) - 0.31;
      for (let col = 0; col <= 10; col++) {
        const j = row * 11 + col,
          x = uv.getX(j) - 0.5;
        const dy = h - 0.5;
        if (style === 2) {
          // A convex bubble with a slower rim and a raised centre.
          const dome = swell * Math.max(0, 1 - 4 * (x * x + dy * dy));
          vertices.setXYZ(j, x * (1 + 0.23 * dome), dy * (1 + 0.23 * dome), 56 * dome);
        } else if (style === 3) {
          const ripple = phase * 0.82 - x * 5.1 - part * 3;
          vertices.setXYZ(j, x, dy + 0.076 * amount * sin(ripple), 32 * amount * cos(ripple));
        } else if (style === 4) {
          const fold = 0.5 + 0.5 * cos(phase);
          vertices.setXYZ(j, x * (1 - 0.2 * fold * amount), dy * (1 + 0.12 * fold * amount),
            27 * fold * amount * cos(6 * PI * x));
        } else if (style === 5) {
          vertices.setXYZ(j, x + 0.047 * side * sin(phase * 0.62) * (1 - h) ** 2, dy, 0);
        } else if (style === 6) {
          const angle = twist * (1 - 2 * (x * x + dy * dy));
          const ratio = Math.min(1.7, Math.max(0.6, aspect));
          vertices.setXYZ(j, x * cos(angle) - dy * ratio * sin(angle), dy * cos(angle) + x / ratio * sin(angle),
            68 * twist * sin(PI * h));
        } else {
          vertices.setXYZ(j, x * width + bend, y + x * x * squash * (0.6 - h), 0);
        }
      }
    }
    vertices.needsUpdate = true;
  }
  return { geometry, wobble };
}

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
  flat: T.PlaneGeometry,
  heldStyles: ReadonlyMap<number, number>,
) {
  const acts: Phrase[] = [];
  const links = letters.map((g, k) => {
    const { mark: m } = g;
    if (!m.key && !m.held && !m.repeat) return null;
    const last = acts.at(-1);
    let act = last;
    if (!act || act.row !== g.row || act.mark !== m) {
      act = {
        style: heldStyles.get(m.start) ?? 1,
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
        flat,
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
  let light = 0;
  function animate(ms: number, amount: number, alpha: number) {
    for (const m of bits) m.visible = false;
    let best: Phrase | undefined,
      total = 0;
    for (const a of acts) {
      const age = ms - a.start,
        span = a.end - a.start;
      const { held, repeat } = a.mark;
      a.progress = clamp(age / Math.max(120, span));
      const end = held ? span : repeat ? Math.min(435, span) : Math.min(608, Math.max(245, span));
      a.power =
        amount *
        ease(age / (held ? 320 : repeat ? 170 : 215)) *
        (1 - ease((age - end + 48) / (held ? 282 : repeat ? 214 : 304)));
      if (!a.power) continue;
      if (!best || a.power > best.power) best = a;
      total += a.power;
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
    light = clamp(total);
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
  function pose(k: number, g: Letter, v: Pose, ms: number, jelly: number) {
    const link = links[k];
    if (!link) return;
    const { act: a, shine } = link;
    const { held, key, repeat } = a.mark;
    const power = a.power,
      p = a.progress;
    const part = (g.x - a.x) / a.span;
    const age = ms - a.start;
    const strength = jelly * clamp(power);
    g.jelly?.wobble(age, part, strength, v.h / Math.max(1, v.w), a.style);
    const wave = sin(PI * (2 * p - part * 0.91));
    const lift = held ? 0.095 * wave : repeat ? 0.175 * sin(PI * p) : 0.067;
    const scale = power * (key ? 0.096 : held ? 0.064 : 0.074);
    v.x += (g.x - a.x) * scale;
    v.y += em * power * lift;
    v.z += power * (key ? 71 : held ? 44 : 58);
    v.rz += power * (held ? 0.054 * wave : repeat ? 0.084 * (repeat.beat % 2 ? -1 : 1) : 0.031);
    v.w *= 1 + scale;
    v.h *= 1 + scale + (held ? 0.073 * power * wave : 0);
    if (held && strength) {
      const phase = age * 0.0072 - part * 1.9;
      if (a.style === 2) {
        const swell = strength * (0.5 + 0.5 * sin(phase));
        v.z += 66 * swell;
        v.y += em * 0.082 * swell;
      } else if (a.style === 3) {
        v.y += em * 0.12 * strength * sin(phase - part * 4);
        v.rx += 0.28 * strength * cos(phase);
      } else if (a.style === 4) {
        v.x -= (g.x - a.x) * 0.17 * strength * (0.5 + 0.5 * cos(age * 0.0116));
        v.ry += 0.21 * strength * sin(phase);
      } else if (a.style === 5) {
        // Swing the entire word about a point above its centre.
        const angle = 0.24 * strength * sin(age * 0.0064);
        const x = g.x - a.x, y = g.y - a.y - em * 0.92;
        v.x += x * (cos(angle) - 1) - y * sin(angle);
        v.y += x * sin(angle) + y * (cos(angle) - 1);
        v.rz += angle;
      } else if (a.style === 6) {
        v.ry += 0.39 * strength * cos(phase);
        v.z += 57 * strength * sin(phase);
        v.rz += 0.11 * strength * sin(phase);
      }
    }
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
    get light() {
      return light;
    },
    focus(ms: number, returnTime: number) {
      return soloFocus(acts, ms, index, returnTime);
    },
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
