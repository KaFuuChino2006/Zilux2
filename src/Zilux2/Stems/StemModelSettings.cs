using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text;
using System.Text.Json;
using System.Threading;

namespace Zilux2.Stems;

/// <summary>模型设置快照（设置 → 模型 页面直接序列化）。</summary>
internal sealed class StemModelSettingsSnapshot
{
    /// <summary>用户选择的目录；未设置时为默认目录。</summary>
    public string Directory { get; set; } = string.Empty;

    public string DefaultDirectory { get; set; } = string.Empty;

    public bool Custom { get; set; }
}

/// <summary>
/// 模型存放目录与自定义镜像的持久化。只保存文本配置，不做任何下载；
/// 读取端（目录解析 / 下载 URL）每次实时取值，因此修改后下一次下载或重建会话即生效。
/// </summary>
internal static class StemModelSettings
{
    private sealed class Stored
    {
        public string Directory { get; set; } = string.Empty;

        public Dictionary<string, string[]> Mirrors { get; set; } =
            new(StringComparer.OrdinalIgnoreCase);
    }

    private static readonly object Gate = new();
    private static readonly JsonSerializerOptions JsonOptions = new()
    {
        WriteIndented = true,
        PropertyNameCaseInsensitive = true,
    };

    private static readonly string ConfigPath =
        Path.Combine(HostFolders.Root, "stems", "models-config.json");

    private static string _directory = string.Empty;
    private static int _activeDownloads;
    private static readonly Dictionary<string, List<string>> _mirrors =
        new(StringComparer.OrdinalIgnoreCase);

    static StemModelSettings()
    {
        Load();
    }

    internal static string DefaultDirectory => Path.Combine(HostFolders.Root, "models");

    /// <summary>当前生效的模型存放目录（绝对路径）。</summary>
    internal static string Directory
    {
        get
        {
            lock (Gate)
            {
                return _directory.Length > 0 ? _directory : DefaultDirectory;
            }
        }
    }

    internal static bool IsCustom
    {
        get
        {
            lock (Gate)
            {
                return _directory.Length > 0 &&
                       !string.Equals(_directory, NormalizePath(DefaultDirectory), StringComparison.OrdinalIgnoreCase);
            }
        }
    }

    internal static StemModelSettingsSnapshot Snapshot()
    {
        lock (Gate)
        {
            return new StemModelSettingsSnapshot
            {
                Directory = _directory.Length > 0 ? _directory : DefaultDirectory,
                DefaultDirectory = DefaultDirectory,
                Custom = _directory.Length > 0 &&
                         !string.Equals(_directory, NormalizePath(DefaultDirectory), StringComparison.OrdinalIgnoreCase),
            };
        }
    }

    internal static string[] Mirrors(string id)
    {
        lock (Gate)
        {
            return _mirrors.TryGetValue(id, out var list) ? list.ToArray() : Array.Empty<string>();
        }
    }

    internal static bool IsDownloadInProgress => Volatile.Read(ref _activeDownloads) > 0;

    internal static void MarkDownloadStarted() => Interlocked.Increment(ref _activeDownloads);

    internal static void MarkDownloadFinished() => Interlocked.Decrement(ref _activeDownloads);

    /// <summary>
    /// 设置模型目录；空值恢复默认目录。目录会被创建并做一次写测试。
    /// 仅做文件系统与配置保存，不检查下载状态（由 StemModelManager 负责）。
    /// </summary>
    internal static bool TrySetDirectory(string? value, out string error)
    {
        error = string.Empty;
        string normalized;
        var raw = (value ?? string.Empty).Trim().Trim('"');
        if (raw.Length == 0)
        {
            normalized = string.Empty;
        }
        else
        {
            if (!TryNormalizeDirectory(raw, out var full, out error))
            {
                return false;
            }

            normalized = string.Equals(full, NormalizePath(DefaultDirectory), StringComparison.OrdinalIgnoreCase)
                ? string.Empty
                : full;

            try
            {
                System.IO.Directory.CreateDirectory(full);
                var probe = Path.Combine(full, ".zilux2-write-test-" + Guid.NewGuid().ToString("N"));
                File.WriteAllText(probe, "ok");
                File.Delete(probe);
            }
            catch (Exception exception)
            {
                error = "所选目录无法创建或写入：" + exception.Message;
                return false;
            }
        }

        lock (Gate)
        {
            var previous = _directory;
            _directory = normalized;
            if (!SaveLocked(out error))
            {
                _directory = previous;
                return false;
            }
        }

        HostLog.Info($"stems.settings directory={(normalized.Length > 0 ? normalized : DefaultDirectory)}");
        return true;
    }

    /// <summary>
    /// 保存某个模型的自定义镜像（每行 / 空格 / 逗号 / 分号分隔，可填目录前缀或完整 .onnx 链接）。
    /// 空值表示清空自定义镜像，恢复内置顺序。
    /// </summary>
    internal static bool TrySetMirrors(string id, string downloadFileName, string? raw, out string error)
    {
        error = string.Empty;
        if (!TryNormalizeMirrors(raw, downloadFileName, out var parsed, out error))
        {
            return false;
        }

        lock (Gate)
        {
            _mirrors.TryGetValue(id, out var previous);
            if (parsed.Count == 0)
            {
                _mirrors.Remove(id);
            }
            else
            {
                _mirrors[id] = parsed;
            }

            if (!SaveLocked(out error))
            {
                if (previous is null)
                {
                    _mirrors.Remove(id);
                }
                else
                {
                    _mirrors[id] = previous;
                }

                return false;
            }
        }

        HostLog.Info($"stems.settings mirrors id={id} count={parsed.Count}");
        return true;
    }

    private static bool TryNormalizeDirectory(string raw, out string normalized, out string error)
    {
        normalized = string.Empty;
        error = string.Empty;
        try
        {
            raw = Environment.ExpandEnvironmentVariables(raw);
            if (!Path.IsPathFullyQualified(raw))
            {
                raw = Path.Combine(HostFolders.Root, raw);
            }

            normalized = NormalizePath(raw);
            if (normalized.Length == 0)
            {
                error = "目录路径为空";
                return false;
            }

            return true;
        }
        catch (Exception exception)
        {
            error = "目录路径无效：" + exception.Message;
            return false;
        }
    }

    private static string NormalizePath(string raw)
    {
        var full = Path.GetFullPath(raw);
        var root = Path.GetPathRoot(full) ?? string.Empty;
        var trimmed = full.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
        return trimmed.Length < root.Length ? root : trimmed;
    }

    private static bool TryNormalizeMirrors(
        string? raw,
        string downloadFileName,
        out List<string> parsed,
        out string error)
    {
        parsed = new List<string>();
        error = string.Empty;
        if (string.IsNullOrWhiteSpace(raw))
        {
            return true;
        }

        var parts = raw.Split(
            new[] { '\r', '\n', ';', ',', ' ', '\t' },
            StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
        if (parts.Length > 8)
        {
            error = "每个模型最多填写 8 个镜像地址";
            return false;
        }

        foreach (var part in parts)
        {
            var value = part.Trim().Trim('"');
            if (value.Length == 0)
            {
                continue;
            }

            if (value.Length > 2048)
            {
                error = "镜像地址过长（最多 2048 个字符）";
                return false;
            }

            if (!Uri.TryCreate(value, UriKind.Absolute, out var uri) ||
                (uri.Scheme != Uri.UriSchemeHttp && uri.Scheme != Uri.UriSchemeHttps))
            {
                error = $"镜像地址无效（仅支持 http/https）：{value}";
                return false;
            }

            var normalized = NormalizeMirror(value, downloadFileName, uri);
            if (!parsed.Any(item => string.Equals(item, normalized, StringComparison.OrdinalIgnoreCase)))
            {
                parsed.Add(normalized);
            }
        }

        return true;
    }

    internal static string NormalizeMirror(string raw, string downloadFileName, Uri? parsed = null)
    {
        var value = raw.Trim();
        var uri = parsed ?? new Uri(value, UriKind.Absolute);
        var path = uri.AbsolutePath;
        if (path.EndsWith("/" + downloadFileName, StringComparison.OrdinalIgnoreCase) ||
            path.EndsWith(".onnx", StringComparison.OrdinalIgnoreCase))
        {
            return value;
        }

        return value.TrimEnd('/') + "/" + downloadFileName;
    }

    private static void Load()
    {
        try
        {
            if (!File.Exists(ConfigPath))
            {
                return;
            }

            var stored = JsonSerializer.Deserialize<Stored>(File.ReadAllText(ConfigPath), JsonOptions);
            if (stored is null)
            {
                return;
            }

            if (!string.IsNullOrWhiteSpace(stored.Directory))
            {
                if (TryNormalizeDirectory(stored.Directory, out var full, out var error))
                {
                    _directory = string.Equals(full, NormalizePath(DefaultDirectory), StringComparison.OrdinalIgnoreCase)
                        ? string.Empty
                        : full;
                }
                else
                {
                    HostLog.Warn($"stems.settings directory ignored: {error}");
                }
            }

            if (stored.Mirrors is not null)
            {
                foreach (var pair in stored.Mirrors)
                {
                    if (string.IsNullOrWhiteSpace(pair.Key) || pair.Value is null)
                    {
                        continue;
                    }

                    var list = pair.Value
                        .Where(item => !string.IsNullOrWhiteSpace(item) &&
                                       Uri.TryCreate(item.Trim(), UriKind.Absolute, out var parsed) &&
                                       (parsed.Scheme == Uri.UriSchemeHttp || parsed.Scheme == Uri.UriSchemeHttps))
                        .Select(item => item.Trim())
                        .Take(8)
                        .ToList();
                    if (list.Count > 0)
                    {
                        _mirrors[pair.Key.Trim().ToLowerInvariant()] = list;
                    }
                }
            }
        }
        catch (Exception exception)
        {
            HostLog.Warn($"stems.settings load failed: {exception.Message}");
        }
    }

    private static bool SaveLocked(out string error)
    {
        error = string.Empty;
        try
        {
            var folder = Path.GetDirectoryName(ConfigPath)!;
            System.IO.Directory.CreateDirectory(folder);
            var stored = new Stored
            {
                Directory = _directory,
                Mirrors = _mirrors.ToDictionary(
                    pair => pair.Key,
                    pair => pair.Value.ToArray(),
                    StringComparer.OrdinalIgnoreCase),
            };
            var temp = ConfigPath + ".tmp";
            File.WriteAllText(temp, JsonSerializer.Serialize(stored, JsonOptions), new UTF8Encoding(false));
            File.Move(temp, ConfigPath, true);
            return true;
        }
        catch (Exception exception)
        {
            error = "保存模型设置失败：" + exception.Message;
            HostLog.Warn("stems.settings save failed: " + exception.Message);
            return false;
        }
    }
}
