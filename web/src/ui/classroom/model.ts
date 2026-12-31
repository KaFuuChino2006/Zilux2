import * as T from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';

export const pi = Math.PI;
export const fract = (v: number) => v - Math.floor(v);
export const rand = (i: number) => fract(Math.sin(120.13 * i + 9) * 43758.54);
export function texture(w: number, h: number, paint: (ctx: CanvasRenderingContext2D) => void) {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  paint(canvas.getContext('2d')!);
  const map = new T.CanvasTexture(canvas);
  map.colorSpace = T.SRGBColorSpace;
  map.anisotropy = 4;
  return map;
}

function timber() {
  return texture(512, 256, c => {
    c.fillStyle = '#fbe6c8';
    c.fillRect(0, 0, 512, 256);
    for (let i = 0; i < 1300; i++) {
      const y = rand(i) * 260, x = rand(i + 121) * 740 - 260;
      c.strokeStyle = i % 3 ? '#98533318' : '#fff9e848';
      c.lineWidth = .35 + rand(i + 23) * 1.5;
      c.beginPath();
      c.moveTo(x, y);
      c.bezierCurveTo(x + 100, y + Math.sin(y / 21) * 7, x + 200, y - 5, x + 400, y);
      c.stroke();
    }
  });
}

export function spotTexture() {
  return texture(128, 128, c => {
    const grad = c.createRadialGradient(64, 64, 0, 64, 64, 64);
    grad.addColorStop(0, '#fff');
    grad.addColorStop(.31, '#ffffff90');
    grad.addColorStop(.67, '#ffffff2a');
    grad.addColorStop(1, '#ffffff00');
    c.fillStyle = grad;
    c.fillRect(0, 0, 128, 128);
  });
}

// Static props are built in metres, then grouped by geometry and surface.
// Instance matrices retain the different positions, sizes and rotations.
export function builder(room: T.Group) {
  const cube = new T.BoxGeometry(), plane = new T.PlaneGeometry();
  const pole = new T.CylinderGeometry(1, 1, 1, 10);
  const sphere = new T.SphereGeometry(1, 10, 7);
  const shapes = new Map<string, T.BufferGeometry>();
  const solid = new T.MeshPhongMaterial({ specular: 0x16181e, shininess: 25 });
  const wood = new T.MeshPhongMaterial({ map: timber(), specular: 0x433028, shininess: 40 });
  // Approximate the cool bounced window light and occlusion along room edges
  // in world space, so neither moves when the viewer crosses the aisle.
  for (const surface of [solid, wood]) {
    surface.onBeforeCompile = shader => {
      shader.fragmentShader = shader.fragmentShader.replace('#include <opaque_fragment>', `
        vec3 p = cameraPosition - vViewPosition * mat3(viewMatrix);
        vec3 n = normal * mat3(viewMatrix);
        float edgeX = (4.4 - abs(p.x)) + abs(n.x) * 2.;
        float edgeY = min(p.y, 3.6-p.y) + abs(n.y) * 2.;
        float edgeZ = p.z + abs(n.z) * 2.;
        float seam = max(0.,min(edgeX,min(edgeY,edgeZ)));
        float ao = .67 + .33 * smoothstep(0.,.52,seam);
        float bounce = smoothstep(-.8,4.6,-p.x);
        float underside = .73+.27*smoothstep(.04,.79,p.y);
        outgoingLight *= ao * underside * mix(vec3(.82,.83,.94),vec3(1.18,1.28,1.34),bounce);
        outgoingLight += .078 * bounce * vec3(.52,.88,1.);
        // The front wall recedes into shadow directly behind the board.
        if(p.z<.055 && abs(p.x)<3.04){
          float rim = length(max(vec2(0.),abs(p.xy-vec2(0.,1.91))-vec2(2.77,.89)));
          outgoingLight *= .59+.41*smoothstep(0.,.13,rim);
        }
        #include <opaque_fragment>
      `);
    };
  }
  const glow = new T.MeshBasicMaterial();
  const soft = spotTexture();
  const shade = new T.MeshBasicMaterial({ map: soft, transparent: true, opacity: .55, depthWrite: false });
  const groups = new Map<string, { geo: T.BufferGeometry; mat: T.Material; items: [T.Matrix4, number][] }>();
  const frame = new T.Object3D(), item = new T.Object3D();
  function at(x = 0, y = 0, z = 0, yaw = 0) {
    frame.position.set(x, y, z);
    frame.rotation.set(0, yaw, 0);
    frame.updateMatrix();
  }
  function place(geo: T.BufferGeometry, mat: T.Material, tint: number,
    x: number, y: number, z: number, w: number, h: number, d: number,
    rx = 0, ry = 0, rz = 0) {
    const key = geo.id + '/' + mat.uuid;
    if (!groups.has(key)) groups.set(key, { geo, mat, items: [] });
    item.position.set(x, y, z);
    item.rotation.set(rx, ry, rz, 'YXZ');
    item.scale.set(w, h, d);
    item.updateMatrix();
    groups.get(key)!.items.push([item.matrix.clone().premultiply(frame.matrix), tint]);
  }
  function box(color: number, x: number, y: number, z: number, w: number, h: number, d: number,
    mat: T.Material = solid, yaw = 0, pitch = 0, roll = 0) {
    place(cube, mat, color, x, y, z, w, h, d, pitch, yaw, roll);
  }
  function round(color: number, x: number, y: number, z: number, w: number, h: number, d: number,
    r: number, mat: T.Material = solid, yaw = 0, pitch = 0) {
    const key = [w,h,d,r].join(',');
    if (!shapes.has(key)) shapes.set(key, new RoundedBoxGeometry(w, h, d, 1, r));
    place(shapes.get(key)!, mat, color, x, y, z, 1, 1, 1, pitch, yaw);
  }
  function tube(color: number, x: number, y: number, z: number, r: number, h: number, rx = 0, rz = 0) {
    place(pole, solid, color, x, y, z, r, h, r, rx, 0, rz);
  }
  function oval(color: number, x: number, y: number, z: number, w: number, h: number, d: number, roll = 0, yaw = 0) {
    place(sphere, solid, color, x, y, z, w, h, d, 0, yaw, roll);
  }
  function contact(x: number, y: number, z: number, w: number, depth: number) {
    place(plane, shade, 0x191632, x, y + .002, z, w, depth, 1, -pi / 2);
  }
  function finish() {
    for (const { geo, mat, items } of groups.values()) {
      const mesh = new T.InstancedMesh(geo, mat, items.length);
      const rgb = new T.Color();
      items.forEach(([matrix, color], i) => {
        mesh.setMatrixAt(i, matrix);
        mesh.setColorAt(i, rgb.setHex(color));
      });
      mesh.receiveShadow = mesh.castShadow = mat !== glow && mat !== shade;
      room.add(mesh);
    }
    groups.clear();
  }
  return { at, box, round, tube, oval, contact, wood, glow, solid, soft, finish };
}
export type Model = ReturnType<typeof builder>;

export function furnishings(b: Model) {
  const { at, box, round, tube, oval, contact, wood } = b;
  const metal = 0x98abbd, rubber = 0x384660, oak = 0xeeb779;
  function book(x: number, y: number, z: number, cover: number, a: number) {
    box(cover, x, y + .011, z, .242, .021, .166, b.solid, a);
    box(0xfff5db, x + .003, y + .011, z, .242, .017, .163, b.solid, a);
    box(0xfffcdf, x, y + .022, z, .112, .001, .043, b.solid, a);
    contact(x, y, z, .41, .31);
  }
  function bottle(x: number, y: number, z: number) {
    tube(0xaadcee, x, y + .098, z, .037, .19);
    oval(0x9ed6f5, x, y + .19, z, .037, .034, .037);
    tube(0xf4f5ea, x, y + .094, z, .038, .096);
    tube(0x2891c4, x, y + .067, z, .039, .023);
    tube(0xc2e4fe, x, y + .172, z, .038, .006);
    tube(0x517aaa, x, y + .036, z, .038, .004);
    oval(0x488fcb, x, y + .116, z + .038, .009, .016, .002, -.32);
    tube(0x3a79bb, x, y + .227, z, .022, .025);
    contact(x, y, z, .18, .18);
  }
  function bag() {
    tube(0x566374, -.381, .659, .05, .009, .127, 0, pi/2);
    round(0x202e50, -.446, .411, .045, .166, .315, .317, .045);
    round(0x354974, -.522, .38, .04, .065, .19, .275, .025);
    box(0x9d7356, -.556, .421, .032, .003, .036, .06);
    box(0x69748e, -.558, .45, .032, .004, .006, .213);
    for (const s of [-1, 1]) tube(0x233356, -.43, .601, .05 + s * .08, .011, .13, s * -.24);
    tube(0x574648, -.43, .666, .05, .013, .14, pi / 2);
  }
  for (let row = 0; row < 6; row++) for (let col = 0; col < 6; col++) {
    const seed = row * 6 + col;
    at((col - 2.5) * 1.31 + .08 * (rand(seed) - .5), 0, 2.04 + row * 1.25 + .1 * rand(seed + 40),
      (rand(seed + 130) - .5) * .085);
    const top = [oak, 0xf4c287, 0xe4af78, 0xeabd8e][seed % 4];
    round(0x975539, 0, .708, 0, .785, .05, .514, .018);
    round(top, 0, .731, 0, .782, .024, .511, .011, wood);
    box(0xffe8bf, -.22, .706, .258, .093, .024, .003);
    for (let i = 0; i < 3; i++) box(0x705648, -.239 + .015 * i, .706, .26, .007, .013, .002);
    box(0x5a677c, 0, .567, -.009, .66, .02, .407);
    box(0x617286, 0, .624, -.206, .66, .122, .022);
    if (seed % 3) box(seed % 2 ? 0xad5242 : 0x285891, -.05, .6, .04, .34, .047, .257);
    const pull = .45 + rand(seed + 81) * .16;
    round(0xd89c62, 0, .433, pull, .419, .03, .39, .014, wood);
    round(0xd8a16e, 0, .76, pull + .19, .422, .185, .034, .016, wood, 0, .11);
    contact(0, .002, .2, 1.31, 1.68);
    for (const side of [-1, 1]) {
      const x = side * .326, cx = side * .175;
      box(metal, x, .625, 0, .03, .133, .399);
      tube(metal, x, .051, 0, .022, .443, pi / 2);
      tube(metal, cx, .405, pull, .016, .344, pi / 2);
      tube(metal, cx, .602, pull + .192, .016, .396, .11);
      oval(0x627689, cx, .762, pull + .21, .011, .011, .005);
      for (const s of [-1, 1]) {
        tube(metal, x, .325, s * .162, .02, .56);
        tube(rubber, x, .04, s * .203, .029, .083, pi / 2);
        tube(metal, cx, .216, pull + s * .162, .016, .413, -s * .075);
        tube(rubber, cx, .032, pull + s * .176, .02, .055);
        contact(x, .002, s * .2, .26, .23);
        contact(cx, .002, pull + s * .18, .17, .2);
      }
    }
    if ([3, 9, 16, 21, 25, 29].includes(seed)) {
      // Bent open notebook, individual leaves, ruled lines and a pencil.
      for (const s of [-1, 1]) {
        box(0x2b6491, .098*s, .747, 0, .201, .006, .258);
        box(0xfffae1, .098*s, .761, 0, .193, .02, .247, b.solid, 0, 0, .058*s);
        for (let i=0; i<10; i++) box(0x91bcca, .098*s, .772, -.081+i*.019, .162, .0008, .0011, b.solid, 0, 0, .058*s);
      }
      tube(0x305b84, .213, .755, .052, .006, .173, pi/2, .31);
      contact(0,.744,0,.54,.38);
    } else if (seed % 5 !== 1) {
      book(.07, .744, .03, [0x508ac4, 0xe08877, 0x4a907d, 0x434f87][seed % 4], rand(seed + 20) - .6);
      if (seed % 4 === 2) book(.06, .766, .022, 0x7194bb, -.17);
      if (seed % 2) tube(0x2f6197, -.136, .751, .04, .006, .174, pi / 2, .26);
    }
    if ([0, 7, 15, 19, 28, 31].includes(seed)) bottle(-.284, .745, -.14);
    if ([1, 5, 8, 14, 17, 21, 27].includes(seed)) bag();
  }
  at();
  // Raised platform, lectern and a stack of exercise books.
  box(0x935d4c, 0, .066, .65, 5.95, .13, 1.304, wood);
  box(0xd39b68, 0, .143, .65, 5.98, .029, 1.327, wood);
  box(0xb87750, -.37, .557, .82, 1.335, .818, .55, wood);
  box(0x925136, -.37, .208, .82, 1.402, .116, .585, wood);
  for (const x of [-.994, .254]) box(0xffc082, x, .57, 1.105, .054, .79, .038, wood);
  round(0xe3a05c, -.37, .997, .82, 1.531, .08, .71, .016, wood);
  for (let i = 0; i < 4; i++) book(-.76, 1.039 + i * .023, .83, i % 2 ? 0x547d99 : 0xa05543, .16 * i);
  contact(-.37, .159, .82, 2.3, 1.14);
  for (const s of [-1, 1]) {
    const x = 3.596 * s;
    box(0xa1b6be, x, .422, .266, 1.395, .84, .515);
    box(0xf6ce95, x, .866, .266, 1.42, .057, .56, wood);
    for (const dx of [-.34, .34]) {
      box(0xc9d3d5, x + dx, .44, .534, .662, .74, .032);
      box(0x435362, x + dx, .69, .561, .18, .022, .02);
    }
    for (let i = 0; i < 7; i++) {
      const h = .24 + rand(i) * .14;
      const xx = x + s * (.051 + i * .059);
      box([0x355e9d, 0xf1ece6, 0x448c93, 0xbe5355][i % 4], xx, .894 + h / 2, .257, .054, h, .253);
      box(0xfff8de, xx, .978, .386, .038, .051, .005);
    }
    pot(b, x - s * .33, .897, .297);
  }
}

export function pot(b: Model, x: number, y: number, z: number) {
  b.tube(0xd8855b, x, y + .088, z, .1, .176);
  b.tube(0xf1a97d, x, y + .17, z, .114, .045);
  b.tube(0x543b31, x, y + .195, z, .099, .012);
  for (let i = 0; i < 23; i++) {
    const a = i * 2.4, radius = rand(i) * .19;
    b.oval([0x82b140, 0x539959, 0x3b8659][i % 3], x + Math.cos(a) * radius, y + .26 + rand(i + 7) * .124,
      z - Math.sin(a) * radius, .135, .024, .048, .72 - radius * 4, a);
  }
  b.contact(x, y, z, .49, .47);
}
