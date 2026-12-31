import type { InkflightSettings } from './settings';
import { flowCurveValue } from '../flowMotion';
import { lyricFontStack } from '../lyricFont';
import { limit, type Beat } from '../kineticScore';
import { smooth, type Cue, type Lens, type Point } from './score';
import type { Shot } from './shots';

type Context = CanvasRenderingContext2D;
const fonts = {
  pen: '"Segoe Script","FZYingBiXingShu-S16S","方正硬笔行书简体","Ramega ZhangQingpingYingbiXingshu","STXingkai","KaiTi",cursive',
  brush: '"Slidexiaxing","演示夏行楷","STXingkai","KaiTi","Kaiti SC",serif',
  song: '"Times New Roman","STSong","SimSun","Songti SC","Yu Mincho","Batang",serif',
  sans: '"Segoe UI","Microsoft YaHei","PingFang SC",sans-serif',
};
const em = 224;
const punctuation = /^\p{P}+$/u;

type Print = {
  face: HTMLCanvasElement;
  haze: HTMLCanvasElement;
  width: number;
  height: number;
};

type Letter = Point & {
  beat: Beat;
  font: string;
  kind: Shot['main'];
  size: number;
  angle: number;
  hero: boolean;
  accent: boolean;
  order: number;
  width: number;
  px: number;
  images: Print[];
};

export type Layout = {
  letters: Letter[];
  upper: Point;
  main: Point;
  left: number;
  right: number;
  top: number;
  bottom: number;
};


export function typeset(g: Context, cue: Cue, width: number, scale: number, unit = 1): Layout {
  const { focus, beats, shot, index } = cue;
  const letters: Letter[] = [];
  const sample = beats.map(b => b.text).join('');
  const family = (face: Shot['main']) => lyricFontStack(fonts[face], sample, 'inkflight');
  const both = focus > 0;
  const style = both ? shot.layout : 'solo';
  const paired = style === 'duo';
  const aside = style === 'side' || style === 'steps' || style === 'solo';
  const vertical = style === 'column' && focus <= 4 && !beats.some(b => b.text.length > 1);
  const last = beats.map(b => !punctuation.test(b.text)).lastIndexOf(true);
  const base = Math.min(1.025, width / 1300) * scale;
  const low = shot.main === 'sans' && paired || (paired && shot.paper);
  const fine = shot.main === 'pen';
  const large = !both ? 190 : paired ? low ? 87 : 164 : fine ? 219 : shot.main === 'brush' ? 207 : 178;
  const small = paired ? shot.top === 'pen' ? 178 : 160 : shot.top === 'pen' ? 108 : 85;
  // Compose each glyph separately, including connectors and small punctuation.
  for (let order = 0; order < beats.length; order++) {
    const beat = beats[order], hero = order >= focus, mark = punctuation.test(beat.text);
    const connector = paired && !low && hero && order === focus && beats.length - focus > 2;
    const first = order === 0;
    let kind = hero ? shot.main : shot.top;
    let size = hero ? large : small;
    if (style === 'answer' && hero && order > focus) size *= .62;
    if (style === 'steps') {
      const strong = order === last || order === focus - 1;
      size = strong ? 234 : 78;
      kind = strong ? shot.main : shot.top;
    }
    if (style === 'side' && shot.prop === 'snow') size = hero ? 78 : 164;
    if (connector || mark) { kind = 'sans'; size = mark ? 54 : 65; }
    const font = family(kind);
    g.font = em + 'px ' + font;
    const pen = kind === 'pen' || kind === 'brush';
    const noise = Math.sin(order * 4.1 + index * 2.07);
    const swell = !mark && pen ? 1 + .045 * noise + (order === last ? .06 : 0) : 1;
    const prior = letters.at(-1);
    const gap = !prior || (!aside && order === focus) ? 0 :
      size * (mark ? -.1 : beat.space ? .29 : pen ? -.025 : size < 110 ? .14 : .033);
    const advance = g.measureText(beat.text).width / em;
    const w = advance * size * swell;
    let x = first || order === focus && !aside ? 0 : prior!.x + prior!.width * prior!.size / 2;
    x += w / 2 + gap;
    let y = !both ? 0 : aside ? 0 : hero ? 72 : -107;
    if (style === 'steps') y = (order / (beats.length - 1) - .5) * 216;
    if (style === 'answer' && hero) y -= (order - focus) * 28;
    if (paired && !hero) y += 9;
    if (connector) y -= 43;
    if (vertical && !hero) {
      x = 0;
      y = (order - (focus - 1) / 2) * 94;
    }
    letters.push({ beat, font, kind, hero, order, width: advance, size: size * swell, x,
      y: y + (mark ? 21 : pen ? noise * 7 : 0),
      z: (hero ? -12 : 31) + noise * 12,
      angle: pen ? noise * .077 - .052 : paired && hero ? .015 : 0,
      accent: !!shot.accent && order === last, px: 192, images: [] });
  }

  function bounds(row: Letter[]) {
    const left = Math.min(...row.map(l => l.x - l.width * l.size / 2));
    const right = Math.max(...row.map(l => l.x + l.width * l.size / 2));
    const top = Math.min(...row.map(l => l.y - l.size * .49));
    const bottom = Math.max(...row.map(l => l.y + l.size * .49));
    return { x: (left + right) / 2, y: (top + bottom) / 2, z: 0,
      left, right, top, bottom, width: right - left };
  }
  const topRow = letters.slice(0, focus), mainRow = letters.slice(focus);
  const imbalance = paired ? 106 : style === 'answer' ? 92 : shot.line === 'hook' ? 24 : 52;
  for (const row of aside ? [letters] : [topRow, mainRow]) {
    if (!row.length) continue;
    const box = bounds(row), upper = !row[0].hero;
    const shift = aside ? 0 : vertical ? upper ? -bounds(mainRow).width / 2 - 52 : 48 :
      upper ? -imbalance : imbalance * .75;
    const factor = Math.min(1, (aside ? 787 : 625) / Math.max(1, box.width));
    for (const l of row) {
      l.x = shift + (l.x - box.x) * factor;
      l.size *= factor;
      if (vertical && l.hero) l.y -= 72;
    }
  }
  const box = bounds(letters);
  const factor = Math.min(base, width * .66 / box.width);
  for (const l of letters) {
    l.x = (l.x - box.x) * factor;
    l.y = (l.y - box.y) * factor;
    l.size *= factor;
    l.px = Math.max(160, Math.min(640, Math.round(l.size * unit * 1.35)));
  }

  const { left, right, top, bottom } = bounds(letters);
  const upper = bounds(both ? topRow : letters);
  const main = bounds(mainRow);
  return { letters, left, right, top, bottom, main, upper };
}

function surface(w: number, h: number) {
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(w);
  canvas.height = Math.ceil(h);
  return canvas;
}


function print(letter: Letter, paper: boolean): Print {
  const { beat, width, font, kind, accent } = letter;
  // Rasterize at the actual canvas density instead of scaling a small fixed
  // bitmap: large glyphs stay clean even on high-DPI and zoomed shots.
  const px = Math.min(letter.px, 2200 / (width + .68));
  const face = surface((width + .68) * px, 1.75 * px);
  const g = face.getContext('2d')!;
  g.translate(face.width / 2, face.height / 2);
  if (kind === 'pen') g.transform(1, 0, -.133, 1, 0, 0);
  g.font = px + 'px ' + font;
  g.textAlign = 'center';
  const bounds = g.measureText(beat.text);
  const baseline = punctuation.test(beat.text) ? px * .35 :
    (bounds.actualBoundingBoxAscent - bounds.actualBoundingBoxDescent) / 2;
  g.lineJoin = 'round';
  g.lineWidth = px * (kind === 'song' ? .008 : kind === 'pen' ? .002 : .004);
  g.fillStyle = g.strokeStyle = paper ? (accent ? '#6e0b20' : '#252733') : '#ffffff';
  g.strokeText(beat.text, 0, baseline);
  g.fillText(beat.text, 0, baseline);
  const haze = surface(face.width / 4, face.height / 4);
  const blur = haze.getContext('2d')!;
  blur.filter = 'blur(2.45px)';
  blur.drawImage(face, 0, 0, haze.width, haze.height);
  return { face, haze, width: face.width / px, height: face.height / px };
}

// All text timing stays on cubic Bézier curves so entry, settle and exit
// share the same soft acceleration and braking language as the camera.
const ENTRY_CURVE = [0.26, 0.08, 0.24, 1] as const;
const ENTRY_BOUNCE_CURVE = [0.2, 0.74, 0.36, 1.12] as const;
const REVEAL_CURVE = [0.24, 0.1, 0.26, 1] as const;
const FADE_IN_CURVE = [0.3, 0.12, 0.35, 1] as const;
const EXIT_CURVE = [0.42, 0.02, 0.24, 1] as const;

function warmLetter(letter: Letter, paper: boolean) {
  return letter.images[+paper] ??= print(letter, paper);
}

export function warmNext(layout: Layout, paper: boolean, count = layout.letters.length) {
  const letter = layout.letters.find((l, i) => i < count && !l.images[+paper]);
  if (!letter) return false;
  warmLetter(letter, paper);
  return true;
}

export function drawLetter(g: Context, lens: Lens, letter: Letter, cue: Cue, ms: number,
  paper: boolean, alpha: number, motion: number, depth: number, quiet: boolean, exit: number, pickup: number, options: InkflightSettings) {
  const { beat, angle, size, hero, order } = letter;
  const span = Math.max(1, cue.end - cue.start);
  const at = Math.min(beat.at, cue.end - Math.min(242, span * .226));
  const first = order === 0;
  const opening = cue.shot.move === 'pull' && first;
  const gap = first ? 310 : Math.max(0, at - cue.beats[order - 1].at);
  const large = size >= 130;
  const duration = options.typeTime / 100 * Math.min(large ? 674 : 529, span * .54, (large ? 321 : 268) + gap * .81);
  const lead = first ? duration * .57 : Math.min(duration * .425, 85 + gap * .59);
  // Anticipate the next lyric while travelling. Its light and bounce still
  // use the unshifted vocal time, even when two words overlap.
  const age = ms - at + lead + pickup;
  const progress = quiet || opening ? 1 : limit(age / duration);
  if (progress <= 0 || alpha < .002) return;
  const style = options.entry || 1 + (cue.index % 6);
  const bounce = options.bounce / 100;
  const enter = flowCurveValue(ENTRY_CURVE, progress);
  const land = bounce > 0 ? flowCurveValue(ENTRY_BOUNCE_CURVE, progress) : enter;
  const turn = style === 1 ? 1 - land : 0;
  const glide = 1 - enter;
  const side = (order + cue.index) % 2 ? -1 : 1;
  const delay = order / cue.beats.length;
  const endAt = cue.beats.at(-1)!.at;
  const release = quiet || !cue.shot.release || hero ? 0 : flowCurveValue(EXIT_CURVE,
    ((ms - endAt) / Math.max(1, cue.end - endAt) - .06 - .29 * order / cue.focus) / .32);
  const peel = flowCurveValue(EXIT_CURVE, (exit - delay * .21) / .81);
  const opacityIn = style === 2 ? .2 : style === 3 ? .42 : style === 4 ? .3 :
    style === 5 ? .24 : style === 6 ? .56 : .345;
  const opacity = alpha * (1 - release) * flowCurveValue(FADE_IN_CURVE, progress / opacityIn);
  if (opacity < .003) return;
  const mark = punctuation.test(beat.text);
  const hand = letter.kind === 'pen' || letter.kind === 'brush';
  const flip = options.flip / 100;
  const lift = style === 4 ? -size * bounce * glide * .08 : 0;
  const base = style === 1 ? 1 : style === 2 ? .2 : style === 6 ? .25 : 0;
  let spin = (side * (turn * 1.56 * flip + peel * .76) + release * .64) * motion
    - lens.yaw * turn * flip * Math.min(1, motion);
  let cant = angle + side * motion * (glide * (hand ? .22 : .082) * base + .21 * peel);
  let x = letter.x + motion * (peel * side * 39 - 19 * glide * base);
  let y = letter.y + motion * ((hero ? 28 : -18) * glide * base + lift - peel * 36 - 17 * release);
  let z = letter.z + motion * ((hand ? -72 : 47) * glide * base + (order % 3 - 1) * peel * 132);
  let softAdd = 0, reveal = 1, scaleX = 1, scaleY = 1;
  if (style === 2) {
    // 书写：字面自左向右显现，像被一笔写下。
    reveal = flowCurveValue(REVEAL_CURVE, progress / .84);
    x += motion * side * 24 * glide;
    y += motion * -12 * glide;
    z += motion * 20 * glide;
    spin += side * .22 * glide * motion;
    cant += side * .06 * glide * motion;
    softAdd = .2 * glide;
  } else if (style === 3) {
    // 凝聚：从远处虚化的墨团向字面推近。
    const e = 1 - enter;
    x += motion * side * 42 * e;
    y += motion * (hero ? 26 : -22) * e;
    z -= motion * 120 * e;
    spin += side * .38 * e * motion;
    cant += side * .14 * e * motion;
    scaleX = scaleY = .74 + .26 * enter;
    softAdd = .55 * e;
  } else if (style === 4) {
    // 滑入：从画面两侧错位推进。
    x += motion * side * 260 * glide;
    y += motion * (hero ? 24 : -18) * glide;
    z += motion * -70 * glide;
    spin += side * .28 * glide * motion;
    cant += side * .09 * glide * motion;
    softAdd = .26 * glide;
  } else if (style === 5) {
    // 弹落：由上方落字，再由带轻微过冲的贝塞尔曲线接住。
    const e = 1 - land;
    x += motion * side * 32 * e;
    y += motion * -250 * e;
    z += motion * 30 * e;
    spin += side * .44 * e * motion;
    cant += side * .15 * e * motion;
    scaleX = scaleY = .94 + .06 * land;
    softAdd = .28 * e;
  } else if (style === 6) {
    // 渐显：几乎不位移，只做轻呼吸式浮现。
    y += motion * 24 * glide;
    z += motion * 32 * glide;
    scaleX = scaleY = .92 + .08 * enter;
    softAdd = .32 * glide;
  }
  const p = lens.project(x, y, z);
  if (p.scale > 9 || Math.abs(p.x) > 2900 || Math.abs(p.y) > 2250) return;
  const sx = Math.cos(spin), sz = Math.sin(spin), ca = Math.cos(cant), sa = Math.sin(cant);
  const px = lens.project(x + sx * ca, y + sx * sa, z + sz);
  const py = lens.project(x - sa, y + ca, z);
  const active = quiet || mark ? 0 :
    smooth((ms - beat.at + 115) / 200) * (1 - smooth((ms - Math.min(beat.end, beat.at + 225)) / 354));
  const softness = limit(depth * (.88 * smooth((Math.abs(p.z + lens.z) - 174) / 460)
    + .52 * peel + (opening ? 0 : turn * .21)) + softAdd);
  const texture = warmLetter(letter, paper);
  const w = texture.width, h = texture.height;
  const draw = (source: HTMLCanvasElement) => g.drawImage(source, -w / 2, -h / 2, w, h);
  const s = size * (1 + active * .015 * motion);
  const sw = s * scaleX;
  const sh = s * scaleY;
  const leftX = (px.x - p.x) * sw, leftY = (px.y - p.y) * sw;
  const upX = (py.x - p.x) * sh, upY = (py.y - p.y) * sh;
  g.save();
  const stamp = (tex: HTMLCanvasElement, ox: number, oy: number, weight: number) => {
    g.save();
    g.transform(leftX, leftY, upX, upY, p.x + ox, p.y + oy);
    if (reveal < .999) {
      g.beginPath();
      g.rect(-w / 2 - 12, -h / 2 - 12, (w + 24) * reveal, h + 24);
      g.clip();
    }
    g.globalAlpha = opacity * limit(weight);
    draw(tex);
    g.restore();
  };
  if (paper) {
    stamp(texture.haze, size * .17 * p.scale, size * .19 * p.scale, .205);
  } else {
    g.globalCompositeOperation = 'lighter';
    stamp(texture.haze, 0, 0, (.10 + .12 * active) * options.shine / 100);
    g.globalCompositeOperation = 'source-over';
  }
  if (softness > .012) stamp(texture.haze, 0, 0, softness);
  if (softness < .984) {
    stamp(texture.face, 0, 0, 1 - softness);
  }
  g.restore();
}
