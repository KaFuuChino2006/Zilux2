import { h, icon, toast } from './dom';
import { installSettingsSections, type SettingsSectionDef } from './settingsSections';
import { worldPreview } from './worldPreview';
import { candyKey, candyOptions, defaults, sliders, reveals, type CandyOptions } from './candySettings';
import { cycleEdition } from './candyEdition';
import { LIFT, FLOAT_MIX } from './candyFloat';
import { HALO, DEEP_MIX } from './candyDepth';
import { routes } from './candyRoute';
import { layouts, cycleFloat } from './candyDesign';
import { styles } from './candyMotion';

function controls(update: () => void) {
  const rows = h('div', { class: 'ts-groups' });
  const bindings: (() => void)[] = [];
  function group(name: string) {
    const box = h('div', { class: 'ts-group' }, h('div', { class: 'ts-group-title', text: name }));
    rows.append(box);
    return box;
  }
  function choices(
    box: HTMLElement,
    label: string,
    names: readonly string[],
    ids: number[],
    read: () => number,
    write: (id: number) => void,
    swatches?: string[],
  ) {
    const grid = h('div', { class: 'ts-seg world-choices', role: 'group', 'aria-label': label });
    if (ids.length === 2) grid.classList.add('is-pair');
    for (const id of ids) {
      const swatch = swatches?.[id];
      const btn = h(
        'button',
        { type: 'button', class: 'ts-seg-btn', title: names[id] },
        swatch ? h('span', { class: 'world-swatch', style: 'background:' + swatch }) : null,
        names[id],
      );
      const sync = () => {
        const active = read() === id;
        btn.classList.toggle('is-on', active);
        btn.setAttribute('aria-pressed', String(active));
      };
      bindings.push(sync);
      btn.onclick = () => {
        write(id);
        refresh();
      };
      grid.append(btn);
    }
    box.append(grid);
  }
  function range(
    box: HTMLElement,
    label: string,
    min: number,
    max: number,
    step: number,
    read: () => number,
    write: (v: number) => void,
    format: (v: number) => string,
  ) {
    const value = h('span', { class: 'ts-value' });
    const input = h('input', { class: 'ts-range', type: 'range', min, max, step, 'aria-label': label });
    const sync = () => {
      input.value = String(read());
      value.textContent = format(read());
      input.setAttribute('aria-valuetext', value.textContent);
    };
    input.oninput = () => {
      write(input.valueAsNumber);
      sync();
      update();
    };
    bindings.push(sync);
    box.append(
      h(
        'div',
        { class: 'ts-row' },
        h('div', { class: 'ts-row-head' }, h('span', { class: 'ts-label', text: label }), value),
        input,
      ),
    );
  }
  function refresh() {
    bindings.forEach((sync) => sync());
    update();
  }
  return { rows, bindings, group, range, choices, refresh, update };
}
export type Controls = ReturnType<typeof controls>;
const ids = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => from + i);

function candyRows(ui: Controls, draft: CandyOptions): SettingsSectionDef[] {
  const { group, choices, range } = ui;
  type Slider = (typeof sliders)[number][0];
  function ranges(title: string, keys: Slider[]) {
    const box = group(title);
    for (const key of keys) {
      const [, label, min, max, step] = sliders.find((r) => r[0] === key)!;
      range(
        box,
        label,
        min,
        max,
        step,
        () => draft[key],
        (v) => (draft[key] = v),
        (v) => (key === 'maxParts' ? v + ' 段' : key === 'travel' ? v + ' ms' : Math.round(v * 100) + '%'),
      );
    }
  }
  const names = ['随句变色', '蜜桃', '苏打', '葡萄', '芒果', '跟随封面'];
  choices(
    group('配色'),
    '配色',
    names,
    ids(0, names.length),
    () => draft.palette + 1,
    (i) => (draft.palette = i - 1),
    [
      'linear-gradient(110deg,#ffbdd5,#ffe5a4,#a2e5e8,#cfbaff)',
      'linear-gradient(110deg,#f6adc7,#ffe4ce)',
      'linear-gradient(110deg,#9be4ec,#c6d8ff)',
      'linear-gradient(110deg,#c0a5f5,#f6d5ff)',
      'linear-gradient(110deg,#ffbb87,#ffe6a1)',
      'linear-gradient(110deg,#b9d6fb,#cac3fa,#edbfe6)',
    ],
  );
  ranges('画面互动', ['beat', 'response', 'follow', 'expression']);
  const select = (title: string, key: 'layout' | 'route' | 'style' | 'reveal', values: string[], items: number[]) => {
    choices(
      group(title),
      title,
      values,
      items,
      () => draft[key],
      (i) => (draft[key] = i),
    );
  };
  select('画面排版', 'layout', layouts, [0, cycleFloat, cycleEdition]);
  select('失重漫游', 'layout', layouts, ids(cycleEdition + 1, cycleFloat));
  select('糖果剧场', 'layout', layouts, ids(25, cycleEdition));
  select('梦幻立体', 'layout', layouts, ids(13, 25));
  select('糖果飞行', 'layout', layouts, ids(1, 13));
  select('镜头路线', 'route', routes, [0, FLOAT_MIX, DEEP_MIX]);
  select('失重镜头', 'route', routes, ids(LIFT, FLOAT_MIX));
  select('纵深穿越', 'route', routes, ids(HALO, DEEP_MIX));
  select('常规镜头', 'route', routes, [...ids(1, HALO), ...ids(DEEP_MIX + 1, LIFT)]);
  ranges('镜头节奏', ['travel', 'cameraSpring', 'levity', 'flightSpeed']);
  ranges('空间与幅度', ['depth', 'spacing', 'bank', 'pull']);
  select('显示方式', 'reveal', reveals, ids(0, reveals.length));
  select('文字动效', 'style', styles, ids(0, styles.length));
  ranges('入场与拆句', ['spring', 'splitChance', 'maxParts']);
  const keywords = h('input', {
    class: 'ts-input',
    type: 'text',
    'aria-label': '重点词',
    maxlength: 160,
    placeholder: '自动判断，或输入词语，用逗号隔开',
  });
  keywords.oninput = () => {
    draft.keywords = keywords.value;
    ui.update();
  };
  ui.bindings.push(() => {
    if (keywords.value !== draft.keywords) keywords.value = draft.keywords;
  });
  group('重点词').append(keywords);
  return [
    { id: 'picture', label: '画面', titles: ['配色', '画面互动'] },
    { id: 'layout', label: '排版', titles: ['画面排版', '失重漫游', '糖果剧场', '梦幻立体', '糖果飞行'] },
    { id: 'route', label: '路线', titles: ['镜头路线', '失重镜头', '纵深穿越', '常规镜头'] },
    { id: 'camera', label: '运镜', titles: ['镜头节奏', '空间与幅度'] },
    { id: 'lyrics', label: '歌词', titles: ['显示方式', '文字动效', '入场与拆句', '重点词'] },
  ];
}

export function openWorldSheet(
  effect: Parameters<typeof worldPreview>[0],
  name: string,
  resetDraft: () => void,
  saveDraft: () => boolean,
  populate: (ui: Controls) => SettingsSectionDef[] | void,
) {
  const id = effect.id + '-settings';
  if (document.getElementById(id)) return;
  const previous = document.activeElement as HTMLElement | null;
  const root = h('div', { class: 'sheet text-sheet world-sheet is-' + effect.id, id });
  const preview = worldPreview(effect);
  const ui = controls(preview.update);
  const column = h('div', { class: 'ts-left' }, ui.rows);
  const sections = populate(ui);
  if (sections) installSettingsSections(ui.rows, sections);
  ui.refresh();
  let closed = false;
  function close() {
    if (closed) return;
    closed = true;
    document.removeEventListener('keydown', keyDown, true);
    preview.dispose();
    root.remove();
    previous?.focus({ preventScroll: true });
  }
  function keyDown(e: KeyboardEvent) {
    if (e.key === 'Escape' && !e.isComposing) {
      e.preventDefault();
      e.stopPropagation();
      close();
    }
  }
  const cancel = h('button', { class: 'ts-btn', type: 'button', text: '取消' });
  const reset = h('button', { class: 'ts-btn is-quiet', type: 'button', text: '恢复默认' });
  const save = h('button', { class: 'ts-btn is-primary', type: 'button', text: '保存' });
  const exit = h(
    'button',
    { class: 'icon-btn', type: 'button', title: '关闭', 'aria-label': '关闭' },
    icon('close', 16),
  );
  exit.onclick = cancel.onclick = close;
  reset.onclick = () => {
    resetDraft();
    ui.refresh();
  };
  save.onclick = () => {
    if (!saveDraft()) {
      toast('无法保存设置');
      return;
    }
    close();
    toast(name + '设置已保存');
  };
  root.append(
    h(
      'div',
      { class: 'ts-panel', role: 'dialog', 'aria-label': name + '设置', 'aria-modal': 'true' },
      h(
        'div',
        { class: 'sheet-head lp-head ts-head' },
        h(
          'div',
          { class: 'lp-head-text' },
          h('div', { class: 'sheet-title', text: name + '设置' }),
          h('div', { class: 'lp-head-song' }, name + ' · ', preview.title),
        ),
        exit,
      ),
      h('div', { class: 'ts-body' }, preview.column, column),
      h(
        'div',
        { class: 'ts-foot' },
        h('div', { class: 'ts-foot-status', text: '调整仅在预览中生效，保存后应用到播放页' }),
        h('div', { class: 'ts-foot-actions' }, reset, cancel, save),
      ),
    ),
  );
  root.onpointerdown = (e) => {
    if (e.target === root) close();
  };
  document.body.append(root);
  document.addEventListener('keydown', keyDown, true);
  exit.focus();
}

function saveSettings(storageKey: string, draft: CandyOptions) {
  try {
    localStorage.setItem(storageKey, JSON.stringify(draft));
  } catch {
    return false;
  }
  window.dispatchEvent(new CustomEvent(storageKey, { detail: { ...draft } }));
  return true;
}
export function openCandySettings() {
  const draft = candyOptions();
  openWorldSheet(
    { id: 'candy', draft },
    '糖果飞行',
    () => Object.assign(draft, defaults),
    () => saveSettings(candyKey, draft),
    (ui) => candyRows(ui, draft),
  );
}
