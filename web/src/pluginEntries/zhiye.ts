// 由 scripts/generate-lyric-effect-plugins.mjs 生成。
import { createZhiyeStage } from '../ui/zhiye';
import { openZhiyeSettingsSheet } from '../ui/zhiyeSettingsPanel';
import { registerLyricEffect } from '../ui/lyricEffectRegistry';
import type { LumiereMode } from '../ui/lyricStage';

registerLyricEffect({
  id: 'zhiye' as LumiereMode,
  label: "零散",
  hint: "零散：整页散着歌词里的字，各有字体与飘移速度；唱到哪一句，这句要用的字就从散字里被找出来飞到一起拼成整句，唱完再散开",
  order: 13,
  settings: {
    action: "零散设置…",
    hint: "运镜（跟随幅度/换句时长/贝塞尔曲线）、散字（密度/寿命/漂移/自转）、排版（字号/景深）",
    open: () => openZhiyeSettingsSheet(),
  },
  hooks: {
    transparency: true,
    onTheme: (stage, theme, palette) => (stage as any).setTheme(theme, palette),
  },
  create: () => createZhiyeStage() as any,
});
