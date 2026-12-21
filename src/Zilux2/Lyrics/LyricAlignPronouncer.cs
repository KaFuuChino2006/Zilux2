using System.Globalization;
using System.IO;
using System.IO.Compression;
using System.Text.Json;

namespace Zilux2.Lyrics;

internal sealed class LyricAlignUnit
{
    public string Text { get; set; } = string.Empty;

    public int Start { get; set; }

    public int End { get; set; }

    public int[] Tokens { get; set; } = Array.Empty<int>();
}

/// <summary>
/// 读音表（pron.json.gz）：中文（pypinyin + 词组）、英文（CMUdict）、日文（词典读音）、韩文（谚文规则）
/// → ZIPA 127 音素 token。与 tools/lyric-align/lyric_align/pron.py 保持同一套切分与查表规则。
/// </summary>
internal sealed class LyricAlignPronouncer
{
    private readonly Dictionary<int, int[]> _zhChars;
    private readonly Dictionary<string, int[][]> _zhWords;
    private readonly Dictionary<string, int[]> _enWords;
    private readonly Dictionary<string, int[]> _jaWords;
    private readonly Dictionary<string, int[]> _jaKana;
    private readonly Dictionary<string, int> _symToId;
    private readonly string[] _digits;
    private readonly int _maxZhWord;
    private readonly int _maxJaWord;

    private LyricAlignPronouncer(
        Dictionary<int, int[]> zhChars,
        Dictionary<string, int[][]> zhWords,
        Dictionary<string, int[]> enWords,
        Dictionary<string, int[]> jaWords,
        Dictionary<string, int[]> jaKana,
        Dictionary<string, int> symToId,
        string[] digits)
    {
        _zhChars = zhChars;
        _zhWords = zhWords;
        _enWords = enWords;
        _jaWords = jaWords;
        _jaKana = jaKana;
        _symToId = symToId;
        _digits = digits;
        var max = 1;
        foreach (var key in zhWords.Keys)
        {
            if (key.Length > max)
            {
                max = key.Length;
            }
        }

        _maxZhWord = max;
        var maxJa = 1;
        foreach (var key in jaWords.Keys)
        {
            if (key.Length > maxJa)
            {
                maxJa = key.Length;
            }
        }

        _maxJaWord = maxJa;
    }

    public int ChineseChars => _zhChars.Count;

    public int ChineseWords => _zhWords.Count;

    public int EnglishWords => _enWords.Count;

    public int JapaneseWords => _jaWords.Count;

    public int KoreanTokensEnabled => _symToId.Count > 0 ? 1 : 0;

    public static LyricAlignPronouncer Load(string path)
    {
        using var file = File.OpenRead(path);
        using var gzip = new GZipStream(file, CompressionMode.Decompress);
        using var document = JsonDocument.Parse(gzip);
        var root = document.RootElement;

        var zhChars = new Dictionary<int, int[]>();
        if (root.TryGetProperty("zh_chars", out var zhCharsElement) && zhCharsElement.ValueKind == JsonValueKind.Object)
        {
            foreach (var prop in zhCharsElement.EnumerateObject())
            {
                if (prop.Name.Length != 1)
                {
                    continue;
                }

                zhChars[prop.Name[0]] = ReadIntArray(prop.Value);
            }
        }

        var zhWords = new Dictionary<string, int[][]>(StringComparer.Ordinal);
        if (root.TryGetProperty("zh_words", out var zhWordsElement) && zhWordsElement.ValueKind == JsonValueKind.Object)
        {
            foreach (var prop in zhWordsElement.EnumerateObject())
            {
                if (prop.Name.Length < 2 || prop.Value.ValueKind != JsonValueKind.Array)
                {
                    continue;
                }

                var groups = new List<int[]>();
                foreach (var item in prop.Value.EnumerateArray())
                {
                    groups.Add(ReadIntArray(item));
                }

                if (groups.Count == prop.Name.Length)
                {
                    zhWords[prop.Name] = groups.ToArray();
                }
            }
        }

        var enWords = new Dictionary<string, int[]>(StringComparer.Ordinal);
        if (root.TryGetProperty("en_words", out var enWordsElement) && enWordsElement.ValueKind == JsonValueKind.Object)
        {
            foreach (var prop in enWordsElement.EnumerateObject())
            {
                enWords[prop.Name] = ReadIntArray(prop.Value);
            }
        }

        var tokens = new List<string>();
        if (root.TryGetProperty("tokens", out var tokensElement) && tokensElement.ValueKind == JsonValueKind.Array)
        {
            foreach (var item in tokensElement.EnumerateArray())
            {
                tokens.Add(item.GetString() ?? string.Empty);
            }
        }

        var symToId = new Dictionary<string, int>(StringComparer.Ordinal);
        for (var i = 0; i < tokens.Count; i++)
        {
            symToId[tokens[i]] = i;
        }

        var jaWords = new Dictionary<string, int[]>(StringComparer.Ordinal);
        if (root.TryGetProperty("ja_words", out var jaWordsElement) && jaWordsElement.ValueKind == JsonValueKind.Object)
        {
            foreach (var prop in jaWordsElement.EnumerateObject())
            {
                jaWords[prop.Name] = ReadIntArray(prop.Value);
            }
        }

        var jaKana = new Dictionary<string, int[]>(StringComparer.Ordinal);
        if (root.TryGetProperty("ja_kana", out var jaKanaElement) && jaKanaElement.ValueKind == JsonValueKind.Object)
        {
            foreach (var prop in jaKanaElement.EnumerateObject())
            {
                jaKana[prop.Name] = ReadIntArray(prop.Value);
            }
        }

        var digits = new string[] { "zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine" };
        if (root.TryGetProperty("digits", out var digitsElement) && digitsElement.ValueKind == JsonValueKind.Array)
        {
            var list = new List<string>();
            foreach (var item in digitsElement.EnumerateArray())
            {
                list.Add(item.GetString() ?? string.Empty);
            }

            if (list.Count == 10)
            {
                digits = list.ToArray();
            }
        }

        return new LyricAlignPronouncer(zhChars, zhWords, enWords, jaWords, jaKana, symToId, digits);
    }

    private static int[] ReadIntArray(JsonElement element)
    {
        if (element.ValueKind != JsonValueKind.Array)
        {
            return Array.Empty<int>();
        }

        var list = new List<int>();
        foreach (var item in element.EnumerateArray())
        {
            if (item.ValueKind == JsonValueKind.Number && item.TryGetInt32(out var value))
            {
                list.Add(value);
            }
        }

        return list.ToArray();
    }

    // ── character helpers ────────────────────────────────────────────────

    private static bool IsHan(char c) =>
        (c >= 0x3400 && c <= 0x9FFF) || c == '々' || c == '〆' || c == 'ヶ';

    private static bool IsKana(char c) => (c >= 0x3040 && c <= 0x30FF) || c == 'ー';

    private static bool IsHangul(char c) => c >= 0xAC00 && c <= 0xD7A3;

    private static bool IsJapaneseCore(string core)
    {
        foreach (var c in core)
        {
            if (!(IsHan(c) || IsKana(c) || c == 'ー'))
            {
                return false;
            }
        }

        return true;
    }

    private static bool AllHangul(string text)
    {
        foreach (var c in text)
        {
            if (!IsHangul(c))
            {
                return false;
            }
        }

        return true;
    }

    private static bool IsOpeningPunct(char c)
    {
        var category = CharUnicodeInfo.GetUnicodeCategory(c);
        return category is UnicodeCategory.OpenPunctuation or UnicodeCategory.InitialQuotePunctuation;
    }

    private static bool IsAsciiAlpha(char c) => (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z');

    private static bool IsAsciiDigit(char c) => c >= '0' && c <= '9';

    private static bool IsApostrophe(char c) => c == '\'' || c == '’';

    private enum Kind
    {
        None,
        Han,
        Kana,
        Hangul,
        Latin,
        Digit,
        Other,
    }

    // ── unit splitting (mirrors pron.py) ─────────────────────────────────

    public List<(int Start, int End)> SplitUnits(string text)
    {
        var starts = new List<int>();
        var previous = Kind.None;
        var openingAt = -1;
        for (var index = 0; index < text.Length; index++)
        {
            var ch = text[index];
            if (IsOpeningPunct(ch) && openingAt < 0)
            {
                openingAt = index;
            }

            Kind kind;
            bool startsUnit;
            if (IsHan(ch))
            {
                kind = Kind.Han;
                startsUnit = true;
            }
            else if (IsKana(ch))
            {
                kind = Kind.Kana;
                startsUnit = true;
            }
            else if (IsHangul(ch))
            {
                kind = Kind.Hangul;
                startsUnit = true;
            }
            else if (IsAsciiAlpha(ch))
            {
                kind = Kind.Latin;
                startsUnit = previous != Kind.Latin;
            }
            else if (IsAsciiDigit(ch))
            {
                kind = Kind.Digit;
                startsUnit = previous is not (Kind.Latin or Kind.Digit);
            }
            else if (IsApostrophe(ch))
            {
                kind = Kind.Latin;
                startsUnit = previous is not (Kind.Latin or Kind.Digit);
            }
            else
            {
                kind = Kind.Other;
                startsUnit = false;
            }

            if (startsUnit)
            {
                starts.Add(openingAt >= 0 ? openingAt : index);
            }

            if (kind != Kind.Other)
            {
                openingAt = -1;
            }

            previous = kind;
        }

        var result = new List<(int, int)>();
        if (starts.Count == 0)
        {
            if (text.Length > 0)
            {
                result.Add((0, text.Length));
            }

            return result;
        }

        for (var i = 0; i < starts.Count; i++)
        {
            var end = i + 1 < starts.Count ? starts[i + 1] : text.Length;
            result.Add((starts[i], end));
        }

        return result;
    }

    private static string CoreText(string piece)
    {
        var start = 0;
        var end = piece.Length;
        while (start < end && (char.IsWhiteSpace(piece[start]) || IsOpeningPunct(piece[start])))
        {
            start++;
        }

        while (end > start)
        {
            var ch = piece[end - 1];
            if (char.IsLetterOrDigit(ch) || IsHan(ch) || IsKana(ch) || IsApostrophe(ch))
            {
                break;
            }

            end--;
        }

        return start >= end ? string.Empty : piece.Substring(start, end - start);
    }

    private static bool IsWordCore(string core)
    {
        if (core.Length == 0)
        {
            return false;
        }

        var hasAlnum = false;
        foreach (var ch in core)
        {
            if (IsAsciiAlpha(ch) || IsAsciiDigit(ch))
            {
                hasAlnum = true;
            }
            else if (!IsApostrophe(ch))
            {
                return false;
            }
        }

        return hasAlnum;
    }

    private int[] EnTokens(string word)
    {
        var key = word.ToLowerInvariant().Trim('\'', '’');
        if (key.Length == 0)
        {
            return Array.Empty<int>();
        }

        if (_enWords.TryGetValue(key, out var direct))
        {
            return direct;
        }

        var allDigits = true;
        foreach (var ch in key)
        {
            if (!IsAsciiDigit(ch))
            {
                allDigits = false;
                break;
            }
        }

        if (allDigits)
        {
            var ids = new List<int>();
            foreach (var ch in key)
            {
                var wordName = _digits[ch - '0'];
                if (_enWords.TryGetValue(wordName, out var digitIds))
                {
                    ids.AddRange(digitIds);
                }
            }

            return ids.ToArray();
        }

        return Array.Empty<int>();
    }

    // ── Korean Hangul -> IPA symbols (mirrors pron.py) ───────────────────

    private static readonly string[][] KoInitial =
    {
        new[] { "k" }, new[] { "k", "ʼ" }, new[] { "n" }, new[] { "t" }, new[] { "t", "ʼ" }, new[] { "ɾ" }, new[] { "m" }, new[] { "p" }, new[] { "p", "ʼ" },
        new[] { "s" }, new[] { "s", "ʼ" }, Array.Empty<string>(), new[] { "t", "ɕ" }, new[] { "t", "ɕ", "ʼ" }, new[] { "t", "ɕ", "ʰ" }, new[] { "k", "ʰ" },
        new[] { "t", "ʰ" }, new[] { "p", "ʰ" }, new[] { "h" },
    };

    private static readonly string[][] KoMedial =
    {
        new[] { "a" }, new[] { "ɛ" }, new[] { "j", "a" }, new[] { "j", "ɛ" }, new[] { "ʌ" }, new[] { "e" }, new[] { "j", "ʌ" }, new[] { "j", "e" },
        new[] { "o" }, new[] { "w", "a" }, new[] { "w", "ɛ" }, new[] { "w", "e" }, new[] { "j", "o" }, new[] { "u" }, new[] { "w", "ʌ" },
        new[] { "w", "e" }, new[] { "w", "i" }, new[] { "j", "u" }, new[] { "ɨ" }, new[] { "ɰ", "i" }, new[] { "i" },
    };

    private static readonly string[][] KoFinal =
    {
        Array.Empty<string>(), new[] { "k" }, new[] { "k" }, new[] { "k" }, new[] { "n" }, new[] { "n" }, new[] { "n" }, new[] { "t" }, new[] { "l" }, new[] { "k" }, new[] { "m" },
        new[] { "l" }, new[] { "l" }, new[] { "l" }, new[] { "p" }, new[] { "l" }, new[] { "m" }, new[] { "p" }, new[] { "p" }, new[] { "t" }, new[] { "t" },
        new[] { "ŋ" }, new[] { "t" }, new[] { "t" }, new[] { "k" }, new[] { "t" }, new[] { "p" }, new[] { "t" },
    };

    private static readonly string[][] KoFinalOnset =
    {
        Array.Empty<string>(), new[] { "k" }, new[] { "k" }, new[] { "k" }, new[] { "n" }, new[] { "n" }, new[] { "n" }, new[] { "t" }, new[] { "ɾ" }, new[] { "l" }, new[] { "m" },
        new[] { "l" }, new[] { "l" }, new[] { "l" }, new[] { "p" }, new[] { "l" }, new[] { "m" }, new[] { "p" }, new[] { "p" }, new[] { "s" }, new[] { "s" },
        new[] { "ŋ" }, new[] { "t", "ɕ" }, new[] { "t", "ɕ", "ʰ" }, new[] { "k", "ʰ" }, new[] { "t", "ʰ" }, new[] { "p", "ʰ" }, new[] { "h" },
    };

    private static List<string> KoreanWordSymbols(string word)
    {
        var syls = new List<(int Ini, int Med, int Fin)>();
        foreach (var ch in word)
        {
            if (!IsHangul(ch))
            {
                continue;
            }

            var code = ch - 0xAC00;
            syls.Add((code / 588, (code % 588) / 28, code % 28));
        }

        var output = new List<string>();
        for (var i = 0; i < syls.Count; i++)
        {
            var (ini, med, fin) = syls[i];
            var hasNext = i + 1 < syls.Count;
            var nextIni = hasNext ? syls[i + 1].Ini : -1;
            var prevFin = i > 0 ? syls[i - 1].Fin : 0;
            if (ini == 11 && prevFin != 0)
            {
                output.AddRange(KoFinalOnset[prevFin]);
            }
            else
            {
                output.AddRange(KoInitial[ini]);
            }

            output.AddRange(KoMedial[med]);
            if (fin == 0)
            {
                continue;
            }

            if (hasNext && nextIni == 11)
            {
                continue; // coda surfaces as the next syllable's onset (liaison)
            }

            var syms = KoFinal[fin];
            if (hasNext && syms.Length == 1 && (nextIni == 2 || nextIni == 6))
            {
                var mapped = syms[0] switch
                {
                    "k" => "ŋ",
                    "t" => "n",
                    "p" => "m",
                    _ => syms[0],
                };
                output.Add(mapped);
            }
            else
            {
                output.AddRange(syms);
            }
        }

        return output;
    }

    private int[] KoTokens(string word)
    {
        var ids = new List<int>();
        foreach (var symbol in KoreanWordSymbols(word))
        {
            if (_symToId.TryGetValue(symbol, out var id))
            {
                ids.Add(id);
            }
        }

        return ids.ToArray();
    }

    /// <summary>
    /// 把一行歌词拆成可读单元；读不出的字并入前一个可读单元（行首读不出则并进能读出的第一个单元）。
    /// </summary>
    public List<LyricAlignUnit> LineUnits(string text)
    {
        var raw = SplitUnits(text);
        var cores = new List<string>(raw.Count);
        foreach (var (start, end) in raw)
        {
            cores.Add(CoreText(text.Substring(start, end - start)));
        }

        var hasKana = false;
        var hasHangul = false;
        foreach (var ch in text)
        {
            if (IsKana(ch))
            {
                hasKana = true;
            }
            else if (IsHangul(ch))
            {
                hasHangul = true;
            }
        }

        var japanese = hasKana && !hasHangul;
        var korean = hasHangul && !hasKana;

        var result = new List<LyricAlignUnit>();
        var index = 0;
        while (index < raw.Count)
        {
            var (start, end) = raw[index];
            var piece = text.Substring(start, end - start);
            var core = cores[index];
            int[]? ids = null;

            if (korean && core.Length > 0 && AllHangul(core))
            {
                // Group contiguous Hangul units into one word; stop at spaces/punctuation.
                var j = index;
                while (j + 1 < raw.Count && cores[j + 1].Length > 0 && AllHangul(cores[j + 1]))
                {
                    var (sj, ej) = raw[j];
                    var pieceJ = text.Substring(sj, ej - sj);
                    if (pieceJ != cores[j])
                    {
                        break;
                    }

                    j++;
                }

                var word = string.Concat(cores.GetRange(index, j - index + 1));
                var wordIds = KoTokens(word);
                var wordEnd = raw[j].End;
                if (wordIds.Length > 0)
                {
                    result.Add(new LyricAlignUnit
                    {
                        Text = text.Substring(start, wordEnd - start),
                        Start = start,
                        End = wordEnd,
                        Tokens = wordIds,
                    });
                }
                else if (result.Count > 0)
                {
                    var last = result[^1];
                    last.Text += text.Substring(start, wordEnd - start);
                    last.End = wordEnd;
                }

                index = j + 1;
                continue;
            }

            if (japanese && core.Length > 0 && IsJapaneseCore(core))
            {
                (int Span, int[] Tokens)? matched = null;
                var maxSpan = Math.Min(_maxJaWord, raw.Count - index);
                for (var span = maxSpan; span > 1; span--)
                {
                    var allJp = true;
                    var builder = new System.Text.StringBuilder(span);
                    for (var k = 0; k < span; k++)
                    {
                        var c = cores[index + k];
                        if (c.Length == 0 || !IsJapaneseCore(c))
                        {
                            allJp = false;
                            break;
                        }

                        builder.Append(c);
                    }

                    if (!allJp)
                    {
                        continue;
                    }

                    if (_jaWords.TryGetValue(builder.ToString(), out var entry))
                    {
                        matched = (span, entry);
                        break;
                    }
                }

                if (matched is null && _jaWords.TryGetValue(core, out var singleEntry))
                {
                    matched = (1, singleEntry);
                }

                if (matched is { } m)
                {
                    var wordEnd = raw[index + m.Span - 1].End;
                    result.Add(new LyricAlignUnit
                    {
                        Text = text.Substring(start, wordEnd - start),
                        Start = start,
                        End = wordEnd,
                        Tokens = m.Tokens,
                    });
                    index += m.Span;
                    continue;
                }

                int[]? kanaIds = null;
                if (core.Length == 1 && IsKana(core[0]))
                {
                    _jaKana.TryGetValue(core, out kanaIds);
                }

                if (kanaIds is { Length: > 0 })
                {
                    result.Add(new LyricAlignUnit { Text = piece, Start = start, End = end, Tokens = kanaIds });
                }
                else if (result.Count > 0)
                {
                    var last = result[^1];
                    last.Text += piece;
                    last.End = end;
                }

                index++;
                continue;
            }

            if (core.Length == 1 && IsHan(core[0]))
            {
                var matched = false;
                var maxSpan = Math.Min(_maxZhWord, raw.Count - index);
                for (var span = maxSpan; span > 1; span--)
                {
                    var allHan = true;
                    var builder = new System.Text.StringBuilder(span);
                    for (var k = 0; k < span; k++)
                    {
                        var c = cores[index + k];
                        if (c.Length != 1 || !IsHan(c[0]))
                        {
                            allHan = false;
                            break;
                        }

                        builder.Append(c[0]);
                    }

                    if (!allHan)
                    {
                        continue;
                    }

                    if (_zhWords.TryGetValue(builder.ToString(), out var entry) && entry.Length == span)
                    {
                        for (var k = 0; k < span; k++)
                        {
                            var (s, e) = raw[index + k];
                            result.Add(new LyricAlignUnit
                            {
                                Text = text.Substring(s, e - s),
                                Start = s,
                                End = e,
                                Tokens = entry[k],
                            });
                        }

                        index += span;
                        matched = true;
                        break;
                    }
                }

                if (matched)
                {
                    continue;
                }

                if (_zhChars.TryGetValue(core[0], out var charIds))
                {
                    ids = charIds;
                }
            }
            else if (IsWordCore(core))
            {
                ids = EnTokens(core);
            }

            if (ids is { Length: > 0 })
            {
                result.Add(new LyricAlignUnit { Text = piece, Start = start, End = end, Tokens = ids });
            }
            else if (result.Count > 0)
            {
                var last = result[^1];
                last.Text += piece;
                last.End = end;
            }

            index++;
        }

        if (result.Count > 0 && result[^1].End < text.Length)
        {
            var last = result[^1];
            last.Text += text.Substring(last.End);
            last.End = text.Length;
        }

        if (result.Count > 0 && result[0].Start > 0)
        {
            var first = result[0];
            first.Text = text.Substring(0, first.Start) + first.Text;
            first.Start = 0;
        }

        return result;
    }
}
