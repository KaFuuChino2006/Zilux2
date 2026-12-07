namespace Zilux2.AirPlay.Audio;

/// <summary>
/// Transport-level counters for one live receiver session, surfaced to the settings "投送诊断"
/// block and the host log. Optional: transports that cannot report a counter leave it at 0 and
/// set <see cref="Available"/> to false.
/// </summary>
internal sealed class AirPlayConnectionSnapshot
{
    public static AirPlayConnectionSnapshot Empty { get; } = new() { Available = false };

    public bool Available { get; init; } = true;

    /// <summary>HAP-encrypted RTSP session (AirPlay 2) instead of classic RAOP.</summary>
    public bool Encrypted { get; init; }

    public string TimingProtocol { get; init; } = string.Empty;

    public int PacketsSent { get; init; }

    public int ControlPacketsReceived { get; init; }

    public int ResendRequests { get; init; }

    public int ResendResponses { get; init; }

    public int AudioHistoryCount { get; init; }

    public int FeedbackRequests { get; init; }

    public int LastFeedbackStatus { get; init; }

    public int LastTeardownStatus { get; init; }

    public string? LastError { get; init; }
}

/// <summary>Aggregated sender stats rendered by the settings panel and written to host.log.</summary>
internal sealed class AirPlayStats
{
    public string State { get; init; } = "idle";

    public int LatencyMilliseconds { get; init; }

    public int BufferMilliseconds { get; init; }

    public long FramesSent { get; init; }

    public long CaptureReads { get; init; }

    public long CaptureTimeouts { get; init; }

    public long EncodeFailures { get; init; }

    public long Underruns { get; init; }

    public long TrimmedSamples { get; init; }

    public bool AutoBufferTarget { get; init; }

    public int BufferedMilliseconds { get; init; }

    public int JitterMilliseconds { get; init; }

    public int EstimatedLatencyMilliseconds { get; init; }

    public int ReceiverLatencyMilliseconds { get; init; }

    public int ReconnectAttempts { get; init; }

    public IReadOnlyList<AirPlayReceiverStats> Receivers { get; init; } = Array.Empty<AirPlayReceiverStats>();
}

internal sealed class AirPlayReceiverStats
{
    public string Id { get; init; } = string.Empty;

    public string Name { get; init; } = string.Empty;

    public string Host { get; init; } = string.Empty;

    public AirPlayConnectionSnapshot Connection { get; init; } = AirPlayConnectionSnapshot.Empty;
}
