import { LETTER_ENTRIES, letterPose } from '../letterStage/motion';
import { resolveFlowEntrance } from '../letterStage/layout';
import { sandEntry, type Settings } from './settings';

const glyphs =
  typeof Intl.Segmenter === 'function' ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null;

export type GlyphTick = { start: number; end: number };
export type ArrivalTiming = { start: number; end: number; ticks?: readonly GlyphTick[] };
type FlowEntrance = ReturnType<typeof resolveFlowEntrance>;
export type PhrasePlan = { angle: number; kick: number; dx: number; dy: number };
export type PhrasePose = Pick<PhrasePlan, 'angle' | 'dx' | 'dy'> & {
  pivotX: number;
  pivotY: number;
  scale: number;
};
export type ArrivalPiece = {
  left: number;
  right: number;
  route: number;
  seed: number;
  onset: number;
  stop: number;
  start: number;
  settle: number;
  fade: number;
  enterEnd: number;
  pose: FlowEntrance & { fontSize: number; rotation: number };
};

// Lead the vocal by just over half of the gathering time. The same lead
// drives layout prefetch, phrase motion and the independent glyph clocks.
export function sandLead(settings: Settings) {
  return settings.entry >= sandEntry ? settings.gather * 0.00058 : 0;
}

export function phraseSeed(text: string, start: number) {
  let seed = Math.round(start * 1000);
  for (let i = 0; i < text.length; i++) seed = Math.imul(seed ^ text.charCodeAt(i), 16777619);
  return seed;
}

function phraseUnit(seed: number, salt: number) {
  let x = (seed ^ Math.imul(salt, 0x9e3779b1)) >>> 0;
  x ^= x >>> 16;
  x = Math.imul(x, 0x7feb352d);
  x ^= x >>> 15;
  x = Math.imul(x, 0x846ca68b);
  x ^= x >>> 16;
  return (x >>> 0) / 4294967296;
}

// Each phrase gets a seeded resting tilt and a diagonal launch from a random side.
// The tilt stays after the entrance, while the launch, radius and extra rotation
// settle out through one soft spring overshoot.
export function planPhrase(seed: number, tiltDegrees: number): PhrasePlan {
  const maxAngle = (Math.abs(tiltDegrees) * Math.PI) / 180;
  const turn = phraseUnit(seed, 1) < 0.5 ? -1 : 1;
  const angle = maxAngle ? turn * maxAngle * (0.55 + 0.45 * phraseUnit(seed, 2)) : 0;
  const kick = angle
    ? Math.sign(angle) * Math.min(0.42, Math.abs(angle) * (0.42 + 0.22 * phraseUnit(seed, 6)))
    : 0;
  const side = phraseUnit(seed, 3) < 0.5 ? 1 : -1;
  const travel = 1.36 + 0.36 * phraseUnit(seed, 4);
  const drift = (phraseUnit(seed, 5) - 0.5) * 0.36;
  const slant = angle * 0.82 + drift;
  return {
    angle,
    kick,
    dx: -side * travel * Math.cos(slant),
    dy: -side * travel * Math.sin(slant),
  };
}

export function phraseAt(
  plan: PhrasePlan,
  elapsed: number,
  duration: number,
  pivotX: number,
  pivotY: number,
): PhrasePose | undefined {
  if (duration <= 0) return { dx: 0, dy: 0, angle: plan.angle, pivotX, pivotY, scale: 1 };
  if (elapsed < 0) return undefined;
  const t = Math.min(1, elapsed / duration);
  const damping = 4.8,
    frequency = 5.8;
  const tail = Math.exp(-damping) * (Math.cos(frequency) + (damping / frequency) * Math.sin(frequency));
  const spring =
    (1 - Math.exp(-damping * t) * (Math.cos(frequency * t) + (damping / frequency) * Math.sin(frequency * t))) /
    (1 - tail);
  const rest = 1 - spring;
  return {
    dx: plan.dx * rest,
    dy: plan.dy * rest,
    angle: plan.angle + plan.kick * rest,
    pivotX,
    pivotY,
    scale: 1,
  };
}

// Every grapheme is a slice of its shaped atlas row. Its trajectory, timing and
// easing are the same ones used by the glyphs in the 重合 stage.
export function planArrival(
  ctx: CanvasRenderingContext2D,
  text: string,
  extent: number,
  seed: number,
  saltStart: number,
  settings: Settings,
  timing: ArrivalTiming,
) {
  const whole = !glyphs || /[\u0590-\u0dff]/u.test(text);
  const chars = whole ? [text] : Array.from(glyphs.segment(text), (g) => g.segment);
  const natural = Math.max(1, ctx.measureText(text).width);
  const scale = extent / natural;
  const stretch = settings.stretch * 0.01;
  const pieces: ArrivalPiece[] = [];
  const route =
    settings.entry < sandEntry
      ? 0
      : settings.entry === sandEntry
        ? 1 + Math.floor(phraseUnit(seed, 19) * 3)
        : settings.entry - sandEntry;
  // Prefix widths alone ignore pair kerning. For example "Yo" tucks the round
  // glyph under the Y's arm, so a cut at measureText("Y").width lands inside
  // the o and leaves a visible vertical slit while the slices are drawn apart.
  // Recover each glyph's shaped origin from its containing prefix, then keep
  // the slice boundary in a real ink gap (or group touching glyphs together).
  const ink: { left: number; right: number }[] = [];
  let prefix = '';
  for (let i = 0; i < chars.length; i++) {
    prefix += chars[i];
    const full = ctx.measureText(prefix);
    const single = ctx.measureText(chars[i]);
    const origin = full.width - single.width;
    ink.push({
      left: (origin - single.actualBoundingBoxLeft) * scale,
      right: (origin + single.actualBoundingBoxRight) * scale,
    });
  }
  let left = -0.17;
  for (let i = 0; i < chars.length; ) {
    let last = i;
    let groupRight = ink[i].right;
    // Kerning can make neighbouring ink boxes overlap horizontally without
    // the strokes actually touching. Those glyphs cannot be separated by any
    // vertical cut, so let them enter as one clean slice instead of splitting
    // a stroke down the middle.
    while (last + 1 < chars.length && ink[last + 1].left < groupRight + 0.02) {
      last++;
      groupRight = Math.max(groupRight, ink[last].right);
    }
    const right = last === chars.length - 1 ? extent + 0.17 : (groupRight + ink[last + 1].left) * 0.5;
    const tick = timing.ticks?.[i];
    const onset =
      tick?.start !== undefined
        ? tick.start / 1000
        : timing.start + ((timing.end - timing.start) * i) / chars.length;
    // Give every glyph a full, comfortable landing window independent of how
    // quickly its syllable is sung. Fast lines then flow instead of snapping.
    const stop =
      timing.ticks?.[last]?.end !== undefined
        ? timing.ticks[last].end / 1000
        : timing.start + ((timing.end - timing.start) * (last + 1)) / chars.length;
    const start = route ? Math.max(0, onset - sandLead(settings)) : onset;
    const settle = route
      ? Math.max(0.34, onset - start + settings.gather * 0.00042)
      : Math.max(0.5, Math.min(0.82, 0.52 + stretch * 0.14));
    const fade = route ? 0 : Math.max(0, settings.fade * 0.001);
    const base = resolveFlowEntrance(1, seed, saltStart + i * 37);
    const enterStyle =
      settings.entry === 0 ? base.enterStyle : LETTER_ENTRIES[(settings.entry - 1) % LETTER_ENTRIES.length];
    pieces.push({
      left,
      right,
      route,
      seed: phraseUnit(seed, saltStart + i + 41),
      onset,
      stop,
      start,
      settle,
      fade,
      enterEnd: start + Math.max(settle, fade),
      pose: { ...base, enterStyle, fontSize: 1, rotation: 0 },
    });
    left = right;
    i = last + 1;
  }
  return pieces;
}

// Track the actual syllable boundaries, including holds and unequal notes.
export function singingFront(parts: ArrivalPiece[], clock: number, extent: number) {
  let x = -0.26;
  for (const p of parts) {
    if (clock < p.onset) break;
    const f = Math.min(1, (clock - p.onset) / Math.max(0.025, p.stop - p.onset));
    x = p.left + (p.right - p.left) * f;
    if (f < 1) break;
  }
  const last = parts.at(-1);
  if (last && clock > last.stop) x += Math.min(0.42, (clock - last.stop) * 1.7);
  return x / Math.max(0.01, extent);
}

// Keep lyric-aligned starts for slow phrases, but avoid stacking a fast run on
// top of itself. Launches never bunch closer than this, and the soft landing
// may trail past the sung syllable without being squeezed.
const MIN_LAUNCH_GAP = 0.06;
export function relaxArrivalTiming(parts: ArrivalPiece[], after = -Infinity) {
  let previous = after;
  for (const part of parts) {
    part.start = Math.max(part.start, previous + MIN_LAUNCH_GAP);
    part.enterEnd = part.start + Math.max(part.settle, part.fade);
    previous = part.start;
  }
  return previous;
}

// Underdamped landing: the glyph eases over its target by a few percent, then
// springs back to rest. The phase is fed back into the glyph's own entrance
// trajectory, so each style carries its existing stretch, fold or swing past
// rest in its own way instead of receiving a generic bounce. The tail is
// blended home smoothly so the hand-off to the static layer has no snap.
export function landingSpring(progress: number, elasticity = 1, softness = 0.5) {
  const u = Math.max(0, Math.min(1, progress));
  if (u <= 0) return 0;
  if (u >= 1) return 1;
  const amount = Math.max(0, Math.min(3, elasticity));
  const soft = Math.max(0, Math.min(1, softness));
  const peakAt = 0.64 + 0.16 * soft;
  const wd = Math.PI / peakAt;
  // Keep the default spring as a quiet cushion rather than a visible bounce:
  // 1.4% phase carry-through at 100%, scaling linearly with the slider.
  const amountOvershoot = 0.014 * amount;
  let spring: number;
  if (amountOvershoot <= 1e-6) {
    // Zero elasticity: critically damped, monotone approach to rest.
    const a = wd;
    spring = 1 - Math.exp(-a * u) * (1 + a * u);
  } else {
    // Amount sets the target overshoot directly; softness sets the spring's
    // period (where the gentle rebound peaks inside the same landing window).
    const lnM = Math.log(amountOvershoot);
    const damping = -lnM / Math.sqrt(Math.PI * Math.PI + lnM * lnM);
    const w = wd / Math.sqrt(1 - damping * damping);
    const a = damping * w;
    spring = 1 - Math.exp(-a * u) * (Math.cos(wd * u) + (a / wd) * Math.sin(wd * u));
  }
  const tail = Math.min(0.95, peakAt + 0.08);
  const t = Math.max(0, Math.min(1, (u - tail) / (1 - tail)));
  const window = 1 - t * t * t * (t * (t * 6 - 15) + 10);
  return 1 + (spring - 1) * window;
}

// A single instanced draw for all entering glyphs, independent of the 24 pigment rows.
// Each instance carries a glyph slice (row, left, right, opacity) and its local pose
// (x, y, rotation, scaleX, scaleY) already sampled from letterPose on the CPU.
export function createFlights() {
  const flights = {
    values: new Float32Array(12 * 64),
    grains: new Float32Array(12 * 16),
    count: 0,
    mask: 0,
    gathering: 0,
  };
  function add(
    row: number,
    parts: ArrivalPiece[],
    word: { rect: number[]; shift: number },
    clock: number,
    strength: number,
    elasticity: number,
    softness: number,
    phrase?: PhrasePose,
  ) {
    flights.mask |= 1 << row;
    for (const part of parts) {
      if (clock < part.start) continue;
      const age = clock - part.start;
      let x = 0,
        y = 0,
        rotation = 0,
        scaleX = 1,
        scaleY = 1;
      const progress = Math.min(1, age / part.settle);
      if (part.route && progress < 1) {
        const loft = (1 - progress) ** 2 * strength;
        x = (part.seed - 0.5) * 0.32 * loft;
        y = (part.route === 1 ? -0.24 : 0.09) * loft;
        rotation = (part.seed - 0.5) * 0.35 * loft;
        scaleX = scaleY = 1 - 0.115 * loft;
      } else if (!part.route && age < part.settle) {
        const pose = letterPose(part.pose, landingSpring(progress, elasticity, softness), strength, true);
        x = pose.x;
        y = pose.y;
        rotation = pose.rotation;
        scaleX = pose.scaleX;
        scaleY = pose.scaleY;
      }
      const fadeProgress = part.fade > 0 ? Math.min(1, age / part.fade) : 1;
      const alpha = fadeProgress * fadeProgress * (3 - 2 * fadeProgress);
      if (phrase) {
        // The flight vertex shader places pose (x, y) relative to the middle of
        // this glyph slice. Compose the whole-phrase affine move around its pivot
        // with the glyph's own pose so both entrances run on the same clock.
        const [left, baseline, size] = word.rect;
        const mid = 0.5 * (part.left + part.right);
        const baseX = left + size * (mid + x);
        const baseY = baseline + word.shift + size * (0.28 + y);
        const px = baseX - phrase.pivotX,
          py = baseY - phrase.pivotY;
        const c = Math.cos(phrase.angle),
          s = Math.sin(phrase.angle);
        // planPhrase measures travel in glyph-height units; convert it to this word's pixel space.
        const movedX = phrase.pivotX + phrase.dx * size + phrase.scale * (c * px - s * py);
        const movedY = phrase.pivotY + phrase.dy * size + phrase.scale * (s * px + c * py);
        x = (movedX - left) / size - mid;
        y = (movedY - (baseline + word.shift)) / size - 0.28;
        rotation += phrase.angle;
        scaleX *= phrase.scale;
        scaleY *= phrase.scale;
      }
      const i = flights.count++ * 12;
      if (i >= flights.values.length) {
        const larger = new Float32Array(flights.values.length * 2);
        larger.set(flights.values);
        flights.values = larger;
      }
      const data = flights.values;
      data[i] = row;
      data[i + 1] = part.left;
      data[i + 2] = part.right;
      data[i + 3] = alpha;
      data[i + 4] = x;
      data[i + 5] = y;
      data[i + 6] = rotation;
      data[i + 7] = scaleX;
      data[i + 8] = scaleY;
      data[i + 9] = progress;
      data[i + 10] = part.route;
      data[i + 11] = part.seed;
      // Only unfinished glyphs need thousands of candidate points. The
      // remaining phrase may stay on the sheet for several more seconds.
      if (part.route && progress < 1) {
        const offset = flights.gathering++ * 12;
        if (offset >= flights.grains.length) {
          const expanded = new Float32Array(flights.grains.length * 2);
          expanded.set(flights.grains);
          flights.grains = expanded;
        }
        flights.grains.set(data.subarray(i, i + 12), offset);
      }
    }
  }
  return { flights, add };
}
