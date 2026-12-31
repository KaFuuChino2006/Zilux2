import type { LumiereSongInput } from './lyricStage';

type Line = LumiereSongInput['lines'][number] & { autoTitle?: boolean };
export interface Beat {
  text: string;
  space: boolean;
  joined: boolean;
  at: number;
  end: number;
  /** Word-group id when automatic word splitting is enabled. */
  word?: number;
}
export interface Poster {
  start: number;
  end: number;
  beats: Beat[];
  subtitle: string;
  design: number;
  color: number;
  entrances: number[];
  timed: boolean;
}

const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const wordSegmenters = new Map<string, Intl.Segmenter>();
function wordLocale(text: string): string {
  return /\p{Script=Hangul}/u.test(text) ? 'ko'
    : /[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(text) ? 'ja'
      : /\p{Script=Thai}/u.test(text) ? 'th'
        : /\p{Script=Lao}/u.test(text) ? 'lo'
          : /\p{Script=Khmer}/u.test(text) ? 'km'
            : /\p{Script=Myanmar}/u.test(text) ? 'my'
              : /\p{Script=Han}/u.test(text) ? 'zh'
                : 'en';
}
function wordSegmenterFor(locale: string): Intl.Segmenter {
  let segmenter = wordSegmenters.get(locale);
  if (!segmenter) {
    segmenter = new Intl.Segmenter(locale, { granularity: 'word' });
    wordSegmenters.set(locale, segmenter);
  }
  return segmenter;
}
const latin = /^[\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Greek}\p{N}’'‐-]+$/u;
const pieces = (text: string) => Array.from(graphemes.segment(text), (part) => part.segment);
export const limit = (x: number) => Math.min(1, Math.max(0, x));
const isPunctuation = (text: string) => /^\p{P}+$/u.test(text);
const opensWord = /^[（「『【《“‘(\[]/u;
// Long-word chunking is a Chinese typography aid. Korean syllables, Japanese
// kana words and other scripts keep the linguistic word returned by ICU.
const hanGrapheme = /^\p{Script=Han}$/u;
const wordClitic = /^[的了着过吗呢吧呀啊地得]$/u;
const wordDangling = /^[在把跟向从对给让替为被比连和与及或但而每这那上下第]$/u;
const punctuationEnd = /[，。！？、：；…）】》」』”’.,!?:;)\]]$/u;
const punctuationLead = /^[，。！？、：；…）】》」』”’.,!?:;)\]]/u;

interface RawBeat extends Beat {
  from: number;
  to: number;
}

function lineTiming(line: Line, stop: number) {
  const text = line.text.trim();
  const letters = pieces(text);
  const count = letters.filter((c) => c.trim()).length;
  const duration = Math.min(stop - line.timeMs, line.durationMs || Infinity, 6500, 800 + count * 330);
  const wordTimes = line.words.flatMap((word) => {
    if (!Number.isFinite(word.startMs) || !Number.isFinite(word.endMs)) return [];
    const glyphs = pieces(word.text).filter((c) => c.trim());
    const step = Math.max(0, word.endMs - word.startMs) / Math.max(1, glyphs.length);
    return glyphs.map((c, i) => ({
      c, joined: i > 0, at: word.startMs + i * step, end: word.startMs + (i + 1) * step,
    }));
  });
  return { text, letters, count, duration, wordTimes };
}

// Match against the displayed line, including punctuation that may be absent from the word data.
function typeset(line: Line, stop: number): Beat[] {
  const { letters, count, duration, wordTimes } = lineTiming(line, stop);
  const beats: Beat[] = [];
  let index = 0,
    j = 0,
    space = false;
  for (const c of letters) {
    if (!c.trim()) {
      space = true;
      continue;
    }
    const match = wordTimes.slice(j, j + 4).findIndex((w) => w.c === c);
    const w = match < 0 ? undefined : wordTimes[j + match];
    if (w) j += match + 1;
    const prev = beats.at(-1);
    const guess = line.timeMs + (0.82 * duration * index++) / count;
    const fallback = prev && /^\p{P}$/u.test(c) ? prev.at : Math.min(guess, wordTimes[j]?.at ?? guess);
    const at = Math.max(prev?.at ?? line.timeMs, Math.min(stop - 1, w?.at ?? fallback));
    const end = Math.min(stop, Math.max(at + 1, w?.end ?? at + duration / count));
    if (prev && !space && latin.test(prev.text) && latin.test(c)) {
      prev.text += c;
      prev.end = end;
    } else {
      beats.push({ text: c, space, joined: !!w?.joined && !space, at, end });
    }
    space = false;
  }
  return beats;
}

// Automatic word-level typesetting. Each dictionary word becomes one layout
// unit with its own timing; punctuation stays attached to its neighbour, and
// unusually long unsegmented CJK words are balanced into shorter blocks.
function typesetWords(line: Line, stop: number, chunkSize: number): Beat[] {
  const { text, letters, count, duration, wordTimes } = lineTiming(line, stop);
  const raw: RawBeat[] = [];
  let index = 0,
    j = 0,
    space = false,
    offset = 0;
  for (const c of letters) {
    const from = offset;
    offset += c.length;
    if (!c.trim()) {
      space = true;
      continue;
    }
    const match = wordTimes.slice(j, j + 4).findIndex((w) => w.c === c);
    const w = match < 0 ? undefined : wordTimes[j + match];
    if (w) j += match + 1;
    const prev = raw.at(-1);
    const guess = line.timeMs + (0.82 * duration * index++) / count;
    const fallback = prev && /^\p{P}$/u.test(c) ? prev.at : Math.min(guess, wordTimes[j]?.at ?? guess);
    const at = Math.max(prev?.at ?? line.timeMs, Math.min(stop - 1, w?.at ?? fallback));
    const end = Math.min(stop, Math.max(at + 1, w?.end ?? at + duration / count));
    raw.push({ text: c, space, joined: !!w?.joined && !space, at, end, from, to: offset });
    space = false;
  }
  if (!raw.length) return [];

  type Unit = { kind: 'word' | 'punct' | 'symbol'; parts: RawBeat[] };
  const limit = Math.max(1, Math.round(Number.isFinite(chunkSize) ? chunkSize : 3));
  const locale = wordLocale(text);
  const units: Unit[] = [];
  let cursor = 0;
  for (const part of wordSegmenterFor(locale).segment(text)) {
    const from = part.index;
    const to = from + part.segment.length;
    while (cursor < raw.length && raw[cursor].from < from) cursor++;
    const parts: RawBeat[] = [];
    while (cursor < raw.length && raw[cursor].from < to) parts.push(raw[cursor++]);
    if (!parts.length) continue;
    if (part.isWordLike) {
      const han = parts.every((p) => hanGrapheme.test(p.text));
      if (locale !== 'zh' || !han || parts.length <= limit) {
        units.push({ kind: 'word', parts });
        continue;
      }
      const groups = Math.ceil(parts.length / limit);
      let start = 0;
      for (let g = 0; g < groups; g++) {
        const size = Math.floor(parts.length / groups) + (g < parts.length % groups ? 1 : 0);
        units.push({ kind: 'word', parts: parts.slice(start, start + size) });
        start += size;
      }
    } else if (parts.every((p) => isPunctuation(p.text))) {
      units.push({ kind: 'punct', parts });
    } else {
      for (const p of parts) units.push({ kind: 'symbol', parts: [p] });
    }
  }

  const chunks: Unit[] = [];
  let prefix: RawBeat[] = [];
  for (const unit of units) {
    if (unit.kind === 'punct') {
      const mark = unit.parts.map((p) => p.text).join('');
      const previous = chunks.at(-1);
      if (!opensWord.test(mark) && previous) {
        previous.parts.push(...unit.parts);
        continue;
      }
      // Opening brackets / quotes travel with the word they introduce. A
      // leading closing mark also waits for the first available word.
      if (opensWord.test(mark) || !previous) {
        prefix.push(...unit.parts);
        continue;
      }
    }
    chunks.push({ ...unit, parts: prefix.length ? [...prefix, ...unit.parts] : [...unit.parts] });
    prefix = [];
  }
  if (prefix.length) {
    const previous = chunks.at(-1);
    if (previous) previous.parts.push(...prefix);
    else chunks.push({ kind: 'symbol', parts: prefix });
  }

  return chunks.map((chunk, word): Beat => {
    const core = chunk.parts.filter((p) => !isPunctuation(p.text));
    const timed = core.length ? core : chunk.parts;
    return {
      text: chunk.parts.map((p) => p.text).join(''),
      space: chunk.parts[0].space,
      joined: false,
      at: Math.min(...timed.map((p) => p.at)),
      end: Math.max(...timed.map((p) => p.end)),
      word,
    };
  });
}

// Alternate broad and compact angular posters. Round designs retain their
// original manual slots, including presets saved before the new sequence.
const designs = [40, 30, 22, 31, 41, 13, 34, 24, 42, 14, 35, 25, 43, 37, 6, 26, 33, 10, 44, 32, 23, 21, 39, 27, 45, 36, 18, 28, 38, 3, 46, 29, 47];
const shortDesigns = [40, 31, 41, 25, 14, 42, 37, 23, 43, 39, 6, 27, 44, 36, 13, 22, 30, 45, 18, 28, 46, 34, 21, 26, 47, 32];
const longDesigns = [40, 28, 34, 3, 22, 41, 38, 18, 30, 42, 26, 13, 35, 43, 25, 10, 31, 24, 44, 32, 21, 39, 29, 45, 6, 37, 23, 14, 46, 33, 27, 47, 36];
const posterSeries = [30, 40, 37, 41, 34, 42, 31, 43, 36, 44, 32, 45, 39, 46, 33, 47, 38, 35];
function designFor(beats: Beat[], k: number, previous?: number) {
  const n = beats.length;
  const hasWords = beats.some((b) => b.text.length > 1 && latin.test(b.text));
  const candidates = n <= 3 ? shortDesigns : n > 10 || hasWords ? longDesigns : designs;
  let i = k % candidates.length;
  if (candidates[i] === previous) i = (i + 1) % candidates.length;
  return candidates[i];
}
function randomizer(text: string, sequence: number) {
  let seed = (sequence + 1) * 719;
  for (const c of text) seed = Math.imul(seed ^ c.codePointAt(0)!, 16777619);
  return () => {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
}

// Shuffle slots once per line, never on a render tick. Real word attacks are deadlines,
// so a letter may tease a later word, but cannot miss its own vocal.
function entrancePlan(beats: Beat[], start: number, span: number, timed: boolean, random: () => number) {
  const count = beats.length;
  const lead = Math.min(210, span * 0.19);
  const reserve = Math.min(480, span * 0.3);
  const finish = Math.min(span - reserve, span * (0.48 + 0.095 * random()), 400 + 295 * count);
  const pair = Math.min(145, (finish + lead) / Math.max(1, count - 1));
  const slots = beats.map((_, i) => {
    if (!i) return start - lead;
    if (count === 2) return start + finish;
    if (i === 1) return start - lead + pair;
    const f = (i - 1 + (random() - 0.5) * 0.42) / (count - 2);
    return start - lead + pair + (finish + lead - pair) * Math.min(1, f);
  });
  const order = beats.map((b, i) => ({
    i,
    key: i < 2 ? i - 2 : i + (random() - 0.5) * Math.min(3.6, count),
    deadline: b.at - Math.min(96, lead),
  }));
  order.sort((a, b) => a.key - b.key);
  if (count > 2 && order.every((v, i) => v.i === i)) {
    const j = Math.min(count - 2, 2 + Math.floor(random() * (count - 3)));
    [order[j], order[j + 1]] = [order[j + 1], order[j]];
  }
  if (timed) {
    // Place the most constrained words first, filling free slots from the shuffled list.
    for (let i = 0; i < count - 1; i++) {
      let earliest = i;
      for (let j = i + 1; j < count; j++) if (order[j].deadline < order[earliest].deadline) earliest = j;
      if (order[earliest].deadline < slots[i + 1]) order.splice(i, 0, ...order.splice(earliest, 1));
    }
    // Where all deadlines are tight, introduce a local pair as a quick stagger.
    // Keep the first vocal and (on longer lines) the last slot in place.
    if (count > 2 && order.every((v, i) => v.i === i)) {
      const j = 1 + Math.floor(random() * Math.max(1, count - 3));
      [order[j], order[j + 1]] = [order[j + 1], order[j]];
    }
    const gap = Math.min(116, (span * 0.42) / count);
    for (let i = count - 1; i >= 0; i--) {
      slots[i] = Math.min(slots[i], order[i].deadline, (slots[i + 1] ?? Infinity) - gap);
    }
    const minimum = Math.min(40, lead / count);
    for (let i = 0; i < count; i++) {
      slots[i] = Math.max(slots[i], i ? slots[i - 1] + minimum : start - lead);
    }
  }
  const entrances = new Array<number>(count);
  order.forEach(({ i }, j) => {
    entrances[i] = slots[j];
  });
  for (let i = 1; i < count; i++)
    if (/^[，。！？、,.!?…]$/u.test(beats[i].text))
      entrances[i] = entrances[i - 1] + Math.min(34, (span * 0.19) / count);
  return entrances;
}

function beatWeight(beat: Beat): number {
  let weight = 0;
  for (const ch of beat.text) {
    if (/[\p{P}\p{Z}]/u.test(ch)) weight += 0.3;
    else if (/[\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Greek}\p{N}]/u.test(ch)) weight += 0.56;
    else weight += 1;
  }
  return Math.max(0.45, weight + (beat.space ? 0.2 : 0));
}

// Group segmented words into a few phrase-level shots. The target is a maximum
// words-per-shot budget; balance by visual width and keep particles, pauses and
// punctuation from stranding at a shot edge.
function groupWords(tokens: Beat[], perShot: number): Beat[][] {
  const n = tokens.length;
  const target = Math.max(1, Math.round(Number.isFinite(perShot) ? perShot : 3));
  if (!n) return [];
  if (n === 1 || target <= 1) return tokens.map((token) => [token]);
  const shots = Math.max(1, Math.min(n, Math.ceil(n / target)));
  if (shots <= 1) return [tokens];
  const weights = tokens.map(beatWeight);
  const prefix = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) prefix[i + 1] = prefix[i] + weights[i];
  const total = prefix[n];
  const unit = total / shots;
  const wordUnit = n / shots;
  const boundaryCost = (i: number) => {
    const prev = tokens[i - 1], curr = tokens[i];
    if (punctuationLead.test(curr.text)) return 100;
    let cost = 0;
    if (punctuationEnd.test(prev.text)) cost -= 2.2;
    if (curr.space || curr.at - prev.end > 145) cost -= 1.4;
    if (wordClitic.test(curr.text)) cost += 8;
    if (wordClitic.test(prev.text)) cost += 1.6;
    if (wordDangling.test(prev.text)) cost += 2.2;
    return cost;
  };
  const cost = Array.from({ length: shots + 1 }, () => new Float64Array(n + 1).fill(Infinity));
  const prev = Array.from({ length: shots + 1 }, () => new Int32Array(n + 1));
  cost[0][0] = 0;
  for (let s = 1; s <= shots; s++) {
    for (let end = s; end <= n - (shots - s); end++) {
      for (let start = s - 1; start < end; start++) {
        if (!Number.isFinite(cost[s - 1][start])) continue;
        const weight = prefix[end] - prefix[start];
        const count = end - start;
        const balance = ((weight - unit) / (unit * 0.55 + 0.3)) ** 2 * 2.2
          + ((count - wordUnit) / Math.max(1, wordUnit)) ** 2 * 1.5;
        const value = cost[s - 1][start] + balance + (start ? boundaryCost(start) : 0);
        if (value < cost[s][end]) {
          cost[s][end] = value;
          prev[s][end] = start;
        }
      }
    }
  }
  const groups: Beat[][] = [];
  let end = n;
  for (let s = shots; s > 0; s--) {
    const start = prev[s][end];
    groups.unshift(tokens.slice(start, end));
    end = start;
  }
  return groups;
}

export function compilePosters(
  song: LumiereSongInput,
  seriesOnly = false,
  wordSplit = 0,
  wordChunk = 3,
  wordGroup = 3,
): Poster[] {
  const songSeed = randomizer(song.trackKey || '', 0);
  const shift = Math.floor(songSeed() * (seriesOnly ? posterSeries.length : designs.length));
  const colorOffset = Math.floor(songSeed() * 8);
  const lines: Line[] = [];
  const title = (timeMs: number, durationMs: number): Line => ({
    timeMs,
    durationMs,
    words: [],
    text: song.title.trim() || 'ZILUX',
    translation: song.artist,
    autoTitle: true,
  });
  const source = song.lines
    .filter((l) => l.text.trim() && Number.isFinite(l.timeMs))
    .sort((a, b) => a.timeMs - b.timeMs);
  if (!source.length || source[0].timeMs > 1300)
    lines.push(title(0, source[0]?.timeMs || song.durationMs || 5000));
  for (const l of source) {
    const prev = lines.at(-1);
    if (prev && l.timeMs - prev.timeMs < 80) {
      lines[lines.length - 1] = {
        ...prev,
        text: prev.text + ' ' + l.text,
        words: [...prev.words, ...l.words],
        durationMs: Math.max(prev.durationMs, l.durationMs),
        translation: [prev.translation, l.translation].filter(Boolean).join(' '),
      };
      continue;
    }
    if (prev) {
      const end = prev.words.at(-1)?.endMs || prev.timeMs + prev.durationMs;
      if (!prev.songCard && end > prev.timeMs && l.timeMs - end > 5200) lines.push(title(end + 420, l.timeMs - end - 420));
    }
    lines.push(l);
  }
  const posters: Poster[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const start = line.timeMs;
    const stop = lines[i + 1]?.timeMs ?? Math.max(start + (line.durationMs || 3500), song.durationMs);
    // Title / credit cards keep their single poster; lyric lines can turn each
    // automatically segmented word into its own camera shot.
    const wordShots = !!wordSplit && !line.songCard && !line.autoTitle;
    const tokens = wordShots ? typesetWords(line, stop, wordChunk) : typeset(line, stop);
    const timed = line.words.some((w) => w.endMs > w.startMs);
    const pushShot = (from: number, end: number, beats: Beat[]) => {
      const k = posters.length;
      const sungEnd = line.words.at(-1)?.endMs || (line.durationMs > 0 ? start + line.durationMs : end);
      const span = Math.min(end - from, sungEnd > from ? sungEnd - from : Infinity);
      const random = randomizer(line.text, k);
      const design = seriesOnly ? posterSeries[(k + shift) % posterSeries.length] :
        designFor(beats, k + shift, posters.at(-1)?.design);
      posters.push({
        start: from,
        timed,
        end,
        entrances: entrancePlan(beats, from, span, timed, random),
        beats,
        subtitle: line.translation.trim(),
        design,
        color: (Math.floor(k / 2) + colorOffset) % 8,
      });
    };
    if (wordShots && tokens.length) {
      const groups: Beat[][] = [];
      for (const part of groupWords(tokens, wordGroup)) {
        const last = groups.at(-1);
        // Simultaneous words share one shot so every shot has a positive span.
        if (last && part[0].at <= last[0].at + 1) last.push(...part);
        else groups.push(part);
      }
      for (let g = 0; g < groups.length; g++) {
        const beats = groups[g];
        const from = g ? beats[0].at : start;
        const end = groups[g + 1]?.[0].at ?? stop;
        pushShot(from, end, beats);
      }
      continue;
    }
    // For very long lines retain original word boundaries and timing across shots.
    let begin = 0;
    while (begin < tokens.length) {
      const from = begin ? tokens[begin].at : start;
      let last = tokens.length;
      if (last - begin > 18 && stop - from > 1800) {
        const aim = Math.min(14, Math.ceil((last - begin) / 2));
        let best = Infinity;
        for (let j = begin + 6; j < Math.min(tokens.length - 3, begin + 19); j++) {
          if (tokens[j].at - from < 850 || stop - tokens[j].at < 700) continue;
          const cost =
            Math.abs(j - begin - aim) -
            (tokens[j].space ? 2 : 0) -
            (/[，。！？,!?]$/u.test(tokens[j - 1].text) ? 4 : 0);
          if (cost < best) {
            last = j;
            best = cost;
          }
        }
      }
      const beats = tokens.slice(begin, last);
      const end = tokens[last]?.at ?? stop;
      pushShot(from, end, beats);
      begin = last;
    }
  }
  return posters;
}

// A single continuous position in song space. One interval per lyric, including
// very slow and very fast lines. Match first derivatives at every shared timestamp.
export function frameAt<T extends Pick<Poster, 'start' | 'end'>>(posters: T[], ms: number, moving: boolean) {
  let lo = 0,
    hi = posters.length;
  while (lo + 1 < hi) {
    const m = (lo + hi) >>> 1;
    if (posters[m].start <= ms) lo = m;
    else hi = m;
  }
  const line = posters[lo];
  const duration = (p: T) => Math.max(1, p.end - p.start);
  const d = duration(line);
  const u = limit((ms - line.start) / d);
  const left = (2 * d) / (d + duration(posters[lo - 1] ?? line));
  const right = (2 * d) / (d + duration(posters[lo + 1] ?? line));
  const position = lo + u + u * (1 - u) * ((1 - u) * (left - 1) - u * (right - 1));
  // Swap the standby poster outside the visible cut, even when a short line
  // sits between two very long ones. The camera clock itself stays continuous.
  const index = u < 0.43 ? lo - 1 : lo;
  const a = posters[index],
    b = posters[index + 1];
  if (!moving || !a || !b) return { a: line, b: null, index: lo, position, window: d };
  return { a, b, index, position, window: (duration(a) + duration(b)) * 0.5 };
}
