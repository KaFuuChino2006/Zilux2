import { createFlowScene } from './flowScene';
import { currentWenflashSettings, wenflashBackdropColor, wenflashBackdropMode, wenflashLayout, WENFLASH_SPLIT_EVENT } from './wenflashSettings';
import {
  OVERLAP_SETTINGS_EVENT,
  overlapBackdropColor,
  overlapFx,
  overlapSettings,
  overlapStyleOf,
  setFxOwner,
  setOverlapFx,
  type FxOwner,
  type OverlapSettings,
} from './overlapSettings';
import type { Theme } from './lumiere-folia/types';

export function createWenflashScene(onPainted: () => void, onError: (error: unknown) => void) {
  return createOverlapScene(onPainted, onError, false, true);
}

export function createOverlapScene(onPainted: () => void, onError: (error: unknown) => void, _recordUsage = false, glyphsOnly = false) {
  // 重合影棚参数按效果分家：重合读面板刚存的 live，文闪读自己那份快照。
  const owner: FxOwner = glyphsOnly ? 'wenflash' : 'overlap';
  setFxOwner(owner);
  if (!glyphsOnly) setOverlapFx(overlapSettings());
  const styleOf = (value: OverlapSettings) => {
    if (!glyphsOnly) return overlapStyleOf(value);
    const layout = wenflashLayout();
    const win = currentWenflashSettings();
    // 文闪的纸、墨、点缀色与字重/字号/强度/字形动效来自它自己的那份参数，不再借重合的：
    // 以前这里用重合的 value，于是调重合的字重字号会连文闪一起改。
    const own = overlapFx();
    return {
      ...overlapStyleOf({...own, splitLyrics: layout !== 'whole'}),
      wenflashLayout: layout,
      postProcessLensDistortion: win.lensDistortion,
      postProcessRgbShift: win.rgbShift,
      postProcessGrain: win.grain,
      postProcessContrast: win.contrast,
      postProcessVignette: win.vignette,
    };
  };
  const type = createFlowScene(onPainted, onError, false, styleOf(overlapSettings()), glyphsOnly, owner);
  // 整屏底色单独一档：重合默认透明（露封面底）；文闪用自己的封面 / 自定义 / 纯黑 / 纯白。
  const paintBackdrop = () => {
    if (!glyphsOnly) {
      type.root.style.backgroundColor = overlapBackdropColor(overlapSettings().backdrop);
      return;
    }
    const mode = wenflashBackdropMode();
    type.root.style.backgroundColor = mode === 'custom'
      ? wenflashBackdropColor()
      : mode === 'black'
        ? '#000000'
        : mode === 'white'
          ? '#ffffff'
          : 'transparent';
  };
  const refreshSplit = () => {
    paintBackdrop();
    type.setStyle(styleOf(overlapFx()));
    // 拆句、落位方式、随机切换的两套时长都不进 FlowSettings，只改样式不会重排；
    // 不 invalidate 的话，改完设置画面一点变化都没有，得等换歌/拖动把场景重建才生效。
    type.refresh();
  };
  if (glyphsOnly) window.addEventListener(WENFLASH_SPLIT_EVENT, refreshSplit);
  paintBackdrop();
  // Saving the panel re-seeds the stage: the palette and the type come through the style, while
  // the seeded choices (turn chance, scatter, specks) are re-read when the program recompiles.
  const refresh = (event: Event) => {
    const saved = (event as CustomEvent<OverlapSettings>).detail ?? overlapSettings();
    setOverlapFx(saved);
    paintBackdrop();
    type.setStyle(styleOf(saved));
    // 落位方式、铺法方向这些不进 FlowSettings，样式类名相同也要重排一次。
    type.refresh();
  };
  // 只有重合档听重合的保存事件；文闪的参数已经独立，不再因为「重合改了」重排整场。
  if (!glyphsOnly) window.addEventListener(OVERLAP_SETTINGS_EVENT, refresh);
  return {
    ...type,
    setUsageRecording() {},
    setTheme(theme: Theme) {
      type.setTheme({ ...theme, backgroundColor: '#000000' });
      // setTheme 会把根节点刷成主题底色，这里再按「背景」那一档盖回来。
      paintBackdrop();
    },
    dispose() {
      if (glyphsOnly) window.removeEventListener(WENFLASH_SPLIT_EVENT, refreshSplit);
      else window.removeEventListener(OVERLAP_SETTINGS_EVENT, refresh);
      setFxOwner('overlap');
      type.dispose();
    },
  };
}
