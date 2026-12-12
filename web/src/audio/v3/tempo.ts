import { SIX_STEMS, type SixStemSpan } from './types';

interface Pulse { bpm: number; bpmConfidence: number }

// 半拍/倍拍只是拍网格关系。只有可靠且能完整对齐的微小差值才值得拉伸。
export function v3Tempo(a: Pulse, b: Pulse, range: number, base = 1) {
  const known = [a, b].every(s => Number.isFinite(s.bpm) && s.bpm >= 40 && s.bpmConfidence >= 0.7);
  const ratio = known ? a.bpm / b.bpm : 1;
  const octave = Math.round(Math.log2(ratio));
  const target = ratio / 2 ** octave;
  const gap = Math.abs(target - 1);
  const rate = known && Math.abs(octave) <= 1 && gap >= 0.002 && gap <= Math.min(range, 0.015) + 1e-9
    && base * target >= 0.5 && base * target <= 2 ? target : 1;
  return { rate, locked: known && Math.abs(octave) <= 1 && Math.abs(target / rate - 1) < 0.002 };
}

/**
 * 在预取阶段做 WSOLA。先用合成参考信号找接缝，再把完全相同的取样点和窗
 * 用到全部声部、左右声道。移动的是短片段的位置，片段内每个样本仍按原速读取。
 * 返回的缓冲区按墙钟秒计，startSec 仍是文件坐标。原速不分配也不改缓存。
 */
export async function stretchSixStems(
  ctx: Pick<BaseAudioContext, 'createBuffer'>, span: SixStemSpan, rate: number, signal?: AbortSignal,
): Promise<SixStemSpan> {
  if (rate === 1) return span;
  if (!(rate >= 0.5 && rate <= 2)) throw new RangeError('Invalid six-stem rate');
  const ref = span.stems.drums;
  const sr = ref.sampleRate;
  const length = Math.max(1, Math.round(ref.length / rate));
  const hop = Math.round(sr * 0.024);
  const radius = Math.round(sr * 0.012);
  const guide = new Float32Array(ref.length);
  const stems = {} as SixStemSpan['stems'];
  const channels: Array<[Float32Array, Float32Array]> = [];
  let stamp = performance.now();
  const yieldIfBusy = async () => {
    if (performance.now() - stamp > 10) {
      await new Promise<void>(resolve => setTimeout(resolve, 0));
      stamp = performance.now();
    }
    if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError');
  };
  for (const stem of SIX_STEMS) {
    await yieldIfBusy();
    const buffer = span.stems[stem];
    if (buffer.sampleRate !== sr || buffer.length !== ref.length) throw new Error('六轨采样不一致');
    const output = stems[stem] = ctx.createBuffer(buffer.numberOfChannels, length, sr);
    for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
      const input = buffer.getChannelData(ch);
      channels.push([input, output.getChannelData(ch)]);
      // 适当偏向左声道，避免反相立体声的参考信号完全抵消。
      const weight = ch === 0 ? 1 : 0.7;
      for (let n = 0; n < guide.length; n++) guide[n] += input[n] * weight;
    }
  }
  const window = Float32Array.from({ length: hop }, (_, i) => 0.5 - 0.5 * Math.cos(Math.PI * i / hop));
  let prev = 0;
  for (let out = 0; out < length; out += hop) {
    if (out % (hop * 12) === 0) await yieldIfBusy();
    const target = Math.round(out * rate);
    const count = Math.min(2 * hop, length - out);
    const end = Math.min(guide.length - count, target + radius);
    const start = Math.max(0, target - radius);
    let best = Math.max(0, Math.min(end, target));
    // 限定相对理想时间的搜索半径，不能用上一个接缝递推，否则长段会越唱越慢。
    if (out && count >= hop && start <= end && prev + 2 * hop <= guide.length) {
      const compare = (pos: number, stride: number) => {
        let dot = 0, energy = 1e-12;
        for (let i = 0; i < hop; i += stride) {
          const a = guide[prev + hop + i], b = guide[pos + i];
          dot += a * b;
          energy += a * a + b * b;
        }
        return 2 * dot / energy - 0.045 * Math.abs(pos - target) / radius;
      };
      const contiguous = prev + hop;
      if (contiguous >= start && contiguous <= end) best = contiguous;
      let score = compare(best, 12);
      for (let j = start; j <= end; j += 6) {
        const s = compare(j, 12);
        if (s > score) { score = s; best = j; }
      }
      const approx = best;
      score = -Infinity;
      for (let j = Math.max(start, approx - 5); j <= Math.min(end, approx + 5); j++) {
        const s = compare(j, 2);
        if (s > score) { score = s; best = j; }
      }
    }
    const available = Math.min(count, guide.length - best);
    const overlap = out ? Math.min(available, hop) : 0;
    for (const [input, output] of channels) {
      for (let i = 0; i < overlap; i++) {
        output[out + i] += window[i] * (input[best + i] - output[out + i]);
      }
      output.set(input.subarray(best + overlap, best + available), out + overlap);
    }
    prev = best;
  }
  return { startSec: span.startSec, durationSec: length / sr, stems };
}