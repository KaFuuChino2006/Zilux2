// 由 scripts/generate-lyric-effect-plugins.mjs 生成。
import { createSandglintStage } from '../ui/sandglintStage';
import { openSandglintSettingsSheet } from '../ui/sandglintSettingsPanel';
import { registerLyricEffect } from '../ui/lyricEffectRegistry';
import type { LumiereMode } from '../ui/lyricStage';

registerLyricEffect({
  id: 'sandglint' as LumiereMode,
  label: "流麻闪粉",
  hint: "歌词随歌声逐词浮现，唱完后化成彩色闪粉，随颜料缓缓流动。",
  order: 14,
  settings: {
    action: "流麻闪粉设置…",
    hint: "调整歌词聚散、字形排版、配色、闪粉、跟随运镜和原有视角。",
    open: () => openSandglintSettingsSheet(),
  },
  hooks: {
    transparency: true,
    timed: true,
    onFrame: (stage, f) => {
      const time = f.playing && !f.external ? f.displayPositionMs : f.statePositionMs;
      (stage as any).update(time + f.offsetMs, f.playing, f.timedLines, 0, f.title, f.coverColors, f.pulseLevel, f.external);
    },
  },
  create: () => createSandglintStage() as any,
});
