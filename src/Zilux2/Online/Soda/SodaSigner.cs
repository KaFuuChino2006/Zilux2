using System.Diagnostics;
using System.IO;
using System.Globalization;
using System.Text;
using System.Text.Json.Nodes;

namespace Zilux2.Online.Soda;

/// <summary>
/// 汽水音乐签名侧车：常驻一个 node 进程加载 <c>bdms.node</c>，按请求签出 X-Helios / X-Medusa。
///
/// 为什么要有它：这两个头与 URL 和请求头绑定、不可重放，服务端校验不过就返回空结果
/// （见 <c>_qishui/docs/probe-findings.md</c>）。纯托管代码无法复刻，唯一现成的实现是随客户端
/// 附带的 N-API 模块，所以用子进程包一层，C# 这边只做行协议收发。
///
/// 依赖：
///   node        —— <c>ZILUX2_NODE</c> 指定，或 PATH 上的 <c>node</c>；
///   bdms.node   —— <c>ZILUX2_BDMS_NODE</c> 指定，或自动探测本机汽水音乐安装目录；
///   signer.cjs  —— 随包输出到 <c>Online/Soda/</c>。
/// 任一缺失时 <see cref="IsAvailable"/> 为 false，调用方按「无签名」降级（搜索会返回空结果，但不崩）。
/// </summary>
internal static class SodaSigner
{
    private static readonly SemaphoreSlim Gate = new(1, 1);
    private static readonly TimeSpan CallTimeout = TimeSpan.FromSeconds(6);

    private static Process? _process;
    private static StreamWriter? _input;
    private static StreamReader? _output;
    private static string? _startupError;
    private static string? _bdmsPath;
    private static long _nextId;
    private static int _failures;

    internal static bool IsAvailable => EnsureStarted();

    /// <summary>签名失败时返回 null，调用方应照常发请求（服务端会退化成空结果，不会报错）。</summary>
    internal static async Task<Dictionary<string, string>?> SignAsync(
        string url,
        IReadOnlyList<KeyValuePair<string, string>> headers,
        CancellationToken cancellationToken)
    {
        var headerArray = new JsonArray();
        foreach (var (key, value) in headers)
        {
            headerArray.Add(new JsonArray(key, value));
        }

        var node = await CallAsync(new JsonObject { ["url"] = url, ["headers"] = headerArray }, cancellationToken)
            .ConfigureAwait(false);
        if (node?["sign"] is not JsonObject signObject)
        {
            return null;
        }

        var result = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        foreach (var (key, value) in signObject)
        {
            if (value is not null)
            {
                result[key] = value.ToString();
            }
        }

        return result;
    }

    /// <summary>
    /// 把 <c>encrypt_info.spade_a</c> 交给 <c>device.node</c> 的 decodeSpade，得到 32 位十六进制 AES-128 密钥。
    /// 客户端把同一个值当 demuxer 的 <c>decryption_key</c>（player-B5NzhfEd.js → setDemuxerArg）。
    /// </summary>
    internal static async Task<string?> DecodeSpadeAsync(string spade, CancellationToken cancellationToken)
    {
        if (string.IsNullOrWhiteSpace(spade))
        {
            return null;
        }

        var node = await CallAsync(new JsonObject { ["cmd"] = "spade", ["value"] = spade }, cancellationToken)
            .ConfigureAwait(false);
        var key = node?["key"]?.ToString();
        return string.IsNullOrWhiteSpace(key) ? null : key;
    }

    private static async Task<JsonNode?> CallAsync(JsonObject payload, CancellationToken cancellationToken)
    {
        if (!EnsureStarted())
        {
            return null;
        }

        await Gate.WaitAsync(cancellationToken).ConfigureAwait(false);
        try
        {
            if (_process is null || _process.HasExited || _input is null || _output is null)
            {
                Stop();
                if (!EnsureStarted())
                {
                    return null;
                }
            }

            payload["id"] = Interlocked.Increment(ref _nextId);
            await _input!.WriteLineAsync(payload.ToJsonString()).ConfigureAwait(false);
            await _input.FlushAsync().ConfigureAwait(false);

            var readTask = _output!.ReadLineAsync(cancellationToken).AsTask();
            var finished = await Task.WhenAny(readTask, Task.Delay(CallTimeout, cancellationToken)).ConfigureAwait(false);
            if (finished != readTask)
            {
                // 卡死的进程没法复用，直接收掉，下次调用重启。
                Stop();
                HostLog.Warn("soda signer: 等侧车响应超时，已重启");
                return null;
            }

            var line = await readTask.ConfigureAwait(false);
            if (string.IsNullOrWhiteSpace(line))
            {
                Stop();
                return null;
            }

            var node = JsonNode.Parse(line!);
            if (node?["ok"]?.GetValue<bool>() != true)
            {
                var error = node?["error"]?.ToString() ?? "unknown";
                HostLog.Warn($"soda signer: {error}");
                return null;
            }

            _failures = 0;
            return node;
        }
        catch (OperationCanceledException)
        {
            throw;
        }
        catch (Exception ex)
        {
            HostLog.Warn($"soda signer: {OnlineHttp.Describe(ex)}");
            Stop();
            return null;
        }
        finally
        {
            Gate.Release();
        }
    }

    private static bool EnsureStarted()
    {
        if (_process is { HasExited: false })
        {
            return true;
        }

        if (_startupError is not null)
        {
            return false;
        }

        try
        {
            _bdmsPath ??= ResolveBdmsPath();
            var script = Path.Combine(AppContext.BaseDirectory, "Online", "Soda", "signer.cjs");
            if (_bdmsPath is null || !File.Exists(script))
            {
                _startupError = _bdmsPath is null
                    ? "找不到 bdms.node（可用 ZILUX2_BDMS_NODE 指定）"
                    : $"找不到签名脚本 {script}";
                HostLog.Warn($"soda signer: {_startupError}");
                return false;
            }

            var startInfo = new ProcessStartInfo
            {
                FileName = ResolveNodePath(),
                RedirectStandardInput = true,
                RedirectStandardOutput = true,
                RedirectStandardError = true,
                StandardOutputEncoding = Encoding.UTF8,
                StandardErrorEncoding = Encoding.UTF8,
                UseShellExecute = false,
                CreateNoWindow = true,
            };
            startInfo.ArgumentList.Add(script);
            startInfo.ArgumentList.Add(_bdmsPath);
            startInfo.ArgumentList.Add(SodaClient.DeviceId);

            var process = Process.Start(startInfo);
            if (process is null)
            {
                _startupError = "node 进程启动失败";
                return false;
            }

            process.ErrorDataReceived += (_, args) =>
            {
                if (!string.IsNullOrWhiteSpace(args.Data))
                {
                    HostLog.Warn($"soda signer[stderr]: {args.Data}");
                }
            };
            process.BeginErrorReadLine();

            _process = process;
            _input = process.StandardInput;
            _output = process.StandardOutput;
            _input.AutoFlush = false;
            HostLog.Info($"soda signer: 已启动（bdms={Path.GetFileName(_bdmsPath)}）");
            return true;
        }
        catch (Exception ex)
        {
            _startupError = OnlineHttp.Describe(ex);
            HostLog.Warn($"soda signer: 启动失败 {_startupError}");
            return false;
        }
    }

    private static void Stop()
    {
        try
        {
            if (_process is { HasExited: false })
            {
                _process.Kill(entireProcessTree: true);
            }
        }
        catch
        {
            // 收尸失败无所谓，下一次调用会重新拉起。
        }

        _process = null;
        _input = null;
        _output = null;
        _failures++;
    }

    private static string ResolveNodePath()
    {
        var configured = Environment.GetEnvironmentVariable("ZILUX2_NODE");
        if (!string.IsNullOrWhiteSpace(configured) && File.Exists(configured))
        {
            return configured;
        }

        // 随包可选的 node（发布时若放了就优先用，避免依赖用户环境）。
        foreach (var name in new[] { "node.exe", "node" })
        {
            var bundled = Path.Combine(AppContext.BaseDirectory, "soda", name);
            if (File.Exists(bundled))
            {
                return bundled;
            }
        }

        return "node";
    }

    /// <summary>探测本机汽水音乐安装目录下的 bdms.node；找不到返回 null。</summary>
    private static string? ResolveBdmsPath()
    {
        var configured = Environment.GetEnvironmentVariable("ZILUX2_BDMS_NODE");
        if (!string.IsNullOrWhiteSpace(configured) && File.Exists(configured))
        {
            return configured;
        }

        var roots = new List<string>();
        var localAppData = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
        var programFiles = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles);
        if (!string.IsNullOrEmpty(localAppData))
        {
            roots.Add(Path.Combine(localAppData, "Programs", "SodaMusic"));
            roots.Add(Path.Combine(localAppData, "SodaMusic"));
        }

        if (!string.IsNullOrEmpty(programFiles))
        {
            roots.Add(Path.Combine(programFiles, "SodaMusic"));
        }

        roots.Add(@"D:\Soda Music");

        foreach (var root in roots)
        {
            try
            {
                if (!Directory.Exists(root))
                {
                    continue;
                }

                var match = Directory.EnumerateFiles(root, "bdms.node", SearchOption.AllDirectories)
                    .FirstOrDefault(path => path.Contains("app.asar.unpacked", StringComparison.OrdinalIgnoreCase));
                if (match is not null)
                {
                    return match;
                }
            }
            catch
            {
                // 权限/IO 问题直接跳过该根目录。
            }
        }

        return null;
    }
}
