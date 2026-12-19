import { h } from '../dom';
import {
  VISUALIZER_COLOR_MODES,
  VISUALIZER_COLOR_PRESETS,
  VISUALIZER_LAYERS,
  VISUALIZER_LIMITS,
  isVisualizerLayer,
  visualizerLayer,
  visualizerShapeOption,
  visualizerShapes,
  visualizerTuning,
  type VisualizerColorMode,
  type VisualizerLayerId,
  type VisualizerLook,
  type VisualizerShapeId,
  type VisualizerStyleId,
  type VisualizerTuningKey,
} from './model';
import {
  onVisualizerPrefs,
  selectVisualizerStyle,
  setVisualizerLook,
  setVisualizerPrefs,
  visualizerPrefs,
} from './store';

const STYLE_ICONS: Record<VisualizerStyleId, string> = {
  off: '<circle cx="12" cy="12" r="7.2"/><path d="M7.2 16.8 16.8 7.2"/>',
  spectrum:
    '<path d="M4.2 18.5v-5.2M8.1 18.5V8.2M12 18.5V4.5M15.9 18.5v-8.3M19.8 18.5v-4.6"/>',
  wave: '<path d="M2.8 12.2c2.3-6 4.1-6 6.2 0s3.9 6 6 0 3.9-6 6.2 0"/>',
  particles:
    '<path d="M12 17.5V11M8.2 18v-3.6M15.8 18v-4.8"/><circle cx="12" cy="8" r="1.35" fill="currentColor" stroke="none"/><circle cx="8.2" cy="12.2" r="1" fill="currentColor" stroke="none"/><circle cx="15.8" cy="10.4" r="1.1" fill="currentColor" stroke="none"/>',
};

const SHAPE_ICONS: Record<VisualizerShapeId, string> = {
  pill:
    '<rect x="4" y="11" width="3.2" height="9" rx="1.6" fill="currentColor" stroke="none"/><rect x="10.4" y="6" width="3.2" height="14" rx="1.6" fill="currentColor" stroke="none"/><rect x="16.8" y="9" width="3.2" height="11" rx="1.6" fill="currentColor" stroke="none"/>',
  bar:
    '<rect x="4" y="11" width="3.4" height="9" rx=".5" fill="currentColor" stroke="none"/><rect x="10.3" y="6" width="3.4" height="14" rx=".5" fill="currentColor" stroke="none"/><rect x="16.6" y="9" width="3.4" height="11" rx=".5" fill="currentColor" stroke="none"/>',
  diamond:
    '<path d="M5.6 19 3.4 13.6 5.6 9.2 7.8 13.6Z" fill="currentColor" stroke="none"/><path d="M12 19 9.5 12 12 4.2 14.5 12Z" fill="currentColor" stroke="none"/><path d="M18.4 19 16.3 14 18.4 10.2 20.5 14Z" fill="currentColor" stroke="none"/>',
  line:
    '<path d="M2.8 14.4c2.4-5.2 4.4-5.2 6.6-.2s4.2 5 6.6-.2 3.6-4 5.2-1.4"/><circle cx="16.8" cy="10.3" r="1.45" fill="currentColor" stroke="none"/>',
  ribbon:
    '<path d="M2.8 14c2.4-5 4.4-5 6.6-.2s4.2 4.8 6.6-.2 3.5-3.8 5.2-1.6" stroke-width="4.4" stroke-opacity=".5"/><path d="M2.8 14c2.4-5 4.4-5 6.6-.2s4.2 4.8 6.6-.2 3.5-3.8 5.2-1.6" stroke-width="1.2"/>',
  mirror:
    '<path d="M3 12c1.8-4.2 3.3-4.2 4.6 0s2.7 4.2 4.4 0 2.7-4.2 4.4 0 2.8 4.2 4.6 0"/><path d="M3 12c1.8 4.2 3.3 4.2 4.6 0s2.7-4.2 4.4 0 2.7 4.2 4.4 0 2.8-4.2 4.6 0" stroke-opacity=".55"/>',
  spark:
    '<path d="M10.2 4.2c.7 3.7 1.8 4.8 5.5 5.5-3.7.7-4.8 1.8-5.5 5.5-.7-3.7-1.8-4.8-5.5-5.5 3.7-.7 4.8-1.8 5.5-5.5Z" fill="currentColor" stroke="none"/><circle cx="18.4" cy="16.6" r="1.45" fill="currentColor" stroke="none"/><circle cx="7.2" cy="18.3" r="1.1" fill="currentColor" stroke="none"/>',
  petal:
    '<path d="M11 19.2c-4.1-2.9-4.9-8.1 0-13.6 4.9 5.5 4.1 10.7 0 13.6Z" fill="currentColor" fill-opacity=".78" stroke="none"/><path d="M11 18.2c.6-4 .3-7.2 0-9.9" stroke-width="1"/><path d="M18.8 15.2c-2-1.3-2.4-3.8 0-6.6 2.4 2.8 2 5.3 0 6.6Z" fill="currentColor" fill-opacity=".48" stroke="none"/>',
  bubble:
    '<circle cx="9" cy="13.6" r="4.3"/><circle cx="17.4" cy="8" r="2.2"/><path d="M6.7 12.2c.4-.8 1-1.4 1.9-1.8" stroke-width="1.4"/><circle cx="17" cy="7.6" r=".7" fill="currentColor" stroke="none"/>',
};

function svgIcon(style: VisualizerStyleId): string {
  return `<svg viewBox="0 0 24 24" width="21" height="21" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${STYLE_ICONS[style]}</svg>`;
}

function shapeIcon(shape: VisualizerShapeId): string {
  return `<svg viewBox="0 0 24 24" width="21" height="21" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${SHAPE_ICONS[shape]}</svg>`;
}

/**
 * 挂进「快捷设置 → 可视化」页签的轻量编辑器。
 * 四档按钮 + 当前效果的 颜色（彩色 / 纯色 + 预设 + 取色器）、形状、强度，
 * 以及透明度 / 比例 / 密度 / 粗细或光晕 / 流速等逐档独立的细节滑杆。
 * 三档各自记住外观；没有独立舞台、预览播放器或全屏入口。
 */
export function mountVisualizerPanel(host: HTMLElement): void {
  let prefs = visualizerPrefs();
  let editingLayer: VisualizerLayerId = isVisualizerLayer(prefs.style) ? prefs.style : 'spectrum';
  const describedBy = 'vis-overlay-hint';
  const headingId = `vis-panel-title-${Math.random().toString(36).slice(2, 8)}`;

  const stateText = h('span', { class: 'vis-panel-state-text', text: '叠加中' });
  const state = h('span', { class: 'vis-panel-state' }, h('i', { 'aria-hidden': 'true' }), stateText);

  const styleButtons = new Map<VisualizerStyleId, HTMLButtonElement>();
  for (const style of ['off', ...VISUALIZER_LAYERS.map((layer) => layer.id)] as VisualizerStyleId[]) {
    const label = style === 'off' ? '关闭' : visualizerLayer(style).label;
    const button = h(
      'button',
      {
        type: 'button',
        class: 'vis-panel-style',
        'data-style': style,
        'aria-label': style === 'off' ? '关闭歌词页叠加效果' : `叠加${label}效果`,
        'aria-pressed': 'false',
      },
      h('span', { class: 'vis-panel-style-thumb', 'aria-hidden': 'true', html: svgIcon(style) }),
      h('span', { class: 'vis-panel-style-name', text: label }),
    );
    button.addEventListener('click', () => selectVisualizerStyle(style));
    styleButtons.set(style, button);
  }

  const styles = h(
    'div',
    { class: 'vis-panel-styles', role: 'group', 'aria-label': '叠加样式' },
    ...styleButtons.values(),
  );

  /* ── 外观：颜色模式 + 纯色色值 + 当前档位的形状 ── */
  const colorButtons = new Map<VisualizerColorMode, HTMLButtonElement>();
  for (const mode of VISUALIZER_COLOR_MODES) {
    const button = h('button', {
      type: 'button',
      class: 'vis-seg-btn',
      'data-color-mode': mode.id,
      'aria-label': `${mode.label}模式`,
      'aria-pressed': 'false',
      text: mode.label,
      title: mode.id === 'cover' ? '跟随当前歌曲封面取色；没有封面时回退到五色渐变' : undefined,
    });
    button.addEventListener('click', () => setVisualizerLook(editingLayer, { colorMode: mode.id }));
    colorButtons.set(mode.id, button);
  }
  const colorSeg = h('div', { class: 'vis-seg', role: 'group', 'aria-label': '颜色模式' }, ...colorButtons.values());

  const swatches = h('div', { class: 'vis-swatches', role: 'group', 'aria-label': '纯色色值' });
  const swatchButtons = new Map<string, HTMLButtonElement>();
  for (const preset of VISUALIZER_COLOR_PRESETS) {
    const button = h('button', {
      type: 'button',
      class: 'vis-swatch',
      'data-color': preset.color,
      title: `${preset.label} ${preset.color}`,
      'aria-label': `纯色 ${preset.label}`,
      'aria-pressed': 'false',
    });
    button.style.setProperty('--swatch', preset.color);
    button.addEventListener('click', () => setVisualizerLook(editingLayer, { colorMode: 'solid', color: preset.color }));
    swatchButtons.set(preset.color, button);
    swatches.append(button);
  }
  const colorInput = h('input', {
    type: 'color',
    class: 'vis-color-input',
    value: prefs.looks[editingLayer].color,
    'aria-label': '自定义纯色',
  });
  const customLabel = h('label', { class: 'vis-color-custom', title: '自定义纯色' }, colorInput, h('span', { class: 'vis-color-dot', 'aria-hidden': 'true' }));
  colorInput.addEventListener('input', () => {
    setVisualizerLook(editingLayer, { colorMode: 'solid', color: colorInput.value });
  });
  swatches.append(customLabel);
  const colorNote = h('span', { class: 'vis-color-note', text: '五色渐变' });
  const colorRow = h(
    'div',
    { class: 'vis-look-row' },
    h('span', { class: 'vis-look-label', text: '颜色' }),
    colorSeg,
    swatches,
    colorNote,
  );

  const shapesEl = h('div', { class: 'vis-shapes', role: 'group', 'aria-label': '形状' });
  const shapeButtons = new Map<VisualizerShapeId, HTMLButtonElement>();
  let renderedLayer: VisualizerLayerId | null = null;
  function renderShapeButtons(layer: VisualizerLayerId): void {
    if (renderedLayer === layer) return;
    renderedLayer = layer;
    shapeButtons.clear();
    shapesEl.setAttribute('aria-label', `${visualizerLayer(layer).label}形状`);
    const buttons: HTMLButtonElement[] = [];
    for (const option of visualizerShapes(layer)) {
      const button = h(
        'button',
        {
          type: 'button',
          class: 'vis-shape-btn',
          'data-shape': option.id,
          'aria-label': `${option.label}形状`,
          'aria-pressed': 'false',
        },
        h('span', { class: 'vis-shape-icon', 'aria-hidden': 'true', html: shapeIcon(option.id) }),
        h('span', { class: 'vis-shape-name', text: option.label }),
      );
      button.addEventListener('click', () => setVisualizerLook(editingLayer, { shape: option.id }));
      shapeButtons.set(option.id, button);
      buttons.push(button);
    }
    shapesEl.replaceChildren(...buttons);
  }
  const shapeRow = h(
    'div',
    { class: 'vis-look-row' },
    h('span', { class: 'vis-look-label', text: '形状' }),
    shapesEl,
  );
  const look = h('div', { class: 'vis-look', role: 'group', 'aria-label': '外观调校' }, colorRow, shapeRow);

  const rangeId = `vis-overlay-intensity-${Math.random().toString(36).slice(2, 8)}`;
  const range = h('input', {
    id: rangeId,
    class: 'vis-panel-range',
    type: 'range',
    min: 20,
    max: 100,
    step: 1,
    value: prefs.intensity,
    'aria-label': '叠加强度',
    'aria-describedby': describedBy,
  });
  const valueText = h('output', { class: 'vis-panel-value', for: rangeId, text: `${prefs.intensity}%` });
  const intensity = h(
    'div',
    { class: 'vis-panel-intensity' },
    h(
      'div',
      { class: 'vis-panel-intensity-head' },
      h('label', { class: 'vis-panel-intensity-label', for: rangeId, text: '强度' }),
      valueText,
    ),
    range,
  );
  range.addEventListener('input', () => {
    const next = setVisualizerPrefs({ intensity: Number(range.value) });
    paint(next);
  });

  /* ── 细节调校：每一档拥有自己的有效滑杆，全部独立保存 ── */
  const tuningSeed = Math.random().toString(36).slice(2, 8);
  const tuningGrid = h('div', { class: 'vis-tuning-grid' });
  const tuningTitle = h('span', { class: 'vis-tuning-title', text: '细节调校' });
  const tuningNote = h('span', { class: 'vis-tuning-note', text: '逐档独立记忆' });
  const tuning = h(
    'section',
    { class: 'vis-tuning', 'aria-label': '细节调校' },
    h('div', { class: 'vis-tuning-head' }, tuningTitle, tuningNote),
    tuningGrid,
  );
  const tuningControls = new Map<VisualizerTuningKey, {
    range: HTMLInputElement;
    value: HTMLOutputElement;
    wrap: HTMLDivElement;
  }>();
  let renderedTuningLayer: VisualizerLayerId | null = null;
  let tunedLayerLabel = '频谱';
  function renderTuning(layer: VisualizerLayerId): void {
    if (renderedTuningLayer === layer) return;
    renderedTuningLayer = layer;
    tunedLayerLabel = visualizerLayer(layer).label;
    tuningControls.clear();
    const cells: HTMLElement[] = [];
    for (const option of visualizerTuning(layer)) {
      const limit = VISUALIZER_LIMITS[option.key];
      const inputId = `vis-tune-${tuningSeed}-${option.key}`;
      const input = h('input', {
        id: inputId,
        class: 'vis-panel-range vis-tune-range',
        type: 'range',
        min: limit.min,
        max: limit.max,
        step: limit.step,
        value: prefs.looks[editingLayer][option.key],
        'data-tune': option.key,
        'aria-label': `${visualizerLayer(layer).label}${option.label}`,
        title: option.hint,
      });
      const value = h('output', {
        class: 'vis-panel-value vis-tune-value',
        for: inputId,
        text: `${prefs.looks[editingLayer][option.key]}%`,
      });
      const wrap = h(
        'div',
        { class: 'vis-tune', 'data-tune': option.key, title: option.hint },
        h(
          'div',
          { class: 'vis-tune-head' },
          h('label', { class: 'vis-tune-label', for: inputId, text: option.label }),
          value,
        ),
        input,
      );
      input.addEventListener('input', () => {
        setVisualizerLook(editingLayer, { [option.key]: Number(input.value) } as Partial<VisualizerLook>);
      });
      tuningControls.set(option.key, { range: input, value, wrap });
      cells.push(wrap);
    }
    tuningGrid.replaceChildren(...cells);
  }

  const hintTitle = h('strong', { class: 'vis-panel-hint-title', text: '从屏幕底边升起的均衡器' });
  const hintText = h('span', {
    class: 'vis-panel-hint-text',
    text: '圆润音柱贴着底边随声浪起伏，亮帽与浮标在柱顶轻轻跟拍。',
  });
  const hint = h('p', { class: 'vis-panel-hint', id: describedBy }, hintTitle, hintText);

  const root = h(
    'section',
    { class: 'vis-panel', 'aria-labelledby': headingId },
    h(
      'header',
      { class: 'vis-panel-head' },
      h(
        'div',
        { class: 'vis-panel-title-wrap' },
        h('span', { class: 'vis-panel-kicker', text: 'LIVE VISUAL' }),
        h('strong', { class: 'vis-panel-title', id: headingId, text: '歌词页可视化' }),
      ),
      state,
    ),
    styles,
    look,
    intensity,
    tuning,
    hint,
  );
  host.replaceChildren(root);

  function paint(next = prefs): void {
    prefs = next;
    const activeLayer = isVisualizerLayer(prefs.style) ? prefs.style : null;
    if (activeLayer) editingLayer = activeLayer;
    const off = prefs.style === 'off';
    renderShapeButtons(editingLayer);
    renderTuning(editingLayer);
    const layerLook = prefs.looks[editingLayer];

    for (const [style, button] of styleButtons) {
      const on = style === prefs.style;
      button.classList.toggle('is-on', on);
      button.setAttribute('aria-pressed', String(on));
    }

    look.classList.toggle('is-disabled', off);
    for (const [mode, button] of colorButtons) {
      const on = layerLook.colorMode === mode;
      button.classList.toggle('is-on', on);
      button.setAttribute('aria-pressed', String(on));
      button.disabled = off;
    }
    const solid = layerLook.colorMode === 'solid';
    swatches.hidden = !solid;
    colorNote.hidden = solid;
    colorNote.textContent = layerLook.colorMode === 'colorful'
      ? '五色渐变'
      : layerLook.colorMode === 'cover'
        ? '跟随封面'
        : '';
    const color = layerLook.color.toLowerCase();
    let customSelected = solid;
    for (const [preset, button] of swatchButtons) {
      const on = solid && color === preset.toLowerCase();
      if (on) customSelected = false;
      button.classList.toggle('is-on', on);
      button.setAttribute('aria-pressed', String(on));
      button.disabled = off;
    }
    colorInput.value = layerLook.color;
    colorInput.disabled = off;
    customLabel.classList.toggle('is-on', customSelected);
    customLabel.classList.toggle('is-disabled', off);
    customLabel.style.setProperty('--picked', layerLook.color);
    for (const [shape, button] of shapeButtons) {
      const on = layerLook.shape === shape;
      button.classList.toggle('is-on', on);
      button.setAttribute('aria-pressed', String(on));
      button.disabled = off;
    }

    range.value = String(prefs.intensity);
    range.style.setProperty('--vis-fill', `${((prefs.intensity - 20) / 80) * 100}%`);
    range.disabled = off;
    intensity.classList.toggle('is-disabled', off);
    valueText.textContent = `${prefs.intensity}%`;
    tuningTitle.textContent = `${tunedLayerLabel}细节`;
    tuning.classList.toggle('is-disabled', off);
    for (const [key, control] of tuningControls) {
      const value = layerLook[key];
      const limit = VISUALIZER_LIMITS[key];
      control.range.value = String(value);
      control.range.style.setProperty('--vis-fill', `${((value - limit.min) / (limit.max - limit.min)) * 100}%`);
      control.range.disabled = off;
      control.range.setAttribute('aria-valuetext', `${value}%`);
      control.value.textContent = `${value}%`;
      control.wrap.classList.toggle('is-disabled', off);
    }
    state.classList.toggle('is-off', off);
    stateText.textContent = off ? '未启用' : '叠加中';
    const layer = activeLayer ? visualizerLayer(activeLayer) : null;
    const shape = visualizerShapeOption(editingLayer, layerLook.shape);
    hintTitle.textContent = layer ? layer.essence : '歌词页保持原样';
    hintText.textContent = layer
      ? `${shape.hint} 叠在歌词页上，不改歌词样式与手势。`
      : '选择一种效果后，它会立即叠加在当前与之后的歌词页上。';
  }

  const unsubscribe = onVisualizerPrefs(() => paint(visualizerPrefs()));
  paint(prefs);

  // 面板宿主在应用生命周期内常驻，无需手动解绑；这里保留引用避免被误判为泄漏。
  void unsubscribe;
}
