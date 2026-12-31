namespace Zilux2;

/// <summary>
/// 插件平台代理鉴权用的已安装插件只读视图（不包含入口源码）。
/// 独立成文件，便于宿主插件规则测试工程直接链接真实的策略与依赖规则代码。
/// </summary>
internal sealed record PluginAccessInfo(
    string Id,
    string Version,
    string Name,
    string Runtime,
    int ApiVersion,
    IReadOnlyList<string> Permissions,
    IReadOnlyList<string> Contributions,
    bool Enabled = true,
    IReadOnlyDictionary<string, string>? Dependencies = null,
    PluginPlatformDescriptor? Platform = null)
{
    private static readonly IReadOnlyDictionary<string, string> EmptyDependencies =
        new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);

    public PluginDependencyInfo ToDependencyInfo()
    {
        return new PluginDependencyInfo(Id, Version, Enabled, Dependencies ?? EmptyDependencies);
    }
}
