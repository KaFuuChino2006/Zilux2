using System.IO;
using System.Net.Http;
using System.Text;
using System.Text.Json;

namespace Zilux2;

/// <summary>
/// 平台插件网关：内容插件只能通过这里访问第三方平台数据。
/// 前端 content 插件调用 ctx.platform.call(platform, api, op, params) →
/// {v:1,type:"pluginPlatform",action:"call",requestId,pluginId,platform,api,op,params}
/// → 这里按平台插件清单里声明的 platform 描述鉴权（PluginPlatformPolicy：调用方/提供方均已安装、已启用、
/// 依赖闭环，调用方有 platform.call 权限，接口与登录方式由提供方声明）→
/// 用宿主回环令牌访问 LocalMusicServer（/api/account*、/api/library/*、/api/discover/*）→ 回包；
/// 凭据保存在平台插件独占的隔离凭据仓（PluginCredentialVault），内容插件拿不到 Cookie / token。
/// </summary>
internal sealed class PluginPlatformBroker
{
    private static readonly HttpClient Http = new() { Timeout = Timeout.InfiniteTimeSpan };
    private static readonly TimeSpan DefaultTimeout = TimeSpan.FromSeconds(34);
    // 网页登录需要宿主打开登录窗口并等待用户操作，代理端给足 11 分钟（与 LocalMusicServer 的登录上限一致）。
    private static readonly TimeSpan WebLoginTimeout = TimeSpan.FromMinutes(11);

    private sealed class BrokerException(string code, string message) : Exception(message)
    {
        public string Code { get; } = code;
    }

    private readonly PluginCatalogService _catalog;

    public PluginPlatformBroker(PluginCatalogService catalog)
    {
        _catalog = catalog;
    }

    private static string ReadString(JsonElement root, string name)
    {
        if (root.ValueKind != JsonValueKind.Object || !root.TryGetProperty(name, out var value)) return string.Empty;
        return value.ValueKind == JsonValueKind.String ? (value.GetString() ?? string.Empty).Trim() : string.Empty;
    }

    private static bool IsSafeToken(string value, int maxLength = 64)
    {
        if (string.IsNullOrEmpty(value) || value.Length > maxLength) return false;
        foreach (var ch in value)
        {
            if (!(char.IsAsciiLetterOrDigit(ch) || ch is '_' or '-' or '.')) return false;
        }
        return true;
    }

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

    private static string BuildErrorJson(string requestId, string code, string message)
    {
        using var stream = new MemoryStream();
        using (var writer = new Utf8JsonWriter(stream))
        {
            writer.WriteStartObject();
            writer.WriteNumber("v", 1);
            writer.WriteString("type", "pluginPlatform");
            writer.WriteString("event", "result");
            writer.WriteString("requestId", requestId);
            writer.WriteBoolean("ok", false);
            writer.WritePropertyName("error");
            writer.WriteStartObject();
            writer.WriteString("code", code);
            writer.WriteString("message", message);
            writer.WriteEndObject();
            writer.WriteEndObject();
        }
        return Encoding.UTF8.GetString(stream.ToArray());
    }

    private static string BuildSuccessJson(string requestId, JsonElement? data)
    {
        using var stream = new MemoryStream();
        using (var writer = new Utf8JsonWriter(stream))
        {
            writer.WriteStartObject();
            writer.WriteNumber("v", 1);
            writer.WriteString("type", "pluginPlatform");
            writer.WriteString("event", "result");
            writer.WriteString("requestId", requestId);
            writer.WriteBoolean("ok", true);
            writer.WritePropertyName("data");
            if (data is { } element)
            {
                element.WriteTo(writer);
            }
            else
            {
                writer.WriteNullValue();
            }
            writer.WriteEndObject();
        }
        return Encoding.UTF8.GetString(stream.ToArray());
    }

    /// <summary>处理一条 pluginPlatform 消息并返回要回发给页面的 JSON（永远不会抛异常）。</summary>
    public async Task<string> HandleAsync(JsonElement root)
    {
        var requestId = ReadString(root, "requestId");
        if (requestId.Length is 0 or > 96)
        {
            requestId = "unknown";
        }

        try
        {
            var action = ReadString(root, "action");
            if (!string.Equals(action, "call", StringComparison.OrdinalIgnoreCase))
            {
                throw new BrokerException("bad-request", "不支持的插件平台操作：" + (action.Length == 0 ? "<empty>" : action));
            }

            var pluginId = ReadString(root, "pluginId");
            var platform = ReadString(root, "platform").ToLowerInvariant();
            var api = ReadString(root, "api").ToLowerInvariant();
            var op = ReadString(root, "op");
            if (!IsSafeToken(pluginId, 128) || !IsSafeToken(platform) || !IsSafeToken(api) || !IsSafeToken(op))
            {
                throw new BrokerException("bad-request", "插件平台调用缺少合法的 pluginId / platform / api / op。");
            }
            // 通道绑定：只接受主框架运行时为对应插件签发的桥接令牌。
            // 即使同页脚本或隔离 iframe 伪造了 pluginId，没有宿主只下发给主框架的令牌也无法冒用其它插件。
            var bridgeToken = ReadString(root, "bridgeToken");
            if (!_catalog.ValidateBridgeToken(pluginId, bridgeToken))
            {
                throw new BrokerException("plugin-channel-unauthorized", "插件平台调用未通过通道认证：缺少或伪造了桥接令牌。");
            }

            // 接口由平台插件清单声明（已不再有宿主硬编码白名单）；鉴权规则见 PluginPlatformPolicy：
            // 调用方与提供方都必须已安装、已启用、依赖闭环；调用方需 platform.call；接口/登录方式须由提供方声明。
            var authorization = PluginPlatformPolicy.Authorize(
                pluginId, platform, api, op, _catalog.GetInstalledPlugins());
            if (!authorization.Allowed || authorization.Operation is null)
            {
                throw new BrokerException(authorization.Code, authorization.Message);
            }
            var operation = authorization.Operation;

            // 本机在线服务必须已就绪。
            var endpoint = App.Online?.Endpoint;
            if (endpoint is null)
            {
                throw new BrokerException("host-unavailable", "在线服务尚未就绪，请稍后再试。");
            }

            var parameters = root.TryGetProperty("params", out var sent) ? sent : default;
            var url = $"http://127.0.0.1:{endpoint.Port}{operation.Path}?{BuildQuery(platform, parameters, operation.Body)}";
            using var request = new HttpRequestMessage(new HttpMethod(operation.Method), url);
            request.Headers.TryAddWithoutValidation("Authorization", "Bearer " + endpoint.Token);
            if (operation.Method == "POST")
            {
                // 清单 op 的 body 参数（敏感参数，如粘贴导入的 Cookie）只进 JSON 请求体，不进查询串。
                var json = operation.Body.Length > 0 ? BuildBody(platform, parameters, operation.Body) : "{}";
                request.Content = new StringContent(json, Encoding.UTF8, "application/json");
            }

            using var timeout = new CancellationTokenSource(TimeoutFor(operation.Method, operation.Path));
            using var response = await Http.SendAsync(request, HttpCompletionOption.ResponseContentRead, timeout.Token).ConfigureAwait(false);
            var body = await response.Content.ReadAsStringAsync(timeout.Token).ConfigureAwait(false);
            if (!response.IsSuccessStatusCode)
            {
                var code = "upstream-error";
                var message = $"平台接口返回 {(int)response.StatusCode}。";
                JsonElement? errorRoot = null;
                if (!string.IsNullOrWhiteSpace(body))
                {
                    try
                    {
                        using var document = JsonDocument.Parse(body);
                        errorRoot = document.RootElement.Clone();
                    }
                    catch (JsonException)
                    {
                        errorRoot = null;
                    }
                }
                if (errorRoot is { } error && error.ValueKind == JsonValueKind.Object &&
                    error.TryGetProperty("error", out var errorBody) && errorBody.ValueKind == JsonValueKind.Object)
                {
                    if (errorBody.TryGetProperty("code", out var errorCode) && errorCode.ValueKind == JsonValueKind.String)
                    {
                        code = errorCode.GetString() ?? code;
                    }
                    if (errorBody.TryGetProperty("message", out var errorMessage) && errorMessage.ValueKind == JsonValueKind.String)
                    {
                        message = errorMessage.GetString() ?? message;
                    }
                }

                return BuildErrorJson(requestId, code, message);
            }

            JsonElement? data = null;
            if (!string.IsNullOrWhiteSpace(body))
            {
                using var document = JsonDocument.Parse(body);
                data = document.RootElement.Clone();
            }
            return BuildSuccessJson(requestId, data);
        }
        catch (BrokerException exception)
        {
            return BuildErrorJson(requestId, exception.Code, exception.Message);
        }
        catch (OperationCanceledException)
        {
            return BuildErrorJson(requestId, "upstream-timeout", "平台接口响应超时，请稍后重试。");
        }
        catch (HttpRequestException)
        {
            return BuildErrorJson(requestId, "upstream-unavailable", "平台接口暂时无法连接，请稍后重试。");
        }
        catch (JsonException)
        {
            return BuildErrorJson(requestId, "bad-upstream-response", "平台接口返回了无法解析的内容。");
        }
        catch (Exception exception)
        {
            HostLog.Warn("plugin platform call failed: " + exception.Message);
            return BuildErrorJson(requestId, "upstream-failed", "平台接口调用失败：" + exception.Message);
        }
    }

    // 登录类长耗时接口的等待上限：与 LocalMusicServer 的登录超时对齐（网页登录 11 分钟、本机 QQ 快捷登录 2 分钟）。
    private static TimeSpan TimeoutFor(string method, string path)
    {
        if (string.Equals(method, "POST", StringComparison.Ordinal) && string.Equals(path, "/api/account/login/web", StringComparison.Ordinal))
            return WebLoginTimeout;
        if (string.Equals(path, "/api/account/login/quick", StringComparison.Ordinal)) return TimeSpan.FromMinutes(2);
        if (string.Equals(path, "/api/account/quick-account", StringComparison.Ordinal)) return TimeSpan.FromSeconds(60);
        if (string.Equals(path, "/api/account/login/qr", StringComparison.Ordinal)) return TimeSpan.FromSeconds(60);
        return DefaultTimeout;
    }

    internal static string BuildQuery(string platform, JsonElement parameters, string[]? bodyParams = null)
    {
        var query = new StringBuilder();
        void Append(string key, string value)
        {
            if (query.Length > 0) query.Append('&');
            query.Append(Uri.EscapeDataString(key)).Append('=').Append(Uri.EscapeDataString(value));
        }

        // source 永远由网关按平台填，内容插件不能借参数切到别的平台。
        Append("source", platform);
        if (parameters.ValueKind != JsonValueKind.Object) return query.ToString();

        foreach (var property in parameters.EnumerateObject())
        {
            var key = property.Name;
            if (string.Equals(key, "source", StringComparison.OrdinalIgnoreCase)) continue;
            if (!IsSafeParamName(key)) continue;
            // 清单声明走 JSON 请求体的参数（如 Cookie）不允许再出现在查询串里。
            if (bodyParams is not null && Array.Exists(bodyParams, name => string.Equals(name, key, StringComparison.OrdinalIgnoreCase))) continue;
            string? value = property.Value.ValueKind switch
            {
                JsonValueKind.String => property.Value.GetString(),
                JsonValueKind.Number => property.Value.GetRawText(),
                JsonValueKind.True => "true",
                JsonValueKind.False => "false",
                _ => null,
            };
            if (value is null) continue;
            if (value.Length > 4096) throw new BrokerException("bad-request", $"参数 {key} 过长。");
            Append(key, value);
        }

        return query.ToString();
    }

    // 请求体：source 由网关按平台填，再加上清单 body 列表里声明的标量参数。
    internal static string BuildBody(string platform, JsonElement parameters, string[] bodyParams)
    {
        using var stream = new MemoryStream();
        using (var writer = new Utf8JsonWriter(stream))
        {
            writer.WriteStartObject();
            writer.WriteString("source", platform);
            if (parameters.ValueKind == JsonValueKind.Object)
            {
                foreach (var name in bodyParams)
                {
                    if (!parameters.TryGetProperty(name, out var value)) continue;
                    switch (value.ValueKind)
                    {
                        case JsonValueKind.String:
                            var text = value.GetString() ?? string.Empty;
                            if (text.Length > 16 * 1024) throw new BrokerException("bad-request", $"参数 {name} 过长。");
                            writer.WriteString(name, text);
                            break;
                        case JsonValueKind.Number: writer.WriteRawValue(value.GetRawText(), skipInputValidation: true); break;
                        case JsonValueKind.True: writer.WriteBoolean(name, true); break;
                        case JsonValueKind.False: writer.WriteBoolean(name, false); break;
                        default: throw new BrokerException("bad-request", $"请求体参数 {name} 必须是标量。");
                    }
                }
            }
            writer.WriteEndObject();
        }
        return Encoding.UTF8.GetString(stream.ToArray());
    }
}
