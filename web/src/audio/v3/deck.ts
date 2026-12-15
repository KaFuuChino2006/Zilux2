/**
 * SixStemDeck：一条六轨播放腿（A 或 B）。
 *
 * 结构（docs/zilux2-v3-six-track.md §3）：
 *   span.stems[stem] ─ slice source ─ per-slice gain/pan ─┐
 *                                                        ├─ lane.input
 *   lane: input → gain → hp → lp → pan → out ─────────────┘
 *   out → mix ─┬─ width matrix（L/R/cross）→ busGain → busInput（audioTap 的 stemGain）
 *              ├─ echoSend → delay ⟲ feedback → echoWet ─┘
 *              └─ reverbSend → convolver → reverbWet ────┘
 *
 * 时间基准：
 * - element 模式：`<audio>` 的 currentTime 是唯一时钟，120 ms tick 做 >80 ms 漂移校正；
 * - context 模式（OfflineAudioContext / lab）：ctx.currentTime + startCtxTime 锚点，一次排完，
 *   不依赖 setInterval（离线渲染期间定时器不会推进）。
 *
 * 所有公开方法都不向调用方抛异常：内部 catch 后交给 onError + console.warn。
 */

import { SIX_STEMS, type SixStem, type SixStemSpan, type V3DeckId } from './types';
import type {
  CompiledAutomation,
  CompiledPlan,
  CompiledPoint,
  CompiledSlice,
  CompiledStop,
  CompiledSynth,
} from './plan';
import { interpolatePoints } from './plan';
import { ensurePitchWorklet } from './pitchWorklet';

const DEFAULT_LOOKAHEAD_SEC = 0.6;
const TICK_MS = 120;
const DRIFT_LIMIT_SEC = 0.08;
const RATE_EPS = 1e-3;
const SYNTH_PEAK = 0.5; // ≈ -6 dBFS

export interface DeckClockSource {
  currentTime: number;
  paused?: boolean;
  playbackRate?: number;
  duration?: number;
  addEventListener?: (type: string, listener: (event: Event) => void) => void;
  removeEventListener?: (type: string, listener: (event: Event) => void) => void;
}

export interface SixStemDeckOptions {
  deck?: V3DeckId;
  /** 默认：element 模式；OfflineAudioContext 自动切 context。 */
  clock?: 'element' | 'context';
  /** 没有 deck 字段的 synth 事件只在一条腿上播，默认 deck === 'a'。 */
  playSynth?: boolean;
  /** 每秒计划时间对应的文件秒数，只有 B 需要微调。 */
  tempoRate?: number;
  /** 预取缓冲区已消化的速率，包含用户倍速。 */
  stretchRate?: number;
  onError?: (error: unknown) => void;
}

interface Lane {
  input: GainNode;
  gain: GainNode;
  lift: GainNode;
  hp: BiquadFilterNode;
  lp: BiquadFilterNode;
  pan: StereoPannerNode;
  out: GainNode;
  echoSend: GainNode;
  reverbSend: GainNode;
}

interface PlayingVoice {
  stem: SixStem | null;
  startCtx: number;
  endCtx: number;
  gain: GainNode;
  stoppables: AudioScheduledSourceNode[];
  nodes: AudioNode[];
}

/** 六轨 bed：start() 起的持续分轨源，受各自 lane 的 gain/hp/lp/pan 自动化控制。 */
interface BedVoice {
  stem: SixStem;
  source: AudioBufferSourceNode;
  gain: GainNode;
  startCtx: number;
  endCtx: number;
}

/** 立体声宽度矩阵系数；纯函数，供测试直接断言。 */
export function widthMatrixGains(width: number): { left: number; right: number; cross: number } {
  const w = Math.min(1, Math.max(0, Number.isFinite(width) ? width : 1));
  return {
    left: 0.5 + 0.5 * w,
    right: 0.5 + 0.5 * w,
    cross: 0.5 * (1 - w),
  };
}

function finite(value: number, fallback: number): number {
  return Number.isFinite(value) ? value : fallback;
}

function isOfflineContext(ctx: BaseAudioContext): boolean {
  return typeof OfflineAudioContext !== 'undefined' && ctx instanceof OfflineAudioContext;
}

export class SixStemDeck {
  readonly deck: V3DeckId;
  readonly track: { id?: string; title?: string };
  readonly span: SixStemSpan;

  private readonly ctx: BaseAudioContext;
  private readonly element: DeckClockSource;
  private readonly busInput: GainNode;
  private readonly clockMode: 'element' | 'context';
  private readonly playSynth: boolean;
  private readonly onError?: (error: unknown) => void;

  private readonly lanes = new Map<SixStem, Lane>();
  private readonly mix: GainNode;
  private readonly splitter: ChannelSplitterNode;
  private readonly merger: ChannelMergerNode;
  private readonly widthLeft: GainNode;
  private readonly widthRight: GainNode;
  private readonly widthCrossL: GainNode;
  private readonly widthCrossR: GainNode;
  private readonly busGain: GainNode;
  private readonly matchGain: GainNode;
  private readonly airShelf: BiquadFilterNode;
  private pitchNode: AudioWorkletNode | null = null;
  private pitchEnabled = false;
  private readonly delay: DelayNode;
  private readonly delayFeedback: GainNode;
  private readonly delayWet: GainNode;
  private widthValue = 1;
  private readonly convolver: ConvolverNode;
  private readonly reverbIn: GainNode;
  private readonly reverbWet: GainNode;

  private plan: CompiledPlan | null = null;
  private rateAutomations = new Map<SixStem | '*', CompiledAutomation>();
  private active: PlayingVoice[] = [];
  private beds = new Map<SixStem, BedVoice>();
  private reversedBuffers = new Map<SixStem, AudioBuffer>();
  private noiseBuffer: AudioBuffer | null = null;
  private warned = new Set<string>();

  private playing = false;
  private disposed = false;
  private keepAliveFlag = false;
  private pausedByClock = false;

  private startCtxTime = 0;
  private startOffsetAbsSec = 0;
  private anchorCtx = 0;
  private anchorElement = 0;
  private anchorRate = 1;
  private readonly tempoRate: number;
  private readonly stretchRate: number;

  private tick: ReturnType<typeof setInterval> | null = null;
  private listenersAttached = false;

  private readonly handlePause = (): void => this.pause();
  private readonly handlePlay = (): void => this.resume();
  private readonly handleSeeked = (): void => this.reschedule('seeked');
  private readonly handleRateChange = (): void => this.reschedule('ratechange');
  private readonly handleEnded = (): void => this.handleElementEnded();

  constructor(
    ctx: BaseAudioContext,
    element: DeckClockSource,
    track: { id?: string; title?: string },
    span: SixStemSpan,
    busInput: GainNode,
    options: SixStemDeckOptions = {},
  ) {
    this.ctx = ctx;
    this.element = element;
    this.track = track;
    this.span = span;
    this.busInput = busInput;
    this.deck = options.deck ?? 'a';
    this.clockMode = options.clock ?? (isOfflineContext(ctx) ? 'context' : 'element');
    this.playSynth = options.playSynth ?? this.deck === 'a';
    this.onError = options.onError;
    this.tempoRate = options.tempoRate ?? 1;
    this.stretchRate = options.stretchRate ?? 1;

    this.mix = ctx.createGain();
    this.mix.channelCount = 2;
    this.mix.channelCountMode = 'explicit';
    this.mix.channelInterpretation = 'speakers';

    this.splitter = ctx.createChannelSplitter(2);
    this.merger = ctx.createChannelMerger(2);
    this.widthLeft = ctx.createGain();
    this.widthRight = ctx.createGain();
    this.widthCrossL = ctx.createGain();
    this.widthCrossR = ctx.createGain();
    this.busGain = ctx.createGain();
    this.matchGain = ctx.createGain();
    this.matchGain.gain.value = 1;
    this.airShelf = ctx.createBiquadFilter();
    this.airShelf.type = 'highshelf';
    this.airShelf.frequency.value = 7000;
    this.airShelf.gain.value = 0;

    this.splitter.connect(this.widthLeft, 0, 0);
    this.splitter.connect(this.widthCrossR, 0, 0);
    this.splitter.connect(this.widthCrossL, 1, 0);
    this.splitter.connect(this.widthRight, 1, 0);
    this.widthLeft.connect(this.merger, 0, 0);
    this.widthCrossL.connect(this.merger, 0, 0);
    this.widthCrossR.connect(this.merger, 0, 1);
    this.widthRight.connect(this.merger, 0, 1);
    this.mix.connect(this.splitter);
    this.merger.connect(this.busGain);
    this.busGain.connect(this.matchGain);
    this.matchGain.connect(this.airShelf);
    this.airShelf.connect(this.busInput);

    this.applyWidthValue(1, 0);

    this.delay = ctx.createDelay(2);
    this.delay.delayTime.value = 0.28;
    this.delayFeedback = ctx.createGain();
    this.delayFeedback.gain.value = 0.28;
    this.delayWet = ctx.createGain();
    this.delayWet.gain.value = 1;
    this.delay.connect(this.delayFeedback);
    this.delayFeedback.connect(this.delay);
    this.delay.connect(this.delayWet);
    this.delayWet.connect(this.mix);

    this.convolver = ctx.createConvolver();
    this.convolver.normalize = false;
    this.convolver.buffer = this.createImpulse();
    // 各条 lane 的湿声共用同一个卷积；
    // 这里做一个很低的求和增益，避免 IR 能量把总线推爆、limiter 把干声也压没。
    this.reverbIn = ctx.createGain();
    this.reverbIn.gain.value = 0.018;
    this.reverbIn.connect(this.convolver);
    this.reverbWet = ctx.createGain();
    this.reverbWet.gain.value = 0.6;
    this.convolver.connect(this.reverbWet);
    this.reverbWet.connect(this.mix);

    for (const stem of ['drums', 'bass', 'other', 'vocals', 'guitar', 'piano'] as SixStem[]) {
      this.lanes.set(stem, this.createLane());
    }
  }

  get running(): boolean {
    return this.playing && !this.disposed;
  }

  /** 开发者可视化：当前计划时间（秒，相对过渡起点）。 */

  /**
   * 给开发者台用的波形峰值：从 span 的六轨 buffer 现场混合，不额外解码整首。
   * 返回 0..1 的归一化峰值，fromSec/toSec 是曲目文件秒；窗外给 0。
   */
  waveformPeaks(fromSec: number, toSec: number, buckets = 420): number[] {
    const count = Math.max(32, Math.floor(buckets));
    const out = new Array<number>(count).fill(0);
    const lo = Math.min(fromSec, toSec);
    const hi = Math.max(fromSec, toSec);
    const start = Math.max(this.span.startSec, lo);
    const end = Math.min(this.span.startSec + this.span.durationSec * this.stretchRate, hi);
    if (!(end > start) || !(hi > lo)) return out;
    const buffers = SIX_STEMS.map((stem) => this.span.stems[stem]).filter((buffer): buffer is AudioBuffer => Boolean(buffer));
    if (!buffers.length) return out;
    const step = (hi - lo) / count;
    for (let i = 0; i < count; i += 1) {
      let peak = 0;
      for (const frac of [0.2, 0.5, 0.8]) {
        const t = lo + (i + frac) * step;
        if (t < start || t >= end) continue;
        const local = t - this.span.startSec;
        for (const buffer of buffers) {
          const index = Math.floor(local * buffer.sampleRate / this.stretchRate);
          if (index < 0 || index >= buffer.length) continue;
          const left = Math.abs(buffer.getChannelData(0)[index] ?? 0);
          const right = buffer.numberOfChannels > 1 ? Math.abs(buffer.getChannelData(1)[index] ?? 0) : left;
          peak = Math.max(peak, left, right);
        }
      }
      out[i] = peak;
    }
    const max = Math.max(...out);
    if (max > 1e-6) {
      for (let i = 0; i < count; i += 1) out[i] = Math.round((out[i]! / max) ** 0.65 * 1000) / 1000;
    }
    return out;
  }

  get planTimeSec(): number {
    return this.currentPlanTime();
  }

  /** 开发者可视化：当前执行的编译计划（只读用途，调用方不得修改）。 */
  get compiledPlan(): CompiledPlan | null {
    return this.plan;
  }

  /** 开发者可视化：本 deck 的立体声宽度（0..1）。 */
  get width(): number {
    return this.widthValue;
  }

  get matchValue(): number {
    return this.matchGain.gain.value;
  }

  /** 开发者可视化：六轨此刻真正写进 AudioParam 的读数。 */
  readLaneLevels(): Record<SixStem, { gain: number; lift: number; hp: number; lp: number; pan: number; echo: number; reverb: number }> {
    const out = {} as Record<SixStem, { gain: number; lift: number; hp: number; lp: number; pan: number; echo: number; reverb: number }>;
    for (const stem of ['drums', 'bass', 'other', 'vocals', 'guitar', 'piano'] as SixStem[]) {
      const lane = this.lanes.get(stem);
      out[stem] = {
        gain: lane ? lane.gain.gain.value : 0,
        lift: lane ? lane.lift.gain.value : 1,
        hp: lane ? lane.hp.frequency.value : 20,
        lp: lane ? lane.lp.frequency.value : 20_000,
        pan: lane ? lane.pan.pan.value : 0,
        echo: lane ? lane.echoSend.gain.value : 0,
        reverb: lane ? lane.reverbSend.gain.value : 0,
      };
    }
    return out;
  }

  /** 计划 t=0 在 span 内的缓冲偏移（slice.offset 是相对过渡起点，这里补窗口偏移）。 */
  private get spanOffsetSec(): number {
    return Math.max(0, this.startOffsetAbsSec - this.span.startSec) / this.stretchRate;
  }

  /** 自动变调：在 B 的六轨总线后插入一个实时颗粒移调器；离线/不支持时返回 false。 */
  async enablePitchShift(): Promise<boolean> {
    if (this.pitchEnabled) return true;
    if (this.clockMode === 'context') return false;
    try {
      if (!(await ensurePitchWorklet(this.ctx))) return false;
      const node = new AudioWorkletNode(this.ctx, 'v3-pitch', {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        outputChannelCount: [2],
        channelCount: 2,
        channelCountMode: 'explicit',
        channelInterpretation: 'speakers',
      });
      this.merger.disconnect();
      this.merger.connect(node);
      node.connect(this.busGain);
      this.pitchNode = node;
      this.pitchEnabled = true;
      return true;
    } catch (error) {
      this.fail(error, 'pitch');
      return false;
    }
  }

  /** 计划时间的 B 移调曲线（半音，0=原调）；startCtx 是过渡起点 ctx 秒。 */
  /** 弱前奏：B 总线先抬 +db，hold 秒后 1.2s 回到 1；不影响后续正常总线。 */
  scheduleIntroLift(db: number, holdSec = 1.5): void {
    if (!Number.isFinite(db) || db <= 0.05) return;
    const now = this.ctx.currentTime;
    const peak = Math.min(4, Math.pow(10, db / 20));
    this.busGain.gain.cancelScheduledValues(now);
    this.busGain.gain.setValueAtTime(peak, now);
    this.busGain.gain.setValueAtTime(peak, now + Math.max(0.2, holdSec));
    this.busGain.gain.linearRampToValueAtTime(1, now + Math.max(0.2, holdSec) + 1.2);
  }

  /**
   * 响度匹配：B 比 A 轻时，在过渡前段抬 B 总线，到 65% 前回到 1；
   * 只补「两首歌母带响度差」，不改逐轨内容，也不改最终 B 的自然响度。
   */
  scheduleMatch(db: number, startCtx: number, releasePct = 0.65): void {
    if (!Number.isFinite(db) || Math.abs(db) < 0.15) return;
    const at = Math.max(this.ctx.currentTime, startCtx);
    const peak = Math.pow(10, Math.max(-15, Math.min(15, db)) / 20);
    const param = this.matchGain.gain;
    param.cancelScheduledValues(at);
    const span = Math.max(0.4, releasePct);
    param.setValueAtTime(peak, at);
    param.setValueAtTime(peak, at + 0.05);
    // 母带差先顶住前 35%，让 B 的弱前奏真正可闻，再在 65% 前缓回 1。
    const holdAt = at + Math.max(0.25, span * 0.35);
    param.setValueAtTime(peak, holdAt);
    param.linearRampToValueAtTime(1, at + span);
  }

  /** 只给指定 stem 的前奏托举；人声可以排除，避免整条总线一起抬。 */
  scheduleStemIntroLift(db: number, startCtx: number, holdSec: number, stems: SixStem[] = [...SIX_STEMS]): void {
    if (!Number.isFinite(db) || Math.abs(db) < 0.1) return;
    const at = Math.max(this.ctx.currentTime, startCtx);
    const peak = Math.pow(10, Math.max(-12, Math.min(12, db)) / 20);
    const hold = Math.max(0.2, holdSec);
    for (const stem of stems) {
      const param = this.lanes.get(stem)?.lift.gain;
      if (!param) continue;
      param.cancelScheduledValues(at);
      param.setValueAtTime(peak, at);
      param.setValueAtTime(peak, at + hold);
      param.linearRampToValueAtTime(1, at + hold + 1.2);
    }
  }

  schedulePitch(points: Array<{ t: number; v: number }>, startCtx: number): void {
    const param = this.pitchNode?.parameters.get('pitch');
    if (!param || !points.length) return;
    const at = Math.max(this.ctx.currentTime, startCtx);
    param.cancelScheduledValues(at);
    const first = points[0]!;
    param.setValueAtTime(Math.max(-12, Math.min(12, first.v)), at + Math.max(0, first.t));
    for (let i = 1; i < points.length; i += 1) {
      const point = points[i]!;
      param.linearRampToValueAtTime(
        Math.max(-12, Math.min(12, point.v)),
        at + Math.max(0, point.t),
      );
    }
  }

  get pitchReady(): boolean {
    return this.pitchEnabled;
  }

  /** 当前实时移调值（半音），供开发者台/验收读取。 */
  get pitchValue(): number {
    return this.pitchNode?.parameters.get('pitch')?.value ?? 0;
  }

  /** 按实际起播位置检查拉伸后的六条音轨是否覆盖计划。 */
  covers(offsetSec: number, planSeconds: number): boolean {
    const offset = offsetSec - this.span.startSec;
    return offset >= -0.05 && SIX_STEMS.every(stem =>
      this.span.stems[stem]?.duration * this.stretchRate >= Math.max(0, offset) + planSeconds * this.tempoRate);
  }

  /** 开始（或重新开始）排程。when 为 ctx 秒；offsetSec 为计划 t=0 对应的曲目绝对秒。 */
  start(when: number, offsetSec?: number): void {
    try {
      if (this.disposed) return;
      const whenCtx = Math.max(this.ctx.currentTime, finite(when, this.ctx.currentTime));
      const offset = finite(offsetSec ?? this.span.startSec, this.span.startSec);
      this.startCtxTime = whenCtx;
      this.startOffsetAbsSec = offset;
      this.anchorCtx = whenCtx;
      this.anchorElement = offset;
      this.anchorRate = this.clockMode === 'context' ? 1 : this.elementRate();
      this.playing = true;
      this.pausedByClock = false;
      this.attachElementListeners();
      this.busGain.gain.cancelScheduledValues(this.ctx.currentTime);
      this.busGain.gain.setValueAtTime(1, this.ctx.currentTime);
      this.startBeds(whenCtx, 0);
      this.startTick();
    } catch (error) {
      this.fail(error, 'start');
    }
  }

  /**
   * 六条分轨的持续 bed：从 `spanOffset + planStartAt*rate` 起播，直接进 lane.gain，
   * 因此 gain/hp/lp/pan（含 '* ' 通配）自动化对 bed 与切片一视同仁。
   * 切片走 lane.input 绕过 lane.gain，避免被 stop/fade 的干声自动化误杀。
   */
  private startBeds(whenCtx: number, planStartAt: number): void {
    this.stopBeds(0);
    const when = Math.max(this.ctx.currentTime, finite(whenCtx, this.ctx.currentTime));
    const rate = this.clockMode === 'context' ? 1 : this.anchorRate / this.stretchRate;
    const baseOffset = this.spanOffsetSec + Math.max(0, finite(planStartAt, 0)) * this.tempoRate / this.stretchRate;
    for (const stem of ['drums', 'bass', 'other', 'vocals', 'guitar', 'piano'] as SixStem[]) {
      const lane = this.lane(stem);
      const buffer = this.span.stems[stem];
      if (!lane || !buffer) {
        if (!buffer) this.warnOnce(`bed:${stem}`, `span 缺少 ${stem} 轨，bed 跳过`);
        continue;
      }
      const offset = Math.min(buffer.duration, Math.max(0, baseOffset));
      const available = buffer.duration - offset;
      if (available <= 0.01) continue;

      const source = this.ctx.createBufferSource();
      const gain = this.ctx.createGain();
      source.buffer = buffer;
      source.playbackRate.value = rate;
      gain.gain.value = 1;
      source.connect(gain);
      gain.connect(lane.gain);

      const bed: BedVoice = {
        stem,
        source,
        gain,
        startCtx: when,
        endCtx: when + available / rate,
      };
      source.onended = () => {
        this.disconnectBed(bed);
        if (this.beds.get(stem) === bed) this.beds.delete(stem);
      };
      this.beds.set(stem, bed);
      try {
        source.start(when, offset, available);
      } catch (error) {
        this.beds.delete(stem);
        this.disconnectBed(bed);
        this.fail(error, `bed start ${stem}`);
      }
    }
  }

  private stopBeds(fadeSec: number): void {
    if (this.beds.size === 0) return;
    const now = this.ctx.currentTime;
    const fade = Math.max(0, finite(fadeSec, 0));
    for (const bed of [...this.beds.values()]) {
      try {
        bed.gain.gain.cancelScheduledValues(now);
        bed.gain.gain.setValueAtTime(Math.max(0.0001, bed.gain.gain.value), now);
        if (fade > 0.001) bed.gain.gain.linearRampToValueAtTime(0.0001, now + fade);
        else bed.gain.gain.setValueAtTime(0.0001, now);
        bed.source.stop(now + fade + 0.004);
      } catch (error) {
        this.fail(error, `bed stop ${bed.stem}`);
      }
    }
    this.beds.clear();
  }

  private restartBeds(planStartAt: number): void {
    this.stopBeds(0.005);
    this.startBeds(this.ctx.currentTime + 0.006, planStartAt);
  }

  private stopBedAt(stem: SixStem | '*', whenCtx: number): void {
    const now = this.ctx.currentTime;
    const when = Math.max(now, whenCtx);
    for (const [key, bed] of [...this.beds.entries()]) {
      if (stem !== '*' && key !== stem) continue;
      if (bed.endCtx <= when) continue;
      try {
        // 未来的 stop 不能从现在就开始淡出，保留引用供 seek / 取消时停掉旧源。
        bed.gain.gain.cancelScheduledValues(when);
        bed.gain.gain.setValueAtTime(1, when);
        bed.gain.gain.linearRampToValueAtTime(0.0001, when + 0.01);
        bed.endCtx = when + 0.012;
        bed.source.stop(when + 0.012);
      } catch (error) {
        this.fail(error, `bed stop event ${key}`);
      }
    }
  }

  private disconnectBed(bed: BedVoice): void {
    for (const node of [bed.source, bed.gain]) {
      try {
        node.disconnect();
      } catch {
        /* already disconnected */
      }
    }
  }

  /** 排入编译后的计划；已开始则从当前进度续排，未开始则以 startCtxTime 为锚点。 */
  applyPlan(plan: CompiledPlan, startCtxTime: number): boolean {
    try {
      if (this.disposed) return false;
      this.plan = plan;
      this.rateAutomations.clear();
      for (const automation of plan.automations) {
        if (automation.deck !== this.deck) continue;
        if (automation.param === 'rate') this.rateAutomations.set(automation.stem, automation);
      }

      if (!this.playing) {
        this.start(startCtxTime, this.span.startSec);
      } else if (this.clockMode === 'context') {
        this.startCtxTime = finite(startCtxTime, this.startCtxTime);
      }
      // element 模式以 start() 的锚点为准，applyPlan 不重复对齐。

      if (this.beds.size !== SIX_STEMS.length) return false;
      const from = Math.max(0, this.currentPlanTime());
      this.cancelAllVoices(0.01);
      this.scheduleDefaultGains(plan, startCtxTime);
      this.scheduleAutomations(from);
      this.scheduleEvents(from);
      return true;
    } catch (error) {
      this.fail(error, 'applyPlan');
      return false;
    }
  }

  /** 停止输出并清掉已排程源；节点保留，可再次 start/applyPlan。 */
  stop(fadeSec = 0.05): void {
    try {
      if (this.disposed) return;
      this.playing = false;
      this.stopTick();
      const fade = Math.max(0, Math.min(2, finite(fadeSec, 0.05)));
      this.fadeMasterOut(fade);
      this.stopBeds(fade);
      this.cancelAllVoices(fade);
    } catch (error) {
      this.fail(error, 'stop');
    }
  }

  /** 外部元素暂停时调用：停源，保留锚点，等 resume()。 */
  pause(): void {
    try {
      if (this.disposed || !this.playing) return;
      this.pausedByClock = true;
      this.stopBeds(0.02);
      this.cancelAllVoices(0.02);
    } catch (error) {
      this.fail(error, 'pause');
    }
  }

  /** 元素恢复播放：按当前元素位置重新对齐并续排。 */
  resume(): void {
    try {
      if (this.disposed || !this.playing || !this.pausedByClock) return;
      this.pausedByClock = false;
      this.reschedule('resume');
    } catch (error) {
      this.fail(error, 'resume');
    }
  }

  /** 过渡结束后 B 常驻：不清节点、不自动停，后续可继续 applyPlan。 */
  keepAlive(): void {
    // 120ms 回交期间保持已排好的尾音；随后元素的回速、seek 不应重启已静音的六条轨。
    this.stopTick();
    this.detachElementListeners();
    this.keepAliveFlag = true;
    this.pausedByClock = false;
  }

  dispose(): void {
    try {
      this.disposed = true;
      this.playing = false;
      this.stopTick();
      this.detachElementListeners();
      this.stopBeds(0);
      this.cancelAllVoices(0);
      for (const voice of this.active) this.disconnectVoice(voice);
      this.active = [];

      for (const lane of this.lanes.values()) {
        this.disconnectAll([
          lane.input,
          lane.gain,
          lane.hp,
          lane.lp,
          lane.pan,
          lane.out,
          lane.echoSend,
          lane.reverbSend,
        ]);
      }
      this.lanes.clear();
      this.disconnectAll([
        this.mix,
        this.splitter,
        this.merger,
        this.widthLeft,
        this.widthRight,
        this.widthCrossL,
        this.widthCrossR,
        this.busGain,
        this.matchGain,
        this.airShelf,
        this.delay,
        this.delayFeedback,
        this.delayWet,
        this.convolver,
        this.reverbIn,
        this.reverbWet,
        ...(this.pitchNode ? [this.pitchNode] : []),
      ]);
      this.reversedBuffers.clear();
      this.plan = null;
      this.rateAutomations.clear();
    } catch (error) {
      this.fail(error, 'dispose');
    }
  }

  // ── graph ────────────────────────────────────────────────────────────────

  private createLane(): Lane {
    const input = this.ctx.createGain();
    const gain = this.ctx.createGain();
    const lift = this.ctx.createGain();
    const hp = this.ctx.createBiquadFilter();
    const lp = this.ctx.createBiquadFilter();
    const pan = this.ctx.createStereoPanner();
    const out = this.ctx.createGain();
    const echoSend = this.ctx.createGain();
    const reverbSend = this.ctx.createGain();

    hp.type = 'highpass';
    hp.frequency.value = 20;
    // Web Audio 的高/低通 Q 以 dB 计。Butterworth 的线性 1/√2 对应 -3.01 dB。
    hp.Q.value = 20 * Math.log10(Math.SQRT1_2);
    lp.type = 'lowpass';
    lp.frequency.value = 20_000;
    lp.Q.value = hp.Q.value;
    pan.pan.value = 0;
    echoSend.gain.value = 0;
    reverbSend.gain.value = 0;

    input.connect(gain);
    gain.connect(lift);
    lift.connect(hp);
    hp.connect(lp);
    lp.connect(pan);
    pan.connect(out);
    out.connect(this.mix);
    out.connect(echoSend);
    echoSend.connect(this.delay);
    // 持续分轨直接接 gain，旧的 input 发送只收到切片。按实际可听音量送混响，
    // 使已淡出的尾音自然衰减，同时不让尚未进入的人声从湿声泄漏。
    out.connect(reverbSend);
    reverbSend.connect(this.reverbIn);

    return { input, gain, lift, hp, lp, pan, out, echoSend, reverbSend };
  }

  private createImpulse(): AudioBuffer {
    const sr = this.ctx.sampleRate;
    const seconds = 0.95;
    const length = Math.max(1, Math.floor(sr * seconds));
    const buffer = this.ctx.createBuffer(2, length, sr);
    for (let ch = 0; ch < 2; ch += 1) {
      const data = buffer.getChannelData(ch);
      let seed = 12345 + ch * 977;
      let lp = 0;
      const decay = sr * 0.26;
      for (let i = 0; i < length; i += 1) {
        seed = (seed * 1103515245 + 12345) & 0x7fffffff;
        const noise = (seed / 0x7fffffff) * 2 - 1;
        // 一级低通让 IR 变暗、去掉“哔/啪”的离散回声感；
        // 不用早期反射尖峰，避免听起来像延迟。
        lp += 0.28 * (noise - lp);
        const env = Math.exp(-i / decay);
        data[i] = lp * env * 0.15 * (ch === 0 ? 1 : 0.96);
      }
    }
    return buffer;
  }

  private noise(): AudioBuffer {
    if (this.noiseBuffer) return this.noiseBuffer;
    const sr = this.ctx.sampleRate;
    const length = Math.max(1, Math.floor(sr * 2));
    const buffer = this.ctx.createBuffer(2, length, sr);
    for (let ch = 0; ch < 2; ch += 1) {
      const data = buffer.getChannelData(ch);
      let seed = 987654321 + ch * 7919;
      for (let i = 0; i < length; i += 1) {
        seed = (seed * 1664525 + 1013904223) & 0xffffffff;
        data[i] = (seed / 0xffffffff) * 2 - 1;
      }
    }
    this.noiseBuffer = buffer;
    return buffer;
  }

  private applyWidthValue(width: number, atCtx: number): void {
    this.widthValue = Math.min(1, Math.max(0, width));
    const gains = widthMatrixGains(width);
    const param = (node: GainNode, value: number) => {
      node.gain.cancelScheduledValues(atCtx);
      node.gain.setValueAtTime(value, atCtx);
    };
    param(this.widthLeft, gains.left);
    param(this.widthRight, gains.right);
    param(this.widthCrossL, gains.cross);
    param(this.widthCrossR, gains.cross);
  }

  // ── automation ───────────────────────────────────────────────────────────

  /**
   * 兜底交叉淡化：没有显式 gain 自动化的轨，按 A 1→0 / B 0→1 走完整段。
   *
   * 40 条手法里大量只写滤波/切片/空间，默认让两条 bed 都以 1 起播会瞬间 +6 dB，
   * 而且 B 的 bed 会从第一拍就压住 A。这里把「没写增益」解释成最基础的等增益换手；
   * 一旦某条轨自己写了 gain（含 '*'），以它为准，不再叠加兜底。
   */
  private scheduleDefaultGains(plan: CompiledPlan, startCtxTime: number): void {
    const now = this.ctx.currentTime;
    const base = this.deck === 'a' ? 1 : 0;
    const target = this.deck === 'a' ? 0 : 1;
    const end = Math.max(startCtxTime + 0.05, this.ctxTimeForPlan(Math.max(0.2, plan.durationSec)));
    for (const [stem, lane] of this.lanes) {
      const explicit = plan.automations.some(
        (a) => a.deck === this.deck && a.param === 'gain' && (a.stem === stem || a.stem === '*'),
      );
      if (explicit) continue;
      const param = lane.gain.gain;
      param.cancelScheduledValues(now);
      param.setValueAtTime(base, Math.max(now, startCtxTime));
      param.linearRampToValueAtTime(target, end);
    }
  }

  // 六轨下游还有元素共用的滤波器。最后一段令分轨自身的滤波器真正直通，
  // 不让额外的一层 20 Hz / 20 kHz 滤波与带尾音的效果总线一起被瞬间移除。
  private settleReturns(plan: CompiledPlan, from: number): void {
    if (plan.dryAtSec === undefined) return;
    const dry = plan.dryAtSec;
    const end = dry + (plan.durationSec - dry) * 0.8;
    const wetStart = dry - Math.min(0.65, plan.durationSec * 0.12);
    for (const [param, level] of [[this.reverbWet.gain, 0.6], [this.delayWet.gain, 1]] as const) {
      this.scheduleParam(param, [
        { t: wetStart, v: level, curve: 'linear' },
        { t: end, v: 0, curve: 'linear' },
      ], from, v => v);
    }
    if (this.deck !== 'b') return;
    const now = this.ctx.currentTime;
    for (const lane of this.lanes.values()) {
      for (const [param, target] of [[lane.hp.frequency, 0], [lane.lp.frequency, this.ctx.sampleRate / 2]] as const) {
        // 此处已由计划明确写入 20Hz/20kHz。不在同一采样点 cancelAndHold，
        // 否则 Chromium 会在紧接的频率斜坡起点产生瞬态。
        const at = Math.max(now, this.ctxTimeForPlan(dry));
        const neutral = param === lane.hp.frequency ? 20 : Math.min(20_000, this.ctx.sampleRate / 2);
        param.cancelScheduledValues(at + 0.001);
        param.setValueAtTime(neutral, at);
        param.linearRampToValueAtTime(target, Math.max(now + 0.01, this.ctxTimeForPlan(end)));
      }
    }
  }

  private scheduleAutomations(fromPlanTime: number): void {
    const plan = this.plan;
    if (!plan) return;
    for (const automation of plan.automations) {
      if (automation.deck !== this.deck) continue;
      if (automation.param === 'rate') continue;
      try {
        if (automation.param === 'width') {
          this.scheduleWidthAutomation(automation, fromPlanTime);
          continue;
        }
        if (automation.param === 'air') {
          this.scheduleParam(this.airShelf.gain, automation.points, fromPlanTime, (v) => v);
          continue;
        }
        const targets = automation.stem === '*' ? [...this.lanes.values()] : [this.lane(automation.stem)];
        for (const lane of targets) {
          if (!lane) continue;
          if (automation.stem === '*' && automation.param === 'gain' &&
              plan.automations.some(a => a.deck === this.deck && a.param === 'gain' && a.stem !== '*' && this.lane(a.stem) === lane)) continue;
          const param = this.paramFor(lane, automation.param);
          if (param) this.scheduleParam(param, automation.points, fromPlanTime, (v) => v);
        }
      } catch (error) {
        this.fail(error, `automation ${automation.key}`);
      }
    }
    this.settleReturns(plan, fromPlanTime);
  }

  private paramFor(lane: Lane, param: CompiledAutomation['param']): AudioParam | null {
    switch (param) {
      case 'gain':
        return lane.gain.gain;
      case 'hp':
        return lane.hp.frequency;
      case 'lp':
        return lane.lp.frequency;
      case 'pan':
        return lane.pan.pan;
      case 'echo':
        return lane.echoSend.gain;
      case 'reverb':
        return lane.reverbSend.gain;
      case 'air':
        return null;
      default:
        return null;
    }
  }

  private scheduleWidthAutomation(automation: CompiledAutomation, fromPlanTime: number): void {
    const gains = (width: number) => widthMatrixGains(width);
    this.scheduleParam(this.widthLeft.gain, automation.points, fromPlanTime, (v) => gains(v).left);
    this.scheduleParam(this.widthRight.gain, automation.points, fromPlanTime, (v) => gains(v).right);
    this.scheduleParam(this.widthCrossL.gain, automation.points, fromPlanTime, (v) => gains(v).cross);
    this.scheduleParam(this.widthCrossR.gain, automation.points, fromPlanTime, (v) => gains(v).cross);
  }

  private scheduleParam(
    param: AudioParam,
    points: CompiledPoint[],
    fromPlanTime: number,
    map: (value: number) => number,
  ): void {
    if (points.length === 0) return;
    const now = this.ctx.currentTime;
    const valueAt = map(interpolatePoints(points, fromPlanTime));
    param.cancelScheduledValues(now);
    param.setValueAtTime(valueAt, now);

    let previous: CompiledPoint | null = null;
    for (const point of points) {
      if (point.t <= fromPlanTime + 1e-6) previous = point;
      else break;
    }
    let lastValue = valueAt;
    for (const point of points) {
      if (point.t <= fromPlanTime + 1e-6) continue;
      const when = Math.max(now + 0.001, this.ctxTimeForPlan(point.t));
      const target = map(point.v);
      if (previous?.curve === 'hold') {
        param.setValueAtTime(target, when);
      } else if (previous?.curve === 'exp' && lastValue > 0 && target > 0) {
        param.exponentialRampToValueAtTime(target, when);
      } else {
        param.linearRampToValueAtTime(target, when);
      }
      previous = point;
      lastValue = target;
    }
  }

  // ── events ───────────────────────────────────────────────────────────────

  private scheduleEvents(fromPlanTime: number): void {
    const plan = this.plan;
    if (!plan) return;
    for (const event of plan.events) {
      try {
        if (event.kind === 'synth') {
          if (this.playSynth) this.scheduleSynth(event, fromPlanTime);
          continue;
        }
        if (event.deck !== this.deck) continue;
        if (event.kind === 'stop') {
          this.scheduleStop(event, fromPlanTime);
        } else {
          // stop 只停当下已经排程的 bed/voice，不阻断之后的新切片
          //（loop-roll / beat-repeat / drum-fill 都是“先停 bed，再在停点上打切片”）。
          this.scheduleSlice(event, fromPlanTime);
        }
      } catch (error) {
        this.fail(error, `event ${event.kind}@${event.at}`);
      }
    }
  }

  private scheduleSlice(slice: CompiledSlice, fromPlanTime: number): void {
    const buffer = slice.reverse ? this.reversedBuffer(slice.stem) : this.span.stems[slice.stem];
    if (!buffer) {
      this.warnOnce(`missing:${slice.stem}`, `span 缺少 ${slice.stem} 轨，跳过 slice`);
      return;
    }
    const musicalRate = Math.max(0.05, Math.min(2, finite(slice.rate ?? this.rateAt(slice.stem, slice.at), 1)));
    // 手法里的 rate 是「相对原速」的音乐效果；元素在变速对齐时还要再乘一次全局速率，
    // 否则六轨切片会比床快/慢 tempoRate 倍，过渡结束回元素时会有可听的速率跳变。
    const clockRate = this.clockMode === 'element' ? Math.max(0.05, this.anchorRate) : 1;
    const rate = Math.max(0.05, Math.min(2, musicalRate * clockRate / this.stretchRate));
    const spanOffset = this.spanOffsetSec;
    // slice.offset 是相对过渡起点（计划 t=0）的秒数；spanOffset 把它换算到
    // 当前窗口内的缓冲位置。
    const sourceOffset = spanOffset + Math.max(0, slice.offset) / this.stretchRate;

    let bufferOffset: number;
    let available: number;
    if (slice.reverse) {
      const total = buffer.duration;
      const segment = Math.min(slice.duration / this.stretchRate, total - sourceOffset);
      if (segment <= 0.005) return;
      bufferOffset = total - (sourceOffset + segment);
      available = segment;
    } else {
      if (sourceOffset >= buffer.duration) return;
      bufferOffset = sourceOffset;
      available = Math.min(slice.duration / this.stretchRate, buffer.duration - sourceOffset);
    }
    if (available <= 0.005) return;

    const planNow = Math.max(0, this.currentPlanTime());
    const playFrom = Math.max(slice.at, planNow, fromPlanTime);
    let skip = Math.max(0, playFrom - slice.at) * this.tempoRate * rate / clockRate;
    if (skip >= available - 0.005) return;
    const remaining = available - skip;
    skip = Math.min(skip, Math.max(0, buffer.duration - bufferOffset));
    const offset = Math.min(buffer.duration - 0.001, bufferOffset + skip);
    if (!slice.loop && offset >= buffer.duration) return;

    const startCtx = Math.max(this.ctx.currentTime + 0.003, this.ctxTimeForPlan(playFrom));
    const endCtx = startCtx + remaining / rate;

    const source = this.ctx.createBufferSource();
    source.buffer = buffer;
    source.playbackRate.value = rate;
    source.loop = Boolean(slice.loop);
    if (source.loop) {
      source.loopStart = 0;
      source.loopEnd = buffer.duration;
    }

    const gain = this.ctx.createGain();
    const level = Math.max(0, Math.min(1, finite(slice.gain ?? 1, 1)));
    // 切片是硬起硬停的短音源；不加 4ms 起音/12ms 收尾，边界会出咔哒。
    // 释放时间按切片实际长度收紧，避免极短切片把整个包络压成负值。
    const spanSec = Math.max(0.01, endCtx - startCtx);
    const attack = Math.min(0.004, spanSec * 0.3);
    const release = Math.min(0.012, spanSec * 0.35);
    gain.gain.setValueAtTime(0, startCtx);
    gain.gain.linearRampToValueAtTime(level, startCtx + attack);
    gain.gain.setValueAtTime(level, Math.max(startCtx + attack, endCtx - release));
    gain.gain.linearRampToValueAtTime(0, endCtx);
    let pan: StereoPannerNode | null = null;
    if (Number.isFinite(slice.pan) && slice.pan !== 0) {
      pan = this.ctx.createStereoPanner();
      pan.pan.value = Math.min(1, Math.max(-1, slice.pan!));
    }
    const lane = this.lane(slice.stem);
    if (!lane) return;
    if (pan) {
      source.connect(pan);
      pan.connect(gain);
    } else {
      source.connect(gain);
    }
    // postGain 切片接在 lane.gain 之后：B 的 bed 还压得很低时，仍能听到
    // 从后段偷来的低频/鼓点骨架；hp/lp/pan 依旧生效。
    gain.connect(slice.postGain ? lane.hp : lane.input);

    const voice = this.registerVoice(slice.stem, startCtx, endCtx, gain, [source], pan ? [pan, gain] : [gain]);
    source.onended = () => this.forgetVoice(voice);
    try {
      source.start(startCtx, offset, slice.loop ? undefined : remaining);
    } catch (error) {
      this.forgetVoice(voice);
      this.fail(error, `slice start ${slice.stem}`);
    }
  }

  private scheduleStop(stop: CompiledStop, fromPlanTime: number): void {
    const when = Math.max(this.ctx.currentTime, this.ctxTimeForPlan(Math.max(stop.at, fromPlanTime)));
    for (const voice of [...this.active]) {
      if (stop.stem && voice.stem !== stop.stem) continue;
      if (voice.startCtx > when + 0.001) continue;
      if (voice.endCtx <= when) continue;
      this.stopVoiceAt(voice, when);
    }
    this.stopBedAt(stop.stem ?? '*', when);
  }

  private scheduleSynth(event: CompiledSynth, fromPlanTime: number): void {
    const planNow = Math.max(0, this.currentPlanTime());
    const playFrom = Math.max(event.at, fromPlanTime, planNow);
    if (playFrom >= event.at + event.duration - 0.005) return;
    const startCtx = Math.max(this.ctx.currentTime + 0.003, this.ctxTimeForPlan(playFrom));
    const skipped = Math.max(0, playFrom - event.at);
    const duration = Math.max(0.02, event.duration - skipped);
    const endCtx = startCtx + duration;
    const peak = Math.min(SYNTH_PEAK, Math.max(0.001, finite(event.gain ?? 0.35, 0.35)));

    const gain = this.ctx.createGain();
    gain.gain.value = 0;
    const stoppables: AudioScheduledSourceNode[] = [];
    const nodes: AudioNode[] = [gain];
    let pan: StereoPannerNode | null = null;
    if (Number.isFinite(event.pan) && event.pan !== 0) {
      pan = this.ctx.createStereoPanner();
      pan.pan.value = Math.min(1, Math.max(-1, event.pan!));
    }
    if (pan) {
      gain.connect(pan);
      pan.connect(this.mix);
      nodes.push(pan);
    } else {
      gain.connect(this.mix);
    }

    const env = (attack: number, release: number) => {
      const t0 = startCtx;
      const holdEnd = Math.max(t0 + attack, endCtx - release);
      gain.gain.setValueAtTime(0, t0);
      gain.gain.linearRampToValueAtTime(peak, t0 + Math.min(attack, duration * 0.5));
      gain.gain.setValueAtTime(peak, holdEnd);
      gain.gain.linearRampToValueAtTime(0.0001, endCtx);
    };

    switch (event.voice) {
      case 'noise-riser': {
        const source = this.ctx.createBufferSource();
        source.buffer = this.noise();
        const filter = this.ctx.createBiquadFilter();
        filter.type = 'bandpass';
        filter.Q.value = 1.4;
        const from = Math.min(20_000, Math.max(20, finite(event.fromHz ?? 180, 180)));
        const to = Math.min(20_000, Math.max(from, finite(event.toHz ?? 8_000, 8_000)));
        filter.frequency.setValueAtTime(from, startCtx);
        filter.frequency.exponentialRampToValueAtTime(Math.max(20, to), endCtx);
        source.connect(filter);
        filter.connect(gain);
        nodes.push(filter);
        stoppables.push(source);
        env(0.08, 0.05);
        try {
          source.start(startCtx, 0, duration);
        } catch {
          /* ignore */
        }
        break;
      }
      case 'impact': {
        const source = this.ctx.createBufferSource();
        source.buffer = this.noise();
        const filter = this.ctx.createBiquadFilter();
        filter.type = 'lowpass';
        filter.frequency.value = Math.max(80, finite(event.toHz ?? 180, 180));
        const body = this.ctx.createOscillator();
        body.type = 'sine';
        body.frequency.setValueAtTime(Math.max(30, finite(event.fromHz ?? 90, 90)), startCtx);
        body.frequency.exponentialRampToValueAtTime(35, endCtx);
        const bodyGain = this.ctx.createGain();
        bodyGain.gain.value = 0.5;
        source.connect(filter);
        filter.connect(gain);
        body.connect(bodyGain);
        bodyGain.connect(gain);
        nodes.push(filter, bodyGain);
        stoppables.push(source, body);
        env(0.004, duration * 0.85);
        try {
          source.start(startCtx, 0, duration);
          body.start(startCtx);
          body.stop(endCtx);
        } catch {
          /* ignore */
        }
        break;
      }
      case 'sub-drop': {
        const osc = this.ctx.createOscillator();
        osc.type = 'sine';
        const from = Math.min(400, Math.max(20, finite(event.fromHz ?? 120, 120)));
        const to = Math.min(from, Math.max(20, finite(event.toHz ?? 32, 32)));
        osc.frequency.setValueAtTime(from, startCtx);
        osc.frequency.exponentialRampToValueAtTime(to, endCtx);
        osc.connect(gain);
        stoppables.push(osc);
        env(0.01, duration * 0.7);
        try {
          osc.start(startCtx);
          osc.stop(endCtx);
        } catch {
          /* ignore */
        }
        break;
      }
      case 'vinyl': {
        const source = this.ctx.createBufferSource();
        source.buffer = this.noise();
        source.loop = true;
        const filter = this.ctx.createBiquadFilter();
        filter.type = 'highpass';
        filter.frequency.value = 1_800;
        source.connect(filter);
        filter.connect(gain);
        nodes.push(filter);
        stoppables.push(source);
        env(0.05, 0.1);
        try {
          source.start(startCtx, 0, duration);
        } catch {
          /* ignore */
        }
        break;
      }
      case 'static': {
        const source = this.ctx.createBufferSource();
        source.buffer = this.noise();
        source.loop = true;
        source.connect(gain);
        stoppables.push(source);
        env(0.01, 0.1);
        try {
          source.start(startCtx, 0, duration);
        } catch {
          /* ignore */
        }
        break;
      }
      case 'click': {
        const osc = this.ctx.createOscillator();
        osc.type = 'square';
        osc.frequency.value = Math.max(80, finite(event.fromHz ?? 1_200, 1_200));
        osc.connect(gain);
        stoppables.push(osc);
        env(0.002, duration * 0.9);
        try {
          osc.start(startCtx);
          osc.stop(endCtx);
        } catch {
          /* ignore */
        }
        break;
      }
      case 'sweep':
      default: {
        const osc = this.ctx.createOscillator();
        osc.type = 'sine';
        const from = Math.min(20_000, Math.max(20, finite(event.fromHz ?? 300, 300)));
        const to = Math.min(20_000, Math.max(20, finite(event.toHz ?? 3_000, 3_000)));
        osc.frequency.setValueAtTime(from, startCtx);
        osc.frequency.exponentialRampToValueAtTime(to, endCtx);
        osc.connect(gain);
        stoppables.push(osc);
        env(0.02, 0.15);
        try {
          osc.start(startCtx);
          osc.stop(endCtx);
        } catch {
          /* ignore */
        }
        break;
      }
    }

    const voice = this.registerVoice(null, startCtx, endCtx, gain, stoppables, nodes);
    const primary = stoppables[0];
    if (primary) primary.onended = () => this.forgetVoice(voice);
  }

  // ── clock ────────────────────────────────────────────────────────────────

  private ctxTimeForPlan(t: number): number {
    if (this.clockMode === 'context') return this.startCtxTime + Math.max(0, t);
    const rate = Math.max(0.05, this.anchorRate);
    return this.anchorCtx + (this.startOffsetAbsSec + Math.max(0, t) * this.tempoRate - this.anchorElement) / rate;
  }

  private currentPlanTime(): number {
    if (this.clockMode === 'context') return this.ctx.currentTime - this.startCtxTime;
    return (this.element.currentTime - this.startOffsetAbsSec) / this.tempoRate;
  }

  private elementRate(): number {
    const el = this.element as DeckClockSource | null | undefined;
    const rate = el?.playbackRate;
    return Number.isFinite(rate) && rate && rate > 0 ? rate : 1;
  }

  private startTick(): void {
    if (this.clockMode !== 'element' || this.tick !== null || this.disposed) return;
    this.tick = setInterval(() => this.tickOnce(), TICK_MS);
  }

  private stopTick(): void {
    if (this.tick !== null) {
      clearInterval(this.tick);
      this.tick = null;
    }
  }

  private tickOnce(): void {
    try {
      if (!this.playing || this.disposed || !this.plan) return;
      if (this.clockMode !== 'element') return;
      if (this.element.paused) return;
      const planNow = this.currentPlanTime();
      if (planNow < -DEFAULT_LOOKAHEAD_SEC) return;
      if (this.isWarping(planNow)) return;
      const expected = this.anchorElement + (this.ctx.currentTime - this.anchorCtx) * this.anchorRate;
      const actual = this.element.currentTime;
      if (Math.abs(actual - expected) > DRIFT_LIMIT_SEC) {
        this.reschedule('drift');
      } else if (Math.abs(this.elementRate() - this.anchorRate) > RATE_EPS) {
        this.reschedule('rate');
      }
    } catch (error) {
      this.fail(error, 'tick');
    }
  }

  private reschedule(reason: string): void {
    if (!this.plan || this.disposed || !this.playing) return;
    try {
      this.cancelAllVoices(0.01);
      if (this.clockMode === 'element') {
        this.anchorCtx = this.ctx.currentTime;
        this.anchorElement = this.element?.currentTime ?? this.anchorElement;
        this.anchorRate = this.elementRate();
      }
      const from = Math.max(0, this.currentPlanTime());
      this.restartBeds(from);
      this.scheduleAutomations(from);
      this.scheduleEvents(from);
      void reason;
    } catch (error) {
      this.fail(error, `reschedule:${reason}`);
    }
  }

  private isWarping(planTime: number): boolean {
    for (const stem of this.lanes.keys()) {
      if (Math.abs(this.rateAt(stem, planTime) - 1) > RATE_EPS) return true;
    }
    return false;
  }

  private rateAt(stem: SixStem, planTime: number): number {
    const specific = this.rateAutomations.get(stem);
    const wildcard = this.rateAutomations.get('*');
    const automation = specific ?? wildcard;
    if (!automation || automation.points.length === 0) return 1;
    return Math.min(2, Math.max(0.05, interpolatePoints(automation.points, planTime)));
  }

  // ── element events ───────────────────────────────────────────────────────

  private attachElementListeners(): void {
    if (this.listenersAttached) return;
    const el = this.element as DeckClockSource | null | undefined;
    const add = el?.addEventListener;
    if (!el || typeof add !== 'function') return;
    add.call(el, 'pause', this.handlePause);
    add.call(el, 'play', this.handlePlay);
    add.call(el, 'seeked', this.handleSeeked);
    add.call(el, 'ratechange', this.handleRateChange);
    add.call(el, 'ended', this.handleEnded);
    this.listenersAttached = true;
  }

  private detachElementListeners(): void {
    if (!this.listenersAttached) return;
    const el = this.element as DeckClockSource | null | undefined;
    const remove = el?.removeEventListener;
    if (el && typeof remove === 'function') {
      remove.call(el, 'pause', this.handlePause);
      remove.call(el, 'play', this.handlePlay);
      remove.call(el, 'seeked', this.handleSeeked);
      remove.call(el, 'ratechange', this.handleRateChange);
      remove.call(el, 'ended', this.handleEnded);
    }
    this.listenersAttached = false;
  }

  private handleElementEnded(): void {
    if (this.keepAliveFlag) {
      this.stopBeds(0.05);
      this.cancelAllVoices(0.05);
      return;
    }
    this.stop(0.08);
  }

  // ── voices ───────────────────────────────────────────────────────────────

  private registerVoice(
    stem: SixStem | null,
    startCtx: number,
    endCtx: number,
    gain: GainNode,
    stoppables: AudioScheduledSourceNode[],
    nodes: AudioNode[],
  ): PlayingVoice {
    const voice: PlayingVoice = { stem, startCtx, endCtx, gain, stoppables, nodes };
    this.active.push(voice);
    return voice;
  }

  private forgetVoice(voice: PlayingVoice): void {
    const index = this.active.indexOf(voice);
    if (index >= 0) this.active.splice(index, 1);
    this.disconnectVoice(voice);
  }

  private disconnectVoice(voice: PlayingVoice): void {
    for (const node of voice.nodes) {
      try {
        node.disconnect();
      } catch {
        /* already disconnected */
      }
    }
    for (const source of voice.stoppables) {
      try {
        source.disconnect();
      } catch {
        /* ignore */
      }
    }
  }

  private stopVoiceAt(voice: PlayingVoice, whenCtx: number): void {
    const now = this.ctx.currentTime;
    const when = Math.max(now, whenCtx);
    try {
      voice.gain.gain.cancelScheduledValues(now);
      voice.gain.gain.setValueAtTime(Math.max(0.0001, voice.gain.gain.value), now);
      voice.gain.gain.linearRampToValueAtTime(0.0001, when + 0.01);
    } catch {
      /* ignore */
    }
    for (const source of voice.stoppables) {
      try {
        source.stop(Math.max(when, now) + 0.012);
      } catch {
        /* already stopped */
      }
    }
    const index = this.active.indexOf(voice);
    if (index >= 0) this.active.splice(index, 1);
    // 离线渲染期间定时器不会随音频时间推进；交给 onended 清理，避免提前断开。
    if (this.clockMode === 'element') {
      setTimeout(() => this.disconnectVoice(voice), Math.max(0, (when - now + 0.05) * 1000));
    }
  }

  private cancelAllVoices(fadeSec: number): void {
    const now = this.ctx.currentTime;
    const fade = Math.max(0, finite(fadeSec, 0));
    for (const voice of [...this.active]) {
      try {
        if (fade > 0.001) {
          voice.gain.gain.cancelScheduledValues(now);
          voice.gain.gain.setValueAtTime(Math.max(0.0001, voice.gain.gain.value), now);
          voice.gain.gain.linearRampToValueAtTime(0.0001, now + fade);
        } else {
          voice.gain.gain.cancelScheduledValues(now);
          voice.gain.gain.setValueAtTime(0.0001, now);
        }
        for (const source of voice.stoppables) {
          try {
            source.stop(now + fade + 0.004);
          } catch {
            /* already stopped */
          }
        }
      } catch (error) {
        this.fail(error, 'cancel voice');
      }
      if (this.clockMode === 'element') {
        setTimeout(() => this.disconnectVoice(voice), Math.max(0, (fade + 0.06) * 1000));
      }
    }
    this.active = [];
  }

  private fadeMasterOut(fadeSec: number): void {
    const now = this.ctx.currentTime;
    try {
      this.busGain.gain.cancelScheduledValues(now);
      this.busGain.gain.setValueAtTime(Math.max(0.0001, this.busGain.gain.value), now);
      if (fadeSec > 0.001) this.busGain.gain.linearRampToValueAtTime(0.0001, now + fadeSec);
      else this.busGain.gain.setValueAtTime(0.0001, now);
    } catch (error) {
      this.fail(error, 'fadeMasterOut');
    }
  }

  // ── helpers ──────────────────────────────────────────────────────────────

  private lane(stem: SixStem): Lane | undefined {
    return this.lanes.get(stem);
  }

  private reversedBuffer(stem: SixStem): AudioBuffer {
    const cached = this.reversedBuffers.get(stem);
    if (cached) return cached;
    const source = this.span.stems[stem];
    const channels = Math.max(1, source.numberOfChannels);
    const buffer = this.ctx.createBuffer(channels, source.length, source.sampleRate);
    for (let ch = 0; ch < channels; ch += 1) {
      const src = source.getChannelData(Math.min(ch, source.numberOfChannels - 1));
      const dst = buffer.getChannelData(ch);
      for (let i = 0, j = src.length - 1; i < dst.length; i += 1, j -= 1) dst[i] = src[j] ?? 0;
    }
    this.reversedBuffers.set(stem, buffer);
    return buffer;
  }

  private disconnectAll(nodes: AudioNode[]): void {
    for (const node of nodes) {
      try {
        node.disconnect();
      } catch {
        /* ignore */
      }
    }
  }

  private warnOnce(key: string, message: string): void {
    if (this.warned.has(key)) return;
    this.warned.add(key);
    console.warn(`[v3] deck ${this.deck}: ${message}`);
  }

  private fail(error: unknown, where: string): void {
    try {
      this.onError?.(error);
    } catch {
      /* onError 自身抛错也不能外泄 */
    }
    console.warn(`[v3] deck ${this.deck} ${where} 失败：`, error);
  }
}
