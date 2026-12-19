using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Net.Http;
using System.Security.Cryptography;
using System.Threading;
using System.Threading.Tasks;

namespace Zilux2.Stems;

/// <summary>设置面板「模型」一节的单条快照（GET/POST /api/stems/models 直接序列化它）。</summary>
internal sealed class StemModelSnapshot
{
    public string Id { get; set; } = string.Empty;

    public string Name { get; set; } = string.Empty;

    public string Purpose { get; set; } = string.Empty;

    public string FileName { get; set; } = string.Empty;

    public string Path { get; set; } = string.Empty;

    public bool Exists { get; set; }

    /// <summary>磁盘上的字节数（不存在为 0；存在时是真实大小，不是下载进度）。</summary>
    public long Bytes { get; set; }

    public long ExpectedBytes { get; set; }

    public string Sha256 { get; set; } = string.Empty;

    /// <summary>idle / downloading / verifying / ready / failed。</summary>
    public string State { get; set; } = "idle";

    public long ProgressBytes { get; set; }

    public long TotalBytes { get; set; }

    public string Message { get; set; } = string.Empty;

    public string DownloadUrl { get; set; } = string.Empty;

    /// <summary>用户为这个模型配置的镜像地址（已补全文件名）。</summary>
    public string[] Mirrors { get; set; } = Array.Empty<string>();

    /// <summary>内置默认下载地址（环境变量覆盖不包含在这里）。</summary>
    public string[] DefaultMirrors { get; set; } = Array.Empty<string>();
}

/// <summary>推理后端快照（设置面板「模型」一节的后端一行，GET/POST /api/stems/models 序列化它）。</summary>
internal sealed class StemBackendSnapshot
{
    /// <summary>auto / cpu / cuda（用户选择）。</summary>
    public string Preference { get; set; } = StemModelManager.BackendAuto;

    /// <summary>实际正在用的 provider：cuda / cpu。</summary>
    public string Provider { get; set; } = "cpu";

    /// <summary>为什么用这个 provider（cuda 包的缺失原因、session 失败原因等）。</summary>
    public string Reason { get; set; } = "not-configured";

    /// <summary>当前 ONNX Runtime 包是否带 CUDA EP（GPU 包才带）。</summary>
    public bool CudaPackage { get; set; }

    /// <summary>cuda\ 目录与 ZILUX2_CUDA_DIR 的候选目录。</summary>
    public string[] CudaDirectories { get; set; } = Array.Empty<string>();

    /// <summary>机器上的显示适配器名（注册表 DriverDesc），用于解释「为什么没走 GPU」。</summary>
    public string[] Adapters { get; set; } = Array.Empty<string>();

    /// <summary>给用户看的一句话结论。</summary>
    public string Note { get; set; } = string.Empty;

    /// <summary>GPU 组件（CUDA 运行库 + GPU 版 onnxruntime）的下载状态。</summary>
    public StemGpuSnapshot Gpu { get; set; } = new();
}

/// <summary>GPU 组件快照：切到 GPU 时自动补齐的那份运行库。</summary>
internal sealed class StemGpuSnapshot
{
    public string State { get; set; } = StemGpuRuntime.Idle;

    public long ProgressBytes { get; set; }

    public long TotalBytes { get; set; }

    public string Message { get; set; } = string.Empty;

    public string Url { get; set; } = string.Empty;

    /// <summary>组件是否已经在位（在位时切 GPU 就能直接用）。</summary>
    public bool Installed { get; set; }
}

/// <summary>
/// 两个分离模型的下载/校验闸门。与 <see cref="StemModelInstaller"/> 的区别：
/// 这里按模型 id 分槽、可以只校验不下载，并且状态按文件实时检查（用户手动放文件也能变 ready）。
/// </summary>
internal sealed class StemModelManager : IDisposable
{
    internal const string Idle = "idle";
    internal const string Downloading = "downloading";
    internal const string Verifying = "verifying";
    internal const string Ready = "ready";
    internal const string Failed = "failed";

    internal const string BackendAuto = "auto";
    internal const string BackendCpu = "cpu";
    internal const string BackendCuda = "cuda";

    private static readonly TimeSpan RequestTimeout = TimeSpan.FromMinutes(30);

    private static readonly Lazy<StemModelManager> SharedLazy = new(() => new StemModelManager());

    private readonly ConcurrentDictionary<string, Slot> _slots = new(StringComparer.OrdinalIgnoreCase);
    private readonly HttpClient _client;
    private readonly object _backendGate = new();
    private string _backend = BackendAuto;
    private int _disposed;

    /// <summary>宿主全局单例：HTTP 端点与分离服务共用同一份下载/后端状态。</summary>
    internal static StemModelManager Shared => SharedLazy.Value;

    internal StemModelManager()
    {
        foreach (var descriptor in StemModelCatalog.All)
        {
            _slots[descriptor.Id] = new Slot(descriptor);
        }

        _client = new HttpClient(new HttpClientHandler { UseProxy = true })
        {
            Timeout = Timeout.InfiniteTimeSpan,
        };
        _client.DefaultRequestHeaders.UserAgent.ParseAdd("Zilux2/stems-model");
        _backend = LoadBackend();
        if (_backend == BackendCuda)
        {
            // 上次选的是 GPU：启动时就把缺的组件补齐，免得用户下次切歌才发现没装上。
            StemGpuRuntime.Start();
        }
    }


    internal static bool DownloadEnabled =>
        !string.Equals(Environment.GetEnvironmentVariable("ZILUX2_STEMS_NO_DOWNLOAD"), "1", StringComparison.Ordinal);

    internal IReadOnlyList<StemModelSnapshot> Snapshot()
    {
        var list = new List<StemModelSnapshot>(StemModelCatalog.All.Count);
        foreach (var descriptor in StemModelCatalog.All)
        {
            list.Add(_slots[descriptor.Id].Snapshot());
        }

        return list;
    }

    /// <summary>触发下载（已在下载/校验时复用）；未知 id 返回 false。</summary>
    internal bool Download(string? id)
    {
        var slot = Resolve(id);
        if (slot is null || Volatile.Read(ref _disposed) != 0)
        {
            return false;
        }

        slot.StartDownload(_client, DownloadEnabled);
        return true;
    }

    /// <summary>触发 SHA256 校验（后台线程；结果写进 Message）。</summary>
    internal bool Verify(string? id)
    {
        var slot = Resolve(id);
        if (slot is null || Volatile.Read(ref _disposed) != 0)
        {
            return false;
        }

        slot.StartVerify();
        return true;
    }

    internal bool Cancel(string? id)
    {
        var slot = Resolve(id);
        slot?.Cancel();
        return slot is not null;
    }

    /// <summary>更改模型存放目录；下载/校验进行中时拒绝，避免文件落到切换前的目录。</summary>
    internal bool TrySetDirectory(string? directory, out string error)
    {
        if (!CanChangeDirectory(out error))
        {
            return false;
        }

        return StemModelSettings.TrySetDirectory(directory, out error);
    }

    internal bool CanChangeDirectory(out string error)
    {
        error = string.Empty;
        if (_slots.Values.Any(slot => slot.IsBusy) || StemModelSettings.IsDownloadInProgress)
        {
            error = "模型正在下载或校验，请等待完成或取消后再更改模型存放目录";
            return false;
        }

        return true;
    }

    /// <summary>保存自定义镜像；下载中也可以更新，下次重试/下载生效。</summary>
    internal bool TrySetMirrors(string? id, string? raw, out string error)
    {
        error = string.Empty;
        var descriptor = StemModelCatalog.Find(id);
        if (descriptor is null)
        {
            error = "未知模型";
            return false;
        }

        return StemModelSettings.TrySetMirrors(descriptor.Id, descriptor.DownloadFileName, raw, out error);
    }

    /// <summary>会话创建时传给 <see cref="HtdemucsSession.Open"/> 的设备号：-1 表示强制 CPU。</summary>
    internal int BackendDevice
    {
        get
        {
            lock (_backendGate)
            {
                return _backend == BackendCpu ? -1 : 0;
            }
        }
    }

    internal string BackendPreference
    {
        get
        {
            lock (_backendGate)
            {
                return _backend;
            }
        }
    }

    /// <summary>改后端偏好并落盘；非法值回落 auto。</summary>
    internal string SetBackend(string? value)
    {
        var next = NormalizeBackend(value);
        lock (_backendGate)
        {
            _backend = next;
        }

        SaveBackend(next);
        // 切到 GPU 时自动补齐 GPU 组件（CUDA 运行库 + GPU 版 onnxruntime）；装好后下次会话生效。
        if (next == BackendCuda)
        {
            StemGpuRuntime.Start();
        }

        return next;
    }

    internal StemBackendSnapshot Backend()
    {
        var preference = BackendPreference;
        var last = CudaExecutionProvider.Last;
        var cudaDirectory = Path.Combine(AppContext.BaseDirectory, CudaExecutionProvider.CudaDirectoryName);
        var hasCudaDirectory = Directory.Exists(cudaDirectory);
        var adapters = ProbeAdapters();

        var provider = preference == BackendCpu
            ? "cpu"
            : (last.Provider == StemExecutionProvider.Cuda ? "cuda" : "cpu");
        var gpu = StemGpuRuntime.Snapshot();
        var reason = preference == BackendCpu ? "manual-cpu"
            : StemGpuRuntime.RequiresRestart ? "restart-required"
            : gpu.Installed && (last.Reason is "disabled" or "gpu-package-missing") ? "not-configured"
            : last.Reason;
        var note = reason switch
        {
            "manual-cpu" => "已选择 CPU 推理。",
            "restart-required" => "请完全退出并重新打开 Zilux2 以启用 GPU。",
            _ when provider == "cuda" => "上次分离会话使用了 NVIDIA CUDA。",
            _ when !gpu.Installed => "GPU 组件就绪前使用 CPU 推理。",
            "not-configured" => "首次分离时将尝试 NVIDIA CUDA，无法启用时会自动切换至 CPU。",
            _ => $"CUDA 不可用（{reason}），已自动切换至 CPU。",
        };
        if (!adapters.Any(name => name.Contains("NVIDIA", StringComparison.OrdinalIgnoreCase)) &&
            adapters.Any(name => name.Contains("AMD", StringComparison.OrdinalIgnoreCase) ||
                                 name.Contains("Radeon", StringComparison.OrdinalIgnoreCase)))
        {
            note += " AMD 显卡不支持 NVIDIA CUDA，请使用 CPU 推理。";
        }

        return new StemBackendSnapshot
        {
            Preference = preference,
            Provider = provider,
            Reason = reason,
            CudaPackage = gpu.Installed,
            CudaDirectories = hasCudaDirectory ? new[] { cudaDirectory } : Array.Empty<string>(),
            Adapters = adapters,
            Note = note,
            Gpu = new StemGpuSnapshot
            {
                State = gpu.State,
                ProgressBytes = gpu.ProgressBytes,
                TotalBytes = gpu.TotalBytes,
                Message = gpu.Message,
                Url = gpu.Url,
                Installed = gpu.Installed,
            },
        };
    }

    private static string NormalizeBackend(string? value)
    {
        var key = (value ?? string.Empty).Trim().ToLowerInvariant();
        return key switch
        {
            BackendCpu or "processor" => BackendCpu,
            BackendCuda or "gpu" => BackendCuda,
            _ => BackendAuto,
        };
    }

    private static string BackendFilePath => Path.Combine(HostFolders.Root, "stems", "backend.json");

    private static string LoadBackend()
    {
        try
        {
            var path = BackendFilePath;
            if (!File.Exists(path))
            {
                return BackendAuto;
            }

            var text = File.ReadAllText(path);
            using var document = System.Text.Json.JsonDocument.Parse(text);
            if (document.RootElement.TryGetProperty("backend", out var value) && value.ValueKind == System.Text.Json.JsonValueKind.String)
            {
                return NormalizeBackend(value.GetString());
            }
        }
        catch (Exception exception)
        {
            HostLog.Warn($"stems.backend read failed: {exception.Message}");
        }

        return BackendAuto;
    }

    private static void SaveBackend(string value)
    {
        try
        {
            var path = BackendFilePath;
            Directory.CreateDirectory(Path.GetDirectoryName(path)!);
            File.WriteAllText(path, "{\"backend\":\"" + value + "\"}");
        }
        catch (Exception exception)
        {
            HostLog.Warn($"stems.backend write failed: {exception.Message}");
        }
    }

    /// <summary>包装器直读注册表拿显示适配器名（不引 WMI / DXGI，够用且不占 GPU）。</summary>
    private static string[] ProbeAdapters()
    {
        const string key = @"SYSTEM\CurrentControlSet\Control\Class\{4d36e968-e325-11ce-bfc1-08002be10318}";
        var names = new List<string>(4);
        try
        {
            using var root = Microsoft.Win32.Registry.LocalMachine.OpenSubKey(key);
            if (root is null)
            {
                return Array.Empty<string>();
            }

            foreach (var child in root.GetSubKeyNames())
            {
                if (child.Length != 4 || !int.TryParse(child, out _))
                {
                    continue;
                }

                using var adapter = root.OpenSubKey(child);
                if (adapter?.GetValue("DriverDesc") is string description && description.Length > 0)
                {
                    names.Add(description);
                }
            }
        }
        catch (Exception exception)
        {
            HostLog.Warn($"stems.adapters probe failed: {exception.Message}");
        }

        return names.Count > 0 ? names.ToArray() : Array.Empty<string>();
    }

    private Slot? Resolve(string? id)
    {
        var descriptor = StemModelCatalog.Find(id);
        return descriptor is null ? null : _slots[descriptor.Id];
    }

    public void Dispose()
    {
        if (Interlocked.Exchange(ref _disposed, 1) != 0)
        {
            return;
        }

        foreach (var slot in _slots.Values)
        {
            slot.Cancel();
        }

        _client.Dispose();
    }

    private sealed class Slot
    {
        private readonly object _gate = new();
        private readonly StemModelDescriptor _descriptor;
        private string _state = Idle;
        private string _message = string.Empty;
        private long _done;
        private long _total;
        private CancellationTokenSource? _cts;

        internal Slot(StemModelDescriptor descriptor)
        {
            _descriptor = descriptor;
        }

        internal StemModelSnapshot Snapshot()
        {
            var path = _descriptor.EffectivePath;
            var exists = File.Exists(path);
            long bytes = 0;
            if (exists)
            {
                try
                {
                    bytes = new FileInfo(path).Length;
                }
                catch
                {
                    bytes = 0;
                }
            }

            string state;
            string message;
            long done;
            long total;
            lock (_gate)
            {
                state = _state;
                message = _message;
                done = _done;
                total = _total;
            }

            // 目录切换后旧路径可能已没有文件：不要把上一次的 ready 带过来。
            if (!exists && state == Ready)
            {
                state = Idle;
                message = string.Empty;
                done = 0;
                total = 0;
            }

            // 文件已经在盘上、又没有进行中的动作，就报告 ready：用户手动放进模型目录也能立刻生效。
            if (exists && state is Idle or Failed && message.Length == 0)
            {
                state = Ready;
            }

            var urls = _descriptor.Urls();
            return new StemModelSnapshot
            {
                Id = _descriptor.Id,
                Name = _descriptor.Name,
                Purpose = _descriptor.Purpose,
                FileName = _descriptor.FileName,
                Path = path,
                Exists = exists,
                Bytes = bytes,
                ExpectedBytes = _descriptor.ExpectedBytes,
                Sha256 = _descriptor.Sha256,
                State = state,
                ProgressBytes = done,
                TotalBytes = total,
                Message = message,
                DownloadUrl = urls.Count > 0 ? urls[0] : string.Empty,
                Mirrors = _descriptor.CustomMirrors().ToArray(),
                DefaultMirrors = _descriptor.DefaultUrls().ToArray(),
            };
        }

        internal bool IsBusy
        {
            get
            {
                lock (_gate)
                {
                    return _state is Downloading or Verifying;
                }
            }
        }

        internal void Cancel()
        {
            lock (_gate)
            {
                _cts?.Cancel();
                _cts?.Dispose();
                _cts = null;
                if (_state is Downloading or Verifying)
                {
                    _state = Idle;
                }
            }
        }

        internal void StartDownload(HttpClient client, bool enabled)
        {
            lock (_gate)
            {
                if (_state is Downloading or Verifying)
                {
                    return;
                }

                if (!enabled)
                {
                    _state = Failed;
                    _message = "已禁用模型下载（ZILUX2_STEMS_NO_DOWNLOAD=1）";
                    return;
                }

                _state = Downloading;
                _message = string.Empty;
                _done = 0;
                _total = 0;
                _cts?.Dispose();
                _cts = new CancellationTokenSource();
                var token = _cts.Token;
                HostLog.Info($"stems.models download start id={_descriptor.Id}");
                _ = Task.Run(() => DownloadAsync(client, token));
            }
        }

        internal void StartVerify()
        {
            lock (_gate)
            {
                if (_state is Downloading or Verifying)
                {
                    return;
                }

                if (!_descriptor.Exists())
                {
                    _state = Failed;
                    _message = "模型文件不存在，无法校验";
                    return;
                }

                _state = Verifying;
                _message = string.Empty;
                _cts?.Dispose();
                _cts = new CancellationTokenSource();
                var token = _cts.Token;
                _ = Task.Run(() => VerifyAsync(token));
            }
        }

        private async Task DownloadAsync(HttpClient client, CancellationToken cancellationToken)
        {
            var target = _descriptor.SelectedPath;
            var partPath = target + ".part";
            var failure = string.Empty;
            try
            {
                Directory.CreateDirectory(Path.GetDirectoryName(target)!);
                foreach (var url in _descriptor.Urls())
                {
                    try
                    {
                        await DownloadFromAsync(client, url, partPath, cancellationToken).ConfigureAwait(false);
                        failure = string.Empty;
                        break;
                    }
                    catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
                    {
                        throw;
                    }
                    catch (Exception exception)
                    {
                        failure = exception.Message;
                        HostLog.Warn($"stems.models mirror-failed id={_descriptor.Id} url={url}: {exception.Message}");
                    }
                }

                if (failure.Length > 0)
                {
                    throw new InvalidOperationException(failure);
                }
            }
            catch (OperationCanceledException)
            {
                lock (_gate)
                {
                    _state = Idle;
                }

                TryDelete(partPath);
                HostLog.Info($"stems.models download cancelled id={_descriptor.Id}");
            }
            catch (Exception exception)
            {
                lock (_gate)
                {
                    _state = Failed;
                    _message = exception.Message;
                }

                TryDelete(partPath);
                HostLog.Warn($"stems.models download failed id={_descriptor.Id}: {exception.Message}");
            }
        }

        private async Task DownloadFromAsync(
            HttpClient client,
            string url,
            string partPath,
            CancellationToken cancellationToken)
        {
            lock (_gate)
            {
                _state = Downloading;
            }

            using var timeout = new CancellationTokenSource(RequestTimeout);
            using var linked = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken, timeout.Token);
            using var response = await client
                .GetAsync(url, HttpCompletionOption.ResponseHeadersRead, linked.Token)
                .ConfigureAwait(false);
            response.EnsureSuccessStatusCode();

            var total = response.Content.Headers.ContentLength ?? 0;
            if (total > 0)
            {
                Interlocked.Exchange(ref _total, total);
            }

            long done = 0;
            var buffer = new byte[1 << 16];
            await using (var input = await response.Content.ReadAsStreamAsync(linked.Token).ConfigureAwait(false))
            await using (var output = new FileStream(partPath, FileMode.Create, FileAccess.Write, FileShare.None, buffer.Length, useAsync: true))
            {
                while (true)
                {
                    var read = await input.ReadAsync(buffer.AsMemory(), linked.Token).ConfigureAwait(false);
                    if (read <= 0)
                    {
                        break;
                    }

                    await output.WriteAsync(buffer.AsMemory(0, read), linked.Token).ConfigureAwait(false);
                    done += read;
                    Interlocked.Exchange(ref _done, done);
                }

                await output.FlushAsync(linked.Token).ConfigureAwait(false);
            }

            lock (_gate)
            {
                _state = Verifying;
            }

            var actual = await Task.Run(() => Sha256Of(partPath), cancellationToken).ConfigureAwait(false);
            if (!string.Equals(actual, _descriptor.Sha256, StringComparison.OrdinalIgnoreCase))
            {
                throw new InvalidDataException(
                    string.Create(
                        CultureInfo.InvariantCulture,
                        $"模型校验失败（期望 {_descriptor.Sha256[..12]}…，实际 {actual[..12]}…）"));
            }

            var target = _descriptor.SelectedPath;
            Directory.CreateDirectory(Path.GetDirectoryName(target)!);
            File.Move(partPath, target, overwrite: true);
            var length = new FileInfo(target).Length;
            Interlocked.Exchange(ref _done, length);
            Interlocked.Exchange(ref _total, length);
            lock (_gate)
            {
                _state = Ready;
                _message = "下载完成，校验通过";
            }

            HostLog.Info($"stems.models ready id={_descriptor.Id} path={target} bytes={length}");
        }

        private async Task VerifyAsync(CancellationToken cancellationToken)
        {
            try
            {
                var path = _descriptor.EffectivePath;
                var actual = await Task.Run(() => Sha256Of(path), cancellationToken).ConfigureAwait(false);
                var ok = string.Equals(actual, _descriptor.Sha256, StringComparison.OrdinalIgnoreCase);
                lock (_gate)
                {
                    _state = ok ? Ready : Failed;
                    _message = ok
                        ? "校验通过"
                        : string.Create(
                            CultureInfo.InvariantCulture,
                            $"校验失败（期望 {_descriptor.Sha256[..12]}…，实际 {actual[..12]}…）");
                }

                HostLog.Info($"stems.models verify id={_descriptor.Id} ok={ok} path={path}");
            }
            catch (OperationCanceledException)
            {
                lock (_gate)
                {
                    _state = Idle;
                }
            }
            catch (Exception exception)
            {
                lock (_gate)
                {
                    _state = Failed;
                    _message = "校验失败：" + exception.Message;
                }

                HostLog.Warn($"stems.models verify failed id={_descriptor.Id}: {exception.Message}");
            }
        }
    }

    internal static string Sha256Of(string path)
    {
        using var stream = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read, 1 << 20, useAsync: false);
        using var sha = SHA256.Create();
        return Convert.ToHexString(sha.ComputeHash(stream)).ToLowerInvariant();
    }

    private static void TryDelete(string path)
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
            // 下次下载会覆盖。
        }
    }
}
