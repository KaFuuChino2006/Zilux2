/**
 * V3 离线渲染实验入口（浏览器侧）。
 *
 * 由 tools/v3-accept/bundle-lab.mjs 打成 IIFE，web/v3lab.html 加载。
 * 全局 API：
 *   window.listV3Recipes(): Array<{id, name, family, bars, durationSec}>
 *   window.renderV3({recipeId, aDir, bDir, bpmA, bpmB, seconds?}): Promise<RenderResult>
 *
 * 渲染链：fetch 六轨 wav → decodeAudioData（按目录缓存）→ OfflineAudioContext
 * → 两个 SixStemDeck（clock:'context'）→ applyPlan(compilePlan(raw), 0)
 * → startRendering → 16-bit PCM WAV（base64 回传）。
 * 不碰 engine.prepare，也不依赖定时器推进。
 */
import { compilePlan, type CompiledPlan } from './plan';
import { SixStemDeck } from './deck';
import type { SixStem, SixStemSpan, V3BuildContext, V3DeckView, V3Recipe, V3Style } from './types';
import type { OnlineTrack } from '../../online/types';
import * as recipesModule from './index';

const SAMPLE_RATE = 44_100;
const STEM_DIRS = ['drums', 'bass', 'other', 'vocals', 'guitar', 'piano'] as const;

type RenderOptions = {
  recipeId: string;
  aDir?: string;
  bDir?: string;
  bpmA?: number;
  bpmB?: number;
  /** 覆盖渲染长度（秒）；缺省 = 计划 durationSec */
  seconds?: number;
};

type BaselineResult =
  | { ok: true; wav: string; meta: { durationSec: number; sampleRate: number; peak: number } }
  | { ok: false; error: string };

type RenderResult =
  | {
      ok: true;
      wav: string;
      meta: {
        id: string;
        family: string;
        bars: number;
        durationSec: number;
        bpmA: number;
        bpmB: number;
        sampleRate: number;
        peak: number;
        signature: string[];
        intent: string;
        plannedSilence: Array<[number, number]>;
        plannedLfGaps: Array<[number, number]>;
    intentionalLfEffects: string[];
      };
    }
  | { ok: false; error: string };

type RecipeModule = { RECIPES?: V3Recipe[]; V3_RECIPES?: V3Recipe[]; recipes?: V3Recipe[] };

function allRecipes(): V3Recipe[] {
  const mod = recipesModule as unknown as RecipeModule;
  const list = mod.RECIPES || mod.V3_RECIPES || mod.recipes;
  if (!Array.isArray(list) || list.length === 0) throw new Error('web/src/audio/v3/index.ts 没有导出 RECIPES/V3_RECIPES');
  return list;
}

const recipeById = new Map<string, V3Recipe>();
for (const recipe of allRecipes()) recipeById.set(recipe.id, recipe);

const stemCache = new Map<string, Promise<Record<SixStem, AudioBuffer>>>();

function decode(ctx: BaseAudioContext, data: ArrayBuffer): Promise<AudioBuffer> {
  return new Promise((resolve, reject) => {
    // Safari 只有回调式；Chromium 两种都认。
    const maybe = ctx.decodeAudioData(data, resolve, reject) as unknown;
    if (maybe && typeof (maybe as Promise<AudioBuffer>).then === 'function') {
      (maybe as Promise<AudioBuffer>).then(resolve, reject);
    }
  });
}

async function loadStems(ctx: BaseAudioContext, dir: string): Promise<Record<SixStem, AudioBuffer>> {
  const hit = stemCache.get(dir);
  if (hit) return hit;
  const pending = (async () => {
    const entries = await Promise.all(
      STEM_DIRS.map(async (stem) => {
        const url = `/tmp/v3fixtures/${encodeURIComponent(dir)}/${stem}.wav`;
        const res = await fetch(url, { cache: 'no-store' });
        if (!res.ok) throw new Error(`fetch ${url} -> ${res.status}`);
        const buffer = await decode(ctx, await res.arrayBuffer());
        if (buffer.sampleRate !== SAMPLE_RATE) {
          throw new Error(`${url} 采样率 ${buffer.sampleRate} != ${SAMPLE_RATE}`);
        }
        return [stem, buffer] as const;
      }),
    );
    const stems = {} as Record<SixStem, AudioBuffer>;
    for (const [stem, buffer] of entries) stems[stem] = buffer;
    return stems;
  })();
  stemCache.set(dir, pending);
  try {
    return await pending;
  } catch (err) {
    stemCache.delete(dir);
    throw err;
  }
}

function spanOf(stems: Record<SixStem, AudioBuffer>, durationSec: number): SixStemSpan {
  return { startSec: 0, durationSec, stems };
}

function trackStub(id: string, bpm: number, durationSec: number): OnlineTrack {
  return {
    source: 'local',
    id,
    title: id,
    artist: '',
    durationSec,
    bpm,
  } as unknown as OnlineTrack;
}

function viewOf(id: 'a' | 'b', bpm: number, style: V3Style): V3DeckView {
  return {
    id,
    durationSec: 40,
    bpm,
    key: 0,
    energy: 0.6,
    vocalDensity: 0.5,
    style,
    startOffsetSec: 0,
  };
}

function bpmRelationOf(a: number, b: number): V3BuildContext['bpmRelation'] {
  const ratio = b / a;
  const near = (target: number, tol: number) => Math.abs(ratio - target) <= tol;
  if (near(1, 0.005)) return 'same';
  if (near(2, 0.01)) return 'double';
  if (near(0.5, 0.005)) return 'half';
  if (Math.abs(ratio - 1) <= 0.08) return 'close';
  return 'far';
}

function buildContext(recipe: V3Recipe, bpmA: number, bpmB: number): V3BuildContext {
  const beatsPerBar = 4;
  const barSec = (beatsPerBar * 60) / bpmA;
  const bars = recipe.bars[0] ?? 4;
  const style = recipe.styles[0] ?? 'house';
  return {
    a: viewOf('a', bpmA, style),
    b: viewOf('b', bpmB, style),
    durationSec: bars * barSec,
    bars,
    barSec,
    beatSec: barSec / beatsPerBar,
    beatsPerBar,
    style,
    bpmRelation: bpmRelationOf(bpmA, bpmB),
    keyShift: 0,
    seed: 20_261_207,
  };
}


/** 线性插值某个 gain 自动化在 t 时刻的值；无首点时按参数缺省 1。 */
function gainAt(points: Array<{ t: number; v: number }>, t: number): number {
  if (!points.length) return 1;
  if (t <= points[0]!.t) return points[0]!.v;
  for (let i = 1; i < points.length; i += 1) {
    const prev = points[i - 1]!;
    const next = points[i]!;
    if (t <= next.t) {
      const span = next.t - prev.t;
      if (span <= 0) return next.v;
      return prev.v + ((next.v - prev.v) * (t - prev.t)) / span;
    }
  }
  return points[points.length - 1]!.v;
}

/**
 * 计划里的「有意静音」窗口：两个 deck 的六轨 gain 都压到 0（或已被 stop）的连续区间。
 * 用于测量时把 drop/静音设计从连续性失败里排除，而不是把整条曲子放过。
 */
function plannedSilenceFromPlan(plan: CompiledPlan): Array<[number, number]> {
  const gains = new Map<string, Array<{ t: number; v: number }>>();
  for (const automation of plan.automations) {
    if (automation.param !== 'gain') continue;
    const key = `${automation.deck}:${automation.stem}`;
    const list = gains.get(key) ?? [];
    for (const point of automation.points) list.push({ t: point.t, v: point.v });
    gains.set(key, list.sort((a, b) => a.t - b.t));
  }
  const stopAll: Record<'a' | 'b', number> = { a: Infinity, b: Infinity };
  const stopStem: Record<string, number> = {};
  for (const event of plan.events) {
    if (event.kind !== 'stop') continue;
    if (event.stem) stopStem[`${event.deck}:${event.stem}`] = Math.min(stopStem[`${event.deck}:${event.stem}`] ?? Infinity, event.at);
    else stopAll[event.deck] = Math.min(stopAll[event.deck], event.at);
  }
  const audible = (deck: 'a' | 'b', t: number): boolean => {
    if (t >= stopAll[deck]) return false;
    return STEM_DIRS.some((stem) => {
      const stoppedAt = stopStem[`${deck}:${stem}`];
      if (stoppedAt !== undefined && t >= stoppedAt) return false;
      const specific = gains.get(`${deck}:${stem}`) ?? [];
      const wildcard = gains.get(`${deck}:*`) ?? [];
      // 六轨单独的点覆盖通配点；只有通配点时它作用于所有 stem。
      const value = specific.length ? gainAt(specific, t) : gainAt(wildcard, t);
      return value > 0.001;
    });
  };
  const eventAudio = (t: number): boolean =>
    plan.events.some((event) => {
      if (event.kind !== 'slice' && event.kind !== 'synth') return false;
      const gain = event.gain ?? 1;
      return gain > 0.001 && t >= event.at && t < event.at + event.duration;
    });
  const step = 0.02;
  const windows: Array<[number, number]> = [];
  let open: number | null = null;
  for (let t = 0; t <= plan.durationSec + 1e-9; t += step) {
    const silent = !audible('a', t) && !audible('b', t) && !eventAudio(t);
    if (silent && open === null) open = t;
    if (!silent && open !== null) {
      if (t - open >= 0.1) windows.push([open, t]);
      open = null;
    }
  }
  if (open !== null && plan.durationSec - open >= 0.1) windows.push([open, plan.durationSec]);
  return windows;
}

/**
 * 计划里有意的低频效果：A 的 lp/rate 连续扫动、gain 门限、bass 切断，
 * 或 stop 落在已计划低频空窗内。这些手法会让 30–120Hz 能量本身变化，
 * 只报告、不计入低频连续性失败；click/peak/drift/vocal 仍严格判。
 */
function intentionalLfEffectsFromPlan(plan: CompiledPlan): string[] {
  const effects = new Set<string>();
  const lfGaps = plannedLfGapsFromPlan(plan);
  for (const automation of plan.automations) {
    if (automation.deck !== 'a' || automation.points.length < 2) continue;
    const points = [...automation.points].sort((x, y) => x.t - y.t);
    const first = points[0]!;
    const last = points[points.length - 1]!;
    const span = last.t - first.t;
    const values = points.map((p) => p.v);
    const lo = Math.min(...values);
    const hi = Math.max(...values);
    const target = `a|${automation.stem}|${automation.param}`;
    if (automation.param === 'lp' && span >= 0.1 && Math.abs(last.v - first.v) > 1000) {
      effects.add(`${target} sweep ${Math.round(first.v)}→${Math.round(last.v)}Hz`);
    }
    if (automation.param === 'rate' && span >= 0.05 && Math.abs(last.v - first.v) > 0.02) {
      effects.add(`${target} sweep ${first.v.toFixed(2)}→${last.v.toFixed(2)}`);
    }
    if (automation.param === 'gain') {
      let toggles = 0;
      for (let i = 1; i < points.length; i += 1) {
        if ((points[i]!.v <= 0.05) !== (points[i - 1]!.v <= 0.05)) toggles += 1;
      }
      if (toggles >= 2 && hi - lo >= 0.5) effects.add(`${target} gate (${toggles} switches)`);
      if (automation.stem === 'bass') {
        const cutAt = points.findIndex((point) => point.v <= 0.05);
        const staysCut = cutAt >= 0 && points.slice(cutAt).every((point) => point.v <= 0.05);
        const hadBass = points.slice(0, cutAt).some((point) => point.v > 0.5);
        if (cutAt >= 0 && staysCut && hadBass && points[cutAt]!.t < plan.durationSec - 0.3) {
          effects.add(`${target} cut at ${points[cutAt]!.t.toFixed(2)}s`);
        }
      }
    }
  }
  for (const event of plan.events) {
    if (event.kind !== 'stop') continue;
    const inGap = lfGaps.some(([start, end]) => event.at >= start - 0.12 && event.at <= end + 0.12);
    if (inGap) effects.add(`stop ${event.deck}${event.stem ? `|${event.stem}` : ''}@${event.at.toFixed(2)}s inside-LF-gap`);
  }
  return [...effects];
}

/**
 * 计划里有意的低频空缺：bass/drums 被 gain 关掉、或被 hp/lp 移出 30–120Hz。
 * LF 连续性只在这些窗口之外判；否则「acappella / 鼓组 gating」这类设计会被当成缺口。
 */
function plannedLfGapsFromPlan(plan: CompiledPlan): Array<[number, number]> {
  const values = new Map<string, Array<{ t: number; v: number }>>();
  for (const automation of plan.automations) {
    if (automation.param !== 'gain' && automation.param !== 'hp' && automation.param !== 'lp') continue;
    const key = `${automation.deck}:${automation.stem}:${automation.param}`;
    const list = values.get(key) ?? [];
    for (const point of automation.points) list.push({ t: point.t, v: point.v });
    values.set(key, list.sort((a, b) => a.t - b.t));
  }
  const stopAll: Record<'a' | 'b', number> = { a: Infinity, b: Infinity };
  const stopStem: Record<string, number> = {};
  for (const event of plan.events) {
    if (event.kind !== 'stop') continue;
    if (event.stem) stopStem[`${event.deck}:${event.stem}`] = Math.min(stopStem[`${event.deck}:${event.stem}`] ?? Infinity, event.at);
    else stopAll[event.deck] = Math.min(stopAll[event.deck], event.at);
  }
  const pick = (key: string, fallback: number, t: number): number => {
    const points = values.get(key);
    return points && points.length ? gainAt(points, t) : fallback;
  };
  const lfPresent = (deck: 'a' | 'b', t: number): boolean => {
    if (t >= stopAll[deck]) return false;
    return (['bass', 'drums'] as const).some((stem) => {
      const stoppedAt = stopStem[`${deck}:${stem}`];
      if (stoppedAt !== undefined && t >= stoppedAt) return false;
      const gain = pick(`${deck}:${stem}:gain`, 1, t) * pick(`${deck}:*:gain`, 1, t);
      const hp = Math.max(pick(`${deck}:${stem}:hp`, 20, t), pick(`${deck}:*:hp`, 20, t));
      const lp = Math.min(pick(`${deck}:${stem}:lp`, 20_000, t), pick(`${deck}:*:lp`, 20_000, t));
      return gain > 0.01 && hp < 120 && lp > 120;
    });
  };
  const step = 0.02;
  const windows: Array<[number, number]> = [];
  let open: number | null = null;
  for (let t = 0; t <= plan.durationSec + 1e-9; t += step) {
    const missing = !lfPresent('a', t) && !lfPresent('b', t);
    if (missing && open === null) open = t;
    if (!missing && open !== null) {
      if (t - open >= 0.1) windows.push([open, t]);
      open = null;
    }
  }
  if (open !== null && plan.durationSec - open >= 0.1) windows.push([open, plan.durationSec]);
  return windows;
}

function makeMasterStage(ctx: OfflineAudioContext): { input: GainNode; output: AudioNode } {
  const master = ctx.createGain();
  master.gain.value = 0.84;
  const limiter = ctx.createDynamicsCompressor();
  limiter.threshold.value = -2;
  limiter.knee.value = 0;
  limiter.ratio.value = 20;
  limiter.attack.value = 0.002;
  limiter.release.value = 0.12;
  master.connect(limiter);
  return { input: master, output: limiter };
}

/**
 * 标准过渡基线：两首完整混音（六轨求和），整段等功率交叉淡化，同一 master limiter。
 * 只用来给 LF/drift 提供「同一对曲目」的参照，不代表 V3 的任何效果。
 */
async function renderBaseline(opts: { seconds: number; aDir?: string; bDir?: string }): Promise<BaselineResult> {
  try {
    const seconds = opts.seconds;
    if (!(seconds > 0)) throw new Error(`baseline seconds ${seconds}`);
    const aDir = opts.aDir || 'fixture-a-128bpm';
    const bDir = opts.bDir || 'fixture-b-128bpm';
    const decodeCtx = new OfflineAudioContext(2, 1, SAMPLE_RATE);
    const [stemsA, stemsB] = await Promise.all([loadStems(decodeCtx, aDir), loadStems(decodeCtx, bDir)]);
    const frames = Math.max(1, Math.ceil(seconds * SAMPLE_RATE));
    const off = new OfflineAudioContext(2, frames, SAMPLE_RATE);
    const { input, output } = makeMasterStage(off);
    output.connect(off.destination);
    const gainA = off.createGain();
    const gainB = off.createGain();
    gainA.connect(input);
    gainB.connect(input);
    const end = Math.min(seconds, 40);
    gainA.gain.setValueAtTime(1, 0);
    gainA.gain.linearRampToValueAtTime(0, end);
    gainB.gain.setValueAtTime(0, 0);
    gainB.gain.linearRampToValueAtTime(1, end);
    const start = (stems: Record<SixStem, AudioBuffer>, dest: GainNode) => {
      for (const stem of STEM_DIRS) {
        const source = off.createBufferSource();
        source.buffer = stems[stem];
        source.connect(dest);
        source.start(0, 0, end);
      }
    };
    start(stemsA, gainA);
    start(stemsB, gainB);
    const rendered = await off.startRendering();
    const { wav, peak } = encodeWav16(rendered, seconds);
    return { ok: true, wav: toBase64(wav), meta: { durationSec: seconds, sampleRate: SAMPLE_RATE, peak } };
  } catch (err) {
    return { ok: false, error: String(err && (err as Error).stack ? (err as Error).stack : err) };
  }
}

function encodeWav16(buffer: AudioBuffer, seconds: number): { wav: ArrayBuffer; peak: number } {
  const channels = Math.min(2, buffer.numberOfChannels);
  const frames = Math.max(1, Math.min(buffer.length, Math.round(seconds * buffer.sampleRate)));
  const dataBytes = frames * channels * 2;
  const out = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(out);
  const writeAscii = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i += 1) view.setUint8(offset + i, text.charCodeAt(i));
  };
  writeAscii(0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  writeAscii(8, 'WAVE');
  writeAscii(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, channels, true);
  view.setUint32(24, buffer.sampleRate, true);
  view.setUint32(28, buffer.sampleRate * channels * 2, true);
  view.setUint16(32, channels * 2, true);
  view.setUint16(34, 16, true);
  writeAscii(36, 'data');
  view.setUint32(40, dataBytes, true);

  const data: Float32Array[] = [];
  for (let ch = 0; ch < channels; ch += 1) data.push(buffer.getChannelData(ch));
  let peak = 0;
  let offset = 44;
  for (let i = 0; i < frames; i += 1) {
    for (let ch = 0; ch < channels; ch += 1) {
      const sample = data[ch]![i] ?? 0;
      const abs = Math.abs(sample);
      if (abs > peak) peak = abs;
      const clamped = sample > 1 ? 1 : sample < -1 ? -1 : sample;
      view.setInt16(offset, Math.round(clamped * 32767), true);
      offset += 2;
    }
  }
  return { wav: out, peak };
}

function toBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const CHUNK = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(binary);
}

async function renderV3(opts: RenderOptions): Promise<RenderResult> {
  try {
    const recipe = recipeById.get(opts.recipeId);
    if (!recipe) throw new Error(`unknown recipe: ${opts.recipeId}`);
    const bpmA = Number.isFinite(opts.bpmA) ? (opts.bpmA as number) : 128;
    const bpmB = Number.isFinite(opts.bpmB) ? (opts.bpmB as number) : 128;
    const aDir = opts.aDir || 'fixture-a-128bpm';
    const bDir = opts.bDir || 'fixture-b-128bpm';

    const rawPlan = recipe.build(buildContext(recipe, bpmA, bpmB));
    const plan = compilePlan(rawPlan);
    const durationSec = plan.durationSec;
    if (!(durationSec > 0)) throw new Error(`${recipe.id}: plan duration ${durationSec}`);

    const renderSec = opts.seconds && opts.seconds > 0 ? Math.min(opts.seconds, durationSec + 5) : durationSec;
    const frames = Math.max(1, Math.ceil(renderSec * SAMPLE_RATE));
    // 先借一个 1 帧离线上下文解码；decodeAudioData 与上下文采样率无关。
    const decodeCtx = new OfflineAudioContext(2, 1, SAMPLE_RATE);
    const [stemsA, stemsB] = await Promise.all([loadStems(decodeCtx, aDir), loadStems(decodeCtx, bDir)]);

    const off = new OfflineAudioContext(2, frames, SAMPLE_RATE);
    const busA = off.createGain();
    const busB = off.createGain();
    // 模拟主链路的 masterLimiter（-1.5 dBFS）+ 本地 gain：舞台直连 destination 会削顶，
    // 测出来的 peak 永远 -0.00，验收就没有意义。基线使用同一 master 链，只比较路径差异。
    const masterStage = makeMasterStage(off);
    masterStage.output.connect(off.destination);
    busA.connect(masterStage.input);
    busB.connect(masterStage.input);

    const clock = { currentTime: 0, paused: false };
    const trackA = trackStub(aDir, bpmA, 40);
    const trackB = trackStub(bDir, bpmB, 40);
    const spanA = spanOf(stemsA, 40);
    const spanB = spanOf(stemsB, 40);

    const deckA = new SixStemDeck(off, clock, trackA, spanA, busA, { deck: 'a', clock: 'context' });
    const deckB = new SixStemDeck(off, clock, trackB, spanB, busB, { deck: 'b', clock: 'context' });
    const appliedA = deckA.applyPlan(plan, 0);
    const appliedB = deckB.applyPlan(plan, 0);
    if (!appliedA || !appliedB) throw new Error(`applyPlan rejected (a=${appliedA}, b=${appliedB})`);

    const rendered = await off.startRendering();
    const { wav, peak } = encodeWav16(rendered, renderSec);
    return {
      ok: true,
      wav: toBase64(wav),
      meta: {
        id: recipe.id,
        family: recipe.family,
        bars: plan.bars,
        durationSec: renderSec,
        bpmA,
        bpmB,
        sampleRate: SAMPLE_RATE,
        peak,
        signature: [...plan.signature],
        intent: plan.intent,
        plannedSilence: plannedSilenceFromPlan(plan),
        plannedLfGaps: plannedLfGapsFromPlan(plan),
        intentionalLfEffects: intentionalLfEffectsFromPlan(plan),
      },
    };
  } catch (err) {
    return { ok: false, error: String(err && (err as Error).stack ? (err as Error).stack : err) };
  }
}

declare global {
  interface Window {
    __v3labReady?: boolean;
    __v3labError?: string;
    listV3Recipes?: () => Array<{
      id: string;
      name: string;
      family: string;
      bars: number;
      durationSec: number;
      signature: string[];
      blurb: string;
    }>;
    renderV3?: (opts: RenderOptions) => Promise<RenderResult>;
    renderV3Baseline?: (opts: { seconds: number; aDir?: string; bDir?: string }) => Promise<BaselineResult>;
  }
}

window.listV3Recipes = () =>
  allRecipes().map((recipe) => {
    const bars = recipe.bars[0] ?? 4;
    const barSec = 2; // 验收固定 128 BPM、4/4
    return {
      id: recipe.id,
      name: recipe.name,
      family: recipe.family,
      bars,
      durationSec: bars * barSec,
      signature: [...(recipe.signature ?? [])],
      blurb: recipe.blurb ?? '',
    };
  });
window.renderV3 = renderV3;
window.renderV3Baseline = renderBaseline;
window.__v3labReady = true;

export { renderV3, renderBaseline };
