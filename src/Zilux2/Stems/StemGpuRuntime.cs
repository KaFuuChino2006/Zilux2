using System;
using System.Collections.Generic;
using System.IO;
using System.IO.Compression;
using System.Linq;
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
/// 组件分两份，缺哪份补哪份：
///   1. 运行库主包（GitHub Release 的 zilux2-gpu-runtime-win-x64.zip）：
///      GPU 版 onnxruntime.dll + CUDA 13 运行库（cuda13/）；
///   2. cuDNN 9（NVIDIA 官方 redist 的 cudnn-windows-x86_64-9.17.1.4_cuda13-archive.zip）：
///      只取其中 bin/ 下的 8 个 cudnn*64_9.dll 放进 cuda13/。
///      cuDNN 是延迟加载的，缺它时 CUDA 执行器能创建但第一次卷积必失败，
///      所以两份齐全才算 Installed；装过旧主包的机器升级后只会补下 cuDNN 这一份。
/// 包来源：
///   1. 环境变量 ZILUX2_STEMS_GPU_URL / ZILUX2_STEMS_GPU_CUDNN_URL（逗号分隔多个镜像，优先级最高）；
///   2. 主包走 GitHub Release（与更新同一仓库），cuDNN 走 NVIDIA 官方 redist（.com 自动跳 .cn 镜像）。
/// </summary>
internal static class StemGpuRuntime
{
    internal const string Idle = "idle";
    internal const string Downloading = "downloading";
    internal const string Installing = "installing";
    internal const string Ready = "ready";
    internal const string Failed = "failed";

    private const string BundleAssetName = "zilux2-gpu-runtime-win-x64.zip";
    private const string CudnnArchiveName = "cudnn-windows-x86_64-9.17.1.4_cuda13-archive.zip";

    /// <summary>组件包挂在独立 tag 下，不跟主程序版本走。</summary>
    private const string BundleTag = "gpu-runtime-1.31.1";
    private const string UrlEnvironmentVariable = "ZILUX2_STEMS_GPU_URL";
    private const string CudnnUrlEnvironmentVariable = "ZILUX2_STEMS_GPU_CUDNN_URL";

    private static readonly object Gate = new();
    private static readonly HttpClient Client = CreateClient();
    private static string _state = Idle;
    private static long _progressBytes;
    private static long _totalBytes;
    private static string _message = string.Empty;
    private static CancellationTokenSource? _cancel;
    private static bool _resolverInstalled;
    private static bool _nativeBound;
    private static IntPtr _nativeHandle;
    private static readonly TimeSpan StallTimeout = TimeSpan.FromSeconds(90);

    // 与 gpu-runtime-1.31.1 同步，镜像也必须提供相同的发布包。
    private const string BundleHash = "950B08E2949B8F76290B7F63F8D63EEE8A0AD66F157DD16A0BA7C5FB9E23BD69";
    // NVIDIA 官方 redist：cudnn-windows-x86_64-9.17.1.4_cuda13-archive.zip（342,411,920 字节）。
    private const string CudnnHash = "A1DBDA7FB5672E236C40995D74F659DAFFDEEA9432FCFE39731731DAF12A8819";

    private sealed record ComponentPart(string Label, string Hash, (string Path, long Size)[] Files, bool IsCudnn);

    private static readonly ComponentPart RuntimePart = new("正在下载 GPU 组件…", BundleHash, new (string Path, long Size)[]
    {
        ("onnxruntime.dll", 17719608),
        ("onnxruntime_providers_shared.dll", 21816),
        ("onnxruntime_providers_cuda.dll", 196835128),
        ("cuda13/cudart64_13.dll", 470640),
        ("cuda13/cublas64_13.dll", 51561584),
        ("cuda13/cublasLt64_13.dll", 480401520),
        ("cuda13/cufft64_12.dll", 284331040),
    }, false);

    private static readonly ComponentPart CudnnPart = new("正在下载 GPU 组件（cuDNN 9）…", CudnnHash, new (string Path, long Size)[]
    {
        ("cuda13/cudnn64_9.dll", 273008),
        ("cuda13/cudnn_adv64_9.dll", 106852976),
        ("cuda13/cudnn_cnn64_9.dll", 1532016),
        ("cuda13/cudnn_engines_precompiled64_9.dll", 199498864),
        ("cuda13/cudnn_engines_runtime_compiled64_9.dll", 24582768),
        ("cuda13/cudnn_graph64_9.dll", 2323568),
        ("cuda13/cudnn_heuristic64_9.dll", 54165104),
        ("cuda13/cudnn_ops64_9.dll", 37130864),
    }, true);

    private static readonly ComponentPart[] Parts = { RuntimePart, CudnnPart };

    private static readonly string[] CudnnUrls =
    {
        $"https://developer.download.nvidia.com/compute/cudnn/redist/cudnn/windows-x86_64/{CudnnArchiveName}",
        $"https://developer.download.nvidia.cn/compute/cudnn/redist/cudnn/windows-x86_64/{CudnnArchiveName}",
    };

    /// <summary>组件目录：%LOCALAPPDATA%\Zilux2\stems\gpu。</summary>
    internal static string Directory => Path.Combine(HostFolders.Root, "stems", "gpu");

    internal static string NativeLibraryPath => Path.Combine(Directory, "onnxruntime.dll");

    /// <summary>组件包里的 CUDA 运行库目录（新版包按 CUDA 12/13 分开放）。</summary>
    internal static string CudaDirectory => Path.Combine(Directory, "cuda");

    /// <summary>两份组件（运行库主包 + cuDNN 9）的全部文件都在位才算完整。</summary>
    private static bool CompleteBundle(string root) => Parts.All(part => CompletePart(root, part));

    private static bool CompletePart(string root, ComponentPart part) => part.Files.All(entry =>
    {
        var file = new FileInfo(Path.Combine(root, entry.Path));
        return file.Exists && file.Length == entry.Size;
    });

    internal static bool Installed => CompleteBundle(Directory) ||
        (File.Exists(Path.Combine(AppContext.BaseDirectory, "onnxruntime_providers_cuda.dll")) &&
         File.Exists(Path.Combine(AppContext.BaseDirectory, "cuda", "cudnn64_9.dll")));

    internal static (string State, long ProgressBytes, long TotalBytes, string Message, string Url, bool Installed) Snapshot()
    {
        lock (Gate)
        {
            var busy = _state is Downloading or Installing;
            var installed = !busy && Installed;
            var state = busy ? _state : installed ? Ready : _state == Failed ? Failed : Idle;
            var message = installed && RequiresRestart ? "组件已安装，请完全退出并重新打开 Zilux2 以启用 GPU。" : _message;
            return (state, _progressBytes, _totalBytes, message, PrimaryUrl(), installed);
        }
    }

    // P/Invoke 位于 ORT 托管程序集。必须在首个 SessionOptions（包括音频分析）之前绑定，
    // 且同一进程内所有 ORT 调用使用同一个原生库，不能混用 CPU/GPU 的句柄。
    internal static void InstallResolver()
    {
        lock (Gate)
        {
            if (_resolverInstalled) return;
            NativeLibrary.SetDllImportResolver(typeof(Microsoft.ML.OnnxRuntime.InferenceSession).Assembly,
                (name, _, _) =>
                {
                    if (!string.Equals(name, "onnxruntime", StringComparison.OrdinalIgnoreCase)) return IntPtr.Zero;
                    lock (Gate)
                    {
                        if (_nativeBound) return _nativeHandle;
                        if (CompleteBundle(Directory) && _state != Installing &&
                            !NativeLibrary.TryLoad(NativeLibraryPath, out _nativeHandle))
                        {
                            HostLog.Warn("stems.gpu GPU runtime load failed, using bundled runtime");
                        }
                        _nativeBound = true;
                        return _nativeHandle;
                    }
                });
            _resolverInstalled = true;
        }
    }

    internal static bool RequiresRestart
    {
        get { lock (Gate) return _nativeBound && _nativeHandle == IntPtr.Zero && CompleteBundle(Directory); }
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

            if (Environment.GetEnvironmentVariable("ZILUX2_STEMS_NO_DOWNLOAD") == "1")
            {
                _state = Failed;
                _message = "已禁用组件下载";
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
        CancellationTokenSource job;
        lock (Gate) job = _cancel!;
        var result = Failed;
        var message = "没有可用的组件包地址";
        try
        {
            var allDone = true;
            foreach (var part in Parts)
            {
                // 已经完整的包不再重下：装过旧主包、这次只缺 cuDNN 的机器只会补下 cuDNN 那一份，
                // 也避免去覆盖正在被运行中进程占用的 onnxruntime.dll。
                if (CompletePart(Directory, part))
                {
                    continue;
                }
                var partDone = false;
                foreach (var url in CandidateUrls(part))
                {
                    job.Token.ThrowIfCancellationRequested();
                    lock (Gate)
                    {
                        _state = Downloading;
                        _progressBytes = _totalBytes = 0;
                        _message = part.Label;
                    }
                    try
                    {
                        await DownloadAndInstallAsync(part, url, job.Token).ConfigureAwait(false);
                        partDone = true;
                        break;
                    }
                    catch (Exception ex) when (!job.IsCancellationRequested)
                    {
                        message = $"GPU 组件下载或安装失败：{ex.GetBaseException().Message}";
                        HostLog.Warn($"stems.gpu {message}");
                    }
                }
                if (!partDone)
                {
                    allDone = false;
                    break;
                }
            }
            if (allDone)
            {
                result = Ready;
                message = "GPU 组件已就绪";
                HostLog.Info("stems.gpu runtime installed and verified");
            }
        }
        catch (Exception) when (job.IsCancellationRequested)
        {
            result = Idle;
            message = "已取消下载";
        }
        catch (Exception ex)
        {
            message = ex.Message;
        }
        finally
        {
            lock (Gate)
            {
                _state = result;
                _message = message;
                _cancel = null;
            }
            job.Dispose();
        }
    }

    private static async Task DownloadAndInstallAsync(ComponentPart part, string url, CancellationToken token)
    {
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(token);
        timeout.CancelAfter(StallTimeout);
        var suffix = part.IsCudnn ? "-cudnn" : "";
        var temp = Path.Combine(Directory, "download" + suffix + ".tmp");
        var staging = Path.Combine(Directory, "staging" + suffix);
        System.IO.Directory.CreateDirectory(Directory);
        try
        {
            using var response = await Client.GetAsync(url, HttpCompletionOption.ResponseHeadersRead, timeout.Token)
                .ConfigureAwait(false);
            response.EnsureSuccessStatusCode();
            var total = response.Content.Headers.ContentLength ?? 0;
            lock (Gate) _totalBytes = total;
            using var hash = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
            await using (var file = new FileStream(temp, FileMode.Create, FileAccess.Write, FileShare.None, 1 << 20, true))
            {
                await using var stream = await response.Content.ReadAsStreamAsync(timeout.Token).ConfigureAwait(false);
                var buffer = new byte[1 << 20];
                while (true)
                {
                    timeout.CancelAfter(StallTimeout);
                    var read = await stream.ReadAsync(buffer, timeout.Token).ConfigureAwait(false);
                    if (read == 0) break;
                    hash.AppendData(buffer, 0, read);
                    await file.WriteAsync(buffer.AsMemory(0, read), timeout.Token).ConfigureAwait(false);
                    lock (Gate) _progressBytes += read;
                }
                if (total > 0 && file.Length != total) throw new InvalidDataException("文件下载不完整，请重试");
            }

            timeout.CancelAfter(Timeout.InfiniteTimeSpan);
            if (Convert.ToHexString(hash.GetHashAndReset()) != part.Hash)
                throw new InvalidDataException(part.IsCudnn ? "cuDNN 组件包校验失败，请重新下载" : "GPU 组件包校验失败，请重新下载");
            lock (Gate)
            {
                token.ThrowIfCancellationRequested();
                _state = Installing;
                _message = "校验通过，正在解压安装…";
            }
            // 只按文件名取本包需要的 dll（cuDNN 的官方归档是整包，include/lib 等其它文件不落盘），
            // 目标相对路径全部来自我们自己的清单，不信任归档内的目录结构。
            var wanted = part.Files.ToDictionary(entry => Path.GetFileName(entry.Path), entry => entry.Path,
                StringComparer.OrdinalIgnoreCase);
            if (System.IO.Directory.Exists(staging)) System.IO.Directory.Delete(staging, true);
            System.IO.Directory.CreateDirectory(staging);
            using (var archive = ZipFile.OpenRead(temp))
            {
                foreach (var entry in archive.Entries)
                {
                    if (entry.Length <= 0) continue;
                    var name = Path.GetFileName(entry.FullName.Replace('\\', '/'));
                    if (!wanted.TryGetValue(name, out var relative)) continue;
                    var destination = Path.Combine(staging, relative);
                    System.IO.Directory.CreateDirectory(Path.GetDirectoryName(destination)!);
                    entry.ExtractToFile(destination, true);
                }
            }
            if (!CompletePart(staging, part)) throw new InvalidDataException("缺少 GPU 运行库文件");
            token.ThrowIfCancellationRequested();
            // 只在解压、校验成功后替换文件，入口 DLL 最后落位；已就位的同尺寸文件不重写
            // （运行中的进程可能正加载着它们，覆盖会 Access denied）。
            var expected = part.Files.ToDictionary(entry => entry.Path, entry => entry.Size,
                StringComparer.OrdinalIgnoreCase);
            foreach (var file in System.IO.Directory.GetFiles(staging, "*", SearchOption.AllDirectories)
                         .OrderBy(file => Path.GetFileName(file) == "onnxruntime.dll"))
            {
                var relative = Path.GetRelativePath(staging, file).Replace('\\', '/');
                var target = Path.Combine(Directory, relative);
                System.IO.Directory.CreateDirectory(Path.GetDirectoryName(target)!);
                if (expected.TryGetValue(relative, out var size) && File.Exists(target) &&
                    new FileInfo(target).Length == size)
                {
                    File.Delete(file);
                    continue;
                }
                File.Move(file, target, true);
            }
            if (!CompletePart(Directory, part)) throw new InvalidDataException("GPU 运行库安装不完整，请重试");
        }
        catch (OperationCanceledException) when (!token.IsCancellationRequested)
        {
            throw new TimeoutException("网络连接或下载超过 90 秒没有进度，请重试");
        }
        finally
        {
            try
            {
                File.Delete(temp);
                if (System.IO.Directory.Exists(staging)) System.IO.Directory.Delete(staging, true);
            }
            catch (Exception ex) { HostLog.Warn($"stems.gpu cleanup: {ex.Message}"); }
        }
    }

    private static string[] CandidateUrls(ComponentPart part)
    {
        var env = part.IsCudnn ? CudnnUrlEnvironmentVariable : UrlEnvironmentVariable;
        var overrideValue = (Environment.GetEnvironmentVariable(env) ?? string.Empty).Trim();
        var list = new List<string>(4);
        if (overrideValue.Length > 0)
        {
            foreach (var raw in overrideValue.Split(new[] { ',', ';' }, StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries))
            {
                list.Add(raw);
            }
            return list.ToArray();
        }

        if (part.IsCudnn)
        {
            return CudnnUrls;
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
        var urls = CandidateUrls(RuntimePart);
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

}
