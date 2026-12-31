// 由 scripts/generate-lyric-effect-plugins.mjs 生成。
import { createCandyStage } from '../ui/candy';
import { openCandySettings } from '../ui/worldSettingsPanel';
import { registerLyricEffect } from '../ui/lyricEffectRegistry';
import type { LumiereMode } from '../ui/lyricStage';

registerLyricEffect({
  id: 'candy' as LumiereMode,
  label: "糖果飞行",
  hint: "糖衣字逐词弹出，镜头在分层画面间穿越、下落与翻转，可跟随封面配色。",
  order: 2,
  settings: {
    action: "糖果飞行设置…",
    hint: "设置封面配色、镜头路线、文字弹性、唱词互动与自动拆句",
    open: () => openCandySettings(),
  },
  hooks: {
    transparency: true,
  },
  create: () => createCandyStage() as any,
});
