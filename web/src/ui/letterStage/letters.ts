import type { StageGlyphPlacement } from './layout';
import { createStageGlowFilter, type StageGlowFilter } from './glow';
import { hashStageSeed, sample } from './inkMath';
import { wenflashGhostChance, wenflashGhostLayers, wenflashGlowChance, wenflashGlowColorMode, wenflashGlowColors } from '../wenflashSettings';
import type { Text, Container, BlurFilter } from 'pixi.js';

type PixiModule = typeof import('pixi.js');
export type StagePalette = { ink: string; accent: string; paper: string; colors?: string[] };
interface SoftFocus {create(): BlurFilter; filter: BlurFilter | null; maximum: number}
export interface StageGlyphView {
    rowIndex:number; display: Text;
    baseX:number; baseY:number;
    motion: StageGlyphPlacement;
    sungBlur: SoftFocus;
    glow?: SoftFocus & {display:Text;keyword:boolean;colors:[string,string,string];gradient?:StageGlowFilter};
    ghosts:Text[];
    /** 重点词的圏点：唱到那一刻落下的实心圆点，比只靠发光更像排印出来的强调。 */
    mark?: import('pixi.js').Graphics;
    /** The colour the glyph was written in; the mask pass restores it after a knockout. */
    fill: string;
    /** The keyword colour when this glyph is emphasised, otherwise null. */
    keyword: string | null;
    /**
     * 文闪镂空专用的描边副本。基字形永远保持正常填充，镂空只切换这一层的显隐，
     * 因此不存在「退出镂空时填充没恢复」的残留。
     */
    outline?: import('pixi.js').Text;
    posterEcho?: import('pixi.js').Text;
    /** Whether the glyph is currently knocked out by the mask bar (cached to avoid re-rasterising). */
    masked?: boolean;
    maskStep?: number;
    flashPaint?: 'solid' | 'outline';
    /** Whether the background-invert flash currently owns this glyph's fill. */
    invertPainted?: boolean;
    /** Last stroke ratio applied while the glyph was hollow, so dragging the width updates it. */
    flashOutlineWidth?: number;
    /** Absolute time until which the hollow outline lingers after being selected; 0 = line end. */
    hollowUntil?: number;
    /** Whether the per-line linger roll has already happened for this glyph. */
    hollowRolled?: boolean;
    /** Whether the glyph has ever been knocked out during this shot; used to carry hollow into exit. */
    hollowSeen?: boolean;
    /**
     * 落定后的抽帧放大一旦在这样的字上触发，就把镂空锁到本句结束。
     * 放大期间字形会把描边和填充的差异放大，若中途因为停留时长到点而回填，
     * 看起来就是「一放大镂空就没了」，同时辉光也会瞬间回到满亮度。
     */
    hollowLocked?: boolean;
    /** Whether the glyph should stay hollow through the exit flash instead of snapping back to fill. */
    exitHollow?: boolean;
    /** The solid flash block drawn behind this glyph; 文闪 only, absent elsewhere. */
    flashBox?: import('pixi.js').Graphics;
    /** The glyph's measured ink box in display-local space; the block is drawn from it. */
    flashBoxRect?: {x: number; y: number; width: number; height: number};
    /** Palette colours the block can use; resolved once when the stage is built. */
    flashBoxColors?: {accent: string; ink: string; paper: string};
    /** Cache key for the current block geometry/colour so it is not redrawn every frame. */
    flashBoxSignature?: string;
}
/**
 * The solid 文闪 block must sit on the glyph's ink, not on the font's line box: a Text node is
 * as tall as the font's ascent + descent, which leaves a visible halo above and below a Han
 * character. Measure the actual ink rectangle in the display's local space (anchor 0.5) and
 * draw the block exactly there.
 */
let flashInkContext: CanvasRenderingContext2D | null | undefined;
const resolveFlashInkRect = (
    pixi: PixiModule,
    char: string,
    style: import('pixi.js').TextStyle,
): {x: number; y: number; width: number; height: number} => {
    const metrics = pixi.CanvasTextMetrics.measureText(char, style);
    const fontProperties = metrics.fontProperties;
    if (flashInkContext === undefined) {
        flashInkContext = typeof document === 'undefined'
            ? null
            : document.createElement('canvas').getContext('2d');
    }
    let inkLeft = 0;
    let inkRight = metrics.width;
    let inkAscent = fontProperties.ascent;
    let inkDescent = fontProperties.descent;
    if (flashInkContext) {
        flashInkContext.font = pixi.fontStringFromTextStyle(style);
        const ink = flashInkContext.measureText(char);
        inkLeft = ink.actualBoundingBoxLeft ?? inkLeft;
        inkRight = ink.actualBoundingBoxRight ?? inkRight;
        inkAscent = ink.actualBoundingBoxAscent ?? inkAscent;
        inkDescent = ink.actualBoundingBoxDescent ?? inkDescent;
    }
    // The Text is anchored at its centre, so the baseline sits at
    // -height/2 + ascent (+ half the extra line height) in local coordinates.
    const baseline = fontProperties.ascent
        + Math.max(0, (metrics.lineHeight - fontProperties.fontSize) / 2);
    return {
        x: -metrics.width / 2 - inkLeft,
        y: -metrics.height / 2 + baseline - inkAscent,
        width: Math.max(1, inkLeft + inkRight),
        height: Math.max(1, inkAscent + inkDescent),
    };
};

export function makeLetters(pixi: PixiModule, placements: StageGlyphPlacement[], options:{
    textLayer: Container; keywordLayer: Container; glowLayer: Container; flashBoxLayer?: Container;
    palette: StagePalette; fontFamily: string; fontWeight:number; glowAll:boolean;
}) {
    const {Text, TextStyle} = pixi;
    const {palette, fontFamily, fontWeight} = options;
    return placements.map((placement,glyphIndex):StageGlyphView => {
        const baseStyle = {fontFamily, fontWeight: String(fontWeight) as import('pixi.js').TextStyleFontWeight,
            fontSize: placement.fontSize, padding: Math.ceil(placement.fontSize * .12)};
        const fill = placement.color || placement.tint || palette.ink;
        const display = new Text({text: placement.char, style:{...baseStyle, fill}});
        display.anchor.set(.5);
        display.position.set(placement.x, placement.y);
        if (placement.color) {
            display.style.fill = '#ffffff';
            display.tint = placement.color;
        }
        // 文闪的层叠印刷：在基字后面预置几张错位色版，逐帧只更新位置/透明度，
        // 不在动画里创建节点。层数变化才重建舞台，偏移和透明度可以实时调。
        const ghosts: import('pixi.js').Text[] = [];
        if (options.glowAll && sample(Math.round(placement.startTime * 1000), glyphIndex, 2749) < wenflashGhostChance()) {
            const count = wenflashGhostLayers();
            for (let index = 0; index < count; index += 1) {
                const ghost = new Text({
                    text: placement.char,
                    style: new TextStyle({...baseStyle, fill: placement.color ?? placement.tint ?? palette.ink}),
                });
                ghost.anchor.set(0.5);
                ghost.rotation = placement.rotation;
                ghost.visible = false;
                options.textLayer.addChildAt(ghost, 0);
                ghosts.push(ghost);
            }
        }

        // 文闪: an empty block parked behind the type. Its geometry is measured from the
        // glyph's ink, while colour/padding stay live so the settings sheet can tune them
        // without rebuilding the stage.
        let flashBox: import('pixi.js').Graphics | undefined;
        let flashBoxRect: StageGlyphView['flashBoxRect'];
        let flashBoxColors: StageGlyphView['flashBoxColors'];
        if (options.flashBoxLayer) {
            const ink = resolveFlashInkRect(pixi, placement.char, display.style);
            flashBox = new pixi.Graphics();
            flashBox.visible = false;
            options.flashBoxLayer.addChild(flashBox);
            flashBoxRect = ink;
            flashBoxColors = {accent: palette.accent, ink: palette.ink, paper: palette.paper};
        }

        // 文闪镂空副本：只画描边、不填色，基字形在镂空期间整体隐藏。
        // 这样基字形的 fill/stroke 从不被改写，闪烁结束后不会残留透明填充。
        const outline = options.flashBoxLayer
            ? new Text({
                text: placement.char,
                style: new TextStyle({
                    ...baseStyle,
                    fill: {color: 0xffffff, alpha: 0},
                    stroke: {color: placement.color ?? placement.tint ?? palette.ink, width: 1, join: 'round'},
                }),
            })
            : undefined;
        if (outline) {
            outline.anchor.set(0.5);
            outline.visible = false;
        }

        // 文闪的普通字按概率随机加柔光，重点词始终有；重合仍只给重点词加，避免改变既有画面。
        const keyword = placement.color;
        const glowRoll = options.glowAll && !keyword
            ? sample(hashStageSeed(`${placement.lineIndex}:${placement.rowIndex}:${placement.segmentIndex}:${placement.startTime.toFixed(3)}:${placement.char}`), 0, 0)
            : 0;
        const plainGlow = options.glowAll && !keyword && glowRoll < wenflashGlowChance();
        let glow: StageGlyphView['glow'];
        if (plainGlow || keyword) {
            const glowColor = keyword ?? placement.tint ?? palette.ink;
            const halo = new Text({
                text: placement.char,
                style: new TextStyle({...baseStyle, fill: keyword && !options.glowAll ? '#ffffff' : glowColor,
                    stroke: {color: glowColor, width: Math.max(1.5, placement.fontSize * 0.05), join: 'round'}}),
            });
            halo.anchor.set(0.5);
            halo.rotation = placement.rotation;
            halo.alpha = 0;
            halo.visible = false;
            halo.blendMode = options.glowAll ? 'add' : 'normal';
            // Filters are made on first use, not at build: a scene can hold hundreds of glyphs
            // and each BlurFilter allocates render targets, which is what made track changes hitch.
            const createGlowFilter = () => new pixi.BlurFilter({strength: 0, quality: 3, resolution: 1});
            options.glowLayer.addChild(halo);
            const gradientColors = options.glowAll && wenflashGlowColorMode() === 'custom'
                ? wenflashGlowColors()
                : [keyword!, palette.accent, palette.ink] as [string, string, string];
            const gradient = keyword
                ? createStageGlowFilter(pixi, gradientColors, glowColor)
                : undefined;
            glow = {
                display: halo,
                filter: null,
                create: createGlowFilter,
                maximum: Math.min(9, Math.max(3.5, placement.fontSize * 0.05)),
                keyword: !!keyword,
                colors: gradientColors,
                gradient,
            };
        }
        let mark: import('pixi.js').Graphics | undefined;
        if (keyword) {
            // 圏点（日文「傍点」/中文着重号的实心版）：重点词右上角一颗小圆点。
            // 只建一次的图形，逐帧只改位置与缩放，不做任何纹理重烘。
            const dot = new pixi.Graphics();
            dot.circle(0, 0, Math.max(1.8, placement.fontSize * 0.052));
            dot.fill({color: keyword});
            dot.visible = false;
            options.keywordLayer.addChild(dot);
            mark = dot;
        }
        const glyphLayer = placement.color ? options.keywordLayer : options.textLayer;
        glyphLayer.addChild(display);
        if (outline) glyphLayer.addChild(outline);

        return {rowIndex:placement.rowIndex, display, ghosts, glow, mark, flashBox, flashBoxRect, flashBoxColors, outline, fill,
            keyword: keyword ?? null, motion: placement, baseX:placement.x, baseY:placement.y,
            sungBlur:{filter:null, maximum:clampBlur(placement.fontSize),
                create:()=>new pixi.BlurFilter({quality:2, strength:0, resolution:1})}};
    });
}
const clampBlur = (size:number) => Math.max(1.5, Math.min(size*.034, 7));
