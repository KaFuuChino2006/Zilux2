// 由 scripts/generate-lyric-effect-plugins.mjs 生成。
import { createSignalStage } from '../ui/signal';
import { openSignalSettings } from '../ui/worldSettingsPanel';
import { registerLyricEffect } from '../ui/lyricEffectRegistry';
import type { LumiereMode } from '../ui/lyricStage';

registerLyricEffect({
  id: 'signal' as LumiereMode,
  label: "失真频道",
  hint: "歌词在弧面电视上接力点亮，镜头绕到背面站台时，整句汇入主屏。",
  order: 3,
  settings: {
    action: "失真频道设置…",
    hint: "设置封面取色、随机环绕、电视故障、文字出入场、聚光灯和辉光",
    open: () => openSignalSettings(),
  },
  hooks: {
    transparency: true,
    onSharedStyle: (stage) => (stage as any).applyTextSettings(),
  },
  create: () => createSignalStage() as any,
});
