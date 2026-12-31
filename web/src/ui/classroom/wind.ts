import * as T from 'three';
import { fract, pi, rand, texture } from './model';

// The header stays attached to the rail. Each vertical strip swings on a
// shallow arc, with a phase lag towards the hem and a tighter pleat at the top.
function curtainMaterial() {
  return new T.ShaderMaterial({
    side: T.DoubleSide, transparent: true, depthWrite: false,
    uniforms: { time: { value: 0 }, wind: { value: 1 }, tint: { value: new T.Color() } },
    vertexShader: `
      uniform float time, wind;
      varying vec2 vUv;
      varying float fold;
      void main(){
        vUv = uv;
        float v = 1.0-uv.y;
        float seed = modelMatrix[3].z*1.93;
        float t = time*1.7 - v*1.8 + seed;
        float wave = uv.x*31.416 + sin(t + uv.x*3.)*v*1.8;
        float pleat = sin(wave) + .24*sin(wave*2.);
        float gust = (.37+.17*sin(t)+.08*sin(t*1.84+uv.x*3.))*wind;
        float lean = v*(.09 + gust*(.84+.46*uv.x));
        float billow = .22*wind*sin(v*3.14)*(.7+.3*sin(t+1.6));
        vec3 p = vec3(
          v*2.41*sin(lean)+pleat*(.047+.03*v)+billow,
          -v*2.41*cos(lean)+v*v*(.024*pleat+.14*sin(t+uv.x*4.)),
          (uv.x-.5)*(.76+v*.32)+v*v*wind*(.31+.21*sin(t*.79))+.017*pleat
        );
        fold = .86+.105*cos(wave)+.04*cos(wave*2.)+.045*sin(uv.x*11.+v*2.);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(p,1.);
      }`,
    fragmentShader: `
      uniform vec3 tint;
      varying vec2 vUv;
      varying float fold;
      void main(){
        float edge = min(vUv.x,1.-vUv.x);
        float hem = max(1.-smoothstep(.011,.015,min(edge,vUv.y)),step(.958,vUv.y));
        float line = 1.-smoothstep(.0005,.002,abs(vUv.y-.017));
        vec3 col = mix(vec3(.45,.65,.77),vec3(1.22,1.21,1.14),smoothstep(.65,1.03,fold));
        col *= 1.-.28*smoothstep(.77,1.,vUv.y);
        gl_FragColor = vec4(col*tint+hem*.1-line*.11,.94+hem*.06);
        #include <colorspace_fragment>
      }`,
  });
}

export function windObjects(room: T.Group, soft: T.Texture) {
  const cloth = curtainMaterial();
  const grid = new T.PlaneGeometry(1, 1, 64, 27);
  for (const z of [.68, 2.55, 4.91, 7.15, 9.03]) {
    const sheet = new T.Mesh(grid, cloth);
    sheet.position.set(-4.107, 3.184, z);
    sheet.frustumCulled = false;
    room.add(sheet);
  }
  const bell = new T.Group();
  bell.position.set(-3.97, 3.2, 3.53);
  const thread = new T.Mesh(new T.CylinderGeometry(.003, .003, .8, 6), new T.MeshBasicMaterial({ color: 0x465d77 }));
  thread.position.y = -.4;
  const glass = new T.Mesh(new T.SphereGeometry(.094, 24, 16, 0, pi*2, 0, 2.19),
    new T.MeshPhongMaterial({ color: 0x4abada, emissive: 0x194a63, transparent: true, opacity: .62,
      specular: 0xffffff, shininess: 25, side: T.DoubleSide, depthWrite: false }));
  glass.position.y = -.66;
  const rim = new T.Mesh(new T.TorusGeometry(.077, .004, 6, 32), new T.MeshBasicMaterial({ color: 0xcaffff }));
  rim.rotation.x = pi / 2;
  rim.position.y = -.714;
  const tag = new T.Mesh(new T.PlaneGeometry(.083, .326), new T.MeshBasicMaterial({ side: T.DoubleSide,
    map: texture(64, 256, c => {
      const g = c.createLinearGradient(0,0,0,256);
      g.addColorStop(0, '#fff7cd'); g.addColorStop(1, '#0da8d5');
      c.fillStyle = g; c.fillRect(0,0,64,256);
      c.fillStyle = '#305883'; c.font = '36px KaiTi';
      c.fillText('晴', 15, 74); c.fillText('空', 15, 118);
      c.fillStyle = '#fff5da'; c.fillRect(0, 231, 64, 4);
    }),
  }));
  tag.geometry.translate(0, -.163, 0);
  tag.position.y = -.799;
  tag.rotation.y = 1.08;
  bell.add(thread, glass, rim, tag);
  room.add(bell);
  const petalGeo = new T.PlaneGeometry(.047, .028, 5, 3);
  const points = petalGeo.attributes.position;
  for (let i = 0; i < points.count; i++) {
    const x = points.getX(i) / .024, y = points.getY(i);
    points.setXYZ(i, points.getX(i), y * (1 - .92 * x*x), x*x*.009 + y*y*12);
  }
  const petals = new T.InstancedMesh(petalGeo, new T.MeshBasicMaterial({ side: T.DoubleSide }), 100);
  petals.frustumCulled = false;
  for (let i = 0; i < petals.count; i++) petals.setColorAt(i, new T.Color([0xffb7cd, 0xffdae6, 0xff92ba][i % 3]));
  room.add(petals);
  const pollen = new T.BufferGeometry();
  const dust = new Float32Array(380 * 3);
  for (let i = 0; i < dust.length; i+=3) {
    dust[i] = rand(i) * 6.55 - 4.04;
    dust[i+1] = rand(i+1) * 2.72 + .14;
    dust[i+2] = rand(i+2) * 7.12 + .27;
  }
  pollen.setAttribute('position', new T.BufferAttribute(dust, 3));
  const air = new T.Points(pollen, new T.PointsMaterial({ map: soft, size: .023, color: 0xfff5c4, blending: T.AdditiveBlending,
    transparent: true, depthWrite: false, opacity: .72 }));
  room.add(air);
  const dummy = new T.Object3D();
  return (sec: number, wind: number, light: number) => {
    const t = sec * Math.sqrt(wind);
    cloth.uniforms.time.value = t;
    cloth.uniforms.wind.value = wind;
    cloth.uniforms.tint.value.setHex([0xeaffff, 0xffdfba, 0xa7b6ef][light]);
    bell.rotation.z = wind * (.165 + .128 * Math.sin(t * 3));
    tag.rotation.x = wind * (-.44 + .31 * Math.sin(t * 3 - .65));
    tag.rotation.y = .94 + .68 * Math.sin(t * 2);
    air.position.set(.18 * Math.sin(t * .51), .114 * Math.sin(t * .81), .124 * Math.sin(t * .59));
    petals.count = Math.floor(62 * wind);
    for (let i = 0; i < petals.count; i++) {
      const u = fract(t * (.058 + .056 * rand(i)) + rand(i + 500));
      const x = -4.37 + u * (4.6 + rand(i + 177) * 4.12);
      const y = 1.73 + rand(i + 342) * 1.18 - 2.33 * u + .23 * Math.sin(13 * u + i);
      dummy.position.set(x, y, .5 + rand(i + 193) * 6.53 + .54 * Math.sin(i + u * 7.1));
      dummy.rotation.set(i + u * 15, u * 29, i + u * 17);
      dummy.scale.setScalar(Math.min(1, u * 12, (1-u)*8) * (.58 + rand(i + 13)));
      dummy.updateMatrix();
      petals.setMatrixAt(i, dummy.matrix);
    }
    petals.instanceMatrix.needsUpdate = true;
  };
}
