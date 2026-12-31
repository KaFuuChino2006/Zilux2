// 由 scripts/generate-lyric-effect-plugins.mjs 生成。
import { createKineticStage } from '../ui/kineticStage';
import { openKineticSettings } from '../ui/kineticSettingsPanel';
import { registerLyricEffect } from '../ui/lyricEffectRegistry';
import type { LumiereMode } from '../ui/lyricStage';

registerLyricEffect({
  id: 'kinetic' as LumiereMode,
  label: "跃格",
  hint: "文字沿着色带、弧线和阶梯排列，镜头从一个几何图形拉远，再穿入下一句。",
  order: 17,
  settings: {
    action: "跃格设置…",
    hint: "调整几何排版、配色、镜头推拉、旋转和换句节奏",
    open: () => openKineticSettings(),
  },
  hooks: {
    transparency: true,
    onSharedStyle: (stage) => (stage as any).applyTextSettings(),
  },
  create: () => createKineticStage() as any,
});
