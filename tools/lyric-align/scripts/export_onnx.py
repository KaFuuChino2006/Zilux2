"""Export the trained student to ONNX (fp32 + optional int8) and verify parity."""

from __future__ import annotations

import argparse
import json
import math
import sys
from pathlib import Path

import numpy as np
import torch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from lyric_align.model import model_from_checkpoint_args  # noqa: E402
from lyric_align.tokens import VOCAB_SIZE  # noqa: E402


def build_model(ckpt: dict):
    args = ckpt.get("args", {}) if isinstance(ckpt, dict) else {}
    model = model_from_checkpoint_args(args)
    state = ckpt.get("model", ckpt) if isinstance(ckpt, dict) else ckpt
    model.load_state_dict(state)
    return model


def export(checkpoint: str, out_path: str) -> None:
    ckpt = torch.load(checkpoint, map_location="cpu")
    model = build_model(ckpt)
    model.eval()
    out = Path(out_path)
    out.parent.mkdir(parents=True, exist_ok=True)
    dummy_frames = 2000
    dummy = torch.randn(1, 1, 80, dummy_frames)
    torch.onnx.export(
        model,
        dummy,
        str(out),
        input_names=["mel"],
        output_names=["logits"],
        dynamic_axes={
            "mel": {0: "batch", 3: "frames"},
            "logits": {0: "batch", 1: "frames"},
        },
        opset_version=17,
        do_constant_folding=True,
        dynamo=False,
    )
    print(f"exported {out} ({out.stat().st_size} bytes)")

    import onnxruntime as ort

    session = ort.InferenceSession(str(out), providers=["CPUExecutionProvider"])
    for frames in (2000, 1200):
        x = torch.randn(1, 1, 80, frames)
        with torch.no_grad():
            expected = model(x).numpy()
        got = session.run(None, {"mel": x.numpy()})[0]
        diff = float(np.max(np.abs(expected - got)))
        print(f"frames={frames} shape={got.shape} max_diff={diff:.3e}")
        assert diff < 2e-3, "ONNX parity check failed"


def quantize(src: str, dst: str) -> None:
    from onnxruntime.quantization import QuantType, quantize_dynamic

    quantize_dynamic(
        model_input=src,
        model_output=dst,
        op_types_to_quantize=["MatMul", "Gemm", "Conv", "LSTM", "GRU"],
        weight_type=QuantType.QUInt8,
        per_channel=False,
        reduce_range=True,
    )
    print(f"quantized {dst} ({Path(dst).stat().st_size} bytes)")


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--checkpoint", required=True)
    parser.add_argument("--out", required=True)
    parser.add_argument("--int8", default=None)
    args = parser.parse_args()
    export(args.checkpoint, args.out)
    if args.int8:
        quantize(args.out, args.int8)
        import onnxruntime as ort

        fp32 = ort.InferenceSession(args.out, providers=["CPUExecutionProvider"])
        i8 = ort.InferenceSession(args.int8, providers=["CPUExecutionProvider"])
        x = np.random.randn(1, 1, 80, 2000).astype(np.float32)
        a = fp32.run(None, {"mel": x})[0]
        b = i8.run(None, {"mel": x})[0]
        print(
            "int8 parity: shape", b.shape,
            "max_abs_diff", float(np.max(np.abs(a - b))),
            "argmax_agree", float((a.argmax(-1) == b.argmax(-1)).mean()),
        )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
