import type { LyricDoc, LyricLine } from './lyrics';
import type { OnlineTrack } from '../online/types';
import { cycleMode, moveQueueItem, next, onPlayer, playAtHard, playerState, prev, removeQueueItem, seek, setVolume, toggle, toggleLiked } from './player';
import { coverColorsOf } from './coverColors';
import { onOnlineChange, onlineReady, qualityForSource, streamUrl, type StreamInfo } from '../online/client';
import { probeStreamSpec, type StreamSpec } from '../online/streamSpec';
import { probeLiveBitrate } from '../online/streamBitrate';
import { onlineArtwork } from '../online/artwork';
import { amSettings, type AmSettings } from './amSettings';
import { isLyricEffectTransparent, onLyricEffectTransparency } from './lyricTransparency';
import { applyLyricFontScope, lyricDominantLang } from './lyricFont';
import { audioSpectrum, playbackAnalyser } from '../core/audioTap';
import { getSettings } from '../core/settings';

interface CharView {
  b: HTMLSpanElement;
  /** 词内第几个非空白字符，用于长音强调的错峰。 */
  index: number;
  /** 相对词中心的偏移，长音时向两侧张开。 */
  offset: number;
  /** 同一词内逐字错峰。 */
  delay: number;
  pulse: number;
  glow: number;
}

interface WordView {
  b: HTMLSpanElement;
  d: HTMLSpanElement;
  start: number;
  end: number;
  dur: number;
  long: boolean;
  chars: CharView[];
  attack: number;
  release: number;
  glowAmount: number;
  motionAmount: number;
  scaleAmount: number;
  kf: number;
  lift: number;
  hot: boolean;
}

interface QueueRowView {
  row: HTMLDivElement;
  cover: HTMLImageElement;
  name: HTMLDivElement;
  artist: HTMLDivElement;
  dur: HTMLDivElement;
}

interface LineView {
  root: HTMLDivElement;
  scale: HTMLDivElement;
  text: HTMLDivElement;
  trans: HTMLDivElement | null;
  words: WordView[];
  startMs: number;
  top: number;
  height: number;
  line: LyricLine;
  plain: string;
  built: boolean;
  /** 副句容器（和声行），没有副句时是 null。 */
  sub: HTMLDivElement | null;
  /** 副句的逐字视图，和主句分开推进。 */
  subWords: WordView[];
  subBuilt: boolean;
  /** 上一帧写进 style 的 --o / --am-blur：值没变就不重复写（远端的行会被 clamp 成同一个值）。 */
  paintedOpacity: number;
  paintedBlur: number;
}

/** 用户手动滚轮后暂停自动跟随的时间。 */
/** 滚动缓动时间常数：越小越跟手。 */
/** 抬升幅度（em）。 */
/** 长音阈值与最短抬升时长。 */
const LONG_TONE_MS = 800;
/** 行与行的距离淡出：0.24 * 0.78^((距离-1) + 过去额外一级)。 */
const lineOpacity = (distance: number, past: boolean): number =>
  (past ? 0 : Math.max(0.06, 0.30 * 0.87 ** Math.max(0, distance - 1)));

const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value));


/*
 * 封面统一走 onlineArtwork()：它会把握手期存的 /api/cover 重新绑到当前回环端口+token，
 * 并在没有真封面时生成同风格的文字封面。以前这里用 raw track.cover + 猜 origin，
 * 旧端口/旧 token 的地址直接 404，AM 就只剩占位音符。
 */

const clamp01 = (value: number): number => Math.min(1, Math.max(0, value));

/** 0~1 的平滑过渡（两端导数为 0）。 */
const smoothstep = (value: number): number => {
  const t = clamp01(value);
  return t * t * (3 - 2 * t);
};

/** 三次贝塞尔求值（牛顿迭代反解 x）。 */
function cubicBezier(value: number, x1: number, y1: number, x2: number, y2: number): number {
  const x = clamp01(value);
  let parameter = x;
  for (let iteration = 0; iteration < 5; iteration += 1) {
    const inverse = 1 - parameter;
    const sampled = 3 * inverse * inverse * parameter * x1
      + 3 * inverse * parameter * parameter * x2
      + parameter * parameter * parameter;
    const derivative = 3 * inverse * inverse * x1
      + 6 * inverse * parameter * (x2 - x1)
      + 3 * parameter * parameter * (1 - x2);
    if (Math.abs(derivative) < 0.0001) break;
    parameter = clamp01(parameter - (sampled - x) / derivative);
  }
  const inverse = 1 - parameter;
  return 3 * inverse * inverse * parameter * y1
    + 3 * inverse * parameter * parameter * y2
    + parameter * parameter * parameter;
}

/** 时长越长强调越强：比值 >1 用开方，<1 用立方。 */
function durationEmphasis(durationMs: number, divisorMs: number): number {
  const ratio = durationMs / divisorMs;
  return ratio > 1 ? Math.sqrt(ratio) : ratio ** 3;
}

function formatTime(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

/** 用原句还原词间距：词文本在原句里定位，词后若跟着空白就带上一个空格。 */
function splitWordText(source: string, words: LyricLine['words']): string[] {
  const out: string[] = [];
  let cursor = 0;
  for (const word of words) {
    const at = source.indexOf(word.text, cursor);
    if (!word.text || at < 0) {
      out.push((word.spaceBefore ? ' ' : '') + word.text);
      continue;
    }
    cursor = at + word.text.length;
    const gap = /^[ \t]+/.exec(source.slice(cursor));
    if (gap) {
      cursor += gap[0].length;
      out.push(`${word.text} `);
    } else {
      out.push(word.text);
    }
  }
  return out;
}

const HEART_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20.3 4.9 13.4A4.6 4.6 0 0 1 12 7.2a4.6 4.6 0 0 1 7.1 6.2Z" fill="none" stroke="currentColor" stroke-width="1.95" stroke-linejoin="round"/></svg>';
const MORE_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="6" cy="12" r="1.6" fill="currentColor"/><circle cx="12" cy="12" r="1.6" fill="currentColor"/><circle cx="18" cy="12" r="1.6" fill="currentColor"/></svg>';
const REPEAT_ONE_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M17 2l4 4-4 4M7 22l-4-4 4-4M21 6H9a5 5 0 0 0-5 5v1M3 18h12a5 5 0 0 0 5-5v-1" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/><text x="11.4" y="15.4" font-size="7.4" font-weight="700" fill="currentColor" text-anchor="middle">1</text></svg>';
const SHUFFLE_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M16 4h4v4M20 4l-6.4 6.4M16 20h4v-4M20 20l-6.4-6.4M4 4l5 5M4 20l5-5" fill="none" stroke="currentColor" stroke-width="1.95" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const QUEUE_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h11M4 12h11M4 17h8" fill="none" stroke="currentColor" stroke-width="1.95" stroke-linecap="round"/><path d="M17.5 12.2v6.2l5-3.1z" fill="currentColor"/></svg>';
const REPEAT_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 7h9.5a3.5 3.5 0 0 1 3.5 3.5V12M18 17H8.5A3.5 3.5 0 0 1 5 13.5V12" fill="none" stroke="currentColor" stroke-width="1.95" stroke-linecap="round"/><path d="M6.6 9.4 4.4 7.2l2.2-2.2M17.4 14.6l2.2 2.2-2.2 2.2" fill="none" stroke="currentColor" stroke-width="1.95" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const PREV_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M18 6v12L9 12zM7 6v12" fill="currentColor" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/></svg>';
const NEXT_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6v12l9-6zM17 6v12" fill="currentColor" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/></svg>';
const PLAY_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 5.2v13.6L19 12z" fill="currentColor"/></svg>';
const PAUSE_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="6.4" y="5" width="4" height="14" rx="1" fill="currentColor"/><rect x="13.6" y="5" width="4" height="14" rx="1" fill="currentColor"/></svg>';
const VOL_LOW_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 9H5.5v6H9l4 3.4V5.6z" fill="currentColor"/></svg>';
const VOL_HIGH_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 9H5.5v6H9l4 3.4V5.6z" fill="currentColor"/><path d="M16 9.2a4 4 0 0 1 0 5.6M18.6 6.6a7.6 7.6 0 0 1 0 10.8" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round"/></svg>';

export class AmStage {
  readonly root: HTMLDivElement;
  private bgLayers: [HTMLImageElement, HTMLImageElement];
  private bgFront = 0;
  private bgBakeCache = new Map<string, string>();
  private bgPalette: [string, string, string] = ['#7d8798', '#8d7f86', '#4a5361'];
  private coverLayers: [HTMLImageElement, HTMLImageElement];
  private coverFront = 0;
  private titleEl: HTMLDivElement;
  private artistEl: HTMLDivElement;
  private wordBtn: HTMLButtonElement;
  private likeBtn: HTMLButtonElement;
  private moreBtn: HTMLButtonElement;

  private queueBtn: HTMLButtonElement;
  private playBtn: HTMLButtonElement;
  private repeatBtn: HTMLButtonElement;
  private volBar!: HTMLDivElement;
  private offPlayer: (() => void) | null = null;
  private offOnline: (() => void) | null = null;
  private progressEl: HTMLDivElement;
  private fillEl: HTMLDivElement;
  private knobEl: HTMLDivElement;
  private curEl: HTMLSpanElement;
  private remEl: HTMLSpanElement;
  private durationMs = 0;
  private seeking = false;
  private holdUntil = 0;
  private progressGlideTimer = 0;
  private volumeGlideTimer = 0;
  private badgeEl!: HTMLDivElement;
  private smartActive = false;
  private lastBadgeSmart = false;
  private lastBadgeKey = '';
  /** 通用老虎机：逐字建格、右侧对齐，只滚真正变化的那几位。 */
  private rollString(el: HTMLElement, text: string, up: boolean, step = 38): void {
    // 首次接管时清掉占位文本，否则原文会和逐字格子叠在一起显示成两倍
    if (!el.firstElementChild) el.textContent = '';
    const chars = Array.from(text);
    // 长度变化时只增删最左边一格，后面的数字保持原位不动
    while (el.children.length > chars.length) el.removeChild(el.firstElementChild as Node);
    while (el.children.length < chars.length) {
      const cell = document.createElement('span');
      cell.className = 'roll-char';
      el.insertBefore(cell, el.firstElementChild);
    }
    let changed = 0;
    chars.forEach((ch, index) => {
      const cell = el.children[index] as HTMLElement;
      if (cell.dataset.ch === ch) return;
      cell.dataset.ch = ch;
      cell.dataset.kind = /\d/.test(ch) ? 'digit' : ch === '-' ? 'minus' : 'sym';
      const old = cell.lastElementChild as HTMLElement | null;
      const next = document.createElement('span');
      next.textContent = ch;
      cell.append(next);
      while (cell.children.length > 2) cell.firstElementChild?.remove();
      if (!old) return;
      const delay = changed * step;
      changed += 1;
      const out = old.animate(
        [
          { transform: 'translateY(0)', opacity: 1 },
          { transform: `translateY(${up ? '-105%' : '105%'})`, opacity: 0.1 },
        ],
        { duration: 190, delay, easing: 'cubic-bezier(.25,.75,.15,1)' },
      );
      out.onfinish = () => old.remove();
      window.setTimeout(() => {
        if (old.isConnected && old.parentElement === cell) old.remove();
      }, 230 + delay);
      next.animate(
        [
          { transform: `translateY(${up ? '105%' : '-105%'})`, opacity: 0.1 },
          { transform: 'translateY(0)', opacity: 1 },
        ],
        { duration: 190, delay, easing: 'cubic-bezier(.25,.75,.15,1)' },
      );
    });
  }

  /** 进度时间：每秒滚一次，字符逐个错开。 */
  private setClock(el: HTMLSpanElement, text: string): void {
    if (el.dataset.text === text) return;
    const previousText = el.dataset.text ?? '';
    el.dataset.text = text;
    const seconds = (value: string) => {
      const m = /(\d+):(\d{2})/.exec(value);
      return m ? Number(m[1]) * 60 + Number(m[2]) : 0;
    };
    this.rollString(el, text, seconds(text) >= seconds(previousText), 42);
  }

  /** 码率数字改成渐变切换：旧值淡出、换字、新值淡入。 */
  private rollKbps(value: string): void {
    const el = this.badgeKbpsRollEl;
    if (this.badgeKbps === value) return;
    this.badgeKbps = value;
    const token = ++this.kbpsFadeToken;
    const fadeOut = el.animate([{ opacity: 1 }, { opacity: 0 }], {
      duration: 140,
      easing: 'ease-in',
    });
    fadeOut.onfinish = () => {
      if (token !== this.kbpsFadeToken) return;
      el.textContent = value;
      el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 240, easing: 'ease-out' });
    };
    window.setTimeout(() => {
      if (token !== this.kbpsFadeToken) return;
      if (el.textContent !== value) el.textContent = value;
      el.style.opacity = '1';
    }, 420);
  }

  private currentTrack: OnlineTrack | null = null;
  private streamInfo: StreamInfo | null = null;
  private badgeTextEl!: HTMLSpanElement;
  private badgeSpecEl!: HTMLSpanElement;
  private badgeSpecTextEl!: HTMLSpanElement;
  private badgeKbpsBoxEl!: HTMLSpanElement;
  private badgeKbpsRollEl!: HTMLSpanElement;
  private badgeText = '';
  private badgeSpec = '';
  private badgeSpecPrefix = '';
  private badgeKbps = '';
  private badgeSwapToken = 0;
  private badgeDirty = true;
  private specCache = new Map<string, StreamSpec | null>();
  private specPending = new Set<string>();
  /** 当前播放位置附近的瞬时码率（bps），按 specKey 记忆 */
  private liveBps = 0;
  private liveKey = '';
  private liveAt = 0;
  private kbpsFadeToken = 0;
  private liveBusy = false;
  private lastSecond = -1;
  private clip: HTMLDivElement;
  private track: HTMLDivElement;
  private topSpacer: HTMLDivElement;
  private bottomSpacer: HTMLDivElement;
  private emptyEl: HTMLDivElement;
  private lead: HTMLDivElement;
  private leadDots: HTMLSpanElement[] = [];
  /** 句前三个白点的状态缓存：这些值一首歌里只变几次，不值得每帧重写一遍。 */
  private leadLit = -1;
  private leadOn: boolean | null = null;
  private lines: LineView[] = [];
  private rowsPainted = false;
  private docKey = '';
  private docRef: LyricDoc | null = null;
  private builtDuetMode: 'auto' | 'always' | 'off' = 'auto';
  private trackKey = '';
  private active = -1;
  private offsetMs = 0;
  private painted = false;
  private disposed = false;

  /** 逐帧推进的播放头，update() 只负责校正，不再直接驱动画面。 */
  private playhead = 0;
  private sampleMs = Number.NaN;
  private sampleAt = 0;
  private playing = false;
  private playbackRate = 1;
  private clock = 0;
  private queueList!: HTMLDivElement;
  private upnextEl: HTMLElement | null = null;
  private queueDragFrom = -1;
  private queueCount!: HTMLDivElement;
  private queueOn = false;
  /** 行按「曲目身份 + 同名序号」复用：播放器每次 tick 都广播，只有队列真变了才动 DOM。 */
  private queueRows = new Map<string, QueueRowView>();
  /** 上一次装填的队列快照，用来判断成员/顺序是否变化（元素引用即可比较）。 */
  private queueRef: OnlineTrack[] = [];
  /** 已上过高亮的曲目下标，避免每个 tick 把整列 class 再刷一遍。 */
  private queueActiveIndex = -1;
  private raf = 0;
  /** 因为「窗口不可见」停过循环：等窗口回来由 onWindowVisible 续上。 */
  private hiddenPause = false;

  /** 歌词列滚动位置：y 是当前值，目标由当前行算出来。 */
  private manualTarget = 0;
  private manualShown = 0;
  private manualUntil = 0;
  private manualFlag = false;
  /** 手动滚动期间被暂缓的自动行位移；松手/停稳后再一次性接上。 */
  private pendingShift = -1;
  private duetSide = new Map<string, 'left' | 'right'>();
  private leadRow!: HTMLDivElement;
  private leadClosing = 0;
  private lastTrack = '';
  private dragging = false;
  private dragFrom = 0;
  private dragBase = 0;
  private dragMoved = 0;
  private lastFrameAt = 0;
  private settings: AmSettings = amSettings();
  private glowEl!: HTMLDivElement;
  private glowValue = 0;
  /** 上一次真正写进 --am-audio-glow 的量化值；用来跳过没有任何变化的重复写入。 */
  private glowWritten = -1;
  /** 上一次写 --am-audio-glow 的时刻：全屏柔光层限到 30Hz。 */
  /** am-empty 的 is-on 状态缓存：避免每帧重复写 class。 */
  private emptyOn = false;
  /** 播放键图标的上一态（true=暂停图标/正在播）；只在翻转时重建 SVG。 */
  private lastIconPlaying: boolean | null = null;
  /** 上一次写进 --vol-width 的值。 */
  private lastVolWidth = '';
  private bassPrev = 0;
  private lastGlowAt = 0;
  private glowWrittenAt = 0;
  private lastPulseAt = 0;
  /** 桌面背景歌词窗口没有 analyser，由主窗口转发低频段。 */
  private externalBands: number[] | null = null;

  private resizeObserver: ResizeObserver | null = null;
  // 每帧 follow() 都要算可视高度；clientHeight 读数会强制布局，
  // 而同一帧前面刚写过进度条宽度。这里用 ResizeObserver 缓存。
  private clipHeight = 560;
  private lastProgressPct = '';
  private readonly offTransparency: () => void;

  constructor() {
    const root = document.createElement('div');
    root.className = 'am-stage';
    root.setAttribute('aria-hidden', 'true');

    // ---- 背景：封面虚化 + 主色 mesh ----
    const bg = document.createElement('div');
    bg.className = 'am-bg';
    this.bgLayers = [this.createImage('am-bg-art'), this.createImage('am-bg-art')];
    this.bgLayers.forEach((layer) => bg.append(layer));
    const wash = document.createElement('div');
    wash.className = 'am-wash';
    const veil = document.createElement('div');
    veil.className = 'am-veil';
    bg.append(wash, veil);
    const glow = document.createElement('div');
    glow.className = 'am-glow';
    this.glowEl = glow;
    bg.append(glow);

    // ---- 左列：封面 + 曲目信息 ----
    const body = document.createElement('div');
    body.className = 'am-body';
    const aside = document.createElement('aside');
    aside.className = 'am-aside';
    const group = document.createElement('div');
    group.className = 'am-group';
    const coverSlot = document.createElement('div');
    coverSlot.className = 'am-cover-slot';
    this.coverLayers = [this.createImage('am-cover'), this.createImage('am-cover')];
    this.coverLayers.forEach((layer) => coverSlot.append(layer));
    const side = document.createElement('div');
    side.className = 'am-side';

    // 标题 + 收藏 / 更多
    const head = document.createElement('div');
    head.className = 'am-head';
    this.titleEl = document.createElement('div');
    this.titleEl.className = 'am-title';
    const headActions = document.createElement('div');
    headActions.className = 'am-head-actions';
    // 「词」：右侧歌词显隐。关掉后左列封面与曲目信息在整个舞台上居中。
    this.wordBtn = document.createElement('button');
    this.wordBtn.type = 'button';
    this.wordBtn.className = 'am-round am-word-btn';
    this.wordBtn.textContent = '词';
    this.wordBtn.addEventListener('click', () => {
      this.setLyricsVisible(this.root.classList.contains('is-no-lyrics'));
    });
    this.likeBtn = document.createElement('button');
    this.likeBtn.type = 'button';
    this.likeBtn.className = 'am-round';
    this.likeBtn.title = '收藏';
    this.likeBtn.innerHTML = HEART_SVG;
    const likeFire = (): void => {
      void toggleLiked();
    };
    this.likeBtn.addEventListener('pointerdown', (event) => {
      if (event.button === 0 || event.button === -1) likeFire();
    });
    this.moreBtn = document.createElement('button');
    this.moreBtn.type = 'button';
    this.moreBtn.className = 'am-round';
    this.moreBtn.title = '更多';
    this.moreBtn.innerHTML = MORE_SVG;
    const moreFire = (): void => {
      // 背景歌词页没有播放条，也没有主窗口的快捷设置节点；
      // 这里把请求转给宿主，由主窗口恢复并打开同一套快捷设置。
      const chromeHost = (window as Window & {
        chrome?: { webview?: { postMessage: (message: unknown) => void } };
      }).chrome;
      if (chromeHost?.webview && document.documentElement.classList.contains('is-bg-lyrics-scene')) {
        chromeHost.webview.postMessage({ v: 1, type: 'uiCommand', action: 'quickSettings' });
        return;
      }
      // 便捷设置：和播放条右侧那颗「快捷设置」同一套弹层。
      const quick = document.querySelector<HTMLElement>('.pb-quick, [data-guide="quick-trigger"]');
      if (quick) {
        // 本次点击会冒泡到 document 的外部关闭逻辑，推迟一拍再打开。
        window.setTimeout(() => quick.click(), 80);
        return;
      }
      document.querySelector<HTMLElement>('.quick-settings-link')?.click();
    };
    let moreArmed = false;
    this.moreBtn.addEventListener('pointerdown', (event) => {
      if (event.button !== 0 && event.button !== -1) return;
      event.stopPropagation();
      moreArmed = true;
      moreFire();
      window.setTimeout(() => { moreArmed = false; }, 600);
    });
    this.moreBtn.addEventListener('click', (event) => {
      event.stopPropagation();
      if (moreArmed) return;
      moreFire();
    });
    headActions.append(this.wordBtn, this.likeBtn, this.moreBtn);
    head.append(this.titleEl, headActions);

    this.artistEl = document.createElement('div');
    this.artistEl.className = 'am-artist';

    // 进度
    this.progressEl = document.createElement('div');
    this.progressEl.className = 'am-progress';
    const bar = document.createElement('div');
    bar.className = 'am-progress-bar';
    const rail = document.createElement('div');
    rail.className = 'am-progress-rail';
    const fillClip = document.createElement('div');
    fillClip.className = 'am-progress-fill-clip';
    this.fillEl = document.createElement('div');
    this.fillEl.className = 'am-progress-fill';
    fillClip.append(this.fillEl);
    this.knobEl = document.createElement('div');
    this.knobEl.className = 'am-progress-knob';
    rail.append(fillClip, this.knobEl);
    bar.append(rail);
    const times = document.createElement('div');
    times.className = 'am-progress-times';
    this.curEl = document.createElement('span');
    this.curEl.className = 'am-progress-cur';
    this.curEl.dataset.text = '0:00';
    this.curEl.textContent = '0:00';
    this.remEl = document.createElement('span');
    this.remEl.className = 'am-progress-rem';
    this.remEl.dataset.text = '-0:00';
    this.remEl.textContent = '-0:00';
    times.append(this.curEl, this.remEl);
    this.badgeEl = document.createElement('div');
    this.badgeEl.className = 'am-badge';
    this.badgeEl.innerHTML =
      '<span class="am-badge-wave"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" '
      + 'stroke-linecap="round"><path d="M4 14v-4M8 17V7M12 20V4M16 17V7M20 14v-4"/></svg></span>'
      + '<span class="am-badge-line">'
      + '<span class="am-badge-text"></span><span class="am-badge-spec"></span>'
      + '</span>'
      + '<span class="am-badge-smart" aria-hidden="true">智能过渡</span>';
    this.badgeTextEl = this.badgeEl.querySelector('.am-badge-text') as HTMLSpanElement;
    this.badgeSpecEl = this.badgeEl.querySelector('.am-badge-spec') as HTMLSpanElement;
    this.badgeSpecEl.innerHTML = '<span class="am-badge-spec-text"></span>'
      + '<span class="am-badge-kbps" hidden><span class="am-badge-kbps-roll"></span>'
      + '<span class="am-badge-kbps-unit">kbps</span></span>';
    this.badgeSpecTextEl = this.badgeSpecEl.querySelector('.am-badge-spec-text') as HTMLSpanElement;
    this.badgeKbpsBoxEl = this.badgeSpecEl.querySelector('.am-badge-kbps') as HTMLSpanElement;
    this.badgeKbpsRollEl = this.badgeSpecEl.querySelector('.am-badge-kbps-roll') as HTMLSpanElement;
    // 时间行：左侧时长 / 中间音质徽标 / 右侧剩余时长，三者同一水平线。
    times.insertBefore(this.badgeEl, this.remEl);
    this.progressEl.append(bar, times);

    // 控制：随机 / 上一首 / 播放 / 下一首 / 循环
    const controls = document.createElement('div');
    controls.className = 'am-controls';
    this.queueBtn = this.ctlButton(QUEUE_SVG, '待播队列', () => this.setQueue(!this.queueOn));
    const prevBtn = this.ctlButton(PREV_SVG, '上一首', () => prev());
    this.playBtn = this.ctlButton(PLAY_SVG, '播放/暂停', () => toggle());
    this.playBtn.classList.add('is-main');
    const nextBtn = this.ctlButton(NEXT_SVG, '下一首', () => next());
    this.repeatBtn = this.ctlButton(
      `<span class="am-mode am-mode-list">${REPEAT_SVG}</span><span class="am-mode am-mode-single">${REPEAT_ONE_SVG}</span><span class="am-mode am-mode-shuffle">${SHUFFLE_SVG}</span>`,
      '循环模式',
      () => {
        cycleMode();
        this.paintMode();
        this.repeatBtn.animate(
          [
            { transform: 'scale(1) rotate(0deg)' },
            { transform: 'scale(1.16) rotate(-10deg)', offset: 0.45 },
            { transform: 'scale(1) rotate(0deg)' },
          ],
          { duration: 340, easing: 'cubic-bezier(.22,1.2,.36,1)' },
        );
      },
    );
    this.repeatBtn.removeAttribute('data-mode');
    this.repeatBtn.classList.add('is-mode-switch');
    controls.append(this.queueBtn, prevBtn, this.playBtn, nextBtn, this.repeatBtn);

    // 音量
    const volume = document.createElement('div');
    volume.className = 'am-volume';
    const volLow = document.createElement('span');
    volLow.className = 'am-vol-icon';
    volLow.innerHTML = VOL_LOW_SVG;
    const volBar = document.createElement('div');
    volBar.className = 'am-volume-bar';
    this.volBar = volBar;
    const volFill = document.createElement('div');
    volFill.className = 'am-volume-fill';
    volBar.append(volFill);
    const volHigh = document.createElement('span');
    volHigh.className = 'am-vol-icon is-high';
    volHigh.innerHTML = VOL_HIGH_SVG;
    volume.append(volLow, volBar, volHigh);
    this.bindVolume(volBar);

    side.append(head, this.artistEl, this.progressEl, controls, volume);
    group.append(coverSlot, side);
    aside.append(group);
    this.bindSeek(bar);

    // ---- 右列：歌词 ----
    const lyric = document.createElement('div');
    lyric.className = 'am-lyric';
    this.clip = document.createElement('div');
    this.clip.className = 'am-clip';
    this.track = document.createElement('div');
    this.track.className = 'am-track';
    this.topSpacer = document.createElement('div');
    this.topSpacer.className = 'am-spacer';
    this.bottomSpacer = document.createElement('div');
    this.bottomSpacer.className = 'am-spacer';
    this.track.append(this.topSpacer, this.bottomSpacer);
    this.emptyEl = document.createElement('div');
    this.emptyEl.className = 'am-empty';
    this.emptyEl.textContent = '这首歌还没有歌词';
    this.lead = document.createElement('div');
    this.lead.className = 'am-lead';
    for (let i = 0; i < 3; i += 1) {
      const dot = document.createElement('span');
      dot.className = 'am-dot';
      this.lead.append(dot);
      this.leadDots.push(dot);
    }
    this.clip.append(this.track, this.emptyEl);
    this.leadRow = document.createElement('div');
    this.leadRow.className = 'am-line am-lead-row';
    this.leadRow.append(this.lead);
    this.track.append(this.leadRow);
    lyric.append(this.clip);
    body.append(aside, lyric);

    // 待播队列：右侧推压栏，展开时与左侧内容分占宽度。
    const queue = document.createElement('aside');
    queue.className = 'am-queue';
    const queueHead = document.createElement('div');
    queueHead.className = 'am-queue-head';
    const queueTitle = document.createElement('div');
    queueTitle.className = 'am-queue-title';
    queueTitle.textContent = '待播队列';
    this.queueCount = document.createElement('div');
    this.queueCount.className = 'am-queue-count';
    const queueClose = document.createElement('button');
    queueClose.type = 'button';
    queueClose.className = 'am-queue-close';
    queueClose.title = '收起队列';
    queueClose.textContent = '✕';
    const queueMix = document.createElement('button');
    queueMix.type = 'button';
    queueMix.className = 'am-queue-pill';
    queueMix.textContent = 'AutoMix';
    queueMix.title = 'AutoMix：按调性与 BPM 重排待播队列';
    queueMix.addEventListener('pointerdown', () => {
      // AutoMix 重排后 player 会广播新队列，syncQueue 自己会跟进；
      // 这里再定时重建会把用户的滚动位置按回当前曲，直接不做了。
      document.querySelector<HTMLElement>('.upnext-mix')?.click();
    });
    const queueSkip = document.createElement('button');
    queueSkip.type = 'button';
    queueSkip.className = 'am-queue-pill';
    queueSkip.textContent = '跳过这首';
    queueSkip.title = '直接切到下一首';
    queueSkip.addEventListener('pointerdown', () => next());
    const queueTop = document.createElement('div');
    queueTop.className = 'am-queue-top';
    queueTop.append(queueTitle, this.queueCount, queueClose);
    const queueActions = document.createElement('div');
    queueActions.className = 'am-queue-actions';
    queueActions.append(queueMix, queueSkip);
    queueHead.append(queueTop, queueActions);
    const queueListEl = document.createElement('div');
    this.queueList = queueListEl;
    this.queueList.className = 'am-queue-list';
    this.queueList.addEventListener('wheel', (event) => { event.stopPropagation(); }, { passive: true });
    queue.append(queueHead, this.queueList);
    this.upnextEl = document.querySelector<HTMLElement>('.upnext');
    queueClose.addEventListener('pointerdown', () => this.setQueue(false));

    root.append(bg, body, queue);
    this.root = root;
    this.refreshFont();
    this.syncTransparency();
    this.offTransparency = onLyricEffectTransparency((id) => {
      if (id === 'am' && !this.disposed) this.syncTransparency();
    });
    let lyricsVisible = true;
    try {
      lyricsVisible = localStorage.getItem('zilux2.amLyricsVisible') !== '0';
    } catch {
      /* 忽略 */
    }
    this.setLyricsVisible(lyricsVisible, false);

    // 滚轮浏览：歌词列不再用原生滚动，自己接手感，松手后缓速回到当前行。
    window.addEventListener(
      'wheel',
      (event) => {
        if (!this.root.contains(event.target as Node)) return;
        // 待播队列自己的滚动不带动歌词。
        if ((event.target as HTMLElement | null)?.closest?.('.am-queue')) return;
        event.preventDefault();
        const delta = event.deltaMode === 1 ? event.deltaY * 18 : event.deltaY;
        this.manualTarget -= delta * 1.08;
        this.manualUntil = performance.now() + this.settings.manualHold * 1000;
      },
      { passive: false },
    );

    // 拖拽平移：超过 6px 才算拖动，松手后弹性归位。
    this.clip.addEventListener('pointerdown', (event) => {
      if (event.button !== 0) return;
      this.dragFrom = event.clientY;
      this.dragBase = this.manualTarget;
      this.dragMoved = 0;
      this.dragging = true;
      this.manualUntil = 0;
      this.clip.setPointerCapture(event.pointerId);
    });
    this.clip.addEventListener('pointermove', (event) => {
      if (!this.clip.hasPointerCapture(event.pointerId)) return;
      const dy = event.clientY - this.dragFrom;
      this.dragMoved = Math.max(this.dragMoved, Math.abs(dy));
      if (this.dragMoved > 6) this.manualTarget = this.dragBase + dy;
    });
    this.clip.addEventListener('click', (event) => {
      // 先按真实命中元素找行，滚动/位移之后再拿坐标兜底。
      const hit = document.elementFromPoint(event.clientX, event.clientY) as HTMLElement | null;
      const row = hit ? (hit.closest('.am-line') as HTMLElement | null) : null;
      if (row && row !== this.leadRow) {
        const index = this.lines.findIndex((item) => item.root === row);
        if (index >= 0) {
          this.seekLine(this.lines[index].line, this.lines[index].scale);
          return;
        }
      }
      // 兜底：直接用每行的真实渲染矩形比对，避免手动滚动位移算错。
      const y = event.clientY;
      const view = this.lines.find((item) => {
        const box = item.root.getBoundingClientRect();
        return y >= box.top && y < box.bottom;
      });
      if (view) this.seekLine(view.line, view.scale);
    });

    this.clip.addEventListener('pointerup', (event) => {
      if (this.dragMoved > 6 || event.button !== 0) return;
      const pick = (x: number, y: number): HTMLElement | null => {
        const fromTarget = (event.target as HTMLElement | null)?.closest?.('.am-line') as HTMLElement | null;
        if (fromTarget) return fromTarget;
        const fromPoint = (document.elementFromPoint(x, y) as HTMLElement | null)?.closest?.('.am-line') as HTMLElement | null;
        if (fromPoint) return fromPoint;
        const boxed = this.lines.find((item) => {
          const box = item.root.getBoundingClientRect();
          return y >= box.top && y < box.bottom;
        });
        return boxed ? boxed.root : null;
      };
      const el = pick(event.clientX, event.clientY);
      if (!el || el === this.leadRow) return;
      const view = this.lines.find((item) => item.root === el);
      if (view) this.seekLine(view.line, view.scale);
    });

    const endDrag = (event: PointerEvent): void => {
      if (!this.clip.hasPointerCapture(event.pointerId)) return;
      this.clip.releasePointerCapture(event.pointerId);
      this.dragging = false;
      if (this.dragMoved > 6) this.manualUntil = performance.now() + this.settings.manualHold * 1000;
      window.setTimeout(() => {
        this.dragMoved = 0;
      }, 0);
    };
    this.clip.addEventListener('pointerup', endDrag);
    this.clip.addEventListener('pointercancel', endDrag);

    const syncSettings = (): void => {
      this.settings = amSettings();
      this.applySettings();
    document.addEventListener('visibilitychange', this.onWindowVisible);
      if (this.active >= 0) this.shiftTo(this.active);
    };
    window.addEventListener('zilux2:am-settings', syncSettings);
    this.applySettings();

    this.resizeObserver = new ResizeObserver(() => this.onResize());
    this.resizeObserver.observe(this.clip);
  }

  /** 背景层：直接用封面原图（色雾与暗角由 .am-wash / .am-veil 两层负责）。 */
  /**
   * 透明背景模式：挂独立覆盖类，由 CSS 隐藏整层 .am-bg（封面虚化、wash、veil、glow）
   * 并把根底色覆盖为透明；不改用户的背景模糊/亮度/旋转设置，文字与封面卡保持不动。
   */
  private syncTransparency(): void {
    const on = isLyricEffectTransparent('am');
    this.root.classList.toggle('is-lyric-transparent', on);
    const host = this.root.parentElement;
    if (host?.classList.contains('ts-preview-stage')) host.classList.toggle('is-lyric-transparent', on);
  }

  /** 外部喂进来的频谱（背景歌词窗），没有就用本地分析器。 */
  setExternalSpectrum(bands: number[] | null): void {
    this.externalBands = Array.isArray(bands) && bands.length > 0 ? bands.slice(0, 16) : null;
  }

  /** 跟拍：低频起音时顶一下，其余时间追着能量走；每帧最多写一次变量。 */
  private paintAudioGlow(now: number): void {
    const dt = clamp(now - this.lastGlowAt, 0, 120);
    this.lastGlowAt = now;
    let energy = 0;
    if (this.playing) {
      const external = this.externalBands;
      if (external && external.length >= 2) {
        energy = external[0] * 0.72 + external[1] * 0.28;
      } else {
        let spectrum = audioSpectrum();
        if (!spectrum && playbackAnalyser()) spectrum = audioSpectrum();
        if (spectrum) energy = spectrum.bands[0] * 0.72 + spectrum.bands[1] * 0.28;
      }
    }
    const pulse = energy > 0.2 && energy - this.bassPrev > 0.025 && now - this.lastPulseAt > 380;
    let target = smoothstep((energy - 0.16) / 0.72) * 0.3;
    if (pulse) {
      this.lastPulseAt = now;
      target = Math.max(target, smoothstep(0.88 + energy * 0.12));
    }
    this.bassPrev += (energy - this.bassPrev) * (pulse ? 0.42 : 0.08);
    if (!this.playing) target = 0;
    if (pulse) {
      this.glowValue = Math.max(this.glowValue, target);
    } else {
      const follow = 1 - Math.exp(-dt / 720);
      this.glowValue += (target - this.glowValue) * follow;
    }
    if (this.glowValue < 0.002) this.glowValue = 0;
    if (!pulse && now - this.glowWrittenAt < 33) return;
    const quantized = Math.round(this.glowValue * 500) / 500;
    if (quantized === this.glowWritten) return;
    this.glowWritten = quantized;
    this.glowWrittenAt = now;
    this.glowEl.style.setProperty('--am-audio-glow', quantized.toFixed(3));
  }

  private startLoop(): void {
    if (this.raf || this.disposed || this.hiddenPause) return;
    this.clock = performance.now();
    this.raf = requestAnimationFrame(this.tick);
  }

  private stopLoop(): void {
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
  }

  private tick = (now: number): void => {
    this.raf = 0;
    if (this.disposed || !this.root.classList.contains('is-on')) return;
    // 窗口在后台就别再跑：恢复可见时由 onWindowVisible 续上。
    if (document.visibilityState === 'hidden') {
      this.hiddenPause = true;
      return;
    }
    const dt = clamp(now - this.clock, 0, 64);
    this.clock = now;
    if (this.playing) this.playhead += dt * this.playbackRate;
    this.frame(now);
    this.raf = requestAnimationFrame(this.tick);
  };

  /** 窗口回到前台：续上 rAF 链。 */
  onWindowVisible = (): void => {
    if (document.visibilityState === 'hidden' || !this.hiddenPause) return;
    this.hiddenPause = false;
    this.clock = performance.now();
    this.startLoop();
  };

  private frame(now: number): void {
    this.paintAudioGlow(now);
    if (this.lines.length === 0) {
      if (!this.emptyOn) {
        this.emptyOn = true;
        this.emptyEl.classList.add('is-on');
      }
      if (!this.root.classList.contains('is-painted')) this.root.classList.add('is-painted');
      return;
    }
    if (this.emptyOn) {
      this.emptyOn = false;
      this.emptyEl.classList.remove('is-on');
    }
    let index = this.indexAt(this.lines, this.playhead);
    const position = this.playhead;
    if (index >= 0) {
      const current = this.lines[index];
      const upcoming = this.lines[index + 1];
      if (current && upcoming && position > this.lineEndMs(current) + 80) index += 1;
    }
    if (index !== this.active || !this.rowsPainted) {
      const previous = this.active;
      this.active = index;
      this.rowsPainted = true;
      if (index >= 0) this.mountKaraoke(this.lines[index]);
      this.paintRows(index);
      this.paintLead();
      if (previous >= 0 && previous !== index) {
        const leaving = this.lines[previous];
        this.release(leaving);
        window.setTimeout(() => {
          if (leaving.root.classList.contains('is-active')) return;
          if (leaving.root.classList.contains('is-prev')) return;
          this.unmountKaraoke(leaving);
        }, 640);
      }
      this.shiftTo(index);
    }
    const activeLine = this.lines[this.active];
    if (activeLine) {
      const finished = !this.playing
        && this.durationMs > 0
        && this.playhead >= this.durationMs - 250;
      activeLine.root.classList.toggle('is-finished', finished || this.playhead > this.lineEndMs(activeLine) + 16);
    }
    this.paintKaraoke(index);
    this.paintProgress();
    this.paintBadge();
    this.paintLead();
    this.follow(now);
    if (!this.painted) {
      this.painted = true;
      this.root.classList.add('is-painted');
    }
  }

  /** 三白点登场时把它的占位行也一起平移（和歌词行同一套 --shift 规则）。 */
  private shiftToElement(element: HTMLElement, index: number): void {
    this.pendingShift = -1;
    const top = this.topSpacer.offsetHeight;
    const shift = `${(-(element.offsetTop - top)).toFixed(2)}px`;
    this.lines.forEach((line, lineIndex) => {
      const step = lineIndex > index ? Math.min(3, lineIndex - index) : 0;
      line.root.style.setProperty('--delay', `${step * this.settings.step}ms`);
      line.root.style.setProperty('--shift', shift);
    });
    this.leadRow.style.setProperty('--delay', '0ms');
    this.leadRow.style.setProperty('--shift', shift);
  }

  /** 整列位移：当前句不动，下面的句子按 step 阶梯延后跟上。 */
  private shiftTo(index: number): void {
    if (this.manualUntil || this.dragging) {
      this.pendingShift = index;
      return;
    }
    this.pendingShift = -1;
    const target = this.lines[index];
    const top = this.topSpacer.offsetHeight;
    const shift = `${(-(target ? target.root.offsetTop - top : 0)).toFixed(2)}px`;
    this.lines.forEach((line, lineIndex) => {
      const step = lineIndex > index ? Math.min(3, lineIndex - index) : 0;
      line.root.style.setProperty('--delay', `${step * this.settings.step}ms`);
      line.root.style.setProperty('--shift', shift);
    });
  }

  /** 逐帧把手动滚动的位移推向目标值（带橡皮筋与指数平滑）。 */
  private follow(now: number): void {
    const wasManual = this.manualFlag;
    if (this.manualUntil && now > this.manualUntil) {
      this.manualUntil = 0;
      this.manualTarget = 0;
    }
    const manual = !!this.manualUntil || this.dragging;
    if (wasManual && !manual && this.pendingShift >= 0) {
      const pending = this.pendingShift;
      this.pendingShift = -1;
      this.shiftTo(pending);
    }
    const dt = this.lastFrameAt ? clamp(now - this.lastFrameAt, 0, 64) : 16;
    this.lastFrameAt = now;
    const limit = (this.clipHeight || 560) * 0.86;
    const wanted = clamp(this.manualTarget, -limit, limit);
    const rubber = wanted + (this.manualTarget - wanted) * 0.34;
    const follow = 1 - Math.exp(-dt / this.settings.smooth);
    this.manualShown += (rubber - this.manualShown) * follow;
    if (Math.abs(rubber - this.manualShown) < 0.08) this.manualShown = rubber;
    const transform = `translate3d(0, ${this.manualShown.toFixed(2)}px, 0)`;
    if (transform !== this.lastTrack) {
      this.lastTrack = transform;
      this.track.style.transform = transform;
    }
    if (manual !== this.manualFlag) {
      this.manualFlag = manual;
      this.root.classList.toggle('is-manual', manual);
      this.root.classList.toggle('is-scrolling', manual);
      this.paintRows(this.active);
    }
  }

  /** 换歌：背景、封面、标题、艺人、配色一起换。 */
  private paintTrack(track: OnlineTrack | null): void {
    const key = track ? `${track.source}:${track.id}:${track.cover || ''}` : '';
    if (key === this.trackKey) return;
    this.trackKey = key;
    const cover = track ? onlineArtwork(track, 1024) : '';
    if (cover) {
      this.setBgArt(cover);
      this.setLayer(this.coverLayers, () => this.coverFront, (value) => (this.coverFront = value), cover);
    } else {
      this.bgLayers.forEach((layer) => layer.classList.remove('is-front'));
      this.coverLayers.forEach((layer) => layer.classList.remove('is-front'));
    }
    this.titleEl.textContent = track?.title || '未播放';
    const artist = track?.artist || '';
    const album = track?.album || '';
    this.artistEl.textContent = album && album !== track?.title ? `${artist} — ${album}` : artist;
    this.artistEl.classList.toggle('is-empty', !this.artistEl.textContent);
    void this.paintPalette(track);
  }

  /** 歌词显隐（工具条上的「词」按钮）。 */
  setLyricsVisible(visible: boolean, persist = true): void {
    this.root.classList.toggle('is-no-lyrics', !visible);
    this.wordBtn.classList.toggle('is-off', !visible);
    this.wordBtn.setAttribute('aria-pressed', String(visible));
    this.wordBtn.setAttribute('aria-label', visible ? '隐藏歌词' : '显示歌词');
    this.wordBtn.title = visible ? '隐藏歌词' : '显示歌词';
    if (!persist) return;
    try {
      localStorage.setItem('zilux2.amLyricsVisible', visible ? '1' : '0');
    } catch {
      /* 隐私模式下写不了，保持当前状态即可。 */
    }
  }

  setSettings(next: AmSettings): void {
    this.settings = next;
    this.applySettings();
    if (this.lines.length) this.onResize();
  }

  /** 把设置写进 CSS 变量：只有变量变了才会触发重算。 */
  private applySettings(): void {
    if (this.docRef && this.settings.duetMode !== this.builtDuetMode) {
      this.builtDuetMode = this.settings.duetMode;
      this.build(this.docRef);
    }
    const settings = this.settings;
    const style = this.root.style;
    style.setProperty('--am-slide-dur', `${settings.duration}ms`);
    style.setProperty('--am-line-lift', String(settings.lineLift));
    style.setProperty('--am-word-lift', String(settings.wordLift));
    style.setProperty('--am-font-scale', String(settings.fontScale));
    style.setProperty('--am-line-height', String(settings.lineHeight));
    style.setProperty('--am-idle', String(settings.idle));
    style.setProperty('--am-glow', String(settings.glow));
    style.setProperty('--am-bg-blur', `${settings.bgBlur}px`);
    style.setProperty('--am-bg-sat', String(settings.bgSat));
    style.setProperty('--am-bg-bright', String(settings.bgBright));
    style.setProperty('--am-bg-dim', String(settings.bgDim));
    style.setProperty('--am-bg-spin-dur', `${Math.max(0, settings.bgSpin)}s`);
    this.root.classList.toggle('is-bg-static', settings.bgSpin <= 0);
    style.setProperty('--am-exit-ms', `${settings.exitMs}ms`);
    style.setProperty('--am-hot-glow', String(settings.hotGlow));
    style.setProperty('--am-cover-zoom', String(settings.coverZoom));
    style.setProperty('--am-active-ratio', String(settings.activeRatio));
    this.root.classList.toggle('is-no-trans', !settings.showTrans);
    this.root.classList.toggle('is-hot-gold', settings.hotGold);
    this.lead.style.display = settings.showDots ? '' : 'none';
    this.syncTransparency();
  }

  update(
    doc: LyricDoc,
    positionMs: number,
    durationMs: number,
    playing: boolean,
    track: OnlineTrack | null,
    offsetMs = 0,
    rate = 1,
  ): void {
    if (this.disposed || !this.root.classList.contains('is-on')) return;
    this.offsetMs = offsetMs;
    const badgeKey = track ? `${track.source}:${track.id}:${qualityForSource(track.source)}` : '';
    if (badgeKey !== this.lastBadgeKey) {
      this.lastBadgeKey = badgeKey;
      this.currentTrack = track;
      this.streamInfo = playerState().streamInfo ?? null;
      this.badgeDirty = true;
      if (track && track.source !== 'local') this.ensureSpec(track);
    }
    this.playing = playing;
    this.playbackRate = Number.isFinite(rate) && rate > 0 ? Math.max(0.25, Math.min(4, rate)) : 1;
    this.durationMs = durationMs > 0 ? durationMs : track?.durationMs ?? 0;
    this.maybeProbeLive(track, playing, positionMs, this.durationMs);
    this.root.classList.toggle('is-playing', playing);
    this.syncTransparency();
    this.paintTrack(track);

    // 播放器每 250ms 才喂一次位置：把两次采样之间的时间补上，逐字才不抖。
    const now = performance.now();
    if (!Number.isFinite(this.sampleMs) || !playing || Math.abs(positionMs - this.sampleMs) > 900) {
      this.playhead = positionMs;
    } else {
      const expected = positionMs + Math.min(300, Math.max(0, now - this.sampleAt)) * this.playbackRate;
      const drift = expected - this.playhead;
      if (Math.abs(drift) > 400 * Math.max(1, this.playbackRate)) this.playhead = expected;
      else this.playhead += drift * 0.45;
    }
    this.sampleMs = positionMs;
    this.sampleAt = now;
    this.clock = now;

    const key = `${doc.trackKey}|${doc.revision ?? ''}|${doc.lines.length}|${doc.lines[0]?.timeMs ?? 0}|${doc.lines[doc.lines.length - 1]?.timeMs ?? 0}`;
    if (key !== this.docKey) {
      this.docKey = key;
      this.build(doc);
    }
    this.startLoop();
  }

  /** 造一层封面图：失败打 is-fail，成功清掉。 */
  private createImage(className: string): HTMLImageElement {
    const image = document.createElement('img');
    image.className = className;
    image.alt = '';
    image.decoding = 'async';
    image.draggable = false;
    image.addEventListener('error', () => image.classList.add('is-fail'));
    image.addEventListener('load', () => image.classList.remove('is-fail'));
    return image;
  }

  activate(): void {
    this.upnextEl?.classList.remove('is-open');
    if (!this.offPlayer) {
      this.offPlayer = onPlayer((state) => {
        if (state.streamInfo !== this.streamInfo) {
          this.streamInfo = state.streamInfo ?? null;
          this.badgeDirty = true;
        }
        const smart = !!state.transitioning;
        if (smart !== this.smartActive) {
          this.smartActive = smart;
          this.badgeDirty = true;
        }
        this.paintPlayer();
        if (this.queueOn) this.syncQueue();
      });
    }
    if (!this.offOnline) {
      // 背景歌词窗口里 initOnline() 早于 host.ready()，第一次 ensureSpec 可能还没拿到
      // 在线源端点。等宿主把 online 信息送到后清掉旧的失败缓存并重试，避免首帧只显示
      // “无损 · FLAC”，要等切下一首才补齐位深、采样率和码率。
      this.offOnline = onOnlineChange(() => this.retrySpecs());
    }
    this.retrySpecs();
    this.paintPlayer();
    this.root.classList.add('is-on');
    this.syncTransparency();
    this.root.setAttribute('aria-hidden', 'false');
    document.body.classList.add('is-am-open');
    this.hiddenPause = false;
    document.addEventListener('visibilitychange', this.onWindowVisible);
    this.startLoop();
  }

  /** AM 的字体作用域：专属字体优先，未设置时回落到公共 DOM 歌词字体。 */
  refreshFont(): void {
    if (!this.disposed) applyLyricFontScope(this.root, 'am');
  }

  deactivate(): void {
    this.offPlayer?.();
    this.offPlayer = null;
    this.offOnline?.();
    this.offOnline = null;
    document.removeEventListener('visibilitychange', this.onWindowVisible);
    this.hiddenPause = false;
    if (this.queueOn) this.setQueue(false);
    document.body.classList.remove('is-am-open', 'is-am-queue');
    this.root.classList.remove('is-on', 'is-painted', 'is-queue');
    this.root.setAttribute('aria-hidden', 'true');
    this.painted = false;
    this.stopLoop();
    this.manualTarget = 0;
    this.manualShown = 0;
    this.manualUntil = 0;
    this.pendingShift = -1;
  }

  /**
   * 背景底图先烘焙成 96×96 的小图，再交给 CSS 放大。
   *
   * 原来直接把封面原图铺到 210vmax 再 blur：封面里的直线结构（棚檐、窗框、雨伞骨架）
   * 被大半径高斯模糊之后仍然是一条条清晰的长直线，图层一转，这些直线就跟着扫过屏幕，
   * 看起来就是「旋转的时候边缘是锐利的」。烘焙成小图后只剩低频色块，旋转时不会再出现直线边界，
   * 顺带把每帧要重算的滤镜从一张 3000px 级大图降到 96px 级。
   */
  private bakeBgSource(url: string): Promise<string> {
    const cached = this.bgBakeCache.get(url);
    if (cached) return Promise.resolve(cached);
    return new Promise((resolve) => {
      const image = new Image();
      image.decoding = 'async';
      image.crossOrigin = 'anonymous';
      image.onload = () => {
        try {
          const size = 96;
          const canvas = document.createElement('canvas');
          canvas.width = size;
          canvas.height = size;
          const context = canvas.getContext('2d');
          if (!context || !image.width || !image.height) { resolve(url); return; }
          const scale = Math.max(size / image.width, size / image.height);
          const w = image.width * scale;
          const h = image.height * scale;
          context.drawImage(image, (size - w) / 2, (size - h) / 2, w, h);
          const baked = canvas.toDataURL('image/png');
          this.bgBakeCache.set(url, baked);
          resolve(baked);
        } catch {
          resolve(url);
        }
      };
      image.onerror = () => resolve(url);
      image.src = url;
    });
  }

  private setBgArt(cover: string): void {
    const token = this.trackKey;
    void this.bakeBgSource(cover).then((url) => {
      if (this.disposed || token !== this.trackKey) return;
      this.setLayer(this.bgLayers, () => this.bgFront, (next) => (this.bgFront = next), url);
    });
  }

  private setLayer(
    layers: [HTMLImageElement, HTMLImageElement],
    getFront: () => number,
    setFront: (next: number) => void,
    url: string,
  ): void {
    const next = 1 - getFront();
    const front = getFront();
    if (layers[front].src === url && layers[front].classList.contains('is-front')) return;
    const img = layers[next];
    const apply = () => {
      if (this.disposed) return;
      img.classList.add('is-front');
      layers[front].classList.remove('is-front');
      setFront(next);
    };
    if (!url || /^https?:\/\/[^/]+\/api\/cover\?source=$/.test(url)) {
      img.classList.add('is-fail');
      apply();
      return;
    }
    img.src = url;
    if (img.decode) {
      img.decode().then(apply, apply);
    } else {
      apply();
    }
  }

  private async paintPalette(track: OnlineTrack | null): Promise<void> {
    const token = this.trackKey;
    const colors = await coverColorsOf(track);
    if (this.disposed || token !== this.trackKey) return;
    const palette = colors?.palette?.length ? colors.palette : ['#7d8798', '#8d7f86', '#4a5361'];
    this.root.style.setProperty('--am-c1', palette[0]);
    this.root.style.setProperty('--am-c2', palette[1]);
    this.root.style.setProperty('--am-c3', palette[2]);
    const next: [string, string, string] = [palette[0], palette[1], palette[2]];
    if (next.join() !== this.bgPalette.join()) {
      this.bgPalette = next;
    }
  }

  private static isMetaLine(text: string, index: number, total: number, filterCredits = true): boolean {
    const raw = (text || '').trim();
    const t = raw.replace(/[\s\u3000\u00a0]+/g, '');
    if (!t) return true;
    // 设置里关掉「过滤制作信息」：只留空行判断，其余一律当正文。
    if (!filterCredits) return false;
    // 「曲：」「词：」这类标签无论出现在哪一行都是制作信息。
    const credit = '(作词|作曲|编曲|词|曲|歌|演唱|原唱|翻唱|制作人|监制|混音|母带|录音|和声|出品|发行|版权|统筹|企划|词曲|吉他|贝斯|鼓|键盘|弦乐|制作|演奏|编配|填词)';
    if (new RegExp(`^${credit}([・·、/／+&]?${credit})*[:：]`).test(t)) return true;
    // 英文制作信息也常出现在开头，不能把它们当成对唱歌手。
    if (/^(lyrics?|composed?|produced?|arranged?|written|music|words?|mixed|mastered|performed|vocals?|instruments?|all\s+instruments?)\s*(by)?[:：]/i.test(t)) return true;
    if (/^[一-龥A-Za-z]{2,10}(・[一-龥A-Za-z]{2,10}){1,4}[:：]/.test(t)) return true;
    // 其余只在开头/结尾几行过滤，避免误伤正文歌词。
    const edge = index < 4 || (total > 0 && index >= total - 3);
    if (!edge) return false;
    if (t.length <= 26 && /TME|未经许可|著作权|版权归|本作品/.test(t)) return true;
    // “歌手 - 歌名”这种署名：必须原文带空格、两侧首字母大写或含中文、总长较短。
    if (raw.length <= 48 && /\s[-–—]\s/.test(raw)) {
      const parts = raw.split(/\s[-–—]\s/);
      const cap = (v: string) => /^[A-Z0-9]/.test(v.trim()) || /[\u4e00-\u9fa5]/.test(v);
      if (parts.length === 2 && parts.every((v) => v.trim() && cap(v))) return true;
    }
    return false;
  }


  private static prefixOf(text: string): string {
    const raw = (text || '').trim();
    const colon = /^([^:：]{1,16})[:：]\s*/.exec(raw);
    if (!colon) return '';
    const name = colon[1].trim();
    if (!name || /[。！？、，,.!?]/.test(name)) return '';
    if (/^(作词|作曲|编曲|词|曲|制作|监制|混音|母带|录音|和声|出品|发行|版权|统筹|企划|词曲|吉他|贝斯|鼓|键盘|弦乐|演唱|原唱|翻唱)$/.test(name)) return '';
    return name;
  }
  private static stripPrefix(text: string): string {
    const raw = (text || '').trim();
    const colon = /^([^:：]{1,16})[:：]\s*/.exec(raw);
    if (colon && !/[。！？、，,.!?]/.test(colon[1])) return raw.slice(colon[0].length);
    return raw;
  }


  private computeDuet(doc: LyricDoc): void {
    this.duetSide.clear();
    const seen: string[] = [];
    doc.lines.forEach((line, index) => {
      if (AmStage.isMetaLine(line.text || '', index, doc.lines.length, getSettings().appearance.hideCredits)) return;
      const name = AmStage.prefixOf(line.text || '');
      if (name && !seen.includes(name)) seen.push(name);
    });
    if (seen.length < 2) return;
    seen.forEach((name, i) => this.duetSide.set(name, i % 2 === 0 ? 'left' : 'right'));
  }

  private build(doc: LyricDoc): void {
    this.docRef = doc;
    // 换歌/换歌词文档会重建行节点，旧索引不能留到手动滚动结束后再用。
    this.pendingShift = -1;
    this.builtDuetMode = this.settings.duetMode;
    this.computeDuet(doc);
    this.track.replaceChildren(this.topSpacer, this.bottomSpacer, this.leadRow);
    this.lines = [];
    this.active = -1;
    this.rowsPainted = false;
    this.painted = false;
    this.root.classList.add('is-swapping');

    let currentDuetSide: 'left' | 'right' | undefined;
    doc.lines.forEach((line, lineIndex) => {
      if (AmStage.isMetaLine(line.text || '', lineIndex, doc.lines.length, getSettings().appearance.hideCredits)) return;
      if (lineIndex < 3 && /、/.test((line.text || '').replace(/\s+/g, ''))) return;
      const root = document.createElement('div');
      root.className = 'am-line';
      const mode = this.settings.duetMode;
      const raw = line.text || '';
      const prefix = AmStage.prefixOf(raw);
      // 歌手的「名字：」通常只出现在段首，后面同一歌手的句子不会重复带名字。
      // 这里把当前歌手的一侧延续下去，直到下一次出现新名字；不能只给带前缀的那一句分侧。
      if (mode !== 'off' && prefix) currentDuetSide = this.duetSide.get(prefix);
      let side: 'left' | 'right' | undefined = mode === 'off' ? undefined : currentDuetSide;
      if (mode === 'always') side = this.lines.length % 2 === 0 ? 'left' : 'right';
      if (side) root.classList.add(`is-${side}`);
      root.style.setProperty('--i', String(Math.min(lineIndex, 12)));
      const scale = document.createElement('div');
      scale.className = 'am-scale';
      const lift = document.createElement('div');
      lift.className = 'am-lift';
      const text = document.createElement('div');
      text.className = 'am-text';
      const displayText = side ? AmStage.stripPrefix(raw) || ' ' : raw || ' ';
      text.textContent = displayText;
      text.dataset.lang = lyricDominantLang(displayText);
      lift.append(text);
      // 和声 / 副歌：和主句同一时刻的另一条歌词，放在主句下面、比译文更轻。
      let sub: HTMLDivElement | null = null;
      if (line.secondary) {
        sub = document.createElement('div');
        sub.className = 'am-sub';
        sub.textContent = line.secondary;
        sub.dataset.lang = lyricDominantLang(line.secondary);
        lift.append(sub);
      }
      let trans: HTMLDivElement | null = null;
      if (line.translation) {
        trans = document.createElement('div');
        trans.className = 'am-trans';
        trans.textContent = line.translation;
        trans.dataset.lang = lyricDominantLang(line.translation);
        lift.append(trans);
      }
      scale.append(lift);
      root.append(scale);
      root.style.cursor = 'pointer';
      root.addEventListener('mousedown', () => {
        this.dragMoved = 0;
      });
      root.addEventListener('click', () => {
        this.seekLine(line, scale);
      });
      this.track.insertBefore(root, this.bottomSpacer);

      this.lines.push({
        root,
        scale,
        text,
        trans,
        words: [],
        startMs: line.timeMs,
        top: 0,
        height: 0,
        line,
        plain: line.text || ' ',
        built: false,
        sub,
        subWords: [],
        subBuilt: false,
        paintedOpacity: Number.NaN,
        paintedBlur: Number.NaN,
      });
    });

    requestAnimationFrame(() => {
      if (this.disposed) return;
      this.root.classList.remove('is-swapping');
      this.measure();
      this.shiftTo(this.active >= 0 ? this.active : 0);
      this.root.classList.add('is-painted');
    });
  }

  /** 只为当前行建逐字 DOM，其余行保持纯文本，避免整首歌几千个节点拖慢打开速度。 */
  private mountKaraoke(view: LineView): void {
    if (view.built) return;
    view.built = true;
    if (view.line.words.length > 0) {
      this.buildKaraokeInto(view.line, view.text, view.words);
      view.root.classList.add('has-karaoke');
    }
    // 副句也要逐字：和主句共用同一套涂抹（--kf 遮罩）机制，只是挂在 .am-sub 上。
    if (view.sub && !view.subBuilt) {
      view.subBuilt = true;
      const subLine = AmStage.subLineOf(view.line);
      if (subLine.words.length > 0) this.buildKaraokeInto(subLine, view.sub, view.subWords);
    }
  }

  /** 副句的合成行：逐字时间线来自被合并那一行（绝对时间），没有就留空走整句扫过。 */
  private static subLineOf(line: LyricLine): LyricLine {
    return {
      timeMs: line.secondaryTimeMs ?? line.timeMs,
      durationMs: Math.max(240, line.secondaryDurationMs ?? line.durationMs ?? 0),
      text: line.secondary ?? '',
      translation: '',
      words: line.secondaryWords ?? [],
    };
  }

  /** 逐字 DOM 构造：主句与副句共用，host 决定挂到 .am-text 还是 .am-sub。 */
  private buildKaraokeInto(line: LyricLine, host: HTMLDivElement, sink: WordView[]): void {
    const pieces = splitWordText(line.text || '', line.words);
    const karaoke = document.createElement('div');
    karaoke.className = 'am-karaoke';
    const bright = document.createElement('div');
    bright.className = 'am-layer is-bright';
    const dim = document.createElement('div');
    dim.className = 'am-layer is-dim';

    line.words.forEach((word, i) => {
      const piece = pieces[i] ?? (word.spaceBefore ? ' ' : '') + word.text;
      const start = word.startMs;
      const end = Math.max(word.startMs + 60, word.endMs);
      const dur = end - start;
      const long = dur > LONG_TONE_MS;
      const text0 = piece.length > 0 ? piece : ' ';
      const isLast = i === line.words.length - 1;

      const buildGroup = (): HTMLSpanElement => {
        const span = document.createElement('span');
        span.className = 'am-grp';
        Array.from(text0).forEach((ch) => {
          const el = document.createElement('span');
          el.className = 'am-char';
          el.textContent = ch;
          el.dataset.c = ch;
          span.append(el);
        });
        return span;
      };
      const gb = buildGroup();
      gb.dataset.dur = String(Math.round(dur));
      // 暗层也用同样的字符盒子，不能只放纯文本：亮层每个字有 padding/负 margin，
      // 纯文本没有，两层交叉淡化时空格和字距会错位。
      const gd = buildGroup();
      bright.append(gb);
      dim.append(gd);

      const bChars = Array.from(gb.children) as HTMLSpanElement[];
      const charCount = Math.max(1, Array.from(text0).filter((ch) => !/\s/.test(ch)).length);
      const emphasisDuration = Math.max(1000, dur) * (isLast ? 1.2 : 1);
      const attack = charCount === 1
        ? emphasisDuration * 0.5
        : Math.min(dur, Math.max(800, (2 * dur) / Math.max(3, charCount)));
      const release = attack + 1200;
      const glowAmount = long
        ? Math.min(0.8, durationEmphasis(Math.max(1000, dur), 3000) * 0.5 * (isLast ? 1.5 : 1))
        : 0;
      const motionAmount = Math.min(1.2, durationEmphasis(emphasisDuration, 2000) * 0.6);
      const scaleAmount = Math.min(0.16, 0.175 * motionAmount);

      const chars: CharView[] = [];
      let activeIndex = 0;
      Array.from(text0).forEach((ch, charIndex) => {
        const isSpace = /^\s$/.test(ch);
        const indexInWord = Math.max(0, activeIndex - (isSpace ? 1 : 0));
        if (!isSpace) activeIndex += 1;
        const el = bChars[charIndex];
        if (!el) return;
        const delay = charCount > 1 ? (emphasisDuration / 2.5 / charCount) * indexInWord : 0;
        el.style.setProperty('--kgb', `${Math.min(0.3, glowAmount * 0.3).toFixed(3)}em`);
        chars.push({
          b: el,
          index: indexInWord,
          offset: charCount / 2 - indexInWord,
          delay,
          pulse: -1,
          glow: -1,
        });
      });

      sink.push({
        b: gb,
        d: gd,
        start,
        end,
        dur,
        long,
        chars,
        attack,
        release,
        glowAmount,
        motionAmount,
        scaleAmount,
        kf: -1,
        lift: 0,
        hot: false,
      });
    });

    karaoke.append(bright, dim);
    host.replaceChildren(karaoke);
  }

  private unmountKaraoke(view: LineView): void {
    if (!view.built) return;
    view.built = false;
    view.words = [];
    view.text.textContent = view.plain;
    view.subWords = [];
    if (view.sub && view.subBuilt) {
      view.subBuilt = false;
      view.sub.textContent = view.line.secondary ?? '';
    }
    view.root.classList.remove('has-karaoke');
  }

  private seekLine(line: LyricLine, scale: HTMLDivElement): void {
    scale.animate(
      [
        { transform: 'scale(0.95)' },
        { transform: 'scale(1.01)', offset: 0.6 },
        { transform: 'scale(1)' },
      ],
      { duration: 450, easing: 'ease-out' },
    ).finished.catch(() => undefined);
    seek(Math.max(0, line.timeMs - this.offsetMs));
    this.manualUntil = 0;
    this.manualTarget = 0;
  }

  /** 当前句真正唱完的时间；有逐词数据时以最后一个词为准。 */
  private lineEndMs(view: LineView): number {
    const words = view.line.words;
    const mainEnd = words.length
      ? words[words.length - 1].endMs
      : view.startMs + (view.line.durationMs || 0);
    // 副句（和声/重音）比主句唱得久时，这一行要等副句也唱完才退场：
    // 只看主句的最后一个词会让还在唱的副句被整行一起带走。
    const subWords = view.line.secondaryWords;
    if (subWords && subWords.length > 0) {
      return Math.max(mainEnd, subWords[subWords.length - 1].endMs);
    }
    if (view.line.secondary) {
      const subEnd = (view.line.secondaryTimeMs ?? view.line.timeMs)
        + Math.max(240, view.line.secondaryDurationMs ?? 0);
      return Math.max(mainEnd, subEnd);
    }
    return mainEnd;
  }

  private indexAt(lines: LineView[], pos: number): number {
    if (!lines.length || pos < lines[0].startMs) return -1;
    let lo = 0;
    let hi = lines.length - 1;
    let found = 0;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (lines[mid].startMs <= pos) {
        found = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    return found;
  }

  private paintRows(index: number): void {
    this.lines.forEach((line, i) => {
      const active = i === index;
      line.root.classList.toggle('is-active', active);
      line.root.classList.toggle('is-past', i < index);
      const previous = i === index - 1;
      line.root.classList.toggle('is-prev', previous);
      line.root.classList.remove('is-exiting', 'is-finished');
      // 只保留刚唱完一句的逐字层；更早的句子在不可见后再卸掉，避免卸装时字宽/亮度跳变。
      if (!active && !previous) this.unmountKaraoke(line);
      const manual = !!this.manualUntil;
      // 唱完的句子只留最近一句在场上，作为当前句的上下文；更早的句子继续退场。
      const opacity = active ? 1 : manual && i < index ? 0.62 : previous ? this.settings.prevOpacity : lineOpacity(Math.abs(i - index), i < index);
      // 距离远的行会被 clamp 到同一个值（模糊封顶 9px、透明度同理），一次换行里有近一半
      // 行的值其实没变。记住上一帧写入的值，只有真变了才碰 style。
      if (opacity !== line.paintedOpacity) {
        line.paintedOpacity = opacity;
        line.root.style.setProperty('--o', opacity.toFixed(3));
      }
      // 距离播放位置越远越虚；当前句、刚唱完留场的一句、手动浏览和鼠标悬停句都强制清晰。
      const distance = Math.abs(i - index);
      const blur = active || manual ? 0 : previous ? this.settings.prevBlur : Math.min(9, 0.5 + distance * 0.7);
      if (blur !== line.paintedBlur) {
        line.paintedBlur = blur;
        line.root.style.setProperty('--am-blur', `${blur.toFixed(2)}px`);
      }
      line.scale.style.setProperty('--s', '1');
      line.scale.style.setProperty('--rise', i > index ? '1' : '0');
      const gap = i - index;
      for (let k = 1; k <= 6; k += 1) line.root.classList.toggle(`is-future-${k}`, gap === k);
    });
  }

  /** 失焦：清掉点击 seek 的缩放动画，整行只走 opacity 退场。 */
  private release(line: LineView | undefined): void {
    if (!line) return;
    line.root.classList.add('is-exiting');
    // 点击某行会跑 seekLine 的 0.95→1.01→1 缩放；行退场时如果还没跑完，
    // 会把这个缩放一起带进后场，看起来就是“缩小动画有 bug”。直接取消。
    line.scale.getAnimations().forEach((anim) => anim.cancel());
    line.scale.style.setProperty('--s', '1');
    // 留在场上的上一句保持原位；普通退场句才继续上浮离开。
    line.scale.style.setProperty('--rise', line.root.classList.contains('is-prev') ? '0' : '1');
    line.words.forEach((word) => {
      if (this.settings.hotGold && word.hot) word.b.classList.add('is-gold');
      word.b.classList.remove('is-hot');
      word.hot = false;
      word.chars.forEach((char) => {
        // 清掉长音留下的逐字 scale/位移，避免退场时字形还在缩，
        // 也避免暗层与亮层的字宽不一致导致空格位移。
        char.b.style.transform = '';
        char.pulse = -1;
        char.glow = -1;
      });
    });
    window.setTimeout(() => {
      if (!line.root.classList.contains('is-active')) line.root.classList.remove('is-exiting');
    }, this.settings.exitMs);
  }

  /**
   * 逐字歌词：词容器 mask 扫白（--kf）、词按正弦抬起不回落、
   * 长音逐字 scale / 外张 / 辉光。
   */
  private paintKaraoke(index: number): void {
    const view = this.lines[index];
    if (!view || (view.words.length === 0 && view.subWords.length === 0)) return;
    const t = this.playhead;
    for (const word of view.words) this.paintWord(word, t);
    // 副句和主句共用同一套涂抹：只是时间线换成副句自己的。
    for (const word of view.subWords) this.paintWord(word, t);
  }

  /** 单个词的逐字进度：mask 扫白（--kf）、词按正弦抬起、长音逐字 scale / 外辉光。 */
  private paintWord(word: WordView, t: number): void {

      const duration = Math.max(1, word.dur);
      const p = clamp01((t - word.start) / duration);
      if (Math.abs(p - word.kf) > 0.0055) {
        // 未开唱的词把填充边界推到词外，避免每个字左侧漏出一点白。
        // 量化到 1% 步进：渐变里只有整数百分比会变，写值次数少一半以上，肉眼差不到 1% 词宽。
        word.b.style.setProperty('--kf', p > 0.005 ? String(Math.round(p * 100)) : '-1000');
        word.kf = p;
      }
      const liftEase = Math.sin(clamp01((t - word.start - 140) / Math.max(620, duration)) * Math.PI / 2);
      if (Math.abs(liftEase - word.lift) > 0.0008) {
        word.b.style.setProperty('--lift', liftEase.toFixed(4));
        word.lift = liftEase;
      }
      if (!word.long) return;

      // 长音：整词用金色高亮，保留脉冲/外张/辉光作为力度变化。
      const hot = t >= word.start - 40 && t <= word.end + 140;
      if (hot !== word.hot) {
        word.b.classList.toggle('is-hot', hot);
        word.hot = hot;
        // 金色一旦点亮就留在词上；退到后场保持金色，不再回白。
        if (hot && this.settings.hotGold) word.b.classList.add('is-gold');
      }
      for (const char of word.chars) {
        const elapsed = t - word.start - char.delay;
        const pulse = elapsed < word.attack
          ? cubicBezier(elapsed / word.attack, 0.2, 0.4, 0.58, 1)
          : 1 - cubicBezier((elapsed - word.attack) / word.release, 0.25, 0, 0.3, 1);
        const glow = clamp01(pulse) * word.glowAmount;
        if (Math.abs(pulse - char.pulse) > 0.0008) {
          const scale = 1 + pulse * word.scaleAmount;
          const shift = -pulse * 0.03 * word.motionAmount * char.offset;
          const transform = `translate3d(${shift.toFixed(4)}em, 0em, 0em) scale(${scale.toFixed(4)})`;
          char.b.style.transform = transform;
          char.pulse = pulse;
        }
        if (Math.abs(glow - char.glow) > 0.002) {
          char.b.style.setProperty('--kg', Math.max(0, glow).toFixed(3));
          char.glow = glow;
        }
      }
  }
  /** 前奏：句前三个白点逐个点亮。 */
  private paintLead(): void {
    const next = this.lines[this.active];
    if (!next) {
      this.lead.classList.remove('is-on');
      return;
    }
    const current = this.lines[this.active - 1];
    const lastWord = current ? current.line.words[current.line.words.length - 1] : undefined;
    const prevEnd = current ? (lastWord ? lastWord.endMs : current.startMs) : -1e9;
    const startAt = Math.max(prevEnd, next.startMs - 3000);
    const on = next.startMs - prevEnd >= 1200 && this.playhead >= startAt && this.playhead < next.startMs - 120;
    if (on !== this.leadOn) {
      this.leadOn = on;
      this.lead.classList.toggle('is-on', on);
    }
    if (!on) {
      if (this.leadRow.isConnected && !this.leadClosing && !this.leadRow.classList.contains('is-out')) {
        this.leadRow.classList.add('is-out');
        this.leadClosing = window.setTimeout(() => {
          this.leadRow.remove();
          this.leadRow.classList.remove('is-out');
          this.leadClosing = 0;
          this.measure();
          if (this.active >= 0) this.shiftTo(this.active);
        }, 560);
      }
      return;
    }
    if (!this.leadRow.isConnected) {
      const holder = this.lines[this.active];
      if (!holder) return;
      if (this.leadClosing) {
        window.clearTimeout(this.leadClosing);
        this.leadClosing = 0;
      }
      this.leadRow.classList.remove('is-out');
      this.leadRow.classList.add('is-in');
      this.track.insertBefore(this.leadRow, holder.root);
      this.measure();
      this.shiftToElement(this.leadRow, this.active);
      requestAnimationFrame(() => this.leadRow.classList.remove('is-in'));
    }
    if (this.lead.style.top !== '50%') this.lead.style.top = '50%';
    const win = Math.max(300, next.startMs - 120 - startAt);
    const lit = Math.max(1, Math.min(3, 1 + Math.floor((Math.max(0, this.playhead - startAt) / win) * 3)));
    // 三个点一首歌里最多亮三次，但这里原来每帧都 toggle 一遍（paintLead 每帧被调两次，
    // 换行那一帧就是 6 次 classList 操作 + 6 次样式失效）。记住上次亮的个数，只在变化时碰 DOM。
    if (lit !== this.leadLit) {
      this.leadLit = lit;
      this.leadDots.forEach((dot, i) => dot.classList.toggle('is-lit', i < lit));
    }
  }

  private ctlButton(svg: string, title: string, onClick: () => void): HTMLButtonElement {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'am-ctl';
    btn.title = title;
    btn.innerHTML = svg;
    let armed = false;
    btn.addEventListener('pointerdown', (event) => {
      if (event.button !== 0 && event.button !== -1) return;
      armed = true;
      onClick();
    });
    btn.addEventListener('click', () => {
      if (armed) {
        armed = false;
        return;
      }
      onClick();
    });
    return btn;
  }

  private bindVolume(bar: HTMLDivElement): void {
    // 只认 PointerEvent 时，窗口切换/指针捕获丢失会让单击完全没有反应；click 兜底。
    const apply = (event: { clientX: number }): void => {
      const rect = bar.getBoundingClientRect();
      const ratio = clamp01((event.clientX - rect.left) / Math.max(1, rect.width));
      setVolume(ratio);
    };
    let dragging = false;
    let moved = false;
    let downAt = 0;
    bar.addEventListener('pointerdown', (event) => {
      bar.setPointerCapture(event.pointerId);
      dragging = true;
      moved = false;
      downAt = event.clientX;
      // 按下就落音量：即使 pointerup 被宿主窗口切换吃掉，单击也一定有反馈。
      apply(event);
    });
    bar.addEventListener('pointermove', (event) => {
      if (!dragging || !bar.hasPointerCapture(event.pointerId)) return;
      if (!moved && Math.abs(event.clientX - downAt) < 2) return;
      moved = true;
      if (this.volumeGlideTimer) window.clearTimeout(this.volumeGlideTimer);
      this.volumeGlideTimer = 0;
      bar.classList.remove('is-gliding');
      bar.classList.add('is-dragging');
      apply(event);
    });
    bar.addEventListener('pointerup', (event) => {
      if (!dragging) return;
      dragging = false;
      bar.classList.remove('is-dragging');
      if (!moved) {
        // 点击短暂缓动；第二次点击会从当前宽度接续，拖动则在首个移动帧关掉过渡。
        if (this.volumeGlideTimer) window.clearTimeout(this.volumeGlideTimer);
        bar.classList.add('is-gliding');
        apply(event);
        this.volumeGlideTimer = window.setTimeout(() => {
          this.volumeGlideTimer = 0;
          bar.classList.remove('is-gliding');
        }, 220);
      } else {
        apply(event);
      }
    });
    bar.addEventListener('pointercancel', () => {
      dragging = false;
      if (this.volumeGlideTimer) window.clearTimeout(this.volumeGlideTimer);
      this.volumeGlideTimer = 0;
      bar.classList.remove('is-dragging');
      bar.classList.remove('is-gliding');
    });
    // pointer 事件被外层窗口命中测试/捕获打断时，click 仍会到；按同一坐标补一次。
    bar.addEventListener('click', (event) => {
      apply(event);
    });
  }

  private setQueue(open: boolean): void {
    if (open === this.queueOn) return;
    this.queueOn = open;
    this.root.classList.toggle('is-queue', open);
    document.body.classList.toggle('is-am-queue', open);
    this.queueBtn.classList.toggle('is-on', open);
    if (!open) return;
    // 旧的右下角浮层和这里的 .am-queue 是两套 DOM：同时展开会挡住队列、抢走滚轮，
    // 而且旧面板自身高度算错（.upnext-list 没吃到 flex 剩余高度）根本滚不动。
    this.upnextEl?.classList.remove('is-open');
    this.syncQueue(true);
  }

  /**
   * 队列同步。player 每 tick（约 25Hz）都会广播一次状态，
   * 这里先用引用比较挡住无意义的重建：队列没变就只挪高亮。
   */
  private syncQueue(reveal = false): void {
    if (!this.queueOn) return;
    const state = playerState();
    const queue: OnlineTrack[] = Array.isArray(state.queue) ? state.queue : [];
    const countText = `${queue.length} 首`;
    if (this.queueCount && this.queueCount.textContent !== countText) this.queueCount.textContent = countText;
    const same = queue.length === this.queueRef.length
      && queue.every((item, index) => item === this.queueRef[index]);
    if (!same) {
      this.queueRef = queue.slice();
      this.paintQueueList();
    }
    if (!same || state.index !== this.queueActiveIndex) {
      this.queueActiveIndex = state.index;
      this.paintQueueActive(state.index);
    }
    if (reveal) window.requestAnimationFrame(() => this.revealQueueActive());
  }

  private paintQueueList(): void {
    const queue = this.queueRef;
    // 先记住用户看到的位置：下面 append 会把行从滚动容器里搬走，scrollTop 会先被浏览器夹一次。
    const keep = this.queueList.scrollTop;
    const present = new Set<string>();
    const seen = new Map<string, number>();
    const frag = document.createDocumentFragment();
    queue.forEach((item, index) => {
      const identity = `${item.source}:${item.id}`;
      const nth = seen.get(identity) ?? 0;
      seen.set(identity, nth + 1);
      const key = `${identity}#${nth}`;
      present.add(key);
      let view = this.queueRows.get(key);
      if (!view) {
        view = this.buildQueueRow();
        this.queueRows.set(key, view);
      }
      view.row.dataset.index = String(index);
      const coverUrl = onlineArtwork(item, 240);
      if (view.cover.dataset.src !== coverUrl) {
        view.cover.dataset.src = coverUrl;
        view.cover.classList.remove('is-fail');
        if (coverUrl) view.cover.src = coverUrl;
        else view.cover.removeAttribute('src');
      }
      const title = item.title || '';
      if (view.name.textContent !== title) view.name.textContent = title;
      const artist = item.artist || '';
      if (view.artist.textContent !== artist) view.artist.textContent = artist;
      const duration = formatTime(item.durationMs || 0);
      if (view.dur.textContent !== duration) view.dur.textContent = duration;
      frag.append(view.row);
    });
    for (const [key, view] of this.queueRows) {
      if (present.has(key)) continue;
      view.row.remove();
      this.queueRows.delete(key);
    }
    this.queueList.replaceChildren(frag);
    // 重排或删歌时保持用户当前看的位置，不要按回当前播放曲。
    this.queueList.scrollTop = keep;
  }

  private buildQueueRow(): QueueRowView {
    const row = document.createElement('div');
    row.className = 'am-queue-row';
    row.draggable = false;
    // 按下只记录起点；松手时若几乎没移动才算「点了这一行」。
    // 原来按下就切歌，导致「按住拖动排序」会先把歌切走，排序根本没法用。
    let pressX = 0;
    let pressY = 0;
    let pressed = false;
    row.addEventListener('pointerdown', (event) => {
      row.draggable = true;
      pressed = true;
      pressX = event.clientX;
      pressY = event.clientY;
    });
    row.addEventListener('pointerup', (event) => {
      window.setTimeout(() => { row.draggable = false; }, 0);
      if (!pressed) return;
      pressed = false;
      const moved = Math.abs(event.clientX - pressX) + Math.abs(event.clientY - pressY);
      if (moved > 6) return;
      const at = Number(row.dataset.index);
      if (Number.isFinite(at)) playAtHard(at);
    });
    row.addEventListener('pointercancel', () => { pressed = false; row.draggable = false; });
    row.addEventListener('dragend', () => { pressed = false; row.draggable = false; });

    const cover = document.createElement('img');
    cover.className = 'am-queue-cover';
    cover.loading = 'lazy';
    cover.decoding = 'async';
    cover.alt = '';
    cover.addEventListener('error', () => cover.classList.add('is-fail'));
    cover.addEventListener('load', () => cover.classList.remove('is-fail'));

    const meta = document.createElement('div');
    meta.className = 'am-queue-meta';
    const name = document.createElement('div');
    name.className = 'am-queue-name';
    const artist = document.createElement('div');
    artist.className = 'am-queue-artist';
    meta.append(name, artist);

    const dur = document.createElement('div');
    dur.className = 'am-queue-dur';

    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'am-queue-del';
    del.title = '移出队列';
    del.textContent = '✕';
    // 下标在触发时读 dataset，行被复用/重排后闭包里的旧下标不会误删别的歌。
    del.addEventListener('pointerdown', (event) => {
      event.stopPropagation();
      const at = Number(row.dataset.index);
      if (Number.isFinite(at)) removeQueueItem(at);
    });

    row.append(cover, meta, dur, del);
    row.addEventListener('dragstart', (event) => {
      const at = Number(row.dataset.index);
      if (!Number.isFinite(at)) return;
      this.queueDragFrom = at;
      event.dataTransfer?.setData('text/plain', String(at));
    });
    row.addEventListener('dragover', (event) => {
      if (this.queueDragFrom < 0) return;
      event.preventDefault();
      row.classList.add('is-drop');
    });
    row.addEventListener('dragleave', () => row.classList.remove('is-drop'));
    row.addEventListener('drop', (event) => {
      event.preventDefault();
      row.classList.remove('is-drop');
      const at = Number(row.dataset.index);
      if (this.queueDragFrom < 0 || !Number.isFinite(at) || this.queueDragFrom === at) return;
      moveQueueItem(this.queueDragFrom, at);
      this.queueDragFrom = -1;
    });
    return { row, cover, name, artist, dur };
  }

  private paintQueueActive(index: number): void {
    const current = String(index);
    const prev = this.queueList.querySelector<HTMLElement>('.am-queue-row.is-on');
    if (prev) {
      if (prev.dataset.index === current) return;
      prev.classList.remove('is-on');
    }
    const next = this.queueList.querySelector<HTMLElement>(`.am-queue-row[data-index="${current}"]`);
    if (next) next.classList.add('is-on');
  }

  /** 展开队列时把当前曲带进视野；用户自己滚动之后不再打扰。 */
  private revealQueueActive(): void {
    const row = this.queueList.querySelector<HTMLElement>('.am-queue-row.is-on');
    if (!row) return;
    const listBox = this.queueList.getBoundingClientRect();
    const rowBox = row.getBoundingClientRect();
    if (rowBox.top >= listBox.top + 4 && rowBox.bottom <= listBox.bottom - 4) return;
    const offset = rowBox.top - listBox.top - Math.max(8, (listBox.height - rowBox.height) * 0.32);
    this.queueList.scrollTo({ top: Math.max(0, this.queueList.scrollTop + offset), behavior: 'smooth' });
  }

  private paintMode(): void {
    const mode = playerState().mode;
    this.repeatBtn.dataset.mode = mode;
    this.repeatBtn.classList.toggle('is-on', mode !== 'list');
    this.repeatBtn.title = mode === 'single' ? '单曲循环' : mode === 'shuffle' ? '随机播放' : '列表循环';
  }

  private paintPlayer(): void {
    const state = playerState();
    // innerHTML 每次都写 = 每帧把播放键里的 SVG 拆了重建，跟着样式/布局/重绘一起抖，
    // 而它就在毛玻璃封面上层。图标只有播放/暂停两态，翻转时才换。
    const playing = !!state.playing;
    if (playing !== this.lastIconPlaying) {
      this.lastIconPlaying = playing;
      this.playBtn.innerHTML = playing ? PAUSE_SVG : PLAY_SVG;
    }
    this.likeBtn.classList.toggle('is-on', !!state.liked);
    const volume = clamp01(state.volume);
    const volWidth = `${volume * 100}%`;
    if (volWidth !== this.lastVolWidth) {
      this.lastVolWidth = volWidth;
      this.volBar.style.setProperty('--vol-width', volWidth);
      this.volBar.classList.toggle('is-silent', volume <= 0.001);
    }
    this.paintMode();
  }

  private bindSeek(bar: HTMLDivElement): void {
    const ratioAt = (event: PointerEvent): number => {
      const rect = bar.getBoundingClientRect();
      return clamp((event.clientX - rect.left) / Math.max(1, rect.width), 0, 1);
    };
    let downAt = 0;
    let moved = false;
    bar.addEventListener('pointerdown', (event) => {
      if (!this.durationMs) return;
      event.preventDefault();
      this.seeking = true;
      downAt = event.clientX;
      moved = false;
      bar.setPointerCapture(event.pointerId);
    });
    bar.addEventListener('pointermove', (event) => {
      if (!this.seeking) return;
      if (!moved && Math.abs(event.clientX - downAt) < 4) return;
      if (!moved) {
        moved = true;
        bar.classList.add('is-dragging');
        bar.classList.remove('is-gliding');
        if (this.progressGlideTimer) window.clearTimeout(this.progressGlideTimer);
        this.progressGlideTimer = 0;
      }
      this.previewProgress(ratioAt(event));
    });
    const end = (event: PointerEvent): void => {
      if (!this.seeking) return;
      this.seeking = false;
      const ratio = ratioAt(event);
      if (this.durationMs) seek(clamp(ratio * this.durationMs - this.offsetMs, 0, this.durationMs));
      bar.classList.remove('is-dragging');
      if (!moved) {
        // 点击跳转保留短过渡；拖动时则直接跟手，连续点击可接续当前变换。
        if (this.progressGlideTimer) window.clearTimeout(this.progressGlideTimer);
        bar.classList.add('is-gliding');
        this.holdUntil = performance.now() + 340;
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            this.previewProgress(ratio);
          });
        });
        this.progressGlideTimer = window.setTimeout(() => {
          this.progressGlideTimer = 0;
          bar.classList.remove('is-gliding');
        }, 220);
      }
    };
    bar.addEventListener('pointerup', (event) => {
      end(event);
    });
    bar.addEventListener('pointercancel', () => {
      this.seeking = false;
      if (this.progressGlideTimer) window.clearTimeout(this.progressGlideTimer);
      this.progressGlideTimer = 0;
      bar.classList.remove('is-dragging');
      bar.classList.remove('is-gliding');
    });
  }

  private previewProgress(ratio: number): void {
    this.fillEl.style.transform = `scaleX(${ratio.toFixed(5)})`;
    this.knobEl.style.left = `${(ratio * 100).toFixed(2)}%`;
    this.setClock(this.curEl, formatTime(ratio * this.durationMs));
    this.setClock(this.remEl, '-' + formatTime((1 - ratio) * this.durationMs));
  }

  /**
   * 音质徽标：写「这首歌实际下发的解析度」，不再写死「高解析度无损」。
   * 数据来自宿主 /api/stream/info（quality/format/bitrate）+ 流头部探测（采样率/位深）。
   */
  private paintBadge(): void {
    const smart = this.smartActive;
    if (!this.badgeDirty && smart === this.lastBadgeSmart) return;
    this.badgeDirty = false;
    this.lastBadgeSmart = smart;
    const model = this.badgeModel();
    this.applyBadge(model, smart);
  }

  private badgeModel(): { text: string; spec: string; tier: string } {
    const track = this.currentTrack;
    if (!track) return { text: '待机', spec: '', tier: 'idle' };
    return track.source === 'local' ? this.localBadge(track) : this.onlineBadge(track);
  }

  private localBadge(track: OnlineTrack): { text: string; spec: string; tier: string } {
    const ext = /\.([a-z0-9]{2,5})(?:$|[?#])/i.exec(track.id)?.[1] ?? '';
    return { text: '本地音源', spec: ext.toUpperCase(), tier: 'local' };
  }

  private onlineBadge(track: OnlineTrack): { text: string; spec: string; tier: string } {
    const info = this.streamInfo;
    const probe = this.specCache.get(this.specKeyOf(track)) ?? null;
    const format = (probe?.container || info?.format || '').toLowerCase();
    const hostLabel = (info?.quality || '').trim();
    const bits = probe?.bits ?? 0;
    const rate = probe?.sampleRate ?? 0;
    const bitrate = probe?.bitrate || info?.bitrate || 0;
    const lossless = probe ? probe.lossless : /flac|wav|ape|alac|aiff|dsf|dff/.test(format) || hostLabel.includes('无损');
    if (lossless) {
      const hires = bits >= 24 || rate >= 88200;
      const parts: string[] = [];
      if (bits > 0) parts.push(`${bits}bit`);
      if (rate > 0) parts.push(this.rateText(rate));
      // 无损也报真实码率：整首字节数 ÷ 时长，没有就退回宿主给的值（若不像哨兵）
      const live = this.liveKey === this.specKeyOf(track) ? this.liveBps : 0;
      const losslessKbps = live
        ? Math.round(live / 1000)
        : probe?.bitrate
          ? Math.round(probe.bitrate / 1000)
          : info?.bitrate && info.bitrate < 999000
            ? Math.round(info.bitrate / 1000)
            : 0;
      if (losslessKbps > 0) parts.push(`${losslessKbps}kbps`);
      if (!parts.length) parts.push(format ? format.toUpperCase() : info?.format ? info.format.toUpperCase() : '');
      return { text: hires ? '高解析度无损' : '无损', spec: parts.join(' · '), tier: hires ? 'hires' : 'lossless' };
    }
    if (bitrate >= 256000) return { text: '高品质', spec: `${Math.round(bitrate / 1000)}kbps`, tier: 'high' };
    if (bitrate > 0) return { text: '标准音质', spec: `${Math.round(bitrate / 1000)}kbps`, tier: 'std' };
    if (hostLabel) return { text: hostLabel, spec: format.toUpperCase(), tier: 'std' };
    return { text: '音源解析中', spec: '', tier: 'idle' };
  }

  private rateText(rate: number): string {
    const khz = rate / 1000;
    return `${Number.isInteger(khz) ? khz : khz.toFixed(1)}kHz`;
  }

  /** 每 2 秒按当前播放位置取一小段流，算这一段的瞬时码率；暂停/本地曲不动。 */
  private maybeProbeLive(
    track: OnlineTrack | null,
    playing: boolean,
    positionMs: number,
    durationMs: number,
  ): void {
    if (!track || track.source === 'local' || !playing || this.liveBusy) return;
    const now = performance.now();
    if (now - this.liveAt < 4000) return;
    const key = this.specKeyOf(track);
    const spec = this.specCache.get(key);
    if (!spec?.totalBytes || !spec.sampleRate || !(durationMs > 0)) return;
    let url = '';
    try {
      url = streamUrl(track);
    } catch {
      return;
    }
    const total = spec.totalBytes;
    const offset = Math.max(0, Math.min(total - 1, Math.floor((total * positionMs) / durationMs)));
    this.liveAt = now;
    this.liveBusy = true;
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 6000);
    probeLiveBitrate(url, offset, spec.sampleRate, spec.container, controller.signal)
      .then((bps) => {
        if (!bps || this.disposed) return;
        if (!this.currentTrack || this.specKeyOf(this.currentTrack) !== key) return;
        // 轻微平滑，避免每秒几十上百 kbps 的抖动；显示值一变就重画
        const smoothed = this.liveKey === key
          ? Math.round(this.liveBps * 0.55 + bps * 0.45)
          : bps;
        const changed = this.liveKey !== key
          || Math.round(smoothed / 1000) !== Math.round(this.liveBps / 1000);
        this.liveKey = key;
        this.liveBps = smoothed;
        if (changed) {
          this.badgeDirty = true;
          this.paintBadge();
        }
      })
      .catch(() => undefined)
      .finally(() => {
        window.clearTimeout(timer);
        this.liveBusy = false;
      });
  }

  private specKeyOf(track: OnlineTrack): string {
    return `${track.source}:${track.id}:${qualityForSource(track.source)}`;
  }

  /** online 端点就绪/切换后重试当前曲的流规格探测，补齐首次打开背景时缺的位深与码率。 */
  private retrySpecs(): void {
    for (const [key, spec] of this.specCache) {
      if (!spec) this.specCache.delete(key);
    }
    if (this.disposed || !onlineReady()) return;
    const track = this.currentTrack;
    if (!track || track.source === 'local') return;
    this.liveKey = '';
    this.liveBps = 0;
    this.ensureSpec(track);
    this.badgeDirty = true;
    this.paintBadge();
  }

  /** 读一次流头部补齐采样率/位深；读不到就回落到宿主字段，不阻塞界面。 */
  private ensureSpec(track: OnlineTrack): void {
    const key = this.specKeyOf(track);
    if (this.specCache.has(key) || this.specPending.has(key)) return;
    if (!onlineReady()) return;
    this.specPending.add(key);
    let url = '';
    try {
      url = streamUrl(track);
    } catch {
      this.specPending.delete(key);
      return;
    }
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 8000);
    probeStreamSpec(url, controller.signal, track.durationMs)
      .then((spec) => this.specCache.set(key, spec))
      .catch(() => this.specCache.set(key, null))
      .finally(() => {
        window.clearTimeout(timer);
        this.specPending.delete(key);
        if (this.disposed || !this.currentTrack) return;
        if (this.specKeyOf(this.currentTrack) !== key) return;
        this.badgeDirty = true;
        this.paintBadge();
      });
  }

  /**
   * 徽标换字三件套：出场（旧字上移淡出）→ 换字 → 入场（下方淡入上浮）。
   * 连续切歌时用 token 打断：旧动画直接作废，只认最后一次。
   */
  private applyBadge(model: { text: string; spec: string; tier: string }, smart: boolean): void {
    for (const tier of ['hires', 'lossless', 'high', 'std', 'local', 'idle']) {
      this.badgeEl.classList.toggle(`is-${tier}`, model.tier === tier);
    }
    this.badgeEl.classList.toggle('is-smart', smart);
    if (model.text !== this.badgeText) {
      const el = this.badgeTextEl;
      const token = ++this.badgeSwapToken;
      const first = this.badgeText.length === 0;
      this.badgeText = model.text;
      el.getAnimations().forEach((anim) => anim.cancel());
      if (first) {
        el.textContent = model.text;
        el.animate(
          [{ opacity: 0, transform: 'translateY(5px)' }, { opacity: 1, transform: 'translateY(0)' }],
          { duration: 260, easing: 'cubic-bezier(.2,.9,.2,1)' },
        );
      } else {
        const out = el.animate(
          [{ opacity: 1, transform: 'translateY(0)' }, { opacity: 0, transform: 'translateY(-4px)' }],
          { duration: 130, easing: 'ease-in', fill: 'forwards' },
        );
        out.onfinish = () => {
          if (token !== this.badgeSwapToken) return;
          out.cancel();
          el.textContent = model.text;
          el.animate(
            [{ opacity: 0, transform: 'translateY(5px)' }, { opacity: 1, transform: 'translateY(0)' }],
            { duration: 240, easing: 'cubic-bezier(.2,.9,.2,1)' },
          );
        };
      }
    }
    if (model.spec !== this.badgeSpec) {
      this.badgeSpec = model.spec;
      // 码率单独拆出来：固定部分（24bit · 44.1kHz）走整行换字，数字走老虎机滚动
      const m = /^(.*?)(\d+)\s*kbps$/i.exec(model.spec);
      const prefix = m ? m[1] : model.spec;
      const digits = m ? m[2] : '';
      this.badgeSpecTextEl.textContent = prefix;
      this.badgeKbpsBoxEl.hidden = !m;
      if (m && digits !== this.badgeKbps) this.rollKbps(digits);
      const prefixChanged = prefix !== this.badgeSpecPrefix;
      this.badgeSpecPrefix = prefix;
      if (model.spec && prefixChanged) {
        this.badgeSpecEl.animate(
          [{ opacity: 0, transform: 'translateX(-3px)' }, { opacity: 1, transform: 'translateX(0)' }],
          { duration: 220, easing: 'ease-out' },
        );
      }
    }
    this.badgeSpecEl.classList.toggle('is-smart', smart);
  }

  private paintProgress(): void {
    if (this.seeking || performance.now() < this.holdUntil) return;
    const ratio = this.durationMs > 0 ? clamp01(this.playhead / this.durationMs) : 0;
    // 0.02% 一档：进度条 1000px 宽时是 0.2px，肉眼分配不出；
    // 但能把「每帧都写 fill 的 transform + knob 的 left」降到大约每 7 帧一次
    // （knob 的 left 是布局属性，写一次就要重排那个节点）。
    const stepped = Math.round(ratio * 5000) / 5000;
    const pct = `${(stepped * 100).toFixed(2)}%`;
    // 每帧都写会持续标脏布局；只在百分比真的变了（0.02%）时写。
    if (pct !== this.lastProgressPct) {
      this.lastProgressPct = pct;
      this.fillEl.style.transform = `scaleX(${stepped.toFixed(5)})`;
      this.knobEl.style.left = pct;
    }
    const second = Math.floor(this.playhead / 1000);
    if (second !== this.lastSecond) {
      this.lastSecond = second;
      this.setClock(this.curEl, formatTime(this.playhead));
      this.setClock(this.remEl, '-' + formatTime(Math.max(0, this.durationMs - this.playhead)));
    }
  }

  private measure(): void {
    const h = this.clip.clientHeight || 520;
    this.clipHeight = h;
    this.topSpacer.style.height = `${(h * this.settings.activeRatio).toFixed(2)}px`;
    this.bottomSpacer.style.height = `${(h * (1 - this.settings.activeRatio)).toFixed(2)}px`;
    this.lines.forEach((line) => {
      line.top = line.root.offsetTop;
      line.height = line.root.offsetHeight;
    });
  }

  private onResize(): void {
    if (this.disposed || !this.lines.length) return;
    this.measure();
    this.shiftTo(this.active >= 0 ? this.active : 0);
  }


  dispose(): void {
    // 不再把 .upnext 追加回 playerbarWrap：它在创建顺序上是「播放条 → 队列 → 快捷设置」，
    // 追加到末尾会让队列和快捷设置互换位置。AM 自己用 .am-queue，不需要搬这个节点。
    if (this.queueOn) this.setQueue(false);
    document.body.classList.remove('is-am-open', 'is-am-queue');
    this.disposed = true;
    this.offOnline?.();
    this.offOnline = null;
    if (this.progressGlideTimer) window.clearTimeout(this.progressGlideTimer);
    this.progressGlideTimer = 0;
    if (this.volumeGlideTimer) window.clearTimeout(this.volumeGlideTimer);
    this.volumeGlideTimer = 0;
    this.stopLoop();
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.offTransparency();
    const host = this.root.parentElement;
    if (host?.classList.contains('ts-preview-stage')) host.classList.remove('is-lyric-transparent');
    this.root.classList.remove('is-lyric-transparent');
    this.root.remove();
    this.lines = [];
  }
}
