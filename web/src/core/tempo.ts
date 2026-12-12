/**
 * BPM 节拍估计：给「跟随节拍闪烁」这一档律动用。
 *
 * 做法尽量朴素，只吃一路低频能量（audioTap 的 playbackPulse 已经算好）：
 * 1. 每次喂一个 (时间, 能量) 采样，用 1 秒滑动平均当基线；
 * 2. 能量冲过基线 28% 且离上一次起音超过 0.18 秒，就算一次起音（底鼓/军鼓）；
 * 3. 起音间隔取中位数，再用 0.5× / 2× 归一，避免把八分音符当成双倍速；
 * 4. 用估计出的间隔推进节拍时钟，每一拍给一次闪光，闪光亮度再乘上当前响度。
 *
 * 响度低的时候闪光幅度也低，所以安静段落是「几乎不闪」，副歌才明显。
 */

export interface TempoState {
  /** 最近 1 秒的能量采样，用来算基线 */
  hist: { t: number; e: number }[];
  /** 最近若干次起音的时间（秒） */
  onsets: number[];
  bpm: number;
  /** 拍间隔（秒），0 表示还没估出来 */
  interval: number;
  /** 下一次节拍的绝对时间 */
  nextBeat: number;
  /** 当前闪光的衰减值 0..1 */
  flash: number;
  /** 平滑后的响度 0..1 */
  loud: number;
}

export function createTempo(): TempoState {
  return { hist: [], onsets: [], bpm: 0, interval: 0, nextBeat: 0, flash: 0, loud: 0 };
}

const WINDOW = 1;
const MIN_GAP = 0.18;
const MIN_INTERVAL = 0.15; // 连八分音符也算一次起音，后面再归一
const MAX_INTERVAL = 1.4; // ≈43 BPM

/** 相邻起音间隔的中位数，并把 0.5× / 2× 归一到一个舒服的范围。 */
export function estimateInterval(onsets: number[]): number | null {
  if (onsets.length < 3) return null;
  const gaps: number[] = [];
  for (let i = 1; i < onsets.length; i += 1) {
    const gap = onsets[i] - onsets[i - 1];
    if (gap >= MIN_INTERVAL && gap <= MAX_INTERVAL) gaps.push(gap);
  }
  if (gaps.length < 2) return null;
  gaps.sort((a, b) => a - b);
  let median = gaps[Math.floor(gaps.length / 2)];
  // 八分音符被当成一拍时，间隔会偏小一半；反向也会偏大一倍。
  while (median < 0.3) median *= 2;
  while (median > 1) median /= 2;
  return median;
}

/** 喂一个能量采样；返回是否检测到起音。 */
export function feedTempo(state: TempoState, t: number, energy: number): boolean {
  state.hist.push({ t, e: energy });
  while (state.hist.length > 0 && t - state.hist[0].t > WINDOW) state.hist.shift();
  const avg = state.hist.reduce((sum, item) => sum + item.e, 0) / Math.max(1, state.hist.length);
  // 响度用「快起慢落」：鼓点一来就抬起来，之后慢慢退，闪光的幅度才看得见。
  state.loud += (energy - state.loud) * (energy > state.loud ? 0.55 : 0.05);
  const last = state.onsets.length > 0 ? state.onsets[state.onsets.length - 1] : -9;
  if (energy > 0.06 && energy > avg * 1.28 && t - last > MIN_GAP) {
    state.onsets.push(t);
    if (state.onsets.length > 16) state.onsets.shift();
    const interval = estimateInterval(state.onsets);
    if (interval) {
      // 平滑一下，别让单次估错把节奏拽走。
      state.interval = state.interval > 0 ? state.interval * 0.55 + interval * 0.45 : interval;
      state.bpm = Math.round(60 / state.interval);
    }
    state.nextBeat = t;
    return true;
  }
  return false;
}

export interface TempoBeat {
  bpm: number;
  /** 这一帧该给场景的闪光强度（已经乘上响度） */
  beat: number;
  loud: number;
  interval: number;
}

/** 推进节拍时钟并返回本帧闪光强度。dt 用秒。 */
export function tempoBeat(state: TempoState, t: number, dt: number): TempoBeat {
  const interval = state.interval > 0 ? state.interval : 0.5;
  if (state.nextBeat === 0) state.nextBeat = t;
  if (t >= state.nextBeat) {
    // 落后太多就直接对齐到当前，避免补拍爆炸。
    if (t - state.nextBeat > interval * 2) state.nextBeat = t + interval;
    else state.nextBeat += interval;
    state.flash = 1;
  }
  state.flash *= Math.exp(-Math.max(0, Math.min(0.2, dt)) * 7);
  const amp = Math.max(0, Math.min(1, (state.loud - 0.03) * 2.4));
  return { bpm: Math.round(60 / interval), beat: state.flash * amp, loud: amp, interval };
}
