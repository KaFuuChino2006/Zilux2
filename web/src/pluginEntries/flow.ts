// 由 scripts/generate-lyric-effect-plugins.mjs 生成。
import { createFlowStage } from '../ui/flow';
import { openFlowSettingsSheet } from '../ui/flowSettingsPanel';
import { registerLyricEffect, type LyricEffectContext } from '../ui/lyricEffectRegistry';
import type { LumiereMode } from '../ui/lyricStage';

function create(context: LyricEffectContext) {
  return createFlowStage({
    createFlowScene: context.createFlowScene as any,
    preloadLyricSong: context.preloadLyricSong as any,
    lyricsBackgroundMode: context.lyricsBackgroundMode,
  }) as any;
}

registerLyricEffect({
  id: 'flow' as LumiereMode,
  label: "拼合",
  hint: "按句分镜排版、镜头连续推移，歌词逐字入场；网点几何底纹配反色大字，强节奏的歌最带感",
  order: 4,
  settings: {
    action: "拼合设置…",
    hint: "背景与歌词独立配色、封面取色、段落换色、多角度运镜",
    open: () => openFlowSettingsSheet(),
  },
  hooks: {
    stageGroup: 'flow',
    transparency: true,
    onTheme: (stage, theme) => (stage as any).setTheme(theme),
    onPalette: (stage, colors) => (stage as any).setPalette(colors),
  },
  create: (context: LyricEffectContext) => create(context) as any,
});
