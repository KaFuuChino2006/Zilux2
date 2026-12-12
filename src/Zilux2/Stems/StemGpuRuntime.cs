using System;
using System.IO;
using System.IO.Compression;
using System.Net.Http;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Threading;
using System.Threading.Tasks;

namespace Zilux2.Stems;

/// <summary>
/// GPU 组件（CUDA/cuDNN 运行库 + GPU 版 onnxruntime.dll）的按需下载与装载。
///
/// 为什么需要它：安装包默认带 CPU 版 onnxruntime，即使机器有 N 卡也没有 CUDA 执行器。
/// 用户在设置里把后端切到「GPU」时，这里自动把组件包下下来放进
/// %LOCALAPPDATA%\Zilux2\stems\gpu\，再由 DllImport 解析器把 onnxruntime 指到这份 GPU 版 dll 上。
///
/// 组件包来源：
///   1. 环境变量 ZILUX2_STEMS_GPU_URL（逗号分隔多个镜像，优先级最高）；
///   2. GitHub Release 的 zilux2-gpu-runtime-win-x64.zip（与更新同一仓库）。
/// 包结构：onnxruntime.dll、onnxruntime_providers_shared.dll 在根，CUDA/cuDNN dll 在 cuda\ 子目录。
/// </summary>
internal static class StemGpuRuntime
{
    internal const string Idle = "idle";
    internal const string Downloading = "downloading";
    internal const string Ready = "ready";
    internal const string Failed = "failed";

    private const string BundleAssetName = "zilux2-gpu-runtime-win-x64.zip";

    /// <summary>组件包挂在独立 tag 下，不跟主程序版本走。</summary>
    private const string BundleTag = "gpu-runtime-1.31.1";
    private const string UrlEnvironmentVariable = "ZILUX2_STEMS_GPU_URL";

    private static readonly object Gate = new();
    private static readonly HttpClient Client = CreateClient();
    private static string _state = Idle;
    private static long _progressBytes;
    private static long _totalBytes;
    private static string _message = string.Empty;
    private static CancellationTokenSource? _cancel;
    private static bool _resolverInstalled;

    /// <summary>组件目录：%LOCALAPPDATA%\Zilux2\stems\gpu。</summary>
    internal static string Directory => Path.Combine(HostFolders.Root, "stems", "gpu");

    internal static string NativeLibraryPath => Path.Combine(Directory, "onnxruntime.dll");

    /// <summary>组件包里的 CUDA 运行库目录（新版包按 CUDA 12/13 分开放）。</summary>
    internal static string CudaDirectory => Path.Combine(Directory, "cuda");

    /// <summary>
    /// GPU 版 onnxruntime 是否可用：自动补齐目录里有，或者安装包自带（-WithCuda 打的那种，
    /// provider 与 cuda13 运行库都在 exe 同目录）。
    /// </summary>
    internal static bool Available =>
        File.Exists(NativeLibraryPath)
        || (File.Exists(Path.Combine(AppContext.BaseDirectory, "onnxruntime_providers_cuda.dll"))
            && System.IO.Directory.Exists(Path.Combine(AppContext.BaseDirectory, "cuda")));

    /// <summary>组件是否已经装好（GPU 版 dll 在补齐目录，或安装包自带 provider）。</summary>
    internal static bool Installed => Available;

    internal static string State
    {
        get
        {
            lock (Gate)
            {
                if (_state == Downloading)
                {
                    return Downloading;
                }

                if (Installed)
                {
                    return Ready;
                }

                return _state == Failed ? Failed : Idle;
            }
        }
    }

    internal static (string State, long ProgressBytes, long TotalBytes, string Message, string Url) Snapshot()
    {
        var state = State;
        lock (Gate)
        {
            return (state, _progressBytes, _totalBytes, _message, PrimaryUrl());
        }
    }

    /// <summary>把 onnxruntime 的加载路径指到组件目录（没有组件时保持默认，静默跳过）。</summary>
    internal static void InstallResolver()
    {
        lock (Gate)
        {
            if (_resolverInstalled || !File.Exists(NativeLibraryPath))
            {
                return;
            }

            _resolverInstalled = true;
        }

        try
        {
            NativeLibrary.SetDllImportResolver(typeof(StemGpuRuntime).Assembly, (name, assembly, path) =>
            {
                if (!string.Equals(name, "onnxruntime", StringComparison.OrdinalIgnoreCase))
                {
                    return IntPtr.Zero;
                }

                var candidate = NativeLibraryPath;
                if (!File.Exists(candidate))
                {
                    return IntPtr.Zero;
                }

                return NativeLibrary.Load(candidate);
            });
        }
        catch (InvalidOperationException exception)
        {
            // 解析器只能注册一次；已经有别的注册就先按默认加载。
            HostLog.Warn($"stems.gpu resolver skipped: {exception.Message}");
        }
    }

    /// <summary>开始下载组件包（已在下载就复用）。返回是否真的启动了一次。</summary>
    internal static bool Start()
    {
        lock (Gate)
        {
            if (_cancel is not null)
            {
                return false;
            }

            if (Installed)
            {
                _state = Ready;
                _message = "GPU 组件已就绪";
                return false;
            }

            _cancel = new CancellationTokenSource();
            _state = Downloading;
            _progressBytes = 0;
            _totalBytes = 0;
            _message = "正在下载 GPU 组件…";
        }

        _ = Task.Run(() => RunAsync());
        return true;
    }

    internal static void Cancel()
    {
        lock (Gate)
        {
            _cancel?.Cancel();
        }
    }

    private static async Task RunAsync()
    {
        CancellationToken token;
        lock (Gate)
        {
            token = _cancel?.Token ?? CancellationToken.None;
        }

        var urls = CandidateUrls();
        var lastError = "没有可用的组件包地址";
        foreach (var url in urls)
        {
            try
            {
                HostLog.Info($"stems.gpu download {url}");
                await DownloadAndInstallAsync(url, token).ConfigureAwait(false);
                lock (Gate)
                {
                    _state = Ready;
                    _message = "GPU 组件已就绪，重启后生效";
                    _progressBytes = _totalBytes;
                }

                return;
            }
            catch (OperationCanceledException)
            {
                lock (Gate)
                {
                    _state = Idle;
                    _message = "已取消下载";
                }

                return;
            }
            catch (Exception exception)
            {
                lastError = exception.Message;
                HostLog.Warn($"stems.gpu download failed {url}: {exception.Message}");
            }
        }

        lock (Gate)
        {
            _state = Failed;
            _message = $"GPU 组件下载失败：{lastError}";
        }
    }

    private static async Task DownloadAndInstallAsync(string url, CancellationToken token)
    {
        using var response = await Client
            .GetAsync(url, HttpCompletionOption.ResponseHeadersRead, token)
            .ConfigureAwait(false);
        response.EnsureSuccessStatusCode();

        var total = response.Content.Headers.ContentLength ?? 0;
        lock (Gate)
        {
            _totalBytes = total;
            _progressBytes = 0;
        }

        System.IO.Directory.CreateDirectory(Directory);
        var temp = Path.Combine(Directory, "download.tmp");
        await using (var file = new FileStream(temp, System.IO.FileMode.Create, FileAccess.Write, FileShare.None, 1 << 20, true))
        {
            await using var stream = await response.Content.ReadAsStreamAsync(token).ConfigureAwait(false);
            var buffer = new byte[1 << 20];
            int read;
            while ((read = await stream.ReadAsync(buffer, token).ConfigureAwait(false)) > 0)
            {
                await file.WriteAsync(buffer.AsMemory(0, read), token).ConfigureAwait(false);
                lock (Gate)
                {
                    _progressBytes += read;
                }
            }
        }

        var staging = Path.Combine(Directory, "staging");
        if (System.IO.Directory.Exists(staging))
        {
            System.IO.Directory.Delete(staging, true);
        }

        ZipFile.ExtractToDirectory(temp, staging, true);
        File.Delete(temp);

        // 结构规整：不管包里是不是多套了一层目录，都先把 dll 找出来再搬到位。
        var sourceRoot = staging;
        if (!File.Exists(Path.Combine(sourceRoot, "onnxruntime.dll")))
        {
            var nested = System.IO.Directory.GetFiles(staging, "onnxruntime.dll", SearchOption.AllDirectories);
            if (nested.Length == 0)
            {
                throw new InvalidOperationException("组件包里找不到 onnxruntime.dll");
            }

            sourceRoot = Path.GetDirectoryName(nested[0])!;
        }

        foreach (var file in System.IO.Directory.GetFiles(sourceRoot, "*", SearchOption.AllDirectories))
        {
            var relative = Path.GetRelativePath(sourceRoot, file);
            var target = Path.Combine(Directory, relative);
            System.IO.Directory.CreateDirectory(Path.GetDirectoryName(target)!);
            File.Copy(file, target, true);
        }

        System.IO.Directory.Delete(staging, true);
        lock (Gate)
        {
            _resolverInstalled = false;
        }
    }

    private static string[] CandidateUrls()
    {
        var overrideValue = (Environment.GetEnvironmentVariable(UrlEnvironmentVariable) ?? string.Empty).Trim();
        var list = new System.Collections.Generic.List<string>(4);
        if (overrideValue.Length > 0)
        {
            foreach (var part in overrideValue.Split(new[] { ',', ';' }, StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries))
            {
                list.Add(part);
            }
        }

        var repo = HostInfo.UpdateRepo;
        if (!string.IsNullOrWhiteSpace(repo))
        {
            list.Add($"https://github.com/{repo}/releases/download/{BundleTag}/{BundleAssetName}");
        }

        return list.Count > 0 ? list.ToArray() : new[] { $"https://example.invalid/{BundleAssetName}" };
    }

    private static string PrimaryUrl()
    {
        var urls = CandidateUrls();
        return urls.Length > 0 ? urls[0] : string.Empty;
    }

    private static HttpClient CreateClient()
    {
        var client = new HttpClient(new HttpClientHandler { UseProxy = true })
        {
            Timeout = Timeout.InfiniteTimeSpan,
        };
        client.DefaultRequestHeaders.UserAgent.ParseAdd("Zilux2/stems-gpu");
        return client;
    }

    /// <summary>组件包下载完成后要重启才能换掉已加载的 onnxruntime.dll。</summary>
    internal static bool RequiresRestart => Installed && !_resolverInstalled;
}
