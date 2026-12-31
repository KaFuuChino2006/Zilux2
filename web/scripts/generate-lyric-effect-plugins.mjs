// 维护源：每个歌词播放效果各自是一个独立 zplug 插件包（模块自管）。
// 生成 plugins/lyric.effect.*/plugin.json 与 web/src/pluginEntries/*.ts。
//
// 生成的效果入口静态 import 自己的舞台实现与设置面板（openXxxSettings），并登记内核按能力调用的
// 生命周期钩子（hooks：主题 / 字体 / 频谱 / 逐帧驱动，见 lyricEffectRegistry 的 LyricEffectHooks）：
// 内核只按钩子能力调用，不认识任何具体效果；这些只被本插件入口引用的代码会归入该效果的 entry chunk，
// 再由 package-lyric-effect-plugins.ps1 装进 .zplug，运行时 lyricEffectRuntime 从插件包里的 entry.js 装载。
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const webRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = resolve(webRoot, '..');

// 效果顺序即播放效果菜单顺序；settings 里的面板模块/函数/文案、hooks 里的舞台差异都归效果插件自己所有。
const effects = [
  { id: 'pixel', label: '像素旅途', hint: '和围巾小狐一起踩过歌词，在落日海港、森林与星河间穿行。', module: 'pixel', call: 'createPixelStage()',
    settings: { module: 'worldSettingsPanel', open: 'openPixelSettings', action: '像素旅途设置…', hint: '选择旅途风景、踩字冒险、像素爆破和世界漫游，调整歌词与画质' } },
  { id: 'candy', label: '糖果飞行', hint: '糖衣字逐词弹出，镜头在分层画面间穿越、下落与翻转，可跟随封面配色。', module: 'candy', call: 'createCandyStage()',
    settings: { module: 'worldSettingsPanel', open: 'openCandySettings', action: '糖果飞行设置…', hint: '设置封面配色、镜头路线、文字弹性、唱词互动与自动拆句' } },
  { id: 'signal', label: '失真频道', hint: '歌词在弧面电视上接力点亮，镜头绕到背面站台时，整句汇入主屏。', module: 'signal', call: 'createSignalStage()',
    settings: { module: 'worldSettingsPanel', open: 'openSignalSettings', action: '失真频道设置…', hint: '设置封面取色、随机环绕、电视故障、文字出入场、聚光灯和辉光' } },
  { id: 'flow', label: '拼合', hint: '按句分镜排版、镜头连续推移，歌词逐字入场；网点几何底纹配反色大字，强节奏的歌最带感', module: 'flow', call: 'createFlowStage(ctx)',
    settings: { module: 'flowSettingsPanel', open: 'openFlowSettingsSheet', action: '拼合设置…', hint: '背景与歌词独立配色、封面取色、段落换色、多角度运镜' } },
  { id: 'wenflash', label: '文闪', hint: '逐字落位，旧句停留后散开', module: 'flow', call: 'createFlowStage(ctx)',
    settings: { module: 'wenflashSettingsPanel', open: 'openWenflashSettingsSheet', action: '文闪设置…', hint: '入场、闪烁、亮拍外观与模糊' } },
  { id: 'overlap', label: '重合', hint: '逐字运镜，上一句留在画面中，隔一句再退出', module: 'flow', call: 'createFlowStage(ctx)',
    settings: { module: 'overlapSettingsPanel', open: 'openOverlapSettingsSheet', action: '重合设置…', hint: '配色、字号、跟随运镜、旋转概率与角度、落点散开、旧句消散、括号/轨迹/弧线/刻度尺' } },
  { id: 'text', label: '纯字', hint: '发光大字、关键字自动染色、逐字点亮；到「文字设置」里还能加背景光柱与雾', module: 'lumiere', call: 'createLumiereStage({ textOnly: true })',
    settings: { module: 'textSettingsPanel', open: 'openTextSettingsSheet', action: '文字设置…', hint: '纯字：字号观感、亮度、辉光、崩解、残影、光感与画质' } },
  { id: 'room', label: '房间', hint: '薄荷绿纵深 + 长条地毯：每句歌词拆成词散落在前方空间里，镜头跟着正在唱的那句推进；到「快捷设置 → 房间设置」可细调歌词风格、颜色与离散度', module: 'room', call: 'createRoomStage()',
    settings: { module: 'roomSettingsPanel', open: 'openRoomSettingsSheet', action: '房间设置…', hint: '房间：歌词字体/颜色/离散度、背景渐变、地毯、镜头与动效' } },
  { id: 'sakura', label: '樱川放映局', hint: '让歌词亮在樱川旧町的招牌上。可切换影院、河岸和书屋，调节镜头远近与昼夜光影。', module: 'sakura', call: 'new SakuraStage()',
    settings: { module: 'sakuraSettingsPanel', open: 'openSakuraSettingsSheet', action: '运镜设置…', hint: '运镜缓动曲线（拖控制点）、缓动时长；版位、景别、时光、帧率与微晃在上面的快捷面板里' } },
  { id: 'vinyl', label: '唱片', hint: '暖褐聆听室 + 33⅓ 转黑胶 + 黄铜唱臂：歌词压在唱片下方逐词点亮，暂停时唱片渐停、唱臂抬起；到「快捷设置 → 唱片设置」可细调盘面、唱臂与歌词样式', module: 'vinyl', call: 'createVinylStage()',
    settings: { module: 'vinylSettingsPanel', open: 'openVinylSettingsSheet', action: '唱片设置…', hint: '唱片：歌词字体/颜色/排布、盘面配色、转速、唱臂与尘埃' } },
  { id: 'huayu', label: '话语', hint: '把每句歌词拆成聊天气泡，镜头跟着当前句推进，背景随封面染色；到「快捷设置 → 话语设置」可调气泡、字体与运镜', module: 'huayu', call: 'createHuayuStage()',
    settings: { module: 'huayuSettingsPanel', open: 'openHuayuSettingsSheet', action: '话语设置…', hint: '布局（字号/同屏条数/落点/气泡宽度/圆角/分侧）、外观（气泡外观/贴纸歪斜/浓度/未唱亮度/辉光/译文/双勾/时间戳/头像）、动效（入场/出场/入场时长与位移/回弹/跟随/正在输入）' } },
  { id: 'am', label: 'AM样式', hint: '仿 Apple Music：左侧大封面、左对齐大字歌词、当前行弹簧放大、上下句虚化；逐词擦亮，当前词轻微上浮', module: 'amStage', exportName: 'AmStage', call: 'new AmStage()',
    settings: { module: 'amSettingsPanel', open: 'openAmSettingsSheet', action: 'AM 设置…', hint: '抬升节奏/排版/滚动/背景旋转/歌词细节' } },
  { id: 'zhiye', label: '零散', hint: '零散：整页散着歌词里的字，各有字体与飘移速度；唱到哪一句，这句要用的字就从散字里被找出来飞到一起拼成整句，唱完再散开', module: 'zhiye', call: 'createZhiyeStage()',
    settings: { module: 'zhiyeSettingsPanel', open: 'openZhiyeSettingsSheet', action: '零散设置…', hint: '运镜（跟随幅度/换句时长/贝塞尔曲线）、散字（密度/寿命/漂移/自转）、排版（字号/景深）' } },
  { id: 'sandglint', label: '流麻闪粉', hint: '歌词随歌声逐词浮现，唱完后化成彩色闪粉，随颜料缓缓流动。', module: 'sandglintStage', call: 'createSandglintStage()',
    settings: { module: 'sandglintSettingsPanel', open: 'openSandglintSettingsSheet', action: '流麻闪粉设置…', hint: '调整歌词聚散、字形排版、配色、闪粉、跟随运镜和原有视角。' } },
  { id: 'moonfall', label: '月落星阶', hint: '沿螺旋金阶向前推进或向后拉远，月相渐变，歌词随阶梯起伏。', module: 'moonfallStage', call: 'createMoonfallStage()',
    settings: { module: 'moonfallSettingsPanel', open: 'openMoonfallSettingsSheet', action: '月落星阶设置…', hint: '固定或调节镜头，设置弧形歌词、阶梯光浪、月亮和星空。' } },
  { id: 'zhaixing', label: '摘星', hint: '从银心涌出的星尘沿旋臂聚成歌词。拖动环视，滚轮缩放，右键拖动平移，双击复位。', module: 'zhaixing', call: 'createZhaixingStage()',
    settings: { module: 'zhaixingSettingsPanel', open: 'openZhaixingSettingsSheet', action: '摘星设置…', hint: '调整银河色彩、倾角、转速、亮度和星尘聚字节奏，预览歌词与译文' } },
  { id: 'kinetic', label: '跃格', hint: '文字沿着色带、弧线和阶梯排列，镜头从一个几何图形拉远，再穿入下一句。', module: 'kineticStage', call: 'createKineticStage()',
    settings: { module: 'kineticSettingsPanel', open: 'openKineticSettings', action: '跃格设置…', hint: '调整几何排版、配色、镜头推拉、旋转和换句节奏' } },
  { id: 'inkflight', label: '浮光手迹', hint: '银字逐个翻面，红线绕字、斜切、断开，还会盘香、编辫、穿针、飞白、星屑、书签、惊雷、取景与引路。镜头沿歌声穿行，选「线条引导」时顺着红线跟拍；弧光扫过时切换暗夜与纸白。', module: 'inkflight/stage', call: 'createInkflightStage()',
    settings: { module: 'inkflight/panel', open: 'openInkflightSettings', action: '浮光手迹设置…', hint: '切换暗夜与纸白，调整运镜（含「线条引导」）、景深、字号和红线装饰' } },
  // 暂时从播放效果菜单下线：实现、预览和专项测试仍保留在 web/src/ui/classroom 与 web/tests/classroom.test.cjs。
  // 恢复时去掉 disabled 标记，再重新构建即可重新生成插件入口并打包。
  { id: 'classroom', disabled: true, label: '放学以后', hint: '在三维教室里穿过课桌，听着歌看粉笔写上黑板。拖动换视角，滚轮推拉，双击复位。', module: 'classroom/stage', call: 'createClassroomStage()',
    settings: { module: 'classroom/panel', open: 'openClassroomSettings', action: '放学以后设置…', hint: '调整三维教室机位、运镜、景深、光线和粉笔笔迹' } },
];

// 版本：从 1.1.0 起效果入口自带实现与设置面板，1.2.0 起舞台差异（主题/字体/逐帧驱动等）也由插件入口的 hooks 登记。
const VERSIONS = { kinetic: '1.10.0', inkflight: '1.8.0', classroom: '2.0.0' };
const DEFAULT_VERSION = '1.2.0';

// 效果舞台钩子（模块自管）：内核只按 LyricEffectHooks 的能力调用，不认识任何具体效果。
// timed：不用整首 setSong、由 onFrame 每帧驱动；stageGroup：拼合/文闪/重合共用一个舞台实例；
// extraClasses：除通用 is-<id> 之外的根类名；transparency：支持透明背景开关（实现读取 isLyricEffectTransparent）。
const HOOKS = {
  classroom: [
    '    timed: true,',
    '    transparency: true,',
    '    onSharedStyle: (stage) => stage.applyTextSettings(),',
    '    onFont: (stage) => stage.applyTextSettings(),',
    '    onFrame: (stage, f) => (stage as ReturnType<typeof createClassroomStage>).update(f),',
  ],
  pixel: ['    transparency: true,'],
  candy: ['    transparency: true,'],
  signal: ['    transparency: true,', '    onSharedStyle: (stage) => (stage as any).applyTextSettings(),'],
  flow: [
    "    stageGroup: 'flow',",
    '    transparency: true,',
    '    onTheme: (stage, theme) => (stage as any).setTheme(theme),',
    '    onPalette: (stage, colors) => (stage as any).setPalette(colors),',
  ],
  wenflash: [
    "    stageGroup: 'flow',",
    '    transparency: true,',
    "    extraClasses: ['flow', 'overlap'],",
    '    onTheme: (stage, theme) => (stage as any).setTheme(theme),',
    '    onPalette: (stage, colors) => (stage as any).setPalette(colors),',
  ],
  overlap: [
    "    stageGroup: 'flow',",
    '    transparency: true,',
    "    extraClasses: ['flow'],",
    '    onTheme: (stage, theme) => (stage as any).setTheme(theme),',
    '    onPalette: (stage, colors) => (stage as any).setPalette(colors),',
  ],
  text: [
    '    transparency: true,',
    "    extraClasses: ['lumiere-pure'],",
    '    onTheme: (stage, theme, palette) => (stage as any).setTheme(theme, palette),',
    "    onTextSettings: (stage, settings) => (stage as any).applyTextSettings(settings ?? lyricTextSettingsFor('text')),",
    '    onLineChange: (stage) => (stage as any).pulse(),',
  ],
  room: ['    transparency: true,', '    onFont: (stage) => (stage as any).refreshAppearance(),'],
  vinyl: [
    '    transparency: true,',
    '    infiniteClosingCredits: true,',
    '    onFont: (stage) => (stage as any).refreshAppearance(),',
  ],
  huayu: ['    transparency: true,', '    onTheme: (stage, theme) => (stage as any).setTheme(theme),'],
  am: [
    '    transparency: true,',
    '    pairedLayout: true,',
    '    infiniteClosingCredits: true,',
    '    onFont: (stage) => (stage as any).refreshFont(),',
    '    onSpectrum: (stage, bands) => (stage as any).setExternalSpectrum(bands),',
    '    onFrame: (stage, f) => (stage as any).update(f.layoutDoc, f.clockPositionMs + f.offsetMs, f.durationMs, f.playing, f.track, f.offsetMs, f.rate),',
  ],
  zhiye: ['    transparency: true,', '    onTheme: (stage, theme, palette) => (stage as any).setTheme(theme, palette),'],
  zhaixing: ['    transparency: true,', '    onTheme: (stage, theme, palette) => (stage as any).setTheme(theme, palette),'],
  sandglint: [
    '    transparency: true,',
    '    timed: true,',
    '    onFrame: (stage, f) => {',
    '      const time = f.playing && !f.external ? f.displayPositionMs : f.statePositionMs;',
    '      (stage as any).update(time + f.offsetMs, f.playing, f.timedLines, 0, f.title, f.coverColors, f.pulseLevel, f.external);',
    '    },',
  ],
  moonfall: [
    '    transparency: true,',
    '    timed: true,',
    '    onFrame: (stage, f) => {',
    '      const time = f.playing && !f.external ? f.displayPositionMs : f.statePositionMs;',
    '      (stage as any).update(time + f.offsetMs, f.playing, f.timedLines, 0, f.title, f.coverColors, f.pulseLevel, f.external);',
    '    },',
  ],
  sakura: [
    '    transparency: true,',
    '    timed: true,',
    '    onFont: (stage) => (stage as any).refreshFont(),',
    '    onFrame: (stage, f) => {',
    '      const s = stage as any;',
    '      const position = f.statePositionMs + f.offsetMs;',
    '      const line = f.timedLines?.[activeIndexOf(f.timedLines, position)]?.text.trim();',
    "      s.update(line || f.title.trim() || '樱川放映局');",
    '      if (f.hasState) {',
    "        s.covers(f.queue.slice(f.queueIndex + 1, f.queueIndex + 4).map((track: any) => ({ url: onlineArtwork(track, 320), title: track.title ?? '' })));",
    '      }',
    '      const light = s.lightState();',
    '      if (!light.reactive || !f.playing) { s.pulse(0); return; }',
    "      if (light.mode === 'bpm') { const tempo = playbackTempo(); s.pulse(tempo ? tempo.beat : 0); return; }",
    '      const pulse = playbackPulse();',
    '      if (pulse) { s.pulse(pulse.level); return; }',
    '      let spectrum = audioSpectrum();',
    '      if (!spectrum && playbackAnalyser()) spectrum = audioSpectrum();',
    '      if (spectrum) { s.pulse(spectrum.bands[0] * 0.72 + spectrum.bands[1] * 0.28); return; }',
    '      const bands = f.externalSpectrum;',
    '      s.pulse(bands && bands.length > 1 ? bands[0] * 0.72 + bands[1] * 0.28 : 0);',
    '    },',
  ],
  kinetic: ['    transparency: true,', '    onSharedStyle: (stage) => (stage as any).applyTextSettings(),'],
  inkflight: [
    '    transparency: true,',
    '    onTheme: (stage, theme, palette) => (stage as any).setTheme(theme, palette),',
    '    onSharedStyle: (stage) => (stage as any).applyTextSettings(),',
  ],
};

const HOOK_IMPORTS = {
  text: ["import { lyricTextSettingsFor } from '../ui/lumiereSettings';"],
  sakura: [
    "import { activeIndexOf } from '../ui/lyrics';",
    "import { onlineArtwork } from '../online/artwork';",
    "import { audioSpectrum, playbackAnalyser, playbackPulse, playbackTempo } from '../core/audioTap';",
  ],
};

// 只发布启用的效果；已暂停效果的旧生成入口同步清理，避免 Vite 继续把它编进主程序。
for (const effect of effects) {
  if (effect.disabled) rmSync(resolve(webRoot, 'src', 'pluginEntries', `${effect.id}.ts`), { force: true });
}
const activeEffects = effects.filter((effect) => !effect.disabled);

for (const [index, effect] of activeEffects.entries()) {
  const contribution = `lyric.effect.${effect.id}`;
  const pluginId = `zilux2.${contribution}`;
  const manifest = {
    manifestVersion: 1,
    id: pluginId,
    name: `歌词效果 · ${effect.label}`,
    version: VERSIONS[effect.id] ?? DEFAULT_VERSION,
    author: 'Zilux2',
    description: `${effect.hint}（独立歌词播放效果插件，自带效果实现与设置面板，按需安装；卸载后不会出现在播放效果菜单中。）`,
    license: 'AGPL-3.0-only',
    apiVersion: 1,
    runtime: 'web',
    entry: 'entry.js',
    permissions: ['lyric.effect'],
    contributions: [contribution],
    tags: ['歌词效果', effect.label, '官方'],
  };
  const dir = resolve(repoRoot, 'plugins', `lyric.effect.${effect.id}`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(resolve(dir, 'plugin.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');

  const moduleExports = {
    pixel: ['createPixelStage', 'createPixelStage'], candy: ['createCandyStage', 'createCandyStage'],
    signal: ['createSignalStage', 'createSignalStage'], flow: ['createFlowStage', 'createFlowStage'],
    wenflash: ['createFlowStage', 'createFlowStage'], overlap: ['createFlowStage', 'createFlowStage'],
    text: ['createLumiereStage', 'createLumiereStage'], room: ['createRoomStage', 'createRoomStage'],
    sakura: ['SakuraStage', 'SakuraStage'], vinyl: ['createVinylStage', 'createVinylStage'],
    huayu: ['createHuayuStage', 'createHuayuStage'], am: ['AmStage', 'AmStage'],
    zhiye: ['createZhiyeStage', 'createZhiyeStage'], sandglint: ['createSandglintStage', 'createSandglintStage'],
    moonfall: ['createMoonfallStage', 'createMoonfallStage'], zhaixing: ['createZhaixingStage', 'createZhaixingStage'],
kinetic: ['createKineticStage', 'createKineticStage'],
    inkflight: ['createInkflightStage', 'createInkflightStage'],
    classroom: ['createClassroomStage', 'createClassroomStage'],
  }[effect.id];
  if (!moduleExports) throw new Error(`missing module mapping: ${effect.id}`);
  const entryDir = resolve(webRoot, 'src', 'pluginEntries');
  mkdirSync(entryDir, { recursive: true });
  const flowSetup = effect.module === 'flow'
    ? `\nfunction create(context: LyricEffectContext) {\n  return createFlowStage({\n    createFlowScene: context.createFlowScene as any,\n    preloadLyricSong: context.preloadLyricSong as any,\n    lyricsBackgroundMode: context.lyricsBackgroundMode,\n  }) as any;\n}\n`
    : '';
  const createExpr = effect.id === 'flow' || effect.id === 'wenflash' || effect.id === 'overlap'
    ? 'create(context)'
    : effect.call;
  // AM 的旧默认值迁移原先在内核 App 构造里做：现在随 am 插件入口启动执行（插件不启用就不需要它的设置）。
  const amInit = effect.id === 'am'
    ? `import { amSettings } from '../ui/amSettings';\n` +
      `\namSettings();\n`
    : '';
  const settingsImport = effect.settings
    ? `import { ${effect.settings.open} } from '../ui/${effect.settings.module}';\n`
    : '';
  const settingsField = effect.settings
    ? `\n  settings: {\n    action: ${JSON.stringify(effect.settings.action)},\n    hint: ${JSON.stringify(effect.settings.hint)},\n    open: () => ${effect.settings.open}(),\n  },`
    : '';
  const hookImports = (HOOK_IMPORTS[effect.id] ?? []).map((line) => line + '\n').join('');
  const hookField = HOOKS[effect.id] ? `\n  hooks: {\n${HOOKS[effect.id].join('\n')}\n  },` : '';
  const source = `// 由 scripts/generate-lyric-effect-plugins.mjs 生成。\n` +
    `import { ${moduleExports[0]} } from '../ui/${effect.module}';\n` +
    settingsImport + hookImports +
    `import { registerLyricEffect${effect.module === 'flow' ? ', type LyricEffectContext' : ''} } from '../ui/lyricEffectRegistry';\n` +
    `import type { LumiereMode } from '../ui/lyricStage';\n` +
    flowSetup + amInit +
    `\nregisterLyricEffect({\n  id: '${effect.id}' as LumiereMode,\n  label: ${JSON.stringify(effect.label)},\n  hint: ${JSON.stringify(effect.hint)},\n  order: ${index + 1},${settingsField}${hookField}\n  create: ${effect.module === 'flow' ? '(context: LyricEffectContext)' : '()'} => ${createExpr} as any,\n});\n`;
  writeFileSync(resolve(entryDir, `${effect.id}.ts`), source, 'utf8');
}
console.log(`generated ${activeEffects.length} lyric effect plugin packages`);
