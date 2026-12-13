import { compose, firstEdition } from './candyEdition';
import { phrase } from './candyPhrasing';
import { baseline, emphasis } from './candyDesign';
import { lyricFontStack } from './lyricFont';
import { surface, cream } from './candyArt';
import { wordCues, split } from './candyScore';

function candyType(text: string, font: string, colors: string[], flavor: number) {
  const size = 192;
  const type = (/^[\x00-\x7f]+$/.test(text) ? '900 ' : '500 ') + size + 'px ' + font;
  const probe = surface(1);
  probe.font = type;
  const w = Math.max(42, probe.measureText(text).width);
  const c = surface(Math.min(3072, w + 112), size + 132);
  c.scale(c.canvas.width / (w + 112), 1);
  c.translate((w + 112) / 2, (size + 132) / 2 - 6);
  c.textAlign = 'center';
  c.textBaseline = 'alphabetic';
  c.font = type;
  c.lineJoin = 'round';
  const m = c.measureText(text);
  const y = /[a-zA-Z0-9]/.test(text)
    ? size * 0.34
    : /[\p{P}]/u.test(text)
      ? size * 0.36
      : (m.actualBoundingBoxAscent - m.actualBoundingBoxDescent) / 2;
  const stroke = (color: string | CanvasGradient, width: number, dy = 0, dx = 0) => {
    c.lineWidth = width;
    c.strokeStyle = color;
    c.strokeText(text, dx, y + dy);
  };

  const [, base, fruit, milk, , shade, syrup, jelly, ink] = colors;
  const gradient = (...stops: string[]) => {
    const fill = c.createLinearGradient(-28, -size * 0.48, 16, size * 0.51);
    stops.forEach((v, j) => fill.addColorStop(j / (stops.length - 1), v));
    return fill;
  };
  const shell = flavor === 1 ? jelly : syrup;
  // A cross section of the type, from the cast shadow up to the glaze.
  c.shadowBlur = 11;
  c.shadowColor = ink + '70';
  c.shadowOffsetY = 9;
  stroke(ink, 32, 20, 11);
  c.shadowColor = 'transparent';
  const side = gradient(shade, shell, shade, ink);
  for (let d = 18; d > 0; d -= 3) stroke(side, 30, d, d * 0.56);
  stroke(flavor === 1 ? milk : base, 29, 11, 6);
  stroke(shell, 29, 7, 4);
  stroke(cream, 29);
  stroke(gradient(shade, ink, shade), 18, 1);
  stroke(shell, 11, 2, 1);
  const light = flavor === 0;
  const glaze = light
    ? gradient('#ffffff', '#ffffff', cream, fruit)
    : gradient('#ffffff', flavor === 1 ? milk : base, shell, shell);
  stroke(light ? '#ffffff' : cream, 4, -1.5, -1);
  stroke(glaze, 2);
  c.fillStyle = glaze;
  c.fillText(text, 0, y);
  c.globalCompositeOperation = 'source-atop';
  const shine = c.createLinearGradient(0, -92, 0, 58);
  shine.addColorStop(0, '#ffffff00');
  shine.addColorStop(0.26, '#ffffff68');
  shine.addColorStop(0.28, '#ffffff00');
  c.fillStyle = shine;
  c.fillRect(-w / 2 - 40, -98, w + 80, 150);
  return { image: c.canvas, w: w / size, h: c.canvas.height / size, pad: 112 / size };
}

export function typeset(
  line: Parameters<typeof wordCues>[0],
  width: number,
  index: number,
  colors: string[],
  mode: number,
  keywords: string,
  title: string,
  stop: number,
  expressive: boolean,
  reveal = 0,
) {
  const font = lyricFontStack(
    '"Arial Black","华康方圆体W7","Microsoft YaHei","Yu Gothic","Zilux2 Sans SC",sans-serif',
    line.text,
    'candy',
  );
  let word = -1,
    previous = -Infinity;
  const cues = wordCues(line),
    marks = phrase(cues, keywords, title, stop);
  const tokens = cues.map((item, k) => {
    if (item.onset !== previous) {
      word++;
      previous = item.onset;
    }
    const mark = marks[k];
    const flavor =
      expressive && mark.repeat
        ? [1, 0, 2][mark.repeat.beat % 3]
        : expressive && mark.key
          ? 2
          : [2, 0, 1, 0, 0, 2][(word + index) % 6];
    const type = candyType(item.text, font, colors, flavor);
    const scale = mode >= 12 ? 1 : k === 0 ? 1.16 : 1 + 0.085 * Math.cos(k * 2.2 + index);
    return { ...item, ...type, flavor, mark, word, scale, space: item.gap ? 0.35 : 0.125, span: type.w * scale };
  });
  const custom = mode >= 12;
  if (custom)
    for (const g of tokens) {
      g.scale = emphasis(mode, g.word, word);
      g.span = g.w * g.scale;
      if ([13, 19, 21].includes(mode) && g.time === g.onset) g.space += 0.18;
    }
  if (expressive)
    for (const g of tokens) {
      if (g.mark.repeat) {
        const rep = g.mark.repeat;
        g.scale *= 0.89 + (0.22 * rep.beat) / Math.max(1, rep.count - 1);
      } else if (g.mark.key) g.scale = Math.min(1.38, g.scale * 1.16);
      if (g.mark.key || g.mark.repeat || g.mark.held) g.space += g.mark.key ? 0.16 : 0.1;
      g.span = g.w * g.scale;
    }
  // Wrap and mark whole words first. Split the ink only after its place on
  // the page is fixed, so switching reveal styles never reflows a line.
  const original = tokens.slice();
  function revealInk(page: ReturnType<typeof compose>) {
    // Decide once per source cue, including its punctuation. Keep the
    // mark and onset shared for emphasis, backing plates and camera focus.
    const pieces = original.map((g) => (reveal === 1 ? [g.text] : split(g.text)));
    const timing: { step: number; time: number }[] = [];
    for (let start = 0; start < original.length; ) {
      const first = original[start];
      let end = start,
        total = 0,
        latin = false;
      while (end < original.length && original[end].onset === first.onset) {
        total += pieces[end].length;
        latin ||= pieces[end].length > 1 && /[\p{Script=Latin}\p{N}]/u.test(original[end].text);
        end++;
      }
      const pick = (index + first.word * 2) % 3;
      const cascade = total > 1 && (reveal === 2 || (reveal === 0 && (latin ? pick !== 1 : pick === 2)));
      const until = Math.min(stop, original[end]?.onset ?? Infinity, first.mark.end);
      const step = cascade
        ? Math.min(84, (Math.max(0, until - first.onset) * 0.61) / (total - 1), 540 / (total - 1))
        : 0;
      let offset = 0;
      for (let j = start; j < end; j++) {
        timing.push({ step, time: first.onset + offset * step });
        offset += pieces[j].length;
      }
      start = end;
    }
    const glyphs = page.glyphs.flatMap((g, k) => {
      const token = original[k],
        parts = pieces[k];
      const { step, time } = timing[k];
      if (!step) return [{ ...g, letter: false }];
      if (parts.length === 1) return [{ ...g, time, letter: true }];
      const ink = parts.map((ch) => candyType(ch, font, colors, token.flavor));
      const gap = 0.062;
      const scale = g.advance / (ink.reduce((sum, t) => sum + t.w, 0) + gap * (ink.length - 1));
      let pen = -0.5 * g.advance;
      return ink.map((t, j) => {
        const advance = t.w * scale;
        const d = pen + advance * 0.5;
        pen += advance + gap * scale;
        return {
          ...g,
          letter: true,
          time: time + step * j,
          text: parts[j],
          image: t.image,
          advance,
          w: (t.w + t.pad) * scale,
          x: g.x + d * Math.cos(g.rot),
          y: g.y + d * Math.sin(g.rot),
        };
      });
    });
    return { ...page, glyphs };
  }
  if (mode >= firstEdition && tokens.length) return revealInk(compose(tokens, mode, width, !!line.translation));
  const rows: (typeof tokens)[] = [];
  let rest = tokens.reduce((sum, g) => sum + g.span + g.space, 0);
  const max = width > 1300 ? [7.4, 8.7, 6.5, 5.4, 7.2, 9][index % 6] : width > 800 ? 5.9 : 4.5;
  const stacked = [14, 17, 18, 19, 21].includes(mode) && word > 0 && rest >= 4.6;
  const curved = [12, 16, 22, 23].includes(mode);
  const count = Math.min(
    width < 900 ? 4 : 3,
    Math.max(stacked ? 2 : 1, Math.ceil(rest / (curved && width > 1300 ? 9.7 : max))),
  );
  for (let r = 0; r < count && tokens.length; r++) {
    const target = rest / (count - r);
    let taken = 0;
    const row: typeof tokens = [];
    while (tokens.length) {
      const g = tokens[0],
        step = g.space + g.span;
      // Prefer whole words at a line break. A very long timed phrase can still wrap.
      const previous = row.at(-1);
      const boundary = previous?.onset !== g.onset;
      let wordWidth = step;
      if (boundary)
        for (let n = 1; n < tokens.length && tokens[n].onset === g.onset; n++)
          wordWidth += tokens[n].space + tokens[n].span;
      if (
        r < count - 1 &&
        row.length &&
        (boundary ? taken + wordWidth * 0.5 > target : taken > target * 1.25) &&
        !/^[。，！？」、!?.,]/.test(g.text)
      )
        break;
      row.push(tokens.shift()!);
      taken += step;
    }
    rest -= taken;
    rows.push(row);
  }
  const spans = rows.map((row) => row.reduce((s, g) => s + g.space + g.span, 0) - row[0].space);
  const rowHeight =
    expressive && rows.some((row) => row.some((g) => g.mark.repeat || g.mark.key))
      ? 1.63
      : custom
        ? [13, 15, 17, 18, 19].includes(mode)
          ? 1.64
          : 1.4
        : 1.26;
  const em = Math.min(
    rows.length === 1 ? 346 : 259,
    (line.translation ? 510 : 570) / (rows.length * rowHeight),
    (width * (width < 900 ? 0.8 : 0.724)) / (Math.max(...spans) + 0.52),
  );
  const glyphs = rows.flatMap((row, r) => {
    const slope = [0.116, 0.12, -0.053, 0.15, -0.123, 0.075, -0.08, 0, 0.038, 0.12, -0.152, 0.064][index % 12];
    const shift =
      (custom ? ([13, 17, 19, 21].includes(mode) ? 1.12 : 0.14) : 1) *
      ((rows.length === 1 ? 0.16 : r % 2 === 0 ? -1 : 1) *
        (mode === 17 ? 1 : mode === 13 || index % 3 === 1 ? -1 : 1) *
        Math.min(width * 0.125, (width * 0.784 - spans[r] * em) / 2));
    let cursor = -spans[r] / 2;
    return row.map((g, k) => {
      if (k) cursor += g.space;
      const x = (cursor + g.span / 2) * em + shift;
      cursor += g.span;
      const bow =
        index % 4 === 1 && rows.length === 1
          ? 0.25 * Math.cos((x * 6) / width)
          : index % 3 === 2
            ? 0.085 - 0.42 * Math.pow((2 * x) / width, 2)
            : 0;
      const pattern = baseline(mode, r, rows.length, ((x - shift) * 2) / (spans[r] * em), g.word, spans[r]);
      const y = custom
        ? (line.translation ? 46 : 0) + (rowHeight * ((rows.length - 1) / 2 - r) + pattern.y) * em
        : (line.translation ? 46 : 0) +
          (rowHeight * ((rows.length - 1) / 2 - r) +
            bow +
            0.048 * Math.sin(k * 4 + r) +
            0.085 * Math.sin(g.word * 2.7 + index)) *
            em +
          slope * x;
      return {
        row: r,
        text: g.text,
        mark: g.mark,
        advance: g.span * em,
        word: g.word,
        depth:
          (custom ? pattern.depth : 0) +
          (custom ? 49 : 88) * Math.sin(g.word * 2.31 + index * 1.21 + 0.5) +
          52 * ((rows.length - 1) / 2 - r),
        image: g.image,
        time: g.time,
        onset: g.onset,
        end: g.end,
        x,
        y:
          y +
          (expressive && g.mark.repeat
            ? (g.mark.repeat.beat % 2 ? 1 : -1) * em * (rows.length > 1 ? 0.065 : 0.145)
            : 0),
        rot: custom ? pattern.angle : slope + Math.sin(k * 2 + r + index) * 0.033,
        w: (g.w + g.pad) * g.scale * em,
        h: g.h * g.scale * em,
      };
    });
  });
  const bottom = Math.min(...glyphs.map((g) => g.y - g.h * 0.332));
  return revealInk({ glyphs, bottom, em });
}

// An outline taken from the actual lyric, cropped by the edge of the frame.
export function outline(text: string) {
  const value = Array.from(text.trim()).slice(0, 26).join('');
  const c = surface(1);
  c.font = '900 174px ' + lyricFontStack('"Arial Black","Microsoft YaHei",sans-serif', value, 'candy');
  const w = c.measureText(value).width + 48;
  const ctx = surface(Math.min(3072, w), 264);
  ctx.scale(ctx.canvas.width / w, 1);
  ctx.font = c.font;
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  ctx.strokeStyle = cream;
  ctx.lineWidth = 3.1;
  ctx.strokeText(value, 24, 139);
  return { image: ctx.canvas, ratio: w / 264 };
}

export function subtitle(text: string, width: number, ink: string) {
  const c = surface(1);
  const font = 'bold 62px ' + lyricFontStack('"Microsoft YaHei", sans-serif', text, 'candy');
  c.font = font;
  const w = c.measureText(text).width + 136;
  const ctx = surface(Math.min(3072, w), 122);
  ctx.scale(ctx.canvas.width / w, 1);
  ctx.beginPath();
  ctx.roundRect(6, 6, w - 12, 110, 55);
  ctx.fillStyle = ink;
  ctx.fill();
  ctx.lineWidth = 3;
  ctx.strokeStyle = cream;
  ctx.stroke();
  ctx.fillStyle = cream;
  ctx.textAlign = 'center';
  ctx.font = font;
  ctx.textBaseline = 'middle';
  ctx.fillText(text, w / 2, 64);
  const scale = Math.min(0.58, (width * 0.78) / w);
  return { image: ctx.canvas, w: w * scale, h: 122 * scale };
}
