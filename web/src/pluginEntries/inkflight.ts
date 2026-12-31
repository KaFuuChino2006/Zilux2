// 由 scripts/generate-lyric-effect-plugins.mjs 生成。
import { createInkflightStage } from '../ui/inkflight/stage';
import { openInkflightSettings } from '../ui/inkflight/panel';
import { registerLyricEffect } from '../ui/lyricEffectRegistry';
import type { LumiereMode } from '../ui/lyricStage';

registerLyricEffect({
  id: 'inkflight' as LumiereMode,
  label: "浮光手迹",
  hint: "银字逐个翻面，红线绕字、斜切、断开，还会盘香、编辫、穿针、飞白、星屑、书签、惊雷、取景与引路。镜头沿歌声穿行，选「线条引导」时顺着红线跟拍；弧光扫过时切换暗夜与纸白。",
  order: 18,
  settings: {
    action: "浮光手迹设置…",
    hint: "切换暗夜与纸白，调整运镜（含「线条引导」）、景深、字号和红线装饰",
    open: () => openInkflightSettings(),
  },
  hooks: {
    transparency: true,
    onTheme: (stage, theme, palette) => (stage as any).setTheme(theme, palette),
    onSharedStyle: (stage) => (stage as any).applyTextSettings(),
  },
  create: () => createInkflightStage() as any,
});
