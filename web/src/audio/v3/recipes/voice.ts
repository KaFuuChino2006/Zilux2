/**
 * V3 voice 族：人声切片与立体声场面。
 *
 * 这七条不靠滤波/硬切区分，卖点是「人声怎么被切、怎么对答、怎么加倍」以及
 * 「声部在立体声场里怎么摆」。所有参数都在计划层表达，执行器只认 slice /
 * rate / pan / width / loop 这些事件与自动化。
 *
 * 收尾约定：A 一律 stop；B 的 gain/pan/width/rate 在 durationSec 回到默认
 * （1 / 0 / 1 / 1），不留残余声像或宽度。
 */

import { builder, RHYTHM_FIRST } from './helpers';
import type { SixStem, V3BuildContext, V3Recipe, V3RecipePlan } from '../types';

/** 除人声外的器乐床，31/32/33 用来做交叉淡入。 */
const BED: readonly SixStem[] = ['drums', 'bass', 'other', 'guitar', 'piano'];

/**
 * 长窗口把交换段拉到窗口的 60%，短窗口保持原来的设计。
 * 8 小节在 90/128 BPM 约 21.3/15.0 秒；174 BPM 约 11.0 秒，已接近 12 秒下限。
 */
function handoffBars(bars: number, shortBars: number): number {
  return bars >= 6 ? Math.max(shortBars, Math.ceil(bars * 0.6)) : shortBars;
}

/**
 * 31 人声对答：两拍一轮，A 问 B 答。
 * A 的切片与 B 的切片严格落在同一条两拍网格上；短窗口交替两小节，
 * 长窗口一直交替到 60% 窗口，器乐床在开头两小节先完成交叉。
 */
function buildVocalCallResponse(ctx: V3BuildContext): V3RecipePlan {
  const b = builder(ctx, 'vocal-call-response', 'voice', ctx.bars);
  const slotSec = ctx.beatSec * 2;
  const tradeBars = handoffBars(ctx.bars, 2);
  const tradeEnd = Math.min(ctx.durationSec, ctx.barSec * tradeBars);
  const slots = Math.max(2, Math.floor(tradeEnd / slotSec));

  for (let i = 0; i < slots; i += 1) {
    const at = i * slotSec;
    const dur = Math.min(slotSec, tradeEnd - at);
    if (dur <= 0.01) continue;
    if (i % 2 === 0 || (slots >= 4 && i === slots - 1)) {
      // A 的问句：两拍人声切片，略偏左，强调「一个人先开口」。
      // 最后一格也留给 A，让歌词末句唱到换手点，B 再从下一小节接管。
      b.slice('a', 'vocals', at, at, dur, { gain: 0.45, pan: -0.15 });
    } else {
      // B 的答句：同一网格的后两拍，居中，形成 call/response。
      b.slice('b', 'vocals', at, at, dur, { gain: 0.45 });
    }
  }

  const bedEnd = Math.min(tradeEnd, ctx.barSec * 2);
  for (const stem of BED) {
    b.ramp('a', stem, 'gain', 0, bedEnd, 1, 0);
    b.ramp('b', stem, 'gain', 0, bedEnd, 0, 1);
  }

  // 长窗口里对答持续到 60% 窗口，A 在末句后退出，B 继续把剩余段落唱满。
  for (let at = tradeEnd; at < ctx.durationSec - 0.01; at += ctx.barSec) {
    const dur = Math.min(ctx.barSec, ctx.durationSec - at);
    b.slice('b', 'vocals', at, (at - tradeEnd), dur, { gain: 0.58 });
  }

  b.stop('a', tradeEnd);

  return b.finish(
    'A/B 每两拍一问一答，长窗口持续到 60% 才由 B 接管；器乐床在前两小节先完成交叉。',
    [
      'vocal-call-2beat-slices',
      'vocal-response-2beat-slices',
      'instrumental-bed-2bar-crossfade',
      'alternating-4-slot-cycle',
      'call-response-spans-to-60pct',
    ],
  );
}

/**
 * 32 人声阶梯：A 的 1/16 切片连续加速。
 * 切片按十六分音符排满交换段，rate 从 1 线性升到 1.5；长窗口把阶梯拉到
 * 60% 窗口，B 人声在阶梯结束的下拍进入，避免和阶梯尾巴抢拍。
 */
function buildVocalChopLadder(ctx: V3BuildContext): V3RecipePlan {
  const b = builder(ctx, 'vocal-chop-ladder', 'voice', ctx.bars);
  const sixteenth = ctx.beatSec / 4;
  const ladderBars = handoffBars(ctx.bars, Math.max(1, Math.min(2, ctx.bars - 1)));
  const ladderEnd = Math.min(ctx.durationSec, ladderBars * ctx.barSec);
  const steps = Math.max(1, Math.floor(ladderEnd / sixteenth));

  for (let i = 0; i < steps; i += 1) {
    const at = i * sixteenth;
    const progress = steps <= 1 ? 1 : i / (steps - 1);
    const rate = 1 + 0.5 * progress;
    // 反复切同一个两拍乐句，rate 越高切片越短，形成阶梯式加速。
    b.slice('a', 'vocals', at, (i % 8) * sixteenth, sixteenth, {
      gain: 0.55,
      rate,
      pan: -0.1,
    });
  }

  for (const stem of BED) {
    b.ramp('a', stem, 'gain', 0, Math.min(ladderEnd, ctx.barSec * 2), 1, 0);
    b.ramp('b', stem, 'gain', 0, Math.min(ctx.durationSec, ctx.barSec), 0, 0.9);
  }

  // B 人声在下拍进，覆盖阶梯之后的剩余小节；长窗口的阶梯本身已拉到 60%。
  for (let at = ladderEnd; at < ctx.durationSec - 0.01; at += ctx.barSec) {
    const dur = Math.min(ctx.barSec, ctx.durationSec - at);
    b.slice('b', 'vocals', at, (at - ladderEnd), dur, { gain: 1 });
  }

  b.stop('a', ladderEnd);

  return b.finish(
    'A 的十六分人声切片从原速一路提到 1.5 倍，长窗口把阶梯拉到 60%；B 在阶梯落地的下拍接住。',
    [
      'vocal-chop-16th-grid',
      'slice-rate-1-to-1.5',
      'b-vocal-downbeat-entry',
      'ladder-spans-to-60pct',
      'a-vocal-holds-until-handoff',
    ],
  );
}

/**
 * 33 人声叠句：A 与 B 重叠一段，B 用 1/8 延迟复制 A 的句子。
 * A 每 1/8 切一片，B 在 1/8 后切同一 offset，形成加倍；长窗口把重叠拉到
 * 60%，A 退后 B 先让延迟尾巴响完，再接成主唱。
 */
function buildVocalDouble(ctx: V3BuildContext): V3RecipePlan {
  const b = builder(ctx, 'vocal-double', 'voice', ctx.bars);
  const eighth = ctx.beatSec / 2;
  const overlapBars = handoffBars(ctx.bars, Math.max(1, Math.min(2, ctx.bars - 1)));
  const overlapEnd = Math.min(ctx.durationSec, ctx.barSec * overlapBars);
  const steps = Math.max(1, Math.floor(overlapEnd / eighth));

  for (let i = 0; i < steps; i += 1) {
    const at = i * eighth;
    b.slice('a', 'vocals', at, at, eighth, { gain: 0.34, pan: -0.25 });
    if (at + eighth * 2 <= ctx.durationSec + 0.001) {
      b.slice('b', 'vocals', at + eighth, at, eighth, {
        gain: 0.27,
        pan: 0.2,
      });
    }
  }

  for (const stem of BED) {
    b.ramp('a', stem, 'gain', 0, Math.min(overlapEnd, ctx.barSec * 2), 1, 0);
    b.ramp('b', stem, 'gain', 0, Math.min(ctx.durationSec, ctx.barSec), 0, 0.9);
  }

  // A 退出后，B 先让 1/8 延迟尾巴响完，再从延迟尾巴的终点接主唱；最后一片 pan 归 0。
  const leadStart = Math.min(ctx.durationSec, overlapEnd + eighth);
  for (let at = leadStart; at < ctx.durationSec - 0.01; at += ctx.barSec) {
    const dur = Math.min(ctx.barSec, ctx.durationSec - at);
    b.slice('b', 'vocals', at, (at - overlapEnd), dur, { gain: 0.56 });
  }

  b.stop('a', overlapEnd);

  return b.finish(
    'A 的句子被 B 以 1/8 延迟复制成双层人声；长窗口重叠到 60% 后 A 退出，B 等延迟尾巴落定再接成主唱。',
    [
      'vocal-overlap-scales-to-60pct',
      'b-vocal-1/8-delay-double',
      'a-vocal-exit-after-long-overlap',
      'eighth-note-stack',
      'delay-double-through-window',
    ],
  );
}

/**
 * 34 和声堆叠：A 的 guitar/piano 用 loop slice 冻结，长窗口一直冻结到 60%
 * 窗口；A 人声也保留到那里，随后释放循环、B 主歌接上，器乐床提前两小节铺开。
 */
function buildHarmonyStack(ctx: V3BuildContext): V3RecipePlan {
  const b = builder(ctx, 'harmony-stack', 'voice', ctx.bars);
  const bar = ctx.barSec;
  const releaseBars = handoffBars(ctx.bars, 2);
  const releaseAt = Math.min(ctx.durationSec, bar * releaseBars);
  const releaseEnd = Math.min(ctx.durationSec, releaseAt + bar * 0.5);
  const bedEnd = Math.min(releaseAt, bar * 2);

  // 冻结和声垫：用逐小节重复的普通 slice 拼出“loop”效果，而不是 loop:true。
  // loop source 没有自带的结束点，长窗口会把 b.stop('a', releaseEnd) 当“早期 stop”忽略，
  // 结果 A 静音后 guitar/piano 的 source 仍无限循环；这里让每片都在 releaseAt 前自然结束。
  for (let at = 0; at < releaseAt - 0.01; at += bar) {
    const dur = Math.min(bar, Math.max(0.01, releaseAt - at));
    b.slice('a', 'guitar', at, 0, dur, { gain: 0.9, pan: -0.2 });
    b.slice('a', 'piano', at, 0, dur, { gain: 0.85, pan: 0.2 });
  }

  // A 的节奏床先让位，人声和冻结和声留到换手点。
  for (const stem of ['drums', 'bass', 'other'] as const) {
    b.ramp('a', stem, 'gain', 0, bedEnd, 1, 0);
  }
  b.hold('a', 'vocals', 'gain', 1, 0, releaseAt);
  b.ramp('a', 'vocals', 'gain', releaseAt, releaseEnd, 1, 0);
  for (const stem of ['guitar', 'piano'] as const) {
    b.hold('a', stem, 'gain', 1, 0, releaseAt);
    b.ramp('a', stem, 'gain', releaseAt, releaseEnd, 1, 0);
  }

  // B 器乐不等到最后：前两小节就铺满，B 人声等 A 收声后再接主歌。
  for (const stem of BED) {
    b.ramp('b', stem, 'gain', 0, bedEnd, 0, 1);
  }

  for (let at = releaseEnd; at < ctx.durationSec - 0.01; at += bar) {
    const dur = Math.min(bar, ctx.durationSec - at);
    b.slice('b', 'vocals', at, (at - releaseEnd), dur, { gain: 0.95 });
  }
  const stackDur = Math.min(bar, Math.max(0.01, ctx.durationSec - releaseEnd));
  if (stackDur > 0.01) {
    b.slice('b', 'guitar', releaseEnd, 0, stackDur, { gain: 0.65 });
    b.slice('b', 'piano', releaseEnd, 0, stackDur, { gain: 0.6 });
  }

  b.stop('a', releaseEnd);

  return b.finish(
    'A 的吉他与钢琴被 loop 冻结成和声垫，人声保留到 60% 窗口；随后释放循环，B 主歌在 A 收声后接上，器乐床提前铺开。',
    [
      'guitar-piano-loop-freeze',
      'loop-slice-1bar',
      'b-verse-stack',
      'loop-release-at-60pct',
      'a-vocal-holds-60pct',
      'b-bed-early-entry',
    ],
  );
}

/**
 * 35 声部乒乓：A 的 guitar 与 B 的 piano 每 1/8 硬换一边。
 * pan 在 ±1 之间以 3 ms 斜坡切换，位置是硬的但不产生爆音；短窗口两小节后
 * B 归中，长窗口把乒乓拉到 60% 窗口，B 器乐在开头一小节就进来。
 */
function buildPingpongPan(ctx: V3BuildContext): V3RecipePlan {
  const b = builder(ctx, 'pingpong-pan', 'voice', ctx.bars);
  const eighth = ctx.beatSec / 2;
  const declick = 0.003;
  const bounceEnd = Math.min(ctx.durationSec, ctx.barSec * handoffBars(ctx.bars, 2));
  const steps = Math.max(1, Math.floor(bounceEnd / eighth));

  for (let i = 0; i < steps; i += 1) {
    const at = i * eighth;
    const left = i % 2 === 0;
    // 在目标点前 3 ms 先钉住上一边，再在目标点落到新一边。
    if (at > declick) {
      b.set('a', 'guitar', 'pan', at - declick, left ? 1 : -1);
      b.set('b', 'piano', 'pan', at - declick, left ? -1 : 1);
    }
    b.set('a', 'guitar', 'pan', at, left ? -1 : 1);
    b.set('b', 'piano', 'pan', at, left ? 1 : -1);
  }

  // 长窗口在 60% 处 B 归中，并保持到结束；A 在归中点上退出。
  const lastB = (steps - 1) % 2 === 0 ? 1 : -1;
  b.set('b', 'piano', 'pan', Math.max(0, bounceEnd - declick), lastB);
  b.set('b', 'piano', 'pan', bounceEnd, 0);
  b.set('b', 'piano', 'pan', ctx.durationSec, 0);
  b.ramp('b', 'piano', 'gain', 0, Math.min(ctx.durationSec, ctx.barSec), 0, 1);
  b.set('b', 'piano', 'gain', ctx.durationSec, 1);
  b.ramp('a', 'guitar', 'gain', 0, bounceEnd, 1, 0);
  b.stop('a', bounceEnd);

  return b.finish(
    'A 吉他与 B 钢琴每 1/8 在 -1/+1 之间硬换边，长窗口一直弹到 60% 才由 B 收回中央；A 停，B 留在中间。',
    [
      'eighth-note-pingpong-pan',
      'hard-left-right-alternation',
      'b-pan-center-after-long-bounce',
      'stereo-bounce',
      'pan-bounce-spans-to-60pct',
      'b-gain-early-entry',
    ],
  );
}

/**
 * 36 立体声绽放：A 的宽度从 1 收到 0（单声道），B 从 0 开到 1；
 * B 另有一层 12 ms 延迟的 guitar/piano 切片，借 Haas 效应把宽度撑开。
 * 长窗口把宽度变化拉到 60%，B 器乐在开头两小节先推起来；收尾宽度精确回 1。
 */
function buildWidthBloom(ctx: V3BuildContext): V3RecipePlan {
  const b = builder(ctx, 'width-bloom', 'voice', ctx.bars);
  const end = ctx.durationSec;
  const bloomEnd = Math.min(end, ctx.barSec * handoffBars(ctx.bars, 2));
  const haas = 0.012;

  b.ramp('a', '*', 'width', 0, bloomEnd, 1, 0);
  b.set('a', '*', 'width', end, 0);
  b.ramp('a', '*', 'gain', Math.max(0, end - 0.05), end, 1, 0);
  b.stop('a', end);

  b.ramp('b', '*', 'width', 0, bloomEnd, 0, 1);
  b.set('b', '*', 'width', end, 1);
  b.ramp('b', '*', 'gain', 0, Math.min(end, ctx.barSec * 2), 0, 1);
  b.set('b', '*', 'gain', end, 1);

  // Haas 切片按小节铺满窗口：每个切片都比 B 干声晚 12 ms，左右各一层。
  for (let at = haas; at < end - 0.01; at += ctx.barSec) {
    const dur = Math.min(ctx.barSec, end - at);
    const offset = at - haas;
    b.slice('b', 'guitar', at, offset, dur, { gain: 0.5, pan: -0.8 });
    b.slice('b', 'piano', at, offset, dur, { gain: 0.45, pan: 0.8 });
  }

  return b.finish(
    'A 收到单声道、B 从单声道绽开到全宽；长窗口把宽度变化拉到 60%，12 ms Haas 切片逐小节铺开，收尾宽度精确回 1。',
    [
      'width-a-1-to-0-mono',
      'width-b-0-to-1-bloom',
      'haas-12ms-delayed-slices',
      'stereo-width-finale',
      'width-bloom-spans-to-60pct',
      'width-gain-early-entry',
    ],
  );
}

/**
 * 40 琶音入场：B 六轨严格按 drums→bass→other→guitar→piano→vocals 的顺序，
 * 每 1/16 进一轨；A 用同一顺序、同一时刻逐轨退。顺序由 RHYTHM_FIRST 固定，
 * 验收可以直接对时间戳断言。
 */
function buildArpeggioEntry(ctx: V3BuildContext): V3RecipePlan {
  const b = builder(ctx, 'arpeggio-entry', 'voice', ctx.bars);
  const step = ctx.beatSec / 4;
  const pass = RHYTHM_FIRST.length * step;
  const end = ctx.durationSec;

  // 第一遍上行：六轨按固定顺序每 1/16 进一轨，A 同刻逐轨退。
  RHYTHM_FIRST.forEach((stem, i) => {
    const at = i * step;
    const dur = Math.min(step * 2, end - at);
    if (dur > 0.01) {
      b.slice('b', stem, at, i * step, dur, { gain: 0.9 });
      b.slice('a', stem, at, i * step, dur, { gain: 0.9 });
    }
    b.ramp('b', stem, 'gain', at, Math.min(end, at + step), 0, 1);
    b.ramp('a', stem, 'gain', at, Math.min(end, at + step * 2), 1, 0);
  });

  // 第二遍下行：同一批轨反序再走一遍，硬甩左右，A 在第二遍结束时停。
  RHYTHM_FIRST.slice()
    .reverse()
    .forEach((stem, i) => {
      const at = pass + i * step;
      const dur = Math.min(step * 1.7, end - at);
      if (dur <= 0.01) return;
      b.slice('b', stem, at, (RHYTHM_FIRST.length - 1 - i) * step, dur, {
        gain: 0.55,
        pan: i % 2 === 0 ? -0.55 : 0.55,
      });
      b.synth(at, Math.min(0.03, step * 0.4), 'click', { gain: 0.05, pan: i % 2 === 0 ? -0.3 : 0.3 });
    });
  b.stop('a', Math.min(end, pass * 2));

  // 余下窗口继续用 B 的短切片做琶音床，避免 8s 过渡后半段退化成普通淡入。
  let t = pass * 2;
  let cycle = 0;
  while (t + pass <= end * 0.82) {
    RHYTHM_FIRST.forEach((stem, i) => {
      b.slice('b', stem, t + i * step, ((cycle + i) % RHYTHM_FIRST.length) * step * 2, step * 1.4, {
        gain: cycle % 2 === 0 ? 0.5 : 0.32,
        pan: i % 2 === 0 ? -0.38 : 0.38,
      });
    });
    t += pass;
    cycle += 1;
  }

  return b.finish(
    'B 六轨按鼓、贝斯、其他、吉他、钢琴、人声固定顺序每 1/16 上行进一轨，再反序下行硬甩左右；A 在两遍后停，B 用同一批短切片继续铺琶音床到窗口末。',
    [
      'fixed-stem-order-drums-bass-other-guitar-piano-vocals',
      'sixteenth-note-two-pass-up-down',
      'hard-pan-on-descending-pass',
      'b-arpeggio-slice-bed',
      'a-stops-after-two-passes',
    ],
  );
}

export const vocalCallResponse: V3Recipe = {
  id: 'vocal-call-response',
  name: '人声对答',
  family: 'voice',
  blurb: 'A 两拍问、B 两拍答，长窗口交换段拉到 60%，器乐床先交叉。',
  styles: ['pop', 'hiphop'],
  bpm: ['same', 'close', 'half'],
  energy: [0.4, 0.85],
  vocal: [0.4, 1],
  bars: [8, 6, 4, 2],
  signature: [
    'vocal-call-2beat-slices',
    'vocal-response-2beat-slices',
    'instrumental-bed-2bar-crossfade',
    'alternating-4-slot-cycle',
    'call-response-spans-to-60pct',
  ],
  build: buildVocalCallResponse,
};

export const vocalChopLadder: V3Recipe = {
  id: 'vocal-chop-ladder',
  name: '人声阶梯',
  family: 'voice',
  blurb: 'A 的 1/16 人声切片 rate 1→1.5，长窗口阶梯拉到 60%，B 在下拍接。',
  styles: ['pop', 'house'],
  bpm: ['same', 'close', 'double'],
  energy: [0.55, 0.95],
  vocal: [0.3, 0.9],
  bars: [8, 6, 4, 3],
  signature: [
    'vocal-chop-16th-grid',
    'slice-rate-1-to-1.5',
    'b-vocal-downbeat-entry',
    'ladder-spans-to-60pct',
    'a-vocal-holds-until-handoff',
  ],
  build: buildVocalChopLadder,
};

export const vocalDouble: V3Recipe = {
  id: 'vocal-double',
  name: '人声叠句',
  family: 'voice',
  blurb: 'A/B 人声重叠到 60% 窗口，B 以 1/8 延迟加倍后接主唱。',
  styles: ['pop', 'house'],
  bpm: ['same', 'close'],
  energy: [0.4, 0.8],
  vocal: [0.5, 1],
  bars: [8, 6, 4, 3, 2],
  signature: [
    'vocal-overlap-scales-to-60pct',
    'b-vocal-1/8-delay-double',
    'a-vocal-exit-after-long-overlap',
    'eighth-note-stack',
    'delay-double-through-window',
  ],
  build: buildVocalDouble,
};

export const harmonyStack: V3Recipe = {
  id: 'harmony-stack',
  name: '和声堆叠',
  family: 'voice',
  blurb: 'A 的 guitar/piano 冻结到 60% 窗口，B 器乐先铺，A 收声后 B 主歌接上。',
  styles: ['rock', 'pop'],
  bpm: ['same', 'close', 'half'],
  energy: [0.3, 0.7],
  vocal: [0.3, 0.8],
  bars: [8, 6, 4, 3],
  signature: [
    'guitar-piano-loop-freeze',
    'loop-slice-1bar',
    'b-verse-stack',
    'loop-release-at-60pct',
    'a-vocal-holds-60pct',
    'b-bed-early-entry',
  ],
  build: buildHarmonyStack,
};

export const pingpongPan: V3Recipe = {
  id: 'pingpong-pan',
  name: '声部乒乓',
  family: 'voice',
  blurb: 'A 吉他 / B 钢琴每 1/8 硬左右交替，长窗口弹到 60% 后 B 归中。',
  styles: ['funk', 'house', 'techno'],
  bpm: ['same', 'close'],
  energy: [0.5, 0.9],
  vocal: [0, 0.35],
  bars: [8, 6, 4, 3],
  signature: [
    'eighth-note-pingpong-pan',
    'hard-left-right-alternation',
    'b-pan-center-after-long-bounce',
    'stereo-bounce',
    'pan-bounce-spans-to-60pct',
    'b-gain-early-entry',
  ],
  build: buildPingpongPan,
};

export const widthBloom: V3Recipe = {
  id: 'width-bloom',
  name: '立体声绽放',
  family: 'voice',
  blurb: 'A 收到单声道，B 从 0 开到全宽；长窗口宽度变化拉到 60%，12 ms Haas 撑开侧向。',
  styles: ['ambient', 'pop'],
  bpm: ['same', 'close', 'half'],
  energy: [0.25, 0.65],
  vocal: [0.2, 0.7],
  bars: [8, 6, 4, 3, 2],
  signature: [
    'width-a-1-to-0-mono',
    'width-b-0-to-1-bloom',
    'haas-12ms-delayed-slices',
    'stereo-width-finale',
    'width-bloom-spans-to-60pct',
    'width-gain-early-entry',
  ],
  build: buildWidthBloom,
};

export const arpeggioEntry: V3Recipe = {
  id: 'arpeggio-entry',
  name: '琶音入场',
  family: 'voice',
  blurb: 'B 六轨按固定顺序每 1/16 上行进一轨，反序下行硬甩左右，再用短切片铺琶音床。',
  styles: ['techno', 'house'],
  bpm: ['same', 'close', 'double'],
  energy: [0.55, 0.95],
  vocal: [0, 0.5],
  bars: [4, 2, 3],
  signature: [
    'fixed-stem-order-drums-bass-other-guitar-piano-vocals',
    'sixteenth-note-two-pass-up-down',
    'hard-pan-on-descending-pass',
    'b-arpeggio-slice-bed',
    'a-stops-after-two-passes',
  ],
  build: buildArpeggioEntry,
};

export const VOICE_RECIPES: V3Recipe[] = [
  vocalCallResponse,
  vocalChopLadder,
  vocalDouble,
  harmonyStack,
  pingpongPan,
  widthBloom,
  arpeggioEntry,
];

export default VOICE_RECIPES;
