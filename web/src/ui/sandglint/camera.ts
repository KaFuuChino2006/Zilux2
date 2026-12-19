import { defaults, type Settings } from './settings';

const keys = ['yaw', 'tilt', 'zoom', 'panX', 'panY'] as const;
export type Pose = Pick<Settings, (typeof keys)[number]> & { roll?: number };
// Manual pointer controls carry roll too, so a gesture can take over the
// director's slightly rolled camera without a visible snap.
const channels = ['yaw', 'tilt', 'zoom', 'panX', 'panY', 'roll'] as const;
const pose = (s: Pose): Required<Pose> => ({
  yaw: s.yaw,
  tilt: s.tilt,
  zoom: s.zoom,
  panX: s.panX,
  panY: s.panY,
  roll: s.roll ?? 0,
});
const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));
const wrap = (deg: number) => ((((deg + 180) % 360) + 360) % 360) - 180;
const radians = Math.PI / 180;
export function camera(p: Pose) {
  const yaw = p.yaw * radians - 0.5787,
    tilt = p.tilt * radians;
  const sy = Math.sin(yaw),
    cy = Math.cos(yaw),
    st = Math.sin(tilt),
    ct = Math.cos(tilt);
  const distance = (2.129 * 100) / p.zoom;
  const center = [
    0.24 + p.panX * 0.0083682 - p.panY * 0.0054686,
    0.04,
    -0.55 + p.panX * 0.0054745 + p.panY * 0.0083723,
  ];
  const forward = [ct * sy, -st, ct * cy],
    right = [cy, 0, -sy],
    up = [st * sy, ct, st * cy];
  // Roll about the viewing axis, used by the automatic director.
  const roll = (p.roll ?? 0) * radians;
  if (roll) {
    const sr = Math.sin(roll),
      cr = Math.cos(roll);
    for (let i = 0; i < 3; i++) {
      const r = right[i],
        u = up[i];
      right[i] = r * cr + u * sr;
      up[i] = u * cr - r * sr;
    }
  }
  const eye = center.map((v, i) => v - distance * forward[i]);
  return { eye, forward, right, up, distance };
}
export type Camera = ReturnType<typeof camera>;

// Intersect the camera ray with the pigment surface, matching sheetPoint in common.glsl.
export function sheet(view: Camera, x: number, y: number) {
  const d = view.forward.map((v, i) => v * 2.41421342 + view.right[i] * x + view.up[i] * y);
  const t = (0.04 - view.eye[1]) / d[1];
  return [view.eye[0] + t * d[0], view.eye[2] + t * d[2]];
}

// Reference camera for the 3D lyric layer: layout coordinates are laid on the
// pigment sheet as seen from this rest pose, then viewed through the live camera.
export function glyphCamera(s: { yaw: number; tilt: number; zoom: number }) {
  return camera({ yaw: s.yaw, tilt: s.tilt, zoom: s.zoom, panX: 0, panY: 0, roll: 0 });
}
// Inverse of sheet(): a world sheet point back to layout/screen coordinates for a
// camera, matching layoutPoint in common.glsl.
export function sheetLayout(view: Camera, qx: number, qz: number) {
  const v = [qx - view.eye[0], 0.04 - view.eye[1], qz - view.eye[2]];
  const dot = (a: number[]) => v[0] * a[0] + v[1] * a[1] + v[2] * a[2];
  const gain = 2.41421342 / Math.max(0.0001, dot(view.forward));
  return [dot(view.right) * gain, dot(view.up) * gain];
}
export function createControls(
  canvas: HTMLCanvasElement,
  s: Settings,
  onEdit?: () => void,
  onManual?: () => void,
  onAutoReset?: () => void,
) {
  const goal = pose(s),
    current = pose(s);
  let moving = false,
    last = 0,
    pan = false;
  const pointers = new Map<number, { x: number; y: number }>();
  const controller = new AbortController();
  const options = { signal: controller.signal };
  function wake() {
    if (!moving) last = performance.now() - 16;
    moving = true;
  }
  function publish() {
    wake();
    // Follow-mode gestures are a temporary camera override: never write them
    // into the rest settings that lay out the 3D lyrics on the sheet.
    if (!onEdit || s.cameraMode === 1) return;
    for (const k of keys) s[k] = Math.round(goal[k]);
    onEdit();
  }
  function point(x: number, y: number) {
    const r = canvas.getBoundingClientRect();
    // Pointer capture can move above the horizon while dragging outside the canvas.
    const h = Math.max(1, r.height);
    return sheet(camera(goal), (2 * (x - r.left) - r.width) / h, clamp(1 - (2 * (y - r.top)) / h, -1, 1));
  }
  function shift(from: number[], to: number[]) {
    const x = from[0] - to[0],
      z = from[1] - to[1];
    goal.panX = clamp(goal.panX + 100 * (0.83682 * x + 0.54745 * z), -300, 300);
    goal.panY = clamp(goal.panY + 100 * (-0.54686 * x + 0.83723 * z), -300, 300);
  }
  function zoom(x: number, y: number, scale: number) {
    const before = point(x, y);
    goal.zoom = clamp(goal.zoom * scale, 50, 260);
    shift(before, point(x, y));
  }
  function cancel() {
    for (const id of pointers.keys()) if (canvas.hasPointerCapture(id)) canvas.releasePointerCapture(id);
    pointers.clear();
    moving = false;
  }
  canvas.addEventListener(
    'pointerdown',
    (e) => {
      if (!s.free || e.button > 2 || pointers.size >= 2) return;
      e.preventDefault();
      canvas.setPointerCapture(e.pointerId);
      if (!pointers.size) pan = e.button !== 0;
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      onManual?.();
    },
    options,
  );
  canvas.addEventListener(
    'pointermove',
    (e) => {
      const old = pointers.get(e.pointerId);
      if (!old || !s.free) return;
      const x = e.clientX,
        y = e.clientY,
        k = s.sensitivity * 0.01;
      const dx = (x - old.x) * k,
        dy = (y - old.y) * k;
      if (pointers.size === 2) {
        const other = [...pointers.values()].find((p) => p !== old)!;
        const dist = (a: number, b: number) => Math.max(1, Math.hypot(a - other.x, b - other.y));
        const mx = (x + other.x) / 2,
          my = (y + other.y) / 2;
        shift(point(mx - dx * 0.5, my - dy * 0.5), point(mx, my));
        zoom(mx, my, (dist(x, y) / dist(old.x, old.y)) ** k);
      } else if (pan) shift(point(x - dx, y - dy), point(x, y));
      else {
        // Direct manipulation: dragging horizontally carries the scene with the
        // pointer instead of orbiting the camera the opposite way. Both the 2D
        // rest view and follow mode share this control path.
        goal.yaw = wrap(goal.yaw + dx * 0.29);
        goal.tilt = clamp(goal.tilt + dy * 0.18, 27, 88);
      }
      old.x = x;
      old.y = y;
      publish();
    },
    options,
  );
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture'] as const)
    canvas.addEventListener(type, (e) => pointers.delete(e.pointerId), options);
  canvas.addEventListener(
    'contextmenu',
    (e) => {
      if (s.free) e.preventDefault();
    },
    options,
  );
  canvas.addEventListener(
    'wheel',
    (e) => {
      if (!s.free || e.ctrlKey) return;
      e.preventDefault();
      onManual?.();
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? canvas.clientHeight : 1;
      zoom(e.clientX, e.clientY, Math.exp(-e.deltaY * unit * 0.00135 * s.sensitivity * 0.01));
      publish();
    },
    { ...options, passive: false },
  );
  canvas.addEventListener(
    'dblclick',
    (e) => {
      if (!s.free) return;
      e.preventDefault();
      e.stopPropagation();
      if (s.cameraMode === 1) {
        onAutoReset?.();
        return;
      }
      Object.assign(goal, pose(onEdit ? defaults : s));
      publish();
    },
    options,
  );
  return {
    needsFrame: () => moving,
    sync() {
      if (!s.free) cancel();
      // Follow mode derives its own camera; gestures there are seeded by
      // takeover() from the director and are not read from the rest settings.
      if (s.cameraMode === 1) return;
      if (keys.some((k) => Math.round(goal[k]) !== s[k])) {
        Object.assign(goal, pose(s));
        wake();
      }
    },
    /** Seed the manual camera from the director's live pose before a gesture. */
    takeover(p: Pose) {
      Object.assign(goal, pose(p));
      Object.assign(current, pose(p));
      moving = false;
    },
    /** Pose currently on screen, for handing control back to the director. */
    snapshot(): Pose {
      return { ...current };
    },
    interacting: () => pointers.size > 0,
    view(now: number) {
      if (moving) {
        const k = 1 - Math.exp(-Math.max(0, now - last) * 0.021);
        last = now;
        moving = false;
        for (const key of channels) {
          const delta = key === 'yaw' ? wrap(goal[key] - current[key]) : goal[key] - current[key];
          if (Math.abs(delta) < 0.004) current[key] = goal[key];
          else {
            current[key] += delta * k;
            moving = true;
          }
        }
      }
      return camera(current);
    },
    cancel,
    dispose() {
      controller.abort();
      cancel();
    },
  };
}
