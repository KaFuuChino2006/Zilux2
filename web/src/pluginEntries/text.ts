// 由 scripts/generate-lyric-effect-plugins.mjs 生成。
import { createLumiereStage } from '../ui/lumiere';
import { openTextSettingsSheet } from '../ui/textSettingsPanel';
import { lyricTextSettingsFor } from '../ui/lumiereSettings';
import { registerLyricEffect } from '../ui/lyricEffectRegistry';
import type { LumiereMode } from '../ui/lyricStage';

registerLyricEffect({
  id: 'text' as LumiereMode,
  label: "纯字",
  hint: "发光大字、关键字自动染色、逐字点亮；到「文字设置」里还能加背景光柱与雾",
  order: 7,
  settings: {
    action: "文字设置…",
    hint: "纯字：字号观感、亮度、辉光、崩解、残影、光感与画质",
    open: () => openTextSettingsSheet(),
  },
  hooks: {
    transparency: true,
    extraClasses: ['lumiere-pure'],
    onTheme: (stage, theme, palette) => (stage as any).setTheme(theme, palette),
    onTextSettings: (stage, settings) => (stage as any).applyTextSettings(settings ?? lyricTextSettingsFor('text')),
    onLineChange: (stage) => (stage as any).pulse(),
  },
  create: () => createLumiereStage({ textOnly: true }) as any,
});
