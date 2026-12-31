import * as T from 'three';
import type { LumiereSongInput } from '../lyricStage';
import { isLyricEffectTransparent } from '../lyricTransparency';
import { typeset } from './chalk';
import { lineIndex, type Line } from './score';
import type { Settings } from './settings';
import { decorations } from './scenery';
import { architecture, boardW, boardH, boardY } from './architecture';
import { builder, furnishings } from './model';
import { cameraRig } from './camera';
import { windObjects } from './wind';
import { cherryTrees } from './blossoms';
import { lens } from './lens';

function inkSurface() {
  const canvas = document.createElement('canvas');
  canvas.width = 2220;
  canvas.height = 610;
  const c = canvas.getContext('2d')!;
  const board = decorations();
  const map = new T.CanvasTexture(canvas);
  map.colorSpace = T.SRGBColorSpace;
  map.generateMipmaps = false;
  map.minFilter = T.LinearFilter;
  const plane = new T.Mesh(new T.PlaneGeometry(boardW, boardH),
    new T.MeshBasicMaterial({ map, transparent: true, depthWrite: false, fog: false }));
  plane.position.set(0, boardY, .17);
  let previous: Line | undefined, previousKey = '', previousFrame = '';
  let paint: ReturnType<typeof typeset> | undefined;
  let lastSong: LumiereSongInput | undefined;
  let title: Line;
  function write(song: LumiereSongInput, ms: number, opt: Settings, quiet: boolean, transparent: boolean, aspect: number) {
    if (song !== lastSong) {
      lastSong = song;
      title = { text: song.title, timeMs: -5000, durationMs: 1600, words: [], translation: song.artist };
      previous = undefined;
    }
    const index = lineIndex(song.lines, ms);
    const current = song.lines[index] ?? title;
    const next = song.lines[index + 1]?.timeMs ?? Infinity;
    const width = transparent ? 930 : Math.min(873, 908 * Math.max(.33, aspect));
    const key = [width, opt.ink, opt.size, opt.guide, opt.writing, next, opt.doodles, transparent].join('/');
    if (previous !== current || key !== previousKey || !paint) {
      paint = typeset(current, next, width, opt);
      previous = current;
      previousKey = key;
      previousFrame = '';
    }
    // The camera may still move during the instrumental section. Avoid a
    // multi-megabyte upload when the finished lettering is unchanged.
    const frame = ms > paint.end + 370 && next - ms > 320 ? 'held' : String(ms);
    if (frame === previousFrame) return;
    previousFrame = frame;
    c.setTransform(2, 0, 0, 2, -816, -402);
    c.clearRect(408, 201, 1110, 305);
    if (opt.doodles && !transparent) {
      if (paint.compact) {
        c.drawImage(board, 0, 0, 600, 350, 419, 210, 186, 108.5);
        c.drawImage(board, 1620, 0, 600, 260, 1322, 209, 186, 80.6);
        c.drawImage(board, 1620, 272, 600, 338, 1363, 409, 150, 84.5);
      } else {
        c.drawImage(board, 0, 0, 600, 348, 408, 201, 270, 156.6);
        c.drawImage(board, 0, 350, 600, 260, 422, 397, 243, 105.3);
        c.drawImage(board, 1620, 0, 600, 610, 1243, 210, 270, 274.5);
      }
    }
    c.translate(963, 354);
    paint.draw(c, ms, quiet);
    map.needsUpdate = true;
  }
  return { plane, write, canvas, invalidate() { previous = undefined; } };
}

function release(scene: T.Scene) {
  const materials = new Set<T.Material>(), geometry = new Set<T.BufferGeometry>();
  scene.traverse(obj => {
    if (obj instanceof T.InstancedMesh) obj.dispose();
    if (obj instanceof T.Mesh || obj instanceof T.Points || obj instanceof T.Sprite) {
      geometry.add(obj.geometry);
      for (const mat of Array.isArray(obj.material) ? obj.material : [obj.material]) materials.add(mat);
    }
  });
  for (const mesh of geometry) mesh.dispose();
  for (const mat of materials) {
    for (const value of Object.values(mat)) if (value instanceof T.Texture) value.dispose();
    mat.dispose();
  }
  scene.clear();
}

export function classroomScene(canvas: HTMLCanvasElement) {
  let dirty = true;
  const ink = inkSurface();
  const invalidate = () => { dirty = true; ink.invalidate(); };
  const request = () => { dirty = true; };
  const context = canvas.getContext('webgl2', { antialias: true, alpha: true, powerPreference: 'high-performance' });
  // A machine running WebView2 with WebGL disabled can still display the lyrics.
  if (!context) {
    const pen = canvas.getContext('2d')!;
    return {
      invalidate, needsFrame: () => dirty,
      resize(w: number, h: number) { canvas.width = w; canvas.height = h; request(); },
      draw(song: LumiereSongInput, ms: number, opt: Settings, quiet: boolean) {
        const transparent = isLyricEffectTransparent('classroom');
        const { width, height } = canvas;
        ink.write(song, ms, opt, quiet, transparent, width / height);
        pen.clearRect(0, 0, width, height);
        if (!transparent) { pen.fillStyle = '#153e43'; pen.fillRect(0, 0, width, height); }
        const w = Math.min(width, height * 3.25);
        pen.drawImage(ink.canvas, (width - w) / 2, height / 2 - w * .15, w, w * .3);
        dirty = false;
      },
      dispose() { canvas.width = 0; ink.plane.geometry.dispose(); ink.plane.material.map?.dispose(); ink.plane.material.dispose(); },
    };
  }
  const renderer = new T.WebGLRenderer({ canvas, context, antialias: true, alpha: true });
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = T.PCFSoftShadowMap;
  renderer.shadowMap.autoUpdate = false;
  const scene = new T.Scene(), room = new T.Group();
  scene.add(room, ink.plane);
  const fog = new T.FogExp2(0xb8d8ff, .029);
  scene.fog = fog;
  const rig = cameraRig(canvas, request);
  let optics: ReturnType<typeof lens> | undefined;
  const model = builder(room);
  const { fan, vista, slateMesh } = architecture(room, model, request);
  const cherry = cherryTrees(room);
  furnishings(model);
  model.finish();
  const wind = windObjects(room, model.soft);

  const ambient = new T.HemisphereLight(0xfff6ff, 0xb9b4db, 1.88);
  const fill = new T.DirectionalLight(0xafe6ff, 1.27);
  fill.position.set(-4, 2, 1.2);
  const sun = new T.DirectionalLight(0xffe7bd, 5.6);
  sun.castShadow = true;
  sun.target.position.set(0, .8, 3.6);
  sun.shadow.mapSize.set(2048, 2048);
  Object.assign(sun.shadow.camera, { left: -6.8, right: 6.8, top: 5.3, bottom: -5.3, near: .2, far: 29 });
  sun.shadow.camera.updateProjectionMatrix();
  sun.shadow.bias = -.00019;
  sun.shadow.normalBias = .013;
  room.add(ambient, fill, sun, sun.target);
  let lighting = -1;
  function illuminate(light: number) {
    ambient.color.setHex([0xd4e4ff, 0xffdecf, 0x94acff][light]);
    ambient.groundColor.setHex([0xaab9ec, 0xd59fba, 0x9581c5][light]);
    ambient.intensity = [1.61, 1.4, 1.23][light];
    fill.color.setHex([0xb4e3ff, 0xffbc97, 0x75cbff][light]);
    sun.color.setHex([0xffedc1, 0xffaf5d, 0x8cc7ff][light]);
    sun.intensity = [6.47, 6.9, 1.65][light];
    sun.position.set(-10, [5.04, 4.28, 5.66][light], [8.2, 10.1, 7.3][light]);
    vista.material.color.setHex([0xffffff, 0xffb483, 0x7292d3][light]);
    cherry.material.color.setHex([0xffebfa, 0xffb27d, 0x8965b4][light]).multiplyScalar(1.12);
    slateMesh.material.color.setHex([0xffffff, 0xffddd3, 0xbccdf6][light]);
    fog.color.setHex([0xc0dbff, 0xffc0aa, 0x556db9][light]);
    renderer.shadowMap.needsUpdate = true;
    lighting = light;
  }
  const restore = () => { lighting = -1; invalidate(); };
  canvas.addEventListener('webglcontextrestored', restore);
  return {
    invalidate, needsFrame: () => dirty,
    resize(w: number, h: number) {
      if (!w || !h) return;
      const scale = Math.min(devicePixelRatio || 1, 2048 / w, 1440 / h);
      renderer.setSize(Math.round(w * scale), Math.round(h * scale), false);
      request();
    },
    draw(song: LumiereSongInput, ms: number, opt: Settings, quiet: boolean) {
      const transparent = isLyricEffectTransparent('classroom');
      const sec = quiet ? 0 : ms / 1000;
      const aspect = canvas.width / canvas.height;
      room.visible = !transparent;
      if (!transparent) {
        if (lighting !== opt.light) illuminate(opt.light);
        wind(sec, opt.wind / 100, opt.light);
        fan.rotation.z = -sec * 4.63;
      } else lighting = -1;
      rig.pose(aspect, sec, opt, quiet, transparent);
      ink.write(song, ms, opt, quiet, transparent, aspect);
      if (transparent || !opt.quality) {
        optics?.dispose();
        optics = undefined;
        renderer.render(scene, rig.camera);
      } else {
        optics ??= lens(renderer);
        optics.render(scene, rig.camera, opt.light);
      }
      dirty = false;
    },
    dispose() {
      canvas.removeEventListener('webglcontextrestored', restore);
      rig.dispose();
      optics?.dispose();
      sun.shadow.dispose();
      release(scene);
      renderer.dispose();
      // Three leaves unpack flags on the shared WebGL context. A preview and
      // the live lyrics each own a renderer, so restore the flags before the
      // next renderer uploads its built-in sampler placeholders.
      const gl = renderer.getContext();
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      canvas.width = 0;
    },
  };
}
