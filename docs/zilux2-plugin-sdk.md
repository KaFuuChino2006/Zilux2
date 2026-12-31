# Zilux2 插件 SDK 与插件清单契约

本文档对应 2026-12 的插件化改造与复核整改：Web 插件（`runtime: "web"`、`apiVersion: 1`）的入口模块统一导出 `activate(ctx)`，由 `web/src/core/pluginActivation.ts` 在页面内装载、按依赖顺序激活、停用与清理。歌词效果插件（`lyric.effect.*`）与动态桌面壁纸（`wallpaper.desktop`）由各自专用运行时装载，不走通用激活层。

## 1. 插件包与清单

- 插件包后缀 `.zplug`，本质是 zip：根目录放 `plugin.json` 与 `entry.js`（入口文件名由清单 `entry` 指定）。
- 应用启动时，`BundledPlugins.EnsureInstalled` 会扫描安装目录下的 `plugins\*.zplug`：同 `id@version` 已安装则跳过；同 `id` 的更新版本自动安装（旧版本目录不主动删除，宿主取最新版本）。随构建分发的官方包：平台插件为 `1.5.0`，首页内容插件为 `2.2.0`，桌面胶囊为 `2.0.0`，投送 / 手机遥控为 `1.0.0`，动态壁纸为 `2.0.0`。14 个首页内容插件与原版首页模块一一对应，每个插件自带「原版磁贴」与「简约」两套主题。
- **内置插件可被真正卸载**：在插件管理里卸载任意已安装插件（`removePackage`）时，宿主除了删除安装目录、清理凭据（`PluginCredentialVault.Purge`），还会把插件 id 写进安装目录的 `.plugin-state.json` 的 `removed` 数组。之后每次启动扫描内置包都会跳过这些 id，不会自动装回。把该插件的 `.zplug` 重新手动导入（安装成功）会从 `removed` 中移除标记，快照恢复该插件。仍被其它插件依赖的平台插件不能直接卸载，需先停用/卸载依赖它的插件。内置包的 `.zplug` 源文件不会被删，用户始终可以手动重新导入恢复。
- 官方源码由构建流程生成并打包：`web/scripts/build-official-plugins.mjs` 生成 5 个平台插件（`zilux2.platform.{netease,qq,kugou,soda,local}`，`1.5.0`，自带登录面板 `definition.login(host)`）和 14 个首页内容插件（今日推荐、私人雷达、四平台收藏、最近播放、汽水音乐、三平台推荐、三个歌单组，`2.2.0`）；`web/scripts/generate-lyric-effect-plugins.mjs` 生成歌词效果清单与入口，`package-lyric-effect-plugins.ps1` 把入口 chunk 及其可达 CSS 内联进 `.zplug` 的 `entry.js`（当前启用 18 个效果，其中 `kinetic` `1.10.0`、`inkflight` `1.8.0`，其余为 `1.2.0`）；`package-feature-plugins.ps1` 打包投送、桌面胶囊、手机遥控与动态壁纸。当前 `dist/plugins` 共 41 个 `.zplug`（20 个官方运行时包 + 3 个独立功能插件 + 18 个歌词效果）。

最小清单：

```json
{
  "manifestVersion": 1,
  "id": "zilux2.example.hello",
  "name": "示例插件",
  "version": "1.0.0",
  "author": "Your Name",
  "description": "示例说明",
  "apiVersion": 1,
  "runtime": "web",
  "entry": "entry.js",
  "permissions": ["home.tile", "platform.call"],
  "contributions": ["home.tile.hello"],
  "dependencies": { "zilux2.platform.netease": ">=1.0.0" },
  "tags": ["example"]
}
```

入口必须自包含（官方插件的 `entry.js` 不 import 外部文件，直接用 DOM 与 `ctx`）。如需拆文件，激活层会把 `'./xxx'` 相对导入重写到 `/assets/` 下，但需自行提供对应资源。

### 依赖与版本约束

`dependencies` 可选，最多 32 项；键是插件 id（`^[A-Za-z0-9._-]+$`），值是版本约束。规则实现在宿主 `PluginDependencyRules.cs` 与前端 `pluginDependencies.ts`，两侧同语义：

- 版本号是 `x` / `x.y` / `x.y.z` / `x.y.z.w` 数字段；
- 约束支持 `^`、`~`、`>=`、`<=`、`>`、`<`、`=`，空格并列表示同时满足，`||` 表示任选其一；
- 安装、启用、激活与平台鉴权都会做闭环检查：缺插件、版本不满足、自依赖或成环都会被拒绝（安装返回错误；激活进入失败列表，不抛到页面）；
- 停用/卸载一个插件时，`PluginCatalogService` 会按反向依赖级联停用所有依赖它的插件；重新启用只恢复该插件自身，依赖者需要自己启用（或再次手动开）；
- 激活按拓扑顺序进行：先激活依赖，再激活依赖者。依赖者被停用或重装时，提供者保持运行；提供者停用会先停用依赖者。

## 2. 贡献点与权限

| 插件类型 | 典型 `permissions` | `contributions` | 说明 |
|---|---|---|---|
| 平台插件（登录 + API） | `platform.login`、`platform.api`、`platform.provide`、`platform.call`（本地曲库无需登录，不含 `platform.call`） | `platform.login.<platform>`、`platform.api.<platform>` | 清单 `platform` 段声明本平台可用的 ops（方法、宿主回环路径、登录方式要求）；插件在 `ctx.platform.provide(definition)` 的定义里自带登录面板 `login(host)`（模块自管：二维码 / 轮询 / 本机 QQ 快捷登录 / 粘贴 Cookie / 客户端导入 / 退出都在插件里，只经 `ctx.platform.call` 调自己声明的 `auth.*` 接口）；宿主登录浮层只提供外壳（平台列表 + 面板容器 + 账号状态端口），见「平台登录面板（模块自管）」 |
| 首页内容磁贴 | `platform.call`、`home.tile`、`ui.actions` | `home.tile.<tileId>`（或 `home.tile`） | 清单 `dependencies` 依赖对应平台插件；通过 `ctx.platform.call(...)` 取数，不接触任何凭据 |
| 便捷设置扩展 | 按实际注册能力声明，如 `plugin.settings`、`plugin.quick` | 无需额外贡献点 | `ctx.quick.toggle()` / `ctx.quick.page()` 运行时注册（分别校验 `plugin.quick`） |
| 功能插件：桌面胶囊 | `desktop.capsule`、`plugin.settings` | `desktop.capsule` | 宿主桌面 OSD 是否运行跟随该插件安装/启用状态（`OsdEffectiveEnabled = 用户总开关 && 胶囊插件已安装且启用`）；声明 `desktop.capsule` 贡献点时必须同时声明同名权限。`zilux2.desktop.capsule` 自带「设置 → 桌面胶囊」页（`ctx.settings.page` + 自定义渲染，经 `ctx.host.invoke('capsule', ...)` 读写宿主 osd 设置），停用/卸载后胶囊立即收起、设置页随注册注销消失 |
| 功能插件：投送（AirPlay） | `feature.airplay`、`ui.rail`、`ui.quick` | `feature.airplay`、`ui.rail.airplay`、`ui.quick.airplay` | `zilux2.airplay`：插件自己渲染导航栏「投送」浮层入口与快捷设置「投送」页签（不单独占设置页）；宿主只在 `feature.airplay` 贡献点可用时才接受投送消息/端口调用，停用时断开已有投送 |
| 功能插件：手机遥控 | `feature.remote`、`plugin.settings` | `feature.remote` | `zilux2.remote`：自带「设置 → 手机遥控」页（开关、控制链接、端口、状态，轮询 `ctx.host.invoke('remote', 'status')`）；插件停用/卸载后宿主立即停止监听端口 |
| 功能插件：动态壁纸 | `feature.wallpaper`、`desktop.wallpaper`、`ui.rail`、`plugin.settings`、`ui.actions` | `feature.wallpaper`、`wallpaper.desktop`、`ui.rail.wallpapers` | `zilux2.wallpaper`：软件内壁纸层（`#wallpaper-root`）、导航栏「动态壁纸」整页（`ctx.ui.rail({ kind: 'page' })`）、「设置 → 动态壁纸」页都随插件启停；`entry` 是桌面层场景页 `desktop-wallpaper.html`，`webEntry: "entry.js"` 是主页面激活模块；旧独立包 `zilux2.wallpaper.desktop` 已并入并被宿主清理 |
| 歌词效果 | `lyric.effect` | `lyric.effect.<id>` | 专用运行时（不走通用激活层）：入口从插件包自己的 `entry.js` 装载，静态 import 舞台实现与设置面板并 `registerLyricEffect({ id, label, hint, order, settings?, hooks?, create })`；`settings: { action, hint, open }` 是「效果设置」入口，由插件登记，内核只读注册表调用 `open()`。效果差异（`hooks: LyricEffectHooks`，见 `lyricEffectRegistry.ts`：`timed` 不用 setSong 由 `onFrame` 每帧驱动、`onTheme` / `onFont` / `onTextSettings` / `onSharedStyle` / `onSpectrum` / `onPalette` / `onLineChange`、`stageGroup` 共用舞台（拼合/文闪/重合）、`extraClasses` 根类名、`pairedLayout` 封面在左、`infiniteClosingCredits`、`transparency` 透明背景）也全部由效果入口登记；`lyrics.ts` 只按钩子能力调用，不再出现任何具体效果名，透明效果名单（`transparencyEffectIds()`）与直播输出的按效果键列表也从注册表派生 |

### 贡献点与权限配套（导入、运行时查询、独立校验三层一致）

核心与原生贡献点不是只写 `contributions` 就生效：每个贡献点都有配套权限，宿主、前端运行时和独立校验器执行同一张表：

| `contributions` | `permissions` 必须包含 |
|---|---|
| `desktop.capsule`（精确） | `desktop.capsule` |
| `wallpaper.desktop`（精确） | `desktop.wallpaper` |
| `feature.airplay` / `feature.remote` / `feature.wallpaper`（精确） | 同名权限（宿主功能端口与宿主服务的门禁） |
| `ui.rail.<id>`（前缀） | `ui.rail`（`ctx.ui.rail()`） |
| `ui.quick.<key>`（前缀） | `ui.quick`（`ctx.ui.quickTab()`） |
| `home.tile.<tileId>`（前缀） | `home.tile` |
| `platform.login.<platform>`（前缀） | `platform.login` |
| `platform.api.<platform>`（前缀） | `platform.api` |
| `lyric.effect.<id>`（前缀） | `lyric.effect` |

- 宿主 `PluginContributions.PermissionRules`（`src/Zilux2/PluginCatalogService.cs`）：`TryParseManifest` 在导入和扫描已安装包时调用 `FirstPermissionError`，缺权限时返回「插件贡献点 X 需要声明权限 Y。」——导入失败，扫描目录时该包不被枚举；`FindRuntimePackage` 在返回原生插件入口前再用 `Allows` 复核一次。`WebViewHost.FindPluginContribution` 到 `MainWindow` 的胶囊 OSD 门控、壁纸桌面宿主/页面入口查询全部走 `FindRuntimePackage`，因此即使有人手工改磁盘上的 `plugin.json` 删掉权限，运行时也拿不到原生入口。
- 前端 `CONTRIBUTION_PERMISSION_RULES` / `pluginAllowsContribution`（`web/src/core/pluginRuntime.ts`）：`hasPluginContribution` 与 `lyricEffectContributions` 同样要求贡献点与对应权限同时满足，缺权限的歌词/壁纸/胶囊贡献点不会被前端专用运行时采用。
- 独立校验器 `scripts/validate-plugin.mjs` 导出 `CONTRIBUTION_PERMISSION_RULES` / `requiredContributionPermission`，与宿主同表；缺失时报错「contribution「X」需要 permissions 中包含 Y（宿主与运行时都按贡献点校验权限）。」
- 未列入表内的自定义贡献点仍按清单声明处理，不受此表额外限制；贡献点与权限匹配不区分大小写，前缀规则要求前缀后至少还有一段名称。

### 能力权限的运行时边界（`web/src/core/pluginActivation.ts`）

清单的 `permissions` 不再只是展示：每当插件调用受控能力时，前端运行时都用该插件**已启用清单**里的权限做精确匹配（`*` 通配只适用于宿主的平台策略，不适用于前端受控能力），未声明就抛出 `PluginPermissionError`，错误信息为「插件「名称」未声明权限 X，不能调用 Y。请在 plugin.json 的 permissions 中添加 X 后重新导入插件。」此时不会产生任何注册、存储写入或动作副作用。

| 受控能力（`ctx.*`） | 需要的 `permissions` |
|---|---|
| `ctx.settings.get / set / toggle / page / onChanged` | `plugin.settings` |
| `ctx.quick.toggle / page / refresh` | `plugin.quick` |
| `ctx.home.registerTile / refreshTiles` | `home.tile`（`registerTile` 还要求 `contributions` 含 `home.tile.<tileId>` 或 `home.tile`） |
| `ctx.actions.playTracks / openLogin / openSettings / openQuick / focusSearch / toast / onAuthChange` | `ui.actions` |
| `ctx.storage.get / set / remove` | `plugin.storage` |
| `ctx.platform.call` | `platform.call`（前端先校验；进入宿主后 `PluginPlatformPolicy.Authorize` 再按第 6 条复验） |
| `ctx.platform.provide` | `platform.provide`（另需贡献 `platform.login.<id>` / `platform.api.<id>` / `platform.<id>` / `platform.login` 之一） |

基础上下文 `ctx.plugin`、`ctx.isActive`、`ctx.onCleanup` 以及 `ctx.platform` 的只读查询（`platforms / enabled / callable / displayName / onChanged / subscribeAvailability`）不需要额外声明。插件停用/卸载时注册的设置、磁贴与平台定义全部回滚，清理函数逆序执行，`ctx.isActive()` 变为 `false`；依赖者先于提供者停用。官方平台插件自带登录面板，清单声明 `platform.login / platform.api / platform.call / platform.provide`（本地曲库无需登录，不含 `platform.call`），官方内容磁贴声明 `home.tile / platform.call / ui.actions` 等，`web/tests/pluginPermissions.test.cjs` 与 `tests/host-rules` 都会核对这些声明。

### 平台接口的宿主校验（`PluginPlatformPolicy.Authorize` + `PluginPlatformBroker`）

平台接口表的声明与实现都归平台插件所有，宿主没有写死的平台白名单。一次 `ctx.platform.call(platform, api, op, params)` 进入宿主后按顺序校验：

1. 调用方插件存在，运行时为 `web`、`apiVersion` 为 1；
2. 调用方已启用且依赖闭环满足，否则 `plugin-disabled`；
3. 存在清单含 `platform` 段且贡献 `platform.login.<platform>` 的提供方，否则 `platform-unavailable`；
4. 提供方已启用且依赖闭环满足，否则 `plugin-disabled`；
5. 调用方不是提供方自身时，必须声明 `platform.call`（或 `*` / `platform.*`），否则 `permission-denied`；
6. `api.op` 必须列在提供方清单的 `platform.ops` 中，否则 `unsupported-op`；
7. 非提供方自身调用 `auth.*` 时只允许 `auth.status`（只读、不含凭据），登录/校验/退出等 `auth.qr`、`auth.loginStatus`、`auth.web`、`auth.verify`、`auth.logout` 只能由平台插件自己发起，否则 `permission-denied`；
8. 数据接口（非 `auth`）要求提供方贡献 `platform.api.<platform>` 且在其 `platform.apis` 中声明了该 api，否则 `unsupported-api`；
9. 若 op 要求了登录方式（`platform.ops.<api>.<op>.auth` 不是 `session`），该方式必须已写在提供方的 `platform.auth.methods` 中，否则 `login-method-undeclared`。允许的登录方式为 `qr`、`web`、`cookie`、`none`；数据接口 op 的 `auth` 只能是 `session`。

通过后，Broker 按该 op 声明的方法与路径，用宿主回环令牌访问本机 `LocalMusicServer` 并原样回传 JSON；默认超时 34 秒，本机 QQ 快捷登录 `/api/account/login/quick` 2 分钟，`/api/account/quick-account` 与 `/api/account/login/qr` 60 秒，网页登录路径 `/api/account/login/web` 为 11 分钟。提供方被停用、卸载或版本/依赖不满足时，调用立即在策略层被拒绝，不会触达本机接口。

清单 op 可再声明 `body: ["参数名", ...]`（仅 POST，≤8 个、参数名须为字母/数字/下划线）：列出的参数由 Broker 写进 JSON 请求体（`source` 仍由网关按平台填）而不是查询串，敏感参数（例如粘贴导入的 `cookie`）因此不会出现在 URL 里。宿主 `PluginPlatformPolicy.TryParse`、Broker 与独立校验器 `scripts/validate-plugin.mjs` 都按同一规则校验。

### 平台登录面板（模块自管，`definition.login(host)`）

平台登录是平台插件自己的模块：登录面板的 DOM、二维码、轮询、扫码渠道切换、本机 QQ 快捷登录、粘贴 Cookie、汽水客户端导入与退出登录全部写在平台插件的 `entry.js` 里（官方源码见 `web/scripts/platformLoginPanel.js`，由 `build-official-plugins.mjs` 原样嵌入各平台入口）。内核 `web/src/ui/app.ts` 的 `openLogin` 只提供外壳（标题 / 关闭 / 平台列表 / 面板容器），不再认识任何具体平台的登录界面。

```js
export function activate(ctx) {
  ctx.platform.provide({
    id: 'netease', name: '网易云音乐', apis: ['auth', 'library', 'discover'], auth: { methods: ['qr', 'web'] }, ops: OPS,
    // 模块自管登录面板：内核只调用它并把整个面板挂进登录浮层
    login(host) { return { root, dispose }; },
  });
}
```

`host`（`PlatformLoginHost`）是内核交给面板的端口：`source / pluginId / name / shortName`、`account()`（当前账号快照：`loggedIn / nickname / avatarDataUrl / vip / userId / expired / reason`）、`refreshAccounts()`（登录/退出后让内核重新拉取账号快照并刷新依赖账号的界面）、`onAccountChanged(listener)`（订阅账号态变化，返回取消订阅）、`drawQr(canvas, content)`（统一尺寸与配色地画二维码）、`toast(text, kind)`、`close()`（关闭登录浮层）。

- 登录浮层与首页账号门卫只列「已启用且提供了 `login(host)` 的平台插件」（`platformLoginProviders()`）；平台插件停用 / 卸载后 `provide()` 被撤销，平台即从登录入口消失，`openLogin(source)` 会提示「…的登录插件未启用」。面板里的按钮只通过 `ctx.platform.call(平台, 'auth', op, params, { timeoutMs })` 调用本插件自己声明的 `auth.*` 接口（因此清单必须声明 `platform.call`）。
- 账号态变化（登录成功 / 退出 / 失效）时内核会重绘平台列表并重新挂载当前面板；面板据 `host.account()` 渲染「已登录」卡片与「退出登录」按钮。
- 官方平台插件声明的登录相关 op（除原有 `auth.status / verify / logout / qr / loginStatus / web` 外）：
  - `auth.quickAccount`：`GET /api/account/quick-account`（`auth: qr`）— 探测本机 QQ 头像，供快捷登录按钮展示；
  - `auth.quickLogin`：`POST /api/account/login/quick`（`auth: qr`，参数 `accountId`）— 本机 QQ 快捷登录；
  - `auth.import`：`POST /api/account/import`（`auth: cookie`，`body: ["cookie"]`）— 粘贴 Cookie 导入。声明它的平台必须在 `platform.auth.methods` 里写 `cookie`（酷狗、汽水）。
- 内核账号层（`web/src/core/account.ts` 的刷新快照 / 校验登录态 / 退出 / 导入 Cookie）也统一走平台插件网关：`core/accountGateway.ts` 按清单 `platform.ops` 找到声明了 `auth.status / auth.verify / auth.logout / auth.import` 的已启用平台插件，以该插件自己的 `pluginId` + 快照里的 `bridgeToken` 调 `callPlatform` → 宿主 Broker（`PluginPlatformPolicy` 对提供方自身调 `auth.*` 放行）；内核不再直连宿主回环的 `/api/account/*`。平台插件停用 / 卸载 / 未声明对应接口时，该平台的账号操作随之不可用（`platform-unavailable`）。


### 凭据归属（`PluginCredentialVault`）

- 凭据按平台插件隔离存放在 `<数据根>/plugin-data/<pluginId>/account.json`；内容插件永远拿不到 Token/Cookie，只能拿到平台接口返回的业务 JSON。
- `AccountStore` 通过 vault 解析凭据所有者：只有拥有该 `platform.login.<source>` 贡献且已安装、启用、依赖闭环的平台插件，其账号仓才可读写；插件被停用时内存视图与访问同时失效。
- 卸载插件（Purge）删除该插件 `plugin-data/<pluginId>` 下的账号凭据并通知 `AccountStore` 重新加载；重新安装后需重新登录。
- 平台登录面板由平台插件自己提供（见上文「平台登录面板（模块自管）」）；设置里的「设置 → 账号」与顶栏账号小窗仍由内核统一管理账号态（登录入口走插件面板，退出走 `auth.logout` / 内核账号仓），平台插件不接触账号文件，凭据只经 `ctx.platform.call(平台, 'auth', ...)` 输入（例如 `auth.import` 的 `cookie` 走 JSON 请求体）。

### 信任边界：官方内置插件 vs 用户导入的第三方插件（`web/src/core/pluginSandbox.ts`、`sandboxBootstrap.ts`、`sandboxTree.ts`）

「受控 ctx 方法的权限检查」只保护走 ctx 的调用；若第三方脚本直接执行在主页面，它本来就能绕过 ctx 读 `localStorage`、改 DOM、向 `window.chrome.webview` 发送原始 `pluginPlatform` 消息。因此 Zilux2 把**随程序分发的官方插件**与**用户导入的第三方插件**分成两条执行路径：

| | 官方内置（bundled）插件 | 用户导入的第三方插件 |
|---|---|---|
| 身份认定 | 宿主 `BundledPlugins` 把 `plugins/*.zplug` 安装到隔离数据根并写入 `.zilux2-bundled` 标记；`PluginCatalogService` 导入/扫描时按 `SHA-256` 比对当前程序目录 `plugins/*.zplug` 的随包副本（`bundled: true` + 哈希命中） | 其余所有本地导入包；保留命名空间 `zilux2.*`（`PluginDependencies.IsReservedPluginId`），第三方不得占用官方 id |
| 执行位置 | 主页面 Blob import（官方插件继续使用本文第 3 节的同步 legacy ctx） | 隐藏 `<iframe sandbox="allow-scripts" srcdoc=...>`：**不透明来源，无 `allow-same-origin`、无 `allow-popups`、无 `allow-forms`**，脚本在独立 realm 里运行，触达不到父页面 DOM、`localStorage`、Cookie 或 `chrome.webview` |
| 能力入口 | `ctx.*` 上的权限校验 + 宿主 `Authorize` | 只有带随机 `instanceId` 的 `postMessage` RPC；父页面 `SandboxedPluginSession.dispatch` 对每个方法按该插件清单**再次鉴权**（如未声明 `plugin.storage` 时 `storage.set` RPC 被拒且不写入任何数据；未声明 `platform.call` 时 `platform.call` 被拒；缺失权限抛 `PluginPermissionError` 文案一致的错误） |
| 界面 | 插件可直接用 DOM / `host.qrImage` 等 legacy 接口 | 只能返回声明式 UI 树，由 `sandboxTree.renderSandboxTree` 用 `createElement/textContent` 白名单渲染：允许 `div/span/p/b/strong/em/i/small/br/hr/h1–h4/ul/ol/li/button/input/label/img/pre/code`；不渲染 `script/iframe/style/svg` 等；属性仅 `class`（仅 `zp-*` 令牌）、`title`、受限 `role`/`aria-*`/`hidden`、`data-*` 一律忽略、绝不设置 `on*` 或 `innerHTML`；`img.src` 仅允许 `data:image/(png|jpeg|jpg|gif|webp);base64` 或 `https://`，自动加 `referrerpolicy="no-referrer"`；节点数 ≤ 4000、深度 ≤ 32、文本 ≤ 20000 字符 |
| 平台调用通道 | 快照带 `bridgeToken`，`pluginPlatform` 调宿主时携带与 `pluginId` 绑定的令牌 | iframe 内调 `ctx.platform.call()` 走父页 RPC，再由父页用 **该插件自己的 id + 宿主快照里的 `bridgeToken`** 发请求；令牌永不进入 iframe，插件无法指定别的 pluginId 或借用其他插件的令牌 |

宿主侧强制（`PluginPlatformBroker.cs`）：`pluginPlatform.call` 消息必须携带与 `pluginId` 绑定的 `bridgeToken`，校验用固定时间比较；缺失/伪造/借用返回 `plugin-channel-unauthorized`。快照里的令牌是宿主对每个插件随机签发、随导入/启停重建的，旧令牌立即失效（`tests/host-rules` 第 7 节覆盖：缺失、伪造、借用均被拒；合法令牌放行；第三方导入 `sandboxed: true` 并携带令牌；官方胶囊 `bundled: true` 无需沙箱）。`PluginRuntimePackage` 快照新增 `sandboxed` 与 `bridgeToken` 字段，前端 `pluginRuntime` 读入后，`pluginActivation` 对 `sandboxed` 插件调用 `startSandboxedPlugin(...)`，仅当 iframe 内 `activate` 成功返回后才标记为已激活。

### 沙箱 SDK（用户导入的第三方插件必须使用；官方 bundled 插件不经过本层）

模板 `templates/zilux2-plugin-starter/entry.js` 是完整可运行范例。与 legacy ctx 的差异：

- **所有宿主能力返回 Promise**：`await ctx.settings.get(key, fallback)`、`await ctx.settings.set(key, value)`、`await ctx.settings.toggle(spec)`（返回 disposer 函数）、`await ctx.settings.page(spec)`、`await ctx.settings.onChanged(key, fn)`、`await ctx.quick.toggle/page/refresh`、`await ctx.platform.call(...)` / `provide(...)` / `onChanged(fn)` / `subscribeAvailability(fn)`、`await ctx.home.registerTile(def)`（返回 disposer）、`await ctx.home.refreshTiles()`、`await ctx.actions.*`、`await ctx.actions.onAuthChange(fn)`、`await ctx.storage.get/set/remove`。只读的 `ctx.platform.platforms()/enabled()/callable()/displayName()` 也返回 Promise（`platforms()` 给出 `{id,name,pluginId,enabled,callable}[]`）。`ctx.plugin`、`ctx.isActive()` 仍是同步值。
- **界面由声明式树描述**：`ctx.ui.h(tag, attrs?, ...children)` 生成 `{ tag, attrs, on: { click: fn, input: fn, change: fn, keydown: fn }, children }`。事件处理函数可以返回 `undefined`（无界面更新）或返回新的 UI 树；树里可以直接嵌入返回树的调用（模板用 `await pending()` 先等待数据再 `h()`）。`input`/`change` 的 `payload` 为 `{type,value,checked}`，`click` 为 `{type:'click'}`，`keydown` 仅在 Enter/Escape 转发。文本子节点会转义，不会当 HTML。
- **字段的自绘宿主**：`ctx.settings.page({ key, title, tab, quick: true, fields })` / `ctx.quick.page(...)` 的 `fields` 支持 `kind: 'custom'` 与 `render(host)`；host 提供 `host.createSwitch({ value, ariaLabel, onChange })`、`host.createSegmented({ items, value, onChange, ariaLabel })`、`host.button(label, onClick, { className?, title? })`、`host.qrImage(content, size?)`（`host.qrImage` 是 async，返回声明式图片节点，可直接放进 UI 树）、`host.get(key, fallback)`（读取本插件设置，返回 Promise）、`host.refresh()`（请求快捷设置刷新，需要 `plugin.quick` 权限）、`host.set(ui)`（仅接收一个 UI 树参数，局部重绘本字段；写设置请用 `ctx.settings.set(key, value)` 或 `await host.get` 配合 `ctx.settings.set`）；这些方法返回的是声明式节点/JSON，而不是 DOM 节点。`render(host)` 可同时是 `async function` 或返回 `{ element, dispose }` 对象；返回 Promise 时由父页 RPC 等待结果。快捷设置注册的 `enabled` 等开关是**真正宿主控件**，它与自定义字段中的 `host.createSwitch` 是两种入口，都最终校验同一份清单权限。
- **磁贴**：`ctx.home.registerTile({ id, title, subtitle, icon, defaultSpan, minSpan, themes, defaultTheme, autoLayout, refreshable, render(tileCtx) })`；`themes` 是插件自己声明的主题元数据 `[{ id, name, hint, chrome }]`，`chrome: 'card'` 使用宿主基础卡片外壳，`chrome: 'bare'` 隐藏宿主标题栏、由插件绘制整张卡片。`tileCtx = { tile: { id, key, pluginId, pluginName, title, theme }, size: { w, h }, getSetting(key, fallback), setSetting(key, value), refresh(), toast(text, kind?), openSettings(key), update(ui) }`。`tile.theme` 是当前选中的插件主题 id；同一插件可在一个 `render` 中按 `tile.theme` 返回完全不同的 DOM、样式与交互。宿主不再提供全局 `ctx.home.styles` 或 19 套通用样式换肤。全部首页卡片都来自同一个按插件注册表驱动的磁贴板，不再存在「扩展磁贴」第二页面。
- **激活与清理**：模块导出 `activate(ctx)`（或默认导出的 `activate`）。`activate` 可以 `async`；返回的函数、`ctx.onCleanup(fn)` 注册的函数、`module.deactivate` 都会在停用时逆序执行。激活失败（抛错/超时/未声明权限）会销毁 iframe、注销所有已注册项并把错误抛给 `pluginActivation` 的 `activationErrors`，不会把半注册插件算作已启用。
- **消息信封**：`{ __ziluxSandbox: 'to-parent' | 'to-plugin', instanceId, kind, ... }`；父页只接受 `event.source === iframe.contentWindow` 且 `instanceId` 匹配的消息；iframe 看不到父页的宿主对象。文档与模板不提供任何绕过该层的接口，请第三方作者不要依赖全局 `localStorage`/`chrome.webview`（沙箱里也没有）。

## 3. `ctx` 接口

> 本节展示的 **legacy（同步）ctx** 是随程序分发的官方 bundled 插件（以及 `sandboxed=false` 的内部测试入口）使用的接口。用户导入的第三方插件运行在沙箱 iframe 里，使用上一节「沙箱 SDK」的异步、声明式 UI 版本；两套入口共享同一份权限清单与宿主策略。官方插件的登录卡、磁贴与开关仍按本节接口实现。

```ts
export function activate(ctx) {
  // ctx.plugin: { id, name, version, author, description, contributions, permissions }
  // ctx.isActive(): boolean
  // ctx.onCleanup(fn): void
  // 返回的函数等同于 onCleanup，在插件停用/卸载时逆序执行
}
```

激活失败（依赖不满足、模块抛错等）时，激活层会注销该插件已注册的设置/磁贴/平台定义并调用已收集的清理函数；`activate` 返回的函数会先于 `onCleanup` 调用。执行停用时按「依赖者先于提供者」的顺序进行。

### settings / quick（便捷设置扩展）

```js
export function activate(ctx) {
  // 往内置「播放」页签加一个开关（默认开启）；也可指定 tab：'cover' | 'bgLyrics' | 'visualizer' | 'lyrics' | 'play' | 'sound' ...
  ctx.quick.toggle({
    key: 'enabled',
    label: '网易云收藏',
    hint: '首页显示我喜欢的音乐磁贴',
    tab: 'play',
    default: true,
    onChange(value) { /* 开关变化；插件停用时该开关随插件卸载而消失 */ },
  });

  // 带 tab：并入已有便捷设置页签；不带 tab：在便捷设置左侧生成独立页签
  ctx.quick.page({
    key: 'netease.account',
    title: '网易云账号',
    label: '网易云账号',       // 页签短标题（可选）
    tab: 'play',              // 可选；把字段并入已有的便捷设置页签
    order: 100,                // 可选；同页签内的排序
    section: '账号',
    quick: true,              // 可选：是否出现在便捷设置，缺省 true
    full: true,               // 可选：是否出现在完整设置弹窗，缺省 true
    fields: [
      { key: 'autoRefresh', kind: 'toggle', label: '自动刷新', default: true, hint: '登录后自动拉取最新数据' },
      { key: 'count', kind: 'select', label: '显示条数', options: [{ value: '10', label: '10 条' }, { value: '20', label: '20 条' }], default: '10' },
      { key: 'note', kind: 'text', label: '备注', default: '' },
      { key: 'sync', kind: 'button', label: '立即同步', buttonLabel: '同步', onClick: async () => { ctx.quick.refresh(); } },
    ],
    onChange(key, value) { /* 任意字段变化时回调 */ },
  });

  ctx.settings.get('enabled', true);
  ctx.settings.set('enabled', false);
  const off = ctx.settings.onChanged('enabled', (value) => { /* ... */ });
  ctx.quick.refresh(); // 已打开的便捷设置立刻重绘
}
```

字段类型（`kind`）：`toggle`（复用统一开关 `createSwitch`）、`select`、`text`、`number`、`button`（`onClick` 触发动作）、`note`（只读说明）、`custom`（插件自绘一块设置区域，返回 `HTMLElement` 或 `{ element, dispose }`）。每个字段可带 `order` 与 `visible()`。面板内置在「便捷设置」左右页签与完整设置弹窗中，样式统一复用应用现有的便捷设置控件样式，插件不需要也不允许自带一套 CSS。

`kind: 'custom'` 的 `render(host)` 会拿到宿主统一能力 `host`：`pluginId`、`pluginName`、`body` 挂载容器、`get`/`set`、`refresh()`、`createSwitch(...)`、`createSegmented(...)`、`button(label, onClick, options)`、`qrImage(content, size?)`（把登录二维码内容编码成统一尺寸的 `img.plugin-qr-img`）。官方平台插件的账号卡就是用它渲染的；普通插件只需要普通字段时直接用内置 `kind` 即可。

### platform（平台接口调用 / 平台插件声明）

内容插件：

```js
const status = await ctx.platform.call('netease', 'auth', 'status');           // { sources: [{ source, loggedIn, ... }] }
const overview = await ctx.platform.call('netease', 'library', 'overview');    // 收藏与歌单概览
const liked  = await ctx.platform.call('netease', 'library', 'liked', { limit: 30 });
const feed   = await ctx.platform.call('netease', 'library', 'feed', { kind: 'daily' });
if (ctx.platform.enabled('netease')) { /* 平台插件已启用 */ }
ctx.platform.onChanged(() => { /* 平台启用/停用 */ });
```

平台插件（官方 `zilux2.platform.<id>`）：

```js
export function activate(ctx) {
  ctx.platform.provide({
    id: 'netease',
    name: '网易云音乐',
    shortName: '网易云',
    description: '账号登录、收藏、歌单、每日推荐与最近播放接口',
    apis: ['auth', 'library', 'discover'],
    auth: { methods: ['qr', 'web'], supportsQr: true },
    ops: { /* 接口标签表，和清单 platform.ops 同源生成 */ },
    // 模块自管：登录面板由平台插件自己渲染与驱动，内核登录浮层只提供外壳与 host 端口
    login(host) {
      // host: { source, pluginId, name, shortName, account(), refreshAccounts(), onAccountChanged(cb), drawQr(canvas, content), toast(text, kind), close() }
      // 面板里只通过 ctx.platform.call('netease', 'auth', op, params, { timeoutMs }) 调自己声明的 auth 接口
      return { root, dispose };
    },
  });
  // 不再在 ctx.quick.page(...) 注册登录页；登录入口只有登录浮层的插件面板
}
```

- 清单里的 `platform` 段（由 `build-official-plugins.mjs` 的 `buildPlatformModel(platform)` 生成）才是宿主鉴权与路由的依据：`{ "id": "netease", "apis": [...], "auth": { "methods": [...] }, "ops": { "auth.status": { "method": "GET", "path": "/api/account", "auth": "session" }, ... } }`。声明了 `platform.call` 权限的平台插件才能在面板里调自己的 `auth.*` 接口。
- 官方插件在入口 `activate` 里 `provide(...)` 的定义与清单同源，用来向页面注册平台能力与显示名；生产环境实际取数一律由 `ctx.platform.call` 发消息给宿主 Broker，前端测试可用 `registerFrontendPlatformHandler` 注入测试处理器（测试专用接缝）。

官方平台插件声明的 op 与宿主回环端点（均发自 `buildPlatformModel`）：

| api.op | 方法与路径 | api.op | 方法与路径 |
|---|---|---|---|
| `auth.status` | `GET /api/account` | `auth.verify` | `GET /api/account/verify` |
| `auth.qr` | `POST /api/account/login/qr` | `auth.logout` | `POST /api/account/logout` |
| `auth.loginStatus` | `GET /api/account/login/status` | `auth.web` | `POST /api/account/login/web` |
| `auth.quickAccount`（qr 平台） | `GET /api/account/quick-account` | `auth.quickLogin`（qr 平台） | `POST /api/account/login/quick` |
| `auth.import`（酷狗 / 汽水） | `POST /api/account/import`（`auth: cookie`，`body: ["cookie"]`） | | |
| `library.overview` | `GET /api/library/overview` | `library.liked` | `GET /api/library/liked` |
| `library.playlist` | `GET /api/library/playlist` | `library.feed` | `GET /api/library/feed` |
| `library.like` / `library.unlike` | `POST /api/library/like` / `POST /api/library/unlike` | `library.recent` | `GET /api/library/recent` |
| `library.recentMerged` | `GET /api/library/recent/merged` | `library.refresh` | `GET /api/library/refresh` |
| `library.kugouPlaylists` | `GET /api/kugou/playlists` | `discover.search` | `GET /api/search` |
| `discover.hotPlaylists` | `GET /api/playlists/hot` | `discover.sodaListen` | `GET /api/soda/listen` |

此外还声明了 `discover.charts`、`discover.chart`、`discover.cats`、`discover.playlists`、`discover.recommendPlaylists`、`discover.radio`、`discover.artist`、`discover.album`、`discover.comments`、`discover.podcasts`、`discover.program`、`discover.cloud`、`discover.collections`、`discover.song` 等只读发现接口；`local` 平台插件声明 `auth.status` 与 `library.recentMerged`，登录方式为 `none`。

`ctx.platform.call` 返回 `Promise`；失败时抛出带 `code` 的消息（`permission-denied`、`plugin-disabled`、`platform-unavailable`、`host-unavailable`、`timeout`、`broker-failed` 等）。前端默认 30 秒超时，宿主默认 34 秒、网页登录 11 分钟；`options.timeoutMs` 可覆盖前端等待时长。前端运行时对任何 `ctx.platform.call` 都要求调用方清单声明 `platform.call`（官方平台插件调用自身的 `auth.*` 也因此在清单里带了 `platform.call`）；进入宿主后，`PluginPlatformPolicy` 对提供方自身调用 `auth.*` 不额外要求 `platform.call`，内容插件只能调用数据接口和 `auth.status`。

### home（磁贴注册）

```js
export function activate(ctx) {
  ctx.home.registerTile({
    id: 'hello',
    title: '你好，Zilux2',
    subtitle: '独立内容插件',
    icon: '✦',
    defaultSpan: { w: 4, h: 2 },
    minSpan: { w: 2, h: 2 },
    themes: [
      { id: 'original', name: '原版磁贴', hint: '保持原版卡片骨架', chrome: 'card' },
      { id: 'minimal-player', name: '极简播放器', hint: '单曲聚焦与极简控制', chrome: 'bare' },
      { id: 'neon-console', name: '霓虹控制台', hint: '科幻控制台与频谱', chrome: 'bare' },
    ],
    defaultTheme: 'original',
    refreshable: true,
    async render(tile) {
      // tile.tile: { id, key, pluginId, pluginName, title, theme }；tile.size: { w, h }
      // tile.getSetting / tile.setSetting / tile.refresh / tile.toast / tile.openSettings
      const box = document.createElement('div');
      box.dataset.theme = tile.tile.theme;
      box.className = 'my-card my-theme-' + tile.tile.theme;
      // 主题的 DOM、CSS、动画和交互全部由插件负责；宿主只负责网格、尺寸与选中工具。
      return {
        element: box,
        refresh: async () => { /* 重新拉取并更新 DOM */ },
        onResize: (size) => { /* 卡片尺寸变化时按可用宽高重排内容，可选 */ },
      };
    },
  });
  ctx.home.refreshTiles(); // 账号登录/退出后让磁贴板重绘
}
```

官方 14 个首页内容插件在 `2.1.0` 中曾删掉其余 19 套主题、只保留「原版磁贴」（`id: 'original'`）；`2.2.0` 起重新带回一套全新的「简约」（`id: 'minimal'`）主题。两套主题都由内容插件声明：`original` 由宿主原版首页模块渲染（插件 `render()` 的 `original` 分支只用于主题面板预览与回退，样式前缀 `.zlx-orig`），`minimal` 由插件自己渲染、样式前缀 `.zlx-clean`：

- `original`（原版磁贴）：默认主题。由宿主原版首页模块直接渲染；插件 `render()` 的 `original` 分支只用于主题面板预览与回退。
- `minimal`（简约）：仿 QQ 音乐 / 网易云音乐的常规内容页——**左侧导航栏 + 右侧内容区**。左栏是 `.zlx-clean-side`（标识或今日推荐日历牌 + kicker/标题/meta + 分类或模式导航 + 主次操作按钮），右栏是 `.zlx-clean-main`（曲目表格 `.zlx-clean-row`、歌单封面网格 `.zlx-clean-pl`、汽水场景卡 `.zlx-clean-scene` 或空态 `.zlx-clean-blank`）。外观扁平克制：1px 细线框 + `border-radius: inherit` 贴合槽位、实心 `--panel-solid` 底；强调色用于主按钮、选中导航的竖条/图标、歌单悬停播放圆盘、VIP 标签、悬停序号与焦点环。主按钮文字跟随宿主按亮度动态计算的 `--accent-contrast`，亮色下强调文字跟随动态 accent（`color-mix(in srgb, var(--accent) 50%, var(--cln-text))`）压暗保证对比度。尺寸切换全部交给容器查询（`.zlx-card` 即查询容器）：`max-height: 260px`（默认卡片收紧）、`max-height: 190px`（较矮的歌单卡隐藏 meta，保证 4 个分类与操作按钮都可见）、`max-height: 140px`（汽水整条）、`max-width: 620px`（最近播放等窄卡改两行列表）、`max-width: 340px`（收藏小卡/面板预览的紧凑竖栏）、`min-width: 621px and min-height: 261px`（放大后显示曲目表头）。右栏的曲目/歌单全量渲染并在卡片内滚动（不静默截断）。曲目行/歌单卡/场景/汽水模式都是原生 `<button>` 且监听器绑在按钮本体，把原生 event 原样交给 `item.onClick`（`event.currentTarget` 供歌单播放的 `disabled/is-busy` 反馈）；静态分类导航只是 `aria-hidden` 的 span，不伪装成按钮。主题面板预览依赖排版编辑器进入编辑后按卡片预取真实数据（`prewarm`，晚到的插件会在 `sync()` 时补预取）。

已删除的旧 19 套主题 id 如下（历史布局或已保存的主题若仍指向它们，`resolveHomeTileTheme` 会回退到 `original`；注意新主题 id `minimal` 与已删除的 `minimal-player` 无关）：
已删除：`minimal-player`（极简播放器）、`neon-console`（霓虹控制台）、`orbital`（轨道雷达）、`holo-deck`（全息甲板）、`jukebox`（黑胶点唱机）、`tape`（磁带录音机）、`editorial`（编辑杂志）、`ticket`（巡演票根）、`constellation`（星图轨迹）、`kinetic`（动态字墙）、`dock`（歌词播放坞）、`retro-os`（复古桌面）、`split-flap`（翻页时刻表）、`album-stack`（唱片栈）、`waveform`（声波谱）、`poster-wall`（电影海报墙）、`zen`（留白禅意）、`terminal`（命令终端）、`aurora`（极光玻璃）。保留的 `original`（原版磁贴）按各插件的内容类型（歌曲/收藏/歌单/汽水模式）渲染对应内容的操作与数据。

插件可选声明 `preview(themeId) => HTMLElement | null`：宿主主题面板在鼠标悬停或键盘选中某套主题时同步调用它，并把返回的 DOM 放进预览窗。官方插件的 `renderHomeCard()` 只精确识别 `model.theme === 'minimal'`（返回 `.zlx-clean` 卡片），对未知/已删除的主题 id 一律回退到原版磁贴；未提供 `preview` 的第三方插件会显示主题名称与说明占位。主题面板是自定义双栏界面（左侧主题列表、右侧实时预览），点击选项才真正应用主题，支持方向键预览与 Esc 关闭；插件只声明一套主题时面板与入口都会隐藏。

布局：全新版本使用 `localStorage['zilux2.home.cards.v4']`，不继承旧原生板/旧扩展板的固定坐标和全局样式，避免旧布局与新版卡片尺寸冲突；首次启动直接得到确定性的无重叠流式版式。结构为 `{ version: 1, items: { [key]: { x, y, w, h, theme?, heightPx?, autoSpan?, autoPlace? } } }`。`autoSpan/autoPlace: true` 表示官方首页卡片仍由默认流式版式接管，用户拖动/缩放后仅固定该卡片，其余卡片继续避让；每张卡片的主题选择独立保存，也参与 `Ctrl+Z` 与「恢复默认排版」的撤销/恢复。第三方插件可通过 `autoLayout: true` 主动加入同一流式排版，未声明时自动寻找空格放置。

### actions / storage

```js
ctx.actions.playTracks(tracks, index); // 立即播放（tracks 为 OnlineTrack 兼容字段）
ctx.actions.openLogin('netease');      // 打开账号登录
ctx.actions.openQuick('play');         // 打开便捷设置到指定页签
ctx.actions.openSettings('general');   // 打开设置面板
ctx.actions.focusSearch('关键词');      // 聚焦搜索
ctx.actions.toast('已刷新', 'success');
const offAuth = ctx.actions.onAuthChange(() => { /* 登录/退出/过期时刷新 */ });
ctx.storage.get(key, fallback); ctx.storage.set(key, value); ctx.storage.remove(key); // localStorage['zilux2.pluginState.<pluginId>.<key>']
```

`ctx.actions.onAuthChange` 只是账号状态变化通知，不传递任何 Token；平台接口仍统一走 `ctx.platform.call`。

### ui（界面槽位：导航栏入口 / 快捷设置页签）

功能插件（投送、动态壁纸……）与任何愿意扩展软件形态的插件都通过同一组槽位接口接入；壳（`web/src/core/pluginSlots.ts` + `app.ts`）只提供外壳与位置，内容与生命周期由插件负责：

```js
// 导航栏（rail）入口：kind = 'popover'（点击弹浮层）| 'page'（整页接管舞台）| 'action'（点击直接回调）
const offRail = ctx.ui.rail({
  id: 'airplay', label: '投送', icon: 'airplay', kind: 'popover', order: 60,   // 内置入口占 10–45；缺省 60
  popoverClass: 'airplay-pop',          // 可选：给浮层外套追加类名（字母数字、连字符、下划线、空格）
  render(host) {                        // host: { kind, key, pageName, isOpen(), open(), close(), setStreaming(on), setBadge(text) }
    const el = document.createElement('div');
    // …插件自己的面板…
    return {
      element: el,
      activate() { /* 浮层展开 */ }, deactivate() { /* 浮层收起 */ },
      // page 模式：mount() 首次进入、reveal() 上台、leave() 退场、refresh() 回到这一页、dispose() 释放
    };
  },
});
// 快捷设置页签：与内置页签排在一起（内置占 10–90，缺省 100），内容由插件渲染
const offTab = ctx.ui.quickTab({
  key: 'airplay', label: '投送', order: 85, hint: '投送：…',
  render(host) {                        // host: { refresh() }
    const el = document.createElement('div');
    return { element: el, activate() {}, deactivate() {}, dispose() {} };
  },
});
```

- 权限与贡献点：`ui.rail` 权限 + `ui.rail.<id>` 贡献点；`ui.quick` 权限 + `ui.quick.<key>` 贡献点（`quickTab` 的 key 不能与内置页签或其它插件重名）。
- 生命周期就是界面兼容：插件停用/卸载时激活层自动注销槽位，壳随即移除按钮 / 浮层 / 整页 / 页签；正开着的那一项会被安全收起（浮层隐藏并移除，整页舞台退回首页，快捷页签回退到「页面」，设置里正停在被撤掉的插件页时退回「插件」页）。重新启用后按注册表重新出现。
- 第三方沙箱插件同样可用：`render(host)` 返回 `ctx.ui.h(...)` 的声明式界面树（class 需以 `zp-` 开头），事件由父页面按白名单渲染并回调；`host` 的 `open/close/setStreaming/setBadge/refresh` 会通过 RPC 回到壳。

### host（宿主功能端口）

```js
const status = await ctx.host.invoke('remote', 'status');          // 请求/应答（默认 30s 超时，可传 { timeoutMs }）
const off = ctx.host.on('airplay', (event) => { /* 宿主事件推送 */ });
ctx.host.available();                                              // 是否连到桌面宿主（浏览器直开为 false）
```

- 端口 → 权限：`airplay` → `feature.airplay`；`capsule` → `desktop.capsule`；`remote` → `feature.remote`。清单没声明权限时前端直接拒绝（`PluginPermissionError`）；权限满足但对应功能插件未安装/启用时宿主返回 `HostPortError.code === 'feature_disabled'`。
- `airplay`：`scan` / `stopScan` / `connect` / `disconnect` / `pin` / `volume` / `latency` 等（与页面 `type:'airplay'` 消息同义）；事件为 `{ type: 'status' | 'occupancy' | 'command' | 'playbackState' | 'stats' | 'audioApps', ... }`（旧 `event:'airplay'` 等历史事件名也已映射）。
- `capsule`：`get` → `{ settings: { enabled, hoverControls, showLyrics, showSpectrum, systemVolumeKeys, avoidFullscreen, showInScreenshots, holdMs } }`；`patch`（`{ patch: {...} }`）→ 写回宿主持久化的 osd 设置并回推设置快照。
- `remote`：`status` / `setEnabled` / `setPort` / `resetToken` / `openUrl` → 返回 `{ enabled, port, url, note, status, listening }`。

### webEntry（HTML 场景页 + 主页面激活模块）

清单可选字段 `webEntry: "entry.js"`：当 `entry` 是由宿主页面桥加载的 HTML 场景页（如动态壁纸的 `desktop-wallpaper.html`）时，宿主的统一插件运行时改读 `webEntry` 作为主页面激活模块（同样校验 `.js` 与体积上限，快照里下发为 `entrySource`）。第三方一般直接 `entry: "entry.js"` 即可。

## 4. 第三方开发套件与提交前校验

仓库提供零依赖、可独立运行的开发套件（只需 Node 20+，不依赖 Zilux2 运行）：

- `templates/zilux2-plugin-starter/`：最小可运行模板 `com.example.hello@1.0.0`，按**沙箱 SDK**编写（用户导入的第三方插件在 `sandbox="allow-scripts"` 的 iframe 里运行）：演示便捷设置开关（`await ctx.settings.toggle`）、自定义状态卡（`ctx.settings.page` 的 `kind: 'custom'` + `render(host)` + `host.createSwitch` / `host.createSegmented` / `host.button`）、首页磁贴（`await ctx.home.registerTile` + 声明式 `ctx.ui.h` 树 + `tileCtx.setSetting/update`）、`await ctx.storage` 持久化、`await ctx.actions.toast` 与 `onCleanup` 逆序清理。模板 id 为 `com.example.hello`（不使用官方保留的 `zilux2.*` 命名空间）。
- `scripts/validate-plugin.mjs`：独立校验器。可以校验单个插件目录（如 `node scripts/validate-plugin.mjs templates/zilux2-plugin-starter`），也可以不带参数一次校验模板、`plugins/` 下的官方运行时插件与 `dist/plugins/` 中的成品包；加 `--json` 输出机器可读结果。校验覆盖清单大小/字段/版本约束/入口存在与 ESM 语法、禁止裸模块导入、权限与贡献一致性、源码里用到却未声明的受控能力、平台声明（`apis/auth/ops` 路径前缀、方法、`auth` 要求）等与宿主相同的规则，多包校验还检查重复 id 与依赖成环。
- `scripts/pack-plugin.mjs`：校验通过后打包为 `.zplug`（zip，根目录含 `plugin.json` 与入口），例如 `node scripts/pack-plugin.mjs templates/zilux2-plugin-starter --out dist-plugins` 产出 `dist-plugins/com.example.hello-1.0.0.zplug`，可再被校验器读回或在插件管理里导入。

模板使用说明与完整权限表见 `templates/zilux2-plugin-starter/README.md`。`web/tests/pluginDevKit.test.cjs` 会运行校验器核对模板与全部内置官方插件、验证坏清单/权限缺口/非法平台声明/依赖环/保留命名空间/未声明权限的源码调用会被拒绝、验证打包产物可重新通过校验，并在沙箱测试夹具里加载模板入口驱动磁贴、开关与设置页。`pluginSandboxSecurity.test.cjs` 校验沙箱 iframe 配置、消息来源与权限边界、声明式渲染白名单；`pluginSandboxRuntime.test.cjs` 在 Node `vm` 里执行**真实的 `sandboxBootstrap.ts` 编译产物 + 真实模板入口**，用假 iframe/window 走完整条 RPC 与声明式界面链路。

## 5. 已验证的命令

```powershell
# 前端类型检查（也可直接用 npm.cmd run build，构建里包含 tsc 与官方插件打包）
cd web
node node_modules/typescript/bin/tsc --noEmit
npm.cmd run build   # 末尾应出现 packaged 20 lyric effect plugins / 21 official plugins；还会打包 capsule、rgb 与 wallpaper

# 宿主 Debug/Release 构建
dotnet build src\Zilux2\Zilux2.csproj -c Release -v minimal

# 可移植发布（产物在 dist\Zilux2，需重新发布才会带上新 web 与 plugins）
powershell -NoProfile -ExecutionPolicy Bypass -File tools\publish.ps1 -SkipWebBuild

# 宿主规则回归（直接链接宿主真实源码；当前 104 项全部通过）
dotnet run --project tests\host-rules -c Release -v q

# 独立插件校验器（单个目录 / 全量）
node scripts/validate-plugin.mjs templates/zilux2-plugin-starter
node scripts/validate-plugin.mjs

# 前端测试（发布前实测：154 个测试文件、1299 项，1293 通过、0 失败、6 项因缺少离线渲染产物跳过）
cd web
npm.cmd test
# 也可以回到仓库根用同一批测试运行，两种 cwd 都必须通过
cd ..
node --test web/tests/
```

重点回归测试文件：

- `web/tests/officialPlugins.test.cjs`：官方运行时插件（5 平台 1.5.0 自带登录面板 `definition.login(host)` + 14 首页内容 2.2.0 + 桌面胶囊 1.2.0）清单、平台声明与登录相关 ops（`auth.quickAccount / auth.quickLogin / auth.import`）、首页卡片依赖/守卫契约与权限；每个内容插件自带「原版磁贴 + 简约」两套主题，桌面胶囊不重复注册设置页。
- `web/tests/minimalTheme.test.cjs`：简约主题的 DOM 构图（左栏 `zlx-clean-side` + 右栏 `zlx-clean-main`）、四家族（曲目/歌单/汽水/空态）渲染与点击交互、歌单 busy 态、主题面板预览、已删除主题回退与样式门禁（容器查询分档、明暗令牌、无旧主题回流）。
- `web/tests/platformPluginBehavior.test.cjs`：真实官方平台 `entry.js` 提供平台定义并自带登录面板 `definition.login(host)`（`account-quick-login.test.cjs` / `soda-login-panel.test.cjs` 直接驱动该面板验证扫码渠道切换、本机 QQ 快捷登录、粘贴 Cookie、汽水客户端导入与退出）；内容磁贴平台停用时的占位守卫、`ctx.platform.call` 取数、未登录引导，以及已删除主题 id 回退到原版磁贴。
- `web/tests/lyricTransparencyBehavior.test.cjs`：18 个歌词效果透明开关的注入/切换/持久化/互不影响/恢复，以及舞台消费透明标记的静态契约；`classroom.test.cjs` 单独保留已下线教室效果的三维源码回归。
- `web/tests/homeTilesBehavior.test.cjs`：12 列磁贴拖拽吸附、碰撞下推、缩放、撤销/Ctrl+Z/恢复默认、默认样式与 onResize、持久化与坏数据回退。
- `web/tests/pluginActivationLifecycle.test.cjs`：依赖约束/版本不满足/成环/级联停用；激活幂等与拓扑顺序；失败回滚与清理；停用/恢复时平台、磁贴、设置注册表联动；只有变更的插件被重激活。
- `web/tests/pluginPermissions.test.cjs`：未声明 `plugin.settings / plugin.quick / plugin.storage / home.tile / ui.actions / platform.call / platform.provide` 时调用即抛 `PluginPermissionError` 且无副作用；声明后能力可用、停用后全部注销；贡献点配套权限在前端运行时（`hasPluginContribution` / `lyricEffectContributions`）同样生效；官方插件清单无权限缺口。
- `web/tests/pluginDevKit.test.cjs`：独立校验器（模板 + 全部内置官方插件通过；坏清单/权限缺口（含缺 `desktop.capsule` / `desktop.wallpaper` / `platform.login` / `platform.api` / `lyric.effect` 权限的原生或核心贡献点）/非法平台声明/环被拒）、`pack-plugin.mjs` 打包回环、模板入口真实激活。
- `web/tests/pluginSandboxSecurity.test.cjs`（3 项）：沙箱 iframe 无 `allow-same-origin`、父页只接受来自 iframe 的消息且 `instanceId` 必须匹配；未声明 `plugin.storage` 的沙箱插件发 `storage.set` RPC 被拒且 `localStorage` 无变化；未声明 `platform.call` 的 `platform.call` RPC 被拒；模板源码不含直接 `localStorage`/`window.parent`/`chrome.webview` 访问。
- `web/tests/pluginSandboxRuntime.test.cjs`（2 项）：真实父页 `SandboxedPluginSession` + 真实 `sandboxBootstrap` + 真实模板入口，完成握手、注册快捷开关/设置页/磁贴、自定义字段与声明式 UI 渲染、宿主开关与自绘开关回调、`storage`/`toast`/`tile.update` 交互、停用注销全部注册并移除 iframe；缺少 `plugin.storage` 时 `activate` 被拒且不挂载界面。
- `web/tests/wallpaperSettingsAndLayer.test.cjs`：动态壁纸设置入口（软件内背景层开关提交/宿主归一化回填/外部事件刷新/音轨开关）、页面内图片与视频壁纸层的建层/去重/滤镜合并/页面切换/沉浸/挂起与卸载，以及入口到渲染链路的静态契约（5 项）。
- `web/tests/` 其余套件继续覆盖歌词透明、磁贴、插件运行时、壁纸与播放器既有能力。
- 测试专用接缝：`setPluginEntryLoaderForTests(loader)`（构建时会被 tree-shake 掉，不在生产 bundle 中）；`registerFrontendPlatformHandler(platform, handler)`。

## 5. 调试与限制

- 插件激活日志：宿主日志 `logs\host.log` 搜索 `bundled plugin installed` / `[plugin] 已激活` / `[plugin] 激活失败`；前端控制台 `[plugin-activation]`。宿主日志目录可用环境变量 `ZILUX2_DATA_ROOT` 重定向（可配合 `ZILUX2_INSTANCE_ID` 启动隔离测试实例，不影响正在运行的主实例）。
- `ctx.platform.call` 只在桌面宿主内可用；浏览器里单独打开前端页面没有插件快照，不会激活插件。
- `PluginPlatformPolicy` 允许的本地路径前缀是 `/api/account`、`/api/library`、`/api/discover`、`/api/playlists`、`/api/kugou`、`/api/search`、`/api/soda`；平台插件只能声明这些前缀下的 GET/POST 路径。平台 id 仅允许小写字母、数字、下划线与连字符（≤40 字符）。
- 发布版在隔离数据根安装当前 `dist/plugins` 随附的内置包：5 个平台插件 `1.5.0`、14 个首页内容插件 `2.2.0`、桌面胶囊 `2.0.0`、投送与手机遥控 `1.0.0`、动态壁纸 `2.0.0`，以及当前启用的 18 个歌词效果插件（入口自带实现与设置面板）。旧版按平台拆分的首页包会在升级时移除，不会与 14 个模块级插件同时出现。
- 宿主规则回归共 104 项，覆盖清单契约、权限与平台策略的允许/拒绝、依赖约束/环/级联、凭据 vault、内置插件卸载标记（`removed`、重启不复活、平台被依赖时拒绝卸载、手动重新导入清除标记、旧版状态文件兼容）、贡献点→权限约束（导入校验拒绝缺原生权限的胶囊/壁纸/歌词/平台/磁贴贡献包，磁盘清单被篡改后 `FindRuntimePackage` 运行时查询返回空且受启停门控）、以及信任边界（官方包重导入仍 `bundled` 且免沙箱；第三方导入 `sandboxed: true` 并携带随机 `bridgeToken`；`pluginPlatform.call` 缺失/伪造/借用令牌返回 `plugin-channel-unauthorized`，合法令牌放行；第三方不得占用 `zilux2.*` 保留命名空间）。
- 当前安全限制（如实说明）：沙箱针对的是本机进程内插件隔离，不把恶意原生代码挡在操作系统外；随程序分发的官方 `.zplug` 是受信任代码，若用户手工替换安装目录中的官方插件包，SHA-256 比对会使其失去 bundled 信任而转入沙箱，但请勿把来源不明的文件放进程序目录。沙箱里没有网络请求 API，第三方如需平台数据只能通过 `ctx.platform.call` 走已声明且宿主授权的路径；声明式白名单首版不渲染 `<canvas>`/`<video>` 等标签，沙箱插件不能直接使用它们。
- 可通过 `node web/scripts/build-official-plugins.mjs` 重新生成官方插件源码；修改官方插件后记得重新打包并发布宿主。
