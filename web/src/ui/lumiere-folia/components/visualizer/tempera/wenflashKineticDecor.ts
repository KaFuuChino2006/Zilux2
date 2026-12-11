import { temperaHash01 } from './temperaRandom';
import {
    wenflashBleedChance,
    wenflashGatherChance,
    wenflashStampChance,
    wenflashTrailChance,
    wenflashThreadChance,
    wenflashDropChance,
    wenflashCallChance,
    wenflashCropChance,
    wenflashAfterglowChance,
    wenflashDustChance,
    wenflashShaftChance,
    wenflashBackdropChance,
    wenflashFlakeChance,
    wenflashPreGhostChance,
    wenflashBreathChance,
    wenflashTrimChance,
    wenflashSheenChance,
    wenflashGlossChance,
    wenflashGapChance,
    wenflashEraseChance,
    wenflashSlabChance,
    wenflashMisregChance,
    wenflashInkPoolChance,
    wenflashShowThroughChance,
    wenflashWindChance,
    wenflashGroupTickChance,
    wenflashTravelChance,
    wenflashCreaseChance,
    wenflashLaidChance,
    wenflashFinalRuleChance,
} from '../../../../wenflashSettings';

type PixiModule = typeof import('pixi.js');

/** One glyph's current screen-space ink box, in the shot container's coordinates. */
export interface WenflashKineticGlyph {
    x: number;
    y: number;
    /** Unscaled ink-box width. Pixi's Text.width already includes scale, so passing that here
     * would multiply the stretch twice and blow the frame up on the entrance frame. */
    width: number;
    height: number;
    alpha: number;
    scaleX: number;
    scaleY: number;
    rotation: number;
    /** Settled layout centre and rotation; the shared frame uses these so its size never pumps. */
    finalX: number;
    finalY: number;
    finalRotation: number;
    /** The colour the glyph is actually painted in; decorations follow it instead of a fixed accent. */
    color: string;
    startTime: number;
    endTime: number;
    settleTime: number;
    enterX: number;
    enterY: number;
    keyword: boolean;
    rowIndex: number;
    index: number;
}

export interface WenflashKineticPalette {
    ink: string;
    accent: string;
    paper: string;
}

/** 场景尺寸（容器本地坐标 0..width / 0..height），有它才能铺满整屏的浮尘。 */
export interface WenflashKineticFrame {
    width: number;
    height: number;
}

export interface WenflashKineticDecor {
    container: import('pixi.js').Container;
    update(
        time: number,
        glyphs: WenflashKineticGlyph[],
        progress: number,
        enter: number,
        exit: number,
        impact: number,
        intensity: number,
        density: number,
        speed: number,
        flashAlpha: number,
    ): void;
    destroy(): void;
}

const TWO_PI = Math.PI * 2;

const clamp01 = (value: number) => Math.max(0, Math.min(1, value));
const smooth = (value: number) => {
    const t = clamp01(value);
    return t * t * (3 - 2 * t);
};

const hashUnit = (seed: number, index: number, salt: number) => temperaHash01(seed, index, salt);

/** Most common sung colour, so the shared rails/corners read as part of the same word. */
const dominantColor = (glyphs: WenflashKineticGlyph[], fallback: string) => {
    const counts = new Map<string, number>();
    for (const glyph of glyphs) {
        if (glyph.color) counts.set(glyph.color, (counts.get(glyph.color) ?? 0) + 1);
    }
    let best = fallback;
    let bestCount = 0;
    for (const [color, count] of counts) {
        if (count > bestCount) {
            best = color;
            bestCount = count;
        }
    }
    return best;
};

/** Colour of the glyph nearest a point on the progress axis; used by cells and the scan head. */
const colorNear = (
    glyphs: WenflashKineticGlyph[],
    axis: number,
    vertical: boolean,
    fallback: string,
) => {
    let best = fallback;
    let bestDistance = Number.POSITIVE_INFINITY;
    for (const glyph of glyphs) {
        if (!glyph.color) continue;
        const distance = Math.abs((vertical ? glyph.y : glyph.x) - axis);
        if (distance < bestDistance) {
            best = glyph.color;
            bestDistance = distance;
        }
    }
    return best;
};

/**
 * 文闪的几何图形层。图形不做大椭圆、大飘带或手绘圈，而是贴在句子边缘的：
 * - 上下（竖排时左右）两条细边线，按进度点亮；
 * - 一排小方块进度格，逐字填满，当前格会稍微抬起；
 * - 四角短括号、每个字上方的小刻度、字角小方框；
 * - 一条随进度扫过句子的细游标线。
 *
 * 所有位置都从当前帧的字形包围盒重算，所以它跟着这一句的排版、镜头、入场、
 * 退场和撞击一起走；相位按字自己的 startTime 起算，不是全场一个时钟。
 */
export function createWenflashKineticDecor(
    pixi: PixiModule,
    palette: WenflashKineticPalette,
    seed: number,
    frame?: WenflashKineticFrame,
): WenflashKineticDecor {
    const container = new pixi.Container();
    container.eventMode = 'none';
    const rails = new pixi.Graphics();
    const cells = new pixi.Graphics();
    const brackets = new pixi.Graphics();
    const ticks = new pixi.Graphics();
    const scan = new pixi.Graphics();
    // 压印层：字落位那一瞬间从字框四角向外弹开的定位角标 —— 像活字被压进纸里。
    const stamp = new pixi.Graphics();
    // 墨层：字压下去时从字心渗出的墨，往外晕开再收干。
    const bleed = new pixi.Graphics();
    // 收束层：字还在飞的时候，外面有两条细线朝它合拢，落定的那一帧刚好合上。
    const gather = new pixi.Graphics();
    // 拖影层：飞得快的时候，字后面跟一个慢半拍的空框。
    const trail = new pixi.Graphics();
    // 引线层：句子落稳之后，把相邻的字缝起来。
    const thread = new pixi.Graphics();
    // 墨滴层：字落定后从字顶往上飘的几颗小点，唯一往上走的东西。
    const drop = new pixi.Graphics();
    // 点名层：冲击波来时，一道亮框从左扫到右，把字一颗颗点过去。
    const call = new pixi.Graphics();
    // 取景层：整句外面的四角裁切标记，入场张开、句末收拢（镜头语言，不属于单字）。
    // 浮尘层：场景空间的东西，不属于任何一颗字，铺在最底下。
    const dust = new pixi.Graphics();
    // 体积光：从画外斜切进来的几道光柱，场景里唯一的“光源方向”。
    const shaft = new pixi.Graphics();
    // 远景：地平线网格 + 滚筒轮廓，画面最深处，比浮尘还底一层。
    const backdrop = new pixi.Graphics();
    // 离场碎屑：退场时从字上剥落、往下掉的墨片。整层唯一带重力的东西。
    const flake = new pixi.Graphics();
    // 先落影：字没到之前，座位处先有一块很淡的印子（像没上墨的活字）。
    const ghost = new pixi.Graphics();
    // 呼吸标尺：句子下方一根会随节拍伸缩的尺。
    const breath = new pixi.Graphics();
    // 裁切线：句子撞到安全区边缘时出现的印刷裁切标记。
    const trim = new pixi.Graphics();
    // 过光：一道很窄的亮光从整句后面扫过去（在字之下，所以是剪影式的一闪）。
    const sheen = new pixi.Graphics();
    // 湿墨反光：字落定那一瞬，字面上一道细亮痕从上往下淌过去。
    const gloss = new pixi.Graphics();
    // 字缝节拍：字与字的缝里一根短竖须，跟着整句的呼吸一起起伏。
    const gapMarks = new pixi.Graphics();
    // 擦除底稿：退场时从右往左抹过去的一道宽擦痕。
    const erase = new pixi.Graphics();
    // 字块落版：整句下面那块铅字底板，先落下来，字再压上去。
    const slab = new pixi.Graphics();
    // 字距错版：每隔几颗字，一颗的「字格」偏出真身一点点。
    const misreg = new pixi.Graphics();
    // 墨色分层：每颗字下缘积起来的墨（三层，越往上越淡）。
    const inkPool = new pixi.Graphics();
    // 纸背反印：整句上下镜像的一层极淡反印。
    const showThrough = new pixi.Graphics();
    // 风向偏移：入场时每颗字身后的那几道风线。
    const wind = new pixi.Graphics();
    // 分组拍尺：每三颗字一组，组入场时下方那一小段括线。
    const groupTick = new pixi.Graphics();
    // 墨线穿行：一条细墨线从句子左端走到右端。
    const travel = new pixi.Graphics();
    // 纸角折痕：句子某个角上的一道对折线。
    const crease = new pixi.Graphics();
    // 纸纹水印：手抄纸的帘纹（横纹 + 竖链线），铺在句子区域。
    const laid = new pixi.Graphics();
    // 章末双线：整句收完之后，下方一粗一细两道横线。
    const finalRule = new pixi.Graphics();
    const crop = new pixi.Graphics();
    // 余晖层：闪的那一下给重点词铺一层色块，比整片的闪晚半拍褪。
    const glow = new pixi.Graphics();
    container.addChild(backdrop, dust, shaft, rails, cells, brackets, ticks, scan, stamp, bleed, gather, trail, thread, drop, call, crop, ghost, breath, trim, sheen, gloss, gapMarks, erase, slab, misreg, inkPool, showThrough, wind, groupTick, travel, crease, laid, finalRule, glow, flake);

    let bounds = {cx: 0, cy: 0, w: 0, h: 0};
    /* 三层各自独立抽签：概率在面板里可调，抽签结果按 seed 固定（同一句不会忽有忽无）。 */
    let gateKey = '';
    let stampOn = false;
    let bleedOn = false;
    let gatherOn = false;
    let trailOn = false;
    let threadOn = false;
    let dropOn = false;
    let callOn = false;
    let cropOn = false;
    let glowOn = false;
    let dustOn = false;
    let shaftOn = false;
    let backdropOn = false;
    let flakeOn = false;
    let ghostOn = false;
    let breathOn = false;
    let trimOn = false;
    let sheenOn = false;
    let glossOn = false;
    let gapOn = false;
    let eraseOn = false;
    let slabOn = false;
    let misregOn = false;
    let inkPoolOn = false;
    let showThroughOn = false;
    let windOn = false;
    let groupTickOn = false;
    let travelOn = false;
    let creaseOn = false;
    let laidOn = false;
    let finalRuleOn = false;
    /** 折角位置：0 左上 / 1 右上 / 2 左下 / 3 右下，按句种子抽。 */
    let creaseCorner = 1;
    /** 这一句的风向：+1 从左往右、-1 从右往左；按句种子抽。 */
    let windDir = 1;
    const refreshGates = () => {
        const stamp = wenflashStampChance();
        const bleed = wenflashBleedChance();
        const gather = wenflashGatherChance();
        const trail = wenflashTrailChance();
        const thread = wenflashThreadChance();
        const dropChance = wenflashDropChance();
        const callChance = wenflashCallChance();
        const cropChance = wenflashCropChance();
        const afterglow = wenflashAfterglowChance();
        const dust = wenflashDustChance();
        const shaftP = wenflashShaftChance();
        const backdropP = wenflashBackdropChance();
        const flakeP = wenflashFlakeChance();
        const ghostP = wenflashPreGhostChance();
        const breathP = wenflashBreathChance();
        const trimP = wenflashTrimChance();
        const sheenP = wenflashSheenChance();
        const glossP = wenflashGlossChance();
        const gapP = wenflashGapChance();
        const eraseP = wenflashEraseChance();
        const slabP = wenflashSlabChance();
        const misregP = wenflashMisregChance();
        const inkPoolP = wenflashInkPoolChance();
        const showThroughP = wenflashShowThroughChance();
        const windP = wenflashWindChance();
        const groupTickP = wenflashGroupTickChance();
        const travelP = wenflashTravelChance();
        const creaseP = wenflashCreaseChance();
        const laidP = wenflashLaidChance();
        const finalRuleP = wenflashFinalRuleChance();
        const key = `${stamp}|${bleed}|${gather}|${trail}|${thread}|${dropChance}|${callChance}|${cropChance}|${afterglow}|${dust}|${shaftP}|${backdropP}|${flakeP}|${ghostP}|${breathP}|${trimP}|${sheenP}|${glossP}|${gapP}|${eraseP}|${slabP}|${misregP}|${inkPoolP}|${showThroughP}|${windP}|${groupTickP}|${travelP}|${creaseP}|${laidP}|${finalRuleP}`;
        if (key === gateKey) return;
        gateKey = key;
        stampOn = stamp > 0 && temperaHash01(seed, 0, 2707) < stamp;
        bleedOn = bleed > 0 && temperaHash01(seed, 0, 2711) < bleed;
        gatherOn = gather > 0 && temperaHash01(seed, 0, 2713) < gather;
        trailOn = trail > 0 && temperaHash01(seed, 0, 2729) < trail;
        threadOn = thread > 0 && temperaHash01(seed, 0, 2731) < thread;
        dropOn = dropChance > 0 && temperaHash01(seed, 0, 2737) < dropChance;
        callOn = callChance > 0 && temperaHash01(seed, 0, 2741) < callChance;
        cropOn = cropChance > 0 && temperaHash01(seed, 0, 2743) < cropChance;
        glowOn = afterglow > 0 && temperaHash01(seed, 0, 2749) < afterglow;
        dustOn = dust > 0 && temperaHash01(seed, 0, 2753) < dust;
        shaftOn = shaftP > 0 && temperaHash01(seed, 0, 2757) < shaftP;
        backdropOn = backdropP > 0 && temperaHash01(seed, 0, 2767) < backdropP;
        flakeOn = flakeP > 0 && temperaHash01(seed, 0, 2777) < flakeP;
        ghostOn = ghostP > 0 && temperaHash01(seed, 0, 2789) < ghostP;
        breathOn = breathP > 0 && temperaHash01(seed, 0, 2791) < breathP;
        trimOn = trimP > 0 && temperaHash01(seed, 0, 2797) < trimP;
        sheenOn = sheenP > 0 && temperaHash01(seed, 0, 2801) < sheenP;
        glossOn = glossP > 0 && temperaHash01(seed, 0, 2803) < glossP;
        gapOn = gapP > 0 && temperaHash01(seed, 0, 2809) < gapP;
        eraseOn = eraseP > 0 && temperaHash01(seed, 0, 2819) < eraseP;
        slabOn = slabP > 0 && temperaHash01(seed, 0, 2823) < slabP;
        misregOn = misregP > 0 && temperaHash01(seed, 0, 2829) < misregP;
        inkPoolOn = inkPoolP > 0 && temperaHash01(seed, 0, 2851) < inkPoolP;
        showThroughOn = showThroughP > 0 && temperaHash01(seed, 0, 2861) < showThroughP;
        windOn = windP > 0 && temperaHash01(seed, 0, 2869) < windP;
        groupTickOn = groupTickP > 0 && temperaHash01(seed, 0, 2879) < groupTickP;
        travelOn = travelP > 0 && temperaHash01(seed, 0, 2887) < travelP;
        creaseOn = creaseP > 0 && temperaHash01(seed, 0, 2897) < creaseP;
        laidOn = laidP > 0 && temperaHash01(seed, 0, 2909) < laidP;
        finalRuleOn = finalRuleP > 0 && temperaHash01(seed, 0, 2917) < finalRuleP;
        creaseCorner = Math.floor(temperaHash01(seed, 0, 2903) * 4) % 4;
        windDir = temperaHash01(seed, 0, 2873) < 0.5 ? -1 : 1;
    };
    let release = 0;
    let lastUpdate = Number.NEGATIVE_INFINITY;

    const measure = (glyphs: WenflashKineticGlyph[]) => {
        let minX = Number.POSITIVE_INFINITY;
        let maxX = Number.NEGATIVE_INFINITY;
        let minY = Number.POSITIVE_INFINITY;
        let maxY = Number.NEGATIVE_INFINITY;
        let count = 0;
        for (const glyph of glyphs) {
            // The shared frame is measured from every glyph's settled layout box, not from
            // the glyphs that have already appeared. That keeps the rails / progress cells
            // at their final size from the first frame of the entrance.
            if (glyph.width <= 1 || glyph.height <= 1) continue;
            const cos = Math.abs(Math.cos(glyph.finalRotation));
            const sin = Math.abs(Math.sin(glyph.finalRotation));
            const halfW = (cos * glyph.width + sin * glyph.height) * 0.5;
            const halfH = (sin * glyph.width + cos * glyph.height) * 0.5;
            minX = Math.min(minX, glyph.finalX - halfW);
            maxX = Math.max(maxX, glyph.finalX + halfW);
            minY = Math.min(minY, glyph.finalY - halfH);
            maxY = Math.max(maxY, glyph.finalY + halfH);
            count += 1;
        }
        if (!count) return false;
        bounds = {
            cx: (minX + maxX) * 0.5,
            cy: (minY + maxY) * 0.5,
            w: Math.max(46, maxX - minX),
            h: Math.max(28, maxY - minY),
        };
        return true;
    };

    const drawRails = (
        glyphs: WenflashKineticGlyph[],
        time: number,
        progress: number,
        intensity: number,
        impact: number,
        vertical: boolean,
        pad: number,
    ) => {
        rails.clear();
        const {cx, cy, w, h} = bounds;
        const left = cx - w * 0.5 - pad;
        const right = cx + w * 0.5 + pad;
        const top = cy - h * 0.5 - pad;
        const bottom = cy + h * 0.5 + pad;
        const span = vertical ? (bottom - top) : (right - left);
        const dash = Math.max(5, Math.min(13, span / 22));
        const gap = 4;
        const step = dash + gap;
        const alpha = (0.14 + intensity * 0.34 + impact * 0.16) * (1 + Math.sin(time * 1.2) * 0.08);
        const head = (vertical ? top : left) + span * clamp01(progress);
        const baseColor = dominantColor(glyphs, palette.ink);
        const headColor = colorNear(glyphs, head, vertical, palette.accent);

        // Two thin edge rails, dashed so they read as geometry rather than a picture frame.
        for (let d = 0; d < span; d += step) {
            const a = (vertical ? top : left) + d;
            const b = Math.min((vertical ? bottom : right), a + dash);
            const active = a <= head;
            const color = active ? headColor : baseColor;
            const a0 = active ? alpha : alpha * 0.44;
            if (vertical) {
                rails.moveTo(left, a).lineTo(left, b).stroke({width: active ? 1.15 : 0.7, color, alpha: a0});
                rails.moveTo(right, a).lineTo(right, b).stroke({width: active ? 0.9 : 0.6, color, alpha: a0 * 0.8});
            } else {
                rails.moveTo(a, top).lineTo(b, top).stroke({width: active ? 1.15 : 0.7, color, alpha: a0});
                rails.moveTo(a, bottom).lineTo(b, bottom).stroke({width: active ? 0.9 : 0.6, color, alpha: a0 * 0.8});
            }
        }

        // End caps: short perpendicular ticks instead of a closed frame.
        const cap = 3 + intensity * 4;
        if (vertical) {
            rails.moveTo(left - cap, top).lineTo(left + cap, top).stroke({width: 0.9, color: baseColor, alpha: alpha * 0.8});
            rails.moveTo(left - cap, bottom).lineTo(left + cap, bottom).stroke({width: 0.9, color: baseColor, alpha: alpha * 0.8});
        } else {
            rails.moveTo(left, top - cap).lineTo(left, top + cap).stroke({width: 0.9, color: baseColor, alpha: alpha * 0.8});
            rails.moveTo(right, top - cap).lineTo(right, top + cap).stroke({width: 0.9, color: baseColor, alpha: alpha * 0.8});
        }
    };

    const drawCells = (
        glyphs: WenflashKineticGlyph[],
        time: number,
        progress: number,
        intensity: number,
        impact: number,
        vertical: boolean,
        pad: number,
    ) => {
        cells.clear();
        const {cx, cy, w, h} = bounds;
        const left = cx - w * 0.5 - pad;
        const right = cx + w * 0.5 + pad;
        const top = cy - h * 0.5 - pad;
        const bottom = cy + h * 0.5 + pad;
        const span = vertical ? (bottom - top) : (right - left);
        const count = Math.max(5, Math.min(20, Math.round(span / 23)));
        const gap = 3;
        const cell = Math.max(2, (span - gap * (count - 1)) / count);
        const thickness = 2.4 + intensity * 2.4 + impact * 1.8;
        const p = clamp01(progress);
        const filled = Math.floor(p * count + 0.0001);
        const base = vertical ? right + 4 : bottom + 4;
        for (let i = 0; i < count; i += 1) {
            const a = (vertical ? top : left) + i * (cell + gap);
            const isFilled = i < filled;
            const isHead = isFilled && i === Math.max(0, filled - 1);
            const breathe = isHead ? 1 + Math.sin(time * 4.2) * 0.12 : 1;
            const length = cell * breathe;
            const x = vertical ? base : a;
            const y = vertical ? a : base;
            const cellColor = colorNear(glyphs, a + cell * 0.5, vertical, palette.ink);
            if (isFilled) {
                cells.rect(x, y, vertical ? thickness : length, vertical ? length : thickness)
                    .fill({color: cellColor, alpha: 0.34 + intensity * 0.5 + impact * 0.2});
            } else {
                cells.rect(x, y, vertical ? Math.max(1, thickness * 0.45) : length, vertical ? length : Math.max(1, thickness * 0.45))
                    .stroke({width: 0.7, color: cellColor, alpha: 0.16 + intensity * 0.12});
            }
        }
    };

    const drawBrackets = (
        glyphs: WenflashKineticGlyph[],
        time: number,
        intensity: number,
        impact: number,
        pad: number,
    ) => {
        brackets.clear();
        const {cx, cy, w, h} = bounds;
        const left = cx - w * 0.5 - pad;
        const right = cx + w * 0.5 + pad;
        const top = cy - h * 0.5 - pad;
        const bottom = cy + h * 0.5 + pad;
        const arm = Math.min(15, Math.max(7, Math.min(right - left, bottom - top) * 0.12));
        const alpha = 0.2 + intensity * 0.4 + impact * 0.18;
        const baseColor = dominantColor(glyphs, palette.ink);
        const corners = [
            {x: left, y: top, sx: 1, sy: 1},
            {x: right, y: top, sx: -1, sy: 1},
            {x: right, y: bottom, sx: -1, sy: -1},
            {x: left, y: bottom, sx: 1, sy: -1},
        ];
        for (let i = 0; i < corners.length; i += 1) {
            const c = corners[i];
            const pulse = 1 + Math.sin(time * 1.9 + i * 1.7) * 0.16;
            const lx = c.x + c.sx * arm * pulse;
            const ly = c.y + c.sy * arm * pulse;
            brackets.moveTo(lx, c.y).lineTo(c.x, c.y).lineTo(c.x, ly)
                .stroke({width: 1.05, color: baseColor, alpha});
        }
    };

    const drawGlyphTicks = (
        glyphs: WenflashKineticGlyph[],
        time: number,
        intensity: number,
        impact: number,
        vertical: boolean,
    ) => {
        ticks.clear();
        for (const glyph of glyphs) {
            if (time < glyph.startTime) continue;
            const born = smooth(clamp01((time - glyph.startTime) / 0.28));
            const halfW = glyph.width * 0.5;
            const halfH = glyph.height * 0.5;
            const phase = hashUnit(seed, glyph.index, 211) * TWO_PI;
            const breathe = 0.65 + 0.35 * Math.sin(time * 2.2 + phase);
            const len = (2.6 + intensity * 4.2 + (glyph.keyword ? 2 : 0) + impact * 2.4) * breathe;
            // Do not multiply by glyph.alpha: that is the text's flash/hollow alpha, and
            // would make every tick blink in sync with the character.
            const alpha = (0.16 + intensity * 0.36) * born;
            if (alpha <= 0.004) continue;
            if (vertical) {
                ticks.moveTo(glyph.x - halfW - 2, glyph.y).lineTo(glyph.x - halfW - 2 - len, glyph.y)
                    .stroke({width: 0.9, color: glyph.color, alpha});
            } else {
                ticks.moveTo(glyph.x, glyph.y - halfH - 2).lineTo(glyph.x, glyph.y - halfH - 2 - len)
                    .stroke({width: 0.9, color: glyph.color, alpha});
            }
        }
    };

    const drawGlyphCorners = (
        glyphs: WenflashKineticGlyph[],
        time: number,
        intensity: number,
        vertical: boolean,
    ) => {
        // Small squares at each sung glyph's top-left ink corner. They are deliberately tiny;
        // this is the geometric equivalent of a registration mark, not a sticker.
        for (const glyph of glyphs) {
            if (time < glyph.startTime) continue;
            const halfW = glyph.width * 0.5;
            const halfH = glyph.height * 0.5;
            const size = 1.8 + intensity * 2.4 + (glyph.keyword ? 1.4 : 0);
            const x = glyph.x - halfW;
            const y = glyph.y - halfH;
            const born = smooth(clamp01((time - glyph.startTime) / 0.28));
            // Same as the ticks: geometry has its own life, it does not blink with the glyph.
            const alpha = (0.20 + intensity * 0.42) * born;
            brackets.rect(x - size * 0.5, y - size * 0.5, size, size)
                .fill({color: glyph.color, alpha});
            if (vertical && glyph.index % 3 === 0) {
                brackets.moveTo(x - 3, y + size).lineTo(x - 3, y + size + Math.min(8, halfH * 0.2))
                    .stroke({width: 0.8, color: glyph.color, alpha: alpha * 0.8});
            }
        }
    };

    const drawScan = (
        glyphs: WenflashKineticGlyph[],
        time: number,
        progress: number,
        intensity: number,
        impact: number,
        speed: number,
        vertical: boolean,
        pad: number,
    ) => {
        scan.clear();
        const {cx, cy, w, h} = bounds;
        const left = cx - w * 0.5 - pad;
        const right = cx + w * 0.5 + pad;
        const top = cy - h * 0.5 - pad;
        const bottom = cy + h * 0.5 + pad;
        const p = clamp01(progress);
        const pulse = 0.72 + 0.28 * Math.sin(time * 2.8 * Math.max(0.2, speed));
        const alpha = (0.30 + intensity * 0.5 + impact * 0.2) * pulse;
        if (vertical) {
            const y = top + (bottom - top) * p;
            const color = colorNear(glyphs, y, true, palette.accent);
            scan.moveTo(left, y).lineTo(right, y).stroke({width: 1.2, color, alpha});
            scan.rect(right - 2.5, y - 2.5, 5, 5).fill({color, alpha: Math.min(1, alpha * 1.4)});
        } else {
            const x = left + (right - left) * p;
            const color = colorNear(glyphs, x, false, palette.accent);
            scan.moveTo(x, top).lineTo(x, bottom).stroke({width: 1.2, color, alpha});
            scan.rect(x - 2.5, top - 2.5, 5, 5).fill({color, alpha: Math.min(1, alpha * 1.4)});
        }
    };

    /**
     * 压印：每颗字 settleTime 那一帧，从墨框四角向外弹出一组角标，
     * 0.42 秒内扩张并淡掉。它不是常驻装饰，是「这颗字刚被压到纸上」的那一下，
     * 所以只在 settle 之后很短的时间里存在，且不跟字的闪烁 alpha 走。
     */
    const STAMP_LIFE = 0.42;
    const drawStamp = (
        glyphs: WenflashKineticGlyph[],
        time: number,
        power: number,
    ) => {
        stamp.clear();
        if (power <= 0.02) return;
        for (const glyph of glyphs) {
            const settle = glyph.settleTime;
            if (!(settle > 0)) continue;
            const age = time - settle;
            if (age < 0 || age > STAMP_LIFE) continue;
            const u = clamp01(age / STAMP_LIFE);
            const open = 1 - Math.pow(1 - u, 2);
            const fade = (1 - u) * (1 - u);
            const halfW = glyph.width * 0.5;
            const halfH = glyph.height * 0.5;
            if (halfW < 2 || halfH < 2) continue;
            // 起始就比字框大一点，向外再让 26%，四角始终落在字框外侧，不压字。
            const grow = 1.06 + open * 0.26;
            const x0 = glyph.finalX - halfW * grow;
            const x1 = glyph.finalX + halfW * grow;
            const y0 = glyph.finalY - halfH * grow;
            const y1 = glyph.finalY + halfH * grow;
            const arm = Math.min(halfW, halfH) * (0.30 + 0.22 * (1 - open));
            const alpha = (0.42 * fade) * power * (0.7 + 0.3 * (glyph.keyword ? 1 : 0));
            if (alpha <= 0.004) continue;
            const corners: Array<[number, number, number, number]> = [
                [x0, y0, 1, 1],
                [x1, y0, -1, 1],
                [x1, y1, -1, -1],
                [x0, y1, 1, -1],
            ];
            for (const [cx2, cy2, sx2, sy2] of corners) {
                stamp.moveTo(cx2 + sx2 * arm, cy2).lineTo(cx2, cy2).lineTo(cx2, cy2 + sy2 * arm)
                    .stroke({width: 1.05, color: glyph.color, alpha});
            }
        }
    };

    /**
     * 渗墨：字落位后，从墨框里渗出 3 团大小不一的墨，向外晕开 0.62 秒再淡掉。
     * 团心按字自己的 seed 偏一点（不是正中心），边缘两圈一层比一层淡，
     * 所以看着像纸吸墨，而不是画了一个圆。
     */
    const BLEED_LIFE = 0.62;
    const drawBleed = (
        glyphs: WenflashKineticGlyph[],
        time: number,
        power: number,
    ) => {
        bleed.clear();
        if (power <= 0.02) return;
        for (const glyph of glyphs) {
            const settle = glyph.settleTime;
            if (!(settle > 0) || glyph.width < 3 || glyph.height < 3) continue;
            const age = time - settle;
            if (age < 0 || age > BLEED_LIFE) continue;
            const u = clamp01(age / BLEED_LIFE);
            const spread = 1 - Math.pow(1 - u, 3);
            const fade = (1 - u) * (1 - u);
            const halfW = glyph.width * 0.5;
            const halfH = glyph.height * 0.5;
            const base = Math.min(halfW, halfH);
            const strong = glyph.keyword ? 1.55 : 1;
            for (let k = 0; k < 3; k += 1) {
                const hx = hashUnit(seed, glyph.index * 7 + k, 401) - 0.5;
                const hy = hashUnit(seed, glyph.index * 7 + k, 409) - 0.5;
                const hr = hashUnit(seed, glyph.index * 7 + k, 419);
                const cx2 = glyph.finalX + hx * halfW * 1.4;
                const cy2 = glyph.finalY + hy * halfH * 1.4;
                const r = base * (0.22 + hr * 0.4) * (0.6 + spread * 1.5) * strong;
                const alpha = (0.16 * fade) * power * (0.55 + hr * 0.45);
                if (alpha <= 0.004 || r < 0.6) continue;
                bleed.circle(cx2, cy2, r).fill({color: glyph.color, alpha});
                bleed.circle(cx2, cy2, r * 1.9).fill({color: glyph.color, alpha: alpha * 0.34});
            }
        }
    };

    /**
     * 收束：字还没落位的那段时间（startTime → settleTime），从外面收进来一组细线，
     * 落定那一帧正好贴到墨框边上并同时消失 —— 把「排队进场」画出来。
     * 每颗字按 seed 抽一种形式：上下两条、左右两条、或四角各一段，避免整句一个样。
     */
    const drawGather = (
        glyphs: WenflashKineticGlyph[],
        time: number,
        power: number,
    ) => {
        gather.clear();
        if (power <= 0.02) return;
        for (const glyph of glyphs) {
            const start = glyph.startTime;
            const settle = glyph.settleTime;
            if (!(settle > start) || glyph.width < 3 || glyph.height < 3) continue;
            const age = time - start;
            if (age < 0 || time >= settle) continue;
            const u = clamp01(age / (settle - start));
            // 前段不显形，后 45% 才亮起来 —— 收的是「最后一下」，不是全程跟着飞。
            const ramp = clamp01((u - 0.55) / 0.45);
            if (ramp <= 0.001) continue;
            const shape = Math.floor(hashUnit(seed, glyph.index, 307) * 3);
            const halfW = glyph.width * 0.5;
            const halfH = glyph.height * 0.5;
            // 从 1.55 倍框收到 1.0 倍框；收到位时收束线正好成为字框。
            const gap = 0.55 * (1 - ramp);
            const x0 = glyph.finalX - halfW * (1 + gap);
            const x1 = glyph.finalX + halfW * (1 + gap);
            const y0 = glyph.finalY - halfH * (1 + gap);
            const y1 = glyph.finalY + halfH * (1 + gap);
            const alpha = 0.30 * ramp * power * (glyph.keyword ? 1.35 : 1);
            if (alpha <= 0.004) continue;
            const line = (x: number, y: number, dx: number, dy: number) => {
                gather.moveTo(x, y).lineTo(x + dx, y + dy)
                    .stroke({width: 0.9, color: glyph.color, alpha});
            };
            if (shape === 0) {
                // 上下两条：比字宽一点，像把字挟住。
                const over = halfW * 0.34 * (0.4 + ramp * 0.6);
                line(x0 - over, y0, (x1 - x0) + over * 2, 0);
                line(x0 - over, y1, (x1 - x0) + over * 2, 0);
            } else if (shape === 1) {
                const over = halfH * 0.34 * (0.4 + ramp * 0.6);
                line(x0, y0 - over, 0, (y1 - y0) + over * 2);
                line(x1, y0 - over, 0, (y1 - y0) + over * 2);
            } else {
                // 四角各一小段，朝内收。
                const arm = Math.min(halfW, halfH) * (0.55 - 0.28 * ramp);
                const corners: Array<[number, number, number, number]> = [
                    [x0, y0, 1, 1],
                    [x1, y0, -1, 1],
                    [x1, y1, -1, -1],
                    [x0, y1, 1, -1],
                ];
                for (const [cx2, cy2, sx2, sy2] of corners) {
                    gather.moveTo(cx2 + sx2 * arm, cy2).lineTo(cx2, cy2).lineTo(cx2, cy2 + sy2 * arm)
                        .stroke({width: 0.95, color: glyph.color, alpha});
                }
            }
        }
    };

    /**
     * 拖影：字飞得快的时候，在它身后 10~30px 处留一个同尺寸的空框，
     * 和字一起往座位走、落定即收。像动画的洋葱皮 —— 看得见这一笔的来路。
     */
    const drawTrail = (
        glyphs: WenflashKineticGlyph[],
        time: number,
        power: number,
    ) => {
        trail.clear();
        if (power <= 0.02) return;
        for (const glyph of glyphs) {
            if (time < glyph.startTime || glyph.settleTime <= glyph.startTime) continue;
            // 落定后 0.12s 内还在收，之后彻底消失。
            if (time > glyph.settleTime + 0.12) continue;
            const dx = glyph.x - glyph.enterX;
            const dy = glyph.y - glyph.enterY;
            const dist = Math.hypot(dx, dy);
            if (dist < 6 || glyph.width < 3 || glyph.height < 3) continue;
            const ux = dx / dist;
            const uy = dy / dist;
            const lag = Math.min(30, dist * 0.16);
            const settleFade = time <= glyph.settleTime
                ? 1
                : Math.max(0, 1 - (time - glyph.settleTime) / 0.12);
            const alpha = 0.16 * settleFade * power * (glyph.keyword ? 1.4 : 1);
            if (alpha <= 0.004) continue;
            const halfW = glyph.width * 0.5;
            const halfH = glyph.height * 0.5;
            const cx2 = glyph.x - ux * lag;
            const cy2 = glyph.y - uy * lag;
            const x0 = cx2 - halfW;
            const x1 = cx2 + halfW;
            const y0 = cy2 - halfH;
            const y1 = cy2 + halfH;
            // 只画朝向来路的两条边，不做完整方框：正面的边会让它看起来像另一个字。
            const armX = Math.abs(ux) > Math.abs(uy);
            if (armX) {
                const edge = ux > 0 ? x0 : x1;
                trail.moveTo(edge, y0).lineTo(edge, y1)
                    .stroke({width: 0.85, color: glyph.color, alpha});
            } else {
                const edge = uy > 0 ? y0 : y1;
                trail.moveTo(x0, edge).lineTo(x1, edge)
                    .stroke({width: 0.85, color: glyph.color, alpha});
            }
        }
    };

    /**
     * 引线：相邻两字都落稳之后，从前者边缘牵一根 0.35px 的细线到后者边缘。
     * 每对错开 24ms 长出，句子末尾（progress > 0.9）整条淡出 —— 句子是被缝起来的。
     */
    const drawThread = (
        glyphs: WenflashKineticGlyph[],
        time: number,
        progress: number,
        power: number,
    ) => {
        thread.clear();
        if (power <= 0.02) return;
        const fadeTail = progress > 0.9 ? Math.max(0, 1 - (progress - 0.9) / 0.1) : 1;
        if (fadeTail <= 0.01) return;
        for (let i = 0; i < glyphs.length - 1; i += 1) {
            const a = glyphs[i];
            const b = glyphs[i + 1];
            if (a.rowIndex !== b.rowIndex) continue;
            const pairAt = Math.max(a.settleTime, b.settleTime) + 0.24;
            if (time < pairAt) continue;
            const grow = Math.min(1, (time - pairAt) / 0.35);
            if (grow <= 0) continue;
            const gap = Math.abs(b.finalX - a.finalX) - (a.width + b.width) * 0.5;
            if (gap <= 1.2) continue;
            const y = (a.finalY + b.finalY) * 0.5;
            const x0 = a.finalX + Math.sign(b.finalX - a.finalX) * a.width * 0.5;
            const x1 = b.finalX - Math.sign(b.finalX - a.finalX) * b.width * 0.5;
            const endX = x0 + (x1 - x0) * grow;
            const alpha = 0.3 * fadeTail * power * (a.keyword || b.keyword ? 1.35 : 1);
            if (alpha <= 0.004) continue;
            thread.moveTo(x0 + 1.2, y).lineTo(endX - 1.2, y)
                .stroke({width: 0.7, color: a.color, alpha});
        }
    };

    /**
     * 墨滴上浮：字落定后从字顶飘起来 2~4 颗小墨点，各自延迟不同、往上 6~20px，
     * 一边升一边缩、一边淡。整层里唯一往上走的东西 —— 给一个几乎全是横向几何的效果加一点呼吸。
     */
    const DROP_LIFE = 1.05;
    const drawDrop = (
        glyphs: WenflashKineticGlyph[],
        time: number,
        power: number,
    ) => {
        drop.clear();
        if (power <= 0.02) return;
        for (let i = 0; i < glyphs.length; i += 1) {
            const glyph = glyphs[i];
            if (glyph.width < 4 || glyph.height < 4) continue;
            const count = 2 + Math.floor(temperaHash01(seed, i, 4301) * 3);
            const shortSide = Math.min(glyph.width, glyph.height);
            for (let k = 0; k < count; k += 1) {
                const delay = temperaHash01(seed, i * 11 + k, 4313) * 0.42;
                const born = glyph.settleTime + delay;
                const age = time - born;
                if (age < 0 || age > DROP_LIFE) continue;
                const u = age / DROP_LIFE;
                const rise = (6 + temperaHash01(seed, i * 13 + k, 4327) * 14) * (0.35 + u * 0.65);
                const x = glyph.x + (temperaHash01(seed, i * 17 + k, 4337) - 0.5) * glyph.width * 0.84;
                const y = glyph.y - glyph.height * 0.5 - rise;
                const r = (0.55 + temperaHash01(seed, i * 19 + k, 4349) * 1.15) * (1 - u * 0.55)
                    * Math.max(0.7, Math.min(1.6, shortSide / 26));
                if (r <= 0.15) continue;
                const alpha = 0.34 * (1 - u) * (1 - u) * power
                    * (glyph.keyword ? 1.4 : 1);
                if (alpha <= 0.004) continue;
                drop.circle(x, y, r).fill({color: glyph.color, alpha});
            }
        }
    };

    /**
     * 拍点点名：每次冲击波（impact 上升沿）从左端发射一道亮框，0.42s 内扫到右端。
     * 被扫到的字框亮 0.16s —— 整句像被节拍逐字点了一次名，不是整片一起闪。
     */
    const CALL_SPAN = 0.42;
    const CALL_LIFE = 0.16;
    let lastImpact = 0;
    let callAt = -9;
    const drawCall = (
        glyphs: WenflashKineticGlyph[],
        time: number,
        power: number,
    ) => {
        call.clear();
        if (power <= 0.02) return;
        const age = time - callAt;
        if (age < 0 || age > CALL_SPAN + CALL_LIFE) return;
        // 以整句最左/最右为界，让同一行的每个字都有自己的延迟。
        let minX = Infinity;
        let maxX = -Infinity;
        for (const glyph of glyphs) {
            if (glyph.width < 3) continue;
            if (glyph.finalX < minX) minX = glyph.finalX;
            if (glyph.finalX > maxX) maxX = glyph.finalX;
        }
        const span = Math.max(1, maxX - minX);
        for (const glyph of glyphs) {
            if (glyph.width < 3 || glyph.height < 3) continue;
            if (time < glyph.settleTime) continue;
            const delay = ((glyph.finalX - minX) / span) * CALL_SPAN;
            const local = age - delay;
            if (local < 0 || local > CALL_LIFE) continue;
            const u = local / CALL_LIFE;
            const alpha = 0.34 * (1 - u) * (1 - u) * power * (glyph.keyword ? 1.5 : 1);
            if (alpha <= 0.004) continue;
            const halfW = glyph.width * 0.5 + 1.4;
            const halfH = glyph.height * 0.5 + 1.4;
            call.rect(glyph.x - halfW, glyph.y - halfH, halfW * 2, halfH * 2)
                .stroke({width: 0.9 + (1 - u) * 0.7, color: glyph.color, alpha});
        }
    };

    /**
     * 取景角标：把整句当成一个画面，四角各画一对裁切短臂。
     * 入场 0.45s 内从中心往四角张开；句末 progress > 0.84 时往里收 14px 并淡掉 —— 像一次「收尾对焦」。
     */
    const drawCrop = (
        glyphs: WenflashKineticGlyph[],
        time: number,
        progress: number,
        power: number,
    ) => {
        crop.clear();
        if (power <= 0.02) return;
        let minX = Infinity;
        let maxX = -Infinity;
        let minY = Infinity;
        let maxY = -Infinity;
        let until = 0;
        let color = '';
        for (const glyph of glyphs) {
            if (glyph.width < 3 || glyph.height < 3) continue;
            const halfW = glyph.width * 0.5;
            const halfH = glyph.height * 0.5;
            if (glyph.finalX - halfW < minX) minX = glyph.finalX - halfW;
            if (glyph.finalX + halfW > maxX) maxX = glyph.finalX + halfW;
            if (glyph.finalY - halfH < minY) minY = glyph.finalY - halfH;
            if (glyph.finalY + halfH > maxY) maxY = glyph.finalY + halfH;
            if (glyph.settleTime > until) until = glyph.settleTime;
            if (!color) color = glyph.color;
        }
        if (!Number.isFinite(minX) || maxX - minX < 8) return;
        const pad = Math.max(6, (maxY - minY) * 0.28);
        minX -= pad;
        maxX += pad;
        minY -= pad;
        maxY += pad;
        const open = Math.min(1, Math.max(0, (time - (until - 0.45)) / 0.45));
        const close = progress > 0.84 ? Math.min(1, (progress - 0.84) / 0.16) : 0;
        const shrink = (1 - open) * 26 + close * 16;
        const alpha = 0.24 * power * open * (1 - close);
        if (alpha <= 0.004) return;
        minX += shrink;
        maxX -= shrink;
        minY += shrink;
        maxY -= shrink;
        if (maxX - minX < 6 || maxY - minY < 6) return;
        const arm = Math.min(18, (maxX - minX) * 0.08);
        const draw = (x: number, y: number, dx: number, dy: number) => {
            crop.moveTo(x, y).lineTo(x + dx * arm, y)
                .stroke({width: 1.1, color, alpha});
            crop.moveTo(x, y).lineTo(x, y + dy * arm)
                .stroke({width: 1.1, color, alpha});
        };
        draw(minX, minY, 1, 1);
        draw(maxX, minY, -1, 1);
        draw(minX, maxY, 1, -1);
        draw(maxX, maxY, -1, -1);
    };

    /**
     * 重点词余晖：整片闪的时候（flashAlpha 高）在重点词上铺一块 accent 色，
     * 比整片闪晚 0.3s 褪干净 —— 全场只有一个颜色，只落在重点词上。
     * 不是描边也不是发光，是一块方方正正的色块，和文闪的几何语言一致。
     */
    const drawGlow = (
        glyphs: WenflashKineticGlyph[],
        time: number,
        flashAlpha: number,
        power: number,
    ) => {
        glow.clear();
        if (power <= 0.02 || flashAlpha <= 0.01) return;
        for (const glyph of glyphs) {
            if (!glyph.keyword || glyph.width < 3 || glyph.height < 3) continue;
            if (time < glyph.settleTime) continue;
            // 先暗后亮的一条呼吸曲线：闪到顶之前铺上，闪完之后再多留 0.3s。
            const tail = Math.min(1, flashAlpha * 0.9 + 0.1);
            const alpha = 0.16 * tail * power;
            if (alpha <= 0.004) continue;
            const halfW = glyph.width * 0.52;
            const halfH = glyph.height * 0.56;
            glow.rect(glyph.x - halfW, glyph.y - halfH, halfW * 2, halfH * 2)
                .fill({color: palette.accent, alpha});
        }
    };

    /**
     * 场景浮尘：铺满整屏的一层极淡尘埃（0..width / 0..height），缓慢上升 + 左右轻摆。
     * 位置只由全局时间决定、种子与句子无关 —— 换句时不会重排，看起来像同一间屋子里的空气。
     */
    const dustDraw = (
        time: number,
        speed01: number,
        power: number,
    ) => {
        dust.clear();
        if (power <= 0.02) return;
        const w = frame?.width ?? 0;
        const h = frame?.height ?? 0;
        if (w < 40 || h < 40) return;
        const count = Math.round(Math.min(120, Math.max(40, (w * h) / 22000)));
        for (let i = 0; i < count; i += 1) {
            const depth = temperaHash01(i, 1, 5101);
            const baseX = temperaHash01(i, 2, 5107) * w;
            const baseY = temperaHash01(i, 3, 5113) * h;
            const rise = (5 + depth * 16) * (0.5 + speed01);
            const sway = 6 + depth * 20;
            const swayW = 0.22 + temperaHash01(i, 4, 5119) * 0.5;
            const phase = temperaHash01(i, 5, 5121) * 6.2831853;
            const x = baseX + Math.sin(time * swayW + phase) * sway;
            let y = baseY - ((time * rise) % (h + 80));
            if (y < -40) y += h + 80;
            const r = 0.4 + depth * 1.7;
            const twinkle = 0.75 + 0.25 * Math.sin(time * (0.6 + depth) + phase * 2.3);
            const alpha = (0.05 + depth * 0.1) * twinkle * power;
            if (alpha <= 0.003) continue;
            const color = temperaHash01(i, 6, 5127) < 0.22 ? palette.accent : palette.ink;
            dust.circle(x, y, r).fill({color, alpha});
        }
    };

    /**
     * 体积光：三道平行光柱从画外（左上）斜切进来，每道由 18 条细线堆出软边。
     * 亮度随时间极慢呼吸（0.09Hz 量级），横向轻微游走 —— 画面因此有了一个固定的光源方向，
     * 后面所有需要“受光”的东西（浮尘、纸面、字的余晖）都靠它站住。
     */
    const SHAFT_STRIPES = 18;
    const drawShaft = (
        time: number,
        power: number,
    ) => {
        shaft.clear();
        if (power <= 0.02) return;
        const w = frame?.width ?? 0;
        const h = frame?.height ?? 0;
        if (w < 40 || h < 40) return;
        const span = Math.hypot(w, h);
        const breathe = 0.72 + 0.28 * Math.sin(time * 0.55);
        const drift = Math.sin(time * 0.17) * w * 0.035;
        for (let band = 0; band < 3; band += 1) {
            const bw = w * (0.1 + band * 0.05);
            const baseX = w * (0.16 + band * 0.3) + drift * (0.6 + band * 0.35);
            const skew = 0.42;
            const strength = (0.5 - band * 0.12) * breathe;
            for (let k = 0; k < SHAFT_STRIPES; k += 1) {
                const t = k / (SHAFT_STRIPES - 1);
                const offset = (t - 0.5) * bw;
                const envelope = Math.sin(Math.PI * t);
                const alpha = 0.055 * envelope * envelope * strength * power;
                if (alpha <= 0.003) continue;
                const x0 = baseX + offset;
                shaft.moveTo(x0 - span * skew, -span * 0.2)
                    .lineTo(x0 + span * (1 - skew), h + span * 0.2)
                    .stroke({width: bw / SHAFT_STRIPES * 1.6, color: palette.paper, alpha});
            }
        }
    };

    /**
     * 远景结构：一条地平线 + 往消失点收的竖线 + 远处两台滚筒的弧。
     * 全部用极细的线、极低的浓度（3%~6%），只负责“那儿有个空间”，不抢字。
     * 消失点随全局时间极慢横移（周期约 40s），所以换句时它会自然连续，像镜头一直在缓缓摇。
     */
    const drawBackdrop = (
        time: number,
        power: number,
    ) => {
        backdrop.clear();
        if (power <= 0.02) return;
        const w = frame?.width ?? 0;
        const h = frame?.height ?? 0;
        if (w < 40 || h < 40) return;
        const sway = Math.sin(time * 0.157) * w * 0.012;
        const vpX = w * 0.5 + sway;
        const horizon = h * 0.64;
        const color = palette.ink;
        // 地平线：一条略实的横线，压住整个空间的下半部。
        backdrop.moveTo(-w * 0.1, horizon).lineTo(w * 1.1, horizon)
            .stroke({width: 0.9, color, alpha: 0.06 * power});
        // 横向网格：越靠近观众越稀疏（t^1.7），给地面一个往后退的加速度感。
        for (let k = 1; k <= 6; k += 1) {
            const t = Math.pow(k / 6, 1.7);
            const y = horizon + (h - horizon) * t;
            const alpha = 0.05 * (1 - t * 0.55) * power;
            if (alpha <= 0.003) continue;
            backdrop.moveTo(-w * 0.1, y).lineTo(w * 1.1, y)
                .stroke({width: 0.7, color, alpha});
        }
        // 纵向网格：从地平线上向消失点收，左右各 6 条。
        for (let i = -6; i <= 6; i += 1) {
            if (i === 0) continue;
            const xt = vpX + i * w * 0.028;
            const xb = vpX + i * w * 0.22;
            const alpha = 0.045 * (1 - Math.abs(i) / 8) * power;
            if (alpha <= 0.003) continue;
            backdrop.moveTo(xt, horizon).lineTo(xb, h + 2)
                .stroke({width: 0.7, color, alpha});
        }
        // 远景滚筒：两台机器的轮廓，只画可见的那段弧。
        for (let m = 0; m < 2; m += 1) {
            const cx = w * (m === 0 ? 0.12 : 0.88) + sway * 1.8;
            const cy = -h * 0.16;
            const r = h * (0.3 + m * 0.05);
            const alpha = 0.05 * power;
            backdrop.arc(cx, cy, r, 0.25, Math.PI - 0.25)
                .stroke({width: 1, color, alpha});
            backdrop.arc(cx, cy, r * 0.92, 0.4, Math.PI - 0.4)
                .stroke({width: 0.7, color, alpha: alpha * 0.7});
        }
    };

    /**
     * 离场碎屑：句子退场时，每颗字边上剥 2~3 片墨屑，各自带轻微初速往下掉（g = 320px/s²），
     * 旋转着、越掉越淡。错峰按字的位置给延迟 —— 句子是「一边散一边走」，不是整块消失。
     */
    const FLAKE_LIFE = 1.15;
    const drawFlake = (
        glyphs: WenflashKineticGlyph[],
        exit: number,
        power: number,
    ) => {
        flake.clear();
        if (power <= 0.02 || exit <= 0.001) return;
        const span = Math.max(0.001, exit);
        for (let i = 0; i < glyphs.length; i += 1) {
            const glyph = glyphs[i];
            if (glyph.width < 4 || glyph.height < 4) continue;
            const count = 2 + Math.floor(temperaHash01(seed, i, 6101) * 2);
            const delay = temperaHash01(seed, i, 6103) * 0.35;
            for (let k = 0; k < count; k += 1) {
                const born = delay;
                const age = (span * 1.25 - born) * FLAKE_LIFE;
                if (age < 0 || age > FLAKE_LIFE) continue;
                const u = age / FLAKE_LIFE;
                const vx = (temperaHash01(seed, i * 7 + k, 6109) - 0.5) * 46;
                const vy = -8 + temperaHash01(seed, i * 9 + k, 6113) * 16;
                const g = 320;
                const x = glyph.finalX + (temperaHash01(seed, i * 11 + k, 6119) - 0.5) * glyph.width;
                const y = glyph.finalY + (temperaHash01(seed, i * 13 + k, 6121) - 0.5) * glyph.height
                    + vy * age + 0.5 * g * age * age;
                const x2 = x + vx * age;
                const size = 1.1 + temperaHash01(seed, i * 17 + k, 6127) * 2.2;
                const alpha = 0.4 * (1 - u) * (1 - u) * power
                    * (glyph.keyword ? 1.3 : 1);
                if (alpha <= 0.004) continue;
                const rot = age * (2 + temperaHash01(seed, i * 19 + k, 6131) * 4);
                const cos = Math.cos(rot);
                const sin = Math.sin(rot);
                const half = size * 0.5;
                flake.moveTo(x2 + cos * half - sin * half, y + sin * half + cos * half)
                    .lineTo(x2 - cos * half - sin * half, y - sin * half + cos * half)
                    .stroke({width: 1.2, color: glyph.color, alpha});
            }
        }
    };

    /**
     * 先落影：字还在飞的时候，座位处先出现它最终位置的一块淡印（4%~8% 浓度 + 左上角一个 3px 的角标），
     * 越接近落定越实；字落进去后 0.18s 内退掉。等于把「这一格是留给它的」画出来。
     */
    const drawGhost = (
        glyphs: WenflashKineticGlyph[],
        time: number,
        power: number,
    ) => {
        ghost.clear();
        if (power <= 0.02) return;
        for (const glyph of glyphs) {
            if (glyph.width < 3 || glyph.height < 3) continue;
            const lead = glyph.settleTime - glyph.startTime;
            if (lead < 0.12) continue;
            const sinceStart = time - glyph.startTime;
            // 只在飞行中后段出现：前 35% 不画，落定后 0.18s 收掉。
            const appear = (sinceStart / lead - 0.35) / 0.65;
            if (appear <= 0) continue;
            const afterSettle = time - glyph.settleTime;
            if (afterSettle > 0.18) continue;
            const fade = appear >= 1 ? 1 : Math.min(1, appear);
            const out = afterSettle > 0 ? Math.max(0, 1 - afterSettle / 0.18) : 1;
            const alpha = (0.04 + 0.05 * fade) * out * power
                * (glyph.keyword ? 1.45 : 1);
            if (alpha <= 0.004) continue;
            const halfW = glyph.width * 0.5;
            const halfH = glyph.height * 0.5;
            ghost.rect(glyph.finalX - halfW, glyph.finalY - halfH, halfW * 2, halfH * 2)
                .fill({color: glyph.color, alpha});
            // 左上角一小段角标：告诉眼睛「这一格是给它留的」。
            const arm = Math.min(5, glyph.width * 0.18);
            ghost.moveTo(glyph.finalX - halfW, glyph.finalY - halfH)
                .lineTo(glyph.finalX - halfW + arm, glyph.finalY - halfH)
                .stroke({width: 0.9, color: glyph.color, alpha: Math.min(0.5, alpha * 5)});
        }
    };

    /**
     * 呼吸标尺：整句下方一根细尺（两端各一小段竖须 + 中点一个刻度），
     * 长度随 impact 轻微伸缩（±3%），明暗随拍子起伏。字距本身由引擎排版决定、装饰层动不了，
     * 所以这层画的是「这一行现在有多紧」的读数，而不是去推字。
     */
    const drawBreath = (
        glyphs: WenflashKineticGlyph[],
        time: number,
        impact: number,
        power: number,
    ) => {
        breath.clear();
        if (power <= 0.02) return;
        let minX = Infinity;
        let maxX = -Infinity;
        let baseY = -Infinity;
        let color = '';
        for (const glyph of glyphs) {
            if (glyph.width < 3) continue;
            if (glyph.finalX < minX) minX = glyph.finalX;
            if (glyph.finalX > maxX) maxX = glyph.finalX;
            const bottom = glyph.finalY + glyph.height * 0.5;
            if (bottom > baseY) baseY = bottom;
            if (!color) color = glyph.color;
        }
        if (!Number.isFinite(minX) || maxX - minX < 10) return;
        const beat = Math.max(0, Math.min(1, impact));
        const slow = 0.5 + 0.5 * Math.sin(time * 1.9);
        const grow = 1 + beat * 0.03 + slow * 0.006;
        const halfW = ((maxX - minX) * 0.5 + 8) * grow;
        const cx = (minX + maxX) * 0.5;
        const y = baseY + 9;
        const alpha = (0.1 + 0.16 * beat) * power;
        if (alpha <= 0.004) return;
        breath.moveTo(cx - halfW, y).lineTo(cx + halfW, y)
            .stroke({width: 0.8, color, alpha});
        const tick = 3.2 + beat * 2;
        breath.moveTo(cx - halfW, y - tick).lineTo(cx - halfW, y + tick * 0.5)
            .stroke({width: 0.9, color, alpha});
        breath.moveTo(cx + halfW, y - tick).lineTo(cx + halfW, y + tick * 0.5)
            .stroke({width: 0.9, color, alpha});
        // 中点一个短刻度：整句的「间距读数」标在这里。
        breath.moveTo(cx, y - 2.2).lineTo(cx, y + 2.2)
            .stroke({width: 0.9, color, alpha: alpha * 1.2});
    };

    /**
     * 裁切线：句子左右任意一侧越过安全区（画宽 8%）时，在那一侧画一条竖向虚线裁切标记，
     * 外加三小道出血刻度 —— 印刷厂画在版边的那种记号。句子没顶到边界就什么都不画。
     */
    const drawTrim = (
        time: number,
        glyphs: WenflashKineticGlyph[],
        power: number,
    ) => {
        trim.clear();
        if (power <= 0.02) return;
        const w = frame?.width ?? 0;
        if (w < 40) return;
        const safe = w * 0.08;
        let minX = Infinity;
        let maxX = -Infinity;
        let minY = Infinity;
        let maxY = -Infinity;
        let color = '';
        for (const glyph of glyphs) {
            if (glyph.width < 3) continue;
            const halfW = glyph.width * 0.5;
            if (glyph.finalX - halfW < minX) minX = glyph.finalX - halfW;
            if (glyph.finalX + halfW > maxX) maxX = glyph.finalX + halfW;
            if (glyph.finalY - glyph.height * 0.5 < minY) minY = glyph.finalY - glyph.height * 0.5;
            if (glyph.finalY + glyph.height * 0.5 > maxY) maxY = glyph.finalY + glyph.height * 0.5;
            if (!color) color = glyph.color;
        }
        if (!Number.isFinite(minX)) return;
        const top = minY - 10;
        const bottom = maxY + 10;
        const fade = 0.86 + 0.14 * Math.sin(time * 1.3);
        const drawSide = (x: number, inward: number) => {
            const alpha = 0.16 * fade * power;
            // 竖虚线：每 7px 一段，5px 实 2px 空。
            for (let y = top; y < bottom; y += 7) {
                trim.moveTo(x, y).lineTo(x, Math.min(bottom, y + 5))
                    .stroke({width: 0.9, color, alpha});
            }
            // 出血刻度：三道短横线，朝画面外。
            for (let k = 0; k < 3; k += 1) {
                const y = top + (bottom - top) * (0.28 + k * 0.22);
                trim.moveTo(x, y).lineTo(x + inward * (5 + k), y)
                    .stroke({width: 0.8, color, alpha: alpha * 0.85});
            }
        };
        if (minX < safe) drawSide(safe, -1);
        if (maxX > w - safe) drawSide(w - safe, 1);
    };

    /**
     * 章末双线：整句收完之后（最后一颗落定 + 0.9s 墨线走完 + 0.35s 停顿），
     * 句子下方一粗（1.5px）一细（0.55px，间距 3.2px）两道横线从左端生长到右端，
     * 0.6 秒长满；之后一直留着，退场时随句子淡掉。
     */
    const drawFinalRule = (
        glyphs: WenflashKineticGlyph[],
        time: number,
        exit: number,
        power: number,
    ) => {
        finalRule.clear();
        if (power <= 0.02) return;
        let minX = Infinity;
        let maxX = -Infinity;
        let maxY = -Infinity;
        let settle = 0;
        for (const glyph of glyphs) {
            if (glyph.width < 4) continue;
            minX = Math.min(minX, glyph.finalX - glyph.width * 0.5);
            maxX = Math.max(maxX, glyph.finalX + glyph.width * 0.5);
            maxY = Math.max(maxY, glyph.finalY + glyph.height * 0.5);
            settle = Math.max(settle, glyph.settleTime);
        }
        if (!Number.isFinite(minX) || maxX - minX < 10) return;
        const start = settle + 1.25;
        const age = time - start;
        if (age < 0) return;
        const grow = Math.min(1, age / 0.6);
        const fade = Math.max(0, 1 - exit);
        const alpha = 0.3 * power * fade;
        const full = maxX - minX;
        const w = full * grow;
        const x = minX;
        const y = maxY + 12;
        finalRule.rect(x, y, w, 1.5).fill({color: palette.ink, alpha: alpha * 0.85});
        finalRule.rect(x, y + 4.7, w, 0.55).fill({color: palette.ink, alpha: alpha * 0.5});
    };

    /**
     * 纸纹水印：手抄纸的「帘纹」—— 每 4px 一道横向细纹（压纸时竹帘留下），每 40px 一道
     * 竖向链线（帘子编线）。铺满句子包围盒再外扩 14px，浓度只有 0.03 量级，
     * 随句子退场淡掉。它不给画面增加主体，只让这块区域从「悬着的字」变成「一页纸」。
     */
    const LAID_GAP = 4;
    const CHAIN_GAP = 40;
    const drawLaid = (
        glyphs: WenflashKineticGlyph[],
        exit: number,
        time: number,
        power: number,
    ) => {
        laid.clear();
        if (power <= 0.02) return;
        let minX = Infinity;
        let maxX = -Infinity;
        let minY = Infinity;
        let maxY = -Infinity;
        for (const glyph of glyphs) {
            if (glyph.width < 4) continue;
            minX = Math.min(minX, glyph.finalX - glyph.width * 0.5);
            maxX = Math.max(maxX, glyph.finalX + glyph.width * 0.5);
            minY = Math.min(minY, glyph.finalY - glyph.height * 0.5);
            maxY = Math.max(maxY, glyph.finalY + glyph.height * 0.5);
        }
        if (!Number.isFinite(minX) || maxX - minX < 12) return;
        const pad = 14;
        const left = minX - pad;
        const right = maxX + pad;
        const top = minY - pad;
        const bottom = maxY + pad;
        const fade = Math.max(0, 1 - exit);
        const breathe = 0.8 + 0.2 * Math.sin(time * 0.6);
        const base = 0.03 * power * fade * breathe;
        const width = right - left;
        const height = bottom - top;
        if (width <= 0 || height <= 0) return;
        for (let y = top; y <= bottom; y += LAID_GAP) {
            laid.rect(left, y, width, 0.6).fill({color: palette.ink, alpha: base});
        }
        for (let x = left; x <= right; x += CHAIN_GAP) {
            laid.rect(x, top, 0.7, height).fill({color: palette.ink, alpha: base * 1.6});
        }
    };

    /**
     * 纸角折痕：句子包围盒的某个角上折一角。折面的对折线是一条对角线，折角内侧
     * 再铺一层极淡的纸色高光（表示这一角翘起来了）。整层跟着退场淡掉。
     */
    const CREASE_SIZE = 34;
    const drawCrease = (
        glyphs: WenflashKineticGlyph[],
        exit: number,
        time: number,
        power: number,
    ) => {
        crease.clear();
        if (power <= 0.02) return;
        let minX = Infinity;
        let maxX = -Infinity;
        let minY = Infinity;
        let maxY = -Infinity;
        for (const glyph of glyphs) {
            if (glyph.width < 4) continue;
            minX = Math.min(minX, glyph.finalX - glyph.width * 0.5);
            maxX = Math.max(maxX, glyph.finalX + glyph.width * 0.5);
            minY = Math.min(minY, glyph.finalY - glyph.height * 0.5);
            maxY = Math.max(maxY, glyph.finalY + glyph.height * 0.5);
        }
        if (!Number.isFinite(minX) || maxX - minX < 12) return;
        const boxW = maxX - minX;
        const boxH = maxY - minY;
        const size = Math.max(14, Math.min(CREASE_SIZE, Math.min(boxW, boxH) * 0.42));
        const pad = 6;
        const left = minX - pad;
        const right = maxX + pad;
        const top = minY - pad;
        const bottom = maxY + pad;
        const rightSide = creaseCorner % 2 === 1;
        const bottomSide = creaseCorner >= 2;
        const cx = rightSide ? right : left;
        const cy = bottomSide ? bottom : top;
        const sx = rightSide ? -1 : 1;
        const sy = bottomSide ? -1 : 1;
        const fade = Math.max(0, 1 - exit);
        const breathe = 0.85 + 0.15 * Math.sin(time * 0.9);
        const alpha = 0.16 * power * fade * breathe;
        // 折角：两条直角边 + 一条对折线。
        crease.moveTo(cx, cy).lineTo(cx + sx * size, cy)
            .stroke({width: 0.9, color: palette.ink, alpha: alpha * 0.9});
        crease.moveTo(cx, cy).lineTo(cx, cy + sy * size)
            .stroke({width: 0.9, color: palette.ink, alpha: alpha * 0.9});
        crease.moveTo(cx + sx * size, cy).lineTo(cx, cy + sy * size)
            .stroke({width: 0.9, color: palette.ink, alpha});
        // 折面里侧一层纸色高光，让这一角看起来翘起来。
        crease.moveTo(cx + sx * size, cy).lineTo(cx, cy + sy * size)
            .lineTo(cx + sx * size, cy + sy * size).lineTo(cx + sx * size, cy)
            .closePath()
            .fill({color: palette.paper, alpha: alpha * 0.5});
    };

    /**
     * 墨线穿行：整句落定之后，一条 0.9px 的细墨线从句子左端外面走进来，走到右端外面，
     * 全程按句宽定时（约 0.9 秒）。线走过哪颗字，那颗字的字格就亮一下（框外扩 1px、
     * 浓度随「离线的距离」衰减）—— 于是画面里同时有两条线：字按自己的时间入场、
     * 墨线按句宽走一遍。
     */
    const DRAW_TRAVEL = 0.9;
    const drawTravel = (
        glyphs: WenflashKineticGlyph[],
        time: number,
        power: number,
    ) => {
        travel.clear();
        if (power <= 0.02) return;
        let minX = Infinity;
        let maxX = -Infinity;
        let minY = Infinity;
        let maxY = -Infinity;
        let settle = 0;
        for (const glyph of glyphs) {
            if (glyph.width < 4) continue;
            minX = Math.min(minX, glyph.finalX - glyph.width * 0.5);
            maxX = Math.max(maxX, glyph.finalX + glyph.width * 0.5);
            minY = Math.min(minY, glyph.finalY - glyph.height * 0.5);
            maxY = Math.max(maxY, glyph.finalY + glyph.height * 0.5);
            settle = Math.max(settle, glyph.settleTime);
        }
        if (!Number.isFinite(minX) || maxX - minX < 8) return;
        const age = time - settle;
        if (age < 0 || age > DRAW_TRAVEL + 0.6) return;
        const t = Math.min(1, age / DRAW_TRAVEL);
        const pad = 10;
        const x = minX - pad + (maxX - minX + pad * 2) * t;
        const fade = age <= DRAW_TRAVEL ? 1 : Math.max(0, 1 - (age - DRAW_TRAVEL) / 0.6);
        // 主线：只在字行高度范围内，末端带一点渐隐。
        travel.moveTo(x, minY - 3).lineTo(x, maxY + 3)
            .stroke({width: 0.9, color: palette.ink, alpha: 0.26 * power * fade});
        travel.rect(minX - pad, (minY + maxY) * 0.5 - 0.45, x - (minX - pad), 0.9)
            .fill({color: palette.ink, alpha: 0.07 * power * fade});
        for (const glyph of glyphs) {
            if (glyph.width < 6) continue;
            const d = Math.abs(glyph.finalX - x);
            const reach = glyph.width * 0.5 + 5;
            if (d > reach) continue;
            const near = 1 - d / reach;
            const alpha = 0.22 * near * near * power * fade;
            travel.rect(glyph.finalX - glyph.width * 0.54, glyph.finalY - glyph.height * 0.54,
                glyph.width * 1.08, glyph.height * 1.08)
                .stroke({width: 0.9, color: glyph.keyword ? palette.accent : palette.ink, alpha});
        }
    };

    /**
     * 分组拍尺：按行把字每三颗切一组，组里第一颗开始入场时，下方亮出这一组的括线
     * （两端竖须 + 中间一贯横线），0.7 秒内从中心向两侧长满再淡掉 —— 把「均匀错峰」
     * 读成「三个一组、一组一拍」。
     */
    const GROUP_SIZE = 3;
    const GROUP_MS = 0.7;
    const drawGroupTick = (
        glyphs: WenflashKineticGlyph[],
        time: number,
        power: number,
    ) => {
        groupTick.clear();
        if (power <= 0.02) return;
        let i = 0;
        while (i < glyphs.length) {
            const row = glyphs[i].rowIndex;
            const group: WenflashKineticGlyph[] = [];
            while (i < glyphs.length && glyphs[i].rowIndex === row && group.length < GROUP_SIZE) {
                group.push(glyphs[i]);
                i += 1;
            }
            if (group.length < 2) continue;
            const start = Math.min(...group.map((g) => g.startTime));
            const end = Math.max(...group.map((g) => g.settleTime));
            const age = time - start;
            if (age < 0 || time > end + GROUP_MS) continue;
            const grow = Math.min(1, Math.max(0, age / GROUP_MS));
            const fade = time <= end ? 1 : Math.max(0, 1 - (time - end) / GROUP_MS);
            let minX = Infinity;
            let maxX = -Infinity;
            let maxY = -Infinity;
            for (const glyph of group) {
                minX = Math.min(minX, glyph.finalX - glyph.width * 0.5);
                maxX = Math.max(maxX, glyph.finalX + glyph.width * 0.5);
                maxY = Math.max(maxY, glyph.finalY + glyph.height * 0.5);
            }
            if (!Number.isFinite(minX) || maxX - minX < 6) continue;
            const y = maxY + 7;
            const full = maxX - minX;
            const half = full * 0.5 * grow;
            const cx = (minX + maxX) * 0.5;
            const alpha = 0.14 * power * fade;
            groupTick.moveTo(cx - half, y).lineTo(cx + half, y)
                .stroke({width: 0.8, color: palette.ink, alpha});
            for (const edge of [-1, 1]) {
                const x = cx + half * edge;
                groupTick.moveTo(x, y).lineTo(x, y + 3.2 * grow)
                    .stroke({width: 0.8, color: palette.ink, alpha});
            }
        }
    };

    /**
     * 风向偏移：入场那一刻，每颗字身后拖两三道横线，长度按字序递增（越靠后越长），
     * 说明这句是被一阵风从一侧推过来的；字一落定，线立刻收干净。
     * 线只画在「来路侧」，所以整句看起来有一个统一的风向。
     */
    const drawWind = (
        glyphs: WenflashKineticGlyph[],
        time: number,
        power: number,
    ) => {
        wind.clear();
        if (power <= 0.02) return;
        const total = Math.max(1, glyphs.length - 1);
        for (let i = 0; i < glyphs.length; i += 1) {
            const glyph = glyphs[i];
            if (glyph.width < 4) continue;
            if (time >= glyph.settleTime) continue;
            const frac = i / total;
            const len = (10 + frac * 30) * (0.6 + 0.4 * Math.sin(time * 6 + i));
            const x = glyph.x - windDir * glyph.width * 0.5;
            const y = glyph.y;
            const alpha = 0.12 * power * Math.max(0.25, glyph.alpha) * (1 - frac * 0.35);
            wind.moveTo(x, y).lineTo(x - windDir * len, y)
                .stroke({width: 0.9, color: palette.paper, alpha});
            if (i % 2 === 0) {
                wind.moveTo(x, y - glyph.height * 0.22)
                    .lineTo(x - windDir * len * 0.62, y - glyph.height * 0.22)
                    .stroke({width: 0.7, color: palette.paper, alpha: alpha * 0.7});
            }
        }
    };

    /**
     * 纸背反印：整句绕自己的水平中线翻到下面去，画一层极淡的字格反印 ——
     * 读作「墨太重，透到纸背」。字格镜像后位置会跑出句外，这是有意的：
     * 反印本来就该在背面偏出去。浓度 0.045 填充 + 0.055 描边，整层随 0.6Hz 微呼吸。
     */
    const drawShowThrough = (
        glyphs: WenflashKineticGlyph[],
        time: number,
        progress: number,
        power: number,
    ) => {
        showThrough.clear();
        if (power <= 0.02 || progress > 0.98) return;
        let minY = Infinity;
        let maxY = -Infinity;
        for (const glyph of glyphs) {
            if (glyph.width < 6) continue;
            if (glyph.finalY - glyph.height * 0.5 < minY) minY = glyph.finalY - glyph.height * 0.5;
            if (glyph.finalY + glyph.height * 0.5 > maxY) maxY = glyph.finalY + glyph.height * 0.5;
        }
        if (!Number.isFinite(minY)) return;
        const axis = (minY + maxY) * 0.5;
        const breathe = 0.75 + 0.25 * Math.sin(time * 3.8);
        for (const glyph of glyphs) {
            if (glyph.width < 6 || glyph.height < 8) continue;
            const mirroredY = axis + (axis - glyph.finalY);
            const w = glyph.width * 0.94;
            const h = glyph.height * 0.94;
            const alpha = 0.05 * power * breathe * Math.max(0.3, glyph.alpha);
            showThrough.rect(glyph.finalX - w * 0.5, mirroredY - h * 0.5, w, h)
                .fill({color: palette.ink, alpha: alpha * 0.8});
            showThrough.rect(glyph.finalX - w * 0.5, mirroredY - h * 0.5, w, h)
                .stroke({width: 0.7, color: palette.ink, alpha});
        }
    };

    /**
     * 墨色分层：活字压印时墨会被挤到字脚，所以每颗字的下缘积一条由浓到淡的墨带。
     * 三层分别是字高 7% / 5% / 3.5% 的横条，浓度 0.17 / 0.1 / 0.055，宽度略窄于字（0.92），
     * 每颗字左右各偏一点，避免整句变成一条整齐的横线。
     */
    const INK_POOL_LAYERS = [
        {h: 0.07, a: 0.17},
        {h: 0.05, a: 0.1},
        {h: 0.035, a: 0.055},
    ];
    const drawInkPool = (
        glyphs: WenflashKineticGlyph[],
        time: number,
        impact: number,
        power: number,
    ) => {
        inkPool.clear();
        if (power <= 0.02) return;
        const swell = 0.85 + impact * 0.35 + Math.sin(time * 0.8) * 0.06;
        for (const glyph of glyphs) {
            if (glyph.width < 6 || glyph.height < 8) continue;
            const bottom = glyph.finalY + glyph.height * 0.5;
            const jitter = (temperaHash01(seed, glyph.index, 2857) - 0.5) * glyph.width * 0.1;
            const w = glyph.width * 0.92 * (glyph.keyword ? 1.05 : 1);
            const colour = glyph.keyword ? palette.accent : palette.ink;
            let y = bottom;
            for (let k = 0; k < INK_POOL_LAYERS.length; k += 1) {
                const layer = INK_POOL_LAYERS[k];
                const h = Math.max(0.7, glyph.height * layer.h * swell);
                const alpha = layer.a * power * Math.max(0.35, glyph.alpha);
                inkPool.rect(glyph.finalX - w * 0.5 + jitter, y, w, h)
                    .fill({color: colour, alpha});
                y -= h * 0.72;
            }
        }
    };

    /**
     * 字距错版：每隔 3~5 颗字挑一颗，把它的「字格」（1px 细方框）画偏 1.5~3.5px，
     * 偏的方向按字序号固定、幅度随播放缓慢漂移（0.4~0.7px 的呼吸）。
     * 方框比字本身大 8%，这样偏出去的那条边才看得出来 —— 读作活字没对准格子。
     */
    const drawMisreg = (
        glyphs: WenflashKineticGlyph[],
        time: number,
        progress: number,
        power: number,
    ) => {
        misreg.clear();
        if (power <= 0.02 || progress > 0.98) return;
        for (let i = 0; i < glyphs.length; i += 1) {
            const glyph = glyphs[i];
            if (glyph.width < 6) continue;
            const step = 3 + Math.floor(temperaHash01(seed, i, 2833) * 3);
            if (i % step !== 0) continue;
            const drift = 1.5 + temperaHash01(seed, i, 2837) * 2;
            const bob = Math.sin(time * 0.7 + i * 1.7) * 0.6;
            const dx = (temperaHash01(seed, i, 2839) < 0.5 ? -1 : 1) * (drift + bob);
            const dy = (temperaHash01(seed, i, 2843) < 0.5 ? -1 : 1) * (drift * 0.6 + bob * 0.5);
            const w = glyph.width * 1.08;
            const h = glyph.height * 1.08;
            const alpha = 0.09 * power * (0.7 + 0.3 * Math.sin(time * 0.9 + i));
            misreg.rect(glyph.finalX + dx - w * 0.5, glyph.finalY + dy - h * 0.5, w, h)
                .stroke({width: 0.8, color: glyph.keyword ? palette.accent : palette.ink, alpha});
        }
    };

    /**
     * 字块落版：整句先落一块比句子大一圈的铅字底板，字再压在它上面。
     * 底板在入场开头 0.28 内从 1.06 倍收到 0.995 倍（落下来会回弹一点点），
     * 露出的时间一直到整句最后一次落定之后 0.5，然后淡掉 —— 所以「先有块，后有字」。
     */
    const drawSlab = (
        glyphs: WenflashKineticGlyph[],
        progress: number,
        enter: number,
        power: number,
    ) => {
        slab.clear();
        if (power <= 0.02) return;
        let minX = Infinity;
        let maxX = -Infinity;
        let minY = Infinity;
        let maxY = -Infinity;
        for (const glyph of glyphs) {
            if (glyph.width < 3) continue;
            if (glyph.finalX - glyph.width * 0.5 < minX) minX = glyph.finalX - glyph.width * 0.5;
            if (glyph.finalX + glyph.width * 0.5 > maxX) maxX = glyph.finalX + glyph.width * 0.5;
            if (glyph.finalY - glyph.height * 0.5 < minY) minY = glyph.finalY - glyph.height * 0.5;
            if (glyph.finalY + glyph.height * 0.5 > maxY) maxY = glyph.finalY + glyph.height * 0.5;
        }
        if (!Number.isFinite(minX) || maxX - minX < 10) return;
        const pad = Math.max(9, (maxY - minY) * 0.22);
        const appear = Math.min(1, enter / 0.28);
        const settle = appear * appear * (3 - 2 * appear);
        const scale = 1.06 + (0.995 - 1.06) * settle;
        const cx = (minX + maxX) * 0.5;
        const cy = (minY + maxY) * 0.5;
        const w = (maxX - minX + pad * 2) * scale;
        const h = (maxY - minY + pad * 2) * scale;
        // 收尾：最后一次落定之后慢慢退，别跟正文字抢。
        const tail = progress < 0.94 ? 1 : Math.max(0, 1 - (progress - 0.94) / 0.06);
        if (tail <= 0.01) return;
        slab.roundRect(cx - w * 0.5, cy - h * 0.5, w, h, 5)
            .fill({color: palette.ink, alpha: 0.05 * power * tail * settle});
        slab.roundRect(cx - w * 0.5, cy - h * 0.5, w, h, 5)
            .stroke({width: 0.9, color: palette.ink, alpha: 0.09 * power * tail * settle});
    };

    /**
     * 擦除底稿：退场那段（`exit`）里，一道很宽的擦痕从句子右端扫到左端。
     * 擦痕本身是纸色（在字之下，所以读作「纸被擦亮」），前沿带三根淡墨横痕 ——
     * 先被擦过的地方留下这几道痕，等整句散完一起消失。
     */
    const ERASE_STRIPES = 3;
    const drawErase = (
        glyphs: WenflashKineticGlyph[],
        exit: number,
        power: number,
    ) => {
        erase.clear();
        if (power <= 0.02 || exit <= 0.02) return;
        let minX = Infinity;
        let maxX = -Infinity;
        let minY = Infinity;
        let maxY = -Infinity;
        for (const glyph of glyphs) {
            if (glyph.width < 3) continue;
            if (glyph.finalX - glyph.width * 0.5 < minX) minX = glyph.finalX - glyph.width * 0.5;
            if (glyph.finalX + glyph.width * 0.5 > maxX) maxX = glyph.finalX + glyph.width * 0.5;
            if (glyph.finalY - glyph.height * 0.5 < minY) minY = glyph.finalY - glyph.height * 0.5;
            if (glyph.finalY + glyph.height * 0.5 > maxY) maxY = glyph.finalY + glyph.height * 0.5;
        }
        if (!Number.isFinite(minX) || maxX - minX < 10) return;
        const pad = (maxX - minX) * 0.12 + 20;
        const span = (maxX - minX) + pad * 2;
        const t = Math.min(1, exit / 0.86);
        const smear = span * 0.2 + 24;
        const cx = maxX + pad - span * t;
        const top = minY - 8;
        const height = maxY - minY + 16;
        // 擦痕：一宽三窄，宽的那道是主擦，窄的是布面留下来的条痕。
        erase.rect(cx - smear * 0.5, top, smear, height)
            .fill({color: palette.paper, alpha: 0.5 * power * (1 - t * 0.35)});
        for (let k = 0; k < ERASE_STRIPES; k += 1) {
            const y = top + height * (0.2 + k * 0.3);
            const thick = Math.max(0.8, height * 0.02);
            const alpha = 0.13 * power * (1 - t);
            if (alpha <= 0.004) continue;
            erase.rect(cx - smear * (0.5 + k * 0.16), y, smear * (1 + k * 0.32), thick)
                .fill({color: palette.ink, alpha});
        }
    };

    /**
     * 字缝节拍：同一行相邻两颗字之间立一根短竖须，长度和浓度都跟着整句的呼吸走
     * （`impact` 衰减 + 一条 1.7Hz 的正弦）。它不改字号也不挪位置，只是在字缝里
     * 把「这一行正在被呼吸撑着」读出来 —— 所以整句看起来会轻微一张一合。
     */
    const drawGapMarks = (
        glyphs: WenflashKineticGlyph[],
        time: number,
        impact: number,
        power: number,
    ) => {
        gapMarks.clear();
        if (power <= 0.02) return;
        const breathe = 0.5 + 0.5 * Math.sin(time * 10.7);
        for (let i = 1; i < glyphs.length; i += 1) {
            const prev = glyphs[i - 1];
            const curr = glyphs[i];
            if (prev.rowIndex !== curr.rowIndex) continue;
            if (prev.width < 3 || curr.width < 3) continue;
            const left = prev.finalX + prev.width * 0.5;
            const right = curr.finalX - curr.width * 0.5;
            const gap = right - left;
            if (gap < 1.4) continue;
            const midX = (left + right) * 0.5;
            const halfH = Math.max(1.6, Math.min(curr.height * 0.22, gap * 1.8));
            const swell = 1 + impact * 1.5 + breathe * 0.35;
            const length = halfH * swell;
            const alpha = 0.2 * power * (0.55 + impact * 0.45);
            const colour = curr.keyword ? palette.accent : palette.ink;
            gapMarks.moveTo(midX, curr.finalY - length)
                .lineTo(midX, curr.finalY + length)
                .stroke({width: 0.85, color: colour, alpha});
        }
    };

    /**
     * 湿墨反光：每颗字落定（settleTime）之后 GLOSS_LIFE 内，字的位置上有一条很细的亮痕
     * 从上缘滑到下缘 —— 读作「刚印上去还没干，反了一下光」。亮痕只画在字框内侧 8%~92%，
     * 不碰字外面；重点词亮 40%。
     */
    const GLOSS_LIFE = 0.55;
    const drawGloss = (
        glyphs: WenflashKineticGlyph[],
        time: number,
        power: number,
    ) => {
        gloss.clear();
        if (power <= 0.02) return;
        for (const glyph of glyphs) {
            const age = time - glyph.settleTime;
            if (age < 0 || age > GLOSS_LIFE) continue;
            const u = age / GLOSS_LIFE;
            const fade = (1 - u) * (1 - u);
            if (fade < 0.02) continue;
            const halfH = glyph.height * 0.5;
            const y = glyph.finalY - halfH + glyph.height * (0.08 + u * 0.84);
            const w = Math.max(1.2, glyph.width * 0.62);
            const colour = glyph.keyword ? palette.accent : palette.paper;
            const alpha = (glyph.keyword ? 0.3 : 0.22) * fade * power * Math.max(0.35, glyph.alpha);
            gloss.rect(glyph.finalX - w * 0.5, y, w, Math.max(0.8, glyph.height * 0.05))
                .fill({color: colour, alpha});
        }
    };

    /**
     * 过光：一道窄亮带从整句左边外面扫到右边外面，周期 3.4s（走一趟 1.9s，其余时间停在外面）。
     * 带子由 12 条竖线堆出软边，浓度极低 —— 它在字的下面，所以效果是「光从字背后过去」，
     * 字形轮廓在亮带上短暂变成剪影。
     */
    const SHEEN_STRIPES = 12;
    const SHEEN_CYCLE = 3.4;
    const SHEEN_TRAVEL = 1.9;
    const drawSheen = (
        glyphs: WenflashKineticGlyph[],
        time: number,
        power: number,
    ) => {
        sheen.clear();
        if (power <= 0.02) return;
        let minX = Infinity;
        let maxX = -Infinity;
        let minY = Infinity;
        let maxY = -Infinity;
        for (const glyph of glyphs) {
            if (glyph.width < 3) continue;
            if (glyph.finalX - glyph.width * 0.5 < minX) minX = glyph.finalX - glyph.width * 0.5;
            if (glyph.finalX + glyph.width * 0.5 > maxX) maxX = glyph.finalX + glyph.width * 0.5;
            if (glyph.finalY - glyph.height * 0.5 < minY) minY = glyph.finalY - glyph.height * 0.5;
            if (glyph.finalY + glyph.height * 0.5 > maxY) maxY = glyph.finalY + glyph.height * 0.5;
        }
        if (!Number.isFinite(minX) || maxX - minX < 10) return;
        const cycle = time % SHEEN_CYCLE;
        if (cycle > SHEEN_TRAVEL) return;
        const t = cycle / SHEEN_TRAVEL;
        const band = (maxX - minX) * 0.16 + 18;
        const pad = band;
        const cx = minX - pad + (maxX - minX + pad * 2) * t;
        const top = minY - 14;
        const height = maxY - minY + 28;
        for (let k = 0; k < SHEEN_STRIPES; k += 1) {
            const u = k / (SHEEN_STRIPES - 1);
            const offset = (u - 0.5) * band;
            const envelope = Math.sin(Math.PI * u);
            const alpha = 0.1 * envelope * envelope * power;
            if (alpha <= 0.003) continue;
            sheen.rect(cx + offset - band / SHEEN_STRIPES, top, (band / SHEEN_STRIPES) * 2.2, height)
                .fill({color: palette.paper, alpha});
        }
    };

    return {
        container,
        update(time, glyphs, progress, enter, exit, impact, intensity, _density, speed, flashAlpha) {
            const target = clamp01(intensity);
            const dt = lastUpdate === Number.NEGATIVE_INFINITY ? 0 : Math.max(0, Math.min(0.1, time - lastUpdate));
            lastUpdate = time;
            // 关闭时也继续更新，让图形在 0.18s 内收干净，而不是把最后一帧冻在句尾。
            release = target > release
                ? Math.min(target, release + dt / 0.14)
                : Math.max(target, release - dt / 0.18);
            const visible = measure(glyphs);
            // 文闪风格：几何层的出入场闪烁由 shotFrame 用与文字相同的
            // 闪烁次数/窗口/暗拍比例算好，再作为透明度传进来；几何层只负责自己的淡入淡出。
            const power = release * clamp01(flashAlpha);
            container.visible = visible && power > 0.002;
            container.alpha = power;
            if (!container.visible) {
                rails.clear();
                cells.clear();
                brackets.clear();
                ticks.clear();
                scan.clear();
                stamp.clear();
                bleed.clear();
                gather.clear();
                trail.clear();
                thread.clear();
                drop.clear();
                call.clear();
                crop.clear();
                glow.clear();
                dust.clear();
                shaft.clear();
                backdrop.clear();
                flake.clear();
                ghost.clear();
                breath.clear();
                trim.clear();
                sheen.clear();
                gloss.clear();
                gapMarks.clear();
                erase.clear();
                slab.clear();
                misreg.clear();
                inkPool.clear();
                showThrough.clear();
                wind.clear();
                groupTick.clear();
                travel.clear();
                crease.clear();
                laid.clear();
                finalRule.clear();
                lastImpact = 0;
                return;
            }
            const vertical = bounds.h > bounds.w * 1.08;
            const pad = Math.min(18, Math.max(8, Math.min(bounds.w, bounds.h) * 0.16));
            drawRails(glyphs, time, progress, power, impact, vertical, pad);
            drawCells(glyphs, time, progress, power, impact, vertical, pad);
            drawBrackets(glyphs, time, power, impact, pad);
            drawGlyphTicks(glyphs, time, power, impact, vertical);
            drawGlyphCorners(glyphs, time, power, vertical);
            drawScan(glyphs, time, progress, power, impact, speed, vertical, pad);
            refreshGates();
            if (stampOn) drawStamp(glyphs, time, power);
            if (bleedOn) drawBleed(glyphs, time, power);
            if (gatherOn) drawGather(glyphs, time, power);
            if (trailOn) drawTrail(glyphs, time, power);
            if (threadOn) drawThread(glyphs, time, progress, power);
            if (dropOn) drawDrop(glyphs, time, power);
            if (callOn) {
                // 上升沿 = 一次新的冲击波；impact 是衰减量，越过上个峰值 0.03 才算下一拍。
                if (impact > lastImpact + 0.03 && impact > 0.12) callAt = time;
                lastImpact = impact;
                drawCall(glyphs, time, power);
            }
            if (cropOn) drawCrop(glyphs, time, progress, power);
            if (glowOn) drawGlow(glyphs, time, flashAlpha, power);
            if (backdropOn) drawBackdrop(time, power);
            if (flakeOn) drawFlake(glyphs, exit, power);
            if (ghostOn) drawGhost(glyphs, time, power);
            if (breathOn) drawBreath(glyphs, time, impact, power);
            if (trimOn) drawTrim(time, glyphs, power);
            if (sheenOn) drawSheen(glyphs, time, power);
            if (glossOn) drawGloss(glyphs, time, power);
            if (gapOn) drawGapMarks(glyphs, time, impact, power);
            if (slabOn) drawSlab(glyphs, progress, enter, power);
            if (misregOn) drawMisreg(glyphs, time, progress, power);
            if (inkPoolOn) drawInkPool(glyphs, time, impact, power);
            if (showThroughOn) drawShowThrough(glyphs, time, progress, power);
            if (windOn) drawWind(glyphs, time, power);
            if (groupTickOn) drawGroupTick(glyphs, time, power);
            if (travelOn) drawTravel(glyphs, time, power);
            if (creaseOn) drawCrease(glyphs, exit, time, power);
            if (laidOn) drawLaid(glyphs, exit, time, power);
            if (finalRuleOn) drawFinalRule(glyphs, time, exit, power);
            if (eraseOn) drawErase(glyphs, exit, power);
            if (shaftOn) drawShaft(time, power);
            if (dustOn) dustDraw(time, speed, power);
        },
        destroy() {
            container.destroy({children: true});
        },
    };
}
