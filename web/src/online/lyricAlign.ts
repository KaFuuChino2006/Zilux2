/**
 * 自动生成逐词歌词：调用宿主离线音素对齐服务（/api/lyric-align）。
 *
 * 开关打开后有两种模式（localStorage `zilux2.lyricAlign.mode`）：
 * - fallback（默认，「无逐字时兜底」）：平台自带的逐字歌词（QRC/YRC）和跨平台匹配来的逐字
 *   优先使用；歌词流程走完仍没有真实逐字时间时，才由本机对齐兜底。
 * - only（「仅用模型」）：忽略平台/跨平台的逐字歌词，始终由本机对齐接管逐词时间。
 * 对齐结果里可信的行写入对齐后的词时间，其余行保留原有逐词显示（平台逐字 / 均分占位），
 * 一行都不可信时整份歌词保持不动；关闭开关恢复原来的逐字歌词。
 * 「置信度过滤」开关（localStorage `zilux2.lyricAlign.trust`，默认开启）：关闭后不设可信阈值，
 * 请求带 ignoreTrust，模型对齐到的所有行都直接写入。
 * 用户的自定义歌词（doc.custom）不受开关影响：逐词时间以编辑器里保存的为准。
 *
 * 模型与训练代码在 tools/lyric-align，权重为 MIT；ZIPA 教师权重 CC BY 4.0。
 * 开关与模式存在 localStorage（默认：总开关开启、模式 fallback、置信度过滤开启），属于前端偏好，不写入宿主 settings。
 */

import { api, isMockOnline, onlineReady } from './client';
import type { OnlineTrack } from './types';
import type { LyricDoc, LyricLine, LyricWord } from '../ui/lyrics';

export const LYRIC_ALIGN_ENABLED_KEY = 'zilux2.lyricAlign.enabled';
export const LYRIC_ALIGN_MODE_KEY = 'zilux2.lyricAlign.mode';
export const LYRIC_ALIGN_TRUST_KEY = 'zilux2.lyricAlign.trust';

/** fallback = 没有逐字歌词时才用模型；only = 始终只用模型拆词。 */
export type LyricAlignMode = 'fallback' | 'only';

/** 总开关：默认开启，仅当用户显式关闭（存了 '0'）时关闭。 */
export function lyricAlignEnabled(): boolean {
  try {
    return window.localStorage.getItem(LYRIC_ALIGN_ENABLED_KEY) !== '0';
  } catch {
    return true;
  }
}

export function setLyricAlignEnabled(enabled: boolean): void {
  try {
    window.localStorage.setItem(LYRIC_ALIGN_ENABLED_KEY, enabled ? '1' : '0');
  } catch {
    // 存储不可用时只影响持久化。
  }
}

export function lyricAlignMode(): LyricAlignMode {
  try {
    return window.localStorage.getItem(LYRIC_ALIGN_MODE_KEY) === 'only' ? 'only' : 'fallback';
  } catch {
    return 'fallback';
  }
}

export function setLyricAlignMode(mode: LyricAlignMode): void {
  try {
    window.localStorage.setItem(LYRIC_ALIGN_MODE_KEY, mode === 'only' ? 'only' : 'fallback');
  } catch {
    // 存储不可用时只影响持久化。
  }
}

/** 置信度过滤：默认开启（只写入达到可信阈值的行）；关闭后不设阈值，对齐到的所有行都写入（ignoreTrust）。 */
export function lyricAlignTrustEnabled(): boolean {
  try {
    return window.localStorage.getItem(LYRIC_ALIGN_TRUST_KEY) !== '0';
  } catch {
    return true;
  }
}

export function setLyricAlignTrustEnabled(enabled: boolean): void {
  try {
    window.localStorage.setItem(LYRIC_ALIGN_TRUST_KEY, enabled ? '1' : '0');
  } catch {
    // 存储不可用时只影响持久化。
  }
}

/** 宿主 `/api/lyric-align/status` 的模型资产状态（设置 → 模型里展示）。 */
export interface LyricAlignModelStatus {
  ok: boolean;
  ready: boolean;
  /** manifest 里的模型版本，如 zilux2-lyric-align-v6。 */
  model: string;
  alignerVersion: string;
  sha256?: string | null;
  modelBytes: number;
  directory?: string | null;
  modelFile?: string | null;
  pronunciationFile?: string | null;
  pronunciationBytes?: number;
  pronunciationLoaded?: boolean;
  error?: string | null;
}

/** 读取宿主逐词对齐模型状态；未安装时宿主返回 ready=false 与 error 文案。 */
export async function fetchLyricAlignModelStatus(): Promise<LyricAlignModelStatus> {
  return api<LyricAlignModelStatus>('/api/lyric-align/status', {}, 15_000);
}

/** 让宿主重新读取磁盘上的模型文件并校验（同时丢弃已加载的 ONNX 会话），返回最新状态。 */
export async function verifyLyricAlignModel(): Promise<LyricAlignModelStatus> {
  return api<LyricAlignModelStatus>('/api/lyric-align/verify', {}, 35_000, 'POST');
}

/** 在资源管理器里打开逐词对齐模型所在目录。 */
export async function revealLyricAlignModel(): Promise<void> {
  await api<{ ok: boolean }>('/api/lyric-align/reveal', {}, 8_000, 'POST');
}

export interface LyricAlignWord {
  text: string;
  startMs: number;
  endMs: number;
  start: number;
  end: number;
}

export interface LyricAlignLine {
  index: number;
  trusted: boolean;
  confidence: number;
  startMs: number | null;
  endMs: number | null;
  words: LyricAlignWord[];
}

export interface LyricAlignResponse {
  ok: boolean;
  trackKey: string;
  model: string;
  offsetMs: number | null;
  lines: LyricAlignLine[];
  stats: {
    trustedLines: number;
    totalLines: number;
    sungLines?: number;
    elapsedMs: number;
    cached: boolean;
  };
}

/** 歌词是否已有真实逐字时间（排除 splitEvenly 生成的等分假逐字）。 */
export function hasRealWordTiming(doc: LyricDoc | null | undefined): boolean {
  if (!doc) return false;
  return doc.lines.some((line) => line.words.some((word) => !word.synthetic));
}

/** 这份歌词是否适合交给自动逐词对齐：开关打开时任何有歌词文本的文档都可以（包括平台自带逐字）。 */
export function canAutoAlign(doc: LyricDoc | null | undefined): boolean {
  if (!doc || doc.lines.length === 0) return false;
  return doc.lines.some((line) => (line.text ?? '').trim().length > 0);
}

export function needsAutoAlign(doc: LyricDoc | null | undefined): boolean {
  if (!doc || doc.aligned || doc.custom) return false;
  if (!lyricAlignEnabled() || !canAutoAlign(doc)) return false;
  // 兜底模式：平台/跨平台已有真实逐字歌词时交给它们，没有逐字时间才用本机模型。
  return lyricAlignMode() === 'only' || !hasRealWordTiming(doc);
}

/**
 * 把宿主返回的对齐结果合并成新的 LyricDoc；响应无效或没有任何可信行时返回 null（保持原歌词）。
 *
 * 关键约束：行级时间戳始终以歌词原文（平台 LRC / 逐字行头）为准，模型只负责补「行内逐词时间」。
 * 宿主在偏移估计失败时会退回整曲无锚点 DP，模型给出的行起点可能偏离官方时间数百毫秒甚至数秒
 * （标题行被硬塞进前奏、低置信度行整行漂移），所以绝不能拿 aligned.startMs 改写 line.timeMs；
 * 逐词时间也只在落在本行时间窗内时才采纳，越界/不可信的整行保留原有逐词数据。
 * 其余行保留原有逐词时间（平台自带的逐字歌词、跨平台匹配来的逐字或 splitEvenly 均分占位都不动）。
 */
export function buildAlignedDoc(doc: LyricDoc, res: LyricAlignResponse | null | undefined): LyricDoc | null {
  if (!res || !res.ok || !Array.isArray(res.lines)) return null;
  const byIndex = new Map<number, LyricAlignLine>();
  for (const line of res.lines) byIndex.set(line.index, line);
  let trustedCount = 0;
  let changed = false;
  const lines: LyricLine[] = doc.lines.map((line, index) => {
    const aligned = byIndex.get(index);
    if (!aligned || aligned.trusted !== true || !Array.isArray(aligned.words) || aligned.words.length === 0) {
      return line;
    }
    const words = alignedWordsWithinLine(line, aligned, doc.lines[index + 1]);
    if (!words) return line;
    trustedCount += 1;
    changed = true;
    const next: LyricLine = { ...line, words };
    // 副句（和声）的旧逐词时间不保留：主句已换成对齐结果，副句按整行均分扫过。
    if (line.secondaryWords && line.secondaryWords.length > 0) next.secondaryWords = [];
    return next;
  });
  if (!changed) return null;
  return {
    ...doc,
    lines,
    revision: Math.max(Date.now(), (doc.revision ?? 0) + 1),
    aligned: true,
    align: {
      model: res.model ?? '',
      offsetMs: res.offsetMs ?? null,
      trustedLines: trustedCount,
      totalLines: res.stats?.totalLines ?? doc.lines.length,
    },
  };
}

/** 模型首词比官方行时间早多少毫秒仍可接受（超过视为对错行）。 */
const ALIGN_LINE_LEAD_TOLERANCE_MS = 1500;

/**
 * 把模型给的词时间夹进本行时间窗并铺成连续区间；词文本拼接必须与行原文完全一致，
 * 首词/整段明显越出本行窗口（说明模型对错位置）时返回 null，该行保留原样。
 */
function alignedWordsWithinLine(
  line: LyricLine,
  aligned: LyricAlignLine,
  nextLine: LyricLine | undefined,
): LyricWord[] | null {
  const raw = aligned.words;
  if (!raw.every((word) => typeof word?.text === 'string' && Number.isFinite(word.startMs))) return null;
  if (raw.map((word) => word.text).join('') !== line.text) return null;

  const start = Math.max(0, line.timeMs);
  const nextStart = nextLine && nextLine.timeMs > start ? nextLine.timeMs : Number.POSITIVE_INFINITY;
  const declared = Number.isFinite(line.durationMs) && line.durationMs > 0 ? line.durationMs : 0;
  const windowSpan = declared > 0 ? declared : Number.isFinite(nextStart) ? nextStart - start : 4200;
  const end = Math.max(start + 200, Math.min(start + Math.max(200, windowSpan), nextStart));
  const firstStart = Math.min(...raw.map((word) => Number(word.startMs)));
  // 首词晚于本行结束（模型把整行塞到了后面）或远早于官方行时间（说明对错行）→ 不采纳。
  if (firstStart > end - 100) return null;
  if (firstStart < start - ALIGN_LINE_LEAD_TOLERANCE_MS) return null;

  const words: LyricWord[] = [];
  let previous = start;
  for (const word of raw) {
    const startMs = Math.max(previous, Math.min(end - 20, Math.max(start, Math.round(word.startMs))));
    previous = startMs;
    words.push({ text: word.text, startMs, endMs: startMs });
  }
  // 词持续到下一个词开始、末词到行末（同 toDocLines 约定）：宿主返回的词 endMs 只是音素状态跨度，
  // 普遍明显短于实际演唱时长，直接用会让逐词高亮一闪而过。
  for (let index = 0; index < words.length; index += 1) {
    const word = words[index] as LyricWord;
    const nextWord = words[index + 1];
    const nextStartMs = nextWord ? nextWord.startMs : end;
    word.endMs = Math.max(word.startMs + 10, nextStartMs);
  }
  return words;
}

/**
 * 请求宿主为给定的行级歌词做逐词对齐，返回原始响应；行顺序即响应里的 index。
 * `ignoreTrust` 为 true 时宿主跳过可信阈值与最低可信占比，把所有已对齐的行都当作可信返回。
 */
export async function requestLyricAlignLines(
  track: OnlineTrack,
  lines: readonly { timeMs: number; text: string }[],
  rel?: string | null,
  ignoreTrust = false,
): Promise<LyricAlignResponse | null> {
  if (isMockOnline() || !onlineReady()) return null;
  const payloadLines = lines.map((line) => ({
    timeMs: Math.max(0, Math.round(line.timeMs)),
    text: line.text,
  }));
  if (!payloadLines.some((line) => line.text.trim().length > 0)) return null;
  const payload: Record<string, unknown> = {
    source: track.source,
    id: track.id,
    lines: payloadLines,
  };
  if (ignoreTrust) payload.ignoreTrust = true;
  if (track.source === 'local') payload.rel = rel ?? '';
  return api<LyricAlignResponse>('/api/lyric-align', {}, 180_000, 'POST', payload);
}

/** 请求宿主对齐这首歌的歌词；不满足条件或调用失败时返回 null。置信度过滤关闭时按 ignoreTrust 全量写入。 */
export async function requestLyricAlign(
  track: OnlineTrack,
  doc: LyricDoc,
  rel?: string | null,
): Promise<LyricDoc | null> {
  if (!needsAutoAlign(doc)) return null;
  const res = await requestLyricAlignLines(track, doc.lines, rel, !lyricAlignTrustEnabled());
  return buildAlignedDoc(doc, res);
}
