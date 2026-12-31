import * as T from 'three';
import { pi, pot, rand, texture, type Model } from './model';
import coast from './coast.webp?inline';
import posters from './posters.webp?inline';

export const boardY = 1.91, boardW = 5.42, boardH = 1.65;

function clockFace() {
  return texture(512, 512, c => {
    c.fillStyle = '#fff6df';
    c.fillRect(0, 0, 512, 512);
    c.translate(256, 256);
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.font = 'bold 43px Arial';
    c.fillStyle = '#20304a';
    for (let i = 0; i < 60; i++) {
      c.rotate(pi / 30);
      c.fillRect(-2, -238, i % 5 ? 4 : 7, i % 5 ? 12 : 24);
      if (i % 5 === 4) {
        c.save();
        c.translate(0, -183);
        c.rotate(-(i + 1) * pi / 30);
        c.fillText(String((i + 1) / 5), 0, 0);
        c.restore();
      }
    }
    c.rotate(2.25);
    c.fillRect(-9, -126, 18, 142);
    c.rotate(-1.27);
    c.fillRect(-5, -199, 10, 217);
    c.rotate(3.2);
    c.fillStyle = '#d7403e';
    c.fillRect(-3, -207, 6, 257);
  });
}

function slate() {
  return texture(1536, 480, c => {
    const tone = c.createLinearGradient(40, 0, 920, 510);
    tone.addColorStop(0, '#346269');
    tone.addColorStop(.58, '#174449');
    tone.addColorStop(1, '#133942');
    c.fillStyle = tone;
    c.fillRect(0, 0, 1536, 480);
    for (let i = 0; i < 2300; i++) {
      const x = rand(i) * 1630 - 50, y = rand(i + 8721) * 570 - 42;
      c.beginPath();
      c.strokeStyle = i % 2 ? '#eaf7ea08' : '#0823310b';
      c.lineWidth = rand(i + 1854) ** 5 * 8 + .4;
      c.ellipse(x, y, 60 + rand(i + 11) * 210, 57, -.35, 3.45, 3.5 + rand(i + 172) * 1.65);
      c.stroke();
    }
    for (let i = 0; i < 10; i++) {
      c.strokeStyle = '#06181e1c';
      c.strokeRect(i, i, 1536 - 2*i, 480 - 2*i);
    }
  });
}

export function architecture(room: T.Group, b: Model, invalidate: () => void) {
  const { box, wood, glow, tube, at } = b;
  const wall = 0xfff4df, blue = 0x91b0be, rail = 0x8998ad, white = 0xf4f5ed;
  const loader = new T.TextureLoader();
  function load(src: string) {
    const map = loader.load(src, invalidate);
    map.colorSpace = T.SRGBColorSpace;
    map.anisotropy = 4;
    return map;
  }
  const vista = new T.Mesh(new T.PlaneGeometry(37, 14.8),
    new T.MeshBasicMaterial({ map: load(coast), fog: false }));
  vista.rotation.y = pi / 2;
  vista.position.set(-14, 3.33, -2.1);
  room.add(vista);
  // The windows are open apertures. Directional light enters between actual
  // mullions, leaving a projected grid on desks, floor and front wall.
  box(wall, 0, 1.8, -.09, 8.91, 3.6, .18);
  box(blue, 0, .504, .01, 8.9, 1.008, .04);
  box(0x796356, 0, 1.01, .035, 8.89, .048, .053, wood);
  box(0x6b5250, 0, .067, .041, 8.89, .134, .055, wood);
  box(wall, 4.47, 1.8, 4.8, .14, 3.6, 9.6);
  box(blue, 4.393, .5, 4.8, .03, 1, 9.6);
  box(wall, 0, 1.8, 9.65, 8.9, 3.6, .15);
  box(blue, -4.43, .407, 4.8, .2, .814, 9.62);
  box(wall, -4.43, 3.367, 4.8, .2, .47, 9.62);
  box(0xf0cda5, -4.36, .841, 4.8, .36, .069, 9.62, wood);
  for (const z of [.12, 9.45]) box(wall, -4.42, 1.96, z, .28, 2.36, .24);
  for (let i = 0; i < 13; i++) {
    const z = .23 + .76 * i;
    const width = i % 3 === 0 ? .093 : .046;
    box(rail, -4.399, 1.99, z, .111, 2.267, width);
    box(white, -4.336, 1.99, z, .02, 2.267, width * .65);
    if (i % 3 === 1) box(0x687986, -4.305, 1.62, z + .025, .042, .124, .034);
  }
  for (const y of [.92, 2.71, 3.095]) {
    box(rail, -4.411, y, 4.8, .161, .073, 9.33);
    box(white, -4.32, y + .013, 4.8, .028, .025, 9.33);
  }
  for (const y of [1.13, 1.35]) box(rail, -4.69, y, 4.8, .04, .038, 9.4);
  box(rail, -4.138, 3.2, 4.8, .057, .056, 9.53);
  for (const z of [1.57, 4.37, 7.17]) pot(b, -4.278, .88, z);

  box(0x56464a, 0, -.071, 4.8, 8.9, .094, 9.6);
  for (let i = 0; i < 39; i++) for (let j = 0; j < 6; j++) {
    const colors = [0xc88f67, 0xe5b58f, 0xd3a07f, 0xcb9c88, 0xdda782];
    box(colors[Math.floor(rand(i + j * 40) * colors.length)], (i - 19) * .228, -.016,
      .95 + 1.92 * j - (i % 3) * .64, .226, .032, 1.915, wood);
  }
  box(0xc3cad4, 0, 3.647, 4.8, 8.9, .1, 9.6);
  for (let i = 0; i < 11; i++) for (let j = 0; j < 12; j++)
    box(0xfffbf5, (i - 5) * .802, 3.592, .4 + .8 * j, .794, .013, .793);
  for (const x of [-4.28, 4.28]) box(0xe2e0d9, x, 3.46, 4.8, .26, .267, 9.6);
  box(0xe1e4e0, 0, 3.45, .124, 8.8, .27, .25);
  for (const z of [1.17, 3.36, 5.68, 8]) for (const x of [-2.98, -.83, 1.32, 3.47]) {
    for (const s of [-1, 1]) tube(0x5c6877, x + s * .46, 3.456, z, .01, .266);
    box(0x92a3b5, x, 3.296, z, 1.26, .084, .23);
    box(0xeaf1f6, x, 3.248, z, 1.324, .024, .255);
    for (const s of [-1, 1]) box(0xf1fbff, x, 3.212, z + s * .069, 1.203, .054, .053, glow);
  }
  // Sliding doors and their frosted glass panels on the corridor side.
  for (const z of [1.58, 7.97]) {
    box(0x996e51, 4.355, 1.203, z, .09, 2.408, 2.28, wood);
    for (const s of [-1, 1]) {
      box(0xe3bb8b, 4.293, 1.177, z + s * .545, .06, 2.302, 1.067, wood);
      box(0x95c7db, 4.25, 1.68, z + s * .545, .028, .901, .89);
      box(0x475469, 4.242, 1.053, z + s * .168, .044, .174, .048);
    }
  }
  // Front wall, inset chalkboard, separate rails, eraser, chalk and pinboards.
  box(0x694334, 0, boardY, .079, boardW + .157, boardH + .154, .128, wood);
  box(0xd79653, 0, boardY, .145, boardW + .098, boardH + .094, .032, wood);
  box(0x9b603d, 0, 1.028, .192, boardW + .232, .057, .254, wood);
  box(0xe3ac79, 0, 1.042, .312, boardW + .235, .056, .018, wood);
  const slateMesh = new T.Mesh(new T.PlaneGeometry(boardW, boardH),
    new T.MeshBasicMaterial({ map: slate() }));
  slateMesh.position.set(0, boardY, .165);
  room.add(slateMesh);
  for (const x of [-2.31, 1.78]) {
    box(0x35425a, x, 1.074, .224, .208, .048, .098);
    box(0xff9962, x, 1.105, .224, .197, .029, .099);
  }
  for (let i = 0; i < 7; i++) box([0xfefbdf, 0xffafb6, 0x90efff, 0xffda42][i%4],
    -.02 + i * .14, 1.073, .233, .092, .023, .022, b.solid, rand(i) - .5);

  for (const side of [-1, 1]) {
    const x = side * 3.59;
    box(0xa17051, x, boardY, .086, 1.365, 1.752, .106, wood);
    const map = load(posters);
    map.repeat.set(.497, 1);
    map.offset.x = side > 0 ? 0 : .501;
    const pin = new T.Mesh(new T.PlaneGeometry(1.284, 1.663),
      new T.MeshPhongMaterial({ map, emissive: 0x282329, emissiveMap: map }));
    pin.position.set(x, boardY, .143);
    pin.receiveShadow = true;
    room.add(pin);
  }

  const clockCase = new T.Mesh(new T.CylinderGeometry(.237, .237, .09, 64), new T.MeshPhongMaterial({ color: 0x41485b }));
  clockCase.rotation.x = pi / 2;
  clockCase.position.set(-.03, 3.056, .088);
  room.add(clockCase);
  const clock = new T.Mesh(new T.CircleGeometry(.216, 64), new T.MeshBasicMaterial({ map: clockFace() }));
  clock.position.set(-.03, 3.056, .137);
  room.add(clock);
  for (let i = 0; i < 7; i++) box(0x64798a, -3.62, 2.98 + i * .028, .091, .412, .018, .06);
  const fan = new T.Group();
  fan.position.set(3.48, 3.03, .278);
  const blade = new T.MeshPhongMaterial({ color: 0x4e879a, side: T.DoubleSide });
  for (let i = 0; i < 4; i++) {
    const prop = new T.Mesh(new T.CircleGeometry(1, 16), blade);
    const a = i * pi / 2;
    prop.scale.set(.119, .062, 1);
    prop.rotation.z = a + .36;
    prop.position.set(.112 * Math.cos(a), .112 * Math.sin(a), 0);
    fan.add(prop);
  }
  room.add(fan);
  tube(0x556472, 3.48, 3.03, .165, .103, .196, pi / 2);
  for (let i = 0; i < 3; i++) {
    const ring = new T.Mesh(new T.TorusGeometry(.138 + .059 * i, i === 2 ? .011 : .003, 6, 48), b.solid);
    ring.position.set(3.48, 3.03, .331);
    room.add(ring);
  }
  for (let i = 0; i < 12; i++) tube(0x8798ac, 3.48, 3.03, .334, .003, .51, 0, i * pi / 12);
  tube(0xbab8ae, 3.48, 3.03, .339, .055, .031, pi / 2);
  at();
  return { fan, vista, slateMesh };
}
