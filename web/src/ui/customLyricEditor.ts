/**
 * 可视化自定义歌词编辑器：
 * - 导入/导出（含增强 LRC 逐词时间）、逐行编辑歌词与译文、整体打点/微调
 * - 逐词时间：行内词块直接改词文本与词时间、右侧「逐词编辑」卡片、逐词预览高亮
 * - 模型逐词：调用宿主离线对齐模型（/api/lyric-align），按歌声为可信的歌词行写入词的开始时间
 * - 底部时间轴：行/词标记拖动、轨道拖动定位播放、滚轮缩放、Shift+滚轮/刻度尺/迷你总览平移
 * 只负责界面与编辑逻辑；持久化与歌词运行时由 openLyricPicker 通过 options 注入。
 */
import '../styles/custom-lyric.css';
import {
  formatCustomTime,
  formatRulerTime,
  joinCustomWords,
  normalizeCustomLines,
  parseCustomLyricText,
  parseCustomTime,
  serializeCustomLrc,
  splitCustomWords,
  spreadCustomWords,
  tokenizeCustomText,
  type CustomLyricLine,
  type CustomLyricWord,
} from '../online/customLyric';
import type { OnlineTrack } from '../online/types';
import { requestLyricAlignLines, type LyricAlignResponse, type LyricAlignWord } from '../online/lyricAlign';
import { fmtTime, h, icon, toast } from './dom';
import { relOf } from './local';
import { playerState, seek, toggle } from './player';

export interface CustomLyricEditorOptions {
  track: OnlineTrack;
  /** `${track.source}:${track.id}`，用来判断播放器当前是否还在这首歌上。 */
  trackKey: string;
  /** 已保存的自定义歌词行（没有则传空数组）。 */
  initialLines: readonly CustomLyricLine[];
  /** 该曲目当前是否启用自定义歌词。 */
  initialActive: boolean;
  /** 取当前正在显示的歌词，作为「载入当前歌词」的素材。 */
  currentLines: () => readonly CustomLyricLine[];
  /** 保存草稿（不改变是否启用）；返回是否持久化成功。 */
  commitDraft: (lines: CustomLyricLine[]) => boolean;
  /** 保存并启用为当前歌词来源；返回是否持久化成功。 */
  commitApply: (lines: CustomLyricLine[]) => boolean;
  /** 清空已保存的自定义歌词并恢复自动获取；返回是否持久化成功。 */
  commitClear: () => boolean;
  /** 查询这首歌的自定义歌词当前是否启用中。 */
  readActive: () => boolean;
  /** 影响底部按钮 / 来源标签的状态变化时回调。 */
  onChange?: () => void;
  /** 点「保存并应用」并成功之后回调。 */
  onApplied?: () => void;
}

export interface CustomLyricEditor {
  element: HTMLElement;
  /** 当前是否至少有一行有效歌词（可保存并应用）。 */
  hasContent(): boolean;
  /** 保存并应用；成功返回 true。 */
  saveAndApply(): boolean;
  /** 立即提交尚未落盘的草稿修改。 */
  flush(): void;
  /** 切换是否显示（隐藏时提交草稿并暂停预览刷新）。 */
  setVisible(visible: boolean): void;
  /** 重新读取启用状态并刷新界面（从其它标签页切回来时用）。 */
  refresh(): void;
  destroy(): void;
}

interface EditWord {
  key: number;
  text: string;
  timeMs: number;
  spaceBefore: boolean;
}

interface EditRow {
  key: number;
  timeMs: number;
  text: string;
  translation: string;
  words: EditWord[];
}

interface OrderedWord {
  text: string;
  timeMs: number;
  spaceBefore: boolean;
}

interface OrderedLine {
  key: number;
  timeMs: number;
  text: string;
  translation: string;
  words: OrderedWord[];
}

interface PendingReplace {
  label: string;
  done: string;
  lines: CustomLyricLine[];
  applyNow: boolean;
}

interface TimeBase {
  timeMs: number;
  wordTimes: number[];
}

interface WordRefs {
  chip: HTMLElement;
  text: HTMLInputElement;
  time: HTMLInputElement;
  rowKey: number;
}

interface RowInputs {
  time: HTMLInputElement;
  lyric: HTMLInputElement;
}

interface SelectedWord {
  rowKey: number;
  wordKey: number;
}

/** 撤回 / 回撤用的编辑现场快照（行内容、选中项与当时的持久化基线）。 */
interface EditorSnapshot {
  rows: EditRow[];
  selectedKey: number | null;
  selectedWord: SelectedWord | null;
  savedSig: string;
  savedExists: boolean;
  active: boolean;
}

interface HistoryEntry {
  /** 产生这个状态的操作名（用于按钮提示与 toast）。 */
  label: string;
  snapshot: EditorSnapshot;
  /** 连续输入/拖动合并用的键；null 表示每次操作单独成步。 */
  mergeKey: string | null;
  at: number;
  sig: string;
}

const AUTO_SAVE_MS = 450;
/** 时间轴最多放大到 1 秒铺满整条轨道，足够逐词、逐字精细拖动。 */
const MIN_VIEW_SPAN_MS = 1000;
/** 可见跨度小于该值时，词轨上同时显示词文本标签，否则只显示词标记点。 */
const WORD_LABEL_SPAN_MS = 9000;
/** 与运行时一致：最后一行没有下一行时，默认行窗为 4.2 秒。 */
const DEFAULT_LINE_WINDOW_MS = 4200;
/** 撤回历史最多保留的步数（拖动与连续输入已各自合并成一步）。 */
const HISTORY_LIMIT = 200;
/** 连续输入在这个时间窗内合并成同一步撤回。 */
const HISTORY_MERGE_MS = 900;
/** 有逐词时间的行：行时间输入到完整格式（如 00:19.5 / 1:02:35）就立即生效，半截输入先等补全。 */
const LIVE_TIME_RE = /^\[?\d{1,3}:[0-5]\d(?:[.:]\d{1,2})?\]?$/;
/** 纯英文/数字词片段：在英文词后面续写时并入前一个词，保留它原来的开始时间。 */
const ASCII_WORD_RE = /^[A-Za-z0-9\u00C0-\u024F'’_-]+$/;
const TICK_STEPS = [100, 200, 500, 1000, 2000, 5000, 10_000, 15_000, 30_000, 60_000, 120_000, 300_000, 600_000];

function cleanLine(value: string): string {
  return String(value ?? '').replace(/[\r\n\t]+/g, ' ').trim();
}

async function readFileText(file: File): Promise<string> {
  const buffer = await file.arrayBuffer();
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  } catch {
    try {
      return new TextDecoder('gbk').decode(buffer);
    } catch {
      return new TextDecoder('utf-8').decode(buffer);
    }
  }
}

export function createCustomLyricEditor(options: CustomLyricEditorOptions): CustomLyricEditor {
  const { track, trackKey } = options;
  const meta = { title: track.title, artist: track.artist, album: track.album };

  let destroyed = false;
  let visible = true;
  let nextKey = 1;
  let autoTimer = 0;
  let clearTimer = 0;
  let rafId = 0;
  let savingError = false;
  let savedExists = options.initialLines.length > 0;
  let savedSig = JSON.stringify(normalizeCustomLines(options.initialLines));
  let active = options.initialActive;
  let rows: EditRow[] = buildRows(options.initialLines);
  let selectedKey: number | null = null;
  let selectedWord: SelectedWord | null = null;
  let pendingReplace: PendingReplace | null = null;
  let orderedCache: OrderedLine[] | null = null;
  let totalSpan = 10_000;
  let viewStart = 0;
  let viewSpan = 10_000;
  let draggingCount = 0;
  let clearArmed = false;
  let lastPlaying: boolean | null = null;
  let lastActiveKey: number | null | undefined = undefined;
  let lastNowKey: number | null | undefined = undefined;
  let lastClockText = '';
  let lastSameTrack: boolean | null = null;
  let lastNowWordIndex = -2;
  let nowWordSpans: HTMLSpanElement[] = [];
  let nowWordTimes: number[] = [];
  let undoHistory: HistoryEntry[] = [];
  let historyIndex = -1;
  let dragSeq = 0;

  /* ------------------------------ 纯逻辑辅助 ------------------------------ */

  function buildRows(lines: readonly CustomLyricLine[]): EditRow[] {
    return normalizeCustomLines(lines).map((line) => ({
      key: nextKey++,
      timeMs: line.timeMs,
      text: line.text,
      translation: line.translation ?? '',
      words: (line.words ?? []).map((word) => ({
        key: nextKey++,
        text: word.text,
        timeMs: word.timeMs,
        spaceBefore: word.spaceBefore === true,
      })),
    }));
  }

  function toCustomLines(list: readonly EditRow[]): CustomLyricLine[] {
    return list.map((row) => {
      const line: CustomLyricLine = { timeMs: row.timeMs, text: row.text };
      const translation = row.translation.trim();
      if (translation) line.translation = translation;
      if (row.words.length > 0) {
        line.words = row.words.map((word) => {
          const entry: CustomLyricWord = { text: word.text, timeMs: word.timeMs };
          if (word.spaceBefore) entry.spaceBefore = true;
          return entry;
        });
      }
      return line;
    });
  }

  function collectNormalized(): CustomLyricLine[] {
    return normalizeCustomLines(toCustomLines(rows));
  }

  function invalidateOrder(): void {
    orderedCache = null;
  }

  function getOrdered(): OrderedLine[] {
    if (orderedCache) return orderedCache;
    const items: Array<OrderedLine & { order: number }> = [];
    rows.forEach((row, order) => {
      const text = cleanLine(row.text);
      if (!text) return;
      const words: OrderedWord[] = [];
      for (const word of row.words) {
        const wordText = cleanLine(word.text);
        if (!wordText) continue;
        words.push({
          text: wordText,
          timeMs: Math.max(0, Math.round(word.timeMs / 10) * 10),
          spaceBefore: word.spaceBefore,
        });
      }
      items.push({
        key: row.key,
        timeMs: Math.max(0, Math.round(row.timeMs / 10) * 10),
        text,
        translation: cleanLine(row.translation),
        words,
        order,
      });
    });
    items.sort((a, b) => a.timeMs - b.timeMs || a.order - b.order);
    orderedCache = items.map(({ key, timeMs, text, translation, words }) => ({ key, timeMs, text, translation, words }));
    return orderedCache;
  }

  function trackIdOf(trackNow: OnlineTrack | null | undefined): string {
    return trackNow ? `${trackNow.source}:${trackNow.id}` : '';
  }

  function sameTrackNow(): boolean {
    return trackIdOf(playerState().track) === trackKey;
  }

  function joinEditWords(words: readonly EditWord[]): string {
    return joinCustomWords(words.map((word) => ({ text: word.text, timeMs: word.timeMs, spaceBefore: word.spaceBefore })));
  }

  /** 同一行后面最近的一行开始时间（用来界定这一行的行窗）。 */
  function nextLineStartAfter(row: EditRow): number | null {
    let next: number | null = null;
    for (const other of rows) {
      if (other === row) continue;
      if (other.timeMs > row.timeMs && (next === null || other.timeMs < next)) next = other.timeMs;
    }
    return next;
  }

  /** 本行最后一个词的开始时间上限：不越过下一行（至少留 10ms），最后一行不超出默认 4.2 秒行窗。 */
  function lastWordMax(row: EditRow): number {
    const next = nextLineStartAfter(row);
    return next === null ? row.timeMs + DEFAULT_LINE_WINDOW_MS - 10 : Math.max(row.timeMs, next - 10);
  }

  function clampRowWords(row: EditRow): void {
    if (row.words.length === 0) return;
    const lo = row.timeMs;
    const hi = lastWordMax(row);
    let previous = lo;
    for (const word of row.words) {
      let time = Number.isFinite(word.timeMs) ? Math.round(word.timeMs / 10) * 10 : lo;
      if (time < previous) time = previous;
      if (time > hi) time = hi;
      if (time < lo) time = lo;
      word.timeMs = time;
      previous = time;
    }
  }

  function clampAllWords(): void {
    for (const row of rows) clampRowWords(row);
  }

  function wordUpperBound(row: EditRow, word: EditWord): number {
    const index = row.words.indexOf(word);
    if (index < 0) return row.timeMs;
    const next = row.words[index + 1];
    return next ? next.timeMs : lastWordMax(row);
  }

  function lineEndForSplit(row: EditRow): number {
    return nextLineStartAfter(row) ?? row.timeMs + DEFAULT_LINE_WINDOW_MS;
  }

  /* ------------------------------ DOM 骨架 ------------------------------ */

  const stateEl = h('span', { class: 'cl-state', text: '' });
  const countEl = h('span', { class: 'cl-count', text: '0 行' });
  const fileInput = h('input', { type: 'file', accept: '.lrc,.txt,.srt,text/plain,text/*', hidden: 'hidden' }) as HTMLInputElement;

  const makeBtn = (label: string, ic: string, cls: string, title: string, onClick: () => void): HTMLButtonElement => {
    const btn = h(
      'button',
      { class: `cl-btn${cls ? ` ${cls}` : ''}`, type: 'button', title },
      icon(ic, 14),
      h('span', { text: label }),
    ) as HTMLButtonElement;
    btn.addEventListener('click', (event) => {
      event.preventDefault();
      onClick();
    });
    return btn;
  };

  const pasteArea = h('textarea', {
    class: 'cl-paste-area',
    spellcheck: 'false',
    placeholder:
      '在这里粘贴歌词文本…\n支持带时间标签的 LRC（如 [00:12.40]歌词）、带逐词时间的增强 LRC（如 [00:12.40]<00:12.40>歌<00:12.80>词）、SRT 字幕，或不带时间的纯文本（会按歌曲时长均匀铺开时间）',
  }) as HTMLTextAreaElement;
  const pasteConfirmBtn = makeBtn('解析并导入', 'lyrics', 'is-primary', '解析粘贴的歌词并导入（导入后立即启用）', () => confirmPaste());
  const pasteCancelBtn = makeBtn('收起', 'close', '', '收起粘贴框', () => closePaste());
  const pastePanel = h('div', { class: 'cl-paste', hidden: 'hidden' }, pasteArea, h('div', { class: 'cl-paste-actions' }, pasteConfirmBtn, pasteCancelBtn));

  const clearSpan = h('span', { text: '清空' });
  const clearBtn = h('button', {
    class: 'cl-btn',
    type: 'button',
    title: '删除这首歌已保存的自定义歌词并恢复自动获取（需再点一次确认）',
  }, icon('trash', 14), clearSpan) as HTMLButtonElement;
  clearBtn.addEventListener('click', onClearClick);

  const importBtn = makeBtn('导入歌词', 'folder', 'is-primary', '从 LRC / SRT / TXT 文件导入歌词（含逐词标签的增强 LRC 会保留每个词的时间）', () => fileInput.click());
  const pasteBtn = makeBtn('粘贴歌词', 'comment', '', '把复制来的歌词文本粘贴进来解析', openPaste);
  const loadBtn = makeBtn('载入当前歌词', 'refresh', '', '把这首歌当前显示的歌词载入编辑器（含逐词时间），作为自定义歌词的起点', requestLoadCurrent);
  const splitAllBtn = makeBtn('逐词定时', 'sparkle', '', '自动把还没有逐词时间的歌词行拆成词，并在各自的行时间窗内均分（已有逐词时间的行保持不变）', splitAllRows);
  const modelAlignBtn = makeBtn(
    '模型逐词',
    'target',
    '',
    '调用本机自动逐词模型（与「自动逐词歌词」开关同一模型）：按歌声对齐每行歌词，把可信行的每个词写入真实开始时间；已有词时间的可信行会被模型结果覆盖，不可信的行保持原样',
    () => {
      void alignRowsWithModel(false);
    },
  );
  const forceAlignBtn = makeBtn(
    '强制逐词',
    'sliders',
    '',
    '忽略可信阈值，强制把模型对齐出的全部歌词行写入词时间（低置信度的结果也写入，仅供查看模型原始输出）',
    () => {
      void alignRowsWithModel(true);
    },
  );
  const exportBtn = makeBtn('导出 LRC', 'download', '', '把当前编辑的歌词导出为 LRC 文件（逐词时间会导出为增强 LRC 标签 <mm:ss.xx>）', exportLrc);
  const sortBtn = makeBtn('按时间排序', 'equalizer', '', '按时间从早到晚重新排列歌词行', sortRows);
  const undoBtn = makeBtn('撤回', 'undo', 'cl-undo', '撤回上一步修改（Ctrl+Z）', undo);
  const redoBtn = makeBtn('回撤', 'redo', 'cl-redo', '回撤被撤回的修改（Ctrl+Y / Ctrl+Shift+Z）', redo);
  const toolSep = h('span', { class: 'cl-tool-sep', 'aria-hidden': 'true' });

  const toolbar = h(
    'div',
    { class: 'cl-toolbar' },
    h('div', { class: 'cl-tools' }, importBtn, pasteBtn, loadBtn, splitAllBtn, modelAlignBtn, forceAlignBtn, exportBtn, sortBtn, toolSep, undoBtn, redoBtn, clearBtn, fileInput),
    h('div', { class: 'cl-summary' }, countEl, stateEl),
  );

  /* 确认条（替换现有编辑内容前） */
  const bannerText = h('span', { class: 'cl-banner-text', text: '' });
  const bannerOk = h('button', { class: 'cl-btn is-small is-primary', type: 'button', text: '替换并启用' }) as HTMLButtonElement;
  const bannerCancel = h('button', { class: 'cl-btn is-small', type: 'button', text: '取消' }) as HTMLButtonElement;
  const banner = h('div', { class: 'cl-banner', hidden: 'hidden' }, icon('info', 14), bannerText, bannerOk, bannerCancel);
  bannerCancel.addEventListener('click', () => {
    pendingReplace = null;
    refreshBanner();
  });
  bannerOk.addEventListener('click', () => {
    const pending = pendingReplace;
    if (!pending) return;
    const ok = replaceWithLines(pending.lines, pending.applyNow);
    toast(ok ? pending.done : '保存失败：本地存储不可用', ok ? 'info' : 'error');
  });

  /* 歌词行列表 */
  const listEl = h('div', { class: 'cl-lines' });
  const addBtn = h('button', { class: 'cl-add', type: 'button' }, icon('plus', 14), h('span', { text: '在末尾添加一行歌词' })) as HTMLButtonElement;
  addBtn.addEventListener('click', () => {
    addRow();
    const last = rows[rows.length - 1];
    if (last) {
      ensureVisibleRow(last.key);
      rowEls.get(last.key)?.querySelector<HTMLInputElement>('.cl-lyric')?.focus();
    }
  });
  const paneFoot = h('div', { class: 'cl-pane-foot' }, addBtn, h('span', { class: 'cl-pane-tip', text: '在歌词框按 Enter 可在下方新建一行' }));
  const linesPane = h('div', { class: 'cl-pane-lines' }, banner, listEl, paneFoot);

  /* 右侧：播放预览（逐词点亮） */
  const clockEl = h('span', { class: 'cl-clock', text: '0:00 / 0:00' });
  const playBtn = h('button', { class: 'cl-play', type: 'button', title: '播放 / 暂停', 'aria-label': '播放' }, icon('play', 15)) as HTMLButtonElement;
  playBtn.addEventListener('click', () => {
    if (!sameTrackNow()) {
      toast('播放器当前不是这首歌，无法控制播放', 'error');
      return;
    }
    toggle();
    lastPlaying = null;
    syncPlayButton();
  });
  const addAtPosBtn = makeBtn('在当前位置加一行', 'plus', 'is-primary cl-add-at', '以当前播放位置作为时间，新建一行歌词', addRowAtPlayhead);
  const nowLineEl = h('div', { class: 'cl-now-line', text: '还没有歌词行' });
  const nowTransEl = h('div', { class: 'cl-now-trans', text: '' });
  const nowNextEl = h('div', { class: 'cl-now-next', text: '' });
  const nowHint = h('div', { class: 'cl-now-hint', text: '播放器已切到其它歌曲，预览、打点与跳转已暂停', hidden: 'hidden' });
  const nowCard = h(
    'div',
    { class: 'cl-now' },
    h('div', { class: 'cl-now-head' }, h('div', { class: 'cl-eyebrow', text: '播放预览' }), clockEl),
    h('div', { class: 'cl-now-text' }, nowLineEl, nowTransEl),
    h('div', { class: 'cl-now-actions' }, playBtn, addAtPosBtn),
    nowNextEl,
    nowHint,
  );

  /* 右侧：逐词编辑卡片 */
  const wcMeta = h('span', { class: 'cl-word-meta', text: '' });
  const wcHint = h('div', {
    class: 'cl-card-sub cl-word-hint',
    text: '点选歌词行里的词块，或下方时间轴上的词标记，就能单独调整每个词的文字和开始时间。行里没有逐词时间时，点「拆词」或工具栏「逐词定时」；想让本机模型按歌声对齐每行歌词，点工具栏「模型逐词」，不可信的行也想强行写入可点「强制逐词」。',
  });
  const wcText = h('input', {
    class: 'cl-word-field',
    type: 'text',
    autocomplete: 'off',
    spellcheck: 'false',
    placeholder: '词文本',
    'aria-label': '选中词的文本',
  }) as HTMLInputElement;
  const wcTime = h('input', {
    class: 'cl-time cl-word-main-time',
    type: 'text',
    inputmode: 'decimal',
    autocomplete: 'off',
    spellcheck: 'false',
    'aria-label': '选中词的开始时间',
    title: '词开始时间（分:秒.百分秒）；↑/↓ 微调 0.01 秒（按住 Shift 为 0.1 秒）',
  }) as HTMLInputElement;
  const wcMinus = h('button', { class: 'cl-nudge', type: 'button', text: '−0.05', title: '把这个词提前 50 毫秒' }) as HTMLButtonElement;
  const wcPlus = h('button', { class: 'cl-nudge', type: 'button', text: '+0.05', title: '把这个词延后 50 毫秒' }) as HTMLButtonElement;
  const wcStamp = h('button', { class: 'cl-stamp', type: 'button', title: '打点：把当前播放位置设为这个词的开始时间（不能越过前一个词或下一行）' }, icon('target', 13), h('span', { text: '打点' })) as HTMLButtonElement;
  const wcPrev = h('button', { class: 'cl-icon-btn', type: 'button', title: '上一个词', 'aria-label': '上一个词' }, icon('prev', 13)) as HTMLButtonElement;
  const wcNext = h('button', { class: 'cl-icon-btn', type: 'button', title: '下一个词', 'aria-label': '下一个词' }, icon('next', 13)) as HTMLButtonElement;
  const wcRange = h('div', { class: 'cl-word-range', text: '' });
  const wcBody = h(
    'div',
    { class: 'cl-word-body', hidden: 'hidden' },
    h('div', { class: 'cl-word-main' }, wcText, wcTime),
    h('div', { class: 'cl-word-actions' }, wcMinus, wcPlus, wcStamp, h('span', { class: 'cl-spacer' }), wcPrev, wcNext),
    wcRange,
  );
  const wordCard = h(
    'div',
    { class: 'cl-card cl-word-card' },
    h('div', { class: 'cl-card-head' }, h('div', { class: 'cl-card-title', text: '逐词编辑' }), wcMeta),
    wcHint,
    wcBody,
  );

  const tips = h(
    'div',
    { class: 'cl-tips' },
    icon('info', 13),
    h(
      'div',
      { class: 'cl-tips-body' },
      h('div', { text: '· 时间轴上的 ◇ 是行标记，词轨上的圆点是所选行的每个词：直接拖动即可改时间；双击行标记或词标记会跳播到该处。' }),
      h('div', { text: '· 时间轴：滚轮缩放（以鼠标位置为中心），Shift+滚轮或拖动刻度尺平移，点「适应」回到全曲；拖动下方的全曲概览也能平移。' }),
      h('div', { text: '· 歌词行可直接改整行文字：已有逐词时间的行会尽量保留没改动的词的时间，改动的片段自动重新分词并分配时间；每个词也能在词块里单独改文字与时间，选中词后右侧卡片可微调。改动自动保存为草稿，启用后实时同步到歌词页与桌面歌词。' }),
      h('div', { text: '· 撤回 / 回撤：点工具栏按钮，或按 Ctrl+Z 撤回、Ctrl+Y（Ctrl+Shift+Z）回撤；连续输入和一次拖动只算一步，最多保留 200 步。' }),
    ),
  );

  const side = h('aside', { class: 'cl-side' }, nowCard, wordCard, tips);

  /* 底部：时间轴（刻度尺 / 行标记轨 / 词标记轨 / 播放头 / 全曲概览） */
  const tlRuler = h('div', { class: 'cl-tl-ruler', title: '拖动刻度尺平移时间轴；双击恢复显示全曲' });
  const tlMarks = h('div', { class: 'cl-tl-marks' });
  const wordLane = h('div', { class: 'cl-tl-word-lane' });
  const tlHead = h('div', { class: 'cl-tl-head is-off' });
  const tlStage = h('div', { class: 'cl-tl-stage', title: '在轨道空白处按下并拖动可定位播放位置' }, tlRuler, h('div', { class: 'cl-tl-lanes' }, tlMarks, wordLane), tlHead);

  const rangeEl = h('span', { class: 'cl-tl-range', text: '' });
  const zoomLabel = h('span', { class: 'cl-tl-zoom', text: '×1.0' });
  const locateBtn = h('button', { class: 'cl-icon-btn', type: 'button', title: '定位到播放头并居中显示', 'aria-label': '定位到播放头' }, icon('target', 14)) as HTMLButtonElement;
  const zoomOutBtn = h('button', { class: 'cl-icon-btn', type: 'button', title: '缩小时间轴（滚轮向下）', 'aria-label': '缩小时间轴' }, icon('minimize', 14)) as HTMLButtonElement;
  const zoomInBtn = h('button', { class: 'cl-icon-btn', type: 'button', title: '放大时间轴（滚轮向上）', 'aria-label': '放大时间轴' }, icon('plus', 14)) as HTMLButtonElement;
  const fitBtn = h('button', { class: 'cl-btn is-small cl-tl-fit', type: 'button', title: '恢复显示整首歌的时间轴（双击刻度尺也可以）' }, icon('fullscreen', 12), h('span', { text: '适应' })) as HTMLButtonElement;
  const tlBar = h(
    'div',
    { class: 'cl-tl-bar' },
    h('div', { class: 'cl-tl-title' }, icon('equalizer', 14), h('span', { text: '时间轴' }), rangeEl),
    h('div', { class: 'cl-tl-tools' }, zoomLabel, zoomOutBtn, zoomInBtn, fitBtn, locateBtn),
  );

  const miniMarks = h('div', { class: 'cl-tl-mini-marks' });
  const miniWin = h('div', { class: 'cl-tl-mini-win' });
  const miniHead = h('div', { class: 'cl-tl-mini-head is-off' });
  const miniEl = h('div', { class: 'cl-tl-mini', title: '全曲概览：拖动或点击窗口可平移时间轴' }, miniMarks, miniWin, miniHead);

  const tlHint = h('div', {
    class: 'cl-tl-hint',
    text: '滚轮缩放 · Shift+滚轮 / 拖动刻度尺平移 · 拖动 ◇ 行标记或词标记改时间 · 在轨道空白处拖动定位播放 · 双击行标记播放该句',
  });
  const tlDock = h('div', { class: 'cl-tl-dock' }, tlBar, tlStage, miniEl, tlHint);

  const mainTop = h('div', { class: 'cl-main-top' }, linesPane, side);
  const main = h('div', { class: 'cl-main' }, mainTop, tlDock);
  const element = h('section', { class: 'cl-editor' }, toolbar, pastePanel, main);

  const rowEls = new Map<number, HTMLElement>();
  const rowInputs = new Map<number, RowInputs>();
  const markerEls = new Map<number, HTMLButtonElement>();
  const wordInputs = new Map<number, WordRefs>();
  const wordHandleEls = new Map<number, HTMLButtonElement>();
  const wordChipsEls = new Map<number, HTMLElement>();
  const miniMarkEls = new Map<number, HTMLElement>();

  /* ------------------------------ 状态栏 ------------------------------ */

  function refreshStatus(): void {
    let wordCount = 0;
    for (const row of rows) wordCount += row.words.length;
    countEl.textContent = wordCount > 0 ? `${rows.length} 行 · ${wordCount} 词` : `${rows.length} 行`;
    let text = '';
    let cls = 'cl-state';
    if (!destroyed) {
      const normalized = collectNormalized();
      const dirtyNow = JSON.stringify(normalized) !== savedSig;
      if (dirtyNow && normalized.length === 0) {
        if (rows.length === 0 && savedExists) {
          text = '已删空 · 未保存（可点「清空」）';
          cls += ' is-error';
        } else if (rows.length > 0) {
          text = '内容为空 · 尚未保存';
          cls += ' is-error';
        } else {
          text = '暂无自定义歌词';
        }
      } else if (dirtyNow && autoTimer) {
        text = '正在自动保存…';
        cls += ' is-dirty';
      } else if (savingError) {
        text = '保存失败：本地存储不可用';
        cls += ' is-error';
      } else if (dirtyNow) {
        text = '有未保存的修改';
        cls += ' is-dirty';
      } else if (normalized.length === 0) {
        text = '暂无自定义歌词';
      } else if (active) {
        text = '已保存并应用';
        cls += ' is-active';
      } else {
        text = '草稿已保存 · 未启用';
      }
    }
    stateEl.textContent = text;
    stateEl.className = cls;
    options.onChange?.();
  }

  /* ------------------------------ 保存 / 清空 ------------------------------ */

  function markEdited(): void {
    if (destroyed) return;
    if (autoTimer) window.clearTimeout(autoTimer);
    autoTimer = window.setTimeout(autoRun, AUTO_SAVE_MS);
    refreshStatus();
  }

  function commitDraftNow(normalized: CustomLyricLine[]): boolean {
    const sig = JSON.stringify(normalized);
    const ok = options.commitDraft(normalized);
    if (ok) {
      savedSig = sig;
      savedExists = true;
      savingError = false;
      active = options.readActive();
      syncCurrentHistoryBaseline();
    } else {
      savingError = true;
    }
    refreshStatus();
    return ok;
  }

  function autoRun(): void {
    autoTimer = 0;
    if (destroyed) return;
    const normalized = collectNormalized();
    if (normalized.length === 0) {
      refreshStatus();
      return;
    }
    if (JSON.stringify(normalized) === savedSig && !savingError) {
      refreshStatus();
      return;
    }
    commitDraftNow(normalized);
  }

  function flushDraft(showError = false): void {
    if (autoTimer) {
      window.clearTimeout(autoTimer);
      autoTimer = 0;
    }
    const normalized = collectNormalized();
    if (normalized.length === 0) {
      refreshStatus();
      return;
    }
    if (JSON.stringify(normalized) === savedSig && !savingError) {
      refreshStatus();
      return;
    }
    const ok = commitDraftNow(normalized);
    if (!ok && showError) toast('自动保存失败：本地存储不可用', 'error');
  }

  function saveAndApply(): boolean {
    if (destroyed) return false;
    if (autoTimer) {
      window.clearTimeout(autoTimer);
      autoTimer = 0;
    }
    const normalized = collectNormalized();
    if (normalized.length === 0) {
      refreshStatus();
      toast('请先写入至少一行歌词，再保存并应用', 'error');
      return false;
    }
    const ok = options.commitApply(normalized);
    if (!ok) {
      savingError = true;
      refreshStatus();
      toast('保存失败：本地存储不可用', 'error');
      return false;
    }
    savingError = false;
    savedExists = true;
    savedSig = JSON.stringify(normalized);
    active = options.readActive();
    rows = buildRows(normalized);
    selectedKey = null;
    selectedWord = null;
    pendingReplace = null;
    renderRows();
    rebaseCurrentHistory();
    options.onApplied?.();
    return true;
  }

  function replaceWithLines(lines: readonly CustomLyricLine[], applyNow: boolean): boolean {
    const normalized = normalizeCustomLines(lines);
    if (autoTimer) {
      window.clearTimeout(autoTimer);
      autoTimer = 0;
    }
    pendingReplace = null;
    closePaste();
    rows = buildRows(normalized);
    selectedKey = null;
    selectedWord = null;
    savingError = false;
    let ok: boolean;
    if (applyNow) ok = options.commitApply(normalized);
    else ok = options.commitDraft(normalized);
    if (ok) {
      savedExists = true;
      savedSig = JSON.stringify(normalized);
      active = options.readActive();
    } else {
      savingError = true;
    }
    renderRows();
    listEl.scrollTop = 0;
    noteEdit(applyNow ? '导入并启用歌词' : '替换歌词内容');
    return ok;
  }

  function disarmClear(): void {
    clearArmed = false;
    if (clearTimer) {
      window.clearTimeout(clearTimer);
      clearTimer = 0;
    }
    clearBtn.classList.remove('is-danger');
    clearSpan.textContent = '清空';
  }

  function executeClear(): void {
    if (autoTimer) {
      window.clearTimeout(autoTimer);
      autoTimer = 0;
    }
    pendingReplace = null;
    savingError = false;
    rows = [];
    selectedKey = null;
    selectedWord = null;
    const ok = options.commitClear();
    if (ok) {
      savedExists = false;
      savedSig = '[]';
      active = options.readActive();
    } else {
      savingError = true;
      active = options.readActive();
    }
    renderRows();
    noteEdit('清空自定义歌词');
    toast(ok ? '已清空自定义歌词，恢复自动获取' : '清空失败：本地存储不可用', ok ? 'info' : 'error');
  }

  function onClearClick(): void {
    if (clearArmed) {
      disarmClear();
      executeClear();
      return;
    }
    clearArmed = true;
    clearBtn.classList.add('is-danger');
    clearSpan.textContent = '再次点击确认清空';
    clearTimer = window.setTimeout(() => disarmClear(), 3000);
  }

  /* ------------------------------ 撤回 / 回撤 ------------------------------ */

  function cloneRows(list: readonly EditRow[]): EditRow[] {
    return list.map((row) => ({ ...row, words: row.words.map((word) => ({ ...word })) }));
  }

  function captureSnapshot(): EditorSnapshot {
    return {
      rows: cloneRows(rows),
      selectedKey,
      selectedWord: selectedWord ? { ...selectedWord } : null,
      savedSig,
      savedExists,
      active,
    };
  }

  function snapshotSigOf(snap: EditorSnapshot): string {
    return JSON.stringify({ r: snap.rows, s: snap.savedSig, e: snap.savedExists, a: snap.active });
  }

  function safeLinesFromSig(sig: string): CustomLyricLine[] {
    try {
      const parsed: unknown = JSON.parse(sig);
      return Array.isArray(parsed) ? normalizeCustomLines(parsed as CustomLyricLine[]) : [];
    } catch {
      return [];
    }
  }

  /** 自动保存等只改变持久化基线、不改变编辑内容的操作，同步到当前历史条目的快照里（不新增步骤）。 */
  function syncCurrentHistoryBaseline(): void {
    const cur = undoHistory[historyIndex];
    if (!cur) return;
    cur.snapshot.savedSig = savedSig;
    cur.snapshot.savedExists = savedExists;
    cur.snapshot.active = active;
    cur.snapshot.selectedKey = selectedKey;
    cur.snapshot.selectedWord = selectedWord ? { ...selectedWord } : null;
    cur.sig = snapshotSigOf(cur.snapshot);
  }

  function resetHistory(): void {
    const snapshot = captureSnapshot();
    undoHistory = [{ label: '初始状态', snapshot, mergeKey: null, at: Date.now(), sig: snapshotSigOf(snapshot) }];
    historyIndex = 0;
    updateHistoryUi();
  }

  /** 「保存并应用」会重建行键并清除选中；把当前历史条目的快照换成应用后的现场，避免撤回时多出一步无变化的回退。 */
  function rebaseCurrentHistory(): void {
    const cur = undoHistory[historyIndex];
    if (!cur) return;
    cur.snapshot = captureSnapshot();
    cur.mergeKey = null;
    cur.at = 0;
    cur.sig = snapshotSigOf(cur.snapshot);
    updateHistoryUi();
  }

  /**
   * 记录一步历史：必须在内容变更与界面刷新完成之后调用。
   * mergeKey 相同的连续输入（900ms 内）或同一次拖动（drag: 前缀）合并成一步。
   */
  function noteEdit(label: string, mergeKey: string | null = null): void {
    if (destroyed) return;
    const snapshot = captureSnapshot();
    const sig = snapshotSigOf(snapshot);
    const cur = undoHistory[historyIndex];
    if (cur && cur.sig === sig) {
      updateHistoryUi();
      return;
    }
    const now = Date.now();
    const atTip = historyIndex === undoHistory.length - 1;
    const merge =
      mergeKey !== null &&
      atTip &&
      !!cur &&
      cur.mergeKey === mergeKey &&
      (mergeKey.startsWith('drag:') || now - cur.at <= HISTORY_MERGE_MS);
    if (merge && cur) {
      cur.snapshot = snapshot;
      cur.sig = sig;
      cur.label = label;
      cur.at = now;
      // 合并后的结果恰好回到上一个历史状态（例如拖出去又拖回原位），不留下空步骤
      const prev = undoHistory[historyIndex - 1];
      if (prev && prev.sig === sig) {
        undoHistory.pop();
        historyIndex -= 1;
      }
      updateHistoryUi();
      return;
    }
    if (historyIndex < undoHistory.length - 1) undoHistory.splice(historyIndex + 1);
    undoHistory.push({ label, snapshot, mergeKey, at: now, sig });
    historyIndex = undoHistory.length - 1;
    while (undoHistory.length > HISTORY_LIMIT) {
      undoHistory.shift();
      historyIndex -= 1;
    }
    updateHistoryUi();
  }

  function updateHistoryUi(): void {
    const canUndo = historyIndex > 0;
    const canRedo = historyIndex < undoHistory.length - 1;
    undoBtn.disabled = !canUndo;
    redoBtn.disabled = !canRedo;
    const undoLabel = canUndo ? (undoHistory[historyIndex]?.label ?? '') : '';
    const redoLabel = canRedo ? (undoHistory[historyIndex + 1]?.label ?? '') : '';
    undoBtn.title = canUndo ? `撤回：${undoLabel}（Ctrl+Z）` : '没有可撤回的操作';
    redoBtn.title = canRedo ? `回撤：${redoLabel}（Ctrl+Y / Ctrl+Shift+Z）` : '没有可回撤的操作';
    undoBtn.setAttribute('aria-label', canUndo ? `撤回：${undoLabel}` : '撤回（没有可撤回的操作）');
    redoBtn.setAttribute('aria-label', canRedo ? `回撤：${redoLabel}` : '回撤（没有可回撤的操作）');
    undoBtn.dataset.historyDepth = String(Math.max(0, historyIndex));
    redoBtn.dataset.historyAhead = String(Math.max(0, undoHistory.length - 1 - historyIndex));
  }

  /**
   * 把现场恢复到某个历史快照，并把内容同步回存储/歌词运行时：
   * - 有歌词行：沿用当前是否启用（或快照曾启用）→ 写入存储，启用中时实时更新歌词页与桌面歌词；
   * - 编辑器被删空但当时保存的内容还在：按快照里的已保存内容还原到存储；
   * - 空且无已保存内容：清掉自定义歌词（若原先启用则自动恢复自动获取）。
   */
  function applyHistorySnapshot(snap: EditorSnapshot): void {
    if (autoTimer) {
      window.clearTimeout(autoTimer);
      autoTimer = 0;
    }
    disarmClear();
    pendingReplace = null;
    rows = cloneRows(snap.rows);
    selectedKey = snap.selectedKey;
    selectedWord = snap.selectedWord ? { ...snap.selectedWord } : null;
    savingError = false;
    const normalized = collectNormalized();
    const wantActive = options.readActive() || snap.active;
    let ok = true;
    if (normalized.length > 0) {
      ok = wantActive ? options.commitApply(normalized) : options.commitDraft(normalized);
      if (ok) {
        savedSig = JSON.stringify(normalized);
        savedExists = true;
      }
    } else {
      const savedLines = snap.savedExists ? safeLinesFromSig(snap.savedSig) : [];
      if (savedLines.length > 0) {
        ok = wantActive ? options.commitApply(savedLines) : options.commitDraft(savedLines);
        if (ok) {
          savedSig = JSON.stringify(savedLines);
          savedExists = true;
        }
      } else {
        ok = options.commitClear();
        if (ok) {
          savedSig = '[]';
          savedExists = false;
        }
      }
    }
    if (!ok) savingError = true;
    active = options.readActive();
    renderRows();
    if (selectedKey !== null) ensureVisibleRow(selectedKey);
    syncCurrentHistoryBaseline();
    updateHistoryUi();
  }

  function undo(): void {
    if (destroyed || draggingCount > 0 || historyIndex <= 0) return;
    const undoneLabel = undoHistory[historyIndex]?.label ?? '';
    historyIndex -= 1;
    const entry = undoHistory[historyIndex];
    if (!entry) return;
    applyHistorySnapshot(entry.snapshot);
    toast(undoneLabel ? `已撤回：${undoneLabel}` : '已撤回上一步');
  }

  function redo(): void {
    if (destroyed || draggingCount > 0 || historyIndex >= undoHistory.length - 1) return;
    historyIndex += 1;
    const entry = undoHistory[historyIndex];
    if (!entry) return;
    applyHistorySnapshot(entry.snapshot);
    toast(`已回撤：${entry.label}`);
  }

  /** 编辑器内快捷键：Ctrl/⌘+Z 撤回，Ctrl+Y 或 Ctrl/⌘+Shift+Z 回撤；粘贴框里保留原生文本撤回。 */
  function onWindowKeyDown(event: KeyboardEvent): void {
    if (destroyed || !visible) return;
    if (event.isComposing || event.keyCode === 229) return;
    if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
    const target = event.target as HTMLElement | null;
    const inEditor = !!target && (element.contains(target) || target === document.body || target === document.documentElement);
    if (!inEditor) return;
    if (target && (target === pasteArea || pasteArea.contains(target))) return;
    const key = (event.key || '').toLowerCase();
    if (key === 'z' && !event.shiftKey) {
      event.preventDefault();
      undo();
    } else if ((key === 'y' && !event.shiftKey) || (key === 'z' && event.shiftKey)) {
      event.preventDefault();
      redo();
    }
  }

  /* ------------------------------ 导入 / 导出 ------------------------------ */

  function openPaste(): void {
    pastePanel.hidden = false;
    pasteArea.focus();
  }

  function closePaste(): void {
    pastePanel.hidden = true;
    pasteArea.value = '';
  }

  function requestReplace(lines: readonly CustomLyricLine[], applyNow: boolean, label: string, done: string): void {
    const normalized = normalizeCustomLines(lines);
    if (normalized.length === 0) return;
    if (collectNormalized().length === 0) {
      const ok = replaceWithLines(normalized, applyNow);
      toast(ok ? done : '保存失败：本地存储不可用', ok ? 'info' : 'error');
      return;
    }
    pendingReplace = { label, done, lines: normalized, applyNow };
    refreshBanner();
  }

  function refreshBanner(): void {
    if (!pendingReplace) {
      banner.hidden = true;
      return;
    }
    banner.hidden = false;
    bannerText.textContent = pendingReplace.label;
    bannerOk.textContent = pendingReplace.applyNow ? '替换并启用' : '替换为草稿';
  }

  async function importFile(file: File): Promise<void> {
    let text = '';
    try {
      text = await readFileText(file);
    } catch {
      toast('读取文件失败', 'error');
      return;
    }
    if (destroyed) return;
    const parsed = parseCustomLyricText(text, { durationMs: playerState().durationMs });
    if (parsed.length === 0) {
      toast('没有从文件里读到歌词：支持 LRC、增强 LRC、SRT 字幕或纯文本', 'error');
      return;
    }
    const count = collectNormalized().length;
    requestReplace(
      parsed,
      true,
      `导入「${file.name}」将替换当前编辑的 ${count} 行歌词并立即启用（共 ${parsed.length} 行）`,
      `已导入 ${parsed.length} 行歌词并启用`,
    );
  }

  function confirmPaste(): void {
    const parsed = parseCustomLyricText(pasteArea.value, { durationMs: playerState().durationMs });
    if (parsed.length === 0) {
      toast('没有从粘贴的内容里读到歌词', 'error');
      return;
    }
    const count = collectNormalized().length;
    closePaste();
    requestReplace(
      parsed,
      true,
      `粘贴的内容将替换当前编辑的 ${count} 行歌词并立即启用（共 ${parsed.length} 行）`,
      `已导入 ${parsed.length} 行歌词并启用`,
    );
  }

  function requestLoadCurrent(): void {
    const normalized = normalizeCustomLines(options.currentLines());
    if (normalized.length === 0) {
      toast('当前没有可载入的歌词', 'error');
      return;
    }
    const count = collectNormalized().length;
    requestReplace(
      normalized,
      false,
      `载入当前歌词将替换编辑器里的 ${count} 行内容，并保存为草稿（共 ${normalized.length} 行）`,
      `已载入当前歌词 ${normalized.length} 行，可继续编辑`,
    );
  }

  function exportLrc(): void {
    const normalized = collectNormalized();
    if (normalized.length === 0) {
      toast('还没有可导出的歌词', 'error');
      return;
    }
    const text = serializeCustomLrc(normalized, meta);
    const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const safe = (value: string | undefined): string => String(value ?? '').replace(/[\\/:*?"<>|\r\n]+/g, ' ').trim();
    const name = `${safe(track.title) || '自定义歌词'}${safe(track.artist) ? ` - ${safe(track.artist)}` : ''}.lrc`;
    const link = h('a', { href: url, download: name, style: 'display:none' });
    document.body.append(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 4000);
    toast('已导出 LRC 文件');
  }

  /* ------------------------------ 行操作 ------------------------------ */

  function ensureVisibleRow(key: number): void {
    const el = rowEls.get(key);
    if (!el) return;
    const top = el.offsetTop;
    const bottom = top + el.offsetHeight;
    const viewTop = listEl.scrollTop;
    const viewBottom = viewTop + listEl.clientHeight;
    if (top < viewTop) listEl.scrollTop = Math.max(0, top - 8);
    else if (bottom > viewBottom) listEl.scrollTop = bottom - listEl.clientHeight + 8;
  }

  function refreshSelection(): void {
    rowEls.forEach((el, key) => el.classList.toggle('is-selected', key === selectedKey));
    markerEls.forEach((dot, key) => dot.classList.toggle('is-selected', key === selectedKey));
    miniMarkEls.forEach((mark, key) => mark.classList.toggle('is-selected', key === selectedKey));
    const wordKey = selectedWord?.wordKey ?? null;
    wordInputs.forEach((refs, key) => refs.chip.classList.toggle('is-selected', key === wordKey));
    wordHandleEls.forEach((handle, key) => handle.classList.toggle('is-selected', key === wordKey));
  }

  function selectRow(key: number, scrollRow: boolean): void {
    if (selectedKey !== key) {
      selectedKey = key;
      if (selectedWord && selectedWord.rowKey !== key) selectedWord = null;
      refreshSelection();
      refreshWordLane();
      updateWordCard();
    }
    if (scrollRow) ensureVisibleRow(key);
  }

  function selectWord(row: EditRow, word: EditWord, scrollRow: boolean): void {
    const rowChanged = selectedKey !== row.key;
    const wordChanged = selectedWord?.wordKey !== word.key || selectedWord?.rowKey !== row.key;
    selectedKey = row.key;
    selectedWord = { rowKey: row.key, wordKey: word.key };
    if (rowChanged) refreshWordLane();
    else refreshSelection();
    if (rowChanged || wordChanged) updateWordCard();
    if (scrollRow) ensureVisibleRow(row.key);
  }

  function selectedWordInfo(): { row: EditRow; word: EditWord; index: number } | null {
    const picked = selectedWord;
    if (!picked) return null;
    const row = rows.find((item) => item.key === picked.rowKey);
    if (!row) return null;
    const index = row.words.findIndex((item) => item.key === picked.wordKey);
    if (index < 0) return null;
    const word = row.words[index];
    return word ? { row, word, index } : null;
  }

  function updateWordCard(): void {
    const info = selectedWordInfo();
    wcBody.hidden = !info;
    wcHint.hidden = !!info;
    if (!info) {
      wcMeta.textContent = '';
      return;
    }
    const { row, word, index } = info;
    wcMeta.textContent = `第 ${rows.indexOf(row) + 1} 行 · 第 ${index + 1}/${row.words.length} 词`;
    if (document.activeElement !== wcText) wcText.value = word.text;
    if (document.activeElement !== wcTime) {
      wcTime.value = formatCustomTime(word.timeMs);
      wcTime.classList.remove('is-invalid');
    }
    wcPrev.disabled = index <= 0;
    wcNext.disabled = index >= row.words.length - 1;
    const nextWord = row.words[index + 1];
    const start = word.timeMs;
    const end = Math.max(start, nextWord ? nextWord.timeMs : lineEndForSplit(row));
    wcRange.textContent = `此词时间 ${formatCustomTime(start)} → ${formatCustomTime(end)}（时长 ${((end - start) / 1000).toFixed(2)} 秒）`;
  }

  function syncWordInputWidth(input: HTMLInputElement, text: string): void {
    let units = 0;
    for (const ch of text) {
      const code = ch.codePointAt(0) ?? 0;
      units += code > 0x2e7f ? 2 : 1;
    }
    const widthCh = Math.max(1.6, Math.min(18, units + 0.8));
    input.style.width = `calc(${widthCh.toFixed(1)}ch + 10px)`;
  }

  function wordHandleTitle(row: EditRow, word: EditWord): string {
    const index = row.words.indexOf(word);
    return `第 ${index + 1} 词「${cleanLine(word.text) || '空'}」· ${formatCustomTime(word.timeMs)}（拖动调整时间，双击播放到这个词）`;
  }

  function positionWordHandle(handle: HTMLButtonElement, row: EditRow, word: EditWord): void {
    void row;
    const pct = timePct(word.timeMs);
    handle.style.display = inViewPct(pct) ? '' : 'none';
    handle.style.left = `${pct}%`;
  }

  /** 把所有词的时间变化同步到词块输入框、时间轴词标记和右侧卡片（不覆盖正在输入的控件）。 */
  function syncWordTimesUi(): void {
    for (const row of rows) {
      for (const word of row.words) {
        const refs = wordInputs.get(word.key);
        if (refs && document.activeElement !== refs.time) {
          refs.time.value = formatCustomTime(word.timeMs);
          refs.time.classList.remove('is-invalid');
        }
        const handle = wordHandleEls.get(word.key);
        if (handle) {
          positionWordHandle(handle, row, word);
          handle.title = wordHandleTitle(row, word);
        }
      }
    }
    updateWordCard();
  }

  function applyWordTime(row: EditRow, word: EditWord, targetMs: number, mergeKey: string | null = null, label = '调整词时间'): boolean {
    const index = row.words.indexOf(word);
    if (index < 0) return false;
    const wanted = Math.max(0, Math.round((Number.isFinite(targetMs) ? targetMs : 0) / 10) * 10);
    const lower = index === 0 ? row.timeMs : row.words[index - 1]?.timeMs ?? row.timeMs;
    const upper = wordUpperBound(row, word);
    const clamped = Math.min(upper, Math.max(lower, wanted));
    if (word.timeMs === clamped) return clamped === wanted;
    word.timeMs = clamped;
    syncWordTimesUi();
    invalidateOrder();
    lastNowKey = undefined;
    updateNowTexts();
    markEdited();
    noteEdit(label, mergeKey);
    return clamped === wanted;
  }

  function captureTimeBase(row: EditRow): TimeBase {
    return { timeMs: row.timeMs, wordTimes: row.words.map((word) => word.timeMs) };
  }

  /** 修改行开始时间；该行的逐词时间按同一个时间差整体平移（可传入拖动起点快照避免累积误差）。 */
  function applyRowTime(row: EditRow, targetMs: number, base?: TimeBase, mergeKey: string | null = null, label = '调整行时间'): number {
    const baseTime = base ? base.timeMs : row.timeMs;
    const baseWordTimes = base ? base.wordTimes : row.words.map((word) => word.timeMs);
    const next = Math.max(0, Math.round((Number.isFinite(targetMs) ? targetMs : 0) / 10) * 10);
    const delta = next - baseTime;
    row.timeMs = next;
    row.words.forEach((word, index) => {
      const start = baseWordTimes[index] ?? baseTime;
      word.timeMs = Math.round((start + delta) / 10) * 10;
    });
    clampAllWords();
    syncWordTimesUi();
    const inputs = rowInputs.get(row.key);
    if (inputs && document.activeElement !== inputs.time) {
      inputs.time.value = formatCustomTime(row.timeMs);
      inputs.time.classList.remove('is-invalid');
    }
    rowTouched(row);
    noteEdit(label, mergeKey);
    return next;
  }

  function rowTouched(row: EditRow): void {
    invalidateOrder();
    if (draggingCount === 0 && Math.abs(computeSpan() - totalSpan) > 0.5) refreshTimeline();
    else updateMarker(row);
    updateNowTexts();
    lastNowKey = undefined;
    markEdited();
  }

  function flashRow(row: EditRow): void {
    const el = rowEls.get(row.key);
    if (!el) return;
    el.classList.remove('is-stamped');
    void el.offsetWidth;
    el.classList.add('is-stamped');
  }

  function addRow(atMs?: number, focus = true): void {
    let time = 0;
    if (atMs !== undefined) time = atMs;
    else if (rows.length > 0) time = Math.max(...rows.map((row) => row.timeMs)) + 2000;
    const row: EditRow = { key: nextKey++, timeMs: Math.max(0, Math.round(time / 10) * 10), text: '', translation: '', words: [] };
    rows.push(row);
    clampAllWords();
    renderRows();
    selectRow(row.key, false);
    ensureVisibleRow(row.key);
    if (focus) rowEls.get(row.key)?.querySelector<HTMLInputElement>('.cl-lyric')?.focus();
    noteEdit('新增歌词行');
  }

  function addRowAtPlayhead(): void {
    if (!sameTrackNow()) {
      toast('播放器当前不是这首歌，无法在当前位置添加歌词行', 'error');
      return;
    }
    const time = Math.max(0, Math.round(playerState().positionMs / 10) * 10);
    addRow(time, true);
  }

  function insertRowAfter(row: EditRow, focus = false): void {
    const index = rows.indexOf(row);
    if (index < 0) return;
    const nextRow = rows[index + 1];
    let time = row.timeMs + 2000;
    if (nextRow && nextRow.timeMs >= row.timeMs + 20) time = Math.round((row.timeMs + nextRow.timeMs) / 20) * 10;
    const created: EditRow = { key: nextKey++, timeMs: Math.max(0, Math.round(time / 10) * 10), text: '', translation: '', words: [] };
    rows.splice(index + 1, 0, created);
    clampAllWords();
    renderRows();
    selectRow(created.key, false);
    ensureVisibleRow(created.key);
    if (focus) rowEls.get(created.key)?.querySelector<HTMLInputElement>('.cl-lyric')?.focus();
    noteEdit('插入歌词行');
  }

  function removeRow(row: EditRow): void {
    const index = rows.indexOf(row);
    if (index < 0) return;
    rows.splice(index, 1);
    if (selectedKey === row.key) selectedKey = null;
    if (selectedWord?.rowKey === row.key) selectedWord = null;
    clampAllWords();
    renderRows();
    markEdited();
    noteEdit('删除歌词行');
  }

  function swapWithNeighbor(row: EditRow, dir: -1 | 1): void {
    const index = rows.indexOf(row);
    const target = index + dir;
    const other = index >= 0 ? rows[target] : undefined;
    if (!other) return;
    const swap = row.timeMs;
    row.timeMs = other.timeMs;
    other.timeMs = swap;
    rows[index] = other;
    rows[target] = row;
    clampAllWords();
    renderRows();
    selectRow(row.key, false);
    ensureVisibleRow(row.key);
    markEdited();
    noteEdit('调整歌词顺序');
  }

  function sortRows(): void {
    if (rows.length < 2) return;
    const indexed = rows.map((row, index) => ({ row, index }));
    indexed.sort((a, b) => a.row.timeMs - b.row.timeMs || a.index - b.index);
    rows = indexed.map((item) => item.row);
    clampAllWords();
    renderRows();
    if (selectedKey !== null) ensureVisibleRow(selectedKey);
    markEdited();
    noteEdit('按时间排序');
  }

  /* ------------------------------ 逐词操作 ------------------------------ */

  function splitRowWords(row: EditRow, quiet = false): boolean {
    if (row.words.length > 0) return false;
    const text = cleanLine(row.text);
    if (!text) {
      if (!quiet) toast('先输入歌词内容，再拆词', 'error');
      return false;
    }
    const spread = splitCustomWords(text, row.timeMs, lineEndForSplit(row));
    if (spread.length === 0) return false;
    const upper = lastWordMax(row);
    row.words = spread.map((word) => ({
      key: nextKey++,
      text: word.text,
      timeMs: Math.min(upper, Math.max(row.timeMs, word.timeMs)),
      spaceBefore: word.spaceBefore === true,
    }));
    row.text = joinEditWords(row.words);
    if (!quiet) {
      renderRows();
      selectRow(row.key, false);
      ensureVisibleRow(row.key);
      markEdited();
      noteEdit('拆词并均分时间');
    }
    return true;
  }

  function splitAllRows(): void {
    let count = 0;
    for (const row of rows) {
      if (row.words.length > 0) continue;
      if (splitRowWords(row, true)) count += 1;
    }
    if (count === 0) {
      const hasEmpty = rows.some((row) => row.words.length === 0 && cleanLine(row.text).length === 0);
      toast(
        rows.length === 0
          ? '还没有歌词行，先导入或新建歌词'
          : hasEmpty
            ? '有逐词时间的行都已完成；空行请先填写歌词'
            : '每一行都已经有逐词时间了',
        'info',
      );
      return;
    }
    clampAllWords();
    renderRows();
    if (selectedKey !== null) ensureVisibleRow(selectedKey);
    markEdited();
    noteEdit('逐词定时（批量拆词）');
    toast(`已为 ${count} 行歌词自动拆词并均分时间，可拖动词标记继续微调`, 'info');
  }

  /* ---------------------- 模型逐词对齐（/api/lyric-align） ---------------------- */

  let alignBusy = false;

  /** 把宿主返回的对齐词块转成编辑器词块（按原文空白还原 spaceBefore，文本必须能拼回整行）。 */
  function alignWordsToEditWords(row: EditRow, aligned: readonly LyricAlignWord[]): EditWord[] | null {
    const words: EditWord[] = [];
    let pendingSpace = false;
    for (const item of aligned) {
      const raw = String(item?.text ?? '');
      if (!raw) continue;
      const text = cleanLine(raw);
      if (!text) {
        pendingSpace = true;
        continue;
      }
      const spaceBefore = words.length > 0 && (pendingSpace || /^\s/.test(raw));
      const rawTime = Number(item.startMs);
      const timeMs = Number.isFinite(rawTime) ? Math.max(0, Math.round(rawTime / 10) * 10) : row.timeMs;
      words.push({ key: nextKey++, text, timeMs, spaceBefore });
      pendingSpace = /\s$/.test(raw);
    }
    if (words.length === 0) return null;
    const joined = joinCustomWords(
      words.map((word) => ({ text: word.text, timeMs: word.timeMs, spaceBefore: word.spaceBefore })),
    );
    if (joined.replace(/\s+/g, '') !== cleanLine(row.text).replace(/\s+/g, '')) return null;
    return words;
  }

  /** 把对齐响应写回编辑器行：可信行换成模型的词时间，其余行原样保留；返回统计。 */
  function applyAlignResponse(
    res: LyricAlignResponse,
    targets: ReadonlyArray<{ row: EditRow; index: number }>,
  ): { applied: number; trusted: number; skipped: number; total: number } {
    const byIndex = new Map<number, LyricAlignResponse['lines'][number]>();
    for (const line of Array.isArray(res.lines) ? res.lines : []) byIndex.set(line.index, line);
    let trusted = 0;
    let applied = 0;
    let skipped = 0;
    for (const target of targets) {
      const aligned = byIndex.get(target.index);
      if (!aligned || !aligned.trusted) continue;
      trusted += 1;
      const words = Array.isArray(aligned.words) && aligned.words.length > 0
        ? alignWordsToEditWords(target.row, aligned.words)
        : null;
      if (!words) {
        skipped += 1;
        continue;
      }
      target.row.words = words;
      target.row.text = joinEditWords(words);
      applied += 1;
    }
    if (applied > 0) {
      clampAllWords();
      renderRows();
      if (selectedKey !== null) ensureVisibleRow(selectedKey);
      markEdited();
      noteEdit('模型逐词对齐');
    }
    return { applied, trusted, skipped, total: targets.length };
  }

  async function alignRowsWithModel(ignoreTrust: boolean): Promise<void> {
    if (alignBusy || destroyed) return;
    // 按行时间升序送对齐（宿主按顺序做整曲 DP），响应索引对应这份排序后的列表。
    const targets = rows
      .map((row) => ({ row, text: cleanLine(row.text) }))
      .filter((item) => item.text.length > 0)
      .sort((a, b) => a.row.timeMs - b.row.timeMs)
      .map((item, index) => ({ row: item.row, index, text: item.text }));
    if (targets.length === 0) {
      toast('还没有歌词行，先导入或新建歌词', 'info');
      return;
    }
    alignBusy = true;
    const activeBtn = ignoreTrust ? forceAlignBtn : modelAlignBtn;
    const labelEl = activeBtn.querySelector('span');
    const previousLabel = labelEl?.textContent ?? (ignoreTrust ? '强制逐词' : '模型逐词');
    modelAlignBtn.disabled = true;
    forceAlignBtn.disabled = true;
    activeBtn.classList.add('is-busy');
    if (labelEl) labelEl.textContent = ignoreTrust ? '强制对齐中…' : '模型对齐中…';
    const tag = ignoreTrust ? '模型逐词（强制）' : '模型逐词';
    try {
      const rel = track.source === 'local' ? relOf(track) : null;
      const res = await requestLyricAlignLines(
        track,
        targets.map((item) => ({ timeMs: item.row.timeMs, text: item.text })),
        rel,
        ignoreTrust,
      );
      if (destroyed) return;
      if (!res) {
        toast('模型对齐不可用：在线源未就绪或处于演示模式', 'error');
        return;
      }
      if (!res.ok) {
        toast(`${tag}失败：宿主没有返回对齐结果`, 'error');
        return;
      }
      const { applied, trusted, skipped, total } = applyAlignResponse(res, targets);
      const sung = typeof res.stats?.sungLines === 'number' ? res.stats.sungLines : total;
      if (ignoreTrust) {
        if (applied === 0) {
          toast(`模型逐词（强制）：${total} 行都没有可写入的词时间（可唱 ${sung} 行）`, 'info');
          return;
        }
        const confs = (Array.isArray(res.lines) ? res.lines : [])
          .filter((line) => line.trusted)
          .map((line) => Number(line.confidence))
          .filter((value) => Number.isFinite(value))
          .sort((a, b) => a - b);
        const lo = confs[0] ?? 0;
        const hi = confs[confs.length - 1] ?? 0;
        const mid = confs.length > 0 ? confs[Math.floor(confs.length / 2)] ?? 0 : 0;
        const extra = skipped > 0 ? `，另有 ${skipped} 行词文本对不上被跳过` : '';
        toast(
          `模型逐词（强制）：已写入 ${applied}/${total} 行（忽略可信阈值；置信度 ${lo.toFixed(2)}–${hi.toFixed(2)}，中位 ${mid.toFixed(2)}）${extra}`,
          'info',
        );
        return;
      }
      if (applied === 0) {
        toast(
          trusted === 0
            ? `模型逐词：0/${total} 行可信（可唱 ${sung} 行），没有写入；可点「强制逐词」忽略阈值查看模型原始结果`
            : `模型逐词：可信 ${trusted} 行，但词文本与歌词对不上，没有写入`,
          'info',
        );
        return;
      }
      const extra = skipped > 0 ? `，另有 ${skipped} 行词文本对不上被跳过` : '';
      const hint = applied < total ? '；其余行未达可信阈值，可点「强制逐词」强制写入' : '';
      toast(
        `模型逐词：已写入 ${applied}/${total} 行词时间（可信 ${trusted} 行，可唱 ${sung} 行，模型 ${res.model || '未知'}）${extra}${hint}`,
        'info',
      );
    } catch (err) {
      if (destroyed) return;
      const message = err instanceof Error ? err.message : String(err);
      toast(`${tag}失败：${message}`, 'error');
    } finally {
      alignBusy = false;
      modelAlignBtn.disabled = false;
      forceAlignBtn.disabled = false;
      activeBtn.classList.remove('is-busy');
      if (labelEl) labelEl.textContent = previousLabel;
    }
  }

  function evenRowWords(row: EditRow): void {
    if (row.words.length === 0) return;
    const spread = spreadCustomWords(
      row.words.map((word) => ({ text: word.text, timeMs: 0, spaceBefore: word.spaceBefore })),
      row.timeMs,
      lineEndForSplit(row),
    );
    if (spread.length !== row.words.length) return;
    row.words.forEach((word, index) => {
      word.timeMs = spread[index]?.timeMs ?? row.timeMs;
    });
    clampRowWords(row);
    renderRows();
    selectRow(row.key, false);
    ensureVisibleRow(row.key);
    markEdited();
    noteEdit('均分词时间');
  }

  function clearRowWords(row: EditRow): void {
    if (row.words.length === 0) return;
    row.words = [];
    if (selectedWord?.rowKey === row.key) selectedWord = null;
    clampAllWords();
    renderRows();
    selectRow(row.key, false);
    ensureVisibleRow(row.key);
    markEdited();
    noteEdit('清除逐词时间');
  }

  function removeWord(row: EditRow, word: EditWord, mergeKey: string | null = null): void {
    const index = row.words.indexOf(word);
    if (index < 0) return;
    row.words.splice(index, 1);
    if (selectedWord?.wordKey === word.key) selectedWord = null;
    row.text = joinEditWords(row.words);
    clampAllWords();
    renderRows();
    selectRow(row.key, false);
    ensureVisibleRow(row.key);
    markEdited();
    noteEdit('删除词块', mergeKey);
  }

  /** 词文本变化：同步整行文本、词块、时间轴词标签与右侧卡片，并触发自动保存。 */
  function applyWordTextChange(row: EditRow, word: EditWord, source: HTMLInputElement | null, mergeKey: string | null = null): void {
    row.text = joinEditWords(row.words);
    const lineRefs = rowInputs.get(row.key);
    if (lineRefs && document.activeElement !== lineRefs.lyric) lineRefs.lyric.value = row.text;
    const own = wordInputs.get(word.key);
    if (own) {
      if (own.text !== source && document.activeElement !== own.text) {
        own.text.value = word.text;
        syncWordInputWidth(own.text, word.text);
      }
      if (own.text === source) syncWordInputWidth(own.text, word.text);
      if (document.activeElement !== own.time) {
        own.time.value = formatCustomTime(word.timeMs);
        own.time.classList.remove('is-invalid');
      }
    }
    if (source !== wcText && document.activeElement !== wcText) wcText.value = word.text;
    if (document.activeElement !== wcTime) {
      wcTime.value = formatCustomTime(word.timeMs);
      wcTime.classList.remove('is-invalid');
    }
    const handle = wordHandleEls.get(word.key);
    if (handle) {
      const label = handle.querySelector<HTMLElement>('.cl-tl-word-text');
      if (label) label.textContent = cleanLine(word.text) || '·';
      handle.title = wordHandleTitle(row, word);
    }
    invalidateOrder();
    lastNowKey = undefined;
    updateNowTexts();
    markEdited();
    noteEdit('修改词文本', mergeKey);
  }

  function stepSelectedWord(dir: -1 | 1): void {
    const info = selectedWordInfo();
    if (!info) return;
    const next = info.row.words[info.index + dir];
    if (!next) return;
    selectWord(info.row, next, true);
  }

  /* ------------------------------ 时间轴视图 ------------------------------ */

  function computeSpan(): number {
    const state = playerState();
    const duration = sameTrackNow() && Number.isFinite(state.durationMs) ? state.durationMs : 0;
    let last = 0;
    for (const row of rows) {
      last = Math.max(last, row.timeMs);
      if (row.words.length > 0) {
        last = Math.max(last, row.timeMs + DEFAULT_LINE_WINDOW_MS);
        for (const word of row.words) last = Math.max(last, word.timeMs + 1000);
      }
    }
    return Math.max(duration, last + 1500, 10_000);
  }

  function timePct(timeMs: number): number {
    return ((timeMs - viewStart) / viewSpan) * 100;
  }

  function inViewPct(pct: number): boolean {
    return pct >= -0.5 && pct <= 100.5;
  }

  function markerTitle(row: EditRow, index: number): string {
    return `第 ${index + 1} 行 · ${formatCustomTime(row.timeMs)} · ${cleanLine(row.text) || '(空行)'}（拖动调整时间，双击播放这一句）`;
  }

  function positionMarker(dot: HTMLButtonElement, row: EditRow): void {
    const pct = timePct(row.timeMs);
    dot.style.display = inViewPct(pct) ? '' : 'none';
    dot.style.left = `${pct}%`;
    dot.title = markerTitle(row, rows.indexOf(row));
  }

  function updateMarker(row: EditRow): void {
    const dot = markerEls.get(row.key);
    if (dot) positionMarker(dot, row);
  }

  function formatTick(ms: number, step: number): string {
    if (step < 1000) return `${formatRulerTime(ms)}.${Math.floor((Math.round(ms) % 1000) / 100)}`;
    return formatRulerTime(ms);
  }

  function renderTicks(): void {
    tlRuler.textContent = '';
    const width = tlStage.clientWidth || 900;
    const target = Math.max(4, Math.min(10, Math.floor(width / 110)));
    let step = TICK_STEPS[TICK_STEPS.length - 1] ?? 600_000;
    for (const candidate of TICK_STEPS) {
      if (viewSpan / candidate <= target) {
        step = candidate;
        break;
      }
    }
    const viewEnd = viewStart + viewSpan;
    const addTick = (time: number, major: boolean): void => {
      const pct = ((time - viewStart) / viewSpan) * 100;
      if (pct < -0.05 || pct > 100.05) return;
      const tick = h('span', { class: `cl-tl-tick${major ? '' : ' is-minor'}${major && pct > 84 ? ' is-flip' : ''}` });
      tick.style.left = `${pct}%`;
      if (major) tick.append(h('span', { text: formatTick(time, step) }));
      tlRuler.append(tick);
    };
    const firstMajor = Math.ceil((viewStart - 0.001) / step) * step;
    for (let time = firstMajor; time <= viewEnd + 0.001; time += step) addTick(time, true);
    const minorStep = step / 5;
    if (minorStep >= 50 && (minorStep / viewSpan) * width >= 8) {
      const firstMinor = Math.ceil((viewStart - 0.001) / minorStep) * minorStep;
      for (let time = firstMinor; time <= viewEnd + 0.001; time += minorStep) {
        if (Math.abs(time / step - Math.round(time / step)) < 1e-6) continue;
        addTick(time, false);
      }
    }
  }

  function renderMarkers(): void {
    tlMarks.textContent = '';
    markerEls.clear();
    rows.forEach((row, index) => {
      const dot = h(
        'button',
        { class: 'cl-tl-line', type: 'button', 'data-key': String(row.key), 'aria-label': `第 ${index + 1} 行时间点` },
        h('span', { class: 'cl-tl-line-no', text: String(index + 1).padStart(2, '0') }),
        h('span', { class: 'cl-tl-line-pin' }),
      ) as HTMLButtonElement;
      positionMarker(dot, row);
      bindLineMarker(dot, row);
      tlMarks.append(dot);
      markerEls.set(row.key, dot);
    });
  }

  function renderMiniMarks(): void {
    miniMarks.textContent = '';
    miniMarkEls.clear();
    for (const row of rows) {
      const mark = h('span', { class: `cl-tl-mini-mark${row.key === selectedKey ? ' is-selected' : ''}` });
      mark.style.left = `${Math.max(0, Math.min(100, (row.timeMs / totalSpan) * 100))}%`;
      miniMarks.append(mark);
      miniMarkEls.set(row.key, mark);
    }
    miniEl.classList.toggle('is-fit', viewSpan >= totalSpan - 0.5);
    miniWin.style.left = `${(viewStart / totalSpan) * 100}%`;
    miniWin.style.width = `${(viewSpan / totalSpan) * 100}%`;
  }

  function formatSpanText(ms: number): string {
    if (ms >= 60_000) return `${(ms / 60_000).toFixed(ms >= 600_000 ? 0 : 1)} 分钟`;
    if (ms >= 1000) return `${(ms / 1000).toFixed(ms >= 10_000 ? 1 : 2)} 秒`;
    return `${Math.round(ms)} 毫秒`;
  }

  function updateZoomUi(): void {
    const fit = viewSpan >= totalSpan - 0.5;
    const zoom = totalSpan / viewSpan;
    zoomLabel.textContent = `×${zoom >= 10 ? zoom.toFixed(0) : zoom.toFixed(1)}`;
    rangeEl.textContent = `${formatCustomTime(viewStart)} – ${formatCustomTime(viewStart + viewSpan)} · 可见 ${formatSpanText(viewSpan)}`;
    zoomOutBtn.disabled = fit;
    zoomInBtn.disabled = viewSpan <= MIN_VIEW_SPAN_MS + 0.5;
    fitBtn.disabled = fit;
    locateBtn.disabled = fit;
  }

  function updateHead(): void {
    const state = playerState();
    const same = sameTrackNow();
    const pos = same ? Math.max(0, state.positionMs) : 0;
    const pct = ((pos - viewStart) / viewSpan) * 100;
    const inView = same && pct >= -0.2 && pct <= 100.2;
    tlHead.classList.toggle('is-off', !inView);
    if (inView) tlHead.style.left = `${pct}%`;
    miniHead.classList.toggle('is-off', !same);
    if (same) miniHead.style.left = `${Math.max(0, Math.min(100, (pos / totalSpan) * 100))}%`;
  }

  function refreshWordLane(): void {
    wordLane.textContent = '';
    wordHandleEls.clear();
    const row = rows.find((item) => item.key === selectedKey) ?? null;
    if (!row || row.words.length === 0) {
      const message = row
        ? '所选行还没有逐词时间：点行里的「拆词」生成'
        : '选中一行带逐词时间的歌词后，这里会显示每个词的标记';
      wordLane.append(h('span', { class: 'cl-tl-word-empty', text: message }));
    } else {
      const showLabels = viewSpan <= WORD_LABEL_SPAN_MS;
      row.words.forEach((word, index) => {
        const handle = h(
          'button',
          {
            class: 'cl-tl-word',
            type: 'button',
            'data-word-key': String(word.key),
            'aria-label': `第 ${index + 1} 词 ${cleanLine(word.text)} 的时间点`,
            title: wordHandleTitle(row, word),
          },
          showLabels ? h('span', { class: 'cl-tl-word-text', text: cleanLine(word.text) || '·' }) : null,
          h('span', { class: 'cl-tl-word-pin' }),
        ) as HTMLButtonElement;
        positionWordHandle(handle, row, word);
        bindWordHandle(handle, row, word);
        wordLane.append(handle);
        wordHandleEls.set(word.key, handle);
      });
    }
    refreshSelection();
  }

  function refreshTimeline(): void {
    const previousTotal = totalSpan;
    const wasFit = viewSpan >= previousTotal - 0.5;
    totalSpan = computeSpan();
    if (wasFit) {
      viewStart = 0;
      viewSpan = totalSpan;
    } else {
      viewSpan = Math.min(totalSpan, Math.max(MIN_VIEW_SPAN_MS, viewSpan));
      viewStart = Math.min(totalSpan - viewSpan, Math.max(0, viewStart));
    }
    renderTicks();
    renderMarkers();
    renderMiniMarks();
    refreshWordLane();
    updateZoomUi();
    applyHighlights();
    updateHead();
  }

  function applyHighlights(): void {
    const state = playerState();
    const key = sameTrackNow() ? (getActiveEntry(state.positionMs)?.key ?? null) : null;
    lastActiveKey = key;
    rowEls.forEach((el, rowKey) => el.classList.toggle('is-current', rowKey === key));
    markerEls.forEach((dot, markerKey) => dot.classList.toggle('is-current', markerKey === key));
  }

  function zoomAtRatio(ratio: number, factor: number): void {
    if (!(factor > 0) || !Number.isFinite(factor)) return;
    const clampedRatio = Math.min(1, Math.max(0, ratio));
    const nextSpan = Math.min(totalSpan, Math.max(MIN_VIEW_SPAN_MS, viewSpan / factor));
    if (Math.abs(nextSpan - viewSpan) < 0.5) return;
    const anchor = viewStart + viewSpan * clampedRatio;
    const nextStart = Math.min(totalSpan - nextSpan, Math.max(0, anchor - nextSpan * clampedRatio));
    viewSpan = nextSpan;
    viewStart = nextStart;
    refreshTimeline();
  }

  function panByPixels(deltaPx: number, width: number): void {
    if (width <= 0) return;
    if (viewSpan >= totalSpan - 0.5) return;
    const nextStart = Math.min(totalSpan - viewSpan, Math.max(0, viewStart + (deltaPx * viewSpan) / width));
    if (Math.abs(nextStart - viewStart) < 0.5) return;
    viewStart = nextStart;
    refreshTimeline();
  }

  function fitTimeline(): void {
    if (viewSpan >= totalSpan - 0.5 && viewStart <= 0.5) return;
    viewSpan = computeSpan();
    viewStart = 0;
    refreshTimeline();
  }

  function locatePlayhead(): void {
    if (!sameTrackNow()) {
      toast('播放器当前不是这首歌，无法定位播放头', 'error');
      return;
    }
    if (viewSpan >= totalSpan - 0.5) return;
    const pos = Math.max(0, playerState().positionMs);
    viewStart = Math.min(totalSpan - viewSpan, Math.max(0, pos - viewSpan / 2));
    refreshTimeline();
  }

  function jumpToRow(row: EditRow): void {
    if (!sameTrackNow()) {
      toast('播放器当前不是这首歌，无法跳转播放位置', 'error');
      return;
    }
    selectRow(row.key, true);
    seek(Math.max(0, row.timeMs));
    lastNowKey = undefined;
    lastPlaying = null;
    updateNowTexts();
  }

  function bindLineMarker(dot: HTMLButtonElement, row: EditRow): void {
    let dragging = false;
    let moved = false;
    let rect: DOMRect | null = null;
    let startX = 0;
    let base: TimeBase | null = null;
    let dragKey: string | null = null;
    dot.addEventListener('pointerdown', (event) => {
      if (event.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();
      selectRow(row.key, true);
      dragging = true;
      moved = false;
      startX = event.clientX;
      base = captureTimeBase(row);
      dragSeq += 1;
      dragKey = `drag:${dragSeq}`;
      draggingCount += 1;
      rect = tlStage.getBoundingClientRect();
      dot.classList.add('is-dragging');
      try {
        dot.setPointerCapture(event.pointerId);
      } catch {
        /* 某些环境不支持捕获，退回到元素上的 pointermove */
      }
    });
    dot.addEventListener('pointermove', (event) => {
      if (!dragging || !rect || rect.width <= 0) return;
      if (Math.abs(event.clientX - startX) > 2) moved = true;
      const ratio = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width));
      const time = Math.min(totalSpan, Math.max(0, Math.round((viewStart + ratio * viewSpan) / 10) * 10));
      applyRowTime(row, time, base ?? undefined, dragKey, '拖动行时间');
    });
    const finish = (event: PointerEvent): void => {
      if (!dragging) return;
      dragging = false;
      base = null;
      dragKey = null;
      rect = null;
      startX = 0;
      draggingCount = Math.max(0, draggingCount - 1);
      dot.classList.remove('is-dragging');
      try {
        dot.releasePointerCapture(event.pointerId);
      } catch {
        /* 同上 */
      }
      if (!moved) return;
      refreshTimeline();
      updateNowTexts();
    };
    dot.addEventListener('pointerup', finish);
    dot.addEventListener('pointercancel', finish);
    dot.addEventListener('dblclick', (event) => {
      event.preventDefault();
      event.stopPropagation();
      jumpToRow(row);
    });
  }

  function bindWordHandle(btn: HTMLButtonElement, row: EditRow, word: EditWord): void {
    let dragging = false;
    let moved = false;
    let rect: DOMRect | null = null;
    let startX = 0;
    let dragKey: string | null = null;
    btn.addEventListener('pointerdown', (event) => {
      if (event.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();
      selectWord(row, word, true);
      dragging = true;
      moved = false;
      startX = event.clientX;
      dragSeq += 1;
      dragKey = `drag:${dragSeq}`;
      draggingCount += 1;
      rect = tlStage.getBoundingClientRect();
      btn.classList.add('is-dragging');
      try {
        btn.setPointerCapture(event.pointerId);
      } catch {
        /* 同上 */
      }
    });
    btn.addEventListener('pointermove', (event) => {
      if (!dragging || !rect || rect.width <= 0) return;
      if (Math.abs(event.clientX - startX) > 2) moved = true;
      const ratio = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width));
      const time = Math.round((viewStart + ratio * viewSpan) / 10) * 10;
      applyWordTime(row, word, time, dragKey, '拖动词时间');
    });
    const finish = (event: PointerEvent): void => {
      if (!dragging) return;
      dragging = false;
      dragKey = null;
      rect = null;
      startX = 0;
      draggingCount = Math.max(0, draggingCount - 1);
      btn.classList.remove('is-dragging');
      try {
        btn.releasePointerCapture(event.pointerId);
      } catch {
        /* 同上 */
      }
      if (moved) syncWordTimesUi();
    };
    btn.addEventListener('pointerup', finish);
    btn.addEventListener('pointercancel', finish);
    btn.addEventListener('dblclick', (event) => {
      event.preventDefault();
      event.stopPropagation();
      selectWord(row, word, true);
      if (!sameTrackNow()) {
        toast('播放器当前不是这首歌，无法跳转播放位置', 'error');
        return;
      }
      seek(Math.max(0, word.timeMs));
      lastNowKey = undefined;
      lastPlaying = null;
      updateNowTexts();
    });
  }

  /* ------------------------------ 预览 ------------------------------ */

  function getActiveEntry(pos: number): OrderedLine | null {
    const ordered = getOrdered();
    let found: OrderedLine | null = null;
    for (const item of ordered) {
      if (item.timeMs <= pos + 80) found = item;
      else break;
    }
    return found;
  }

  function syncPlayButton(): void {
    const playing = sameTrackNow() && playerState().playing;
    if (playing === lastPlaying) return;
    lastPlaying = playing;
    playBtn.textContent = '';
    playBtn.append(icon(playing ? 'pause' : 'play', 15));
    playBtn.title = playing ? '暂停' : '播放';
    playBtn.setAttribute('aria-label', playing ? '暂停' : '播放');
  }

  function applyNowWordHighlight(pos: number): void {
    if (nowWordSpans.length === 0) return;
    let active = -1;
    for (let i = 0; i < nowWordTimes.length; i += 1) {
      if ((nowWordTimes[i] ?? Number.POSITIVE_INFINITY) <= pos + 20) active = i;
      else break;
    }
    if (active === lastNowWordIndex) return;
    lastNowWordIndex = active;
    nowWordSpans.forEach((span, i) => {
      span.classList.toggle('is-sung', i <= active);
      span.classList.toggle('is-active', i === active);
    });
  }

  function updateNowTexts(): void {
    const ordered = getOrdered();
    const same = sameTrackNow();
    const pos = same ? Math.max(0, playerState().positionMs) : 0;
    let index = -1;
    if (same) {
      for (let i = 0; i < ordered.length; i += 1) {
        const item = ordered[i];
        if (item && item.timeMs <= pos + 80) index = i;
        else break;
      }
    }
    const current = same && index >= 0 ? (ordered[index] ?? null) : null;
    const next = same ? (ordered[index + 1] ?? null) : null;
    nowWordSpans = [];
    nowWordTimes = [];
    lastNowWordIndex = -2;
    nowLineEl.textContent = '';
    if (!same) {
      nowLineEl.textContent = ordered.length > 0 ? '♪ 等待回到这首歌' : '还没有歌词行';
    } else if (!current) {
      nowLineEl.textContent = ordered.length > 0 ? '♪ 前奏' : '还没有歌词行';
    } else if (current.words.length > 0) {
      current.words.forEach((word, wordIndex) => {
        const span = h('span', {
          class: 'cl-now-word',
          text: `${wordIndex > 0 && word.spaceBefore ? ' ' : ''}${word.text}`,
        }) as HTMLSpanElement;
        nowLineEl.append(span);
        nowWordSpans.push(span);
        nowWordTimes.push(word.timeMs);
      });
    } else {
      nowLineEl.textContent = current.text;
    }
    nowLineEl.classList.toggle('is-on', current !== null);
    if (current && nowWordSpans.length > 0) applyNowWordHighlight(pos);
    const trans = current?.translation ?? '';
    if (nowTransEl.textContent !== trans) nowTransEl.textContent = trans;
    nowTransEl.hidden = trans.length === 0;
    let nextText = '';
    const first = ordered[0];
    if (!same) nextText = '';
    else if (next) nextText = `${current ? '下一句' : '第一句'} ${formatCustomTime(next.timeMs)} · ${next.text}`;
    else if (current) nextText = ordered.length > 1 ? '已经是最后一句' : '';
    else if (first) nextText = `第一句 ${formatCustomTime(first.timeMs)} · ${first.text}`;
    if (nowNextEl.textContent !== nextText) nowNextEl.textContent = nextText;
    nowNextEl.hidden = nextText.length === 0;
  }

  function refreshPlayback(): void {
    const state = playerState();
    const same = sameTrackNow();
    const pos = same ? Math.max(0, state.positionMs) : 0;
    const dur = same && Number.isFinite(state.durationMs) ? state.durationMs : 0;
    const clock = `${fmtTime(pos)} / ${fmtTime(dur || track.durationMs || 0)}`;
    if (clock !== lastClockText) {
      lastClockText = clock;
      clockEl.textContent = clock;
    }
    syncPlayButton();
    if (lastSameTrack !== same) {
      lastSameTrack = same;
      nowHint.hidden = same;
      nowCard.classList.toggle('is-offline', !same);
      updateHead();
    }
    if (draggingCount === 0) {
      const desired = computeSpan();
      if (Math.abs(desired - totalSpan) > 0.5) refreshTimeline();
    }
    updateHead();
    const key = same ? (getActiveEntry(pos)?.key ?? null) : null;
    if (key !== lastActiveKey) {
      lastActiveKey = key;
      rowEls.forEach((el, rowKey) => el.classList.toggle('is-current', rowKey === key));
      markerEls.forEach((dot, markerKey) => dot.classList.toggle('is-current', markerKey === key));
    }
    if (key !== lastNowKey) {
      lastNowKey = key;
      updateNowTexts();
    } else if (same) {
      applyNowWordHighlight(pos);
    }
  }

  /* ------------------------------ 行渲染 ------------------------------ */

  /** 按当前行数据重建该行的逐词词块（词文本 + 词时间输入框及其事件），不重建整行。 */
  function renderWordChips(row: EditRow, chips: HTMLElement, rowIndex: number): void {
    for (const word of row.words) {
      const refs = wordInputs.get(word.key);
      if (refs && refs.rowKey === row.key) wordInputs.delete(word.key);
    }
    chips.textContent = '';
    row.words.forEach((word, wordIndex) => {
      const wordTextInput = h('input', {
        class: 'cl-word-text',
        type: 'text',
        autocomplete: 'off',
        spellcheck: 'false',
        'aria-label': `第 ${rowIndex + 1} 行第 ${wordIndex + 1} 词文本`,
        title: '词文本（可直接修改）',
      }) as HTMLInputElement;
      wordTextInput.value = word.text;
      syncWordInputWidth(wordTextInput, word.text);
      const wordTimeInput = h('input', {
        class: 'cl-word-time',
        type: 'text',
        inputmode: 'decimal',
        autocomplete: 'off',
        spellcheck: 'false',
        'aria-label': `第 ${rowIndex + 1} 行第 ${wordIndex + 1} 词时间`,
        title: '这个词的开始时间（分:秒.百分秒），可直接改；↑/↓ 微调 0.01 秒（按住 Shift 为 0.1 秒）',
      }) as HTMLInputElement;
      wordTimeInput.value = formatCustomTime(word.timeMs);
      const chip = h('span', { class: 'cl-word', 'data-word-key': String(word.key) }, wordTextInput, wordTimeInput);
      wordInputs.set(word.key, { chip, text: wordTextInput, time: wordTimeInput, rowKey: row.key });

      chip.addEventListener('pointerdown', () => selectWord(row, word, false));
      wordTextInput.addEventListener('focus', () => selectWord(row, word, false));
      wordTimeInput.addEventListener('focus', () => selectWord(row, word, false));

      wordTextInput.addEventListener('input', () => {
        word.text = wordTextInput.value;
        applyWordTextChange(row, word, wordTextInput, `word-text:${word.key}`);
      });
      wordTextInput.addEventListener('change', () => {
        const cleaned = cleanLine(word.text);
        if (!cleaned) {
          removeWord(row, word, `word-text:${word.key}`);
          return;
        }
        word.text = cleaned;
        wordTextInput.value = cleaned;
        syncWordInputWidth(wordTextInput, cleaned);
        applyWordTextChange(row, word, wordTextInput, `word-text:${word.key}`);
      });
      wordTextInput.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' && !event.isComposing) {
          event.preventDefault();
          wordTextInput.blur();
        }
      });

      wordTimeInput.addEventListener('input', () => {
        const parsed = parseCustomTime(wordTimeInput.value);
        if (parsed === null) {
          wordTimeInput.classList.toggle('is-invalid', wordTimeInput.value.trim().length > 0);
          return;
        }
        wordTimeInput.classList.remove('is-invalid');
        applyWordTime(row, word, parsed, `word-time:${word.key}`, '修改词时间');
      });
      wordTimeInput.addEventListener('change', () => {
        const parsed = parseCustomTime(wordTimeInput.value);
        wordTimeInput.classList.remove('is-invalid');
        if (parsed !== null) applyWordTime(row, word, parsed, `word-time:${word.key}`, '修改词时间');
        wordTimeInput.value = formatCustomTime(word.timeMs);
      });
      wordTimeInput.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          wordTimeInput.blur();
        } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
          event.preventDefault();
          const step = (event.key === 'ArrowUp' ? 10 : -10) * (event.shiftKey ? 10 : 1);
          applyWordTime(row, word, word.timeMs + step, `word-time:${word.key}`, '修改词时间');
          wordTimeInput.classList.remove('is-invalid');
          wordTimeInput.value = formatCustomTime(word.timeMs);
        }
      });
      chips.append(chip);
    });
  }

  /**
   * 整行歌词被直接编辑时，把新文本与已有逐词时间对账：
   * 没改动的词保留原时间；被改动的片段重新分词，并在前后保留词之间的时间窗里排布；
   * 只输入了空白或内容没变时不产生改动。全部失败时退回整行重新拆词。
   */
  function reconcileWordsOnTextEdit(row: EditRow, rawValue: string): void {
    const oldWords = row.words;
    const oldText = joinEditWords(oldWords);
    const newText = cleanLine(rawValue).replace(/\s+/g, ' ');
    if (newText === oldText) {
      if (row.text !== oldText) {
        row.text = oldText;
        rowTouched(row);
        noteEdit('修改歌词文本', `line-text:${row.key}`);
      }
      return;
    }
    const rebuildAll = (): EditWord[] =>
      splitCustomWords(newText, row.timeMs, lineEndForSplit(row)).map((word) => ({
        key: nextKey++,
        text: word.text,
        timeMs: Math.max(row.timeMs, word.timeMs),
        spaceBefore: word.spaceBefore === true,
      }));

    let nextWords: EditWord[] = [];
    if (newText) {
      // 旧词在 oldText 里的字符区间（joinCustomWords 会在 spaceBefore 的词前补一个空格）
      const spans: Array<{ word: EditWord; start: number; end: number }> = [];
      let cursor = 0;
      for (const word of oldWords) {
        const text = cleanLine(word.text);
        if (!text) continue;
        if (cursor > 0 && word.spaceBefore) cursor += 1;
        spans.push({ word, start: cursor, end: cursor + text.length });
        cursor += text.length;
      }
      const oldLen = oldText.length;
      const newLen = newText.length;
      let prefix = 0;
      while (prefix < oldLen && prefix < newLen && oldText[prefix] === newText[prefix]) prefix += 1;
      let suffix = 0;
      while (
        suffix < oldLen - prefix &&
        suffix < newLen - prefix &&
        oldText[oldLen - 1 - suffix] === newText[newLen - 1 - suffix]
      ) {
        suffix += 1;
      }
      const oldMidStart = prefix;
      const oldMidEnd = oldLen - suffix;
      const keptPrefix: EditWord[] = [];
      const touched: EditWord[] = [];
      const keptSuffix: EditWord[] = [];
      let prefixEndOffset = 0;
      let suffixStartOffset = oldLen;
      for (const span of spans) {
        if (span.end <= oldMidStart) {
          keptPrefix.push(span.word);
          prefixEndOffset = span.end;
        } else if (span.start >= oldMidEnd) {
          if (keptSuffix.length === 0) suffixStartOffset = span.start;
          keptSuffix.push(span.word);
        } else {
          touched.push(span.word);
        }
      }
      const delta = newLen - oldLen;
      const midStart = keptPrefix.length > 0 ? prefixEndOffset : 0;
      const midEnd = keptSuffix.length > 0 ? suffixStartOffset + delta : newLen;
      const safeStart = Math.max(0, Math.min(newLen, midStart));
      const safeEnd = Math.max(safeStart, Math.min(newLen, midEnd));
      const midText = newText.slice(safeStart, safeEnd);
      const tokens = tokenizeCustomText(midText);
      const prevKept = keptPrefix[keptPrefix.length - 1] ?? null;
      const nextKept = keptSuffix[0] ?? null;
      const rebuilt: EditWord[] = [];
      const firstToken = tokens[0];
      if (
        tokens.length === 1 &&
        firstToken &&
        prevKept &&
        midText.length > 0 &&
        !/^\s/.test(midText) &&
        ASCII_WORD_RE.test(prevKept.text) &&
        ASCII_WORD_RE.test(firstToken.text)
      ) {
        // 紧跟英文/数字词续写（例如 world 还没打完）：并入前一个词，保留它的开始时间
        prevKept.text = `${prevKept.text}${firstToken.text}`;
      } else if (tokens.length > 0) {
        const count = tokens.length;
        const times: number[] = [];
        const spreadEqual = (start: number, end: number): void => {
          for (let i = 0; i < count; i += 1) {
            const time = end > start ? start + Math.round(((end - start) * i) / count / 10) * 10 : start;
            times.push(time);
          }
        };
        const spreadInterior = (start: number, end: number): void => {
          for (let i = 0; i < count; i += 1) {
            const time = end > start ? start + Math.round(((end - start) * (i + 1)) / (count + 1) / 10) * 10 : start;
            times.push(time);
          }
        };
        if (touched.length > 0) {
          spreadEqual(touched[0]?.timeMs ?? row.timeMs, nextKept ? nextKept.timeMs : lineEndForSplit(row));
        } else if (prevKept && nextKept) {
          spreadInterior(prevKept.timeMs, nextKept.timeMs);
        } else if (prevKept) {
          const start = prevKept.timeMs;
          const end = Math.max(start, lineEndForSplit(row));
          const step = end > start ? Math.max(10, Math.round((end - start) / (count + 1) / 10) * 10) : 10;
          for (let i = 0; i < count; i += 1) times.push(start + step * (i + 1));
        } else if (nextKept) {
          spreadInterior(row.timeMs, nextKept.timeMs);
        } else {
          spreadEqual(row.timeMs, lineEndForSplit(row));
        }
        tokens.forEach((token, index) => {
          const spaceBefore = index === 0 ? prevKept !== null && /^\s/.test(midText) : token.spaceBefore;
          rebuilt.push({
            key: nextKey++,
            text: token.text,
            timeMs: Math.max(0, times[index] ?? row.timeMs),
            spaceBefore,
          });
        });
      }
      const candidate: EditWord[] = [...keptPrefix, ...rebuilt, ...keptSuffix];
      const joined = joinCustomWords(candidate.map((word) => ({ text: word.text, timeMs: word.timeMs, spaceBefore: word.spaceBefore })));
      if (joined.replace(/\s+/g, '') === newText.replace(/\s+/g, '')) nextWords = candidate;
      else nextWords = rebuildAll();
    }

    row.words = nextWords;
    row.text = row.words.length > 0 ? joinEditWords(row.words) : newText;
    if (selectedWord && selectedWord.rowKey === row.key && !row.words.some((word) => word.key === selectedWord?.wordKey)) {
      selectedWord = null;
    }
    clampRowWords(row);
    if (row.words.length === 0) {
      rowTouched(row);
      renderRows();
      noteEdit('修改歌词文本', `line-text:${row.key}`);
      const input = rowEls.get(row.key)?.querySelector<HTMLInputElement>('.cl-lyric');
      if (input) {
        input.focus();
        const end = input.value.length;
        try {
          input.setSelectionRange(end, end);
        } catch {
          /* 某些输入类型不支持设置选区，忽略 */
        }
      }
      return;
    }
    const chips = wordChipsEls.get(row.key);
    if (chips) renderWordChips(row, chips, rows.indexOf(row));
    rowTouched(row);
    if (selectedKey === row.key) refreshWordLane();
    updateWordCard();
    refreshSelection();
    noteEdit('修改歌词文本', `line-text:${row.key}`);
  }

  function buildRow(row: EditRow, index: number): HTMLElement {
    const hasWords = row.words.length > 0;
    const timeTitle = hasWords
      ? '行开始时间（分:秒.百分秒），输入完整时间即刻生效，会整体平移本行的逐词时间；↑/↓ 微调 0.1 秒（按住 Shift 为 1 秒）'
      : '开始时间（分:秒.百分秒），可直接输入；↑/↓ 微调 0.1 秒（按住 Shift 为 1 秒）';
    const timeInput = h('input', {
      class: 'cl-time',
      type: 'text',
      inputmode: 'decimal',
      autocomplete: 'off',
      spellcheck: 'false',
      title: timeTitle,
      'aria-label': `第 ${index + 1} 行时间`,
    }) as HTMLInputElement;
    timeInput.value = formatCustomTime(row.timeMs);
    const lyricInput = h('input', {
      class: 'cl-input cl-lyric',
      type: 'text',
      autocomplete: 'off',
      spellcheck: 'false',
      placeholder: '歌词内容',
      'aria-label': `第 ${index + 1} 行歌词`,
    }) as HTMLInputElement;
    lyricInput.value = row.text;
    if (hasWords) {
      lyricInput.title = '直接修改整行文字：没改动的词保留原时间，改动的部分自动重新分词并分配时间；也可以点「清除逐词」后整行重新拆词';
    }
    const transInput = h('input', {
      class: 'cl-input cl-trans',
      type: 'text',
      autocomplete: 'off',
      spellcheck: 'false',
      placeholder: '翻译（可选）',
      'aria-label': `第 ${index + 1} 行翻译`,
    }) as HTMLInputElement;
    transInput.value = row.translation;

    const commitTime = (target: number, mergeKey: string | null = null, label = '调整行时间'): void => {
      applyRowTime(row, target, undefined, mergeKey, label);
      timeInput.value = formatCustomTime(row.timeMs);
      timeInput.classList.remove('is-invalid');
    };

    const makeNudge = (delta: number, label: string, title: string): HTMLButtonElement => {
      const btn = h('button', { class: 'cl-nudge', type: 'button', text: label, title }) as HTMLButtonElement;
      btn.addEventListener('click', () => {
        commitTime(row.timeMs + delta, `line-nudge:${row.key}:${delta}`, '微调行时间');
      });
      return btn;
    };

    const stampBtn = h('button', { class: 'cl-stamp', type: 'button', title: '打点：把这一行的时间设为当前播放位置（有逐词时间时，整行的词一起平移）' }, icon('target', 13), h('span', { text: '打点' })) as HTMLButtonElement;
    stampBtn.addEventListener('click', () => {
      if (!sameTrackNow()) {
        toast('播放器当前不是这首歌，无法打点', 'error');
        return;
      }
      commitTime(Math.max(0, Math.round(playerState().positionMs / 10) * 10), null, '歌词行打点');
      flashRow(row);
    });

    const makeIconBtn = (ic: string, title: string, cls: string, onClick: () => void, disabled = false): HTMLButtonElement => {
      const btn = h('button', { class: `cl-icon-btn${cls ? ` ${cls}` : ''}`, type: 'button', title, 'aria-label': title }, icon(ic, 14)) as HTMLButtonElement;
      btn.disabled = disabled;
      btn.addEventListener('click', (event) => {
        event.stopPropagation();
        onClick();
      });
      return btn;
    };
    const upBtn = makeIconBtn('chevronUp', '上移（更早：与上一行交换位置和时间）', '', () => swapWithNeighbor(row, -1), index === 0);
    const downBtn = makeIconBtn('chevronDown', '下移（更晚：与下一行交换位置和时间）', '', () => swapWithNeighbor(row, 1), index === rows.length - 1);
    const insertBtn = makeIconBtn('plus', '在下方插入一行', '', () => insertRowAfter(row, true));
    const delBtn = makeIconBtn('trash', '删除这一行', 'is-del', () => removeRow(row));

    let splitBtn: HTMLButtonElement | null = null;
    if (!hasWords) {
      splitBtn = h(
        'button',
        { class: 'cl-mini-btn cl-word-split', type: 'button', title: '自动把这一行拆成词，并在本行时间窗内均分每个词的时间', 'aria-label': '把这一行拆成词' },
        icon('sparkle', 11),
        h('span', { text: '拆词' }),
      ) as HTMLButtonElement;
      splitBtn.addEventListener('click', (event) => {
        event.stopPropagation();
        splitRowWords(row);
      });
    }

    timeInput.addEventListener('input', () => {
      const parsed = parseCustomTime(timeInput.value);
      if (parsed === null) {
        timeInput.classList.toggle('is-invalid', timeInput.value.trim().length > 0);
        return;
      }
      timeInput.classList.remove('is-invalid');
      if (hasWords) {
        // 有逐词时间的行：只有键入完整时间（如 00:19.5 / 1:02.35）才即时平移整行；还打到一半的（0、00:1）先等补全
        const compact = timeInput.value.trim().replace(/：/g, ':').replace(/．/g, '.');
        if (!LIVE_TIME_RE.test(compact)) return;
      }
      applyRowTime(row, parsed, undefined, `line-time:${row.key}`, '修改行时间');
    });
    timeInput.addEventListener('change', () => {
      const parsed = parseCustomTime(timeInput.value);
      timeInput.classList.remove('is-invalid');
      if (parsed === null) {
        timeInput.value = formatCustomTime(row.timeMs);
        return;
      }
      applyRowTime(row, parsed, undefined, `line-time:${row.key}`, '修改行时间');
      timeInput.value = formatCustomTime(row.timeMs);
    });
    timeInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        timeInput.blur();
      } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
        event.preventDefault();
        const step = (event.key === 'ArrowUp' ? 100 : -100) * (event.shiftKey ? 10 : 1);
        commitTime(row.timeMs + step, `line-time:${row.key}`, '修改行时间');
      }
    });
    lyricInput.addEventListener('input', () => {
      if (row.words.length > 0) {
        reconcileWordsOnTextEdit(row, lyricInput.value);
        return;
      }
      row.text = lyricInput.value;
      rowTouched(row);
      noteEdit('修改歌词文本', `line-text:${row.key}`);
    });
    lyricInput.addEventListener('change', () => {
      if (row.words.length > 0 && lyricInput.value !== row.text) lyricInput.value = row.text;
    });
    lyricInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && !event.isComposing && !event.shiftKey && !event.ctrlKey && !event.altKey) {
        event.preventDefault();
        insertRowAfter(row, true);
      }
    });
    transInput.addEventListener('input', () => {
      row.translation = transInput.value;
      rowTouched(row);
      noteEdit('修改翻译', `line-trans:${row.key}`);
    });
    transInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && !event.isComposing) {
        event.preventDefault();
        transInput.blur();
      }
    });

    /* 逐词词块行：每个词 = 可编辑的词文本 + 可编辑的开始时间 */
    let wordsRow: HTMLElement | null = null;
    if (hasWords) {
      const chips = h('div', { class: 'cl-words' });
      renderWordChips(row, chips, index);
      wordChipsEls.set(row.key, chips);
      const evenBtn = h('button', { class: 'cl-mini-btn', type: 'button', title: '保留词文本，在本行时间窗内重新均分逐词时间', text: '均分' }) as HTMLButtonElement;
      evenBtn.addEventListener('click', (event) => {
        event.stopPropagation();
        evenRowWords(row);
      });
      const clearWordsBtn = h('button', { class: 'cl-mini-btn is-del', type: 'button', title: '清除逐词时间，只保留整行歌词（之后可以整行编辑或重新拆词）', text: '清除逐词' }) as HTMLButtonElement;
      clearWordsBtn.addEventListener('click', (event) => {
        event.stopPropagation();
        clearRowWords(row);
      });
      wordsRow = h('div', { class: 'cl-words-row' }, h('span', { class: 'cl-words-label', text: '逐词' }), chips, h('div', { class: 'cl-words-tools' }, evenBtn, clearWordsBtn));
    }

    const el = h(
      'div',
      { class: 'cl-row', 'data-key': String(row.key), role: 'listitem' },
      h(
        'div',
        { class: 'cl-row-meta' },
        h('span', { class: 'cl-row-no', text: String(index + 1).padStart(2, '0') }),
        timeInput,
        makeNudge(-100, '−0.1', '提前 0.1 秒（有逐词时间时，整行的词一起平移）'),
        makeNudge(100, '+0.1', '延后 0.1 秒（有逐词时间时，整行的词一起平移）'),
        stampBtn,
        splitBtn,
        h('span', { class: 'cl-spacer' }),
        upBtn,
        downBtn,
        insertBtn,
        delBtn,
      ),
      h('div', { class: 'cl-fields' }, lyricInput, transInput),
      wordsRow,
    );
    rowInputs.set(row.key, { time: timeInput, lyric: lyricInput });
    el.addEventListener('pointerdown', () => selectRow(row.key, false));
    return el;
  }

  function buildEmpty(): HTMLElement {
    const actions = h(
      'div',
      { class: 'cl-empty-actions' },
      makeBtn('导入歌词文件', 'folder', 'is-primary', '从 LRC / SRT / TXT 文件导入歌词', () => fileInput.click()),
      makeBtn('粘贴歌词', 'comment', '', '把复制来的歌词文本粘贴进来解析', openPaste),
      makeBtn('载入当前歌词', 'refresh', '', '把这首歌当前显示的歌词载入编辑器', requestLoadCurrent),
      makeBtn('新建一行', 'plus', '', '从空白开始新建一行歌词', () => {
        addRow();
      }),
    );
    if (savedExists) {
      actions.append(makeBtn('删除已保存的自定义歌词', 'trash', 'is-danger-ghost', '删除已保存的自定义歌词并恢复自动获取', executeClear));
    }
    return h(
      'div',
      { class: 'cl-empty' },
      h('div', { class: 'cl-empty-icon' }, icon('lyrics', 26)),
      h('div', { class: 'cl-empty-title', text: savedExists ? '编辑器里还没有歌词行' : '还没有自定义歌词' }),
      h('div', {
        class: 'cl-empty-desc',
        text: savedExists
          ? '之前保存的歌词仍然保留。导入或新建歌词行后会替换它；也可以直接删除已保存的自定义歌词，恢复自动获取。'
          : '导入 LRC / SRT / TXT 文件，或粘贴歌词文本；可以逐行打点、逐词微调时间，做一份带逐词时间的歌词。',
      }),
      actions,
    );
  }

  function renderRows(): void {
    const scrollTop = listEl.scrollTop;
    rowEls.clear();
    rowInputs.clear();
    wordInputs.clear();
    wordChipsEls.clear();
    listEl.textContent = '';
    invalidateOrder();
    if (rows.length === 0) {
      selectedKey = null;
      selectedWord = null;
      listEl.classList.add('is-empty');
      listEl.append(buildEmpty());
      paneFoot.hidden = true;
    } else {
      listEl.classList.remove('is-empty');
      rows.forEach((row, index) => {
        const el = buildRow(row, index);
        rowEls.set(row.key, el);
        listEl.append(el);
      });
      paneFoot.hidden = false;
    }
    if (selectedKey !== null && !rows.some((row) => row.key === selectedKey)) selectedKey = null;
    if (selectedWord) {
      const stillThere = rows.some((row) => row.key === selectedWord?.rowKey && row.words.some((word) => word.key === selectedWord?.wordKey));
      if (!stillThere) selectedWord = null;
    }
    refreshTimeline();
    refreshSelection();
    refreshBanner();
    updateNowTexts();
    lastNowKey = undefined;
    updateWordCard();
    refreshStatus();
    if (rows.length > 0) listEl.scrollTop = scrollTop;
  }

  /* ------------------------------ 循环与生命周期 ------------------------------ */

  function loop(): void {
    rafId = 0;
    if (destroyed || !visible) return;
    refreshPlayback();
    rafId = window.requestAnimationFrame(loop);
  }

  function startLoop(): void {
    if (destroyed || !visible || rafId) return;
    refreshPlayback();
    rafId = window.requestAnimationFrame(loop);
  }

  function setVisible(next: boolean): void {
    if (destroyed) return;
    if (next === visible) {
      if (next) startLoop();
      return;
    }
    visible = next;
    if (!next) {
      flushDraft();
      if (rafId) {
        window.cancelAnimationFrame(rafId);
        rafId = 0;
      }
    } else {
      refresh();
      startLoop();
    }
  }

  function refresh(): void {
    if (destroyed) return;
    active = options.readActive();
    invalidateOrder();
    totalSpan = computeSpan();
    refreshTimeline();
    updateNowTexts();
    lastNowKey = undefined;
    lastPlaying = null;
    lastSameTrack = null;
    refreshStatus();
  }

  function destroy(): void {
    if (destroyed) return;
    flushDraft(true);
    destroyed = true;
    if (rafId) {
      window.cancelAnimationFrame(rafId);
      rafId = 0;
    }
    if (autoTimer) {
      window.clearTimeout(autoTimer);
      autoTimer = 0;
    }
    if (clearTimer) {
      window.clearTimeout(clearTimer);
      clearTimer = 0;
    }
    element.removeEventListener('dragover', onDragOver);
    element.removeEventListener('dragleave', onDragLeave);
    element.removeEventListener('drop', onDrop);
    tlStage.removeEventListener('wheel', onWheel);
  }

  /* ------------------------------ 逐词卡片与时间轴事件 ------------------------------ */

  wcText.addEventListener('input', () => {
    const info = selectedWordInfo();
    if (!info) return;
    info.word.text = wcText.value;
    applyWordTextChange(info.row, info.word, wcText, `word-text:${info.word.key}`);
  });
  wcText.addEventListener('change', () => {
    const info = selectedWordInfo();
    if (!info) return;
    const cleaned = cleanLine(info.word.text);
    if (!cleaned) {
      removeWord(info.row, info.word, `word-text:${info.word.key}`);
      return;
    }
    info.word.text = cleaned;
    wcText.value = cleaned;
    applyWordTextChange(info.row, info.word, wcText, `word-text:${info.word.key}`);
  });
  wcText.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.isComposing) {
      event.preventDefault();
      wcText.blur();
    }
  });

  wcTime.addEventListener('input', () => {
    const info = selectedWordInfo();
    if (!info) return;
    const parsed = parseCustomTime(wcTime.value);
    if (parsed === null) {
      wcTime.classList.toggle('is-invalid', wcTime.value.trim().length > 0);
      return;
    }
    wcTime.classList.remove('is-invalid');
    applyWordTime(info.row, info.word, parsed, `word-time:${info.word.key}`, '修改词时间');
  });
  wcTime.addEventListener('change', () => {
    const info = selectedWordInfo();
    wcTime.classList.remove('is-invalid');
    if (!info) return;
    const parsed = parseCustomTime(wcTime.value);
    if (parsed !== null) applyWordTime(info.row, info.word, parsed, `word-time:${info.word.key}`, '修改词时间');
    wcTime.value = formatCustomTime(info.word.timeMs);
  });
  wcTime.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      wcTime.blur();
    } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      event.preventDefault();
      const info = selectedWordInfo();
      if (!info) return;
      const step = (event.key === 'ArrowUp' ? 10 : -10) * (event.shiftKey ? 10 : 1);
      applyWordTime(info.row, info.word, info.word.timeMs + step, `word-time:${info.word.key}`, '修改词时间');
      wcTime.classList.remove('is-invalid');
      wcTime.value = formatCustomTime(info.word.timeMs);
    }
  });

  wcMinus.addEventListener('click', () => {
    const info = selectedWordInfo();
    if (info) applyWordTime(info.row, info.word, info.word.timeMs - 50, `word-nudge:${info.word.key}:-50`, '微调词时间');
  });
  wcPlus.addEventListener('click', () => {
    const info = selectedWordInfo();
    if (info) applyWordTime(info.row, info.word, info.word.timeMs + 50, `word-nudge:${info.word.key}:50`, '微调词时间');
  });
  wcStamp.addEventListener('click', () => {
    const info = selectedWordInfo();
    if (!info) return;
    if (!sameTrackNow()) {
      toast('播放器当前不是这首歌，无法打点', 'error');
      return;
    }
    const target = Math.max(0, Math.round(playerState().positionMs / 10) * 10);
    const exact = applyWordTime(info.row, info.word, target, null, '词打点');
    if (!exact) toast(`已按相邻词或下一行边界截断为 ${formatCustomTime(info.word.timeMs)}`, 'info');
  });
  wcPrev.addEventListener('click', () => stepSelectedWord(-1));
  wcNext.addEventListener('click', () => stepSelectedWord(1));

  zoomInBtn.addEventListener('click', () => zoomAtRatio(0.5, 1.6));
  zoomOutBtn.addEventListener('click', () => zoomAtRatio(0.5, 1 / 1.6));
  fitBtn.addEventListener('click', fitTimeline);
  locateBtn.addEventListener('click', locatePlayhead);

  /* 时间轴：在轨道空白处按下并拖动 → 定位 / 拖动播放位置 */
  let scrub: { pointerId: number; rect: DOMRect } | null = null;
  function seekFromClientX(clientX: number, rect: DOMRect): void {
    if (rect.width <= 0) return;
    const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
    const time = Math.min(totalSpan, Math.max(0, Math.round((viewStart + ratio * viewSpan) / 10) * 10));
    seek(time);
    lastNowKey = undefined;
    lastPlaying = null;
    updateHead();
  }
  tlStage.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    const target = event.target as HTMLElement | null;
    if (target && target.closest('.cl-tl-line, .cl-tl-word, .cl-tl-ruler')) return;
    event.preventDefault();
    if (!sameTrackNow()) {
      toast('播放器当前不是这首歌，无法跳转播放位置', 'error');
      return;
    }
    const rect = tlStage.getBoundingClientRect();
    if (rect.width <= 0) return;
    scrub = { pointerId: event.pointerId, rect };
    try {
      tlStage.setPointerCapture(event.pointerId);
    } catch {
      /* 同上 */
    }
    seekFromClientX(event.clientX, rect);
  });
  tlStage.addEventListener('pointermove', (event) => {
    if (!scrub || event.pointerId !== scrub.pointerId) return;
    seekFromClientX(event.clientX, scrub.rect);
  });
  const finishScrub = (event: PointerEvent): void => {
    if (!scrub || event.pointerId !== scrub.pointerId) return;
    scrub = null;
    try {
      tlStage.releasePointerCapture(event.pointerId);
    } catch {
      /* 同上 */
    }
  };
  tlStage.addEventListener('pointerup', finishScrub);
  tlStage.addEventListener('pointercancel', finishScrub);

  /* 刻度尺：拖动平移，双击恢复全曲 */
  let panDrag: { pointerId: number; startX: number; startView: number; width: number } | null = null;
  tlRuler.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    if (viewSpan >= totalSpan - 0.5) return;
    const rect = tlStage.getBoundingClientRect();
    if (rect.width <= 0) return;
    panDrag = { pointerId: event.pointerId, startX: event.clientX, startView: viewStart, width: rect.width };
    tlRuler.classList.add('is-dragging');
    try {
      tlRuler.setPointerCapture(event.pointerId);
    } catch {
      /* 同上 */
    }
  });
  tlRuler.addEventListener('pointermove', (event) => {
    if (!panDrag || event.pointerId !== panDrag.pointerId) return;
    const dx = event.clientX - panDrag.startX;
    const next = Math.min(totalSpan - viewSpan, Math.max(0, panDrag.startView - (dx * viewSpan) / panDrag.width));
    if (Math.abs(next - viewStart) < 0.5) return;
    viewStart = next;
    refreshTimeline();
  });
  const finishPan = (event: PointerEvent): void => {
    if (!panDrag || event.pointerId !== panDrag.pointerId) return;
    panDrag = null;
    tlRuler.classList.remove('is-dragging');
    try {
      tlRuler.releasePointerCapture(event.pointerId);
    } catch {
      /* 同上 */
    }
  };
  tlRuler.addEventListener('pointerup', finishPan);
  tlRuler.addEventListener('pointercancel', finishPan);
  tlRuler.addEventListener('dblclick', () => fitTimeline());

  /* 滚轮：缩放（以鼠标位置为锚点）；Shift+滚轮或横向滚动：平移 */
  const onWheel = (event: WheelEvent): void => {
    event.preventDefault();
    const rect = tlStage.getBoundingClientRect();
    if (rect.width <= 0) return;
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? rect.width : 1;
    const dx = event.deltaX * unit;
    const dy = event.deltaY * unit;
    if (event.shiftKey || Math.abs(dx) > Math.abs(dy)) {
      const delta = event.shiftKey ? (Math.abs(dy) >= Math.abs(dx) ? dy : dx) : dx;
      panByPixels(delta, rect.width);
      return;
    }
    const ratio = (event.clientX - rect.left) / rect.width;
    const factor = Math.exp(-Math.max(-240, Math.min(240, dy)) * 0.0015);
    zoomAtRatio(ratio, factor);
  };
  tlStage.addEventListener('wheel', onWheel, { passive: false });

  /* 全曲概览：点击或拖动窗口平移时间轴 */
  let miniDrag: { pointerId: number; rect: DOMRect; offsetMs: number } | null = null;
  const panMiniTo = (clientX: number, rect: DOMRect, offsetMs: number): void => {
    if (rect.width <= 0) return;
    const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
    const time = ratio * totalSpan;
    const next = Math.min(totalSpan - viewSpan, Math.max(0, time - offsetMs));
    if (Math.abs(next - viewStart) < 0.5) return;
    viewStart = next;
    refreshTimeline();
  };
  miniEl.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    if (viewSpan >= totalSpan - 0.5) return;
    const rect = miniEl.getBoundingClientRect();
    if (rect.width <= 0) return;
    const ratio = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width));
    const time = ratio * totalSpan;
    let offsetMs = time - viewStart;
    if (offsetMs < 0 || offsetMs > viewSpan) offsetMs = viewSpan / 2;
    miniDrag = { pointerId: event.pointerId, rect, offsetMs };
    miniEl.classList.add('is-dragging');
    try {
      miniEl.setPointerCapture(event.pointerId);
    } catch {
      /* 同上 */
    }
    panMiniTo(event.clientX, rect, offsetMs);
  });
  miniEl.addEventListener('pointermove', (event) => {
    if (!miniDrag || event.pointerId !== miniDrag.pointerId) return;
    panMiniTo(event.clientX, miniDrag.rect, miniDrag.offsetMs);
  });
  const finishMini = (event: PointerEvent): void => {
    if (!miniDrag || event.pointerId !== miniDrag.pointerId) return;
    miniDrag = null;
    miniEl.classList.remove('is-dragging');
    try {
      miniEl.releasePointerCapture(event.pointerId);
    } catch {
      /* 同上 */
    }
  };
  miniEl.addEventListener('pointerup', finishMini);
  miniEl.addEventListener('pointercancel', finishMini);

  /* ------------------------------ 其它事件绑定 ------------------------------ */

  fileInput.addEventListener('change', () => {
    const file = fileInput.files?.[0];
    fileInput.value = '';
    if (file) void importFile(file);
  });

  const onDragOver = (event: DragEvent): void => {
    if (!event.dataTransfer || !Array.from(event.dataTransfer.types).includes('Files')) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
    element.classList.add('is-dragover');
  };
  const onDragLeave = (event: DragEvent): void => {
    const related = event.relatedTarget as Node | null;
    if (related && element.contains(related)) return;
    element.classList.remove('is-dragover');
  };
  const onDrop = (event: DragEvent): void => {
    const file = event.dataTransfer?.files?.[0];
    if (!file) return;
    event.preventDefault();
    element.classList.remove('is-dragover');
    void importFile(file);
  };
    element.addEventListener('dragover', onDragOver);
    element.addEventListener('dragleave', onDragLeave);
    element.addEventListener('drop', onDrop);
    window.removeEventListener('keydown', onWindowKeyDown, true);

    /* ------------------------------ 初始化 ------------------------------ */

    renderRows();
    resetHistory();
    window.addEventListener('keydown', onWindowKeyDown, true);
    startLoop();

  return {
    element,
    hasContent: () => collectNormalized().length > 0,
    saveAndApply,
    flush: () => flushDraft(true),
    setVisible,
    refresh,
    destroy,
  };
}
