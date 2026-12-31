// 由 scripts/generate-lyric-effect-plugins.mjs 生成。
import { createRoomStage } from '../ui/room';
import { openRoomSettingsSheet } from '../ui/roomSettingsPanel';
import { registerLyricEffect } from '../ui/lyricEffectRegistry';
import type { LumiereMode } from '../ui/lyricStage';

registerLyricEffect({
  id: 'room' as LumiereMode,
  label: "房间",
  hint: "薄荷绿纵深 + 长条地毯：每句歌词拆成词散落在前方空间里，镜头跟着正在唱的那句推进；到「快捷设置 → 房间设置」可细调歌词风格、颜色与离散度",
  order: 8,
  settings: {
    action: "房间设置…",
    hint: "房间：歌词字体/颜色/离散度、背景渐变、地毯、镜头与动效",
    open: () => openRoomSettingsSheet(),
  },
  hooks: {
    transparency: true,
    onFont: (stage) => (stage as any).refreshAppearance(),
  },
  create: () => createRoomStage() as any,
});
