import { overlapFx } from '../../../../overlapSettings';
type PixiModule = typeof import('pixi.js');

/**
 * 窗外投进来的光。
 *
 * 这是「房间」的一层，不是「纸」的一层：它挂在 stage 上，不跟着镜头平移、缩放、滚转，
 * 所以镜头在纸上移动时，光自己缓慢地走自己的路径 —— 观感上光在窗外，纸在手上。
 *
 * 画法上只有暗带，没有亮带：纸本来就在光里，遮住的部分变暗，被窗棂放过的那几条缝
 * 自然就成了亮带。暗带用 multiply 混合，压的是整页（包括字），所以字的墨色也跟着
 * 一起沉下去，这是真实光照下会发生的事 —— 而不是往画面上盖一层灰。
 *
 * 每条暗带由若干条渐层窄条叠出来（Graphics 没有渐变），边缘软、中间实。
 */

export interface OverlapWindowLightState {
    time: number;
    /** 0..1 唱字密度：光会随句子略微变亮或偏斜。 */
    energy: number;
    /** 镜头滚转：光带整体跟着轻微歪一点，但不能跟死。 */
    roll: number;
    width: number;
    height: number;
}

export interface TemperaOverlapWindowLight {
    container: import('pixi.js').Container;
    update: (state: OverlapWindowLightState, dt: number) => void;
    resize: (width: number, height: number) => void;
    destroy: () => void;
}

export const createTemperaOverlapWindowLight = (
    pixi: PixiModule,
    width: number,
    height: number,
): TemperaOverlapWindowLight => {
    const container = new pixi.Container();
    const graphics = new pixi.Graphics();
    // 不能用 multiply：这一层画在透明画布上，底下是页面自己的封面照片。
    // multiply 与「透明」相乘的结果是黑（不是透明），于是窗框会变成一块块纯黑。
    graphics.blendMode = 'normal';
    // 光池：暗带之间被窗棂放过的地方，用 add 补一点点亮。纸是暖白，加光只能极淡，
    // 一浓就变成雾。
    // 受光：纸被照到的地方本身偏暖。乘色只能压，所以用暖色去乘，压掉一点冷通道。
    // 窗外树影：最底一层，压在所有光之上之前先压暗纸面 —— 叶影是挡光，不是加光。
    const foliage = new pixi.Graphics();
    foliage.blendMode = 'normal';
    const warm = new pixi.Graphics();
    warm.blendMode = 'normal';
    const bright = new pixi.Graphics();
    bright.blendMode = 'add';
    // 棂条切光：光池画完之后再压一次棂条的暗，光就被“切断”了 ——
    // 之前只有底部一层棂条影，add 的光池直接盖在影上，看着像光穿过了木框。
    const barCut = new pixi.Graphics();
    barCut.blendMode = 'normal';
    // 色温漂移：一整层极淡的叠色，用 overlay 混合 —— 它不改变明暗，只推色相。
    const colorDrift = new pixi.Graphics();
    colorDrift.blendMode = 'overlay';
    // 浮尘也走 add：尘是被光照亮的颗粒，不是贴在画面上的白点。
    const motes = new pixi.Graphics();
    motes.blendMode = 'add';
    // 落纸的印子：尘最后在纸上留下的一点实迹，所以不走 add，用正常混合的淡墨。
    const settle = new pixi.Graphics();
    // 纸纤维：横向的细短痕，光斜擦过纸面时才有；走 add，比纸略亮一点。
    const fiber = new pixi.Graphics();
    fiber.blendMode = 'add';
    // 尘的投影：颗粒挡住光，在下方偏右处留一道影。走 multiply，压在光池之上、浮尘之下。
    const dustShade = new pixi.Graphics();
    dustShade.blendMode = 'normal';
    container.addChild(graphics, foliage, warm, bright, barCut, colorDrift, fiber, dustShade, motes, settle);
    container.eventMode = 'none';

    /** 光池最近几帧的位置，用来画残影。每项是整帧的快照。 */
    const poolHistory: {t: number; pools: {x: number; y: number; rx: number; ry: number}[]}[] = [];
    /** 云缝光闪：下一次光闪的时刻，以及当前这次光闪的起点。 */
    let nextFlashAt = 0;
    let flashStart = -999;
    let viewWidth = width;
    let viewHeight = height;
    let drift = 0;
    let eased = 0;
    /** 句尾收光：能量掉下来的速度，撑起一次短暂的暗。 */
    let dip = 0;
    /** 间奏空场：0 = 有字在唱，1 = 房间已经松下来了（按秒累积）。 */
    let idle = 0;
    /** 空场强度（0..1）：idle × restCalm。 */
    let calm = 0;
    /** 云影：0 = 云完全挡住，1 = 云走开了。慢，周期几十秒。 */
    let weather = 1;
    interface Mote {
        x: number; y: number; r: number; lift: number; sway: number; phase: number; life: number;
        /** 上一帧的屏幕位置，用来画拖影；NaN = 刚重生，别连一条横贯画面的线。 */
        sx: number; sy: number;
    }
    interface Bokeh {
        x: number;
        y: number;
        r: number;
        phase: number;
        speed: number;
    }

    /** 自适应质量 0.45–1：本层每帧耗时超预算时，自动少画一些细颗粒（都是看不出来的量）。
     *  只在「慢机器 / 大分辨率」下降级，快机器永远跑满。 */
    let quality = 1;
    let costEma = 6;

    /** 起句涟漪：上一个采样到的唱字密度、这次涟漪的起点时间。 */
    let prevTarget = 0;
    let ringStart = -999;

    /** 清空：下一次时间、这次起点。 */
    let nextClearAt = 0;
    let clearStart = -999;

    /** 落叶：下一次时间、这次起点、起点横坐标与初始旋转。 */
    let nextLeafAt = 0;
    let leafStart = -999;
    let leafX = 0.5;
    let leafSpin = 0;

    /** 片门抖动：下一次时间、这次起点、这次幅度。 */
    let nextWeaveAt = 0;
    let weaveStart = -999;
    let weaveAmp = 3;

    /** 有人走过：下一次出现时间、这次开始时间、行走方向与速度。 */
    let nextWalkAt = 0;
    let walkStart = -999;
    let walkDir = 1;
    let walkSpeed = 0.32;

    /** 胶片划痕：下一次出现的时间、这次开始的时间与这一次的横向位置。 */
    let nextScratchAt = 0;
    let scratchStart = -999;
    let scratchX = 0.5;
    let scratchTilt = 0;

    interface ForeBokeh {
        x: number;
        y: number;
        r: number;
        phase: number;
        drift: number;
    }

    const foreBokehList: ForeBokeh[] = [
        {x: 0.24, y: 0.28, r: 0.11, phase: 0.7, drift: 0.9},
        {x: 0.68, y: 0.62, r: 0.085, phase: 2.4, drift: 1.3},
        {x: 0.44, y: 0.82, r: 0.135, phase: 4.1, drift: 0.7},
    ];

    interface LeafShadow {
        x: number;
        y: number;
        rx: number;
        ry: number;
        phase: number;
        sway: number;
    }

    const leafShadows: LeafShadow[] = [];
    for (let i = 0; i < 14; i += 1) {
        const h = (k: number) => {
            const v = Math.sin((i + 23) * k * 27.113) * 3313.719;
            return v - Math.floor(v);
        };
        leafShadows.push({
            x: 0.1 + h(1.7) * 0.8,
            y: -0.05 + h(3.1) * 0.55,
            rx: 0.03 + h(5.3) * 0.07,
            ry: 0.02 + h(7.9) * 0.05,
            phase: h(9.1) * Math.PI * 2,
            sway: 0.006 + h(11.3) * 0.014,
        });
    }

    interface InkStain {
        x: number;
        y: number;
        r: number;
        phase: number;
        lobes: number;
    }

    const inkStains: InkStain[] = [];
    for (let i = 0; i < 5; i += 1) {
        const h = (k: number) => {
            const v = Math.sin((i + 17) * k * 43.117) * 5171.337;
            return v - Math.floor(v);
        };
        inkStains.push({
            x: 0.12 + h(1.3) * 0.76,
            y: 0.12 + h(2.9) * 0.76,
            r: 0.05 + h(4.1) * 0.09,
            phase: h(6.7) * Math.PI * 2,
            lobes: 7 + Math.floor(h(8.3) * 5),
        });
    }

    interface SillGrain {
        x: number;
        r: number;
        phase: number;
    }

    const sillGrain: SillGrain[] = [];
    for (let i = 0; i < 96; i += 1) {
        const h = (k: number) => {
            const v = Math.sin((i + 11) * k * 91.733) * 3417.913;
            return v - Math.floor(v);
        };
        sillGrain.push({
            x: h(1.9),
            // 越靠台面前沿越密（0.4 次幂把分布压向下沿）。
            r: 0.3 + Math.pow(h(3.7), 0.4) * 0.7,
            phase: h(5.3) * Math.PI * 2,
        });
    }

    interface RainStreak {
        x: number;
        y: number;
        len: number;
        speed: number;
        alpha: number;
    }

    const rainStreaks: RainStreak[] = [];
    for (let i = 0; i < 54; i += 1) {
        const h = (k: number) => {
            const v = Math.sin((i + 7) * k * 63.517) * 8137.211;
            return v - Math.floor(v);
        };
        rainStreaks.push({
            x: h(1.1),
            y: h(2.9),
            len: 0.02 + h(4.3) * 0.05,
            speed: 0.55 + h(6.7) * 0.75,
            alpha: 0.3 + h(8.9) * 0.7,
        });
    }

    interface Drop {
        x: number;
        y: number;
        r: number;
        fall: number;
        wob: number;
        phase: number;
    }

    const dropList: Drop[] = [];
    for (let i = 0; i < 26; i += 1) {
        const h = (k: number) => {
            const v = Math.sin((i + 3) * k * 78.233) * 12345.6789;
            return v - Math.floor(v);
        };
        dropList.push({
            x: 0.06 + h(1.7) * 0.88,
            y: h(2.3),
            r: 0.004 + h(4.9) * 0.011,
            fall: 0.008 + h(6.1) * 0.026,
            wob: 0.004 + h(8.3) * 0.012,
            phase: h(9.7) * Math.PI * 2,
        });
    }

    const bokehList: Bokeh[] = [];
    for (let i = 0; i < 13; i += 1) {
        const h = (k: number) => {
            const v = Math.sin((i + 1) * k * 12.9898) * 43758.5453;
            return v - Math.floor(v);
        };
        bokehList.push({
            x: h(1.3),
            y: 0.08 + h(2.7) * 0.82,
            r: 0.018 + h(4.1) * 0.075,
            phase: h(5.9) * Math.PI * 2,
            speed: 0.05 + h(7.3) * 0.09,
        });
    }

    const moteList: Mote[] = [];
    interface Speck {x: number; y: number; r: number; born: number; life: number}
    const specks: Speck[] = [];
    const MAX_SPECKS = 48;
    const makeMote = (seedIndex: number): Mote => ({
        x: Math.random(),
        y: Math.random(),
        r: 0.7 + Math.random() * 1.5,
        lift: 0.008 + Math.random() * 0.022,
        sway: 6 + Math.random() * 18,
        phase: Math.random() * Math.PI * 2,
        life: 0.6 + Math.random() * 0.4 + seedIndex * 0,
        sx: Number.NaN,
        sy: Number.NaN,
    });


    return {
        container,
        update: (state, dt) => {
            const fx = overlapFx();
            container.visible = fx.showWindowLight && fx.decorAlpha > 0.02;
            // 镜头呼吸：整层以画面中心为轴做 0.4% 的极慢缩放（周期 40 秒）。
            // 用 container.scale + pivot 实现，零绘制成本；比全屏 filter 便宜几个数量级。
            if (container.visible && fx.lensBreath > 0.001) {
                const br = Math.sin((state.time / 40) * Math.PI * 2) * 0.004 * fx.lensBreath;
                container.pivot.set(state.width * 0.5, state.height * 0.5);
                container.position.set(state.width * 0.5, state.height * 0.5);
                container.scale.set(1 + br);
            } else if (container.visible) {
                container.scale.set(1);
                container.pivot.set(state.width * 0.5, state.height * 0.5);
                if (container.position.x !== state.width * 0.5 || container.position.y !== state.height * 0.5) {
                    container.position.set(state.width * 0.5, state.height * 0.5);
                }
            }
            if (!container.visible) {
                graphics.clear();
                return;
            }
            const target = Math.min(1, Math.max(0, state.energy));
            const step = 1 - Math.exp(-Math.max(0, dt) / 1.4);
            const prevEased = eased;
            eased += (target - eased) * step;
            // 能量在掉（一句唱完），累积成一次“收光”；然后按 0.5 秒衰减回来。
            // 起句涟漪：energy 突然抬起来（新的一句开口），打一次环。
            const riseEdge = target - prevTarget;
            if (riseEdge > 0.22) ringStart = state.time;
            prevTarget = target;
            const drop = Math.max(0, prevEased - eased);
            dip = Math.min(1, dip + drop * 6);
            dip *= Math.exp(-Math.max(0, dt) / 0.5);
            // 空场：energy 贴近 0 就累积，一有字就快速退出（回来要快，松下来要慢）。
            const quiet = target < 0.03;
            idle = Math.max(0, Math.min(1, idle + (quiet ? dt : -dt * 2.5) / 2.6));
            calm = idle * fx.restCalm;
            // 清空：90–200 秒一次，一次 4.2 秒（1.2 秒退、2 秒空、1 秒回）。
            if (state.time >= nextClearAt) {
                nextClearAt = state.time + 90 + Math.random() * 110;
                clearStart = state.time;
            }
            // 落叶：38–96 秒一次，落 3.4 秒，停在窗台上 7 秒再淡掉。
            if (state.time >= nextLeafAt) {
                nextLeafAt = state.time + 38 + Math.random() * 58;
                leafStart = state.time;
                leafX = 0.12 + Math.random() * 0.7;
                leafSpin = (Math.random() - 0.5) * 3.2;
            }
            // 片门抖动：25–70 秒一次，0.34 秒的抖动加 0.2 秒回正。
            if (state.time >= nextWeaveAt) {
                nextWeaveAt = state.time + 25 + Math.random() * 45;
                weaveStart = state.time;
                weaveAmp = 2 + Math.random() * 2.2;
            }
            // 有人走过：55–150 秒一次，从左往右或反过来，走 3.6–4.6 秒。
            if (state.time >= nextWalkAt) {
                nextWalkAt = state.time + 55 + Math.random() * 95;
                walkStart = state.time;
                walkDir = Math.random() < 0.5 ? 1 : -1;
                walkSpeed = 0.30 + Math.random() * 0.08;
            }
            // 清空：整层一起退到 34%，只留最基础的窗框影子；用容器 alpha 做，
            // 不碰任何一项设置，所以退出后所有参数都回到原样。
            const clearAge = state.time - clearStart;
            let clearK = 1;
            if (fx.clearMoment > 0.001 && clearAge >= 0 && clearAge < 4.6) {
                const down = Math.min(1, clearAge / 1.2);
                const up = clearAge > 3.2 ? Math.min(1, (clearAge - 3.2) / 1.4) : 0;
                const depth = Math.min(down, 1 - up);
                // 0.34 是底：再低就成了什么都没画，留一点窗外灰。
                clearK = 1 - depth * (1 - 0.34) * fx.clearMoment;
            }
            container.alpha = clearK;
            // 片门抖动：只移动整层，不改任何几何 —— 像放映机每一格没停稳。
            const weaveAge = state.time - weaveStart;
            if (fx.frameWeave > 0.001 && weaveAge >= 0 && weaveAge < 0.54) {
                const hold = Math.min(1, weaveAge / 0.34);
                const back = weaveAge > 0.34 ? 1 - (weaveAge - 0.34) / 0.2 : 1;
                const shake = Math.sin(weaveAge * 96) * 0.6 + Math.sin(weaveAge * 151) * 0.4;
                container.position.set(state.width * 0.5, state.height * 0.5 + weaveAmp * fx.frameWeave * hold * back * shake);
            } else {
                // 唱句微抖：跟能量绑定的极轻位移（两个高频叠加，幅度 < 1px）。
                // 安静时 eased≈0，位移归零，静态画面不会被这层弄脏。
                const shakeAmt = fx.singShake > 0.001 ? eased * fx.singShake * 0.9 : 0;
                const sx2 = shakeAmt > 0 ? Math.sin(state.time * 37.1) * shakeAmt : 0;
                const sy2 = shakeAmt > 0 ? Math.cos(state.time * 43.7) * shakeAmt : 0;
                const targetX = state.width * 0.5 + sx2;
                const targetY = state.height * 0.5 + sy2;
                if (Math.abs(container.position.x - targetX) > 0.01 || Math.abs(container.position.y - targetY) > 0.01) {
                    container.position.set(targetX, targetY);
                }
            }
            // 胶片划痕：20–62 秒一次，一次只活 0.55 秒。
            if (state.time >= nextScratchAt) {
                nextScratchAt = state.time + 20 + Math.random() * 42;
                scratchStart = state.time;
                scratchX = 0.08 + Math.random() * 0.84;
                scratchTilt = (Math.random() - 0.5) * 0.05;
            }
            // 慢：一圈几十秒。唱得密的时候略微快一点，像云走得快了些。
            drift += Math.max(0, dt) * (0.05 + 0.05 * fx.windowLightSpeed) * (1 + eased * 0.35)
                * (1 - calm * 0.55);
            graphics.clear();
            // 光柱内的一点有多亮（0..1）：尘、纤维共用同一套判断，柱子的形状只有一份定义。
            const beamFactorAt = (px: number, py: number): number => {
                if (fx.beam <= 0.002 || fx.beamDust <= 0.002) return 0;
                const ty = Math.max(0, Math.min(1, (py - viewHeight * 0.04) / (viewHeight * 0.86)));
                const lx = viewWidth * (-0.02 + 0.28 * ty);
                const rx = viewWidth * (0.34 + 0.44 * ty);
                if (px <= lx || px >= rx) return 0;
                const mid = (lx + rx) * 0.5;
                const core = 1 - Math.abs(px - mid) / Math.max(1, (rx - lx) * 0.5);
                const segs3 = Math.max(1, Math.min(9, Math.round(fx.windowLightBands)));
                const gapRatio3 = (segs3 > 1 ? 0.16 : 0) * Math.max(0, Math.min(1, fx.beamSplit));
                const u = (px - lx) / Math.max(1, rx - lx);
                for (let edge = 1; edge < segs3; edge += 1) {
                    if (Math.abs(u - edge / segs3) < gapRatio3 / (segs3 * 2)) return 0;
                }
                return core * fx.beamDust * fx.beam;
            };
            const costStart = performance.now();
            // 所有图层必须每帧无条件清空。barCut / dustShade 以前没有在这里清，
            // 于是每帧都在上一帧的图形后面继续追加 —— 画面会一块块变黑，最后盖满全屏。
            graphics.clear();
            foliage.clear();
            warm.clear();
            bright.clear();
            barCut.clear();
            dustShade.clear();
            motes.clear();
            fiber.clear();
            settle.clear();
            // 背景装饰全部停用（用户要求：只保留与文字相关的东西）。
            // 上面这些 clear 必须留着，否则上一帧的图形会残留在图层上。
            // 下面的绘制代码暂时整段不执行；等确认画面干净后再逐块删掉。
            return;
            viewWidth = state.width;
            viewHeight = state.height;
            const skew = Math.sin(state.time * 0.05) * 0.18 + state.roll * 0.35;
            // 云影：两条不同周期的正弦叠一下，避免每次“亮—暗”长得一模一样。
            const period = Math.max(20, fx.weatherPeriod);
            const w1 = Math.sin((state.time / period) * Math.PI * 2);
            const w2 = Math.sin((state.time / (period * 0.47)) * Math.PI * 2 + 1.7);
            const cloud = (w1 * 0.7 + w2 * 0.3) * 0.5 + 0.5;
            const targetWeather = 1 - fx.weatherDepth * cloud;
            const weatherStep = 1 - Math.exp(-Math.max(0, dt) / 0.6);
            weather += (targetWeather - weather) * weatherStep;
            const baseAlpha = fx.windowLightAlpha * fx.decorAlpha * (0.85 + eased * 0.35) * weather
                * (1 - dip * 0.28 * fx.lineDip) * (1 - calm * 0.12);
            // 光池中心先算出来，浮尘要用它在哪。
            const poolCenters: {x: number; y: number; rx: number; ry: number}[] = [];
            // 窗台：画面下缘一条台面 —— 上沿一条亮线（受光），台面本身压暗并带木纹短线。
            // 它给出“地”的位置：光、尘、纸都在它上面，画才有上下关系。
            if (fx.sill > 0.002 && fx.decorAlpha > 0.002) {
                const sillY = viewHeight * 0.885;
                const sillAlpha = 0.06 * fx.sill * fx.decorAlpha * fx.foregroundGain;
                graphics.rect(0, sillY, viewWidth, viewHeight - sillY)
                    .fill({color: 0x1f1a15, alpha: sillAlpha * 0.85});
                // 台面的前缘：一条压深的窄边，像台面自己的厚度
                graphics.rect(0, sillY, viewWidth, 2.2)
                    .fill({color: 0x171310, alpha: sillAlpha * 1.6});
                // 上沿亮线：光正好擦在台面上
                bright.rect(0, sillY - 1.4, viewWidth, 1.6)
                    .fill({color: 0xfff2dc, alpha: sillAlpha * 1.5});
                // 木纹：沿台面横向的短痕，位置按下标哈希固定
                for (let g = 0; g < 26; g += 1) {
                    const h1 = Math.sin(g * 17.31 + 2.2) * 43758.5453;
                    const h2 = Math.sin(g * 41.77 + 5.9) * 24634.6345;
                    const r1 = h1 - Math.floor(h1);
                    const r2 = h2 - Math.floor(h2);
                    const gx = viewWidth * r1;
                    const gy = sillY + 4 + r2 * (viewHeight - sillY - 8);
                    const gw = viewWidth * (0.03 + r2 * 0.09);
                    graphics.rect(gx, gy, gw, 0.9)
                        .fill({color: 0x0f0c0a, alpha: sillAlpha * 0.5});
                }
            }
            // 玻璃反光：窗玻璃上极淡的室内倒影。两块东西 ——
            // 一盏远处的灯（暖，极小，微微呼吸）和一个认不出的轮廓（冷灰，很高很淡）。
            // 都用多层同心椭圆堆软边，因为玻璃上的像是虚的，不能有硬边。
            if (fx.glassReflect > 0.002 && fx.decorAlpha > 0.002) {
                const reflAlpha = 0.05 * fx.glassReflect * fx.decorAlpha * weather;
                const lampX = viewWidth * (0.6 + Math.sin(state.time * 0.019) * 0.02);
                const lampY = viewHeight * (0.22 + Math.cos(state.time * 0.014) * 0.015);
                const lampPulse = 0.85 + 0.15 * Math.sin(state.time * 0.9);
                for (let k = 4; k >= 0; k -= 1) {
                    bright.ellipse(lampX, lampY, (5 + k * 7) * lampPulse, (5 + k * 7) * lampPulse)
                        .fill({color: 0xffd9a0, alpha: reflAlpha * (k === 0 ? 1 : 0.3 / k)});
                }
                // 轮廓：一个很高的软影，肩与头的形状靠上下宽窄不同近似。
                const figX = viewWidth * (0.24 + Math.sin(state.time * 0.011) * 0.015);
                const figTop = viewHeight * 0.34;
                for (let k = 0; k < 3; k += 1) {
                    const grow = 1 + k * 0.4;
                    warm.ellipse(figX, figTop + viewHeight * 0.19, viewWidth * 0.028 * grow, viewHeight * 0.2 * grow)
                        .fill({color: 0x2b2622, alpha: reflAlpha * 0.55 * (k === 0 ? 1 : 0.3 / k)});
                    warm.ellipse(figX, figTop, viewWidth * 0.019 * grow, viewHeight * 0.032 * grow)
                        .fill({color: 0x2b2622, alpha: reflAlpha * 0.5 * (k === 0 ? 1 : 0.3 / k)});
                }
            }
            // 窗帘边：左侧一片布影，边缘是波浪形的（用 12 段折线近似），
            // 每段的水平偏移由两条不同频率的正弦叠加 —— 布在极缓地起伏。
            // 卷角：右下角的一角纸翘起来。做法是四层三角形 —— 外两层是纸背的亮面，
            // 内两层是翘起后投在纸上的影。角的大小随呼吸极缓变化（周期约 40 秒）。
            if (fx.cornerCurl > 0.002 && fx.decorAlpha > 0.002) {
                const breathe = 1 + Math.sin(state.time * 0.16) * 0.12;
                const size = Math.min(viewWidth, viewHeight) * 0.19 * fx.cornerCurl * breathe;
                const cxr = viewWidth;
                const cyr = viewHeight;
                // 影：从角往内，三层逐渐变淡
                for (let k = 0; k < 3; k += 1) {
                    const grow = 1 + k * 0.55;
                    graphics.poly([
                        cxr - size * grow, cyr,
                        cxr, cyr - size * grow,
                        cxr, cyr,
                    ]).fill({color: 0x241d17, alpha: 0.055 * fx.decorAlpha * fx.foregroundGain * (k === 0 ? 1 : 0.42 / k)});
                }
                // 纸背：翘起来的那一角本身，比正面略亮（背面没有印刷）
                warm.poly([
                    cxr - size * 0.92, cyr,
                    cxr, cyr - size * 0.92,
                    cxr - size * 0.34, cyr - size * 0.34,
                ]).fill({color: 0xfff6e6, alpha: 0.09 * fx.decorAlpha * fx.foregroundGain});
                // 折线：一条极淡的亮线，标出折痕
                bright.moveTo(cxr - size * 0.92, cyr)
                    .lineTo(cxr - size * 0.34, cyr - size * 0.34)
                    .lineTo(cxr, cyr - size * 0.92)
                    .stroke({width: 1.1, color: 0xfff2dc, alpha: 0.10 * fx.decorAlpha});
            }
            // 色温漂移：一条很慢的正弦（周期 6 分半），t=0 偏暖、t=0.5 中性偏冷、t=1 回暖。
            // overlay 混合只改色相不改明暗，所以不会让画面变亮变暗，只是“光线换了时段”。
            colorDrift.clear();
            if (fx.colorDrift > 0.002) {
                const phase = (Math.sin((state.time / 390) * Math.PI * 2) + 1) * 0.5;
                const warmness = Math.cos(phase * Math.PI) * 0.5 + 0.5;
                const r = Math.round(255 - 40 * (1 - warmness));
                const g = Math.round(226 + 18 * (1 - warmness));
                const b = Math.round(186 + 66 * (1 - warmness));
                const tint = (r << 16) | (g << 8) | b;
                colorDrift.rect(0, 0, viewWidth, viewHeight).fill({
                    color: tint,
                    alpha: 0.16 * fx.colorDrift * fx.decorAlpha,
                });
            }
            // 云缝光闪：40–90 秒随机来一次。0.4 秒起、1.6 秒落（指数），整体亮度脉冲。
            // 它是“事件”而不是“循环”：所有别的动画都是正弦，只有这一下有因果。
            let flash = 0;
            if (fx.flashChance > 0.002) {
                if (state.time >= nextFlashAt) {
                    flashStart = state.time;
                    nextFlashAt = state.time + 40 + Math.random() * 50;
                }
                const fa = state.time - flashStart;
                if (fa >= 0 && fa < 3.2) {
                    const rise = Math.min(1, fa / 0.4);
                    const fall = fa <= 0.4 ? 1 : Math.exp(-(fa - 0.4) / 0.55);
                    flash = rise * fall * fx.flashChance;
                }
            }
            // 页缝：一条几乎竖直的软影，缓慢左右巡移（周期约 5 分钟）。
            // 一侧压暗、紧邻一侧提亮 —— 两页纸叠在一起时，上层纸的边会给下层留一道影和一道反光。
            if (fx.seam > 0.002 && fx.decorAlpha > 0.002) {
                const seamX = viewWidth * (0.46 + Math.sin(state.time * 0.021) * 0.11);
                const seamTilt = 0.06 + Math.sin(state.time * 0.013) * 0.02;
                const seamAlpha = 0.05 * fx.seam * fx.decorAlpha * fx.foregroundGain;
                const width = viewWidth * 0.055;
                // 影：3 层，越靠近缝越深。
                for (let k = 0; k < 3; k += 1) {
                    const w = width * (1 - k * 0.3);
                    const off = -width * (0.4 + k * 0.35);
                    graphics.poly([
                        seamX + off - w / 2, 0,
                        seamX + off + w / 2, 0,
                        seamX + off + w / 2 + seamTilt * viewHeight, viewHeight,
                        seamX + off - w / 2 + seamTilt * viewHeight, viewHeight,
                    ]).fill({color: 0x241d17, alpha: seamAlpha * (0.5 + k * 0.25)});
                }
                // 亮边：只有一条，紧贴在影的右侧 —— 上页纸的厚度反光。
                bright.poly([
                    seamX + width * 0.42, 0,
                    seamX + width * 0.42 + 1.6, 0,
                    seamX + width * 0.42 + 1.6 + seamTilt * viewHeight, viewHeight,
                    seamX + width * 0.42 + seamTilt * viewHeight, viewHeight,
                ]).fill({color: 0xfff2dc, alpha: seamAlpha * 1.1});
            }
            // 天光：画面顶部更亮，往下指数衰减。用十几条横带近似渐变 ——
            // Graphics 没有渐变填充，横带足够密时看不出分层，且比 shader 便宜。
            if (fx.skyLight > 0.002 && fx.decorAlpha > 0.002) {
                const skyAlpha = 0.055 * fx.skyLight * fx.decorAlpha * weather * (1 + flash * 1.4);
                const bands = 16;
                for (let b = 0; b < bands; b += 1) {
                    const t = b / (bands - 1);
                    const fall = Math.exp(-t * 3.1);
                    bright.rect(0, viewHeight * t * 0.62, viewWidth, viewHeight * 0.62 / bands + 1)
                        .fill({color: 0xdfeaf7, alpha: skyAlpha * fall});
                }
            }
            // 墙面质感：六七块很大的软斑，压在最底一层 —— 墙不是纯色，光落上去才像落在实物上。
            // 每块用三层同心椭圆叠出软边，位置按下标哈希固定（不能随机，否则每帧都在抖）。
            if (fx.wallTex > 0.002 && fx.decorAlpha > 0.002) {
                const patchAlpha = 0.05 * fx.wallTex * fx.decorAlpha;
                for (let p = 0; p < 6; p += 1) {
                    const h1 = Math.sin(p * 21.313 + 4.7) * 43758.5453;
                    const h2 = Math.sin(p * 57.717 + 1.3) * 24634.6345;
                    const h3 = Math.sin(p * 91.117 + 8.1) * 12345.6789;
                    const r1 = h1 - Math.floor(h1);
                    const r2 = h2 - Math.floor(h2);
                    const r3 = h3 - Math.floor(h3);
                    // 极慢的漂移：和镜头不是同一套频率，读起来是墙的风化，不是镜头在动。
                    const pxw = viewWidth * (0.05 + r1 * 0.9) + Math.sin(state.time * (0.017 + r2 * 0.02) + p) * 26;
                    const pyw = viewHeight * (0.05 + r2 * 0.9) + Math.cos(state.time * (0.013 + r1 * 0.018) + p) * 22;
                    const rxw = viewWidth * (0.16 + r3 * 0.22);
                    const ryw = viewHeight * (0.12 + r1 * 0.18);
                    const dark = r2 > 0.45;
                    for (let ring = 2; ring >= 0; ring -= 1) {
                        const grow = 1 + ring * 0.6;
                        warm.ellipse(pxw, pyw, rxw * grow, ryw * grow).fill({
                            color: dark ? 0x2a231c : 0xfff2df,
                            alpha: patchAlpha * (ring === 0 ? 1 : 0.3 / (ring + 1)) * (dark ? 1 : 0.55),
                        });
                    }
                }
            }
            // 窗外树影：十几团叶子，各自按自己的相位轻轻摆；用三层同心椭圆叠出软边，
            // 不叠的话边缘会硬得像剪纸。随风摆动，风大时摆幅跟着 airWarp。
            if (fx.foliage > 0.002 && fx.decorAlpha > 0.002) {
                const leafyAlpha = 0.055 * fx.foliage * fx.decorAlpha * weather;
                const wind = 1 + fx.airWarp * 0.6;
                foliage.clear();
                for (let c = 0; c < 11; c += 1) {
                    const h1 = Math.sin(c * 12.9898) * 43758.5453;
                    const h2 = Math.sin(c * 39.3467) * 24634.6345;
                    const h3 = Math.sin(c * 78.233) * 12345.6789;
                    const r1 = h1 - Math.floor(h1);
                    const r2 = h2 - Math.floor(h2);
                    const r3 = h3 - Math.floor(h3);
                    const bx = viewWidth * (0.08 + r1 * 0.84);
                    const by = viewHeight * (0.06 + r2 * 0.5);
                    const amp = (6 + r3 * 22) * wind;
                    const sway = Math.sin(state.time * (0.11 + r2 * 0.16) + r1 * 6.283) * amp;
                    const tilt = Math.sin(state.time * (0.07 + r1 * 0.1) + r2 * 4.1) * 0.25;
                    const rx = (26 + r2 * 54) * (1 + r1 * 0.3);
                    const ry = (14 + r1 * 34);
                    for (let ring = 3; ring >= 0; ring -= 1) {
                        const grow = 1 + ring * 0.55;
                        foliage.ellipse(bx + sway, by + Math.cos(state.time * 0.09 + c) * amp * 0.3,
                            rx * grow, ry * grow)
                            .fill({color: 0x1f1a15, alpha: leafyAlpha * (ring === 0 ? 1 : 0.34 / ring)});
                    }
                    // 枝条：一条极细的暗线，从叶团中心斜伸出去。
                    foliage.moveTo(bx + sway, by)
                        .lineTo(bx + sway + Math.cos(tilt) * rx * 2.1, by + Math.sin(tilt) * ry * 1.6)
                        .stroke({width: 1.6, color: 0x1f1a15, alpha: leafyAlpha * 0.7});
                }
            }
            // 受光颗粒：只在光池里撒细颗粒，逐帧换位置（胶片颗粒本来就是逐帧变的）。
            // 暗部完全不给 —— 干净的暗部才是胶片，不是噪点。
            if (fx.litGrain > 0.002 && poolCenters.length > 0 && fx.decorAlpha > 0.002) {
                const grainAlpha = 0.055 * fx.litGrain * fx.decorAlpha * weather;
                poolCenters.forEach((pool, poolIndex) => {
                    const count = 26;
                    for (let j = 0; j < count; j += 1) {
                        const a = Math.random() * Math.PI * 2;
                        const rr = Math.sqrt(Math.random());
                        const gx = pool.x + Math.cos(a) * pool.rx * 0.92 * rr;
                        const gy = pool.y + Math.sin(a) * pool.ry * 0.92 * rr;
                        const size = 0.7 + Math.random() * 1.3;
                        const warmTone = Math.random() < 0.7;
                        bright.rect(gx, gy, size, size).fill({
                            color: warmTone ? 0xfff0d8 : 0xffd9a8,
                            alpha: grainAlpha * (0.4 + Math.random() * 0.6) * (poolIndex === 0 ? 1 : 0.85),
                        });
                    }
                });
            }
            // 光残影：把 0.22 / 0.46 / 0.78 秒前的光池位置各画一遍，越旧越淡。
            // 只在光池真正移动时才有意义（静止时三层与本体重合，视觉上等于加亮一点）。
            if (fx.lightTrail > 0.002 && poolHistory.length > 1) {
                const delays = [0.22, 0.46, 0.78];
                const weights = [0.42, 0.26, 0.14];
                for (let d = 0; d < delays.length; d += 1) {
                    const wanted = state.time - delays[d];
                    let pick = poolHistory[0];
                    for (const snap of poolHistory) {
                        if (snap.t <= wanted) pick = snap;
                    }
                    const ghostAlpha = fx.lightPoolAlpha * fx.decorAlpha * weights[d] * fx.lightTrail * weather;
                    if (ghostAlpha < 0.002) continue;
                    for (const pool of pick.pools) {
                        bright.ellipse(pool.x, pool.y, pool.rx * 0.92, pool.ry * 0.92)
                            .fill({color: 0xfff3dc, alpha: ghostAlpha});
                    }
                }
            }
            // 近景浮尘：三团很大很淡的光斑（等效于镜头前 2cm 的尘）。
            // 只走极慢的位置漂移，永远不聚焦 —— 它存在的意义是「有个东西在镜头前面」。
            if (fx.foreBokeh > 0.001) {
                for (let i = 0; i < foreBokehList.length; i += 1) {
                    const fb = foreBokehList[i];
                    const bx = fb.x * viewWidth + Math.sin(state.time * 0.031 * fb.drift + fb.phase) * viewWidth * 0.06;
                    const by = fb.y * viewHeight + Math.cos(state.time * 0.023 * fb.drift + fb.phase * 1.4) * viewHeight * 0.05;
                    const br = fb.r * Math.min(viewWidth, viewHeight);
                    const bAlphaB = 0.5 * fx.foreBokeh * fx.decorAlpha * weather;
                    // 三层同心，越外越淡：软到看不出边界。
                    for (let k = 0; k < 3; k += 1) {
                        bright.circle(bx, by, br * (1 + k * 0.45))
                            .fill({color: 0xfff1d6, alpha: bAlphaB * (0.03 - k * 0.008)});
                    }
                }
            }

            // 胶带残迹：纸角上原来贴过两条胶带，撕掉了，胶留了下来。
            // 胶比纸更光滑，所以它不是「脏」——它比周围反光更强：一道极淡的亮面，
            // 上下各带一条更亮的边（胶层厚度在边缘堆积）。撕口是不规则的。

            // 纸张起拱：大面积受潮后，纸不会平——边缘先沿着纤维翘起来。
            // 翘起的坡面朝向光的那一侧会亮，背光那一侧会暗；
            // 所以每一道起拱都要成对画：亮线在上面，暗线贴着它下面 1.2px。
            if (fx.cockling > 0.001) {
                const bands = 5;
                for (let i = 0; i < bands; i += 1) {
                    // 越靠纸边越明显（受潮从边上开始），中间几乎平。
                    const edgeBias = i < 2 ? 0.55 + i * 0.35 : 0.34;
                    const baseY = i < 3
                        ? viewHeight * (0.045 + i * 0.028)
                        : viewHeight * (0.905 + (i - 3) * 0.026);
                    const amp = viewHeight * (0.004 + i * 0.0012);
                    const freq = 0.006 + i * 0.0018;
                    const phase = i * 1.7 + state.time * 0.004;
                    const litFactor = beamFactorAt(viewWidth * 0.5, baseY);
                    const strength = 0.05 * fx.cockling * fx.decorAlpha * edgeBias * (0.25 + litFactor * 1.5);
                    if (strength < 0.002) continue;
                    const step = Math.max(18, viewWidth / 24);
                    // 亮边与暗边共用同一条波形，只是错开一点：一条坡的两面。
                    for (let x = -step; x <= viewWidth + step; x += step) {
                        const x2 = x + step;
                        const y1 = baseY + Math.sin(x * freq + phase) * amp;
                        const y2 = baseY + Math.sin(x2 * freq + phase) * amp;
                        bright.moveTo(x, y1 - 0.6).lineTo(x2, y2 - 0.6)
                            .stroke({color: 0xfff6e2, width: 1.1, alpha: strength});
                        dustShade.moveTo(x, y1 + 0.9).lineTo(x2, y2 + 0.9)
                            .stroke({color: 0x241f18, width: 1.2, alpha: strength * 0.8});
                    }
                }
            }

            // 窗框投影：光进来时，窗棂的十字影也一起进来，落在纸面上。
            // 影的边缘比光硬得多（光经过玻璃被散开，影却被窗框切得干净），
            // 所以这里的形状是直边，只靠三层错开的淡影做一点羽化。

            // 背面透印：这台机器只有一层纸，但纸背压着另一页旧稿。
            // 它不可能清晰地透过来——纤维把墨迹散开了，所以只留下行线和一道页边，
            // 而且只在光够强的地方出现（暗处纸够厚，什么也透不过来）。
            if (fx.showThrough > 0.001) {
                const slope = -0.055;
                const centreX = viewWidth * 0.5;
                const rowCount = 9;
                for (let i = 0; i < rowCount; i += 1) {
                    const y0 = viewHeight * (0.19 + i * 0.072);
                    const midX = centreX;
                    const litMid = beamFactorAt(midX, y0);
                    const lineAlpha = 0.042 * fx.showThrough * fx.decorAlpha
                        * (0.28 + litMid * 1.35);
                    if (lineAlpha < 0.003) continue;
                    const x0 = -viewWidth * 0.08;
                    const x1 = viewWidth * 1.08;
                    dustShade.moveTo(x0, y0 + (x0 - centreX) * slope)
                        .lineTo(x1, y0 + (x1 - centreX) * slope)
                        .stroke({color: 0x4a4034, width: 1.1, alpha: lineAlpha});
                }
                // 页边：旧稿左侧的规矩线，比行线重一点，是这一页唯一有「装订」意味的东西。
                const marginX = viewWidth * 0.135;
                const marginAlpha = 0.05 * fx.showThrough * fx.decorAlpha
                    * (0.3 + beamFactorAt(marginX, viewHeight * 0.5) * 1.2);
                if (marginAlpha > 0.003) {
                    dustShade.moveTo(marginX, viewHeight * 0.16 + (marginX - centreX) * slope)
                        .lineTo(marginX, viewHeight * 0.88 + (marginX - centreX) * slope)
                        .stroke({color: 0x5a3c2e, width: 1.4, alpha: marginAlpha});
                }
            }

            // 窗外叶影：14 片不规则椭圆，随风轻晃，落在纸的上半部。
            // 用 multiply 画（影子只能变暗），并给一个整体的低频包络：风大的时候浓，风停的时候几乎没有了。
            if (fx.leafShadow > 0.001) {
                const gust = 0.55 + 0.45 * Math.sin(state.time * 0.037) * Math.sin(state.time * 0.011 + 1.3);
                const lAlpha = 0.5 * fx.leafShadow * fx.decorAlpha * Math.max(0.12, gust);
                for (let i = 0; i < leafShadows.length; i += 1) {
                    const lf = leafShadows[i];
                    const swayX = Math.sin(state.time * 0.23 + lf.phase) * lf.sway * viewWidth;
                    const swayY = Math.cos(state.time * 0.17 + lf.phase * 1.4) * lf.sway * viewHeight * 0.5;
                    const lx = lf.x * viewWidth + swayX;
                    const ly = lf.y * viewHeight + swayY;
                    const rotL = Math.sin(state.time * 0.11 + lf.phase) * 0.3;
                    const pts: number[] = [];
                    const LOBES = 9;
                    for (let k = 0; k < LOBES; k += 1) {
                        const ang = (k / LOBES) * Math.PI * 2;
                        const wobL = 1 + Math.sin(ang * 3 + lf.phase) * 0.22 + Math.sin(ang * 5 - lf.phase) * 0.12;
                        const px2 = Math.cos(ang) * lf.rx * viewWidth * wobL;
                        const py2 = Math.sin(ang) * lf.ry * viewHeight * wobL;
                        pts.push(
                            lx + px2 * Math.cos(rotL) - py2 * Math.sin(rotL),
                            ly + px2 * Math.sin(rotL) + py2 * Math.cos(rotL),
                        );
                    }
                    // 被光洗淡：叶片落在光池里时影子变浅 —— 有光的地方影子本来就浅。
                    // 只用叶片中心判断（比逐点判断便宜 9 倍，视觉上看不出差别）。
                    let leafLit = 0;
                    for (const pool of poolCenters) {
                        const ddx2 = (lx - pool.x) / pool.rx;
                        const ddy2 = (ly - pool.y) / pool.ry;
                        const dd2 = ddx2 * ddx2 + ddy2 * ddy2;
                        if (dd2 < 2.2) leafLit = Math.max(leafLit, Math.exp(-dd2 * 1.5));
                    }
                    const wash = 1 - Math.min(0.78, leafLit * 0.85);
                    graphics.poly(pts).fill({color: 0x2a2418, alpha: lAlpha * (0.09 + (i % 3) * 0.012) * wash});
                }
            }

            // 窗上的纸：玻璃外/内侧贴着的一小块纸，略微倾斜，边缘一条胶带。
            // 它比任何一层都「具体」—— 有明确的边、明确的角，所以能把远处的空间钉住。
            if (fx.tapedNote > 0.001) {
                const noteX = viewWidth * 0.6;
                const noteY = viewHeight * 0.26;
                const nw = viewWidth * 0.075;
                const nh = nw * 0.72;
                const rot = -0.06;
                const cosR = Math.cos(rot);
                const sinR = Math.sin(rot);
                const corner = (dx: number, dy: number): number[] => [
                    noteX + dx * cosR - dy * sinR,
                    noteY + dx * sinR + dy * cosR,
                ];
                const nAlpha = 0.42 * fx.tapedNote * fx.decorAlpha * weather;
                // 纸：略比背景亮一点，所以用 add 但极淡；边缘一圈更暗的描边把它和玻璃分开。
                bright.poly([
                    ...corner(-nw / 2, -nh / 2),
                    ...corner(nw / 2, -nh / 2),
                    ...corner(nw / 2, nh / 2),
                    ...corner(-nw / 2, nh / 2),
                ]).fill({color: 0xfff4dd, alpha: nAlpha * 0.16});
                graphics.poly([
                    ...corner(-nw / 2, -nh / 2),
                    ...corner(nw / 2, -nh / 2),
                    ...corner(nw / 2, nh / 2),
                    ...corner(-nw / 2, nh / 2),
                ]).stroke({width: 0.9, color: 0x2a2419, alpha: nAlpha * 0.3});
                // 胶带：横跨上缘，半透、比纸略暗。
                graphics.poly([
                    ...corner(-nw * 0.42, -nh / 2 - nh * 0.12),
                    ...corner(nw * 0.42, -nh / 2 - nh * 0.12),
                    ...corner(nw * 0.42, -nh / 2 + nh * 0.1),
                    ...corner(-nw * 0.42, -nh / 2 + nh * 0.1),
                ]).fill({color: 0xd8cfae, alpha: nAlpha * 0.2});
            }

            // 主光：整张纸被左上的一盏灯照着。用 7 层大椭圆叠出连续的衰减（Graphics 没有渐变），
            // 中心跟着 drift 慢慢移，所以明暗不是死的。
            if (fx.keyLight > 0.001) {
                const travel2 = ((drift * 0.04) % 1);
                const kx = viewWidth * (0.16 + travel2 * 0.22);
                const ky = viewHeight * (0.1 + Math.sin(state.time * 0.03) * 0.05);
                const kAlpha = 0.085 * fx.keyLight * fx.decorAlpha * (0.6 + eased * 0.4);
                const maxR = Math.hypot(viewWidth, viewHeight) * 1.05;
                for (let k = 6; k >= 0; k -= 1) {
                    const rr = maxR * (0.26 + k * 0.13);
                    warm.ellipse(kx, ky, rr, rr * 0.78)
                        .fill({color: 0xffe3b6, alpha: kAlpha * 0.2});
                }
                // 远离光的那一角再压一点点，让明暗有方向感。
                graphics.ellipse(viewWidth * 0.92, viewHeight * 0.95, viewWidth * 0.55, viewHeight * 0.5)
                    .fill({color: 0x1b1712, alpha: 0.055 * fx.keyLight * fx.decorAlpha});
            }

            // 旧墨渍：每块用「半径带低频扰动的多边形」画，形状不规则才不会像圆。
            // 边缘用两层叠：外层大而淡（洇），内层小而实（墨核）。
            if (fx.inkStain > 0.001) {
                for (let i = 0; i < inkStains.length; i += 1) {
                    const st = inkStains[i];
                    const cx = st.x * viewWidth;
                    const cy = st.y * viewHeight;
                    const baseR = st.r * Math.min(viewWidth, viewHeight);
                    const breathe = 1 + Math.sin(state.time * 0.021 + st.phase) * 0.045;
                    // 墨渍随播放时长慢慢显出来：前两分钟只有三成，八分钟后满，
                    // 像这张纸上的字写得越久，越会透出下面那一层。
                    const seep = 0.28 + 0.72 * Math.min(1, state.time / 480);
                    for (let layer = 0; layer < 2; layer += 1) {
                        const scale = layer === 0 ? 1.45 * breathe : 1 * breathe;
                        const a = 0.05 * fx.inkStain * fx.decorAlpha * seep * (layer === 0 ? 0.45 : 1);
                        const pts: number[] = [];
                        for (let k = 0; k < st.lobes; k += 1) {
                            const ang = (k / st.lobes) * Math.PI * 2;
                            const wob = 1
                                + Math.sin(ang * 3 + st.phase) * 0.16
                                + Math.sin(ang * 5 - st.phase * 0.7) * 0.09;
                            // 同时极慢地长开一点：八分钟里长大 12%，与浓度的变化同步。
                            const grow2 = 0.92 + 0.12 * Math.min(1, state.time / 480);
                            const rr = baseR * scale * wob * grow2;
                            pts.push(cx + Math.cos(ang) * rr, cy + Math.sin(ang) * rr * 0.86);
                        }
                        graphics.poly(pts).fill({color: 0x2a2318, alpha: a});
                    }
                }
            }

            // 纸边：上下各一条不规则的毛边阴影 + 一条极淡的纸厚亮线。
            // 意思是「这张纸比画面大」，我们只看到中间这一段。
            if (fx.deckle > 0.001) {
                const edgeH = viewHeight * 0.045;
                const dAlpha = 0.5 * fx.deckle * fx.decorAlpha;
                for (let k = 0; k < 2; k += 1) {
                    const top = k === 0;
                    const baseY = top ? 0 : viewHeight;
                    const dir = top ? 1 : -1;
                    const pts: number[] = [];
                    for (let i = 0; i <= 40; i += 1) {
                        const x = (i / 40) * viewWidth;
                        const jag = Math.sin(i * 1.7 + (top ? 0.4 : 2.9)) * 0.5
                            + Math.sin(i * 4.3 + (top ? 2.1 : 5.2)) * 0.28
                            + Math.sin(i * 9.7) * 0.14;
                        pts.push(x, baseY + dir * edgeH * (0.35 + 0.32 * jag));
                    }
                    // 毛边本身：一条深色渐变带（用两层不同宽度叠出柔边）。
                    graphics.moveTo(0, baseY);
                    for (let i = 0; i < pts.length; i += 2) graphics.lineTo(pts[i], pts[i + 1]);
                    graphics.lineTo(viewWidth, baseY);
                    graphics.closePath();
                    graphics.fill({color: 0x1b1712, alpha: dAlpha * 0.16});
                    bright.moveTo(0, baseY + dir * edgeH * 0.9);
                    for (let i = 0; i < pts.length; i += 2) {
                        bright.lineTo(pts[i], pts[i + 1] + dir * edgeH * 0.22);
                    }
                    bright.stroke({width: 1, color: 0xfff4e2, alpha: dAlpha * 0.1});
                    // 纸的厚度：紧贴毛边外侧再压一道 1.6px 的近黑（纸的侧面不见光），
                    // 内侧再补一条 0.7px 更亮的白（边缘受光）。两条线一暗一亮，纸就有厚度了。
                    if (fx.paperEdge > 0.001) {
                        const eAlpha = 0.5 * fx.paperEdge * fx.decorAlpha;
                        graphics.moveTo(0, baseY + dir * edgeH * 0.18);
                        for (let i = 0; i < pts.length; i += 2) {
                            graphics.lineTo(pts[i], pts[i + 1] - dir * edgeH * 0.1);
                        }
                        graphics.stroke({width: 1.6, color: 0x120f0b, alpha: eAlpha * 0.3});
                        bright.moveTo(0, baseY + dir * edgeH * 0.96);
                        for (let i = 0; i < pts.length; i += 2) {
                            bright.lineTo(pts[i], pts[i + 1] + dir * edgeH * 0.3);
                        }
                        bright.stroke({width: 0.7, color: 0xfffaf0, alpha: eAlpha * 0.22});
                    }
                }
            }

            // 老化：十分钟内纸色慢慢偏暖旧，到顶后停住。只加一层极淡的 multiply 暖色，
            // 不改任何已有层的颜色 —— 所以它是「纸变旧了」，不是「滤镜变黄了」。
            if (fx.aging > 0.001) {
                const aged = Math.min(1, state.time / 600);
                const ageAlpha = 0.075 * fx.aging * aged * fx.decorAlpha;
                warm.fill({color: 0xc9a068, alpha: ageAlpha});
                warm.rect(0, 0, viewWidth, viewHeight);
            }

            // 压边：窗框的影子压到纸的毛边上。三根竖框在毛边处各压出一小块暗，
            // 纸因此是「垫在窗下」，而不是浮在窗上。位置与真正的窗框同源（同一套 drift/skew）。
            if (fx.edgeBind > 0.001) {
                const bindAlpha = 0.6 * fx.edgeBind * fx.decorAlpha * baseAlpha;
                const bTravel = ((drift * 0.1) % 1) - 0.15;
                const bFrameW = viewWidth * 1.25;
                const bLeft = -viewWidth * 0.25 + bTravel * viewWidth;
                const edgeH2 = viewHeight * 0.045;
                for (let i = 0; i <= 3; i += 1) {
                    const bx = bLeft + bFrameW * (i / 3) + skew * (viewHeight * 0.02);
                    const bw = viewWidth * 0.026 * (i === 0 || i === 3 ? 1 : 0.86);
                    // 从毛边往下渐隐的一块暗，像纸被框压出一道接触影。
                    for (let k = 0; k < 3; k += 1) {
                        const spread = 1 + k * 0.9;
                        graphics.poly([
                            bx - bw * spread, 0,
                            bx + bw * spread, 0,
                            bx + bw * spread * 0.6, edgeH2 * 1.5,
                            bx - bw * spread * 0.6, edgeH2 * 1.5,
                        ]).fill({color: 0x17130f, alpha: bindAlpha * (0.26 - k * 0.07)});
                    }
                }
            }

            // 光柱：从左上窗格斜插到右下地面，一束能看到边的光。
            // 三层由宽到窄叠加，边缘是「越靠外越淡」，中间留一点空，才像有厚度的空气。
            if (fx.beam > 0.001) {
                const bTop = viewHeight * 0.04;
                const bBot = viewHeight * 0.9;
                const topL = viewWidth * (-0.02 + skew * 0.02);
                const topR = viewWidth * (0.34 + skew * 0.02);
                const botL = viewWidth * (0.26 - skew * 0.1);
                const botR = viewWidth * (0.78 - skew * 0.1);
                const bAlpha = 0.5 * fx.beam * fx.decorAlpha * weather * (0.5 + eased * 0.5);
                // 分股：三股光，按 1/3 切；暗缝宽度由 beamSplit 决定，越往下越宽（透视）。
                // 股与股之间的位置跟窗框同源，所以调窗框条数不会让光柱错位。
                // 股数跟窗框条数一致：几根棂就切几股光（1–9），股宽自动收窄。
                const segs = Math.max(1, Math.min(9, Math.round(fx.windowLightBands)));
                const gapRatio = (segs > 1 ? 0.16 : 0) * Math.max(0, Math.min(1, fx.beamSplit));
                for (let k = 0; k < 3; k += 1) {
                    const grow = 1 + k * 0.5;
                    const midX = viewWidth * 0.5;
                    const spread = (x: number) => midX + (x - midX) * grow;
                    for (let seg = 0; seg < segs; seg += 1) {
                        const u0 = seg / segs;
                        const u1 = (seg + 1) / segs;
                        const gap = gapRatio / segs;
                        // 上端窄、下端宽：暗缝跟着透视张开。
                        const topA = topL + (topR - topL) * Math.min(1, u0 + gap);
                        const topB = topL + (topR - topL) * Math.max(0, u1 - gap);
                        const botA = botL + (botR - botL) * Math.min(1, u0 + gap * 1.9);
                        const botB = botL + (botR - botL) * Math.max(0, u1 - gap * 1.9);
                        bright.poly([
                            spread(topA), bTop,
                            spread(topB), bTop,
                            spread(botB), bBot,
                            spread(botA), bBot,
                        ]).fill({color: 0xfff0cd, alpha: bAlpha * (0.032 - k * 0.0075)});
                    }
                }
            }

            // 起句涟漪：一句开口时，最亮的光池里荡开一圈极淡的环，1.6 秒扩到 3.4 倍半径。
            const ringAge = state.time - ringStart;
            if (fx.lineRing > 0.001 && ringAge >= 0 && ringAge < 1.6 && poolCenters.length > 0) {
                let hotPool = poolCenters[0];
                for (let i = 1; i < poolCenters.length; i += 1) {
                    if (poolCenters[i].rx > hotPool.rx) hotPool = poolCenters[i];
                }
                const rt = ringAge / 1.6;
                const grow = 1 + rt * 2.4;
                const rAlpha = 0.5 * fx.lineRing * fx.decorAlpha * (1 - rt) * (1 - rt);
                bright.ellipse(hotPool.x, hotPool.y, hotPool.rx * 0.55 * grow, hotPool.ry * 0.55 * grow)
                    .stroke({width: 1.2, color: 0xfff3d8, alpha: rAlpha});
                bright.ellipse(hotPool.x, hotPool.y, hotPool.rx * 0.55 * grow * 0.86, hotPool.ry * 0.55 * grow * 0.86)
                    .stroke({width: 0.8, color: 0xffe4b8, alpha: rAlpha * 0.6});
            }

            // 镜头光晕：光池靠近中轴时，横光 + 轴上鬼影。强度按「离中轴多远」衰减，
            // 所以它不是常亮的装饰，而是镜头被直射时才有的东西。
            if (fx.flare > 0.001 && poolCenters.length > 0) {
                let hot = poolCenters[0];
                for (let i = 1; i < poolCenters.length; i += 1) {
                    if (poolCenters[i].rx > hot.rx) hot = poolCenters[i];
                }
                const axisDist = Math.abs(hot.x - viewWidth * 0.5) / (viewWidth * 0.5);
                const near = Math.max(0, 1 - axisDist * 2.2);
                if (near > 0.001) {
                    const fAlpha = 0.5 * fx.flare * fx.decorAlpha * near * near * (0.6 + eased * 0.6) * weather;
                    const axisY = hot.y;
                    // 横光：三层不同宽度叠出柔和的长条。
                    for (let k = 0; k < 3; k += 1) {
                        const hw = viewWidth * (0.16 + k * 0.16);
                        bright.fill({color: 0xfff2d4, alpha: fAlpha * (0.1 - k * 0.026)});
                        bright.rect(viewWidth * 0.5 - hw, axisY - (2.2 - k * 0.6), hw * 2, (2.2 - k * 0.6) * 2);
                    }
                    // 鬼影：沿中轴对称分布，越远越小、越偏色。
                    for (let i = 1; i <= 4; i += 1) {
                        const t = i / 5;
                        const gx = viewWidth * 0.5 + (viewWidth * 0.5 - hot.x) * t * 1.6;
                        const gy = axisY + (viewHeight * 0.5 - axisY) * t * 0.5;
                        const gr = viewWidth * (0.014 + 0.012 * (1 - t));
                        const gColor = i % 2 === 0 ? 0xbfe0ff : 0xffe0b8;
                        bright.fill({color: gColor, alpha: fAlpha * 0.18 * (1 - t * 0.6)});
                        bright.circle(gx, gy, gr);
                    }
                }
            }

            // 焦散：每片光池里几道细亮弧。用「椭圆参数方程 + 低频正弦扰动」当花纹，
            // 每段的相位随位置推进，所以弧线是会流动的，不是刚性平移。
            if (fx.caustics > 0.001) {
                for (let p = 0; p < poolCenters.length; p += 1) {
                    const pool = poolCenters[p];
                    const cAlpha = 0.05 * fx.caustics * fx.decorAlpha * weather * (0.5 + eased * 0.6);
                    for (let k = 0; k < 5; k += 1) {
                        const ring = 0.26 + k * 0.16;
                        const phase = state.time * (0.35 + k * 0.11) + k * 1.7;
                        let started = false;
                        for (let seg = 0; seg <= 26; seg += 1) {
                            const a = (seg / 26) * Math.PI * 2;
                            const wob = Math.sin(a * 3 + phase) * 0.06 + Math.sin(a * 5 - phase * 1.3) * 0.03;
                            const rr = ring + wob;
                            const x = pool.x + Math.cos(a) * pool.rx * rr;
                            const y = pool.y + Math.sin(a) * pool.ry * rr;
                            if (!started) {
                                bright.moveTo(x, y);
                                started = true;
                            } else {
                                bright.lineTo(x, y);
                            }
                        }
                        bright.stroke({width: 0.85, color: 0xfff0cf, alpha: cAlpha * (1 - k * 0.12)});
                    }
                }
            }

            // 飞蛾：绕着最亮的光池打转。轨迹是「椭圆 + 两个快频抖动」，因为真虫子不会走平滑曲线。
            if (fx.moth > 0.001 && poolCenters.length > 0) {
                let brightest = poolCenters[0];
                for (let i = 1; i < poolCenters.length; i += 1) {
                    if (poolCenters[i].rx > brightest.rx) brightest = poolCenters[i];
                }
                const orbitR = brightest.rx * 0.55;
                const orbitR2 = brightest.ry * 0.3;
                const spin = state.time * 1.35;
                const jx = Math.sin(state.time * 7.3) * orbitR * 0.13 + Math.sin(state.time * 13.7) * orbitR * 0.05;
                const jy = Math.cos(state.time * 8.9) * orbitR2 * 0.15 + Math.sin(state.time * 17.1) * orbitR2 * 0.06;
                const mx = brightest.x + Math.cos(spin) * orbitR + jx;
                const my = brightest.y + Math.sin(spin * 1.07) * orbitR2 + jy;
                // 翅膀频率 12Hz：一帧里通常是一半张开一半收着，所以直接用 sin 的极性决定宽窄。
                const flap = Math.sin(state.time * 75);
                const wingW = 2.1 + flap * 1.5;
                const mAlpha = 0.32 * fx.moth * fx.decorAlpha * weather;
                graphics.fill({color: 0x1e1a15, alpha: mAlpha});
                graphics.ellipse(mx - wingW * 0.5, my, wingW, 1.1);
                graphics.fill({color: 0x1e1a15, alpha: mAlpha});
                graphics.ellipse(mx + wingW * 0.5, my, wingW, 1.1);
                graphics.fill({color: 0x1e1a15, alpha: mAlpha * 1.2});
                graphics.circle(mx, my, 0.55);
            }

            // 窗台上的杯子：一只杯子，投一道影，杯壁透一小块光。
            // 位置固定在右侧 0.71 处（偏亮的一侧），高度贴窗台线。
            if (fx.cup > 0.001) {
                const cupX = viewWidth * 0.71;
                const sillY2 = viewHeight * 0.885;
                const cupH = viewHeight * 0.062;
                const cupW = cupH * 0.42;
                const cAlpha = 0.5 * fx.cup * fx.decorAlpha;
                // 投影：往右下拖，越远越淡（三层）。
                for (let k = 0; k < 3; k += 1) {
                    const off = cupW * (0.9 + k * 0.85);
                    graphics.ellipse(cupX + off, sillY2 + 1.5 + k * 0.6, cupW * (1.1 + k * 0.5), cupW * 0.22)
                        .fill({color: 0x1a1712, alpha: cAlpha * (0.3 - k * 0.08)});
                }
                // 杯身：上宽下窄的梯形 + 上下两道弧，靠负空间读成玻璃杯。
                graphics.poly([
                    cupX - cupW * 0.9, sillY2 - cupH,
                    cupX + cupW * 0.9, sillY2 - cupH,
                    cupX + cupW * 0.68, sillY2,
                    cupX - cupW * 0.68, sillY2,
                ]).fill({color: 0x242019, alpha: cAlpha * 0.34});
                graphics.moveTo(cupX - cupW * 0.9, sillY2 - cupH)
                    .lineTo(cupX + cupW * 0.9, sillY2 - cupH)
                    .stroke({width: 1.2, color: 0x1c1813, alpha: cAlpha * 0.5});
                graphics.moveTo(cupX - cupW * 0.68, sillY2 - cupH * 0.32)
                    .lineTo(cupX + cupW * 0.68, sillY2 - cupH * 0.32)
                    .stroke({width: 0.9, color: 0x1c1813, alpha: cAlpha * 0.32});
                // 把手：右侧一个半圆环。
                graphics.arc(cupX + cupW * 0.86, sillY2 - cupH * 0.45, cupW * 0.52, -1.15, 1.15)
                    .stroke({width: 1.3, color: 0x1c1813, alpha: cAlpha * 0.42});
                // 杯里的水：水面一条晃动的亮线 + 杯底一道亮弧。
                // 水面高度按 0.58，波动频率故意跟杯子的「静」不匹配 —— 水在动，杯子不动。
                if (fx.cupWater > 0.001) {
                    const waterY = sillY2 - cupH * 0.58;
                    const wAlpha = 0.5 * fx.cupWater * fx.decorAlpha;
                    const wobA = Math.sin(state.time * 0.9) * cupW * 0.045;
                    const wobB = Math.sin(state.time * 1.7 + 1.1) * cupW * 0.022;
                    bright.moveTo(cupX - cupW * 0.84, waterY + wobA)
                        .lineTo(cupX - cupW * 0.3, waterY + wobB)
                        .lineTo(cupX + cupW * 0.3, waterY - wobA * 0.8)
                        .lineTo(cupX + cupW * 0.84, waterY - wobB)
                        .stroke({width: 0.9, color: 0xfff2d6, alpha: wAlpha * 0.4});
                    graphics.moveTo(cupX - cupW * 0.8, waterY + cupH * 0.02)
                        .lineTo(cupX + cupW * 0.8, waterY + cupH * 0.02)
                        .stroke({width: 1.4, color: 0x2a2419, alpha: wAlpha * 0.12});
                    // 杯底被水聚起来的一道弧光。
                    bright.ellipse(cupX + wobA * 0.4, sillY2 - cupH * 0.1, cupW * 0.62, cupW * 0.16)
                        .fill({color: 0xffeec9, alpha: wAlpha * 0.2});
                }
                // 热气：杯口往上 12 缕，越高越淡、越歪、越宽。
                // 用「短线段串」而不是连续曲线：热气本来就不是一条确定的线。
                if (fx.steam > 0.001) {
                    const sAlpha = 0.5 * fx.steam * fx.decorAlpha;
                    const wisps = 12;
                    for (let w = 0; w < wisps; w += 1) {
                        const seed = Math.sin((w + 3) * 91.17) * 4375.31;
                        const sx0 = cupX + ((seed - Math.floor(seed)) - 0.5) * cupW * 1.1;
                        const rise = cupH * (1.1 + ((w * 7) % 5) * 0.16);
                        const phase = (w * 1.7) % (Math.PI * 2);
                        const wob = Math.sin(state.time * 0.7 + phase) * cupW * 0.28;
                        const prevX = sx0;
                        const prevY = sillY2 - cupH - 0.5;
                        const midX = sx0 + wob * 0.55;
                        const midY = prevY - rise * 0.55;
                        const endX = sx0 + wob;
                        const endY = prevY - rise;
                        bright.moveTo(prevX, prevY)
                            .lineTo(midX, midY)
                            .lineTo(endX, endY)
                            .stroke({width: 0.9, color: 0xfff6e6, alpha: sAlpha * 0.05});
                        bright.circle(midX, midY, 1.1).fill({color: 0xfffaf0, alpha: sAlpha * 0.045});
                        bright.circle(endX, endY, 1.6).fill({color: 0xfffaf0, alpha: sAlpha * 0.03});
                    }
                }
                // 穿过杯壁的光：台面上一小块偏亮的椭圆（焦散）。
                bright.ellipse(cupX + cupW * 1.5, sillY2 + 1, cupW * 0.9, cupW * 0.26)
                    .fill({color: 0xffeccb, alpha: cAlpha * 0.16});
            }

            // 台面积尘：一层贴在前沿上的细颗粒，光池扫过时被照亮（闪一下），时间越久越厚。

            // 台面旧划痕：三道很浅的刻痕。刻痕里没有反光，所以先压一道暗线；
            // 真正的「看得见」来自光池扫过时的高光——它顺着痕滑过去，像有人拿灯照了一下台面。
            if (fx.sillScratch > 0.001) {
                for (let i = 0; i < 3; i += 1) {
                    const sy = viewHeight * 0.885 + (0.006 + i * 0.007) * viewHeight;
                    const sx = (0.12 + i * 0.27) * viewWidth;
                    const sLen = (0.16 + i * 0.09) * viewWidth;
                    const drop = (i - 1) * 0.0022 * viewHeight;
                    dustShade.moveTo(sx, sy).lineTo(sx + sLen, sy + drop)
                        .stroke({color: 0x2a2118, width: 0.9, alpha: 0.1 * fx.sillScratch * fx.decorAlpha});
                    // 高光沿痕滑动：中段最亮，两端几乎不可见（避免看到起点/终点的硬边）。
                    const travel = (state.time * 0.055 + i * 0.33) % 1;
                    const shine = Math.max(0, 1 - Math.abs(travel - 0.5) * 2.6);
                    const shineAlpha = 0.17 * fx.sillScratch * fx.decorAlpha * shine;
                    if (shineAlpha > 0.004) {
                        const gx = sx + sLen * travel;
                        const gy = sy + drop * travel;
                        bright.circle(gx, gy, viewHeight * 0.007)
                            .fill({color: 0xfff4dc, alpha: shineAlpha * 0.45});
                        bright.rect(gx - sLen * 0.05, gy - 0.4, sLen * 0.1, 0.8)
                            .fill({color: 0xfff4dc, alpha: shineAlpha});
                    }
                }
            }

            // 落叶：一片叶子从窗口打着转落下，停在窗台上，停 7 秒后淡掉。
            const leafAge = state.time - leafStart;
            if (fx.leafFall > 0.001 && leafAge >= 0 && leafAge < 11.2) {
                const fallT = Math.min(1, leafAge / 3.4);
                const settleY = viewHeight * 0.855;
                const ly = -viewHeight * 0.05 + (settleY + viewHeight * 0.05) * fallT;
                // 落下时左右摆，越到下面越慢；停住之后只剩一点点呼吸。
                const sway = Math.sin(leafAge * 2.1) * viewWidth * 0.05 * (1 - fallT * 0.75)
                    + Math.sin(leafAge * 0.8) * viewWidth * 0.008;
                const lx = leafX * viewWidth + sway;
                const rot = leafSpin * leafAge * (1 - fallT * 0.7);
                const leafW = viewWidth * 0.019;
                const leafH = leafW * 1.9;
                const fade = leafAge > 3.4 ? Math.max(0, 1 - (leafAge - 3.4) / 7.8) : 1;
                const lAlpha = 0.34 * fx.leafFall * fx.decorAlpha * fade;
                // Graphics 没有自己的变换栈，旋转只能自己算点：椭圆取 18 个点旋过去。
                const cosR = Math.cos(rot);
                const sinR = Math.sin(rot);
                const pts: number[] = [];
                for (let k = 0; k < 18; k += 1) {
                    const a = (k / 18) * Math.PI * 2;
                    const ex = Math.cos(a) * leafW;
                    const ey = Math.sin(a) * leafH;
                    pts.push(lx + ex * cosR - ey * sinR, ly + ex * sinR + ey * cosR);
                }
                graphics.poly(pts).fill({color: 0x24201a, alpha: lAlpha});
                // 主叶脉：一条旋转后的细线。
                const mx = -leafH * sinR;
                const my = leafH * cosR;
                graphics.moveTo(lx - mx, ly - my)
                    .lineTo(lx + mx, ly + my)
                    .stroke({width: 1, color: 0x1c1813, alpha: lAlpha * 0.55});
            }

            // 窗外的雨：一组很细的斜线，速度快到只在该出现的地方留一道残影。
            // 画在 multiply 层上（雨是「外面的」，不该像光一样加亮纸面）。
            if (fx.rainOutside > 0.001) {
                const slant = 0.16;
                const rainCount = Math.max(18, Math.round(rainStreaks.length * quality));
                for (let i = 0; i < rainCount; i += 1) {
                    const r = rainStreaks[i];
                    const y = ((r.y + state.time * r.speed * 0.25) % 1);
                    const x = (r.x + y * slant) % 1;
                    const ry = y * viewHeight;
                    const rx = x * viewWidth;
                    const len = r.len * viewHeight;
                    const rAlpha = 0.16 * fx.rainOutside * fx.decorAlpha * r.alpha;
                    graphics.moveTo(rx, ry)
                        .lineTo(rx - len * slant, ry - len)
                        .stroke({width: 0.8, color: 0x2b2c2a, alpha: rAlpha});
                }
            }

            // 玻璃水汽：一层极淡的雾 + 往下滑的水珠。水珠下缘是亮的（折射焦点），上缘留一道阴影。
            if (fx.rainGlass > 0.001) {
                const haze = 0.022 * fx.rainGlass * fx.decorAlpha;
                graphics.fill({color: 0xb9c2c4, alpha: haze});
                graphics.rect(0, 0, viewWidth, viewHeight);
                const dropCount = Math.max(9, Math.round(dropList.length * quality));
                for (let i = 0; i < dropCount; i += 1) {
                    const d = dropList[i];
                    // 水滴一直往下滑，滑到下一屏重来；横向用一条慢正弦当摆动。
                    const travel = (d.y + state.time * d.fall * 0.06) % 1;
                    const dx = (d.x + Math.sin(state.time * 0.21 + d.phase) * d.wob) * viewWidth;
                    const dy = travel * viewHeight;
                    const dr = d.r * Math.min(viewWidth, viewHeight) * (1 + Math.sin(state.time * 0.6 + d.phase) * 0.08);
                    const fade = Math.min(1, Math.min(travel, 1 - travel) * 6);
                    const dAlpha = 0.5 * fx.rainGlass * fx.decorAlpha * fade;
                    bright.fill({color: 0xdff0f4, alpha: dAlpha * 0.55});
                    bright.ellipse(dx, dy, dr * 0.9, dr * 1.5);
                    bright.fill({color: 0xffffff, alpha: dAlpha * 0.5});
                    bright.circle(dx - dr * 0.2, dy + dr * 0.9, dr * 0.42);
                    graphics.fill({color: 0x2c3034, alpha: dAlpha * 0.22});
                    graphics.ellipse(dx, dy - dr * 0.4, dr * 0.85, dr * 1.1);
                }
            }

            // 有人走过：一个人影从窗前走过，把光挡掉一两秒。三份错位叠画当柔边，
            // 因为这里没有真模糊，靠叠影骗过眼睛。
            const walkAge = state.time - walkStart;
            const walkDur = 1 / walkSpeed;
            if (fx.bystander > 0.001 && walkAge >= 0 && walkAge <= walkDur) {
                const raw = walkAge / walkDur;
                // 两头淡入淡出：0.12 进、0.22 出，中间是完全挡住。
                const envW = Math.min(1, raw / 0.12) * Math.min(1, (1 - raw) / 0.22);
                const px = walkDir > 0 ? (-0.2 + raw * 1.4) : (1.2 - raw * 1.4);
                const cxw = px * viewWidth;
                const headR = viewWidth * 0.026;
                const headY = viewHeight * 0.34;
                const shoulderY = headY + headR * 2.6;
                const bodyAlpha = 0.5 * fx.bystander * fx.decorAlpha * envW * weather;
                for (let k = 0; k < 3; k += 1) {
                    const off = (k - 1) * headR * 0.5;
                    const a = bodyAlpha * (k === 1 ? 1 : 0.42);
                    graphics.fill({color: 0x1b1712, alpha: a});
                    graphics.circle(cxw + off, headY, headR);
                    graphics.fill({color: 0x1b1712, alpha: a});
                    graphics.ellipse(cxw + off, shoulderY + headR * 2.2, headR * 2.3, headR * 5.4);
                }
            }

            // 胶片划痕：一条细亮线，亮起再消失，位置带一点斜度。
            const scratchAge = state.time - scratchStart;
            if (fx.filmScratch > 0.001 && scratchAge >= 0 && scratchAge < 0.55) {
                const rise = Math.min(1, scratchAge / 0.06);
                const fade = 1 - Math.max(0, (scratchAge - 0.12) / 0.43);
                const sAlpha = 0.16 * fx.filmScratch * fx.decorAlpha * rise * fade;
                const sx = scratchX * viewWidth;
                const halfH = viewHeight * 0.55;
                bright.moveTo(sx - halfH * scratchTilt, viewHeight * 0.5 - halfH)
                    .lineTo(sx + halfH * scratchTilt, viewHeight * 0.5 + halfH)
                    .stroke({width: 1.1, color: 0xfff6e4, alpha: sAlpha});
                bright.moveTo(sx + 3 - halfH * scratchTilt, viewHeight * 0.5 - halfH)
                    .lineTo(sx + 3 + halfH * scratchTilt, viewHeight * 0.5 + halfH)
                    .stroke({width: 1.6, color: 0xffe7c2, alpha: sAlpha * 0.35});
            }

            // 二次光：对面窗户反射回来的一块，比主光小、更冷、相位相反。
            // 它不进 poolCenters —— 尘、纤维、涡流都只认主光，否则会显得满屏都是光。
            if (fx.secondLight > 0.002 && fx.decorAlpha > 0.002) {
                const sAlpha = 0.05 * fx.secondLight * fx.decorAlpha * weather;
                const scx = viewWidth * (0.68 + Math.sin(state.time * 0.043 + 2.1) * 0.12);
                const scy = viewHeight * (0.3 + Math.cos(state.time * 0.031) * 0.08);
                const breath2 = 1 + eased * 0.18 * fx.lineBreath;
                const srx = viewWidth * 0.075 * breath2;
                const sry = viewHeight * 0.2 * breath2;
                for (let k = 3; k >= 0; k -= 1) {
                    const grow = 1 + k * 0.5;
                    bright.ellipse(scx, scy, srx * grow, sry * grow).fill({
                        color: 0xd9e9ff,
                        alpha: sAlpha * (k === 0 ? 1 : 0.3 / (k + 1)),
                    });
                }
                // 反射光边缘也要有一点暖：白光穿过玻璃会偏冷，但落到暖纸上会回一点暖。
                warm.ellipse(scx, scy, srx * 1.6, sry * 1.6).fill({color: 0xffd9b0, alpha: sAlpha * 0.3});
            }
            // 记录这一帧的光池位置（残影用）。只留 1.2 秒，防止无限增长。
            poolHistory.push({t: state.time, pools: poolCenters.slice()});
            while (poolHistory.length > 2 && state.time - poolHistory[0].t > 1.2) poolHistory.shift();
            // 棂条切光：和底部那层用同一套几何，但只画本影、更淡一点 ——
            // 目的是让光池在棂条下面断掉，而不是糊过去。
            if (fx.showLightDust && fx.lightDust >= 1 && fx.dustAlpha > 0.002 && poolCenters.length > 0) {
                const wanted = Math.round(fx.lightDust);
                while (moteList.length < wanted) moteList.push(makeMote(moteList.length));
                if (moteList.length > wanted) moteList.length = wanted;
                const dtSafe = Math.max(0, Math.min(0.1, dt));
                const alphaBase = fx.dustAlpha * fx.decorAlpha;
                // 先画旧印子：进了寿命就淡出并移除。
                for (let i = specks.length - 1; i >= 0; i -= 1) {
                    const speck = specks[i];
                    const age = state.time - speck.born;
                    if (age > speck.life) {
                        specks.splice(i, 1);
                        continue;
                    }
                    const fadeIn = Math.min(1, age / 0.8);
                    const fadeOut = Math.min(1, (speck.life - age) / 1.6);
                    // 落地:先弹一下（很浅的一次上浮再落回），然后摊开、收干。
                    const bounce = age < 0.3 ? -Math.sin((age / 0.3) * Math.PI) * speck.r * 1.4 : 0;
                    const wet = Math.min(1, age / 0.85);
                    // 湿晕：刚落下时半径是最终的两倍多，很淡；0.85 秒内收回实点尺寸。
                    const wetAlpha = 0.12 * (1 - wet) * (1 - wet) * fadeOut * fx.settleWet * fx.decorAlpha;
                    if (wetAlpha > 0.002) {
                        const wetR = speck.r * (2.4 - 1.4 * wet);
                        settle.circle(speck.x, speck.y + bounce, wetR)
                            .fill({color: 0x2a241d, alpha: wetAlpha});
                    }
                    const alpha = 0.16 * fadeIn * fadeOut * (0.55 + 0.45 * wet) * fx.decorAlpha;
                    settle.circle(speck.x, speck.y + bounce, speck.r).fill({color: 0x2a241d, alpha});
                    settle.circle(speck.x + speck.r * 0.7, speck.y + bounce + speck.r * 0.5, speck.r * 0.55)
                        .fill({color: 0x2a241d, alpha: alpha * 0.6});
                }
                // 纸纤维：在每块光池里铺一层横向短痕。位置由下标哈希决定，不会每帧乱跳；
                // 只有 alpha 随时间轻微呼吸，读起来是纤维被光擦亮，而不是噪点闪烁。
                if (fx.fiberTex > 0.02 && poolCenters.length > 0) {
                    const strandAlpha = 0.05 * fx.fiberTex * fx.decorAlpha;
                    poolCenters.forEach((pool, poolIndex) => {
                        const rows = Math.max(14, Math.round(42 * quality));
                        for (let j = 0; j < rows; j += 1) {
                            const h1 = Math.sin(j * 12.9898 + poolIndex * 78.233) * 43758.5453;
                            const h2 = Math.sin(j * 39.3467 + poolIndex * 11.135) * 24634.6345;
                            const ry = ((h1 - Math.floor(h1)) - 0.5) * 2 * pool.ry;
                            const halfSpan = pool.rx * Math.sqrt(Math.max(0, 1 - (ry / pool.ry) ** 2));
                            const len = halfSpan * (0.14 + 0.22 * (h2 - Math.floor(h2)));
                            const rxx = (h1 - Math.floor(h1)) - 0.5;
                            const cx0 = pool.x + rxx * halfSpan * 1.4;
                            const y0 = pool.y + ry;
                            const breathe = 0.72 + 0.28 * Math.sin(state.time * 0.55 + j * 0.7);
                            fiber.rect(cx0 - len, y0, len * 2, 0.9)
                                .fill({color: 0xfff0d8, alpha: strandAlpha * breathe * (1 + beamFactorAt(cx0, y0) * 1.5)});
                        }
                    });
                }
                for (const mote of moteList) {
                    // 向上飘，飘出顶就从底下重来；横向是两条不同频率的正弦，不会看出周期。
                    mote.y -= mote.lift * dtSafe * (0.6 + eased * 0.8) * (1 - calm * 0.6);
                    if (mote.y < -0.05) {
                        mote.y = 1.05;
                        mote.x = Math.random();
                        mote.sx = Number.NaN;
                        mote.sy = Number.NaN;
                    }
                    // 落到画面下缘的尘，有一小部分会在纸上留下印子，然后自己散掉。
                    if (mote.y > 0.995 && Math.random() < fx.settleChance * 0.6) {
                        mote.y = 1.05;
                        mote.x = Math.random();
                        if (specks.length >= MAX_SPECKS) specks.shift();
                        specks.push({
                            x: mote.x * viewWidth + (Math.random() - 0.5) * 12,
                            y: viewHeight * (0.86 + Math.random() * 0.1),
                            r: 0.8 + Math.random() * 1.4,
                            born: state.time,
                            life: 5 + Math.random() * 5,
                        });
                    }
                    // 涡流：绕着最近光心的一段切向速度，尘会打旋而不是只上下飘。
                    // 切向速度在光心处为 0、在池边最大（刚体旋转的反向），所以中间不打架。
                    if (fx.eddy > 0.002 && poolCenters.length > 0) {
                        let nearest = poolCenters[0];
                        let best = Number.POSITIVE_INFINITY;
                        for (const pool of poolCenters) {
                            const ddx = mote.x * viewWidth - pool.x;
                            const ddy = mote.y * viewHeight - pool.y;
                            const dd = ddx * ddx + ddy * ddy;
                            if (dd < best) { best = dd; nearest = pool; }
                        }
                        const ex = mote.x * viewWidth - nearest.x;
                        const ey = mote.y * viewHeight - nearest.y;
                        const er = Math.hypot(ex, ey);
                        if (er > 1 && er < nearest.rx * 1.6) {
                            const falloff = Math.min(1, er / (nearest.rx * 0.9));
                            const swirl = fx.eddy * 14 * falloff * dtSafe * (1 - calm * 0.7);
                            mote.x += (-ey / er) * swirl / viewWidth;
                            mote.y += (ex / er) * swirl / viewHeight;
                        }
                    }
                    // 气流：位置上的低频扰动，让尘在光里被推着走而不是各走各的。
                    const air = fx.airWarp * 10;
                    const px = mote.x * viewWidth
                        + Math.sin(state.time * 0.31 + mote.phase) * mote.sway
                        + Math.sin(state.time * 0.11 + mote.phase * 2.3) * mote.sway * 0.5
                        + Math.sin(state.time * 0.5 + mote.y * 9.1) * air;
                    const py = mote.y * viewHeight + Math.cos(state.time * 0.44 + mote.x * 7.7) * air * 0.55;
                    // 只有落在光池里的尘才看得见：用最近的一个光池算高斯衰减。
                    let lit = 0;
                    for (const pool of poolCenters) {
                        const dx = (px - pool.x) / pool.rx;
                        const dy = (py - pool.y) / pool.ry;
                        const d2 = dx * dx + dy * dy;
                        if (d2 < 2.6) lit = Math.max(lit, Math.exp(-d2 * 1.7));
                    }
                    // 柱中尘：先看这颗尘是否落在光柱的梯形里（按 y 线性插值左右边界），
                    // 落在里面就给一段额外的亮度，越靠柱心越强。光柱因此有体积。
                    if (fx.beamDust > 0.002 && fx.beam > 0.002) {
                        const t = Math.max(0, Math.min(1, (py - viewHeight * 0.04) / (viewHeight * 0.86)));
                        const leftX = viewWidth * (-0.02 + (0.26 + 0.02) * t);
                        const rightX = viewWidth * (0.34 + (0.78 - 0.34) * t);
                        if (px > leftX && px < rightX) {
                            const mid = (leftX + rightX) * 0.5;
                            const halfSpan = (rightX - leftX) * 0.5;
                            const core = 1 - Math.abs(px - mid) / Math.max(1, halfSpan);
                            // 暗缝里的尘不该被照亮：按股的位置判断，缝宽与光柱一致（下宽上窄）。
                            const u = (px - leftX) / Math.max(1, rightX - leftX);
                            const segs2 = Math.max(1, Math.min(9, Math.round(fx.windowLightBands)));
                            const gapRatio2 = (segs2 > 1 ? 0.16 : 0) * Math.max(0, Math.min(1, fx.beamSplit));
                            let inGap = false;
                            for (let edgeIndex = 1; edgeIndex < segs2; edgeIndex += 1) {
                                if (Math.abs(u - edgeIndex / segs2) < gapRatio2 / (segs2 * 2)) inGap = true;
                            }
                            if (!inGap) {
                                lit = Math.min(1.6, lit + core * fx.beamDust * fx.beam * 1.5);
                            }
                        }
                    }
                    if (lit < 0.06) continue;
                    const flicker = 0.75 + 0.25 * Math.sin(state.time * (1.1 + mote.r * 0.4) + mote.phase * 3.1);
                    // 拖影：从上一帧位置连到当前位置。距离超过 40px 说明刚重生/重置，直接丢掉。
                    if (fx.moteStreak > 0.002 && Number.isFinite(mote.sx)) {
                        const dxm = px - mote.sx;
                        const dym = py - mote.sy;
                        const dist = Math.hypot(dxm, dym);
                        if (dist < 40 && dist > 0.4) {
                            motes.moveTo(mote.sx, mote.sy).lineTo(px, py).stroke({
                                width: Math.max(0.6, mote.r * 0.85),
                                color: 0xfff0d2,
                                alpha: alphaBase * lit * 0.10 * fx.moteStreak * flicker,
                            });
                        }
                    }
                    mote.sx = px;
                    mote.sy = py;
                    // 挡光：光从左上来，影子落在右下；离光池越亮的地方，影子越清楚。
                    // 只有大一点的尘才有影，碎末的影会变成噪点。
                    if (fx.dustOcclude > 0.002 && mote.r > 1.5) {
                        const off = 3.5 + mote.r * 2.6;
                        const shadeAlpha = fx.dustOcclude * lit * fx.decorAlpha * 0.14 * flicker;
                        dustShade.ellipse(px + off, py + off * 0.62, mote.r * 1.5, mote.r * 0.95)
                            .fill({color: 0x1d1915, alpha: shadeAlpha});
                    }
                    motes.circle(px, py, mote.r).fill({color: 0xfff0d2, alpha: alphaBase * lit * flicker});
                }
            }
            // 自适应质量：把本层耗时做成 EMA，超过 7ms 就降档，低于 4ms 慢慢回到满档。
            const cost = performance.now() - costStart;
            costEma += (cost - costEma) * 0.06;
            if (costEma > 7) quality = Math.max(0.45, quality - 0.012);
            else if (costEma < 4) quality = Math.min(1, quality + 0.004);
        },
        resize: (nextWidth, nextHeight) => {
            viewWidth = nextWidth;
            viewHeight = nextHeight;
        },
        destroy: () => {
            fiber.destroy();
            settle.destroy();
            warm.destroy();
            bright.destroy();
            motes.destroy();
            graphics.destroy();
            container.destroy();
        },
    };
};
