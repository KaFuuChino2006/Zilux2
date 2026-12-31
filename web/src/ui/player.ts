/**
 * 播放引擎：队列、进度、音量、SMTC 上报与系统媒体键。
 *
 * 与旧前端相比只保留必要能力：
 *   - 单 <audio> 元素，队列由调用方传入（墙面/搜索结果/本地库）
 *   - CUE 分轨：track.startAt（秒）+ track.durationMs（该轨时长，0 = 播到文件尾）
 *   - 状态订阅：UI 只监听 onPlayer()，不直接摸 audio
 *   - Windows SMTC：reportMedia() 约 5 次/秒（宿主再合并） + onMediaControl() 响应系统媒体键
 */

import { onMediaControl, reportMedia, type MediaControl } from '../core/bridge';
import {
  subscribeAirplayCommands,
  subscribeAirplayPlaybackState,
  subscribeAirplayOccupancy,
  suppressAirplayFlush,
  type AirplayPlaybackState,
  type AirplayRemoteCommand,
} from '../airplay';
import { toast } from './dom';
import { onlineArtwork } from '../online/artwork';
import { registerAppAudioElement } from '../core/audioOutput';
import { fetchStreamInfo, onlineInfo, onlineReady, onOnlineChange, qualityForSource, streamUrl, checkLiked, addLikedTrack, removeLikedTrack, recordRecent, type StreamInfo } from '../online/client';
import { fetchSongInfo } from '../online/discover';
import { analyzeTrack, cachedAnalysis, type AnalysisResult } from '../online/analysis';
import type { OnlineTrack } from '../online/types';
import { getSettings } from '../core/settings';
import { attachAudioTap, audioTapGraphActive, audioTapState, audioSpectrum, deckGraphConnected, ensureEqualizerGraph, fallbackToLocalAudioOutput, flushNativeOutput, kickAudioContext, nativeOutputHealth, nativeOutputLatencyMs, outputLevel, readDeckTrimState, resumeAudioContext, setAudioTapVolume, setDeckGraphGain, setDeckTrimGain, setEqualizer, setLoudnessGainDb, setNightCompressor, setVocalFade } from '../core/audioTap';
import { compensationDbFor, loudnessEnabled, nightModeEnabled } from './loudness';
import {
  cancelCrossfade,
  crossfadeApplyPlaybackRate,
  deckRateReleasing,
  cancelRateRelease,
  crossfadeApplyVolume,
  crossfadeBridgeActive,
  crossfadeExtensionActive,
  crossfadeTailBleedActive,
  crossfadeFinishNow,
  crossfadeIsFading,
  crossfadeProgress,
  crossfadeRunning,
  crossfadeRemainingMs,
  crossfadeTick,
  MANUAL_FADE_DEFAULT_MS,
  prepareCrossfade,
  prepareLoopCrossfade,
  readCrossfadeSettings,
  setPrefetchDebug,
  startManualCrossfade,
} from './crossfadeDeck';
import { fetchVocalRange } from './vocalStart';
import { disposeV3 } from '../audio/v3/engine';

export type PlayMode = 'list' | 'single' | 'shuffle';

const MODE_KEY = 'zilux2.playMode';

/** 当前 audio.src 是用哪个宿主端口（含 token）拼出来的；宿主每次启动换端口，旧地址必然失效。 */
let srcPort = 0;
/** 恢复上次播放时暂存的进度（等用户点播放、拿到新地址后再 seek）。 */
let pendingResumeMs = 0;

/* ------------------------------------------------------------------ */
/* 播放倍速（Phase 2 D：0.5–2.0，默认 1 = 与旧行为完全一致）            */
/* ------------------------------------------------------------------ */

const RATE_KEY = 'zilux2.playbackRate';
const RATE_MIN = 0.5;
const RATE_MAX = 2;

function clampRate(rate: number): number {
  const clamped = Math.max(RATE_MIN, Math.min(RATE_MAX, rate));
  return Math.round(clamped * 100) / 100;
}

function readUserRate(): number {
  try {
    const raw = localStorage.getItem(RATE_KEY);
    if (raw !== null) {
      const parsed = Number(raw);
      if (Number.isFinite(parsed)) return clampRate(parsed);
    }
  } catch {
    /* 忽略：localStorage 不可用 */
  }
  return 1;
}

let userRate = readUserRate();

/** 给 deck 设置用户倍速（preservesPitch = 变速不变调；越界夹到 0.5–2.0）。 */
function applyDeckRate(element: HTMLAudioElement, rate = userRate): void {
  try {
    cancelRateRelease(element);
    const value = clampRate(rate);
    element.preservesPitch = true;
    (element as HTMLAudioElement & { webkitPreservesPitch?: boolean }).webkitPreservesPitch = true;
    element.playbackRate = value;
    // 切歌时音源走 load()，浏览器会把 playbackRate 重置回 defaultPlaybackRate；
    // 两个都写，倍速才会在换歌后继续生效。
    element.defaultPlaybackRate = value;
  } catch {
    /* 忽略 */
  }
}

/**
 * 设置播放倍速（0.5–2.0，越界夹取；非数字忽略），返回实际生效值。
 * 与无缝衔接的 WSOLA tempoRate 相乘组合：过渡期间 B 的速度由引擎接管，结束后恢复用户倍速。
 */
export function setPlaybackSpeed(rate: number): number {
  if (!Number.isFinite(rate)) return userRate;
  userRate = clampRate(rate);
  try {
    localStorage.setItem(RATE_KEY, String(userRate));
  } catch {
    /* 忽略 */
  }
  applyDeckRate(audio);
  applyDeckRate(standby);
  // 过渡计划存在时把新倍速同步进引擎（B = 用户倍速 × tempoRate）。
  crossfadeApplyPlaybackRate();
  return userRate;
}

export function getPlaybackSpeed(): number {
  return userRate;
}

function readMode(): PlayMode {
  try {
    const saved = localStorage.getItem(MODE_KEY);
    if (saved === 'single' || saved === 'shuffle') return saved;
  } catch {
    /* 忽略 */
  }
  return 'list';
}

export interface PlayerState {
  track: OnlineTrack | null;
  queue: OnlineTrack[];
  index: number;
  playing: boolean;
  loading: boolean;
  /** 当前曲内进度（毫秒，已扣除 CUE startAt） */
  positionMs: number;
  /** 已缓冲到的曲内位置（毫秒）：播放条加载底色的数据源 */
  loadedMs: number;
  /** 当前曲总时长（毫秒，CUE 轨取分轨时长） */
  durationMs: number;
  volume: number;
  /** 当前实际播放倍速（0.5–2.0，来自正在发声 deck） */
  rate: number;
  liked: boolean;
  /** 播放模式：列表 / 单曲循环 / 随机 */
  mode: PlayMode;
  /** 实际下发的音质标签（宿主回传，例如「无损 · FLAC 999k」），未知时为空 */
  streamQuality: string;
  /** 当前曲目实际下发的音质原始字段（宿主回传），未知时 null */
  streamInfo: StreamInfo | null;
  /** 交叉淡化是否进行中：AM 的「智能过渡」要跟着它整段显示 */
  transitioning: boolean;
  /** 交叉淡化进度 0–1 */
  transitionProgress: number;
  /** 交叉淡化剩余毫秒 */
  transitionRemainingMs: number;
}

type Listener = (state: PlayerState) => void;

const listeners = new Set<Listener>();

/**
 * 双 deck：`audio` 是当前发声元素，`standby` 预留给无缝衔接的下一首。
 * 交叉淡化完成后两者交换（见 commitSeamless）；其余既有逻辑继续只认 `audio`。
 */
function createDeck(): HTMLAudioElement {
  const element = new Audio();
  element.preload = 'auto';
  // 页面侧取流（AirPlay 只投送本软件声音）需要拿到 <audio> 的 PCM：媒体走 CORS 请求，
  // 否则跨域资源接进 Web Audio 后只会输出静音。宿主 /api/stream 已带 Access-Control-Allow-Origin。
  element.crossOrigin = 'anonymous';
  // 本软件输出通道：设备切换时统一改这个元素的 sinkId（没接 Web Audio 图时也生效）。
  registerAppAudioElement(element);
  return element;
}

const deckA = createDeck();
const deckB = createDeck();
let audio: HTMLAudioElement = deckA;
let standby: HTMLAudioElement = deckB;

/** 当前发声元素（人声分离等需要拿到同一时间轴的调用方使用）。 */
export function activeAudioElement(): HTMLAudioElement {
  return audio;
}

/** 已缓冲到的曲内毫秒数（相对 CUE 起点；0 = 还没有数据）。 */
export function bufferedAheadMs(element: HTMLAudioElement = audio): number {
  const ranges = element.buffered;
  if (!ranges || ranges.length === 0) return 0;
  let end = 0;
  for (let i = 0; i < ranges.length; i += 1) end = Math.max(end, ranges.end(i));
  return Math.max(0, Math.round(end * 1000 - startAt * 1000));
}

/**
 * 淡化中途 Web Audio 图被激活时，活跃 deck 可能不是图绑定的那个元素。
 * 图的 MediaElementSource 只能绑定一个 <audio> 且无法迁移，此时音量只能退回元素音量。
 */
let activeDeckOutsideGraph = false;

/** 播放音效偏好（均衡 + 播放/暂停渐变），由 settings.applySettings 广播同步。 */
interface PlaybackFx {
  fadeEnabled: boolean;
  fadeMs: number;
  fadeOutMs: number;
  fadeInMs: number;
  fadeCurve: string;
  fadeVocal: boolean;
  fadeVocalTailMs: number;
  eqEnabled: boolean;
  eqGains: number[];
}

const FADE_FALLBACK_MS = 450;

function readPlaybackFx(): PlaybackFx {
  const playback = getSettings().playback;
  const legacy = typeof playback.fadeMs === 'number' ? playback.fadeMs : FADE_FALLBACK_MS;
  return {
    fadeEnabled: playback.fadeEnabled,
    fadeMs: legacy,
    fadeOutMs: typeof playback.fadeOutMs === 'number' ? playback.fadeOutMs : legacy,
    fadeInMs: typeof playback.fadeInMs === 'number' ? playback.fadeInMs : legacy,
    fadeCurve: typeof playback.fadeCurve === 'string' ? playback.fadeCurve : 'smooth',
    fadeVocal: playback.fadeVocal === true,
    fadeVocalTailMs: typeof playback.fadeVocalTailMs === 'number' ? playback.fadeVocalTailMs : 600,
    eqEnabled: playback.eqEnabled,
    eqGains: playback.eqGains,
  };
}

let fx = readPlaybackFx();
/** 渐变倍率：1=正常音量；淡出/淡入过程中在 0..1 之间。 */
let fadeScale = 1;
let fadeRaf = 0;

/**
 * 播放状态机（进度、音量斜坡、过渡调度）一律用定时器驱动，不用 requestAnimationFrame：
 * 窗口最小化/被完全遮挡时 WebView2 可能停掉 rAF，整条状态机跟着冻住 —— 进度停在 0:00、
 * 音量斜坡停在起点，听感就是「卡在 0 秒」或「在放但没声音，点回软件才出声」。
 * 宿主已带 --disable-background-timer-throttling，定时器在后台不会被压到 1 次/秒。
 * 24ms ≈ 41Hz，够跑进度和淡入淡出，也比 rAF 更抗后台。
 */
const FRAME_MS = 24;
function nextFrame(callback: () => void): number {
  return window.setTimeout(callback, FRAME_MS);
}
function cancelFrame(id: number): void {
  window.clearTimeout(id);
  window.cancelAnimationFrame(id);
}
let fadeToken = 0;
/** 暂停结束时保留的人声保留量（0=无，1=最大）；恢复播放时从这里平滑回到 0。 */
let vocalHold = 0;

function applyEq(): void {
  setEqualizer(fx.eqEnabled, fx.eqGains);
}

applyEq();

window.addEventListener('zilux:playback-fx', () => {
  fx = readPlaybackFx();
  applyEq();
  // 音效开关可能建立 Web Audio 图：无缝衔接支持图内增益淡化，所以重新准备一次
  // （图内模式会自行把两个 deck 接进 deckMix），而不是像早期那样一律作废计划。
  if (state.playing) prepareSeamlessNext();
  applyPlaybackVolume();
});

function cancelFade(): void {
  fadeToken += 1;
  if (fadeRaf) {
    cancelFrame(fadeRaf);
    fadeRaf = 0;
  }
}

/** 渐变曲线：smooth 两端缓、linear 匀速、exponential 越到后面下降越快。 */
function easeFade(progress: number, curve: string): number {
  if (curve === 'linear') return progress;
  if (curve === 'exponential') return progress * progress;
  return progress * progress * (3 - 2 * progress);
}

/**
 * 平滑改变渐变倍率；token 变化（切歌/停止/重新开始渐变）时立即中止。
 * onProgress 收到原始进度 0..1，供人声保留淡出同步压低伴奏。
 */
function fadeTo(
  target: number,
  ms: number,
  token: number,
  curve: string,
  onProgress?: (progress: number) => void,
): Promise<void> {
  const total = Math.max(1, ms);
  const from = fadeScale;
  const startedAt = performance.now();
  return new Promise((resolve) => {
    const step = (): void => {
      if (token !== fadeToken) {
        resolve();
        return;
      }
      const progress = Math.min(1, (performance.now() - startedAt) / total);
      const eased = easeFade(progress, curve);
      fadeScale = from + (target - from) * eased;
      onProgress?.(progress);
      applyPlaybackVolume();
      if (progress >= 1) {
        fadeRaf = 0;
        fadeScale = target;
        applyPlaybackVolume();
        resolve();
        return;
      }
      fadeRaf = nextFrame(step);
    };
    fadeRaf = nextFrame(step);
  });
}

/** 副歌试听时临时压低主播放器音量，试听结束恢复；不影响用户音量设置。 */
let previewDuck = 1;

export function setPreviewDuck(value: number, rampMs = 0): void {
  const next = Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 1;
  if (next === previewDuck) return;
  previewDuck = next;
  applyPlaybackVolume(true, rampMs);
}

function applyPlaybackVolume(immediate = false, duckRampMs = 0): void {
  // 交叉淡化进行中：两 deck 音量由引擎按等功率曲线直接控制，这里只同步基础音量。
  if (crossfadeIsFading()) {
    crossfadeApplyVolume(state.volume * previewDuck);
    return;
  }
  // 均衡器 / 人声保留淡出都需要 Web Audio 图；开启时保证图已建立，音量随之交给本地 gain。
  if ((fx.eqEnabled || fx.fadeVocal) && !audioTapGraphActive()) ensureEqualizerGraph();
  const baseVolume = state.volume * fadeScale;
  if (audioTapGraphActive() && !activeDeckOutsideGraph) {
    // 主 gain 用「不含试听 duck」的音量，试听压低调到当前 deck 自己的增益上：
    // 悬停试听元素也接在同一张图里，若压主 gain 会把试听一起压小。
    audio.volume = 1;
    setAudioTapVolume(baseVolume, immediate);
    setDeckGraphGain(audio, previewDuck, duckRampMs);
  } else {
    audio.volume = baseVolume * previewDuck;
  }
}

/** 应用当前曲目的响度补偿（有分析结果才补偿；未分析时回退 0dB）。 */
async function applyLoudnessFor(track: OnlineTrack): Promise<void> {
  if (!loudnessEnabled()) {
    setLoudnessGainDb(0);
    if (audioTapGraphActive() && !crossfadeIsFading()) setDeckTrimGain(audio, 0);
    return;
  }
  if (!ensureEqualizerGraph()) return;
  setNightCompressor(nightModeEnabled());
  const result = await analysisFor(track).catch(() => null);
  const db = compensationDbFor(result?.analysis?.loudnessLufs, result?.analysis?.peakDb) ?? 0;
  // 响度补偿写在当前 deck 自己的 trim 节点上，全局增益保持 0 dB：
  // 过渡期间两首歌各带各的补偿，切换曲目时不会因为「全局增益换值 + 过渡 trim 消失」出现音量台阶。
  setLoudnessGainDb(0);
  // 过渡进行中 player 的 audio 还指着正在淡出的 A；此时写补偿会把 B 的目标套到 A 上。
  // 两个 deck 的 trim 在 prepareCrossfade 里已按各自 LUFS 设好，这里直接跳过。
  if (crossfadeIsFading()) return;
  setDeckTrimGain(audio, db);
  applyPlaybackVolume(true);
}

export function refreshLoudness(track: OnlineTrack | null | undefined): void {
  if (track) void applyLoudnessFor(track);
}

let state: PlayerState = {
  track: null,
  queue: [],
  index: -1,
  playing: false,
  loading: false,
  positionMs: 0,
  loadedMs: 0,
  durationMs: 0,
  volume: getSettings().playback.volume,
  rate: userRate,
  liked: false,
  mode: readMode(),
  streamQuality: '',
  streamInfo: null,
  transitioning: false,
  transitionProgress: 0,
  transitionRemainingMs: 0,
};

attachAudioTap(audio);
setAudioTapVolume(state.volume);
// 恢复用户上次的播放倍速（默认 1.0，行为与旧版一致）。
applyDeckRate(deckA);
applyDeckRate(deckB);

/** CUE 分轨：整轨开始秒数 */
let startAt = 0;
/** CUE 分轨时长（秒），0 = 播到文件尾 */
let cueSeconds = 0;

/**
 * 无缝过渡的预览状态。
 * 手动切歌需要即时反馈，淡化开始就把界面切到 B；自动过渡和单曲循环则把页面、歌词、
 * 封面/配色等留在 A，等淡化完成（commitSeamless）才整体切到 B。无论是否提前切页，
 * 宿主/SMTC 的过渡提示仍按这里的 B 上报进度；过渡被取消时按这里记录的 A 回退显示。
 */
interface SeamlessPreview {
  /** 正在淡入的 deck（B） */
  deck: HTMLAudioElement;
  track: OnlineTrack;
  index: number;
  /** 是否已把页面展示（state.track/index/进度）切到 B；自动过渡为 false，直到淡化完成 */
  uiSwitched: boolean;
  /** 正在淡出的那一轨（A）与它的下标，取消时用来回退 */
  fromTrack: OnlineTrack | null;
  fromIndex: number;
  /** B 这一段的 CUE 起始秒数 */
  startAt: number;
  /** B 的曲内总时长（毫秒） */
  durationMs: number;
}

let preview: SeamlessPreview | null = null;

/** 当前真正发声的那一轨：过渡中仍是淡出的 A（此时 state.track 已经指向 B）。 */
function outgoingTrack(): OnlineTrack | null {
  return preview ? preview.fromTrack : state.track;
}

let reportTimer = 0;
let lastReportAt = 0;
/** 队列签名：只有队列/当前索引变化时才把整列塞进 media 快照，避免每秒重复发几十首歌。 */
let lastReportedQueue = '';
/** 队列不只变化时上报：背景歌词窗口可能晚于最后一次变化才打开，必须周期性补一份完整队列。 */
let lastQueuePushAt = 0;
let rafId = 0;
/** 连续失败跳过计数：成功起播即清零，避免一次坏队列让自动跳过永久失效。 */
let skipGuard = 0;
/** 本次会话里确认播不出来的曲目（源:id）；切歌时直接越过，不再等它报错。 */
const badTrackKeys = new Set<string>();
/** 装填看门狗：换源后迟迟没有起播/可播就按失败处理。 */
let loadWatchdogToken = 0;
/** 「播完当前曲就停」一次性标记（睡眠定时 endOfTrack 模式）。 */
let pauseAtTrackEnd = false;
/** 是否正处在「暂停淡出」窗口内：此时按播放应撤销淡出恢复，而不是再叠一次暂停。 */
let pauseFadePending = false;
/** 曲末回调集合（自然播完时通知；无缝衔接会先禁用，见 setPauseAtTrackEnd）。 */
const trackEndedListeners = new Set<(detail: TrackEndedDetail) => void>();

/** 曲末事件详情。 */
export interface TrackEndedDetail {
  /** 刚播完的那首。 */
  track: OnlineTrack | null;
  index: number;
  reason: 'natural';
}

/**
 * 外部场景（桌面背景歌词 / 桌面歌词）没有播放引擎，过渡状态由主窗口转发进来。
 * 这里单独存一份：snapshot() 原本无条件用本地 crossfadeIsFading() 覆盖，
 * 于是转发过来的 true 会被当场抹成 false —— 「智能过渡」徽标永远不亮就是这个原因。
 * 只有真的被外部设置过（非 null）才让它说话，主窗口里恒为 null，行为不变。
 */
let externalTransitioning: boolean | null = null;
/** 桌面背景歌词等辅助窗口没有真实解码器，播放位置只能由宿主快照提供。 */
let externalPlaybackClock = false;

function snapshot(): PlayerState {
  return {
    ...state,
    queue: state.queue.slice(),
    transitioning: externalTransitioning ?? crossfadeIsFading(),
    transitionProgress: crossfadeProgress(),
    transitionRemainingMs: crossfadeRemainingMs(),
  };
}

function emit(): void {
  const snap = snapshot();
  listeners.forEach((fn) => {
    try {
      fn(snap);
    } catch (err) {
      console.warn('[player] listener failed', err);
    }
  });
}

function setState(patch: Partial<PlayerState>): void {
  const previousTrack = state.track;
  const previousPlaying = state.playing;
  const previousQueue = state.queue;
  const previousVolume = state.volume;
  const previousStreamInfo = state.streamInfo;
  const previousStreamQuality = state.streamQuality;
  state = { ...state, ...patch };
  emit();
  if (state.track) schedulePersist();
  // 换曲是所有上报路径的唯一收口：暂停态没有 tick、load 也可能提前 return，
  // 只有挂在这里才能保证「切歌 → 宿主立刻收到」。
  if ((patch.track && patch.track !== previousTrack)
    || state.playing !== previousPlaying
    || (patch.queue && patch.queue !== previousQueue)
    || state.volume !== previousVolume
    || state.streamInfo !== previousStreamInfo
    || state.streamQuality !== previousStreamQuality) maybeReport(true);
}

/** 把当前 deck 的 buffered 进度同步到 state（加载中/暂停时靠 progress 事件驱动）。 */
function syncLoadedFromBuffer(force = false): void {
  const ms = bufferedAheadMs(audio);
  if (!force && Math.abs(ms - state.loadedMs) < 250) return;
  setState({ loadedMs: ms });
}
/** 桌面背景歌词场景没有播放引擎；控制按钮必须把命令送回主窗口，不能只改本地影子状态。 */
export type ExternalPlaybackCommand = {
  action: 'toggle' | 'prev' | 'next' | 'seek' | 'playIndex' | 'volume';
  positionMs?: number;
  index?: number;
  volume?: number;
};

let externalPlaybackCommandSink: ((command: ExternalPlaybackCommand) => void) | null = null;

export function setExternalPlaybackCommandSink(
  sink: ((command: ExternalPlaybackCommand) => void) | null,
): void {
  externalPlaybackCommandSink = sink;
}

/**
 * 桌面背景歌词场景：把宿主转发的播放快照并进状态并广播。
 * 只用于没有播放引擎的辅助窗口：不碰解码器、不持久化、不回报宿主。
 */
export function applyExternalPlayback(patch: Partial<PlayerState>): void {
  externalPlaybackClock = true;
  if (Object.prototype.hasOwnProperty.call(patch, 'transitioning')) {
    externalTransitioning = patch.transitioning === true;
  }
  state = { ...state, ...patch };
  emit();
}

/** 上次退出时的播放状态：启动时恢复播放条（不自动播放）。 */
const LAST_KEY = 'zilux2.lastPlay';
const LAST_QUEUE_LIMIT = 200;
let persistTimer = 0;

interface SavedPlayback {
  track: OnlineTrack;
  queue: OnlineTrack[];
  index: number;
  positionMs: number;
  mode?: PlayMode;
  /** 播放器实测/解析出的曲目时长；在线曲目的 track.durationMs 在存档里常为 0。 */
  durationMs?: number;
}

function savedDurationMs(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.round(value) : 0;
}

function persistNow(): void {
  const track = state.track;
  if (!track) return;
  try {
    const queue = state.queue.length > 0 ? state.queue.slice(0, LAST_QUEUE_LIMIT) : [track];
    const durationMs = savedDurationMs(state.durationMs) || savedDurationMs(track.durationMs);
    const saved: SavedPlayback = {
      track,
      queue,
      index: Math.max(0, state.index),
      positionMs: Math.round(state.positionMs),
      mode: state.mode,
      durationMs,
    };
    localStorage.setItem(LAST_KEY, JSON.stringify(saved));
  } catch {
    /* 忽略 */
  }
}

function schedulePersist(): void {
  if (persistTimer) return;
  persistTimer = window.setTimeout(() => {
    persistTimer = 0;
    persistNow();
  }, 1200);
}

/**
 * 旧版存档里没有总时长，而搜索结果/队列里的在线曲目 durationMs 又常为 0。
 * 在线服务就绪后补查一次：只补 state.durationMs，不碰播放队列、进度锚点与 audio 元素，
 * 因此恢复出来的歌仍停在原进度且保持暂停。
 */
let durationHydrationSeq = 0;
let pendingDurationHydration: { key: string; token: number; started: boolean } | null = null;
let stopDurationProbe: (() => void) | null = null;

function cancelDurationHydration(): void {
  durationHydrationSeq += 1;
  pendingDurationHydration = null;
  stopDurationProbe?.();
  stopDurationProbe = null;
}

function applyHydratedDuration(token: number, trackKey: string, rawMs: number): void {
  const pending = pendingDurationHydration;
  if (!pending || token !== pending.token || trackKey !== pending.key) return;
  const ms = savedDurationMs(rawMs);
  if (ms <= 0) return;
  const current = state.track;
  if (!current || trackKeyOf(current) !== trackKey) {
    pendingDurationHydration = null;
    return;
  }
  // 用户已经点过播放时，主 audio 的 loadedmetadata 更具权威，不能拿接口值覆盖它。
  if (state.durationMs > 0) {
    pendingDurationHydration = null;
    return;
  }
  pendingDurationHydration = null;
  stopDurationProbe?.();
  stopDurationProbe = null;
  setState({ durationMs: ms });
}

function probeAudioDuration(track: OnlineTrack, onDuration: (ms: number) => void): () => void {
  let url = '';
  try {
    url = streamUrl(track);
  } catch {
    return () => {};
  }
  // 独立于主 deck 的探针：只读 metadata，不 play、不挂音效图，避免影响暂停态和待恢复进度。
  const probe = new Audio();
  probe.preload = 'metadata';
  let settled = false;
  let timer = 0;
  const cleanup = (): void => {
    if (settled) return;
    settled = true;
    window.clearTimeout(timer);
    probe.removeEventListener('loadedmetadata', onMeta);
    probe.removeEventListener('durationchange', onMeta);
    probe.removeEventListener('error', onError);
    try {
      probe.pause();
      probe.removeAttribute('src');
      probe.load();
    } catch {
      /* 忽略 */
    }
  };
  const onMeta = (): void => {
    if (settled) return;
    const ms = Number.isFinite(probe.duration) ? probe.duration * 1000 : 0;
    if (ms <= 0) return;
    cleanup();
    onDuration(ms);
  };
  const onError = (): void => cleanup();
  probe.addEventListener('loadedmetadata', onMeta);
  probe.addEventListener('durationchange', onMeta);
  probe.addEventListener('error', onError);
  timer = window.setTimeout(cleanup, 8000);
  probe.src = url;
  probe.load();
  return cleanup;
}

function tryHydrateRestoredDuration(): void {
  const pending = pendingDurationHydration;
  if (!pending) return;
  if (!onlineReady()) return;
  const current = state.track;
  if (!current || trackKeyOf(current) !== pending.key || state.durationMs > 0) {
    pendingDurationHydration = null;
    return;
  }
  if (pending.started) return;
  pending.started = true;
  const token = pending.token;
  const key = pending.key;
  const track = current;
  let probeStarted = false;
  const startProbe = (): void => {
    if (probeStarted || token !== pendingDurationHydration?.token) return;
    probeStarted = true;
    stopDurationProbe = probeAudioDuration(track, (ms) => applyHydratedDuration(token, key, ms));
  };
  void fetchSongInfo(track.source, track.id)
    .then((song) => {
      if (savedDurationMs(song.durationMs) > 0) applyHydratedDuration(token, key, song.durationMs);
      else startProbe();
    })
    .catch(() => startProbe());
}

onOnlineChange(() => {
  // 端口/token 变化后让所有 onPlayer 订阅方用新地址重画当前曲（歌词页封面等不只 App 一处）。
  if (state.track) emit();
  tryHydrateRestoredDuration();
});

/** 启动时恢复上次播放的歌曲 / 队列 / 进度（保持暂停，等用户按播放）。 */
export function restoreLastPlayback(): boolean {
  try {
    cancelDurationHydration();
    const raw = localStorage.getItem(LAST_KEY);
    if (!raw) return false;
    const saved = JSON.parse(raw) as Partial<SavedPlayback> | null;
    const track = saved?.track;
    if (!track || !track.id) return false;
    const queue = Array.isArray(saved?.queue) && saved.queue.length > 0 ? saved.queue : [track];
    const index = Math.max(0, Math.min(saved?.index ?? 0, queue.length - 1));
    const resumeMs = Math.max(0, saved?.positionMs ?? 0);
    const queuedTrack = queue[index];
    const queuedDuration =
      queuedTrack && trackKeyOf(queuedTrack) === trackKeyOf(track) ? savedDurationMs(queuedTrack.durationMs) : 0;
    const restoredDurationMs =
      savedDurationMs(saved?.durationMs) || savedDurationMs(track.durationMs) || queuedDuration;
    applyCue(track);
    state = {
      ...state,
      track,
      queue,
      index,
      playing: false,
      loading: false,
      positionMs: resumeMs,
      loadedMs: 0,
      durationMs: restoredDurationMs,
      liked: false,
      mode: saved?.mode ?? state.mode,
    };
    audio.preload = 'metadata';
    // 注意：这里不能马上 audio.src = streamUrl(track)。
    // 宿主每次启动端口都变，这会儿在线端点往往还没推过来，拼出来的地址是坏的，
    // 之后点播放会一直失败。留到首次播放时再解析（见 ensureSource）。
    pendingResumeMs = resumeMs;
    if (restoredDurationMs <= 0 && track.source !== 'local') {
      const token = ++durationHydrationSeq;
      pendingDurationHydration = { key: trackKeyOf(track), token, started: false };
      tryHydrateRestoredDuration();
    }
    setState({ durationMs: state.durationMs });
    emit();
    refreshLiked(track);
    return true;
  } catch (err) {
    console.warn('[player] restore failed', err);
    return false;
  }
}

/** 订阅播放状态（立即回调一次）。 */
export function onPlayer(listener: Listener): () => void {
  listeners.add(listener);
  listener(snapshot());
  return () => listeners.delete(listener);
}

/** 订阅「当前曲自然播完」（睡眠定时等宿主逻辑用）。返回取消订阅函数。 */
export function onTrackEnded(listener: (detail: TrackEndedDetail) => void): () => void {
  trackEndedListeners.add(listener);
  return () => trackEndedListeners.delete(listener);
}

function emitTrackEnded(detail: TrackEndedDetail): void {
  trackEndedListeners.forEach((fn) => {
    try {
      fn(detail);
    } catch (err) {
      console.warn('[player] track-ended listener failed', err);
    }
  });
  window.dispatchEvent(new CustomEvent('zilux:track-ended', { detail }));
}

/**
 * 睡眠定时「播完当前曲」：置位后放弃无缝衔接（否则 A 会在淡出中被提前收尾、ended 不触发），
 * 当前曲自然播到 ended 时暂停并回到曲首，然后触发一次 onTrackEnded。
 * 触发后自动清除；关闭定时器时传 false 会重新准备无缝衔接。
 */
export function setPauseAtTrackEnd(enabled: boolean): void {
  pauseAtTrackEnd = enabled;
  if (enabled) {
    cancelSeamless('pause-at-track-end');
  } else if (state.playing) {
    prepareSeamlessNext();
  }
}

/** 当前是否处于「播完当前曲就停」状态（调试/设置页用）。 */
export function pauseAtTrackEndArmed(): boolean {
  return pauseAtTrackEnd;
}

export function playerState(): PlayerState {
  return snapshot();
}

/* ------------------------------------------------------------------ */
/* 进度                                                                */
/* ------------------------------------------------------------------ */

/** 当前曲内位置（毫秒） */
function positionMs(): number {
  const raw = Number.isFinite(audio.currentTime) ? audio.currentTime : startAt;
  const rel = Math.max(0, raw - startAt);
  if (cueSeconds > 0) return Math.min(rel * 1000, cueSeconds * 1000);
  return rel * 1000;
}

/** 当前曲总时长（毫秒） */
function durationMs(): number {
  if (cueSeconds > 0) return cueSeconds * 1000;
  const raw = Number.isFinite(audio.duration) ? audio.duration : 0;
  const rel = Math.max(0, raw - startAt);
  if (rel > 0) return rel * 1000;
  const fallback = state.track?.durationMs ?? 0;
  return fallback;
}

/* ------------------------------------------------------------------ */
/* 原生输出延迟补偿：展示/歌词时钟对齐到「真正出声」的位置               */
/* ------------------------------------------------------------------ */

/**
 * 原生音频输出把整条混音推给宿主 WASAPI，宿主先攒 128ms（欠载后最多 360ms）+ 端点缓冲才出声；
 * 而 audio.currentTime 是 WebAudio 的渲染位置，比耳朵听到的早一整个管道深度。
 * 页面拿到宿主实测的缓冲延迟（nativeOutputLatencyMs）后只把「展示/歌词」时钟往回调；
 * 引擎调度（淡入淡出、小节循环、看门狗、seek、持久化）仍使用原始媒体时间 positionMs()。
 */
function outputLagMs(): number {
  try {
    const value = nativeOutputLatencyMs();
    return Number.isFinite(value) && value > 0 ? value : 0;
  } catch {
    return 0;
  }
}

/**
 * 起播 / 恢复 / 跳转那一刻的位置：宿主重新预充缓冲的这段时间里可听内容还停在起点，
 * 展示位置停在这个下限不动，等原始位置追过延迟再跟着走（起播瞬间歌词不会先倒退一段）。
 */
let displayFloorMs = 0;

/** 把原始媒体位置换算成「展示/歌词用」位置：原生输出时扣掉尚未出声的缓冲延迟。 */
function audiblePositionMs(raw: number): number {
  if (!state.playing) return raw;
  const lag = outputLagMs();
  if (lag <= 0) return raw;
  // 缓冲里装的是「实时秒数」的音频；倍速播放时同样长度对应 rate 倍的媒体时间。
  const deck = preview && preview.uiSwitched ? preview.deck : audio;
  const rate = deck && Number.isFinite(deck.playbackRate) && deck.playbackRate > 0 ? deck.playbackRate : 1;
  return Math.max(Math.max(0, displayFloorMs), Math.max(0, raw - lag * rate));
}

/**
 * 后台自愈：切歌后元素有时不真的起播（currentTime 一直 0、paused 仍为 true），
 * 表现为「卡在 0 秒」；Web Audio 的上下文也可能被系统挂起，表现为「在放但没声音」。
 * 这里每秒最多纠正一次，只在「界面上应该是播放状态」时动手。
 */
let lastHealAt = 0;
function healPlayback(): void {
  const now = Date.now();
  if (now - lastHealAt < 1000) return;
  if (!state.playing) return;
  if (audio.paused && audio.currentTime <= 0.05) {
    lastHealAt = now;
    console.warn('[player] guarded play (deck stuck at 0)');
    void audio.play().catch(() => {
      /* 下一轮继续尝试 */
    });
    return;
  }
  const tap = audioTapState();
  if (tap.context === 'suspended') {
    lastHealAt = now;
    console.warn('[player] resume suspended audio context');
    resumeAudioContext();
  }
}

/**
 * 输出侧静音看门狗。
 *
 * 现象：界面在放、进度在走、元素 readyState=4，但扬声器没有声音。
 * 这条链路上任何一道闸（fadeScale、副歌试听 duck、本地 gain、deck trim、AudioContext 挂起、
 * 元素陷在坏的解码状态）都会表现成同一件事，用户分不出来。这里用输出侧波形电平判「真的没声」，
 * 按严重程度自愈：先复位增益与上下文；两次仍静音就清掉响度补偿；三次仍静音就按当前位置重装元素。
 * 只在「刚过曲首 2.5 秒、没有淡入淡出、没有过渡」时判定，避免把正常留白当成故障。
 */
let lastSilenceProbeAt = 0;
let silentStreak = 0;
let silenceHealCount = 0;
let lastSilenceHealAt = 0;

/**
 * 「有播放但没声音」里最容易卡死的三处闸门：
 *  1. `fadeScale` 卡在 0.x：淡入的 ramp 中途被取消（切歌 / 暂停 / 计划过期）时 token 失效，
 *     `fadeTo` 直接 resolve、不再写 1 —— 听感就是声音忽然没了，而且旧版看门狗只要
 *     `fadeScale < 0.9` 就直接 return，永远修不到；
 *  2. `previewDuck` 卡在 0：副歌试听压低后就再没恢复；
 *  3. 元素被谁手动置了 `muted` / `volume=0`（蓝牙切换、系统混音重连都会）。
 * 三条都只在「确实在播」时才动，避免打断正常的淡入淡出。
 */
let stuckFadeSince = 0;
let stuckDuckSince = 0;

function repairOutputGates(): void {
  if (!state.playing || audio.paused || pauseFadePending || crossfadeIsFading()) {
    stuckFadeSince = 0;
    stuckDuckSince = 0;
    return;
  }
  const now = performance.now();
  if (fadeScale < 0.9) {
    if (stuckFadeSince === 0) stuckFadeSince = now;
    else if (now - stuckFadeSince > 2500) {
      console.warn('[player] fade stuck, forcing full gain', { fade: fadeScale, duck: previewDuck, volume: state.volume });
      fadeScale = 1;
      stuckFadeSince = 0;
      applyPlaybackVolume(true);
    }
  } else {
    stuckFadeSince = 0;
  }
  if (previewDuck < 0.9) {
    if (stuckDuckSince === 0) stuckDuckSince = now;
    else if (now - stuckDuckSince > 2500) {
      console.warn('[player] preview duck stuck, restoring', { fade: fadeScale, duck: previewDuck });
      previewDuck = 1;
      stuckDuckSince = 0;
      applyPlaybackVolume(true);
    }
  } else {
    stuckDuckSince = 0;
  }
  if (state.volume > 0.001 && (audio.muted || audio.volume <= 0.001)) {
    console.warn('[player] element muted unexpectedly', { muted: audio.muted, volume: audio.volume, user: state.volume });
    audio.muted = false;
    applyPlaybackVolume(true);
  }
}

function silenceWatchdog(): void {
  if (!state.playing || audio.paused || audio.readyState < 3) {
    silentStreak = 0;
    return;
  }
  // 投送中本地输出是「故意静音」的（audioTap 的 localGain=0，声音只走 AirPlay）。
  // 这时候 outputAnalyser 读到 0 是正常状态，不是故障：以前它会被判成「在放但没声」，
  // 每 4×700ms 走一次自愈 → audio.load() → loadstart/seeking → FLUSH → 接收端缓冲被清空，
  // 听感就是固定约 3 秒一次的卡顿。投送期间这里必须直接退出。
  if (audioTapState().running) {
    silentStreak = 0;
    silenceHealCount = 0;
    return;
  }
  if (state.positionMs < 2500) {
    silentStreak = 0;
    return;
  }
  if (fadeScale < 0.9 || previewDuck < 0.9 || pauseFadePending || crossfadeIsFading()) {
    silentStreak = 0;
    return;
  }
  const now = performance.now();
  if (now - lastSilenceProbeAt < 700) return;
  lastSilenceProbeAt = now;
  const level = outputLevel();
  if (level === null) {
    silentStreak = 0;
    return;
  }
  if (level > 0.0015) {
    silentStreak = 0;
    silenceHealCount = 0;
    return;
  }
  silentStreak += 1;
  if (silentStreak < 4) return;
  silentStreak = 0;
  const tap = audioTapState();
  const withinWindow = now - lastSilenceHealAt < 12_000;
  silenceHealCount = withinWindow ? silenceHealCount + 1 : 1;
  lastSilenceHealAt = now;
  console.warn('[player] output silent while playing', {
    level,
    fade: fadeScale,
    duck: previewDuck,
    volume: state.volume,
    context: tap.context,
    localGain: tap.localGain,
    localVolume: tap.localVolume,
    decks: readDeckTrimState(),
    title: state.track?.title,
    heal: silenceHealCount,
  });
  resumeAudioContext();
  if (silenceHealCount >= 2 && audioTapGraphActive() && deckGraphConnected(audio)) {
    // 响度补偿算错时 trim 会把这首先压成几乎听不见：清回 0dB 试一次。
    setDeckTrimGain(audio, 0);
  }
  fadeScale = 1;
  previewDuck = 1;
  vocalHold = 0;
  setVocalFade(0);
  applyPlaybackVolume(true);
  if (silenceHealCount >= 3) {
    // 前两级都试过还是没声，多半是 Web Audio 的输出路由掉了（设备切换 / 休眠唤醒）：
    // 挂起再拉起，让 Chromium 重新打开输出流。
    kickAudioContext();
    try {
      const at = audio.currentTime;
      // load() 会连带触发 emptied/loadstart/seeking；那三个事件是「切歌/暂停」的信号，
      // 直接放行会把投送接收端的缓冲清空（固定几秒一次卡顿）。自愈不是用户操作，先屏蔽。
      suppressAirplayFlush(2500);
      audio.load();
      audio.addEventListener(
        'loadedmetadata',
        () => {
          try {
            audio.currentTime = at;
          } catch {
            /* 元数据未就绪时忽略 */
          }
        },
        { once: true },
      );
      void audio.play().catch(() => undefined);
    } catch {
      /* 忽略 */
    }
  }
}

/* ------------------------------------------------------------------ */
/* 播放健康看门狗：进度停滞 / 原生输出停送时的兜底                       */
/* ------------------------------------------------------------------ */

let lastTickGapMs = 0;
let lastTickAt = typeof performance !== 'undefined' ? performance.now() : 0;

let playHealthKey = '';
let playHealthReloads = 0;
let playHealthLastReloadAt = 0;
let playHealthStablePos = 0;
let playHealthLastPos = -1;
let playHealthSameSince = 0;
let recoveringStalledTrack = false;

function resetPlayHealth(trackKey: string): void {
  playHealthKey = trackKey;
  playHealthReloads = 0;
  playHealthLastReloadAt = 0;
  playHealthStablePos = 0;
  playHealthLastPos = -1;
  playHealthSameSince = 0;
}

/**
 * 「界面显示在播放，但进度停住 / 元素卡在缓冲」：浏览器对已经送过响应头的流断流，
 * 或底层解码停住时，不一定触发 error/ended，paused 也保持 false，界面就会一直显示播放。
 * 这里按元素真实进度判定：连续 5 秒不动先原位重装同一首（保留进度），仍不动最多再试一次，
 * 第三次按坏源跳过。只在同曲重试期间保留计数；正常切歌或重载后真正前进 3 秒才清零。
 */
function playbackHealthWatchdog(): void {
  const track = state.track;
  if (!track) return;
  const key = trackKeyOf(track);
  const now = performance.now();
  if (key !== playHealthKey) resetPlayHealth(key);
  if (
    !state.playing || audio.paused || audio.ended || preview || crossfadeIsFading() || pauseFadePending ||
    lastTickGapMs > 1500
  ) {
    playHealthSameSince = 0;
    playHealthLastPos = -1;
    return;
  }
  const pos = Math.round(positionMs());
  if (pos !== playHealthLastPos) {
    playHealthLastPos = pos;
    playHealthSameSince = now;
    if (playHealthReloads > 0 && pos > playHealthStablePos + 3000) {
      playHealthReloads = 0;
      playHealthLastReloadAt = 0;
    }
    return;
  }
  if (playHealthSameSince === 0) {
    playHealthSameSince = now;
    return;
  }
  const stalledMs = now - playHealthSameSince;
  // 元素明确在缓冲（readyState < HAVE_FUTURE_DATA）时多等一会儿，避免慢网下误重装；
  // 元素状态正常却不再前进，则 5 秒即视为卡死。
  const buffering = audio.readyState < 3;
  const threshold = playHealthReloads === 0 ? (buffering ? 12_000 : 5000) : (buffering ? 15_000 : 9000);
  if (stalledMs < threshold) return;
  if (playHealthLastReloadAt !== 0 && now - playHealthLastReloadAt < 3000) return;
  if (track.source !== 'local' && srcPort !== 0) {
    const port = onlineInfo()?.port ?? 0;
    if (port !== 0 && port !== srcPort) {
      // 宿主重启换了端口：旧流不会再恢复，重新取地址后重装同一首。
      srcPort = port;
    }
  }
  if (playHealthReloads >= 2) {
    playHealthReloads = 0;
    console.warn('[player] playback stalled after recovery attempts; skipping', track.title);
    skipBrokenTrack(track, 'stalled');
    return;
  }
  playHealthReloads += 1;
  playHealthLastReloadAt = now;
  playHealthStablePos = pos;
  playHealthSameSince = now;
  playHealthLastPos = -1;
  const resumeAt = Math.max(0, pos - 1000);
  console.warn('[player] playback stalled; reloading same track', {
    title: track.title,
    pos,
    attempt: playHealthReloads,
    ready: audio.readyState,
    network: audio.networkState,
    source: track.source,
  });
  suppressAirplayFlush(2500);
  recoveringStalledTrack = true;
  try {
    load(state.index, true, resumeAt);
  } finally {
    recoveringStalledTrack = false;
  }
}

let nativeHealthKey = '';
let nativeSeenSent = -1;
let nativeLastProgressAt = 0;
let nativeUnhealthySince = 0;

/**
 * 原生输出健康：Worker 每秒上报 sent。若上游分析探针明确有信号（歌曲确实在出声），
 * Worker→WebSocket→宿主 这条链的 sent 却连续 3.5 秒不增长，就自动切回 WebView2 输出，
 * 避免「界面在放、进度在走、没声音」。主线程卡顿由 Worker 独立送流，不受影响。
 */
function nativeOutputWatchdog(): void {
  const now = performance.now();
  const health = nativeOutputHealth();
  if (!health.active) {
    nativeHealthKey = '';
    nativeSeenSent = -1;
    nativeLastProgressAt = 0;
    nativeUnhealthySince = 0;
    return;
  }
  if (health.routeKey !== nativeHealthKey) {
    nativeHealthKey = health.routeKey;
    nativeSeenSent = health.sent;
    nativeLastProgressAt = now;
    nativeUnhealthySince = 0;
    return;
  }
  const audible = state.playing && !audio.paused && !audio.ended && !preview && !crossfadeIsFading() &&
    !pauseFadePending && state.volume > 0.001 && audio.volume > 0.001;
  if (!audible) {
    nativeSeenSent = health.sent;
    nativeLastProgressAt = now;
    nativeUnhealthySince = 0;
    return;
  }
  if (health.sent !== nativeSeenSent) {
    nativeSeenSent = health.sent;
    nativeLastProgressAt = now;
    nativeUnhealthySince = 0;
    return;
  }
  if (lastTickGapMs > 1500) {
    nativeLastProgressAt = now;
    return;
  }
  if (nativeLastProgressAt === 0) {
    nativeLastProgressAt = now;
    return;
  }
  if (now - nativeLastProgressAt < 3500) return;
  const level = outputLevel();
  if (level !== null && level > 0.0015) {
    if (nativeUnhealthySince === 0) nativeUnhealthySince = now;
    if (now - nativeUnhealthySince < 1200) return;
    console.warn('[player] native output stalled while upstream signal present; falling back', {
      sent: health.sent,
      dropped: health.dropped,
      connected: health.connected,
      statsAgeMs: Math.round(health.statsAgeMs),
      level,
    });
    nativeSeenSent = -1;
    nativeLastProgressAt = 0;
    nativeUnhealthySince = 0;
    fallbackToLocalAudioOutput('worker-stalled');
  } else {
    nativeUnhealthySince = 0;
  }
}

function tick(): void {
  rafId = 0;
  if (!state.track) return;
  const now = performance.now();
  lastTickGapMs = now - lastTickAt;
  lastTickAt = now;
  try {
    healPlayback();
    repairOutputGates();
    silenceWatchdog();
    nativeOutputWatchdog();
    playbackHealthWatchdog();
    // 兜底：引擎若在淡化中途自行取消（例如计划过期），界面不能停在已经切过去的 B 上。
    if (preview && !crossfadeIsFading()) restorePreview('engine-stopped');
    // 引擎永远看「正在淡出的 A」的进度；界面只在预览已切页（手动切歌）时看 B，
    // 自动过渡在淡化完成前仍展示 A 的进度/时长。
    const deckPos = positionMs();
    const deckDur = durationMs();
    enforceBarLoop(deckPos);
    // 小节循环回绕会把 currentTime 拉回循环起点：展示位置要读回绕后的真实位置。
    const displayDeckPos = loopRange ? positionMs() : deckPos;
    const switchedPreview = preview && preview.uiSwitched ? preview : null;
    const nextRawPos = switchedPreview ? previewPositionMs() : displayDeckPos;
    const nextRawDur = switchedPreview ? switchedPreview.durationMs : deckDur;
    // 还没拿到元数据（启动恢复后未起播、恢复性重载进行中）：audio.currentTime 读出来是 0，
    // 不能用它冲掉 state 里已经设好的目标位置/时长 —— 否则恢复/重载瞬间歌词和进度会闪回曲首。
    const keepPosition = !switchedPreview && audio.readyState === 0;
    const nextPos = keepPosition ? state.positionMs : audiblePositionMs(nextRawPos);
    const nextDur = keepPosition ? state.durationMs : nextRawDur;
    if (
      Math.abs(nextPos - state.positionMs) > 40 ||
      Math.abs(nextDur - state.durationMs) > 200 ||
      state.playing !== !audio.paused ||
      Math.abs(audio.playbackRate - state.rate) > 0.001
    ) {
      setState({
        positionMs: nextPos,
        durationMs: nextDur,
        playing: !audio.paused,
        rate: audio.playbackRate,
        loadedMs: bufferedAheadMs(audio),
      });
    }
    // 到点就起播 B 并开始等功率交叉淡化（内部有开关/图表/过期守卫）。
    crossfadeTick(deckPos, deckDur);
    maybeReport();
  } catch (err) {
    // tick 自身绝不能因一次异常停摆：否则进度/看门狗全部冻结，界面却还停在播放态。
    console.warn('[player] tick failed', err);
  } finally {
    scheduleTick();
  }
}

function scheduleTick(): void {
  if (rafId) return;
  rafId = nextFrame(tick);
}

// 回到可见时补一次：rAF 期间停摆的进度/斜坡在这里接上，同时把可能被挂起的
// AudioContext 拉回来（后台切歌「在放但没声音」的另一半原因）。
if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) return;
    resumeAudioContext();
    scheduleTick();
    maybeReport(true);
  });
}

function maybeReport(force = false): void {
  // 桌面背景歌词页运行的是外部播放影子状态：宿主通过 backgroundLyrics 的 media 通道注入主窗口快照，
  // 这里的变化只回传给主窗口命令，不能反过来向背景宿主上报 media（会被当作未知消息丢弃）。
  if (externalPlaybackCommandSink) return;
  const now = performance.now();
  // force：换曲时必须报一次。播放中的 tick 会每 200ms 报一次，但暂停时 tick 不在跑，
  // 只靠节流窗口内被吞掉就再也没有下一次了（后台切歌胶囊不弹就是这个原因）。
  if (!force && now - lastReportAt < 200) return;
  lastReportAt = now;
  const track = state.track;
  if (!track) return;
  window.clearTimeout(reportTimer);
  reportTimer = window.setTimeout(() => {
    // 手动切歌在淡化开始时已把界面切到 B，继续按旧语义上报 B + 过渡进度（宿主显示「过渡中」）。
    // 自动过渡/单曲循环的展示层仍留在 A：宿主胶囊、SMTC、背景歌词时钟也一起留在 A，
    // 等 commitSeamless 后再统一上报 B，避免背景歌词拿 B 的时钟去驱动 A 的歌词。
    const livePreview = preview && preview.uiSwitched ? preview : null;
    const current = livePreview ? livePreview.track : state.track;
    if (!current) return;
    const reportIndex = livePreview ? livePreview.index : state.index;
    const queueSig = `${reportIndex}|${state.queue.map((item) => `${item.source}:${item.id}`).join(',')}`;
    const queueChanged = queueSig !== lastReportedQueue;
    const queueNow = performance.now();
    // 背景歌词窗口可能晚于最后一次队列变化才打开；只带变化会把「话语」左侧待播永久留空。
    const includeQueue = queueChanged || queueNow - lastQueuePushAt > 1500;
    if (includeQueue) {
      lastReportedQueue = queueSig;
      lastQueuePushAt = queueNow;
    }
    const spectrum = audioSpectrum()?.bands.slice(0, 16).map((value) => Math.round(value * 1000) / 1000);
    reportMedia({
      title: current.title,
      artist: current.artist,
      album: current.album || undefined,
      // 和播放条封面用同一个构造器：它会把 /api/cover 补成带 token 的回环地址，
      // 宿主（SMTC 缩略图 / 后台切歌胶囊）才取得到图；没有封面就不传，让胶囊退回首字。
      coverUrl: current.cover ? onlineArtwork(current, 300) : undefined,
      durationMs: livePreview ? livePreview.durationMs : state.durationMs,
      positionMs: livePreview ? displayPositionMs() : state.positionMs,
      playing: livePreview ? true : state.playing,
      // 无缝过渡进行中：宿主那边会把它显示成「过渡中」，而不是「正在播放」。
      transitionProgress: crossfadeProgress(),
      transitionRemainingMs: crossfadeRemainingMs(),
      transitioning: state.playing && livePreview !== null && crossfadeIsFading(),
      // 话语的待播栏与 AM 音频光都靠这份快照在背景歌词窗口里复现；
      // 队列变化时立即带，另外每 1.5 秒补一次，覆盖「窗口晚打开、缓存里只有半份快照」。
      queue: includeQueue ? state.queue : undefined,
      queueIndex: includeQueue ? reportIndex : undefined,
      spectrum,
      // 背景歌词窗口没有播放引擎：流信息与音量必须随快照带过去，否则 AM 徽标会
      // 一直停在「音源解析中」，桌面背景里的音量条也只改本地影子状态。
      streamInfo: state.streamInfo ?? null,
      streamQuality: state.streamQuality ?? '',
      volume: state.volume,
    });
  }, 20);
}

/* ------------------------------------------------------------------ */
/* 喜欢                                                                */
/* ------------------------------------------------------------------ */

let likeToken = 0;

function refreshLiked(track: OnlineTrack | null): void {
  likeToken += 1;
  const token = likeToken;
  if (!track || track.source === 'local') {
    setState({ liked: false });
    return;
  }
  setState({ liked: false });
  void checkLiked(track.source, track.id)
    .then((liked) => {
      if (token !== likeToken) return;
      if (state.track?.id === track.id) setState({ liked });
    })
    .catch(() => {
      /* 未登录/失败：静默 */
    });
}

/** 重新查一次当前曲目的收藏状态（在线层就绪后调用，修复重启后红心显示为空）。 */
export function refreshCurrentLiked(): void {
  refreshLiked(state.track);
}

/** 收藏 / 取消收藏的结果：'liked' 已收藏、'unliked' 已取消、'error' 失败。 */
export type LikeResult = 'liked' | 'unliked' | 'error';

/** 切换「我喜欢的音乐」（收藏 / 取消收藏）。 */
export async function toggleLiked(): Promise<LikeResult> {
  const track = state.track;
  if (!track || track.source === 'local') return 'error';
  try {
    if (state.liked) {
      await removeLikedTrack(track.source, track.id);
      setState({ liked: false });
      return 'unliked';
    }
    await addLikedTrack(track.source, track.id, { title: track.title, artist: track.artist });
    setState({ liked: true });
    return 'liked';
  } catch (err) {
    console.warn('[player] like failed', err);
    return 'error';
  }
}

/* ------------------------------------------------------------------ */
/* 播放控制                                                            */
/* ------------------------------------------------------------------ */

function applyCue(track: OnlineTrack | null): void {
  const seconds = Number(track?.startAt ?? 0);
  startAt = seconds > 0 ? seconds : 0;
  cueSeconds = track && track.durationMs > 0 && startAt > 0 ? track.durationMs / 1000 : 0;
}

function onEnded(element: HTMLAudioElement): void {
  // 只有活跃 deck 的 ended 有意义：B 在淡化中被忽略（预加载失败等场景也不切歌）。
  if (element !== audio) {
    console.info('[player] standby ended (ignored)', state.track?.title ?? '-', element.currentTime);
    return;
  }
  // 进阶 v2 的结构桥接：A 的元素已经放完，但那几小节尾奏正由预渲染 buffer 顶着。
  // 这时收尾会把补出来的乐句切掉，等过渡自己走完。
  if (crossfadeBridgeActive()) return;
  // A 尾自延长：元素放完了，补出来的循环还在响，等它和过渡一起走完。
  if (crossfadeExtensionActive()) return;
  if (crossfadeTailBleedActive()) return;
  // 过渡进行中 A 先放完：直接收尾到 B，不要再 load 一次（自动/手动/单曲循环过渡同理）。
  if (crossfadeFinishNow('ended')) return;
  // 睡眠定时「播完当前曲」：不走自动下一首，暂停在曲首，并把曲末事件交给宿主。
  if (pauseAtTrackEnd) {
    pauseAtTrackEnd = false;
    cancelFade();
    cancelSeamless('track-end');
    audio.pause();
    fadeScale = 1;
    vocalHold = 0;
    setVocalFade(0);
    try {
      audio.currentTime = startAt;
    } catch {
      /* 元数据尚未就绪时忽略 */
    }
    setState({ playing: false, positionMs: 0 });
    applyPlaybackVolume(true);
    emitTrackEnded({ track: state.track, index: state.index, reason: 'natural' });
    return;
  }
  // 自然播完：用准备阶段就选好的下一首（shuffle 的随机结果在切换时不再重算）。
  const planned = takePlannedNextIndex();
  cancelSeamless('ended');
  if (state.mode === 'single') {
    seek(0);
    void audio.play().catch(() => undefined);
    return;
  }
  advance(planned);
}

function onError(element: HTMLAudioElement): void {
  // 预加载的 B 报错：这次衔接作废，并且要接着往下走 —— 否则「手动切到一首下架的歌」
  // 会停在过渡画面里出不来（B 挂掉、A 又没被换下）。
  if (element !== audio) {
    const failed =
      transitionTarget ??
      (plannedNextIndex !== null ? state.queue[plannedNextIndex] : null);
    cancelSeamless('standby-error');
    if (failed && state.track && queueKeyOf(failed) !== queueKeyOf(state.track)) {
      skipToNextPlayable(failed, 'standby-error');
    }
    return;
  }
  cancelSeamless('error');
  const track = state.track;
  if (!track) return;
  setState({ playing: false, loading: false });
  const port = onlineInfo()?.port ?? 0;
  if (track.source !== 'local' && srcPort !== 0 && port !== 0 && srcPort !== port) {
    // 宿主换了端口：地址过期而已，下一次点击会重新解析，不要当成坏歌跳过
    srcPort = 0;
    audio.removeAttribute('src');
    return;
  }
  if (track.source !== 'local' && playHealthKey === trackKeyOf(track) && playHealthReloads < 2) {
    // 取流被上游中断 / 流代理 Abort 时，先保留进度重取同一首；重试仍失败才按坏源跳过。
    const now = performance.now();
    const at = Math.max(0, Math.max(Math.round(positionMs()), state.positionMs) - 1000);
    playHealthReloads += 1;
    playHealthLastReloadAt = now;
    playHealthSameSince = now;
    playHealthLastPos = -1;
    playHealthStablePos = at;
    console.warn('[player] stream error; retrying same track', {
      title: track.title,
      attempt: playHealthReloads,
      at,
      code: audio.error?.code,
    });
    suppressAirplayFlush(2500);
    recoveringStalledTrack = true;
    try {
      load(state.index, true, at);
    } finally {
      recoveringStalledTrack = false;
    }
    return;
  }
  console.warn('[player] audio error', track.title, audio.error?.code, audio.error?.message);
  skipBrokenTrack(track, 'audio-error');
}

/** 记下并跳过一首播不出来的歌（最多连续跳 3 首，避免整队列空转）。 */
function skipBrokenTrack(track: OnlineTrack, reason: string): void {
  badTrackKeys.add(trackKeyOf(track));
  if (skipGuard >= 3) {
    skipGuard = 0;
    return;
  }
  skipGuard += 1;
  console.warn('[player] skip unplayable track', track.title, reason);
  announceSkipped(track, reason);
  window.setTimeout(() => {
    if (state.track?.id === track.id) next();
  }, 240);
}

/**
 * 从「某一首播不出来」继续往下找：跳过它，切到其后第一首没被判定坏掉的曲目。
 * 用于过渡里 B 来不及出声（下架 / 取流失败）的情形 —— 这时当前曲还没被换下，
 * 不能只 next()，否则又会对准同一首坏歌。
 */
function skipToNextPlayable(failed: OnlineTrack, reason: string): void {
  badTrackKeys.add(trackKeyOf(failed));
  if (skipGuard >= 3) {
    skipGuard = 0;
    return;
  }
  skipGuard += 1;
  const failedIndex = state.queue.findIndex((item) => queueKeyOf(item) === queueKeyOf(failed));
  const start = failedIndex >= 0 ? failedIndex + 1 : state.index + 1;
  const target = playableIndexFrom(start);
  console.warn('[player] skip unplayable track', failed.title, reason, '→ index', target);
  announceSkipped(failed, reason);
  if (target === state.index) return;
  window.setTimeout(() => {
    if (state.index === target) return;
    manualSwitch(target);
  }, 240);
}

/** 通知界面「这首歌跳过了」，由 app 负责提示文案。 */
function announceSkipped(track: OnlineTrack, reason: string): void {
  try {
    window.dispatchEvent(
      new CustomEvent('zilux:track-skipped', { detail: { title: track.title, reason } }),
    );
  } catch {
    /* 事件派发失败不影响播放 */
  }
}

/** 从 start 开始（含）找下一首没被判定坏掉的曲目；全都坏掉时返回 start。 */
function playableIndexFrom(start: number): number {
  const length = state.queue.length;
  if (length === 0) return start;
  for (let step = 0; step < length; step += 1) {
    const index = ((start + step) % length + length) % length;
    const track = state.queue[index];
    if (track && !badTrackKeys.has(trackKeyOf(track))) return index;
  }
  return start;
}

/** 载入并播放队列中某一首。skipFadeIn=true 时直接全音量起播（用于悬停试听的无缝交接）。 */
/* ------------------------------------------------------------------ */
/* 前瞻续接（心动模式等「快播到尾巴」就提前续一批）                     */
/* ------------------------------------------------------------------ */

export interface LookaheadRefill {
  remaining: number;
  load: () => Promise<OnlineTrack[]>;
  onAppended?: (added: number) => void;
  onCleared?: () => void;
}

let lookaheadRefill: LookaheadRefill | null = null;
let lookaheadInFlight = false;

export function setLookaheadRefill(refill: LookaheadRefill | null): void {
  const previous = lookaheadRefill;
  lookaheadRefill = refill;
  lookaheadInFlight = false;
  if (previous && previous !== refill) {
    try {
      previous.onCleared?.();
    } catch {
      /* 持有方清理出错不影响播放 */
    }
  }
  if (!refill) return;
  maybeLookaheadRefill();
  prepareSeamlessNext();
}

function clearLookaheadRefill(): void {
  if (!lookaheadRefill) return;
  setLookaheadRefill(null);
}

function maybeLookaheadRefill(): void {
  const refill = lookaheadRefill;
  if (!refill || lookaheadInFlight) return;
  if (state.index < 0 || !state.track || state.queue.length === 0) return;
  if (state.queue.length - 1 - state.index > refill.remaining) return;
  const anchorIndex = state.index;
  const anchorKey = queueKeyOf(state.track);
  lookaheadInFlight = true;
  void (async () => {
    let batch: OnlineTrack[];
    try {
      batch = await refill.load();
    } catch {
      lookaheadInFlight = false;
      return;
    }
    lookaheadInFlight = false;
    if (lookaheadRefill !== refill) return;
    if (state.index !== anchorIndex) return;
    if ((state.track ? queueKeyOf(state.track) : '') !== anchorKey) return;
    const seen = new Set(state.queue.map(queueKeyOf));
    const extra: OnlineTrack[] = [];
    for (const track of batch) {
      if (!track || track.id.length === 0) continue;
      const key = queueKeyOf(track);
      if (seen.has(key)) continue;
      seen.add(key);
      extra.push(track);
    }
    if (extra.length === 0) {
      refill.onAppended?.(0);
      return;
    }
    state = { ...state, queue: [...state.queue, ...extra] };
    refill.onAppended?.(extra.length);
  })();
}

function load(index: number, autoplay = true, startMs = 0, skipFadeIn = false): void {
  let track = state.queue[index] ?? null;
  if (!track) {
    stop();
    return;
  }
  // 之前已经确认播不出来的曲目：手动切到它、或自动轮播到它时直接越过。
  if (badTrackKeys.has(trackKeyOf(track)) && state.queue.length > 1) {
    const playable = playableIndexFrom(index + 1);
    if (playable !== index) {
      index = playable;
      track = state.queue[index] ?? null;
      if (!track) { stop(); return; }
    }
  }
  if (!recoveringStalledTrack) resetPlayHealth(trackKeyOf(track));
  // 悬停试听交接：从曲内指定位置开始（普通切歌是 0）。
  const startOffsetSec = Math.max(0, startMs) / 1000;
  const startPositionMs = startOffsetSec > 0 ? Math.round(startOffsetSec * 1000) : 0;
  // 新曲的起播下限：原生输出缓冲重新预充期间，展示位置停在这首的起点等音频到位。
  displayFloorMs = startPositionMs;
  // 任何显式切歌都放弃上一首的无缝衔接计划（B 的预加载一并清掉）。
  cancelSeamless('load');
  // V3 六轨 deck 挂在元素上：换源前先拆掉，否则旧 span 的持续 bed 会留在图里。
  disposeV3(audio);
  disposeV3(standby);
  // 后台切歌时上下文可能已被系统挂起：先 resume，否则新的一首「在放但没声音」。
  resumeAudioContext();
  resetBarLoop();
  // 过渡期的 WSOLA 变速不跨曲残留：新的一首从用户倍速开始（默认 1 = 原速）。
  applyDeckRate(audio);
  applyDeckRate(standby);
  applyCue(track);
  setState({
    track,
    index,
    positionMs: startPositionMs,
    loadedMs: 0,
    durationMs: cueSeconds > 0 ? cueSeconds * 1000 : track.durationMs,
    loading: true,
  });
  refreshLiked(track);
  setState({ streamQuality: '', streamInfo: null });
  refreshStreamInfo(track);

  let url = '';
  try {
    url = streamUrl(track);
  } catch (err) {
    console.warn('[player] streamUrl failed', err);
    setState({ loading: false });
    return;
  }
  audio.src = url;
  // 换曲丢弃宿主原生缓冲里上一首还没播完的尾音（没有原生输出时是空操作）。
  flushNativeOutput();
  attachAudioTap(audio);
  silentStreak = 0;
  silenceHealCount = 0;
  lastSilenceProbeAt = 0;
  stuckFadeSince = 0;
  stuckDuckSince = 0;
  // 图未建立时不存在「活跃 deck 在图外」的问题；图建立后绑定的是此时挂上的元素。
  if (!audioTapGraphActive()) activeDeckOutsideGraph = false;
  srcPort = onlineInfo()?.port ?? 0;
  pendingResumeMs = 0;
  applyPlaybackVolume();
  if (autoplay) {
    cancelFade();
    const token = fadeToken;
    const fade = fx.fadeEnabled && !skipFadeIn ? Math.max(0, fx.fadeInMs) : 0;
    fadeScale = fade > 0 ? 0 : 1;
    vocalHold = 0;
    setVocalFade(0);
    applyPlaybackVolume(true);
    // 装填看门狗：12 秒还没起播、也没有可播数据，就按坏源跳过（自动/手动切歌同一套）。
    const watchdog = ++loadWatchdogToken;
    window.setTimeout(() => {
      if (watchdog !== loadWatchdogToken) return;
      if (state.track?.id !== track.id || state.index !== index || !state.loading) return;
      if (audio.readyState >= 2) return;
      skipBrokenTrack(track, 'load-timeout');
    }, 12_000);
    void audio
      .play()
      .then(() => {
        if (startAt > 0 || startOffsetSec > 0) {
          try {
            audio.currentTime = startAt + startOffsetSec;
          } catch {
            /* 媒体尚未就绪时交给后续 tick 的进度显示 */
          }
        }
        if (token !== fadeToken) return;
        // 起播成功：清空连续失败计数与坏源标记，避免一次坏歌单让自动跳过在整段会话里失效。
        skipGuard = 0;
        badTrackKeys.delete(trackKeyOf(track));
        setState({ playing: true, loading: false });
        scheduleTick();
        void recordRecent(track);
        if (fade > 0) void fadeTo(1, fade, token, fx.fadeCurve);
        // 播放已启动：异步预分析 + 预加载下一首，准备鼓点对齐的无缝衔接。
        prepareSeamlessNext();
        maybeLookaheadRefill();
      })
      .catch((err: unknown) => {
        console.warn('[player] play failed', err);
        fadeScale = 1;
        applyPlaybackVolume();
        setState({ playing: false, loading: false });
        // 自动播放被策略拦住不是坏源；其余拒绝（解码/网络/格式）按播放失败跳过。
        if ((err as { name?: string } | null)?.name === 'NotAllowedError') return;
        if (!badTrackKeys.has(trackKeyOf(track))) skipBrokenTrack(track, 'play-rejected');
      });
  } else {
    setState({ playing: false, loading: false });
    // 暂停态也先预分析/预加载，用户按播放后可直接衔接。
    prepareSeamlessNext();
  }
  // 换曲无条件上报一次：暂停态没有 tick，不主动报的话宿主永远收不到这一首。
  maybeReport(true);
  // 这一首是队列末尾时，提前拉下一批续上（私人漫游），避免无缝计划绕回第一首。
  maybeRefillQueue();
}

/* ------------------------------------------------------------------ */
/* 队列续接（私人漫游等无限流）                                         */
/* ------------------------------------------------------------------ */

/** 队列播到最后一首时拉下一批的续接器；返回空数组表示这次没拉到。 */
export type QueueRefill = () => Promise<OnlineTrack[]>;

let queueRefill: QueueRefill | null = null;
let refillInFlight = false;

function queueKeyOf(track: OnlineTrack): string {
  return `${track.source}:${track.id}`;
}

/**
 * 注册队列续接器（传 null 清除）。只在「列表模式 + 当前曲目是队列最后一首」时触发；
 * 任何显式 playQueue / replaceQueue 都会自动清除，避免普通歌单被无限续接。
 */
export function setQueueRefill(provider: QueueRefill | null): void {
  queueRefill = provider;
  refillInFlight = false;
  if (!provider) return;
  maybeRefillQueue();
  prepareSeamlessNext();
}

/** 当前曲目已经是队列最后一首时，异步拉下一批、去重后追加进队列并重排无缝衔接。 */
function maybeRefillQueue(): void {
  const provider = queueRefill;
  if (!provider || refillInFlight) return;
  if (state.mode !== 'list') return;
  if (state.queue.length === 0) return;
  if (state.index < state.queue.length - 1) return;
  const anchorIndex = state.index;
  const anchorKey = state.track ? queueKeyOf(state.track) : '';
  refillInFlight = true;
  void (async () => {
    let extra: OnlineTrack[] = [];
    try {
      const batch = await provider();
      const seen = new Set(state.queue.map(queueKeyOf));
      extra = batch.filter((track) => !seen.has(queueKeyOf(track)));
    } catch (err) {
      console.warn('[player] queue refill failed', err);
    } finally {
      refillInFlight = false;
    }
    // 拉取期间用户换过队列/曲目/清过续接器：这批结果直接丢弃。
    if (queueRefill !== provider) return;
    if (state.index !== anchorIndex) return;
    if ((state.track ? queueKeyOf(state.track) : '') !== anchorKey) return;
    if (extra.length === 0) return;
    state = { ...state, queue: [...state.queue, ...extra] };
    setState({ queue: state.queue });
    console.debug(`[player] queue refilled +${extra.length}（共 ${state.queue.length} 首）`);
    // 追加前排好的「下一首」是绕回第一首的旧计划，作废后按新队列重排。
    plannedNextIndex = null;
    plannedFor = '';
    prepareSeamlessNext();
  })();
}

/**
 * 把外部「正在播放」的元素接管为当前 deck（悬停试听点击接续用）：
 * 不重新加载、不 seek、不打断声音——元素继续放，播放器只接管状态与后续链路。
 */
export function adoptPlayingElement(
  element: HTMLAudioElement,
  track: OnlineTrack,
  queue: OnlineTrack[],
  index: number,
): boolean {
  if (element === audio || element.paused) return false;
  cancelSeamless('adopt');
  cancelFade();
  const previous = audio;
  // 顺序很重要：先停旧 deck，再恢复主音量，最后接管元素。
  // 反过来会让旧歌在 duck 恢复的那一瞬间突然变响，听起来就是「顿一下」。
  try {
    previous.pause();
  } catch {
    /* 忽略 */
  }
  setPreviewDuck(1);
  if (standby === element) standby = previous;
  audio = element;
  wireDeck(audio);
  attachAudioTap(audio);
  startAt = 0;
  cueSeconds = 0;
  fadeScale = 1;
  applyDeckRate(audio);
  displayFloorMs = 0;
  const positionMs = Math.max(0, element.currentTime * 1000);
  const durationMs =
    Number.isFinite(element.duration) && element.duration > 0 ? element.duration * 1000 : (track.durationMs ?? 0);
  setState({
    track,
    queue: queue.slice(),
    index,
    playing: !element.paused,
    loading: false,
    positionMs: audiblePositionMs(positionMs),
    loadedMs: bufferedAheadMs(element),
    durationMs,
  });
  applyPlaybackVolume(true);
  void applyLoudnessFor(track);
  recordRecent(track);
  maybeReport();
  scheduleTick();
  prepareSeamlessNext();
  return true;
}

type QueueSwitchHandler = () => void;
const queueSwitchHandlers = new Set<QueueSwitchHandler>();

/** 订阅「换了一整套队列 / 手动点歌」：临时模式（如律动接歌图标）据此恢复原设定。 */
export function subscribeQueueSwitch(handler: QueueSwitchHandler): () => void {
  queueSwitchHandlers.add(handler);
  return () => {
    queueSwitchHandlers.delete(handler);
  };
}

function notifyQueueSwitch(): void {
  for (const handler of Array.from(queueSwitchHandlers)) {
    try {
      handler();
    } catch {
      /* 单个订阅者出错不影响播放 */
    }
  }
}

export function playQueue(tracks: OnlineTrack[], index = 0, autoplay = true, startMs = 0, skipFadeIn = false): void {
  if (tracks.length === 0) return;
  notifyQueueSwitch();
  const safeIndex = Math.max(0, Math.min(index, tracks.length - 1));
  // 显式换队列：连续失败跳过计数与上一份续接器（私人漫游等）一并作废。
  skipGuard = 0;
  queueRefill = null;
  refillInFlight = false;
  state = { ...state, queue: tracks.slice() };
  load(safeIndex, autoplay, startMs, skipFadeIn);
}

/**
 * 用更完整的列表替换队列（保持当前曲目与播放进度，不重载音频）。
 * 首页卡片一开始只有预览用的少量曲目，进入播放后会异步补全整张列表，
 * 否则列表循环时会「播几首就绕回第一首」。
 */
export function replaceQueue(tracks: OnlineTrack[]): void {
  if (tracks.length === 0) return;
  // 换了一套完整列表：续接器作废（首页卡片补全列表属于同一队列，不能续接）。
  queueRefill = null;
  refillInFlight = false;
  const track = state.track;
  if (!track) {
    playQueue(tracks, 0);
    return;
  }
  const index = tracks.findIndex((item) => item.source === track.source && item.id === track.id);
  if (index < 0) return;
  // 队列内容变了，下一首也可能变：先放弃旧计划再按新队列重新准备。
  cancelSeamless('queue');
  state = { ...state, queue: tracks.slice(), index };
  setState({ queue: state.queue, index });
  prepareSeamlessNext();
}

/**
 * AutoMix 用：只替换「当前曲之后的队列」，已播部分与当前下标保持不变。
 * 会作废旧的无缝计划，按新顺序重新准备下一首。
 */
export function reorderUpcoming(upcoming: OnlineTrack[]): void {
  if (state.queue.length === 0) return;
  const head = state.queue.slice(0, Math.max(0, state.index + 1));
  const queue = [...head, ...upcoming];
  plannedNextIndex = null;
  plannedFor = '';
  cancelSeamless('queue');
  state = { ...state, queue };
  setState({ queue: state.queue });
  prepareSeamlessNext();
}

/** 播放单曲（队列只有它）。 */
export function playTrack(track: OnlineTrack): void {
  playQueue([track], 0, true);
}

/**
 * 跳过待播队列里的某首歌（从队列移除）。当前正在播放的曲目不会被移除；
 * 队列变化后重新准备无缝衔接的下一首。
 */
export function removeQueueItem(index: number): void {
  const target = Math.trunc(index);
  if (!Number.isFinite(target)) return;
  if (target < 0 || target >= state.queue.length) return;
  if (target === state.index) return;
  const queue = state.queue.slice();
  queue.splice(target, 1);
  const nextIndex = target < state.index ? state.index - 1 : state.index;
  cancelSeamless('queue');
  state = { ...state, queue, index: nextIndex };
  setState({ queue, index: nextIndex });
  prepareSeamlessNext();
}

/** 调整队列里某首歌的位置（上移/下移/优先播放），当前播放曲目的队列下标会同步修正。 */
export function moveQueueItem(from: number, to: number): void {
  if (from === to) return;
  if (from < 0 || from >= state.queue.length || to < 0 || to >= state.queue.length) return;
  const queue = state.queue.slice();
  const [item] = queue.splice(from, 1);
  if (!item) return;
  queue.splice(to, 0, item);
  let index = state.index;
  if (from === index) index = to;
  else if (from < index && to >= index) index -= 1;
  else if (from > index && to <= index) index += 1;
  cancelSeamless('queue');
  state = { ...state, queue, index };
  setState({ queue, index });
  prepareSeamlessNext();
}

/** 把一首歌插到「下一首」位置（已存在于队列时先移走再插回）。当前正在播的这首不处理。 */
export function queueNext(track: OnlineTrack): void {
  const key = queueKeyOf(track);
  const existing = state.queue.findIndex((item) => queueKeyOf(item) === key);
  if (existing === state.index) return;
  const queue = state.queue.slice();
  let index = state.index;
  if (existing >= 0) {
    queue.splice(existing, 1);
    if (existing < index) index -= 1;
  }
  if (queue.length === 0) {
    playQueue([track], 0, true);
    return;
  }
  queue.splice(Math.min(queue.length, index + 1), 0, track);
  cancelSeamless('queue');
  state = { ...state, queue, index };
  setState({ queue, index });
  prepareSeamlessNext();
}

/** 追加到播放队列末尾；已在队列中则忽略并返回 false。 */
export function queueAppend(track: OnlineTrack): boolean {
  const key = queueKeyOf(track);
  if (state.queue.some((item) => queueKeyOf(item) === key)) return false;
  state = { ...state, queue: [...state.queue, track] };
  setState({ queue: state.queue });
  // 队列尾部变了：作废按旧长度准备的「下一首」计划。
  plannedNextIndex = null;
  plannedFor = '';
  prepareSeamlessNext();
  return true;
}

export function playAt(index: number, tracks?: OnlineTrack[]): void {
  if (tracks) {
    playQueue(tracks, index, true);
    return;
  }
  // 桌面背景歌词这类「影子」窗口没有播放引擎：点歌必须回传给主窗口，
  // 否则这里会另起一路音频，和主窗口叠在一起同时响。
  if (externalPlaybackCommandSink) {
    externalPlaybackCommandSink({ action: 'playIndex', index });
    return;
  }
  if (state.queue.length === 0) return;
  const safe = Math.max(0, Math.min(index, state.queue.length - 1));
  // 手动点歌属于「用户换了选择」：通知临时模式恢复。
  notifyQueueSwitch();
  // 点列表换曲：播放中走 1.2–2.0 秒短过渡，暂停中/无法过渡时回退硬切。
  manualSwitch(safe);
}

/** 硬切到队列里的某一首：不走双 deck 交叉淡化，旧曲立即停止。 */
export function playAtHard(index: number): void {
  if (externalPlaybackCommandSink) {
    externalPlaybackCommandSink({ action: 'playIndex', index });
    return;
  }
  if (state.queue.length === 0) return;
  const safe = Math.max(0, Math.min(index, state.queue.length - 1));
  notifyQueueSwitch();
  cancelSeamless('queue-hard');
  standby.pause();
  load(safe, true);
}

/** 懒加载音频地址：恢复出来的歌第一次播放时才拼 URL，并顺带校验宿主端口是否变了。 */
function ensureSource(): boolean {
  const track = state.track;
  if (!track) return false;
  const port = onlineInfo()?.port ?? 0;
  const same = audio.src.length > 0 && (track.source === 'local' || srcPort === port);
  if (same) return true;
  let url = '';
  try {
    url = streamUrl(track);
  } catch (err) {
    console.warn('[player] streamUrl failed', err);
    return false;
  }
  const keep = audio.currentTime > 0 && Number.isFinite(audio.currentTime) ? audio.currentTime : 0;
  audio.src = url;
  attachAudioTap(audio);
  srcPort = port;
  applyPlaybackVolume();
  const resume = pendingResumeMs > 0 ? pendingResumeMs : keep * 1000;
  pendingResumeMs = 0;
  if (resume > 0) {
    const apply = (): void => {
      audio.removeEventListener('loadedmetadata', apply);
      try {
        audio.currentTime = startAt + resume / 1000;
      } catch {
        /* 忽略 */
      }
    };
    if (audio.readyState >= 1) apply();
    else audio.addEventListener('loadedmetadata', apply);
  }

  return true;
}

let streamInfoPendingKey = '';

/**
 * 记住当前曲目实际下发的音质。启动时恢复的暂停曲目（以及任何直接恢复播放的路径）
 * 不经过 load()/playViaDeck()，如果只在切歌时查询，桌面背景的 AM 徽标会一直停在
 * 「音源解析中」直到切到下一首。这里统一发起查询，并用当前曲目防止异步结果串台。
 */
function refreshStreamInfo(track: OnlineTrack | null): void {
  if (!track || track.source === 'local') return;
  const key = trackKeyOf(track);
  const existing = state.streamInfo;
  if (existing && existing.source === track.source && existing.id === track.id) return;
  if (streamInfoPendingKey === key) return;
  streamInfoPendingKey = key;
  void fetchStreamInfo(track.source, track.id, qualityForSource(track.source))
    .then((info) => {
      if (streamInfoPendingKey === key) streamInfoPendingKey = '';
      if (!state.track || trackKeyOf(state.track) !== key) return;
      const parts = [info.quality, info.format ? info.format.toUpperCase() : ''];
      if (info.bitrate >= 1000) parts.push(`${Math.round(info.bitrate / 1000)}k`);
      setState({ streamQuality: parts.filter(Boolean).join(' · '), streamInfo: info });
    })
    .catch(() => {
      if (streamInfoPendingKey === key) streamInfoPendingKey = '';
      if (!state.track || trackKeyOf(state.track) !== key) return;
      setState({ streamQuality: '', streamInfo: null });
    });
}

export function toggle(): void {
  if (externalPlaybackCommandSink) {
    externalPlaybackCommandSink({ action: 'toggle' });
    return;
  }
  if (!state.track) {
    if (state.queue.length > 0) playAt(0);
    return;
  }
  if (audio.paused) {
    if (!ensureSource()) {
      setState({ playing: false });
      return;
    }
    // 暂停后直接恢复/启动时恢复的曲目也要补查音质；已在播放态换曲由 load() 负责。
    refreshStreamInfo(state.track);
    void startPlayback();
  } else if (pauseFadePending && fadeRaf) {
    // 正在暂停淡出：按播放应撤销淡出直接恢复，而不是再排一次暂停（否则淡出结束后会被再按一次）。
    void startPlayback();
  } else {
    pausePlayback();
    // 兜底：淡出链被取消/卡住时 1.5s 内强制落暂停，避免按钮看起来失灵。
    const token = fadeToken;
    window.setTimeout(() => {
      if (token !== fadeToken) return;
      if (!pauseFadePending) return;
      pauseFadePending = false;
      audio.pause();
      fadeScale = 1;
      applyPlaybackVolume(true);
      setState({ playing: false });
    }, 600);
  }
}

/** 开始播放：渐变开启时先把音量压到 0，再按设置曲线淡入；人声保留则同步从暂停状态恢复。 */
function startPlayback(): Promise<void> {
  cancelFade();
  // 恢复播放：宿主原生缓冲里可能还压着暂停前后的旧块/静音块，先清掉并重置水位，
  // 让输出从暂停位置重新预充（否则恢复后延迟仍是上一轮欠载抬高后的水位）。
  // 仍在发声时（只是撤销暂停淡出）不清，避免把正在播的缓冲掐断。
  if (audio.paused) flushNativeOutput();
  // 恢复播放时重建无缝衔接计划（分析结果命中缓存，代价很小）。
  cancelSeamless('resume');
  pauseFadePending = false;
  const token = fadeToken;
  const fade = fx.fadeEnabled ? Math.max(0, fx.fadeInMs) : 0;
  fadeScale = fade > 0 ? 0 : 1;
  const hold = vocalHold;
  if (fade > 0) {
    // 延续上次暂停的伴奏衰减状态：保持压低，淡入过程中再抬回正常。
    if (hold > 0) {
      ensureEqualizerGraph();
      setVocalFade(hold);
    }
  } else {
    setVocalFade(0);
    vocalHold = 0;
  }
  applyPlaybackVolume(true);
  return audio
    .play()
    .then(() => {
      if (token !== fadeToken) return;
      // 起播成功：清空连续失败计数，否则一次坏歌单会让自动跳过在整段会话里失效。
      skipGuard = 0;
      // 从暂停位置续播：原生输出要重新预充一个缓冲深度才出声，展示位置停在续播点等它。
      displayFloorMs = Math.max(0, positionMs(), state.positionMs);
      setState({ playing: true });
      scheduleTick();
      prepareSeamlessNext();
      if (fade > 0) {
        void fadeTo(1, fade, token, fx.fadeCurve, (progress) => {
          if (hold > 0) setVocalFade(hold * (1 - easeFade(progress, fx.fadeCurve)));
        }).then(() => {
          if (token !== fadeToken) return;
          setVocalFade(0);
          vocalHold = 0;
        });
      }
    })
    .catch(() => {
      fadeScale = 1;
      applyPlaybackVolume();
      setState({ playing: false });
    });
}

/**
 * 暂停：渐变开启时先淡出再真正暂停。
 * 人声保留开启时，伴奏（低频/高频）在暂停淡出阶段先压下去，音量再拖尾 fadeVocalTailMs，
 * 听感上人声会比伴奏多留一会儿；暂停结束后保留该衰减状态，恢复播放时再平滑接回去。
 */
function pausePlayback(): void {
  // 手动过渡中按暂停：先把这次过渡收尾成 B，再暂停 B。
  // 不能像以前那样直接取消并回退到 A，否则用户看到的是「点了下一首又跳回去」。
  if (preview && crossfadeIsFading()) {
    crossfadeFinishNow('pause-finish');
  }
  cancelFade();
  // 暂停即放弃下一首的无缝衔接计划（B 的预加载一起清掉）。
  cancelSeamless('pause');
  const token = fadeToken;
  const fadeOut = fx.fadeEnabled ? Math.max(0, fx.fadeOutMs) : 0;
  const vocalTail = fx.fadeEnabled && fx.fadeVocal ? Math.max(0, fx.fadeVocalTailMs) : 0;
  const total = fadeOut + vocalTail;
  pauseFadePending = total > 0;
  if (vocalTail > 0) ensureEqualizerGraph();
  const finish = (): void => {
    if (token !== fadeToken) return;
    pauseFadePending = false;
    audio.pause();
    vocalHold = vocalTail > 0 ? 1 : 0;
    if (vocalHold === 0) setVocalFade(0);
    setState({ playing: false });
    // 保持 0 音量直到下次恢复播放，避免恢复瞬间 gain 从正常值回落的「首帧爆音」。
    fadeScale = fx.fadeEnabled ? 0 : 1;
    applyPlaybackVolume(true);
  };
  if (total > 0) {
    void fadeTo(0, total, token, fx.fadeCurve, (progress) => {
      if (vocalTail <= 0) return;
      const vocalProgress = fadeOut > 0 ? Math.min(1, (progress * total) / fadeOut) : 1;
      setVocalFade(vocalProgress);
    }).then(finish);
  } else {
    finish();
  }
}

/** 取「预选的下一首」下标：准备无缝衔接时已定好（shuffle 随机在那一刻选定），切歌时不再重算。 */
function takePlannedNextIndex(): number | null {
  const planned = plannedNextIndex;
  plannedNextIndex = null;
  plannedFor = '';
  if (planned === null || planned < 0 || planned >= state.queue.length) return null;
  if (planned === state.index) return null;
  return planned;
}

/** 随机挑一首「不是当前曲」的下标；队列只有一首时返回当前下标。 */
function randomOtherIndex(): number {
  const queue = state.queue;
  if (queue.length < 2) return state.index;
  let index = state.index;
  while (index === state.index) index = Math.floor(Math.random() * queue.length);
  return index;
}

/** 硬切（非过渡）时的下一首：shuffle = 随机，其余模式顺延。 */
function resolvePlainNextIndex(): number {
  const queue = state.queue;
  if (queue.length === 0) return state.index;
  if (state.mode === 'shuffle') return randomOtherIndex();
  const index = state.index + 1;
  return index >= queue.length ? 0 : index;
}

/** 播放中手动切歌的连续点击防抖窗口（同一目标 450ms 内只处理一次）。 */
let manualGuard = { key: '', at: 0 };
const MANUAL_SWITCH_DEBOUNCE_MS = 450;

/**
 * 手动切歌：播放中且无缝衔接开启时，用双 deck 做按已缓存 BPM 调整的短过渡
 * （B 从这首开头起播，不等节拍分析、不做 BPM 对齐）；否则回退原来的硬切 load。
 * 连续快速点击时：旧计划的 token 立即失效，只保留最后一次切换。
 */
function manualSwitch(index: number): void {
  if (index < 0 || index >= state.queue.length) return;
  if (!state.queue[index]) return;
  // 队列只有一首时「下一首」没有别的目标：直接从头重播，不能拿它跟自己做交叉淡化
  // （同一条音轨叠在两条 deck 上会互相抵消音量，听感像卡住）。
  if (index === state.index && state.queue.length === 1) {
    if (state.track) load(index, true);
    return;
  }
  // 队列里还有别的歌却解析回当前这首（预选下标失效/单曲模式边界）：顺延到下一首。
  if (index === state.index) {
    const forward = (state.index + 1) % state.queue.length;
    if (forward !== state.index) index = forward;
  }
  const target = state.queue[index];
  if (!target) return;
  const now = performance.now();
  const guardKey = `${target.source}:${target.id}:${index}`;
  if (guardKey === manualGuard.key && now - manualGuard.at < MANUAL_SWITCH_DEBOUNCE_MS) return;
  manualGuard = { key: guardKey, at: now };

  // 正在手动过渡时又被点了一次：同目标就把已经在播的 B 立即收尾，不重新加载；
  // 不同目标先把当前 B 收尾成新的 A，再继续切下一首。之前这里会 cancelSeamless
  // 后重新从旧的 A 开始，B 的加载/淡化被反复取消，听感就是「点好几次才动」。
  // 系统媒体键的 pause 可能刚触发一次暂停淡出，用户紧接着点下一首：
  // 必须撤销这次未完成的暂停，否则淡出结束会把 A 置为 paused，新的手动过渡
  // 会在几百毫秒后被 isValid() 判死（事件里的 cancel:stale）。
  if (pauseFadePending) {
    cancelFade();
    pauseFadePending = false;
    fadeScale = 1;
    applyPlaybackVolume(true);
  }
  if (crossfadeIsFading() && transitionTarget) {
    const activeKey = `${transitionTarget.source}:${transitionTarget.id}`;
    const targetKey = `${target.source}:${target.id}`;
    if (activeKey === targetKey) {
      crossfadeFinishNow('manual-repeat');
      return;
    }
    if (!crossfadeFinishNow('manual-chain')) cancelSeamless('manual-chain');
  }

  if (!state.track || !state.playing || audio.paused) {
    load(index, true);
    return;
  }
  if (!readCrossfadeSettings().enabled) {
    load(index, true);
    return;
  }
  let nextUrl = '';
  try {
    nextUrl = streamUrl(target);
  } catch (err) {
    console.warn('[player] manual switch streamUrl failed', err);
    load(index, true);
    return;
  }
  const fromTrack = state.track;
  const measuredBpms = [fromTrack, target]
    .map((track) => cachedAnalysis(track)?.analysis)
    .filter((analysis) => analysis && analysis.bpmConfidence >= 0.5 && analysis.bpm >= 40)
    .map((analysis) => analysis!.bpm);
  const averageBpm = measuredBpms.length > 0
    ? measuredBpms.reduce((sum, bpm) => sum + bpm, 0) / measuredBpms.length : 0;
  // 手动切歌是「点了就要走」：只留约两拍到一小节的交叉，不能按自动过渡的
  // 8 小节去铺。之前 2.2–7s 的窗口会让用户以为第一次点击没生效，连续点击又
  // 把正在加载/淡化的 B 取消重来，表现就是「点好几次才切过去」。
  const manualFadeMs = averageBpm > 0
    ? Math.round(Math.max(1_200, Math.min(2_200, 4 * 60_000 / averageBpm)))
    : MANUAL_FADE_DEFAULT_MS;
  resumeAudioContext();
  const fromDeck = audio;
  const nextDeck = standby;
  // 旧计划/预取先作废（之后所有异步回调看到 token 变化就放弃）。
  cancelSeamless('manual');
  const token = seamlessToken;
  srcPort = onlineInfo()?.port ?? 0;
  const started = startManualCrossfade({
    active: fromDeck,
    standby: nextDeck,
    fromTitle: fromTrack.title,
    nextTitle: target.title,
    nextStartFileMs: Math.max(0, Number(target.startAt ?? 0)) * 1000,
    currentPositionMs: positionMs(),
    fadeMs: manualFadeMs,
    nextUrl,
    baseVolume: () => state.volume,
    baseRate: () => userRate,
    isValid: () =>
      token === seamlessToken &&
      state.playing &&
      audio === fromDeck &&
      outgoingTrack() === fromTrack &&
      readCrossfadeSettings().enabled,
    onStart: () =>
      beginSeamlessPreview(nextDeck, target, index, fromTrack, state.index, Math.max(0, Number(target.startAt ?? 0))),
    onFinish: () => commitSeamless(fromDeck, nextDeck, target, index),
    onFail: (reason) => {
      if (token !== seamlessToken) return;
      console.debug('[player] manual crossfade failed，回退硬切', reason);
      if (state.queue[index] === target) load(index, true);
    },
  });
  if (!started) {
    if (token === seamlessToken) load(index, true);
    return;
  }
  transitionTarget = target;
  console.debug(`[player] manual crossfade → ${target.title}（${manualFadeMs} ms）`);
}

function advance(plannedIndex: number | null = null): void {
  if (state.queue.length === 0) return;
  const index = plannedIndex ?? resolvePlainNextIndex();
  load(index, true);
}

/** 下一首（单曲循环时也跳下一首）：播放中走交叉淡化。 */
export function next(): void {
  if (externalPlaybackCommandSink) {
    externalPlaybackCommandSink({ action: 'next' });
    return;
  }
  if (state.queue.length === 0) return;
  if (state.mode === 'single' && state.queue.length > 1) {
    manualSwitch((state.index + 1) % state.queue.length);
    return;
  }
  manualSwitch(takePlannedNextIndex() ?? resolvePlainNextIndex());
}

/** 切换播放模式（列表 → 单曲循环 → 随机 → 列表）。 */
export function cycleMode(): PlayMode {
  const order: PlayMode[] = ['list', 'single', 'shuffle'];
  const nextMode = order[(order.indexOf(state.mode) + 1) % order.length];
  try {
    localStorage.setItem(MODE_KEY, nextMode);
  } catch {
    /* 忽略 */
  }
  // 模式变了：旧计划与预分析目标都作废，再按新模式重建（list/shuffle 自然播完可衔接，
  // single 在曲尾做同曲淡出→淡入重启）。
  cancelSeamless('mode');
  setState({ mode: nextMode });
  prepareSeamlessNext();
  return nextMode;
}

/**
 * 上一首：直接切到播放队列的上一首。
 * 第五十八轮按反馈去掉了「播放超过 3 秒先回到本曲开头」的旧规则——原规则会让第一次点击
 * 只是重播当前歌曲、再点一次才真的切上一首，和用户预期不符（想重听本曲直接拖进度条即可）。
 */
export function prev(): void {
  if (externalPlaybackCommandSink) {
    externalPlaybackCommandSink({ action: 'prev' });
    return;
  }
  if (state.queue.length === 0) return;
  if (state.mode === 'shuffle' && state.queue.length > 1) {
    manualSwitch(randomOtherIndex());
    return;
  }
  const index = state.index - 1;
  manualSwitch(index < 0 ? state.queue.length - 1 : index);
}

export function seek(ms: number): void {
  if (externalPlaybackCommandSink) {
    externalPlaybackCommandSink({ action: 'seek', positionMs: ms });
    return;
  }
  if (!state.track) return;
  // 过渡中拖进度条：界面与预告都已经指向 B，先把过渡立刻收尾（deck 交换到 B），
  // 再按用户点的新位置继续 —— 否则进度条会落到正在淡出的 A 上。
  if (preview && crossfadeIsFading()) crossfadeFinishNow('seek');
  // 拖动进度：旧的淡化窗口失效，先取消并清理 B，再按新位置重新准备。
  // keepPlan：保留已预选的下一首（shuffle 的随机结果不在 seek 时重抽）。
  cancelSeamless('seek', true);
  const duration = durationMs();
  const target = Math.max(0, Math.min(ms, duration > 0 ? duration : ms));
  // 启动恢复后还没按过播放：源还没挂上，seek 要更新「首次起播位置」，
  // 否则 ensureSource 仍按旧的 pendingResumeMs 起播，把用户拖到的位置覆盖掉。
  if (!audio.src) pendingResumeMs = target;
  displayFloorMs = target;
  try {
    audio.currentTime = startAt + target / 1000;
  } catch {
    /* 媒体尚未就绪 */
  }
  // 原生输出：清掉宿主缓冲里 seek 之前的旧位置音频，输出从新位置重新预充。
  flushNativeOutput();
  setState({ positionMs: target });
  prepareSeamlessNext();
}

export function setVolume(value: number): void {
  const volume = Math.max(0, Math.min(1, value));
  if (externalPlaybackCommandSink) {
    externalPlaybackCommandSink({ action: 'volume', volume });
    setState({ volume });
    return;
  }
  setState({ volume });
  applyPlaybackVolume();
}

export function stop(): void {
  cancelSeamless('stop');
  cancelFade();
  vocalHold = 0;
  setVocalFade(0);
  fadeScale = 1;
  displayFloorMs = 0;
  flushNativeOutput();
  audio.pause();
  audio.removeAttribute('src');
  audio.load();
  setState({
    track: null,
    index: -1,
    playing: false,
    loading: false,
    positionMs: 0,
    loadedMs: 0,
    durationMs: 0,
    liked: false,
  });
  likeToken += 1;
}

/* ------------------------------------------------------------------ */
/* 无缝衔接：准备 / 取消 / 交换 deck（player 侧状态迁移）              */
/* ------------------------------------------------------------------ */

/** 作废进行中的异步准备（分析回来的闭包看到 token != 当前值就放弃）。 */
let seamlessToken = 0;

/** 预选的下一首下标：进入准备阶段时定好（shuffle 的随机在这一刻选出），切换时不再重算。 */
let plannedNextIndex: number | null = null;
/** plannedNextIndex 属于哪首当前曲目（曲目换了就失效）。 */
let plannedFor = '';
/** 正在过渡（自动/手动/单曲循环）的目标曲目：预告条 UI 用它显示正确的「即将播放」。 */
let transitionTarget: OnlineTrack | null = null;

/** 分析结果缓存：同一首重复准备（seek / 暂停恢复 / 切模式）不再请求宿主分析器。 */
const analysisCache = new Map<string, Promise<AnalysisResult>>();
const ANALYSIS_CACHE_LIMIT = 8;

type PrefetchState = 'idle' | 'pending' | 'ready' | 'failed';
interface PrefetchRecord {
  key: string;
  title: string;
  state: PrefetchState;
}
let prefetch: PrefetchRecord = { key: '', title: '', state: 'idle' };
let prefetchToken = 0;

function trackKeyOf(track: OnlineTrack): string {
  return `${track.source}:${track.id}:${track.durationMs ?? 0}`;
}

/** 取分析结果：内存缓存命中直接复用；失败从缓存删掉以便重试。 */
function analysisFor(track: OnlineTrack): Promise<AnalysisResult> {
  const key = trackKeyOf(track);
  const cached = analysisCache.get(key);
  if (cached) return cached;
  const promise = analyzeTrack(track).catch((err: unknown) => {
    analysisCache.delete(key);
    throw err;
  });
  analysisCache.set(key, promise);
  if (analysisCache.size > ANALYSIS_CACHE_LIMIT) {
    const oldest = analysisCache.keys().next().value;
    if (typeof oldest === 'string') analysisCache.delete(oldest);
  }
  return promise;
}

/** 播放条标记用：取某首曲目的分析结果（命中缓存直接复用，未命中会请求宿主分析器）。 */
export function analysisForTrack(track: OnlineTrack): Promise<AnalysisResult> {
  return analysisFor(track);
}

/* ------------------------------------------------------------------ */
/* DJ 工具：热 cue 与小节循环                                          */
/* ------------------------------------------------------------------ */

const HOTCUES_KEY = 'zilux2.hotcues';
const HOTCUE_SLOTS = 4;

type HotCueMap = Record<string, number[]>;

function readHotCueMap(): HotCueMap {
  try {
    const raw = localStorage.getItem(HOTCUES_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object') return {};
    const out: HotCueMap = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (!Array.isArray(value)) continue;
      const slots = value
        .slice(0, HOTCUE_SLOTS)
        .map((item) => (typeof item === 'number' && Number.isFinite(item) && item >= 0 ? item : -1));
      while (slots.length < HOTCUE_SLOTS) slots.push(-1);
      out[key] = slots;
    }
    return out;
  } catch {
    return {};
  }
}

let hotCueMap: HotCueMap = readHotCueMap();

function saveHotCues(): void {
  try {
    localStorage.setItem(HOTCUES_KEY, JSON.stringify(hotCueMap));
  } catch {
    /* 忽略：localStorage 不可用 */
  }
}

/** 当前曲目 4 个热 cue（-1 表示空）。 */
export function getHotCues(): number[] {
  const track = state.track;
  if (!track) return [-1, -1, -1, -1];
  const slots = hotCueMap[trackKeyOf(track)];
  return slots ? slots.slice() : [-1, -1, -1, -1];
}

/** 按热 cue：空位=在当前位置设置；已设置=跳过去。返回实际动作与位置。 */
export function toggleHotCue(slot: number): { action: 'set' | 'jump' | 'none'; ms: number } {
  const index = Math.max(0, Math.min(HOTCUE_SLOTS - 1, Math.floor(slot)));
  const track = state.track;
  if (!track) return { action: 'none', ms: 0 };
  const key = trackKeyOf(track);
  const slots = hotCueMap[key] ?? [-1, -1, -1, -1];
  const existing = slots[index] ?? -1;
  if (existing >= 0) {
    seek(existing);
    return { action: 'jump', ms: existing };
  }
  const ms = Math.round(state.positionMs);
  slots[index] = ms;
  hotCueMap[key] = slots;
  saveHotCues();
  setState({});
  return { action: 'set', ms };
}

/** 清除某个热 cue；返回是否确有清除。 */
export function clearHotCue(slot: number): boolean {
  const index = Math.max(0, Math.min(HOTCUE_SLOTS - 1, Math.floor(slot)));
  const track = state.track;
  if (!track) return false;
  const key = trackKeyOf(track);
  const slots = hotCueMap[key];
  if (!slots || (slots[index] ?? -1) < 0) return false;
  slots[index] = -1;
  hotCueMap[key] = slots;
  saveHotCues();
  setState({});
  return true;
}

let loopRange: { startMs: number; endMs: number } | null = null;

/** 当前小节循环区间（没开为 null）。 */
export function getBarLoop(): { startMs: number; endMs: number } | null {
  return loopRange ? { ...loopRange } : null;
}

function barLoopBounds(bars: number): { startMs: number; endMs: number } | null {
  const track = state.track;
  if (!track) return null;
  const analysis = cachedAnalysis(track)?.analysis;
  const downbeats = analysis?.downbeats ?? [];
  const duration = durationMs();
  if (!analysis || downbeats.length < 2 || !(duration > 0)) return null;
  const barMs = analysis.beatIntervalMs > 0 ? analysis.beatIntervalMs * (analysis.meter || 4) : 0;
  if (!(barMs > 0)) return null;
  let index = 0;
  for (let i = 0; i < downbeats.length; i += 1) {
    if (downbeats[i] <= state.positionMs + 4) index = i;
  }
  const aligned = index - (index % bars);
  const startMs = Math.max(0, downbeats[aligned] ?? 0);
  const endMs = Math.min(duration, startMs + bars * barMs);
  if (!(endMs - startMs > 200)) return null;
  return { startMs, endMs };
}

/** 切换「按小节循环」：开启时锁定当前位置所在乐句的 N 小节，再按一次关闭。 */
export function toggleBarLoop(bars = 4): { ok: boolean; loop: { startMs: number; endMs: number } | null } {
  if (loopRange) {
    loopRange = null;
    setState({});
    return { ok: true, loop: null };
  }
  const bounds = barLoopBounds(bars);
  if (!bounds) return { ok: false, loop: null };
  loopRange = bounds;
  setState({});
  return { ok: true, loop: { ...bounds } };
}

function enforceBarLoop(position: number): void {
  if (!loopRange) return;
  if (preview) return;
  if (!(loopRange.endMs > loopRange.startMs)) return;
  if (position < loopRange.endMs - 40) return;
  // 循环回到起点：直接改 currentTime，避免每次循环都重建无缝衔接计划。
  try {
    audio.currentTime = startAt + loopRange.startMs / 1000;
  } catch {
    return;
  }
  displayFloorMs = loopRange.startMs;
  flushNativeOutput();
  setState({ positionMs: loopRange.startMs });
}

function resetBarLoop(): void {
  if (loopRange) {
    loopRange = null;
    setState({});
  }
}

function setPrefetch(patch: Partial<PrefetchRecord>): void {
  prefetch = { ...prefetch, ...patch };
  setPrefetchDebug({
    nextAnalysisReady: prefetch.state === 'ready',
    prefetchState: prefetch.state,
    prefetchTitle: prefetch.title,
  });
}

/** 后台预分析「队列里接下来会播的那首」（模式感知 + 缓存复用，不重复请求宿主）。 */
function prefetchNextAnalysis(track: OnlineTrack | null): void {
  prefetchToken += 1;
  const token = prefetchToken;
  if (!track) {
    setPrefetch({ key: '', title: '', state: 'idle' });
    return;
  }
  const key = trackKeyOf(track);
  if (analysisCache.has(key)) {
    setPrefetch({ key, title: track.title, state: 'ready' });
    console.debug(`[player] prefetch hit：${track.title}（分析结果已在缓存，切歌无需等待）`);
    return;
  }
  setPrefetch({ key, title: track.title, state: 'pending' });
  console.debug(`[player] prefetch start：${track.title}`);
  analysisFor(track).then(
    () => {
      if (token !== prefetchToken || prefetch.key !== key) return;
      setPrefetch({ state: 'ready' });
      console.debug(`[player] prefetch ready：${track.title}`);
    },
    (err: unknown) => {
      if (token !== prefetchToken || prefetch.key !== key) return;
      setPrefetch({ state: 'failed' });
      console.debug('[player] prefetch failed', track.title, err instanceof Error ? err.message : err);
    },
  );
}

/** 预选下一首（模式感知）：list = 顺延、shuffle = 随机且本次固定、single = 无（同曲重启）。 */
function planUpcoming(): { index: number; track: OnlineTrack } | null {
  const queue = state.queue;
  const current = state.track;
  if (!current || queue.length === 0) return null;
  if (state.mode === 'single') return null;
  const currentKey = trackKeyOf(current);
  if (plannedNextIndex !== null && plannedFor === currentKey) {
    const planned = queue[plannedNextIndex];
    if (planned && plannedNextIndex !== state.index) return { index: plannedNextIndex, track: planned };
    plannedNextIndex = null;
    plannedFor = '';
  }
  if (queue.length < 2) return null;
  const index = state.mode === 'shuffle' ? randomOtherIndex() : (state.index + 1) % queue.length;
  const track = queue[index];
  if (!track || index === state.index) return null;
  plannedNextIndex = index;
  plannedFor = currentKey;
  return { index, track };
}

/**
 * 待播预览：与「自然播完 / 下一首按钮」完全一致的下一首。
 * shuffle 模式下随机结果在此刻固定，避免界面显示与真正播放的不一致。
 */
export function peekUpcoming(): { index: number; track: OnlineTrack } | null {
  return planUpcoming();
}

/** 正在过渡的目标曲目（预告条 UI 用；没有过渡时为 null）。 */
export function getTransitionTarget(): OnlineTrack | null {
  return transitionTarget;
}

function clearStandbyDeck(): void {
  try {
    standby.pause();
    standby.removeAttribute('src');
    standby.load();
  } catch {
    /* 忽略 */
  }
}

/** 过渡中宿主过渡提示/上报用的 B 进度：从正在淡入的 B 读（不等于页面展示进度）。 */
export function previewPositionMs(): number {
  if (!preview) return positionMs();
  const raw = Number.isFinite(preview.deck.currentTime) ? preview.deck.currentTime : preview.startAt;
  return Math.max(0, (raw - preview.startAt) * 1000);
}

/**
 * 页面展示用进度：手动切歌已提前切页时读 B，自动过渡延后切页时仍读正在发声的 A。
 * 供封面歌词等直接读进度的展示层使用，避免用 B 的进度驱动 A 的歌词。
 * 原生输出时扣掉宿主缓冲延迟，让展示进度与「真正听到」的位置一致。
 */
export function displayPositionMs(): number {
  return audiblePositionMs(preview && preview.uiSwitched ? previewPositionMs() : positionMs());
}

/**
 * 歌词舞台用的实时时钟。
 * 主窗口直接读正在发声的 deck，切歌淡入时跟随界面已切到的 B；不再使用每 40ms
 * 才刷新一次、还可能被无关状态更新重新写回的 state.positionMs 作为锚点。
 * 背景歌词窗口没有真实 deck，沿用宿主/直播帧同步过来的位置快照。
 */
export function lyricClockPositionMs(): number {
  if (externalPlaybackClock) {
    return Number.isFinite(state.positionMs) ? Math.max(0, state.positionMs) : 0;
  }
  if (!state.track) return 0;
  // 启动恢复/跳转时媒体尚未就绪，currentTime 还停留在 0，此时以 state 里的目标位置为准。
  if (audio.readyState === 0) {
    return Number.isFinite(state.positionMs) ? Math.max(0, state.positionMs) : 0;
  }
  return displayPositionMs();
}

/** 与歌词时钟同一来源的倍速：连播淡入时读界面已切到的 B 的速率。 */
export function lyricClockRate(): number {
  if (externalPlaybackClock) {
    return Number.isFinite(state.rate) && state.rate > 0 ? state.rate : 1;
  }
  const deck = preview && preview.uiSwitched ? preview.deck : audio;
  const rate = deck?.playbackRate;
  return Number.isFinite(rate) && (rate as number) > 0 ? (rate as number) : 1;
}

/**
 * 过渡开始（B 已起播、第一帧淡化之前）。
 * 手动切歌默认立刻把界面切到下一首；自动过渡/单曲循环传 deferUiSwitch=true，页面展示留到
 * commitSeamless 时才切到 B。两种模式都只改展示（或不改），音频交换始终由 commitSeamless 完成。
 */
function beginSeamlessPreview(
  deck: HTMLAudioElement,
  track: OnlineTrack,
  index: number,
  fromTrack: OnlineTrack | null,
  fromIndex: number,
  nextStartAt: number,
  deferUiSwitch = false,
): void {
  const rawDuration = Number.isFinite(deck.duration) && deck.duration > nextStartAt ? deck.duration - nextStartAt : 0;
  preview = {
    deck,
    track,
    index,
    uiSwitched: !deferUiSwitch,
    fromTrack,
    fromIndex,
    startAt: nextStartAt,
    durationMs: rawDuration > 0 ? rawDuration * 1000 : (track.durationMs ?? 0),
  };
  // 自动过渡：暂不改 state.track/index/进度，主页面、歌词、背景和配色全部留在当前曲。
  if (deferUiSwitch) return;
  // 界面已切到 B：B 的新音频同样要走宿主缓冲才出声，展示位置从 B 的起播点等延迟过去再前进。
  displayFloorMs = Math.max(0, previewPositionMs());
  setState({
    track,
    index,
    positionMs: audiblePositionMs(previewPositionMs()),
    durationMs: preview.durationMs,
    playing: true,
    loading: false,
  });
  refreshLiked(track);
}

/** 过渡被取消：界面回退到还在发声的 A，进度继续读 A 的真实位置。 */
function restorePreview(reason: string): void {
  if (!preview) return;
  const back = preview;
  preview = null;
  // 收尾竞态：B 已经在 fade 结束时晋升成 audio，但一个迟到的 pause/取消事件
  // 还拿着旧 preview 调进来。此时再把界面回退到 A，会出现「声音已经是 B、
  // 标题/进度却退回 A」的错位，下一次点下一首也会看起来没反应。
  if (audio === back.deck) return;
  // 自动过渡尚未切页：state 本来就是 A，不需要再发一次状态，避免无谓的 UI/收藏刷新。
  if (!back.uiSwitched) {
    console.debug(`[player] seamless preview 取消（${reason}）`);
    return;
  }
  displayFloorMs = 0;
  setState({
    track: back.fromTrack,
    index: back.fromIndex,
    positionMs: audiblePositionMs(positionMs()),
    durationMs: durationMs(),
    playing: !audio.paused,
  });
  refreshLiked(back.fromTrack);
  console.debug(`[player] seamless preview 回退（${reason}）`);
}

/**
 * 取消无缝衔接：作废异步准备与预取、中止引擎里的计划/淡化（引擎会恢复 A 的音量），
 * 并清掉 B 的预加载。任何显式切歌/暂停/seek/停止/改队列/关开关都走这里。
 */
function cancelSeamless(reason: string, keepPlan = false): void {
  seamlessToken += 1;
  // 拖进度条只是换本次过渡的起点，不该把「随机播放预选好的下一首」也换掉。
  if (!keepPlan) {
    plannedNextIndex = null;
    plannedFor = '';
  }
  prefetchToken += 1;
  transitionTarget = null;
  // 预分析目标跟着计划一起作废（队列/模式/seek/暂停都会走到这里）。
  setPrefetch({ key: '', title: '', state: 'idle' });
  cancelCrossfade(reason);
  clearStandbyDeck();
  // 过渡中界面已经切到 B：取消时回退显示到仍在发声的 A。
  restorePreview(reason);
}

/**
 * 单曲循环的无缝重启：曲尾前约 1.5 秒淡出，同时同曲从该段开头淡入（B 从头播）。
 * 不需要节拍分析/歌词，只要流地址可解析、当前段时长足够。
 */
function planSingleLoop(current: OnlineTrack, token: number): void {
  setPrefetch({ key: '', title: current.title, state: 'idle' });
  const activeDeck = audio;
  const activeStandby = standby;
  const loopIndex = state.index;
  const total = durationMs();
  const fadeMs = MANUAL_FADE_DEFAULT_MS;
  if (!(total > fadeMs + 500)) return;
  let nextUrl = '';
  try {
    nextUrl = streamUrl(current);
  } catch (err) {
    console.warn('[player] loop crossfade streamUrl failed', err);
    return;
  }
  const ok = prepareLoopCrossfade({
    active: activeDeck,
    standby: activeStandby,
    fromTitle: current.title,
    nextTitle: current.title,
    nextStartFileMs: Math.max(0, startAt) * 1000,
    currentPositionMs: positionMs(),
    fadeMs,
    triggerPosMs: Math.max(0, total - fadeMs),
    nextUrl,
    baseVolume: () => state.volume,
    baseRate: () => userRate,
    isValid: () =>
      token === seamlessToken &&
      state.playing &&
      audio === activeDeck &&
      outgoingTrack() === current &&
      state.mode === 'single' &&
      readCrossfadeSettings().enabled,
    // 单曲循环虽然曲目相同，仍等淡化完成再让页面状态/歌词循环归零，避免换句提前跳回开头。
    onStart: () => beginSeamlessPreview(activeStandby, current, loopIndex, current, loopIndex, Math.max(0, startAt), true),
    onFinish: () => commitSeamless(activeDeck, activeStandby, current, loopIndex),
    onFail: (reason) => {
      if (token !== seamlessToken) return;
      console.debug('[player] loop crossfade failed，曲尾回退硬重启', reason);
    },
  });
  if (ok) transitionTarget = current;
  else console.debug('[player] loop crossfade 准备跳过（回退 ended 硬重启）');
}

/**
 * 异步准备下一首：先分析 A（已知）与 B，再让引擎排淡化时间表并预加载 B。
 * 模式感知：list = 顺延下一首、shuffle = 已选好的随机下一首、single = 曲尾同曲重启；
 * 队列只有一首 / 开关关闭 / 分析失败时静默放弃，回退为原来的硬切。
 * Web Audio 图已建立时改走图内增益淡化（引擎会把两个 deck 接图）。
 */
function prepareSeamlessNext(): void {
  // 正在淡化时不允许重排：音量/设置等任何路径的「重新准备」都不能替换当前计划，
  // 否则会 cancelCrossfade('replace')，A 被拉回原地、过渡中断。
  if (crossfadeIsFading()) return;
  seamlessToken += 1;
  const token = seamlessToken;
  // 上一份计划作废（引擎内部会恢复 A 音量、暂停 B）；若界面已在过渡中切到 B，先退回 A。
  restorePreview('replace');
  cancelCrossfade('replace');
  clearStandbyDeck();
  // 预分析状态跟着重排（同一首重排会命中缓存，不重复请求宿主）。
  prefetchToken += 1;
  transitionTarget = null;

  const idlePrefetch = (): void => setPrefetch({ key: '', title: '', state: 'idle' });
  if (!state.playing) {
    idlePrefetch();
    return;
  }
  // 睡眠定时「播完当前曲」：不做无缝衔接，让当前曲自然播到 ended，由 onEnded 暂停并上报。
  if (pauseAtTrackEnd) {
    idlePrefetch();
    return;
  }
  if (!readCrossfadeSettings().enabled) {
    idlePrefetch();
    return;
  }
  const current = state.track;
  if (!current) {
    idlePrefetch();
    return;
  }
  // 单曲循环：曲尾同曲淡出 → 同曲从该段开头淡入重启（B 从头播，不等节拍分析）。
  if (state.mode === 'single') {
    planSingleLoop(current, token);
    return;
  }
  const queue = state.queue;
  if (queue.length < 2) {
    idlePrefetch();
    return;
  }
  const upcoming = planUpcoming();
  if (!upcoming) {
    idlePrefetch();
    return;
  }
  const nextTrack = upcoming.track;
  const nextIndex = upcoming.index;

  // 捕获准备时的 deck 引用：过程中若发生过 deck 交换则这次准备作废。
  const activeDeck = audio;
  const standbyDeck = standby;
  const currentStartAt = startAt;
  const currentIndex = state.index;
  const currentDurationMs = durationMs();
  const currentPositionMs = positionMs();
  // 预分析「接下来会播的那首」：命中缓存时切歌瞬间无需等待宿主分析。
  const currentCacheHit = analysisCache.has(trackKeyOf(current));
  const nextCacheHit = analysisCache.has(trackKeyOf(nextTrack));
  console.debug(
    `[player] seamless prepare ${currentCacheHit || nextCacheHit ? 'prefetch-hit' : 'prefetch-miss'}：` +
      `${current.title}${currentCacheHit ? '(缓存)' : ''} → ${nextTrack.title}${nextCacheHit ? '(已预分析)' : ''}`,
  );
  setPrefetchDebug({ prefetchHit: nextCacheHit });
  prefetchNextAnalysis(nextTrack);
  Promise.all([analysisFor(current), analysisFor(nextTrack)])
    .then(async ([currentResult, nextResult]) => {
      if (token !== seamlessToken) return;
      if (!state.playing || audio !== activeDeck || outgoingTrack() !== current) return;
      if (!readCrossfadeSettings().enabled) return;
      // 取两首歌词的人声首末句：B 的首句用于对齐过渡终点（前奏长/短两种安排），
      // A 的末句用于「歌词衔接」（A 末句唱完接 B 首句）。取不到（无歌词/超时）返回 null，
      // 引擎回退为普通淡化（B 从第一个强拍起播）。
      const [nextRange, currentRange] = await Promise.all([fetchVocalRange(nextTrack), fetchVocalRange(current)]);
      const nextVocalStartMs = nextRange && nextRange.firstMs > 0 ? nextRange.firstMs : null;
      const currentLastVocalEndMs = currentRange && currentRange.lastEndMs > 0 ? currentRange.lastEndMs : null;
      if (token !== seamlessToken) return;
      if (!state.playing || audio !== activeDeck || outgoingTrack() !== current) return;
      if (!readCrossfadeSettings().enabled) return;
      let nextUrl = '';
      try {
        nextUrl = streamUrl(nextTrack);
      } catch (err) {
        console.warn('[player] seamless streamUrl failed', err);
        return;
      }
      const prepared = prepareCrossfade({
        active: activeDeck,
        standby: standbyDeck,
        current: { track: current, startAt: currentStartAt },
        next: { track: nextTrack, startAt: Number(nextTrack.startAt ?? 0) },
        currentDurationMs,
        currentPositionMs,
        currentAnalysis: currentResult,
        nextAnalysis: nextResult,
        nextVocalStartMs,
        currentLastVocalEndMs,
        lyricEnding: currentRange?.ending,
        lyricOpening: nextRange?.opening,
        nextUrl,
        baseVolume: () => state.volume,
        baseRate: () => userRate,
        isValid: () =>
          token === seamlessToken &&
          state.playing &&
          audio === activeDeck &&
          outgoingTrack() === current &&
          readCrossfadeSettings().enabled,
        onStart: () =>
          beginSeamlessPreview(
            standbyDeck,
            nextTrack,
            nextIndex,
            current,
            currentIndex,
            Number(nextTrack.startAt ?? 0),
            true,
          ),
        onFinish: () => commitSeamless(activeDeck, standbyDeck, nextTrack, nextIndex),
      });
      if (prepared) {
        transitionTarget = nextTrack;
      } else {
        console.warn('[player] seamless prepare skipped（回退硬切）');
      }
    })
    .catch((err: unknown) => {
      // 分析失败是常态（不支持 / 宿主返回错误）：静默回退，不影响正常播放。
      if (token === seamlessToken) clearStandbyDeck();
      console.warn('[player] seamless analyze skipped（回退硬切）', err instanceof Error ? err.message : err);
    });
}

/**
 * 引擎淡化完成（或图激活硬切）后交换 deck，并把所有既有行为迁移到新曲：
 * track/index、时长与进度、音质、喜欢、持久化、SMTC 上报、最近播放、歌词页进度、下次准备。
 */
function commitSeamless(
  previousDeck: HTMLAudioElement,
  nextDeck: HTMLAudioElement,
  track: OnlineTrack,
  index: number,
): void {
  if (audio !== previousDeck || standby !== nextDeck) {
    cancelSeamless('commit-stale');
    return;
  }
  cancelFade();
  seamlessToken += 1;
  // 手动切歌时界面已在开始时切到这首；自动过渡现在才切页：清掉预览后统一用新 deck 为准。
  preview = null;
  audio = nextDeck;
  standby = previousDeck;
  // 过渡尾部就把 B 放完的极端情况：ended 事件早于这次晋升被忽略，晋升后补一次，
  // 否则会停在「歌曲末尾但不再往下走」。
  window.setTimeout(() => {
    if (audio !== nextDeck) return;
    if (!(nextDeck.ended || nextDeck.paused)) return;
    console.info('[player] promote ended deck, restart ended', track.title);
    onEnded(nextDeck);
  }, 0);
  // 回速由过渡引擎接管，晋升时不能先跳到原速再被下一帧拉回。
  if (!deckRateReleasing(audio)) applyDeckRate(audio, userRate);
  applyDeckRate(standby, userRate);
  plannedNextIndex = null;
  plannedFor = '';
  transitionTarget = null;
  clearLookaheadRefill();
  // 图内模式时 B 已在 deckMix 里（gain=1），切换后继续走图；只有元素模式的硬切需要标记
  // 「当前 deck 不在图里」以便 applyPlaybackVolume 走元素音量。
  activeDeckOutsideGraph = audioTapGraphActive() && !deckGraphConnected(audio);
  try {
    previousDeck.pause();
    previousDeck.removeAttribute('src');
    previousDeck.load();
  } catch {
    /* 忽略 */
  }
  applyCue(track);
  fadeScale = 1;
  vocalHold = 0;
  setVocalFade(0);
  // 新曲换坐标：起播下限与上一首无关（B 已经在淡入中，展示位置直接按新 deck 的原始位置减延迟）。
  displayFloorMs = 0;
  setState({
    track,
    index,
    positionMs: audiblePositionMs(positionMs()),
    loadedMs: bufferedAheadMs(audio),
    durationMs: durationMs(),
    playing: true,
    loading: false,
  });
  refreshLiked(track);
  setState({ streamQuality: '', streamInfo: null });
  refreshStreamInfo(track);
  attachAudioTap(audio);
  applyPlaybackVolume(true);
  void recordRecent(track);
  maybeReport(true);
  scheduleTick();
  // 无缝过渡也可能落在队列末尾（续接批次里的最后一首）：同样提前续上。
  maybeRefillQueue();
  maybeLookaheadRefill();
  prepareSeamlessNext();
}

function onLoadedMetadata(element: HTMLAudioElement): void {
  if (element !== audio) return;
  if (startAt > 0) {
    try {
      audio.currentTime = startAt;
    } catch {
      /* 忽略 */
    }
  }
  setState({ durationMs: durationMs(), loadedMs: bufferedAheadMs(audio) });
}

/** 两个 deck 都要接事件：B 的 ended/error 用来及时放弃衔接计划，不触发切歌。 */
const wiredDecks = new WeakSet<HTMLAudioElement>();

function wireDeck(element: HTMLAudioElement): void {
  if (wiredDecks.has(element)) return;
  wiredDecks.add(element);
  element.addEventListener('ended', () => onEnded(element));
  element.addEventListener('error', () => onError(element));
  element.addEventListener('loadedmetadata', () => onLoadedMetadata(element));
  // 播放条的加载底色：加载中/暂停时没有 tick，靠浏览器自己的 progress 事件推进。
  const onBuffer = (): void => {
    if (element === audio) syncLoadedFromBuffer();
  };
  element.addEventListener('progress', onBuffer);
  element.addEventListener('seeked', onBuffer);
  element.addEventListener('emptied', () => {
    if (element === audio) setState({ loadedMs: 0 });
  });
}

wireDeck(deckA);
wireDeck(deckB);

/**
 * 「停在歌尾不再往下走」的兜底：只要状态还是 playing，而 deck 已经放完或被浏览器停在
 * 末尾（ended 事件在晋升前被忽略、或事件本身没送达），一秒内补发一次推进。
 * 同一首只补一次，避免和正常 ended 抢跑。
 */
let stalledEndKey = '';
function watchStalledEnd(): void {
  if (!state.playing || !state.track) return;
  const dur = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : 0;
  if (!dur) return;
  if (!(audio.ended || (audio.paused && dur - audio.currentTime <= 0.05))) return;
  const key = `${state.track.source}:${state.track.id}#${state.index}`;
  if (stalledEndKey === key) return;
  stalledEndKey = key;
  console.info('[player] stalled at track end, resume advance', state.track.title);
  onEnded(audio);
}
window.setInterval(watchStalledEnd, 1_000);

/* 设置里的无缝衔接开关/时长变化：关 = 立即取消并回退硬切；开 = 重新准备。 */
window.addEventListener('zilux:crossfade', () => {
  if (!readCrossfadeSettings().enabled) {
    cancelSeamless('disabled');
    return;
  }
  // 过渡已经真正开始：这时候拆掉 plan 会把 A 拉回来、B 掐断，听感上就是一次硬切。
  // 让它走完，新设置从下一首开始生效。
  if (crossfadeRunning()) return;
  if (state.playing) prepareSeamlessNext();
});

/* 系统媒体键 / Windows 浮层按钮 */
onMediaControl((control: MediaControl) => {
  switch (control.action) {
    case 'play':
      if (audio.paused) toggle();
      break;
    case 'pause':
      if (!audio.paused) toggle();
      break;
    case 'next':
      next();
      break;
    case 'prev':
      prev();
      break;
    case 'stop':
      stop();
      break;
    case 'seek':
      if (typeof control.positionMs === 'number') seek(control.positionMs);
      break;
  }
});

/* AirPlay 接收端反控（Siri / iPhone 遥控器）：命令由接收端经 UDP 控制通道回传，
 * 宿主转发成 event 'airplayCommand'，这里按系统媒体键同一套语义执行。 */
const REMOTE_SEEK_STEP_MS = 10_000;
const REMOTE_STATE_DRIFT_MS = 8_000;
const REMOTE_STATE_COOLDOWN_MS = 20_000;

/** 接收端的 shuffle/repeat 只有「切一下」的语义：把播放模式转到目标态（三档循环，最多转三圈）。 */
function cycleModeUntil(target: PlayMode): void {
  for (let step = 0; step < 3 && state.mode !== target; step += 1) cycleMode();
}

subscribeAirplayCommands((command: AirplayRemoteCommand) => {
  switch (command.kind) {
    case 'Play':
      if (audio.paused) toggle();
      break;
    case 'Pause':
      if (!audio.paused) toggle();
      break;
    case 'Toggle':
      toggle();
      break;
    case 'Stop':
      stop();
      break;
    case 'NextItem':
      next();
      break;
    case 'PreviousItem':
      prev();
      break;
    case 'SetVolume':
      if (command.volume !== null) setVolume(command.volume / 100);
      break;
    case 'Seek':
      if (command.positionMs !== null) seek(command.positionMs);
      break;
    case 'FastForward':
      seek(state.positionMs + REMOTE_SEEK_STEP_MS);
      break;
    case 'Rewind':
      seek(Math.max(0, state.positionMs - REMOTE_SEEK_STEP_MS));
      break;
    case 'Shuffle':
      cycleModeUntil('shuffle');
      break;
    case 'Repeat':
      cycleModeUntil(state.mode === 'single' ? 'list' : 'single');
      break;
    case 'QueueItem':
      if (command.queueIndex !== null && command.queueIndex < state.queue.length) playAt(command.queueIndex);
      break;
    default:
      break;
  }
});

/* 接收端回读的播放状态（updateInfo）：只做两件事 —— 播放态对账和大幅进度纠偏。
 * 进度纠偏设了 8 秒阈值 + 20 秒冷却，避免接收端每秒上报时把本机 seek 打散。 */
let lastRemoteStateSync = 0;
let remotePausedStreak = 0;
subscribeAirplayPlaybackState((remote: AirplayPlaybackState) => {
  if (!state.track) return;

  if (remote.playing === false && !audio.paused) {
    remotePausedStreak += 1;
    if (remotePausedStreak >= 2) {
      remotePausedStreak = 0;
      pausePlayback();
      toast('接收端已暂停，本机同步暂停', 'info');
    }
    return;
  }
  remotePausedStreak = 0;

  if (audio.paused || remote.positionMs === null) return;
  if (Math.abs(remote.positionMs - state.positionMs) < REMOTE_STATE_DRIFT_MS) return;
  const now = Date.now();
  if (now - lastRemoteStateSync < REMOTE_STATE_COOLDOWN_MS) return;
  lastRemoteStateSync = now;
  seek(remote.positionMs);
});

/* AirPlay 打断：手机接力 / Siri 换内容会把接收端抢走，宿主这时会暂停并后台重试。
 * 这里同步停下本机播放，等接收端空出来（宿主重连成功）再接着播。 */
let resumeAfterOccupancy = false;
subscribeAirplayOccupancy((occupied: boolean) => {
  if (occupied) {
    resumeAfterOccupancy = !audio.paused;
    if (!audio.paused) pausePlayback();
    toast('接收端被其它设备占用，暂停等待恢复', 'info');
    return;
  }

  if (resumeAfterOccupancy && audio.paused && state.track) {
    resumeAfterOccupancy = false;
    toggle();
    toast('接收端已恢复，继续投送', 'info');
    return;
  }

  resumeAfterOccupancy = false;
});

/* 退出前把最后状态落盘 */
window.addEventListener('pagehide', persistNow);
window.addEventListener('beforeunload', persistNow);

/**
 * 真机排查钩子：CDP 里直接读当前 deck / 音频上下文，不改任何状态。
 * 用来看「卡在 0 秒」到底是元素没起播还是只是界面没刷新。
 */
if (typeof window !== 'undefined') {
  (window as unknown as { __ziluxDeck?: unknown }).__ziluxDeck = {
    snapshot: () => ({
      pos: state.positionMs,
      playing: state.playing,
      t: audio.currentTime,
      paused: audio.paused,
      ready: audio.readyState,
      err: audio.error?.code ?? null,
      vol: audio.volume,
      muted: audio.muted,
      ctx: audioTapState().context,
      hidden: document.hidden,
      // 排查「在放但没声」：fadeScale=0 会把 localVolume 压成 0（基础音量乘数为 0），
      // duck<1 说明副歌试听的压低没恢复。两个都只在真机排查时读。
      fade: Math.round(fadeScale * 1000) / 1000,
      duck: Math.round(previewDuck * 1000) / 1000,
      userVolume: Math.round(state.volume * 1000) / 1000,
      standby: { t: standby.currentTime, paused: standby.paused, ready: standby.readyState },
    }),
  };
}
