/** 网页端回退启动画面：与宿主原生 WelcomeView 同款的「直接打字」欢迎页。
 *  桌面端由宿主注入 window.ziluxNativeSplash 走原生页；这里只在没有原生宿主时显示。 */

import { h } from './dom';

export interface WebSplashHandle {
  el: HTMLDivElement;
  /** 动画自然播完时兑现（减少动效时立即兑现）。 */
  settled: Promise<void>;
  /** 立即定格到完成稿并停掉所有计时器。 */
  finish(): void;
}

// 与 WelcomeView.cs 的时间轴保持一致。
const TypeStartMs = 260;
const GreetingCharMs = 180;
const GreetingPauseMs = 260;
const CommaLeadMs = 100;
const NameCharMs = 66;
const NameTotalMaxMs = 420;
const SubtitleDelayMs = 120;
const SubtitleFadeMs = 280;
const BlinkLeadMs = 120;

const PALETTES = {
  dark: {
    paper: '#11131A', inkRgb: '246,245,241', mutedRgb: '181,186,199',
  },
  light: {
    paper: '#FCFBF9', inkRgb: '35,37,48', mutedRgb: '105,109,123',
  },
} as const;

function cleanInline(text: string | null | undefined): string | null {
  if (typeof text !== 'string') return null;
  // eslint-disable-next-line no-control-regex
  const cleaned = text.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').trim();
  return cleaned.length > 0 ? cleaned : null;
}

// 按时段给一组家常问候，每次启动随机挑一句，与 WelcomeView.cs 保持一致。
const GREETING_POOLS: string[][] = [
  ['夜深了', '夜深了呀', '夜深人静', '夜色正浓', '晚安之前'],
  ['早上好', '早安', '早上好呀', '新的一天', '晨光正好', '元气满满'],
  ['上午好', '上午好呀', '阳光正好', '状态在线', '顺顺利利'],
  ['中午好', '中午好呀', '午安', '小憩片刻', '暖暖阳光'],
  ['下午好', '下午好呀', '午后时光', '下午茶时间', '来杯咖啡'],
  ['晚上好', '晚上好呀', '辛苦一天了', '放松一下', '华灯初上'],
];

function greetingFor(hour: number): string {
  const period = hour < 5 ? 0 : hour < 9 ? 1 : hour < 11 ? 2 : hour < 14 ? 3 : hour < 18 ? 4 : 5;
  const pool = GREETING_POOLS[period];
  return pool[Math.floor(Math.random() * pool.length)];
}

function textElements(text: string): string[] {
  type SegmenterCtor = new (locale?: string, options?: { granularity: 'grapheme' }) => {
    segment(input: string): Iterable<{ segment: string }>;
  };
  const Segmenter = (Intl as unknown as { Segmenter?: SegmenterCtor }).Segmenter;
  if (Segmenter) return Array.from(new Segmenter(undefined, { granularity: 'grapheme' }).segment(text), (s) => s.segment);
  return Array.from(text);
}

export function createWebSplash(rawName: string, rawSubtitle: string): WebSplashHandle {
  const greeting = greetingFor(new Date().getHours());
  let name = cleanInline(rawName);
  if (name && name.toUpperCase() === 'ZILUX2') name = null;
  const subtitle = cleanInline(rawSubtitle);
  const title = name ? `${greeting}，${name}` : greeting;

  // ---- 时间轴 ----
  const greetingElements = textElements(greeting);
  const greetingTimes = greetingElements.map((_, i) => TypeStartMs + i * GreetingCharMs);
  const greetingEnd = greetingTimes.length > 0 ? greetingTimes[greetingTimes.length - 1] : TypeStartMs;

  const nameElements = name ? textElements(name) : [];
  const commaMs = greetingEnd + GreetingPauseMs;
  const nameTimes: number[] = [];
  let nameEndMs = greetingEnd + GreetingPauseMs;
  if (nameElements.length > 0) {
    const count = nameElements.length;
    const first = commaMs + CommaLeadMs;
    const total = Math.min(NameTotalMaxMs, count * NameCharMs);
    const interval = total / count;
    for (let i = 0; i < count; i++) nameTimes.push(first + i * interval);
    nameEndMs = nameTimes[nameTimes.length - 1];
  }
  const subtitleStartMs = nameEndMs + SubtitleDelayMs;
  const settledMs = subtitle ? subtitleStartMs + SubtitleFadeMs : nameEndMs;
  const blinkStartMs = nameEndMs + BlinkLeadMs;

  // ---- 调色与缩放 ----
  const palette = document.documentElement.dataset.theme === 'light' ? PALETTES.light : PALETTES.dark;

  const titleText = h('span', { class: 'splash-title-text' });
  const caret = h('span', { class: 'splash-caret' });
  const titleEl = h('span', { class: 'splash-title is-empty' }, titleText, caret);
  const line = h('div', { class: 'splash-line' }, titleEl);
  const sub = subtitle ? h('div', { class: 'splash-sub', text: subtitle }) : null;
  const el = h('div', { class: 'splash', role: 'img', 'aria-label': title }, line, sub);

  el.style.setProperty('--splash-paper', palette.paper);
  el.style.setProperty('--splash-ink-rgb', palette.inkRgb);
  el.style.setProperty('--splash-muted-rgb', palette.mutedRgb);

  const updateScale = (): void => {
    const scale = Math.min(1.15, Math.max(0.85, Math.min(window.innerWidth / 1000, window.innerHeight / 630)));
    el.style.setProperty('--k', scale.toFixed(4));
  };
  updateScale();
  window.addEventListener('resize', updateScale);

  // ---- 行为 ----
  let timers: number[] = [];
  let settledResolve: () => void = () => {};
  const settled = new Promise<void>((resolve) => { settledResolve = resolve; });
  let finished = false;

  const clearTimers = (): void => {
    for (const id of timers) window.clearTimeout(id);
    timers = [];
  };

  const applyFinal = (): void => {
    if (finished) return;
    finished = true;
    clearTimers();
    window.removeEventListener('resize', updateScale);
    el.classList.add('is-static');
    titleText.textContent = title;
  };

  const reducedMotion = document.documentElement.classList.contains('reduce-motion')
    || window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (reducedMotion) {
    applyFinal();
    settledResolve();
    return { el, settled, finish: () => { applyFinal(); } };
  }

  // ---- 排程 ----
  type Step = { t: number; run: () => void };
  const steps: Step[] = [];
  const at = (t: number, run: () => void): void => { steps.push({ t, run }); };

  at(40, () => caret.classList.add('is-in'));
  for (let i = 0; i < greetingElements.length; i++) {
    const piece = greetingElements[i];
    at(greetingTimes[i], () => {
      titleEl.classList.remove('is-empty');
      titleText.textContent += piece;
    });
  }
  if (nameElements.length > 0) {
    at(commaMs, () => { titleText.textContent += '，'; });
    for (let i = 0; i < nameElements.length; i++) {
      const piece = nameElements[i];
      at(nameTimes[i], () => { titleText.textContent += piece; });
    }
  }
  at(blinkStartMs, () => caret.classList.add('is-blinking'));
  if (sub) at(subtitleStartMs, () => sub.classList.add('is-in'));

  steps.sort((a, b) => a.t - b.t);
  for (const step of steps) timers.push(window.setTimeout(step.run, step.t));
  timers.push(window.setTimeout(() => {
    clearTimers();
    window.removeEventListener('resize', updateScale);
    settledResolve();
  }, settledMs));

  return {
    el,
    settled,
    finish: () => {
      applyFinal();
      settledResolve();
    },
  };
}
