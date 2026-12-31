// 由 scripts/generate-lyric-effect-plugins.mjs 生成。
import { createFlowStage } from '../ui/flow';
import { openOverlapSettingsSheet } from '../ui/overlapSettingsPanel';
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
  id: 'overlap' as LumiereMode,
  label: "重合",
  hint: "逐字运镜，上一句留在画面中，隔一句再退出",
  order: 6,
  settings: {
    action: "重合设置…",
    hint: "配色、字号、跟随运镜、旋转概率与角度、落点散开、旧句消散、括号/轨迹/弧线/刻度尺",
    open: () => openOverlapSettingsSheet(),
  },
  hooks: {
    stageGroup: 'flow',
    transparency: true,
    extraClasses: ['flow'],
    onTheme: (stage, theme) => (stage as any).setTheme(theme),
    onPalette: (stage, colors) => (stage as any).setPalette(colors),
  },
  create: (context: LyricEffectContext) => create(context) as any,
});
