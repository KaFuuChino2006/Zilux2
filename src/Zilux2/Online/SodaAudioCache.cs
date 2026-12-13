using System.Collections.Concurrent;
using System.IO;
using System.Net.Http;
using System.Net.Http.Headers;
using Zilux2.Online.Soda;

namespace Zilux2.Online;

/// <summary>
/// 汽水音乐的「下载 → 解密 → 落盘」缓存。<b>为什么必须整曲落盘</b>：音频是 CENC-AES-CTR 加密的，
/// 解密密文要按 <c>stco/stsc/stsz</c> 顺序解每个样本并重写 <c>moov</c>（见 <see cref="SodaCenc"/>），
/// 这件事没法在字节流上边传边做（后面盒子要回写前面），所以第一次请求先整首拉下来解密成标准 M4A，
/// 之后所有播放/拖动都走 <c>LocalMusicServer.ServeCachedAudioAsync</c> 的本地 Range。
/// </summary>
internal static class SodaAudioCache
{
    private const long MaxAudioBytes = 256L * 1024 * 1024;
    private const string UpstreamUserAgent = "LunaPC/3.9.0(unknown)";

    private static readonly ConcurrentDictionary<string, Task<string?>> InFlight = new(StringComparer.Ordinal);

    public static string Dir => Path.Combine(HostFolders.Root, "soda-cache");

    public static (int Count, long Bytes) Stat()
    {
        try
        {
            if (!Directory.Exists(Dir))
            {
                return (0, 0);
            }

            var files = new DirectoryInfo(Dir).GetFiles("*.m4a");
            return (files.Length, files.Sum(file => file.Length));
        }
        catch (Exception exception) when (exception is IOException or UnauthorizedAccessException)
        {
            return (0, 0);
        }
    }

    public static void Clear()
    {
        try
        {
            if (!Directory.Exists(Dir))
            {
                return;
            }

            foreach (var file in new DirectoryInfo(Dir).GetFiles("*.m4a"))
            {
                file.Delete();
            }
        }
        catch (Exception exception) when (exception is IOException or UnauthorizedAccessException)
        {
            OnlineHttp.Warn($"soda cache clear failed: {exception.GetType().Name}");
        }
    }

    public static string? TryGetPath(string id, string quality)
    {
        var path = FilePath(id, quality);
        return File.Exists(path) ? path : null;
    }

    /// <summary>同一首同档位只解一次：并发请求共享同一个任务，失败不缓存结果。</summary>
    public static async Task<string?> EnsureAsync(
        SodaProvider provider,
        string id,
        string quality,
        CancellationToken cancellationToken)
    {
        var existing = TryGetPath(id, quality);
        if (existing is not null)
        {
            return existing;
        }

        var key = $"{id}|{quality}";
        var task = InFlight.GetOrAdd(key, _ => BuildAsync(provider, id, quality, cancellationToken));
        try
        {
            return await task.ConfigureAwait(false);
        }
        finally
        {
            InFlight.TryRemove(key, out _);
        }
    }

    private static async Task<string?> BuildAsync(
        SodaProvider provider,
        string id,
        string quality,
        CancellationToken cancellationToken)
    {
        try
        {
            var source = await provider.ResolveAudioSourceAsync(id, quality, cancellationToken).ConfigureAwait(false);
            if (source is null)
            {
                OnlineHttp.Warn($"soda cache: no audio source id={id} quality={quality}");
                return null;
            }

            OnlineHttp.Info($"soda cache: downloading id={id} quality={source.Quality} encrypted={source.KeyHex is not null}");
            var bytes = await DownloadAsync(source.Url, cancellationToken).ConfigureAwait(false);
            if (bytes is null)
            {
                return null;
            }

            if (source.KeyHex is not null)
            {
                bytes = SodaCenc.TryDecrypt(bytes, source.KeyHex, out var error);
                if (bytes is null)
                {
                    OnlineHttp.Error($"soda cache: decrypt failed id={id}: {error}");
                    return null;
                }
            }

            var path = FilePath(id, quality);
            Directory.CreateDirectory(Dir);
            Storage.AtomicFile.WriteAllBytes(path, bytes);
            OnlineHttp.Info($"soda cache: ready id={id} quality={source.Quality} bytes={bytes.Length}");
            return path;
        }
        catch (OperationCanceledException)
        {
            throw;
        }
        catch (Exception exception) when (exception is IOException or HttpRequestException or UnauthorizedAccessException)
        {
            OnlineHttp.Error($"soda cache: build failed id={id}", exception);
            return null;
        }
    }

    private static async Task<byte[]?> DownloadAsync(string url, CancellationToken cancellationToken)
    {
        using var request = new HttpRequestMessage(HttpMethod.Get, url);
        request.Headers.TryAddWithoutValidation("user-agent", UpstreamUserAgent);
        request.Headers.TryAddWithoutValidation("accept", "*/*");
        request.Headers.TryAddWithoutValidation("range", "bytes=0-");
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        timeout.CancelAfter(TimeSpan.FromMinutes(2));
        using var response = await OnlineHttp.Client
            .SendAsync(request, HttpCompletionOption.ResponseHeadersRead, timeout.Token)
            .ConfigureAwait(false);
        if ((int)response.StatusCode is not (200 or 206))
        {
            OnlineHttp.Warn($"soda cache: upstream status {(int)response.StatusCode}");
            return null;
        }

        var declared = response.Content.Headers.ContentLength;
        if (declared is > MaxAudioBytes)
        {
            OnlineHttp.Warn($"soda cache: audio too large {declared}");
            return null;
        }

        await using var body = await response.Content.ReadAsStreamAsync(timeout.Token).ConfigureAwait(false);
        using var buffer = new MemoryStream(declared is > 0 and < int.MaxValue ? (int)declared.Value : 8 * 1024 * 1024);
        var chunk = new byte[81920];
        while (true)
        {
            var read = await body.ReadAsync(chunk, timeout.Token).ConfigureAwait(false);
            if (read <= 0)
            {
                break;
            }

            if (buffer.Length + read > MaxAudioBytes)
            {
                OnlineHttp.Warn("soda cache: audio exceeded size limit while reading");
                return null;
            }

            buffer.Write(chunk, 0, read);
        }

        return buffer.ToArray();
    }

    private static string FilePath(string id, string quality)
    {
        var safeId = new string(id.Select(ch => char.IsLetterOrDigit(ch) ? ch : '_').ToArray());
        var safeQuality = new string(quality.Select(ch => char.IsLetterOrDigit(ch) ? ch : '_').ToArray());
        return Path.Combine(Dir, $"{safeId}-{safeQuality}.m4a");
    }
}
