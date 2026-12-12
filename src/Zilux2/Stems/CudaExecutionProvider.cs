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

/// <summary>
/// CUDA ExecutionProvider 的显式装载：
/// 1) 把 exe 同级 <c>cuda\</c>（以及 ZILUX2_CUDA_DIR 指定的目录）前置到 PATH；
/// 2) 按依赖顺序 NativeLibrary.Load 预载 cudart/cublas/cufft/cudnn；
/// 3) 探测 cudart64_12 / cublas64_12 / cudnn64_9，缺一就显式回落 CPU 并把原因写日志；
/// 4) AppendExecutionProvider_CUDA(deviceId)。
/// 只有 session 创建失败才会在 <see cref="HtdemucsSession"/> 里再回退一次。
/// </summary>
internal static class CudaExecutionProvider
{
    internal const string CudaDirectoryName = "cuda";

    private const string CudaDllProbe = "cudart64_12.dll";

    private const string CublasDllProbe = "cublas64_12.dll";

    private const string CudnnDllProbe = "cudnn64_9.dll";

    /// <summary>按依赖顺序：cudart 必须最先，cudnn 最后。</summary>
    private static readonly string[] LoadOrder =
    {
        "cudart64_12.dll",
        "cublasLt64_12.dll",
        "cublas64_12.dll",
        "cufft64_11.dll",
        "cufftw64_11.dll",
        "cudnn_ops64_9.dll",
        "cudnn_graph64_9.dll",
        "cudnn_heuristic64_9.dll",
        "cudnn_engines_precompiled64_9.dll",
        "cudnn_engines_runtime_compiled64_9.dll",
        "cudnn_adv64_9.dll",
        "cudnn_cnn64_9.dll",
        "cudnn64_9.dll",
    };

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

    /// <summary>cuda\ 与 ZILUX2_CUDA_DIR 的目录列表（已去重、已存在）。</summary>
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

        // 设置里「切到 GPU 就自动补齐」下下来的组件包：cuda dll 在这里，优先于随包目录。
        foreach (var auto in new[] { StemGpuRuntime.CudaDirectory, Path.Combine(StemGpuRuntime.Directory, "cuda13"), StemGpuRuntime.Directory })
        {
            if (Directory.Exists(auto))
            {
                directories.Add(auto);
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

        // 有自动补齐的 GPU 组件时，把 onnxruntime 指到那份 GPU 版 dll（没有就保持随包 CPU 版）。
        StemGpuRuntime.InstallResolver();

        var directories = ResolveDirectories();
        if (directories.Count == 0)
        {
            var missingDirectory = StemProviderSelection.Cpu("cuda-directory-missing", deviceId.ToString());
            SetLast(missingDirectory);
            return missingDirectory;
        }

        PrependPath(directories);

        var preloaded = new List<string>();
        var failed = new List<string>();
        foreach (var directory in directories)
        {
            foreach (var name in LoadOrder)
            {
                var path = Path.Combine(directory, name);
                if (!File.Exists(path))
                {
                    continue;
                }

                try
                {
                    if (NativeLibrary.TryLoad(path, out _))
                    {
                        preloaded.Add(path);
                    }
                    else
                    {
                        failed.Add($"{name}:try-load-false");
                    }
                }
                catch (Exception exception) when (exception is IOException or UnauthorizedAccessException or DllNotFoundException)
                {
                    failed.Add($"{name}:{exception.GetType().Name}");
                }
            }
        }

        var missing = new List<string>();
        foreach (var probe in new[] { CudaDllProbe, CublasDllProbe, CudnnDllProbe })
        {
            if (!preloaded.Any(path => string.Equals(Path.GetFileName(path), probe, StringComparison.OrdinalIgnoreCase))
                && !NativeLibrary.TryLoad(probe, out _))
            {
                missing.Add(probe);
            }
        }

        if (missing.Count > 0)
        {
            var reason = "missing:" + string.Join(",", missing);
            if (failed.Count > 0)
            {
                reason += "; failed:" + string.Join(",", failed.Take(4));
            }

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
            // 发布包用 CPU 版 ONNX Runtime（安装包要小），GPU 版才有 AppendExecutionProvider_CUDA。
            // 反射调用：带 GPU 包时照常走，CPU 包时缺方法 -> 明确回落并写原因。
            var appendCuda = typeof(SessionOptions)
                .GetMethods(System.Reflection.BindingFlags.Public | System.Reflection.BindingFlags.Instance)
                .FirstOrDefault(method => method.Name == "AppendExecutionProvider_CUDA"
                    && method.GetParameters().Length == 1
                    && method.GetParameters()[0].ParameterType == typeof(int));
            if (appendCuda is null)
            {
                var noPackage = new StemProviderSelection(
                    StemExecutionProvider.Cpu,
                    "gpu-package-missing",
                    deviceId.ToString(),
                    directories.ToArray(),
                    preloaded.ToArray(),
                    Array.Empty<string>());
                SetLast(noPackage);
                return noPackage;
            }

            appendCuda.Invoke(options, new object[] { deviceId });
            var selection = new StemProviderSelection(
                StemExecutionProvider.Cuda,
                failed.Count == 0 ? "ok" : "ok-with-preload-warnings:" + string.Join(",", failed.Take(4)),
                deviceId.ToString(),
                directories.ToArray(),
                preloaded.ToArray(),
                Array.Empty<string>());
            SetLast(selection);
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

    private static void SetLast(StemProviderSelection selection)
    {
        lock (Gate)
        {
            _last = selection;
        }
    }
}
