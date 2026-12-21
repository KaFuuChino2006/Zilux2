"""Build a Japanese surface -> ZIPA IPA token lexicon from unidic-lite + fugashi.

Requirements (build-time only, installed with pip):
    pip install fugashi unidic-lite

The dictionary is derived from the UniDic dictionary bundled in unidic-lite
(MIT packaging; see its LICENSE.unidic) and converted to the ZIPA 127-token
IPA inventory with the kana table below.  Output JSON:
    {"words": {surface: [token ids]}, "kana": {kana unit: [token ids]}}

Usage:
    python scripts/build_ja_lexicon.py --tokens <zipa tokens.txt> \
        --dicdir <site-packages>/unidic_lite/dicdir --out ja_lexicon.json
"""

from __future__ import annotations

import argparse
import json
import re
import time
from pathlib import Path


def load_tokens(path: str | Path) -> dict[str, int]:
    sym_to_id: dict[str, int] = {}
    for row in Path(path).read_text(encoding="utf-8").strip().split("\n"):
        parts = row.rsplit(" ", 1)
        if len(parts) == 2 and parts[1].strip().isdigit():
            sym_to_id[parts[0]] = int(parts[1])
    if len(sym_to_id) < 100:
        raise SystemExit(f"token table too small: {path}")
    return sym_to_id


# --- kana to IPA symbols (keys are hiragana) --------------------------------

_KANA: dict[str, tuple[str, ...]] = {}


def _add(key: str, *symbols: str) -> None:
    _KANA[key] = tuple(symbols)


_add("あ", "a"); _add("い", "i"); _add("う", "ɯ"); _add("え", "e"); _add("お", "o")
_add("か", "k", "a"); _add("き", "k", "i"); _add("く", "k", "ɯ"); _add("け", "k", "e"); _add("こ", "k", "o")
_add("が", "g", "a"); _add("ぎ", "g", "i"); _add("ぐ", "g", "ɯ"); _add("げ", "g", "e"); _add("ご", "g", "o")
_add("さ", "s", "a"); _add("し", "ɕ", "i"); _add("す", "s", "ɯ"); _add("せ", "s", "e"); _add("そ", "s", "o")
_add("ざ", "z", "a"); _add("じ", "ʑ", "i"); _add("ず", "z", "ɯ"); _add("ぜ", "z", "e"); _add("ぞ", "z", "o")
_add("た", "t", "a"); _add("ち", "t", "ɕ", "i"); _add("つ", "t", "s", "ɯ"); _add("て", "t", "e"); _add("と", "t", "o")
_add("だ", "d", "a"); _add("ぢ", "ʑ", "i"); _add("づ", "z", "ɯ"); _add("で", "d", "e"); _add("ど", "d", "o")
_add("な", "n", "a"); _add("に", "ɲ", "i"); _add("ぬ", "n", "ɯ"); _add("ね", "n", "e"); _add("の", "n", "o")
_add("は", "h", "a"); _add("ひ", "ç", "i"); _add("ふ", "ɸ", "ɯ"); _add("へ", "h", "e"); _add("ほ", "h", "o")
_add("ば", "b", "a"); _add("び", "b", "i"); _add("ぶ", "b", "ɯ"); _add("べ", "b", "e"); _add("ぼ", "b", "o")
_add("ぱ", "p", "a"); _add("ぴ", "p", "i"); _add("ぷ", "p", "ɯ"); _add("ぺ", "p", "e"); _add("ぽ", "p", "o")
_add("ま", "m", "a"); _add("み", "m", "i"); _add("む", "m", "ɯ"); _add("め", "m", "e"); _add("も", "m", "o")
_add("や", "j", "a"); _add("ゆ", "j", "ɯ"); _add("よ", "j", "o")
_add("ら", "ɾ", "a"); _add("り", "ɾ", "i"); _add("る", "ɾ", "ɯ"); _add("れ", "ɾ", "e"); _add("ろ", "ɾ", "o")
_add("わ", "w", "a"); _add("ゐ", "i"); _add("ゑ", "e"); _add("を", "o")
_add("ん", "n"); _add("ゔ", "v", "ɯ")
_add("ぁ", "a"); _add("ぃ", "i"); _add("ぅ", "ɯ"); _add("ぇ", "e"); _add("ぉ", "o")
_add("ゃ", "j", "a"); _add("ゅ", "j", "ɯ"); _add("ょ", "j", "o")
_add("ゎ", "w", "a"); _add("ゕ", "k", "a"); _add("ゖ", "k", "e")
for _c, _base in [
    ("き", ("k",)), ("ぎ", ("g",)), ("し", ("ɕ",)), ("じ", ("ʑ",)), ("ち", ("t", "ɕ")),
    ("ぢ", ("ʑ",)), ("に", ("ɲ",)), ("ひ", ("ç",)), ("び", ("b",)), ("ぴ", ("p",)),
    ("み", ("m",)), ("り", ("ɾ",)),
]:
    _add(_c + "ゃ", *_base, "a")
    _add(_c + "ゅ", *_base, "ɯ")
    _add(_c + "ょ", *_base, "o")
_add("てぃ", "t", "i"); _add("でぃ", "d", "i"); _add("とぅ", "t", "ɯ"); _add("どぅ", "d", "ɯ")
_add("ふぁ", "ɸ", "a"); _add("ふぃ", "ɸ", "i"); _add("ふぇ", "ɸ", "e"); _add("ふぉ", "ɸ", "o")
_add("うぃ", "w", "i"); _add("うぇ", "w", "e"); _add("うぉ", "w", "o")
_add("ゔぁ", "v", "a"); _add("ゔぃ", "v", "i"); _add("ゔぇ", "v", "e"); _add("ゔぉ", "v", "o")
_add("しぇ", "ɕ", "e"); _add("じぇ", "ʑ", "e"); _add("ちぇ", "t", "ɕ", "e")
_add("つぁ", "t", "s", "a"); _add("つぃ", "t", "s", "i"); _add("つぇ", "t", "s", "e"); _add("つぉ", "t", "s", "o")
_KANA["ー"] = ("ː",)
_KANA["っ"] = ("ʔ",)


def katakana_to_hiragana(text: str) -> str:
    out = []
    for ch in text:
        code = ord(ch)
        if 0x30A1 <= code <= 0x30F6:
            out.append(chr(code - 0x60))
        else:
            out.append(ch)
    return "".join(out)


def reading_to_symbols(reading: str) -> list[str] | None:
    """Convert a katakana/hiragana reading to IPA symbols (None if unknown char)."""
    s = katakana_to_hiragana(reading)
    out: list[str] = []
    i = 0
    n = len(s)
    while i < n:
        ch = s[i]
        if ch == "っ":
            nxt = s[i + 1] if i + 1 < n else ""
            if nxt and nxt in _KANA and _KANA[nxt] and _KANA[nxt][0] not in ("a", "i", "ɯ", "e", "o"):
                out.append("ː")
            elif not nxt or nxt == " ":
                out.append("ʔ")
            else:
                out.append("ː")
            i += 1
            continue
        if ch == "ー":
            out.append("ː")
            i += 1
            continue
        if ch in (" ", "　"):
            i += 1
            continue
        matched = False
        for k in (3, 2, 1):
            if i + k <= n and s[i : i + k] in _KANA:
                out.extend(_KANA[s[i : i + k]])
                i += k
                matched = True
                break
        if not matched:
            return None
    return out


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--tokens", required=True, help="ZIPA tokens.txt")
    parser.add_argument("--dicdir", required=True, help="unidic_lite dicdir containing sys.dic")
    parser.add_argument("--out", required=True, help="output ja_lexicon.json")
    args = parser.parse_args()

    try:
        from fugashi import Tagger  # type: ignore
    except ImportError as exc:  # pragma: no cover
        raise SystemExit("pip install fugashi unidic-lite first") from exc

    sym_to_id = load_tokens(args.tokens)
    started = time.time()
    data = (Path(args.dicdir) / "sys.dic").read_bytes()
    parts = data.split(b"\x00")
    kana_re = re.compile(r"^[゠-ヿー]+$")
    jap_re = re.compile(r"^[぀-ヿ一-鿿々ー]+$")
    surfaces: set[str] = set()
    for seg in parts:
        if seg.count(b",") < 20:
            continue
        try:
            text = seg.decode("utf-8")
        except UnicodeDecodeError:
            continue
        fields = text.split(",")
        if len(fields) < 26:
            continue
        orth, pron = fields[8], fields[9]
        if orth and kana_re.match(pron) and jap_re.match(orth) and 1 <= len(orth) <= 10:
            surfaces.add(orth)
    print(f"surfaces={len(surfaces)}", flush=True)

    tagger = Tagger("-Owakati")
    words: dict[str, list[int]] = {}
    missing = 0
    for idx, surface in enumerate(sorted(surfaces)):
        reading = ""
        ok = True
        for tok in tagger(surface):
            feature = tok.feature
            if getattr(feature, "pron", None):
                reading += feature.pron
            elif getattr(feature, "kana", None):
                reading += feature.kana
            else:
                ok = False
                break
        if not ok or not reading:
            missing += 1
            continue
        symbols = reading_to_symbols(reading)
        if symbols is None:
            missing += 1
            continue
        ids = [sym_to_id.get(symbol) for symbol in symbols]
        if any(tid is None for tid in ids):
            missing += 1
            continue
        words[surface] = [int(tid) for tid in ids]  # type: ignore[arg-type]
        if (idx + 1) % 100000 == 0:
            print(f"processed={idx + 1} kept={len(words)} ({time.time() - started:.1f}s)", flush=True)

    kana_table: dict[str, list[int]] = {}
    for key, symbols in _KANA.items():
        ids = [sym_to_id.get(symbol) for symbol in symbols]
        if all(tid is not None for tid in ids):
            kana_table[key] = [int(tid) for tid in ids]  # type: ignore[arg-type]
    out_path = Path(args.out)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    json.dump(
        {"words": words, "kana": kana_table},
        out_path.open("w", encoding="utf-8"),
        ensure_ascii=False,
        separators=(",", ":"),
    )
    print(
        f"words={len(words)} kana={len(kana_table)} missing={missing} "
        f"bytes={out_path.stat().st_size} time={time.time() - started:.1f}s -> {out_path}",
        flush=True,
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
