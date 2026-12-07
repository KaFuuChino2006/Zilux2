/**
 * 「BETA」文字动效地基 · 类型契约。
 *
 * 这一层只描述「一个字的位姿」，不碰画布、不碰播放器、不碰任何画面元素。
 * 所有文字效果共用同一套引擎：
 *   - 引擎负责行状态机、入场/出场进度、逐字切分、折行、字号自适应、打断兜底；
 *   - 预设只实现 pose()，把「行进度」翻译成「单字的位移/旋转/缩放/透明度/模糊」。
 *
 * 因此：
 *   1. 新文字效果 = 新写一个 TextPreset，不改引擎，不改档位；
 *   2. 任何画面（2D canvas、3D sprite、DOM）都可以消费 TextFrame.glyphs 里的位姿；
 *   3. 出入场与打断由引擎统一兜底，预设不可能漏（AGENTS.md 动画三件套）。
 */

import type { Curve } from './bezier';

/** 单字相对基座的位姿。位移与缩放以字号为 1em，旋转为弧度。 */
export interface GlyphPose {
  /** 水平偏移，单位 em。 */
  dx: number;
  /** 垂直偏移，单位 em；正数向下。 */
  dy: number;
  /** 旋转，弧度。 */
  rot: number;
  /** 缩放，1 = 原大。 */
  scale: number;
  /** 透明度 0..1。 */
  alpha: number;
  /** 模糊半径，单位 px；0 表示不模糊。 */
  blur: number;
}

/** 预设拿到的单字上下文：都是 0..1 的进度，不需要自己算时间。 */
export interface GlyphContext {
  /** 显示字序（含空格），从 0 开始。 */
  index: number;
  /** 本行显示字数（含空格）。 */
  count: number;
  /** 行内归一化位置：-0.5（行首）..0.5（行尾）。 */
  u: number;
  /** 单字入场进度 0..1：默认锚在该字自己的演唱起点上（逐字出现）；preroll 预设则是整行进度。 */
  enter: number;
  /** 本次可用的错峰强度 0..1：逐字出现时为 0（字自己已经排过队了），preroll 预设为 preset.stagger。 */
  stagger: number;
  /** 行出场进度 0..1；reduced-motion 时恒为 0。 */
  exit: number;
  /** 整行演唱进度 0..1。 */
  live: number;
  /** 单字演唱进度 0..1：0 未唱、0..1 正在唱、1 已唱完。 */
  sing: number;
  /** 该字是否已唱完。 */
  sung: boolean;
  /** 行内已经过的毫秒数（可为 0）。 */
  ms: number;
  /** 本行总时长（毫秒）。 */
  durationMs: number;
  /** 系统是否要求减少动效。 */
  reduced: boolean;
  /** 当前预设自己的可调参数（只含改过的键）；没设过就读预设里的默认值。 */
  params: Record<string, number>;
  /**
   * 出入场速度曲线：把线性进度重映射成位姿进度（cubic-bezier，纵轴可超出 0..1）。
   * 预设里所有「进度 → 位移/缩放」的换算都要经过它，别自己写缓动，
   * 否则面板上那根曲线就管不到这套动效了。
   */
  ease(phase: 'enter' | 'exit', t: number): number;
}

/** 预设自己暴露的一个可调参数：面板照这张表自动生成滑杆。 */
export interface PresetParam {
  key: string;
  label: string;
  min: number;
  max: number;
  step: number;
  /** 默认值；也是「恢复默认」要回到的数。 */
  value: number;
  hint: string;
}

/** 一个文字预设 = 一套出入场语汇。 */
export interface TextPreset {
  id: string;
  label: string;
  hint: string;
  /** 面板里的分组名；同组按数组顺序排在一起。 */
  group: string;
  /**
   * 动效家族名：一个家族 = 一种动效，家族里的条目是它的不同版本。
   * 面板按家族分块列（一个动效一个区），同一家族的变体并排摆。
   * 新增变体时只写 family，不改引擎、不改面板。
   */
  family: string;
  /** 默认入场时长（毫秒）；设置里可覆盖。 */
  enterMs: number;
  /** 默认出场时长（毫秒）；设置里可覆盖。 */
  exitMs: number;
  /** 逐字错峰强度 0..1：0 = 整行一起动，1 = 完全按字序排队。 */
  stagger: number;
  /** 出场组（stage: 'exit'）的预设只用在退场池里，入场池不列。 */
  stage?: 'enter' | 'exit';
  /**
   * 是否「自带提前显示」：整行在句首就一起入场，不等唱到。
   * 默认 false —— 逐字出现：每个字只在自己的演唱起点才登场，没唱到的字根本不画。
   * 以后要做「整句先浮现、再逐字点亮」这类效果，就在预设上写 preroll: true。
   */
  preroll?: boolean;
  /**
   * 这套动效自己的可调参数。pose 里通过 ctx.params 读，缺键就回落这里声明的默认值。
   * 面板只在池子里只选中它一个时，把这些参数摆出来。
   */
  params?: PresetParam[];
  /** 默认出入场曲线；没写的相位用 CUBIC_EASE_OUT。面板里改过就以存档为准。 */
  curve?: { enter?: Curve; exit?: Curve };
  /** 纯函数：不读全局状态、不写 DOM、不请求动画帧。 */
  pose(ctx: GlyphContext): GlyphPose;
}

/** 引擎输出的一帧里的单字。 */
export interface Glyph {
  /** 这一帧的字序与总字数（引擎内部用）。 */
  index?: number;
  count?: number;
  /** 排版位置（不含入场位移动画）：镜头跟着它取中心，画面才不会一抖一抖。 */
  bx?: number;
  by?: number;
  /** 排版位置（不含这句的随机落点），镜头用它算中心。 */
  rx?: number;
  ry?: number;
  ch: string;
  /** 画布坐标（CSS px），字中心。 */
  x: number;
  y: number;
  /** 字号（px）。 */
  size: number;
  rot: number;
  scale: number;
  alpha: number;
  /** 模糊半径（px）。 */
  blur: number;
  /** 已按演唱进度混好的颜色。 */
  color: string;
}

/** 引擎输出的一帧。消费方可以只读 glyphs，也可以整体交给 paintFrame。 */
export interface TextFrame {
  width: number;
  height: number;
  /** 当前行号；-1 表示还没唱到第一句（此时显示歌名）。 */
  line: number;
  /** 本帧使用的字体栈，paintFrame 用它画字与译文。 */
  font: string;
  glyphs: Glyph[];
  caption: string | null;
  captionAlpha: number;
  captionSize: number;
}
