using System.Globalization;
using System.Text;
using System.Text.RegularExpressions;

namespace Zilux2.Online.Soda;

/// <summary>
/// 汽水音乐的逐字歌词（`lyric.type = "krc"`）是**明文**，形如：
/// <code>[14690,6530]&lt;0,210,0&gt;故&lt;210,200,0&gt;事&lt;920,370,0&gt;的…</code>
/// 方括号是「行起点, 行时长」，每个尖括号是「相对行首偏移, 单字时长, 标记」(毫秒)，紧跟单字文本。
///
/// 宿主侧同时产出两份：
///   Lrc —— 行级 `[mm:ss.xx]整行文本`，给只认普通歌词的路径兜底；
///   Yrc —— 网易云 yrc 形态 `[行起点,行时长](绝对起点,字时长)字…`，前端 parseCharLyric 逐字点亮。
/// 见 web/src/online/lrc.ts 的 CHAR_LINE / CHAR_TOKEN。
/// </summary>
internal static partial class SodaLyric
{
    [GeneratedRegex(@"^\[(\d+),(\d+)\](.*)$")]
    private static partial Regex LinePattern();

    [GeneratedRegex(@"<(\d+),(\d+)(?:,\d+)?>([^<]*)")]
    private static partial Regex CharPattern();

    internal static (string Lrc, string? Yrc) Convert(string? content, string? type)
    {
        if (string.IsNullOrWhiteSpace(content))
        {
            return (string.Empty, null);
        }

        var text = content.Replace("\r\n", "\n").Trim();

        // 少数曲目直接下发普通 LRC（type != krc），原样当行级歌词用。
        if (!string.Equals(type, "krc", StringComparison.OrdinalIgnoreCase) && !text.Contains('<', StringComparison.Ordinal))
        {
            return (text, null);
        }

        var lrc = new StringBuilder();
        var yrc = new StringBuilder();
        var hasChars = false;

        foreach (var rawLine in text.Split('\n'))
        {
            var line = rawLine.Trim();
            if (line.Length == 0)
            {
                continue;
            }

            var head = LinePattern().Match(line);
            if (!head.Success)
            {
                continue;
            }

            var lineStart = long.Parse(head.Groups[1].Value, CultureInfo.InvariantCulture);
            var lineDuration = long.Parse(head.Groups[2].Value, CultureInfo.InvariantCulture);
            var body = head.Groups[3].Value;

            var plain = new StringBuilder();
            var chars = new StringBuilder();
            foreach (Match token in CharPattern().Matches(body))
            {
                var offset = long.Parse(token.Groups[1].Value, CultureInfo.InvariantCulture);
                var charDuration = long.Parse(token.Groups[2].Value, CultureInfo.InvariantCulture);
                var chunk = token.Groups[3].Value;
                if (chunk.Length == 0)
                {
                    continue;
                }

                plain.Append(chunk);
                chars.Append('(')
                    .Append(lineStart + offset)
                    .Append(',')
                    .Append(charDuration)
                    .Append(')')
                    .Append(chunk);
            }

            if (plain.Length == 0)
            {
                continue;
            }

            lrc.Append('[').Append(FormatTimestamp(lineStart)).Append(']').Append(plain).Append('\n');

            if (chars.Length > 0)
            {
                hasChars = true;
                yrc.Append('[').Append(lineStart).Append(',').Append(lineDuration).Append(']')
                    .Append(chars).Append('\n');
            }
        }

        return (lrc.ToString().TrimEnd('\n'), hasChars ? yrc.ToString().TrimEnd('\n') : null);
    }

    private static string FormatTimestamp(long milliseconds)
    {
        var total = Math.Max(0, milliseconds);
        var minutes = total / 60000;
        var seconds = total % 60000 / 1000;
        var hundredths = total % 1000 / 10;
        return $"{minutes:00}:{seconds:00}.{hundredths:00}";
    }
}
