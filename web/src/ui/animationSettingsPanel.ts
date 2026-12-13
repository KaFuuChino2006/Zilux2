/**
 * 「动画」设置：整窗铺满的 BETA 文字动效工作台。
 *
 * 左侧是四个分区（入场 / 出场 / 逐字 / 通用），中间是每区的参数，右侧常驻预览台；
 * 三栏各自滚动，页面本身不滚，省得为了一个滑杆上下翻。
 * 以后要加参数：在 textbetaSettings.ts 的 TEXTBETA_RANGES / TEXTBETA_SWITCHES 里添一行，
 * 面板会按表自动生成，不用改这里。
 */
import { h, icon,fmtTime } from './dom';
import {
  CUBIC_EASE_IN,
  CUBIC_EASE_OUT,
  CURVE_PRESETS,
  CURVE_Y_MAX,
  CURVE_Y_MIN,
  evaluateCurve,
  formatCurve,
  isElasticCurve,
  mirrorCurve,
  sameCurve,
  type Curve,
} from './textfx/bezier';
import { createTextEngine, hash01, lineGlyphStarts, paintFrame } from './textfx/engine';
import { SPRING_DEFAULT_TAIL, type SpringTail } from './textfx/spring';
import { textPresetById } from './textfx/presets';
import { splitOptionsOf, splitSong } from './textfx/split';
import type { TextBetaShare, TextBetaShareSegment } from './textbetaSettings';
import type { LumiereSongInput } from './lumiere';
import { lyricPreviewSong } from './lyrics';
import { onPlayer, playerState, previewPositionMs, seek } from './player';
import {
  TEXTBETA_DEFAULTS,
  TEXTBETA_PRESET_GROUPS,
  TEXTBETA_RANGES,
  TEXTBETA_SWITCHES,
  normalizeTextBetaSettings,
  saveTextBetaSettings,
  textBetaExitPresetFor,
  textBetaPresetFor,
  textBetaSettings,
  type TextBetaAssign,
  type TextBetaSettings,
} from './textbetaSettings';

let opened: HTMLElement | null = null;

/**
 * 「速度 + 弹性」剪贴板：把一套动效的贝塞尔曲线与弹簧参数整体复制，
 * 再粘到别的（或全部）动效上，省得一张张图去拖。
 */
type MotionClip = {
  label: string;
  curves: { enter?: Curve; exit?: Curve };
  springs: { enter?: SpringTail; exit?: SpringTail };
};
let motionClip: MotionClip | null = null;

/**
 * 字条用的样本句。引擎给的逐字序号是「句内字序」，所以点第 N 格 = 每句第 N 个字
 * 都用这个预设，而不是整首歌只命中一次。
 */
const GLYPH_SAMPLE = '时之狭间 文字动效';

const presetLabel = (id: string): string => {
  for (const block of TEXTBETA_PRESET_GROUPS) {
    const found = block.presets.find((item) => item.id === id);
    if (found) return found.label;
  }
  return id;
};

const formatParam = (value: number, step: number): string => {
  const digits = step >= 1 ? 0 : step >= 0.1 ? 1 : step >= 0.01 ? 2 : 3;
  return value.toFixed(digits);
};

const formatRange = (key: string, value: number): string => {
  if (key === 'enterMs' || key === 'exitMs') return value === 0 ? '跟随预设' : `${Math.round(value)} ms`;
  return value.toFixed(2);
};

export function openAnimationSettings(onClose?: () => void): void {
  if (opened) return;
  const previousFocus = document.activeElement as HTMLElement | null;
  let draft: TextBetaSettings = textBetaSettings();
  let disposed = false;
  /** 字条上正在编辑的那个字位。 */
  let editing = -1;

  /*
   * 这一档是实时生效的：改一下存一下，滑杆拖的时候也别每个像素都写 localStorage。
   * 90ms 合并一次；关面板前 flush，保证最后一次改动落盘。
   */
  let commitTimer = 0;
  const commitNow = (): void => {
    if (commitTimer) {
      window.clearTimeout(commitTimer);
      commitTimer = 0;
    }
    saveTextBetaSettings(draft);
  };
  const commitSoon = (): void => {
    if (commitTimer) return;
    commitTimer = window.setTimeout(() => {
      commitTimer = 0;
      saveTextBetaSettings(draft);
    }, 90);
  };
  /*
   * 撤回 / 重做：所有编辑都走 apply()，历史只在这里记一份。
   * 滑杆这类连续改动按 300ms 合并成一步——否则拖一次滑杆就是几十条历史。
   */
  const history: TextBetaSettings[] = [draft];
  let cursor = 0;
  let lastRememberAt = 0;
  let restoring = false;
  let repaint: (() => void) | null = null;
  let paintHistoryButtons: (() => void) | null = null;
  const remember = (next: TextBetaSettings): void => {
    if (restoring) return;
    if (JSON.stringify(next) === JSON.stringify(history[cursor])) return;
    const now = performance.now();
    if (now - lastRememberAt < 300) history[cursor] = next;
    else {
      history.splice(cursor + 1);
      history.push(next);
      cursor = history.length - 1;
    }
    lastRememberAt = now;
    paintHistoryButtons?.();
  };
  const restore = (target: number): void => {
    if (target < 0 || target >= history.length || target === cursor) return;
    cursor = target;
    restoring = true;
    draft = normalizeTextBetaSettings(history[cursor]);
    restoring = false;
    commitNow();
    repaint?.();
    paintHistoryButtons?.();
  };
  const undo = (): void => restore(cursor - 1);
  const redo = (): void => restore(cursor + 1);

  /** 归一化草稿 + 排队落盘，返回归一化后的草稿。 */
  const apply = (next: Partial<TextBetaSettings>): TextBetaSettings => {
    draft = normalizeTextBetaSettings(next);
    remember(draft);
    commitSoon();
    return draft;
  };

  /* ── 曲线编辑器：两条 cubic-bezier，拖图上的圆点 ── */

  type CurvePhase = 'enter' | 'exit';
  const SVG_NS = 'http://www.w3.org/2000/svg';
  // 曲线图是横向宽图：宽高比固定，画布按这个比例铺满，拖点坐标才能一一对上。
  const CURVE_W = 480;
  const CURVE_H = 208;
  const CURVE_PAD = 26;
  const CURVE_PLOT_X = CURVE_W - CURVE_PAD * 2;
  const CURVE_PLOT_Y = CURVE_H - CURVE_PAD * 2;
  const clamp01 = (value: number): number => (value < 0 ? 0 : value > 1 ? 1 : value);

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

  /** 当前生效的曲线：存档改过的 > 预设默认 > 通用 ease-out。 */
  const curveValue = (id: string, phase: CurvePhase): Curve =>
    draft.curves[id]?.[phase] ?? textPresetById(id).curve?.[phase] ?? CUBIC_EASE_OUT;

  const writeCurve = (id: string, phase: CurvePhase, next: Curve): void => {
    draft = normalizeTextBetaSettings({
      ...draft,
      curves: { ...draft.curves, [id]: { ...draft.curves[id], [phase]: next } },
    });
    commitSoon();
  };

  const curveEditor = (id: string, phase: CurvePhase, title: string): HTMLElement => {
    let value: Curve = curveValue(id, phase);
    const toX = (x: number): number => CURVE_PAD + x * CURVE_PLOT_X;
    const toY = (y: number): number =>
      CURVE_PAD + ((CURVE_Y_MAX - y) / (CURVE_Y_MAX - CURVE_Y_MIN)) * CURVE_PLOT_Y;

    const svg = svgNode('svg', {
      class: 'ts-bcurve-svg',
      viewBox: `0 0 ${CURVE_W} ${CURVE_H}`,
      width: CURVE_W,
      height: CURVE_H,
      preserveAspectRatio: 'xMidYMid meet',
      'aria-label': `${title} 速度曲线编辑器`,
    });
    svg.append(svgNode('rect', {
      class: 'ts-curve-bg',
      x: CURVE_PAD,
      y: CURVE_PAD,
      width: CURVE_PLOT_X,
      height: CURVE_PLOT_Y,
      rx: 4,
    }));
    for (const guide of [0, 0.25, 0.5, 0.75, 1]) {
      const tick = svgNode('text', { class: 'anim-graph-tick', x: toX(guide), y: CURVE_PAD - 8, 'text-anchor': 'middle' });
      tick.textContent = `${guide * 100}%`;
      svg.append(tick);
      if (guide === 0 || guide === 1 || guide === 0.5) {
        const level = svgNode('text', { class: 'anim-graph-tick', x: CURVE_PAD - 4, y: toY(guide) + 3, 'text-anchor': 'end' });
        level.textContent = String(guide);
        svg.append(level);
      }
      svg.append(svgNode('line', {
        class: 'ts-curve-grid',
        x1: toX(0), y1: toY(guide), x2: toX(1), y2: toY(guide),
      }));
      svg.append(svgNode('line', {
        class: 'ts-curve-grid',
        x1: toX(guide), y1: toY(0), x2: toX(guide), y2: toY(1),
      }));
    }
    svg.append(svgNode('line', {
      class: 'ts-curve-diagonal',
      x1: toX(0), y1: toY(0), x2: toX(1), y2: toY(1),
    }));
    const armIn = svgNode('line', { class: 'ts-curve-arm' });
    const armOut = svgNode('line', { class: 'ts-curve-arm' });
    const path = svgNode('path', { class: 'ts-curve-path' });
    const dot1 = svgNode('circle', { class: 'ts-curve-dot', r: 6 });
    const dot2 = svgNode('circle', { class: 'ts-curve-dot is-second', r: 6 });
    svg.append(armIn, armOut, path, dot1, dot2);

    for (const end of [0, 1]) {
      const x = toX(end);
      const y = toY(end);
      svg.insertBefore(svgNode('rect', { class: 'anim-graph-key', x: x - 3, y: y - 3,
        width: 6, height: 6, transform: `rotate(45 ${x} ${y})` }), dot1);
    }
    const readout = h('span', { class: 'ts-bcurve-readout', text: formatCurve(value) });

    const redraw = (): void => {
      // 采样而不是解公式：弹性是阻尼余弦、贝塞尔是三次方程，同一条画法都能画。
      const fn = evaluateCurve(value);
      let d = `M ${toX(0).toFixed(2)} ${toY(fn(0)).toFixed(2)}`;
      for (let step = 1; step <= 48; step += 1) {
        const x = step / 48;
        d += ` L ${toX(x).toFixed(2)} ${toY(fn(x)).toFixed(2)}`;
      }
      path.setAttribute('d', d);
      const cubic = Array.isArray(value) ? value : null;
      const handleDisplay = cubic ? '' : 'none';
      armIn.style.display = handleDisplay;
      armOut.style.display = handleDisplay;
      dot1.style.display = handleDisplay;
      dot2.style.display = handleDisplay;
      if (cubic) {
        armIn.setAttribute('x1', String(toX(0)));
        armIn.setAttribute('y1', String(toY(0)));
        armIn.setAttribute('x2', String(toX(cubic[0])));
        armIn.setAttribute('y2', String(toY(cubic[1])));
        armOut.setAttribute('x1', String(toX(1)));
        armOut.setAttribute('y1', String(toY(1)));
        armOut.setAttribute('x2', String(toX(cubic[2])));
        armOut.setAttribute('y2', String(toY(cubic[3])));
        dot1.setAttribute('cx', String(toX(cubic[0])));
        dot1.setAttribute('cy', String(toY(cubic[1])));
        dot2.setAttribute('cx', String(toX(cubic[2])));
        dot2.setAttribute('cy', String(toY(cubic[3])));
      }
      readout.textContent = formatCurve(value);
    };

    /** 屏幕坐标 → 曲线坐标（y 轴翻转，y 允许超出 0..1）。 */
    const toPoint = (event: PointerEvent): { x: number; y: number } => {
      const matrix = svg.getScreenCTM()!;
      const { x: px, y: py } = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse());
      const x = clamp01((px - CURVE_PAD) / CURVE_PLOT_X);
      const rawY = CURVE_Y_MAX - ((py - CURVE_PAD) / CURVE_PLOT_Y) * (CURVE_Y_MAX - CURVE_Y_MIN);
      return { x, y: Math.min(CURVE_Y_MAX, Math.max(CURVE_Y_MIN, rawY)) };
    };

    let active = -1;
    const move = (event: PointerEvent): void => {
      if (active < 0 || !Array.isArray(value)) return;
      event.preventDefault();
      const { x, y } = toPoint(event);
      const next: [number, number, number, number] = [value[0], value[1], value[2], value[3]];
      next[active * 2] = x;
      next[active * 2 + 1] = y;
      value = next;
      writeCurve(id, phase, next);
      redraw();
      syncChips();
    };
    const release = (event: PointerEvent): void => {
      if (active < 0) return;
      active = -1;
      if (svg.hasPointerCapture(event.pointerId)) svg.releasePointerCapture(event.pointerId);
    };
    /*
     * 想拖就拖：不用先点一下选中、也不用正好点中那颗圆点 ——
     * 在图上任何位置按下，谁离指针最近就抓谁（36 个屏幕像素内）。
     * 之前的写法要求「先选中、再精确点中圆点」，所以第一次拖常常什么也不动。
     */
    const grabRadius = 36;
    svg.addEventListener('pointerdown', (event) => {
      if (event.button !== 0) return;
      if (!Array.isArray(value)) return;
      const matrix = svg.getScreenCTM()!;
      const local = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse());
      const handles = [
        { index: 0, x: toX(value[0]), y: toY(value[1]) },
        { index: 1, x: toX(value[2]), y: toY(value[3]) },
      ];
      let pick = -1;
      let best = grabRadius;
      for (const handle of handles) {
        const distance = Math.hypot(handle.x - local.x, handle.y - local.y);
        if (distance <= best) {
          best = distance;
          pick = handle.index;
        }
      }
      if (pick < 0) {
        selectCurve(phase);
        return;
      }
      if (selectedPhase !== phase) {
        selectedPhase = phase;
        syncCurveSelection();
      }
      event.preventDefault();
      active = pick;
      svg.setPointerCapture(event.pointerId);
      move(event);
    });
    svg.addEventListener('pointermove', move);
    svg.addEventListener('pointerup', release);
    svg.addEventListener('pointercancel', release);

    /*
     * 曲线预设改成小图：每条预设画一条真实曲线缩略图，
     * 一眼能比出「快起慢收 / 慢起快收 / 会过冲」，不用记名字。
     */
    const thumbSvg = (curve: Curve): SVGSVGElement => {
      const w = 56;
      const h = 34;
      const pad = 4;
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
      svg.setAttribute('class', 'ts-curve-thumb-svg');
      svg.setAttribute('aria-hidden', 'true');
      const fn = evaluateCurve(curve);
      const points: string[] = [];
      for (let index = 0; index <= 28; index += 1) {
        const t = index / 28;
        const v = Math.max(-0.28, Math.min(1.28, fn(t)));
        const x = pad + t * (w - pad * 2);
        const y = pad + (1 - (v + 0.28) / 1.56) * (h - pad * 2);
        points.push(`${index === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`);
      }
      const base = document.createElementNS('http://www.w3.org/2000/svg', 'line');
      const baseY = String(h - pad - (1 / 1.56) * (h - pad * 2));
      base.setAttribute('x1', String(pad));
      base.setAttribute('y1', baseY);
      base.setAttribute('x2', String(w - pad));
      base.setAttribute('y2', baseY);
      base.setAttribute('class', 'ts-curve-thumb-base');
      const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      path.setAttribute('d', points.join(' '));
      path.setAttribute('class', 'ts-curve-thumb-path');
      svg.append(base, path);
      return svg;
    };
    /*
     * 退场按时间反着走：同样一张预设图，退场要先慢后快。
     * 这里把预设沿时间轴翻过来（1-x2,1-y2,1-x1,1-y1），
     * 图、套用、选中判断都用翻转后的那一条，才不会「出场还在用快到慢」。
     */
    const curveOfPreset = (curve: Curve): Curve => (phase === 'exit' ? mirrorCurve(curve) : curve);
    const chips = h('div', { class: 'ts-bcurve-chips' });
    const syncChips = (): void => {
      Array.from(chips.querySelectorAll('button')).forEach((button, index) => {
        const preset = CURVE_PRESETS[index];
        if (preset) button.classList.toggle('is-on', sameCurve(value, curveOfPreset(preset.curve)));
      });
    };
    for (const preset of CURVE_PRESETS) {
      const button = h('button', {
        class: 'ts-curve-chip',
        type: 'button',
        title: `${preset.label}：${preset.hint}`,
      });
      button.append(thumbSvg(curveOfPreset(preset.curve)), h('span', { class: 'ts-curve-chip-label', text: preset.label }));
      button.onclick = () => {
        value = curveOfPreset(preset.curve);
        writeCurve(id, phase, value);
        redraw();
        syncChips();
        syncElastic();
      };
      chips.append(button);
    }

    // 弹性曲线的两个参数：震动次数、衰减速度。只有弹性模式下才显示。
    const elasticBox = h('div', { class: 'ts-bcurve-elastic' });
    const elasticParam = (
      label: string,
      key: 'cycles' | 'decay',
      min: number,
      max: number,
      step: number,
    ): HTMLElement => {
      const base = isElasticCurve(value) ? value : { kind: 'elastic' as const, cycles: 2.2, decay: 6 };
      const out = h('span', { class: 'ts-value', text: base[key].toFixed(1) });
      const input = h('input', {
        class: 'ts-range',
        type: 'range',
        min: String(min),
        max: String(max),
        step: String(step),
        value: String(base[key]),
        'aria-label': `${title} · ${label}`,
      }) as HTMLInputElement;
      input.oninput = () => {
        if (!isElasticCurve(value)) return;
        const next = { kind: 'elastic' as const, cycles: value.cycles, decay: value.decay };
        next[key] = Number(input.value);
        value = next;
        writeCurve(id, phase, next);
        out.textContent = next[key].toFixed(1);
        redraw();
        syncChips();
      };
      return h('div', { class: 'ts-bcurve-param' },
        h('div', { class: 'ts-row-head' },
          h('span', { class: 'ts-label', text: label }),
          out),
        input);
    };
    elasticBox.append(
      elasticParam('次数', 'cycles', 1, 4, 0.1),
      elasticParam('衰减', 'decay', 2, 14, 0.5),
    );

    function syncElastic(): void {
      elasticBox.style.display = isElasticCurve(value) ? '' : 'none';
    }

    /*
     * 收尾弹性：曲线走到 1 之后不硬停，而是按末速继续冲、阻尼弹回。
     * 四根滑杆就是弹簧的四个量：冲多远、收多快、弹几下、这段占多长。
     */
    const springBox = (): HTMLElement => {
      const tail = (): SpringTail => draft.springs[id]?.[phase] ?? SPRING_DEFAULT_TAIL;
      const write = (patch: Partial<SpringTail>): void => {
        draft = normalizeTextBetaSettings({
          ...draft,
          springs: {
            ...draft.springs,
            [id]: { ...(draft.springs[id] ?? {}), [phase]: { ...tail(), ...patch } },
          },
        });
        commitSoon();
      };
      const slider = (
        label: string,
        key: keyof SpringTail,
        min: number,
        max: number,
        step: number,
        hint: string,
        digits: number,
      ): HTMLElement => {
        const value = tail()[key];
        const out = h('span', { class: 'ts-value', text: value.toFixed(digits) });
        const input = h('input', {
          class: 'ts-range',
          type: 'range',
          min: String(min),
          max: String(max),
          step: String(step),
          value: String(value),
          'aria-label': `${title} · ${label}`,
          title: hint,
        }) as HTMLInputElement;
        input.oninput = () => {
          const next = Number(input.value);
          out.textContent = next.toFixed(digits);
          write({ [key]: next } as Partial<SpringTail>);
        };
        input.onchange = () => render();
        return h('div', { class: 'ts-bcurve-param' },
          h('div', { class: 'ts-row-head' },
            h('span', { class: 'ts-label', text: label }),
            out),
          input);
      };
      const host = h('div', { class: 'ts-bcurve-spring' },
        h('div', { class: 'ts-row-head' },
          h('span', { class: 'ts-label', text: '收尾弹性' }),
          h('span', { class: 'ts-value', text: tail().strength > 0 ? '曲线后接弹簧' : '硬停' })),
        slider('弹性', 'strength', 0, 2, 0.05, '越大越早把剩下的路交给弹簧、冲得越远；0 = 曲线跑到头硬停', 2),
        slider('软硬', 'stiffness', 2, 14, 0.1, '弹簧刚度：越大回得越快、越硬；小一点更软、抖动更少', 1),
        slider('阻尼', 'damping', 0.1, 0.95, 0.01, '阻尼比：0.1 会来回弹好几下，0.9 基本一下就停', 2),
        slider('尾巴', 'span', 0.3, 2, 0.05, '这段弹簧占相位时长的比例', 2),
      );
      return host;
    };

    const resetCurve = h('button', { class: 'ts-btn is-quiet ts-bcurve-reset', type: 'button', text: '重置' });
    resetCurve.onclick = () => {
      value = textPresetById(id).curve?.[phase] ?? (phase === 'exit' ? CUBIC_EASE_IN : CUBIC_EASE_OUT);
      const next = { ...draft.curves };
      const own = next[id];
      if (own) {
        const picked = { ...own };
        delete picked[phase];
        if (picked.enter || picked.exit) next[id] = picked;
        else delete next[id];
      }
      draft = normalizeTextBetaSettings({ ...draft, curves: next });
      commitSoon();
      redraw();
      syncChips();
      syncElastic();
    };

    redraw();
    syncChips();
    syncElastic();
    const inspector = h('div', { class: 'anim-curve-controls', 'data-phase': phase },
      h('div', { class: 'ts-group-title', text: title }), chips, springBox(), elasticBox, resetCurve);
    rightEls.curve.append(inspector);
    const pick = h('button', { class: 'anim-curve-pick', type: 'button', text: title });
    pick.dataset.phase = phase;
    pick.onclick = () => selectCurve(phase);
    curveLayers.append(pick);
    return h('div', { class: 'ts-bcurve' },
      h('div', { class: 'ts-bcurve-canvas' }, svg),
      readout);
  };

  /*
   * 工作台：左上常驻预览，左下是曲线/弹性，右侧是挑动效与参数。
   * 切分区只切 display，不重建 DOM；三块各自滚动，整页不滚。
   */
  /*
   * 入场与出场合并成一页：两张池子上下排、两张曲线左右排，
   * 不用为了调出场曲线先切页面。
   */
  type SectionKey = 'pool' | 'glyph' | 'curve' | 'timeline' | 'global';
  const SECTIONS: { key: SectionKey; label: string; hint: string }[] = [
    { key: 'pool', label: '动效池', hint: '入场池与出场池都在这里，每个字按各自的分配方式取' },
    { key: 'glyph', label: '逐字分配', hint: '给每句的第 N 个字单独指定入场动效，优先于池子分配' },
    { key: 'timeline', label: '时间轴', hint: '按 = 放大、- 缩小、0 回到整首，Alt 或 Ctrl + 滚轮也能缩（钉在指针那）；中键按住可任意平移。' },
    { key: 'curve', label: '曲线参数', hint: '调整入场与出场的弹性参数，或恢复默认曲线' },
    { key: 'global', label: '通用', hint: '字号、字距、出入场时长、译文、拆句与叠加层' },
  ];
  let section: SectionKey = 'pool';
  /*
   * 时间轴（AE 那种）：一行一个字，入场条 + 退场条，菱形就是关键帧。
   * 播放头跟着预览走；拖条子写进 draft.timing，引擎每帧现读。
   */
  const TIMELINE_TEXT = '时之狭间光影';
  let timelinePick = 0;
  const timelineHooks: {
    paint: (() => void) | null;
    playhead: SVGLineElement | null;
    x: ((ms: number) => number) | null;
    /** 逐句时间轴的播放头（HTML 元素，按百分比定位）。 */
    playEl: HTMLElement | null;
    /** 逐句时间轴的总长（毫秒），播放头换算成百分比要用。 */
    totalMs: number;
    /** 每句的起始毫秒，跟随播放用它在本地算「现在到哪一句」。 */
    lineTimes: number[];
    /** 每行的纵向起点（像素），跟随播放纵向追当前句用。 */
    rowTops: number[];
    /** 跟随播放：把视窗连续挪到 ms 所在的位置（横向平移 + 纵向插值）。 */
    followTo: ((ms: number) => void) | null;
    /** 用户正在中键平移时暂停跟随，别跟他抢。 */
    panning: boolean;
    /** 当前可视时间窗的换算：毫秒 → 0..1。缩放后播放头要用它，不能直接除总长。 */
    toRatio: ((ms: number) => number) | null;
    /** 可视窗宽度（毫秒），中键平移换算像素用。 */
    spanMs: number;
    /** 可视窗起点（毫秒），缩放到鼠标位置时要靠它换算。 */
    viewStartMs: number;
    /** 逐句时间轴的滚动容器，中键上下的对象。 */
    scrollEl: HTMLElement | null;
  } = {
    paint: null, playhead: null, x: null, playEl: null, totalMs: 0, lineTimes: [], rowTops: [],
    followTo: null, panning: false, toRatio: null,
    spanMs: 0, viewStartMs: 0, scrollEl: null,
  };
  /** 时间轴看的是整首歌（逐句）还是预览短句（逐字）。 */
  let timelineMode: 'line' | 'glyph' = 'line';
  let timelineLinePick = 0;
  /** 逐句时间轴的缩放：1 = 整首铺满，越大看得越细。 */
  let timelineZoom = 1;
  /** 中键拖动的时间平移量（毫秒）：正值＝往更早的地方看。 */
  let timelinePanMs: number | null = null;
  /** 上一次自动滚到的句号：只有换句时才把列表滚过去，中键上下拨不会被拽回。 */
  let timelineScrollFor = -1;
  /** 左栏下半区看什么：时间轴常驻，曲线按需切出来。 */
  let stageView: 'timeline' | 'curve' = 'timeline';
  /** 展开了逐字关键帧的句号：AE 里展开图层看属性那一下。 */
  const expandedLines = new Set<number>();
  /*
   * 框选出来的关键帧：键 = 「句索引:字序:左手/右手」。
   * 只存 id，重画时按 id 复亮；拖动任意一个被选中的菱形，整组一起走。
   * 注意 timing 是按字序存的，所以同一字序在不同句里共用一份关键帧。
   */
  const selectedKeys = new Set<string>();
  /** 这批选择属于哪一首歌；换歌就整批丢掉，不能留着上一首的句子索引。 */
  let selectedKeysSong = '';

  /*
   * AE 式曲线图：时间轴里选中哪些关键帧，曲线页就画哪些。
   * 每条曲线记下「它属于哪套预设、从哪一刻开始、持续多久」，
   * 这样不同字（不同预设、不同入场时长）也能画在同一张图上对比。
   */
  type GraphEntry = {
    id: string;
    label: string;
    /** 入场用的预设。 */
    presetId: string;
    /** 出场用的预设（时间轴上灰色那两枚关键帧走的就是它）。 */
    exitPresetId: string;
    lineIndex: number;
    /** lineTiming 的键：这一行原本的句首时间。 */
    lineTimeMs: number;
    glyph: number;
    /** 入场窗口。 */
    start: number;
    span: number;
    /** 出场窗口（引擎里从下一句开口那刻开始走）。 */
    exitStart: number;
    exitSpan: number;
    isLine: boolean;
    /** 这次选中的关键帧管的是入场（起点/结束）还是出场（起点/结束）。 */
    showEnter: boolean;
    showExit: boolean;
  };
  let graphEntries: GraphEntry[] = [];
  /** 右侧「选中」卡片用：真正被选中的字位与相位（由时间轴那一帧算好后带出来）。 */
  let selectionRows: Array<{ line: number; glyph: number; isLine: boolean; enter: boolean; exit: boolean }> = [];
  let graphFocus = '';
  /** 曲线图里正在看的那一帧（一次只画它，避免选多了满屏曲线）。 */
  let graphFocusEntry = '';
  /** true＝曲线可拖（池子里选定了某一套）；false＝只是看选中关键帧的曲线，只读。 */
  let graphEditable = true;
  /** 池子这一侧最近一次点的是入场还是出场：决定曲线表默认画哪一面。 */
  let graphPoolPhase: 'enter' | 'exit' = 'enter';
  /** 百分比模式里正在调参数的那一段（下面滑杆改的就是它用的那套效果）。 */
  let shareEditIndex = 0;
  /** 曲线/参数区直接挑「池子里的哪一套」来调，不必先把池子点成单选。 */
  let editEnterId = '';
  let editExitId = '';
  /*
   * 曲线页挑了一套，预览就只演这一套 —— 否则调一套没参与分配的效果，
   * 预览里根本看不到它，滑杆拖了也像没反应。
   */
  let previewSoloId = '';
  let previewSoloPhase: 'enter' | 'exit' = 'enter';
  const graphHooks: { paint: (() => void) | null } = { paint: null };
  const curveOf = (presetId: string, phase: 'enter' | 'exit' = 'enter'): Curve => draft.curves[presetId]?.[phase]
    ?? textPresetById(presetId).curve?.[phase]
    ?? (phase === 'exit' ? CUBIC_EASE_IN : CUBIC_EASE_OUT);
  /** 曲线图当前时间窗，拖菱形时按它把像素换成毫秒。 */
  let graphWindow = { start: 0, span: 1000 };
  const keyId = (line: number, glyph: number, kind: string): string => `${line}:${glyph}:${kind}`;
  /** 下一次重画要把哪一刻钉在哪个横向比例上（Alt + 滚轮缩放锚点用）。 */
  let zoomFocus: { ms: number; ratio: number } | null = null;
  /** 中键平移进行中：这段时间不许自动滚到播放中的那一句，否则拖一下就弹回去。 */
  let panActive = false;
  const TIMELINE_ZOOM_MIN = 1;
  const TIMELINE_MIN_SPAN_MS = 100;
  /** 时间轴上的时间读数，m:ss。 */
  const clock = (ms: number): string => {
    const total = Math.max(0, Math.round(ms / 1000));
    return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
  };
  const rightEls = {} as Record<SectionKey, HTMLElement>;
  for (const item of SECTIONS) {
    rightEls[item.key] = h('div', { class: 'anim-section anim-section-right', 'data-section': item.key });
  }
  const curveLayers = h('div', { class: 'anim-curve-layers', role: 'group', 'aria-label': '曲线图层' });
  const curveEnter = h('div', { class: 'anim-curve-col' });
  const curveExit = h('div', { class: 'anim-curve-col' });
  let selectedPhase: CurvePhase | null = null;
  const syncCurveSelection = (): void => {
    for (const [phase, host] of [['enter', curveEnter], ['exit', curveExit]] as const) {
      const selected = selectedPhase === phase;
      host.classList.toggle('is-selected', selected);
      host.hidden = !selected;
      curveLayers.querySelector(`[data-phase="${phase}"]`)?.setAttribute('aria-pressed', String(selected));
    }
    /*
     * 没选相位时不要把两组都藏起来：曲线参数页里入场/出场是上下两块，
     * 只有点了某张图聚焦时才隐藏另一块。
     */
    for (const panel of rightEls.curve.querySelectorAll<HTMLElement>('[data-phase]')) {
      panel.hidden = selectedPhase ? panel.dataset.phase !== selectedPhase : false;
    }
  };
  const selectCurve = (phase: CurvePhase): void => {
    selectedPhase = phase;
    rightEls.curve.querySelector(':scope > .ts-hint')?.remove();
    section = 'curve';
    syncCurveSelection();
    paintSection();
    rightStack.scrollTop = 0;
  };
  let group: HTMLElement = rightEls.pool;
  const use = (key: SectionKey): void => {
    group = rightEls[key];
  };

  /* 预览头的两档切换与脚注由 render() 重画：建预览时先挂一个钩子，避免早调 TDZ。 */
  let paintPreviewHead: (() => void) | null = null;

  const render = (): void => {
    for (const item of SECTIONS) rightEls[item.key].replaceChildren();
    curveLayers.replaceChildren();
    curveEnter.replaceChildren();
    curveExit.replaceChildren();
    use('pool');

    // 预设只有下面那一排池子（按组排），不再单独选「整句预设」。

    /* ── 文字动效：池子挑动效，分配方式决定怎么落到字上 ── */
    group.append(h('div', { class: 'ts-group-title', text: '入场' }));
    const assignButtons = (current: TextBetaAssign, pick: (next: TextBetaAssign) => void): HTMLElement => {
      const host = h('div', { class: 'ts-seg', style: 'flex-wrap:wrap' });
      for (const [id, text, title] of [
        ['single', '整句同一', '整句都用池子里的第一个预设'],
        ['cycle', '按字轮换', '按字序轮流用池子：第 1 字 A、第 2 字 B……'],
        ['shuffle', '随机打散', '按字序稳定分配池子里的预设，每个字固定、不会闪'],
      ] as const) {
        const button = h('button', {
          class: `ts-seg-btn${current === id ? ' is-on' : ''}`,
          type: 'button',
          text,
          title,
        });
        button.onclick = () => {
          pick(id);
          render();
        };
        host.append(button);
      }
      return host;
    };
    group.append(h('div', { class: 'ts-row' }, assignButtons(draft.assign, (next) => apply({ ...draft, assign: next }))));

    /*
     * 池子分两组：入场池 = 所有 stage 不是 exit 的动效，出场池 = 退场组。
     * 两池各自按预设表顺序排（轮换就按这个顺序走），互不影响。
     */
    const isExitStage = (id: string): boolean => textPresetById(id).stage === 'exit';
    /*
     * 一个动效一个区：按 preset.family 归块，同家族的不同版本并排摆在同一块里。
     * 以后新增变体只写 family，这里自动多一格，不用改面板。
     */
    const splitFamilies = (wantExit: boolean): { family: string; presets: { id: string; label: string; hint: string }[] }[] => {
      const buckets: { family: string; presets: { id: string; label: string; hint: string }[] }[] = [];
      for (const block of TEXTBETA_PRESET_GROUPS) {
        for (const option of block.presets) {
          if (isExitStage(option.id) !== wantExit) continue;
          const family = textPresetById(option.id).family;
          const last = buckets[buckets.length - 1];
          if (last && last.family === family) last.presets.push(option);
          else buckets.push({ family, presets: [option] });
        }
      }
      return buckets;
    };
    const enterGroups = splitFamilies(false);
    const exitGroups = splitFamilies(true);
    const enterIds = enterGroups.flatMap((block) => block.presets.map((option) => option.id));
    const exitIds = exitGroups.flatMap((block) => block.presets.map((option) => option.id));

    /** 一排池子：入场池与出场池共用，只是数据与文案不同。 */
    const poolSection = (config: {
      label: string;
      groups: { family: string; presets: { id: string; label: string; hint: string }[] }[];
      ids: string[];
      picked: string[];
      editing: string;
      setEditing: (id: string) => void;
      pick: (next: string[]) => void;
      hint: string;
      tip: string;
      extra?: HTMLElement;
    }): void => {
      group.append(h('div', { class: 'ts-row-head' },
        h('span', { class: 'ts-label', text: config.label }),
        h('span', { class: 'ts-value', text: `${config.picked.length} / ${config.ids.length}` })));
      /*
       * 一套效果一行，只有两件事：
       *   左边方框＝这套参不参与分配；
       *   点名字＝下面调的就是它（单选，高亮）。
       * 不再有「勾选即调参」「下拉再挑一遍」这种两套并行的心智模型。
       */
      /*
       * 紧凑排版：一个家族一行 —— 左边家族名，右边一排小胶囊。
       * 胶囊里的方框＝参不参与分配，点胶囊本体＝调它。
       * 这样 24 套效果三行就排完，不用上下滚。
       */
      for (const block of config.groups) {
        const chips = h('div', { class: 'ts-pool-chips' });
        for (const option of block.presets) {
          const on = config.picked.includes(option.id);
          const editing = option.id === config.editing;
          const chip = h('div', {
            class: `ts-pool-chip${on ? ' is-on' : ''}${editing ? ' is-editing' : ''}`,
            title: option.hint,
          });
          const box = h('span', {
            class: `ts-pool-box${on ? ' is-on' : ''}`,
            text: on ? '✓' : '',
            role: 'checkbox',
            'aria-checked': String(on),
            'aria-label': `${option.label} 是否参与分配`,
          });
          box.onclick = (event: MouseEvent) => {
            event.stopPropagation();
            const next = on
              ? config.picked.filter((id) => id !== option.id)
              : [...config.picked, option.id];
            config.pick(next);
            if (next.length > 0 && !next.includes(config.editing)) config.setEditing(next[0]);
            render();
          };
          const name = h('span', { class: 'ts-pool-name', text: option.label });
          chip.append(box, name);
          chip.onclick = () => {
            config.setEditing(option.id);
            render();
          };
          chips.append(chip);
        }
        group.append(h('div', { class: 'ts-pool-family' },
          h('span', { class: 'ts-pool-fam', text: block.family }),
          chips));
      }

      const tools = h('div', { class: 'ts-row', style: 'flex-direction:row;gap:8px' });
      const allOn = config.ids.length > 0 && config.picked.length === config.ids.length;
      const selectAll = h('button', {
        class: `ts-btn is-quiet${allOn ? ' is-on' : ''}`,
        type: 'button',
        text: allOn ? '已全选' : `全选（${config.ids.length}）`,
        title: config.tip,
      });
      selectAll.onclick = () => {
        config.pick(config.ids);
        render();
      };
      const clear = h('button', { class: 'ts-btn is-quiet', type: 'button', text: '清空' });
      clear.onclick = () => {
        config.pick([]);
        render();
      };
      tools.append(selectAll, clear);
      group.append(tools);
      group.append(h('div', { class: 'ts-hint', text: '左边方框＝这套参不参与分配；点名字＝下面的曲线和参数调的就是它。' }));
      group.append(h('div', { class: 'ts-hint', text: config.hint }));
      if (config.extra) group.append(config.extra);
    };

    poolSection({
      label: '入场效果',
      groups: enterGroups,
      ids: enterIds,
      picked: draft.pool,
      editing: editEnterId && draft.pool.includes(editEnterId) ? editEnterId : draft.pool[0],
      setEditing: (id) => {
        editEnterId = id;
        editExitId = editExitId;
        graphEditable = true;
        graphPoolPhase = 'enter';
        graphFocus = `${id}|enter`;
      },
      pick: (next) => {
        graphEditable = true;
        graphPoolPhase = 'enter';
        selectedKeys.clear();
        selectionRows = [];
        if (next.length === 1) graphFocus = `${next[0]}|enter`;
        /*
         * 单挑一套的时候，如果预览还在「跟随播放」，看到的会是整首歌词，
         * 没法盯这一套的出入场。这里自动切回演示短句，切完就是这套自己的循环。
         */
        const solo = next.length === 1 && draft.previewLive;
        if (solo) {
          demoLoaded = false;
          previewClock = 0;
        }
        apply({ ...draft, pool: next, previewLive: solo ? false : draft.previewLive });
        if (solo) render();
        graphHooks.paint?.();
      },
      hint: draft.pool.length === 0
        ? `入场池是空的，暂时整句都用「${presetLabel(draft.preset)}」；至少挑一个。`
        : draft.assign === 'single'
          ? `整句同一：全句都用入场池第一个「${presetLabel(draft.pool[0])}」。`
          : `入场按字从这 ${draft.pool.length} 个里取，顺序就是上面的排列顺序。`,
      tip: '把全部入场动效放进池子：轮换 = 按组顺序走一遍，整句同一 = 用第一个',
    });

    use('pool');
    group.append(h('div', { class: 'ts-group-title', text: '出场' }));
    poolSection({
      label: '出场效果',
      groups: exitGroups,
      ids: exitIds,
      picked: draft.exitPool,
      editing: editExitId && draft.exitPool.includes(editExitId) ? editExitId : draft.exitPool[0],
      setEditing: (id) => {
        editExitId = id;
        graphEditable = true;
        graphPoolPhase = 'exit';
        graphFocus = `${id}|exit`;
      },
      pick: (next) => {
        graphEditable = true;
        graphPoolPhase = 'exit';
        selectedKeys.clear();
        selectionRows = [];
        if (next.length === 1) graphFocus = `${next[0]}|exit`;
        const solo = next.length === 1 && draft.previewLive;
        if (solo) {
          demoLoaded = false;
          previewClock = 0;
        }
        apply({ ...draft, exitPool: next, previewLive: solo ? false : draft.previewLive });
        if (solo) render();
        graphHooks.paint?.();
      },
      hint: draft.exitPool.length === 0
        ? '出场池是空的：会用「淡出」兜底，不会让字凭空消失。'
        : draft.assign === 'single'
          ? `整句同一：出场都用「${presetLabel(draft.exitPool[0])}」。`
          : `出场按字从这 ${draft.exitPool.length} 个里取，和入场各自独立抽。`,
      tip: '把全部退场动效放进池子',
      extra: h('div', { class: 'ts-row' },
        h('div', { class: 'ts-row-head' },
          h('span', { class: 'ts-label', text: '出场分配' }),
          h('span', { class: 'ts-value', text: draft.exitAssign === 'shuffle' ? '每字随机' : draft.exitAssign === 'cycle' ? '按字轮换' : '整句同一' })),
        assignButtons(draft.exitAssign, (next) => apply({ ...draft, exitAssign: next }))),
    });

    /*
     * 出场时机：每个字按自己的稳定随机延迟开始退场。
     * 关掉就是整句齐步走；幅度拖到 0 也等于关。
     */
    group.append(h('div', { class: 'ts-group-title', text: '出场时机' }));
    const spreadSeg = h('div', { class: 'ts-seg' });
    for (const on of [true, false]) {
      const button = h('button', {
        class: draft.exitSpreadOn === on ? 'ts-seg-btn is-on' : 'ts-seg-btn',
        type: 'button',
        text: on ? '逐字随机' : '整句齐步',
      });
      button.onclick = () => { apply({ ...draft, exitSpreadOn: on }); render(); };
      spreadSeg.append(button);
    }
    group.append(spreadSeg);
    if (draft.exitSpreadOn) {
      const spreadReadout = h('span', { class: 'ts-value', text: `${Math.round(draft.exitSpreadMs)} ms` });
      const spreadInput = h('input', {
        class: 'ts-range',
        type: 'range',
        min: '0',
        max: '800',
        step: '10',
        value: String(draft.exitSpreadMs),
        'aria-label': '出场随机幅度',
        title: '每个字在退场点后面 0～这个值之间错开，顺序稳定不会跳',
      }) as HTMLInputElement;
      spreadInput.oninput = () => {
        const next = Number(spreadInput.value);
        apply({ ...draft, exitSpreadMs: next });
        spreadReadout.textContent = `${Math.round(next)} ms`;
      };
      group.append(h('div', { class: 'ts-row' },
        h('div', { class: 'ts-row-head' },
          h('span', { class: 'ts-label', text: '错开幅度' }), spreadReadout), spreadInput));
      group.append(h('div', { class: 'ts-hint', text: '同一句里的字各晚一点开始退场，按字序哈希定死：同一帧不会抖，换句才换一份。' }));
    }

    /*
     * 曲线块：入场一张、出场一张，左右并排常驻在预览下面。
     * 画布、速读、弹簧四根滑杆都在这里，跟右侧参数列彻底分开。
     */
    const curveBlock = (soloId: string, phase: 'enter' | 'exit', host: HTMLElement): void => {
      const solo = textPresetById(soloId);
      host.append(curveEditor(soloId, phase, `${phase === 'enter' ? '入场' : '出场'} · ${solo.label}`));
    };

    /*
     * 池子里只选中一个时，把它自己的参数摆出来。入场与出场各有一套，
     * 所以这个函数按 (预设 id, 相位) 调用，标题与曲线跟着相位换。
     */
        /*
     * 参数与曲线放一起：谁在调，滑杆就摆在那张曲线下面。
     * host 缺省仍是右栏，方便以后别处复用。
     */
    const presetDetail = (soloId: string, phase: 'enter' | 'exit', host: HTMLElement = group): void => {
      const solo = textPresetById(soloId);
      const specs = solo.params ?? [];
      const kindLabel = phase === 'enter' ? '入场参数' : '出场参数';
      host.append(h('div', { class: 'ts-row-head' },
        h('span', { class: 'ts-label', text: `${solo.label} · ${kindLabel}` }),
        h('span', { class: 'ts-value', text: solo.group })));
      if (specs.length === 0) {
        host.append(h('div', { class: 'ts-hint', text: '这套动效没有可调参数。' }));
      }
      const currentTuning = draft.tuning[soloId] ?? {};
      for (const spec of specs) {
        const value = Number.isFinite(currentTuning[spec.key]) ? currentTuning[spec.key] : spec.value;
        const readout = h('span', { class: 'ts-value', text: formatParam(value, spec.step) });
        const input = h('input', {
          class: 'ts-range',
          type: 'range',
          min: String(spec.min),
          max: String(spec.max),
          step: String(spec.step),
          value: String(value),
          'aria-label': `${solo.label} · ${spec.label}`,
          title: spec.hint,
        }) as HTMLInputElement;
        // 拖动时只改草稿与读数，不重建 DOM：否则手指还按着滑杆，节点就被换掉了。
        input.oninput = () => {
          const next = Number(input.value);
          readout.textContent = formatParam(next, spec.step);
          draft = {
            ...draft,
            tuning: {
              ...draft.tuning,
              [soloId]: { ...(draft.tuning[soloId] ?? {}), [spec.key]: next },
            },
          };
          commitSoon();
        };
        input.onchange = () => {
          apply(draft);
          render();
        };
        host.append(h('div', { class: 'ts-row' },
          h('div', { class: 'ts-row-head' },
            h('span', { class: 'ts-label', text: spec.label }),
            readout),
          input));
      }
      /*
       * 速度：一条 cubic-bezier。横轴 = 时间进度，纵轴 = 动作进度；
       * 纵轴可以超出 0..1，冲过头再落回就是「弹」的观感。
       */
      void phase;

      /*
       * 速度 + 弹性的复制粘贴：两者常常一套调好想复用到别的动效上。
       * 「粘贴到全部」只作用于同一相位（入场只粘入场池、出场只粘退场池），不会互相串。
       */
      const clipNote = h('div', {
        class: 'ts-hint',
        text: motionClip ? `剪贴板：${motionClip.label} 的速度 + 弹性` : '剪贴板是空的，先点「复制」。',
      });
      const copyCurves = h('button', {
        class: 'ts-pick-btn',
        type: 'button',
        text: '复制',
        title: `把「${solo.label}」的出入场曲线和弹簧参数复制出来`,
      });
      copyCurves.onclick = () => {
        motionClip = {
          label: solo.label,
          curves: { ...(draft.curves[soloId] ?? {}) },
          springs: { ...(draft.springs[soloId] ?? {}) },
        };
        clipNote.textContent = `已复制「${solo.label}」的速度 + 弹性`;
      };
      const pasteCurves = h('button', {
        class: 'ts-pick-btn',
        type: 'button',
        text: '粘贴到本套',
        title: `把剪贴板里的曲线和弹性贴到「${solo.label}」`,
      });
      pasteCurves.onclick = () => {
        if (!motionClip) {
          clipNote.textContent = '剪贴板是空的，先点「复制」。';
          return;
        }
        apply({
          ...draft,
          curves: { ...draft.curves, [soloId]: { ...motionClip.curves } },
          springs: { ...draft.springs, [soloId]: { ...motionClip.springs } },
        });
        render();
      };
      const pasteAllCurves = h('button', {
        class: 'ts-pick-btn',
        type: 'button',
        text: phase === 'enter' ? '粘贴到全部入场' : '粘贴到全部退场',
        title: '同一相位的所有动效都套用剪贴板里的曲线和弹性',
      });
      pasteAllCurves.onclick = () => {
        if (!motionClip) {
          clipNote.textContent = '剪贴板是空的，先点「复制」。';
          return;
        }
        const wantExit = phase === 'exit';
        const nextCurves = { ...draft.curves };
        const nextSprings = { ...draft.springs };
        for (const block of TEXTBETA_PRESET_GROUPS) {
          for (const item of block.presets) {
            if ((textPresetById(item.id).stage === 'exit') !== wantExit) continue;
            nextCurves[item.id] = { ...motionClip.curves };
            nextSprings[item.id] = { ...motionClip.springs };
          }
        }
        apply({ ...draft, curves: nextCurves, springs: nextSprings });
        render();
      };
      host.append(h('div', { class: 'ts-row-head' },
        h('span', { class: 'ts-label', text: '速度 + 弹性' }),
        h('span', { class: 'ts-value', text: '复制 / 粘贴' })));
      host.append(h('div', { class: 'ts-picks' }, copyCurves, pasteCurves, pasteAllCurves));
      host.append(clipNote);

      const customized = Object.keys(currentTuning).length > 0;
      const reset = h('button', {
        class: `ts-btn is-quiet${customized ? '' : ' is-on'}`,
        type: 'button',
        text: customized ? `恢复「${solo.label}」默认参数` : '当前是默认参数',
        title: '把这套动效的参数清回默认值',
      });
      reset.onclick = () => {
        const next = { ...draft.tuning };
        delete next[soloId];
        apply({ ...draft, tuning: next });
        render();
      };
      host.append(h('div', { class: 'ts-row' }, reset));
    };

    /*
     * 百分比模式下列表里点的是「哪一段」，参数与曲线就调那一段用的效果；
     * 否则整句只有一个预设时，改的永远是池子第一个，看起来就跟没变化一样。
     */
    const shareNow = draft.shares.find((item) => item.id === draft.shareId);
    const shareSegments = shareNow?.segments ?? [];
    const sharePresetId = shareSegments.length > 0
      ? shareSegments[Math.max(0, Math.min(shareEditIndex, shareSegments.length - 1))].preset
      : '';
    /*
     * 下拉选的效果不要求先在池子里：选中就是「正在调它」。
     * 之前这里多判了 pool.includes，于是选了池外的效果又被拉回第一个，
     * 看起来就像「选择没效果」。
     */
    const enterTarget = draft.assign === 'share' && sharePresetId
      ? sharePresetId
      : (editEnterId || draft.pool[0]);
    const exitTarget = editExitId || draft.exitPool[0];
    /*
     * 曲线列自己也带一个下拉：不用回右栏点名字，在这里直接换要调的那一套。
     * 下拉只换「正在调谁」，不改分配。
     */
    /*
     * 下拉列的是「全部可调效果」，不是池子里那几个：
     * 想调哪套就调哪套，调完再决定要不要让它参与分配。
     * 按家族分组（optgroup），找起来跟右栏列表一致。
     */
    const targetPicker = (
      groups: { family: string; presets: { id: string; label: string }[] }[],
      current: string,
      onPick: (id: string) => void,
      label: string,
    ): HTMLElement => {
      const select = h('select', {
        class: 'ts-share-select anim-target-select',
        'aria-label': label,
      }) as HTMLSelectElement;
      for (const block of groups) {
        const optgroup = document.createElement('optgroup');
        optgroup.label = block.family;
        for (const option of block.presets) {
          const item = document.createElement('option');
          item.value = option.id;
          item.textContent = option.label;
          if (option.id === current) item.selected = true;
          optgroup.append(item);
        }
        select.append(optgroup);
      }
      select.onchange = () => {
        onPick(select.value);
        render();
      };
      return h('div', { class: 'anim-target' },
        h('span', { class: 'anim-target-label', text: label }),
        select);
    };
    if (draft.assign !== 'share' && draft.pool.length > 0) {
      rightEls.curve.append(targetPicker(enterGroups, enterTarget, (id) => {
        editEnterId = id;
        previewSoloId = id;
        previewSoloPhase = 'enter';
        graphEditable = true;
        graphPoolPhase = 'enter';
        graphFocus = `${id}|enter`;
      }, '入场效果'));
    }
    if (draft.pool.length > 0 || draft.assign === 'share') curveBlock(enterTarget, 'enter', rightEls.curve);
    /*
     * 参数永远跟着「正在调」那套走：池子里选了十几套也能调其中一套，
     * 不再要求先把池子点成单选。
     */
    if (enterTarget) presetDetail(enterTarget, 'enter', rightEls.curve);
    else {
      group.append(h('div', {
        class: 'ts-hint',
        text: '池子是空的：至少挑一套入场效果，才会出现它自己的参数。',
      }));
    }

    use('pool');
    if (draft.exitPool.length > 0) {
      if (draft.exitPool.length > 0) {
        rightEls.curve.append(targetPicker(exitGroups, exitTarget, (id) => {
          editExitId = id;
          previewSoloId = id;
          previewSoloPhase = 'exit';
          graphEditable = true;
          graphPoolPhase = 'exit';
          graphFocus = `${id}|exit`;
        }, '出场效果'));
      }
      curveBlock(exitTarget, 'exit', rightEls.curve);
      if (exitTarget) presetDetail(exitTarget, 'exit', rightEls.curve);
    }

    /*
     * 百分比分配：把这一句按字的位置切成几段，每段用一套效果。
     * 0–30% 用 A、30–70% 用 B、70–100% 用 C —— 存下来就是一套方案，随时切回。
     */
    use('glyph');
    const shareMode = draft.assign === 'share';
    const activeShare = draft.shares.find((item) => item.id === draft.shareId) ?? null;
    const shareBody = h('div', { class: 'ts-share' });
    const shareToggle = h('button', {
      class: `ts-pick-btn${shareMode ? ' is-on' : ''}`,
      type: 'button',
      text: shareMode ? '百分比分配 · 开' : '百分比分配',
      title: '按字在句子里的位置切段：每段用一套入场效果',
    });
    shareToggle.onclick = () => {
      if (shareMode) {
        apply({ ...draft, assign: 'shuffle' });
      } else if (activeShare) {
        apply({ ...draft, assign: 'share' });
      } else {
        // 第一次开：先造一套「三等分」的方案，直接就能调。
        const ids = draft.pool.length > 0 ? draft.pool : [draft.preset];
        const pick = (index: number): string => ids[index % ids.length];
        const share: TextBetaShare = {
          id: `share-${Date.now().toString(36)}`,
          name: '我的分配',
          segments: [
            { from: 0, to: 34, preset: pick(0) },
            { from: 34, to: 67, preset: pick(1) },
            { from: 67, to: 100, preset: pick(2) },
          ],
        };
        apply({ ...draft, assign: 'share', shares: [...draft.shares, share], shareId: share.id });
      }
      render();
    };
    group.append(h('div', { class: 'ts-row-head' },
      h('span', { class: 'ts-label', text: '百分比分段' }),
      h('span', { class: 'ts-value', text: shareMode ? `${activeShare?.segments.length ?? 0} 段` : '未启用' })));
    group.append(h('div', { class: 'ts-row' }, shareToggle));
    if (shareMode) {
      const ids = draft.pool.length > 0 ? draft.pool : TEXTBETA_PRESET_GROUPS.flatMap((block) => block.presets.map((item) => item.id));
      const writeShare = (segments: TextBetaShareSegment[]): void => {
        if (!activeShare) return;
        const clean = segments
          .map((segment) => ({
            from: Math.max(0, Math.min(100, Math.round(segment.from))),
            to: Math.max(0, Math.min(100, Math.round(segment.to))),
            preset: segment.preset,
          }))
          .filter((segment) => segment.to > segment.from)
          .sort((a, b) => a.from - b.from);
        const next = draft.shares.map((item) => (item.id === activeShare.id ? { ...item, segments: clean } : item));
        apply({ ...draft, shares: next });
        render();
      };
      const bar = h('div', { class: 'ts-share-bar' });
      const fills: HTMLElement[] = [];
      for (const segment of activeShare?.segments ?? []) {
        const fill = h('span', {
          class: 'ts-share-fill',
          style: `left:${segment.from}%;width:${segment.to - segment.from}%`,
          title: `${segment.from}%–${segment.to}% · ${presetLabel(segment.preset)}`,
        });
        fills.push(fill);
        bar.append(fill);
      }
      /*
       * 直接拖界限：每条交界线上挂一枚隐形把手，拖动时改「左边那段的 to / 右边那段的 from」，
       * 两段贴在一起、不会出现缝。松手才写回设置并重画，免得拖到一半被重绘打断。
       */
      const segmentsNow = activeShare?.segments ?? [];
      for (let index = 0; index < segmentsNow.length - 1; index += 1) {
        const grab = h('span', {
          class: 'ts-share-grab',
          style: `left:${segmentsNow[index].to}%`,
          title: '拖我改这段的结束位置',
        });
        grab.addEventListener('pointerdown', (event: PointerEvent) => {
          if (event.button !== 0) return;
          event.preventDefault();
          grab.setPointerCapture(event.pointerId);
          const rect = bar.getBoundingClientRect();
          const applyDrag = (clientX: number): void => {
            const pct = Math.max(1, Math.min(99, Math.round(((clientX - rect.left) / Math.max(1, rect.width)) * 100)));
            const left = segmentsNow[index];
            const right = segmentsNow[index + 1];
            left.to = Math.max(left.from + 1, Math.min(pct, right.to - 1));
            right.from = left.to;
            fills[index].style.width = `${left.to - left.from}%`;
            fills[index + 1].style.left = `${left.to}%`;
            fills[index + 1].style.width = `${right.to - right.from}%`;
            grab.style.left = `${left.to}%`;
          };
          const move = (ev: PointerEvent): void => applyDrag(ev.clientX);
          const up = (): void => {
            window.removeEventListener('pointermove', move);
            window.removeEventListener('pointerup', up);
            window.removeEventListener('pointercancel', up);
            writeShare(segmentsNow.map((segment) => ({ ...segment })));
          };
          window.addEventListener('pointermove', move);
          window.addEventListener('pointerup', up);
          window.addEventListener('pointercancel', up);
        });
        bar.append(grab);
      }
      shareBody.append(bar);
      for (const [index, segment] of (activeShare?.segments ?? []).entries()) {
        const fromInput = h('input', { class: 'ts-share-num', type: 'number', min: '0', max: '100', step: '1', value: String(segment.from) }) as HTMLInputElement;
        const toInput = h('input', { class: 'ts-share-num', type: 'number', min: '0', max: '100', step: '1', value: String(segment.to) }) as HTMLInputElement;
        const select = h('select', { class: 'ts-share-select' }) as HTMLSelectElement;
        for (const id of ids) {
          const option = document.createElement('option');
          option.value = id;
          option.textContent = presetLabel(id);
          if (id === segment.preset) option.selected = true;
          select.append(option);
        }
        const commit = (): void => {
          const segments = [...(activeShare?.segments ?? [])];
          segments[index] = { from: Number(fromInput.value), to: Number(toInput.value), preset: select.value };
          writeShare(segments);
        };
        fromInput.onchange = commit;
        toInput.onchange = commit;
        select.onchange = commit;
        const remove = h('button', { class: 'ts-share-x', type: 'button', text: '×', title: '删掉这一段' });
        remove.onclick = () => writeShare((activeShare?.segments ?? []).filter((_, at) => at !== index));
        const edit = h('button', {
          class: `ts-pick-btn${index === shareEditIndex ? ' is-on' : ''}`,
          type: 'button',
          text: '调',
          title: '调这一段用的这套动效的参数与曲线',
        });
        edit.onclick = () => {
          shareEditIndex = index;
          render();
        };
        shareBody.append(h('div', { class: 'ts-share-row' },
          fromInput, h('span', { class: 'ts-share-dash', text: '–' }), toInput,
          h('span', { class: 'ts-share-pct', text: '%' }), select, edit, remove));
      }
      const tools = h('div', { class: 'ts-share-tools' });
      const add = h('button', { class: 'ts-pick-btn', type: 'button', text: '加一段' });
      add.onclick = () => {
        const segments = activeShare?.segments ?? [];
        const last = segments[segments.length - 1];
        const from = last ? Math.min(99, last.to) : 0;
        writeShare([...segments, { from, to: 100, preset: ids[segments.length % ids.length] }]);
      };
      const even = h('button', { class: 'ts-pick-btn', type: 'button', text: '平均分配' });
      even.onclick = () => {
        const count = Math.max(1, activeShare?.segments.length ?? 1);
        const step = 100 / count;
        writeShare((activeShare?.segments ?? []).map((segment, index) => ({
          from: Math.round(index * step),
          to: Math.round((index + 1) * step),
          preset: segment.preset,
        })));
      };
      tools.append(add, even);
      shareBody.append(tools);

      // 存方案 / 切方案：点名字就切过去，× 删掉。
      const nameInput = h('input', { class: 'ts-share-name', type: 'text', placeholder: '方案名字', value: activeShare?.name ?? '' }) as HTMLInputElement;
      const save = h('button', { class: 'ts-pick-btn', type: 'button', text: '存为新方案' });
      save.onclick = () => {
        if (!activeShare) return;
        const name = (nameInput.value || activeShare.name || '我的分配').slice(0, 20);
        const clone: TextBetaShare = { id: `share-${Date.now().toString(36)}`, name, segments: activeShare.segments.map((segment) => ({ ...segment })) };
        apply({ ...draft, shares: [...draft.shares, clone], shareId: clone.id });
        render();
      };
      shareBody.append(h('div', { class: 'ts-share-row' }, nameInput, save));
      const list = h('div', { class: 'ts-picks' });
      for (const share of draft.shares) {
        const chip = h('button', {
          class: `ts-pick-btn${share.id === draft.shareId ? ' is-on' : ''}`,
          type: 'button',
          text: share.name,
          title: `${share.segments.map((segment) => `${segment.from}–${segment.to}% ${presetLabel(segment.preset)}`).join('，')}`,
        });
        chip.onclick = () => {
          apply({ ...draft, assign: 'share', shareId: share.id });
          render();
        };
        list.append(chip);
      }
      for (const share of draft.shares) {
        const del = h('button', {
          class: 'ts-share-x',
          type: 'button',
          text: '×',
          title: `删掉方案「${share.name}」`,
        });
        del.onclick = () => {
          const next = draft.shares.filter((item) => item.id !== share.id);
          apply({ ...draft, shares: next, shareId: draft.shareId === share.id ? (next[0]?.id ?? '') : draft.shareId });
          render();
        };
        list.append(del);
      }
      shareBody.append(list);
      group.append(shareBody);
      group.append(h('div', { class: 'ts-hint', text: '按字在句子里的位置切段：0–34% 用第一套、34–67% 用第二套……点每行右边的「调」，下面的参数与曲线就换成这一段用的那套效果。' }));
    }

    // 手工逐字：点字条上的第 N 字，再给它挑一个预设；「跟随分配」撤销单字指定。
    const glyphs = Array.from(GLYPH_SAMPLE);
    if (editing >= glyphs.length) editing = -1;
    const strip = h('div', { class: 'ts-glyph-strip' });
    glyphs.forEach((ch, index) => {
      const custom = draft.overrides[String(index)];
      const button = h('button', {
        class: `ts-glyph${index === editing ? ' is-on' : ''}${custom ? ' is-set' : ''}`,
        type: 'button',
        text: ch === ' ' ? '␣' : ch,
        title: `每句第 ${index + 1} 字${custom ? `：${presetLabel(custom)}` : ''}`,
      });
      button.onclick = () => {
        editing = index;
        render();
      };
      strip.append(button);
    });
    group.append(h('div', { class: 'ts-row-head' },
      h('span', { class: 'ts-label', text: '按字指定' }),
      h('span', { class: 'ts-value', text: editing < 0 ? '未选字位' : `句内第 ${editing + 1} 字` })));
    group.append(h('div', { class: 'ts-row' }, strip));
    const assigned = Object.entries(draft.overrides)
      .map(([slot, id]) => `第 ${Number(slot) + 1} 字 → ${presetLabel(id)}`)
      .join('，');
    group.append(h('div', {
      class: `ts-hint${assigned ? ' is-warn' : ''}`,
      text: assigned
        ? `这些字位已单独指定，不吃上面的池子、分配和滑杆：${assigned}。想让它回到池子，点「跟随分配」或下面的清空。`
        : '字序按每句内部算：第 3 格 = 每一句的第 3 个字。单字指定优先于上面的分配方式。',
    }));

    // 没点任何字格时不给预设按钮：以前默认停在第一格，点一下就把 overrides['0'] 写脏了。
    if (editing < 0) {
      group.append(h('div', { class: 'ts-hint', text: '先点上面任意一个字格，再给它挑预设。没选字格时不会写入任何指定。' }));
    } else {
      const current = draft.overrides[String(editing)];
      const pickHost = h('div', { class: 'ts-picks' });
      const follow = h('button', {
        class: `ts-pick-btn${current ? '' : ' is-on'}`,
        type: 'button',
        text: '跟随分配',
        title: '取消这一字位的单独指定，回到上面的分配方式',
      });
      follow.onclick = () => {
        const next = { ...draft.overrides };
        delete next[String(editing)];
        apply({ ...draft, overrides: next });
        render();
      };
      pickHost.append(follow);
      // 单字指定只挑入场：出场是另一组，按出场池的分配方式走。
      for (const block of enterGroups) {
        // 只给池子里的动效：单字指定 = 从池子里挑一个给这个字，池子外的选项会被存档清理掉。
        for (const option of block.presets.filter((item) => draft.pool.includes(item.id))) {
        const button = h('button', {
          class: `ts-pick-btn${current === option.id ? ' is-on' : ''}`,
          type: 'button',
          text: option.label,
          title: `${block.family} · ${option.hint}`,
        });
        button.onclick = () => {
          apply({
            ...draft,
            overrides: { ...draft.overrides, [String(editing)]: option.id },
          });
          render();
        };
          pickHost.append(button);
        }
      }
      group.append(h('div', { class: 'ts-row' }, pickHost));
    }
    if (Object.keys(draft.overrides).length > 0) {
      const clear = h('button', { class: 'ts-btn is-quiet', text: `清空逐字指定（${Object.keys(draft.overrides).length} 个字位）` });
      clear.onclick = () => {
        apply({ ...draft, overrides: {} });
        render();
      };
      group.append(h('div', { class: 'ts-row' }, clear));
    }

    use('global');
    group.append(h('div', { class: 'ts-group-title', text: '通用' }));
    for (const [key, label, min, max, step, description] of TEXTBETA_RANGES) {
      const value = h('span', { class: 'ts-value', text: formatRange(key, draft[key]) });
      const input = h('input', {
        class: 'ts-range',
        type: 'range',
        min: String(min),
        max: String(max),
        step: String(step),
        value: String(draft[key]),
        'aria-label': label,
        title: description,
      }) as HTMLInputElement;
      input.oninput = () => {
        const next = Number(input.value);
        apply({ ...draft, [key]: next });
        value.textContent = formatRange(key, next);
      };
      group.append(h('div', { class: 'ts-row' }, h('div', { class: 'ts-row-head' }, h('span', { class: 'ts-label', text: label }), value), input));
    }
    group.append(h('div', { class: 'ts-group-title', text: '开关' }));
    for (const [key, label, onText, offText] of TEXTBETA_SWITCHES) {
      const host = h('div', { class: 'ts-seg', style: 'flex-wrap:wrap' });
      for (const [id, text] of [['on', onText] as const, ['off', offText] as const]) {
        const on = id === 'on';
        const button = h('button', {
          class: `ts-seg-btn${draft[key] === on ? ' is-on' : ''}`,
          type: 'button',
          text: on ? '开' : '关',
          title: text,
        });
        button.onclick = () => {
          host.querySelectorAll('button').forEach((item) => item.classList.toggle('is-on', item === button));
          apply({ ...draft, [key]: on });
        };
        host.append(button);
      }
      group.append(h('div', { class: 'ts-row' }, h('div', { class: 'ts-row-head' }, h('span', { class: 'ts-label', text: label })), host));
    }

    /*
     * 拆句：长句按标点/长度拆成几段。这是「结构」开关不是动效，所以单独一组：
     * 拆出来的每一段在歌词引擎里就是一句，时间轴上自然就是一行图层。
     */
    group.append(h('div', { class: 'ts-group-title', text: '拆句成图层' }));
    const splitPick = h('div', { class: 'ts-picks' });
    const splitButton = h('button', {
      class: `ts-pick-btn${draft.splitEnabled ? ' is-on' : ''}`,
      type: 'button',
      text: '自动拆句',
      title: '长句按标点与长度拆开，每一段各自入场、各自一层',
      'aria-pressed': String(draft.splitEnabled),
    });
    splitButton.onclick = () => {
      apply({ ...draft, splitEnabled: !draft.splitEnabled });
      render();
    };
    splitPick.append(splitButton);
    group.append(h('div', { class: 'ts-row' },
      h('div', { class: 'ts-row-head' }, h('span', { class: 'ts-label', text: '开关' })),
      splitPick));

    const splitValue = h('span', { class: 'ts-value', text: `${draft.splitMax} 字` });
    const splitRange = h('input', {
      class: 'ts-range',
      type: 'range',
      min: '3',
      max: '24',
      step: '1',
      value: String(draft.splitMax),
      'aria-label': '每段最多几个字',
      title: '超过这个字数就找最近的标点断开；没有标点才硬切',
    }) as HTMLInputElement;
    splitRange.oninput = () => {
      const next = Math.round(Number(splitRange.value));
      splitValue.textContent = `${next} 字`;
      apply({ ...draft, splitMax: next });
    };
    splitRange.onchange = () => render();
    group.append(h('div', { class: 'ts-row' },
      h('div', { class: 'ts-row-head' }, h('span', { class: 'ts-label', text: '每段最多' }), splitValue),
      splitRange));
    group.append(h('p', {
      class: 'ts-hint',
      text: '标点优先、超长才硬切；拆出来的每一段在时间轴上都是一行（同一原句共用一个底色、名字前标「段 1/3」）。'
        + '想自己决定在哪切：Alt + 点时间轴那一行的轨道；点在段首上就合回去。',
    }));
    const cutKeys = Object.keys(draft.splitCuts);
    const cutCount = cutKeys.reduce((sum, key) => sum + (draft.splitCuts[key]?.length ?? 0), 0);
    if (cutCount > 0) {
      const clearCuts = h('button', {
        class: 'ts-pick-btn',
        type: 'button',
        text: `清空手动断点（${cutCount} 处）`,
        title: '只删手动切的刀，不影响按字数自动拆出来的段',
      });
      clearCuts.onclick = () => {
        apply({ ...draft, splitCuts: {} });
        render();
      };
      group.append(h('div', { class: 'ts-row' },
        h('div', { class: 'ts-row-head' }, h('span', { class: 'ts-label', text: '手动断点' })),
        h('div', { class: 'ts-picks' }, clearCuts)));
    }

    /*
     * 叠加层：闪烁与模糊都不是池子里的一项 —— 它们叠在任意动效之上，各有自己的钟。
     * 「合集」一键切整套；「选层」想开哪层点哪层，可以多选。
     */
    group.append(h('div', { class: 'ts-group-title', text: '叠加层（叠在任何动效上）' }));

    type LayerId = 'blink' | 'blurIn' | 'blurOut';
    const layerIds: LayerId[] = ['blink', 'blurIn', 'blurOut'];
    const layerState: Record<LayerId, boolean> = {
      blink: draft.blinkEnabled,
      blurIn: draft.enterBlurOn,
      blurOut: draft.exitBlurOn,
    };
    const layerKeys: Record<LayerId, 'blinkEnabled' | 'enterBlurOn' | 'exitBlurOn'> = {
      blink: 'blinkEnabled',
      blurIn: 'enterBlurOn',
      blurOut: 'exitBlurOn',
    };
    const combos: [string, LayerId[]][] = [
      ['全关', []],
      ['只闪', ['blink']],
      ['只虚焦', ['blurIn', 'blurOut']],
      ['闪 + 虚焦', ['blink', 'blurIn', 'blurOut']],
    ];
    const comboRow = h('div', { class: 'ts-seg', style: 'flex-wrap:wrap' });
    for (const [label, ids] of combos) {
      const on = layerIds.every((id) => layerState[id] === ids.includes(id));
      const button = h('button', {
        class: `ts-seg-btn${on ? ' is-on' : ''}`,
        type: 'button',
        text: label,
        title: `一次把叠加层切成「${label}」`,
      });
      button.onclick = () => {
        apply({
          ...draft,
          blinkEnabled: ids.includes('blink'),
          enterBlurOn: ids.includes('blurIn'),
          exitBlurOn: ids.includes('blurOut'),
        });
        render();
      };
      comboRow.append(button);
    }
    group.append(h('div', { class: 'ts-row' }, h('div', { class: 'ts-row-head' }, h('span', { class: 'ts-label', text: '合集' })), comboRow));

    const layerPicks = h('div', { class: 'ts-picks' });
    const layerLabels: [LayerId, string, string][] = [
      ['blink', '闪烁入场', '字出现时按固定节奏闪几次'],
      ['blurIn', '入场模糊', '字从虚焦收到清晰'],
      ['blurOut', '出场模糊', '字离开时虚焦散开'],
    ];
    for (const [id, label, title] of layerLabels) {
      const button = h('button', {
        class: `ts-pick-btn${layerState[id] ? ' is-on' : ''}`,
        type: 'button',
        text: label,
        title,
        'aria-pressed': String(layerState[id]),
      });
      button.onclick = () => {
        apply({ ...draft, [layerKeys[id]]: !layerState[id] });
        render();
      };
      layerPicks.append(button);
    }
    const layerCount = layerIds.filter((id) => layerState[id]).length;
    group.append(h(
      'div',
      { class: 'ts-row' },
      h('div', { class: 'ts-row-head' }, h('span', { class: 'ts-label', text: '选层' }), h('span', { class: 'ts-value', text: `${layerCount} / ${layerIds.length}` })),
      layerPicks,
    ));
    group.append(h('div', {
      class: 'ts-hint',
      text: '点一层加一层，可以同时开；合集是一次改整套。每层只在自己开着时出现参数。',
    }));

    const sliderRow = (
      key: 'blinkTimes' | 'blinkSpanMs' | 'blinkGapRatio' | 'enterBlurPx' | 'enterBlurMs' | 'exitBlurPx' | 'exitBlurMs' | 'splitMax'
        | never,
      label: string,
      min: number,
      max: number,
      step: number,
      hint: string,
      format: (value: number) => string,
    ) => {
      const readout = h('span', { class: 'ts-value', text: format(draft[key]) });
      const input = h('input', {
        class: 'ts-range',
        type: 'range',
        min: String(min),
        max: String(max),
        step: String(step),
        value: String(draft[key]),
        'aria-label': label,
        title: hint,
      }) as HTMLInputElement;
      input.oninput = () => {
        const next = Number(input.value);
        apply({ ...draft, [key]: next });
        readout.textContent = format(next);
      };
      group.append(h('div', { class: 'ts-row' }, h('div', { class: 'ts-row-head' }, h('span', { class: 'ts-label', text: label }), readout), input));
    };

    if (draft.blinkEnabled) {
      sliderRow('blinkTimes', '闪几次', 1, 8, 1, '整段时长里平均分几拍', (value) => `${Math.round(value)} 次`);
      sliderRow('blinkSpanMs', '闪烁时长', 120, 1600, 20, '整段闪烁的总时长：上面那几次在这段时间里过完，之后就常亮', (value) => `${Math.round(value)} ms`);
      sliderRow('blinkGapRatio', '暗比', 0, 3, 0.05, '每一拍里暗段相对亮段的长度，0 = 不留暗段（等于不闪）', (value) => `${value.toFixed(2)} ×`);
      /*
       * 逐字随机：闪不闪、什么时候开始，按字序哈希定死。
       * 同一个字每帧选择一样，不会自己抖；换句才换一份分配。
       */
      const modeSeg = h('div', { class: 'ts-seg', style: 'flex-wrap:wrap' });
      for (const [random, text, title] of [
        [false, '全部字', '整句一起闪，节奏完全同步'],
        [true, '按字随机', '每个字独立决定闪不闪，并各自错开起点'],
      ] as const) {
        const button = h('button', {
          class: `ts-seg-btn${draft.blinkRandom === random ? ' is-on' : ''}`,
          type: 'button',
          text,
          title,
        });
        button.onclick = () => {
          apply({ ...draft, blinkRandom: random });
          render();
        };
        modeSeg.append(button);
      }
      group.append(h('div', { class: 'ts-row' }, h('div', { class: 'ts-row-head' }, h('span', { class: 'ts-label', text: '分配' })), modeSeg));
      if (draft.blinkRandom) {
        const chanceText = h('span', { class: 'ts-value', text: `${Math.round(draft.blinkChance * 100)}%` });
        const chanceInput = h('input', {
          class: 'ts-range',
          type: 'range',
          min: '10',
          max: '100',
          step: '5',
          value: String(Math.round(draft.blinkChance * 100)),
          'aria-label': '参与比例',
          title: '有多少比例的字会闪；剩下的字直接常亮',
        }) as HTMLInputElement;
        chanceInput.oninput = () => {
          const next = Number(chanceInput.value) / 100;
          apply({ ...draft, blinkChance: next });
          chanceText.textContent = `${Math.round(next * 100)}%`;
        };
        group.append(h('div', { class: 'ts-row' }, h('div', { class: 'ts-row-head' }, h('span', { class: 'ts-label', text: '参与比例' }), chanceText), chanceInput));
      }
      group.append(h('div', {
        class: 'ts-hint',
        text: '闪烁是自己的钟：从每个字出现那一刻起算，在「闪烁时长」里把「闪几次」过完，然后常亮；换别的入场动效，闪法不变。',
      }));
    }

    if (draft.enterBlurOn) {
      sliderRow('enterBlurPx', '入场模糊', 0, 24, 0.5, '字刚出现时的虚焦半径，0 = 等于没开这一层', (value) => `${value.toFixed(1)} px`);
      sliderRow('enterBlurMs', '入场收焦', 80, 1200, 20, '从出现起多久收到清晰；比动效本身的入场短就会先清晰再走位', (value) => `${Math.round(value)} ms`);
    }
    if (draft.exitBlurOn) {
      sliderRow('exitBlurPx', '出场模糊', 0, 24, 0.5, '字离开时的虚焦半径，0 = 等于没开这一层', (value) => `${value.toFixed(1)} px`);
      sliderRow('exitBlurMs', '出场发虚', 80, 1200, 20, '换句之后多久虚到最大值', (value) => `${Math.round(value)} ms`);
    }
    if (draft.enterBlurOn || draft.exitBlurOn) {
      group.append(h('div', {
        class: 'ts-hint',
        text: '模糊也是自己的钟：入场收焦、出场发虚各按上面的时长走，不跟所选动效的出入场时长绑定。',
      }));
    }

    group.append(h('div', {
      class: 'ts-hint',
      text: '这一档是文字动效的展厅：只有字，没有画面。改动实时生效，左边预览跟着变，也在自动保存；「入场/出场时长」为 0 时跟随预设。',
    }));

    /* ---- 时间轴：整首逐句，或者这一句逐字 ---- */
    use('timeline');
    {
      const modeSeg = h('div', { class: 'ts-seg' });
      for (const [mode, label, title] of [
        ['line', '本首歌', '歌词一句一行，看整首的出入排布'],
        ['glyph', '预览短句', '按字一行，调每个字自己的延迟与时长'],
      ] as const) {
        const button = h('button', {
          class: timelineMode === mode ? 'ts-seg-btn is-on' : 'ts-seg-btn',
          type: 'button',
          text: label,
          title,
        });
        button.onclick = () => {
          timelineMode = mode;
          render();
        };
        modeSeg.append(button);
      }
      group.append(modeSeg);

      if (timelineMode === 'line') {
        let song: LumiereSongInput | null = null;
        try {
          song = lyricPreviewSong();
        } catch {
          song = null;
        }
        const lines = song?.lines ?? [];
        if (lines.length === 0) {
          group.append(h('div', {
            class: 'ts-hint',
            text: '还没读到歌词。先把歌词页打开（或播一首有逐句时间轴的歌），这里就会出整首的排布。',
          }));
        } else {
          const index = Math.min(Math.max(0, timelineLinePick), lines.length - 1);
          const line = lines[index];
          const next = lines[index + 1];
          const preset = textPresetById(textBetaPresetFor(draft, 0));
          const exitPreset = textPresetById(textBetaExitPresetFor(draft, 0));
          const enterMs = Math.round(draft.enterMs > 0 ? draft.enterMs : preset.enterMs);
          const exitMs = Math.round(draft.exitMs > 0 ? draft.exitMs : exitPreset.exitMs);
          const span = Math.round((next ? next.timeMs : line.timeMs + line.durationMs) - line.timeMs);
          group.append(h('div', { class: 'ts-row-head' },
            h('span', { class: 'ts-label', text: `第 ${index + 1} / ${lines.length} 句` }),
            h('span', { class: 'ts-value', text: clock(line.timeMs) })));
          group.append(h('div', { class: 'ts-line-preview', text: line.text }));
          group.append(h('div', {
            class: 'ts-hint',
            text: `入场 ${preset.label} ${enterMs}ms · 退场 ${exitPreset.label} ${exitMs}ms · 这一句 ${span}ms`,
          }));
          group.append(h('div', {
            class: 'ts-hint',
            text: '左边固定是图层名，右边是时间。粉色空心/实心菱形＝入场起止，深色小菱形＝退场起止；拖动是自由调节，按住 Shift 才吸 10ms 与句首/播放头。= 放大、- 缩小、0 回到整首，Alt 或 Ctrl + 滚轮也能缩（钉在指针那），中键按住可以任意平移。',
          }));
        }
      } else {
      const chars = Array.from(TIMELINE_TEXT);
      const index = Math.min(Math.max(0, timelinePick), chars.length - 1);
      const presetId = textBetaPresetFor(draft, index);
      const preset = textPresetById(presetId);
      const entry = draft.timing[String(index)] ?? { shift: 0, enterMs: 0 };
      const writeTiming = (patch: { shift?: number; enterMs?: number }): void => {
        const next = { shift: entry.shift, enterMs: entry.enterMs, ...patch };
        const timing = { ...draft.timing };
        if (next.shift === 0 && next.enterMs === 0) delete timing[String(index)];
        else timing[String(index)] = next;
        apply({ ...draft, timing });
      };
      group.append(h('div', { class: 'ts-row-head' },
        h('span', { class: 'ts-label', text: `第 ${index + 1} 字 · ${preset.label}` }),
        h('span', { class: 'ts-value', text: chars[index] ?? '' })));
      group.append(h('div', {
        class: 'ts-hint',
        text: `下面的条子就是这一个字：入场 ${Math.round(entry.enterMs || preset.enterMs)}ms、延迟 ${Math.round(entry.shift)}ms。拖动改时间，菱形是关键帧。`,
      }));
      const shiftText = h('span', { class: 'ts-value', text: `${Math.round(entry.shift)} ms` });
      const shiftInput = h('input', {
        class: 'ts-range', type: 'range', min: '-600', max: '1200', step: '10',
        value: String(entry.shift), 'aria-label': '延迟',
      }) as HTMLInputElement;
      shiftInput.oninput = () => { shiftText.textContent = `${Math.round(Number(shiftInput.value))} ms`; };
      shiftInput.onchange = () => { writeTiming({ shift: Number(shiftInput.value) }); render(); };
      group.append(h('div', { class: 'ts-row' }, h('div', { class: 'ts-row-head' },
        h('span', { class: 'ts-label', text: '延迟' }), shiftText), shiftInput));

      const enterText = h('span', { class: 'ts-value', text: entry.enterMs > 0 ? `${Math.round(entry.enterMs)} ms` : '跟随预设' });
      const enterInput = h('input', {
        class: 'ts-range', type: 'range', min: '0', max: '2000', step: '20',
        value: String(entry.enterMs), 'aria-label': '入场时长',
      }) as HTMLInputElement;
      enterInput.oninput = () => {
        const value = Number(enterInput.value);
        enterText.textContent = value > 0 ? `${Math.round(value)} ms` : '跟随预设';
      };
      enterInput.onchange = () => { writeTiming({ enterMs: Number(enterInput.value) }); render(); };
      group.append(h('div', { class: 'ts-row' }, h('div', { class: 'ts-row-head' },
        h('span', { class: 'ts-label', text: '入场时长' }), enterText), enterInput));

      const resetTiming = h('button', { class: 'ts-btn is-quiet', text: '复位这个字' });
      resetTiming.onclick = () => {
        const timing = { ...draft.timing };
        delete timing[String(index)];
        apply({ ...draft, timing });
        render();
      };
      group.append(h('div', { class: 'ts-row', style: 'flex-direction:row;gap:8px' }, resetTiming));
      group.append(h('div', {
        class: 'ts-hint',
        text: '时间轴只改「这一个字」的起始与时长；动效本身的曲线、弹簧、模糊仍然跟着预设走。',
      }));
      }
    }

    if (!(selectedPhase === 'enter' ? curveEnter : selectedPhase === 'exit' ? curveExit : null)?.firstChild) {
      selectedPhase = curveEnter.firstChild ? 'enter' : curveExit.firstChild ? 'exit' : null;
    }
    if (!selectedPhase) rightEls.curve.append(h('div', { class: 'ts-hint', text: '选择下方的入场或出场曲线以编辑参数。' }));
    syncCurveSelection();
    paintPreviewHead?.();
  };
  render();

  /*
   * 预览台：固定 2~8 字的短句循环，速度可调。
   * 它跟正片共用同一套引擎，参数从 draft 每帧现读 —— 拖滑杆能当场看到变化，
   * 不用先保存。速度只作用于这台预览。
   */
  const previewTexts = ['时之', '狭间', '拾光', '文字动效', '出入场演示', '时之狭间的光', '看它落笔'];
  const previewLineMs = 1500;
  const previewSong = (): LumiereSongInput => {
    const lines = previewTexts.map((text, index) => ({
      timeMs: index * previewLineMs,
      durationMs: previewLineMs,
      text,
      translation: '',
      words: [],
    }));
    return {
      trackKey: 'textbeta-preview',
      title: '',
      artist: '',
      album: '',
      durationMs: lines.length * previewLineMs,
      lyricOffsetMs: 0,
      lines,
    };
  };

  const previewStage = h('div', { class: 'ts-preview-stage' });
  const previewCanvas = h('canvas', { class: 'textbeta-preview-canvas' }) as HTMLCanvasElement;
  previewStage.append(previewCanvas);
  const previewCtx = previewCanvas.getContext('2d');

  let viewWidth = 1;
  let viewHeight = 1;
  let pixelRatio = 1;

  const previewEngine = createTextEngine({
    preset: () => textPresetById(previewSoloId || (draft.pool[0] ?? draft.preset)),
    presetFor: (index, count) => textPresetById(
      previewSoloPhase === 'enter' && previewSoloId
        ? previewSoloId
        : textBetaPresetFor(draft, index, count),
    ),
    exitPresetFor: (index) => textPresetById(
      previewSoloPhase === 'exit' && previewSoloId
        ? previewSoloId
        : textBetaExitPresetFor(draft, index),
    ),
    tuneFor: (id) => draft.tuning[id],
    motionScale: () => draft.motionScale,
    curveFor: (id, phase) => draft.curves[id]?.[phase],
    springFor: (id, phase) => draft.springs[id]?.[phase],
    springsEnabled: () => draft.springsEnabled,
    timingFor: (index) => draft.timing[String(index)],
    lineTimingFor: (lineStart) => draft.lineTiming[String(lineStart)],
    // 闪烁入场：和基础动效无关的一段固定节奏，只乘 alpha。
    exitSpread: () => (draft.exitSpreadOn ? draft.exitSpreadMs : 0),
    blurFx: () => draft.enterBlurOn || draft.exitBlurOn
      ? {
        enterPx: draft.enterBlurOn ? draft.enterBlurPx : 0,
        enterMs: draft.enterBlurMs,
        exitPx: draft.exitBlurOn ? draft.exitBlurPx : 0,
        exitMs: draft.exitBlurMs,
      }
      : null,
    blink: () => draft.blinkEnabled
      ? { times: draft.blinkTimes, spanMs: draft.blinkSpanMs, gapRatio: draft.blinkGapRatio, random: draft.blinkRandom, chance: draft.blinkChance }
      : null,
    layout: () => ({
      /*
       * 预览台是个矮宽的窗口（~940×290），引擎按短边算字号会小而看不清。
       * 这里按「满屏约 900 高」折回去，预览里的字看起来就和正片一个比例。
       */
      sizeScale: draft.sizeScale * Math.min(3.2, Math.max(1, 900 / Math.max(1, viewHeight))),
      letterSpacing: draft.letterSpacing,
      showTranslation: false,
      enterMs: draft.enterMs,
      exitMs: draft.exitMs,
      softFocus: draft.softFocus,
    }),
    viewport: () => ({ width: viewWidth, height: viewHeight }),
    reducedMotion: () => false,
  });
  previewEngine.setSong(splitSong(previewSong(), splitOptionsOf(draft)));

  const previewTotal = previewTexts.length * previewLineMs;
  let previewClock = 0;
  let demoPlaying=true;
  const demoSeek=h('input',{class:'ts-range',type:'range',min:0,max:previewTotal-1,step:1,'aria-label':'预览进度'});
  const demoPause=h('button',{class:'ts-btn',type:'button',text:'暂停预览'});
  const demoRestart=h('button',{class:'ts-btn is-quiet',type:'button',text:'重播'});
  const demoPosition=h('span',{class:'ts-value'});
  const demoBar=h('div',{class:'world-transport'},demoPause,demoRestart,demoSeek,demoPosition);
  demoSeek.oninput=()=>{previewClock=demoSeek.valueAsNumber};
  demoPause.onclick=()=>{demoPlaying=!demoPlaying;demoPause.textContent=demoPlaying?'暂停预览':'继续预览'};
  demoRestart.onclick=()=>{previewClock=0;demoPlaying=true;demoPause.textContent='暂停预览'};

  let previewLast = performance.now();
  /*
   * 跟随播放时也别直接用播放器报的位置：它 100ms 才更新一次，直接喂给引擎
   * 同样会一顿一顿。这里和正片用同一套「缓慢追偏移」的办法，播放时不倒退。
   */
  let liveClockMs = 0;
  let liveClockDrift = 0;
  let liveClockOn = false;
  const liveClock = (step: number): number => {
    const state = playerState();
    const reported = previewPositionMs();
    if (!state.playing) {
      liveClockMs = reported;
      liveClockDrift = 0;
      liveClockOn = false;
      return reported;
    }
    if (!liveClockOn || Math.abs(reported - liveClockMs) > 400) {
      liveClockMs = reported;
      liveClockDrift = 0;
    } else {
      liveClockMs += step;
      liveClockDrift += Math.max(-6, Math.min(6, reported - liveClockMs));
    }
    liveClockOn = true;
    return Math.max(0, liveClockMs + liveClockDrift);
  };
  let previewRaf = 0;
  /** 这一帧的播放位置（毫秒）：时间轴跟随直接读它，避免再问一次播放器。 */
  let lastPlaybackMs = 0;
  let liveTrackId = '';
  let livePlaying = false;
  const unsubscribePlayer = onPlayer((state) => {
    liveTrackId = state.track ? `${state.track.source}:${state.track.id}` : '';
    livePlaying = state.playing;
  });
  let demoLoaded = true;
  let timelineTrackId = liveTrackId;
  let timelineSong = splitSong(lyricPreviewSong(), splitOptionsOf(draft));
  let engineSong: LumiereSongInput | null = null;

  const resizePreview = (): void => {
    const rect = previewCanvas.getBoundingClientRect();
    pixelRatio = Math.min(1.5, window.devicePixelRatio || 1);
    viewWidth = Math.max(1, Math.round(rect.width));
    viewHeight = Math.max(1, Math.round(rect.height));
    previewCanvas.width = Math.max(1, Math.round(viewWidth * pixelRatio));
    previewCanvas.height = Math.max(1, Math.round(viewHeight * pixelRatio));
    previewEngine.invalidate();
  };

  let previewPainted = -Infinity;
  const drawPreview = (now: number): void => {
    previewRaf = requestAnimationFrame(drawPreview);
    if (now - previewPainted < 1000 / 60 - 1) return;
    previewPainted = now;
    const input = lyricPreviewSong();
    const song = input?.trackKey === liveTrackId ? splitSong(input, splitOptionsOf(draft)) : null;
    const changedTrack = timelineTrackId !== liveTrackId;
    if (changedTrack || timelineSong !== song) {
      timelineSong = song;
      timelineTrackId = liveTrackId;
      if (changedTrack) {
        panCleanup?.();
        timelineLinePick = 0;
        timelineScrollFor = -1;
        expandedLines.clear();
        selectedKeys.clear();
        timelinePanMs = null;
        timelineZoom = 1;
        zoomFocus = null;
      }
      if (timelineMode === 'line') {
        paintLineTimeline();
        render();
      }
    }
    const step = Math.min(120, Math.max(0, now - previewLast));
    previewLast = now;
    // 每帧读 draft.previewRate：拖动速度滑杆时立刻生效，不重建预览。
    if(demoPlaying)previewClock=(previewClock+step*draft.previewRate)%previewTotal;
    if(!draft.previewLive){
      demoSeek.value=String(previewClock);
      const label=fmtTime(previewClock)+' / '+fmtTime(previewTotal);
      if(demoPosition.textContent!==label)demoPosition.textContent=label;
    }
    const playbackMs = draft.previewLive ? liveClock(step) : previewClock;
    lastPlaybackMs = playbackMs;
    if (stageView === 'timeline' && timelineMode === 'line') {
      if (draft.timelineFollow && draft.previewLive && livePlaying && !panActive) {
        timelineHooks.followTo?.(playbackMs);
      }
      if (timelineHooks.playEl && timelineHooks.toRatio) {
        const ratio = Math.max(0, Math.min(1, timelineHooks.toRatio(playbackMs)));
        timelineHooks.playEl.style.left = `${ratio * 100}%`;
        timelineHooks.playEl.style.opacity = ratio <= 0 || ratio >= 1 ? '0.18' : '0.5';
      }
    }
    if (timelineHooks.playhead && timelineHooks.x) {
      // 时间轴显示的是「一句」的长度，播放头在句内循环。
      const at = timelineHooks.x(previewClock % previewLineMs);
      timelineHooks.playhead.setAttribute('x1', String(at));
      timelineHooks.playhead.setAttribute('x2', String(at));
    }
    let output;
    if (draft.previewLive) {
      if (song) {
        if (song !== engineSong || demoLoaded) previewEngine.setSong(song);
        engineSong = song;
        demoLoaded = false;
        let at = playbackMs;
        /*
         * 暂停时如果还没唱到第一句，position 是 0，引擎会认为「还没到这一行」而什么都不画 ——
         * 预览就空着，看着像坏了。这里钉在第一句稍后一点，让它静态显示着。
         */
        const first = song.lines[0]?.timeMs ?? 0;
        if (!livePlaying && at < first) at = first + 260;
        output = previewEngine.sample(now, at);
      } else {
        // 歌词页没开（或还没拿到歌词）时回落到短句循环，至少能看到动的字。
        if (!demoLoaded) {
          demoLoaded = true;
          previewEngine.setSong(splitSong(previewSong(), splitOptionsOf(draft)));
        }
        output = previewEngine.sample(now, previewClock);
      }
    } else {
      if (!demoLoaded) {
        demoLoaded = true;
        engineSong = null;
        previewClock = 0;
        previewEngine.setSong(splitSong(previewSong(), splitOptionsOf(draft)));
      }
      output = previewEngine.sample(now, previewClock);
    }
    if (previewCtx) {
      if (output) {
        paintFrame(previewCtx, output, pixelRatio);
      } else {
        previewCtx.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
        previewCtx.clearRect(0, 0, viewWidth, viewHeight);
      }
    }
  };

  /*
   * AE 那种时间轴：横轴是这一句的毫秒数，一行一个字。
   * 实心条 = 入场（左端是它开口的时刻，右端是走到位），浅条 = 退场（贴在本句末尾）；
   * 两端的菱形就是关键帧，拖条身改延迟，拖右端改时长。
   */
  const TIMELINE_W = 1000;
  const TL_PAD_L = 46;
  const TL_PAD_R = 16;
  const TL_TOP = 22;
  const TL_ROW = 34;
  const paintGlyphTimeline = (): void => {
    const chars = Array.from(TIMELINE_TEXT);
    const charsCount = chars.length;
    const height = TL_TOP + charsCount * TL_ROW + 10;
    const plotW = TIMELINE_W - TL_PAD_L - TL_PAD_R;
    const xOf = (ms: number): number => TL_PAD_L + (Math.max(0, Math.min(previewLineMs, ms)) / previewLineMs) * plotW;
    timelineHooks.x = xOf;

    const svg = svgNode('svg', {
      class: 'anim-tl-svg',
      viewBox: `0 0 ${TIMELINE_W} ${height}`,
      preserveAspectRatio: 'none',
      role: 'img',
      'aria-label': '逐字时间轴',
    });

    // 每 300ms 一条竖线，5 格刚好一句。
    for (let t = 0; t <= previewLineMs; t += 300) {
      svg.append(svgNode('line', {
        class: t === 0 || t === previewLineMs ? 'anim-tl-axis' : 'anim-tl-grid',
        x1: xOf(t), x2: xOf(t), y1: TL_TOP - 10, y2: height - 10,
      }));
    }

    const dragging = { kind: '' as '' | 'shift' | 'enter', index: -1, x0: 0, base: 0, bar: null as SVGRectElement | null, handle: null as SVGRectElement | null };
    let latestShift = 0;
    let latestEnter = 0;

    for (let i = 0; i < charsCount; i++) {
      const top = TL_TOP + i * TL_ROW;
      const preset = textPresetById(textBetaPresetFor(draft, i));
      const exitPreset = textPresetById(textBetaExitPresetFor(draft, i));
      const entry = draft.timing[String(i)] ?? { shift: 0, enterMs: 0 };
      const enterMs = Math.max(80, entry.enterMs > 0 ? entry.enterMs : draft.enterMs > 0 ? draft.enterMs : preset.enterMs);
      const exitMs = Math.max(80, draft.exitMs > 0 ? draft.exitMs : exitPreset.exitMs);
      // 预览歌单里每个字的演唱起点是按字数均分的，时间轴用同一套算法，才能对上预览。
      const start = (i / charsCount) * previewLineMs;

      // 行底：选中行有底色，其余只画一条分隔线。
      svg.append(svgNode('rect', {
        class: i === timelinePick ? 'anim-tl-row is-on' : 'anim-tl-row',
        x: 2, y: top - TL_ROW / 2 + 2, width: TIMELINE_W - 4, height: TL_ROW - 4, rx: 5,
      }));
      svg.append(svgNode('line', {
        class: 'anim-tl-sep', x1: 10, x2: TIMELINE_W - 10, y1: top + TL_ROW / 2, y2: top + TL_ROW / 2,
      }));

      const barY = top - 9;
      const barH = 12;
      const barX = xOf(start + entry.shift);
      const barW = Math.max(6, xOf(start + entry.shift + enterMs) - barX);
      const bar = svgNode('rect', {
        class: i === timelinePick ? 'anim-tl-bar is-on' : 'anim-tl-bar',
        x: barX, y: barY, width: barW, height: barH, rx: 4,
      });
      bar.style.cursor = 'grab';
      svg.append(bar);

      // 入场条两端的关键帧（菱形）。左端 = 开口时刻，右端 = 走到位。
      const kf = (x: number, kind: string): void => {
        svg.append(svgNode('rect', {
          class: kind,
          x: x - 5, y: barY + barH / 2 - 5, width: 10, height: 10,
          transform: `rotate(45 ${x} ${barY + barH / 2})`,
        }));
      };
      kf(barX, 'anim-tl-key');
      kf(barX + barW, 'anim-tl-key is-out');

      // 右端把手：拖它就是改这一个字的入场时长。
      const handle = svgNode('rect', {
        class: 'anim-tl-handle', x: barX + barW - 7, y: barY - 3, width: 14, height: barH + 6, rx: 3,
      });
      handle.style.cursor = 'ew-resize';
      svg.append(handle);

      // 退场条贴在本句末尾：从「末尾 − 退场时长」到末尾。
      const exitX = xOf(previewLineMs - exitMs);
      const exitBar = svgNode('rect', {
        class: 'anim-tl-exit-bar', x: exitX, y: barY + 2, width: Math.max(4, xOf(previewLineMs) - exitX), height: barH - 4, rx: 3,
      });
      svg.append(exitBar);

      const begin = (kind: 'shift' | 'enter') => (event: PointerEvent): void => {
        event.stopPropagation();
        event.preventDefault();
        timelinePick = i;
        dragging.kind = kind;
        dragging.index = i;
        dragging.x0 = event.clientX;
        dragging.base = kind === 'shift' ? entry.shift : enterMs;
        dragging.bar = bar;
        dragging.handle = handle;
        bar.classList.add('is-drag');
        (event.currentTarget as Element).setPointerCapture?.(event.pointerId);
        svg.setPointerCapture?.(event.pointerId);
      };
      bar.addEventListener('pointerdown', begin('shift'));
      handle.addEventListener('pointerdown', begin('enter'));

    }
    /*
     * 拖拽只在 svg 上挂一次：挂在每一行上会重复提交，一次拖动写好几次存档。
     */
    const startOf = (index: number): number => (index / charsCount) * previewLineMs;
    svg.addEventListener('pointermove', (event: PointerEvent) => {
      if (!dragging.kind) return;
      const rect = svg.getBoundingClientRect();
      const dms = ((event.clientX - dragging.x0) / rect.width) * (TIMELINE_W / plotW) * previewLineMs;
      if (dragging.kind === 'shift') {
        const shift = Math.round(Math.max(-600, Math.min(1200, dragging.base + dms)));
        dragging.bar?.setAttribute('x', String(xOf(startOf(dragging.index) + shift)));
        latestShift = shift;
      } else {
        const ms = Math.round(Math.max(0, Math.min(2000, dragging.base + dms)));
        dragging.bar?.setAttribute('width', String(Math.max(6, xOf(ms) - xOf(0))));
        latestEnter = ms;
      }
    });
    svg.addEventListener('pointerup', () => {
      if (!dragging.kind) return;
      const index = dragging.index;
      const timing = { ...draft.timing };
      const current = timing[String(index)] ?? { shift: 0, enterMs: 0 };
      const next = dragging.kind === 'shift'
        ? { shift: latestShift, enterMs: current.enterMs }
        : { shift: current.shift, enterMs: latestEnter };
      // 滑回 0 就等于「跟随预设」，不落存档。
      if (next.shift === 0 && next.enterMs === 0) delete timing[String(index)];
      else timing[String(index)] = next;
      dragging.kind = '';
      apply({ ...draft, timing });
      render();
    });

    const playhead = svgNode('line', {
      class: 'anim-tl-playhead', x1: xOf(0), x2: xOf(0), y1: TL_TOP - 12, y2: height - 8,
    });
    svg.append(playhead);
    timelineHooks.playhead = playhead;

    timelineHost.replaceChildren(svg);
  };

  /*
   * 逐句时间轴：一行就是歌词里的一句（AE 的图层），
   * 深块＝这一句的入场，浅块＝它的退场，两端的菱形是关键帧；
   * 播放头跟着真实播放位置走，点一行就能在右边看到这一句。
   */
  let refreshLineViewport: (() => void) | null = null;
  const paintLineTimeline = (): void => {
    refreshLineViewport = null;
    timelineHooks.followTo = null;
    let lines: LumiereSongInput['lines'] = [];
    let totalMs = 0;
    try {
      const song = splitSong(lyricPreviewSong(), splitOptionsOf(draft));
      if (song && song.lines.length > 0) {
        lines = song.lines;
        totalMs = Math.max(song.durationMs, ...lines.map((line) => line.timeMs + line.durationMs));
      }
    } catch {
      lines = [];
    }
    if (lines.length === 0) {
      timelineHooks.playEl = null;
      timelineHooks.totalMs = 0;
      timelineHooks.lineTimes = [];
      timelineHooks.scrollEl = null;
      timelineHooks.spanMs = 0;
      timelineHooks.toRatio = null;
      timelineHost.replaceChildren(h('div', {
        class: 'ts-hint',
        text: '还没读到歌词：先在播放页把歌词打开，或者播一首有逐句时间轴的歌，这里就会出现整首的排版。',
      }));
      return;
    }
    totalMs = Math.max(1, totalMs);

    /*
     * 选择跟着歌走：换了歌（或歌词重新载入、拆句规则变了导致句表变了）就把选中
     * 关键帧、展开的句子、曲线图焦点一并清掉，否则会拿上一首的句子索引去点新歌。
     */
    const track = playerState().track;
    const songKey = `${track?.id ?? ''}|${track?.title ?? ''}|${lines.length}|${lines[0]?.timeMs ?? -1}|${totalMs}`;
    if (songKey !== selectedKeysSong) {
      selectedKeysSong = songKey;
      if (selectedKeys.size > 0) {
        selectedKeys.clear();
        graphEntries.length = 0;
        graphFocus = '';
        expandedLines.clear();
        timelineLinePick = Math.min(timelineLinePick, lines.length - 1);
      }
    }
    timelineHooks.totalMs = totalMs;
    timelineLinePick = Math.min(Math.max(0, timelineLinePick), lines.length - 1);

    /*
     * 可视窗：缩放后只显示整首的一段，锚点是当前选中的那句，
     * 所以按 = / - 放大缩小时，视线不会跳到别处去。
     */
    // 刻度轨：左边留出「图层名」那一条固定列，时间刻度和行里的轨道对齐。
    const ruler = h('div', { class: 'anim-tl-ruler' },
      h('div', { class: 'anim-tl-ruler-name', text: '图层' }),
      h('div', { class: 'anim-tl-ruler-track' }));
    const trackOfRuler = ruler.lastElementChild as HTMLElement;
    const markers: { at: number; dot: HTMLElement }[] = [];
    /* 每行的纵向起点：展开后子行会变高，跟随播放要靠它把当前句滚到眼前。 */
    const rowTops: number[] = [];
    let cursorY = 0;
    let viewStart = 0;
    let viewSpan = 1;
    const toRatio = (ms: number): number => (ms - viewStart) / viewSpan;
    const tickNodes = new Map<number, HTMLElement>();
    const markerRows: { bottom: number; end: number }[] = [];
    const paintMarkers = (first: number, end: number): void => {
      for (let i = first; i < end; i++) {
        const { at, dot } = markers[i];
        const ratio = toRatio(at);
        const hidden = ratio < -0.01 || ratio > 1.01;
        if (dot.hidden !== hidden) dot.hidden = hidden;
        if (!hidden) dot.style.left = `${ratio * 100}%`;
      }
    };
    const paintWindow = (first: number, end: number): void => {
      timelineZoom = Math.min(timelineZoom, Math.max(1, totalMs / TIMELINE_MIN_SPAN_MS));
      viewSpan = totalMs / timelineZoom;
      const anchor = lines[timelineLinePick];
      const anchorMs = anchor.timeMs + Math.max(0, anchor.durationMs) / 2;
      const centered = anchorMs - viewSpan / 2;
      const initialStart = Math.max(0, Math.min(totalMs - viewSpan, centered));
      // 缩放钉住鼠标：让指针下的那一秒留在原来的横向位置，而不是从整首重头排。
      const focused = zoomFocus ? zoomFocus.ms - zoomFocus.ratio * viewSpan : null;
      zoomFocus = null;
      const requestedStart = focused ?? (timelinePanMs === null ? initialStart : centered - timelinePanMs);
      // 允许首尾拖到视口中间，整首铺满时仍然有平移空间。
      viewStart = Math.max(-viewSpan / 2, Math.min(totalMs - viewSpan / 2, requestedStart));
      if (focused !== null || timelinePanMs !== null) timelinePanMs = centered - viewStart;
      timelineHooks.spanMs = viewSpan;
      timelineHooks.viewStartMs = viewStart;
      timelineHooks.toRatio = toRatio;
  
      // 刻度：可视窗里落 4~8 格，缩放越小格子越大。
      const steps = [10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 15000, 30000, 60000, 120000, 300000];
      const step = steps.find((value) => viewSpan / value <= 8) ?? 300000;
      const activeTicks = new Set<number>();
      for (let t = Math.floor(viewStart / step) * step; t <= viewStart + viewSpan; t += step) {
        if (t < 0 || t > totalMs) continue;
        const ratio = toRatio(t);
        if (ratio < -0.001 || ratio > 1.001) continue;
        activeTicks.add(t);
        let tick = tickNodes.get(t);
        if (!tick) {
          tick = h('div', { class: 'anim-tl-tick' }, h('span'));
          tickNodes.set(t, tick);
          trackOfRuler.append(tick);
        }
        tick.style.left = `${ratio * 100}%`;
        const label = step < 1000
          ? `${clock(t - t % 1000)}.${String(t % 1000).padStart(3, '0')}`
          : clock(t);
        if (tick.firstElementChild!.textContent !== label) tick.firstElementChild!.textContent = label;
      }
      for (const [time, tick] of tickNodes) {
        if (!activeTicks.has(time)) {
          tick.remove();
          tickNodes.delete(time);
        }
      }
      paintMarkers(first, end);
    };

    refreshLineViewport = () => paintWindow(0, markers.length);

    /*
     * AE 的拖播放：在刻度轨上按下左键就能拖，播放头跟手，声音跟着 seek 走。
     * 只在刻度这一条上生效，点到行里仍然是选句。
     */
    trackOfRuler.addEventListener('pointerdown', (event) => {
      if (event.button !== 0) return;
      event.preventDefault();
      trackOfRuler.setPointerCapture(event.pointerId);
      const rect = trackOfRuler.getBoundingClientRect();
      const seekTo = (clientX: number): void => {
        const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
        const ms = Math.max(0, Math.min(totalMs, Math.round(viewStart + ratio * viewSpan)));
        seek(ms);
        if (timelineHooks.playEl) timelineHooks.playEl.style.left = `${toRatio(ms) * 100}%`;
      };
      seekTo(event.clientX);
      const move = (moveEvent: PointerEvent): void => seekTo(moveEvent.clientX);
      const up = (): void => {
        trackOfRuler.removeEventListener('pointermove', move);
        trackOfRuler.removeEventListener('pointerup', up);
        trackOfRuler.removeEventListener('pointercancel', up);
      };
      trackOfRuler.addEventListener('pointermove', move);
      trackOfRuler.addEventListener('pointerup', up);
      trackOfRuler.addEventListener('pointercancel', up);
    });

    // 只有「换了一句」才重新把列表滚过去；平移时不打断用户自己拨的位置。
    /*
     * 只有「真的换了一句」才允许自动滚过去；缩放、展开、拖播放这些
     * 重画一律原地不动，否则 Alt + 滚轮会把列表甩回顶上。
     */
    const pickChanged = timelineScrollFor !== timelineLinePick;
    const keepScroll = panActive || !pickChanged
      ? (timelineHooks.scrollEl?.scrollTop ?? 0)
      : null;

    const rows = h('div', { class: 'anim-tl-rows' });
    type LineKeyKind = 'shift' | 'enter' | 'exit' | 'exitLen';
    type LineTune = { shift: number; enterMs: number; exitShift: number; exitMs: number };
    // 这一帧里所有可拖菱形的索引：框选用矩形扫它，整组拖动用它换算位置。
    const dotIndex = new Map<string, {
      el: HTMLElement;
      at: number;
      line: number;
      glyph: number;
      kind: LineKeyKind;
      isLine: boolean;
    }>();
    // 默认自由拖动，只夹范围（吸附改成按住 Shift 才做，见下面的 move）。
    const clampMs = (value: number, min: number, max: number): number =>
      Math.round(Math.max(min, Math.min(max, value)));
    const targetLabel = (kind: LineKeyKind): string =>
      kind === 'shift' ? '整句入场起点'
        : kind === 'enter' ? '整句入场结束'
          : kind === 'exit' ? '整句退场起点' : '整句退场结束';
    /*
     * 整句的「有效入场/退场时长」：逐字 override 之外还有整句、全局、预设三层，
     * 时间轴和引擎要用同一套优先级算，否则拖出来的位置和播放对不上。
     */
    const lineEnterEff = (index: number, tune: LineTune): number =>
      Math.max(80, tune.enterMs > 0 ? tune.enterMs
        : draft.enterMs > 0 ? draft.enterMs : textPresetById(textBetaPresetFor(draft, index)).enterMs);
    const lineExitEff = (index: number, tune: LineTune): number =>
      Math.max(80, tune.exitMs > 0 ? tune.exitMs
        : draft.exitMs > 0 ? draft.exitMs : textPresetById(textBetaExitPresetFor(draft, index)).exitMs);
    /*
     * AE 的图层是「后来的在上、第一层在底」：这里反过来排，
     * 第一句压在最下面，越往后越往上，播放时视线跟着往上走。
     * 左边是固定的图层名（不随时间挪），右边才是时间与关键帧。
     */
    /*
     * 点某一行只是「换选中的那一句」，不该把视图搬走。
     * 横向：把当前视窗钉住（timelinePanMs 反解成「当前起点」需要的偏移）；
     * 纵向：告诉重画「已经滚到位了」，keepScroll 会原样放回 scrollTop。
     */
    const pickLine = (index: number): void => {
      const span = timelineHooks.spanMs;
      const target = lines[index];
      const center = target.timeMs + Math.max(0, target.durationMs) / 2;
      if (span > 0) timelinePanMs = center - span / 2 - timelineHooks.viewStartMs;
      timelineScrollFor = index;
      timelineLinePick = index;
      paintLineTimeline();
      render();
    };

    /*
     * 图层名编辑：一个 input 顶替原来的文字，上下键提交后跳到相邻行继续改。
     * 行是倒序渲染的（首字在下面），所以视觉上的「上一行」是 index + 1。
     */
    const nameSlots = new Map<number, { el: HTMLElement; key: string; fallback: string; custom: string }>();
    const startRename = (index: number): void => {
      const slot = nameSlots.get(index);
      if (!slot || !slot.el.isConnected) return;
      const input = h('input', {
        class: 'anim-tl-rename',
        value: slot.custom || slot.fallback,
        'aria-label': '图层名',
      }) as HTMLInputElement;
      slot.el.replaceWith(input);
      input.focus();
      input.select();
      let done = false;
      const commit = (save: boolean, next?: number): void => {
        if (done) return;
        done = true;
        const value = input.value.replace(/\s+/g, ' ').trim();
        if (save) {
          const map = { ...draft.splitNames };
          if (value && value !== slot.fallback) map[slot.key] = value.slice(0, 24);
          else delete map[slot.key];
          apply({ ...draft, splitNames: map });
        }
        paintLineTimeline();
        if (next !== undefined && next >= 0 && next < lines.length) startRename(next);
      };
      input.onblur = () => commit(true);
      input.onkeydown = (ev) => {
        ev.stopPropagation();
        if (ev.key === 'Enter') {
          ev.preventDefault();
          commit(true);
        } else if (ev.key === 'Escape') {
          ev.preventDefault();
          commit(false);
        } else if (ev.key === 'ArrowUp') {
          ev.preventDefault();
          commit(true, index + 1);
        } else if (ev.key === 'ArrowDown') {
          ev.preventDefault();
          commit(true, index - 1);
        }
      };
      input.onclick = (ev) => ev.stopPropagation();
      input.ondblclick = (ev) => ev.stopPropagation();
    };
    /*
     * 断点手柄：Alt 点出来的一刀画成一根小竖标，可以拖着它在字与字之间挪；
     * 拖到最左（第 0 个字母前）就是删掉这一刀。拖动按「原句所有字边界」吸附，
     * 所以落点一定正好切在一个字前面，不会切出半个字。
     */
    const beginCutDrag = (
      event: PointerEvent,
      line: LumiereSongInput['lines'][number],
      trackEl: HTMLElement,
    ): void => {
      if (event.button !== 0) return;
      const origin = line.segOriginMs;
      if (origin === undefined) return;
      event.preventDefault();
      event.stopPropagation();
      const slots: Array<{ index: number; at: number }> = [];
      for (const item of lines) {
        if (item.segOriginMs !== origin) continue;
        const starts = lineGlyphStarts(item);
        for (let gi = 0; gi < starts.length; gi += 1) {
          slots.push({ index: (item.segFrom ?? 0) + gi, at: starts[gi] ?? item.timeMs });
        }
      }
      if (slots.length === 0) return;
      slots.sort((a, b) => a.index - b.index);
      const rect = trackEl.getBoundingClientRect();
      const key = String(origin);
      const judge = line.segFrom ?? 0;
      let last = judge;
      const tip = h('div', { class: 'anim-tl-tip', text: `断点 第 ${judge} 字` });
      document.body.append(tip);
      const write = (index: number): void => {
        if (index === last) return;
        const base = (draft.splitCuts[key] ?? []).filter((value) => value !== last);
        const next = index > 0 ? Array.from(new Set([...base, index])).sort((a, b) => a - b) : base;
        last = index;
        apply({ ...draft, splitCuts: { ...draft.splitCuts, [key]: next } });
        paintLineTimeline();
      };
      let raf = 0;
      let pending = -1;
      const flush = (): void => {
        raf = 0;
        if (pending >= 0) write(pending);
        pending = -1;
      };
      const move = (ev: PointerEvent): void => {
        const ms = timelineHooks.viewStartMs
          + ((ev.clientX - rect.left) / Math.max(1, rect.width)) * (timelineHooks.spanMs || 1);
        let best = slots[0];
        let delta = Infinity;
        for (const slot of slots) {
          const gap = Math.abs(slot.at - ms);
          if (gap < delta) {
            delta = gap;
            best = slot;
          }
        }
        pending = best.index;
        tip.textContent = best.index > 0 ? `断点 第 ${best.index} 字` : '拖到这里＝删掉断点';
        tip.style.left = `${ev.clientX + 14}px`;
        tip.style.top = `${ev.clientY - 28}px`;
        if (!raf) raf = requestAnimationFrame(flush);
      };
      const up = (): void => {
        if (raf) cancelAnimationFrame(raf);
        flush();
        tip.remove();
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
        window.removeEventListener('pointercancel', up);
        paintLineTimeline();
      };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
      window.addEventListener('pointercancel', up);
    };
    for (let i = lines.length - 1; i >= 0; i--) {
      const line = lines[i];
      const next = lines[i + 1];
      const lineEnd = next ? next.timeMs : line.timeMs + line.durationMs;
      // 每句用的预设可能不同（按字分配），关键帧按这一句自己的预设算。
      // 主行这四个菱形也是关键帧：整句的偏移 / 入场时长 / 退场起点 / 退场时长。
      /*
       * 退场起点是「下一句开口」那一刻（引擎里 exitAnchorMs = lines[index].timeMs），
       * 不是本句结尾前 exitMs。所以这一句会一直留到下一句开始，再走自己的退场。
       */
      const exitBase = next ? next.timeMs : lineEnd;
      // 开了逐字随机退场时，这一句的退场其实是一条「窗口」：
      // 最早的字在锚点走，最晚的字晚 spread 毫秒，所以右端要把这段算进去。
      /*
       * 拆句出来的段：同一原句的几段用同一种底色（按原句时间隔一段换一档），
       * 名字前带「段 1/3」，这样对稿时一眼能看出哪几行原本是一句。
       */
      const seg = line.segTotal && line.segTotal > 1;
      const tint = seg ? ((line.segOriginMs ?? 0) / 1000) % 2 < 1 ? 'is-seg-a' : 'is-seg-b' : '';
      const rowClass = `anim-tl-line${i === timelineLinePick ? ' is-on' : ''}${seg ? ` is-seg ${tint}` : ''}`;
      const row = h('div', { class: rowClass });
      row.title = seg
        ? `${clock(line.timeMs)} ${line.text}｜原句第 ${(line.segIndex ?? 0) + 1}/${line.segTotal} 段（Alt + 点轨道可加/删断点）`
        : `${clock(line.timeMs)} ${line.text}${draft.splitEnabled ? '（Alt + 点轨道可在这里切一句）' : ''}`;

      const open = expandedLines.has(i);
      const caret = h('span', {
        class: open ? 'anim-tl-caret is-open' : 'anim-tl-caret',
        text: open ? '▾' : '▸',
        title: open ? '收起这一句的逐字关键帧' : '展开这一句的逐字关键帧',
      });
      caret.onclick = (event) => {
        event.stopPropagation();
        if (expandedLines.has(i)) expandedLines.delete(i);
        else expandedLines.add(i);
        // 展开只在该句下面插行：先记下当前滚动位置，重画后原样放回，
        // 不然正在播放时自动跟随会把视图拽到别的句子去。
        const top = timelineHooks.scrollEl?.scrollTop ?? 0;
        paintLineTimeline();
        if (timelineHooks.scrollEl) timelineHooks.scrollEl.scrollTop = top;
      };
      /*
       * 图层名：双击任何一行都能改名（对稿用），输入时上下键直接换到相邻行，
       * 回车/失焦保存、Esc 放弃。名字存在 splitNames：段名键是「原句:段首」，
       * 整行改名键是「line:原句时间」，重新拆句、调长度都不会丢。
       */
      const nameKey = seg ? `${line.segOriginMs}:${line.segFrom ?? 0}` : `line:${line.timeMs}`;
      const fallback = line.text.trim().replace(/\s+/g, ' ') || '(空)';
      const customName = draft.splitNames[nameKey] ?? '';
      const name = h('div', { class: 'anim-tl-name' }, caret);
      if (seg) name.append(h('span', { class: 'anim-tl-seg', text: `${(line.segIndex ?? 0) + 1}/${line.segTotal}` }));
      const nameText = h('span', { class: 'anim-tl-name-text', text: customName || fallback });
      nameText.title = '双击改名：上下键换行、回车保存、Esc 放弃';
      nameText.ondblclick = (event) => {
        event.stopPropagation();
        startRename(i);
      };
      name.append(nameText);
      nameSlots.set(i, { el: nameText, key: nameKey, fallback, custom: customName });
      const track = h('div', { class: 'anim-tl-track' });
      // 段首那一刀画成可拖的手柄：拖到最左＝删掉；双击也删。
      if (seg && draft.splitEnabled && line.segOriginMs !== undefined && (line.segFrom ?? 0) > 0) {
        const handle = h('div', {
          class: 'anim-tl-cut',
          title: '拖：在字与字之间移动这个断点；拖到最左或双击＝删掉',
        });
        markers.push({ at: line.timeMs, dot: handle });
        handle.addEventListener('pointerdown', (event) => beginCutDrag(event, line, track));
        handle.ondblclick = (event) => {
          event.stopPropagation();
          const key = String(line.segOriginMs);
          const next = (draft.splitCuts[key] ?? []).filter((value) => value !== line.segFrom);
          apply({ ...draft, splitCuts: { ...draft.splitCuts, [key]: next } });
          paintLineTimeline();
        };
        track.append(handle);
      }

      /*
       * 手动断点：拆句开着时，Alt + 点这一行的轨道就在最近的字符边界上切一刀；
       * 点在段首（已存在断点）上则把那一刀收回去。断点存进 splitCuts，
       * 键是「原句 timeMs」，所以重新拆句、换长度都不会丢。
       */
      if (draft.splitEnabled && line.segOriginMs !== undefined) {
        track.addEventListener('pointerdown', (event) => {
          if (!event.altKey || event.button !== 0) return;
          event.preventDefault();
          event.stopPropagation();
          const rect = track.getBoundingClientRect();
          const at = viewStart + ((event.clientX - rect.left) / Math.max(1, rect.width)) * viewSpan;
          const origin = line.segOriginMs as number;
          const key = String(origin);
          const current = (draft.splitCuts[key] ?? []).slice();
          const starts = lineGlyphStarts(line);
          // 段首那枚断点：再点一次就是「合回去」。
          const nearHead = Math.abs(at - line.timeMs) <= (viewSpan / Math.max(1, rect.width)) * 7;
          if (nearHead && line.segFrom !== undefined && line.segFrom > 0) {
            const next = current.filter((value) => value !== line.segFrom);
            apply({ ...draft, splitCuts: { ...draft.splitCuts, [key]: next } });
            paintLineTimeline();
            return;
          }
          let best = line.segFrom ?? 0;
          let bestDelta = Infinity;
          for (let gi = 0; gi < starts.length; gi += 1) {
            const delta = Math.abs((starts[gi] ?? line.timeMs) - at);
            if (delta < bestDelta) {
              bestDelta = delta;
              best = (line.segFrom ?? 0) + gi;
            }
          }
          if (best <= 0) return;
          const next = Array.from(new Set([...current, best])).sort((a, b) => a - b);
          apply({ ...draft, splitCuts: { ...draft.splitCuts, [key]: next } });
          paintLineTimeline();
        });
      }

      /*
       * 只留关键帧，不画条子：入场起止两个菱形（起点空心、终点实心），
       * 退场起止两个深色菱形。落在可视窗外的那一头直接不画。
       */
      const putKey = (into: HTMLElement, at: number, cls: string): void => {
        const dot = h('div', { class: cls });
        markers.push({ at, dot });
        into.append(dot);
      };
      /*
       * 主行（整句）的四枚菱形画的是这一句的「整体窗口」，和 AE 里图层的出入点一样：
       * 左粉 = 第一个字开始入场，右粉 = 最后一个字入场结束；
       * 左灰 = 最早开始退场，右灰 = 最晚一个字退场结束（含逐字随机错开的尾段）。
       * 拖主行任意一枚，这一句下面所有单字关键帧会一起动。
       */
      const rowMarkers: Array<{ kind: LineKeyKind; marker: { at: number; dot: HTMLElement } }> = [];
      const charsAll = Array.from(line.text.trim());
      const startsAll = lineGlyphStarts(line);
      const tuneNow = (): LineTune =>
        draft.lineTiming[String(line.timeMs)] ?? { shift: 0, enterMs: 0, exitShift: 0, exitMs: 0 };
      const spreadNow = (): number => (draft.exitSpreadOn ? draft.exitSpreadMs : 0);
      /*
       * 和引擎完全一致：这个字一旦有自己的 timing 记录，入场时长就用记录里的值
       * （0 也算 0，引擎会兜到 80ms），只有完全没有记录时才往整句 / 全局 / 预设回落。
       */
      const glyphEnterOf = (gi: number, tune: LineTune): number => {
        const entry = draft.timing[String(gi)];
        if (entry) return Math.max(80, entry.enterMs);
        const preset = textPresetById(textBetaPresetFor(draft, gi));
        return Math.max(80, tune.enterMs > 0 ? tune.enterMs : draft.enterMs > 0 ? draft.enterMs : preset.enterMs);
      };
      const glyphExitOf = (gi: number, tune: LineTune): number => {
        const preset = textPresetById(textBetaExitPresetFor(draft, gi));
        return Math.max(80, tune.exitMs > 0 ? tune.exitMs : draft.exitMs > 0 ? draft.exitMs : preset.exitMs);
      };
      const glyphAt = (gi: number, tune: LineTune): { start: number; enter: number; exit: number; exitMs: number } => {
        const timing = draft.timing[String(gi)] ?? { shift: 0, enterMs: 0 };
        const start = (startsAll[gi] ?? line.timeMs) + timing.shift + tune.shift;
        const offset = spreadNow() > 0 ? hash01(gi, Math.max(1, charsAll.length) + 53) * spreadNow() : 0;
        return {
          start,
          enter: glyphEnterOf(gi, tune),
          exit: exitBase + tune.exitShift + offset,
          exitMs: glyphExitOf(gi, tune),
        };
      };
      const linePoints = (): Record<LineKeyKind, number> => {
        const tune = tuneNow();
        let first = Number.POSITIVE_INFINITY;
        let lastEnter = Number.NEGATIVE_INFINITY;
        let firstExit = Number.POSITIVE_INFINITY;
        let lastExit = Number.NEGATIVE_INFINITY;
        // 倒序：首字排在最下面，往后逐字往上叠，眼神顺着时间往上走。
        for (let gi = charsAll.length - 1; gi >= 0; gi -= 1) {
          const at = glyphAt(gi, tune);
          first = Math.min(first, at.start);
          lastEnter = Math.max(lastEnter, at.start + at.enter);
          firstExit = Math.min(firstExit, at.exit);
          lastExit = Math.max(lastExit, at.exit + at.exitMs);
        }
        if (!Number.isFinite(first)) {
          first = line.timeMs + tune.shift;
          lastEnter = first;
          firstExit = exitBase + tune.exitShift;
          lastExit = firstExit;
        }
        return { shift: first, enter: lastEnter, exit: firstExit, exitLen: lastExit };
      };
      const pct = (at: number): string => `${Math.max(0, Math.min(1, toRatio(at))) * 100}%`;
      const layoutRow = (): void => {
        const points = linePoints();
        for (const item of rowMarkers) {
          const at = points[item.kind];
          item.marker.at = at;
          if (!item.marker.dot.hidden) item.marker.dot.style.left = pct(at);
          const entry = dotIndex.get(`${i}:line:${item.kind}`);
          if (entry) entry.at = at;
        }
      };
      /*
       * 一条拖拽逻辑管两类关键帧：选中的逐字键（写 draft.timing）和整句键（写
       * draft.lineTiming）。只要选中的里面有一枚整句键，就改走「每帧重建」的路径：
       * 重建会把菱形节点换掉，但 pointermove / pointerup 挂在 window 上，拖动不会断。
       */
      const beginKeyDrag = (
        event: PointerEvent,
        dot: HTMLElement,
        trackEl: HTMLElement,
        lineIndex: number,
        glyphIndex: number,
        kind: LineKeyKind,
      ): void => {
        if (event.button !== 0) return;
        event.preventDefault();
        event.stopPropagation();
        const selfId = glyphIndex < 0 ? `${lineIndex}:line:${kind}` : keyId(lineIndex, glyphIndex, kind);
        if (!selectedKeys.has(selfId)) {
          // 点没被选中的菱形：先只选它，避免「想拖一个，结果整组跑」。
          selectedKeys.clear();
          for (const item of dotIndex.values()) item.el.classList.remove('is-selected');
          selectedKeys.add(selfId);
          dot.classList.add('is-selected');
        }
        const targets: Array<{ line: number; glyph: number; kind: LineKeyKind; isLine: boolean; el: HTMLElement }> = [];
        for (const id of selectedKeys) {
          const item = dotIndex.get(id);
          if (!item) continue;
          targets.push({ line: item.line, glyph: item.glyph, kind: item.kind, isLine: item.isLine, el: item.el });
        }
        if (targets.length === 0) {
          targets.push({ line: lineIndex, glyph: glyphIndex, kind, isLine: glyphIndex < 0, el: dot });
        }
        const rect = trackEl.getBoundingClientRect();
        const perPx = viewSpan / Math.max(1, rect.width);
        const baseAt = dotIndex.get(selfId)?.at ?? 0;
        const glyphBases = new Map<string, { shift: number; enterMs: number; enterEff: number; start: number }>();
        const lineBases = new Map<number, { tune: LineTune; enterEff: number; exitEff: number }>();
        for (const target of targets) {
          if (target.isLine) {
            if (lineBases.has(target.line)) continue;
            const tune = draft.lineTiming[String(lines[target.line].timeMs)]
              ?? { shift: 0, enterMs: 0, exitShift: 0, exitMs: 0 };
            lineBases.set(target.line, {
              tune,
              enterEff: lineEnterEff(target.line, tune),
              exitEff: lineExitEff(target.line, tune),
            });
            continue;
          }
          const key = `${target.line}:${target.glyph}`;
          if (glyphBases.has(key)) continue;
          const source = lines[target.line];
          const tune = draft.lineTiming[String(source.timeMs)] ?? { shift: 0, enterMs: 0, exitShift: 0, exitMs: 0 };
          const timing = draft.timing[String(target.glyph)];
          const preset = textPresetById(textBetaPresetFor(draft, target.glyph));
          const starts = lineGlyphStarts(source);
          glyphBases.set(key, {
            shift: timing?.shift ?? 0,
            enterMs: timing?.enterMs ?? 0,
            enterEff: timing
              ? Math.max(80, timing.enterMs)
              : Math.max(80, tune.enterMs > 0 ? tune.enterMs : draft.enterMs > 0 ? draft.enterMs : preset.enterMs),
            start: (starts[target.glyph] ?? source.timeMs) + tune.shift,
          });
        }
        const rebuild = targets.some((target) => target.isLine);
        const playMs = draft.previewLive ? playerState().positionMs : previewClock;
        const snapTo = targets.length === 1
          ? [lines[lineIndex].timeMs, rebuild ? exitBase : playMs, playMs]
          : [];
        dot.classList.add('is-dragging');
        const guide = h('div', { class: 'anim-tl-guide' });
        if (!rebuild) trackEl.append(guide);
        const tip = h('div', { class: 'anim-tl-tip', text: '' });
        document.body.append(tip);
        let raf = 0;
        let lastMs = baseAt;
        const write = (): void => {
          const delta = lastMs - baseAt;
          const nextTiming = { ...draft.timing };
          const nextLine = { ...draft.lineTiming };
          const touched: string[] = [];
          for (const target of targets) {
            if (target.isLine) {
              const base = lineBases.get(target.line);
              if (!base) continue;
              const tune: LineTune = { ...base.tune };
              if (target.kind === 'shift') tune.shift = clampMs(base.tune.shift + delta, -3000, 8000);
              else if (target.kind === 'enter') tune.enterMs = clampMs(base.enterEff + delta, 0, 4000);
              else if (target.kind === 'exit') tune.exitShift = clampMs(base.tune.exitShift + delta, -3000, 8000);
              else tune.exitMs = clampMs(base.exitEff + delta, 0, 4000);
              const key = String(lines[target.line].timeMs);
              if (!tune.shift && !tune.enterMs && !tune.exitShift && !tune.exitMs) delete nextLine[key];
              else nextLine[key] = tune;
              touched.push(`第 ${target.line + 1} 句`);
              continue;
            }
            const base = glyphBases.get(`${target.line}:${target.glyph}`);
            if (!base) continue;
            const entry = {
              shift: target.kind === 'shift' ? clampMs(base.shift + delta, -600, 1200) : base.shift,
              enterMs: target.kind === 'enter' ? clampMs(base.enterEff + delta, 0, 2000) : base.enterMs,
            };
            if (entry.shift === 0 && entry.enterMs === 0) delete nextTiming[String(target.glyph)];
            else nextTiming[String(target.glyph)] = entry;
            touched.push(String(target.glyph));
          }
          apply({ ...draft, timing: nextTiming, lineTiming: nextLine });
          if (rebuild) paintLineTimeline();
          const rounded = Math.round(delta);
          const label = rebuild
            ? targetLabel(kind)
            : targets.length > 1
              ? `移动 ${touched.length} 个字的关键帧`
              : kind === 'shift' ? '延迟' : '入场';
          tip.textContent = `${label} ${rounded >= 0 ? '+' : ''}${rounded} ms`;
        };
        const move = (ev: PointerEvent): void => {
          const raw = baseAt + (ev.clientX - event.clientX) * perPx;
          // 自由拖动：1ms 精度，不做任何吸附；按住 Shift 才吸 10ms 网格和参照点。
          let ms = ev.shiftKey ? Math.round(raw / 10) * 10 : Math.round(raw);
          if (ev.shiftKey) {
            for (const target of snapTo) {
              if (Math.abs(ms - target) <= perPx * 6) ms = Math.round(target);
            }
          }
          lastMs = ms;
          const delta = ms - baseAt;
          if (!rebuild) {
            for (const target of targets) {
              const base = glyphBases.get(`${target.line}:${target.glyph}`);
              if (!base) continue;
              const shift = target.kind === 'shift' ? Math.max(-600, Math.min(1200, base.shift + delta)) : base.shift;
              const enter = target.kind === 'enter'
                ? Math.max(0, Math.min(2000, base.enterEff + delta))
                : base.enterEff;
              target.el.style.left = pct(base.start + shift + (target.kind === 'enter' ? enter : 0));
            }
            guide.style.left = pct(baseAt + delta);
          }
          tip.style.left = `${ev.clientX + 14}px`;
          tip.style.top = `${ev.clientY - 30}px`;
          if (raf) return;
          raf = requestAnimationFrame(() => {
            raf = 0;
            write();
          });
        };
        const up = (): void => {
          if (raf) cancelAnimationFrame(raf);
          raf = 0;
          write();
          guide.remove();
          tip.remove();
          dot.classList.remove('is-dragging');
          window.removeEventListener('pointermove', move);
          window.removeEventListener('pointerup', up);
          window.removeEventListener('pointercancel', up);
          paintLineTimeline();
          graphHooks.paint?.();
        };
        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', up);
        window.addEventListener('pointercancel', up);
      };
      const makeLineKey = (kind: LineKeyKind, cls: string, title: string): void => {
        const id = `${i}:line:${kind}`;
        const dot = h('div', {
          class: selectedKeys.has(id) ? `${cls} is-drag is-selected` : `${cls} is-drag`,
          title,
        });
        dot.onclick = (event) => event.stopPropagation();
        dot.addEventListener('pointerdown', (event) => beginKeyDrag(event, dot, track, i, -1, kind));
        const marker = { at: 0, dot };
        markers.push(marker);
        rowMarkers.push({ kind, marker });
        dotIndex.set(id, { el: dot, at: 0, line: i, glyph: -1, kind, isLine: true });
        track.append(dot);
      };
      makeLineKey('shift', 'anim-tl-k', '拖：整句入场起点（带着下面的单字一起动）');
      makeLineKey('enter', 'anim-tl-k is-out', '拖：整句入场结束点');
      makeLineKey('exit', 'anim-tl-k is-exit', '拖：整句退场起点');
      makeLineKey('exitLen', 'anim-tl-k is-exit is-out', '拖：整句退场结束点');
      layoutRow();

      /*
       * 曲线图的数据源：只画被选中的关键帧，选哪枚就是哪一枚所属的那一段完整曲线。
       * 同一个字的「起点」和「结束」两枚关键帧算一段：选其中任意一枚，都画它整段。
       */
      const selectedLines = new Set<number>();
      for (const id of selectedKeys) {
        const picked = dotIndex.get(id);
        if (picked) selectedLines.add(picked.line);
      }
      if (i === 0) selectionRows = [];
      {
        const merged = new Map<string, { line: number; glyph: number; isLine: boolean; enter: boolean; exit: boolean }>();
        for (const id of selectedKeys) {
          const picked = dotIndex.get(id);
          if (!picked) continue;
          const key = `${picked.line}:${picked.isLine ? 'line' : picked.glyph}`;
          const phase = picked.kind === 'shift' || picked.kind === 'enter' ? 'enter' : 'exit';
          const row = merged.get(key) ?? { line: picked.line, glyph: picked.glyph, isLine: picked.isLine, enter: false, exit: false };
          if (phase === 'enter') row.enter = true;
          else row.exit = true;
          merged.set(key, row);
        }
        selectionRows = [...merged.values()];
        graphEditable = selectionRows.length === 0;
      }
      if (selectedLines.has(i)) {
        const points = linePoints();
        const startsAll = lineGlyphStarts(line);
        const tune = draft.lineTiming[String(line.timeMs)] ?? { shift: 0, enterMs: 0, exitShift: 0, exitMs: 0 };
        /*
         * 先按「归属」归并：一个字可能被同时选了入场和出场两枚关键帧，
         * 这时两条曲线都该画；只选了入场就只画入场，免得一堆曲线糊在一起。
         */
        type Pick = { item: NonNullable<ReturnType<typeof dotIndex.get>>; showEnter: boolean; showExit: boolean };
        const picks = new Map<string, Pick>();
        for (const id of selectedKeys) {
          const item = dotIndex.get(id);
          if (!item || item.line !== i) continue;
          const key = item.isLine ? 'line' : `${item.glyph}`;
          const phase = item.kind === 'shift' || item.kind === 'enter' ? 'enter' : 'exit';
          const existing = picks.get(key);
          if (existing) {
            if (phase === 'enter') existing.showEnter = true;
            else existing.showExit = true;
            continue;
          }
          picks.set(key, { item, showEnter: phase === 'enter', showExit: phase === 'exit' });
        }
        for (const pick of picks.values()) {
          const item = pick.item;
          if (item.isLine) {
            const presetId = textBetaPresetFor(draft, 0);
            graphEntries.push({
              id: `${i}:line:${item.kind}`,
              label: `整句 ${clock(line.timeMs)}`,
              presetId,
              exitPresetId: textBetaExitPresetFor(draft, 0),
              lineIndex: i,
              lineTimeMs: line.timeMs,
              glyph: -1,
              start: points.shift,
              span: Math.max(80, points.enter - points.shift),
              exitStart: points.exit,
              exitSpan: Math.max(80, points.exitLen - points.exit),
              isLine: true,
              showEnter: pick.showEnter,
              showExit: pick.showExit,
            });
            continue;
          }
          const timing = draft.timing[String(item.glyph)];
          const presetId = textBetaPresetFor(draft, item.glyph);
          const preset = textPresetById(presetId);
          const start = (startsAll[item.glyph] ?? line.timeMs) + (timing?.shift ?? 0) + tune.shift;
          const span = Math.max(80, timing && timing.enterMs > 0
            ? timing.enterMs
            : tune.enterMs > 0
              ? tune.enterMs
              : draft.enterMs > 0
                ? draft.enterMs
                : preset.enterMs);
          const ch = charsAll[item.glyph] ?? '';
          graphEntries.push({
            id: `${i}:${item.glyph}:${item.kind}`,
            label: `${item.glyph + 1}${ch === ' ' ? '␣' : ch}`,
            presetId,
            exitPresetId: textBetaExitPresetFor(draft, item.glyph),
            lineIndex: i,
            lineTimeMs: line.timeMs,
            glyph: item.glyph,
            start,
            span,
            exitStart: glyphAt(item.glyph, tune).exit,
            exitSpan: Math.max(80, glyphAt(item.glyph, tune).exitMs),
            isLine: false,
            showEnter: pick.showEnter,
            showExit: pick.showExit,
          });
        }
      }

      rowTops[i] = cursorY;
      markerRows.push({ bottom: cursorY + 22, end: markers.length });
      cursorY += open ? 22 + charsAll.length * 18 : 22;
      row.append(name, track);
      row.onclick = () => pickLine(i);
      rows.append(row);

      /*
       * 展开：每个字一行，钉出它自己的入场起止（引擎同一套 glyphStarts + 这个字拖过的
       * shift / enterMs + 整句偏移）；退场按「整句锚点 + 每字哈希错开」画，和播放一致。
       */
      if (open) {
        for (let gi = 0; gi < charsAll.length; gi += 1) {
          const at = glyphAt(gi, tuneNow());
          const child = h('div', { class: 'anim-tl-line is-child' });
          const childName = h('div', {
            class: 'anim-tl-name is-child',
            text: `${gi + 1} ${charsAll[gi] === ' ' ? '␣' : charsAll[gi]}`,
          });
          const childTrack = h('div', { class: 'anim-tl-track' });
          // 两个粉色菱形可以拖：左改这个字的入场起点、右改它的入场时长。
          const shiftId = keyId(i, gi, 'shift');
          const shiftDot = h('div', {
            class: selectedKeys.has(shiftId) ? 'anim-tl-k is-drag is-selected' : 'anim-tl-k is-drag',
            title: '拖：这个字的入场起点（可框选多个一起拖）',
          });
          shiftDot.style.left = pct(at.start);
          shiftDot.onclick = (event) => event.stopPropagation();
          shiftDot.addEventListener('pointerdown', (event) => beginKeyDrag(event, shiftDot, childTrack, i, gi, 'shift'));
          markers.push({ at: at.start, dot: shiftDot });
          dotIndex.set(shiftId, { el: shiftDot, at: at.start, line: i, glyph: gi, kind: 'shift', isLine: false });
          const enterId = keyId(i, gi, 'enter');
          const enterDot = h('div', {
            class: selectedKeys.has(enterId) ? 'anim-tl-k is-out is-drag is-selected' : 'anim-tl-k is-out is-drag',
            title: '拖：这个字的入场时长（可框选多个一起拖）',
          });
          enterDot.style.left = pct(at.start + at.enter);
          enterDot.onclick = (event) => event.stopPropagation();
          enterDot.addEventListener('pointerdown', (event) => beginKeyDrag(event, enterDot, childTrack, i, gi, 'enter'));
          markers.push({ at: at.start + at.enter, dot: enterDot });
          dotIndex.set(enterId, { el: enterDot, at: at.start + at.enter, line: i, glyph: gi, kind: 'enter', isLine: false });
          childTrack.append(shiftDot, enterDot);
          putKey(childTrack, at.exit, 'anim-tl-k is-exit');
          putKey(childTrack, at.exit + at.exitMs, 'anim-tl-k is-exit is-out');
          markerRows.push({ bottom: rowTops[i] + 22 + (gi + 1) * 18, end: markers.length });
          child.append(childName, childTrack);
          child.onclick = () => pickLine(i);
          rows.append(child);
        }

      }
    }

    timelineHooks.lineTimes = lines.map((item) => item.timeMs);
    refreshLineViewport();
    // 播放头只盖时间那一栏，图层名不会被一条线穿过去。
    const play = h('div', { class: 'anim-tl-play' });
    timelineHooks.playEl = play;
    const state = playerState();
    const at = draft.previewLive ? state.positionMs : 0;
    if (at > 0) play.style.left = `${Math.max(0, Math.min(1, toRatio(at))) * 100}%`;
    rows.append(h('div', { class: 'anim-tl-playfield' }, play));

    const scroller = h('div', { class: 'anim-tl-scroll' }, rows);
    timelineHooks.rowTops = rowTops;
    timelineHooks.panning = false;
    /*
     * 跟随播放：整条轴连续平移，播放头永远停在视窗 34% 的位置；
     * 纵向用插值追当前句，所以不会一句一跳。只在播放且开了跟随时被调用。
     */
    const markerEndAt = (y: number): number => {
      let lo = 0, hi = markerRows.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (markerRows[mid].bottom <= y) lo = mid + 1;
        else hi = mid;
      }
      return lo ? markerRows[lo - 1].end : 0;
    };
    const paintScrolledRows = (): void => {
      const top = scroller.scrollTop;
      paintMarkers(markerEndAt(top - 44), markerEndAt(top + scroller.clientHeight + 44));
    };
    scroller.addEventListener('scroll', paintScrolledRows, { passive: true });
    timelineHooks.followTo = (ms: number): void => {
      const span = timelineHooks.spanMs || totalMs || 1;
      const start = Math.max(-span / 2, Math.min(totalMs - span / 2, ms - span * 0.34));
      const anchor = lines[timelineLinePick] ?? lines[0];
      const anchorMs = anchor.timeMs + Math.max(0, anchor.durationMs) / 2;
      timelinePanMs = anchorMs - span / 2 - start;
      let lo = 0, hi = lines.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (lines[mid].timeMs <= ms) lo = mid + 1;
        else hi = mid;
      }
      const height = scroller.clientHeight;
      const top = scroller.scrollTop;
      const want = Math.max(0, rowTops[Math.max(0, lo - 1)] - height * 0.42);
      const delta = want - top;
      const nextTop = Math.abs(delta) > 1 ? top + delta * 0.09 : top;
      if (nextTop !== top) scroller.scrollTop = nextTop;
      paintWindow(markerEndAt(nextTop - 44), markerEndAt(nextTop + height + 44));
    };
    const follow = h('button', {
      class: draft.timelineFollow ? 'anim-tl-follow is-on' : 'anim-tl-follow',
      type: 'button',
      text: draft.timelineFollow ? '跟随播放' : '固定视图',
      title: '时间轴是否跟着播放进度自动走到当前句（只影响视图，不改动效）',
    });
    follow.onclick = (event) => {
      event.stopPropagation();
      apply({ ...draft, timelineFollow: !draft.timelineFollow });
      paintLineTimeline();
    };
    const toolbar = h('div', { class: 'anim-tl-toolbar' },
      follow,
      h('span', { class: 'anim-tl-toolbar-hint', text: '双击 U 展开 / 收起全部关键帧' }));
    timelineHost.replaceChildren(toolbar, ruler, scroller);
    timelineHooks.scrollEl = scroller;
    /*
     * 左键从空白处拉框选关键帧：框到的菱形亮起来，松手后拖其中任意一个，
     * 整组按同一个时间差移动。点空白但不拖动＝清空选择。
     */
    scroller.addEventListener('pointerdown', (event) => {
      if (event.button !== 0) return;
      const target = event.target as Element | null;
      if (!target || target.closest('.anim-tl-k, .anim-tl-caret, .anim-tl-name')) return;
      const startX = event.clientX;
      const startY = event.clientY;
      let moved = false;
      const box = h('div', { class: 'anim-tl-marquee' });
      document.body.append(box);
      const move = (ev: PointerEvent): void => {
        const dx = ev.clientX - startX;
        const dy = ev.clientY - startY;
        if (!moved && Math.abs(dx) < 4 && Math.abs(dy) < 4) return;
        moved = true;
        const left = Math.min(startX, ev.clientX);
        const top = Math.min(startY, ev.clientY);
        const width = Math.abs(dx);
        const height = Math.abs(dy);
        box.style.left = `${left}px`;
        box.style.top = `${top}px`;
        box.style.width = `${width}px`;
        box.style.height = `${height}px`;
        for (const [id, item] of dotIndex) {
          const r = item.el.getBoundingClientRect();
          const hit = r.right >= left && r.left <= left + width && r.bottom >= top && r.top <= top + height;
          item.el.classList.toggle('is-selected', hit);
          if (hit) selectedKeys.add(id);
          else selectedKeys.delete(id);
        }
      };
      const up = (): void => {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
        window.removeEventListener('pointercancel', up);
        box.remove();
        if (!moved) {
          selectedKeys.clear();
          for (const item of dotIndex.values()) item.el.classList.remove('is-selected');
          paintLineTimeline();
          graphHooks.paint?.();
          return;
        }
        paintLineTimeline();
        graphHooks.paint?.();
        // 框选结束时浏览器还会补一个 click，别让它顺手改掉「当前句」。
        scroller.addEventListener('click', (ev) => {
          ev.stopPropagation();
          ev.preventDefault();
        }, { capture: true, once: true });
      };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
      window.addEventListener('pointercancel', up);
    });
    if (keepScroll === null) {
      // 第一句在最下面，滚动位置也跟着翻过来。
      scroller.scrollTop = Math.max(0, (lines.length - 1 - timelineLinePick) * 22 - 88);
      timelineScrollFor = timelineLinePick;
    } else {
      scroller.scrollTop = keepScroll;
    }
    /*
     * 跟随播放：这一帧刚建好新容器，直接在这里把横向平移与纵向滚动设到位。
     * 交给上一帧的 followTo 去做会写到已经被替换掉的旧节点上，等于没跟。
     */
    if (draft.timelineFollow && draft.previewLive && livePlaying && !panActive) {
      const at = lastPlaybackMs;
      const span = Math.max(1, timelineHooks.spanMs || totalMs || 1);
      const wantStart = Math.max(-span / 2, Math.min(totalMs - span / 2, at - span * 0.34));
      const anchor = lines[timelineLinePick] ?? lines[0];
      const anchorMs = anchor.timeMs + Math.max(0, anchor.durationMs) / 2;
      timelinePanMs = anchorMs - span / 2 - wantStart;
      let lo = 0, hi = lines.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (lines[mid].timeMs <= at) lo = mid + 1;
        else hi = mid;
      }
      const height = scroller.clientHeight || 260;
      const want = Math.max(0, (rowTops[Math.max(0, lo - 1)] ?? 0) - height * 0.42);
      scroller.scrollTop = want;
      timelineScrollFor = -1;
    }
  };

  /** 时间轴缩放：= 放大、- 缩小、0 回到整首；给了锚点就钉在锚点上。 */
  const zoomTimeline = (factor: number, focus?: { ms: number; ratio: number }): void => {
    const maxZoom = Math.max(1, timelineHooks.totalMs / TIMELINE_MIN_SPAN_MS);
    const next = Math.min(maxZoom, Math.max(TIMELINE_ZOOM_MIN, timelineZoom * factor));
    if (Math.abs(next - timelineZoom) < 1e-4) return;
    timelineZoom = next;
    zoomFocus = focus ?? null;
    if (timelineMode === 'line') refreshLineViewport?.();
  };

  timelineHooks.paint = (): void => {
    if (timelineMode === 'line') paintLineTimeline();
    else paintGlyphTimeline();
  };

  const previewObserver = new ResizeObserver(resizePreview);
  previewObserver.observe(previewStage);
  resizePreview();
  previewRaf = requestAnimationFrame(drawPreview);

  const previewSpeed = h('input', {
    class: 'ts-range',
    type: 'range',
    min: '0.3',
    max: '3',
    step: '0.05',
    value: String(draft.previewRate),
    'aria-label': '预览切换速度',
    title: '预览里句子多久换一句；1.00× 是默认，越大换得越快',
  }) as HTMLInputElement;
  const speedValue = h('span', { class: 'ts-value' });
  previewSpeed.oninput = () => {
    const next = Number(previewSpeed.value);
    apply({ ...draft, previewRate: next });
    speedValue.textContent = draft.previewRate.toFixed(2) + '×';
  };

  const previewHead = h('div', { class: 'ts-preview-head' });
  const previewFoot = h('div', { class: 'ts-preview-foot' });
  const previewCol = h('div', { class: 'ts-preview-col' }, previewHead, h('div', { class: 'anim-preview-slot' }, previewStage), previewFoot);

  /*
   * 两档切换的按钮与脚注都在这里重建：
   * 只建一次的话，点完之后 draft 变了、类名和文案还停在旧档，看起来就是「点了没反应」。
   */
  paintPreviewHead = () => {
    previewSpeed.value = String(draft.previewRate);
    speedValue.textContent = draft.previewRate.toFixed(2) + '×';
    const modeSeg = h('div', { class: 'ts-seg', style: 'flex-wrap:wrap' });
    for (const [live, text, title] of [
      [false, '示例歌词', '循环播放 2~8 字的短句，速度可调，方便盯单套动效'],
      [true, '当前歌曲', '直接拿当前这首歌和播放位置跑，看到的和正片一模一样'],
    ] as const) {
      const button = h('button', {
        class: `ts-seg-btn${draft.previewLive === live ? ' is-on' : ''}`,
        type: 'button',
        text,
        title,
      });
      button.onclick = () => {
        apply({ ...draft, previewLive: live });
        render();
      };
      modeSeg.append(button);
    }
    const soloChip = previewSoloId
      ? h('button', {
        class: 'ts-pick-btn is-on ts-preview-solo',
        type: 'button',
        text: `正在预览：${textPresetById(previewSoloId).label}（点此看整片分配）`,
        title: '预览只演这一套，方便单独调它；点一下回到整片按分配播放',
      })
      : null;
    if (soloChip) {
      soloChip.onclick = () => {
        previewSoloId = '';
        render();
      };
    }
    previewHead.replaceChildren(
      h('div', { class: 'ts-preview-label', text: '实时预览' }),
      modeSeg,
      ...(soloChip ? [soloChip] : []),
    );
    if (draft.previewLive) {
      previewFoot.replaceChildren(
        h('div', { class: 'ts-preview-hint', text: '预览与播放进度同步。暂无歌词时显示演示短句。' }),
      );
      return;
    }
    previewFoot.replaceChildren(
      demoBar, h('div', { class: 'ts-row' },
        h('div', { class: 'ts-row-head' },
          h('span', { class: 'ts-label', text: '切换速度' }),
          speedValue),
        previewSpeed),

    );
  };
  paintPreviewHead();

  repaint = render;
  const undoBtn = h('button', {
    class: 'ts-btn anim-undo',
    type: 'button',
    text: '撤回',
    title: '撤回（Ctrl + Z）',
  });
  undoBtn.onclick = () => undo();
  const redoBtn = h('button', {
    class: 'ts-btn anim-redo',
    type: 'button',
    text: '重做',
    title: '重做（Ctrl + Shift + Z / Ctrl + Y）',
  });
  redoBtn.onclick = () => redo();
  paintHistoryButtons = () => {
    undoBtn.disabled = cursor <= 0;
    redoBtn.disabled = cursor >= history.length - 1;
  };
  paintHistoryButtons();

  const root = h('div', {
    class: 'anim-shell',
    id: 'animation-settings',
    role: 'dialog',
    'aria-modal': 'true',
    'aria-label': '动画设置',
  });
  const close = (): void => {
    if (disposed) return;
    disposed = true;
    panCleanup?.();
    document.removeEventListener('keydown', key, true);
    commitNow();
    cancelAnimationFrame(previewRaf);
    unsubscribePlayer();
    previewObserver.disconnect();
    previewEngine.dispose();
    root.remove();
    opened = null;
    previousFocus?.focus();
    onClose?.();
  };
  let lastUAt = 0;
  const toggleExpandAll = (): void => {
    const total = timelineHooks.lineTimes.length;
    if (total === 0) return;
    if (expandedLines.size >= total) expandedLines.clear();
    else for (let index = 0; index < total; index += 1) expandedLines.add(index);
    const top = timelineHooks.scrollEl?.scrollTop ?? 0;
    timelineHooks.paint?.();
    if (timelineHooks.scrollEl) timelineHooks.scrollEl.scrollTop = top;
  };
  const key = (event: KeyboardEvent): void => {
    const mod = event.ctrlKey || event.metaKey;
    if (mod && !event.altKey) {
      const name = event.key.toLowerCase();
      if (name === 'z') {
        event.preventDefault();
        event.stopPropagation();
        if (event.shiftKey) redo();
        else undo();
        return;
      }
      if (name === 'y') {
        event.preventDefault();
        event.stopPropagation();
        redo();
        return;
      }
    }
    if (event.key === 'Alt' && stageView === 'timeline' && root.contains(document.activeElement)) {
      event.preventDefault();
      return;
    }
    if (event.key === 'Escape') {
      const editing = event.target as HTMLElement | null;
      if (editing && editing.classList?.contains('anim-tl-rename')) return;
      event.preventDefault();
      event.stopPropagation();
      close();
      return;
    }
    /*
     * AE 那套时间轴缩放的键位：= 放大、- 缩小、0 回到整首。
     * 打了字的时候不抢键，避免在输入框里按 - 也把时间轴缩了。
     */
    const target = event.target as HTMLElement | null;
    if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) return;
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.key === 'u' || event.key === 'U') {
      const now = performance.now();
      if (now - lastUAt < 420) {
        event.preventDefault();
        event.stopPropagation();
        lastUAt = 0;
        toggleExpandAll();
      } else lastUAt = now;
      return;
    }
    if (event.key === '=' || event.key === '+') {
      event.preventDefault();
      zoomTimeline(1.6);
    } else if (event.key === '-' || event.key === '_') {
      event.preventDefault();
      zoomTimeline(1 / 1.6);
    } else if (event.key === '0') {
      event.preventDefault();
      timelineZoom = TIMELINE_ZOOM_MIN;
      timelinePanMs = null;
      zoomFocus = { ms: 0, ratio: 0 };
      if (timelineMode === 'line') paintLineTimeline();
    }
  };
  const reset = h('button', { class: 'ts-btn is-quiet', text: '恢复默认' });
  reset.onclick = () => {
    apply({ ...TEXTBETA_DEFAULTS });
    render();
  };
  const done = h('button', { class: 'ts-btn is-primary', text: '完成' });
  done.onclick = close;
  const exit = h('button', { class: 'icon-btn', title: '关闭' }, icon('close', 16));
  exit.onclick = close;

  /*
   * 铺满整窗：左分区导航，中间上=预览、下=曲线/弹性，右侧=挑动效与参数。
   * 切分区只改 display，三块各自滚动，整页不出现滚动条。
   */
  const subtitle = h('div', { class: 'anim-sub', text: '' });
  const rail = h('div', { class: 'anim-rail', role: 'tablist', 'aria-label': '动效分区' });
  const timelineHost = h('div', { class: 'anim-timeline' });
  /*
   * Alt + 滚轮缩放（用户指定用 Alt，Ctrl 留给系统/浏览器）。
   * 不按修饰键时把滚轮让给纵向滚动，别抢。
   */
  timelineHost.addEventListener('wheel', (event) => {
    // Alt 和 Ctrl 都能缩：宿主已关掉 WebView 的 Ctrl+滚轮缩放，不会抢。
    if (!event.altKey && !event.ctrlKey && !event.metaKey) return;
    if (timelineMode !== 'line') return;
    event.preventDefault();
    const track = timelineHost.querySelector('.anim-tl-ruler-track');
    const box = (track ?? timelineHost).getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (event.clientX - box.left) / Math.max(1, box.width)));
    const ms = timelineHooks.viewStartMs + ratio * timelineHooks.spanMs;
    zoomTimeline(event.deltaY < 0 ? 1.25 : 1 / 1.25, { ms, ratio });
  }, { passive: false });

  /*
   * 中键按住可以任意方向挪：横向推时间窗，纵向拨行列表。
   * 两个坑都踩过：
   * ① 重画会换掉滚动容器，必须每次现读 timelineHooks.scrollEl，不能抓旧节点；
   * ② 中键在 Chromium 里会触发自动滚动，得把 auxclick 也拦掉。
   * 方向按「拖哪儿哪儿跟着手走」来：往右推＝看更晚的时间，往下拨＝往下翻。
   */
  timelineHost.addEventListener('auxclick', (event) => {
    if (event.button === 1) event.preventDefault();
  });
  let panCleanup: (() => void) | null = null;
  const beginPan = (down: MouseEvent): void => {
    if (panActive || timelineMode !== 'line' || !timelineHooks.totalMs) return;
    down.preventDefault();
    down.stopPropagation();
    const width = timelineHost.querySelector('.anim-tl-ruler-track')?.getBoundingClientRect().width;
    if (!width) return;
    let previousX = down.clientX;
    let previousY = down.clientY;
    let x = previousX;
    let y = previousY;
    let frame = 0;
    panActive = true;
    timelineHost.classList.add('is-panning');
    window.getSelection()?.removeAllRanges();

    const paint = (): void => {
      frame = 0;
      const start = timelineHooks.viewStartMs - (x - previousX) * timelineHooks.spanMs / width;
      if (Math.abs(start - timelineHooks.viewStartMs) > 0.01) {
        zoomFocus = { ms: start, ratio: 0 };
        refreshLineViewport?.();
      }
      if (timelineHooks.scrollEl) timelineHooks.scrollEl.scrollTop -= y - previousY;
      previousX = x;
      previousY = y;
    };
    const finish = (): void => {
      if (frame) {
        cancelAnimationFrame(frame);
        if (!disposed) paint();
      }
      panActive = false;
      timelineHost.classList.remove('is-panning');
      window.removeEventListener('mousemove', move, true);
      window.removeEventListener('mouseup', up, true);
      window.removeEventListener('blur', finish);
      panCleanup = null;
    };
    const move = (event: MouseEvent): void => {
      x = event.clientX;
      y = event.clientY;
      if (!(event.buttons & 4)) {
        finish();
        return;
      }
      if (!frame) frame = requestAnimationFrame(paint);
    };
    const up = (event: MouseEvent): void => {
      if (event.button !== 1) return;
      x = event.clientX;
      y = event.clientY;
      if (!frame) frame = requestAnimationFrame(paint);
      finish();
    };
    window.addEventListener('mousemove', move, true);
    window.addEventListener('mouseup', up, true);
    window.addEventListener('blur', finish);
    panCleanup = finish;
  };
  timelineHost.addEventListener('mousedown', (event) => {
    if (event.button === 1) beginPan(event);
  }, true);
  // WebView 恢复焦点时可能只收到移动；从当前真实按键状态接回平移。
  timelineHost.addEventListener('mousemove', (event) => {
    if (!panActive && (event.buttons & 4)) beginPan(event);
  }, true);

  /*
   * AE 式曲线图：时间轴里选中哪些关键帧，这里就画它们那一段的速度曲线。
   * 实线是入场、虚线是出场，两条都按真实时间摆，所以「进来多久、停多久、
   * 出去多久」一眼能对出来。菱形在这里也能拖（改时机），圆点是贝塞尔手柄，
   * 可以框选 / Shift 点多个一起改。
   */
  const graphHost = h('div', { class: 'anim-graph' });
  const GRAPH_W = 1000;
  const GRAPH_H = 360;
  const GP = { left: 46, right: 14, top: 18, bottom: 28 };
  const GV_MIN = -0.6;
  const GV_MAX = 1.6;
  /** 框选中的手柄：`预设|相位|x1`。 */
  const graphHandles = new Set<string>();

  /*
   * 在曲线图里拖菱形：只算「相对按下点的时间位移」，落 10ms 网格。
   * 入场写 draft.timing / lineTiming；出场的两个菱形只有整句级设置，
   * 所以落到这一行的 exitShift / exitMs 上（和时间轴上的行为一致）。
   */
  const applyGraphDelta = (entry: GraphEntry, kind: 'enterStart' | 'enterEnd' | 'exitStart' | 'exitEnd', delta: number): void => {
    const lineKey = String(entry.lineTimeMs);
    const lineTune = draft.lineTiming[lineKey] ?? { shift: 0, enterMs: 0, exitShift: 0, exitMs: 0 };
    const clamp = (value: number, min: number, max: number): number => Math.max(min, Math.min(max, value));
    if (kind === 'exitStart' || kind === 'exitEnd' || entry.isLine) {
      const nextLine = { ...lineTune };
      if (kind === 'enterStart') nextLine.shift = clamp(lineTune.shift + delta, -3000, 8000);
      else if (kind === 'enterEnd') nextLine.enterMs = clamp((lineTune.enterMs || entry.span) + delta, 0, 4000);
      else if (kind === 'exitStart') nextLine.exitShift = clamp(lineTune.exitShift + delta, -3000, 8000);
      else nextLine.exitMs = clamp((lineTune.exitMs || entry.exitSpan) + delta, 0, 4000);
      apply({ ...draft, lineTiming: { ...draft.lineTiming, [lineKey]: nextLine } });
      return;
    }
    const glyphKey = String(entry.glyph);
    const timing = draft.timing[glyphKey] ?? { shift: 0, enterMs: 0 };
    if (kind === 'enterStart') {
      apply({ ...draft, timing: { ...draft.timing, [glyphKey]: { ...timing, shift: clamp(timing.shift + delta, -600, 1200) } } });
      return;
    }
    apply({
      ...draft,
      timing: {
        ...draft.timing,
        [glyphKey]: { ...timing, enterMs: clamp((timing.enterMs || entry.span) + delta, 0, 2000) },
      },
    });
  };

  const beginGraphKeyDrag = (
    event: PointerEvent,
    entry: GraphEntry,
    kind: 'enterStart' | 'enterEnd' | 'exitStart' | 'exitEnd',
    svg: SVGElement,
  ): void => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    const rect = svg.getBoundingClientRect();
    const plotW = GRAPH_W - GP.left - GP.right;
    // 1px 代表多少毫秒：图窗总时长 / (绘图宽度 × 屏幕上每单位像素)。
    const msPerPx = (graphWindow.span / plotW) * (GRAPH_W / Math.max(1, rect.width));
    const startX = event.clientX;
    let raf = 0;
    let pending = 0;
    const flush = (): void => {
      raf = 0;
      if (pending === 0) return;
      applyGraphDelta(entry, kind, pending);
      pending = 0;
      paintGraph();
    };
    const move = (ev: PointerEvent): void => {
      const raw = (ev.clientX - startX) * msPerPx;
      // 自由拖动：1ms 精度；按住 Shift 才吸 10ms 网格与整句起点/播放头。
      let next = ev.shiftKey ? Math.round(raw / 10) * 10 : Math.round(raw);
      if (ev.shiftKey) {
        const anchors = [entry.lineTimeMs, draft.previewLive ? playerState().positionMs : 0];
        for (const anchor of anchors) {
          if (Math.abs(anchor - (startFor(entry, kind) + next)) <= msPerPx * 6) next = Math.round(anchor - startFor(entry, kind));
        }
      }
      pending = next;
      if (!raf) raf = requestAnimationFrame(flush);
    };
    const up = (): void => {
      if (raf) cancelAnimationFrame(raf);
      flush();
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      paintGraph();
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  };

  const startFor = (entry: GraphEntry, kind: 'enterStart' | 'enterEnd' | 'exitStart' | 'exitEnd'): number =>
    kind === 'enterStart' ? entry.start
      : kind === 'enterEnd' ? entry.start + entry.span
        : kind === 'exitStart' ? entry.exitStart
          : entry.exitStart + entry.exitSpan;

  /*
   * 拖贝塞尔手柄：选中多个时整组按同一个「曲线坐标位移」走。
   * 每个手柄各自套自己那套预设/相位的时间窗换算，所以多选不同预设也能一起调。
   */
  const beginHandleDrag = (event: PointerEvent, id: string, svg: SVGElement): void => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    if (!graphHandles.has(id)) {
      if (!event.shiftKey) graphHandles.clear();
      graphHandles.add(id);
    }
    const plotW = GRAPH_W - GP.left - GP.right;
    const plotH = GRAPH_H - GP.top - GP.bottom;
    const rect = svg.getBoundingClientRect();
    /*
     * svg 是 viewBox 1000×360 + preserveAspectRatio:none，屏幕上 1px 对应的不是 1 个曲线单位：
     * 先换成 viewBox 单位（GRAPH_W / 实际宽度），再除以绘图区尺寸。
     * 之前直接写 plotW / rect.width，比例差了近 900 倍，一拖就顶到 0 或 1，看着像拖不动。
     */
    const perX = (GRAPH_W / Math.max(1, rect.width)) / Math.max(1, plotW);
    const perY = (GRAPH_H / Math.max(1, rect.height)) * (GV_MAX - GV_MIN) / Math.max(1, plotH);
    const targets: Array<{ presetId: string; phase: 'enter' | 'exit'; key: 'x1' | 'x2'; base: [number, number, number, number] }> = [];
    for (const handleId of graphHandles) {
      const [presetId, phase, key] = handleId.split('|') as [string, 'enter' | 'exit', 'x1' | 'x2'];
      const curve = curveOf(presetId, phase);
      if (isElasticCurve(curve)) continue;
      targets.push({ presetId, phase, key, base: curve as [number, number, number, number] });
    }
    if (targets.length === 0) return;
    const startX = event.clientX;
    const startY = event.clientY;
    let raf = 0;
    let pending: { dx: number; dy: number } | null = null;
    const flush = (): void => {
      raf = 0;
      if (!pending) return;
      const { dx, dy } = pending;
      pending = null;
      const nextCurves = { ...draft.curves };
      for (const target of targets) {
        const [x1, y1, x2, y2] = target.base;
        const first = target.key === 'x1';
        const x = Math.max(0, Math.min(1, (first ? x1 : x2) + dx));
        const y = Math.max(CURVE_Y_MIN, Math.min(CURVE_Y_MAX, (first ? y1 : y2) - dy));
        const curve: Curve = first ? [x, y, x2, y2] : [x1, y1, x, y];
        nextCurves[target.presetId] = { ...(nextCurves[target.presetId] ?? {}), [target.phase]: curve };
      }
      apply({ ...draft, curves: nextCurves });
      paintGraph();
    };
    const move = (ev: PointerEvent): void => {
      pending = { dx: (ev.clientX - startX) * perX, dy: (ev.clientY - startY) * perY };
      if (ev.shiftKey) {
        // 按住 Shift 才把控制点吸到 0.05 的网格上；平时完全自由。
        pending = { dx: Math.round(pending.dx * 20) / 20, dy: Math.round(pending.dy * 20) / 20 };
      }
      if (!raf) raf = requestAnimationFrame(flush);
    };
    const up = (): void => {
      if (raf) cancelAnimationFrame(raf);
      flush();
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      paintGraph();
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  };

  const paintGraph = (): void => {
    const entries = graphEntries.slice();
    /*
     * 没选关键帧时，图里画「池子里那一套」的曲线：选了哪个效果，曲线就跟着变，
     * 而且这时候可以直接拖圆点改它。选上关键帧之后才切成只读的查看模式。
     */
    if (entries.length === 0 && graphEditable) {
      const soloId = draft.pool.length === 1 ? draft.pool[0] : '';
      const soloExit = draft.exitPool.length === 1 ? draft.exitPool[0] : '';
      const presetId = graphPoolPhase === 'exit' ? (soloExit || soloId) : (soloId || soloExit);
      if (presetId) {
        const phase: 'enter' | 'exit' = graphPoolPhase;
        const preset = textPresetById(presetId);
        const span = Math.max(80, phase === 'exit' ? preset.exitMs : preset.enterMs);
        entries.push({
          id: 'pool-solo',
          label: preset.label,
          presetId,
          exitPresetId: soloExit || presetId,
          lineIndex: 0,
          lineTimeMs: 0,
          glyph: -1,
          start: 0,
          span,
          exitStart: span,
          exitSpan: Math.max(80, preset.exitMs),
          isLine: true,
          showEnter: phase === 'enter',
          showExit: phase === 'exit',
        });
        graphFocus = `${presetId}|${phase}`;
        graphFocusEntry = 'pool-solo';
      }
    }
    if (entries.length === 0) {
      graphHost.replaceChildren(h('div', { class: 'anim-graph-empty' },
        h('div', { class: 'anim-graph-empty-title', text: '曲线图' }),
        h('p', {
          class: 'ts-hint',
          text: '在时间轴里点选关键帧（Shift 加选、拖框多选），这里就画它们的入场与出场曲线；拖菱形改时机，拖圆点改曲线。',
        })));
      return;
    }
    const chips = new Map<string, string>();
    for (const entry of entries) {
      if (entry.showEnter) chips.set(`${entry.presetId}|enter`, `${textPresetById(entry.presetId).label} · 入`);
      if (entry.showExit) chips.set(`${entry.exitPresetId}|exit`, `${textPresetById(entry.exitPresetId).label} · 出`);
    }
    if (!chips.has(graphFocus)) graphFocus = `${entries[0].presetId}|enter`;
    if (!entries.some((entry) => entry.id === graphFocusEntry)) graphFocusEntry = entries[0].id;

    const winStart = Math.min(...entries.map((entry) => Math.min(
      entry.showEnter ? entry.start : Number.POSITIVE_INFINITY,
      entry.showExit ? entry.exitStart : Number.POSITIVE_INFINITY,
    )));
    const winEnd = Math.max(...entries.map((entry) => Math.max(
      entry.showEnter ? entry.start + entry.span : Number.NEGATIVE_INFINITY,
      entry.showExit ? entry.exitStart + entry.exitSpan : Number.NEGATIVE_INFINITY,
    )));
    const pad = Math.max(140, (winEnd - winStart) * 0.16);
    const start = winStart - pad;
    const span = Math.max(1, winEnd - winStart + pad * 2);
    graphWindow = { start, span };
    const plotW = GRAPH_W - GP.left - GP.right;
    const plotH = GRAPH_H - GP.top - GP.bottom;
    const xOf = (ms: number): number => GP.left + ((ms - start) / span) * plotW;
    const yOf = (value: number): number => GP.top + (1 - (value - GV_MIN) / (GV_MAX - GV_MIN)) * plotH;

    const svg = svgNode('svg', {
      class: 'anim-graph-svg',
      viewBox: `0 0 ${GRAPH_W} ${GRAPH_H}`,
      preserveAspectRatio: 'none',
    });
    for (const value of [0, 0.5, 1]) {
      svg.append(svgNode('line', {
        class: value === 1 ? 'anim-graph-grid is-emph' : 'anim-graph-grid',
        x1: GP.left, x2: GRAPH_W - GP.right, y1: yOf(value), y2: yOf(value),
      }));
      const text = svgNode('text', { class: 'anim-graph-tick', x: GP.left - 8, y: yOf(value) + 3, 'text-anchor': 'end' });
      text.textContent = value === 1 ? '100%' : `${value * 100}%`;
      svg.append(text);
    }
    const steps = [100, 200, 500, 1000, 2000, 5000];
    const step = steps.find((value) => span / value <= 6) ?? 10000;
    for (let at = Math.ceil(start / step) * step; at <= start + span; at += step) {
      const x = xOf(at);
      if (x < GP.left - 1 || x > GRAPH_W - GP.right + 1) continue;
      svg.append(svgNode('line', { class: 'anim-graph-grid', x1: x, x2: x, y1: GP.top, y2: GRAPH_H - GP.bottom }));
      const label = svgNode('text', { class: 'anim-graph-tick', x: x + 3, y: GRAPH_H - GP.bottom + 14 });
      label.textContent = clock(at);
      svg.append(label);
    }

    const focusPhase: 'enter' | 'exit' = graphFocus.endsWith('|exit') ? 'exit' : 'enter';
    const focusPreset = graphFocus.split('|')[0];

    const drawCurveAt = (
      presetId: string,
      phase: 'enter' | 'exit',
      from: number,
      length: number,
      focused: boolean,
    ): void => {
      const curve = curveOf(presetId, phase);
      const isFocus = focused || (presetId === focusPreset && phase === focusPhase);
      /*
       * 图里只画这条曲线本身，不把弹簧叠进来：
       * 弹簧是「曲线走完之后」的收尾，混在同一条线上会变成一条来回摆的怪线；
       * 它的强弱看下面四根滑杆和预览即可。
       */
      const value0 = evaluateCurve(curve);
      let path = '';
      const samples = 96;
      for (let index = 0; index <= samples; index += 1) {
        const t = index / samples;
        const value = value0(t);
        path += `${index === 0 ? 'M' : 'L'}${xOf(from + t * length).toFixed(1)} ${yOf(value).toFixed(1)}`;
      }
      svg.append(svgNode('path', {
        class: `anim-graph-curve is-${phase}${isFocus ? ' is-focus' : ' is-muted'}`,
        d: path,
      }));
    };
    /*
     * 屏幕上永远只有「正在调的那一条」曲线：
     * 整条窗口铺满横轴，形状＝聚焦预设的入场或出场曲线（弹簧也算进去）。
     * 关键帧只作为竖线标在时间位置上，不再各画一段，避免选多了满屏短线。
     */
    const shown = entries.find((entry) => entry.id === graphFocusEntry) ?? entries[0];
    if (shown) {
      const curvePhase: 'enter' | 'exit' = shown.showExit && !shown.showEnter ? 'exit' : 'enter';
      const curvePreset = curvePhase === 'exit' ? shown.exitPresetId : shown.presetId;
      graphFocus = `${curvePreset}|${curvePhase}`;
      const curveFrom = curvePhase === 'exit' ? shown.exitStart : shown.start;
      const curveSpan = curvePhase === 'exit' ? shown.exitSpan : shown.span;
      drawCurveAt(curvePreset, curvePhase, curveFrom, curveSpan, true);
      for (const entry of entries) {
        const at = curvePhase === 'exit' ? entry.exitStart : entry.start;
        const line = svgNode('line', {
          class: `anim-graph-guide${entry.id === shown.id ? ' is-focus' : ''}`,
          x1: xOf(at).toFixed(1),
          x2: xOf(at).toFixed(1),
          y1: GP.top,
          y2: GRAPH_H - GP.bottom,
        });
        svg.append(line);
      }
    }

    for (const entry of entries) {
      const isFocus = entry.presetId === focusPreset;
      const items: Array<['enterStart' | 'enterEnd' | 'exitStart' | 'exitEnd', number, string]> = [
        ['enterStart', entry.start, ''],
        ['enterEnd', entry.start + entry.span, ' is-out'],
        ['exitStart', entry.exitStart, ' is-exit'],
        ['exitEnd', entry.exitStart + entry.exitSpan, ' is-exit is-out'],
      ];
      for (const [kind, at, cls] of items) {
        const x = xOf(at);
        const dot = svgNode('rect', {
          class: `anim-graph-key${cls}${isFocus ? ' is-focus' : ''}`,
          x: x - 4.5,
          y: yOf(1) - 4.5,
          width: 9,
          height: 9,
          transform: `rotate(45 ${x} ${yOf(1)})`,
        });
        svg.append(dot);
        dot.addEventListener('pointerdown', (event) => {
          graphFocusEntry = entry.id;
          graphFocus = `${kind === 'exitStart' || kind === 'exitEnd' ? entry.exitPresetId : entry.presetId}|${kind === 'exitStart' || kind === 'exitEnd' ? 'exit' : 'enter'}`;
          beginGraphKeyDrag(event, entry, kind, svg);
        });
      }
    }

    const focusEntry = entries.find((entry) => (focusPhase === 'enter' ? entry.presetId : entry.exitPresetId) === focusPreset) ?? entries[0];
    const focusCurve = curveOf(focusPreset, focusPhase);
    if (graphEditable && !isElasticCurve(focusCurve)) {
      const cubic = focusCurve as [number, number, number, number];
      const baseFrom = focusPhase === 'enter' ? focusEntry.start : focusEntry.exitStart;
      const baseLen = focusPhase === 'enter' ? focusEntry.span : focusEntry.exitSpan;
      const handles: Array<['x1' | 'x2', number, number]> = [['x1', cubic[0], cubic[1]], ['x2', cubic[2], cubic[3]]];
      for (const [key, xValue, yValue] of handles) {
        const id = `${focusPreset}|${focusPhase}|${key}`;
        const x = xOf(baseFrom + xValue * baseLen);
        const y = yOf(yValue);
        /*
         * 控制臂要从曲线的两个端点长出来：起点在 (0,0)、终点在 (1,1)。
         * 之前两条都从 y=1 画出去，起点那条看起来像悬在半空。
         */
        svg.append(svgNode('line', {
          class: 'anim-graph-arm',
          x1: xOf(key === 'x1' ? baseFrom : baseFrom + baseLen),
          y1: key === 'x1' ? yOf(0) : yOf(1),
          x2: x,
          y2: y,
        }));
        const dot = svgNode('circle', {
          class: `anim-graph-handle${graphHandles.has(id) ? ' is-selected' : ''}`,
          cx: x,
          cy: y,
          r: 8,
          'data-handle': id,
        });
        svg.append(dot);
        dot.addEventListener('pointerdown', (event) => beginHandleDrag(event, id, svg));
        /*
         * 加一圈看不见的大命中区：8px 的圆点太难点，鼠标稍微偏一点就抓空，
         * 感觉像「拖不动」。20px 半径内都算抓住这颗手柄。
         */
        const hit = svgNode('circle', { class: 'anim-graph-hit', cx: x, cy: y, r: 20 });
        svg.append(hit);
        hit.addEventListener('pointerdown', (event) => beginHandleDrag(event, id, svg));
      }
    }

    const chipRow = h('div', { class: 'anim-graph-chips' });
    for (const [id, label] of chips) {
      const chip = h('button', {
        class: `ts-pick-btn${id === graphFocus ? ' is-on' : ''}`,
        type: 'button',
        text: label,
        title: '聚焦这一套的曲线并调它',
      });
      chip.onclick = () => {
        graphFocus = id;
        graphHandles.clear();
        paintGraph();
      };
      chipRow.append(chip);
    }
    const readout = h('span', {
      class: 'anim-graph-readout',
      text: `${isElasticCurve(focusCurve) ? '弹簧' : '贝塞尔'} ${formatCurve(focusCurve)}`,
    });
    const reset = h('button', { class: 'ts-btn is-quiet', type: 'button', text: '重置这套曲线' });
    reset.onclick = () => {
      const nextCurves = { ...draft.curves };
      const current: { enter?: Curve; exit?: Curve } = { ...(nextCurves[focusPreset] ?? {}) };
      delete current[focusPhase];
      if (current.enter || current.exit) nextCurves[focusPreset] = current;
      else delete nextCurves[focusPreset];
      apply({ ...draft, curves: nextCurves });
      graphHandles.clear();
      paintGraph();
    };
    graphHost.replaceChildren(
      h('div', { class: 'anim-graph-bar' },
        chipRow,
        h('span', {
          class: 'anim-graph-note',
          text: graphEditable
            ? `${entries.length} 个关键帧 · 实线入场、虚线出场 · 拖菱形改时机，框选或 Shift 点多个圆点一起改曲线`
            : `只读：这是选中关键帧的曲线。要改曲线，到右边的动效池里点选一套（池子只剩一个时曲线就归它调）`,
        })),
      svg,
      h('div', { class: 'anim-graph-bar' }, readout, reset));

    // 框选手柄：空白处拖一个框，松手后框里的圆点变选中；点空白＝清空。
    svg.addEventListener('pointerdown', (event) => {
      const target = event.target as Element | null;
      if (!target || target.closest('.anim-graph-handle, .anim-graph-key')) return;
      if (event.button !== 0) return;
      event.preventDefault();
      const startX = event.clientX;
      const startY = event.clientY;
      const box = h('div', { class: 'anim-tl-marquee' });
      document.body.append(box);
      let moved = false;
      const move = (ev: PointerEvent): void => {
        const dx = ev.clientX - startX;
        const dy = ev.clientY - startY;
        if (!moved && Math.abs(dx) < 4 && Math.abs(dy) < 4) return;
        moved = true;
        const left = Math.min(startX, ev.clientX);
        const top = Math.min(startY, ev.clientY);
        box.style.left = `${left}px`;
        box.style.top = `${top}px`;
        box.style.width = `${Math.abs(dx)}px`;
        box.style.height = `${Math.abs(dy)}px`;
      };
      const up = (): void => {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
        window.removeEventListener('pointercancel', up);
        const left = parseFloat(box.style.left || '0');
        const top = parseFloat(box.style.top || '0');
        const width = parseFloat(box.style.width || '0');
        const height = parseFloat(box.style.height || '0');
        box.remove();
        if (!moved) {
          graphHandles.clear();
          paintGraph();
          return;
        }
        graphHandles.clear();
        for (const dot of svg.querySelectorAll<SVGElement>('.anim-graph-handle')) {
          const r = dot.getBoundingClientRect();
          const hit = r.right >= left && r.left <= left + width && r.bottom >= top && r.top <= top + height;
          const id = dot.getAttribute('data-handle');
          if (hit && id) graphHandles.add(id);
        }
        paintGraph();
      };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
      window.addEventListener('pointercancel', up);
    });
    svg.addEventListener('click', (event) => {
      const handle = (event.target as Element | null)?.closest?.('.anim-graph-handle');
      if (!handle) return;
      const id = handle.getAttribute('data-handle');
      if (!id) return;
      if (event.shiftKey) {
        if (graphHandles.has(id)) graphHandles.delete(id);
        else graphHandles.add(id);
      } else {
        graphHandles.clear();
        graphHandles.add(id);
      }
      paintGraph();
    });
  };
  graphHooks.paint = (): void => {
    paintGraph();
    paintSelection();
  };

  /*
   * 左栏下半区：时间轴是常驻的，曲线是按需切出来的另一面。
   * 切换按钮就压在时间轴上方，不占右侧设置的位置。
   */
  const stageTabs = h('div', { class: 'anim-stage-tabs ts-seg' });
  const stageButtons = new Map<'timeline' | 'curve', HTMLElement>();
  for (const [view, label, title] of [
    ['timeline', '时间轴', '看整首的出入排布，调逐字延迟'],
    ['curve', '曲线', '调这一套动效的运动曲线与收尾弹性'],
  ] as const) {
    const button = h('button', {
      class: 'ts-seg-btn',
      type: 'button',
      text: label,
      title,
    });
    button.onclick = () => {
      stageView = view;
      if (view === 'curve' && selectedPhase) selectCurve(selectedPhase);
      else paintStage();
    };
    stageButtons.set(view, button);
    stageTabs.append(button);
  }
  const curveStack = h('div', { class: 'anim-curves' },
    stageTabs,
    h('div', { class: 'anim-curve-pair' },
      h('div', { class: 'anim-graph-head' }, h('span', { text: '图层' }), h('span', { text: '时间进度（%）' })),
      curveLayers,
      h('div', { class: 'anim-graph-area' },
        graphHost,
        h('div', { class: 'anim-graph-detail' }, curveEnter, curveExit))),
    timelineHost);
  /*
   * 右侧顶部：选中的关键帧用的是哪一套入场、哪一套出场。
   * 点胶囊就聚焦到那张曲线，等于「看它是怎么动的」。
   */
  const selectionHost = h('div', { class: 'anim-selection' });
  const paintSelection = (): void => {
    /*
     * 这里只列「真正被选中的那几枚关键帧」：
     * 同一个字同时选了入场和出场，就一行里给两枚胶囊；
     * 不再把曲线图里的每条曲线都搬过来，免得看着像一堆不相干的东西。
     */
    type Row = { line: number; glyph: number; isLine: boolean; enter: boolean; exit: boolean };
    const map = new Map<string, Row>();
    for (const row of selectionRows) map.set(`${row.line}:${row.isLine ? 'line' : row.glyph}`, row);
    if (map.size === 0) {
      selectionHost.replaceChildren(h('p', { class: 'ts-hint', text: '在时间轴里点选关键帧，这里会显示它用的入场与出场效果。' }));
      return;
    }
    const linesNow = timelineSong?.lines ?? [];
    const presetOf = (row: Row, phase: 'enter' | 'exit'): string => {
      if (row.isLine) return phase === 'enter' ? textBetaPresetFor(draft, 0) : textBetaExitPresetFor(draft, 0);
      return phase === 'enter' ? textBetaPresetFor(draft, row.glyph) : textBetaExitPresetFor(draft, row.glyph);
    };
    const rows = [...map.values()].slice(0, 8).map((row) => {
      const source = linesNow[row.line];
      const chars = source ? Array.from((source.text ?? '').trim()) : [];
      const ch = row.glyph >= 0 ? (chars[row.glyph] ?? '') : '';
      const title = row.isLine
        ? `第 ${row.line + 1} 句 · 整句`
        : `第 ${row.line + 1} 句 · ${row.glyph + 1}${ch === ' ' ? '␣' : ch}`;
      const pick = (phase: 'enter' | 'exit'): HTMLElement => {
        const presetId = presetOf(row, phase);
        const label = textPresetById(presetId).label;
        const button = h('button', {
          class: `ts-pick-btn${graphFocus === `${presetId}|${phase}` ? ' is-on' : ''}`,
          type: 'button',
          text: `${phase === 'enter' ? '入' : '出'} ${label}`,
          title: '在曲线图里看这一套',
        });
        button.onclick = () => {
          graphFocus = `${presetId}|${phase}`;
          stageView = 'curve';
          paintStage();
        };
        return button;
      };
      return h('div', { class: 'anim-selection-row' },
        h('span', { class: 'anim-selection-name', text: title }),
        h('span', { class: 'anim-selection-picks' },
          row.enter ? pick('enter') : null,
          row.exit ? pick('exit') : null));
    });
    selectionHost.replaceChildren(
      h('div', { class: 'anim-selection-head' },
        h('span', { text: `选中 ${selectedKeys.size} 枚关键帧 · ${map.size} 个字位` }),
        h('span', { class: 'anim-selection-hint', text: '点胶囊看曲线' })),
      ...rows,
      map.size > 8 ? h('p', { class: 'ts-hint', text: `还有 ${map.size - 8} 个字位没列出来` }) : h('span', {}));
  };
  const rightStack = h('div', { class: 'anim-right' }, selectionHost);
  const railButtons = new Map<string, HTMLElement>();
  const paintSection = (): void => {
    for (const item of SECTIONS) {
      rightEls[item.key].classList.toggle('is-on', item.key === section);
      railButtons.get(item.key)?.setAttribute('aria-selected', String(item.key === section));
      railButtons.get(item.key)?.classList.toggle('is-on', item.key === section);
    }
    subtitle.textContent = SECTIONS.find((item) => item.key === section)?.hint ?? '';
    // 切分区时顺手把左栏下半区带到对应的那一面，但按钮始终能手动改回来。
    if (section === 'timeline') stageView = 'timeline';
    else if (section === 'curve') stageView = 'curve';
    paintStage();
  };
  const paintStage = (): void => {
    const timelineOn = stageView === 'timeline';
    curveStack.classList.toggle('is-timeline', timelineOn);
    timelineHost.classList.toggle('is-on', timelineOn);
    stageButtons.get('timeline')?.classList.toggle('is-on', timelineOn);
    stageButtons.get('curve')?.classList.toggle('is-on', !timelineOn);
    if (timelineOn) timelineHooks.paint?.();
    else graphHooks.paint?.();
  };
  for (const item of SECTIONS) {
    const button = h('button', {
      class: 'anim-rail-btn',
      type: 'button',
      text: item.label,
      title: item.hint,
      role: 'tab',
    });
    button.onclick = () => {
      section = item.key;
      paintSection();
    };
    railButtons.set(item.key, button);
    rail.append(button);
    rightStack.append(rightEls[item.key]);
  }

  root.append(
    h('div', { class: 'anim-top' },
      h('div', { class: 'anim-head-text' },
        h('div', { class: 'anim-title', text: 'BETA 歌词动效' }),
        subtitle),
      h('div', { class: 'anim-top-actions' }, undoBtn, redoBtn, reset, done, exit)),
    h('div', { class: 'anim-main' },
      h('div', { class: 'anim-left' },
        h('div', { class: 'anim-preview' }, previewCol),
        curveStack),
      h('div', { class: 'anim-inspector' },
        h('div', { class: 'anim-region-title', text: '参数设置' }), rail, rightStack)),
  );

  document.body.append(root);
  paintSection();
  opened = root;
  document.addEventListener('keydown', key, true);
  exit.focus();
}
