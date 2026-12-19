import { playbackPulse } from '../core/audioTap';
import { h, fmtTime } from './dom';
import { lyricPreviewSong } from './lyricStage';
import { onPlayer, playerState } from './player';
import { onLyricFont } from './lyricFont';
import { coverColorsOf, coverColorsOfUrl, type CoverColors } from './coverColors';
import type { LumiereSongInput } from './lyricStage';
import { usesCover, type CandyOptions } from './candySettings';
import type { PixelOptions } from './pixelSettings';
import type { SignalOptions } from './signalSettings';

import type { GalaxySettings } from './zhaixingSettings';
import type { Settings as SandglintSettings } from './sandglint/settings';
import type { MoonfallSettings } from './moonfallSettings';

type Effect =
  | { id: 'sandglint'; draft: SandglintSettings; sample: LumiereSongInput; cameraChanged: () => void }
  | { id: 'moonfall'; draft: MoonfallSettings; sample: LumiereSongInput }
  | { id: 'zhaixing'; draft: GalaxySettings; sample: LumiereSongInput }
  | { id: 'pixel'; draft: PixelOptions }
  | { id: 'signal'; draft: SignalOptions }
  | { id: 'candy'; draft: CandyOptions };
interface Preview {
  resize?(w: number, h: number): void;
  invalidate?(): void;
  needsFrame?(): boolean;
  draw(
    song: LumiereSongInput,
    ms: number,
    dt: number,
    cover: CoverColors | null,
    quiet: boolean,
    pulse: number,
    paused: boolean,
  ): void;
  dispose(): void;
}

async function loadScene(
  effect: Effect, stage: HTMLDivElement, signal: AbortSignal,
): Promise<(canvas: HTMLCanvasElement) => Preview | Promise<Preview>> {
  if (effect.id === 'signal') {
    const [{ createSignalWorld }, { signalScore }] = await Promise.all([
      import('./signalWorld.js'), import('./signalScore'),
    ]);
    return async (canvas) => {
      const world = await createSignalWorld(stage, canvas, signal);
      const { draft } = effect;
      let score: ReturnType<typeof signalScore> | undefined;
      let lastSong: LumiereSongInput | undefined, lastQuiet: boolean, chance: number, gap: number;
      return {
        resize: world.resize,
        needsFrame: world.needsFrame,
        dispose: world.dispose,
        invalidate() { score = undefined; },
        draw(song, ms, _dt, cover, quiet, pulse) {
          // Only the camera plan is baked into cues. Lights and CRT effects read the live draft.
          if (!score || lastSong !== song || lastQuiet !== quiet || chance !== draft.chance || gap !== draft.restMs) {
            score = signalScore(song, draft, quiet);
            lastSong = song;
            lastQuiet = quiet;
            chance = draft.chance;
            gap = draft.restMs;
          }
          world.draw(score(ms, pulse, cover));
        },
      };
    };
  }
  if (effect.id === 'sandglint') {
    const { createSandglintStage } = await import('./sandglintStage');
    return (canvas) => {
      const sand = createSandglintStage(effect.draft, effect.cameraChanged);
      canvas.replaceWith(sand.root);
      sand.activate();
      return {
        needsFrame: sand.needsFrame,
        draw(song, ms, _dt, colors, _quiet, pulse, freeze) {
          sand.update(ms, !freeze, song.lines, 0, song.title, colors, pulse);
        },
        dispose: sand.dispose,
      };
    };
  }
  if (effect.id === 'moonfall') {
    const { createMoonfallStage } = await import('./moonfallStage');
    return (canvas) => {
      const moon = createMoonfallStage(effect.draft);
      canvas.replaceWith(moon.root);
      moon.activate();
      return {
        needsFrame: moon.needsFrame,
        draw(song, ms, _dt, colors, _quiet, pulse, freeze) {
          moon.update(ms, !freeze, song.lines, 0, song.title, colors, pulse);
        },
        dispose: moon.dispose,
      };
    };
  }
  if (effect.id === 'zhaixing') {
    // The galaxy stage owns its orbit controls, font loading, cover and
    // WebGL fallback. Only supply the independent preview clock and draft.
    const { createZhaixingStage } = await import('./zhaixing');
    return (canvas) => {
      let clock = 0,
        paused = false,
        lastSong: LumiereSongInput | undefined;
      const galaxy = createZhaixingStage({
        settings: () => ({ ...effect.draft }),
        clock: () => clock,
        paused: () => paused,
      });
      canvas.replaceWith(galaxy.root);
      return {
        draw(song, ms, _dt, _colors, _quiet, _pulse, freeze) {
          clock = ms;
          paused = freeze;
          if (song !== lastSong) {
            galaxy.setSong(song);
            if (!lastSong) galaxy.activate();
            lastSong = song;
          }
        },
        dispose: () => galaxy.dispose(),
      };
    };
  }
  if (effect.id === 'pixel') {
    const { pixelWorld } = await import('./pixelWorld');
    return (canvas) => {
      const world = pixelWorld(canvas);
      return { ...world, draw(song, ms, _dt, _cover, quiet, pulse) {
        world.draw(song, ms, effect.draft, pulse, quiet);
      }};
    };
  }
  if (effect.id === 'candy') {
    const { candyWorld } = await import('./candyWorld');
    return (canvas) => {
      const world = candyWorld(canvas);
      return {
        resize: world.resize,
        invalidate: world.clear,
        dispose: world.dispose,
        draw(song, ms, _dt, cover, quiet, pulse) {
          world.draw(song, ms, effect.draft, pulse, quiet, usesCover(effect.draft) ? cover : null);
        },
      };
    };
  }
  throw new Error('未知的歌词预览类型');
}

function sample(id: 'pixel' | 'candy' | 'signal'): LumiereSongInput {
  const lyrics =
    id === 'pixel'
      ? ['穿|过|橘色|的|海', '风|吹起|小小的|帆', '跳|跳|跳|向云端', '听|森林|轻轻|呼吸', '星星|落在|水面上', 'Run |into |the |night', '雨|点亮了|整座|城市', '让|月光|带我|回家', '我们|追着|风|穿过|天边|最后|一抹|绚烂的|晚霞', '一路|奔向|更远的|星海']
      : id === 'candy'
      ? ['把|重力|关掉', 'Float |away', '星光|绕着|你|旋转', '跳|一下', '转|一圈', '向|上飞', '慢慢|慢慢|升空', 'Weightless', '我们|悬在|银河里']
      : ['光|穿过|夜|空', '听见|远处|传来|回声', '把|频道|调到|午夜', '一闪', '一瞬', '又亮起', '霓虹|沿着|街角|流动', '我们|在|光里|相遇'];
  // A rest after the opening line and three quick cuts let both camera
  // timing controls be previewed without loading a particular song.
  const spans = id === 'candy' ? [4400, 3200, 3200, 1000, 1100, 1200, 3200, 3200, 3200]
    : id === 'signal' ? [4000, 5200, 4100, 800, 800, 1200, 4200, 4400] : lyrics.map(() => 4200);
  let clock = 0;
  return {
    trackKey: id === 'signal' ? 'signal-stage' : id + '-settings-demo',
    title: id === 'pixel' ? '像素旅途' : id === 'candy' ? '糖果飞行' : '失真频道',
    artist: 'Zilux2',
    album: '',
    durationMs: spans.reduce((a, b) => a + b, 0),
    lyricOffsetMs: 0,
    lines: lyrics.map((line, i) => {
      const parts = line.split('|'),
        timeMs = clock,
        span = spans[i];
      clock += span;
      const at = (n: number) =>
        timeMs + (id === 'pixel' && i === 0 ? [0, 490, 1560, 2300, 2670, 4020][n] : id === 'candy' && i === 0 ? [0, 360, 1760, 2464][n] : Math.round((span * 0.77 * n) / parts.length));
      return {
        timeMs,
        text: parts.join(''),
        translation: '',
        durationMs: span,
        words: parts.map((text, j) => ({ text, startMs: at(j), endMs: at(j + 1) })),
      };
    }),
  };
}

// Follow the player while in sync. Transport actions detach only the preview.
export function worldPreview(effect: Effect) {
  const state = playerState();
  const current = lyricPreviewSong();
  const title = h('span');
  let live = state,
    anchor = performance.now(),
    linked = false;
  const offPlayer = onPlayer((value) => {
    live = value;
    anchor = performance.now();
  });
  const sameTrack = () => live.track?.id === state.track?.id && live.track?.source === state.track?.source;
  const demo =
    'sample' in effect
      ? { ...effect.sample, coverUrl: state.track?.cover || current?.coverUrl }
      : sample(effect.id);
  let song = current ?? demo;
  const canvas = h('canvas', { 'aria-label': '歌词预览' });
  const status = h('div', { class: 'world-preview-status', role: 'status', text: '正在加载预览…' });
  const stage = h('div', { class: 'ts-preview-stage' }, canvas, status);
  const seek = h('input', { class: 'ts-range', type: 'range', min: 0, step: 10, 'aria-label': '预览进度' });
  const time = h('span', { class: 'ts-value' });
  const pause = h('button', { type: 'button', class: 'ts-btn', text: '暂停预览' });
  const restart = h('button', { type: 'button', class: 'ts-btn is-quiet', text: '重播' });
  const source = h('div', { class: 'ts-seg' });
  const original = h('button', { type: 'button', class: 'ts-seg-btn', text: '当前歌曲' });
  const example = h('button', { type: 'button', class: 'ts-seg-btn', text: '示例歌词' });
  source.append(original, example);
  const cameraHint = h('div', { class: 'ts-preview-hint' });
  const column = h(
    'div',
    { class: 'ts-preview-col' },
    h(
      'div',
      { class: 'ts-preview-head' },
      h('div', { class: 'ts-preview-label', text: '实时预览' }),
      current ? source : h('span', { class: 'ts-preview-hint', text: '示例歌词' }),
    ),
    stage,
    h('div', { class: 'world-transport' }, pause, restart, seek, time),
    effect.id === 'sandglint' ? cameraHint : h('div', {
      class: 'ts-preview-hint',
      text:
        'sample' in effect
          ? '左键环视，中键或右键平移，滚轮缩放，双击复位。'
          : effect.id === 'signal'
            ? '拖动画面环视：左键旋转，中键或右键平移，滚轮缩放，双击复位。拖动预览不会改变歌曲进度。'
          : effect.id === 'pixel' ? '示例歌词约 34 秒处有连续长句。拖动预览不会改变歌曲进度。'
          : '拖动进度条检查换句和文字入场，预览不会改变歌曲进度。',
    }),
  );
  let world: Preview | undefined,
    frame = 0,
    last = 0,
    end = 0,
    start = 0,
    position = 0;
  let closed = false,
    playing = true,
    dirty = true,
    settleUntil = 0;
  let cover: CoverColors | null = null,
    requested = false;
  const quiet = matchMedia('(prefers-reduced-motion: reduce)');
  function update() {
    dirty = true;
    if (effect.id === 'sandglint') {
      const hint = effect.draft.cameraMode
        ? '跟随运镜：歌词落在沙面上，随 3D 镜头一起平移、推拉、环绕、轻摆；拖拽 / 滚轮可临时接管镜头，松手约 2.6 秒后回到跟随，双击立即恢复。切回「原有视角」即原来的 2D 屏幕歌词，可拖拽 / 滚轮控制，双击复位。'
        : effect.draft.free
          ? '左键环视，中键或右键平移，滚轮缩放，双击恢复初始视角。'
          : '视角已锁定，可在「镜头」中调整角度或开启自由视角。';
      if (cameraHint.textContent !== hint) cameraHint.textContent = hint;
    }
    const needsCover = (effect.id === 'candy' && usesCover(effect.draft)) ||
      ((effect.id === 'signal' || effect.id === 'moonfall' || effect.id === 'sandglint') && effect.draft.followCover);
    if (!requested && needsCover) {
      requested = true;
      const load = state.track?.cover || ((effect.id === 'moonfall' || effect.id === 'sandglint') && state.track)
        ? coverColorsOf(state.track) : coverColorsOfUrl(current?.coverUrl);
      void load
        .then((colors) => {
          if (!closed) {
            cover = colors;
            update();
          }
        })
        .catch(() => {});
    }
  }
  function select(next: LumiereSongInput) {
    song = next;
    title.textContent = next === current ? next.title : '示例歌词';
    const first = next.lines.find((line) => line.text.trim());
    const final = next.lines.at(-1);
    // The original galaxy stage subtracts lyricOffsetMs itself. Leave
    // room for stars to travel toward the first cue on restart.
    const offset = effect.id === 'zhaixing' ? -next.lyricOffsetMs : next.lyricOffsetMs;
    const lead = effect.id === 'zhaixing' ? 2000 : 0;
    start = Math.max(0, (first?.timeMs ?? 0) - offset - lead);
    end = Math.max(start + 1000, next.durationMs || (final?.timeMs ?? 0) + (final?.durationMs || 3800) - offset);
    const usePlayer = next === current && sameTrack() && live.positionMs >= start && live.positionMs < end - 500;
    linked = usePlayer && live.playing && playing;
    position = usePlayer ? live.positionMs : start;
    seek.max = String(end);
    for (const [btn, on] of [
      [original, next === current],
      [example, next === demo],
    ] as const) {
      btn.classList.toggle('is-on', on);
      btn.setAttribute('aria-pressed', String(on));
    }
    last = 0;
    update();
  }
  original.onclick = () => {
    if (current) select(current);
  };
  example.onclick = () => select(demo);
  seek.oninput = () => {
    linked = false;
    position = seek.valueAsNumber;
    last = 0;
    update();
  };
  restart.onclick = () => {
    linked = false;
    playing = true;
    pause.textContent = '暂停预览';
    position = start;
    last = 0;
    update();
  };
  pause.onclick = () => {
    linked = false;
    playing = !playing;
    pause.textContent = playing ? '暂停预览' : '继续预览';
    last = 0;
    update();
  };
  function resize() {
    world?.resize?.(stage.clientWidth, stage.clientHeight);
    update();
  }
  function reset() {
    world?.invalidate?.();
    update();
  }
  const observer = new ResizeObserver(resize);
  const offFont = onLyricFont(reset);
  document.fonts.addEventListener('loadingdone', reset);
  quiet.addEventListener('change', update);
  function fail(error: unknown) {
    if (closed) return;
    console.warn('[歌词预览]', error);
    cancelAnimationFrame(frame);
    status.hidden = false;
    status.textContent = '预览暂时不可用，仍可调整并保存设置';
    seek.disabled = pause.disabled = restart.disabled = true;
  }
  function tick(now: number) {
    if (closed || !world) return;
    frame = requestAnimationFrame(tick);
    if (document.hidden || !stage.clientWidth || !stage.clientHeight) {
      last = 0;
      return;
    }
    const elapsed = last ? now - last : 0;
    const minInterval = quiet.matches ? 40 : effect.id === 'moonfall' ? 0 : 15;
    if (!dirty && !world.needsFrame?.() && ((!playing && now > settleUntil) || (last && elapsed < minInterval))) return;
    last = now;
    if (linked && (!live.playing || !sameTrack())) linked = false;
    if (linked) position = live.positionMs + (live.loading ? 0 : live.rate * Math.max(0, Math.min(260, now - anchor)));
    else if (playing) position += Math.min(100, elapsed);
    if (position >= end && playing) position = start + ((position - end) % (end - start));
    dirty = false;
    const elapsedText = fmtTime(position) + ' / ' + fmtTime(end);
    if (time.textContent !== elapsedText) time.textContent = elapsedText;
    seek.value = String(position);
    try {
      // Galaxy and Signal each apply their own lyric offset.
      const ms = effect.id === 'zhaixing' || effect.id === 'signal' ? position : position + song.lyricOffsetMs;
      // A repeatable beat lets the user compare settings even with audio paused.
      const pulse =
        (linked && effect.id !== 'zhaixing' ? playbackPulse()?.level : undefined) ??
        0.12 + 0.73 * Math.exp(-((position % 480) / 95));
      world.draw(song, ms, Math.min(0.08, elapsed * 0.001), cover, quiet.matches, pulse, !playing);
      status.hidden = true;
    } catch (error) {
      fail(error);
    }
  }
  select(song);
  const load = new AbortController();
  void loadScene(effect, stage, load.signal)
    .then(async (create) => {
      if (closed) return;
      const ready = await create(canvas);
      if (closed) return ready.dispose();
      world = ready;
      resize();
      observer.observe(stage);
      frame = requestAnimationFrame(tick);
    })
    .catch(fail);
  return {
    column,
    update,
    title,
    dispose() {
      closed = true;
      load.abort();
      cancelAnimationFrame(frame);
      observer.disconnect();
      offFont();
      offPlayer();
      document.fonts.removeEventListener('loadingdone', reset);
      quiet.removeEventListener('change', update);
      world?.dispose();
    },
  };
}
