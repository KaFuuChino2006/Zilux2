/**
 * 页面侧 PCM 取流（AirPlay 专用）。
 *
 * 投送时不再采集系统环回，而是在页面里把播放器的 <audio> 接进 AudioContext：
 * 一路走本地 gain（投送期间静音），另一路把 PCM 取出来 base64 后经宿主桥发给宿主编码投送。
 * 这样 AirPlay 只拿到本软件的声音，其他应用照常从扬声器播放。
 *
 * 取流优先用 AudioWorklet：它在音频线程里按 128 帧累积到 BLOCK_FRAMES 再交给主线程，主线程忙时
 * 也不会像 ScriptProcessor 那样丢回调（丢回调会让宿主收到的采样率低于实时，PcmRing 逐渐抽干后
 * 变成断续/无声）。AudioWorklet 不可用时回退到 ScriptProcessor。
 */

import { host, hostAvailable, postMessage } from './bridge';
import {
  applyAppAudioOutput,
  appliedAppAudioOutput,
  currentAppSinkId,
  onAppliedAppAudioOutput,
  registerAppAudioContext,
  type AppAudioOutputState,
} from './audioOutput';
import { bindAirplayMediaFlush, unbindAirplayMediaFlush } from '../airplay';
import { createTempo, feedTempo, tempoBeat } from './tempo';

/** 页面取流的固定目标采样率；宿主按同样格式重采样到 44.1k。 */
const TARGET_RATE = 48000;
/** 每块取流的帧数（48kHz 下约 21ms）；小块更小延迟，宿主侧再攒到 80ms 水位。 */
const BLOCK_FRAMES = 512;

/**
 * AudioWorklet 处理器源码：把输入按 BLOCK_FRAMES 累积成一块 Int16 交织 PCM，
 * 通过 port 转移给主线程（转移 buffer，零拷贝）。
 */
const WORKLET_SOURCE = `
class ZiluxTapProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.block = ${BLOCK_FRAMES};
    this.left = new Float32Array(this.block);
    this.right = new Float32Array(this.block);
    this.filled = 0;
    this.stopped = false;
    this.port.onmessage = (event) => {
      if (event.data && event.data.stop) {
        // 返回 false 让引擎彻底回收这个 processor：即便节点还挂在图上（时序竞态），也不再送数据。
        this.stopped = true;
        return;
      }
      const next = Number(event.data && event.data.block);
      if (Number.isFinite(next) && next >= 128 && next <= 8192 && next !== this.block) {
        this.block = Math.round(next);
        this.left = new Float32Array(this.block);
        this.right = new Float32Array(this.block);
        this.filled = 0;
      }
    };
  }

  process(inputs) {
    if (this.stopped) return false;
    const input = inputs[0];
    if (!input || input.length === 0) return true;
    const left = input[0];
    if (!left) return true;
    const right = input.length > 1 ? input[1] : left;
    let offset = 0;
    while (offset < left.length) {
      const take = Math.min(left.length - offset, this.block - this.filled);
      this.left.set(left.subarray(offset, offset + take), this.filled);
      this.right.set(right.subarray(offset, offset + take), this.filled);
      this.filled += take;
      offset += take;
      if (this.filled === this.block) {
        const pcm = new Int16Array(this.block * 2);
        for (let i = 0; i < this.block; i += 1) {
          const l = this.left[i] ?? 0;
          const r = this.right[i] ?? 0;
          const lc = l < -1 ? -1 : l > 1 ? 1 : l;
          const rc = r < -1 ? -1 : r > 1 ? 1 : r;
          pcm[i * 2] = lc < 0 ? lc * 0x8000 : lc * 0x7fff;
          pcm[i * 2 + 1] = rc < 0 ? rc * 0x8000 : rc * 0x7fff;
        }
        this.port.postMessage({ pcm }, [pcm.buffer]);
        this.left = new Float32Array(this.block);
        this.right = new Float32Array(this.block);
        this.filled = 0;
      }
    }
    return true;
  }
}

registerProcessor('zilux-tap', ZiluxTapProcessor);
`;

/** 原生输出每块的帧数：48kHz 下 1024 帧约 21ms，base64 后约 11KB/条，低于宿主单条消息上限。 */
const NATIVE_BLOCK_FRAMES = 1024;

/**
 * 直接写入可转移的交错 Float32 包，避免实时线程每个量子创建切片、整包再拷贝一次。
 */
const NATIVE_WORKLET_SOURCE = `
class ZiluxNativeOutProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.block = ${NATIVE_BLOCK_FRAMES};
    this.pcm = new Float32Array(this.block * 2);
    this.filled = 0;
    this.stopped = false;
    this.port.onmessage = (event) => {
      if (event.data && event.data.stop) {
        this.stopped = true;
        return;
      }
      const next = Number(event.data && event.data.block);
      if (Number.isFinite(next) && next >= 128 && next <= 8192 && next !== this.block) {
        this.block = Math.round(next);
        this.pcm = new Float32Array(this.block * 2);
        this.filled = 0;
      }
    };
  }

  process(inputs) {
    if (this.stopped) return false;
    const input = inputs[0];
    if (!input || input.length === 0) return true;
    const left = input[0];
    if (!left) return true;
    const right = input.length > 1 ? input[1] : left;
    let offset = 0;
    while (offset < left.length) {
      const take = Math.min(left.length - offset, this.block - this.filled);
      for (let i = 0; i < take; i++) {
        const dst = (this.filled + i) * 2;
        this.pcm[dst] = left[offset + i];
        this.pcm[dst + 1] = right[offset + i];
      }
      this.filled += take;
      offset += take;
      if (this.filled === this.block) {
        const pcm = this.pcm;
        this.port.postMessage({ pcm }, [pcm.buffer]);
        this.pcm = new Float32Array(this.block * 2);
        this.filled = 0;
      }
    }
    return true;
  }
}

registerProcessor('zilux-native-out', ZiluxNativeOutProcessor);
`;

const NATIVE_WORKER_SOURCE = `
let audioPort = null;
let ws = null;
let endpoint = null;
let tapId = 0;
let stopped = false;
let queue = [];
let queuedFrames = 0;
let reconnectTimer = 0;
let sentBlocks = 0;
let droppedBlocks = 0;
const MAX_QUEUED_FRAMES = 96000;
function post(event, detail) {
  try { self.postMessage({ event: event, detail: detail }); } catch (e) {}
}
function postStats() {
  post('stats', {
    tap: tapId,
    sent: sentBlocks,
    dropped: droppedBlocks,
    queued: queue.length,
    queuedFrames: queuedFrames,
    connected: !!ws && ws.readyState === 1,
  });
}
function dropQueue() {
  if (queuedFrames > 0) droppedBlocks += queue.length;
  queue = [];
  queuedFrames = 0;
}
function trimQueue() {
  while (queuedFrames > MAX_QUEUED_FRAMES && queue.length) {
    const block = queue.shift();
    queuedFrames -= Math.floor(block.length / 2);
    droppedBlocks += 1;
  }
}
function writeFrame(pcm) {
  const bytes = new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  const out = new Uint8Array(4 + bytes.byteLength);
  new DataView(out.buffer).setInt32(0, tapId, true);
  out.set(bytes, 4);
  ws.send(out.buffer);
  sentBlocks += 1;
  if (sentBlocks % 24 === 0) postStats();
}
function flush() {
  while (ws && ws.readyState === 1 && queue.length && ws.bufferedAmount < 512 * 1024) {
    const pcm = queue.shift();
    queuedFrames -= Math.floor(pcm.length / 2);
    try { writeFrame(pcm); }
    catch (e) { queue.unshift(pcm); queuedFrames += Math.floor(pcm.length / 2); break; }
  }
}
function sendBlock(pcm) {
  const frames = Math.floor(pcm.length / 2);
  if (frames < 1) return;
  // 断线/重连期间直接丢块：不囤旧 PCM，避免重连后把几百毫秒前的音频灌给宿主（延迟+爆音）。
  if (!ws || ws.readyState !== 1) {
    droppedBlocks += 1;
    return;
  }
  if (ws && ws.readyState === 1 && queue.length === 0 && ws.bufferedAmount < 512 * 1024) {
    try { writeFrame(pcm); return; } catch (e) {}
  }
  queue.push(pcm);
  queuedFrames += frames;
  trimQueue();
  flush();
}
function scheduleReconnect() {
  if (stopped || reconnectTimer) return;
  reconnectTimer = setTimeout(function () { reconnectTimer = 0; openSocket(); }, 500);
}
function openSocket() {
  if (stopped || ws || !endpoint) return;
  let sock;
  try {
    sock = new WebSocket('ws://127.0.0.1:' + endpoint.port + '/api/native-audio?token=' + encodeURIComponent(endpoint.token));
  } catch (e) { scheduleReconnect(); return; }
  sock.binaryType = 'arraybuffer';
  ws = sock;
  sock.onopen = function () {
    if (ws !== sock) return;
    dropQueue();
    post('open', { tap: tapId });
    postStats();
    flush();
  };
  sock.onclose = function () {
    if (ws !== sock) return;
    ws = null;
    dropQueue();
    post('close', { tap: tapId, sent: sentBlocks, dropped: droppedBlocks });
    if (!stopped) scheduleReconnect();
  };
  sock.onerror = function () { try { sock.close(); } catch (e) {} };
  sock.onmessage = function () {};
}
function onAudio(event) {
  const raw = event.data && event.data.pcm;
  if (!raw || typeof raw.length !== 'number') return;
  const pcm = raw instanceof Float32Array ? raw : new Float32Array(raw);
  sendBlock(pcm);
}
self.onmessage = function (event) {
  const port = event.ports && event.ports[0];
  if (port) {
    audioPort = port;
    audioPort.onmessage = onAudio;
    audioPort.start();
    return;
  }
  const data = event.data;
  if (!data || typeof data !== 'object') return;
  if (data.type === 'endpoint') {
    endpoint = { port: data.port, token: data.token };
    openSocket();
  } else if (data.type === 'tap') {
    tapId = data.tap | 0;
  } else if (data.type === 'stop') {
    stopped = true;
    if (reconnectTimer) clearTimeout(reconnectTimer);
    try {
      if (audioPort) {
        audioPort.postMessage({ stop: true });
        audioPort.close();
      }
    } catch (e) {}
    try { if (ws) ws.close(); } catch (e) {}
    self.close();
  }
};
setInterval(function () {
  if (stopped) return;
  postStats();
}, 1000);
`;

let audio: HTMLAudioElement | null = null;
let context: AudioContext | null = null;
let mediaSource: MediaElementAudioSourceNode | null = null;
let localGain: GainNode | null = null;
/** 交叉淡化用的混音入口：所有 deck 的 gain 先汇到这里，再统一进 EQ / 本地 gain。 */
let deckMix: GainNode | null = null;
/**
 * 分轨试听用的监听闸：平时 1（直通），试听时把 deck 混音这一路压到 0，
 * 只留分轨 buffer 出声（分轨接 stemMonitorBus，绕开这一闸）。
 */
let stemMonitorMute: GainNode | null = null;
interface DeckGraphNodes {
  source: MediaElementAudioSourceNode;
  /** 「交融」风格的低通/高通互补扫频：A 逐渐闷掉、B 逐渐变亮，两首频谱错开后叠在一起也不糊。 */
  lowpass: BiquadFilterNode;
  highpass: BiquadFilterNode;
  /** 「交融」风格的低频架（120 Hz）：在 75% 处做低频交接（A 的底鼓退出、B 的底鼓接管）。 */
  bass: BiquadFilterNode;
  /** 人声/伴奏分离用的低架/高架滤波 + 1.8 kHz 临场感峰：过渡时压低伴奏、抬高人中频。 */
  low: BiquadFilterNode;
  high: BiquadFilterNode;
  /** 1.8 kHz 临场感（峰形 EQ）：歌词衔接时抬高，让人声更靠前。 */
  presence: BiquadFilterNode;
  /** 单个 deck 的响度补偿（线性增益）：每首曲子独立对齐 LUFS，随 deck 切换各带各的补偿。 */
  trim: GainNode;
  match: GainNode;
  matchSource?: string;
  gain: GainNode;
  /** 元素取流支路：真实人声分离接管时降到 0，让分离音轨独占输出。 */
  mixGain: GainNode;
  /** 分离音轨汇入支路：stemsDeck 把 AudioBufferSourceNode 接到这里，与元素走同一条滤镜链。 */
  stemGain: GainNode;
}

/** 滤波器频率下限/上限（Hz）：exponentialRamp 不接受 0，20 Hz 以下对听感也没有意义。 */
const FILTER_FREQ_MIN = 20;
const FILTER_FREQ_MAX = 20000;
/** 「低频交接」用的低架滤波中心频率（Hz）。 */
const BASS_SHELF_FREQ = 120;
const deckNodes = new Map<HTMLAudioElement, DeckGraphNodes>();
/**
 * v2 链的插入记录：元素 → { 入口, 静音闸, 还原 }。
 * 有记录时 `attachDeckToGraph` 不能把 gain 直连 deckMix，否则会并联绕过 v2 分频/换手。
 */
const deckTaps = new WeakMap<HTMLAudioElement, {
  input: GainNode;
  gate: GainNode;
  output: AudioNode;
  restore: () => void;
}>();
let workletNode: AudioWorkletNode | null = null;
let processor: ScriptProcessorNode | null = null;
/**
 * 所有曾经接上图的取流节点。`workletNode` 只是「当前这一个」的指针，创建/拆除时序一乱
 * （await 模块加载期间 stop，再 start）就会有节点既不在指针上、也没被 disconnect，之后一直
 * 往宿主 postMessage —— 每多一个，宿主收到的 PCM 就多一倍，听感是歌曲混着沙沙的爆音。
 * 这里保留完整集合，拆除时一个不漏；新建前也先清空，保证任何时刻最多一个在跑。
 */
const tapNodes = new Set<AudioWorkletNode>();
const tapProcessors = new Set<ScriptProcessorNode>();
// 每个取流节点一个递增编号：宿主只接收「最新一个」的块，旧节点即使还活着也不会叠进去。
let tapSeq = 0;
let silentGain: GainNode | null = null;
let analyser: AnalyserNode | null = null;
let analyserSink: GainNode | null = null;
/**
 * 低频脉冲用的第二个 analyser：只服务「灯光跟着鼓点闪」这类效果。
 * 主 analyser 是 8 段宽带平均 + 0.76 平滑，读出来几乎是常量，闪不起来；
 * 这一路 fftSize 小、平滑低，专看 40~260Hz 的鼓点。
 */
let pulseAnalyser: AnalyserNode | null = null;
let pulseSink: GainNode | null = null;
let pulseBuffer: Uint8Array<ArrayBuffer> | null = null;
/** 输出侧静音探针：接在总闸之后，量的是「真正送出去的波形」（含所有增益/静音闸）。 */
let outputAnalyser: AnalyserNode | null = null;
let outputSink: GainNode | null = null;
let outputBuffer: Uint8Array<ArrayBuffer> | null = null;
let running = false;

/* ------------------------------------------------------------------ */
/* 原生音频输出：把最终混音推给宿主 WASAPI（OBS 可按 Zylux2.exe 选中）   */
/* ------------------------------------------------------------------ */

let nativeStarted = false;
let nativeNode: AudioWorkletNode | null = null;
let nativeSink: GainNode | null = null;
let nativeActive = false;
let nativeRouteKey = '';
let nativeBlockedKey = '';
let nativeSeq = 0;
let nativeTapSeq = 0;
let nativeTapId = 0;
let nativeModuleContext: AudioContext | null = null;
let nativeModuleLoading: Promise<boolean> | null = null;
let nativeHostReady = true;
let nativeWorker: Worker | null = null;
let nativeOnlineEndpoint: { port: number; token: string } | null = null;
interface NativeWorkerStats {
  tap: number;
  sent: number;
  dropped: number;
  queued: number;
  queuedFrames: number;
  connected: boolean;
  at: number;
}
let nativeLastStats: NativeWorkerStats | null = null;
let nativeRuntimeBlockedKey = '';

export interface NativeOutputHealth {
  active: boolean;
  worker: boolean;
  hasStats: boolean;
  tap: number;
  connected: boolean;
  sent: number;
  dropped: number;
  queued: number;
  queuedFrames: number;
  statsAgeMs: number;
  routeKey: string;
}

/** 原生输出健康快照：供播放器判断 Worker→宿主这条路是否还在真的送音频。 */
export function nativeOutputHealth(): NativeOutputHealth {
  const stats = nativeLastStats;
  return {
    active: nativeActive && nativeNode !== null,
    worker: nativeWorker !== null,
    hasStats: !!stats && stats.tap === nativeTapId,
    tap: nativeTapId,
    connected: stats?.connected === true,
    sent: stats?.sent ?? 0,
    dropped: stats?.dropped ?? 0,
    queued: stats?.queued ?? 0,
    queuedFrames: stats?.queuedFrames ?? 0,
    statsAgeMs: stats ? Math.max(0, performance.now() - stats.at) : 0,
    routeKey: nativeRouteKey,
  };
}

function notifyNativeFallback(reason: string): void {
  try {
    window.dispatchEvent(new CustomEvent('zilux:native-output-fallback', { detail: { reason } }));
  } catch {
    /* 事件派发失败不影响降级 */
  }
}

/**
 * 原生通道运行时故障（Worker 停送、WebSocket 断线、宿主渲染器失效）时的兜底：
 * 停掉原生路由并把最终混音接回 WebView2 的 destination，避免「界面在放但没声」。
 * 同一个设备/路由在本会话内不再自动重建；用户关开开关或切换输出设备会重试。
 */
export function fallbackToLocalAudioOutput(reason: string): boolean {
  if (!nativeActive && !nativeNode) return false;
  const key = nativeRouteKey;
  if (key) {
    nativeRuntimeBlockedKey = key;
    nativeBlockedKey = key;
  }
  console.warn('[audioTap] native output failed; switching to WebView2 output:', reason);
  teardownNativeRoute(true);
  notifyNativeFallback(reason);
  return true;
}

function encodeFloat32Base64(pcm: Float32Array): string {
  const bytes = new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  const chunk = 0x8000;
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += chunk) {
    const part = bytes.subarray(offset, Math.min(bytes.length, offset + chunk));
    binary += String.fromCharCode.apply(null, part as unknown as number[]);
  }
  return btoa(binary);
}

function sendNativeMessage(payload: Record<string, unknown>): void {
  if (!hostAvailable()) return;
  postMessage({ v: 1, type: 'nativeAudio', ...payload });
}

/* ------------------------------------------------------------------ */
/* 原生输出延迟回传：宿主实测缓冲深度，供歌词/展示时钟扣掉「已渲染未出声」 */
/* ------------------------------------------------------------------ */

/** 宿主上报的「环内排队 + 端点缓冲 + 声卡延迟」毫秒数（平滑后）；0 表示尚未测到。 */
let nativeHostDelayMs = 0;
/** 最近一次收到宿主延迟上报的 performance.now()。 */
let nativeHostDelayAt = 0;
let nativeLatencyTimer = 0;
/** 页面向宿主询问缓冲深度的间隔。 */
const NATIVE_LATENCY_POLL_MS = 200;
/** 这么久没收到新的宿主上报就认为延迟数据失效（旧宿主 / 链路异常），不做补偿。 */
const NATIVE_LATENCY_STALE_MS = 2000;
/** 宿主上报之外，页面侧 worklet 攒块（1024 帧平均半块 ≈ 11ms）与 Worker/WebSocket 投递的余量。 */
const NATIVE_TRANSPORT_COMPENSATION_MS = 12;
/** 补偿上限：异常宿主值也不能把展示时钟拖到暂停。 */
const NATIVE_MAX_LAG_MS = 2000;

/** 平滑宿主上报的延迟：+50ms 水位台阶与环计数的锯齿被抹平，跳变过大则直接吸附。 */
export function smoothNativeDelayMs(previous: number, next: number): number {
  const clamped = Math.max(0, Math.min(NATIVE_MAX_LAG_MS, Number.isFinite(next) ? next : 0));
  if (!(previous > 0) || Math.abs(clamped - previous) > 150) return clamped;
  return previous + (clamped - previous) * 0.35;
}

/**
 * 原生输出下「已渲染但还没听到」的估计延迟（毫秒）：宿主实测缓冲 + 页面侧攒块/投递余量；
 * 未激活、未测到或上报过期时为 0。纯计算便于测试。
 */
export function composeNativeOutputLagMs(
  active: boolean,
  hostDelayMs: number,
  reportedAt: number,
  now: number,
  transportMs = NATIVE_TRANSPORT_COMPENSATION_MS,
): number {
  if (!active) return 0;
  if (!Number.isFinite(hostDelayMs) || hostDelayMs <= 0) return 0;
  if (!Number.isFinite(now) || !Number.isFinite(reportedAt) || now - reportedAt > NATIVE_LATENCY_STALE_MS) return 0;
  return Math.min(NATIVE_MAX_LAG_MS, hostDelayMs + Math.max(0, transportMs));
}

/** 记一条宿主上报：只认当前路由（tap）的上报，平滑后记录时间。 */
function noteNativeHostDelay(tap: number, rawDelayMs: number): void {
  if (!nativeActive || !nativeNode || nativeTapId <= 0 || tap !== nativeTapId) return;
  if (typeof rawDelayMs !== 'number' || !Number.isFinite(rawDelayMs)) return;
  nativeHostDelayMs = smoothNativeDelayMs(nativeHostDelayMs, rawDelayMs);
  nativeHostDelayAt = performance.now();
}

function pollNativeLatency(tap: number): void {
  if (!nativeActive || nativeTapId !== tap) return;
  sendNativeMessage({ action: 'latency', tap });
}

function startNativeLatencyPolling(tap: number): void {
  stopNativeLatencyPolling();
  pollNativeLatency(tap);
  nativeLatencyTimer = window.setInterval(() => pollNativeLatency(tap), NATIVE_LATENCY_POLL_MS);
}

function stopNativeLatencyPolling(): void {
  if (nativeLatencyTimer) window.clearInterval(nativeLatencyTimer);
  nativeLatencyTimer = 0;
  nativeHostDelayMs = 0;
  nativeHostDelayAt = 0;
}

/** 原生输出激活且宿主已上报时，当前从页面渲染到真正出声的估计延迟（毫秒）；否则为 0。 */
export function nativeOutputLatencyMs(): number {
  return composeNativeOutputLagMs(
    nativeActive && nativeNode !== null,
    nativeHostDelayMs,
    nativeHostDelayAt,
    performance.now(),
  );
}

/** 跳转 / 切歌 / 恢复播放时清掉宿主端尚未播出的旧 PCM（没有原生输出时是空操作）。 */
export function flushNativeOutput(): void {
  if (!nativeActive || !nativeNode) return;
  sendNativeMessage({ action: 'flush' });
}

function teardownNativeRoute(sendReset: boolean): void {
  stopNativeLatencyPolling();
  const node = nativeNode;
  const sink = nativeSink;
  const ctx = context;
  const wasActive = nativeActive;
  const worker = nativeWorker;
  nativeWorker = null;
  if (worker) {
    try {
      worker.postMessage({ type: 'stop' });
    } catch {
      /* ignore */
    }
    try {
      worker.terminate();
    } catch {
      /* ignore */
    }
  }
  nativeNode = null;
  nativeSink = null;
  nativeActive = false;
  nativeRouteKey = '';
  nativeTapId = 0;
  nativeLastStats = null;
  if (node) {
    try {
      node.port.postMessage({ stop: true });
    } catch {
      /* 端口已关闭 */
    }
    try {
      node.port.onmessage = null;
    } catch {
      /* 已分离 */
    }
    try {
      node.disconnect();
    } catch {
      /* 已断开 */
    }
  }
  try {
    sink?.disconnect();
  } catch {
    /* 已断开 */
  }
  if (ctx && wasActive) {
    try {
      if (transitionOutput) transitionOutput.connect(ctx.destination);
    } catch {
      /* 已在 destination 上 */
    }
    try {
      if (stemOut) stemOut.connect(ctx.destination);
    } catch {
      /* 已在 destination 上 */
    }
  }
  if (sendReset) sendNativeMessage({ action: 'reset' });
}

function resolveNativeEndpoint(): { port: number; token: string } | null {
  if (nativeOnlineEndpoint) return nativeOnlineEndpoint;
  const info = (window as unknown as { __ziluxOnline?: { port?: unknown; token?: unknown } }).__ziluxOnline;
  if (info && Number(info.port) > 0 && typeof info.token === 'string' && info.token) {
    nativeOnlineEndpoint = { port: Number(info.port), token: info.token };
    return nativeOnlineEndpoint;
  }
  return null;
}

function attachMainNativeTransport(node: AudioWorkletNode, tapId: number): void {
  node.port.onmessage = (event: MessageEvent) => {
    if (node !== nativeNode) return;
    const raw = event.data?.pcm as Float32Array | undefined;
    if (!raw || typeof raw.length !== 'number' || raw.length < 2) return;
    const pcm = raw instanceof Float32Array ? raw : new Float32Array(raw);
    let data: string;
    try {
      data = encodeFloat32Base64(pcm);
    } catch {
      return;
    }
    sendNativeMessage({
      action: 'push',
      tap: tapId,
      frames: Math.floor(pcm.length / 2),
      data,
    });
  };
}

function attachWorkerNativeTransport(
  node: AudioWorkletNode,
  tapId: number,
  endpoint: { port: number; token: string } | null,
): boolean {
  if (typeof Worker !== 'function') return false;
  let url = '';
  let worker: Worker;
  try {
    url = URL.createObjectURL(new Blob([NATIVE_WORKER_SOURCE], { type: 'application/javascript' }));
    worker = new Worker(url);
  } catch (error) {
    console.warn('[audioTap] native output worker unavailable; keeping main-thread bridge', error);
    return false;
  } finally {
    if (url) URL.revokeObjectURL(url);
  }
  worker.onmessage = (event: MessageEvent) => {
    if (worker !== nativeWorker) return;
    const data = event.data as { event?: string; detail?: unknown } | null;
    if (!data || typeof data !== 'object') return;
    if (data.event === 'stats') {
      const raw = data.detail as Partial<NativeWorkerStats> | null;
      if (!raw || typeof raw !== 'object') return;
      nativeLastStats = {
        tap: Number(raw.tap) | 0,
        sent: Math.max(0, Number(raw.sent) | 0),
        dropped: Math.max(0, Number(raw.dropped) | 0),
        queued: Math.max(0, Number(raw.queued) | 0),
        queuedFrames: Math.max(0, Number(raw.queuedFrames) | 0),
        connected: raw.connected === true,
        at: performance.now(),
      };
      try {
        (window as unknown as { __ziluxNativeStats?: unknown }).__ziluxNativeStats = data.detail;
      } catch {
        /* ignore */
      }
    } else if (data.event === 'close') {
      nativeLastStats = {
        tap: nativeTapId,
        sent: nativeLastStats?.sent ?? 0,
        dropped: nativeLastStats?.dropped ?? 0,
        queued: 0,
        queuedFrames: 0,
        connected: false,
        at: performance.now(),
      };
    } else if (data.event === 'open') {
      nativeLastStats = {
        tap: nativeTapId,
        sent: nativeLastStats?.sent ?? 0,
        dropped: nativeLastStats?.dropped ?? 0,
        queued: 0,
        queuedFrames: 0,
        connected: true,
        at: performance.now(),
      };
    }
  };
  worker.onerror = (event) => {
    console.warn('[audioTap] native output worker error', event.message || '');
  };
  try {
    if (endpoint) {
      worker.postMessage({ type: 'endpoint', port: endpoint.port, token: endpoint.token });
    }
    worker.postMessage({ type: 'tap', tap: tapId });
    // 把 Worklet 的端口直接转移给 Worker：PCM 从此不再经过主线程。
    worker.postMessage(node.port, [node.port]);
  } catch (error) {
    console.warn('[audioTap] native output worker setup failed; keeping main-thread bridge', error);
    try {
      worker.terminate();
    } catch {
      /* ignore */
    }
    return false;
  }
  nativeWorker = worker;
  return true;
}

async function ensureNativeModule(ctx: AudioContext): Promise<boolean> {
  if (nativeModuleContext === ctx) return true;
  if (typeof ctx.audioWorklet?.addModule !== 'function') return false;
  if (nativeModuleLoading) {
    await nativeModuleLoading;
    if (nativeModuleContext === ctx) return true;
  }
  nativeModuleLoading = (async () => {
    let url = '';
    try {
      url = URL.createObjectURL(new Blob([NATIVE_WORKLET_SOURCE], { type: 'application/javascript' }));
      await ctx.audioWorklet.addModule(url);
      nativeModuleContext = ctx;
      return true;
    } catch (error) {
      console.warn('[audioTap] native AudioWorklet module unavailable', error);
      return false;
    } finally {
      if (url) URL.revokeObjectURL(url);
      nativeModuleLoading = null;
    }
  })();
  return nativeModuleLoading;
}

/**
 * 根据已应用的输出状态建立/拆除原生输出。
 * state.native=true 且宿主可用时：最终混音（transitionOutput + 分轨试听 stemOut）改接到
 * zilux-native-out 节点；Chromium 的 destination 只保留零增益分析探针，不再出声。
 */
async function syncNativeOutput(state: AppAudioOutputState): Promise<void> {
  const seq = ++nativeSeq;
  if (!state.native) {
    const wasActive = nativeActive || nativeNode !== null || nativeHostReady === false;
    teardownNativeRoute(wasActive);
    nativeHostReady = true;
    nativeBlockedKey = '';
    nativeRuntimeBlockedKey = '';
    return;
  }
  if (!hostAvailable()) return;
  const key = `${state.sinkId}|${state.deviceLabel}|${state.revision}`;
  if (nativeActive && nativeRouteKey === key && nativeNode) return;
  if (nativeRuntimeBlockedKey === key) return;
  if (nativeBlockedKey === key) return;
  if (!nativeHostReady) return;

  const ctx = ensureAppAudioGraph();
  if (!ctx || !transitionOutput) return;
  let ok = false;
  try {
    ok = await ensureNativeModule(ctx);
  } catch {
    ok = false;
  }
  if (seq !== nativeSeq) return;
  const latest = appliedAppAudioOutput();
  if (!latest.native || `${latest.sinkId}|${latest.deviceLabel}|${latest.revision}` !== key) return;
  if (!ok) {
    nativeBlockedKey = key;
    console.warn('[audioTap] native output unavailable in this browser; keeping WebView2 output');
    return;
  }
  if (context !== ctx) return;

  teardownNativeRoute(true);
  try {
    const node = new AudioWorkletNode(ctx, 'zilux-native-out', {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [2],
      channelCount: 2,
      channelCountMode: 'explicit',
      channelInterpretation: 'speakers',
    });
    const sink = ctx.createGain();
    sink.gain.value = 0;
    node.connect(sink);
    sink.connect(ctx.destination);
    node.port.postMessage({ block: NATIVE_BLOCK_FRAMES });
    const tapId = ++nativeTapSeq;
    const endpoint = resolveNativeEndpoint();
    // 即使此刻 online 端点还没到（页面刚启动时状态消息可能稍后才重放），也先走 Worker：
    // 端点到达后由 initNativeAudioOutput 的 online 分支补发给 Worker 建立 WebSocket。
    const bridgedByWorker = attachWorkerNativeTransport(node, tapId, endpoint);
    if (!bridgedByWorker) attachMainNativeTransport(node, tapId);
    // 先把输出从 Chromium destination 转到原生节点，再通知宿主建立渲染器（消息按顺序到达，
    // 第一块 PCM 要等 1024 帧之后才来，config 一定先被处理）。
    try {
      transitionOutput.connect(node);
      transitionOutput.disconnect(ctx.destination);
    } catch {
      /* disconnect(destination) 在不支持定向断开的旧内核上退化为保留原输出 */
    }
    if (stemOut) {
      try {
        stemOut.connect(node);
        stemOut.disconnect(ctx.destination);
      } catch {
        /* ignore */
      }
    }
    nativeNode = node;
    nativeSink = sink;
    nativeActive = true;
    nativeRouteKey = key;
    nativeTapId = tapId;
    sendNativeMessage({
      action: 'config',
      tap: tapId,
      rate: ctx.sampleRate,
      channels: 2,
      device: state.sinkId ? state.deviceLabel : '',
    });
    startNativeLatencyPolling(tapId);
  } catch (error) {
    console.warn('[audioTap] native output node failed; keeping WebView2 output', error);
    nativeBlockedKey = key;
    teardownNativeRoute(true);
  }
}

/**
 * 启动：监听宿主对原生输出的配置结果，并按已应用的输出设置自动建立 / 切换 / 拆除原生通道。
 * 必须在 initAppAudioOutput() 之后调用。
 */
export function initNativeAudioOutput(): void {
  if (nativeStarted) return;
  nativeStarted = true;
  if (hostAvailable()) {
    host.onMessage((message) => {
      if (message.type === 'host' && message.event === 'online') {
        const info = (message.payload ?? {}) as { port?: unknown; token?: unknown };
        if (Number(info.port) > 0 && typeof info.token === 'string' && info.token) {
          nativeOnlineEndpoint = { port: Number(info.port), token: info.token };
          try {
            nativeWorker?.postMessage({
              type: 'endpoint',
              port: nativeOnlineEndpoint.port,
              token: nativeOnlineEndpoint.token,
            });
          } catch {
            /* ignore */
          }
        }
        return;
      }
      if (message.type !== 'host' || message.event !== 'nativeAudio') return;
      const payload = (message.payload ?? {}) as {
        ok?: boolean;
        error?: string;
        tap?: number;
        action?: string;
        delayMs?: number;
      };
      if (payload.action === 'latency') {
        // 宿主实测的原生缓冲深度：记下来供 nativeOutputLatencyMs() 从歌词/展示时钟里扣掉。
        noteNativeHostDelay(typeof payload.tap === 'number' ? payload.tap : -1, payload.delayMs ?? Number.NaN);
        return;
      }
      if (payload.action === 'deviceChanged') {
        // 宿主发现 Windows 默认播放设备变化：跟随系统时强制重建原生输出到新端点。
        if (!currentAppSinkId()) void applyAppAudioOutput({ force: true });
        return;
      }
      if (payload.ok === true) {
        nativeHostReady = true;
        return;
      }
      if (payload.ok === false) {
        if (typeof payload.tap === 'number' && payload.tap >= 0 && payload.tap !== nativeTapId) return;
        console.warn('[audioTap] host native output failed', payload.error ?? '');
        const failedKey = nativeRouteKey;
        nativeHostReady = false;
        if (failedKey) {
          nativeBlockedKey = failedKey;
          nativeRuntimeBlockedKey = failedKey;
        }
        teardownNativeRoute(false);
        notifyNativeFallback(payload.error || 'host-renderer-failed');
      }
    });
  }
  onAppliedAppAudioOutput((state) => {
    void syncNativeOutput(state);
  });
}

/**
 * 取流时是否静音本地输出。默认 true（本软件音频就是被投送的那一路，本机不该再响一遍）；
 * 音源切到「整台电脑」时由调用方关掉 —— 此时页面声音必须进系统混音，宿主管的是扬声器端点静音。
 */
let muteWhenCast = true;

/** 切换「取流时是否静音本地输出」，立即作用到当前的 gain。 */
export function setTapCastSilence(mute: boolean): void {
  if (muteWhenCast === mute) return;
  muteWhenCast = mute;
  applyLocalGain(true);
}
let pendingStart = false;
/** 播放器音量（0~1），取流期间本地 gain 恒为 0，停止取流后回落到这个值。 */
let localVolume = 1;

/** 10 段均衡器中心频率（Hz），与设置里的 eqGains 顺序一致。 */
const EQ_FREQS = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000] as const;
const EQ_Q = 1.1;
const EQ_GAIN_LIMIT = 12;

let eqFilters: BiquadFilterNode[] = [];
let eqEnabled = false;
let eqGains: number[] = EQ_FREQS.map(() => 0);

// 人声保留淡出：暂停时压低低频/高频，让中频人声多留一会儿。
let vocalLow: BiquadFilterNode | null = null;
let vocalHigh: BiquadFilterNode | null = null;
let loudnessGain: GainNode | null = null;
let nightCompressor: DynamicsCompressorNode | null = null;
/** 母线真峰值限幅：threshold −1.5 dBFS、ratio 20、attack 1 ms、release 100 ms。 */
let masterLimiter: DynamicsCompressorNode | null = null;
let transitionOutput: GainNode | null = null;
/** 辅助发声入口（节拍器等非播放器音源）：汇入母局限幅，再跟主混音一起走本地/原生输出。 */
let auxInput: GainNode | null = null;

// 压缩器会自动补偿电平，阈值并非峰值上限。只在六轨叠加期间留出额外的本地输出余量。
export function setSixTrackHeadroom(active: boolean): void {
  if (!transitionOutput) return;
  rampGain(transitionOutput.gain, active ? 10 ** (-1.2 / 20) : 1, active ? 180 : 450,
    transitionOutput.context.currentTime);
}
/**
 * 投送取流专用的旁路限幅与汇点：EQ 最多 +12 dB，直接取 nightCompressor 的样点会超过 0 dBFS，
 * 转 int16 时被硬削 → 接收端听到的就是「爆音」。这里与母线同参限幅，且刻意放在本地音量与
 * 母闸之前：接收端自己有音量，测听分轨把母闸压到 0 时也不该把投送一起静音。
 */
let airplayLimiter: DynamicsCompressorNode | null = null;
let airplayBus: GainNode | null = null;
/** 0=正常，1=最大程度压低伴奏；由 player.ts 在淡出时推动。 */
let vocalFadeAmount = 0;
/** 低频/高频最大衰减量（dB），只压伴奏不碰中频人声。 */
const VOCAL_FADE_MAX_DB = 36;

/** 记录播放器元素；<audio> 只创建一次，MediaElementAudioSourceNode 也只能建一次。 */
export function attachAudioTap(element: HTMLAudioElement): void {
  const previous = audio;
  audio = element;
  // 接收端缓冲里的旧音频必须靠 FLUSH 清掉；绑定是幂等的，换 deck 也不会重复监听。
  bindAirplayMediaFlush(element);
  localVolume = Number.isFinite(element.volume) ? element.volume : 1;
  // 图已建立（EQ / 人声保留淡出 / 歌词页分析器已启用）时，新上场的 deck 也要接回图里：
  // 一是音量继续由本地 gain 接管，二是歌词页的频谱分析器能持续拿到声音。
  if (deckMix) {
    attachDeckToGraph(element);
    if (previous && previous !== element) setDeckGraphGain(previous, 0);
  }
}

/** 取流图是否已建立（建立后 @audio 的输出改走 Web Audio，音量由本地 gain 接管）。 */
export function audioTapGraphActive(): boolean {
  return mediaSource !== null;
}

/**
 * 确保播放器的本地音频图已建立，并返回共享 AudioContext。
 * 麦克风混音从这里取本软件的音乐（不采集系统里其它应用的声音）。
 */
export function ensureAppAudioGraph(): AudioContext | null {
  const ctx = ensureContext();
  if (!ctx) return null;
  if (!buildLocalGraph(ctx)) return null;
  return ctx;
}

/** 音乐混音取流点：EQ / 响度处理之后、本地音量之前；调用方只 connect，不要 disconnect。 */
export function appMusicOutputNode(): AudioNode | null {
  return nightCompressor;
}

/** 辅助音源输出口：与主混音共用限幅与本地/原生路由，但不受 deck 音量与分轨监听闸影响。 */
export function appAuxOutputNode(): AudioNode | null {
  return auxInput;
}

/**
 * 把共享 AudioContext 从挂起里拉回来。
 * 后台（窗口不可见）时 Chromium 可能把上下文挂起，表现为「在放但没声音」；
 * 这里只做 resume，不建图、不改任何增益，所以随便调都安全。
 */
export function resumeAudioContext(): void {
  if (!context) return;
  if (context.state === 'running') return;
  try {
    void context.resume();
  } catch {
    // 没有用户手势时 resume 可能被搁置，回到前台会再调一次。
  }
}

/**
 * 输出路由复位：设备切换 / 系统休眠唤醒之后，Web Audio 有时仍自报 running，
 * 却不再往（新的）默认设备送样本——听感就是「在放但没声音」。
 * 挂起再拉起会让 Chromium 重新打开输出流，代价是一小段静音，所以只在自愈流程里调。
 */
export function kickAudioContext(): void {
  if (!context) return;
  void context
    .suspend()
    .then(() => context?.resume())
    .catch(() => undefined);
}

/** 诊断：当前本地播放图状态（麦克风混音排查用）。 */
export function audioTapState(): { running: boolean; localVolume: number; localGain: number; context: string } {
  return {
    running,
    localVolume,
    localGain: localGain?.gain.value ?? -1,
    context: context?.state ?? 'none',
  };
}

/**
 * 单个 deck 的图内链路：源 → 低通 → 高通 → 低频架 → 低架（伴奏）→ 高架（伴奏）→ 临场感 → deck gain。
 * 低通/高通/低频架平时直通（20 kHz / 20 Hz / 0 dB），只在「交融」风格过渡期间做互补扫频与低频交接；
 * 搁架滤波平时 0 dB（直通），只在交叉淡化期间用来做人声/伴奏分离。
 */
function buildDeckChain(
  ctx: AudioContext,
  source: AudioNode,
): {
  chain: {
    lowpass: BiquadFilterNode;
    highpass: BiquadFilterNode;
    bass: BiquadFilterNode;
    low: BiquadFilterNode;
    high: BiquadFilterNode;
    presence: BiquadFilterNode;
    trim: GainNode;
    match: GainNode;
    gain: GainNode;
    mixGain: GainNode;
    stemGain: GainNode;
  };
} | null {
  try {
    const lowpass = ctx.createBiquadFilter();
    lowpass.type = 'lowpass';
    lowpass.frequency.value = FILTER_FREQ_MAX;
    lowpass.Q.value = 0.7071;
    const highpass = ctx.createBiquadFilter();
    highpass.type = 'highpass';
    highpass.frequency.value = FILTER_FREQ_MIN;
    highpass.Q.value = 0.7071;
    const bass = ctx.createBiquadFilter();
    bass.type = 'lowshelf';
    bass.frequency.value = BASS_SHELF_FREQ;
    bass.gain.value = 0;
    const low = ctx.createBiquadFilter();
    low.type = 'lowshelf';
    low.frequency.value = 180;
    low.gain.value = 0;
    const high = ctx.createBiquadFilter();
    high.type = 'highshelf';
    high.frequency.value = 4200;
    high.gain.value = 0;
    const presence = ctx.createBiquadFilter();
    presence.type = 'peaking';
    presence.frequency.value = 1800;
    presence.Q.value = 0.9;
    presence.gain.value = 0;
    const trim = ctx.createGain();
    trim.gain.value = 1;
    const match = ctx.createGain();
    match.gain.value = 1;
    const gain = ctx.createGain();
    gain.gain.value = 1;
    // 元素与分离音轨在滤镜链前汇合：mixGain 静音元素、stemGain 放行分离音轨，
    // 两条支路共用同一套滤镜/响度补偿，切换时不会绕过 EQ。
    const mixGain = ctx.createGain();
    mixGain.gain.value = 1;
    const stemGain = ctx.createGain();
    stemGain.gain.value = 1;
    source.connect(mixGain);
    mixGain.connect(lowpass);
    stemGain.connect(lowpass);
    lowpass.connect(highpass);
    highpass.connect(bass);
    bass.connect(low);
    low.connect(high);
    high.connect(presence);
    presence.connect(trim);
    trim.connect(match);
    match.connect(gain);
    return { chain: { lowpass, highpass, bass, low, high, presence, trim, match, gain, mixGain, stemGain } };
  } catch (err) {
    console.warn('[audioTap] buildDeckChain failed', err);
    return null;
  }
}

/** 过渡期间允许把伴奏压低的幅度（dB）。超过这个值听起来会像电话音。 */
const DECK_TILT_LIMIT_DB = 12;
/** 独听链用两级同频 Butterworth（Q=0.7071）串接 = 24 dB/oct，区间外压得更干净。 */

/** 设置 deck 的伴奏衰减（负值 = 压低低频/高频，中频人声保留）；未接入图时静默忽略。 */
export function setDeckGraphTilt(element: HTMLAudioElement, lowDb: number, highDb: number): void {
  const node = deckNodes.get(element);
  if (!node) return;
  const clampDb = (value: number): number =>
    Number.isFinite(value) ? Math.max(-DECK_TILT_LIMIT_DB, Math.min(DECK_TILT_LIMIT_DB, value)) : 0;
  try {
    node.low.gain.value = clampDb(lowDb);
    node.high.gain.value = clampDb(highDb);
  } catch {
    /* 忽略 */
  }
}

/**
 * 歌词衔接专用「人声聚焦」：amount=1 时低频压 15 dB、高频压 11 dB，并把 1.8 kHz 临场感
 * 抬高 4.5 dB（≈ 只剩中频人声）；amount=0 恢复直通。比普通 tilt（±12 dB 上限）更狠，
 * 只用在歌词衔接的 B 声部，并随着淡化慢慢打开。
 */
export function setDeckGraphVocalFocus(element: HTMLAudioElement, amount: number): void {
  const node = deckNodes.get(element);
  if (!node) return;
  const a = Number.isFinite(amount) ? Math.max(0, Math.min(1, amount)) : 0;
  try {
    node.low.gain.value = -15 * a;
    node.high.gain.value = -11 * a;
    node.presence.gain.value = 4.5 * a;
  } catch {
    /* 忽略 */
  }
}

/**
 * 把一个 deck（<audio>）接进本地 Web Audio 图：源 → 该 deck 的 gain → 混音入口（EQ 前）。
 * 图不存在时会先建图（等价于 ensureEqualizerGraph 的效果）。返回 false 表示图建不起来。
 * 注意：同一个 <audio> 元素只能 createMediaElementSource 一次，所以源节点按元素缓存复用。
 */
export function attachDeckToGraph(element: HTMLAudioElement): boolean {
  const ctx = ensureContext();
  if (!ctx || !buildLocalGraph(ctx)) return false;
  if (!deckMix) return false;
  const existing = deckNodes.get(element);
  if (existing) {
    // v2 链在场时不能把 gain 直接接回 deckMix：那会绕过分频/换手，等于两路并联。
    if (!deckTaps.has(element)) {
      try {
        existing.gain.connect(deckMix);
      } catch {
        /* 已连接时忽略 */
      }
    }
    element.volume = stemMonitorActive ? 0 : 1;
    return true;
  }
  try {
    const source = ctx.createMediaElementSource(element);
    const built = buildDeckChain(ctx, source);
    if (!built) return false;
    built.chain.gain.connect(deckMix);
    element.volume = stemMonitorActive ? 0 : 1;
    deckNodes.set(element, { source, ...built.chain });
    return true;
  } catch (err) {
    console.warn('[audioTap] attachDeckToGraph failed', err);
    return false;
  }
}

/**
 * 进阶混音 v2 的插入点：把 deck 的 gain 从 deckMix 上摘下来，交给调用方串一条专用链。
 *
 * 标准路径完全不碰这里 —— 只有 `readMixTransitionMode() === 'automixV2'` 时
 * `crossfadeDeck` 才会调它，所以「两种独立过渡」在节点图层面就是两条互斥的链路。
 *
 * 返回的 `output` 就是 deckMix：调用方把自己链路的末端接上去，听感才和标准路径同一条
 * 母线（共用 EQ / 响度 / 分析）。`restore()` 幂等，负责断开自己的链路并把 gain 接回
 * deckMix；即使过渡中途崩掉，只要走到收尾就能恢复原样。
 */
export function attachDeckAutomixTap(
  element: HTMLAudioElement,
): { input: GainNode; gate: GainNode; output: AudioNode; restore: () => void } | null {
  const node = deckNodes.get(element);
  if (!node || !deckMix) return null;
  const existing = deckTaps.get(element);
  if (existing) {
    // 复用的前提是「这条 tap 还挂在当前这张图上」。`teardownTapNodes` 会重建 deckMix，
    // 但不清 deckTaps；此时旧 tap 的出口指向已经不在图里的旧 deckMix，
    // 直接复用会让整段过渡没有声音（外观上进度在走、耳朵里是静音）。
    const sameContext = existing.input.context === node.gain.context;
    const sameOutput = existing.output === deckMix;
    if (sameContext && sameOutput) {
      return { input: existing.input, gate: existing.gate, output: deckMix, restore: existing.restore };
    }
    // 旧链还给常规路径（restore 会按当前 deckMix 重新接），再从头建一条。
    existing.restore();
  }
  const ctx = node.gain.context as AudioContext;
  // gate：元素自己的门。结构桥接时把元素压到 0、让 buffer 接管这段尾奏；
  // buffer 接在 input 上，所以不受 gate 影响。
  const gate = ctx.createGain();
  gate.gain.value = 1;
  const input = ctx.createGain();
  input.gain.value = 1;
  try {
    node.gain.disconnect();
    node.gain.connect(gate);
    gate.connect(input);
  } catch (err) {
    console.warn('[audioTap] attachDeckAutomixTap failed', err);
    return null;
  }
  let restored = false;
  const restore = (): void => {
    if (restored) return;
    restored = true;
    deckTaps.delete(element);
    try {
      gate.disconnect();
    } catch {
      /* 忽略 */
    }
    try {
      input.disconnect();
    } catch {
      /* 忽略 */
    }
    try {
      node.gain.disconnect();
    } catch {
      /* 忽略 */
    }
    try {
      if (deckMix) node.gain.connect(deckMix);
    } catch {
      /* 忽略 */
    }
  };
  deckTaps.set(element, { input, gate, output: deckMix, restore });
  return { input, gate, output: deckMix, restore };
}

/** 某个 deck 是否已经接在 Web Audio 图里（交叉淡化据此决定走图内增益还是元素音量）。 */
export function deckGraphConnected(element: HTMLAudioElement): boolean {
  return deckNodes.has(element);
}

/** 设置 deck 在图里的增益（0~1）；未接入图时静默忽略。rampMs>0 时线性过渡。 */
export function setDeckGraphGain(element: HTMLAudioElement, value: number, rampMs = 0): void {
  const node = deckNodes.get(element);
  if (!node) return;
  const target = Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0;
  const param = node.gain.gain;
  try {
    const now = node.gain.context.currentTime;
    param.cancelScheduledValues(now);
    if (rampMs > 0) {
      param.setValueAtTime(param.value, now);
      param.linearRampToValueAtTime(target, now + rampMs / 1000);
    } else {
      param.setValueAtTime(target, now);
    }
  } catch {
    /* 忽略 */
  }
}

/** 分离音轨汇入点：stemsDeck 把 AudioBufferSourceNode 连到这里；图未建立时返回 null。 */
export function deckStemInput(element: HTMLAudioElement): GainNode | null {
  return deckNodes.get(element)?.stemGain ?? null;
}

/** deck 的 AudioContext 时钟（用于把分离音轨排到与元素同一时间轴上）。 */
export function deckContextTime(element: HTMLAudioElement): number | null {
  const node = deckNodes.get(element);
  return node ? node.gain.context.currentTime : null;
}

/** deck 所在的 AudioContext（分离音轨解码/排程用）；未接入图时返回 null。 */
export function deckAudioContext(element: HTMLAudioElement): AudioContext | null {
  const node = deckNodes.get(element);
  return node ? (node.gain.context as AudioContext) : null;
}

/**
 * 本地音频图的共享 AudioContext（分轨监听用）。与 deck 无关，只要图建起来就可用，
 * 这样浮层在「还没开始过渡」时也能试听四轨。
 */
export function stemMonitorContext(): AudioContext | null {
  if (context) return context;
  const ensured = ensureAppAudioGraph();
  return ensured ?? null;
}

function rampGain(param: AudioParam, target: number, rampMs: number, now: number): void {
  try {
    param.cancelScheduledValues(now);
    if (rampMs > 0) {
      param.setValueAtTime(param.value, now);
      param.linearRampToValueAtTime(target, now + rampMs / 1000);
    } else {
      param.value = target;
    }
  } catch {
    /* 忽略 */
  }
}

/**
 * 真实人声分离接管时把元素支路静音（mixGain→0），分离结束后再交还（→1）。
 * 静音期间元素仍在走播放时间轴，时间不会漂移。
 */
export function setDeckMixGain(element: HTMLAudioElement, value: number, rampMs = 0, startAt = 0): void {
  const node = deckNodes.get(element);
  if (!node) return;
  const target = Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0;
  rampGain(node.mixGain.gain, target, rampMs, Math.max(startAt, node.gain.context.currentTime));
}

/** 设置分离音轨支路增益（0~1），用于淡入淡出两轨的交接。 */
export function setDeckStemGain(element: HTMLAudioElement, value: number, rampMs = 0, startAt = 0): void {
  const node = deckNodes.get(element);
  if (!node) return;
  const target = Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0;
  rampGain(node.stemGain.gain, target, rampMs, Math.max(startAt, node.gain.context.currentTime));
}

/**
 * 设置单个 deck 的响度补偿（dB，线性折算后写进图里的 trim 节点）。
 * 每首曲子各带各的补偿，过渡期间两个 deck 分别对齐自己的目标响度，切歌时不会因为
 * 「全局增益换值 + 过渡 trim 同时消失」而出现音量台阶。
 */export function setDeckTrimGain(element: HTMLAudioElement, db: number): void {
  const node = deckNodes.get(element);
  if (!node) return;
  if (node.matchSource !== element.src) {
    node.matchSource = element.src;
    node.match.gain.cancelScheduledValues(context?.currentTime ?? 0);
    node.match.gain.setValueAtTime(1, context?.currentTime ?? 0);
  }
  const clamped = Number.isFinite(db) ? Math.max(-18, Math.min(12, db)) : 0;
  const target = Math.pow(10, clamped / 20);
  try {
    node.trim.gain.cancelScheduledValues(context ? context.currentTime : 0);
    node.trim.gain.setTargetAtTime(target, context ? context.currentTime : 0, 0.08);
  } catch {
    try {
      node.trim.gain.value = target;
    } catch {
      /* 忽略 */
    }
  }
}

/** Separate from track normalization: hold the regional correction across the transition,
 * then return to neutral over four seconds. Deck commit must not cancel this envelope. */
export function scheduleDeckMatch(
  element: HTMLAudioElement,
  clock: number,
  db: number,
  fadeMs: number,
  options?: { hold?: boolean; holdSec?: number; maxDb?: number },
): void {
  const node = deckNodes.get(element);
  if (!node) return;
  const maxDb = Number.isFinite(options?.maxDb) ? Math.max(0, Number(options?.maxDb)) : 3;
  const gain = 10 ** (Math.max(-maxDb, Math.min(maxDb, Number.isFinite(db) ? db : 0)) / 20);
  const param = node.match.gain;
  param.cancelScheduledValues(clock);
  param.setValueAtTime(gain, clock);
  param.setValueAtTime(gain, clock + fadeMs / 1000);
  // 临时补偿必须在过渡后放掉：长期响度由每轨 trim 负责。
  // 但直接 4 秒放开会让 B 在交接后突然跳响，所以 v2 用更长的衰减窗（holdSec）。
  // hold = true 表示整首保持（不再使用：会把 B 永久抬 2–6 dB，听感就是「被放大过」）。
  if (!options?.hold) {
    const decay = Number.isFinite(options?.holdSec) ? Math.max(1, Number(options?.holdSec)) : 4;
    param.exponentialRampToValueAtTime(1, clock + fadeMs / 1000 + decay);
  }
}

/**
 * 应用混音浮层的削减设置（三组）。
 *
 * 只削减不提升：诊断工具一旦能提升，就会把问题频段「填平」，反而听不出原貌。
 * 图还没建时先存参数，等 `ensureTapGraph` 建好链后再补一次（见 `applyHudEqGains` 调用处）。
 */
/**
 * 应用混音浮层的区间设置（三组）。
 *
 * 入参是**区间**（lowHz/highHz + gainDb + solo），这里换算成单只 peaking 的（中心, Q），
 * 再把 solo 的槽位交给独听链（HP 级联 + LP 级联）。图还没建时先存参数，
 * 等 `ensureTapGraph` 建好链后再补一次（建图末尾会调 `applyHudEqToNodes`）。
 */
/**
 * 分轨监听的接入点：分轨 buffer 接这里。
 *
 * 它连的是 `stemOut → destination`，**不经过** `masterGate`。
 * 这样「分轨试听」可以把整机输出掐掉、只留分轨这一路。
 */
export function stemMonitorBus(): AudioNode | null {
  return stemOut;
}

/**
 * 掐掉 deck 混音那一路（只留分轨）。`on=true` 时元素本身还在放，但听不到；
 * 关掉时立刻恢复。用在「分轨试听」的 A/B 对照上，不做淡入淡出（诊断用途）。
 */
let stemMonitorActive = false;
/**
 * 应用总输出的最后一道闸（`localGain → masterGate → destination`）。
 * 分轨试听时压到 0：软件**任何**经过音频图的声音都消失，不只是 deck。
 */
let masterGate: GainNode | null = null;
/**
 * 分轨专用输出（`stemOut → destination`，不经过 masterGate，也不经过音量/限幅）。
 * 只有分轨试听开着时它才是 1，其余时刻恒 0。
 */
let stemOut: GainNode | null = null;
/** 静音前各元素的元素级音量，恢复时按原值放回。 */
const stemMuteVolumes = new Map<HTMLAudioElement, { volume: number; muted: boolean }>();

/**
 * 分轨试听的监听闸。
 *
 * 两道保险，缺一不可：
 * 1. `stemMonitorMute`（图内闸）挡住 deck 混音这一路；
 * 2. **元素级** `volume = 0`。元素音量在 Chrome 里作用在 `MediaElementSource` 之前，
 *    所以它连「图外漏音」也能堵死 —— 只靠图内闸时，任何并联/重建路径都会让原音漏出来，
 *    表现就是「开了分轨试听，原唱还在」。
 */
export function setStemMonitor(on: boolean): void {
  stemMonitorActive = on;
  for (const node of [stemMonitorMute, masterGate, stemOut]) {
    if (!node) continue;
    const ctx = node.context;
    const target = node === stemOut ? (on ? 1 : 0) : on ? 0 : 1;
    try {
      node.gain.setTargetAtTime(target, ctx.currentTime, 0.008);
    } catch {
      node.gain.value = target;
    }
  }
  // 关键：不能只认 `deckNodes`。
  // 普通播放（没进 graphMode / 没做过过渡）时元素根本没接进音频图，
  // 它直接由浏览器播放到扬声器 —— 那时 `deckNodes` 是空的、`stemMonitorMute` 也不存在，
  // 只按 deckNodes 遍历等于什么都没做，原唱当然还在响。
  // 所以这里把「图里的元素」和「页面上所有 <audio>」并集全部压到 0。
  for (const element of collectMediaElements()) {
    if (on) {
      if (!stemMuteVolumes.has(element)) {
        stemMuteVolumes.set(element, { volume: element.volume, muted: element.muted });
      }
      element.volume = 0;
      element.muted = true;
    } else {
      const saved = stemMuteVolumes.get(element);
      if (saved) {
        element.volume = saved.volume;
        element.muted = saved.muted;
      } else if (deckNodes.has(element)) {
        // 试听期间才接进图里的 deck：`attachDeckToGraph` 按 `stemMonitorActive` 把元素音量
        // 压成 0，却没有进 `stemMuteVolumes`。以前这里 `saved` 为空就跳过，于是退出试听后
        // 这一路永久停在 0 音量 —— 表现是「听完分轨回来，切歌/过渡里有一边没声音」。
        element.volume = 1;
        element.muted = false;
      }
      stemMuteVolumes.delete(element);
    }
  }

  // 退出试听时还要把「已经不在页面上」的残留登记清掉：元素被换掉/移除后
  // `collectMediaElements()` 再也扫不到它，登记会一直攥着这个元素（强引用）
  // 并让它的 volume 永久停在 0 —— 下次被复用就是「有一边没声音」。
  if (!on) {
    for (const [element, saved] of [...stemMuteVolumes.entries()]) {
      element.volume = saved.volume;
      element.muted = saved.muted;
      stemMuteVolumes.delete(element);
    }
  }
}

/** 页面上正在出声/可能出声的所有媒体元素（音频图里的 + DOM 里的）。 */
function collectMediaElements(): HTMLAudioElement[] {
  const seen = new Set<HTMLAudioElement>();
  for (const element of deckNodes.keys()) seen.add(element);
  try {
    for (const node of document.querySelectorAll('audio')) seen.add(node as HTMLAudioElement);
    for (const node of document.querySelectorAll('video')) seen.add(node as unknown as HTMLAudioElement);
  } catch {
    /* document 不可用时只认 deckNodes */
  }
  return [...seen];
}

/** 分轨监听闸是否真的处于「静音原音」状态（浮层用来核对）。 */
export function stemMonitorState(): {
  active: boolean;
  gain: number;
  master: number;
  stemOut: number;
  mutedElements: number;
} {
  return {
    active: stemMonitorActive,
    gain: stemMonitorMute ? Math.round(stemMonitorMute.gain.value * 1000) / 1000 : -1,
    master: masterGate ? Math.round(masterGate.gain.value * 1000) / 1000 : -1,
    stemOut: stemOut ? Math.round(stemOut.gain.value * 1000) / 1000 : -1,
    mutedElements: stemMuteVolumes.size,
  };
}

/** 调试：各 deck 的响度补偿（dB）与当前增益，供 CDP 验收用。 */
export function readDeckTrimState(): {
  src: string;
  trimDb: number;
  gain: number;
  t: number;
  paused: boolean;
}[] {
  return [...deckNodes.entries()].map(([element, node]) => ({
    src: (element.currentSrc || element.src || '').slice(-48),
    trimDb: Math.round(20 * Math.log10(Math.max(1e-6, node.trim.gain.value)) * 10) / 10,
    gain: Math.round(node.gain.gain.value * 1000) / 1000,
    // 排查「在放但没声」：把每个 deck 自己的进度一起报出来，才能判断
    // 「进度在走的那个元素」和「增益为 1 的那个元素」是不是同一个。
    t: Math.round(element.currentTime * 10) / 10,
    paused: element.paused,
  }));
}
(window as unknown as { __ziluxDeckTrim?: () => unknown }).__ziluxDeckTrim = readDeckTrimState;

/**
 * 真机排查钩子：一次读出整条本地发声链路的增益与当前频谱电平。
 * localGain 是最后一道闸（running=true 即投送静音），deck.gain 是两 deck 的音量，
 * spectrum.level 近似 0 说明图里没信号（链路断在源/EQ 一侧），不是设备没声。
 */
(window as unknown as { __ziluxAudioTap?: () => unknown }).__ziluxAudioTap = () => ({
  ...audioTapState(),
  master: masterGate ? Math.round(masterGate.gain.value * 1000) / 1000 : -1,
  stemMute: stemMonitorMute ? Math.round(stemMonitorMute.gain.value * 1000) / 1000 : -1,
  deck: readDeckTrimState(),
  spectrum: audioSpectrum(),
  output: outputLevel(),
});

/**
 * 冻结某个 AudioParam 上已经排好的自动化：停在当前值、丢掉后面的事件。
 * cancelAndHoldAtTime 能把正在进行的斜坡停在当前位置；老内核没有它时退回 cancelScheduledValues。
 */function freezeParam(param: AudioParam, now: number): void {
  try {
    const holder = param as AudioParam & { cancelAndHoldAtTime?: (when: number) => AudioParam };
    if (typeof holder.cancelAndHoldAtTime === 'function') holder.cancelAndHoldAtTime(now);
    else {
      const current = param.value;
      param.cancelScheduledValues(now);
      param.setValueAtTime(current, now);
    }
  } catch {
    /* 忽略：个别内核在时间点早于当前时刻时会抛错 */
  }
}

/** 当前音频时钟（秒）；图没建立时返回 null（此时只能走元素音量路径）。 */
/**
 * 频谱快照：给动态壁纸的音频响应用。返回 8 段归一化能量与整体电平（0..1）。
 * 拿不到分析器（未播放/未建图）时返回 null，调用方直接跳过这一拍。
 */
const BAND_BINS = 8;
let bandBuffer: Uint8Array<ArrayBuffer> | null = null;

/**
 * 输出侧电平（0..1，时域 RMS）。null = 图没建立或探针没接上（此时只能看元素状态）。
 * 用途：识别「界面在放、元素在跑，但送出去的是静音」——增益闸、静音闸、上下文挂起都会落到这里。
 */
export function outputLevel(): number | null {
  const node = outputAnalyser;
  if (!node) return null;
  if (!outputBuffer || outputBuffer.length !== node.fftSize) {
    outputBuffer = new Uint8Array(new ArrayBuffer(node.fftSize));
  }
  node.getByteTimeDomainData(outputBuffer);
  let sum = 0;
  for (let i = 0; i < outputBuffer.length; i += 1) {
    const v = (outputBuffer[i] - 128) / 128;
    sum += v * v;
  }
  return Math.sqrt(sum / outputBuffer.length);
}

export function audioSpectrum(): { bands: number[]; level: number } | null {
  const node = analyser;
  if (!node) return null;
  const size = node.frequencyBinCount;
  if (!bandBuffer || bandBuffer.length !== size) bandBuffer = new Uint8Array(new ArrayBuffer(size));
  node.getByteFrequencyData(bandBuffer);
  const per = Math.max(1, Math.floor(size / BAND_BINS));
  const bands: number[] = [];
  let sum = 0;
  for (let i = 0; i < BAND_BINS; i += 1) {
    let acc = 0;
    for (let k = 0; k < per; k += 1) acc += bandBuffer[i * per + k] ?? 0;
    const value = acc / per / 255;
    bands.push(Math.round(value * 1000) / 1000);
    sum += value;
  }
  return { bands, level: Math.round((sum / BAND_BINS) * 1000) / 1000 };
}

/**
 * 低频脉冲：给「灯光随鼓点闪」用的窄带能量。
 * low 取 43~260Hz（底鼓 / 贝斯），mid 取 300~1000Hz（军鼓 / 人声厚度）。
 * 主频谱那 8 段是宽带平均，能量几乎不变，做不出闪光；这里换一路小 FFT、低平滑的探针。
 */
const tempoState = createTempo();
let tempoLast = 0;

/**
 * 跟随节拍闪烁：把低频能量喂进 BPM 估计器，返回这一帧该闪多亮。
 * beat 已经乘过响度——安静段落几乎不闪，副歌才明显。
 */
export function playbackTempo(): { bpm: number; beat: number; loud: number } | null {
  const pulse = playbackPulse();
  if (!pulse) return null;
  const now = performance.now() / 1000;
  const dt = tempoLast > 0 ? now - tempoLast : 1 / 60;
  tempoLast = now;
  feedTempo(tempoState, now, pulse.low);
  const step = tempoBeat(tempoState, now, dt);
  return { bpm: step.bpm, beat: step.beat, loud: step.loud };
}

export function playbackPulse(): { low: number; mid: number; level: number } | null {
  const node = pulseAnalyser;
  if (!node) return null;
  const size = node.frequencyBinCount;
  if (!pulseBuffer || pulseBuffer.length !== size) pulseBuffer = new Uint8Array(new ArrayBuffer(size));
  node.getByteFrequencyData(pulseBuffer);
  let low = 0;
  let lowN = 0;
  let mid = 0;
  let midN = 0;
  for (let i = 1; i < Math.min(size, 30); i += 1) {
    const value = pulseBuffer[i];
    if (i <= 6) { low += value; lowN += 1; } else { mid += value; midN += 1; }
  }
  const lowAvg = lowN > 0 ? low / lowN / 255 : 0;
  const midAvg = midN > 0 ? mid / midN / 255 : 0;
  return {
    low: Math.round(lowAvg * 1000) / 1000,
    mid: Math.round(midAvg * 1000) / 1000,
    level: Math.round((lowAvg * 0.78 + midAvg * 0.22) * 1000) / 1000,
  };
}

export function audioTapClock(): number | null {
  if (!context) return null;
  return Number.isFinite(context.currentTime) ? context.currentTime : null;
}

/** 「交融」风格的滤波/低频控制点：atMs 是相对淡化起点的毫秒数。 */
export interface DeckBandPoint {
  atMs: number;
  /** 低通截止频率（Hz）：20000 = 直通，越低越闷 */
  lowpassHz?: number;
  /** 高通截止频率（Hz）：20 = 直通，越高越只剩高频 */
  highpassHz?: number;
  /** 低频架（120 Hz）增益（dB）：0 = 直通，负值 = 抽掉底鼓 */
  bassDb?: number;
}

/**
 * 把一组滤波/低频控制点一次性排到 deck 的 AudioParam 时间线：
 * 频率用 exponentialRamp（等比扫频，听感均匀），低频梯度用 linearRamp。
 * originSec 是「atMs = 0」对应的音频时钟秒数（调用方用 audioTapClock() 取）。
 */
export function scheduleDeckBands(
  element: HTMLAudioElement,
  originSec: number,
  points: readonly DeckBandPoint[],
): void {
  const node = deckNodes.get(element);
  if (!node || !Number.isFinite(originSec)) return;
  const sorted = points.filter((point) => Number.isFinite(point.atMs)).slice().sort((a, b) => a.atMs - b.atMs);
  if (sorted.length === 0) return;
  const timeOf = (ms: number): number => originSec + Math.max(0, ms) / 1000;
  const freq = (hz: number): number => Math.max(FILTER_FREQ_MIN, Math.min(FILTER_FREQ_MAX, hz));
  try {
    for (const point of sorted) {
      const time = timeOf(point.atMs);
      if (point.lowpassHz !== undefined && Number.isFinite(point.lowpassHz)) {
        node.lowpass.frequency.exponentialRampToValueAtTime(freq(point.lowpassHz), time);
      }
      if (point.highpassHz !== undefined && Number.isFinite(point.highpassHz)) {
        node.highpass.frequency.exponentialRampToValueAtTime(freq(point.highpassHz), time);
      }
      if (point.bassDb !== undefined && Number.isFinite(point.bassDb)) {
        node.bass.gain.linearRampToValueAtTime(Math.max(-40, Math.min(12, point.bassDb)), time);
      }
    }
  } catch (err) {
    console.warn('[audioTap] scheduleDeckBands failed', err);
  }
}

/** deck gain 控制点：atMs 是相对淡化起点的毫秒数，gain 是线性幅度（0–1）。 */
export interface DeckGainPoint {
  atMs: number;
  gain: number;
}

/** 把一组增益控制点排到 deck gain 的时间线（线性插值；调用方先给一个起点值）。 */
export function scheduleDeckGain(
  element: HTMLAudioElement,
  originSec: number,
  points: readonly DeckGainPoint[],
): void {
  const node = deckNodes.get(element);
  if (!node || !Number.isFinite(originSec)) return;
  const sorted = points.filter((point) => Number.isFinite(point.atMs)).slice().sort((a, b) => a.atMs - b.atMs);
  const first = sorted[0];
  if (!first) return;
  const timeOf = (ms: number): number => originSec + Math.max(0, ms) / 1000;
  const amp = (value: number): number => (Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0);
  try {
    node.gain.gain.setValueAtTime(amp(first.gain), timeOf(first.atMs));
    for (let index = 1; index < sorted.length; index += 1) {
      const point = sorted[index]!;
      node.gain.gain.linearRampToValueAtTime(amp(point.gain), timeOf(point.atMs));
    }
  } catch (err) {
    console.warn('[audioTap] scheduleDeckGain failed', err);
  }
}

/**
 * 撤掉 deck 上所有已排的自动化（增益 / 低通 / 高通 / 低频架），并把滤波与倾斜复位成直通。
 * 取消、收尾、硬切都走这里，避免停在同一首曲子的中途时还带着上一段过渡的扫频。
 */
export function releaseDeckFx(element: HTMLAudioElement, gain?: number, settleSec = 0): void {
  const node = deckNodes.get(element);
  if (!node) return;
  const now = context?.currentTime ?? 0;
  const amp = (value: number): number => (Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0);
  try {
    freezeParam(node.gain.gain, now);
    if (gain !== undefined) node.gain.gain.setValueAtTime(amp(gain), now);
    // 正常曲线会提前还原。提前 ended 或取消时，从音频线程当前值平滑放开仍在响的那侧。
    const settle = (param: AudioParam, value: number, frequency = false): void => {
      freezeParam(param, now);
      if (settleSec <= 0) param.setValueAtTime(value, now);
      else if (frequency && param.value > 0) param.exponentialRampToValueAtTime(value, now + settleSec);
      else param.linearRampToValueAtTime(value, now + settleSec);
    };
    settle(node.lowpass.frequency, FILTER_FREQ_MAX, true);
    settle(node.highpass.frequency, FILTER_FREQ_MIN, true);
    settle(node.bass.gain, 0);
    node.low.gain.value = 0;
    node.high.gain.value = 0;
    node.presence.gain.value = 0;
  } catch (err) {
    console.warn('[audioTap] releaseDeckFx failed', err);
  }
}

/**
 * 把一条 deck 的音色节点全部归零（bass/low/high/presence + 高低通回到直通）。
 *
 * 用途：v2 链接手前先把元素自己的音色「擦干净」。任何残留的 shelf/peaking 增益
 * （上次过渡取消、歌词聚焦没撤、tilt 停在 ±12 dB）都会被听成「原曲低频/高频被拉满」，
 * 所以 v2 起链时必须显式归零，而不是假设它是 0。
 */
export function resetDeckTone(element: HTMLAudioElement): void {
  const node = deckNodes.get(element);
  if (!node) return;
  try {
    node.bass.gain.value = 0;
    node.low.gain.value = 0;
    node.high.gain.value = 0;
    node.presence.gain.value = 0;
    node.lowpass.frequency.value = FILTER_FREQ_MAX;
    node.highpass.frequency.value = FILTER_FREQ_MIN;
  } catch {
    /* 忽略：节点已拆 */
  }
}

/** 读一条 deck 的音色状态（dB / Hz），供浮层核对「原曲到底有没有被动过」。 */
export function readDeckTone(element: HTMLAudioElement): {
  bassDb: number;
  lowDb: number;
  highDb: number;
  presenceDb: number;
  lowpassHz: number;
  highpassHz: number;
} | null {
  const node = deckNodes.get(element);
  if (!node) return null;
  return {
    bassDb: Math.round(node.bass.gain.value * 10) / 10,
    lowDb: Math.round(node.low.gain.value * 10) / 10,
    highDb: Math.round(node.high.gain.value * 10) / 10,
    presenceDb: Math.round(node.presence.gain.value * 10) / 10,
    lowpassHz: Math.round(node.lowpass.frequency.value),
    highpassHz: Math.round(node.highpass.frequency.value),
  };
}

/** 把 deck 从混音入口上摘下来（元素本身保留源节点，下次重新 attach 复用）。 */
export function detachDeckFromGraph(element: HTMLAudioElement): void {
  const node = deckNodes.get(element);
  if (!node) return;
  try {
    // v2 链若还挂着，先让它把自己拆干净（把 gain 接回 deckMix），再走正常摘除。
    deckTaps.get(element)?.restore();
    // 摘下来时把「交融」的扫频与「人声/伴奏分离」的搁架滤波一起复位，避免下一首继承过渡期的滤镜。
    releaseDeckFx(element);
    node.gain.disconnect();
    node.match.gain.cancelScheduledValues(context?.currentTime ?? 0);
    node.match.gain.setValueAtTime(1, context?.currentTime ?? 0);
  } catch {
    /* 忽略 */
  }
}


/** 同步播放器音量：取流图存在时元素音量固定 1，音量为本地 gain。immediate 时不做平滑，用于消除恢复播放的首帧爆音。 */
export function setAudioTapVolume(value: number, immediate = false): void {
  localVolume = Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 1;
  applyLocalGain(immediate);
}

/** 响度均衡增益（dB）：负值压、正值补；需要图已建立（ensureEqualizerGraph）。 */
export function setLoudnessGainDb(db: number): void {
  if (!context || !loudnessGain) return;
  const target = Math.pow(10, Math.max(-18, Math.min(12, db)) / 20);
  loudnessGain.gain.cancelScheduledValues(context.currentTime);
  loudnessGain.gain.setTargetAtTime(target, context.currentTime, 0.05);
}

/** 夜间模式：打开压缩器，压峰值、抬低处；关闭恢复直通。 */
export function setNightCompressor(on: boolean): void {
  if (!context || !nightCompressor) return;
  nightCompressor.ratio.value = on ? 6 : 1;
  nightCompressor.threshold.value = on ? -20 : -22;
}

/**
 * 设置 10 段均衡器：enabled=false 时所有频段回到 0dB（等同直通）。
 * 音频图尚未建立时只记录偏好，等播放第一次建立 Web Audio 图时再生效。
 */
export function setEqualizer(enabled: boolean, gains: number[] | null | undefined): void {
  eqEnabled = enabled === true;
  if (Array.isArray(gains)) {
    eqGains = EQ_FREQS.map((_, index) => clampEqGain(gains[index]));
  }
  applyEqGains();
}

/**
 * 人声保留淡出：amount=0 正常，1 时把低频（<220Hz）与高频（>4.2kHz）各压低
 * VOCAL_FADE_MAX_DB dB，只留下人声所在的中频；图未建立时只记录偏好。
 */
export function setVocalFade(amount: number): void {
  vocalFadeAmount = Number.isFinite(amount) ? Math.max(0, Math.min(1, amount)) : 0;
  applyVocalFade();
}

/**
 * 确保均衡器可用的本地音频图：EQ 只能跑在 Web Audio 里，首次调用会把 <audio> 接进
 * AudioContext（此后音量由本地 gain 接管，播放器侧的 applyPlaybackVolume 已兼容）。
 * 返回 false 表示当前还建不了图（例如 <audio> 尚未 attach）。
 */
export function ensureEqualizerGraph(): boolean {
  const ctx = ensureContext();
  if (!ctx || !buildLocalGraph(ctx)) return false;
  try {
    void ctx.resume();
  } catch {
    // 上下文被策略挂起时，恢复后输出自然生效。
  }
  applyEqGains();
  applyVocalFade();
  return true;
}

/**
 * 歌词页播放效果要的频谱分析器：首次调用时把播放器的输出接进 AudioContext
 * （不改变听感：分析器后面挂 0 增益），返回 AnalyserNode。
 * 和投送取流共用同一个 MediaElementAudioSourceNode，所以也能在投送时用。
 */
export function playbackAnalyser(): AnalyserNode | null {
  const ctx = ensureContext();
  if (!ctx || !buildLocalGraph(ctx) || !mediaSource) return null;
  if (!analyser) {
    try {
      analyser = ctx.createAnalyser();
      analyser.fftSize = 1024;
      analyser.smoothingTimeConstant = 0.76;
      analyserSink = ctx.createGain();
      analyserSink.gain.value = 0;
      const analyserSource = eqOutput();
      if (!analyserSource) {
      // 早退必须回滚：否则下一次进来 `analyser` 已存在会跳过整段接线，
      // 频谱永远是 0，而音频本身正常（最难查的一类）。
      analyser = null;
      analyserSink = null;
      return null;
    }
      analyserSource.connect(analyser);
      analyser.connect(analyserSink);
      analyserSink.connect(ctx.destination);
      // 并一路低频探针：零增益，听感无影响。
      pulseAnalyser = ctx.createAnalyser();
      pulseAnalyser.fftSize = 512;
      pulseAnalyser.smoothingTimeConstant = 0.2;
      pulseSink = ctx.createGain();
      pulseSink.gain.value = 0;
      analyserSource.connect(pulseAnalyser);
      pulseAnalyser.connect(pulseSink);
      pulseSink.connect(ctx.destination);
    } catch (err) {
      console.warn('[audioTap] analyser unavailable', err);
      analyser = null;
      analyserSink = null;
      pulseAnalyser = null;
      pulseSink = null;
      return null;
    }
  }
  try {
    void ctx.resume();
  } catch {
    // 上下文尚未获准恢复时，频谱只是先读不到数据
  }
  return analyser;
}

export async function startAudioTap(): Promise<void> {
  // wantRunning is set before the async work starts: stopAudioTap may run while this call is
  // awaiting the worklet/graph, and it must be able to cancel the startup (otherwise the local
  // gain would be muted after the cast already failed).
  wantRunning = true;
  if (running || pendingStart) return;
  pendingStart = true;
  try {
    const ctx = ensureContext();
    if (!ctx) {
      reportCaptureFailure('AudioContext 不可用');
      return;
    }
    if (!buildLocalGraph(ctx)) {
      reportCaptureFailure('无法创建本地音频图');
      return;
    }
    const tapReady = await ensureTapGraph(ctx);
    if (!wantRunning) {
      // stopAudioTap() 可能在 worklet 模块加载期间就跑了：那一轮 teardown 早于节点创建，
      // 节点会在之后接上并持续 postMessage。每个投送会话漏一个，宿主就会收到 N 倍速的 PCM，
      // 环缓冲一直被裁剪，听感就是连续的爆音。这里补一次清理，确保取消后不留节点。
      teardownTapNodes();
      return;
    }
    if (!tapReady) {
      reportCaptureFailure('AudioWorklet 与 ScriptProcessor 均不可用');
      return;
    }
    try {
      await ctx.resume();
    } catch {
      // 上下文被策略挂起时仍继续，下一次 resume 会补上。
    }
    if (!wantRunning) return;
    captureFailureReported = '';
    captureRetryAttempts = 0;
    running = true;
    applyLocalGain();
    postMessage({ v: 1, type: 'audio', action: 'config', rate: ctx.sampleRate, channels: 2 });
  } finally {
    pendingStart = false;
  }
}

let wantRunning = false;

/** 取流失败只上报一次，避免每次重连都重复弹同一个错误。 */
let captureFailureReported = '';

/** 契约 §12.3：采集失败每 5s 重试；页面保持 wantRunning，宿主保持 connecting/streaming。 */
const CAPTURE_RETRY_MS = 5000;
const CAPTURE_MAX_RETRIES = 12;
let captureRetryAttempts = 0;
let captureRetryTimer = 0;

function reportCaptureFailure(reason: string): void {
  if (captureFailureReported !== reason) {
    captureFailureReported = reason;
    postMessage({ v: 1, type: 'audio', action: 'captureError', error: reason });
  }
  scheduleCaptureRetry();
}

function scheduleCaptureRetry(): void {
  if (!wantRunning || running || captureRetryTimer !== 0) return;
  if (captureRetryAttempts >= CAPTURE_MAX_RETRIES) {
    console.warn('[audioTap] capture retry limit reached');
    return;
  }
  captureRetryTimer = window.setTimeout(() => {
    captureRetryTimer = 0;
    if (!wantRunning || running) return;
    captureRetryAttempts += 1;
    void startAudioTap();
  }, CAPTURE_RETRY_MS);
}

export function stopAudioTap(): void {
  wantRunning = false;
  captureRetryAttempts = 0;
  if (captureRetryTimer !== 0) {
    window.clearTimeout(captureRetryTimer);
    captureRetryTimer = 0;
  }
  if (!running) {
    // 起点可能停在半成品（worklet 已建、running 还没置 true），同样要拆掉节点。
    teardownTapNodes();
    return;
  }
  running = false;
  applyLocalGain();
  postMessage({ v: 1, type: 'audio', action: 'reset' });
  teardownTapNodes();
}

/**
 * 拆掉取流支路（worklet / ScriptProcessor / 静音 gain）。
 * Tear the tap branch down so the next start builds a fresh sampler against the live context.
 * Leaving the nodes connected keeps the worklet/processor running for nothing.
 */
function teardownTapNodes(): void {
  for (const node of tapNodes) {
    try {
      node.port.postMessage({ stop: true });
    } catch {
      // port 已关闭
    }
    try {
      node.port.onmessage = null;
    } catch {
      // already detached
    }
    try {
      node.disconnect();
    } catch {
      // already disconnected
    }
  }
  tapNodes.clear();
  workletNode = null;
  for (const proc of tapProcessors) {
    try {
      proc.onaudioprocess = null;
      proc.disconnect();
    } catch {
      // already disconnected
    }
  }
  tapProcessors.clear();
  processor = null;
  try {
    silentGain?.disconnect();
  } catch {
    // already disconnected
  }
  silentGain = null;
}

/**
 * 页面卸载时调用（P2-57）：取消在途启动与重试、停掉 worklet、解绑播放事件。
 * 不关闭 AudioContext、也不拆本地 EQ/音量图——那些是页面级共享资源，由宿主页面生命周期决定。
 * 重复调用安全；之后再次 startAudioTap() 会重新建取流支路。
 */
export function disposeAudioTap(): void {
  wantRunning = false;
  captureRetryAttempts = 0;
  captureFailureReported = '';
  if (captureRetryTimer !== 0) {
    window.clearTimeout(captureRetryTimer);
    captureRetryTimer = 0;
  }
  if (running) {
    running = false;
    applyLocalGain();
    postMessage({ v: 1, type: 'audio', action: 'reset' });
  }
  teardownTapNodes();
  if (audio) unbindAirplayMediaFlush(audio);
}

function ensureContext(): AudioContext | null {
  if (context) return context;
  const Ctor =
    window.AudioContext ??
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) {
    console.warn('[audioTap] AudioContext unavailable');
    return null;
  }
  try {
    context = new Ctor({ sampleRate: TARGET_RATE, latencyHint: 'playback' });
  } catch {
    try {
      context = new Ctor();
    } catch (err) {
      console.warn('[audioTap] AudioContext creation failed', err);
      return null;
    }
  }
  // 本软件输出通道：设备切换时统一改这条 AudioContext 的 sinkId。
  registerAppAudioContext(context);
  return context;
}

/** 本地发声链路：<audio> → 10 段 EQ → 本地 gain → 输出（投送时 gain 归 0 静音本软件）。 */
function buildLocalGraph(ctx: AudioContext): boolean {
  if (!audio) return false;
  if (!mediaSource) {
    try {
      mediaSource = ctx.createMediaElementSource(audio);
    } catch (err) {
      console.warn('[audioTap] createMediaElementSource failed', err);
      mediaSource = null;
      return false;
    }
    const source = mediaSource;
    if (!source) return false;
    // 元素音量改由本地 gain 接管，避免「元素 × gain」双重衰减。
    // 注意：localVolume 可能来自上一次淡出/暂停时的 0；建图瞬间以元素当前音量为准，
    // 否则麦克风混音触发建图后本机音乐会一直是静音。
    const initialVolume = Number.isFinite(audio.volume) ? audio.volume : localVolume;
    localVolume = initialVolume;
    audio.volume = 1;
    localGain = ctx.createGain();
    localGain.gain.value = running && muteWhenCast ? 0 : initialVolume;
    // 所有 deck 的 gain 先汇到 deckMix，再统一进 EQ：交叉淡化时两首共用同一条 EQ/分析链路。
    deckMix = ctx.createGain();
    deckMix.gain.value = 1;
    const builtDeck = buildDeckChain(ctx, source);
    if (!builtDeck) {
      // Roll the half-built graph back: leaving mediaSource set would make the next call skip
      // construction (and stay silent forever); leaving audio.volume=1 would also lose local volume.
      try {
        source.disconnect();
        localGain.disconnect();
        deckMix.disconnect();
      } catch {
        // nodes may not be connected yet
      }
      mediaSource = null;
      localGain = null;
      outputAnalyser = null;
      outputSink = null;
      deckMix = null;
      deckNodes.clear();
      audio.volume = localVolume;
      return false;
    }
    builtDeck.chain.gain.connect(deckMix);
    deckNodes.set(audio, { source, ...builtDeck.chain });
    // 均衡器始终串在 deckMix 与 localGain 之间：关闭时全部 0dB，等价直通。
    eqFilters = EQ_FREQS.map((freq) => {
      const filter = ctx.createBiquadFilter();
      filter.type = 'peaking';
      filter.frequency.value = freq;
      filter.Q.value = EQ_Q;
      filter.gain.value = 0;
      return filter;
    });
    // 人声保留用的一对搁架滤波器：只在淡出时介入，平时 0dB。
    vocalLow = ctx.createBiquadFilter();
    vocalLow.type = 'lowshelf';
    vocalLow.frequency.value = 220;
    vocalLow.gain.value = 0;
    vocalHigh = ctx.createBiquadFilter();
    vocalHigh.type = 'highshelf';
    vocalHigh.frequency.value = 4200;
    vocalHigh.gain.value = 0;
    // 串起来：deckMix → 10 段 EQ → 人声保留搁架 → 分轨闸 → 总音量 → 夜间压缩 → 本地增益 → 母闸 → 真峰值限幅 → 输出。
    // 投送从夜间压缩之后另起一路：→ 旁路限幅 → 取流 bus（不经过本地增益与母闸）。
    let tail: AudioNode = deckMix;
    for (const filter of eqFilters) {
      tail.connect(filter);
      tail = filter;
    }
    tail.connect(vocalLow);
    vocalLow.connect(vocalHigh);
    // 共享的总音量/限幅：所有 deck（以及分轨试听）都从这里出去，电平基准才一致。
    loudnessGain = ctx.createGain();
    loudnessGain.gain.value = 1;
    nightCompressor = ctx.createDynamicsCompressor();
    nightCompressor.threshold.value = -22;
    nightCompressor.knee.value = 12;
    nightCompressor.ratio.value = 1;
    nightCompressor.attack.value = 0.004;
    nightCompressor.release.value = 0.24;
    // 分轨试听用的监听闸：平时 1（直通），试听时把 deck 混音这一路压到 0。
    stemMonitorMute = ctx.createGain();
    stemMonitorMute.gain.value = 1;
    vocalHigh.connect(stemMonitorMute);
    stemMonitorMute.connect(loudnessGain);
    loudnessGain.connect(nightCompressor);
    nightCompressor.connect(localGain);
    // 投送旁路：nightCompressor → 限幅 → 取流 bus。只由取流节点（静音下拉链）拉取，
    // 不接 destination，所以本地播放链一级都不改，也不会被本地音量/母闸影响。
    airplayLimiter = ctx.createDynamicsCompressor();
    airplayLimiter.threshold.value = -1.5;
    airplayLimiter.knee.value = 0;
    airplayLimiter.ratio.value = 20;
    airplayLimiter.attack.value = 0.001;
    airplayLimiter.release.value = 0.1;
    airplayBus = ctx.createGain();
    airplayBus.gain.value = 1;
    nightCompressor.connect(airplayLimiter);
    airplayLimiter.connect(airplayBus);
    masterGate = ctx.createGain();
    masterGate.gain.value = stemMonitorActive ? 0 : 1;
    localGain.connect(masterGate);
    // 母线限幅：masterGate → limiter → destination。无 lookahead，ceiling 留 1.5 dB 余量。
    masterLimiter = ctx.createDynamicsCompressor();
    masterLimiter.threshold.value = -1.5;
    masterLimiter.knee.value = 0;
    masterLimiter.ratio.value = 20;
    masterLimiter.attack.value = 0.001;
    masterLimiter.release.value = 0.1;
    masterGate.connect(masterLimiter);
    auxInput = ctx.createGain();
    auxInput.gain.value = 1;
    auxInput.connect(masterLimiter);
    transitionOutput = ctx.createGain();
    masterLimiter.connect(transitionOutput);
    transitionOutput.connect(ctx.destination);
    // 输出侧静音探针：限幅之后分一路进零增益的 analyser，
    // 用它判断「播放器在放、但送出去的波形是静音」，而不是只看元素状态。
    try {
      outputAnalyser = ctx.createAnalyser();
      outputAnalyser.fftSize = 512;
      outputAnalyser.smoothingTimeConstant = 0.3;
      outputSink = ctx.createGain();
      outputSink.gain.value = 0;
      transitionOutput.connect(outputAnalyser);
      outputAnalyser.connect(outputSink);
      outputSink.connect(ctx.destination);
    } catch (err) {
      console.warn('[audioTap] output probe unavailable', err);
      outputAnalyser = null;
      outputSink = null;
    }
    stemOut = ctx.createGain();
    stemOut.gain.value = stemMonitorActive ? 1 : 0;
    stemOut.connect(ctx.destination);
    applyEqGains();
    applyVocalFade();
  }
  return true;
}

/** 建取流链路：优先 AudioWorklet，失败回退 ScriptProcessor。 */
async function ensureTapGraph(ctx: AudioContext): Promise<boolean> {
  if (workletNode || processor || tapNodes.size > 0 || tapProcessors.size > 0) return true;
  if (await ensureWorklet(ctx)) return true;
  return ensureScriptProcessor(ctx);
}

async function ensureWorklet(ctx: AudioContext): Promise<boolean> {
  if (!mediaSource) return false;
  if (typeof ctx.audioWorklet?.addModule !== 'function') return false;
  let url = '';
  try {
    url = URL.createObjectURL(new Blob([WORKLET_SOURCE], { type: 'application/javascript' }));
    await ctx.audioWorklet.addModule(url);
    // 建新节点前先把旧的全拆掉：并发 start 不可能留下两个在跑的节点。
    teardownTapNodes();
    const node = new AudioWorkletNode(ctx, 'zilux-tap', {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [2],
      channelCount: 2,
      channelCountMode: 'explicit',
      channelInterpretation: 'speakers',
    });
    // 只有「当前节点」的块才转发：被替换掉的旧节点就算还活着，也进不了宿主。
    const tapId = ++tapSeq;
    node.port.onmessage = (event: MessageEvent) => {
      if (node !== workletNode) return;
      handleWorkletBlock(event, tapId);
    };
    tapNodes.add(node);
    node.port.postMessage({ type: 'setBlock', block: BLOCK_FRAMES });
    silentGain = ctx.createGain();
    silentGain.gain.value = 0;
    (airplayBus ?? eqOutput() ?? mediaSource).connect(node);
    node.connect(silentGain);
    silentGain.connect(ctx.destination);
    workletNode = node;
    if (!wantRunning) {
      // 模块加载期间被取消：别把刚接好的节点留在图里（否则它会一直往页面外送重复音频）。
      teardownTapNodes();
      return false;
    }
    return true;
  } catch (err) {
    console.warn('[audioTap] AudioWorklet unavailable, falling back to ScriptProcessor', err);
    return false;
  } finally {
    if (url) URL.revokeObjectURL(url);
  }
}

function ensureScriptProcessor(ctx: AudioContext): boolean {
  if (!mediaSource) return false;
  try {
    teardownTapNodes();
    const proc = ctx.createScriptProcessor(BLOCK_FRAMES, 2, 2);
    const tapId = ++tapSeq;
    proc.onaudioprocess = (event: AudioProcessingEvent) => {
      if (proc !== processor) return;
      handleProcess(event, tapId);
    };
    processor = proc;
    tapProcessors.add(proc);
    silentGain = ctx.createGain();
    silentGain.gain.value = 0;
    (airplayBus ?? eqOutput() ?? mediaSource).connect(proc);
    proc.connect(silentGain);
    silentGain.connect(ctx.destination);
    if (!wantRunning) {
      teardownTapNodes();
      return false;
    }
    return true;
  } catch (err) {
    console.warn('[audioTap] ScriptProcessor unavailable', err);
    processor = null;
    return false;
  }
}

function applyLocalGain(immediate = false): void {
  if (!context || !localGain) return;
  const target = running && muteWhenCast ? 0 : localVolume;
  try {
    if (immediate) {
      localGain.gain.cancelScheduledValues(context.currentTime);
      localGain.gain.setValueAtTime(target, context.currentTime);
    } else {
      localGain.gain.setTargetAtTime(target, context.currentTime, 0.02);
    }
  } catch {
    localGain.gain.value = target;
  }
}

function clampEqGain(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0;
  return Math.max(-EQ_GAIN_LIMIT, Math.min(EQ_GAIN_LIMIT, value));
}

/** 均衡器链路输出节点：建图前回落到 mediaSource，供 analyser / 取流复用。 */
function eqOutput(): AudioNode | null {
  return eqFilters.length > 0 ? eqFilters[eqFilters.length - 1] : mediaSource;
}

function applyEqGains(): void {
  if (!context || eqFilters.length === 0) return;
  const now = context.currentTime;
  eqFilters.forEach((filter, index) => {
    const gain = eqEnabled ? clampEqGain(eqGains[index]) : 0;
    try {
      filter.gain.setTargetAtTime(gain, now, 0.03);
    } catch {
      filter.gain.value = gain;
    }
  });
}

function applyVocalFade(): void {
  if (!context || !vocalLow || !vocalHigh) return;
  const now = context.currentTime;
  const gain = -VOCAL_FADE_MAX_DB * Math.max(0, Math.min(1, vocalFadeAmount));
  for (const filter of [vocalLow, vocalHigh]) {
    try {
      filter.gain.setTargetAtTime(gain, now, 0.03);
    } catch {
      filter.gain.value = gain;
    }
  }
}

function handleWorkletBlock(event: MessageEvent, tapId: number): void {
  if (!running || !context) return;
  const data = event.data as { pcm?: Int16Array } | null;
  const pcm = data?.pcm;
  if (!(pcm instanceof Int16Array) || pcm.length === 0) return;
  postMessage({
    v: 1,
    type: 'audio',
    action: 'push',
    rate: context.sampleRate,
    channels: 2,
    tap: tapId,
    data: encodeBase64(pcm),
  });
}

function handleProcess(event: AudioProcessingEvent, tapId: number): void {
  if (!running || !context) return;
  const input = event.inputBuffer;
  const frames = input.length;
  const channels = Math.min(2, input.numberOfChannels);
  if (frames === 0 || channels === 0) return;
  const pcm = new Int16Array(frames * channels);
  for (let ch = 0; ch < channels; ch += 1) {
    const data = input.getChannelData(ch);
    for (let i = 0; i < frames; i += 1) {
      const raw = data[i] ?? 0;
      const value = raw < -1 ? -1 : raw > 1 ? 1 : raw;
      pcm[i * channels + ch] = value < 0 ? value * 0x8000 : value * 0x7fff;
    }
  }
  postMessage({
    v: 1,
    type: 'audio',
    action: 'push',
    rate: context.sampleRate,
    channels,
    tap: tapId,
    data: encodeBase64(pcm),
  });
}

function encodeBase64(pcm: Int16Array): string {
  const bytes = new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  let binary = '';
  const chunk = 0x4000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}
