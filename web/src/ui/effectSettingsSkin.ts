/**
 * 歌词效果设置面板统一皮肤。
 *
 * 其它效果面板（房间、黑胶、唱片、花语、时之狭间、世界设置等）原本各自用
 * `.ts-row` + 原生 range 滑杆拼右栏。这里不改各面板的业务逻辑，只在面板挂载后
 * 把每一行升级成与 AM 样式设置一致的卡片 + 无级步进数值胶囊：
 *   · 数值行：原生的 input[type=range] 仍留在 DOM 中驱动全部回调，只隐藏外观；
 *     ± 按钮与数值拖动/输入最终都是写回原生 input 并派发 input 事件；
 *   · 分段 / 颜色 / 文本行：打开面板时记录初始状态，改动后卡片高亮，「复位」还原；
 *   · 面板重绘（例如切换预设）后由 MutationObserver 自动给新节点套皮肤。
 */
import '../styles/effect-settings-skin.css';

const SKIP_SHEETS = '.amx-sheet, #am-settings';
const AUTO_HINT_RANGE = '拖动数值可无极调节，单击数值可直接输入；复位会回到默认值。';
const AUTO_HINT_CHOICE = '点击切换选项；改动后卡片会高亮，点「复位」即可还原。';
const AUTO_HINT_COLOR = '点击色块选择颜色；复位会回到打开面板时的颜色。';
const AUTO_HINT_TEXT = '修改后生效；复位会回到打开面板时的内容。';
/** 这些 input 不承载可复位参数：文件选择、隐藏域、按钮类与原生滑杆。 */
const IGNORED_INPUT_TYPES = new Set(['file', 'hidden', 'button', 'submit', 'reset', 'image', 'range']);

type FxRow = HTMLElement & { __fxSync?: () => void };

interface InputBinding {
  el: HTMLInputElement | HTMLSelectElement;
  value: string;
  checked: boolean;
}

interface SegBinding {
  buttons: HTMLButtonElement[];
  active: number;
}

function decimalsOf(text: string): number {
  const dot = text.indexOf('.');
  return dot < 0 ? 0 : text.length - dot - 1;
}

function stepRound(value: number, step: number, origin: number): number {
  if (!Number.isFinite(step) || step <= 0) return value;
  const k = Math.round((value - origin) / step);
  return origin + k * step;
}

function activeSegIndex(buttons: HTMLButtonElement[]): number {
  return buttons.findIndex((button) =>
    button.classList.contains('is-on')
    || button.getAttribute('aria-checked') === 'true'
    || button.getAttribute('aria-pressed') === 'true');
}

/** 每行统一的长相是一个 `.ts-row-head`（标签 + 复位）；旧面板缺 head 时补一个。 */
function ensureHead(row: HTMLElement): HTMLElement {
  const existing = row.querySelector<HTMLElement>(':scope > .ts-row-head');
  if (existing) return existing;
  const head = document.createElement('div');
  head.className = 'ts-row-head';
  const label = row.querySelector<HTMLElement>(':scope > .ts-label');
  if (label) {
    label.before(head);
    head.append(label);
  } else {
    row.prepend(head);
  }
  return head;
}

function addFallbackHint(row: HTMLElement, text: string): void {
  if (row.querySelector(':scope > .ts-hint')) return;
  const hint = document.createElement('div');
  hint.className = 'ts-hint fx-auto-hint';
  hint.textContent = text;
  row.append(hint);
}

function enhanceRange(row: HTMLElement, input: HTMLInputElement, head: HTMLElement): void {
  row.classList.add('fx-range');
  const label = row.querySelector('.ts-label')?.textContent?.trim() || input.getAttribute('aria-label') || '数值';
  const minus = document.createElement('button');
  minus.type = 'button';
  minus.className = 'fx-step fx-step-minus';
  minus.textContent = '−';
  minus.setAttribute('aria-label', '减小' + label);
  const val = document.createElement('button');
  val.type = 'button';
  val.className = 'fx-val';
  val.textContent = '—';
  val.title = '左右拖动调节 · 点击输入数值';
  const plus = document.createElement('button');
  plus.type = 'button';
  plus.className = 'fx-step fx-step-plus';
  plus.textContent = '+';
  plus.setAttribute('aria-label', '增大' + label);
  const pill = document.createElement('div');
  pill.className = 'fx-pill';
  pill.append(minus, val, plus);
  if (head.nextSibling) row.insertBefore(pill, head.nextSibling);
  else row.append(pill);
  // 每张数值卡片都带自己的「复位」按钮：优先回到面板声明的默认值
  // （data-fx-default），没有声明的面板则回到打开面板时的值。
  const openedValue = input.valueAsNumber;
  const reset = document.createElement('button');
  reset.type = 'button';
  reset.className = 'fx-reset';
  reset.textContent = '复位';
  head.append(reset);

  const bounds = (): { min: number; max: number; step: number } => {
    let min = Number(input.min);
    let max = Number(input.max);
    let step = Number(input.step);
    if (!Number.isFinite(min)) min = 0;
    if (!Number.isFinite(max) || max <= min) max = min + 100;
    if (!Number.isFinite(step) || step <= 0) step = 1;
    return { min, max, step };
  };
  const current = (): number => {
    const { min } = bounds();
    const n = input.valueAsNumber;
    return Number.isFinite(n) ? n : min;
  };
  const defaultNumber = (): number => {
    const raw = input.dataset.fxDefault;
    const declared = raw !== undefined && raw !== '' ? Number(raw) : NaN;
    if (Number.isFinite(declared)) return declared;
    return Number.isFinite(openedValue) ? openedValue : bounds().min;
  };
  const apply = (raw: number, typed = false): void => {
    if (input.disabled || !Number.isFinite(raw)) return;
    // Grow opt-in ranges before writing the new value so native inputs don't clip it.
    const expand = input.dataset.fxExpand;
    if (expand && input.step === 'any') {
      if (expand === 'positive' && raw <= 0) { sync(); return; }
      const n = expand === 'signed' ? raw : Math.max(0, raw);
      const next = typed ? n : Number(n.toFixed(2));
      if (next < Number(input.min)) input.min = String(Math.floor(next));
      if (next > Number(input.max)) input.max = String(Math.ceil(next));
      if (next !== input.valueAsNumber) {
        input.value = String(next);
        input.dispatchEvent(new Event('input', { bubbles: true }));
      }
      sync();
      return;
    }
    const { min, max, step } = bounds();
    let next = Math.min(max, Math.max(min, raw));
    next = stepRound(next, step, min);
    const digits = Math.min(6, Math.max(decimalsOf(String(step)), 0));
    next = Number(next.toFixed(digits));
    next = Math.min(max, Math.max(min, next));
    if (String(next) !== input.value) {
      input.value = String(next);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }
    sync();
  };

  let escGuard: ((event: KeyboardEvent) => void) | null = null;
  let finishing = false;
  const finishEdit = (editor: HTMLInputElement, commit: boolean): void => {
    if (finishing) return;
    finishing = true;
    try {
      if (escGuard) {
        window.removeEventListener('keydown', escGuard, true);
        escGuard = null;
      }
      const connected = editor.isConnected;
      // 先把编辑框从胶囊里摘掉再提交：sync() 见到编辑框会提前返回，不摘掉的话
      // 卡片不会刷新数值、高亮和复位状态。摘除会触发 blur，finishing 防止重入。
      if (editor.parentElement === val) val.replaceChildren();
      else if (connected) editor.remove();
      if (!connected) return;
      const raw = parseFloat(editor.value.replace(',', '.'));
      if (commit && Number.isFinite(raw)) apply(raw, true);
      else sync();
    } finally {
      finishing = false;
    }
  };
  const openEditor = (): void => {
    if (input.disabled) return;
    const cur = current();
    const editor = document.createElement('input');
    editor.className = 'fx-edit';
    editor.type = 'text';
    editor.inputMode = 'decimal';
    editor.value = String(cur);
    editor.setAttribute('aria-label', '输入' + label);
    val.replaceChildren(editor);
    editor.focus({ preventScroll: true });
    editor.select();
    // 面板的 Esc 关闭监听挂在 document 捕获阶段；这里在 window 捕获阶段先截住，
    // 让 Esc 只取消本次数值编辑，不关闭整个设置面板。
    escGuard = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopImmediatePropagation();
      finishEdit(editor, false);
    };
    window.addEventListener('keydown', escGuard, true);
    editor.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        event.stopPropagation();
        finishEdit(editor, true);
      }
    });
    editor.addEventListener('blur', () => finishEdit(editor, true));
  };

  minus.addEventListener('click', () => apply(current() - bounds().step));
  plus.addEventListener('click', () => apply(current() + bounds().step));
  reset.addEventListener('click', () => apply(defaultNumber()));

  let drag: { pointerId: number; x: number; start: number; moved: boolean } | null = null;
  val.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || input.disabled) return;
    drag = { pointerId: event.pointerId, x: event.clientX, start: current(), moved: false };
    try {
      val.setPointerCapture(event.pointerId);
    } catch {
      /* 忽略 */
    }
    event.preventDefault();
  });
  val.addEventListener('pointermove', (event) => {
    if (!drag || drag.pointerId !== event.pointerId) return;
    const dx = event.clientX - drag.x;
    if (Math.abs(dx) > 2) drag.moved = true;
    if (!drag.moved) return;
    const { min, max } = bounds();
    // 和 AM 数值胶囊同样的手感：横向 240px 走完整个量程；按住 Shift 细调四倍。
    const span = (max - min) * (event.shiftKey ? 0.25 : 1);
    apply(drag.start + (dx / 240) * span);
    val.classList.add('is-scrubbing');
  });
  const endDrag = (event: PointerEvent): void => {
    if (!drag || drag.pointerId !== event.pointerId) return;
    const wasMoved = drag.moved;
    drag = null;
    val.classList.remove('is-scrubbing');
    try {
      val.releasePointerCapture(event.pointerId);
    } catch {
      /* 忽略 */
    }
    if (!wasMoved && event.type === 'pointerup') openEditor();
  };
  val.addEventListener('pointerup', endDrag);
  val.addEventListener('pointercancel', endDrag);

  const sync = (): void => {
    if (val.querySelector('input')) return;
    const unit = input.dataset.fxUnit;
    const shown = row.querySelector('.ts-value')?.textContent?.trim();
    const number = current();
    const text = unit
      ? String(Number((Math.abs(number) < 1e-9 ? 0 : number).toFixed(2))) + unit
      : shown && shown.length
        ? shown
        : input.getAttribute('aria-valuetext') || input.value;
    if (val.textContent !== text) val.textContent = text;
    const long = text.length > 9;
    if (val.classList.contains('is-long') !== long) val.classList.toggle('is-long', long);
    const disabled = input.disabled;
    row.classList.toggle('is-disabled', disabled);
    // 只在真正变化时才写 disabled：MutationObserver 正在监听 disabled 属性，
    // 每帧无脑赋同一个值也会再次触发观察回调，形成死循环。
    if (minus.disabled !== disabled) minus.disabled = disabled;
    if (plus.disabled !== disabled) plus.disabled = disabled;
    if (val.disabled !== disabled) val.disabled = disabled;
    const defaultAt = defaultNumber();
    const atDefault = input.dataset.fxExpand ? current() === defaultAt : Math.abs(current() - defaultAt) <= Math.max(bounds().step * 0.25, 1e-9);
    row.classList.toggle('is-modified', !atDefault);
    const resetDisabled = disabled || atDefault;
    if (reset.disabled !== resetDisabled) reset.disabled = resetDisabled;
    const hasDeclaredDefault = input.dataset.fxDefault !== undefined && input.dataset.fxDefault !== '';
    reset.title = atDefault ? '当前已是默认值' : hasDeclaredDefault ? '复位到默认值' : '撤销本项修改';
    val.setAttribute('aria-label', label + '，当前 ' + text);
  };

  (row as FxRow).__fxSync = sync;
  sync();
}

/**
 * 非数值行（分段 / 颜色 / 文本 / 下拉）：打开面板时的状态就是「默认」，
 * 之后任一控件偏离它，卡片高亮、复位可用；点复位写回原值并照常派发事件。
 */
function enhanceChoiceRow(row: HTMLElement, head: HTMLElement): void {
  const inputs: (HTMLInputElement | HTMLSelectElement)[] = [];
  for (const el of Array.from(row.querySelectorAll<HTMLInputElement | HTMLSelectElement>('input, select'))) {
    if (el.closest('.ts-row') !== row) continue;
    if (el instanceof HTMLInputElement && IGNORED_INPUT_TYPES.has(el.type)) continue;
    inputs.push(el);
  }
  const segBindings: SegBinding[] = [];
  let restorable = true;
  for (const seg of Array.from(row.querySelectorAll<HTMLElement>('.ts-seg'))) {
    if (seg.closest('.ts-row') !== row) continue;
    const buttons = Array.from(seg.querySelectorAll<HTMLButtonElement>(':scope > .ts-seg-btn'));
    if (!buttons.length) continue;
    const active = activeSegIndex(buttons);
    if (active < 0) {
      restorable = false;
      break;
    }
    segBindings.push({ buttons, active });
  }
  if (restorable && (inputs.length > 0 || segBindings.length > 0)) {
    // 颜色选择器从标题行挪到卡片主体，和数值胶囊、分段条同宽同高；
    // flow / wenflash 的裸 input[type=color] 顺手补上 .ts-color 包裹和十六进制文字。
    let colorSpan: HTMLElement | null = null;
    const colorHost = Array.from(head.children).find(
      (el): el is HTMLElement => el instanceof HTMLElement && (el.matches('.ts-color') || el.matches('input[type="color"]')),
    );
    if (colorHost) {
      let chip: HTMLElement;
      if (colorHost instanceof HTMLInputElement) {
        const input = colorHost;
        chip = document.createElement('label');
        chip.className = 'ts-color';
        colorSpan = document.createElement('span');
        colorSpan.className = 'ts-color-value';
        colorSpan.textContent = input.value.toUpperCase();
        input.replaceWith(chip);
        input.classList.remove('ts-color');
        chip.append(input, colorSpan);
      } else {
        chip = colorHost;
        chip.remove();
        colorSpan = chip.querySelector<HTMLElement>('.ts-color-value');
      }
      head.after(chip);
    }

    const reset = document.createElement('button');
    reset.type = 'button';
    reset.className = 'fx-reset';
    reset.textContent = '复位';
    head.append(reset);

    const inputBindings: InputBinding[] = inputs.map((el) => ({
      el,
      value: el.value,
      checked: el instanceof HTMLInputElement ? el.checked : false,
    }));
    const allDisabled = (): boolean => {
      const inputsOff = inputBindings.length === 0 || inputBindings.every((b) => b.el.disabled);
      const segsOff = segBindings.length === 0 || segBindings.every((s) => s.buttons.every((btn) => btn.disabled));
      return inputsOff && segsOff;
    };
    const sync = (): void => {
      let modified = false;
      for (const binding of inputBindings) {
        const el = binding.el;
        if (el instanceof HTMLInputElement && el.type === 'checkbox') {
          if (el.checked !== binding.checked) {
            modified = true;
            break;
          }
        } else if (el.value !== binding.value) {
          modified = true;
          break;
        }
      }
      if (!modified) {
        for (const binding of segBindings) {
          if (activeSegIndex(binding.buttons) !== binding.active) {
            modified = true;
            break;
          }
        }
      }
      if (colorSpan) {
        const color = inputBindings.find((b) => b.el instanceof HTMLInputElement && b.el.type === 'color');
        const hex = color ? (color.el as HTMLInputElement).value.toUpperCase() : '';
        if (hex && colorSpan.textContent !== hex) colorSpan.textContent = hex;
      }
      row.classList.toggle('is-modified', modified);
      const locked = row.classList.contains('is-disabled') || row.classList.contains('is-locked') || allDisabled();
      const resetDisabled = locked || !modified;
      if (reset.disabled !== resetDisabled) reset.disabled = resetDisabled;
      reset.title = modified ? '撤销本项修改' : '当前没有改动';
    };

    reset.addEventListener('click', () => {
      if (reset.disabled) return;
      for (const binding of inputBindings) {
        const el = binding.el;
        if (!el.isConnected) continue;
        if (el instanceof HTMLInputElement && el.type === 'checkbox') {
          if (el.checked !== binding.checked) {
            el.checked = binding.checked;
            el.dispatchEvent(new Event('input', { bubbles: true }));
            el.dispatchEvent(new Event('change', { bubbles: true }));
          }
        } else if (el.value !== binding.value) {
          el.value = binding.value;
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
        }
      }
      for (const binding of segBindings) {
        if (activeSegIndex(binding.buttons) === binding.active) continue;
        const target = binding.buttons[binding.active];
        if (target && target.isConnected && !target.disabled) target.click();
      }
      sync();
    });

    (row as FxRow).__fxSync = sync;

    if (inputBindings.some((b) => b.el instanceof HTMLInputElement && b.el.type === 'color') || colorHost) {
      addFallbackHint(row, AUTO_HINT_COLOR);
    } else if (inputBindings.length > 0) {
      addFallbackHint(row, AUTO_HINT_TEXT);
    } else {
      addFallbackHint(row, AUTO_HINT_CHOICE);
    }
    sync();
    return;
  }
  // 纯动作行（房间预设胶囊、选图按钮等）：只套卡片外壳，不做复位/高亮。
  row.classList.add('fx-action');
}

function enhanceRow(row: HTMLElement): void {
  if (row.dataset.fx === '1') return;
  row.dataset.fx = '1';
  const head = ensureHead(row);

  // flow 的曲线编辑器原本是「标题行（带重置按钮）+ 说明 + 画布」三个兄弟节点，
  // 这里把说明和画布收进同一张整行卡片，标题、重置与曲线不再分家。
  const directControl = ':scope > canvas, :scope > .fx-curve-wrap, :scope > input, :scope > select, :scope > textarea, :scope > .ts-seg, :scope > .room-preset-chips';
  if (!row.querySelector(directControl) && row.children.length === 1 && row.querySelector(':scope > .ts-row-head > button.ts-btn')) {
    const first = row.nextElementSibling;
    const second = first?.nextElementSibling ?? null;
    const wrap = first?.classList.contains('fx-curve-wrap')
      ? first
      : first?.classList.contains('ts-hint') && second?.classList.contains('fx-curve-wrap') ? second : null;
    if (wrap) {
      if (first !== wrap && first) row.append(first);
      row.append(wrap);
      row.classList.add('fx-curve-merged');
    }
  }

  // 只剩一个标签的占位行（零散的「辉光」小标题）不做卡片，退成与分组标题同款的小标题。
  const controlSelector = 'input:not([type="hidden"]), select, textarea, button, canvas, .ts-seg, .room-preset-chips, .ts-color';
  if (!row.querySelector(controlSelector)) {
    row.classList.add('fx-caption');
    return;
  }

  row.classList.add('fx-tile');
  if (row.querySelector(':scope > canvas, :scope > .fx-curve-wrap')) row.classList.add('fx-curve-tile', 'fx-wide');

  // 宽行：预设胶囊、下拉框、4 个以上 / 文字较长的分段选项、原生 is-wrap 分段条。
  const segButtons = Array.from(row.querySelectorAll<HTMLButtonElement>('.ts-seg-btn'));
  const segChars = segButtons.reduce((n, b) => n + (b.textContent?.trim().length || 0), 0);
  if (row.querySelector('.room-preset-chips, select') || segButtons.length >= 4 || segChars >= 11 || row.querySelector('.ts-seg.is-wrap')) {
    row.classList.add('fx-wide');
  }

  const range = row.querySelector<HTMLInputElement>(':scope > input.ts-range');
  if (range) {
    enhanceRange(row, range, head);
    addFallbackHint(row, AUTO_HINT_RANGE);
    return;
  }
  if (row.querySelector('.room-preset-chips')) {
    row.classList.add('fx-action');
    return;
  }
  enhanceChoiceRow(row, head);
}

/** group 直系的裸画布（flow 的曲线编辑器）包一层卡片外框，画布坐标仍按自身矩形计算。 */
function wrapStrayCanvases(root: HTMLElement): void {
  for (const canvas of Array.from(root.querySelectorAll<HTMLCanvasElement>('.ts-left .ts-group > canvas'))) {
    if (canvas.parentElement?.classList.contains('fx-curve-wrap')) continue;
    const wrap = document.createElement('div');
    wrap.className = 'fx-curve-wrap';
    canvas.replaceWith(wrap);
    wrap.append(canvas);
  }
}

function enhanceSheet(root: HTMLElement): void {
  if (root.matches(SKIP_SHEETS)) return;
  if (!root.classList.contains('fx-skin')) root.classList.add('fx-skin');
  wrapStrayCanvases(root);
  const rows = Array.from(root.querySelectorAll<FxRow>('.ts-left .ts-row'));
  for (const row of rows) enhanceRow(row);
  for (const row of rows) row.__fxSync?.();
}

function watchSheet(root: HTMLElement): void {
  if (root.dataset.fxWatched === '1') return;
  root.dataset.fxWatched = '1';
  enhanceSheet(root);
  let queued = false;
  let observer: MutationObserver | null = null;
  // Only the parameter column drives the skin. The preview transport below it
  // updates its clock every frame and must not wake the whole sheet observer.
  const left = root.querySelector<HTMLElement>('.ts-left') ?? root;
  const options: MutationObserverInit = {
    childList: true,
    subtree: true,
    characterData: true,
    attributes: true,
    attributeFilter: ['class', 'disabled', 'value', 'aria-checked', 'aria-pressed'],
  };
  const observe = (): void => {
    try {
      observer?.observe(left, options);
    } catch {
      /* The sheet may have been detached while a mutation was being flushed. */
    }
  };
  const flush = (): void => {
    queued = false;
    if (!root.isConnected) {
      observer?.disconnect();
      return;
    }
    observer?.disconnect();
    try {
      enhanceSheet(root);
    } finally {
      observe();
    }
  };
  const schedule = (): void => {
    if (queued) return;
    queued = true;
    queueMicrotask(flush);
  };
  // 有些控件只改了内部状态/属性而没有节点增删，靠事件监听补一次同步。
  left.addEventListener('input', schedule, true);
  left.addEventListener('change', schedule, true);
  left.addEventListener('click', schedule, true);
  observer = new MutationObserver(schedule);
  observe();
}

let installed = false;
/** 全局安装一次：监听所有歌词效果设置面板（`.sheet.text-sheet`，AM 面板除外）。 */
export function installEffectSettingsSkin(): void {
  if (installed) return;
  installed = true;
  const scan = (): void => {
    for (const sheet of Array.from(document.querySelectorAll<HTMLElement>('.sheet.text-sheet'))) {
      if (!sheet.matches(SKIP_SHEETS)) watchSheet(sheet);
    }
  };
  scan();
  const bodyObserver = new MutationObserver((mutations) => {
    for (const mutation of mutations) {
      for (const node of Array.from(mutation.addedNodes)) {
        if (!(node instanceof HTMLElement)) continue;
        if (node.matches('.sheet.text-sheet') && !node.matches(SKIP_SHEETS)) watchSheet(node);
        else {
          for (const sheet of Array.from(node.querySelectorAll<HTMLElement>('.sheet.text-sheet'))) {
            if (!sheet.matches(SKIP_SHEETS)) watchSheet(sheet);
          }
        }
      }
    }
  });
  bodyObserver.observe(document.body, { childList: true, subtree: true });
}
