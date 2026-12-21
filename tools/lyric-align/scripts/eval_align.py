"""Evaluate a student checkpoint/ONNX on a real audio file with known lyrics.

Mirrors the C# host pipeline (LyricAlignService.RunPipeline): 16 kHz mono ->
log-mel -> 20 s windows with 16 s core step -> ONNX/torch logits -> log_softmax
-> core frames stitched -> CTC forced alignment with line hints.

Usage (from tools/lyric-align):
  python scripts/eval_align.py --audio song.mp3 --lyrics lyrics.txt \
      --model model/model.onnx --lexicon model/pron.json.gz \
      [--teacher teacher/test_074231.npz]
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))


def load_line_texts(path: str | Path, lines_arg: str | None) -> list[dict]:
    if lines_arg:
        return [{"text": t} for t in lines_arg.split("|")]
    text = Path(path).read_text(encoding="utf-8")
    return [{"text": line.strip()} for line in text.splitlines() if line.strip()]


def student_logp(audio: np.ndarray, model_path: str, onnx: bool, threads: int = 4) -> np.ndarray:
    from lyric_align.features import (
        CONTEXT_MEL_FRAMES,
        CORE_MEL_FRAMES,
        N_MELS,
        WINDOW_MEL_FRAMES,
        log_mel,
        make_windows,
    )

    mel = log_mel(audio)
    mel_frames = mel.shape[0]
    score_frames = max(0, (mel_frames + 1) // 2)
    vocab = 127
    logp = np.full((score_frames, vocab), -4.844, dtype=np.float32)

    session = None
    if model_path.endswith(".onnx"):
        import onnxruntime as ort

        options = ort.SessionOptions()
        options.intra_op_num_threads = threads
        options.log_severity_level = 3
        session = ort.InferenceSession(model_path, sess_options=options, providers=["CPUExecutionProvider"])
    else:
        import torch
        from lyric_align.model import model_from_checkpoint_args

        ckpt = torch.load(model_path, map_location="cpu")
        args = ckpt.get("args", {}) if isinstance(ckpt, dict) else {}
        net = model_from_checkpoint_args(args)
        state = ckpt.get("model", ckpt) if isinstance(ckpt, dict) else ckpt
        net.load_state_dict(state)
        net.eval()

    half = CONTEXT_MEL_FRAMES // 2
    with_time = None
    for _, core_start, _, window in make_windows(mel):
        batch = window.T[None, None, :, :].astype(np.float32)  # [1,1,80,2000]
        if session is not None:
            logits = session.run(None, {"mel": batch})[0][0]
        else:
            import torch

            with torch.no_grad():
                logits = net(torch.from_numpy(batch)).numpy()[0]
        logits = logits.astype(np.float32)
        logits = logits - logits.max(axis=-1, keepdims=True)
        logp_win = logits - np.log(np.exp(logits).sum(axis=-1, keepdims=True))
        core_base = core_start // 2
        out_frames = logits.shape[0]
        for i in range(half, out_frames - half):
            global_frame = core_base + (i - half)
            if global_frame >= score_frames:
                break
            logp[global_frame] = logp_win[i]
    return logp


def align_one(logp: np.ndarray, lines: list[dict], lexicon_path: str):
    from lyric_align.align import align_logp
    from lyric_align.pron import Lexicon

    lex = Lexicon.load(lexicon_path)
    return align_logp(logp, lines, lex)


def print_result(tag: str, result: dict, show_words: bool = False) -> None:
    print(f"== {tag}: offsetMs={result.get('offsetMs')} stats={result.get('stats')}")
    for line in result["lines"]:
        words = line.get("words") or []
        wtext = ""
        if show_words and words:
            wtext = " | " + " ".join(f"{w['text']}@{w['startMs']}-{w['endMs']}" for w in words)
        conf = line.get("confidence")
        conf_s = f"{conf:.3f}" if isinstance(conf, (int, float)) else "-"
        print(
            f"  [{line['index']:2d}] trusted={str(line['trusted']):5s} conf={conf_s} "
            f"{line.get('startMs')}..{line.get('endMs')} {line.get('text', '')}{wtext}"
        )


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--audio", required=True)
    parser.add_argument("--lyrics", default=None)
    parser.add_argument("--lines", default=None, help="pipe-separated line texts")
    parser.add_argument("--model", required=True)
    parser.add_argument("--lexicon", required=True)
    parser.add_argument("--teacher", default=None, help="teacher npz to compare against")
    parser.add_argument("--words", action="store_true")
    parser.add_argument("--max-seconds", type=float, default=30.0)
    args = parser.parse_args()

    from lyric_align.teacher import load_audio_16k

    lines = load_line_texts(args.lyrics, args.lines)
    audio = load_audio_16k(args.audio)
    audio = audio[: int(args.max_seconds * 16000)]
    logp = student_logp(audio, args.model, args.model.endswith(".onnx"))
    result = align_one(logp, lines, args.lexicon)
    print_result("student", result, show_words=args.words)
    if args.teacher:
        with np.load(args.teacher) as data:
            t_logp = data["logp"].astype(np.float32)
        t_lines = lines[:]
        t_result = align_one(t_logp, t_lines, args.lexicon)
        print_result("teacher", t_result, show_words=args.words)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
