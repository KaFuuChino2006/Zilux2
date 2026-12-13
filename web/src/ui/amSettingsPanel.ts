import {effectPreview} from './effectPreview';
import {installSettingsSections} from './settingsSections';
/**
 * 「AM 样式」设置面板：抬升节奏、排版、滚动、背景与封面、开关。
 *
 * 左侧预览是一个缩小后的真实 AM 舞台（含封面、左侧信息与歌词），
 * 用一段合成歌词循环播放；右侧滑杆即时改草稿，保存后写进播放页。
 */
import { h, icon, toast } from './dom';
import { AmStage } from './amStage';
import { playerState } from './player';
import type { LyricDoc } from './lyrics';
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
      // 预览里专门留一个长音词，长音辉光滑杆才看得出变化。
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

function formatValue(key: RangeKey, value: number, unit: string): string {
  if (key === 'activeRatio') return `${Math.round(value * 100)}%`;
  if (key === 'lineLift' || key === 'wordLift') return value.toFixed(3);
  if (key === 'bgSpin') return value <= 0 ? '静止' : `${value}s/圈`;
  if (key === 'prevOpacity') return value.toFixed(2);
  if (key === 'prevBlur') return `${value.toFixed(1)}px`;
  if (key === 'manualHold') return `${value.toFixed(1)}s`;
  if (unit === '×') return `${value.toFixed(2)}×`;
  return `${value}${unit}`;
}

export function openAmSettingsSheet(): void {
  if (opened) return;
  const previousFocus = document.activeElement as HTMLElement | null;
  let draft: AmSettings = amSettings();
  let disposed = false;

  let doc = buildPreviewDoc();
  const timeline=effectPreview({...doc,title:'AM',album:'',artist:'',lyricOffsetMs:0,durationMs:CYCLE_MS},'advance');
  const stage = new AmStage();
  stage.root.inert=true;stage.activate();
  const stageHost = h('div', { class: 'am-set-scale' }, stage.root);
  const frame = h('div', { class: 'am-set-frame' }, stageHost);

  const paintScale = (): void => {
    const width = frame.clientWidth || 640;
    stageHost.style.setProperty('--am-preview-scale', String(Math.min(width/STAGE_W,(frame.clientHeight||360)/900)));
  };
  const scaleObserver = new ResizeObserver(paintScale);
  scaleObserver.observe(frame);
  paintScale();

  let applied:AmSettings|undefined;
  const paintStage = (): void => {
    if(applied!==draft){stage.setSettings(draft);applied=draft}
    stage.update(doc,timeline.position+timeline.song.lyricOffsetMs,timeline.song.durationMs,timeline.playing,playerState().track??null,timeline.song.lyricOffsetMs);
  };
  const inputs = new Map<RangeKey, HTMLInputElement>();
  const values = new Map<RangeKey, HTMLElement>();

  const rangeRow = (key: RangeKey): HTMLElement => {
    const meta = AM_SETTINGS_RANGES.find((item) => item.key === key);
    if (!meta) return h('div');
    const value = h('span', { class: 'ts-value', text: formatValue(key, draft[key], meta.unit) });
    const input = h('input', {
      class: 'ts-range',
      type: 'range',
      min: String(meta.min),
      max: String(meta.max),
      step: String(meta.step),
      value: String(draft[key]),
      'aria-label': meta.label,
      title: meta.hint,
    }) as HTMLInputElement;
    input.oninput = () => {
      draft = { ...draft, [key]: Number(input.value) };
      value.textContent = formatValue(key, draft[key], meta.unit);
      paintStage();
    };
    inputs.set(key, input);
    values.set(key, value);
    return h(
      'div',
      { class: 'ts-row' },
      h('div', { class: 'ts-row-head' }, h('span', { class: 'ts-label', text: meta.label }), value),
      input,
      h('div', { class: 'shijian-row-hint', text: meta.hint }),
    );
  };

  const switchRow = (key: 'showTrans' | 'showDots' | 'hotGold', label: string): HTMLElement => {
    const host = h('div', { class: 'ts-seg', 'data-setting': key });
    const buttons: HTMLButtonElement[] = [];
    for (const on of [true, false]) {
      const btn = h('button', {
        class: `ts-seg-btn${draft[key] === on ? ' is-on' : ''}`,
        type: 'button',
        text: key === 'hotGold' ? (on ? '金色' : '正常' ) : (on ? '显示' : '隐藏'),
      }) as HTMLButtonElement;
      btn.dataset.value = String(on);
      btn.onclick = () => {
        draft = { ...draft, [key]: on };
        buttons.forEach((item) => item.classList.toggle('is-on', item === btn));
        paintStage();
      };
      buttons.push(btn);
      host.append(btn);
    }
    return h('div', { class: 'ts-row' }, h('div', { class: 'ts-row-head' }, h('span', { class: 'ts-label', text: label })), host);
  };

  const duetRow = (): HTMLElement => {
    const host = h('div', { class: 'ts-seg', 'data-setting': 'duetMode' });
    const options: Array<{ value: AmSettings['duetMode']; label: string }> = [
      { value: 'auto', label: '自动' },
      { value: 'always', label: '按句交替' },
      { value: 'off', label: '关闭' },
    ];
    const buttons: HTMLButtonElement[] = [];
    options.forEach((opt) => {
      const btn = h('button', {
        class: `ts-seg-btn${draft.duetMode === opt.value ? ' is-on' : ''}`,
        type: 'button',
        text: opt.label,
      }) as HTMLButtonElement;
      btn.dataset.value = opt.value;
      btn.onclick = () => {
        draft = { ...draft, duetMode: opt.value };
        buttons.forEach((item) => item.classList.toggle('is-on', item === btn));
        paintStage();
      };
      buttons.push(btn);
      host.append(btn);
    });
    return h('div', { class: 'ts-row' },
      h('div', { class: 'ts-row-head' }, h('span', { class: 'ts-label', text: '左右分层' })),
      host,
      h('div', { class: 'shijian-row-hint', text: '自动：遇到「A：」这类前缀后，同一歌手的后续句子保持在该侧，直到出现下一个名字；按句交替：每句轮流左右。' }));
  };

  const groups = h(
    'div',
    { class: 'ts-groups' },
    h('div', { class: 'ts-group' },
      h('div', { class: 'ts-group-title', text: '抬升节奏' }),
      rangeRow('step'),
      rangeRow('duration'),
      rangeRow('activeRatio')),
    h('div', { class: 'ts-group' },
      h('div', { class: 'ts-group-title', text: '排版' }),
      rangeRow('fontScale'),
      rangeRow('lineHeight'),
      rangeRow('lineLift'),
      rangeRow('wordLift'),
      rangeRow('idle'),
      rangeRow('glow')),
    h('div', { class: 'ts-group' },
      h('div', { class: 'ts-group-title', text: '滚动' }),
      rangeRow('smooth'),
      rangeRow('manualHold')),
    h('div', { class: 'ts-group' },
      h('div', { class: 'ts-group-title', text: '背景与封面' }),
      rangeRow('bgSpin'),
      rangeRow('bgBlur'),
      rangeRow('bgSat'),
      rangeRow('bgDim'),
      rangeRow('coverZoom')),
    h('div', { class: 'ts-group' },
      h('div', { class: 'ts-group-title', text: '歌词细节' }),
      rangeRow('prevOpacity'),
      rangeRow('prevBlur'),
      rangeRow('exitMs'),
      rangeRow('hotGlow')),
    h('div', { class: 'ts-group' },
      h('div', { class: 'ts-group-title', text: '显示' }),
      duetRow(),
      switchRow('showTrans', '译文'),
      switchRow('showDots', '句前三白点'),
      switchRow('hotGold', '长音金色')),
  );

  const previewCol = h(
    'div',
    { class: 'ts-preview-col shijian-preview-col' },
    h('div', { class: 'ts-preview-head' },
      h('div', { class: 'ts-preview-label', text: '实时预览' }),
      h('div', { class: 'shijian-preview-tag', text: '整页缩略' })),
    frame,
    h('div', { class: 'ts-preview-hint', text: '这是 AM 播放页的等比缩略；所有滑杆都会即时反映到预览，不会动到正在播放的曲目。' }),
  );

  const root = h('div', { class: 'sheet text-sheet shijian-sheet', id: 'am-settings' });
  const close = (): void => {
    if (disposed) return;
    disposed = true;
    timeline.dispose();
    scaleObserver.disconnect();
    document.removeEventListener('keydown', key, true);
    stage.dispose();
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
    draft = { ...AM_SETTINGS_DEFAULT };
    for (const meta of AM_SETTINGS_RANGES) {
      const input = inputs.get(meta.key);
      if (input) input.value = String(draft[meta.key]);
      const node = values.get(meta.key);
      if (node) node.textContent = formatValue(meta.key, draft[meta.key], meta.unit);
    }
    groups.querySelectorAll<HTMLElement>('.ts-seg[data-setting]').forEach((seg) => {
      const key = seg.dataset.setting;
      const current = key === 'showTrans' || key === 'showDots' || key === 'hotGold' || key === 'duetMode' ? draft[key as keyof AmSettings] : null;
      seg.querySelectorAll<HTMLButtonElement>('.ts-seg-btn').forEach((btn) => {
        const raw = btn.dataset.value;
        const value = raw === 'true' ? true : raw === 'false' ? false : raw;
        btn.classList.toggle('is-on', value === current);
      });
    });
    paintStage();
  };
  const cancel = h('button', { class: 'ts-btn', text: '取消' });
  cancel.onclick = close;
  const save = h('button', { class: 'ts-btn is-primary', text: '保存' });
  save.onclick = () => {
    saveAmSettings(draft);
    toast('AM 样式设置已保存');
    close();
  };
  const exit = h('button', { class: 'icon-btn', title: '关闭' }, icon('close', 16));
  exit.onclick = close;

  root.append(
    h('div', { class: 'ts-panel', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'AM 样式设置' },
      h('div', { class: 'sheet-head lp-head ts-head' },
        h('div', { class: 'lp-head-text' },
          h('div', { class: 'sheet-title', text: 'AM 样式设置' }),
          h('div', { class: 'lp-head-song', text: '播放效果 · 歌词、排版与背景' })),
        exit),
      h('div', { class: 'ts-body' }, previewCol, h('div', { class: 'ts-left' }, groups)),
      h('div', { class: 'ts-foot' },
        h('div', { class: 'ts-foot-status', text: '预览实时生效；保存后应用到播放页，取消不会改动原设置' }),
        h('div', { class: 'ts-foot-actions' }, reset, cancel, save))));

  root.onpointerdown = (e) => {
    if (e.target === root) close();
  };
  installSettingsSections(groups,[{"id":"part0","label":"节奏","titles":["抬升节奏","滚动"]},{"id":"part1","label":"排版","titles":["排版","歌词细节"]},{"id":"part2","label":"背景","titles":["背景与封面"]},{"id":"part3","label":"显示","titles":["显示"]}]);
  document.body.append(root);
  opened = root;
  timeline.mount(root,song=>{
    doc={kind:'yrc',trackKey:song.trackKey,lines:song.lines.map(line=>({...line,words:[...line.words]}))};
  },paintStage);
  document.addEventListener('keydown', key, true);
  exit.focus();
}
