using System.Text.Json.Serialization;

namespace Zilux2.Lyrics;

// ── /api/lyric-align request ────────────────────────────────────────────────

internal sealed class LyricAlignLineRequest
{
    public long? TimeMs { get; set; }

    public string Text { get; set; } = string.Empty;
}

internal sealed class LyricAlignRequest
{
    public string Source { get; set; } = string.Empty;

    public string? Id { get; set; }

    public string? Rel { get; set; }

    public string? Quality { get; set; }

    public bool Force { get; set; }

    /// <summary>忽略可信阈值与最低可信行占比，把所有已对齐的行都当作可信返回（自定义歌词编辑器「强制逐词」用）。</summary>
    public bool IgnoreTrust { get; set; }

    public List<LyricAlignLineRequest> Lines { get; set; } = new();
}

// ── /api/lyric-align response ───────────────────────────────────────────────

internal sealed class LyricAlignWordResponse
{
    public string Text { get; set; } = string.Empty;

    public int StartMs { get; set; }

    public int EndMs { get; set; }

    /// <summary>UTF-16 起止下标（宿主侧字符串索引）。</summary>
    public int Start { get; set; }

    public int End { get; set; }
}

internal sealed class LyricAlignLineResponse
{
    public int Index { get; set; }

    public bool Trusted { get; set; }

    public float Confidence { get; set; }

    public int? StartMs { get; set; }

    public int? EndMs { get; set; }

    public List<LyricAlignWordResponse> Words { get; set; } = new();
}

internal sealed class LyricAlignStatsResponse
{
    public int TrustedLines { get; set; }

    public int TotalLines { get; set; }

    public int SungLines { get; set; }

    public long ElapsedMs { get; set; }

    public bool Cached { get; set; }
}

internal sealed class LyricAlignResponse
{
    public bool Ok { get; set; }

    public string TrackKey { get; set; } = string.Empty;

    public string Model { get; set; } = string.Empty;

    public int? OffsetMs { get; set; }

    public List<LyricAlignLineResponse> Lines { get; set; } = new();

    public LyricAlignStatsResponse Stats { get; set; } = new();
}

internal sealed class LyricAlignStatusResponse
{
    public bool Ok { get; set; }

    public bool Ready { get; set; }

    public string Model { get; set; } = string.Empty;

    public string AlignerVersion { get; set; } = string.Empty;

    public string? Sha256 { get; set; }

    public long ModelBytes { get; set; }

    public string? Directory { get; set; }

    public string? ModelFile { get; set; }

    public string? PronunciationFile { get; set; }

    public long PronunciationBytes { get; set; }

    public bool PronunciationLoaded { get; set; }

    public string? Error { get; set; }
}

internal sealed class LyricAlignOutcome
{
    public bool Ok { get; init; }

    public LyricAlignResponse? Response { get; init; }

    public string Code { get; init; } = string.Empty;

    public string Message { get; init; } = string.Empty;

    public static LyricAlignOutcome Success(LyricAlignResponse response) =>
        new() { Ok = true, Response = response };

    public static LyricAlignOutcome Failure(string code, string message) =>
        new() { Ok = false, Code = code, Message = message };
}

[JsonSourceGenerationOptions(
    PropertyNamingPolicy = JsonKnownNamingPolicy.CamelCase,
    DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull,
    PropertyNameCaseInsensitive = true)]
[JsonSerializable(typeof(LyricAlignRequest))]
[JsonSerializable(typeof(LyricAlignResponse))]
[JsonSerializable(typeof(LyricAlignStatusResponse))]
internal partial class LyricAlignJsonContext : JsonSerializerContext
{
}
