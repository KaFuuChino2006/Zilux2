import type { LumiereSongInput } from '../lyricStage';
import { FLOW_CURVE_DEFAULTS, flowCurveValue } from '../flowMotion';
import { isLyricEffectTransparent, onLyricEffectTransparency } from '../lyricTransparency';
import { atmosphere } from './atmosphere';
import { drawLetter, typeset, warmNext, type Layout } from './lettering';
import { accents, ornament } from './ornaments';
import { drawThread, route, type Thread } from './thread';
import { camera, frameAt, scoreInkflight, smooth, type Cue, type Guide, type Lens } from './score';
import { blendGuides, guideForCue } from './guide';
import type { InkflightSettings } from './settings';

type Context = CanvasRenderingContext2D;
type Plane = { cue: Cue; lens: Lens; layout: Layout; thread: Thread; alpha: number; exit: number };
const tones: ReadonlyArray<readonly [number, number, number]> = [
  [64, 116, 190], [188, 105, 78], [126, 78, 164], [52, 142, 132],
  [184, 136, 66], [170, 72, 106], [58, 140, 174],
];
function mixTone(a: readonly [number, number, number], b: readonly [number, number, number], t: number) {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t] as [number, number, number];
}
function parseTone(value: string): [number, number, number] | null {
  const match = /^#([0-9a-f]{6})$/i.exec(value.trim()) || /^#([0-9a-f]{3})$/i.exec(value.trim());
  if (!match) return null;
  const digits = match[1].length === 3 ? match[1].replace(/./g, '$&$&') : match[1];
  return [parseInt(digits.slice(0, 2), 16), parseInt(digits.slice(2, 4), 16), parseInt(digits.slice(4, 6), 16)];
}
function toneAt(time: number, source: ReadonlyArray<readonly [number, number, number]> = tones) {
  const palette = source.length ? source : tones;
  const position = Math.max(0, time) * .055;
  const index = Math.floor(position);
  const u = position - index, f = u * u * (3 - 2 * u);
  return mixTone(palette[index % palette.length], palette[(index + 1) % palette.length], f);
}

// The light edge moves through the letters, props and dust in screen space.
// Use a curved mask for the second exposure, with a narrow penumbra on both sides.
function sweep(g: Context, w: number, h: number, phase: number, angle: number,
  paper: boolean, expose: () => void) {
  const extent = Math.hypot(w, h) * .57;
  const offset = extent * (flowCurveValue(FLOW_CURVE_DEFAULTS.cameraZoomCurve, (phase - .07) / .71) * 2 - 1);
  const sign = paper ? -1 : 1;
  const edge = offset + sign * extent * .24;
  const control = offset - sign * extent * .24;
  function curve(close: boolean) {
    g.beginPath();
    g.moveTo(edge, -extent);
    g.quadraticCurveTo(control, 0, edge, extent);
    if (close) {
      g.lineTo(-extent * 1.6, extent);
      g.lineTo(-extent * 1.6, -extent);
      g.closePath();
    }
  }
  g.save();
  g.rotate(angle);
  curve(true);
  g.clip();
  g.rotate(-angle);
  expose();
  g.restore();

  g.save();
  g.rotate(angle);
  curve(false);
  g.strokeStyle = '#181722';
  for (const width of [129, 101, 72, 54, 37, 26, 17, 12]) {
    g.globalAlpha = .053 + (129 - width) * .00062;
    g.lineWidth = width;
    g.stroke();
  }
  g.translate((paper ? -1 : 1) * 24, 0);
  curve(false);
  g.lineWidth = 4;
  g.globalAlpha = .34;
  g.strokeStyle = '#fff9ee';
  g.stroke();
  g.restore();
}

export function inkflightScene(canvas: HTMLCanvasElement) {
  const g = canvas.getContext('2d');
  if (!g) throw new Error('无法初始化浮光手迹画布');
  const lights = atmosphere();
  let song: LumiereSongInput | undefined, cues: Cue[] = [];
  let coverTones: Array<[number, number, number]> = [];
  let width = 0, height = 0, unit = 1, dirty = true;
  const layouts = new Map<Cue, { layout: Layout; thread: Thread; size: number }>();
  const invalidate = () => { layouts.clear(); dirty = true; };
  const off = onLyricEffectTransparency(id => { if (id === 'inkflight') invalidate(); });
  function setPalette(palette: readonly string[] | null | undefined) {
    coverTones = (palette ?? []).map(parseTone).filter((tone): tone is [number, number, number] => !!tone);
    dirty = true;
  }

  function resize(w: number, h: number) {
    if (w < 1 || h < 1) return;
    const dpr = Math.min(window.devicePixelRatio || 1, Math.sqrt(3_300_000 / (w * h)), 3200 / w, 2560 / h);
    const pw = Math.max(1, Math.round(w * dpr)), ph = Math.max(1, Math.round(h * dpr));
    if (pw === canvas.width && ph === canvas.height && width) return;
    canvas.width = pw;
    canvas.height = ph;
    if (g) g.imageSmoothingQuality = 'high';
    unit = Math.min(pw / 1030, ph / 1000);
    width = pw / unit;
    height = ph / unit;
    invalidate();
  }

  function draw(input: LumiereSongInput, ms: number, options: InkflightSettings, quiet: boolean) {
    if (!g || !width || !Number.isFinite(ms)) return;
    const ctx = g;
    if (song !== input) {
      song = input;
      cues = scoreInkflight(input);
      invalidate();
    }
    dirty = false;
    if (!cues.length) return;
    const motion = quiet ? 0 : options.motion / 100;
    const time = quiet ? 0 : ms / 1000;
    const depth = options.depth / 100;
    const transparent = isLyricEffectTransparent('inkflight');
    const frame = frameAt(cues, ms, motion, options);
    const { a, b, cut } = frame;
    const { phase } = cut;
    const paperFor = (cue: Cue) => options.light === 2 || (options.light === 0 && !transparent && cue.paper);
    const oldLight = paperFor(a), newLight = paperFor(b);
    canvas.classList.toggle('is-lyric-transparent', transparent);
    canvas.parentElement?.classList.toggle('is-paper', !transparent && (phase < .44 ? oldLight : newLight));
    ctx.setTransform(unit, 0, 0, unit, canvas.width / 2, canvas.height / 2);
    if (transparent) ctx.clearRect(-width / 2, -height / 2, width, height);
    const upcoming = a === b && a.end - ms < 1450 ? frame.next : undefined;
    for (const cue of layouts.keys()) {
      if (cue !== a && cue !== b && cue !== upcoming) layouts.delete(cue);
    }

    function layoutOf(context: Context, cue: Cue) {
      let item = layouts.get(cue);
      if (!item || options.size !== item.size) {
        const layout = typeset(context, cue, width, options.size / 100, unit);
        item = { layout, thread: route(cue, layout, width), size: options.size };
        layouts.set(cue, item);
      }
      return item;
    }
    const planes: Plane[] = [];
    function compose(context: Context, cue: Cue, alpha: number, exit: number) {
      if (alpha < .002) return;
      const { layout, thread } = layoutOf(context, cue);
      const lens = rig.plane(cue);
      planes.push({ cue, lens, layout, thread, alpha, exit });
    }
    const blend = smooth((cut.slide - .08) / .84);
    // 路线 6「线条引导」：先取本帧 a/b 两镜的线头位置与行进方向，再交给镜头。
    // 红线被隐藏、这一镜没有线或线头还在画外时权重为 0，镜头退回基础手持呼吸。
    const guided = options.route === 6 && !quiet && motion > 0 && !!options.thread;
    let guide: Guide | undefined;
    if (guided) {
      const ga = guideForCue(a, layoutOf(ctx, a), ms, options, width, height, quiet);
      const gb = b === a ? ga : guideForCue(b, layoutOf(ctx, b), ms, options, width, height, quiet);
      if (a === b || !gb) guide = ga ?? undefined;
      else if (!ga) guide = gb ?? undefined;
      else guide = blendGuides(ga, gb, blend, cut.slide);
    }
    const rig = camera(frame, ms, options, guide);
    // Opacity follows elapsed time. Driving it with the eased pan would
    // accelerate a second time right when the camera crosses the text.
    if (a !== b) compose(ctx, b, flowCurveValue([0.3, 0.12, 0.35, 1], (phase - .16) / .43), 0);
    const peel = ['turn', 'bank', 'dive'].includes(b.shot.move);
    compose(ctx, a, 1 - flowCurveValue([0.42, 0.02, 0.24, 1], (phase - .39) / .42), peel ? phase : 0);

    // Sample the same projected reference point as the lettering. Blending
    // the two views once keeps the window continuous across a light wipe.
    const wall = { x: 0, y: 0, yaw: 0, pitch: 0, roll: 0 };
    for (const { cue, lens } of planes) {
      const weight = planes.length === 1 ? 1 : cue === b ? blend : 1 - blend;
      wall.x += (lens.x - rig.field.x) * weight;
      wall.y += (lens.y - rig.field.y) * weight;
      wall.yaw += lens.yaw * weight;
      wall.pitch += lens.pitch * weight;
      wall.roll += lens.roll * weight;
    }
    const tone = toneAt(time, options.coverColor && coverTones.length ? coverTones : tones);
    function paint(ctx: Context, paper: boolean) {
      const dust = options.dust / 100;
      if (!transparent) lights.background(ctx, width, height, paper, wall, options, tone, time);
      lights.particles(ctx, rig.field, time, width, height, paper, dust, depth, false);
      for (const { cue, lens, layout, thread, alpha, exit } of planes) {
        const { letters } = layout;
        const duration = Math.max(1, cue.end - cue.start);
        const progress = quiet ? 1 : (ms - cue.start) / duration;
        const rule = quiet ? 1 : (ms - letters.at(-1)!.beat.at + 36) / Math.min(268, duration * .18);
        if (options.thread) drawThread(ctx, thread, lens, cue, options, ms, paper, alpha, quiet, false);
        if (options.objects) ornament(ctx, lens, layout, cue, time, paper, alpha, progress);
        for (const letter of letters) {
          drawLetter(ctx, lens, letter, cue, ms, paper, alpha, motion, depth, quiet, exit,
            cue === b ? cut.pickup : 0, options);
        }
        if (options.thread) {
          drawThread(ctx, thread, lens, cue, options, ms, paper, alpha, quiet, true);
          accents(ctx, lens, layout, cue, paper, alpha, rule);
        }
      }
      lights.particles(ctx, rig.field, time, width, height, paper, dust, depth, true);
    }
    if (oldLight === newLight || phase <= .07 || phase >= .78) {
      paint(g, phase >= .78 ? newLight : oldLight);
    } else {
      paint(g, oldLight);
      let angle = newLight ? (b.shot.bank > 0 ? .59 : -1.21) :
        (b.shot.bank > 0 ? -1.98 : -2.55);
      // 线条引导时，暗夜↔纸白的弧光改沿线头行进方向扫过。
      if (guide && guide.weight > .04 && Math.hypot(guide.ux, guide.uy) > .2) {
        angle = Math.atan2(guide.uy, guide.ux);
        angle -= Math.PI * Math.round(angle / Math.PI);
      }
      const ctx = g;
      sweep(ctx, width, height, phase, angle, newLight, () => paint(ctx, newLight));
    }
    if (!transparent && !quiet && frame.current.final) {
      const final = frame.current;
      const fade = Math.min(1750, (final.end - final.beats.at(-1)!.at) * .42);
      g.globalAlpha = smooth((ms - final.end + fade) / Math.max(1, fade));
      g.fillStyle = '#030305';
      g.fillRect(-width / 2, -height / 2, width, height);
      g.globalAlpha = 1;
    }
    // Spread printing over the hold. A light wipe may need both finishes on
    // the same word, so prepare the opposite face before the edge arrives.
    if (!quiet && a === b && motion) {
      const current = layoutOf(g, a).layout;
      if (warmNext(current, oldLight) || !upcoming) return;
      const nextLight = paperFor(upcoming);
      if (nextLight !== oldLight && warmNext(current, nextLight)) return;
      const next = layoutOf(g, upcoming).layout;
      if (!warmNext(next, nextLight, 3) && nextLight !== oldLight) warmNext(next, oldLight, 3);
    }
  }
  return {
    draw, resize, invalidate, setPalette, needsFrame: () => dirty,
    dispose() {
      off();
      layouts.clear();
      cues = [];
      song = undefined;
      canvas.width = canvas.height = 1;
    },
  };
}
