namespace Zilux2.Lyrics;

/// <summary>
/// 80 维 log-mel 前端与 20 秒窗口切分。参数与 tools/lyric-align/lyric_align/features.py 完全一致：
/// 16 kHz 单声道、400 点周期 Hann 嵌入 512 点 FFT（偏移 56）、hop 160（10 ms）、
/// 80 个 HTK mel 频带（30–7600 Hz，峰值 1 三角滤波）、log(max(power, 1e-6))、
/// 每个 20 秒窗口（2000 帧）独立做均值 0 / 标准差 1 标准化。
/// </summary>
internal static class LyricAlignFeatures
{
    public const int SampleRate = 16000;
    public const int NFft = 512;
    public const int WinLength = 400;
    public const int Hop = 160;
    public const int NMels = 80;
    public const double FMin = 30.0;
    public const double FMax = 7600.0;
    public const float LogFloor = 1e-6f;
    public const int WindowMelFrames = 2000;
    public const int ContextMelFrames = 200;
    public const int CoreMelFrames = WindowMelFrames - 2 * ContextMelFrames;
    public const int ScoreFramesPerSecond = 50;
    public const int ScoreFrameMs = 20;

    private static readonly float[] Hann = BuildHann();
    private static readonly MelBand[] Bands = BuildBands();
    private static readonly float SilenceLogMel = MathF.Log(LogFloor);

    private sealed class MelBand
    {
        public int FirstBin;
        public float[] Weights = Array.Empty<float>();
    }

    private static float[] BuildHann()
    {
        var hann = new float[WinLength];
        for (var i = 0; i < WinLength; i++)
        {
            hann[i] = (float)(0.5 - 0.5 * Math.Cos(2.0 * Math.PI * i / WinLength));
        }

        return hann;
    }

    private static double HzToMel(double hz) => 2595.0 * Math.Log10(1.0 + hz / 700.0);

    private static double MelToHz(double mel) => 700.0 * (Math.Pow(10.0, mel / 2595.0) - 1.0);

    private static MelBand[] BuildBands()
    {
        var low = HzToMel(FMin);
        var high = HzToMel(FMax);
        var points = new double[NMels + 2];
        for (var i = 0; i < points.Length; i++)
        {
            points[i] = low + (high - low) * i / (points.Length - 1);
        }

        var hzPoints = new double[NMels + 2];
        for (var i = 0; i < points.Length; i++)
        {
            hzPoints[i] = MelToHz(points[i]);
        }

        var bandBins = NFft / 2 + 1;
        var bands = new MelBand[NMels];
        for (var band = 0; band < NMels; band++)
        {
            var left = hzPoints[band];
            var center = hzPoints[band + 1];
            var right = hzPoints[band + 2];
            var first = -1;
            var weights = new List<float>();
            for (var bin = 0; bin < bandBins; bin++)
            {
                var freq = bin * (SampleRate / (double)NFft);
                var up = (freq - left) / Math.Max(center - left, 1e-9);
                var down = (right - freq) / Math.Max(right - center, 1e-9);
                var weight = (float)Math.Max(0.0, Math.Min(up, down));
                if (weight <= 0f)
                {
                    continue;
                }

                if (first < 0)
                {
                    first = bin;
                }

                weights.Add(weight);
            }

            bands[band] = new MelBand
            {
                FirstBin = first < 0 ? 0 : first,
                Weights = weights.ToArray(),
            };
        }

        return bands;
    }

    public static int MelFrameCount(int sampleCount) => sampleCount <= 0 ? 0 : sampleCount / Hop + 1;

    public static int ScoreFrameCount(int melFrames) => melFrames / 2;

    public static int WindowCount(int melFrames) => melFrames <= 0 ? 0 : (melFrames + CoreMelFrames - 1) / CoreMelFrames;

    /// <summary>计算 [melFrames * 80] 的 log-mel 特征（float，按 frame-major 存储）。</summary>
    public static float[] LogMel(float[] audio)
    {
        var samples = audio.Length;
        var frames = MelFrameCount(samples);
        var output = new float[frames * NMels];
        if (frames <= 0)
        {
            return output;
        }

        var padded = new float[samples + NFft];
        Array.Copy(audio, 0, padded, NFft / 2, samples);
        var re = new float[NFft];
        var im = new float[NFft];
        var power = new float[NFft / 2 + 1];
        var windowOffset = (NFft - WinLength) / 2;

        for (var frame = 0; frame < frames; frame++)
        {
            var baseIndex = frame * Hop;
            Array.Clear(re, 0, NFft);
            Array.Clear(im, 0, NFft);
            for (var i = 0; i < WinLength; i++)
            {
                re[windowOffset + i] = padded[baseIndex + windowOffset + i] * Hann[i];
            }

            Fft(re, im);
            for (var bin = 0; bin < power.Length; bin++)
            {
                power[bin] = re[bin] * re[bin] + im[bin] * im[bin];
            }

            var outBase = frame * NMels;
            for (var band = 0; band < NMels; band++)
            {
                var spec = Bands[band];
                var sum = 0f;
                var weights = spec.Weights;
                for (var k = 0; k < weights.Length; k++)
                {
                    sum += power[spec.FirstBin + k] * weights[k];
                }

                output[outBase + band] = MathF.Log(MathF.Max(sum, LogFloor));
            }
        }

        return output;
    }

    /// <summary>
    /// 取第 coreStart 个 mel 帧起始的 16 秒核心，组成 20 秒模型输入（[80][2000]，含前后 2 秒上下文），
    /// 写入 dest（160000 个 float）并做窗口内标准化。
    /// </summary>
    public static void BuildWindow(float[] mel, int melFrames, int coreStart, float[] dest)
    {
        Array.Fill(dest, SilenceLogMel);
        var srcStart = coreStart - ContextMelFrames;
        var t = 0;
        var copyFrom = Math.Max(0, -srcStart);
        var copyTo = Math.Min(WindowMelFrames, melFrames - srcStart);
        if (copyTo > copyFrom)
        {
            for (t = copyFrom; t < copyTo; t++)
            {
                var srcFrame = srcStart + t;
                var srcOp = srcFrame * NMels;
                for (var band = 0; band < NMels; band++)
                {
                    dest[band * WindowMelFrames + t] = mel[srcOp + band];
                }
            }
        }

        // Standardise the whole window (band-major array, same values as the numpy view).
        double sum = 0;
        for (var i = 0; i < dest.Length; i++)
        {
            sum += dest[i];
        }

        var mean = sum / dest.Length;
        double variance = 0;
        for (var i = 0; i < dest.Length; i++)
        {
            var d = dest[i] - mean;
            variance += d * d;
        }

        var std = Math.Sqrt(variance / dest.Length);
        var inv = (float)(1.0 / (std + 1e-5));
        var meanF = (float)mean;
        for (var i = 0; i < dest.Length; i++)
        {
            dest[i] = (dest[i] - meanF) * inv;
        }
    }

    private static void Fft(float[] re, float[] im)
    {
        const int n = NFft;
        for (int i = 1, j = 0; i < n; i++)
        {
            var bit = n >> 1;
            for (; (j & bit) != 0; bit >>= 1)
            {
                j ^= bit;
            }

            j ^= bit;
            if (i < j)
            {
                (re[i], re[j]) = (re[j], re[i]);
                (im[i], im[j]) = (im[j], im[i]);
            }
        }

        for (var len = 2; len <= n; len <<= 1)
        {
            var angle = -2.0 * Math.PI / len;
            var wRe = (float)Math.Cos(angle);
            var wIm = (float)Math.Sin(angle);
            var half = len >> 1;
            for (var block = 0; block < n; block += len)
            {
                var curRe = 1f;
                var curIm = 0f;
                for (var j = 0; j < half; j++)
                {
                    var u = block + j;
                    var v = u + half;
                    var vr = re[v] * curRe - im[v] * curIm;
                    var vi = re[v] * curIm + im[v] * curRe;
                    re[v] = re[u] - vr;
                    im[v] = im[u] - vi;
                    re[u] += vr;
                    im[u] += vi;
                    var nextRe = curRe * wRe - curIm * wIm;
                    curIm = curRe * wIm + curIm * wRe;
                    curRe = nextRe;
                }
            }
        }
    }
}
