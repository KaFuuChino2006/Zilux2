import type { BeatAnalysis } from '../online/analysis';
import type { LumiereSongInput } from './lyricStage';

type Line = LumiereSongInput['lines'][number];
export type View = 'bridge' | 'crossing' | 'cabin' | 'tide' | 'flight' | 'express' | 'orbit' | 'city';
export type Cut = 'match' | 'pillar' | 'streak' | 'rush';

export interface Syllable {
  text: string;
  space: boolean;
  at: number;
  end: number;
  boundary: boolean;
}

export interface Shot {
  start: number;
  end: number;
  text: string;
  words: Syllable[];
  subtitle: string;
  card: boolean;
  view: View;
  cut: Cut;
  side: number;
  energy: number;
  night: number;
  cameraIn: number;
  cameraOut: number;
  seed: number;
}

const chars = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const segmenter = new Intl.Segmenter(undefined, { granularity: 'word' });
const east = /[\p{Script=Han}\p{Script=Katakana}\p{Script=Hiragana}\p{Script=Hangul}]/u;
const mark = /^[，。！？、…：；）》」』】,.:;!?)\]]/u;
const breath = /[，。！？、…：；,.:;!?]$/u;
export const saturate = (v: number) => Math.max(0, Math.min(1, v));

function hash(key: string) {
  let h = 7;
  for (const c of key) h = Math.imul(h ^ c.codePointAt(0)!, 16777619);
  return h >>> 0;
}

function script(song: LumiereSongInput) {
  const lines: Line[] = [];
  for (const line of song.lines.filter(l => l.text.trim() && Number.isFinite(l.timeMs)).sort((a,b) => a.timeMs-b.timeMs)) {
    const last = lines.at(-1);
    if (!last || line.timeMs - last.timeMs >= 80 || last.songCard || line.songCard) lines.push(line);
    else lines[lines.length-1] = { ...last, text: last.text + ' ' + line.text,
      durationMs: Math.max(last.durationMs, line.durationMs), words: [...last.words, ...line.words],
      translation: [last.translation, line.translation].filter(Boolean).join(' ') };
  }
  const zero = song.lyricOffsetMs || 0;
  if (!lines.length || (lines[0].timeMs - zero > 1200 && !lines[0].songCard)) lines.unshift({
    text: song.title.trim() || 'ZILUX', translation: song.artist, timeMs: zero, songCard: true,
    durationMs: lines.length ? lines[0].timeMs - zero : song.durationMs || 5000, words: [],
  });
  return lines;
}

// Keep a Latin/Arabic word shaped as a unit. Match by grapheme, so punctuation
// omitted from the provider's word list never shifts the rest of the line.
function syllables(l: Line, stop: number) {
  const text = l.text.trim();
  const letters = Array.from(chars.segment(text)).filter(c => c.segment.trim());
  const times = new Map<number, { at: number; end: number }>();
  let cursor = 0;
  for (const w of l.words) {
    if (w.synthetic || !Number.isFinite(w.startMs + w.endMs) || w.endMs <= w.startMs) continue;
    const part = Array.from(chars.segment(w.text)).filter(c => c.segment.trim());
    if (!part.length) continue;
    const span = (w.endMs - w.startMs) / part.length;
    for (const [i, c] of part.entries()) {
      let j = cursor;
      const limit = Math.min(cursor+5, letters.length);
      while (j < limit && letters[j].segment !== c.segment) j++;
      if (j === limit) continue;
      times.set(letters[j].index, { at: w.startMs + i*span, end: w.startMs + (i+1)*span });
      cursor = j+1;
    }
  }
  const units: Syllable[] = [];
  const span = Math.max(1, Math.min(l.durationMs || Infinity, stop-l.timeMs, 900+letters.length*380));
  const step = span / Math.max(1, letters.length);
  let index = 0;
  for (const word of segmenter.segment(text)) {
    const split = east.test(word.segment);
    const limit = word.index + word.segment.length;
    while (index < letters.length && letters[index].index < limit) {
      const from = index++;
      if (!split) while (index < letters.length && letters[index].index < limit) index++;
      const first = letters[from], last = letters[index-1];
      const piece = text.slice(first.index, last.index + last.segment.length);
      const prev = units.at(-1);
      const suffix = prev && mark.test(piece);
      const start = times.get(first.index)?.at ?? (suffix ? prev.at : l.timeMs + step*from);
      const at = Math.min(stop-1, Math.max(l.timeMs, start));
      const end = Math.min(stop, Math.max(at+1, times.get(last.index)?.end ?? (suffix ? prev.end : at + step*(index-from))));
      units.push({
        text: piece, space: /\s/u.test(text[first.index-1] || ''), at, end,
        boundary: word.index === first.index && !mark.test(piece),
      });
    }
  }
  return units;
}

function lowerBound(times: number[], t: number) {
  let l = 0, r = times.length;
  while (l < r) {
    const mid = (l + r) >>> 1;
    if (times[mid] < t) l = mid + 1;
    else r = mid;
  }
  return l;
}

function near(times: number[], t: number, radius: number) {
  return times[lowerBound(times, t-radius)] <= t+radius;
}

// Only break long lines. Look for a breath or a bar close to the balanced
// reading width, and cut on the actual vocal attack, never the quantised beat.
function phrases(words: Syllable[], start: number, end: number, bars: number[]) {
  // Simultaneous singers may carry independent clocks on the same line.
  if (words.some((w,i) => i && w.at < words[i-1].at)) return [words];
  const cuts = [0];
  let total = 0;
  const widths = words.map(w => total += (w.space ? .32 : 0) + (east.test(w.text) ? 1 : .53*Array.from(w.text).length));
  const count = Math.min(Math.ceil(total / 15), Math.floor((end-start) / 1280));
  let latest = start;
  for (let n=1; n<count; n++) {
    let best = Infinity, cut = -1;
    for (let i=cuts.at(-1)!+1; i<words.length; i++) {
      const w = words[i], prev = words[i-1];
      if (!w.boundary || w.at-latest < 1080 || end-w.at < 1080) continue;
      const cost = Math.abs(widths[i-1] - total*n/count)
        - (breath.test(prev.text) || w.at-prev.end > 170 ? 2.6 : w.space ? .6 : 0)
        - (near(bars,w.at,115) ? 1.3 : 0);
      if (cost < best) { best = cost; cut = i; }
    }
    if (cut < 0) break;
    latest = words[cut].at;
    cuts.push(cut);
  }
  return cuts.map((first, i) => words.slice(first,cuts[i+1]));
}

export function pmvScore(song: LumiereSongInput, analysis?: BeatAnalysis) {
  const lines = script(song);
  const offset = song.lyricOffsetMs || 0;
  const data = analysis && analysis.bpmConfidence >= .35 && analysis.bpm >= 40 && analysis.bpm <= 250
    ? analysis : undefined;
  const step = data ? 60000 / data.bpm : 500;
  const origin = data ? (data.firstBeatMs || 0) + offset : lines[0].timeMs;
  const times = data?.beatsMs?.map(t => t + offset) ?? [];
  const bars = data?.downbeats?.map(t => t + offset) ?? [];
  const starts = data?.phraseStartsMs?.map(t => t + offset) ?? [];
  function phase(t: number) {
    const j = lowerBound(times, t + .001);
    const span = times[j] - times[j-1];
    if (span > 180 && span < 1800) return saturate((t-times[j-1])/span);
    const cycles = (t-origin)/step;
    return cycles - Math.floor(cycles);
  }

  const seed = hash(song.trackKey || song.title);
  const shots: Shot[] = [];
  const seen = new Map<string, number>();
  const views: View[] = ['crossing','flight','cabin','city','tide','express','bridge','orbit'];
  let number = 0, lastPeak = false, cards = 0;
  function expose(words: Syllable[], start: number, end: number, subtitle: string, card: boolean) {
    const text = words.map((w,i) => (i && w.space ? ' ' : '') + w.text).join('');
    const audio = start-offset;
    const accent = near(bars,start,112) || near(starts,start,150);
    const activity = data?.activity;
    const drum = activity?.drum[Math.floor(audio / activity.hopMs)] ?? .4;
    const peak = !!data?.sections?.some(s => /^(climax|chorus|drop)$/.test(s.label) && audio >= s.startMs && audio < s.endMs);
    const repeat = seen.get(text) ?? 0;
    const n = number;
    const previous = shots.at(-1);
    const shared = previous && !card && !previous.card &&
      (start-previous.cameraIn < 1120 || end-start < 780 && start-previous.cameraIn < 1800);
    // Hold the camera across rapid call-and-response lines.
    const energy = card ? .23 : saturate(.16 + drum*.36 + (accent ? .13 : 0) +
      (peak ? .43 : Math.min(.42,repeat*.24 + (n%8 >= 5 ? .19 : 0))) + (end-start < 1500 ? .13 : 0));
    let view: View;
    if (shared) view = previous.view;
    else if (card) {
      const sequence: View[] = ['bridge','tide','city','cabin','flight','orbit'];
      view = sequence[cards++ % sequence.length];
      if (view===previous?.view) view = sequence[cards++ % sequence.length];
    }
    else if (peak && !lastPeak && previous?.view !== 'orbit') view = 'orbit';
    else {
      // A different camera path each verse. Keep related shots in the same light.
      const verse = Math.floor(n/8);
      const order = (n + verse * (1 + (seed%5))) % views.length;
      view = n === 0 && !previous ? 'bridge' : views[order];
      if (n>0 && energy>.69 && words.length<=5) view='express';
      if (n>0 && (repeat===1 || accent && drum>.67) && end-start>1800) view='orbit';
      if (view==='express' && step>755 && energy<.54) view='tide';
      if (view === previous?.view) view = views[(order+3)%views.length];
      if (view === previous?.view) view = views[(order+4)%views.length];
    }
    const night = view === 'orbit' ? 1 : card ? Math.min(.84,.06+(cards-1)%6*.22) :
      saturate(.12 + .76*(.5 - .5*Math.cos(n*Math.PI/5)) + (peak ? .17 : 0));
    const side = shared ? previous.side : (n + (seed & 1))%2 ? -1 : 1;
    const cut: Cut = shared || !previous ? 'match'
      : view === 'orbit' || peak && !lastPeak ? 'rush'
      : view === 'cabin' || view === 'express' ? 'pillar'
      : n%3 === 1 || accent ? 'streak' : 'match';
    const shot: Shot = {
      words, text, start, end, subtitle, card, view, side, cut, energy, night,
      cameraIn: start, cameraOut: end, seed: (seed+n*41+(card ? 37*cards : 0))%997,
    };
    if (shared) {
      for (let i=shots.length-1; i>=0 && shots[i].cameraIn === previous.cameraIn; i--) shots[i].cameraOut = end;
      Object.assign(shot, { cameraIn: previous.cameraIn, night: previous.night,
        seed: previous.seed, energy: previous.energy, cut: previous.cut });
    } else if (!card) {
      number++;
      lastPeak = peak;
    }
    if (!card) seen.set(text,repeat+1);
    shots.push(shot);
  }
  function titleSequence(l: Line, start: number, end: number) {
    const count = Math.max(1,Math.round((end-start)/Math.max(5200,step*14)));
    const span = (end-start)/count;
    for (let j=0;j<count;j++) {
      const a=start+j*span, b=j===count-1 ? end : start+(j+1)*span;
      expose(syllables({ ...l,timeMs:a,words:[] },b),a,b,l.translation,true);
    }
  }
  for (const [i,l] of lines.entries()) {
    const start = l.timeMs;
    const end = lines[i+1]?.timeMs ?? Math.max(start + (l.durationMs || 3200), song.durationMs + offset || 0);
    if (!Number.isFinite(end) || end <= start) continue;
    if (l.songCard) {
      titleSequence(l,start,end);
      continue;
    }
    const words = syllables(l,end);
    const tail = words.reduce((last,w) => Math.max(last,w.end),start);
    const stop = end-tail > 3100 ? tail+550 : end;
    const parts = phrases(words,start,stop,bars);
    for (const [j,part] of parts.entries()) {
      expose(part,j ? part[0].at : start,parts[j+1]?.[0].at ?? stop,l.translation?.trim() || '',false);
    }
    if (stop < end) {
      titleSequence({ ...l,text:song.title.trim() || 'ZILUX',translation:song.artist },stop,end);
    }
  }
  const clock = shots.map(s => s.start);
  return { shots, step, phase, index: (ms: number) => Math.max(0, lowerBound(clock, ms+.001)-1) };
}

export type Score = ReturnType<typeof pmvScore>;
