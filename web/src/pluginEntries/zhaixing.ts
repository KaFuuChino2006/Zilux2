// 由 scripts/generate-lyric-effect-plugins.mjs 生成。
import { createZhaixingStage } from '../ui/zhaixing';
import { openZhaixingSettingsSheet } from '../ui/zhaixingSettingsPanel';
import { registerLyricEffect } from '../ui/lyricEffectRegistry';
import type { LumiereMode } from '../ui/lyricStage';

registerLyricEffect({
  id: 'zhaixing' as LumiereMode,
  label: "摘星",
  hint: "从银心涌出的星尘沿旋臂聚成歌词。拖动环视，滚轮缩放，右键拖动平移，双击复位。",
  order: 16,
  settings: {
    action: "摘星设置…",
    hint: "调整银河色彩、倾角、转速、亮度和星尘聚字节奏，预览歌词与译文",
    open: () => openZhaixingSettingsSheet(),
  },
  hooks: {
    transparency: true,
    onTheme: (stage, theme, palette) => (stage as any).setTheme(theme, palette),
  },
  create: () => createZhaixingStage() as any,
});
