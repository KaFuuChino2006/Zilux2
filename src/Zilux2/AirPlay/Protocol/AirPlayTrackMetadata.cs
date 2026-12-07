using System.Buffers.Binary;
using System.Globalization;
using System.IO;
using System.Text;

namespace Zilux2.AirPlay.Protocol;

/// <summary>
/// Now-playing snapshot forwarded to AirPlay receivers (title/artist/album/duration/position).
/// Artwork travels separately as JPEG bytes (<see cref="IAirPlayConnection.SetArtwork"/>), because
/// receivers expect an <c>image/jpeg</c> SET_PARAMETER body rather than a DMAP item.
/// </summary>
internal sealed class AirPlayTrackMetadata
{
    public string Title { get; init; } = string.Empty;

    public string Artist { get; init; } = string.Empty;

    public string Album { get; init; } = string.Empty;

    public TimeSpan Duration { get; init; }

    public TimeSpan Position { get; init; }

    public bool Playing { get; init; }

    public bool HasTrack => Title.Length > 0 || Artist.Length > 0;

    public bool SameTrack(AirPlayTrackMetadata other)
        => string.Equals(Title, other.Title, StringComparison.Ordinal)
           && string.Equals(Artist, other.Artist, StringComparison.Ordinal)
           && string.Equals(Album, other.Album, StringComparison.Ordinal)
           // 页面每 200ms 报一次位置，duration 偶尔会跳 1~2ms（取整/转码差异）。严格相等会让
           // 同一首歌被当成「换歌」，于是元数据每 200ms 重发一遍。
           && Math.Abs(Duration.TotalMilliseconds - other.Duration.TotalMilliseconds) < 1500;
}

/// <summary>
/// DMAP ("tagged") encoder used by AirPlay senders for now-playing metadata. The body is a flat
/// sequence of 4-byte ASCII tags, a 4-byte big-endian length and the value bytes, wrapped in one
/// <c>mlit</c> container. Receivers ignore unknown tags, so extra fields are harmless.
/// </summary>
internal static class DmapMetadata
{
    /// <summary>Builds the <c>application/x-dmap-tagged</c> body for a track.</summary>
    /// <remarks>
    /// DMAP strings are NUL-terminated and the length includes that byte — receivers (HomePod
    /// in particular) answer 400 when the terminator is missing.
    /// </remarks>
    public static byte[] Encode(AirPlayTrackMetadata metadata)
    {
        using var listing = new MemoryStream(512);
        WriteString(listing, "minm", metadata.Title);
        WriteString(listing, "asar", metadata.Artist);
        WriteString(listing, "asal", metadata.Album);

        // astm is the track duration in milliseconds (uint32 big-endian).
        Span<byte> duration = stackalloc byte[4];
        var milliseconds = (uint)Math.Clamp(metadata.Duration.TotalMilliseconds, 0, uint.MaxValue);
        BinaryPrimitives.WriteUInt32BigEndian(duration, milliseconds);
        WriteItem(listing, "astm", duration.ToArray());

        var items = listing.ToArray();
        using var body = new MemoryStream(items.Length + 12);
        WriteItem(body, "mlit", items);
        return body.ToArray();
    }

    private static void WriteString(Stream target, string tag, string? value)
    {
        var bytes = Encoding.UTF8.GetBytes((value ?? string.Empty) + "\0");
        WriteItem(target, tag, bytes);
    }

    /// <summary>
    /// <c>text/parameters</c> body for the playback position. Values are whole seconds; the first
    /// field is the track start (0), the third the duration, matching what receivers display.
    /// </summary>
    public static byte[] EncodeProgress(TimeSpan position, TimeSpan duration)
    {
        var current = Math.Max(0, (long)position.TotalSeconds);
        var total = Math.Max(0, (long)duration.TotalSeconds);
        var text = string.Create(
            CultureInfo.InvariantCulture,
            $"progress: 0/{current}/{total}\r\n");
        return Encoding.UTF8.GetBytes(text);
    }

    private static void WriteItem(Stream target, string tag, ReadOnlySpan<byte> value)
    {
        Span<byte> header = stackalloc byte[8];
        Encoding.ASCII.GetBytes(tag, header);
        BinaryPrimitives.WriteUInt32BigEndian(header[4..], (uint)value.Length);
        target.Write(header);
        target.Write(value);
    }
}
