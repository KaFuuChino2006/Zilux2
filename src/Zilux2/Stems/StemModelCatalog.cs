using System;
using System.Collections.Generic;
using System.IO;

namespace Zilux2.Stems;

/// <summary>
/// 一个可下载/可校验的分离模型。路径规则与 <see cref="StemSeparationService.ResolveModelPath"/>
/// 保持一致：随包 models（exe 同级）优先，其次是 %LOCALAPPDATA%\Zilux2\models。
/// </summary>
internal sealed class StemModelDescriptor
{
    public required string Id { get; init; }

    public required string Name { get; init; }

    /// <summary>面板上的一句话用途说明。</summary>
    public required string Purpose { get; init; }

    /// <summary>本机落盘文件名。</summary>
    public required string FileName { get; init; }

    /// <summary>上游仓库里的文件名（URL 必须用它，可能与落盘名不同）。</summary>
    public required string DownloadFileName { get; init; }

    public required string Sha256 { get; init; }

    public required long ExpectedBytes { get; init; }

    /// <summary>镜像前缀，按顺序尝试；环境变量覆盖排第一。</summary>
    public required string[] MirrorPrefixes { get; init; }

    /// <summary>覆盖下载地址的环境变量名；空表示不支持覆盖。</summary>
    public string EnvOverride { get; init; } = string.Empty;

    public string HostPath => Path.Combine(HostFolders.Root, "models", FileName);

    /// <summary>按「设置 → 模型」里的模型存放目录得到的落盘路径。</summary>
    public string SelectedPath => Path.Combine(StemModelSettings.Directory, FileName);

    public string BundledPath => Path.Combine(AppContext.BaseDirectory, "models", FileName);

    /// <summary>
    /// 实际生效的路径。用户明确选择了自定义目录且目录里已有该模型时，自定义目录优先；
    /// 否则退回随包模型，最后是当前选择目录（可能还不存在，用于展示待下载位置）。
    /// </summary>
    public string EffectivePath =>
        StemModelSettings.IsCustom && File.Exists(SelectedPath)
            ? SelectedPath
            : File.Exists(BundledPath) ? BundledPath : SelectedPath;

    public bool Exists() =>
        (StemModelSettings.IsCustom && File.Exists(SelectedPath)) ||
        File.Exists(BundledPath) ||
        File.Exists(SelectedPath);

    public IReadOnlyList<string> Urls()
    {
        var list = new List<string>(MirrorPrefixes.Length + 2);
        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        void Add(string value)
        {
            if (!string.IsNullOrWhiteSpace(value) && seen.Add(value))
            {
                list.Add(value);
            }
        }

        if (EnvOverride.Length > 0)
        {
            var custom = Environment.GetEnvironmentVariable(EnvOverride);
            if (!string.IsNullOrWhiteSpace(custom))
            {
                Add(custom.Trim());
            }
        }

        foreach (var mirror in StemModelSettings.Mirrors(Id))
        {
            try
            {
                Add(StemModelSettings.NormalizeMirror(mirror, DownloadFileName));
            }
            catch
            {
                // 忽略配置文件中无法解析的旧地址。
            }
        }

        foreach (var prefix in MirrorPrefixes)
        {
            Add(prefix.TrimEnd('/') + "/" + DownloadFileName);
        }

        return list;
    }

    public IReadOnlyList<string> DefaultUrls()
    {
        var list = new List<string>(MirrorPrefixes.Length);
        foreach (var prefix in MirrorPrefixes)
        {
            list.Add(prefix.TrimEnd('/') + "/" + DownloadFileName);
        }

        return list;
    }

    public IReadOnlyList<string> CustomMirrors()
    {
        var list = new List<string>();
        foreach (var mirror in StemModelSettings.Mirrors(Id))
        {
            try
            {
                list.Add(StemModelSettings.NormalizeMirror(mirror, DownloadFileName));
            }
            catch
            {
                // 忽略配置文件中无法解析的旧地址。
            }
        }

        return list;
    }
}

/// <summary>
/// 设置里「模型」一节的数据源：人声分离（4 轨老朋友）与六轨分离（htdemucs_6s）。
/// 六轨的 SHA256 与 <see cref="StemSeparationService.ModelSha256"/> 必须一致，否则两条下载链会各认各的。
/// </summary>
internal static class StemModelCatalog
{
    internal const string VocalsId = "vocals";

    internal const string SixId = "six";

    /// <summary>人声分离模型：GitHub Release 附件（v1.2.12 起随发布提供，不随安装包）。</summary>
    private const string VocalsReleaseUrl =
        "https://github.com/KaFuuChino2006/Zilux2/releases/download/v1.2.12/";

    private const string SixMirror = "https://hf-mirror.com/StemSplitio/htdemucs-6s-onnx/resolve/main";

    private const string SixUpstream = "https://huggingface.co/StemSplitio/htdemucs-6s-onnx/resolve/main";

    internal static readonly StemModelDescriptor Vocals = new()
    {
        Id = VocalsId,
        Name = "人声分离模型",
        Purpose = "2/4 轨人声与伴奏分离；六轨模型缺失时作为回退",
        FileName = StemSeparationService.LegacyModelFileName,
        DownloadFileName = StemSeparationService.LegacyModelFileName,
        Sha256 = "10d0d51c78f5ed1bc8e2c7b47f816169e810d78e4ebd510369c4a6a2b362221e",
        ExpectedBytes = 129_981_572,
        MirrorPrefixes = new[] { VocalsReleaseUrl },
        EnvOverride = "ZILUX2_STEMS_VOCALS_URL",
    };

    internal static readonly StemModelDescriptor Six = new()
    {
        Id = SixId,
        Name = "六轨分离模型",
        Purpose = "六轨（人声/鼓/贝斯/吉他/钢琴/其他）分离，V3 过渡与六轨播放都靠它",
        FileName = StemSeparationService.ModelFileName,
        DownloadFileName = StemSeparationService.ModelDownloadFileName,
        Sha256 = StemSeparationService.ModelSha256,
        ExpectedBytes = 258_159_781,
        MirrorPrefixes = new[] { SixMirror, SixUpstream },
        EnvOverride = "ZILUX2_STEMS_MODEL_URL",
    };

    internal static IReadOnlyList<StemModelDescriptor> All { get; } = new[] { Six, Vocals };

    internal static StemModelDescriptor? Find(string? id)
    {
        if (string.IsNullOrWhiteSpace(id))
        {
            return null;
        }

        var key = id.Trim().ToLowerInvariant();
        return key switch
        {
            SixId or "6" or "6s" => Six,
            VocalsId or "vocal" or "2" or "4" => Vocals,
            _ => null,
        };
    }
}
