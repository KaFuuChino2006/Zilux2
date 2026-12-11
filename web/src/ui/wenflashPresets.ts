import {
  defaultWenflashSettings,
  parseWenflashSettings,
  type WenflashSettings,
} from './wenflashSettings';

/**
 * 文闪参数预设。
 *
 * 为什么要单独一份：文闪现在有二十多层装饰，每层一个概率，手工记住「哪一套好看」
 * 是不可能的。预设把「当前整套参数」存成一条命名记录，切风格就是点一下。
 *
 * 存的是完整设置对象（含曲线数组），读回来一律过 normalizeWenflashSettings ——
 * 旧存档里缺的字段自动补默认值，多出来的字段自动丢掉，所以以后再加新参数也不会
 * 让老预设变脏。
 */
export interface WenflashPreset {
  id: string;
  name: string;
  value: WenflashSettings;
  savedAt: number;
}

const STORE_KEY = 'zilux2.wenflashPresets';
const MAX_PRESETS = 24;

const clone = (value: WenflashSettings): WenflashSettings => ({
  ...value,
  curve: [...value.curve],
  cameraCurve: [...value.cameraCurve],
  cameraZoomCurve: [...value.cameraZoomCurve],
});

const read = (): WenflashPreset[] => {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const list: WenflashPreset[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue;
      const entry = item as Partial<WenflashPreset>;
      const name = typeof entry.name === 'string' ? entry.name.trim().slice(0, 24) : '';
      if (!name) continue;
      list.push({
        id: typeof entry.id === 'string' && entry.id ? entry.id : `p${list.length}-${Date.now()}`,
        name,
        value: parseWenflashSettings(entry.value),
        savedAt: typeof entry.savedAt === 'number' ? entry.savedAt : Date.now(),
      });
    }
    return list;
  } catch {
    return [];
  }
};

const write = (list: WenflashPreset[]): void => {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(list));
  } catch {
    /* 存储满了就只影响这一次保存，不动运行时设置 */
  }
};

export function listWenflashPresets(): WenflashPreset[] {
  return read();
}

/** 同名覆盖，最多留 MAX_PRESETS 条；返回写入后的完整列表。 */
export function saveWenflashPreset(name: string, value: WenflashSettings): WenflashPreset[] {
  const clean = name.trim().slice(0, 24);
  if (!clean) return read();
  const list = read().filter((item) => item.name !== clean);
  list.unshift({
    id: `p${Date.now().toString(36)}${Math.floor(Math.random() * 1e4).toString(36)}`,
    name: clean,
    value: clone(parseWenflashSettings(value)),
    savedAt: Date.now(),
  });
  const trimmed = list.slice(0, MAX_PRESETS);
  write(trimmed);
  return trimmed;
}

export function deleteWenflashPreset(id: string): WenflashPreset[] {
  const list = read().filter((item) => item.id !== id);
  write(list);
  return list;
}

/** 「出厂」这一条不落盘：永远跟着 defaultWenflashSettings() 走。 */
export const wenflashFactoryPreset = (): WenflashPreset => ({
  id: 'factory',
  name: '出厂',
  value: defaultWenflashSettings(),
  savedAt: 0,
});

export function presetValueOf(preset: WenflashPreset): WenflashSettings {
  return clone(parseWenflashSettings(preset.value));
}

/** 导出：带一层包装与版本号，方便以后加字段；预设本身原样带走。 */
export function exportWenflashPresets(): string {
  return JSON.stringify(
    {
      kind: 'zilux2.wenflashPresets',
      version: 1,
      exportedAt: new Date().toISOString(),
      presets: listWenflashPresets().map((preset) => ({name: preset.name, savedAt: preset.savedAt, value: preset.value})),
    },
    null,
    2,
  );
}

export interface WenflashImportResult {
  added: number;
  replaced: number;
  total: number;
}

/**
 * 导入：接受导出文件，也接受裸数组（别人手写的 `[{name, value}]`）。
 * 每条都过 parseWenflashSettings，所以老版本文件缺字段也不会写进脏数据；
 * 同名视为覆盖，总条数仍受 MAX_PRESETS 限制（超出部分丢弃并计入结果）。
 */
export function importWenflashPresets(text: string): WenflashImportResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error('不是合法的 JSON 文件');
  }
  const rawList = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === 'object' && Array.isArray((parsed as {presets?: unknown}).presets)
      ? (parsed as {presets: unknown[]}).presets
      : null;
  if (!rawList) throw new Error('文件里没有预设列表');
  const incoming: WenflashPreset[] = [];
  for (const item of rawList) {
    if (!item || typeof item !== 'object') continue;
    const entry = item as Partial<WenflashPreset>;
    const name = typeof entry.name === 'string' ? entry.name.trim().slice(0, 24) : '';
    if (!name) continue;
    incoming.push({
      id: `p${Date.now().toString(36)}${Math.floor(Math.random() * 1e4).toString(36)}${incoming.length}`,
      name,
      value: clone(parseWenflashSettings(entry.value)),
      savedAt: typeof entry.savedAt === 'number' ? entry.savedAt : Date.now(),
    });
  }
  if (!incoming.length) throw new Error('没有可导入的预设（需要 name 字段）');
  const current = read();
  let added = 0;
  let replaced = 0;
  const merged = [...current];
  for (const preset of incoming) {
    const at = merged.findIndex((item) => item.name === preset.name);
    if (at >= 0) {
      merged[at] = preset;
      replaced += 1;
    } else {
      merged.push(preset);
      added += 1;
    }
  }
  const kept = merged.slice(0, MAX_PRESETS);
  write(kept);
  return {added, replaced, total: kept.length};
}
