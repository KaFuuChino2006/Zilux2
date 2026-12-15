import {effectPreview} from './effectPreview';
import {installSettingsSections} from './settingsSections';
/**
 * 「时之狭间」设置面板。
 *
 * 左侧用真实的 shijian 舞台跑一段合成歌词做实时预览；右侧按「钟盘 / 运镜 / 歌词」
 * 分组放参数与译文开关。预设是一组常用组合，不是另一套渲染；点下去只是改 draft。
 *
 * 以后要加参数：在 shijianSettings.ts 的 SHIJIAN_RANGES / SHIJIAN_SWITCHES 里添一行，
 * 再到下面的 GROUPS 里决定它归哪组；不归组也不会丢，会落到「其它」。
 */
import { h, icon, toast } from './dom';
import { createShijianStage } from './shijian';
import type { LumiereSongInput } from './lyricStage';
import {
  SHIJIAN_RANGES,
  SHIJIAN_SWITCHES,
  SHIJIAN_DEFAULTS,
  normalizeShijianSettings,
  saveShijianSettings,
  shijianSettings,
  type ShijianRangeKey,
  type ShijianSettings,
} from './shijianSettings';

/** 预览循环长度；四句各 4 秒，最后一句收尾后从头再来。 */
const PREVIEW_CYCLE_MS = 16000;

const PREVIEW_SONG: LumiereSongInput = {
  trackKey: 'shijian-settings-preview',
  title: '时之狭间',
  artist: '',
  album: '',
  durationMs: PREVIEW_CYCLE_MS,
  lyricOffsetMs: 0,
  lines: [
    { timeMs: 0, durationMs: 4000, text: '指先で触る 光る携帯電話の画面', translation: '指尖触碰 发光的手机画面', words: [] },
    { timeMs: 4000, durationMs: 4000, text: '時がほどける 狭間のなかで', translation: '时间在缝隙中缓缓松开', words: [] },
    { timeMs: 8000, durationMs: 4000, text: 'まだ名前のない この想いを', translation: '还没有名字的这份心意', words: [] },
    { timeMs: 12000, durationMs: 4000, text: '針は静かに 明日を指す', translation: '指针安静地指向明天', words: [] },
  ],
};

interface Preset {
  id: string;
  label: string;
  hint: string;
  values: Partial<ShijianSettings>;
}

const PRESETS: Preset[] = [
  { id: 'original', label: '默认', hint: '默认的钟盘距离、镜头手感与运镜幅度', values: { ...SHIJIAN_DEFAULTS } },
  { id: 'close', label: '近景', hint: '钟盘更大、镜头更积极，歌词更近', values: { clockScale: 1.06, movementSpeed: 1.3, cameraElasticity: 0.9, cameraDamping: 1.05, cameraDrift: 0.6, pointerElasticity: 0.9, lineAlpha: 0.92, sizeScale: 1.08 } },
  { id: 'blueprint', label: '蓝图', hint: '线稿更淡，镜头更稳，像一张未上墨的机械图', values: { clockScale: 1.08, movementSpeed: 0.72, cameraElasticity: 0.55, cameraDamping: 1.45, cameraDrift: 0.22, pointerElasticity: 0.55, lineAlpha: 0.4, sizeScale: 1.0 } },
  { id: 'quiet', label: '极简', hint: '镜头几乎不晃，只留指针与歌词', values: { clockScale: 0.84, movementSpeed: 0.22, cameraElasticity: 0.3, cameraDamping: 1.8, cameraDrift: 0, pointerElasticity: 0.35, lineAlpha: 0.62, sizeScale: 1.02, showTranslation: false } },
];

interface Group {
  title: string;
  hint: string;
  ranges: ShijianRangeKey[];
  /** 成对显示的紧凑参数：两列，不占一整行，说明收进 title。 */
  pairs?: Array<[ShijianRangeKey, ShijianRangeKey]>;
  switchKeys?: Array<(typeof SHIJIAN_SWITCHES)[number][0]>;
}

const GROUPS: Group[] = [
  {
    title: '钟盘',
    hint: '控制边缘刻度弧、线稿浓度与整张钟盘的体量。',
    ranges: [],
    pairs: [['clockScale', 'lineAlpha']],
  },
  {
    title: '运镜',
    hint: '镜头沿弧线推近、横移与倾斜；低弹性、高阻尼更稳，漂移控制呼吸感。',
    ranges: ['movementSpeed'],
    pairs: [['cameraElasticity', 'cameraDamping'], ['cameraDrift', 'pointerElasticity']],
  },
  {
    title: '歌词',
    hint: '字号与译文；长句会自动折行，译文跟在主歌词下方。',
    ranges: ['sizeScale'],
    switchKeys: ['showTranslation'],
  },
];

let opened: HTMLElement | null = null;

export function openShijianSettingsSheet(): void {
  if (opened) return;
  const previousFocus = document.activeElement as HTMLElement | null;
  let draft: ShijianSettings = shijianSettings();
  let disposed = false;
  let activePreset: string | null = null;

  const rangeByKey = new Map(SHIJIAN_RANGES.map((entry) => [entry[0], entry]));
  const presetButtons: HTMLButtonElement[] = [];
  const groupsHost = h('div', { class: 'ts-groups' });

  const timeline=effectPreview(PREVIEW_SONG);
  const previewRoot = h('div', { class: 'ts-preview-stage shijian-preview-stage' });
  const previewStage = createShijianStage({
    preview: {
      settings: () => draft,
      clock: () => timeline.position,
    },
  });

  previewRoot.append(previewStage.root);

  const updatePresetState = (): void => {
    for (const btn of presetButtons) btn.classList.toggle('is-on', btn.dataset.preset === activePreset);
  };

  const rangeRow = (key: ShijianRangeKey, compact = false): HTMLElement => {
    const entry = rangeByKey.get(key);
    if (!entry) return h('div');
    const [, label, min, max, step, hint] = entry;
    const value = h('span', { class: 'ts-value', text: draft[key].toFixed(2) });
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
      draft = normalizeShijianSettings({ ...draft, [key]: next });
      value.textContent = next.toFixed(2);
      activePreset = null;
      updatePresetState();
    };
    return h('div', { class: `ts-row shijian-row${compact ? ' is-compact' : ''}` },
      h('div', { class: 'ts-row-head' }, h('span', { class: 'ts-label', text: label }), value),
      input,
      ...(compact ? [] : [h('div', { class: 'shijian-row-hint', text: hint })]));
  };

  const switchRow = (key: (typeof SHIJIAN_SWITCHES)[number][0], label: string, onText: string, offText: string): HTMLElement => {
    const host = h('div', { class: 'ts-seg', style: 'flex-wrap:wrap' });
    for (const [id, text] of [['on', onText] as const, ['off', offText] as const]) {
      const on = id === 'on';
      const btn = h('button', { class: `ts-seg-btn${draft[key] === on ? ' is-on' : ''}`, type: 'button', text: on ? '开' : '关', title: text });
      btn.onclick = () => {
        host.querySelectorAll('button').forEach((item) => item.classList.toggle('is-on', item === btn));
        draft = normalizeShijianSettings({ ...draft, [key]: on });
        activePreset = null;
        updatePresetState();
      };
      host.append(btn);
    }
    return h('div', { class: 'ts-row' },
      h('div', { class: 'ts-row-head' }, h('span', { class: 'ts-label', text: label })), host);
  };

  const render = (): void => {
    groupsHost.replaceChildren();
    const used = new Set<ShijianRangeKey>();
    for (const group of GROUPS) {
      const box = h('div', { class: 'ts-group' });
      box.append(h('div', { class: 'ts-group-title', text: group.title }));
      for (const key of group.ranges) {
        used.add(key);
        box.append(rangeRow(key));
      }
      if (group.pairs?.length) {
        const grid = h('div', { class: 'shijian-pairs' });
        for (const [left, right] of group.pairs) {
          used.add(left);
          used.add(right);
          grid.append(rangeRow(left, true), rangeRow(right, true));
        }
        box.append(grid);
      }
      if (group.switchKeys) {
        for (const entry of SHIJIAN_SWITCHES) {
          if (!group.switchKeys.includes(entry[0])) continue;
          box.append(switchRow(entry[0], entry[1], entry[2], entry[3]));
        }
      }
      box.append(h('div', { class: 'shijian-group-hint', text: group.hint }));
      groupsHost.append(box);
    }
    const rest = SHIJIAN_RANGES.filter((entry) => !used.has(entry[0])).map((entry) => entry[0]);
    if (rest.length) {
      const box = h('div', { class: 'ts-group' });
      box.append(h('div', { class: 'ts-group-title', text: '其它' }));
      for (const key of rest) box.append(rangeRow(key));
      groupsHost.append(box);
    }
    installSettingsSections(groupsHost,[{"id":"part0","label":"钟盘","titles":["钟盘"]},{"id":"part1","label":"运镜","titles":["运镜"]},{"id":"part2","label":"歌词","titles":["歌词"]}]);
    updatePresetState();
  };

  const presetRow = h('div', { class: 'ts-seg shijian-presets' });
  for (const preset of PRESETS) {
    const btn = h('button', {
      class: 'ts-seg-btn',
      type: 'button',
      text: preset.label,
      title: preset.hint,
      'data-preset': preset.id,
      style: 'flex:1 1 0;min-width:0',
    }) as HTMLButtonElement;
    btn.onclick = () => {
      draft = normalizeShijianSettings({ ...SHIJIAN_DEFAULTS, ...preset.values });
      activePreset = preset.id;
      render();
    };
    presetButtons.push(btn);
    presetRow.append(btn);
  }

  const previewCol = h('div', { class: 'ts-preview-col shijian-preview-col' },
    h('div', { class: 'ts-preview-head' },
      h('div', { class: 'ts-preview-label', text: '实时预览' }),
      h('div', { class: 'shijian-preview-tag', text: '16 秒循环' })),
    previewRoot,
    presetRow,
    h('div', { class: 'ts-preview-hint', text: '拖动右侧滑杆会即时改变预览；这里只演示画面，不会动到正在播放的曲目。' }));

  render();

  const root = h('div', { class: 'sheet text-sheet shijian-sheet', id: 'shijian-settings' });
  const close = (): void => {
    if (disposed) return;
    disposed = true;
    document.removeEventListener('keydown', key, true);
    timeline.dispose();previewStage.dispose();
    root.remove();
    opened = null;
    previousFocus?.focus();
  };
  const key = (e: KeyboardEvent): void => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close();
    }
  };
  const reset = h('button', { class: 'ts-btn is-quiet', text: '恢复默认' });
  reset.onclick = () => {
    draft = { ...SHIJIAN_DEFAULTS };
    activePreset = 'original';
    render();
  };
  const cancel = h('button', { class: 'ts-btn', text: '取消' });
  cancel.onclick = close;
  const save = h('button', { class: 'ts-btn is-primary', text: '保存' });
  save.onclick = () => {
    saveShijianSettings(draft);
    toast('时之狭间设置已保存');
    close();
  };
  const exit = h('button', { class: 'icon-btn', title: '关闭' }, icon('close', 16));
  exit.onclick = close;

  root.append(h('div', { class: 'ts-panel', role: 'dialog', 'aria-modal': 'true', 'aria-label': '时之狭间设置' },
    h('div', { class: 'sheet-head lp-head ts-head' },
      h('div', { class: 'lp-head-text' },
        h('div', { class: 'sheet-title', text: '时之狭间设置' }),
        h('div', { class: 'lp-head-song', text: '播放效果 · 纸上刻度与逐字染墨' })),
      exit),
    h('div', { class: 'ts-body' }, previewCol, h('div', { class: 'ts-left' }, groupsHost)),
    h('div', { class: 'ts-foot' },
      h('div', { class: 'ts-foot-status', text: '预览实时生效；保存后应用到播放页，取消不会改动原设置' }),
      h('div', { class: 'ts-foot-actions' }, reset, cancel, save))));

  root.onpointerdown = (e) => {
    if (e.target === root) close();
  };
  installSettingsSections(groupsHost,[{"id":"part0","label":"钟盘","titles":["钟盘"]},{"id":"part1","label":"运镜","titles":["运镜"]},{"id":"part2","label":"歌词","titles":["歌词"]}]);
  document.body.append(root);
  opened = root;
  timeline.mount(root,song=>previewStage.setSong(song));previewStage.activate();
  document.addEventListener('keydown', key, true);
  exit.focus();
}
