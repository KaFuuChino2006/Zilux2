using System.IO;
using System.Security.Cryptography;
using System.Text;

namespace Zilux2.Online.Soda;

/// <summary>
/// 汽水音乐的音频是 <b>CENC-AES-CTR</b> 加密的 MP4（`encrypt_info.encryption_method = "cenc-aes-ctr"`，
/// 每个档位都带，实测 `_qishui/probe_cenc.cjs`）。客户端把这活交给原生 demuxer：`decodeSpade(spade_a)`
/// 得到 128 位密钥，再 `setDemuxerArg("decryption_key")`（player-B5NzhfEd.js）。
///
/// 这里做同样的事，纯托管：
///   1. `senc` 里每个样本 8 字节 IV + 8 字节全零计数器 → AES-128-CTR 就地解密 `mdat` 样本；
///   2. 把 `enca` 样本条目改回 `mp4a`、删掉 `sinf`，并从 `stbl` 删掉 `senc/saiz/saio`；
///   3. 用 `free` 盒子把 `moov` 补回原大小，`stco` 里的绝对偏移因此保持有效（不必重写）。
///
/// 输出是标准 M4A，交给本地 HTTP 服务（`/api/stream` → `ServeCachedAudioAsync`）按 Range 播放。
/// </summary>
internal static class SodaCenc
{
    private static readonly HashSet<string> Containers = new(StringComparer.Ordinal)
    {
        "moov", "trak", "mdia", "minf", "stbl", "edts", "dinf", "udta", "sinf", "schi", "mvex",
    };

    private static readonly HashSet<string> Dropped = new(StringComparer.Ordinal)
    {
        "sinf", "senc", "saiz", "saio",
    };

    internal static byte[]? TryDecrypt(byte[] source, string keyHex, out string error)
    {
        error = string.Empty;
        try
        {
            var key = Convert.FromHexString(keyHex.Trim());
            if (key.Length != 16)
            {
                error = $"密钥长度 {key.Length} 字节，应为 16";
                return null;
            }

            var top = ReadBoxes(source, 0, source.Length);
            var moov = top.FirstOrDefault(box => box.Type == "moov");
            var mdat = top.FirstOrDefault(box => box.Type == "mdat");
            if (moov.Type != "moov" || mdat.Type != "mdat")
            {
                error = "不是带 moov/mdat 的 MP4";
                return null;
            }

            if (FindBox(source, moov, "stsz") is not { } stsz
                || FindBox(source, moov, "senc") is not { } senc
                || (FindBox(source, moov, "stco") ?? FindBox(source, moov, "co64")) is not { } stco
                || FindBox(source, moov, "stsc") is not { } stsc)
            {
                error = "缺少 stsz/senc/stco/stsc，无法解密";
                return null;
            }

            var sampleCount = (int)ReadU32(source, (int)stsz.PayloadStart + 8);
            var uniformSize = ReadU32(source, (int)stsz.PayloadStart + 4);
            if (sampleCount <= 0)
            {
                error = "样本数为 0";
                return null;
            }

            var sencIvBytes = senc.Size - 16;
            if (sencIvBytes % sampleCount != 0 || sencIvBytes / sampleCount != 8)
            {
                error = $"senc IV 结构不支持（每样本 {(double)sencIvBytes / sampleCount:F1} 字节）";
                return null;
            }

            var sizes = new int[sampleCount];
            for (var i = 0; i < sampleCount; i++)
            {
                sizes[i] = uniformSize != 0 ? (int)uniformSize : (int)ReadU32(source, (int)stsz.PayloadStart + 12 + i * 4);
            }

            var chunkCount = (int)ReadU32(source, (int)stco.PayloadStart + 4);
            var chunkOffsets = new long[chunkCount];
            var wide = stco.Type == "co64";
            for (var i = 0; i < chunkCount; i++)
            {
                chunkOffsets[i] = wide
                    ? (long)ReadU64(source, (int)stco.PayloadStart + 8 + i * 8)
                    : ReadU32(source, (int)stco.PayloadStart + 8 + i * 4);
            }

            var runCount = (int)ReadU32(source, (int)stsc.PayloadStart + 4);
            var runs = new (uint First, uint PerChunk)[runCount];
            for (var i = 0; i < runCount; i++)
            {
                var at = (int)stsc.PayloadStart + 8 + i * 12;
                runs[i] = (ReadU32(source, at), ReadU32(source, at + 4));
            }

            var decrypted = (byte[])source.Clone();
            var sampleIndex = 0;
            for (var chunk = 0; chunk < chunkCount && sampleIndex < sampleCount; chunk++)
            {
                var perChunk = RunsPerChunk(runs, chunk);
                var offset = chunkOffsets[chunk];
                for (var i = 0; i < perChunk && sampleIndex < sampleCount; i++)
                {
                    var size = sizes[sampleIndex];
                    if (offset + size > decrypted.Length)
                    {
                        error = $"样本 {sampleIndex} 越界（offset={offset} size={size}）";
                        return null;
                    }

                    var iv = new byte[8];
                    Array.Copy(source, (int)senc.PayloadStart + 8 + sampleIndex * 8, iv, 0, 8);
                    DecryptCtr(key, iv, decrypted, (int)offset, size);
                    offset += size;
                    sampleIndex++;
                }
            }

            if (sampleIndex != sampleCount)
            {
                error = $"只解密了 {sampleIndex}/{sampleCount} 个样本（stco/stsc 与 stsz 不一致）";
                return null;
            }

            var newMoov = Rewrite(source, moov);
            var padLength = moov.Size - newMoov.Length;
            var output = new MemoryStream(source.Length);
            foreach (var box in top)
            {
                if (box.Type == "moov")
                {
                    output.Write(newMoov);
                    WritePadding(output, padLength);
                    continue;
                }

                if (box.Type == "mdat")
                {
                    output.Write(source, (int)box.Offset, (int)(box.PayloadStart - box.Offset));
                    output.Write(decrypted, (int)box.PayloadStart, (int)(box.End - box.PayloadStart));
                    continue;
                }

                output.Write(source, (int)box.Offset, (int)box.Size);
            }

            return output.ToArray();
        }
        catch (Exception exception)
        {
            error = $"{exception.GetType().Name}: {exception.Message}";
            return null;
        }
    }

    private static uint RunsPerChunk((uint First, uint PerChunk)[] runs, int chunkIndex)
    {
        var result = runs.Length > 0 ? runs[0].PerChunk : 0;
        foreach (var run in runs)
        {
            if (run.First <= chunkIndex + 1)
            {
                result = run.PerChunk;
            }
            else
            {
                break;
            }
        }

        return result;
    }

    private static void WritePadding(Stream output, long padLength)
    {
        if (padLength == 0)
        {
            return;
        }

        if (padLength < 8)
        {
            throw new InvalidDataException($"moov 需要补 {padLength} 字节，装不下 free 盒子");
        }

        Span<byte> header = stackalloc byte[8];
        WriteU32(header, 0, (uint)padLength);
        Encoding.ASCII.GetBytes("free", header[4..]);
        output.Write(header);
        output.Write(new byte[padLength - 8]);
    }

    private static void DecryptCtr(byte[] key, byte[] iv8, byte[] buffer, int offset, int count)
    {
        using var aes = Aes.Create();
        aes.Mode = CipherMode.ECB;
        aes.Padding = PaddingMode.None;
        aes.Key = key;
        using var transform = aes.CreateEncryptor();

        var counter = new byte[16];
        Array.Copy(iv8, counter, 8); // 后 8 字节是块计数器，从 0 开始
        var keyStream = new byte[16];
        var position = offset;
        var remaining = count;
        while (remaining > 0)
        {
            transform.TransformBlock(counter, 0, 16, keyStream, 0);
            var take = Math.Min(16, remaining);
            for (var i = 0; i < take; i++)
            {
                buffer[position + i] ^= keyStream[i];
            }

            position += take;
            remaining -= take;
            for (var i = 15; i >= 8; i--)
            {
                if (++counter[i] != 0)
                {
                    break;
                }
            }
        }
    }

    private static byte[] Rewrite(byte[] source, Box box, bool insideSampleEntry = false)
    {
        if (box.Type == "enca" && insideSampleEntry)
        {
            // AudioSampleEntry 固定头 28 字节，之后是子盒子（esds 保序保留，sinf 丢掉）。
            // 原名在 sinf/frma 里：AAC 档是 mp4a，无损档是 fLaC，必须还回原名否则解码器认不出。
            var children = ReadBoxes(source, box.PayloadStart + 28, box.End);
            var originalType = "mp4a";
            var sinf = children.FirstOrDefault(child => child.Type == "sinf");
            if (sinf.Type == "sinf")
            {
                var frma = FindBox(source, sinf, "frma");
                if (frma is not null)
                {
                    originalType = Encoding.ASCII.GetString(source, (int)frma.Value.PayloadStart, 4);
                }
            }

            var kept = children
                .Where(child => !Dropped.Contains(child.Type))
                .Select(child => Rewrite(source, child))
                .ToArray();
            var payload = new byte[28 + kept.Sum(child => child.Length)];
            Array.Copy(source, (int)box.PayloadStart, payload, 0, 28);
            var at = 28;
            foreach (var child in kept)
            {
                Array.Copy(child, 0, payload, at, child.Length);
                at += child.Length;
            }

            return NewBox(originalType, payload);
        }

        if (box.Type == "stsd")
        {
            var entries = ReadBoxes(source, box.PayloadStart + 8, box.End)
                .Select(entry => Rewrite(source, entry, insideSampleEntry: true))
                .ToArray();
            var payload = new byte[8 + entries.Sum(entry => entry.Length)];
            Array.Copy(source, (int)box.PayloadStart, payload, 0, 8);
            var at = 8;
            foreach (var entry in entries)
            {
                Array.Copy(entry, 0, payload, at, entry.Length);
                at += entry.Length;
            }

            return NewBox("stsd", payload);
        }

        if (Containers.Contains(box.Type))
        {
            var children = ReadBoxes(source, box.PayloadStart, box.End)
                .Where(child => !(box.Type == "stbl" && Dropped.Contains(child.Type)))
                .Select(child => Rewrite(source, child))
                .ToArray();
            return NewBox(box.Type, children);
        }

        var raw = new byte[box.Size];
        Array.Copy(source, (int)box.Offset, raw, 0, (int)box.Size);
        return raw;
    }

    private static byte[] NewBox(string type, params byte[][] children)
    {
        var payloadLength = children.Sum(child => child.Length);
        var result = new byte[8 + payloadLength];
        WriteU32(result, 0, (uint)result.Length);
        Encoding.ASCII.GetBytes(type, result.AsSpan(4, 4));
        var at = 8;
        foreach (var child in children)
        {
            Array.Copy(child, 0, result, at, child.Length);
            at += child.Length;
        }

        return result;
    }

    private static Box? FindBox(byte[] source, Box parent, string type)
    {
        foreach (var child in ReadBoxes(source, parent.PayloadStart, parent.End))
        {
            if (child.Type == type)
            {
                return child;
            }

            if (Containers.Contains(child.Type) || child.Type == "stsd")
            {
                var found = FindBox(source, child, type);
                if (found is not null)
                {
                    return found;
                }
            }
        }

        return null;
    }

    private static List<Box> ReadBoxes(byte[] source, long start, long end)
    {
        var boxes = new List<Box>();
        var position = start;
        while (position + 8 <= end)
        {
            var size = ReadU32(source, (int)position);
            var type = Encoding.ASCII.GetString(source, (int)position + 4, 4);
            var header = 8L;
            long boxSize = size;
            if (size == 1)
            {
                boxSize = (long)ReadU64(source, (int)position + 8);
                header = 16;
            }
            else if (size == 0)
            {
                boxSize = end - position;
            }

            if (boxSize < header || position + boxSize > end)
            {
                throw new InvalidDataException($"盒子 {type} 长度非法：{boxSize} @ {position}");
            }

            boxes.Add(new Box(position, header, boxSize, type));
            position += boxSize;
        }

        return boxes;
    }

    private static uint ReadU32(byte[] source, int at) =>
        (uint)(source[at] << 24 | source[at + 1] << 16 | source[at + 2] << 8 | source[at + 3]);

    private static ulong ReadU64(byte[] source, int at) =>
        (ulong)ReadU32(source, at) << 32 | ReadU32(source, at + 4);

    private static void WriteU32(byte[] target, int at, uint value)
    {
        target[at] = (byte)(value >> 24);
        target[at + 1] = (byte)(value >> 16);
        target[at + 2] = (byte)(value >> 8);
        target[at + 3] = (byte)value;
    }

    private static void WriteU32(Span<byte> target, int at, uint value)
    {
        target[at] = (byte)(value >> 24);
        target[at + 1] = (byte)(value >> 16);
        target[at + 2] = (byte)(value >> 8);
        target[at + 3] = (byte)value;
    }

    private readonly record struct Box(long Offset, long Header, long Size, string Type)
    {
        public long PayloadStart => Offset + Header;

        public long End => Offset + Size;
    }
}
