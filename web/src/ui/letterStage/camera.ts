import { overlapFx } from '../overlapSettings';
import { clamp01, easeInOut } from './inkMath';

/** The push breathes with the line instead of sitting at one focal length: it rests slightly
 * wider at the first character, swells through the middle, and settles again on the last one.
 * While a finished line is left holding through an instrumental gap it relaxes further, so the
 * next line's push-in lands as a fresh breath rather than a constant magnification. All of it is
 * read from the overlap settings so the panel can retune the breath without rebuilding. */
const FOLLOW_GAP_SECONDS = 2.4;
// Lines are written at a seeded spot up to ~15% off centre and a shot's own camera can pan the
// plate by another ~0.1, so the clamp only has to stop a pathological layout from throwing the
// stage; it is deliberately loose so a real line is always centred outright rather than being
// cut short of the middle (which read as the camera aiming at the pivot, not the type).
const FOLLOW_MAX_SHIFT_X = 0.5;
const FOLLOW_MAX_SHIFT_Y = 0.5;
/** One line as the follow camera sees it: the glyph layout anchor plus the drift the shot's own
 * plate has accumulated this frame (its camera path and breathing), in viewport pixels.
 *
 * The plate offset matters: the glyphs are laid out once and stay put inside the shot, but the
 * shot camera pans that whole plate by up to ~16% of the frame while the line is sung. Aiming
 * only at the layout anchor left the line sliding off centre as it played. */
export interface StageFollowSource {
    screenPlacement?: boolean;
    glyphs: readonly {
        baseX: number; baseY: number;
        /** Text node, when the caller has one: used to measure the line's footprint. */
        display?: {width: number; height: number; scale: {x: number; y: number}};
        motion: {startTime: number; settleTime?: number; enterRotation?: number; lineRotation?: number};
    }[];
    /** 文闪的曲目信息需要同时看清整行，镜头不追到最后一个字。 */
    songCard?: boolean;
    offsetX?: number;
    offsetY?: number;
    /** Shot camera zoom applied about the viewport centre. */
    scale?: number;
    /** Quarter turns the line was written at; the camera rolls by the negative of this. */
    orientation?: number;
    /** 文闪：整句共享的出场角，镜头先跟着它倾斜，再回正到水平。 */
    roll?: number;
    rollStart?: number;
    rollEnd?: number;
}

/** 文闪的链式排版会一路向下/向右延伸，镜头必须能跟着走出第一屏，不能再套重合的
 * 半屏防呆钳制，也不吃重合的「常驻推近」缩放。 */
export interface StageFollowOptions {
    /** 把当前字拉到画面中央的力度；文闪用 1 精确居中。 */
    gain?: number;
    /** false 时不钳制平移量，允许镜头跟出画面。 */
    clamp?: boolean;
    /** 覆盖呼吸缩放；文闪固定 1，只做平移。 */
    zoom?: number;
}

/** Where the camera should be looking: a point that travels along the line as it is sung.
 *
 * A Gaussian kernel over the glyph onsets keeps the target on the character currently being
 * sung without stepping from word to word: it glides continuously from the first character to
 * the last, so a long line slides left-to-right through the frame while it plays. The weights
 * are normalised against the nearest glyph, so an instrumental tail cannot underflow to zero
 * (which used to snap the camera back to dead centre mid-gap) - the target simply rests on the
 * last character that was sung.
 *
 * The shot's own plate drift and zoom are folded in afterwards: the glyphs are laid out once,
 * but the shot camera pans the whole plate while the line plays, and the follow has to aim at
 * where the type actually is this frame.
 */
export function resolveLyricAnchor(
    source: StageFollowSource,
    time: number,
    width: number, height: number,
    options?: StageFollowOptions,
) {
    const { glyphs } = source;
    if (!glyphs.length) return {x: 0, y: 0};
    let first = Number.POSITIVE_INFINITY;
    let last = Number.NEGATIVE_INFINITY;
    let nearest = Number.POSITIVE_INFINITY;
    for (const glyph of glyphs) {
        const startTime = glyph.motion.startTime;
        if (startTime < first) first = startTime;
        if (startTime > last) last = startTime;
        const distance = time - startTime;
        const squared = distance * distance;
        if (squared < nearest) nearest = squared;
    }
    // A fast line needs a wider kernel or the target jumps between characters; a slow one can
    // sit tight on the character being sung.
    const sigma = Math.max(0.55, (last - first) * 0.22);
    const falloff = 2 * sigma * sigma;
    let weight = 0;
    let x = 0;
    let y = 0;
    for (const glyph of glyphs) {
        const distance = time - glyph.motion.startTime;
        const sample = source.songCard ? 1 : Math.exp(-(distance * distance - nearest) / falloff);
        weight += sample;
        x += glyph.baseX * sample;
        y += glyph.baseY * sample;
    }
    x /= weight;
    y /= weight;
    // The plate offset is added after the layout centre, so the camera tracks the type where it
    // actually is on screen this frame. The shot zoom scales glyph offsets about the viewport
    // centre, so it is applied first.
    const shotScale = source.scale ?? 1;
    x = (x - width / 2) * shotScale + width / 2 + (source.offsetX ?? 0);
    y = (y - height / 2) * shotScale + height / 2 + (source.offsetY ?? 0);
    // Pull the tracked point all the way to the middle. The clamp only stops a pathological
    // layout from throwing the stage.
    const gain = options?.gain ?? overlapFx().followGain;
    // A random screen placement supplies the framing point. Follow the moving
    // sung glyph relative to that point, with the same zoom as the live camera.
    let frameX = width / 2, frameY = height / 2;
    if (source.screenPlacement) {
        const onset = glyphs.find(glyph => glyph.motion.startTime === first)!;
        const zoom = Math.max(.01, options?.zoom ?? 1);
        // Keep the sampled screen position at first exposure, then hand the
        // framing back to normal lyric tracking, including for one-glyph shots.
        const pickup = Math.max(.12, Math.min(.42, (onset.motion.settleTime ?? first + .3) - first));
        const entryWeight = 1 - easeInOut((time - first) / pickup);
        frameX += entryWeight * (onset.baseX - frameX) / zoom;
        frameY += entryWeight * (onset.baseY - frameY) / zoom;
    }
    const shiftX = (frameX - x) * gain;
    const shiftY = (frameY - y) * gain;
    if (options?.clamp === false) return {x: shiftX, y: shiftY};
    return {
        x: Math.max(-width * FOLLOW_MAX_SHIFT_X, Math.min(width * FOLLOW_MAX_SHIFT_X, shiftX)),
        y: Math.max(-height * FOLLOW_MAX_SHIFT_Y, Math.min(height * FOLLOW_MAX_SHIFT_Y, shiftY)),
    };
}

/** When the line's type actually starts appearing: the first glyph's onset, not the shot's
 * clock. Bridging and tiling can open a shot well before its first character is sung, and a
 * blend anchored on the shot start would be over before anything was on screen - that is why
 * the quarter turn only seemed to happen on some lines. */
export function resolveFollowStart(
    source: StageFollowSource,
    fallback: number,
) {
    let first = Number.POSITIVE_INFINITY;
    for (const glyph of source.glyphs) {
        if (glyph.motion.startTime < first) first = glyph.motion.startTime;
    }
    return Number.isFinite(first) ? first : fallback;
}

/** 文闪的入场旋转是一个瞬态：文字落位后转正，镜头也应跟着回正。
 * 逐字随机角不能直接取整句平均，否则正负会互相抵消；按当前正在唱的字做高斯加权，
 * 每个字再乘自己的入场衰减，镜头就会跟着这一笔的倾斜滚过去，字转正时回正。 */
/** Whole-line entrance roll, damped to zero as the line settles.
 *
 * 文闪 gives every glyph on a line one shared `lineRotation`; the camera counters that single
 * angle so the sentence reads level while it rotates. It deliberately does not chase each
 * glyph's own entrance tilt, so the horizon does not wobble per character. This stays a pure
 * function of `time` for seeking. */
export function resolveFollowRoll(source: StageFollowSource, time: number): number {
    const glyphs = source.glyphs;
    if (!glyphs.length) return 0;
    const start = source.rollStart ?? Math.min(...glyphs.map(glyph => glyph.motion.startTime));
    const end = source.rollEnd ?? Math.max(...glyphs.map(glyph => glyph.motion.settleTime ?? glyph.motion.startTime + 0.5));
    const span = Math.max(0.08, end - start);
    const progress = clamp01((time - start) / span);
    const envelope = 1 - progress * progress * (3 - 2 * progress);
    return (source.roll ?? 0) * envelope;
}

/** Breathing focal length for one line, 0..1 in playback time.
 *
 * The swell is a half sine over the sung span, so it is widest exactly at the line's first and
 * last character and deepest in the middle; the tail then relaxes toward the gap focal length.
 * Everything is a function of `time`, so seeking and rebuilding land on the same frame. */
const resolveFollowZoom = (
    glyphs: readonly {motion: {startTime: number}}[],
    time: number, start: number,
) => {
    let last = start;
    for (const glyph of glyphs) {
        const startTime = glyph.motion.startTime;
        if (startTime > last) last = startTime;
    }
    const span = Math.max(last - start, 0.35);
    const progress = clamp01((time - start) / span);
    const bell = Math.sin(Math.PI * progress) ** 2;
    const tail = clamp01((time - last) / FOLLOW_GAP_SECONDS);
    const relax = tail * tail * (3 - 2 * tail);
    const fx = overlapFx();
    const rest = fx.zoomRest - 1;
    return 1 + rest + fx.zoomSwell * bell - fx.zoomRelax * relax;
};

/** Focal length for a line that is too small or too large in frame.
 *
 * 文闪的链式排版会让句子在画面里忽长忽短：短句只占一小块，长句会一路伸出屏幕。镜头除了
 * 跟着唱字平移，还要按这一句当前占画面的比例推拉：占得少就推近，占得多就拉远，让每一句
 * 都落在差不多的视觉分量上。只统计已经出现的字，所以句子越长镜头越往后退，是连续推拉，
 * 不是等整句排完再跳一下。平移目标仍由 resolveLyricAnchor 决定。 */
const FOLLOW_TARGET_FILL = 0.62;
export const COVERAGE_ZOOM_MIN = 0.55;
export const COVERAGE_ZOOM_MAX = 1.25;
export function resolveLyricCoverageZoom(
    source: StageFollowSource,
    time: number,
    width: number,
    height: number,
) {
    let minX = Number.POSITIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;
    let counted = 0;
    for (const glyph of source.glyphs) {
        if (!source.songCard && glyph.motion.startTime > time + 0.35) continue;
        const display = glyph.display;
        if (!display) continue;
        const scaleX = Math.abs(display.scale.x) || 1;
        const scaleY = Math.abs(display.scale.y) || 1;
        const halfWidth = (display.width / scaleX) * 0.5;
        const halfHeight = (display.height / scaleY) * 0.5;
        if (!Number.isFinite(halfWidth) || !Number.isFinite(halfHeight)) continue;
        minX = Math.min(minX, glyph.baseX - halfWidth);
        maxX = Math.max(maxX, glyph.baseX + halfWidth);
        minY = Math.min(minY, glyph.baseY - halfHeight);
        maxY = Math.max(maxY, glyph.baseY + halfHeight);
        counted += 1;
    }
    if (!counted) return 1;
    const shotScale = source.scale ?? 1;
    const coverage = Math.max(
        ((maxX - minX) * shotScale) / Math.max(1, width),
        ((maxY - minY) * shotScale) / Math.max(1, height),
    );
    if (!Number.isFinite(coverage) || coverage < 0.001) return 1;
    const zoom = FOLLOW_TARGET_FILL / coverage;
    if (source.songCard) return Math.min(COVERAGE_ZOOM_MAX, .74 / coverage);
    return Math.max(COVERAGE_ZOOM_MIN, Math.min(COVERAGE_ZOOM_MAX, zoom));
}

/** Follow frame for a line: the point the camera should be looking at right now, plus the
 * breathing focal length. The runtime springs its live position toward this every frame, so the
 * move along a line and the move onto the next line come out of the same smooth motion. */
export function resolveLyricFollow(
    current: StageFollowSource,
    time: number, start: number, width: number, height: number,
    options?: StageFollowOptions,
) {
    const target = resolveLyricAnchor(current, time, width, height, options);
    return {
        x: target.x,
        y: target.y,
        zoom: options?.zoom ?? resolveFollowZoom(current.glyphs, time, start),
    };
}
