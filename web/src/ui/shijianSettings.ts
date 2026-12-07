/**
 * 「时之狭间」的设置模型。
 *
 * 二维陀飞轮这一版是钟盘大小、机芯转速、镜头手感、线稿亮度、歌词字号与译文开关。
 * 镜头手感包括弹性、阻尼、漂移与指针弹性四项，默认值偏稳，避免整首曲子左右晃。
 * 新参数照这里加字段 + SHIJIAN_RANGES/SHIJIAN_SWITCHES 添一行即可，
 * 设置面板是按表自动生成的，不用改面板代码。
 */

export interface ShijianSettings {
  /** 钟盘整体大小，相对画面短边换算。 */
  clockScale: number;
  /** 机芯转速倍率：陀飞轮框架、摆轮与轮系都乘这个值；0 让机械停住。 */
  movementSpeed: number;
  /** 镜头弹性：镜头追随指针的弹簧刚度；调低更稳、更慢。 */
  cameraElasticity: number;
  /** 镜头阻尼：抑制镜头来回摆动的强度；调高更稳，调低更飘。 */
  cameraDamping: number;
  /** 镜头漂移：呼吸式横移与倾斜的幅度；0 时镜头只跟拍不漂。 */
  cameraDrift: number;
  /** 指针弹性：指针追上当前字的弹簧刚度；调低更稳。 */
  pointerElasticity: number;
  /** 线稿亮度：所有冷白线条的总透明度倍数。 */
  lineAlpha: number;
  /** 歌词整体字号缩放。 */
  sizeScale: number;
  /** 是否显示译文。 */
  showTranslation: boolean;
}

export const SHIJIAN_DEFAULTS: ShijianSettings = {
  clockScale: 1,
  movementSpeed: 1,
  cameraElasticity: 0.7,
  cameraDamping: 1.25,
  cameraDrift: 0.4,
  pointerElasticity: 0.7,
  lineAlpha: 1,
  sizeScale: 1,
  showTranslation: true,
};

export type ShijianRangeKey =
  | 'clockScale'
  | 'movementSpeed'
  | 'cameraElasticity'
  | 'cameraDamping'
  | 'cameraDrift'
  | 'pointerElasticity'
  | 'lineAlpha'
  | 'sizeScale';

/** [键, 名称, 最小, 最大, 步长, 说明] */
export const SHIJIAN_RANGES: Array<[ShijianRangeKey, string, number, number, number, string]> = [
  ['clockScale', '刻度弧幅', 0.72, 1.14, 0.01, '调整画面边缘雕刻弧线的大小'],
  ['movementSpeed', '运镜幅度', 0, 2, 0.05, '调整镜头推近、横移和倾斜的幅度'],
  ['cameraElasticity', '镜头弹性', 0.2, 2, 0.05, '镜头追随指针的快慢；调低更稳、更慢'],
  ['cameraDamping', '镜头阻尼', 0.5, 2, 0.05, '抑制镜头来回摆动；调高更稳，调低更飘'],
  ['cameraDrift', '镜头漂移', 0, 1.5, 0.05, '呼吸式横移与倾斜的幅度；0 时只跟拍不漂'],
  ['pointerElasticity', '指针弹性', 0.3, 2, 0.05, '指针追上当前字的速度；调低更稳'],
  ['lineAlpha', '线稿亮度', 0.25, 1, 0.01, '二维线稿的线条浓度；调低更像蓝图，调高更实'],
  ['sizeScale', '歌词字号', 0.7, 1.6, 0.01, '调整主歌词字号，长句自动折行'],
];

export type ShijianSwitchKey = 'showTranslation';

/** [键, 名称, 开说明, 关说明] */
export const SHIJIAN_SWITCHES: Array<[ShijianSwitchKey, string, string, string]> = [
  ['showTranslation', '显示译文', '在主歌词下方显示译文', '只显示原文'],
];

export const SHIJIAN_SETTINGS_KEY = 'zilux2.shijian.settings';
export const SHIJIAN_SETTINGS_EVENT = 'zilux2:shijian-settings';

export function normalizeShijianSettings(input: Partial<ShijianSettings> | null | undefined): ShijianSettings {
  const number = (value: unknown, fallback: number, min: number, max: number): number => {
    const n = Number(value);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
  };
  return {
    clockScale: number(input?.clockScale, SHIJIAN_DEFAULTS.clockScale, 0.72, 1.14),
    movementSpeed: number(input?.movementSpeed, SHIJIAN_DEFAULTS.movementSpeed, 0, 2),
    cameraElasticity: number(input?.cameraElasticity, SHIJIAN_DEFAULTS.cameraElasticity, 0.2, 2),
    cameraDamping: number(input?.cameraDamping, SHIJIAN_DEFAULTS.cameraDamping, 0.5, 2),
    cameraDrift: number(input?.cameraDrift, SHIJIAN_DEFAULTS.cameraDrift, 0, 1.5),
    pointerElasticity: number(input?.pointerElasticity, SHIJIAN_DEFAULTS.pointerElasticity, 0.3, 2),
    lineAlpha: number(input?.lineAlpha, SHIJIAN_DEFAULTS.lineAlpha, 0.25, 1),
    sizeScale: number(input?.sizeScale, SHIJIAN_DEFAULTS.sizeScale, 0.7, 1.6),
    showTranslation: input?.showTranslation !== false,
  };
}

export function shijianSettings(): ShijianSettings {
  try {
    return normalizeShijianSettings(JSON.parse(localStorage.getItem(SHIJIAN_SETTINGS_KEY) || '{}'));
  } catch {
    return { ...SHIJIAN_DEFAULTS };
  }
}

export function saveShijianSettings(settings: ShijianSettings): ShijianSettings {
  const value = normalizeShijianSettings(settings);
  try {
    localStorage.setItem(SHIJIAN_SETTINGS_KEY, JSON.stringify(value));
  } catch {
    // 存档不可用时只影响下次启动，本次运行仍然按新值画。
  }
  window.dispatchEvent(new CustomEvent(SHIJIAN_SETTINGS_EVENT, { detail: value }));
  return value;
}
