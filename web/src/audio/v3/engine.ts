/**
 * V3Engine：把 SixStemDeck 接到主链路的 deck 图上。
 *
 * 生命周期（docs/zilux2-v3-six-track.md §5.4）：
 *   prepareV3(plan, options)  → 预取 A/B 两侧六轨 span、建两条 deck（异步，失败返回 null）
 *   startV3(plan, clock)      → mixGain 0 / stemGain 1，两条 deck 同锚点排程
 *   finishV3()                → 停 A，B 的 deck 常驻并把 B 交回元素支路（下一段过渡再复用）
 *   restoreV3()               → 任一步失败：mixGain 1 / stemGain 0，回落标准路径
 *   disposeV3(element)        → 换曲/停止：拆掉该元素上的 deck，恢复标准支路
 *
 * 约定：调用方在 startV3 前已经让 A/B 两个 <audio> 起播并 seek 到位；本模块不 play/pause 元素。
 * 所有公开函数都不抛异常：失败返回 null/false 并走 restore。
 */

import type { OnlineTrack } from '../../online/types';
import { SIX_STEMS, type SixStemSpan, type V3RecipePlan } from './types';
import type { CompiledPlan } from './plan';
import { applyStemFitToPlan, compilePlan } from './plan';
import { SixStemDeck } from './deck';
import { stretchSixStems } from './tempo';
import { loadSixStemSpan, sixStemWindowSec } from './stemSource';
import { matchVocalPhrases } from './vocalMatch';
import { detectVocalPhrases, planVocalThread } from './vocalThread';
import { auditCompiledPlan, type PlanAuditReport } from './mixAudit';
import { V3_POLICY_CONFIG } from './policyConfig';
import { useDailyExchange } from './dailyExchange';
import { analyzeSixStemSpan, limitIntroBoost, sixTrackMatchDb, stemActivity, stemFitMap, stemTimingMap } from './stemFeatures';
import { analyzeMixFeatures, measureMixCoherence } from './mixFeatures';
import { refineAdaptiveForFit } from './adaptive';
import {
  attachDeckToGraph,
  deckAudioContext,
  deckStemInput,
  setDeckMixGain,
  setDeckStemGain,
  setSixTrackHeadroom,
} from '../../core/audioTap';

export type V3PlanInput = V3RecipePlan | CompiledPlan;

export interface V3PrepareOptions {
  /** 当前发声 deck（A） */
  active: HTMLAudioElement;
  /** 预留给下一首的 deck（B） */
  standby: HTMLAudioElement;
  trackA: OnlineTrack;
  trackB: OnlineTrack;
  /** A 过渡起点（曲目绝对秒） */
  aStartSec: number;
  /** B 进入点（曲目绝对秒） */
  bStartSec: number;
  /** 过渡时长覆盖；缺省用 plan.durationSec */
  durationSec?: number;
  /** 用户倍速，与用于微调 B 的相对速率分开。 */
  baseRate?: number;
  /** 两侧额外尾巴（秒），缺省 1.5；保证 B 在暗场后还有内容 */
  tailSec?: number;
  /** 已解好的 span（离线/lab/测试）；给了就跳过网络加载 */
  spans?: { a?: SixStemSpan; b?: SixStemSpan };
  signal?: AbortSignal;
  onProgress?: (stage: 'a' | 'b', ratio: number) => void;
  /** 六轨音色匹配结果（0..1，越高越接近，可干净替换） */
  onFit?: (fits: Record<string, number>) => void;
  onError?: (error: unknown) => void;
}

const deckRegistry = new WeakMap<HTMLAudioElement, SixStemDeck>();
let activeEngine: V3Engine | null = null;

function report(onError: ((error: unknown) => void) | undefined, error: unknown): void {
  try {
    onError?.(error);
  } catch {
    /* 回调自身抛错也不能外泄 */
  }
  console.warn('[v3] engine:', error);
}

function trackDurationSec(track: OnlineTrack): number {
  const ms = Number.isFinite(track.durationMs) ? track.durationMs : 0;
  return ms > 0 ? ms / 1000 : 0;
}

export class V3Engine {
  private readonly options: V3PrepareOptions;
  private deckA: SixStemDeck | null = null;
  private deckB: SixStemDeck | null = null;
  private prepared = false;
  private started = false;
  private disposed = false;
  private planId: string | null = null;
  private compiled: CompiledPlan | null = null;
  private audit: PlanAuditReport | null = null;
  private fits: Record<string, number> | null = null;

  constructor(options: V3PrepareOptions) {
    this.options = options;
  }

  get ready(): boolean {
    return this.prepared && !this.disposed && this.deckA !== null && this.deckB !== null;
  }

  get startedFlag(): boolean {
    return this.started;
  }

  get decks(): { a: SixStemDeck | null; b: SixStemDeck | null } {
    return { a: this.deckA, b: this.deckB };
  }

  /** 开发者可视化：start() 实际编译出的计划（含长基线/高频让位/人声换手）。 */
  get compiledPlan(): CompiledPlan | null {
    return this.compiled;
  }

  /** 最近一次实际排程计划的只读审计结果；不参与音频调度。 */
  get planAudit(): PlanAuditReport | null {
    return this.audit;
  }

  /** 开发者可视化：本次六轨音色匹配度（0..1）。 */
  get fitValues(): Record<string, number> | null {
    return this.fits;
  }

  /** 预取两侧 span 并建 deck；返回是否可用。永不 reject。 */
  async prepare(plan: V3PlanInput): Promise<boolean> {
    try {
      if (this.disposed) return false;
      const { active, standby, trackA, trackB } = this.options;
      if (!active || !standby) return false;

      if (!attachDeckToGraph(active)) {
        report(this.options.onError, new Error('attachDeckToGraph(A) 失败'));
        return false;
      }
      if (!attachDeckToGraph(standby)) {
        report(this.options.onError, new Error('attachDeckToGraph(B) 失败'));
        return false;
      }
      const ctx = deckAudioContext(active) ?? deckAudioContext(standby);
      if (!ctx) {
        report(this.options.onError, new Error('deck AudioContext 未建立'));
        return false;
      }
      const busA = deckStemInput(active);
      const busB = deckStemInput(standby);
      if (!busA || !busB) {
        report(this.options.onError, new Error('deckStemInput 缺失'));
        return false;
      }

      const planStartA = Math.max(0, Number.isFinite(this.options.aStartSec) ? this.options.aStartSec : active.currentTime);
      let planStartB = Math.max(0, Number.isFinite(this.options.bStartSec) ? this.options.bStartSec : standby.currentTime);
      const duration = Math.max(
        0.2,
        Number.isFinite(this.options.durationSec) ? this.options.durationSec! : plan.durationSec,
      );
      let measuredA: ReturnType<typeof stemActivity> | undefined;
      let measuredB: ReturnType<typeof stemActivity> | undefined;
      const tail = Math.max(0, Number.isFinite(this.options.tailSec) ? this.options.tailSec! : 1.5);

      const baseRate = this.options.baseRate ?? 1;
      const tempoRate = 'tempoRate' in plan ? plan.tempoRate ?? 1 : 1;
      const bRate = baseRate * tempoRate;
      this.options.onProgress?.('a', 0);
      const spanA = this.options.spans?.a ?? (await this.loadSpan(
        ctx,
        trackA,
        planStartA,
        this.clampEnd(trackA, planStartA, planStartA + duration + tail),
        'a',
      ));
      this.options.onProgress?.('b', 0);
      // 候选只读取同一批已分离的窗口，不为试听下一句多请求一个 30s 分离任务。
      const endB = planStartB + duration * tempoRate + tail;
      const windowSec = sixStemWindowSec();
      const limit = Math.ceil(endB / windowSec) * windowSec;
      const cues = 'exchange' in plan && plan.handoff && useDailyExchange(plan) ? plan.phraseCues : undefined;
      const opening = cues?.opening.filter(cue => endB + cue.offset <= limit);
      const extra = opening?.at(-1)?.offset ?? 0;
      const spanB = this.options.spans?.b ?? (await this.loadSpan(
        ctx,
        trackB,
        planStartB,
        this.clampEnd(trackB, planStartB, endB + extra),
        'b',
      ));
      if (!spanA || !spanB) return false;
      if (this.options.signal?.aborted || this.disposed) return false;

      if ('exchange' in plan && plan.exchange) {
        let phraseResolved = false;
        if (cues && opening && extra > 0 && plan.aVocalEndSec !== undefined) {
          // LRC 只提供字头。先在真实人声分轨上找完整发声段，再交给声学序列规划器；
          // 不使用尚未加载的音频，也不为了候选另行请求分离。
          const detected = detectVocalPhrases(spanB);
          const nominalFirstB = planStartB + duration * tempoRate;
          const candidates: import('./vocalThread').VocalPhraseCandidate[] = [];
          for (const cue of opening) {
            const wanted = nominalFirstB + cue.offset;
            let best: (typeof detected)[number] | undefined;
            let distance = .42;
            for (const run of detected) {
              if (run.endSec > spanB.startSec + spanB.durationSec + .001) continue;
              const d = Math.abs(run.startSec - wanted);
              if (d <= distance) { distance = d; best = run; }
            }
            if (!best) continue;
            // 同一段连续人声不能因多行 LRC 被当成多个可切句。
            if (candidates.some(c => Math.abs(c.startSec - best!.startSec) < .06)) continue;
            candidates.push({ startSec: best.startSec, endSec: best.endSec, text: cue.head,
              confidence: Math.min(1, Math.max(.55, best.confidence)) });
          }
          const nominalCoversDefault = opening.length > 0 && candidates.length > 0
            && Math.abs(candidates[0]!.startSec - nominalFirstB) <= .42;
          if (nominalCoversDefault && V3_POLICY_CONFIG.vocalThread) {
            const thread = planVocalThread({
              spanA, spanB,
              a: { planStartSec: planStartA, rate: 1, targetEndSec: plan.aVocalEndSec },
              b: { planStartSec: planStartB, rate: tempoRate, phrases: candidates, defaultTargetIndex: 0 },
              durationSec: duration,
            });
            if (thread) {
              phraseResolved = true;
              plan.vocalThread = thread;
              plan.vocalMatch = {
                line: thread.line, score: thread.score, offsetSec: thread.entryOffsetSec,
                endSec: thread.aEndSec, firstSec: thread.targetStartSec,
                passes: thread.passes.map(p => ({ start: p.start, end: p.end })),
              };
              plan.aVocalEndSec = thread.aEndSec;
              // 计划的换手点指 A 收尾后 B 的目标句；更早的整句应答由 passes 单独开关麦克风。
              plan.bVocalStartSec = thread.targetStartSec;
              if (thread.moved && thread.entryOffsetSec > 0) {
                planStartB += thread.entryOffsetSec;
                const mix = plan.exchange;
                const delta = thread.entryShiftSec;
                if (mix.bOriginSec !== undefined) mix.bOriginSec -= delta;
                if (mix.bDownbeatSec !== undefined) mix.bDownbeatSec -= delta;
                if (!mix.bBeatSec || Math.abs(delta - Math.round(delta / mix.bBeatSec) * mix.bBeatSec) > .035) {
                  mix.looseBeat = true;
                }
                plan.matchCapDb = Math.min(6, plan.matchCapDb ?? 6);
                plan.introLiftDb = plan.stemIntroLiftDb = 0;
              }
            }
          }
        }
        if (!phraseResolved && cues && opening && extra > 0 && plan.aVocalEndSec !== undefined) {
          const match = matchVocalPhrases({ ...cues, opening }, spanA, spanB, planStartA, planStartB,
            duration, tempoRate, plan.aVocalEndSec);
          if (match && endB + match.offsetSec <= spanB.startSec + spanB.durationSec + 0.001) {
            planStartB += match.offsetSec;
            plan.vocalMatch = match;
            plan.bVocalStartSec = match.firstSec;
            plan.aVocalEndSec = match.endSec;
            // 入口变化后重算相位，不能沿用原先的同拍结论。
            const mix = plan.exchange;
            const delta = match.offsetSec / tempoRate;
            if (mix.bOriginSec !== undefined) mix.bOriginSec -= delta;
            if (mix.bDownbeatSec !== undefined) mix.bDownbeatSec -= delta;
            if (!mix.bBeatSec || Math.abs(delta - Math.round(delta / mix.bBeatSec) * mix.bBeatSec) > 0.035) mix.looseBeat = true;
            plan.matchCapDb = Math.min(6, plan.matchCapDb ?? 6);
            plan.introLiftDb = plan.stemIntroLiftDb = 0;
          }
        }
        const a = stemActivity(spanA, planStartA, duration);
        const b = stemActivity(spanB, planStartB, duration, tempoRate);
        measuredA = a;
        measuredB = b;
        if (!(a.peak > 0.00003 && b.peak > 0.00003)) {
          report(this.options.onError, new Error('过渡窗口内没有可用音频，保留原声'));
          return false;
        }
        plan.stemActivity = Object.fromEntries(SIX_STEMS.map(stem =>
          [stem, { a: a.activity[stem], b: b.activity[stem], rmsA: a.levels[stem], rmsB: b.levels[stem] }]));
      }

      // 轨道级音色匹配：低匹配的轨加混响、延长重叠；高匹配才允许干净硬换。
      // 只对 recipe 计划生效；lab 传进来的 CompiledPlan 已经编译过，不再二次改。
      if ('automations' in plan) {
        try {
          const profilesA = analyzeSixStemSpan(spanA, planStartA, duration);
          const profilesB = analyzeSixStemSpan(spanB, planStartB, duration * tempoRate);
          const fits = stemFitMap(profilesA, profilesB);
          const meanFit = SIX_STEMS.reduce((sum, stem) => sum + (fits[stem] ?? 0), 0) / SIX_STEMS.length;
          const adaptive = (plan as V3RecipePlan).adaptive;
          if (adaptive) {
            (plan as V3RecipePlan).adaptive = refineAdaptiveForFit(adaptive, meanFit);
            console.info('[v3] adaptive-fit', {
              meanFit: Math.round(meanFit * 1000) / 1000,
              wetAdd: (plan as V3RecipePlan).adaptive?.wetAdd,
            });
          }
          const timing = stemTimingMap(profilesA, profilesB, duration);
          // B 真正进场的是前 4 秒；用 B 的 introDb 而不是整首平均，弱前奏不会被整首副歌平均掉。
          const matchDb = sixTrackMatchDb(profilesA, profilesB, 'introDb');
          (plan as import('./types').V3RecipePlan).stemTiming = timing;
          (plan as import('./types').V3RecipePlan).matchDb = matchDb;
          if (measuredA && measuredB) {
            const target = plan as V3RecipePlan;
            const coherence = measureMixCoherence(spanA, spanB, planStartA, planStartB, duration, tempoRate);
            target.mixFeatures = analyzeMixFeatures({
              durationSec: duration, bRate: tempoRate,
              a: measuredA, b: measuredB,
              bassA: profilesA.bass, bassB: profilesB.bass, coherence,
            });
          }
          if ('exchange' in plan && useDailyExchange(plan)) limitIntroBoost(plan);
          applyStemFitToPlan(plan, fits, duration);
          this.fits = fits;
          this.options.onFit?.(fits);
          console.info('[v3] stem-fit', fits, 'timing', timing);
        } catch (error) {
          console.warn('[v3] stem-fit 失败，按默认交换', error);
        }
      }

      // 预先拉伸，共用采样位置。播放时两边 AudioBufferSource 都保持 1×。
      const preparedA = await stretchSixStems(ctx, spanA, baseRate, this.options.signal);
      const preparedB = await stretchSixStems(ctx, spanB, bRate, this.options.signal);
      if (this.options.signal?.aborted || this.disposed) return false;
      this.disposeDecks();
      const deckA = new SixStemDeck(ctx, active, trackA, preparedA, busA, {
        stretchRate: baseRate,
        deck: 'a',
        onError: (error) => report(this.options.onError, error),
      });
      const deckB = new SixStemDeck(ctx, standby, trackB, preparedB, busB, {
        deck: 'b',
        tempoRate,
        stretchRate: bRate,
        onError: (error) => report(this.options.onError, error),
      });
      this.deckA = deckA;
      this.deckB = deckB;
      const prepareShift = 'pitchShift' in plan && typeof plan.pitchShift === 'number' ? plan.pitchShift : 0;
      if (Math.abs(prepareShift) > 0.01) {
        const ok = await deckB.enablePitchShift();
        if (!ok) console.warn('[v3] pitch-shift 不可用，本次过渡保持原调');
      }
      this.register(active, deckA);
      this.register(standby, deckB);
      this.prepared = true;
      this.planId = plan.id;
      return true;
    } catch (error) {
      report(this.options.onError, error);
      this.restore();
      return false;
    }
  }

  /** 开始过渡：两条 deck 以同一个 ctx 锚点排程；调用前元素已起播。 */
  start(plan: V3PlanInput, clock: number): boolean {
    try {
      if (!this.ready || this.disposed) return false;
      const compiled = compilePlan(plan);
      this.compiled = compiled;
      try {
        this.audit = auditCompiledPlan(compiled);
        if (!this.audit.validity.ok) {
          report(this.options.onError, new Error('V3 计划包含不可执行数据: ' + this.audit.validity.issues[0]?.message));
          this.restore();
          return false;
        }
        if (!this.audit.ok) console.warn('[v3] plan audit', this.audit.vocalOverlap.overlapSec, this.audit.validity.issues);
      } catch (error) {
        // 诊断失败不能阻止已经准备好的正常过渡。
        this.audit = null;
        console.warn('[v3] plan audit unavailable', error);
      }
      this.planId = plan.id;
      const { active, standby } = this.options;
      const ctx = deckAudioContext(active);
      if (!ctx) return false;
      const when = Math.max(ctx.currentTime + 0.02, Number.isFinite(clock) ? clock : ctx.currentTime);

      const baseRate = this.options.baseRate ?? 1;
      const lead = when - ctx.currentTime;
      const offsetA = Number.isFinite(active.currentTime) ? active.currentTime + lead * active.playbackRate : this.options.aStartSec;
      const offsetB = Number.isFinite(standby.currentTime) ? standby.currentTime + lead * standby.playbackRate : this.options.bStartSec;
      // 实际 seek / play 完成后再校验覆盖范围，B 还需留足交还原声的尾音。
      if (!this.deckA!.covers(offsetA, Math.max(0.05, compiled.durationSec - 0.15)) ||
          !this.deckB!.covers(offsetB, compiled.durationSec + 0.15 * baseRate)) {
        report(this.options.onError, new Error('分轨未覆盖实际播放窗口'));
        this.restore();
        return false;
      }
      this.deckA!.start(when, offsetA);
      this.deckB!.start(when, offsetB);
      const matchDbRaw = 'matchDb' in plan && typeof plan.matchDb === 'number' ? plan.matchDb : 0;
      const matchCap = 'matchCapDb' in plan && typeof plan.matchCapDb === 'number' ? Math.max(0, Math.min(15, plan.matchCapDb)) : 15;
      const matchDb = Math.max(-15, Math.min(matchCap, matchDbRaw));
      if (Math.abs(matchDb - matchDbRaw) > 0.01) {
        // 人声前奏把 +15 收到 +6 时，开发者台/快照应显示实际值。
        (plan as { matchDb?: number }).matchDb = matchDb;
        console.info('[v3] match cap', matchDbRaw.toFixed(1), '→', matchDb.toFixed(1), 'dB');
      }
      const introLiftRaw = 'introLiftDb' in plan ? plan.introLiftDb ?? 0 : 0;
      // match 已经抬过母带差时，减少前奏 lift 的叠加，避免 +15dB 把弱前奏顶爆。
      const introLift = Math.min(Math.max(0, matchCap - matchDb),
        Math.max(0, introLiftRaw - Math.max(0, matchDbRaw - 6)));
      if (Math.abs(introLift - introLiftRaw) > 0.01) {
        // 让开发者台显示实际生效值，而不是名义 +6dB。
        (plan as { introLiftDb?: number }).introLiftDb = introLift;
        console.info('[v3] intro lift', introLift.toFixed(1), 'dB (raw', introLiftRaw.toFixed(1), 'match', matchDb.toFixed(1), ')');
      }
      const introHold = 'introLiftHoldSec' in plan ? plan.introLiftHoldSec ?? 1.5 : 1.5;
      // 托举有固定的 1.2s 释放段。短换手宁可不加，也不能到最后一帧仍有额外增益。
      const maxHold = compiled.durationSec / baseRate - 1.35;
      if (maxHold >= 0.2) this.deckB!.scheduleIntroLift(introLift, Math.min(maxHold, introHold / baseRate));
      const stemLift = Math.min(15 - matchDb - introLift, 'stemIntroLiftDb' in plan ? plan.stemIntroLiftDb ?? 0 : 0);
      if (maxHold >= 0.2 && Math.abs(stemLift) >= 0.1) {
        const stemHold = 'stemIntroLiftHoldSec' in plan ? plan.stemIntroLiftHoldSec ?? introHold : introHold;
        this.deckB!.scheduleStemIntroLift(stemLift, when, Math.min(maxHold, stemHold / baseRate), SIX_STEMS.filter((stem) => stem !== 'vocals'));
        console.info('[v3] stem intro lift', stemLift.toFixed(1), 'dB for instruments', stemHold.toFixed(1), 's');
      }
      if (Math.abs(matchDb) >= 0.15) {
        this.deckB!.scheduleMatch(matchDb, when, Math.max(0.5, compiled.durationSec * 0.65 / baseRate));
        console.info('[v3] match', matchDb.toFixed(2), 'dB → 1 by 65%');
      }
      const shift = 'pitchShift' in plan && typeof plan.pitchShift === 'number' ? plan.pitchShift : 0;
      if (Math.abs(shift) > 0.01 && this.deckB!.pitchReady) {
        const d = compiled.durationSec / baseRate;
        this.deckB!.schedulePitch([
          { t: 0, v: shift },
          { t: d * 0.65, v: shift },
          { t: d, v: 0 },
        ], when);
        console.info('[v3] pitch-shift', shift, 'semitones → 0 at', d.toFixed(2), 's');
      }
      const okA = this.deckA!.applyPlan(compiled, when);
      const okB = this.deckB!.applyPlan(compiled, when);
      if (!okA || !okB) {
        this.restore();
        return false;
      }
      // 等分轨真正发声再交接，避免在调度提前量内把 A 淡到静音。
      setDeckMixGain(active, 0, 20, when);
      setDeckStemGain(active, 0);
      setDeckStemGain(active, 1, 20, when);
      // 备用 deck 的图增益随后会打开，必须先关原声，避免首拍透过来。
      setDeckMixGain(standby, 0);
      setDeckStemGain(standby, 1, 20);

      setSixTrackHeadroom(true);
      this.started = true;
      return true;
    } catch (error) {
      report(this.options.onError, error);
      this.restore();
      return false;
    }
  }

  /**
   * 过渡结束：停 A，B 的 deck 常驻，并把 B 交回元素支路。
   * B 的六轨调度器继续存在（keepAlive），下一段过渡可以再次 applyPlan。
   */
  finish(): void {
    try {
      if (this.disposed) return;
      const { active, standby } = this.options;
      setSixTrackHeadroom(false);
      this.deckA?.stop(0.06);
      this.deckB?.keepAlive();
      // B 回到元素支路：两条支路是同一内容，120 ms 互补交叉，避免拖尾窗口结束后没声。
      setDeckMixGain(standby, 1, 120);
      setDeckStemGain(standby, 0, 120);
      // A 由 player 在 onFinish 里暂停/换源；这里只保证 A 不再出声。
      setDeckMixGain(active, 0, 0);
      setDeckStemGain(active, 0, 0);
      this.started = false;
    } catch (error) {
      report(this.options.onError, error);
    }
  }

  /** 失败/取消：两条 deck 都停，元素支路恢复 mixGain 1 / stemGain 0。 */
  restore(): void {
    try {
      if (this.started) setSixTrackHeadroom(false);
      this.started = false;
      this.prepared = false;
      this.deckA?.stop(0.02);
      this.deckB?.stop(0.02);
      const { active, standby } = this.options;
      if (active) {
        setDeckMixGain(active, 1, 0);
        setDeckStemGain(active, 0, 0);
      }
      if (standby) {
        setDeckMixGain(standby, 1, 0);
        setDeckStemGain(standby, 0, 0);
      }
      this.disposeDecks();
      if (activeEngine === this) activeEngine = null;
    } catch (error) {
      report(this.options.onError, error);
    }
  }

  /** 彻底释放：恢复支路并 dispose 两条 deck。 */
  dispose(): void {
    this.disposed = true;
    this.restore();
    this.disposed = true;
  }

  get planKey(): string | null {
    return this.planId;
  }

  private async loadSpan(
    ctx: AudioContext,
    track: OnlineTrack,
    startSec: number,
    endSec: number,
    stage: 'a' | 'b',
  ): Promise<SixStemSpan | null> {
    if (this.options.signal?.aborted) return null;
    try {
      const span = await loadSixStemSpan(
        ctx,
        track,
        startSec,
        endSec,
        (ratio) => this.options.onProgress?.(stage, ratio),
        { signal: this.options.signal },
      );
      return span;
    } catch (error) {
      if ((error as Error)?.name === 'AbortError' && this.options.signal?.aborted) return null;
      report(this.options.onError, error);
      return null;
    }
  }

  private clampEnd(track: OnlineTrack, startSec: number, endSec: number): number {
    const duration = trackDurationSec(track);
    if (duration > 0) {
      // 曲尾最多留 0.05 s 余量，避免宿主对越界窗口 416。
      return Math.max(startSec + 0.05, Math.min(endSec, duration + 0.05));
    }
    return endSec;
  }

  private register(element: HTMLAudioElement, deck: SixStemDeck): void {
    const previous = deckRegistry.get(element);
    if (previous && previous !== deck) previous.dispose();
    deckRegistry.set(element, deck);
  }

  private disposeDecks(): void {
    for (const [element, deck] of [
      [this.options.active, this.deckA] as const,
      [this.options.standby, this.deckB] as const,
    ]) {
      if (!deck) continue;
      try {
        deck.dispose();
      } catch (error) {
        report(this.options.onError, error);
      }
      if (deckRegistry.get(element) === deck) deckRegistry.delete(element);
    }
    this.deckA = null;
    this.deckB = null;
  }
}

/** 预取并建引擎；失败返回 null（调用方回落标准路径）。永不 reject。 */
export function prepareV3(plan: V3PlanInput, options: V3PrepareOptions): Promise<V3Engine | null> {
  try {
    if (activeEngine) {
      activeEngine.dispose();
      activeEngine = null;
    }
    const engine = new V3Engine(options);
    activeEngine = engine;
    return engine
      .prepare(plan)
      .then((ok) => {
        if (!ok) {
          if (activeEngine === engine) activeEngine = null;
          return null;
        }
        return engine;
      })
      .catch((error) => {
        report(options.onError, error);
        if (activeEngine === engine) activeEngine = null;
        return null;
      });
  } catch (error) {
    report(options.onError, error);
    return Promise.resolve(null);
  }
}

/** 开始当前已准备的 V3 过渡；失败自动 restore 并返回 false。 */
export function startV3(plan: V3PlanInput, clock: number): boolean {
  if (!activeEngine) return false;
  return activeEngine.start(plan, clock);
}

/** 过渡收尾：停 A，B 常驻。 */
export function finishV3(): void {
  activeEngine?.finish();
}

/** 过渡失败/取消：恢复标准路径。 */
export function restoreV3(): void {
  const engine = activeEngine;
  activeEngine = null;
  engine?.restore();
}

/** 换曲/停止：拆掉该元素上的六轨 deck 并恢复标准支路。 */
export function disposeV3(element?: HTMLAudioElement): void {
  try {
    if (element) {
      const deck = deckRegistry.get(element);
      if (deck) {
        deck.dispose();
        deckRegistry.delete(element);
      }
      setDeckMixGain(element, 1, 0);
      setDeckStemGain(element, 0, 0);
      if (activeEngine) {
        const decks = activeEngine.decks;
        if (decks.a === deck || decks.b === deck) {
          restoreV3();
        }
      }
      return;
    }
    const engine = activeEngine;
    activeEngine = null;
    engine?.dispose();
  } catch (error) {
    report(undefined, error);
  }
}

/** 当前是否有可用的 V3 引擎（HUD/测试用）。 */
export function v3EngineReady(): boolean {
  return activeEngine?.ready ?? false;
}
