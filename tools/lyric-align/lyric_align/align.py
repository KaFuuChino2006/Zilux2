"""Our own CTC forced lyric alignment (Python reference for the C# host).

Design goals:
  * standard CTC Viterbi over blank/token states (no third-party code);
  * timed lyrics: per-line pass to estimate a global offset, then a hinted
    per-line pass in a window around each corrected line time;
  * untimed lyrics: one whole-song pass, checked against a reversed-token
    control alignment so lyrics for another song are rejected;
  * per-line confidence and a trusted flag; untrusted lines keep no words.
"""

from __future__ import annotations

import math
import re
from dataclasses import dataclass, field
from typing import Optional

import numpy as np

from .features import SCORE_FRAME_MS
from .pron import Lexicon

NEG_INF = -1.0e9
HINT_SLACK_FRAMES = 20  # 0.4 s
HINT_STEP = 0.15  # nats per frame beyond slack
HINT_CAP = 8.0
# 学生模型后验偏软：对齐良好的行置信度多在 0.01–0.08；阈值按学生模型校准（与 C# 端一致）。
TRUST_CONF = 0.015
TRUST_CONF_TIMED = 0.012
MIN_TRUSTED_SHARE = 0.10
OFFSET_SPREAD_MS = 500
MIN_OFFSET_SHARE = 0.5
REVERSE_EVIDENCE_RATIO = 1.35

_SECTION_WORDS = (
    r"verse|pre-?chorus|post-?chorus|chorus|bridge|intro|outro|hook|refrain|"
    r"interlude|instrumental|break|solo|rap|spoken|sample|"
    r"主歌|副歌|前奏|间奏|間奏|尾奏|尾聲|尾聲|過門|过门|哼唱|纯音乐|純音樂|[ABC]メロ|サビ|"
    r"イントロ|アウトロ|ブリッジ|コーラス|후렴|간주|전주|후주|브릿지|코러스|인트로|아웃트로"
)
_SECTION_RE = re.compile(
    r"^\s*[\[【]\s*(?:" + _SECTION_WORDS + r")(?:[\s\d:：/·.\-].*)?[\]】]\s*$",
    re.IGNORECASE,
)
_CREDIT_RE = re.compile(
    r"^\s*(?:作词|作詞|作曲|编曲|編曲|制作人?|製作人?|监制|監製|混音|母带|母帶|录音|錄音|"
    r"和声|和聲|吉他|贝斯|貝斯|鼓|键盘|鍵盤|钢琴|鋼琴|弦乐|弦樂|出品|发行|發行|策划|策劃|"
    r"演唱|原唱|翻唱|词|詞|曲|歌詞|작사|작곡|편곡|가창|보컬|원곡|번안|op|sp|isrc|"
    r"lyricist|composer|arranger|producer|mix(?:ed)?|"
    r"master(?:ed|ing)?|vocals?|written|music|lyrics?|recorded|engineered|performed)\s*[:：]",
    re.IGNORECASE,
)
_CREDIT_HINT_RE = re.compile(
    r"版权所有|版權所有|未经许可|未經許可|翻录必究|翻錄必究|all rights reserved|"
    r"©|℗|op/sp|op :|sp :",
    re.IGNORECASE,
)


def is_unsung_line(text: str) -> bool:
    stripped = text.strip()
    if not stripped:
        return True
    if _SECTION_RE.match(stripped) or _CREDIT_RE.match(stripped):
        return True
    if _CREDIT_HINT_RE.search(stripped) and len(stripped) <= 80:
        return True
    return False


@dataclass
class Unit:
    text: str
    start: int
    end: int
    tokens: list[int]


@dataclass
class SungLine:
    index: int
    text: str
    time_ms: Optional[int]
    units: list[Unit]
    token_start: int
    token_end: int  # exclusive


def prepare_lines(lines: list[dict], lex: Lexicon) -> list[SungLine]:
    sung: list[SungLine] = []
    token_cursor = 0
    for index, raw in enumerate(lines):
        text = str(raw.get("text") or "")
        if is_unsung_line(text):
            continue
        units_raw = lex.line_units(text)
        units = [
            Unit(text=u["text"], start=u["start"], end=u["end"], tokens=list(u["tokens"]))
            for u in units_raw
            if u["tokens"]
        ]
        if not units:
            continue
        n_tokens = sum(len(u.tokens) for u in units)
        time_ms = raw.get("timeMs")
        time_value = int(time_ms) if isinstance(time_ms, (int, float)) and time_ms >= 0 else None
        sung.append(
            SungLine(
                index=index,
                text=text,
                time_ms=time_value,
                units=units,
                token_start=token_cursor,
                token_end=token_cursor + n_tokens,
            )
        )
        token_cursor += n_tokens
    return sung


@dataclass
class SpanResult:
    first: np.ndarray  # [M] global frames, -1 if missing
    last: np.ndarray
    evidence: np.ndarray  # [M] max log-prob of the token in its span
    score: float
    steps_frames: int
    steps_states: int


def hint_cost(frame: int, hint_frame: int) -> float:
    distance = abs(frame - hint_frame)
    if distance <= HINT_SLACK_FRAMES:
        return 0.0
    return min(HINT_CAP, HINT_STEP * (distance - HINT_SLACK_FRAMES))


def viterbi_ctc(
    logp: np.ndarray,
    tokens: list[int],
    hint_frames: Optional[dict[int, int]] = None,
    frame_offset: int = 0,
) -> Optional[SpanResult]:
    """Align `tokens` to `logp` [Fw, V] with standard CTC blank states.

    `hint_frames` maps a token index to a hint frame (in local window frames).
    Returns None when the tokens cannot fit or no path exists.
    """
    frames, vocab = logp.shape
    count = len(tokens)
    if count == 0 or frames <= 0:
        return None
    states = 2 * count + 1
    if frames * states > 400_000_000:
        return None
    logp = np.asarray(logp, dtype=np.float32)
    emission = np.empty((frames, states), dtype=np.float32)
    emission[:, 0::2] = logp[:, 0:1]
    emission[:, 1::2] = logp[:, tokens]

    skip_ok = np.zeros(states, dtype=bool)
    for i in range(1, count):
        if tokens[i] != tokens[i - 1]:
            skip_ok[2 * i + 1] = True
    skip_idx = np.nonzero(skip_ok)[0]

    hinted: list[tuple[int, int]] = []
    if hint_frames:
        for token_index, hint in hint_frames.items():
            if 0 <= token_index < count:
                hinted.append((2 * token_index + 1, int(hint)))

    steps = np.zeros((frames, states), dtype=np.uint8)
    prev = np.full(states, NEG_INF, dtype=np.float32)
    prev[0] = emission[0, 0]
    if count > 0:
        start_penalty = 0.0
        for state, hint in hinted:
            if state == 1 and state < states:
                start_penalty = hint_cost(0, hint)
        prev[1] = emission[0, 1] - start_penalty

    for t in range(1, frames):
        stay = prev
        move = np.empty(states, dtype=np.float32)
        move[0] = NEG_INF
        move[1:] = prev[:-1]
        skip = np.full(states, NEG_INF, dtype=np.float32)
        if skip_idx.size:
            skip[skip_idx] = prev[skip_idx - 2]
        best = stay.copy()
        code = np.zeros(states, dtype=np.uint8)
        take = move > best
        best[take] = move[take]
        code[take] = 1
        take = skip > best
        best[take] = skip[take]
        code[take] = 2
        for state, hint in hinted:
            penalty = hint_cost(t, hint)
            if penalty <= 0.0:
                continue
            enter = move[state] if move[state] >= skip[state] else skip[state]
            enter_code = 1 if move[state] >= skip[state] else 2
            enter -= penalty
            if enter >= stay[state]:
                best[state] = enter
                code[state] = enter_code
            else:
                best[state] = stay[state]
                code[state] = 0
        np.add(best, emission[t], out=prev)
        steps[t] = code

    if count > 0:
        final_state = int(np.argmax(prev[states - 2 :]))
        final_score = float(prev[states - 2 + final_state])
        state = states - 2 + final_state
    else:
        return None
    if not np.isfinite(final_score) or final_score <= NEG_INF / 2:
        return None

    first = np.full(count, -1, dtype=np.int64)
    last = np.full(count, -1, dtype=np.int64)
    evidence = np.full(count, NEG_INF, dtype=np.float32)
    current = state
    for t in range(frames - 1, -1, -1):
        if current & 1:
            token_index = (current - 1) // 2
            if 0 <= token_index < count:
                first[token_index] = t
                if last[token_index] < 0:
                    last[token_index] = t
                value = float(logp[t, tokens[token_index]])
                if value > evidence[token_index]:
                    evidence[token_index] = value
        if t > 0:
            current -= int(steps[t, current])
    first[first >= 0] += frame_offset
    last[last >= 0] += frame_offset
    return SpanResult(first, last, evidence, final_score, frames, states)


def line_confidence(evidence: np.ndarray) -> float:
    if evidence.size == 0 or np.any(evidence <= NEG_INF / 2):
        return 0.0
    return float(math.exp(float(evidence.mean())))


def _align_single_line(
    logp: np.ndarray,
    line: SungLine,
    hint_global: Optional[int],
    window_start: int,
    window_end: int,
) -> Optional[dict]:
    """Align one line inside [window_start, window_end) global frames."""
    window = logp[window_start:window_end]
    if window.shape[0] <= 0:
        return None
    tokens = [t for unit in line.units for t in unit.tokens]
    hints = None
    if hint_global is not None:
        local_hint = hint_global - window_start
        hints = {0: local_hint}
    result = viterbi_ctc(window, tokens, hints, frame_offset=window_start)
    if result is None:
        return None
    fitted = []
    cursor = 0
    for unit in line.units:
        n = len(unit.tokens)
        firsts = result.first[cursor : cursor + n]
        lasts = result.last[cursor : cursor + n]
        cursor += n
        if np.any(firsts < 0):
            return None
        fitted.append((unit, int(firsts.min()), int(lasts.max())))
    confidence = line_confidence(result.evidence)
    return {
        "line": line,
        "fitted": fitted,
        "confidence": confidence,
        "evidence": result.evidence,
        "tokens": tokens,
    }


def _estimate_offset(
    logp: np.ndarray, timed_lines: list[SungLine]
) -> Optional[int]:
    frames = logp.shape[0]
    shifts: list[int] = []
    for line in timed_lines:
        if line.time_ms is None:
            continue
        hint = int(round(line.time_ms / SCORE_FRAME_MS))
        n_tokens = line.token_end - line.token_start
        w0 = max(0, hint - 300)
        w1 = min(frames, hint + 300 + max(120, 15 * n_tokens))
        aligned = _align_single_line(logp, line, None, w0, w1)
        if aligned is None or aligned["confidence"] < 0.015:
            continue
        start_global = aligned["fitted"][0][1]
        shifts.append(start_global * SCORE_FRAME_MS - line.time_ms)
    if not shifts:
        return None
    ordered = sorted(shifts)
    best_count = 0
    best_slice = (0, 0)
    left = 0
    for right in range(len(ordered)):
        while ordered[right] - ordered[left] > OFFSET_SPREAD_MS:
            left += 1
        if right - left + 1 > best_count:
            best_count = right - left + 1
            best_slice = (left, right)
    needed = max(2, int(math.ceil(MIN_OFFSET_SHARE * len(timed_lines))))
    if best_count < needed or best_count < min(2, len(timed_lines)):
        return None
    cluster = ordered[best_slice[0] : best_slice[1] + 1]
    return int(round(float(np.median(cluster))))


def _reverse_tokens(tokens: list[int]) -> list[int]:
    return list(reversed(tokens))


def align_logp(
    logp: np.ndarray,
    lines: list[dict],
    lex: Lexicon,
    check_identity: bool = True,
    ignore_trust: bool = False,
) -> dict:
    """Align lyric lines to frame log-probabilities [F, V] at 50 fps.

    `ignore_trust=True` skips the per-line confidence threshold, the ordering
    guard, the minimum trusted share and the reversed-token identity check
    (mirrors the host's `ignoreTrust` request field; used for inspecting raw
    model output).
    """
    logp = np.asarray(logp, dtype=np.float32)
    sung = prepare_lines(lines, lex)
    total_lines = len(lines)
    output = [
        {
            "index": index,
            "trusted": False,
            "confidence": 0.0,
            "startMs": None,
            "endMs": None,
            "words": [],
        }
        for index in range(total_lines)
    ]
    if not sung or logp.shape[0] < 2:
        return {
            "offsetMs": None,
            "lines": output,
            "stats": {"trustedLines": 0, "totalLines": total_lines},
        }

    timed_lines = [line for line in sung if line.time_ms is not None]
    timed = len(timed_lines) >= 2
    offset_ms: Optional[int] = None
    line_results: dict[int, dict] = {}

    if timed:
        estimated = _estimate_offset(logp, timed_lines)
        if estimated is not None:
            offset_ms = estimated
            for line in sung:
                if line.time_ms is None:
                    continue
                hint = int(round((line.time_ms + offset_ms) / SCORE_FRAME_MS))
                n_tokens = line.token_end - line.token_start
                w0 = max(0, hint - 200)
                w1 = min(logp.shape[0], hint + 260 + max(120, 15 * n_tokens))
                aligned = _align_single_line(logp, line, hint, w0, w1)
                if aligned is not None:
                    line_results[line.index] = aligned
            # 偏移合理性校验：按该偏移逐行对齐后，各行必须按顺序且基本不重叠
            # （行终点是音素峰跨度，正常歌词下一行起点不会明显早于上一行终点）。
            # 高置信度但时间重叠说明偏移估计错误（模型对某语言不熟时会出现），
            # 放弃该偏移，回退到整曲 DP（带倒放对照，歌词对不上会整体拒绝）。
            previous_end = -1
            consistent = True
            for line in sung:
                aligned = line_results.get(line.index)
                if aligned is None or not aligned["fitted"]:
                    continue
                start_frame = aligned["fitted"][0][1]
                end_frame = aligned["fitted"][-1][2]
                if previous_end >= 0 and start_frame < previous_end - 15:
                    consistent = False
                    break
                if end_frame > previous_end:
                    previous_end = end_frame
            if not consistent:
                offset_ms = None
                line_results.clear()
        # lines without times (or when no offset consensus) go through global DP

    need_global = (not timed) or (offset_ms is None) or any(
        line.time_ms is None for line in sung
    )
    if not check_identity and not timed:
        need_global = True
    if need_global and (not timed or offset_ms is None):
        all_tokens = [t for line in sung for unit in line.units for t in unit.tokens]
        result = viterbi_ctc(logp, all_tokens, None, 0)
        if result is not None:
            identity_ok = True
            if check_identity and not ignore_trust:
                reversed_result = viterbi_ctc(
                    logp, _reverse_tokens(all_tokens), None, 0
                )
                if reversed_result is not None:
                    real_mean = float(result.evidence.mean())
                    rev_mean = float(reversed_result.evidence.mean())
                    identity_ok = real_mean - rev_mean >= math.log(REVERSE_EVIDENCE_RATIO)
                else:
                    identity_ok = True
            if identity_ok:
                cursor = 0
                for line in sung:
                    n_tokens = line.token_end - line.token_start
                    firsts = result.first[cursor : cursor + n_tokens]
                    lasts = result.last[cursor : cursor + n_tokens]
                    ev = result.evidence[cursor : cursor + n_tokens]
                    cursor += n_tokens
                    if np.any(firsts < 0):
                        continue
                    fitted = []
                    unit_cursor = 0
                    for unit in line.units:
                        n = len(unit.tokens)
                        uf = firsts[unit_cursor : unit_cursor + n]
                        ul = lasts[unit_cursor : unit_cursor + n]
                        unit_cursor += n
                        fitted.append((unit, int(uf.min()), int(ul.max())))
                    line_results[line.index] = {
                        "line": line,
                        "fitted": fitted,
                        "confidence": line_confidence(ev),
                        "evidence": ev,
                        "tokens": [t for unit in line.units for t in unit.tokens],
                    }
                    if offset_ms is None and line.time_ms is not None:
                        pass

    trusted_count = 0
    previous_trusted_start = -1
    for line in sung:
        aligned = line_results.get(line.index)
        if aligned is None:
            continue
        threshold = TRUST_CONF_TIMED if (offset_ms is not None and line.time_ms is not None) else TRUST_CONF
        confidence = aligned["confidence"]
        if not ignore_trust and confidence < threshold:
            continue
        words = []
        ok = True
        for unit, first_frame, last_frame in aligned["fitted"]:
            start_ms = int(first_frame) * SCORE_FRAME_MS
            end_ms = (int(last_frame) + 1) * SCORE_FRAME_MS
            if words and start_ms < words[-1]["startMs"]:
                start_ms = words[-1]["startMs"]
            if end_ms <= start_ms:
                end_ms = start_ms + SCORE_FRAME_MS
            words.append(
                {
                    "text": unit.text,
                    "startMs": start_ms,
                    "endMs": end_ms,
                    "start": unit.start,
                    "end": unit.end,
                }
            )
        if not ok or not words:
            continue
        line_start = words[0]["startMs"]
        if not ignore_trust and previous_trusted_start >= 0 and line_start < previous_trusted_start:
            continue
        line_end = words[-1]["endMs"]
        previous_trusted_start = line_start
        entry = output[line.index]
        entry["trusted"] = True
        entry["confidence"] = round(float(confidence), 4)
        entry["startMs"] = line_start
        entry["endMs"] = line_end
        entry["words"] = words
        trusted_count += 1

    if not ignore_trust and (trusted_count == 0 or trusted_count < MIN_TRUSTED_SHARE * len(sung)):
        # Nothing trustworthy: report no match rather than misleading words.
        for entry in output:
            entry["trusted"] = False
            entry["words"] = []
        trusted_count = 0

    return {
        "offsetMs": offset_ms,
        "lines": output,
        "stats": {
            "trustedLines": trusted_count,
            "totalLines": total_lines,
            "sungLines": len(sung),
        },
    }
