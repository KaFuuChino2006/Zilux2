// 由 scripts/generate-lyric-effect-plugins.mjs 生成。
import { createMoonfallStage } from '../ui/moonfallStage';
import { openMoonfallSettingsSheet } from '../ui/moonfallSettingsPanel';
import { registerLyricEffect } from '../ui/lyricEffectRegistry';
import type { LumiereMode } from '../ui/lyricStage';

registerLyricEffect({
  id: 'moonfall' as LumiereMode,
  label: "月落星阶",
  hint: "沿螺旋金阶向前推进或向后拉远，月相渐变，歌词随阶梯起伏。",
  order: 15,
  settings: {
    action: "月落星阶设置…",
    hint: "固定或调节镜头，设置弧形歌词、阶梯光浪、月亮和星空。",
    open: () => openMoonfallSettingsSheet(),
  },
  hooks: {
    transparency: true,
    timed: true,
    onFrame: (stage, f) => {
      const time = f.playing && !f.external ? f.displayPositionMs : f.statePositionMs;
      (stage as any).update(time + f.offsetMs, f.playing, f.timedLines, 0, f.title, f.coverColors, f.pulseLevel, f.external);
    },
  },
  create: () => createMoonfallStage() as any,
});
