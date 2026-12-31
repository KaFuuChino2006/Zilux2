// 由 scripts/generate-lyric-effect-plugins.mjs 生成。
import { createHuayuStage } from '../ui/huayu';
import { openHuayuSettingsSheet } from '../ui/huayuSettingsPanel';
import { registerLyricEffect } from '../ui/lyricEffectRegistry';
import type { LumiereMode } from '../ui/lyricStage';

registerLyricEffect({
  id: 'huayu' as LumiereMode,
  label: "话语",
  hint: "把每句歌词拆成聊天气泡，镜头跟着当前句推进，背景随封面染色；到「快捷设置 → 话语设置」可调气泡、字体与运镜",
  order: 11,
  settings: {
    action: "话语设置…",
    hint: "布局（字号/同屏条数/落点/气泡宽度/圆角/分侧）、外观（气泡外观/贴纸歪斜/浓度/未唱亮度/辉光/译文/双勾/时间戳/头像）、动效（入场/出场/入场时长与位移/回弹/跟随/正在输入）",
    open: () => openHuayuSettingsSheet(),
  },
  hooks: {
    transparency: true,
    onTheme: (stage, theme) => (stage as any).setTheme(theme),
  },
  create: () => createHuayuStage() as any,
});
