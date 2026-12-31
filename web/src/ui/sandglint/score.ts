import {
  createFlights,
  phraseAt,
  phraseSeed,
  planArrival,
  planPhrase,
  relaxArrivalTiming,
  sandLead,
  singingFront,
  type PhrasePose,
} from './arrival';
import { glyphEntranceSalt } from '../letterStage/layout';
import { sheet, type Camera } from './camera';
import type { Settings } from './settings';
import type { LumiereSongInput } from '../lyricStage';
import { lyricFontStack } from '../lyricFont';

type Line = LumiereSongInput['lines'][number];
type Token = { text: string; start: number; end: number; gap: boolean; ticks?: { start: number; end: number }[] };
type Cue = { songCard?: boolean; tokens: Token[]; start: number; end: number; index: number; color: number };
type Upload = { row: number; width: number; data: Uint8Array };
export type CueFocus = {
  index: number;
  start: number;
  end: number;
  first: number;
  last: number;
  progress: number;
  x: number;
  y: number;
};
export type Lettering = {
  count: number;
  words: Float32Array;
  times: Float32Array;
  spans: Float32Array;
  vortices: Float32Array;
  vortexCount: number;
  uploads: Upload[];
  flights: ReturnType<typeof createFlights>['flights'];
};
const cell = 96,
  rowHeight = 256,
  atlasWidth = 1280,
  atlasPad = 64,
  atlasBaseline = 192,
  sdfRange = 64,
  capacity = 24;
const family =
  '"Segoe UI Variable Display","Zilux2 Sans SC","PingFang SC","Microsoft YaHei UI","Noto Sans CJK SC",sans-serif';
const segmenter =
  typeof Intl.Segmenter === 'function' ? new Intl.Segmenter('zh', { granularity: 'word' }) : undefined;
const units = (s: string) => Array.from(s).reduce((sum, c) => sum + (/^[\x00-\x7F]$/.test(c) ? 0.53 : 1), 0);

// A sung word swells gently while its own voice is sounding, then eases back to
// its resting size after the last syllable. Driven by clock so seeking stays exact.
const SING_GROW = 0.06,
  SING_RISE = 0.28,
  SING_FALL = 1.05;
function singingScale(clock: number, start: number, end: number) {
  if (clock <= start) return 1;
  // Quick but soft attack: reaches full emphasis early in the word.
  const up = 1 - Math.pow(1 - Math.min(1, (clock - start) / SING_RISE), 3);
  // Slow release after the word has been sung: zero slope at both ends.
  const downT = Math.min(1, Math.max(0, (clock - end) / SING_FALL));
  const down = 1 - downT * downT * (3 - 2 * downT);
  return 1 + SING_GROW * up * down;
}

// Match the typography to the language, keeping the timestamps of each sung syllable.
function tokensOf(line: Line, end: number) {
  const text = line.text.trim();
  const timed = line.words?.filter((w) => w.text.trim() && w.endMs > w.startMs) ?? [];
  const ticks: { start: number; end: number }[] = [];
  if (
    timed
      .map((w) => w.text)
      .join('')
      .replace(/\s/g, '') === text.replace(/\s/g, '')
  ) {
    // Keep multi-character word boundaries supplied by the vocalist's timing track.
    if (
      timed.length > 1 &&
      timed.some((w) => Array.from(w.text.trim()).length > 1) &&
      timed.every((w) => units(w.text.trim()) <= 9 && w.startMs >= line.timeMs && w.startMs < end)
    ) {
      let cursor = 0;
      return timed.map((w) => {
        const token = w.text.trim();
        const at = text.indexOf(token, cursor);
        const gap = !!w.spaceBefore || at > cursor || /^\s/.test(w.text);
        if (at >= 0) cursor = at + token.length;
        return { text: token, gap, start: w.startMs / 1000, end: w.endMs / 1000 };
      });
    }
    for (const w of timed) {
      const count = Array.from(w.text.replace(/\s/g, '')).length;
      for (let i = 0; i < count; i++)
        ticks.push({
          start: w.startMs + ((w.endMs - w.startMs) * i) / count,
          end: w.startMs + ((w.endMs - w.startMs) * (i + 1)) / count,
        });
    }
  }
  const parts: { text: string; gap: boolean }[] = [];
  let gap = false;
  for (const { segment, isWordLike } of segmenter?.segment(text) ??
    Array.from(text, (segment) => ({ segment, isWordLike: true }))) {
    if (!segment.trim()) {
      gap = true;
      continue;
    }
    const last = parts.at(-1);
    if (
      last &&
      !gap &&
      (!isWordLike || (units(last.text) < 2 && units(last.text) + units(segment) <= 3)) &&
      units(last.text + segment) <= 10
    ) {
      last.text += segment;
    } else {
      const chars = Array.from(segment);
      while (chars.length) parts.push({ text: chars.splice(0, 12).join(''), gap });
    }
    gap = false;
  }
  const total = Array.from(text.replace(/\s/g, '')).length;
  let index = 0;
  return parts.map((part, i) => {
    const from = index;
    index += Array.from(part.text).length;
    const start = ticks[from]?.start ?? line.timeMs + ((end - line.timeMs) * 0.78 * from) / total;
    const stop =
      ticks[index - 1]?.end ??
      (i === parts.length - 1 ? end : line.timeMs + ((end - line.timeMs) * 0.78 * index) / total);
    return {
      ...part,
      start: Math.max(line.timeMs, start) / 1000,
      end: Math.max(start, stop) / 1000,
      ticks: ticks.slice(from, index),
    };
  });
}

export function compileScore(lines: readonly Line[], first: number, title: string) {
  const cues: Cue[] = [];
  let color = 0;
  function push(tokens: Token[], songCard = false) {
    if (!tokens.length) return;
    const start = tokens[0].start,
      end = Math.max(...tokens.map((t) => t.end));
    cues.push({ start, end, tokens, index: cues.length, color, songCard });
    color += tokens.length;
  }
  for (let i = first; i < lines.length; i++) {
    const line = lines[i];
    if (!line.text.trim()) continue;
    const end = Math.min(
      lines[i + 1]?.timeMs ?? Infinity,
      line.timeMs + (line.durationMs || (lines[i + 1]?.timeMs ?? line.timeMs + 5200) - line.timeMs),
    );
    if (end <= line.timeMs) continue;
    let group: Token[] = [];
    let span = 0;
    const tokens = tokensOf(line, end);
    for (const t of tokens) {
      if (group.length >= 7 || span + units(t.text) > 20) {
        push(group);
        group = [];
        span = 0;
      }
      group.push(t);
      span += units(t.text);
    }
    // Keep the last group legible until the first lyric takes its place.
    if (line.songCard) for (const token of group) token.end = end / 1000;
    push(group, line.songCard);
  }
  if (!cues.length && title) {
    const text = Array.from(title.trim()).slice(0, 26).join('');
    const tokens = tokensOf({ text, timeMs: 0, durationMs: 0, words: [], translation: '' }, 1);
    for (const t of tokens) t.end = 1e7;
    push(tokens);
  }
  return cues;
}

// Two distance sweeps produce the same .5 contour used by the shader's font sampler.
// Work only on the occupied portion of one atlas row, once per new word.
function raster(ctx: CanvasRenderingContext2D, text: string, extent: number, row: number): Upload {
  const width = Math.min(atlasWidth, 4 * Math.ceil((extent * cell + 2 * atlasPad) / 4));
  ctx.clearRect(0, 0, width, rowHeight);
  ctx.fillText(text, atlasPad, atlasBaseline, extent * cell);
  const pixels = ctx.getImageData(0, 0, width, rowHeight).data;
  const n = width * rowHeight;
  const dist = new Float32Array(n).fill(sdfRange);
  const mask = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const a = pixels[i * 4 + 3] / 255;
    mask[i] = a > 0.5 ? 1 : 0;
    dist[i] = a > 0 && a < 1 ? Math.abs(0.5 - a) : sdfRange;
  }
  for (const step of [1, -1]) {
    for (let i = step > 0 ? width + 1 : n - width - 2; i >= width + 1 && i < n - width - 1; i += step) {
      const h = i - step,
        v = i - width * step;
      dist[i] = Math.min(
        dist[i],
        mask[i] === mask[h] ? dist[h] + 1 : 0.5,
        mask[i] === mask[v] ? dist[v] + 1 : 0.5,
        mask[i] === mask[v - 1] ? dist[v - 1] + 1.414 : 0.707,
        mask[i] === mask[v + 1] ? dist[v + 1] + 1.414 : 0.707,
      );
    }
  }
  for (let i = 0; i < n; i++)
    mask[i] = Math.max(0, Math.min(255, Math.round(127.5 + ((mask[i] ? -1 : 1) * dist[i] * 255) / cell)));
  return { row, width, data: mask };
}

// Same projection and alternating rotation as wordSwirl, evaluated once on the CPU.
function vortex(camera: Camera, x: number, y: number, width: number, release: number, index: number) {
  const [a, b] = sheet(camera, x, y),
    [c, d] = sheet(camera, x + width, y);
  const u = (a + c) * 0.5 - 0.24,
    v = (b + d) * 0.5 + 0.55;
  return [
    u * 0.83682 + v * 0.54745,
    -u * 0.54686 + v * 0.83723,
    (0.5 * Math.hypot(a - c, b - d) + 0.05) * (index % 2 ? -1 : 1),
    release + 0.6,
  ];
}

type Placement = {
  ink?: Upload;
  parts: ReturnType<typeof planArrival>;
  token: Token;
  rect: number[];
  drawRect: number[];
  times: number[];
  swirl?: number[];
  turn: number;
  row: number;
  rowCenter: number;
  gapBefore: number;
  shift: number;
  font: string;
  enterEnd: number;
  spanLeft: number;
  spanInv: number;
  phrase?: PhrasePose;
};
type Block = { words: Placement[]; plan: ReturnType<typeof planPhrase>; pivotX: number; pivotY: number };
function layout(ctx: CanvasRenderingContext2D, cue: Cue, aspect: number, s: Settings) {
  const { tokens, index, color } = cue;
  const text = tokens.map((t) => t.text).join('');
  const seed = phraseSeed(text, cue.start);
  const fallback = [
    family,
    'Georgia,"Songti SC","Noto Serif CJK SC",SimSun,serif',
    '"Arial Rounded MT Bold","YouYuan",sans-serif',
    'KaiTi,"Kaiti SC",serif',
  ][s.font];
  const font = s.weight + ' 69px ' + lyricFontStack(fallback, text, 'sandglint');
  ctx.letterSpacing = s.tracking * 0.69 + 'px';
  ctx.font = font;
  const widths = tokens.map((t) => Math.min(10, ctx.measureText(t.text).width / cell));
  // Avoid inserting a visible gap at every timing boundary inside CJK phrases.
  const gap = (i: number) => (tokens[i].gap ? 0.215 : 0.012) * s.spacing * 0.01;
  const length = (a: number, b: number) => {
    let sum = 0;
    for (let i = a; i < b; i++) sum += widths[i] + (i === a ? 0 : gap(i));
    return sum;
  };
  const maxWidth = (cue.songCard ? Math.min(1.42, s.width * .02) : s.width * .02) * aspect;
  const desired = s.size * 0.0036;
  let split = tokens.length;
  if (length(0, split) * desired > maxWidth) {
    let best = Infinity;
    for (let i = 1; i < tokens.length; i++) {
      const cost = Math.max(length(0, i), length(i, tokens.length));
      if (cost < best) {
        best = cost;
        split = i;
      }
    }
  }
  const top = length(0, split),
    bottom = length(split, tokens.length);
  const size = Math.min(
    desired,
    1.42 / (0.8 + (bottom ? s.rows * 0.01 : 0)),
    maxWidth / Math.max(top, bottom, 0.1),
  );
  const row = s.rows * 0.01 * size;
  const boxH = (bottom ? row : 0) + size * 0.8;
  const xSlot = [0, -1, 1, 0, 1, -1, 1, -1, 0][index % 9];
  const ySlot = [0.22, -0.45, 0.68, -0.3, 0.32, 0.78, -0.55, 0.2, 0.76][index % 9];
  const x = cue.songCard ? 0 : [xSlot, 0, -1, 1][s.placement] * Math.max(0, aspect * 0.89 - size * Math.max(top, bottom) * 0.5);
  const limit = 0.87 - boxH * 0.5;
  const y = cue.songCard ? 0 : Math.max(
    -limit,
    Math.min(limit, 1 - s.height * 0.02 + (s.placement === 0 ? ySlot * Math.max(0.12, 0.68 - boxH * 0.5) : 0)),
  );
  let left = x - 0.5 * top * size;
  let baseline = y + (bottom ? 0.5 * row : 0) - 0.28 * size;
  let glyphOrdinal = 0;
  const words = tokens.map((token, i): Placement => {
    const rowIndex = i < split ? 0 : 1;
    const gapBefore = i === 0 || i === split ? 0 : gap(i) * size;
    if (i === split) {
      left = x - 0.5 * bottom * size;
      baseline -= row;
    } else if (i > 0) left += gap(i) * size;
    const rect = [left, baseline, size, widths[i]];
    // A long held vowel is never dissolved early. Fast runs get a short reading hold.
    const release = s.release ? cue.end : Math.max(token.end, Math.min(cue.end, token.start + s.hold * 0.001));
    const start = Math.max(0, token.start);
    const parts = planArrival(ctx, token.text, widths[i], seed, glyphEntranceSalt(cue.index, glyphOrdinal), s, {
      start: token.start,
      end: token.end,
      ticks: token.ticks,
    });
    glyphOrdinal += parts.length;
    const enterEnd = Math.max(start, ...parts.map((part) => part.enterEnd));
    const times = [start, release, (color + i) % 5, enterEnd - start];
    left += widths[i] * size;
    return {
      token,
      parts,
      rect,
      drawRect: rect.slice(),
      times,
      turn: i,
      row: rowIndex,
      rowCenter: x,
      gapBefore,
      shift: 0,
      font,
      enterEnd,
      spanLeft: 0,
      spanInv: 1,
    };
  });
  const rectLeft = Math.min(...words.map((word) => word.rect[0]));
  const rectRight = Math.max(...words.map((word) => word.rect[0] + word.rect[2] * word.rect[3]));
  const spanInv = 1 / Math.max(0.001, rectRight - rectLeft);
  for (const word of words) {
    word.spanLeft = rectLeft;
    word.spanInv = spanInv;
  }
  let entranceCursor = -Infinity;
  const lead = sandLead(s);
  for (const word of words) {
    if (!lead) entranceCursor = relaxArrivalTiming(word.parts, entranceCursor);
    word.enterEnd = Math.max(word.times[0], ...word.parts.map((part) => part.enterEnd));
    if (lead) {
      const hold = s.release ? 0.19 : Math.min(0.19, s.hold * 0.001);
      word.times[1] = Math.max(word.times[1], word.enterEnd + hold);
    }
  }
  if (lead && s.release) {
    // Rapid final syllables may still be gathering at the cue boundary.
    // Keep the entire line on one release clock, including the pigment drop.
    const end = Math.max(...words.map((word) => word.times[1]));
    for (const word of words) word.times[1] = end;
  }
  const pivotX = (rectLeft + rectRight) * 0.5;
  const pivotY =
    (Math.min(...words.map((word) => word.rect[1] - word.rect[2] * 0.04)) +
      Math.max(...words.map((word) => word.rect[1] + word.rect[2] * 1.27))) *
    0.5;
  const plan = planPhrase(phraseSeed(text + ':sentence', cue.start), s.sentenceTilt);
  if (lead) {
    // Keep the arriving grains near the projected ink on the fluid sheet.
    plan.dx *= .15;
    plan.dy *= .23;
    plan.kick *= .32;
  }
  return { words, plan, pivotX, pivotY };
}
export function createLettering() {
  const canvas = document.createElement('canvas');
  canvas.width = atlasWidth;
  canvas.height = rowHeight;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  const { flights, add } = createFlights();
  const frame: Lettering = {
    flights,
    words: new Float32Array(capacity * 4),
    times: new Float32Array(capacity * 4),
    spans: new Float32Array(capacity * 2),
    vortices: new Float32Array(96 * 4),
    vortexCount: 0,
    count: 0,
    uploads: [],
  };
  const rows: Placement[] = [];
  const cache = new Map<Cue, Block>();
  function clear() {
    rows.length = 0;
    cache.clear();
  }
  function blockFor(cue: Cue, aspect: number, s: Settings) {
    let block = cache.get(cue);
    if (!block) {
      block = layout(ctx, cue, aspect, s);
      cache.set(cue, block);
    }
    return block;
  }
  // The camera director reads the same laid-out blocks the shader draws from, so its
  // anchor follows the glyphs' real positions (including the active row layout).
  function focus(score: Cue[], clock: number, aspect: number, s: Settings): { current: CueFocus | null; next: CueFocus | null } | null {
    if (!s.showLyrics || !score.length) return null;
    let current: Cue | undefined;
    let next: Cue | undefined;
    for (const cue of score) {
      if (cue.start > clock) {
        next = cue;
        break;
      }
      current = cue;
    }
    const describe = (cue: Cue): CueFocus => {
      const block = blockFor(cue, aspect, s);
      const words = block.words;
      let first = Infinity;
      let last = -Infinity;
      let nearest = Infinity;
      for (const word of words) {
        const startTime = word.times[0];
        if (startTime < first) first = startTime;
        if (startTime > last) last = startTime;
        const distance = clock - startTime;
        const squared = distance * distance;
        if (squared < nearest) nearest = squared;
      }
      // Same Gaussian kernel as the overlap camera: the target glides along the line as
      // its characters are sung, and rests on the last one through an instrumental tail.
      const sigma = Math.max(0.55, (last - first) * 0.22);
      const falloff = 2 * sigma * sigma;
      let weight = 0;
      let x = 0;
      let y = 0;
      for (const word of words) {
        const distance = clock - word.times[0];
        const sample = Math.exp(-(distance * distance - nearest) / falloff);
        const [left, base, size, widthUnits] = word.rect;
        weight += sample;
        x += (left + (left + size * widthUnits)) * 0.5 * sample;
        y += (base + size * 0.28) * sample;
      }
      const span = last - first;
      const progress = span > 0.001 ? Math.min(1, Math.max(0, (clock - first) / span)) : clock >= last ? 1 : 0;
      return {
        index: cue.index,
        start: cue.start,
        end: cue.end,
        first,
        last,
        progress,
        x: x / weight,
        y: y / weight,
      };
    };
    return { current: current ? describe(current) : null, next: next ? describe(next) : null };
  }
  function sample(
    score: Cue[],
    clock: number,
    aspect: number,
    s: Settings,
    view: Camera,
    glyphView?: Camera,
  ) {
    const visible: Placement[] = [];
    const swirls: number[][] = [];
    // Flakes can be 9 seconds old, and each swirl acts for 1.8 seconds.
    // Keep whole seconds so expiring an old event never changes its bucket's selection.
    const oldest = Math.floor(clock - 9 - 1.8);
    const lead = sandLead(s);
    for (const cue of s.showLyrics ? score : []) {
      if (cue.start > clock + lead) break;
      if (cue.end + 0.6 < oldest) {
        cache.delete(cue);
        continue;
      }
      const block = blockFor(cue, aspect, s);
      const words = block.words;
      // Scale each sung word about its own centre, then lay its row out again so
      // neighbours make room smoothly instead of colliding. The baseline stays put.
      for (let rowIndex = 0; rowIndex < 2; rowIndex++) {
        let total = 0;
        let present = 0;
        for (const word of words) {
          if (word.row !== rowIndex) continue;
          const scale = singingScale(clock, word.times[0], word.token.end);
          total += word.gapBefore + word.rect[3] * word.rect[2] * scale;
          present++;
        }
        if (!present) continue;
        let cursor = words.find((word) => word.row === rowIndex)!.rowCenter - total * 0.5;
        for (const word of words) {
          if (word.row !== rowIndex) continue;
          const scale = singingScale(clock, word.times[0], word.token.end);
          const [, baseTop, baseSize, widthUnits] = word.rect;
          cursor += word.gapBefore;
          const width = baseSize * widthUnits * scale;
          word.drawRect[0] = cursor;
          // raster() draws the glyph with its font baseline at 75% of the atlas row.
          word.drawRect[1] = baseTop + baseSize * 0.75 * (1 - scale);
          word.drawRect[2] = baseSize * scale;
          word.drawRect[3] = widthUnits;
          cursor += width;
        }
      }
      // At a fixed alignment, float the departing phrase out of the next phrase's way.
      // Both the visible glyph and the pigment pass use this same moving baseline.
      const next = score[cue.index + 1];
      let shift = 0;
      if (s.placement && next) {
        const travel = Math.min(1.05, 0.9, (next.start - cue.start) * 0.5);
        const t = Math.min(1, Math.max(0, (clock - next.start + travel) / Math.max(0.01, travel)));
        const height = words[0].rect[1] - words[words.length - 1].rect[1] + words[0].rect[2];
        shift = (s.height < 40 ? -1 : 1) * height * t * t * (6 - t * (8 - 3 * t));
      }
      const sentenceDuration = s.sentenceTime * 0.001;
      const elapsed = clock - cue.start + lead;
      const phrase =
        s.sentence && elapsed >= 0
          ? phraseAt(block.plan, elapsed, sentenceDuration, block.pivotX, block.pivotY + shift)
          : undefined;
      for (const word of words) {
        word.shift = shift;
        word.phrase = phrase;
        if (clock >= word.times[0] - lead && clock < word.times[1] + s.dissolve * 0.001) visible.push(word);
        if (s.swirl && clock >= word.times[1] + 0.6 && word.times[1] + 0.6 >= oldest) {
          const [x, y, size, width] = word.drawRect;
          // Follow mode: the sheet mapping of the lyric layer is fixed by the
          // reference camera, so the vortex stays glued to the word as the camera moves.
          word.swirl ??= vortex(
            glyphView ?? view,
            x,
            Math.max(-1, Math.min(1, y + shift + size * 0.3)),
            width * size,
            word.times[1],
            word.turn,
          );
          swirls.push(word.swirl);
        }
      }
    }
    swirls.sort((a, b) => a[3] - b[3]);
    // At most 12 buckets of 8 events. Dense lyrics cannot evict a living flake's history.
    frame.vortexCount = 0;
    let second = -Infinity,
      inSecond = 0;
    for (const v of swirls) {
      if (Math.floor(v[3]) !== second) {
        second = Math.floor(v[3]);
        inSecond = 0;
      }
      if (inSecond++ < 8) frame.vortices.set(v, frame.vortexCount++ * 4);
    }
    flights.count = flights.mask = 0;
    flights.gathering = 0;
    frame.uploads.length = 0;
    frame.count = Math.min(visible.length, capacity);
    rows.length = frame.count;
    for (let i = 0; i < frame.count; i++) {
      const word = visible[visible.length - frame.count + i];
      frame.words.set(word.drawRect, i * 4);
      frame.words[i * 4 + 1] += word.shift;
      if (clock < word.enterEnd || word.phrase)
        add(
          i,
          word.parts,
          { rect: word.drawRect, shift: word.shift },
          clock,
          s.motion * 0.01,
          s.elastic * 0.01,
          s.elasticSoft * 0.01,
          word.phrase,
        );
      word.times[3] = singingFront(word.parts, clock, word.rect[3]);
      frame.times.set(word.times, i * 4);
      if (rows[i] === word) continue;
      rows[i] = word;
      frame.spans[i * 2] = word.spanLeft;
      frame.spans[i * 2 + 1] = word.spanInv;
      ctx.font = word.font;
      word.ink ??= raster(ctx, word.token.text, word.rect[3], i);
      frame.uploads.push({ ...word.ink, row: i });
    }
    return frame;
  }
  return { sample, clear, focus };
}
