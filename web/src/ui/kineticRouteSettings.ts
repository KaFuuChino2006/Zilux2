import type { CameraRoute } from './kineticRoutes';

export type RouteUnit = '%' | '°' | '圈' | '次' | '层';
export interface RouteControlSpec {
  default: number;
  min: number;
  max: number;
  unit: RouteUnit;
  label: string;
  hint: string;
}

// Every camera route keeps its art direction at 100%. The panel exposes these
// per route so a chosen move can be tuned without changing the others.
export const routeControlSpecs = {
  pullDepth: { default: 100, min: 0, max: 300, unit: '%', label: '拉远幅度', hint: '镜头后退的距离，0 为不拉远。' },
  pullRoll: { default: 100, min: 0, max: 300, unit: '%', label: '滚转幅度', hint: '拉远时画面倾斜的程度，负值反转。' },
  pushDepth: { default: 100, min: 0, max: 300, unit: '%', label: '推进幅度', hint: '先退开后推近的纵深变化，0 为不推拉。' },
  pushRoll: { default: 100, min: 0, max: 300, unit: '%', label: '滚转幅度', hint: '推进时画面倾斜的程度，负值反转。' },
  crossSlope: { default: 100, min: 0, max: 300, unit: '%', label: '斜向斜率', hint: '改变镜头穿越的上下方向与陡峭程度，100% 为原来的右下斜线，0 为水平向右。' },
  crossArc: { default: 100, min: 0, max: 300, unit: '%', label: '弧线幅度', hint: '穿越路径向侧面鼓起的高度，0 为直线穿透。' },
  crossRoll: { default: 100, min: 0, max: 300, unit: '%', label: '滚转幅度', hint: '穿越时画面倾斜的程度，负值反转。' },
  rowTilt: { default: 100, min: 0, max: 300, unit: '%', label: '沿行倾斜', hint: '镜头跟随版式倾斜的水平/垂直比例，0 为纯水平横移。' },
  rowArc: { default: 100, min: 0, max: 300, unit: '%', label: '弧线幅度', hint: '横移时向侧面鼓起的幅度，0 为笔直横移。' },
  riseSlope: { default: 100, min: 0, max: 300, unit: '%', label: '上升斜度', hint: '改变向上移动的陡峭程度，0 为水平向右，100% 为原来的右上斜线。' },
  riseArc: { default: 100, min: 0, max: 300, unit: '%', label: '弧线幅度', hint: '上升路径鼓起的幅度，0 为直线上升。' },
  riseRoll: { default: 100, min: 0, max: 300, unit: '%', label: '滚转幅度', hint: '上升时画面倾斜的程度，负值反转。' },
  dropDrift: { default: 0, min: -200, max: 200, unit: '%', label: '横向漂移', hint: '0 为纯向下落；正负值让镜头向左或向右斜落，100% 约等于一屏宽的横向偏移。' },
  dropArc: { default: 100, min: 0, max: 300, unit: '%', label: '弧线幅度', hint: '下落路径鼓起的幅度，0 为直线下落。' },
  archHeight: { default: 100, min: 0, max: 300, unit: '%', label: '拱弧高度', hint: '弧线飞越时向上拱起的距离，0 为平直穿过。' },
  archRoll: { default: 100, min: 0, max: 300, unit: '%', label: '滚转幅度', hint: '越过拱顶时画面摇摆的幅度，负值反转。' },
  archLift: { default: 100, min: 0, max: 300, unit: '%', label: '推拉幅度', hint: '飞到弧顶时镜头拉远的距离，0 为不拉远。' },
  slalomWidth: { default: 100, min: 0, max: 300, unit: '%', label: '弯道宽度', hint: 'S 形轨迹左右摆动的宽度，0 为直线穿行。' },
  slalomRoll: { default: 100, min: 0, max: 300, unit: '%', label: '倾转幅度', hint: '沿弯道左右倾转的角度，负值反转。' },
  slalomLift: { default: 100, min: 0, max: 300, unit: '%', label: '推拉幅度', hint: '穿梭时镜头向后退开的距离，0 为不拉远。' },
  cornerArc: { default: 100, min: 0, max: 300, unit: '%', label: '弯道幅度', hint: '直角转弯向外扩展的宽度，0 为直线。' },
  cornerRoll: { default: 100, min: 0, max: 300, unit: '%', label: '滚转幅度', hint: '在圆角处压弯倾斜的程度，负值反转。' },
  cornerLift: { default: 100, min: 0, max: 300, unit: '%', label: '推拉幅度', hint: '转弯时镜头拉远的距离，0 为不拉远。' },
  pivotAngle: { default: 90, min: -360, max: 360, unit: '°', label: '转角', hint: '下一句相对上一句旋转的角度；90° 为四分之一圈，负值反向，360° 为一整圈。' },
  pivotLift: { default: 100, min: 0, max: 300, unit: '%', label: '推拉幅度', hint: '转轴接力时镜头拉远的距离，0 为不拉远。' },
  whipPull: { default: 100, min: 0, max: 300, unit: '%', label: '回拉蓄力', hint: '甩镜前先向右回拉的幅度，0 为直接甩出。' },
  whipRoll: { default: 100, min: 0, max: 300, unit: '%', label: '甩动倾角', hint: '甩出时画面左右倾摆的幅度，负值反转。' },
  whipLift: { default: 100, min: 0, max: 300, unit: '%', label: '纵深幅度', hint: '回拉与甩出时的推拉幅度，0 为不改变景别。' },
  overviewHeight: { default: 100, min: 0, max: 300, unit: '%', label: '俯瞰高度', hint: '拉高镜头俯瞰两句的距离，0 为不拉高。' },
  overviewRoll: { default: 100, min: 0, max: 300, unit: '%', label: '俯冲倾角', hint: '俯瞰与俯冲时的画面倾斜，负值反转。' },
  portalDepth: { default: 100, min: 0, max: 300, unit: '%', label: '穿越推拉', hint: '穿过圆环时镜头前进、后退的幅度，0 为不推拉。' },
  portalRoll: { default: 100, min: 0, max: 300, unit: '%', label: '穿越旋转', hint: '穿过圆环时画面滚转的幅度，负值反转。' },
  portalSize: { default: 100, min: 0, max: 300, unit: '%', label: '圆环大小', hint: '圆环图形的半径，0 只保留镜头运动。' },
  foldAngle: { default: 77.35, min: -180, max: 180, unit: '°', label: '折页角度', hint: '折页时两侧页面转开的角度，0 为不翻折。' },
  foldDepth: { default: 100, min: 0, max: 300, unit: '%', label: '纵深幅度', hint: '绕过折角时镜头拉远的距离，0 为不拉远。' },
  foldRoll: { default: 100, min: 0, max: 300, unit: '%', label: '滚转幅度', hint: '翻过折页时的轻微倾斜，负值反转。' },
  flipAngle: { default: 180, min: -360, max: 360, unit: '°', label: '翻面角度', hint: '页面绕竖轴翻转的总角度；180° 在正中侧立，90° 只侧转一半。' },
  flipDepth: { default: 100, min: 0, max: 300, unit: '%', label: '推进幅度', hint: '翻面时镜头贴近页面的距离，0 为不推进。' },
  flipRoll: { default: 100, min: 0, max: 300, unit: '%', label: '滚转幅度', hint: '翻面时的轻微倾斜，负值反转。' },
  barrelTurns: { default: 1, min: 0, max: 4, unit: '圈', label: '滚转圈数', hint: '桶滚的整圈数，按整数圈生效；0 关闭滚转，负值反向。' },
  barrelDepth: { default: 100, min: 0, max: 300, unit: '%', label: '推进幅度', hint: '桶滚前进时的推拉幅度，0 为不改变景别。' },
  barrelWaves: { default: 5, min: 0, max: 16, unit: '圈', label: '彩带圈数', hint: '中间双螺旋彩带的缠绕圈数，0 只保留中间直带。' },
  pulseDepth: { default: 100, min: -200, max: 300, unit: '%', label: '冲刺景深', hint: '冲刺时镜头靠近、放大画面的程度；负值会改为拉远。' },
  pulseFrames: { default: 4, min: 0, max: 8, unit: '层', label: '变焦框层数', hint: '冲刺时连续穿过的圆角框数量，0 只保留速度线。' },
  pulseRoll: { default: 100, min: 0, max: 300, unit: '%', label: '滚转幅度', hint: '冲刺时的轻微倾斜，负值反转。' },
  spiralRadius: { default: 100, min: 0, max: 300, unit: '%', label: '螺旋半径', hint: '镜头绕行的环形半径，0 为直线推进。' },
  spiralRoll: { default: 100, min: 0, max: 300, unit: '%', label: '旋转幅度', hint: '绕行时的左右旋转，负值反转。' },
  spiralDepth: { default: 100, min: 0, max: 300, unit: '%', label: '推拉幅度', hint: '螺旋推进的景别变化，0 为不推拉。' },
  zigzagWidth: { default: 100, min: 0, max: 300, unit: '%', label: '折线幅度', hint: '两次折返向上下扩展的幅度，0 为直线通过。' },
  zigzagRoll: { default: 100, min: 0, max: 300, unit: '%', label: '折返倾转', hint: '经过每个折角时的左右倾转，负值反转。' },
  zigzagDepth: { default: 100, min: 0, max: 300, unit: '%', label: '推拉幅度', hint: '折线连跳时的镜头推拉，0 为不改变景别。' },
  hopHeight: { default: 100, min: 0, max: 300, unit: '%', label: '弹跳高度', hint: '每次弹跳向上跃起的高度，0 为贴地滑行。' },
  hopCount: { default: 2, min: 0, max: 8, unit: '次', label: '弹跳次数', hint: '一次换句里连续弹跳的次数，0 为不弹跳。' },
  hopRoll: { default: 100, min: 0, max: 300, unit: '%', label: '弹跳滚转', hint: '弹跳时画面左右摇摆的幅度，负值反转。' },
  hopDepth: { default: 100, min: 0, max: 300, unit: '%', label: '弹跳纵深', hint: '每次跃起时镜头拉远的距离，0 为不拉远。' },
  waveHeight: { default: 100, min: 0, max: 300, unit: '%', label: '波浪高度', hint: '上下起伏的幅度，0 为平直穿行。' },
  waveCount: { default: 3, min: 0, max: 10, unit: '次', label: '起伏次数', hint: '一次换句里波峰与波谷的总数，0 为不起伏。' },
  waveRoll: { default: 100, min: 0, max: 300, unit: '%', label: '摇摆幅度', hint: '随波浪左右摇摆的角度，负值反转。' },
  waveDepth: { default: 100, min: 0, max: 300, unit: '%', label: '推拉幅度', hint: '波浪穿行时的景别变化，0 为不推拉。' },
  driftCurve: { default: 100, min: 0, max: 300, unit: '%', label: '下沉弧度', hint: '镜头压低贴地滑行的弧线幅度，0 为直线侧滑。' },
  driftLean: { default: 100, min: 0, max: 300, unit: '%', label: '压弯倾角', hint: '滑行时大角度倾斜的程度，负值反转。' },
  driftSlip: { default: 100, min: 0, max: 300, unit: '%', label: '侧滑回摆', hint: '滑行中先回一点再滑出的幅度，0 为不回摆。' },
  driftDepth: { default: 100, min: 0, max: 300, unit: '%', label: '推拉幅度', hint: '漂移时的景别变化，0 为不推拉。' },
  plainDistance: { default: 181.25, min: 0, max: 300, unit: '%', label: '移动幅度', hint: '上下左右直线移动的画面距离，100% 为完整的一段位移，0 为不移动。' },
  plainRoll: { default: 0, min: -250, max: 300, unit: '%', label: '轻微倾斜', hint: '直线平移时可选的轻微倾斜，0 为保持水平不倾斜，负值反向。' },
} as const satisfies Record<string, RouteControlSpec>;

export type RouteControl = keyof typeof routeControlSpecs;
export const routeDefaults = Object.fromEntries(
  Object.entries(routeControlSpecs).map(([key, spec]) => [key, spec.default]),
) as Record<RouteControl, number>;
export const routeRanges = Object.fromEntries(
  Object.entries(routeControlSpecs).map(([key, spec]) => [key, [spec.min, spec.max]]),
) as Record<RouteControl, [number, number]>;

export const routePanels: Record<CameraRoute, RouteControl[]> = {
  pull: ['pullDepth', 'pullRoll'],
  push: ['pushDepth', 'pushRoll'],
  cross: ['crossSlope', 'crossArc', 'crossRoll'],
  row: ['rowTilt', 'rowArc'],
  rise: ['riseSlope', 'riseArc', 'riseRoll'],
  drop: ['dropDrift', 'dropArc'],
  arch: ['archHeight', 'archRoll', 'archLift'],
  slalom: ['slalomWidth', 'slalomRoll', 'slalomLift'],
  corner: ['cornerArc', 'cornerRoll', 'cornerLift'],
  pivot: ['pivotAngle', 'pivotLift'],
  whip: ['whipPull', 'whipRoll', 'whipLift'],
  overview: ['overviewHeight', 'overviewRoll'],
  portal: ['portalDepth', 'portalRoll', 'portalSize'],
  fold: ['foldAngle', 'foldDepth', 'foldRoll'],
  flip: ['flipAngle', 'flipDepth', 'flipRoll'],
  barrel: ['barrelTurns', 'barrelDepth', 'barrelWaves'],
  pulse: ['pulseDepth', 'pulseFrames', 'pulseRoll'],
  spiral: ['spiralRadius', 'spiralRoll', 'spiralDepth'],
  zigzag: ['zigzagWidth', 'zigzagRoll', 'zigzagDepth'],
  hop: ['hopHeight', 'hopCount', 'hopRoll', 'hopDepth'],
  wave: ['waveHeight', 'waveCount', 'waveRoll', 'waveDepth'],
  drift: ['driftCurve', 'driftLean', 'driftSlip', 'driftDepth'],
  up: ['plainDistance', 'plainRoll'],
  down: ['plainDistance', 'plainRoll'],
  left: ['plainDistance', 'plainRoll'],
  right: ['plainDistance', 'plainRoll'],
};
