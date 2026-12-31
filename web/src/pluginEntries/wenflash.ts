// 由 scripts/generate-lyric-effect-plugins.mjs 生成。
import { createFlowStage } from '../ui/flow';
import { openWenflashSettingsSheet } from '../ui/wenflashSettingsPanel';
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
  id: 'wenflash' as LumiereMode,
  label: "文闪",
  hint: "逐字落位，旧句停留后散开",
  order: 5,
  settings: {
    action: "文闪设置…",
    hint: "入场、闪烁、亮拍外观与模糊",
    open: () => openWenflashSettingsSheet(),
  },
  hooks: {
    stageGroup: 'flow',
    transparency: true,
    extraClasses: ['flow', 'overlap'],
    onTheme: (stage, theme) => (stage as any).setTheme(theme),
    onPalette: (stage, colors) => (stage as any).setPalette(colors),
  },
  create: (context: LyricEffectContext) => create(context) as any,
});
