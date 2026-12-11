/**
 * 六轨窗口数据源：把若干 30 s 的宿主分离窗口拼成一段连续区间。
 *
 * 约定（docs/zilux2-v3-six-track.md §3）：
 * - 宿主按 `window = floor(sec / 30)` 产窗口；
 * - 一次切歌最多预取 4 个窗口，六条 WAV 并行取；
 * - 本模块只负责「取 + 拼 + 重试」，不做缓存判定，缓存归 deck 管；
 * - 失败向上抛，调用方决定回落；这里不静默返回半份数据。
 */

import type { OnlineTrack } from '../../online/types';
import type { SixStem, SixStemSpan } from './types';
import { SIX_STEMS } from './types';
import { loadStemWindowSix, prepareStemsWindow, STEM_WINDOW_SEC } from '../../core/stemsClient';

/** 宿主窗口长度（秒）；与宿主约定固定 30 s。 */
export function sixStemWindowSec(): number {
  return Math.max(1, Math.floor(STEM_WINDOW_SEC));
}

/** 秒 → 窗口号。 */
export function sixStemWindowIndex(sec: number): number {
  return Math.floor(Math.max(0, Number.isFinite(sec) ? sec : 0) / sixStemWindowSec());
}

/** [startSec, endSec) 覆盖到的窗口号（至少一个）。 */
export function sixStemNeededWindows(startSec: number, endSec: number): number[] {
  const width = sixStemWindowSec();
  const start = Math.max(0, Number.isFinite(startSec) ? startSec : 0);
  const end = Math.max(start + 1e-6, Number.isFinite(endSec) ? endSec : start);
  const first = Math.floor(start / width);
  const last = Math.floor((end - 1e-6) / width);
  const windows: number[] = [];
  for (let w = first; w <= last; w += 1) windows.push(w);
  return windows;
}

function abortError(): Error {
  const error = new Error('aborted');
  error.name = 'AbortError';
  return error;
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw abortError();
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError());
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortError());
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

async function loadWindowWithRetry(
  context: AudioContext,
  track: OnlineTrack,
  window: number,
  signal?: AbortSignal,
): Promise<Record<SixStem, AudioBuffer>> {
  const windowSec = sixStemWindowSec();
  let lastError: unknown = null;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    throwIfAborted(signal);
    try {
      const prepared = await prepareStemsWindow(track, window, { windowSec, stems: 6 });
      throwIfAborted(signal);
      // 旧宿主不认识 stems=6 时会按默认档位回包；这里显式拒绝，避免拿到 2/4 轨后假装六轨。
      if (typeof prepared.stems === 'number' && prepared.stems < 6) {
        throw new Error(`宿主只返回 ${prepared.stems} 轨，无法组成六轨窗口`);
      }
      throwIfAborted(signal);
      return await loadStemWindowSix(context, track, window, { signal });
    } catch (error) {
      if ((error as Error)?.name === 'AbortError') throw error;
      lastError = error;
      if (attempt === 0) {
        console.warn(`[v3] 窗口 ${window} 取轨失败，重试一次：`, error);
        await sleep(300, signal);
      }
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

/**
 * 取 [startSec, endSec) 的连续六轨数据。
 *
 * - 与宿主窗口取交集，只请求覆盖到的窗口；
 * - 六条轨并行，整窗失败重试一次；
 * - 输出按精确区间裁剪，避免把整窗 30 s 常驻内存；
 * - 任一轨缺失/采样率不一致都抛错，调用方回落普通播放。
 */
export async function loadSixStemSpan(
  context: AudioContext,
  track: OnlineTrack,
  startSec: number,
  endSec: number,
  onProgress?: (ratio: number) => void,
  options: { signal?: AbortSignal } = {},
): Promise<SixStemSpan> {
  const start = Math.max(0, Number.isFinite(startSec) ? startSec : 0);
  const end = Math.max(start + 0.01, Number.isFinite(endSec) ? endSec : start + 0.01);
  const windows = sixStemNeededWindows(start, end);
  const signal = options.signal;
  if (windows.length === 0) throw new Error('六轨区间为空');

  const parts = new Map<SixStem, AudioBuffer[]>();
  for (const stem of SIX_STEMS) parts.set(stem, []);

  for (let index = 0; index < windows.length; index += 1) {
    throwIfAborted(signal);
    const window = windows[index]!;
    const buffers = await loadWindowWithRetry(context, track, window, signal);
    for (const stem of SIX_STEMS) {
      const buffer = buffers[stem];
      if (!buffer) throw new Error(`窗口 ${window} 缺少 ${stem} 轨`);
      parts.get(stem)!.push(buffer);
    }
    onProgress?.((index + 1) / windows.length);
  }

  throwIfAborted(signal);
  const assembled = assembleSpan(context, start, end, windows, parts);
  onProgress?.(1);
  return assembled;
}

function assembleSpan(
  context: AudioContext,
  startSec: number,
  endSec: number,
  windows: readonly number[],
  parts: Map<SixStem, AudioBuffer[]>,
): SixStemSpan {
  const durationSec = endSec - startSec;
  const reference = parts.get('drums')?.[0] ?? parts.get(SIX_STEMS[0])?.[0];
  if (!reference) throw new Error('六轨数据为空');
  const sampleRate = reference.sampleRate || context.sampleRate;
  const channels = Math.max(1, reference.numberOfChannels);
  const length = Math.max(1, Math.ceil(durationSec * sampleRate) + 2);

  const out = new Map<SixStem, AudioBuffer>();
  for (const stem of SIX_STEMS) {
    const buffers = parts.get(stem) ?? [];
    if (buffers.length !== windows.length) {
      throw new Error(`${stem} 轨窗口数量不匹配（${buffers.length}/${windows.length}）`);
    }
    out.set(stem, assembleStem(stem, buffers, windows, startSec, length, channels, sampleRate, context));
  }

  const stems = {} as Record<SixStem, AudioBuffer>;
  for (const stem of SIX_STEMS) stems[stem] = out.get(stem)!;
  return { startSec, durationSec, stems };
}

function assembleStem(
  stem: SixStem,
  buffers: readonly AudioBuffer[],
  windows: readonly number[],
  startSec: number,
  length: number,
  channels: number,
  sampleRate: number,
  context: AudioContext,
): AudioBuffer {
  const target = createBuffer(context, length, channels, sampleRate);
  const windowSec = sixStemWindowSec();
  for (let i = 0; i < buffers.length; i += 1) {
    const buffer = buffers[i]!;
    if (buffer.numberOfChannels < 1) throw new Error(`${stem} 轨窗口 ${windows[i]} 没有声道`);
    if (Math.abs(buffer.sampleRate - sampleRate) > 0.5) {
      throw new Error(`${stem} 轨窗口采样率不一致（${buffer.sampleRate} vs ${sampleRate}）`);
    }
    const windowStart = (windows[i] ?? 0) * windowSec;
    const copyStart = Math.max(startSec, windowStart);
    const copyEnd = Math.min(startSec + length / sampleRate, windowStart + buffer.duration);
    if (copyEnd <= copyStart) continue;
    const srcOffset = Math.max(0, Math.round((copyStart - windowStart) * sampleRate));
    const dstOffset = Math.max(0, Math.round((copyStart - startSec) * sampleRate));
    const frames = Math.min(
      Math.round((copyEnd - copyStart) * sampleRate),
      buffer.length - srcOffset,
      length - dstOffset,
    );
    if (frames <= 0) continue;
    for (let ch = 0; ch < channels; ch += 1) {
      const sourceChannel = Math.min(ch, buffer.numberOfChannels - 1);
      const data = buffer.getChannelData(sourceChannel);
      target.copyToChannel(data.subarray(srcOffset, srcOffset + frames), ch, dstOffset);
    }
  }
  return target;
}

function createBuffer(context: AudioContext, length: number, channels: number, sampleRate: number): AudioBuffer {
  if (typeof AudioBuffer === 'function') {
    try {
      return new AudioBuffer({ length, numberOfChannels: channels, sampleRate });
    } catch {
      /* 部分实现不支持构造器，走 createBuffer */
    }
  }
  return context.createBuffer(channels, length, sampleRate);
}
