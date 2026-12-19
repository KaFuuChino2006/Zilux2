import { clamp01, easeInOut } from './inkMath';
import type { StageGlyphPlacement } from './layout';

export const LETTER_ENTRIES = ['stamp', 'slide', 'lift', 'pop', 'fold', 'swing', 'spiral'] as const;

type Letter = Pick<StageGlyphPlacement,
    'enterStyle' | 'enterX' | 'enterY' | 'enterRotation' | 'enterScale' | 'fontSize' | 'rotation'>;

// A pose is relative to the typeset glyph. Phase 0 is at launch, 1 is at rest.
// Run the same trajectory backwards for departure, with a separate direction of travel.
export function letterPose(g: Letter, phase: number, strength: number, extrapolate = false): {
    x: number; y: number; rotation: number; scaleX: number; scaleY: number;
} {
    if (strength === 0 || (phase >= 1 && !extrapolate)) return {x:0, y:0, rotation:0, scaleX:1, scaleY:1};
    const t = extrapolate ? Math.max(0, phase) : clamp01(phase);
    const r = 1 - t;
    const side = g.enterX < 0 ? -1 : 1;
    const size = g.fontSize;
    const arc = 4 * t * r;
    const kick = Math.sin(Math.PI * 2 * t) * r;
    let x = g.enterX * r, y = g.enterY * r;
    let angle = g.enterRotation * r;
    let sx = 1 - (1 - g.enterScale) * r, sy = sx;

    switch (g.enterStyle) {
        case 'stamp':
            y *= -.64;
            sx = 1 + .54 * r - .23 * arc;
            sy = 1 + .82 * r - .46 * arc;
            break;
        case 'slide':
            x = side * size * (1.08 * r - .32 * arc);
            y *= .18;
            sx = 1 + .45 * r;
            sy = 1 - .25 * r;
            break;
        case 'lift':
            y = size * (.92 * r - .34 * arc);
            x *= .4;
            sy = 1 + .34 * r - .14 * arc;
            break;
        case 'pop':
            x *= .22;
            y *= .25;
            sx = sy = 1 - .68 * r + .52 * arc;
            break;
        case 'fold':
            x *= .35;
            y *= .38;
            sx = 1 - .8 * r + .24 * arc;
            sy = 1 + .46 * r - .23 * arc;
            angle += side * .35 * kick;
            break;
        case 'swing':
            angle += side * (1.05 * r - .52 * arc);
            x = side * size * (.74 * r - .36 * arc);
            y = -size * (.65 * r * r + .16 * kick);
            break;
        case 'spiral': {
            const turn = side * 2.2 * r;
            const radius = size * .84 * r;
            x = radius * Math.sin(turn);
            y = radius * Math.cos(turn);
            angle += turn;
            sx = sy = 1 - .52 * r + .19 * arc;
            break;
        }
    }
    return {x: strength*x, y: strength*y, rotation: strength*angle,
        scaleX: Math.max(.09, 1 + strength*(sx-1)), scaleY: Math.max(.09, 1 + strength*(sy-1))};
}

// 文闪保留短促的亮拍。重合按字的演唱时长压缩渐显，避免快唱时还没看清字就换句。
// 透明度只依赖播放时间，拖回半个字时也能还原到对应亮度。
export function entryOpacity(g:Pick<StageGlyphPlacement,'startTime'|'endTime'>, elapsed:number, overlapFadeSeconds?:number) {
    if (elapsed < 0) return 0;
    if (overlapFadeSeconds === undefined) return clamp01(elapsed / .055);
    if (overlapFadeSeconds <= 0) return 1;
    const syllable = Math.max(.12, g.endTime - g.startTime);
    const duration = overlapFadeSeconds * Math.min(1, syllable / .32);
    return easeInOut(clamp01(elapsed / duration));
}

export function enterLetter(g: StageGlyphPlacement, elapsed: number, strength: number, phase: number,
    overlapFadeSeconds?: number) {
    const pose = letterPose(g, phase, strength);
    return {...pose, rotation: g.rotation + pose.rotation, visible: elapsed >= 0,
        alpha: entryOpacity(g, elapsed, overlapFadeSeconds)};
}

// A new request interrupts the current turn at its actual position AND velocity.
// The closed-form critically damped solution also gives the same angle on a seek.
type Turn = {time:number; from:number; velocity:number; target:number; rate:number};
function sampleTurn(turn:Turn, time:number) {
    const dt = Math.max(0, time-turn.time);
    const distance = turn.from-turn.target;
    const slope = turn.velocity + turn.rate*distance;
    const decay = Math.exp(-turn.rate*dt);
    return {angle: turn.target + (distance+slope*dt)*decay,
        velocity: (turn.velocity - turn.rate*slope*dt)*decay};
}

export function matteTrack(cues: {start:number; end:number; angle:number}[], overlap:number) {
    const turns: Turn[] = [];
    for (const [index, cue] of cues.entries()) {
        const last = turns.at(-1);
        // Avoid consuming several short cues at the first timestamp when
        // the configured lead is longer than the spacing between syllables.
        const lead = index ? Math.min(overlap, .75 * (cue.start-cues[index-1].start)) : 0;
        const start = cue.start - lead;
        const {angle:from, velocity} = last ? sampleTurn(last, start) : {angle:0, velocity:0};
        const delta = cue.angle-from;
        const target = from + .5*Math.atan2(Math.sin(delta*2), Math.cos(delta*2));
        const duration = Math.max(.48, Math.min(2.8, cue.end-cue.start + lead*.45));
        turns.push({time:start, from, velocity, target, rate:4.7/duration});
    }
    return (time:number) => {
        let lo=0, hi=turns.length;
        while (lo < hi) {
            const mid=(lo+hi)>>>1;
            if (turns[mid].time <= time) lo=mid+1;
            else hi=mid;
        }
        return lo ? sampleTurn(turns[lo-1], time).angle : 0;
    };
}
