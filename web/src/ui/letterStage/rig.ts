import { resolveFollowRoll, resolveFollowStart, resolveLyricCoverageZoom, resolveLyricFollow } from './camera';
import { impactSpringDamping } from './impactSpeedDamping';
import { createStageOverlapGrid, type StageOverlapGrid } from './overlapGrid';
import { createStageOverlapSheet, type StageOverlapSheet } from './overlapSheet';
import { createStageOverlapWave, type StageOverlapWave } from './overlapWave';
import { createStageOverlapWindowLight, type StageOverlapWindowLight } from './overlapWindowLight';
import { createStageOverlapDebris } from './overlapDebris';
import { createStageOverlapAmbient } from './overlapAmbient';
import { hashStageSeed } from './inkMath';
import { wenflashCameraBlend, wenflashCameraRotation, wenflashCameraSpeed, wenflashCameraSteps, wenflashCameraZoomBlend, wenflashCameraZoomSpeed, wenflashImpact, wenflashInvertFlashCount, wenflashInvertFlashDark, wenflashInvertFlashWindow, wenflashLetterboxPercent } from '../wenflashSettings';

import {overlapCameraSpeed, overlapCameraZoomSpeed, overlapFx} from '../overlapSettings';
import {createStageOverlapDecor,type StageOverlapDecor,type OverlapDecorLine} from './overlapDecor';
import {createStageOverlapHud,type StageOverlapHud} from './overlapHud';
import {createWenflashLetterbox} from './wenflashLetterbox';
import {resolveWenflashInvertTrigger} from './frame';
import type {StageShotView} from './phrase';
import type {StagePalette} from './letters';
import type {Container} from 'pixi.js';
type Impact = {start:number; angle:number; pxX:number; pxY:number; depth:number; z:number; rollDeg:number;
    decay:number; omega:number; attack:number};
const smoothDamp = (
    current: number, target: number, velocity: number, smoothTime: number, dt: number,
) => {
    const omega = 2 / Math.max(0.0001, smoothTime);
    const x = omega * dt;
    const decay = 1 / (1 + x + 0.48 * x * x + 0.235 * x * x * x);
    const change = current - target;
    const temp = (velocity + omega * change) * dt;
    return {
        value: target + (change + temp) * decay,
        velocity: (velocity - omega * temp) * decay,
    };
};

/** Where the line being sung actually sits on the stage this frame, for the trail. The glyph
 * layout is fixed, but the shot's own camera zoom and drift move the block, so the point has to
 * read the same terms the follow camera does. */
const resolveOverlapLine = (
    view: StageShotView, width: number, height: number,
): OverlapDecorLine => {
    const scale = view.frameScale;
    const map = (x: number, y: number) => ({
        x: (x - width / 2) * scale + width / 2 + view.frameX,
        y: (y - height / 2) * scale + height / 2 + view.frameY,
    });
    if (!view.glyphs.length) {
        const centre = map(width / 2, height / 2);
        return {
            key: view.shot.id, x: centre.x, y: centre.y,
            startX: centre.x, startY: centre.y, endX: centre.x, endY: centre.y,
            duration: Math.max(0.9, view.shot.endTime - view.shot.startTime),
            startColor: undefined, endColor: undefined,
            keywordX: undefined, keywordY: undefined, keywordColor: undefined,
        };
    }
    let centreX = 0;
    let centreY = 0;
    for (const glyph of view.glyphs) {
        centreX += glyph.baseX;
        centreY += glyph.baseY;
    }
    centreX /= view.glyphs.length;
    centreY /= view.glyphs.length;
    const centre = map(centreX, centreY);
    const first = view.glyphs[0];
    const last = view.glyphs[view.glyphs.length - 1];
    const start = map(first.baseX, first.baseY);
    const end = map(last.baseX, last.baseY);
    return {
        key: view.shot.id,
        x: centre.x,
        y: centre.y,
        startX: start.x,
        startY: start.y,
        endX: end.x,
        endY: end.y,
        duration: Math.max(0.9, view.shot.endTime - view.shot.startTime),
    };
};

export class Rig {
    readonly sceneContainer:Container;
    readonly page:Container;
    private letterbox:ReturnType<typeof createWenflashLetterbox> | null=null;
    private followX = 0;
    private followY = 0;
    // 手动镜头（零散同款）：指针拖动改画面中心，滚轮改远近；松手后自己缓回原点。
    private manualX = 0;
    private manualY = 0;
    private manualZoom = 1;
    private manualTX = 0;
    private manualTY = 0;
    private manualTZ = 1;
    private followZoom = 1;
    /** Standing camera roll: the stage is always unwound so the current line reads upright. */
    private followRotation = 0;
    /** Spring velocities, kept between frames so the follow keeps its momentum across a line
     * change instead of restarting the ease from rest. */
    private followVX = 0;
    private followVY = 0;
    private followVZoom = 0;
    private followVRoll = 0;
    /** Where the camera wants to be, tracked across frames to measure travel speed before the
     * spring has caught up - the impact usually lands at the start of a line, when the actual
     * spring velocity is still near zero even though the camera is about to fly. */
    private lastTargetX = 0;
    private lastTargetY = 0;
    private lastTargetZoom = 1;
    private cameraTargetSpeed = 0;
    private followTime = Number.NEGATIVE_INFINITY;
    /** Last time the camera pose was sampled when camera stepping is on. */
    private cameraSampleTime = 0;
    // Camera impacts: a line change can bump the stage. Several bumps may ring at once when the
    // lines come fast, so each one keeps its own clock instead of replacing the previous.
    private impactLine = '';
    private impacts: Impact[] = [];
    private impactPlan: {shotId: string; at: number; fired: boolean} | null = null;
    private invertOn = false;
    private invertTargetOn = false;
    private invertActive = false;
    private invertTriggerKey = '';
    private invertTransitionAt = 0;
    private invertTransitionUntil = 0;
    private invertSampleTime = Number.NEGATIVE_INFINITY;
    private decor: StageOverlapDecor | null = null;
    private hud: StageOverlapHud | null = null;
    private grid: StageOverlapGrid | null = null;
    private sheet: StageOverlapSheet | null = null;
    private wave: StageOverlapWave | null = null;
    private windowLight: StageOverlapWindowLight | null = null;
    private debris: ReturnType<typeof createStageOverlapDebris> | null = null;
    private ambient: ReturnType<typeof createStageOverlapAmbient> | null = null;
    private debrisLine = '';
    private debrisPoint = {x: 0, y: 0};
    private lastFollow = {x: 0, y: 0};
    private sheetLine = '';
    private sheetParagraph = -1;

    constructor(pixi:typeof import('pixi.js'), root:Container,width:number,height:number,
        private options:{glyphsOnly:boolean;host:HTMLElement;motion:number}, palette:StagePalette) {
        this.sceneContainer = new pixi.Container();
        this.page = new pixi.Container();
        const {ink,accent} = palette;
        if (options.glyphsOnly) {
            this.letterbox = createWenflashLetterbox(pixi);
            this.page.filters=[this.letterbox.filter];
            this.page.filterArea=new pixi.Rectangle(0,0,width,height);
        } else {
            this.grid=createStageOverlapGrid(pixi,width,height,ink);
            this.sheet=createStageOverlapSheet(pixi,width,height,ink,'serif');
            this.windowLight=createStageOverlapWindowLight(pixi,width,height);
            this.decor=createStageOverlapDecor(pixi,width,height,ink,accent);
            this.hud=createStageOverlapHud(pixi,width,height,accent);
            this.debris=createStageOverlapDebris(pixi,width,height,ink,accent);
            this.ambient=createStageOverlapAmbient(pixi,width,height,ink);
            this.wave=createStageOverlapWave(pixi,width,height,accent);
            root.addChild(this.grid.container,this.sheet.container,this.windowLight.container);
            this.sceneContainer.addChild(this.decor.container);
        }
        this.page.addChild(this.sceneContainer);
        root.addChild(this.page);
        if(this.debris && this.hud && this.wave && this.ambient){
            root.addChild(this.debris.container,this.hud.container,this.wave.container);
            this.sceneContainer.addChild(this.ambient.container);
            this.ambient.container.zIndex=1e6;
        }
        this.sceneContainer.sortableChildren=true;
    }

    get offset() {return {x:this.followX,y:this.followY};}
    draw(current:StageShotView|null,next:StageShotView|null,time:number,width:number,height:number,
        palette:StagePalette, paragraphIndex:number, glyphFollow:boolean,rollAngle:number) {
        this.updateInvertState(current,time);
        if(!glyphFollow && this.options.glyphsOnly) {
            this.updateMatte(width, height, rollAngle, 1, 0, true);
            return;
        }
        const sourceOf = (shot: StageShotView) => {
            const glyphs = shot.glyphs;
            const roll = glyphs.length ? (glyphs[0].motion.lineRotation ?? 0) : 0;
            const rollStart = glyphs.length
                ? Math.min(...glyphs.map(glyph => glyph.motion.startTime))
                : shot.shot.startTime;
            const rollEnd = glyphs.length
                ? Math.max(...glyphs.map(glyph => glyph.motion.settleTime))
                : rollStart + 1;
            return {
                glyphs,
                songCard: shot.shot.songCard,
                screenPlacement: shot.screenPlacement,
                offsetX: shot.frameX,
                offsetY: shot.frameY,
                scale: shot.frameScale,
                orientation: shot.orientation,
                roll,
                rollStart,
                rollEnd,
            };
        };
        const currentSource = current ? sourceOf(current) : null;

        const nextSource = next ? sourceOf(next) : null;
        const seek = time < this.followTime - .08 || time - this.followTime > 1.2;
        if (seek) {
            this.impacts.length = 0;
            this.impactPlan = null;
        }
        // The bump can land anywhere inside the line: plan it, then fire on the frame it is due.
        const spawnImpact = (hash: number, at: number, now: ReturnType<typeof overlapFx> | ReturnType<typeof wenflashImpact>) => {
            const elastic = Math.max(0.2, now.shakeElastic);
            const damping = Math.max(0.15, now.shakeDamping);
            // Only the camera travel counts here, not the bump's own kick: fast pans already
            // fill the frame with motion, so the same spring would read as a much bigger
            // bounce. Use the target travel speed rather than the spring velocity: the bump
            // usually lands on the first frame of a line, where the spring has not moved yet.
            const speedDamp = impactSpringDamping(this.cameraTargetSpeed, now.shakeSpeedDamp, now.shakeSpeedFrom);
            this.impacts.push({
                start: at,
                angle: (((hash >>> 8) % 360) * Math.PI) / 180,
                pxX: now.shakeX * speedDamp.amplitude,
                pxY: now.shakeY * speedDamp.amplitude,
                depth: (now.shakeDepth / 100) * speedDamp.amplitude,
                z: now.shakeZ * speedDamp.amplitude,
                rollDeg: now.shakeRollDeg * speedDamp.amplitude,
                decay: ((0.14 * elastic) / damping) * speedDamp.decay,
                omega: now.shakeSwing < 0.02
                    ? 0
                    : (46 / Math.sqrt(elastic)) * now.shakeSwing * speedDamp.frequency,
                attack: Math.max(0.005, now.shakeAttack),
            });
            if (this.impacts.length > 6) this.impacts.shift();
        };
        const wenflashStage = this.options.glyphsOnly === true;
        const impactNow = wenflashStage ? wenflashImpact() : overlapFx();
        const impactKey = wenflashStage
            ? `line:${current?.shot.slices[0]?.lineIndex ?? current?.shot.id ?? ''}`
            : current?.shot.id ?? '';
        if (current && impactKey !== this.impactLine) {
            this.impactLine = impactKey;
            const hash = hashStageSeed(impactKey);
            if (((hash >>> 0) % 100000) / 100000 < impactNow.shakeChance) {
                const span = Math.max(0.2, current.shot.endTime - current.shot.startTime);
                const share = Math.min(1, Math.max(0, impactNow.shakeAt / 100));
                this.impactPlan = {
                    shotId: impactKey,
                    at: current.shot.startTime + span * share,
                    fired: false,
                };
            } else {
                this.impactPlan = null;
            }
        }
        if (this.impactPlan && !this.impactPlan.fired && time >= this.impactPlan.at) {
            this.impactPlan.fired = true;
            const impactHash = hashStageSeed(this.impactPlan.shotId);
            spawnImpact(impactHash, this.impactPlan.at, impactNow);
            if (this.debris && current) {
                const angle = (((impactHash >>> 8) % 360) * Math.PI) / 180;
                this.debris.splash(
                    width / 2 + Math.cos(angle) * width * 0.12,
                    height / 2 + Math.sin(angle) * height * 0.12,
                    angle,
                    Math.max(impactNow.shakeX, impactNow.shakeY) / 25,
                );
            }
        }
        let impactKickX = 0;
        let impactKickY = 0;
        let impactRoll = 0;
        let impactZoom = 1;
        let impactDolly = 1;
        for (const impact of this.impacts) {
            const t = time - impact.start;
            const life = impact.attack + impact.decay * 6.5;
            if (t < 0 || t > life + 0.3) continue;
            // Head ramp then exponential tail: the same curve per bump, summed together.
            // Smoothstep on the way in: the bump eases off the mark instead of jerking up.
            const rise = Math.min(1, t / impact.attack);
            const env = rise * rise * (3 - 2 * rise)
                * Math.exp(-Math.max(0, t - impact.attack) / impact.decay);
            // swing 0 means "no ring": one push that fades, instead of an oscillation.
            const osc = impact.omega > 0 ? Math.sin(t * impact.omega) : 1;
            const oscY = impact.omega > 0 ? Math.sin(t * impact.omega + 0.55) : 1;
            const oscRoll = impact.omega > 0 ? Math.sin(t * impact.omega * 0.74 + 2.1) : 1;
            const oscDepth = impact.omega > 0 ? Math.sin(t * impact.omega * 0.65 + 1.4) : 1;
            const oscZ = impact.omega > 0 ? Math.sin(t * impact.omega * 0.85 + 0.9) : 1;
            impactKickX += impact.pxX * env * osc;
            impactKickY += impact.pxY * env * oscY;
            impactRoll += (impact.rollDeg * Math.PI / 180) * (Math.cos(impact.angle) >= 0 ? 1 : -1)
                * env * oscRoll;
            impactZoom *= 1 - impact.depth * Math.max(0, Math.exp(-t / (impact.decay * 0.5)))
                + impact.depth * 0.6 * env * oscDepth;
            impactDolly *= 1 + (impact.z / 2400) * env * oscZ;
        }
        this.impacts = this.impacts.filter(
            (impact) => time - impact.start < impact.attack + impact.decay * 6.5 + 0.4,
        );
        // A seek or a track cut is not a glide: land directly on the new anchor.
        // Bridging and tiling can open a shot well before its first character is sung, so the
        // breathing zoom is timed from the first glyph's onset rather than the shot clock.
        const visualStart = current
            ? resolveFollowStart(currentSource ?? {glyphs: current.glyphs}, current.shot.startTime)
            : 0;
        const follow = currentSource
            ? resolveLyricFollow(
                currentSource, time, visualStart, width, height,
                glyphFollow ? {gain: 1, clamp: false, zoom: resolveLyricCoverageZoom(currentSource, time, width, height)} : undefined,
            )
            : {x: this.followX, y: this.followY, zoom: this.followZoom};
        // 错帧：下一句的目标在它起唱前 overlap 秒内逐步叠进来。两条运动不是首尾相接，
        // 而是在第一段还没走完时就叠加；blend 到 1 时下一句已经完全接管。
        const nextStart = nextSource ? resolveFollowStart(nextSource, 0) : 0;
        const nextFollow = nextSource
            ? resolveLyricFollow(
                nextSource, time, nextStart, width, height,
                glyphFollow ? {gain: 1, clamp: false, zoom: resolveLyricCoverageZoom(nextSource, time, width, height)} : undefined,
            )
            : null;
        // 错帧参数各用各的：文闪读文闪设置，重合读重合自己的「镜头错帧」。
        // 图形档没有跟随镜头（上面整段不会进），所以这里不额外判断 glyphFollow。
        const nextBlend = nextFollow
            ? wenflashCameraBlend(time, nextStart, glyphFollow ? undefined : overlapFx().cameraOverlap)
            : 0;
        // 重合只有一个「镜头错帧」滑杆，位置和缩放共用它；文闪仍按合并/分开两条走。
        const nextZoomBlend = nextFollow
            ? glyphFollow
                ? wenflashCameraZoomBlend(time, nextStart)
                : wenflashCameraBlend(time, nextStart, overlapFx().cameraOverlap)
            : 0;
        const targetX = nextFollow ? follow.x + (nextFollow.x - follow.x) * nextBlend : follow.x;
        const targetY = nextFollow ? follow.y + (nextFollow.y - follow.y) * nextBlend : follow.y;
        const targetZoom = nextFollow ? follow.zoom + (nextFollow.zoom - follow.zoom) * nextZoomBlend : follow.zoom;
        // The line is written at an angle to the stage; the camera rolls it back upright. With
        // no line in reach the stage holds the angle it already has. 文闪 counter-rolls the
        // whole sentence's shared entrance angle by the same motion scale the type uses; it
        // does not chase each glyph's own tilt, so the horizon does not wobble per character.
        const glyphMotion = this.options.motion;
        const targetRoll = glyphFollow
            ? currentSource ? -resolveFollowRoll(currentSource, time) * glyphMotion * wenflashCameraRotation() : 0
            : currentSource ? -(currentSource.orientation ?? 0) : this.followRotation;
        const dt = Math.max(0, Math.min(0.1, time - this.followTime));
        // 镜头抽帧：按固定帧率采样镜头姿态，采样之间保持上一帧的位置，
        // 让跟随变成可调的定格感。0/1 帧为连续，不改变原弹簧。
        const cameraSteps = glyphFollow ? wenflashCameraSteps() : 0;
        const cameraInterval = cameraSteps > 1 ? 1 / cameraSteps : 0;
        const cameraDue = cameraSteps <= 1 || seek
            || time - this.cameraSampleTime >= cameraInterval - 1e-4;
        const cameraDt = cameraSteps > 1
            ? Math.max(0, Math.min(0.5, time - this.cameraSampleTime))
            : dt;
        // Track how fast the camera target is travelling, in screen pixels per second.
        // A line-change bump is planned on the shot clock, so it usually fires before the
        // spring has picked up speed; measuring the target instead makes the speed guard
        // react to the move that is actually happening.
        if (!seek && dt > 0) {
            const travelRate = Math.max(dt, 1 / 240);
            const zoomed = Math.max(0.2, this.followZoom);
            const panTravel = Math.hypot(targetX - this.lastTargetX, targetY - this.lastTargetY) * zoomed / travelRate;
            const zoomTravel = Math.abs(targetZoom - this.lastTargetZoom) * Math.max(width, height) * 0.35 / travelRate;
            const instantSpeed = Math.min(8000, panTravel + zoomTravel);
            this.cameraTargetSpeed = this.cameraTargetSpeed * 0.65 + instantSpeed * 0.35;
        }
        this.lastTargetX = targetX;
        this.lastTargetY = targetY;
        this.lastTargetZoom = targetZoom;
        if (seek) {
            this.cameraTargetSpeed = 0;
            this.followX = targetX;
            this.followY = targetY;
            this.followZoom = targetZoom;
            this.followRotation = targetRoll;
            this.followVX = 0;
            this.followVY = 0;
            this.followVZoom = 0;
            this.followVRoll = 0;
            this.cameraSampleTime = time;
        } else if (dt > 0 && cameraDue) {
            // Spring, not blend: the camera keeps its momentum through a line change, so the
            // move onto the next line starts at whatever speed the last one was still
            // travelling and settles out without a hard stop at the end of the ease.
            const fx = overlapFx();
            // 文闪的镜头速度曲线：横轴是本句演唱进度，纵轴是相对速度。曲线越陡，
            // 这一段镜头追得越快；弹簧的 soft 时间相应缩短，曲线平缓时则放慢。
            // 缩放共用同一条曲线，但用更宽的映射，让收放对曲线陡缓更敏感。
            const followGlyphs = currentSource?.glyphs ?? [];
            let lyricFirst = visualStart;
            let lyricLast = visualStart;
            for (const glyph of followGlyphs) {
                const start = glyph.motion.startTime;
                if (start < lyricFirst) lyricFirst = start;
                if (start > lyricLast) lyricLast = start;
            }
            const lyricProgress = lyricLast > lyricFirst
                ? Math.max(0, Math.min(1, (time - lyricFirst) / (lyricLast - lyricFirst)))
                : 1;
            const cameraSpeed = glyphFollow ? wenflashCameraSpeed(lyricProgress) : overlapCameraSpeed(lyricProgress);
            const zoomSpeed = glyphFollow ? wenflashCameraZoomSpeed(lyricProgress) : overlapCameraZoomSpeed(lyricProgress);
            const panSoft = fx.panSoft / cameraSpeed;
            const zoomSoft = fx.zoomSoft / zoomSpeed;
            const x = smoothDamp(this.followX, targetX, this.followVX, panSoft, cameraDt);
            this.followX = x.value;
            this.followVX = x.velocity;
            const y = smoothDamp(this.followY, targetY, this.followVY, panSoft, cameraDt);
            this.followY = y.value;
            this.followVY = y.velocity;
            // The focal length gets its own, quicker spring: the breath is continuous, but a
            // line change steps it by a few percent, which would pop as a scale jump.
            const zoom = smoothDamp(
                this.followZoom, targetZoom, this.followVZoom, zoomSoft, cameraDt,
            );
            this.followZoom = zoom.value;
            this.followVZoom = zoom.velocity;
            // A turn is a bigger gesture than a pan, so it gets a longer spring - and the
            // spring is scaled to how far the stage still has to go: a 30° nudge settles
            // quickly, a full circle takes its time instead of whipping round. The floor
            // keeps the tail of the settle from stiffening shut.
            const rollTravel = Math.abs(targetRoll - this.followRotation);
            const rollSoft = Math.min(3.2, Math.max(0.35, fx.rollSoft + rollTravel * 0.18));
            const roll = smoothDamp(
                this.followRotation, targetRoll, this.followVRoll, rollSoft, cameraDt,
            );
            this.followRotation = roll.value;
            this.followVRoll = roll.velocity;
            this.cameraSampleTime = time;
        }
        this.followTime = time;
        const line = current && currentSource
            ? resolveOverlapLine(current, width, height)
            : null;
        if (this.decor || this.hud) {
            const page = palette;
            if (this.decor) {
                this.decor.container.visible = overlapFx().showTrail || overlapFx().showArc;
                if (page) this.decor.setPalette(page.ink, page.accent);
                this.decor.update({time, line}, dt);
            }
            if (this.hud) {
                this.hud.container.visible = overlapFx().showHud;
                if (page) this.hud.setAccent(page.accent);
                // The glyph under the playhead decides whether the cursors take a keyword's
                // colour; a plain glyph hands them back to the stage accent.
                const sung = current
                    ? current.glyphs.find(glyph => time >= glyph.motion.startTime && time <= glyph.motion.endTime) ?? null
                    : null;
                this.hud.update({time, line, keyword: sung?.keyword ?? null, panSpeed: Math.hypot(this.followVX, this.followVY), panVX: this.followVX}, dt);
            }
        }
        // The follow zoom is applied around the viewport centre, which also makes the
        // current line itself read larger, not just closer to the middle. The pan has to be
        // multiplied by that zoom: the pivot keeps the centre fixed, so translating by the
        // raw anchor shift would leave (zoom - 1) of the offset uncorrected - at 1.2x a
        // line 300px off centre still sat 60px off after the follow, which is exactly the
        // "it never quite reaches the middle" the layout kept showing.
        // The pan is then carried through the camera roll, because the roll happens about
        // the same centre: the shift was measured in unrolled stage space.
        const fx = overlapFx();
        const speed = Math.hypot(this.followVX, this.followVY);
        // Handheld only while the camera is at rest: a travelling camera already moves, so
        // adding noise there would read as jitter rather than breath.
        const still = 1 - Math.min(1, speed / 260);
        // 文闪只做干净的跟随平移：不吃重合的手持与落定回弹；撞击改用自己的参数。
        const shake = glyphFollow ? 0 : fx.handheld * still;
        const handheldX = Math.sin(time * 0.83) * 1.6 * shake;
        const handheldY = Math.sin(time * 1.07 + 1.7) * 1.2 * shake;
        const handheldRoll = Math.sin(time * 0.71 + 0.6) * 0.0075 * shake;
        // Settle: the spring is critically damped, so a short overshoot is added on arrival
        // to give the stop a little weight. Zoom only - never the position.
        const sinceStart = Math.max(0, time - visualStart);
        const settleWave = sinceStart < 1.4 ? Math.exp(-sinceStart * 3.2) * Math.sin(sinceStart * 12.5) : 0;
        const dollyZoom = glyphFollow
            ? this.followZoom
            : this.followZoom * (1 + 0.04 * fx.settle * settleWave);
        // 手动镜头：目标值由指针/滚轮写，这里按时间常数逼近。松手后目标归零，
        // 用更长的时间常数滑回去，避免手指一抬画面就弹回。
        const manualTau = (this.manualTX === 0 && this.manualTY === 0 && this.manualTZ === 1) ? 0.55 : 0.09;
        const manualEase = 1 - Math.exp(-Math.max(0, dt) / manualTau);
        this.manualX += (this.manualTX - this.manualX) * manualEase;
        this.manualY += (this.manualTY - this.manualY) * manualEase;
        this.manualZoom += (this.manualTZ - this.manualZoom) * manualEase;
        const zoomed = dollyZoom * this.manualZoom;
        const roll = this.followRotation + handheldRoll;
        const shakeRoll = roll + impactRoll;
        const rollCos = Math.cos(shakeRoll);
        const rollSin = Math.sin(shakeRoll);
        const panX = this.followX * zoomed + impactKickX + this.manualX;
        const panY = this.followY * zoomed + impactKickY + this.manualY;
        this.sceneContainer.pivot.set(width / 2, height / 2);
        this.sceneContainer.rotation = shakeRoll;
        this.sceneContainer.position.set(
            width / 2 + panX * rollCos - panY * rollSin + handheldX,
            height / 2 + panX * rollSin + panY * rollCos + handheldY,
        );
        // Each bump also squeezes the lens and pushes along Z; rings add up instead of resetting.
        this.sceneContainer.scale.set(zoomed * impactZoom * impactDolly);
        // The matte follows this frame's lens. A one-frame impact belongs to the ink only.
        this.updateMatte(width, height, rollAngle, zoomed, dt, seek);
        if (this.debris && line) {
            // Shards come off where the old line actually sat, before this frame moves the
            // stage onto the new one.
            if (current && current.shot.id !== this.debrisLine) {
                if (this.debrisLine) {
                    this.debris.shards(
                        this.debrisPoint.x, this.debrisPoint.y,
                        current.glyphs[0]?.fill ?? '#ffffff',
                    );
                }
                this.debrisLine = current.shot.id;
            }
            // Project the line into screen space with the same camera the type uses, so
            // splashes bloom where the word actually is - not at a stale fixed spot.
            const stageZoom = zoomed * impactZoom * impactDolly;
            const qx = (line.x - width / 2) * stageZoom + panX;
            const qy = (line.y - height / 2) * stageZoom + panY;
            this.debrisPoint = {
                x: width / 2 + qx * rollCos - qy * rollSin,
                y: height / 2 + qx * rollSin + qy * rollCos,
            };
            const panSpeed = Math.hypot(this.followX - this.lastFollow.x, this.followY - this.lastFollow.y)
                / Math.max(0.001, dt);
            this.lastFollow = {x: this.followX, y: this.followY};
            const pageInk = palette;
            if (pageInk) this.debris.setPalette(pageInk.ink, pageInk.accent);
            this.debris.update({time, dt, speed: Math.min(3000, panSpeed), panX, panY}, dt);
        }
        // Ambient line art doesn't wait for a lyric: it keeps running in the gaps, but it
        // is anchored to the current line so the doodles orbit the words as the camera moves.
        if (this.ambient) {
            const anchor = line ? {x: line.x, y: line.y} : null;
            // The doodles borrow the cover's own gradient (paper ink -> accent) rather than
            // only the letters, so they stay in the same colour family as the type even when
            // the line is plain ink.
            const pageTone = palette;
            const colors = pageTone
                ? [pageTone.ink, pageTone.accent, pageTone.accent]
                : line
                    ? [line.startColor, line.endColor, line.keywordColor]
                        .filter((value): value is string => typeof value === 'string' && value.length > 0)
                    : [];
            const halfW = line ? Math.max(80, Math.abs(line.endX - line.startX) / 2 + 24) : 140;
            const toScreen = (x: number, y: number) => ({
                x: width / 2 + dollyZoom
                    * ((x - width / 2 + panX) * rollCos - (y - height / 2 + panY) * rollSin),
                y: height / 2 + dollyZoom
                    * ((x - width / 2 + panX) * rollSin + (y - height / 2 + panY) * rollCos),
            });
            const a = line ? toScreen(line.x - halfW, line.y - 58) : null;
            const b = line ? toScreen(line.x + halfW, line.y + 58) : null;
            this.ambient.update(
                {
                    time, dt, follow: anchor,
                    panX, panY, zoom: zoomed * impactZoom * impactDolly, roll: shakeRoll,
                    halfWidth: halfW,
                    halfHeight: 46,
                    colors, width, height,
                    avoid: a && b ? {
                        x: Math.min(a.x, b.x), y: Math.min(a.y, b.y),
                        width: Math.abs(b.x - a.x), height: Math.abs(b.y - a.y),
                    } : null,
                },
                dt,
            );
        }
        const focusX = width / 2 + panX * rollCos - panY * rollSin;
        const focusY = height / 2 + panX * rollSin + panY * rollCos;
        if (this.grid) {
            const page = palette;
            if (page) this.grid.setInk(page.ink);
            this.grid.update({
                time, focusX, focusY, zoom: this.followZoom, roll: this.followRotation,
            }, dt);
        }
        if (this.sheet) {
            const page = palette;
            if (page) this.sheet.setInk(page.ink);
            if (current && currentSource && line) {
                if (current.shot.id !== this.sheetLine) {
                    this.sheetLine = current.shot.id;
                    const chars = current.glyphs.map(glyph => glyph.display.text).join('');
                    const qx = line.x - width / 2 + panX;
                    const qy = line.y - height / 2 + panY;
                    this.sheet.setLine(
                        chars,
                        width / 2 + this.followZoom * (qx * rollCos - qy * rollSin),
                        height / 2 + this.followZoom * (qx * rollSin + qy * rollCos),
                        time,
                        current.shot.id,
                    );
                }
                if (paragraphIndex !== this.sheetParagraph) {
                    this.sheetParagraph = paragraphIndex;
                    this.sheet.addCrease(time, String(paragraphIndex));
                }
            }
            this.sheet.update({
                time, focusX, focusY, zoom: this.followZoom, roll: this.followRotation,
            }, dt);
        }
        if (this.wave) {
            const page = palette;
            if (page) this.wave.setAccent(page.accent);
            const landings = current
                ? current.glyphs.filter(glyph => {
                    const age = time - glyph.motion.startTime;
                    return age >= 0 && age < 1;
                }).length
                : 0;
            this.wave.update({time, energy: Math.min(1, landings / 6)}, dt);
        }
        if (this.windowLight) {
            const landingCount = current
                ? current.glyphs.filter(glyph => {
                    const age = time - glyph.motion.startTime;
                    return age >= 0 && age < 1;
                }).length
                : 0;
            this.windowLight.update({
                time, energy: Math.min(1, landingCount / 6), roll: this.followRotation, width, height,
            }, dt);
        }
    }

    private updateMatte(width:number, height:number, angle:number, zoom:number, dt:number, seek:boolean) {
        if (!this.letterbox) return;
        const {params, filter} = this.letterbox;
        const thickness = height * wenflashLetterboxPercent() / (1 + zoom**4);
        params.uViewHeight = height;
        params.uViewWidth = width;
        params.uAngle = angle;
        params.uThickness = seek ? thickness
            : thickness + (params.uThickness-thickness)*Math.exp(-dt/.075);
        filter.enabled = params.uThickness > 0;
    }

    private updateInvertState(view: StageShotView | null, time: number) {
        if (!this.options.glyphsOnly) {
            this.invertOn = false;
            this.invertActive = false;
            this.setInvertFilter(false);
            return;
        }
        // A seek is not a trigger: drop the held state and let the next trigger establish it.
        if (Math.abs(time - this.invertSampleTime) > 1.2) {
            this.invertOn = false;
            this.invertTargetOn = false;
            this.invertTriggerKey = '';
            this.invertTransitionUntil = 0;
        }
        this.invertSampleTime = time;
        const trigger = view ? resolveWenflashInvertTrigger(view) : null;
        if (!trigger) {
            this.invertOn = false;
            this.invertActive = false;
            this.invertTriggerKey = '';
            this.setInvertFilter(false);
            return;
        }
        if (trigger.at !== null && trigger.key !== this.invertTriggerKey && time >= trigger.at) {
            this.invertTriggerKey = trigger.key;
            this.invertTargetOn = !this.invertOn;
            this.invertTransitionAt = time;
            // The invert blink has its own count / window / dark ratio, independent of the
            // lyric entrance/exit flash.
            this.invertTransitionUntil = time + Math.max(0.05, wenflashInvertFlashWindow());
        }
        if (time < this.invertTransitionUntil) {
            const span = Math.max(0.02, this.invertTransitionUntil - this.invertTransitionAt);
            const phase = (time - this.invertTransitionAt) / span * Math.max(1, wenflashInvertFlashCount());
            const lit = phase % 1 >= Math.min(1, Math.max(0, wenflashInvertFlashDark()));
            this.invertActive = lit ? this.invertTargetOn : this.invertOn;
        } else {
            if (this.invertTransitionUntil > 0 && this.invertTargetOn !== this.invertOn) {
                this.invertOn = this.invertTargetOn;
            }
            this.invertActive = this.invertOn;
        }
        this.setInvertFilter(this.invertActive);
    }

    private setInvertFilter(active: boolean) {
        this.options.host.classList.toggle('is-invert-flipped', active);
    }

    setManualCamera(x: number, y: number, zoom: number) {
        this.manualTX = x;
        this.manualTY = y;
        this.manualTZ = Math.max(0.45, Math.min(4, zoom));
    }

}
