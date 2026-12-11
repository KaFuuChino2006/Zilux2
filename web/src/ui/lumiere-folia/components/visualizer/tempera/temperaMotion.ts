import {
    clamp01,
    easeTemperaEnter,
    easeTemperaInOut,
    easeTemperaSoftBack,
    resolveCubicBezier,
} from './temperaMotionEasing';
import { resolveTemperaEnterFrame, type TemperaEnterStyle } from './temperaEnterStyles';

// src/components/visualizer/tempera/temperaMotion.ts
// Pure absolute-time motion evaluation for Tempera. Every value is derived from the clock
// and per-glyph constants, so a seek paints exactly the frame continuous playback would.
export { clamp01, easeTemperaEnter, easeTemperaInOut, easeTemperaSoftBack, resolveCubicBezier };

export interface TemperaGlyphMotionInput {
    startTime: number;
    settleTime: number;
    /** When the grapheme stops being sung; drives the small current-glyph emphasis. */
    endTime: number;
    enterX: number;
    enterY: number;
    enterRotation: number;
    /** Whole-line entrance tilt shared by every glyph on the line; drives the camera roll. */
    lineRotation: number;
    enterScale: number;
    rotation: number;
    enterStyle: TemperaEnterStyle;
    /**
     * When the post-sung release reaches full amplitude. Bounded by the line's own duration,
     * so a glyph keeps opening up for as long as its line lasts and no longer.
     */
    releaseTime: number;
    /** Offset of this glyph from the block centre; the release scales it to widen tracking. */
    trackingX: number;
    trackingY: number;
    /** 标点：排印上要比汉字略小、略淡，否则句子里全是同样重量的块。 */
    punctuation: boolean;
}

export interface TemperaGlyphMotionFrame {
    visible: boolean;
    alpha: number;
    x: number;
    y: number;
    rotation: number;
    /** Separate axes: several entrance styles open the glyph on one axis only. */
    scaleX: number;
    scaleY: number;
    /** Offset of the first motion echo, and its opacity; both die by the settle time. */
    echoX: number;
    echoY: number;
    echoAlpha: number;
}

const CURRENT_EMPHASIS = 0.05;
/** How long the sung swell takes to fall away once the glyph is done. */
const EMPHASIS_DECAY = 0.26;
const ECHO_ALPHA = 0.5;
/**
 * Longest window the *reveal* - opacity and the motion echo - is allowed to run over.
 *
 * The settle window itself is stretched to the end of the glyph's line so the block is still
 * easing into place as the line finishes. Fading in and trailing ghost copies over that whole
 * stretch would be a different thing entirely: the type has to be readable while it travels,
 * and an echo that outlives the opening reads as a smear rather than as motion. This is the
 * cap the settle window used to carry, so any entrance short enough to predate the stretch
 * behaves exactly as it did.
 */
const MAX_REVEAL_WINDOW = 1.35;
/**
 * Longest window the glyph's *landing* spring runs over. Position and rotation keep the full
 * stretched window above, but the overshoot that makes an arrival feel weighted has to happen
 * on the beat, not across the whole line: a phrase whose entrance is stretched over three
 * seconds turned its spring into an invisible creep. Capped here, every style still lands the
 * same way it did before the settle window grew.
 */
const MAX_SETTLE_SPRING = 0.62;
/** How much wider the sung block gets. Deliberately small: this is tracking, not drift. */
const RELEASE_TRACKING = 0.055;

// Resolves one glyph's entrance plus the post-sung tracking release that keeps a finished
// line alive without breaking its layout.
// `motion` is the tuning/theme-scaled amount; 0 pins glyphs to their layout position.
export const resolveTemperaGlyphMotion = (
    glyph: TemperaGlyphMotionInput,
    time: number,
    motion: number,
    entryTime?: (progress: number) => number,
    enterStyle?: TemperaEnterStyle,
    entryMotion?: {delay: number; duration: number},
): TemperaGlyphMotionFrame => {
    const style = enterStyle ?? glyph.enterStyle;
    const window = Math.max(glyph.settleTime - glyph.startTime, 0.08);
    const elapsed = time - glyph.startTime;
    const entryElapsed = entryTime && elapsed > 0 && elapsed < window
        ? window * entryTime(elapsed / window) : elapsed;
    const linear = clamp01(entryElapsed / window);
    const excess = entryTime && elapsed > 0 && elapsed < window ? entryElapsed / window - linear : 0;
    // 文闪的「入场延后 / 收束时长」不能只推迟放大收束：位移和旋转也要一起延后、拉长，
    // 否则七种逐字入场会在闪烁那 0.3 秒里一闪而过，看起来只剩从大到小。
    const moveDelay = entryMotion ? Math.max(0, entryMotion.delay) : 0;
    const moveDuration = entryMotion ? Math.max(0.08, entryMotion.duration) : 0;
    const moveElapsed = entryMotion ? elapsed - moveDelay : 0;
    const moveLinear = entryMotion ? clamp01(moveElapsed / moveDuration) : linear;
    const travel = entryMotion
        ? 1 - easeTemperaEnter(moveLinear)
        : 1 - easeTemperaEnter(linear) - excess;
    // The landing spring runs on its own short clock so the overshoot stays a snap.
    const springLinear = entryMotion
        ? clamp01(moveElapsed / Math.max(Math.min(moveDuration, MAX_SETTLE_SPRING), 0.08))
        : clamp01(entryElapsed / Math.max(Math.min(window, MAX_SETTLE_SPRING), 0.08));
    const entrance = resolveTemperaEnterFrame(style, glyph, travel, moveLinear, springLinear);
    if (!entryMotion && excess && style !== 'stamp') {
        entrance.scaleX += (1 - glyph.enterScale) * excess;
        entrance.scaleY += (1 - glyph.enterScale) * excess;
    }
    // Opacity and the echo run on their own capped window; position and scale keep the full
    // stretched one, which is what turns a long line into one continuous move. When the
    // entrance is delayed we still reveal on the raw clock, so the glyph is already visible
    // at its offset while it waits to start moving.
    const revealElapsed = entryMotion
        ? Math.max(0, elapsed)
        : entryTime && elapsed > 0 && elapsed < window ? Math.max(entryElapsed, -entryElapsed) : entryElapsed;
    const reveal = entryMotion
        ? clamp01(elapsed / 0.22)
        : clamp01(revealElapsed / Math.min(window, MAX_REVEAL_WINDOW));
    // Alpha resolves faster than position, so the glyph is readable while it is still moving.
    const alpha = easeTemperaInOut(clamp01(reveal * 2.4));

    // Current-glyph emphasis is a small scale swell, not a painted backing block: anything
    // drawn behind the glyph would become the backdrop the inversion filter reads, which is
    // exactly what turns the effect into a colored box instead of a reaction to the artwork.
    //
    // It tracks the sung window itself - rise, hold, decay - rather than counting down from
    // the start over a synthetic length. The old form gave every glyph a pulse whether or not
    // it was ever sung, so each merged punctuation mark (zero-length by construction, since
    // the parser's words do not cover it) popped on its own.
    const sungWindow = glyph.endTime - glyph.startTime;
    const attack = Math.min(0.12, sungWindow * 0.5);
    const emphasis = sungWindow <= 0
        ? 0
        : easeTemperaInOut(clamp01((time - glyph.startTime) / Math.max(attack, 0.02)))
            * (1 - easeTemperaInOut(clamp01((time - glyph.endTime) / EMPHASIS_DECAY)));

    // Release: once a glyph has been sung the block slowly opens its tracking instead of
    // freezing. A line that finished early would otherwise sit dead for the rest of a long
    // shot. This is a rigid, centre-out expansion - no wander, no float, no rotation - because
    // a drifting glyph would contradict the deterministic typesetting the mode is built on.
    // The ramp starts at the later of "sung" and "settled" so it never fights the entrance.
    const releaseStart = Math.max(glyph.endTime, glyph.settleTime);
    const release = easeTemperaInOut(clamp01(
        (time - releaseStart) / Math.max(glyph.releaseTime - releaseStart, 0.001),
    ));
    const spread = release * clamp01(motion) * RELEASE_TRACKING;
    const driftX = glyph.trackingX * spread;
    const driftY = glyph.trackingY * spread;

    // A muted motion setting pulls the entrance back toward the resting pose instead of
    // inverting it, so `glyphMotion: 0` pins every style to its layout position.
    // 落墨沉降：字落到版面位置之后还有 0.45 秒的「墨往纸里走」——
    // 起始比最终淡一点、大一点点，然后收住。只改 alpha 与缩放，
    // 不重烘纹理，也不会动字形本身的边界框。
    // 阅读头：还没唱到的字停在 88% 的墨上，唱到之后 0.22 秒内补到满墨。
    // 效果是一道看不见的「读到这里」的界线随人声往前走——只改 alpha，零成本。
    const readT = easeTemperaInOut(clamp01((time - glyph.startTime) / 0.22));
    const readAlpha = 0.88 + 0.12 * readT;
    const settleT = easeTemperaInOut(clamp01((time - glyph.settleTime) / 0.45));
    const settleAlpha = 0.84 + 0.16 * settleT;
    const settleScale = -0.006 * (1 - settleT);
    // 标点的排印尺寸：中文排版里，逗号句号比汉字小半档、淡一点，
    // 才不会在句子里变成一个个同样重的墨块。只改缩放与 alpha，不重排版。
    const punctScale = glyph.punctuation ? 0.92 : 1;
    const amount = clamp01(motion);
    const swell = emphasis * CURRENT_EMPHASIS * amount;
    return {
        visible: time >= glyph.startTime,
        alpha: alpha * settleAlpha * readAlpha * (glyph.punctuation ? 0.88 : 1),
        x: entrance.x * motion + driftX,
        y: entrance.y * motion + driftY,
        rotation: glyph.rotation + entrance.rotation * motion,
        scaleX: (entrance.scaleX + (1 - entrance.scaleX) * (1 - amount) + swell + settleScale) * punctScale,
        scaleY: (entrance.scaleY + (1 - entrance.scaleY) * (1 - amount) + swell + settleScale) * punctScale,
        echoX: entrance.x * motion,
        echoY: entrance.y * motion,
        echoAlpha: Math.max(0, entrance.echo)
            * (1 - easeTemperaEnter(reveal)) * ECHO_ALPHA * amount,
    };
};

/**
 * Maps a shot-relative fraction onto seconds, clamped so a very short or very long shot
 * still animates at a watchable speed. This is what ties block motion to the line's pace
 * instead of to a fixed wall-clock duration.
 */
export const resolveShotPacedDuration = (
    shotDuration: number,
    fraction: number,
    minSeconds: number,
    maxSeconds: number,
) => Math.min(maxSeconds, Math.max(minSeconds, shotDuration * fraction));
