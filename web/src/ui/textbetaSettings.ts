/**
 * 「BETA」文字效果的设置模型。
 *
 * 两层：
 *   1. 预设池 + 分配方式（整句同一 = 池子第一个 / 按字轮换 / 随机打散 / 单字手工指定）；
 *   2. 通用旋钮（字号 / 字距 / 出入场时长 / 柔焦 / 译文）。
 *
 * 新参数照这里加字段 + TEXTBETA_RANGES/TEXTBETA_SWITCHES 添一行即可；
 * 面板是按表自动生成的，不用改面板代码。
 */

import { CUBIC_EASE_OUT, normalizeCurve, sameCurve, type Curve } from './textfx/bezier';
import { SPRING_DEFAULT_TAIL, normalizeSpring, sameSpring, type SpringTail } from './textfx/spring';
import { DEFAULT_TEXT_PRESET_ID, TEXT_PRESETS, textPresetGroups } from './textfx/presets';

/** 预设 id 就是 TEXT_PRESETS 里的 id，运行时用 textPresetById 兜底。 */
export type TextBetaPresetId = string;

/** 逐字分配方式：整句同一 / 按字序轮换 / 按字序稳定打散 / 按百分比分段。 */
export type TextBetaAssign = 'single' | 'cycle' | 'shuffle' | 'share';

/** 百分比分段里的一段：句子从 from% 到 to% 的字用 preset。 */
export interface TextBetaShareSegment {
  from: number;
  to: number;
  preset: TextBetaPresetId;
}

/** 一整套百分比分配，可以起名存下来，随时切回去。 */
export interface TextBetaShare {
  id: string;
  name: string;
  segments: TextBetaShareSegment[];
}

export interface TextBetaSettings {
  preset: TextBetaPresetId;
  /** 逐字分配方式；overrides 里的字永远优先。 */
  assign: TextBetaAssign;
  /** 出场自己的分配方式：和入场各管各的，所以可以一个整句、一个按字随机。 */
  exitAssign: TextBetaAssign;
  /** 入场池：轮换 / 打散用的入场预设（存的都是合法 id）。 */
  pool: TextBetaPresetId[];
  /** 退场池：出场时每个字从这里抽一个，和入场池互不相干。 */
  exitPool: TextBetaPresetId[];
  /** 存下来的百分比分配方案（含正在用的那套）。 */
  shares: TextBetaShare[];
  /** 当前生效的方案 id；空串＝没有选方案。 */
  shareId: string;
  /**
   * 单字手工指定：键是「句内字序」（0 起，含空格），值是该字的预设 id。
   * 引擎给的是每句内部的下标，所以同一个字位对每一句都生效。
   */
  overrides: Record<string, TextBetaPresetId>;
  /** 每套动效自己的参数覆盖：{预设 id: {参数键: 值}}；只存改过的键。 */
  tuning: Record<string, Record<string, number>>;
  /** 每套动效的出入场速度曲线：{预设 id: {enter/exit: [x1,y1,x2,y2]}}；只存改过的相位。 */
  curves: Record<string, { enter?: Curve; exit?: Curve }>;
  /** 曲线走完之后的收尾弹性（强度/阻尼/频率/尾巴长度）；按预设 × 相位存。 */
  springs: Record<string, { enter?: SpringTail; exit?: SpringTail }>;
  /** 收尾弹性总开关：关掉就等于所有预设 strength = 0，曲线跑完硬停。 */
  springsEnabled: boolean;
  /** 字号整体缩放，相对画面短边换算。 */
  sizeScale: number;
  /** 动效幅度：把所有位姿的位移/旋转/缩放偏离放大或缩小。 */
  motionScale: number;
  /** 字距，单位 em。 */
  letterSpacing: number;
  /** 入场时长覆盖；0 = 跟随预设。 */
  enterMs: number;
  /** 出场时长覆盖；0 = 跟随预设。 */
  exitMs: number;
  /** 逐字柔焦：关掉后只靠位移与透明度表达虚实。 */
  softFocus: boolean;
  /** 是否显示译文。 */
  showTranslation: boolean;
  /** 设置面板里那台小预览的切换速度（1 = 默认；只影响预览，不影响正片）。 */
  previewRate: number;
  /** 预览台是跟随真实播放（true）还是循环演示短句（false）。 */
  previewLive: boolean;
  /** 时间轴是否跟着播放进度自动走到当前句（只影响视图，不改任何动效）。 */
  timelineFollow: boolean;
  /** 拆句：长句按标点/长度拆成几段，每段在时间轴上是独立图层。 */
  splitEnabled: boolean;
  /** 拆句后每段最多几个字。 */
  splitMax: number;
  /** 手动断点：键是原句 timeMs，值是从句首算起的字符下标。 */
  splitCuts: Record<string, number[]>;
  /** 给拆出来的段起的名字：键是 `${原句timeMs}:${段首下标}`。 */
  splitNames: Record<string, string>;
  /**
   * 闪烁入场：独立于基础动效的一段固定节奏，叠在任意入场效果上。
   * 有自己的时长与次数，不跟随所选动效的 enterMs / 曲线。
   */
  blinkEnabled: boolean;
  /** 闪几次，之后常亮。 */
  blinkTimes: number;
  /** 整段闪烁的总时长（毫秒）：`blinkTimes` 次在这段时间里过完。 */
  blinkSpanMs: number;
  /** 暗段相对亮段的长度倍数（0.5 = 暗段是亮段的一半）。 */
  blinkGapRatio: number;
  /** 逐字随机：每个字独立决定闪不闪，各自错开起点。 */
  blinkRandom: boolean;
  /** 随机时的参与比例 0..1。 */
  blinkChance: number;
  /** 入场模糊这一层是否打开（叠在任意动效上）。 */
  enterBlurOn: boolean;
  /** 入场模糊：起点模糊半径（px），0 = 关；独立于预设自己的虚焦。 */
  enterBlurPx: number;
  /** 入场模糊收到 0 的时长（毫秒）。 */
  enterBlurMs: number;
  /** 出场模糊这一层是否打开。 */
  exitBlurOn: boolean;
  /** 出场模糊：末尾模糊半径（px），0 = 关。 */
  exitBlurPx: number;
  /** 出场模糊涨上去的时长（毫秒）。 */
  exitBlurMs: number;
  /** 出场时机是否按字随机错开：开着时每个字按自己的稳定随机延迟开始退场。 */
  exitSpreadOn: boolean;
  /** 随机错开的最大延迟（毫秒），0 = 不错开。 */
  exitSpreadMs: number;
  /**
   * 时间轴里拖出来的逐字关键帧：键是句内字序。
   * shift = 这个字比歌词时间轴晚多少毫秒开始；enterMs = 它自己的入场时长。
   */
  timing: Record<string, { shift: number; enterMs: number }>;
  /**
   * 时间轴主行（整句）的关键帧：键是这一句的起始毫秒。
   * shift = 整句延后多少毫秒入场；enterMs/exitMs 覆盖整句时长（0 = 跟随预设）；
   * exitShift = 退场起点相对「下一句开口」的偏移。
   */
  lineTiming: Record<string, { shift: number; enterMs: number; exitShift: number; exitMs: number }>;
}

/**
 * 默认池只放一个：这样面板一打开就能看到「浮入」自己的参数。
 * 想混着来再勾别的（多选时参数区会隐藏，因为几套参数语义不同）。
 */
export const TEXTBETA_DEFAULT_POOL: TextBetaPresetId[] = ['fade'];

/** 默认出场池只放「淡出」：最安静、不会抢入场。 */
export const TEXTBETA_DEFAULT_EXIT_POOL: TextBetaPresetId[] = ['out-fade', 'out-lift', 'out-blow'];

export const TEXTBETA_DEFAULTS: TextBetaSettings = {
  preset: DEFAULT_TEXT_PRESET_ID,
  assign: 'single',
  shares: [],
  shareId: '',
  exitAssign: 'shuffle',
  pool: [...TEXTBETA_DEFAULT_POOL],
  exitPool: [...TEXTBETA_DEFAULT_EXIT_POOL],
  overrides: {},
  timing: {},
  lineTiming: {},
  tuning: {},
  curves: {},
  springs: {},
  springsEnabled: true,
  sizeScale: 1,
  motionScale: 1,
  letterSpacing: 0.06,
  enterMs: 0,
  exitMs: 0,
  softFocus: true,
  showTranslation: true,
  previewRate: 1,
  previewLive: false,
  timelineFollow: true,
  splitEnabled: false,
  splitMax: 9,
  splitCuts: {},
  splitNames: {},
  blinkEnabled: false,
  blinkTimes: 3,
  blinkSpanMs: 540,
  blinkGapRatio: 0.5,
  blinkRandom: false,
  blinkChance: 0.55,
  enterBlurOn: false,
  enterBlurPx: 10,
  enterBlurMs: 260,
  exitBlurOn: false,
  exitBlurPx: 10,
  exitBlurMs: 240,
  exitSpreadOn: true,
  exitSpreadMs: 160,
};

export type TextBetaRangeKey = 'sizeScale' | 'motionScale' | 'letterSpacing' | 'enterMs' | 'exitMs';

/** [键, 名称, 最小, 最大, 步长, 说明] */
export const TEXTBETA_RANGES: Array<[TextBetaRangeKey, string, number, number, number, string]> = [
  ['sizeScale', '字号', 0.6, 1.8, 0.01, '调整主歌词字号；长句会自动缩小或折行'],
  ['motionScale', '动效幅度', 0.2, 3, 0.05, '把每套动效的位移、旋转、缩放统一放大或收小；觉得动得太轻就往上推'],
  ['letterSpacing', '字距', 0, 0.4, 0.005, '主歌词每个字之间的距离，单位是字号的百分比'],
  ['enterMs', '入场时长', 0, 1200, 20, '0 = 跟随预设；调大让入场更慢、更从容'],
  ['exitMs', '出场时长', 0, 1200, 20, '0 = 跟随预设；旧行沿同一条轨迹退场的时间'],
];

export type TextBetaSwitchKey = 'softFocus' | 'showTranslation' | 'springsEnabled';

/** [键, 名称, 开说明, 关说明] */
export const TEXTBETA_SWITCHES: Array<[TextBetaSwitchKey, string, string, string]> = [
  ['softFocus', '逐字柔焦', '入场与出场时字带一点虚焦，像落墨未干', '关掉模糊，只留位移与透明度（更省性能）'],
  ['showTranslation', '显示译文', '在主歌词下方显示译文', '只显示原文'],
  ['springsEnabled', '收尾弹性', '曲线快要到位时交给弹簧，冲过一点再拉回', '曲线跑到头就停，不留任何回弹'],
];

/** 预设选项，按组给面板用；「基础」四套 + 「拼合」七种。 */
export const TEXTBETA_PRESET_GROUPS: ReadonlyArray<{
  group: string;
  presets: ReadonlyArray<{ id: string; label: string; hint: string }>;
}> = textPresetGroups().map((item) => ({
  group: item.group,
  presets: item.presets.map((preset) => ({ id: preset.id, label: preset.label, hint: preset.hint })),
}));

export const TEXTBETA_SETTINGS_KEY = 'zilux2.textbeta.settings';
export const TEXTBETA_SETTINGS_EVENT = 'zilux2:textbeta-settings';

/** 预览速度：0.3~3，非数字回落 1。 */
const previewRate = (value: unknown): number => {
  const number = Number(value);
  if (!Number.isFinite(number)) return 1;
  return Math.min(3, Math.max(0.3, number));
};

export function normalizeTextBetaSettings(input: Partial<TextBetaSettings> | null | undefined): TextBetaSettings {
  const valid = new Set(TEXT_PRESETS.map((item) => item.id));
  const enterIds = new Set(TEXT_PRESETS.filter((item) => item.stage !== 'exit').map((item) => item.id));
  const exitIds = new Set(TEXT_PRESETS.filter((item) => item.stage === 'exit').map((item) => item.id));
  const fallbackPreset = typeof input?.preset === 'string' && valid.has(input.preset)
    ? input.preset
    : TEXTBETA_DEFAULTS.preset;
  const cutMap = (value: unknown): Record<string, number[]> => {
    const out: Record<string, number[]> = {};
    if (!value || typeof value !== 'object') return out;
    for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
      // 键是原句 timeMs（毫秒整数），值是断点字符下标。
      if (!/^\d{1,9}$/.test(key) || !Array.isArray(raw)) continue;
      const cuts = Array.from(new Set(raw
        .map((item) => Math.round(Number(item)))
        .filter((item) => Number.isFinite(item) && item > 0 && item < 999)))
        .sort((a, b) => a - b);
      if (cuts.length > 0) out[key] = cuts;
    }
    return out;
  };
  const nameMap = (value: unknown): Record<string, string> => {
    const out: Record<string, string> = {};
    if (!value || typeof value !== 'object') return out;
    for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
      // 段名键：`原句时间:段首下标`；整行改名用 `line:原句时间`。
      if (!/^(?:\d{1,9}:\d{1,5}|line:\d{1,9})$/.test(key)) continue;
      const text = String(raw ?? '').replace(/\s+/g, ' ').trim().slice(0, 24);
      if (text.length > 0) out[key] = text;
    }
    return out;
  };
  const number = (value: unknown, fallback: number, min: number, max: number): number => {
    const n = Number(value);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
  };
  const assign: TextBetaAssign =
    input?.assign === 'cycle' || input?.assign === 'shuffle' || input?.assign === 'share'
      ? input.assign
      : 'single';
  const exitAssign: TextBetaAssign =
    input?.exitAssign === 'single' || input?.exitAssign === 'cycle' ? input.exitAssign : 'shuffle';
  // 池子按预设表的固定顺序排，而不是点击顺序：面板上按钮怎么排、轮换就怎么走。
  const order = new Map(TEXT_PRESETS.map((item, index) => [item.id, index] as const));
  const pool = Array.isArray(input?.pool)
    ? Array.from(new Set(input.pool.filter((id): id is string => typeof id === 'string' && enterIds.has(id))))
      .sort((a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0))
      .slice(0, TEXT_PRESETS.length)
    : [...TEXTBETA_DEFAULT_POOL];
  const exitPool = Array.isArray(input?.exitPool)
    ? Array.from(new Set(input.exitPool.filter((id): id is string => typeof id === 'string' && exitIds.has(id))))
      .sort((a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0))
      .slice(0, TEXT_PRESETS.length)
    : [...TEXTBETA_DEFAULT_EXIT_POOL];
  // 整句预设永远是池子的第一个：面板上只有一排池子按钮，不再单独选「整句预设」。
  const preset = pool.length > 0 ? pool[0] : fallbackPreset;
  const overrides: Record<string, TextBetaPresetId> = {};
  const rawOverrides = input?.overrides;
  if (rawOverrides && typeof rawOverrides === 'object') {
    for (const [key, value] of Object.entries(rawOverrides)) {
      const index = Number(key);
      if (!Number.isInteger(index) || index < 0 || index > 255) continue;
      if (typeof value !== 'string' || !valid.has(value)) continue;
      // 单字指定只在池子里挑：池子里没有这套动效，指定就是过期数据（会表现为「这个字不听话」），直接丢掉。
      if (!pool.includes(value)) continue;
      overrides[String(index)] = value;
    }
  }
  const shares: TextBetaShare[] = [];
  {
    const rawShares = Array.isArray(input?.shares) ? input.shares : [];
    for (const item of rawShares.slice(0, 12)) {
      const raw = item as Partial<TextBetaShare> | null;
      if (!raw || typeof raw !== 'object') continue;
      const name = String(raw.name ?? '').trim().slice(0, 20);
      const rawSegments = Array.isArray(raw.segments) ? raw.segments : [];
      const segments: TextBetaShareSegment[] = [];
      for (const rawSegment of rawSegments.slice(0, 8)) {
        const seg = rawSegment as Partial<TextBetaShareSegment> | null;
        if (!seg || typeof seg !== 'object') continue;
        const presetId = typeof seg.preset === 'string' && enterIds.has(seg.preset) ? seg.preset : '';
        if (!presetId) continue;
        const from = Math.round(number(seg.from, 0, 0, 100));
        const to = Math.round(number(seg.to, 100, 0, 100));
        if (to <= from) continue;
        segments.push({ from, to, preset: presetId });
      }
      if (segments.length === 0) continue;
      segments.sort((a, b) => a.from - b.from);
      shares.push({
        id: typeof raw.id === 'string' && raw.id ? raw.id.slice(0, 40) : `share-${shares.length + 1}`,
        name: name || `方案 ${shares.length + 1}`,
        segments,
      });
    }
  }
  const shareId = shares.some((share) => share.id === input?.shareId) ? String(input?.shareId) : '';

  const tuning: Record<string, Record<string, number>> = {};
  const rawTuning = input?.tuning;
  if (rawTuning && typeof rawTuning === 'object') {
    for (const item of TEXT_PRESETS) {
      const declared = item.params;
      if (!declared || declared.length === 0) continue;
      const raw = (rawTuning as Record<string, unknown>)[item.id];
      if (!raw || typeof raw !== 'object') continue;
      const values: Record<string, number> = {};
      for (const spec of declared) {
        const value = Number((raw as Record<string, unknown>)[spec.key]);
        if (!Number.isFinite(value)) continue;
        const clamped = Math.min(spec.max, Math.max(spec.min, value));
        if (Math.abs(clamped - spec.value) < 1e-9) continue; // 默认值不落存档
        values[spec.key] = clamped;
      }
      if (Object.keys(values).length > 0) tuning[item.id] = values;
    }
  }
  const curves: Record<string, { enter?: Curve; exit?: Curve }> = {};
  const rawCurves = input?.curves;
  if (rawCurves && typeof rawCurves === 'object') {
    for (const item of TEXT_PRESETS) {
      const raw = (rawCurves as Record<string, unknown>)[item.id];
      if (!raw || typeof raw !== 'object') continue;
      const picked: { enter?: Curve; exit?: Curve } = {};
      for (const phase of ['enter', 'exit'] as const) {
        const curve = normalizeCurve((raw as Record<string, unknown>)[phase]);
        if (!curve) continue;
        const fallback = item.curve?.[phase] ?? CUBIC_EASE_OUT;
        if (sameCurve(curve, fallback)) continue; // 跟预设默认一样就不落存档
        picked[phase] = curve;
      }
      if (picked.enter || picked.exit) curves[item.id] = picked;
    }
  }

  const springs: Record<string, { enter?: SpringTail; exit?: SpringTail }> = {};
  const rawSprings = input?.springs;
  if (rawSprings && typeof rawSprings === 'object') {
    for (const item of TEXT_PRESETS) {
      const raw = (rawSprings as Record<string, unknown>)[item.id];
      if (!raw || typeof raw !== 'object') continue;
      const picked: { enter?: SpringTail; exit?: SpringTail } = {};
      for (const phase of ['enter', 'exit'] as const) {
        const tail = normalizeSpring((raw as Record<string, unknown>)[phase]);
        if (!tail) continue;
        if (sameSpring(tail, SPRING_DEFAULT_TAIL)) continue; // 跟默认一样就不落存档
        picked[phase] = tail;
      }
      if (picked.enter || picked.exit) springs[item.id] = picked;
    }
  }
  const timing: Record<string, { shift: number; enterMs: number }> = {};
  const rawTiming = (input?.timing ?? {}) as Record<string, unknown>;
  for (const [key, value] of Object.entries(rawTiming)) {
    if (!/^\d+$/.test(key) || Number(key) > 255) continue;
    const entry = value as { shift?: unknown; enterMs?: unknown } | null;
    if (!entry || typeof entry !== 'object') continue;
    const shift = Math.round(number(entry.shift, 0, -600, 1200));
    const enterMs = Math.round(number(entry.enterMs, 0, 0, 2000));
    // 全零就是「没改过」，不落存档。
    if (shift === 0 && enterMs === 0) continue;
    timing[key] = { shift, enterMs };
  }

  const lineTiming: Record<string, { shift: number; enterMs: number; exitShift: number; exitMs: number }> = {};
  const rawLineTiming = (input?.lineTiming ?? {}) as Record<string, unknown>;
  for (const [key, value] of Object.entries(rawLineTiming)) {
    if (!/^\d+$/.test(key)) continue;
    const entry = value as { shift?: unknown; enterMs?: unknown; exitShift?: unknown; exitMs?: unknown } | null;
    if (!entry || typeof entry !== 'object') continue;
    const shift = Math.round(number(entry.shift, 0, -3000, 8000));
    const enterMs = Math.round(number(entry.enterMs, 0, 0, 4000));
    const exitShift = Math.round(number(entry.exitShift, 0, -3000, 8000));
    const exitMs = Math.round(number(entry.exitMs, 0, 0, 4000));
    // 全零就是「没改过」，不落存档。
    if (shift === 0 && enterMs === 0 && exitShift === 0 && exitMs === 0) continue;
    lineTiming[key] = { shift, enterMs, exitShift, exitMs };
  }

  return {
    preset,
    assign,
    exitAssign,
    shares,
    shareId,
    pool,
    exitPool,
    overrides,
    tuning,
    curves,
    springs,
    springsEnabled: input?.springsEnabled !== false,
    sizeScale: number(input?.sizeScale, TEXTBETA_DEFAULTS.sizeScale, 0.6, 1.8),
    motionScale: number(input?.motionScale, TEXTBETA_DEFAULTS.motionScale, 0.2, 3),
    letterSpacing: number(input?.letterSpacing, TEXTBETA_DEFAULTS.letterSpacing, 0, 0.4),
    enterMs: number(input?.enterMs, TEXTBETA_DEFAULTS.enterMs, 0, 1200),
    exitMs: number(input?.exitMs, TEXTBETA_DEFAULTS.exitMs, 0, 1200),
    softFocus: input?.softFocus !== false,
    showTranslation: input?.showTranslation !== false,
    previewLive: input?.previewLive === true,
    timelineFollow: input?.timelineFollow !== false,
    splitEnabled: input?.splitEnabled === true,
    splitMax: Math.round(number(input?.splitMax, TEXTBETA_DEFAULTS.splitMax, 3, 24)),
    splitCuts: cutMap(input?.splitCuts),
    splitNames: nameMap(input?.splitNames),
    previewRate: previewRate(input?.previewRate),
    blinkEnabled: input?.blinkEnabled === true,
    blinkTimes: Math.round(number(input?.blinkTimes, TEXTBETA_DEFAULTS.blinkTimes, 1, 8)),
    blinkSpanMs: Math.round(number(input?.blinkSpanMs, TEXTBETA_DEFAULTS.blinkSpanMs, 120, 1600)),
    blinkGapRatio: number(input?.blinkGapRatio, TEXTBETA_DEFAULTS.blinkGapRatio, 0, 3),
    blinkRandom: input?.blinkRandom === true,
    blinkChance: number(input?.blinkChance, TEXTBETA_DEFAULTS.blinkChance, 0.1, 1),
    enterBlurOn: input?.enterBlurOn === true,
    enterBlurPx: number(input?.enterBlurPx, TEXTBETA_DEFAULTS.enterBlurPx, 0, 24),
    enterBlurMs: Math.round(number(input?.enterBlurMs, TEXTBETA_DEFAULTS.enterBlurMs, 80, 1200)),
    exitBlurOn: input?.exitBlurOn === true,
    exitBlurPx: number(input?.exitBlurPx, TEXTBETA_DEFAULTS.exitBlurPx, 0, 24),
    exitBlurMs: Math.round(number(input?.exitBlurMs, TEXTBETA_DEFAULTS.exitBlurMs, 80, 1200)),
    exitSpreadOn: input?.exitSpreadOn !== false,
    exitSpreadMs: Math.round(number(input?.exitSpreadMs, TEXTBETA_DEFAULTS.exitSpreadMs, 0, 800)),
    timing,
    lineTiming,
  };
}

/**
 * 某个显示字该用哪个预设：手工指定 > 轮换 / 打散 > 整句预设。
 * 结果一律是合法 id，textPresetById 还能再兜一层底。
 */
export function textBetaPresetFor(
  settings: TextBetaSettings,
  index: number,
  count = 1,
): TextBetaPresetId {
  const override = settings.overrides[String(index)];
  if (override) return override;
  const pool = settings.pool;
  if (settings.assign === 'share') {
    const share = settings.shares.find((item) => item.id === settings.shareId);
    if (share && share.segments.length > 0) {
      // 用「字在句子里的位置」换算成百分比：0..100，落在哪段就用哪段的效果。
      const ratio = ((Math.max(0, index) + 0.5) / Math.max(1, count)) * 100;
      const hit = share.segments.find((segment) => ratio >= segment.from && ratio < segment.to)
        ?? share.segments[share.segments.length - 1];
      return hit.preset;
    }
  }
  if (settings.assign === 'single' || pool.length === 0) return pool[0] ?? settings.preset;
  if (settings.assign === 'cycle') return pool[Math.max(0, index) % pool.length];
  // 打散：用字序做稳定的伪随机，同一个字每帧都是同一个预设，不会闪。
  const value = Math.sin((index + 1) * 127.1) * 43758.5453;
  const unit = value - Math.floor(value);
  return pool[Math.floor(unit * pool.length) % pool.length];
}

/**
 * 某个显示字该用哪个退场预设：和入场同一套分配方式，但池子是 exitPool。
 * 出场池没勾任何东西时回落「淡出」，不会让字凭空消失。
 */
export function textBetaExitPresetFor(settings: TextBetaSettings, index: number): TextBetaPresetId {
  const pool = settings.exitPool.length > 0 ? settings.exitPool : TEXTBETA_DEFAULT_EXIT_POOL;
  if (settings.exitAssign === 'single') return pool[0] ?? TEXTBETA_DEFAULT_EXIT_POOL[0];
  if (settings.exitAssign === 'cycle') return pool[Math.max(0, index) % pool.length];
  const value = Math.sin((index + 1) * 97.3 + 41.7) * 43758.5453;
  const unit = value - Math.floor(value);
  return pool[Math.floor(unit * pool.length) % pool.length];
}

export function textBetaSettings(): TextBetaSettings {
  try {
    return normalizeTextBetaSettings(JSON.parse(localStorage.getItem(TEXTBETA_SETTINGS_KEY) || '{}'));
  } catch {
    return { ...TEXTBETA_DEFAULTS };
  }
}

export function saveTextBetaSettings(settings: TextBetaSettings): TextBetaSettings {
  const value = normalizeTextBetaSettings(settings);
  try {
    localStorage.setItem(TEXTBETA_SETTINGS_KEY, JSON.stringify(value));
  } catch {
    // 存档不可用时只影响下次启动，本次运行仍然按新值画。
  }
  window.dispatchEvent(new CustomEvent(TEXTBETA_SETTINGS_EVENT, { detail: value }));
  return value;
}
