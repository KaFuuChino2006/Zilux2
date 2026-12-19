import {
  normalizeVisualizerPrefs,
  isVisualizerLayer,
  isVisualizerStyle,
  VISUALIZER_DEFAULT_PREFS,
  type VisualizerLayerId,
  type VisualizerLook,
  type VisualizerLooks,
  type VisualizerPrefs,
  type VisualizerStyleId,
} from './model';

export const VISUALIZER_STORE_KEY = 'zilux2.visualizer.overlay.v1';

/** 旧版底部条带可视化（spectrum / wave / particles）——与新三档同名，直接沿用。 */
const LEGACY_BAR_KEY = 'zilux2.lyricVisualizer';

/** 旧版「声景舞台」的偏好不再读取：它对应已移除的独立舞台。 */
export const RETIRED_STUDIO_KEY = 'zilux2.visualizer.studio.v2';

const listeners = new Set<() => void>();
let storageBound = false;

function readLegacyStyle(): VisualizerStyleId | null {
  try {
    const legacy = window.localStorage.getItem(LEGACY_BAR_KEY);
    if (legacy === 'spectrum' || legacy === 'wave' || legacy === 'particles') return legacy;
  } catch {
    /* 无法读取旧存储时直接使用默认值。 */
  }
  return null;
}

function emit(): void {
  for (const listener of listeners) listener();
}

function bindStorage(): void {
  if (storageBound) return;
  storageBound = true;
  window.addEventListener('storage', (event) => {
    if (event.key === VISUALIZER_STORE_KEY || event.key === null) emit();
  });
}

/**
 * 读取当前叠加偏好。
 * 新 key 尚未写入时，尝试从旧底部条带样式迁移一次（不限制歌词模式与样式）。
 * 旧版本只有 style/intensity，没有 looks；归一化时会补齐三档默认外观。
 */
export function visualizerPrefs(): VisualizerPrefs {
  try {
    const raw = window.localStorage.getItem(VISUALIZER_STORE_KEY);
    if (raw) return normalizeVisualizerPrefs(JSON.parse(raw));
  } catch {
    /* 损坏 JSON / 存储被禁用：回落到默认值。 */
  }
  const migrated = readLegacyStyle();
  return migrated
    ? normalizeVisualizerPrefs({ ...VISUALIZER_DEFAULT_PREFS, style: migrated })
    : normalizeVisualizerPrefs(VISUALIZER_DEFAULT_PREFS);
}

/** 改样式、强度或外观；未传的字段保持当前值，写回前统一走归一化。 */
export function setVisualizerPrefs(
  patch: Partial<Omit<VisualizerPrefs, 'looks'>> & { looks?: VisualizerLooks },
): VisualizerPrefs {
  const current = visualizerPrefs();
  const next = normalizeVisualizerPrefs({
    style: patch.style !== undefined ? patch.style : current.style,
    intensity: patch.intensity !== undefined ? patch.intensity : current.intensity,
    looks: patch.looks !== undefined ? patch.looks : current.looks,
  });
  try {
    window.localStorage.setItem(VISUALIZER_STORE_KEY, JSON.stringify(next));
  } catch {
    /* 存储不可用时只在本次会话生效。 */
  }
  emit();
  return next;
}

/** 切换样式时保留当前强度与三档外观；关闭也记住之前的选择。 */
export function selectVisualizerStyle(style: VisualizerStyleId): void {
  if (!isVisualizerStyle(style)) return;
  setVisualizerPrefs({ style });
}

/** 只改某一档的外观；另外两档的设置和当前强度保持不变。 */
export function setVisualizerLook(layer: VisualizerLayerId, patch: Partial<VisualizerLook>): VisualizerPrefs {
  if (!isVisualizerLayer(layer)) return visualizerPrefs();
  const current = visualizerPrefs();
  const look = { ...current.looks[layer], ...patch };
  return setVisualizerPrefs({ looks: { ...current.looks, [layer]: look } });
}

export function onVisualizerPrefs(listener: () => void): () => void {
  bindStorage();
  listeners.add(listener);
  return () => listeners.delete(listener);
}
