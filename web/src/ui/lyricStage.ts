import { lyricDominantLang, lyricFontFamilyFor, lyricFontFamilyForMode } from './lyricFont';

/**
 * 播放效果标识：'off' 是默认歌词页，其余 id 由歌词效果插件在 lyricEffectRegistry 登记。
 * 内核不再维护固定效果名单；某个 id 是否可用由注册表（是否已安装该效果插件）决定。
 */
export type LumiereMode = 'off' | (string & {});

// 播放效果由插件入口注册到 lyricEffectRegistry；这里只保留核心类型与舞台契约。

const STORE_KEY = 'zilux2.lumiere';

// 已经下线/改名的效果旧存档映射：能落到现行效果的落过去（「时之狭间」「绘光」→ 纯字），其余回落关闭。
// 其余未列出的值原样采用——是不是有效效果交给注册表判断（未安装的 id 在歌词页按关闭处理）。
const LEGACY_LUMIERE_MODES: Record<string, LumiereMode> = {
  shijian: 'text',
  poem: 'off', pressure: 'off', dimension: 'off', wanxiang: 'off', typepv: 'off', textbeta: 'off',
  fracture: 'off', moon: 'off', lightfield: 'off', geo: 'off', pv: 'off', collage: 'off', heartfelt: 'off',
};

// 歌词页每帧都会问一次当前效果；localStorage 是同步 IPC，200Hz 下等于每秒 200 次。
// 这里缓存一份，只有 setLumiereMode 或其它窗口的 storage 事件才失效。
let cachedLumiereMode: LumiereMode | null = null;
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (event) => {
    if (event.key === STORE_KEY) cachedLumiereMode = null;
  });
}

/** 直播输出在另一个窗口/浏览器来源写入了共享设置；丢弃本窗口的缓存，下一次读取以存储为准。 */
export function reloadLumiereMode(): void {
  cachedLumiereMode = null;
}

/** 当前播放效果（只在歌词页生效）。已下线的旧存档按 LEGACY_LUMIERE_MODES 回落；未知值交给注册表裁决。 */
export function lumiereMode(): LumiereMode {
  if (cachedLumiereMode !== null) return cachedLumiereMode;
  let mode: LumiereMode = 'off';
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (raw && raw !== 'off') mode = LEGACY_LUMIERE_MODES[raw] ?? raw;
  } catch {
    // localStorage 不可用时按默认处理
  }
  cachedLumiereMode = mode;
  return mode;
}

export function setLumiereMode(mode: LumiereMode): void {
  cachedLumiereMode = mode;
  try {
    if (mode === 'off') localStorage.removeItem(STORE_KEY);
    else localStorage.setItem(STORE_KEY, mode);
  } catch {
    // 忽略存储失败
  }
}

export interface LumiereSongInput {
  trackKey: string;
  title: string;
  artist: string;
  album: string;
  /** 专辑封面地址（唱片档把它印在中心贴纸上；纯字/房间档可忽略）。 */
  coverUrl?: string;
  durationMs: number;
  lyricOffsetMs: number;
  lines: ReadonlyArray<{
    timeMs: number;
    durationMs: number;
    text: string;
    translation: string;
    words: ReadonlyArray<{ text: string; startMs: number; endMs: number; spaceBefore?: boolean; synthetic?: boolean }>;
    /**
     * 拆句产生的段落才带这几个字段（原始歌词行没有）：
     * 段所属原句的时间、字符区间 [from,to)、第几段/共几段。
     * 时间轴靠它给同一原句的几段上同一组底色、并支持 Alt 点轨道加/删断点。
     */
    segOriginMs?: number;
    segFrom?: number;
    segTo?: number;
    segIndex?: number;
    segTotal?: number;
    /** 舞台自己的曲目信息，不参与原始歌词、翻译与系统媒体信息。 */
    songCard?: boolean;
  }>;
}

export interface StageTheme {
  name: string;
  backgroundColor: string;
  primaryColor: string;
  secondaryColor: string;
  accentColor: string;
  fontFamily?: string;
  fontFamilyStack?: string[];
  fontWeight?: number;
  fontStyle: 'sans' | 'serif' | 'mono';
  animationIntensity: 'calm' | 'normal' | 'chaotic';
}

export interface LumiereStage {
  readonly root: HTMLDivElement;
  setMode(mode: LumiereMode): void;
  setSong(song: LumiereSongInput | null): void;
  setTheme(theme: StageTheme, palette?: string[] | null): void;
  activate(): void;
  deactivate(): void;
  pulse(): void;
  applyTextSettings(): void;
  dispose(): void;
}

export const DEFAULT_LYRIC_THEME: StageTheme = {
  name: 'Zilux 绘光',
  backgroundColor: '#09090b',
  primaryColor: '#f6f2ea',
  accentColor: '#e6c184',
  secondaryColor: '#8f939b',
  fontStyle: 'sans',
  animationIntensity: 'normal',
};

export function lumiereThemeForCover(
  mode: 'solid' | 'cover' | 'gradient',
  palette: string[] | null,
  text = '',
  fontMode = '',
): StageTheme {
  const lang = lyricDominantLang(text);
  const font = fontMode ? lyricFontFamilyForMode(fontMode, lang) : lyricFontFamilyFor(lang);
  const base = font ? { ...DEFAULT_LYRIC_THEME, fontFamily: font } : DEFAULT_LYRIC_THEME;
  if (mode === 'solid' || !palette?.length) return base;
  const gradient = mode === 'gradient';
  const primary = palette[gradient ? Math.floor(palette.length / 2) : 1] ?? palette[0];
  return {
    ...base,
    name: gradient ? 'Zilux 封面渐变' : 'Zilux 封面色',
    accentColor: palette[0],
    primaryColor: primary,
    secondaryColor: palette[gradient ? palette.length - 1 : 2] ?? primary,
  };
}

// Preview sheets read through the active lyrics page without importing its other renderers.
let preview: {song:()=>LumiereSongInput|null; theme:()=>StageTheme} | null = null;

export function setPreviewSource(source:typeof preview) {
  preview = source;
}

export function lyricPreviewSong() {
  return preview?.song() ?? null;
}

export function currentStageTheme() {
  return preview?.theme() ?? DEFAULT_LYRIC_THEME;
}
