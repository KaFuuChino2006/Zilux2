import { perfOn } from '../perfProbe';
type PixiModule = typeof import('pixi.js');
import { buildPhraseArt } from './wenflashPhraseArt';
import { buildPhraseScore, type PhraseScore } from './phraseScore';
import { createWenflashKineticDecor, type WenflashKineticDecor } from './wenflashKineticDecor';
import { makeLetters, type StageGlyphView, type StagePalette } from './letters';
import type { StageGlyphPlacement } from './layout';
import { hashStageSeed, sample } from './inkMath';

export interface Phrase {
    songCard?:boolean;
    id:string; startTime:number; endTime:number; lyricEndTime:number; holdUntil:number;
    exitAt?:number; scatterAt?:number; slices:{lineIndex:number;segmentStart:number}[];
}
import { overlapFx } from '../overlapSettings';
import {
    wenflashTextColor,
    wenflashTextColorChance,
    wenflashTextColorCount,
    wenflashTextColorMode,
    wenflashInvertDark,
    wenflashInvertLight,
    wenflashBackdropMode,
    wenflashBackdropColor,
} from '../wenflashSettings';
export interface StageBracketView {
    /** Turns and travels with the shot; both ends are its children. */
    group: import('pixi.js').Container;
    /** The closing end, which travels along the line as it is sung (bracket style only). */
    right: import('pixi.js').Graphics | null;
    /** Which mark this line drew: the two ends, or the four corner crosses. */
    style: 'bracket' | 'cross';
    /** Cross style: the two horizontal rules, drawn left to right first. */
    horizontal: import('pixi.js').Graphics | null;
    /** Cross style: the two vertical rules, drawn top to bottom a beat after the horizontals. */
    vertical: import('pixi.js').Graphics | null;
    /** Half the frame's height and the corner overshoot, in writing-space pixels. */
    top: number;
    bottom: number;
    overshoot: number;
    /** Half the sentence's width, padding included, in writing-space pixels. */
    half: number;
    /** Softens the frame as the line dissolves, so it dries out with the type. */
    blur: import('pixi.js').BlurFilter;
    /** Seconds after the first word before this frame starts to open. */
    delay: number;
}

export interface StageFieldView {
    /** Short strokes flicked around each character as it lands. */
    graphics: import('pixi.js').Graphics;
}

export interface StageMaskView {
    /** A paper plate that hides the type it covers. */
    bar: import('pixi.js').Graphics;
    /** Centre of the covered word, in shot-local pixels. */
    x: number;
    y: number;
    width: number;
    height: number;
    /** Playback time the plate arrives at (a touch before the word is sung). */
    start: number;
    /** Playback time the covered word finishes; the plate leaves from here. */
    end: number;
    /** 0 slide+fade, 1 unfold from one end, 2 bloom, 3 stamp. */
    variant: number;
    /** 0 left, 1 right, 2 top, 3 bottom - the side the plate enters from. */
    direction: number;
    /** Extra distance the slide variant travels, so it starts clear of the word. */
    travel: number;
    /** The line's writing angle; the plate's long edge lies along the baseline. */
    orientation: number;
    /** When the plate was first drawn; the entrance starts here, so a late first frame still plays it. */
    shownAt?: number;
    /** 0 rectangle, 1 capsule, 2 thin rule, 3 slanted band, 4 framed band. */
    shape: number;
    /** Height fraction the band actually paints (the thin rule is a slice of the block). */
    slice: number;
    /** Shear for the slanted band, in x per unit y. */
    slant: number;
    /** Paper tone the covered glyphs are repainted to; only the type reacts, nothing else. */
    paper: string;
    /** The 2-4 glyphs under the plate. */
    covered: StageGlyphView[];
}

export interface StageUnderlineView {
    /** Turns with the sentence; the rail and its head are its children. */
    group: import('pixi.js').Container;
    /** A left-anchored rule, scaled along x as the words are sung. */
    rail: import('pixi.js').Graphics;
    /** The bright nib that rides the end of the rule. */
    head: import('pixi.js').Graphics;
    /** Half the sentence's width, so the rail starts at the left edge. */
    half: number;
    x: number;
    y: number;
    /** Softens the rule as it lets go, matching the type's exit. */
    blur: import('pixi.js').BlurFilter;
    /** Seconds after the first word before the rule starts to write. */
    delay: number;
}


export interface StageShotView {
    container:import('pixi.js').Container;
    textLayer:import('pixi.js').Container;
    shot:Phrase; glyphs:StageGlyphView[]; orientation:number;
    screenPlacement?:boolean; sampledExitOrder:'together'|'sequential'|'random';
    frameX:number; frameY:number; frameScale:number; revealDoneTime:number;
    /** One full-phrase block above the type, swept off in one pass; 文闪 only. */
    lineFlashBox: import('pixi.js').Graphics | null;
    /** Whether the phrase runs top-to-bottom, so the plate sweeps downwards. */
    lineFlashVertical: boolean;
    /** Union of the phrase's glyph ink boxes, in `lineFlashBox` local coordinates. */
    lineFlashBoxRect: {x: number; y: number; width: number; height: number} | null;
    /** Glyphs that own an ink box, ordered left to right for the line wipe. */
    lineFlashOrder: StageGlyphView[];
    /** Font size the line block expands from, used for its block-padding setting. */
    lineFlashBoxFontSize: number;
    /** Palette colours the line block can use; 文闪 only. */
    lineFlashBoxColors: {accent: string; ink: string; paper: string} | null;
    /** Cache key for the line block's redraw. */
    lineFlashBoxSignature?: string;
    /** 文闪 only: first keyword start in this shot, used by the background-invert flash. */
    invertKeywordAt: number | null;
    phraseArt: ReturnType<typeof buildPhraseArt>;
    phraseScore: PhraseScore | null;
    glyphAccents: import('pixi.js').Graphics | null;
    /** 文闪 only: shot-anchored kinetic graphics that follow the type as it moves. */
    kinetic: WenflashKineticDecor | null;
    /** 文闪 only: the sentence's marquee frame, two glow lines chasing each other. */
    marquee: {
        glow: import('pixi.js').Graphics;
        core: import('pixi.js').Graphics;
        blur: import('pixi.js').BlurFilter;
        rect: {x: number; y: number; width: number; height: number};
        fontSize: number;
    } | null;
    /** 文闪 only: one glow line under the sentence. */
    bottomLine: {
        glow: import('pixi.js').Graphics;
        core: import('pixi.js').Graphics;
        blur: import('pixi.js').BlurFilter;
        rect: {x: number; y: number; width: number; height: number};
        fontSize: number;
    } | null;
    /** Grains of ink flicked off each character as it lands; 重合 only, null elsewhere. */
    specks: import('pixi.js').Graphics | null;
    /** Colour of those grains: the palette's ink, so they read as spray off the type. */
    speckColor: string;
    /** The sentence's own frame, turned with the type; 重合 only, null elsewhere. */
    bracket: StageBracketView | null;
    /** A paper plate that sweeps across one word; 重合 only, null elsewhere. */
    mask: StageMaskView | null;
    /** The rule under the sentence, written from left to right as it is sung. */
    underline: StageUnderlineView | null;
    /** Under the type: a thin frame under each character, like a block of movable type. */
    moulds: import('pixi.js').Graphics | null;
    /** The glyphs picked to sit in a compositor's forme, as indexes into `glyphs`. */
    mouldGlyphs: number[];
    /** The disturbance field: short strokes around each character as it lands; 重合 only. */
    field: StageFieldView | null;
    progressArc: import('pixi.js').Graphics | null;
    interGlyph: import('pixi.js').Graphics | null;
    interGlyphStyles: ('ticks' | 'beads' | 'stitch' | 'rings' | 'chevron' | 'diamond')[];
    lyricMarks: import('pixi.js').Container | null;
    progressHalo: import('pixi.js').Graphics | null;
    accentColor: string;
    /** A chop mark stamped at the end of the line; 重合 only, null elsewhere. */
    seal: import('pixi.js').Graphics | null;
    sealX: number;
    sealY: number;
    sealSize: number;
    sealRotation: number;
    sealStart: number;
    sealColor: string;
}
/** Union of the phrase's measured ink boxes, in the shot container's coordinates. */
function resolveLineFlashBoxGeometry(glyphs: StageGlyphView[]) {
    let left = Infinity;
    let top = Infinity;
    let right = -Infinity;
    let bottom = -Infinity;
    let fontSize = 0;
    let colors: {accent: string; ink: string; paper: string} | null = null;
    for (const glyph of glyphs) {
        const ink = glyph.flashBoxRect;
        if (!ink) continue;
        left = Math.min(left, glyph.baseX + ink.x);
        top = Math.min(top, glyph.baseY + ink.y);
        right = Math.max(right, glyph.baseX + ink.x + ink.width);
        bottom = Math.max(bottom, glyph.baseY + ink.y + ink.height);
        fontSize = Math.max(fontSize, Number(glyph.display.style.fontSize) || 0);
        if (!colors && glyph.flashBoxColors) colors = glyph.flashBoxColors;
    }
    if (!Number.isFinite(left) || !Number.isFinite(top) || right <= left || bottom <= top) return null;
    return {
        rect: {x: left, y: top, width: right - left, height: bottom - top},
        fontSize,
        colors,
    };
}

/** Hex mix used for the overlap ink wash; palette colours are always #rrggbb. */
const mixHex = (from: string, to: string, amount: number): string => {
    const parse = (value: string) => {
        const rgb = /^rgba?\(([^)]+)\)/i.exec(value.trim());
        if (rgb) {
            const parts = rgb[1].split(/[\s,/]+/).filter(Boolean).slice(0, 3).map(part => Number.parseFloat(part));
            if (parts.length === 3 && parts.every(part => Number.isFinite(part))) return parts;
        }
        const hex = value.replace('#', '');
        const full = hex.length === 3 ? hex.split('').map(c => c + c).join('') : hex;
        return [0, 2, 4].map(index => {
            const channel = parseInt(full.slice(index, index + 2), 16);
            return Number.isFinite(channel) ? channel : 0;
        });
    };
    const a = parse(from);
    const b = parse(to);
    const channel = (index: number) => Math.min(255, Math.max(0, Math.round(a[index] + (b[index] - a[index]) * amount)));
    return `#${[0, 1, 2].map(index => channel(index).toString(16).padStart(2, '0')).join('')}`;
};

const rgbOfHex = (value: string): [number, number, number] => {
    const rgb = /^rgba?\(([^)]+)\)/i.exec(value.trim());
    if (rgb) {
        const parts = rgb[1].split(/[\s,/]+/).filter(Boolean).slice(0, 3).map(part => Number.parseFloat(part));
        if (parts.length === 3 && parts.every(Number.isFinite)) return [parts[0] / 255, parts[1] / 255, parts[2] / 255];
    }
    const hex = value.replace('#', '');
    const full = hex.length === 3 ? hex.split('').map(c => c + c).join('') : hex;
    return [0, 2, 4].map(index => {
        const channel = parseInt(full.slice(index, index + 2), 16);
        return Number.isFinite(channel) ? channel / 255 : 0;
    }) as [number, number, number];
};

const luminanceOfHex = (value: string): number => {
    const [r, g, b] = rgbOfHex(value);
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

/** The invert base must follow the backdrop that is actually painted, not the cover paper. */
const backdropLuminance = (fallbackPaper: string): number => {
    const mode = wenflashBackdropMode();
    if (mode === 'black') return 0;
    if (mode === 'white') return 1;
    if (mode === 'custom') return luminanceOfHex(wenflashBackdropColor());
    return luminanceOfHex(fallbackPaper);
};

const hslOfRgb = ([r, g, b]: [number, number, number]): [number, number, number] => {
    const max = Math.max(r, g, b), min = Math.min(r, g, b);
    const l = (max + min) / 2;
    if (max === min) return [0, 0, l];
    const d = max - min;
    const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    let h = 0;
    if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    return [h / 6, s, l];
};

const hexOfHsl = ([h, s, l]: [number, number, number]): string => {
    const hue = (h + 1) % 1;
    const sat = Math.min(1, Math.max(0, s));
    const light = Math.min(1, Math.max(0, l));
    const q = light < 0.5 ? light * (1 + sat) : light + sat - light * sat;
    const p = 2 * light - q;
    const channel = (offset: number) => {
        let t = hue + offset;
        if (t < 0) t += 1;
        if (t > 1) t -= 1;
        const value = t < 1 / 6 ? p + (q - p) * 6 * t
            : t < 1 / 2 ? q
            : t < 2 / 3 ? p + (q - p) * (2 / 3 - t) * 6
            : p;
        return Math.round(value * 255).toString(16).padStart(2, '0');
    };
    return `#${channel(1 / 3)}${channel(0)}${channel(-1 / 3)}`;
};

/** 色盘对角：保持强调色的饱和度，明度贴住封面主墨色，避免互补色在黑底上发脏。 */
const complementHex = (value: string, lightnessFrom: string): string => {
    const [h, s] = hslOfRgb(rgbOfHex(value));
    const [, , l] = hslOfRgb(rgbOfHex(lightnessFrom));
    return hexOfHsl([(h + 0.5) % 1, Math.max(0.35, s), l]);
};

/**
 * 文闪的文字异色色盘：从锚点色的色相出发，沿色环均匀铺开，再轻微错开明度，
 * 让同一句里抽中的字彼此可辨，而不是只在一个“变化色”上打转。
 */
const buildWenflashTextColorPalette = (seed: string, count: number): string[] => {
    const [h, s, l] = hslOfRgb(rgbOfHex(seed));
    const n = Math.max(2, Math.min(32, Math.round(count)));
    return Array.from({length: n}, (_, index) => {
        const hue = (h + index / n + 0.025 * Math.sin(index * 2.1)) % 1;
        const sat = Math.min(0.96, Math.max(0.55, s * 0.9 + 0.1));
        const light = Math.min(0.78, Math.max(0.42, l + ((index % 3) - 1) * 0.08));
        return hexOfHsl([hue, sat, light]);
    });
};

/**
 * 重合的歌词不再是一整块平色：整句从主墨色向强调色走一层很浅的渐变，最后一个字最暖。
 * 关键字仍然优先（`placement.color` 覆盖 tint），所以重点词不会被这层洗掉。
 */
const applyOverlapInkTint = (
    placements: StageGlyphPlacement[],
    palette: StagePalette,
    wenflash: boolean,
) => {
    if (wenflash) {
        const mode = wenflashTextColorMode();
        const chance = wenflashTextColorChance();
        const base = mode === 'custom'
            ? wenflashTextColor()
            : mode === 'complement'
                ? complementHex(palette.accent, palette.ink)
                : palette.ink;
        const seed = mode === 'custom'
            ? wenflashTextColor()
            : mode === 'complement'
                ? base
                : palette.accent;
        if (mode === 'invert') {
            // 与背景反色：亮背景先写深色，暗背景先写浅色；播放中再闪到另一色。
            // 必须用实际铺出的背景（纯黑/纯白/自定义），否则黑底会选到黑字而看不见。
            const base = backdropLuminance(palette.paper) > 0.55 ? wenflashInvertDark() : wenflashInvertLight();
            return placements.map(placement => ({...placement, color: null, tint: base}));
        }
        if (mode === 'custom' && chance <= 0.0001) {
            // 自定义纯色且异色概率为 0：整句所有字（包括重点词）都必须用这个颜色。
            // 否则 placement.color 里的重点词强调色会留下，看起来像“还有别的颜色”。
            return placements.map(placement => ({...placement, color: null, tint: base}));
        }
        if (mode === 'cover' && chance <= 0.0001) {
            // 保持原有的封面墨色渐变；只有设置概率时才按字分色。
        } else {
            const candidates = placements
                .map((placement, index) => ({placement, index}))
                .filter(({placement}) => !placement.color);
            // 按整句普通字数量抽取，而不是逐字独立抛硬币：30% 就是这一句 30% 的字，
            // 不会出现短句里一个都没有、长句里却连成一片的观感。
            const target = Math.round(candidates.length * chance);
            const ranked = candidates.map(({placement, index}) => ({
                index,
                roll: sample(hashStageSeed(
                    `${placement.rowIndex}:${placement.segmentIndex}:${placement.startTime.toFixed(3)}:${placement.char}:text-color-roll`,
                ), 0, 0),
            })).sort((a, b) => a.roll - b.roll);
            const paletteColors = buildWenflashTextColorPalette(seed, wenflashTextColorCount());
            const chosen = new Map<number, string>();
            ranked.slice(0, target).forEach((entry, index) => {
                chosen.set(entry.index, paletteColors[index % paletteColors.length]);
            });
            return placements.map((placement, index) => {
                if (placement.color) return placement;
                return {...placement, tint: chosen.get(index) ?? base};
            });
        }
    }
    const strength = overlapFx().lyricTint;
    if (!wenflash && palette.colors?.length && strength > .001) {
        const ramp = palette.colors;
        return placements.map((placement,index) => {
            const step = index / Math.max(1, placements.length - 1) * (ramp.length - 1);
            const i = Math.floor(step);
            const color = mixHex(ramp[i], ramp[i+1] ?? ramp[i], step-i);
            return {...placement, tint: mixHex(palette.ink, color, Math.min(1, strength*1.7))};
        });
    }
    const last = Math.max(1, placements.length - 1);
    return placements.map((placement, index) => ({
        ...placement,
        tint: strength > 0.001
            ? mixHex(palette.ink, palette.accent, strength * (index / last))
            : null,
    }));
};

/** Where a line is written: a seeded random spot a short way off centre, not a fixed corner.
 *
 * The offset is stable for a line (same seed, same spot on replay) but successive lines scatter
 * around the frame instead of walking a cycle, so the type never reads as pinned to the corners.
 * Keeping it within ~15% also keeps the follow camera's pan short: the corners demanded a
 * three-quarter-frame shove that read as a hard cut every line. */
const resolveOverlapAnchor = (lineIndex: number, width: number, height: number, seed: number) => {
    const index = Math.abs(lineIndex);
    const angle = sample(seed, index, 307) * Math.PI * 2;
    // Spread is the dial in the panel; the 2.2 factor opens the ring up so a mid setting already
    // reaches the edges of the frame instead of clustering around the centre.
    const radius = 0.07 + sample(seed, index, 311) * overlapFx().scatter * 2.2;
    return {x: Math.cos(angle) * radius * width, y: Math.sin(angle) * radius * height};
};

/** How often a line is written out of the stage's current angle. The turn is an accent, not the
 * rule: roughly one line in ten gets it, and the rest are written upright and are simply glided
 * to the middle by the follow camera. */
const resolveOverlapOrientation = (lineIndex: number, seed: number) => {
    const fx = overlapFx();
    const chance = Math.min(1, Math.max(0, fx.turnChance));
    const minDeg = Math.min(fx.turnMinDeg, fx.turnMaxDeg);
    const maxDeg = Math.max(fx.turnMinDeg, fx.turnMaxDeg);
    let previousPrevious = 0;
    let previous = 0;
    let turn = 0;
    for (let index = 1; index <= Math.abs(lineIndex); index += 1) {
        // No turn on this line: the stage keeps the angle it already has, so the line reads
        // upright exactly like it did before the turn accent existed.
        if (sample(seed, index, 211) >= chance) continue;
        const direction = previous !== 0 && previous === previousPrevious
            ? -previous
            : (sample(seed, index, 223) < 0.5 ? -1 : 1);
        const magnitude = (minDeg + sample(seed, index, 227) * (maxDeg - minDeg)) * Math.PI / 180;
        turn += direction * magnitude;
        previousPrevious = previous;
        previous = direction;
    }
    return lineIndex < 0 ? -turn : turn;
};

/** Lays one line out for 重合: a seeded turn about the block's own centre (positions and glyph
 * orientation together, so the line really runs at that angle), then the block is nudged to its
 * seeded spot. Rotating the block instead of the plate keeps the type at a readable size; the
 * camera does the righting, not the layout.
 *
 * The returned `bracket` is the line's own frame, in writing space: the two ends are measured
 * before the turn so they sit at the ends of the sentence, and the group is turned with the type.
 *
 * `placementIndex` is the shot's serial position in the song (paragraph * 32 + shot), not the
 * lyric line: with 拆句 on, one sung line becomes several chunks, and keying the spot on the line
 * put every chunk of it on exactly the same anchor - the chunks then read as one pile of type.
 * The turn still comes from `lineIndex`, so a split line keeps a single tilt. */
const resolveOverlapPlacement = (
    placementIndex: number,
    lineIndex: number,
    placements: StageGlyphPlacement[],
    width: number,
    height: number,
    seed: number,
): {
    placements: StageGlyphPlacement[];
    orientation: number;
    bracket: {x: number; y: number; halfWidth: number; halfHeight: number; rotation: number} | null;
    underline: {x: number; y: number; halfWidth: number; bottom: number; rotation: number} | null;
} => {
    if (!placements.length) return {placements, orientation: 0, bracket: null, underline: null};
    const wrapped = placements[0].rowIndex !== placements.at(-1)!.rowIndex;
    let minX = Number.POSITIVE_INFINITY, maxX = Number.NEGATIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY, maxY = Number.NEGATIVE_INFINITY;
    for (const placement of placements) {
        // 多行的括号和下划线包住首末行的字面，不能沿字心穿过重点词。
        const dx = wrapped ? placement.width / 2 : 0;
        const dy = wrapped ? placement.fontSize * .55 : 0;
        minX = Math.min(minX, placement.x - dx);
        maxX = Math.max(maxX, placement.x + dx);
        minY = Math.min(minY, placement.y - dy);
        maxY = Math.max(maxY, placement.y + dy);
    }
    const centerX = (minX + maxX) / 2;
    const centerY = (minY + maxY) / 2;
    const orientation = resolveOverlapOrientation(lineIndex, seed);
    const cos = Math.cos(orientation);
    const sin = Math.sin(orientation);
    const rotated = placements.map(placement => {
        const dx = placement.x - centerX;
        const dy = placement.y - centerY;
        return {
            ...placement,
            x: centerX + dx * cos - dy * sin,
            y: centerY + dx * sin + dy * cos,
            rotation: placement.rotation + orientation,
        };
    });
    let rMinX = Number.POSITIVE_INFINITY, rMaxX = Number.NEGATIVE_INFINITY;
    let rMinY = Number.POSITIVE_INFINITY, rMaxY = Number.NEGATIVE_INFINITY;
    for (const placement of rotated) {
        if (placement.x < rMinX) rMinX = placement.x;
        if (placement.x > rMaxX) rMaxX = placement.x;
        if (placement.y < rMinY) rMinY = placement.y;
        if (placement.y > rMaxY) rMaxY = placement.y;
    }
    const margin = Math.max(24, Math.min(width, height) * 0.05);
    const fx = overlapFx();
    // Where the block sits. Three ways, all measured on the block's own bounding box:
    //
    // scatter - the original seeded spot. A wide line (half-width up to ~0.3W) leaves almost no
    //   sideways room, so two clamped offsets can pile onto the same wall; that is the old look,
    //   kept for anyone who preferred it.
    // grid - shots take turns in a 2x3 grid laid on the frame; two rows is the most that still
    //   guarantees the next line cannot sit on the previous one, whatever its size, and columns
    //   step every two shots so the line after next lands beside it instead of on it.
    const boxX = (rMinX + rMaxX) / 2 - centerX, boxY = (rMinY + rMaxY) / 2 - centerY;
    const halfW = (rMaxX - rMinX) / 2, halfH = (rMaxY - rMinY) / 2;
    const reachX = Math.max(0, width / 2 - margin - halfW);
    // Asymmetric clamp: the block may be off-centre inside its own layout box, so "keep it inside
    // the frame" is not the same as "shift it at most reachX/reachY".
    const limitX = (shift: number): number => {
        const base = centerX + boxX - width / 2;
        return Math.max(margin + halfW - width / 2 - base, Math.min(width - margin - halfW - width / 2 - base, shift));
    };
    const limitY = (shift: number): number => {
        const base = centerY + boxY - height / 2;
        return Math.max(margin + halfH - height / 2 - base, Math.min(height - margin - halfH - height / 2 - base, shift));
    };
    const rowPhase = Math.floor(sample(seed, 0, 401) * 2);
    const colPhase = Math.floor(sample(seed, 0, 409) * 3);
    const grid = (index: number): {shiftX: number; shiftY: number} => {
        const step = Math.abs(index);
        const row = (step + rowPhase) % 2;
        const column = (Math.floor(step / 2) + colPhase) % 3;
        // Cell centres in frame space; ±quarter frame for the rows keeps both of them a whole
        // half-frame apart, which is as much room as a block can need.
        const cellX = (column - 1) * reachX * 0.85
            + (sample(seed, index, 307) - 0.5) * reachX * 0.15;
        const cellY = (row === 0 ? -1 : 1) * (height / 4 - margin / 2)
            + (sample(seed, index, 311) - 0.5) * height * 0.04;
        return {shiftX: limitX(cellX - boxX), shiftY: limitY(cellY - boxY)};
    };
    let spot: {shiftX: number; shiftY: number};
    if (fx.placement === 'scatter') {
        const anchor = resolveOverlapAnchor(placementIndex, width, height, seed);
        spot = {shiftX: limitX(anchor.x - boxX), shiftY: limitY(anchor.y - boxY)};
    } else {
        spot = grid(placementIndex);
    }
    const {shiftX, shiftY} = spot;
    if (perfOn()) {
        const bucket = ((window as unknown as {__overlapSpots?: {i: number; x: number; y: number; s: number; h: number; w: number; bh: number; bx: number; by: number}[]}).__overlapSpots ??= []);
        if (bucket.length < 4000) bucket.push({
            i: placementIndex,
            x: Math.round(shiftX),
            y: Math.round(shiftY),
            s: seed % 100000,
            h: Math.round(height),
            w: Math.round(rMaxX - rMinX),
            bh: Math.round(rMaxY - rMinY),
            bx: Math.round(boxX),
            by: Math.round(boxY),
        });
    }
    return {
        placements: rotated.map(placement => ({
            ...placement,
            x: placement.x + shiftX,
            y: placement.y + shiftY,
        })),
        orientation,
        bracket: {
            x: centerX + shiftX,
            y: centerY + shiftY,
            halfWidth: (maxX - minX) / 2,
            halfHeight: (maxY - minY) / 2,
            rotation: orientation,
        },
        underline: {
            x: centerX + shiftX,
            y: centerY + shiftY,
            halfWidth: (maxX - minX) / 2,
            // The rule sits below the writing frame's own bottom edge, in the sentence's frame.
            bottom: (maxY - minY) / 2 + Math.max(5, (placements[0]?.fontSize ?? 16) * 0.18),
            rotation: orientation,
        },
    };
};

/**
 * Picks one contiguous run of glyphs and the plate that covers it. The run length is random per
 * line (two to four characters), and the plate is measured from the real glyph boxes so it
 * wraps the whole word - a single character gives a short square, four give a long bar. The plate
 * rides the line's rotation, so it reads as a mask laid on the type rather than a UI rectangle.
 */
const resolveOverlapMask = (
    pixi: PixiModule,
    lineIndex: number,
    glyphs: StageGlyphView[],
    palette: StagePalette,
    seed: number,
    orientation: number,
): StageMaskView | null => {
    const fx = overlapFx();
    if (!fx.showMask || glyphs.length === 0) return null;
    if (sample(seed, lineIndex, 401) >= fx.maskChance) return null;
    const count = glyphs.length;
    const minSpan = Math.min(2, count);
    const maxSpan = Math.min(4, count);
    const span = minSpan + Math.floor(sample(seed, lineIndex, 409) * (maxSpan - minSpan + 1));
    const first = Math.min(count - span, Math.floor(sample(seed, lineIndex, 413) * (count - span + 1)));
    const covered = glyphs.slice(first, first + span);
    const originX = covered.reduce((sum, glyph) => sum + glyph.baseX, 0) / span;
    const originY = covered.reduce((sum, glyph) => sum + glyph.baseY, 0) / span;
    const cos = Math.cos(orientation);
    const sin = Math.sin(orientation);
    let minX = Number.POSITIVE_INFINITY, maxX = Number.NEGATIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY, maxY = Number.NEGATIVE_INFINITY;
    let fontSize = 0;
    for (const glyph of covered) {
        // Measure in the line's own writing frame, so the plate's long edge runs along the
        // baseline instead of cutting across a turned line as a screen-aligned box would.
        const dx = glyph.baseX - originX;
        const dy = glyph.baseY - originY;
        const localX = dx * cos + dy * sin;
        const localY = -dx * sin + dy * cos;
        const halfWidth = glyph.display.width / 2;
        const halfHeight = glyph.display.height / 2;
        minX = Math.min(minX, localX - halfWidth);
        maxX = Math.max(maxX, localX + halfWidth);
        minY = Math.min(minY, localY - halfHeight);
        maxY = Math.max(maxY, localY + halfHeight);
        fontSize = Math.max(fontSize, glyph.display.height);
    }
    const pad = Math.max(4, fontSize * 0.08);
    const width = maxX - minX + pad * 2;
    const height = maxY - minY + pad * 2;
    const centreX = (minX + maxX) / 2;
    const centreY = (minY + maxY) / 2;
    const x = originX + centreX * cos - centreY * sin;
    const y = originY + centreX * sin + centreY * cos;
    const direction = Math.floor(sample(seed, lineIndex, 419) * 4) % 4;
    // Four seeded entrances so consecutive masks do not all arrive the same way.
    const variant = Math.floor(sample(seed, lineIndex, 421) * 4) % 4;
    // Five cuts of the same band: proof rectangle, capsule, thin rule, slanted strip, framed
    // band. The ellipse was dropped — over a line of type it read as a smudge, not a gesture.
    const shape = Math.floor(sample(seed, lineIndex, 431) * 5) % 5;
    const slice = shape === 2 ? 0.34 : 1;
    const slant = (sample(seed, lineIndex, 433) - 0.5) * 0.36;
    const travel = (direction < 2 ? width : height) * 0.62 + 36;
    const start = Math.min(...covered.map(glyph => glyph.motion.startTime));
    // The plate holds until the line is sung out, not just until its own fragment is: only then
    // does it begin to fade.
    const end = Math.max(...glyphs.map(glyph => glyph.motion.endTime));
    const bar = new pixi.Graphics();
    // A translucent accent band, nothing more. The inversion is applied to the glyphs it covers
    // (see the frame pass), so arcs, trails, specks and the ruler underneath are only tinted,
    // never inverted. Keyword glyphs are left alone entirely.
    const fill = {color: palette.accent, alpha: 1};
    if (shape === 1) {
        bar.roundRect(-width / 2, -height / 2, width, height, Math.min(height / 2, width * 0.18)).fill(fill);
    } else if (shape === 2) {
        const h = height * slice;
        bar.rect(-width / 2, -h / 2, width, h).fill(fill);
    } else if (shape === 3) {
        const shear = slant * height / 2;
        bar.poly([
            -width / 2 - shear, -height / 2,
            width / 2 - shear, -height / 2,
            width / 2 + shear, height / 2,
            -width / 2 + shear, height / 2,
        ]).fill(fill);
    } else {
        bar.rect(-width / 2, -height / 2, width, height).fill(fill);
        if (shape === 4) {
            bar.rect(-width / 2, -height / 2, width, height)
                .stroke({color: palette.ink, width: 1.6, alpha: 0.9, alignment: 0.5});
        }
    }
    bar.position.set(x, y);
    bar.rotation = orientation;
    bar.visible = false;
    return {
        bar, x, y, width, height, start, end, variant, direction, travel, orientation,
        shape, slice, slant, paper: palette.paper, covered,
    };
};

export function buildPhrase(pixi: typeof import('pixi.js'), shot:Phrase, placements: StageGlyphPlacement[],
    options: {programSeed:string; glyphsOnly:boolean; width:number; height:number; shotIndex:number;
        fontWeight:number; fontFamily:string; palette:StagePalette; baseFontSize:number; arrangement:string;
        followingLine?:number; seed:number}):StageShotView {
    const {Container,Graphics} = pixi;
    const {width,height,shotIndex,fontWeight,fontFamily,palette,baseFontSize,arrangement,seed:shotSeed} = options;
    const decorate = !options.glyphsOnly;
    const kinetic = decorate ? null : createWenflashKineticDecor(pixi,palette,shotSeed,{width,height});
    const shotContainer = new Container();
    const glowLayer = new Container(), textLayer = new Container(), keywordLayer = new Container();
    const marqueeLayer = decorate ? null : new Container();
    const flashBoxLayer = decorate ? undefined : new Container();
    const glyphAccents = decorate ? null : new Graphics();
    const specks = decorate && overlapFx().specks ? new Graphics() : null;
    if (kinetic) shotContainer.addChild(kinetic.container);
    shotContainer.addChild(glowLayer);
    if (flashBoxLayer) shotContainer.addChild(flashBoxLayer);
    if (glyphAccents) shotContainer.addChild(glyphAccents);
    shotContainer.addChild(textLayer,keywordLayer);
    if (marqueeLayer) shotContainer.addChild(marqueeLayer);
    if (specks) shotContainer.addChild(specks);
    const placementIndex = shotIndex;
    const placement = !options.glyphsOnly
        ? resolveOverlapPlacement(
            placementIndex,
            shot.slices[0]?.lineIndex ?? shotIndex,
            placements, width, height,
            hashStageSeed(options.programSeed),
        )
        : {placements, orientation: 0, bracket: null, underline: null};
    const placedGlyphs = applyOverlapInkTint(placement.placements, palette, options.glyphsOnly);
    const invertKeywordAt = options.glyphsOnly && wenflashTextColorMode() === 'invert'
        ? (() => {
            const starts = placement.placements.filter(glyph => glyph.color).map(glyph => glyph.startTime);
            return starts.length ? Math.min(...starts) : null;
        })()
        : null;
    let bracket: StageBracketView | null = null;
    const lineIndex = shot.slices[0]?.lineIndex ?? shotIndex;
    const accentSeed = hashStageSeed(options.programSeed);
    if (decorate && placement.bracket && overlapFx().showBracket
        && sample(accentSeed, lineIndex, 271) < overlapFx().bracketChance) {
        const frame = placement.bracket;
        const group = new Container();
        group.position.set(frame.x, frame.y);
        group.rotation = frame.rotation;
        const half = frame.halfWidth + 14;
        const top = -(frame.halfHeight + 10);
        const bottom = frame.halfHeight + 10;
        const arm = Math.min(16, Math.max(8, frame.halfHeight * 0.6));
        const stroke = {width: 1.1, color: palette.ink, alpha: 1, cap: 'round' as const, join: 'round' as const};
        // Two marks share this slot. The default is the pair of ends: the opening end stays
        // at the start of the sentence, the closing end is moved by the frame pass as the
        // lyric is sung, so the frame opens along the words instead of appearing whole.
        // The alt is a crop-mark frame - four sides that overshoot their corners, like the
        // registration crosses a print shop draws around a plate. It is revealed by a mask
        // that walks left to right on the same progress, so both read as one gesture.
        const cross = sample(accentSeed, lineIndex, 331) < overlapFx().bracketCrossChance;
        const overshoot = 13;
        let right: import('pixi.js').Graphics | null = null;
        let horizontal: import('pixi.js').Graphics | null = null;
        let vertical: import('pixi.js').Graphics | null = null;
        if (cross) {
            // The two axes are separate beats, not one box: the horizontals are ruled
            // first, left to right, and the verticals follow top to bottom a beat later,
            // the way a compositor would lay a register frame down in two passes.
            horizontal = new Graphics();
            vertical = new Graphics();
            group.addChild(horizontal, vertical);
        } else {
            const left = new Graphics();
            left.moveTo(arm, top).lineTo(0, top).lineTo(0, bottom).lineTo(arm, bottom)
                .stroke(stroke);
            left.position.x = -half;
            right = new Graphics();
            right.moveTo(-arm, top).lineTo(0, top).lineTo(0, bottom).lineTo(-arm, bottom)
                .stroke(stroke);
            // Starts closed against the opening end; the frame pass walks it outwards.
            right.position.x = -half;
            group.addChild(left, right);
        }
        // The frame is drawn on the paper as ink too: when the line is let go it should
        // soften and dry out with the glyphs instead of staying razor sharp beside them.
        const blur = new pixi.BlurFilter({strength: 0, quality: 2, resolution: 1});
        group.alpha = 0;
        // Behind the type but in front of the paper: the frame is drawn around the line, not
        // over it.
        shotContainer.addChildAt(group, 3);
        // Not everything on the page arrives on the same beat: each mark waits its own
        // seeded turn inside the stagger window, so a line assembles instead of snapping.
        const delay = overlapFx().stagger * sample(accentSeed, lineIndex, 311);
        bracket = {group, right, style: cross ? 'cross' : 'bracket', horizontal, vertical, top, bottom, overshoot, half, blur, delay};
    }
    let underline: StageUnderlineView | null = null;
    if (decorate && placement.underline && overlapFx().showUnderline
        && sample(accentSeed, lineIndex, 277) < overlapFx().underlineChance) {
        const frame = placement.underline;
        const group = new Container();
        group.position.set(frame.x, frame.y);
        group.rotation = frame.rotation;
        const rail = new Graphics();
        rail.moveTo(0, 0).lineTo(frame.halfWidth * 2, 0)
            .stroke({width: 1.6, color: palette.ink, alpha: 0.55, cap: 'round'});
        rail.position.set(-frame.halfWidth, frame.bottom);
        const head = new Graphics();
        head.circle(0, 0, 1.9).fill({color: palette.accent, alpha: 0.95});
        head.position.set(-frame.halfWidth, frame.bottom);
        const blur = new pixi.BlurFilter({strength: 0, quality: 2, resolution: 1});
        group.addChild(rail, head);
        group.alpha = 0;
        // Under the type, on the same paper as the frame.
        shotContainer.addChildAt(group, 3);
        const delay = overlapFx().stagger * sample(accentSeed, lineIndex, 313);
        underline = {group, rail, head, half: frame.halfWidth, x: frame.x, y: frame.y, blur, delay};
    }

const glyphs = makeLetters(pixi, placedGlyphs, {textLayer,keywordLayer,glowLayer,flashBoxLayer,
    fontWeight,fontFamily,palette,glowAll:options.glyphsOnly});
    const lineGeometry = flashBoxLayer ? resolveLineFlashBoxGeometry(glyphs) : null;
    const phraseArt = lineGeometry
        ? buildPhraseArt(pixi, shotContainer, textLayer, shotSeed, lineGeometry.rect, lineGeometry.fontSize,
            arrangement === 'vertical', glyphs[0].fill, palette.accent, Math.min(...glyphs.map(g => g.motion.startTime)),
            (glyphs.find(g => /[\p{L}\p{N}]/u.test(g.display.text)) ?? glyphs[0]).display,
            glyphs.map(g => g.motion.startTime).sort((a, b) => a-b))
        : null;
    const phraseScore = lineGeometry && sample(shotSeed, 0, 1747) < 0.68
        ? buildPhraseScore(new Graphics(), glyphs, lineGeometry.rect, lineGeometry.fontSize, arrangement === 'vertical')
        : null;
    if (phraseScore) shotContainer.addChildAt(phraseScore.pen, shotContainer.getChildIndex(textLayer));
    const lineFlashOrder = lineGeometry
        ? glyphs.slice().sort((a, b) => (
            (a.baseX + (a.flashBoxRect?.x ?? 0)) - (b.baseX + (b.flashBoxRect?.x ?? 0))
        ))
        : [];
    const lineFlashBox = lineGeometry ? new Graphics() : null;
    if (lineFlashBox && flashBoxLayer) {
        lineFlashBox.visible = false;
        flashBoxLayer.addChild(lineFlashBox);
    }
    // 跑马框：两条辉光线沿整句墨迹框追逐。几何只在这里取一次，逐帧只重画线。
    const marquee = lineGeometry && marqueeLayer ? (() => {
        const glow = new Graphics();
        const blur = new pixi.BlurFilter({strength: 0, quality: 2, resolution: 1});
        blur.padding = 24;
        glow.filters = [blur];
        const core = new Graphics();
        glow.visible = core.visible = false;
        marqueeLayer.addChild(glow, core);
        return {glow, core, blur, rect: lineGeometry.rect, fontSize: lineGeometry.fontSize};
    })() : null;
    // 底部光线：一条同色辉光线画在整句下方，和跑马框共用一层。
    const bottomLine = lineGeometry && marqueeLayer ? (() => {
        const glow = new Graphics();
        const blur = new pixi.BlurFilter({strength: 0, quality: 2, resolution: 1});
        blur.padding = 24;
        glow.filters = [blur];
        const core = new Graphics();
        glow.visible = core.visible = false;
        marqueeLayer.addChild(glow, core);
        return {glow, core, blur, rect: lineGeometry.rect, fontSize: lineGeometry.fontSize};
    })() : null;
    // Under the type: one hairline block per character, the way a compositor sets type
    // into a forme. It is drawn under the text so the character sits in the box rather than
    // on top of a rectangle, and it uses the rendered bounds so a turned glyph's box turns
    // with it.
    const overlap = overlapFx();
    let moulds: import('pixi.js').Graphics | null = null;
    const mouldGlyphs: number[] = [];
    if (decorate && overlap.showMould && glyphs.length > 0
        && sample(accentSeed, lineIndex, 357) < overlap.mouldChance) {
        // A forme is never the whole sentence: the compositor sets one short run of type
        // into the box and leaves the rest on the page. Two or three adjacent characters,
        // picked per line, read as a deliberate selection rather than a grid over the type.
        const span = Math.min(glyphs.length, 2 + Math.floor(sample(accentSeed, lineIndex, 361) * 2));
        const start = Math.min(
            glyphs.length - span,
            Math.floor(sample(accentSeed, lineIndex, 359) * Math.max(1, glyphs.length - span + 1)),
        );
        for (let index = start; index < start + span; index += 1) mouldGlyphs.push(index);
        moulds = new Graphics();
        shotContainer.addChildAt(moulds, 3);
    }
    // The disturbance field: each character, as it lands, flicks a few very short
    // strokes out around itself. They are particles only in behaviour - a handful of
    // hairlines, deterministic per line, that drift out, turn a little and fade. Nothing
    // is simulated frame to frame, so scrubbing back replays the same field.
    let field: StageFieldView | null = null;
    if (decorate && overlap.showField && glyphs.length > 0
        && sample(accentSeed, lineIndex, 371) < overlap.fieldChance) {
        const graphics = new Graphics();
        shotContainer.addChild(graphics);
        field = {graphics};
    }
    // A chop mark at the end of the line: a small square, inked in the accent, stamped
    // with a quick press once the last character has landed. It is drawn as strokes rather
    // than a glyph so it needs no font and reads at any size.
    let seal: import('pixi.js').Graphics | null = null;
    let sealX = 0;
    let sealY = 0;
    let sealSize = 0;
    let sealRotation = 0;
    let sealStart = 0;
    if (decorate && overlap.showSeal && glyphs.length > 0
        && sample(accentSeed, lineIndex, 367) < overlap.sealChance) {
        // The seal belongs at the bottom-right corner of the *last character*, not at the
        // bounding box of the whole line: measure inside the line's own writing frame, then
        // rotate that corner back onto the stage. Using the stage-space max X/Y made the
        // chop drift off the last glyph whenever the line was turned or parked far from
        // the centre.
        const last = glyphs[glyphs.length - 1];
        let centreX = 0;
        let centreY = 0;
        for (const glyph of glyphs) {
            centreX += glyph.baseX;
            centreY += glyph.baseY;
        }
        centreX /= glyphs.length;
        centreY /= glyphs.length;
        const theta = placement.orientation;
        const cos = Math.cos(theta);
        const sin = Math.sin(theta);
        sealSize = Math.max(15, Math.min(30, baseFontSize * 0.42));
        const half = baseFontSize * 0.5;
        const gap = sealSize * 0.5 + 5;
        const dx = last.baseX - centreX;
        const dy = last.baseY - centreY;
        const localX = dx * cos + dy * sin + half + gap;
        const localY = -dx * sin + dy * cos + half + gap;
        sealX = centreX + localX * cos - localY * sin;
        sealY = centreY + localX * sin + localY * cos;
        sealRotation = (sample(accentSeed, lineIndex, 369) - 0.5) * 0.24;
        sealStart = Math.max(...glyphs.map(glyph => glyph.motion.endTime)) - 0.04;
        seal = new Graphics();
        shotContainer.addChild(seal);
    }
    // Above the type: the plate inverts whatever it covers. Its box is measured in the
    // line's own writing frame, so a turned or vertical line is wrapped along the baseline
    // rather than by a screen-aligned box cutting across it.
    const mask = decorate
        ? resolveOverlapMask(
            pixi,
            shot.slices[0]?.lineIndex ?? shotIndex,
            glyphs,
            palette,
            hashStageSeed(options.programSeed),
            placement.orientation,
        )
        : null;
    // Under the type: the plate is a tinted ground the glyphs are knocked out of. Drawn on
    // top it would wash the paper-toned glyphs back into the band and the inversion would
    // disappear, which is exactly what a 55% film does.
    if (mask) shotContainer.addChildAt(mask.bar, 0);

shotContainer.pivot.set(width/2,height/2);
    const penStyles = ['ticks', 'beads', 'stitch', 'rings', 'chevron', 'diamond'] as const;
    const interGlyphStyles = decorate ? penStyles.filter((style, index) =>
        sample(accentSeed, lineIndex, 953 + index * 47) < overlap[`${style}Chance`]) : [];
    const progressArc = decorate && overlap.showProgressArc && glyphs.length
        && sample(accentSeed, lineIndex, 1291) < overlap.progressArcChance
        ? new Graphics() : null;
    const progressHalo = progressArc ? new Graphics() : null;
    const interGlyph = glyphs.length && interGlyphStyles.length ? new Graphics() : null;
    if (interGlyph) shotContainer.addChild(interGlyph);
    let lyricMarks: import('pixi.js').Container | null = null;
    if (decorate && overlap.showLyricMarks && glyphs.length
        && sample(accentSeed, lineIndex, 817) < 0.45) {
        const nextLine = options.followingLine;
        if (nextLine !== undefined) {
            const here = resolveOverlapAnchor(placementIndex, width, height, accentSeed);
            const there = resolveOverlapAnchor(placementIndex + 1, width, height, accentSeed);
            const unit = Math.min(32, Math.max(12, baseFontSize * 0.33));
            lyricMarks = new Container();
            lyricMarks.addChild(
                new Graphics().roundRect(-1.02, -0.18, 0.42, 0.42, 0.05).fill({color: palette.ink, alpha: 0.28}),
                new Graphics().poly([-0.71, -0.26, 0.04, -0.26, 0.19, -0.1, 0.19, 0.24, -0.71, 0.24])
                    .fill({color: palette.ink, alpha: 0.48}),
                new Graphics().poly([-0.12, -0.32, 0.46, -0.32, 0.79, 0, 0.46, 0.32, -0.12, 0.32])
                    .fill(mixHex(palette.accent, palette.paper, 0.28)),
            );
            lyricMarks.rotation = Math.atan2(there.y - here.y, there.x - here.x);
            lyricMarks.scale.set(unit);
            shotContainer.addChild(lyricMarks);
        }
    }
    if (progressArc && progressHalo) {
        const blur = new pixi.BlurFilter({strength: 3.5, quality: 3, resolution: 1});
        blur.padding = 16;
        progressHalo.filters = [blur];

        shotContainer.addChild(progressHalo, progressArc);
    }

    return {
        shot, glyphs, textLayer, container:shotContainer, orientation:placement.orientation,
        frameX:0,frameY:0,frameScale:1,screenPlacement:placedGlyphs[0]?.screenPlacement,
        revealDoneTime:Math.max(shot.startTime,...glyphs.map(g=>g.motion.settleTime)),
        sampledExitOrder:sample(accentSeed,lineIndex,7841)<.33?'sequential':sample(accentSeed,lineIndex,7841)<.66?'random':'together',
        lineFlashBox,
        lineFlashVertical: arrangement === 'vertical',
        lineFlashBoxRect: lineGeometry?.rect ?? null,
        lineFlashOrder,
        lineFlashBoxFontSize: lineGeometry?.fontSize ?? 0,
        lineFlashBoxColors: lineGeometry?.colors ?? null,
        invertKeywordAt,
        phraseArt,
        phraseScore,
        glyphAccents,
        kinetic,
        marquee,
        bottomLine,
        specks,
        speckColor: palette.ink,
        bracket,
        mask,
        underline,
        moulds,
        mouldGlyphs,
        field,
        progressArc,
        interGlyph,
        interGlyphStyles,
        lyricMarks,
        progressHalo,
        accentColor: palette.accent,
        seal,
        sealX,
        sealY,
        sealSize,
        sealRotation,
        sealStart,
        sealColor: palette.accent,

    };
}
