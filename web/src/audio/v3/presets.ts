import type { V3LabOverrides } from './types';

/**
 * 手法默认参数。
 *
 * 开发者台里的每一次调整都会写进这里，并按 recipe id 持久化；下一次同样的
 * 手法被选型器选中（或手动选中）时，build 出来的 plan 会先套用这份默认值。
 * 只存“覆盖项”，不存从计划推导出来的完整自动化，因此 BPM/窗口长度变化后
 * 仍然成立。
 */
const STORAGE_KEY = 'zilux2.v3.recipe-presets.v1';
/** v1 存的是“整条轨 12 个值”，会把编译期高频让位冻成静态值；v2 只存用户点名字段。 */
const PRESET_VERSION = 2;

interface StoredPreset {
  v?: number;
  lab: V3LabOverrides;
  updatedAt: number;
}

let cache: Record<string, StoredPreset> | null = null;

function clone<T>(value: T): T {
  try {
    return JSON.parse(JSON.stringify(value)) as T;
  } catch {
    return value;
  }
}

function readAll(): Record<string, StoredPreset> {
  if (cache) return cache;
  try {
    const raw = typeof localStorage === 'undefined' ? null : localStorage.getItem(STORAGE_KEY);
    const parsed = raw ? (JSON.parse(raw) as Record<string, StoredPreset>) : {};
    // 旧版预设整条轨写入，会把 lp/hp 冻在编译后的瞬时值；直接失效，避免整段发闷。
    cache = parsed && typeof parsed === 'object'
      ? Object.fromEntries(Object.entries(parsed).filter(([, entry]) => entry?.v === PRESET_VERSION))
      : {};
  } catch {
    cache = {};
  }
  return cache;
}

function writeAll(): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(cache ?? {}));
  } catch {
    // 存储满/隐私模式：内存缓存仍生效，不阻塞当前会话。
  }
}

function hasLaneOverrides(lab: V3LabOverrides): boolean {
  const lanes = lab.lanes;
  if (!lanes) return false;
  return Object.values(lanes).some((deck) =>
    deck ? Object.values(deck).some((lane) => lane && Object.keys(lane).length > 0) : false,
  );
}

function meaningful(lab: V3LabOverrides): boolean {
  const scalar = Object.entries(lab).some(([key, value]) => key !== 'lanes' && value !== undefined && value !== null);
  return scalar || hasLaneOverrides(lab);
}

export function recipePreset(recipeId: string): V3LabOverrides | undefined {
  const stored = readAll()[recipeId];
  return stored?.lab ? clone(stored.lab) : undefined;
}

export function hasRecipePreset(recipeId: string): boolean {
  return Boolean(readAll()[recipeId]);
}

export function saveRecipePreset(recipeId: string, lab: V3LabOverrides): void {
  if (!recipeId) return;
  const all = readAll();
  const copy = clone(lab);
  if (!meaningful(copy)) {
    delete all[recipeId];
  } else {
    all[recipeId] = { v: PRESET_VERSION, lab: copy, updatedAt: Date.now() };
  }
  writeAll();
}

export function clearRecipePreset(recipeId: string): void {
  const all = readAll();
  delete all[recipeId];
  writeAll();
}
