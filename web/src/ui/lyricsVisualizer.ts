/**
 * 快捷设置 →「可视化」页签现在只编辑「歌词页叠加层」。
 *
 * 实际绘制在 LyricsView 内部（见 ./visualizer/overlay.ts）；
 * 旧版独立声景舞台已移除，这里保留同名导出供现有 app 启动流程调用。
 */

export { mountVisualizerPanel } from './visualizer/panel';
export {
  VISUALIZER_DEFAULT_PREFS,
  VISUALIZER_LAYERS,
  VISUALIZER_LIMITS,
  isVisualizerLayer,
  isVisualizerStyle,
  normalizeVisualizerPrefs,
  visualizerLayer,
} from './visualizer/model';
export type {
  VisualizerLayerId,
  VisualizerLayerMeta,
  VisualizerPrefs,
  VisualizerStyleId,
} from './visualizer/model';
export {
  onVisualizerPrefs,
  selectVisualizerStyle,
  setVisualizerPrefs,
  visualizerPrefs,
} from './visualizer/store';

/** 兼容旧入口：叠加层由每个歌词视图自己创建，不再需要全局启动。 */
export function startLyricVisualizer(): void {}

