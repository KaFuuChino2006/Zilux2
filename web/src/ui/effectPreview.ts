import { h, fmtTime } from './dom';
import { lyricPreviewSong } from './lyricStage';
import { playerState } from './player';
import type { LumiereSongInput } from './lyricStage';

// Local time only. Enter at the player's position if the preview has the same
// song, then let pause, replay and scrubbing run without seeking real audio.
export function effectPreview(demo: LumiereSongInput, positiveOffset: 'delay' | 'advance' = 'delay') {
  const current = lyricPreviewSong();
  const previous = document.activeElement;
  const seek = h('input', { type: 'range', class: 'ts-range', min: 0, step: 1, 'aria-label': '预览进度' });
  const pause = h('button', { class: 'ts-btn', type: 'button', text: '暂停预览' });
  const restart = h('button', { class: 'ts-btn is-quiet', type: 'button', text: '重播' });
  const time = h('span', { class: 'ts-value' });
  const select = h('div', { class: 'ts-seg' });
  const head = h(
    'div',
    { class: 'ts-preview-head' },
    h('div', { class: 'ts-preview-label', text: '实时预览' }),
    current ? select : h('span', { class: 'ts-preview-hint', text: '示例歌词' }),
  );
  const bar = h('div', { class: 'world-transport' }, pause, restart, seek, time);
  let song = current ?? demo,
    start = 0,
    end = 1,
    position = 0,
    playing = true,
    last = 0,
    frame = 0,
    closed = false;
  let paint: ((ms: number, playing: boolean) => void) | undefined;
  let change: ((input: LumiereSongInput) => void) | undefined;
  let title: HTMLElement | null = null,
    effect = '';
  function render() {
    const text = fmtTime(position) + ' / ' + fmtTime(end);
    if (time.textContent !== text) time.textContent = text;
    seek.value = String(position);
    paint?.(position, playing);
  }
  function choose(next: LumiereSongInput) {
    song = next;
    // Match each stage's interpretation of a positive lyric offset.
    const rawOffset = Number.isFinite(song.lyricOffsetMs) ? song.lyricOffsetMs : 0;
    const shift = positiveOffset === 'advance' ? -rawOffset : rawOffset;
    start = song === demo ? 0 : Math.max(0, (song.lines[0]?.timeMs ?? 0) + shift - 500);
    const final = song.lines.at(-1);
    const rawEnd = song.durationMs || (final?.timeMs ?? 0) + (final?.durationMs || 3200) + shift;
    end = Math.max(start + 1000, Number.isFinite(rawEnd) ? rawEnd : start + 4000);
    const state = playerState();
    position = next === current && state.positionMs >= start && state.positionMs < end - 500 ? state.positionMs : start;
    last = 0;
    seek.max = String(end);
    if (title) title.textContent = effect + ' · ' + (next === current ? next.title : '示例歌词');
    select.querySelectorAll('button').forEach((b, i) => {
      const on = i === 0 ? next === current : next === demo;
      b.classList.toggle('is-on', on);
      b.setAttribute('aria-pressed', String(on));
    });
    change?.(next);
    render();
  }
  if (current)
    for (const source of [current, demo]) {
      const button = h('button', {
        class: 'ts-seg-btn',
        type: 'button',
        text: source === demo ? '示例歌词' : '当前歌曲',
      });
      button.onclick = () => choose(source);
      select.append(button);
    }
  function play(next: boolean) {
    playing = next;
    last = 0;
    pause.textContent = playing ? '暂停预览' : '继续预览';
    render();
  }
  seek.oninput = () => {
    last = 0;
    position = seek.valueAsNumber;
    render();
  };
  pause.onclick = () => play(!playing);
  restart.onclick = () => {
    position = start;
    play(true);
  };
  choose(song);
  function tick(now: number) {
    if (closed) return;
    frame = requestAnimationFrame(tick);
    if (document.hidden) {
      last = 0;
      return;
    }
    if (playing) {
      position += last ? Math.min(120, now - last) : 0;
      if (position >= end) position = start + ((position - end) % (end - start));
      render();
    }
    last = now;
  }
  return {
    get song() {
      return song;
    },
    get position() {
      return position;
    },
    get playing() {
      return playing;
    },
    redraw: render,
    mount(
      root: HTMLElement,
      onSong: (song: LumiereSongInput) => void,
      onFrame?: (ms: number, playing: boolean) => void,
    ) {
      const col = root.querySelector<HTMLElement>('.ts-preview-col')!;
      const stage = col.querySelector<HTMLElement>('.ts-preview-stage,.am-set-frame')!;
      const panel = root.querySelector<HTMLElement>('.ts-panel')!;
      effect = panel.querySelector('.sheet-title')!.textContent!.replace(/设置$/, '');
      panel.setAttribute('role', 'dialog');
      panel.setAttribute('aria-label', effect + '设置');
      panel.setAttribute('aria-modal', 'true');
      title = root.querySelector('.lp-head-song');
      root.classList.add('effect-sheet');
      col.querySelector('.ts-preview-head,.ts-preview-label')?.remove();
      col.prepend(head);
      stage.after(bar);
      col.querySelector('.ts-preview-note')?.remove();
      change = onSong;
      paint = onFrame;
      choose(song);
      if (!closed) frame = requestAnimationFrame(tick);
      root.querySelector<HTMLElement>('.ts-head .icon-btn')?.focus({ preventScroll: true });
    },
    dispose() {
      closed = true;
      cancelAnimationFrame(frame);
      change = undefined;
      paint = undefined;
      if (previous instanceof HTMLElement) previous.focus({ preventScroll: true });
    },
  };
}
