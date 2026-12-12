/** Fold half/double tempo to the ratio nearest unison, symmetrically. */
export function nearestTempoRatio(ratio: number): number {
  if (!Number.isFinite(ratio) || ratio <= 0) return 1;
  return 2 ** (Math.log2(ratio) - Math.round(Math.log2(ratio)));
}

export function smoothProgress(value: number): number {
  const p = Math.max(0, Math.min(1, value));
  return p * p * (3 - 2 * p);
}

/** Use one angle for both decks so uncorrelated, equally loud audio retains power. */
export function naturalGains(progress: number, overlapEnd = 1): [number, number] {
  // A linear angle gives B audible presence early, especially for short intros.
  const p = Math.max(0, Math.min(1, progress / overlapEnd));
  return [p >= 1 ? 0 : Math.cos(p * Math.PI / 2), Math.sin(p * Math.PI / 2)];
}

/** Only restore tempo after the outgoing deck is silent. */
export const MATCHED_OVERLAP_END = 0.82;

/**
 * 变速过渡结束后 B 回原速的时长。
 * V3 在过渡窗口内一直保持 tempoRate，收尾后用 5s 缓坡回用户倍速；
 * 标准路径仍在过渡后段回正，给 2.4s 的短尾巴即可。
 */
export function rateReleaseMs(from: number, to: number, v3: boolean): number {
  return v3 && Math.abs(from - to) > 0.002 ? 5_000 : 2_400;
}

/** 音量和滤波共用同一段重叠时间。短于三拍时保持全频，避免滤波来不及还原。 */
export function bandSwapTiming(fadeMs: number, wallMs: number | undefined, overlap: number, beatMs: number) {
  const end = Math.min(fadeMs, wallMs ?? fadeMs) * overlap;
  if (!(beatMs > 0) || !(end >= Math.max(1400, 3 * beatMs))) return null;
  const nearest = beatMs * Math.round(end * 0.45 / beatMs);
  const bassInMs = Math.max(end * 0.36, Math.min(end * 0.54, nearest));
  return { end, bassInMs, dryAtMs: end * 0.9 };
}
