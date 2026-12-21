"""Teacher pseudo-label extraction with ZIPA (CC BY 4.0).

ZIPA is a speech phone recognizer, used here purely as a teacher to produce
frame-level IPA posteriors (50 fps, 127 tokens) for our singing alignment
student.  No ZIPA code is vendored; we call the published ONNX export.
"""

from __future__ import annotations

import os
import sys
from pathlib import Path

import numpy as np


def _import_ort():
    import onnxruntime as ort

    return ort


def load_audio_16k(path: str | os.PathLike[str]) -> np.ndarray:
    """Decode an audio file to mono float32 at 16 kHz."""
    import librosa
    import soundfile as sf

    audio, sr = sf.read(str(path), dtype="float32", always_2d=False)
    if audio.ndim > 1:
        audio = audio.mean(axis=1)
    if sr != 16000:
        audio = librosa.resample(audio, orig_sr=sr, target_sr=16000)
    return np.asarray(audio, dtype=np.float32)


class KaldiFbank:
    """Pure-NumPy replica of lhotse's Kaldi Fbank used by ZIPA inference.

    FbankConfig(num_filters=80, dither=0.0, snip_edges=False): 400-sample frames
    (25 ms), 160-sample shift (10 ms), DC removal, 0.97 pre-emphasis, Povey
    window, 512-point FFT (zero padded on the right), 80 torchaudio-compatible
    mel banks from 20 Hz to 7600 Hz, log(max(energy, float32 eps)).  Avoids
    importing torch/lhotse in every teacher worker (saves ~1 GB commit each).
    """

    def __init__(self) -> None:
        self.frame_length = 400
        self.frame_shift = 160
        self.fft_length = 512
        self.num_filters = 80
        self._window = (
            (0.5 - 0.5 * np.cos(2 * np.pi * np.arange(self.frame_length) / (self.frame_length - 1))) ** 0.85
        ).astype(np.float32)
        self._fb = self._build_mel_banks().astype(np.float32)
        self._eps = np.float32(np.finfo(np.float32).eps)

    @staticmethod
    def _build_mel_banks() -> np.ndarray:
        num_bins = 80
        fft_length = 512
        sample_rate = 16000
        low_freq = 20.0
        high_freq = -400.0 + 0.5 * sample_rate
        num_fft_bins = fft_length // 2
        fft_bin_width = sample_rate / fft_length
        mel_low = 1127.0 * np.log(1.0 + low_freq / 700.0)
        mel_high = 1127.0 * np.log(1.0 + high_freq / 700.0)
        delta = (mel_high - mel_low) / (num_bins + 1)
        bins = np.arange(num_bins, dtype=np.float64)[:, None]
        left = mel_low + bins * delta
        center = mel_low + (bins + 1.0) * delta
        right = mel_low + (bins + 2.0) * delta
        mel = 1127.0 * np.log(
            1.0 + (fft_bin_width * np.arange(num_fft_bins, dtype=np.float64))[None, :] / 700.0
        )
        up = (mel - left) / (center - left)
        down = (right - mel) / (right - center)
        fb = np.maximum(0.0, np.minimum(up, down))
        fb = np.pad(fb, ((0, 0), (0, 1)))  # zero weight for the Nyquist bin
        return fb.T  # [257, 80]

    def __call__(self, audio: np.ndarray) -> np.ndarray:
        x = np.asarray(audio, dtype=np.float32)
        num_samples = len(x)
        num_frames = (num_samples + self.frame_shift // 2) // self.frame_shift
        if num_frames <= 0:
            return np.zeros((0, self.num_filters), dtype=np.float32)
        new_samples = (num_frames - 1) * self.frame_shift + self.frame_length
        npad = new_samples - num_samples
        npad_left = (self.frame_length - self.frame_shift) // 2
        npad_right = npad - npad_left
        pad_left = x[:npad_left][::-1]
        pad_right = x[-npad_right:][::-1] if npad_right > 0 else np.zeros(0, dtype=np.float32)
        padded_audio = np.concatenate([pad_left, x, pad_right])
        frames = np.lib.stride_tricks.sliding_window_view(
            padded_audio, self.frame_length
        )[:: self.frame_shift][:num_frames].astype(np.float32).copy()
        frames -= frames.mean(axis=1, keepdims=True)
        previous = np.concatenate([frames[:, :1], frames[:, :-1]], axis=1)
        frames = frames - 0.97 * previous
        frames *= self._window[None, :]
        padded = np.zeros((num_frames, self.fft_length), dtype=np.float32)
        padded[:, : self.frame_length] = frames
        spectrum = np.fft.rfft(padded, n=self.fft_length, axis=1)
        power = (spectrum.real ** 2 + spectrum.imag ** 2).astype(np.float32)
        mel = power @ self._fb
        return np.log(np.maximum(mel, self._eps)).astype(np.float32)


class ZipaTeacher:
    """Runs the ZIPA small CTC ONNX model on 16 kHz mono audio."""

    def __init__(self, model_path: str | os.PathLike[str], threads: int = 4) -> None:
        ort = _import_ort()
        options = ort.SessionOptions()
        options.intra_op_num_threads = max(1, int(threads))
        options.inter_op_num_threads = 1
        options.log_severity_level = 3
        self.session = ort.InferenceSession(
            str(model_path), sess_options=options, providers=["CPUExecutionProvider"]
        )
        self.fbank = KaldiFbank()

    def features(self, audio: np.ndarray) -> np.ndarray:
        return self.fbank(audio)  # [T, 80]

    def log_probs(self, audio: np.ndarray) -> np.ndarray:
        """Return float32 log-probabilities [T2, 127] at 20 ms per frame."""
        feats = self.features(audio)
        x = feats[None].astype(np.float32)
        x_lens = np.array([feats.shape[0]], dtype=np.int64)
        out = self.session.run(None, {"x": x, "x_lens": x_lens})
        logp = out[0][0]
        return np.asarray(logp, dtype=np.float32)


def greedy_tokens(logp: np.ndarray) -> np.ndarray:
    """Collapse argmax frames into a CTC greedy token sequence (no blanks)."""
    idx = logp.argmax(axis=-1)
    out = []
    prev = -1
    for token in idx.tolist():
        if token != 0 and token != prev:
            out.append(token)
        prev = token
    return np.asarray(out, dtype=np.int16)


MAX_TEACHER_SECONDS = 30.0


def extract_file(
    audio_path: str | os.PathLike[str],
    out_npz: str | os.PathLike[str],
    teacher: ZipaTeacher,
) -> bool:
    audio = load_audio_16k(audio_path)
    # fma_large mostly holds 30 s clips; a few entries are full songs, which
    # would make the Zipformer attention blow up in memory.  Cap at 30 s.
    audio = audio[: int(MAX_TEACHER_SECONDS * 16000)]
    if len(audio) < 1600:  # < 0.1 s
        return False
    logp = teacher.log_probs(audio)
    greedy = greedy_tokens(logp)
    np.savez(
        str(out_npz),
        logp=logp.astype(np.float16),
        greedy=greedy,
        frames=np.int32(logp.shape[0]),
        duration_ms=np.int32(round(len(audio) / 16000.0 * 1000)),
    )
    return True


# ---------------- batch runner ----------------


def _worker_init(model_path: str, threads: int) -> None:
    global _TEACHER
    _TEACHER = ZipaTeacher(model_path, threads=threads)


def _worker_one(job: tuple[str, str]) -> tuple[str, bool, str]:
    src, dst = job
    try:
        ok = extract_file(src, dst, _TEACHER)
        return (Path(src).stem, ok, "" if ok else "too-short")
    except Exception as error:  # noqa: BLE001
        return (Path(src).stem, False, f"{type(error).__name__}: {error}")


def run_batch(
    audio_dir: str | os.PathLike[str],
    out_dir: str | os.PathLike[str],
    model_path: str | os.PathLike[str],
    workers: int = 8,
    threads_per_worker: int = 3,
    limit: int | None = None,
) -> dict[str, int]:
    """Process files in chunked process pools; tolerate worker crashes.

    A corrupt media file can crash a native decoder and take its worker process
    with it (BrokenProcessPool).  Chunks bound the loss, and a failing chunk is
    retried file-by-file in isolated subprocesses so one bad file is skipped.
    """
    import subprocess

    from concurrent.futures import ProcessPoolExecutor, as_completed

    audio_paths = sorted(Path(audio_dir).glob("*.mp3"))
    out_root = Path(out_dir)
    out_root.mkdir(parents=True, exist_ok=True)
    jobs: list[tuple[str, str]] = []
    for path in audio_paths:
        dst = out_root / (path.stem + ".npz")
        if dst.is_file():
            continue
        jobs.append((str(path), str(dst)))
    if limit is not None:
        jobs = jobs[:limit]
    stats = {"queued": len(jobs), "ok": 0, "failed": 0, "crashed": 0}
    if not jobs:
        return stats

    def isolated(job: tuple[str, str]) -> tuple[str, bool, str]:
        try:
            proc = subprocess.run(
                [
                    sys.executable,
                    "-m",
                    "lyric_align.teacher",
                    "--one",
                    job[0],
                    job[1],
                    "--model",
                    str(model_path),
                    "--threads",
                    "2",
                ],
                capture_output=True,
                timeout=180,
                env={**os.environ, "PYTHONIOENCODING": "utf-8"},
            )
            if proc.returncode == 0 and Path(job[1]).is_file():
                return (Path(job[0]).stem, True, "")
            return (Path(job[0]).stem, False, f"isolated exit={proc.returncode}")
        except Exception as error:  # noqa: BLE001
            return (Path(job[0]).stem, False, f"isolated {type(error).__name__}: {error}")

    chunk_size = 800
    total = len(jobs)
    done = 0
    for chunk_start in range(0, total, chunk_size):
        chunk = jobs[chunk_start : chunk_start + chunk_size]
        broken = False
        try:
            with ProcessPoolExecutor(
                max_workers=workers,
                initializer=_worker_init,
                initargs=(str(model_path), threads_per_worker),
            ) as pool:
                futures = [pool.submit(_worker_one, job) for job in chunk]
                for future in as_completed(futures):
                    name, ok, message = future.result()
                    done += 1
                    if ok:
                        stats["ok"] += 1
                    else:
                        stats["failed"] += 1
                        print(f"[teacher] {name}: {message}", flush=True)
                    if done % 100 == 0 or done == total:
                        print(
                            f"[teacher] {done}/{total} ok={stats['ok']} failed={stats['failed']} crashed={stats['crashed']}",
                            flush=True,
                        )
        except Exception as error:  # noqa: BLE001 - BrokenProcessPool and friends
            broken = True
            print(f"[teacher] chunk crashed ({type(error).__name__}); retrying isolated", flush=True)
        if broken:
            for job in chunk:
                if Path(job[1]).is_file():
                    done += 1
                    continue
                name, ok, message = isolated(job)
                done += 1
                if ok:
                    stats["ok"] += 1
                else:
                    stats["failed"] += 1
                    if "isolated exit" in message:
                        stats["crashed"] += 1
                    print(f"[teacher] {name}: {message}", flush=True)
            print(
                f"[teacher] {done}/{total} ok={stats['ok']} failed={stats['failed']} crashed={stats['crashed']}",
                flush=True,
            )
    return stats


def main(argv: list[str] | None = None) -> int:
    import argparse

    parser = argparse.ArgumentParser(description="Extract ZIPA teacher log-probs")
    parser.add_argument("--audio-dir")
    parser.add_argument("--out-dir")
    parser.add_argument("--model", required=True)
    parser.add_argument("--workers", type=int, default=8)
    parser.add_argument("--threads", type=int, default=3)
    parser.add_argument("--limit", type=int, default=None)
    parser.add_argument("--one", nargs=2, metavar=("AUDIO", "OUT_NPZ"), default=None)
    args = parser.parse_args(argv)
    if args.one:
        teacher = ZipaTeacher(args.model, threads=args.threads)
        ok = extract_file(args.one[0], args.one[1], teacher)
        return 0 if ok else 2
    if not args.audio_dir or not args.out_dir:
        parser.error("--audio-dir and --out-dir are required")
    stats = run_batch(
        args.audio_dir,
        args.out_dir,
        args.model,
        workers=args.workers,
        threads_per_worker=args.threads,
        limit=args.limit,
    )
    print(stats)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
