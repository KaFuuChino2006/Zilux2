/**
 * 跟随当前歌曲封面的整站主题色。
 *
 * 取色来自 `coverColorsOfUrl`（宿主 /api/cover/colors 优先，失败才 canvas 采样），
 * 选中后交给 `applyAccentColor(..., { animate:true })` 做 1.1s 插值——
 * 切歌时控制色、页面底色、面板底色一起流过去，不会硬切。
 */
import type { OnlineTrack } from '../online/types';
import { rebindCoverUrl } from '../online/artwork';
import { onPlayer, playerState } from './player';
import { coverColorsOfUrl, fallbackColors } from './coverColors';
import { applyAccentColor, currentTheme, readAccentColor, readFollowTrackTheme, THEMES } from './theme';

type Rgb = [number, number, number];

function parseRgb(value: string): Rgb | null {
  const hex = /^#?([0-9a-f]{6})$/i.exec(value.trim());
  if (hex) {
    const n = Number.parseInt(hex[1]!, 16);
    return [(n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff];
  }
  const hsl = /^hsl\(\s*([0-9.]+)\s+([0-9.]+)%\s+([0-9.]+)%\s*\)$/i.exec(value.trim());
  if (!hsl) return null;
  const h = ((Number(hsl[1]) % 360) + 360) % 360 / 360;
  const s = Math.max(0, Math.min(1, Number(hsl[2]) / 100));
  const l = Math.max(0, Math.min(1, Number(hsl[3]) / 100));
  if (s === 0) {
    const v = Math.round(l * 255);
    return [v, v, v];
  }
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const channel = (t: number): number => {
    let x = t;
    if (x < 0) x += 1;
    if (x > 1) x -= 1;
    if (x < 1 / 6) return p + (q - p) * 6 * x;
    if (x < 1 / 2) return q;
    if (x < 2 / 3) return p + (q - p) * (2 / 3 - x) * 6;
    return p;
  };
  return [channel(h + 1 / 3) * 255, channel(h) * 255, channel(h - 1 / 3) * 255];
}

function toHex([r, g, b]: Rgb): string {
  const part = (v: number): string => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0');
  return `#${part(r)}${part(g)}${part(b)}`;
}

function mix(from: Rgb, to: Rgb, amount: number): Rgb {
  return [from[0] + (to[0] - from[0]) * amount, from[1] + (to[1] - from[1]) * amount, from[2] + (to[2] - from[2]) * amount];
}

function luma([r, g, b]: Rgb): number {
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
}

function saturation([r, g, b]: Rgb): number {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  if (max === 0) return 0;
  return (max - min) / max;
}

/** 从主色 + palette 里挑一个既能当控制色、又不会太黑/太灰的颜色。 */
function pickAccent(dominant: string, palette: string[]): string | null {
  const dark = currentTheme() !== 'light';
  const targetLuma = dark ? 0.62 : 0.46;
  let best: { rgb: Rgb; score: number } | null = null;
  for (const raw of [dominant, ...palette].slice(0, 5)) {
    const rgb = parseRgb(raw);
    if (!rgb) continue;
    const l = luma(rgb);
    if (l < 0.10 || l > 0.93) continue;
    const s = saturation(rgb);
    const score = Math.min(1, s * 1.55) * 0.72 + (1 - Math.min(1, Math.abs(l - targetLuma) * 2.0)) * 0.28;
    if (!best || score > best.score) best = { rgb, score };
  }
  if (!best) return null;
  let rgb = best.rgb;
  if (dark && luma(rgb) < 0.40) rgb = mix(rgb, [235, 239, 248], 0.20);
  if (!dark && luma(rgb) > 0.74) rgb = mix(rgb, [24, 26, 32], 0.18);
  return toHex(rgb);
}

let lastKey = '';
let token = 0;

async function apply(stateTrack: OnlineTrack | null, force = false, animate = true): Promise<void> {
  if (!readFollowTrackTheme()) {
    lastKey = '';
    return;
  }
  // 端口/token 变化后重绑地址也会变：不能沿用过期的取色结果或 lastKey 去重。
  const key = stateTrack ? `${stateTrack.source}:${stateTrack.id}:${rebindCoverUrl(stateTrack.cover ?? '')}` : '';
  if (!force && key === lastKey) return;
  lastKey = key;
  const mine = ++token;
  if (!stateTrack) {
    applyAccentColor('', { animate });
    return;
  }
  let colors = null;
  try {
    colors = await coverColorsOfUrl(stateTrack.cover);
  } catch {
    colors = null;
  }
  if (mine !== token) return;
  const fallback = fallbackColors(`${stateTrack.title ?? ''} ${stateTrack.artist ?? ''}`);
  const dominant = colors?.dominant ?? fallback.dominant;
  const palette = colors?.palette ?? fallback.palette;
  const picked = pickAccent(dominant, palette);
  const base = THEMES[currentTheme()]?.tokens['--accent'] ?? '#d98aa4';
  applyAccentColor(picked ?? base, { animate });
}

/** 设置里重新打开「跟随歌曲」时立即按当前曲目刷一次。 */
export function refreshTrackAccent(options: { animate?: boolean } = {}): void {
  void apply(playerState().track, true, options.animate !== false);
}

/** 关闭跟随时恢复用户保存的控制色。 */
export function restoreManualAccent(options: { animate?: boolean } = {}): void {
  token += 1;
  lastKey = '';
  applyAccentColor(readAccentColor(), { animate: options.animate !== false });
}

export function initTrackAccent(): () => void {
  const off = onPlayer((state) => {
    void apply(state.track);
  });
  // 明暗切换后，自定义控制色/底色必须按新主题重算；跟封面则重新挑同一首歌的强调色。
  // 这时只换对比度，不做切歌/选色时的 1.1s 渐变；theme.ts 已同步带入当前色，不会闪默认粉。
  // theme.ts 不反向 import 本模块，通过事件解耦，避免循环依赖。
  const onThemeApplied = (): void => {
    if (readFollowTrackTheme()) refreshTrackAccent({ animate: false });
    else restoreManualAccent({ animate: false });
  };
  window.addEventListener('zilux:theme-applied', onThemeApplied);
  void apply(playerState().track, true);
  return () => {
    off();
    window.removeEventListener('zilux:theme-applied', onThemeApplied);
  };
}
