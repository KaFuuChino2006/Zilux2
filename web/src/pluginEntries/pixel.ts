// 由 scripts/generate-lyric-effect-plugins.mjs 生成。
import { createPixelStage } from '../ui/pixel';
import { openPixelSettings } from '../ui/worldSettingsPanel';
import { registerLyricEffect } from '../ui/lyricEffectRegistry';
import type { LumiereMode } from '../ui/lyricStage';

registerLyricEffect({
  id: 'pixel' as LumiereMode,
  label: "像素旅途",
  hint: "和围巾小狐一起踩过歌词，在落日海港、森林与星河间穿行。",
  order: 1,
  settings: {
    action: "像素旅途设置…",
    hint: "选择旅途风景、踩字冒险、像素爆破和世界漫游，调整歌词与画质",
    open: () => openPixelSettings(),
  },
  hooks: {
    transparency: true,
  },
  create: () => createPixelStage() as any,
});
