using System.Windows.Media;
using System.Windows.Media.Imaging;

namespace Zilux2.Tray;

/// <summary>
/// 托盘提示卡片跟随当前歌曲封面的配色（2026-12-31）。
/// 从封面缩略图里抽主色，再换算成奶油色卡片上能直接用的一组颜色：强调填充（进度条 / 均衡器 / 圆点）、
/// 小字色（品牌字 / 正在播放，保证在奶油底上对比度达标）、很浅的同色系底色（徽标 / 悬停底）、
/// 右上角氛围光斑，以及卡片渐变的两个端点。
/// 抽不到可用彩色（纯灰封面、解码失败）时回退到托盘菜单的金色。
/// </summary>
internal readonly record struct CoverTint(
    Color Accent,
    Color AccentText,
    Color Soft,
    Color Glow,
    Color CardTop,
    Color CardBottom)
{
    /// <summary>卡片底色（和托盘菜单 / 系统 OSD 同一个奶油白）。</summary>
    internal static readonly Color Cream = Color.FromRgb(0xF9, 0xF6, 0xEF);

    /// <summary>没有封面或封面没有可用彩色时用的金色（托盘菜单同款）。</summary>
    public static CoverTint Default { get; } = FromBase(Color.FromRgb(0xC2, 0xA1, 0x55));

    /// <summary>从封面图里抽主题色。整张图没有像样的彩色（灰度 / 过暗 / 过亮）时返回 false，调用方用 <see cref="Default"/>。</summary>
    public static bool TryFromImage(BitmapSource? image, out CoverTint tint)
    {
        tint = Default;
        if (image is null || image.PixelWidth <= 0 || image.PixelHeight <= 0)
        {
            return false;
        }

        try
        {
            var converted = new FormatConvertedBitmap(image, PixelFormats.Bgra32, null, 0);
            var width = converted.PixelWidth;
            var height = converted.PixelHeight;
            var stride = width * 4;
            var pixels = new byte[stride * height];
            converted.CopyPixels(pixels, stride, 0);

            // 按 5bit/通道分桶统计（和宿主 /api/cover/colors 的封面主色统计同一思路），跳过透明、过暗、过亮和发灰的像素。
            var buckets = new Dictionary<int, (long Count, long R, long G, long B)>();
            for (var i = 0; i + 3 < pixels.Length; i += 4)
            {
                var b = pixels[i];
                var g = pixels[i + 1];
                var r = pixels[i + 2];
                var a = pixels[i + 3];
                if (a < 128)
                {
                    continue;
                }

                var lum = 0.299 * r + 0.587 * g + 0.114 * b;
                var max = Math.Max(r, Math.Max(g, b));
                var min = Math.Min(r, Math.Min(g, b));
                if (lum < 26 || lum > 232 || max - min < 14)
                {
                    continue;
                }

                var key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
                buckets.TryGetValue(key, out var bucket);
                buckets[key] = (bucket.Count + 1, bucket.R + r, bucket.G + g, bucket.B + b);
            }

            if (buckets.Count == 0)
            {
                return false;
            }

            var picked = new List<(double R, double G, double B)>();
            foreach (var bucket in buckets.Values.OrderByDescending(item => item.Count))
            {
                var r = bucket.R / (double)bucket.Count;
                var g = bucket.G / (double)bucket.Count;
                var b = bucket.B / (double)bucket.Count;
                if (picked.Any(item => Math.Abs(item.R - r) + Math.Abs(item.G - g) + Math.Abs(item.B - b) < 44))
                {
                    continue;
                }

                picked.Add((r, g, b));
                if (picked.Count >= 6)
                {
                    break;
                }
            }

            // 在几个代表色里挑「够彩、亮度适中」的那个当主题色（页面侧 trackAccent.pickAccent 同一套打分思路）。
            var best = picked[0];
            var bestScore = double.NegativeInfinity;
            foreach (var candidate in picked)
            {
                var lum = (0.2126 * candidate.R + 0.7152 * candidate.G + 0.0722 * candidate.B) / 255.0;
                if (lum < 0.08 || lum > 0.92)
                {
                    continue;
                }

                var (_, saturation, lightness) = ToHsl(candidate.R / 255.0, candidate.G / 255.0, candidate.B / 255.0);
                var score = Math.Min(1, saturation * 1.6) * 0.72
                    + (1 - Math.Min(1, Math.Abs(lightness - 0.48) * 2.2)) * 0.28;
                if (score > bestScore)
                {
                    bestScore = score;
                    best = candidate;
                }
            }

            if (double.IsNegativeInfinity(bestScore))
            {
                return false;
            }

            var baseColor = Color.FromRgb(
                (byte)Math.Clamp(Math.Round(best.R), 0, 255),
                (byte)Math.Clamp(Math.Round(best.G), 0, 255),
                (byte)Math.Clamp(Math.Round(best.B), 0, 255));
            tint = FromBase(baseColor);
            return true;
        }
        catch
        {
            return false;
        }
    }

    private static CoverTint FromBase(Color color)
    {
        var (hue, saturation, lightness) = ToHsl(color.R / 255.0, color.G / 255.0, color.B / 255.0);

        // 强调填充：保留色相，饱和度/亮度夹到奶油底上够显眼的区间；浅色封面（如亮黄）再按对比度压暗。
        var accentSat = Math.Clamp(saturation, 0.42, 0.80);
        var accentLight = Math.Clamp(lightness, 0.44, 0.56);
        var accent = FromHsl(hue, accentSat, accentLight);
        for (var guard = 0; guard < 20 && Contrast(accent, Cream) < 2.2 && accentLight > 0.24; guard++)
        {
            accentLight -= 0.02;
            accent = FromHsl(hue, accentSat, accentLight);
        }

        // 小字色：同色相更深一档，再逐步压暗保证在奶油底上 ≥ 4.5:1。
        var textSat = Math.Clamp(saturation, 0.46, 0.80);
        var textLight = Math.Min(0.38, accentLight);
        var text = FromHsl(hue, textSat, textLight);
        for (var guard = 0; guard < 24 && Contrast(text, Cream) < 4.5 && textLight > 0.16; guard++)
        {
            textLight -= 0.02;
            text = FromHsl(hue, textSat, textLight);
        }

        return new CoverTint(
            Accent: accent,
            AccentText: text,
            Soft: Mix(Cream, accent, 0.20),
            Glow: accent,
            CardTop: Mix(Cream, color, 0.14),
            CardBottom: Mix(Cream, color, 0.03));
    }

    /// <summary>给颜色换一个 alpha（用于氛围光斑的渐变停靠点）。</summary>
    internal static Color WithAlpha(Color color, byte alpha) => Color.FromArgb(alpha, color.R, color.G, color.B);

    /// <summary>把 <paramref name="amount"/> 比例的 <paramref name="to"/> 混进 <paramref name="from"/>。</summary>
    internal static Color Mix(Color from, Color to, double amount)
    {
        var t = Math.Clamp(amount, 0, 1);
        return Color.FromRgb(
            (byte)Math.Round(from.R + (to.R - from.R) * t),
            (byte)Math.Round(from.G + (to.G - from.G) * t),
            (byte)Math.Round(from.B + (to.B - from.B) * t));
    }

    private static double Luminance(Color color)
    {
        static double Linear(byte value)
        {
            var channel = value / 255.0;
            return channel <= 0.03928 ? channel / 12.92 : Math.Pow((channel + 0.055) / 1.055, 2.4);
        }

        return 0.2126 * Linear(color.R) + 0.7152 * Linear(color.G) + 0.0722 * Linear(color.B);
    }

    private static double Contrast(Color a, Color b)
    {
        var la = Luminance(a);
        var lb = Luminance(b);
        if (la < lb)
        {
            (la, lb) = (lb, la);
        }

        return (la + 0.05) / (lb + 0.05);
    }

    private static (double Hue, double Saturation, double Lightness) ToHsl(double r, double g, double b)
    {
        var max = Math.Max(r, Math.Max(g, b));
        var min = Math.Min(r, Math.Min(g, b));
        var l = (max + min) / 2.0;
        if (max - min < 1e-6)
        {
            return (0, 0, l);
        }

        var d = max - min;
        var s = l > 0.5 ? d / (2.0 - max - min) : d / (max + min);
        double h;
        if (max == r)
        {
            h = ((g - b) / d + (g < b ? 6 : 0)) / 6.0;
        }
        else if (max == g)
        {
            h = ((b - r) / d + 2) / 6.0;
        }
        else
        {
            h = ((r - g) / d + 4) / 6.0;
        }

        return (h, s, l);
    }

    private static Color FromHsl(double hue, double saturation, double lightness)
    {
        var h = ((hue % 1.0) + 1.0) % 1.0;
        var s = Math.Clamp(saturation, 0, 1);
        var l = Math.Clamp(lightness, 0, 1);
        if (s <= 0)
        {
            var gray = (byte)Math.Round(l * 255);
            return Color.FromRgb(gray, gray, gray);
        }

        var q = l < 0.5 ? l * (1 + s) : l + s - l * s;
        var p = 2 * l - q;
        double Channel(double t)
        {
            if (t < 0) t += 1;
            if (t > 1) t -= 1;
            if (t < 1 / 6.0) return p + (q - p) * 6 * t;
            if (t < 1 / 2.0) return q;
            if (t < 2 / 3.0) return p + (q - p) * (2 / 3.0 - t) * 6;
            return p;
        }

        return Color.FromRgb(
            (byte)Math.Round(Channel(h + 1 / 3.0) * 255),
            (byte)Math.Round(Channel(h) * 255),
            (byte)Math.Round(Channel(h - 1 / 3.0) * 255));
    }
}
