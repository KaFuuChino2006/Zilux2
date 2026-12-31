# Zilux2 第三方插件模板：你好，Zilux2

这是一个最小但真实可运行的 Zilux2 插件（`com.example.hello@1.0.0`），只依赖仓库自带工具，不需要任何 npm 依赖。它演示了第三方作者最常用的四件事：

- **首页磁贴**：注册一个可拖拽、可缩放、可切换样式的「你好」磁贴（`ctx.home.registerTile`）。
- **便捷设置开关**：在「便捷设置 → 播放」里出现「你好，Zilux2」开关（`ctx.settings.toggle`）。
- **插件设置页**：一个「点我 +1」按钮，把计数写入插件私有存储并弹 toast（`ctx.quick.page`、`ctx.storage`、`ctx.actions.toast`）。
- **生命周期**：`activate(ctx)` 返回清理函数；同时用 `ctx.onCleanup` 注销磁贴。

## 1. 开始你的插件

1. 复制 `templates/zilux2-plugin-starter/` 到自己的目录（例如 `my-plugins/my-first-plugin/`）。
2. 修改 `plugin.json`：
   - `id` 必须是全应用唯一的标识（建议 `com.yourname.xxx` 形式，1–128 位字母/数字/点/下划线/短横线）；
   - `name`、`version`、`author`、`description` 改成自己的；
   - `permissions` 只保留真正用到的权限。
3. 修改 `entry.js` 的 `activate(ctx)`。

## 2. 提交前自检（不需要打开 Zilux2）

在仓库根目录执行：

```powershell
node scripts/validate-plugin.mjs templates/zilux2-plugin-starter
```

不带路径时校验模板、`plugins/` 下的官方运行时插件与 `dist/plugins/` 中的歌词/壁纸成品包；`--json` 输出机器可读结果。校验器是零依赖 ESM，也可以复制到任何装有 Node 20+ 的机器上单独运行。

校验项：

- `plugin.json` 大小 ≤ 256 KB、必须是合法 JSON 对象；
- `manifestVersion`/`apiVersion` 必须为 `1`，`runtime` 必须为 `"web"`，`entry` 必须是包内安全的 `.js` 相对路径；
- `id`、`version`、`dependencies` 的标识与版本约束语法（`^`、`~`、`>=`、`<=`、`>`、`<`、`=`、空格并列、`||`；版本为 `x`/`x.y`/`x.y.z`/`x.y.z.w`，每段 1–6 位数字）；
- 入口文件存在且 ≤ 8 MB；用 `node --check` 做 ESM 语法检查；禁止依赖裸模块名；
- 权限与贡献一致性：`home.tile.<id>` 贡献需要 `home.tile` 权限，`platform.login.<id>` 需要 `platform.login`；源码里调用了 `ctx.settings` / `ctx.quick` / `ctx.storage` / `ctx.actions` / `ctx.home` / `ctx.platform` 却未声明对应权限会被指出（运行时同样会抛 `PluginPermissionError`）；
- 平台插件（`platform` 字段）的完整规则镜像宿主 `PluginPlatformPolicy`：`apis` 必须含 `auth` 且最多 12 个；`auth.methods` 只能取 `qr`/`web`/`cookie`/`none`；`ops` 键为 `<api>.<op>`（api 必须已声明、op ≤ 48 字符）；`method` 只能是 `GET`/`POST`；`path` 必须落在 `/api/account`、`/api/library`、`/api/discover`、`/api/playlists`、`/api/kugou`、`/api/search`、`/api/soda` 前缀下且不能带 `..`、`//`、查询串；非 `auth.*` 接口只能用 `session` 鉴权；`op.auth` 必须已在 `auth.methods` 中声明；
- 一次校验多个包时，还会检查重复 `id` 与依赖成环。

## 3. 打包与安装

```powershell
node scripts/pack-plugin.mjs templates/zilux2-plugin-starter --out dist-plugins
```

产物是 `dist-plugins/com.example.hello-1.0.0.zplug`（zip 结构，根目录含 `plugin.json` 与入口）。脚本会先校验再打包。

在 Zilux2 中：打开插件管理 → 安装本地插件 → 选择 `.zplug`。宿主导入时会再次执行同样的清单与依赖检查。

## 4. 权限清单

| permissions | 允许做什么 | 对应的 ctx |
| --- | --- | --- |
| `home.tile` | 注册/刷新首页卡片，卡片主题由插件自己声明 | `ctx.home.registerTile/refreshTiles`（磁贴 id 需在 `contributions` 里声明 `home.tile.<id>`） |
| `plugin.settings` | 注册开关/设置页，读写设置 | `ctx.settings.toggle/page/get/set/onChanged` |
| `plugin.quick` | 在便捷设置里注册控件/页面 | `ctx.quick.toggle/page/refresh` |
| `plugin.storage` | 读写本插件私有存储（按插件隔离） | `ctx.storage.get/set/remove` |
| `ui.actions` | 播放歌曲、打开登录/设置/便捷页、聚焦搜索、toast、订阅账号变化 | `ctx.actions.*` |
| `platform.call` | 调用其他平台插件声明的 API（宿主要求 provider 已启用、接口已声明，调用时还要有 `platform.api.<id>` 等贡献） | `ctx.platform.call` |
| `platform.provide` | 注册平台（仅平台插件需要） | `ctx.platform.provide` |
| `platform.login` / `platform.api` | 平台插件声明登录流程/数据接口的权限 | manifest 平台声明 |

运行时只认这些权限名；写错或未声明的能力在调用时会抛出带修复提示的错误，不会静默成功。

## 5. 依赖其他插件

```json
{
  "dependencies": {
    "zilux2.platform.netease": ">=1.0.0"
  }
}
```

宿主会在安装、启用时检查依赖已安装且版本满足、启用时依赖已启用；停用前置插件会级联停用依赖它的插件。平台插件把登录与信息获取 API 打包在一起，内容插件只需在 `permissions` 里加 `platform.call`，再调用：

```js
const overview = await ctx.platform.call('netease', 'library', 'overview', {});
```

## 6. 生命周期与调试

- `activate(ctx)` 可以是 `async`，返回的清理函数（以及 `ctx.onCleanup` 注册的回调）会在停用/卸载/更新时调用；
- 停用后 `ctx.isActive()` 变为 `false`，已注册的磁贴、设置页、开关会自动注销；
- 磁贴的 `render(tile)` 返回 `{ element, refresh?, onResize?, dispose? }`；`tile` 提供 `tile.theme`、`size{w,h}`、`getSetting/setSetting`、`refresh`、`toast`、`openSettings`；
- 插件在 `themes` 中声明主题并在 `render(tile)` 中根据 `tile.tile.theme` 返回对应 DOM、样式和交互；`chrome: 'bare'` 时由插件绘制整张卡片；
- 完整契约见仓库 `docs/zilux2-plugin-sdk.md`。
