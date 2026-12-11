using System.Globalization;
using System.IO;

namespace Zilux2.Stems;

/// <summary>
/// 多轨落盘：残差统一归 other，inst 由其余轨求和重写，六轨相加 == 原音。
/// 抽成独立类型是为了让 tools/stems-proto 的验收 CLI 直接链接同一份实现，
/// 避免「测试代码写一套、线上服务写另一套」。
/// </summary>
internal static class SixStemWriter
{
    internal static string VocalsPath(string directory, int window) => StemPath(directory, window, "vocals");

    internal static string InstrumentalPath(string directory, int window) => StemPath(directory, window, "inst");

    internal static string DrumsPath(string directory, int window) => StemPath(directory, window, "drums");

    internal static string BassPath(string directory, int window) => StemPath(directory, window, "bass");

    internal static string OtherPath(string directory, int window) => StemPath(directory, window, "other");

    internal static string GuitarPath(string directory, int window) => StemPath(directory, window, "guitar");

    internal static string PianoPath(string directory, int window) => StemPath(directory, window, "piano");

    internal static string StemPath(string directory, int window, string stem) =>
        Path.Combine(directory, string.Create(CultureInfo.InvariantCulture, $"w{window:D3}.{stem}.wav"));

    /// <summary>
    /// 6 轨落盘：写 drums/bass/other/guitar/piano，残差补进 other，inst 重写为五轨之和
    /// （vocals 由调用方先写）。返回残差归位后的重建误差（dBFS）。
    /// </summary>
    internal static double WriteSixStem(
        string windowDirectory,
        int window,
        StemSeparationResult separation,
        float[] mixLeft,
        float[] mixRight)
    {
        if (!separation.HasSixStems)
        {
            throw new HtdemucsException("model-incompatible", "当前模型不是 6 轨模型，无法写 6 轨缓存");
        }

        var frames = separation.Frames;
        var drumLeft = separation.StemLeft[HtdemucsSession.DrumStemIndex];
        var drumRight = separation.StemRight[HtdemucsSession.DrumStemIndex];
        var bassLeft = separation.StemLeft[HtdemucsSession.BassStemIndex];
        var bassRight = separation.StemRight[HtdemucsSession.BassStemIndex];
        var otherLeft = separation.StemLeft[HtdemucsSession.OtherStemIndex];
        var otherRight = separation.StemRight[HtdemucsSession.OtherStemIndex];
        var guitarLeft = separation.StemLeft[HtdemucsSession.GuitarStemIndex];
        var guitarRight = separation.StemRight[HtdemucsSession.GuitarStemIndex];
        var pianoLeft = separation.StemLeft[HtdemucsSession.PianoStemIndex];
        var pianoRight = separation.StemRight[HtdemucsSession.PianoStemIndex];
        var vocalsLeft = separation.VocalsLeft;
        var vocalsRight = separation.VocalsRight;

        var foldPeak = 0f;
        var rawPeak = 0f;
        for (var i = 0; i < frames; i++)
        {
            var residualLeft = mixLeft[i] -
                (vocalsLeft[i] + drumLeft[i] + bassLeft[i] + otherLeft[i] + guitarLeft[i] + pianoLeft[i]);
            var residualRight = mixRight[i] -
                (vocalsRight[i] + drumRight[i] + bassRight[i] + otherRight[i] + guitarRight[i] + pianoRight[i]);
            rawPeak = MathF.Max(rawPeak, MathF.Max(MathF.Abs(residualLeft), MathF.Abs(residualRight)));
            otherLeft[i] += residualLeft;
            otherRight[i] += residualRight;
            foldPeak = MathF.Max(
                foldPeak,
                MathF.Max(
                    MathF.Abs(mixLeft[i] -
                        (vocalsLeft[i] + drumLeft[i] + bassLeft[i] + otherLeft[i] + guitarLeft[i] + pianoLeft[i])),
                    MathF.Abs(mixRight[i] -
                        (vocalsRight[i] + drumRight[i] + bassRight[i] + otherRight[i] + guitarRight[i] + pianoRight[i]))));
        }

        StemWav.Write16(DrumsPath(windowDirectory, window), drumLeft, drumRight, frames);
        StemWav.Write16(BassPath(windowDirectory, window), bassLeft, bassRight, frames);
        StemWav.Write16(OtherPath(windowDirectory, window), otherLeft, otherRight, frames);
        StemWav.Write16(GuitarPath(windowDirectory, window), guitarLeft, guitarRight, frames);
        StemWav.Write16(PianoPath(windowDirectory, window), pianoLeft, pianoRight, frames);

        var sumLeft = new float[frames];
        var sumRight = new float[frames];
        var residualPeak = 0f;
        for (var i = 0; i < frames; i++)
        {
            var left = drumLeft[i] + bassLeft[i] + otherLeft[i] + guitarLeft[i] + pianoLeft[i];
            var right = drumRight[i] + bassRight[i] + otherRight[i] + guitarRight[i] + pianoRight[i];
            sumLeft[i] = left;
            sumRight[i] = right;
            var residual = MathF.Max(
                MathF.Abs(left - separation.InstrumentalLeft[i]),
                MathF.Abs(right - separation.InstrumentalRight[i]));
            if (residual > residualPeak)
            {
                residualPeak = residual;
            }
        }

        StemWav.Write16(InstrumentalPath(windowDirectory, window), sumLeft, sumRight, frames);
        var reconErrorDbfs = ToDbfs(foldPeak);
        HostLog.Info(
            $"stems.inst-sum-six window={window} stems=6 frames={frames} " +
            $"residualDbfs={ToDbfs(residualPeak):0.#} rawDbfs={ToDbfs(rawPeak):0.#} " +
            $"foldedDbfs={reconErrorDbfs:0.#}");
        return reconErrorDbfs;
    }

    /// <summary>
    /// 4 轨落盘：写 drums/bass/other，残差归 other，inst 重写为三轨之和。
    /// 2 轨模式下不调用它，inst 仍是 mix − vocals。
    /// </summary>
    internal static double WriteFourStem(
        string windowDirectory,
        int window,
        StemSeparationResult separation,
        float[] mixLeft,
        float[] mixRight)
    {
        var frames = separation.Frames;
        var drumLeft = separation.StemLeft[HtdemucsSession.DrumStemIndex];
        var drumRight = separation.StemRight[HtdemucsSession.DrumStemIndex];
        var bassLeft = separation.StemLeft[HtdemucsSession.BassStemIndex];
        var bassRight = separation.StemRight[HtdemucsSession.BassStemIndex];
        var otherLeft = separation.StemLeft[HtdemucsSession.OtherStemIndex];
        var otherRight = separation.StemRight[HtdemucsSession.OtherStemIndex];
        var vocalsLeft = separation.VocalsLeft;
        var vocalsRight = separation.VocalsRight;

        var foldPeak = 0f;
        var rawPeak = 0f;
        for (var i = 0; i < frames; i++)
        {
            var residualLeft = mixLeft[i] - (vocalsLeft[i] + drumLeft[i] + bassLeft[i] + otherLeft[i]);
            var residualRight = mixRight[i] - (vocalsRight[i] + drumRight[i] + bassRight[i] + otherRight[i]);
            rawPeak = MathF.Max(rawPeak, MathF.Max(MathF.Abs(residualLeft), MathF.Abs(residualRight)));
            otherLeft[i] += residualLeft;
            otherRight[i] += residualRight;
            foldPeak = MathF.Max(
                foldPeak,
                MathF.Max(
                    MathF.Abs(mixLeft[i] - (vocalsLeft[i] + drumLeft[i] + bassLeft[i] + otherLeft[i])),
                    MathF.Abs(mixRight[i] - (vocalsRight[i] + drumRight[i] + bassRight[i] + otherRight[i]))));
        }

        StemWav.Write16(DrumsPath(windowDirectory, window), drumLeft, drumRight, frames);
        StemWav.Write16(BassPath(windowDirectory, window), bassLeft, bassRight, frames);
        StemWav.Write16(OtherPath(windowDirectory, window), otherLeft, otherRight, frames);

        var sumLeft = new float[frames];
        var sumRight = new float[frames];
        var residualPeak = 0f;
        for (var i = 0; i < frames; i++)
        {
            var left = drumLeft[i] + bassLeft[i] + otherLeft[i];
            var right = drumRight[i] + bassRight[i] + otherRight[i];
            sumLeft[i] = left;
            sumRight[i] = right;
            var residual = MathF.Max(
                MathF.Abs(left - separation.InstrumentalLeft[i]),
                MathF.Abs(right - separation.InstrumentalRight[i]));
            if (residual > residualPeak)
            {
                residualPeak = residual;
            }
        }

        StemWav.Write16(InstrumentalPath(windowDirectory, window), sumLeft, sumRight, frames);
        var reconErrorDbfs = ToDbfs(foldPeak);
        HostLog.Info(
            $"stems.inst-sum window={window} frames={frames} residualDbfs={ToDbfs(residualPeak):0.#} " +
            $"rawDbfs={ToDbfs(rawPeak):0.#} foldedDbfs={reconErrorDbfs:0.#}");
        return reconErrorDbfs;
    }

    private static double ToDbfs(float amplitude) =>
        amplitude <= 0f ? double.NegativeInfinity : 20d * Math.Log10(amplitude);
}
