using System.Buffers.Binary;
using System.IO;
using System.Text;

namespace Zilux2.Stems;

/// <summary>
/// 44.1 kHz / 16-bit / 立体声 WAV 的读写。
/// 从 <see cref="StemSeparationService"/> 里拆出来，让 tools/stems-proto 的六轨验收程序
/// 能直接编译同一份写盘代码，不用把整个服务搬过去。
/// </summary>
internal static class StemWav
{
    private const int Channels = 2;
    private const int BitsPerSample = 16;
    private const int BytesPerFrame = Channels * BitsPerSample / 8;

    /// <summary>只解析头部拿 data 帧数；不是 44.1k/16-bit/立体声就返回 0。</summary>
    internal static long ReadFrameCount(string path)
    {
        try
        {
            using var stream = new FileStream(
                path,
                FileMode.Open,
                FileAccess.Read,
                FileShare.ReadWrite,
                64 * 1024,
                FileOptions.SequentialScan);
            using var reader = new BinaryReader(stream, Encoding.ASCII, leaveOpen: true);
            if (new string(reader.ReadChars(4)) != "RIFF")
            {
                return 0;
            }

            reader.ReadInt32();
            if (new string(reader.ReadChars(4)) != "WAVE")
            {
                return 0;
            }

            while (stream.Position + 8 <= stream.Length)
            {
                var id = new string(reader.ReadChars(4));
                var size = reader.ReadInt32();
                if (size < 0)
                {
                    return 0;
                }

                if (id == "fmt ")
                {
                    var format = reader.ReadInt16();
                    var channels = reader.ReadInt16();
                    var sampleRate = reader.ReadInt32();
                    reader.ReadInt32();
                    reader.ReadInt16();
                    reader.ReadInt16();
                    if (format != 1 || channels != Channels || sampleRate != StemsContract.SampleRate)
                    {
                        return 0;
                    }

                    var remaining = size - 16;
                    if (remaining > 0)
                    {
                        stream.Position += remaining + (size & 1);
                    }
                    else if ((size & 1) != 0)
                    {
                        stream.Position += 1;
                    }
                }
                else if (id == "data")
                {
                    return size / BytesPerFrame;
                }
                else
                {
                    stream.Position += size + (size & 1);
                }
            }

            return 0;
        }
        catch (Exception exception) when (
            exception is IOException or UnauthorizedAccessException or EndOfStreamException)
        {
            return 0;
        }
    }

    internal static void Write16(string path, float[] left, float[] right, int frames)
    {
        // 唯一临时名：多实例/同一窗口被两条 flight 同时写时，共用 path+".tmp"
        // 会在 FileShare.None 上抛 IOException（被上层 catch 吞掉 → 缓存静默丢失），
        // finally 里的 TryDelete 还可能删掉别人正在写的文件。
        var temp = path + "." + Guid.NewGuid().ToString("N") + ".tmp";
        try
        {
            using (var stream = new FileStream(
                       temp,
                       FileMode.Create,
                       FileAccess.Write,
                       FileShare.None,
                       64 * 1024,
                       FileOptions.SequentialScan))
            {
                var dataBytes = frames * BytesPerFrame;
                Span<byte> header = stackalloc byte[44];
                WriteHeader(header, dataBytes);
                stream.Write(header);

                var buffer = new byte[4096 * BytesPerFrame];
                var index = 0;
                while (index < frames)
                {
                    var block = Math.Min(4096, frames - index);
                    for (var i = 0; i < block; i++)
                    {
                        BinaryPrimitives.WriteInt16LittleEndian(
                            buffer.AsSpan(i * BytesPerFrame),
                            ToInt16(left[index + i]));
                        BinaryPrimitives.WriteInt16LittleEndian(
                            buffer.AsSpan(i * BytesPerFrame + 2),
                            ToInt16(right[index + i]));
                    }

                    stream.Write(buffer.AsSpan(0, block * BytesPerFrame));
                    index += block;
                }
            }

            File.Move(temp, path, overwrite: true);
        }
        finally
        {
            TryDelete(temp);
        }
    }

    private static void WriteHeader(Span<byte> header, int dataBytes)
    {
        "RIFF"u8.CopyTo(header);
        BinaryPrimitives.WriteInt32LittleEndian(header[4..], 36 + dataBytes);
        "WAVEfmt "u8.CopyTo(header[8..]);
        BinaryPrimitives.WriteInt32LittleEndian(header[16..], 16);
        BinaryPrimitives.WriteInt16LittleEndian(header[20..], 1);
        BinaryPrimitives.WriteInt16LittleEndian(header[22..], Channels);
        BinaryPrimitives.WriteInt32LittleEndian(header[24..], StemsContract.SampleRate);
        BinaryPrimitives.WriteInt32LittleEndian(
            header[28..],
            StemsContract.SampleRate * Channels * (BitsPerSample / 8));
        BinaryPrimitives.WriteInt16LittleEndian(header[32..], Channels * (BitsPerSample / 8));
        BinaryPrimitives.WriteInt16LittleEndian(header[34..], BitsPerSample);
        "data"u8.CopyTo(header[36..]);
        BinaryPrimitives.WriteInt32LittleEndian(header[40..], dataBytes);
    }

    private static short ToInt16(float value)
    {
        var scaled = value * 32768f;
        scaled = MathF.Max(-32768f, MathF.Min(32767f, scaled));
        return (short)MathF.Round(scaled);
    }

    internal static void TryDelete(string path)
    {
        try
        {
            if (File.Exists(path))
            {
                File.Delete(path);
            }
        }
        catch
        {
            // 临时文件删不掉不影响结果。
        }
    }
}
