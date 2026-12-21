using System.Text.RegularExpressions;

namespace Zilux2.Lyrics;

internal sealed class LyricAlignResult
{
    public int? OffsetMs { get; set; }

    public List<LyricAlignLineResponse> Lines { get; set; } = new();

    public int TrustedLines { get; set; }

    public int SungLines { get; set; }

    public int TotalLines { get; set; }
}

/// <summary>
/// 自研 CTC 强制歌词对齐（纯 CPU）：标准 CTC blank/符号状态 Viterbi、行时间软提示、
/// 整曲偏移估计后二次对齐、无时间戳歌词的倒放对照拒识、逐行置信度门控。
/// 与 tools/lyric-align/lyric_align/align.py 行为一致（独立实现，不移植第三方代码）。
/// </summary>
internal sealed class LyricAlignEngine
{
    private const int FrameMs = 20;
    private const int Vocab = 127;
    private const float NegInf = -1.0e30f;
    private const int HintSlackFrames = 20;
    private const float HintStep = 0.15f;
    private const float HintCap = 8.0f;
    // 学生模型后验偏软：实测对齐良好的歌词行置信度多在 0.01–0.08，旧值 0.10/0.06 会把它们全部
    // 判为不可信（自动逐词“不生效”）。阈值按学生模型重新校准；倒放对照与 10% 占比仍是兜底。
    private const float TrustConfidence = 0.015f;
    private const float TrustConfidenceTimed = 0.012f;
    private const float MinTrustedShare = 0.10f;
    private const int OffsetSpreadMs = 500;
    private const float MinOffsetShare = 0.5f;
    private const float ReverseEvidenceRatio = 1.35f;
    private const long MaxCells = 120_000_000;

    private static readonly Regex SectionRegex = new(
        @"^\s*[\[【]\s*(?:" +
        @"verse|pre-?chorus|post-?chorus|chorus|bridge|intro|outro|hook|refrain|interlude|instrumental|break|solo|rap|spoken|sample|" +
        @"主歌|副歌|前奏|间奏|間奏|尾奏|尾聲|過門|过门|哼唱|纯音乐|純音樂|[ABC]メロ|サビ|" +
        @"イントロ|アウトロ|ブリッジ|コーラス|후렴|간주|전주|후주|브릿지|코러스|인트로|아웃트로" +
        @")(?:[\s\d:：/·.\-].*)?[\]】]\s*$",
        RegexOptions.IgnoreCase | RegexOptions.CultureInvariant | RegexOptions.Compiled);

    private static readonly Regex CreditRegex = new(
        @"^\s*(?:作词|作詞|作曲|编曲|編曲|制作人?|製作人?|监制|監製|混音|母带|母帶|录音|錄音|和声|和聲|吉他|贝斯|貝斯|鼓|键盘|鍵盤|钢琴|鋼琴|弦乐|弦樂|出品|发行|發行|策划|策劃|演唱|原唱|翻唱|词|詞|曲|歌詞|작사|작곡|편곡|가창|보컬|원곡|번안|op|sp|isrc|lyricist|composer|arranger|producer|mix(?:ed)?|master(?:ed|ing)?|vocals?|written|music|lyrics?|recorded|engineered|performed)\s*[:：]",
        RegexOptions.IgnoreCase | RegexOptions.CultureInvariant | RegexOptions.Compiled);

    private static readonly Regex CreditHintRegex = new(
        @"版权所有|版權所有|未经许可|未經許可|翻录必究|翻錄必究|all rights reserved|©|℗|op/sp|op :|sp :",
        RegexOptions.IgnoreCase | RegexOptions.CultureInvariant | RegexOptions.Compiled);

    private sealed class SungLine
    {
        public int Index;
        public string Text = string.Empty;
        public long? TimeMs;
        public List<LyricAlignUnit> Units = new();
        public int TokenCount;
    }

    private sealed class LineAlignment
    {
        public SungLine Line = null!;
        public List<(LyricAlignUnit Unit, int First, int Last)> Fitted = new();
        public float Confidence;
    }

    private sealed class SpanResult
    {
        public int[] First = Array.Empty<int>();
        public int[] Last = Array.Empty<int>();
        public float[] Evidence = Array.Empty<float>();
    }

    private static bool IsUnsungLine(string text)
    {
        var stripped = (text ?? string.Empty).Trim();
        if (stripped.Length == 0)
        {
            return true;
        }

        if (SectionRegex.IsMatch(stripped) || CreditRegex.IsMatch(stripped))
        {
            return true;
        }

        return stripped.Length <= 80 && CreditHintRegex.IsMatch(stripped);
    }

    public static LyricAlignResult Align(
        float[] logp,
        int frames,
        IReadOnlyList<LyricAlignLineRequest> inputLines,
        LyricAlignPronouncer pronouncer,
        bool ignoreTrust = false)
    {
        var result = new LyricAlignResult { TotalLines = inputLines.Count };
        var sung = new List<SungLine>();
        for (var index = 0; index < inputLines.Count; index++)
        {
            var request = inputLines[index];
            var text = request.Text ?? string.Empty;
            if (IsUnsungLine(text))
            {
                continue;
            }

            var units = pronouncer.LineUnits(text);
            if (units.Count == 0)
            {
                continue;
            }

            long? timeMs = null;
            if (request.TimeMs is { } raw && raw >= 0)
            {
                timeMs = raw;
            }

            var line = new SungLine
            {
                Index = index,
                Text = text,
                TimeMs = timeMs,
                Units = units,
            };
            foreach (var unit in units)
            {
                line.TokenCount += unit.Tokens.Length;
            }

            sung.Add(line);
        }

        result.SungLines = sung.Count;
        result.Lines = new List<LyricAlignLineResponse>(inputLines.Count);
        for (var i = 0; i < inputLines.Count; i++)
        {
            result.Lines.Add(new LyricAlignLineResponse { Index = i });
        }

        if (sung.Count == 0 || frames < 2)
        {
            return result;
        }

        var timedLines = sung.Where(line => line.TimeMs.HasValue).ToList();
        var timed = timedLines.Count >= 2;
        int? offsetMs = null;
        var lineResults = new Dictionary<int, LineAlignment>();

        if (timed)
        {
            var estimated = EstimateOffset(logp, frames, timedLines);
            if (estimated.HasValue)
            {
                offsetMs = estimated.Value;
                foreach (var line in sung)
                {
                    if (!line.TimeMs.HasValue)
                    {
                        continue;
                    }

                    var hint = (int)Math.Round((line.TimeMs.Value + offsetMs.Value) / (double)FrameMs);
                    var w0 = Math.Max(0, hint - 200);
                    var w1 = Math.Min(frames, hint + 260 + Math.Max(120, 15 * line.TokenCount));
                    var aligned = AlignSingleLine(logp, frames, line, hint, w0, w1);
                    if (aligned is not null)
                    {
                        lineResults[line.Index] = aligned;
                    }
                }

                // 偏移合理性校验：按该偏移逐行对齐后，各行必须按顺序且基本不重叠
                // （行终点是音素峰跨度，正常歌词下一行起点不会明显早于上一行终点）。
                // 高置信度但时间重叠说明偏移估计错误（模型对某语言不熟时会出现），
                // 放弃该偏移，回退到整曲 DP（带倒放对照，歌词对不上会整体拒绝）。
                var previousEnd = -1;
                var consistent = true;
                foreach (var line in sung)
                {
                    if (!lineResults.TryGetValue(line.Index, out var alignedLine) || alignedLine.Fitted.Count == 0)
                    {
                        continue;
                    }

                    var startFrame = alignedLine.Fitted[0].First;
                    var endFrame = alignedLine.Fitted[^1].Last;
                    if (previousEnd >= 0 && startFrame < previousEnd - 15)
                    {
                        consistent = false;
                        break;
                    }

                    if (endFrame > previousEnd)
                    {
                        previousEnd = endFrame;
                    }
                }

                if (!consistent)
                {
                    offsetMs = null;
                    lineResults.Clear();
                }
            }
        }

        var needGlobal = !timed || offsetMs is null;
        if (needGlobal)
        {
            AlignGlobal(logp, frames, sung, lineResults, checkIdentity: !ignoreTrust);
        }

        var trustedCount = 0;
        var previousTrustedStart = -1;
        foreach (var line in sung)
        {
            if (!lineResults.TryGetValue(line.Index, out var aligned))
            {
                continue;
            }

            var threshold = offsetMs.HasValue && line.TimeMs.HasValue
                ? TrustConfidenceTimed
                : TrustConfidence;
            if (!ignoreTrust && aligned.Confidence < threshold)
            {
                continue;
            }

            var words = new List<LyricAlignWordResponse>(aligned.Fitted.Count);
            foreach (var (unit, first, last) in aligned.Fitted)
            {
                var startMs = first * FrameMs;
                var endMs = (last + 1) * FrameMs;
                if (words.Count > 0 && startMs < words[^1].StartMs)
                {
                    startMs = words[^1].StartMs;
                }

                if (endMs <= startMs)
                {
                    endMs = startMs + FrameMs;
                }

                words.Add(new LyricAlignWordResponse
                {
                    Text = unit.Text,
                    StartMs = startMs,
                    EndMs = endMs,
                    Start = unit.Start,
                    End = unit.End,
                });
            }

            if (words.Count == 0)
            {
                continue;
            }

            var lineStart = words[0].StartMs;
            if (!ignoreTrust && previousTrustedStart >= 0 && lineStart < previousTrustedStart)
            {
                continue;
            }

            previousTrustedStart = lineStart;
            var entry = result.Lines[line.Index];
            entry.Trusted = true;
            entry.Confidence = MathF.Round(aligned.Confidence, 4);
            entry.StartMs = lineStart;
            entry.EndMs = words[^1].EndMs;
            entry.Words = words;
            trustedCount++;
        }

        if (!ignoreTrust && (trustedCount == 0 || trustedCount < MinTrustedShare * sung.Count))
        {
            foreach (var entry in result.Lines)
            {
                entry.Trusted = false;
                entry.Words = new List<LyricAlignWordResponse>();
                entry.StartMs = null;
                entry.EndMs = null;
            }

            trustedCount = 0;
        }

        result.OffsetMs = offsetMs;
        result.TrustedLines = trustedCount;
        return result;
    }

    // ── single line / offset estimation ──────────────────────────────────

    private static LineAlignment? AlignSingleLine(
        float[] logp,
        int totalFrames,
        SungLine line,
        int? hintGlobal,
        int windowStart,
        int windowEnd)
    {
        if (windowEnd <= windowStart)
        {
            return null;
        }

        var tokens = new List<int>(line.TokenCount);
        foreach (var unit in line.Units)
        {
            tokens.AddRange(unit.Tokens);
        }

        int[]? hintTokens = null;
        int[]? hintFrames = null;
        if (hintGlobal.HasValue)
        {
            hintTokens = new[] { 0 };
            hintFrames = new[] { hintGlobal.Value - windowStart };
        }

        var spans = Viterbi(logp, totalFrames, tokens.ToArray(), windowStart, windowEnd, hintTokens, hintFrames);
        if (spans is null)
        {
            return null;
        }

        var fitted = new List<(LyricAlignUnit, int, int)>(line.Units.Count);
        var cursor = 0;
        foreach (var unit in line.Units)
        {
            var n = unit.Tokens.Length;
            var first = int.MaxValue;
            var last = int.MinValue;
            for (var k = 0; k < n; k++)
            {
                var tokenIndex = cursor + k;
                if (spans.First[tokenIndex] < 0)
                {
                    return null;
                }

                first = Math.Min(first, spans.First[tokenIndex]);
                last = Math.Max(last, spans.Last[tokenIndex]);
            }

            cursor += n;
            fitted.Add((unit, first, last));
        }

        return new LineAlignment
        {
            Line = line,
            Fitted = fitted,
            Confidence = LineConfidence(spans.Evidence, 0, tokens.Count),
        };
    }

    private static int? EstimateOffset(float[] logp, int frames, List<SungLine> timedLines)
    {
        var shifts = new List<int>();
        foreach (var line in timedLines)
        {
            if (!line.TimeMs.HasValue)
            {
                continue;
            }

            var hint = (int)Math.Round(line.TimeMs.Value / (double)FrameMs);
            var w0 = Math.Max(0, hint - 300);
            var w1 = Math.Min(frames, hint + 300 + Math.Max(120, 15 * line.TokenCount));
            var aligned = AlignSingleLine(logp, frames, line, null, w0, w1);
            if (aligned is null || aligned.Confidence < 0.015f || aligned.Fitted.Count == 0)
            {
                continue;
            }

            var startGlobal = aligned.Fitted[0].First;
            shifts.Add(startGlobal * FrameMs - (int)line.TimeMs.Value);
        }

        if (shifts.Count == 0)
        {
            return null;
        }

        shifts.Sort();
        var bestCount = 0;
        var bestStart = 0;
        var bestEnd = 0;
        var left = 0;
        for (var right = 0; right < shifts.Count; right++)
        {
            while (shifts[right] - shifts[left] > OffsetSpreadMs)
            {
                left++;
            }

            var count = right - left + 1;
            if (count > bestCount)
            {
                bestCount = count;
                bestStart = left;
                bestEnd = right;
            }
        }

        var needed = Math.Max(2, (int)Math.Ceiling(MinOffsetShare * timedLines.Count));
        if (bestCount < needed || bestCount < Math.Min(2, timedLines.Count))
        {
            return null;
        }

        var mid = (bestStart + bestEnd) / 2;
        if ((bestEnd - bestStart + 1) % 2 == 1)
        {
            return shifts[mid];
        }

        return (int)Math.Round((shifts[mid] + shifts[mid + 1]) / 2.0);
    }

    // ── whole-song alignment ─────────────────────────────────────────────

    private static void AlignGlobal(
        float[] logp,
        int frames,
        List<SungLine> sung,
        Dictionary<int, LineAlignment> lineResults,
        bool checkIdentity)
    {
        var allTokens = new List<int>();
        foreach (var line in sung)
        {
            foreach (var unit in line.Units)
            {
                allTokens.AddRange(unit.Tokens);
            }
        }

        if (allTokens.Count == 0)
        {
            return;
        }

        var cells = (long)frames * (2L * allTokens.Count + 1);
        if (cells > MaxCells)
        {
            AlignChunked(logp, frames, sung, lineResults);
            return;
        }

        var spans = Viterbi(logp, frames, allTokens.ToArray(), 0, frames, null, null);
        if (spans is null)
        {
            return;
        }

        if (checkIdentity)
        {
            var reversed = new int[allTokens.Count];
            for (var i = 0; i < reversed.Length; i++)
            {
                reversed[i] = allTokens[allTokens.Count - 1 - i];
            }

            var reversedSpans = Viterbi(logp, frames, reversed, 0, frames, null, null);
            if (reversedSpans is not null)
            {
                var realMean = Mean(spans.Evidence, 0, spans.Evidence.Length);
                var reversedMean = Mean(reversedSpans.Evidence, 0, reversedSpans.Evidence.Length);
                if (realMean - reversedMean < MathF.Log(ReverseEvidenceRatio))
                {
                    return;
                }
            }
        }

        var cursor = 0;
        foreach (var line in sung)
        {
            var count = line.TokenCount;
            if (cursor + count > spans.First.Length)
            {
                break;
            }

            var fitted = new List<(LyricAlignUnit, int, int)>(line.Units.Count);
            var unitCursor = 0;
            var ok = true;
            foreach (var unit in line.Units)
            {
                var n = unit.Tokens.Length;
                var first = int.MaxValue;
                var last = int.MinValue;
                for (var k = 0; k < n; k++)
                {
                    var tokenIndex = cursor + unitCursor + k;
                    if (spans.First[tokenIndex] < 0)
                    {
                        ok = false;
                        break;
                    }

                    first = Math.Min(first, spans.First[tokenIndex]);
                    last = Math.Max(last, spans.Last[tokenIndex]);
                }

                if (!ok)
                {
                    break;
                }

                unitCursor += n;
                fitted.Add((unit, first, last));
            }

            if (ok)
            {
                lineResults[line.Index] = new LineAlignment
                {
                    Line = line,
                    Fitted = fitted,
                    Confidence = LineConfidence(spans.Evidence, cursor, count),
                };
            }

            cursor += count;
        }
    }

    /// <summary>超长歌词/音频的兜底：按整行切块、按 token 占比分配时间范围分别对齐。</summary>
    private static void AlignChunked(
        float[] logp,
        int frames,
        List<SungLine> sung,
        Dictionary<int, LineAlignment> lineResults)
    {
        var totalTokens = sung.Sum(line => line.TokenCount);
        if (totalTokens == 0)
        {
            return;
        }

        var chunk = new List<SungLine>();
        var chunkTokens = 0;
        var chunkStartFrame = 0;
        var tokensBefore = 0;

        void Flush(int endFrame)
        {
            if (chunk.Count == 0)
            {
                return;
            }

            var tokens = new List<int>();
            foreach (var line in chunk)
            {
                foreach (var unit in line.Units)
                {
                    tokens.AddRange(unit.Tokens);
                }
            }

            if ((long)(endFrame - chunkStartFrame) * (2L * tokens.Count + 1) > MaxCells)
            {
                // Even one chunk is too large; skip to avoid a memory spike.
                return;
            }

            var spans = Viterbi(logp, frames, tokens.ToArray(), chunkStartFrame, endFrame, null, null);
            if (spans is null)
            {
                return;
            }

            var cursor = 0;
            foreach (var line in chunk)
            {
                var fitted = new List<(LyricAlignUnit, int, int)>(line.Units.Count);
                var unitCursor = 0;
                var ok = true;
                foreach (var unit in line.Units)
                {
                    var n = unit.Tokens.Length;
                    var first = int.MaxValue;
                    var last = int.MinValue;
                    for (var k = 0; k < n; k++)
                    {
                        var tokenIndex = cursor + unitCursor + k;
                        if (spans.First[tokenIndex] < 0)
                        {
                            ok = false;
                            break;
                        }

                        first = Math.Min(first, spans.First[tokenIndex]);
                        last = Math.Max(last, spans.Last[tokenIndex]);
                    }

                    if (!ok)
                    {
                        break;
                    }

                    unitCursor += n;
                    fitted.Add((unit, first, last));
                }

                if (ok)
                {
                    lineResults[line.Index] = new LineAlignment
                    {
                        Line = line,
                        Fitted = fitted,
                        Confidence = LineConfidence(spans.Evidence, cursor, line.TokenCount),
                    };
                }

                cursor += line.TokenCount;
            }
        }

        for (var i = 0; i < sung.Count; i++)
        {
            var line = sung[i];
            var projected = (long)(2 * (chunkTokens + line.TokenCount) + 1) * frames;
            if (chunk.Count > 0 && projected > MaxCells)
            {
                var endFrame = Math.Max(chunkStartFrame + 1, frames * (tokensBefore + chunkTokens) / totalTokens);
                Flush(endFrame);
                chunkStartFrame = endFrame;
                tokensBefore += chunkTokens;
                chunk.Clear();
                chunkTokens = 0;
            }

            chunk.Add(line);
            chunkTokens += line.TokenCount;
        }

        if (chunk.Count > 0)
        {
            Flush(frames);
        }
    }

    // ── CTC Viterbi ──────────────────────────────────────────────────────

    private static float HintCost(int frame, int hintFrame)
    {
        var distance = Math.Abs(frame - hintFrame);
        if (distance <= HintSlackFrames)
        {
            return 0f;
        }

        return MathF.Min(HintCap, HintStep * (distance - HintSlackFrames));
    }

    private static SpanResult? Viterbi(
        float[] logp,
        int totalFrames,
        int[] tokens,
        int windowStart,
        int windowEnd,
        int[]? hintTokens,
        int[]? hintFrames)
    {
        var count = tokens.Length;
        var frames = windowEnd - windowStart;
        if (count == 0 || frames <= 0 || windowStart < 0 || windowEnd > totalFrames)
        {
            return null;
        }

        var states = 2 * count + 1;
        if ((long)frames * states > MaxCells)
        {
            return null;
        }

        var skipOk = new bool[states];
        for (var i = 1; i < count; i++)
        {
            if (tokens[i] != tokens[i - 1])
            {
                skipOk[2 * i + 1] = true;
            }
        }

        var hintForState = new int[states];
        Array.Fill(hintForState, -1);
        if (hintTokens is not null && hintFrames is not null)
        {
            for (var i = 0; i < hintTokens.Length && i < hintFrames.Length; i++)
            {
                var tokenIndex = hintTokens[i];
                if (tokenIndex >= 0 && tokenIndex < count)
                {
                    hintForState[2 * tokenIndex + 1] = hintFrames[i];
                }
            }
        }

        var hasHints = hintForState.Any(h => h >= 0);
        var steps = new byte[frames * states];
        var prev = new float[states];
        var cur = new float[states];
        Array.Fill(prev, NegInf);
        var row0 = windowStart * Vocab;
        prev[0] = logp[row0];
        if (count > 0)
        {
            var penalty = hintForState[1] >= 0 ? HintCost(0, hintForState[1]) : 0f;
            prev[1] = logp[row0 + tokens[0]] - penalty;
        }

        for (var t = 1; t < frames; t++)
        {
            var row = (windowStart + t) * Vocab;
            var blankEmission = logp[row];
            var stepBase = t * states;
            for (var s = 0; s < states; s++)
            {
                float best;
                byte code;
                if (s == 0)
                {
                    best = prev[0];
                    code = 0;
                }
                else
                {
                    var stay = prev[s];
                    var move = prev[s - 1];
                    best = move;
                    code = 1;
                    if (stay > best)
                    {
                        best = stay;
                        code = 0;
                    }

                    if (s >= 2 && skipOk[s])
                    {
                        var skip = prev[s - 2];
                        if (skip > best)
                        {
                            best = skip;
                            code = 2;
                        }
                    }

                    var hint = hasHints ? hintForState[s] : -1;
                    if (hint >= 0)
                    {
                        var penalty = HintCost(t, hint);
                        if (penalty > 0f)
                        {
                            var enterMove = prev[s - 1];
                            var enterSkip = s >= 2 && skipOk[s] ? prev[s - 2] : NegInf;
                            var enter = enterMove >= enterSkip ? enterMove : enterSkip;
                            var enterCode = (byte)(enterMove >= enterSkip ? 1 : 2);
                            enter -= penalty;
                            if (enter >= stay)
                            {
                                best = enter;
                                code = enterCode;
                            }
                            else
                            {
                                best = stay;
                                code = 0;
                            }
                        }
                    }
                }

                float emission;
                if ((s & 1) == 0)
                {
                    emission = blankEmission;
                }
                else
                {
                    emission = logp[row + tokens[(s - 1) >> 1]];
                }

                cur[s] = best + emission;
                steps[stepBase + s] = code;
            }

            (prev, cur) = (cur, prev);
        }

        var finalState = states - 2;
        if (count > 0 && prev[states - 1] > prev[states - 2])
        {
            finalState = states - 1;
        }

        var finalScore = prev[finalState];
        if (float.IsNaN(finalScore) || finalScore <= NegInf / 2)
        {
            return null;
        }

        var first = new int[count];
        var last = new int[count];
        var evidence = new float[count];
        Array.Fill(first, -1);
        Array.Fill(last, -1);
        Array.Fill(evidence, NegInf);
        var state = finalState;
        for (var t = frames - 1; t >= 0; t--)
        {
            if ((state & 1) == 1)
            {
                var tokenIndex = (state - 1) >> 1;
                if (tokenIndex >= 0 && tokenIndex < count)
                {
                    var globalFrame = windowStart + t;
                    first[tokenIndex] = globalFrame;
                    if (last[tokenIndex] < 0)
                    {
                        last[tokenIndex] = globalFrame;
                    }

                    var value = logp[(windowStart + t) * Vocab + tokens[tokenIndex]];
                    if (value > evidence[tokenIndex])
                    {
                        evidence[tokenIndex] = value;
                    }
                }
            }

            if (t > 0)
            {
                state -= steps[t * states + state];
            }
        }

        return new SpanResult { First = first, Last = last, Evidence = evidence };
    }

    private static float LineConfidence(float[] evidence, int start, int count)
    {
        if (count <= 0)
        {
            return 0f;
        }

        double sum = 0;
        for (var i = 0; i < count; i++)
        {
            var value = evidence[start + i];
            if (value <= NegInf / 2)
            {
                return 0f;
            }

            sum += value;
        }

        return MathF.Exp((float)(sum / count));
    }

    private static float Mean(float[] values, int start, int count)
    {
        if (count <= 0)
        {
            return NegInf;
        }

        double sum = 0;
        for (var i = 0; i < count; i++)
        {
            sum += values[start + i];
        }

        return (float)(sum / count);
    }
}
