import { getSettings, onSettingsChange } from './settings';
import { onPlayer, playerState, type PlayerState } from '../ui/player';
import { currentLyricDoc, loadLyricDoc, onLyricMatch, type LyricDoc } from '../ui/lyrics';
import { audioSpectrum } from './audioTap';
import { onlineInfo } from '../online/client';
import { availableLumiereModes } from '../ui/lyricEffectRegistry';
import { host } from './bridge';

let installed = false;
let latest: PlayerState | null = null;
let sentAt = 0;
let timer = 0;
let requestedDocKey = '';
let pump = 0;
/** 手机遥控开启时宿主告知「手机端正在看歌词效果舞台」：此时即使 OBS 输出没开也要持续发布直播帧。 */
let remoteLive = false;

function publishingEnabled(): boolean {
  return remoteLive || getSettings().liveLyrics.enabled;
}

/**
 * 直播输出不另造皮肤：它只把主窗口的真实歌词文档、播放时钟和外观设置交给
 * 已有的 backgroundLyrics 渲染器。因此这里保留完整 LyricDoc（含逐字、制作信息、
 * 翻译、背景人声等），不筛选歌词行，也不向页面发送主程序 UI。
 */
export const LIVE_STYLE_KEYS = [
  'zilux2.lumiere', 'zilux2.lyricsBg', 'zilux2.lyricStyle', 'zilux2.lyricGrow',
  'zilux2.lyricUnsung', 'zilux2.lyricSolid', 'zilux2.lyricText', 'zilux2.lyricOffsets',
  'zilux2.lyricManual', 'zilux2.lyricTranslation', 'zilux2.lyricFont', 'zilux2.lyricFonts',
  'zilux2.lyricVisualizer', 'zilux2.lyricVisualizerPrefs', 'zilux2.am-settings',
  'zilux2.huayu.settings', 'zilux2.overlapSettings', 'zilux2.roomStyle', 'zilux2.vinylStyle',
  'zilux2.wenflash.entry', 'zilux2.wenflashPresets', 'zilux2.wenflash.fxSnapshot.v1',
  'zilux2.zhaixing.galaxy', 'zilux2.zhiye.settings', 'zilux2.candy', 'zilux2.pixel', 'zilux2.signal',
  'zilux2.sakura', 'zilux2.flowSettings', 'zilux2.flowUpcoming', 'zilux2.accentColor', 'zilux2.toss.settings',
  'zilux2.kinetic.settings', 'zilux2.inkflight.settings',
  'zilux2.moonfall.settings', 'zilux2.sandglint.settings', 'zilux2.flow.fxSnapshot.v1',
  'zilux2.flowRotation.v1', 'zilux2.lyric.transparency', 'zilux2.amLyricsVisible',
] as const;

const LIVE_MODE_FONT_PREFIX = 'zilux2.lyricFont.mode.';
const LIVE_MODE_TEXT_PREFIX = 'zilux2.lyricText.';
const LIVE_STYLE_DYNAMIC_PREFIXES = [LIVE_MODE_FONT_PREFIX, LIVE_MODE_TEXT_PREFIX] as const;
// 已下线效果（时之狭间 / 声压 / 长镜流诗）的旧键也要在快照里发 null，让输出端清掉残留。
const LIVE_RETIRED_STYLE_MODE_IDS = ['shijian', 'poem', 'pressure'] as const;
// 各播放效果的字体与纯字调参都是独立键。模式 id 来自插件注册表（当前装着哪些效果就同步哪些），
// 内核不再写死效果名单；每次取快照时现算，插件启停后键集合跟着变。
function liveDynamicStyleKeys(): string[] {
  const ids = new Set<string>(availableLumiereModes().map((mode) => mode.id).filter((id) => id !== 'off'));
  for (const id of LIVE_RETIRED_STYLE_MODE_IDS) ids.add(id);
  return [...ids].flatMap((mode) => [`${LIVE_MODE_FONT_PREFIX}${mode}`, `${LIVE_MODE_TEXT_PREFIX}${mode}`]);
}
let lastLiveDynamicStyleKeys = new Set<string>();

function currentDynamicStyleKeys(): Set<string> {
  const keys = new Set<string>();
  try {
    const storage = window.localStorage;
    if (typeof storage.key !== 'function') return keys;
    for (let index = 0; index < storage.length; index += 1) {
      const key = storage.key(index);
      if (key && LIVE_STYLE_DYNAMIC_PREFIXES.some((prefix) => key.startsWith(prefix))) keys.add(key);
    }
  } catch { /* 存储不可用时仍由固定模式列表兜底 */ }
  return keys;
}

function styleSnapshot(): Record<string, string | null> {
  const styles: Record<string, string | null> = {};
  const dynamicKeys = currentDynamicStyleKeys();
  const keys = new Set<string>([
    ...LIVE_STYLE_KEYS,
    ...liveDynamicStyleKeys(),
    ...lastLiveDynamicStyleKeys,
    ...dynamicKeys,
  ]);
  lastLiveDynamicStyleKeys = dynamicKeys;
  for (const key of keys) {
    try {
      const value = window.localStorage.getItem(key);
      // null 表示主窗口已恢复默认，输出端必须删除旧键，不能继续沿用上一次的效果参数。
      styles[key] = value;
    } catch { /* 存储不可用时，宿主窗口仍共享同源存储 */ }
  }
  return styles;
}

/**
 * 播放器恢复上次会话时，曲目里的封面地址可能仍指向上一次运行的临时回环端口。
 * 直播输出跨进程后必须改写到本机当前在线代理，否则浏览器源加载封面会被拒绝连接。
 */
function freshLiveTrack(track: PlayerState['track']): PlayerState['track'] {
  if (!track?.cover) return track;
  const info = onlineInfo();
  if (!info || info.port <= 0 || !info.token) return track;
  try {
    const url = new URL(track.cover, window.location.origin);
    if (!url.pathname.endsWith('/api/cover')) return track;
    const source = url.searchParams.get('source');
    const key = url.searchParams.get('key');
    if (!source || !key) return track;
    const query = new URLSearchParams({ source, key, token: info.token });
    const cover = `http://127.0.0.1:${info.port}/api/cover?${query.toString()}`;
    return cover === track.cover ? track : { ...track, cover };
  } catch {
    return track;
  }
}

function publish(): void {
  const host = (window as Window & { chrome?: { webview?: { postMessage: (message: unknown) => void } } }).chrome?.webview;
  if (!host || !latest) return;
  const config = getSettings().liveLyrics;
  const track = freshLiveTrack(latest.track);
  const key = track ? `${track.source}:${String(track.id)}` : '';
  const shared = currentLyricDoc();
  const doc: LyricDoc | null = key && shared && shared.trackKey === key ? shared : null;
  if (key && !doc && requestedDocKey !== key) {
    requestedDocKey = key;
    // 独立开启直播时主界面的歌词页可能从未打开；用真实歌词加载器取同一份文档。
    void loadLyricDoc(track!).then(() => schedule(20)).catch(() => { requestedDocKey = ''; });
  }
  if (doc) requestedDocKey = '';
  const spectrum = audioSpectrum();
  // 浏览器源只能拿到这一份 JSON。顶层 sentAt 同时用于去重和到达时钟的帧龄补偿，
  // 不能再在 media 里放另一份（或漏放）时间戳。发送前取一次，整帧共用同一个时刻。
  const sentAtMs = Date.now();
  host.postMessage({
    v: 1,
    type: 'liveLyricsState',
    state: {
      version: 2,
      sentAt: sentAtMs,
      media: {
        playing: latest.playing, positionMs: latest.positionMs, durationMs: latest.durationMs,
        rate: latest.rate, queue: latest.queue, queueIndex: latest.index,
        streamInfo: latest.streamInfo ?? null, streamQuality: latest.streamQuality ?? '',
        spectrum: spectrum?.bands ?? [], level: spectrum?.level ?? 0,
        transitioning: false, transitionRemainingMs: 0,
      },
      track, doc, styles: styleSnapshot(),
      output: { width: config.width, height: config.height, background: config.background, solidColor: config.solidColor },
    },
  });
  sentAt = performance.now();
}

function schedule(delay = 120): void {
  if (timer) return;
  timer = window.setTimeout(() => {
    timer = 0;
    if (!publishingEnabled() || !latest) return;
    try {
      publish();
    } catch (err) {
      console.warn('[live-lyrics] state publish failed', err);
    }
  }, delay);
}

/** 主窗口侧只读发布器。关闭直播歌词后不再向宿主发送任何帧。 */
export function installLiveLyricsPublisher(): void {
  if (installed) return;
  installed = true;
  onPlayer((state) => {
    latest = state;
    if (!publishingEnabled()) return;
    const wait = Math.max(0, 140 - (performance.now() - sentAt));
    schedule(wait);
  });
  onSettingsChange(() => schedule(30));
  onLyricMatch(() => schedule(20));
  // 手机遥控 / 歌词效果舞台：宿主在开关打开、页面重载与 ready 后都会同步这一标记。
  host.onMessage((message) => {
    if (message.type !== 'host' || message.event !== 'remoteLive') return;
    const payload = message.payload as { enabled?: unknown } | undefined;
    const enabled = payload?.enabled === true;
    if (enabled === remoteLive) return;
    remoteLive = enabled;
    if (enabled) {
      latest = playerState();
      schedule(0);
    }
  });
  // 播放进度和过渡时钟不一定每秒都广播；直播输出始终以主播放器的当前快照为准。
  // 这样切歌、断点恢复或宿主重新连上后，不需要等下一次用户操作才会刷新画面。
  pump = window.setInterval(() => {
    if (!publishingEnabled()) return;
    latest = playerState();
    schedule(20);
  }, 250);
  void pump;
}
