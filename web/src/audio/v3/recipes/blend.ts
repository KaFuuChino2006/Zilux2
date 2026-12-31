/**
 * 日常融合池（daily）。
 *
 * 这一族的唯一目标：让两首歌像同一张唱片里的连续段落一样接起来，
 * 不切片、不倒放、不搓盘、不做军鼓滚奏，尽量不改变原曲的节奏与结构。
 * 自动过渡的逐轨时序和音色处理由 dailyExchange 结合分轨决定，
 * 这里同时提供未分析素材的基础曲线和手动编辑起点。
 */

import { builder } from './helpers';
import type { SixStem, V3BuildContext, V3Point, V3Recipe, V3RecipePlan } from '../types';

const ALL: readonly SixStem[] = ['drums', 'bass', 'other', 'vocals', 'guitar', 'piano'];
const BED: readonly SixStem[] = ['drums', 'bass', 'other', 'guitar', 'piano'];
const STYLES = ['house', 'techno', 'hiphop', 'trap', 'dnb', 'pop', 'rock', 'ambient', 'funk', 'latin', 'cinematic'] as const;
const BPM = ['same', 'close', 'half', 'double', 'far'] as const;

/** 等功率交叉：A=cos，B=sin，16 段线性逼近，避免中点的音量凹坑。 */
function equalPower(
  b: ReturnType<typeof builder>,
  stems: readonly SixStem[],
  durationSec: number,
  aStart = 0,
  bStart = 0,
): void {
  const steps = 16;
  for (const stem of stems) {
    const a0 = Math.max(0, Math.min(durationSec, aStart));
    const b0 = Math.max(0, Math.min(durationSec, bStart));
    const aPts: V3Point[] = [{ t: 0, v: 1, curve: 'hold' }];
    if (a0 > 0) aPts.push({ t: a0, v: 1, curve: 'linear' as const });
    for (let i = 1; i <= steps; i += 1) {
      const u = i / steps;
      aPts.push({
        t: a0 + (durationSec - a0) * u,
        v: Math.cos((u * Math.PI) / 2),
        curve: 'linear' as const,
      });
    }
    b.points('a', stem, 'gain', aPts);

    const bPts: V3Point[] = [{ t: 0, v: 0, curve: 'hold' }];
    if (b0 > 0) bPts.push({ t: b0, v: 0, curve: 'hold' as const });
    for (let i = 1; i <= steps; i += 1) {
      const u = i / steps;
      bPts.push({
        t: b0 + (durationSec - b0) * u,
        v: Math.sin((u * Math.PI) / 2),
        curve: 'linear' as const,
      });
    }
    b.points('b', stem, 'gain', bPts);
  }
}

/** 只让某几条轨晚一点开始，其余仍等功率。 */
function staggered(b: ReturnType<typeof builder>, durationSec: number, starts: Partial<Record<SixStem, number>>): void {
  for (const stem of ALL) {
    const start = Math.max(0, Math.min(durationSec * 0.45, starts[stem] ?? 0));
    equalPower(b, [stem], durationSec, start, start);
  }
}

function buildSmooth(ctx: V3BuildContext): V3RecipePlan {
  const b = builder(ctx, 'blend-smooth', 'structural', ctx.bars);
  equalPower(b, ALL, ctx.durationSec);
  b.points('a', '*', 'reverb', [{ t: 0, v: 0.02, curve: 'hold' }, { t: ctx.durationSec, v: 0.02, curve: 'hold' }]);
  return b.finish(
    '器乐用较长的窗口渐变，鼓和低音各自按拍交接。',
    ['blend-smooth-six', 'blend-smooth-nocut', 'blend-smooth-nofx', 'blend-smooth-cont'],
  );
}

function buildDrumFirst(ctx: V3BuildContext): V3RecipePlan {
  const b = builder(ctx, 'blend-drum-first', 'structural', ctx.bars);
  const d = ctx.durationSec;
  equalPower(b, ['drums'], d, 0.18, 0.02);
  equalPower(b, ['bass'], d, 0.42, 0.12);
  equalPower(b, ['other', 'guitar', 'piano'], d, 0.52, 0.22);
  equalPower(b, ['vocals'], d, 0.78, 0.52);
  b.points('a', '*', 'reverb', [{ t: 0, v: 0.04, curve: 'hold' }, { t: d, v: 0.04, curve: 'hold' }]);
  return b.finish(
    '鼓先铺进来，随后换贝斯，上一首的和声留到后段。',
    ['blend-df-drums', 'blend-df-bass', 'blend-df-bed', 'blend-df-vocal'],
  );
}

function buildBassLast(ctx: V3BuildContext): V3RecipePlan {
  const b = builder(ctx, 'blend-bass-last', 'structural', ctx.bars);
  const d = ctx.durationSec;
  equalPower(b, BED, d, 0.05, 0.05);
  equalPower(b, ['vocals'], d, 0.72, 0.46);
  // 贝斯留到 70% 后才真正换，避免低频先打架。
  b.points('a', 'bass', 'gain', [
    { t: 0, v: 1, curve: 'hold' },
    { t: d * 0.70, v: 1, curve: 'linear' },
    { t: d * 0.96, v: 0, curve: 'linear' },
    { t: d, v: 0, curve: 'hold' },
  ]);
  b.points('b', 'bass', 'gain', [
    { t: 0, v: 0, curve: 'hold' },
    { t: d * 0.18, v: 0.06, curve: 'linear' },
    { t: d * 0.70, v: 0.10, curve: 'linear' },
    { t: d * 0.96, v: 1, curve: 'linear' },
    { t: d, v: 1, curve: 'hold' },
  ]);
  b.points('a', '*', 'reverb', [{ t: 0, v: 0.05, curve: 'hold' }, { t: d, v: 0.05, curve: 'hold' }]);
  return b.finish(
    '鼓与和声先过渡，原曲贝斯尽量保留到后段再换。',
    ['blend-bl-bass', 'blend-bl-low', 'blend-bl-bed', 'blend-bl-eq'],
  );
}

function buildReverbBridge(ctx: V3BuildContext): V3RecipePlan {
  const b = builder(ctx, 'blend-reverb-bridge', 'space', ctx.bars);
  const d = ctx.durationSec;
  equalPower(b, ALL, d);
  b.points('b', '*', 'reverb', [
    { t: 0, v: 0, curve: 'linear' },
    { t: d * 0.28, v: 0.12, curve: 'linear' },
    { t: d * 0.70, v: 0.14, curve: 'linear' },
    { t: d, v: 0, curve: 'linear' },
  ]);
  b.points('a', '*', 'reverb', [
    { t: 0, v: 0, curve: 'linear' },
    { t: d * 0.55, v: 0.04, curve: 'linear' },
    { t: d, v: 0, curve: 'linear' },
  ]);
  return b.finish(
    '新曲的器乐先带着混响进入，接管后逐渐还原干声。',
    ['blend-rb-eq', 'blend-rb-verb', 'blend-rb-nocut', 'blend-rb-glue'],
  );
}

function buildReverbTail(ctx: V3BuildContext): V3RecipePlan {
  const b = builder(ctx, 'blend-reverb-tail', 'space', ctx.bars);
  const d = ctx.durationSec;
  equalPower(b, ALL, d);
  b.points('a', '*', 'reverb', [
    { t: 0, v: 0, curve: 'linear' },
    { t: d * 0.62, v: 0.10, curve: 'linear' },
    { t: d * 0.88, v: 0.30, curve: 'linear' },
    { t: d, v: 0.12, curve: 'linear' },
  ]);
  b.points('b', '*', 'reverb', [
    { t: 0, v: 0, curve: 'linear' },
    { t: d * 0.88, v: 0.03, curve: 'linear' },
    { t: d, v: 0, curve: 'linear' },
  ]);
  return b.finish(
    '旧曲器乐退出时增加混响，给新曲的干声留出位置。',
    ['blend-rt-atail', 'blend-rt-bdry', 'blend-rt-eq', 'blend-rt-mask'],
  );
}

function buildGentleLowpass(ctx: V3BuildContext): V3RecipePlan {
  const b = builder(ctx, 'blend-gentle-lowpass', 'spectral', ctx.bars);
  const d = ctx.durationSec;
  equalPower(b, ALL, d);
  b.points('b', '*', 'lp', [
    { t: 0, v: 15_000, curve: 'hold' },
    { t: d * 0.60, v: 16_000, curve: 'linear' },
    { t: d * 0.90, v: 20_000, curve: 'linear' },
    { t: d, v: 20_000, curve: 'hold' },
  ]);
  b.points('a', '*', 'lp', [
    { t: 0, v: 20_000, curve: 'hold' },
    { t: d, v: 20_000, curve: 'hold' },
  ]);
  return b.finish(
    '新曲器乐从暗到亮，接过和声时打开高频。',
    ['blend-gl-lp', 'blend-gl-air', 'blend-gl-eq', 'blend-gl-nocut'],
  );
}

function buildVocalWindow(ctx: V3BuildContext): V3RecipePlan {
  const b = builder(ctx, 'blend-vocal-window', 'voice', ctx.bars);
  const d = ctx.durationSec;
  equalPower(b, BED, d);
  b.points('a', 'vocals', 'gain', [
    { t: 0, v: 1, curve: 'hold' },
    { t: d * 0.75, v: 1, curve: 'linear' },
    { t: d * 0.97, v: 0, curve: 'linear' },
    { t: d, v: 0, curve: 'hold' },
  ]);
  b.points('b', 'vocals', 'gain', [
    { t: 0, v: 0, curve: 'hold' },
    { t: d * 0.70, v: 0.5, curve: 'linear' },
    { t: d * 0.90, v: 1, curve: 'linear' },
    { t: d, v: 1, curve: 'hold' },
  ]);
  return b.finish(
    '提前铺好新曲器乐，主唱在唱句间隙交接。',
    ['blend-vw-late', 'blend-vw-bed', 'blend-vw-half', 'blend-vw-eq'],
  );
}

function buildStagger(ctx: V3BuildContext): V3RecipePlan {
  const b = builder(ctx, 'blend-stagger', 'structural', ctx.bars);
  const d = ctx.durationSec;
  staggered(b, d, {
    drums: 0,
    bass: d * 0.04,
    other: d * 0.08,
    guitar: d * 0.12,
    piano: d * 0.16,
    vocals: d * 0.22,
  });
  b.points('a', '*', 'reverb', [{ t: 0, v: 0.03, curve: 'hold' }, { t: d, v: 0.03, curve: 'hold' }]);
  return b.finish(
    '六轨各自错开进场；A 后段慢淡时 B 从低电平接上，避免 A 归零后的音量空窗。',
    ['blend-st-stagger', 'blend-st-eq', 'blend-st-nocut', 'blend-st-cont'],
  );
}

function recipe(
  id: string,
  name: string,
  family: V3Recipe['family'],
  blurb: string,
  build: (ctx: V3BuildContext) => V3RecipePlan,
  signature: string[],
): V3Recipe {
  return {
    id,
    name,
    family,
    blurb,
    styles: STYLES,
    bpm: BPM,
    energy: [0, 1],
    vocal: [0, 1],
    bars: [4, 8, 12],
    signature,
    daily: true,
    build,
  };
}

export const BLEND_RECIPES: readonly V3Recipe[] = [
  recipe('blend-smooth', '无缝融合', 'structural', '器乐长渐变，鼓与低音分开换手。', buildSmooth, ['blend-smooth-six', 'blend-smooth-nocut', 'blend-smooth-nofx', 'blend-smooth-cont']),
  recipe('blend-drum-first', '鼓先融合', 'structural', '鼓先进入，贝斯随后，旧曲和声保留到后段。', buildDrumFirst, ['blend-df-drums', 'blend-df-bass', 'blend-df-bed', 'blend-df-vocal']),
  recipe('blend-bass-last', '贝斯留后', 'structural', '先换鼓与和声，低频留到后段。', buildBassLast, ['blend-bl-bass', 'blend-bl-low', 'blend-bl-bed', 'blend-bl-eq']),
  recipe('blend-reverb-bridge', '混响桥', 'space', '让新曲带着混响提前进入，再回到干声。', buildReverbBridge, ['blend-rb-eq', 'blend-rb-verb', 'blend-rb-nocut', 'blend-rb-glue']),
  recipe('blend-reverb-tail', '尾段混响', 'space', 'A 尾段慢慢裹上混响，B 干声进入。', buildReverbTail, ['blend-rt-atail', 'blend-rt-bdry', 'blend-rt-eq', 'blend-rt-mask']),
  recipe('blend-gentle-lowpass', '轻柔低通', 'spectral', '新曲器乐从暗到亮，接过和声时打开高频。', buildGentleLowpass, ['blend-gl-lp', 'blend-gl-air', 'blend-gl-eq', 'blend-gl-nocut']),
  recipe('blend-vocal-window', '人声最后', 'voice', '器乐先融合，主唱在唱句间隙交接。', buildVocalWindow, ['blend-vw-late', 'blend-vw-bed', 'blend-vw-half', 'blend-vw-eq']),
  recipe('blend-stagger', '逐轨错峰', 'structural', '六轨错开进场，A/B 后段交叉，不留音量空窗。', buildStagger, ['blend-st-stagger', 'blend-st-eq', 'blend-st-nocut', 'blend-st-cont']),
];
