import { camera, sheet, type Camera, type Pose } from './camera';
import type { CueFocus } from './score';
import type { Settings } from './settings';

/**
 * Automatic 3D camera for 流麻闪粉.
 *
 * In follow mode the lyrics are painted on the pigment sheet and projected
 * through the live camera, so the camera physically carries the text in 3D
 * (the sheet's layout reference is the same rest pose computed here). It
 * glides along the sung characters like 重合's follow camera, breathes its
 * focal length during a line, relaxes in an instrumental gap, orbits very
 * slowly around the phrase, and gives a short damped bump on every line
 * change. Everything is a deterministic function of the lyric clock, with a
 * critically damped spring in between, so seeking lands on the same frame.
 */

type Channels = { yaw: number; tilt: number; zoom: number; panX: number; panY: number; roll: number };
const KEYS: (keyof Channels)[] = ['yaw', 'tilt', 'zoom', 'panX', 'panY', 'roll'];
const GAP_SECONDS = 2.4;
// The paper spans a handful of world units at the default zoom; keep the
// automatic pan inside a sane travel range so a long line at the screen edge
// cannot throw the camera far off the pigment.
const PAN_LIMIT = 170;
const ZOOM_MIN = 35;
const ZOOM_MAX = 300;

const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));
const smooth = (t: number) => {
  const x = clamp(t, 0, 1);
  return x * x * (3 - 2 * x);
};

const smoothDamp = (current: number, target: number, velocity: number, smoothTime: number, dt: number) => {
  const omega = 2 / Math.max(0.0001, smoothTime);
  const x = omega * dt;
  const decay = 1 / (1 + x + 0.48 * x * x + 0.235 * x * x * x);
  const change = current - target;
  const temp = (velocity + omega * change) * dt;
  return {
    value: target + (change + temp) * decay,
    velocity: (velocity - omega * temp) * decay,
  };
};

function blend(a: Channels, b: Channels, t: number): Channels {
  const out = {} as Channels;
  for (const key of KEYS) out[key] = a[key] + (b[key] - a[key]) * t;
  return out;
}

/** Channels for one cue at the lyric clock. */
function aim(focus: CueFocus, clock: number, s: Settings, base: Camera, rest: Channels): Channels {
  // World point of the paper under the sung anchor when the camera rests, and
  // the point under the screen centre. Convert their difference into the pan
  // channels (panX/panY are the camera centre in the paper's rotated frame).
  const [wx, wz] = sheet(base, focus.x, focus.y);
  const [cx, cz] = sheet(base, 0, 0);
  const dx = wx - cx;
  const dz = wz - cz;
  const gain = s.camFollow * 0.01;
  const panX = clamp(100 * (0.83682 * dx + 0.54745 * dz), -PAN_LIMIT, PAN_LIMIT) * gain;
  const panY = clamp(100 * (-0.54686 * dx + 0.83723 * dz), -PAN_LIMIT, PAN_LIMIT) * gain;

  // Focal breath: rest slightly wider, swell through the middle of the line,
  // then relax toward the gap focal length while the last character holds.
  const tail = clamp((clock - focus.last) / GAP_SECONDS, 0, 1);
  const relaxed = tail * tail * (3 - 2 * tail);
  const bell = Math.pow(Math.sin(Math.PI * focus.progress), 2);
  const breath = 1 + s.camSwell * 0.01 * bell - s.camRelax * 0.01 * relaxed;

  // One short damped bump per line change. The sine starts at zero, so the
  // target is continuous across the cue boundary; the spring rounds it off.
  const age = clock - focus.start;
  const env = age >= 0 && age < 2.4 ? Math.exp(-age * 4.2) * Math.sin(age * 13) : 0;
  const kick = s.camKick * 0.01;
  const dir = focus.index % 2 ? 1 : -1;

  // Slow orbit around the word: horizontal swing (yaw), gentle nod (tilt) and
  // a small horizon roll, each phrase starting from its own seeded phase.
  const phase = clock * 0.42 + (focus.index + 1) * 12.9898;
  const swing = s.camSwing * (0.62 * Math.sin(phase + 0.7) + 0.38 * Math.sin(phase * 0.53 + 2.1));
  const nod = s.camNod * (0.6 * Math.sin(phase * 0.87 + 1.9) + 0.4 * Math.sin(phase * 0.47 + 0.4));
  const lean = s.camRoll * (0.7 * Math.sin(phase * 0.71 + 1.2) + 0.3 * Math.sin(phase * 0.37 + 2.8));

  return {
    panX: rest.panX + panX,
    panY: rest.panY + panY,
    zoom: clamp(rest.zoom * breath * (1 + 0.055 * kick * env), ZOOM_MIN, ZOOM_MAX),
    yaw: rest.yaw + swing + 1.8 * kick * env * dir,
    tilt: clamp(rest.tilt + nod * 0.6 + 0.5 * kick * env * dir, 24, 88),
    roll: lean + 0.8 * kick * env * dir,
  };
}

export type DirectorFocus = { current: CueFocus | null; next: CueFocus | null } | null;

export function createDirector() {
  const state: Channels = { yaw: 0, tilt: 0, zoom: 0, panX: 0, panY: 0, roll: 0 };
  const velocity: Channels = { yaw: 0, tilt: 0, zoom: 0, panX: 0, panY: 0, roll: 0 };
  let started = false;
  let moving = false;
  let lastNow = 0;
  let lastPose: Required<Pose> | null = null;

  return {
    reset() {
      started = false;
      moving = false;
      lastNow = 0;
      lastPose = null;
    },
    needsFrame: () => moving,
    /** The pose actually on screen, so a manual gesture can start from it without a jump. */
    pose: () => lastPose,
    /**
     * Hand the camera over from a manual gesture: continue smoothly from the
     * pose the user left it in, then glide back to the automatic target.
     */
    adopt(p: Pose, now: number) {
      state.yaw = p.yaw;
      state.tilt = p.tilt;
      state.zoom = p.zoom;
      state.panX = p.panX;
      state.panY = p.panY;
      state.roll = p.roll ?? 0;
      for (const key of KEYS) velocity[key] = 0;
      started = true;
      moving = false;
      lastNow = now;
      lastPose = { ...(p as Required<Pose>), roll: p.roll ?? 0 };
    },
    view(now: number, clock: number, s: Settings, focus: DirectorFocus, seek: boolean): Camera {
      const rest: Channels = { yaw: s.yaw, tilt: s.tilt, zoom: s.zoom, panX: 0, panY: 0, roll: 0 };
      let target: Channels;
      if (focus && (focus.current || focus.next)) {
        const base = camera(rest);
        const cur = focus.current ? aim(focus.current, clock, s, base, rest) : null;
        const nxt = focus.next ? aim(focus.next, clock, s, base, rest) : null;
        if (cur && nxt) {
          // 错帧：下一句的目标在它起唱前 camOverlap 秒内渐渐叠进来，而不是
          // 等这一句走完再起步。位置、缩放与摆动共用同一个权重。
          const overlap = s.camOverlap * 0.001;
          const weight = overlap > 0 ? smooth((clock - (focus.next!.start - overlap)) / overlap) : 0;
          target = blend(cur, nxt, weight);
        } else target = cur ?? nxt!;
      } else {
        // No lyrics on screen: keep a barely perceptible drift around the rest pose.
        const phase = clock * 0.42 + 4.2;
        target = {
          ...rest,
          yaw: rest.yaw + s.camSwing * 0.5 * Math.sin(phase + 0.7),
          tilt: clamp(rest.tilt + s.camNod * 0.3 * Math.sin(phase * 0.87 + 1.9), 24, 88),
          roll: s.camRoll * 0.5 * Math.sin(phase * 0.71 + 1.2),
        };
      }

      const dt = Math.max(0, Math.min(0.1, (now - lastNow) / 1000));
      lastNow = now;
      if (seek || !started) {
        // A seek or a settings reset is not a glide: land directly on the target.
        for (const key of KEYS) {
          state[key] = target[key];
          velocity[key] = 0;
        }
        started = true;
        moving = false;
      } else if (dt > 0) {
        const soft = Math.max(0.08, s.camSoft * 0.01);
        moving = false;
        for (const key of KEYS) {
          const scale = key === 'zoom' ? 0.85 : key === 'roll' ? 1.4 : key === 'yaw' || key === 'tilt' ? 1.15 : 1;
          const result = smoothDamp(state[key], target[key], velocity[key], soft * scale, dt);
          state[key] = result.value;
          velocity[key] = result.velocity;
          const eps = key === 'zoom' ? 0.02 : key === 'panX' || key === 'panY' ? 0.2 : 0.01;
          if (Math.abs(state[key] - target[key]) < eps && Math.abs(velocity[key]) < eps * 4) {
            state[key] = target[key];
            velocity[key] = 0;
          } else moving = true;
        }
      }

      // Handheld breath is added after the spring, only while the camera travels
      // slowly: a moving camera already has motion of its own. It runs on the
      // lyric clock too, so pausing freezes the frame and seeking is exact.
      const hh = s.camHandheld * 0.01;
      const still = 1 - clamp(Math.hypot(velocity.panX, velocity.panY) / 150, 0, 1);
      const h = hh * still;
      const pose: Pose = {
        yaw: state.yaw + 0.22 * h * Math.sin(clock * 0.83),
        tilt: clamp(state.tilt + 0.12 * h * Math.sin(clock * 1.07 + 1.7), 22, 89),
        roll: state.roll + 0.18 * h * Math.sin(clock * 0.71 + 0.6),
        zoom: clamp(state.zoom + 0.35 * h * Math.sin(clock * 0.61 + 0.4), ZOOM_MIN - 5, ZOOM_MAX + 20),
        panX: state.panX + 3.2 * h * Math.sin(clock * 0.53 + 2.2),
        panY: state.panY + 2.6 * h * Math.sin(clock * 0.47 + 0.9),
      };
      lastPose = { ...(pose as Required<Pose>) };
      return camera(pose);
    },
  };
}
export type Director = ReturnType<typeof createDirector>;
