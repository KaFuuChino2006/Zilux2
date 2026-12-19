import { sample } from './inkMath';
import { LETTER_ENTRIES } from './motion';
import type { WenflashLineDirection, WenflashLineDirectionMode } from '../wenflashSettings';

export type StageSegment = {wordIndex?:number; spaceBefore?:boolean; char: string; startTime: number; endTime: number; color?: string | null};
type StageMeasureContext = {canvas: CanvasRenderingContext2D; face: string; weight: number};
type StageGraphicShape = 'burst' | 'ring' | 'wave';
export type StageGlyphPlacement = StageSegment & {
    gap?: number; x: number; y: number; width: number; fontSize: number; rotation: number;
    lineIndex: number; rowIndex: number; segmentIndex: number;
    enterScale: number; enterRotation: number; enterX: number; enterY: number;
    lineRotation: number; enterStyle: typeof LETTER_ENTRIES[number];
    settleTime: number; releaseTime: number; trackingX: number; trackingY: number;
    screenPlacement?: boolean; tint?: string | null;
};
export type StageLineAnchor = {left:number; bottom:number; lineLeft:number; lineRight:number;
    lineTop:number; lineBottom:number; centerX:number; centerY:number; fontSize:number};
const isStageLayoutSegment = (s: StageSegment) => !!s.char.trim();
type StageFlowGlyph = StageSegment & {
    lineIndex: number;
    segmentIndex: number;
    gap: number;
    width: number;
};

/** Whitespace contributes to the advance without making a sprite or stealing a beat. */
function collectStageLineGlyphs(ctx: StageMeasureContext, segments: StageSegment[], lineIndex: number,
    fontSize: number): StageFlowGlyph[] {
    ctx.canvas.font = ctx.weight + ' ' + fontSize + 'px ' + ctx.face;
    const result: StageFlowGlyph[] = [];
    let gap = 0;
    segments.forEach((segment, segmentIndex) => {
        const width = ctx.canvas.measureText(segment.char).width;
        if (!isStageLayoutSegment(segment)) {
            if (result.length) gap += width;
            return;
        }
        if (segment.spaceBefore && result.length) gap = Math.max(gap, ctx.canvas.measureText(' ').width);
        result.push({...segment, lineIndex, segmentIndex: segment.wordIndex ?? segmentIndex, width, gap});
        gap = 0;
    });
    return result;
}

// Choose the accent once per phrase so seeking restores exactly the same typography.
const varyFlowGlyphSizes = (glyphs: StageFlowGlyph[], fontSize: number, seed: number) => {
    const letters = glyphs.filter(glyph => /[\p{L}\p{N}]/u.test(glyph.char));
    const accent = letters.length >= 2 && sample(seed, 0, 503) < 0.6
        ? letters[Math.floor(sample(seed, 0, 509) * letters.length) % letters.length]
        : null;
    return glyphs.map((glyph, index) => {
        const scale = glyph === accent ? 1.32 : accent ? 0.88 + sample(seed, index, 521) * 0.12 : 1;
        return {...glyph, width: glyph.width * scale, fontSize: fontSize * scale};
    });
};

export const glyphEntranceSalt = (line: number, index: number) => line * 997 + index * 37 + 7;
export const graphicEntranceSalt = (index: number) => index * 991 + 7;
export const randomGlyphEntryAngle = (seed: number, salt: number, magnitude: number) =>
    (sample(seed, salt, 167) - 0.5) * 2 * magnitude;

export const resolveFlowEntrance = (
    fontSize: number,
    seed: number,
    salt: number,
    extraRotation = 0,
    lineRotation = 0,
) => {
    const baseAngle = Math.PI / 2;
    const baseMagnitude = fontSize * .6;
    const spread = (sample(seed, salt, 149) - 0.5) * 1.7;
    const magnitude = baseMagnitude * (0.55 + sample(seed, salt, 151) * 1.05);
    const angle = baseAngle + spread;
    return {
        enterX: Math.cos(angle) * magnitude,
        enterY: Math.sin(angle) * magnitude,
        enterRotation: (sample(seed, salt, 157) - 0.5) * 0.7
            + randomGlyphEntryAngle(seed, salt, extraRotation)
            + lineRotation,
        lineRotation,
        enterScale: 0.6 + sample(seed, salt, 163) * 0.3,
        enterStyle: LETTER_ENTRIES[
            Math.floor(sample(seed, salt, 193) * LETTER_ENTRIES.length)
            % LETTER_ENTRIES.length
        ],
    };
};

/** 整句共享的入场旋转：同一句所有字拿同一个角度，镜头跟随才有稳定的倾斜。 */
export const resolveLineEntranceRotation = (seed: number, lineIndex: number, magnitude: number): number => {
    if (!(magnitude > 0)) return 0;
    return (sample(seed, lineIndex * 977 + 31, 173) - 0.5) * 2 * magnitude;
};

const pushFlowPlacement = (
    placements: StageGlyphPlacement[],
    input: Omit<StageGlyphPlacement, 'settleTime' | 'releaseTime' | 'trackingX' | 'trackingY'>,
) => {
    placements.push({
        ...input,
        settleTime: input.endTime,
        releaseTime: 0,
        trackingX: 0,
        trackingY: 0,
    });
};

/** 图形排版按阅读顺序分布在环、波形或放射线上。 */
const layoutGraphicFlow = (options: {
    lines: StageSegment[][];
    ctx: StageMeasureContext;
    baseFontSize: number;
    seed: number;
    width: number;
    height: number;
    centerX: number;
    centerY: number;
    shape: StageGraphicShape;
    entryRotation?: number;
    lineRotation?: number;
}): StageGlyphPlacement[] => {
    const count = options.lines.reduce((total, segments) => total + segments.reduce(
        (sum, segment) => sum + Number(isStageLayoutSegment(segment)),
        0,
    ), 0);
    if (count === 0) return [];
    const areaWidth = options.width * 0.8;
    const areaHeight = options.height * 0.76;
    const minDim = Math.min(areaWidth, areaHeight);
    let fontSize = Math.min(options.baseFontSize, areaHeight * 0.18);
    if (options.shape === 'ring') {
        fontSize = Math.min(
            fontSize,
            (Math.PI * 2 * minDim * 0.33) / Math.max(1, count) * 0.92,
        );
    } else if (options.shape === 'wave') {
        fontSize = Math.min(
            fontSize,
            (areaWidth * 0.76) / Math.max(1, count) * 0.92,
        );
    } else {
        const spokes = Math.min(6, Math.max(3, Math.ceil(count / 4)));
        const perSpoke = Math.ceil(count / spokes);
        const startR = minDim * 0.10;
        const maxR = minDim * 0.36;
        const stepR = perSpoke > 1 ? (maxR - startR) / (perSpoke - 1) : maxR * 0.2;
        fontSize = Math.min(fontSize, stepR * 0.82);
    }
    fontSize = Math.max(18, fontSize);
    const glyphs = varyFlowGlyphSizes(options.lines.flatMap((segments, lineIndex) => collectStageLineGlyphs(
        options.ctx,
        segments,
        lineIndex,
        fontSize,
    )), fontSize, options.seed);
    const n = glyphs.length;
    const placements: StageGlyphPlacement[] = [];
    const spokes = Math.min(6, Math.max(3, Math.ceil(n / 4)));
    const perSpoke = Math.ceil(n / spokes);
    const startR = minDim * 0.10;
    const maxR = minDim * 0.36;
    const stepR = perSpoke > 1 ? (maxR - startR) / (perSpoke - 1) : 0;
    glyphs.forEach((glyph, index) => {
        let x = options.centerX;
        let y = options.centerY;
        let rotation = 0;
        if (n > 1 && options.shape === 'ring') {
            const angle = -Math.PI / 2 + (index / n) * Math.PI * 2;
            const radius = minDim * 0.33;
            x = options.centerX + Math.cos(angle) * radius;
            y = options.centerY + Math.sin(angle) * radius;
            // 保持字正立，只随环切线轻微倾斜；整字旋转会让下半圈倒过来。
            rotation = Math.sin(angle) * 0.18;
        } else if (n > 1 && options.shape === 'wave') {
            const span = areaWidth * 0.76;
            const phase = (index / (n - 1)) * Math.PI * 2 * 1.15;
            x = options.centerX - span / 2 + (index / (n - 1)) * span;
            y = options.centerY + Math.sin(phase) * Math.min(areaHeight * 0.14, span * 0.09);
            rotation = Math.cos(phase) * 0.16;
        } else if (n > 1) {
            const spoke = index % spokes;
            const ring = Math.floor(index / spokes);
            const angle = -Math.PI / 2 + (spoke / spokes) * Math.PI * 2;
            const radius = startR + ring * stepR;
            x = options.centerX + Math.cos(angle) * radius;
            y = options.centerY + Math.sin(angle) * radius;
            // 放射只负责位置，字仍保持正立，避免下半圈倒字。
            rotation = Math.sin(angle) * 0.12;
        }
        const lineTilt = resolveLineEntranceRotation(options.seed, glyph.lineIndex, options.lineRotation ?? 0);
        const entrance = resolveFlowEntrance(
            fontSize,
            options.seed,
            graphicEntranceSalt(index),
            options.entryRotation ?? 0,
            lineTilt,
        );
        pushFlowPlacement(placements, {
            char: glyph.char,
            rowIndex: 0,
            lineIndex: glyph.lineIndex,
            segmentIndex: glyph.segmentIndex,
            x,
            y,
            width: glyph.width,
            rotation,
            startTime: glyph.startTime,
            endTime: glyph.endTime,
            fontSize: glyph.fontSize,
            color: glyph.color,
            ...entrance,
        });
    });
    return placements;
};

const LINE_DIRECTIONS: WenflashLineDirection[] = [
    'south', 'southeast', 'east', 'northeast', 'north', 'northwest', 'west', 'southwest',
];

const resolveChainedDirection = (
    options: {
        seed: number;
        lineDirection?: WenflashLineDirection;
        lineDirectionMode?: WenflashLineDirectionMode;
    },
    lineOrdinal: number,
    lineClock: number,
): WenflashLineDirection => {
    const base = Math.max(0, LINE_DIRECTIONS.indexOf(options.lineDirection ?? 'south'));
    if (options.lineDirectionMode === 'rotate') {
        return LINE_DIRECTIONS[(base + lineOrdinal) % LINE_DIRECTIONS.length];
    }
    if (options.lineDirectionMode === 'random') {
        const salt = lineClock * 17 + lineOrdinal * 131 + 29;
        return LINE_DIRECTIONS[Math.floor(sample(options.seed, salt, 251) * LINE_DIRECTIONS.length)];
    }
    return LINE_DIRECTIONS[base];
};

/**
 * 「随机切换」档的时间轴：整首歌被切成一段段随机时长，
 * 段与段在「方向链」和「画面随机」之间交替，两种样式各自有自己的时长范围。
 * 方向链那一段只抽一个方向，整段都用它，不按句连成链。
 * 用歌词绝对时间做锚点，重播、拖动、重新分镜都不会跳。
 */
export const resolveShufflePhase = (
    seed: number,
    ranges: {
        direction: {min: number; max: number};
        random: {min: number; max: number};
    },
    clockSeconds: number,
    directionOnly = false,
): {placement: 'direction' | 'random'; direction: WenflashLineDirection; span: number} => {
    const clampRange = (range: {min: number; max: number}) => {
        const min = Math.max(0.5, Math.min(20, range.min));
        return {min, max: Math.max(min, Math.min(20, range.max))};
    };
    const clock = Number.isFinite(clockSeconds) ? Math.max(0, clockSeconds) : 0;
    let start = 0;
    let previousDirection = -1;
    for (let index = 0; ; index += 1) {
        const placement = directionOnly || index % 2 === 0 ? 'direction' : 'random';
        const {min, max} = clampRange(placement === 'direction' ? ranges.direction : ranges.random);
        const span = min + (max - min) * sample(seed, index * 977 + 41, 263);
        const draw = sample(seed, index * 613 + 77, 269);
        let direction = Math.floor(draw * LINE_DIRECTIONS.length);
        if (directionOnly && previousDirection >= 0) {
            direction = Math.floor(draw * (LINE_DIRECTIONS.length - 1));
            if (direction >= previousDirection) direction++;
        }
        if (clock < start + span) return {placement, span, direction: LINE_DIRECTIONS[direction]};
        previousDirection = direction;
        start += span;
    }

};

/**
 * 文闪链式排版：一整句保持为一个整体，下一句的首字接在上一句末字的左边缘下方。
 * 不换行、不缩放适配屏幕；每句唱完/出画面都由舞台裁切，不做摄像机跟随。
 */
const layoutChainedFlow = (options: {
    lines: StageSegment[][];
    ctx: StageMeasureContext;
    baseFontSize: number;
    seed: number;
    width: number;
    height: number;
    direction: 'horizontal' | 'vertical';
    previousLineAnchor?: StageLineAnchor | null;
    linePlacement?: 'follow' | 'direction' | 'random' | 'shuffle' | 'timed-direction';
    lineDirection?: WenflashLineDirection;
    lineDirectionMode?: WenflashLineDirectionMode;
    lineShuffleDirMin?: number;
    lineShuffleDirMax?: number;
    lineShuffleRandMin?: number;
    lineShuffleRandMax?: number;
    lineShuffleSeed?: number;
    entryRotation?: number;
    lineRotation?: number;
}): StageGlyphPlacement[] => {
    const active = options.lines
        .map((segments, lineIndex) => ({segments, lineIndex}))
        .filter(entry => entry.segments.some(isStageLayoutSegment));
    if (active.length === 0) return [];

    const placements: StageGlyphPlacement[] = [];
    let anchor = options.previousLineAnchor ?? null;
    active.forEach((entry, lineOrdinal) => {
        const glyphs = varyFlowGlyphSizes(collectStageLineGlyphs(
            options.ctx,
            entry.segments,
            entry.lineIndex,
            options.baseFontSize,
        ), options.baseFontSize, options.seed + entry.lineIndex * 997);
        if (glyphs.length === 0) return;

        const fontSize = options.baseFontSize;
        const gap = Math.max(2, fontSize * 0.18);
        const totalWidth = glyphs.reduce((sum, glyph) => sum + glyph.gap + glyph.width, 0);
        const totalHeight = glyphs.reduce((sum, glyph) => sum + glyph.gap + glyph.fontSize * 1.06, 0);
        let cursorX: number;
        let cursorY: number;
        let placement = options.linePlacement ?? 'follow';
        const timedDirection = placement === 'timed-direction';
        const shuffling = placement === 'shuffle';
        let shuffleDirection: WenflashLineDirection | null = null;
        const onset = Math.min(...glyphs.map(glyph => glyph.startTime));
        if (shuffling || timedDirection) {
            const phase = resolveShufflePhase(options.lineShuffleSeed ?? options.seed, {
                direction: {min: options.lineShuffleDirMin ?? 3, max: options.lineShuffleDirMax ?? 6},
                random: {min: options.lineShuffleRandMin ?? 3, max: options.lineShuffleRandMax ?? 6},
            }, onset, timedDirection);
            placement = phase.placement;
            shuffleDirection = phase.direction;
        }
        // 随机切换档里如果这一段是方向链、但这一句前面还没有落点（歌的第一句），
        // 就不要退回画面正中，改用画面随机，免得整句突然跳到中间。
        if (shuffling && placement === 'direction' && !anchor) placement = 'random';
        const randomPlacement = placement === 'random';
        const directionPlacement = placement === 'direction';
        if (randomPlacement) {
            // 每句落在画面内的随机位置；用句子的绝对时间做盐，保证整首歌每一句都不同，
            // 又不会因为分镜重建、拖动或重播而跳位。仅靠行号的话每个镜头都从 0 开始，
            // 整首只会重复那几个点。
            const margin = Math.max(16, fontSize * 0.45);
            const lineClock = Math.round((onset) * 1000);
            const salt = lineClock * 31;
            const positionSeed = options.lineShuffleSeed ?? options.seed;
            const maxHeight = Math.max(...glyphs.map(glyph => glyph.fontSize));
            const maxWidth = Math.max(...glyphs.map(glyph => glyph.width));
            if (options.direction === 'horizontal') {
                const spanX = Math.max(0, options.width - totalWidth - margin * 2);
                const spanY = Math.max(0, options.height - maxHeight - margin * 2);
                cursorX = margin + sample(positionSeed, salt, 211) * spanX;
                cursorY = margin + maxHeight / 2 + sample(positionSeed, salt, 223) * spanY;
            } else {
                const spanX = Math.max(0, options.width - maxWidth - margin * 2);
                const spanY = Math.max(0, options.height - totalHeight - margin * 2);
                cursorX = margin + (maxWidth - glyphs[0].width) / 2 + sample(positionSeed, salt, 227) * spanX;
                cursorY = margin + fontSize / 2 + sample(positionSeed, salt, 229) * spanY;
            }
        } else if (directionPlacement && anchor) {
            const lineClock = Math.round((glyphs[0]?.startTime ?? 0) * 1000);
            const direction = shuffleDirection ?? resolveChainedDirection(options, lineOrdinal, lineClock);
            if (options.direction === 'horizontal') {
                switch (direction) {
                    case 'north':
                        cursorX = anchor.left;
                        cursorY = anchor.lineTop - gap - fontSize / 2;
                        break;
                    case 'northeast':
                        cursorX = anchor.lineRight + gap;
                        cursorY = anchor.lineTop - gap - fontSize / 2;
                        break;
                    case 'east':
                        cursorX = anchor.lineRight + gap;
                        cursorY = anchor.centerY;
                        break;
                    case 'southeast':
                        cursorX = anchor.lineRight + gap;
                        cursorY = anchor.lineBottom + gap + fontSize / 2;
                        break;
                    case 'south':
                        cursorX = anchor.left;
                        cursorY = anchor.bottom + gap + fontSize / 2;
                        break;
                    case 'southwest':
                        cursorX = anchor.lineLeft - gap - totalWidth;
                        cursorY = anchor.lineBottom + gap + fontSize / 2;
                        break;
                    case 'west':
                        cursorX = anchor.lineLeft - gap - totalWidth;
                        cursorY = anchor.centerY;
                        break;
                    default:
                        cursorX = anchor.lineLeft - gap - totalWidth;
                        cursorY = anchor.lineTop - gap - fontSize / 2;
                        break;
                }
            } else {
                switch (direction) {
                    case 'north':
                        cursorX = anchor.left;
                        cursorY = anchor.lineTop - gap - totalHeight + fontSize / 2;
                        break;
                    case 'northeast':
                        cursorX = anchor.lineRight + gap;
                        cursorY = anchor.lineTop - gap - totalHeight + fontSize / 2;
                        break;
                    case 'east':
                        cursorX = anchor.lineRight + gap;
                        cursorY = anchor.centerY - totalHeight / 2 + fontSize / 2;
                        break;
                    case 'southeast':
                        cursorX = anchor.lineRight + gap;
                        cursorY = anchor.lineBottom + gap + fontSize / 2;
                        break;
                    case 'south':
                        cursorX = anchor.left;
                        cursorY = anchor.bottom + gap + fontSize / 2;
                        break;
                    case 'southwest':
                        cursorX = anchor.lineLeft - gap - fontSize;
                        cursorY = anchor.lineBottom + gap + fontSize / 2;
                        break;
                    case 'west':
                        cursorX = anchor.lineLeft - gap - fontSize;
                        cursorY = anchor.centerY - totalHeight / 2 + fontSize / 2;
                        break;
                    default:
                        cursorX = anchor.lineLeft - gap - fontSize;
                        cursorY = anchor.lineTop - gap - totalHeight + fontSize / 2;
                        break;
                }
            }
        } else if (anchor) {
            cursorX = anchor.left;
            cursorY = anchor.bottom + gap + fontSize / 2;
        } else if (options.direction === 'horizontal') {
            cursorX = options.width / 2 - totalWidth / 2;
            cursorY = options.height / 2;
        } else {
            cursorX = options.width / 2;
            cursorY = options.height / 2 - totalHeight / 2 + fontSize / 2;
        }

        // 方向链接完可能把整句顶出画面（从靠边的落点再往 north / northeast 接就会这样），
        // 整句看不见等于歌词丢了；把这一句整体拉回画布内，最多只偏离锚点一点点。
        if (directionPlacement && anchor && !shuffling && !timedDirection) {
            const edge = Math.max(8, fontSize * 0.25);
            if (options.direction === 'horizontal') {
                const minX = edge;
                const maxX = Math.max(minX, options.width - totalWidth - edge);
                const minY = edge + fontSize / 2;
                const maxY = Math.max(minY, options.height - edge - fontSize / 2);
                cursorX = Math.min(Math.max(cursorX, minX), maxX);
                cursorY = Math.min(Math.max(cursorY, minY), maxY);
            } else {
                const minX = edge + fontSize / 2;
                const maxX = Math.max(minX, options.width - edge - fontSize / 2);
                const minY = edge + fontSize / 2;
                const maxY = Math.max(minY, options.height - edge - totalHeight + fontSize / 2);
                cursorX = Math.min(Math.max(cursorX, minX), maxX);
                cursorY = Math.min(Math.max(cursorY, minY), maxY);
            }
        }

        let verticalTop = cursorY - fontSize / 2;
        let lastX = cursorX;
        let lastY = cursorY;
        let lineLeft = Number.POSITIVE_INFINITY;
        let lineRight = Number.NEGATIVE_INFINITY;
        let lineTop = Number.POSITIVE_INFINITY;
        let lineBottom = Number.NEGATIVE_INFINITY;
        const columnCenterX = cursorX + glyphs[0].width / 2;
        const lineTilt = resolveLineEntranceRotation(options.seed, entry.lineIndex, options.lineRotation ?? 0);
        glyphs.forEach((glyph, glyphIndex) => {
            const entrance = resolveFlowEntrance(
                fontSize,
                options.seed,
                glyphEntranceSalt(entry.lineIndex, glyphIndex),
                options.entryRotation ?? 0,
                lineTilt,
            );
            if (options.direction === 'horizontal') cursorX += glyph.gap;
            else verticalTop += glyph.gap;
            const x = options.direction === 'horizontal' ? cursorX + glyph.width / 2 : columnCenterX;
            const y = options.direction === 'horizontal' ? cursorY : verticalTop + glyph.fontSize / 2;
            pushFlowPlacement(placements, {
                gap: glyph.gap,
                screenPlacement: randomPlacement,
                char: glyph.char,
                rowIndex: lineOrdinal,
                lineIndex: glyph.lineIndex,
                segmentIndex: glyph.segmentIndex,
                x,
                y,
                width: glyph.width,
                rotation: 0,
                startTime: glyph.startTime,
                endTime: glyph.endTime,
                fontSize: glyph.fontSize,
                color: glyph.color,
                ...entrance,
            });
            if (options.direction === 'horizontal') cursorX += glyph.width;
            else verticalTop += glyph.fontSize * 1.06;
            lastX = x;
            lastY = y;
            lineLeft = Math.min(lineLeft, x - glyph.width / 2);
            lineRight = Math.max(lineRight, x + glyph.width / 2);
            lineTop = Math.min(lineTop, y - glyph.fontSize / 2);
            lineBottom = Math.max(lineBottom, y + glyph.fontSize / 2);
        });

        const last = glyphs[glyphs.length - 1];
        anchor = {
            left: lastX - last.width / 2,
            bottom: lastY + last.fontSize / 2,
            lineLeft,
            lineRight,
            lineTop,
            lineBottom,
            centerX: (lineLeft + lineRight) / 2,
            centerY: (lineTop + lineBottom) / 2,
            fontSize,
        };
    });
    return placements;
};


export function arrangementFor(value:'mixed'|'vertical'|'horizontal'|'graphic',line:number) {
    return value==='mixed' ? (line%2 ? 'vertical' : 'horizontal') : value;
}

// 重合的长句仍然是一镜。只重排字的位置，不拆时间轴，也不改变重点词。
function overlapRows(letters: StageGlyphPlacement[], advances: number[], gaps: number[],
    width: number, height: number, preferred: number) {
    // 镜头默认会放大到约 1.45 倍，还会向正在唱的字平移，窄窗也要留出跟随余量。
    const maxWidth = Math.min(width * .43, height * .86);
    const maxHeight = height * .36;
    const leading = 1.24;
    const words: {start:number; end:number; width:number}[] = [];
    for (let i = 0; i < letters.length; i++) {
        const word = words.at(-1);
        const join = i > 0 && (letters[i].segmentIndex === letters[i-1].segmentIndex
            || /^[，。！？、：；…,.!?:;）】》」』”’]/u.test(letters[i].char)
            || /[（【《「『“‘]$/u.test(letters[i-1].char));
        // 单个超长词也能折行；普通英文单词和中文分词保持完整。
        if (word && join && (word.width + gaps[i] + advances[i]) * preferred <= maxWidth) {
            word.end++;
            word.width += gaps[i] + advances[i];
        } else {
            words.push({start:i, end:i+1, width:advances[i]});
        }
    }
    const wrap = (limit: number) => {
        const rows: typeof words = [];
        for (const word of words) {
            const row = rows.at(-1);
            if (row && row.width + gaps[word.start] + word.width <= limit) {
                row.width += gaps[word.start] + word.width;
                row.end = word.end;
            } else rows.push({...word});
        }
        return rows;
    };
    // 先找能放进上下两句各自区域的最大字号，再平衡行宽，避免末行只剩一两个字。
    let unit = preferred;
    let rows = wrap(maxWidth / unit);
    if (unit * (1 + leading * (rows.length - 1)) > maxHeight) {
        let low = 0, high = unit;
        for (let i = 0; i < 12; i++) {
            const mid = (low + high) / 2;
            const count = wrap(maxWidth / mid).length;
            if (mid * (1 + leading * (count - 1)) <= maxHeight) low = mid;
            else high = mid;
        }
        unit = low;
        rows = wrap(maxWidth / unit);
    }
    if (rows.length > 1) {
        let low = Math.max(...words.map(word => word.width)), high = maxWidth / unit;
        for (let i = 0; i < 10; i++) {
            const mid = (low + high) / 2;
            if (wrap(mid).length > rows.length) low = mid;
            else high = mid;
        }
        rows = wrap(high);
    }
    return {unit, rows, leading};
}

export function placeLetters(settings: Parameters<typeof layoutChainedFlow>[0], graphic: StageGraphicShape | null,
    stretch: number, flash: boolean, overlapSizeScale = 1) {
    const {width, height, baseFontSize, seed} = settings;
    const letters = graphic ? layoutGraphicFlow({...settings, shape: graphic, centerX: width/2, centerY: height/2})
        : layoutChainedFlow(settings);
    if (!flash && letters.length) {
        // A line occupies one cell of the two-row composition. Scale the stressed
        // syllables and their neighbours as a group, keeping the baseline steady.
        const words = new Map<number, number>();
        for (const g of letters) words.set(g.segmentIndex, (words.get(g.segmentIndex) ?? 0) + 1);
        const indices = [...words.keys()];
        const focus = sample(seed,0,29) > .8
            ? indices.reduce((a,b) => words.get(a)! >= words.get(b)! ? a : b)
            : indices[Math.floor(sample(seed,0,101)*indices.length)];
        const target=width*(.205+.15*sample(seed,0,1)**3)*Math.min(1,.65+letters.length*.05)*Math.min(1.6,baseFontSize/150);
        const sizes=letters.map(g=>g.segmentIndex===focus ? 1 : .47+.13*sample(seed,g.segmentIndex,91));
        const single=Math.min(baseFontSize,height*.2,target/sizes.reduce((a,b)=>a+b,0));
        const advances=letters.map((g,i)=>sizes[i]*g.width/g.fontSize);
        const gaps=letters.map((g,i)=>(g.gap??0)*sizes[i]/g.fontSize);
        const preferred=Math.min(width,height)*.074*overlapSizeScale;
        const {unit,rows,leading} = single < preferred
            ? overlapRows(letters, advances, gaps, width, height, preferred)
            : {unit:single, rows:[{start:0,end:letters.length,width:advances.reduce((sum,w,i)=>sum+w+gaps[i],0)}], leading:0};
        let row=0, pen=0;
        for (const [i, g] of letters.entries()) {
            if (i === rows[row].end) row++;
            if (i === rows[row].start) pen=(width-rows[row].width*unit)/2;
            else pen+=gaps[i]*unit;
            const scale=unit*sizes[i]/g.fontSize;
            g.rowIndex=row;
            g.width=advances[i]*unit;
            g.x=pen+g.width*.5;
            g.y=height*.5+(row-(rows.length-1)/2)*leading*unit+(sample(seed,i,72)-.5)*unit*.10;
            g.rotation+=(sample(seed,i,34)-.5)*.115;
            g.fontSize=unit*sizes[i];
            g.enterX*=scale;
            g.enterY*=scale;
            pen+=g.width;
        }
    }
    const end=Math.max(...letters.map(g=>g.endTime));
    for (const g of letters) {
        const span=Math.max(.34,g.endTime-g.startTime);
        g.settleTime=g.startTime+Math.max(.34,Math.min(span+stretch*2,end-g.startTime));
        g.releaseTime=g.endTime;
    }
    return letters;
}
