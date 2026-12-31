using System.IO;
using System.Text.Json;
using Zilux2.Storage;

namespace Zilux2;

internal sealed partial class WebViewHost
{
    private readonly PluginMarket _market = new();
    private CancellationTokenSource? _marketCancellation;
    private static readonly JsonSerializerOptions MarketJson = new(JsonSerializerDefaults.Web);

    private async Task HandleMarketAsync(string action, JsonElement request)
    {
        var listing = action == "marketList";
        void Send(object payload)
        {
            if (!_disposed) PostJson(JsonSerializer.Serialize(payload, MarketJson));
        }
        void Finish(string? error = null, string? notice = null, MarketIndex? index = null) =>
            Send(new { v = 1, type = "pluginRuntime", @event = "marketResult", action, error, notice, index });

        if (_marketCancellation != null)
        {
            Finish("插件市场正在处理另一项请求，请稍后重试。");
            return;
        }
        using var cancellation = new CancellationTokenSource();
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(cancellation.Token);
        _marketCancellation = cancellation;
        try
        {
            if (listing)
            {
                timeout.CancelAfter(TimeSpan.FromSeconds(30));
                Finish(index: await _market.RefreshAsync(timeout.Token));
                return;
            }
            var item = _market.Resolve(ReadString(request, "id") ?? "", ReadString(request, "version") ?? "",
                ReadString(request, "sha256") ?? "");
            string? destination = null;
            if (action == "marketSave")
            {
                var dialog = new Microsoft.Win32.SaveFileDialog
                {
                    Title = "保存插件包", Filter = "Zilux2 插件包 (*.zplug)|*.zplug",
                    FileName = $"{item.Id}-{item.Version}.zplug", DefaultExt = ".zplug"
                };
                if (dialog.ShowDialog(_window) != true) { Finish(); return; }
                destination = dialog.FileName;
                if (!string.Equals(Path.GetExtension(destination), ".zplug", StringComparison.OrdinalIgnoreCase))
                    throw new InvalidDataException("请将插件包保存为 .zplug 文件。");
                if (string.Equals(Path.GetDirectoryName(Path.GetFullPath(destination)),
                    Path.Combine(AppContext.BaseDirectory, "plugins"), StringComparison.OrdinalIgnoreCase))
                    throw new InvalidDataException("不能将市场插件保存到程序的内置插件目录，请选择其他位置。");
            }
            else if (!item.CanInstall) throw new InvalidDataException("当前客户端不支持此 API 或版本格式。");

            timeout.CancelAfter(TimeSpan.FromMinutes(2));
            void Progress(long received, long total) =>
                Send(new { v = 1, type = "pluginRuntime", @event = "marketProgress", received, total, id = item.Id });
            var bytes = await _market.DownloadAsync(item, Progress, timeout.Token);
            timeout.Token.ThrowIfCancellationRequested();
            Send(new { v = 1, type = "pluginRuntime", @event = "marketProgress", committing = true, id = item.Id });
            if (destination != null)
            {
                await Task.Run(() => AtomicFile.WriteAllBytes(destination, bytes));
                Finish(notice: $"已校验并保存到 {destination}");
                return;
            }
            var result = await Task.Run(() => _pluginCatalog.ImportMarketPackage(bytes, item));
            if (_disposed) return;
            PostJson(result);
            Finish();
            RefreshPluginWindows();
        }
        catch (OperationCanceledException)
        {
            if (cancellation.IsCancellationRequested) Finish(notice: "已取消。");
            else Finish("连接 GitHub 超时，请检查网络后重试。");
        }
        catch (Exception ex)
        {
            HostLog.Warn("plugin market " + action + ": " + ex.Message);
            Finish((listing ? "市场同步失败：" : "插件下载或安装失败：") + ex.Message);
        }
        finally { _marketCancellation = null; }
    }
}
