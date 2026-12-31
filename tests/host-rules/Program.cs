using System.Text.Json;
using System.IO.Compression;
using Zilux2;

// 宿主插件规则回归测试（可执行）：
//  1) 真实解析 plugins/zilux2.platform.* / plugins/zilux2.home.* 清单（platform 段 / permissions / contributions / dependencies）；
//  2) 用宿主真实的 PluginPlatformPolicy.Authorize 验证「插件停用后的权限边界」「平台插件自持登录」「接口声明约束」；
//  3) 用宿主真实的 PluginDependencyRules 验证安装 / 启用 / 级联 / 版本约束 / 成环检查。
//  6) 用真实 PluginCatalogService 验证贡献点 → 权限在导入校验与运行时查询（FindRuntimePackage）两处都生效；

var passed = 0;
var failed = new List<string>();
void Check(string name, bool condition, string? detail = null)
{
    if (condition)
    {
        passed++;
        Console.WriteLine($"PASS  {name}");
    }
    else
    {
        failed.Add(name + (detail is null ? string.Empty : " :: " + detail));
        Console.WriteLine($"FAIL  {name}{(detail is null ? string.Empty : " :: " + detail)}");
    }
}

var root = AppContext.BaseDirectory;
while (!string.IsNullOrEmpty(root))
{
    if (Directory.Exists(Path.Combine(root, "plugins")) && File.Exists(Path.Combine(root, "web", "scripts", "build-official-plugins.mjs"))) break;
    root = Path.GetDirectoryName(root.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar));
}
if (string.IsNullOrEmpty(root)) throw new InvalidOperationException("找不到仓库根目录（plugins/ 与 web/scripts/build-official-plugins.mjs 所在目录）");

PluginAccessInfo LoadPlugin(string dirName, bool enabled = true)
{
    var path = Path.Combine(root, "plugins", dirName, "plugin.json");
    using var doc = JsonDocument.Parse(File.ReadAllText(path));
    var el = doc.RootElement;
    var id = el.GetProperty("id").GetString() ?? string.Empty;
    var version = el.GetProperty("version").GetString() ?? string.Empty;
    var name = el.GetProperty("name").GetString() ?? id;
    var runtime = el.GetProperty("runtime").GetString() ?? "web";
    var apiVersion = el.GetProperty("apiVersion").GetInt32();
    var permissions = el.TryGetProperty("permissions", out var permissionsEl)
        ? permissionsEl.EnumerateArray().Select(item => item.GetString() ?? string.Empty).ToList()
        : new List<string>();
    var contributions = el.TryGetProperty("contributions", out var contributionsEl)
        ? contributionsEl.EnumerateArray().Select(item => item.GetString() ?? string.Empty).ToList()
        : new List<string>();
    var dependencies = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
    if (el.TryGetProperty("dependencies", out var dependenciesEl))
    {
        foreach (var property in dependenciesEl.EnumerateObject()) dependencies[property.Name] = property.Value.GetString() ?? string.Empty;
    }
    PluginPlatformDescriptor? platform = null;
    if (el.TryGetProperty("platform", out var platformEl))
    {
        if (!PluginPlatformPolicy.TryParse(platformEl, id, contributions, out platform, out var error))
        {
            throw new InvalidOperationException($"{dirName} 的 platform 声明无效：{error}");
        }
    }
    return new PluginAccessInfo(id, version, name, runtime, apiVersion, permissions, contributions, enabled, dependencies, platform);
}

var platformDirs = new[] { "netease", "qq", "kugou", "soda", "local" }.Select(key => "zilux2.platform." + key).ToList();
var homeDirs = Directory.GetDirectories(Path.Combine(root, "plugins"))
    .Select(path => Path.GetFileName(path) ?? string.Empty)
    .Where(name => name.StartsWith("zilux2.home.", StringComparison.Ordinal))
    .OrderBy(name => name, StringComparer.Ordinal)
    .ToList();

var official = new List<PluginAccessInfo>();
foreach (var dir in platformDirs.Concat(homeDirs)) official.Add(LoadPlugin(dir));

var neteasePlatform = official.Single(p => p.Id == "zilux2.platform.netease");
var neteaseLiked = official.Single(p => p.Id == "zilux2.home.liked.netease");
var qqPlatform = official.Single(p => p.Id == "zilux2.platform.qq");

// ---------- 1) 清单契约 ----------
Check("官方平台插件 5 个（netease/qq/kugou/soda/local）", platformDirs.All(dir => Directory.Exists(Path.Combine(root, "plugins", dir))));
Check("官方首页内容插件 14 个", homeDirs.Count == 14, "实际 " + homeDirs.Count);
Check("全部 5 个平台插件都带解析成功的 platform 声明（ops 非空）", official.Where(p => p.Id.StartsWith("zilux2.platform.")).All(p => p.Platform is { Ops.Count: > 0 }));
Check("网易云平台插件清单声明 auth.qr（auth=qr，POST /api/account/login/qr）",
    neteasePlatform.Platform!.Ops.TryGetValue("auth.qr", out var qrOp) && qrOp.Auth == "qr" && qrOp.Method == "POST" && qrOp.Path == "/api/account/login/qr");
Check("网易云平台插件清单声明 auth.loginStatus / auth.web / auth.status / auth.verify / auth.logout",
    new[] { "auth.loginStatus", "auth.web", "auth.status", "auth.verify", "auth.logout" }.All(key => neteasePlatform.Platform.Ops.ContainsKey(key)));
Check("网易云平台插件清单声明数据接口 library.overview / library.playlist / library.feed / discover.charts",
    new[] { "library.overview", "library.playlist", "library.feed", "discover.charts" }.All(key => neteasePlatform.Platform.Ops.ContainsKey(key)));
Check("网易云平台插件声明自持所需权限：platform.login / platform.api / platform.provide / platform.call（登录面板不再需要 plugin.quick）",
    neteasePlatform.Permissions.Contains("platform.login") && neteasePlatform.Permissions.Contains("platform.api")
    && neteasePlatform.Permissions.Contains("platform.provide") && neteasePlatform.Permissions.Contains("platform.call")
    && !neteasePlatform.Permissions.Contains("plugin.quick"));
Check("汽水平台插件声明网页登录与 Cookie 导入（auth.methods 含 web、cookie，无 auth.qr）",
    official.Single(p => p.Id == "zilux2.platform.soda").Platform!.AuthMethods.Contains("web")
    && official.Single(p => p.Id == "zilux2.platform.soda").Platform!.AuthMethods.Contains("cookie")
    && !official.Single(p => p.Id == "zilux2.platform.soda").Platform!.Ops.ContainsKey("auth.qr"));
Check("本地区库平台插件声明 none 登录方式与 library.recentMerged",
    official.Single(p => p.Id == "zilux2.platform.local").Platform!.AuthMethods.Contains("none") && official.Single(p => p.Id == "zilux2.platform.local").Platform!.Ops.ContainsKey("library.recentMerged"));
Check("全部 14 个内容插件声明 platform.call 权限与 home.tile.<id> 贡献",
    official.Where(p => p.Id.StartsWith("zilux2.home.")).All(p => p.Permissions.Contains("platform.call") && p.Contributions.Any(c => c.StartsWith("home.tile.", StringComparison.Ordinal))));
Check("依赖平台的首页插件都声明 >=1.0.0，多平台聚合插件保持独立",
    official.Where(p => p.Id.StartsWith("zilux2.home.")).All(p =>
        p.Dependencies is null || p.Dependencies.Count == 0
        || (p.Dependencies.Count == 1 && p.Dependencies.Any(pair => pair.Key.StartsWith("zilux2.platform.", StringComparison.Ordinal) && pair.Value == ">=1.0.0")))
    && official.Where(p => p.Id.StartsWith("zilux2.home.")).Count(p => p.Dependencies is { Count: 1 }) == 11);
Check("平台插件为 1.5.0、首页内容插件为 2.2.0",
    official.Where(p => p.Id.StartsWith("zilux2.platform.", StringComparison.Ordinal)).All(p => p.Version == "1.5.0")
    && official.Where(p => p.Id.StartsWith("zilux2.home.", StringComparison.Ordinal)).All(p => p.Version == "2.2.0"));
Check("网易云内容插件依赖的平台插件与自身平台一致",
    neteaseLiked.Dependencies!.Keys.Single() == "zilux2.platform.netease" && neteaseLiked.Dependencies.Values.Single() == ">=1.0.0");

// 平台插件 entry 自己实现登录面板（可执行契约的静态部分：入口存在、以 ctx.platform.call 调自身声明的 auth 接口、不借用宿主全局登录动作）
var neteaseEntry = File.ReadAllText(Path.Combine(root, "plugins", "zilux2.platform.netease", "entry.js"));
Check("网易云平台插件入口自带登录面板（createLoginPanel + login(host)）并通过 ctx.platform.call 调自身声明的 auth 接口",
    neteaseEntry.Contains("function createLoginPanel(ctx, host, LOGIN)")
    && neteaseEntry.Contains("login: function (host) { return createLoginPanel(ctx, host, LOGIN); }")
    && neteaseEntry.Contains("ctx.platform.call(LOGIN.id, 'auth', op, params || {}")
    && neteaseEntry.Contains("call('qr'") && neteaseEntry.Contains("call('loginStatus'")
    && neteaseEntry.Contains("call('quickAccount'") && neteaseEntry.Contains("call('quickLogin'")
    && neteaseEntry.Contains("call('logout'") && neteaseEntry.Contains("call('web'"));
Check("网易云平台插件入口不再调用宿主全局登录动作 openLogin", !neteaseEntry.Contains("openLogin"));
var qrPlatforms = official.Where(p => p.Id.StartsWith("zilux2.platform.") && p.Platform!.Ops.ContainsKey("auth.qr")).ToList();
Check("所有声明 auth.qr 的平台插件入口都实现了扫码轮询（loginStatus）与取消清理定时器",
    qrPlatforms.All(p => { var text = File.ReadAllText(Path.Combine(root, "plugins", p.Id, "entry.js")); return text.Contains("call('loginStatus'") && text.Contains("clearInterval(timer)"); }));
var kugouPlatform = official.Single(p => p.Id == "zilux2.platform.kugou");
Check("酷狗 / 汽水平台插件声明粘贴 Cookie 导入接口 auth.import（POST，auth=cookie，cookie 参数走请求体）",
    kugouPlatform.Platform!.Ops.TryGetValue("auth.import", out var kugouImport) && kugouImport.Auth == "cookie" && kugouImport.Method == "POST" && kugouImport.Body.SequenceEqual(new[] { "cookie" })
    && official.Single(p => p.Id == "zilux2.platform.soda").Platform!.Ops.TryGetValue("auth.import", out var sodaImport) && sodaImport.Auth == "cookie" && sodaImport.Body.SequenceEqual(new[] { "cookie" }));
Check("网易云 / QQ / 酷狗平台插件声明本机 QQ 快捷登录接口 auth.quickAccount 与 auth.quickLogin（auth=qr）",
    new[] { "zilux2.platform.netease", "zilux2.platform.qq", "zilux2.platform.kugou" }.All(id =>
    {
        var ops = official.Single(p => p.Id == id).Platform!.Ops;
        return ops.TryGetValue("auth.quickAccount", out var probe) && probe.Auth == "qr" && probe.Method == "GET"
            && ops.TryGetValue("auth.quickLogin", out var quick) && quick.Auth == "qr" && quick.Method == "POST";
    }));
Check("未声明 qr 的汽水平台插件没有 auth.quickLogin（本机 QQ 快捷登录只给支持 QQ 扫码的平台）",
    !official.Single(p => p.Id == "zilux2.platform.soda").Platform!.Ops.ContainsKey("auth.quickLogin"));

// ---------- 2) 平台策略鉴权（PluginPlatformPolicy.Authorize） ----------
PluginAccessInfo With(PluginAccessInfo source, bool? enabled = null, IReadOnlyList<string>? permissions = null)
    => source with { Enabled = enabled ?? source.Enabled, Permissions = permissions ?? source.Permissions };

List<PluginAccessInfo> Replace(IReadOnlyList<PluginAccessInfo> list, PluginAccessInfo replacement)
{
    var copy = list.ToList();
    var index = copy.FindIndex(p => p.Id == replacement.Id);
    if (index >= 0) copy[index] = replacement; else copy.Add(replacement);
    return copy;
}

var allow = PluginPlatformPolicy.Authorize(neteaseLiked.Id, "netease", "library", "feed", official);
Check("已安装且全部启用的内容插件可调用其依赖平台的已声明接口（library.feed）", allow.Allowed && allow.Operation!.Method == "GET" && allow.Operation.Path == "/api/library/feed", allow.Code + " " + allow.Message);

var disabledPlatform = Replace(official, With(neteasePlatform, enabled: false));
var deniedAfterDisable = PluginPlatformPolicy.Authorize(neteaseLiked.Id, "netease", "library", "feed", disabledPlatform);
Check("平台插件被停用后，内容插件调用其数据接口被宿主拒绝（plugin-disabled）", !deniedAfterDisable.Allowed && deniedAfterDisable.Code == "plugin-disabled", deniedAfterDisable.Code);

var disabledSelf = PluginPlatformPolicy.Authorize(neteasePlatform.Id, "netease", "auth", "qr", disabledPlatform);
Check("平台插件被停用后，自身调用 auth.qr 也被宿主拒绝（plugin-disabled）", !disabledSelf.Allowed && disabledSelf.Code == "plugin-disabled", disabledSelf.Code);

var brokenContent = PluginPlatformPolicy.Authorize(neteasePlatform.Id, "netease", "library", "overview", Replace(official, With(neteaseLiked, enabled: false)));
Check("内容插件自身的启停不影响其它插件（禁用 liked 后平台插件仍可调用自身数据接口）", brokenContent.Allowed, brokenContent.Code);

var disabledSource = PluginPlatformPolicy.Authorize(With(neteaseLiked, enabled: false).Id, "netease", "library", "feed", Replace(official, With(neteaseLiked, enabled: false)));
Check("内容插件被停用后调用平台接口被拒绝（plugin-disabled）", !disabledSource.Allowed && disabledSource.Code == "plugin-disabled", disabledSource.Code);

var noPermission = PluginPlatformPolicy.Authorize(neteaseLiked.Id, "netease", "library", "feed", Replace(official, With(neteaseLiked, permissions: new[] { "home.tile" })));
Check("内容插件没有 platform.call 权限时被拒绝（permission-denied）", !noPermission.Allowed && noPermission.Code == "permission-denied", noPermission.Code);

var selfLogin = PluginPlatformPolicy.Authorize(neteasePlatform.Id, "netease", "auth", "qr", official);
Check("平台插件自己发起 auth.qr（清单已声明 auth 方式 qr）被允许", selfLogin.Allowed && selfLogin.Operation!.Auth == "qr", selfLogin.Code + " " + selfLogin.Message);
var selfLogout = PluginPlatformPolicy.Authorize(neteasePlatform.Id, "netease", "auth", "logout", official);
Check("平台插件自己发起 auth.logout（session）被允许", selfLogout.Allowed, selfLogout.Code);
var selfWeb = PluginPlatformPolicy.Authorize(neteasePlatform.Id, "netease", "auth", "web", official);
Check("平台插件自己发起 auth.web（清单声明 web）被允许", selfWeb.Allowed, selfWeb.Code);

var foreignQr = PluginPlatformPolicy.Authorize(neteaseLiked.Id, "netease", "auth", "qr", official);
Check("内容插件冒用平台插件发起 auth.qr 被拒绝（登录只能由平台插件自己发起）", !foreignQr.Allowed && foreignQr.Code == "permission-denied", foreignQr.Code);
var foreignLogout = PluginPlatformPolicy.Authorize(neteaseLiked.Id, "netease", "auth", "logout", official);
Check("内容插件冒用平台插件发起 auth.logout 被拒绝", !foreignLogout.Allowed && foreignLogout.Code == "permission-denied", foreignLogout.Code);
var foreignStatus = PluginPlatformPolicy.Authorize(neteaseLiked.Id, "netease", "auth", "status", official);
Check("内容插件读取 auth.status（只含登录态、不含凭据）被允许", foreignStatus.Allowed, foreignStatus.Code + " " + foreignStatus.Message);

var crossPlatform = PluginPlatformPolicy.Authorize(neteaseLiked.Id, "qq", "library", "overview", official);
Check("网易云内容插件调用 QQ 音乐已声明接口被允许（按接口声明鉴权，不按硬编码白名单）", crossPlatform.Allowed, crossPlatform.Code);
var qqSelf = PluginPlatformPolicy.Authorize(qqPlatform.Id, "qq", "auth", "qr", official);
Check("QQ 音乐平台插件自己发起 auth.qr 被允许", qqSelf.Allowed, qqSelf.Code);

var sodaPlatform = official.Single(p => p.Id == "zilux2.platform.soda");
var sodaWeb = PluginPlatformPolicy.Authorize(sodaPlatform.Id, "soda", "auth", "web", official);
Check("汽水平台插件自己发起 auth.web 被允许", sodaWeb.Allowed, sodaWeb.Code);
var kugouSelfImport = PluginPlatformPolicy.Authorize(kugouPlatform.Id, "kugou", "auth", "import", official);
Check("酷狗平台插件自己发起 auth.import（cookie 方式已在其 auth.methods 声明）被允许且带 Body 白名单",
    kugouSelfImport.Allowed && kugouSelfImport.Operation!.Body.SequenceEqual(new[] { "cookie" }), kugouSelfImport.Code + " " + kugouSelfImport.Message);
var neteaseSelfQuick = PluginPlatformPolicy.Authorize(neteasePlatform.Id, "netease", "auth", "quickLogin", official);
Check("网易云平台插件自己发起本机 QQ 快捷登录 auth.quickLogin（auth=qr）被允许", neteaseSelfQuick.Allowed, neteaseSelfQuick.Code + " " + neteaseSelfQuick.Message);
var foreignImport = PluginPlatformPolicy.Authorize(neteaseLiked.Id, "kugou", "auth", "import", official);
Check("内容插件不能冒用平台插件发起 auth.import（permission-denied）", !foreignImport.Allowed && foreignImport.Code == "permission-denied", foreignImport.Code);
var sodaSelfImport = PluginPlatformPolicy.Authorize(sodaPlatform.Id, "soda", "auth", "import", official);
Check("汽水平台插件自己发起 auth.import（cookie 方式已在其 auth.methods 声明）被允许", sodaSelfImport.Allowed, sodaSelfImport.Code + " " + sodaSelfImport.Message);
var sodaSelfQuick = PluginPlatformPolicy.Authorize(sodaPlatform.Id, "soda", "auth", "quickLogin", official);
Check("未声明 quickLogin 的汽水平台插件调用 auth.quickLogin 被拒绝（unsupported-op）", !sodaSelfQuick.Allowed && sodaSelfQuick.Code == "unsupported-op", sodaSelfQuick.Code);

var undeclared = PluginPlatformPolicy.Authorize(neteaseLiked.Id, "netease", "library", "deleteEverything", official);
Check("调用未在平台插件清单声明的接口被拒绝（unsupported-op）", !undeclared.Allowed && undeclared.Code == "unsupported-op", undeclared.Code);

var noPlatform = PluginPlatformPolicy.Authorize(neteaseLiked.Id, "kugou", "library", "overview", official.Where(p => p.Id != "zilux2.platform.kugou").ToList());
Check("缺少平台插件时调用其接口被拒绝（platform-unavailable）", !noPlatform.Allowed && noPlatform.Code == "platform-unavailable", noPlatform.Code);

var disabledQq = Replace(official, With(qqPlatform, enabled: false));
var crossDisabled = PluginPlatformPolicy.Authorize(neteaseLiked.Id, "qq", "auth", "status", disabledQq);
Check("其它平台插件被停用后，跨平台 status 调用被拒绝（plugin-disabled）", !crossDisabled.Allowed && crossDisabled.Code == "plugin-disabled", crossDisabled.Code);

var localPlatform = official.Single(p => p.Id == "zilux2.platform.local");
var localRecent = PluginPlatformPolicy.Authorize("zilux2.home.recent", "local", "library", "recentMerged", official);
Check("本地曲库平台插件声明的 library.recentMerged 可被本地最近播放磁贴调用", localRecent.Allowed && localRecent.Operation!.Path == "/api/library/recent/merged", localRecent.Code + " " + localRecent.Message);
var localDisabled = PluginPlatformPolicy.Authorize("zilux2.home.recent", "local", "library", "recentMerged", Replace(official, With(localPlatform, enabled: false)));
Check("本地曲库平台插件停用后本地最近播放磁贴调用被拒绝（无前端旁路）", !localDisabled.Allowed && localDisabled.Code == "plugin-disabled", localDisabled.Code);

var unknownCaller = PluginPlatformPolicy.Authorize("zilux2.home.unknown", "netease", "library", "feed", official);
Check("未安装的调用方被拒绝（plugin-not-installed）", !unknownCaller.Allowed && unknownCaller.Code == "plugin-not-installed", unknownCaller.Code);

var wrongRuntime = PluginPlatformPolicy.Authorize(neteaseLiked.Id, "netease", "library", "feed", Replace(official, With(neteaseLiked, permissions: neteaseLiked.Permissions) with { Runtime = "native" }));
Check("调用方运行时不是 web 时被拒绝（plugin-not-installed）", !wrongRuntime.Allowed && wrongRuntime.Code == "plugin-not-installed", wrongRuntime.Code);

// 清单解析拒绝非法声明
bool ParseFails(string json, string expectSubstring)
{
    using var doc = JsonDocument.Parse(json);
    var ok = PluginPlatformPolicy.TryParse(doc.RootElement, "zilux2.platform.bad", new[] { "platform.login.bad" }, out _, out var error);
    if (ok) return false;
    var message = error ?? string.Empty;
    var marker = expectSubstring switch
    {
        "method" => "登录方式",
        "path" => "路径",
        "auth" => "auth",
        _ => expectSubstring,
    };
    return message.Contains(marker, StringComparison.Ordinal);
}
Check("清单 platform.auth.methods 声明非法登录方式被 TryParse 拒绝",
    ParseFails("""{"id":"bad","apis":["auth"],"auth":{"methods":["magic"]},"ops":{"auth.status":{"method":"GET","path":"/api/account","auth":"session"}}}""", "method"));
Check("清单 platform.ops 路径越出允许的宿主回环前缀被拒绝",
    ParseFails("""{"id":"bad","apis":["auth"],"auth":{"methods":["web"]},"ops":{"auth.status":{"method":"GET","path":"/api/admin/secret","auth":"session"}}}""", "path"));
Check("清单数据接口的 auth 只能是 session（不能把数据接口绑定到 qr 等登录方式）",
    ParseFails("""{"id":"bad","apis":["auth","library"],"auth":{"methods":["web"]},"ops":{"auth.status":{"method":"GET","path":"/api/account","auth":"session"},"library.feed":{"method":"GET","path":"/api/library/feed","auth":"web"}}}""", "auth"));
Check("清单缺少 platform.login.<id> 贡献时 platform 声明被拒绝",
    !PluginPlatformPolicy.TryParse(JsonDocument.Parse("""{"id":"bare","apis":["auth"],"auth":{"methods":["web"]},"ops":{"auth.status":{"method":"GET","path":"/api/account","auth":"session"}}}""").RootElement, "zilux2.platform.bare", new[] { "platform.api.bare" }, out _, out var bareError) && (bareError ?? string.Empty).Contains("platform.login.bare", StringComparison.Ordinal));
Check("清单 platform.ops 引用未在 apis 声明的接口被拒绝",
    ParseFails("""{"id":"bad","apis":["auth"],"auth":{"methods":["web"]},"ops":{"library.feed":{"method":"GET","path":"/api/library/feed","auth":"session"}}}""", "未在 apis"));
// 平台登录面板自管的扩展：敏感参数（粘贴导入的 Cookie）走 JSON 请求体，由清单 op 的 body 声明。
Check("清单 auth 接口可声明 body 参数（POST 请求体白名单）并解析进 Operation.Body",
    PluginPlatformPolicy.TryParse(JsonDocument.Parse("""{"id":"bad","apis":["auth"],"auth":{"methods":["cookie"]},"ops":{"auth.import":{"method":"POST","path":"/api/account/import","auth":"cookie","body":["cookie"]}}}""").RootElement, "zilux2.platform.bad", new[] { "platform.login.bad" }, out var bodyDescriptor, out var bodyError)
    && bodyDescriptor!.Ops.TryGetValue("auth.import", out var bodyImport) && bodyImport.Body.SequenceEqual(new[] { "cookie" }), bodyError);
Check("清单 GET 接口声明 body 被拒绝",
    ParseFails("""{"id":"bad","apis":["auth"],"auth":{"methods":["cookie"]},"ops":{"auth.import":{"method":"GET","path":"/api/account/import","auth":"cookie","body":["cookie"]}}}""", "POST"));
Check("清单 body 参数名非法 / 重复 / 非数组被拒绝",
    ParseFails("""{"id":"bad","apis":["auth"],"auth":{"methods":["cookie"]},"ops":{"auth.import":{"method":"POST","path":"/api/account/import","auth":"cookie","body":["bad name"]}}}""", "参数名")
    && ParseFails("""{"id":"bad","apis":["auth"],"auth":{"methods":["cookie"]},"ops":{"auth.import":{"method":"POST","path":"/api/account/import","auth":"cookie","body":["cookie","cookie"]}}}""", "重复")
    && ParseFails("""{"id":"bad","apis":["auth"],"auth":{"methods":["cookie"]},"ops":{"auth.import":{"method":"POST","path":"/api/account/import","auth":"cookie","body":"cookie"}}}""", "数组"));
using (var brokerParams = JsonDocument.Parse("""{"cookie":"sessionid=abc; ttwid=x","channel":"ptlogin"}"""))
{
    var brokerQuery = PluginPlatformBroker.BuildQuery("kugou", brokerParams.RootElement, new[] { "cookie" });
    var brokerBody = PluginPlatformBroker.BuildBody("kugou", brokerParams.RootElement, new[] { "cookie" });
    Check("Broker：清单 body 参数只进 JSON 请求体、不进查询串（source 仍由网关按平台填）",
        brokerQuery == "source=kugou&channel=ptlogin"
        && brokerBody.Contains("\"source\":\"kugou\"", StringComparison.Ordinal)
        && brokerBody.Contains("\"cookie\":\"sessionid=abc; ttwid=x\"", StringComparison.Ordinal)
        && !brokerQuery.Contains("cookie", StringComparison.Ordinal));
}

// ---------- 3) 依赖规则（PluginDependencyRules） ----------
Dictionary<string, string> Deps(params (string Id, string Constraint)[] items)
{
    var map = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
    foreach (var (id, constraint) in items) map[id] = constraint;
    return map;
}
PluginDependencyInfo Info(string id, string version, bool enabled, Dictionary<string, string>? deps = null)
    => new(id, version, enabled, deps ?? new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase));

Check("版本约束 >=1.0.0 接受 1.1.0 拒绝 0.9.9", PluginDependencyRules.Satisfies("1.1.0", ">=1.0.0") && !PluginDependencyRules.Satisfies("0.9.9", ">=1.0.0"));
Check("版本约束 ^1.2.0 接受 1.9.3 拒绝 2.0.0 / 1.1.9", PluginDependencyRules.Satisfies("1.9.3", "^1.2.0") && !PluginDependencyRules.Satisfies("2.0.0", "^1.2.0") && !PluginDependencyRules.Satisfies("1.1.9", "^1.2.0"));
Check("版本约束 ~1.2.0 接受 1.2.9 拒绝 1.3.0", PluginDependencyRules.Satisfies("1.2.9", "~1.2.0") && !PluginDependencyRules.Satisfies("1.3.0", "~1.2.0"));
Check("版本约束 || 任一满足", PluginDependencyRules.Satisfies("2.0.0", "^1.0.0 || >=2.0.0") && !PluginDependencyRules.Satisfies("1.5.0", ">=2.0.0 <3.0.0"));
Check("非法版本约束被 IsValidConstraint 拒绝", !PluginDependencyRules.IsValidConstraint(">=abc") && !PluginDependencyRules.IsValidConstraint(">>1.0"));
Check("依赖自身被 TryValidateDependencyMap 拒绝", !PluginDependencyRules.TryValidateDependencyMap("zilux2.a", Deps(("zilux2.a", ">=1.0.0")), out var selfError) && (selfError ?? string.Empty).Contains("自身"));
Check("依赖约束非法被 TryValidateDependencyMap 拒绝", !PluginDependencyRules.TryValidateDependencyMap("zilux2.a", Deps(("zilux2.b", "latest")), out _));

var installedWithoutNetease = official.Where(p => p.Id != "zilux2.platform.netease").Select(p => p.ToDependencyInfo()).ToList();
var installMissing = PluginDependencyRules.CheckInstallable(neteaseLiked.Id, neteaseLiked.Version, neteaseLiked.Dependencies, installedWithoutNetease);
Check("安装前置平台插件缺失的内容插件被拒绝（缺少前置插件）", installMissing is not null && installMissing.Contains("缺少前置插件 zilux2.platform.netease", StringComparison.Ordinal), installMissing);

var oldNetease = Info("zilux2.platform.netease", "0.5.0", true);
var versionInstall = PluginDependencyRules.CheckInstallable(neteaseLiked.Id, neteaseLiked.Version, neteaseLiked.Dependencies, new List<PluginDependencyInfo> { oldNetease });
Check("前置平台插件版本不满足约束时安装被拒绝", versionInstall is not null && versionInstall.Contains("版本不满足", StringComparison.Ordinal), versionInstall);

var installedAll = official.Select(p => p.ToDependencyInfo()).ToList();
Check("全部官方插件都在位且满足约束时内容插件安装检查通过", PluginDependencyRules.CheckInstallable(neteaseLiked.Id, neteaseLiked.Version, neteaseLiked.Dependencies, installedAll) is null);

var enableWithPlatformDisabled = PluginDependencyRules.CheckEnable(neteaseLiked.Id, official.Select(p => p.Id == "zilux2.platform.netease" ? p.ToDependencyInfo() with { Enabled = false } : p.ToDependencyInfo()).ToList());
Check("前置平台插件被停用时启用内容插件被拒绝（尚未启用）", enableWithPlatformDisabled is not null && enableWithPlatformDisabled.Contains("尚未启用", StringComparison.Ordinal), enableWithPlatformDisabled);

var cycleList = new List<PluginDependencyInfo> { Info("a", "1.0.0", true, Deps(("b", ">=1.0.0"))), Info("b", "1.0.0", true, Deps(("a", ">=1.0.0"))) };
var cycleEnable = PluginDependencyRules.CheckEnable("a", cycleList);
Check("循环依赖无法启用（成环）", cycleEnable is not null && cycleEnable.Contains("成环", StringComparison.Ordinal), cycleEnable);
var cycleInstall = PluginDependencyRules.CheckInstallable("a", "1.0.0", Deps(("b", ">=1.0.0")), new List<PluginDependencyInfo> { Info("b", "1.0.0", true, Deps(("a", ">=1.0.0"))) });
Check("会形成环的安装被拒绝（成环）", cycleInstall is not null && cycleInstall.Contains("成环", StringComparison.Ordinal), cycleInstall);

var dependents = PluginDependencyRules.DependentsClosure("zilux2.platform.netease", installedAll);
Check("停用网易云平台会级联停用全部 4 个网易云依赖插件",
    dependents.Count == 4 && new[] { "zilux2.home.radar", "zilux2.home.liked.netease", "zilux2.home.provider.netease", "zilux2.home.playlists.netease" }.All(dependents.Contains), string.Join(",", dependents));
Check("停用网易云平台不影响 QQ 音乐相关内容插件", !dependents.Any(id => id.Contains(".qq", StringComparison.Ordinal)));
Check("平台插件停用后内容插件 AreDependenciesEnabled 为 false、平台恢复后为 true",
    !PluginDependencyRules.AreDependenciesEnabled(neteaseLiked.Id, official.Select(p => p.Id == "zilux2.platform.netease" ? p.ToDependencyInfo() with { Enabled = false } : p.ToDependencyInfo()).ToList())
    && PluginDependencyRules.AreDependenciesEnabled(neteaseLiked.Id, installedAll));

// ---------- 4) 真实 PluginCatalogService / PluginCredentialVault 的安装 → 启停级联 → 持久化 → 卸载清理 生命周期 ----------
static bool MutationOk(string json)
{
    using var doc = JsonDocument.Parse(json);
    var root = doc.RootElement;
    var kind = root.TryGetProperty("event", out var eventEl) ? eventEl.GetString() : null;
    if (kind == "result") return root.TryGetProperty("ok", out var okEl) && okEl.ValueKind == JsonValueKind.True;
    // 启停/卸载成功时返回 snapshot + noticeKind=success；被拒绝时返回 event=result、ok=false。
    if (kind == "snapshot") return root.TryGetProperty("noticeKind", out var noticeKind) && noticeKind.GetString() == "success";
    return false;
}

static bool SnapshotRecord(string json, string id, Func<JsonElement, bool>? predicate = null)
{
    using var doc = JsonDocument.Parse(json);
    if (!doc.RootElement.TryGetProperty("plugins", out var plugins) || plugins.ValueKind != JsonValueKind.Array) return false;
    foreach (var item in plugins.EnumerateArray())
    {
        if (!string.Equals(item.GetProperty("id").GetString(), id, StringComparison.Ordinal)) continue;
        return predicate is null || predicate(item);
    }
    return false;
}

static string ResultMessage(string json)
{
    using var doc = JsonDocument.Parse(json);
    return doc.RootElement.TryGetProperty("message", out var message) ? message.GetString() ?? string.Empty : string.Empty;
}

static void CopyPluginDirectory(string source, string target)
{
    Directory.CreateDirectory(target);
    foreach (var file in Directory.GetFiles(source)) File.Copy(file, Path.Combine(target, Path.GetFileName(file)), true);
    foreach (var dir in Directory.GetDirectories(source)) CopyPluginDirectory(dir, Path.Combine(target, Path.GetFileName(dir)));
}

var lifecycleRoot = Path.Combine(Path.GetTempPath(), "zilux2-host-rules-" + Guid.NewGuid().ToString("N"));
var lifecyclePlugins = Path.Combine(lifecycleRoot, "plugins");
var lifecycleData = Path.Combine(lifecycleRoot, "plugin-data");
Directory.CreateDirectory(lifecyclePlugins);
Directory.CreateDirectory(lifecycleData);
try
{
    Environment.SetEnvironmentVariable("ZILUX2_DATA_ROOT", lifecycleRoot);
    var copyIds = new[]
    {
        "zilux2.platform.netease", "zilux2.platform.qq",
        "zilux2.home.liked.netease", "zilux2.home.radar",
        "zilux2.desktop.capsule",
    };
    // 已安装布局为 <pluginsRoot>/<pluginId>/<version>/plugin.json（与 ImportPackage 解包后的结构一致）。
    foreach (var id in copyIds)
    {
        var version = LoadPlugin(id).Version;
        CopyPluginDirectory(Path.Combine(root, "plugins", id), Path.Combine(lifecyclePlugins, id, version));
    }

    var catalog = new PluginCatalogService(lifecyclePlugins);
    PluginCredentialVault.Configure(
        lifecycleData,
        source => catalog.FindLoginOwner(source),
        source =>
        {
            var owner = catalog.FindLoginOwner(source);
            return owner is not null && catalog.IsPluginActive(owner) ? owner : null;
        },
        id => catalog.IsPluginActive(id));

    var initial = catalog.BuildSnapshotJson();
    Check("生命周期：初始快照包含全部已安装插件且默认启用", SnapshotRecord(initial, "zilux2.platform.netease", p => p.GetProperty("enabled").GetBoolean()) && SnapshotRecord(initial, "zilux2.home.liked.netease", p => p.GetProperty("enabled").GetBoolean()) && SnapshotRecord(initial, "zilux2.desktop.capsule", p => p.GetProperty("enabled").GetBoolean()));
    Check("生命周期：快照携带入口源码、依赖与平台接口声明", SnapshotRecord(initial, "zilux2.home.liked.netease", p => p.GetProperty("dependencies").TryGetProperty("zilux2.platform.netease", out _) && p.TryGetProperty("entrySource", out var src) && src.GetString()!.Contains("activate", StringComparison.Ordinal)) && SnapshotRecord(initial, "zilux2.platform.netease", p => p.GetProperty("platform").GetProperty("ops").EnumerateArray().Any(op => op.GetString() == "auth.web")));
    Check("生命周期：桌面胶囊初始为可用运行时贡献", catalog.FindRuntimePackage("desktop.capsule")?.Id == "zilux2.desktop.capsule");

    Check("生命周期：停用单个内容磁贴成功", MutationOk(catalog.SetEnabled("zilux2.home.liked.netease", false)) && !catalog.IsPluginActive("zilux2.home.liked.netease"));
    var disablePlatform = catalog.SetEnabled("zilux2.platform.netease", false);
    Check("生命周期：停用平台插件会级联停用其内容磁贴", MutationOk(disablePlatform) && SnapshotRecord(disablePlatform, "zilux2.platform.netease", p => !p.GetProperty("enabled").GetBoolean()) && SnapshotRecord(disablePlatform, "zilux2.home.radar", p => !p.GetProperty("enabled").GetBoolean()) && !catalog.IsPluginActive("zilux2.home.radar"));
    Check("生命周期：停用网易云平台不影响桌宠胶囊与外层 QQ 平台", catalog.IsPluginActive("zilux2.desktop.capsule") && catalog.IsPluginActive("zilux2.platform.qq") && catalog.FindRuntimePackage("desktop.capsule") is not null);

    var stale = new PluginCatalogService(lifecyclePlugins).BuildSnapshotJson();
    Check("生命周期：启停状态经 .plugin-state.json 持久化（新实例读取到相同状态）", SnapshotRecord(stale, "zilux2.platform.netease", p => !p.GetProperty("enabled").GetBoolean()) && SnapshotRecord(stale, "zilux2.home.radar", p => !p.GetProperty("enabled").GetBoolean()) && SnapshotRecord(stale, "zilux2.home.liked.netease", p => !p.GetProperty("enabled").GetBoolean()) && SnapshotRecord(stale, "zilux2.desktop.capsule", p => p.GetProperty("enabled").GetBoolean()));

    var blockedEnable = catalog.SetEnabled("zilux2.home.liked.netease", true);
    Check("生命周期：前置平台停用时不能启用内容磁贴", !MutationOk(blockedEnable) && !catalog.IsPluginActive("zilux2.home.liked.netease"));
    Check("生命周期：平台插件恢复启用成功且不会自动恢复被级联停用的磁贴", MutationOk(catalog.SetEnabled("zilux2.platform.netease", true)) && catalog.IsPluginActive("zilux2.platform.netease") && !catalog.IsPluginActive("zilux2.home.radar") && !catalog.IsPluginActive("zilux2.home.liked.netease"));
    Check("生命周期：依赖满足后内容磁贴逐一恢复启用", MutationOk(catalog.SetEnabled("zilux2.home.radar", true)) && MutationOk(catalog.SetEnabled("zilux2.home.liked.netease", true)) && catalog.IsPluginActive("zilux2.home.radar") && catalog.IsPluginActive("zilux2.home.liked.netease"));

    var unknownEnable = catalog.SetEnabled("zilux2.not.installed", true);
    var traversalEnable = catalog.SetEnabled("../evil", true);
    Check("生命周期：未知插件/非法标识的启停请求被拒绝", !MutationOk(unknownEnable) && !MutationOk(traversalEnable));

    var blockedRemove = catalog.RemovePackage("zilux2.platform.netease", LoadPlugin("zilux2.platform.netease").Version);
    Check("生命周期：仍有依赖插件时拒绝卸载平台插件", !MutationOk(blockedRemove) && Directory.Exists(Path.Combine(lifecyclePlugins, "zilux2.platform.netease")) && SnapshotRecord(catalog.BuildSnapshotJson(), "zilux2.platform.netease", _ => true));

    Check("生命周期：桌面胶囊停用后运行时贡献立即消失，重新启用后恢复", MutationOk(catalog.SetEnabled("zilux2.desktop.capsule", false)) && !SnapshotRecord(catalog.BuildSnapshotJson(), "zilux2.desktop.capsule", p => p.GetProperty("enabled").GetBoolean()) && catalog.FindRuntimePackage("desktop.capsule") is null && MutationOk(catalog.SetEnabled("zilux2.desktop.capsule", true)) && catalog.FindRuntimePackage("desktop.capsule")?.Id == "zilux2.desktop.capsule");

    var platformDataDir = Path.Combine(lifecycleData, "zilux2.platform.netease");
    var otherPluginDataDir = Path.Combine(lifecycleData, "unrelated.plugin");
    Directory.CreateDirectory(platformDataDir);
    Directory.CreateDirectory(otherPluginDataDir);
    File.WriteAllText(Path.Combine(platformDataDir, "account.json"), "{\"cookie\":\"fixture\"}");
    File.WriteAllText(Path.Combine(otherPluginDataDir, "keep.txt"), "keep");
    Check("凭据仓：平台 source 映射到其登录所有者插件并反映启用状态", PluginCredentialVault.OwnerOf("netease") == "zilux2.platform.netease" && PluginCredentialVault.IsOwnerActive("netease") && PluginCredentialVault.IsVaultOwnerActive("zilux2.platform.netease") && PluginCredentialVault.VaultPath("zilux2.platform.netease") == Path.Combine(platformDataDir, "account.json"));
    catalog.SetEnabled("zilux2.platform.netease", false);
    var inactiveVault = !PluginCredentialVault.IsOwnerActive("netease") && !PluginCredentialVault.IsVaultOwnerActive("zilux2.platform.netease") && PluginCredentialVault.OwnerOf("netease") == "zilux2.platform.netease";
    catalog.SetEnabled("zilux2.platform.netease", true);
    Check("凭据仓：平台停用时账号视图判定为不可用，恢复启用后再次可用", inactiveVault && PluginCredentialVault.IsOwnerActive("netease"));

    var removeLiked = catalog.RemovePackage("zilux2.home.liked.netease", LoadPlugin("zilux2.home.liked.netease").Version);
    var removeDaily = catalog.RemovePackage("zilux2.home.radar", LoadPlugin("zilux2.home.radar").Version);
    Check("生命周期：无依赖者的内容磁贴可被卸载并从快照移除", MutationOk(removeLiked) && MutationOk(removeDaily) && !SnapshotRecord(catalog.BuildSnapshotJson(), "zilux2.home.liked.netease", _ => true) && !Directory.Exists(Path.Combine(lifecyclePlugins, "zilux2.home.liked.netease")));
    var removePlatform = catalog.RemovePackage("zilux2.platform.netease", LoadPlugin("zilux2.platform.netease").Version);
    Check("凭据仓：卸载平台插件会清除其独占凭据目录且不波及无关插件数据", MutationOk(removePlatform) && !Directory.Exists(platformDataDir) && Directory.Exists(otherPluginDataDir) && File.Exists(Path.Combine(otherPluginDataDir, "keep.txt")));
    Check("生命周期：平台卸载后不再解析登录所有者或运行时贡献，快照不再包含它", catalog.FindLoginOwner("netease") is null && PluginCredentialVault.OwnerOf("netease") is null && catalog.FindRuntimePackage("platform.login.netease") is null && !SnapshotRecord(catalog.BuildSnapshotJson(), "zilux2.platform.netease", _ => true) && catalog.IsPluginActive("zilux2.platform.qq"));

    var capsuleVersion = LoadPlugin("zilux2.desktop.capsule").Version;
    var removeCapsule = catalog.RemovePackage("zilux2.desktop.capsule", capsuleVersion);
    Check("生命周期：卸载桌面胶囊后运行时贡献与快照记录都消失", MutationOk(removeCapsule) && catalog.FindRuntimePackage("desktop.capsule") is null && !SnapshotRecord(catalog.BuildSnapshotJson(), "zilux2.desktop.capsule", _ => true));
}
finally
{
    try { Directory.Delete(lifecycleRoot, recursive: true); } catch { /* best-effort cleanup */ }
}

// ---------- 5) 内置插件（随程序分发）的持久卸载：卸载后重启不再自动装回，手动导入可恢复 ----------
var bundledRoot = Path.Combine(Path.GetTempPath(), "zilux2-host-bundled-" + Guid.NewGuid().ToString("N"));
var bundledInstalled = Path.Combine(bundledRoot, "plugins");
var bundledData = Path.Combine(bundledRoot, "plugin-data");
var bundledSource = Path.Combine(bundledRoot, "bundled");
Directory.CreateDirectory(bundledInstalled);
Directory.CreateDirectory(bundledData);
Directory.CreateDirectory(bundledSource);
try
{
    Environment.SetEnvironmentVariable("ZILUX2_DATA_ROOT", bundledRoot);
    foreach (var id in new[] { "zilux2.platform.netease", "zilux2.home.liked.netease", "zilux2.home.radar", "zilux2.desktop.capsule" })
    {
        System.IO.Compression.ZipFile.CreateFromDirectory(
            Path.Combine(root, "plugins", id),
            Path.Combine(bundledSource, id + ".zplug"),
            System.IO.Compression.CompressionLevel.Optimal,
            includeBaseDirectory: false);
    }
    var likedVersion = LoadPlugin("zilux2.home.liked.netease").Version;
    var platformVersion = LoadPlugin("zilux2.platform.netease").Version;
    var capsuleVersion2 = LoadPlugin("zilux2.desktop.capsule").Version;

    var firstBoot = new PluginCatalogService(bundledInstalled);
    BundledPlugins.EnsureInstalled(firstBoot, bundledSource);
    var afterFirst = firstBoot.BuildSnapshotJson();
    Check("内置安装：首次启动按依赖安装全部随程序分发的插件",
        SnapshotRecord(afterFirst, "zilux2.platform.netease", p => p.GetProperty("enabled").GetBoolean())
        && SnapshotRecord(afterFirst, "zilux2.home.liked.netease", p => p.GetProperty("enabled").GetBoolean())
        && SnapshotRecord(afterFirst, "zilux2.desktop.capsule", p => p.GetProperty("enabled").GetBoolean()));
    Check("内置安装：胶囊来自内置包并注册桌面运行时贡献", firstBoot.FindRuntimePackage("desktop.capsule")?.Id == "zilux2.desktop.capsule");

    // 同 id 同版本的内置包装完后入口内容变了（开发构建 / 重新打包会让入口 chunk 引用的带哈希分块换名）：
    // EnsureInstalled 必须静默重装这一版本（不写 removed / disabled 标记），否则旧入口会加载失败。
    var radarVersion = LoadPlugin("zilux2.home.radar").Version;
    var radarInstalledEntry = Path.Combine(bundledInstalled, "zilux2.home.radar", radarVersion, "entry.js");
    var radarOriginal = File.ReadAllText(radarInstalledEntry);
    var radarRefreshSource = Path.Combine(bundledRoot, "refresh-src", "zilux2.home.radar");
    Directory.CreateDirectory(radarRefreshSource);
    foreach (var sourceFile in Directory.EnumerateFiles(Path.Combine(root, "plugins", "zilux2.home.radar")))
    {
        File.Copy(sourceFile, Path.Combine(radarRefreshSource, Path.GetFileName(sourceFile)), overwrite: true);
    }
    File.AppendAllText(Path.Combine(radarRefreshSource, "entry.js"), "\n// refreshed-bundle-marker\n");
    var radarZip = Path.Combine(bundledSource, "zilux2.home.radar.zplug");
    File.Delete(radarZip);
    System.IO.Compression.ZipFile.CreateFromDirectory(radarRefreshSource, radarZip, System.IO.Compression.CompressionLevel.Optimal, includeBaseDirectory: false);
    var refreshBoot = new PluginCatalogService(bundledInstalled);
    BundledPlugins.EnsureInstalled(refreshBoot, bundledSource);
    Check("内置刷新：同 id 同版本的内置包入口内容变化后会静默重装（不写卸载标记、保留启用状态）",
        radarInstalledEntry.Length > 0
        && File.Exists(radarInstalledEntry)
        && File.ReadAllText(radarInstalledEntry).Contains("refreshed-bundle-marker")
        && !string.Equals(File.ReadAllText(radarInstalledEntry), radarOriginal, StringComparison.Ordinal)
        && !refreshBoot.GetRemovedPluginIds().Contains("zilux2.home.radar", StringComparer.OrdinalIgnoreCase)
        && SnapshotRecord(refreshBoot.BuildSnapshotJson(), "zilux2.home.radar", item => item.GetProperty("enabled").GetBoolean()));
    // 入口内容一致时不应触发重装（重复 EnsureInstalled 幂等）。
    var radarStamp = File.GetLastWriteTimeUtc(radarInstalledEntry);
    var idempotentBoot = new PluginCatalogService(bundledInstalled);
    BundledPlugins.EnsureInstalled(idempotentBoot, bundledSource);
    Check("内置刷新：入口内容一致时不重装（同版本同内容幂等）",
        File.Exists(radarInstalledEntry) && File.GetLastWriteTimeUtc(radarInstalledEntry) == radarStamp);
    // 还原原始包，避免影响后续卸载标记用例。
    File.Delete(radarZip);
    System.IO.Compression.ZipFile.CreateFromDirectory(Path.Combine(root, "plugins", "zilux2.home.radar"), radarZip, System.IO.Compression.CompressionLevel.Optimal, includeBaseDirectory: false);

    Check("内置卸载：卸载内容磁贴与胶囊成功并写入持久卸载标记",
        MutationOk(firstBoot.RemovePackage("zilux2.home.liked.netease", likedVersion))
        && MutationOk(firstBoot.RemovePackage("zilux2.desktop.capsule", capsuleVersion2))
        && firstBoot.GetRemovedPluginIds().Contains("zilux2.home.liked.netease", StringComparer.OrdinalIgnoreCase)
        && firstBoot.GetRemovedPluginIds().Contains("zilux2.desktop.capsule", StringComparer.OrdinalIgnoreCase));
    Check("内置卸载：仍被其它内容插件依赖的平台卸载被拒绝且不写卸载标记",
        !MutationOk(firstBoot.RemovePackage("zilux2.platform.netease", platformVersion))
        && firstBoot.IsPluginActive("zilux2.platform.netease")
        && !firstBoot.GetRemovedPluginIds().Contains("zilux2.platform.netease", StringComparer.OrdinalIgnoreCase)
        && SnapshotRecord(firstBoot.BuildSnapshotJson(), "zilux2.home.radar", p => p.GetProperty("enabled").GetBoolean()));

    Check("内置卸载：停用剩余平台插件后状态落盘", MutationOk(firstBoot.SetEnabled("zilux2.platform.netease", false)) && !firstBoot.IsPluginActive("zilux2.platform.netease"));
    var stateText = File.ReadAllText(Path.Combine(bundledInstalled, ".plugin-state.json"));
    using (var stateDoc = JsonDocument.Parse(stateText))
    {
        Check("内置卸载：.plugin-state.json 升至 version=2 并同时保存 disabled 与 removed",
            stateDoc.RootElement.GetProperty("version").GetInt32() == 2
            && stateDoc.RootElement.GetProperty("disabled").EnumerateArray().Any(e => e.GetString() == "zilux2.platform.netease")
            && stateDoc.RootElement.GetProperty("removed").EnumerateArray().Any(e => e.GetString() == "zilux2.home.liked.netease")
            && stateDoc.RootElement.GetProperty("removed").EnumerateArray().Any(e => e.GetString() == "zilux2.desktop.capsule"));
    }

    var secondBoot = new PluginCatalogService(bundledInstalled);
    BundledPlugins.EnsureInstalled(secondBoot, bundledSource);
    var afterSecond = secondBoot.BuildSnapshotJson();
    Check("内置卸载：重启后已卸载的内容磁贴与胶囊保持不存在（不再自动装回）",
        !SnapshotRecord(afterSecond, "zilux2.home.liked.netease", _ => true)
        && !SnapshotRecord(afterSecond, "zilux2.desktop.capsule", _ => true)
        && secondBoot.FindRuntimePackage("desktop.capsule") is null
        && !Directory.Exists(Path.Combine(bundledInstalled, "zilux2.home.liked.netease"))
        && !Directory.Exists(Path.Combine(bundledInstalled, "zilux2.desktop.capsule")));
    Check("内置卸载：重启扫描不会复活其它内置包，平台的停用状态保持不变",
        SnapshotRecord(afterSecond, "zilux2.platform.netease", p => p.GetProperty("enabled").GetBoolean() == false)
        && secondBoot.FindRuntimePackage("platform.login.netease") is null);

    Check("内置卸载：重新启用平台后可手动导入被卸载的插件包", MutationOk(secondBoot.SetEnabled("zilux2.platform.netease", true)));
    var recovery = BundledPlugins.ListBundles(bundledSource).Single(p => p.Id == "zilux2.home.liked.netease");
    Check("内置恢复拒绝非程序包路径", !MutationOk(BundledPlugins.Restore(secondBoot, "../other", "1.0.0", bundledSource)));
    var reimport = BundledPlugins.Restore(secondBoot, recovery.Id, recovery.Version, bundledSource);
    Check("内置卸载：手动导入成功、快照恢复该磁贴且卸载标记被清除",
        MutationOk(reimport)
        && SnapshotRecord(secondBoot.BuildSnapshotJson(), "zilux2.home.liked.netease", p => p.GetProperty("enabled").GetBoolean())
        && !secondBoot.GetRemovedPluginIds().Contains("zilux2.home.liked.netease", StringComparer.OrdinalIgnoreCase)
        && secondBoot.GetRemovedPluginIds().Contains("zilux2.desktop.capsule", StringComparer.OrdinalIgnoreCase));

    var thirdBoot = new PluginCatalogService(bundledInstalled);
    BundledPlugins.EnsureInstalled(thirdBoot, bundledSource);
    Check("内置卸载：恢复的插件与剩余卸载标记在新实例中保持一致（导入未被重新装回覆盖）",
        SnapshotRecord(thirdBoot.BuildSnapshotJson(), "zilux2.home.liked.netease", p => p.GetProperty("enabled").GetBoolean())
        && !SnapshotRecord(thirdBoot.BuildSnapshotJson(), "zilux2.desktop.capsule", _ => true));

    // 旧版本状态文件（v1，只有 disabled）必须兼容读取，下一次写入时升级为 v2 且不丢原停用列表。
    var legacyRoot = Path.Combine(bundledRoot, "legacy-plugins");
    Directory.CreateDirectory(legacyRoot);
    File.WriteAllText(Path.Combine(legacyRoot, ".plugin-state.json"), "{\"version\":1,\"disabled\":[\"zilux2.desktop.capsule\"]}");
    var legacy = new PluginCatalogService(legacyRoot);
    Check("内置卸载：兼容读取旧版 .plugin-state.json 的 disabled 列表与空卸载标记",
        MutationOk(legacy.ImportPackage(Path.Combine(bundledSource, "zilux2.desktop.capsule.zplug"), bundled: true))
        && !SnapshotRecord(legacy.BuildSnapshotJson(), "zilux2.desktop.capsule", p => p.GetProperty("enabled").GetBoolean())
        && legacy.GetRemovedPluginIds().Count == 0);
}
finally
{
    try { Directory.Delete(bundledRoot, recursive: true); } catch { /* best-effort cleanup */ }
}

// ---------- 6) 贡献点 → 权限：导入校验与运行时查询（FindRuntimePackage）统一执行 ----------
var permissionRoot = Path.Combine(Path.GetTempPath(), "zilux2-host-contrib-" + Guid.NewGuid().ToString("N"));
var permissionPlugins = Path.Combine(permissionRoot, "plugins");
var permissionSource = Path.Combine(permissionRoot, "src");
Directory.CreateDirectory(permissionPlugins);
Directory.CreateDirectory(permissionSource);

string ManifestJson(string id, string permissionsJson, string contributionsJson) =>
    "{\"manifestVersion\":1,\"id\":\"" + id + "\",\"version\":\"1.0.0\",\"name\":\"Contribution Fixture\",\"runtime\":\"web\",\"apiVersion\":1,\"entry\":\"entry.js\",\"permissions\":" + permissionsJson + ",\"contributions\":" + contributionsJson + "}";

string WriteSource(string folder, string id, string permissionsJson, string contributionsJson)
{
    var dir = Path.Combine(permissionSource, folder);
    Directory.CreateDirectory(dir);
    File.WriteAllText(Path.Combine(dir, "plugin.json"), ManifestJson(id, permissionsJson, contributionsJson));
    File.WriteAllText(Path.Combine(dir, "entry.js"), "export function activate() {}");
    return dir;
}

string PackSource(string folder)
{
    var zip = Path.Combine(permissionRoot, folder + ".zplug");
    ZipFile.CreateFromDirectory(Path.Combine(permissionSource, folder), zip, CompressionLevel.Optimal, includeBaseDirectory: false);
    return zip;
}

try
{
    Environment.SetEnvironmentVariable("ZILUX2_DATA_ROOT", permissionRoot);
    var permissionCatalog = new PluginCatalogService(permissionPlugins);

    var marketCatalog = new PluginCatalogService(Path.Combine(permissionRoot, "market"));
    var fixtureId = "org.example.market";
    WriteSource("market-source", fixtureId, "[]", "[\"panel\"]");
    var fixtureBytes = File.ReadAllBytes(PackSource("market-source"));
    var fixtureHash = Convert.ToHexStringLower(System.Security.Cryptography.SHA256.HashData(fixtureBytes));
    var fixture = new MarketPlugin(fixtureId, "1.0.0", "Example", "Tester", "Test", 1,
        "https://github.com/example/plugin/releases/download/v1/test.zplug", fixtureHash,
        fixtureBytes.Length, Contributions: ["panel"]);
    var indexBytes = JsonSerializer.SerializeToUtf8Bytes(new { schemaVersion = 1,
        plugins = new[] { fixture, fixture with { Id = "bad.url", Download = "http://localhost/" } } });
    using var http = new HttpClient(new FakeMarketHandler(indexBytes, fixtureBytes));
    var market = new PluginMarket(http);
    var index = await market.RefreshAsync(default);
    Check("市场索引跳过不受支持的下载地址", index.Skipped == 1 && index.Plugins.Single().Id == fixtureId);
    bool rejectedHash = false;
    try { await market.DownloadAsync(fixture with { Sha256 = new string('0', 64) }, null, default); }
    catch (InvalidDataException) { rejectedHash = true; }
    Check("市场拒绝错误摘要", rejectedHash);
    var downloaded = await market.DownloadAsync(market.Resolve(fixtureId, "1.0.0", fixtureHash), null, default);
    Check("市场安装前核对权限、版本与贡献点",
        !MutationOk(marketCatalog.ImportMarketPackage(downloaded, fixture with { Permissions = ["storage"] }))
        && !MutationOk(marketCatalog.ImportMarketPackage(downloaded, fixture with { Version = "2.0.0" }))
        && !MutationOk(marketCatalog.ImportMarketPackage(downloaded, fixture with { Contributions = [] })));
    var installedMarket = marketCatalog.ImportMarketPackage(downloaded, fixture);
    Check("市场安装经过沙箱，拒绝重复安装", MutationOk(installedMarket)
        && SnapshotRecord(installedMarket, fixtureId, item => item.GetProperty("sandboxed").GetBoolean())
        && !MutationOk(marketCatalog.ImportMarketPackage(downloaded, fixture)), installedMarket);
    var markerSource = WriteSource("marker", "org.example.marker", "[]", "[]");
    File.WriteAllText(Path.Combine(markerSource, ".zilux2-bundled"), "bundled");
    Check("拒绝包内伪造的内置信任标志", !MutationOk(marketCatalog.ImportPackage(PackSource("marker"))));

    // 官方商店条目：只接受官方仓库 packages/<id>-<version>.zplug；来源通过校验后恢复为受信任运行时。
    var officialId = "zilux2.lyric.effect.fixture";
    WriteSource("market-official-source", officialId, "[\"lyric.effect\"]", "[\"lyric.effect.fixture\"]");
    var officialBytes = File.ReadAllBytes(PackSource("market-official-source"));
    var officialHash = Convert.ToHexStringLower(System.Security.Cryptography.SHA256.HashData(officialBytes));
    var officialMarketItem = new MarketPlugin(officialId, "1.0.0", "Official Fixture", "Zilux2", "Test", 1,
        PluginMarket.OfficialDownload(officialId, "1.0.0"), officialHash, officialBytes.Length,
        License: "AGPL-3.0-only", Permissions: ["lyric.effect"], Contributions: ["lyric.effect.fixture"], Tags: ["官方"]);
    var spoofedOfficial = officialMarketItem with { Download = "https://github.com/example/fake-official.zplug" };
    var officialIndexBytes = JsonSerializer.SerializeToUtf8Bytes(new { schemaVersion = 1, plugins = new[] { officialMarketItem, spoofedOfficial } });
    using var officialHttp = new HttpClient(new FakeMarketHandler(officialIndexBytes, officialBytes));
    var officialMarket = new PluginMarket(officialHttp);
    var officialIndex = await officialMarket.RefreshAsync(default);
    Check("官方市场只接受官方仓库固定路径的官方 id，第三方地址冒充 zilux2.* 被跳过",
        officialIndex.Skipped == 1 && officialIndex.Plugins.Single().Id == officialId
        && PluginMarket.IsOfficialPackage(officialMarketItem) && !PluginMarket.IsOfficialPackage(spoofedOfficial));
    var downloadedOfficial = await officialMarket.DownloadAsync(officialMarket.Resolve(officialId, "1.0.0", officialHash), null, default);
    var installedOfficial = marketCatalog.ImportMarketPackage(downloadedOfficial, officialMarketItem);
    Check("官方插件从商店恢复后按受信任运行时加载，不再降入第三方沙箱",
        MutationOk(installedOfficial)
        && SnapshotRecord(installedOfficial, officialId, item => item.TryGetProperty("sandboxed", out var sandboxed) && !sandboxed.GetBoolean())
        && marketCatalog.FindRuntimePackage("lyric.effect.fixture")?.Id == officialId, installedOfficial);

    if (args.Contains("--live-market"))
    {
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(90));
        var live = new PluginMarket();
        var sample = (await live.RefreshAsync(timeout.Token)).Plugins.Single(p => p.Id == "com.zilux2.sample.hello");
        var package = await live.DownloadAsync(sample, (_, _) => { }, timeout.Token);
        var receipt = marketCatalog.ImportMarketPackage(package, sample);
        Check($"GitHub 市场实测 {sample.Id}@{sample.Version} ({package.Length} bytes)",
            MutationOk(receipt) && SnapshotRecord(receipt, sample.Id, item => item.GetProperty("sandboxed").GetBoolean()), receipt);
        var liveAgain = await live.RefreshAsync(timeout.Token);
        Console.WriteLine($"market live index: plugins={liveAgain.Plugins.Count} skipped={liveAgain.Skipped} ids={string.Join(",", liveAgain.Plugins.Take(6).Select(p => p.Id))}");
        var liveOfficial = liveAgain.Plugins.Single(p => p.Id == "zilux2.lyric.effect.kinetic");
        var liveOfficialPackage = await live.DownloadAsync(liveOfficial, (_, _) => { }, timeout.Token);
        var officialReceipt = marketCatalog.ImportMarketPackage(liveOfficialPackage, liveOfficial);
        Check($"GitHub 市场实测官方插件 {liveOfficial.Id}@{liveOfficial.Version} ({liveOfficialPackage.Length} bytes) 恢复为受信任运行时",
            MutationOk(officialReceipt) && SnapshotRecord(officialReceipt, liveOfficial.Id,
                item => item.TryGetProperty("sandboxed", out var sandboxed) && !sandboxed.GetBoolean()), officialReceipt);
    }

    WriteSource("capsule-no-perm", "fixture.capsule.noperm", "[\"plugin.quick\"]", "[\"desktop.capsule\"]");
    var capsuleNoPerm = permissionCatalog.ImportPackage(PackSource("capsule-no-perm"));
    Check("原生权限：声明 desktop.capsule 贡献但未声明同名权限的包导入被拒绝（带可读原因）",
        !MutationOk(capsuleNoPerm)
        && ResultMessage(capsuleNoPerm).Contains("需要声明权限 desktop.capsule", StringComparison.Ordinal)
        && !SnapshotRecord(permissionCatalog.BuildSnapshotJson(), "fixture.capsule.noperm", _ => true)
        && !Directory.Exists(Path.Combine(permissionPlugins, "fixture.capsule.noperm")),
        capsuleNoPerm);

    WriteSource("wallpaper-no-perm", "fixture.wallpaper.noperm", "[\"ui.actions\"]", "[\"wallpaper.desktop\"]");
    var wallpaperNoPerm = permissionCatalog.ImportPackage(PackSource("wallpaper-no-perm"));
    Check("原生权限：声明 wallpaper.desktop 贡献但缺少 desktop.wallpaper 权限的包导入被拒绝",
        !MutationOk(wallpaperNoPerm)
        && ResultMessage(wallpaperNoPerm).Contains("需要声明权限 desktop.wallpaper", StringComparison.Ordinal)
        && !Directory.Exists(Path.Combine(permissionPlugins, "fixture.wallpaper.noperm"))
        && permissionCatalog.FindRuntimePackage("wallpaper.desktop") is null,
        wallpaperNoPerm);

    Check("贡献点权限表：feature.* 同名校验，ui.rail.* / ui.quick.* 需要 ui.rail / ui.quick 权限",
        PluginContributions.RequiredPermission("feature.airplay") == "feature.airplay"
        && PluginContributions.RequiredPermission("feature.remote") == "feature.remote"
        && PluginContributions.RequiredPermission("feature.wallpaper") == "feature.wallpaper"
        && PluginContributions.RequiredPermission("ui.rail.airplay") == "ui.rail"
        && PluginContributions.RequiredPermission("ui.quick.airplay") == "ui.quick");

    WriteSource("airplay-no-perm", "fixture.airplay.noperm", "[\"ui.rail\"]", "[\"feature.airplay\",\"ui.rail.airplay\"]");
    var airplayNoPerm = permissionCatalog.ImportPackage(PackSource("airplay-no-perm"));
    Check("功能插件权限：声明 feature.airplay 贡献但缺少 feature.airplay 权限的包导入被拒绝",
        !MutationOk(airplayNoPerm)
        && ResultMessage(airplayNoPerm).Contains("需要声明权限 feature.airplay", StringComparison.Ordinal)
        && permissionCatalog.FindRuntimePackage("feature.airplay") is null
        && !Directory.Exists(Path.Combine(permissionPlugins, "fixture.airplay.noperm")),
        airplayNoPerm);

    WriteSource("rail-no-perm", "fixture.rail.noperm", "[\"plugin.settings\"]", "[\"ui.rail.airplay\"]");
    var railNoPerm = permissionCatalog.ImportPackage(PackSource("rail-no-perm"));
    Check("界面槽位权限：声明 ui.rail.* 贡献但缺少 ui.rail 权限的包导入被拒绝",
        !MutationOk(railNoPerm)
        && ResultMessage(railNoPerm).Contains("需要声明权限 ui.rail", StringComparison.Ordinal),
        railNoPerm);

    // 正例：功能插件 + 界面槽位贡献声明与权限匹配后可通过导入，FindRuntimePackage 按贡献点能找到它。
    WriteSource("feature-ok", "fixture.feature.ok", "[\"feature.remote\",\"ui.rail\",\"ui.quick\"]", "[\"feature.remote\",\"ui.rail.demo\",\"ui.quick.airplay\"]");
    var featureOk = permissionCatalog.ImportPackage(PackSource("feature-ok"));
    Check("功能插件权限：feature.* / ui.rail.* / ui.quick.* 贡献与权限匹配时可导入并被 FindRuntimePackage 解析",
        MutationOk(featureOk)
        && permissionCatalog.FindRuntimePackage("feature.remote")?.Id == "fixture.feature.ok"
        && permissionCatalog.FindRuntimePackage("ui.rail.demo")?.Id == "fixture.feature.ok"
        && permissionCatalog.FindRuntimePackage("ui.quick.airplay")?.Id == "fixture.feature.ok"
        && SnapshotRecord(permissionCatalog.BuildSnapshotJson(), "fixture.feature.ok", item => item.GetProperty("enabled").GetBoolean()),
        featureOk);

    // webEntry：entry 是 HTML 场景页（桌面壁纸）、webEntry 是主页面激活模块时，统一运行时按 webEntry 下发入口源码。
    var webEntrySourceDir = Path.Combine(permissionSource, "webentry-ok");
    Directory.CreateDirectory(webEntrySourceDir);
    File.WriteAllText(Path.Combine(webEntrySourceDir, "plugin.json"),
        "{\"manifestVersion\":1,\"id\":\"fixture.webentry.ok\",\"version\":\"1.0.0\",\"name\":\"WebEntry Fixture\",\"runtime\":\"web\",\"apiVersion\":1,\"entry\":\"scene.html\",\"webEntry\":\"entry.js\",\"permissions\":[\"feature.airplay\"],\"contributions\":[\"feature.airplay\"]}");
    File.WriteAllText(Path.Combine(webEntrySourceDir, "scene.html"), "<!doctype html><title>scene</title>");
    File.WriteAllText(Path.Combine(webEntrySourceDir, "entry.js"), "export function activate(ctx) {}");
    var webEntryImport = permissionCatalog.ImportPackage(PackSource("webentry-ok"));
    Check("webEntry：HTML 场景入口 + JS 激活模块的包可导入，FindRuntimePackage 按场景入口解析，快照下发 webEntry 源码",
        MutationOk(webEntryImport)
        && permissionCatalog.FindRuntimePackage("feature.airplay")?.Id == "fixture.webentry.ok"
        && permissionCatalog.FindRuntimePackage("feature.airplay")?.Entry == "scene.html"
        && SnapshotRecord(permissionCatalog.BuildSnapshotJson(), "fixture.webentry.ok", item =>
            item.TryGetProperty("entrySource", out var source) && source.GetString()!.Contains("function activate")),
        webEntryImport);

    // webEntry 指向目录外 / 非 JS 的清单必须被拒绝。
    var badWebEntryDir = Path.Combine(permissionSource, "webentry-bad");
    Directory.CreateDirectory(badWebEntryDir);
    File.WriteAllText(Path.Combine(badWebEntryDir, "plugin.json"),
        "{\"manifestVersion\":1,\"id\":\"fixture.webentry.bad\",\"version\":\"1.0.0\",\"name\":\"Bad WebEntry\",\"runtime\":\"web\",\"apiVersion\":1,\"entry\":\"scene.html\",\"webEntry\":\"../escape.js\",\"permissions\":[],\"contributions\":[]}");
    File.WriteAllText(Path.Combine(badWebEntryDir, "scene.html"), "<!doctype html>");
    var badWebEntry = permissionCatalog.ImportPackage(PackSource("webentry-bad"));
    Check("webEntry：越出插件目录的网页入口在导入时被拒绝",
        !MutationOk(badWebEntry) && ResultMessage(badWebEntry).Contains("webEntry", StringComparison.OrdinalIgnoreCase),
        badWebEntry);

    WriteSource("tile-no-perm", "fixture.tile.noperm", "[\"ui.actions\"]", "[\"home.tile.hello\"]");
    WriteSource("login-no-perm", "fixture.login.noperm", "[\"ui.actions\"]", "[\"platform.login.fixture\"]");
    WriteSource("api-no-perm", "fixture.api.noperm", "[\"platform.provide\"]", "[\"platform.api.fixture\"]");
    var tileNoPerm = permissionCatalog.ImportPackage(PackSource("tile-no-perm"));
    var loginNoPerm = permissionCatalog.ImportPackage(PackSource("login-no-perm"));
    var apiNoPerm = permissionCatalog.ImportPackage(PackSource("api-no-perm"));
    Check("贡献点权限表同样覆盖 home.tile.* → home.tile、platform.login.* → platform.login、platform.api.* → platform.api",
        !MutationOk(tileNoPerm) && ResultMessage(tileNoPerm).Contains("需要声明权限 home.tile", StringComparison.Ordinal)
        && !MutationOk(loginNoPerm) && ResultMessage(loginNoPerm).Contains("需要声明权限 platform.login", StringComparison.Ordinal)
        && !MutationOk(apiNoPerm) && ResultMessage(apiNoPerm).Contains("需要声明权限 platform.api", StringComparison.Ordinal),
        string.Join(" | ", new[] { tileNoPerm, loginNoPerm, apiNoPerm }));

    // 正例：同时声明贡献与权限的原生贡献包可以导入、解析、启停；随后直接在磁盘上删掉权限声明，
    // 不重启、不重建 catalog，再次查询必须立刻失效（证明 FindRuntimePackage 自己在执行权限校验）。
    WriteSource("capsule-ok", "fixture.capsule.ok", "[\"desktop.capsule\",\"plugin.quick\"]", "[\"desktop.capsule\"]");
    var capsuleOk = permissionCatalog.ImportPackage(PackSource("capsule-ok"));
    var installedCapsuleManifest = Path.Combine(permissionPlugins, "fixture.capsule.ok", "1.0.0", "plugin.json");
    Check("原生权限：声明 desktop.capsule 权限的胶囊包可正常导入并被 FindRuntimePackage 解析",
        MutationOk(capsuleOk)
        && permissionCatalog.FindRuntimePackage("desktop.capsule")?.Id == "fixture.capsule.ok"
        && SnapshotRecord(permissionCatalog.BuildSnapshotJson(), "fixture.capsule.ok", p => p.GetProperty("enabled").GetBoolean()),
        capsuleOk);

    File.WriteAllText(installedCapsuleManifest, ManifestJson("fixture.capsule.ok", "[\"plugin.quick\"]", "[\"desktop.capsule\"]"));
    var capsuleTampered = permissionCatalog.FindRuntimePackage("desktop.capsule");
    Check("原生权限：绕过导入后缺少 desktop.capsule 权限的包不再被枚举/激活，FindRuntimePackage 立即返回 null",
        capsuleTampered is null
        && !permissionCatalog.IsPluginActive("fixture.capsule.ok")
        && !SnapshotRecord(permissionCatalog.BuildSnapshotJson(), "fixture.capsule.ok", _ => true));

    File.WriteAllText(installedCapsuleManifest, ManifestJson("fixture.capsule.ok", "[\"desktop.capsule\",\"plugin.quick\"]", "[\"desktop.capsule\"]"));
    Check("原生权限：权限恢复后胶囊贡献重新可解析，且仍受启停门控",
        permissionCatalog.FindRuntimePackage("desktop.capsule")?.Id == "fixture.capsule.ok"
        && MutationOk(permissionCatalog.SetEnabled("fixture.capsule.ok", false))
        && permissionCatalog.FindRuntimePackage("desktop.capsule") is null
        && MutationOk(permissionCatalog.SetEnabled("fixture.capsule.ok", true))
        && permissionCatalog.FindRuntimePackage("desktop.capsule")?.Id == "fixture.capsule.ok");

    WriteSource("wallpaper-ok", "fixture.wallpaper.ok", "[\"desktop.wallpaper\"]", "[\"wallpaper.desktop\"]");
    var wallpaperOk = permissionCatalog.ImportPackage(PackSource("wallpaper-ok"));
    var installedWallpaperManifest = Path.Combine(permissionPlugins, "fixture.wallpaper.ok", "1.0.0", "plugin.json");
    Check("原生权限：声明 desktop.wallpaper 权限的壁纸包可被 FindRuntimePackage(\"wallpaper.desktop\") 解析",
        MutationOk(wallpaperOk) && permissionCatalog.FindRuntimePackage("wallpaper.desktop")?.Id == "fixture.wallpaper.ok",
        wallpaperOk);
    File.WriteAllText(installedWallpaperManifest, ManifestJson("fixture.wallpaper.ok", "[]", "[\"wallpaper.desktop\"]"));
    Check("原生权限：缺少 desktop.wallpaper 权限的壁纸包在运行时查询点同样被拒绝",
        permissionCatalog.FindRuntimePackage("wallpaper.desktop") is null
        && !permissionCatalog.IsPluginActive("fixture.wallpaper.ok")
        && !SnapshotRecord(permissionCatalog.BuildSnapshotJson(), "fixture.wallpaper.ok", _ => true));

    // ---------- 7) 第三方隔离：官方命名空间保留、来源标记、桥接令牌 ----------
    WriteSource("fake-official", "zilux2.fake.official", "[\"home.tile\"]", "[\"home.tile\"]");
    var fakeOfficial = permissionCatalog.ImportPackage(PackSource("fake-official"));
    Check("隔离来源：用户导入的包不能占用 zilux2.* 官方保留命名空间",
        !MutationOk(fakeOfficial)
        && ResultMessage(fakeOfficial).Contains("保留命名空间", StringComparison.Ordinal)
        && !SnapshotRecord(permissionCatalog.BuildSnapshotJson(), "zilux2.fake.official", _ => true),
        fakeOfficial);
    WriteSource("third-party-ok", "com.example.tile", "[\"home.tile\"]", "[\"home.tile.hello\"]");
    var thirdParty = permissionCatalog.ImportPackage(PackSource("third-party-ok"));
    var thirdSnapshot = permissionCatalog.BuildSnapshotJson();
    Check("隔离来源：用户导入的第三方包被标记 sandboxed=true 且快照带独立桥接令牌",
        MutationOk(thirdParty)
        && SnapshotRecord(thirdSnapshot, "com.example.tile", p => p.GetProperty("sandboxed").GetBoolean() && p.GetProperty("bridgeToken").GetString()!.Length >= 24)
        && thirdSnapshot.Contains("\"sandboxed\":true", StringComparison.Ordinal),
        thirdParty);
    WriteSource("capsule-trusted", "fixture.capsule.trusted", "[\"desktop.capsule\",\"plugin.quick\"]", "[\"desktop.capsule\"]");
    permissionCatalog.ImportPackage(PackSource("capsule-trusted"), bundled: true);
    var trustedSnapshot = permissionCatalog.BuildSnapshotJson();
    Check("隔离来源：受信任 bundled 通道导入的包标记 sandboxed=false，与第三方来源严格区分",
        SnapshotRecord(trustedSnapshot, "fixture.capsule.trusted", p => p.GetProperty("sandboxed").GetBoolean() == false)
        && trustedSnapshot.Contains("\"sandboxed\":false", StringComparison.Ordinal));

    const string effectId = "zilux2.lyric.effect.text";
    WriteSource("lyric-text", effectId, "[\"lyric.effect\"]", "[\"lyric.effect.text\"]");
    permissionCatalog.ImportPackage(PackSource("lyric-text"), bundled: true);
    var desktopEffects = permissionCatalog.BuildSnapshotJson(backgroundLyrics: true);
    Check("桌面背景歌词 / 手机遥控舞台：内置歌词效果下发贡献、依赖与入口源码，仍不传桥接令牌和其它插件实现",
        SnapshotRecord(desktopEffects, effectId, item => !item.GetProperty("sandboxed").GetBoolean()
            && item.GetProperty("contributions")[0].GetString() == "lyric.effect.text"
            && item.GetProperty("entrySource").GetString()!.Length > 0)
        && SnapshotRecord(desktopEffects, "fixture.capsule.trusted", item => !item.TryGetProperty("contributions", out _) && !item.TryGetProperty("entrySource", out _))
        && SnapshotRecord(desktopEffects, "com.example.tile", item => !item.TryGetProperty("entrySource", out _))
        && !desktopEffects.Contains("\"bridgeToken\""));
    permissionCatalog.SetEnabled(effectId, false);
    Check("桌面背景歌词：停用效果后不再发布该贡献与入口源码",
        SnapshotRecord(permissionCatalog.BuildSnapshotJson(backgroundLyrics: true), effectId,
            item => !item.GetProperty("enabled").GetBoolean() && !item.TryGetProperty("contributions", out _) && !item.TryGetProperty("entrySource", out _)));
    permissionCatalog.SetEnabled(effectId, true);
    Check("桌面背景歌词：重新启用后恢复效果与入口源码",
        SnapshotRecord(permissionCatalog.BuildSnapshotJson(backgroundLyrics: true), effectId,
            item => item.GetProperty("contributions")[0].GetString() == "lyric.effect.text"
                && item.GetProperty("entrySource").GetString()!.Length > 0));

    // 桥接令牌：宿主为每个插件签发独立随机令牌，快照只下发一次；缺失或伪造令牌在策略鉴权之前即被拒绝。
    var callerId = "zilux2.home.liked.netease";
    var issuedToken = permissionCatalog.GetOrCreateBridgeToken(callerId);
    Check("通道绑定：同一插件 id 重复取令牌保持稳定，不同插件令牌互不相同",
        issuedToken.Length >= 24 && permissionCatalog.GetOrCreateBridgeToken(callerId) == issuedToken
        && permissionCatalog.GetOrCreateBridgeToken("com.example.tile") != issuedToken
        && permissionCatalog.ValidateBridgeToken(callerId, issuedToken));
    var broker = new PluginPlatformBroker(permissionCatalog);
    async Task<string> CallBroker(string? token)
    {
        var tokenJson = token is null ? string.Empty : ",\"bridgeToken\":\"" + token + "\"";
        using var doc = JsonDocument.Parse(
            "{\"v\":1,\"type\":\"pluginPlatform\",\"action\":\"call\",\"requestId\":\"r1\",\"pluginId\":\"" + callerId + "\"" + tokenJson
            + ",\"platform\":\"netease\",\"api\":\"library\",\"op\":\"overview\",\"params\":{}}");
        return await broker.HandleAsync(doc.RootElement);
    }
    var noTokenResult = await CallBroker(null);
    var forgedResult = await CallBroker("forged-token-not-issued-by-host");
    var otherPluginTokenResult = await CallBroker(permissionCatalog.GetOrCreateBridgeToken("com.example.tile"));
    Check("通道绑定：broker 拒绝缺失、伪造或借用其它插件令牌的调用（plugin-channel-unauthorized）",
        noTokenResult.Contains("\"code\":\"plugin-channel-unauthorized\"", StringComparison.Ordinal)
        && forgedResult.Contains("\"code\":\"plugin-channel-unauthorized\"", StringComparison.Ordinal)
        && otherPluginTokenResult.Contains("\"code\":\"plugin-channel-unauthorized\"", StringComparison.Ordinal),
        noTokenResult + " | " + forgedResult + " | " + otherPluginTokenResult);
    var validTokenResult = await CallBroker(issuedToken);
    Check("通道绑定：合法令牌通过通道认证，后续仍由策略层按已安装/启用/权限规则裁决",
        !validTokenResult.Contains("plugin-channel-unauthorized", StringComparison.Ordinal),
        validTokenResult);
}
finally
{
    try { Directory.Delete(permissionRoot, recursive: true); } catch { /* best-effort cleanup */ }
}

Console.WriteLine();
Console.WriteLine($"passed={passed} failed={failed.Count}");
if (failed.Count > 0)
{
    foreach (var item in failed) Console.WriteLine("  FAILED: " + item);
    return 1;
}
return 0;

sealed class FakeMarketHandler(byte[] index, byte[] package) : HttpMessageHandler
{
    protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken token) =>
        Task.FromResult(new HttpResponseMessage
        {
            Content = new ByteArrayContent(request.RequestUri!.AbsolutePath.EndsWith("index.json") ? index : package)
        });
}
