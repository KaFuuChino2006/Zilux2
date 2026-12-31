// 宿主回归测试只链接 PluginCatalogService / PluginCredentialVault / PluginPlatformBroker，不需要完整的在线音乐实现；
// 这里仅提供它们引用的日志入口（OnlineHttp.Info/Warn）与 App.Online 空端点存根。
namespace Zilux2.Online
{
    internal static class OnlineHttp
    {
        public static void Info(string message) { }

        public static void Warn(string message) { }
    }
}

namespace Zilux2
{
    // PluginPlatformBroker 只读取 App.Online?.Endpoint；规则回归不启动在线服务，这里提供空端点存根，
    // 让令牌通道测试可以在访问网络之前验证拒绝/放行路径。
    internal static class App
    {
        public static OnlineHandle? Online => null;
    }

    internal sealed class OnlineHandle
    {
        public EndpointHandle Endpoint { get; } = new();
    }

    internal sealed class EndpointHandle
    {
        public int Port { get; init; }
        public string Token { get; init; } = string.Empty;
    }
}
