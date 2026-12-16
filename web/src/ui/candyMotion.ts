import { clamp, ease } from './candyScore';
import type { Anchor } from './candyScore';

export const styles = [
  '自动编排',
  '弹性上浮',
  '侧滑刹停',
  '翻页',
  '横向擦入',
  '旋转落位',
  '纵深弹出',
  '拉伸回弹',
  '弧线飞入',
  '糖印盖章',
  '摇摆接力',
  '花瓣展开',
  '波浪落笔',
  '气球悬停',
  '水母舒展',
  '流光冲线',
];
export const letterVariant = -1;
export const balloonVariant = 12;
type Glyph = Anchor & { letter?: boolean; time: number; w: number; h: number; rot: number; row: number; word: number };

// Unit step response with zero initial velocity. Window the last oscillation
// so a stationary lyric stays still on long notes and after seeking.
export function bounce(t: number, strength = 1) {
  const wave = (Math.cos(11.5 * t) + 0.448 * Math.sin(11.5 * t)) * Math.exp(-5.15 * t) * (1 - ease((t - 0.64) / 0.36));
  const calm = (1 - t) ** 3;
  return 1 - calm - strength * (wave - calm);
}

// Give the letters a slower, more damped response than the surrounding shapes.
// Both curves start at rest, even when the spring slider is above 100%.
function letterLag(t: number, spring: number) {
  const phase = 9 * t;
  const wave = (Math.cos(phase) + 0.7 * Math.sin(phase)) * Math.exp(-6.3 * t);
  const calm = (1 + 10 * t) * Math.exp(-10 * t);
  return (calm + spring * (wave - calm)) * (1 - ease((t - 0.68) / 0.32));
}

export function wordPose(
  g: Glyph,
  ms: number,
  em: number,
  variant: number,
  exitStyle: number,
  leaveAt: number,
  reduce = false,
  spring = 1,
) {
  // Per-letter times stay inside their parent word.
  const age = ms - g.time;
  if (age < 0) return null;
  const duration = g.letter
    ? Math.min(420, 236 + 0.25 * (g.end - g.time))
    : Math.min(760, Math.max(490, 418 + (g.end - g.onset) * 0.42));
  const t = reduce ? 1 : clamp((age + 24) / duration);
  const out = reduce ? Number(ms >= leaveAt) : ease((ms - leaveAt) / 435);
  if (out >= 1) return null;
  const lag = letterLag(t, spring);
  const flex = spring * Math.sin(11 * t) * Math.exp(-3.8 * t) * (1 - t) ** 2;
  const breath = reduce ? 0 : Math.sin(Math.PI * clamp(age / Math.max(540, g.end - g.onset))) ** 2 * spring;
  const lift = Math.sin(t * Math.PI) ** 2 * (1 - t) ** 2;
  const sign = g.row % 2 ? -1 : 1;
  let x = 0,
    y = 0,
    z = 0,
    rx = 0,
    ry = 0,
    rz = 0,
    sx = 1,
    sy = 1;
  let cut = 0;
  const direction = g.word % 2 ? -1 : 1;
  if (variant === letterVariant) {
    // Short, overlapping lifts keep even a narrow i or l on its own track.
    y = -lag * 0.39 + lift * 0.44;
    z = -lag * 76;
    rx = -0.73 * lag;
    rz = direction * 0.123 * lag;
    sx = 1 - 0.27 * lag;
    sy = 1 - 0.54 * lag + 0.09 * flex;
  } else
    switch (variant) {
      case balloonVariant: {
        // The basket lags behind the rising envelope, then swings to rest.
        const sway = Math.sin(t * Math.PI * 2.4) * (1 - t) ** 2;
        y = -0.89 * lag + spring * 0.65 * lift;
        x = direction * 0.29 * sway;
        rz = direction * (0.24 * lag - 0.41 * sway);
        sx = 1 - 0.38 * lag;
        sy = 1 - 0.22 * lag;
        break;
      }
      case 13: {
        const pulse = Math.sin(t * Math.PI * 3) * (1 - t) ** 2;
        y = 0.51 * lag - 0.66 * lift;
        z = -186 * lag;
        rx = 0.76 * lag;
        rz = direction * 0.16 * pulse;
        sx = 1 - 0.51 * lag + spring * 0.34 * pulse;
        sy = 1 + 0.27 * lag - spring * 0.48 * pulse;
        break;
      }
      case 14:
        x = -0.94 * lag;
        y = -0.17 * lag;
        z = -491 * lag;
        ry = -1.21 * lag;
        sx = 1 + 0.93 * lag;
        sy = 1 - 0.79 * lag;
        cut = 1 - ease(3.6 * t);
        break;
      case 8:
        z = lag * 231;
        rx = -lag * 0.46;
        rz = direction * 0.29 * lag;
        sx = 1 + 0.22 * lag + 0.1 * flex;
        sy = 1 + 0.16 * lag - 0.14 * flex;
        break;
      case 9:
        x = -0.42 * lag;
        y = direction * 0.56 * lag + 0.16 * lift;
        rz = direction * 0.62 * lag;
        ry = -0.74 * lag;
        sx = sy = 1 - 0.34 * lag;
        break;
      case 10:
        ry = direction * 1.38 * lag;
        rx = lag * 0.52;
        x = -direction * 0.32 * lag;
        z = -226 * lag;
        sy = 1 - 0.25 * lag;
        break;
      case 11:
        x = direction * 0.18 * lag;
        y = -0.57 * lag + 0.16 * Math.sin(4 * lag);
        rx = -0.58 * lag;
        rz = 0.19 * lag;
        sy = 1 - 0.41 * lag;
        sx = 1 + 0.15 * lag;
        break;
      case 0:
        y = -lag * 0.66 + lift * 0.2;
        sy = 1 - 0.46 * lag + 0.18 * lift;
        rz = -0.12 * lag;
        break;
      case 1:
        x = sign * (lag * 1.04 - lift * 0.12);
        sx = 1 + 0.35 * lag;
        ry = -sign * 0.46 * lag;
        break;
      case 2:
        rx = sign * 1.52 * lag;
        y = -sign * 0.42 * lag;
        z = -144 * lag;
        break;
      case 3:
        cut = 1 - ease(t * 2.65);
        x = -0.13 * lag;
        break;
      case 4:
        rz = sign * (-1.12 * lag + 0.16 * lift);
        y = 0.73 * lag;
        sx = sy = 1 - 0.53 * lag;
        break;
      case 5:
        z = 346 * lag - 75 * lift;
        ry = sign * 0.69 * lag;
        sx = sy = 1 + 0.28 * lag;
        break;
      case 6:
        sx = 1 + 0.39 * lag - 0.17 * lift;
        sy = 1 - 0.76 * lag + 0.26 * lift;
        y = -0.3 * lag;
        break;
      case 7:
        x = -0.82 * lag;
        y = 0.5 * Math.sin(Math.PI * lag);
        rz = 0.69 * lag;
        break;
    }
  switch (exitStyle) {
    case 0:
      y += out * 0.82;
      rz += out * 0.23;
      break;
    case 1:
      ry -= out * 1.49;
      x -= 0.28 * out;
      break;
    case 2:
      sx *= 1 + 0.29 * out;
      sy *= 1 - out;
      break;
    case 3:
      z -= out * 360;
      sx *= 1 - 0.55 * out;
      sy *= 1 - 0.55 * out;
      break;
    case 4:
      rz -= out * sign * 0.99;
      y -= out * 0.74;
      break;
    case 5:
      x -= out * 1.2;
      y += Math.sin(out * Math.PI) * 0.28;
      break;
    case 6:
      rx += out * 1.47;
      z += out * 155;
      break;
    case 7:
      cut = Math.max(cut, out);
      x += out * 0.14;
      break;
  }
  sx *= 1 - 0.128 * flex;
  sy *= 1 + 0.165 * flex;
  z += 42 * breath - 72 * lag;
  ry += sign * (0.27 * lag - 0.075 * flex);
  rx += 0.15 * flex;
  const accent = reduce ? 0 : 0.17 * lift + 0.021 * breath;
  const width = g.w * sx * (1 + accent);
  return {
    x: g.x + em * x - width * cut * 0.5,
    y: g.y + em * y,
    z,
    rx,
    ry,
    rz: g.rot + rz,
    w: width * (1 - cut),
    h: g.h * sy * (1 + accent),
    crop: 1 - cut,
    opacity: ease(t * 5.8) * (1 - out),
    accent,
  };
}
