import { dropScenery } from './candyDrop';
import * as T from 'three';
import { BACK, FALL, HALO, HELIX, PRISM, VALLEY, centre } from './candyDepth';
import { clamp, ease } from './candyScore';
import type { Path } from './candyRoute';
const { sin, cos, PI } = Math,
  tau = PI * 2;

function prism() {
  const points = Array.from({ length: 60 }, (_, i) => {
    const a = (i * tau) / 60,
      r = 1 + 0.175 * cos(a * 5);
    return new T.Vector3(r * sin(a), r * cos(a), 0.035 * sin(a * 10));
  });
  return new T.TubeGeometry(new T.CatmullRomCurve3(points, true), 120, 0.054, 10, true);
}

// One set of reusable instance buffers for the entire song. All distance
// cues, including the aerial haze, come from true camera-space depth.
export function candyTunnel(scene: T.Scene) {
  const root = new T.Group();
  root.renderOrder = 1;
  root.visible = false;
  scene.add(root);
  const uniforms = { alpha: { value: 0 }, mist: { value: new T.Color() }, reach: { value: 1 }, clock: { value: 0 } };
  const material = new T.ShaderMaterial({
    transparent: true,
    uniforms,
    depthWrite: true,
    vertexShader: `
  varying vec3 tint,eye,n;
  varying vec2 tex;
  void main(){
    vec4 p=modelViewMatrix*instanceMatrix*vec4(position,1.);
    mat3 basis=mat3(instanceMatrix);
    vec3 local=normal/vec3(dot(basis[0],basis[0]),dot(basis[1],basis[1]),dot(basis[2],basis[2]));
    n=normalMatrix*basis*local;
    eye=-p.xyz;
    tex=uv;
    tint=instanceColor;
    gl_Position=projectionMatrix*p;
  }`,
    fragmentShader: `
   varying vec3 tint,eye,n;
   varying vec2 tex;
   uniform vec3 mist;
   uniform float alpha,reach,clock;
   void main(){
     float opacity=alpha*smoothstep(54.,428.,eye.z);
     if(opacity<.002)discard;
     vec3 norm=normalize(n),v=normalize(eye);
     float light=dot(norm,normalize(vec3(-.38,.72,.69)));
     float rim=pow(1.-clamp(dot(norm,v),0.,1.),2.9);
     vec3 color=mix(tint*vec3(.42,.33,.57),tint,smoothstep(-.75,.37,light));
     color=mix(color,vec3(1.,.965,.98),.46*smoothstep(.0,1.,light));
     vec3 r=reflect(-v,norm);
     float glint=smoothstep(.88,.994,dot(r,normalize(vec3(-.43,.76,.52))));
     float edge=.45*smoothstep(.65,.85,-r.y);
     color=mix(color,vec3(1.),min(1.,glint+edge+rim*.75));
     #ifdef RIBBON
     float stripe=cos(6.283185*(tex.y*9.+tex.x-clock*.54));
     float aa=clamp(fwidth(stripe)*.8,.015,.39);
     color=mix(color,vec3(1.,.978,.979),.83*smoothstep(.49-aa,.49+aa,stripe));
     #endif
     float fog=smoothstep(250.,reach,eye.z);
     gl_FragColor=vec4(mix(color,mist,.79*fog),opacity);
     #include <colorspace_fragment>
   }`,
  });
  const temp = new T.Object3D(),
    paint = new T.Color();
  const meshes: T.InstancedMesh[] = [];
  const glaze = material.clone();
  glaze.uniforms = uniforms;
  glaze.defines = { RIBBON: 1 };
  function batch(geometry: T.BufferGeometry, limit: number, shader = material) {
    const mesh = new T.InstancedMesh(geometry, shader, limit);
    mesh.frustumCulled = false;
    mesh.instanceMatrix.setUsage(T.DynamicDrawUsage);
    mesh.setColorAt(0, paint);
    mesh.instanceColor!.setUsage(T.DynamicDrawUsage);
    mesh.renderOrder = meshes.length;
    meshes.push(mesh);
    root.add(mesh);
    return (color: string, x: number, y: number, z: number, w: number, h = w, d = w, rx = 0, ry = 0, rz = 0) => {
      temp.position.set(x, y, z);
      temp.scale.set(w, h, d);
      temp.rotation.set(rx, ry, rz);
      temp.updateMatrix();
      mesh.setMatrixAt(mesh.count, temp.matrix);
      mesh.setColorAt(mesh.count++, paint.set(color));
    };
  }
  const gate = batch(new T.TorusGeometry(1, 0.068, 12, 72), 28);
  const crown = batch(prism(), 14);
  const pearl = batch(new T.SphereGeometry(1, 14, 10), 196);
  const baton = batch(new T.CapsuleGeometry(0.5, 1, 4, 10), 110);
  const stripe = batch(new T.CapsuleGeometry(0.5, 1, 4, 10), 32, glaze);
  const sides = 14,
    segments = 112;
  const rails = Array.from({ length: 6 }, () => {
    const surface = new T.PlaneGeometry(1, 1, sides, segments);
    const position = surface.getAttribute('position') as T.BufferAttribute;
    const normal = surface.getAttribute('normal') as T.BufferAttribute;
    position.setUsage(T.DynamicDrawUsage);
    normal.setUsage(T.DynamicDrawUsage);
    return { position, normal, draw: batch(surface, 1, glaze) };
  });
  const tangent = new T.Vector3(),
    right = new T.Vector3(),
    up = new T.Vector3(),
    axis = new T.Vector3(0, 1, 0);
  const circle = Array.from({ length: sides + 1 }, (_, k) => [cos((tau * k) / sides), sin((tau * k) / sides)]);
  const streak = batch(new T.SphereGeometry(1, 8, 6), 104);
  function frame(
    key: Path[number],
    next: Path[number],
    t: number,
    spacing: number,
    colors: string[],
    to: string[],
    sec: number,
    pulse: number,
    width: number,
  ) {
    root.visible = (key.deep || key.drop) && t > 0.055 && t < 0.97;
    if (!root.visible) return;
    const { route: id, dir } = key;
    const dz = (next.z - key.z) * spacing;
    const fade = ease((t - 0.055) / 0.233) * (1 - ease((t - 0.685) / 0.282));
    const size = Math.min(1.1, Math.max(0.58, Math.sqrt(width / 1590)));
    root.position.set(key.x * width * spacing, key.y * spacing, key.z * spacing);
    uniforms.alpha.value = fade;
    uniforms.mist.value.set(to[0]);
    uniforms.reach.value = Math.max(4150, Math.abs(dz) * 0.91);
    uniforms.clock.value = sec;
    for (const mesh of meshes) mesh.count = 0;
    const white = '#fffdf6';
    const sugar = [colors[6], to[7], colors[3], to[6], colors[7], white];
    if (key.drop) {
      uniforms.alpha.value = ease((t - 0.105) / 0.205) * (1 - ease((t - 0.744) / 0.184));
      dropScenery(
        id,
        dir,
        (next.x - key.x) * width * spacing,
        (next.y - key.y) * spacing,
        dz,
        width,
        sugar,
        sec,
        pulse,
        gate,
        crown,
        pearl,
        baton,
        streak,
        stripe,
      );
      flush();
      return;
    }
    const radius = (id === VALLEY ? 985 : id === HELIX ? 811 : 743) * size;
    function at(u: number) {
      const c = centre(id, dir, clamp(u));
      return { x: c.x, y: c.y * spacing, z: dz * u };
    }
    // Portal rims and beaded fillets. The reverse shot retreats through a
    // series of expanding hoops instead of pushing toward the vanishing point.
    const n = id === PRISM ? 8 : id === BACK ? 9 : id === HALO ? 10 : 6;
    for (let j = 0; j < n; j++) {
      const u = (j + 0.25) / n,
        { x, y, z } = at(u);
      const a = dir * (j * 0.29 + sec * 0.18);
      const r = radius * (1 + 0.095 * cos(a * 4) + 0.045 * pulse);
      const color = sugar[j % 5];
      if (id === PRISM) {
        crown(color, x, y, z, r, r, r, 0, 0, a);
        gate(white, x, y, z - 46, r * 1.254, r * 1.254, r * 0.55, 0, 0, a);
      } else if (id === HALO || id === BACK) {
        const tilt = id === BACK ? 0.23 * sin(a * 2) : 0.08 * cos(a);
        gate(color, x, y, z, r * 1.12, r, r, tilt, 0.07 * sin(a), a);
        gate(white, x, y, z + 106, r * 1.21, r * 1.08, r * 0.45, tilt, 0.07 * sin(a), a);
      } else if (id === FALL) {
        gate(color, x, y, z, r * 1.37, r * 1.05, r, 0.23 * cos(a), 0, 0.1 * sin(a));
      } else if (id === HELIX) {
        gate(color, x, y, z, r * 1.16, r * 0.91, r, 0.29 * sin(a), 0.34 * cos(a), a * 2.65);
      }
      if (id !== VALLEY) {
        for (let k = 0; k < 12; k++) {
          const theta = a + (tau * k) / 12;
          const orbit = r * (id === PRISM ? 1.13 : 0.883);
          pearl(
            k % 3 ? white : sugar[(k + j) % 5],
            x + orbit * cos(theta),
            y + orbit * sin(theta),
            z + 49 * cos(theta * 3),
            size * (k % 3 ? 21 : 58),
          );
        }
      }
    }
    // Continuous piped rails share cross sections, so no seam opens when
    // a spiral passes close to the lens.
    const tracks = id === HELIX ? 6 : id === HALO ? 5 : id === FALL ? 4 : id === VALLEY ? 4 : 3;
    function point(j: number, u: number) {
      const p = at(u);
      const a =
        (tau * j) / tracks +
        dir * (id === HELIX ? u * 8.6 : id === PRISM ? u * 3.15 : id === BACK ? -u * 4.4 : 0.38 * sin(u * PI)) +
        0.06 * sec;
      const r = radius * (id === HELIX ? 0.91 : 1.21);
      if (id === VALLEY || id === FALL) {
        p.x += (j % 2 ? 1 : -1) * r * (j < 2 ? 0.57 : 1.1);
        p.y += r * (j < 2 ? -0.58 : id === FALL ? -0.69 : 0.67);
      } else {
        p.x += r * cos(a);
        p.y += r * sin(a);
      }
      return p;
    }
    for (let j = 0; j < tracks; j++) {
      const { position, normal, draw } = rails[j];
      const r = size * (id === HELIX ? 45 : j % 2 ? 14 : 25);
      let here = point(j, 0),
        prev = here;
      for (let k = 0; k <= segments; k++) {
        const next = k < segments ? point(j, (k + 1) / segments) : here;
        tangent.set(next.x - prev.x, next.y - prev.y, next.z - prev.z).normalize();
        right.crossVectors(tangent, axis).normalize();
        up.crossVectors(right, tangent);
        for (let l = 0; l <= sides; l++) {
          const [a, b] = circle[l],
            v = k * (sides + 1) + l;
          const nx = a * right.x + b * up.x,
            ny = a * right.y + b * up.y,
            nz = a * right.z + b * up.z;
          normal.setXYZ(v, nx, ny, nz);
          position.setXYZ(v, here.x + r * nx, here.y + r * ny, here.z + r * nz);
        }
        prev = here;
        here = next;
      }
      position.needsUpdate = true;
      normal.needsUpdate = true;
      draw(sugar[j % 5], 0, 0, 0, 1);
    }
    for (let j = 0; j < 38; j++) {
      const u = (j + 0.5) / 38,
        { x, y, z } = at(u);
      const left = j % 2 ? 1 : -1,
        a = j * 2.399 + dir * sec * 0.39;
      if (id === VALLEY || id === FALL) {
        const h = 416 + 315 * (1 + sin(j * 1.262));
        const w = size * (141 + 52 * cos(j * 2.1));
        const px = x + left * radius * (0.89 + 0.24 * sin(j * 3.57));
        const py = y - 963 + h * 0.47;
        baton(sugar[j % 5], px, py, z, w, h, w, 0.08, 0.06, -left * 0.19);
        pearl(j % 2 ? white : colors[2], px + left * h * 0.16, py + h * 0.96, z, w * 0.41);
        if (id === VALLEY) baton(sugar[(j + 1) % 5], px, y + 1064, z, w, h * 0.71, w, 0, 0, -left * 0.26);
      } else {
        const r = radius * (1.43 + 0.51 * sin(j * 2));
        baton(sugar[j % 5], x + cos(a) * r, y + sin(a) * r, z, 109, 244, 105, a, 0.23, a);
      }
    }
    // Longitudinal highlights stay fixed in world space. Their apparent speed
    // and length come from perspective rather than a scrolling screen overlay.
    for (let j = 0; j < 92; j++) {
      const u = (j * 0.61803399) % 1,
        { x, y, z } = at(u),
        a = j * 2.39;
      const r = radius * (0.67 + 0.37 * (1 + sin(j * 4.3)));
      const thickness = 3.1 + 2.3 * (1 + sin(j * 9.7));
      streak(
        j % 4 ? white : sugar[j % 5],
        x + r * cos(a),
        y + r * sin(a),
        z,
        thickness,
        thickness,
        88 + 137 * (1 + cos(j * 4.5)),
      );
    }
    flush();
  }
  function flush() {
    for (const mesh of meshes) {
      mesh.visible = mesh.count > 0;
      mesh.instanceMatrix.needsUpdate = true;
      mesh.instanceColor!.needsUpdate = true;
    }
  }
  return {
    frame,
    hide() {
      root.visible = false;
    },
    dispose() {
      scene.remove(root);
      for (const m of meshes) {
        m.geometry.dispose();
        m.dispose();
      }
      glaze.dispose();
      material.dispose();
    },
  };
}
