import { clamp, ease, releaseWeight, type Anchor } from './candyScore';

export const guides = ['自动编排', '贴字滑轨', '跳糖接力', '环绕侧拍', '呼吸推拉'];
const { sin, cos, PI, tanh } = Math;
export type GuideAnchor = Anchor & {
  row: number;
  depth: number;
  angle: number;
  span: number;
  featured: boolean;
  held: boolean;
};

function crossing(a: GuideAnchor, b: GuideAnchor, width: number) {
  const distance = Math.hypot((b.x - a.x) / width, (b.y - a.y) / 1000);
  const turn = a.row !== b.row || b.x - a.x < -width * 0.17;
  // The lens needs more runway when the text returns to the opposite margin.
  const room = clamp((b.onset - a.onset) / 500);
  const duration = 490 + 470 * clamp(distance * 1.35) + (turn ? 185 + 195 * room : 0);
  const hopTime = turn ? 390 + 158 * room : 265;
  return { duration, hopTime, turn, dx: (b.x - a.x) / width, dy: (b.y - a.y) / 1000 };
}

// Work entirely in song time. The camera and the leading star read the same
// printed coordinates with different shutter lengths. A seek is just a sample.
export function wordGuide(input: readonly GuideAnchor[], width: number, em: number, style: number, dir: number) {
  const words = [...input].sort((a, b) => a.onset - b.onset);
  const cuts = words.slice(1).map((b, i) => crossing(words[i], b, width));
  const cues = words.map((a, i) => {
    const before = cuts[i - 1],
      after = cuts[i];
    const next = words[i + 1];
    const stop = next ? Math.min(next.onset, Math.max(a.onset + 100, a.end) + 340) : a.end + 118;
    const hopTime = Math.max(265, before?.hopTime ?? 0, after?.hopTime ?? 0);
    const duration = Math.max(120, a.end - a.onset);
    const window = Math.max(before?.duration ?? 0, after?.duration ?? 0, 560);
    const pace = clamp((stop - a.onset - 110) / 400);
    const travel = Math.min(a.span * 0.34, width * 0.185) * ease((duration - 300) / 650);
    const size = clamp(a.span / width);
    const rest = (next?.onset ?? Infinity) - a.end;
    return { a, stop, duration, window, hopTime, pace, travel, size, rest, lead: 42 + 55 * pace };
  });
  const hop = style === 2,
    orbit = style === 3,
    breathe = style === 4;
  const first = words[0]?.onset ?? 0;
  const length = Math.max(620, (words.at(-1)?.end ?? 0) - first);
  function frame(ms: number, returnTime = 1250) {
    let total = 0,
      x = 0,
      y = 0,
      zoom = 0,
      roll = 0,
      yaw = 0,
      pitch = 0;
    const line = ease((ms - first + 200) / (length + 400));
    const sweep = dir * (2 * line - 1);
    for (const { a, stop, duration, window, pace, travel, size, lead, rest } of cues) {
      const age = ms - a.onset;
      const entry = ease(0.5 + (age + lead) / window);
      const w =
        rest > 480
          ? entry * releaseWeight(ms - a.end, Math.min(returnTime, rest))
          : entry - ease(0.5 + (ms - stop + lead) / window);
      if (w <= 0) continue;
      const p = ease((age + 130) / (duration + 290));
      const arc = sin(PI * p);
      const held = a.held || duration > 840;
      const side = held ? dir * cos(PI * p) : 0;
      const across = travel * (p * 2 - 1);
      const ax = a.x + across * cos(a.angle);
      const ay = a.y + across * sin(a.angle);
      // Short notes share a continuous tracking move. Long notes draw a
      // shallow arc with a delayed push rather than parking on the word.
      const depth = tanh(a.depth / 180);
      const proximity = (1 - 0.64 * size) * (0.69 + 0.31 * pace);
      x +=
        w *
        (ax * (style === 1 ? 0.56 : orbit ? 0.42 : 0.47) + width * (0.032 * side + (orbit ? 0.048 : 0.017) * sweep));
      y += w * (ay * (hop ? 0.58 : 0.49) + (held ? 36 * arc : 0) + (orbit ? dir * 39 * sin(PI * line) : 0));
      yaw += w * ((ax / width) * 0.22 + (orbit ? 0.29 : 0.091) * sweep + 0.113 * side);
      pitch +=
        w * (ay * 0.00032 + (orbit ? 0.141 * dir * sin(2 * PI * line) : 0.041 * depth) + (held ? 0.064 * arc : 0));
      roll += w * (0.26 * a.angle + (orbit ? 0.109 : 0.039) * sweep + 0.034 * side);
      const press =
        ease((age + 82) / (duration * 0.7 + 250)) * (rest > 480 ? 1 : 1 - ease((age - duration + 100) / 520));
      zoom +=
        w * (proximity * ((breathe ? 84 : 69) + (breathe ? 109 : 38) * press) + depth * 24 + (held ? 29 * arc : 0));
      total += w;
    }
    // Normalise overlapping exposures with a soft tail at rests. Simultaneous
    // syllables (including a wrapped word) become a single composition.
    const inv = (0.22 + total ** 4) ** -0.25;
    const strength = total * inv;
    x *= inv;
    y *= inv;
    zoom *= inv;
    roll *= inv;
    yaw *= inv;
    pitch *= inv;
    let lift = 0,
      bank = 0,
      retreat = 0;
    for (const [i, cut] of cuts.entries()) {
      const age = ms - words[i + 1].onset;
      const t = clamp(0.5 + (age + 76) / cut.duration);
      if (t <= 0 || t >= 1) continue;
      const wave = sin(PI * t) ** 2;
      const stride = clamp(Math.hypot(cut.dx, cut.dy) * 3.4);
      lift += wave * stride * (cut.turn ? 72 : hop ? 51 : 16);
      bank += wave * tanh(cut.dx * 4) * (hop ? 0.083 : 0.045);
      retreat += wave * (cut.turn ? 136 : (breathe ? 79 : 37) * stride);
    }
    return {
      strength,
      x: width * 0.26 * tanh(x / (width * 0.26)),
      y: 211 * tanh((y + strength * 93 * tanh(lift / 93)) / 211),
      zoom: zoom - strength * 141 * tanh(retreat / 141),
      yaw,
      pitch,
      roll: roll + strength * 0.098 * tanh(bank / 0.098),
    };
  }
  function tip(ms: number) {
    let x = 0,
      y = 0,
      total = 0,
      shine = 0;
    for (const { a, stop, duration, travel, hopTime } of cues) {
      const age = ms - a.onset;
      const w = ease(0.59 + age / hopTime) - ease(0.59 + (ms - stop) / hopTime);
      if (w <= 0) continue;
      const p = ease(age / duration);
      const offset = travel * (2 * p - 1);
      x += w * (a.x + offset * cos(a.angle));
      y += w * (a.y + offset * sin(a.angle) + em * 0.64);
      shine += w * (a.featured ? 0.42 : 1);
      total += w;
    }
    if (!total) return null;
    let arc = 0;
    for (const [i, cut] of cuts.entries()) {
      const t = clamp(0.59 + (ms - words[i + 1].onset) / cut.hopTime);
      arc += sin(PI * t) ** 2 * (cut.turn ? 1.45 : 1);
    }
    const jump = tanh(arc);
    return {
      x: x / total,
      y: Math.min(414, y / total + em * jump * (hop ? 0.49 : 0.29)),
      z: 45 + 109 * jump,
      alpha: clamp(shine),
      jump,
    };
  }
  return { frame, tip };
}
