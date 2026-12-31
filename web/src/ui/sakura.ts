import { lyricFontStack } from './lyricFont';
import { isLyricEffectTransparent, onLyricEffectTransparency } from './lyricTransparency';
import '../styles/lyricTransparencyE.css';

export const sakuraOptions = {
  // 标签跟着画面走：0=影院顶上那块写歌词的大牌、1=河岸栏杆上的窄牌、2=森川書房的窄牌。
  // 「随机」是几句一换房子，不是每句都换。
  board: ['版位', '歌词招牌', '河岸', '書房', '随机'],
  view: ['镜头景别', '特写', '街景', '全镇'],
  hour: ['小镇时光', '晴昼', '薄暮', '入夜'],
  fps: ['帧率上限', '60 帧', '120 帧', '跟随屏幕'],
  shake: ['手持微晃', '开启', '关闭'],
} as const;

/**
 * 运镜缓动：和「零散」「文闪」那几个效果一样，存原始的三次贝塞尔控制点
 * （x1,y1,x2,y2）和时长，设置面板里画成可拖的曲线，而不是几档预设。
 * x 必须落在 0..1（否则 x→y 不是函数）；y 放宽是为了允许轻微过冲。
 */
export type SakuraCameraCurve = [number, number, number, number];

export interface SakuraCamera {
  curve: SakuraCameraCurve;
  /** 一次换牌 / 换景别的过渡时长，秒。 */
  dur: number;
  /** 手持微晃的整体幅度，1 = 默认大小，0 等于不动。 */
  shakeAmp: number;
  /** 其中 Roll 轴（绕视线方向轻转）的幅度，1 = 默认大小，0 等于不转。 */
  shakeRoll: number;
}

export const SAKURA_CAMERA_DEFAULTS: SakuraCamera = {
  // 起手压得很低，中段一口气走完，收尾平着落座（业主手调后定为默认）。
  curve: [0.353, 0.001, 0.45, 1],
  dur: 1.8,
  shakeAmp: 1,
  shakeRoll: 1,
};

/** 面板上的曲线预设，只是往曲线编辑器里塞一份控制点，之后照样可以再拖。 */
export const SAKURA_CAMERA_PRESETS: Array<{ id: string; label: string; hint: string } & SakuraCamera> = [
  { id: 'smooth', label: '顺滑', hint: '起手很轻、落座很平，适合慢歌', curve: [0.16, 0.92, 0.22, 1], dur: 1.8, shakeAmp: 1, shakeRoll: 1 },
  { id: 'standard', label: '标准', hint: '默认形状：起手压住，中段走完，平着落座', curve: [0.353, 0.001, 0.45, 1], dur: 1.8, shakeAmp: 1, shakeRoll: 1 },
  { id: 'crisp', label: '利落', hint: '起手更直接，适合快节奏的句子', curve: [0.42, 0.92, 0.55, 1], dur: 1.4, shakeAmp: 1, shakeRoll: 1 },
  { id: 'dash', label: '急停', hint: '一路加速，最后一把收住', curve: [0.62, 0.02, 0.2, 1], dur: 1.4, shakeAmp: 1, shakeRoll: 1 },
];

export const SAKURA_CAMERA_DUR_MIN = 0.6;
export const SAKURA_CAMERA_DUR_MAX = 3;
/** 晃动幅度与 Roll 幅度的上限（0~4 倍，100% 是原来的手感）。 */
export const SAKURA_SHAKE_MAX = 4;
export type SakuraOption = keyof typeof sakuraOptions;

const storageKey = 'zilux2.sakura';
export const SAKURA_OPTIONS_DEFAULTS = { board: 0, view: 0, hour: 1, fps: 1, shake: 0 };
function readOptions() {
  const defaults = {...SAKURA_OPTIONS_DEFAULTS};
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) || '{}');
    for (const key of Object.keys(defaults) as SakuraOption[]) {
      // 标签占数组首位，实际选项按 0 起算。
      if (Number.isInteger(saved[key]) && saved[key] >= 0 && saved[key] < sakuraOptions[key].length-1) {
        defaults[key] = saved[key];
      }
    }
  } catch { /* Local storage may be unavailable. */ }
  return defaults;
}

// 光影默认值与滑杆范围要放在模块级读取之前：readLight() 在初始化阶段就要用到它们。
export const SAKURA_LIGHT_DEFAULTS: SakuraLight = { exp: 1, amb: 1, glow: 1, tint: 0, reactive: true, gain: 1, mode: 'audio' };
export const SAKURA_LIGHT_RANGE = {
  exp: { min: 0.5, max: 1.8, step: 0.01 },
  amb: { min: 0.2, max: 2, step: 0.01 },
  glow: { min: 0, max: 2.5, step: 0.01 },
  tint: { min: -1, max: 1, step: 0.01 },
  gain: { min: 0, max: 2, step: 0.01 },
} as const;

let settings = readOptions();
let camera = readCamera();
let light = readLight();
let settingsRaw = safeRaw();
function safeRaw(): string {
  try { return localStorage.getItem(storageKey) || ''; } catch { return ''; }
}
/** 曲线上限：x 不能在 0..1 之外，y 留出轻微过冲的余地。 */
const clampUnit = (value: number): number => (value < 0 ? 0 : value > 1 ? 1 : value);
const clampCurveY = (value: number): number => (value < -0.4 ? -0.4 : value > 1.4 ? 1.4 : value);

function readCamera(): SakuraCamera {
  const next: SakuraCamera = {
    curve: [...SAKURA_CAMERA_DEFAULTS.curve],
    dur: SAKURA_CAMERA_DEFAULTS.dur,
    shakeAmp: SAKURA_CAMERA_DEFAULTS.shakeAmp,
    shakeRoll: SAKURA_CAMERA_DEFAULTS.shakeRoll,
  };
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) || '{}');
    if (Array.isArray(saved.curve) && saved.curve.length === 4 && saved.curve.every((n: unknown) => Number.isFinite(n))) {
      const [x1, y1, x2, y2] = saved.curve as number[];
      next.curve = [clampUnit(x1), clampCurveY(y1), clampUnit(x2), clampCurveY(y2)];
    }
    if (Number.isFinite(saved.dur)) {
      next.dur = Math.min(SAKURA_CAMERA_DUR_MAX, Math.max(SAKURA_CAMERA_DUR_MIN, Number(saved.dur)));
    }
    for (const key of ['shakeAmp', 'shakeRoll'] as const) {
      const value = Number(saved[key]);
      if (Number.isFinite(value)) next[key] = Math.min(SAKURA_SHAKE_MAX, Math.max(0, value));
    }
  } catch { /* Local storage may be unavailable. */ }
  return next;
}

const clamp = (value: number, min: number, max: number): number => (value < min ? min : value > max ? max : value);

function readLight(): SakuraLight {
  const next: SakuraLight = { ...SAKURA_LIGHT_DEFAULTS };
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) || '{}') as { light?: Partial<SakuraLight> };
    const raw = saved && typeof saved === 'object' ? saved.light : null;
    if (raw && typeof raw === 'object') {
      // 这里在模块初始化阶段跑，SAKURA_LIGHT_RANGE 还没就位，所以用字面量边界。
      const limits: Record<'exp' | 'amb' | 'glow' | 'tint' | 'gain', [number, number]> = {
        exp: [0.5, 1.8], amb: [0.2, 2], glow: [0, 2.5], tint: [-1, 1], gain: [0, 2],
      };
      for (const key of ['exp', 'amb', 'glow', 'tint', 'gain'] as const) {
        const value = Number(raw[key]);
        if (Number.isFinite(value)) next[key] = clamp(value, limits[key][0], limits[key][1]);
      }
      if (typeof raw.reactive === 'boolean') next.reactive = raw.reactive;
      if (raw.mode === 'bpm' || raw.mode === 'audio') next.mode = raw.mode;
    }
  } catch { /* Local storage may be unavailable. */ }
  return next;
}

/** 桌面背景那块窗口和设置页不同实例，storage 事件未必送到，present 前主动对一次。 */
function syncSettings(): void {
  const raw = safeRaw();
  if (raw === settingsRaw) return;
  settingsRaw = raw;
  settings = readOptions();
  camera = readCamera();
  light = readLight();
  notify();
}
const listeners = new Set<() => void>();
function notify(): void {
  for (const listener of listeners) {
    try { listener(); } catch { /* 面板已经拆了，忽略。 */ }
  }
}
window.addEventListener('storage', event => {
  if (event.key === storageKey) {
    settingsRaw = safeRaw();
    settings = readOptions();
    camera = readCamera();
    light = readLight();
    notify();
  }
});
export function sakuraOption(key: SakuraOption): number { return settings[key]; }
export function setSakuraOption(key: SakuraOption, value: number): void {
  settings = { ...settings, [key]: value };
  try { localStorage.setItem(storageKey, JSON.stringify({ ...readSavedRoot(), ...settings })); } catch { /* Keep session settings. */ }
  settingsRaw = safeRaw();
  notify();
}

function readSavedRoot(): Record<string, unknown> {
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) || '{}');
    return saved && typeof saved === 'object' ? saved as Record<string, unknown> : {};
  } catch { return {}; }
}

export function sakuraLight(): SakuraLight {
  syncSettings();
  return { ...light };
}

export function setSakuraLight(patch: Partial<SakuraLight>): void {
  const next: SakuraLight = { ...light };
  for (const key of ['exp', 'amb', 'glow', 'tint', 'gain'] as const) {
    const value = Number(patch[key]);
    const range = SAKURA_LIGHT_RANGE[key];
    if (Number.isFinite(value)) next[key] = clamp(value, range.min, range.max);
  }
  if (typeof patch.reactive === 'boolean') next.reactive = patch.reactive;
  if (patch.mode === 'bpm' || patch.mode === 'audio') next.mode = patch.mode;
  light = next;
  try {
    localStorage.setItem(storageKey, JSON.stringify({ ...readSavedRoot(), ...settings, curve: camera.curve, dur: camera.dur, shakeAmp: camera.shakeAmp, shakeRoll: camera.shakeRoll, light: next }));
  } catch { /* Keep session settings. */ }
  settingsRaw = safeRaw();
  notify();
}

export function sakuraCamera(): SakuraCamera {
  syncSettings();
  return { curve: [...camera.curve], dur: camera.dur, shakeAmp: camera.shakeAmp, shakeRoll: camera.shakeRoll };
}

export function setSakuraCamera(patch: Partial<SakuraCamera>): void {
  const next: SakuraCamera = {
    curve: [...camera.curve],
    dur: camera.dur,
    shakeAmp: camera.shakeAmp,
    shakeRoll: camera.shakeRoll,
  };
  if (patch.curve) {
    const [x1, y1, x2, y2] = patch.curve;
    next.curve = [clampUnit(x1), clampCurveY(y1), clampUnit(x2), clampCurveY(y2)];
  }
  if (Number.isFinite(patch.dur)) {
    next.dur = Math.min(SAKURA_CAMERA_DUR_MAX, Math.max(SAKURA_CAMERA_DUR_MIN, Number(patch.dur)));
  }
  for (const key of ['shakeAmp', 'shakeRoll'] as const) {
    const value = Number(patch[key]);
    if (Number.isFinite(value)) next[key] = Math.min(SAKURA_SHAKE_MAX, Math.max(0, value));
  }
  camera = next;
  try {
    localStorage.setItem(storageKey, JSON.stringify({
      ...readSavedRoot(),
      ...settings,
      curve: next.curve,
      dur: next.dur,
      shakeAmp: next.shakeAmp,
      shakeRoll: next.shakeRoll,
    }));
  } catch { /* Keep session settings. */ }
  settingsRaw = safeRaw();
  notify();
}

/** 设置面板开着时用它把改动回灌给面板自己（同窗口内 storage 事件不会派发）。 */
export function onSakuraChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** 世界光影：亮度、环境光、暖灯、色温，以及随音乐律动的强度。 */
export interface SakuraLight {
  exp: number;
  amb: number;
  glow: number;
  tint: number;
  reactive: boolean;
  /** 律动来源：'audio' 跟低频能量，'bpm' 跟估计出来的节拍。 */
  mode: 'audio' | 'bpm';
  gain: number;
}

/** 影院门面三张海报要显示的「接下来三首」封面。 */
export interface SakuraCover {
  url: string;
  title: string;
}

interface Scene {
  painted: boolean;
  failed: boolean;
  /** 透明背景模式：只切换合成输出的 alpha 与页面底色，不重建场景。 */
  setTransparent?(on: boolean): void;
  present(text: string, font: string, board: number, hour: number, view: number): void;
  settings?(options: {
    fps: number;
    shake: boolean;
    shakeAmp?: number;
    shakeRoll?: number;
    ease?: [number, number, number, number];
    dur?: number;
    exp?: number;
    amb?: number;
    glow?: number;
    tint?: number;
    reactive?: boolean;
  mode?: 'audio' | 'bpm';
    gain?: number;
  }): void;
  /** 宿主每帧推的音频能量（0~1.5）；场景自己平滑后叠到灯光上。 */
  pulse?(level: number): void;
  covers(list: SakuraCover[]): void;
  beginDrag(event: PointerEvent): void;
  moveDrag(event: PointerEvent): void;
  endDrag(): void;
  zoom(event: WheelEvent): void;
  reset(): void;
  dispose(): void;
}

interface SakuraDraft {
  options:typeof settings;
  camera:SakuraCamera;
  light:SakuraLight;
}
export function saveSakuraDraft(next:SakuraDraft){
  try{
    localStorage.setItem(storageKey,JSON.stringify({...readSavedRoot(),...next.options,...next.camera,light:next.light}));
  }catch{return false}
  syncSettings();return true;
}

export class SakuraStage {
  readonly root = document.createElement('div');
  private frame: HTMLIFrameElement | null = null;
  private previous = '';
  private coverSignature = '';
  private options = settings;
  private settingsSignature = '';
  private timeout = 0;
  private transparent = false;
  private transparencyHost: Element | null = null;
  private transparencyView: Element | null = null;
  private pushedWindow: Window | null = null;
  private pushedTransparent = false;
  private offTransparency: () => void = () => {};

  constructor(private readonly preview?:()=>SakuraDraft) {
    this.root.className = 'lyrics-stage is-sakura';
    this.root.setAttribute('aria-hidden', 'true');
    // Keep focus, keyboard shortcuts and player controls in the host document.
    // 左键旋转、中键平移、滚轮缩放、双击复位都由场景自己接。
    this.root.onpointerdown = event => {
      if ((event.button !== 0 && event.button !== 1) || !event.isPrimary) return;
      // 中键默认是浏览器的自动滚动，必须按住在页面里，不能让它把整页拖走。
      event.preventDefault();
      this.root.setPointerCapture(event.pointerId);
      this.scene?.beginDrag(event);
    };
    this.root.onpointermove = event => {
      if (this.root.hasPointerCapture(event.pointerId)) this.scene?.moveDrag(event);
    };
    this.root.onlostpointercapture = () => this.scene?.endDrag();
    this.root.ondblclick = () => this.scene?.reset();
    this.root.onwheel = event => {
      if (event.ctrlKey) return;
      event.preventDefault();
      this.scene?.zoom(event);
    };
    this.offTransparency = onLyricEffectTransparency(id => {
      if (id === 'sakura') this.syncTransparency();
    });
    this.syncTransparency();
  }

  get active(): boolean { return this.frame !== null; }
  private get scene(): Scene | undefined {
    return (this.frame?.contentWindow as (Window & { sakura?: Scene }) | null)?.sakura;
  }

  /** 透明背景：同步舞台根节点 / 预览宿主（.ts-preview-stage）的类名，并把开关推进 iframe。 */
  private syncTransparency(): void {
    const on = isLyricEffectTransparent('sakura');
    this.transparent = on;
    this.root.classList.toggle('is-lyric-transparent', on);
    const host = this.root.parentElement?.closest('.ts-preview-stage') ?? null;
    if (host !== this.transparencyHost) {
      if (this.transparencyHost) this.transparencyHost.classList.remove('is-lyric-transparent');
      this.transparencyHost = host;
    }
    if (host) host.classList.toggle('is-lyric-transparent', on);
    // 直播舞台外层 .lyrics-view 也挂透明标记：只在真实歌词舞台（存在 .lyrics-view 祖先）
    // 且舞台激活（iframe 已挂载）时生效；设置面板预览没有该祖先，只影响预览外框自身。
    const view = this.root.parentElement?.closest('.lyrics-view') ?? null;
    if (view !== this.transparencyView) {
      if (this.transparencyView?.classList.contains('is-sakura')) this.transparencyView.classList.remove('is-lyric-transparent');
      this.transparencyView = view;
    }
    if (view) view.classList.toggle('is-lyric-transparent', on && this.active);
    const win = this.frame?.contentWindow ?? null;
    if (win !== this.pushedWindow || on !== this.pushedTransparent) this.pushTransparency();
  }

  /** iframe 与宿主同源：直接写 contentWindow 标志并调场景的 setTransparent，无需重载 srcdoc。 */
  private pushTransparency(): void {
    const win = (this.frame?.contentWindow ?? null) as (Window & { __sakuraTransparent?: boolean; sakura?: Scene }) | null;
    this.pushedWindow = win;
    this.pushedTransparent = this.transparent;
    if (!win) return;
    win.__sakuraTransparent = this.transparent;
    try { win.sakura?.setTransparent?.(this.transparent); } catch { /* 场景尚未创建或已卸载：load 后再推一次。 */ }
  }

  activate(): void {
    if (this.active || this.root.classList.contains('is-failed')) return;
    const frame = document.createElement('iframe');
    frame.title = '樱川放映局';
    frame.tabIndex = -1;
    this.frame = frame;
    this.root.classList.add('is-on');
    this.pushedWindow = null;
    this.syncTransparency();
    this.timeout = window.setTimeout(() => this.fail(), 20000);
    void import('./sakuraScene').then(({ default: source }) => {
      if (frame !== this.frame) return;
      frame.onload = () => {
        if (frame === this.frame && !this.scene) this.fail();
        if (frame === this.frame) this.pushTransparency();
      };
      frame.srcdoc = source;
      this.root.append(frame);
    }).catch(() => { if (frame === this.frame) this.fail(); });
  }

  refreshFont(): void { this.previous = ''; }

  /** 影院那三张海报换成「接下来三首」的真实封面（地址或标题没变就不重画）。 */
  covers(list: SakuraCover[]): void {
    const signature = list.map(item => `${item.url}|${item.title}`).join('\n');
    if (signature === this.coverSignature) return;
    const scene = this.scene;
    if (!scene || scene.failed) return;
    this.coverSignature = signature;
    try {
      scene.covers(list);
    } catch { /* 场景刚被换掉，下一次 update 会重建。 */ }
  }

  /**
   * 面板里调曲线 / 时长 / 晃动时要立刻见效：歌词页每帧都会 update，设置面板里没有那个循环，
   * 所以由面板主动推一次。
   */
  pushSettings(): void {
    const scene = this.scene;
    if (!scene || scene.failed) return;
    syncSettings();
    this.applySettings(scene);
  }

  /** 音频能量：只在开着的效果上转发，场景自己平滑。 */
  pulse(level: number): void {
    const scene = this.scene;
    if (!scene || scene.failed) return;
    try { scene.pulse?.(level); } catch { /* 场景刚被换掉，下一帧会有新的。 */ }
  }

  /** 歌词页读取当前光影配置，不需要直接依赖本实现模块。 */
  lightState(): SakuraLight {
    return sakuraLight();
  }

  private applySettings(scene: Scene): void {
    // 曲线与时长走单独的签名：改曲线只需要重设参数，不该把这一句的入场动画再播一遍。
    const draft=this.preview?.();
    const shape=draft?.camera??sakuraCamera();
    const lightShape=draft?.light??sakuraLight();
    const config=draft?.options??settings;
    const signature = `${config.fps}|${config.shake}|${shape.curve.join(',')}|${shape.dur}|${shape.shakeAmp}|${shape.shakeRoll}`
      + `|${lightShape.exp}|${lightShape.amb}|${lightShape.glow}|${lightShape.tint}|${lightShape.gain}|${lightShape.reactive}|${lightShape.mode}`;
    if (signature === this.settingsSignature) return;
    try {
      scene.settings?.({
        // 0=60 帧、1=120 帧、2=跟随屏幕刷新率（0 交给场景自己取 refresh）。
        fps: [60, 120, 0][config.fps] ?? 120,
        shake: config.shake === 0,
        shakeAmp: shape.shakeAmp,
        shakeRoll: shape.shakeRoll,
        ease: shape.curve,
        dur: shape.dur,
        exp: lightShape.exp,
        amb: lightShape.amb,
        glow: lightShape.glow,
        tint: lightShape.tint,
        reactive: lightShape.reactive,
      mode: lightShape.mode,
        gain: lightShape.gain,
      });
    } catch { this.fail(); return; }
    this.settingsSignature = signature;
  }

  update(text: string): void {
    this.syncTransparency();
    const scene = this.scene;
    if (!scene) return;
    if (scene.failed) return this.fail();
    syncSettings();
    this.applySettings(scene);
    const config=this.preview?.().options??settings;
    if (text !== this.previous || config !== this.options) {
      const font = lyricFontStack('"SimSun","Songti SC",serif', text, 'sakura');
      try {
        scene.present(text, font, config.board, config.hour, config.view);
      } catch { return this.fail(); }
      this.options = config;
      this.previous = text;
    }
    if (scene.painted && this.timeout) {
      window.clearTimeout(this.timeout);
      this.timeout = 0;
      this.root.classList.add('is-ready', 'is-content', 'is-painted');
    }
  }

  private fail(): void {
    this.deactivate();
    this.root.classList.add('is-failed');
  }

  deactivate(): void {
    window.clearTimeout(this.timeout);
    this.timeout = 0;
    this.previous = '';
    this.settingsSignature = '';
    this.coverSignature = '';
    try { this.scene?.dispose(); } catch { /* Context already lost. */ }
    this.frame?.remove();
    this.frame = null;
    this.pushedWindow = null;
    this.pushedTransparent = false;
    this.root.classList.remove('is-on', 'is-ready', 'is-content', 'is-painted', 'is-failed', 'is-lyric-transparent');
    if (this.transparencyHost) {
      this.transparencyHost.classList.remove('is-lyric-transparent');
      this.transparencyHost = null;
    }
    if (this.transparencyView) {
      if (this.transparencyView.classList.contains('is-sakura')) this.transparencyView.classList.remove('is-lyric-transparent');
      this.transparencyView = null;
    }
  }

  dispose(): void {
    this.offTransparency();
    this.deactivate();
    this.root.remove();
  }
}
