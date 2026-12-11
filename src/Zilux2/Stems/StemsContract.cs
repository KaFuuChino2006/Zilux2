namespace Zilux2.Stems;

/// <summary>契约里写死的音频参数（docs/zilux2-stems-contract.md §2.1）。</summary>
internal static class StemsContract
{
    internal const int SampleRate = 44_100;

    /// <summary>一个窗口 30 s；缓存文件名与窗口号都以它为单位。</summary>
    internal const int WindowMs = 30_000;

    internal const int WindowFrames = WindowMs * SampleRate / 1000;

    /// <summary>HTDemucs 的段长（样本）；模型输入维度必须是它，宿主据此分窗。</summary>
    internal const int SegmentFrames = 343_980;

    internal const int MinWindowSec = 10;
    internal const int MaxWindowSec = 30;
    internal const int DefaultWindowSec = 30;

    /// <summary>2 轨（vocals/instrumental）是默认视图。</summary>
    internal const int TwoStemCount = 2;

    /// <summary>旧 4 轨视图（drums/bass/other/vocals）。</summary>
    internal const int FourStemCount = 4;

    /// <summary>6s 模型（drums/bass/other/vocals/guitar/piano）。</summary>
    internal const int SixStemCount = 6;

    /// <summary>模型槽位顺序；缓存文件名、API stem 参数与日志都按这个顺序。</summary>
    internal static readonly string[] StemNames = { "drums", "bass", "other", "vocals", "guitar", "piano" };

    /// <summary>把外部传入的 stems 归一：只接受 2/4/6，其余返回 0（调用方报 400）。</summary>
    internal static int NormalizeStemCount(long value) => value switch
    {
        TwoStemCount => TwoStemCount,
        FourStemCount => FourStemCount,
        SixStemCount => SixStemCount,
        _ => 0,
    };
}
