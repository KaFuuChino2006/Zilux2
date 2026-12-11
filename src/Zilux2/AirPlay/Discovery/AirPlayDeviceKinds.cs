namespace Zilux2.AirPlay;

/// <summary>
/// 接收端图标分类。页面按这个值画设备图标：识别得出就画 HomePod / HomePod mini / Mac /
/// Apple TV 的形状，识别不出的第三方音箱或未知设备统一落到 <see cref="Unknown"/>（页面用默认图标）。
/// <para>
/// 判定依据是 Bonjour TXT 里的 <c>am</c>（Apple 型号标识）与 <c>model</c>：HomePod 系列是
/// <c>AudioAccessory5,1</c> 这种，Mac 是 <c>Mac13,1</c>/<c>MacBookPro18,3</c>，Apple TV 是
/// <c>AppleTV6,2</c>。第三方 AirPlay 音箱（Sonos/Bose/LG…）通常只给自定义 <c>model</c>，
/// 所以不能凭「有 model」就当成已知型号。
/// </para>
/// </summary>
internal static class AirPlayDeviceKinds
{
    public const string Unknown = "unknown";

    public const string HomePod = "homepod";

    public const string HomePodMini = "homepod-mini";

    public const string Mac = "mac";

    public const string AppleTv = "appletv";

    public const string Speaker = "speaker";

    /// <summary>
    /// 把 TXT 的 <c>am</c>/<c>model</c> 归到一个图标分类。参数都可空：空值直接 Unknown。
    /// </summary>
    /// <param name="modelName">TXT 的 <c>am</c>，最权威的 Apple 型号标识。</param>
    /// <param name="model">TXT 的 <c>model</c>，部分老设备只给这个。</param>
    public static string Classify(string? modelName, string? model)
    {
        var am = modelName?.Trim();
        if (!string.IsNullOrEmpty(am))
        {
            if (am.StartsWith("AudioAccessory", StringComparison.OrdinalIgnoreCase))
            {
                // 5,x = HomePod mini（AudioAccessory5,1），1,x = 初代 HomePod，
                // 6,x 及以后 = 新款 HomePod；换代只增不改，所以按 5 特判、其余都算 HomePod。
                return am.StartsWith("AudioAccessory5", StringComparison.OrdinalIgnoreCase)
                    ? HomePodMini
                    : HomePod;
            }

            if (am.StartsWith("AppleTV", StringComparison.OrdinalIgnoreCase))
            {
                return AppleTv;
            }

            if (IsMacIdentifier(am))
            {
                return Mac;
            }
        }

        var text = model?.Trim();
        if (string.IsNullOrEmpty(text))
        {
            return Unknown;
        }

        if (text.Contains("HomePod", StringComparison.OrdinalIgnoreCase))
        {
            return text.Contains("mini", StringComparison.OrdinalIgnoreCase) ? HomePodMini : HomePod;
        }

        if (IsMacIdentifier(text))
        {
            return Mac;
        }

        if (text.Contains("AppleTV", StringComparison.OrdinalIgnoreCase) ||
            text.StartsWith("Apple TV", StringComparison.OrdinalIgnoreCase))
        {
            return AppleTv;
        }

        // AirPort Express 这类只有模拟输出的老 AirPlay 目标：算「普通音箱」。
        if (text.StartsWith("AirPort", StringComparison.OrdinalIgnoreCase))
        {
            return Speaker;
        }

        return Unknown;
    }

    private static bool IsMacIdentifier(string value) =>
        value.StartsWith("Mac", StringComparison.OrdinalIgnoreCase) ||
        value.StartsWith("iMac", StringComparison.OrdinalIgnoreCase) ||
        value.StartsWith("MacBook", StringComparison.OrdinalIgnoreCase) ||
        value.StartsWith("Macmini", StringComparison.OrdinalIgnoreCase) ||
        value.StartsWith("MacPro", StringComparison.OrdinalIgnoreCase);
}
