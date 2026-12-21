/**
 * 自定义歌词的纯函数层：时间格式互转、导入（LRC / SRT / 纯文本）与导出 LRC。
 * 支持行内逐词时间轴（增强 LRC `<mm:ss.xx>`）：自动分词、均分时间、规范化与序列化。
 * 不依赖 DOM / localStorage，便于单测；界面在 ui/customLyricEditor.ts，持久化在 ui/lyrics.ts。
 */
import { parseLrc } from './lrc';

export interface CustomLyricWord {
  /** 词文本（单行、非空） */
  text: string;
  /** 词开始时间（毫秒） */
  timeMs: number;
  /** 词前是否有空格（英文单词间距用） */
  spaceBefore?: boolean;
}

export interface CustomLyricLine {
  /** 行开始时间（毫秒） */
  timeMs: number;
  text: string;
  /** 翻译（可选） */
  translation?: string;
  /** 逐词时间轴（可选）；存在时 text 是这些词按 spaceBefore 拼回来的文本 */
  words?: CustomLyricWord[];
}

export interface CustomLyricMeta {
  title?: string;
  artist?: string;
  album?: string;
}

export interface ParseCustomLyricOptions {
  /** 纯文本歌词没有时间戳时，用来把歌词均匀铺到整首歌上 */
  durationMs?: number;
}

/** 把一行歌词文本压成单行（去换行/制表符，保留内部空格）。 */
function singleLine(value: unknown): string {
  return String(value ?? '')
    .replace(/[\r\n\t]+/g, ' ')
    .trim();
}

/**
 * 解析编辑器里输入的时间：
 * - `mm:ss` / `mm:ss.xx` / `mm:ss.xxx` / `mm:ss:xx`（LRC 风格）
 * - 带方括号的 `[mm:ss.xx]`
 * - 纯秒数 `83.45`
 * 返回毫秒（非负整数），非法输入返回 null。
 */
export function parseCustomTime(input: string): number | null {
  let text = String(input ?? '').trim();
  if (!text) return null;
  // 全角冒号/句点兼容中文输入法
  text = text.replace(/：/g, ':').replace(/．/g, '.');
  if (text.startsWith('[') && text.endsWith(']')) text = text.slice(1, -1).trim();
  if (/^\d+(?:\.\d+)?$/.test(text)) {
    const seconds = Number(text);
    return Number.isFinite(seconds) && seconds >= 0 ? Math.round(seconds * 1000) : null;
  }
  const match = /^(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?$/.exec(text);
  if (!match) return null;
  const minutes = Number(match[1]);
  const seconds = Number(match[2]);
  if (seconds >= 60) return null;
  const frac = match[3] ?? '';
  let ms = 0;
  if (frac) {
    const padded = frac.length === 1 ? `${frac}00` : frac.length === 2 ? `${frac}0` : frac.slice(0, 3);
    ms = Number(padded);
  }
  return minutes * 60_000 + seconds * 1000 + ms;
}

/** 毫秒 → `mm:ss.xx`（编辑器时间输入框）。 */
export function formatCustomTime(ms: number): string {
  const safe = Number.isFinite(ms) ? Math.max(0, Math.round(ms)) : 0;
  const cs = Math.round(safe / 10);
  const cc = cs % 100;
  const totalSec = Math.floor(cs / 100);
  const ss = totalSec % 60;
  const mm = Math.floor(totalSec / 60);
  return `${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}.${String(cc).padStart(2, '0')}`;
}

/** 毫秒 → `[mm:ss.xx]`（标准 LRC 时间标签）。 */
export function formatLrcTime(ms: number): string {
  return `[${formatCustomTime(ms)}]`;
}

/** 毫秒 → `m:ss`（时间轴刻度）。 */
export function formatRulerTime(ms: number): string {
  const total = Math.max(0, Math.floor((Number.isFinite(ms) ? ms : 0) / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

/** 把逐词列表拼回整行文本（按 spaceBefore 还原英文单词之间的空格）。 */
export function joinCustomWords(words: readonly CustomLyricWord[]): string {
  let out = '';
  for (const word of words) {
    const text = singleLine(word?.text);
    if (!text) continue;
    out += `${out && word?.spaceBefore ? ' ' : ''}${text}`;
  }
  return out;
}

export interface CustomWordToken {
  text: string;
  spaceBefore: boolean;
}

/**
 * 把一句歌词拆成「词」：
 * - 浏览器 / Node 带 Intl.Segmenter 时按词典分词（中文成词、英文整词、数字整体）
 * - 标点附着到前一个词（行首标点附着到后一个词），英文空格记到后一个词的 spaceBefore
 * - 没有 Intl.Segmenter 时回退：英文/数字按连续串，CJK 按单字，标点同样附着
 */
export function tokenizeCustomText(text: string): CustomWordToken[] {
  const value = singleLine(text);
  if (!value) return [];
  const tokens: CustomWordToken[] = [];
  let pendingPrefix = '';
  const SegmenterCtor = (
    Intl as unknown as {
      Segmenter?: new (
        locales?: string | string[],
        options?: { granularity: string },
      ) => { segment(input: string): Iterable<{ segment: string; isWordLike?: boolean }> };
    }
  ).Segmenter;
  if (typeof SegmenterCtor === 'function') {
    try {
      const segmenter = new SegmenterCtor('zh-Hans', { granularity: 'word' });
      let pendingSpace = false;
      for (const part of segmenter.segment(value)) {
        const chunk = String(part.segment ?? '');
        if (!chunk) continue;
        if (part.isWordLike) {
          let wordText = chunk;
          if (pendingPrefix) {
            wordText = `${pendingPrefix}${wordText}`;
            pendingPrefix = '';
          }
          tokens.push({ text: wordText, spaceBefore: tokens.length > 0 && pendingSpace });
          pendingSpace = false;
        } else {
          const hasSpace = /\s/.test(chunk);
          const punct = chunk.replace(/\s+/g, '');
          if (punct) {
            const last = tokens[tokens.length - 1];
            if (last) last.text += punct;
            else pendingPrefix += punct;
          }
          if (hasSpace) pendingSpace = true;
        }
      }
      if (pendingPrefix) {
        const last = tokens[tokens.length - 1];
        if (last) last.text += pendingPrefix;
      }
    } catch {
      tokens.length = 0;
      pendingPrefix = '';
    }
  }
  if (tokens.length === 0) {
    // 回退：拉丁/数字按连续串，CJK 单字成词，其余标点附着到前一个词
    const re = /[A-Za-z0-9\u00C0-\u024F'’_-]+|[\u3400-\u9fff\u3040-\u30ff\uac00-\ud7af\uf900-\ufaff]|[^\s]/g;
    let match: RegExpExecArray | null;
    let prevEnd = -1;
    while ((match = re.exec(value)) !== null) {
      const chunk = match[0];
      const gap = prevEnd >= 0 ? value.slice(prevEnd, match.index) : '';
      const isWord = /^[A-Za-z0-9\u00C0-\u024F'’_-]/.test(chunk) || /^[\u3400-\u9fff\u3040-\u30ff\uac00-\ud7af\uf900-\ufaff]$/.test(chunk);
      if (isWord) {
        tokens.push({ text: chunk, spaceBefore: tokens.length > 0 && gap.length > 0 });
      } else if (pendingPrefix) {
        pendingPrefix += chunk;
      } else {
        const last = tokens[tokens.length - 1];
        if (last) last.text += chunk;
        else pendingPrefix += chunk;
      }
      prevEnd = match.index + chunk.length;
    }
    if (pendingPrefix) {
      const last = tokens[tokens.length - 1];
      if (last) last.text += pendingPrefix;
    }
  }
  return tokens;
}

/**
 * 把已有的词（保留文本与空格信息）在 `[startMs, endMs)` 区间内重新均分开始时间。
 * 第一个词从 startMs 开始，最后一个词早于 endMs；结果按 10ms 对齐且单调不减。
 */
export function spreadCustomWords(
  words: readonly CustomLyricWord[],
  startMs: number,
  endMs: number,
): CustomLyricWord[] {
  const cleaned: Array<{ text: string; spaceBefore: boolean }> = [];
  for (const word of words) {
    const text = singleLine(word?.text);
    if (!text) continue;
    cleaned.push({ text, spaceBefore: word?.spaceBefore === true });
  }
  if (cleaned.length === 0) return [];
  const rawStart = Number(startMs);
  const start = Math.max(0, Math.round((Number.isFinite(rawStart) ? rawStart : 0) / 10) * 10);
  const rawEnd = Number(endMs);
  const span = Number.isFinite(rawEnd) ? Math.max(0, rawEnd - start) : 4200;
  const count = cleaned.length;
  const out: CustomLyricWord[] = [];
  for (let i = 0; i < count; i += 1) {
    const item = cleaned[i]!;
    const word: CustomLyricWord = {
      text: item.text,
      timeMs: start + Math.round((span * i) / count / 10) * 10,
    };
    if (i > 0 && item.spaceBefore) word.spaceBefore = true;
    out.push(word);
  }
  return out;
}

/** 把一句歌词自动分词，并在 `[startMs, endMs)` 区间内均匀铺开每个词的时间。 */
export function splitCustomWords(text: string, startMs: number, endMs: number): CustomLyricWord[] {
  const tokens = tokenizeCustomText(text);
  if (tokens.length === 0) return [];
  return spreadCustomWords(
    tokens.map((token) => ({ text: token.text, timeMs: 0, spaceBefore: token.spaceBefore })),
    startMs,
    endMs,
  );
}

function normalizeWords(
  rawWords: unknown,
  rawText: string,
): { text: string; words: CustomLyricWord[] } {
  if (!Array.isArray(rawWords) || rawWords.length === 0) return { text: rawText, words: [] };
  const candidate: CustomLyricWord[] = [];
  for (const item of rawWords) {
    if (!item || typeof item !== 'object') continue;
    const source = item as { text?: unknown; timeMs?: unknown; spaceBefore?: unknown };
    const text = singleLine(source.text);
    if (!text) continue;
    const rawTime = Number(source.timeMs);
    const timeMs = Math.max(0, Math.round((Number.isFinite(rawTime) ? rawTime : 0) / 10) * 10);
    const word: CustomLyricWord = { text, timeMs };
    if (candidate.length > 0 && source.spaceBefore === true) word.spaceBefore = true;
    candidate.push(word);
  }
  if (candidate.length === 0) return { text: rawText, words: [] };
  const joined = joinCustomWords(candidate);
  // 词文本必须能拼回整行歌词（忽略空白差异），对不上就丢弃逐词信息，避免高亮与文本错位
  if (!rawText || joined.replace(/\s+/g, '') !== rawText.replace(/\s+/g, '')) {
    return { text: rawText, words: [] };
  }
  return { text: joined, words: candidate };
}

/**
 * 清洗并规范化自定义歌词行：
 * - 去掉空文本行，压成单行文本，时间按 10ms 取整且不小于 0
 * - 稳定按时间升序排序
 * - 主歌词时间严格递增（相邻至少 10ms），避免导出双语 LRC 后主行与译文行混淆
 * - 逐词时间按 10ms 对齐、随排序移动，并夹在本行开始到下一行之前（最后一行夹在 4.2 秒的默认行窗内）
 */
export function normalizeCustomLines(lines: readonly CustomLyricLine[]): CustomLyricLine[] {
  const cleaned: Array<{
    timeMs: number;
    text: string;
    translation: string;
    words: CustomLyricWord[];
    index: number;
  }> = [];
  lines.forEach((line, index) => {
    const rawText = singleLine(line?.text);
    const normalizedWords = normalizeWords(line?.words, rawText);
    const text = normalizedWords.text;
    if (!text) return;
    const translation = singleLine(line?.translation);
    const raw = Number(line?.timeMs);
    const timeMs = Math.max(0, Math.round((Number.isFinite(raw) ? raw : 0) / 10) * 10);
    cleaned.push({ timeMs, text, translation, words: normalizedWords.words, index });
  });
  cleaned.sort((a, b) => a.timeMs - b.timeMs || a.index - b.index);
  for (let i = 1; i < cleaned.length; i += 1) {
    const prev = cleaned[i - 1];
    const current = cleaned[i];
    if (prev && current && current.timeMs <= prev.timeMs) current.timeMs = prev.timeMs + 10;
  }
  for (let i = 0; i < cleaned.length; i += 1) {
    const current = cleaned[i];
    if (!current || current.words.length === 0) continue;
    const next = cleaned[i + 1];
    const upper = next ? Math.max(current.timeMs, next.timeMs - 10) : current.timeMs + 4190;
    let previous = current.timeMs;
    for (const word of current.words) {
      let time = Math.round(word.timeMs / 10) * 10;
      if (time < previous) time = previous;
      if (time > upper) time = upper;
      word.timeMs = time;
      previous = time;
    }
  }
  return cleaned.map(({ timeMs, text, translation, words }) => {
    const out: CustomLyricLine = { timeMs, text };
    if (translation) out.translation = translation;
    if (words.length > 0) out.words = words;
    return out;
  });
}

function srtTimeMs(hours: string, minutes: string, seconds: string, fraction: string): number {
  const frac = fraction.length === 1 ? `${fraction}00` : fraction.length === 2 ? `${fraction}0` : fraction.slice(0, 3);
  return Number(hours) * 3_600_000 + Number(minutes) * 60_000 + Number(seconds) * 1000 + Number(frac);
}

/** 解析 SRT 字幕：取每段开始时间；多行文本第一行作歌词、其余行合并作翻译。 */
function parseSrt(text: string): CustomLyricLine[] {
  const out: CustomLyricLine[] = [];
  for (const block of text.split(/\n{2,}/)) {
    const rows = block.split('\n').map((row) => row.trim());
    const timeIndex = rows.findIndex((row) => row.includes('-->'));
    if (timeIndex < 0) continue;
    const timing = /(\d{1,3}):(\d{1,2}):(\d{1,2})[.,](\d{1,3})\s*-->/.exec(rows[timeIndex] ?? '');
    if (!timing) continue;
    const content = rows
      .slice(timeIndex + 1)
      .map((row) => row.replace(/<[^>]+>/g, '').replace(/\{\\[^}]+\}/g, '').replace(/&nbsp;/gi, ' ').trim())
      .filter((row) => row.length > 0);
    if (content.length === 0) continue;
    const line: CustomLyricLine = {
      timeMs: srtTimeMs(timing[1] ?? '0', timing[2] ?? '0', timing[3] ?? '0', timing[4] ?? ''),
      text: content[0] ?? '',
    };
    if (content.length > 1) line.translation = content.slice(1).join(' ');
    out.push(line);
  }
  return out;
}

const PLAIN_META = /^\[(ti|ar|al|by|offset|re|ve|au|length|tool|language|encoding|id|hash|sign|qq|total):/i;
/** 只有时间标签、没有正文的 LRC 行：走纯文本兜底时不能把它们当成歌词。 */
const PLAIN_TIME_ONLY = /^(?:\[\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?\])+$/;

/**
 * 导入歌词文本：
 * 1. SRT 字幕（含 `00:00:01,000 --> ...`）→ 按开始时间取行
 * 2. LRC（任意带时间标签的行）→ 同行同时间的第二行自动识别为翻译
 * 3. 其它纯文本 → 每行一句，按歌曲时长均匀铺开时间（无时长时每句间隔 4 秒）
 */
export function parseCustomLyricText(raw: string, options: ParseCustomLyricOptions = {}): CustomLyricLine[] {
  const text = String(raw ?? '')
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n');
  if (!text.trim()) return [];

  const srt = parseSrt(text);
  if (srt.length > 0) return normalizeCustomLines(srt);

  const lrcLines = parseLrc(text);
  if (lrcLines.length > 0) {
    const merged: CustomLyricLine[] = [];
    for (const line of lrcLines) {
      const content = line.text.trim();
      if (!content) continue;
      const hasWords = Array.isArray(line.words) && line.words.length > 0;
      const prev = merged[merged.length - 1];
      // 同行同时间的第二行（不带逐词标签）才视作译文；带逐词标签的行始终是独立的歌词行
      if (prev && !prev.translation && !hasWords && Math.abs(prev.timeMs - line.timeMs) <= 40 && prev.text.trim() !== content) {
        prev.translation = content;
        continue;
      }
      const item: CustomLyricLine = { timeMs: line.timeMs, text: content };
      if (hasWords) {
        item.words = line.words!.map((word) => {
          const entry: CustomLyricWord = { text: word.text, timeMs: word.startMs };
          if (word.spaceBefore) entry.spaceBefore = true;
          return entry;
        });
      }
      merged.push(item);
    }
    return normalizeCustomLines(merged);
  }

  const plain: string[] = [];
  for (const row of text.split('\n')) {
    const value = row.trim();
    if (!value || PLAIN_META.test(value) || PLAIN_TIME_ONLY.test(value)) continue;
    plain.push(value);
  }
  if (plain.length === 0) return [];
  const duration = Number(options.durationMs);
  const usableDuration = Number.isFinite(duration) && duration > 0 ? duration : 0;
  const step = usableDuration > 0 ? Math.max(500, Math.floor(usableDuration / plain.length / 10) * 10) : 4000;
  return plain.map((value, index) => ({ timeMs: index * step, text: value }));
}

/**
 * 把编辑后的歌词导出为 LRC 文本（双语：同一时间戳下主歌词后紧跟翻译）。
 * 带逐词时间的行导出为增强 LRC：`[mm:ss.xx]<mm:ss.xx>词<mm:ss.xx>词 …`，可原样导回。
 */
export function serializeCustomLrc(lines: readonly CustomLyricLine[], meta: CustomLyricMeta = {}): string {
  const out: string[] = [];
  const cleanMeta = (value: string | undefined): string => String(value ?? '').replace(/[\[\]\r\n]+/g, ' ').trim();
  const title = cleanMeta(meta.title);
  const artist = cleanMeta(meta.artist);
  const album = cleanMeta(meta.album);
  if (title) out.push(`[ti:${title}]`);
  if (artist) out.push(`[ar:${artist}]`);
  if (album) out.push(`[al:${album}]`);
  out.push('[by:Zilux2]', '[offset:0]');
  for (const line of normalizeCustomLines(lines)) {
    const stamp = formatLrcTime(line.timeMs);
    if (line.words && line.words.length > 0) {
      const body = line.words
        .map((word, index) => `${index > 0 && word.spaceBefore ? ' ' : ''}<${formatCustomTime(word.timeMs)}>${word.text}`)
        .join('');
      out.push(`${stamp}${body}`);
    } else {
      out.push(`${stamp}${line.text}`);
    }
    if (line.translation) out.push(`${stamp}${line.translation}`);
  }
  return `${out.join('\n')}\n`;
}
