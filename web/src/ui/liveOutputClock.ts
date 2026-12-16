/**
 * 直播输出时钟的纯计算：与舞台解耦，便于直接验证帧龄补偿和回退 seek 的边界。
 * 时间都由同一台机器的 Date.now() 发出/到达，不用于跨设备同步。
 */

/** 发给浏览器的帧可能在轮询队列和传输中等待。只补偿正在播放的帧，并限制异常时钟差。 */
export function liveFrameAgeMs(sentAt: unknown, receivedAt: number, playing: boolean): number {
  if (!playing || typeof sentAt !== 'number' || !Number.isFinite(sentAt)) return 0;
  return Math.max(0, Math.min(1000, receivedAt - sentAt));
}

/** 收到帧时的位置 = 发送时位置 + 帧龄 × 有效速率；不播放/无位置时不改写。 */
export function livePositionAtArrival(
  positionMs: unknown, ageMs: number, rate: unknown,
): number | undefined {
  if (!(ageMs > 0) || typeof positionMs !== 'number' || !Number.isFinite(positionMs)) return undefined;
  const speed = typeof rate === 'number' && Number.isFinite(rate) ? Math.max(0, rate) : 1;
  return Math.max(0, positionMs) + ageMs * speed;
}

/** 直播帧的唯一时间戳是帧顶层 sentAt；不要从 media 里另取一份可能不存在的副本。 */
export function liveMediaAtArrival<T extends { positionMs?: unknown; rate?: unknown }>(
  media: T, frameSentAt: unknown, receivedAt: number,
): T {
  const ageMs = liveFrameAgeMs(frameSentAt, receivedAt, (media as { playing?: unknown }).playing === true);
  const positionMs = livePositionAtArrival(media.positionMs, ageMs, media.rate);
  return positionMs === undefined ? media : { ...media, positionMs };
}

/**
 * 首帧在页面完成初始化前就已到达，等待字体/样式期间播放头仍在前进。
 * 用同一个 sentAt 契约把首帧补偿到当下，作为外推时钟的锚点，绝不能先发 0ms/暂停。
 */
export function liveClockAtArrival(media: {
  positionMs?: unknown; durationMs?: unknown; playing?: unknown; rate?: unknown;
  transitioning?: unknown; transitionRemainingMs?: unknown;
} | null | undefined, frameSentAt: unknown, receivedAt: number): {
  positionMs: number; durationMs: number; playing: boolean; transitioning: boolean;
} {
  if (!media || typeof media !== 'object') {
    return { positionMs: 0, durationMs: 0, playing: false, transitioning: false };
  }
  const arrived = liveMediaAtArrival(media, frameSentAt, receivedAt);
  const position = typeof arrived.positionMs === 'number' && Number.isFinite(arrived.positionMs)
    ? Math.max(0, arrived.positionMs) : 0;
  const duration = typeof arrived.durationMs === 'number' && Number.isFinite(arrived.durationMs)
    ? Math.max(0, arrived.durationMs) : 0;
  return {
    positionMs: duration > 0 ? Math.min(position, duration) : position,
    durationMs: duration,
    playing: arrived.playing === true,
    transitioning: arrived.transitioning === true
      || (typeof arrived.transitionRemainingMs === 'number' && arrived.transitionRemainingMs > 0),
  };
}

/**
 * 是否要清掉只允许前进的高水位：大跳变自然重置；小步回退若是真实 seek，
 * 会把位置落到已外推高水位后方，也要立即放行，不能被短暂钉住再跳。
 */
export function liveClockJumped(next: number, previous: number, pushedPositionMs: number): boolean {
  return Math.abs(next - previous) > 2000 || next < pushedPositionMs - 500;
}
