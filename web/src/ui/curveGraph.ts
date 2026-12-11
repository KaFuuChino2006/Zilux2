/**
 * 通用 cubic-bezier 曲线图。
 *
 * 和「动画设置」里的曲线编辑器同一套画法与交互：480×208 的 SVG 方格、
 * 斜向参考线、两个可拖控制点、下面一排带真实曲线缩略图的预设。
 * 抽出来是为了让别的面板（比如纸页的换句运镜）不必复制那 200 行。
 *
 * 用法：
 *   const graph = buildCurveGraph({ value: [0.42, 0, 0.22, 1], onChange: (next) => ... });
 *   host.append(graph.root);
 *   graph.setValue([0.32, 0, 0.67, 0]);   // 外部改了值要回灌
 */
import { h } from './dom';
import {
  CURVE_Y_MAX,
  CURVE_Y_MIN,
  evaluateCurve,
  formatCurve,
  sameCurve,
  type CubicBezier,
} from './textfx/bezier';

const SVG_NS = 'http://www.w3.org/2000/svg';
const CURVE_W = 480;
const CURVE_H = 208;
const CURVE_PAD = 26;
const CURVE_PLOT_X = CURVE_W - CURVE_PAD * 2;
const CURVE_PLOT_Y = CURVE_H - CURVE_PAD * 2;
/** 按下时离指针多近算抓到控制点（屏幕像素）。 */
const GRAB_RADIUS = 36;

const clamp01 = (value: number): number => (value < 0 ? 0 : value > 1 ? 1 : value);
const clampY = (value: number): number =>
  value < CURVE_Y_MIN ? CURVE_Y_MIN : value > CURVE_Y_MAX ? CURVE_Y_MAX : value;

const svgNode = <K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs?: Record<string, string | number>,
): SVGElementTagNameMap[K] => {
  const node = document.createElementNS(SVG_NS, tag);
  if (attrs) {
    for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value));
  }
  return node;
};

export interface CurveGraphPreset {
  label: string;
  hint: string;
  value: CubicBezier;
}

/** 换句运镜的常用手感：两端平、线性、先快后慢、先慢后快、轻过冲。 */
export const CAMERA_CURVE_PRESETS: CurveGraphPreset[] = [
  { label: '两端平', hint: '起手与落座都慢，中间快 —— 镜头最自然的一段推进', value: [0.42, 0, 0.22, 1] },
  { label: '线性', hint: '匀速移动，没有任何加速感', value: [0, 0, 1, 1] },
  { label: '先快', hint: '一起步就走，快到位时慢慢收住', value: [0.2, 0.9, 0.24, 1] },
  { label: '先慢', hint: '慢慢起程，最后一段加速到位', value: [0.62, 0, 0.9, 0.6] },
  { label: '轻冲', hint: '略微冲过目标再落回来，像镜头有惯性', value: [0.34, 1.06, 0.64, 1] },
];

export interface CurveGraphOptions {
  value: CubicBezier;
  /** 无障碍标签用，比如「换句镜头」。 */
  title?: string;
  presets?: CurveGraphPreset[];
  /**
   * 在曲线下面加四个数字框（X1 / Y1 / X2 / Y2），可以精确输入。
   * 默认不加：动画工作台那套有自己的排布，不让这里改变它的布局。
   */
  numbers?: boolean;
  onChange?: (value: CubicBezier) => void;
}

export interface CurveGraphHandle {
  root: HTMLElement;
  /** 外部改了值（预设、恢复默认）之后回灌，图与预设高亮一起更新。 */
  setValue: (value: CubicBezier) => void;
}

/** 一张 56×34 的预设缩略图：采样 28 段画真实曲线，不靠记名字。 */
function thumbSvg(curve: CubicBezier): SVGSVGElement {
  const w = 56;
  const hgt = 34;
  const pad = 4;
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', `0 0 ${w} ${hgt}`);
  svg.setAttribute('class', 'ts-curve-thumb-svg');
  svg.setAttribute('aria-hidden', 'true');
  const fn = evaluateCurve(curve);
  const points: string[] = [];
  for (let index = 0; index <= 28; index += 1) {
    const t = index / 28;
    const v = Math.max(-0.28, Math.min(1.28, fn(t)));
    const x = pad + t * (w - pad * 2);
    const y = pad + (1 - (v + 0.28) / 1.56) * (hgt - pad * 2);
    points.push(`${index === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`);
  }
  const base = document.createElementNS(SVG_NS, 'line');
  const baseY = String(hgt - pad - (1 / 1.56) * (hgt - pad * 2));
  base.setAttribute('x1', String(pad));
  base.setAttribute('y1', baseY);
  base.setAttribute('x2', String(w - pad));
  base.setAttribute('y2', baseY);
  base.setAttribute('class', 'ts-curve-thumb-base');
  const path = document.createElementNS(SVG_NS, 'path');
  path.setAttribute('d', points.join(' '));
  path.setAttribute('class', 'ts-curve-thumb-path');
  svg.append(base, path);
  return svg;
}

export function buildCurveGraph(options: CurveGraphOptions): CurveGraphHandle {
  const title = options.title ?? '速度曲线';
  const presets = options.presets ?? CAMERA_CURVE_PRESETS;
  let value: CubicBezier = [...options.value] as CubicBezier;

  const toX = (x: number): number => CURVE_PAD + x * CURVE_PLOT_X;
  const toY = (y: number): number =>
    CURVE_PAD + ((CURVE_Y_MAX - y) / (CURVE_Y_MAX - CURVE_Y_MIN)) * CURVE_PLOT_Y;

  const svg = svgNode('svg', {
    class: 'ts-bcurve-svg',
    viewBox: `0 0 ${CURVE_W} ${CURVE_H}`,
    width: CURVE_W,
    height: CURVE_H,
    preserveAspectRatio: 'xMidYMid meet',
    role: 'application',
    tabindex: '0',
    'aria-label': `${title} 速度曲线编辑器，方向键微调控制点`,
  });
  svg.append(
    svgNode('rect', {
      class: 'ts-curve-bg',
      x: CURVE_PAD,
      y: CURVE_PAD,
      width: CURVE_PLOT_X,
      height: CURVE_PLOT_Y,
      rx: 4,
    }),
  );
  for (const guide of [0, 0.25, 0.5, 0.75, 1]) {
    const tick = svgNode('text', {
      class: 'anim-graph-tick',
      x: toX(guide),
      y: CURVE_PAD - 8,
      'text-anchor': 'middle',
    });
    tick.textContent = `${guide * 100}%`;
    svg.append(tick);
    svg.append(
      svgNode('line', { class: 'ts-curve-grid', x1: toX(0), y1: toY(guide), x2: toX(1), y2: toY(guide) }),
      svgNode('line', { class: 'ts-curve-grid', x1: toX(guide), y1: toY(0), x2: toX(guide), y2: toY(1) }),
    );
    if (guide === 0 || guide === 1) {
      const level = svgNode('text', {
        class: 'anim-graph-tick',
        x: CURVE_PAD - 4,
        y: toY(guide) + 3,
        'text-anchor': 'end',
      });
      level.textContent = String(guide);
      svg.append(level);
    }
  }
  svg.append(
    svgNode('line', { class: 'ts-curve-diagonal', x1: toX(0), y1: toY(0), x2: toX(1), y2: toY(1) }),
  );
  const armIn = svgNode('line', { class: 'ts-curve-arm' });
  const armOut = svgNode('line', { class: 'ts-curve-arm' });
  const path = svgNode('path', { class: 'ts-curve-path' });
  const dot1 = svgNode('circle', { class: 'ts-curve-dot', r: 6 });
  const dot2 = svgNode('circle', { class: 'ts-curve-dot is-second', r: 6 });
  svg.append(armIn, armOut, path, dot1, dot2);
  for (const end of [0, 1]) {
    const x = toX(end);
    const y = toY(end);
    svg.append(
      svgNode('rect', {
        class: 'anim-graph-key',
        x: x - 3,
        y: y - 3,
        width: 6,
        height: 6,
        transform: `rotate(45 ${x} ${y})`,
      }),
    );
  }

  const readout = h('span', { class: 'ts-bcurve-readout', text: formatCurve(value) });

  /*
   * 数字框：拖动只能给「手感」，给不了「精确值」。
   * 四个数分别对应 x1 / y1 / x2 / y2，和曲线上的两个控制点双向同步。
   */
  const numberInputs: HTMLInputElement[] = [];
  const numberBox = options.numbers ? h('div', { class: 'ts-curve-nums zhiye-curve-nums' }) : null;
  if (numberBox) {
    const specs: Array<{ label: string; hint: string; min: number; max: number }> = [
      { label: 'X1', hint: '第一个控制点的横向位置', min: 0, max: 1 },
      { label: 'Y1', hint: '第一个控制点的纵向位置，小于 0 会先往回缩', min: CURVE_Y_MIN, max: CURVE_Y_MAX },
      { label: 'X2', hint: '第二个控制点的横向位置', min: 0, max: 1 },
      { label: 'Y2', hint: '第二个控制点的纵向位置，大于 1 会过冲', min: CURVE_Y_MIN, max: CURVE_Y_MAX },
    ];
    specs.forEach((spec, index) => {
      const input = h('input', {
        class: 'ts-curve-num',
        type: 'number',
        step: '0.01',
        min: String(spec.min),
        max: String(spec.max),
        value: value[index].toFixed(2),
        'aria-label': `${title} ${spec.label}`,
        title: spec.hint,
      }) as HTMLInputElement;
      input.oninput = (): void => {
        const parsed = Number(input.value);
        if (!Number.isFinite(parsed)) return;
        const next: CubicBezier = [value[0], value[1], value[2], value[3]];
        next[index] = index % 2 === 0 ? clamp01(parsed) : clampY(parsed);
        value = next;
        redraw();
        syncChips();
        options.onChange?.(value);
      };
      // 失焦时把越界/空值写回成当前真值，输入框不留脏值。
      input.onblur = (): void => {
        input.value = value[index].toFixed(2);
      };
      numberInputs.push(input);
      numberBox.append(
        h('label', { class: 'ts-curve-num-cell' }, h('span', { class: 'ts-curve-num-label', text: spec.label }), input),
      );
    });
  }

  const redraw = (): void => {
    // 采样而不是解公式：弹道和三次贝塞尔用同一条画法都能画对。
    const fn = evaluateCurve(value);
    let d = `M ${toX(0).toFixed(2)} ${toY(fn(0)).toFixed(2)}`;
    for (let step = 1; step <= 48; step += 1) {
      const x = step / 48;
      d += ` L ${toX(x).toFixed(2)} ${toY(fn(x)).toFixed(2)}`;
    }
    path.setAttribute('d', d);
    armIn.setAttribute('x1', String(toX(0)));
    armIn.setAttribute('y1', String(toY(0)));
    armIn.setAttribute('x2', String(toX(value[0])));
    armIn.setAttribute('y2', String(toY(value[1])));
    armOut.setAttribute('x1', String(toX(1)));
    armOut.setAttribute('y1', String(toY(1)));
    armOut.setAttribute('x2', String(toX(value[2])));
    armOut.setAttribute('y2', String(toY(value[3])));
    dot1.setAttribute('cx', String(toX(value[0])));
    dot1.setAttribute('cy', String(toY(value[1])));
    dot2.setAttribute('cx', String(toX(value[2])));
    dot2.setAttribute('cy', String(toY(value[3])));
    readout.textContent = formatCurve(value);
    for (let index = 0; index < numberInputs.length; index += 1) {
      const input = numberInputs[index];
      if (document.activeElement !== input) input.value = value[index].toFixed(2);
    }
  };

  const chips = h('div', { class: 'ts-bcurve-chips' });
  const buttons: HTMLButtonElement[] = [];
  const syncChips = (): void => {
    buttons.forEach((button, index) => {
      const preset = presets[index];
      if (preset) button.classList.toggle('is-on', sameCurve(value, preset.value));
    });
  };
  for (const preset of presets) {
    const button = h('button', {
      class: 'ts-curve-chip',
      type: 'button',
      title: `${preset.label}：${preset.hint}`,
    }) as HTMLButtonElement;
    button.append(thumbSvg(preset.value), h('span', { class: 'ts-curve-chip-label', text: preset.label }));
    button.onclick = () => {
      value = [...preset.value] as CubicBezier;
      redraw();
      syncChips();
      options.onChange?.(value);
    };
    buttons.push(button);
    chips.append(button);
  }

  /** 屏幕坐标 → 曲线坐标（y 轴翻转，y 允许超出 0..1）。 */
  const toPoint = (event: PointerEvent): { x: number; y: number } => {
    const matrix = svg.getScreenCTM();
    if (!matrix) return { x: 0, y: 0 };
    const { x: px, y: py } = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse());
    return {
      x: clamp01((px - CURVE_PAD) / CURVE_PLOT_X),
      y: clampY(CURVE_Y_MAX - ((py - CURVE_PAD) / CURVE_PLOT_Y) * (CURVE_Y_MAX - CURVE_Y_MIN)),
    };
  };

  let active = -1;
  const move = (event: PointerEvent): void => {
    if (active < 0) return;
    event.preventDefault();
    const { x, y } = toPoint(event);
    const next: CubicBezier = [value[0], value[1], value[2], value[3]];
    next[active * 2] = x;
    next[active * 2 + 1] = y;
    value = next;
    redraw();
    syncChips();
    options.onChange?.(value);
  };
  const release = (event: PointerEvent): void => {
    if (active < 0) return;
    active = -1;
    if (svg.hasPointerCapture(event.pointerId)) svg.releasePointerCapture(event.pointerId);
  };
  /*
   * 想拖就拖：不用先选中、也不用正好点中圆点 ——
   * 图上任何位置按下，谁离指针最近就抓谁（36 屏幕像素内）。
   */
  svg.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    const matrix = svg.getScreenCTM();
    if (!matrix) return;
    const local = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse());
    const handles = [
      { index: 0, x: toX(value[0]), y: toY(value[1]) },
      { index: 1, x: toX(value[2]), y: toY(value[3]) },
    ];
    let pick = -1;
    let best = GRAB_RADIUS;
    for (const handle of handles) {
      const distance = Math.hypot(handle.x - local.x, handle.y - local.y);
      if (distance <= best) {
        best = distance;
        pick = handle.index;
      }
    }
    if (pick < 0) return;
    event.preventDefault();
    active = pick;
    svg.setPointerCapture(event.pointerId);
    move(event);
  });
  svg.addEventListener('pointermove', move);
  svg.addEventListener('pointerup', release);
  svg.addEventListener('pointercancel', release);

  /*
   * 键盘也能改：不用先抓点，方向键默认调第一个控制点，Tab 出图再回来仍是它。
   * Shift 一次 0.1，普通一次 0.01。
   */
  let keyboardIndex = 0;
  svg.addEventListener('keydown', (event) => {
    const map: Record<string, [number, number]> = {
      ArrowLeft: [-1, 0],
      ArrowRight: [1, 0],
      ArrowUp: [0, 1],
      ArrowDown: [0, -1],
    };
    if (event.key === 'Tab') {
      keyboardIndex = (keyboardIndex + 1) % 2;
      return;
    }
    const step = map[event.key];
    if (!step) return;
    event.preventDefault();
    const size = event.shiftKey ? 0.1 : 0.01;
    const next: CubicBezier = [value[0], value[1], value[2], value[3]];
    const xIndex = keyboardIndex * 2;
    next[xIndex] = clamp01(next[xIndex] + step[0] * size);
    next[xIndex + 1] = clampY(next[xIndex + 1] + step[1] * size);
    value = next;
    redraw();
    syncChips();
    options.onChange?.(value);
  });

  redraw();
  syncChips();

  const root = h(
    'div',
    { class: 'ts-bcurve zhiye-curve' },
    h(
      'div',
      { class: 'ts-bcurve-head' },
      h('span', { class: 'ts-label', text: `${title}速度曲线` }),
      readout,
    ),
    // 和动画工作台一样，SVG 必须装在一个 position:relative 的画布里：
    // .ts-bcurve-svg 是 position:absolute + inset:0，没有画布它会去铺满整个面板。
    h('div', { class: 'ts-bcurve-canvas zhiye-curve-canvas' }, svg),
    numberBox,
    chips,
  );

  return {
    root,
    setValue: (next: CubicBezier): void => {
      value = [...next] as CubicBezier;
      redraw();
      syncChips();
    },
  };
}
