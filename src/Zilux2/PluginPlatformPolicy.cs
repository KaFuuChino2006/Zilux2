using System.Text.Json;

namespace Zilux2;

/// <summary>
/// 平台插件在清单 platform.ops 中声明的一条接口（方法 + 宿主回环路径 + 登录方式约束）。
/// Body 列出走 JSON 请求体的参数名（仅 POST）：这些参数不进查询串，由 Broker 写进 JSON 请求体，
/// 用于不能出现在 URL 里的敏感参数（例如粘贴导入的 Cookie）。
/// </summary>
internal sealed record PluginPlatformOp(string Api, string Op, string Method, string Path, string Scope, string Auth)
{
    public string[] Body { get; init; } = [];
}

/// <summary>平台插件清单 platform 段的解析结果；接口表由插件声明，宿主不再内置白名单。</summary>
internal sealed class PluginPlatformDescriptor
{
    public string Id { get; init; } = string.Empty;
    public List<string> Apis { get; } = [];
    public List<string> AuthMethods { get; } = [];
    public Dictionary<string, PluginPlatformOp> Ops { get; } = new(StringComparer.Ordinal);
}

internal sealed record PlatformAuthorization(
    bool Allowed,
    string Code,
    string Message,
    PluginPlatformDescriptor? Platform = null,
    PluginPlatformOp? Operation = null);

/// <summary>
/// 平台插件接口声明解析与调用鉴权的纯规则（不触网、不读盘）。
/// 鉴权顺序：调用方插件存在且运行时受支持 → 调用方已启用且依赖闭环 → 提供方插件存在且已启用 →
/// 调用方权限（platform.call；平台插件调用自身声明的接口除外） → 接口由提供方清单声明 →
/// 数据接口有 platform.api.&lt;id&gt; 贡献 → 登录方式已由平台插件声明。
/// </summary>
internal static class PluginPlatformPolicy
{
    private const int MaxOps = 120;
    private const int MaxApis = 12;
    private const int MaxAuthMethods = 8;

    private static readonly string[] AllowedPathPrefixes =
    [
        "/api/account", "/api/library", "/api/discover", "/api/playlists", "/api/kugou", "/api/search", "/api/soda",
    ];

    // none = 无需交互登录（例如本地曲库聚合平台），由平台插件在清单中显式声明。
    private static readonly string[] AllowedLoginMethods = ["qr", "web", "cookie", "none"];

    public static bool IsSafePlatformId(string? value)
    {
        if (string.IsNullOrEmpty(value) || value.Length > 40) return false;
        foreach (var ch in value)
        {
            if (!(char.IsAsciiLetterOrDigit(ch) || ch is '_' or '-')) return false;
        }
        return true;
    }

    public static bool TryParse(
        JsonElement element,
        string pluginId,
        IReadOnlyList<string> contributions,
        out PluginPlatformDescriptor? descriptor,
        out string? error)
    {
        descriptor = null;
        error = null;
        try
        {
            if (element.ValueKind != JsonValueKind.Object)
            {
                error = "platform 声明无效：必须是 JSON 对象。";
                return false;
            }
            var id = ReadString(element, "id").Trim().ToLowerInvariant();
            if (!IsSafePlatformId(id))
            {
                error = "platform 声明无效：id 必须是小写字母、数字、下划线或连字符组成的标识。";
                return false;
            }
            var loginContribution = "platform.login." + id;
            if (!contributions.Any(item => string.Equals(item, loginContribution, StringComparison.OrdinalIgnoreCase)))
            {
                error = $"platform 声明无效：清单贡献点必须包含 {loginContribution}。";
                return false;
            }

            var parsed = new PluginPlatformDescriptor { Id = id };
            if (!element.TryGetProperty("apis", out var apisElement) || apisElement.ValueKind != JsonValueKind.Array)
            {
                error = "platform 声明无效：缺少 apis 数组。";
                return false;
            }
            foreach (var item in apisElement.EnumerateArray())
            {
                if (item.ValueKind != JsonValueKind.String) { error = "platform.apis 只能包含字符串。"; return false; }
                var api = (item.GetString() ?? string.Empty).Trim().ToLowerInvariant();
                if (!IsSafeName(api, 24)) { error = $"platform.apis 含无效接口名：{api}"; return false; }
                if (!parsed.Apis.Contains(api, StringComparer.Ordinal)) parsed.Apis.Add(api);
                if (parsed.Apis.Count > MaxApis) { error = $"platform.apis 数量超过 {MaxApis} 个上限。"; return false; }
            }
            if (!parsed.Apis.Contains("auth", StringComparer.Ordinal))
            {
                error = "platform 声明无效：apis 必须包含 auth。";
                return false;
            }

            if (!element.TryGetProperty("auth", out var authElement) || authElement.ValueKind != JsonValueKind.Object ||
                !authElement.TryGetProperty("methods", out var methodsElement) || methodsElement.ValueKind != JsonValueKind.Array)
            {
                error = "platform 声明无效：缺少 auth.methods 数组。";
                return false;
            }
            foreach (var item in methodsElement.EnumerateArray())
            {
                if (item.ValueKind != JsonValueKind.String) { error = "platform.auth.methods 只能包含字符串。"; return false; }
                var method = (item.GetString() ?? string.Empty).Trim().ToLowerInvariant();
                if (!AllowedLoginMethods.Contains(method, StringComparer.Ordinal))
                {
                    error = $"platform.auth.methods 含不支持的登录方式：{method}（支持 qr / web / cookie / none）。";
                    return false;
                }
                if (!parsed.AuthMethods.Contains(method, StringComparer.Ordinal)) parsed.AuthMethods.Add(method);
                if (parsed.AuthMethods.Count > MaxAuthMethods) { error = $"platform.auth.methods 数量超过 {MaxAuthMethods} 个上限。"; return false; }
            }
            if (parsed.AuthMethods.Count == 0)
            {
                error = "platform.auth.methods 至少需要声明一种登录方式。";
                return false;
            }

            if (!element.TryGetProperty("ops", out var opsElement) || opsElement.ValueKind != JsonValueKind.Object)
            {
                error = "platform 声明无效：缺少 ops 对象。";
                return false;
            }
            var count = 0;
            foreach (var property in opsElement.EnumerateObject())
            {
                count++;
                if (count > MaxOps) { error = $"platform.ops 数量超过 {MaxOps} 个上限。"; return false; }
                var key = property.Name;
                var dot = key.IndexOf('.');
                if (dot <= 0 || dot == key.Length - 1 || key.IndexOf('.', dot + 1) >= 0)
                {
                    error = $"platform.ops 的键必须是 <api>.<op> 形式：{key}";
                    return false;
                }
                var api = key[..dot];
                var op = key[(dot + 1)..];
                if (!parsed.Apis.Contains(api, StringComparer.Ordinal))
                {
                    error = $"platform.ops 引用了未在 apis 中声明的接口：{api}";
                    return false;
                }
                if (!IsSafeName(op, 48))
                {
                    error = $"platform.ops 含无效操作名：{key}";
                    return false;
                }
                if (parsed.Ops.ContainsKey(key))
                {
                    error = $"platform.ops 含重复操作：{key}";
                    return false;
                }
                if (property.Value.ValueKind != JsonValueKind.Object)
                {
                    error = $"platform.ops.{key} 必须是对象。";
                    return false;
                }
                var method = ReadString(property.Value, "method").Trim().ToUpperInvariant();
                if (method is not ("GET" or "POST"))
                {
                    error = $"platform.ops.{key}.method 只支持 GET / POST。";
                    return false;
                }
                var path = ReadString(property.Value, "path").Trim();
                if (!IsAllowedPath(path))
                {
                    error = $"platform.ops.{key}.path 不在宿主允许的本地只读服务路径内，或格式不安全。";
                    return false;
                }
                var auth = ReadString(property.Value, "auth").Trim().ToLowerInvariant();
                if (string.Equals(api, "auth", StringComparison.Ordinal))
                {
                    if (!string.Equals(auth, "session", StringComparison.Ordinal) && !parsed.AuthMethods.Contains(auth, StringComparer.Ordinal))
                    {
                        error = $"platform.ops.{key}.auth 必须为 session 或 auth.methods 已声明的登录方式。";
                        return false;
                    }
                }
                else
                {
                    if (!string.Equals(auth, "session", StringComparison.Ordinal))
                    {
                        error = $"platform.ops.{key}.auth 只能是 session；只有 auth 接口可以按登录方式约束。";
                        return false;
                    }
                }
                var body = new List<string>();
                if (property.Value.TryGetProperty("body", out var bodyElement))
                {
                    if (method != "POST")
                    {
                        error = $"platform.ops.{key}.body 只能用于 POST 接口。";
                        return false;
                    }
                    if (bodyElement.ValueKind != JsonValueKind.Array)
                    {
                        error = $"platform.ops.{key}.body 必须是参数名数组。";
                        return false;
                    }
                    foreach (var item in bodyElement.EnumerateArray())
                    {
                        if (item.ValueKind != JsonValueKind.String)
                        {
                            error = $"platform.ops.{key}.body 只能包含字符串。";
                            return false;
                        }
                        var name = (item.GetString() ?? string.Empty).Trim();
                        if (!IsSafeParamName(name))
                        {
                            error = $"platform.ops.{key}.body 含无效参数名：{name}";
                            return false;
                        }
                        if (body.Contains(name, StringComparer.Ordinal))
                        {
                            error = $"platform.ops.{key}.body 含重复参数：{name}";
                            return false;
                        }
                        body.Add(name);
                        if (body.Count > 8)
                        {
                            error = $"platform.ops.{key}.body 参数数量超过 8 个上限。";
                            return false;
                        }
                    }
                }
                parsed.Ops[key] = new PluginPlatformOp(api, op, method, path, api, auth) { Body = body.ToArray() };
            }
            if (parsed.Ops.Count == 0)
            {
                error = "platform.ops 至少需要声明一条接口。";
                return false;
            }
            descriptor = parsed;
            return true;
        }
        catch (Exception exception) when (exception is InvalidOperationException or FormatException)
        {
            error = "platform 声明无效：" + exception.Message;
            return false;
        }
    }

    public static bool IsAllowedPath(string? path)
    {
        if (string.IsNullOrEmpty(path) || path.Length > 200 || path[0] != '/') return false;
        if (path.Contains("//", StringComparison.Ordinal) || path.Contains("..", StringComparison.Ordinal)) return false;
        foreach (var ch in path)
        {
            if (!(char.IsAsciiLetterOrDigit(ch) || ch is '/' or '-' or '_' or '.')) return false;
        }
        foreach (var prefix in AllowedPathPrefixes)
        {
            if (path.Equals(prefix, StringComparison.Ordinal) || path.StartsWith(prefix + "/", StringComparison.Ordinal)) return true;
        }
        return false;
    }

    public static PlatformAuthorization Authorize(
        string pluginId,
        string platform,
        string api,
        string op,
        IReadOnlyList<PluginAccessInfo> plugins)
    {
        PlatformAuthorization Deny(string code, string message) => new(false, code, message);

        var source = plugins.FirstOrDefault(item => string.Equals(item.Id, pluginId, StringComparison.OrdinalIgnoreCase));
        if (source is null || !string.Equals(source.Runtime, "web", StringComparison.OrdinalIgnoreCase) || source.ApiVersion != 1)
        {
            return Deny("plugin-not-installed", "调用方插件未安装或运行时不受支持。");
        }

        var infos = plugins.Select(item => item.ToDependencyInfo()).ToList();
        if (!source.Enabled || !PluginDependencyRules.AreDependenciesEnabled(source.Id, infos))
        {
            return Deny("plugin-disabled", "调用方插件已停用或缺少已启用的前置插件，无法访问平台接口。");
        }

        var loginContribution = "platform.login." + platform;
        var provider = plugins.FirstOrDefault(item =>
            item.Platform is not null
            && string.Equals(item.Platform.Id, platform, StringComparison.OrdinalIgnoreCase)
            && item.Contributions.Any(contribution => string.Equals(contribution, loginContribution, StringComparison.OrdinalIgnoreCase)));
        if (provider?.Platform is null)
        {
            return Deny("platform-unavailable", $"尚未安装声明了 {platform} 平台接口的平台插件。");
        }

        if (!provider.Enabled || !PluginDependencyRules.AreDependenciesEnabled(provider.Id, infos))
        {
            return Deny("plugin-disabled", $"平台插件「{provider.Name}」已停用或缺少前置插件，无法调用其接口。");
        }

        if (!string.Equals(provider.Runtime, "web", StringComparison.OrdinalIgnoreCase) || provider.ApiVersion != 1)
        {
            return Deny("platform-unavailable", $"平台插件「{provider.Name}」运行时不受支持。");
        }

        var isSelf = string.Equals(source.Id, provider.Id, StringComparison.OrdinalIgnoreCase);
        if (!isSelf)
        {
            var canCall = source.Permissions.Any(permission =>
                string.Equals(permission, "platform.call", StringComparison.OrdinalIgnoreCase) || permission == "*" || permission == "platform.*");
            if (!canCall)
            {
                return Deny("permission-denied", "该插件没有声明 platform.call 权限，不能访问平台接口。");
            }
        }

        var descriptor = provider.Platform;
        if (!descriptor.Ops.TryGetValue(api + "." + op, out var operation) || !string.Equals(operation.Scope, api, StringComparison.Ordinal))
        {
            return Deny("unsupported-op", $"平台插件「{provider.Name}」未声明接口 {api}.{op}。");
        }

        // 登录、校验与退出等账号管理流程只能由声明并实现它们的平台插件自己发起；
        // 其它插件只允许读取不含凭据的登录状态（auth.status），不能冒用平台插件触发登录或退出。
        if (!isSelf && string.Equals(api, "auth", StringComparison.Ordinal)
            && !string.Equals(op, "status", StringComparison.Ordinal))
        {
            return Deny("permission-denied", $"登录与账号管理接口 auth.{op} 只能由平台插件「{provider.Name}」自己发起。");
        }

        if (!string.Equals(api, "auth", StringComparison.Ordinal))
        {
            var hasApiContribution = provider.Contributions.Any(contribution =>
                string.Equals(contribution, "platform.api." + platform, StringComparison.OrdinalIgnoreCase));
            if (!descriptor.Apis.Contains(api, StringComparer.Ordinal) || !hasApiContribution)
            {
                return Deny("unsupported-api", $"平台插件「{provider.Name}」没有声明 {api} 数据接口。");
            }
        }

        if (!string.Equals(operation.Auth, "session", StringComparison.Ordinal)
            && !descriptor.AuthMethods.Contains(operation.Auth, StringComparer.OrdinalIgnoreCase))
        {
            return Deny("login-method-undeclared", $"操作 {api}.{op} 使用的登录方式 {operation.Auth} 未由平台插件「{provider.Name}」声明。");
        }

        return new PlatformAuthorization(true, string.Empty, string.Empty, descriptor, operation);
    }

    private static string ReadString(JsonElement element, string name)
    {
        return element.TryGetProperty(name, out var value) && value.ValueKind == JsonValueKind.String
            ? value.GetString() ?? string.Empty
            : string.Empty;
    }

    private static bool IsSafeName(string value, int maxLength)
    {
        if (string.IsNullOrEmpty(value) || value.Length > maxLength) return false;
        if (!(char.IsAsciiLetterOrDigit(value[0]) || value[0] == '_')) return false;
        foreach (var ch in value)
        {
            if (!(char.IsAsciiLetterOrDigit(ch) || ch is '_' or '-' or '/')) return false;
        }
        return true;
    }

    // 请求体参数名：与 Broker 的查询参数白名单同规则（字母/数字/下划线，不以数字开头）。
    private static bool IsSafeParamName(string value)
    {
        if (string.IsNullOrEmpty(value) || value.Length > 40) return false;
        if (!(char.IsAsciiLetter(value[0]) || value[0] == '_')) return false;
        foreach (var ch in value)
        {
            if (!(char.IsAsciiLetterOrDigit(ch) || ch == '_')) return false;
        }
        return true;
    }
}
