import type { LumiereMode } from './lyricStage';

export type StageStatus = 'ready' | 'waiting' | 'empty' | 'restart' | 'failed';

/** 只检查当前效果。等待歌词不算渲染失败，换歌或换效果后才重新给一次自动重试。 */
export class LyricStageWatch {
  private track = '';
  private since = 0;
  private retries = 0;
  private waitingFor = '';

  constructor(
    readonly mode: LumiereMode,
    private readonly limits: { paintMs?: number; errorMs?: number; retries?: number } = {},
  ) {}

  check(classes: DOMTokenList, track: string, hasLyrics: boolean, now: number): StageStatus {
    if (this.track !== track) {
      this.track = track;
      this.retries = 0;
      this.waitingFor = '';
    }
    const failed = classes.contains('is-failed');
    const painted = classes.contains('is-on') && classes.contains('is-painted')
      && (this.mode === 'am' || (classes.contains('is-ready') && classes.contains('is-content')));
    if (painted && !failed) {
      this.waitingFor = '';
      return 'ready';
    }
    const reason = failed ? 'error' : hasLyrics ? 'paint' : 'lyrics';
    if (reason !== this.waitingFor) {
      this.waitingFor = reason;
      this.since = now;
    }
    const elapsed = now - this.since;
    if (reason === 'lyrics') return elapsed >= 3000 ? 'empty' : 'waiting';
    if (elapsed < (failed ? this.limits.errorMs ?? 800 : this.limits.paintMs ?? 8000)) return 'waiting';
    if (this.retries >= (this.limits.retries ?? 1)) return 'failed';
    this.retries++;
    this.waitingFor = '';
    return 'restart';
  }
}

/**
 * 直播输出是独立透明 WebView，可能被主窗、游戏或 OBS 遮挡而降频。首帧和恢复给更宽的
 * 自动重试预算，不让一次慢加载被误判成永久失败；主窗口仍保持原来的快速失败提示。
 */
export function newLyricStageWatch(mode: LumiereMode): LyricStageWatch {
  const live = typeof document !== 'undefined' && document.documentElement.classList.contains('is-live-output');
  return new LyricStageWatch(mode, live ? { paintMs: 20000, errorMs: 1500, retries: 3 } : {});
}
