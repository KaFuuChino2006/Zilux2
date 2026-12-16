import type { wordGuide } from './candyGuide';
import { firstFloat, isFloat } from './candyFloat';
import { isVoyage, LAGOON } from './candyVoyage';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import * as T from 'three';
import { clamp, ease } from './candyScore';
import { bounce } from './candyMotion';
import {
  DROP,
  RISE,
  GATE,
  REVEAL,
  MATCH,
  ORBIT,
  CRANE,
  SWING,
  HINGE,
  SLALOM,
  QUARTER,
  SKIM,
  bend,
  axial,
} from './candyRoute';
const { sin, cos, PI } = Math;

// Inflate a five-point contour on both sides for a continuous specular rim.
function sugarStar() {
  const geom = new T.SphereGeometry(1, 60, 24);
  const p = geom.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i),
      y = p.getY(i),
      z = p.getZ(i);
    const r = 0.8 + 0.207 * Math.cos(5 * Math.atan2(x, y)) * (1 - z * z);
    p.setXYZ(i, x * r, y * r, z * 0.42);
  }
  geom.computeVertexNormals();
  return geom;
}
function piping(wave: boolean) {
  const line = Array.from({ length: 65 }, (_, j) => {
    const u = j / 64,
      t = u * PI * (wave ? 3.4 : 2.23);
    return wave
      ? new T.Vector3(2 * u - 1, 0.224 * sin(t), 0.22 * cos(t))
      : new T.Vector3(0.78 * cos(t), 0.78 * sin(t), 0.9 * (u - 0.5));
  });
  const radius = wave ? 0.082 : 0.119;
  const cap = (v: T.Vector3) => new T.SphereGeometry(radius, 16, 12).translate(v.x, v.y, v.z);
  return mergeGeometries([
    new T.TubeGeometry(new T.CatmullRomCurve3(line), 92, radius, 16, false),
    cap(line[0]),
    cap(line[64]),
  ]);
}
export function confectionery() {
  const shapes = {
    bubble: new T.SphereGeometry(1, 48, 32),
    pearl: new T.SphereGeometry(1, 32, 20),
    hoop: new T.TorusGeometry(0.804, 0.196, 20, 68),
    coil: piping(false),
    curl: piping(true),
    star: sugarStar(),
    strand: new T.CapsuleGeometry(0.34, 1.32, 8, 16),
  };
  function make(parent: T.Group, shape: keyof typeof shapes, color: string, order: number) {
    const material = new T.ShaderMaterial({
      defines: shape === 'bubble' ? { SOAP: 1 } : {},
      uniforms: { sugar: { value: new T.Color(color) }, alpha: { value: 1 } },
      transparent: true,
      vertexShader: `varying vec3 norm,eye;
   void main(){
    vec4 p=modelViewMatrix*vec4(position,1.);
    norm=normalMatrix*normal;eye=-p.xyz;
    gl_Position=projectionMatrix*p;
   }`,
      fragmentShader: `varying vec3 norm,eye;
   uniform vec3 sugar;
   uniform float alpha;
   void main(){
    vec3 n=normalize(norm),v=normalize(eye);
    float rim=pow(1.-clamp(dot(n,v),0.,1.),2.1);
    float diffuse=dot(n,normalize(vec3(-.4,.8,.63)));
    vec3 base=mix(sugar*vec3(.50,.36,.62),sugar,smoothstep(-.76,.37,diffuse));
    base=mix(base,vec3(1.,.966,.953),.49*smoothstep(.12,1.,diffuse));
    vec3 r=reflect(-v,n);
    float stripe=smoothstep(.902,.984,dot(r,normalize(vec3(-.52,.63,.61))));
    float shine=smoothstep(.965,.99,dot(r,normalize(vec3(-.20,.79,.58))));
    float reflection=.48*smoothstep(.518,.74,-r.y);
    vec3 lit=mix(base,vec3(1.,.911,1.),min(1.,rim*.8+reflection));
    lit=mix(lit,vec3(1.),min(1.,stripe+shine));
    #ifdef SOAP
    // Thin-film colour shifts with the viewing angle. Two elongated
    // reflections distinguish the shell from the opaque sugar beads.
    float grazing=1.-clamp(dot(n,v),0.,1.);
    vec3 film=.68+.32*cos(vec3(0.,2.1,4.2)+grazing*8.+n.y*2.);
    float light=smoothstep(.91,.999,dot(normalize(vec3(n.x,n.y*.64,n.z)),normalize(vec3(-.55,.46,.69))));
    float arc=(1.-smoothstep(.025,.075,abs(grazing-.43)))*smoothstep(.32,.7,-n.y);
    float edge=smoothstep(.53,.94,grazing);
    vec3 shell=mix(mix(sugar,film,.59),vec3(1.),clamp(light*2.+edge+arc,0.,1.));
    gl_FragColor=vec4(shell,alpha*clamp(.09+.49*grazing+edge+light+.87*arc,0.,.92));
    #else
    gl_FragColor=vec4(lit,alpha);
    #endif
    #include <colorspace_fragment>
   }`,
    });
    const mesh = new T.Mesh(shapes[shape], material);
    mesh.renderOrder = order;
    parent.add(mesh);
    return mesh;
  }
  return {
    make,
    dispose() {
      Object.values(shapes).forEach((g) => g.dispose());
    },
  };
}

type Kit = ReturnType<typeof confectionery>;
// One small sugar star leads the eye. Its trail samples the same lyric
// clock, so it stays attached when the preview is paused or scrubbed.
export function guidingStar(
  kit: Kit,
  group: T.Group,
  guide: ReturnType<typeof wordGuide>,
  colors: string[],
  em: number,
) {
  const beads = Array.from({ length: 5 }, (_, k) =>
    kit.make(group, k ? 'pearl' : 'star', k % 2 ? '#fffaf1' : colors[6], 188 - k),
  );
  for (const bead of beads) bead.material.depthWrite = false;
  return {
    update(ms: number, opacity: number) {
      beads.forEach((bead, k) => {
        const tip = opacity > 0.001 ? guide.tip(ms - k * 29) : null;
        bead.visible = !!tip && tip.alpha > 0.005;
        if (!tip || !bead.visible) return;
        const scale = 1 - tip.z / 1292;
        bead.position.set(tip.x * scale, tip.y * scale, tip.z);
        bead.rotation.set(0.21 * Math.sin(ms * 0.006), 0.32 * tip.jump, ms * 0.0028 + tip.jump);
        const size = Math.max(10, Math.min(32, em * 0.142));
        bead.scale.setScalar(scale * size * (k ? 0.47 - 0.068 * k : 1 + 0.19 * tip.jump));
        bead.material.uniforms.alpha.value =
          opacity * tip.alpha * (k ? (0.9 - 0.14 * k) * (0.15 + 0.85 * tip.jump) : 1);
      });
    },
    dispose() {
      for (const bead of beads) bead.material.dispose();
    },
  };
}
export function sculpt(
  kit: Kit,
  group: T.Group,
  lane: T.Group,
  i: number,
  width: number,
  colors: string[],
  mode: number,
) {
  const { make } = kit;
  const dir = i % 2 ? 1 : -1,
    unit = Math.min(1, Math.sqrt(width / 1480));
  const edge = Array.from({ length: isVoyage(mode) ? 0 : mode >= 24 ? 10 : 14 }, (_, j) => {
    const front = j > 2 && j % 3 === 1;
    const shapes = ['coil', 'hoop', 'curl', 'star'] as const;
    const kind = j < 3 ? shapes[(i + j + mode) % 4] : j % 5 === 0 ? 'star' : j % 4 === 0 ? 'strand' : 'pearl';
    const mesh = make(group, kind, colors[[6, 7, 2, 3, 1][(i + j) % 5]], front ? 242 : 63 + j);
    const angle = j * 2.4 + i * 1.42 + mode * 0.24;
    const placement = [
      [
        [0.423, 291],
        [-0.426, -236],
        [0.255, -433],
      ],
      [
        [-0.37, -330],
        [0.39, -262],
        [-0.25, 404],
      ],
      [
        [0.43, 0],
        [-0.4, 120],
        [0.09, 436],
      ],
      [
        [-0.415, 300],
        [0.318, 367],
        [0.15, -422],
      ],
    ][mode % 4];
    const x = j < 3 ? placement[j][0] * width * dir : width * 0.462 * cos(angle);
    const y = j < 3 ? placement[j][1] * dir : 444 * sin(angle);
    const z = front ? 196 + j * 7 : j < 3 ? -132 + j * 49 : -180 + 22 * j;
    const r = (j < 3 ? [278, 198, 147][j] : 23 + 23 * (1 + cos(angle * 3.1))) * unit * (mode >= 24 ? 0.71 : 1);
    return { mesh, x, y, z, r, angle };
  });
  const bubbles = Array.from({ length: mode >= firstFloat && (!isVoyage(mode) || mode === LAGOON) ? 8 : 0 }, (_, j) =>
    make(group, 'bubble', colors[1 + (j % 4)], mode !== LAGOON && j % 3 === 0 ? 245 : 74 + j),
  );
  const tunnel = Array.from({ length: 17 }, (_, j) =>
    make(
      lane,
      j < 3 ? 'hoop' : j % 4 === 0 ? 'star' : 'pearl',
      j === 1 ? '#fffafa' : colors[[6, 7, 2, 3][j % 4]],
      105 + j,
    ),
  );
  const sparks = Array.from({ length: 4 }, () => [
    make(group, 'star', colors[7], 252),
    make(group, 'pearl', '#fff7de', 253),
    make(group, 'hoop', colors[6], 142),
  ]);
  function decorate(
    enter: number,
    detail: number,
    exit: number,
    sec: number,
    pulse: number,
    fx: number,
    fy: number,
    hit: number,
    opacity: number,
    lift: number,
  ) {
    bubbles.forEach((m, j) => {
      const t = sec * (0.46 + 0.06 * (j % 3)) + j * 2.39 + i;
      const q = j * PI * 0.25 + mode * 1.6;
      const a = ease((enter - 0.056 * j) / 0.48) * (1 - ease((exit - 0.028 * j) / 0.66));
      m.visible = a > 0.001;
      if (!m.visible) return;
      const z = (j % 3 === 0 ? 201 : -203) + lift * 85 * cos(t);
      const factor = 1 - z / 1292;
      const x = width * (0.431 * cos(q) + lift * 0.031 * sin(t));
      const y = 392 * sin(q) + lift * 68 * cos(t * 0.92);
      const kick = hit * Math.exp(-((x - fx) ** 2 + (y - fy) ** 2) / 279000);
      m.position.set(x * factor, (y + kick * 47) * factor, z);
      const r = unit * factor * a * ([122, 49, 79, 48, 146, 39, 81, 61][j] + kick * 12);
      m.scale.setScalar(r);
      m.material.uniforms.alpha.value = a * opacity;
    });
    edge.forEach(({ mesh: m, x, y, z, r, angle }, j) => {
      const t = j < 3 ? clamp((enter - 0.17 - 0.13 * j) / 0.56) : clamp((detail - 0.042 * (j - 3)) / 0.32);
      const leave = ease((exit - 0.04 * (j % 5)) / 0.68);
      m.visible = t > 0 && leave < 1;
      if (!m.visible) return;
      const a = bounce(t, 0.9),
        wave = sin(sec * 0.93 + angle);
      const kick = hit * Math.exp(-((x - fx) ** 2 + (y - fy) ** 2) / 460000);
      const zoom = 1 + kick * 0.25 + pulse * 0.044;
      m.position.set(
        x * (1 + 0.32 * (1 - a) + leave * 0.42) + 24 * wave,
        y * (1 + 0.24 * (1 - a)) + 23 * cos(angle + sec) + kick * 36,
        z + wave * 49 + kick * 126,
      );
      if (lift) {
        m.position.x += lift * width * 0.038 * cos(angle + sec * 0.67);
        m.position.y += lift * 83 * sin(angle + sec * 0.69);
        m.position.z += lift * 98 * sin(angle + sec * 0.55);
      }
      m.rotation.set(
        0.48 * wave + 0.55,
        0.66 * cos(sec * 0.72 + angle) + 0.31 + 2 * (1 - a),
        angle + sec * (j % 2 ? -0.23 : 0.34) + leave * 1.6 + kick * 0.53,
      );
      m.scale.setScalar(Math.max(0.01, r * a * (1 - leave) * zoom));
      m.material.uniforms.alpha.value = opacity;
    });
    sparks.forEach((w) => w.forEach((m) => (m.visible = false)));
  }
  function accent(
    slot: number,
    x: number,
    y: number,
    span: number,
    em: number,
    p: number,
    alpha: number,
    index: number,
  ) {
    const [star, dot, hoop] = sparks[slot];
    const sign = (i + index) % 2 ? 1 : -1;
    star.material.uniforms.sugar.value.set(colors[sign === 1 ? 6 : 7]);
    hoop.material.uniforms.sugar.value.set(colors[sign === 1 ? 7 : 6]);
    const arc = p * PI,
      travel = ease(p),
      amp = sin(arc);
    const rx = Math.max(em * 0.64, span * 0.55);
    for (const [k, m] of [star, dot].entries()) {
      const u = travel - 0.13 * k;
      const size = em * (k ? 0.079 : 0.189) * bounce(clamp(p * 2.8)) * (1 - ease((p - 0.55) / 0.45));
      m.visible = size > 0.1;
      const z = 100 + 52 * amp;
      const factor = 1 - z / 1292;
      m.position.set((x + rx * (2 * u - 1)) * factor, (y + sign * em * (0.65 + 0.24 * sin(u * PI))) * factor, z);
      m.rotation.set(sin(arc * 2) * 0.7, cos(arc) * 0.5, sign * (u * 2.7 - 0.4));
      m.scale.setScalar(size);
      m.material.uniforms.alpha.value = alpha;
    }
    hoop.visible = true;
    hoop.position.set(x, y, -41 - 56 * travel);
    hoop.rotation.set(sign * (0.94 - 0.54 * amp), 0.46 * cos(arc), sign * (0.24 - 0.43 * travel));
    hoop.scale.set(rx * (0.68 + 0.94 * travel), em * (0.58 + 0.73 * travel), em * 0.55);
    hoop.material.uniforms.alpha.value = alpha * 0.74 * (1 - ease(p));
  }
  function passage(route: number, t: number, length: number, depth: number, dir: number, yaw: number) {
    const straight = axial(route),
      wide = route === CRANE || route === ORBIT;
    tunnel.forEach((m, j) => {
      const ring = j < 3,
        u = ring ? 0.24 + j * 0.25 : (j - 3) / 14;
      const theta = j * 2.4 + t * 1.53;
      const wave = sin(PI * clamp((t - 0.025 - u * 0.083) / 0.846));
      const spread = straight ? 322 + 136 * (j % 3) : 150 + 150 * (j % 3);
      const curve = bend(route, dir, u, width);
      let x = length * (u - 0.5),
        y = ring ? 132 : spread * sin(theta),
        z = depth * (u - 0.5);
      let rx = ring ? 1.02 : theta,
        ry = 0.35 * sin(theta),
        rz = theta;
      let r = ring ? 139 : 20 + (j % 5) * 11;
      if (isFloat(route)) {
        const orbital = theta * 0.68 + dir * t * 0.64;
        y = (ring ? 238 : 192 + (j % 4) * 66) * cos(orbital);
        z += 131 * sin(orbital);
        if (ring) {
          r = [102, 179, 129][j];
          rx = 0.47 + 0.54 * sin(orbital);
          ry = 0.81 * cos(orbital);
          rz = 0.36 * orbital;
        }
      } else if (straight) {
        x = ring ? 0 : spread * cos(theta);
        y = ring ? 0 : spread * sin(theta);
        if (ring) {
          r = Math.min(width * 0.46, 630);
          rx = 0.19 * cos(theta);
        }
        if (route === REVEAL) {
          rz = -theta;
          r *= 1.38 - 0.72 * t;
          ry *= 1.8;
        }
        if (route === GATE) {
          x = (j % 2 ? 1 : -1) * (ring ? width * 0.36 * t : width * (0.09 + 0.31 * t));
          y = ring ? 0 : (u - 0.5) * 976;
          ry = 1.14;
          r *= 0.75;
        }
        if (route === MATCH) {
          r *= 0.52;
          x += width * 0.14 * sin(2 * PI * u);
          y += 132 * cos(2 * PI * u);
        }
      } else if (route === DROP || route === RISE) y = ring ? 88 * cos(u * PI) : y;
      else if (wide) {
        const angle = (ring ? j / 3 : u) * PI * 2 + dir * t * 2.55;
        x = cos(angle) * width * 0.43;
        y = sin(angle) * 370;
        z = sin(angle) * 318;
        if (ring) {
          r = 236;
          rx = route === CRANE ? 0.33 : 1.21;
        }
      } else if (route === SWING || route === SLALOM || route === QUARTER) {
        y = ring ? 0 : 83 * sin(u * PI * 4);
        rz = dir * PI * u;
        rx = ring ? 0.45 : rx;
      } else if (route === HINGE) {
        y = (j % 2 ? 1 : -1) * (ring ? 263 : 421);
        ry = 1.16;
        rx = 0.1;
      } else if (route === SKIM) {
        y = -173 + 68 * cos(u * PI * 4);
        z += j % 2 ? 145 : -145;
        rx = 1.31;
      }
      x += curve.x * cos(yaw) + curve.y * sin(yaw);
      y += curve.y * cos(yaw) - curve.x * sin(yaw);
      m.visible = wave > 0.01;
      m.scale.setScalar(r * (ring ? 0.65 + 0.44 * wave : wave));
      m.position.set(x, y, z + curve.z);
      m.rotation.set(rx, ry, rz);
      m.material.uniforms.alpha.value = wave * wave * (ring ? 0.69 : 0.95) * (1 - ease((t - 0.51) / 0.28));
    });
  }
  return {
    decorate,
    accent,
    passage,
    dispose() {
      for (const m of [...edge.map((e) => e.mesh), ...bubbles, ...tunnel, ...sparks.flat()]) m.material.dispose();
    },
  };
}
