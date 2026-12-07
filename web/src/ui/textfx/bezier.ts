/**
 * cubic-bezier 缓动求值（与 CSS 的 cubic-bezier() 同一套定义）。
 *
 * 曲线是「进度 → 进度」的重映射：横轴是引擎给的线性进度，纵轴是位姿用的进度。
 * 纵轴允许超出 0..1（比如 y=1.56 会冲过头再落回来），所以求值结果不 clamp，
 * 让「弹」这类动效真的弹出去；要 clamp 的地方由调用方自己收。
 *
 * 求值只解 x → t 的方程，用二分而不是牛顿：极值曲线（x 控制点在 0/1 附近）
 * 牛顿会发散，二分 22 次精度 ~2.4e-7，一帧几十个字也吃不满 CPU。
 */

/** 四元组：[x1, y1, x2, y2]，两个控制点。 */
export type CubicBezier = [number, number, number, number];

/** 默认缓动 ≈ easeOutCubic，和之前写死的曲线几乎一致。 */
export const CUBIC_EASE_OUT: CubicBezier = [0.33, 1, 0.68, 1];

/** 带回弹的缓动：中途冲过 1（约 10%），「弹」类动效的默认入场。 */
export const CUBIC_BACK_OUT: CubicBezier = [0.34, 1.56, 0.64, 1];
/*
 * 退场默认用「慢起快收」：时间是倒着走的，把入场那条快起慢收翻过来，
 * 正好就是先慢慢离开、再加速走掉。
 */
export const CUBIC_EASE_IN: CubicBezier = [0.32, 0, 0.67, 0];

/** 把一条曲线沿时间轴翻转：cubic-bezier(x1,y1,x2,y2) → (1-x2,1-y2,1-x1,1-y1)。 */
export function mirrorCurve(curve: Curve): Curve {
  if (isElasticCurve(curve)) return curve;
  return [1 - curve[2], 1 - curve[3], 1 - curve[0], 1 - curve[1]];
}

/**
 * 弹性曲线：阻尼余弦，能连着过冲好几次再收住 —— cubic-bezier 只有两个控制点，
 * 顶多冲一次，做不出「弹簧」的多段回弹，所以单开一种曲线类型。
 * cycles = 振动次数，decay = 衰减速度（越大收得越快）。
 */
export interface ElasticCurve {
  kind: 'elastic';
  cycles: number;
  decay: number;
}

/** 面板里能存的两类曲线。 */
export type Curve = CubicBezier | ElasticCurve;

export const ELASTIC_DEFAULT: ElasticCurve = { kind: 'elastic', cycles: 2.2, decay: 6 };

export const isElasticCurve = (curve: Curve): curve is ElasticCurve => !Array.isArray(curve);

/** 编辑器允许的范围：x 必须 0..1（否则不是函数），y 放宽给回弹留空间。 */
export const CURVE_X_MIN = 0;
export const CURVE_X_MAX = 1;
export const CURVE_Y_MIN = -0.5;
export const CURVE_Y_MAX = 1.5;

const clamp = (value: number, min: number, max: number): number =>
  value < min ? min : value > max ? max : value;

/**
 * 把四元组变成一个 (x) => y 的函数。
 * 返回的 y 不 clamp：可能 < 0 或 > 1。
 */
export function bezierCurve(cubic: CubicBezier): (x: number) => number {
  const [x1, y1, x2, y2] = cubic;
  const cx = 3 * x1;
  const bx = 3 * (x2 - x1) - cx;
  const ax = 1 - cx - bx;
  const cy = 3 * y1;
  const by = 3 * (y2 - y1) - cy;
  const ay = 1 - cy - by;

  const sampleX = (t: number): number => ((ax * t + bx) * t + cx) * t;
  const sampleY = (t: number): number => ((ay * t + by) * t + cy) * t;

  return (x: number): number => {
    if (!Number.isFinite(x)) return 0;
    if (x <= 0) return 0;
    if (x >= 1) return 1;
    let low = 0;
    let high = 1;
    let t = x;
    for (let step = 0; step < 22; step += 1) {
      const value = sampleX(t);
      if (Math.abs(value - x) < 1e-7) break;
      if (value < x) low = t;
      else high = t;
      t = (low + high) / 2;
    }
    return sampleY(t);
  };
}

/** 把任意来源的数字收拾成一条合法曲线；坏的整条丢弃，返回 null。 */
export function normalizeCurve(input: unknown): Curve | null {
  if (input && typeof input === 'object' && !Array.isArray(input)) {
    const raw = input as Record<string, unknown>;
    if (raw.kind !== 'elastic') return null;
    const cycles = Number(raw.cycles);
    const decay = Number(raw.decay);
    if (!Number.isFinite(cycles) || !Number.isFinite(decay)) return null;
    return { kind: 'elastic', cycles: clamp(cycles, 1, 4), decay: clamp(decay, 2, 14) };
  }
  if (!Array.isArray(input) || input.length !== 4) return null;
  const values = input.map((item) => Number(item));
  if (values.some((item) => !Number.isFinite(item))) return null;
  return [
    clamp(values[0], CURVE_X_MIN, CURVE_X_MAX),
    clamp(values[1], CURVE_Y_MIN, CURVE_Y_MAX),
    clamp(values[2], CURVE_X_MIN, CURVE_X_MAX),
    clamp(values[3], CURVE_Y_MIN, CURVE_Y_MAX),
  ];
}

/**
 * 弹性曲线的求值器：1 - e^(-decay·t)·cos(2π·cycles·t)，再整体归一到 y(1)=1。
 * 起步为 0、收尾为 1 的硬约束和 bezier 一致，面板画图与引擎取值都用它。
 */
export function elasticCurve(curve: ElasticCurve): (x: number) => number {
  const { cycles, decay } = curve;
  const tail = Math.exp(-decay) * Math.cos(2 * Math.PI * cycles);
  const norm = 1 - tail;
  return (x: number): number => {
    const t = clamp(x, 0, 1);
    const raw = 1 - Math.exp(-decay * t) * Math.cos(2 * Math.PI * cycles * t);
    return norm === 0 ? t : raw / norm;
  };
}

/** 任何一条曲线 → (x) => y；y 不 clamp（过冲要留着）。 */
export function evaluateCurve(curve: Curve): (x: number) => number {
  return isElasticCurve(curve) ? elasticCurve(curve) : bezierCurve(curve);
}

/** 两条曲线是否一样（存档里只留改过的那条）。 */
export function sameCurve(a: Curve, b: Curve): boolean {
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.every((value, index) => Math.abs(value - b[index]) < 1e-4);
  }
  if (isElasticCurve(a) && isElasticCurve(b)) {
    return Math.abs(a.cycles - b.cycles) < 1e-4 && Math.abs(a.decay - b.decay) < 1e-4;
  }
  return false;
}

/** 读数用：cubic-bezier(.33, 1, .68, 1) 或 弹性 2.2 次 · 衰减 6。 */
export function formatCurve(curve: Curve): string {
  if (isElasticCurve(curve)) {
    return `弹簧曲线 ${curve.cycles.toFixed(1)} 次 · 衰减 ${curve.decay.toFixed(1)}`;
  }
  return formatCubic(curve);
}

/** 收尾弹性默认强度：曲线到点后按末速再冲一点、再弹回来。 */
export const SPRING_DEFAULT = 0.35;

/** 曲线预设：面板上那排小胶囊。 */
/*
 * 曲线预设：进场常用的是「快起慢收」，退场常用的是「慢起快收」，
 * 所以按速度形态分组给，点一下就套上，再拖点微调。
 */
export const CURVE_PRESETS: { id: string; label: string; hint: string; curve: Curve }[] = [
  { id: 'linear', label: '匀速', hint: '从头到尾一个速度，最中性', curve: [0, 0, 1, 1] },
  { id: 'smooth', label: '平滑', hint: '快起慢收，标准的出场感，多数动效用它', curve: CUBIC_EASE_OUT },
  { id: 'strong', label: '急收', hint: '起得更猛、收得更死，适合短促的弹出', curve: [0.12, 0.94, 0.2, 1] },
  { id: 'soft', label: '柔收', hint: '起步慢一点、尾巴更长，适合缓慢漂入', curve: [0.45, 0.1, 0.55, 1] },
  { id: 'ease-in', label: '慢起', hint: '先慢后快，适合退场（越走越快）', curve: [0.55, 0, 0.85, 0.35] },
  { id: 'ease-both', label: '两头缓', hint: '起步与收尾都慢，中段快，适合推近/拉远', curve: [0.42, 0, 0.58, 1] },
  { id: 'back', label: '弹一下', hint: '越过终点再回一点，有回弹的手感', curve: CUBIC_BACK_OUT },
  { id: 'elastic', label: '弹簧', hint: '来回弹几下才停，最弹的一种', curve: ELASTIC_DEFAULT },
];

/** 读数用：cubic-bezier(.33, 1, .68, 1)。 */
function formatCubic(cubic: CubicBezier): string {
  const trim = (value: number): string => {
    const fixed = Math.abs(value) < 0.005 ? '0' : value.toFixed(2);
    return fixed.replace(/^(-?)0\./, '$1.').replace(/\.?0+$/, '');
  };
  return `cubic-bezier(${cubic.map(trim).join(', ')})`;
}
