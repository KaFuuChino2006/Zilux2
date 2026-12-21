"""Compile pron.json.gz from pypinyin + cmudict + (optional) Japanese lexicon + ZIPA tokens.

Korean needs no lexicon data: Hangul is converted to IPA tokens by rule in both
pron.py and the C# host (using the "tokens" table stored in the output).
"""

from __future__ import annotations

import argparse
import gzip
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from lyric_align.pron import Lexicon, build_pron_data  # noqa: E402
from lyric_align.tokens import load_tokens  # noqa: E402


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--tokens", required=True)
    parser.add_argument("--out", required=True, help="output path (.json.gz)")
    parser.add_argument(
        "--ja-lexicon",
        default=None,
        help="optional ja_lexicon.json from build_ja_lexicon.py (adds ja_words / ja_kana)",
    )
    args = parser.parse_args()

    tokens = load_tokens(args.tokens)
    data = build_pron_data(tokens)
    if args.ja_lexicon:
        ja = json.loads(Path(args.ja_lexicon).read_text(encoding="utf-8"))
        data["ja_words"] = ja.get("words", {})
        data["ja_kana"] = ja.get("kana", {})
    print(
        "zh_chars=%d zh_words=%d en_words=%d ja_words=%d ja_kana=%d"
        % (
            len(data["zh_chars"]),
            len(data["zh_words"]),
            len(data["en_words"]),
            len(data.get("ja_words", {})),
            len(data.get("ja_kana", {})),
        ),
        flush=True,
    )
    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    payload = json.dumps(data, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    with gzip.open(out, "wb", compresslevel=9) as handle:
        handle.write(payload)
    print(f"wrote {out} ({out.stat().st_size} bytes, raw {len(payload)})")

    lex = Lexicon.load(out)
    samples = ["我们一起唱这首歌", "音乐让世界更美好", "hello world, don't stop", "2024 年的夏天", "月亮代表我的心"]
    if data.get("ja_words"):
        samples += ["夜に駆ける", "君の名は。"]
    samples.append("아리랑 아리랑 아라리요")
    for line in samples:
        units = lex.line_units(line)
        print(line, "->", [(u["text"], u["tokens"]) for u in units])
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
