"""Unit tests for pronunciation mapping, features and the CTC aligner.

Run from the repository root:
    LYRIC_ALIGN_PRON=model/pron.json.gz python -m unittest discover -s tests
"""

from __future__ import annotations

import os
import sys
import unittest
from pathlib import Path

import numpy as np

TOOLS_DIR = Path(__file__).resolve().parents[1]
if str(TOOLS_DIR) not in sys.path:
    sys.path.insert(0, str(TOOLS_DIR))

from lyric_align.align import align_logp, prepare_lines  # noqa: E402
from lyric_align.features import log_mel, resample_to_16k  # noqa: E402
from lyric_align.pron import Lexicon, is_han, split_units  # noqa: E402


REPO_ROOT = TOOLS_DIR.parents[1]
PRON_PATH = Path(os.environ.get("LYRIC_ALIGN_PRON", "")) if os.environ.get("LYRIC_ALIGN_PRON") else None


class PronTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        if PRON_PATH is None or not PRON_PATH.is_file():
            raise unittest.SkipTest("set LYRIC_ALIGN_PRON to pron.json.gz to run lexicon tests")
        cls.lex = Lexicon.load(PRON_PATH)

    def test_unit_split_basic(self) -> None:
        text = "我们一起唱这首歌"
        units = split_units(text)
        self.assertEqual([text[s:e] for s, e in units], ["我", "们", "一", "起", "唱", "这", "首", "歌"])

    def test_english_words_and_punctuation(self) -> None:
        lex = self.lex
        units = lex.line_units("hello world, don't stop")
        texts = [u["text"] for u in units]
        self.assertEqual(texts[0], "hello ")
        self.assertEqual(len(units), 4)
        self.assertEqual("".join(texts), "hello world, don't stop")
        self.assertTrue(all(u["tokens"] for u in units))

    def test_mandarin_tokens(self) -> None:
        lex = self.lex
        units = lex.line_units("我")
        self.assertEqual(units[0]["tokens"], [24, 45])  # u + ɔ
        units = lex.line_units("音乐")
        self.assertEqual(len(units), 2)
        # 乐 in 音乐 is read "yue" (l? no: yue -> y + ɛ)
        self.assertEqual(units[1]["tokens"], [28, 51])

    def test_unreadable_merges_into_previous(self) -> None:
        lex = self.lex
        units = lex.line_units("你好♪")
        self.assertEqual("".join(u["text"] for u in units), "你好♪")
        self.assertEqual(len(units), 2)

    def test_korean_hangul_tokens(self) -> None:
        lex = self.lex
        units = lex.line_units("아리랑 아리랑 아라리요")
        self.assertEqual([u["text"] for u in units], ["아리랑 ", "아리랑 ", "아라리요"])
        self.assertEqual(units[0]["tokens"], [4, 80, 12, 80, 4, 35])  # a ɾ i ɾ a ŋ
        self.assertEqual(units[2]["tokens"], [4, 80, 4, 80, 12, 13, 18])
        self.assertEqual("".join(u["text"] for u in units), "아리랑 아리랑 아라리요")

    def test_japanese_dictionary_tokens(self) -> None:
        lex = self.lex
        if not lex.ja_words:
            self.skipTest("pron data has no ja_words")
        units = lex.line_units("夜に駆ける")
        self.assertEqual([u["text"] for u in units], ["夜", "に", "駆ける"])
        self.assertEqual(units[0]["tokens"], [13, 18, 80, 67])  # j o ɾ ɯ
        self.assertEqual(units[2]["tokens"], [14, 4, 14, 8, 80, 67])  # k a k e ɾ ɯ
        units = lex.line_units("君の名は。")
        self.assertEqual([u["text"] for u in units], ["君", "の", "名", "は。"])
        self.assertEqual(units[3]["tokens"], [26, 4])  # particle は -> wa


class FeatureTests(unittest.TestCase):
    def test_resample_tone_preserved(self) -> None:
        sr = 44100
        t = np.arange(sr) / sr
        tone = np.sin(2 * np.pi * 1000 * t).astype(np.float32)
        out = resample_to_16k(tone, sr)
        self.assertEqual(len(out), 16000)
        rms = float(np.sqrt(np.mean(out[2000:14000] ** 2)))
        self.assertAlmostEqual(rms, 0.7071, places=3)

    def test_resample_passthrough(self) -> None:
        x = np.linspace(-0.5, 0.5, 1000, dtype=np.float32)
        self.assertTrue(np.array_equal(resample_to_16k(x, 16000), x))

    def test_log_mel_shape_and_range(self) -> None:
        audio = np.zeros(16000, dtype=np.float32)
        mel = log_mel(audio)
        self.assertEqual(mel.shape[0], 16000 // 160 + 1)
        self.assertEqual(mel.shape[1], 80)
        # silence sits at log(1e-6)
        self.assertAlmostEqual(float(mel[10, 10]), float(np.log(1e-6)), places=4)

    def test_log_mel_detects_tone(self) -> None:
        sr = 16000
        t = np.arange(sr) / sr
        audio = (0.5 * np.sin(2 * np.pi * 1000 * t)).astype(np.float32)
        mel = log_mel(audio)
        peak_band = int(np.argmax(mel[30:70].mean(axis=0)))
        # 1 kHz should land in the low-mid mel bands
        self.assertTrue(0 <= peak_band <= 60)


class AlignTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        if PRON_PATH is None or not PRON_PATH.is_file():
            raise unittest.SkipTest("set LYRIC_ALIGN_PRON to pron.json.gz to run aligner tests")
        cls.lex = Lexicon.load(PRON_PATH)

    def _fake_song(self, lex: Lexicon, lines: list[dict], positions: list[int]):
        sung = prepare_lines(lines, lex)
        tokens = [t for line in sung for unit in line.units for t in unit.tokens]
        frames = positions[-1] + 40
        scores = np.full((frames, 127), -12.0, dtype=np.float32)
        scores[:, 0] = 0.0
        pos_iter = iter(positions)
        cursor = 0
        for line in sung:
            start = next(pos_iter)
            p = start
            for unit in line.units:
                for token in unit.tokens:
                    scores[p, 0] = -8.0
                    scores[p, token] = 0.0
                    p += 2
            cursor += 1
        logp = scores - np.log(np.exp(scores).sum(-1, keepdims=True))
        return logp

    def test_timed_alignment_exact(self) -> None:
        lines = [
            {"text": "我们一起唱这首歌", "timeMs": 1000},
            {"text": "hello world stop", "timeMs": 5000},
        ]
        logp = self._fake_song(self.lex, lines, [50, 250])
        result = align_logp(logp, lines, self.lex)
        self.assertEqual(result["stats"]["trustedLines"], 2)
        self.assertEqual(result["lines"][0]["startMs"], 1000)
        self.assertEqual(result["lines"][1]["startMs"], 5000)
        self.assertEqual(result["offsetMs"], 0)

    def test_timed_offset_estimation(self) -> None:
        lines = [
            {"text": "我们一起唱这首歌", "timeMs": 2000},
            {"text": "hello world stop", "timeMs": 6000},
        ]
        logp = self._fake_song(self.lex, lines, [50, 250])
        result = align_logp(logp, lines, self.lex)
        self.assertEqual(result["offsetMs"], -1000)
        self.assertEqual(result["lines"][0]["startMs"], 1000)
        self.assertEqual(result["stats"]["trustedLines"], 2)

    def test_untimed_and_wrong_lyrics(self) -> None:
        lines = [
            {"text": "我们一起唱这首歌"},
            {"text": "hello world stop"},
        ]
        logp = self._fake_song(self.lex, lines, [50, 250])
        result = align_logp(logp, lines, self.lex)
        self.assertEqual(result["lines"][0]["startMs"], 1000)
        self.assertEqual(result["stats"]["trustedLines"], 2)
        wrong = [
            {"text": "完全不同的一句歌词在这里"},
            {"text": "another entirely different phrase"},
        ]
        rejected = align_logp(logp, wrong, self.lex)
        self.assertEqual(rejected["stats"]["trustedLines"], 0)
        # 强制逐词：跳过可信阈值、可信占比与倒放对照，把整曲 DP 的原始结果全部返回
        forced = align_logp(logp, wrong, self.lex, ignore_trust=True)
        self.assertEqual(forced["stats"]["trustedLines"], 2)
        for line in forced["lines"]:
            self.assertTrue(line["trusted"])
            self.assertGreater(len(line["words"]), 0)
            self.assertIsNotNone(line["startMs"])

    def test_credit_and_section_lines_skipped(self) -> None:
        lines = [
            {"text": "作词：某某", "timeMs": 0},
            {"text": "[Verse 1]", "timeMs": 500},
            {"text": "hello world stop", "timeMs": 1000},
        ]
        logp = self._fake_song(self.lex, [{"text": "hello world stop"}], [50])
        result = align_logp(logp, lines, self.lex)
        self.assertFalse(result["lines"][0]["trusted"])
        self.assertFalse(result["lines"][1]["trusted"])
        self.assertTrue(result["lines"][2]["trusted"])


if __name__ == "__main__":
    unittest.main()
