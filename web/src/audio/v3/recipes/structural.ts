/**
 * V3 结构型手法（1-8）：靠切点、声部顺序与桥段构造换身。
 *
 * 约定：
 * - 所有结构切点落在小节/拍网格；只在声部级做硬切与交接，不做连续速率。
 * - A 在计划内停止（gain 0 且 stop 事件），B 收尾回到干声、gain 1。
 * - 切片 offset 以 deck 缓冲起点为 0；A 的 0 就是 fadeStart，故 A 的本地时间即 offset。
 */

import type { SixStem, V3BuildContext, V3Point, V3Recipe } from '../types';
import { ALL_STEMS, builder, eighth, type PlanBuilder } from './helpers';

const barCount = (ctx: V3BuildContext): number => Math.max(2, Math.min(12, Math.round(ctx.bars)));

/**
 * 长窗口的交接小节：至少留到窗口的 70%，但不越过最后一小节。
 * 短档（≤4 小节）保持原先的手感，不提前把 A 切死。
 */
const handoverBar = (bars: number, ratio = 0.7): number =>
  bars <= 4 ? Math.max(1, bars - 1) : Math.min(bars - 1, Math.ceil(bars * ratio));

const at = (ctx: V3BuildContext, sec: number): number => Math.max(0, Math.min(ctx.durationSec, sec));

/** A 的整组声部 5 ms 硬切。 */
function cutA(p: PlanBuilder, when: number, stems: readonly SixStem[] = ALL_STEMS): void {
  for (const stem of stems) p.cut('a', stem, when);
}

/** B 从 0 起保持静音，直到各自的开场点。 */
function muteB(p: PlanBuilder): void {
  for (const stem of ALL_STEMS) p.set('b', stem, 'gain', 0, 0, 'hold');
}

/** B 的指定声部在 when 处极短淡入到 1。 */
function openStems(p: PlanBuilder, when: number, stems: readonly SixStem[] = ALL_STEMS, dur = 0.008): void {
  const t0 = at(p.ctx, when);
  const t1 = at(p.ctx, t0 + Math.max(0.004, dur));
  for (const stem of stems) p.ramp('b', stem, 'gain', t0, t1, 0, 1);
}

export const STRUCTURAL_RECIPES: V3Recipe[] = [
  {
    id: 'downbeat-cut',
    name: '拍点硬切',
    family: 'structural',
    blurb: 'A 在下一小节下拍六轨同一 4 ms 内干断，B 同拍全开；不加冲击、不留尾，纯靠切点换身。',
    styles: ['hiphop', 'trap', 'rock'],
    bpm: ['same', 'close', 'half', 'double'],
    energy: [0.45, 1],
    vocal: [0, 1],
    // 只适合短切：8 小节的长窗口也会在第一小节就完成换身，不再作为长档候选。
    bars: [2, 4],
    signature: ['six-stem-simultaneous-cut', 'downbeat-one-only', 'instant-b-entry', 'dry-cut-no-tail'],
    build(ctx) {
      const bars = barCount(ctx);
      const p = builder(ctx, 'downbeat-cut', 'structural', bars);
      const cutAt = at(ctx, ctx.barSec);

      cutA(p, cutAt);
      p.stop('a', cutAt);

      muteB(p);
      openStems(p, cutAt, ALL_STEMS, 0.004);

      // 只有 1 ms 的换手确认 click，不做 impact、不留 A 尾音：与「落点换身」的静默+冲击路径明确分开。
      p.synth(at(ctx, cutAt - 0.001), 0.001, 'click', { gain: 0.06 });
      return p.finish('A 的六轨在下拍同一 4 ms 内干断、B 同拍全开，无冲击无尾音，用最干净的切点完成换身。', [
        'six-stem-simultaneous-cut',
        'downbeat-one-only',
        'instant-b-entry',
        'dry-cut-no-tail',
      ]);
    },
  },
  {
    id: 'phrase-swap',
    name: '乐句交换',
    family: 'structural',
    blurb: 'A 演完整个乐句，B 从乐句边界进，只有 pad 叠一拍完成握手。',
    styles: ['pop', 'rock', 'house'],
    bpm: ['same', 'close'],
    energy: [0.35, 0.9],
    vocal: [0.1, 1],
    // 12/8/6/4 从长到短排列：选型器取「第一个放得下」的档位，长窗口才会拿到长档。
    bars: [12, 8, 6, 4],
    signature: ['phrase-boundary-entry', 'pad-only-one-beat', 'a-cuts-except-pad', 'four-bar-phrase-window'],
    build(ctx) {
      const bars = barCount(ctx);
      const p = builder(ctx, 'phrase-swap', 'structural', bars);
      // 乐句边界跟着窗口缩放：长档在 70% 处换句，短档仍是原来的一小节收尾。
      const phraseBars = Math.max(1, handoverBar(bars));
      const entry = at(ctx, phraseBars * ctx.barSec);
      const padEnd = at(ctx, entry + ctx.beatSec);

      for (const stem of ALL_STEMS) {
        if (stem !== 'other') p.cut('a', stem, entry);
      }
      p.ramp('a', 'other', 'gain', entry, padEnd, 1, 0);
      p.stop('a', padEnd);

      muteB(p);
      p.points('b', '*', 'lp', [
        { t: entry, v: 700, curve: 'exp' },
        { t: at(ctx, entry + ctx.beatSec), v: 20_000 },
      ]);
      p.ramp('b', 'other', 'gain', entry, at(ctx, entry + 0.008), 0, 1);
      openStems(p, padEnd, ALL_STEMS.filter((stem) => stem !== 'other'), 0.01);

      return p.finish('A 把当前乐句完整演完，B 从下一乐句头进入，仅用 pad 叠一拍保证和声不断。', [
        'phrase-boundary-entry',
        'pad-only-one-beat',
        'a-cuts-except-pad',
        'four-bar-phrase-window',
      ]);
    },
  },
  {
    id: 'drum-trade',
    name: '鼓组轮换',
    family: 'structural',
    blurb: 'A/B 鼓组按整小节交替，其余声部在第三小节整段交接。',
    styles: ['house', 'funk', 'techno'],
    bpm: ['same', 'close'],
    energy: [0.4, 0.95],
    vocal: [0, 0.8],
    bars: [12, 8, 4],
    signature: ['drum-bar-alternation', 'trade-window-four-bars', 'stems-handover-third-bar', 'whole-bar-switches'],
    build(ctx) {
      const bars = barCount(ctx);
      const p = builder(ctx, 'drum-trade', 'structural', bars);
      // 整段都在轮换：长档不是只轮四小节就停，鼓组交替一直持续到窗口末。
      const tradeBars = bars;
      const tradeEnd = at(ctx, tradeBars * ctx.barSec);
      const handover = Math.max(0, tradeBars - 2);

      muteB(p);

      const aDrums: V3Point[] = [{ t: 0, v: 1 }];
      const bDrums: V3Point[] = [{ t: 0, v: 0, curve: 'hold' }];
      for (let bar = 1; bar < tradeBars; bar += 1) {
        const boundary = at(ctx, bar * ctx.barSec);
        const aOn = bar % 2 === 0;
        aDrums.push({ t: at(ctx, boundary - 0.004), v: aOn ? 0 : 1 });
        aDrums.push({ t: boundary, v: aOn ? 1 : 0 });
        bDrums.push({ t: at(ctx, boundary - 0.004), v: aOn ? 1 : 0 });
        bDrums.push({ t: boundary, v: aOn ? 0 : 1 });
      }
      aDrums.push({ t: at(ctx, tradeEnd - 0.004), v: 0 });
      bDrums.push({ t: tradeEnd, v: 1 });
      p.points('a', 'drums', 'gain', aDrums);
      p.points('b', 'drums', 'gain', bDrums);

      const handStart = at(ctx, handover * ctx.barSec);
      const handEnd = at(ctx, (handover + 1) * ctx.barSec);
      for (const stem of ALL_STEMS) {
        if (stem === 'drums') continue;
        p.ramp('a', stem, 'gain', handStart, handEnd, 1, 0);
        p.ramp('b', stem, 'gain', handStart, handEnd, 0, 1);
      }

      p.stop('a', tradeEnd);
      return p.finish('四小节内 A/B 鼓组整小节轮流坐庄，其余声部在第三小节整体交接，形成对话式换身。', [
        'drum-bar-alternation',
        'trade-window-four-bars',
        'stems-handover-third-bar',
        'whole-bar-switches',
      ]);
    },
  },
  {
    id: 'stem-stagger',
    name: '分轨错峰',
    family: 'structural',
    blurb: 'A 每 1/8 退一轨（鼓先走），B 按相反顺序每 1/8 补一轨。',
    styles: ['techno', 'pop', 'house'],
    bpm: ['same', 'close'],
    energy: [0.3, 0.9],
    vocal: [0, 1],
    // 1/8 错峰本身是短手法，长窗口会变成「A 早就没了、B 独奏」，不再提供 6 小节档。
    bars: [2, 4],
    signature: ['eighth-note-stagger', 'six-stem-order-drums-first', 'b-reverse-order', 'sub-beat-granularity'],
    build(ctx) {
      const bars = barCount(ctx);
      const p = builder(ctx, 'stem-stagger', 'structural', bars);
      const step = eighth(ctx);
      const exitOrder: readonly SixStem[] = ['drums', 'bass', 'guitar', 'piano', 'other', 'vocals'];
      const enterOrder: readonly SixStem[] = ['vocals', 'other', 'piano', 'guitar', 'bass', 'drums'];
      const bStart = at(ctx, ctx.barSec);

      muteB(p);
      p.stagger('a', exitOrder, 0, step, Math.max(0.02, step * 0.9), 1);
      p.stagger('b', enterOrder, bStart, step, Math.max(0.02, step * 0.9), -1);
      p.stop('a', at(ctx, step * 6));

      return p.finish('A 从鼓开始每 1/8 撤走一轨，B 从人声开始反向逐轨补齐，用声部顺序而非滤波完成换身。', [
        'eighth-note-stagger',
        'six-stem-order-drums-first',
        'b-reverse-order',
        'sub-beat-granularity',
      ]);
    },
  },
  {
    id: 'acappella-bridge',
    name: '人声桥',
    family: 'structural',
    blurb: 'A 人声独唱一小节，B 器乐进一小节，B 人声第三小节才回。',
    styles: ['pop', 'hiphop', 'house'],
    bpm: ['same', 'close'],
    energy: [0.25, 0.85],
    vocal: [0.5, 1],
    // 人声桥的核心是「一小节 solo + 一小节器乐」，硬拉到 8 小节只会让 A 在第一小节后空等。
    bars: [4],
    signature: ['vocal-solo-bar', 'instrumental-only-bar', 'b-vocal-delayed-entry', 'three-phase-bridge'],
    build(ctx) {
      const bars = barCount(ctx);
      const p = builder(ctx, 'acappella-bridge', 'structural', bars);
      const soloEnd = at(ctx, ctx.barSec);
      const instrEnd = at(ctx, 2 * ctx.barSec);

      cutA(p, 0, ALL_STEMS.filter((stem) => stem !== 'vocals'));
      p.points('a', 'vocals', 'gain', [
        { t: 0, v: 1 },
        { t: at(ctx, soloEnd - 0.004), v: 1 },
        { t: soloEnd, v: 0 },
      ]);
      p.stop('a', soloEnd);

      muteB(p);
      openStems(p, soloEnd, ALL_STEMS.filter((stem) => stem !== 'vocals'), 0.008);
      p.ramp('b', 'vocals', 'gain', instrEnd, at(ctx, instrEnd + 0.01), 0, 1);

      return p.finish('先把 A 人声单独留一小节，再让 B 器乐铺一小节，最后 B 人声回来，三段式桥接不抢话。', [
        'vocal-solo-bar',
        'instrumental-only-bar',
        'b-vocal-delayed-entry',
        'three-phase-bridge',
      ]);
    },
  },
  {
    id: 'instrumental-bridge',
    name: '器乐桥',
    family: 'structural',
    blurb: '双方人声静音两小节，鼓与贝斯按小节先交，B 人声第三小节回。',
    styles: ['house', 'techno', 'pop'],
    bpm: ['same', 'close', 'half'],
    energy: [0.3, 0.9],
    vocal: [0, 0.7],
    bars: [12, 8, 4],
    signature: ['two-bar-vocal-blackout', 'drums-then-bass-handover', 'b-vocals-third-bar', 'rhythm-first-order'],
    build(ctx) {
      const bars = barCount(ctx);
      const p = builder(ctx, 'instrumental-bridge', 'structural', bars);
      // 短档保留原设计的两小节器乐桥；长档才把交接推到 70% 附近。
      const bridgeEnd = at(ctx, (bars <= 4 ? 2 : handoverBar(bars)) * ctx.barSec);
      const fadeFrom = at(ctx, Math.max(0, bridgeEnd - ctx.barSec));
      const vocalIn = at(ctx, Math.min(ctx.durationSec, bridgeEnd + ctx.barSec));

      cutA(p, 0, ['vocals']);
      // 长档里 A 的节奏与和声一直留到 70% 附近，再由 B 接管；短档仍是第 2 小节交。
      p.cut('a', 'drums', bridgeEnd);
      p.cut('a', 'bass', bridgeEnd);
      p.fadeOut('a', fadeFrom, Math.max(0.01, bridgeEnd - fadeFrom), ['other', 'guitar', 'piano']);
      p.stop('a', bridgeEnd);

      muteB(p);
      openStems(p, bridgeEnd, ['drums', 'bass'], 0.006);
      openStems(p, bridgeEnd, ['other', 'guitar', 'piano'], Math.max(0.01, ctx.barSec));
      p.ramp('b', 'vocals', 'gain', vocalIn, at(ctx, vocalIn + 0.012), 0, 1);

      return p.finish('两小节器乐桥里鼓先交、贝斯跟进，人声一直让位到 B 第三小节才回来。', [
        'two-bar-vocal-blackout',
        'drums-then-bass-handover',
        'b-vocals-third-bar',
        'rhythm-first-order',
      ]);
    },
  },
  {
    id: 'drop-swap',
    name: '落点换身',
    family: 'structural',
    blurb: '前两小节留给 A，落点前一拍全场静音，落点 B 全开并连演两小节，A 只留冲击尾。',
    styles: ['techno', 'house', 'rock', 'trap'],
    bpm: ['same', 'close'],
    energy: [0.6, 1],
    vocal: [0, 1],
    // 落点是固定的「A 跑两小节 + 空一拍 + B 落」，8 小节只会让 B 独自播四小节。
    bars: [2, 4],
    signature: ['one-beat-total-silence', 'two-bar-a-runway', 'a-hard-cut-before-drop', 'b-plays-two-bars-after-drop', 'impact-and-sub-tail'],
    build(ctx) {
      const bars = barCount(ctx);
      const p = builder(ctx, 'drop-swap', 'structural', bars);
      const dropBar = Math.min(2, Math.max(1, bars - 1));
      const drop = at(ctx, dropBar * ctx.barSec);
      const silenceFrom = at(ctx, drop - ctx.beatSec);

      cutA(p, silenceFrom);
      p.stop('a', silenceFrom);

      muteB(p);
      // 落点 B 六轨齐开时给 30 ms 的 0.9→1 收口：174 BPM 的短窗口里，
      // 六轨 bed 与 impact 在落点后 60ms 叠到 0.997；150ms 的 0.82 收口压掉约 8%。
      for (const stem of ALL_STEMS) {
        p.points('b', stem, 'gain', [
          { t: Math.max(0, drop - 0.004), v: 0 },
          { t: drop, v: 0.78 },
          { t: drop + 0.15, v: 1 },
        ]);
      }

      p.points('b', '*', 'hp', [
        { t: drop, v: 1400, curve: 'exp' },
        { t: at(ctx, drop + ctx.beatSec), v: 20 },
      ]);
      p.synth(drop, 0.9, 'impact', { gain: 0.38 });
      p.synth(drop, 0.45, 'sub-drop', { gain: 0.22, fromHz: 80, toHz: 38 });

      return p.finish('A 先跑两小节，落点前一拍把 A/B 一起抽空，落点 B 全开并连演两小节，A 只剩冲击尾，用静默制造换身力度。', [
        'one-beat-total-silence',
        'two-bar-a-runway',
        'a-hard-cut-before-drop',
        'b-plays-two-bars-after-drop',
        'impact-and-sub-tail',
      ]);
    },
  },
  {
    id: 'false-drop',
    name: '假落',
    family: 'structural',
    blurb: '两小节 build 后空一拍，A 回一小节吊胃口，B 才真落。',
    styles: ['trap', 'techno', 'cinematic'],
    bpm: ['same', 'close'],
    energy: [0.5, 1],
    vocal: [0, 1],
    // 假落是一段固定四小节的叙事，后面的 B 独奏不属于「假落」本身。
    bars: [4],
    signature: ['two-bar-build', 'one-beat-fake-silence', 'a-return-bar', 'delayed-real-drop', 'riser-then-impact'],
    build(ctx) {
      const bars = barCount(ctx);
      const p = builder(ctx, 'false-drop', 'structural', bars);
      const buildEnd = at(ctx, 2 * ctx.barSec);
      const fakeEnd = at(ctx, buildEnd + ctx.beatSec);
      const realDrop = at(ctx, fakeEnd + ctx.barSec);

      for (const stem of ALL_STEMS) {
        p.points('a', stem, 'gain', [
          { t: 0, v: 1 },
          { t: at(ctx, buildEnd - 0.005), v: 1 },
          { t: buildEnd, v: 0, curve: 'hold' },
          { t: fakeEnd, v: 0 },
          { t: at(ctx, fakeEnd + 0.006), v: 1 },
          { t: at(ctx, realDrop - 0.005), v: 1 },
          { t: realDrop, v: 0 },
        ]);
      }
      p.ramp('a', '*', 'hp', 0, buildEnd, 20, 240);
      p.set('a', '*', 'hp', fakeEnd, 20);
      // 假落后的“回来一小节”故意做成闷罐，和真落的全频 B 拉开音色。
      p.points('a', '*', 'lp', [
        { t: fakeEnd, v: 900, curve: 'hold' },
        { t: at(ctx, fakeEnd + ctx.beatSec), v: 2600 },
        { t: at(ctx, realDrop - 0.005), v: 3200 },
      ]);
      p.stop('a', realDrop);

      muteB(p);
      openStems(p, realDrop, ALL_STEMS, 0.006);

      p.synth(0, buildEnd, 'noise-riser', { gain: 0.35, fromHz: 220, toHz: 4200 });
      p.synth(buildEnd, 0.25, 'impact', { gain: 0.16 });
      p.synth(realDrop, 0.55, 'impact', { gain: 0.26 });

      return p.finish('先 build 两小节、空一拍假装落点，让 A 回来一小节再交给 B 真落，专门骗身体的预期。', [
        'two-bar-build',
        'one-beat-fake-silence',
        'a-return-bar',
        'delayed-real-drop',
        'riser-then-impact',
      ]);
    },
  },
];

export const structuralRecipes = STRUCTURAL_RECIPES;
export default STRUCTURAL_RECIPES;
