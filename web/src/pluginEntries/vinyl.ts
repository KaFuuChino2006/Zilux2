// 由 scripts/generate-lyric-effect-plugins.mjs 生成。
import { createVinylStage } from '../ui/vinyl';
import { openVinylSettingsSheet } from '../ui/vinylSettingsPanel';
import { registerLyricEffect } from '../ui/lyricEffectRegistry';
import type { LumiereMode } from '../ui/lyricStage';

registerLyricEffect({
  id: 'vinyl' as LumiereMode,
  label: "唱片",
  hint: "暖褐聆听室 + 33⅓ 转黑胶 + 黄铜唱臂：歌词压在唱片下方逐词点亮，暂停时唱片渐停、唱臂抬起；到「快捷设置 → 唱片设置」可细调盘面、唱臂与歌词样式",
  order: 10,
  settings: {
    action: "唱片设置…",
    hint: "唱片：歌词字体/颜色/排布、盘面配色、转速、唱臂与尘埃",
    open: () => openVinylSettingsSheet(),
  },
  hooks: {
    transparency: true,
    infiniteClosingCredits: true,
    onFont: (stage) => (stage as any).refreshAppearance(),
  },
  create: () => createVinylStage() as any,
});
