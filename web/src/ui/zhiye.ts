/**
 * 「零散」播放效果舞台 —— 散句 · 运镜 · 唱到才拼。
 *
 * 画面语汇：
 *   - 整张「纸」比屏幕大得多：每一句歌词都散在自己的一块地方（锚点按黄金角螺旋铺开），
 *     句子里的字在锚点周围散着，四周还堆着这首歌的其它字；
 *   - 镜头跟着当前句走：临近下一句就提前起程，远处的字小、走得慢，近处的大、走得快
 *     —— 1 点透视带来的视差；镜头在 x/y/z 三个方向一起动，散字铺在镜头前后，
 *     所以歌词是从字堆里穿出来的：前面的字挡它，后面的字被它挡；
 *   - 镜头还会左右转（绕竖轴）：转到哪个方向都是「转头看」，四周的字跟着甩过去，
 *     而正在唱的这一句始终正对镜头 —— 文字永远与镜头对齐，不会被转歪；
 *   - 到了这一句，每个字在自己的演唱时刻才从散字里飞出来落到句位上，
 *     一句话是跟着唱一句一句拼齐的；
 *   - 唱完（下一句开始）这一句就地打散，字飞回散位，和周围的字混在一起。
 *
 * 性能约束（这一版的重点）：
 *   - 每帧只碰看得见的东西：先按句锚点整句剔除，再按字的屏幕位置剔除；
 *   - 三角函数走 1024 项查表，字体串与姿态对象预先备好，不逐帧造对象/字符串；
 *   - 压暗层离屏预渲染，逐帧只 drawImage（整屏径向渐变填充是慢的）；
 *   - dpr 封顶 1.5：这一档满屏都是字，像素面积直接决定 fillText 的代价。
 *
 * 舞台契约（is-on / is-ready / is-content / is-painted / is-covered）与播放时钟
 * 与其它舞台完全一致，改视觉效果时不用碰。
 */

import { onPlayer, playerState } from './player';
import type { LumiereSongInput, LumiereStage } from './lyricStage';
import { lyricFontStack, onLyricFont } from './lyricFont';
import { extractLyricKeywords, type LyricKeyword } from './keywords';
import { isLyricEffectTransparent, onLyricEffectTransparency } from './lyricTransparency';
import '../styles/lyricTransparencyB.css';

/** 关掉时先让 CSS 淡出，再清画布（与其它舞台同节奏）。 */
const TEARDOWN_MS = 700;

const INK = '43,38,32';
/** 深色纸上的浅墨。 */
const INK_LIGHT = '236,231,220';
const LYRIC_FALLBACK = '"Songti SC","SimSun","Noto Serif SC",Georgia,serif';


/** 透视：screen = 中心 + (世界 - 镜头) * zoom * f/(f+depth)，depth = 字的 z - 镜头的 z。 */
const FOCAL = 900;
/** 整张纸在 z 轴上的厚度：镜头在 ±520 之间走，散字铺满更厚的一层。 */
const Z_MIN = -1100;
const Z_MAX = 1700;
/** 墨色可以跟着底色翻成浅色；浓淡预先做成表，每帧拼 rgba 字符串也是开销。 */
const inkStylesFor = (ink: string): string[] => {
  const out: string[] = [];
  for (let i = 0; i <= 50; i += 1) out.push(`rgba(${ink},${(i / 50).toFixed(2)})`);
  return out;
};

/** 一帧里最远的字小于这个屏幕尺寸就不画：看不出是字，只是噪点。 */
const MIN_DRAWN_PX = 9;

/* ── 三角函数查表：每帧几百上千次，Math.sin 比查表贵一个量级 ───────── */
const LUT_SIZE = 1024;
const LUT_SCALE = LUT_SIZE / (Math.PI * 2);
const SIN_TABLE = new Float32Array(LUT_SIZE);
for (let i = 0; i < LUT_SIZE; i += 1) SIN_TABLE[i] = Math.sin((i / LUT_SIZE) * Math.PI * 2);
const sinLut = (x: number): number => {
  let index = (x * LUT_SCALE) | 0;
  index %= LUT_SIZE;
  if (index < 0) index += LUT_SIZE;
  return SIN_TABLE[index];
};
const cosLut = (x: number): number => sinLut(x + Math.PI / 2);

/** 一句里一个字的时间窗（歌词原始时间，未加偏移）。 */
interface GlyphTiming {
  ch: string;
  start: number;
  end: number;
}

type SongLine = LumiereSongInput['lines'][number];

const textOf = (line: SongLine): string => line.text ?? '';

/** 32 位整数哈希，返回 0..1：同一组参数永远同一个值。 */
function hash(a: number, b: number, c: number): number {
  let h = (Math.imul(a | 0, 0x9e3779b1) ^ Math.imul(b | 0, 0x85ebca6b) ^ Math.imul(c | 0, 0xc2b2ae35)) | 0;
  h ^= h >>> 15;
  h = Math.imul(h, 0x2545f491);
  h ^= h >>> 13;
  return (h >>> 0) / 4294967296;
}

/**
 * 重点词：和其它歌词效果同一套规则 —— 整首歌里反复出现的长词（`ui/keywords.ts`）。
 * 这里只负责把词映射回「这一行第几个字」，颜色直接取提取结果，不再自己猜。
 * 返回与字符一一对应的颜色数组，'' 表示普通墨色。
 */
function keywordMask(text: string, keywords: LyricKeyword[]): string[] {
  const chars = Array.from(text);
  const out: string[] = chars.map(() => '');
  if (keywords.length === 0) return out;
  const paint = (from: number, length: number, color: string): void => {
    for (let i = from; i < from + length && i < out.length; i += 1) out[i] = color;
  };
  for (const keyword of keywords) {
    if (keyword.latin) {
      const body = keyword.text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const re = new RegExp(`(?<![A-Za-z'\u2019])${body}(?![A-Za-z'\u2019])`, 'gi');
      let match: RegExpExecArray | null;
      while ((match = re.exec(text)) !== null) {
        const from = Array.from(text.slice(0, match.index)).length;
        paint(from, Array.from(match[0]).length, keyword.color);
        if (match.index === re.lastIndex) re.lastIndex += 1;
      }
    } else {
      let from = 0;
      let at = text.indexOf(keyword.text, from);
      while (at >= 0) {
        paint(Array.from(text.slice(0, at)).length, Array.from(keyword.text).length, keyword.color);
        from = at + keyword.text.length;
        at = text.indexOf(keyword.text, from);
      }
    }
  }
  return out;
}

/** words[] 缺失或不完整时，按整行时长均分。 */
function fallbackTiming(line: SongLine, spanMs: number): GlyphTiming[] {
  const chars = Array.from(textOf(line));
  const count = Math.max(1, chars.length);
  const span = Math.max(200, spanMs);
  return chars.map((ch, index) => ({
    ch,
    start: line.timeMs + (span * index) / count,
    end: line.timeMs + (span * (index + 1)) / count,
  }));
}

/** 把 words[] 摊成逐字时间；拼回来和整行对不上就退回均分。 */
function timingOf(line: SongLine, spanMs: number): GlyphTiming[] {
  const words = line.words ?? [];
  if (words.length === 0) return fallbackTiming(line, spanMs);
  const out: GlyphTiming[] = [];
  for (const word of words) {
    if (word.spaceBefore) out.push({ ch: ' ', start: word.startMs, end: word.startMs });
    const chars = Array.from(word.text ?? '');
    const span = Math.max(1, word.endMs - word.startMs);
    chars.forEach((ch, index) => out.push({
      ch,
      start: word.startMs + (span * index) / chars.length,
      end: word.startMs + (span * (index + 1)) / chars.length,
    }));
  }
  const flat = (value: string): string => value.replace(/\s+/g, '');
  if (flat(out.map((item) => item.ch).join('')) !== flat(textOf(line))) return fallbackTiming(line, spanMs);
  return out;
}

/** 页面上的一个字：home 是它在纸上的散位，seat 是它在句子里的位置。 */
interface Entry {
  /** 属于第几句；散字为 -1 */
  line: number;
  ch: string;
  /** 预拼好的字体串：每帧拼模板字符串是纯浪费 */
  fontHome: string;
  /** 落座后这颗字自己的倾角（弧度），包含整句倾角。 */
  sRot: number;
  fontSeat: string;
  /** 散位（世界坐标） */
  hx: number;
  hy: number;
  hSize: number;
  hAlpha: number;
  hRot: number;
  /** 句位（世界坐标）：只在 line >= 0 时有效 */
  sx: number;
  sy: number;
  sSize: number;
  /** 中间尺寸的字体串缓存（键是 0.5px 取整后的字号） */
  fontCache: Map<number, string>;
  /** 离屏字形：一个字的形状不变，画一次就够，之后只 blit */
  sprite: HTMLCanvasElement | null;
  spriteFor: number;
  spriteRot: number;
  spriteDpr: number;
  /** 散字的寿命：出生时刻、总寿命、淡入淡出时长、自转速度与幅度 */
  bornAt: number;
  lifeMs: number;
  fadeInMs: number;
  fadeOutMs: number;
  spinW: number;
  spinAmp: number;
  /** 绕 x 轴的摆动：振幅 + 角速度（弧度/毫秒） */
  spinAX: number;
  spinWX: number;
  /** 绕 y 轴的摆动 */
  spinAY: number;
  spinWY: number;
  /** 演唱时间（原始歌词时间），决定何时起飞、何时点亮 */
  startMs: number;
  endMs: number;
  /** 起飞提前量 */
  flyLead: number;
  /** 打散时刻 */
  releaseAt: number;
  /** 重点词：括号内、英文单词、数字。用封面色点亮，不跟着墨色走。 */
  /** 重点词颜色（'' 表示普通墨色）。 */
  accentColor: string;
  /** 这颗字在本行文本里的下标（含空格），重点词按它对齐。 */
  ci: number;
  /** 这一句是被「等太久」触发自散的：慢速散开并一路淡到没有。 */
  idleDissolve: boolean;
  /** 这颗字自己的退散延迟（相对 releaseAt），做出从左到右的波 */
  releaseDelay: number;
  /** 景深：0 = 焦点平面，越大越远 */
  z: number;
  driftAmp: number;
  driftPhase: number;
}

/** 画一个字的入参（算好的姿态）。对象复用，避免每帧造几百个。 */
interface Pose {
  x: number;
  y: number;
  size: number;
  /** 绕 z 轴（画面内的平面旋转） */
  rot: number;
  /** 绕 x 轴（俯仰，字的上沿朝里 / 朝外压扁） */
  rotX: number;
  /** 绕 y 轴（偏航，字的左右两边收拢） */
  rotY: number;
  alpha: number;
  seated: number;
  active: boolean;
}

import {
  ZHIYE_SETTINGS_EVENT,
  zhiyeSettings,
  type ZhiyeSettings,
} from './zhiyeSettings';

export interface ZhiyeStageOptions {
  /** 设置面板里的预览：用合成时钟跑，不跟播放器。 */
  preview?: { clock: (now: number) => number; settings?:()=>ZhiyeSettings };
}

export function createZhiyeStage(options?: ZhiyeStageOptions): LumiereStage {
  const root = document.createElement('div');
  root.className = 'lyrics-stage is-zhiye';
  const canvas = document.createElement('canvas');
  canvas.className = 'zhiye-canvas';
  root.append(canvas);
  const ctx = canvas.getContext('2d', { alpha: true });

  let disposed = false;
  let active = false;
  let raf = 0;
  let teardownTimer = 0;
  let painted = false;

  let width = 1;
  let height = 1;
  /** 上次铺世界时的舞台尺寸：尺寸变一大截要重铺，否则整首歌都落在画外。 */
  let builtW = 0;
  let builtH = 0;
  let dpr = 1;
  /** 画面边缘多宽的范围里让字淡入淡出（像素）。 */
  let edgeFadePx = 48;

  let song: LumiereSongInput | null = null;
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  /** 活设置：面板拖动时会被换成草稿，这里跟着事件刷新。 */
  let settings: ZhiyeSettings = options?.preview?.settings?.()??zhiyeSettings();
  const onSettings = (): void => {
    const next = options?.preview?.settings?.()??zhiyeSettings();
    const densityChanged = next.density !== settings.density;
    // 字号现在由滑杆算进排版，改完必须重排：否则已落座的句子还留着旧字号。
    const seatChanged =
      next.cameraZoom !== settings.cameraZoom || next.sizeScale !== settings.sizeScale;
    settings = next;
    rebuildEase();
    if (seatChanged) {
      seatedLines.clear();
      lastLineIndex = -2;
    }
    // 密度是建网格时定的，改完得重铺整张纸（字会重新散开，可以接受）。
    if (densityChanged && song) buildWorld(song);
    // 冻结中改设置：先把循环叫醒画一帧，新值才看得见。
    resume();
  };
  if(!options?.preview)window.addEventListener(ZHIYE_SETTINGS_EVENT, onSettings);

  /** 每句一组字（含座位），散字单列。 */
  let lineEntries: Entry[][] = [];
  /** 每句排好后的总宽度（世界单位）：镜头从左到右跟随的量程 */
  let lineWidths: number[] = [];
  /** 散字重生要用：字池（本首歌里的字）与散布半径 */
  let worldChars: string[] = [];
  let worldReachX = 940;
  let worldReachY = 640;
  let fillers: Entry[] = [];
  /** 每句在纸上的锚点（世界坐标，含景深）。 */
  let anchors: { x: number; y: number; z: number; yaw: number; roll: number }[] = [];
  /** 每帧的绘制表：散字与正在唱的三句进同一张深度表，从远到近一起排。 */
  const drawEntries: Entry[] = [];
  const drawPoses: Pose[] = [];
  const drawDepths: number[] = [];
  /** 转头三角每帧只算一次；以及同一字体连续画时不重复赋值。 */
  let cosYaw = 1;
  let sinYaw = 0;
  let lastFont = '';
  /** 座位懒算：某句第一次成为当前句（或下一句）时才算这一行排版。 */
  const seatedLines = new Set<number>();

  /**
   * 播放时钟：自己走、慢慢对齐播放器（与 textbeta / huayu 同一套判据）。
   * 播放器每 100–250ms 才报一次位置，硬贴会把逐字点亮跳过去；|差| > 400ms 才算跳播，硬对一次。
   */
  let clockMs = 0;
  let clockNow = 0;
  let lastReported = -1;
  let lastAdvanceAt = 0;
  const clockAt = (now: number): number => {
    const state = playerState();
    const reported = Number.isFinite(state.positionMs) ? Math.max(0, state.positionMs) : 0;
    const step = clockNow > 0 ? Math.min(200, Math.max(0, now - clockNow)) : 0;
    clockNow = now;
    const advancing = lastReported >= 0 && reported !== lastReported;
    if (advancing) lastAdvanceAt = now;
    lastReported = reported;
    const frozen = !state.playing && !advancing && now - lastAdvanceAt > 420;
    frozenRealtime = frozen;
    if (frozen) {
      clockMs = reported;
      return clockMs;
    }
    const rate = state.playing && Number.isFinite(state.rate) && state.rate > 0 ? state.rate : 1;
    clockMs += step * rate;
    const delta = reported - clockMs;
    if (Math.abs(delta) > 400) clockMs = reported;
    else if (delta > 0) clockMs += Math.min(6 * Math.max(1, rate), delta * 0.15);
    else clockMs += Math.max(-0.6, delta * 0.06);
    return Math.max(0, clockMs);
  };

  /* ── 世界 ─────────────────────────────────────────────────────── */

  const spanOf = (line: SongLine | undefined, next: SongLine | undefined): number => {
    if (!line) return 0;
    if (line.durationMs > 0) return line.durationMs;
    if (next && next.timeMs > line.timeMs) return next.timeMs - line.timeMs;
    return Math.max(400, Array.from(textOf(line)).length * 260);
  };

  /** 一句在纸上的落点：黄金角螺旋，随着歌往下走镜头一路往外走。 */
  /** 每句自己的 roll 角（弧度）：句子绕视线侧倾，镜头再跟着转过去。 */
  const rollOf = (index: number): number =>
    ((hash(index, 97, 7) - 0.5) * 2) * settings.rollRange * (Math.PI / 180);

  /**
   * 这一句离上一句该走多远：按两句的时间间隔缩放。
   * 间隔 1 秒以内几乎贴着上一句落（连续快句不甩镜头），5–6 秒以上才按整幅纸散开。
   * 用 log 而不是线性：流行歌里 1.5–3 秒的间隔最多，这一段要能拉开手感差别，
   * 而 8 秒的间奏和第 6 秒不该再差出两倍距离。
   */
  const gapWeight = (gapMs: number): number =>
    Math.max(0.1, Math.min(1, Math.log2(1 + Math.max(0, gapMs) / 700) / 3));

  const anchorStep = (gapMs: number, spread: number): number => spread * 0.66 * gapWeight(gapMs);

  const anchorOf = (
    index: number,
    radius: number,
    depth: number,
  ): { x: number; y: number; z: number; yaw: number; roll: number } => {
    const spread = Math.max(360, Math.min(width, height) * 0.62);
    const angle = index * 2.399963229728653 + hash(index, 3, 1) * 0.8;
    const r = Math.min(spread * 2.6, radius);
    // 每句自己的景深：由上一句的纵深按间隔挪一小步（不是整幅重掷）。
    const z = depth;
    // 每句自带一个「朝向」：镜头飞到这儿时顺便转个方向，±32° 摆着走。
    const yaw = (hash(index, 71, 5) - 0.5) * 1.12;
    return { x: cosLut(angle) * r, y: sinLut(angle) * r * 0.72, z, yaw, roll: rollOf(index) };
  };

  /** 取某个字号下的字体串：飞行中字号每帧在变，按 0.5px 缓存，避免重复拼接。 */
  const fontAt = (entry: Entry, size: number): string => {
    const key = Math.round(size * 2) / 2;
    const hit = entry.fontCache.get(key);
    if (hit) return hit;
    const font = entry.fontHome.replace(/ [0-9]+(\.[0-9]+)?px /, ` ${Math.max(8, key).toFixed(1)}px `);
    if (entry.fontCache.size > 48) entry.fontCache.clear();
    entry.fontCache.set(key, font);
    return font;
  };

  /** 散字把静态倾角烘进图里；歌词字不烘，飞行中逐帧旋转。 */
  /**
   * 字面统一跟「快捷设置 → 歌词 → 歌词字体」走：和所有歌词效果共用同一份字体设置。
   * 不再自己在零散里选中文字体池——用户改了全局字体，这张纸也要跟着改。
   */
  const pickGlyphFont = (ch = ''): string => lyricFontStack(LYRIC_FALLBACK, ch, 'zhiye');

  const spritePad = (entry: Entry): number => (entry.line < 0 ? 1.45 : 1.18);

  /** 烘图时实际用了多大的方框（相对字号）：墨迹撑大过的字要按它换算显示尺寸。 */
  const spriteRatio = (entry: Entry): number =>
    entry.sprite && entry.spriteFor ? entry.sprite.width / dpr / entry.spriteFor : spritePad(entry);

  /**
   * 重新提取重点词并写给每一颗字。
   * 颜色来自封面（palette）或主题三色，和纯字档、房间档完全同一套；
   * 零散不再有自己的「重点词浓度」。
   */
  const refreshKeywords = (): void => {
    const lines = song?.lines ?? [];
    keywordList = extractLyricKeywords(lines, paletteNow.length ? paletteNow : null, [
      themeAccent,
      themePrimary,
      themeSecondary,
    ]);
    for (let i = 0; i < lineEntries.length; i += 1) {
      const line = lines[i];
      if (!line) continue;
      const mask = keywordMask(textOf(line), keywordList);
      for (const entry of lineEntries[i]) entry.accentColor = mask[entry.ci] ?? '';
    }
  };

  /** 把字画进一张离屏画布：之后只 blit，不再逐帧排版与栅格化。 */
  const spriteOf = (entry: Entry, bake: number, bakeRot: boolean, glow = false): HTMLCanvasElement | null => {
    const rotKey = (bakeRot ? 1 : 0) | (glow ? 2 : 0);
    if (
      entry.sprite &&
      entry.spriteFor === bake &&
      entry.spriteRot === rotKey &&
      entry.spriteDpr === dpr
    ) {
      return entry.sprite;
    }
    const layer = document.createElement('canvas');
    const lctx = layer.getContext('2d');
    if (!lctx) return null;
    const font = fontAt(entry, bake);
    const probeSide = Math.max(8, bake * spritePad(entry));
    const probePx = Math.max(4, Math.ceil(probeSide * dpr));
    layer.width = probePx;
    layer.height = probePx;
    lctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    lctx.font = font;
    lctx.textAlign = 'center';
    lctx.textBaseline = 'middle';
    /*
     * 字形的「墨迹」可以超出排版用的 advance 宽度：f、j、带长尾巴的手写体、
     * 斜体的右侧都会伸出去一点。方框只按 1.18em 画，这些字母会被切掉边缘。
     * 量一次墨迹盒，框取「em 方框」和「墨迹盒」里大的那个。
     */
    const metrics = lctx.measureText(entry.ch);
    const inkW = Math.abs(metrics.actualBoundingBoxLeft || 0) + Math.abs(metrics.actualBoundingBoxRight || 0);
    const inkH = Math.abs(metrics.actualBoundingBoxAscent || 0) + Math.abs(metrics.actualBoundingBoxDescent || 0);
    // 散字的倾角是烘进图里的，转过的方框要按对角线算。
    const inkSide = Math.max(inkW, inkH) * (bakeRot ? 1.45 : 1.06);
    // 光晕是按烘焙尺寸算的模糊半径，要把这笔余量一起算进方框，否则边上的光会被切掉。
    const glowPx = glow ? Math.max(6, bake * 0.3) : 0;
    const sideCss = Math.max(8, probeSide, inkSide + bake * 0.04, inkSide + glowPx * 2.4);
    const px = Math.max(4, Math.ceil(sideCss * dpr));
    if (px !== layer.width) {
      // 改画布尺寸会清掉变换与字体，重新设一遍。
      layer.width = px;
      layer.height = px;
      lctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      lctx.font = font;
      lctx.textAlign = 'center';
      lctx.textBaseline = 'middle';
    }
    lctx.fillStyle = `rgba(${inkNow},1)`;
    // 光晕在烘图时一次画进同色影子里：之后每帧还是只 blit，不在绘制循环里开模糊。
    if (glowPx > 0) {
      lctx.save();
      lctx.shadowColor = `rgba(${inkNow},0.9)`;
      lctx.shadowBlur = glowPx;
    }
    if (bakeRot) {
      lctx.translate(sideCss / 2, sideCss / 2);
      lctx.rotate(entry.hRot);
      lctx.fillText(entry.ch, 0, 0);
    } else {
      lctx.fillText(entry.ch, sideCss / 2, sideCss / 2);
    }
    if (glowPx > 0) {
      lctx.restore();
      lctx.shadowBlur = 0;
      lctx.shadowColor = 'transparent';
    }
    entry.sprite = layer;
    entry.spriteFor = bake;
    entry.spriteRot = rotKey;
    entry.spriteDpr = dpr;
    return layer;
  };

  /** 这一句的排版：逐字量宽排成一行（世界坐标，锚点居中）。 */
  /**
   * 座位是「正规的一行」：同一个字号、同一条基线、水平排开、整体居中。
   * 字还是各自被抓走时的那一个字（同字体、同字重），只是被放到该在的位置上。
   */
  const seatLayout = (
    entries: Entry[],
    anchor: { x: number; y: number; z?: number },
  ): { x: number; y: number; size: number; rot: number }[] => {
    if (!ctx) return [];
    const glyphs = entries.filter((entry) => entry.ch.length > 0);
    if (glyphs.length === 0) return [];
    const probe = 100;
    /*
     * 以前统一按回退字体栈量宽，实际画出来的却是这颗字自己的字体族，
     * 手写体/斜体的墨水又大幅超出 advance 框 —— 句子被排得比真实更窄或更宽，
     * 句首句尾那颗长字母就被画布边缘切掉一点。这里按真字体量，并取墨迹盒宽度。
     */
    const widths = glyphs.map((entry) => {
      const match = /^(.*?) ([\d.]+)px (.*)$/.exec(entry.fontHome);
      const weight = match ? match[1] : '500';
      const family = match ? match[3] : lyricFontStack(LYRIC_FALLBACK, entry.ch, 'zhiye');
      ctx.font = `${weight} ${probe}px ${family}`;
      const metrics = ctx.measureText(entry.ch);
      const ink = Math.abs(metrics.actualBoundingBoxLeft) + Math.abs(metrics.actualBoundingBoxRight);
      return Math.max(metrics.width || probe * 0.6, ink);
    });
    const depthFactor = FOCAL / Math.max(180, FOCAL + (anchor.z ?? 0));
    const gapRatio = 0.02;
    const totalAtProbe = widths.reduce((sum, w) => sum + w, 0) / probe;
    const unit = totalAtProbe + gapRatio * (glyphs.length - 1);
    /*
     * 字号直接由「镜头远近」定：屏幕上每颗字 = 96px × 远近 × 座位字号。
     * 以前是「排版按宽高自适应 + 投影乘远近」，两个机制互相抵着，
     * 结果滑杆到底往哪边走近都说不清（还出现过越调越小的错觉）。
     * 现在只有这一处乘远近，投影只负责透视和滚轮推拉，方向不会有第二种解释。
     */
    let size = Math.min(280, Math.max(20, (96 * settings.cameraZoom * settings.sizeScale) / depthFactor));
    // 正文可以走近逐字跟拍，曲目信息要让整行散字同时落进镜头。
    if (song?.lines[glyphs[0].line]?.songCard) {
      size = Math.min(size, Math.min(width * .78, height * 1.4) / Math.max(unit, 1));
    }
    const gap = size * gapRatio;
    const toRad = Math.PI / 180;
    // 整句倾角：绕着锚点把整行转过去，再叠每颗字自己的小角度。
    const lineRad = settings.lineTilt * toRad;
    const tiltRad = settings.seatTilt * toRad;
    const lineCos = Math.cos(lineRad);
    const lineSin = Math.sin(lineRad);
    let cursor = anchor.x - (unit * size) / 2;
    return widths.map((w, i) => {
      const glyphWidth = (w / probe) * size;
      const x = cursor + glyphWidth / 2;
      cursor += glyphWidth + gap;
      // 每颗字的角由它在句中的序号决定：同一句里角度固定不抖，句与句之间又各不相同。
      const jitter = tiltRad === 0 ? 0 : (hash(entries[0].line, i, 53) - 0.5) * tiltRad;
      const rot = lineRad + jitter;
      // 整句按倾角旋转后仍以锚点为中心。
      const dx = x - anchor.x;
      return {
        x: anchor.x + dx * lineCos,
        y: anchor.y + dx * lineSin,
        size,
        rot,
      };
    });
  };

  const invalidateSprites = (): void => {
    for (const entry of fillers) entry.sprite = null;
    for (const list of lineEntries) {
      if (!list) continue;
      for (const entry of list) entry.sprite = null;
    }
  };


  /** 按歌建整张纸：锚点、每句的字、以及铺满纸面的散字。 */
  const buildWorld = (input: LumiereSongInput | null): void => {
    lineEntries = [];
    anchors = [];
    seatedLines.clear();
    fillers = [];
    const lines = input?.lines ?? [];
    const seen = new Set<string>();
    const songChars: string[] = [];
    const spread = Math.max(360, Math.min(width, height) * 0.62);
    // 螺旋半径按「和上一句的间隔」累加：间隔紧就几乎不动，间隔松就往外跳一段。
    let spiral = Math.min(spread * 2.6, 150 + hash(0, 5, 2) * 90);
    /*
     * 纵深同理，而且必须是「相对上一句挪一小步」：
     * 以前每句独立取 ±520 的随机值，快歌的句子间隔只有 1 秒，镜头还是得横穿整幅纸，
     * 看起来就是「唱得飞快，位置却飞得老远」。现在快句的步长趋近 0，句子几乎叠在同一层。
     */
    const depthSpan = 560 * settings.depthScale;
    let depthNow = (hash(0, 61, 4) - 0.5) * 240 * settings.depthScale;

    lines.forEach((line, index) => {
      if (index > 0) {
        const gap = Math.max(0, line.timeMs - lines[index - 1].timeMs);
        const t = gapWeight(gap);
        spiral = Math.min(spread * 2.6, spiral + anchorStep(gap, spread));
        // 纵深再压一道平方：1–2 秒的快句几乎不长距离，只有真正的间奏才让镜头往深处走。
        const td = t * t;
        depthNow = Math.max(
          -depthSpan,
          Math.min(depthSpan, depthNow + (hash(index, 61, 4) - 0.5) * 2 * depthSpan * 0.62 * td),
        );
      }
      const anchor = anchorOf(index, spiral, depthNow);
      anchors.push(anchor);
      const chars = Array.from(textOf(line));

      const entryList: Entry[] = [];
      chars.forEach((ch, order) => {
        if (ch.trim().length === 0) return;
        if (!seen.has(ch)) {
          seen.add(ch);
          songChars.push(ch);
        }
        const around = Math.max(80, Math.min(width, height) * 0.22);
        const angle = hash(index, order, 11) * Math.PI * 2;
        const radius = 40 + hash(index, order, 13) * around;
        const font = pickGlyphFont(ch);
        const weight = 300 + Math.floor(hash(index, order, 19) * 3) * 100;
        const hSize = 26 + hash(index, order, 23) * 30;
        entryList.push({
          line: index,
          ch,
          accentColor: '',
          ci: order,
          fontHome: `${weight} ${hSize.toFixed(1)}px ${font}`,
          fontSeat: `${weight} ${hSize.toFixed(1)}px ${font}`,
          sRot: 0,
          fontCache: new Map<number, string>(),
          sprite: null,
          spriteFor: 0,
          spriteRot: 0,
          spriteDpr: 0,
          bornAt: 0,
          lifeMs: 0,
          fadeInMs: 0,
          fadeOutMs: 0,
          spinW: 0,
          spinAmp: 0,
          spinAX: 0,
          spinWX: 0,
          spinAY: 0,
          spinWY: 0,
          hx: anchor.x + cosLut(angle) * radius,
          hy: anchor.y + sinLut(angle) * radius * 0.7,
          hSize,
          hAlpha: 0.16 + hash(index, order, 29) * 0.22,
          hRot: (hash(index, order, 31) - 0.5) * 0.42,
          sx: anchor.x,
          sy: anchor.y,
          sSize: 64,
          startMs: 0,
          endMs: 0,
          flyLead: 150 + hash(index, order, 37) * 120,
          releaseAt: 0,
          idleDissolve: false,
          releaseDelay: 0,
          z: anchor.z + (order === 0 ? 0 : (hash(index, order, 41) - 0.5) * 90),
          driftAmp: 22 + hash(index, order, 43) * 34,
          driftPhase: hash(index, order, 47) * Math.PI * 2,
        });
      });
      lineEntries.push(entryList);
    });

    // 散字：铺满镜头可能去到的整块空间。
    // 用「分层抖动网格」而不是纯随机 —— 纯随机会结块，镜头走到某些位置就一片空。
    const reachX = Math.max(940, Math.max(width, height) * 1.16);
    const reachY = Math.max(640, height * 1.02);
    refreshKeywords();
    worldChars = songChars;
    worldReachX = reachX;
    worldReachY = reachY;
    const cellsX = 15;
    const cellsZ = 4;
    const perCell = Math.max(1, Math.min(3, Math.round(settings.density)));
    const cellW = (reachX * 2) / cellsX;
    const cellD = (Z_MAX - Z_MIN) / cellsZ;
    const pickChar = (): string => (songChars.length > 0
      ? songChars[Math.floor(Math.random() * songChars.length)]
      : '字');
    for (let ix = 0; ix < cellsX; ix += 1) {
      for (let iz = 0; iz < cellsZ; iz += 1) {
        for (let k = 0; k < perCell; k += 1) {
          const glyphChar = pickChar();
          const font = pickGlyphFont(glyphChar);
          const weight = 300 + Math.floor(Math.random() * 2) * 100;
          const hSize = 22 + Math.random() * 32;
          fillers.push({
            line: -1,
            ch: glyphChar,
            accentColor: '',
            ci: -1,
            fontHome: `${weight} ${hSize.toFixed(1)}px ${font}`,
            fontSeat: `${weight} ${hSize.toFixed(1)}px ${font}`,
            sRot: 0,
            fontCache: new Map<number, string>(),
            sprite: null,
            spriteFor: 0,
            spriteRot: 0,
            spriteDpr: 0,
            hx: -reachX + (ix + 0.15 + Math.random() * 0.7) * cellW,
            hy: (Math.random() - 0.5) * 2 * reachY,
            hSize,
            hAlpha: 0.1 + Math.random() * 0.18,
            hRot: (Math.random() - 0.5) * 0.6,
            sx: 0,
            sy: 0,
            sSize: 0,
            startMs: -1,
            endMs: -1,
            flyLead: 0,
            releaseAt: 0,
            idleDissolve: false,
            releaseDelay: 0,
            z: Z_MIN + (iz + Math.random()) * cellD,
            driftAmp: (30 + Math.random() * 58) * settings.driftScale,
            driftPhase: Math.random() * Math.PI * 2,
            bornAt: performance.now() - Math.random() * 9000,
            lifeMs: settings.lifeSec * 1000 * (0.7 + Math.random() * 0.6),
            fadeInMs: 600 + Math.random() * 700,
            fadeOutMs: 1400 + Math.random() * 900,
            spinW: 0.00018 + Math.random() * 0.0003,
            spinAmp: (0.05 + Math.random() * 0.22) * settings.spinScale,
            // 三个轴各走各的频率，合成出来才像在空间里翻，不像纸片原地转。
            spinAX: (0.2 + Math.random() * 0.55) * settings.spinScale,
            spinWX: 0.0004 + Math.random() * 0.0007,
            spinAY: (0.22 + Math.random() * 0.6) * settings.spinScale,
            spinWY: 0.00033 + Math.random() * 0.0008,
          });
        }
      }
    }
  };

  /** 当前句第一次成为当前句：算这一行的座位与逐字时间。 */
  const seatLine = (lines: LumiereSongInput['lines'], index: number): void => {
    if (index < 0 || index >= lineEntries.length || seatedLines.has(index)) return;
    seatedLines.add(index);
    const entries = lineEntries[index];
    const anchor = anchors[index];
    if (!entries || !anchor) return;
    const slots = seatLayout(entries, anchor);
    /*
     * 滚转是「整句」在纸上转，不是每颗字各自转。
     * 句子的轴按 roll 倾斜，字本身仍然立着（读者读到的是水平的字、斜的一行）。
     * 画布那边会整体转 -camRoll（camRoll = roll × rollFollow），所以：
     *   句子轴在世界里要转  roll + roll×rollFollow  → 屏幕上剩 roll；
     *   字自己要带      +roll×rollFollow            → 屏幕上抵消，保持水平。
     * 两者都按「这句最终的 roll」算，不取座位那一帧的 camRoll，避免停在半路。
     */
    const rollFinal = anchor.roll * Math.max(0, Math.min(1, settings.rollFollow));
    const axisAng = anchor.roll + rollFinal;
    const axisCos = Math.cos(axisAng);
    const axisSin = Math.sin(axisAng);
    for (const slot of slots) {
      const ox = slot.x - anchor.x;
      const oy = slot.y - anchor.y;
      slot.x = anchor.x + ox * axisCos - oy * axisSin;
      slot.y = anchor.y + ox * axisSin + oy * axisCos;
    }
    let minX = Infinity;
    let maxX = -Infinity;
    for (const slot of slots) {
      minX = Math.min(minX, slot.x);
      maxX = Math.max(maxX, slot.x + slot.size * 0.5);
    }
    lineWidths[index] = Number.isFinite(minX) ? maxX - minX : 0;
    const next = lines[index + 1];
    /*
     * 退散有两个触发源：
     * 1) 下一句到了（原行为，句子被下一句顶掉）；
     * 2) 唱完之后没人接：等 idleDisperseMs 就自己散开淡掉。
     * 以前只有第 1 条，长间奏或歌尾时整句会一直钉在画面里。
     */
    const sungEnd = entries.reduce((max, entry) => (entry.ch ? Math.max(max, entry.endMs || 0) : max), 0);
    const idleAt = (sungEnd > 0 ? sungEnd : lines[index].timeMs + 1200) + settings.idleDisperseMs;
    const nextAt = next && next.timeMs > lines[index].timeMs ? next.timeMs : Infinity;
    const releaseAt = lines[index].songCard ? nextAt : Math.min(nextAt, idleAt);
    const idleDissolve = releaseAt === idleAt && idleAt < nextAt;
    const timing = timingOf(lines[index], spanOf(lines[index], next));
    let order = 0;
    let timingIndex = 0;
    for (const entry of entries) {
      if (!entry.ch) continue;
      const slot = slots[order] ?? { x: anchor.x, y: anchor.y, size: entry.hSize, rot: 0 };
      entry.sx = slot.x;
      entry.sy = slot.y;
      entry.sSize = slot.size;
      entry.sRot = slot.rot + rollFinal;
      entry.fontSeat = entry.fontHome.replace(/ \d+(\.\d+)?px /, ` ${slot.size.toFixed(1)}px `);
      while (timingIndex < timing.length && timing[timingIndex].ch.trim().length === 0) timingIndex += 1;
      const glyph = timing[timingIndex];
      if (glyph) {
        entry.startMs = glyph.start;
        entry.endMs = glyph.end;
      } else {
        entry.startMs = lines[index].timeMs;
        entry.endMs = lines[index].timeMs + 200;
      }
      timingIndex += 1;
      entry.releaseAt = releaseAt;
      entry.idleDissolve = idleDissolve;
      // 一句唱完不是同时松手：按字序错开一点，整句像墨迹被风从一头带走。
      entry.releaseDelay = idleDissolve
        ? Math.min(1500, order * IDLE_RELEASE_STAGGER)
        : Math.min(720, order * RELEASE_STAGGER);
      order += 1;
    }
  };

  /* ── 离屏压暗层 ───────────────────────────────────────────────── */



  const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(() => resize()) : null;

  /**
   * 纸不是一块纯色：要有纤维、有厚薄、有边上那圈阴影，字压上去才像压在纸上。
   * 全部烘进一张和舞台等大的位图，逐帧只 blit 一次；颗粒用确定性随机，
   * 窗口不变就不会重烘，滚动/换歌都不会闪。
   */
  let paperLayer: HTMLCanvasElement | null = null;
  let paperKey = '';
  const bakePaper = (): void => {
    const key = `${Math.round(width)}x${Math.round(height)}`;
    if (paperKey === key && paperLayer) return;
    paperKey = key;
    if (!paperLayer) paperLayer = document.createElement('canvas');
    paperLayer.width = Math.max(2, Math.round(width));
    paperLayer.height = Math.max(2, Math.round(height));
    const pctx = paperLayer.getContext('2d');
    if (!pctx) return;
    const w = paperLayer.width;
    const h = paperLayer.height;
    pctx.clearRect(0, 0, w, h);
    // 厚薄不匀：几张很大的软斑，亮的压一点、暗的压一点。
    for (let i = 0; i < 7; i += 1) {
      const cx = hash(i, 3, 61) * w;
      const cy = hash(i, 5, 67) * h;
      const r = (0.28 + hash(i, 7, 71) * 0.45) * Math.max(w, h);
      const light = hash(i, 11, 73) > 0.5;
      const g = pctx.createRadialGradient(cx, cy, 0, cx, cy, r);
      g.addColorStop(0, light ? 'rgba(255,255,255,0.035)' : 'rgba(60,48,32,0.030)');
      g.addColorStop(1, light ? 'rgba(255,255,255,0)' : 'rgba(60,48,32,0)');
      pctx.fillStyle = g;
      pctx.fillRect(0, 0, w, h);
    }
    // 纤维：短、细、随机角度，一亮一暗成对，像纸浆里压进去的丝。
    const strands = Math.round(Math.min(2600, (w * h) / 900));
    pctx.lineWidth = 1;
    for (let i = 0; i < strands; i += 1) {
      const x = hash(i, 13, 79) * w;
      const y = hash(i, 17, 83) * h;
      const len = 4 + hash(i, 19, 89) * 16;
      const ang = hash(i, 23, 97) * Math.PI;
      const light = hash(i, 29, 101) > 0.45;
      const a = 0.012 + hash(i, 31, 103) * 0.035;
      pctx.strokeStyle = light ? `rgba(255,255,255,${a.toFixed(3)})` : `rgba(48,38,28,${(a * 0.85).toFixed(3)})`;
      pctx.beginPath();
      pctx.moveTo(x, y);
      pctx.lineTo(x + Math.cos(ang) * len, y + Math.sin(ang) * len);
      pctx.stroke();
    }
    // 四边压暗一圈：纸是有厚度的，画面边缘不该和中心一样亮。
    const vig = pctx.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.34, w / 2, h / 2, Math.max(w, h) * 0.78);
    vig.addColorStop(0, 'rgba(0,0,0,0)');
    vig.addColorStop(1, 'rgba(18,14,10,0.16)');
    pctx.fillStyle = vig;
    pctx.fillRect(0, 0, w, h);
  };

  const resize = (): void => {
    const rect = root.getBoundingClientRect();
    /*
     * 用 clientWidth/clientHeight，不用 getBoundingClientRect。
     * 面板打开时外层有一段 scale 入场动画：getBoundingClientRect 会把缩放算进去
     * （实测 610×280 而真实布局是 650×298），而 ResizeObserver 只看布局尺寸、
     * 动画结束不会再回调 —— 画布就永远小一圈，底边露出一条纸色。
     * clientWidth 是布局像素，不受 transform 影响。
     */
    width = Math.max(1, root.clientWidth || rect.width);
    height = Math.max(1, root.clientHeight || rect.height);
    // 满屏都是字：像素面积直接决定代价，1.25 倍在 2K 屏上看不出差别。
    dpr = Math.min(1.25, window.devicePixelRatio || 1);
    canvas.width = Math.max(1, Math.round(width * dpr));
    canvas.height = Math.max(1, Math.round(height * dpr));
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;
    edgeFadePx = Math.max(24, Math.min(96, Math.min(width, height) * 0.08));
    /*
     * 画布不自己画纸色。
     * 以前这里给 canvas 挂了一张不透明的径向渐变当「纸」，它盖在舞台 background 上面，
     * 跟随封面 / 自定义底色 改了 root 也全被它挡住 —— 那就是「不生效」。
     * 纸色与四角压暗交给 CSS 的 .lyrics-stage.is-zhiye；画布保持透明，
     * 自动渐变的云层直接铺在画布上。
     */
    canvas.style.background = 'transparent';
    paperKey = '';
    bakePaper();
    invalidateSprites();
    if (
      Math.abs(width - builtW) > Math.max(60, builtW * 0.18)
      || Math.abs(height - builtH) > Math.max(60, builtH * 0.18)
    ) {
      builtW = width;
      builtH = height;
      if (song) {
        buildWorld(song);
        lastLineIndex = -2;
      }
    }
  };

  /* ── 镜头 ─────────────────────────────────────────────────────── */

  /**
   * CSS 语义的 cubic-bezier(x1,y1,x2,y2) → t => 进度。
   * x 必须单调（0..1），y 允许略大于 1 做过冲。求解用二分：每帧十几次，
   * 比牛顿法稳（控制点贴在 0/1 上时不发散），肉眼也看不出误差。
   */
  const makeBezierEase = (x1: number, y1: number, x2: number, y2: number): ((progress: number) => number) => {
    const curveX = (t: number): number => 3 * (1 - t) * (1 - t) * t * x1 + 3 * (1 - t) * t * t * x2 + t * t * t;
    const curveY = (t: number): number => 3 * (1 - t) * (1 - t) * t * y1 + 3 * (1 - t) * t * t * y2 + t * t * t;
    return (progress: number): number => {
      if (progress <= 0) return 0;
      if (progress >= 1) return 1;
      let lo = 0;
      let hi = 1;
      let t = progress;
      for (let i = 0; i < 14; i += 1) {
        const guess = curveX(t);
        if (Math.abs(guess - progress) < 1e-4) break;
        if (guess < progress) lo = t;
        else hi = t;
        t = (lo + hi) / 2;
      }
      return curveY(t);
    };
  };
  const rebuildEase = (): void => {
    easeCamera = makeBezierEase(settings.curveX1, settings.curveY1, settings.curveX2, settings.curveY2);
  };
  let easeCamera = makeBezierEase(
    settings.curveX1,
    settings.curveY1,
    settings.curveX2,
    settings.curveY2,
  );

  /*
   * 手动拖动镜头：只改「看的方向」，不改歌词、不改自动运镜的路径。
   * 松手后指数回正，画面自己滑回自动机位，所以它是个临时的观察动作。
   */
  let dragYaw = 0;
  let dragPitch = 0;
  /** 指针只改目标，画面按指数追过去：直接跟手会「一顿一顿」，两级阻尼才顺。 */
  let dragYawT = 0;
  let dragPitchT = 0;
  /** 滚轮推拉（对数）：1 是不动，>1 往字上靠近，<1 后退；停手后自己缓回 1。 */
  let zoomBias = 1;
  /** 滚轮的目标值：滚轮改它，画面追 zoomBias —— 和拖动同一套两级阻尼。 */
  let zoomBiasT = 1;
  let zoomTouchedAt = 0;
  /** 本帧实际生效的镜头远近 = 设置 × 滚轮临时推拉。 */
  let effZoom = 1;
  let dragging = false;
  let dragPointer = -1;
  /**
   * 暂停冻结：播放器停住、拖动与缩放都回位后就不再排下一帧。
   * 之前暂停只是把时钟钉住，rAF 仍在跑满 60 帧 —— 满屏字每帧 fillText，
   * 明明画面不会变，风扇却在转。判定见 animating()。
   */
  let frozenRealtime = false;
  let lastInteractAt = 0;
  /** 构造完成前不允许排帧：注册类回调可能在构造期就被同步触发一次。 */
  let stageReady = false;
  let dragLastX = 0;
  let dragLastY = 0;
  let lastDrawAt = 0;

  let camX = 0;
  /* 换段时把当前机位记成新起点：短句连发就变成错帧叠化，而不是走完—停—再走。 */
  let camSegState = -1;
  let camStartLyric = 0;
  let camFrom = { x: 0, y: 0, z: 0, yaw: 0, roll: 0 };
  /* 未缩放的 roll：camFrom 必须存原始角度，否则换段时会被「跟转」系数二次缩放，闪一下。 */
  let camRollRaw = 0;
  let camY = 0;
  let camZ = 0;
  /** 镜头左右转的角度（弧度），世界绕镜头竖轴反着转。 */
  let camYaw = 0;
  /** 镜头滚转（弧度）：整张画布绕视线转，句子和散字一起歪。 */
  let camRoll = 0;
  /** 当前墨色（深色纸上会换成浅墨）。 */
  let inkNow = INK;
  let inkStyleTable = inkStylesFor(inkNow);
  /** 封面色板：换歌时更新，底色与重点词都从这里取。 */
  let paletteNow: string[] = [];
  /** 云层的底：整张图的不透明底板，也是 root 的背景色。 */
  let cloudBase = '#0f0d11';
  let lookKey = '';
  /**
   * 透明背景模式：每帧读内存状态，只跳过纸纹/云/封面/压暗和全屏底色，散字歌词与页眉页码照画。
   * 不改写用户的背景设置；关掉透明时清空 lookKey，让 applyLook 按原设置完整复算并恢复。
   */
  let transparentNow = false;
  const syncTransparency = (): boolean => {
    const on = isLyricEffectTransparent('zhiye');
    if (on !== transparentNow) {
      transparentNow = on;
      lookKey = '';
      if (on) {
        root.style.removeProperty('--zhiye-wash-a');
        root.style.removeProperty('--zhiye-wash-b');
        root.style.background = '';
      }
    }
    root.classList.toggle('is-lyric-transparent', on);
    const host = root.closest<HTMLElement>('.ts-preview-stage');
    if (host) host.classList.toggle('is-lyric-transparent', on);
    const view = root.closest<HTMLElement>('.lyrics-view');
    if (view?.classList.contains('is-zhiye') && root.classList.contains('is-on')) {
      view.classList.toggle('is-lyric-transparent', on);
    }
    return on;
  };
  /** 离场时撤销歌词页的透明覆盖类；若已有别的激活舞台接管，则保留它的状态。 */
  const releasePageTransparency = (): void => {
    const view = root.closest<HTMLElement>('.lyrics-view');
    if (view && !view.querySelector('.lyrics-stage.is-on.is-lyric-transparent')) {
      view.classList.remove('is-lyric-transparent');
    }
  };
  /** 「跟随封面」现在的做法：把封面本身模糊掉铺成整张底，而不是只取它的色板调水色。 */
  let coverLayer: HTMLCanvasElement | null = null;
  let coverSrc = '';
  let coverReady = false;
  /** 糊好的封面上取到的亮度分布：字压上去之前先问它能不能看清。 */
  let coverStats: { avg: [number, number, number]; dark: [number, number, number]; light: [number, number, number] } | null = null;
  const COVER_W = 320;
  const COVER_H = 200;
  /** 整首歌的重点词表：和纯字档/房间档共用 keywords.ts 的提取结果。 */
  let keywordList: LyricKeyword[] = [];
  /** 主题三色：没有封面色板时重点词用的就是它们。 */
  let themeAccent = '#e6c184';
  let themePrimary = '#f6f2ea';
  let themeSecondary = '#8f939b';
  /** 封面拿来铺底的两块色，写到 CSS 变量里，由样式表叠成纸上的水色。 */
  const setCoverWash = (palette: string[] | null | undefined): void => {
    if (transparentNow) return;
    const hex = (palette ?? []).filter((item): item is string => typeof item === 'string');
    const parse = (value: string): [number, number, number] | null => {
      const raw = value.trim().replace('#', '');
      const full = raw.length === 3 ? raw.split('').map((c) => c + c).join('') : raw;
      if (!/^[0-9a-fA-F]{6}$/.test(full)) return null;
      return [
        parseInt(full.slice(0, 2), 16),
        parseInt(full.slice(2, 4), 16),
        parseInt(full.slice(4, 6), 16),
      ];
    };
    const rgbs = hex.map(parse).filter((item): item is [number, number, number] => item !== null);
    if (rgbs.length === 0) {
      root.style.removeProperty('--zhiye-wash-a');
      root.style.removeProperty('--zhiye-wash-b');
      return;
    }
    const wash = (rgb: [number, number, number], alpha: number): string =>
      `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${alpha})`;
    root.style.setProperty('--zhiye-wash-a', wash(rgbs[0], 0.2));
    root.style.setProperty('--zhiye-wash-b', wash(rgbs[rgbs.length - 1], 0.16));
  };

  const parseHex = (value: string): [number, number, number] | null => {
    const raw = value.trim().replace('#', '');
    const full = raw.length === 3 ? raw.split('').map((c) => c + c).join('') : raw;
    if (!/^[0-9a-fA-F]{6}$/.test(full)) return null;
    return [parseInt(full.slice(0, 2), 16), parseInt(full.slice(2, 4), 16), parseInt(full.slice(4, 6), 16)];
  };

  const lumaOf = (rgb: [number, number, number]): number =>
    (rgb[0] * 0.299 + rgb[1] * 0.587 + rgb[2] * 0.114) / 255;

  /** 重点词色是 #rrggbb：按这颗字的透明度直接拼 rgba，和其它效果的表现一致。 */
  const hexToRgba = (value: string, alpha: number): string => {
    const rgb = parseHex(value);
    if (!rgb) return `rgba(${inkNow},${alpha.toFixed(3)})`;
    return `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${alpha.toFixed(3)})`;
  };

  /** 换墨色时所有烘好的字都要重烘：精灵图是带着颜色烤进去的。 */
  const setInk = (ink: string): void => {
    if (ink === inkNow) return;
    inkNow = ink;
    inkStyleTable = inkStylesFor(inkNow);
    const clear = (entry: Entry): void => { entry.sprite = null; };
    for (const entry of fillers) clear(entry);
    for (const list of lineEntries) for (const entry of list) clear(entry);
  };

  /**
   * 自动渐变：从封面色板挑几种颜色，随机落在相对位置上，再糊一层。
   * 低分辨率烘一张图就够（云本来就没有细节），每帧只 drawImage 一次。
   */
  /** 自动渐变的颜色：封面给几种就揉成几张，不够四种就两两混出来。 */
  const expandCloudColors = (colors: string[]): Array<[number, number, number]> => {
    const base = colors.map(parseHex).filter((item): item is [number, number, number] => item !== null);
    const seed: Array<[number, number, number]> = base.length ? base : [[214, 178, 132]];
    const out = seed.slice(0, 6);
    const mix = (a: [number, number, number], b: [number, number, number], t: number): [number, number, number] => [
      a[0] + (b[0] - a[0]) * t,
      a[1] + (b[1] - a[1]) * t,
      a[2] + (b[2] - a[2]) * t,
    ];
    // 至少四种：两团同色就等于没渐变，宁可混出中间色。
    let step = 0;
    while (out.length < 4 && step < 32) {
      const a = seed[step % seed.length];
      const b = seed[(step + 1) % seed.length] ?? a;
      out.push(mix(a, b, 0.32 + (step % 3) * 0.2));
      step += 1;
    }
    return out;
  };

  interface CloudBlob {
    x: number; y: number;
    ax: number; ay: number;
    sx: number; sy: number;
    ph: number; r: number;
    rgb: [number, number, number];
    alpha: number;
  }
  let clouds: CloudBlob[] = [];
  let cloudBuf: HTMLCanvasElement | null = null;
  /** 云层画在低分辨率上再放大：放大自带一级模糊，比每帧 filter 便宜得多。 */
  const CLOUD_W = 240;
  const CLOUD_H = 150;

  /** 铺一次云团：颜色、位置、漂移周期都按封面重新起。 */
  const buildClouds = (colors: string[]): boolean => {
    const rgbs = expandCloudColors(colors);
    if (rgbs.length === 0) return false;
    const avg: [number, number, number] = [0, 0, 0];
    for (const rgb of rgbs) {
      avg[0] += rgb[0] / rgbs.length;
      avg[1] += rgb[1] / rgbs.length;
      avg[2] += rgb[2] / rgbs.length;
    }
    const dark = lumaOf(avg) < 0.46;
    const floor: [number, number, number] = dark ? [28, 26, 30] : [247, 243, 234];
    cloudBase = `rgb(${Math.round(avg[0] + (floor[0] - avg[0]) * 0.55)},${Math.round(avg[1] + (floor[1] - avg[1]) * 0.55)},${Math.round(avg[2] + (floor[2] - avg[2]) * 0.55)})`;
    if (!cloudBuf) {
      cloudBuf = document.createElement('canvas');
      cloudBuf.width = CLOUD_W;
      cloudBuf.height = CLOUD_H;
    }
    clouds = rgbs.map((rgb, i) => {
      const periodX = 46000 + hash(i, 7, 41) * 52000;
      const periodY = 56000 + hash(i, 11, 43) * 60000;
      return {
        x: 0.08 + hash(i, 3, 13) * 0.84,
        y: 0.08 + hash(i, 5, 19) * 0.84,
        ax: 0.05 + hash(i, 13, 23) * 0.11,
        ay: 0.04 + hash(i, 17, 29) * 0.09,
        sx: (Math.PI * 2) / periodX,
        sy: (Math.PI * 2) / periodY,
        ph: hash(i, 19, 31) * Math.PI * 2,
        r: 0.34 + hash(i, 23, 37) * 0.26,
        rgb,
        alpha: 0.42 + hash(i, 29, 47) * 0.26,
      };
    });
    return true;
  };

  /** 每帧重画云团：一团一个径向渐变，位置慢慢游，像有风在纸背面吹。 */
  const drawClouds = (now: number): void => {
    if (!cloudBuf || clouds.length === 0) return;
    const cctx = cloudBuf.getContext('2d');
    if (!cctx) return;
    cctx.clearRect(0, 0, CLOUD_W, CLOUD_H);
    cctx.fillStyle = cloudBase;
    cctx.fillRect(0, 0, CLOUD_W, CLOUD_H);
    for (const blob of clouds) {
      const cx = (blob.x + blob.ax * Math.sin(now * blob.sx + blob.ph)) * CLOUD_W;
      const cy = (blob.y + blob.ay * Math.cos(now * blob.sy + blob.ph * 1.31)) * CLOUD_H;
      const radius = blob.r * CLOUD_W * (0.92 + 0.08 * Math.sin(now * blob.sy * 0.7 + blob.ph));
      const grad = cctx.createRadialGradient(cx, cy, 0, cx, cy, radius);
      grad.addColorStop(0, `rgba(${blob.rgb[0]},${blob.rgb[1]},${blob.rgb[2]},${blob.alpha.toFixed(3)})`);
      grad.addColorStop(0.55, `rgba(${blob.rgb[0]},${blob.rgb[1]},${blob.rgb[2]},${(blob.alpha * 0.55).toFixed(3)})`);
      grad.addColorStop(1, `rgba(${blob.rgb[0]},${blob.rgb[1]},${blob.rgb[2]},0)`);
      cctx.fillStyle = grad;
      cctx.fillRect(0, 0, CLOUD_W, CLOUD_H);
    }
  };

  /** 封面主色：色板第一块；没有就用主题强调色。 */
  const dominantInk = (): string | null => paletteNow[0] ?? themeAccent ?? null;

  /** 色轮转 180°：互补色。 */
  const complementHex = (hex: string): string | null => {
    const rgb = parseHex(hex);
    if (!rgb) return null;
    const r = rgb[0] / 255;
    const g = rgb[1] / 255;
    const b = rgb[2] / 255;
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const d = max - min;
    let h = 0;
    if (d > 1e-6) {
      if (max === r) h = ((g - b) / d) % 6;
      else if (max === g) h = (b - r) / d + 2;
      else h = (r - g) / d + 4;
    }
    h = (((h * 60) + 180) % 360 + 360) % 360;
    const sat = max === 0 ? 0 : d / max;
    const val = max;
    const c = val * sat;
    const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
    const m = val - c;
    let out: [number, number, number];
    if (h < 60) out = [c, x, 0];
    else if (h < 120) out = [x, c, 0];
    else if (h < 180) out = [0, c, x];
    else if (h < 240) out = [0, x, c];
    else if (h < 300) out = [x, 0, c];
    else out = [c, 0, x];
    const toHex = (v: number): string => Math.round((v + m) * 255).toString(16).padStart(2, '0');
    return `#${toHex(out[0])}${toHex(out[1])}${toHex(out[2])}`;
  };

  /**
   * 墨色一律用 `r,g,b` 三元组：sprite 与 alpha 表都是拼 `rgba(${inkNow}, a)` 用的，
   * 之前 resolveInk 返回 #rrggbb，拼出来是非法颜色，fillStyle 保持上一次的值 ——
   * 所以「跟随封面 / 互补色 / 自定义」看着像没生效，只有反色（本来就是三元组）能动。
   */
  const inkTriplet = (hex: string | null): string | null => {
    const rgb = hex ? parseHex(hex) : null;
    return rgb ? `${rgb[0]},${rgb[1]},${rgb[2]}` : null;
  };

  /** WCAG 相对亮度：0–1，sRGB 先线性化。对比度判定用它，比裸 luma 接近人眼。 */
  const relLuma = (rgb: [number, number, number]): number => {
    const channel = (v: number): number => {
      const c = v / 255;
      return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * channel(rgb[0]) + 0.7152 * channel(rgb[1]) + 0.0722 * channel(rgb[2]);
  };

  const contrastRatio = (a: [number, number, number], b: [number, number, number]): number => {
    const la = relLuma(a);
    const lb = relLuma(b);
    return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
  };

  const parseTriplet = (ink: string): [number, number, number] | null => {
    const parts = ink.split(',').map((v) => Number(v));
    if (parts.length !== 3 || parts.some((v) => !Number.isFinite(v))) return null;
    return [parts[0], parts[1], parts[2]];
  };

  /** 从 `rgb(r,g,b)` 这种串里取三元组：云层的底色是 rgb()，parseHex 认不出来。 */
  const readRgb = (value: string): [number, number, number] | null => {
    const m = /(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})/.exec(value);
    if (!m) return null;
    return [Number(m[1]), Number(m[2]), Number(m[3])];
  };

  const mixToward = (rgb: [number, number, number], target: [number, number, number], k: number): [number, number, number] => [
    rgb[0] + (target[0] - rgb[0]) * k,
    rgb[1] + (target[1] - rgb[1]) * k,
    rgb[2] + (target[2] - rgb[2]) * k,
  ];

  const tripletOf = (rgb: [number, number, number]): string =>
    `${Math.round(rgb[0])},${Math.round(rgb[1])},${Math.round(rgb[2])}`;

  /**
   * 字色和底色太接近时往黑/白方向推，保证看得清。
   * 目标是 4.5:1（正文级对比度）；每步混 16%，最多 14 步。
   * 混向黑/白只改明度、基本不动色相，所以「跟随封面」的字还留着封面的调子。
   */
  const contrastInk = (ink: string, bgRgb: [number, number, number] | null, target = 4.5): string => {
    if (!bgRgb) return ink;
    const rgb = parseTriplet(ink);
    if (!rgb) return ink;
    const bg = relLuma(bgRgb) > 0.42 ? ([0, 0, 0] as [number, number, number]) : ([255, 255, 255] as [number, number, number]);
    let out = rgb;
    for (let i = 0; i < 14 && contrastRatio(out, bgRgb) < target; i += 1) out = mixToward(out, bg, 0.16);
    return tripletOf(out);
  };

  /** 这一档底色下文字该是什么色：口径和文闪一致。 */
  const resolveInk = (bgRgb: [number, number, number] | null): string => {
    // 拿不到底色时按纸白算：宁可算一次对比，也不要让字色停在主题那抹淡金上。
    if (!bgRgb) bgRgb = [246, 240, 228];
    const dark = lumaOf(bgRgb) < 0.46;
    const fallback = dark ? INK_LIGHT : INK;
    const dom = dominantInk();
    const pick = settings.textMode === 'custom'
      ? settings.textColor
      : settings.textMode === 'complement'
        ? (dom ? complementHex(dom) : null)
        : dom;
    const triplet = inkTriplet(pick);
    return contrastInk(triplet ?? fallback, bgRgb);
  };

  /**
   * 把封面揉成一张模糊底：
   * 先在 320×200 的小画布上放大画满（多铺 18% 免得出黑边），用 ctx.filter 一次糊到位，
   * 再叠一层中心偏亮的薄雾压住高频细节。之后每帧只是把这张小图放大画一次，
   * 不做逐帧 filter —— 那是这几个效果里最贵的一步。
   */
  const bakeCover = (img: HTMLImageElement): void => {
    const iw = img.naturalWidth || img.width;
    const ih = img.naturalHeight || img.height;
    if (!iw || !ih) return;
    if (!coverLayer) {
      coverLayer = document.createElement('canvas');
      coverLayer.width = COVER_W;
      coverLayer.height = COVER_H;
    }
    const c = coverLayer.getContext('2d');
    if (!c) return;
    c.clearRect(0, 0, COVER_W, COVER_H);
    const scale = Math.max(COVER_W / iw, COVER_H / ih) * 1.18;
    const dw = iw * scale;
    const dh = ih * scale;
    c.save();
    c.filter = 'blur(9px)';
    c.drawImage(img, (COVER_W - dw) / 2, (COVER_H - dh) / 2, dw, dh);
    c.restore();
    // 中间亮一点、四周压暗：字压上去有层次，也不会被封面里锐利的高光吃掉。
    const wash = c.createRadialGradient(COVER_W / 2, COVER_H * 0.46, 0, COVER_W / 2, COVER_H * 0.5, COVER_W * 0.72);
    wash.addColorStop(0, 'rgba(248,243,232,0.10)');
    wash.addColorStop(1, 'rgba(22,20,18,0.26)');
    c.fillStyle = wash;
    c.fillRect(0, 0, COVER_W, COVER_H);
    sampleCover(c);
    coverReady = true;
    lookKey = '';
    applyLook();
  };

  /**
   * 在糊好的封面上等距取样，收集平均色与亮度分布。
   * 只认「平均色」不够：封面常常一半白一半黑，单一墨色在平均色上合格、在亮块上就糊掉，
   * 所以把亮度排序后取 12% / 88% 两块最难的区域，字色必须同时压得住这两块。
   */
  const sampleCover = (c: CanvasRenderingContext2D): void => {
    let data: Uint8ClampedArray;
    try {
      data = c.getImageData(0, 0, COVER_W, COVER_H).data;
    } catch {
      coverStats = null;
      return;
    }
    const step = 6;
    let sr = 0;
    let sg = 0;
    let sb = 0;
    let n = 0;
    const lumas: number[] = [];
    const rgbs: [number, number, number][] = [];
    for (let y = 0; y < COVER_H; y += step) {
      for (let x = 0; x < COVER_W; x += step) {
        const i = (y * COVER_W + x) * 4;
        const rgb: [number, number, number] = [data[i], data[i + 1], data[i + 2]];
        rgbs.push(rgb);
        lumas.push(relLuma(rgb));
        sr += rgb[0];
        sg += rgb[1];
        sb += rgb[2];
        n += 1;
      }
    }
    if (n === 0) {
      coverStats = null;
      return;
    }
    const order = lumas.map((_, i) => i).sort((a, b) => lumas[a] - lumas[b]);
    const pickAt = (q: number): [number, number, number] => rgbs[order[Math.min(order.length - 1, Math.round(q * (order.length - 1)))]] ?? [0, 0, 0];
    coverStats = {
      avg: [sr / n, sg / n, sb / n],
      dark: pickAt(0.12),
      light: pickAt(0.88),
    };
  };

  /** 「跟随封面」时字色的最终判定：对暗块亮块都要够清楚，取最差那一边达标。 */
  const coverInk = (ink: string): string => {
    if (!coverStats) return ink;
    const rgb = parseTriplet(ink);
    if (!rgb) return ink;
    const { dark, light } = coverStats;
    const worst = (candidate: [number, number, number]): number =>
      Math.min(contrastRatio(candidate, dark), contrastRatio(candidate, light));
    const toBlack = worst([0, 0, 0]);
    const toWhite = worst([255, 255, 255]);
    const target: [number, number, number] = toBlack >= toWhite ? [0, 0, 0] : [255, 255, 255];
    let out = rgb;
    for (let i = 0; i < 14 && worst(out) < 4.5; i += 1) out = mixToward(out, target, 0.16);
    return tripletOf(out);
  };

  const loadCover = (url: string): void => {
    if (url === coverSrc) return;
    coverSrc = url;
    coverReady = false;
    coverLayer = null;
    lookKey = '';
    if (!url) return;
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => {
      if (coverSrc === url && !disposed) bakeCover(img);
    };
    img.onerror = () => {
      if (coverSrc === url) coverReady = false;
    };
    img.src = url;
  };

  /** 底色需要变的时候才重算：面板里换选项、换歌、换主题都会走到这里。 */
  const applyLook = (): void => {
    const transparent = syncTransparency();
    const mode = settings.bgMode;
    const key = `${mode}|${settings.bgColor}|${settings.textMode}|${settings.textColor}|${paletteNow.join(',')}|${transparent ? 'transparent' : 'opaque'}`;
    if (key === lookKey) return;
    lookKey = key;
    clouds = [];
    root.style.removeProperty('--zhiye-wash-a');
    root.style.removeProperty('--zhiye-wash-b');
    root.style.background = '';
    /** 透明时只清空舞台底色；关闭透明后照常写回当前设置算出的背景。 */
    const setRootBackground = (value: string): void => {
      root.style.background = transparent ? '' : value;
    };
    const applyInk = (ink: string): void => {
      setInk(ink);
      setCoverWash(paletteNow.length ? paletteNow : null);
    };
    if (mode === 'cover') {
      // 底子交给模糊封面；字色按封面上真实取到的亮度分布推，而不是按色板的平均色猜。
      const bg: [number, number, number] = coverStats ? coverStats.avg : [246, 240, 228];
      const base = resolveInk(bg);
      applyInk(coverStats ? coverInk(base) : base);
      root.style.removeProperty('--zhiye-wash-a');
      root.style.removeProperty('--zhiye-wash-b');
      setRootBackground(coverReady ? '#141210' : '');
      return;
    }
    if (mode === 'auto') {
      if (buildClouds(paletteNow)) {
        const rgbs = paletteNow.map(parseHex).filter((item): item is [number, number, number] => item !== null);
        const avg: [number, number, number] = [0, 0, 0];
        for (const rgb of rgbs) {
          avg[0] += rgb[0] / rgbs.length;
          avg[1] += rgb[1] / rgbs.length;
          avg[2] += rgb[2] / rgbs.length;
        }
        // 云底是 rgb() 串：以前丢给 parseHex 得到 null，字色就退回主题那一抹淡金，
        // 在浅色云上等于看不见 —— 预览面板「只有一张空纸」就是这里。
        applyInk(resolveInk(readRgb(cloudBase) ?? [246, 240, 228]));
        // applyInk 会重新写回封面水色；云层已经是不透明的一整张，边缝用云底兜住。
        root.style.removeProperty('--zhiye-wash-a');
        root.style.removeProperty('--zhiye-wash-b');
        setRootBackground(cloudBase);
        return;
      }
      // 没封面就退回纸白。
      setRootBackground('#f6f0e4');
      applyInk(INK);
      return;
    }
    if (mode === 'white') {
      setRootBackground('#ffffff');
      applyInk(resolveInk([255, 255, 255]));
      return;
    }
    if (mode === 'black') {
      setRootBackground('#0b0b0d');
      applyInk(resolveInk([11, 11, 13]));
      return;
    }
    setRootBackground(settings.bgColor);
    const rgb = parseHex(settings.bgColor);
    applyInk(resolveInk(rgb));
  };

  /** 画面上真正用的镜头位置（基准 + 唱句跟随偏移）。 */
  let viewX = 0;
  let viewY = 0;
  /** 唱一句时镜头沿句子从左往右的跟随偏移（缓速，不抢字） */
  let followOffX = 0;
  let followOffY = 0;
  let followStamp = 0;
  /* 跟随的弹簧速度：换句时不清零，镜头带着上一句的余速接进下一句（文闪同款）。 */
  let followVX = 0;
  let followVY = 0;

  /* ── 姿态 ─────────────────────────────────────────────────────── */

  const FLY_DUR = 520;
  /**
   * 墨刚落纸是「湿」的：字比最终略涨一点点，520ms 里收干。
   * 飞行末段的字号目标也乘同一个系数，落座那一帧才对得上，不会突然胀一下。
   */
  const WET_SWELL = 0.055;
  const WET_DRY_MS = 520;
  /**
   * 落座笔压：落定那 90ms 里字略收一点、墨略重一点，像笔尖摁下去。
   * 飞行末段的字号与浓淡目标都对齐到「摁下去」的状态，落座那一帧才是连续的。
   */
  const PRESS_SQUEEZE = 0.035;
  const PRESS_MS = 90;
  /** 退散：一颗字从座位回到纸面走多久。比飞入长得多，才不像被弹走。 */
  const RELEASE_DUR = 1200;
  /** 退散逐字错峰：整句从左到右一颗颗松开，而不是同时炸开。 */
  const RELEASE_STAGGER = 46;
  /** 没人接的自散更慢：等太久之后是「化开」，不是「被带走」。 */
  const IDLE_RELEASE_DUR = 2600;
  /** 自散错峰更大，整句像一层薄雾从一头开始变淡。 */
  const IDLE_RELEASE_STAGGER = 96;

  const poseB: Pose = { x: 0, y: 0, size: 0, rot: 0, rotX: 0, rotY: 0, alpha: 0, seated: 0, active: false };

  /** 不参与这句演唱的字：按散位漂着，浓淡压一点。 */
  const staticPose = (entry: Entry, now: number, out: Pose): Pose => {
    out.x = entry.hx + entry.driftAmp * sinLut(now * 0.00038 + entry.driftPhase);
    out.y = entry.hy + entry.driftAmp * 0.7 * cosLut(now * 0.00031 + entry.driftPhase * 1.3);
    out.size = entry.hSize;
    out.rot = entry.hRot;
    out.rotX = 0;
    out.rotY = 0;
    out.alpha = entry.hAlpha * 0.8;
    out.seated = 0;
    out.active = false;
    return out;
  };

  /** 由歌词时间推姿态：散着 / 飞 / 坐 / 散开。 */
  /** 散字重生：换字、换字体、换位置、换寿命，像浮尘一样一轮一轮地来去。 */
  const respawnFiller = (entry: Entry, now: number): void => {
    entry.ch = worldChars.length > 0 ? worldChars[Math.floor(Math.random() * worldChars.length)] : '字';
    const font = pickGlyphFont(entry.ch);
    const weight = 300 + Math.floor(Math.random() * 2) * 100;
    const hSize = 22 + Math.random() * 32;
    entry.fontHome = `${weight} ${hSize.toFixed(1)}px ${font}`;
    entry.fontSeat = entry.fontHome;
    entry.hSize = hSize;
    entry.hAlpha = 0.1 + Math.random() * 0.18;
    entry.hRot = (Math.random() - 0.5) * 0.6;
    entry.hx = (Math.random() * 2 - 1) * worldReachX;
    entry.hy = (Math.random() * 2 - 1) * worldReachY;
    entry.z = Z_MIN + Math.random() * (Z_MAX - Z_MIN);
    entry.driftAmp = (30 + Math.random() * 58) * settings.driftScale;
    entry.driftPhase = Math.random() * Math.PI * 2;
    entry.spinW = 0.00018 + Math.random() * 0.0003;
    entry.spinAmp = (0.05 + Math.random() * 0.22) * settings.spinScale;
    entry.spinAX = (0.2 + Math.random() * 0.55) * settings.spinScale;
    entry.spinWX = 0.0004 + Math.random() * 0.0007;
    entry.spinAY = (0.22 + Math.random() * 0.6) * settings.spinScale;
    entry.spinWY = 0.00033 + Math.random() * 0.0008;
    entry.bornAt = now;
    entry.lifeMs = settings.lifeSec * 1000 * (0.7 + Math.random() * 0.6);
    entry.fadeInMs = 600 + Math.random() * 700;
    entry.fadeOutMs = 1400 + Math.random() * 900;
    entry.sprite = null;
    entry.fontCache.clear();
  };

  const poseOf = (entry: Entry, ms: number, now: number, out: Pose): Pose => {
    // 散字像粒子：有寿命，生→飘→转→淡出→重生。
    let env = 1;
    let drift: number;
    let driftY: number;
    if (entry.line < 0) {
      if (entry.lifeMs <= 0 || now - entry.bornAt >= entry.lifeMs) respawnFiller(entry, now);
      const aged = Math.max(0, now - entry.bornAt);
      const fadeIn = entry.fadeInMs > 0 ? Math.min(1, aged / entry.fadeInMs) : 1;
      const fadeOut = entry.fadeOutMs > 0
        ? Math.min(1, Math.max(0, (entry.lifeMs - aged) / entry.fadeOutMs))
        : 1;
      env = Math.min(fadeIn, fadeOut);
      // 两个不同频率叠在一起，才不像整齐的钟摆。
      drift = entry.driftAmp * sinLut(now * 0.00078 + entry.driftPhase)
        + entry.driftAmp * 0.45 * sinLut(now * 0.00033 + entry.driftPhase * 2.7);
      driftY = entry.driftAmp * 0.72 * cosLut(now * 0.00061 + entry.driftPhase * 1.3)
        + entry.driftAmp * 0.3 * cosLut(now * 0.00024 + entry.driftPhase * 1.9);
    } else {
      drift = entry.driftAmp * sinLut(now * 0.00078 + entry.driftPhase);
      driftY = entry.driftAmp * 0.72 * cosLut(now * 0.00061 + entry.driftPhase * 1.3);
    }
    const hx = entry.hx + drift;
    const hy = entry.hy + driftY;
    out.x = hx;
    out.y = hy;
    out.size = entry.hSize;
    if (entry.line < 0) {
      out.rot = entry.hRot + entry.spinAmp * sinLut(now * entry.spinW * 6.2831853 + entry.driftPhase * 3.1);
      // x / y 两轴用不同的频率与相位：同一颗字的三个轴永远不同步，翻起来才不机械。
      out.rotX = entry.spinAX * sinLut(now * entry.spinWX + entry.driftPhase * 1.7);
      out.rotY = entry.spinAY * cosLut(now * entry.spinWY + entry.driftPhase * 2.3);
    } else {
      out.rot = entry.hRot;
      out.rotX = 0;
      out.rotY = 0;
    }
    out.alpha = entry.hAlpha * env;
    out.seated = 0;
    out.active = false;
    if (entry.line < 0) return out;

    const releaseStart = entry.releaseAt + entry.releaseDelay;
    const releaseDur = entry.idleDissolve ? IDLE_RELEASE_DUR : RELEASE_DUR;
    if (ms >= releaseStart + releaseDur) {
      // 自散完就彻底没了：它不是回到字堆里，而是化掉。
      if (entry.idleDissolve) out.alpha = 0;
      return out;
    }
    if (ms >= releaseStart) {
      const raw = Math.min(1, (ms - releaseStart) / releaseDur);
      // 慢起慢收：两头都轻，中间才移动，读起来是「散开」而不是「弹飞」。
      const t = raw * raw * (3 - 2 * raw);
      /*
       * 退场的起点取「这一句在 releaseStart 那一刻实际的样子」，而不是座位坐标。
       * 快歌里下一句可能在上一句还没落座完就顶上来（fly 没走完就 release），
       * 以前会先「啪」地吸回座位再飞走 —— 那就是退场抽搐的那一帧。
       */
      const flyStartAt = entry.startMs - entry.flyLead;
      const flySpan = entry.startMs - flyStartAt + FLY_DUR;
      const flyRaw = Math.min(1, Math.max(0, (releaseStart - flyStartAt) / flySpan));
      const eLand = 1 - Math.pow(1 - flyRaw, 4);
      const growBase = 1 - Math.pow(1 - flyRaw, 3);
      const grow = growBase + (flyRaw > 0.55 ? Math.sin(((flyRaw - 0.55) / 0.45) * Math.PI) * 0.045 : 0);
      const landed = ms >= entry.startMs + FLY_DUR;
      const fromX = landed ? entry.sx : hx + (entry.sx - hx) * eLand;
      const fromY = landed ? entry.sy : hy + (entry.sy - hy) * eLand;
      const fromSize = landed ? entry.sSize : entry.hSize + (entry.sSize * (1 + WET_SWELL - PRESS_SQUEEZE) - entry.hSize) * grow;
      const fromRot = landed ? entry.sRot : entry.hRot + (entry.sRot - entry.hRot) * Math.pow(eLand, 0.85);
      const fromAlpha = landed ? 0.92 : entry.hAlpha + (0.97 - entry.hAlpha) * growBase;
      // 中途轻轻抬一下再落回纸面，像墨从纸上浮起来。
      const lift = Math.sin(raw * Math.PI) * fromSize * 0.06;
      out.x = fromX + (hx - fromX) * t;
      out.y = fromY + (hy - fromY) * t - lift;
      out.size = fromSize + (entry.hSize - fromSize) * t;
      // 散开的路上顺势让一点偏航：字从纸上浮起来会比平贴时更「立」一点。
      out.rot = fromRot + (entry.hRot - fromRot) * t;
      out.rotX = 0;
      out.rotY = 0;
      // 自散一路淡到 0；被下一句顶掉时仍落回纸面的字色。
      out.alpha = (fromAlpha + (entry.hAlpha - fromAlpha) * t) * (entry.idleDissolve ? 1 - t : 1);
      out.seated = 1 - t;
      out.active = true;
      return out;
    }
    if (ms >= entry.startMs + FLY_DUR) {
      // 呼吸从落座那一刻淡入：落地那帧 y 正好等于 sy，不会先跳 1px 再开始呼吸。
      const breathe = Math.min(1, (ms - entry.startMs - FLY_DUR) / 320);
      out.x = entry.sx;
      out.y = entry.sy + (reducedMotion.matches ? 0 : sinLut(now * 0.0011 + entry.driftPhase) * entry.sSize * 0.02 * breathe);
      const dry = 1 - Math.min(1, Math.max(0, (ms - entry.startMs - FLY_DUR) / WET_DRY_MS));
      const press = 1 - Math.min(1, Math.max(0, (ms - entry.startMs - FLY_DUR) / PRESS_MS));
      out.size = entry.sSize * (1 + WET_SWELL * dry * dry - PRESS_SQUEEZE * press);
      // 落座后保留这颗字自己的角：一行字因此不是排出来的，是一颗颗摆上去的。
      out.rot = entry.sRot;
      out.rotX = 0;
      out.rotY = 0;
      // 笔顺：还没唱到的字 0.92，正在唱的那颗提到 0.96，唱过之后回落到 0.86。
      // 一句读下来因此有先后，而不是整行同时出现、又同时定住。
      const sung = Math.min(1, Math.max(0, (ms - entry.endMs) / 260));
      const live = Math.min(1, Math.max(0, (ms - entry.startMs) / 180)) * (1 - sung);
      out.alpha = 0.92 - 0.06 * sung + 0.04 * live + 0.02 * press;
      out.seated = 1;
      out.active = true;
      return out;
    }
    const flyStart = entry.startMs - entry.flyLead;
    if (ms >= flyStart) {
      const span = entry.startMs - flyStart + FLY_DUR;
      const raw = Math.min(1, Math.max(0, (ms - flyStart) / span));
      // 位置用四次缓出：前段走得果断，后段拖一条长尾巴慢慢贴上去，
      // 不再像正弦那样「到点就停」。raw=1 时 e 正好为 1，落座仍然连续。
      const e = 1 - Math.pow(1 - raw, 4);
      // 放大用三次缓出，并在末段留 4% 的轻微过冲，像轻轻的「落定」。
      const growBase = 1 - Math.pow(1 - raw, 3);
      const grow = growBase + (raw > 0.55 ? Math.sin((raw - 0.55) / 0.45 * Math.PI) * 0.045 : 0);
      out.x = hx + (entry.sx - hx) * e;
      out.y = hy + (entry.sy - hy) * e;
      out.size = entry.hSize + (entry.sSize * (1 + WET_SWELL - PRESS_SQUEEZE) - entry.hSize) * grow;
      // 角也跟着飞行慢慢转到落座角：落座那一刻正好对位，不会在落地时突然一跳。
      out.rot = entry.hRot + (entry.sRot - entry.hRot) * Math.pow(e, 0.85);
      out.rotX = 0;
      out.rotY = 0;
      // 只有墨色一路加深，没有换色、没有高亮。
      out.alpha = entry.hAlpha + (0.97 - entry.hAlpha) * growBase;
      out.seated = e;
      out.active = true;
    }
    return out;
  };

  /** 三轴都近似为 0 时走最快的直绘路径。 */
  const identityGlyph = (p: Pose): boolean =>
    Math.abs(p.rot) < 0.004 && Math.abs(p.rotX) < 0.004 && Math.abs(p.rotY) < 0.004;

  /**
   * 一颗字绕 x / y / z 三轴转，投影到屏幕（正交）后是一个 2×2 线性变换。
   *
   * canvas 只有 2D 仿射，但「平面绕任意轴转」本身就是一个 2×2 矩阵 ——
   * 绕 y 转 → 横向压缩（±cos），绕 x 转 → 纵向压缩，两者叠加再乘上绕 z 的旋转。
   * 数学上是把 Rz·Ry·Rx 作用在 z=0 的平面上取左上 2×2：
   *   m00 = cosZ·cosY            m01 = cosZ·sinX·sinY − sinZ·cosX
   *   m10 = sinZ·cosY            m11 = sinZ·sinX·sinY + cosZ·cosX
   * 转到侧面时字会收窄、翻过去会镜像，和真 3D 一样，只是没有近大远小。
   */
  const glyphMatrix = (p: Pose): void => {
    if (!ctx) return;
    const cz = Math.cos(p.rot);
    const sz = Math.sin(p.rot);
    const cx = Math.cos(p.rotX);
    const sxr = Math.sin(p.rotX);
    const cy = Math.cos(p.rotY);
    const syr = Math.sin(p.rotY);
    ctx.transform(cz * cy, sz * cy, cz * sxr * syr - sz * cx, sz * sxr * syr + cz * cx, 0, 0);
  };

  /**
   * 画一个字。
   * 所有字都在世界坐标里，朝向固定；是镜头转过去对准它，而不是它扭过来对准镜头。
   * 这样换句时镜头飞过去，字只会随着透视自然变化，不会「一边正对镜头一边被甩远」。
   */
  const drawEntry = (entry: Entry, p: Pose, zoom: number): void => {
    if (!ctx) return;
    const dx = p.x - viewX;
    const dy = p.y - viewY;
    const dz = entry.z - camZ;
    // 世界绕镜头竖轴反着转，等价于镜头原地转头（三角每帧只算一次）。
    const cx = dx * cosYaw - dz * sinYaw;
    const cz = dx * sinYaw + dz * cosYaw;
    const depth = cz;
    const denom = FOCAL + depth;
    // 贴在镜头上的字投出来会爆开，直接不画（它本来也糊得看不出是字）。
    if (denom < 110) return;
    // 远近已经在排版里乘过一次，这里只做透视与滚轮推拉，不再乘 cameraZoom。
    const scale = zoom * effZoom * (FOCAL / denom);
    const sx = width / 2 + cx * scale;
    const sy = height / 2 + dy * scale;
    const size = p.size * scale;
    if (size < MIN_DRAWN_PX) return;
    if (sx < -size || sx > width + size || sy < -size || sy > height + size) return;
    // 贴到镜头前的大字只是糊成一团，不画。
    if (entry.line < 0 && size > 300) return;

    // 不硬切：刚够尺寸、刚进画面的字用浓淡淡入淡出。
    // 之前是直接 return，转头时字会在屏幕边缘一顿一顿地闪出来。
    const sizeFade = Math.min(1, (size - MIN_DRAWN_PX) / MIN_DRAWN_PX);
    const edgeX = Math.min(sx, width - sx) / edgeFadePx;
    const edgeY = Math.min(sy, height - sy) / edgeFadePx;
    const edgeFade = Math.max(0, Math.min(1, edgeX)) * Math.max(0, Math.min(1, edgeY));
    if (edgeFade <= 0.02) return;

    // 从镜头前掠过的字渐隐，不然会突然糊满一屏。
    const nearFade = denom < 360 ? Math.max(0, (denom - 110) / 250) : 1;
    let alpha = p.alpha * nearFade * sizeFade * edgeFade * (entry.line < 0 && depth > 600 ? 0.82 : 1);
    // 挡在歌词前面的散字压一档浓淡：要「穿过字」的感觉，但别把这一句读没了。
    if (entry.line < 0 && depth < -80 && depth > -760) alpha *= 0.72;
    if (alpha <= 0.02) return;

    // 一个颜色到底：只让浓淡变，字还是同一个字，不加下划线、不弹、不描边。
    // 字形先画进离屏图（散字连倾角一起烘进去），逐帧只做一次 blit。
    // 一颗字只烘一张图：尺寸在飞行中一直在变，若按 p.size 烘就是每帧重建离屏画布。
    // 用这颗字自己的最大尺寸烘，落座时按比例缩下来，墨迹不会因为缩放丢边。
    const bake = entry.line < 0 ? entry.hSize : Math.max(entry.hSize, entry.sSize);
    // 重点词要换颜色，精灵图是按墨色烘的，这里让它走文字直绘（每行只有几颗）。
    const accent = entry.accentColor !== '' && alpha > 0.02;
    // 「全部辉光」打开后，普通字也带同色光晕（重点词本来就发光，不受影响）。
    const glow = settings.glowAll && alpha > 0.02;
    const sprite = accent ? null : spriteOf(entry, bake, false, glow && quality < 2);
    if (sprite) {
      const side = p.size * spriteRatio(entry);
      const half = side / 2;
      ctx.globalAlpha = alpha;
      if (identityGlyph(p)) {
        ctx.drawImage(sprite, sx - half, sy - half, side, side);
      } else {
        ctx.save();
        ctx.translate(sx, sy);
        glyphMatrix(p);
        ctx.drawImage(sprite, -half, -half, side, side);
        ctx.restore();
      }
      ctx.globalAlpha = 1;
      return;
    }
    // 回退：离屏画布建不出来才走文字直绘。
    const font = entry.line < 0 ? entry.fontHome : fontAt(entry, p.size);
    if (font !== lastFont) {
      ctx.font = font;
      lastFont = font;
    }
    ctx.fillStyle = accent
      ? hexToRgba(entry.accentColor, alpha)
      : inkStyleTable[Math.max(0, Math.min(50, Math.round(alpha * 50)))];
    if (accent || glow) {
      // 重点词要会发光：同色影子撑开一圈，随字自己变淡。普通字开了「全部辉光」也一样。
      ctx.shadowColor = accent
        ? hexToRgba(entry.accentColor, Math.min(1, alpha * 0.85))
        : `rgba(${inkNow},${Math.min(1, alpha * 0.85).toFixed(3)})`;
      ctx.shadowBlur = Math.max(10, p.size * 0.32);
    }
    if (identityGlyph(p)) {
      ctx.fillText(entry.ch, sx, sy);
    } else {
      ctx.save();
      ctx.translate(sx, sy);
      glyphMatrix(p);
      ctx.fillText(entry.ch, 0, 0);
      ctx.restore();
    }
    if (accent || glow) {
      ctx.shadowBlur = 0;
      ctx.shadowColor = 'transparent';
    }
  };

  /* ────────────────────────────────────────────────────────────
   * 叠印（overprint）
   * 唱过的句子不再「飞走就没了」：它散完之后会留下一层很淡的墨，
   * 停在原来的座位上，越唱越厚。一张手抄纸之所以像纸，是因为它被写过很多遍。
   * 只留最近 GHOST_LIMIT 句 —— 再往后既看不出，也没必要为它多画几十个字。
   * ──────────────────────────────────────────────────────────── */
  const GHOST_LIMIT = 8;

  /* ────────────────────────────────────────────────────────────
   * 自适应画质
   * 这一页现在叠了：封面、云、纸纹、叠印、牵丝、墨晕、飞白、光晕。
   * 弱显卡上逐帧全画会掉到 20fps 以下，而用户不会去关开关 ——
   * 所以自己让路：帧时间连续偏高就降一档，回暖了再一档一档涨回来。
   *   0 = 全画    1 = 云层隔帧   2 = 只留必要的
   * ──────────────────────────────────────────────────────────── */
  let frameAvg = 16.7;
  let quality = 0;
  let qualityAt = 0;
  let frameSeq = 0;
  const GHOST_ALPHA = 0.088;
  /** 纸面强度：0–1，统一缩放叠印 / 牵丝 / 墨晕 / 飞白 / 呼吸。 */
  const paperMix = (): number => Math.max(0, Math.min(1, settings.paperStrength));
  const ghostPose: Pose = { x: 0, y: 0, size: 0, rot: 0, rotX: 0, rotY: 0, alpha: 0, seated: 1, active: false };
  const drawOverprint = (ms: number, zoom: number, cur: number): void => {
    const ghostLimit = quality >= 2 ? 4 : quality === 1 ? 6 : GHOST_LIMIT;
    for (let back = 2; back <= ghostLimit; back += 1) {
      const line = cur - back;
      if (line < 0) break;
      const entries = lineEntries[line];
      if (!entries || entries.length === 0) continue;
      if (!seatedLines.has(line)) continue;
      // 等这一句彻底散完，才把座位上的墨当成「写过的字」。
      let relEnd = 0;
      for (let i = 0; i < entries.length; i += 1) {
        const e = entries[i];
        const end = e.releaseAt + e.releaseDelay;
        if (end > relEnd) relEnd = end;
      }
      const gt = Math.min(1, Math.max(0, (ms - relEnd - RELEASE_DUR) / 900));
      if (gt <= 0.01) continue;
      // 越老越淡：刚写的那句最清楚，八句之前几乎只是纸的一部分。
      // 密集段落自动克制：句与句隔得越近，旧墨压得越低，免得一屏黑。
      const seq = song?.lines ?? [];
      const gap = cur > 0 && seq[cur] && seq[cur - 1] ? seq[cur].timeMs - seq[cur - 1].timeMs : 4000;
      const pace = Math.max(0, Math.min(1, gap / 2600));
      const alpha = (GHOST_ALPHA * paperMix() * (0.55 + 0.45 * pace)) / (1 + (back - 2) * 0.24) * gt;
      for (let i = 0; i < entries.length; i += 1) {
        const e = entries[i];
        if (!e.ch) continue;
        ghostPose.x = e.sx;
        ghostPose.y = e.sy;
        ghostPose.size = e.sSize;
        ghostPose.rot = e.sRot;
        ghostPose.alpha = alpha;
        drawEntry(e, ghostPose, zoom);
      }
    }
  };

  /* ────────────────────────────────────────────────────────────
   * 牵丝（thread）
   * 上一句最后一个字 → 这一句第一个字，一笔连过去，写完自己化开。
   * 让散在纸上的句子读起来是「一段话」，而不是一堆互不相干的块。
   * ──────────────────────────────────────────────────────────── */
  const drawThread = (ms: number, zoom: number, at: number): void => {
    if (!ctx || at < 1) return;
    const cur = lineEntries[at];
    const prev = lineEntries[at - 1];
    if (!cur || cur.length === 0 || !prev || prev.length === 0) return;
    if (!seatedLines.has(at) || !seatedLines.has(at - 1)) return;
    const from = prev[prev.length - 1];
    const to = cur[0];
    const head = to.startMs + FLY_DUR;
    const fin = Math.min(1, Math.max(0, (ms - head) / 280));
    if (fin <= 0.01) return;
    let tail = 0;
    for (let i = 0; i < cur.length; i += 1) if (cur[i].endMs > tail) tail = cur[i].endMs;
    const fout = Math.max(0, Math.min(1, (tail + 1400 - ms) / 1400));
    const alpha = 0.15 * paperMix() * fin * fout;
    if (alpha <= 0.006) return;

    // 投影到屏幕：与 drawEntry 同一套算式，线才能贴在字之间而不是浮在上层。
    const project = (wx: number, wy: number, wz: number, out: { x: number; y: number; ok: boolean }): void => {
      const dx = wx - viewX;
      const dy = wy - viewY;
      const dz = wz - camZ;
      const cx = dx * cosYaw - dz * sinYaw;
      const cz = dx * sinYaw + dz * cosYaw;
      const denom = FOCAL + cz;
      if (denom < 140) {
        out.ok = false;
        return;
      }
      const scale = zoom * effZoom * (FOCAL / denom);
      out.x = width / 2 + cx * scale;
      out.y = height / 2 + dy * scale;
      out.ok = true;
    };
    const a = { x: 0, y: 0, ok: false };
    const b = { x: 0, y: 0, ok: false };
    project(from.sx, from.sy, from.z, a);
    project(to.sx, to.sy, to.z, b);
    if (!a.ok || !b.ok) return;
    if (Math.abs(a.x - b.x) > width * 1.6 || Math.abs(a.y - b.y) > height * 1.6) return;

    // 控制点：中点抬起一点、往侧面让一点，像手腕自然带过去的一道弧。
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.max(1, Math.hypot(dx, dy));
    const lift = Math.min(120, len * 0.16);
    const cxp = (a.x + b.x) / 2 - (dy / len) * lift * 0.55;
    const cyp = (a.y + b.y) / 2 + (dx / len) * lift * 0.55 - lift * 0.5;
    ctx.save();
    ctx.strokeStyle = `rgba(${inkNow},${alpha.toFixed(3)})`;
    ctx.lineWidth = 1.15;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.quadraticCurveTo(cxp, cyp, b.x, b.y);
    ctx.stroke();
    ctx.restore();
  };

  /* ────────────────────────────────────────────────────────────
   * 墨晕（ink bloom）
   * 重点词落座的那一下，先在它下面晕开一圈淡墨，820ms 收回去。
   * 有这一圈「落笔」的力，重点词才是被写重的，而不是被点了高亮。
   * ──────────────────────────────────────────────────────────── */
  const drawInkBloom = (ms: number, zoom: number, at: number): void => {
    if (!ctx) return;
    const entries = lineEntries[at];
    if (!entries || entries.length === 0) return;
    for (let i = 0; i < entries.length; i += 1) {
      const e = entries[i];
      if (e.accentColor === '') continue;
      const t = (ms - (e.startMs + FLY_DUR)) / 820;
      if (t <= 0 || t >= 1) continue;
      const dx = e.sx - viewX;
      const dy = e.sy - viewY;
      const dz = e.z - camZ;
      const cx = dx * cosYaw - dz * sinYaw;
      const cz = dx * sinYaw + dz * cosYaw;
      const denom = FOCAL + cz;
      if (denom < 140) continue;
      const scale = zoom * effZoom * (FOCAL / denom);
      const sx = width / 2 + cx * scale;
      const sy = height / 2 + dy * scale;
      const r = Math.max(6, e.sSize * scale * (0.55 + t * 1.35));
      if (sx < -r || sx > width + r || sy < -r || sy > height + r) continue;
      const a = 0.20 * paperMix() * (1 - t) * (1 - t);
      const grad = ctx.createRadialGradient(sx, sy, 0, sx, sy, r);
      grad.addColorStop(0, hexToRgba(e.accentColor, a));
      grad.addColorStop(0.55, hexToRgba(e.accentColor, a * 0.42));
      grad.addColorStop(1, hexToRgba(e.accentColor, 0));
      ctx.save();
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(sx, sy, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  };

  /* ────────────────────────────────────────────────────────────
   * 飞白（trail）
   * 句子散开时，字不是「整块飞走」：每颗字身后拖 4 颗越来越小的墨点，
   * 像毛笔提起来时纸面上留下的那串点。纯解析计算，不攒粒子、不留状态。
   * ──────────────────────────────────────────────────────────── */
  const drawTails = (ms: number, zoom: number, at: number): void => {
    if (!ctx) return;
    for (let back = 0; back <= 1; back += 1) {
      const entries = lineEntries[at - back];
      if (!entries || entries.length === 0) continue;
      for (let i = 0; i < entries.length; i += 1) {
        const e = entries[i];
        const rel = ms - (e.releaseAt + e.releaseDelay);
        if (rel <= 0 || rel >= RELEASE_DUR) continue;
        const t = rel / RELEASE_DUR;
        // 字从座位飞向散位：拖尾就在它身后、靠座位这一侧。
        const vx = e.hx - e.sx;
        const vy = e.hy - e.sy;
        if (Math.abs(vx) + Math.abs(vy) < 6) continue;
        for (let k = 0; k < 4; k += 1) {
          const back2 = (k + 1) * 0.14;
          const wx = e.sx + (e.hx - e.sx) * t * 0.9 - vx * back2 * t;
          const wy = e.sy + (e.hy - e.sy) * t * 0.9 - vy * back2 * t;
          const dx = wx - viewX;
          const dy = wy - viewY;
          const dz = e.z - camZ;
          const cx = dx * cosYaw - dz * sinYaw;
          const cz = dx * sinYaw + dz * cosYaw;
          const denom = FOCAL + cz;
          if (denom < 140) continue;
          const scale = zoom * effZoom * (FOCAL / denom);
          const sx = width / 2 + cx * scale;
          const sy = height / 2 + dy * scale;
          const r = Math.max(0.5, e.sSize * scale * 0.045 * (1 - k * 0.2));
          if (sx < -r || sx > width + r || sy < -r || sy > height + r) continue;
          const a = 0.17 * paperMix() * (1 - t) * (1 - k * 0.22);
          if (a <= 0.008) continue;
          ctx.fillStyle = `rgba(${inkNow},${a.toFixed(3)})`;
          ctx.beginPath();
          ctx.arc(sx, sy, r, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }
  };

  /* ────────────────────────────────────────────────────────────
   * 页码（page number）
   * 间奏空出来的时候，右下角浮一行很小的字：「第 n 句 · 共 m 句」。
   * 只在真的安静下来时才出现（上一句唱完 4 秒还没下一句），
   * 出现 2 秒，然后自己淡掉 —— 这页纸因此是可以被「翻阅」的。
   * ──────────────────────────────────────────────────────────── */
  const drawPageNumber = (ms: number, at: number): void => {
    if (!ctx || !settings.pageNumber) return;
    const seq = song?.lines ?? [];
    const next = seq[at + 1];
    const entries = lineEntries[at];
    if (!next || !entries || entries.length === 0) return;
    let sungEnd = 0;
    for (let i = 0; i < entries.length; i += 1) if (entries[i].endMs > sungEnd) sungEnd = entries[i].endMs;
    // 间奏够长才算「翻页的间歇」。
    if (next.timeMs - sungEnd < 4000) return;
    const quiet = ms - sungEnd;
    if (quiet < 260 || quiet > 2260) return;
    const fadeIn = Math.min(1, (quiet - 260) / 420);
    const fadeOut = Math.min(1, (2260 - quiet) / 520);
    const a = Math.min(fadeIn, fadeOut) * 0.42 * (0.5 + 0.5 * paperMix());
    if (a <= 0.01) return;
    const label = `第 ${at + 1} 句 · 共 ${seq.length} 句`;
    const size = Math.max(11, Math.min(15, width * 0.011));
    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.textAlign = 'right';
    ctx.textBaseline = 'alphabetic';
    ctx.font = `${size}px ${LYRIC_FALLBACK}`;
    ctx.fillStyle = `rgba(${inkNow},${a.toFixed(3)})`;
    ctx.fillText(label, width - Math.max(20, width * 0.035), height - Math.max(18, height * 0.03));
    ctx.restore();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
  };





  /* ── 每帧 ─────────────────────────────────────────────────────── */

  let lastLineIndex = -2;
  // 全局歌词字体改了要重铺整张纸：字面是在 buildWorld 里烘进每颗 entry 的。
  const offFont = onLyricFont(() => {
    if (song) buildWorld(song);
    lastLineIndex = -2;
    resume();
  });
  // 播放器任何状态变化（暂停/继续/跳播/换歌）都叫醒循环：冻结后没人排帧，只能靠事件回来。
  const offPlayer = onPlayer(() => resume());
  // 透明背景开关变化时立即同步一次覆盖类；冻结暂停（没有排帧）时也唤醒一帧重绘。
  const offTransparency = onLyricEffectTransparency((id) => {
    if (id !== 'zhiye' || disposed || !active) return;
    syncTransparency();
    resume();
  });

  const draw = (now: number): void => {
    if (!ctx) {
      root.classList.add('is-failed');
      return;
    }
    const transparent = syncTransparency();
    const ms = options?.preview ? options.preview.clock(now) : clockAt(now);
    const input = song;
    const lines = input?.lines ?? [];
    const offset = input?.lyricOffsetMs ?? 0;
    const lyricMs = ms - offset;
    const reduced = reducedMotion.matches;

    let index = -1;
    for (let i = 0; i < lines.length; i += 1) {
      if (lyricMs + 1 >= lines[i].timeMs) index = i;
      else break;
    }


    /*
     * 镜头位置只由「歌词时间」算出来：没有任何「从当前位置重新起步」的状态。
     * 每句一段贝塞尔（上一句锚点 → 本句锚点），下一句在开唱前 lead 就叠进来，
     * 上一段同时也还在往自己的锚点走完 —— 这是文闪摄像机用的错帧连接。
     * 以前每次换句都把 tween 从当前位置重启（moveStart = now、速度归零），
     * 连着切句时每一句都要重新起一次步，看着就是一顿一顿。
     */
    const target = index;
    // seg/w 在这一帧之外还要给跟随用，所以提到块外面。
    let camSeg = 0;
    let camW = 1;
    const leadOf = (i: number): number => {
      const gap = i > 0 ? Math.max(240, lines[i].timeMs - lines[i - 1].timeMs) : 60000;
      return Math.max(0, Math.min(settings.cameraLead, gap * 0.55));
    };
    /** 这一句最后一个字的结束时间：镜头最早只能在这之后起步，绝不插进上一句的尾音。 */
    const lineEndOf = (i: number): number => {
      const entries = lineEntries[i];
      const last = entries?.[entries.length - 1];
      return Math.max(lines[i].timeMs, last?.endMs ?? lines[i].timeMs);
    };
    /*
     * 「换句时长」就是这段镜头真实走的秒数，一比一，不再按机位距离缩放：
     * 以前乘了 0.7–2.6 的系数，设 1000ms 实际可能只有 700ms，看起来就是「没跟随我的设置」。
     * 距离远时速度快一点是应该的——那是摇镜的物理结果，不该偷偷改时长。
     */
    const durOf = (_i: number): number => Math.max(120, settings.cameraMoveMs);

    /** 这一段的起步时刻：句前空档有就提前起步，但永远不早于上一句最后一个字唱完。 */
    const startOf = (i: number): number => {
      if (i <= 0) return Number.NEGATIVE_INFINITY;
      return Math.max(lines[i].timeMs - durOf(i), lineEndOf(i - 1));
    };
    if (anchors.length > 0) {
      // 当前跑到第几段：最后一个「已经进入错帧窗口」的句子。
      camSeg = 0;
      // 上限不能是 index：错帧窗口在本句开唱之前就开了，那一刻 index 还停在上一句。
      // 之前限制 i <= target，窗口整段被跳过，开唱那一帧 w 直接等于 1，镜头就「闪」过去了。
      for (let i = 1; i < anchors.length; i += 1) {
        if (lyricMs + 0.5 >= startOf(i)) camSeg = i;
        else break;
      }
      const lead = camSeg > 0 ? Math.max(1, leadOf(camSeg)) : 1;
      const raw = camSeg > 0 ? Math.min(1, Math.max(0, (lyricMs - (lines[camSeg].timeMs - lead)) / lead)) : 1;
      // 错帧权重：新段落从 0 平滑升到 1（开唱那一刻刚好接管）；旧段落同一窗口里继续走向自己的锚点。
      camW = camSeg > 0 ? raw * raw * (3 - 2 * raw) : 1;
      /*
       * 相机只吃**一条**缓动曲线：segAt 内部用设置里的贝塞尔（curveX1…curveY2）
       * 从上一句锚点走到这一句锚点，走到头速度自然归零。
       * 以前这里又乘了一道 camW（错帧权重，本身也是 smoothstep），两道缓动叠起来
       * 中段速度翻倍、末段却提前停住 —— 就是「换句直接停下、没用我的缓速曲线」。
       * camW 现在只留给跟随偏移的交叉淡化，不再参与相机位置。
       */
      if (camSegState !== camSeg) {
        camFrom = camSegState < 0
          ? { x: anchors[0].x, y: anchors[0].y, z: anchors[0].z, yaw: anchors[0].yaw, roll: anchors[0].roll }
          : { x: camX, y: camY, z: camZ, yaw: camYaw, roll: camRollRaw };
        camSegState = camSeg;
        camStartLyric = lines[camSeg]?.songCard ? Math.max(0, startOf(camSeg)) : lyricMs;
      }
      const to = anchors[camSeg];
      const durCam = durOf(camSeg);
      const ct = Math.min(1, Math.max(0, (lyricMs - camStartLyric) / durCam));
      const ce = reduced ? 1 : easeCamera(ct);
      camX = camFrom.x + (to.x - camFrom.x) * ce;
      camY = camFrom.y + (to.y - camFrom.y) * ce;
      camZ = camFrom.z + (to.z - camFrom.z) * ce;
      camYaw = camFrom.yaw + (to.yaw - camFrom.yaw) * ce;
      // roll 也走错帧：镜头跟着句子的滚转角，比例由「镜头跟转」控制。
      // 曲线插值的是原始角度，最后才乘系数；若把乘过系数的值当起点会每段缩一次，看起来就是「卡一下、转一下」。
      camRollRaw = camFrom.roll + (to.roll - camFrom.roll) * ce;
      camRoll = camRollRaw * Math.max(0, Math.min(1, settings.rollFollow));
    }

    /*
     * 唱句跟随也是纯时间函数，和镜头用同一套错帧。
     * 以前是「找当前唱到的字 → 把目标设到它那儿 → 指数追过去」：
     * 每唱一颗字，目标就阶跃一次，画面被追着抖一下，连着唱就是一顿一顿。
     * 现在在「刚唱到的字」和「下一颗字」之间按时间平滑插值，
     * 再把上一句的偏移用同一个错帧权重叠回来，追字一路是斜的，没有台阶。
     */
    const followAt = (i: number, time: number): [number, number] => {
      if (i < 0 || i >= anchors.length || lines[i]?.songCard) return [0, 0];
      const entries = lineEntries[i];
      const anchor = anchors[i];
      if (!entries || !entries.length) return [0, 0];
      /*
       * 整句跟随：镜头在这句的长度里，从第一个字匀速滑到最后一个字，
       * 用整句进度（不是逐字跳）算焦点。逐字定位会让每颗字各走一小段、
       * 速度一节一节变，看起来就是「一顿一顿」；整句一条曲线才像摄像机在扫。
       */
      const first = entries[0];
      const last = entries[entries.length - 1];
      const start = first.startMs;
      const end = Math.max(start + 1, last.endMs);
      const raw = Math.min(1, Math.max(0, (time - start) / (end - start)));
      // 缓入缓出：句首句尾都不「啪」地起停，中间快、两头慢。
      const t = reduced ? raw : raw * raw * (3 - 2 * raw);
      const cx = first.sx + (last.sx - first.sx) * t;
      const cy = first.sy + (last.sy - first.sy) * t;
      // 投影：焦点落到屏幕中心时，viewX 应当等于焦点的世界 x（歪头补 dz·tan(yaw)）
      const dz = anchor.z - camZ;
      const scale = Math.max(0.08, effZoom * (FOCAL / Math.max(140, FOCAL + dz)));
      const yawShift = dz * Math.tan(camYaw);
      const targetX = cx - yawShift - camX;
      const targetY = cy - camY;
      /* 滑杆是开关兼强度：0 关；往上很快到 1，句子的中心就压在画面中间（默认 0.34 已居中）。 */
      const amp = Math.max(0, Math.min(1, settings.followAmp));
      const gain = amp <= 0.02 ? 0 : Math.min(1, 0.6 + 1.2 * amp);
      const maxX = (width * 0.42) / scale;
      const maxY = (height * 0.2) / scale;
      const fx = Math.max(-maxX, Math.min(maxX, targetX)) * gain;
      const fy = Math.max(-maxY, Math.min(maxY, targetY)) * gain;
      return [fx, fy];
    };


    /**
     * 空镜漂移：两条不可通约的低频正弦叠在一起，走得很慢、永远不重复，
     * 一句唱完之后镜头不会停在原地死掉。种子固定，整首歌是同一条连续路径。
     */
    const driftAt = (time: number): [number, number] => {
      const amp = Math.max(0, Math.min(1, settings.idleDrift)) * 34;
      const sec = time / 1000;
      const dx = amp * (Math.sin(sec * 0.19 + 6.1) * 0.62 + Math.sin(sec * 0.41 + 2.7) * 0.38);
      const dy = amp * 0.55 * (Math.sin(sec * 0.23 + 4.3) * 0.6 + Math.sin(sec * 0.33 + 1.9) * 0.4);
      return [dx, dy];
    };

    /**
     * 漂移权重：跟随还在推进（前 70%）时压住，句尾 30% 慢慢交给漂移；
     * 下一句开场跟随重新起来，权重再落回 0。整条连续，不会跳。
     */
    const driftWeightAt = (i: number, time: number): number => {
      if (i < 0 || i >= lineEntries.length) return 0;
      const entries = lineEntries[i];
      if (!entries || !entries.length) return 0;
      const start = entries[0].startMs;
      const end = Math.max(start + 1, entries[entries.length - 1].endMs);
      const raw = Math.min(1, Math.max(0, (time - start) / (end - start)));
      /*
       * 漂移权重做成「两端都是 0 的钟形」：
       * 以前是「前 70% 压住、后 30% 放到 1」，于是这句结尾权重=1、下一句开头权重=0，
       * 换句那一帧漂移偏移被瞬间抽走，画面就是「顿一下」。
       * 现在入场 25%、退场 25% 各淡一次，换句处偏移本来就是 0，接得上。
       */
      const rise = Math.min(1, raw / 0.25);
      const fall = Math.min(1, (1 - raw) / 0.25);
      const bell = (v: number) => v * v * (3 - 2 * v);
      return bell(rise) * bell(fall);
    };

    if (anchors.length > 0) {
      // 错帧权重已经在上面算好（w），跟随偏移和镜头共用同一个 w：
      // 上一句的跟随还在走完，下一句的跟随从 0 慢慢接进来，换句处没有台阶。
      // 跟随只认「正在唱的这句」（index），不提前吃下一句的焦点：
      // 否则上一句最后几个字还在唱，画面已经被下一句的首字拽走。
      const fa = followAt(index, lyricMs);
      const wantX = fa[0];
      const wantY = fa[1];
      /*
       * 跟随用「临届阻尼弹簧」追目标（和文闪的镜头同一套 smoothDamp）：
       * 沿句子的进度给出速度曲线——句首句尾慢、中段快，弹簧的 soft 时间按曲线反比缩放。
       * 换句时目标换了，但速度不清零，上一句的余速直接把镜头带进下一句，
       * 不会出现「走完—停住—重新起势」，密集换句也就不会一段一段地顿。
       */
      const fdt = Math.min(0.1, Math.max(0.004, followStamp ? (now - followStamp) / 1000 : 0.016));
      followStamp = now;
      const ents = lineEntries[camSeg] ?? [];
      const firstMs = ents[0]?.startMs ?? 0;
      const lastMs = Math.max(firstMs + 1, ents[ents.length - 1]?.endMs ?? firstMs + 1);
      const p = Math.min(1, Math.max(0, (lyricMs - firstMs) / (lastMs - firstMs)));
      const slope = (() => {
        const [x1, y1, x2, y2] = [settings.curveX1, settings.curveY1, settings.curveX2, settings.curveY2];
        const cubic = (u: number, a: number, b: number) => u * (3 * (1 - u) * ((1 - u) * a + u * b) + u * u);
        let lo = 0;
        let hi = 1;
        for (let k = 0; k < 16; k += 1) {
          const mid = (lo + hi) / 2;
          if (cubic(mid, x1, x2) < p) lo = mid;
          else hi = mid;
        }
        const u = (lo + hi) / 2;
        const dx = 3 * (1 - u) * (1 - u) * x1 + 6 * (1 - u) * u * (x2 - x1) + 3 * u * u * (1 - x2);
        const dy = 3 * (1 - u) * (1 - u) * y1 + 6 * (1 - u) * u * (y2 - y1) + 3 * u * u * (1 - y2);
        return dx <= 1e-4 ? 1 : Math.max(0.35, Math.min(2, dy / dx));
      })();
      const soft = Math.max(0.10, Math.min(0.6, (settings.cameraMoveMs / 1000) * 0.34 / slope));
      if (reduced) {
        followOffX = wantX;
        followOffY = wantY;
        followVX = 0;
        followVY = 0;
      } else {
        const step = (current: number, target: number, velocity: number) => {
          const omega = 2 / Math.max(0.0001, soft);
          const x = omega * fdt;
          const decay = 1 / (1 + x + 0.48 * x * x + 0.235 * x * x * x);
          const change = current - target;
          const temp = (velocity + omega * change) * fdt;
          return { value: target + (change + temp) * decay, velocity: (velocity - omega * temp) * decay };
        };
        const sx = step(followOffX, wantX, followVX);
        followOffX = sx.value;
        followVX = sx.velocity;
        const sy = step(followOffY, wantY, followVY);
        followOffY = sy.value;
        followVY = sy.velocity;
      }
    } else {
      followOffX = 0;
      followOffY = 0;
    }
    // 唱句跟随是叠加在基准位置上的偏移：镜头先到句子，再随字往右挪。
    const driftW = Math.min(
      1,
      Math.max(0, driftWeightAt(camSeg - 1, lyricMs) * (1 - camW) + driftWeightAt(camSeg, lyricMs) * camW),
    );
    const [driftX, driftY] = driftAt(lyricMs);
    // 跟随走到句尾之后叠一点永不停止的慢漂移：镜头不会站住。
    viewX = camX + followOffX + driftX * driftW;
    viewY = camY + followOffY + driftY * driftW + dragPitch;

    /*
     * 手持晃动：三条不可通约的低频正弦叠成「平滑随机」，不是每帧重抽的噪声 ——
     * 纯随机看着是噪点，正弦叠加才像有人端着镜头在呼吸。
     * 幅度给的是世界单位，随投影一起放大/缩小：镜头贴近字时晃得也更明显，符合手持的物理直觉。
     * 时间取 lyricMs 而不是 now：暂停时画面本来就冻结，晃动也一起停在同一帧上。
     */

    // 诊断口：只在控制台手动打开 __zhiyeDebug 时才写，正常播放零开销。
    if ((window as unknown as { __zhiyeDebug?: boolean }).__zhiyeDebug) {
      (window as unknown as { __zhiyeState?: Record<string, number> }).__zhiyeState = {
        wall: performance.now(),
        lyricMs, camSeg, camW, camX, camY, camZ, followOffX, followOffY, driftW, viewX, viewY,
        anchors: anchors.length,
      };
    }

    const arrivedAt = target >= 0 ? lines[target].timeMs : 0;
    const since = Math.max(0, lyricMs - arrivedAt);
    // 以前换句那一帧 zoom 从 1 直接变成 1.03，整页在那一帧放大 3%，就是「卡一下」。
    // 现在从 0 起势、260ms 到顶再衰减，换句前后都是连续的。
    // 入场放大用平滑起势（linear 的 pulse 在 0 处斜率突变，换句瞬间像被「顶」一下）
    const pulseRaw = Math.min(1, since / 260);
    const pulse = pulseRaw * pulseRaw * (3 - 2 * pulseRaw);
    let zoom = 1 + (reduced ? 0 : 0.028 * pulse * Math.exp(-Math.max(0, since - 260) / 820));
    /*
     * 呼吸：不做节拍检测（那会把画面做成频谱灯），而是跟着「句子」——
     * 一句开唱时轻轻呼一口气，之后 1.4 秒吐掉；再叠一层约 30 秒的极缓潮汐。
     * 幅度只有 1% 与 0.35%，肉眼看是「活着」，看不出是在缩放。
     */
    if (settings.breath && !reduced) {
      const lineStart = lines[index]?.timeMs ?? 0;
      const sinceLine = Math.max(0, lyricMs - lineStart);
      const mix = paperMix();
      zoom *= 1 + (0.010 * Math.exp(-sinceLine / 1400) + 0.0035 * Math.sin(now * 0.00021)) * mix;
    }

    if (index !== lastLineIndex) {
      lastLineIndex = index;
      seatLine(lines, index);
      seatLine(lines, index + 1);
    }
    if (target >= 0) seatLine(lines, target);
    // 底色跟着设置走：面板里换选项、换歌都会在这帧重算一次。
    applyLook();

    // 兜底：有些挂载顺序是「先 activate 再插 DOM」，那一次 bindDrag 拿不到父容器，这里补一次。
    if (!dragHost) bindDrag();

    const dtRaw = lastDrawAt ? now - lastDrawAt : 16;
    lastDrawAt = now;
    const dt = Math.max(4, Math.min(64, dtRaw));

    // 滑动平均帧时间（约 20 帧窗口），带滞回，避免在阈值上反复抖。
    frameAvg += (dt - frameAvg) * 0.08;
    frameSeq += 1;
    if (now - qualityAt > 1200) {
      if (frameAvg > 23 && quality < 2) { quality += 1; qualityAt = now; }
      else if (frameAvg < 15.5 && quality > 0) { quality -= 1; qualityAt = now; }
    }
    // 两级阻尼：松手后目标值按 650ms 回 0，当前值按 90ms 追目标。
    // 追的时候永远走指数曲线，所以拖动是缓速跟手、松手是滑回去，不会「啪」地弹。
    if (!dragging) {
      const relax = Math.exp(-dt / 650);
      dragYawT = Math.abs(dragYawT) < 0.0015 ? 0 : dragYawT * relax;
      dragPitchT = Math.abs(dragPitchT) < 0.8 ? 0 : dragPitchT * relax;
    }
    const chase = 1 - Math.exp(-dt / 90);
    dragYaw += (dragYawT - dragYaw) * chase;
    dragPitch += (dragPitchT - dragPitch) * chase;
    // 滚轮推拉：停手 140ms 后目标按 1.8 秒缓回 1，实际值再按 90ms 追目标 ——
    // 和拖动同一套两级阻尼，滚一下是「推过去再滑回来」，不是一格一格跳。
    if (performance.now() - zoomTouchedAt > 140 && zoomBiasT !== 1) {
      zoomBiasT += (1 - zoomBiasT) * (1 - Math.exp(-dt / 1800));
      if (Math.abs(zoomBiasT - 1) < 0.002) zoomBiasT = 1;
    }
    zoomBias += (zoomBiasT - zoomBias) * chase;
    if (Math.abs(zoomBias - 1) < 0.0015 && zoomBiasT === 1) zoomBias = 1;
    effZoom = Math.max(0.45, Math.min(4, zoomBias));

    /*
     * 手持晃动（放在投影比例算好之后）：幅度按**屏幕像素**给，再换算回世界单位。
     * 以前固定 30 世界单位，镜头拉远时投影只有 0.4–0.6 倍，落到屏上只剩几像素，
     * 看起来就是「晃动没了」。现在无论镜头远近，屏上都是同一档轻微的呼吸。
     */
    if (settings.camSway > 0.001 && !reduced) {
      const swayScale = Math.max(0.12, effZoom * (FOCAL / Math.max(180, FOCAL + camZ)));
      // 26px 在 1600 宽的画面里只有 0.4%，和换句位移一比就看不出来了；给到 64px 才是「手持」。
      const ampPx = settings.camSway * 64;
      const pace = 0.18 + settings.camSwaySpeed * 1.4;
      const st = (lyricMs / 1000) * pace;
      viewX += ((Math.sin(st * 0.61 + 1.7) * 0.4 + Math.sin(st * 1.13 + 0.9) * 0.34 + Math.sin(st * 2.31 + 4.1) * 0.18 + Math.sin(st * 3.77 + 0.6) * 0.08) * ampPx) / swayScale;
      viewY += ((Math.sin(st * 0.53 + 3.3) * 0.38 + Math.sin(st * 0.97 + 2.1) * 0.34 + Math.sin(st * 2.07 + 1.2) * 0.2 + Math.sin(st * 3.31 + 5.4) * 0.08) * ampPx * 0.72) / swayScale;
      // 滚转同步放大：绕视线轻歪是「手持」最容易被眼睛认出的一项。
      camRoll += (Math.sin(st * 0.47 + 2.2) * 0.6 + Math.sin(st * 0.83 + 1.1) * 0.4) * 0.012 * settings.camSway;
    }

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    // 只清不填：纸色与四角压暗交给 canvas 的 CSS 背景，省掉两次满屏绘制。
    ctx.clearRect(0, 0, width, height);
    if (!transparent) {
      // 透明背景：跳过整张「纸」——封面底、云层、纸纹与全屏翻页光带；只保留透明画布上的散字歌词。
      if (settings.bgMode === 'cover' && coverReady && coverLayer) {
        // 封面底不参与镜头：它跟云层一样是「纸」，镜头在纸上走。
        ctx.imageSmoothingEnabled = true;
        ctx.drawImage(coverLayer, 0, 0, width, height);
      }
      if (clouds.length > 0 && cloudBuf) {
        // 云层不参与镜头旋转：它是「纸」本身，镜头在纸上走。
        // 云层最贵（每帧重画 4–6 团径向渐变）：降档后隔帧、再隔 4 帧更新。
        const cloudEvery = quality >= 2 ? 4 : quality === 1 ? 2 : 1;
        if (cloudEvery === 1 || frameSeq % cloudEvery === 0) drawClouds(now);
        ctx.globalAlpha = 1;
        ctx.imageSmoothingEnabled = true;
        ctx.drawImage(cloudBuf, 0, 0, width, height);
      }
      // 纸纹是「纸」本身：不跟镜头转、不跟字动，永远铺满整块舞台。
      if (paperLayer) ctx.drawImage(paperLayer, 0, 0, width, height);

      // 翻页阴影：换句的那段镜头运动里，一道极淡的光带从左扫到右。
      // 只在 camW 途中出现（两头都是 0），力度按 sin 起落，永远不会「啪」地亮起。
      if (camW > 0.002 && camW < 0.998 && quality < 2) {
        const band = width * 0.42;
        const bx = -band * 0.6 + (width + band * 1.2) * camW;
        const a = 0.05 * Math.sin(Math.PI * camW) * (0.4 + 0.6 * paperMix());
        const g = ctx.createLinearGradient(bx - band * 0.5, 0, bx + band * 0.5, 0);
        g.addColorStop(0, 'rgba(255,255,255,0)');
        g.addColorStop(0.5, `rgba(255,252,244,${a.toFixed(3)})`);
        g.addColorStop(1, 'rgba(255,255,255,0)');
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, width, height);
      }
    }

    // 分段横线：两句之间如果歇了 6 秒以上，就在上一段的座位下方压一道极淡的横线，
    // 两端收墨。长歌因此被断成读得动的几段，而不是一整片墨。
    if (settings.pageNumber) {
      const seq = song?.lines ?? [];
      for (let i = 1; i < seq.length; i += 1) {
        const prev = lineEntries[i - 1];
        if (!prev || prev.length === 0 || !seatedLines.has(i - 1)) continue;
        let endAt = 0;
        for (let k = 0; k < prev.length; k += 1) if (prev[k].releaseAt > endAt) endAt = prev[k].releaseAt;
        const gapMs = seq[i].timeMs - endAt;
        if (gapMs < 6000) continue;
        const fade = Math.min(1, Math.max(0, (lyricMs - endAt - 500) / 700));
        if (fade <= 0.01) continue;
        const a0 = anchors[i - 1];
        if (!a0) continue;
        const half = Math.max(40, (lineWidths[i - 1] ?? 240) * 0.52);
        const wx = a0.x;
        const wy = a0.y + (prev[0].sSize || 40) * 0.95;
        const dx = wx - viewX;
        const dy = wy - viewY;
        const dz = a0.z - camZ;
        const cxw = dx * cosYaw - dz * sinYaw;
        const czw = dx * sinYaw + dz * cosYaw;
        const denom = FOCAL + czw;
        if (denom < 220) continue;
        const sc = zoom * effZoom * (FOCAL / denom);
        const sx = width / 2 + cxw * sc;
        const sy = height / 2 + dy * sc;
        if (sx < -width * 0.4 || sx > width * 1.4 || sy < -height * 0.4 || sy > height * 1.4) continue;
        const hw = half * sc;
        if (hw < 6) continue;
        const a1 = 0.16 * paperMix() * fade * Math.min(1, hw / 90);
        const grad = ctx.createLinearGradient(sx - hw, sy, sx + hw, sy);
        grad.addColorStop(0, `rgba(${inkNow},0)`);
        grad.addColorStop(0.14, `rgba(${inkNow},${(a1 * 0.7).toFixed(3)})`);
        grad.addColorStop(0.5, `rgba(${inkNow},${a1.toFixed(3)})`);
        grad.addColorStop(0.86, `rgba(${inkNow},${(a1 * 0.7).toFixed(3)})`);
        grad.addColorStop(1, `rgba(${inkNow},0)`);
        ctx.strokeStyle = grad;
        ctx.lineWidth = Math.max(0.6, Math.min(1.6, 0.9 * sc));
        ctx.beginPath();
        ctx.moveTo(sx - hw, sy);
        ctx.lineTo(sx + hw, sy);
        ctx.stroke();
      }
    }
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    // 转头用真 sin/cos：1024 档查表在慢速时会「几帧不动、然后跳一格」。
    cosYaw = Math.cos(camYaw + dragYaw);
    sinYaw = Math.sin(camYaw + dragYaw);
    lastFont = '';
    // 滚转是镜头绕视线转，世界反着转：整层画布转 -camRoll，句子自己带着 +roll，
    // 所以镜头跟满时字读起来仍是水平的，只有四周的字跟着歪。
    if (Math.abs(camRoll) > 0.0005) {
      ctx.translate(width / 2, height / 2);
      ctx.rotate(-camRoll);
      ctx.translate(-width / 2, -height / 2);
    }

    // 纸上的旧墨先铺：叠印在下、牵丝在上，都在字之下。
    if (settings.overprint) drawOverprint(lyricMs, zoom, index);
    if (settings.thread) drawThread(lyricMs, zoom, index);
    if (settings.inkBloom) drawInkBloom(lyricMs, zoom, index);
    if (settings.trail && quality < 2) drawTails(lyricMs, zoom, index);

    // 远处的句子：整句按离镜头的半径粗剔（转头会把斜后方的句子甩进画面）。
    const margin = Math.max(width, height) * 1.25;
    for (let line = 0; line < lineEntries.length; line += 1) {
      if (line >= index - 1 && line <= index + 1) continue;
      const entries = lineEntries[line];
      if (!entries || entries.length === 0) continue;
      const anchor = anchors[line];
      const ddx = anchor.x - viewX;
      const ddz = anchor.z - camZ;
      if (ddx * ddx + ddz * ddz > margin * margin) continue;
      if (Math.abs(anchor.y - camY) > margin) continue;
      for (let i = 0; i < entries.length; i += 1) {
        drawEntry(entries[i], staticPose(entries[i], now, poseB), zoom);
      }
    }

    /*
     * 散字和正在唱的三句进同一张深度表。
     * 以前按「句子落点深度 >= 0」把整句塞进散字前面或后面两拨：
     * 换句时镜头一动、深度跨过 0，整句会突然翻到散字另一侧，就是「抽一下」。
     * 现在按每颗字当前的位置统一排序，前后关系连续变化，没有整句翻层。
     */
    drawEntries.length = 0;
    drawDepths.length = 0;
    let poseSlot = 0;
    const queueEntry = (entry: Entry): void => {
      let pose = drawPoses[poseSlot];
      if (!pose) {
        pose = { x: 0, y: 0, size: 0, rot: 0, rotX: 0, rotY: 0, alpha: 0, seated: 0, active: false };
        drawPoses[poseSlot] = pose;
      }
      poseOf(entry, lyricMs, now, pose);
      drawEntries.push(entry);
      drawDepths.push((pose.x - camX) * sinYaw + (entry.z - camZ) * cosYaw);
      poseSlot += 1;
    };
    for (let i = 0; i < fillers.length; i += 1) queueEntry(fillers[i]);
    for (let line = index - 1; line <= index + 1; line += 1) {
      if (line < 0 || line >= lineEntries.length) continue;
      const entries = lineEntries[line];
      if (!entries) continue;
      for (let i = 0; i < entries.length; i += 1) {
        if (entries[i].ch) queueEntry(entries[i]);
      }
    }
    // 近有序数据：插入排序 O(n)，三张表一起换位，位姿不用重算。
    for (let i = 1; i < drawEntries.length; i += 1) {
      const depth = drawDepths[i];
      const entry = drawEntries[i];
      const pose = drawPoses[i];
      let j = i - 1;
      while (j >= 0 && drawDepths[j] < depth) {
        drawDepths[j + 1] = drawDepths[j];
        drawEntries[j + 1] = drawEntries[j];
        drawPoses[j + 1] = drawPoses[j];
        j -= 1;
      }
      drawDepths[j + 1] = depth;
      drawEntries[j + 1] = entry;
      drawPoses[j + 1] = pose;
    }
    for (let i = 0; i < drawEntries.length; i += 1) {
      drawEntry(drawEntries[i], drawPoses[i], zoom);
    }

    if (Math.abs(camRoll) > 0.0005) {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }

    // 收束：最后一句唱完两秒半之后，纸面慢慢暗下去一层，
    // 像写完最后一个字把灯调暗 —— 而不是画面突然停在那里。
    const seqAll = song?.lines ?? [];
    if (seqAll.length > 0 && index >= seqAll.length - 1) {
      const lastEntries = lineEntries[seqAll.length - 1];
      if (lastEntries && lastEntries.length > 0) {
        let tail = 0;
        for (let i = 0; i < lastEntries.length; i += 1) {
          const e = lastEntries[i];
          const end = e.releaseAt + e.releaseDelay + RELEASE_DUR;
          if (end > tail) tail = end;
        }
        const coda = Math.max(0, Math.min(1, (lyricMs - tail - 2500) / 4200));
        if (!transparent && coda > 0.01) {
          const a = coda * 0.12 * (0.4 + 0.6 * paperMix());
          ctx.fillStyle = `rgba(24,19,14,${a.toFixed(3)})`;
          ctx.fillRect(0, 0, width, height);
        }
      }
    }

    // 页码永远水平、永远贴右下角：它是这页纸的一部分，不跟镜头转。
    drawPageNumber(lyricMs, index);

    // 页眉：曲名与歌手压在左上角，像书的页眉。开唱 3 秒后淡入，之后一直很淡地待着。
    {
      const title = (song?.title ?? '').trim();
      const artist = (song?.artist ?? '').trim();
      const first = song?.lines?.[0]?.timeMs ?? 0;
      const headFade = Math.min(1, Math.max(0, (lyricMs - first - 3000) / 1200));
      if (title && !lines[index]?.songCard && headFade > 0.01) {
        const hs = Math.max(10, Math.min(14, width * 0.0095));
        const a2 = 0.18 * headFade * (0.5 + 0.5 * paperMix());
        ctx.save();
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.textAlign = 'left';
        ctx.textBaseline = 'alphabetic';
        const spaced = ctx as unknown as { letterSpacing?: string };
        const prevSpacing = spaced.letterSpacing;
        spaced.letterSpacing = `${(hs * 0.22).toFixed(2)}px`;
        ctx.fillStyle = `rgba(${inkNow},${a2.toFixed(3)})`;
        ctx.font = `500 ${hs}px ${lyricFontStack(LYRIC_FALLBACK, title, 'zhiye')}`;
        ctx.fillText(title, 26, 30);
        if (artist) {
          ctx.fillStyle = `rgba(${inkNow},${(a2 * 0.72).toFixed(3)})`;
          ctx.font = `400 ${(hs * 0.86).toFixed(1)}px ${lyricFontStack(LYRIC_FALLBACK, artist, 'zhiye')}`;
          ctx.fillText(artist, 26, 30 + hs * 1.5);
        }
        if (prevSpacing !== undefined) spaced.letterSpacing = prevSpacing;
        ctx.restore();
      }
    }

    if (!painted) {
      painted = true;
      root.classList.add('is-ready', 'is-painted', 'is-content');
    }
  };

  /**
   * 还要不要下一帧。
   * 暂停、且拖动/滚轮都已经回位、也没人刚碰过画面 —— 就返回 false，循环自己停下。
   * 恢复靠 resume()：播放器状态一变、指针/滚轮一动、设置或尺寸变更都会叫它。
   */
  const animating = (now: number): boolean => {
    if (!frozenRealtime) return true;
    if (dragging) return true;
    if (now - lastInteractAt < 700) return true;
    // 两级阻尼还没回位：让它们走完，否则停在一半的转角上会硌住。
    if (Math.abs(zoomBiasT - zoomBias) > 0.002) return true;
    if (Math.abs(dragYawT - dragYaw) > 0.001 || Math.abs(dragPitchT - dragPitch) > 0.5) return true;
    return false;
  };

  /**
   * 叫醒循环。写成函数声明是为了提升：`onPlayer` / `onLyricFont` 注册时会**立刻回调一次**，
   * 那一刻后面的 `const` 还在 TDZ 里（与话语面板踩过的坑同源），必须能在构造期安全调用。
   * `stageReady` 之前什么也不做 —— 构造期间还没有合法的 loop 可排。
   */
  function resume(): void {
    lastInteractAt = performance.now();
    if (!stageReady || disposed || !active || raf) return;
    raf = window.requestAnimationFrame(loop);
  }

  const loop = (): void => {
    if (disposed || !active) return;
    raf = 0;
    const now = performance.now();
    draw(now);
    if (!animating(now)) return;
    raf = window.requestAnimationFrame(loop);
  };

  const start = (): void => {
    if (raf) return;
    clockNow = 0;
    lastAdvanceAt = 0;
    lastLineIndex = -2;
    lastInteractAt = performance.now();
    resize();
    raf = window.requestAnimationFrame(loop);
  };

  const stop = (): void => {
    if (raf) {
      window.cancelAnimationFrame(raf);
      raf = 0;
    }
  };

  const teardown = (): void => {
    teardownTimer = 0;
    if (active) return;
    painted = false;
    root.classList.remove('is-ready', 'is-painted', 'is-content');
    if (ctx) {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
    }
  };

  /*
   * 拖拽改的是「镜头朝哪看」：
   * 横向改 yaw、纵向改视点高度（等价于抬头低头），都只加在渲染用的投影上，
   * 动画时间轴、座位、跟随全都不受影响 —— 松手就回正。
   * 指针事件只挂在 canvas 上，歌词文字与底部控件在它上层，按钮点击不会被吃掉。
   */
  /*
   * 监听挂在「歌词页容器」上，不是 canvas 上：
   * canvas 的父层 .lyrics-stage 是 pointer-events:none，而歌词正文 .lyrics-body 是
   * 盖在上面的整块 z-index:2 容器 —— 只绑 canvas 的话，指针永远落不到画布上，
   * 用户看到的就是「拖了没反应」。挂容器上再 pointer capture，拖出歌词区也不断。
   */
  let dragHost: HTMLElement | null = null;

  const onPointerDown = (event: PointerEvent): void => {
    if (!active) return;
    resume();
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    const target = event.target as Element | null;
    // 按钮、滑杆、播放条、关闭键这些是来点东西的，不是来转镜头的。
    if (target?.closest('button, a, input, select, textarea, [role="button"], .lyrics-head, .lyrics-close, .playerbar, .ts-sheet, .lyrics-sub')) return;
    dragging = true;
    dragPointer = event.pointerId;
    dragLastX = event.clientX;
    dragLastY = event.clientY;
    root.classList.add('is-dragging');
    if (dragHost) {
      dragHost.style.cursor = 'grabbing';
      try {
        dragHost.setPointerCapture(event.pointerId);
      } catch {
        /* 某些嵌入环境不支持捕获，拖出容器就结束，不影响主流程 */
      }
    }
  };

  const onPointerMove = (event: PointerEvent): void => {
    if (!dragging || event.pointerId !== dragPointer) return;
    resume();
    const dx = event.clientX - dragLastX;
    const dy = event.clientY - dragLastY;
    dragLastX = event.clientX;
    dragLastY = event.clientY;
    // 「抓住纸」的手感：往右拖，纸往右走。0.0032 rad/px ≈ 拖满 500px 转 90°。
    dragYawT = Math.max(-0.95, Math.min(0.95, dragYawT - dx * 0.0032));
    dragPitchT = Math.max(-520, Math.min(520, dragPitchT - dy * 1.9));
  };

  /*
   * 滚轮推拉：真指数换算（deltaY 按行/页模式折算），往上滚靠近、往下滚后退。
   * 它只改 zoomBias，不写回设置 —— 松手后自己缓回设置值，滑杆仍然是唯一的事实来源。
   */
  const onWheel = (event: WheelEvent): void => {
    if (!active) return;
    resume();
    const target = event.target as Element | null;
    if (target?.closest('.ts-sheet, .playerbar, input, select, textarea')) return;
    event.preventDefault();
    const delta = event.deltaMode === 1 ? event.deltaY * 16 : event.deltaMode === 2 ? event.deltaY * 400 : event.deltaY;
    zoomBiasT = Math.max(0.5, Math.min(2.4, zoomBiasT * Math.exp(-delta * 0.0015)));
    zoomTouchedAt = performance.now();
  };

  const endDrag = (event: PointerEvent): void => {
    if (event.pointerId !== dragPointer) return;
    dragging = false;
    dragPointer = -1;
    resume();
    root.classList.remove('is-dragging');
    if (dragHost) {
      dragHost.style.cursor = 'grab';
      try {
        dragHost.releasePointerCapture(event.pointerId);
      } catch {
        /* 已经释放 */
      }
    }
  };

  const bindDrag = (): void => {
    const host = root.parentElement;
    if (!host || host === dragHost) return;
    dragHost = host;
    host.addEventListener('pointerdown', onPointerDown);
    host.addEventListener('wheel', onWheel, { passive: false });
    host.addEventListener('pointermove', onPointerMove);
    host.addEventListener('pointerup', endDrag);
    host.addEventListener('pointercancel', endDrag);
    host.addEventListener('lostpointercapture', endDrag);
    host.style.cursor = 'grab';
    // 手机上拖动不能顺手把歌词页滚走。
    host.style.touchAction = 'none';
  };

  const unbindDrag = (): void => {
    if (!dragHost) return;
    dragHost.removeEventListener('pointerdown', onPointerDown);
    dragHost.removeEventListener('wheel', onWheel);
    dragHost.removeEventListener('pointermove', onPointerMove);
    dragHost.removeEventListener('pointerup', endDrag);
    dragHost.removeEventListener('pointercancel', endDrag);
    dragHost.removeEventListener('lostpointercapture', endDrag);
    dragHost.style.cursor = '';
    dragHost.style.touchAction = '';
    dragHost = null;
    dragging = false;
    dragPointer = -1;
    root.classList.remove('is-dragging');
  };

  const sizeObserver = new ResizeObserver(() => {
    resize();
    if (active) draw(performance.now());
    resume();
  });
  sizeObserver.observe(root);
  resize();
  // 字体晚到的话，之前烘好的字形要重烘一次。
  void document.fonts?.ready?.then(() => {
    if (!disposed) invalidateSprites();
  });

  stageReady = true;

  return {
    root,
    setMode() {},
    setSong(next: LumiereSongInput | null) {
      song = next;
      loadCover(next?.coverUrl ?? '');
      buildWorld(next);
      lastLineIndex = -2;
      if (active) draw(performance.now());
    },
    activate() {
      if (disposed) return;
      active = true;
      root.classList.add('is-on');
      syncTransparency();
      bindDrag();
      if (teardownTimer) {
        window.clearTimeout(teardownTimer);
        teardownTimer = 0;
      }
      start();
    },
    deactivate() {
      active = false;
      stop();
      // 离开这个效果时把镜头角度归零，下次进来是干净的自动机位。
      dragYaw = 0;
      dragPitch = 0;
      dragYawT = 0;
      dragPitchT = 0;
      zoomBias = 1;
      zoomBiasT = 1;
      unbindDrag();
      root.classList.remove('is-on');
      releasePageTransparency();
      if (!teardownTimer) teardownTimer = window.setTimeout(teardown, TEARDOWN_MS);
    },
    pulse() {},
    applyTextSettings() {if(options?.preview)onSettings()},
    setTheme(_theme: unknown, palette?: string[] | null) {
      /*
       * 零散不像别的效果那样换整张皮肤：纸还是纸。
       * 但封面的两块主色会被调成很淡的水色铺在纸上，
       * 再挑一块饱和度最高的当重点词的墨色 —— 换歌时整页的气就跟着封面走。
       */
      paletteNow = (palette ?? []).filter((item): item is string => typeof item === 'string');
      if (_theme && typeof _theme === 'object') {
        const theme = _theme as { accentColor?: string; primaryColor?: string; secondaryColor?: string };
        themeAccent = theme.accentColor ?? themeAccent;
        themePrimary = theme.primaryColor ?? themePrimary;
        themeSecondary = theme.secondaryColor ?? themeSecondary;
      }
      lookKey = '';
      applyLook();
      refreshKeywords();
    },
    dispose() {
      window.removeEventListener(ZHIYE_SETTINGS_EVENT,onSettings);
      ro?.disconnect();
      disposed = true;
      active = false;
      stop();
      if (teardownTimer) window.clearTimeout(teardownTimer);
      teardownTimer = 0;
      offFont();
      offPlayer();
      offTransparency();
      unbindDrag();
      sizeObserver.disconnect();
      const host = root.closest<HTMLElement>('.ts-preview-stage');
      root.classList.remove('is-on', 'is-lyric-transparent');
      releasePageTransparency();
      if (host) host.classList.remove('is-lyric-transparent');
      root.remove();
    },
  };
}
