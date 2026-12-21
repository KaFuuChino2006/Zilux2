using System.IO;
using System.Security.Cryptography;
using System.Text.Json;

namespace Zilux2.Lyrics;

/// <summary>
/// 手写歌词逐词对齐模型（MIT）的磁盘资产：model.onnx、pron.json.gz、manifest.json。
/// 查找顺序：环境变量 ZILUX2_LYRIC_ALIGN_DIR → %LOCALAPPDATA%\Zilux2\lyric-align\ → 程序目录\lyric-align\。
/// </summary>
internal sealed class LyricAlignAssets
{
    public const string ModelId = "zilux2-lyric-align";
    // 对齐器行为变更（可信阈值 / 偏移估计 / 偏移合理性校验）时递增，旧缓存自动失效。
    public const string AlignerVersion = "ctc-v3";
    public const int VocabSize = 127;
    public const int SampleRate = 16000;
    public const int NMel = 80;
    public const int MaxAudioSeconds = 15 * 60;

    private LyricAlignAssets(
        string directory,
        string modelPath,
        string pronunciationPath,
        string version,
        string sha256,
        long modelBytes)
    {
        DirectoryPath = directory;
        ModelPath = modelPath;
        PronunciationPath = pronunciationPath;
        Version = version;
        Sha256 = sha256;
        ModelBytes = modelBytes;
        CacheKey = $"{version}:{sha256}";
    }

    public string DirectoryPath { get; }

    public string ModelPath { get; }

    public string PronunciationPath { get; }

    public string Version { get; }

    public string Sha256 { get; }

    public long ModelBytes { get; }

    public string CacheKey { get; }

    public static IReadOnlyList<string> CandidateDirectories()
    {
        var list = new List<string>();
        var env = (Environment.GetEnvironmentVariable("ZILUX2_LYRIC_ALIGN_DIR") ?? string.Empty).Trim();
        if (env.Length > 0)
        {
            list.Add(env);
        }

        list.Add(Path.Combine(HostFolders.Root, "lyric-align-model"));
        list.Add(Path.Combine(AppContext.BaseDirectory, "lyric-align"));
        return list;
    }

    public static LyricAlignAssets? Resolve()
    {
        foreach (var dir in CandidateDirectories())
        {
            var resolved = TryLoad(dir);
            if (resolved is not null)
            {
                return resolved;
            }
        }

        return null;
    }

    private static LyricAlignAssets? TryLoad(string dir)
    {
        try
        {
            if (string.IsNullOrWhiteSpace(dir) || !Directory.Exists(dir))
            {
                return null;
            }

            var modelName = "model.onnx";
            var pronName = "pron.json.gz";
            var version = ModelId + "-v1";
            var manifestPath = Path.Combine(dir, "manifest.json");
            if (File.Exists(manifestPath))
            {
                using var doc = JsonDocument.Parse(File.ReadAllText(manifestPath));
                var root = doc.RootElement;
                if (root.TryGetProperty("model", out var modelProp) && modelProp.ValueKind == JsonValueKind.String)
                {
                    modelName = modelProp.GetString() ?? modelName;
                }

                if (root.TryGetProperty("pronunciation", out var pronProp) && pronProp.ValueKind == JsonValueKind.String)
                {
                    pronName = pronProp.GetString() ?? pronName;
                }

                if (root.TryGetProperty("version", out var versionProp))
                {
                    version = versionProp.ValueKind == JsonValueKind.String
                        ? versionProp.GetString() ?? version
                        : versionProp.GetRawText();
                }
            }

            var modelPath = Path.Combine(dir, modelName);
            var pronPath = Path.Combine(dir, pronName);
            if (!File.Exists(modelPath) || !File.Exists(pronPath))
            {
                return null;
            }

            var info = new FileInfo(modelPath);
            var sha = ComputeSha256(modelPath);
            return new LyricAlignAssets(dir, modelPath, pronPath, version, sha, info.Length);
        }
        catch (Exception exception)
        {
            HostLog.Warn($"[lyricAlign] asset resolve failed dir={dir}: {exception.Message}");
            return null;
        }
    }

    private static string ComputeSha256(string path)
    {
        using var stream = File.OpenRead(path);
        return Convert.ToHexString(SHA256.HashData(stream)).ToLowerInvariant();
    }
}
