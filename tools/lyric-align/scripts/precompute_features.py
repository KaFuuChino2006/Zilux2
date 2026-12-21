"""Precompute 16 kHz log-mel features for downloaded FMA clips.

Output: <out>/<track_id>.npy with float16 [T, 80].
"""

from __future__ import annotations

import argparse
import sys
from concurrent.futures import ProcessPoolExecutor, as_completed
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from lyric_align.features import log_mel, resample_to_16k  # noqa: E402


def _one(args: tuple[str, str]) -> tuple[str, bool, str]:
    src, dst = args
    try:
        import soundfile as sf

        audio, sr = sf.read(src, dtype="float32", always_2d=False)
        if audio.ndim > 1:
            audio = audio.mean(axis=1)
        audio = resample_to_16k(np.asarray(audio, dtype=np.float32), int(sr))[: 30 * 16000]
        mel = log_mel(audio)
        np.save(dst, mel.astype(np.float16))
        return Path(src).stem, True, ""
    except Exception as error:  # noqa: BLE001
        return Path(src).stem, False, f"{type(error).__name__}: {error}"


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--audio-dir", required=True)
    parser.add_argument("--out-dir", required=True)
    parser.add_argument("--workers", type=int, default=8)
    args = parser.parse_args()

    out_dir = Path(args.out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    jobs = []
    for path in sorted(Path(args.audio_dir).glob("*.mp3")):
        dst = out_dir / (path.stem + ".npy")
        if dst.is_file():
            continue
        jobs.append((str(path), str(dst)))
    print(f"pending {len(jobs)}", flush=True)
    ok = failed = 0
    with ProcessPoolExecutor(max_workers=args.workers) as pool:
        futures = [pool.submit(_one, job) for job in jobs]
        for index, future in enumerate(as_completed(futures), 1):
            name, good, message = future.result()
            if good:
                ok += 1
            else:
                failed += 1
                print(f"[mel] {name}: {message}", flush=True)
            if index % 500 == 0 or index == len(futures):
                print(f"[mel] {index}/{len(futures)} ok={ok} failed={failed}", flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
