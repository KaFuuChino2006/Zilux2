/**
 * 「BETA」文字动效引擎。
 *
 * 职责边界（这是「所有文字效果的地基」的关键）：
 *   - 引擎吃「播放毫秒 + 当前时间」，吐出「每个字的位姿」；
 *   - 引擎不画背景、不画装饰、不持有画布，paintFrame 只是一个最简的 2D 消费示例；
 *   - 预设只提供 pose()，行状态机 / 入场 / 出场 / 打断 / 折行 / 字号自适应全部在这里。
 *
 * 动画三件套的兜底方式：
 *   入场 = 逐字：clamp01((ms - 该字的演唱起点) / enterMs)；没唱到的字 alpha 为 0，根本不上画布。
 *          要「整句提前浮现」的预设显式声明 preroll: true，才退回整行入场。
 *   出场 = clamp01((ms - 下一行.timeMs) / exitMs)，旧行沿自己的时间继续走，不从半途跳回；
 *   打断 = 不排队、不重播：新旧两行同屏各自推进，谁先结束谁消失；跳播/切歌只做 220ms 整层淡入。
 */

import type { LumiereSongInput } from '../lumiere';
import { lyricDominantLang, lyricFontFamilyFor, lyricFontStackOf } from '../lyricFont';
import { CUBIC_EASE_IN, CUBIC_EASE_OUT, evaluateCurve, isElasticCurve, type Curve } from './bezier';
import { SPRING_DEFAULT_TAIL, easedProgress, normalizeSpring, type SpringTail } from './spring';
import type { Glyph, GlyphContext, TextFrame, TextPreset } from './types';

const FONT_FALLBACK = '"Songti SC","SimSun","Noto Serif SC",Georgia,serif';
const MAX_ROWS = 3;
const JUMP_FADE_MS = 220;

/** 出场层最长保留时间：覆盖所有退场预设（最长 480ms）加错峰。 */
const EXIT_LIMIT_MS = 1200;

/** 闪烁入场：与基础动效完全独立的一段固定节奏，只乘在做后的 alpha 上。 */
export interface BlinkConfig {
  /** 闪几次，之后常亮。 */
  times: number;
  /** 整段闪烁的总时长（毫秒）：次数在这段时间里均分，过完就常亮。 */
  spanMs: number;
  /** 每一拍里暗段相对亮段的长度倍数。 */
  gapRatio: number;
  /** 逐字随机：每个字独立决定闪不闪、并各自错开起点；false = 全句同步。 */
  random?: boolean;
  /** random 时的参与比例 0..1：比例之外的字不闪，直接常亮。 */
  chance?: number;
}

/** 入场/出场模糊：和闪烁同级的独立一层，叠在预设自己的模糊之上。 */
export interface BlurConfig {
  /** 入场起点的模糊半径（px）；0 = 关。 */
  enterPx: number;
  /** 从「这个字出现」起，模糊收到 0 的时长（毫秒）。 */
  enterMs: number;
  /** 出场末尾的模糊半径（px）；0 = 关。 */
  exitPx: number;
  /** 从换句起，模糊涨到 exitPx 的时长（毫秒）。 */
  exitMs: number;
}

/** 暗段的残留亮度：不做到 0，免得字整块消失、像丢帧。 */
const BLINK_DARK = 0.05;

/**
 * 闪烁门：按「这个字出现之后过了多久」切方波，次数用完就常亮。
 * 不读任何入场进度，所以同一套闪烁能叠在任意基础动效上，节奏不会跟着动效变。
 */
function blinkGate(config: BlinkConfig, sinceMs: number, index: number, count: number): number {
  if (!Number.isFinite(sinceMs) || sinceMs < 0) return 0;
  const rounds = Math.max(1, Math.round(config.times));
  const span = Math.max(20, config.spanMs);
  // 总时长切给每一拍：拍长 = 总时长 / 次数；拍内再按暗比分成亮段与暗段。
  const period = span / rounds;
  const lit = period / (1 + Math.max(0, config.gapRatio));
  if (config.random) {
    // 参与与否、错开多久，都用字序哈希定死：同一个字每帧同一个选择，不会自己跳。
    const pick = hash01(index, count + 13);
    if (pick >= clamp01(config.chance ?? 0.5)) return 1;
    sinceMs -= hash01(index, count + 29) * span * 0.35;
    if (sinceMs < 0) return BLINK_DARK;
  }
  if (sinceMs >= period * rounds) return 1;
  const round = Math.floor(sinceMs / period);
  return sinceMs - round * period < lit ? 1 : BLINK_DARK;
}

/** 稳定的伪随机 0..1（只跟字序有关，逐帧不变）。 */
/**
 * 稳定 0..1 哈希：退场随机、闪烁随机都用它。
 * 导出是为了让时间轴画出和渲染完全一致的偏移（不能各算一套）。
 */
export function hash01(index: number, salt: number): number {
  const value = Math.sin((index + 1) * 127.1 + salt * 311.7) * 43758.5453;
  return value - Math.floor(value);
}
/** 已唱 / 未唱的字色。BETA 是暗底，亮字是「已经唱过」。 */
const SUNG_RGB = [38, 33, 26] as const;
const UNSUNG_RGB = [172, 163, 150] as const;

const clamp01 = (value: number): number => (value < 0 ? 0 : value > 1 ? 1 : value);

/** 设置面板给的通用排版参数；换预设不用重建引擎。 */
export interface TextLayoutOptions {
  sizeScale: number;
  letterSpacing: number;
  showTranslation: boolean;
  /** 0 = 跟随预设自带的入场时长。 */
  enterMs: number;
  /** 0 = 跟随预设自带的出场时长。 */
  exitMs: number;
  /** 关掉逐字柔焦（低配机器 / 录屏用）。 */
  softFocus: boolean;
}

export interface TextEngineOptions {
  preset: () => TextPreset;
  /** 某个显示字用哪个入场预设；不给就整句都走 preset()。 */
  presetFor?: (index: number, count: number) => TextPreset;
  /** 某个显示字用哪个退场预设；不给就沿用入场位姿、只做淡出。 */
  exitPresetFor?: (index: number) => TextPreset;
  /** 某个预设自己的参数覆盖（只含改过的键）；不给就用预设声明的默认值。 */
  tuneFor?: (presetId: string) => Record<string, number> | undefined;
  /** 动效幅度：位移/旋转/缩放偏离统一乘这个系数（默认 1）。 */
  motionScale?: () => number;
  /** 某个预设某个相位的速度曲线（cubic-bezier）；不给就用预设声明的默认曲线。 */
  /** 闪烁入场（叠加在基础动效上的独立节奏）；返回 null 表示关闭。 */
  blink?: () => BlinkConfig | null;
  /**
   * 逐字的时序覆盖（时间轴里拖出来的关键帧）：start 的偏移与入场时长。
   * 引擎只认毫秒，不关心它是怎么被编辑出来的。
   */
  timingFor?: (index: number) => { shift?: number; enterMs?: number } | undefined;
  /** 入场/出场模糊（同样独立于预设）；返回 null 表示关闭。 */
  blurFx?: () => BlurConfig | null;
  /** 出场时机错开的最大延迟（毫秒）：>0 时每个字按稳定哈希各晚一点开始退场。 */
  exitSpread?: () => number;
  /**
   * 整句级时序覆盖（时间轴主行那四个菱形拖出来的值）：按句首毫秒取。
   * shift 让这句整体提前/延后，enterMs/exitMs 覆盖整句的入场/退场时长，
   * exitShift 只挪退场起点。逐字 override 仍然优先于这里的 enterMs。
   */
  lineTimingFor?: (lineStartMs: number) => {
    shift?: number;
    enterMs?: number;
    exitShift?: number;
    exitMs?: number;
  } | undefined;
  curveFor?: (presetId: string, phase: 'enter' | 'exit') => Curve | undefined;
  /** 收尾弹性：曲线走完之后按末速继续冲、再阻尼弹回；不给就用默认弹簧。 */
  springFor?: (presetId: string, phase: 'enter' | 'exit') => SpringTail | undefined;
  /** 收尾弹性总开关；关掉等于全部 strength = 0。 */
  springsEnabled?: () => boolean;
  layout: () => TextLayoutOptions;
  /** 视口尺寸（CSS px）。引擎不持有画布，尺寸由调用方每次给。 */
  viewport: () => { width: number; height: number };
  reducedMotion?: () => boolean;
}

export interface TextEngine {
  setSong(input: LumiereSongInput | null): void;
  /** 尺寸或设置变化：清掉排版缓存。 */
  invalidate(): void;
  /**
   * 取一帧。now 用 performance.now()（只用于跳播淡入），playerMs 用播放位置。
   * 歌词为空时返回 null。
   */
  sample(now: number, playerMs: number): TextFrame | null;
  dispose(): void;
}

interface BaseGlyph {
  ch: string;
  x: number;
  y: number;
  size: number;
  index: number;
  count: number;
}

interface LineLayout {
  glyphs: BaseGlyph[];
  size: number;
  font: string;
}

const measureCtx = document.createElement('canvas').getContext('2d');

function fontFamilyOf(text: string): string {
  return lyricFontStackOf(lyricFontFamilyFor(lyricDominantLang(text)), FONT_FALLBACK);
}

function measureRow(chars: ReadonlyArray<string>, size: number, spacing: number, family: string): number {
  if (!measureCtx || chars.length === 0) return 0;
  measureCtx.font = `${size}px ${family}`;
  let width = 0;
  for (const ch of chars) width += measureCtx.measureText(ch).width + size * spacing;
  return Math.max(0, width - size * spacing);
}

/** 贪心折行：优先在空格后断，单字超宽时也能硬断。 */
function wrapChars(
  chars: ReadonlyArray<string>,
  size: number,
  spacing: number,
  maxWidth: number,
  family: string,
): string[][] {
  if (!measureCtx) return [Array.from(chars)];
  measureCtx.font = `${size}px ${family}`;
  const rows: string[][] = [];
  let row: string[] = [];
  let width = 0;
  for (const ch of chars) {
    const charWidth = measureCtx.measureText(ch).width;
    const add = charWidth + (row.length ? size * spacing : 0);
    if (row.length > 0 && width + add > maxWidth && ch !== ' ') {
      rows.push(row);
      row = [ch];
      width = charWidth;
    } else {
      row.push(ch);
      width += add;
    }
  }
  if (row.length > 0) rows.push(row);
  return rows;
}

function layoutLine(text: string, width: number, height: number, options: TextLayoutOptions): LineLayout {
  const chars = Array.from(text.length > 0 ? text : ' ');
  const family = fontFamilyOf(text);
  const spacing = options.letterSpacing;
  const short = Math.min(width, height);
  const ideal = Math.max(18, short * 0.086 * options.sizeScale);
  const minSize = Math.max(13, short * 0.03);
  const maxWidth = Math.max(80, width * 0.84);

  const single = measureRow(chars, ideal, spacing, family);
  let size = ideal;
  let rows: string[][];

  if (single <= maxWidth) {
    rows = [chars];
  } else {
    const fit = single > 0 ? (ideal * maxWidth) / single : ideal;
    if (fit >= ideal * 0.56 && fit >= minSize) {
      // 缩一点就能放下：优先保持单行，读起来最稳。
      size = Math.max(minSize, fit);
      rows = [chars];
    } else {
      // 太长，改为折行；折完还超行数就继续缩。
      size = Math.max(minSize, ideal * 0.78);
      rows = wrapChars(chars, size, spacing, maxWidth, family);
      let guard = 0;
      while (rows.length > MAX_ROWS && size > minSize && guard < 8) {
        size = Math.max(minSize, size * 0.9);
        rows = wrapChars(chars, size, spacing, maxWidth, family);
        guard += 1;
      }
    }
  }

  if (rows.length === 1 && measureRow(rows[0], size, spacing, family) > maxWidth) {
    rows = wrapChars(chars, size, spacing, maxWidth, family);
  }

  if (measureCtx) measureCtx.font = `${size}px ${family}`;
  const lineHeight = size * 1.34;
  const glyphs: BaseGlyph[] = [];
  const count = chars.length;
  let index = 0;
  rows.forEach((row, rowIndex) => {
    const rowWidth = measureRow(row, size, spacing, family);
    const y = (rowIndex - (rows.length - 1) / 2) * lineHeight;
    let x = -rowWidth / 2;
    for (const ch of row) {
      const charWidth = measureCtx ? measureCtx.measureText(ch).width : size;
      glyphs.push({ ch, x: x + charWidth / 2, y, size, index, count });
      x += charWidth + size * spacing;
      index += 1;
    }
  });

  return { glyphs, size, font: family };
}

/** 已经唱到第几个显示字（浮点：2.4 = 前两字唱完，第三字唱了 40%）。 */
function sungCount(line: LumiereSongInput['lines'][number], ms: number): number {
  const chars = Array.from(line.text);
  if (line.words.length === 0) {
    const duration = Math.max(1, line.durationMs);
    return clamp01((ms - line.timeMs) / duration) * chars.length;
  }
  let position = 0;
  let count = 0;
  for (const cue of line.words) {
    const at = line.text.indexOf(cue.text, position);
    if (at < 0) continue;
    const cueStart = Math.max(line.timeMs, cue.startMs);
    if (ms < cueStart) break;
    const fraction = clamp01((ms - cueStart) / Math.max(1, Math.max(cueStart + 1, cue.endMs) - cueStart));
    count = Array.from(line.text.slice(0, at)).length + Array.from(cue.text).length * fraction;
    position = at + cue.text.length;
  }
  return count;
}

/**
 * 每个显示字的演唱起点（绝对 ms）—— 逐字出现的唯一时间依据。
 * 有逐字时间轴（line.words）时，每个 cue 在自己那一段里再按字均分；
 * 没有时把整句时长按字均分。取不到的字回退到行首，不会永久隐身。
 */
function glyphStarts(text: string, line: LumiereSongInput['lines'][number], count: number): number[] {
  const total = Math.max(1, count);
  const span = Math.max(1, line.durationMs);
  const even = (): number[] => {
    // 有些歌词源给的整句时长只有几毫秒（尤其拆句后的短段），按它排就全挤在一起。
    // 兜底时把可用跨度撑到「每字至少 110ms」，最多 2 秒，宁可压到下一句也要逐字出来。
    const usable = Math.max(span, Math.min(2000, total * 110));
    const gap = Math.max(64, usable / total);
    const out = new Array<number>(total);
    for (let i = 0; i < total; i += 1) out[i] = line.timeMs + gap * i;
    return out;
  };
  const starts = new Array<number>(total);
  const ends = new Array<number>(total);
  const known = new Array<boolean>(total).fill(false);
  for (let i = 0; i < total; i += 1) {
    starts[i] = line.timeMs + (span * i) / total;
    ends[i] = starts[i];
  }
  if (line.words.length === 0) return even();
  let position = 0;
  let covered = 0;
  for (const cue of line.words) {
    const at = text.indexOf(cue.text, position);
    if (at < 0) continue;
    const base = Array.from(text.slice(0, at)).length;
    const glyphCount = Array.from(cue.text).length;
    /*
     * 时间戳坏掉的歌词很多：cue.endMs 等于 startMs（差 1–2ms）时，
     * 按它均分会让整句的字都在同一毫秒起步 —— 看上去就是「入场动画没了」。
     * 这种 cue 直接当没有时间轴，交给均分兜底。
     */
    if (cue.endMs - cue.startMs < 20) {
      position = at + cue.text.length;
      continue;
    }
    for (let k = 0; k < glyphCount; k += 1) {
      const slot = base + k;
      if (slot >= total) break;
      // 词级时间戳偶尔早于这一行的时间戳（QRC/YRC 常见），不夹住的话
      // 这行一出现，第一个字已经走完一段入场，看着像「第一个字不受控」。
      const cueStart = Math.max(line.timeMs, cue.startMs);
      const cueEnd = Math.max(cueStart + 20, cue.endMs);
      const cueWidth = Math.max(20, cueEnd - cueStart);
      starts[slot] = cueStart + (cueWidth * k) / Math.max(1, glyphCount);
      ends[slot] = cueEnd;
      known[slot] = true;
      covered += 1;
    }
    position = at + cue.text.length;
  }
  // 逐字时间轴没覆盖到的字：不早于左侧最近一个已知字的结束，
  // 否则这些字会按均分估算提前露头，出现「灰字先冒出来」。
  let cursor = line.timeMs;
  for (let i = 0; i < total; i += 1) {
    if (known[i]) cursor = Math.max(cursor, ends[i]);
    else if (starts[i] < cursor) starts[i] = cursor;
  }
  /*
   * 兜底：覆盖不到一半、或者整句的起点全挤在一次呼吸里（< min(320ms, 35% 行长)），
   * 就按整句时长均分，并且给每字至少留 64ms 的错位 —— 宁可慢一点，
   * 也要让每个字是「一个字一个字」出来的，而不是整句一起亮。
   */
  let min = Number.POSITIVE_INFINITY;
  let max = 0;
  for (let i = 0; i < total; i += 1) {
    if (!known[i]) continue;
    min = Math.min(min, starts[i]);
    max = Math.max(max, starts[i]);
  }
  const spread = Number.isFinite(min) ? max - min : 0;
  if (covered < total * 0.5 || spread < Math.min(320, span * 0.35)) return even();
  return starts;
}

/**
 * 给编辑器用的探针：这一行每个字的入场起点（绝对 ms），
 * 和渲染用的是同一套 glyphStarts，时间轴上看到的和画面里跑的一致。
 */
export function lineGlyphStarts(line: LumiereSongInput['lines'][number]): number[] {
  const text = (line.text ?? '').trim();
  const count = Array.from(text).length;
  if (count === 0) return [];
  return glyphStarts(text, line, count).map((start) => Math.round(start));
}

function indexAt(lines: LumiereSongInput['lines'], ms: number): number {
  let index = -1;
  for (let i = 0; i < lines.length; i += 1) {
    if (ms >= lines[i].timeMs) index = i;
    else break;
  }
  return index;
}

function mixColor(sung: number): string {
  const k = clamp01(sung);
  const r = Math.round(UNSUNG_RGB[0] + (SUNG_RGB[0] - UNSUNG_RGB[0]) * k);
  const g = Math.round(UNSUNG_RGB[1] + (SUNG_RGB[1] - UNSUNG_RGB[1]) * k);
  const b = Math.round(UNSUNG_RGB[2] + (SUNG_RGB[2] - UNSUNG_RGB[2]) * k);
  return `rgb(${r} ${g} ${b})`;
}

/** 没设过参数的预设共用一个空表，避免每帧每字分配对象。 */
const EMPTY_PARAMS: Record<string, number> = {};

export function createTextEngine(options: TextEngineOptions): TextEngine {
  let song: LumiereSongInput | null = null;
  let lastIndex = -2;
  let lastMs = Number.NaN;
  let exitIndex = -1;
  let exitAnchorMs = 0;
  let jumpFadeAt = 0;
  let jumpFade = 1;
  let started = false;
  // 镜头跟随是一台「有惯性」的机器：目标来自布局中心，画面按时间常数追上去。
  const cache = new Map<string, LineLayout>();
  const startsCache = new Map<string, number[]>();
  /** 曲线求值器缓存：同一套动效的同一相位只解一次参数，之后每帧直接查。 */
  const curveCache = new Map<string, (x: number) => number>();

  /** 收尾弹性：没存就用默认弹簧；strength = 0 等于曲线到点硬停。 */
  const springAt = (presetId: string, phase: 'enter' | 'exit'): SpringTail => {
    if (options.springsEnabled?.() === false) return { ...SPRING_DEFAULT_TAIL, strength: 0 };
    return normalizeSpring(options.springFor?.(presetId, phase)) ?? SPRING_DEFAULT_TAIL;
  };

  /**
   * 曲线求值 + 尾巴：t ≤ 1 走曲线；t > 1 在曲线终点叠一条阻尼余弦，
   * 幅度跟弹性强度走，衰减 4.2、频率 1.25 —— 冲过头、回弹、收住。
   */
  const easeAt = (presetId: string, phase: 'enter' | 'exit', preset: TextPreset, t: number): number => {
    return easedProgress(curveAt(presetId, phase, preset), springAt(presetId, phase), t);
  };

  const curveAt = (presetId: string, phase: 'enter' | 'exit', preset: TextPreset): ((x: number) => number) => {
    const fallback = phase === 'exit' ? CUBIC_EASE_IN : CUBIC_EASE_OUT;
    const own: Curve = options.curveFor?.(presetId, phase) ?? preset.curve?.[phase] ?? fallback;
    const tag = isElasticCurve(own) ? `e${own.cycles.toFixed(2)}/${own.decay.toFixed(2)}` : own.join(',');
    const key = `${presetId}|${phase}|${tag}`;
    let found = curveCache.get(key);
    if (!found) {
      found = evaluateCurve(own);
      if (curveCache.size > 64) curveCache.clear();
      curveCache.set(key, found);
    }
    return found;
  };

  const getLayout = (text: string, width: number, height: number, layoutOptions: TextLayoutOptions): LineLayout => {
    const key = [
      Math.round(width),
      Math.round(height),
      layoutOptions.sizeScale.toFixed(3),
      layoutOptions.letterSpacing.toFixed(3),
      text,
    ].join('|');
    let layout = cache.get(key);
    if (!layout) {
      layout = layoutLine(text, width, height, layoutOptions);
      if (cache.size > 24) cache.clear();
      cache.set(key, layout);
    }
    return layout;
  };

  /** 每句的逐字时间表只跟歌词有关，跟尺寸无关；按句缓存，换歌时清空。 */
  const getStarts = (text: string, line: LumiereSongInput['lines'][number]): number[] => {
    const count = Array.from(text).length;
    const key = `${line.timeMs}|${line.durationMs}|${count}|${text}`;
    let starts = startsCache.get(key);
    if (!starts) {
      starts = glyphStarts(text, line, count);
      if (startsCache.size > 24) startsCache.clear();
      startsCache.set(key, starts);
    }
    return starts;
  };

  return {
    setSong(input: LumiereSongInput | null): void {
      if (input === song) return;
      song = input;
      lastIndex = -2;
      lastMs = Number.NaN;
      exitIndex = -1;
      started = false;
      jumpFade = 1;
      cache.clear();
      startsCache.clear();
    },

    invalidate(): void {
      cache.clear();
    },

    sample(now: number, playerMs: number): TextFrame | null {
      if (!song || song.lines.length === 0) return null;
      const lines = song.lines;
      const ms = playerMs - (song.lyricOffsetMs || 0);
      const preset = options.preset();
      const presetFor = (index: number, count: number): TextPreset => options.presetFor?.(index, count) ?? preset;
      const layoutOptions = options.layout();
      const reduced = options.reducedMotion?.() ?? false;
      const blink = options.blink?.() ?? null;
      const blurFx = options.blurFx?.() ?? null;
      const enterMs = Math.max(80, layoutOptions.enterMs > 0 ? layoutOptions.enterMs : preset.enterMs);

      const view = options.viewport();
      const width = Math.max(1, view.width);
      const height = Math.max(1, view.height);
      const short = Math.min(width, height);

      // 跳播 / 切歌：清掉出场残影；首次出像不淡入，之后才做 220ms 整层淡入。
      const jumped = !Number.isFinite(lastMs) || Math.abs(ms - lastMs) > 1200;
      if (jumped) {
        exitIndex = -1;
        if (started) jumpFadeAt = now;
        started = true;
      }

      const index = indexAt(lines, ms);
      if (index !== lastIndex) {
        if (!jumped && index === lastIndex + 1 && lastIndex >= 0) {
          // 连续下一句：把上一句留在场上走完自己的出场，不重置、不重播。
          exitIndex = lastIndex;
          const leaving = lines[lastIndex];
          const exitShift = leaving ? options.lineTimingFor?.(leaving.timeMs)?.exitShift ?? 0 : 0;
          exitAnchorMs = (lines[index]?.timeMs ?? ms) + exitShift;
        } else {
          exitIndex = -1;
        }
        lastIndex = index;
      }
      lastMs = ms;

      jumpFade = jumpFadeAt > 0 ? clamp01((now - jumpFadeAt) / JUMP_FADE_MS) : 1;
      if (jumpFade >= 1) jumpFadeAt = 0;

      const line = index >= 0 ? lines[index] : null;
      const showTitle = index < 0;
      const text = (showTitle ? (song.title || 'BETA') : (line?.text ?? '')).trim();
      const lineStart = line?.timeMs ?? 0;
      const lineShiftNow = line ? options.lineTimingFor?.(lineStart)?.shift ?? 0 : 0;
      const enter = reduced || showTitle ? 1 : clamp01((ms - lineStart - lineShiftNow) / enterMs);
      const live = line ? clamp01((ms - lineStart) / Math.max(1, line.durationMs)) : 1;

      // 逐字出现是默认行为：每个字只在它自己的演唱起点入场，没唱到的字 alpha 为 0、不上画布。
      // 每个字可以有自己的预设，所以入场时长与 preroll 都按字取。
      const timingOf = (glyphIndex: number): { shift: number; enterMs?: number } => {
        const tuned = options.timingFor?.(glyphIndex);
        return { shift: tuned?.shift ?? 0, enterMs: tuned?.enterMs };
      };
      // 某一行里某个字的入场进度：按这一行自己的逐字时间轴算。
      // 出场层也要用它——不然上一行入场弹簧还在回弹时被强行按到 enter = 1，看着就是卡一下。
      const progressFor = (
        source: LumiereSongInput['lines'][number] | null,
        sourceText: string,
        at: number,
        glyphIndex: number,
        msOf: number,
        preroll: boolean,
        tail: boolean,
      ): number => {
        if (!source) return 1;
        // tail = 这套动效有收尾弹性：进度允许越过 1，让 ease() 接住后面的弹簧段。
        const shape = (ratio: number): number => (tail ? Math.max(0, ratio) : clamp01(ratio));
        const lineShift = options.lineTimingFor?.(source.timeMs)?.shift ?? 0;
        const shift = timingOf(glyphIndex).shift + lineShift;
        if (preroll) return shape((at - source.timeMs - shift) / msOf);
        const start = (getStarts(sourceText, source)[glyphIndex] ?? source.timeMs) + shift;
        // 减少动效：不淡入，但也不提前露字——唱到哪个字才让哪个字出现。
        if (reduced) return at >= start ? 1 : 0;
        return shape((at - start) / msOf);
      };
      const enterAt = (glyphIndex: number, msOf: number, preroll: boolean, tail: boolean): number => {
        if (showTitle) return 1;
        return progressFor(line, text, ms, glyphIndex, msOf, preroll, tail);
      };

      /*
       * 出场层：每套退场动效的时长不同（320–480ms），所以不能按单一时长到点就清场，
       * 否则挑中的长退场会被截断。这里只等到 EXIT_LIMIT_MS（最长退场走完）再收回。
       */
      let exitLine: LumiereSongInput['lines'][number] | null = null;
      let exiting = false;
      if (exitIndex >= 0 && exitIndex < lines.length) {
        exitLine = lines[exitIndex];
        exiting = !reduced;
        if (reduced || ms - exitAnchorMs > EXIT_LIMIT_MS) {
          exitIndex = -1;
          exitLine = null;
          exiting = false;
        }
      }
      const exit = reduced && exitLine ? 1 : 0;

      const lineStarts = line ? getStarts(text, line) : null;

      const glyphs: Glyph[] = [];
      const amp = Math.min(3, Math.max(0.2, options.motionScale?.() ?? 1));

      const append = (
        layout: LineLayout,
        state: {
          /** 非 null 时整行强制用这个入场进度；null 表示按字算。 */
          enter: number | null;
          /** 自定义「按字入场进度」算法（出场层用上一行自己的时间轴，弹簧能接着走完）。 */
          enterOf?: (glyphIndex: number, msOf: number, preroll: boolean, tail: boolean) => number;
          /** 这一层是不是出场层（出场进度按每个字自己的退场预设算，不在这里传）。 */
          exiting: boolean;
          live: number;
          sung: number;
          ms: number;
          durationMs: number;
          /** 整句的入场时长覆盖（0 = 跟随预设/全局）。 */
          lineEnterMs?: number;
          /** 整句的退场时长覆盖（0 = 跟随预设/全局）。 */
          lineExitMs?: number;
          /** 这一层用的是哪一句：镜头关键帧按它自己的时间取。 */
          sourceMs: number;
          /** 落点种子用的时间：拆句时用原句的时间，整句只落一个位置。 */
          seedMs: number;
        },
      ): void => {
        for (const base of layout.glyphs) {
          if (base.ch.trim().length === 0) continue;
          // 每个字可以有自己的预设：入场时长、preroll、位姿全按字取。
          const glyphPreset = presetFor(base.index, base.count);
          const lineEnter = state.lineEnterMs && state.lineEnterMs > 0 ? state.lineEnterMs : 0;
          const glyphEnterMs = Math.max(
            80,
            timingOf(base.index).enterMs
              ?? (lineEnter > 0 ? lineEnter : layoutOptions.enterMs > 0 ? layoutOptions.enterMs : glyphPreset.enterMs),
          );
          const preroll = glyphPreset.preroll === true;
          const springOn = springAt(glyphPreset.id, 'enter').strength > 0;
          const enter = state.enter ??
            (state.enterOf ?? enterAt)(base.index, glyphEnterMs, preroll, springOn);
          const sing = clamp01(state.sung - base.index);
          const baseContext = {
            index: base.index,
            count: base.count,
            u: base.count > 1 ? base.index / (base.count - 1) - 0.5 : 0,
            live: state.live,
            sing,
            sung: sing >= 1,
            ms: state.ms,
            durationMs: state.durationMs,
            reduced,
          };
          // 入场：只让它看见入场进度（exit 固定 0），出场由另一套预设负责。
          const enterContext: GlyphContext = {
            ...baseContext,
            enter,
            stagger: preroll ? glyphPreset.stagger : 0,
            exit: 0,
            params: options.tuneFor?.(glyphPreset.id) ?? EMPTY_PARAMS,
            ease: (phase, t) => easeAt(glyphPreset.id, phase, glyphPreset, t),
          };
          const enterPose = glyphPreset.pose(enterContext);
          const exitPreset = state.exiting ? options.exitPresetFor?.(base.index) ?? null : null;
          let pose = enterPose;
          if (exitPreset) {
            // 退场：进场已到位（enter = 1），只把出场进度交给退场预设；
            // 两套位姿叠加：位移/旋转/模糊相加、缩放相乘、透明度相乘。
            const lineExit = state.lineExitMs && state.lineExitMs > 0 ? state.lineExitMs : 0;
            const glyphExitMs = Math.max(
              80,
              lineExit > 0 ? lineExit : layoutOptions.exitMs > 0 ? layoutOptions.exitMs : exitPreset.exitMs,
            );
            // 逐字随机退场：同一个字每帧的偏移一样（哈希，不用 Math.random），换句才换一份。
            const spreadMs = Math.max(0, options.exitSpread?.() ?? 0);
            const exitOffset = spreadMs > 0 ? hash01(base.index, base.count + 53) * spreadMs : 0;
            const exitRatio = (ms - exitAnchorMs - exitOffset) / glyphExitMs;
            const ownExit = reduced ? 1
              : springAt(exitPreset.id, 'exit').strength > 0 ? Math.max(0, exitRatio) : clamp01(exitRatio);
            const exitContext: GlyphContext = {
              ...baseContext,
              enter: 1,
              stagger: 0,
              exit: ownExit,
              params: options.tuneFor?.(exitPreset.id) ?? EMPTY_PARAMS,
              ease: (phase, t) => easeAt(exitPreset.id, phase, exitPreset, t),
            };
            const exitPose = exitPreset.pose(exitContext);
            pose = {
              dx: enterPose.dx + exitPose.dx,
              dy: enterPose.dy + exitPose.dy,
              rot: enterPose.rot + exitPose.rot,
              scale: enterPose.scale * exitPose.scale,
              alpha: enterPose.alpha * exitPose.alpha,
              blur: enterPose.blur + exitPose.blur,
            };
          }
          /*
           * 闪烁只作用于正在入场的那一行：出场层已经在走退场节奏，再叠一次会闪得莫名。
           * 起点用这个字自己的演唱起点，节奏固定，和基础动效的时长/曲线无关。
           */
          let alpha = clamp01(pose.alpha);
          let extraBlur = 0;
          const startAt = lineStarts ? lineStarts[base.index] ?? lineStart : lineStart;
          if (!state.exiting && blink && !showTitle) {
            alpha *= blinkGate(blink, ms - startAt, base.index, base.count);
          }
          /*
           * 模糊层：入场从 enterPx 收到 0、出场从 0 涨到 exitPx，
           * 各自的时长是它自己的，不跟随预设的 enterMs / exitMs。
           */
          if (blurFx) {
            if (state.exiting) {
              extraBlur = blurFx.exitPx * clamp01((ms - exitAnchorMs) / Math.max(20, blurFx.exitMs));
            } else if (!showTitle) {
              extraBlur = blurFx.enterPx * (1 - clamp01((ms - startAt) / Math.max(20, blurFx.enterMs)));
            }
          }
          glyphs.push({
            index: base.index,
            count: base.count,
            bx: width / 2 + base.x,
            by: height * 0.47 + base.y,
            rx: width / 2 + base.x,
            ry: height * 0.47 + base.y,
            ch: base.ch,
            x: width / 2 + base.x + pose.dx * base.size * amp,
            y: height * 0.47 + base.y + pose.dy * base.size * amp,
            size: base.size,
            rot: pose.rot * amp,
            scale: 1 + (pose.scale - 1) * amp,
            alpha: alpha * jumpFade,
            blur: (layoutOptions.softFocus ? Math.max(0, pose.blur) : 0) + Math.max(0, extraBlur),
            color: mixColor(sing),
          });
        }
      };

      if (exitLine) {
        const exitText = (exitLine.text ?? '').trim();
        append(getLayout(exitLine.text, width, height, layoutOptions), {
          // 不写死 1：让上一行自己的入场弹簧继续走完，退场叠在上面，交接才不卡。
          enter: null,
          enterOf: (glyphIndex, msOf, preroll, tail) =>
            progressFor(exitLine, exitText, ms, glyphIndex, msOf, preroll, tail),
          exiting,
          lineEnterMs: options.lineTimingFor?.(exitLine.timeMs)?.enterMs ?? 0,
          lineExitMs: options.lineTimingFor?.(exitLine.timeMs)?.exitMs ?? 0,
          sourceMs: exitLine.timeMs,
          seedMs: exitLine.segOriginMs ?? exitLine.timeMs,
          live: 1,
          sung: Array.from(exitLine.text).length,
          ms: Math.max(0, ms - exitLine.timeMs),
          durationMs: exitLine.durationMs,
        });
      }

      if (text.length > 0) {
        append(getLayout(text, width, height, layoutOptions), {
          enter: null,
          exiting: false,
          live,
          sung: line ? sungCount(line, ms) : Array.from(text).length,
          ms: Math.max(0, ms - lineStart),
          durationMs: line?.durationMs ?? 0,
          sourceMs: line?.timeMs ?? 0,
          seedMs: line?.segOriginMs ?? line?.timeMs ?? 0,
        });
      }

      const captionText = showTitle ? (song.artist || null) : (line?.translation || null);
      const caption = layoutOptions.showTranslation && captionText ? captionText : null;

      return {
        width,
        height,
        line: index,
        font: fontFamilyOf(text || song.title || 'BETA'),
        glyphs,
        caption,
        captionAlpha: clamp01(enter * (1 - exit)) * jumpFade,
        captionSize: Math.max(13, short * 0.026),
      };
    },

    dispose(): void {
      song = null;
      cache.clear();
      exitIndex = -1;
      jumpFadeAt = 0;
    },
  };
}

/** 最简 2D 消费：任何 canvas 舞台都可以直接用它，也可以只拿 frame.glyphs 自己画。 */
export function paintFrame(ctx: CanvasRenderingContext2D, frame: TextFrame, dpr: number): void {
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, frame.width, frame.height);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  for (const glyph of frame.glyphs) {
    if (glyph.alpha <= 0.004) continue;
    ctx.save();
    ctx.globalAlpha = glyph.alpha;
    ctx.translate(glyph.x, glyph.y);
    if (glyph.rot !== 0) ctx.rotate(glyph.rot);
    if (glyph.scale !== 1) ctx.scale(glyph.scale, glyph.scale);
    ctx.font = `${glyph.size}px ${frame.font}`;
    if (glyph.blur > 0.08) ctx.filter = `blur(${glyph.blur.toFixed(2)}px)`;
    ctx.fillStyle = glyph.color;
    ctx.fillText(glyph.ch, 0, 0);
    ctx.restore();
  }

  if (frame.caption && frame.captionAlpha > 0.004) {
    ctx.save();
    ctx.globalAlpha = frame.captionAlpha;
    ctx.font = `${frame.captionSize}px ${frame.font}`;
    ctx.fillStyle = '#8a8175';
    ctx.fillText(frame.caption, frame.width / 2, frame.height * 0.87, frame.width * 0.8);
    ctx.restore();
  }
  ctx.filter = 'none';
}
