/**
 * 歌词页与效果插件之间唯一的“背景配色”通道。
 * 歌词页只写这里；房间 / 唱片插件从 core 读取，不直接互相 import。
 */
export type LyricBackgroundMode = 'solid' | 'cover' | 'gradient';

let mode: LyricBackgroundMode = 'gradient';
let palette: string[] | null = null;

export function setLyricBackgroundTint(nextMode: LyricBackgroundMode, nextPalette: string[] | null): void {
  mode = nextMode;
  palette = nextPalette ? [...nextPalette] : null;
}

export function currentLyricBackgroundTint(): { mode: LyricBackgroundMode; palette: string[] } {
  return { mode, palette: palette ? [...palette] : [] };
}
