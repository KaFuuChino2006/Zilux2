const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const vm = require('node:vm');
const cache = new Map();
function load(file) {
  if (cache.has(file)) return cache.get(file);
  const exports = {};
  cache.set(file, exports);
  const code = ts.transpileModule(fs.readFileSync(file + '.ts', 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const fn = vm.runInThisContext('(function(exports, require, module){' + code + '\n})', { filename: file + '.ts' });
  fn(exports, (spec) => (spec.startsWith('.') ? load(path.resolve(path.dirname(file), spec)) : require(spec)), { exports });
  return exports;
}
const moduleDir = path.join(__dirname, '../src/ui/sandglint');
const { createDirector } = load(path.join(moduleDir, 'director'));
const { defaults, choices, read } = load(path.join(moduleDir, 'settings'));
const { camera, glyphCamera, sheet, sheetLayout } = load(path.join(moduleDir, 'camera'));
const { planArrival, createFlights, singingFront } = load(path.join(moduleDir, 'arrival'));

test('闪粉在音节之前聚起，落定后停止粒子绘制，回拖时轨迹一致', () => {
  const ctx = { measureText: text => ({
    width: 100 * text.length, actualBoundingBoxLeft: 0, actualBoundingBoxRight: 86,
  }) };
  const timing = { start: 3, end: 5, ticks: [{ start: 3000, end: 4400 }, { start: 4400, end: 5000 }] };
  const run = (entry) => planArrival(ctx, '星河', 2, 506, 21, { ...defaults, entry }, timing);
  for (const entry of [8, 9, 10, 11]) {
    const parts = run(entry);
    assert.equal(parts.length, 2);
    assert.ok(parts[0].start < 3 && parts[0].enterEnd > 3);
    assert.equal(parts[1].route, parts[0].route);
    assert.equal(parts[1].onset, 4.4);
    assert.ok(singingFront(parts, 4.2, 2) < 0.5);
    assert.ok(singingFront(parts, 4.7, 2) > 0.5);
    function positions(t) {
      const { flights, add } = createFlights();
      add(0, parts, { rect: [0, 0, 1, 2], shift: 0 }, t, 1, 1, 0.5);
      return flights.grains.slice(0, flights.gathering * 12);
    }
    const before = positions(2.8);
    assert.equal(before.length, 12);
    assert.equal(positions(5.1).length, 0);
    assert.deepEqual(positions(2.8), before);
  }
  assert.equal(run(0)[0].start, 3);
  assert.equal(run(7)[0].route, 0);
});

test('流砂混合沿用旧混合的位置，保留单项入场和已有的字体选择', () => {
  const stored = (version, entry, font) => {
    globalThis.localStorage = { getItem: () => JSON.stringify({ version, entry, font }) };
    return read();
  };
  try {
    assert.equal(stored(5, 0, 0).entry, 8);
    assert.equal(stored(5, 0, 3).font, 3);
    assert.equal(stored(5, 4, 0).entry, 4);
    assert.equal(stored(6, 0, 0).entry, 0);
  } finally {
    delete globalThis.localStorage;
  }
});

const cues = [
  { index: 0, start: 1, end: 4, first: 1, last: 3.6 },
  { index: 1, start: 5, end: 8, first: 5, last: 7.5 },
  { index: 2, start: 8.2, end: 11, first: 8.4, last: 10.5 },
];
function mk(cue, clock) {
  const progress = Math.min(1, Math.max(0, (clock - cue.first) / Math.max(0.001, cue.last - cue.first)));
  return { ...cue, progress, x: -0.5 + progress, y: 0.1 * Math.sin(progress * 3) + cue.index * 0.05 };
}
function focusAt(clock) {
  let current, next;
  for (const cue of cues) {
    if (cue.start > clock) {
      next = cue;
      break;
    }
    current = cue;
  }
  return { current: current ? mk(current, clock) : null, next: next ? mk(next, clock) : null };
}
function assertCamera(view) {
  for (const vec of [view.eye, view.forward, view.right, view.up]) assert.ok(vec.every(Number.isFinite));
  const len = (v) => Math.hypot(...v);
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  assert.ok(Math.abs(len(view.right) - 1) < 1e-6);
  assert.ok(Math.abs(len(view.up) - 1) < 1e-6);
  assert.ok(Math.abs(len(view.forward) - 1) < 1e-6);
  assert.ok(Math.abs(dot(view.right, view.up)) < 1e-6);
  assert.ok(Math.abs(dot(view.right, view.forward)) < 1e-6);
  assert.ok(Math.abs(dot(view.up, view.forward)) < 1e-6);
}

test('sandglint 运镜方式：默认跟随运镜，原有视角仍可切换', () => {
  assert.equal(defaults.cameraMode, 1);
  assert.deepEqual([...choices.cameraMode[2]], ['原有视角', '跟随运镜']);
});

test('sandglint 默认配方采用当前设置，旧版本未改动的默认值自动迁移', () => {
  assert.equal(defaults.swirl, 0);
  assert.equal(defaults.yaw, -1);
  assert.equal(defaults.tilt, 88);
  assert.equal(defaults.camFollow, 150);
  assert.equal(defaults.aperture, 80);
  const store = { value: '' };
  globalThis.localStorage = { getItem: () => store.value, setItem: (_k, v) => { store.value = v; } };
  try {
    // v4 存下来的旧默认值：升级后应迁移到新默认值，显式改过的项保留。
    store.value = JSON.stringify({
      ...defaults, version: 4, swirl: 100, yaw: 0, tilt: 36, camFollow: 80, aperture: 100, size: 120,
    });
    const migrated = read();
    assert.equal(migrated.swirl, 0);
    assert.equal(migrated.yaw, -1);
    assert.equal(migrated.tilt, 88);
    assert.equal(migrated.camFollow, 150);
    assert.equal(migrated.aperture, 80);
    assert.equal(migrated.size, 120);
    // 用户自己的非默认数值不被迁移覆盖。
    store.value = JSON.stringify({
      ...defaults, version: 4, swirl: 40, yaw: 12, tilt: 50, camFollow: 60, aperture: 30,
    });
    const custom = read();
    assert.equal(custom.swirl, 40);
    assert.equal(custom.yaw, 12);
    assert.equal(custom.tilt, 50);
    assert.equal(custom.camFollow, 60);
    assert.equal(custom.aperture, 30);
  } finally {
    delete globalThis.localStorage;
  }
});

test('sandglint director moves the 3D camera smoothly through cues', () => {
  const director = createDirector();
  let now = 1000;
  let lastEye = null;
  let minX = Infinity, maxX = -Infinity, maxStep = 0;
  for (let clock = 0; clock <= 12; clock += 1 / 60) {
    const view = director.view(now, clock, defaults, focusAt(clock), false);
    assertCamera(view);
    if (clock > 0.5 && clock < 11.5) {
      minX = Math.min(minX, view.eye[0]);
      maxX = Math.max(maxX, view.eye[0]);
      if (lastEye) {
        const step = Math.hypot(view.eye[0] - lastEye[0], view.eye[1] - lastEye[1], view.eye[2] - lastEye[2]);
        maxStep = Math.max(maxStep, step);
        assert.ok(step < 0.05, `camera jumped ${step} at clock ${clock}`);
      }
      lastEye = view.eye;
    }
    now += 1000 / 60;
  }
  assert.ok(maxX - minX > 0.2, 'the auto camera should actually travel');
});

test('sandglint director is continuous across a cue change and seek-stable', () => {
  const a = createDirector(), b = createDirector();
  const before = a.view(1000, 4.999, defaults, focusAt(4.999), false);
  const after = b.view(1000, 5.001, defaults, focusAt(5.001), false);
  assert.ok(Math.hypot(before.eye[0] - after.eye[0], before.eye[1] - after.eye[1], before.eye[2] - after.eye[2]) < 0.01);

  const played = createDirector();
  let now = 1000;
  for (let clock = 0; clock <= 6; clock += 1 / 60) {
    played.view(now, clock, defaults, focusAt(clock), false);
    now += 1000 / 60;
  }
  const fresh = createDirector();
  const seekTarget = focusAt(2.3);
  assert.deepEqual(played.view(now, 2.3, defaults, seekTarget, true), fresh.view(1000, 2.3, defaults, seekTarget, true));
});

test('sandglint director settles after pausing and stops asking for frames', () => {
  const director = createDirector();
  let now = 1000;
  const clock = 2.4;
  const focus = focusAt(clock);
  let last = director.view(now, clock, defaults, focus, false);
  let frames = 0;
  while (frames < 600) {
    now += 1000 / 60;
    frames++;
    last = director.view(now, clock, defaults, focus, false);
    if (frames > 30 && !director.needsFrame()) break;
  }
  assert.ok(frames < 600, 'director never settled');
  assert.equal(director.needsFrame(), false);
  now += 1000 / 60;
  assert.deepEqual(director.view(now, clock, defaults, focus, false), last);
});

test('camera roll keeps an orthonormal basis and zero roll matches the original pose', () => {
  const base = { yaw: 12, tilt: 48, zoom: 130, panX: 30, panY: -20 };
  assert.deepEqual(
    camera({ ...base, roll: 0 }),
    camera(base),
  );
  const rolled = camera({ ...base, roll: 6 });
  assertCamera(rolled);
  assert.ok(Math.abs(rolled.up[0] - camera(base).up[0]) > 1e-3, 'roll should change the up vector');
});

test('3D lyrics: layout lies on the sheet and the live camera carries it in perspective', () => {
  const ref = glyphCamera(defaults);
  const probe = [[0, 0], [0.4, 0.25], [-0.8, -0.4], [1.2, 0.5], [0, -0.6]];
  for (const [x, y] of probe) {
    const [qx, qz] = sheet(ref, x, y);
    // At the reference pose the 3D sheet point projects back onto its layout slot.
    const [rx, ry] = sheetLayout(ref, qx, qz);
    assert.ok(Math.abs(rx - x) < 1e-9 && Math.abs(ry - y) < 1e-9);
    // A moved live camera sees that same world point at a different place on screen.
    const live = camera({ yaw: 8, tilt: 42, zoom: 112, panX: 45, panY: -20, roll: 3 });
    const [mx, my] = sheetLayout(live, qx, qz);
    assert.ok(Math.abs(mx - x) + Math.abs(my - y) > 1e-3, 'moved camera must move the text');
    const [bx, bz] = sheet(live, mx, my);
    assert.ok(Math.abs(bx - qx) < 1e-9 && Math.abs(bz - qz) < 1e-9);
  }
});

test('3D lyrics: in follow mode the camera centers the sung glyph world point', () => {
  const quiet = { ...defaults, camFollow: 100, camSwing: 0, camNod: 0, camRoll: 0, camKick: 0, camSwell: 0, camRelax: 0, camHandheld: 0 };
  const ref = glyphCamera(defaults);
  const director = createDirector();
  for (const clock of [2.2, 6.0, 9.4]) {
    const focus = focusAt(clock).current;
    const [qx, qz] = sheet(ref, focus.x, focus.y);
    const view = director.view(1000 + clock * 1000, clock, quiet, focusAt(clock), true);
    const [lx, ly] = sheetLayout(view, qx, qz);
    assert.ok(Math.hypot(lx, ly) < 2e-3, `sung glyph should sit at screen centre, got ${lx},${ly}`);
  }
});

test('3D lyrics: a manual gesture can hand the camera over and get it back smoothly', () => {
  const director = createDirector();
  let now = 1000;
  const clock = 2.4;
  const focus = focusAt(clock);
  for (let i = 0; i < 120; i++, now += 1000 / 60) director.view(now, clock, defaults, focus, i === 0);
  const held = director.pose();
  assert.ok(held && Number.isFinite(held.yaw), 'director exposes the pose actually on screen');
  // The user dragged the camera away and let go; the director picks up from there.
  // 默认俯视角度已是最高的 88°，拖动只能把俯角往小调，不能越过滑块上限。
  const manual = { ...held, yaw: held.yaw + 16, tilt: held.tilt - 5, zoom: held.zoom + 14, panX: held.panX + 30, panY: held.panY - 20, roll: held.roll + 3 };
  director.adopt(manual, now);
  let last = director.view(now, clock, defaults, focus, false);
  assertCamera(last);
  // First frame after adopting stays on the pose the user left it in.
  const expected = camera(manual);
  assert.ok(Math.hypot(...last.eye.map((v, i) => v - expected.eye[i])) < 0.05, 'no jump when handing control back');
  // Subsequent frames glide toward the automatic target without teleporting.
  let travelled = 0;
  for (let i = 0; i < 180; i++) {
    now += 1000 / 60;
    const next = director.view(now, clock + i / 60, defaults, focus, false);
    assertCamera(next);
    const step = Math.hypot(...next.eye.map((v, j) => v - last.eye[j]));
    assert.ok(step < 0.08, `resume must not snap, moved ${step} in one frame`);
    travelled += step;
    last = next;
  }
  assert.ok(travelled > 0.05, `after a manual override the camera should ease back toward the song, travelled ${travelled}`);
});
