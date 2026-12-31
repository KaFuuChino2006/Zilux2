import * as T from 'three';
import { pi, rand, texture } from './model';

// Twigs occupy different depths outside the open windows. The small sprays
// share an alpha-tested flower atlas, with brighter petals at the crown.
export function cherryTrees(room: T.Group) {
  const flowers = texture(256, 256, c => {
    for (let i = 0; i < 238; i++) {
      const a = rand(i + 211) * pi * 2, d = rand(i) ** .58;
      c.save();
      c.translate(128 + Math.cos(a) * d * 113, 128 + Math.sin(a) * d * 100);
      c.rotate(a);
      c.fillStyle = ['#ffc0da', '#fff0ed', '#ff8db3', '#ffe2ee', '#fb9bbb'][i % 5];
      const r = 2.7 + 4.5 * rand(i + 1110);
      for (let j = 0; j < 5; j++) {
        c.rotate(2 * pi / 5);
        c.beginPath();
        c.ellipse(r, 0, r, .59 * r, 0, 0, 2 * pi);
        c.fill();
      }
      c.restore();
    }
  });
  const twigs: T.Matrix4[] = [], sprays: T.Matrix4[] = [], colors: T.Color[] = [];
  const up = new T.Vector3(0, 1, 0);
  function branch(a: T.Vector3, b: T.Vector3, r: number) {
    const direction = b.clone().sub(a);
    const rot = new T.Quaternion().setFromUnitVectors(up, direction.clone().normalize());
    twigs.push(new T.Matrix4().compose(a.clone().lerp(b, .5), rot, new T.Vector3(r, direction.length(), r)));
  }
  const sprig = new T.Object3D();
  for (let k = 0; k < 4; k++) {
    const root = new T.Vector3(-6.35 - rand(k) * 1.46, -2, -1.1 + 3.32 * k);
    const fork = root.clone().add(new T.Vector3(.13, 2.19, .36));
    branch(root, fork, .21);
    for (let i = 0; i < 11; i++) {
      const n = k * 334 + i * 7;
      const head = fork.clone().add(new T.Vector3(rand(n) * 1.6 - .72, rand(n+1) * 1.54 + .06,
        3.69 * (rand(n+2) - .5)));
      const bend = fork.clone().lerp(head, .48);
      bend.y += .25 * rand(n+18);
      branch(fork, bend, .055);
      branch(bend, head, .049);
      for (let j = 0; j < 5; j++) {
        const m = n * 19 + j;
        const tip = head.clone().add(new T.Vector3(rand(m+5) - .39, rand(m+10)*.85, rand(m+15)*1.38 - .69));
        branch(head, tip, .022);
        sprig.position.copy(tip);
        sprig.rotation.set(rand(m+209) * .66 - .33, .67 + rand(m+200)*1.35, rand(m+9) - .5);
        sprig.scale.set(.76 + rand(m) * .61, .48 + rand(m+12) * .39, 1);
        sprig.updateMatrix();
        sprays.push(sprig.matrix.clone());
        colors.push(new T.Color().lerpColors(new T.Color(0xb3568d), new T.Color(0xfff9ec), Math.min(1, tip.y * .43)));
      }
    }
  }
  const stems = new T.InstancedMesh(new T.CylinderGeometry(.54, 1, 1, 7),
    new T.MeshBasicMaterial({ color: 0x674659 }), twigs.length);
  twigs.forEach((m, i) => stems.setMatrixAt(i, m));
  const crown = new T.InstancedMesh(new T.PlaneGeometry(),
    new T.MeshBasicMaterial({ map: flowers, side: T.DoubleSide, alphaTest: .36 }), sprays.length);
  sprays.forEach((matrix, i) => { crown.setMatrixAt(i, matrix); crown.setColorAt(i, colors[i]); });
  room.add(stems, crown);
  return crown;
}
