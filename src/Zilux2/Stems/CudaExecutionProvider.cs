using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Security;
using Microsoft.ML.OnnxRuntime;

namespace Zilux2.Stems;

internal enum StemExecutionProvider
{
    Cuda,
    Cpu,
}

/// <summary>一次 provider 选择的结果（用于日志与 /api/stems/model 之外的诊断）。</summary>
internal readonly record struct StemProviderSelection(
    StemExecutionProvider Provider,
    string Reason,
    string DeviceId,
    string[] Directories,
    string[] Preloaded,
    string[] Missing)
{
    internal string Name => Provider == StemExecutionProvider.Cuda ? "cuda" : "cpu";

    internal static StemProviderSelection Cpu(string reason, string id = "") =>
        new(StemExecutionProvider.Cpu, reason, id, Array.Empty<string>(), Array.Empty<string>(), Array.Empty<string>());
}

/// <summary>优先使用独立组件内的 CUDA 13，再从安装目录补充 cuDNN 9。</summary>
internal static class CudaExecutionProvider
{
    internal const string CudaDirectoryName = "cuda";

    private static readonly Dictionary<string, IntPtr> Loaded = new(StringComparer.OrdinalIgnoreCase);

    private static readonly object Gate = new();

    private static StemProviderSelection _last = StemProviderSelection.Cpu("not-configured");

    /// <summary>最近一次 <see cref="Configure"/> 的结果，供服务层写 stems.provider 日志。</summary>
    internal static StemProviderSelection Last
    {
        get
        {
            lock (Gate)
            {
                return _last;
            }
        }
    }

    /// <summary>目录里有 CUDA 13 运行库（安装包自带 GPU 组件时就是这样放的）。</summary>
    private static bool HasRuntimeLibrary(string directory)
    {
        return File.Exists(Path.Combine(directory, "cudart64_13.dll"))
            || File.Exists(Path.Combine(directory, "cublasLt64_13.dll"))
            || File.Exists(Path.Combine(directory, "cudart64_12.dll"));
    }

    internal static IReadOnlyList<string> ResolveDirectories()
    {
        var directories = new List<string>();
        if (StemGpuRuntime.Installed)
        {
            directories.Add(Path.Combine(StemGpuRuntime.Directory, "cuda13"));
            directories.Add(StemGpuRuntime.CudaDirectory);
            directories.Add(StemGpuRuntime.Directory);
        }
        var baseDirectory = AppContext.BaseDirectory;
        if (!string.IsNullOrWhiteSpace(baseDirectory))
        {
            directories.Add(Path.Combine(baseDirectory, CudaDirectoryName));
            // 安装包自带 CUDA 13 运行库时 dll 就在 exe 旁边，这里显式列进来，
            // 让它参与 PrependPath 与预加载，而不是只靠 LoadLibrary 的默认搜索。
            if (HasRuntimeLibrary(baseDirectory))
            {
                directories.Add(baseDirectory);
            }
        }

        // 本地验收/调试：ZILUX2_CUDA_DIR 可分号分隔多个目录（tmp\cuda13\bin;...\torch\lib）。
        var overridden = Environment.GetEnvironmentVariable("ZILUX2_CUDA_DIR");
        if (!string.IsNullOrWhiteSpace(overridden))
        {
            foreach (var part in overridden.Split(';', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries))
            {
                directories.Add(part);
            }
        }

        return directories
            .Where(Directory.Exists)
            .Distinct(StringComparer.OrdinalIgnoreCase)
            .ToArray();
    }

    /// <summary>
    /// 为 <paramref name="options"/> 追加 CUDA EP。任何一步失败都返回 CPU 选择，不抛异常；
    /// <paramref name="deviceId"/> 为负表示禁用 GPU（测试/诊断用）。
    /// </summary>
    internal static StemProviderSelection Configure(SessionOptions options, int deviceId = 0)
    {
        ArgumentNullException.ThrowIfNull(options);

        if (deviceId < 0)
        {
            var disabled = StemProviderSelection.Cpu("disabled", deviceId.ToString());
            SetLast(disabled);
            return disabled;
        }

        if (StemGpuRuntime.RequiresRestart || !StemGpuRuntime.Installed)
        {
            var unavailable = StemProviderSelection.Cpu(
                StemGpuRuntime.RequiresRestart ? "restart-required" : "gpu-package-missing", deviceId.ToString());
            SetLast(unavailable);
            return unavailable;
        }

        var directories = ResolveDirectories();
        if (directories.Count == 0)
        {
            var missingDirectory = StemProviderSelection.Cpu("cuda-directory-missing", deviceId.ToString());
            SetLast(missingDirectory);
            return missingDirectory;
        }

        PrependPath(directories);

        var preloaded = new List<string>();
        // cuDNN 是延迟加载的。缺它时 CUDA EP 仍能创建，但第一次卷积必定失败。
        var use13 = directories.Any(dir => File.Exists(Path.Combine(dir, "cudart64_13.dll")));
        var probes = use13
            ? new[] { "cudart64_13.dll", "cublasLt64_13.dll", "cublas64_13.dll", "cufft64_12.dll", "cudnn64_9.dll" }
            : new[] { "cudart64_12.dll", "cublasLt64_12.dll", "cublas64_12.dll", "cufft64_11.dll", "cudnn64_9.dll" };
        var missing = new List<string>();
        lock (Gate)
        {
            foreach (var probe in probes)
            {
                if (!Loaded.ContainsKey(probe))
                {
                    var path = directories.Select(dir => Path.Combine(dir, probe)).FirstOrDefault(File.Exists) ?? probe;
                    if (!NativeLibrary.TryLoad(path, out var handle))
                    {
                        missing.Add(probe);
                        continue;
                    }
                    Loaded.Add(probe, handle);
                }
                preloaded.Add(probe);
            }
        }

        if (missing.Count > 0)
        {
            var reason = "missing:" + string.Join(",", missing);
            var fallback = new StemProviderSelection(
                StemExecutionProvider.Cpu,
                reason,
                deviceId.ToString(),
                directories.ToArray(),
                preloaded.ToArray(),
                missing.ToArray());
            SetLast(fallback);
            return fallback;
        }

        try
        {
            options.AppendExecutionProvider_CUDA(deviceId);
            var selection = new StemProviderSelection(
                StemExecutionProvider.Cuda,
                "ok",
                deviceId.ToString(),
                directories.ToArray(),
                preloaded.ToArray(),
                Array.Empty<string>());
            return selection;
        }
        catch (Exception exception) when (exception is OnnxRuntimeException or DllNotFoundException or EntryPointNotFoundException or InvalidOperationException)
        {
            var fallback = new StemProviderSelection(
                StemExecutionProvider.Cpu,
                $"append-failed:{exception.GetType().Name}:{exception.Message}",
                deviceId.ToString(),
                directories.ToArray(),
                preloaded.ToArray(),
                Array.Empty<string>());
            SetLast(fallback);
            return fallback;
        }
    }

    /// <summary>把目录前置到 PATH，让 provider 的 delay-load（cudnn 等）按名字能找到。</summary>
    private static void PrependPath(IReadOnlyList<string> directories)
    {
        try
        {
            var current = Environment.GetEnvironmentVariable("PATH") ?? string.Empty;
            var prefix = string.Join(";", directories);
            if (!current.StartsWith(prefix, StringComparison.OrdinalIgnoreCase))
            {
                Environment.SetEnvironmentVariable("PATH", prefix + ";" + current);
            }
        }
        catch (Exception exception) when (exception is SecurityException or PlatformNotSupportedException)
        {
            // PATH 不可写也不致命：NativeLibrary 预载已经覆盖绝大多数依赖。
        }
    }

    internal static void SetLast(StemProviderSelection selection)
    {
        lock (Gate)
        {
            _last = selection;
        }
    }
}
