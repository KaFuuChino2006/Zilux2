"""Shared token definitions for the lyric alignment model.

We adopt ZIPA's 127-token IPA inventory (CC BY 4.0) as the phoneme space so
that the same token ids can be used for teacher distillation and for the
student model.  Id 0 is the CTC blank.
"""

from __future__ import annotations

import json
from pathlib import Path

VOCAB_SIZE = 127
BLANK_ID = 0
UNK_ID = 2
WORD_BOUNDARY_ID = 3


def load_tokens(path: str | Path) -> dict[int, str]:
    tokens: dict[int, str] = {}
    with Path(path).open(encoding="utf-8") as handle:
        for line in handle:
            parts = line.strip().split()
            if not parts:
                continue
            token = parts[0]
            index = int(parts[1]) if len(parts) > 1 else len(tokens)
            tokens[index] = token
    return tokens


def save_tokens(tokens: dict[int, str], path: str | Path) -> None:
    items = sorted(tokens.items())
    with Path(path).open("w", encoding="utf-8") as handle:
        for index, token in items:
            handle.write(f"{token}\t{index}\n")


def token_to_id_map(tokens: dict[int, str]) -> dict[str, int]:
    return {token: index for index, token in tokens.items()}


def load_tokens_json(path: str | Path) -> dict[int, str]:
    raw = json.loads(Path(path).read_text(encoding="utf-8"))
    return {int(k): v for k, v in raw.items()}
