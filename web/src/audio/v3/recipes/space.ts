/**
 * V3 空间族（space）：25-30 共 6 条。
 *
 * 这六条靠「声音被抛到哪里、什么时候回来」区分：
 * - 25 回声抛：A 的干声在抛点让位，echo 0.82 + 三/四次衰减切片把尾音抛出去。
 * - 26 混响洗：A 六轨混响 0.9、五轨干声归零，pad 的湿声一直挂到 3.6 小节，B 干声进。
 * - 27 乒乓延迟：A 吉他/钢琴 1/8 硬左右交替，每 4 小节 8 次逐次衰减的抽头，B 随后进。
 * - 28 反向涌：B 人声/吉他 2 小节一段反向切片接续涌到落点，A 低通下潜退场，落点 impact。
 * - 29 升音冲击：噪声 riser + A 高通上扫到 2/3 窗口，impact + sub 落点后 B 全开。
 * - 30 静默落：落点前一拍双 deck 真静音，B 在下拍六轨齐开。
 *
 * 收尾：A 一律 stop('a', durationSec)；B 被碰过的参数在 durationSec 回到默认值
 *      （gain 1 / hp 20 / lp 20k / pan 0 / echo 0 / reverb 0 / width 1）。
 *      速率只出现在 A 上，B 的 rate 永远保持 1。
 */

import type { SixStem, V3BuildContext, V3DeckId, V3Param, V3Point, V3Recipe } from '../types';
import { ALL_STEMS, builder, defaultFor, type PlanBuilder } from './helpers';

interface BarGrid {
  at: (barsFromStart: number) => number;
  D: number;
}

/** 设计小节数 → 当前窗口秒数；ctx.bars 变时整条形状同比缩放。 */
function grid(ctx: V3BuildContext, designBars: number): BarGrid {
  const D = ctx.durationSec;
  const at = (barsFromStart: number): number =>
    Math.max(0, Math.min(D, (barsFromStart / designBars) * D));
  return { at, D };
}

/** 同一组声部写同一条自动化。 */
function sweep(
  p: PlanBuilder,
  deck: V3DeckId,
  stems: readonly SixStem[],
  param: V3Param,
  points: readonly V3Point[],
): void {
  for (const stem of stems) p.points(deck, stem, param, points);
}

/** 5 ms 线性落 0；from 传当前值，避免跳变。 */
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

/** B 收尾：把用过的参数在 durationSec 拉回默认。 */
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

/** 27 用：一段硬左右交替的 pan 自动化，末尾平滑归中。 */
function pingpongPan(
  p: PlanBuilder,
  deck: V3DeckId,
  stem: SixStem,
  from: number,
  to: number,
  step: number,
  width: number,
  phase = 0,
): void {
  let last = phase % 2 === 0 ? -width : width;
  for (let t = from; t < to - 1e-6; t += step) {
    last = phase % 2 === 0 ? -width : width;
    p.points(deck, stem, 'pan', [{ t, v: last, curve: 'hold' }]);
    phase += 1;
  }
  p.points(deck, stem, 'pan', [{ t: to, v: last }, { t: to + step * 1.5, v: 0 }]);
}

/**
 * 25 回声抛：A 人声/吉他在 0.85 小节把干声压到 0.22、echo 抬到 0.82，
 * 随后三/四次衰减切片把尾音抛到左右两侧，2 拍后 B 进。
 */
const echoThrow: V3Recipe = {
  id: 'echo-throw',
  name: '回声抛',
  family: 'space',
  blurb: 'A 的人声/吉他在抛点让出干声，echo 0.82 加四次衰减切片把尾音抛出去，B 在尾音后进。',
  styles: ['pop', 'funk'],
  bpm: ['same', 'close'],
  energy: [0.35, 0.8],
  vocal: [0.4, 1],
  bars: [4, 8, 12],
  signature: [
    'a-vocal-guitar-echo-0p82',
    'a-dry-trimmed-at-throw-point',
    'four-decaying-echo-slices',
    'two-beat-tail-before-b',
    'throw-alternates-l-r',
  ],
  build(ctx) {
    const { at, D } = grid(ctx, 4);
    const p = builder(ctx, 'echo-throw', 'space', ctx.bars);
    const throwAt = at(0.85);
    const tail = ctx.beatSec;

    // A：抛点前把 echo 抬起来，抛点处干声压到 0.22（保留送音与切片可闻）。
    sweep(p, 'a', ['vocals', 'guitar'], 'echo', [
      { t: at(0), v: 0 },
      { t: at(0.65), v: 0.82 },
    ]);
    sweep(p, 'a', ['vocals', 'guitar'], 'hp', [
      { t: at(0), v: 20, curve: 'exp' },
      { t: at(0.65), v: 220 },
    ]);
    sweep(p, 'a', ['vocals', 'guitar'], 'gain', [
      { t: at(0), v: 1 },
      { t: throwAt - 0.005, v: 1 },
      { t: throwAt, v: 0.22 },
      { t: at(2.5), v: 0.22 },
      { t: D, v: 0 },
    ]);

    // A 的节奏床让位：鼓/贝斯先沉下去，和声稍后。
    sweep(p, 'a', ['drums', 'bass'], 'lp', [
      { t: at(0.5), v: 20_000, curve: 'exp' },
      { t: at(1.3), v: 1800 },
    ]);
    slam(p, 'a', ['drums', 'bass'], at(1.05));
    slam(p, 'a', ['other', 'piano'], at(1.25));
    p.points('a', 'other', 'pan', [
      { t: at(0), v: 0 },
      { t: at(1.2), v: -0.3 },
    ]);
    p.points('a', '*', 'width', [
      { t: at(0), v: 1 },
      { t: at(1.2), v: 0.55 },
    ]);

    // 抛尾：同一段 2 拍素材重复四次，左右交替、逐次衰减、后两次略降速率。
    p.slice('a', 'vocals', throwAt, tail, ctx.beatSec * 2, { gain: 1, pan: -0.25 });
    p.slice('a', 'vocals', throwAt + ctx.beatSec, tail, ctx.beatSec * 2, {
      gain: 0.78,
      pan: 0.3,
    });
    p.slice('a', 'vocals', throwAt + ctx.beatSec * 2, tail, ctx.beatSec * 1.5, {
      gain: 0.55,
      pan: -0.35,
      rate: 0.94,
    });
    p.slice('a', 'vocals', throwAt + ctx.beatSec * 3, tail, ctx.beatSec, {
      gain: 0.36,
      pan: 0.2,
      rate: 0.9,
    });
    p.slice('a', 'guitar', throwAt, tail, ctx.beatSec * 2, { gain: 0.7, pan: 0.2 });
    p.slice('a', 'guitar', throwAt + ctx.beatSec, tail, ctx.beatSec * 1.5, {
      gain: 0.5,
      pan: -0.2,
      rate: 0.95,
    });

    // B：尾音落下去之后才进。
    sweep(p, 'b', ALL_STEMS, 'gain', [
      { t: at(0), v: 0 },
      { t: at(1.7), v: 0 },
      { t: at(2.2), v: 1 },
      { t: D, v: 1 },
    ]);
    sweep(p, 'b', ['vocals', 'other'], 'echo', [
      { t: at(1.7), v: 0.3 },
      { t: at(3.5), v: 0 },
      { t: D, v: 0 },
    ]);
    sweep(p, 'b', ['vocals', 'other'], 'reverb', [
      { t: at(1.7), v: 0.26 },
      { t: at(3.4), v: 0 },
      { t: D, v: 0 },
    ]);
    p.points('b', 'vocals', 'pan', [
      { t: at(1.7), v: 0.18 },
      { t: at(3.2), v: 0 },
      { t: D, v: 0 },
    ]);
    p.points('b', '*', 'width', [
      { t: at(1.7), v: 0.7 },
      { t: at(3.4), v: 1 },
      { t: D, v: 1 },
    ]);

    p.synth(throwAt, 0.05, 'click', { gain: 0.1 });
    p.synth(at(1.7), 0.35, 'impact', { gain: 0.15 });

    p.stop('a', D);
    sealB(p, ctx, ALL_STEMS, ['gain']);
    sealB(p, ctx, ['vocals', 'other'], ['echo', 'reverb']);
    sealB(p, ctx, ['vocals'], ['pan']);
    return p.finish(
      'A 的人声与吉他在抛点让出干声，echo 0.82 与四次衰减切片把尾音抛向左右，尾音落下后 B 才进。',
      [
        'a-vocal-guitar-echo-0p82',
        'a-dry-trimmed-at-throw-point',
        'four-decaying-echo-slices',
        'two-beat-tail-before-b',
        'throw-alternates-l-r',
      ],
    );
  },
};

/**
 * 26 混响洗：A 六轨 reverb 0.9、干声在 0.85 小节归零，只剩混响与 echo 0.55 的尾巴；
 * 两小节后 B 以干声进来，B 的空间参数在收尾前全部归零。
 */
const reverbWash: V3Recipe = {
  id: 'reverb-wash',
  name: '混响洗',
  family: 'space',
  blurb: 'A 六轨混响推到 0.9、干声归零，混响尾巴独撑两小节，B 以干声进场。',
  styles: ['ambient', 'pop'],
  bpm: ['same', 'close', 'far'],
  energy: [0.1, 0.5],
  vocal: [0.3, 1],
  bars: [4, 8, 12],
  signature: [
    'a-all-stem-reverb-0p9',
    'a-dry-zero-at-0p85-bar',
    'a-wet-pad-holds-to-3p6-bar',
    'wash-held-until-3p6-bar',
    'b-dry-entry-after-wash',
    'a-echo-0p55-as-second-wet-path',
  ],
  build(ctx) {
    const { at, D } = grid(ctx, 4);
    const p = builder(ctx, 'reverb-wash', 'space', ctx.bars);

    sweep(p, 'a', ALL_STEMS, 'reverb', [
      { t: at(0), v: 0 },
      { t: at(0.55), v: 0.9 },
    ]);
    sweep(p, 'a', ALL_STEMS, 'echo', [
      { t: at(0), v: 0 },
      { t: at(0.8), v: 0.55 },
    ]);
    // 五轨干声在 0.85 小节归零；pad 单独留 0.32 的湿声挂到 3.6 小节，
    // 长窗口里 A 的混响尾巴一直在（不会 20% 就彻底没了），B 的干声才有东西可「抹」。
    sweep(p, 'a', ['drums', 'bass', 'vocals', 'guitar', 'piano'], 'gain', [
      { t: at(0), v: 1 },
      { t: at(0.3), v: 1 },
      { t: at(0.85), v: 0 },
    ]);
    p.points('a', 'other', 'gain', [
      { t: at(0), v: 1 },
      { t: at(0.3), v: 1 },
      { t: at(0.85), v: 0.32 },
      { t: at(3.6), v: 0 },
    ]);
    sweep(p, 'a', ALL_STEMS, 'lp', [
      { t: at(0), v: 20_000, curve: 'exp' },
      { t: at(1.0), v: 6000 },
    ]);
    sweep(p, 'a', ALL_STEMS, 'hp', [
      { t: at(0), v: 20, curve: 'exp' },
      { t: at(1.0), v: 140 },
    ]);
    // 洗的时候把人声与吉他往两侧撑开，湿声才有「铺满」的宽度。
    p.points('a', 'vocals', 'pan', [
      { t: at(0), v: 0 },
      { t: at(2.6), v: -0.18 },
    ]);
    p.points('a', 'guitar', 'pan', [
      { t: at(0), v: 0 },
      { t: at(2.6), v: 0.18 },
    ]);
    p.points('a', '*', 'width', [
      { t: at(0), v: 1 },
      { t: at(1.2), v: 0.8 },
    ]);

    sweep(p, 'b', ALL_STEMS, 'gain', [
      { t: at(0), v: 0 },
      { t: at(1.6), v: 0 },
      { t: at(2.4), v: 1 },
      { t: D, v: 1 },
    ]);
    sweep(p, 'b', ['vocals', 'other'], 'reverb', [
      { t: at(1.6), v: 0.38 },
      { t: at(3.3), v: 0 },
      { t: D, v: 0 },
    ]);
    sweep(p, 'b', ['vocals', 'other'], 'echo', [
      { t: at(1.6), v: 0.2 },
      { t: at(3.2), v: 0 },
      { t: D, v: 0 },
    ]);
    p.points('b', 'vocals', 'pan', [
      { t: at(1.6), v: -0.16 },
      { t: at(3.1), v: 0 },
      { t: D, v: 0 },
    ]);
    p.points('b', '*', 'width', [
      { t: at(1.6), v: 0.42 },
      { t: at(3.3), v: 1 },
      { t: D, v: 1 },
    ]);

    p.synth(at(1.0), Math.max(0.05, at(1.2)), 'sweep', {
      gain: 0.08,
      fromHz: 5200,
      toHz: 700,
    });
    p.synth(at(1.6), 0.4, 'impact', { gain: 0.16 });

    p.stop('a', D);
    sealB(p, ctx, ALL_STEMS, ['gain']);
    sealB(p, ctx, ['vocals', 'other'], ['reverb', 'echo']);
    sealB(p, ctx, ['vocals'], ['pan']);
    return p.finish(
      'A 六轨混响推到 0.9、五轨干声归零，pad 的湿声一直挂到 3.6 小节，随后 B 干声进场，空间被一把抹干。',
      [
        'a-all-stem-reverb-0p9',
        'a-dry-zero-at-0p85-bar',
        'a-wet-pad-holds-to-3p6-bar',
        'wash-held-until-3p6-bar',
        'b-dry-entry-after-wash',
        'a-echo-0p55-as-second-wet-path',
      ],
    );
  },
};

/**
 * 27 乒乓延迟：A 吉他/钢琴从 0.8 小节起按 1/8 硬左右交替（相位相反），
 * echo 0.45 加八次衰减切片；B 进后做一小节弱摆动就归中。
 */
const delayPingpong: V3Recipe = {
  id: 'delay-pingpong',
  name: '乒乓延迟',
  family: 'space',
  blurb: 'A 的吉他/钢琴按 1/8 硬左右交替，八次衰减切片打乒乓，B 进后一小节归中。',
  styles: ['rock', 'pop'],
  bpm: ['same', 'close'],
  energy: [0.5, 0.9],
  vocal: [0.2, 0.8],
  bars: [4, 8, 12],
  signature: [
    'a-guitar-eighth-hard-lr',
    'a-piano-opposite-phase',
    'guitar-taps-scale-with-bars',
    'echo-0p45-tape-tone',
    'b-sways-then-centers',
  ],
  build(ctx) {
    const { at, D } = grid(ctx, 4);
    const p = builder(ctx, 'delay-pingpong', 'space', ctx.bars);
    const step = ctx.beatSec / 2;

    pingpongPan(p, 'a', 'guitar', at(0.8), at(2.8), step, 0.85, 0);
    pingpongPan(p, 'a', 'piano', at(0.9), at(2.85), step, 0.8, 1);

    sweep(p, 'a', ['guitar', 'piano'], 'echo', [
      { t: at(0), v: 0 },
      { t: at(0.7), v: 0.45 },
      { t: at(3.0), v: 0 },
    ]);
    p.points('a', 'guitar', 'lp', [
      { t: at(0), v: 20_000, curve: 'exp' },
      { t: at(1.2), v: 6500 },
    ]);
    p.points('a', 'piano', 'lp', [
      { t: at(0), v: 20_000, curve: 'exp' },
      { t: at(1.4), v: 8000 },
    ]);
    p.points('a', 'other', 'hp', [
      { t: at(1.0), v: 20, curve: 'exp' },
      { t: at(2.4), v: 260 },
    ]);
    sweep(p, 'a', ['guitar', 'piano'], 'gain', [
      { t: at(0), v: 1 },
      { t: at(2.6), v: 1 },
      { t: at(3.4), v: 0 },
    ]);
    sweep(p, 'a', ['drums', 'bass'], 'gain', [
      { t: at(0), v: 1 },
      { t: at(2.2), v: 1 },
      { t: at(3.2), v: 0 },
    ]);
    sweep(p, 'a', ['other', 'vocals'], 'gain', [
      { t: at(0), v: 1 },
      { t: at(2.4), v: 1 },
      { t: at(3.3), v: 0 },
    ]);
    p.points('a', '*', 'width', [
      { t: at(0), v: 1 },
      { t: at(2.0), v: 0.75 },
    ]);

    // 吉他延迟抽头：每 4 小节 8 次，长窗口继续打下去（左右交替、逐次衰减）。
    const taps = 8 * Math.max(1, Math.round(ctx.bars / 4));
    for (let i = 0; i < taps; i += 1) {
      p.slice('a', 'guitar', at(1.0) + i * step, 0, step, {
        gain: 0.8 * 0.86 ** i,
        pan: i % 2 === 0 ? -0.7 : 0.7,
      });
    }

    sweep(p, 'b', ALL_STEMS, 'gain', [
      { t: at(0), v: 0 },
      { t: at(1.2), v: 0 },
      { t: at(2.0), v: 1 },
      { t: D, v: 1 },
    ]);
    p.points('b', 'guitar', 'pan', [
      { t: at(1.2), v: -0.3 },
      { t: at(1.8), v: 0.3 },
      { t: at(2.6), v: 0 },
      { t: D, v: 0 },
    ]);
    sweep(p, 'b', ['vocals', 'other'], 'echo', [
      { t: at(1.2), v: 0.22 },
      { t: at(3.2), v: 0 },
      { t: D, v: 0 },
    ]);
    sweep(p, 'b', ['vocals', 'other'], 'reverb', [
      { t: at(1.2), v: 0.2 },
      { t: at(3.2), v: 0 },
      { t: D, v: 0 },
    ]);
    p.points('b', '*', 'width', [
      { t: at(1.2), v: 0.85 },
      { t: at(3.2), v: 1 },
      { t: D, v: 1 },
    ]);

    p.synth(at(0.8), 0.04, 'click', { gain: 0.08, pan: 0.5 });
    p.synth(at(0.8) + step, 0.04, 'click', { gain: 0.06, pan: -0.5 });

    p.stop('a', D);
    sealB(p, ctx, ALL_STEMS, ['gain']);
    sealB(p, ctx, ['guitar'], ['pan']);
    sealB(p, ctx, ['vocals', 'other'], ['echo', 'reverb']);
    return p.finish(
      'A 的吉他与钢琴按 1/8 硬左右交替、相位相反，echo 0.45 加逐次衰减的抽头一路打乒乓（每 4 小节 8 次，随窗口延长），B 进后一小节归中。',
      [
        'a-guitar-eighth-hard-lr',
        'a-piano-opposite-phase',
        'guitar-taps-scale-with-bars',
        'echo-0p45-tape-tone',
        'b-sways-then-centers',
      ],
    );
  },
};

/**
 * 28 反向涌：B 人声/吉他各挂一段 2 小节反向切片，增益指数渐强；
 * A 低通下潜、声像退开；2 小节处 impact + sub 落点，B 其余声部同拍进。
 */
const reverseSwell: V3Recipe = {
  id: 'reverse-swell',
  name: '反向涌',
  family: 'space',
  blurb: 'B 的人声/吉他反向切片两小节渐强，A 低通下潜退场，impact 后 B 全开。',
  styles: ['cinematic', 'pop'],
  bpm: ['same', 'close'],
  energy: [0.4, 0.95],
  vocal: [0.3, 0.9],
  bars: [4, 8, 12],
  signature: [
    'b-vocal-guitar-reverse-2bar',
    'reverse-slices-tile-until-drop',
    'reverse-slice-exponential-swell',
    'a-lowpass-dive-exit',
    'impact-and-sub-on-swell-end',
    'b-band-opens-at-drop',
  ],
  build(ctx) {
    const { at, D } = grid(ctx, 4);
    const p = builder(ctx, 'reverse-swell', 'space', ctx.bars);
    const swellEnd = at(2.0);

    // B 的反向素材按 2 小节一段平铺到落点为止：长窗口是「一段接一段涌上来」，
    // 不是把同一段渐强拖成一条长线。
    const seg = ctx.barSec * 2;
    const segCount = Math.max(1, Math.round(swellEnd / seg));
    for (let i = 0; i < segCount; i += 1) {
      const t0 = i * seg;
      const dur = Math.min(seg, swellEnd - t0);
      if (dur < 0.05) continue;
      p.slice('b', 'vocals', t0, ctx.barSec * 2, dur, {
        gain: 0.95,
        reverse: true,
        pan: -0.15,
      });
      p.slice('b', 'guitar', t0, ctx.barSec * 1.5, dur, {
        gain: 0.7,
        reverse: true,
        pan: -0.2,
      });
    }

    p.points('b', 'vocals', 'gain', [
      { t: at(0), v: 0.02, curve: 'exp' },
      { t: swellEnd, v: 1 },
      { t: D, v: 1 },
    ]);
    p.points('b', 'guitar', 'gain', [
      { t: at(0), v: 0.01, curve: 'exp' },
      { t: swellEnd, v: 0.9 },
      { t: D, v: 1 },
    ]);
    sweep(p, 'b', ['drums', 'bass', 'other', 'piano'], 'gain', [
      { t: at(0), v: 0 },
      { t: swellEnd - 0.02, v: 0 },
      { t: swellEnd + 0.02, v: 1 },
      { t: D, v: 1 },
    ]);
    p.points('b', 'vocals', 'lp', [
      { t: at(0), v: 20_000, curve: 'exp' },
      { t: at(1.6), v: 11_000 },
      { t: at(2.4), v: 20_000 },
      { t: D, v: 20_000 },
    ]);
    p.points('b', 'guitar', 'hp', [
      { t: at(0), v: 20, curve: 'exp' },
      { t: at(1.6), v: 260 },
      { t: at(2.4), v: 20 },
      { t: D, v: 20 },
    ]);
    p.points('b', 'guitar', 'lp', [
      { t: at(0), v: 20_000, curve: 'exp' },
      { t: at(1.6), v: 7000 },
      { t: at(2.6), v: 20_000 },
      { t: D, v: 20_000 },
    ]);
    sweep(p, 'b', ['vocals', 'guitar', 'other'], 'reverb', [
      { t: at(0), v: 0.5 },
      { t: at(3.2), v: 0 },
      { t: D, v: 0 },
    ]);
    sweep(p, 'b', ['vocals', 'guitar', 'other'], 'echo', [
      { t: at(0), v: 0.3 },
      { t: at(3.2), v: 0 },
      { t: D, v: 0 },
    ]);
    p.points('b', '*', 'width', [
      { t: at(0), v: 0.32 },
      { t: at(2.6), v: 1 },
      { t: D, v: 1 },
    ]);
    p.points('b', 'vocals', 'pan', [
      { t: at(0), v: -0.25 },
      { t: at(2.8), v: 0 },
      { t: D, v: 0 },
    ]);

    // A：低通下潜、声像退开，3.0 小节前收干净。
    sweep(p, 'a', ALL_STEMS, 'gain', [
      { t: at(0), v: 1 },
      { t: at(1.2), v: 1 },
      { t: at(3.0), v: 0 },
    ]);
    sweep(p, 'a', ALL_STEMS, 'lp', [
      { t: at(0), v: 20_000, curve: 'exp' },
      { t: at(2.8), v: 1200 },
    ]);
    sweep(p, 'a', ALL_STEMS, 'hp', [
      { t: at(0), v: 20, curve: 'exp' },
      { t: at(2.0), v: 90 },
    ]);
    p.points('a', 'vocals', 'pan', [
      { t: at(0), v: 0 },
      { t: at(2.6), v: -0.35 },
    ]);
    p.points('a', '*', 'width', [
      { t: at(0), v: 1 },
      { t: at(2.6), v: 0.5 },
    ]);

    p.synth(at(0), Math.max(0.05, swellEnd), 'noise-riser', { gain: 0.1 });
    p.synth(swellEnd, 0.5, 'impact', { gain: 0.35 });
    p.synth(swellEnd, ctx.beatSec, 'sub-drop', { gain: 0.4, fromHz: 60, toHz: 35 });

    p.stop('a', D);
    sealB(p, ctx, ALL_STEMS, ['gain']);
    sealB(p, ctx, ['vocals', 'guitar'], ['lp']);
    sealB(p, ctx, ['guitar'], ['hp']);
    sealB(p, ctx, ['vocals', 'guitar', 'other'], ['reverb', 'echo']);
    sealB(p, ctx, ['vocals'], ['pan']);
    return p.finish(
      'B 的人声与吉他挂 2 小节一段的反向切片、逐段接续涌到落点，A 低通下潜退开，落点处 impact 与 sub 一起砸下。',
      [
        'b-vocal-guitar-reverse-2bar',
        'reverse-slices-tile-until-drop',
        'reverse-slice-exponential-swell',
        'a-lowpass-dive-exit',
        'impact-and-sub-on-swell-end',
        'b-band-opens-at-drop',
      ],
    );
  },
};

/**
 * 29 升音冲击：噪声 riser 铺两小节，A 高通 20→6k 上扫、宽度收窄、声像上移；
 * 落点 impact + sub，B 六轨同拍全开，宽度从 0.28 绽放。
 */
const riserImpact: V3Recipe = {
  id: 'riser-impact',
  name: '升音冲击',
  family: 'space',
  blurb: '两小节噪声 riser 叠 A 的高通上扫与宽度收窄，落点 impact + sub 后 B 全开。',
  styles: ['cinematic', 'house', 'techno'],
  bpm: ['same', 'close', 'double'],
  energy: [0.65, 1],
  vocal: [0, 0.5],
  bars: [4, 8, 12],
  signature: [
    'noise-riser-until-67pct',
    'a-highpass-20-to-6k-upsweep',
    'a-width-narrows-to-0p2',
    'drop-at-67pct-of-window',
    'impact-and-sub-on-drop',
    'b-width-bloom-0p28-to-1',
  ],
  build(ctx) {
    const { at, D } = grid(ctx, 4);
    const p = builder(ctx, 'riser-impact', 'space', ctx.bars);
    // 落点压在 67.5% 窗口：长窗口留足 riser，A 不会 50% 就没了，B 也不是最后一刻才响。
    const drop = at(2.7);

    sweep(p, 'a', ALL_STEMS, 'hp', [
      { t: at(0), v: 20, curve: 'exp' },
      { t: drop, v: 6000 },
    ]);
    sweep(p, 'a', ALL_STEMS, 'lp', [
      { t: at(0), v: 20_000, curve: 'exp' },
      { t: drop, v: 9000 },
    ]);
    sweep(p, 'a', ALL_STEMS, 'gain', [
      { t: at(0), v: 1 },
      { t: at(2.55), v: 1 },
      { t: drop, v: 0.4 },
      { t: drop + 0.03, v: 0 },
    ]);
    p.points('a', 'vocals', 'pan', [
      { t: at(0), v: -0.25 },
      { t: drop, v: 0.25 },
    ]);
    p.points('a', '*', 'width', [
      { t: at(0), v: 1 },
      { t: drop, v: 0.2 },
    ]);

    sweep(p, 'b', ALL_STEMS, 'gain', [
      { t: at(0), v: 0 },
      { t: drop - 0.004, v: 0 },
      { t: drop, v: 1 },
      { t: D, v: 1 },
    ]);
    sweep(p, 'b', ALL_STEMS, 'hp', [
      { t: drop, v: 60, curve: 'exp' },
      { t: at(3.1), v: 20 },
      { t: D, v: 20 },
    ]);
    sweep(p, 'b', ['vocals', 'other'], 'echo', [
      { t: drop, v: 0.24 },
      { t: at(3.8), v: 0 },
      { t: D, v: 0 },
    ]);
    sweep(p, 'b', ['vocals', 'other'], 'reverb', [
      { t: drop, v: 0.36 },
      { t: at(3.9), v: 0 },
      { t: D, v: 0 },
    ]);
    p.points('b', 'vocals', 'pan', [
      { t: drop, v: 0.15 },
      { t: at(3.7), v: 0 },
      { t: D, v: 0 },
    ]);
    p.points('b', '*', 'width', [
      { t: drop, v: 0.28 },
      { t: at(3.4), v: 1 },
      { t: D, v: 1 },
    ]);

    p.synth(at(0), Math.max(0.05, drop), 'noise-riser', { gain: 0.34 });
    p.synth(drop, 0.6, 'impact', { gain: 0.28 });
    p.synth(drop, ctx.beatSec * 1.5, 'sub-drop', { gain: 0.28, fromHz: 60, toHz: 34 });

    p.stop('a', D);
    sealB(p, ctx, ALL_STEMS, ['gain', 'hp']);
    sealB(p, ctx, ['vocals', 'other'], ['echo', 'reverb']);
    sealB(p, ctx, ['vocals'], ['pan']);
    return p.finish(
      '噪声 riser 与 A 的高通上扫一起把能量抬到 2/3 窗口处，落点 impact + sub 砸下，B 六轨同拍全开并向外绽放。',
      [
        'noise-riser-until-67pct',
        'a-highpass-20-to-6k-upsweep',
        'a-width-narrows-to-0p2',
        'drop-at-67pct-of-window',
        'impact-and-sub-on-drop',
        'b-width-bloom-0p28-to-1',
      ],
    );
  },
};

/**
 * 30 静默落：落点前 1 拍 A 六轨 5 ms 硬切，B 此时仍为 0，形成真正的静音段；
 * 下拍 B 六轨同拍全开 + impact，宽度从 0.5 展开。
 */
const silenceDrop: V3Recipe = {
  id: 'silence-drop',
  name: '静默落',
  family: 'space',
  blurb: '落点前一拍双 deck 真静音，下拍 B 六轨同拍全开，impact 砸在静默之后。',
  styles: ['trap', 'hiphop'],
  bpm: ['same', 'close'],
  energy: [0.55, 1],
  vocal: [0, 0.5],
  bars: [3, 4],
  signature: [
    'one-beat-true-silence-both-decks',
    'a-hard-cut-at-1p75-bar',
    'b-six-stem-simultaneous-drop',
    'impact-after-silence',
    'a-filter-closes-into-cut',
  ],
  build(ctx) {
    const { at, D } = grid(ctx, 3);
    const p = builder(ctx, 'silence-drop', 'space', ctx.bars);
    const drop = at(2.0);
    const sil = drop - ctx.beatSec;

    // A：静音前把低通收到 2.2k、高通抬到 180，然后整组 5 ms 断。
    sweep(p, 'a', ALL_STEMS, 'lp', [
      { t: at(0), v: 20_000, curve: 'exp' },
      { t: sil, v: 2200 },
    ]);
    sweep(p, 'a', ALL_STEMS, 'hp', [
      { t: at(0), v: 20, curve: 'exp' },
      { t: sil, v: 180 },
    ]);
    p.points('a', 'vocals', 'echo', [
      { t: at(0), v: 0 },
      { t: at(1.0), v: 0.12 },
      { t: sil, v: 0.2 },
    ]);
    p.points('a', 'vocals', 'pan', [
      { t: at(0), v: 0 },
      { t: sil, v: -0.3 },
    ]);
    p.points('a', '*', 'width', [
      { t: at(0), v: 1 },
      { t: sil, v: 0.6 },
    ]);
    slam(p, 'a', ALL_STEMS, sil);

    // B：落点之前一直是 0，静音段里没有任何声音；下拍六轨齐开。
    sweep(p, 'b', ALL_STEMS, 'gain', [
      { t: at(0), v: 0 },
      { t: drop - 0.004, v: 0 },
      { t: drop, v: 1 },
      { t: D, v: 1 },
    ]);
    sweep(p, 'b', ['vocals', 'other'], 'reverb', [
      { t: drop, v: 0.32 },
      { t: at(2.9), v: 0 },
      { t: D, v: 0 },
    ]);
    sweep(p, 'b', ['vocals', 'other'], 'echo', [
      { t: drop, v: 0.22 },
      { t: at(2.8), v: 0 },
      { t: D, v: 0 },
    ]);
    p.points('b', 'vocals', 'pan', [
      { t: drop, v: -0.32 },
      { t: at(2.7), v: 0 },
      { t: D, v: 0 },
    ]);
    p.points('b', '*', 'width', [
      { t: drop, v: 0.5 },
      { t: at(2.8), v: 1 },
      { t: D, v: 1 },
    ]);

    p.synth(drop, 0.03, 'click', { gain: 0.14 });
    p.synth(drop, 0.5, 'impact', { gain: 0.25 });

    p.stop('a', D);
    sealB(p, ctx, ALL_STEMS, ['gain']);
    sealB(p, ctx, ['vocals', 'other'], ['reverb', 'echo']);
    sealB(p, ctx, ['vocals'], ['pan']);
    return p.finish(
      'A 在落点前一拍整组切断、B 仍为 0，留出一拍真正的静音；下拍 B 六轨齐开、impact 落在静默之后。',
      [
        'one-beat-true-silence-both-decks',
        'a-hard-cut-at-1p75-bar',
        'b-six-stem-simultaneous-drop',
        'impact-after-silence',
        'a-filter-closes-into-cut',
      ],
    );
  },
};

export const SPACE_RECIPES: V3Recipe[] = [
  echoThrow,
  reverbWash,
  delayPingpong,
  reverseSwell,
  riserImpact,
  silenceDrop,
];

export default SPACE_RECIPES;
