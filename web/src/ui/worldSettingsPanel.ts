import { pixelKey, pixelDefaults, pixelOptions, journeys, acts, type PixelOptions } from './pixelSettings';
import { signalKey, signalDefaults, signalOptions, type SignalOptions } from './signalSettings';
import { guides } from './candyGuide';
import { PLUNGE, DROP_MIX, isDrop } from './candyDrop';
import { h, icon, toast } from './dom';
import { installSettingsSections, type SettingsSectionDef } from './settingsSections';
import { worldPreview } from './worldPreview';
import { candyKey, candyOptions, defaults, sliders, reveals, holds, type CandyOptions } from './candySettings';
import { cycleEdition } from './candyEdition';
import { LIFT, FLOAT_MIX } from './candyFloat';
import { HALO, DEEP_MIX } from './candyDepth';
import { routes, depthRoute, DIVE } from './candyRoute';
import { layouts, cycleFloat, cycleVoyage } from './candyDesign';
import { UPDRAFT, VOYAGE_MIX } from './candyVoyage';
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
    box.append(
      h('div', { class: 'ts-row' },
        h('div', { class: 'ts-row-head' }, h('span', { class: 'ts-label', text: label })),
        grid,
      ),
    );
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
    options?: { hint?: string; defaultValue?: number },
  ) {
    const value = h('span', { class: 'ts-value' });
    const input = h('input', { class: 'ts-range', type: 'range', min, max, step, 'aria-label': label });
    if (options?.defaultValue !== undefined) input.dataset.fxDefault = String(options.defaultValue);
    const sync = () => {
      input.value = String(read());
      value.textContent = format(read());
      input.setAttribute('aria-valuetext', value.textContent);
    };
    input.oninput = () => {
      write(input.valueAsNumber);
      bindings.forEach((fn) => fn());
      update();
    };
    bindings.push(sync);
    const row = h(
      'div',
      { class: 'ts-row' },
      h('div', { class: 'ts-row-head' }, h('span', { class: 'ts-label', text: label }), value),
      input,
    );
    if (options?.hint) row.append(h('div', { class: 'ts-hint', text: options.hint }));
    box.append(row);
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
        (v) => {
          if (key === 'quickCut' && !v) return '关闭';
          if (key === 'travel' || key === 'quickCut' || key === 'returnTime') return v + ' ms';
          return key === 'maxParts' ? v + ' 段' : Math.round(v * 100) + '%';
        },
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
  type Pool = 'guide' | 'layout' | 'style' | 'hold' | 'route' | 'palette';
  function multi(title: string, key: Pool, names: string[], items: number[], swatches?: string[]) {
    const field = (
      { guide: 'guideIds', layout: 'layoutIds', style: 'styleIds', hold: 'holdIds', route: 'routeIds', palette: 'paletteIds' } as const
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
          (n ? '已选 ' + n + ' 项' : '自动搭配') + (key === 'hold' ? ' · 可多选，按长音轮换。' : ' · 可多选，按句轮换。') + '点击「' + names[0] + '」清空选择。';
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
    return box;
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
  multi('画面排版', 'layout', layouts, [0, cycleVoyage, cycleFloat, cycleEdition]);
  multi('糖果奇旅', 'layout', layouts, ids(cycleFloat + 1, cycleVoyage)).append(
    h('div', { class: 'ts-hint', text: '路线和文字动效留在自动时，会随场景搭配。选「奇旅轮播」可轮换三种风景。' }),
  );
  multi('失重漫游', 'layout', layouts, ids(cycleEdition + 1, cycleFloat));
  multi('糖果剧场', 'layout', layouts, ids(25, cycleEdition));
  multi('梦幻立体', 'layout', layouts, ids(13, 25));
  multi('糖果飞行', 'layout', layouts, ids(1, 13));
  multi('镜头路线', 'route', routes, [0, VOYAGE_MIX, FLOAT_MIX, DEEP_MIX, DROP_MIX]);
  multi('奇旅镜头', 'route', routes, ids(UPDRAFT, VOYAGE_MIX));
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
  ranges('镜头节奏', ['travel', 'quickCut', 'returnTime', 'cameraSpring', 'levity', 'flightSpeed']).append(
    h('div', {
      class: 'ts-hint',
      text: '相邻两句中有一句短于阈值时，镜头改用短距离滑移，歌词照常出字。阈值越高，更多换句会放缓。回到全景时长控制唱词停顿时的拉远速度。',
    }),
  );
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
  multi('长音动效', 'hold', holds, ids(0, holds.length));
  ranges('长音强度', ['jelly']);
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
    { id: 'layout', label: '排版', titles: ['画面排版', '糖果奇旅', '失重漫游', '糖果剧场', '梦幻立体', '糖果飞行'] },
    {
      id: 'route',
      label: '路线',
      titles: ['纵深穿越开关', '高空下坠开关', '镜头路线', '奇旅镜头', '高空下坠', '失重镜头', '纵深穿越', '常规镜头'],
    },
    { id: 'camera', label: '运镜', titles: ['句内运镜', '唱词引导', '镜头节奏', '空间与幅度'] },
    { id: 'lyrics', label: '歌词', titles: ['显示方式', '文字动效', '长音动效', '长音强度', '入场与拆句', '重点词'] },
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

function saveSettings(storageKey: string, draft: PixelOptions | CandyOptions | SignalOptions) {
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

export function openSignalSettings() {
  const draft = signalOptions();
  openWorldSheet(
    { id: 'signal', draft },
    '失真频道',
    () => Object.assign(draft, signalDefaults),
    () => saveSettings(signalKey, draft),
    (ui) => {
      function percent(
        box: HTMLElement,
        key:
          | 'chance'
          | 'glow'
          | 'spotlights'
          | 'transition'
          | 'glitch'
          | 'flicker'
          | 'cameraGlitch'
          | 'turnFx'
          | 'lightGlide'
          | 'lampFlow'
          | 'lampFlowSpeed'
          | 'audioPulse'
          | 'shakeChance'
          | 'wordSwitch',
        label: string,
        max = 100,
      ) {
        ui.range(box, label, 0, max, 5, () => draft[key], (v) => (draft[key] = v), (v) => v + '%');
      }
      const lighting = ui.group('舞台灯光');
      percent(lighting, 'spotlights', '舞台聚光灯');
      percent(lighting, 'glow', '辉光强度');
      const rhythmNames = ['跟随声音', '跟随节拍'];
      ui.choices(lighting, '聚光灯律动', rhythmNames, [0, 1], () => (draft.beamSource === 'beat' ? 1 : 0), (id) => {
        draft.beamSource = id === 1 ? 'beat' : 'sound';
      });
      lighting.append(h('div', { class: 'ts-hint', text: '辉光会同时照亮电视主体与周围音箱，调到 0% 可关闭。' }));
      lighting.append(h('div', { class: 'ts-hint', text: '聚光灯在几套阵型间平滑切换并照到电视塔上；可单独选择跟随声音（随低频响度）或跟随节拍（踩鼓点脉冲）。' }));
      const styles = ui.group('灯光样式');
      const styleNames = ['交叉 X', '双高双低', '反向交叉', '中央光柱', '四角拱门', '阶梯斜排'];
      const styleGrid = h('div', { class: 'world-choices world-pool', role: 'group', 'aria-label': '灯光样式' });
      const styleNote = h('div', { class: 'ts-hint' });
      styles.append(styleNote, styleGrid);
      ui.bindings.push(() => {
        const count = styleNames.filter((_, i) => draft.lightStyles & (1 << i)).length;
        styleNote.textContent = '已选 ' + count + ' 种 · 可多选，至少保留一种。';
      });
      styleNames.forEach((label, i) => {
        const bit = 1 << i;
        const btn = h('button', { type: 'button', class: 'ts-seg-btn' }, label);
        btn.onclick = () => {
          const next = draft.lightStyles ^ bit;
          if (next) draft.lightStyles = next;
          ui.refresh();
        };
        ui.bindings.push(() => {
          const on = !!(draft.lightStyles & bit);
          btn.classList.toggle('is-on', on);
          btn.setAttribute('aria-pressed', String(on));
        });
        styleGrid.append(btn);
      });
      ui.choices(styles, '切换方式', ['顺序轮换', '随机漫游'], [0, 1], () => Number(draft.lightRandom), (id) => {
        draft.lightRandom = id === 1;
      });
      ui.choices(styles, '换型触发', rhythmNames, [0, 1], () => (draft.styleSource === 'beat' ? 1 : 0), (id) => {
        draft.styleSource = id === 1 ? 'beat' : 'sound';
      });
      ui.range(styles, '换型节拍', 1, 16, 1, () => draft.lightEvery, (v) => (draft.lightEvery = Math.round(v)),
        (v) => v + ' 拍');
      percent(styles, 'lightGlide', '换型过渡');
      styles.append(h('div', { class: 'ts-hint', text: '跟随节拍：检测鼓点，每 8 拍滑向下一套样式；跟随声音：按低频能量起伏累计，越响换型越快。过渡更缓，调高换型节拍可让每套样式停留更久。' }));
      const lamp = ui.group('吊顶灯具');
      percent(lamp, 'lampFlow', '变色幅度');
      percent(lamp, 'lampFlowSpeed', '变色速度', 200);
      percent(lamp, 'audioPulse', '音频律动', 150);
      ui.choices(
        lamp, '音频律动开关', ['关闭', '开启'], [1, 0],
        () => (draft.audioPulse > 0 ? 1 : 0),
        (id) => {
          draft.audioPulse = id === 1 ? (draft.audioPulse > 0 ? draft.audioPulse : 100) : 0;
        },
      );
      ui.choices(lamp, '灯具律动', rhythmNames, [0, 1], () => (draft.lampSource === 'beat' ? 1 : 0), (id) => {
        draft.lampSource = id === 1 ? 'beat' : 'sound';
      });
      lamp.append(h('div', { class: 'ts-hint', text: '六个风扇灯和中央灯盘按左到右的顺序依次渐变颜色，相邻灯错开半个色阶；可单独选择随低频响度呼吸，或随鼓点脉冲。音频律动关闭时，灯具和舞台灯光会保持满律动的峰值亮度常亮，不再随声音压暗。' }));
      const palette = ui.group('舞台配色');
      ui.choices(
        palette, '舞台配色', ['冷光开场', '暖光开场', '跟随封面', '随机配色'], [0, 1, 2, 3],
        () => draft.randomPalette ? 3 : draft.followCover ? 2 : Number(draft.invert),
        (id) => {
          draft.randomPalette = id === 3;
          draft.followCover = id === 2;
          draft.invert = id === 1;
        },
        ['linear-gradient(110deg,#70dcff,#9b9aff 45%,#ffe4ac 55%,#ff9959)',
         'linear-gradient(110deg,#ff9959,#ffe4ac 45%,#9b9aff 55%,#70dcff)',
         'linear-gradient(110deg,#fd838c,#e3acff,#74b6ff,#5adeb7)',
         'conic-gradient(from 210deg,#ff5f8f,#ffd23f,#4fe0a8,#4aa8ff,#b777ff,#ff5f8f)'],
      );
      palette.append(h('div', { class: 'ts-hint', text: '跟随封面时，灯光、歌词和电视图案一起取色。没有可用封面时使用冷暖配色。随机配色会为每句歌词从色环任意抽四种颜色，重组前后台面、聚光灯、吊顶灯具和电视画面，每次换句都不一样。' }));
      const camera = ui.group('镜头节奏');
      percent(camera, 'chance', '随机环绕概率');
      ui.range(camera, '环绕后停留', 0, 8000, 100, () => draft.restMs,
        (v) => (draft.restMs = v), (v) => v ? (v / 1000).toFixed(1) + ' 秒' : '不额外停留');
      camera.append(h('div', { class: 'ts-hint', text: '短句也能触发环绕。镜头按原速转完，歌词按歌曲进度切换。' }));
      const impact = ui.group('镜头撞击');
      percent(impact, 'shakeChance', '撞击概率');
      ui.range(impact, '撞击弹性', 0.3, 5, 0.05, () => draft.shakeElastic,
        (v) => (draft.shakeElastic = v), (v) => v.toFixed(2));
      ui.range(impact, '横向位移', 0, 320, 1, () => draft.shakeX,
        (v) => (draft.shakeX = v), (v) => v + ' px');
      ui.range(impact, '纵向位移', 0, 320, 1, () => draft.shakeY,
        (v) => (draft.shakeY = v), (v) => v + ' px');
      ui.range(impact, 'Z 推拉', 0, 400, 1, () => draft.shakeZ,
        (v) => (draft.shakeZ = v), (v) => v + ' px');
      ui.range(impact, 'Z 压缩', 0, 24, 0.5, () => draft.shakeDepth,
        (v) => (draft.shakeDepth = v), (v) => v.toFixed(1) + '%');
      ui.range(impact, '撞击滚转', 0, 8, 0.1, () => draft.shakeRollDeg,
        (v) => (draft.shakeRollDeg = v), (v) => v.toFixed(1) + '°');
      ui.range(impact, '撞击入场', 0.01, 0.6, 0.01, () => draft.shakeAttack,
        (v) => (draft.shakeAttack = v), (v) => v.toFixed(2) + ' 秒');
      ui.range(impact, '撞击回摆', 0, 4, 0.05, () => draft.shakeSwing,
        (v) => (draft.shakeSwing = v), (v) => v.toFixed(2));
      ui.range(impact, '撞击时机', 0, 100, 1, () => draft.shakeAt,
        (v) => (draft.shakeAt = v), (v) => v + '%');
      ui.range(impact, '撞击削减', 0.2, 6, 0.05, () => draft.shakeDamping,
        (v) => (draft.shakeDamping = v), (v) => v.toFixed(2));
      ui.range(impact, '高速弹性削弱', 0, 200, 1, () => draft.shakeSpeedDamp,
        (v) => (draft.shakeSpeedDamp = v), (v) => v + '%');
      ui.range(impact, '削弱起始速度', 0, 3000, 10, () => draft.shakeSpeedFrom,
        (v) => (draft.shakeSpeedFrom = v), (v) => v + ' px/s');
      const impactCurve = h('canvas', { class: 'ts-curve', 'aria-label': '镜头撞击曲线预览' }) as HTMLCanvasElement;
      const impactCurveCard = h('div', { class: 'ts-curve-card' },
        h('div', { class: 'ts-curve-title', text: '撞击曲线' }),
        impactCurve,
        h('div', { class: 'ts-curve-hint', text: '橙色包络 · 蓝色纵向位移 · 青色横向位移 · 粉色滚转（归一化） · 静止满幅预览，随参数实时重绘' }));
      function drawImpactCurve() {
        const w = Math.max(240, Math.round(impactCurve.clientWidth || 480));
        const hgt = 118;
        const dpr = Math.min(2, window.devicePixelRatio || 1);
        if (impactCurve.width !== Math.round(w * dpr) || impactCurve.height !== Math.round(hgt * dpr)) {
          impactCurve.width = Math.round(w * dpr);
          impactCurve.height = Math.round(hgt * dpr);
        }
        const ctx = impactCurve.getContext('2d');
        if (!ctx) return;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, w, hgt);
        const elastic = Math.max(0.2, draft.shakeElastic);
        const damping = Math.max(0.15, draft.shakeDamping);
        const attack = Math.max(0.005, draft.shakeAttack);
        const swing = Math.max(0, draft.shakeSwing);
        // 与 signalWorld 的 spawnImpact/updateImpact 一致（静止触发 amplitude=1、frequency=1）。
        const decay = Math.max(0.02, (0.14 * elastic) / damping);
        const omega = swing < 0.02 ? 0 : (46 / Math.sqrt(elastic)) * swing;
        const span = Math.max(0.6, Math.min(6.5, attack + decay * 6.5 + attack * 0.35));
        const left = 10, right = w - 10, top = 10, bottom = hgt - 10;
        const mid = (top + bottom) / 2;
        const amplitude = Math.max(1, Math.abs(draft.shakeY), Math.abs(draft.shakeX));
        const tx = (t: number) => left + ((right - left) * t) / span;
        const ey = (v: number) => bottom - (bottom - top) * v;
        const dy = (v: number) => mid - (v / amplitude) * ((bottom - top) / 2);

        ctx.lineWidth = 1;
        ctx.strokeStyle = 'rgba(148,160,178,.22)';
        ctx.beginPath();
        ctx.moveTo(left, mid + 0.5);
        ctx.lineTo(right, mid + 0.5);
        ctx.stroke();

        // 撞击入场结束点。
        const ax = tx(Math.min(span, attack));
        ctx.setLineDash([2, 3]);
        ctx.strokeStyle = 'rgba(186,196,212,.28)';
        ctx.beginPath();
        ctx.moveTo(ax + 0.5, top);
        ctx.lineTo(ax + 0.5, bottom);
        ctx.stroke();
        ctx.setLineDash([]);

        const steps = 260;
        const env: [number, number][] = [];
        const waveY: [number, number][] = [];
        const waveX: [number, number][] = [];
        const waveRoll: [number, number][] = [];
        for (let i = 0; i <= steps; i += 1) {
          const t = (span * i) / steps;
          const rise = Math.min(1, Math.max(0, t / attack));
          const e = rise * rise * (3 - 2 * rise) * Math.exp(-Math.max(0, t - attack) / decay);
          env.push([tx(t), ey(Math.min(1, e))]);
          const oscY = omega ? Math.sin(t * omega + 0.55) : 1;
          const oscX = omega ? Math.sin(t * omega) : 1;
          const oscRoll = omega ? Math.sin(t * omega * 0.74 + 2.1) : 1;
          waveY.push([tx(t), dy(e * draft.shakeY * oscY)]);
          waveX.push([tx(t), dy(e * draft.shakeX * oscX)]);
          const rollNorm = draft.shakeRollDeg > 0.01 ? draft.shakeRollDeg : 0;
          waveRoll.push([tx(t), dy(e * rollNorm * oscRoll)]);
        }

        ctx.beginPath();
        env.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
        ctx.lineTo(tx(span), bottom);
        ctx.lineTo(left, bottom);
        ctx.closePath();
        const fill = ctx.createLinearGradient(0, top, 0, bottom);
        fill.addColorStop(0, 'rgba(224,149,106,.34)');
        fill.addColorStop(1, 'rgba(224,149,106,.02)');
        ctx.fillStyle = fill;
        ctx.fill();

        ctx.beginPath();
        env.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
        ctx.strokeStyle = 'rgba(224,149,106,.92)';
        ctx.lineWidth = 1.6;
        ctx.stroke();

        const strokeLine = (pts: [number, number][], color: string, width: number, dash?: number[]) => {
          ctx.setLineDash(dash ?? []);
          ctx.beginPath();
          pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
          ctx.strokeStyle = color;
          ctx.lineWidth = width;
          ctx.stroke();
          ctx.setLineDash([]);
        };
        strokeLine(waveX, 'rgba(112,220,224,.9)', 1.3, [4, 3]);
        strokeLine(waveRoll, 'rgba(232,145,220,.85)', 1.3);
        strokeLine(waveY, 'rgba(122,166,232,.95)', 1.5);

        ctx.fillStyle = 'rgba(186,196,212,.76)';
        ctx.font = '11px "Microsoft YaHei", sans-serif';
        ctx.fillText(`包络 ${decay.toFixed(2)}s`, left + 2, top + 10);
        ctx.fillText(
          `横 ${Math.round(draft.shakeX)}px · 纵 ${Math.round(draft.shakeY)}px · 滚转 ${draft.shakeRollDeg.toFixed(1)}°`,
          left + 2,
          bottom - 4,
        );
        ctx.fillText(`${span.toFixed(1)}s`, right - 26, bottom - 4);
      }
      ui.bindings.push(drawImpactCurve);
      if (typeof ResizeObserver !== 'undefined') new ResizeObserver(() => drawImpactCurve()).observe(impactCurve);
      impact.append(impactCurveCard);
      impact.append(h('div', { class: 'ts-hint', text: '换句时按概率触发一次弹性镜头撞击：横向、纵向、推拉、滚转与回摆的弹簧包络与文闪一致。撞击时机是句内的百分比（0% 即换句瞬间）；镜头高速运动时会按“高速弹性削弱”自动减小幅度。调到 0% 可完全关闭。' }));
      const lens = ui.group('镜头特效');
      percent(lens, 'cameraGlitch', '镜头故障');
      percent(lens, 'turnFx', '旋转失真');
      ui.range(lens, '失真时长', 100, 4000, 50, () => draft.turnMs, (v) => (draft.turnMs = Math.round(v)),
        (v) => (v / 1000).toFixed(2) + ' 秒');
      const lensNames = ['横带错位', '纵向滚动', '棱镜色散', '旋转缩放', '横条乱序', '水波', '方块拼贴', '镜像折叠'];
      const lensGrid = h('div', { class: 'world-choices world-pool', role: 'group', 'aria-label': '旋转失真样式' });
      const lensNote = h('div', { class: 'ts-hint' });
      lens.append(lensNote, lensGrid);
      ui.bindings.push(() => {
        const count = lensNames.filter((_, i) => draft.turnStyles & (1 << i)).length;
        lensNote.textContent = '已选 ' + count + ' 种 · 可多选，全不选即关闭；默认只启用较柔和的棱镜色散与旋转缩放。';
      });
      lensNames.forEach((label, i) => {
        const bit = 1 << i;
        const btn = h('button', { type: 'button', class: 'ts-seg-btn' }, label);
        btn.onclick = () => {
          draft.turnStyles = (draft.turnStyles ^ bit) & 255;
          ui.refresh();
        };
        ui.bindings.push(() => {
          const on = !!(draft.turnStyles & bit);
          btn.classList.toggle('is-on', on);
          btn.setAttribute('aria-pressed', String(on));
        });
        lensGrid.append(btn);
      });
      lens.append(h('div', { class: 'ts-hint', text: '全屏失真只在自动环绕旋转开始时触发（手动拖动不会触发）：每次环绕从已启用样式里随机选一种并保持，超过「失真时长」后平滑淡出；强度由上方「旋转失真」控制。' }));
      const crt = ui.group('电视画面');
      percent(crt, 'glitch', '电视故障');
      percent(crt, 'flicker', '电视频闪概率');
      percent(crt, 'transition', '文字出入场');
      crt.append(h('div', { class: 'ts-hint', text: '快速换句时自动减弱动效。调到 0% 可单独关闭。' }));
      ui.choices(
        crt,
        '歌词背景',
        ['自动随机', '原版辉光', '放射夕阳', '警示胶带', '复古海报', '监听磁带', '霓虹网格', '条码标签', '水墨印章', '重影字', '街头色块', '星月夜空', '故障封面', '心电律动'],
        ids(0, 14),
        () => (draft.backdrop < 0 ? 0 : Math.min(13, draft.backdrop + 1)),
        (id) => {
          draft.backdrop = id - 1;
        },
      );
      crt.append(h('div', { class: 'ts-hint', text: '自动随机：每块歌词屏按当前歌句的意境挑选主题；也可固定其中一种。背景配色会跟随舞台配色一起过渡。' }));
      const sw = ui.group('故障切换');
      ui.choices(
        sw,
        '换句方式',
        ['随机同时 / 顺序', '同时切换', '顺序切换'],
        [0, 1, 2],
        () => (draft.switchMode === 'sync' ? 1 : draft.switchMode === 'sweep' ? 2 : 0),
        (id) => {
          draft.switchMode = id === 1 ? 'sync' : id === 2 ? 'sweep' : 'mix';
        },
      );
      percent(sw, 'wordSwitch', '逐词换样式概率');
      ui.range(sw, '顺序间隔', 0, 250, 5, () => draft.sweepGap, (v) => (draft.sweepGap = v), (v) => v + ' ms');
      sw.append(
        h('div', {
          class: 'ts-hint',
          text: '每句歌词的电视屏可同时换故障样式，也可按“顺序间隔”逐屏轮流换；“随机同时 / 顺序”会每句随机抽一种。逐词换样式概率控制每个唱词开始时各屏单独换一次样式的概率，调到 0% 只在换句时切换。',
        }),
      );
      return [
        { id: 'stage', label: '舞台', titles: ['舞台灯光', '灯光样式', '吊顶灯具', '舞台配色'] },
        { id: 'camera', label: '运镜', titles: ['镜头节奏', '镜头撞击', '镜头特效'] },
        { id: 'lyrics', label: '歌词', titles: ['电视画面', '故障切换'] },
      ];
    },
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
      function select(field: keyof PixelOptions, title: string, names = ['关闭', '开启'], hint = '') {
        const box = ui.group(title);
        ui.choices(box, title, names, ids(0, names.length), () => draft[field], (v) => draft[field] = v);
        if (names.length === 4) box.lastElementChild?.classList.add('is-pair');
        if (hint) box.append(h('div', { class: 'ts-hint', text: hint }));
      }
      function slider(box: HTMLElement, field: keyof PixelOptions, label: string, min: number, max: number, hint: string) {
        ui.range(
          box, label, min, max, field === 'interval' ? 1 : 5,
          () => draft[field] as number,
          (v) => draft[field] = v,
          (v) => v + (field === 'interval' ? ' 秒' : '%'),
          { hint, defaultValue: pixelDefaults[field] as number },
        );
      }
      pool('acts', '演出方式', acts);
      select('camera', '立体镜头', ['自动接力','侧向跟拍','斜后追逐','高空俯瞰'],
        '镜头跟拍歌词的机位：自动接力会随段落切换，其余为固定角度。');
      select('fox', '围巾小狐', ['关闭', '开启'],
        '是否让系围巾的小狐狸作为引导角色一路跟随场景。');
      select('magic', '歌词触发星雨、花瓣与浪花', ['关闭', '开启'],
        '每唱到歌词时是否触发星雨、花瓣或浪花等像素特效。');
      const camera = ui.group('旅途节奏');
      slider(camera, 'motion', '跳跃与运镜', 0, 150,
        '每次跨过地标时跳跃与运镜的幅度；0% 几乎不跳，越大越动感。');
      slider(camera, 'depth', '透视深度', 0, 150,
        '远景与近景被拉开的纵深；越大空间越立体，0% 接近平面。');
      slider(camera, 'speed', '景物移动速度', 0, 200,
        '地标与景物掠过镜头的快慢；越大越有飞驰感，0% 基本静止。');
      slider(camera, 'sparks', '像素碎片', 0, 180,
        '歌词与地标迸出的像素碎片数量；越大越热闹，0% 完全关闭。');
      pool('scenes', '沿途风景', journeys, ['125deg,#ffa468,#51cace,#653ab9','#633b91,#ff9970,#362151',
        '#062941,#42c598,#123540','#3366ba,#ffebe1,#50abbe','#17124a,#ce4ab1,#131330','#0c94b5,#1e4f95,#17193b','#100e42,#9b6ee0,#221139']);
      const duration = ui.group('换景');
      slider(duration, 'interval', '每处停留', 10, 60,
        '每个地标或场景停驻的秒数；短一点换景更频繁，长一点更有停顿感。');
      select('detail', '像素密度', ['粗颗粒', '标准', '细腻'],
        '像素颗粒的精细程度：粗颗粒更复古，细腻更清晰但更吃性能。');
      select('translation', '译文', ['关闭', '开启'],
        '是否在歌词下方同时显示当前句的翻译。');
      const screen = ui.group('画面');
      slider(screen, 'size', '歌词大小', 65, 140,
        '歌词像素字的整体尺寸；越大越醒目，过小会不易读。');
      slider(screen, 'contrast', '背景压暗', 0, 75,
        '给背景叠加的压暗比例；越大歌词越突出，0% 保持原画亮度。');
      slider(screen, 'scan', '复古扫描线', 0, 60,
        '画面叠加的 CRT 扫描线强度；越大复古感越强，0% 关闭。');
      return [
        { id: 'act', label: '演出', titles: ['演出方式', '立体镜头', '围巾小狐', '歌词触发星雨、花瓣与浪花', '旅途节奏'] },
        { id: 'scenery', label: '风景', titles: ['沿途风景', '换景'] },
        { id: 'screen', label: '显示', titles: ['像素密度', '译文', '画面'] },
      ];
    },
  );
}
