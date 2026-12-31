import type { LumiereSongInput } from '../lyricStage';

export type Line = LumiereSongInput['lines'][number];
export const clamp = (n: number) => Math.max(0, Math.min(1, n));
const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const letters = (text: string) => Array.from(segmenter.segment(text), part => part.segment);
const visible = (s: string) => !!s.trim();

export function lineIndex(lines: readonly Line[], ms: number) {
  let lo = 0, hi = lines.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (lines[mid].timeMs <= ms) lo = mid + 1;
    else hi = mid;
  }
  return lo - 1;
}

// Keep the provider's punctuation and spaces. Only bind word times when they
// describe the same text, otherwise distribute the line over its audible span.
export function score(line: Line, next = Infinity) {
  const chars = letters(line.text.trim().replace(/\s+/g, ' '));
  const count = chars.filter(visible).length;
  const start = line.timeMs;
  const span = Math.max(1, Math.min(next - start, line.durationMs || 3800));
  const words = line.words.filter(w => visible(w.text));
  const timed = words.every(w => w.endMs > w.startMs && !w.synthetic) &&
    words.map(w => w.text).join('').replace(/\s/g, '') === chars.filter(visible).join('');
  const times: { start: number; end: number }[] = [];
  function spread(a: number, b: number, n: number) {
    const d = (b - a) / n;
    for (let i = 0; i < n; i++) {
      const t = a + d * i;
      times.push({ start: t, end: t + Math.min(530, d * .83) });
    }
  }
  if (timed) {
    for (const word of words) {
      spread(word.startMs, word.endMs, letters(word.text).filter(visible).length);
    }
  } else if (count) {
    spread(start, start + Math.min(span * .78, Math.max(1300, count * 420)), count);
  }
  let index = 0;
  return chars.map(text => ({
    text, ...(visible(text) ? times[index++] : { start, end: start }),
  }));
}

export function sample(): LumiereSongInput {
  const lines = ['风把春天写进了黑板', '粉笔灰落在你的袖口', '窗边的风铃又响了', '一架纸飞机飞过操场', '从最后一排飞向晴空'];
  return {
    trackKey: 'classroom-demo', title: '放学以后', artist: 'Zilux2', album: '',
    durationMs: lines.length * 4800, lyricOffsetMs: 0,
    lines: lines.map((text, i) => ({
      timeMs: i * 4800, durationMs: 4800, text, translation: '', words: [],
    })),
  };
}
