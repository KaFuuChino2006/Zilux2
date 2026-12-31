/**
 * 歌词播放效果的唯一注册端口。
 *
 * 核心不认识任何具体效果，只认识 LumiereStage。每个效果由自己的插件入口调用
 * registerLyricEffect()；是否允许使用由已安装的宿主包列表决定。
 */
import type { LumiereMode, LumiereSongInput, LumiereStage, StageTheme } from './lyricStage';

export interface LyricEffectModeInfo {
  id: LumiereMode;
  label: string;
  hint: string;
  /** 效果设置入口（模块自管：由效果插件自己的入口登记，内核只负责显示按钮并调用 open）。 */
  settings?: LyricEffectSettingsInfo;
}

/** 效果设置入口：动作文案、提示与打开面板的实现都由效果自己的插件提供。 */
export interface LyricEffectSettingsInfo {
  /** 快捷设置「效果设置」按钮上的文案，如「AM 设置…」。 */
  action: string;
  /** 按钮 title 与提示行文案。 */
  hint: string;
  /** 打开该效果的设置面板（面板代码随插件入口一起打包，内核不再逐个效果分发）。 */
  open(): void | Promise<void>;
}

/**
 * 一帧里内核交给活动效果舞台的公共数据。只有登记了 onFrame 钩子的效果（timed 效果与自驱动舞台）
 * 才会收到；字段全部来自内核的歌词/播放时钟，不暴露内核对象本身。
 */
export interface LyricEffectFrame {
  /** 播放器上报的当前位置（不含歌词偏移）。 */
  statePositionMs: number;
  /** 歌词时钟位置（主窗口音频时钟，按速率外推）。 */
  clockPositionMs: number;
  /** 音频实际显示位置（渲染延迟补偿后）。 */
  displayPositionMs: number;
  /** 当前曲目歌词偏移。 */
  offsetMs: number;
  /** 歌词时钟播放速率。 */
  rate: number;
  playing: boolean;
  /** 背景歌词场景（无音频引擎，靠宿主转发时钟与频谱）。 */
  external: boolean;
  /** 当前是否有播放状态（曲目/进度已知）。 */
  hasState: boolean;
  durationMs: number;
  track: any;
  trackKey: string;
  title: string;
  /** 当前曲目的 timed 歌词（timedSong 与当前曲目一致时才有值）。 */
  timedLines: LumiereSongInput['lines'] | undefined;
  timedSong: LumiereSongInput | null;
  /** 整首歌的歌词页文档（自驱动舞台用）。 */
  layoutDoc: any;
  coverColors: any;
  dominantColor: string;
  coverUrl: string;
  queue: any[];
  queueIndex: number;
  externalSpectrum: number[] | null;
  pulseLevel: number | undefined;
}

/**
 * 效果舞台的可选钩子：由效果插件入口登记，内核只按能力调用，不认识任何具体效果。
 * 没登记的钩子内核一律不调用——效果自己管自己的主题、字体、逐帧驱动等差异。
 */
export interface LyricEffectHooks {
  /** 舞台不使用整首 setSong，由 onFrame 每帧驱动（timedSong 由内核保管并放进 frame）。 */
  timed?: boolean;
  /** 与别的效果共用一个舞台实例（如拼合/文闪/重合共用拼合舞台）。 */
  stageGroup?: string;
  /** 根节点额外类名（除通用 is-<id> 之外；如拼合族共用的 flow / overlap）。 */
  extraClasses?: string[];
  /** 封面在左的双栏布局（如 AM）。 */
  pairedLayout?: boolean;
  /** 结语不按 closingStart 提前收进制作信息（vinyl / AM）。 */
  infiniteClosingCredits?: boolean;
  /** 支持「透明背景」开关（实现读取 isLyricEffectTransparent 并切换 is-lyric-transparent）。 */
  transparency?: boolean;
  /** 主题 / 封面色板变化时调用。 */
  onTheme?(stage: LumiereStage, theme: StageTheme, palette: string[] | null): void;
  /** 歌词字体变化时调用。 */
  onFont?(stage: LumiereStage): void;
  /** 应用「文字设置」（settings 缺省表示从存储重读当前效果那一份）。 */
  onTextSettings?(stage: LumiereStage, settings?: unknown): void;
  /** 共享设置（跨窗口/直播输出）重载后调用。 */
  onSharedStyle?(stage: LumiereStage): void;
  /** 背景场景转发的低频段频谱。 */
  onSpectrum?(stage: LumiereStage, bands: number[] | null): void;
  /** 封面色板。 */
  onPalette?(stage: LumiereStage, palette: string[]): void;
  /** 每一帧（timed 效果与自驱动舞台）。 */
  onFrame?(stage: LumiereStage, frame: LyricEffectFrame): void;
  /** 默认歌词页换句时（纯字舞台的 pulse）。 */
  onLineChange?(stage: LumiereStage): void;
}

export interface LyricEffectDefinition extends Omit<LyricEffectModeInfo, 'settings'> {
  /** 用户原有播放效果菜单的稳定顺序。 */
  order: number;
  create(context: LyricEffectContext): LumiereStage;
  settings?: LyricEffectSettingsInfo;
  hooks?: LyricEffectHooks;
}

/** 核心提供给插件的服务；插件不反向 import 歌词页。 */
export interface LyricEffectContext {
  createFlowScene: (painted: () => void, failed: (error: unknown) => void, record: boolean) => any;
  preloadLyricSong: (track: any) => Promise<any>;
  lyricsBackgroundMode: () => 'solid' | 'cover' | 'gradient';
}

const DEFAULT_MODE: LyricEffectModeInfo = { id: 'off', label: '默认', hint: '默认歌词页：不叠加播放效果' };
const definitions = new Map<string, LyricEffectDefinition>();
/** null 只用于无桌面宿主的浏览器开发/预览；桌面端始终是明确的白名单。 */
let installed: Set<string> | null = new Set();
let snapshot: LyricEffectModeInfo[] = [DEFAULT_MODE];
const listeners = new Set<() => void>();

export const LYRIC_EFFECT_MODES: LyricEffectModeInfo[] = snapshot;

function signatureOf(item: Pick<LyricEffectModeInfo, 'id' | 'label' | 'hint' | 'settings'>): string {
  return [item.id, item.label, item.hint, item.settings?.action ?? '', item.settings?.hint ?? ''].join('\u0001');
}

function rebuild(): boolean {
  const next: LyricEffectModeInfo[] = [
    DEFAULT_MODE,
    ...[...definitions.values()]
      .filter((definition) => installed === null || installed.has(definition.id))
      .sort((a, b) => a.order - b.order)
      .map(({ id, label, hint, settings }): LyricEffectModeInfo =>
        settings && typeof settings.open === 'function' ? { id, label, hint, settings } : { id, label, hint }),
  ];
  const changed = next.length !== snapshot.length
    || next.some((item, index) => signatureOf(item) !== signatureOf(snapshot[index]));
  snapshot = next;
  LYRIC_EFFECT_MODES.splice(0, LYRIC_EFFECT_MODES.length, ...snapshot);
  return changed;
}

function emit(): void {
  for (const listener of listeners) {
    try { listener(); } catch (error) { console.warn('[lyric-effect] listener failed', error); }
  }
}

export function registerLyricEffect(definition: LyricEffectDefinition): void {
  if (!definition.id || definition.id === 'off' || typeof definition.create !== 'function') return;
  if (!Number.isFinite(definition.order)) return;
  if (!definition.label || !definition.hint) return;
  definitions.set(definition.id, definition);
  if (rebuild()) emit();
}

/** 宿主清单变化时调用。传 null 表示不限制（仅浏览器开发模式）。 */
export function setInstalledLyricEffects(ids: Iterable<string> | null): void {
  installed = ids === null ? null : new Set(ids);
  if (rebuild()) emit();
}

export function installedLyricEffectIds(): string[] {
  return [...definitions.values()]
    .filter((definition) => installed === null || installed.has(definition.id))
    .map((definition) => definition.id);
}

export function isLyricEffectInstalled(mode: LumiereMode): boolean {
  if (mode === 'off') return true;
  return (installed === null || installed.has(mode)) && definitions.has(mode);
}

export function createLyricEffect(mode: LumiereMode, context: LyricEffectContext): LumiereStage | null {
  if (!isLyricEffectInstalled(mode)) return null;
  return definitions.get(mode)?.create(context) ?? null;
}

export function lyricEffectInfo(mode: LumiereMode): LyricEffectModeInfo | undefined {
  return snapshot.find((item) => item.id === mode);
}

/** 已注册的效果定义（舞台钩子等运行期能力从这里取，不晒进 UI 快照）。 */
export function lyricEffectDefinition(mode: LumiereMode): LyricEffectDefinition | undefined {
  return definitions.get(mode);
}

/** 某个效果登记的生命周期钩子；未登记或未注册时返回空对象。 */
export function lyricEffectHooks(mode: LumiereMode): LyricEffectHooks {
  return definitions.get(mode)?.hooks ?? {};
}

/** 支持「透明背景」开关的效果 id（由插件入口的 hooks.transparency 登记派生，内核不维护固定名单）。 */
export function transparencyEffectIds(): string[] {
  return [...definitions.values()]
    .filter((definition) => (installed === null || installed.has(definition.id)) && definition.hooks?.transparency === true)
    .sort((a, b) => a.order - b.order)
    .map((definition) => definition.id);
}

export function availableLumiereModes(): LyricEffectModeInfo[] {
  return snapshot;
}

export function onLyricEffectsChanged(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** 测试/诊断用：只返回名字，不暴露实现。 */
export function knownLyricEffectIds(): string[] {
  return [...definitions.keys()];
}
