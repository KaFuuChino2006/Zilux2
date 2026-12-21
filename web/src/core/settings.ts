/**
 * 设置状态（Settings v1）：宿主持久化 + 浏览器 localStorage 镜像。
 * 契约：docs/zilux2-settings-contract.md
 */
import { host, hostAvailable, type HostMessage, type UpdateMode } from './bridge';
import type { StreamQuality } from '../online/types';
import {
  DEFAULT_DAY_START_TIME,
  DEFAULT_NIGHT_START_TIME,
  formatClockMinutes,
  normalizeColorSchedule,
  parseClockMinutes,
} from './colorSchedule';

export type Theme = 'frost';
/** 界面明暗模式：system 跟随 Windows，schedule 按本地时间，sun 按所在地日出日落，light / dark 为手动指定。 */
export type ColorMode = 'system' | 'light' | 'dark' | 'schedule' | 'sun';
export const COLOR_MODES: readonly ColorMode[] = ['system', 'light', 'dark', 'schedule', 'sun'];
export const COLOR_MODE_LABELS: ReadonlyArray<readonly [ColorMode, string]> = [
  ['system', '跟随系统'],
  ['light', '浅色'],
  ['dark', '深色'],
  ['schedule', '自动定时'],
  ['sun', '跟随日出日落'],
];
/** 「跟随日出日落」的位置来源：auto=按公网出口 IP 粗定位；manual=用户从城市搜索结果中选定。 */
export type SunLocationSource = 'auto' | 'manual';
export const STREAM_QUALITIES = ['standard', 'high', 'lossless'] as const;
export type LyricsSize = 'small' | 'medium' | 'large';
/** 迷你播放器尺寸预设：compact=360×100、standard=420×120、wide=520×150。 */
export type MiniSize = 'compact' | 'standard' | 'wide';

/** 桌面歌词主行粗细。 */
export type DesktopLyricsWeight = 'normal' | 'semibold' | 'bold';
/** 桌面歌词样式：classic=原生三行；fan=悬浮扇形。 */
export type DesktopLyricsStyle = 'classic' | 'fan';
/**
 * 界面模板：standard=现有完整界面；fx=新界面样板（首版只保留底部播放条）。
 *
 * 两套模板共用同一个 App 实例与全部播放逻辑，切换只改 .app 上的 is-fx 类，
 * 因此切换不会中断播放/过渡，回到标准界面也是同一份状态。
 */
export type UiTemplate = 'standard' | 'fx';
export const UI_TEMPLATES: readonly UiTemplate[] = ['standard', 'fx'];
/** 右上角 × 的行为：tray=隐藏到托盘（默认）；exit=直接退出软件。 */
export type CloseAction = 'tray' | 'exit';
export const CLOSE_ACTIONS: readonly CloseAction[] = ['tray', 'exit'];
export const UI_TEMPLATE_LABELS: ReadonlyArray<readonly [UiTemplate, string]> = [
  ['standard', '标准界面'],
  ['fx', 'FX 界面'],
];
export const MINI_SIZES: readonly MiniSize[] = ['compact', 'standard', 'wide'];
export const MINI_SIZE_LABELS: ReadonlyArray<readonly [MiniSize, string]> = [
  ['compact', '小'],
  ['standard', '标准'],
  ['wide', '宽'],
];
/** 迷你窗口的像素尺寸（与宿主 MainWindow 的预设保持一致）。 */
export const MINI_SIZE_DIMS: Record<MiniSize, { width: number; height: number }> = {
  compact: { width: 360, height: 100 },
  standard: { width: 420, height: 120 },
  wide: { width: 520, height: 150 },
};
export type OnlineSourceId = 'netease' | 'qq' | (string & {});

/** 均衡器预设；gains 单位 dB，顺序同 EQ_BAND_FREQS。 */
export type EqPreset = 'flat' | 'pop' | 'rock' | 'jazz' | 'classical' | 'vocal' | 'bass';
export const EQ_BAND_FREQS = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000] as const;
export const EQ_PRESETS: Record<EqPreset, readonly number[]> = {
  flat: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  pop: [-1, 0, 2, 4, 4, 1, -1, -1, 0, 0],
  rock: [4, 3, 1, -1, -2, -1, 2, 3, 4, 3],
  jazz: [3, 2, 1, 2, -1, -1, 0, 1, 2, 3],
  classical: [4, 3, 2, 1, 0, 0, 0, 2, 3, 4],
  vocal: [-2, -1, 0, 2, 4, 4, 3, 1, 0, -1],
  bass: [6, 5, 4, 1, 0, 0, 0, 0, 0, 0],
};
export const EQ_PRESET_IDS = Object.keys(EQ_PRESETS) as EqPreset[];
export const EQ_PRESET_LABELS: Record<EqPreset, string> = {
  flat: '原声',
  pop: '流行',
  rock: '摇滚',
  jazz: '爵士',
  classical: '古典',
  vocal: '人声',
  bass: '低音',
};
export const EQ_GAIN_MIN = -12;
export const EQ_GAIN_MAX = 12;
export const FADE_MS = { min: 50, max: 3000, step: 10, fallback: 450 } as const;

/** 暂停淡出 / 开始播放淡入可分别设置。 */
export const FADE_OUT_MS = { min: 100, max: 3000, step: 50, fallback: 450 } as const;
export const FADE_IN_MS = { min: 100, max: 3000, step: 50, fallback: 450 } as const;
export const FADE_VOCAL_TAIL_MS = { min: 0, max: 3000, step: 100, fallback: 600 } as const;

/** 渐变曲线；exponential 在尾段下降更快，听感上更晚才「没声」。 */
export type FadeCurve = 'smooth' | 'linear' | 'exponential';

/** 睡眠定时到点前的渐弱时长（秒）可选档位；0 表示不渐弱。 */
export const SLEEP_FADE_SECONDS_CHOICES: readonly number[] = [0, 5, 10, 15, 30];

/** 本软件音频输出：跟随 Windows 默认设备，或固定到某个播放设备（宿主字段同名）。 */
export type AppOutputMode = 'system' | 'device';
export const APP_OUTPUT_MODES: readonly AppOutputMode[] = ['system', 'device'];

/** 睡眠定时到点后的动作。 */
export type SleepTimerAction = 'pause' | 'minimize' | 'exit';
export const SLEEP_TIMER_ACTIONS: readonly { value: SleepTimerAction; label: string }[] = [
  { value: 'pause', label: '暂停' },
  { value: 'minimize', label: '暂停并最小化' },
  { value: 'exit', label: '退出应用' },
];
const SLEEP_TIMER_ACTION_IDS = SLEEP_TIMER_ACTIONS.map((item) => item.value);

export const FADE_CURVES: readonly { value: FadeCurve; label: string }[] = [
  { value: 'smooth', label: '平滑' },
  { value: 'linear', label: '线性' },
  { value: 'exponential', label: '指数' },
];
const FADE_CURVE_IDS = FADE_CURVES.map((item) => item.value);

/* ---- 全局快捷键（Shortcuts v1，宿主注册结果走 bridge 的 shortcuts 事件） ---- */

/** 可配置的全局快捷键动作（与宿主 schema 的键名一致）。 */
export type ShortcutAction =
  | 'playPause'
  | 'prev'
  | 'next'
  | 'toggleWindow'
  | 'volumeUp'
  | 'volumeDown'
  | 'mute'
  | 'like'
  | 'mode'
  | 'mini'
  | 'desktopLyrics'
  | 'crossfade'
  | 'appOutput'
  | 'systemOutput';

export interface ShortcutsSettings {
  /** 全局开关：关闭后宿主注销全部组合。 */
  enabled: boolean;
  /** 系统媒体键（播放/暂停、上一首、下一首）是否始终由 Zilux2 接管。 */
  alwaysHandleMediaKeys: boolean;
  /** 空字符串表示该条不绑定。 */
  playPause: string;
  prev: string;
  next: string;
  toggleWindow: string;
  volumeUp: string;
  volumeDown: string;
  mute: string;
  like: string;
  mode: string;
  mini: string;
  desktopLyrics: string;
  crossfade: string;
  /** 本软件音频输出：在「跟随系统」与指定设备之间切换。 */
  appOutput: string;
  /** Windows 默认播放设备轮换（系统级，不影响本软件通道）。 */
  systemOutput: string;
}

/** 桌面音乐/音频胶囊（宿主 Acrylic OSD）。 */
export interface OsdSettings {
  /** 总开关：关闭后不再弹出胶囊，也不再接管系统音量键。 */
  enabled: boolean;
  /** 歌曲胶囊悬停后展开上一首/播放暂停/下一首/进度控制。 */
  hoverControls: boolean;
  /** 歌曲胶囊显示当前歌词而非只在展开后显示。 */
  showLyrics: boolean;
  /** 歌曲胶囊显示系统输出频谱；WASAPI 不可用时宿主自动隐藏。 */
  showSpectrum: boolean;
  /** 接管系统音量/静音键并显示 Zilux2 的系统主音量 HUD；关闭后使用 Windows 原生反馈。 */
  systemVolumeKeys: boolean;
  /** 检测到全屏应用时暂时隐藏胶囊（不改变音量和播放）。 */
  avoidFullscreen: boolean;
  /** 允许胶囊出现在截图、录屏与直播画面中；默认隐藏。开启时改用常驻玻璃底色，不再实时取景桌面。 */
  showInScreenshots: boolean;
  /** 普通歌曲/过渡提示自动收起前保持可见的毫秒数（1500..6000）。 */
  holdMs: number;
}

/** 四条可配置的全局快捷键（顺序即设置页展示顺序）。 */
export const SHORTCUT_ACTIONS: readonly ShortcutAction[] = [
  'playPause',
  'prev',
  'next',
  'toggleWindow',
  'volumeUp',
  'volumeDown',
  'mute',
  'like',
  'mode',
  'mini',
  'desktopLyrics',
  'crossfade',
  'appOutput',
  'systemOutput',
];

/** 设置页展示用的标签与说明。 */
export const SHORTCUT_LABELS: Record<ShortcutAction, { label: string; hint: string }> = {
  playPause: { label: '播放 / 暂停', hint: '播放或暂停当前歌曲，应用在后台时也生效' },
  prev: { label: '上一首', hint: '切到当前播放队列的上一首' },
  next: { label: '下一首', hint: '切到当前播放队列的下一首' },
  toggleWindow: { label: '显示 / 隐藏窗口', hint: '窗口最小化到托盘后也能一键呼出' },
  volumeUp: { label: '音量加', hint: '每次 +5%，应用在后台也生效' },
  volumeDown: { label: '音量减', hint: '每次 −5%' },
  mute: { label: '静音 / 取消静音', hint: '和播放条上的音量键等效' },
  like: { label: '收藏当前歌曲', hint: '加入「我喜欢的音乐」；本地歌曲不支持' },
  mode: { label: '切换播放模式', hint: '列表循环 → 单曲循环 → 随机播放' },
  mini: { label: '迷你播放器', hint: '进入 / 退出迷你模式' },
  desktopLyrics: { label: '桌面歌词', hint: '开关独立歌词窗口' },
  crossfade: { label: '无缝衔接', hint: '临时开关自动过渡（与设置里的开关同步）' },
  appOutput: { label: '本软件输出', hint: '在「跟随系统」和设置里选定的播放设备之间切换' },
  systemOutput: { label: '系统输出轮换', hint: '切换 Windows 默认播放设备；参与轮换的设备在「系统音频」设置页勾选' },
};

/** 默认组合（与宿主 Shortcuts v1 schema 的默认值保持一致）。 */
export const SHORTCUT_DEFAULTS: ShortcutsSettings = {
  enabled: true,
  alwaysHandleMediaKeys: true,
  playPause: 'Ctrl+Alt+Space',
  prev: 'Ctrl+Alt+Left',
  next: 'Ctrl+Alt+Right',
  toggleWindow: 'Ctrl+Alt+Z',
  volumeUp: '',
  volumeDown: '',
  mute: '',
  like: '',
  mode: '',
  mini: '',
  desktopLyrics: '',
  crossfade: '',
  appOutput: '',
  systemOutput: '',
};

const SHORTCUT_MODIFIERS = ['Ctrl', 'Alt', 'Shift', 'Win'] as const;
type ShortcutModifier = (typeof SHORTCUT_MODIFIERS)[number];

/** 修饰键别名 → 规范名（宿主 token 大小写不敏感）。 */
const SHORTCUT_MODIFIER_ALIASES: Record<string, ShortcutModifier> = {
  ctrl: 'Ctrl',
  control: 'Ctrl',
  alt: 'Alt',
  shift: 'Shift',
  win: 'Win',
  meta: 'Win',
  windows: 'Win',
};

/** 允许作为主键的 token（与宿主解析器同一套）。 */
const SHORTCUT_KEY_TOKENS: readonly string[] = [
  ...Array.from({ length: 26 }, (_, index) => String.fromCharCode(65 + index)),
  ...Array.from({ length: 10 }, (_, index) => String(index)),
  ...Array.from({ length: 24 }, (_, index) => `F${index + 1}`),
  'Space',
  'Tab',
  'Enter',
  'Esc',
  'Backspace',
  'Delete',
  'Insert',
  'Home',
  'End',
  'PageUp',
  'PageDown',
  'Up',
  'Down',
  'Left',
  'Right',
];

const SHORTCUT_KEY_ALIASES: Record<string, string> = {
  spacebar: 'Space',
  escape: 'Esc',
  return: 'Enter',
  del: 'Delete',
  ins: 'Insert',
  pgup: 'PageUp',
  pgdn: 'PageDown',
  arrowup: 'Up',
  arrowdown: 'Down',
  arrowleft: 'Left',
  arrowright: 'Right',
};

const SHORTCUT_KEY_LOOKUP = new Map<string, string>(
  SHORTCUT_KEY_TOKENS.map((token) => [token.toLowerCase(), token]),
);

/** 单个 token → 规范主键名；不是合法主键时返回 null。 */
function shortcutKeyToken(raw: string): string | null {
  // 空格键的 event.key 就是 ' '，trim 后为空，需要单独识别。
  if (raw === ' ') return 'Space';
  const lower = raw.trim().toLowerCase();
  if (!lower) return null;
  return SHORTCUT_KEY_ALIASES[lower] ?? SHORTCUT_KEY_LOOKUP.get(lower) ?? null;
}

/** 宿主设置快照里是否带 shortcuts 段（旧宿主可能还没有）。 */
function hasShortcutsSection(raw: unknown): boolean {
  if (!raw || typeof raw !== 'object') return false;
  return Object.prototype.hasOwnProperty.call(raw, 'shortcuts');
}

/**
 * 校验并规范化快捷键串：`ctrl+alt+space` → `Ctrl+Alt+Space`，`a` → `A`。
 *
 * 规则（与宿主解析器一致）：
 * - 空串合法，表示「不绑定」；
 * - 可以只有 1 个主键（单键），也可以带任意个修饰键（Ctrl/Control/Alt/Shift/Win/Meta）；
 * - 主键白名单：A-Z、0-9、F1-F24、Space/Tab/Enter/Esc/Backspace/Delete/Insert/Home/End/PageUp/PageDown/Up/Down/Left/Right；
 * - 修饰键按 Ctrl → Alt → Shift → Win 顺序输出；非法串返回 fallback。
 */
export function normalizeShortcutBinding(value: unknown, fallback: string): string {
  if (typeof value !== 'string') return fallback;
  const trimmed = value.trim();
  if (!trimmed) return '';
  if (trimmed.length > 64) return fallback;
  const parts = trimmed.split('+').map((part) => part.trim()).filter(Boolean);
  if (parts.length === 0) return fallback;
  const modifiers = new Set<ShortcutModifier>();
  let key: string | null = null;
  for (const part of parts) {
    const modifier = SHORTCUT_MODIFIER_ALIASES[part.toLowerCase()];
    if (modifier) {
      modifiers.add(modifier);
      continue;
    }
    const token = shortcutKeyToken(part);
    // 未知 token，或出现第二个主键：整条串非法。
    if (!token || key !== null) return fallback;
    key = token;
  }
  if (!key) return fallback;
  return [...SHORTCUT_MODIFIERS.filter((modifier) => modifiers.has(modifier)), key].join('+');
}

/** 展示用：`Ctrl+Alt+Space` → `Ctrl + Alt + Space`；空串 → 空串。 */
export function formatShortcutForDisplay(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return '';
  return trimmed
    .split('+')
    .map((part) => part.trim())
    .filter(Boolean)
    .join(' + ');
}

/**
 * 把一次浏览器 keydown 转成组合串（供设置页录制使用）。
 *
 * 纯修饰键（Control/Alt/Shift/Meta 自身）返回 null；无法识别的主键返回 null。
 * 是否要求修饰键由调用方决定（这里不强制，便于提示「需要搭配修饰键」）。
 */
export function shortcutBindingFromEvent(event: KeyboardEvent): string | null {
  const key = shortcutKeyToken(event.key);
  if (!key) return null;
  const modifiers: string[] = [];
  if (event.ctrlKey) modifiers.push('Ctrl');
  if (event.altKey) modifiers.push('Alt');
  if (event.shiftKey) modifiers.push('Shift');
  if (event.metaKey) modifiers.push('Win');
  return [...modifiers, key].join('+');
}

export interface Settings {
  version: 1;
  general: {
    splash: boolean;
    /** 欢迎页称呼，留空只显示问候语。 */
    splashTitle: string;
    /** 启动画面副标题；空串隐藏。 */
    splashSubtitle: string;
    startMaximized: boolean;
    /** 开机自启（HKCU Run）；关闭时启动即注销注册项。 */
    autoLaunch: boolean;
    /** 开机自启时不显示主界面（只驻留托盘）；手动打开仍正常显示。 */
    autoStartHidden: boolean;
    /** 监控本地曲库文件夹（新增/删除实时同步）；关闭后需手动重新扫描。 */
    watchLocalFolder: boolean;
    /** Windows 系统媒体控制（任务栏媒体弹窗/音量键旁卡片）。 */
    mediaSession: boolean;
    /** 桌面歌词独立窗口（无边框、置顶、可拖动）。 */
    desktopLyrics: boolean;
    /** 锁定后鼠标穿透；解锁后可拖动。 */
    desktopLyricsLocked: boolean;
    /** 主行字号，28..64（默认 40）。 */
    desktopLyricsFontSize: number;
    /** 主行粗细。 */
    desktopLyricsWeight: DesktopLyricsWeight;
    /** 胶囊底色不透明度百分比，30..90（默认 40）。 */
    desktopLyricsBackdropOpacity: number;
    desktopLyricsTopmost: boolean;
    /** 桌面歌词样式：classic=原生三行；fan=悬浮扇形。 */
    desktopLyricsStyle: DesktopLyricsStyle;
    /** 悬浮扇形可见行数，5..15（默认 9）。 */
    desktopLyricsFanLines: number;
    /** 悬浮扇形卡片宽度 px，180..360（默认 240）。 */
    desktopLyricsFanWidth: number;
    /** 桌面背景歌词：把歌词页效果镜像到桌面壁纸层；开启期间软件内歌词页不显示歌词。 */
    backgroundLyrics: boolean;
    /** 桌面背景歌词铺在哪几块屏（宿主 DeviceName；空数组 = 只用主屏）。多选时每块屏各一块。 */
    backgroundLyricsScreens: string[];
    /** 「系统输出轮换」快捷键参与轮换的设备（端点 ID；空数组 = 全部活动设备）。 */
    systemOutputRotation: string[];
    /** 界面模板：standard=现有完整界面（默认）；fx=新界面样板，只保留底部播放条。 */
    uiTemplate: UiTemplate;
    /** 右上角 × 的行为：tray=隐藏到托盘继续播放（默认）；exit=直接退出软件。 */
    closeAction: CloseAction;
  };
  appearance: {
    theme: Theme;
    /** 明暗外观：默认跟随 Windows；与只作历史兼容的 theme（frost）互不影响。 */
    colorMode: ColorMode;
    /** 自动定时模式：本地时间，从该时刻起使用浅色（HH:mm）。 */
    dayStartTime: string;
    /** 自动定时模式：本地时间，从该时刻起使用深色（HH:mm）。 */
    nightStartTime: string;
    /** 跟随日出日落：按所在位置换算到本机时区的日出时刻（HH:mm）；空串=尚未取得。 */
    sunriseTime: string;
    /** 跟随日出日落：按所在位置换算到本机时区的日落时刻（HH:mm）；空串=尚未取得。 */
    sunsetTime: string;
    /** 日出日落所用的地点显示名；自动定位成功或手动搜索选定后写入。 */
    sunLocation: string;
    sunLocationSource: SunLocationSource;
    sunLatitude: number | null;
    sunLongitude: number | null;
    /** 最近一次成功取得日出日落预报的时间（ISO 8601，UTC）。 */
    sunUpdatedAt: string;
    reduceMotion: boolean;
    glow: boolean;
    lyricsSize: LyricsSize;
    /** 过滤歌词里的制作信息（作词/作曲/编曲/TME 版权声明等），默认开。 */
    hideCredits: boolean;
    /** 底部播放条常驻展开：开着时不再依赖鼠标悬停，播放条始终保持展开形态。 */
    playerBarExpanded: boolean;
    /** 迷你播放器尺寸预设。 */
    miniSize: MiniSize;
    /** 迷你播放器是否置顶。 */
    miniAlwaysOnTop: boolean;
    /** 页面切换与内容滚动时的运动模糊强度（px，0 = 关闭）。 */
    motionBlur: number;
  };
  playback: {
    defaultSource: OnlineSourceId;
    searchLimit: number;
    /** 空间里闲置（约 3 秒没动鼠标）且正在播放时，自动切到 3D 歌词界面，鼠标一动回磁贴 */
    /** 让 3D 画面随系统音频轻微呼吸；关闭后宿主停止推送音频特征（§10）。 */
    audioReactive: boolean;
    volume: number;
    /** 播放音质：standard=128k、high=320k、lossless=无损（宿主按平台能力自动降级）。 */
    quality: StreamQuality;
    /** 10 段均衡器：关闭时直通（全部 0dB）。 */
    eqEnabled: boolean;
    eqPreset: EqPreset;
    /** 各频段增益（dB，-12..12），顺序同 EQ_BAND_FREQS。 */
    eqGains: number[];
    /** 播放/暂停时做音量淡出淡入；关闭时保持原有的瞬时暂停。 */
    fadeEnabled: boolean;
    /** 旧版单一渐变时长（毫秒，50..3000）；新配置分别使用 fadeOutMs / fadeInMs。 */
    fadeMs: number;
    /** 暂停淡出时长（毫秒，100..3000）。 */
    fadeOutMs: number;
    /** 开始播放淡入时长（毫秒，100..3000）。 */
    fadeInMs: number;
    /** 渐变曲线：smooth 平滑 / linear 线性 / exponential 指数。 */
    fadeCurve: FadeCurve;
    /** 人声保留淡出：暂停时先压低低频与高频，让人声频段多停留一会儿。 */
    fadeVocal: boolean;
    /** 人声保留尾音（毫秒，0..3000）；淡出总时长 = fadeOutMs + 该值。 */
    fadeVocalTailMs: number;
    /** 睡眠定时到点前的音量渐弱时长（秒，0..60；0 表示不渐弱）。 */
    sleepFadeSeconds: number;
    /** 睡眠定时到点后的动作：pause 暂停 / minimize 暂停并最小化 / exit 退出应用。 */
    sleepAction: SleepTimerAction;
    /** 本软件音频输出：system = 跟随 Windows 默认设备；device = 固定到 appOutputDeviceId。 */
    appOutputMode: AppOutputMode;
    /** 浏览器 setSinkId 用的设备 deviceId；mode=device 时生效。 */
  appOutputDeviceId: string;
  /** 原生音频输出：由 Zilux2.exe 宿主直接渲染混音，采集软件可按 Zilux2 选择；关闭时走 WebView2 输出。 */
  appOutputNative: boolean;
  };
  shortcuts: ShortcutsSettings;
  osd: OsdSettings;
  downloads: {
    /** 下载目录；空字符串表示 Windows「音乐」目录。 */
    directory: string;
    /** 下载音质：standard=128k、high=320k、lossless=无损（平台/会员不支持时宿主自动降级）。 */
    quality: StreamQuality;
    /** 同时下载的任务数（1–4）；超出的任务会排队。 */
    maxConcurrent: number;
    /** 文件名模板：支持 {artist} {title} {id} {quality}。 */
    fileNameTemplate: string;
    /** 下载完成后自动打开文件所在文件夹。 */
    openFolderWhenDone: boolean;
  };
  updates: {
    /** 启动时自动检查 + 每 4 小时轮询 */
    autoCheck: boolean;
    /** auto=自动下载并在完成后提示安装；notify=只提示新版本与 Release 页 */
    mode: UpdateMode;
    /** 更新源 owner/repo；空字符串用编译期默认值 */
    repo: string;
    /** 检查更新/下载时直连 GitHub（绕过系统代理）；代理出口 IP 被限流时打开 */
    directConnection: boolean;
  };
  /** 直播歌词输出：独立渲染，不参与主界面歌词与音频。 */
  liveLyrics: {
    enabled: boolean;
    width: number;
    height: number;
    background: 'transparent' | 'solid' | 'green';
    solidColor: string;
  };
}

export type SettingsPatch = {
  general?: Partial<Settings['general']>;
  appearance?: Partial<Settings['appearance']>;
  playback?: Partial<Settings['playback']>;
  shortcuts?: Partial<Settings['shortcuts']>;
  osd?: Partial<Settings['osd']>;
  downloads?: Partial<Settings['downloads']>;
  updates?: Partial<Settings['updates']>;
  liveLyrics?: Partial<Settings['liveLyrics']>;
};

export const DEFAULT_SETTINGS: Settings = {
  version: 1,
  general: { splash: true, splashTitle: 'ZILUX2', splashSubtitle: 'Welcome', startMaximized: false, autoLaunch: false, autoStartHidden: true, watchLocalFolder: true, mediaSession: true, desktopLyrics: false, desktopLyricsLocked: false, desktopLyricsFontSize: 40, desktopLyricsWeight: 'normal', desktopLyricsBackdropOpacity: 40, desktopLyricsTopmost: true, desktopLyricsStyle: 'classic', desktopLyricsFanLines: 9, desktopLyricsFanWidth: 240, backgroundLyrics: false, backgroundLyricsScreens: [], systemOutputRotation: [], uiTemplate: 'standard', closeAction: 'tray' },
  appearance: {
    theme: 'frost',
    colorMode: 'system',
    dayStartTime: DEFAULT_DAY_START_TIME,
    nightStartTime: DEFAULT_NIGHT_START_TIME,
    sunriseTime: '',
    sunsetTime: '',
    sunLocation: '',
    sunLocationSource: 'auto',
    sunLatitude: null,
    sunLongitude: null,
    sunUpdatedAt: '',
    reduceMotion: false,
    glow: true,
    lyricsSize: 'medium',
    hideCredits: true,
    playerBarExpanded: false,
    miniSize: 'standard',
    miniAlwaysOnTop: true,
    motionBlur: 0,
  },
  playback: {
    defaultSource: 'netease',
    searchLimit: 20,
    audioReactive: true,
    volume: 0.72,
    quality: 'high',
    eqEnabled: false,
    eqPreset: 'flat',
    eqGains: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    fadeEnabled: true,
    fadeMs: FADE_MS.fallback,
    fadeOutMs: FADE_OUT_MS.fallback,
    fadeInMs: FADE_IN_MS.fallback,
    fadeCurve: 'smooth',
    fadeVocal: true,
    fadeVocalTailMs: FADE_VOCAL_TAIL_MS.fallback,
    sleepFadeSeconds: 15,
    sleepAction: 'pause',
  appOutputMode: 'system',
  appOutputDeviceId: '',
  appOutputNative: false,
  },
  shortcuts: { ...SHORTCUT_DEFAULTS },
  osd: {
    enabled: true,
    hoverControls: true,
    showLyrics: true,
    showSpectrum: true,
    systemVolumeKeys: true,
    avoidFullscreen: true,
    showInScreenshots: false,
    holdMs: 2800,
  },
  downloads: { directory: '', quality: 'high', maxConcurrent: 2, fileNameTemplate: '{artist} - {title}', openFolderWhenDone: false },
  updates: { autoCheck: true, mode: 'auto', repo: '', directConnection: false },
  liveLyrics: { enabled: false, width: 960, height: 300, background: 'transparent', solidColor: '#101014' },
};

const STORAGE_KEY = 'zilux2.settings';
const HOST_TIMEOUT_MS = 900;
const LOCAL_SAVE_DELAY = 200;

const THEMES: readonly Theme[] = ['frost'];
const LYRICS_SIZES: readonly LyricsSize[] = ['small', 'medium', 'large'];
const UPDATE_MODES: readonly UpdateMode[] = ['auto', 'notify'];
// 默认平台只校验非空字符串；具体可用平台由宿主 /api/sources 决定。
const SEARCH_LIMITS = [10, 20, 30] as const;

export type SettingsChangeOrigin = 'load' | 'local' | 'host' | 'reset';

export interface SettingsChangeMeta {
  origin: SettingsChangeOrigin;
  previous: Settings;
}

type Listener = (settings: Settings, meta: SettingsChangeMeta) => void;

let current: Settings = clone(DEFAULT_SETTINGS);
const listeners = new Set<Listener>();
let localSaveTimer = 0;
let hostListenerBound = false;
let pendingHostResolve: ((settings: Settings) => void) | null = null;
// Every field in Settings v1 is a scalar or a flat array. Keep only the
// latest local value of each field awaiting acknowledgement by the host.
const pendingHostPatches = new Map<keyof SettingsPatch, Map<string, unknown>>();
const sections = Object.keys(DEFAULT_SETTINGS).filter(key => key !== 'version') as Array<keyof SettingsPatch>;
let appliedOnce = false;

function sameValue(a: unknown, b: unknown): boolean {
  return a === b || (Array.isArray(a) && Array.isArray(b) && a.length === b.length
    && a.every((v, i) => v === b[i]));
}

function sameSection<T extends object>(a: T, b: T): boolean {
  for (const key in a) if (!sameValue(a[key], b[key])) return false;
  return true;
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function asObject(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function asBool(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

function asEnum<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value)
    ? (value as T)
    : fallback;
}

function asLimit(value: unknown): number {
  const numeric = typeof value === 'number' && Number.isFinite(value) ? Math.round(value) : NaN;
  return (SEARCH_LIMITS as readonly number[]).includes(numeric) ? numeric : DEFAULT_SETTINGS.playback.searchLimit;
}

function asVolume(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return DEFAULT_SETTINGS.playback.volume;
  return Math.round(Math.min(1, Math.max(0, value)) * 100) / 100;
}

function asFontSize(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return DEFAULT_SETTINGS.general.desktopLyricsFontSize;
  return Math.round(Math.min(64, Math.max(28, value)));
}

function asBackdropOpacity(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return DEFAULT_SETTINGS.general.desktopLyricsBackdropOpacity;
  return Math.round(Math.min(90, Math.max(30, value)));
}

/** 通用整数归一化：非法值回落默认值，其余四舍五入并夹到 [min, max]。 */
function asClampedInt(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.round(Math.min(max, Math.max(min, value)));
}

function asEqGains(value: unknown): number[] {
  const source = Array.isArray(value) ? value : [];
  return EQ_BAND_FREQS.map((_, index) => {
    const raw = source[index];
    if (typeof raw !== 'number' || !Number.isFinite(raw)) return 0;
    return Math.round(Math.max(EQ_GAIN_MIN, Math.min(EQ_GAIN_MAX, raw)));
  });
}

/** 设备 ID 数组（最多 32 项、每项 ≤512 字符、去重）；非数组回落空数组。 */
function asDeviceIdList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const result: string[] = [];
  for (const item of value) {
    if (result.length >= 32) break;
    if (typeof item !== 'string') continue;
    const text = item.trim();
    if (text && text.length <= 512 && !result.includes(text)) result.push(text);
  }
  return result;
}

type MsRange = { readonly min: number; readonly max: number; readonly step: number; readonly fallback: number };

function asMs(value: unknown, range: MsRange, fallback = range.fallback): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  const stepped = Math.round(value / range.step) * range.step;
  return Math.max(range.min, Math.min(range.max, stepped));
}

function asFadeMs(value: unknown): number {
  return asMs(value, FADE_MS);
}

function asShortcuts(value: Record<string, unknown>): ShortcutsSettings {
  return {
    enabled: asBool(value.enabled, SHORTCUT_DEFAULTS.enabled),
    alwaysHandleMediaKeys: asBool(
      value.alwaysHandleMediaKeys,
      SHORTCUT_DEFAULTS.alwaysHandleMediaKeys,
    ),
    playPause: normalizeShortcutBinding(value.playPause, SHORTCUT_DEFAULTS.playPause),
    volumeUp: normalizeShortcutBinding(value.volumeUp, ''),
    volumeDown: normalizeShortcutBinding(value.volumeDown, ''),
    mute: normalizeShortcutBinding(value.mute, ''),
    like: normalizeShortcutBinding(value.like, ''),
    mode: normalizeShortcutBinding(value.mode, ''),
    mini: normalizeShortcutBinding(value.mini, ''),
    desktopLyrics: normalizeShortcutBinding(value.desktopLyrics, ''),
    crossfade: normalizeShortcutBinding(value.crossfade, ''),
    prev: normalizeShortcutBinding(value.prev, SHORTCUT_DEFAULTS.prev),
    next: normalizeShortcutBinding(value.next, SHORTCUT_DEFAULTS.next),
    toggleWindow: normalizeShortcutBinding(value.toggleWindow, SHORTCUT_DEFAULTS.toggleWindow),
    appOutput: normalizeShortcutBinding(value.appOutput, ''),
    systemOutput: normalizeShortcutBinding(value.systemOutput, ''),
  };
}

/** 日出日落缓存独立于手动定时：缓存不完整时保留空串，由主题模块回退默认时段并在界面明示。 */
function normalizeSunAppearance(appearance: Record<string, unknown>): Pick<
  Settings['appearance'],
  'sunriseTime' | 'sunsetTime' | 'sunLocation' | 'sunLocationSource' | 'sunLatitude' | 'sunLongitude' | 'sunUpdatedAt'
> {
  const clock = (value: unknown): string => {
    const minutes = parseClockMinutes(value);
    return minutes === null ? '' : formatClockMinutes(minutes);
  };
  let sunriseTime = clock(appearance.sunriseTime);
  let sunsetTime = clock(appearance.sunsetTime);
  // 一次成功预报必须成对；单边或相同的时刻视为无效缓存，避免把半份数据当成真实日出日落。
  if (!sunriseTime || !sunsetTime || sunriseTime === sunsetTime) {
    sunriseTime = '';
    sunsetTime = '';
  }
  const coordinate = (value: unknown, limit: number): number | null => (
    typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= limit
      ? Math.round(value * 10000) / 10000
      : null
  );
  const sunLocation = typeof appearance.sunLocation === 'string'
    ? appearance.sunLocation.trim().slice(0, 80)
    : '';
  const sunLocationSource = asEnum(appearance.sunLocationSource, ['auto', 'manual'] as const, 'auto');
  let sunUpdatedAt = '';
  if (typeof appearance.sunUpdatedAt === 'string' && appearance.sunUpdatedAt.trim()) {
    const parsed = Date.parse(appearance.sunUpdatedAt);
    if (Number.isFinite(parsed)) sunUpdatedAt = new Date(parsed).toISOString();
  }
  if (!sunriseTime) sunUpdatedAt = '';
  return {
    sunriseTime,
    sunsetTime,
    sunLocation,
    sunLocationSource,
    sunLatitude: sunLocationSource === 'manual' ? coordinate(appearance.sunLatitude, 90) : null,
    sunLongitude: sunLocationSource === 'manual' ? coordinate(appearance.sunLongitude, 180) : null,
    sunUpdatedAt,
  };
}

/** 深度合并 + 白名单校验：未知字段忽略，非法值回落默认值。 */
export function normalizeSettings(raw: unknown): Settings {
  const root = asObject(raw);
  const general = asObject(root.general);
  const appearance = asObject(root.appearance);
  const playback = asObject(root.playback);
  const shortcuts = asObject(root.shortcuts);
  const osd = asObject(root.osd);
  const downloads = asObject(root.downloads);
  const updates = asObject(root.updates);
  const live = asObject(root.liveLyrics);

  return {
    version: 1,
    general: {
      splash: asBool(general.splash, DEFAULT_SETTINGS.general.splash),
      splashTitle: typeof general.splashTitle === 'string'
        ? general.splashTitle.slice(0, 48)
        : DEFAULT_SETTINGS.general.splashTitle,
      splashSubtitle: typeof general.splashSubtitle === 'string'
        ? general.splashSubtitle.slice(0, 48)
        : DEFAULT_SETTINGS.general.splashSubtitle,
      startMaximized: asBool(general.startMaximized, DEFAULT_SETTINGS.general.startMaximized),
      autoLaunch: asBool(general.autoLaunch, DEFAULT_SETTINGS.general.autoLaunch),
      autoStartHidden: asBool(general.autoStartHidden, DEFAULT_SETTINGS.general.autoStartHidden),
      watchLocalFolder: asBool(general.watchLocalFolder, DEFAULT_SETTINGS.general.watchLocalFolder),
      mediaSession: asBool(general.mediaSession, DEFAULT_SETTINGS.general.mediaSession),
      desktopLyrics: asBool(general.desktopLyrics, DEFAULT_SETTINGS.general.desktopLyrics),
      desktopLyricsLocked: asBool(general.desktopLyricsLocked, DEFAULT_SETTINGS.general.desktopLyricsLocked),
      desktopLyricsFontSize: asFontSize(general.desktopLyricsFontSize),
      desktopLyricsWeight: asEnum(general.desktopLyricsWeight, ['normal', 'semibold', 'bold'], DEFAULT_SETTINGS.general.desktopLyricsWeight),
      desktopLyricsBackdropOpacity: asBackdropOpacity(general.desktopLyricsBackdropOpacity),
      desktopLyricsTopmost: asBool(general.desktopLyricsTopmost, DEFAULT_SETTINGS.general.desktopLyricsTopmost),
      desktopLyricsStyle: asEnum(general.desktopLyricsStyle, ['classic', 'fan'], DEFAULT_SETTINGS.general.desktopLyricsStyle),
      desktopLyricsFanLines: asClampedInt(general.desktopLyricsFanLines, 5, 15, DEFAULT_SETTINGS.general.desktopLyricsFanLines),
      desktopLyricsFanWidth: asClampedInt(general.desktopLyricsFanWidth, 180, 360, DEFAULT_SETTINGS.general.desktopLyricsFanWidth),
      backgroundLyrics: asBool(general.backgroundLyrics, DEFAULT_SETTINGS.general.backgroundLyrics),
      backgroundLyricsScreens: asDeviceIdList(general.backgroundLyricsScreens),
      systemOutputRotation: asDeviceIdList(general.systemOutputRotation),
      uiTemplate: asEnum(general.uiTemplate, UI_TEMPLATES, DEFAULT_SETTINGS.general.uiTemplate),
      closeAction: asEnum(general.closeAction, CLOSE_ACTIONS, DEFAULT_SETTINGS.general.closeAction),
    },
    appearance: {
      theme: asEnum(appearance.theme, THEMES, DEFAULT_SETTINGS.appearance.theme),
      colorMode: asEnum(appearance.colorMode, COLOR_MODES, DEFAULT_SETTINGS.appearance.colorMode),
      ...normalizeColorSchedule(appearance.dayStartTime, appearance.nightStartTime),
      ...normalizeSunAppearance(appearance),
      reduceMotion: asBool(appearance.reduceMotion, DEFAULT_SETTINGS.appearance.reduceMotion),
      glow: asBool(appearance.glow, DEFAULT_SETTINGS.appearance.glow),
      lyricsSize: asEnum(appearance.lyricsSize, LYRICS_SIZES, DEFAULT_SETTINGS.appearance.lyricsSize),
      hideCredits: appearance.hideCredits !== false,
      playerBarExpanded: asBool(appearance.playerBarExpanded, DEFAULT_SETTINGS.appearance.playerBarExpanded),
      miniSize: asEnum(appearance.miniSize, MINI_SIZES, DEFAULT_SETTINGS.appearance.miniSize),
      miniAlwaysOnTop: asBool(appearance.miniAlwaysOnTop, DEFAULT_SETTINGS.appearance.miniAlwaysOnTop),
      motionBlur: asClampedInt(appearance.motionBlur, 0, 12, DEFAULT_SETTINGS.appearance.motionBlur),
    },
    playback: {
      defaultSource:
        typeof playback.defaultSource === 'string' && playback.defaultSource
          ? playback.defaultSource
          : DEFAULT_SETTINGS.playback.defaultSource,
      searchLimit: asLimit(playback.searchLimit),
      audioReactive: asBool(playback.audioReactive, DEFAULT_SETTINGS.playback.audioReactive),
      volume: asVolume(playback.volume),
      quality: asEnum(playback.quality, STREAM_QUALITIES, DEFAULT_SETTINGS.playback.quality),
      eqEnabled: asBool(playback.eqEnabled, DEFAULT_SETTINGS.playback.eqEnabled),
      eqPreset: asEnum(playback.eqPreset, EQ_PRESET_IDS, DEFAULT_SETTINGS.playback.eqPreset),
      eqGains: asEqGains(playback.eqGains),
      fadeEnabled: asBool(playback.fadeEnabled, DEFAULT_SETTINGS.playback.fadeEnabled),
      fadeMs: asFadeMs(playback.fadeMs),
      // 兼容旧配置：只有 fadeMs 时用它作为淡出/淡入的缺省值。
      fadeOutMs: asMs(playback.fadeOutMs ?? playback.fadeMs, FADE_OUT_MS),
      fadeInMs: asMs(playback.fadeInMs ?? playback.fadeMs, FADE_IN_MS),
      fadeCurve: asEnum(playback.fadeCurve, FADE_CURVE_IDS, DEFAULT_SETTINGS.playback.fadeCurve),
      fadeVocal: asBool(playback.fadeVocal, DEFAULT_SETTINGS.playback.fadeVocal),
      fadeVocalTailMs: asMs(playback.fadeVocalTailMs, FADE_VOCAL_TAIL_MS),
      sleepFadeSeconds: SLEEP_FADE_SECONDS_CHOICES.includes(Math.round(Number(playback.sleepFadeSeconds)))
        ? Math.round(Number(playback.sleepFadeSeconds))
        : DEFAULT_SETTINGS.playback.sleepFadeSeconds,
      sleepAction: asEnum(playback.sleepAction, SLEEP_TIMER_ACTION_IDS, DEFAULT_SETTINGS.playback.sleepAction),
      appOutputMode: asEnum(playback.appOutputMode, APP_OUTPUT_MODES, DEFAULT_SETTINGS.playback.appOutputMode),
    appOutputDeviceId:
      typeof playback.appOutputDeviceId === 'string' && playback.appOutputDeviceId.length <= 512
        ? playback.appOutputDeviceId.trim()
        : DEFAULT_SETTINGS.playback.appOutputDeviceId,
    appOutputNative: asBool(playback.appOutputNative, DEFAULT_SETTINGS.playback.appOutputNative),
    },
    shortcuts: asShortcuts(shortcuts),
    osd: {
      enabled: asBool(osd.enabled, DEFAULT_SETTINGS.osd.enabled),
      hoverControls: asBool(osd.hoverControls, DEFAULT_SETTINGS.osd.hoverControls),
      showLyrics: asBool(osd.showLyrics, DEFAULT_SETTINGS.osd.showLyrics),
      showSpectrum: asBool(osd.showSpectrum, DEFAULT_SETTINGS.osd.showSpectrum),
      systemVolumeKeys: asBool(osd.systemVolumeKeys, DEFAULT_SETTINGS.osd.systemVolumeKeys),
      avoidFullscreen: asBool(osd.avoidFullscreen, DEFAULT_SETTINGS.osd.avoidFullscreen),
      showInScreenshots: asBool(osd.showInScreenshots, DEFAULT_SETTINGS.osd.showInScreenshots),
      holdMs: asClampedInt(osd.holdMs, 1500, 6000, DEFAULT_SETTINGS.osd.holdMs),
    },
    downloads: {
      directory: typeof downloads.directory === 'string' ? downloads.directory.trim() : '',
      quality: asEnum(downloads.quality, STREAM_QUALITIES, DEFAULT_SETTINGS.downloads.quality),
      maxConcurrent:
        typeof downloads.maxConcurrent === 'number' && downloads.maxConcurrent >= 1 && downloads.maxConcurrent <= 4
          ? Math.round(downloads.maxConcurrent)
          : DEFAULT_SETTINGS.downloads.maxConcurrent,
      fileNameTemplate: (() => {
        const template = typeof downloads.fileNameTemplate === 'string' ? downloads.fileNameTemplate.trim() : '';
        const hasToken = /\{(artist|title|id|quality)\}/.test(template);
        return template && template.length <= 120 && hasToken ? template : DEFAULT_SETTINGS.downloads.fileNameTemplate;
      })(),
      openFolderWhenDone: asBool(downloads.openFolderWhenDone, DEFAULT_SETTINGS.downloads.openFolderWhenDone),
    },
    updates: {
      autoCheck: asBool(updates.autoCheck, DEFAULT_SETTINGS.updates.autoCheck),
      mode: asEnum(updates.mode, UPDATE_MODES, DEFAULT_SETTINGS.updates.mode),
      repo: typeof updates.repo === 'string' ? updates.repo.trim() : '',
      directConnection: asBool(updates.directConnection, DEFAULT_SETTINGS.updates.directConnection),
    },
    liveLyrics: {
      enabled: asBool(live.enabled, false),
      width: asClampedInt(live.width, 480, 3840, 960),
      height: asClampedInt(live.height, 160, 2160, 300),
      background: asEnum(live.background, ['transparent', 'solid', 'green'] as const, 'transparent'),
      solidColor: typeof live.solidColor === 'string' && /^#[0-9a-fA-F]{6}$/.test(live.solidColor) ? live.solidColor : '#101014',
    },
  };
}

export function getSettings(): Settings {
  return current;
}

export function onSettingsChange(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** 应用设置到文档（歌词字号/减少动效/光晕/播放条）并广播；origin 供界面判断是否需要整体回读。 */
export function applySettings(next: Settings, origin: SettingsChangeOrigin = 'local'): void {
  const previous = current;
  const initial = !appliedOnce;
  appliedOnce = true;
  // Preserve section identity on unchanged values, including fresh host arrays.
  const state = { ...next };
  let changed = false;
  for (const section of sections) {
    if (sameSection(previous[section], next[section])) Object.assign(state, { [section]: previous[section] });
    else changed = true;
  }
  if (!changed && !initial) return;
  current = state;
  const root = document.documentElement;
  // 主题只由 ui/theme.ts 写 data-theme：这里再写一次会把 theme.ts 写入的 light/dark
  // 覆盖成设置里的 'frost'，让 :root[data-theme='light'] 样式与 color-scheme 全部失效。
  if (initial || state.appearance !== previous.appearance) {
    if (root.dataset.lyricsSize !== state.appearance.lyricsSize) root.dataset.lyricsSize = state.appearance.lyricsSize;
    root.classList.toggle('reduce-motion', state.appearance.reduceMotion);
    root.classList.toggle('no-glow', !state.appearance.glow);
    root.classList.toggle('is-pb-expanded', state.appearance.playerBarExpanded);
  }
  // 值没变化时不广播：宿主对本地 patch 的回执快照不会把已渲染的控件再刷一遍。
  if (changed) {
    listeners.forEach((listener) => listener(state, { origin, previous }));
  }
  // A playback-fx event rebuilds EQ state and prepares the next deck.
  const before = previous.playback;
  const after = state.playback;
  if (!initial && before.fadeEnabled === after.fadeEnabled && before.fadeMs === after.fadeMs
    && before.fadeOutMs === after.fadeOutMs && before.fadeInMs === after.fadeInMs
    && before.fadeCurve === after.fadeCurve && before.fadeVocal === after.fadeVocal
    && before.fadeVocalTailMs === after.fadeVocalTailMs && before.eqEnabled === after.eqEnabled
    && sameValue(before.eqGains, after.eqGains)) return;
  // 播放引擎（player.ts / audioTap.ts）不订阅设置对象，避免循环依赖：这里广播音效偏好。
  window.dispatchEvent(
    new CustomEvent('zilux:playback-fx', {
      detail: {
        fadeEnabled: next.playback.fadeEnabled,
        fadeMs: next.playback.fadeMs,
        fadeOutMs: next.playback.fadeOutMs,
        fadeInMs: next.playback.fadeInMs,
        fadeCurve: next.playback.fadeCurve,
        fadeVocal: next.playback.fadeVocal,
        fadeVocalTailMs: next.playback.fadeVocalTailMs,
        eqEnabled: next.playback.eqEnabled,
        eqGains: next.playback.eqGains,
      },
    }),
  );
}

function readLocal(): Settings {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return clone(DEFAULT_SETTINGS);
    return normalizeSettings(JSON.parse(raw));
  } catch (err) {
    console.warn('[settings] localStorage 读取失败，使用默认值', err);
    return clone(DEFAULT_SETTINGS);
  }
}

function scheduleLocalSave(): void {
  window.clearTimeout(localSaveTimer);
  localSaveTimer = window.setTimeout(() => {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(current));
    } catch (err) {
      console.warn('[settings] localStorage 写入失败', err);
    }
  }, LOCAL_SAVE_DELAY);
}

function bindHostListener(): void {
  if (hostListenerBound || !hostAvailable()) return;
  hostListenerBound = true;
  host.onMessage((msg: HostMessage) => {
    if (msg.type !== 'host' || msg.event !== 'settings' || !msg.state) return;
    const next = normalizeSettings(msg.state);
    // 兼容还没下发 shortcuts 段的旧宿主：保留页面当前快捷键，别被默认值冲掉。
    if (!hasShortcutsSection(msg.state)) next.shortcuts = { ...current.shortcuts };
    const state = pendingHostPatches.size ? applyPendingPatches(next) : next;
    applySettings(state, 'host');
    pendingHostResolve?.(state);
  });
}

/** 启动时加载：宿主要求快照（900ms 超时回落本地镜像/默认值）。 */
export async function loadSettings(): Promise<Settings> {
  bindHostListener();
  let raw: unknown = null;

  if (hostAvailable()) {
    raw = await new Promise<Settings | null>((resolve) => {
      let settled = false;
      const timer = window.setTimeout(() => {
        if (settled) return;
        settled = true;
        pendingHostResolve = null;
        resolve(null);
      }, HOST_TIMEOUT_MS);
      pendingHostResolve = (settings) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        pendingHostResolve = null;
        resolve(settings);
      };
      host.requestSettings();
    });
  }

  // 契约：宿主 900 ms 内没回快照时用默认值启动；只有确认没有宿主时才读本地镜像。
  const state = raw
    ? normalizeSettings(raw)
    : hostAvailable()
      ? clone(DEFAULT_SETTINGS)
      : readLocal();
  // 旧宿主快照没有 shortcuts 段时，优先保留本地镜像里的快捷键配置。
  if (raw && !hasShortcutsSection(raw)) {
    state.shortcuts = { ...readLocal().shortcuts };
  }
  applySettings(state, 'load');
  return state;
}

function mergePatch(base: Settings, patch: SettingsPatch): Settings {
  return {
    version: 1,
    general: { ...base.general, ...patch.general },
    appearance: { ...base.appearance, ...patch.appearance },
    playback: { ...base.playback, ...patch.playback },
    osd: { ...base.osd, ...patch.osd },
    shortcuts: { ...base.shortcuts, ...patch.shortcuts },
    downloads: { ...base.downloads, ...patch.downloads },
    updates: { ...base.updates, ...patch.updates },
    liveLyrics: { ...base.liveLyrics, ...patch.liveLyrics },
  };
}

/** 逐字段确认。快速拖动时旧快照不能覆盖最新值，也不能让旧值一直滞留在队列里。 */
function applyPendingPatches(snapshot: Settings): Settings {
  for (const [section, fields] of pendingHostPatches) {
    const target = snapshot[section] as Record<string, unknown>;
    for (const [key, value] of fields) {
      if (sameValue(target[key], value)) fields.delete(key);
      else target[key] = value;
    }
    if (!fields.size) pendingHostPatches.delete(section);
  }
  return pendingHostPatches.size ? normalizeSettings(snapshot) : snapshot;
}

/** 局部更新：立即应用；宿主在线走宿主持久化，否则写 localStorage 镜像。 */
export function patchSettings(patch: SettingsPatch): Settings {
  const merged = mergePatch(current, patch);
  const next = normalizeSettings(merged);
  if (hostAvailable()) {
    for (const section of sections) {
      const values = patch[section];
      if (!values) continue;
      const fields = pendingHostPatches.get(section) ?? new Map<string, unknown>();
      for (const key of Object.keys(values)) {
        if (Object.hasOwn(next[section], key)) fields.set(key, (next[section] as Record<string, unknown>)[key]);
      }
      pendingHostPatches.set(section, fields);
    }
  }
  applySettings(next, 'local');
  if (hostAvailable()) {
    host.patchSettings(patch);
  } else {
    scheduleLocalSave();
  }
  return next;
}

/** 恢复默认值。 */
export function resetSettings(): Settings {
  const next = clone(DEFAULT_SETTINGS);
  pendingHostPatches.clear();
  applySettings(next, 'reset');
  if (hostAvailable()) {
    host.resetSettings();
  } else {
    window.clearTimeout(localSaveTimer);
    try {
      window.localStorage.removeItem(STORAGE_KEY);
    } catch {
      /* 忽略 */
    }
  }
  return next;
}
