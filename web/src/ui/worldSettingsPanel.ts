import { pixelKey, pixelDefaults, pixelOptions, journeys, acts, type PixelOptions } from './pixelSettings';
import { guides } from './candyGuide';
import { PLUNGE, DROP_MIX, isDrop } from './candyDrop';
import { h, icon, toast } from './dom';
import { installSettingsSections, type SettingsSectionDef } from './settingsSections';
import { worldPreview } from './worldPreview';
import { candyKey, candyOptions, defaults, sliders, reveals, type CandyOptions } from './candySettings';
import { cycleEdition } from './candyEdition';
import { LIFT, FLOAT_MIX } from './candyFloat';
import { HALO, DEEP_MIX } from './candyDepth';
import { routes, depthRoute, DIVE } from './candyRoute';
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
      if (key === 'flightSpeed' || key === 'depth' || key === 'dropHeight') {
        const el = box.lastElementChild as HTMLElement;
        ui.bindings.push(() => {
          const locked = key === 'dropHeight' ? !draft.dropEnabled : !draft.deepEnabled;
          el.classList.toggle('is-locked', locked);
          el.querySelector('input')!.disabled = locked;
        });
      }
    }
    return box;
  }
  type Pool = 'guide' | 'layout' | 'style' | 'route' | 'palette';
  function multi(title: string, key: Pool, names: string[], items: number[], swatches?: string[]) {
    const field = (
      { guide: 'guideIds', layout: 'layoutIds', style: 'styleIds', route: 'routeIds', palette: 'paletteIds' } as const
    )[key];
    const auto = key === 'palette' ? -1 : 0;
    const disabled = (id: number) =>
      key === 'route' &&
      ((!draft.deepEnabled && depthRoute(id)) || (!draft.dropEnabled && (isDrop(id) || id === DROP_MIX)));
    const box = group(title);
    const grid = h('div', { class: 'world-choices world-pool', role: 'group', 'aria-label': title });
    if (items.includes(auto)) {
      const summary = h('div', { class: 'ts-hint' });
      ui.bindings.push(() => {
        const n = draft[field].filter((id) => !disabled(id)).length;
        summary.textContent =
          (n ? '已选 ' + n + ' 项' : '自动搭配') + ' · 可多选，按句轮换。点击「' + names[0] + '」清空选择。';
      });
      box.append(summary);
    }
    for (const id of items) {
      const index = id - auto;
      const swatch = swatches?.[index];
      const btn = h(
        'button',
        { class: 'ts-seg-btn', type: 'button' },
        swatch ? h('span', { class: 'world-swatch', style: 'background:' + swatch }) : null,
        names[index],
      );
      btn.onclick = () => {
        const old = draft[field];
        const next = id === auto ? [] : old.includes(id) ? old.filter((n) => n !== id) : [...old, id];
        draft[field] = next;
        draft[key] = next[0] ?? auto;
        ui.refresh();
      };
      ui.bindings.push(() => {
        btn.disabled = disabled(id);
        const on = id === auto ? !draft[field].some((n) => !disabled(n)) : draft[field].includes(id);
        btn.classList.toggle('is-on', on);
        btn.setAttribute('aria-pressed', String(on));
      });
      grid.append(btn);
    }
    box.append(grid);
  }
  const names = ['随句变色', '蜜桃', '苏打', '葡萄', '芒果', '跟随封面'];
  multi('配色', 'palette', names, ids(-1, 5), [
    'linear-gradient(110deg,#ffbdd5,#ffe5a4,#a2e5e8,#cfbaff)',
    'linear-gradient(110deg,#f6adc7,#ffe4ce)',
    'linear-gradient(110deg,#9be4ec,#c6d8ff)',
    'linear-gradient(110deg,#c0a5f5,#f6d5ff)',
    'linear-gradient(110deg,#ffbb87,#ffe6a1)',
    'linear-gradient(110deg,#b9d6fb,#cac3fa,#edbfe6)',
  ]);
  ranges('画面互动', ['beat', 'response', 'follow', 'expression']);
  const depth = group('纵深穿越开关');
  choices(
    depth,
    '纵深穿越',
    ['关闭', '开启'],
    [0, 1],
    () => Number(draft.deepEnabled),
    (i) => (draft.deepEnabled = !!i),
  );
  depth.append(h('div', { class: 'ts-hint', text: '关闭后，自动运镜和自选轮换都会跳过全部纵深穿越镜头。' }));
  const drop = group('高空下坠开关');
  choices(
    drop,
    '高空下坠',
    ['关闭', '开启'],
    [0, 1],
    () => Number(draft.dropEnabled),
    (i) => (draft.dropEnabled = !!i),
  );
  drop.append(
    h('div', { class: 'ts-hint', text: '自动运镜会在长句间加入下坠。只选「下坠混剪」可连续轮换六种下坠镜头。' }),
  );
  multi('画面排版', 'layout', layouts, [0, cycleFloat, cycleEdition]);
  multi('失重漫游', 'layout', layouts, ids(cycleEdition + 1, cycleFloat));
  multi('糖果剧场', 'layout', layouts, ids(25, cycleEdition));
  multi('梦幻立体', 'layout', layouts, ids(13, 25));
  multi('糖果飞行', 'layout', layouts, ids(1, 13));
  multi('镜头路线', 'route', routes, [0, FLOAT_MIX, DEEP_MIX, DROP_MIX]);
  multi('高空下坠', 'route', routes, ids(PLUNGE, DROP_MIX));
  multi('失重镜头', 'route', routes, ids(LIFT, FLOAT_MIX));
  multi('纵深穿越', 'route', routes, [DIVE, ...ids(HALO, DEEP_MIX)]);
  multi('常规镜头', 'route', routes, [...ids(DIVE + 1, HALO), ...ids(DEEP_MIX + 1, LIFT)]);
  multi('句内运镜', 'guide', guides, ids(0, guides.length));
  ranges('唱词引导', ['guidance', 'guideStar']).append(
    h('div', {
      class: 'ts-hint',
      text: '镜头按唱点提前移向下一个词。引导星亮度调到 0 可只保留运镜，引导幅度调到 0 恢复原来的跟随。',
    }),
  );
  ranges('镜头节奏', ['travel', 'cameraSpring', 'levity', 'flightSpeed']);
  ranges('空间与幅度', ['depth', 'dropHeight', 'spacing', 'bank', 'pull']);
  choices(
    group('显示方式'),
    '显示方式',
    reveals,
    ids(0, reveals.length),
    () => draft.reveal,
    (i) => (draft.reveal = i),
  );
  multi('文字动效', 'style', styles, ids(0, styles.length));
  ranges('入场与拆句', ['spring', 'jelly', 'splitChance', 'maxParts']);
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
    {
      id: 'route',
      label: '路线',
      titles: ['纵深穿越开关', '高空下坠开关', '镜头路线', '高空下坠', '失重镜头', '纵深穿越', '常规镜头'],
    },
    { id: 'camera', label: '运镜', titles: ['句内运镜', '唱词引导', '镜头节奏', '空间与幅度'] },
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

function saveSettings(storageKey: string, draft: PixelOptions | CandyOptions) {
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

export function openPixelSettings() {
  const draft = pixelOptions();
  openWorldSheet(
    { id: 'pixel', draft }, '像素旅途',
    () => Object.assign(draft, pixelDefaults),
    () => saveSettings(pixelKey, draft),
    (ui) => {
      function pool(field: 'acts' | 'scenes', title: string, labels: string[], swatches?: string[]) {
        const box = ui.group(title);
        const grid = h('div', { class: 'world-choices world-pool', role: 'group', 'aria-label': title });
        const note = h('div', { class: 'ts-hint' });
        box.append(note, grid);
        ui.bindings.push(() => {
          note.textContent = (draft[field] ? '已选 ' + labels.filter((_, i) => draft[field] & (1 << i)).length + ' 项' : '自动搭配') +
            ' · 可多选，' + (field === 'acts' ? '跟随唱速和重复句切换。' : '沿途依次经过所选风景。');
        });
        ['自动', ...labels].forEach((label, i) => {
          const bit = i ? 1 << (i - 1) : 0;
          const color = swatches?.[i];
          const btn = h('button', { type: 'button', class: 'ts-seg-btn' },
            color ? h('span', { class: 'world-swatch', style: 'background:linear-gradient(' + color + ')' }) : null, label);
          btn.onclick = () => {
            draft[field] = bit ? draft[field] ^ bit : 0;
            ui.refresh();
          };
          ui.bindings.push(() => {
            const on = bit ? !!(draft[field] & bit) : !draft[field];
            btn.classList.toggle('is-on', on);
            btn.setAttribute('aria-pressed', String(on));
          });
          grid.append(btn);
        });
      }
      function select(field: keyof PixelOptions, title: string, names = ['关闭', '开启']) {
        const box = ui.group(title);
        ui.choices(box, title, names, ids(0, names.length), () => draft[field], (v) => draft[field] = v);
        if (names.length === 4) box.lastElementChild?.classList.add('is-pair');
      }
      function slider(box: HTMLElement, field: keyof PixelOptions, label: string, min: number, max: number) {
        ui.range(box, label, min, max, field === 'interval' ? 1 : 5, () => draft[field], (v) => draft[field] = v, (v) => v + (field === 'interval' ? ' 秒' : '%'));
      }
      pool('acts', '演出方式', acts);
      select('camera', '立体镜头', ['自动接力','侧向跟拍','斜后追逐','高空俯瞰']);
      select('fox', '围巾小狐');
      select('magic', '歌词触发星雨、花瓣与浪花');
      const camera = ui.group('旅途节奏');
      slider(camera, 'motion', '跳跃与运镜', 0, 150);
      slider(camera, 'depth', '透视深度', 0, 150);
      slider(camera, 'speed', '景物移动速度', 0, 200);
      slider(camera, 'sparks', '像素碎片', 0, 180);
      pool('scenes', '沿途风景', journeys, ['125deg,#ffa468,#51cace,#653ab9','#633b91,#ff9970,#362151',
        '#062941,#42c598,#123540','#3366ba,#ffebe1,#50abbe','#17124a,#ce4ab1,#131330','#0c94b5,#1e4f95,#17193b','#100e42,#9b6ee0,#221139']);
      const duration = ui.group('换景');
      slider(duration, 'interval', '每处停留', 10, 60);
      select('detail', '像素密度', ['粗颗粒', '标准', '细腻']);
      select('translation', '译文');
      const screen = ui.group('画面');
      slider(screen, 'size', '歌词大小', 65, 140);
      slider(screen, 'contrast', '背景压暗', 0, 75);
      slider(screen, 'scan', '复古扫描线', 0, 60);
      return [
        { id: 'act', label: '演出', titles: ['演出方式', '立体镜头', '围巾小狐', '歌词触发星雨、花瓣与浪花', '旅途节奏'] },
        { id: 'scenery', label: '风景', titles: ['沿途风景', '换景'] },
        { id: 'screen', label: '显示', titles: ['像素密度', '译文', '画面'] },
      ];
    },
  );
}
