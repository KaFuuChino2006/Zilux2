/**
 * V3 自动变调：把 B 的六轨混音整体做「音高变了、长度不变」的实时移调。
 *
 * 为什么不用 playbackRate/detune：两者都会同时改速度，过渡的 BPM 对齐会立刻散掉。
 * 这里用双抽头颗粒延迟（granular delay）：
 *   delay(t) = (1 - ratio) * t mod grain
 *   两路抽头相差半颗 grain，用余弦窗交叉淡化，ratio 从 keyShift 平滑回到 1。
 * 60 ms 的颗粒对鼓/贝斯有轻微镶边，但只在过渡窗口使用，且移调量 ≤ 6 个半音。
 */

const WORKLET_SOURCE = String.raw`
class V3PitchProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [{ name: 'pitch', defaultValue: 0, minValue: -12, maxValue: 12, automationRate: 'a-rate' }];
  }

  constructor() {
    super();
    this.size = 0;
    this.grain = 2048;
    this.write = 0;
    this.phase = 0;
    this.buffers = [];
  }

  read(channel, position) {
    const size = this.size;
    let p = position % size;
    if (p < 0) p += size;
    const i0 = Math.floor(p);
    const frac = p - i0;
    const i1 = (i0 + 1) % size;
    const buf = this.buffers[channel];
    return buf[i0] * (1 - frac) + buf[i1] * frac;
  }

  process(inputs, outputs, parameters) {
    const input = inputs[0];
    const output = outputs[0];
    if (!input || input.length === 0) return true;

    if (!this.size) {
      this.size = 1 << Math.ceil(Math.log2(sampleRate * 2));
      this.buffers = Array.from({ length: input.length }, () => new Float32Array(this.size));
    }

    const pitch = parameters.pitch;
    const frames = input[0].length;
    for (let i = 0; i < frames; i += 1) {
      const semitones = pitch.length > 1 ? pitch[i] : pitch[0];
      const ratio = Math.pow(2, semitones / 12);
      this.phase += 1 - ratio;
      if (this.phase >= this.grain) this.phase -= this.grain;
      else if (this.phase < 0) this.phase += this.grain;

      const d1 = this.phase;
      const d2 = (this.phase + this.grain * 0.5) % this.grain;
      const u = this.phase / this.grain;
      const w1 = 0.5 + 0.5 * Math.cos(2 * Math.PI * u);
      const w2 = 1 - w1;

      for (let ch = 0; ch < input.length; ch += 1) {
        this.buffers[ch][this.write] = input[ch][i] || 0;
        const a = this.read(ch, this.write - d1);
        const b = this.read(ch, this.write - d2);
        output[ch][i] = a * w1 + b * w2;
      }
      this.write = (this.write + 1) % this.size;
    }
    return true;
  }
}
registerProcessor('v3-pitch', V3PitchProcessor);
`;

const loaded = new WeakMap<BaseAudioContext, Promise<boolean>>();

/** 把 worklet 模块装进当前 AudioContext；同一个 ctx 只装一次。 */
export function ensurePitchWorklet(ctx: BaseAudioContext): Promise<boolean> {
  if (typeof AudioWorkletNode === 'undefined' || !ctx.audioWorklet) return Promise.resolve(false);
  let promise = loaded.get(ctx);
  if (!promise) {
    const url = URL.createObjectURL(new Blob([WORKLET_SOURCE], { type: 'application/javascript' }));
    promise = ctx.audioWorklet.addModule(url).then(() => true).catch((error) => {
      console.warn('[v3] pitch worklet 加载失败', error);
      return false;
    });
    loaded.set(ctx, promise);
  }
  return promise;
}


/**
 * 调性差在一个半音内视为检测误差，不做调性移调；三全音没有“就近”解，
 * 强行移 6 个半音只会把整条 B 拉成怪调，同样留给 EQ/低频让位处理。
 */
export const PITCH_KEY_DEADBAND = 1;
export const PITCH_KEY_TRITONE = 6;

/** 六轨 buffer 的 rate 会移调；这里把调性差和 tempo 移调一起算成一个 pitch 半音值。 */
export function sixTrackPitchShift(keyShift: number, tempoRate: number, tempoInverted = false): number {
  const rate = tempoInverted || !Number.isFinite(tempoRate) || tempoRate <= 0 ? 1 : tempoRate;
  const rateSemis = Math.abs(rate - 1) > 0.002 ? 12 * Math.log2(rate) : 0;
  const key = Number.isFinite(keyShift) ? keyShift : 0;
  const abs = Math.abs(key);
  const keySemis = abs <= PITCH_KEY_DEADBAND || abs === PITCH_KEY_TRITONE ? 0 : -key;
  return Math.max(-12, Math.min(12, keySemis - rateSemis));
}
