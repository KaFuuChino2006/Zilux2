using System.IO;
using NAudio.Wave;

namespace Zilux2.Lyrics;

/// <summary>
/// 把本地/临时音频文件解码成 16 kHz 单声道 float PCM（供逐词对齐特征前端使用）。
/// 上限 15 分钟；重采样采用 32 过零点 Kaiser(β=8, 通带 0.95) 窗 sinc 多相 FIR，
/// 与训练脚本的纯 Python 实现（features.resample_to_16k）一致。
/// </summary>
internal static class LyricAlignAudio
{
    public const int TargetSampleRate = 16000;
    public const int MaxSeconds = 15 * 60;

    public static bool TryDecode16k(
        string path,
        int maxSeconds,
        out float[] samples,
        out string code,
        out string error)
    {
        samples = Array.Empty<float>();
        code = string.Empty;
        error = string.Empty;
        if (string.IsNullOrWhiteSpace(path) || !File.Exists(path))
        {
            code = "not-found";
            error = "音频文件不存在";
            return false;
        }

        try
        {
            using var reader = new MediaFoundationReader(path);
            var format = reader.WaveFormat;
            if (format.SampleRate <= 0 || format.Channels <= 0)
            {
                code = "decode-failed";
                error = "音频流格式无效";
                return false;
            }

            try
            {
                if (reader.TotalTime > TimeSpan.Zero && reader.TotalTime.TotalSeconds > maxSeconds + 0.5)
                {
                    code = "too-long";
                    error = $"只支持 {maxSeconds / 60} 分钟以内的歌曲";
                    return false;
                }
            }
            catch
            {
                // TotalTime 不可用时按读取上限截断。
            }

            var provider = reader.ToSampleProvider();
            var sourceChannels = provider.WaveFormat.Channels;
            var sourceRate = provider.WaveFormat.SampleRate;
            if (sourceChannels <= 0 || sourceRate < 8000 || sourceRate > 384000)
            {
                code = "decode-failed";
                error = "音频流声道或采样率无效";
                return false;
            }

            var cap = maxSeconds * TargetSampleRate;
            var output = new List<float>(Math.Min(cap, 16000 * 240));
            var resampler = new StreamingResampler(sourceRate, TargetSampleRate, cap);
            var interleaved = new float[4096 * sourceChannels];
            var truncated = false;
            while (true)
            {
                var read = provider.Read(interleaved.AsSpan());
                if (read <= 0)
                {
                    break;
                }

                var frames = read / sourceChannels;
                for (var frame = 0; frame < frames; frame++)
                {
                    var offset = frame * sourceChannels;
                    var sum = 0f;
                    for (var channel = 0; channel < sourceChannels; channel++)
                    {
                        sum += interleaved[offset + channel];
                    }

                    resampler.Push(sum / sourceChannels);
                    resampler.Drain(output, final: false);
                    if (output.Count >= cap)
                    {
                        truncated = true;
                        break;
                    }
                }

                if (truncated || output.Count >= cap)
                {
                    break;
                }
            }

            if (!truncated)
            {
                resampler.Flush(output);
            }

            if (output.Count < TargetSampleRate)
            {
                code = "too-short";
                error = "音频内容过短";
                return false;
            }

            samples = output.ToArray();
            return true;
        }
        catch (Exception exception)
        {
            code = "decode-failed";
            error = "音频解码失败：" + exception.Message;
            return false;
        }
    }

    /// <summary>32 过零点 Kaiser 窗 sinc 多相重采样（512 相位预计算）。</summary>
    private sealed class StreamingResampler
    {
        private const int Phases = 512;
        private const double KaiserBeta = 8.0;

        private readonly double _step;
        private readonly int _halfWidth;
        private readonly int _taps;
        private readonly float[][] _table;
        private readonly List<float> _input = new();
        private readonly int _maxOutput;
        private long _nextSample;
        private int _inputOffset;
        private bool _flushed;
        private bool _passthrough;

        public StreamingResampler(int sourceRate, int targetRate, int maxOutput)
        {
            _maxOutput = maxOutput;
            if (sourceRate == targetRate)
            {
                _passthrough = true;
                _step = 1.0;
                _halfWidth = 0;
                _taps = 1;
                _table = Array.Empty<float[]>();
                return;
            }

            _step = sourceRate / (double)targetRate;
            var ratio = targetRate / (double)sourceRate;
            var cutoff = 0.95 * 0.5 * Math.Min(1.0, ratio); // cycles per input sample
            _halfWidth = (int)Math.Ceiling(16.0 / cutoff);
            _taps = 2 * _halfWidth;
            _table = new float[Phases][];
            var i0 = BesselI0(KaiserBeta);
            for (var phase = 0; phase < Phases; phase++)
            {
                var frac = phase / (double)Phases;
                var weights = new float[_taps];
                double sum = 0;
                for (var k = 0; k < _taps; k++)
                {
                    var n = k - (_halfWidth - 1);
                    var d = n - frac;
                    var x = d / _halfWidth;
                    if (Math.Abs(x) >= 1.0)
                    {
                        weights[k] = 0f;
                        continue;
                    }

                    var arg = 2.0 * cutoff * d;
                    var sinc = arg == 0 ? 1.0 : Math.Sin(Math.PI * arg) / (Math.PI * arg);
                    var window = BesselI0(KaiserBeta * Math.Sqrt(1.0 - x * x)) / i0;
                    var w = sinc * window;
                    weights[k] = (float)w;
                    sum += w;
                }

                if (sum != 0)
                {
                    var inv = (float)(1.0 / sum);
                    for (var k = 0; k < _taps; k++)
                    {
                        weights[k] *= inv;
                    }
                }

                _table[phase] = weights;
            }
        }

        public void Push(float sample)
        {
            _input.Add(sample);
        }

        public void Drain(List<float> output, bool final)
        {
            if (_passthrough)
            {
                var take = Math.Min(_input.Count, _maxOutput - output.Count);
                for (var i = 0; i < take; i++)
                {
                    output.Add(_input[i]);
                }

                _input.RemoveRange(0, take);
                return;
            }

            var available = _inputOffset + _input.Count;
            while (output.Count < _maxOutput)
            {
                var center = _nextSample * _step;
                var baseIndex = (int)Math.Floor(center);
                if (!final && baseIndex + _halfWidth >= available)
                {
                    break;
                }

                if (final && center >= available)
                {
                    break;
                }

                var frac = center - baseIndex;
                var phase = (int)Math.Round(frac * Phases);
                if (phase >= Phases)
                {
                    phase = 0;
                    baseIndex++;
                }

                var weights = _table[phase];
                var start = baseIndex - (_halfWidth - 1);
                var acc = 0f;
                for (var k = 0; k < _taps; k++)
                {
                    var index = start + k;
                    if (index < _inputOffset || index >= available)
                    {
                        continue;
                    }

                    acc += _input[index - _inputOffset] * weights[k];
                }

                output.Add(acc);
                _nextSample++;
            }

            if (!final)
            {
                var keepFrom = (int)Math.Floor(_nextSample * _step) - _halfWidth - 8;
                if (keepFrom > _inputOffset)
                {
                    var remove = Math.Min(keepFrom - _inputOffset, _input.Count);
                    if (remove > 0)
                    {
                        _input.RemoveRange(0, remove);
                        _inputOffset += remove;
                    }
                }
            }
            else
            {
                _input.Clear();
                _inputOffset = 0;
            }
        }

        public void Flush(List<float> output)
        {
            if (_flushed)
            {
                return;
            }

            _flushed = true;
            Drain(output, final: true);
        }

        private static double BesselI0(double x)
        {
            var sum = 1.0;
            var term = 1.0;
            var half = x / 2.0;
            for (var k = 1; k < 64; k++)
            {
                term *= half / k;
                var add = term * term;
                sum += add;
                if (add < 1e-15 * sum)
                {
                    break;
                }
            }

            return sum;
        }
    }
}
