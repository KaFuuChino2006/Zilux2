import type { LumiereMode } from './lyricStage';

export type StageStatus = 'ready' | 'waiting' | 'empty' | 'restart' | 'failed';

/** 只检查当前效果。等待歌词不算渲染失败，换歌或换效果后才重新给一次自动重试。 */
export class LyricStageWatch {
  private track = '';
  private since = 0;
  private retried = false;
  private waitingFor = '';

  constructor(readonly mode: LumiereMode) {}

  check(classes: DOMTokenList, track: string, hasLyrics: boolean, now: number): StageStatus {
    if (this.track !== track) {
      this.track = track;
      this.retried = false;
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
    if (elapsed < (failed ? 800 : 8000)) return 'waiting';
    if (this.retried) return 'failed';
    this.retried = true;
    this.waitingFor = '';
    return 'restart';
  }
}
