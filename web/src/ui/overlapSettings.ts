import { FLOW_DEFAULTS, type FlowSettings } from './flowSettings';

const DEFAULT_CAMERA_CURVE = () => [1 / 3, 1 / 3, 2 / 3, 2 / 3];

export type OverlapPlacement = 'scatter' | 'grid';

/** 重合舞台的整屏底色：跟随主题（透明，露出封面底）或压成纯黑 / 纯白。 */
export type OverlapBackdrop = 'theme' | 'black' | 'white';

/**
 * Everything the overlap stage lets you tune. The palette, type and motion fields are folded
 * into the FlowSettings handed to the tempera scene; the rest are read straight by the builder,
 * the frame writer and the decorations, so a rebuild is only needed for the seeded choices.
 */
export interface OverlapSettings {
  paper: string;
  ink: string;
  accent: string;
  /** 新句落在哪：scatter 原来的随机散点、grid 阶梯格。 */
  placement: OverlapPlacement;
  fieldStyle: 'mixed' | 'wind' | 'ticks';
  ticksChance: number;
  beadsChance: number;
  stitchChance: number;
  ringsChance: number;
  chevronChance: number;
  diamondChance: number;
  progressArcChance: number;
  /** 整屏底色：theme 跟随主题（透明）、black / white 压成纯色。 */
  backdrop: OverlapBackdrop;
  /** 纸色与字色跟随当前封面取色；关掉才用上面三个颜色。 */
  followCover: boolean;
  /** 把每句再拆成 2–4 个词的小段，逐段出现（和拼合的拆句同一套规则）。 */
  splitLyrics: boolean;
  sizeScale: number;
  /** 0..1 wash from ink to accent along each line. */
  lyricTint: number;
  /** Brightness of the halo that lights up on keyword glyphs. */
  keywordGlow: number;
  fontWeight: number;
  glyphMotion: number;
  glyphSettleStretch: number;
  intensity: number;
  followGain: number;
  zoomRest: number;
  zoomSwell: number;
  zoomRelax: number;
  /** 下一句镜头提前叠加的秒数；只属于重合，0 关闭。 */
  cameraOverlap: number;
  /** 重合镜头平移速度曲线；四点贝塞尔，横轴是本句进度。 */
  cameraCurve: number[];
  /** 重合镜头缩放速度曲线；四点贝塞尔，横轴是本句进度。 */
  cameraZoomCurve: number[];
  panSoft: number;
  zoomSoft: number;
  rollSoft: number;
  turnChance: number;
  turnMinDeg: number;
  turnMaxDeg: number;
  scatter: number;
  ghostDrift: number;
  holdFade: number;
  ghostBlur: number;
  exitSeconds: number;
  trailInk: number;
  trailChance: number;
  bracketChance: number;
  bracketCrossChance: number;
  /** 每一句是否给几个字垫字模方框的概率。 */
  mouldChance: number;
  /** 每个字出现时在它周围溅出短线的概率（按句子抽取）。 */
  fieldChance: number;
  /** 0-2: hair count and opacity of the wind. */
  fieldStrength: number;
  /** Base px per second the gust travels. */
  fieldSpeed: number;
  /** Base hair length in pixels. */
  fieldLength: number;
  /** Chance that a line change knocks the camera. */
  shakeChance: number;
  /** Base kick in px. */
  shakePx: number;
  /** 0.3-2.5: how soft and long the rebound rings. */
  shakeElastic: number;
  /** Per-axis share of the bump: lateral, vertical, depth (zoom), roll. */
  shakeX: number;
  shakeY: number;
  shakeDepth: number;
  /** Dolly push in px (Z translation). */
  shakeZ: number;
  /** How fast the ring dies out: bigger = shorter tail. */
  shakeDamping: number;
  /** 高速运镜时撞击弹跳的削弱强度，百分比；可超过 100% 让中高速更早压平，0 不削弱。 */
  shakeSpeedDamp: number;
  /** 开始削弱撞击的镜头位移速度（px/s），0 表示从静止就开始算；低于它保持原样。 */
  shakeSpeedFrom: number;
  shakeRollDeg: number;
  /** Seconds for the hit to reach full force: smaller = sharper. */
  shakeAttack: number;
  /** Oscillation-rate multiplier of the ring. */
  shakeSwing: number;
  /** Percent into the line at which the bump lands (0-100). */
  shakeAt: number;
  /** 每一句在句尾盖一枚落款印的概率。 */
  sealChance: number;
  /** 每句收尾在句尾留一道短竖线的概率。 */
  breakChance: number;
  underlineChance: number;
  arcChance: number;
  silhouetteChance: number;
  creaseChance: number;
  specks: number;
  /** 0..1 chance a line gets a paper bar sweeping across one word. */
  maskChance: number;
  /** 背景纸网格：反向位移的比例（0 关闭视差）。 */
  gridParallax: number;
  /** 背景纸网格：镜头推近时向句子中心凹陷的强度（0 关闭透镜）。 */
  gridLens: number;
  /** 声纹波带的幅度。 */
  waveGain: number;
  decorAlpha: number;
  stagger: number;
  showBracket: boolean;
  showSeal: boolean;
  showField: boolean;
  showProgressArc: boolean;
  showLyricMarks: boolean;
  showMould: boolean;
  showBreak: boolean;
  showArc: boolean;
  showTrail: boolean;
  showHud: boolean;
  rackFocus: number;
  dollySplit: number;
  handheld: number;
  panStreak: number;
  settle: number;
  lensDistortion: number;
  rgbShift: number;
  grain: number;
  contrast: number;
  vignette: number;
  showMask: boolean;
  showGrid: boolean;
  showUnderline: boolean;
  showSilhouette: boolean;
  showCrease: boolean;
  showWave: boolean;
  /** 整屏一层缓慢移动的窗外光影（multiply，压整页含字）。 */
  showWindowLight: boolean;
  /** 窗影浓度、漂移速度、暗带条数。 */
  windowLightAlpha: number;
  windowLightSpeed: number;
  windowLightBands: number;
  /** 窗光的另一半：被照亮的地方一道极淡的加光池。 */
  showLightPool: boolean;
  lightPoolAlpha: number;
  /** 光柱里的浮尘：只在自己被照亮的那一片里显形。 */
  showLightDust: boolean;
  lightDust: number;
  dustAlpha: number;
  /** 空气扰动：光池边界与尘埃被热气流推歪的幅度。 */
  airWarp: number;
  /** 纸的受光变化：被光照到的那片纸本身偏暖，不是加一层光。 */
  paperWarmth: number;
  /** 尘落在纸上的印子：每次尘飘出画面，有多大概率留下一点。 */
  settleChance: number;
  /** 纸纹受光：光池里透出纸纤维的明暗纹理。 */
  fiberTex: number;
  /** 窗框投影：暗带升级成一扇窗的框与棂，而不是几条直条。 */
  showWindowFrame: boolean;
  /** 云影：整块光在几十秒里变亮变暗（云过太阳），阴影跟着变软变硬。 */
  weatherDepth: number;
  weatherPeriod: number;
  /** 边缘色散：光斑边缘一圈暖橙、一圈冷青，像真实玻璃边的散色。 */
  edgeDispersion: number;
  /** 尘的投影：光里的颗粒会挡光，在它下方留一道极淡的影。 */
  dustOcclude: number;
  /** 落纸压实：尘落地先摊成一圈湿晕，再收成实点。 */
  settleWet: number;
  /** 尘的拖影：移动中的尘在光里留下极淡的尾迹，让速度看得见。 */
  moteStreak: number;
  /** 窗外树影：枝叶的轮廓在墙上极淡地摇，光里有第二个证据。 */
  foliage: number;
  /** 受光处的胶片颗粒：只出现在亮部，暗部干净。 */
  litGrain: number;
  /** 空气涡流：光池里的尘绕着光心打旋，而不是只上下飘。 */
  eddy: number;
  /** 窗框厚度：棂条边缘漏出的一线亮，木框才不像剪纸。 */
  frameEdge: number;
  /** 墙面质感：大块极淡的深浅斑，纸/墙面上才有的不均匀。 */
  wallTex: number;
  /** 天光：窗外上方更亮，从画面顶往下衰减的一层冷光。 */
  skyLight: number;
  /** 页缝：两页叠印的接缝，一道极缓巡逻的软影 + 一线亮。 */
  seam: number;
  /** 光残影：光池移动后留下几层极淡的旧位置，像长时间曝光。 */
  lightTrail: number;
  /** 二次光：对面窗户反射回来的另一块更小更冷的光斑。 */
  secondLight: number;
  /** 云缝光闪：几十秒一次的短促亮起，给长播放一个可以等的事件。 */
  flashChance: number;
  /** 色温漂移：几分钟的尺度上，画面在晨光的暖与正午的中性之间来回。 */
  colorDrift: number;
  /** 卷角：右下角翘起的一角纸，露出背面与影子。 */
  cornerCurl: number;
  /** 玻璃反光：窗玻璃上极淡的室内倒影（一盏灯、一个模糊的轮廓）。 */
  glassReflect: number;
  /** 窗台：画面下方一条水平台面，给整幅画一个落脚的深度。 */
  sill: number;
  /** 前景总控：窗帘/窗框/窗台/页缝/卷角 的统一浓度。 */
  foregroundGain: number;
  /** 句呼吸：唱句时光池变大变亮、间奏收拢，光跟着人声呼吸。 */
  lineBreath: number;
  /** 句尾收光：一句唱完的瞬间，光轻轻暗一下再回来。 */
  lineDip: number;
  /** 间奏空场：长时间没人唱时，房间松下来——尘落得更慢、光更平、扰动更小。 */
  restCalm: number;
  /** 胶片划痕：偶尔一道细亮线划过画面（旧胶片放映时的划伤）。 */
  filmScratch: number;
  /** 有人走过：极偶发，一个人影从窗前走过，挡住光一两秒。 */
  bystander: number;
  /** 玻璃上的水汽：窗玻璃挂着一层薄雾，水珠慢慢往下滑。 */
  rainGlass: number;
  /** 片门抖动：老放映机每一格停不稳，偶尔整体跳一下。 */
  frameWeave: number;
  /** 落叶：偶尔一片叶子从窗口飘进来，落在窗台上停一会儿。 */
  leafFall: number;
  /** 台面旧划痕：刻痕本身几乎看不见，光扫过时有一道高光顺痕滑过。 */
  sillScratch: number;
  /** 背面透印：纸背还有一页旧稿，光强时能看见它的行线。 */
  showThrough: number;
  /** 纸张起拱：吸水后纸边沿纤维起伏，光扫过时一明一暗。 */
  cockling: number;
  /** 飞蛾：一只小虫绕着光池打转，偶尔扑一下。 */
  moth: number;
  /** 焦散：光池里浮动的细亮弧线，像水波把光聚成的花纹。 */
  caustics: number;
  /** 清空：极偶尔，所有装饰一起退到很弱，只留窗框的影子和纸。 */
  clearMoment: number;
  /** 纸边：画面上下是这张纸的毛边，纸比画面大。 */
  deckle: number;
  /** 压边：纸的毛边被窗框的影子压住，两个空间真正贴合。 */
  edgeBind: number;
  /** 老化：听得越久，纸色越偏暖旧（十分钟到顶，之后不再变）。 */
  aging: number;
  /** 窗外的雨：细斜线快速落下，比室内的一切都快。 */
  rainOutside: number;
  /** 窗台上的杯子：一只杯子留在那儿，光穿过它落下一道亮痕。 */
  cup: number;
  /** 镜头光晕：最亮的光池穿过画面中轴时，拖出一道横光与几颗鬼影。 */
  flare: number;
  /** 起句涟漪：每一句开口时，光池里荡开一圈极淡的环。 */
  lineRing: number;
  /** 光柱：从窗口斜插进屋的一束光，能看到它的边。 */
  beam: number;
  /** 柱中尘：光柱里那一段的尘会亮起来，柱子因而有体积。 */
  beamDust: number;
  /** 光柱分股：光被窗棂切成三股，间隔随窗框宽度变化。 */
  beamSplit: number;
  /** 杯里的水：杯中有半杯水，水面轻微晃动，杯底一道亮弧。 */
  cupWater: number;
  /** 旧墨渍：纸角有几块很淡的旧墨，边缘还在极慢地洇。 */
  inkStain: number;
  /** 热气：杯口升起的一缕热气，极淡，向上散开。 */
  steam: number;
  /** 主光：整张纸被一盏左上方的灯照着，明暗随窗影一起缓慢移动。 */
  keyLight: number;
  /** 呼吸缩放：整层极慢地放大缩小，像有人拿着机器，而不是一张静止的图。 */
  lensBreath: number;
  /** 窗上的胶带纸：玻璃上贴着一小块纸，边上有一条胶带。 */
  tapedNote: number;
  /** 纸厚：纸边的侧面 —— 外侧一道极窄的暗，内侧一道亮，纸因此有 0.3mm 的厚度。 */
  paperEdge: number;
  /** 叶影：窗外有树叶，影子在纸面上随风轻轻晃。 */
  leafShadow: number;
  /** 唱句微抖：唱起来的时候整层有一点点位移，像机器在跟着声音共振。 */
  singShake: number;
  /** 近景浮尘：镜头前一两粒极近的浮尘，化成一团大而淡的光斑。 */
  foreBokeh: number;
  /** 第一句唱词前与全曲唱完后各显示一次歌名卡（只显示歌名，不带词曲署名）。 */
  titleCard: boolean;
  /** 镜头运动时散落的墨尘/墨溅/字屑。 */
  showDebris: boolean;
  showAmbient: boolean;
  /** 自由线稿出现的频率倍率。 */
  ambientRate: number;
  dustGain: number;
  splashGain: number;
  shardGain: number;
}

export const OVERLAP_DEFAULTS: OverlapSettings = {
  paper: '#05080f',
  ink: '#e8f1f6',
  accent: '#5fd6c9',
  placement: 'grid',
  fieldStyle: 'mixed',
  ticksChance: 0.3,
  beadsChance: 0.25,
  stitchChance: 0.2,
  ringsChance: 0.2,
  chevronChance: 0.15,
  diamondChance: 0.15,
  progressArcChance: 0.55,
  backdrop: 'theme',
  followCover: true,
  splitLyrics: false,
  sizeScale: 1.12,
  lyricTint: 0.3,
  keywordGlow: 0.7,
  fontWeight: 700.0,
  glyphMotion: 0.82,
  glyphSettleStretch: 1.32,
  intensity: 1.82,
  followGain: 1.6,
  zoomRest: 1.35,
  zoomSwell: 0.095,
  zoomRelax: 0.15,
  cameraOverlap: 0.8,
  cameraCurve: DEFAULT_CAMERA_CURVE(),
  cameraZoomCurve: DEFAULT_CAMERA_CURVE(),
  panSoft: 0.6,
  zoomSoft: 0.56,
  rollSoft: 1.0,
  turnChance: 0.13,
  turnMinDeg: 30.0,
  turnMaxDeg: 360.0,
  scatter: 0.165,
  ghostDrift: 0.18,
  holdFade: 0.45,
  ghostBlur: 0.38,
  exitSeconds: 2.6,
  trailInk: 0.24,
  trailChance: 0.35,
  bracketChance: 0.6,
  bracketCrossChance: 0.5,
  mouldChance: 0.55,
  fieldChance: 0.55,
  fieldStrength: 1.0,
  fieldSpeed: 160.0,
  fieldLength: 9.0,
  shakeChance: 0.35,
  shakePx: 47,
  shakeElastic: 5.0,
  shakeX: 30,
  shakeY: 45,
  shakeZ: 70,
  shakeDepth: 0.0,
  shakeDamping: 1.75,
  shakeSpeedDamp: 62,
  shakeSpeedFrom: 700,
  shakeRollDeg: 7.6,
  shakeAttack: 0.34,
  shakeSwing: 0.4,
  shakeAt: 0,
  sealChance: 0.55,
  breakChance: 0.55,
  underlineChance: 0.7,
  arcChance: 0.7,
  silhouetteChance: 0.55,
  creaseChance: 0.5,
  specks: 4.0,
  maskChance: 0.6,
  gridParallax: 0.32,
  gridLens: 0.56,
  waveGain: 0.7,
  decorAlpha: 1.0,
  stagger: 0.55,
  showBracket: true,
  showSeal: true,
  showField: true,
  showProgressArc: true,
  showLyricMarks: true,
  showMould: true,
  showBreak: true,
  showArc: true,
  showTrail: true,
  showHud: true,
  showMask: true,
  showGrid: true,
  showUnderline: true,
  showSilhouette: true,
  showCrease: true,
  showWave: true,
  showWindowLight: true,
  windowLightAlpha: 0.16,
  windowLightSpeed: 0.35,
  windowLightBands: 4,
  showLightPool: true,
  lightPoolAlpha: 0.07,
  showLightDust: true,
  lightDust: 64,
  dustAlpha: 0.13,
  airWarp: 0.35,
  paperWarmth: 0.22,
  settleChance: 0.3,
  fiberTex: 0.5,
  showWindowFrame: true,
  weatherDepth: 0.45,
  weatherPeriod: 70,
  edgeDispersion: 0.4,
  dustOcclude: 0.4,
  settleWet: 0.5,
  moteStreak: 0.45,
  foliage: 0.35,
  litGrain: 0.35,
  eddy: 0.4,
  frameEdge: 0.4,
  wallTex: 0.35,
  skyLight: 0.35,
  seam: 0.4,
  lightTrail: 0.4,
  secondLight: 0.4,
  flashChance: 0.45,
  colorDrift: 0.4,
  cornerCurl: 0.35,
  glassReflect: 0.3,
  sill: 0.3,
  foregroundGain: 1,
  lineBreath: 0.45,
  lineDip: 0.4,
  restCalm: 0.45,
  filmScratch: 0.3,
  bystander: 0.3,
  rainGlass: 0.25,
  frameWeave: 0.3,
  leafFall: 0.3,
  sillScratch: 0.3,
  showThrough: 0.26,
  cockling: 0.3,
  moth: 0.25,
  caustics: 0.3,
  clearMoment: 0.25,
  deckle: 0.3,
  edgeBind: 0.3,
  aging: 0.3,
  rainOutside: 0.22,
  cup: 0.3,
  flare: 0.2,
  lineRing: 0.35,
  beam: 0.3,
  beamDust: 0.45,
  beamSplit: 0.5,
  cupWater: 0.4,
  inkStain: 0.25,
  steam: 0.3,
  keyLight: 0.35,
  lensBreath: 0.35,
  tapedNote: 0.22,
  paperEdge: 0.4,
  leafShadow: 0.3,
  singShake: 0.28,
  foreBokeh: 0.22,
  titleCard: true,
  showDebris: true,
  showAmbient: true,
  ambientRate: 1,
  dustGain: 1,
  splashGain: 1,
  shardGain: 1,
  rackFocus: 1.15,
  dollySplit: 0.5,
  handheld: 0.5,
  panStreak: 0.75,
  settle: 1.15,
  lensDistortion: 0.15,
  rgbShift: 0.0,
  grain: 0.0,
  contrast: 0.0,
  vignette: 0.0,
};

export type OverlapRangeKey =
  | 'ticksChance' | 'beadsChance' | 'stitchChance' | 'ringsChance' | 'chevronChance' | 'diamondChance' | 'progressArcChance'
  | 'lyricTint' | 'keywordGlow'
  | 'sizeScale' | 'fontWeight' | 'glyphMotion' | 'glyphSettleStretch'
  | 'intensity' | 'followGain' | 'zoomRest' | 'zoomSwell' | 'zoomRelax'
  | 'cameraOverlap' | 'panSoft' | 'zoomSoft' | 'rollSoft'
  | 'turnChance' | 'turnMinDeg' | 'turnMaxDeg'
  | 'scatter' | 'ghostDrift' | 'holdFade' | 'ghostBlur' | 'exitSeconds' | 'trailInk'
  | 'paper' | 'ink' | 'accent' | 'followCover' | 'splitLyrics' | 'sizeScale' | 'lyricTint' | 'keywordGlow' | 'fontWeight' | 'glyphMotion' | 'glyphSettleStretch' | 'intensity' | 'followGain' | 'zoomRest' | 'zoomSwell' | 'zoomRelax' | 'panSoft' | 'zoomSoft' | 'rollSoft' | 'turnChance' | 'turnMinDeg' | 'turnMaxDeg' | 'scatter' | 'ghostDrift' | 'holdFade' | 'ghostBlur' | 'exitSeconds' | 'trailInk' | 'trailChance' | 'bracketChance' | 'bracketCrossChance' | 'mouldChance' | 'fieldChance' | 'fieldStrength' | 'fieldSpeed' | 'fieldLength' | 'shakeChance' | 'shakePx' | 'shakeElastic' | 'shakeX' | 'shakeY' | 'shakeDepth' | 'shakeZ' | 'shakeDamping' | 'shakeSpeedDamp' | 'shakeSpeedFrom' | 'shakeRollDeg' | 'shakeAttack' | 'shakeSwing' | 'shakeAt' | 'sealChance' | 'breakChance' | 'underlineChance' | 'arcChance' | 'silhouetteChance' | 'creaseChance' | 'specks' | 'maskChance' | 'gridParallax' | 'gridLens' | 'waveGain' | 'decorAlpha' | 'stagger' | 'showBracket' | 'showSeal' | 'showField' | 'showProgressArc' | 'showMould' | 'showBreak' | 'showArc' | 'showTrail' | 'showHud' | 'rackFocus' | 'dollySplit' | 'handheld' | 'panStreak' | 'settle' | 'lensDistortion' | 'rgbShift' | 'grain' | 'contrast' | 'vignette' | 'showMask' | 'showGrid' | 'showUnderline' | 'showSilhouette' | 'showCrease' | 'showWave' | 'showDebris' | 'showAmbient' | 'ambientRate' | 'dustGain' | 'splashGain' | 'shardGain'
  | 'windowLightAlpha' | 'windowLightSpeed' | 'windowLightBands' | 'lightPoolAlpha' | 'lightDust' | 'dustAlpha' | 'airWarp' | 'paperWarmth' | 'settleChance' | 'fiberTex' | 'weatherDepth' | 'weatherPeriod' | 'edgeDispersion' | 'dustOcclude' | 'settleWet' | 'moteStreak' | 'foliage' | 'litGrain' | 'eddy' | 'frameEdge' | 'wallTex' | 'skyLight' | 'seam' | 'lightTrail' | 'secondLight' | 'flashChance' | 'colorDrift' | 'cornerCurl' | 'glassReflect' | 'sill' | 'foregroundGain' | 'lineBreath' | 'lineDip' | 'restCalm' | 'filmScratch' | 'bystander' | 'rainGlass' | 'frameWeave' | 'leafFall' | 'sillScratch' | 'showThrough' | 'cockling' | 'moth' | 'caustics' | 'clearMoment' | 'deckle' | 'edgeBind' | 'aging' | 'rainOutside' | 'cup' | 'flare' | 'lineRing' | 'beam' | 'beamDust' | 'beamSplit' | 'cupWater' | 'inkStain' | 'steam' | 'keyLight' | 'lensBreath' | 'tapedNote' | 'paperEdge' | 'leafShadow' | 'singShake' | 'foreBokeh';

/** [key, label, min, max, step, category, hint] */
export const OVERLAP_RANGES: [OverlapRangeKey, string, number, number, number, string, string][] = [
  ['ticksChance', '游走刻线概率', 0, 1, 0.05, '字间动效', '每句独立抽取，可与其他笔迹同时出现'],
  ['beadsChance', '墨珠流概率', 0, 1, 0.05, '字间动效', '每句独立抽取，可与其他笔迹同时出现'],
  ['stitchChance', '交叉针脚概率', 0, 1, 0.05, '字间动效', '每句独立抽取，可与其他笔迹同时出现'],
  ['ringsChance', '涟漪环概率', 0, 1, 0.05, '字间动效', '每句独立抽取，可与其他笔迹同时出现'],
  ['chevronChance', '折翼箭概率', 0, 1, 0.05, '字间动效', '每句独立抽取，可与其他笔迹同时出现'],
  ['diamondChance', '菱形闪印概率', 0, 1, 0.05, '字间动效', '每句独立抽取，可与其他笔迹同时出现'],
  ['progressArcChance', '弧光跟随概率', 0, 1, 0.05, '字间动效', '每句独立抽取，可与其他笔迹同时出现'],
  ['lyricTint', '歌词渐层', 0, 1, 0.05, '文字', '整句从主墨色渐到强调色，0 关闭'],
  ['keywordGlow', '重点词辉光', 0, 1.5, 0.05, '文字', '重点词唱到时逐渐亮起的光晕，0 关闭'],
  ['sizeScale', '字号倍率', 0.6, 2, 0.02, '文字', '整句字号相对画面的大小'],
  ['fontWeight', '字重', 300, 900, 100, '文字', '笔画粗细'],
  ['glyphMotion', '逐字动态', 0, 1.5, 0.02, '文字', '每个字入场时的位移与拉伸'],
  ['glyphSettleStretch', '落定拉伸', 0, 1.5, 0.02, '文字', '唱到之后回弹的余量'],
  ['intensity', '运镜强度', 0, 2, 0.02, '运镜', '分镜自身漂移的总强度，0 时画面完全静止'],
  ['followGain', '跟随增益', 0.2, 1.6, 0.02, '运镜', '镜头把当前句拉到画面中央的力度'],
  ['zoomRest', '常驻推近', 1, 1.4, 0.01, '运镜', '画面整体的基础缩放'],
  ['zoomSwell', '句内呼吸', 0, 0.15, 0.005, '运镜', '一句唱到中间时再多推近的量'],
  ['zoomRelax', '间奏回吐', 0, 0.15, 0.005, '运镜', '长间奏时退回广角的量'],
  ['cameraOverlap', '镜头错帧', 0, 2, 0.05, '运镜', '下一句镜头提前这么久开始叠加；0 表示等上一段结束再换目标'],
  ['panSoft', '平移柔和', 0.1, 1.2, 0.02, '运镜', '换句时平移追上去的时间'],
  ['zoomSoft', '缩放柔和', 0.1, 1.2, 0.02, '运镜', '缩放变化的时间'],
  ['rollSoft', '旋转柔和', 0.3, 2.5, 0.05, '运镜', '旋转归正的时间，越大越慢'],
  ['turnChance', '旋转概率', 0, 1, 0.01, '旋转', '每一句有多大概率触发一次旋转'],
  ['turnMinDeg', '最小角度', 15, 180, 5, '旋转', '触发时至少转多少度'],
  ['turnMaxDeg', '最大角度', 45, 360, 5, '旋转', '触发时最多转多少度'],
  ['scatter', '落点散开', 0, 0.3, 0.005, '落点', '每句随机停放离画面中心多远'],
  ['holdFade', '等待渐隐', 0, 0.9, 0.05, '旧句', '唱完后在等待下一句的时间里缓慢减淡的幅度，0 保持原样'],
  ['ghostDrift', '旧句漂移', 0.02, 0.4, 0.005, '旧句', '唱完之后文字散开的距离'],
  ['ghostBlur', '唱后模糊', 0, 1, 0.02, '旧句', '旧句停留时的失焦程度'],
  ['exitSeconds', '退场时长', 0.8, 5, 0.1, '旧句', '旧句从开始离开到完全消失的时间'],
  ['trailInk', '拖尾浓度', 0, 0.6, 0.01, '旧句', '逐字残影的浓淡'],
  ['trailChance', '轨迹概率', 0, 1, 0.05, '装饰', '每一句有多大概率留下到下一句的轨迹，0 关闭'],
  ['stagger', '装饰错峰', 0, 1.5, 0.05, '装饰', '同一句的括号、横线、剪影、弧、折痕在多久内依次出现，0 同时出现'],
  ['bracketCrossChance', '十字框概率', 0, 1, 0.05, '装饰', '括号命中时，这个比例改成四角外伸的十字框'],
  ['bracketChance', '括号概率', 0, 1, 0.05, '装饰', '每一句出现句子括号的概率'],
  ['mouldChance', '字模概率', 0, 1, 0.05, '装饰', '每一句有多少概率挑出几个字垫上字模方框'],
  ['fieldChance', '扰乱场概率', 0, 1, 0.05, '装饰', '每一句有多少概率被风扫过'],
  ['fieldStrength', '风的力度', 0, 2, 0.05, '装饰', '风的线数与亮度，0 只剩最细的一两根'],
  ['fieldSpeed', '风速', 40, 400, 5, '装饰', '线横穿文字的速度，px/s'],
  ['fieldLength', '风的线长', 2, 30, 0.5, '装饰', '每根风线的基准长度'],
  ['shakeChance', '镜头撞击概率', 0, 1, 0.05, '高级', '换句时像轻轻撞了一下、弹回来的概率'],
  ['shakeElastic', '撞击弹性', 0.3, 5, 0.05, '高级', '回弹的快慢与余振长度，越大越软、余振越长'],
  ['shakeX', '横向位移', 0, 320, 1, '高级', '横向撞开的距离，单位 px'],
  ['shakeY', '纵向位移', 0, 320, 1, '高级', '纵向撞开的距离，单位 px'],
  ['shakeZ', '撞击 Z 位移', 0, 400, 2, '高级', '沿视线方向的推拉位移，单位 px（换算成缩放）'],
  ['shakeDepth', '撞击 Z 压缩', 0, 24, 0.2, '高级', '撞击瞬间镜头前后挤压的百分比'],
  ['shakeRollDeg', '撞击滚转', 0, 8, 0.05, '高级', '镜头滚转的角度，单位度'],
  ['shakeAttack', '撞击入场', 0.01, 0.6, 0.01, '高级', '从 0 到满力度的秒数，越小越像被砸一下'],
  ['shakeSwing', '撞击回摆', 0, 4, 0.05, '高级', '余振的频率倍率；0 表示不回摆，只推一下再淡出'],
  ['shakeAt', '撞击时机', 0, 100, 1, '高级', '当前这一句唱到百分之多少时撞一下；0 = 句首'],
  ['shakeDamping', '撞击削减', 0.2, 6, 0.05, '高级', '余振衰减的快慢，越大收得越快'],
  ['shakeSpeedDamp', '高速弹性削弱', 0, 200, 1, '高级', '运镜越快，撞击的弹跳压得越小；可超过 100%，0 = 不随速度削弱'],
  ['shakeSpeedFrom', '削弱起始速度', 0, 3000, 10, '高级', '镜头位移速度低于这个值时保持原样，0 = 从静止开始计算，单位 px/s'],
  ['sealChance', '落款概率', 0, 1, 0.05, '装饰', '每一句有多少概率在句尾盖一枚落款印'],
  ['breakChance', '断句记号概率', 0, 1, 0.05, '装饰', '每一句在句尾留下断句竖线的概率'],
  ['underlineChance', '横线概率', 0, 1, 0.05, '装饰', '每一句出现句下横线的概率'],
  ['arcChance', '书写弧概率', 0, 1, 0.05, '装饰', '每一次换句留下书写弧的概率'],
  ['silhouetteChance', '剪影概率', 0, 1, 0.05, '装饰', '每一句在远景留下剪影的概率'],
  ['creaseChance', '折痕概率', 0, 1, 0.05, '装饰', '每换一段留下折痕的概率'],
  ['specks', '墨点数', 0, 8, 1, '装饰', '每个字溅出的墨点数量，0 关闭'],
  ['maskChance', '遮罩概率', 0, 1, 0.05, '装饰', '每一句有多大概率有一道遮罩划过其中几个字，0 关闭'],
  ['gridParallax', '网格视差', 0, 1, 0.02, '装饰', '背景纸网格按镜头位移的反向比例移动，0 关闭视差'],
  ['gridLens', '网格透镜', 0, 1, 0.02, '装饰', '镜头推近时网格向句子中心凹陷的强度，0 关闭'],
  ['ambientRate', '自由线稿频率', 0.2, 3, 0.05, '装饰', '电路 / 星座 / 刻度盘自己出现的快慢'],
  ['dustGain', '墨尘', 0, 2, 0.05, '装饰', '镜头移动时被带起的墨尘量，0 关闭'],
  ['splashGain', '墨溅', 0, 2, 0.05, '装饰', '撞击时甩出的墨点量，0 关闭'],
  ['shardGain', '字屑', 0, 2, 0.05, '装饰', '换句时旧句位置崩下的碎块量，0 关闭'],
  ['waveGain', '声纹幅度', 0, 1.5, 0.05, '装饰', '底部声纹波带随唱字密度起伏的高度'],
  ['windowLightAlpha', '窗光浓度', 0, 0.5, 0.01, '装饰', '整屏那一层窗棂阴影的浓度；0 等于关掉。它压的是整页（包括字），像光被挡住一样变暗'],
  ['windowLightSpeed', '窗光速度', 0.05, 1, 0.01, '装饰', '光带横穿画面的快慢；很慢，几十秒走一圈'],
  ['foreBokeh', '近景浮尘', 0, 1, 0.02, '光学', '镜头前一粒极近的尘，化成一团大而淡的光斑；它飘得很慢，比画面里任何东西都大'],
  ['singShake', '唱句微抖', 0, 1, 0.02, '节奏', '唱起来的时候整层有不到 1px 的位移，像机器在跟着声音共振；安静时完全不动'],
  ['leafShadow', '窗外叶影', 0, 1, 0.02, '光学', '窗外有树：叶影落在纸面上，随风轻轻晃；这是「外面还活着」的第二个证据'],
  ['paperEdge', '纸的厚度', 0, 1, 0.02, '纸面', '纸边外侧一道极窄的暗、内侧一道亮：这张纸不是零厚度的面，它有 0.3mm 的边'],
  ['tapedNote', '窗上的纸', 0, 1, 0.02, '空间', '玻璃上贴着一小块纸，斜着，边缘有一条胶带；不是每首歌都会注意到它'],
  ['lensBreath', '镜头呼吸', 0, 1, 0.02, '光学', '整层极慢地放大缩小（0.4%），周期 40 秒；画面因此像被一台机器拍着，而不是一张静止的图'],
  ['keyLight', '主光', 0, 1, 0.02, '光学', '整张纸被左上方的一盏灯照着：左上亮、右下暗，这层明暗跟着窗影一起缓慢移动'],
  ['steam', '热气', 0, 1, 0.02, '空间', '杯口升起一缕热气，向上散开变淡；杯里有热水，所以杯子是「刚用过」的'],
  ['inkStain', '旧墨渍', 0, 1, 0.02, '纸面', '纸上几块很淡的旧墨，边缘在极慢地洇开；像这张纸之前写过别的东西'],
  ['cupWater', '杯里的水', 0, 1, 0.02, '空间', '杯中有半杯水：水面一直轻轻晃，杯底有一道被水聚起来的亮弧'],
  ['beamSplit', '光柱分股', 0, 1, 0.02, '光学', '光被窗棂切成三股；调到 0 是一整束，调大股与股之间的暗缝更宽'],
  ['beamDust', '柱中尘', 0, 1, 0.02, '光学', '落在光柱里的尘会明显亮起来；柱子因此有了体积，不再是一块半透明色块'],
  ['beam', '光柱', 0, 1, 0.02, '光学', '一束光从窗口斜插进来，能看见它的边；尘在柱里会更亮'],
  ['lineRing', '起句涟漪', 0, 1, 0.02, '节奏', '每一句开口的瞬间，最亮的光池里荡开一圈极淡的环，1.6 秒消失'],
  ['flare', '镜头光晕', 0, 1, 0.02, '光学', '最亮的光池经过画面中轴时，拖出一道横光，轴上还有几颗对称的小鬼影'],
  ['cup', '窗台上的杯子', 0, 1, 0.02, '空间', '一只杯子留在窗台上，投下一道影；光穿过杯壁在台面上落一小块亮'],
  ['rainOutside', '窗外的雨', 0, 1, 0.02, '空间', '窗外在下雨：细斜线快速落下，比室内所有东西都快，空间因此有内外之分'],
  ['aging', '纸的老化', 0, 1, 0.02, '纸面', '听得越久，纸色越偏暖旧；十分钟到顶，之后不再变，像这张纸本来就旧'],
  ['edgeBind', '压边', 0, 1, 0.02, '空间', '纸的毛边被窗框的影子压住，纸是垫在窗户下面的，不是浮在上面'],
  ['deckle', '纸边毛边', 0, 1, 0.02, '空间', '画面上下是这张纸的毛边；纸比画面更大，我们只看到中间一段'],
  ['clearMoment', '清空', 0, 1, 0.02, '节奏', '一分半到三分半一次：所有装饰退到很弱，只留窗框影子和纸，四五秒后再回来'],
  ['caustics', '焦散纹', 0, 1, 0.02, '光学', '光池里浮着几道细亮弧，像水波聚光的花纹；它们一直在缓慢变形'],
  ['showThrough', '背面透印', 0, 1, 0.02, '光学', '纸背还压着一页旧稿：光强时它的行线与页边透过来，只在亮处出现'],
  ['cockling', '纸张起拱', 0, 1, 0.02, '纸张', '纸吸水后沿纤维起伏，光扫过时坡面一亮一暗；最靠近纸边的那几道最明显'],
  ['sillScratch', '台面划痕', 0, 1, 0.02, '空间', '窗台上三道旧刻痕；平时看不见，光池扫过时有一道高光顺着痕滑过去'],
  ['moth', '飞蛾', 0, 1, 0.02, '空间', '一只小虫绕着最亮的那片光打转，翅膀扑得很快，位置有点乱'],
  ['leafFall', '落叶', 0, 1, 0.02, '空间', '偶尔一片叶子从窗口飘进来，打着转落在窗台上，停一会儿再淡掉'],
  ['frameWeave', '片门抖动', 0, 1, 0.02, '光学', '老放映机每一格停不稳，偶尔整体上下跳一下，0.3 秒就回正'],
  ['rainGlass', '玻璃水汽', 0, 1, 0.02, '空间', '窗玻璃上一层薄雾，水珠一颗颗慢慢往下滑，把光揉开'],
  ['bystander', '有人走过', 0, 1, 0.02, '节奏', '几十秒一次，一个人影从窗前走过去，光被挡住一两秒'],
  ['filmScratch', '胶片划痕', 0, 1, 0.02, '光学', '偶尔一道细亮线划过画面，像旧胶片放映时的划伤'],
  ['restCalm', '间奏空场', 0, 1, 0.02, '节奏', '两句之间空得久，房间就松下来：尘落慢、光变平、空气几乎不动'],
  ['lineDip', '句尾收光', 0, 1, 0.02, '节奏', '一句唱完的瞬间，光轻轻暗一下再回来；画面因此跟着句子换气'],
  ['lineBreath', '句呼吸', 0, 1, 0.02, '节奏', '唱句时光池撑开、间奏收拢；光跟着人声呼吸，而不是一直在匀速流动'],
  ['foregroundGain', '前景总控', 0, 2, 0.05, '装饰', '窗帘/窗框/窗台/页缝/卷角 的统一浓度；一条滑杆调整个前景，免得互相打架'],
  ['sill', '窗台', 0, 1, 0.02, '装饰', '下方一条水平台面加木纹；画面因此有一块能落东西的深度'],
  ['glassReflect', '玻璃反光', 0, 1, 0.02, '装饰', '玻璃上极淡的室内倒影：一盏灯、一个认不出的轮廓；窗同时是内外两个方向'],
  ['cornerCurl', '卷角', 0, 1, 0.02, '装饰', '右下角翘起的一角纸：露出背面与影子，纸就有了实体边缘'],
  ['colorDrift', '色温漂移', 0, 1, 0.02, '装饰', '几分钟的尺度上在暖光与中性之间来回；长播看不出循环，但有季节感'],
  ['flashChance', '云缝光闪', 0, 1, 0.02, '装饰', '几十秒一次的短促亮起：0.4 秒起、1.6 秒落；长播放里有一个可以等的东西'],
  ['secondLight', '二次光', 0, 1, 0.02, '装饰', '对面窗户反射回来的第二块光斑：更小更冷、走自己的相位，画面有了第二个空间'],
  ['lightTrail', '光残影', 0, 1, 0.02, '装饰', '光池移动后留下的旧位置残影，像长曝光；画面因此有了“刚才”'],
  ['seam', '页缝叠印', 0, 1, 0.02, '装饰', '两页叠在一起的接缝：一道缓慢巡移的软影加一线亮，画面因此像“两页重合”'],
  ['skyLight', '天光', 0, 1, 0.02, '装饰', '窗外上方更亮：从画面顶端往下衰减的一层冷光，给光一个方位'],
  ['wallTex', '墙面质感', 0, 1, 0.02, '装饰', '大块极淡的深浅斑；没有它，墙是一块纯色玻璃'],
  ['frameEdge', '窗框厚度', 0, 1, 0.02, '装饰', '棂条边缘漏的一线亮；有它木框才有厚度，不是剪影'],
  ['eddy', '空气涡流', 0, 1, 0.02, '装饰', '光池里的尘绕着光心慢慢打旋；有涡流，空气才是流动的'],
  ['litGrain', '受光颗粒', 0, 1, 0.02, '装饰', '胶片颗粒只出现在亮部，暗部保持干净；这是“被拍下来”的味道'],
  ['foliage', '窗外树影', 0, 1, 0.02, '装饰', '枝叶在墙上的淡影，随风慢慢摇；给光一个“从户外进来”的第二个证据'],
  ['moteStreak', '尘的拖影', 0, 1, 0.02, '装饰', '移动中的尘留下的极淡尾迹；让漂移的速度看得出来，不是一堆静止的白点'],
  ['settleWet', '落纸压实', 0, 1, 0.02, '装饰', '尘落地时先摊一圈湿晕再收成实点；越大越像墨落在纸上'],
  ['dustOcclude', '尘的投影', 0, 1, 0.02, '装饰', '光里的颗粒挡光，在下方留一道极淡的影；有了它空气才有厚度'],
  ['edgeDispersion', '边缘色散', 0, 1, 0.02, '装饰', '光斑边缘的暖橙与冷青各一圈；真实玻璃/镜头边会散色，纸上的光也该有一点'],
  ['weatherDepth', '云影深浅', 0, 1, 0.02, '装饰', '光被云挡住的幅度；越大越像有云在走，0 恒亮'],
  ['weatherPeriod', '云影周期', 20, 200, 5, '装饰', '一朵云走过要多久，单位秒；越长越安静'],
  ['fiberTex', '纸纹受光', 0, 1, 0.02, '装饰', '光池里透出纸纤维的横向明暗纹理，像光斜着擦过纸面；0 关闭'],
  ['settleChance', '尘埃落纸', 0, 1, 0.02, '装饰', '浮尘飘出画面时留下一点极淡的印子，几秒后散掉；0 关闭'],
  ['paperWarmth', '纸的受光', 0, 0.5, 0.02, '装饰', '光池经过的那片纸本身偏暖（乘色），像纸纤维被照透；0 关闭'],
  ['airWarp', '空气扰动', 0, 1, 0.02, '装饰', '光池边界像热空气一样低频起伏、浮尘被气流推着走；0 完全静止'],
  ['lightDust', '浮尘数量', 0, 160, 1, '装饰', '光柱里浮着的尘，0 关闭；只在光池附近显形'],
  ['dustAlpha', '浮尘亮度', 0, 0.4, 0.01, '装饰', '浮尘的浓度；太亮会变成星点，压到 0.1 左右才像尘'],
  ['lightPoolAlpha', '光池浓度', 0, 0.2, 0.005, '装饰', '暗带之间那道极淡的加光（add 混合）；只在「窗外光影」开着时有意义'],
  ['windowLightBands', '窗光条数', 1, 7, 1, '装饰', '暗带的条数，越多越像密一点的窗棂'],
  ['decorAlpha', '装饰浓度', 0, 1, 0.02, '装饰', '轨迹、括号、弧线、刻度尺的总浓度'],
  ['rackFocus', '对焦拉扯', 0, 2.4, 0.05, '镜头', '换句时旧句多糊一点、新句收清，像镜头在换焦'],
  ['dollySplit', '景深分层', 0, 1, 0.05, '镜头', '推近时背景只跟一部分，主歌词跟满，形成前后景'],
  ['handheld', '手持呼吸', 0, 2, 0.05, '镜头', '静止时极轻的位移与倾斜，长间奏不像死图'],
  ['panStreak', '速度拖影', 0, 1.6, 0.05, '镜头', '横移快时画面边缘出现极淡的墨线'],
  ['settle', '落定回弹', 0, 2, 0.05, '镜头', '镜头到位时缩放多冲一点再回正'],
  ['lensDistortion', '镜头畸变', 0, 2, 0.05, '印刷与画质', '和拼合同一套镜头畸变：中心不动，边缘像透过广角玻璃'],
  ['rgbShift', '色版偏移', 0, 1, 0.05, '印刷与画质', '和拼合同一套印刷色版偏移：红蓝分开一点点，像套印没对准'],
  ['grain', '纸面颗粒', 0, 1, 0.05, '印刷与画质', '纸纤维的细颗粒，0 关闭'],
  ['contrast', '对比度', 0, 1, 0.05, '印刷与画质', '整场的明暗对比'],
  ['vignette', '暗角', 0, 2, 0.05, '印刷与画质', '四角压暗，让字更聚光'],
];

export type OverlapSwitchKey = 'showWindowFrame' | 'showLightDust' | 'showWindowLight' | 'titleCard' | 'followCover' | 'splitLyrics' | 'showBracket' | 'showArc' | 'showTrail' | 'showHud' | 'showMask' | 'showGrid' | 'showUnderline' | 'showSilhouette' | 'showCrease' | 'showWave' | 'showDebris' | 'showMould' | 'showBreak' | 'showSeal' | 'showField' | 'showProgressArc' | 'showLyricMarks';

/** [key, label, category, hint] */
export const OVERLAP_SWITCHES: [OverlapSwitchKey, string, string, string][] = [
  ['showProgressArc', '弧光跟随', '装饰', '多条短书写弧随演唱穿过字间，部分笔迹带辉光，换行后从行首起笔'],
  ['showLyricMarks', '下句色签', '装饰', '每句有 45% 概率出现，三块色签依次滑入并指向下一句'],
  ['followCover', '跟随封面配色', '配色', '纸色与字色从当前封面提取，和拼合档同一套取色；关掉后用上面三个颜色'],
  ['splitLyrics', '拆句显示', '文字', '把每句按词拆成 2–4 段，逐段唱出来；关掉是整句一起排'],
  ['showBracket', '句子括号', '装饰', '在整句两侧随唱到的位置展开的方括号'],
  ['showSeal', '落款印章', '装饰', '每句唱完在句尾盖一枚小方印，随句子一起淡掉'],
  ['showField', '扰乱场', '装饰', '细风线扫过逐字歌词，句首与句尾落字时，上下各舒展一道短弧再收回'],
  ['showMould', '字模方框', '装饰', '挑几个字在脚下垫一个细线方框，随字出现、随字收回'],
  ['showBreak', '断句记号', '装饰', '每句结束在句尾留一道短竖线，下一句开始后淡掉'],
  ['showArc', '句间书写弧', '装饰', '从上一句句尾连到下一句句首的手写弧'],
  ['showTrail', '轨迹连线', '装饰', '每个换句节点留下的连线与圆点'],
  ['showHud', '边缘刻度尺', '装饰', '四边刻度与跟随句子的三角游标'],
  ['showMask', '词组遮罩', '装饰', '一块纸色薄板从一侧扫过其中几个字，扫完即退出'],
  ['showGrid', '纸面网格', '装饰', '背景的细网格：镜头移动时反向漂移，推近时向句子凹陷'],
  ['showUnderline', '句下横线', '装饰', '随歌词从左写到右的一条细线，唱完渐隐'],
  ['showSilhouette', '远景剪影', '装饰', '当前句放大数倍的巨大剪影，作为最远的一层随镜头慢移'],
  ['showCrease', '折痕翻页', '装饰', '每换一段在纸面上多一道极淡的折痕，然后慢慢淡掉'],
  ['showWindowFrame', '窗框投影', '装饰', '把几条直条暗带换成一扇窗的框与窗棂：有透视、有半影，像真的窗外有窗'],
  ['showLightDust', '浮尘', '装饰', '光柱里缓慢上浮的微粒：越靠近光池越清楚，落在暗处几乎看不见'],
  ['showWindowLight', '窗外光影', '装饰', '整屏一层缓慢横移的窗棂阴影：不跟镜头走，属于房间；带 multiply 混合，字也跟着变暗'],
  ['showWave', '声纹波带', '装饰', '画面下缘一条随唱字密度起伏的连续波线'],
  ['titleCard', '曲名卡', '文字', '第一句唱词开口前与全曲唱完后，各显示一次歌名卡，样式跟随当前风格预设'],
];

export const OVERLAP_SETTINGS_KEY = 'zilux2.overlapSettings';
export const OVERLAP_SETTINGS_EVENT = 'zilux2:overlap-settings';

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, Number.isFinite(value) ? value : min));
const color = (value: unknown, fallback: string) => (typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value) ? value.toLowerCase() : fallback);
const readCurve = (input: unknown): number[] => {
  if (!Array.isArray(input) || !input.every(Number.isFinite)) return DEFAULT_CAMERA_CURVE();
  if (input.length === 4) return input.map((v, i) => i % 2 ? Math.max(-1, Math.min(2, v)) : clamp(v, 0, 1));
  if (input.length === 9) {
    let aa = 0, ab = 0, bb = 0, ay = 0, by = 0;
    for (let i = 1; i < 8; i++) {
      const t = i / 8, a = 3 * t * (1 - t) ** 2, b = 3 * t * t * (1 - t), y = input[i] - t ** 3;
      aa += a * a; ab += a * b; bb += b * b; ay += a * y; by += b * y;
    }
    const det = aa * bb - ab * ab;
    return [1 / 3, clamp((ay * bb - by * ab) / det, 0, 1), 2 / 3, clamp((by * aa - ay * ab) / det, 0, 1)];
  }
  return DEFAULT_CAMERA_CURVE();
};
const pick = <K extends keyof OverlapSettings>(input: Partial<OverlapSettings> | null | undefined, key: K, fallback: OverlapSettings[K]): OverlapSettings[K] => {
  const value = input?.[key];
  return (typeof value === typeof fallback ? value : fallback) as OverlapSettings[K];
};

export function normalizeOverlapSettings(input: (Partial<OverlapSettings> & { interGlyphStyle?: string }) | null | undefined): OverlapSettings {
  const out: OverlapSettings = { ...OVERLAP_DEFAULTS };
  if (input?.fieldStyle === 'wind' || input?.fieldStyle === 'ticks') out.fieldStyle = input.fieldStyle;
  out.paper = color(input?.paper, OVERLAP_DEFAULTS.paper);
  out.ink = color(input?.ink, OVERLAP_DEFAULTS.ink);
  out.accent = color(input?.accent, OVERLAP_DEFAULTS.accent);
  out.cameraCurve = readCurve(input?.cameraCurve);
  out.cameraZoomCurve = readCurve(input?.cameraZoomCurve);
  for (const [key, , min, max, step] of OVERLAP_RANGES) {
    const raw = Number(input?.[key]);
    const fallback = Number(OVERLAP_DEFAULTS[key]);
    const snapped = Math.round((Number.isFinite(raw) ? raw : fallback) / step) * step;
    (out[key] as number) = clamp(snapped, min, max);
  }
  for (const [key] of OVERLAP_SWITCHES) out[key] = pick(input, key, OVERLAP_DEFAULTS[key]);
  // Preserve an explicit legacy selection when loading a pre-probability preset.
  if (input?.ticksChance === undefined && ['off', 'ticks', 'beads', 'stitch'].includes(input?.interGlyphStyle ?? '')) {
    for (const style of ['ticks', 'beads', 'stitch', 'rings', 'chevron', 'diamond'] as const) {
      out[`${style}Chance`] = Number(input?.interGlyphStyle === style);
    }
    out.progressArcChance = 1;
  }
  out.placement = input?.placement === 'scatter' || input?.placement === 'grid'
    ? input.placement
    : OVERLAP_DEFAULTS.placement;
  out.backdrop = input?.backdrop === 'black' || input?.backdrop === 'white' || input?.backdrop === 'theme'
    ? input.backdrop
    : OVERLAP_DEFAULTS.backdrop;
  if (out.turnMinDeg > out.turnMaxDeg) [out.turnMinDeg, out.turnMaxDeg] = [out.turnMaxDeg, out.turnMinDeg];
  return out;
}

/** 舞台根节点的 CSS 底色：跟随主题时透明，露出歌词页自己的封面底。 */
export function overlapBackdropColor(value: OverlapBackdrop): string {
  return value === 'black' ? '#000000' : value === 'white' ? '#ffffff' : 'transparent';
}

export function overlapSettings(): OverlapSettings {
  try {
    return normalizeOverlapSettings(JSON.parse(localStorage.getItem(OVERLAP_SETTINGS_KEY) || '{}'));
  } catch {
    return { ...OVERLAP_DEFAULTS };
  }
}

export function saveOverlapSettings(settings: OverlapSettings): OverlapSettings {
  const value = normalizeOverlapSettings(settings);
  localStorage.setItem(OVERLAP_SETTINGS_KEY, JSON.stringify(value));
  setOverlapFx(value);
  window.dispatchEvent(new CustomEvent(OVERLAP_SETTINGS_EVENT, { detail: value }));
  return value;
}

/**
 * The live values the builder and the frame writer read. The settings panel writes the draft
 * here while you drag, so the stage behind the sheet previews before you commit anything.
 */
let live: OverlapSettings = overlapSettings();

/**
 * 这套「重合影棚」参数（镜头软度、退场时长、虚影、辉光、纸面颗粒…）以前是全局一份，拼合和
 * 文闪的运行时都在读它，于是调重合等于顺带把另外两档一起改了。现在按效果分家：每档第一次
 * 用到时，把重合当时的取值抄一份存进自己的键，之后各读各的，谁也不再跟着别人变。
 */
export type FxOwner = 'overlap' | 'flow' | 'wenflash' | 'preview';

const FX_SNAPSHOT_KEYS = {
  flow: 'zilux2.flow.fxSnapshot.v1',
  wenflash: 'zilux2.wenflash.fxSnapshot.v1',
} as const;

const fxSnapshots: Partial<Record<'flow' | 'wenflash', OverlapSettings>> = {};
let fxOwner: FxOwner = 'overlap';
let previewFx: OverlapSettings | null = null;

function fxSnapshot(owner: 'flow' | 'wenflash'): OverlapSettings {
  const cached = fxSnapshots[owner];
  if (cached) return cached;
  const key = FX_SNAPSHOT_KEYS[owner];
  let stored: OverlapSettings | null = null;
  try {
    const raw = localStorage.getItem(key);
    if (raw) stored = normalizeOverlapSettings(JSON.parse(raw));
  } catch {
    stored = null;
  }
  const value = stored ?? overlapSettings();
  if (!stored) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch {
      // 存档不可写就只在内存里分家，本次运行仍然互不影响。
    }
  }
  fxSnapshots[owner] = value;
  return value;
}

/** 面板读取这一档自己的那份参数；返回副本，面板改草稿不会动到正在播的舞台。 */
export function fxSnapshotSettings(owner: 'flow' | 'wenflash'): OverlapSettings {
  return { ...fxSnapshot(owner) };
}

/** 面板保存这一档自己的那份参数：只写自己的键，重合存档一个字节都不碰。 */
export function saveFxSnapshot(owner: 'flow' | 'wenflash', patch: Partial<OverlapSettings>): OverlapSettings {
  const value = normalizeOverlapSettings({ ...fxSnapshot(owner), ...patch });
  fxSnapshots[owner] = value;
  try {
    localStorage.setItem(FX_SNAPSHOT_KEYS[owner], JSON.stringify(value));
  } catch {
    // 存档不可写就只改内存，本次运行的独立值仍然生效。
  }
  return value;
}

/** 登记「现在是哪一档在读这套参数」；各自舞台建场景、每帧开头会调用。 */
export function setFxOwner(owner: FxOwner): void {
  fxOwner = owner;
}

/** 设置面板的独立预览：把 draft 当成这一档自己的参数，传 null 取消。 */
export function setPreviewFx(settings: OverlapSettings | null): void {
  previewFx = settings ? normalizeOverlapSettings(settings) : null;
}

export function overlapFx(): OverlapSettings {
  if (fxOwner === 'overlap') return live;
  if (fxOwner === 'preview') return previewFx ?? live;
  return fxSnapshot(fxOwner);
}

export function setOverlapFx(settings: OverlapSettings): void {
  live = normalizeOverlapSettings(settings);
}

/** Run a preview-only render with the draft values, then restore the live stage settings. */
export function withOverlapFx<T>(settings: OverlapSettings, run: () => T): T {
  const previous = live;
  const previousPreview = previewFx;
  const previousOwner = fxOwner;
  live = normalizeOverlapSettings(settings);
  previewFx = live;
  fxOwner = 'preview';
  try {
    return run();
  } finally {
    live = previous;
    previewFx = previousPreview;
    fxOwner = previousOwner;
  }
}

function cameraCurveSpeed(curve: number[], t: number): number {
  const [x1, y1, x2, y2] = curve;
  const at = clamp(t, 0, 1);
  const cubic = (s: number, a: number, b: number) => s * (3 * (1 - s) * ((1 - s) * a + s * b) + s * s);
  let low = 0, high = 1;
  for (let i = 0; i < 16; i++) {
    const mid = (low + high) / 2;
    if (cubic(mid, x1, x2) < at) low = mid; else high = mid;
  }
  const s = (low + high) / 2;
  const dx = 3 * (1 - s) * (1 - s) * x1 + 6 * (1 - s) * s * (x2 - x1) + 3 * s * s * (1 - x2);
  const dy = 3 * (1 - s) * (1 - s) * y1 + 6 * (1 - s) * s * (y2 - y1) + 3 * s * s * (1 - y2);
  if (dx <= 1e-4) return 1;
  return Math.max(0.35, Math.min(2, dy / dx));
}

/** 重合镜头平移速度：与文闪同一套贝塞尔斜率算法，但读重合自己的曲线。 */
export function overlapCameraSpeed(t: number): number {
  return cameraCurveSpeed(overlapFx().cameraCurve, t);
}

/** 重合镜头缩放速度：读重合自己的缩放曲线。 */
export function overlapCameraZoomSpeed(t: number): number {
  return Math.max(0.25, Math.min(2.5, Math.pow(cameraCurveSpeed(overlapFx().cameraZoomCurve, t), 1.6)));
}

/** FlowSettings view of the same settings, with the overlap-only numbers folded in. */
export function overlapStyleOf(settings: OverlapSettings): FlowSettings & { overlap: OverlapSettings } {
  return {
    ...FLOW_DEFAULTS,
    background: settings.followCover ? 'cover' : 'custom',
    text: settings.followCover ? 'cover' : 'custom',
    paper: settings.paper,
    ink: settings.ink,
    accent: settings.accent,
    wholeLineLyrics: !settings.splitLyrics,
    enableTransitions: false,
    motion: 'horizontal',
    horizontalDirection: 'right',
    showBlocks: false,
    showDecor: false,
    showCornerMarks: false,
    fontWeight: settings.fontWeight,
    sizeScale: settings.sizeScale,
    intensity: settings.intensity,
    glyphMotion: settings.glyphMotion,
    glyphSettleStretch: settings.glyphSettleStretch,
    mgPlayback: 'overlay',
    mgMix: 0,
    // The print pass is the flow stage's own chain (sonnet post-process), so 重合 inherits the
    // same grain, plate offset, lens bend and vignette instead of carrying a second shader.
    postProcessLensDistortion: settings.lensDistortion,
    postProcessRgbShift: settings.rgbShift,
    postProcessGrain: settings.grain,
    postProcessContrast: settings.contrast,
    postProcessVignette: settings.vignette,
    overlap: settings,
  };
}
