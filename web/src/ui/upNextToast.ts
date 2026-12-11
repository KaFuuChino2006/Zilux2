import { onlineArtwork } from '../online/artwork';
import { MOTION, play } from './motion';
import type { OnlineTrack } from '../online/types';
import { h } from './dom';
import { getTransitionTarget, type PlayerState } from './player';

/**
 * 顶部「正在播放 / 即将播放」预告条（单框形态）。
 *
 *   - 一个玻璃胶囊里始终只有一份内容：预告阶段显示「即将播放」的下一首 + 倒计时；
 *   - 无缝衔接（B 版 Phase 1）淡化进行中时，同一框内改为「正在无缝过渡到」下一首，
 *     进度条显示淡化进度、隐藏倒计时；手动切歌 / 单曲循环的短过渡同样走这个形态；
 *   - 优先级：淡化进行中 > 「正在播放」停留。界面在淡化一开始就换到下一首，
 *     所以这段时间不能再弹「正在播放」把过渡条盖住；淡化结束后才切回「正在播放」停留；
 *   - 切歌后同一个框内切换为「正在播放」并展示新歌曲，约 2.6 秒后收起；
 *   - 内容切换使用淡入淡出，倒计时数字用透明度渐变（不做弹跳）；
 *   - 点击框（预告阶段）立即切到下一首。
 */

export interface UpNextToastHandle {
  readonly element: HTMLDivElement;
  update(state: PlayerState): void;
  dispose(): void;
}

const LEAD_MS = 8_000;
const MIN_REMAIN_MS = 250;
const LINGER_MS = 2_600;
/** 框内内容切换的淡出/写入时序。 */
const SWAP_OUT_MS = 130;

type ToastLabel = '即将播放' | '正在播放' | '正在无缝过渡到';
type ToastPhase = 'hidden' | 'preview' | 'current' | 'transition';

/** 交叉淡化进行中的快照（由 crossfadeDeck 挂在 window.__ziluxCrossfade 上）。 */
interface CrossfadeSnapshotLike {
  phase?: string;
  progress?: number;
  nextTitle?: string;
}

const readCrossfadeSnapshot = (): CrossfadeSnapshotLike | null => {
  const holder = window as unknown as {
    __ziluxCrossfade?: { snapshot?: () => CrossfadeSnapshotLike | null };
  };
  const bridge = holder.__ziluxCrossfade;
  return bridge && typeof bridge.snapshot === 'function' ? bridge.snapshot() : null;
};

export function createUpNextToast(onSkip: () => void): UpNextToastHandle {
  const cover = h('img', { class: 'unt-cover', alt: '' }) as HTMLImageElement;
  const coverWrap = h('div', { class: 'unt-cover-wrap' }, cover);
  const kicker = h('div', { class: 'unt-kicker', text: '即将播放' });
  const title = h('div', { class: 'unt-title' });
  const meta = h('div', { class: 'unt-meta' });
  const text = h('div', { class: 'unt-text' }, kicker, title, meta);
  const main = h('div', { class: 'unt-main' }, coverWrap, text);
  const seconds = h('div', { class: 'unt-seconds', text: '' });
  const unit = h('span', { class: 'unt-unit', text: '秒后切换' });
  const count = h('div', { class: 'unt-count' }, seconds, unit);
  const fill = h('i', { class: 'unt-progress-fill' });
  const progress = h('div', { class: 'unt-progress' }, fill);
  const element = h('div', { class: 'upnext-toast' }, main, count, progress);
  element.setAttribute('role', 'status');
  element.setAttribute('aria-live', 'polite');
  element.setAttribute('aria-hidden', 'true');

  let visible = false;
  let lastState: PlayerState | null = null;
  let lastTrackKey = '';
  let lastPreviewKey = '';
  let lingerUntil = 0;
  let phase: ToastPhase = 'hidden';
  let secondsTarget = '';
  let secondsTimer = 0;
  let swapTimer = 0;
  let kickerTimer = 0;
  let currentSrc = '';
  let contentKey = '';
  let lastTransitionKey = '';
  /**
   * 过渡进度条不能只靠 200ms 的定时器刷新：每次跳 20% 再等下一帧，
   * 看起来就是一格一格的。这里在过渡期间单独用 rAF 读快照，跟音频时钟同频。
   */
  let progressRaf = 0;
  let progressShown = 0;

  const trackKeyOf = (state: PlayerState): string =>
    state.track ? `${state.track.source}:${state.track.id}` : '';

  /**
   * 进度用 transform 而不是 width：胶囊带 backdrop-filter，逐帧改 width 会每帧
   * 触发整块毛玻璃重新布局/重绘，哪怕逻辑是 60fps，画面也会一跳一跳。
   */
  const setFill = (value: number): void => {
    const clamped = Math.min(1, Math.max(0, value));
    fill.style.transform = `scaleX(${clamped.toFixed(4)})`;
  };

  const stopProgressLoop = (): void => {
    if (progressRaf) {
      cancelAnimationFrame(progressRaf);
      progressRaf = 0;
    }
  };

  const startProgressLoop = (initial: number): void => {
    if (progressRaf) return;
    progressShown = initial;
    let last = performance.now();
    const step = (now: number): void => {
      progressRaf = 0;
      if (phase !== 'transition') return;
      const snap = readCrossfadeSnapshot();
      if (!snap || snap.phase !== 'fading') return;
      const target = Math.min(1, Math.max(0, snap.progress ?? 0));
      // 快照本身约 25ms 更新一次，直接写会变成 40fps 的台阶；这里按帧追一点，
      // 既保留真实进度，又把台阶抹平（不改变过渡总时长）。
      const dt = Math.min(64, Math.max(1, now - last));
      last = now;
      const k = 1 - Math.exp(-dt / 42);
      progressShown += (target - progressShown) * k;
      if (Math.abs(target - progressShown) < 0.0005) progressShown = target;
      setFill(progressShown);
      progressRaf = requestAnimationFrame(step);
    };
    progressRaf = requestAnimationFrame(step);
  };

  const setPhase = (nextPhase: ToastPhase): void => {
    if (phase === nextPhase) return;
    phase = nextPhase;
    if (nextPhase !== 'transition') stopProgressLoop();
    element.classList.toggle('is-preview', nextPhase === 'preview');
    element.classList.toggle('is-current', nextPhase === 'current');
    element.classList.toggle('is-transition', nextPhase === 'transition');
    element.setAttribute(
      'aria-label',
      nextPhase === 'current'
        ? '正在播放'
        : nextPhase === 'preview'
          ? '即将播放下一首'
          : nextPhase === 'transition'
            ? '正在无缝过渡到下一首'
            : '',
    );
    if (nextPhase !== 'preview') {
      setFill(0);
      window.clearTimeout(secondsTimer);
      seconds.classList.remove('is-fading');
      seconds.textContent = '';
      secondsTarget = '';
    }
  };

  const setSeconds = (value: string): void => {
    if (value === secondsTarget) return;
    secondsTarget = value;
    window.clearTimeout(secondsTimer);
    seconds.classList.add('is-fading');
    secondsTimer = window.setTimeout(() => {
      seconds.textContent = value;
      seconds.classList.remove('is-fading');
    }, 150);
  };

  const setVisible = (nextVisible: boolean): void => {
    if (visible === nextVisible) return;
    visible = nextVisible;
    element.classList.toggle('is-visible', nextVisible);
    element.setAttribute('aria-hidden', nextVisible ? 'false' : 'true');
    // 浮层带 translate(-50%) 定位，通用 enter/leave 会对不齐：这里给自带关键帧，
    // 但打断语义仍由 motion.play 的 running 记账保证（同一元素只留一条）。
    const base = ' translateX(-50%)';
    void play(
      element,
      nextVisible
        ? [
            { opacity: 0, transform: `translate3d(0, -14px, 0) scale(.985)${base}` },
            { opacity: 1, transform: `translate3d(0, 0, 0) scale(1)${base}` },
          ]
        : [
            { opacity: 1, transform: `translate3d(0, 0, 0) scale(1)${base}` },
            { opacity: 0, transform: `translate3d(0, -10px, 0) scale(.99)${base}` },
          ],
      { duration: nextVisible ? MOTION.fast : MOTION.fast, clear: false },
    );
  };

  /** 在同一个框内淡出→换内容→淡入，避免两个独立框并列。 */
  const swapContent = (track: OnlineTrack | null, label: ToastLabel): void => {
    if (!track) return;
    const key = `${label}:${track.source}:${track.id}`;
    if (key === contentKey) return;
    contentKey = key;
    window.clearTimeout(swapTimer);
    main.classList.add('is-swapping');
    swapTimer = window.setTimeout(() => {
      kicker.textContent = label;
      const artwork = onlineArtwork(track, 96);
      if (artwork !== currentSrc) {
        currentSrc = artwork;
        if (artwork.length > 0) cover.src = artwork;
        else cover.removeAttribute('src');
      }
      title.textContent = track.title || '未知歌曲';
      const album = (track.album ?? '').trim();
      meta.textContent = album.length > 0 ? `${track.artist || '未知歌手'} · ${album}` : track.artist || '未知歌手';
      main.classList.remove('is-swapping');
    }, SWAP_OUT_MS);
  };

  const upcoming = (state: PlayerState): OnlineTrack | null =>
    state.mode === 'list' ? state.queue[state.index + 1] ?? null : null;

  /** 只把 kicker 文案渐变过去（预告 → 正在播放时，标题/封面是同一个人，不需要整体重播动画）。 */
  const swapKicker = (label: ToastLabel): void => {
    if (kicker.textContent === label) return;
    window.clearTimeout(kickerTimer);
    kicker.classList.add('is-swapping');
    kickerTimer = window.setTimeout(() => {
      kicker.textContent = label;
      kicker.classList.remove('is-swapping');
    }, 140);
  };

  /** 无缝衔接淡化进行中：同一框内显示「正在无缝过渡到」+ 淡化进度，隐藏倒计时。 */
  const renderTransition = (snapshot: CrossfadeSnapshotLike, state: PlayerState): void => {
    // 手动切歌 / 单曲循环过渡时「下一首」不是队列里的下一项，改用 player 暴露的过渡目标。
    const next = getTransitionTarget() ?? upcoming(state);
    if (next) {
      const nextKey = `${next.source}:${next.id}`;
      lastTransitionKey = nextKey;
      // 预告阶段显示的就是这一首时，只把 kicker 从「即将播放」渐变过去，不重放整段换内容动画。
      if (nextKey === lastPreviewKey) swapKicker('正在无缝过渡到');
      else swapContent(next, '正在无缝过渡到');
    } else {
      const nextTitle = (snapshot.nextTitle ?? '').trim();
      if (kicker.textContent !== '正在无缝过渡到') swapKicker('正在无缝过渡到');
      if (nextTitle.length > 0 && title.textContent !== nextTitle) title.textContent = nextTitle;
      contentKey = `transition:${nextTitle}`;
    }
    setPhase('transition');
    const progress = Math.min(1, Math.max(0, snapshot.progress ?? 0));
    // 只在进入过渡/循环停掉时对齐一次；循环运行时由 rAF 自己追，不要再把显示值拽回快照。
    if (!progressRaf) {
      setFill(progress);
      startProgressLoop(progress);
    }
    setVisible(true);
  };

  const enterCurrent = (track: OnlineTrack | null, cameFromPreview: boolean): void => {
    setPhase('current');
    lingerUntil = Date.now() + LINGER_MS;
    if (!track) return;
    const key = `${track.source}:${track.id}`;
    if (cameFromPreview && key === lastPreviewKey) {
      // 预告的那首已经变成当前曲目：原地把「即将播放 + 倒计时」过渡成「正在播放」，不重放整体动画。
      swapKicker('正在播放');
      return;
    }
    if (key === lastTransitionKey) {
      // 无缝过渡的那首已经变成当前曲目：内容不变，只把 kicker 换回「正在播放」。
      swapKicker('正在播放');
      return;
    }
    swapContent(track, '正在播放');
  };

  const render = (state: PlayerState): void => {
    const crossfade = readCrossfadeSnapshot();
    const fading = crossfade !== null && crossfade.phase === 'fading';

    // 任意方式切歌（自动/手动）都展示一段「正在播放」；首次开始播放不弹出。
    const key = trackKeyOf(state);
    if (key !== lastTrackKey) {
      const hadTrack = lastTrackKey.length > 0;
      const fromPreview = phase === 'preview';
      lastTrackKey = key;
      // 淡化一开始就换轨的情况交给「正在无缝过渡到」接管，
      // 这里不能再插一段「正在播放」把过渡条与进度盖掉（两者会打架）。
      if (hadTrack && state.track && !fading) enterCurrent(state.track, fromPreview);
    }

    // 淡化进行中优先级最高：即便刚刚换轨，也保持过渡条可见。
    if (crossfade && fading) {
      renderTransition(crossfade, state);
      return;
    }

    if (phase === 'transition') {
      // 淡化刚结束：内容已经是下一首，只把 kicker 换回「正在播放」并停留一会儿。
      if (!state.track) {
        setPhase('hidden');
        setVisible(false);
        return;
      }
      enterCurrent(state.track, false);
    }

    if (phase === 'current') {
      if (Date.now() >= lingerUntil) {
        setPhase('hidden');
        setVisible(false);
        return;
      }
      setVisible(true);
      return;
    }

    const previewable =
      state.track && state.playing && !state.loading && state.mode === 'list' ? upcoming(state) : null;
    const remaining = state.durationMs - state.positionMs;
    if (!previewable || remaining > LEAD_MS) {
      setPhase('hidden');
      setVisible(false);
      return;
    }
    // 临近切歌（倒计时读秒结束）时保持同一框可见，等下一帧自然过渡到「正在播放」，
    // 不要先收起再弹出——那样会看起来像两次独立动画。
    if (remaining <= MIN_REMAIN_MS && visible) {
      // 读秒结束后不再显示「秒后切换」的单位文案：把倒计时行一起收起，只留曲目内容。
      setSeconds('');
      element.classList.remove('is-preview');
      return;
    }
    if (remaining <= MIN_REMAIN_MS) {
      setPhase('hidden');
      setVisible(false);
      return;
    }

    const previewKey = `${previewable.source}:${previewable.id}`;
    lastPreviewKey = previewKey;
    swapContent(previewable, '即将播放');
    setPhase('preview');
    setSeconds(String(Math.max(1, Math.ceil(remaining / 1000))));
    setFill(Math.min(1, Math.max(0, remaining / LEAD_MS)));
    setVisible(true);
  };

  const timer = window.setInterval(() => {
    if (lastState) render(lastState);
  }, 200);

  const click = (event: Event): void => {
    event.preventDefault();
    event.stopPropagation();
    if (phase === 'preview') onSkip();
  };
  element.addEventListener('click', click);
  element.addEventListener('pointerdown', (event) => event.stopPropagation());

  return {
    element,
    update(state: PlayerState): void {
      lastState = state;
      render(state);
    },
    dispose(): void {
      stopProgressLoop();
      window.clearInterval(timer);
      window.clearTimeout(secondsTimer);
      window.clearTimeout(swapTimer);
      window.clearTimeout(kickerTimer);
      element.remove();
    },
  };
}
