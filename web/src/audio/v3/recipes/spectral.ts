/**
 * V3 频段族（spectral）：17-24、38、39 共 10 条。
 *
 * 这十条只靠「频带怎么移动、哪一层先留下」区分，不是 gain 曲线换皮：
 * - 17/18 是两种完全不同的扫法：17 两个 deck 互补对称（A 低通下沉、B 高通抬升再落回），
 *   18 六轨各自错峰、每轨不同起点与不同截止点，还带逐轨 click 标记。
 * - 19/20/38/39 是四种「带宽 / 介质」听感：电话带、水下、电台调谐、黑胶面。
 * - 21/22 换低频：21 靠 kick 侧链泵，22 靠 synth sub-drop 落点。
 * - 23/24 是相反结构：23 只留低频先行，24 只留空气先行。
 *
 * 时间：多数手法按各自的设计小节数归一化到当前窗口（ctx.bars 变化时形状同比缩放）；
 *      19 电话带 / 38 电台 / 39 黑胶按真实 barSec 逐格（或每 2 小节一段）步进，
 *      窗口变长是多换几次频点/多铺几段噪声，不是把一次扫频拖慢。
 * 收尾：A 一律 stop('a', durationSec)；B 被碰过的参数在 durationSec 回到 helpers 默认值
 *      （gain 1 / hp 20 / lp 20k / pan 0 / echo 0 / reverb 0 / width 1）。
 *      速率只出现在 A 上，B 的 rate 永远保持 1。
 */

import type { SixStem, V3BuildContext, V3DeckId, V3Param, V3Point, V3Recipe } from '../types';
import { ALL_STEMS, builder, defaultFor, type PlanBuilder } from './helpers';

interface BarGrid {
  /** 设计小节数 → 当前窗口秒数 */
  at: (barsFromStart: number) => number;
  D: number;
}

/** 把「第几小节」映射到当前窗口；ctx.bars 变时形状整体拉伸，不改相对位置。 */
function grid(ctx: V3BuildContext, designBars: number): BarGrid {
  const D = ctx.durationSec;
  const at = (barsFromStart: number): number =>
    Math.max(0, Math.min(D, (barsFromStart / designBars) * D));
  return { at, D };
}

/** 同一组声部写同一条自动化（六轨滤波、整组收尾用）。 */
function sweep(
  p: PlanBuilder,
  deck: V3DeckId,
  stems: readonly SixStem[],
  param: V3Param,
  points: readonly V3Point[],
): void {
  for (const stem of stems) p.points(deck, stem, param, points);
}

/** 5 ms 线性落 0；from 传当前值，避免把已经压低的声部又拉回 1 造成跳变。 */
function slam(
  p: PlanBuilder,
  deck: V3DeckId,
  stems: readonly SixStem[],
  when: number,
  from = 1,
): void {
  for (const stem of stems) {
    p.points(deck, stem, 'gain', [
      { t: Math.max(0, when - 0.005), v: from },
      { t: when, v: 0 },
    ]);
  }
}

/** B 收尾：把用过的参数在 durationSec 拉回默认，保证交接完成时是干声。 */
function sealB(
  p: PlanBuilder,
  ctx: V3BuildContext,
  stems: readonly SixStem[],
  params: readonly V3Param[],
): void {
  for (const stem of stems) {
    for (const param of params) p.set('b', stem, param, ctx.durationSec, defaultFor(param));
  }
}

/**
 * 17 互补滤波：A 低通 20k→750，B 高通 20→1.4k 再落回 20。
 * 两个 deck 像一块对开的滤波器：中段只剩「A 的低」和「B 的高」，中间挖空，
 * 最后 B 把高通放下来、A 退场。4 小节对称，B 的宽度同时从 0.3 开到 1。
 */
const filterSweep: V3Recipe = {
  id: 'filter-sweep',
  name: '互补滤波',
  family: 'spectral',
  blurb: 'A 低通一路收到 750 Hz，B 高通先抬到 1.4k 再落回，两个 deck 拼成一块对开的滤波器。',
  styles: ['house', 'techno'],
  bpm: ['same', 'close', 'half'],
  energy: [0.45, 0.9],
  vocal: [0, 0.55],
  bars: [4, 8, 12],
  signature: [
    'two-deck-complementary-sweep',
    'a-lowpass-20k-to-750',
    'b-highpass-20-to-1k4-and-back',
    'symmetric-window-sweep',
    'b-width-bloom-0p3-to-1',
  ],
  build(ctx) {
    const { at, D } = grid(ctx, 4);
    const p = builder(ctx, 'filter-sweep', 'spectral', ctx.bars);

    // A：低通下沉，高通轻微抬起，把低频也修薄；中后段保持，最后 3/4 小节退场。
    sweep(p, 'a', ALL_STEMS, 'lp', [
      { t: at(0), v: 20_000, curve: 'exp' },
      { t: at(2.7), v: 750 },
    ]);
    sweep(p, 'a', ALL_STEMS, 'hp', [
      { t: at(0), v: 20, curve: 'exp' },
      { t: at(2.6), v: 110 },
    ]);
    sweep(p, 'a', ALL_STEMS, 'gain', [
      { t: at(0), v: 1 },
      { t: at(3.0), v: 1 },
      { t: at(3.75), v: 0 },
    ]);
    p.points('a', 'vocals', 'pan', [
      { t: at(0), v: 0 },
      { t: at(2.8), v: -0.28 },
    ]);
    p.points('a', 'vocals', 'echo', [
      { t: at(0), v: 0 },
      { t: at(1.2), v: 0.12 },
      { t: at(3.0), v: 0 },
    ]);

    // B：高通抬到 1.4k（只留高频），中段撑住，末段落回 20 Hz 全开。
    sweep(p, 'b', ALL_STEMS, 'hp', [
      { t: at(0), v: 20, curve: 'exp' },
      { t: at(2.3), v: 1400 },
      { t: at(2.9), v: 1400 },
      { t: at(3.6), v: 20 },
      { t: D, v: 20 },
    ]);
    sweep(p, 'b', ALL_STEMS, 'gain', [
      { t: at(0), v: 0.42 },
      { t: at(1.5), v: 0.62 },
      { t: at(2.3), v: 0.82 },
      { t: at(3.4), v: 1 },
      { t: D, v: 1 },
    ]);
    sweep(p, 'b', ['vocals', 'other'], 'echo', [
      { t: at(1.2), v: 0.22 },
      { t: at(3.2), v: 0 },
      { t: D, v: 0 },
    ]);
    sweep(p, 'b', ['vocals', 'other'], 'reverb', [
      { t: at(1.2), v: 0.3 },
      { t: at(3.5), v: 0 },
      { t: D, v: 0 },
    ]);
    p.points('b', 'vocals', 'pan', [
      { t: at(0), v: 0.12 },
      { t: at(3.2), v: 0 },
      { t: D, v: 0 },
    ]);
    p.points('b', '*', 'width', [
      { t: at(0), v: 0.3 },
      { t: at(3.4), v: 1 },
      { t: D, v: 1 },
    ]);

    p.synth(at(2.5), Math.max(0.05, at(3.2) - at(2.5)), 'sweep', {
      gain: 0.13,
      fromHz: 3800,
      toHz: 500,
      pan: -0.25,
    });
    p.synth(at(3.4), 0.05, 'click', { gain: 0.09, pan: 0.2 });

    p.stop('a', D);
    sealB(p, ctx, ALL_STEMS, ['gain', 'hp']);
    sealB(p, ctx, ['vocals', 'other'], ['echo', 'reverb']);
    sealB(p, ctx, ['vocals'], ['pan']);
    return p.finish(
      'A 的低通与 B 的高通朝相反方向扫，中段频带被挖空，B 再落回全频接管，像一块对开的滤波器。',
      [
        'two-deck-complementary-sweep',
        'a-lowpass-20k-to-750',
        'b-highpass-20-to-1k4-and-back',
        'symmetric-window-sweep',
        'b-width-bloom-0p3-to-1',
      ],
    );
  },
};

/**
 * 18 分轨滤波：六轨各自在不同半小节点开始扫，A 每轨截止点不同；
 * B 六轨错峰反扫（高通抬起再落回）。逐轨 click + pan 左右标记，
 * 听感是「六条线依次被抽走」，不是 17 的两块滤波器对开。
 */
const lpFloor: Record<SixStem, number> = {
  drums: 2400,
  bass: 360,
  other: 950,
  vocals: 1400,
  guitar: 1100,
  piano: 760,
};
const hpPeak: Record<SixStem, number> = {
  drums: 700,
  bass: 2600,
  other: 1300,
  vocals: 1700,
  guitar: 1000,
  piano: 600,
};

const perStemSweep: V3Recipe = {
  id: 'per-stem-sweep',
  name: '分轨滤波',
  family: 'spectral',
  blurb: '六轨按半小节错峰各自下沉，B 六轨再按相反相位把高通抬起、逐轨 click 标记。',
  styles: ['techno', 'ambient'],
  bpm: ['same', 'close'],
  energy: [0.35, 0.8],
  vocal: [0, 0.4],
  bars: [4, 8, 12],
  signature: [
    'six-stem-staggered-lowpass',
    'per-stem-different-start-and-floor',
    'b-six-stem-reverse-highpass',
    'per-stem-pan-zigzag',
    'six-click-radar-markers',
  ],
  build(ctx) {
    const { at, D } = grid(ctx, 4);
    const p = builder(ctx, 'per-stem-sweep', 'spectral', ctx.bars);

    ALL_STEMS.forEach((stem, i) => {
      const flip = i % 2 === 0 ? 1 : -1;
      const aStart = at(i * 0.42);
      const aEnd = at(i * 0.42 + 1.35);

      // A：每轨自己的起点与截止点，错峰下沉。
      p.points('a', stem, 'lp', [
        { t: aStart, v: 20_000, curve: 'exp' },
        { t: aEnd, v: lpFloor[stem] },
      ]);
      p.points('a', stem, 'pan', [
        { t: aStart, v: flip * 0.32 },
        { t: at(3.7), v: 0 },
      ]);
      slam(p, 'a', [stem], Math.min(at(3.85), aEnd + at(0.3)));

      // B：反相位错峰，高通先抬到各轨峰值，再统一落回 20 Hz。
      const bStart = at(1.1 + i * 0.3);
      const bPeak = at(1.1 + i * 0.3 + 0.7);
      p.points('b', stem, 'hp', [
        { t: bStart, v: 20, curve: 'exp' },
        { t: bPeak, v: hpPeak[stem] },
        { t: at(3.55), v: 20 },
        { t: D, v: 20 },
      ]);
      p.points('b', stem, 'gain', [
        { t: at(0), v: 0.5 },
        { t: at(2.6), v: 0.85 },
        { t: at(3.5), v: 1 },
        { t: D, v: 1 },
      ]);
      p.points('b', stem, 'pan', [
        { t: at(0), v: flip * -0.28 },
        { t: at(3.5), v: 0 },
        { t: D, v: 0 },
      ]);

      p.synth(bPeak, 0.06, 'click', { gain: 0.05, pan: flip * 0.5 });
    });

    sweep(p, 'b', ['other'], 'echo', [
      { t: at(2.2), v: 0.18 },
      { t: at(3.6), v: 0 },
      { t: D, v: 0 },
    ]);
    sweep(p, 'b', ['vocals'], 'reverb', [
      { t: at(2.2), v: 0.22 },
      { t: at(3.6), v: 0 },
      { t: D, v: 0 },
    ]);
    p.points('b', '*', 'width', [
      { t: at(0), v: 0.55 },
      { t: at(3.4), v: 1 },
      { t: D, v: 1 },
    ]);

    p.stop('a', D);
    sealB(p, ctx, ALL_STEMS, ['gain', 'hp', 'pan']);
    sealB(p, ctx, ['other'], ['echo']);
    sealB(p, ctx, ['vocals'], ['reverb']);
    return p.finish(
      '六轨在半小节网格上依次被低通抽走、又依次以高通反扫回来，逐轨 click 把「第几条线」标出来。',
      [
        'six-stem-staggered-lowpass',
        'per-stem-different-start-and-floor',
        'b-six-stem-reverse-highpass',
        'per-stem-pan-zigzag',
        'six-click-radar-markers',
      ],
    );
  },
};

/**
 * 19 电话带：A 收成 300–3k 的带通、宽度压到 0.15（近单声道），
 * 底噪用 static 垫出「线路」感；B 保持全频，只做一点空间收尾。
 */
const telephoneBand: V3Recipe = {
  id: 'telephone-band',
  name: '电话带',
  family: 'spectral',
  blurb: 'A 在 1 小节内收成电话带，之后每小节跳一格换频，B 全频直接接管。',
  styles: ['pop', 'hiphop'],
  bpm: ['same', 'close', 'half'],
  energy: [0.4, 0.85],
  vocal: [0.3, 1],
  bars: [2, 4, 8],
  signature: [
    'a-bandpass-300-to-3k',
    'bar-quantized-band-steps',
    'a-width-collapse-to-0p15',
    'b-full-band-no-filter',
    'two-bar-static-tiles',
  ],
  build(ctx) {
    const D = ctx.durationSec;
    const bar = ctx.barSec;
    const barCount = Math.max(2, Math.round(ctx.bars));
    const atBar = (i: number): number => Math.max(0, Math.min(D, i * bar));
    const p = builder(ctx, 'telephone-band', 'spectral', ctx.bars);

    // 起手全开，1 小节内收成电话带；之后每小节跳一格（curve hold），
    // 长窗口是多换几次频点，而不是把同一次收窄拖成一条慢扫。
    const ladder = [
      { hp: 330, lp: 3100 },
      { hp: 250, lp: 2600 },
      { hp: 420, lp: 3600 },
      { hp: 300, lp: 2200 },
    ];
    const collapse = Math.min(D, 0.85 * bar);
    const hpPts: V3Point[] = [
      { t: 0, v: 20, curve: 'exp' },
      { t: collapse, v: ladder[0].hp },
    ];
    const lpPts: V3Point[] = [
      { t: 0, v: 20_000, curve: 'exp' },
      { t: collapse, v: ladder[0].lp },
    ];
    for (let i = 1; i < barCount; i += 1) {
      const step = ladder[i % ladder.length];
      hpPts.push({ t: atBar(i), v: step.hp, curve: 'hold' });
      lpPts.push({ t: atBar(i), v: step.lp, curve: 'hold' });
    }
    sweep(p, 'a', ALL_STEMS, 'hp', hpPts);
    sweep(p, 'a', ALL_STEMS, 'lp', lpPts);
    p.points('a', '*', 'width', [
      { t: 0, v: 1 },
      { t: collapse, v: 0.15 },
    ]);
    p.points('a', 'vocals', 'pan', [
      { t: 0, v: 0 },
      { t: D * 0.3, v: 0.18 },
    ]);
    p.points('a', 'vocals', 'echo', [
      { t: D * 0.3, v: 0.12 },
      { t: D * 0.7, v: 0 },
    ]);
    sweep(p, 'a', ALL_STEMS, 'gain', [
      { t: 0, v: 1 },
      { t: D * 0.9, v: 1 },
      { t: D * 0.97, v: 0 },
    ]);

    // B 全频：0.5 起手，65% 窗口前已经满，不等到最后才响。
    sweep(p, 'b', ALL_STEMS, 'gain', [
      { t: 0, v: 0.5 },
      { t: D * 0.35, v: 0.72 },
      { t: D * 0.65, v: 1 },
      { t: D, v: 1 },
    ]);
    sweep(p, 'b', ['vocals', 'other'], 'echo', [
      { t: D * 0.35, v: 0.26 },
      { t: D * 0.9, v: 0 },
      { t: D, v: 0 },
    ]);
    sweep(p, 'b', ['vocals', 'other'], 'reverb', [
      { t: D * 0.35, v: 0.22 },
      { t: D * 0.9, v: 0 },
      { t: D, v: 0 },
    ]);
    p.points('b', 'vocals', 'pan', [
      { t: 0, v: -0.15 },
      { t: D * 0.75, v: 0 },
      { t: D, v: 0 },
    ]);
    p.points('b', '*', 'width', [
      { t: 0, v: 0.72 },
      { t: D * 0.8, v: 1 },
      { t: D, v: 1 },
    ]);

    // 线路底噪每 2 小节一段，随窗口铺满整条桥。
    for (let i = 0; i < barCount; i += 2) {
      const t0 = atBar(i);
      const dur = Math.min(2 * bar, D - t0);
      if (dur < 0.05) continue;
      p.synth(t0, dur, 'static', {
        gain: 0.05 - (i / barCount) * 0.02,
        pan: i % 4 === 0 ? -0.2 : 0.25,
      });
    }
    p.synth(D * 0.75, 0.05, 'click', { gain: 0.08 });

    p.stop('a', D);
    sealB(p, ctx, ALL_STEMS, ['gain']);
    sealB(p, ctx, ['vocals', 'other'], ['echo', 'reverb']);
    sealB(p, ctx, ['vocals'], ['pan']);
    return p.finish(
      'A 被收进 300–3k 的电话带并压成近单声道，之后每小节跳一格换频；B 以全频直接压过来，靠带宽落差完成换身。',
      [
        'a-bandpass-300-to-3k',
        'bar-quantized-band-steps',
        'a-width-collapse-to-0p15',
        'b-full-band-no-filter',
        'two-bar-static-tiles',
      ],
    );
  },
};

/**
 * 20 水下：A 低通 820 + 混响 0.62 + 回声 0.3，宽度收窄、声像缓慢下沉；
 * B 不带滤波、干声直入，只把空间参数在收尾前归零。
 */
const underwater: V3Recipe = {
  id: 'underwater',
  name: '水下',
  family: 'spectral',
  blurb: 'A 沉进 820 Hz 的低通与 0.62 混响里，B 以干声浮出水面。',
  styles: ['ambient', 'pop'],
  bpm: ['same', 'close', 'far'],
  energy: [0.15, 0.55],
  vocal: [0, 0.7],
  bars: [4, 8, 12],
  signature: [
    'a-lowpass-820-underwater',
    'a-reverb-0p62-and-echo-0p3',
    'a-pan-sinks-minus-0p18',
    'b-dry-unfiltered-entry',
    'pressure-sweep-1k4-to-320',
  ],
  build(ctx) {
    const { at, D } = grid(ctx, 4);
    const p = builder(ctx, 'underwater', 'spectral', ctx.bars);

    sweep(p, 'a', ALL_STEMS, 'lp', [
      { t: at(0), v: 20_000, curve: 'exp' },
      { t: at(1.4), v: 820 },
      { t: at(2.9), v: 820 },
    ]);
    sweep(p, 'a', ALL_STEMS, 'hp', [
      { t: at(0), v: 20, curve: 'exp' },
      { t: at(1.4), v: 65 },
    ]);
    sweep(p, 'a', ALL_STEMS, 'reverb', [
      { t: at(0), v: 0 },
      { t: at(1.4), v: 0.62 },
    ]);
    sweep(p, 'a', ALL_STEMS, 'echo', [
      { t: at(0), v: 0 },
      { t: at(1.4), v: 0.3 },
    ]);
    sweep(p, 'a', ALL_STEMS, 'gain', [
      { t: at(0), v: 1 },
      { t: at(2.9), v: 0.95 },
      { t: at(3.8), v: 0 },
    ]);
    sweep(p, 'a', ['vocals', 'other'], 'pan', [
      { t: at(0), v: 0 },
      { t: at(2.6), v: -0.18 },
    ]);
    p.points('a', '*', 'width', [
      { t: at(0), v: 1 },
      { t: at(1.6), v: 0.6 },
      { t: at(2.9), v: 0.6 },
    ]);

    // B 干声直入：不碰 hp/lp，只做空间参数并在收尾前全部归零。
    sweep(p, 'b', ALL_STEMS, 'gain', [
      { t: at(0), v: 0 },
      { t: at(2.0), v: 0 },
      { t: at(3.1), v: 1 },
      { t: D, v: 1 },
    ]);
    sweep(p, 'b', ['vocals', 'other'], 'reverb', [
      { t: at(2.0), v: 0.28 },
      { t: at(3.4), v: 0 },
      { t: D, v: 0 },
    ]);
    sweep(p, 'b', ['vocals', 'other'], 'echo', [
      { t: at(2.0), v: 0.18 },
      { t: at(3.2), v: 0 },
      { t: D, v: 0 },
    ]);
    p.points('b', 'vocals', 'pan', [
      { t: at(2.0), v: 0.22 },
      { t: at(3.3), v: 0 },
      { t: D, v: 0 },
    ]);
    p.points('b', '*', 'width', [
      { t: at(2.0), v: 0.8 },
      { t: at(3.4), v: 1 },
      { t: D, v: 1 },
    ]);

    p.synth(at(0), Math.max(0.05, at(1.6)), 'sweep', {
      gain: 0.09,
      fromHz: 1400,
      toHz: 320,
      pan: -0.3,
    });
    p.synth(at(2.0), 0.05, 'click', { gain: 0.1 });

    p.stop('a', D);
    sealB(p, ctx, ALL_STEMS, ['gain']);
    sealB(p, ctx, ['vocals', 'other'], ['reverb', 'echo']);
    sealB(p, ctx, ['vocals'], ['pan']);
    return p.finish(
      'A 被 820 Hz 低通与 0.62 混响压到水下，B 不带任何滤波以干声浮上来，靠「湿/干」落差换身。',
      [
        'a-lowpass-820-underwater',
        'a-reverb-0p62-and-echo-0p3',
        'a-pan-sinks-minus-0p18',
        'b-dry-unfiltered-entry',
        'pressure-sweep-1k4-to-320',
      ],
    );
  },
};

/**
 * 21 低频换手：A bass 在第 1 小节下拍断，B bass 晚整整一小节才进；
 * B bass 从进入起按每拍 kick 做 0.36 的 gain 泵（侧链感），中间留一小节无低频。
 */
const bassSwap: V3Recipe = {
  id: 'bass-swap',
  name: '低频换手',
  family: 'spectral',
  blurb: 'A 的 bass 先断、B 的 bass 晚一小节进，B 从落点起每拍被 kick 泵一下。',
  styles: ['house', 'techno'],
  bpm: ['same', 'close'],
  energy: [0.55, 0.95],
  vocal: [0, 0.3],
  bars: [4, 8, 12],
  signature: [
    'a-bass-cut-then-one-bar-gap',
    'b-bass-enters-one-bar-late',
    'kick-sidechain-pump-on-b-bass',
    'sub-gap-one-bar',
    'b-other-highpass-opens',
  ],
  build(ctx) {
    const { at, D } = grid(ctx, 4);
    const p = builder(ctx, 'bass-swap', 'spectral', ctx.bars);
    const cutAt = at(1.0);
    const bassIn = at(2.0);

    // A：bass 在第 1 小节下拍断，断之前先暗下去；其余声部错峰退。
    p.points('a', 'bass', 'lp', [
      { t: at(0.55), v: 20_000, curve: 'exp' },
      { t: cutAt, v: 420 },
    ]);
    slam(p, 'a', ['bass'], cutAt);
    p.points('a', 'drums', 'gain', [
      { t: at(0), v: 1 },
      { t: at(2.6), v: 1 },
      { t: at(3.4), v: 0 },
    ]);
    (['other', 'piano', 'guitar'] as const).forEach((stem, i) => {
      p.points('a', stem, 'gain', [
        { t: at(0), v: 1 },
        { t: at(1.6 + i * 0.15), v: 1 },
        { t: at(2.6 + i * 0.15), v: 0 },
      ]);
      p.points('a', stem, 'hp', [
        { t: at(0), v: 20, curve: 'exp' },
        { t: at(2.8), v: 260 },
      ]);
    });
    p.points('a', 'vocals', 'gain', [
      { t: at(0), v: 1 },
      { t: at(2.0), v: 1 },
      { t: at(3.0), v: 0 },
    ]);
    p.points('a', 'vocals', 'echo', [
      { t: at(0), v: 0 },
      { t: at(1.8), v: 0.2 },
      { t: at(3.0), v: 0 },
    ]);
    p.points('a', '*', 'width', [
      { t: at(0), v: 1 },
      { t: at(3.0), v: 0.7 },
    ]);

    // B：鼓先垫半小节，bass 晚一小节进；bass 每次 kick 落点泵到 0.36。
    p.points('b', 'drums', 'gain', [
      { t: at(0), v: 0 },
      { t: at(0.5), v: 0 },
      { t: at(0.62), v: 1 },
      { t: D, v: 1 },
    ]);
    p.points('b', 'bass', 'gain', [
      { t: bassIn - 0.02, v: 0 },
      { t: bassIn, v: 0.36 },
      { t: bassIn + ctx.beatSec * 0.55, v: 1 },
    ]);
    for (let t = bassIn + ctx.beatSec; t < D - ctx.beatSec * 0.6; t += ctx.beatSec) {
      p.points('b', 'bass', 'gain', [
        { t, v: 0.36 },
        { t: t + ctx.beatSec * 0.55, v: 1 },
      ]);
    }
    (['other', 'piano', 'guitar'] as const).forEach((stem) => {
      p.points('b', stem, 'gain', [
        { t: at(0), v: 0 },
        { t: at(1.5), v: 0 },
        { t: at(2.2), v: 1 },
        { t: D, v: 1 },
      ]);
    });
    p.points('b', 'vocals', 'gain', [
      { t: at(0), v: 0 },
      { t: at(2.5), v: 0 },
      { t: at(3.0), v: 0.9 },
      { t: D, v: 1 },
    ]);
    p.points('b', 'other', 'hp', [
      { t: at(0), v: 240, curve: 'exp' },
      { t: at(2.0), v: 20 },
      { t: D, v: 20 },
    ]);
    sweep(p, 'b', ['vocals', 'other'], 'echo', [
      { t: at(1.2), v: 0.16 },
      { t: at(3.4), v: 0 },
      { t: D, v: 0 },
    ]);
    sweep(p, 'b', ['vocals', 'other'], 'reverb', [
      { t: at(1.2), v: 0.15 },
      { t: at(3.3), v: 0 },
      { t: D, v: 0 },
    ]);
    p.points('b', 'other', 'pan', [
      { t: at(1.5), v: -0.25 },
      { t: at(3.2), v: 0 },
      { t: D, v: 0 },
    ]);
    p.points('b', '*', 'width', [
      { t: at(0), v: 0.75 },
      { t: at(3.4), v: 1 },
      { t: D, v: 1 },
    ]);

    p.synth(cutAt, 0.3, 'impact', { gain: 0.22 });
    p.synth(bassIn, 0.05, 'click', { gain: 0.12 });

    p.stop('a', D);
    sealB(p, ctx, ALL_STEMS, ['gain']);
    sealB(p, ctx, ['other'], ['hp']);
    sealB(p, ctx, ['vocals', 'other'], ['echo', 'reverb']);
    sealB(p, ctx, ['other'], ['pan']);
    return p.finish(
      'A 的 bass 在下拍断掉、空一小节，B 的 bass 晚一小节进并立刻被 kick 侧链泵住，低频像换了一只手。',
      [
        'a-bass-cut-then-one-bar-gap',
        'b-bass-enters-one-bar-late',
        'kick-sidechain-pump-on-b-bass',
        'sub-gap-one-bar',
        'b-other-highpass-opens',
      ],
    );
  },
};

/**
 * 22 超低落：A bass 提前 1 拍断，空 1 拍后 40 Hz 合成 sub-drop 与 impact 同时落地，
 * B bass 在落点后 1/8 进，B 其余声部同拍全开。
 */
const subDrop: V3Recipe = {
  id: 'sub-drop',
  name: '超低落',
  family: 'spectral',
  blurb: 'A bass 提前一拍让位，40 Hz 合成 sub 与 impact 落在下拍，B 随后全开。',
  styles: ['trap', 'dnb'],
  bpm: ['same', 'half', 'double'],
  energy: [0.6, 1],
  vocal: [0, 0.4],
  bars: [3, 4],
  signature: [
    'a-bass-cut-one-beat-early',
    'synth-sub-drop-55-to-30hz',
    'impact-stacked-on-drop',
    'b-bass-1-8-after-drop',
    'one-beat-pre-drop-hole',
  ],
  build(ctx) {
    const { at, D } = grid(ctx, 3);
    const p = builder(ctx, 'sub-drop', 'spectral', ctx.bars);
    const drop = at(2.0);
    const pre = drop - ctx.beatSec;

    p.points('a', 'bass', 'lp', [
      { t: at(1.3), v: 20_000, curve: 'exp' },
      { t: pre, v: 90 },
    ]);
    slam(p, 'a', ['bass'], pre);
    sweep(p, 'a', ['drums', 'other', 'piano', 'guitar', 'vocals'], 'gain', [
      { t: at(0), v: 1 },
      { t: at(1.4), v: 1 },
      { t: at(1.95), v: 0 },
    ]);
    sweep(p, 'a', ['vocals', 'guitar'], 'hp', [
      { t: at(0), v: 20, curve: 'exp' },
      { t: at(1.9), v: 420 },
    ]);
    p.points('a', '*', 'width', [
      { t: at(0), v: 1 },
      { t: at(1.95), v: 0.4 },
    ]);

    sweep(p, 'b', ['drums', 'bass', 'other', 'guitar', 'piano'], 'gain', [
      { t: at(0), v: 0 },
      { t: drop - 0.004, v: 0 },
      { t: drop, v: 1 },
      { t: D, v: 1 },
    ]);
    // bass 比落点晚 1/8。
    p.points('b', 'bass', 'gain', [
      { t: at(0), v: 0 },
      { t: drop + ctx.beatSec / 4 - 0.004, v: 0 },
      { t: drop + ctx.beatSec / 4, v: 1 },
      { t: D, v: 1 },
    ]);
    p.points('b', 'vocals', 'gain', [
      { t: at(0), v: 0 },
      { t: at(2.5), v: 0 },
      { t: at(2.62), v: 1 },
      { t: D, v: 1 },
    ]);
    p.points('b', 'other', 'hp', [
      { t: at(0), v: 320, curve: 'exp' },
      { t: at(1.0), v: 20 },
      { t: D, v: 20 },
    ]);
    sweep(p, 'b', ['vocals', 'other'], 'echo', [
      { t: at(2.2), v: 0.24 },
      { t: at(2.85), v: 0 },
      { t: D, v: 0 },
    ]);
    sweep(p, 'b', ['vocals', 'other'], 'reverb', [
      { t: at(2.0), v: 0.3 },
      { t: at(2.9), v: 0 },
      { t: D, v: 0 },
    ]);
    p.points('b', 'other', 'pan', [
      { t: at(2.0), v: -0.2 },
      { t: at(2.7), v: 0 },
      { t: D, v: 0 },
    ]);
    p.points('b', '*', 'width', [
      { t: at(2.0), v: 0.65 },
      { t: at(2.8), v: 1 },
      { t: D, v: 1 },
    ]);

    p.synth(at(1.5), Math.max(0.05, pre - at(1.5)), 'noise-riser', { gain: 0.09 });
    p.synth(drop, ctx.beatSec * 2, 'sub-drop', {
      gain: 0.58,
      fromHz: 55,
      toHz: 30,
    });
    p.synth(drop, 0.5, 'impact', { gain: 0.30 });

    p.stop('a', D);
    sealB(p, ctx, ALL_STEMS, ['gain']);
    sealB(p, ctx, ['other'], ['hp']);
    sealB(p, ctx, ['vocals', 'other'], ['echo', 'reverb']);
    sealB(p, ctx, ['other'], ['pan']);
    return p.finish(
      'A 的 bass 提前一拍断掉留出空拍，40 Hz 合成 sub 与 impact 在落点砸下，B 的 bass 晚 1/8 补上，低频换身。',
      [
        'a-bass-cut-one-beat-early',
        'synth-sub-drop-55-to-30hz',
        'impact-stacked-on-drop',
        'b-bass-1-8-after-drop',
        'one-beat-pre-drop-hole',
      ],
    );
  },
};

/**
 * 23 低频先行：A 第 1 小节只留 bass（其余声部被高通/低通夹薄后切断），
 * B bass 先入，鼓晚一小节，其余声部再进，最后 B 全开——与 24 正好相反。
 */
const bassOnlyMorph: V3Recipe = {
  id: 'bass-only-morph',
  name: '低频先行',
  family: 'spectral',
  blurb: 'A 先被削到只剩 bass，B 也先只放 bass 进来，鼓与其他声部再逐层补上。',
  styles: ['techno'],
  bpm: ['same', 'close'],
  energy: [0.5, 0.9],
  vocal: [0, 0.25],
  bars: [4, 8, 12],
  signature: [
    'a-first-bar-bass-only',
    'a-bass-ducked-holds-past-65pct',
    'b-bass-enters-first',
    'b-drums-one-bar-later',
    'low-first-layer-build',
    'mirror-of-air-only-morph',
  ],
  build(ctx) {
    const { at, D } = grid(ctx, 4);
    const p = builder(ctx, 'bass-only-morph', 'spectral', ctx.bars);
    const rest = ['drums', 'other', 'vocals', 'guitar', 'piano'] as const;

    // A：其余五轨先被夹到 1.4k–760 的窄带，再在 0.62 小节切断，只留 bass。
    sweep(p, 'a', rest, 'hp', [
      { t: at(0), v: 20, curve: 'exp' },
      { t: at(0.55), v: 760 },
    ]);
    sweep(p, 'a', rest, 'lp', [
      { t: at(0), v: 20_000, curve: 'exp' },
      { t: at(0.55), v: 1400 },
    ]);
    slam(p, 'a', rest, at(0.62));
    p.points('a', 'bass', 'lp', [
      { t: at(0), v: 20_000, curve: 'exp' },
      { t: at(1.0), v: 200 },
    ]);
    // A 的 bass 从 1.6 小节起让位（压低 + 只剩 200 Hz 以下），一直挂到 3.7 小节才断，
    // 长窗口里 A 不会在 50% 就彻底没了。
    p.points('a', 'bass', 'gain', [
      { t: at(0), v: 0.95 },
      { t: at(1.6), v: 0.42 },
      { t: at(3.7), v: 0 },
    ]);
    p.points('a', 'bass', 'echo', [
      { t: at(0), v: 0 },
      { t: at(1.0), v: 0.18 },
      { t: at(3.6), v: 0 },
    ]);
    p.points('a', '*', 'width', [
      { t: at(0), v: 1 },
      { t: at(1.0), v: 0.5 },
    ]);

    // B：bass 先入，鼓晚一小节，其余再进。
    p.points('b', 'bass', 'gain', [
      { t: at(0), v: 0 },
      { t: at(0.45), v: 1 },
      { t: D, v: 1 },
    ]);
    p.points('b', 'bass', 'lp', [
      { t: at(0.45), v: 780, curve: 'exp' },
      { t: at(1.4), v: 20_000 },
    ]);
    p.points('b', 'drums', 'gain', [
      { t: at(0), v: 0 },
      { t: at(1.0), v: 0 },
      { t: at(1.05), v: 1 },
      { t: D, v: 1 },
    ]);
    (['other', 'piano', 'guitar'] as const).forEach((stem) => {
      p.points('b', stem, 'gain', [
        { t: at(0), v: 0 },
        { t: at(1.5), v: 0 },
        { t: at(1.7), v: 1 },
        { t: D, v: 1 },
      ]);
    });
    p.points('b', 'vocals', 'gain', [
      { t: at(0), v: 0 },
      { t: at(2.2), v: 0 },
      { t: at(2.5), v: 0.95 },
      { t: D, v: 1 },
    ]);
    p.points('b', 'other', 'hp', [
      { t: at(1.5), v: 300, curve: 'exp' },
      { t: at(2.4), v: 20 },
      { t: D, v: 20 },
    ]);
    sweep(p, 'b', ['vocals', 'other'], 'echo', [
      { t: at(1.4), v: 0.2 },
      { t: at(3.2), v: 0 },
      { t: D, v: 0 },
    ]);
    sweep(p, 'b', ['vocals', 'other'], 'reverb', [
      { t: at(1.4), v: 0.25 },
      { t: at(3.3), v: 0 },
      { t: D, v: 0 },
    ]);
    p.points('b', 'other', 'pan', [
      { t: at(1.5), v: -0.3 },
      { t: at(3.0), v: 0 },
      { t: D, v: 0 },
    ]);
    p.points('b', '*', 'width', [
      { t: at(0), v: 0.4 },
      { t: at(3.2), v: 1 },
      { t: D, v: 1 },
    ]);

    p.synth(at(0.45), 0.05, 'click', { gain: 0.1 });
    p.synth(at(1.0), Math.max(0.05, at(0.6)), 'sweep', {
      gain: 0.08,
      fromHz: 240,
      toHz: 2200,
    });

    p.stop('a', D);
    sealB(p, ctx, ALL_STEMS, ['gain']);
    sealB(p, ctx, ['bass'], ['lp']);
    sealB(p, ctx, ['other'], ['hp']);
    sealB(p, ctx, ['vocals', 'other'], ['echo', 'reverb']);
    sealB(p, ctx, ['other'], ['pan']);
    return p.finish(
      'A 先被削到只剩 bass，B 也只先放 bass 进来，鼓、和声、人声逐层补上——低频先行的正向结构。',
      [
        'a-first-bar-bass-only',
        'a-bass-ducked-holds-past-65pct',
        'b-bass-enters-first',
        'b-drums-one-bar-later',
        'low-first-layer-build',
        'mirror-of-air-only-morph',
      ],
    );
  },
};

/**
 * 24 空气先行：A 第 1 小节被 4.2k 高通 + 9.5k 低通夹成一条「空气」，
 * B 先补低频、再补鼓、再补和声与人声——与 23 的「只留低频」正好相反。
 */
const airOnlyMorph: V3Recipe = {
  id: 'air-only-morph',
  name: '空气先行',
  family: 'spectral',
  blurb: 'A 先只剩 4.2k 以上的空气层，B 从低频开始一层层补回，最后全开。',
  styles: ['ambient', 'pop'],
  bpm: ['same', 'close'],
  energy: [0.25, 0.7],
  vocal: [0.2, 0.9],
  bars: [4, 8, 12],
  signature: [
    'a-first-bar-air-only-4k2',
    'a-air-ghost-holds-past-65pct',
    'b-lows-enter-first',
    'b-drums-then-harmony-then-vocal',
    'high-first-layer-build',
    'mirror-of-bass-only-morph',
  ],
  build(ctx) {
    const { at, D } = grid(ctx, 4);
    const p = builder(ctx, 'air-only-morph', 'spectral', ctx.bars);

    sweep(p, 'a', ALL_STEMS, 'hp', [
      { t: at(0), v: 20, curve: 'exp' },
      { t: at(0.4), v: 4200 },
      { t: at(1.2), v: 4200 },
    ]);
    sweep(p, 'a', ALL_STEMS, 'lp', [
      { t: at(0), v: 20_000, curve: 'exp' },
      { t: at(0.4), v: 9500 },
      { t: at(1.2), v: 9500 },
    ]);
    // 空气层从 1.9 小节起退成 0.32 的薄雾，一直挂到 3.3 小节，
    // 长窗口里 A 不会在 50% 就消失，B 的补层始终有「上面那层」兜着。
    sweep(p, 'a', ALL_STEMS, 'gain', [
      { t: at(0), v: 0.9 },
      { t: at(1.2), v: 0.9 },
      { t: at(1.9), v: 0.32 },
      { t: at(3.3), v: 0 },
    ]);
    p.points('a', '*', 'width', [
      { t: at(0), v: 0.55 },
      { t: at(1.0), v: 1 },
    ]);

    // B：低频先入，鼓其次，和声与人声最后。
    p.points('b', 'bass', 'gain', [
      { t: at(0), v: 0 },
      { t: at(0.9), v: 0 },
      { t: at(1.1), v: 1 },
      { t: D, v: 1 },
    ]);
    p.points('b', 'bass', 'lp', [
      { t: at(0.9), v: 360, curve: 'exp' },
      { t: at(1.8), v: 20_000 },
    ]);
    p.points('b', 'drums', 'gain', [
      { t: at(0), v: 0 },
      { t: at(1.0), v: 0 },
      { t: at(1.15), v: 1 },
      { t: D, v: 1 },
    ]);
    (['other', 'piano', 'guitar'] as const).forEach((stem) => {
      p.points('b', stem, 'gain', [
        { t: at(0), v: 0 },
        { t: at(1.5), v: 0 },
        { t: at(1.8), v: 1 },
        { t: D, v: 1 },
      ]);
    });
    p.points('b', 'vocals', 'gain', [
      { t: at(0), v: 0 },
      { t: at(2.1), v: 0 },
      { t: at(2.5), v: 1 },
      { t: D, v: 1 },
    ]);
    sweep(p, 'b', ['vocals', 'other'], 'reverb', [
      { t: at(1.5), v: 0.38 },
      { t: at(3.0), v: 0 },
      { t: D, v: 0 },
    ]);
    sweep(p, 'b', ['vocals', 'other'], 'echo', [
      { t: at(1.5), v: 0.2 },
      { t: at(3.2), v: 0 },
      { t: D, v: 0 },
    ]);
    p.points('b', '*', 'width', [
      { t: at(0), v: 0.5 },
      { t: at(3.2), v: 1 },
      { t: D, v: 1 },
    ]);
    p.points('b', 'vocals', 'pan', [
      { t: at(2.5), v: 0.2 },
      { t: at(3.0), v: 0 },
      { t: D, v: 0 },
    ]);

    p.synth(at(0), Math.max(0.05, at(1.0)), 'noise-riser', { gain: 0.06, pan: -0.2 });
    p.synth(at(0.9), 0.05, 'click', { gain: 0.1 });

    p.stop('a', D);
    sealB(p, ctx, ALL_STEMS, ['gain']);
    sealB(p, ctx, ['bass'], ['lp']);
    sealB(p, ctx, ['vocals', 'other'], ['reverb', 'echo']);
    sealB(p, ctx, ['vocals'], ['pan']);
    return p.finish(
      'A 先被夹成 4.2k 以上的空气层，B 从低频开始、再鼓、再和声与人声逐层补回——高频先行的反向结构。',
      [
        'a-first-bar-air-only-4k2',
        'a-air-ghost-holds-past-65pct',
        'b-lows-enter-first',
        'b-drums-then-harmony-then-vocal',
        'high-first-layer-build',
        'mirror-of-bass-only-morph',
      ],
    );
  },
};

/**
 * 38 电台调谐：A 是 600–2.6k 的窄带电台，频点在两小节里左右游走（hp/lp 抖动 + pan），
 * static 三段噪声床；B 从 500–3k 的窄带一路「调到」全开，声像从 -0.5 归中。
 */
const radioStatic: V3Recipe = {
  id: 'radio-static',
  name: '电台调谐',
  family: 'spectral',
  blurb: 'A 被切成 1/8 的「电台格」，每格硬跳到不同带宽并夹一记 static，B 在最后一格从窄带拧到全开。',
  styles: ['pop', 'ambient'],
  bpm: ['same', 'close'],
  energy: [0.2, 0.6],
  vocal: [0.3, 1],
  bars: [2, 4, 8],
  signature: [
    'station-step-bandpass',
    'eighth-note-tuning-gate',
    'static-burst-per-station',
    'scan-window-scales-with-bars',
    'b-tunes-narrow-to-full',
    'a-stops-at-last-station',
  ],
  build(ctx) {
    const { D } = grid(ctx, 3);
    const p = builder(ctx, 'radio-static', 'spectral', ctx.bars);
    const step = Math.max(0.08, ctx.beatSec / 2);
    // A 扫到 68% 窗口（≥65%）才断，B 在其后一拍内开始拧开；格子数随窗口长度增长，不是一条慢扫。
    const scanEnd = Math.max(step * 2, D * 0.68);
    const hpSeq = [320, 1600, 520, 2600, 700, 1200, 380, 2200];
    const lpSeq = [1200, 3000, 1800, 6000, 1400, 4200, 2600, 8000];
    const hpPts: V3Point[] = [];
    const lpPts: V3Point[] = [];
    const gainPts: V3Point[] = [];
    let index = 0;

    for (let t = 0; t < scanEnd - 0.012; t += step, index += 1) {
      const hp = hpSeq[index % hpSeq.length];
      const lp = lpSeq[index % lpSeq.length];
      hpPts.push({ t, v: hp, curve: 'hold' });
      lpPts.push({ t, v: lp, curve: 'hold' });
      gainPts.push({ t, v: 0.82 });
      gainPts.push({ t: Math.min(scanEnd, t + step * 0.72), v: 0.07, curve: 'hold' });
      p.synth(t, Math.min(0.1, step * 0.55), 'static', {
        gain: 0.1 + (index % 3) * 0.035,
        pan: index % 2 === 0 ? -0.42 : 0.42,
      });
    }

    hpPts.push({ t: scanEnd, v: hpSeq[index % hpSeq.length], curve: 'hold' });
    lpPts.push({ t: scanEnd, v: lpSeq[index % lpSeq.length], curve: 'hold' });
    gainPts.push({ t: scanEnd, v: 0, curve: 'hold' });
    p.all('a', 'hp', hpPts);
    p.all('a', 'lp', lpPts);
    p.all('a', 'gain', gainPts);
    p.points('a', '*', 'width', [
      { t: 0, v: 1 },
      { t: Math.min(scanEnd, step), v: 0.16 },
      { t: scanEnd, v: 0.16 },
    ]);

    const openAt = Math.min(D, scanEnd + Math.max(0.4, ctx.barSec * 0.55));
    sweep(p, 'b', ALL_STEMS, 'hp', [
      { t: scanEnd, v: 520, curve: 'exp' },
      { t: openAt, v: 20 },
      { t: D, v: 20 },
    ]);
    sweep(p, 'b', ALL_STEMS, 'lp', [
      { t: scanEnd, v: 3200, curve: 'exp' },
      { t: openAt, v: 20_000 },
      { t: D, v: 20_000 },
    ]);
    sweep(p, 'b', ALL_STEMS, 'gain', [
      { t: scanEnd, v: 0.18 },
      { t: openAt, v: 1 },
      { t: D, v: 1 },
    ]);
    // 电台扫描时先把 B 的低频从后段「偷」进来：B 前奏若只有很轻的 pad，
    // 长窗口前半段会像没声音；用一条低音切片垫在 static 下面，过渡一开始就有 B 的骨架。
    p.slice('b', 'bass', 0.06, 1, Math.min(D - 0.1, ctx.barSec * 4), {
      gain: 0.72,
      pan: -0.15,
      postGain: true,
    });
    p.points('b', '*', 'width', [
      { t: scanEnd, v: 0.15 },
      { t: openAt, v: 1 },
      { t: D, v: 1 },
    ]);
    p.points('b', 'vocals', 'pan', [
      { t: scanEnd, v: -0.4 },
      { t: openAt, v: 0 },
      { t: D, v: 0 },
    ]);
    sweep(p, 'b', ['vocals', 'other'], 'reverb', [
      { t: scanEnd, v: 0.24 },
      { t: openAt, v: 0 },
      { t: D, v: 0 },
    ]);

    // A 的音频在 scanEnd 已归零，stop 仍落在 D（与其他手法一致：交接完成才真正摘掉）。
    p.stop('a', D);
    sealB(p, ctx, ALL_STEMS, ['gain', 'hp', 'lp', 'width']);
    sealB(p, ctx, ['vocals'], ['pan']);
    sealB(p, ctx, ['vocals', 'other'], ['reverb']);
    return p.finish(
      'A 被切成 1/8 一格、每格硬跳到一组不同带宽并夹一记 static，像逐格扫台；扫到最后一格 A 断，B 从 520–3.2k 的窄带在下一拍拧到全开。',
      [
        'station-step-bandpass',
        'eighth-note-tuning-gate',
        'static-burst-per-station',
        'scan-window-scales-with-bars',
        'b-tunes-narrow-to-full',
        'a-stops-at-last-station',
      ],
    );
  },
};

/**
 * 39 黑胶桥：A 被低通压成黑胶面（每 2 小节换一档 3.1k / 2.4k / 3.6k / 2.8k），
 * vinyl 噪声分段铺满整条窗口，A 速率每小节换一次 0.985 / 0.99 的抖晃；
 * B 从 5.2k 的低通后面浮出来，噪声床随 B 进入衰减。
 */
const vinylBridge: V3Recipe = {
  id: 'vinyl-bridge',
  name: '黑胶桥',
  family: 'spectral',
  blurb: 'A 压在 3.1k 的黑胶面上、速率轻微抖晃，B 穿过同一层滤波浮出，噪声床随之淡出。',
  styles: ['hiphop', 'pop'],
  bpm: ['same', 'close'],
  energy: [0.3, 0.75],
  vocal: [0.2, 1],
  bars: [2, 4, 8],
  signature: [
    'a-lowpass-3k-vinyl-surface',
    'two-bar-vinyl-surface-steps',
    'a-rate-wow-0p985',
    'vinyl-noise-bed-fades-on-b-entry',
    'b-emerges-through-5k2-lowpass',
  ],
  build(ctx) {
    const D = ctx.durationSec;
    const bar = ctx.barSec;
    const barCount = Math.max(2, Math.round(ctx.bars));
    const atBar = (i: number): number => Math.max(0, Math.min(D, i * bar));
    const p = builder(ctx, 'vinyl-bridge', 'spectral', ctx.bars);

    // 黑胶面每 2 小节换一档（curve hold）：长窗口是换几张「面」，不是把一次下扫拖慢。
    const surfaces = [3100, 2400, 3600, 2800];
    const lpPts: V3Point[] = [
      { t: 0, v: 20_000, curve: 'exp' },
      { t: Math.min(D, 0.7 * bar), v: surfaces[0] },
    ];
    for (let i = 2; i < barCount; i += 2) {
      lpPts.push({ t: atBar(i), v: surfaces[(i / 2) % surfaces.length], curve: 'hold' });
    }
    p.points('a', '*', 'lp', lpPts);
    p.points('a', '*', 'hp', [
      { t: 0, v: 20, curve: 'exp' },
      { t: Math.min(D, 0.9 * bar), v: 95 },
    ]);
    // 速率只作用于 A：每小节在 0.985 / 0.99 之间换档，收尾回 1。
    const ratePts: V3Point[] = [{ t: 0, v: 1 }];
    for (let i = 1; i < barCount; i += 1) {
      ratePts.push({ t: atBar(i), v: i % 2 === 0 ? 0.99 : 0.985, curve: 'hold' });
    }
    ratePts.push({ t: D, v: 1 });
    p.points('a', '*', 'rate', ratePts);
    p.points('a', 'vocals', 'pan', [
      { t: 0, v: -0.12 },
      { t: D * 0.75, v: 0 },
    ]);
    p.points('a', 'vocals', 'echo', [
      { t: 0, v: 0 },
      { t: D * 0.35, v: 0.1 },
      { t: D * 0.7, v: 0 },
    ]);
    p.points('a', '*', 'width', [
      { t: 0, v: 1 },
      { t: Math.min(D, 2 * bar), v: 0.85 },
    ]);
    sweep(p, 'a', ALL_STEMS, 'gain', [
      { t: 0, v: 0.95 },
      { t: D * 0.9, v: 0.95 },
      { t: D * 0.97, v: 0 },
    ]);

    sweep(p, 'b', ALL_STEMS, 'gain', [
      { t: 0, v: 0 },
      { t: D * 0.2, v: 0 },
      { t: D * 0.6, v: 1 },
      { t: D, v: 1 },
    ]);
    sweep(p, 'b', ALL_STEMS, 'lp', [
      { t: D * 0.2, v: 5200, curve: 'exp' },
      { t: D * 0.55, v: 20_000 },
      { t: D, v: 20_000 },
    ]);
    p.points('b', 'vocals', 'pan', [
      { t: D * 0.2, v: 0.25 },
      { t: D * 0.65, v: 0 },
      { t: D, v: 0 },
    ]);
    p.points('b', '*', 'width', [
      { t: D * 0.2, v: 0.6 },
      { t: D * 0.7, v: 1 },
      { t: D, v: 1 },
    ]);
    sweep(p, 'b', ['vocals', 'other'], 'reverb', [
      { t: D * 0.2, v: 0.22 },
      { t: D * 0.8, v: 0 },
      { t: D, v: 0 },
    ]);
    sweep(p, 'b', ['vocals', 'other'], 'echo', [
      { t: D * 0.2, v: 0.12 },
      { t: D * 0.78, v: 0 },
      { t: D, v: 0 },
    ]);

    // 噪声床每 2 小节一段，随窗口铺满，越往后越薄。
    for (let i = 0; i < barCount; i += 2) {
      const t0 = atBar(i);
      const dur = Math.min(2 * bar, D - t0);
      if (dur < 0.05) continue;
      p.synth(t0, dur, 'vinyl', {
        gain: 0.17 - (i / barCount) * 0.1,
        pan: i % 4 === 0 ? -0.1 : 0.1,
      });
    }
    p.synth(0, 0.03, 'click', { gain: 0.05, pan: -0.3 });
    p.synth(D * 0.9, 0.04, 'click', { gain: 0.07, pan: 0.2 });

    p.stop('a', D);
    sealB(p, ctx, ALL_STEMS, ['gain', 'lp']);
    sealB(p, ctx, ['vocals'], ['pan']);
    sealB(p, ctx, ['vocals', 'other'], ['reverb', 'echo']);
    return p.finish(
      'A 压在黑胶面上、每 2 小节换一档滤波面并轻微抖晃，vinyl 噪声分段铺底，B 穿过同一层低通浮出，噪声床在 B 进入后淡出。',
      [
        'a-lowpass-3k-vinyl-surface',
        'two-bar-vinyl-surface-steps',
        'a-rate-wow-0p985',
        'vinyl-noise-bed-fades-on-b-entry',
        'b-emerges-through-5k2-lowpass',
      ],
    );
  },
};

export const SPECTRAL_RECIPES: V3Recipe[] = [
  filterSweep,
  perStemSweep,
  telephoneBand,
  underwater,
  bassSwap,
  subDrop,
  bassOnlyMorph,
  airOnlyMorph,
  radioStatic,
  vinylBridge,
];

export default SPECTRAL_RECIPES;
