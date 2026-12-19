const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const vm = require('node:vm');

function loadReader() {
  const file = path.resolve(__dirname, '../src/ui/visualizer/playbackAudio.ts');
  const source = fs.readFileSync(file, 'utf8');
  const output = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    reportDiagnostics: true,
  });
  assert.equal((output.diagnostics || []).length, 0);
  const mod = { exports: {} };
  vm.runInNewContext(output.outputText, { module: mod, exports: mod.exports });
  return mod.exports;
}

const { PlaybackFrameReader } = loadReader();

class FakeAnalyser {
  constructor(sampleRate = 48000, fftSize = 1024) {
    this.context = { sampleRate };
    this.fftSize = fftSize;
    this.frequencyBinCount = Math.floor(fftSize / 2);
    this.freq = new Uint8Array(this.frequencyBinCount);
    this.time = new Uint8Array(fftSize).fill(128);
  }

  getByteFrequencyData(out) {
    out.set(this.freq.subarray(0, out.length));
  }

  getByteTimeDomainData(out) {
    out.set(this.time.subarray(0, out.length));
  }

  setTone(hz, amplitude, sampleRate = this.context.sampleRate) {
    for (let i = 0; i < this.time.length; i += 1) {
      const value = Math.sin((2 * Math.PI * hz * i) / sampleRate) * amplitude;
      this.time[i] = Math.round(128 + value * 127);
    }
  }
}

test('本地播放帧：纯静音时不可听，bins/bands 全零且无节拍', () => {
  const reader = new PlaybackFrameReader();
  const analyser = new FakeAnalyser();
  const result = reader.read(analyser, null, 1000);
  assert.equal(result.audible, false);
  assert.equal(result.frame.bins.length, 64);
  assert.equal(result.frame.bands.length, 8);
  assert.ok(result.frame.bins.every((v) => v === 0));
  assert.ok(result.frame.bands.every((v) => v === 0));
  assert.equal(result.frame.level, 0);
  assert.equal(result.frame.peak, 0);
  assert.equal(result.frame.beat, false);
  assert.equal(result.frame.strength, 0);
  assert.equal(result.frame.bpm, 0);
});

test('本地播放帧：频谱按对数分箱、8 段带能量和时域 RMS 归一', () => {
  const reader = new PlaybackFrameReader();
  const analyser = new FakeAnalyser();
  // binHz = 46.875：2→94Hz(128)、10→469Hz(200)、40→1875Hz(255)、120→5625Hz(80)、300→14062Hz(120)
  analyser.freq[2] = 128;
  analyser.freq[10] = 200;
  analyser.freq[40] = 255;
  analyser.freq[120] = 80;
  analyser.freq[300] = 120;
  analyser.setTone(440, 0.5);
  const { frame, audible } = reader.read(analyser, { bpm: 128, beat: 0, loud: 0.8 }, 1000);
  assert.equal(audible, true);
  assert.equal(frame.bins.length, 64);
  assert.equal(frame.bands.length, 8);
  // 1875Hz 位于 40Hz–16kHz 对数轴约第 41 桶，是给定频谱里最强的频段。
  assert.ok(frame.bins[40] > 0.5 && frame.bins[41] > 0.5);
  assert.ok(frame.bins[40] >= frame.bins[0]);
  // 首次读入按 0.55 起势：bands[1] 覆盖 60–120Hz、bands[3] 覆盖 250–500Hz、bands[5] 覆盖 1–2kHz。
  assert.ok(Math.abs(frame.bands[1] - (128 / 255) * 0.55) < 1e-4);
  assert.ok(Math.abs(frame.bands[3] - (200 / 255) * 0.55) < 1e-4);
  assert.ok(Math.abs(frame.bands[5] - 0.55) < 1e-4);
  // 1024 点 FFT 的低频分辨率有限，60Hz 边界可能取到相邻 bin；纯静音带仍为零。
  assert.ok(frame.bands[0] <= frame.bands[1]);
  assert.ok(frame.bands[4] <= frame.bands[3]);
  assert.ok(frame.level > 0.2 && frame.level < 0.7);
  assert.ok(frame.peak > 0.35 && frame.peak <= 1);
  assert.equal(frame.beat, false);
  assert.equal(frame.bpm, 128);
});

test('本地播放帧：节拍只认上升沿，并有 140ms 冷却防抖', () => {
  const reader = new PlaybackFrameReader();
  const analyser = new FakeAnalyser();
  analyser.setTone(880, 0.7);
  const beat = (at, value) => reader.read(analyser, { bpm: 120, beat: value, loud: 0.9 }, at).frame;

  const first = beat(1000, 0.6);
  assert.equal(first.beat, true);
  assert.equal(first.strength, 0.6);
  assert.equal(beat(1033, 0.6).beat, false, '持平的 beat 不能重复触发');
  assert.equal(beat(1050, 0.2).beat, false, '回落不触发');
  assert.equal(beat(1060, 0.5).beat, false, '冷却期内的上升沿被滤掉');
  const second = beat(1140, 0.8);
  assert.equal(second.beat, true);
  assert.equal(second.strength, 0.8);
  assert.equal(beat(1200, 0.1).beat, false);
  assert.equal(beat(1210, 0.7).beat, false, '第二次触发后同样冷却');
  const third = beat(1281, 0.7);
  assert.equal(third.beat, false, 'beat 从 0.1 直接保持在 0.7 时，没有新的上升沿');
  const fourth = beat(1290, 0.95);
  assert.equal(fourth.beat, true);
  assert.equal(fourth.strength, 0.95);
});

test('本地播放帧：停声后平滑回落、peak 衰减、reset 清空记忆', () => {
  const reader = new PlaybackFrameReader();
  const analyser = new FakeAnalyser();
  analyser.freq[40] = 255;
  analyser.freq[10] = 255;
  analyser.setTone(440, 0.8);
  const hot = reader.read(analyser, { bpm: 100, beat: 0.7, loud: 0.9 }, 2000);
  assert.ok(hot.frame.bins[41] > 0.5);
  const hotBin = hot.frame.bins[41];
  const hotPeak = hot.frame.peak;

  analyser.freq.fill(0);
  analyser.time.fill(128);
  const cool1 = reader.read(analyser, { bpm: 100, beat: 0.7, loud: 0.9 }, 2033);
  const cool2 = reader.read(analyser, { bpm: 100, beat: 0.7, loud: 0.9 }, 2066);
  assert.ok(cool1.frame.bins[41] < hotBin && cool2.frame.bins[41] < cool1.frame.bins[41]);
  assert.ok(Math.abs(cool1.frame.bins[41] - hotBin * 0.78) < 1e-4);
  assert.ok(cool1.frame.peak < hotPeak);
  assert.equal(cool1.frame.beat, false);

  reader.reset();
  analyser.freq[40] = 255;
  analyser.setTone(440, 0.8);
  const reset = reader.read(analyser, { bpm: 100, beat: 0.7, loud: 0.9 }, 2100);
  assert.ok(Math.abs(reset.frame.bins[41] - 0.55) < 1e-4, 'reset 后重新从 0 起势');
  assert.equal(reset.frame.beat, true);
});

test('本地播放帧：Analyser 尺寸变化时重建缓冲区，未知 bpm 归零', () => {
  const reader = new PlaybackFrameReader();
  const analyser = new FakeAnalyser(44100, 2048);
  analyser.freq[20] = 220;
  analyser.setTone(330, 0.4, 44100);
  const result = reader.read(analyser, { bpm: Number.NaN, beat: 0.4, loud: 0.5 }, 3000);
  assert.equal(result.audible, true);
  assert.equal(result.frame.bins.length, 64);
  assert.equal(result.frame.bands.length, 8);
  assert.ok(result.frame.bins.some((v) => v > 0));
  assert.equal(result.frame.bpm, 0);
  assert.equal(result.frame.beat, true);
});
