/**
 * V3 节奏型手法（9-16、37）：靠切片、门、速率抖动与滚奏制造时间维度的换身。
 *
 * 约定：
 * - 速率类只写 A（backspin / tape-stop / scratch）；B 的 rate 始终为默认 1。
 * - 切片 offset 是相对过渡起点的秒数（0=fadeStart）；A/B 用同一坐标，不要再加 startOffsetSec。
 * - A 在计划内停止；B 收尾回到 gain 1 且不带门或滤波残留。
 */

import type { SixStem, V3BuildContext, V3Recipe } from '../types';
import { ALL_STEMS, builder, eighth, sixteenth, type PlanBuilder } from './helpers';

const barCount = (ctx: V3BuildContext): number => Math.max(2, Math.min(12, Math.round(ctx.bars)));

/**
 * 长窗口的交班小节：把交接推到窗口的 70% 左右；短档保持原来的手法比例。
 * 只用于本身可以自然拉长的手法，短切类（backspin/tape-stop/scratch）不调用。
 */
const handoverBar = (bars: number, ratio = 0.7): number =>
  bars <= 4 ? Math.max(1, bars - 1) : Math.min(bars - 1, Math.ceil(bars * ratio));

const at = (ctx: V3BuildContext, sec: number): number => Math.max(0, Math.min(ctx.durationSec, sec));

function cutA(p: PlanBuilder, when: number, stems: readonly SixStem[] = ALL_STEMS): void {
  for (const stem of stems) p.cut('a', stem, when);
}

function muteB(p: PlanBuilder): void {
  for (const stem of ALL_STEMS) p.set('b', stem, 'gain', 0, 0, 'hold');
}

function openStems(p: PlanBuilder, when: number, stems: readonly SixStem[] = ALL_STEMS, dur = 0.008): void {
  const t0 = at(p.ctx, when);
  const t1 = at(p.ctx, t0 + Math.max(0.004, dur));
  for (const stem of stems) p.ramp('b', stem, 'gain', t0, t1, 0, 1);
}

/** B 切片相对其缓冲起点的偏移。 */

export const RHYTHMIC_RECIPES: V3Recipe[] = [
  {
    id: 'beat-repeat',
    name: '鼓点重复',
    family: 'rhythmic',
    blurb: 'A 鼓按 1/8 切片重复一小节并逐次衰减，B 鼓在下拍接入。',
    styles: ['hiphop', 'funk', 'trap'],
    bpm: ['same', 'close'],
    energy: [0.35, 0.9],
    vocal: [0, 0.8],
    bars: [12, 8, 4],
    signature: ['eighth-drum-slice-loop', 'decaying-repeat-gain', 'one-bar-repeat-window', 'b-entry-after-repeat'],
    build(ctx) {
      const bars = barCount(ctx);
      const p = builder(ctx, 'beat-repeat', 'rhythmic', bars);
      const repeatStart = at(ctx, ctx.barSec);
      // 长档不是只重复一小节：重复窗口跟着窗口扩到 70% 附近，B 在重复段结束时接。
      const repeatEndBar = bars <= 4 ? 2 : handoverBar(bars);
      const repeatEnd = at(ctx, repeatEndBar * ctx.barSec);
      const step = eighth(ctx);
      const count = Math.max(2, Math.round((repeatEnd - repeatStart) / step));
      const loopOffset = 0;
      // 短档仍用原来的 0.86 快速衰减；长档把 64 次重复摊到整段交换期，
      // 衰减率按次数反推，最后一次保留 0.22，否则第 4 小节就衰减到听不见。
      const decay = bars <= 4 ? 0.86 : Math.pow(0.22 / 0.95, 1 / Math.max(1, count - 1));

      // 只把鼓的持续床收掉；切片走 lane.input，绕过 lane.gain 的 stop/fade。
      p.cut('a', 'drums', repeatStart);
      p.repeats('a', 'drums', repeatStart, loopOffset, step, step, count, { gain: 0.95, decay });
      p.fadeOut('a', repeatStart, Math.max(0.01, ctx.barSec / 2), ['bass', 'other', 'guitar', 'piano', 'vocals']);
      // 切片在 repeatEnd 自然结束；再补一个整轨 stop 收掉 A 的持续床与残余切片。
      p.stop('a', repeatEnd);

      muteB(p);
      openStems(p, repeatEnd, ['drums'], 0.004);
      openStems(p, repeatEnd, ['bass', 'other', 'guitar', 'piano', 'vocals'], 0.02);
      p.synth(repeatEnd, 0.12, 'click', { gain: 0.18 });

      return p.finish('把 A 鼓切成 1/8 小块重复一小节并逐次衰减，B 鼓正好在下一拍补上，节奏不断但主语换人。', [
        'eighth-drum-slice-loop',
        'decaying-repeat-gain',
        'one-bar-repeat-window',
        'b-entry-after-repeat',
      ]);
    },
  },
  {
    id: 'loop-roll',
    name: '循环卷',
    family: 'rhythmic',
    blurb: 'A 全混两小节按 1/4→1/8→1/16 加速卷，B 在卷尾接管。',
    styles: ['house', 'techno', 'dnb'],
    bpm: ['same', 'close', 'double'],
    energy: [0.4, 1],
    vocal: [0, 0.8],
    bars: [12, 8, 4],
    signature: ['quarter-eighth-sixteenth-roll', 'two-bar-accelerating-roll', 'six-stem-slice-stack', 'b-entry-after-roll'],
    build(ctx) {
      const bars = barCount(ctx);
      const p = builder(ctx, 'loop-roll', 'rhythmic', bars);
      const rollStart = at(ctx, ctx.barSec);
      // 长档把「两小节加速卷」按同一比例拉长到 70% 窗口，三级加速度不变。
      const rollEndBar = bars <= 4 ? 3 : handoverBar(bars);
      const rollEnd = at(ctx, rollEndBar * ctx.barSec);
      const rollDur = Math.max(ctx.beatSec, rollEnd - rollStart);
      const stage1Dur = rollDur * 0.5;
      const stage2Dur = rollDur * 0.25;
      const stage3Dur = rollDur - stage1Dur - stage2Dur;
      const stage2Start = at(ctx, rollStart + stage1Dur);
      const stage3Start = at(ctx, stage2Start + stage2Dur);
      const quarterCount = Math.max(1, Math.round(stage1Dur / ctx.beatSec));
      const eighthCount = Math.max(1, Math.round(stage2Dur / eighth(ctx)));
      const sixteenthCount = Math.max(1, Math.round(stage3Dur / sixteenth(ctx)));

      // 只把 A 的持续床收掉；切片走 lane.input，绕过 lane.gain 的 stop/fade。
      p.cut('a', '*', rollStart);
      for (const stem of ALL_STEMS) {
        p.repeats('a', stem, rollStart, 0, ctx.beatSec, ctx.beatSec, quarterCount, { gain: 0.45 });
        p.repeats('a', stem, stage2Start, 0, eighth(ctx), eighth(ctx), eighthCount, { gain: 0.4 });
        p.repeats('a', stem, stage3Start, 0, sixteenth(ctx), sixteenth(ctx), sixteenthCount, {
          gain: 0.35,
        });
      }
      p.stop('a', rollEnd);

      muteB(p);
      openStems(p, rollEnd, ALL_STEMS, 0.006);
      p.synth(rollEnd, 0.3, 'impact', { gain: 0.4 });

      return p.finish('A 全混用 1/4、1/8、1/16 三级加速卷两小节，把动能推到卷尾后整体交给 B。', [
        'quarter-eighth-sixteenth-roll',
        'two-bar-accelerating-roll',
        'six-stem-slice-stack',
        'b-entry-after-roll',
      ]);
    },
  },
  {
    id: 'backspin',
    name: '倒转',
    family: 'rhythmic',
    blurb: 'A 速率一拍内从 1 拉到 0，低通同时收死，B 下拍进。',
    styles: ['hiphop', 'trap', 'funk'],
    bpm: ['same', 'close'],
    energy: [0.4, 1],
    vocal: [0, 1],
    bars: [2, 4],
    signature: ['continuous-rate-decay', 'lowpass-closing', 'one-beat-backspin', 'b-entry-at-stop'],
    build(ctx) {
      const bars = barCount(ctx);
      const p = builder(ctx, 'backspin', 'rhythmic', bars);
      // 留最后两拍给 B 落进来；只留一拍时 4 小节短档的 B 仍要到 94% 才出声。
      const spinEnd = at(ctx, Math.max(0, ctx.durationSec - 2 * ctx.beatSec));
      const spinStart = 0;

      p.points('a', '*', 'rate', [
        { t: spinStart, v: 1.06, curve: 'exp' },
        { t: spinEnd, v: 0.05 },
      ]);
      p.points('a', '*', 'lp', [
        { t: spinStart, v: 20_000, curve: 'exp' },
        { t: spinEnd, v: 450 },
      ]);
      p.fadeOut('a', spinStart, Math.max(0.01, spinEnd - spinStart));
      p.stop('a', spinEnd);
      p.synth(spinStart, Math.max(0.01, spinEnd - spinStart), 'vinyl', { gain: 0.09 });

      // B 在减速后段先以低音量垫进来，避免整段只剩一条越来越慢的 A 造成响度断层；
      // 真正的全开仍在转盘停住的下拍。
      p.set('b', '*', 'gain', 0, 0);
      p.ramp('b', '*', 'gain', 0, spinEnd * 0.65, 0, 0.14);
      p.ramp('b', '*', 'gain', spinEnd * 0.65, spinEnd, 0.14, 1);

      return p.finish('整段把 A 的播放速率从 1.06 缓缓压到 0、低通同时收死，像唱盘慢慢断电，B 在停住的下拍接管。', [
        'continuous-full-window-rate-decay',
        'lowpass-closing',
        'long-backspin',
        'b-entry-at-stop',
      ]);
    },
  },
  {
    id: 'tape-stop',
    name: '磁带停',
    family: 'rhythmic',
    blurb: 'A 两拍内速率坠到 0.05、音高下坠，空 1/16 后 B 进。',
    styles: ['pop', 'rock', 'hiphop'],
    bpm: ['same', 'close'],
    energy: [0.35, 0.95],
    vocal: [0, 1],
    bars: [2, 4],
    signature: ['two-beat-tape-deceleration', 'pitch-fall-via-rate', 'one-sixteenth-gap', 'b-entry-after-gap'],
    build(ctx) {
      const bars = barCount(ctx);
      const p = builder(ctx, 'tape-stop', 'rhythmic', bars);
      const stopEnd = at(ctx, ctx.barSec);
      const stopStart = at(ctx, stopEnd - 2 * ctx.beatSec);
      const gapEnd = at(ctx, stopEnd + sixteenth(ctx));

      p.points('a', '*', 'rate', [
        { t: stopStart, v: 1, curve: 'exp' },
        { t: stopEnd, v: 0.05 },
      ]);
      p.points('a', '*', 'lp', [
        { t: stopStart, v: 20_000, curve: 'exp' },
        { t: stopEnd, v: 1_100 },
      ]);
      p.fadeOut('a', stopStart, Math.max(0.01, stopEnd - stopStart));
      p.stop('a', gapEnd);
      p.synth(stopStart, Math.max(0.01, stopEnd - stopStart), 'static', { gain: 0.05 });

      muteB(p);
      openStems(p, gapEnd, ALL_STEMS, 0.006);
      p.points('b', '*', 'hp', [
        { t: gapEnd, v: 900, curve: 'exp' },
        { t: at(ctx, gapEnd + ctx.beatSec), v: 20 },
      ]);
      p.synth(gapEnd, 0.2, 'impact', { gain: 0.35 });

      return p.finish('用两拍把 A 像磁带一样拖停，留一个 1/16 的空洞再让 B 落进来，坠感比硬切更长。', [
        'two-beat-tape-deceleration',
        'pitch-fall-via-rate',
        'one-sixteenth-gap',
        'b-entry-after-gap',
      ]);
    },
  },
  {
    id: 'stutter-gate',
    name: '断奏门',
    family: 'rhythmic',
    blurb: 'A 全轨 1/16 门一小节，B 用同一门型过四拍后打开。',
    styles: ['hiphop', 'techno', 'funk'],
    bpm: ['same', 'close'],
    energy: [0.4, 1],
    vocal: [0, 1],
    bars: [12, 8, 4],
    signature: ['sixteenth-note-stutter-gate', 'fifty-percent-duty', 'a-gate-one-bar', 'b-gate-then-open'],
    build(ctx) {
      const bars = barCount(ctx);
      const p = builder(ctx, 'stutter-gate', 'rhythmic', bars);
      const gateStart = at(ctx, ctx.barSec);
      // 长档把 A 的门拉长到 70% 窗口，B 仍用同一门型只抖一拍就打开。
      const gateEnd = at(ctx, (bars <= 4 ? 2 : handoverBar(bars)) * ctx.barSec);
      const openAt = at(ctx, gateEnd + ctx.beatSec);

      p.gate('a', gateStart, Math.max(0.01, gateEnd - gateStart), sixteenth(ctx), 0.5, ALL_STEMS, { depth: 0 });
      cutA(p, gateEnd);
      p.stop('a', gateEnd);

      muteB(p);
      p.gate('b', gateEnd, Math.max(0.01, ctx.beatSec), sixteenth(ctx), 0.5, ALL_STEMS, { depth: 0 });
      for (const stem of ALL_STEMS) p.set('b', stem, 'gain', openAt, 1);

      return p.finish('A 用 1/16 半分占空的门切一小节，B 接过同一种门型只抖一拍就打开，换身保留同一个呼吸。', [
        'sixteenth-note-stutter-gate',
        'fifty-percent-duty',
        'a-gate-one-bar',
        'b-gate-then-open',
      ]);
    },
  },
  {
    id: 'trance-gate',
    name: '迷幻门',
    family: 'rhythmic',
    blurb: 'B 的 1/16 门占空比从 0.2 渐开到 1，A 同时做低通下扫。',
    styles: ['techno', 'house', 'cinematic'],
    bpm: ['same', 'close', 'half'],
    energy: [0.45, 1],
    vocal: [0, 0.7],
    bars: [12, 8, 4],
    signature: ['sixteenth-trance-gate', 'duty-ramp-to-open', 'lowpass-downsweep', 'b-gate-from-bar-two'],
    build(ctx) {
      const bars = barCount(ctx);
      const p = builder(ctx, 'trance-gate', 'rhythmic', bars);
      const gateStart = at(ctx, ctx.barSec);
      // 长档把 B 的门与 A 的低通下扫一起铺到 70% 窗口，而不是三小节就结束。
      const openAt = at(ctx, (bars <= 4 ? 3 : handoverBar(bars)) * ctx.barSec);
      const sweepEnd = at(ctx, Math.max(gateStart + ctx.barSec, openAt - ctx.barSec));

      p.points('a', '*', 'lp', [
        { t: 0, v: 20_000, curve: 'exp' },
        { t: sweepEnd, v: 300 },
      ]);
      p.fadeOut('a', sweepEnd, Math.max(0.01, openAt - sweepEnd));
      p.stop('a', openAt);

      muteB(p);
      // 每段正好一拍（4 个 1/16），避免门尾点越过 openAt。
      const segmentCount = Math.max(4, Math.round((openAt - gateStart) / ctx.beatSec));
      const segment = (openAt - gateStart) / segmentCount;
      for (let index = 0; index < segmentCount; index += 1) {
        const duty = 0.2 + (0.7 * index) / (segmentCount - 1);
        p.gate('b', at(ctx, gateStart + index * segment), segment, sixteenth(ctx), duty, ALL_STEMS, { depth: 0 });
      }
      for (const stem of ALL_STEMS) p.set('b', stem, 'gain', openAt, 1);

      return p.finish('B 的 1/16 门占空比从 0.2 一路开到 1，A 同时把低通扫死，用门宽和滤波两条斜线完成交班。', [
        'sixteenth-trance-gate',
        'duty-ramp-to-open',
        'lowpass-downsweep',
        'b-gate-from-bar-two',
      ]);
    },
  },
  {
    id: 'drum-fill',
    name: '鼓过门',
    family: 'rhythmic',
    blurb: 'A 只留鼓一小节，按 1/8→1/16→1/32 加速过门，B 下拍全开。',
    styles: ['rock', 'pop', 'funk'],
    bpm: ['same', 'close', 'double'],
    energy: [0.5, 1],
    vocal: [0, 0.8],
    bars: [12, 8, 4],
    signature: ['drums-only-fill', 'eighth-to-thirty-second', 'one-bar-acceleration', 'b-entry-after-fill'],
    build(ctx) {
      const bars = barCount(ctx);
      const p = builder(ctx, 'drum-fill', 'rhythmic', bars);
      // B 在窗口后 1/4 处进来，而不是等最后一小节；过门本身仍只占最后一小节。
      const fillEnd = at(ctx, (bars <= 4 ? bars - 1 : bars - Math.max(2, Math.round(bars * 0.25))) * ctx.barSec);
      const fillStart = at(ctx, fillEnd - ctx.barSec);
      const eighthStep = eighth(ctx);
      const sixteenthStep = sixteenth(ctx);
      const thirtySecond = sixteenthStep / 2;
      const stage1Dur = Math.min(ctx.barSec, ctx.beatSec);
      const stage2Dur = Math.min(ctx.beatSec, Math.max(sixteenthStep, ctx.barSec - stage1Dur));
      const stage3Dur = Math.max(sixteenthStep, ctx.barSec - stage1Dur - stage2Dur);
      const stage1 = Math.max(1, Math.round(stage1Dur / eighthStep));
      const stage2 = Math.max(1, Math.round(stage2Dur / sixteenthStep));
      const stage3 = Math.max(1, Math.round(stage3Dur / thirtySecond));

      // 停掉其他五轨的持续床，鼓床也停；鼓切片从停点后开始，不能被 gain 门杀掉。
      for (const stem of ALL_STEMS) {
        if (stem !== 'drums') {
          p.cut('a', stem, Math.max(0, fillStart - 0.02));
          p.stop('a', Math.max(0, fillStart - 0.02), stem);
        }
      }
      p.stop('a', Math.max(0, fillStart - 0.02), 'drums');
      // 鼓床从 1 保持到过门末再归零；切片独立走 lane.input，不受这条 gain 影响。
      p.set('a', 'drums', 'gain', 0, 1, 'hold');
      p.set('a', 'drums', 'gain', fillEnd, 0, 'hold');
      p.repeats('a', 'drums', fillStart, 0, eighthStep, eighthStep, stage1, { gain: 0.85 });
      p.repeats('a', 'drums', at(ctx, fillStart + stage1Dur), 0, sixteenthStep, sixteenthStep, stage2, {
        gain: 0.9,
      });
      p.repeats(
        'a',
        'drums',
        at(ctx, fillStart + stage1Dur + stage2Dur),
        0,
        thirtySecond,
        thirtySecond,
        stage3,
        { gain: 1 },
      );
      // 鼓切片在 fillEnd 自然结束；再补一个整轨 stop 收掉 A 的持续床与残余切片。
      p.stop('a', fillEnd);

      muteB(p);
      openStems(p, fillEnd, ALL_STEMS, 0.006);
      p.synth(fillEnd, 0.3, 'impact', { gain: 0.45 });

      return p.finish('A 只留鼓一小节、按 1/8→1/16→1/32 三级加速过门，B 在过门末拍的下一个下拍全开。', [
        'drums-only-fill',
        'eighth-to-thirty-second',
        'one-bar-acceleration',
        'b-entry-after-fill',
      ]);
    },
  },
  {
    id: 'snare-build',
    name: '军鼓滚奏',
    family: 'rhythmic',
    blurb: 'B 鼓 1/16 滚两小节、切片增益渐强，A 其余声部让位。',
    styles: ['techno', 'house', 'pop', 'cinematic'],
    bpm: ['same', 'close', 'half'],
    energy: [0.5, 1],
    vocal: [0, 0.8],
    bars: [12, 8, 4],
    signature: ['sixteenth-snare-roll', 'two-bar-crescendo', 'b-other-stems-muted', 'a-rhythm-only-tail'],
    build(ctx) {
      const bars = barCount(ctx);
      const p = builder(ctx, 'snare-build', 'rhythmic', bars);
      const buildStart = at(ctx, ctx.barSec);
      // 滚奏长度跟着窗口走到 70%，A 的节奏声部留到同一交接点。
      const buildEnd = at(ctx, (bars <= 4 ? 3 : handoverBar(bars)) * ctx.barSec);
      const step = sixteenth(ctx);
      const count = Math.max(2, Math.round((buildEnd - buildStart) / step));
      const offset = Math.max(0, buildStart);

      p.fadeOut('a', buildStart, Math.max(0.01, ctx.barSec), ['vocals', 'other', 'guitar', 'piano']);
      p.cut('a', 'drums', buildEnd);
      p.cut('a', 'bass', buildEnd);
      p.stop('a', buildEnd);

      muteB(p);
      for (let index = 0; index < count; index += 1) {
        p.slice('b', 'drums', at(ctx, buildStart + index * step), offset, Math.max(0.01, step * 0.9), {
          gain: 0.25 + (0.75 * (index + 1)) / count,
        });
      }
      openStems(p, buildEnd, ['drums'], 0.004);
      openStems(p, buildEnd, ['bass', 'other', 'guitar', 'piano', 'vocals'], 0.01);
      p.synth(buildStart, Math.max(0.01, buildEnd - buildStart), 'noise-riser', { gain: 0.22, fromHz: 300, toHz: 6000 });
      p.synth(buildEnd, 0.3, 'impact', { gain: 0.5 });

      return p.finish('B 鼓用 1/16 滚两小节、每个切片增益渐强，A 的非节奏声部逐步让位，滚奏顶点即 B 全开。', [
        'sixteenth-snare-roll',
        'two-bar-crescendo',
        'b-other-stems-muted',
        'a-rhythm-only-tail',
      ]);
    },
  },
  {
    id: 'scratch',
    name: '搓盘',
    family: 'rhythmic',
    blurb: 'A 人声/鼓被切成 1/16 短片、片内速率 1.5 与 0.55 交替并硬甩左右，B 在搓盘下方提前进入。',
    styles: ['hiphop', 'trap', 'funk'],
    bpm: ['same', 'close'],
    energy: [0.4, 1],
    vocal: [0, 0.9],
    bars: [2, 4],
    signature: ['alternating-slice-pitch', 'hard-pan-zigzag', 'b-enters-under-scratch', 'no-global-rate-decay'],
    build(ctx) {
      const bars = barCount(ctx);
      const p = builder(ctx, 'scratch', 'rhythmic', bars);
      const scratchStart = at(ctx, ctx.barSec);
      const step = sixteenth(ctx);
      const count = Math.max(4, Math.floor((ctx.durationSec - ctx.barSec) / step));

      // A 的连续声部先收掉，只让切片从原曲里「抓」出来；不做全轨 rate 下滑，和倒转明确分开。
      cutA(p, scratchStart);
      muteB(p);
      openStems(p, scratchStart, ALL_STEMS, Math.min(0.9, ctx.barSec));

      for (let index = 0; index < count; index += 1) {
        const hit = scratchStart + index * step;
        const stem: SixStem = index % 4 === 3 ? 'drums' : 'vocals';
        const rate = index % 3 === 0 ? 0.55 : 1.5;
        // rate<1 会把实际占用时间拉长；最后一拍按剩余窗口截短，切片不越界。
        const sliceDur = Math.min(step * 0.72, (ctx.durationSec - hit) * rate);
        if (sliceDur < 0.01) break;
        p.slice('a', stem, at(ctx, hit), at(ctx, hit), sliceDur, {
          gain: index % 2 === 0 ? 0.86 : 0.62,
          rate,
          pan: index % 2 === 0 ? -0.72 : 0.72,
        });
      }

      p.synth(scratchStart, 0.045, 'click', { gain: 0.12, pan: -0.5 });
      p.synth(at(ctx, scratchStart + step * 2), 0.035, 'click', { gain: 0.08, pan: 0.5 });
      // cutA 之后不要再 fadeOut 把 A 的 gain 从 0 拉回 1；只补一个明确的收尾 0。
      for (const stem of ALL_STEMS) p.set('a', stem, 'gain', ctx.durationSec, 0, 'hold');
      p.stop('a', at(ctx, ctx.durationSec));

      return p.finish(
        'A 只剩人声/鼓的 1/16 短切片：片内速率在 1.5 与 0.55 间交替、每片硬甩反相声场，B 在搓盘下方提前铺开，靠「抓—放」的节奏而不是整体减速完成换身。',
        ['alternating-slice-pitch', 'hard-pan-zigzag', 'b-enters-under-scratch', 'no-global-rate-decay'],
      );
    },
  },
];

export const rhythmicRecipes = RHYTHMIC_RECIPES;
export default RHYTHMIC_RECIPES;
