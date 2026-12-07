/**
 * 收尾弹性（弹簧）：不是「曲线走完再弹一下」，而是曲线跑到一半就把剩下的路交给弹簧，
 * 交接点同时延续**位置**和**速度**，所以看不到「先停住、再弹一次」。
 *
 * 做法：
 *   1. 先把曲线跑到 handoff = 1 − 0.22·弹性 的进度（弹性 0 就是跑到 1，没有弹簧）；
 *   2. 记下这一刻的曲线速度 v（数值微分），换成弹簧的时间尺度 v₀ = v · span；
 *   3. 从「差一点到位」这个状态用欠阻尼弹簧解跑到 1：
 *
 *        τ = (t − u) / span
 *        p = 1 + e^(−ζωτ) · [ d₀·cos(ωdτ) + ((v₀ + ζω·d₀)/ωd)·sin(ωdτ) ]
 *
 *      d₀ = handoff − 1（还差多少），ωd = ω√(1−ζ²)。
 *
 * 因为 d₀ < 0、v₀ > 0，弹簧先把它带过 1（过冲）、再拉回、再小幅回环——这就是 Q 弹。
 * 「弹性」越大，交接越早、剩余距离越多、冲得越明显；曲线本身一点没改。
 */

export interface SpringTail {
  /** 弹性：越大越早交给弹簧、冲得越远；0 = 曲线跑到 1 直接停。 */
  strength: number;
  /** 刚度：弹簧多硬，越大回得越快、尾巴越短。 */
  stiffness: number;
  /** 阻尼比：0.1 会来回弹好几下，0.9 基本一下就停。 */
  damping: number;
  /** 尾巴长度：相对相位时长的比例，越大整段越舒展。 */
  span: number;
}

export const SPRING_DEFAULT_TAIL: SpringTail = {
  strength: 1,
  stiffness: 5.5,
  damping: 0.28,
  span: 0.9,
};

/** 弹性 1 时提前交付的行程比例；弹性 2 时翻倍，最多提前 45%。 */
const HANDOFF_RATIO = 0.22;

const clamp = (value: number, min: number, max: number): number =>
  value < min ? min : value > max ? max : value;

/** 把存档/面板上的东西收拾成合法的弹簧参数；认不出就 null。 */
export function normalizeSpring(input: unknown): SpringTail | null {
  // 老存档里 springs[id][phase] 是一个数字，等价于只给了 strength。
  if (typeof input === 'number') {
    if (!Number.isFinite(input)) return null;
    return { ...SPRING_DEFAULT_TAIL, strength: clamp(input, 0, 2) };
  }
  if (!input || typeof input !== 'object') return null;
  const raw = input as Record<string, unknown>;
  const read = (key: keyof SpringTail, min: number, max: number): number => {
    const value = Number(raw[key]);
    return Number.isFinite(value) ? clamp(value, min, max) : SPRING_DEFAULT_TAIL[key];
  };
  return {
    strength: read('strength', 0, 2),
    stiffness: read('stiffness', 2, 14),
    damping: read('damping', 0.1, 0.95),
    span: read('span', 0.3, 2),
  };
}

export function sameSpring(a: SpringTail, b: SpringTail): boolean {
  return (
    Math.abs(a.strength - b.strength) < 1e-4 &&
    Math.abs(a.stiffness - b.stiffness) < 1e-4 &&
    Math.abs(a.damping - b.damping) < 1e-4 &&
    Math.abs(a.span - b.span) < 1e-4
  );
}

/** 交接点：曲线跑到这个进度时交给弹簧。 */
export function handoffProgress(tail: SpringTail): number {
  return 1 - Math.min(0.45, HANDOFF_RATIO * tail.strength);
}

/** 曲线到达某个进度所用的时间（二分；曲线可能非单调，取第一次到达）。 */
function solveHandoff(curve: (x: number) => number, target: number): number {
  let lo = 0;
  let hi = 1;
  for (let step = 0; step < 22; step += 1) {
    const mid = (lo + hi) / 2;
    if (curve(mid) < target) lo = mid;
    else hi = mid;
  }
  return hi;
}

/** 交接点的曲线速度（进度 / 进度），带一点平滑避免数值噪声。 */
function curveSpeed(curve: (x: number) => number, u: number): number {
  const h = 0.004;
  const a = Math.max(0, u - h);
  const b = Math.min(1, u + h);
  if (b - a < 1e-6) return 0;
  return (curve(b) - curve(a)) / (b - a);
}

/**
 * 曲线 + 弹簧的合成进度：t ≤ u 走曲线；t > u 由弹簧从 (handoff, v₀) 解到 1。
 * 位置与速度在 u 处都连续，所以看不出拼接缝。
 */
export function easedProgress(curve: (x: number) => number, tail: SpringTail, t: number): number {
  const clamped = clamp(t, 0, 1);
  if (tail.strength <= 0) return curve(clamped);

  const handoff = handoffProgress(tail);
  if (handoff >= 0.999) return curve(clamped);

  const u = solveHandoff(curve, handoff);
  if (t <= u) return curve(clamped);

  const d0 = handoff - 1;
  const v0 = curveSpeed(curve, u) * tail.span;
  const omega = Math.max(0.5, tail.stiffness);
  const zeta = clamp(tail.damping, 0.02, 0.98);
  const omegaD = omega * Math.sqrt(1 - zeta * zeta);
  const tau = (t - u) / Math.max(0.05, tail.span);
  const decay = Math.exp(-zeta * omega * tau);
  return 1 + decay * (d0 * Math.cos(omegaD * tau) + ((v0 + zeta * omega * d0) / omegaD) * Math.sin(omegaD * tau));
}
