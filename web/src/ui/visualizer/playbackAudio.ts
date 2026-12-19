import type { AudioFrame } from '../../core/audio';

/** 本地播放分析器所需的最小接口（便于单测替身，不依赖真实 WebAudio）。 */
export interface PlaybackAnalyserLike {
  readonly fftSize: number;
  readonly frequencyBinCount: number;
  readonly context: { readonly sampleRate: number };
  getByteFrequencyData(array: Uint8Array<ArrayBuffer>): void;
  getByteTimeDomainData(array: Uint8Array<ArrayBuffer>): void;
}

export interface PlaybackTempoSample {
  bpm: number;
  beat: number;
  loud: number;
}

export interface PlaybackFrameResult {
  frame: AudioFrame;
  audible: boolean;
}

const BIN_COUNT = 64;
const BAND_COUNT = 8;
const MIN_HZ = 40;
const MAX_HZ = 16000;
const BAND_EDGES = [0, 60, 120, 250, 500, 1000, 2000, 4000, 20000];
const BEAT_COOLDOWN_MS = 140;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function normalizeDb(amplitude: number): number {
  if (!(amplitude > 1e-6)) return 0;
  const db = 20 * Math.log10(amplitude);
  return clamp((db + 60) / 60, 0, 1);
}

/**
 * 从播放器自己的 WebAudio 图（EQ 之后、输出之前）读一帧分析数据。
 *
 * 宿主的 WASAPI 环回只绑定启动时的系统默认输出设备，播放设备一换就会收不到声音或慢半拍。
 * 这里直接读当前播放链路的 AnalyserNode：换扬声器 / 耳机 / 蓝牙只是改后端出口，不影响分析取源，
 * 所以三档声形能即时跟随实际播放的音频。字段与宿主 AudioFrame 保持同构，便于复用同一套动效。
 */
export class PlaybackFrameReader {
  private freqBuffer: Uint8Array<ArrayBuffer> | null = null;
  private timeBuffer: Uint8Array<ArrayBuffer> | null = null;
  private readonly bins = new Float32Array(BIN_COUNT);
  private readonly bands = new Float32Array(BAND_COUNT);
  private level = 0;
  private peak = 0;
  private beatLevel = 0;
  private lastBeatAt = -1e9;

  reset(): void {
    this.bins.fill(0);
    this.bands.fill(0);
    this.level = 0;
    this.peak = 0;
    this.beatLevel = 0;
    this.lastBeatAt = -1e9;
  }

  read(analyser: PlaybackAnalyserLike, tempo: PlaybackTempoSample | null, nowMs: number): PlaybackFrameResult {
    const fftSize = Math.max(2, analyser.fftSize);
    const count = Math.max(1, analyser.frequencyBinCount);
    if (!this.freqBuffer || this.freqBuffer.length !== count) {
      this.freqBuffer = new Uint8Array(new ArrayBuffer(count));
    }
    if (!this.timeBuffer || this.timeBuffer.length !== fftSize) {
      this.timeBuffer = new Uint8Array(new ArrayBuffer(fftSize));
    }
    const freq = this.freqBuffer;
    const time = this.timeBuffer;
    analyser.getByteFrequencyData(freq);
    analyser.getByteTimeDomainData(time);

    const sampleRate = analyser.context.sampleRate > 0 ? analyser.context.sampleRate : 48000;
    const binHz = sampleRate / fftSize;
    const peakByte = (from: number, to: number): number => {
      const start = clamp(Math.floor(from), 0, count - 1);
      const end = clamp(Math.ceil(to), start, count - 1);
      let value = 0;
      for (let k = start; k <= end; k += 1) {
        if ((freq[k] ?? 0) > value) value = freq[k] ?? 0;
      }
      return value;
    };

    const ratio = MAX_HZ / MIN_HZ;
    for (let i = 0; i < BIN_COUNT; i += 1) {
      const low = MIN_HZ * Math.pow(ratio, i / BIN_COUNT);
      const high = MIN_HZ * Math.pow(ratio, (i + 1) / BIN_COUNT);
      const next = clamp(peakByte(low / binHz, high / binHz) / 255, 0, 1);
      const old = this.bins[i] ?? 0;
      this.bins[i] = old + (next - old) * (next > old ? 0.55 : 0.22);
    }
    for (let i = 0; i < BAND_COUNT; i += 1) {
      const low = (BAND_EDGES[i] ?? 0) / binHz;
      const high = (BAND_EDGES[i + 1] ?? 20000) / binHz;
      const next = clamp(peakByte(low, high) / 255, 0, 1);
      const old = this.bands[i] ?? 0;
      this.bands[i] = old + (next - old) * (next > old ? 0.55 : 0.2);
    }

    let sumSquares = 0;
    let peakAmplitude = 0;
    for (let i = 0; i < time.length; i += 1) {
      const sample = ((time[i] ?? 128) - 128) / 128;
      sumSquares += sample * sample;
      if (Math.abs(sample) > peakAmplitude) peakAmplitude = Math.abs(sample);
    }
    const rms = Math.sqrt(sumSquares / Math.max(1, time.length));
    const levelNext = normalizeDb(rms);
    this.level += (levelNext - this.level) * (levelNext > this.level ? 0.55 : 0.2);
    const peakNext = normalizeDb(peakAmplitude);
    this.peak = peakNext > this.peak ? peakNext : this.peak * 0.9;

    const beatLevel = clamp(Number(tempo?.beat) || 0, 0, 1.2);
    const jumped = beatLevel > 0.025
      && beatLevel > this.beatLevel + 0.025
      && nowMs - this.lastBeatAt >= BEAT_COOLDOWN_MS;
    this.beatLevel = beatLevel;
    if (jumped) this.lastBeatAt = nowMs;

    const bins = Array.from(this.bins, (value) => value);
    const bands = Array.from(this.bands, (value) => value);
    const low = (bands[0] ?? 0) * 0.5 + (bands[1] ?? 0) * 0.35 + (bands[2] ?? 0) * 0.15;
    const mid = (bands[2] ?? 0) * 0.35 + (bands[3] ?? 0) * 0.35 + (bands[4] ?? 0) * 0.3;
    const high = (bands[5] ?? 0) * 0.35 + (bands[6] ?? 0) * 0.35 + (bands[7] ?? 0) * 0.3;
    let binEnergy = 0;
    for (const value of bins) binEnergy += value;
    const audible = this.level > 0.004 || low + mid + high > 0.025 || binEnergy > 0.18;
    return {
      frame: {
        bins,
        bands,
        level: this.level,
        peak: this.peak,
        beat: jumped,
        strength: jumped ? clamp(beatLevel, 0.2, 1) : 0,
        bpm: Math.max(0, Number(tempo?.bpm) || 0),
      },
      audible,
    };
  }
}
