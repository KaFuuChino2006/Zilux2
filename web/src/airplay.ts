/**
 * AirPlay / RAOP 投送：宿主契约 v1 §12 的页面侧封装。
 *
 * 页面只负责「发指令 + 收状态」：设备发现、握手、音频封装与 TEARDOWN 全部在宿主（C#）里。
 * 没有宿主（浏览器直接打开 index.html）时所有指令都是 no-op，hostAvailable() 返回 false，
 * UI 据此显示「仅桌面应用内可用」的降级提示，页面其余部分照常工作。
 *
 * 契约要点（docs/zilux2-host-contract.md §12）：
 * - 页面 → 宿主：{ v:1, type:'airplay', action:'scan'|'stopScan'|'connect'|'disconnect'|'volume'|'pin', ... }
 *   · connect 可对不同设备重复发送，每台各发一条即可同时投送到多台；
 *   · disconnect 带 deviceId 表示只断开该设备，不带表示断开全部（宿主对未知 id 忽略）；
 *   · pin 用于 macOS「隔空播放接收器」的 HAP 配对：宿主以 state:'connecting' +
 *     code:'pinRequired' 等页面回传 Mac 屏幕上的 4 位配对码
 *     （{ v:1, type:'airplay', action:'pin', deviceId, value:'1234' }）。
 * - 宿主 → 页面：{ v:1, type:'host', event:'airplay', payload:{ state, devices?, active?, actives?, code?, error? } }
 * - devices 只在扫描期间/扫描结束时出现（最多 32 台，宿主已按名称排序）；非扫描状态可能省略。
 * - active 只在 streaming 时出现；volume 为 0–100。
 * - actives 为 streaming 时全部正在投送的设备；旧宿主没有该字段时用 active 构造单元素数组。
 * - code 只在 state:'error' 时出现；error 为可直接展示的中文文本。
 *
 * 本模块只做「最小合理实现」，对契约没写死的地方采取宽松解析：
 * - 不校验 v 字段（向前兼容，避免宿主升版后整条消息被丢掉）。
 * - 未知 state 直接忽略整条消息；未知 code 归为 null，错误文案退回宿主给的 error。
 * - 缺失的 devices 沿用上一次列表（宿主在 error/idle 里省略 devices 时列表不会闪空）。
 * - 非 idle 状态缺失 actives/active 时沿用上一次列表：多设备投送途中第二台出错/正在连接时，
 *   已经投送中的设备不会被误判为「已断开」。
 */

import { host, hostAvailable, postMessage, type HostMessage } from './core/bridge';

export type AirplayState = 'idle' | 'scanning' | 'connecting' | 'streaming' | 'error';

/** 宿主契约 §12.2 里定义的 code。`pinRequired` 也会以 state:'connecting' 出现（见下）。 */
export type AirplayErrorCode =
  | 'passwordRequired'
  | 'pinRequired'
  | 'unsupported'
  | 'busy'
  | 'network'
  | 'capture'
  | 'occupied'
  | 'internal';

/** 宿主按 Bonjour 的 am/model 归类后的设备类型；UI 用它选图标。 */
export type AirplayDeviceKind = 'homepod' | 'homepod-mini' | 'mac' | 'appletv' | 'speaker' | 'unknown';

/** 投送音源：本软件音频（默认）/ 整台电脑 / 单个 App / 本机与投送同时出声。 */
export type AirplayCaptureMode = 'app' | 'system' | 'process' | 'mirror';

/** 可以被单独投送的 App（宿主枚举当前有音频会话的进程）。 */
export interface AirplayAudioApp {
  processId: number;
  name: string;
  /** 可执行文件路径；宿主拿不到时为空串。 */
  path: string;
  /** 是否为 Zilux2 自己（选它等于投送软件内音频）。 */
  isSelf: boolean;
  /** 进程图标的 PNG data URL；宿主取不到时为空串（UI 回落到通用图标）。 */
  icon: string;
}

/** 接收端发来的遥控命令（Siri / 手机遥控）。 */
export interface AirplayRemoteCommand {
  kind:
    | 'Play'
    | 'Pause'
    | 'Stop'
    | 'NextItem'
    | 'PreviousItem'
    | 'SetVolume'
    | 'Toggle'
    | 'Seek'
    | 'FastForward'
    | 'Rewind'
    | 'Shuffle'
    | 'Repeat'
    | 'QueueItem'
    | 'Unknown';
  /** 宿主看到的原始命令名，排障用。 */
  command: string;
  /** kind === 'SetVolume' 时为 0–100。 */
  volume: number | null;
  /** 命令的目标位置（毫秒）：Seek 时是目标，其它命令上出现时只是顺带带过来的进度。 */
  positionMs: number | null;
  /** kind === 'QueueItem' 时为播放队列下标。 */
  queueIndex: number | null;
}

/** 接收端回读的播放状态（updateInfo）；只用于校准进度/播放态，不是命令。 */
export interface AirplayPlaybackState {
  playing: boolean | null;
  positionMs: number | null;
  type: string;
}

export interface AirplayDevice {
  id: string;
  name: string;
  /** 设备地址（通常是局域网 IP）。 */
  host: string;
  /** 设备型号，如 AudioAccessory5,1；宿主可能给空串。 */
  model: string;
  /** 友好型号名（Bonjour 的 am）；宿主可能给空串。 */
  modelName: string;
  /** 设备类型，决定设备行图标；宿主没给时按 unknown 处理。 */
  kind: AirplayDeviceKind;
  /** 立体声/分组 id（gid）；同组两台共享同一个值，非分组设备为 null。 */
  groupId: string | null;
  requiresPassword: boolean;
  airPlay2: boolean;
}

export interface AirplayActive {
  id: string;
  name: string;
  /** 0–100。 */
  volume: number;
}

export interface AirplaySnapshot {
  state: AirplayState;
  devices: readonly AirplayDevice[];
  /** 第一台正在投送的设备（兼容旧宿主/单设备场景）；多设备以 actives 为准。 */
  active: AirplayActive | null;
  /** 全部正在投送的设备（按宿主推送顺序，active 恒等于 actives[0]）。 */
  actives: readonly AirplayActive[];
  code: AirplayErrorCode | null;
  error: string | null;
  /** 最近一次 connect 的目标设备 id（密码重试/连接中提示用）。 */
  targetDeviceId: string | null;
  /** 需要补密码的设备 id（code === 'passwordRequired' 时非空）。 */
  passwordDeviceId: string | null;
  /** 宿主正在等待 macOS HAP 配对码（state:'connecting' + code:'pinRequired'）。 */
  pinRequired: boolean;
  /** 等待配对码的设备 id（宿主推送里不带 deviceId，用最近一次 connect 的目标定位）。 */
  pinDeviceId: string | null;
  /** 配对提示文案（取宿主 error 字段；缺失时用兜底文案）。 */
  pinMessage: string | null;
  /** 已回传配对码、正在等 Mac 确认（用户不应重复提交；宿主重新要码时会复位）。 */
  pinSubmitted: boolean;
  /** 宿主连接队列里的设备 id（等前一台握手完成，连上后自动出队）。 */
  queuedIds: readonly string[];
  /** 当前投送音源。 */
  captureMode: AirplayCaptureMode;
  /** 音源为单个进程时的进程 id；0 表示没选。 */
  captureProcessId: number;
  /** 「本机 + 投送」时本机那一路的对齐微调（毫秒，正数＝本机更晚）。 */
  mirrorTrimMs: number;
}

/** 单台接收端的连接诊断（契约 §12.5，event 'airplayStats' 的 receivers[]）。 */
export interface AirplayReceiverStats {
  id: string;
  name: string;
  host: string;
  /** 宿主是否拿到了连接对象；false 表示该台只剩统计占位。 */
  available: boolean;
  /** AP2 是否整条 RTSP 走 HAP 帧加密。 */
  encrypted: boolean;
  /** 'PTP' | 'NTP'（RAOP 为 NTP）。 */
  timing: string;
  packetsSent: number;
  controlPackets: number;
  resendRequests: number;
  resendResponses: number;
  history: number;
  feedbackRequests: number;
  lastFeedback: number;
  lastTeardown: number;
  lastError: string | null;
}

/** 宿主推送的投送诊断快照（event 'airplayStats'）。 */
export interface AirplayStats {
  state: AirplayState;
  latencyMs: number;
  bufferTargetMs: number;
  autoBufferTarget: boolean;
  bufferedMs: number;
  jitterMs: number;
  estimatedLatencyMs: number;
  receiverLatencyMs: number;
  framesSent: number;
  captureReads: number;
  captureTimeouts: number;
  encodeFailures: number;
  underruns: number;
  trimmedSamples: number;
  reconnectAttempts: number;
  receivers: readonly AirplayReceiverStats[];
  /** 页面收到这条快照的时间（Date.now()），用于判断诊断是否还在刷新。 */
  at: number;
}


const AIRPLAY_STATES: readonly AirplayState[] = [
  'idle',
  'scanning',
  'connecting',
  'streaming',
  'error',
];

const AIRPLAY_ERROR_CODES: readonly AirplayErrorCode[] = [
  'passwordRequired',
  'pinRequired',
  'unsupported',
  'busy',
  'network',
  'capture',
  'internal',
];

/** 宿主没给 error 文案时的配对提示（契约 §12.1：Mac 屏幕显示 4 位数字）。 */
const PIN_MESSAGE_FALLBACK = '请在 Mac 屏幕上查看配对码并输入';

/** 契约上限：devices 最多 32 台；actives 同样按此上限截断。 */
const MAX_DEVICES = 32;
/** 契约上限：error 文本 ≤200 字。 */
const MAX_ERROR_LENGTH = 200;
const MAX_ID_LENGTH = 128;
const MAX_NAME_LENGTH = 80;

export const AIRPLAY_STATE_LABEL: Record<AirplayState, string> = {
  idle: '未投送',
  scanning: '正在扫描设备',
  connecting: '正在连接',
  streaming: '投送中',
  error: '投送出错',
};

/** code 的兜底中文文案：宿主没给 error 时 UI 直接用它。 */
export const AIRPLAY_ERROR_LABEL: Record<AirplayErrorCode, string> = {
  passwordRequired: '这台设备需要密码',
  pinRequired: '需要在 Mac 屏幕上输入配对码',
  unsupported: '设备拒绝连接，检查接收端设置',
  busy: '设备正忙，稍后再试',
  network: '网络异常，连不上设备',
  capture: '音频采集失败，正在重试',
  occupied: '接收端被其它设备占用，等待恢复…',
  internal: '宿主内部错误',
};

function emptySnapshot(): AirplaySnapshot {
  return {
    state: 'idle',
    devices: [],
    active: null,
    actives: [],
    code: null,
    error: null,
    targetDeviceId: null,
    passwordDeviceId: null,
    pinRequired: false,
    pinDeviceId: null,
    pinMessage: null,
    pinSubmitted: false,
    queuedIds: [],
    captureMode: 'app',
    captureProcessId: 0,
    mirrorTrimMs: 0,
  };
}

let snapshot: AirplaySnapshot = emptySnapshot();
const listeners = new Set<(snapshot: AirplaySnapshot) => void>();
const statsListeners = new Set<(stats: AirplayStats) => void>();
let latestStats: AirplayStats | null = null;
const audioAppListeners = new Set<(apps: readonly AirplayAudioApp[]) => void>();
const commandListeners = new Set<(command: AirplayRemoteCommand) => void>();
const stateListeners = new Set<(state: AirplayPlaybackState) => void>();
/** 占用状态订阅：true=接收端被别人抢走（我们暂停等待），false=空出来了（自动续播）。 */
const occupancyListeners = new Set<(occupied: boolean) => void>();
let listening = false;
/**
 * 页面卸载/路由销毁后置 true：bridge.onMessage 没有 remove API，无法真正摘掉监听，
 * 但可以让残留回调变成空操作，等下次 subscribe 时再恢复。
 */
let subscriptionDisposed = false;

function emit(): void {
  const current = snapshot;
  listeners.forEach((listener) => {
    try {
      listener(current);
    } catch (error) {
      console.warn('[airplay] 订阅回调抛错', error);
    }
  });
}

function emitStats(stats: AirplayStats): void {
  latestStats = stats;
  statsListeners.forEach((listener) => {
    try {
      listener(stats);
    } catch (error) {
      console.warn('[airplay] 诊断订阅回调抛错', error);
    }
  });
}

function commit(patch: Partial<AirplaySnapshot>): void {
  snapshot = { ...snapshot, ...patch };
  emit();
}

function send(action: string, extra?: Record<string, unknown>): boolean {
  return postMessage({ v: 1, type: 'airplay', action, ...extra });
}

/** 首次需要收状态时才挂监听（bridge.onMessage 只能加不能减，全模块只挂一次）。 */
function ensureListening(): void {
  if (listening || !hostAvailable()) return;
  listening = true;
  host.onMessage(onHostMessage);
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function readText(value: unknown, limit: number): string {
  if (typeof value !== 'string') return '';
  const text = value.trim();
  return text.length > limit ? text.slice(0, limit) : text;
}

function readPercent(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  return Math.min(100, Math.max(0, Math.round(value)));
}

function parseDevice(raw: unknown): AirplayDevice | null {
  if (!isRecord(raw)) return null;
  const id = readText(raw.id, MAX_ID_LENGTH);
  if (!id) return null;
  return {
    id,
    name: readText(raw.name, MAX_NAME_LENGTH) || id,
    host: readText(raw.host, 64),
    model: readText(raw.model, 64),
    modelName: readText(raw.modelName, 64),
    kind: parseDeviceKind(raw.kind),
    groupId: readText(raw.groupId, 128) || null,
    requiresPassword: raw.requiresPassword === true,
    airPlay2: raw.airPlay2 === true,
  };
}

const DEVICE_KINDS: readonly AirplayDeviceKind[] = [
  'homepod',
  'homepod-mini',
  'mac',
  'appletv',
  'speaker',
  'unknown',
];

function parseDeviceKind(raw: unknown): AirplayDeviceKind {
  return typeof raw === 'string' && (DEVICE_KINDS as readonly string[]).includes(raw)
    ? (raw as AirplayDeviceKind)
    : 'unknown';
}

function parseCaptureMode(raw: unknown): AirplayCaptureMode | null {
  return raw === 'app' || raw === 'system' || raw === 'process' || raw === 'mirror' ? raw : null;
}

function parseAudioApps(raw: unknown): AirplayAudioApp[] {
  if (!Array.isArray(raw)) return [];
  const apps: AirplayAudioApp[] = [];
  const seen = new Set<number>();
  for (const item of raw) {
    if (apps.length >= 64) break;
    if (!isRecord(item)) continue;
    const processId = typeof item.processId === 'number' ? Math.round(item.processId) : 0;
    if (processId <= 0 || seen.has(processId)) continue;
    seen.add(processId);
    apps.push({
      processId,
      name: readText(item.name, 120) || `PID ${processId}`,
      path: readText(item.path, 260),
      isSelf: item.isSelf === true,
      icon: readText(item.icon, 400_000),
    });
  }
  return apps;
}

const REMOTE_COMMAND_KINDS = [
  'Play',
  'Pause',
  'Stop',
  'NextItem',
  'PreviousItem',
  'SetVolume',
  'Toggle',
  'Seek',
  'FastForward',
  'Rewind',
  'Shuffle',
  'Repeat',
  'QueueItem',
  'Unknown',
] as const;

function parsePlaybackState(raw: unknown): AirplayPlaybackState | null {
  if (!isRecord(raw)) return null;
  const playing = typeof raw.playing === 'boolean' ? raw.playing : null;
  const positionMs = readMillis(raw.positionMs);
  if (playing === null && positionMs === null) return null;
  return { playing, positionMs, type: readText(raw.type, 64) };
}

function parseRemoteCommand(raw: unknown): AirplayRemoteCommand | null {
  if (!isRecord(raw)) return null;
  const kind =
    typeof raw.kind === 'string' &&
    (REMOTE_COMMAND_KINDS as readonly string[]).includes(raw.kind)
      ? (raw.kind as AirplayRemoteCommand['kind'])
      : 'Unknown';
  return {
    kind,
    command: readText(raw.command, 64),
    volume: readPercent(raw.volume),
    positionMs: readMillis(raw.positionMs),
    queueIndex: readQueueIndex(raw.queueIndex),
  };
}

function readMillis(value: unknown): number | null {
  const number = typeof value === 'number' ? value : Number.NaN;
  if (!Number.isFinite(number) || number < 0) return null;
  return Math.min(number, 24 * 3600 * 1000);
}

function readQueueIndex(value: unknown): number | null {
  const number = typeof value === 'number' ? value : Number.NaN;
  if (!Number.isFinite(number) || number < 0) return null;
  return Math.floor(number);
}

function parseDevices(raw: unknown): AirplayDevice[] {
  if (!Array.isArray(raw)) return [];
  const devices: AirplayDevice[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (devices.length >= MAX_DEVICES) break;
    const device = parseDevice(item);
    if (!device || seen.has(device.id)) continue;
    seen.add(device.id);
    devices.push(device);
  }
  return devices;
}

function parseActive(raw: unknown, fallbackVolume: number): AirplayActive | null {
  if (!isRecord(raw)) return null;
  const id = readText(raw.id, MAX_ID_LENGTH);
  if (!id) return null;
  return {
    id,
    name: readText(raw.name, MAX_NAME_LENGTH) || id,
    volume: readPercent(raw.volume) ?? fallbackVolume,
  };
}

/**
 * 解析多设备投送列表：同 id 去重、最多 MAX_DEVICES 台。
 * 宿主可能只带 id/name 不带 volume，音量按「同 id 上次值 → 上一列表首台 → 0」回退。
 */
function parseActives(raw: unknown, previous: readonly AirplayActive[]): AirplayActive[] {
  if (!Array.isArray(raw)) return [];
  const actives: AirplayActive[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (actives.length >= MAX_DEVICES) break;
    if (!isRecord(item)) continue;
    const id = readText(item.id, MAX_ID_LENGTH);
    const known = previous.find((entry) => entry.id === id);
    const active = parseActive(item, known?.volume ?? previous[0]?.volume ?? 0);
    if (!active || seen.has(active.id)) continue;
    seen.add(active.id);
    actives.push(active);
  }
  return actives;
}

function parseCode(raw: unknown): AirplayErrorCode | null {
  if (typeof raw !== 'string') return null;
  return AIRPLAY_ERROR_CODES.includes(raw as AirplayErrorCode)
    ? (raw as AirplayErrorCode)
    : null;
}

function readCount(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return 0;
  return Math.min(Number.MAX_SAFE_INTEGER, Math.round(value));
}

function parseReceiverStats(raw: unknown): AirplayReceiverStats | null {
  if (!isRecord(raw)) return null;
  const id = readText(raw.id, MAX_ID_LENGTH);
  if (!id) return null;
  return {
    id,
    name: readText(raw.name, MAX_NAME_LENGTH) || id,
    host: readText(raw.host, 64),
    available: raw.available === true,
    encrypted: raw.encrypted === true,
    timing: readText(raw.timing, 16) || '—',
    packetsSent: readCount(raw.packetsSent),
    controlPackets: readCount(raw.controlPackets),
    resendRequests: readCount(raw.resendRequests),
    resendResponses: readCount(raw.resendResponses),
    history: readCount(raw.history),
    feedbackRequests: readCount(raw.feedbackRequests),
    lastFeedback: readCount(raw.lastFeedback),
    lastTeardown: readCount(raw.lastTeardown),
    lastError: typeof raw.lastError === 'string' ? readText(raw.lastError, MAX_ERROR_LENGTH) : null,
  };
}

function parseStats(payload: unknown): AirplayStats | null {
  if (!isRecord(payload)) return null;
  const rawState = payload.state;
  if (typeof rawState !== 'string' || !AIRPLAY_STATES.includes(rawState as AirplayState)) {
    return null;
  }
  const receivers: AirplayReceiverStats[] = [];
  if (Array.isArray(payload.receivers)) {
    for (const item of payload.receivers) {
      if (receivers.length >= MAX_DEVICES) break;
      const receiver = parseReceiverStats(item);
      if (receiver) receivers.push(receiver);
    }
  }
  return {
    state: rawState as AirplayState,
    latencyMs: readCount(payload.latencyMs),
    bufferTargetMs: readCount(payload.bufferTargetMs),
    autoBufferTarget: payload.autoBufferTarget !== false,
    bufferedMs: readCount(payload.bufferedMs),
    jitterMs: readCount(payload.jitterMs),
    estimatedLatencyMs: readCount(payload.estimatedLatencyMs),
    receiverLatencyMs: readCount(payload.receiverLatencyMs),
    framesSent: readCount(payload.framesSent),
    captureReads: readCount(payload.captureReads),
    captureTimeouts: readCount(payload.captureTimeouts),
    encodeFailures: readCount(payload.encodeFailures),
    underruns: readCount(payload.underruns),
    trimmedSamples: readCount(payload.trimmedSamples),
    reconnectAttempts: readCount(payload.reconnectAttempts),
    receivers,
    at: Date.now(),
  };
}

function onHostMessage(message: HostMessage): void {
  if (subscriptionDisposed) return;
  if (message.type !== 'host') return;
  if (message.event === 'airplayStats') {
    // 没有订阅者时不解码：诊断按需开启，避免常驻解析。
    if (statsListeners.size === 0) return;
    const stats = parseStats(message.payload);
    if (stats) emitStats(stats);
    return;
  }
  if (message.event === 'audioApps') {
    if (audioAppListeners.size === 0) return;
    const payload = message.payload;
    const apps = isRecord(payload) ? parseAudioApps(payload.apps) : [];
    audioAppListeners.forEach((listener) => {
      try {
        listener(apps);
      } catch (error) {
        console.warn('[airplay] 音源列表订阅回调抛错', error);
      }
    });
    return;
  }
  if (message.event === 'airplayCommand') {
    const command = parseRemoteCommand(message.payload);
    if (!command) return;
    commandListeners.forEach((listener) => {
      try {
        listener(command);
      } catch (error) {
        console.warn('[airplay] 遥控命令订阅回调抛错', error);
      }
    });
    return;
  }
  if (message.event === 'airplayPlaybackState') {
    const state = parsePlaybackState(message.payload);
    if (!state) return;
    stateListeners.forEach((listener) => {
      try {
        listener(state);
      } catch (error) {
        console.warn('[airplay] 播放状态订阅回调抛错', error);
      }
    });
    return;
  }
  if (message.event === 'airplayOccupancy') {
    const payload = message.payload;
    const occupied = isRecord(payload) && payload.occupied === true;
    occupancyListeners.forEach((listener) => {
      try {
        listener(occupied);
      } catch (error) {
        console.warn('[airplay] 占用订阅回调抛错', error);
      }
    });
    return;
  }
  if (message.event !== 'airplay') return;
  const payload = message.payload;
  if (!isRecord(payload)) return;

  const rawState = payload.state;
  if (typeof rawState !== 'string' || !AIRPLAY_STATES.includes(rawState as AirplayState)) {
    console.warn('[airplay] 忽略未知 state 的推送', rawState);
    return;
  }
  const state = rawState as AirplayState;

  // devices 只在扫描期间/结束时出现：缺失时沿用上一次列表（error/idle 里宿主通常会省略）
  const devices = Array.isArray(payload.devices)
    ? parseDevices(payload.devices)
    : snapshot.devices;

  // actives 优先；旧宿主只给 active 时兼容成单设备；非 idle 且两者都没给则沿用上次。
  let actives: readonly AirplayActive[];
  if (state === 'idle') {
    actives = [];
  } else if (Array.isArray(payload.actives)) {
    actives = parseActives(payload.actives, snapshot.actives);
  } else if (state === 'streaming' && isRecord(payload.active)) {
    const single = parseActive(payload.active, snapshot.actives[0]?.volume ?? 0);
    actives = single ? [single] : snapshot.actives;
  } else {
    actives = snapshot.actives;
  }
  const active = actives[0] ?? null;

  // 宿主队列（一次只握一台手，其余排队；连上后宿主自动接力并回推新的队列）
  const activeIds = new Set(actives.map((entry) => entry.id));
  const queuedIds = state === 'idle'
    ? []
    : payload.queuedDeviceIds === undefined
      ? snapshot.queuedIds.filter((id) => !activeIds.has(id))
      : Array.isArray(payload.queuedDeviceIds)
        ? payload.queuedDeviceIds
          .filter((value): value is string => typeof value === 'string' && value.length > 0)
          .filter((id) => !activeIds.has(id))
        : [];

  // 宿主在 second device / transient failure 时会保持 state='streaming' 但带 code/error
  // （见 AirPlayService.SetTransientError）；只解析 error 态会把这些失败完全丢掉。
  // connecting+pinRequired 归 PIN 表单所有，不当作错误提示。
  const pinSignal = state === 'connecting' && payload.code === 'pinRequired';
  const code = pinSignal ? null : parseCode(payload.code);
  let error: string | null = null;
  if (pinSignal) {
    error = null;
  } else {
    error = readText(payload.error, MAX_ERROR_LENGTH);
    if (!error && state === 'error') {
      error = code ? AIRPLAY_ERROR_LABEL[code] : '投送出错';
    }
  }

  // 密码重试：宿主错误里不带 deviceId，用最近一次 connect 的目标来定位输入框
  const passwordDeviceId =
    state === 'error' && code === 'passwordRequired' ? snapshot.targetDeviceId : null;

  // macOS 配对码：契约 §12.1 规定宿主用 state:'connecting' + code:'pinRequired' 索要 Mac 屏幕上的
  // 4 位 PIN（§12.2 又写 code「只在 error 时出现」，两处不一致——这里以 §12.1 为准，两种状态都识别，
  // 但只有 connecting 才进入「等用户输入」形态；error+pinRequired 表示配对已失败）。
  const pinRequired = pinSignal;
  const pinDeviceId = pinSignal ? snapshot.targetDeviceId : null;
  const pinMessage = pinSignal
    ? readText(payload.error, MAX_ERROR_LENGTH) || PIN_MESSAGE_FALLBACK
    : null;

  // 任何宿主推送都复位「已提交」：宿主重新要码时输入框随之重新可用。
  // 但同一次 PIN 请求会伴随多条状态推送（设备列表/音量），不能把用户刚输入的码又解锁。
  const samePinRequest =
    pinSignal && snapshot.pinRequired && snapshot.pinMessage === pinMessage;
  commit({
    state,
    devices,
    active,
    actives,
    code,
    error,
    passwordDeviceId,
    pinRequired,
    pinDeviceId,
    pinMessage,
    pinSubmitted: samePinRequest ? snapshot.pinSubmitted : false,
    queuedIds,
    captureMode: parseCaptureMode(payload.captureMode) ?? snapshot.captureMode,
    captureProcessId:
      typeof payload.captureProcessId === 'number' && payload.captureProcessId >= 0
        ? Math.round(payload.captureProcessId)
        : snapshot.captureMode === 'process'
          ? snapshot.captureProcessId
          : 0,
    mirrorTrimMs:
      typeof payload.mirrorTrim === 'number' && Number.isFinite(payload.mirrorTrim)
        ? Math.max(-400, Math.min(400, Math.round(payload.mirrorTrim)))
        : snapshot.mirrorTrimMs,
  });

  // 只有目标设备真正连上（出现在 actives）、或明确失败/空闲时才解锁。
  // 多设备投送时，另一台的 volume/设备列表推送同样是 state='streaming'，
  // 不能因此提前放行下一台握手（宿主会 CancelConnect 掉当前握手）。
  const targetConnected =
    state === 'streaming' &&
    (snapshot.targetDeviceId === null ||
      actives.some((entry) => entry.id === snapshot.targetDeviceId));
  if (state === 'idle' || state === 'error' || targetConnected) clearConnectGuard();
}

/** 当前状态快照（只读；每次变化是整体替换的新对象）。 */
export function getAirplaySnapshot(): AirplaySnapshot {
  return snapshot;
}

/** 订阅状态变化；立即回调一次当前状态。返回取消函数。 */
export function subscribeAirplay(listener: (snapshot: AirplaySnapshot) => void): () => void {
  subscriptionDisposed = false;
  ensureListening();
  listeners.add(listener);
  listener(snapshot);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * 订阅投送诊断（event 'airplayStats'）。只在使用时向宿主发 action:'stats'，
 * 面板收起后调用方应取消订阅并停止轮询；宿主不会主动推送诊断。
 */
export function subscribeAirplayStats(listener: (stats: AirplayStats) => void): () => void {
  subscriptionDisposed = false;
  ensureListening();
  statsListeners.add(listener);
  if (latestStats) listener(latestStats);
  return () => {
    statsListeners.delete(listener);
  };
}

/** 请求一份诊断快照；返回 false 表示没有宿主或消息没发出去。 */
export function requestAirplayStats(): boolean {
  if (!hostAvailable()) return false;
  return send('stats');
}

/**
 * 页面卸载时调用（P2-88）：清空订阅者、解绑媒体事件、让 bridge 上的残留回调失效。
 * bridge 没有 offMessage API，所以监听器本身无法移除；这里保证它不再改写状态。
 * 重复调用安全；再次 subscribe 会自动恢复（subscriptionDisposed 置回 false）。
 */
export function disposeAirplaySubscription(): void {
  subscriptionDisposed = true;
  listeners.clear();
  statsListeners.clear();
  latestStats = null;
  clearConnectGuard();
  for (const element of mediaFlushHandlers.keys()) {
    unbindAirplayMediaFlush(element);
  }
  mediaFlushHandlers.clear();
}

/**
 * 开始扫描（宿主持续扫 8 秒；扫描期间可重复调用刷新）。
 * 返回 false 表示没有宿主，UI 应展示降级提示。
 */
export function scanAirplay(): boolean {
  ensureListening();
  if (!scan()) return false;
  commit({ state: 'scanning', code: null, error: null, passwordDeviceId: null });
  return true;
}

function scan(): boolean {
  return hostAvailable() && send('scan');
}

/** 停止扫描。契约没定义「扫描结束」的推送，本地乐观回到 idle 避免 UI 卡在扫描态。 */
export function stopAirplayScan(): boolean {
  if (!hostAvailable()) return false;
  const sent = send('stopScan');
  if (sent && snapshot.state === 'scanning') commit({ state: 'idle' });
  return sent;
}

/* ------------------------------------------------------------------ */
/* 播放事件 → FLUSH                                                    */
/* ------------------------------------------------------------------ */

const FLUSH_THROTTLE_MS = 250;
let lastFlushAt = 0;
/**
 * 内部重载屏蔽窗。播放器为了救回卡住的输出会 `audio.load()`（player.ts 的静音自愈），
 * 那会连带触发 emptied / loadstart / seeking，若照常发 FLUSH，接收端已经排好的缓冲会被
 * 整段清空 —— 听感就是「固定几秒一次断音」。这类内部重载不许打扰投送端。
 */
let flushSuppressedUntil = 0;
/** 媒体元素 → 已绑定的事件处理函数；dispose 时需要逐个 removeEventListener（P2-88）。 */
const mediaFlushHandlers = new Map<HTMLAudioElement, Array<[string, () => boolean]>>();

/** 屏蔽接下来 ms 毫秒内由媒体事件触发的 FLUSH（用于播放器自身的兜底重载）。 */
export function suppressAirplayFlush(ms = 2000): void {
  flushSuppressedUntil = Date.now() + Math.max(0, ms);
}

/**
 * 让接收端丢弃已排队的音频：暂停/seek/切歌后旧缓冲仍会继续播放
 * （AP2 ~300ms、RAOP ~2s），必须发 FLUSH。
 */
export function flushAirplay(reason = 'media'): boolean {
  if (!hostAvailable()) return false;
  const now = Date.now();
  if (now < flushSuppressedUntil) return false;
  if (now - lastFlushAt < FLUSH_THROTTLE_MS) return false;
  lastFlushAt = now;
  return send('flush', { reason });
}

/**
 * 绑定播放器的暂停/seek/切歌事件。由 audioTap.attachAudioTap 调用（<audio> 只在那里可见），
 * 不依赖 app.ts；重复 attach 同一元素只绑定一次。
 */
export function bindAirplayMediaFlush(element: HTMLAudioElement): void {
  if (mediaFlushHandlers.has(element)) return;
  const handlers: Array<[string, () => boolean]> = [
    ['pause', () => flushAirplay('pause')],
    ['seeking', () => flushAirplay('seek')],
    ['emptied', () => flushAirplay('trackchange')],
    ['loadstart', () => flushAirplay('trackchange')],
    ['ended', () => flushAirplay('trackchange')],
  ];
  for (const [type, handler] of handlers) element.addEventListener(type, handler);
  mediaFlushHandlers.set(element, handlers);
}

/** 解绑由 bindAirplayMediaFlush 添加的播放事件（P2-57/88，页面销毁时调用）。 */
export function unbindAirplayMediaFlush(element: HTMLAudioElement): void {
  const handlers = mediaFlushHandlers.get(element);
  if (!handlers) return;
  for (const [type, handler] of handlers) element.removeEventListener(type, handler);
  mediaFlushHandlers.delete(element);
}

/* ------------------------------------------------------------------ */
/* 连接节流                                                            */
/* ------------------------------------------------------------------ */

/**
 * 宿主同一时刻只允许一台设备握手：AirPlayService.Connect() 开头会 CancelConnect() 取消上一台，
 * 所以页面侧必须在上一台「连上（streaming 且出现在 actives）」或失败之前锁住其它设备。
 * 这个计时器只是兜底：宿主长时间不回状态时解锁，避免一直卡在「连接中」。
 */
const CONNECT_GUARD_MS = 25000;
let connectGuardTimer = 0;

function clearConnectGuard(): void {
  if (connectGuardTimer !== 0) {
    window.clearTimeout(connectGuardTimer);
    connectGuardTimer = 0;
  }
}

function armConnectGuard(deviceId: string): void {
  clearConnectGuard();
  connectGuardTimer = window.setTimeout(() => {
    connectGuardTimer = 0;
    if (snapshot.state !== 'connecting' || snapshot.targetDeviceId !== deviceId) return;
    // 等用户输入密码/配对码时不算卡死：继续等，别把「连接中」提前撤掉
    if (snapshot.pinRequired || snapshot.passwordDeviceId !== null) {
      armConnectGuard(deviceId);
      return;
    }
    const stillActive = snapshot.actives.some((entry) => entry.id === deviceId);
    commit({
      state: snapshot.actives.length > 0 || stillActive ? 'streaming' : 'idle',
      code: null,
      error: null,
    });
  }, CONNECT_GUARD_MS);
}

/**
 * 连接设备；可选密码（requiresPassword 的设备首次不带密码会收到 passwordRequired）。
 *
 * 单台握手：已有设备在连接中时不再拒绝，而是交给宿主连接队列（一次握一台手，连上后
 * 自动接力下一台），页面把它显示成「排队中」，所以可以连续点选多台设备。
 */
export function connectAirplay(deviceId: string, password?: string): boolean {
  ensureListening();
  const id = typeof deviceId === 'string' ? deviceId.trim() : '';
  if (!id || !hostAvailable()) return false;
  if (snapshot.actives.some((entry) => entry.id === id)) return true;
  const alreadyQueued = snapshot.queuedIds.includes(id);
  const alreadyTarget = snapshot.state === 'connecting' && snapshot.targetDeviceId === id;
  if (alreadyQueued || alreadyTarget) return true;
  const extra: Record<string, unknown> = { deviceId: id };
  if (typeof password === 'string' && password.length > 0) extra.password = password;
  if (!send('connect', extra)) return false;
  if (snapshot.state === 'connecting') {
    // 一次只握一台手：宿主会把这台排进队列，前一台连上后自动接力，页面先本地标成「排队中」。
    commit({ queuedIds: [...snapshot.queuedIds, id] });
    return true;
  }
  commit({
    state: 'connecting',
    code: null,
    error: null,
    passwordDeviceId: null,
    pinRequired: false,
    pinDeviceId: null,
    pinMessage: null,
    pinSubmitted: false,
    targetDeviceId: id,
    queuedIds: snapshot.queuedIds.filter((queued) => queued !== id),
  });
  armConnectGuard(id);
  return true;
}

/**
 * 回传 macOS「隔空播放接收器」的 4 位 HAP 配对码（契约 §12.1 `action:"pin"`）。
 * 宿主收到后继续连接：成功 → streaming，失败 → error + code（可能 passwordRequired/network/unsupported）。
 * 契约没有「取消配对」指令，取消由 UI 侧用 disconnect(deviceId) 中止该设备的连接。
 */
export function submitAirplayPin(deviceId: string, pin: string): boolean {
  ensureListening();
  if (!hostAvailable()) return false;
  const id = typeof deviceId === 'string' ? deviceId.trim() : '';
  const value = typeof pin === 'string' ? pin.trim() : '';
  // Mac 屏幕上是 4 位数字；格式不对直接拒绝，避免把脏输入发给宿主
  if (!id || !/^\d{4}$/.test(value)) return false;
  if (!send('pin', { deviceId: id, value })) return false;
  // 保持 connecting（宿主继续走 pair-setup/pair-verify），UI 显示「配对中…」等待结果
  commit({ code: null, error: null, pinSubmitted: true });
  return true;
}

/** 断开全部投送；实际状态以宿主推送的 idle 为准。 */
export function disconnectAirplay(): boolean {
  if (!hostAvailable()) return false;
  const sent = send('disconnect');
  if (sent) {
    // 全部停止：同时解除「连接中」锁
    clearConnectGuard();
    // 断开同时收起密码/PIN 输入：取消配对也用这条路径（契约没有 cancel 动作）
    commit({
      code: null,
      error: null,
      passwordDeviceId: null,
      pinRequired: false,
      pinDeviceId: null,
      pinMessage: null,
      pinSubmitted: false,
    });
  }
  return sent;
}

/**
 * 断开投送：传 deviceId 只断开该设备，不传则断开全部（宿主契约 §12 扩展）。
 * 实际状态以宿主推送为准，这里不做乐观删除，避免断开失败时列表闪回。
 */
export function disconnectAirplayDevice(deviceId?: string): boolean {
  if (!hostAvailable()) return false;
  const id = typeof deviceId === 'string' ? deviceId.trim() : '';
  const sent = id ? send('disconnect', { deviceId: id }) : send('disconnect');
  if (sent) {
    // 断开（含取消配对/中途放弃）都解除「连接中」锁，让其它设备可以继续点
    clearConnectGuard();
  }
  if (sent) {
    // 逐台断开/取消配对：同时收起 PIN 表单（密码框由下次 error 事件重新驱动）
    commit({
      code: null,
      error: null,
      passwordDeviceId: null,
      pinRequired: false,
      pinDeviceId: null,
      pinMessage: null,
      pinSubmitted: false,
    });
  }
  return sent;
}

/**
 * 取消某台设备正在进行的握手（P2-54）：只中止 connect，不碰已经投送中的其它设备。
 * 契约新增 action:'cancelConnect'，宿主实现为 AirPlayService.CancelConnectAsync(deviceId)。
 */
export function cancelAirplayConnect(deviceId?: string): boolean {
  if (!hostAvailable()) return false;
  const id = typeof deviceId === 'string' ? deviceId.trim() : '';
  if (!id) return false;
  const sent = send('cancelConnect', { deviceId: id });
  if (!sent) return false;
  clearConnectGuard();
  commit({
    code: null,
    error: null,
    passwordDeviceId: null,
    pinRequired: false,
    pinDeviceId: null,
    pinMessage: null,
    pinSubmitted: false,
  });
  return true;
}

/**
 * 设置投送音量（0–100 整数，超范围钳制）。
 * 语义（P2-51）：全局滑杆覆盖所有正在投送的设备，并清除单台覆盖；
 * 之后新接入的设备沿用这条全局值。单台滑杆只影响该设备并单独记忆。
 */
export function setAirplayVolume(percent: number): boolean {
  if (!hostAvailable()) return false;
  if (snapshot.actives.length === 0) return false;
  const value = readPercent(percent);
  if (value === null) return false;
  if (!send('volume', { percent: value })) return false;
  if (snapshot.actives.some((entry) => entry.volume !== value)) {
    const actives = snapshot.actives.map((entry) => ({ ...entry, volume: value }));
    commit({ actives, active: actives[0] ?? null });
  }
  return true;
}

/**
 * 设置单台设备的投送音量（0–100 整数，超范围钳制）。
 * 宿主按 deviceId 只改这一台的 RAOP 音量；其它设备保持各自音量。乐观更新该台 actives.volume。
 */
export function setAirplayDeviceVolume(deviceId: string, percent: number): boolean {
  if (!hostAvailable()) return false;
  const id = typeof deviceId === 'string' ? deviceId.trim() : '';
  if (!id) return false;
  if (!snapshot.actives.some((entry) => entry.id === id)) return false;
  const value = readPercent(percent);
  if (value === null) return false;
  if (!send('volume', { percent: value, deviceId: id })) return false;
  const target = snapshot.actives.find((entry) => entry.id === id);
  if (target && target.volume !== value) {
    const actives = snapshot.actives.map((entry) =>
      entry.id === id ? { ...entry, volume: value } : entry,
    );
    commit({ actives, active: actives[0] ?? null });
  }
  return true;
}

/**
 * 投送音量记忆：按设备 id + 一份全局音量存 localStorage（宿主 settings schema 固定，不去改
 * 宿主设置文件）。投送开始时面板用它把每台设备恢复到上次的音量。
 */
const VOLUME_MEMORY_KEY = 'zilux2.airplayVolumes';

interface AirplayVolumeMemory {
  global: number | null;
  devices: Record<string, number>;
}

function readVolumeMemory(): AirplayVolumeMemory {
  const empty: AirplayVolumeMemory = { global: null, devices: {} };
  try {
    const raw = localStorage.getItem(VOLUME_MEMORY_KEY);
    if (!raw) return empty;
    const parsed = JSON.parse(raw) as { global?: unknown; devices?: unknown } | null;
    const devices: Record<string, number> = {};
    if (parsed && typeof parsed.devices === 'object' && parsed.devices !== null) {
      for (const [id, value] of Object.entries(parsed.devices as Record<string, unknown>)) {
        const percent = readPercent(value);
        if (id && percent !== null) devices[id] = percent;
      }
    }
    return { global: readPercent(parsed?.global), devices };
  } catch {
    return empty;
  }
}

function writeVolumeMemory(memory: AirplayVolumeMemory): void {
  try {
    localStorage.setItem(
      VOLUME_MEMORY_KEY,
      JSON.stringify({ global: memory.global, devices: memory.devices }),
    );
  } catch {
    // 隐私模式或配额满时静默失败：音量记忆只是锦上添花。
  }
}

/** 上次记住的全局投送音量（0–100），没有记录时返回 null。 */
export function rememberedAirplayVolume(): number | null {
  return readVolumeMemory().global;
}

/** 上次记住的某台设备音量（0–100），没有记录时返回 null。 */
export function rememberedAirplayDeviceVolume(deviceId: string): number | null {
  const id = typeof deviceId === 'string' ? deviceId.trim() : '';
  if (!id) return null;
  return readVolumeMemory().devices[id] ?? null;
}

/** 记住全局投送音量，供下次投送恢复。 */
export function rememberAirplayVolume(percent: number): void {
  const value = readPercent(percent);
  if (value === null) return;
  const memory = readVolumeMemory();
  memory.global = value;
  writeVolumeMemory(memory);
}

/** 记住某台设备的投送音量，供下次投送恢复。 */
export function rememberAirplayDeviceVolume(deviceId: string, percent: number): void {
  const id = typeof deviceId === 'string' ? deviceId.trim() : '';
  const value = readPercent(percent);
  if (!id || value === null) return;
  const memory = readVolumeMemory();
  memory.devices[id] = value;
  writeVolumeMemory(memory);
}

/**
 * 忘记若干设备的单台音量覆盖（P2-51）：全局滑杆生效后调用，
 * 让这些设备下次按全局值恢复，而不是被旧的单台值拉回去。
 */
export function forgetAirplayDeviceVolumes(deviceIds: readonly string[]): void {
  if (deviceIds.length === 0) return;
  const memory = readVolumeMemory();
  let changed = false;
  for (const deviceId of deviceIds) {
    const id = typeof deviceId === 'string' ? deviceId.trim() : '';
    if (id && Object.prototype.hasOwnProperty.call(memory.devices, id)) {
      delete memory.devices[id];
      changed = true;
    }
  }
  if (changed) writeVolumeMemory(memory);
}

/**
 * 清空本地状态（不向宿主发任何指令，仅测试/调试或宿主重启时用）。
 */
export function resetAirplayState(): void {
  snapshot = emptySnapshot();
  emit();
}

// ── 延迟调节（接收端缓冲）───────────────────────────────────────────────────────────────
/**
 * AirPlay 2 的接收端缓冲延迟（毫秒）：越小越跟手，但网络抖动大时接收端容易欠载断续。
 * 数值由页面记在 localStorage（宿主 settings.json 的 schema 是固定的，不去动它），
 * 每次启动/改动都下发给宿主；宿主在「下一次建立连接」时使用，正在投送的会话不变。
 */
const LATENCY_KEY = 'zilux2.airplayLatencyMs';
/** 与宿主默认值一致：120ms 是实时档（airflash 的 realtime profile 也是这个数）。 */
const LATENCY_DEFAULT_MS = 120;
/** AP2 SETUP 允许的范围（宿主侧同样钳制 100–600ms）。 */
export const AIRPLAY_LATENCY_MIN = 100;
export const AIRPLAY_LATENCY_MAX = 600;
/** 每次点击 ± 的步进。 */
export const AIRPLAY_LATENCY_STEP = 20;

/** 当前设定的延迟（毫秒，已钳制并按步进取整）。 */
export function airplayLatencyMs(): number {
  try {
    const raw = localStorage.getItem(LATENCY_KEY);
    if (!raw) return LATENCY_DEFAULT_MS;
    const value = Number(raw);
    return clampLatency(value);
  } catch {
    return LATENCY_DEFAULT_MS;
  }
}

function clampLatency(milliseconds: number): number {
  if (!Number.isFinite(milliseconds)) return LATENCY_DEFAULT_MS;
  const clamped = Math.min(AIRPLAY_LATENCY_MAX, Math.max(AIRPLAY_LATENCY_MIN, milliseconds));
  return Math.round(clamped / AIRPLAY_LATENCY_STEP) * AIRPLAY_LATENCY_STEP;
}

/**
 * 设置延迟并下发给宿主。
 * 只有一台设备在投送时按该设备下发（宿主按设备记忆，换设备不互相覆盖）；
 * 否则写全局默认值，对下一次连接生效。
 * 返回实际生效的数值（钳制/取整之后），调用方据此刷新界面。
 */
export function setAirplayLatency(milliseconds: number): number {
  const value = clampLatency(milliseconds);
  try {
    localStorage.setItem(LATENCY_KEY, String(value));
  } catch {
    // 隐私模式/配额满：只在本次会话有效
  }
  const sole = snapshot.actives.length === 1 ? snapshot.actives[0].id : '';
  send('latency', sole ? { value, deviceId: sole } : { value });
  return value;
}

/** 把手记住的延迟同步给宿主（宿主重启后内存值回到 300ms，页面负责重新下发）。 */
export function syncAirplayLatency(): void {
  if (!hostAvailable()) return;
  send('latency', { value: airplayLatencyMs() });
}

// ── 本机缓冲目标（jitter buffer）──────────────────────────────────────────────────────────
/**
 * 采集线程提前于发包时钟保留的音频量（毫秒）。和上面的「接收端延迟」是两件事：
 * - 接收端延迟在 SETUP 时写进 latencyMin/latencyMax，改动只在下次连接生效；
 * - 本机缓冲是流式管线自己的水位，改小更跟手、抗抖动更差，宿主立即生效。
 * 数值同样存 localStorage，面板打开时重新下发。
 */
const BUFFER_KEY = 'zilux2.airplayBufferMs';
export const AIRPLAY_BUFFER_MIN = 30;
export const AIRPLAY_BUFFER_MAX = 400;
export const AIRPLAY_BUFFER_STEP = 20;
/** 与宿主 AirPlayStreamer.DefaultBufferTargetMilliseconds 一致：实时档从 60ms 起步。 */
export const AIRPLAY_BUFFER_DEFAULT = 60;

function clampBuffer(milliseconds: number): number {
  if (!Number.isFinite(milliseconds)) return AIRPLAY_BUFFER_DEFAULT;
  const clamped = Math.min(AIRPLAY_BUFFER_MAX, Math.max(AIRPLAY_BUFFER_MIN, milliseconds));
  return Math.round(clamped / AIRPLAY_BUFFER_STEP) * AIRPLAY_BUFFER_STEP;
}

/** 当前设定的本机缓冲（毫秒，已钳制并按步进取整）。 */
export function airplayBufferTargetMs(): number {
  try {
    const raw = localStorage.getItem(BUFFER_KEY);
    if (!raw) return AIRPLAY_BUFFER_DEFAULT;
    return clampBuffer(Number(raw));
  } catch {
    return AIRPLAY_BUFFER_DEFAULT;
  }
}

/** 设置本机缓冲并立即下发给宿主（运行中的会话也生效）。返回实际生效值。 */
export function setAirplayBufferTarget(milliseconds: number): number {
  const value = clampBuffer(milliseconds);
  try {
    localStorage.setItem(BUFFER_KEY, String(value));
  } catch {
    // 隐私模式/配额满：只在本次会话有效
  }
  send('bufferTarget', { value });
  // 手动拖动即视为接管：宿主收到 bufferTarget 会把自适应关掉，页面记住同一个决定。
  try {
    localStorage.setItem('zilux2.airplayAutoBuffer', '0');
  } catch {
    // 忽略存储失败
  }
  return value;
}

/** 把记住的本机缓冲同步给宿主（宿主重启后回到默认值）。 */
export function syncAirplayBufferTarget(): void {
  if (!hostAvailable()) return;
  send('bufferTarget', { value: airplayBufferTargetMs() });
}

// ── 自适应缓冲开关 ─────────────────────────────────────────────────────────────────────
/**
 * 开启后宿主以设定值为起点，按实测 underrun 自动抬高水位（+20ms）、稳定 10 秒再回落（−10ms）。
 * 手动拖动滑杆会自动关掉它（手动优先），所以开关状态要和滑杆一起显示。
 */
const AUTO_BUFFER_KEY = 'zilux2.airplayAutoBuffer';
export const AIRPLAY_AUTO_BUFFER_DEFAULT = true;

/** 当前是否让宿主自适应缓冲。 */
export function airplayAutoBuffer(): boolean {
  try {
    const raw = localStorage.getItem(AUTO_BUFFER_KEY);
    if (raw === null) return AIRPLAY_AUTO_BUFFER_DEFAULT;
    return raw !== '0' && raw !== 'false';
  } catch {
    return AIRPLAY_AUTO_BUFFER_DEFAULT;
  }
}

/** 切换自适应缓冲并立即下发。 */
export function setAirplayAutoBuffer(enabled: boolean): boolean {
  try {
    localStorage.setItem(AUTO_BUFFER_KEY, enabled ? '1' : '0');
  } catch {
    // 忽略存储失败
  }
  send('autoBuffer', { enabled });
  return enabled;
}

/** 把记住的开关状态同步给宿主（宿主默认开启）。 */
export function syncAirplayAutoBuffer(): void {
  if (!hostAvailable()) return;
  send('autoBuffer', { enabled: airplayAutoBuffer() });
}

// ── 一次性迁移到实时档 ─────────────────────────────────────────────────────────────────
/**
 * 旧档位是 300ms 接收端缓冲 + 200ms 本机缓冲（端到端约 500ms），而且拖过缓冲滑杆会把自适应关掉，
 * 于是水位永远停在 200 不再跟随实测抖动。实时档是 120ms + 60ms 起步、自适应打开（宿主按 underrun
 * 自己抬水位）。迁移只做一次：之后用户改的数字一律以他的为准，不再覆盖。
 */
const REALTIME_MIGRATION_KEY = 'zilux2.airplayRealtimeProfile.v1';

function migrateToRealtimeProfile(): void {
  try {
    if (localStorage.getItem(REALTIME_MIGRATION_KEY)) return;
    localStorage.setItem(LATENCY_KEY, String(LATENCY_DEFAULT_MS));
    localStorage.setItem(BUFFER_KEY, String(AIRPLAY_BUFFER_DEFAULT));
    localStorage.setItem(AUTO_BUFFER_KEY, '1');
    localStorage.setItem(REALTIME_MIGRATION_KEY, '1');
  } catch {
    // 隐私模式/配额满：本次会话直接用默认值
  }
}

migrateToRealtimeProfile();

/** AirPlay/RAOP 投送单例：UI 与宿主之间的唯一入口。 */
/**
 * 切换投送音源：'app' = 本软件音频，'system' = 整台电脑，'process' = 指定进程，
 * 'mirror' = 本机与投送同时出声（本机那一路按接收端延迟对齐）。
 * 音源在宿主起流时绑定，所以正在投送时宿主会把受影响的接收端重连一次（会有一拍静音）。
 */
export function setAirplayMirrorTrim(milliseconds: number): boolean {
  const value = Math.max(-400, Math.min(400, Math.round(milliseconds)));
  if (!hostAvailable()) {
    commit({ mirrorTrimMs: value });
    return false;
  }

  const ok = send('mirrorTrim', { milliseconds: value });
  if (ok) {
    commit({ mirrorTrimMs: value });
  }
  return ok;
}

export function setAirplayCaptureSource(mode: AirplayCaptureMode, processId = 0): boolean {
  const normalized = mode === 'process' ? Math.max(0, Math.round(processId)) : 0;
  if (!hostAvailable()) {
    commit({ captureMode: mode, captureProcessId: normalized });
    return false;
  }

  const ok = send('captureSource', { mode, processId: normalized });
  if (ok) {
    commit({ captureMode: mode, captureProcessId: normalized });
  }
  return ok;
}

/** 拉取「可以被单独投送的 App」列表；结果走 subscribeAirplayAudioApps。 */
export function listAirplayAudioApps(): boolean {
  if (!hostAvailable()) return false;
  ensureListening();
  return send('listAudioApps');
}

/** 订阅可投送的 App 列表（event 'audioApps'）。 */
export function subscribeAirplayAudioApps(
  listener: (apps: readonly AirplayAudioApp[]) => void,
): () => void {
  subscriptionDisposed = false;
  ensureListening();
  audioAppListeners.add(listener);
  return () => {
    audioAppListeners.delete(listener);
  };
}

/** 订阅接收端发来的遥控命令（Siri / 手机遥控，event 'airplayCommand'）。 */
export function subscribeAirplayOccupancy(
  listener: (occupied: boolean) => void,
): () => void {
  subscriptionDisposed = false;
  ensureListening();
  occupancyListeners.add(listener);
  return () => {
    occupancyListeners.delete(listener);
  };
}

export function subscribeAirplayCommands(
  listener: (command: AirplayRemoteCommand) => void,
): () => void {
  subscriptionDisposed = false;
  ensureListening();
  commandListeners.add(listener);
  return () => {
    commandListeners.delete(listener);
  };
}

/** 订阅接收端回读的播放状态（event 'airplayPlaybackState'）。 */
export function subscribeAirplayPlaybackState(
  listener: (state: AirplayPlaybackState) => void,
): () => void {
  subscriptionDisposed = false;
  ensureListening();
  stateListeners.add(listener);
  return () => {
    stateListeners.delete(listener);
  };
}

export const airplay = {
  hostAvailable,
  subscribe: subscribeAirplay,
  getSnapshot: getAirplaySnapshot,
  scan: scanAirplay,
  stopScan: stopAirplayScan,
  connect: connectAirplay,
  cancelConnect: cancelAirplayConnect,
  submitPin: submitAirplayPin,
  disconnect: disconnectAirplay,
  disconnectDevice: disconnectAirplayDevice,
  setVolume: setAirplayVolume,
  setDeviceVolume: setAirplayDeviceVolume,
  latencyMs: airplayLatencyMs,
  setLatency: setAirplayLatency,
  syncLatency: syncAirplayLatency,
  bufferTargetMs: airplayBufferTargetMs,
  setBufferTarget: setAirplayBufferTarget,
  syncBufferTarget: syncAirplayBufferTarget,
  autoBuffer: airplayAutoBuffer,
  setAutoBuffer: setAirplayAutoBuffer,
  syncAutoBuffer: syncAirplayAutoBuffer,
  setCaptureSource: setAirplayCaptureSource,
  setMirrorTrim: setAirplayMirrorTrim,
  listAudioApps: listAirplayAudioApps,
  subscribeAudioApps: subscribeAirplayAudioApps,
  subscribeCommands: subscribeAirplayCommands,
  subscribePlaybackState: subscribeAirplayPlaybackState,
  subscribeOccupancy: subscribeAirplayOccupancy,
  subscribeStats: subscribeAirplayStats,
  requestStats: requestAirplayStats,
  reset: resetAirplayState,
  dispose: disposeAirplaySubscription,
};
