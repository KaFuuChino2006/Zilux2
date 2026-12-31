import {effectPreview} from './effectPreview';
import {installSettingsSections} from './settingsSections';
/**
 * 「零散」设置面板。
 *
 * 左边用真实的零散舞台跑一段合成歌词做实时预览；右边按「运镜 / 散字 / 排版」分组。
 *
 * 以后加参数：在 zhiyeSettings.ts 的 ZHIYE_RANGES 里添一行，再到下面 GROUPS 里决定归组；
 * 不归组也不会丢，会落到「其它」。
 */
import { songWithCredits } from './songCredits';
import { h, icon, toast } from './dom';
import { createZhiyeStage } from './zhiye';
import { onPlayer, playerState } from './player';
import { onlineArtwork } from '../online/artwork';
import type { LumiereSongInput } from './lyricStage';
import {
  ZHIYE_DEFAULTS,
  ZHIYE_RANGES,
  normalizeZhiyeSettings,
  saveZhiyeSettings,
  zhiyeSettings,
  ZHIYE_TEXT_MODES,
  type ZhiyeBgMode,
  type ZhiyeTextMode,
  type ZhiyeRangeKey,
  type ZhiyeSettings,
} from './zhiyeSettings';

/** 预览循环长度：四句各 4 秒。 */
const PREVIEW_CYCLE_MS = 16000;

const PREVIEW_SONG: LumiereSongInput = {
  trackKey: 'zhiye-settings-preview',
  title: '零散',
  artist: '',
  album: '',
  durationMs: PREVIEW_CYCLE_MS,
  lyricOffsetMs: 0,
  lines: [
    { timeMs: 0, durationMs: 4000, text: '散在纸上的字 等你唱到才聚', translation: '', words: [] },
    { timeMs: 4000, durationMs: 4000, text: '风把整页吹亮 又轻轻翻过去', translation: '', words: [] },
    { timeMs: 8000, durationMs: 4000, text: '一句一句飞回 该在的位置上', translation: '', words: [] },
    { timeMs: 12000, durationMs: 4000, text: '余下的墨迹 还在慢慢游走', translation: '', words: [] },
  ],
};

/**
 * 预览曲目：歌词永远是这几句合成句，但封面要跟当前播放的歌走——
 * 「零散」的底色、文字颜色与云层都吃封面的明暗，写死没有 coverUrl 的预览只能看到兜底色，
 * 看起来就是「设置里不显示封面」。
 */
const previewSongForTrack = (): LumiereSongInput => {
  const track = playerState().track;
  return track ? { ...PREVIEW_SONG, coverUrl: onlineArtwork(track, 300) } : PREVIEW_SONG;
};

/** 封面换成别的歌才值得重建一次世界；位置更新每秒好几次，不能每次都 setSong。 */
const coverSignature = (): string => {
  const track = playerState().track;
  return track ? `${track.source}:${track.id}|${onlineArtwork(track, 300)}` : '';
};

interface Preset {
  id: string;
  label: string;
  hint: string;
  values: Partial<ZhiyeSettings>;
}

const PRESETS: Preset[] = [
  { id: 'original', label: '默认', hint: '标准的手感：镜头两端都慢，散字密度适中', values: { ...ZHIYE_DEFAULTS } },
  {
    id: 'slow',
    label: '缓长',
    hint: '换句更慢、跟随更明显，像镜头在纸面上慢慢推',
    values: { cameraMoveMs: 1600, followAmp: 0.46, curveX1: 0.5, curveX2: 0.28, driftScale: 1.15 },
  },
  {
    id: 'quiet',
    label: '安静',
    hint: '散字更少更稳，镜头几乎不跟，只让句子飞过来',
    values: { density: 1, lifeSec: 18, driftScale: 0.5, spinScale: 0.35, followAmp: 0.12, cameraMoveMs: 1200 },
  },
  {
    id: 'lively',
    label: '活跃',
    hint: '字多、转得明显、寿命短，整页一直在换',
    values: { density: 3, lifeSec: 8, driftScale: 1.6, spinScale: 1.6, followAmp: 0.42, cameraMoveMs: 780 },
  },
];

interface Group {
  title: string;
  hint: string;
  ranges: ZhiyeRangeKey[];
  pairs?: Array<[ZhiyeRangeKey, ZhiyeRangeKey]>;
  /** 这一组要不要在滑杆下面挂一张可拖的曲线图（目前只给运镜用）。 */
  curve?: boolean;
}

const GROUPS: Group[] = [
  {
    title: '运镜',
    hint: '换句时镜头沿这条贝塞尔曲线走到句子位置：在图上直接拖两个控制点，两端越平，起手与落座就越轻。',
    ranges: ['followAmp', 'idleDrift', 'camSway', 'camSwaySpeed', 'cameraMoveMs', 'cameraLead', 'rollRange', 'rollFollow'],
    curve: true,
  },
  {
    title: '散字',
    hint: '散在整页上的字：密度、寿命，以及它们自己游走与自转的幅度。',
    ranges: ['density', 'lifeSec'],
    pairs: [['driftScale', 'spinScale']],
  },
  {
    title: '排版',
    hint: '拼成整句时的字号、前后纵深，以及这一行字的倾角：整句可以整体歪一点，每颗字再各自带一点角度。',
    ranges: ['sizeScale', 'depthScale', 'seatTilt', 'lineTilt', 'idleDisperseMs'],
  },
];

let opened: HTMLElement | null = null;

export function openZhiyeSettingsSheet(): void {
  if (opened) return;
  const previousFocus = document.activeElement as HTMLElement | null;
  let draft: ZhiyeSettings = zhiyeSettings();
  let disposed = false;
  let stopCoverWatch: (() => void) | null = null;
  let coverSeen = '';
  let activePreset: string | null = null;

  const rangeByKey = new Map(ZHIYE_RANGES.map((entry) => [entry[0], entry]));
  const presetButtons: HTMLButtonElement[] = [];
  const groupsHost = h('div', { class: 'ts-groups' });

  const timeline=effectPreview(previewSongForTrack());
  const previewRoot = h('div', { class: 'ts-preview-stage shijian-preview-stage zhiye-preview-stage' });
  const previewStage = createZhiyeStage({
    preview: { clock: () => timeline.position,settings:()=>draft },
  });
  previewRoot.append(previewStage.root);

  const apply = (next: ZhiyeSettings): void => {
    draft = next;

    previewStage.applyTextSettings();
    activePreset = null;
    updatePresetState();
  };

  const updatePresetState = (): void => {
    for (const btn of presetButtons) btn.classList.toggle('is-on', btn.dataset.preset === activePreset);
  };

  const rangeRow = (key: ZhiyeRangeKey, compact = false): HTMLElement => {
    const entry = rangeByKey.get(key);
    if (!entry) return h('div');
    const [, label, min, max, step, hint] = entry;
    const unit = key === 'cameraMoveMs' ? ' ms' : key === 'lifeSec' ? ' s' : '';
    const value = h('span', { class: 'ts-value', text: `${draft[key].toFixed(step < 1 ? 2 : 0)}${unit}` });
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
      value.textContent = `${next.toFixed(step < 1 ? 2 : 0)}${unit}`;
      apply(normalizeZhiyeSettings({ ...draft, [key]: next }));
    };
    return h(
      'div',
      { class: `ts-row zhiye-row${compact ? ' is-compact' : ''}` },
      h('div', { class: 'ts-row-head' }, h('span', { class: 'ts-label', text: label }), value),
      input,
      ...(compact ? [] : [h('div', { class: 'shijian-row-hint', text: hint })]),
    );
  };

  /** 换句曲线：沿用文闪/重合那块画布的画法与手感。 */
  const curveEditor = (): HTMLCanvasElement => {
    const canvas = h('canvas', {
      class: 'zhiye-curve',
      width: '640',
      height: '300',
      style: 'display:block;width:100%;height:auto;touch-action:none;cursor:crosshair',
      'aria-label': '换句镜头速度曲线',
    }) as HTMLCanvasElement;
    const inset = 16;
    const w = canvas.width - inset * 2;
    const hgt = canvas.height - inset * 2;
    const px = (x: number): number => inset + x * w;
    const py = (y: number): number => inset + (2 - y) * hgt / 3;
    const read = (): number[] => [draft.curveX1, draft.curveY1, draft.curveX2, draft.curveY2];
    const draw = (): void => {
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      const css = getComputedStyle(canvas);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.strokeStyle = css.getPropertyValue('--line-strong');
      ctx.lineWidth = 2;
      ctx.beginPath();
      for (let i = 0; i <= 8; i += 1) {
        const gx = inset + (i * w) / 8;
        const gy = inset + (i * hgt) / 8;
        ctx.moveTo(gx, inset);
        ctx.lineTo(gx, inset + hgt);
        ctx.moveTo(inset, gy);
        ctx.lineTo(inset + w, gy);
      }
      ctx.stroke();
      const [x1, y1, x2, y2] = read();
      ctx.fillStyle = css.getPropertyValue('--muted');
      ctx.strokeStyle = css.getPropertyValue('--muted');
      ctx.font = '20px system-ui';
      for (const y of [0, 1]) {
        ctx.beginPath();
        ctx.moveTo(inset, py(y));
        ctx.lineTo(inset + w, py(y));
        ctx.stroke();
        ctx.fillText(y ? '100%' : '0%', inset + 4, py(y) - 5);
      }
      ctx.beginPath();
      ctx.moveTo(px(0), py(0));
      ctx.lineTo(px(x1), py(y1));
      ctx.moveTo(px(1), py(1));
      ctx.lineTo(px(x2), py(y2));
      ctx.stroke();
      ctx.strokeStyle = css.getPropertyValue('--accent');
      ctx.fillStyle = ctx.strokeStyle;
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.moveTo(px(0), py(0));
      ctx.bezierCurveTo(px(x1), py(y1), px(x2), py(y2), px(1), py(1));
      ctx.stroke();
      const dots: Array<[number, number, number]> = [[0, 0, 4], [x1, y1, 10], [x2, y2, 10], [1, 1, 4]];
      for (const [x, y, r] of dots) {
        ctx.beginPath();
        ctx.arc(px(x), py(y), r, 0, Math.PI * 2);
        ctx.fill();
      }
    };
    let handle = 0;
    const moveHandle = (e: PointerEvent): void => {
      if (!canvas.hasPointerCapture(e.pointerId)) return;
      const box = canvas.getBoundingClientRect();
      const next = read();
      const v = 2 - 3 * (((e.clientY - box.top) / box.height) * canvas.height - inset) / hgt;
      next[handle] = Math.max(0, Math.min(1, ((e.clientX - box.left) / box.width * canvas.width - inset) / w));
      next[handle + 1] = Math.max(-1, Math.min(2, v));
      apply(normalizeZhiyeSettings({
        ...draft,
        curveX1: next[0],
        curveY1: next[1],
        curveX2: next[2],
        curveY2: next[3],
      }));
      draw();
    };
    canvas.onpointerdown = (e) => {
      if (!e.isPrimary) return;
      const box = canvas.getBoundingClientRect();
      const x = ((e.clientX - box.left) / box.width) * canvas.width - inset;
      const y = ((e.clientY - box.top) / box.height) * canvas.height;
      const now = read();
      const dist = (i: number): number => Math.hypot(x - w * now[i], y - py(now[i + 1]));
      handle = dist(0) <= dist(2) ? 0 : 2;
      canvas.setPointerCapture(e.pointerId);
      moveHandle(e);
    };
    canvas.onpointermove = moveHandle;
    canvas.onpointerup = () => draw();
    // 画布还没进 DOM 时 getComputedStyle 拿不到变量，所以等一帧再画。
    window.requestAnimationFrame(draw);
    return canvas;
  };

  /** 背景不是滑杆：一组分段按钮 + 一个取色器，选完立刻生效。 */
  const bgGroup = (): HTMLElement => {
    const box = h('div', { class: 'ts-group' });
    box.append(h('div', { class: 'ts-group-title', text: '背景' }));
    const options: Array<[ZhiyeBgMode, string, string]> = [
      ['cover', '跟随封面', '取封面的两块主色调淡铺在纸的两头；换歌时整页色温跟着封面走'],
      ['auto', '自动渐变', '从封面挑几种颜色随机落在纸上，再模糊一层，像云；每次换歌重新铺'],
      ['custom', '自定义', '用下面这个颜色铺满整页，字色按深浅自动换成墨色或浅色'],
      ['white', '白', '纯白纸，最干净'],
      ['black', '黑', '深色纸：字会自动换成浅色墨，夜里看不刺眼'],
    ];
    const seg = h('div', { class: 'ts-seg zhiye-bg-seg' });
    for (const [id, label, hint] of options) {
      const btn = h('button', {
        class: `ts-seg-btn${draft.bgMode === id ? ' is-on' : ''}`,
        type: 'button',
        text: label,
        title: hint,
        style: 'flex:1 1 0;min-width:0',
      }) as HTMLButtonElement;
      btn.onclick = () => {
        apply(normalizeZhiyeSettings({ ...draft, bgMode: id }));
        render();
      };
      seg.append(btn);
    }
    box.append(seg);
    if (draft.bgMode === 'custom') {
      const input = h('input', {
        class: 'zhiye-bg-color',
        type: 'color',
        value: draft.bgColor,
        'aria-label': '底色',
      }) as HTMLInputElement;
      input.oninput = () => {
        apply(normalizeZhiyeSettings({ ...draft, bgMode: 'custom', bgColor: input.value }));
      };
      box.append(
        h('div', { class: 'ts-row zhiye-row' },
          h('div', { class: 'ts-row-head' },
            h('span', { class: 'ts-label', text: '底色' }),
            input),
        ),
      );
    }
    box.append(h('div', { class: 'shijian-group-hint', text: '底色只属于零散这一档：换主题不会覆盖它。' }));
    return box;
  };

  /** 字色也照文闪的口径：四个来源 + 一个取色器。 */
  const textGroup = (): HTMLElement => {
    const box = h('div', { class: 'ts-group' });
    box.append(h('div', { class: 'ts-group-title', text: '文字颜色' }));
    const seg = h('div', { class: 'ts-seg zhiye-bg-seg' });
    for (const [id, label, hint] of ZHIYE_TEXT_MODES) {
      const btn = h('button', {
        class: `ts-seg-btn${draft.textMode === id ? ' is-on' : ''}`,
        type: 'button',
        text: label,
        title: hint,
        style: 'flex:1 1 0;min-width:0',
      }) as HTMLButtonElement;
      btn.onclick = () => {
        apply(normalizeZhiyeSettings({ ...draft, textMode: id as ZhiyeTextMode }));
        render();
      };
      seg.append(btn);
    }
    box.append(seg);
    if (draft.textMode === 'custom') {
      const input = h('input', {
        class: 'zhiye-bg-color',
        type: 'color',
        value: draft.textColor,
        'aria-label': '文字颜色',
      }) as HTMLInputElement;
      input.oninput = () => {
        apply(normalizeZhiyeSettings({ ...draft, textMode: 'custom', textColor: input.value }));
      };
      box.append(
        h('div', { class: 'ts-row zhiye-row' },
          h('div', { class: 'ts-row-head' },
            h('span', { class: 'ts-label', text: '字色' }),
            input),
        ),
      );
    }
    // 全部辉光：平时只有重点词发光，打开后整句每颗字都带一圈同色光晕。
    const glowSeg = h('div', { class: 'ts-seg zhiye-bg-seg' });
    for (const [on, label] of [[false, '重点词发光'], [true, '全部辉光']] as Array<[boolean, string]>) {
      const btn = h('button', {
        class: `ts-seg-btn${draft.glowAll === on ? ' is-on' : ''}`,
        type: 'button',
        text: label,
        title: on ? '整句每颗字都带同色光晕；字多时会明显更吃显卡' : '只有重点词带光晕',
        style: 'flex:1 1 0;min-width:0',
      }) as HTMLButtonElement;
      btn.onclick = () => {
        apply(normalizeZhiyeSettings({ ...draft, glowAll: on }));
        render();
      };
      glowSeg.append(btn);
    }
    box.append(
      h('div', { class: 'ts-row zhiye-row' },
        h('div', { class: 'ts-row-head' },
          h('span', { class: 'ts-label', text: '辉光' }),
        ),
      ),
      glowSeg,
    );
    box.append(h('div', { class: 'shijian-group-hint', text: '重点词不受这里影响：它们跟着封面色板走。' }));
    return box;
  };

  /** 纸面：四个开关，全是「有没有味道」的事，不影响可用性。 */
  const paperGroup = (): HTMLElement => {
    const box = h('div', { class: 'ts-group' });
    box.append(h('div', { class: 'ts-group-title', text: '纸面' }));
    const toggles: Array<[keyof ZhiyeSettings, string, string]> = [
      ['overprint', '叠印', '唱过的句子散完后在座位上留一层淡墨，越唱越厚（最近 8 句）'],
      ['thread', '牵丝', '上一句最后一字连一笔到这一句第一字，整句唱完自己化开'],
      ['breath', '呼吸', '每句开唱时镜头轻轻呼一口气，另叠一层约 30 秒的极缓潮汐'],
      ['inkBloom', '墨晕', '重点词落座时先晕开一圈淡墨再收回'],
      ['trail', '飞白', '句子散开时字后面拖一串墨点，像毛笔提起来'],
      ['pageNumber', '页码', '间奏超过 4 秒时，右下角浮出「第 n 句 · 共 m 句」，2 秒后淡掉'],
    ];
    // 六个开关排成 3×2 的紧凑网格：竖排一排「叠印 · 开」要占掉六行高度，
    // 而这六个都只是味道开关，不需要那么大的点击面。开/关用圆点与底色表达，
    // 文字只留名字，鼠标悬停仍给完整说明。
    const grid = h('div', { class: 'ts-paper-switches' });
    for (const [key, label, hint] of toggles) {
      const on = draft[key] !== false;
      const btn = h('button', {
        class: `ts-paper-chip${on ? ' is-on' : ''}`,
        type: 'button',
        title: `${hint}（点击${on ? '关闭' : '开启'}）`,
        'aria-pressed': on ? 'true' : 'false',
      }) as HTMLButtonElement;
      btn.append(h('i', { class: 'ts-paper-dot' }), h('span', { text: label }));
      btn.onclick = () => {
        apply(normalizeZhiyeSettings({ ...draft, [key]: !on } as Partial<ZhiyeSettings>));
        render();
      };
      grid.append(btn);
    }
    box.append(grid);
    box.append(rangeRow('paperStrength'));
    box.append(h('div', { class: 'shijian-group-hint', text: '开关决定要不要，强度决定有多少。滑到 0 等于全部关掉；调到 1 是设计值。' }));
    return box;
  };

  const render = (): void => {
    const scrollHost = groupsHost.parentElement;
    const keepScroll = scrollHost ? scrollHost.scrollTop : 0;
    groupsHost.replaceChildren();
    groupsHost.append(bgGroup());
    groupsHost.append(textGroup());
    groupsHost.append(paperGroup());
    const used = new Set<ZhiyeRangeKey>();
    // 纸面强度在 paperGroup() 里已经画过滑杆，别再落到「其它」。
    used.add('paperStrength');
    for (const group of GROUPS) {
      const box = h('div', { class: 'ts-group' });
      box.append(h('div', { class: 'ts-group-title', text: group.title }));
      for (const key of group.ranges) {
        used.add(key);
        box.append(rangeRow(key));
      }
      if (group.curve) {
        // 和其它效果同一块曲线画布：640×300、八宫格、0%/100% 标线、两个可拖控制点。
        const card = h('div', { class: 'ts-curve-card' });
        card.append(h('div', { class: 'ts-curve-title', text: '换句镜头速度曲线' }));
        card.append(curveEditor());
        card.append(h('div', { class: 'ts-curve-hint', text: '横轴是本句演唱进度，纵轴是镜头相对速度；拖两个控制点即时生效。' }));
        used.add('curveX1');
        used.add('curveY1');
        used.add('curveX2');
        used.add('curveY2');
        box.append(card);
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
      box.append(h('div', { class: 'shijian-group-hint', text: group.hint }));
      groupsHost.append(box);
    }
    const rest = ZHIYE_RANGES.filter((entry) => !used.has(entry[0])).map((entry) => entry[0]);
    if (rest.length) {
      const box = h('div', { class: 'ts-group' });
      box.append(h('div', { class: 'ts-group-title', text: '其它' }));
      for (const key of rest) box.append(rangeRow(key));
      groupsHost.append(box);
    }

    installSettingsSections(groupsHost,[{"id":"part0","label":"外观","titles":["背景","文字颜色","纸面"]},{"id":"part1","label":"运镜","titles":["运镜"]},{"id":"part2","label":"散字","titles":["散字"]},{"id":"part3","label":"排版","titles":["排版"]}]);
    // replaceChildren 会把高度清零，滚动位置跟着回到顶部；这里补回去。
    if (scrollHost) scrollHost.scrollTop = keepScroll;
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
      const next = normalizeZhiyeSettings({ ...ZHIYE_DEFAULTS, ...preset.values });
      draft = next;
      previewStage.applyTextSettings();
      activePreset = preset.id;
      render();
    };
    presetButtons.push(btn);
    presetRow.append(btn);
  }

  const previewCol = h(
    'div',
    { class: 'ts-preview-col shijian-preview-col' },
    h(
      'div',
      { class: 'ts-preview-head' },
      h('div', { class: 'ts-preview-label', text: '实时预览' }),
      h('div', { class: 'shijian-preview-tag', text: '16 秒循环' }),
    ),
    previewRoot,
    presetRow,
    h('div', {
      class: 'ts-preview-hint',
      text: '拖动滑杆会即时改变预览；这里只演示画面，不会动到正在播放的曲目。',
    }),
  );

  render();

  const root = h('div', { class: 'sheet text-sheet shijian-sheet', id: 'zhiye-settings' });
  const close = (): void => {
    if (disposed) return;
    disposed = true;
    document.removeEventListener('keydown', key, true);
    stopCoverWatch?.();
    stopCoverWatch = null;
    timeline.dispose();previewStage.dispose();
    root.remove();
    opened = null;
    previousFocus?.focus();
  };
  const key = (e: KeyboardEvent): void => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      // 关窗 ≠ 接受：草稿没有保存，Esc 要和「取消」一样回到存档里的值。

      close();
    }
  };
  const reset = h('button', { class: 'ts-btn is-quiet', text: '恢复默认' });
  reset.onclick = () => {
    draft = { ...ZHIYE_DEFAULTS };
    previewStage.applyTextSettings();
    activePreset = 'original';
    render();
  };
  const cancel = h('button', { class: 'ts-btn', text: '取消' });
  cancel.onclick = close;
  const save = h('button', { class: 'ts-btn is-primary', text: '保存' });
  save.onclick = () => {
    saveZhiyeSettings(draft);
    toast('零散设置已保存');
    close();
  };
  const exit = h('button', { class: 'icon-btn', title: '关闭' }, icon('close', 16));
  exit.onclick = close;

  root.append(
    h(
      'div',
      { class: 'ts-panel', role: 'dialog', 'aria-modal': 'true', 'aria-label': '零散设置' },
      h(
        'div',
        { class: 'sheet-head lp-head ts-head' },
        h(
          'div',
          { class: 'lp-head-text' },
          h('div', { class: 'sheet-title', text: '零散设置' }),
          h('div', { class: 'lp-head-song', text: '播放效果 · 散字聚句与镜头找字' }),
        ),
        exit,
      ),
      h('div', { class: 'ts-body' }, previewCol, h('div', { class: 'ts-left' }, groupsHost)),
      h(
        'div',
        { class: 'ts-foot' },
        h('div', {
          class: 'ts-foot-status',
          text: '预览实时生效；保存后应用到播放页，取消不会改动原设置',
        }),
        h('div', { class: 'ts-foot-actions' }, reset, cancel, save),
      ),
    ),
  );

  root.onpointerdown = (e) => {
    if (e.target === root) {

      close();
    }
  };
  installSettingsSections(groupsHost,[{"id":"part0","label":"外观","titles":["背景","文字颜色","纸面"]},{"id":"part1","label":"运镜","titles":["运镜"]},{"id":"part2","label":"散字","titles":["散字"]},{"id":"part3","label":"排版","titles":["排版"]}]);
  document.body.append(root);
  opened = root;
  coverSeen = coverSignature();
  timeline.mount(root,song=>previewStage.setSong(songWithCredits(song,'zhiye')));
  previewStage.activate();
  // 换歌才重建：同一首的位置更新不动预览，避免整页重排卡顿。
  stopCoverWatch = onPlayer(() => {
    if (disposed) return;
    const next = coverSignature();
    if (next === coverSeen) return;
    coverSeen = next;
    if(timeline.song.trackKey===PREVIEW_SONG.trackKey)previewStage.setSong(previewSongForTrack());
  });
  document.addEventListener('keydown', key, true);
  exit.focus();
}
