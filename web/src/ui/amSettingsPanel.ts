/**
 * 「AM 样式」设置面板。
 *
 * 左侧是等比缩小的真实 AM 播放页预览（封面 + 歌词 + 播放条）；
 * 右侧沿用原来的「节奏 / 排版 / 背景 / 显示」分组与实时预览逻辑，
 * 但所有数字项统一换成截图里的「−  数值  ＋ / 复位」连续调节胶囊：
 * 连续点按、长按加速、Shift 细调、滚轮微调，点击数值可直接输入任意有限数值。
 * 面板本体使用软件自己的液态玻璃（.am-glass）与主题 token，不再自创配色。
 */
import { effectPreview } from './effectPreview';
import { installSettingsSections } from './settingsSections';
import { h, toast } from './dom';
import { AmStage } from './amStage';
import { playerState } from './player';
import type { LyricDoc } from './lyrics';
import { installLiquidGlass } from './liquidGlass';
import {
  amSettings,
  AM_SETTINGS_DEFAULT,
  AM_SETTINGS_RANGES,
  saveAmSettings,
  type AmSettings,
} from './amSettings';

const STAGE_W = 1600;
const LINE_MS = 3200;
const CYCLE_MS = LINE_MS * 4;

type RangeKey = (typeof AM_SETTINGS_RANGES)[number]['key'];
type ChoiceKey = 'showTrans' | 'showDots' | 'hotGold' | 'duetMode';

let opened: HTMLElement | null = null;

function buildPreviewDoc(): LyricDoc {
  const text = ['揺れる炭酸 飲み干したら', 'サヨナラしましょう', '思想が乾いた私', '何処が神様なんでしょう'];
  const trans = ['将晃起气泡的碳酸饮料一饮而尽后', '便让我们就此别过吧', '思想枯竭的我', '到底哪里还算得上神明啊'];
  return {
    kind: 'yrc',
    trackKey: 'am-settings-preview',
    lines: text.map((line, index) => {
      const start = index * LINE_MS;
      const chars = Array.from(line);
      const unit = Math.floor((LINE_MS - 260) / Math.max(1, chars.length));
      // 预览里专门留一个长音词，长音辉光才看得出变化。
      const words = index === 1
        ? [
            { text: 'サヨナラ', startMs: start, endMs: start + 1400 },
            { text: 'しましょう', startMs: start + 1400, endMs: start + 3000 },
          ]
        : chars.map((char, i) => ({
            text: char,
            startMs: start + i * unit,
            endMs: start + i * unit + unit,
          }));
      return {
        timeMs: start,
        durationMs: LINE_MS - 120,
        text: line,
        translation: trans[index],
        words,
      };
    }),
  };
}

/** 保留有效数字、去掉多余的尾零；极大/极小值退回科学计数，不丢精度。 */
function fmt(value: number, digits: number): string {
  if (!Number.isFinite(value)) return '—';
  if (value === 0) return '0';
  const abs = Math.abs(value);
  if (abs >= 1e12 || abs < 10 ** (-Math.max(2, digits))) return String(Number(value.toPrecision(6)));
  const text = value.toFixed(Math.min(8, Math.max(2, digits)));
  return text.replace(/\.?0+$/, '');
}

function formatValue(key: RangeKey, value: number, unit: string): string {
  if (key === 'activeRatio') return `${fmt(value * 100, 2)}%`;
  if (key === 'bgSpin') return value <= 0 ? '静止' : `${fmt(value, 2)}s/圈`;
  if (unit === 'ms') return `${fmt(value, 2)}ms`;
  if (unit === 'px') return `${fmt(value, 2)}px`;
  if (unit === 'em') return `${fmt(value, 3)}em`;
  if (unit === 's') return `${fmt(value, 2)}s`;
  if (unit === '×') return `${fmt(value, 4)}×`;
  return `${fmt(value, 4)}${unit}`;
}

export function openAmSettingsSheet(): void {
  if (opened) return;
  const previousFocus = document.activeElement as HTMLElement | null;
  let draft: AmSettings = amSettings();
  let disposed = false;
  let glassDispose: (() => void) | undefined;

  let doc = buildPreviewDoc();
  const timeline = effectPreview(
    { ...doc, title: 'AM', album: '', artist: '', coverUrl: '', lyricOffsetMs: 0, durationMs: CYCLE_MS },
    'advance',
  );
  const stage = new AmStage();
  stage.root.inert = true;
  stage.activate();
  const stageHost = h('div', { class: 'am-set-scale' }, stage.root);
  const frame = h('div', { class: 'am-set-frame amx-frame' }, stageHost);

  const paintScale = (): void => {
    const width = frame.clientWidth || 640;
    const height = frame.clientHeight || 360;
    // 面板刚挂载 / 动画期间可能先量到退化尺寸，忽略它，等布局稳定后的测量。
    if (width < 120 || height < 80) return;
    stageHost.style.setProperty('--am-preview-scale', String(Math.min(width / STAGE_W, height / 900)));
  };
  const scaleObserver = new ResizeObserver(paintScale);
  scaleObserver.observe(frame);
  paintScale();

  let applied: AmSettings | undefined;
  const paintStage = (): void => {
    if (applied !== draft) {
      stage.setSettings(draft);
      applied = draft;
    }
    // 示例歌词 / 时长未知的实时歌曲都要有确定的偏移与总时长：否则时钟与进度条会停在 0:00 / -0:00。
    const offset = Number.isFinite(timeline.song.lyricOffsetMs) ? timeline.song.lyricOffsetMs : 0;
    const lastLine = timeline.song.lines.at(-1);
    const fallbackDuration = lastLine
      ? Math.max(CYCLE_MS, lastLine.timeMs + (lastLine.durationMs || LINE_MS) + 600)
      : CYCLE_MS;
    const duration = Number.isFinite(timeline.song.durationMs) && timeline.song.durationMs > 0
      ? timeline.song.durationMs
      : fallbackDuration;
    stage.update(
      doc,
      timeline.position + offset,
      duration,
      timeline.playing,
      playerState().track ?? null,
      offset,
    );
  };

  type RangeRow = { row: HTMLElement; value: HTMLButtonElement; reset: HTMLButtonElement };
  type ChoiceRow = { row: HTMLElement; buttons: HTMLButtonElement[]; reset: HTMLButtonElement };
  const rangeRows = new Map<RangeKey, RangeRow>();
  const choiceRows = new Map<ChoiceKey, ChoiceRow>();

  const changedCount = (): number => {
    let n = 0;
    for (const meta of AM_SETTINGS_RANGES) if (draft[meta.key] !== AM_SETTINGS_DEFAULT[meta.key]) n++;
    for (const key of choiceRows.keys()) if (draft[key] !== AM_SETTINGS_DEFAULT[key]) n++;
    return n;
  };
  const status = h('div', { class: 'ts-foot-status' });
  const updateStatus = (): void => {
    const n = changedCount();
    status.textContent = n > 0
      ? `已修改 ${n} 项 · 预览实时生效，保存后写入播放页`
      : '拖动数值即可增减（Shift 细调）· 点击可直接输入 · 取消不会改动原设置';
    resetAll.disabled = n === 0;
  };

  const refreshRange = (key: RangeKey): void => {
    const meta = AM_SETTINGS_RANGES.find((item) => item.key === key);
    const item = rangeRows.get(key);
    if (!meta || !item) return;
    const text = formatValue(key, draft[key], meta.unit);
    item.value.textContent = text;
    item.value.classList.toggle('is-long', text.length > 8);
    const modified = draft[key] !== AM_SETTINGS_DEFAULT[key];
    item.row.classList.toggle('is-modified', modified);
    item.reset.disabled = !modified;
  };

  const syncChoice = (key: ChoiceKey): void => {
    const item = choiceRows.get(key);
    if (!item) return;
    const current = String(draft[key]);
    for (const btn of item.buttons) btn.classList.toggle('is-on', btn.dataset.value === current);
    const modified = draft[key] !== AM_SETTINGS_DEFAULT[key];
    item.row.classList.toggle('is-modified', modified);
    item.reset.disabled = !modified;
  };

  const applyRange = (key: RangeKey, next: number): void => {
    if (!Number.isFinite(next)) return;
    draft = { ...draft, [key]: next };
    refreshRange(key);
    updateStatus();
    paintStage();
  };

  const rangeRow = (key: RangeKey): HTMLElement => {
    const meta = AM_SETTINGS_RANGES.find((item) => item.key === key);
    if (!meta) return h('div');
    const valueBtn = h('button', {
      class: 'amx-val',
      type: 'button',
      title: '左右拖动增减（Shift 细调），点击直接输入任意数值',
      'aria-label': `${meta.label}，当前 ${formatValue(key, draft[key], meta.unit)}，左右拖动增减或点击输入数值`,
      text: formatValue(key, draft[key], meta.unit),
    }) as HTMLButtonElement;
    const minus = h('button', {
      class: 'amx-step', type: 'button', text: '−', title: '减小（按住连续调节，Shift 细调，滚轮微调）',
      'aria-label': `${meta.label} 减小`,
    }) as HTMLButtonElement;
    const plus = h('button', {
      class: 'amx-step', type: 'button', text: '+', title: '增大（按住连续调节，Shift 细调，滚轮微调）',
      'aria-label': `${meta.label} 增大`,
    }) as HTMLButtonElement;
    const reset = h('button', { class: 'amx-mini-reset', type: 'button', text: '复位', title: `恢复默认 ${formatValue(key, AM_SETTINGS_DEFAULT[key], meta.unit)}` }) as HTMLButtonElement;
    const pill = h('div', { class: 'amx-pill' }, minus, valueBtn, plus);

    // 连续点按：慢速起步 → 逐渐加速；Shift 走 1/10 步距。数值不设上下限，只拒绝非有限数。
    const delta = (dir: number, fine: boolean): number => dir * meta.step * (fine ? 0.1 : 1);
    let timer = 0;
    let fine = false;
    let delay = 320;
    const stopHold = (): void => {
      if (timer) window.clearTimeout(timer);
      timer = 0;
    };
    const tick = (dir: number): void => applyRange(key, draft[key] + delta(dir, fine));
    const repeat = (dir: number): void => {
      tick(dir);
      delay = Math.max(26, Math.round(delay * 0.76));
      timer = window.setTimeout(() => repeat(dir), delay);
    };
    const begin = (btn: HTMLButtonElement, dir: number): void => {
      btn.addEventListener('pointerdown', (e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        fine = e.shiftKey;
        delay = fine ? 180 : 320;
        tick(dir);
        btn.setPointerCapture?.(e.pointerId);
        timer = window.setTimeout(() => repeat(dir), delay);
      });
      const end = (): void => stopHold();
      btn.addEventListener('pointerup', end);
      btn.addEventListener('pointercancel', end);
      btn.addEventListener('lostpointercapture', end);
      btn.addEventListener('click', (e) => {
        if (e.detail === 0) tick(dir); // 键盘 Enter / 空格
      });
      btn.addEventListener('keydown', (e) => {
        if (e.repeat && (e.key === 'Enter' || e.key === ' ')) e.preventDefault();
      });
    };
    begin(minus, -1);
    begin(plus, 1);

    // 数值本身直接左右拖动即可连续增减：每 3px 走一步，按住 Shift 走 1/10 步；
    // 位移不足 3px 仍按点击处理，松开后打开任意数值输入。
    let dragging = false;
    let dragMoved = false;
    let dragPointer = -1;
    let dragStartX = 0;
    let dragStartValue = 0;
    let dragFine = false;
    let dragSteps = 0;
    let suppressClick = false;
    const endDrag = (): void => {
      if (!dragging) return;
      dragging = false;
      dragPointer = -1;
      valueBtn.classList.remove('is-scrubbing');
      if (dragMoved) {
        suppressClick = true;
        window.setTimeout(() => { suppressClick = false; }, 0);
      }
    };
    valueBtn.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      dragging = true;
      dragMoved = false;
      dragPointer = e.pointerId;
      dragStartX = e.clientX;
      dragStartValue = draft[key];
      dragFine = e.shiftKey;
      dragSteps = 0;
      valueBtn.classList.add('is-scrubbing');
      valueBtn.setPointerCapture?.(e.pointerId);
    });
    valueBtn.addEventListener('pointermove', (e) => {
      if (!dragging || e.pointerId !== dragPointer) return;
      const dx = e.clientX - dragStartX;
      if (!dragMoved && Math.abs(dx) < 3) return;
      dragMoved = true;
      const steps = Math.round(dx / 3);
      if (steps === dragSteps) return;
      dragSteps = steps;
      const unit = meta.step * (dragFine ? 0.1 : 1);
      applyRange(key, Number((dragStartValue + steps * unit).toPrecision(12)));
      e.preventDefault();
    });
    valueBtn.addEventListener('pointerup', endDrag);
    valueBtn.addEventListener('pointercancel', endDrag);
    valueBtn.addEventListener('lostpointercapture', endDrag);

    pill.addEventListener('wheel', (e) => {
      e.preventDefault();
      const dir = e.deltaY < 0 ? 1 : -1;
      applyRange(key, draft[key] + dir * meta.step * (e.shiftKey ? 0.1 : 1));
    }, { passive: false });

    valueBtn.onclick = () => {
      if (suppressClick) {
        suppressClick = false;
        return;
      }
      const input = h('input', {
        class: 'amx-input',
        type: 'text',
        inputmode: 'decimal',
        autocomplete: 'off',
        spellcheck: 'false',
        'aria-label': `${meta.label} 任意数值`,
      }) as HTMLInputElement;
      input.value = key === 'activeRatio'
        ? String(Number((draft[key] * 100).toPrecision(10)))
        : String(draft[key]);
      valueBtn.replaceWith(input);
      input.focus();
      input.select();
      let finished = false;
      const finish = (commit: boolean): void => {
        if (finished) return;
        finished = true;
        if (commit) {
          const raw = input.value.trim().replace(/，/g, ',').replace(/[^\d,+\-.eE]/g, '').replace(/,/g, '');
          let num = raw === '' ? NaN : Number(raw);
          if (key === 'activeRatio') num /= 100;
          if (Number.isFinite(num)) {
            draft = { ...draft, [key]: num };
          } else {
            toast('请输入有效数字');
          }
        }
        input.replaceWith(valueBtn);
        refreshRange(key);
        updateStatus();
        paintStage();
        valueBtn.focus({ preventScroll: true });
      };
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          finish(true);
        } else if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          finish(false);
        }
      });
      input.addEventListener('blur', () => finish(true));
    };

    reset.onclick = () => {
      draft = { ...draft, [key]: AM_SETTINGS_DEFAULT[key] };
      refreshRange(key);
      updateStatus();
      paintStage();
    };

    const row = h(
      'div',
      { class: 'ts-row amx-card', 'data-key': key },
      h('div', { class: 'amx-card-head' }, h('span', { class: 'ts-label amx-label', text: meta.label }), reset),
      pill,
      h('div', { class: 'shijian-row-hint amx-desc', text: meta.hint }),
    );
    rangeRows.set(key, { row, value: valueBtn, reset });
    refreshRange(key);
    return row;
  };

  const choiceRow = <K extends ChoiceKey>(
    key: K,
    label: string,
    hint: string,
    options: Array<{ value: AmSettings[K]; label: string }>,
  ): HTMLElement => {
    const buttons: HTMLButtonElement[] = [];
    const host = h('div', { class: 'ts-seg amx-choice', 'data-key': key });
    for (const opt of options) {
      const btn = h('button', {
        class: 'ts-seg-btn amx-opt',
        type: 'button',
        text: opt.label,
      }) as HTMLButtonElement;
      btn.dataset.value = String(opt.value);
      btn.onclick = () => {
        draft = { ...draft, [key]: opt.value };
        syncChoice(key);
        updateStatus();
        paintStage();
      };
      buttons.push(btn);
      host.append(btn);
    }
    const reset = h('button', { class: 'amx-mini-reset', type: 'button', text: '复位' }) as HTMLButtonElement;
    reset.onclick = () => {
      draft = { ...draft, [key]: AM_SETTINGS_DEFAULT[key] };
      syncChoice(key);
      updateStatus();
      paintStage();
    };
    const row = h(
      'div',
      { class: 'ts-row amx-card amx-card-choice', 'data-key': key },
      h('div', { class: 'amx-card-head' }, h('span', { class: 'ts-label amx-label', text: label }), reset),
      host,
      hint ? h('div', { class: 'shijian-row-hint amx-desc', text: hint }) : null,
    );
    choiceRows.set(key, { row, buttons, reset });
    syncChoice(key);
    return row;
  };

  const grid = (...children: HTMLElement[]): HTMLElement => h('div', { class: 'amx-grid' }, ...children);

  const groups = h(
    'div',
    { class: 'ts-groups amx-groups' },
    h('div', { class: 'ts-group amx-group' },
      h('div', { class: 'ts-group-title', text: '抬升节奏' }),
      grid(rangeRow('step'), rangeRow('duration'), rangeRow('activeRatio'))),
    h('div', { class: 'ts-group amx-group' },
      h('div', { class: 'ts-group-title', text: '排版' }),
      grid(rangeRow('fontScale'), rangeRow('lineHeight'), rangeRow('lineLift'), rangeRow('wordLift'), rangeRow('idle'), rangeRow('glow'))),
    h('div', { class: 'ts-group amx-group' },
      h('div', { class: 'ts-group-title', text: '滚动' }),
      grid(rangeRow('smooth'), rangeRow('manualHold'))),
    h('div', { class: 'ts-group amx-group' },
      h('div', { class: 'ts-group-title', text: '背景与封面' }),
      grid(rangeRow('bgSpin'), rangeRow('bgBlur'), rangeRow('bgSat'), rangeRow('bgBright'), rangeRow('bgDim'), rangeRow('coverZoom'))),
    h('div', { class: 'ts-group amx-group' },
      h('div', { class: 'ts-group-title', text: '歌词细节' }),
      grid(rangeRow('prevOpacity'), rangeRow('prevBlur'), rangeRow('exitMs'), rangeRow('hotGlow'))),
    h('div', { class: 'ts-group amx-group' },
      h('div', { class: 'ts-group-title', text: '显示' }),
      grid(
        choiceRow('duetMode', '左右分层', '自动：遇到「A：」这类前缀后，同一歌手的后续句子保持在该侧；按句交替：每句轮流左右。', [
          { value: 'auto', label: '自动' },
          { value: 'always', label: '按句交替' },
          { value: 'off', label: '关闭' },
        ]),
        choiceRow('showTrans', '译文', '在当前句下方显示译文。', [
          { value: true, label: '显示' },
          { value: false, label: '隐藏' },
        ]),
        choiceRow('showDots', '句前三白点', '在当前句前显示三个提示点。', [
          { value: true, label: '显示' },
          { value: false, label: '隐藏' },
        ]),
        choiceRow('hotGold', '长音金色', '长音词保持金色高亮，或使用普通歌词色。', [
          { value: true, label: '金色' },
          { value: false, label: '正常' },
        ]),
      )),
  );

  const previewCol = h(
    'div',
    { class: 'ts-preview-col amx-preview' },
    h('div', { class: 'ts-preview-head' },
      h('div', { class: 'ts-preview-label', text: '实时预览' }),
      h('div', { class: 'shijian-preview-tag', text: '整页缩略' })),
    frame,
    h('div', { class: 'ts-preview-hint', text: '这是 AM 播放页的等比缩略；所有调节都会即时反映到预览，不会动到正在播放的曲目。' }),
  );

  const root = h('div', { class: 'sheet text-sheet shijian-sheet amx-sheet', id: 'am-settings' });
  const close = (): void => {
    if (disposed) return;
    disposed = true;
    timeline.dispose();
    scaleObserver.disconnect();
    window.removeEventListener('resize', paintScale);
    document.removeEventListener('keydown', key, true);
    stage.dispose();
    glassDispose?.();
    glassDispose = undefined;
    root.remove();
    opened = null;
    previousFocus?.focus();
  };
  const key = (e: KeyboardEvent): void => {
    if (e.key !== 'Escape') return;
    // 正在编辑数值时 Esc 只取消本次输入，不关闭整个面板。
    if ((e.target as HTMLElement | null)?.closest?.('.amx-input')) return;
    e.preventDefault();
    e.stopPropagation();
    close();
  };
  const resetAll = h('button', { class: 'ts-btn is-quiet amx-btn-reset', type: 'button', text: '恢复默认' }) as HTMLButtonElement;
  resetAll.onclick = () => {
    draft = { ...AM_SETTINGS_DEFAULT };
    for (const k of rangeRows.keys()) refreshRange(k);
    for (const k of choiceRows.keys()) syncChoice(k);
    updateStatus();
    paintStage();
  };
  const cancel = h('button', { class: 'ts-btn amx-btn-cancel', type: 'button', text: '取消' });
  cancel.onclick = close;
  const save = h('button', { class: 'ts-btn is-primary amx-btn-save', type: 'button', text: '保存' });
  save.onclick = () => {
    saveAmSettings(draft);
    toast('AM 样式设置已保存');
    close();
  };
  root.append(
    h('div', { class: 'ts-panel amx-panel am-glass', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'AM 样式设置' },
      h('div', { class: 'sheet-head lp-head ts-head amx-head' },
        h('div', { class: 'lp-head-text' },
          h('div', { class: 'sheet-title', text: 'AM 样式设置' }),
          h('div', { class: 'lp-head-song', text: '播放效果 · 歌词、排版与背景' }))),
      h('div', { class: 'ts-body amx-body' }, previewCol, h('div', { class: 'ts-left amx-side' }, groups)),
      h('div', { class: 'ts-foot amx-foot' },
        status,
        h('div', { class: 'ts-foot-actions amx-foot-actions' }, resetAll, cancel, save))),
  );

  root.onpointerdown = (e) => {
    if (e.target === root) close();
  };
  installSettingsSections(groups, [
    { id: 'part0', label: '节奏', titles: ['抬升节奏', '滚动'] },
    { id: 'part1', label: '排版', titles: ['排版', '歌词细节'] },
    { id: 'part2', label: '背景', titles: ['背景与封面'] },
    { id: 'part3', label: '显示', titles: ['显示'] },
  ]);
  (document.querySelector('.app') ?? document.body).append(root);
  glassDispose = installLiquidGlass(root);
  opened = root;
  window.addEventListener('resize', paintScale);
  timeline.mount(root, (song) => {
    doc = {
      kind: 'yrc',
      trackKey: song.trackKey,
      lines: song.lines.map((line) => ({ ...line, words: [...line.words] })),
    };
  }, paintStage);
  updateStatus();
  // 挂载与入场动画结束后各再量一次，避免预览按早期退化尺寸被缩成一个小点。
  requestAnimationFrame(() => {
    paintScale();
    requestAnimationFrame(paintScale);
  });
  window.setTimeout(paintScale, 460);
  document.addEventListener('keydown', key, true);
}
