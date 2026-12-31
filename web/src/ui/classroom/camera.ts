import * as T from 'three';
import type { Settings } from './settings';
import { boardY } from './architecture';

export function cameraRig(canvas: HTMLCanvasElement, invalidate: () => void) {
  const camera = new T.PerspectiveCamera(44, 1, .055, 48);
  let down: { x: number; y: number; id: number } | undefined;
  let slide = 0, rise = 0, dolly = 0;
  const events = new AbortController();
  const opts = { signal: events.signal };
  canvas.addEventListener('pointerdown', e => {
    if (e.button !== 0) return;
    down = { x: e.clientX, y: e.clientY, id: e.pointerId };
    canvas.setPointerCapture(e.pointerId);
  }, opts);
  canvas.addEventListener('pointermove', e => {
    if (!down || down.id !== e.pointerId) return;
    slide = T.MathUtils.clamp(slide - (e.clientX - down.x) * 8 / Math.max(1, canvas.clientWidth), -5, 5);
    rise = T.MathUtils.clamp(rise + (e.clientY - down.y) * 2.2 / Math.max(1, canvas.clientHeight), -1, 1);
    down.x = e.clientX; down.y = e.clientY;
    invalidate();
  }, opts);
  canvas.addEventListener('lostpointercapture', () => { down = undefined; }, opts);
  canvas.addEventListener('wheel', e => {
    e.preventDefault();
    e.stopPropagation();
    dolly = T.MathUtils.clamp(dolly - e.deltaY * .003, -2.6, 3.9);
    invalidate();
  }, { ...opts, passive: false });
  canvas.addEventListener('dblclick', () => { slide = rise = dolly = 0; invalidate(); }, opts);
  function pose(aspect: number, sec: number, opt: Settings, quiet: boolean, transparent: boolean) {
    const t = quiet || !opt.motion ? 0 : sec;
    const sweep = .5 - .5 * Math.cos(t * .225);
    const z = T.MathUtils.clamp(7.61 - opt.zoom * .071 - sweep * 3.43 - dolly, 2.7, 8.7);
    const side = opt.angle === 0 ? 2.44 - sweep * 3.64 + .49 * Math.sin(t * .41)
      : opt.angle === 1 ? 0 : -2.31 + sweep * 1.88;
    const x = T.MathUtils.clamp(slide + side, -2.67, 3.55);
    const y = T.MathUtils.clamp(1.21 + rise + sweep * .53 + .086 * Math.sin(t * .55), 1.08, 2.56);
    const d = Math.hypot(x, z - .17);
    const wide = T.MathUtils.smoothstep(aspect, .95, 1.74) * T.MathUtils.smoothstep(d, 4.1, 7.55);
    const half = Math.max(.39 + .078 * wide, 3.08 / (Math.max(aspect, 1.03) * d), 1.27 / d);
    camera.aspect = aspect;
    camera.fov = 2 * Math.atan(half) * 180 / Math.PI;
    camera.position.set(x, y, z);
    // Bound the frustum with the board's projected left and right edges.
    const center = Math.atan2(x, z - .17);
    const edge = Math.min(2.79, aspect * 2.79);
    const left = Math.atan2(x + edge, z - .17), right = Math.atan2(x - edge, z - .17);
    const margin = Math.atan(half * aspect * .93);
    const yaw = left - right > 2 * margin ? (left + right) * .5 : T.MathUtils.clamp(
      center + Math.atan((opt.angle === 0 ? wide * .298 : 0) * half * aspect),
      left - margin, right + margin);
    camera.rotation.set(
      Math.atan2(boardY - y, d) - Math.atan(.185 * half),
      yaw,
      .014 * Math.sin(t * .34) + .018 * wide, 'YXZ');
    if (transparent) {
      camera.position.set(0, boardY, .17 + 3.48 / (aspect * half));
      camera.rotation.set(0, 0, 0);
    }
    camera.updateProjectionMatrix();
  }
  return { camera, pose, dispose() { events.abort(); } };
}
