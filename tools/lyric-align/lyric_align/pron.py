"""Pronunciation lexicon builder and runtime text-to-token helpers (zh + en).

All source dictionaries are permissive: pypinyin / pinyin-data (MIT), CMUdict
(BSD-style).  Tokens are ids from the shared ZIPA 127-token IPA inventory.
"""

from __future__ import annotations

import json
import re
import unicodedata
from pathlib import Path

# --- IPA token names for the ZIPA 127-token vocabulary --------------------

_ZH_INITIALS: dict[str, tuple[str, ...]] = {
    "": (),
    "b": ("p",),
    "p": ("p", "ʰ"),
    "m": ("m",),
    "f": ("f",),
    "d": ("t",),
    "t": ("t", "ʰ"),
    "n": ("n",),
    "l": ("l",),
    "g": ("k",),
    "k": ("k", "ʰ"),
    "h": ("x",),
    "j": ("t", "ɕ"),
    "q": ("t", "ɕ", "ʰ"),
    "x": ("ɕ",),
    "zh": ("ʈ", "ʂ"),
    "ch": ("ʈ", "ʂ", "ʰ"),
    "sh": ("ʂ",),
    "r": ("ɻ",),
    "z": ("t", "s"),
    "c": ("t", "s", "ʰ"),
    "s": ("s",),
}

_ZH_FINALS: dict[str, tuple[str, ...]] = {
    "a": ("a",),
    "o": ("ɔ",),
    "e": ("ɤ",),
    "i": ("i",),
    "u": ("u",),
    "v": ("y",),
    "ai": ("a", "ɪ"),
    "ei": ("e", "ɪ"),
    "ao": ("a", "ʊ"),
    "ou": ("o", "ʊ"),
    "an": ("a", "n"),
    "en": ("ə", "n"),
    "ang": ("a", "ŋ"),
    "eng": ("ə", "ŋ"),
    "ong": ("ʊ", "ŋ"),
    "er": ("ɐ", "ɻ"),
    "ia": ("i", "a"),
    "ie": ("i", "ɛ"),
    "iao": ("i", "a", "ʊ"),
    "iu": ("i", "o", "ʊ"),
    "ian": ("i", "ɛ", "n"),
    "in": ("i", "n"),
    "iang": ("i", "a", "ŋ"),
    "ing": ("i", "ŋ"),
    "iong": ("y", "ʊ", "ŋ"),
    "io": ("i", "ɔ"),
    "ua": ("u", "a"),
    "uo": ("u", "ɔ"),
    "uai": ("u", "a", "ɪ"),
    "ui": ("u", "e", "ɪ"),
    "uan": ("u", "a", "n"),
    "un": ("u", "ə", "n"),
    "uang": ("u", "a", "ŋ"),
    "ueng": ("u", "ə", "ŋ"),
    "ve": ("y", "ɛ"),
    "van": ("y", "ɛ", "n"),
    "vn": ("y", "n"),
    "n": ("n",),
    "ng": ("ŋ",),
    "m": ("m",),
}

_ARPA_TO_IPA: dict[str, tuple[str, ...]] = {
    "AA": ("ɑ",),
    "AE": ("æ",),
    "AH": ("ʌ",),
    "AO": ("ɔ",),
    "AW": ("a", "ʊ"),
    "AY": ("a", "ɪ"),
    "B": ("b",),
    "CH": ("t", "ʃ"),
    "D": ("d",),
    "DH": ("ð",),
    "EH": ("ɛ",),
    "ER": ("ə", "ɻ"),
    "EY": ("e", "ɪ"),
    "F": ("f",),
    "G": ("g",),
    "HH": ("h",),
    "IH": ("ɪ",),
    "IY": ("i",),
    "JH": ("d", "ʒ"),
    "K": ("k",),
    "L": ("l",),
    "M": ("m",),
    "N": ("n",),
    "NG": ("ŋ",),
    "OW": ("o", "ʊ"),
    "OY": ("ɔ", "ɪ"),
    "P": ("p",),
    "R": ("ɹ",),
    "S": ("s",),
    "SH": ("ʃ",),
    "T": ("t",),
    "TH": ("θ",),
    "UH": ("ʊ",),
    "UW": ("u",),
    "V": ("v",),
    "W": ("w",),
    "Y": ("j",),
    "Z": ("z",),
    "ZH": ("ʒ",),
}

_DIGIT_WORDS_EN = (
    "zero",
    "one",
    "two",
    "three",
    "four",
    "five",
    "six",
    "seven",
    "eight",
    "nine",
)

# --- cjk / latin helpers ---------------------------------------------------


def is_han(ch: str) -> bool:
    code = ord(ch)
    return 0x3400 <= code <= 0x9FFF or ch in "々〆ヶ"


def is_kana(ch: str) -> bool:
    code = ord(ch)
    return 0x3040 <= code <= 0x30FF or ch == "ー"


def is_hangul(ch: str) -> bool:
    code = ord(ch)
    return 0xAC00 <= code <= 0xD7A3


# --- Korean Hangul -> IPA symbols (rule based, shared with the C# side) ----

_KO_INITIAL: tuple[tuple[str, ...], ...] = (
    ("k",), ("k", "ʼ"), ("n",), ("t",), ("t", "ʼ"), ("ɾ",), ("m",), ("p",), ("p", "ʼ"),
    ("s",), ("s", "ʼ"), (), ("t", "ɕ"), ("t", "ɕ", "ʼ"), ("t", "ɕ", "ʰ"), ("k", "ʰ"),
    ("t", "ʰ"), ("p", "ʰ"), ("h",),
)

_KO_MEDIAL: tuple[tuple[str, ...], ...] = (
    ("a",), ("ɛ",), ("j", "a"), ("j", "ɛ"), ("ʌ",), ("e",), ("j", "ʌ"), ("j", "e"),
    ("o",), ("w", "a"), ("w", "ɛ"), ("w", "e"), ("j", "o"), ("u",), ("w", "ʌ"),
    ("w", "e"), ("w", "i"), ("j", "u"), ("ɨ",), ("ɰ", "i"), ("i",),
)

_KO_FINAL: tuple[tuple[str, ...], ...] = (
    (), ("k",), ("k",), ("k",), ("n",), ("n",), ("n",), ("t",), ("l",), ("k",), ("m",),
    ("l",), ("l",), ("l",), ("p",), ("l",), ("m",), ("p",), ("p",), ("t",), ("t",),
    ("ŋ",), ("t",), ("t",), ("k",), ("t",), ("p",), ("t",),
)

# coda consonant realised at the next syllable's onset when resyllabified (liaison)
_KO_FINAL_ONSET: tuple[tuple[str, ...], ...] = (
    (), ("k",), ("k",), ("k",), ("n",), ("n",), ("n",), ("t",), ("ɾ",), ("l",), ("m",),
    ("l",), ("l",), ("l",), ("p",), ("l",), ("m",), ("p",), ("p",), ("s",), ("s",),
    ("ŋ",), ("t", "ɕ"), ("t", "ɕ", "ʰ"), ("k", "ʰ"), ("t", "ʰ"), ("p", "ʰ"), ("h",),
)

_KO_NASAL_CODA = {
    ("k",): ("ŋ",),
    ("t",): ("n",),
    ("p",): ("m",),
}


def korean_word_symbols(word: str) -> list[str]:
    """Hangul word -> ZIPA IPA symbol list (basic liaison / nasalization rules)."""
    syls: list[tuple[int, int, int]] = []
    for ch in word:
        if not is_hangul(ch):
            continue
        code = ord(ch) - 0xAC00
        syls.append((code // 588, (code % 588) // 28, code % 28))
    out: list[str] = []
    count = len(syls)
    for i, (ini, med, fin) in enumerate(syls):
        nxt = syls[i + 1] if i + 1 < count else None
        prev_fin = syls[i - 1][2] if i > 0 else 0
        if ini == 11 and prev_fin != 0:
            out.extend(_KO_FINAL_ONSET[prev_fin])
        else:
            out.extend(_KO_INITIAL[ini])
        out.extend(_KO_MEDIAL[med])
        if fin == 0:
            continue
        if nxt is not None and nxt[0] == 11:
            continue  # the coda surfaces as the next syllable's onset
        syms = list(_KO_FINAL[fin])
        if nxt is not None and len(syms) == 1 and nxt[0] in (2, 6):
            syms = list(_KO_NASAL_CODA.get(tuple(syms), tuple(syms)))
        out.extend(syms)
    return out


def is_latin_word_char(ch: str) -> bool:
    return ch.isascii() and (ch.isalnum() or ch in "'’")


def is_opening_punct(ch: str) -> bool:
    category = unicodedata.category(ch)
    return category in ("Ps", "Pi")


def split_units(text: str) -> list[tuple[int, int]]:
    """Split text into (start, end) units.

    Han/kana are one unit per character; runs of Latin letters/digits form one
    word; opening punctuation attaches to the following unit and all other
    characters attach to the preceding unit.  Units cover the whole string.
    """
    starts: list[int] = []
    previous: str | None = None
    opening_at = -1
    for index, ch in enumerate(text):
        if is_opening_punct(ch) and opening_at < 0:
            opening_at = index
        if is_han(ch):
            kind = "han"
            starts_unit = True
        elif is_kana(ch):
            kind = "kana"
            starts_unit = True
        elif is_hangul(ch):
            kind = "hangul"
            starts_unit = True
        elif ch.isascii() and ch.isalpha():
            kind = "latin_word"
            starts_unit = previous != "latin_word"
        elif ch.isdigit():
            kind = "digit"
            starts_unit = previous not in ("latin_word", "digit")
        elif ch in "'’":
            kind = "latin_word"
            starts_unit = previous not in ("latin_word", "digit")
        else:
            kind = "other"
            starts_unit = False
        if starts_unit:
            starts.append(opening_at if opening_at >= 0 else index)
        if kind != "other":
            opening_at = -1
        previous = kind
    if not starts:
        return [(0, len(text))] if text else []
    ends = starts[1:] + [len(text)]
    return list(zip(starts, ends))


def _core_text(piece: str) -> tuple[str, int, int]:
    """Strip leading opening punctuation/space and trailing punctuation."""
    start = 0
    end = len(piece)
    while start < end and (piece[start].isspace() or is_opening_punct(piece[start])):
        start += 1
    while end > start and not (
        piece[end - 1].isalnum()
        or is_han(piece[end - 1])
        or is_kana(piece[end - 1])
        or piece[end - 1] in "'’"
    ):
        end -= 1
    return piece[start:end], start, end


# --- pinyin conversion ----------------------------------------------------


# pypinyin reports y/w as initials and strips the glide from the final; map
# its final spelling back to the underlying standard final before lookup.
_Y_FINAL_MAP = {
    "a": "ia",
    "e": "ie",
    "ao": "iao",
    "ou": "iu",
    "an": "ian",
    "in": "in",
    "ang": "iang",
    "ing": "ing",
    "ong": "iong",
    "u": "v",
    "ue": "ve",
    "uan": "van",
    "un": "vn",
    "i": "i",
    "o": "io",
    "v": "v",
    "ve": "ve",
}
_W_FINAL_MAP = {
    "a": "ua",
    "o": "uo",
    "ai": "uai",
    "ei": "ui",
    "an": "uan",
    "en": "un",
    "ang": "uang",
    "eng": "ueng",
    "u": "u",
}


def _syllable_ipa(initial: str, final: str) -> tuple[str, ...]:
    initial = (initial or "").strip().lower()
    final = (final or "").strip().lower()
    if initial == "y":
        initial = ""
        final = _Y_FINAL_MAP.get(final, final)
    elif initial == "w":
        initial = ""
        final = _W_FINAL_MAP.get(final, final)
    elif initial in ("j", "q", "x"):
        if final in ("u", "ue", "uan", "un"):
            final = "v" + final[1:]
    if initial in ("zh", "ch", "sh", "r", "z", "c", "s") and final == "i":
        return ("ɨ",)
    if initial not in _ZH_INITIALS:
        # Unknown initial: fall back to reading the final only.
        return _ZH_FINALS.get(final, ())
    if final == "ue":
        final = "ve"
    return _ZH_INITIALS[initial] + _ZH_FINALS.get(final, ())


def _char_pinyin(char: str) -> tuple[str, str] | None:
    from pypinyin import Style, lazy_pinyin

    try:
        initial = lazy_pinyin(char, style=Style.INITIALS, strict=False)[0]
        final = lazy_pinyin(char, style=Style.FINALS, strict=False)[0]
    except Exception:  # noqa: BLE001
        return None
    return initial, final


def build_pron_data(tokens: dict[int, str]) -> dict:
    """Compile zh/en pronunciation lexicons to token-id sequences."""
    import cmudict
    import pypinyin
    from pypinyin import Style, lazy_pinyin
    from pypinyin.pinyin_dict import pinyin_dict
    from pypinyin.phrases_dict import phrases_dict

    token_to_id = {token: index for index, token in tokens.items()}

    def ids_for_ipa(symbols: tuple[str, ...]) -> list[int]:
        out: list[int] = []
        for symbol in symbols:
            tid = token_to_id.get(symbol)
            if tid is None:
                raise KeyError(f"IPA symbol {symbol!r} not in token table")
            out.append(tid)
        return out

    zh_chars: dict[str, list[int]] = {}
    default_ids: dict[str, list[int]] = {}
    for code, readings in pinyin_dict.items():
        char = chr(code)
        if not is_han(char):
            continue
        # Default reading is the first listed pronunciation in pinyin-data.
        initial = None
        final = None
        try:
            # Use pypinyin on the single character with neutral settings.
            initial = lazy_pinyin(char, style=Style.INITIALS, strict=False)[0]
            final = lazy_pinyin(char, style=Style.FINALS, strict=False)[0]
        except Exception:  # noqa: BLE001
            continue
        ipa = _syllable_ipa(initial, final)
        if not ipa:
            continue
        try:
            ids = ids_for_ipa(ipa)
        except KeyError:
            continue
        zh_chars[char] = ids
        default_ids[char] = ids

    # Phrase entries that change at least one reading relative to defaults.
    zh_words: dict[str, list[list[int]]] = {}
    for phrase in phrases_dict.keys():
        if len(phrase) < 2 or len(phrase) > 8:
            continue
        if not all(is_han(ch) for ch in phrase):
            continue
        try:
            initials = lazy_pinyin(phrase, style=Style.INITIALS, strict=False)
            finals = lazy_pinyin(phrase, style=Style.FINALS, strict=False)
        except Exception:  # noqa: BLE001
            continue
        if len(initials) != len(phrase) or len(finals) != len(phrase):
            continue
        per_char: list[list[int]] = []
        changed = False
        for ch, initial, final in zip(phrase, initials, finals):
            ipa = _syllable_ipa(initial, final)
            try:
                ids = ids_for_ipa(ipa)
            except KeyError:
                ids = []
            if not ids:
                per_char = []
                break
            if ids != default_ids.get(ch):
                changed = True
            per_char.append(ids)
        if per_char and changed:
            zh_words[phrase] = per_char

    # English CMUdict.
    cmu = cmudict.dict()
    en_words: dict[str, list[int]] = {}
    for word, prons in cmu.items():
        # Keep only plain lowercase alphabetic entries (APOSTROPHE is mapped).
        key = word.lower()
        if not re.fullmatch(r"[a-z']+", key):
            continue
        if key in en_words:
            continue
        pron = prons[0]
        ids: list[int] = []
        ok = True
        for phone in pron:
            base = re.sub(r"\d+$", "", phone.upper())
            ipa = _ARPA_TO_IPA.get(base)
            if ipa is None:
                ok = False
                break
            try:
                ids.extend(ids_for_ipa(ipa))
            except KeyError:
                ok = False
                break
        if ok and ids:
            en_words[key] = ids

    return {
        "version": 1,
        "tokens": [tokens[i] for i in sorted(tokens)],
        "zh_chars": zh_chars,
        "zh_words": zh_words,
        "en_words": en_words,
        "digits": list(_DIGIT_WORDS_EN),
    }


class Lexicon:
    """Runtime lexicon: loads pron.json(.gz) and maps lyric lines to tokens."""

    def __init__(self, data: dict):
        self.tokens = data["tokens"]
        self.zh_chars: dict[str, list[int]] = data["zh_chars"]
        self.zh_words: dict[str, list[list[int]]] = data["zh_words"]
        self.en_words: dict[str, list[int]] = data["en_words"]
        self.digits: list[str] = data["digits"]
        self._max_zh_word = max((len(k) for k in self.zh_words), default=1)
        self.ja_words: dict[str, list[int]] = data.get("ja_words", {})
        self.ja_kana: dict[str, list[int]] = data.get("ja_kana", {})
        self._max_ja_word = max((len(k) for k in self.ja_words), default=1)
        self._sym_to_id = {sym: index for index, sym in enumerate(self.tokens)}

    @classmethod
    def load(cls, path: str | Path) -> "Lexicon":
        path = Path(path)
        if path.suffix == ".gz":
            import gzip

            with gzip.open(path, "rt", encoding="utf-8") as handle:
                return cls(json.load(handle))
        return cls(json.loads(path.read_text(encoding="utf-8")))

    def _en_tokens(self, word: str) -> list[int]:
        key = word.lower().strip("'’")
        if key in self.en_words:
            return self.en_words[key]
        if key.isdigit():
            ids: list[int] = []
            for digit in key:
                ids.extend(self.en_words.get(self.digits[int(digit)], []))
            return ids
        return []

    def _ko_tokens(self, word: str) -> list[int]:
        ids: list[int] = []
        for symbol in korean_word_symbols(word):
            tid = self._sym_to_id.get(symbol)
            if tid is not None:
                ids.append(tid)
        return ids

    def line_units(self, text: str) -> list[dict]:
        """Convert one lyric line into readable units with token ids.

        Each unit is {"text", "start", "end", "tokens"} where start/end are
        character offsets into the original line; unreadable characters are
        folded into the previous readable unit (or dropped at line start).
        Lines containing kana are tokenized as Japanese (dictionary readings);
        lines containing Hangul are tokenized as Korean (rule-based G2P).
        """
        raw_units = split_units(text)
        cores = [_core_text(text[s:e])[0] for s, e in raw_units]
        has_kana = any(is_kana(ch) for ch in text)
        has_hangul = any(is_hangul(ch) for ch in text)
        japanese = has_kana and not has_hangul
        korean = has_hangul and not has_kana
        result: list[dict] = []
        index = 0
        while index < len(raw_units):
            start, end = raw_units[index]
            piece = text[start:end]
            core = cores[index]
            if korean and core and all(is_hangul(ch) for ch in core):
                # Group contiguous Hangul units into one word; stop at spaces/punctuation.
                j = index
                while (
                    j + 1 < len(raw_units)
                    and cores[j + 1]
                    and all(is_hangul(ch) for ch in cores[j + 1])
                ):
                    piece_j = text[raw_units[j][0] : raw_units[j][1]]
                    if piece_j != cores[j]:
                        break
                    j += 1
                word = "".join(cores[index : j + 1])
                ids = self._ko_tokens(word)
                word_end = raw_units[j][1]
                if ids:
                    result.append(
                        {"text": text[start:word_end], "start": start, "end": word_end, "tokens": ids}
                    )
                elif result:
                    result[-1]["text"] += text[start:word_end]
                    result[-1]["end"] = word_end
                index = j + 1
                continue
            if japanese and core and all(
                is_han(c) or is_kana(c) or c == "ー" for c in core
            ):
                matched = None
                max_span = min(self._max_ja_word, len(raw_units) - index)
                for span in range(max_span, 1, -1):
                    chunk = cores[index : index + span]
                    if not all(
                        c and all(is_han(x) or is_kana(x) or x == "ー" for x in c) for c in chunk
                    ):
                        continue
                    entry = self.ja_words.get("".join(chunk))
                    if entry:
                        matched = (span, entry)
                        break
                if matched is None:
                    entry = self.ja_words.get(core)
                    if entry:
                        matched = (1, entry)
                if matched is not None:
                    span, entry = matched
                    word_end = raw_units[index + span - 1][1]
                    result.append(
                        {
                            "text": text[start:word_end],
                            "start": start,
                            "end": word_end,
                            "tokens": list(entry),
                        }
                    )
                    index += span
                    continue
                ids = self.ja_kana.get(core) if is_kana(core) else None
                if ids:
                    result.append({"text": piece, "start": start, "end": end, "tokens": list(ids)})
                elif result:
                    result[-1]["text"] += piece
                    result[-1]["end"] = end
                index += 1
                continue
            if len(core) == 1 and is_han(core):
                # Try phrase match at this character boundary.
                matched = None
                for span in range(min(self._max_zh_word, len(raw_units) - index), 1, -1):
                    chunk = cores[index : index + span]
                    if not all(len(c) == 1 and is_han(c) for c in chunk):
                        continue
                    entry = self.zh_words.get("".join(chunk))
                    if entry is not None and len(entry) == span:
                        matched = (span, entry)
                        break
                if matched is not None:
                    span, entry = matched
                    for k in range(span):
                        s, e = raw_units[index + k]
                        result.append(
                            {"text": text[s:e], "start": s, "end": e, "tokens": list(entry[k])}
                        )
                    index += span
                    continue
                ids = self.zh_chars.get(core)
            elif core and all(c.isascii() and (c.isalnum() or c in "'’") for c in core) and any(
                c.isalnum() for c in core
            ):
                ids = self._en_tokens(core)
            else:
                ids = []
            if ids:
                result.append({"text": piece, "start": start, "end": end, "tokens": list(ids)})
            elif result:
                result[-1]["text"] += piece
                result[-1]["end"] = end
            index += 1
        # Merge unreadable trailing text into the last unit.
        if result and result[-1]["end"] < len(text):
            result[-1]["text"] += text[result[-1]["end"] :]
            result[-1]["end"] = len(text)
        # Merge leading unreadable text into the first unit.
        if result and result[0]["start"] > 0:
            result[0]["text"] = text[: result[0]["start"]] + result[0]["text"]
            result[0]["start"] = 0
        return result
