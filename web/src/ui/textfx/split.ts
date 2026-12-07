/*
 * 拆句：把一行长歌词拆成几段，每段在歌词引擎里就是「一句」，
 * 于是时间轴上自然多出几个图层，各自有自己的出入场时间。
 *
 * 为什么做成「预先把歌拆好」而不是改引擎：引擎的行状态机（入场层/退场层/
 * 跳播判定）本身就按「句」工作，把长句切成短句之后，逐句的出入口、时间轴、
 * 关键帧全都不用改一行——拆出来的段就是句。
 *
 * 断点规则（先保证像歌词，再保证长度）：
 *   1. 标点（，。、；：！？…）与空格后面一定是候选断点；
 *   2. 从行首往后攒，攒到超过 maxChars 就在最近的候选断点断开；
 *      maxChars 窗口里没有标点，就硬切在 maxChars；
 *   3. 尾巴短于 minChars 时并回上一段，不留一个孤零零的字。
 */
import type { LumiereSongInput } from '../lumiere';

export interface SplitOptions {
  enabled: boolean;
  /** 每段最多几个字。 */
  maxChars: number;
  /** 每段至少几个字（尾巴比这个短就并回上一段）。 */
  minChars: number;
  /** 手动断点：键是原句 timeMs，值是从句首算起的字符下标（Alt + 点时间轴加的）。 */
  cuts?: Record<string, number[]>;
}

export const SPLIT_DEFAULT: SplitOptions = { enabled: false, maxChars: 9, minChars: 2 };

const BREAK_AFTER = /[，,。.、；;：:！!？?…·）)」』】》\s]/;

/** 每个字的起止时刻：有逐字时间轴就用它，没有就按整句均分。 */
function charClock(line: LumiereSongInput['lines'][number], count: number): Array<{ start: number; end: number }> {
  const out: Array<{ start: number; end: number }> = [];
  const cues = line.words.filter((cue) => cue.text.length > 0);
  if (cues.length === 0) {
    const span = Math.max(1, line.durationMs) / Math.max(1, count);
    for (let index = 0; index < count; index += 1) {
      const start = line.timeMs + span * index;
      out.push({ start, end: start + span });
    }
    return out;
  }
  let cursor = 0;
  for (const cue of cues) {
    const length = Array.from(cue.text).length;
    const span = Math.max(1, cue.endMs - cue.startMs) / Math.max(1, length);
    for (let step = 0; step < length; step += 1) {
      if (cursor >= count) break;
      const start = cue.startMs + span * step;
      out.push({ start, end: start + span });
      cursor += 1;
    }
  }
  const tailEnd = line.timeMs + Math.max(1, line.durationMs);
  while (out.length < count) {
    const previous = out[out.length - 1];
    const start = previous ? Math.max(previous.end, previous.start + 1) : line.timeMs;
    out.push({ start, end: Math.min(tailEnd, start + 1) });
  }
  return out;
}

/** 把一行切成若干段；返回的 from/to 是字符下标，供调用方切片。 */
function breakPoints(text: string, options: SplitOptions, count: number): Array<{ from: number; to: number }> {
  const max = Math.max(2, Math.round(options.maxChars));
  const min = Math.max(1, Math.min(Math.round(options.minChars), max));
  const chars = Array.from(text);
  const pieces: Array<{ from: number; to: number }> = [];
  let from = 0;
  let visible = 0;
  let lastBreak = -1;
  for (let index = 0; index < chars.length; index += 1) {
    if (/\s/.test(chars[index])) {
      // 空格不占字数，但它是天然断点。
      lastBreak = index + 1;
      continue;
    }
    visible += 1;
    if (BREAK_AFTER.test(chars[index])) lastBreak = index + 1;
    const rest = chars.length - index - 1;
    if (visible >= max && rest > 0) {
      const cut = lastBreak > from + min ? lastBreak : index + 1;
      pieces.push({ from, to: cut });
      from = cut;
      visible = 0;
      lastBreak = -1;
    }
  }
  if (from < chars.length) pieces.push({ from, to: chars.length });
  // 尾巴太短：并回上一段，别留一个字单独成层。
  if (pieces.length > 1) {
    const last = pieces[pieces.length - 1];
    const length = last.to - last.from;
    if (length < min) {
      pieces.pop();
      pieces[pieces.length - 1].to = chars.length;
    }
  }
  // 段数不能超过字数本身（防御奇怪的输入）。
  return pieces.slice(0, Math.max(1, count));
}

/**
 * 拆一整首歌。没开拆句、或者这一行本来就够短，原样返回同一个对象，
 * 免得每次进设置都造一份新数组（歌词引擎按 lines 变化判定要不要重排）。
 */
/** 手动断点：去重、排序、只留合法下标（0 和句尾不算断点）。 */
function cutList(options: SplitOptions, line: LumiereSongInput['lines'][number]): number[] {
  const raw = options.cuts?.[String(line.timeMs)];
  if (!raw || raw.length === 0) return [];
  const length = Array.from(line.text).length;
  return Array.from(new Set(raw.filter((value) => Number.isInteger(value) && value > 0 && value < length)))
    .sort((a, b) => a - b);
}

/** 在 [from, to) 里按标点/长度自动切，返回绝对下标。 */
function autoRanges(
  text: string,
  from: number,
  to: number,
  options: SplitOptions,
): Array<{ from: number; to: number }> {
  const slice = Array.from(text).slice(from, to).join('');
  return breakPoints(slice, options, to - from).map((piece) => ({ from: from + piece.from, to: from + piece.to }));
}

/**
 * 拆一整首歌。没开拆句、或者这一行本来就够短，原样返回同一个对象，
 * 免得每次进设置都造一份新数组（歌词引擎按 lines 变化判定要不要重排）。
 */
let memoSource: LumiereSongInput | null = null;
let memoKey = '';
let memoOut: LumiereSongInput | null = null;

export function splitSong(song: LumiereSongInput | null, options: SplitOptions): LumiereSongInput | null {
  if (!song || !options.enabled) return song;
  /*
   * 记忆化：引擎、预览、时间轴每帧都会要同一个「拆好的歌」。
   * 结果对象必须保持同一个引用，否则下游（timelineSong !== song）
   * 会以为换了歌，每帧重排一次，卡成幻灯片。
   */
  const max = Math.max(2, Math.round(options.maxChars));
  const key = `${max}|${options.minChars}|${options.cuts ? JSON.stringify(options.cuts) : ''}`;
  if (song === memoSource && key === memoKey) return memoOut;
  let changed = false;
  const lines: Array<LumiereSongInput['lines'][number]> = [];
  for (const line of song.lines) {
    const chars = Array.from(line.text);
    const manual = cutList(options, line);
    // 先按手动断点切，段太长再在段内自动找标点断。
    const bounds = [0, ...manual, chars.length];
    const ranges: Array<{ from: number; to: number }> = [];
    for (let index = 0; index < bounds.length - 1; index += 1) {
      const from = bounds[index];
      const to = bounds[index + 1];
      if (to - from > max) ranges.push(...autoRanges(line.text, from, to, options));
      else ranges.push({ from, to });
    }
    if (ranges.length <= 1) {
      lines.push(line);
      continue;
    }
    changed = true;
    const clock = charClock(line, chars.length);
    ranges.forEach((range, index) => {
      const text = chars.slice(range.from, range.to).join('');
      const start = clock[range.from]?.start ?? line.timeMs;
      const end = clock[range.to - 1]?.end ?? start + 1;
      const words = line.words
        .filter((cue) => text.includes(cue.text))
        .map((cue) => ({ ...cue }));
      const sliced = words.length > 0 ? words : [{ text, startMs: start, endMs: end }];
      lines.push({
        timeMs: Math.round(start),
        durationMs: Math.max(1, Math.round(end - start)),
        text,
        // 译文只挂在最后一段，避免同一句译文重复出现几次。
        translation: index === ranges.length - 1 ? line.translation : '',
        words: sliced,
        // 段的来历：时间轴靠这几个字段分组着色、显示「第几段」、Alt 点着切/合。
        segOriginMs: line.timeMs,
        segFrom: range.from,
        segTo: range.to,
        segIndex: index,
        segTotal: ranges.length,
      });
    });
  }
  const output = changed ? { ...song, lines } : song;
  memoSource = song;
  memoKey = key;
  memoOut = output;
  return output;
}

/** 一条常驻的派生入口：把设置里的开关翻成拆句参数。 */
export function splitOptionsOf(settings: {
  splitEnabled: boolean;
  splitMax: number;
  splitCuts?: Record<string, number[]>;
}): SplitOptions {
  return {
    enabled: settings.splitEnabled,
    maxChars: settings.splitMax,
    minChars: SPLIT_DEFAULT.minChars,
    cuts: settings.splitCuts,
  };
}
