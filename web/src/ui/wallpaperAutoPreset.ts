/**
 * 外观联动（第 84 轮 A）：主题在 light / dark 之间切换时，自动应用名字里
 * 带「暗 / dark」或「亮 / light」的 appearance 预设。
 *
 * 只认 kind === 'appearance' 的预设 —— manual 预设是用户手动切场景用的，
 * 被主题切换悄悄改掉会很突然。
 */
import { fetchOptions, fetchPresets, patchOptions, type WallpaperOptions, type WallpaperPreset } from '../wallpaper/client';
import { currentTheme } from './theme';

const DARK_HINTS = ['暗', '夜间', '夜晚', 'dark', 'night'];
const LIGHT_HINTS = ['亮', '白天', '日间', 'light', 'day'];

function pickPreset(presets: WallpaperPreset[], dark: boolean): number | null {
  const hints = dark ? DARK_HINTS : LIGHT_HINTS;
  const match = presets.find((preset) => {
    if (preset.kind !== 'appearance') return false;
    const name = (preset.name || '').toLowerCase();
    return hints.some((hint) => name.includes(hint.toLowerCase()));
  });
  return match ? match.id : null;
}

let started = false;
let lastTheme = '';
let queuedTheme = '';
let handledTheme = '';
let draining = false;

async function applyForTheme(theme: string): Promise<void> {
  try {
    const state = await fetchOptions();
    const options = state.options as WallpaperOptions;
    if (options.appearanceLink !== true) return;
    // 取选项期间又切了主题：这次请求已经过时，交给队列直接处理最新主题。
    if (theme !== queuedTheme) return;

    const { items } = await fetchPresets();
    if (theme !== queuedTheme) return;
    const presets = items;
    const presetId = pickPreset(presets, theme === 'dark');
    if (!presetId) return;

    const preset = presets.find((item) => item.id === presetId);
    if (!preset) return;

    // 只把 payload 里出现过的键打回去，避免把整份 options 覆盖掉。
    const patch: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(preset.payload || {})) {
      patch[key] = value;
    }
    if (Object.keys(patch).length === 0) return;
    // 已经拿到预设、只差提交时再次核对，避免把旧主题的预设发给刚切过去的界面。
    if (theme !== queuedTheme) return;
    await patchOptions(patch);
  } catch {
    /* 联动失败不影响主流程 */
  }
}

async function drainThemeQueue(): Promise<void> {
  if (draining) return;
  draining = true;
  try {
    // 不丢弃切换期间的请求：同一时间只跑一条链路，每次完成后若主题又变了，继续收敛到最新主题。
    // 写请求已经发出后才发生切换的情况，也会由下一轮最新主题覆盖，不会被旧响应留在错误状态。
    while (handledTheme !== queuedTheme) {
      const target = queuedTheme;
      await applyForTheme(target);
      handledTheme = target;
    }
  } finally {
    draining = false;
  }
}

let linkObserver: MutationObserver | null = null;

/** 幂等：壁纸功能插件 activate 时调一次；返回的停止函数在插件停用/卸载时断开监听。 */
export function startAppearanceLink(): () => void {
  if (started) return stopAppearanceLink;
  started = true;
  lastTheme = currentTheme();
  queuedTheme = lastTheme;
  handledTheme = lastTheme;

  linkObserver = new MutationObserver(() => {
    const theme = currentTheme();
    if (theme === lastTheme) return;
    lastTheme = theme;
    queuedTheme = theme;
    void drainThemeQueue();
  });
  linkObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  return stopAppearanceLink;
}

/** 停掉外观联动（壁纸功能插件停用 / 卸载时调用）。 */
export function stopAppearanceLink(): void {
  linkObserver?.disconnect();
  linkObserver = null;
  started = false;
}
