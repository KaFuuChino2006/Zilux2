/**
 * V3 长窗口的终点解析。
 *
 * 母带尾段渐隐（dropDb >= 6）是「被剔除的段」，不参与过渡时长：
 * 过渡最后一刻停在 fadeStart 前 120ms，B 从这里接出去，后面那段渐隐永远不播。
 * 这样 fadeMs 的每一毫秒都是有效交换，不会把淡出段算进过渡，也不需要 aUnfade
 * 把已经在衰减的素材硬抬回来。
 */
export interface V3TailTrimInfo {
  fadeStartMs: number;
  fadeEndMs: number;
  dropDb: number;
}

export function resolveV3LongEnd(input: {
  trackEndFileMs: number;
  audibleEndFileMs: number;
  currentFileMs: number;
  tail?: V3TailTrimInfo | null;
  minFadeMs?: number;
}): { endFileMs: number; trimmed: boolean } {
  const minFadeMs = input.minFadeMs ?? 1200;
  let endFileMs = Math.min(input.trackEndFileMs, input.audibleEndFileMs);
  const tail = input.tail;
  if (tail && tail.dropDb >= 6 && tail.fadeStartMs > input.currentFileMs + minFadeMs) {
    endFileMs = Math.min(endFileMs, tail.fadeStartMs - 120);
    return { endFileMs, trimmed: true };
  }
  return { endFileMs, trimmed: false };
}
