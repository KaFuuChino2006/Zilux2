// 由 scripts/generate-lyric-effect-plugins.mjs 生成。
import { AmStage } from '../ui/amStage';
import { openAmSettingsSheet } from '../ui/amSettingsPanel';
import { registerLyricEffect } from '../ui/lyricEffectRegistry';
import type { LumiereMode } from '../ui/lyricStage';
import { amSettings } from '../ui/amSettings';

amSettings();

registerLyricEffect({
  id: 'am' as LumiereMode,
  label: "AM样式",
  hint: "仿 Apple Music：左侧大封面、左对齐大字歌词、当前行弹簧放大、上下句虚化；逐词擦亮，当前词轻微上浮",
  order: 12,
  settings: {
    action: "AM 设置…",
    hint: "抬升节奏/排版/滚动/背景旋转/歌词细节",
    open: () => openAmSettingsSheet(),
  },
  hooks: {
    transparency: true,
    pairedLayout: true,
    infiniteClosingCredits: true,
    onFont: (stage) => (stage as any).refreshFont(),
    onSpectrum: (stage, bands) => (stage as any).setExternalSpectrum(bands),
    onFrame: (stage, f) => (stage as any).update(f.layoutDoc, f.clockPositionMs + f.offsetMs, f.durationMs, f.playing, f.track, f.offsetMs, f.rate),
  },
  create: () => new AmStage() as any,
});
