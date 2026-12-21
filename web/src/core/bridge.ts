/** 宿主桥：在 WebView2 里走 chrome.webview，在浏览器里自动降级为 no-op。 */

interface WebViewLike {
  postMessage(message: unknown): void;
  addEventListener(type: string, listener: (event: { data: unknown }) => void): void;
  removeEventListener(type: string, listener: (event: { data: unknown }) => void): void;
}

interface ChromeLike {
  webview?: WebViewLike;
}

declare global {
  interface Window {
    chrome?: ChromeLike;
    ziluxNativeSplash?: boolean;
  }
}

export interface HostMessage {
  v?: number;
  type?: string;
  event?: string;
  maximized?: boolean;
  version?: string;
  /** miniMode 事件里表示迷你播放器是否已开启。 */
  enabled?: boolean;
  state?: unknown;
  [key: string]: unknown;
}

function webview(): WebViewLike | undefined {
  return window.chrome?.webview;
}

export function hostAvailable(): boolean {
  return !!webview();
}

function post(payload: Record<string, unknown>): void {
  const wv = webview();
  if (!wv) return;
  try {
    wv.postMessage(payload);
  } catch (err) {
    console.warn('[bridge] postMessage failed', err);
  }
}

/**
 * 发送任意 v1 消息。
 *
 * 给「页面扩展指令」（airplay 等）复用，避免每个模块自己摸 chrome.webview。
 * 无宿主时静默丢弃并返回 false，调用方可据此走降级路径。
 */
export function postMessage(payload: Record<string, unknown>): boolean {
  if (!webview()) return false;
  post(payload);
  return true;
}

/**
 * 应用内音量变化：宿主据此在屏幕上方弹一颗音量胶囊（只反映本软件音量，
 * 不碰系统端点音量，也不显示系统音量的变化）。
 */
export function reportAppVolume(percent: number, muted = false): void {
  postMessage({ v: 1, type: 'appVolume', payload: { percent: Math.round(percent), muted } });
}

/* ---- 应用更新（Update v1，见 docs/zilux2-update-channel.md） ---- */

export type UpdateState =
  | 'idle'
  | 'checking'
  | 'up-to-date'
  | 'available'
  | 'downloading'
  | 'downloaded'
  | 'installing'
  | 'error'
  | 'unavailable';

export type UpdateMode = 'auto' | 'notify';

/**
 * 宿主推送的更新状态快照。
 *
 * 注意：协议里所有字段都在消息顶层（不是嵌在 payload 里），每次状态变化推完整快照。
 */
export interface UpdateSnapshot {
  state: UpdateState;
  currentVersion: string;
  latestVersion: string;
  releaseName: string;
  notes: string;
  pageUrl: string;
  assetName: string;
  assetSize: number;
  downloaded: number;
  total: number;
  error: string | null;
  notice: string | null;
  mode: UpdateMode;
  autoCheck: boolean;
  repo: string;
  canAutoInstall: boolean;
  checkedAt: string | null;
}

const UPDATE_STATES: readonly UpdateState[] = [
  'idle',
  'checking',
  'up-to-date',
  'available',
  'downloading',
  'downloaded',
  'installing',
  'error',
  'unavailable',
];

const updateHandlers = new Set<(snapshot: UpdateSnapshot) => void>();
let updateBound = false;

function updateText(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function updateBytes(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
}

/** 把宿主消息归一化成 UpdateSnapshot；state 不合法时返回 null（视为无效推送）。 */
function normalizeUpdateSnapshot(message: HostMessage): UpdateSnapshot | null {
  if (typeof message.state !== 'string' || !(UPDATE_STATES as readonly string[]).includes(message.state)) {
    return null;
  }
  return {
    state: message.state as UpdateState,
    currentVersion: updateText(message.currentVersion),
    latestVersion: updateText(message.latestVersion),
    releaseName: updateText(message.releaseName),
    notes: updateText(message.notes),
    pageUrl: updateText(message.pageUrl),
    assetName: updateText(message.assetName),
    assetSize: updateBytes(message.assetSize),
    downloaded: updateBytes(message.downloaded),
    total: updateBytes(message.total),
    error: updateText(message.error) || null,
    notice: updateText(message.notice) || null,
    mode: message.mode === 'notify' ? 'notify' : 'auto',
    autoCheck: message.autoCheck !== false,
    repo: updateText(message.repo),
    canAutoInstall: message.canAutoInstall === true,
    checkedAt: typeof message.checkedAt === 'string' && message.checkedAt ? message.checkedAt : null,
  };
}

export const host = {
  ready(): void {
    post({ v: 1, type: 'ready' });
  },
  minimize(): void {
    post({ v: 1, type: 'window', action: 'minimize' });
  },
  toggleMaximize(): void {
    post({ v: 1, type: 'window', action: 'toggleMaximize' });
  },
  /** 真·全屏：宿主把主窗口铺满当前显示器并临时置顶盖住任务栏；完成后回推 window/fullscreen 事件。 */
  toggleFullscreen(): void {
    post({ v: 1, type: 'window', action: 'toggleFullscreen' });
  },
  close(): void {
    post({ v: 1, type: 'window', action: 'close' });
  },
  /** 告诉宿主当前页面主背景色，宿主用它给窗口边条上色（避免露出不一致的边框）。 */
  setChromeColor(color: string, theme: 'light' | 'dark'): void {
    post({ v: 1, type: 'window', action: 'chromeColor', color, theme });
  },
  drag(): void {
    post({ v: 1, type: 'drag' });
  },
  /** 无边框窗口：把边缘 pointerdown 交回系统缩放循环。 */
  resize(edge: 'left' | 'right' | 'top' | 'bottom'): void {
    post({ v: 1, type: 'resize', edge });
  },
  /**
   * 迷你播放器：请求宿主切换紧凑置顶小窗。
   * 宿主负责保存/还原窗口 Bounds 与 Topmost，切换完成后回推 window/miniMode 事件。
   * width/height（DIP）可选：给了就用（夹到宿主允许的范围），没给则按设置里的尺寸预设。
   */
  setMiniMode(enabled: boolean, width?: number, height?: number): void {
    post({
      v: 1,
      type: 'window',
      action: 'miniMode',
      enabled,
      ...(width && width > 0 ? { width } : {}),
      ...(height && height > 0 ? { height } : {}),
    });
  },
  /** 迷你小窗两态：扁条 ↔ 方形封面（宿主只改窗口尺寸，排版由页面负责）。 */
  setMiniCover(expanded: boolean): void {
    post({ v: 1, type: 'window', action: 'miniCover', expanded });
  },
  log(level: 'info' | 'warn' | 'error', message: string): void {
    post({ v: 1, type: 'log', level, message });
    if (level === 'error') console.error('[web]', message);
  },
  /* ---- 设置（Settings v1，见 docs/zilux2-settings-contract.md） ---- */
  requestSettings(): void {
    post({ v: 1, type: 'settings', action: 'request' });
  },
  /** 请求宿主枚举系统已安装字体（歌词字体选择用） */
  requestFonts(): void {
    post({ v: 1, type: 'fonts' });
  },
  /** 让宿主枚举显示器（桌面背景歌词的多选屏）；结果走 screens 事件。 */
  requestScreens(): void {
    post({ v: 1, type: 'screens' });
  },
  /** 让宿主弹出系统文件夹选择器，扫描本地歌曲（结果走 localLibrary 事件） */
  pickLocalMusic(): void {
    post({ v: 1, type: 'local', action: 'pick' });
  },
  /** 按上次记录的文件夹路径重新载入本地歌曲库 */
  restoreLocalMusic(folder: string): void {
    post({ v: 1, type: 'local', action: 'restore', folder });
  },
  /** 一次性恢复多个曲库根目录（第一个是主目录，其余为 @libN/ 附加目录） */
  restoreLocalLibraries(folders: string[]): void {
    post({ v: 1, type: 'local', action: 'restoreMany', folders });
  },
  /** 只弹文件夹选择器、不立刻扫描；选中的路径通过 localResult（action=pickAdded）回传 */
  pickAdditionalLocalMusic(): void {
    post({ v: 1, type: 'local', action: 'pickAdd' });
  },
  /** 重新扫描本地/下载目录（结果走 localLibrary 事件） */
  rescanLocalMusic(): void {
    post({ v: 1, type: 'local', action: 'rescan' });
  },
  /** 在资源管理器里打开下载目录（folder 为空时宿主用设置/系统音乐目录） */
  openDownloadFolder(folder?: string): void {
    post({ v: 1, type: 'local', action: 'openDownloadDir', folder: folder ?? '' });
  },
  /** 把本地/下载曲目移进回收站（结果走 localResult 事件） */
  deleteLocalTracks(rels: string[]): void {
    post({ v: 1, type: 'local', action: 'delete', rels });
  },
  /** 在资源管理器里定位一首本地/下载曲目 */
  revealLocalTrack(rel: string): void {
    post({ v: 1, type: 'local', action: 'reveal', rel });
  },
  /** 打开当前本地歌曲文件夹 */
  openLocalFolder(): void {
    post({ v: 1, type: 'local', action: 'openFolder' });
  },
  /** 写本地歌曲标签（只传要改的字段；结果走 localResult 事件，成功后宿主会重推曲库） */
  writeLocalTags(rel: string, fields: Record<string, string | number | null>): void {
    post({ v: 1, type: 'local', action: 'writeTags', rel, fields });
  },
  patchSettings(patch: Record<string, unknown>): void {
    post({ v: 1, type: 'settings', action: 'patch', patch });
  },
  resetSettings(): void {
    post({ v: 1, type: 'settings', action: 'reset' });
  },
  /* ---- 应用更新（Update v1，见 docs/zilux2-update-channel.md） ---- */
  /** 检查更新；force=true 跳过宿主的 60s 节流 */
  checkForUpdate(force = false): void {
    if (force) {
      post({ v: 1, type: 'update', action: 'check', force: true });
      return;
    }
    post({ v: 1, type: 'update', action: 'check' });
  },
  /** 下载已发现的新版本安装包（结果走 update 事件快照） */
  downloadUpdate(): void {
    post({ v: 1, type: 'update', action: 'download' });
  },
  /** 对已下载并校验通过的安装包静默安装并重启（Windows 实现为启动安装器后退出） */
  installUpdate(): void {
    post({ v: 1, type: 'update', action: 'install' });
  },
  /** 取消进行中的下载 */
  cancelUpdate(): void {
    post({ v: 1, type: 'update', action: 'cancel' });
  },
  /** 用系统浏览器打开最新 Release 页面（无 Release 时打开 releases 列表） */
  openReleasePage(): void {
    post({ v: 1, type: 'update', action: 'openReleasePage' });
  },
  /** 动态壁纸：让宿主弹系统文件选择框，选完直接导入本地库（结果走 onWallpaperImported）。 */
  pickWallpaperFiles(): void {
    post({ v: 1, type: 'wallpaper', action: 'pick' });
  },
  onMessage(handler: (msg: HostMessage) => void): void {
    const wv = webview();
    if (!wv) return;
    wv.addEventListener('message', (e) => {
      const data = e.data;
      if (!data || typeof data !== 'object') return;
      const version = (data as { v?: unknown }).v;
      if (typeof version === 'number' && version !== 1) {
        console.warn('[bridge] host message ignored: unsupported version', version);
        return;
      }
      handler(data as HostMessage);
    });
  },
};


/* ---- 窗口状态（windowState v1）与系统字体（fonts v1）：宿主已推送的通道 ---- */

export interface WindowState {
  maximized: boolean;
}

const windowStateHandlers = new Set<(maximized: boolean) => void>();
let windowStateBound = false;
let lastWindowState: boolean | null = null;

function applyWindowState(maximized: boolean): void {
  lastWindowState = maximized;
  try {
    document.documentElement.dataset.maximized = maximized ? 'true' : 'false';
  } catch {
    // 非 DOM 环境（测试）忽略。
  }
  windowStateHandlers.forEach((listener) => {
    try {
      listener(maximized);
    } catch (err) {
      console.warn('[bridge] windowState handler failed', err);
    }
  });
}

function bindWindowState(): void {
  if (windowStateBound) return;
  windowStateBound = true;
  host.onMessage((message) => {
    if (message.type !== 'host') return;
    // ready 与 windowState 都带 maximized；两者都消费，页面首次加载就能拿到当前状态。
    if ((message.event === 'ready' || message.event === 'windowState') && typeof message.maximized === 'boolean') {
      applyWindowState(message.maximized);
    }
  });
}

/** 订阅宿主窗口最大化状态（ready 时推一次，之后每次变化推一次）。 */
/* ---- 动态壁纸层可见性：宿主在壁纸起停时推送，页面据此让出背景 ---- */

/** 宿主推来的壁纸渲染指令（壁纸在页面里播，见 ui/wallpaperLayer.ts）。 */
export interface WallpaperLayerState {
  /** 宿主算好的总开关结果（enabled && 未暂停），false 时整层隐藏。 */
  visible?: boolean;
  assetId: number;
  kind: 'video' | 'gif' | 'image';
  /** 相对路径 /api/wallpaper/v2/media/{id}，取绝对地址用 onlineEndpoint。 */
  mediaUrl: string;
  coverUrl: string | null;
  paused: boolean;
  transition: string;
  transitionMs: number;
  dim: number;
  blur: number;
  brightness: number;
  contrast: number;
  saturation: number;
  /** 壁纸音轨（第 4 轮）：默认静音，打开才出声；音乐在播时宿主会传 false。 */
  audioEnabled?: boolean;
  /** 0–100。 */
  audioVolume?: number;
  /** smart / cover / contain / fill / stretch（第 52 轮）。 */
  fitMode?: string;
  /** 节拍驱动强度 0–100（对应设置里的「节拍驱动强度」）。 */
  beatStrength?: number;
  overlayEnabled?: boolean;
  overlayTemplate?: string;
  /** 音频可视化开关（§5.9）。 */
  visualizer?: boolean;
  /** 可视化样式：spectrum / wave / ring / particles。 */
  visualizerStyle?: string;
  /** 片段入点/出点（毫秒，0 = 不裁）；播放速度 0.5–2（§5.2 第 80 轮）。 */
  trimInMs?: number;
  trimOutMs?: number;
  speed?: number;
  /**
   * 多屏布局（第 25 轮 C）：每块屏相对虚拟屏的百分比矩形。
   * 只有桌面层会带；缺省表示单屏，铺满整个画布。
   */
  screens?: Array<{ l: number; t: number; w: number; h: number }> | null;
  /**
   * 全屏挂起：前台有全屏应用时宿主置 true。页面要把整层淡出（露出系统桌面壁纸），
   * 而不是只暂停 —— 暂停只停画面，仍是一块不透明的底。
   */
  suspended?: boolean;
  /** 画面变换（第 86 轮）：镜像 / 旋转 0·90·180·270 / 四边裁剪百分比 0–45。 */
  mirrorH?: boolean;
  mirrorV?: boolean;
  rotation?: number;
  cropLeft?: number;
  cropTop?: number;
  cropRight?: number;
  cropBottom?: number;
  /** 画面自身缩放（1–3）。和背板模糊的 `blur` 不是一回事。 */
  pictureZoom?: number;
  /** 画面自身模糊半径（px，0–24）。 */
  pictureBlur?: number;
  /**
   * 上屏帧率上限（每屏独立，取该屏画布的帧率设置）：0/缺省 = 原生播放；
   * 低于 60 时 wallpaperLayer 改成 canvas 按目标帧率取帧。
   */
  fps?: number;
}

const wallpaperStateHandlers = new Set<(visible: boolean) => void>();
const wallpaperLayerHandlers = new Set<(layer: WallpaperLayerState | null) => void>();
const monitorSweepHandlers = new Set<() => void>();
let wallpaperStateBound = false;
let lastWallpaperVisible = false;
let lastWallpaperLayer: WallpaperLayerState | null = null;

function applyWallpaperState(visible: boolean, layer: WallpaperLayerState | null): void {
  // 把宿主的 visible 并进 layer：wallpaperLayer 的显隐判断要用它，
  // 否则「设置里关掉总开关」这个动作在页面上看不出来。
  if (layer) layer.visible = visible;
  lastWallpaperVisible = visible;
  lastWallpaperLayer = layer;
  try {
    document.documentElement.classList.toggle('is-wallpaper-layer', visible);
  } catch {
    // 非 DOM 环境忽略。
  }
  wallpaperStateHandlers.forEach((listener) => {
    try {
      listener(visible);
    } catch (err) {
      console.warn('[bridge] wallpaperState handler failed', err);
    }
  });
  wallpaperLayerHandlers.forEach((listener) => {
    try {
      listener(layer);
    } catch (err) {
      console.warn('[bridge] wallpaperLayer handler failed', err);
    }
  });
}

function bindWallpaperState(): void {
  if (wallpaperStateBound) return;
  wallpaperStateBound = true;
  host.onMessage((message) => {
    const data = message as unknown as {
      type?: string;
      event?: string;
      visible?: unknown;
      layer?: WallpaperLayerState | null;
    };
    if (data.type === 'host' && data.event === 'monitorSweep') {
      monitorSweepHandlers.forEach((listener) => {
        try {
          listener();
        } catch (err) {
          console.warn('[bridge] monitorSweep handler failed', err);
        }
      });
      return;
    }
    if (data.type !== 'host' || data.event !== 'wallpaperState') return;
    const visible = typeof data.visible === 'boolean' ? data.visible : false;
    const layer = data.layer && typeof data.layer === 'object' ? data.layer : null;
    applyWallpaperState(visible, layer);
  });
}

/**
 * 一次性提示：宿主让「这一块屏」的实际画面从上往下扫一道光
 * （画布设置里点选屏幕时用来告诉你「就是这一块」）。不参与状态机。
 */
export function onMonitorSweep(handler: () => void): () => void {
  bindWallpaperState();
  monitorSweepHandlers.add(handler);
  return () => {
    monitorSweepHandlers.delete(handler);
  };
}

/** 订阅壁纸渲染指令（立即回调一次当前值）。返回取消订阅函数。 */
export function onWallpaperLayer(handler: (layer: WallpaperLayerState | null) => void): () => void {
  bindWallpaperState();
  wallpaperLayerHandlers.add(handler);
  handler(lastWallpaperLayer);
  return () => {
    wallpaperLayerHandlers.delete(handler);
  };
}

/** 当前壁纸渲染指令（页面首次加载时用它补一次）。 */
export function getWallpaperLayer(): WallpaperLayerState | null {
  return lastWallpaperLayer;
}

/** 订阅壁纸层可见性（立即回调一次当前值）。返回取消订阅函数。 */
export function onWallpaperState(handler: (visible: boolean) => void): () => void {
  bindWallpaperState();
  wallpaperStateHandlers.add(handler);
  handler(lastWallpaperVisible);
  return () => {
    wallpaperStateHandlers.delete(handler);
  };
}

/** 当前壁纸层是否可见（页面让出背景时为 true）。 */
export function getWallpaperVisible(): boolean {
  return lastWallpaperVisible;
}

export function onWindowState(handler: (maximized: boolean) => void): () => void {
  windowStateHandlers.add(handler);
  bindWindowState();
  if (lastWindowState !== null) {
    try {
      handler(lastWindowState);
    } catch (err) {
      console.warn('[bridge] windowState handler failed', err);
    }
  }
  return () => {
    windowStateHandlers.delete(handler);
  };
}

/** 最近一次窗口最大化状态；还没收到过为 null。 */
export function getWindowState(): boolean | null {
  return lastWindowState;
}

const systemFontHandlers = new Set<(families: string[]) => void>();
let systemFontsBound = false;
let lastSystemFonts: string[] = [];

function bindSystemFonts(): void {
  if (systemFontsBound) return;
  systemFontsBound = true;
  host.onMessage((message) => {
    if (message.type !== 'host' || message.event !== 'fonts') return;
    const payload = message.payload;
    if (!payload || typeof payload !== 'object') return;
    const raw = (payload as { families?: unknown }).families;
    const families = Array.isArray(raw) ? raw.filter((item): item is string => typeof item === 'string') : [];
    lastSystemFonts = families;
    systemFontHandlers.forEach((listener) => {
      try {
        listener(families);
      } catch (err) {
        console.warn('[bridge] fonts handler failed', err);
      }
    });
  });
  // 宿主只在收到 fonts 请求后枚举（B13）；模块加载时请求一次，避免通道空转。
  // 背景歌词场景不需要系统字体，跳过以免重复枚举。
  try {
    if (!location.search.includes('scene=backgroundLyrics')) {
      host.requestFonts();
    }
  } catch {
    // 非浏览器环境（测试）跳过。
  }
}

/** 订阅宿主枚举的系统字体（先调用 host.requestFonts()）。 */
export function onSystemFonts(handler: (families: string[]) => void): () => void {
  systemFontHandlers.add(handler);
  bindSystemFonts();
  if (lastSystemFonts.length > 0) {
    try {
      handler(lastSystemFonts);
    } catch (err) {
      console.warn('[bridge] fonts handler failed', err);
    }
  }
  return () => {
    systemFontHandlers.delete(handler);
  };
}

/** 最近一次系统字体列表；还没收到过为空数组。 */
export function getSystemFonts(): string[] {
  return lastSystemFonts;
}

/* ---- 显示器清单（桌面背景歌词：铺在哪几块屏，多选） ---- */

export interface HostScreen {
  /** 宿主 Screen.DeviceName，例如 \\.\DISPLAY1 */
  key: string;
  /** 从 1 开始的序号（界面文案用） */
  index: number;
  width: number;
  height: number;
  primary: boolean;
  /** 当前设置里是否勾选（空选择时宿主按主屏回报 true） */
  selected: boolean;
}

const screenHandlers = new Set<(screens: HostScreen[]) => void>();
let screensBound = false;
let lastScreens: HostScreen[] = [];

function parseScreens(raw: unknown): HostScreen[] {
  if (!Array.isArray(raw)) return [];
  const result: HostScreen[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const record = item as Record<string, unknown>;
    const key = typeof record.key === 'string' ? record.key : '';
    if (!key) continue;
    result.push({
      key,
      index: typeof record.index === 'number' && Number.isFinite(record.index) ? record.index : result.length + 1,
      width: typeof record.width === 'number' && Number.isFinite(record.width) ? record.width : 0,
      height: typeof record.height === 'number' && Number.isFinite(record.height) ? record.height : 0,
      primary: record.primary === true,
      selected: record.selected === true,
    });
  }
  return result;
}

function bindScreens(): void {
  if (screensBound) return;
  screensBound = true;
  host.onMessage((message) => {
    if (message.type !== 'host' || message.event !== 'screens') return;
    const payload = message.payload;
    if (!payload || typeof payload !== 'object') return;
    const list = parseScreens((payload as { screens?: unknown }).screens);
    lastScreens = list;
    screenHandlers.forEach((listener) => {
      try {
        listener(list);
      } catch (err) {
        console.warn('[bridge] screens handler failed', err);
      }
    });
  });
}

/** 订阅宿主回报的显示器清单（先调用 host.requestScreens()）。 */
export function onScreens(handler: (screens: HostScreen[]) => void): () => void {
  screenHandlers.add(handler);
  bindScreens();
  if (lastScreens.length > 0) {
    try {
      handler(lastScreens);
    } catch (err) {
      console.warn('[bridge] screens handler failed', err);
    }
  }
  return () => {
    screenHandlers.delete(handler);
  };
}

/** 最近一次显示器清单；还没收到过为空数组。 */
export function getScreens(): HostScreen[] {
  return lastScreens;
}

// 模块加载即开始消费：windowState 直接写 <html data-maximized>，fonts 缓存最近一次枚举结果，
// 不再依赖 app.ts 主动订阅（B13/B14 死通道）。
bindWindowState();
bindSystemFonts();

/* ---- 迷你播放器（window v1：miniMode 指令/事件） ---- */

const miniModeHandlers = new Set<(enabled: boolean) => void>();
let miniModeBound = false;

/**
 * 订阅宿主回推的迷你窗口状态。
 * 宿主在完成窗口切换后回推 `{v:1,type:'window',event:'miniMode',enabled}`；
 * 若用户在系统层面退出迷你态（例如任务栏还原），宿主也会再推一次。
 */
/** 宿主确认迷你窗方形态：页面据此切排版（页面先切过就忽略重复）。 */
const miniCoverHandlers = new Set<(expanded: boolean) => void>();
let miniCoverBound = false;

export function onMiniCover(handler: (expanded: boolean) => void): () => void {
  miniCoverHandlers.add(handler);
  if (!miniCoverBound) {
    miniCoverBound = true;
    host.onMessage((message) => {
      if (message.type !== 'window' || message.event !== 'miniCover') return;
      const expanded = message.expanded === true;
      miniCoverHandlers.forEach((listener) => {
        try {
          listener(expanded);
        } catch (err) {
          console.warn('[bridge] miniCover handler failed', err);
        }
      });
    });
  }
  return () => miniCoverHandlers.delete(handler);
}

export function onMiniMode(handler: (enabled: boolean) => void): () => void {
  miniModeHandlers.add(handler);
  if (!miniModeBound) {
    miniModeBound = true;
    host.onMessage((message) => {
      if (message.type !== 'window' || message.event !== 'miniMode') return;
      const enabled = message.enabled !== false;
      miniModeHandlers.forEach((listener) => {
        try {
          listener(enabled);
        } catch (err) {
          console.warn('[bridge] miniMode handler failed', err);
        }
      });
    });
  }
  return () => {
    miniModeHandlers.delete(handler);
  };
}

/* ---- 真·全屏（window v1：宿主回推 fullscreen 状态，ready 时也会补推） ---- */

const fullscreenHandlers = new Set<(enabled: boolean) => void>();
let fullscreenBound = false;

export function onFullscreen(handler: (enabled: boolean) => void): () => void {
  fullscreenHandlers.add(handler);
  if (!fullscreenBound) {
    fullscreenBound = true;
    host.onMessage((message) => {
      if (message.type !== 'window' || message.event !== 'fullscreen') return;
      const enabled = message.enabled === true;
      fullscreenHandlers.forEach((listener) => {
        try {
          listener(enabled);
        } catch (err) {
          console.warn('[bridge] fullscreen handler failed', err);
        }
      });
    });
  }
  return () => {
    fullscreenHandlers.delete(handler);
  };
}

/* ---- Windows Now Playing / SMTC（media event v1，见 docs/zilux2-host-contract.md §11） ---- */

export type MediaAction = 'play' | 'pause' | 'next' | 'prev' | 'stop' | 'seek';

/** 页面 → 宿主：当前播放状态（宿主转成 SMTC「正在播放」）。 */
export interface MediaState {
  title?: string;
  artist?: string;
  album?: string;
  coverUrl?: string;
  durationMs?: number;
  positionMs?: number;
  playing?: boolean;
  /** 无缝过渡进行中（快捷键切下一首的交叉淡化窗口）。 */
  transitioning?: boolean;
  transitionProgress?: number;
  transitionRemainingMs?: number;
  /** 桌面背景歌词的「话语」待播栏需要完整队列；队列变化时才带，平时不重复塞。 */
  queue?: unknown[];
  queueIndex?: number;
  /** 主窗口音频低频段，供背景歌词的 AM 对角光使用；没有音频链路时不传。 */
  spectrum?: number[];
  /** 当前歌曲真实下发的流信息与音质文案，供背景歌词的 AM 音质徽标使用。 */
  streamInfo?: unknown;
  streamQuality?: string;
  /** 当前音量（0..1），供背景歌词的 AM 音量条回显。 */
  volume?: number;
}

/** 宿主 → 页面：系统媒体键 / 浮层按钮。 */
export interface MediaControl {
  action: MediaAction;
  positionMs?: number;
}

const MEDIA_ACTIONS: readonly MediaAction[] = ['play', 'pause', 'next', 'prev', 'stop', 'seek'];
const mediaControlHandlers = new Set<(control: MediaControl) => void>();
let mediaControlBound = false;

function finiteMs(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0;
  return Math.max(0, Math.round(value));
}

/**
 * 上报播放状态到宿主（Windows SMTC）。
 * 频率建议 ≤10 次/秒；宿主内部按 100ms 合并，取最后一次。
 * 无宿主（浏览器预览）时静默跳过。
 */
export function reportMedia(state: MediaState): void {
  if (!webview()) return;
  const payload: Record<string, unknown> = {
    durationMs: finiteMs(state.durationMs),
    positionMs: finiteMs(state.positionMs),
    playing: state.playing === true,
  };
  if (state.title) payload.title = state.title;
  if (state.artist) payload.artist = state.artist;
  if (state.album) payload.album = state.album;
  if (state.coverUrl) payload.coverUrl = state.coverUrl;
  if (state.transitioning) payload.transitioning = true;
  payload.transitionRemainingMs = finiteMs(state.transitionRemainingMs);
  payload.transitionProgress = Number.isFinite(state.transitionProgress) ? Math.max(0, Math.min(1, state.transitionProgress!)) : 0;
  if (Array.isArray(state.queue)) payload.queue = state.queue;
  if (typeof state.queueIndex === 'number') payload.queueIndex = state.queueIndex;
  if (Array.isArray(state.spectrum) && state.spectrum.length > 0) payload.spectrum = state.spectrum;
  if ('streamInfo' in state) payload.streamInfo = state.streamInfo ?? null;
  if (typeof state.streamQuality === 'string') payload.streamQuality = state.streamQuality;
  if (typeof state.volume === 'number' && Number.isFinite(state.volume)) {
    payload.volume = Math.max(0, Math.min(1, state.volume));
  }
  post({ v: 1, type: 'media', payload });
}

/** 桌面歌词上下文窗口里的一行（宿主整体替换上下文时按这个结构解析）。 */
export interface DesktopLyricsLinePayload {
  text: string;
  translation: string;
  startMs: number;
  endMs: number;
  words: Array<{ text: string; spaceBefore?: boolean; startMs: number; endMs: number }>;
}

/** 桌面歌词附加信息；lines 只在上下文窗口变化时携带。 */
export interface DesktopLyricsExtra {
  positionMs?: number;
  playing?: boolean;
  currentIndex?: number;
  /** lines[0] 在整份歌词里的下标；每帧都发，宿主据此把窗口对齐到真实句子。 */
  linesStart?: number;
  /** 只有当前句窗口变化时才带：宿主收到就整体替换上下文。 */
  lines?: DesktopLyricsLinePayload[];
}

/** 桌面歌词：把相邻两句、当前句和译文推给宿主窗口。 */
export function updateDesktopLyrics(
  now: string, translation: string, previous = '', next = '',
  words: Array<{ text: string; spaceBefore?: boolean; startMs?: number; endMs?: number }> = [],
  activeWord = -1,
  extra: DesktopLyricsExtra = {},
): void {
  post({
    v: 1, type: 'lyrics', event: 'line', now, translation, previous, next,
    words: words.map(({ text, spaceBefore, startMs, endMs }) => ({ text, spaceBefore, startMs: finiteMs(startMs), endMs: finiteMs(endMs) })),
    activeWord,
    positionMs: finiteMs(extra.positionMs),
    playing: extra.playing === true,
    currentIndex: Number.isFinite(extra.currentIndex) ? extra.currentIndex : -1,
    linesStart: Number.isFinite(extra.linesStart) ? extra.linesStart : 0,
    ...(extra.lines ? { lines: extra.lines } : {}),
  });
}

/**
 * 订阅宿主转发的媒体控制（play/pause/next/prev/stop/seek）。
 * 只在首次注册时挂一条 webview 监听；返回取消订阅函数。
 */
/* ---- 本地歌曲库（localLibrary event v1） ---- */

export interface LocalLibraryTrack {
  rel: string;
  name: string;
  size: number;
  /** 音频里是否内嵌封面（宿主只给标记，图片走 /__cover 单独取）。 */
  hasCover?: boolean;
  /** CUE 曲名 */
  title?: string;
  /** CUE 歌手 */
  artist?: string;
  /** CUE 分轨在镜像文件里的起始毫秒 */
  startMs?: number;
  /** CUE 分轨时长毫秒（0 = 播到文件结束） */
  durationMs?: number;
  /** CUE 曲目号（0 = 整个文件） */
  cue?: number;
}

export interface LocalLibraryPayload {
  folder: string;
  name: string;
  tracks: LocalLibraryTrack[];
  lyrics?: string[];
  error?: string | null;
}

/** 本地曲库操作（删除到回收站等）的结果回执。 */
export interface LocalResultPayload {
  action: string;
  ok: boolean;
  message: string;
}

const localLibraryHandlers = new Set<(payload: LocalLibraryPayload) => void>();
const localCancelHandlers = new Set<() => void>();
const localResultHandlers = new Set<(payload: LocalResultPayload) => void>();
let localLibraryBound = false;

/** 订阅本地曲库操作结果（删除/定位等）。 */
export function onLocalResult(handler: (payload: LocalResultPayload) => void): () => void {
  localResultHandlers.add(handler);
  onLocalLibrary(() => undefined);
  return () => {
    localResultHandlers.delete(handler);
  };
}

/** 订阅「用户取消了文件夹选择」事件，用来解锁页面按钮。 */
export function onLocalCancel(handler: () => void): () => void {
  localCancelHandlers.add(handler);
  onLocalLibrary(() => undefined);
  return () => {
    localCancelHandlers.delete(handler);
  };
}

/** 订阅宿主扫描完成的本地歌曲库（选择文件夹或按记录恢复后推送）。 */
export function onLocalLibrary(handler: (payload: LocalLibraryPayload) => void): () => void {
  localLibraryHandlers.add(handler);
  if (!localLibraryBound) {
    localLibraryBound = true;
    host.onMessage((message) => {
      if (message.type === 'host' && message.event === 'localResult') {
        const payload = message.payload as Partial<LocalResultPayload> | undefined;
        if (!payload || typeof payload !== 'object') return;
        const normalized: LocalResultPayload = {
          action: typeof payload.action === 'string' ? payload.action : '',
          ok: payload.ok === true,
          message: typeof payload.message === 'string' ? payload.message : '',
        };
        localResultHandlers.forEach((listener) => {
          try {
            listener(normalized);
          } catch (err) {
            console.warn('[bridge] localResult handler failed', err);
          }
        });
        return;
      }
      if (message.type === 'host' && message.event === 'localCancel') {
        localCancelHandlers.forEach((listener) => {
          try {
            listener();
          } catch (err) {
            console.warn('[bridge] localCancel handler failed', err);
          }
        });
        return;
      }
      if (message.type !== 'host' || message.event !== 'localLibrary') return;
      const payload = message.payload;
      if (!payload || typeof payload !== 'object') return;
      const raw = payload as Partial<LocalLibraryPayload>;
      const tracks = Array.isArray(raw.tracks) ? raw.tracks : [];
      const normalized: LocalLibraryPayload = {
        folder: typeof raw.folder === 'string' ? raw.folder : '',
        name: typeof raw.name === 'string' ? raw.name : '',
        tracks: tracks
          .filter(
            (item): item is LocalLibraryTrack =>
              !!item && typeof item.rel === 'string' && typeof item.name === 'string',
          )
          .map((item) => ({
            ...item,
            hasCover: item.hasCover === true,
            title: typeof item.title === 'string' && item.title ? item.title : undefined,
            artist: typeof item.artist === 'string' && item.artist ? item.artist : undefined,
            startMs: Number(item.startMs) > 0 ? Number(item.startMs) : 0,
            durationMs: Number(item.durationMs) > 0 ? Number(item.durationMs) : 0,
            cue: Number(item.cue) > 0 ? Number(item.cue) : 0,
          })),
        lyrics: Array.isArray(raw.lyrics)
          ? (raw.lyrics as unknown[]).filter((item): item is string => typeof item === 'string')
          : [],
        error: typeof raw.error === 'string' && raw.error ? raw.error : null,
      };
      localLibraryHandlers.forEach((listener) => {
        try {
          listener(normalized);
        } catch (err) {
          console.warn('[bridge] localLibrary handler failed', err);
        }
      });
    });
  }
  return () => {
    localLibraryHandlers.delete(handler);
  };
}

export function onMediaControl(handler: (control: MediaControl) => void): () => void {
  mediaControlHandlers.add(handler);
  if (!mediaControlBound) {
    mediaControlBound = true;
    host.onMessage((message) => {
      if (message.type !== 'host' || message.event !== 'mediaControl') return;
      const payload = message.payload;
      if (!payload || typeof payload !== 'object') return;
      const raw = payload as { action?: unknown; positionMs?: unknown };
      if (typeof raw.action !== 'string' || !(MEDIA_ACTIONS as readonly string[]).includes(raw.action)) {
        return;
      }
      const control: MediaControl = { action: raw.action as MediaAction };
      if (control.action === 'seek') {
        control.positionMs = finiteMs(raw.positionMs);
      }
      mediaControlHandlers.forEach((listener) => {
        try {
          listener(control);
        } catch (err) {
          console.warn('[bridge] mediaControl handler failed', err);
        }
      });
    });
  }
  return () => {
    mediaControlHandlers.delete(handler);
  };
}

/** 订阅宿主推送的更新状态快照（页面 ready 后立即推一次，之后每次状态变化都推完整快照）。 */
export function onUpdateState(handler: (snapshot: UpdateSnapshot) => void): () => void {
  updateHandlers.add(handler);
  if (!updateBound) {
    updateBound = true;
    host.onMessage((message) => {
      if (message.type !== 'host' || message.event !== 'update') return;
      const snapshot = normalizeUpdateSnapshot(message);
      if (!snapshot) return;
      updateHandlers.forEach((listener) => {
        try {
          listener(snapshot);
        } catch (err) {
          console.warn('[bridge] update handler failed', err);
        }
      });
    });
  }
  return () => {
    updateHandlers.delete(handler);
  };
}

/* ---- 全局快捷键（Shortcuts v1，宿主注册结果回执） ---- */

/** 单条快捷键在宿主侧的注册结果。 */
export interface ShortcutReportItem {
  /** 宿主内部任务 id（不透明，仅用于排查）。 */
  id: string;
  /** playPause / prev / next / toggleWindow（非法值按原样保留，便于排查）。 */
  action: string;
  /** 用户配置的组合。 */
  configured: string;
  /** 实际注册生效的组合（可能因被占用而回落到默认）。 */
  applied: string;
  /** 是否成功注册。 */
  ok: boolean;
  /** 是否使用了回落组合（configured 不可用，宿主换成默认组合）。 */
  fallback: boolean;
  /** 注册失败原因（宿主给出的人类可读文案）。 */
  error: string | null;
}

/** 宿主推送的全局快捷键快照：enabled=false 表示全局已关闭、全部注销。 */
export interface ShortcutsState {
  enabled: boolean;
  items: ShortcutReportItem[];
}

const shortcutHandlers = new Set<(state: ShortcutsState) => void>();
let shortcutsBound = false;
let lastShortcutsState: ShortcutsState | null = null;

function shortcutText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/** 归一化宿主回执里的单条记录；缺少关键字段返回 null。 */
function normalizeShortcutItem(raw: unknown): ShortcutReportItem | null {
  if (!raw || typeof raw !== 'object') return null;
  const item = raw as Record<string, unknown>;
  const action = shortcutText(item.action);
  if (!action) return null;
  return {
    id: typeof item.id === 'number' ? String(item.id) : shortcutText(item.id),
    action,
    configured: shortcutText(item.configured),
    applied: shortcutText(item.applied),
    ok: item.ok === true,
    fallback: item.fallback === true,
    error: shortcutText(item.error) || null,
  };
}

function normalizeShortcutsState(message: HostMessage): ShortcutsState | null {
  if (!message.state || typeof message.state !== 'object') return null;
  const state = message.state as Record<string, unknown>;
  const rawItems = Array.isArray(state.items) ? state.items : [];
  const items: ShortcutReportItem[] = [];
  for (const raw of rawItems) {
    const item = normalizeShortcutItem(raw);
    if (item) items.push(item);
  }
  return {
    // 宿主没给 enabled 时按「已启用」处理，避免整页误显示为未启用。
    enabled: state.enabled !== false,
    items,
  };
}

/** 最近一次宿主回执（页面还没收到时为 null）。 */
export function getShortcutsState(): ShortcutsState | null {
  return lastShortcutsState;
}

/**
 * 订阅宿主推送的全局快捷键注册结果。
 * 注册时若已收到过快照，会立刻回调一次当前值（便于设置页首次挂载就有状态）。
 */
export function onShortcutsState(handler: (state: ShortcutsState) => void): () => void {
  shortcutHandlers.add(handler);
  if (!shortcutsBound) {
    shortcutsBound = true;
    host.onMessage((message) => {
      if (message.type !== 'host' || message.event !== 'shortcuts') return;
      const state = normalizeShortcutsState(message);
      if (!state) return;
      lastShortcutsState = state;
      shortcutHandlers.forEach((listener) => {
        try {
          listener(state);
        } catch (err) {
          console.warn('[bridge] shortcuts handler failed', err);
        }
      });
    });
  }
  if (lastShortcutsState) {
    try {
      handler(lastShortcutsState);
    } catch (err) {
      console.warn('[bridge] shortcuts handler failed', err);
    }
  }
  return () => {
    shortcutHandlers.delete(handler);
  };
}
