/**
 * 「BETA」的文字预设。
 *
 * 每个 pose() 都是纯函数：只读 GlyphContext，返回单字位姿。
 *
 * 出现方式：默认「逐字出场」—— 引擎把 ctx.enter 锚在「这个字自己的演唱起点」，
 * 没唱到的字 alpha 为 0、根本不上画布。所以入场错峰一律读 ctx.stagger
 * （逐字模式下引擎给 0；只有声明 preroll: true 的预设才拿到 preset.stagger），
 * 不要在 pose 里写死错峰常数，否则会和字的演唱时间二次错峰。
 *
 * ── 一条铁律：出场 = 入场的反向 ──
 * pose 里只写「从起点到位」这一条路径，用统一相位 p（phase() 给出）：
 *   入场 p: 0 → 1；出场 p: 1 → 0。
 * 于是 (1 - p) 就是「还没走完的路程」，入场与出场共用同一个式子，
 * 退场自然沿同一条轨迹原速退回，不需要再写一遍出场分支，
 * 也不可能出现「进场 1.2 个字高、退场只退 0.6 个字高」这种不对称。
 * 打断时 p = enter × (1 - exit)，两段同时推进也不会跳。
 *
 * 每套动效自带 params（距离 / 模糊 / 倾斜 / 过冲……）：
 * pose 里用 tune(ctx, 'key', 默认值) 读，缺键就回落到声明里的默认值。
 * 速度曲线走 ctx.ease('enter' | 'exit', t)（面板里那两张 cubic-bezier 图）。
 *
 * 三组：
 *   「基础」—— 从零写的四套语汇，覆盖四条独立通道：
 *     fade    位移 + 透明度（最稳的底）
 *     ink     模糊 + 缩放（由虚到实的「落墨」）
 *     slide   位移 + 旋转（带方向的进出）
 *     breathe 正弦微浮 + 收紧（停留阶段也有生命）
 *   「缩放」—— 只动尺度、用焦距做远近：zoom-in / zoom-out / zoom-pop
 *   「拼合」—— 把 Tempera（拼合档）逐字入场的七种风格搬过来，见
 *     lumiere-folia/components/visualizer/tempera/temperaEnterStyles.ts：
 *       flow-slide / flow-left / flow-right / flow-above / flow-below / flow-swing / flow-stamp
 *     原实现里这七种共用同一套「位移 + 旋转 + 统一缩放」，
 *     区别只在方向、幅度与旋转系数，所以这里也照抄这个结构，
 *     每一种都带旋转（rot 非 0），出场沿同一条轨迹反着走。
 */

import { CUBIC_BACK_OUT } from './bezier';
import type { GlyphContext, GlyphPose, PresetParam, TextPreset } from './types';

const clamp01 = (value: number): number => (value < 0 ? 0 : value > 1 ? 1 : value);

/**
 * 行级进度 → 单字进度：按字序错峰。
 * amount = 0 时整行同步；amount = 1 时最后一个字要走完整段行进度才进场。
 * 这样 t=1 时最后一个字也正好到 1，不会永远差一点。
 * 逐字出现时调用方传 ctx.stagger（引擎给 0），入场不再二次排队；
 * 出场仍按预设常量排队，让整句有层次地退走。
 */
function stagger(t: number, index: number, count: number, amount: number): number {
  // 上限不夹：曲线走完之后那段时间要继续喂给 ease()，弹性尾巴才接得上。
  const progress = t < 0 ? 0 : t;
  if (count <= 1 || amount <= 0) return progress;
  const span = 1 - amount;
  const offset = (index / (count - 1)) * amount;
  const raw = (progress - offset) / span;
  return raw < 0 ? 0 : raw;
}

/* ── 参数声明与读取 ─────────────────────────────────────────────── */

const p = (
  key: string,
  label: string,
  min: number,
  max: number,
  step: number,
  value: number,
  hint: string,
): PresetParam => ({ key, label, min, max, step, value, hint });

/** 读该预设自己的可调参数；没设过就回落到默认值。 */
const tune = (ctx: GlyphContext, key: string, fallback: number): number => {
  const value = ctx.params[key];
  return Number.isFinite(value) ? value : fallback;
};

/**
 * 统一相位：0 = 起点（入场前 / 出场后），1 = 到位。
 *
 *   入场：p = easeEnter(enter)
 *   出场：p = easeEnter(enter) × (1 − easeExit(exit))
 *
 * 出场时 p 从 1 退回 0，于是「离位量 = 1 − p」从 0 长回 1 —— 位置序列
 * 正好是入场的倒放。两条曲线都保留，所以退场的速度手感还能单独调，
 * 但几何轨迹永远是同一条。
 *
 * 出场错峰 amount 由每套动效自己声明（exitStagger），与入场错峰分开。
 */
function phase(ctx: GlyphContext, exitStagger: number): number {
  const enter = ctx.ease('enter', stagger(ctx.enter, ctx.index, ctx.count, ctx.stagger));
  const exit = ctx.ease('exit', stagger(ctx.exit, ctx.index, ctx.count, exitStagger));
  return enter * (1 - exit);
}

/**
 * 出场专用相位：只用出场曲线，0 = 离位前，1 = 完全离位。
 *
 * 不能复用 phase()：出场层调用时固定传 enter = 1，而带弹簧的 ease('enter', 1)
 * 并不是精确的 1（默认弹簧约 1.0567），乘出来会让退场第一帧整行位移半个像素级
 * 的常量偏移，看着就是「进入退场时顿一下」。出场只看自己的曲线就没有这一项。
 */
function phaseOut(ctx: GlyphContext, exitStagger: number): number {
  return ctx.ease('exit', stagger(ctx.exit, ctx.index, ctx.count, exitStagger));
}

/* ── 拼合系的公共件 ─────────────────────────────────────────────── */

/** 稳定的伪随机 0..1：同一句里每个字一个固定值，不随帧抖动。 */
function noise(index: number, count: number, salt = 0): number {
  const value = Math.sin((index + 1) * 127.1 + count * 7.7 + salt * 311.7) * 43758.5453;
  return value - Math.floor(value);
}

/** 每个字的固有倾角（rad）：Tempera 里由排版随机分配，这里用字序哈希复现。 */
function spin(index: number, count: number): number {
  return (noise(index, count, 1) * 2 - 1) * 0.19;
}

/**
 * 入场位移的基准距离（em）。Tempera 用的是排版已经量好的幅度；
 * 这里没有 per-glyph 的 enterX/enterY，就用一个字高的距离，
 * 方向归一化后乘同一个数，保证七种风格的「路程」一致、只有来向不同。
 */
const TRAVEL = 1.12;

/** 方向变体：与 Tempera 的 directional() 同构；distance 由 travel 缩放。 */
function directional(ax: number, ay: number): (ctx: GlyphContext, travel: number) => GlyphPose {
  return (ctx, travel) => {
    const distance = tune(ctx, 'distance', TRAVEL);
    const skew = tune(ctx, 'skew', 0.12);
    const tilt = tune(ctx, 'tilt', 0.4);
    const dy = ay === 0 ? 0 : Math.sign(ay) * skew;
    const length = Math.hypot(ax, dy) || 1;
    return {
      dx: (ax / length) * distance * travel,
      dy: (dy / length) * distance * travel,
      rot: spin(ctx.index, ctx.count) * tilt * travel,
      scale: 1,
      // 逐字出现也管这里：alpha 必须跟着自己的进度走，否则整句一上来就都看得见，
      // 只是各自站得远一点 —— 四个方向变体早先就栽在这句 alpha: 1 上。
      alpha: clamp01(1 - travel),
      blur: 0,
    };
  };
}

const fromLeft = directional(-1, 0.12);
const fromRight = directional(1, -0.12);
const fromAbove = directional(0.12, -1);
const fromBelow = directional(-0.12, 1);

/** 四个方向变体共用同一张参数表。 */
const directionalParams = (): PresetParam[] => [
  p('distance', '推进距离', 0, 3, 0.01, TRAVEL, '字从起点走到位的路程，单位字高'),
  p('skew', '偏斜', 0, 1, 0.01, 0.12, '与主方向垂直的那点偏移，越大越斜着进'),
  p('tilt', '旋转系数', 0, 1.6, 0.05, 0.4, '沿途翻转的比例，0 = 不转'),
];

export const TEXT_PRESETS: ReadonlyArray<TextPreset> = [
  {
    id: 'fade',
    label: '浮入',
    group: '基础',
    family: '浮入',
    hint: '字从下方轻微浮起、淡入；出场沿同一条轨迹原样退回',
    enterMs: 460,
    exitMs: 320,
    stagger: 0.55,
    params: [
      p('rise', '浮起距离', 0, 1.4, 0.01, 0.52, '入场时从下方浮起的距离，单位字高'),
      p('blur', '虚焦', 0, 16, 0.5, 5, '入场与出场时的模糊半径，0 = 全程清晰'),
      p('tilt', '倾斜角', 0, 0.3, 0.005, 0.05, '浮起时字的倾角，弧度；0 = 完全正'),
    ],
    pose(ctx: GlyphContext): GlyphPose {
      const rise = tune(ctx, 'rise', 0.52);
      const blur = tune(ctx, 'blur', 5);
      const tilt = tune(ctx, 'tilt', 0.05);
      const p = phase(ctx, 0.42);
      const away = 1 - p;
      return {
        dx: 0,
        dy: away * rise,
        rot: away * tilt,
        scale: 0.985 + 0.015 * p,
        alpha: clamp01(p),
        blur: away * blur,
      };
    },
  },
  {
    /*
     * 浮入家族的其它走向：入口都是「淡入 + 一段位移」，只换方向、幅度与虚焦，
     * 所以整族摆在一起时节奏一致，差别在字从哪儿来。
     */
    id: 'fade-down',
    label: '沉浮',
    group: '基础',
    family: '浮入',
    hint: '字从上方落定、淡入；位移比「浮入」更轻，落下来时带一点收势',
    enterMs: 500,
    exitMs: 340,
    stagger: 0.5,
    params: [
      p('fall', '落下距离', 0, 1.4, 0.01, 0.46, '从上方落下来的距离，单位字高'),
      p('blur', '虚焦', 0, 16, 0.5, 5, '入场与出场时的模糊半径'),
      p('tilt', '倾斜角', 0, 0.3, 0.005, 0.04, '落下时的倾角，弧度'),
    ],
    pose(ctx: GlyphContext): GlyphPose {
      const fall = tune(ctx, 'fall', 0.46);
      const blur = tune(ctx, 'blur', 5);
      const tilt = tune(ctx, 'tilt', 0.04);
      const p = phase(ctx, 0.44);
      const away = 1 - p;
      return {
        dx: 0,
        dy: -away * fall,
        rot: -away * tilt,
        scale: 1 + away * 0.01,
        alpha: clamp01(p),
        blur: away * blur,
      };
    },
  },
  {
    id: 'fade-drift',
    label: '漂入',
    group: '基础',
    family: '浮入',
    hint: '字从左下斜着漂进来，边漂边淡入；像被气流慢慢送到位',
    enterMs: 540,
    exitMs: 360,
    stagger: 0.52,
    params: [
      p('drift', '漂移距离', 0, 2, 0.01, 0.62, '水平方向漂进来的距离，单位字高'),
      p('lift', '抬升', 0, 0.8, 0.01, 0.16, '同时从下方浮起的距离'),
      p('tilt', '倾角', 0, 0.5, 0.005, 0.14, '漂入时字的倾角，弧度'),
      p('blur', '虚焦', 0, 20, 0.5, 6, '漂入起点的模糊半径'),
    ],
    pose(ctx: GlyphContext): GlyphPose {
      const drift = tune(ctx, 'drift', 0.62);
      const lift = tune(ctx, 'lift', 0.16);
      const tilt = tune(ctx, 'tilt', 0.14);
      const blur = tune(ctx, 'blur', 6);
      const p = phase(ctx, 0.46);
      const away = 1 - p;
      return {
        dx: -away * drift,
        dy: away * lift,
        rot: away * tilt,
        scale: 0.99 + 0.01 * p,
        alpha: clamp01(p),
        blur: away * blur,
      };
    },
  },
  {
    id: 'fade-zoom',
    label: '缩浮',
    group: '基础',
    family: '浮入',
    hint: '字从略小处涨到原尺寸，同时轻轻浮起；比「推近」克制，不跑焦',
    enterMs: 440,
    exitMs: 320,
    stagger: 0.46,
    params: [
      p('from', '起始大小', 0.5, 1.05, 0.005, 0.84, '入场第一帧相对最终字号的倍数'),
      p('lift', '浮起距离', 0, 0.6, 0.01, 0.1, '同时从下方浮起的距离'),
      p('blur', '虚焦', 0, 24, 0.5, 8, '入场起点的模糊半径'),
      p('tilt', '倾斜角', 0, 0.3, 0.005, 0.03, '涨大过程中的倾角'),
    ],
    pose(ctx: GlyphContext): GlyphPose {
      const from = tune(ctx, 'from', 0.84);
      const lift = tune(ctx, 'lift', 0.1);
      const blur = tune(ctx, 'blur', 8);
      const tilt = tune(ctx, 'tilt', 0.03);
      const p = phase(ctx, 0.4);
      const away = 1 - p;
      return {
        dx: 0,
        dy: away * lift,
        rot: away * tilt,
        scale: from + (1 - from) * p,
        alpha: clamp01(p),
        blur: away * blur,
      };
    },
  },
  {
    id: 'fade-soft',
    label: '柔雾',
    group: '基础',
    family: '浮入',
    hint: '几乎不位移，全靠虚焦化开再收清；适合安静的段落',
    enterMs: 620,
    exitMs: 420,
    stagger: 0.44,
    params: [
      p('haze', '雾度', 0, 30, 0.5, 18, '入场起点的模糊半径，越大越像从雾里显影'),
      p('rise', '浮起距离', 0, 0.8, 0.01, 0.18, '同时的轻微浮起'),
      p('tilt', '倾斜角', 0, 0.2, 0.005, 0.02, '显影时的倾角'),
    ],
    pose(ctx: GlyphContext): GlyphPose {
      const haze = tune(ctx, 'haze', 18);
      const rise = tune(ctx, 'rise', 0.18);
      const tilt = tune(ctx, 'tilt', 0.02);
      const p = phase(ctx, 0.38);
      const away = 1 - p;
      return {
        dx: 0,
        dy: away * rise,
        rot: away * tilt,
        scale: 0.995 + 0.005 * p,
        alpha: clamp01(p * 1.08),
        blur: away * away * haze,
      };
    },
  },
  {
    id: 'fade-long',
    label: '长浮',
    group: '基础',
    family: '浮入',
    hint: '把「浮入」的行程拉长：几乎一整个字高的位移，慢、稳，句尾还在往上走',
    enterMs: 760,
    exitMs: 480,
    stagger: 0.58,
    params: [
      p('rise', '浮起距离', 0, 2.2, 0.01, 1.15, '从下方浮起的距离，单位字高'),
      p('blur', '虚焦', 0, 20, 0.5, 7, '入场起点的模糊半径'),
      p('tilt', '倾斜角', 0, 0.4, 0.005, 0.07, '浮起时的倾角'),
      p('from', '起始大小', 0.85, 1.05, 0.005, 0.97, '入场第一帧相对最终字号的倍数'),
    ],
    pose(ctx: GlyphContext): GlyphPose {
      const rise = tune(ctx, 'rise', 1.15);
      const blur = tune(ctx, 'blur', 7);
      const tilt = tune(ctx, 'tilt', 0.07);
      const from = tune(ctx, 'from', 0.97);
      const p = phase(ctx, 0.5);
      const away = 1 - p;
      return {
        dx: 0,
        dy: away * rise,
        rot: away * tilt,
        scale: from + (1 - from) * p,
        alpha: clamp01(p),
        blur: away * blur,
      };
    },
  },
  {
    id: 'ink',
    label: '落墨',
    group: '基础',
    family: '落墨',
    hint: '字由虚焦逐渐实写，正在唱的字轻微胀一下；出场反向虚化',
    enterMs: 560,
    exitMs: 380,
    stagger: 0.62,
    params: [
      p('scaleFrom', '起始缩放', 0.5, 1.1, 0.005, 0.9, '入场起点的字号比例，越小越像从远处化开'),
      p('blur', '落墨虚焦', 0, 24, 0.5, 9, '起笔时的模糊半径，越大越像墨未干'),
      p('pulse', '演唱脉动', 0, 0.15, 0.005, 0.035, '正在唱的字额外胀大的比例，0 = 不脉动'),
    ],
    pose(ctx: GlyphContext): GlyphPose {
      const from = tune(ctx, 'scaleFrom', 0.9);
      const blur = tune(ctx, 'blur', 9);
      const pulse = tune(ctx, 'pulse', 0.035);
      const p = phase(ctx, 0.36);
      const away = 1 - p;
      const singing = ctx.sing > 0 && ctx.sing < 1 ? Math.sin(ctx.sing * Math.PI) : 0;
      return {
        dx: 0,
        dy: 0,
        rot: away * -0.06,
        scale: (from + (1 - from) * p) * (1 + singing * pulse),
        alpha: clamp01(p),
        blur: away * blur,
      };
    },
  },
  {
    id: 'slide',
    label: '滑入',
    group: '基础',
    family: '滑入',
    hint: '字从右侧带一点倾斜滑入，出场沿原路退回',
    enterMs: 400,
    exitMs: 300,
    stagger: 0.3,
    params: [
      p('distance', '滑入距离', 0, 2.5, 0.01, 0.9, '横向推进的路程，单位字高'),
      p('drop', '下坠', 0, 0.8, 0.01, 0.16, '入场时自下而上的偏移，0 = 纯水平滑入'),
      p('tilt', '倾斜角', 0, 0.6, 0.005, 0.14, '滑入时的倾角，弧度'),
      p('blur', '虚焦', 0, 16, 0.5, 2, '入场时的模糊半径'),
    ],
    pose(ctx: GlyphContext): GlyphPose {
      const distance = tune(ctx, 'distance', 0.9);
      const drop = tune(ctx, 'drop', 0.16);
      const tilt = tune(ctx, 'tilt', 0.14);
      const blur = tune(ctx, 'blur', 2);
      const p = phase(ctx, 0.24);
      const away = 1 - p;
      return {
        dx: away * distance,
        dy: away * drop,
        rot: away * tilt,
        scale: 1,
        alpha: clamp01(p),
        blur: away * blur,
      };
    },
  },
  {
    /*
     * 滑入家族：同一族都靠「横向/纵向推进」进场，只换方向、速度与倾斜，
     * 排版时整句看起来像一行字被推入，差别在推的方向与力道。
     */
    id: 'slide-left',
    label: '左划',
    group: '基础',
    family: '滑入',
    hint: '字从左侧滑进来；和「滑入」成对，一左一右可以交替用',
    enterMs: 400,
    exitMs: 300,
    stagger: 0.28,
    params: [
      p('distance', '滑入距离', 0, 2.5, 0.01, 0.9, '横向推进的路程，单位字高'),
      p('drop', '下坠', 0, 0.8, 0.01, 0.16, '入场时自下而上的偏移，0 = 纯水平滑入'),
      p('tilt', '倾斜角', 0, 0.6, 0.005, 0.14, '滑入时的倾角，弧度'),
      p('blur', '虚焦', 0, 16, 0.5, 2, '入场时的模糊半径'),
    ],
    pose(ctx: GlyphContext): GlyphPose {
      const distance = tune(ctx, 'distance', 0.9);
      const drop = tune(ctx, 'drop', 0.16);
      const tilt = tune(ctx, 'tilt', 0.14);
      const blur = tune(ctx, 'blur', 2);
      const p = phase(ctx, 0.24);
      const away = 1 - p;
      return {
        dx: -away * distance,
        dy: away * drop,
        rot: -away * tilt,
        scale: 1,
        alpha: clamp01(p),
        blur: away * blur,
      };
    },
  },
  {
    id: 'slide-up',
    label: '上划',
    group: '基础',
    family: '滑入',
    hint: '字从下方直着推上来，不带横向位移；比「浮入」快、比它硬',
    enterMs: 360,
    exitMs: 280,
    stagger: 0.26,
    params: [
      p('distance', '推进距离', 0, 2.2, 0.01, 0.72, '纵向推进的路程，单位字高'),
      p('skew', '横偏', 0, 0.8, 0.01, 0.04, '推进时轻微的横向错开'),
      p('tilt', '倾斜角', 0, 0.4, 0.005, 0.05, '推进时的倾角'),
      p('blur', '虚焦', 0, 16, 0.5, 1.5, '入场时的模糊半径'),
    ],
    pose(ctx: GlyphContext): GlyphPose {
      const distance = tune(ctx, 'distance', 0.72);
      const skew = tune(ctx, 'skew', 0.04);
      const tilt = tune(ctx, 'tilt', 0.05);
      const blur = tune(ctx, 'blur', 1.5);
      const p = phase(ctx, 0.22);
      const away = 1 - p;
      return {
        dx: away * skew,
        dy: away * distance,
        rot: away * tilt,
        scale: 1,
        alpha: clamp01(p),
        blur: away * blur,
      };
    },
  },
  {
    id: 'slide-snap',
    label: '疾滑',
    group: '基础',
    family: '滑入',
    hint: '短距离、极快的推进，几乎像被弹进格子里；适合快歌',
    enterMs: 240,
    exitMs: 200,
    stagger: 0.16,
    params: [
      p('distance', '滑动距离', 0, 1.4, 0.01, 0.34, '横向推进的路程，单位字高'),
      p('tilt', '倾斜角', 0, 0.5, 0.005, 0.1, '推进时的倾角'),
      p('blur', '虚焦', 0, 16, 0.5, 4, '入场时的模糊半径'),
    ],
    pose(ctx: GlyphContext): GlyphPose {
      const distance = tune(ctx, 'distance', 0.34);
      const tilt = tune(ctx, 'tilt', 0.1);
      const blur = tune(ctx, 'blur', 4);
      const p = phase(ctx, 0.12);
      const away = 1 - p;
      return {
        dx: away * distance,
        dy: away * 0.05,
        rot: away * tilt,
        scale: 1 + away * 0.04,
        alpha: clamp01(p),
        blur: away * blur,
      };
    },
  },
  {
    id: 'slide-drag',
    label: '拖入',
    group: '基础',
    family: '滑入',
    hint: '长距离慢推，字一路被拖进来；句尾还在往左走',
    enterMs: 680,
    exitMs: 420,
    stagger: 0.42,
    params: [
      p('distance', '拖动距离', 0, 3.2, 0.01, 1.7, '横向推进的路程，单位字高'),
      p('drop', '下坠', 0, 0.8, 0.01, 0.1, '入场时自下而上的偏移'),
      p('tilt', '倾斜角', 0, 0.6, 0.005, 0.18, '拖动时的倾角，越大越像被拽着'),
      p('blur', '虚焦', 0, 20, 0.5, 8, '入场起点的模糊半径'),
    ],
    pose(ctx: GlyphContext): GlyphPose {
      const distance = tune(ctx, 'distance', 1.7);
      const drop = tune(ctx, 'drop', 0.1);
      const tilt = tune(ctx, 'tilt', 0.18);
      const blur = tune(ctx, 'blur', 8);
      const p = phase(ctx, 0.36);
      const away = 1 - p;
      return {
        dx: away * distance,
        dy: away * drop,
        rot: away * tilt,
        scale: 0.96 + 0.04 * p,
        alpha: clamp01(p),
        blur: away * blur,
      };
    },
  },
  {
    id: 'slide-tilt',
    label: '甩入',
    group: '基础',
    family: '滑入',
    hint: '斜着甩进来，入位时把倾角甩平；字越多越像一串被泼上台',
    enterMs: 460,
    exitMs: 320,
    stagger: 0.2,
    params: [
      p('distance', '甩出距离', 0, 2.6, 0.01, 1.05, '横向推进的路程，单位字高'),
      p('swoop', '下压', 0, 1, 0.01, 0.3, '进场时从上方压下来的比例'),
      p('tilt', '甩角', 0, 1.2, 0.01, 0.42, '进场时的倾角，弧度'),
      p('blur', '虚焦', 0, 20, 0.5, 5, '入场起点的模糊半径'),
    ],
    pose(ctx: GlyphContext): GlyphPose {
      const distance = tune(ctx, 'distance', 1.05);
      const swoop = tune(ctx, 'swoop', 0.3);
      const tilt = tune(ctx, 'tilt', 0.42);
      const blur = tune(ctx, 'blur', 5);
      const p = phase(ctx, 0.18);
      const away = 1 - p;
      return {
        dx: away * distance,
        dy: -away * swoop,
        rot: away * tilt,
        scale: 1,
        alpha: clamp01(p),
        blur: away * blur,
      };
    },
  },
  {
    id: 'breathe',
    label: '呼吸',
    group: '基础',
    family: '呼吸',
    hint: '字在原地极缓地上下浮动，入场放大落定、出场收紧退回',
    enterMs: 620,
    exitMs: 420,
    stagger: 0.22,
    params: [
      p('float', '浮动幅度', 0, 0.1, 0.002, 0.02, '停留时上下浮动的幅度，单位字高'),
      p('speed', '浮动速度', 0.2, 4, 0.05, 1, '浮动的快慢倍数'),
      p('scaleFrom', '起始缩放', 0.6, 1.2, 0.005, 0.965, '入场起点的字号比例'),
      p('blur', '虚焦', 0, 20, 0.5, 7, '入场与出场时的模糊半径'),
    ],
    pose(ctx: GlyphContext): GlyphPose {
      const float = tune(ctx, 'float', 0.02);
      const speed = tune(ctx, 'speed', 1);
      const from = tune(ctx, 'scaleFrom', 0.965);
      const blur = tune(ctx, 'blur', 7);
      const p = phase(ctx, 0.18);
      const away = 1 - p;
      const wave = ctx.reduced ? 0 : Math.sin(ctx.ms * 0.0015 * speed + ctx.index * 0.5) * float;
      const sway = ctx.reduced ? 0 : Math.sin(ctx.ms * 0.0011 * speed + ctx.index * 0.7) * float * 0.6;
      return {
        dx: 0,
        dy: wave + away * 0.26,
        rot: sway + away * 0.04,
        scale: from + (1 - from) * p,
        alpha: clamp01(p),
        blur: away * blur,
      };
    },
  },

  /* ── 缩放系：只动尺度、用焦距做远近 ── */
  {
    id: 'zoom-in',
    label: '推近',
    group: '缩放',
    family: '推近',
    hint: '字从远处浮到眼前，由虚转实；出场沿原路缩回远处',
    enterMs: 380,
    exitMs: 300,
    stagger: 0.3,
    params: [
      p('scaleFrom', '起点缩放', 0.2, 1, 0.01, 0.58, '入场起点的字号比例，越小越远'),
      p('blur', '远景虚焦', 0, 20, 0.5, 7, '起点处的模糊半径'),
      p('lift', '抬升', 0, 0.8, 0.01, 0.18, '入场时自下而上的位移'),
    ],
    pose(ctx: GlyphContext): GlyphPose {
      const from = tune(ctx, 'scaleFrom', 0.58);
      const blur = tune(ctx, 'blur', 7);
      const lift = tune(ctx, 'lift', 0.18);
      const p = phase(ctx, 0.3);
      const away = 1 - p;
      return {
        dx: 0,
        dy: away * lift,
        rot: away * 0.03,
        scale: from + (1 - from) * p,
        alpha: clamp01(p),
        blur: away * blur,
      };
    },
  },
  {
    id: 'zoom-out',
    label: '拉远',
    group: '缩放',
    family: '拉远',
    hint: '字从贴着镜头退到焦平面，出场反向朝镜头胀回来',
    enterMs: 420,
    exitMs: 320,
    stagger: 0.28,
    params: [
      p('scaleFrom', '起点缩放', 1, 3, 0.01, 1.55, '入场起点的字号比例，越大越贴脸'),
      p('blur', '近景虚焦', 0, 24, 0.5, 10, '起点处的模糊半径'),
      p('tilt', '倾斜角', 0, 0.4, 0.005, 0.04, '退远时的倾角，弧度'),
    ],
    pose(ctx: GlyphContext): GlyphPose {
      const from = tune(ctx, 'scaleFrom', 1.55);
      const blur = tune(ctx, 'blur', 10);
      const tilt = tune(ctx, 'tilt', 0.04);
      const p = phase(ctx, 0.28);
      const away = 1 - p;
      return {
        dx: 0,
        dy: away * -0.1,
        rot: away * -tilt,
        scale: from - (from - 1) * p,
        alpha: clamp01(p),
        blur: away * blur,
      };
    },
  },
  {
    id: 'zoom-pop',
    label: '弹',
    group: '缩放',
    family: '弹',
    hint: '字从缩小状态弹起来，冲过头再落定；出场按原路缩回、同样过冲',
    enterMs: 300,
    exitMs: 240,
    stagger: 0.34,
    // 过冲交给曲线（默认 y2 = 1.56，约冲 10%），入场出场同一套，反向才对得上。
    curve: { enter: CUBIC_BACK_OUT, exit: CUBIC_BACK_OUT },
    params: [
      p('scaleFrom', '起点缩放', 0.3, 1, 0.01, 0.62, '入场起点的字号比例'),
      p('kick', '弹起幅度', 0, 2, 0.01, 0.55, '过冲段额外放大的比例，0 = 只靠曲线'),
      p('blur', '虚焦', 0, 16, 0.5, 4, '入场起点的模糊半径'),
    ],
    pose(ctx: GlyphContext): GlyphPose {
      const from = tune(ctx, 'scaleFrom', 0.62);
      const kick = tune(ctx, 'kick', 0.55);
      const blur = tune(ctx, 'blur', 4);
      const p = phase(ctx, 0.26);
      const away = 1 - p;
      // 曲线峰值 > 1（出场时 < 0），这一套要保留过冲，不能 clamp。
      const overshoot = Math.max(0, p - 1);
      return {
        dx: 0,
        dy: away * 0.12,
        rot: away * 0.05,
        scale: from + (1 - from) * p + overshoot * kick,
        alpha: clamp01(p),
        blur: Math.max(0, away * blur),
      };
    },
  },

  /* ── 拼合系：Tempera 逐字入场的七种风格 ── */
  {
    id: 'flow-slide',
    label: '直入',
    group: '拼合',
    family: '拼合',
    hint: '拼合的默认入场：每个字沿自己的扇角直接推进到位，带一点旋转',
    enterMs: 420,
    exitMs: 300,
    stagger: 0.42,
    params: [
      p('distance', '推进距离', 0, 3, 0.01, TRAVEL, '从起点走到位的路程，单位字高'),
      p('fan', '扇角', 0, 1.2, 0.01, 0.34, '每个字来向的随机张角，整句像一把打开的扇'),
      p('tilt', '旋转系数', 0, 2.5, 0.05, 1, '沿途翻转的比例'),
      p('skew', '下压', 0, 1, 0.01, 0.28, '整体向下偏的量，让字更像从上方推进'),
    ],
    pose(ctx: GlyphContext): GlyphPose {
      const distance = tune(ctx, 'distance', TRAVEL);
      const fan = tune(ctx, 'fan', 0.34);
      const tilt = tune(ctx, 'tilt', 1);
      const skew = tune(ctx, 'skew', 0.28);
      const p = phase(ctx, 0.34);
      const travel = 1 - p;
      // Tempera 的 slide 用 shot 的扇形向量：每个字角度略有不同，整句像一把打开的扇。
      const angle = (noise(ctx.index, ctx.count, 2) * 2 - 1) * fan;
      const dx = Math.cos(angle);
      const dy = Math.sin(angle) + skew;
      const length = Math.hypot(dx, dy) || 1;
      return {
        dx: (dx / length) * distance * travel,
        dy: (dy / length) * distance * travel,
        rot: spin(ctx.index, ctx.count) * tilt * travel,
        scale: 1,
        alpha: clamp01(p),
        blur: 0,
      };
    },
  },
  {
    id: 'flow-left',
    label: '左侧',
    group: '拼合',
    family: '拼合',
    hint: '拼合的方向变体：字从左侧略偏下推入，出场原路退回',
    enterMs: 460,
    exitMs: 320,
    stagger: 0.48,
    params: directionalParams(),
    pose(ctx: GlyphContext): GlyphPose {
      return fromLeft(ctx, 1 - phase(ctx, 0.36));
    },
  },
  {
    id: 'flow-right',
    label: '右侧',
    group: '拼合',
    family: '拼合',
    hint: '拼合的方向变体：字从右侧略偏上推入，出场原路退回',
    enterMs: 460,
    exitMs: 320,
    stagger: 0.48,
    params: directionalParams(),
    pose(ctx: GlyphContext): GlyphPose {
      return fromRight(ctx, 1 - phase(ctx, 0.36));
    },
  },
  {
    id: 'flow-above',
    label: '自上',
    group: '拼合',
    family: '拼合',
    hint: '拼合的方向变体：字从上方略偏右压下，出场原路退回',
    enterMs: 480,
    exitMs: 330,
    stagger: 0.44,
    params: directionalParams(),
    pose(ctx: GlyphContext): GlyphPose {
      return fromAbove(ctx, 1 - phase(ctx, 0.34));
    },
  },
  {
    id: 'flow-below',
    label: '自下',
    group: '拼合',
    family: '拼合',
    hint: '拼合的方向变体：字从下方略偏左推起，出场原路退回',
    enterMs: 480,
    exitMs: 330,
    stagger: 0.44,
    params: directionalParams(),
    pose(ctx: GlyphContext): GlyphPose {
      return fromBelow(ctx, 1 - phase(ctx, 0.34));
    },
  },
  {
    id: 'flow-swing',
    label: '摆入',
    group: '拼合',
    family: '拼合',
    hint: '拼合里旋转最强的一种：字沿自己的来向只走一段，靠摆动把角度摔正；出场原样摆回去',
    enterMs: 520,
    exitMs: 360,
    stagger: 0.5,
    params: [
      p('distance', '推进距离', 0, 2.5, 0.01, TRAVEL * 0.6, '只走这段路程，剩下的靠摆动'),
      p('swing', '甩摆角度', 0, 3, 0.05, 0.95, '额外甩出去的角度，弧度；越大越像被甩正'),
      p('tilt', '旋转系数', 0, 2.5, 0.05, 1, '固有倾角参与的比例'),
      p('spread', '来向张角', 0, 1.2, 0.01, 0.5, '每个字来向的随机张角'),
    ],
    pose(ctx: GlyphContext): GlyphPose {
      const distance = tune(ctx, 'distance', TRAVEL * 0.6);
      const swing = tune(ctx, 'swing', 0.95);
      const tilt = tune(ctx, 'tilt', 1);
      const spread = tune(ctx, 'spread', 0.5);
      const p = phase(ctx, 0.38);
      const travel = 1 - p;
      const angle = (noise(ctx.index, ctx.count, 3) * 2 - 1) * spread;
      const own = spin(ctx.index, ctx.count);
      return {
        dx: Math.cos(angle) * distance * travel,
        dy: Math.sin(angle) * distance * travel,
        rot: (own * tilt + Math.sign(own || 1) * swing) * travel,
        scale: 1,
        alpha: clamp01(p),
        blur: 0,
      };
    },
  },
  {
    id: 'flow-stamp',
    label: '砸落',
    group: '拼合',
    family: '拼合',
    hint: '拼合里唯一原地入场的一种：字从放大状态砸到原位，只用旋转与缩放说话；出场原样胀回去',
    enterMs: 380,
    exitMs: 260,
    stagger: 0.38,
    params: [
      p('punch', '砸落倍率', 0, 2, 0.01, 0.7, '起点比原字大多少倍，越大越重'),
      p('tilt', '旋转系数', 0, 2, 0.05, 0.6, '砸落时固有倾角参与的比例'),
      p('blur', '虚焦', 0, 20, 0.5, 0, '砸落起点的模糊半径，0 = 全程实心'),
    ],
    pose(ctx: GlyphContext): GlyphPose {
      const punch = tune(ctx, 'punch', 0.7);
      const tilt = tune(ctx, 'tilt', 0.6);
      const blur = tune(ctx, 'blur', 0);
      const p = phase(ctx, 0.3);
      const travel = 1 - p;
      return {
        dx: 0,
        dy: 0,
        rot: spin(ctx.index, ctx.count) * tilt * travel,
        scale: 1 + travel * punch,
        alpha: clamp01(p),
        blur: travel * blur,
      };
    },
  },
  /* ── 退场组：单独一排池子，出场时按字随机抽一个 ── */
  {
    id: 'out-fade',
    label: '淡出',
    group: '退场',
    family: '淡出',
    stage: 'exit',
    hint: '字往下轻轻沉一点、同时虚掉，最安静的退场',
    enterMs: 420,
    exitMs: 360,
    stagger: 0,
    params: [
      p('sink', '下沉', 0, 1.2, 0.01, 0.3, '退场时向下沉的距离，单位字高'),
      p('blur', '虚焦', 0, 24, 0.5, 8, '退场时的模糊半径，0 = 清晰着消失'),
      p('tilt', '倾斜角', 0, 0.3, 0.005, 0.02, '退场时字的倾角，弧度'),
    ],
    pose(ctx: GlyphContext): GlyphPose {
      const sink = tune(ctx, 'sink', 0.3);
      const blur = tune(ctx, 'blur', 8);
      const tilt = tune(ctx, 'tilt', 0.02);
      const away = phaseOut(ctx, 0.3);
      return {
        dx: 0,
        dy: away * sink,
        rot: away * tilt,
        scale: 1 - away * 0.04,
        alpha: clamp01(1 - away),
        blur: away * blur,
      };
    },
  },
  {
    id: 'out-lift',
    label: '飘散',
    group: '退场',
    family: '飘散',
    stage: 'exit',
    hint: '字向上飘走，略微放大后化掉，像被风带走',
    enterMs: 420,
    exitMs: 420,
    stagger: 0,
    params: [
      p('lift', '上浮', 0, 1.6, 0.01, 0.55, '退场时向上飘的距离，单位字高'),
      p('blur', '虚焦', 0, 28, 0.5, 12, '退场时的模糊半径'),
      p('sway', '横向摆幅', 0, 0.8, 0.01, 0.18, '每个字左右散开的幅度'),
    ],
    pose(ctx: GlyphContext): GlyphPose {
      const lift = tune(ctx, 'lift', 0.55);
      const blur = tune(ctx, 'blur', 12);
      const sway = tune(ctx, 'sway', 0.18);
      const away = phaseOut(ctx, 0.26);
      const drift = (noise(ctx.index, ctx.count, 5) * 2 - 1) * sway;
      return {
        dx: drift * away,
        dy: -away * lift,
        rot: away * drift * 0.5,
        scale: 1 + away * 0.06,
        alpha: clamp01(1 - away),
        blur: away * blur,
      };
    },
  },
  {
    id: 'out-sink',
    label: '沉底',
    group: '退场',
    family: '沉底',
    stage: 'exit',
    hint: '字往下沉并缩小，像落到水底',
    enterMs: 420,
    exitMs: 460,
    stagger: 0,
    params: [
      p('sink', '下沉', 0, 1.6, 0.01, 0.5, '退场时下沉的距离，单位字高'),
      p('scaleTo', '缩到', 0.1, 1, 0.01, 0.55, '退场终点保留的字号比例'),
      p('blur', '虚焦', 0, 24, 0.5, 9, '退场时的模糊半径'),
    ],
    pose(ctx: GlyphContext): GlyphPose {
      const sink = tune(ctx, 'sink', 0.5);
      const to = tune(ctx, 'scaleTo', 0.55);
      const blur = tune(ctx, 'blur', 9);
      const away = phaseOut(ctx, 0.22);
      return {
        dx: 0,
        dy: away * sink,
        rot: 0,
        scale: 1 - (1 - to) * away,
        alpha: clamp01(1 - away),
        blur: away * blur,
      };
    },
  },
  {
    id: 'out-fly',
    label: '飞出',
    group: '退场',
    family: '飞出',
    stage: 'exit',
    hint: '字带倾斜向右滑出画面，最快的一种',
    enterMs: 420,
    exitMs: 320,
    stagger: 0,
    params: [
      p('distance', '飞出距离', 0, 3, 0.01, 1.4, '退场时横向飞出的距离，单位字高'),
      p('drop', '下沉', 0, 0.8, 0.01, 0.08, '飞出的同时向下掉的量'),
      p('tilt', '倾斜角', 0, 0.8, 0.005, 0.2, '飞出时的倾角，弧度'),
      p('blur', '虚焦', 0, 20, 0.5, 4, '飞出时的模糊半径'),
    ],
    pose(ctx: GlyphContext): GlyphPose {
      const distance = tune(ctx, 'distance', 1.4);
      const drop = tune(ctx, 'drop', 0.08);
      const tilt = tune(ctx, 'tilt', 0.2);
      const blur = tune(ctx, 'blur', 4);
      const away = phaseOut(ctx, 0.18);
      return {
        dx: away * distance,
        dy: away * drop,
        rot: away * tilt,
        scale: 1,
        alpha: clamp01(1 - away),
        blur: away * blur,
      };
    },
  },
  {
    id: 'out-blow',
    label: '炸开',
    group: '退场',
    family: '炸开',
    stage: 'exit',
    hint: '字猛地放大、虚焦后消失，最重的一种',
    enterMs: 420,
    exitMs: 300,
    stagger: 0,
    params: [
      p('grow', '放大倍率', 0, 2, 0.01, 0.9, '退场时额外放大的比例，越大越像炸开'),
      p('blur', '虚焦', 0, 32, 0.5, 16, '退场时的模糊半径'),
      p('tilt', '倾斜角', 0, 0.5, 0.005, 0.06, '炸开时的倾角，弧度'),
    ],
    pose(ctx: GlyphContext): GlyphPose {
      const grow = tune(ctx, 'grow', 0.9);
      const blur = tune(ctx, 'blur', 16);
      const tilt = tune(ctx, 'tilt', 0.06);
      const away = phaseOut(ctx, 0.14);
      return {
        dx: 0,
        dy: -away * 0.16,
        rot: away * tilt * (noise(ctx.index, ctx.count, 7) * 2 - 1),
        scale: 1 + away * grow,
        alpha: clamp01(1 - away),
        blur: away * blur,
      };
    },
  },
  {
    id: 'out-swirl',
    label: '旋出',
    group: '退场',
    family: '旋出',
    stage: 'exit',
    hint: '字边转边缩着退走，像被卷进漩涡',
    enterMs: 420,
    exitMs: 480,
    stagger: 0,
    params: [
      p('twist', '旋转量', 0, 3.2, 0.05, 1.3, '退场时累计转过的角度，弧度'),
      p('scaleTo', '缩到', 0.1, 1, 0.01, 0.35, '退场终点保留的字号比例'),
      p('blur', '虚焦', 0, 24, 0.5, 8, '退场时的模糊半径'),
    ],
    pose(ctx: GlyphContext): GlyphPose {
      const twist = tune(ctx, 'twist', 1.3);
      const to = tune(ctx, 'scaleTo', 0.35);
      const blur = tune(ctx, 'blur', 8);
      const away = phaseOut(ctx, 0.2);
      const dir = Math.sign(spin(ctx.index, ctx.count) || 1);
      return {
        dx: 0,
        dy: 0,
        rot: away * twist * dir,
        scale: 1 - (1 - to) * away,
        alpha: clamp01(1 - away),
        blur: away * blur,
      };
    },
  },
  {
    id: 'out-shut',
    label: '收束',
    group: '退场',
    family: '收束',
    stage: 'exit',
    hint: '字向内收紧成一点再消失，最克制的收尾',
    enterMs: 420,
    exitMs: 360,
    stagger: 0,
    params: [
      p('scaleTo', '缩到', 0, 1, 0.01, 0.2, '退场终点保留的字号比例，0 = 收成一点'),
      p('twist', '旋转量', 0, 2, 0.05, 0.4, '收束时反向拧的角度，弧度'),
      p('blur', '虚焦', 0, 20, 0.5, 3, '退场时的模糊半径'),
    ],
    pose(ctx: GlyphContext): GlyphPose {
      const to = tune(ctx, 'scaleTo', 0.2);
      const twist = tune(ctx, 'twist', 0.4);
      const blur = tune(ctx, 'blur', 3);
      const away = phaseOut(ctx, 0.24);
      return {
        dx: 0,
        dy: 0,
        rot: -away * twist,
        scale: 1 - (1 - to) * away,
        alpha: clamp01(1 - away),
        blur: away * blur,
      };
    },
  },
];

export const DEFAULT_TEXT_PRESET_ID = 'fade';

export function textPresetById(id: string): TextPreset {
  return TEXT_PRESETS.find((preset) => preset.id === id) ?? TEXT_PRESETS[0];
}

/** 预设按 group 归堆，保持数组顺序；面板据此分组渲染。 */
export function textPresetGroups(): Array<{ group: string; presets: TextPreset[] }> {
  const groups: Array<{ group: string; presets: TextPreset[] }> = [];
  for (const preset of TEXT_PRESETS) {
    const last = groups[groups.length - 1];
    if (last && last.group === preset.group) last.presets.push(preset);
    else groups.push({ group: preset.group, presets: [preset] });
  }
  return groups;
}
