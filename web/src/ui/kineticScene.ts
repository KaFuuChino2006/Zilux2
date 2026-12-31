import { angular, designs, isStrip, isTile } from './kineticDesigns';
import { cameraRoutes, planRoutes, type CameraRoute } from './kineticRoutes';
import type { CoverColors } from './coverColors';
import { kineticPalettes as palettes, kineticCoverPalette } from './kineticPalette';
import type { LumiereSongInput } from './lyricStage';
import { isLyricEffectTransparent, onLyricEffectTransparency } from './lyricTransparency';
import { compilePosters, frameAt, limit, type Poster } from './kineticScore';
import type { KineticSettings } from './kineticSettings';
import { compose, type Layout, type Group, type Cell } from './kineticLayout';
import { editorialRow } from './kineticEditorial';
import { lyricFocus } from './kineticFocus';
import { geometricRow } from './kineticGeometry';
import { cutoutTile, printPanel } from './kineticPanelPrint';
import { exitClock, exitPhase, exitPlan, exitTransform, type ExitPlan } from './kineticExit';
import { kineticCache } from './kineticCache';
import { illustrate, printDots, connectingPrint, rowAccent, echoes, ink, paper, background } from './kineticPrint';
import { resolveHoldMode, drawHoldBack, drawHoldFront, holdGlyphPose } from './kineticHold';
import { flight, plateMotion, arrival, rowSway, cameraCut, transfer, letterMotion, bounceAccent, stillLetter, ease, focal, settle, settleTime, settleLead, type View } from './kineticMotion';
import { createKineticPrinter } from './kineticPost';

const tau = Math.PI * 2;
export function kineticScene(canvas: HTMLCanvasElement) {
  const surface = document.createElement('canvas');
  const ctx = surface.getContext('2d');
  if (!ctx) throw new Error('2D canvas unavailable');
  const printer = createKineticPrinter(canvas);
  const g = ctx;
  const cache = kineticCache();
  let width = 1600,
    height = 1000,
    resolution = 1,
    source: LumiereSongInput | undefined,
    posters: Poster[] = [];
  let layouts = new WeakMap<Poster, Layout>();
  let warmed = new WeakSet<Poster>();
  let plannedRoutes = '', routes: CameraRoute[] = [];
  let seriesOnly = false;
  let scoreSplit = '';
  let coverArt: CoverColors | null = null;
  let stamp = '',
    transparent = false,
    changed = true;
  const invalidate = () => {
    cache.clear();
    layouts = new WeakMap();
    warmed = new WeakSet();
    changed = true;
  };
  const off = onLyricEffectTransparency((id) => {
    if (id === 'kinetic') changed = true;
  });
  function resize(w: number, h: number, quality = 1) {
    if (w < 1 || h < 1) return;
    const dpr =
      quality * Math.min(window.devicePixelRatio || 1, 2880 / w, 2560 / h, Math.sqrt(3_686_400 / (w * h)));
    const pixelWidth = Math.max(1, Math.round(w * dpr));
    const pixelHeight = Math.max(1, Math.round(h * dpr));
    const pixelsChanged = surface.width !== pixelWidth || surface.height !== pixelHeight;
    if (pixelsChanged) {
      surface.width = pixelWidth;
      surface.height = pixelHeight;
      canvas.width = pixelWidth;
      canvas.height = pixelHeight;
    }
    const sameAspect = Math.abs(width / height - w / h) < 1e-6;
    if (sameAspect && !pixelsChanged) return;
    if (!sameAspect) {
      height = Math.max(1000, (1040 * h) / w);
      width = (w / h) * height;
    }
    resolution = Math.max(surface.width / width, surface.height / height);
    cache.setScale(resolution);
    invalidate();
  }

  function rect(x: number, y: number, w: number, h: number, c: string) {
    g.fillStyle = c;
    g.fillRect(x, y, w, h);
  }
  function disc(x: number, y: number, r: number, c: string) {
    g.fillStyle = c;
    g.beginPath();
    g.arc(x, y, r, 0, tau);
    g.fill();
  }
  function rounded(x: number, y: number, w: number, h: number, r: number, c: string) {
    g.beginPath();
    g.roundRect(x - w / 2, y - h / 2, w, h, r);
    g.fillStyle = c;
    g.fill();
  }
  // Pinhole projection of parallel sheets. XYZ dolly and camera roll are shared by every layer.
  function plane(v: View, z: number, paint: () => void) {
    const k = focal / Math.max(1, v.distance - z);
    g.save();
    g.rotate(v.roll);
    // Project the poster centre once at the type plane. Only local motion
    // creates parallax, so distant decorations travel with their own lyric.
    g.translate(v.originX * focal / v.distance, v.originY * focal / v.distance);
    g.scale(k, k);
    g.translate(-v.x, -v.y);
    if (v.yaw) {
      // Project the two angled pages and the depth of each printed layer
      // directly, retaining sharp type without resampling either poster.
      const side = Math.sin(v.yaw);
      g.transform(Math.cos(v.yaw), 0.17 * side, 0, 1, 0.28 * z * side, 0);
    }
    g.scale(1 - z / focal, 1 - z / focal);
    paint();
    g.restore();
  }

  function rowShape(row: Group, i: number, shape: number, colors: string[], amount: number) {
    if (shape >= 40) return editorialRow(g, row, i, shape, colors, amount);
    if (row.panel) return printPanel(g, row, i, shape, colors, amount);
    if (shape >= 22) return geometricRow(g, row, i, shape, colors, amount);
    const { size: s, width: w } = row;
    const [, a, b] = colors;
    const dark = i % 2 === 0;
    g.save();
    const pad = shape === 11 ? 0.31 : 0.171;
    const span = (w + s * pad * 2) * amount;
    const center = ((w + s * pad * 2 - span) / 2) * (dark ? -1 : 1);
    if (shape === 14 || shape === 21) {
      const reach = (w + s * 0.55) * amount;
      const left = (dark ? -1 : 1) * (w + s * 0.55 - reach) * 0.5 - reach * 0.5;
      g.transform(1, 0, shape === 14 ? -0.31 : 0.31, 1, 0, 0);
      rect(left + s * 0.064, -s * 0.5, reach, s * 1.18, shape === 14 ? a : ink);
      rect(left, -s * 0.59, reach, s * 1.18, dark ? ink : paper);
      for (const side of [-1, 1]) {
        const x = left + (side > 0 ? reach - s * 0.09 * amount : 0);
        rect(x, -s * 0.59, s * 0.09 * amount, s * 1.18, dark ? b : a);
      }
    } else if (shape === 16) {
      const x = (dark ? 1 : -1) * (w * 0.5 + s * 0.2);
      disc(x, 0, s * 0.097 * amount, dark ? b : a);
      rect(-w / 2, s * 0.54, w * amount, s * 0.036, dark ? b : ink);
    } else if (shape === 3) {
      rect(center - span * 0.5 + s * 0.06, s * -0.516, span, s * 1.17, ink);
      rect(center - span * 0.5, -s * 0.594, span, s * 1.17, dark ? ink : paper);
      rect(center - span * 0.5, -s * 0.59, s * 0.072 * amount, s * 1.17, dark ? b : a);
    } else if (shape === 11) {
      rounded(center, s * 0.045, span, s * 1.36, s * 0.68, ink);
      rounded(center, 0, span, s * 1.36, s * 0.68, dark ? paper : ink);
    } else if (shape === 0 && i === 0) {
      rect(center - span * 0.5, s * 0.543, span, s * 0.042, ink);
    } else if (shape === 10) {
      const start = -w * 0.5;
      rect(start, s * 0.546, w * amount, s * 0.044, b);
      rect(start - s * 0.24, s * 0.486, s * 0.16, s * 0.16, a);
    }
    g.restore();
  }

  function letter(
    c: Cell,
    i: number,
    l: Layout,
    colors: string[],
    age: number,
    entry: typeof stillLetter,
    o: KineticSettings,
  ) {
    const { shape } = l;
    const [bg, a, b, d] = colors;
    const active = age >= 0 && age < Math.max(185, c.end - c.at);
    const selected = (i + c.index) % 3 === 1;
    const tile = isTile(shape);
    const side = i % 2 ? -1 : 1;
    const panel = l.groups[i].panel;
    const rowMotif = l.groups[i].motif;
    const strip = panel !== undefined || isStrip(shape) || (!i && (shape === 24 || shape === 28));
    const dx = shape === 10 ? side * entry.approach * 0.42 : strip ? side * entry.approach * 0.14 : 0;
    g.save();
    g.globalAlpha *= entry.opacity;
    if (entry.reveal < 1) {
      const halfWidth = shape === 44 ? Math.max(c.width * 0.58, 0.9) * c.size
        : (c.width * 0.5 + 0.33) * c.size;
      const height = shape === 44 ? halfWidth * 2 : c.size * 1.66;
      g.beginPath();
      g.rect(c.x - halfWidth,
        shape === 44 ? c.y - halfWidth : c.y + c.size * (0.77 - 1.66 * entry.reveal),
        2 * halfWidth, shape === 44 ? height * entry.reveal : c.size * 1.66 * entry.reveal);
      g.clip();
    }
    g.translate(
      c.x + c.size * (dx + entry.dx),
      c.y +
        c.size *
          (entry.dy + entry.lift * (strip ? 0.41 : l.groups.length > 1 ? 0.73 : 1) +
            entry.approach * (strip ? 0 : 0.35 * side)),
    );
    g.rotate(c.tilt + side * (entry.tilt + entry.approach * 0.195));
    const size = (c.size / 160) * (strip ? 0.89 : shape === 8 || (l.groups.length > 1 && !tile) ? 0.951 : 1);
    g.scale(entry.x * size, entry.y * size);
    g.transform(1, 0, side * entry.shear, 1, 0, 0);
    const x = c.dx * 160,
      y = c.dy * 160;
    let fill = ink,
      border = '',
      shadow = '';
    if (shape >= 40) {
      const fieldTone = (rowMotif?.kind === 'grid' && rowMotif.accent) ||
        (rowMotif?.kind === 'wall' && rowMotif.invert);
      const darkDesign = designs[shape].dark;
      if (fieldTone) fill = active ? d : ink;
      else if (shape === 42) {
        fill = rowMotif?.kind === 'slice' && rowMotif.row % 2
          ? (active ? b : paper) : (active ? d : ink);
      } else if (darkDesign) fill = active ? b : paper;
      else fill = active ? d : ink;
    } else if (shape === 36 || shape === 37) {
      fill = cutoutTile(g, c, shape, colors, active);
    } else if (tile) {
      const w = (c.width - 0.047) * 160,
        h = shape === 8 ? 211 : 203;
      const round = shape === 8 ? h * 0.55 : shape === 23 ? 0 : shape === 13 ? 6 : shape === 17 ? 21 : 36;
      const dark = shape === 23 ? (c.index - l.groups[i].cells[0].index + i) % 2 === 0 :
        shape === 8 ? (c.index + i) % 2 === 0 : shape === 13 ? i % 2 === 1 : c.index % 2 === 1;
      const color = dark ? ink : shape === 13 || shape === 17 || shape === 23 ? (c.index % 3 ? b : paper) : paper;
      rounded(3, 9, w, h, round, ink);
      rounded(0, 0, w, h, round, active ? (dark ? d : b) : color);
      if (shape !== 13) {
        g.lineWidth = 4;
        g.strokeStyle = ink;
        g.stroke();
      }
      if (shape === 23) {
        g.fillStyle = dark ? b : a;
        g.beginPath();
        g.moveTo(-w / 2, -h / 2);
        g.lineTo(25 - w / 2, -h / 2);
        g.lineTo(-w / 2, 25 - h / 2);
        g.fill();
      }
      fill = dark ? (active ? b : paper) : active ? d : ink;
    } else if (strip) {
      const dark = panel?.dark ?? (shape === 11 ? i % 2 !== 0 : shape === 16 ? i === 0 : i % 2 === 0);
      fill = dark ? (active ? b : paper) : active ? d : ink;
    } else if (shape === 6) {
      fill = active ? b : paper;
      shadow = a;
    } else if (shape === 5) {
      fill = i === 0 ? d : ink;
      if (active) fill = i === 0 ? ink : d;
      if (i === 0) shadow = paper;
    } else if (shape === 0 && i > 0) {
      fill = active ? b : paper;
      border = ink;
      shadow = ink;
    } else if ([1, 4, 12, 18, 20, 25, 27, 29].includes(shape)) {
      fill = active ? b : paper;
      border = ink;
      shadow = ink;
    } else if (shape === 10) {
      fill = active ? b : i % 2 ? bg : paper;
    } else if (shape === 7) {
      fill = active ? b : ink;
      border = active ? ink : paper;
      shadow = d;
    } else if (shape === 9) {
      fill = active ? d : ink;
      if (l.vertical && selected) shadow = paper;
    } else {
      fill = active ? d : ink;
    }

    if (strip) border = fill === ink || fill === d ? paper : ink;
    if (!tile && !strip && !border) {
      border = fill === ink || fill === d ? paper : ink;
      shadow = fill === ink ? d : ink;
    }
    const finish = o.finish || designs[shape].finish;
    const darkFace = fill === ink || fill === d;
    if (finish === 2) {
      if (!strip && !tile) {
        // Solid glyphs still need a contrasting face over light fields.
        if (shape === 0 || shape === 7) fill = active ? d : ink;
        if (shape === 5 && l.split && !i) fill = active ? b : paper;
        if (transparent) border = darkFace ? paper : ink;
        else border = '';
      }
      shadow = '';
    } else if (finish !== 4) {
      border ||= darkFace ? paper : ink;
      shadow ||= darkFace ? d : ink;
    }
    const hollow = finish === 4 && age < 0;
    const offset = o.offset * 0.01;
    const accent = fill === paper || fill === b ? b : a;
    const margin = 12 + Math.abs(offset) * (finish === 3 ? 19 : 10) + o.outline * 0.11 + (shape === 46 ? 68 : 0);
    const paintText = (target: CanvasRenderingContext2D) => {
      if (hollow) {
        if (!tile && !strip) {
          target.lineWidth = 9 * o.outline * 0.01 + 1;
          target.strokeStyle = darkFace ? paper : ink;
          target.strokeText(c.text, x, y);
        }
        target.lineWidth = 3.7 * o.outline * 0.01 + 1;
        target.strokeStyle = fill;
        target.strokeText(c.text, x, y);
        return;
      }
      if (finish === 3 && offset) {
        for (let layer = 4; layer > 0; layer--) {
          const shift = layer * offset;
          target.fillStyle = target.strokeStyle = layer === 4 ? ink : layer > 1 ? a : b;
          target.lineWidth = 11 * o.outline * 0.01 + 1;
          target.strokeText(c.text, x + 2.8 * shift, y + 4.3 * shift);
          target.fillText(c.text, x + 2.8 * shift, y + 4.3 * shift);
        }
      } else if (shadow && offset) {
        target.fillStyle = shadow;
        if (border) {
          target.strokeStyle = shadow;
          target.lineWidth = Math.max(0.1, 15 * o.outline * 0.01);
          target.strokeText(c.text, x + 7 * offset, y + 10 * offset);
        }
        target.fillText(c.text, x + 7 * offset, y + 10 * offset);
      }
      if (border && o.outline > 0) {
        if (finish === 1 && o.offset && !tile) {
          target.lineWidth = 21 * o.outline * 0.01;
          target.strokeStyle = accent;
          target.strokeText(c.text, x + 4 * offset, y + 6 * offset);
        }
        target.lineWidth = (strip && finish === 2 ? 9 : finish === 3 ? 10 : 14) * o.outline * 0.01;
        target.strokeStyle = border;
        target.strokeText(c.text, x, y);
      }
      target.fillStyle = fill;
      target.lineWidth = finish === 2 ? 4 : 2.6;
      target.strokeStyle = fill;
      target.strokeText(c.text, x, y);
      target.fillText(c.text, x, y);
    };
    const rowKey = rowMotif?.kind === 'slice' ? rowMotif.row % 2
      : rowMotif?.kind === 'extrude' ? rowMotif.side : i % 2;
    cache.glyph(g, c,
      [finish, hollow, fill, border, shadow, accent, offset, o.outline, shape >= 40 ? shape : '', rowKey].join('/'),
      margin, (target) => {
        if (shape === 46 && !hollow) {
          const dir = rowMotif?.kind === 'extrude' ? rowMotif.side : i % 2 ? 1 : -1;
          for (let layer = 6; layer > 0; layer--) {
            target.fillStyle = target.strokeStyle = layer === 6 ? ink : layer % 3 === 0 ? b : layer % 2 ? a : d;
            target.lineWidth = 14 * o.outline * 0.01 + 1;
            target.strokeText(c.text, x + dir * 7 * layer, y + 10.2 * layer);
            target.fillText(c.text, x + dir * 7 * layer, y + 10.2 * layer);
          }
        }
        if (shape === 42 && !hollow) {
          const bands = [[-120, 58, -10], [-57, 58, 9], [6, 58, -4], [69, 58, 6]];
          const clipHalf = Math.max(240, c.width * 160 * 0.5 + margin);
          for (const [top, height, shift] of bands) {
            target.save();
            target.beginPath();
            target.rect(-clipHalf, top, clipHalf * 2, height);
            target.clip();
            target.translate(shift, 0);
            paintText(target);
            target.restore();
          }
        } else {
          paintText(target);
        }
      }, entry.split * 160);
    if (active && !tile && !border && c.end - c.at > 280) {
      const len = Math.min(2, c.width * 0.72) * 160;
      if (angular(shape)) rect(-len / 2, 79.5, len, 7, fill);
      else rounded(0, 83, len, 7, 3.5, fill);
    }
    g.restore();
  }
  function type(
    line: Poster,
    l: Layout,
    ms: number,
    colors: string[],
    o: KineticSettings,
    quiet: boolean,
    pickup: number,
    out: ExitPlan | null,
  ) {
    const span = line.end - line.start;
    const entrance = ms + pickup;
    const style = o.lettering || designs[l.shape].lettering;
    const holdMode = quiet ? 5 : resolveHoldMode(o.idle, l.shape, line.color);
    let focusRow = -1;
    if (holdMode === 3 || holdMode === 4) {
      focusRow = l.groups.findIndex((row) => row.cells.some((c) => ms >= c.at && ms < c.end));
      if (focusRow < 0) focusRow = l.groups.findIndex((row) => row.cells.some((c) => ms < c.at));
      if (focusRow < 0) focusRow = l.groups.length - 1;
    }
    g.save();
    g.rotate(l.slope);
    g.font = '900 160px ' + l.font;
    g.lineJoin = 'round';
    for (const [i, row] of l.groups.entries()) {
      const local = entrance - row.enter;
      if (!quiet && local <= -48) continue;
      const inTime = Math.max(1, Math.min(span * 0.28, 393) * o.typeTime * 0.01);
      const amount = quiet ? 1 : ease((local + 48) / inTime);
      const move = quiet || !o.typeTime ? 0 :
        ((1 - arrival(local / inTime, o.rush)) + rowSway(local - inTime, inTime, o)) * o.travel * 0.01;
      const side = i % 2 ? 1 : -1;
      const stripe = isStrip(l.shape);
      const shiftX = (stripe ? 0.27 : style === 6 ? 0.045 : 0.125) * width * side * move;
      const shiftY = (l.vertical ? 0.19 : stripe ? 0 : 0.073) * height * side * move;
      g.save();
      const leave = out ? exitPhase(out, 0.58 + 0.42 * (i + 1) / l.groups.length) : 0;
      if (out && out.style === 4) exitTransform(g, out, leave, width, height, side, l.slope);
      g.translate(row.x + shiftX, row.y + shiftY);
      if (out && out.style !== 4) exitTransform(g, out, leave, width, height, side, l.slope);
      g.rotate(move * 0.071 * side);
      rowAccent(g, row, l, colors, o, amount);
      rowShape(row, i, l.shape, colors, amount);
      const hold = holdMode === 5 ? 0
        : focusRow >= 0 && i !== focusRow ? 0
          : ease((local - inTime * 0.35) / Math.max(120, inTime * 0.65)) * (out ? 1 - exitPhase(out, 0.34) : 1);
      if (hold > 0) {
        g.save();
        g.globalAlpha *= hold;
        drawHoldBack(g, row, colors, ms, holdMode, l.shape);
        g.restore();
      }
      for (const c of row.cells) {
        const elapsed = entrance - c.enter;
        if (!quiet && elapsed <= 0) continue;
        const age = ms - c.at;
        const accent = !quiet && bounceAccent(c.index, o.bounceEvery, c.text);
        let entry = quiet
          ? stillLetter
          : letterMotion(elapsed, span, o, c.index, style, (style === 3 ? c.index : i) % 2 ? -1 : 1, c.tilt,
              width / c.size, height / c.size, c.x, accent);
        if (hold > 0 && holdMode === 3) {
          const pose = holdGlyphPose(holdMode, c, ms, hold);
          if (pose) entry = {
            ...entry,
            x: entry.x * pose.scale,
            y: entry.y * pose.scale,
            dy: entry.dy + pose.dy,
            tilt: entry.tilt + pose.tilt,
          };
        }
        if (out) {
          const order = (c.index + 1) / line.beats.length;
          const release = exitPhase(out, 0.53 + 0.47 * order);
          if (release >= 1) continue;
          if (release > 0) {
            const k = release * out.strength;
            entry = {
              ...entry,
              dy: entry.dy + k * (out.style === 3 ? (c.index % 2 ? 0.46 : -0.46) : -0.15),
              shear: entry.shear + side * 0.16 * k,
              opacity: entry.opacity * (1 - ease((release - 0.52) / 0.48)),
            };
          }
        }
        letter(c, i, l, colors, age, entry, o);
      }
      if (hold > 0) {
        g.save();
        g.globalAlpha *= hold;
        drawHoldFront(g, row, colors, ms, holdMode, l.shape);
        g.restore();
      }
      g.restore();
    }
    g.restore();
  }

  const palette = (p: Poster, o: KineticSettings) => o.palette === 9
    ? kineticCoverPalette(p.color, coverArt)
    : o.palette ? palettes[Math.min(palettes.length - 1, o.palette - 1)] : palettes[p.color];
  function draw(song: LumiereSongInput, ms: number, opts: KineticSettings, quiet: boolean, cover: CoverColors | null = null) {
    coverArt = opts.palette === 9 ? cover : null;
    const useSeries = !opts.layout && opts.posterSeries === 1;
    const splitState = opts.wordSplit
      ? `${opts.wordSplit}:${Math.max(1, Math.round(opts.wordChunk))}:${Math.max(1, Math.round(opts.wordGroup))}`
      : '0';
    if (source !== song || useSeries !== seriesOnly || splitState !== scoreSplit) {
      source = song;
      seriesOnly = useSeries;
      scoreSplit = splitState;
      posters = compilePosters(song, seriesOnly, opts.wordSplit, opts.wordChunk, opts.wordGroup);
      plannedRoutes = '';
      invalidate();
    }
    const mixMask = opts.routeMix === 1 ? Math.floor(opts.routeMixMask) >>> 0 : 0;
    const routePlanKey = `${opts.layout}|${mixMask}`;
    if (plannedRoutes !== routePlanKey) {
      routes = planRoutes(posters, opts.layout, mixMask);
      plannedRoutes = routePlanKey;
    }
    const key = [
      opts.layout,
      opts.palette,
      opts.size,
      opts.slant,
      opts.spacing,
      opts.leading,
      opts.spread,
      opts.density,
      opts.pattern,
      opts.scatter,
      opts.halftone,
      opts.wordSplit,
      opts.wordChunk,
      opts.wordGroup,
    ].join('|');
    if (key !== stamp) {
      stamp = key;
      invalidate();
    }
    if (changed) {
      transparent = isLyricEffectTransparent('kinetic');
      canvas.closest('.ts-preview-stage,.lyrics-stage')?.classList.toggle('is-lyric-transparent', transparent);
      changed = false;
    }
    const motion = quiet ? 0 : opts.motion * 0.01;
    const { a, b, position, index } = frameAt(posters, ms, motion > 0 && opts.cutSpan > 0);
    const strength = motion * (width < height ? 0.8 : 1);
    const depth = opts.parallax * 0.01;
    const detail = !transparent && opts.density > 0 && opts.pattern > 0;
    const shape = (p: Poster) => opts.layout ? opts.layout - 1 : p.design;
    const bg = (p: Poster) => background(shape(p), palette(p, opts));
    const selected = cameraRoutes[opts.route][0];
    const route = mixMask
      ? routes[index] ?? 'row'
      : selected === 'auto' ? routes[index] ?? 'row' : selected;
    const cut = b && cameraCut(ms, b.start, a.end - a.start, b.end - b.start, opts);
    const progress = cut?.phase ?? 0;
    const overlap = cut?.overlap ?? 0;
    const blend = ease((progress - 0.25) / 0.50);
    g.setTransform(surface.width / width, 0, 0, surface.height / height, surface.width / 2, surface.height / 2);
    if (transparent) g.clearRect(-width / 2, -height / 2, width, height);
    else {
      rect(-width / 2, -height / 2, width, height, bg(b && blend === 1 ? b : a));
      if (b && blend > 0 && blend < 1 && bg(a) !== bg(b)) {
        g.globalAlpha = blend;
        rect(-width / 2, -height / 2, width, height, bg(b));
        g.globalAlpha = 1;
      }
    }

    function layoutOf(line: Poster) {
      let layout = layouts.get(line);
      if (!layout) {
        layout = compose(g, line, width, height, opts);
        layouts.set(line, layout);
      }
      return layout;
    }

    function warm(line: Poster | undefined) {
      if (!detail || !line || warmed.has(line)) return;
      printDots(null, line, layoutOf(line), palette(line, opts), width, height, resolution, opts, cache);
      warmed.add(line);
    }

    function shot(line: Poster, incoming: boolean) {
      const layout = layoutOf(line);
      const relative = position - index - Number(incoming);
      const view = flight(relative, ms, width, height, opts, strength, layout.slope, layout.reading);
      const tracking = strength * opts.track * 0.01;
      if (tracking) {
        const focus = lyricFocus(layout, ms, opts.trackSmooth);
        view.x += focus.x * tracking * 0.42;
        view.y += focus.y * tracking * 0.34;
        view.distance /= Math.max(0.35, 1 + tracking * 0.075 * focus.active);
      }
      const duration = settleTime(opts, line.end - line.start);
      const lead = line === posters[0] ? 0 : settleLead(duration);
      const age = quiet ? Infinity : Math.max(0, ms - line.start + lead);
      const pickup = incoming && cut ? cut.pickup : 0;
      return { line, layout, view, age, duration, colors: palette(line, opts), incoming, pickup };
    }
    type Shot = ReturnType<typeof shot>;

    const departure = quiet ? 0 : exitClock(a, ms, cut?.handoff ?? a.end, opts);
    const previous = progress < 1 ? shot(a, false) : null;
    const next = b && (progress > 0 || departure > 0) ? shot(b, true) : null;
    const path = previous && next && cut && transfer(
      previous.view, next.view, cut, route, width, height, opts, strength, previous.layout.slope, previous.layout.reading,
    );
    if (path && previous && next) {
      previous.view = path.from;
      next.view = path.to;
    }
    const leaving = departure && previous
      ? exitPlan(departure, previous.layout.shape, path?.dx ?? 0, path?.dy ?? 0, opts) : null;
    // At small spacings keep the crossfade tight. At larger distances the
    // viewport itself reveals and hides the posters as they pass its edges.
    const apart = path ? ease((path.gap - 0.42) / 0.72) : 0;

    function artwork({ line, layout, view, age, duration, colors, incoming }: Shot) {
      if (!detail) return;
      const style = opts.entry || designs[layout.shape].entry;
      const dir = layout.vertical ? -1 : 1;
      const front = 225 * depth / (0.45 + 0.55 * depth);
      const layers = [-680 * depth, -940 * depth, -585 * depth, front];
      for (let i = 0; i < 4; i++) {
        if ((i === 1 && !opts.halftone) || (i === 3 && !opts.scatter)) continue;
        // The back colour leads the next composition. Details and foreground
        // follow it at different speeds, independently of the camera easing.
        const start = 0.28 + 0.048 * i;
        const alpha = incoming
          ? ease((progress - start - 0.13 + 0.18 * overlap + 0.085 * apart) / 0.355)
          : 1 - ease((progress - start + 0.018 - 0.16 * apart) / 0.365);
        if (alpha <= 0) continue;
        const z = layers[i];
        if (view.distance <= z + 180) continue;
        const state = settle(age, duration, i, opts);
        const out = incoming ? null : leaving;
        const release = out ? exitPhase(out, [0.44, 0.29, 0.15, 0][i]) : 0;
        if (release >= 1) continue;
        const move = plateMotion(style, i, dir, state.remaining, opts.flow);
        const opacity = i === 0 ? 0.15 + 0.85 * ease(state.progress / 0.165) : ease(state.progress / 0.15);
        if (!opacity) continue;
        plane(view, z, () => {
          g.globalAlpha = alpha * opacity * limit((view.distance - z - 180) / 300);
          if (out) exitTransform(g, out, release, width, height, i % 2 ? -1 : 1);
          g.translate(width * move.x, height * move.y);
          g.rotate(move.angle);
          g.scale(move.sx, move.sy);
          if (i === 1) printDots(g, line, layout, colors, width, height, resolution, opts, cache);
          else illustrate(g, i, width, height, layout, colors, opts, state.progress * (1 - release));
        });
      }
    }

    function lyrics({ line, layout, colors, view, pickup, incoming }: Shot, alpha: number) {
      if (alpha <= 0) return;
      const out = incoming ? null : leaving;
      const echo = out ? 1 - ease(out.time / 0.38) : 1;
      if (!quiet && opts.echo && echo && view.distance > focal * 0.42)
        plane(view, -56 * depth, () => {
          g.globalAlpha = alpha * echo * limit((view.distance / focal - 0.42) * 3);
          echoes(g, layout, ms + pickup, colors, opts, cache.outline);
        });
      plane(view, 0, () => {
        g.globalAlpha = alpha;
        type(line, layout, ms, colors, opts, quiet, pickup, out);
      });
    }

    function bridge() {
      if (!detail || !path || !previous || !next || !cut) return;
      const opacity = route === 'portal' ? limit(motion) : ease((path.gap - 0.9) / 0.45);
      if (!opacity) return;
      plane(path.from.yaw ? { ...path.from, yaw: 0 } : path.from, 0, () => {
        g.globalAlpha = opacity * ease(5 * cut.slide * (1 - cut.slide));
        connectingPrint(g, previous.layout, next.layout, previous.colors, next.colors,
          width, height, path.dx, path.dy, path.gap, opts, route, cut.slide);
      });
    }
    // The road sits under the print. Pass through the rings in front of
    // the artwork, keeping the lyric strokes unobstructed on both sides.
    if (route !== 'portal') bridge();
    if (previous) artwork(previous);
    if (next) artwork(next);
    if (route === 'portal') bridge();
    if (previous) lyrics(previous, 1 - ease((progress - 0.30 - 0.225 * apart) / 0.26));
    if (next) lyrics(next, ease((progress - 0.472 + 0.135 * overlap + 0.115 * apart) / 0.215));
    if (!next || !previous) warm(posters[index + (next ? 2 : 1)]);
    printer.present(surface, opts);
  }
  return {
    resize,
    draw,
    invalidate,
    needsFrame: () => changed,
    dispose() {
      off();
      cache.clear();
      source = undefined;
      coverArt = null;
      scoreSplit = '';
      plannedRoutes = '';
      posters = [];
      routes = [];
      layouts = new WeakMap();
      canvas.closest('.ts-preview-stage')?.classList.remove('is-lyric-transparent');
      printer.dispose();
      surface.width = surface.height = 1;
      canvas.width = canvas.height = 1;
    },
  };
}
