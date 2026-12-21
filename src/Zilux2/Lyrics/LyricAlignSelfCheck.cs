using System.IO;
using System.Text;
using Microsoft.ML.OnnxRuntime;
using Microsoft.ML.OnnxRuntime.Tensors;

namespace Zilux2.Lyrics;

/// <summary>
/// 离线自检（ZILUX2_LYRIC_ALIGN_SELFTEST=1）：验证 C# 特征前端/重采样与 Python 训练脚本的
/// 黄金值一致，并用合成帧概率验证对齐器（有行时间、偏移估计、无时间戳、错歌词拒识）。
/// 结果写入 %LOCALAPPDATA%\Zilux2\lyric-align-selftest.txt，退出码为失败数（上限 1）。
/// </summary>
internal static class LyricAlignSelfCheck
{
    public static bool IsRequested =>
        string.Equals(Environment.GetEnvironmentVariable("ZILUX2_LYRIC_ALIGN_SELFTEST"), "1", StringComparison.Ordinal);

    private static readonly (int Frame, int Band, float Value)[] MelGolden =
    {
        (0, 0, 0.730898f), (0, 10, 0.521541f), (0, 40, -0.203966f), (0, 79, -3.912238f),
        (10, 0, -6.266744f), (10, 10, -9.699610f), (10, 40, -11.970798f), (10, 79, -13.815511f),
        (50, 0, -6.326437f), (50, 10, -9.324714f), (50, 40, -11.970537f), (50, 79, -13.815511f),
        (100, 0, 0.730898f), (100, 10, 0.521541f), (100, 40, -0.203966f), (100, 79, -3.912238f),
    };

    public static int Run()
    {
        var report = new List<string>();
        var failures = 0;
        void Check(bool condition, string name)
        {
            report.Add((condition ? "PASS " : "FAIL ") + name);
            if (!condition)
            {
                failures++;
            }
        }

        // 1) log-mel golden values (same deterministic 1 s signal as the Python tests).
        try
        {
            const int samples = 16000;
            var audio = new float[samples];
            for (var i = 0; i < samples; i++)
            {
                audio[i] = (float)(0.5 * Math.Sin(2.0 * Math.PI * 1000.0 * i / 16000.0)
                    + 0.02 * Math.Sin(2.0 * Math.PI * 137.0 * i / 16000.0));
            }

            var mel = LyricAlignFeatures.LogMel(audio);
            Check(mel.Length == (samples / 160 + 1) * 80, $"mel shape {mel.Length}");
            var maxDiff = 0f;
            var detail = new StringBuilder();
            foreach (var (frame, band, value) in MelGolden)
            {
                var got = mel[frame * 80 + band];
                var diff = MathF.Abs(got - value);
                if (diff > 1e-3f && detail.Length < 160)
                {
                    detail.Append($" f{frame}b{band}:got={got:F4}/exp={value:F4}");
                }

                maxDiff = MathF.Max(maxDiff, diff);
            }

            Check(maxDiff < 1e-3f, $"mel golden maxDiff={maxDiff:E3}{detail}");
        }
        catch (Exception exception)
        {
            Check(false, "mel golden threw " + exception.Message);
        }

        // 2) resampler golden values (44.1 kHz sine, 0.5 s).
        try
        {
            const int rate = 44100;
            var tone = new float[rate];
            for (var i = 0; i < tone.Length; i++)
            {
                tone[i] = (float)(0.6 * Math.Sin(2.0 * Math.PI * 1000.0 * i / rate));
            }

            var tempDir = Path.Combine(Path.GetTempPath(), "zilux2-lyric-align-selftest");
            Directory.CreateDirectory(tempDir);
            var wav = Path.Combine(tempDir, "tone44k.wav");
            WriteWavMono16(wav, tone, rate);
            var ok = LyricAlignAudio.TryDecode16k(wav, 60, out var outSamples, out _, out var error);
            Check(ok && outSamples.Length == 16000, $"resample length ok={ok} len={outSamples.Length} {error}");
            if (ok && outSamples.Length == 16000)
            {
                float[] gold = { 0.022787f, -0.0f, 0.0f, 0.0f, -0.225346f };
                int[] at = { 0, 1000, 4000, 8000, 15999 };
                var diff = 0f;
                for (var k = 0; k < gold.Length; k++)
                {
                    diff = MathF.Max(diff, MathF.Abs(outSamples[at[k]] - gold[k]));
                }

                Check(diff < 5e-3f, $"resample golden maxDiff={diff:E3}");
            }
        }
        catch (Exception exception)
        {
            Check(false, "resampler threw " + exception.Message);
        }

        // 3) pronunciation + alignment synthetic checks (requires model assets for pron.json.gz).
        try
        {
            var assets = LyricAlignAssets.Resolve();
            if (assets is null)
            {
                report.Add("SKIP pron/engine (no lyric-align assets found)");
            }
            else
            {
                var pron = LyricAlignPronouncer.Load(assets.PronunciationPath);
                var u1 = pron.LineUnits("我们一起唱这首歌");
                Check(
                    u1.Count == 8 && u1[0].Tokens.SequenceEqual(new[] { 24, 45 }),
                    $"pron 我 tokens={string.Join(",", u1.Count > 0 ? u1[0].Tokens : Array.Empty<int>())}");
                var u2 = pron.LineUnits("音乐");
                Check(
                    u2.Count == 2 && u2[1].Tokens.SequenceEqual(new[] { 28, 51 }),
                    $"pron 音乐 tokens={string.Join("|", u2.Select(u => string.Join(",", u.Tokens)))}");
                var u3 = pron.LineUnits("hello world, don't stop");
                Check(
                    u3.Count == 4 && string.Concat(u3.Select(u => u.Text)) == "hello world, don't stop",
                    $"pron english units={string.Join("|", u3.Select(u => u.Text))}");
                if (pron.JapaneseWords > 0)
                {
                    var u4 = pron.LineUnits("夜に駆ける");
                    Check(
                        u4.Count == 3
                            && u4[0].Text == "夜"
                            && u4[0].Tokens.SequenceEqual(new[] { 13, 18, 80, 67 })
                            && u4[2].Tokens.SequenceEqual(new[] { 14, 4, 14, 8, 80, 67 }),
                        $"pron ja units={string.Join("|", u4.Select(u => u.Text))} tok0={string.Join(",", u4.Count > 0 ? u4[0].Tokens : Array.Empty<int>())}");
                    var u5 = pron.LineUnits("아리랑 아리랑 아라리요");
                    Check(
                        u5.Count == 3
                            && u5[0].Text == "아리랑 "
                            && u5[0].Tokens.SequenceEqual(new[] { 4, 80, 12, 80, 4, 35 })
                            && u5[2].Tokens.SequenceEqual(new[] { 4, 80, 4, 80, 12, 13, 18 }),
                        $"pron ko units={string.Join("|", u5.Select(u => u.Text))} tok0={string.Join(",", u5.Count > 0 ? u5[0].Tokens : Array.Empty<int>())}");
                }
                else
                {
                    report.Add("SKIP pron ja/ko (pron.json.gz without ja_words)");
                }

                RunEngineChecks(pron, Check);
            }
        }
        catch (Exception exception)
        {
            Check(false, "pron/engine threw " + exception.Message);
        }

        // 4) ONNX model smoke test: real session, expected dims and in-bounds core stitch.
        try
        {
            var assets = LyricAlignAssets.Resolve();
            if (assets is null)
            {
                report.Add("SKIP onnx (no lyric-align assets found)");
            }
            else
            {
                using var session = new InferenceSession(
                    assets.ModelPath,
                    new SessionOptions
                    {
                        GraphOptimizationLevel = GraphOptimizationLevel.ORT_ENABLE_ALL,
                        IntraOpNumThreads = 2,
                        InterOpNumThreads = 1,
                    });
                var window = new float[LyricAlignFeatures.NMels * LyricAlignFeatures.WindowMelFrames];
                var input = new DenseTensor<float>(
                    window, new[] { 1, 1, LyricAlignFeatures.NMels, LyricAlignFeatures.WindowMelFrames });
                using var outputs = session.Run(new[] { NamedOnnxValue.CreateFromTensor("mel", input) });
                var dense = outputs[0].AsTensor<float>().ToDenseTensor();
                var dims = string.Join("x", dense.Dimensions.ToArray());
                var finite = true;
                foreach (var value in dense.Buffer.Span)
                {
                    if (!float.IsFinite(value))
                    {
                        finite = false;
                        break;
                    }
                }

                var outputFrames = dense.Dimensions[1];
                var coreStart = LyricAlignFeatures.ContextMelFrames / 2;
                var coreEnd = outputFrames - LyricAlignFeatures.ContextMelFrames / 2;
                Check(
                    dense.Dimensions.Length == 3
                    && outputFrames == LyricAlignFeatures.WindowMelFrames / 2
                    && dense.Dimensions[2] == LyricAlignAssets.VocabSize
                    && coreEnd - coreStart == LyricAlignFeatures.CoreMelFrames / 2
                    && finite,
                    $"onnx smoke dims={dims} core={coreStart}..{coreEnd} finite={finite}");
            }
        }
        catch (Exception exception)
        {
            Check(false, "onnx smoke threw " + exception.Message);
        }

        // 5) End-to-end service pipeline on a synthetic local WAV (decode -> mel -> ONNX -> align -> cache).
        try
        {
            var assets = LyricAlignAssets.Resolve();
            if (assets is null)
            {
                report.Add("SKIP service (no lyric-align assets found)");
            }
            else
            {
                const int rate = 16000;
                var samples = new float[rate * 8];
                for (var i = 0; i < samples.Length; i++)
                {
                    var t = i / (double)rate;
                    var pulse = Math.Max(0.0, Math.Sin(2.0 * Math.PI * 3.0 * t));
                    samples[i] = (float)(0.3 * Math.Sin(2.0 * Math.PI * 220.0 * t
                        * (1.0 + 0.1 * Math.Sin(2.0 * Math.PI * 1.5 * t))) * pulse);
                }

                var tempDir = Path.Combine(Path.GetTempPath(), "zilux2-lyric-align-selftest");
                Directory.CreateDirectory(tempDir);
                var wav = Path.Combine(tempDir, "selftest.wav");
                WriteWavMono16(wav, samples, rate);
                using var analysis = new Analysis.TrackAnalysisService(
                    new Dictionary<string, Online.IOnlineMusicProvider>(),
                    null,
                    rel => string.Equals(rel, "selftest.wav", StringComparison.Ordinal) ? wav : null);
                using var service = new LyricAlignService(analysis);
                var lines = new List<LyricAlignLineRequest>
                {
                    new() { Text = "我们一起唱这首歌", TimeMs = 1500 },
                    new() { Text = "hello world stop", TimeMs = 4500 },
                };
                var outcome = service.AlignAsync(
                    new LyricAlignRequest { Source = "local", Rel = "selftest.wav", Force = true, Lines = lines },
                    CancellationToken.None).GetAwaiter().GetResult();
                Check(
                    outcome.Ok && outcome.Response is { Ok: true } response
                    && response.Lines.Count == 2 && response.Stats.TotalLines == 2 && response.Model.Length > 0,
                    $"service e2e ok={outcome.Ok} code={outcome.Code} lines={outcome.Response?.Lines.Count} " +
                    $"trusted={outcome.Response?.Stats.TrustedLines} msg={outcome.Message}");
                if (outcome.Ok)
                {
                    var second = service.AlignAsync(
                        new LyricAlignRequest { Source = "local", Rel = "selftest.wav", Lines = lines },
                        CancellationToken.None).GetAwaiter().GetResult();
                    Check(
                        second.Ok && second.Response?.Stats.Cached == true,
                        $"service cache cached={second.Response?.Stats.Cached}");
                }

                // 设置 → 模型里展示的状态字段，以及「校验」（重新读盘 + 丢弃运行时）后仍可正常对齐。
                var status = service.Status();
                Check(
                    status.Ok && status.Ready && status.Sha256 == assets.Sha256 && status.ModelBytes == assets.ModelBytes
                    && status.ModelFile == Path.GetFileName(assets.ModelPath)
                    && status.PronunciationFile == Path.GetFileName(assets.PronunciationPath)
                    && status.PronunciationBytes > 0 && status.Directory == assets.DirectoryPath,
                    $"service status ready={status.Ready} model={status.Model} dir={status.Directory ?? "-"} " +
                    $"files={status.ModelFile}/{status.PronunciationFile} pronBytes={status.PronunciationBytes}");
                var reloaded = service.Reload();
                var reloadedSha = reloaded.Sha256 ?? string.Empty;
                Check(
                    reloaded.Ready && !reloaded.PronunciationLoaded && reloaded.Sha256 == status.Sha256
                    && reloaded.Directory == status.Directory && reloaded.PronunciationBytes == status.PronunciationBytes,
                    $"service reload ready={reloaded.Ready} pronLoaded={reloaded.PronunciationLoaded} " +
                    $"sha={reloadedSha[..Math.Min(12, reloadedSha.Length)]}");
                var afterReload = service.AlignAsync(
                    new LyricAlignRequest { Source = "local", Rel = "selftest.wav", Force = true, Lines = lines },
                    CancellationToken.None).GetAwaiter().GetResult();
                Check(afterReload.Ok, $"service align after reload ok={afterReload.Ok} code={afterReload.Code}");
            }
        }
        catch (Exception exception)
        {
            Check(false, "service e2e threw " + exception.Message);
        }

        try
        {
            Directory.CreateDirectory(HostFolders.Root);
            File.WriteAllLines(Path.Combine(HostFolders.Root, "lyric-align-selftest.txt"), report, new UTF8Encoding(false));
        }
        catch
        {
            // 报告写不了不影响退出码。
        }

        HostLog.Info($"[lyricAlign] selftest failures={failures}");
        return failures == 0 ? 0 : 1;
    }

    private static void RunEngineChecks(LyricAlignPronouncer pron, Action<bool, string> check)
    {
        var timed = new List<LyricAlignLineRequest>
        {
            new() { Text = "我们一起唱这首歌", TimeMs = 1000 },
            new() { Text = "hello world stop", TimeMs = 5000 },
        };
        var logp = FakeSong(pron, timed, new[] { 50, 250 }, out var frames);
        var r1 = LyricAlignEngine.Align(logp, frames, timed, pron);
        check(
            r1.TrustedLines == 2 && r1.Lines[0].Trusted && r1.Lines[0].StartMs == 1000 && r1.Lines[1].StartMs == 5000 && r1.OffsetMs == 0,
            $"align timed trusted={r1.TrustedLines} start0={r1.Lines[0].StartMs} start1={r1.Lines[1].StartMs} offset={r1.OffsetMs}");

        var shifted = new List<LyricAlignLineRequest>
        {
            new() { Text = "我们一起唱这首歌", TimeMs = 2000 },
            new() { Text = "hello world stop", TimeMs = 6000 },
        };
        logp = FakeSong(pron, shifted, new[] { 50, 250 }, out frames);
        var r2 = LyricAlignEngine.Align(logp, frames, shifted, pron);
        check(
            r2.TrustedLines == 2 && r2.OffsetMs == -1000 && r2.Lines[0].StartMs == 1000,
            $"align offset trusted={r2.TrustedLines} offset={r2.OffsetMs} start0={r2.Lines[0].StartMs}");

        var untimed = new List<LyricAlignLineRequest>
        {
            new() { Text = "我们一起唱这首歌" },
            new() { Text = "hello world stop" },
        };
        logp = FakeSong(pron, untimed, new[] { 50, 250 }, out frames);
        var r3 = LyricAlignEngine.Align(logp, frames, untimed, pron);
        check(
            r3.TrustedLines == 2 && r3.Lines[0].StartMs == 1000 && r3.OffsetMs is null,
            $"align untimed trusted={r3.TrustedLines} start0={r3.Lines[0].StartMs} offset={r3.OffsetMs}");

        var wrong = new List<LyricAlignLineRequest>
        {
            new() { Text = "完全不同的一句歌词在这里" },
            new() { Text = "another entirely different phrase" },
        };
        logp = FakeSong(pron, untimed, new[] { 50, 250 }, out frames);
        var r4 = LyricAlignEngine.Align(logp, frames, wrong, pron);
        check(r4.TrustedLines == 0, $"align wrong lyrics trusted={r4.TrustedLines}");

        // 强制逐词（ignoreTrust）：跳过可信阈值 / 占比 / 倒放对照，返回原始对齐结果
        var r5 = LyricAlignEngine.Align(logp, frames, wrong, pron, ignoreTrust: true);
        check(
            r5.TrustedLines == 2 && r5.Lines[0].Words.Count > 0 && r5.Lines[0].StartMs is not null,
            $"align ignoreTrust trusted={r5.TrustedLines} words0={r5.Lines[0].Words.Count} start0={r5.Lines[0].StartMs}");

        // 偏移合理性校验：两行时间贴在一起（会算出错误偏移并产生重叠）时回退整曲 DP，仍按实际演唱位置输出
        var crowded = new List<LyricAlignLineRequest>
        {
            new() { Text = "hello world stop", TimeMs = 1000 },
            new() { Text = "hello world stop", TimeMs = 1100 },
        };
        logp = FakeSong(pron, crowded, new[] { 50, 250 }, out frames);
        var r6 = LyricAlignEngine.Align(logp, frames, crowded, pron);
        check(
            r6.TrustedLines == 2 && r6.Lines[0].StartMs == 1000 && r6.Lines[1].StartMs == 5000 && r6.OffsetMs is null,
            $"align offset guard trusted={r6.TrustedLines} starts={r6.Lines[0].StartMs},{r6.Lines[1].StartMs} offset={r6.OffsetMs}");
    }

    /// <summary>Builds frame log-probabilities where tokens are placed every 2 frames at known positions.</summary>
    private static float[] FakeSong(
        LyricAlignPronouncer pron,
        List<LyricAlignLineRequest> lines,
        int[] lineStarts,
        out int frames)
    {
        const int vocab = 127;
        frames = lineStarts[^1] + 400;
        var scores = new float[frames * vocab];
        Array.Fill(scores, -12f);
        for (var t = 0; t < frames; t++)
        {
            scores[t * vocab] = 0f; // blank
        }

        var lineCursor = 0;
        for (var i = 0; i < lines.Count; i++)
        {
            var units = pron.LineUnits(lines[i].Text);
            if (units.Count == 0)
            {
                continue;
            }

            var p = lineStarts[lineCursor++];
            foreach (var unit in units)
            {
                foreach (var token in unit.Tokens)
                {
                    scores[p * vocab] = -8f;
                    scores[p * vocab + token] = 0f;
                    p += 2;
                }
            }
        }

        // log-softmax per frame
        var logp = new float[frames * vocab];
        for (var t = 0; t < frames; t++)
        {
            var row = t * vocab;
            var max = float.NegativeInfinity;
            for (var v = 0; v < vocab; v++)
            {
                if (scores[row + v] > max)
                {
                    max = scores[row + v];
                }
            }

            double sum = 0;
            for (var v = 0; v < vocab; v++)
            {
                sum += Math.Exp(scores[row + v] - max);
            }

            var logSum = max + (float)Math.Log(sum);
            for (var v = 0; v < vocab; v++)
            {
                logp[row + v] = scores[row + v] - logSum;
            }
        }

        return logp;
    }

    private static void WriteWavMono16(string path, float[] samples, int sampleRate)
    {
        using var stream = File.Create(path);
        using var writer = new BinaryWriter(stream);
        var dataBytes = samples.Length * 2;
        writer.Write(new[] { 'R', 'I', 'F', 'F' });
        writer.Write(36 + dataBytes);
        writer.Write(new[] { 'W', 'A', 'V', 'E' });
        writer.Write(new[] { 'f', 'm', 't', ' ' });
        writer.Write(16);
        writer.Write((short)1);
        writer.Write((short)1);
        writer.Write(sampleRate);
        writer.Write(sampleRate * 2);
        writer.Write((short)2);
        writer.Write((short)16);
        writer.Write(new[] { 'd', 'a', 't', 'a' });
        writer.Write(dataBytes);
        foreach (var sample in samples)
        {
            var clamped = Math.Clamp(sample, -1f, 1f);
            writer.Write((short)Math.Round(clamped * 32767f));
        }
    }
}
