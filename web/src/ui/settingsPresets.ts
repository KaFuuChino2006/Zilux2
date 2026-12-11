/**
 * 全量设置预设。
 *
 * 一个预设 = 当前宿主 `Settings` + 本地 `zilux2.*` 偏好键（歌词、AM、Flow、文字效果等）。
 * 不包含账号、收藏、歌单、播放记录、搜索历史、图片资源等个人数据。
 *
 * 跨版本加载策略：
 * - 核心设置按当前 `Settings` 结构逐段合并，缺失段保留当前值，未知字段由 normalizeSettings 丢弃；
 * - 偏好键按字符串原样恢复，旧版本多出来的键由各模块自行忽略，新版本新增的键不会被旧预设清空；
 * - 旧「设置导入导出」的 zilux2-settings 文件也能直接导入（只有核心设置）。
 */
import { normalizeSettings, patchSettings, type Settings, type SettingsPatch } from '../core/settings';
import { confirmDialog } from './confirmDialog';
import { h, icon, toast } from './dom';

const STORE_KEY = 'zilux2.presets.v1';
const STORE_VERSION = 1;
const PRESET_VERSION = 1;
const MAX_STORED_PRESETS = 20;
const MAX_STORE_BYTES = 3_800_000;
const MAX_PREFERENCE_VALUE_BYTES = 400_000;
const MAX_PREFERENCE_TOTAL_BYTES = 1_500_000;

const SETTINGS_SECTIONS = [
  'general',
  'appearance',
  'playback',
  'shortcuts',
  'downloads',
  'updates',
] as const;

/** 这些键是个人数据、缓存或会话，不进入预设。 */
const PRESET_EXCLUDED_KEYS = new Set([
  'zilux2.settings',
  'zilux2.presets.v1',
  'zilux2.appBgImage',
  'zilux2.analysisDemo',
  'zilux2.airplayLatencyMs',
  'zilux2.airplayVolumes',
  'zilux2.bgLyricsDoc',
  'zilux2.dlTick',
  'zilux2.flowRotation.v1',
  'zilux2.flowUpcoming',
  'zilux2.hotcues',
  'zilux2.lastPlay',
  'zilux2.lastPlayed',
  'zilux2.likedPage',
  'zilux2.likedSource',
  'zilux2.listeningStats',
  'zilux2.perf',
  'zilux2.qualityBySource',
  'zilux2.searchHistory',
  'zilux2.smartPlaylists',
  'zilux2.v3mix.rect.v1',
  'zilux2.wallpaperOptionsStamp',
  'zilux2.whatsNewSeen',
]);

const PRESET_EXCLUDED_PREFIXES = [
  'zilux2.guide.',
  'zilux2.dev.',
  'zilux2.local',
  'zilux2.micMix.',
];

export function isPresetPreferenceKey(key: string): boolean {
  if (!key.startsWith('zilux2.')) return false;
  if (PRESET_EXCLUDED_KEYS.has(key)) return false;
  return !PRESET_EXCLUDED_PREFIXES.some((prefix) => key.startsWith(prefix));
}

export interface SettingsPreset {
  schema: 1;
  name: string;
  createdAt: string;
  appVersion: string;
  settings: Settings;
  preferences: Record<string, string>;
}

export interface StoredSettingsPreset extends SettingsPreset {
  id: string;
}

interface PresetStore {
  version: 1;
  items: StoredSettingsPreset[];
}

interface PresetEnvelope {
  app: 'Zilux2';
  kind: 'zilux2-preset';
  version: number;
  name: string;
  createdAt: string;
  appVersion: string;
  settings: Settings;
  preferences: Record<string, string>;
}

interface PresetReadResult {
  ok: boolean;
  preset?: SettingsPreset;
  error?: string;
  warnings: string[];
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function cloneSettings(settings: Settings): Settings {
  return JSON.parse(JSON.stringify(settings)) as Settings;
}

function byteLength(text: string): number {
  try {
    return new TextEncoder().encode(text).byteLength;
  } catch {
    return text.length;
  }
}

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

function formatDateTime(date: Date): string {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(
    date.getHours(),
  )}:${pad2(date.getMinutes())}`;
}

function formatStamp(date: Date): string {
  return `${pad2(date.getMonth() + 1)}${pad2(date.getDate())}-${pad2(date.getHours())}${pad2(
    date.getMinutes(),
  )}`;
}

function defaultPresetName(date: Date = new Date()): string {
  return `预设 ${formatDateTime(date)}`;
}

function generateId(): string {
  return `preset_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function mergePresetSettings(raw: unknown, base: Settings): Settings {
  const data = asRecord(raw);
  if (!data) return cloneSettings(base);
  let recognized = 0;
  const merged: Record<string, unknown> = { version: 1 };
  for (const section of SETTINGS_SECTIONS) {
    const sectionData = asRecord(data[section]);
    if (sectionData) recognized += 1;
    merged[section] = { ...(base[section] as unknown as Record<string, unknown>), ...(sectionData ?? {}) };
  }
  if (recognized === 0) return cloneSettings(base);
  return normalizeSettings(merged);
}

/** 自定义头像以 base64 存在 huayu 偏好里；预设只带效果参数，不带图片。 */
function stripPreferenceAssets(key: string, value: string): string {
  if (key !== 'zilux2.huayu.settings') return value;
  try {
    const data = asRecord(JSON.parse(value));
    if (!data) return value;
    delete data.avatarLeftImage;
    delete data.avatarRightImage;
    return JSON.stringify(data);
  } catch {
    return value;
  }
}

function mergeJsonValue(base: unknown, incoming: unknown): unknown {
  const baseRecord = asRecord(base);
  const incomingRecord = asRecord(incoming);
  if (!baseRecord || !incomingRecord) return incoming;
  const merged: Record<string, unknown> = { ...baseRecord };
  for (const [key, value] of Object.entries(incomingRecord)) {
    merged[key] = key in merged ? mergeJsonValue(merged[key], value) : value;
  }
  return merged;
}

/** 旧预设缺的偏好键保留当前值，避免跨版本加载把新字段清成默认。 */
function mergePreferenceValue(current: string | null, incoming: string): string {
  if (current === null) return incoming;
  try {
    const base = JSON.parse(current);
    const next = JSON.parse(incoming);
    if (asRecord(base) && asRecord(next)) {
      return JSON.stringify(mergeJsonValue(base, next));
    }
  } catch {
    // 非 JSON 偏好按标量覆盖。
  }
  return incoming;
}

function sanitizePreferences(
  raw: unknown,
  warnings: string[],
): Record<string, string> {
  const data = asRecord(raw);
  if (!data) return {};
  const result: Record<string, string> = {};
  let total = 0;
  let skipped = 0;
  for (const [key, value] of Object.entries(data)) {
    if (!isPresetPreferenceKey(key) || typeof value !== 'string') continue;
    const clean = stripPreferenceAssets(key, value);
    const size = byteLength(clean);
    if (size > MAX_PREFERENCE_VALUE_BYTES || total + size > MAX_PREFERENCE_TOTAL_BYTES) {
      skipped += 1;
      continue;
    }
    result[key] = clean;
    total += size;
  }
  if (skipped > 0) warnings.push(`${skipped} 项数据过大，已跳过`);
  return result;
}

function collectPreferences(warnings: string[]): Record<string, string> {
  const result: Record<string, string> = {};
  let total = 0;
  try {
    for (let index = 0; index < window.localStorage.length; index += 1) {
      const key = window.localStorage.key(index);
      if (!key || !isPresetPreferenceKey(key)) continue;
      const raw = window.localStorage.getItem(key);
      if (raw === null) continue;
      const value = stripPreferenceAssets(key, raw);
      const size = byteLength(value);
      if (size > MAX_PREFERENCE_VALUE_BYTES) {
        warnings.push(`「${key}」数据过大，未写入预设`);
        continue;
      }
      if (total + size > MAX_PREFERENCE_TOTAL_BYTES) {
        warnings.push('偏好数据超过预设体积上限，后面的项目未写入');
        break;
      }
      result[key] = value;
      total += size;
    }
  } catch (err) {
    warnings.push(`读取本地偏好失败：${errorText(err)}`);
  }
  return result;
}

export function createSettingsPreset(
  name: string,
  settings: Settings,
  appVersion: string,
): { preset: SettingsPreset; warnings: string[] } {
  const warnings: string[] = [];
  const preferences = collectPreferences(warnings);
  const now = new Date();
  return {
    preset: {
      schema: PRESET_VERSION,
      name: name.trim().slice(0, 48) || defaultPresetName(now),
      createdAt: now.toISOString(),
      appVersion: appVersion || '未知',
      settings: cloneSettings(settings),
      preferences,
    },
    warnings,
  };
}

function normalizeStore(raw: unknown): StoredSettingsPreset[] {
  const data = asRecord(raw);
  const rows = Array.isArray(raw) ? raw : Array.isArray(data?.items) ? data.items : [];
  const result: StoredSettingsPreset[] = [];
  for (const row of rows) {
    const item = asRecord(row);
    if (!item || typeof item.id !== 'string' || typeof item.name !== 'string') continue;
    if (!asRecord(item.settings)) continue;
    result.push({
      id: item.id,
      schema: PRESET_VERSION,
      name: item.name,
      createdAt: typeof item.createdAt === 'string' ? item.createdAt : new Date().toISOString(),
      appVersion: typeof item.appVersion === 'string' ? item.appVersion : '未知',
      settings: normalizeSettings(item.settings),
      preferences: sanitizePreferences(item.preferences, []),
    });
  }
  return result;
}

export function listSettingsPresets(): StoredSettingsPreset[] {
  try {
    const raw = window.localStorage.getItem(STORE_KEY);
    if (!raw) return [];
    return normalizeStore(JSON.parse(raw));
  } catch (err) {
    console.warn('[settingsPresets] 读取本地预设失败', err);
    return [];
  }
}

function writeStore(items: StoredSettingsPreset[]): void {
  const store: PresetStore = { version: STORE_VERSION, items };
  const text = JSON.stringify(store);
  if (byteLength(text) > MAX_STORE_BYTES) {
    throw new Error('本地预设空间已满，请先删除一些旧预设');
  }
  try {
    window.localStorage.setItem(STORE_KEY, text);
  } catch (err) {
    throw new Error(`写入本地预设失败：${errorText(err)}`);
  }
}

export function saveSettingsPreset(preset: SettingsPreset): StoredSettingsPreset {
  const items = listSettingsPresets();
  if (items.length >= MAX_STORED_PRESETS) {
    throw new Error(`最多保存 ${MAX_STORED_PRESETS} 个预设，请先删除不用的预设`);
  }
  const stored: StoredSettingsPreset = { ...preset, id: generateId() };
  writeStore([stored, ...items]);
  return stored;
}

export function deleteSettingsPreset(id: string): void {
  writeStore(listSettingsPresets().filter((item) => item.id !== id));
}

function presetEnvelope(preset: SettingsPreset): PresetEnvelope {
  return {
    app: 'Zilux2',
    kind: 'zilux2-preset',
    version: PRESET_VERSION,
    name: preset.name,
    createdAt: preset.createdAt,
    appVersion: preset.appVersion,
    settings: preset.settings,
    preferences: preset.preferences,
  };
}

export function settingsPresetToJson(preset: SettingsPreset): string {
  return JSON.stringify(presetEnvelope(preset), null, 2);
}

function safeFilename(name: string): string {
  return (
    name
      .replace(/[\\/:*?"<>|\s]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 36) || 'zilux2-preset'
  );
}

export function settingsPresetFilename(preset: SettingsPreset, date: Date = new Date()): string {
  return `zilux2-preset-${safeFilename(preset.name)}-${formatStamp(date)}.json`;
}

interface SaveFileHandle {
  name: string;
  createWritable: () => Promise<{
    write: (data: string) => Promise<void>;
    close: () => Promise<void>;
  }>;
}

type SaveFilePickerWindow = Window & {
  showSaveFilePicker?: (options: {
    suggestedName?: string;
    types?: Array<{ description?: string; accept: Record<string, string[]> }>;
  }) => Promise<SaveFileHandle>;
};

function downloadPresetFile(filename: string, text: string): void {
  const blob = new Blob([text], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.rel = 'noopener';
  anchor.style.display = 'none';
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 4000);
}

/**
 * 导出预设。宿主支持文件系统访问 API 时走原生「另存为」，
 * 避免 WebView2 自带的下载气泡看起来像浏览器下载页。
 */
export async function exportSettingsPreset(preset: SettingsPreset): Promise<string | null> {
  const filename = settingsPresetFilename(preset);
  const text = settingsPresetToJson(preset);
  const picker = (window as SaveFilePickerWindow).showSaveFilePicker;
  if (typeof picker === 'function') {
    try {
      const handle = await picker.call(window, {
        suggestedName: filename,
        types: [{ description: 'Zilux2 设置预设', accept: { 'application/json': ['.json'] } }],
      });
      const writable = await handle.createWritable();
      await writable.write(text);
      await writable.close();
      return handle.name || filename;
    } catch (err) {
      if ((err as { name?: string })?.name === 'AbortError') return null;
      console.warn('[settingsPresets] 原生保存失败，回退下载', err);
    }
  }
  downloadPresetFile(filename, text);
  return filename;
}

export function parseSettingsPreset(
  text: string,
  base: Settings,
): PresetReadResult {
  const warnings: string[] = [];
  const trimmed = text.trim();
  if (!trimmed) return { ok: false, error: '文件内容为空', warnings };

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch (err) {
    return { ok: false, error: `不是有效的 JSON：${errorText(err)}`, warnings };
  }

  const root = asRecord(parsed);
  if (!root) return { ok: false, error: '预设文件的顶层不是 JSON 对象', warnings };

  if (typeof root.app === 'string' && root.app !== 'Zilux2') {
    return { ok: false, error: `不是 Zilux2 的预设文件（app=${root.app}）`, warnings };
  }

  const kind = typeof root.kind === 'string' ? root.kind : '';
  const version = typeof root.version === 'number' ? root.version : null;
  if (kind && kind !== 'zilux2-preset' && kind !== 'zilux2-settings') {
    warnings.push(`文件类型是 ${kind}，已按兼容模式尝试导入`);
  }
  if (kind === 'zilux2-settings') {
    warnings.push('这是旧版设置备份，只包含核心设置；歌词与效果偏好需要新版预设');
  }
  if (version !== null && version !== PRESET_VERSION) {
    warnings.push(`预设版本为 v${version}，已按当前 v${PRESET_VERSION} 兼容导入`);
  }

  const nestedSettings = asRecord(root.settings);
  const bareSettings = SETTINGS_SECTIONS.some((section) => asRecord(root[section]) !== null);
  const rawSettings = nestedSettings ?? (bareSettings ? root : null);
  const rawPreferences = asRecord(root.preferences) ?? asRecord(root.prefs);
  if (!rawSettings && !rawPreferences) {
    return { ok: false, error: '文件里没有可识别的设置或偏好', warnings };
  }

  const settings = mergePresetSettings(rawSettings, base);
  const preferences = sanitizePreferences(rawPreferences, warnings);
  if (!rawSettings && Object.keys(preferences).length === 0) {
    return { ok: false, error: '文件里没有可恢复的设置项', warnings };
  }

  const createdAt =
    typeof root.createdAt === 'string' && !Number.isNaN(Date.parse(root.createdAt))
      ? root.createdAt
      : new Date().toISOString();
  const name =
    typeof root.name === 'string' && root.name.trim()
      ? root.name.trim().slice(0, 48)
      : defaultPresetName();

  return {
    ok: true,
    warnings,
    preset: {
      schema: PRESET_VERSION,
      name,
      createdAt,
      appVersion: typeof root.appVersion === 'string' ? root.appVersion : '未知',
      settings,
      preferences,
    },
  };
}

export interface ApplySettingsPresetResult {
  settings: Settings;
  preferenceCount: number;
  warnings: string[];
}

/** 应用预设：先写偏好，再 patch 核心设置，稍等宿主持久化后重载界面。 */
export async function applySettingsPreset(
  preset: SettingsPreset,
  base: Settings,
): Promise<ApplySettingsPresetResult> {
  const warnings: string[] = [];
  const nextSettings = mergePresetSettings(preset.settings, base);
  const preferences = sanitizePreferences(preset.preferences, warnings);
  let preferenceCount = 0;

  for (const [key, value] of Object.entries(preferences)) {
    try {
      const current = window.localStorage.getItem(key);
      window.localStorage.setItem(key, mergePreferenceValue(current, value));
      preferenceCount += 1;
    } catch (err) {
      warnings.push(`「${key}」写入失败，已跳过`);
      console.warn('[settingsPresets] 写入偏好失败', key, err);
    }
  }

  const patch: SettingsPatch = {
    general: nextSettings.general,
    appearance: nextSettings.appearance,
    playback: nextSettings.playback,
    shortcuts: nextSettings.shortcuts,
    downloads: nextSettings.downloads,
    updates: nextSettings.updates,
  };
  patchSettings(patch);
  // 宿主 patch 是 IPC 异步落盘：等一拍再重载，避免刚应用就被旧快照覆盖。
  await new Promise<void>((resolve) => window.setTimeout(resolve, 650));
  window.location.reload();
  return { settings: nextSettings, preferenceCount, warnings };
}

export interface SettingsPresetPanelOptions {
  getSettings: () => Settings;
  getAppVersion: () => string;
  notify?: (message: string, kind?: 'info' | 'error') => void;
}

export interface SettingsPresetPanelHandle {
  element: HTMLElement;
  dispose: () => void;
}

export function buildSettingsPresetPanel(
  options: SettingsPresetPanelOptions,
): SettingsPresetPanelHandle {
  const notify =
    options.notify ?? ((message: string, kind: 'info' | 'error' = 'info') => toast(message, kind));
  let disposed = false;

  const nameInput = h('input', {
    class: 'set-preset-input',
    type: 'text',
    maxlength: 48,
    placeholder: '给这套设置起个名字（可留空）',
    'aria-label': '预设名称',
  }) as HTMLInputElement;

  const saveBtn = h(
    'button',
    { type: 'button', class: 'btn btn-sm set-preset-save-btn', 'data-qa': 'settings-preset-save' },
    icon('plus', 14),
    h('span', { text: '保存当前' }),
  );

  const list = h('div', { class: 'set-preset-list', 'data-qa': 'settings-preset-list' });
  const listCount = h('span', { class: 'set-preset-count' });
  const fileInput = h('input', {
    type: 'file',
    accept: '.json,application/json',
    style: 'display:none',
  }) as HTMLInputElement;

  const importBtn = h(
    'button',
    { type: 'button', class: 'btn btn-sm set-preset-import', 'data-qa': 'settings-preset-import' },
    icon('folder', 14),
    h('span', { text: '从文件加载' }),
  );

  const renderList = (): void => {
    list.textContent = '';
    const items = listSettingsPresets();
    listCount.textContent = items.length > 0 ? `${items.length} / ${MAX_STORED_PRESETS}` : '';
    if (items.length === 0) {
      list.append(h('div', { class: 'set-preset-empty', text: '还没有保存的预设' }));
      return;
    }
    for (const item of items) {
      const loadBtn = h(
        'button',
        { type: 'button', class: 'btn btn-sm set-preset-action is-primary' },
        icon('play', 12),
        h('span', { text: '加载' }),
      );
      const exportBtn = h(
        'button',
        { type: 'button', class: 'btn btn-sm set-preset-action' },
        icon('download', 12),
        h('span', { text: '导出' }),
      );
      const deleteBtn = h(
        'button',
        { type: 'button', class: 'btn btn-sm set-preset-action is-danger' },
        icon('trash', 12),
        h('span', { text: '删除' }),
      );

      loadBtn.addEventListener('click', () => {
        void onLoad(item);
      });
      exportBtn.addEventListener('click', () => {
        void (async () => {
          try {
            const filename = await exportSettingsPreset(item);
            if (filename) notify(`已导出：${filename}`);
          } catch (err) {
            notify(`导出失败：${errorText(err)}`, 'error');
          }
        })();
      });
      deleteBtn.addEventListener('click', () => {
        void onDelete(item);
      });

      const when = formatDateTime(new Date(item.createdAt));
      const count = Object.keys(item.preferences ?? {}).length;
      const meta = `${when} · v${item.appVersion || '未知'} · ${count} 项偏好`;
      list.append(
        h(
          'div',
          { class: 'set-preset-row', 'data-preset-id': item.id },
          h(
            'div',
            { class: 'set-preset-main' },
            h('div', { class: 'set-preset-name', text: item.name, title: item.name }),
            h('div', { class: 'set-preset-meta', text: meta }),
          ),
          h('div', { class: 'set-preset-actions' }, loadBtn, exportBtn, deleteBtn),
        ),
      );
    }
  };

  const onSave = (): void => {
    if (disposed) return;
    try {
      const { preset, warnings } = createSettingsPreset(
        nameInput.value,
        options.getSettings(),
        options.getAppVersion(),
      );
      saveSettingsPreset(preset);
      nameInput.value = '';
      renderList();
      notify(
        warnings.length > 0
          ? `已保存「${preset.name}」，${warnings.length} 项数据未写入`
          : `已保存预设「${preset.name}」`,
      );
    } catch (err) {
      notify(`保存预设失败：${errorText(err)}`, 'error');
    }
  };

  const onLoad = async (item: StoredSettingsPreset): Promise<void> => {
    if (disposed) return;
    const confirmed = await confirmDialog({
      title: '加载设置预设',
      message: `加载「${item.name}」？`,
      detail:
        '会覆盖当前全部设置与歌词效果，并重载界面。账号、收藏、歌单、播放记录和搜索历史不在预设内，不会被改动。',
      confirmText: '加载并重载',
      tone: 'default',
      iconName: 'refresh',
    });
    if (!confirmed || disposed) return;
    try {
      notify('正在应用预设…');
      const result = await applySettingsPreset(item, options.getSettings());
      if (result.warnings.length > 0) {
        notify(`预设已应用，${result.warnings.length} 项提示`, 'info');
      }
    } catch (err) {
      notify(`加载预设失败：${errorText(err)}`, 'error');
    }
  };

  const onDelete = async (item: StoredSettingsPreset): Promise<void> => {
    if (disposed) return;
    const confirmed = await confirmDialog({
      title: '删除设置预设',
      message: `删除「${item.name}」？`,
      detail: '只删除这条本地预设，不会改动当前设置。',
      confirmText: '删除',
      tone: 'danger',
      iconName: 'trash',
    });
    if (!confirmed || disposed) return;
    try {
      deleteSettingsPreset(item.id);
      renderList();
      notify(`已删除预设「${item.name}」`);
    } catch (err) {
      notify(`删除预设失败：${errorText(err)}`, 'error');
    }
  };

  saveBtn.addEventListener('click', onSave);
  nameInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      onSave();
    }
  });
  importBtn.addEventListener('click', () => {
    fileInput.value = '';
    fileInput.click();
  });
  fileInput.addEventListener('change', () => {
    const file = fileInput.files && fileInput.files.length > 0 ? fileInput.files[0] : null;
    if (!file) return;
    void (async () => {
      importBtn.setAttribute('disabled', '');
      try {
        const text = await file.text();
        const result = parseSettingsPreset(text, options.getSettings());
        if (!result.ok || !result.preset) {
          notify(result.error ?? '预设文件无法识别', 'error');
          return;
        }
        const stored = saveSettingsPreset(result.preset);
        renderList();
        const warning = result.warnings.length > 0 ? `（${result.warnings.length} 项兼容提示）` : '';
        notify(`已导入「${stored.name}」${warning}，点“加载”即可应用`);
      } catch (err) {
        notify(`导入预设失败：${errorText(err)}`, 'error');
      } finally {
        importBtn.removeAttribute('disabled');
      }
    })();
  });

  const root = h(
    'div',
    { class: 'set-preset', 'data-qa': 'settings-presets' },
    h('div', { class: 'set-preset-save' }, nameInput, saveBtn),
    h('div', {
      class: 'set-preset-note',
      text: '保存当前全部设置、歌词与文字效果。预设不包含账号、收藏、歌单、播放记录和图片资源。',
    }),
    h(
      'div',
      { class: 'set-preset-list-head' },
      h('span', { text: '已保存的预设' }),
      listCount,
    ),
    list,
    h(
      'div',
      { class: 'set-preset-foot' },
      importBtn,
      h('span', {
        class: 'set-preset-foot-note',
        text: '导入只加入列表，确认后再加载；旧版设置备份也能读。',
      }),
    ),
    fileInput,
  );

  renderList();

  return {
    element: root,
    dispose: () => {
      if (disposed) return;
      disposed = true;
      root.remove();
    },
  };
}
