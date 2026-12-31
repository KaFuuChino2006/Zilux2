import type { LumiereSongInput } from './lyricStage';
import { lyricFontStack } from './lyricFont';
import type { PulseSource, SignalOptions } from './signalSettings';
import type { CoverColors } from './coverColors';
import { hashStageSeed } from './letterStage/inkMath';

type Line = LumiereSongInput['lines'][number];
type Glyph = { text: string; start: number; end: number; width: number; wordStart?: boolean };
type Span = { text: string; chars: Glyph[]; width: number };
type Cue = { start: number; end: number; tiles: Span[]; rows: Span[]; font: string };
export type SignalImpact = { at: number; angle: number };
export type SignalScreenFx = { phase: number; amp: number; prev: boolean; seed: number; index: number };
const turnMs = 2850;
export interface SignalFrame {
  cue: Cue;
  previous: Cue | null;
  index: number;
  face: number;
  elapsed: number;
  progress: number[];
  phase: number;
  time: number;
  intro: number;
  energy: number;
  change: number;
  glitch: number;
  flicker: number;
  cameraGlitch: number;
  turnFx: number;
  turnStyles: number;
  turnMs: number;
  transition: number;
  spotlights: number;
  glow: number;
  lightStyles: number;
  lightRandom: boolean;
  lightEvery: number;
  lightGlide: number;
  lampFlow: number;
  lampFlowSpeed: number;
  audioPulse: number;
  lampSource: PulseSource;
  beamSource: PulseSource;
  styleSource: PulseSource;
  impacts: SignalImpact[];
  shakeElastic: number;
  shakeX: number;
  shakeY: number;
  shakeZ: number;
  shakeDepth: number;
  shakeRollDeg: number;
  shakeAttack: number;
  shakeSwing: number;
  shakeAt: number;
  shakeDamping: number;
  shakeSpeedDamp: number;
  shakeSpeedFrom: number;
  screenFx: SignalScreenFx[];
  invert: boolean;
  cover: CoverColors | null;
  /** Random stage palette mode: reroll a fresh scheme on every cue. */
  randomPalette: boolean;
  trackKey: string;
  reduced: boolean;
  /** Fixed lyric TV backdrop theme (0..12); absent/-1 means auto random. */
  backdrop?: number;
  /** Optional preview seed for the random stage palette (unused in app). */
  paletteSeed?: number;
}

const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
function split(text: string) {
  return Array.from(segmenter.segment(text), (part) => part.segment);
}

function glyphs(line: Line, end: number) {
  const chars: Glyph[] = [];
  function add(text: string, start: number, stop: number, marked = false) {
    const pieces = split(text);
    const step = Math.max(1, stop - start) / Math.max(1, pieces.length);
    pieces.forEach((s, i) =>
      chars.push({
        text: s,
        start: start + i * step,
        end: start + (i + 1) * step,
        width: /\s/.test(s) ? 0.32 : /^[\u0000-\u00ff]$/.test(s) ? 0.56 : 1,
        wordStart: marked && i === 0,
      }),
    );
  }
  if (line.words.length && line.words.some((w) => w.endMs > w.startMs)) {
    for (const w of line.words) {
      if (w.spaceBefore && chars.length) add(' ', w.startMs, w.startMs + 1);
      add(w.text, w.startMs, w.endMs, true);
    }
  }
  const clean = (s: string) => s.replace(/\s/g, '');
  if (!chars.length || clean(chars.map((c) => c.text).join('')) !== clean(line.text)) {
    chars.length = 0;
    add(line.text.trim(), line.timeMs, end);
  }
  return chars;
}

function span(chars: Glyph[]): Span {
  let a = 0,
    b = chars.length;
  while (a < b && !chars[a].text.trim()) a++;
  while (b > a && !chars[b - 1].text.trim()) b--;
  const letters = chars.slice(a, b);
  return {
    text: letters.map((c) => c.text).join(''),
    chars: letters,
    width: letters.reduce((sum, c) => sum + c.width, 0),
  };
}

// Keep spaces and Latin words together when a natural break fits near the middle.
function halves(chars: Glyph[]): [Glyph[], Glyph[]] {
  const width = span(chars).width;
  let at = chars.length,
    best = Infinity,
    sum = 0;
  for (let i = 1; i < chars.length; i++) {
    const prev = chars[i - 1].text,
      next = chars[i].text;
    sum += chars[i - 1].width;
    const inWord = /[\p{Script=Latin}\d]/u.test(prev) && /[\p{Script=Latin}\d]/u.test(next);
    const cost = Math.abs(width / 2 - sum) + (inWord ? 1.6 : 0) + (/^[，。！？、,.!?]/.test(next) ? 1 : 0);
    if (cost < best) {
      best = cost;
      at = i;
    }
  }
  return [chars.slice(0, at), chars.slice(at)];
}

// Keep time in graphemes. The CRT maps this cursor to the actual advances of
// the selected font, including mixed Latin/CJK words and ligatures.
function progress(part: Span, ms: number) {
  const n = part.chars.length;
  for (let i = 0; i < n; i++) {
    const c = part.chars[i];
    if (ms < c.start) return i / n;
    if (ms < c.end) {
      const t = (ms - c.start) / Math.max(1, c.end - c.start);
      return (i + t + .18 * t * (1 - t) * (2 * t - 1)) / n;
    }
  }
  return n ? 1 : 0;
}

export function signalScore(song: LumiereSongInput, settings: SignalOptions, reduced: boolean) {
  const cues: Cue[] = [];
  const lines = song.lines.filter((l) => l.text.trim());
  const font = (s: string) => lyricFontStack('"优设标题黑", "Microsoft YaHei", sans-serif', s, 'signal');
  function append(chars: Glyph[], start: number, end: number) {
    const all = span(chars);
    if (!all.text) return;
    const [left, right] = halves(all.chars);
    if (all.width > 16 && end - start > 1300 && right.length) {
      const mid = Math.max(start + 400, Math.min(end - 400, right[0].start));
      append(left, start, mid);
      append(right, mid, end);
      return;
    }
    const rows = [span(left), span(right)];
    const tiles = rows.flatMap((r) => halves(r.chars).map(span));
    cues.push({ start, end, tiles, rows, font: font(all.text) });
  }
  lines.forEach((l, i) => {
    const next = lines[i + 1]?.timeMs ?? Infinity;
    const end = Math.min(next, l.timeMs + (l.durationMs > 0 ? l.durationMs : 4000));
    if (end <= l.timeMs) return;
    if (l.songCard && l.translation) {
      // Split each credit across its own pair of CRTs. On the reverse side
      // the two rows reunite on the central screen.
      const title = span(glyphs(l, end));
      const reveal = Math.min(1600, (end - l.timeMs) * .55);
      const detail = span(glyphs({ ...l, timeMs: l.timeMs + reveal * .32, text: l.translation, words: [] }, l.timeMs + reveal));
      const rows = [title, detail];
      cues.push({ start: l.timeMs, end, rows, tiles: rows.flatMap(row => halves(row.chars).map(span)),
        font: font(l.text + l.translation) });
    } else append(glyphs(l, end), l.timeMs, end);
  });
  if (!cues.length) {
    const text = song.title.trim() || song.artist.trim() || 'ZILUX';
    const end = Math.max(1, song.durationMs);
    append(glyphs({ timeMs: 0, durationMs: end, text, translation: '', words: [] }, end), 0, Math.min(end, 1000));
  }

  // Deterministic per-song choices keep seeks, restarts and live output on the same side.
  let seed = 2166136261;
  for (const c of song.trackKey) seed = Math.imul(seed ^ c.charCodeAt(0), 16777619);
  const turns: number[] = [];
  for (let i = 1; !reduced && i < cues.length; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    if (seed / 4294967296 >= settings.chance / 100) continue;
    // Keep the original lead-in on long lines. Short lines can trigger a
    // turn too, without borrowing time from the previous camera move.
    const start = cues[i].start - Math.min(1380, (cues[i].start - cues[i - 1].start) / 2);
    if (turns.length && start < turns[turns.length - 1] + turnMs + settings.restMs) continue;
    turns.push(start);
  }
  // Leave the last syllable on screen right up to the cut. Blend it out
  // under the new text, shortening the overlap for rapid-fire lines.
  const cuts = cues.map((cue, i) => {
    const start = i ? cue.start : Math.min(cue.start, song.lyricOffsetMs);
    const gap = (cues[i + 1]?.start ?? Math.max(cue.end, song.durationMs)) - start;
    const strength = reduced ? 0 : Math.min(1, Math.max(0, (gap - 120) / 820));
    return { start, strength, enter: Math.min(410, gap * 0.34) };
  });
  // 换句撞击计划：与文闪一样，用歌曲 + 句子哈希预先决定是否触发与方向，
  // 因此暂停、拖动进度或重播时不会重新抽签。
  const impacts: SignalImpact[] = [];
  if (!reduced && settings.shakeChance > 0) {
    cues.forEach((cue, i) => {
      const hash = hashStageSeed(`${song.trackKey}|${i}|${cue.start}|${cue.end}|signal-impact`);
      if ((hash % 100000) / 100000 >= settings.shakeChance / 100) return;
      const span = Math.max(0, cue.end - cue.start);
      const at = Math.max(0, (cue.start - song.lyricOffsetMs + span * (settings.shakeAt / 100)) / 1000);
      impacts.push({ at, angle: (((hash >>> 8) % 360) * Math.PI) / 180 });
    });
    impacts.sort((a, b) => a.at - b.at);
  }
  // 屏幕故障样式计划：每次换句随机抽“同时切换 / 顺序逐个切换”，歌词屏
  // 各自独立抽样式；每个唱词起点再按概率单独换一次，像逐词接力。
  type SwitchEvent = { at: number; amp: number; enter: number; prev: boolean; seed: number; index: number };
  const screenEvents: SwitchEvent[][] = [[], [], [], [], []];
  if (!reduced) {
    cues.forEach((cue, i) => {
      const cut = cuts[i];
      const trans = cut.strength * settings.transition / 100;
      if (trans <= 0.001) return;
      const roll = (key: string) => (hashStageSeed(key) % 100000) / 100000;
      const mode: 'sync' | 'sweep' =
        settings.switchMode === 'mix'
          ? (hashStageSeed(`${song.trackKey}|signal-mode|${i}`) & 1) === 0
            ? 'sync'
            : 'sweep'
          : settings.switchMode;
      const order = [0, 1, 2, 3, 4];
      for (let k = order.length - 1; k > 0; k--) {
        const r = hashStageSeed(`${song.trackKey}|signal-order|${i}|${k}`) % (k + 1);
        [order[k], order[r]] = [order[r], order[k]];
      }
      // Word starts come from the original word timings carried on the glyphs.
      const starts: number[] = [];
      for (const tile of cue.tiles)
        for (const ch of tile.chars) if (ch.wordStart) starts.push(Math.round(ch.start));
      const wordTimes = [...new Set(starts)].sort((a, b) => a - b);
      for (let slot = 0; slot < 5; slot++) {
        const list = screenEvents[slot];
        const delay = mode === 'sweep' ? order.indexOf(slot) * settings.sweepGap : 0;
        const at = cut.start + delay;
        list.push({
          at,
          amp: trans,
          enter: cut.enter,
          prev: true,
          seed: hashStageSeed(`${song.trackKey}|signal-style|${i}|${slot}`),
          index: i,
        });
        let busyUntil = at + Math.max(380, cut.enter + 110);
        if (settings.wordSwitch <= 0) continue;
        for (const wt of wordTimes) {
          if (wt <= cut.start + 180 || wt >= cue.end - 240) continue;
          if (wt < busyUntil) continue;
          if (roll(`${song.trackKey}|signal-word|${i}|${slot}|${wt}`) >= settings.wordSwitch / 100) continue;
          const enter = Math.max(130, Math.min(300, cut.enter * 0.8));
          list.push({
            at: wt,
            amp: trans * 0.92,
            enter,
            prev: false,
            seed: hashStageSeed(`${song.trackKey}|signal-word-style|${i}|${slot}|${wt}`),
            index: i,
          });
          busyUntil = wt + Math.max(360, enter + 100);
        }
      }
    });
    for (const list of screenEvents) list.sort((a, b) => a.at - b.at);
  }
  return (position: number, energy: number, cover: CoverColors | null = null): SignalFrame => {
    const ms = position + song.lyricOffsetMs;
    let lo = 0,
      hi = cues.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (cues[mid].start <= ms) lo = mid + 1;
      else hi = mid;
    }
    const index = Math.max(0, lo - 1), cue = cues[index];
    // Resolve the camera separately: a single orbit may span many lyric cues.
    lo = 0;
    hi = turns.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (turns[mid] <= ms) lo = mid + 1;
      else hi = mid;
    }
    const since = lo ? ms - turns[lo - 1] : Infinity;
    const turning = since < turnMs;
    const cut = cuts[index];
    const enter = Math.min(1, Math.max(0, 1 - (ms - cut.start) / Math.max(1, cut.enter)));
    const transition = cut.strength * settings.transition / 100;
    // Two short signal breaks around the fastest part of the orbit. Use
    // playback time so seeking or pausing never re-triggers a burst.
    const peak = (lo % 2 === 1 ? 340 : 0) + 1100;
    const burst = (dt: number, width: number) => Math.max(0, 1 - (dt / width) ** 2) ** 2;
    const lens = turning
      ? burst(since - peak, 155) + .54 * burst(since - peak - 245, 82)
      : index % 3 === 1 ? .32 * cut.strength * burst(ms - cut.start - 46, 95) : 0;
    const screenFx: SignalScreenFx[] = [];
    for (let slot = 0; slot < 5; slot++) {
      const list = screenEvents[slot];
      let a = 0,
        b = list.length;
      while (a < b) {
        const mid = (a + b) >>> 1;
        if (list[mid].at <= ms) a = mid + 1;
        else b = mid;
      }
      const ev = a ? list[a - 1] : null;
      if (ev) {
        const phase = Math.max(0, 1 - (ms - ev.at) / Math.max(1, ev.enter));
        screenFx.push({ phase, amp: ev.amp, prev: ev.prev, seed: ev.seed, index: ev.index });
      } else {
        screenFx.push({
          phase: 0,
          amp: 0,
          prev: false,
          seed: hashStageSeed(`${song.trackKey}|signal-style|${index}|${slot}`),
          index,
        });
      }
    }
    return {
      cue,
      previous: index && enter && transition ? cues[index - 1] : null,
      index,
      face: (lo - Number(turning)) % 2,
      elapsed: turning ? since / 1000 : -1,
      progress: [...cue.tiles, ...cue.rows].map((p) => progress(p, ms)),
      phase: Math.min(1, Math.max(0, (ms - cue.start) / Math.max(1, cue.end - cue.start))),
      time: position / 1000,
      intro: reduced ? 2 : Math.max(0, position / 1080),
      energy,
      change: enter,
      glitch: reduced ? 0 : settings.glitch / 100,
      flicker: reduced ? 0 : settings.flicker / 100,
      cameraGlitch: reduced ? 0 : lens * settings.cameraGlitch / 100,
      turnFx: reduced ? 0 : settings.turnFx,
      turnStyles: reduced ? 0 : settings.turnStyles,
      turnMs: reduced ? 0 : settings.turnMs,
      transition,
      spotlights: settings.spotlights / 100,
      glow: settings.glow / 100,
      lightStyles: settings.lightStyles,
      lightRandom: settings.lightRandom,
      lightEvery: settings.lightEvery,
      lightGlide: settings.lightGlide / 100,
      lampFlow: settings.lampFlow / 100,
      lampFlowSpeed: settings.lampFlowSpeed / 100,
      audioPulse: settings.audioPulse / 100,
      lampSource: settings.lampSource,
      beamSource: settings.beamSource,
      styleSource: settings.styleSource,
      impacts: reduced ? [] : impacts,
      shakeElastic: settings.shakeElastic,
      shakeX: settings.shakeX,
      shakeY: settings.shakeY,
      shakeZ: settings.shakeZ,
      shakeDepth: settings.shakeDepth,
      shakeRollDeg: settings.shakeRollDeg,
      shakeAttack: settings.shakeAttack,
      shakeSwing: settings.shakeSwing,
      shakeAt: settings.shakeAt,
      shakeDamping: settings.shakeDamping,
      shakeSpeedDamp: settings.shakeSpeedDamp,
      shakeSpeedFrom: settings.shakeSpeedFrom,
      screenFx: reduced ? screenFx.map((fx) => ({ ...fx, phase: 0, amp: 0, prev: false })) : screenFx,
      invert: !settings.randomPalette && !settings.followCover && settings.invert,
      cover: !settings.randomPalette && settings.followCover ? cover : null,
      randomPalette: settings.randomPalette === true,
      trackKey: song.trackKey,
      backdrop: settings.backdrop >= 0 ? settings.backdrop : undefined,
      reduced,
    };
  };
}
