import type { LumiereMode, LumiereSongInput } from './lyricStage';

type Song = LumiereSongInput;
type Line = Song['lines'][number];
type Metadata = { title: string; artist: string; album?: string };

export function songCredit(song: Metadata) {
  const fields = [...new Set([song.title, song.artist, song.album].map(s => s?.trim()).filter(Boolean))];
  return { title: fields[0] ?? '', byline: fields.slice(1).join(' · '), label: fields.join(' · ') };
}

// Only replace credits at the edges of the performance. Preserve duets, interludes
// and all original word objects. Never put these display cues in the lyric document.
const credit = /^\s*(?:词|曲|作[词曲]|编曲|制作人|出品|监制|录音|混音|母带|吉他|贝斯|鼓|和声|弦乐|统筹|企划|策划|配唱|版权|翻译|音乐制作|录音室|发行|原唱|演唱|OP|SP|Lyrics?|Music|Arrang\w*|Producer|Mixed|Mastered)\s*[:：]/i;

export function vocalLines(song: Song) {
  const lines = song.lines.filter(l => l.text.trim() && Number.isFinite(l.timeMs));
  const header = lines[0]?.text.trim();
  // Do not discard a provider's individually timed words (e.g. an English duet).
  const timed = lines[0]?.words.some(w => !w.synthetic && w.endMs > w.startMs);
  const isHeader = header === [song.title, song.artist].join(' - ') ||
    (header === song.title?.trim() && credit.test(lines[1]?.text ?? ''));
  let first = !timed && isHeader ? 1 : 0;
  let stop = lines.length;
  while (first < stop && credit.test(lines[first].text)) first++;
  while (stop > first && credit.test(lines[stop - 1].text)) stop--;
  return lines.slice(first, stop);
}

type Vocal = { timeMs: number; durationMs: number; words: readonly { endMs: number; synthetic?: boolean }[] };

function vocalEnd(line: Vocal) {
  let end = line.timeMs;
  for (const word of line.words) {
    if (!word.synthetic && word.endMs > end) end = word.endMs;
  }
  return end > line.timeMs ? end : line.timeMs + (line.durationMs || 4200);
}

/** In lyric-clock milliseconds. Give the final syllable a beat to leave the stage. */
export function closingStart(lines: readonly Vocal[], stop: number) {
  if (!lines.length) return Infinity;
  let end = 0;
  for (const line of lines) end = Math.max(end, vocalEnd(line));
  const gap = stop - end;
  return gap < 1450 ? Infinity : end + Math.min(700, gap * .2);
}

/** Player position expressed in the local clock of each renderer. */
export function creditOffset(mode: LumiereMode, offset: number) {
  return mode === 'huayu' || mode === 'zhiye' || mode === 'zhaixing' || mode === 'text' ? -offset : offset;
}

// These stages typeset their own cues. Keep the same materials, camera and
// interaction as a sung line, but bring the lettering in early and let it rest.
function infoLine(text: string, start: number, stop: number, translation = ''): Line {
  const durationMs = stop - start;
  const endMs = start + Math.min(1550, durationMs * .48);
  return { songCard: true, text, translation, timeMs: start, durationMs, words: [{ text, startMs: start, endMs }] };
}

export function songWithCredits(song: Song, mode: LumiereMode, hideCredits = true): Song {
  switch (mode) {
    case 'text': return hideCredits ? { ...song, lines: vocalLines(song) } : song;
    case 'candy': case 'signal': case 'pmv': case 'inkflight': case 'kinetic': case 'huayu': case 'zhiye':
    case 'zhaixing': case 'moonfall': case 'sandglint': case 'toss': case 'sakura': case 'classroom':
      break;
    default: return song;
  }
  const { title, byline, label } = songCredit(song);
  if (!title) return song;
  const lines = hideCredits ? vocalLines(song) : song.lines;
  // Some stages offset timestamps, others offset the playhead.
  const zero = creditOffset(mode, song.lyricOffsetMs || 0);
  const stop = song.durationMs > 0 ? zero + song.durationMs : Infinity;
  function cards(start: number, end: number): Line[] {
    if (end - start < 1150) return [];
    if (mode === 'pmv' || mode === 'inkflight' || mode === 'candy' || mode === 'signal' || mode === 'classroom') return [infoLine(title, start, end, byline)];
    // A pair of chat messages, consecutive posters or successive marquee signs.
    if (byline && end - start >= 3600 && ['huayu', 'kinetic', 'sakura', 'moonfall'].includes(mode)) {
      const cut = start + (end - start) * .52;
      return [infoLine(title, start, cut), infoLine(byline, cut, end)];
    }
    return [infoLine(label, start, end)];
  }
  if (!lines.length) {
    return { ...song, lines: cards(zero, Number.isFinite(stop) ? stop : zero + 8000) };
  }
  const intro = cards(zero, lines[0].timeMs);
  const closing = closingStart(lines, stop);
  const outro = Number.isFinite(closing) ? cards(closing, Number.isFinite(stop) ? stop : closing + 8000) : [];
  return { ...song, lines: [...intro, ...lines, ...outro] };
}
