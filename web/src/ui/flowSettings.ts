import { FLOW_COMPOSITION_COUNT } from './flowMg';
import { FLOW_CURVE_DEFAULTS, readFlowCurve } from './flowMotion';

// 字段名是本地存档和设置面板的公共接口。控件定义同时用于生成默认值与验证输入。
export const FLOW_SETTINGS_KEY = 'zilux2.flowSettings';
export const FLOW_SETTINGS_EVENT = 'zilux2:flow-settings';

export const FLOW_RANGES = [
  ['sizeScale','字号倍率',.6,1.6,.05,'歌词',1],
  ['fontWeight','字重',300,900,50,'歌词',800],
  ['glyphMotion','逐字运动幅度',0,2,.05,'歌词',1],
  ['glyphSettleStretch','逐字落位时长',0,1,.05,'歌词',.5],
  ['intensity','镜头移动强度',0,2,.05,'运镜',1],
  ['cameraDrift','连续镜头漂移',0,2,.05,'运镜',1],
  ['cameraParallax','镜头视差层次',0,1,.05,'运镜',.6],
  ['mgLayers','自动叠加层数',1,6,1,'MG 构图',3],
  ['mgMix','自动叠加出现率',0,1,.05,'MG 构图',.65],
  ['mgDensity','图形密度',.4,1.6,.1,'MG 构图',1],
  ['mgScale','图形尺度',.6,1.5,.05,'MG 构图',1],
  ['mgOpacity','图形不透明度',.2,1,.05,'MG 构图',.8],
  ['mgStagger','图形入场错拍',0,1,.05,'MG 构图',.65],
  ['postProcessGrain','纸面颗粒',0,1,.05,'印刷与画质',.2],
  ['postProcessContrast','对比度',0,1,.05,'印刷与画质',0],
  ['postProcessRgbShift','色版偏移',0,1,.05,'印刷与画质',0],
  ['postProcessVignette','暗角',0,2,.05,'印刷与画质',.85],
  ['postProcessLensDistortion','镜头畸变',-2,2,.05,'印刷与画质',.3],
  ['textureResolution','渲染清晰度',.75,2,.25,'印刷与画质',1.5],
] as const;
export const FLOW_SWITCHES = [
  ['inversion','文字动态反色','歌词',false],
  ['wholeLineLyrics','整句显示','歌词',false],
  ['enableTransitions','段落转场','运镜',true],
  ['showBlocks','几何背景','MG 构图',true],
  ['showDecor','装饰线稿','MG 构图',true],
  ['showCornerMarks','四角定位标记','MG 构图',true],
  ['postProcessTextureCompression','节省显存','印刷与画质',false],
] as const;
const colors = ['cover','original','lyrics','custom'] as const;
const choices = {
  text: colors, background: colors,
  motion: ['mixed','horizontal','vertical','diagonal','rotation'],
  horizontalDirection: ['random','left','right'],
  verticalDirection: ['random','up','down'],
  diagonalDirection: ['random','top-left','bottom-left','top-right','bottom-right'],
  rotationDirection: ['random','clockwise','counterclockwise'],
  rotationZoom: ['random','none','in','out'],
  mgPlayback: ['rotate','overlay'],
  mgFamily: ['all','orbit','paper','wave','grid','prism','type','signal','organic'],
} as const;
const swatches = {paper:'#15263f',ink:'#fff0cd',accent:'#ee729d'};
export const FLOW_CURVES = ['contentCurve', 'exitCurve', 'cameraCurve', 'cameraZoomCurve'] as const;
export type FlowCurveKey = typeof FLOW_CURVES[number];
/** 旧版 contentCurve 的默认值（慢起-快-慢停）。升级到缓出默认值后，仍停在旧默认的存档一并迁移。 */
const LEGACY_FLOW_CONTENT_CURVE = [0.353, 0.001, 0.45, 1] as const;
export type FlowSettings = {
  -readonly [K in keyof typeof choices]: (typeof choices)[K][number]
} & Record<typeof FLOW_RANGES[number][0],number>
  & Record<typeof FLOW_SWITCHES[number][0],boolean>
  & Record<FlowCurveKey,[number,number,number,number]>
  & typeof swatches & {mgSelection:number[]; mgVariant:number};

export function normalizeFlowSettings(value:unknown):FlowSettings {
  const raw:Record<string,unknown> = value && typeof value === 'object' ? {...value} : {};
  if (raw.motion === 'original') raw.motion = 'vertical';
  const out:Record<string,unknown> = {};
  for (const [key,options] of Object.entries(choices)) {
    out[key] = options.some(option=>option===raw[key]) ? raw[key] : options[0];
  }
  for (const [key,defaultColor] of Object.entries(swatches)) {
    const color=raw[key];
    out[key]=typeof color==='string' && /^#[a-f\d]{6}$/i.test(color) ? color : defaultColor;
  }
  for (const [key,,min,max,step,,initial] of FLOW_RANGES) {
    const n=raw[key];
    out[key]=typeof n==='number' && Number.isFinite(n)
      ? Math.max(min,Math.min(max,step===1?Math.round(n):n)) : initial;
  }
  for (const [key,,,initial] of FLOW_SWITCHES) out[key]=typeof raw[key]==='boolean'?raw[key]:initial;
  for (const key of FLOW_CURVES) out[key]=readFlowCurve(raw[key],FLOW_CURVE_DEFAULTS[key]);
  const storedContent = raw.contentCurve;
  if (Array.isArray(storedContent) && storedContent.length === 4
    && storedContent.every((v, i) => typeof v === 'number' && Math.abs(v - LEGACY_FLOW_CONTENT_CURVE[i]) < 1e-6)) {
    out.contentCurve = [...FLOW_CURVE_DEFAULTS.contentCurve];
  }
  const valid=(id:unknown):id is number=>typeof id==='number' && Number.isInteger(id) && id>=0 && id<FLOW_COMPOSITION_COUNT;
  const legacy=valid(raw.mgVariant) && raw.mgVariant<32 ? raw.mgVariant : -1;
  const ids=Array.isArray(raw.mgSelection)?raw.mgSelection:[legacy];
  out.mgVariant=legacy;
  out.mgSelection=Array.from(new Set(ids.filter(valid)));
  return out as FlowSettings;
}
export const FLOW_DEFAULTS = normalizeFlowSettings(null);

export function flowSettings() {
  try { return normalizeFlowSettings(JSON.parse(localStorage.getItem(FLOW_SETTINGS_KEY)??'null')); }
  catch { return normalizeFlowSettings(null); }
}

export function saveFlowSettings(draft:FlowSettings) {
  const detail=normalizeFlowSettings(draft);
  localStorage.setItem(FLOW_SETTINGS_KEY,JSON.stringify(detail));
  window.dispatchEvent(new CustomEvent(FLOW_SETTINGS_EVENT,{detail}));
  return detail;
}
