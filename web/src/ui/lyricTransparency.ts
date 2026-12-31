/**
 * 歌词效果「透明背景」模式。
 *
 * 支持透明的歌词效果插件（在效果入口的 hooks.transparency 里登记）各自有一个独立开关：
 * 开启后效果只画歌词与前景，不再绘制自己那一层背景（封面模糊、主题底色、天空、纸纹、
 * 全屏着色器等），于是页面本身的歌词背景——壁纸、封面、主题渐变——能直接透出来。
 * 内核不维护固定效果名单：支持透明的前景效果清单由注册表派生（lyricEffectRegistry.transparencyEffectIds）。
 *
 * 关键约定：
 * - 透明是「覆盖式」的独立布尔，按 effectId 存在自己的键里（zilux2.lyric.transparency），
 *   不改写任何效果原有的背景选项；关掉透明后，效果原本的背景设置原样恢复。
 * - 透明只去掉「效果自绘的背景」，不会去隐藏页面的 .lyrics-bg / .lyrics-scrim；页面自己
 *   是否显示壁纸/封面背景，仍由页面背景设置决定。
 * - 舞台与预览都实时读取 isLyricEffectTransparent(id)：预览面板里拨动开关，画面立刻变化。
 */
export const LYRIC_TRANSPARENCY_KEY = 'zilux2.lyric.transparency';
export const LYRIC_TRANSPARENCY_EVENT = 'zilux:lyric-transparency';

type TransparencyMap = Record<string, boolean>;
type Listener = (id: string, on: boolean) => void;

let cache: TransparencyMap | null = null;
const listeners = new Set<Listener>();

function readStorage(): TransparencyMap {
  const out: TransparencyMap = {};
  try {
    const raw = localStorage.getItem(LYRIC_TRANSPARENCY_KEY);
    if (!raw) return out;
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      for (const [id, on] of Object.entries(parsed as Record<string, unknown>)) {
        if (on === true) out[id] = true;
      }
    }
  } catch {
    // 存储不可用或内容损坏时按「全部关闭」处理。
  }
  return out;
}

function ensure(): TransparencyMap {
  if (!cache) cache = readStorage();
  return cache;
}

function emit(id: string, on: boolean): void {
  for (const listener of Array.from(listeners)) {
    try {
      listener(id, on);
    } catch (error) {
      console.warn('[lyric-transparency] listener failed', error);
    }
  }
}

/** 该效果是否开启「透明背景」。热路径，只读内存缓存。 */
export function isLyricEffectTransparent(id: string): boolean {
  return ensure()[id] === true;
}

/** 设置（并持久化）某个效果的透明背景；会同步通知所有订阅者与当前页面的舞台/预览。 */
export function setLyricEffectTransparent(id: string, on: boolean): void {
  if (!id) return;
  const prev = ensure();
  if ((prev[id] === true) === (on === true)) return;
  const next: TransparencyMap = { ...prev };
  if (on === true) next[id] = true;
  else delete next[id];
  cache = next;
  try {
    localStorage.setItem(LYRIC_TRANSPARENCY_KEY, JSON.stringify(next));
  } catch {
    // 写不进去也保留本次会话内的内存状态。
  }
  emit(id, on === true);
  try {
    window.dispatchEvent(new CustomEvent(LYRIC_TRANSPARENCY_EVENT, { detail: { id, on: on === true } }));
  } catch {
    // 非浏览器环境下忽略。
  }
}

export function toggleLyricEffectTransparent(id: string): boolean {
  const next = !isLyricEffectTransparent(id);
  setLyricEffectTransparent(id, next);
  return next;
}

/** 订阅透明开关变化；返回取消订阅函数。 */
export function onLyricEffectTransparency(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** 当前全部透明状态（只读快照，调试/测试用）。 */
export function lyricTransparencySnapshot(): Readonly<TransparencyMap> {
  return { ...ensure() };
}

// 其它窗口改了同一个键时，重置缓存并把变化通知给本窗口的订阅者。
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (event) => {
    if (event.key !== LYRIC_TRANSPARENCY_KEY) return;
    const before = ensure();
    cache = readStorage();
    const after = cache;
    for (const id of new Set([...Object.keys(before), ...Object.keys(after)])) {
      const a = before[id] === true;
      const b = after[id] === true;
      if (a !== b) {
        emit(id, b);
        try {
          window.dispatchEvent(new CustomEvent(LYRIC_TRANSPARENCY_EVENT, { detail: { id, on: b } }));
        } catch {
          // ignore
        }
      }
    }
  });
}
