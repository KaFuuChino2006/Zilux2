using System.IO;
using System.Net.Http;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace Zilux2.Online.Soda;

// One installation per Windows user. This file contains no login credentials.
// Only the QR flow requests registration. Logging out keeps the installation.
internal static class SodaDevice
{
    private static readonly SemaphoreSlim Gate = new(1, 1);
    private static string? cached;

    internal static async Task<string?> QueryAsync(CancellationToken cancellationToken)
    {
        await Gate.WaitAsync(cancellationToken).ConfigureAwait(false);
        try
        {
            if (cached is not null) return cached;
            var file = Path.Combine(Path.GetDirectoryName(SodaSession.StorePath)!, "soda-device.json");
            if (File.Exists(file))
            {
                try
                {
                    var saved = JsonNode.Parse(await File.ReadAllTextAsync(file, cancellationToken).ConfigureAwait(false)) as JsonObject;
                    if (Query(saved?["did"]?.ToString(), saved?["iid"]?.ToString()) is { } query) return cached = query;
                }
                catch (JsonException) { /* Replace invalid cache only after registration succeeds. */ }
            }

            using var timeout = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
            timeout.CancelAfter(TimeSpan.FromSeconds(7));
            var id = Guid.NewGuid().ToString("D");
            var os = Environment.OSVersion.Version.ToString();
            const string version = "3.9.0";
            var url = SodaClient.BaseUrl + "/service/2/desktop/device_register/?aid=386088&channel=official"
                + $"&os=Windows_NT&os_version={os}&device_platform=PC&app_version={version}";
            var payload = new JsonObject
            {
                ["magic_tag"] = "ss_app_log",
                ["gen_time"] = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),
                ["header"] = new JsonObject
                {
                    ["device_id"] = "", ["install_id"] = "", ["pc_uuid"] = id,
                    ["os"] = "Windows", ["os_version"] = os, ["device_platform"] = "PC",
                    ["sdk_version"] = "1.0", ["sdk_version_code"] = 1, ["aid"] = 386088,
                    ["channel"] = "official", ["language"] = "zh-CN", ["app_version"] = version,
                    ["app_region"] = "cn", ["app_language"] = "zh-CN", ["display_name"] = "Zilux2",
                },
            };
            using var body = new StringContent(payload.ToJsonString(), Encoding.UTF8, "application/json");
            using var response = await OnlineHttp.Client.PostAsync(url, body, timeout.Token).ConfigureAwait(false);
            response.EnsureSuccessStatusCode();
            var result = JsonNode.Parse(await response.Content.ReadAsStringAsync(timeout.Token).ConfigureAwait(false)) as JsonObject;
            var did = result?["device_id_str"]?.ToString();
            var iid = result?["install_id_str"]?.ToString();
            if (Query(did, iid) is not { } registered)
            {
                HostLog.Warn("soda: registration returned no valid device");
                return null;
            }

            var record = new JsonObject { ["uuid"] = id, ["did"] = did, ["iid"] = iid };
            var temp = file + "." + id + ".tmp";
            try
            {
                await File.WriteAllTextAsync(temp, record.ToJsonString(), cancellationToken).ConfigureAwait(false);
                File.Move(temp, file, overwrite: true);
            }
            finally
            {
                if (File.Exists(temp)) File.Delete(temp);
            }
            return cached = registered;
        }
        catch (OperationCanceledException) when (!cancellationToken.IsCancellationRequested)
        {
            HostLog.Warn("soda: registration timeout");
            return null;
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or HttpRequestException or JsonException)
        {
            HostLog.Warn("soda: registration failed " + ex.GetType().Name);
            return null;
        }
        finally
        {
            Gate.Release();
        }
    }

    private static string? Query(string? did, string? iid)
    {
        static bool Valid(string? value) => value is { Length: >= 6 and <= 24 } && value[0] != '0' && value.All(char.IsAsciiDigit);
        return Valid(did) && Valid(iid) ? $"&device_id={did}&install_id={iid}&did={did}&iid={iid}" : null;
    }
}
