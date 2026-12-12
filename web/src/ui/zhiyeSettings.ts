/**
 * 「零散」的设置模型。
 *
 * 这一版把所有可调项都摊开：运镜（跟随幅度、换句时长、贝塞尔控制点）、
 * 散字（密度、寿命、漂移、自转）、排版（字号、景深）。
 *
 * 舞台每帧直接读活的设置对象（previewZhiyeSettings 会替换它），
 * 所以拖滑杆时正在播的画面与面板里的预览都会立刻变，不用重建场景。
 * 新参数照这里加字段 + ZHIYE_RANGES 添一行即可，面板按表自动生成。
 */

/** 零散的底色从哪来：封面、自动渐变，或者手选的单色。 */
export type ZhiyeBgMode = 'cover' | 'auto' | 'custom' | 'white' | 'black';

/** 文字颜色从哪来：和文闪同一套口径。 */
export type ZhiyeTextMode = 'cover' | 'custom' | 'complement';
export const ZHIYE_TEXT_MODES: Array<[ZhiyeTextMode, string, string]> = [
  ['cover', '跟随封面', '直接拿封面的主色当字色，压暗/提亮到能看清为止'],
  ['custom', '自定义', '用下面这个颜色写字'],
  ['complement', '互补色', '封面主色在色轮上转 180°，压在纸面上最跳'],
];

export interface ZhiyeSettings {
  /** 镜头跟随当前字的横向幅度（占整句宽度的比例）。 */
  followAmp: number;
  /** 空镜漂移幅度（0–1）：一句唱完之后镜头自己慢慢走，不停死。 */
  idleDrift: number;
  /** 手持晃动幅度（0–1）：像有人端着镜头，柔和地随机摇；0 是完全固定的机位。 */
  camSway: number;
  /** 手持晃动节奏（0–1）：低频呼吸式 → 稍快的手抖。 */
  camSwaySpeed: number;
  /** 换句时镜头走完的时长（毫秒）。 */
  cameraMoveMs: number;
  /** 镜头远近倍率：越大镜头越贴到字上（默认比 1 稍近一点）。 */
  cameraZoom: number;
  /** 换句曲线的四个控制点（CSS cubic-bezier 语义，x 单调、y 可过冲）。 */
  curveX1: number;
  curveY1: number;
  curveX2: number;
  curveY2: number;
  /** 每个网格点放几个散字（密度）。 */
  density: number;
  /** 散字寿命基准（秒），实际值在此上下浮动。 */
  lifeSec: number;
  /** 漂移幅度倍率。 */
  driftScale: number;
  /** 自转幅度倍率。 */
  spinScale: number;
  /** 座位字号倍率。 */
  sizeScale: number;
  /** 景深倍率：每句落在纸上的前后距离。 */
  depthScale: number;
  /** 落座时每颗字自己的倾角幅度（度）：0 就是排得笔直的一行。 */
  seatTilt: number;
  /** 整句相对水平线的倾角（度）：负值往左下压，正值往右上抬。 */
  lineTilt: number;
  /** 整句绕视线的滚转幅度（度）：句子像被人斜着贴在纸上，有 roll 轴。 */
  rollRange: number;
  /** 镜头跟转比例（0–1）：1 是镜头完全跟着句子滚，字看上去仍是水平的。 */
  rollFollow: number;
  /** 底色来源。 */
  bgMode: ZhiyeBgMode;
  /** 自定义底色（bgMode 为 custom 时生效）。 */
  bgColor: string;
  /** 文字颜色来源。 */
  textMode: ZhiyeTextMode;
  /** 自定义字色（textMode 为 custom 时生效）。 */
  textColor: string;
  /** 重点词的着色浓度（0–1）：0 全部用墨色，1 完全用封面色。 */
  /** 唱完之后这么久还没有下一句，句子就自己慢慢散开淡掉（毫秒）。 */
  idleDisperseMs: number;
  /** 错帧时长（毫秒）：下一句开唱前多久镜头就开始叠进来。 */
  cameraLead: number;
  /** 全部字都带辉光：不只是重点词，整句每颗字都有一圈同色光晕。 */
  glowAll: boolean;
  /** 叠印：唱过的句子散完后在座位留一层淡墨，越唱越厚。 */
  overprint: boolean;
  /** 牵丝：上一句最后一字到这一句第一字，一笔连过去。 */
  thread: boolean;
  /** 呼吸：跟句子开唱呼一口气、再慢慢吐掉的极缓镜头起伏。 */
  breath: boolean;
  /** 墨晕：重点词落座时先晕开一圈淡墨再收回。 */
  inkBloom: boolean;
  /** 飞白：句子散开时，字后面拖几颗墨点。 */
  trail: boolean;
  /** 纸面强度（0–1）：叠印 / 牵丝 / 墨晕 / 飞白 / 呼吸的统一浓度。 */
  paperStrength: number;
  /** 页码：间奏超过 4 秒时，右下角出现一句「第 n 句 / 共 m 句」。 */
  pageNumber: boolean;
}

export const ZHIYE_DEFAULTS: ZhiyeSettings = {
  followAmp: 0.34,
  idleDrift: 0.55,
  camSway: 0.32,
  camSwaySpeed: 0.3,
  cameraMoveMs: 1000,
  cameraZoom: 1.32,
  curveX1: 0.42,
  curveY1: 0,
  curveX2: 0.22,
  curveY2: 1,
  density: 2,
  lifeSec: 12,
  driftScale: 1,
  spinScale: 1,
  sizeScale: 1,
  depthScale: 1,
  seatTilt: 7,
  lineTilt: 0,
  rollRange: 16,
  rollFollow: 1,
  bgMode: 'cover',
  bgColor: '#f6f0e4',
  textMode: 'cover',
  textColor: '#2b2620',
  idleDisperseMs: 3200,
  cameraLead: 620,
  glowAll: false,
  overprint: true,
  thread: true,
  breath: true,
  inkBloom: true,
  trail: true,
  paperStrength: 1,
  pageNumber: true,
};

export type ZhiyeRangeKey =
  | 'paperStrength'
  | 'followAmp'
  | 'idleDrift'
  | 'camSway'
  | 'camSwaySpeed'
  | 'cameraMoveMs'
  | 'cameraZoom'
  | 'curveX1'
  | 'curveY1'
  | 'curveX2'
  | 'curveY2'
  | 'density'
  | 'lifeSec'
  | 'driftScale'
  | 'spinScale'
  | 'sizeScale'
  | 'depthScale'
  | 'seatTilt'
  | 'lineTilt'
  | 'rollRange'
  | 'rollFollow'
  | 'idleDisperseMs'
  | 'cameraLead';

/** [键, 名称, 最小, 最大, 步长, 说明] */
export const ZHIYE_RANGES: Array<[ZhiyeRangeKey, string, number, number, number, string]> = [
  ['paperStrength', '纸面强度', 0, 1, 0.02, '叠印、牵丝、墨晕、飞白、呼吸的统一浓度；0 等于全关，1 是设计值'],

  ['followAmp', '跟随幅度', 0, 0.6, 0.01, '镜头跟着当前唱到的字往右挪的幅度；0 就是到位后锁在句子中心'],
  ['cameraMoveMs', '换句时长', 400, 2400, 20, '换到下一句时镜头走完这段路要多久；越长越慢、越不着痕迹'],
  ['cameraZoom', '镜头远近', 0.8, 2.4, 0.02, '越大镜头离字越近、字越大；长句会自动收字，不会切掉两头'],
  ['cameraLead', '错帧时长', 0, 1200, 20, '下一句开唱前多久镜头就开始叠进来；与上一段重叠，连着切句也不会停一下'],
  ['curveX1', '曲线 X1', 0, 1, 0.01, '贝塞尔第一个控制点的横向位置；越小越晚加速'],
  ['curveY1', '曲线 Y1', -0.4, 1.2, 0.01, '贝塞尔第一个控制点的纵向位置；小于 0 会先往回缩一点'],
  ['curveX2', '曲线 X2', 0, 1, 0.01, '第二个控制点的横向位置；越大收得越晚'],
  ['curveY2', '曲线 Y2', 0, 1.4, 0.01, '第二个控制点的纵向位置；大于 1 会轻微过冲'],
  ['density', '散字密度', 1, 3, 1, '每个网格点放几个字；改完会在下一帧重建整张纸'],
  ['lifeSec', '散字寿命', 4, 30, 1, '一个散字从出现到淡出重生的基准时间（秒）'],
  ['camSway', '镜头晃动', 0, 1, 0.02, '手持感：镜头柔和地随机摇，0 是完全固定的机位'],
  ['camSwaySpeed', '晃动节奏', 0, 1, 0.02, '低频呼吸式的缓慢漂移 → 稍快的手持抖动'],
  ['driftScale', '漂移幅度', 0, 2, 0.01, '散字在纸上缓慢游走的幅度'],
  ['spinScale', '自转幅度', 0, 2, 0.01, '散字自己慢慢转动的幅度；0 就完全摆正'],
  ['sizeScale', '座位字号', 0.7, 1.5, 0.01, '拼成整句时的字号倍率，长句仍会自动收字'],
  ['depthScale', '景深', 0.4, 1.6, 0.01, '每句落在纸上的前后纵深；越大越有前后层次'],
  ['seatTilt', '落座倾角', 0, 24, 1, '每颗字落座时自己的倾斜幅度（度）；0 是一行笔直的正楷'],
  ['lineTilt', '整句倾角', -14, 14, 0.5, '整句相对水平线倾斜多少度（度）；像手写时纸歪了一点'],
  ['rollRange', '滚转幅度', 0, 45, 1, '整句绕视线的 roll 角度；每句随机正负，句子会斜着浮在纸上'],
  ['rollFollow', '镜头跟转', 0, 1, 0.05, '周围字堆跟着句子滚转的比例；句子本身始终按滚转幅度倾斜，字保持水平'],
  ['idleDisperseMs', '自散等待', 600, 12000, 200, '唱完最后一句之后这么久还没有下一句，句子就自己慢慢散开、淡掉'],
];

export const ZHIYE_SETTINGS_KEY = 'zilux2.zhiye.settings';
export const ZHIYE_SETTINGS_EVENT = 'zilux2:zhiye-settings';

/** 面板打开期间改的是草稿：换掉活对象，画面立刻跟着变，取消就还原。 */
let live: ZhiyeSettings | null = null;

export function normalizeZhiyeSettings(input: Partial<ZhiyeSettings> | null | undefined): ZhiyeSettings {
  const number = (value: unknown, fallback: number, min: number, max: number): number => {
    const n = Number(value);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
  };
  return {
    followAmp: number(input?.followAmp, ZHIYE_DEFAULTS.followAmp, 0, 0.6),
    idleDrift: number(input?.idleDrift, ZHIYE_DEFAULTS.idleDrift, 0, 1),
    camSway: number(input?.camSway, ZHIYE_DEFAULTS.camSway, 0, 1),
    camSwaySpeed: number(input?.camSwaySpeed, ZHIYE_DEFAULTS.camSwaySpeed, 0, 1),
    cameraMoveMs: number(input?.cameraMoveMs, ZHIYE_DEFAULTS.cameraMoveMs, 400, 2400),
    cameraZoom: number(input?.cameraZoom, ZHIYE_DEFAULTS.cameraZoom, 0.8, 2.4),
    curveX1: number(input?.curveX1, ZHIYE_DEFAULTS.curveX1, 0, 1),
    curveY1: number(input?.curveY1, ZHIYE_DEFAULTS.curveY1, -0.4, 1.2),
    curveX2: number(input?.curveX2, ZHIYE_DEFAULTS.curveX2, 0, 1),
    curveY2: number(input?.curveY2, ZHIYE_DEFAULTS.curveY2, 0, 1.4),
    density: Math.round(number(input?.density, ZHIYE_DEFAULTS.density, 1, 3)),
    lifeSec: number(input?.lifeSec, ZHIYE_DEFAULTS.lifeSec, 4, 30),
    driftScale: number(input?.driftScale, ZHIYE_DEFAULTS.driftScale, 0, 2),
    spinScale: number(input?.spinScale, ZHIYE_DEFAULTS.spinScale, 0, 2),
    sizeScale: number(input?.sizeScale, ZHIYE_DEFAULTS.sizeScale, 0.7, 1.5),
    depthScale: number(input?.depthScale, ZHIYE_DEFAULTS.depthScale, 0.4, 1.6),
    seatTilt: number(input?.seatTilt, ZHIYE_DEFAULTS.seatTilt, 0, 24),
    lineTilt: number(input?.lineTilt, ZHIYE_DEFAULTS.lineTilt, -14, 14),
    rollRange: number(input?.rollRange, ZHIYE_DEFAULTS.rollRange, 0, 45),
    rollFollow: number(input?.rollFollow, ZHIYE_DEFAULTS.rollFollow, 0, 1),
    bgMode: (['cover', 'auto', 'custom', 'white', 'black'] as const).includes(input?.bgMode as never)
      ? (input?.bgMode as ZhiyeBgMode)
      : ZHIYE_DEFAULTS.bgMode,
    bgColor: /^#[0-9a-fA-F]{6}$/.test(String(input?.bgColor ?? ''))
      ? String(input?.bgColor).toLowerCase()
      : ZHIYE_DEFAULTS.bgColor,
    textMode: (['cover', 'custom', 'complement'] as const).includes(input?.textMode as never)
      ? (input?.textMode as ZhiyeTextMode)
      : ZHIYE_DEFAULTS.textMode,
    textColor: /^#[0-9a-fA-F]{6}$/.test(String(input?.textColor ?? ''))
      ? String(input?.textColor).toLowerCase()
      : ZHIYE_DEFAULTS.textColor,
    idleDisperseMs: number(input?.idleDisperseMs, ZHIYE_DEFAULTS.idleDisperseMs, 600, 12000),
    cameraLead: number(input?.cameraLead, ZHIYE_DEFAULTS.cameraLead, 0, 1200),
    glowAll: input?.glowAll === true,
    // 纸面四件事默认全开：关掉任何一项都只是「少一点味道」，不会出问题。
    overprint: input?.overprint !== false,
    thread: input?.thread !== false,
    breath: input?.breath !== false,
    inkBloom: input?.inkBloom !== false,
    trail: input?.trail !== false,
    paperStrength: number(input?.paperStrength, ZHIYE_DEFAULTS.paperStrength, 0, 1),
    pageNumber: input?.pageNumber !== false,
  };
}

export function zhiyeSettings(): ZhiyeSettings {
  if (live) return live;
  try {
    return normalizeZhiyeSettings(JSON.parse(localStorage.getItem(ZHIYE_SETTINGS_KEY) || '{}'));
  } catch {
    return { ...ZHIYE_DEFAULTS };
  }
}

function announce(value: ZhiyeSettings): ZhiyeSettings {
  window.dispatchEvent(new CustomEvent(ZHIYE_SETTINGS_EVENT, { detail: value }));
  return value;
}

export function previewZhiyeSettings(next: ZhiyeSettings): ZhiyeSettings {
  live = normalizeZhiyeSettings(next);
  return announce(live);
}

export function restoreZhiyeSettings(): ZhiyeSettings {
  live = null;
  return announce(zhiyeSettings());
}

export function saveZhiyeSettings(next: ZhiyeSettings): ZhiyeSettings {
  live = null;
  const value = normalizeZhiyeSettings(next);
  try {
    localStorage.setItem(ZHIYE_SETTINGS_KEY, JSON.stringify(value));
  } catch {
    // 存档不可用时只影响下次启动，本次运行仍然按新值画。
  }
  return announce(value);
}
