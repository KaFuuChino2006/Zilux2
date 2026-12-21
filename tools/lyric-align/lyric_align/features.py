"""Log-mel feature extractor shared (by specification) with the C# host.

Spec (kept in sync with src/Zilux2/Lyrics/LyricAlignFeatures.cs):
  * 16 kHz mono float input
  * periodic Hann window of 400 samples (25 ms), zero-padded into 512 FFT bins
    (window placed at offset 56), hop 160 samples (10 ms), frames centred on
    samples k*160 (zero-padded 256 samples at both ends)
  * 80 HTK-mel bands between 30 Hz and 7600 Hz, triangular filters with peak 1
  * log(max(energy, 1e-6))
  * each 20 s window (2000 frames) is standardised (mean 0, std 1) on its own.
"""

from __future__ import annotations

import numpy as np

SAMPLE_RATE = 16000
N_FFT = 512
WIN_LENGTH = 400
HOP = 160
N_MELS = 80
FMIN = 30.0
FMAX = 7600.0
LOG_FLOOR = 1e-6
MEL_FPS = 100
WINDOW_MEL_FRAMES = 2000  # 20 s
CONTEXT_MEL_FRAMES = 200  # 2 s
CORE_MEL_FRAMES = WINDOW_MEL_FRAMES - 2 * CONTEXT_MEL_FRAMES  # 16 s
SCORE_FPS = 50
SCORE_FRAME_MS = 20

_HANN = 0.5 - 0.5 * np.cos(2 * np.pi * np.arange(WIN_LENGTH) / WIN_LENGTH)


def _hz_to_mel(hz):
    return 2595.0 * np.log10(1.0 + hz / 700.0)


def _mel_to_hz(mel):
    return 700.0 * (10.0 ** (mel / 2595.0) - 1.0)


def _build_mel_filters() -> np.ndarray:
    """Return [N_MELS, N_FFT//2+1] triangular filter weights."""
    mel_low = _hz_to_mel(FMIN)
    mel_high = _hz_to_mel(FMAX)
    points = np.linspace(mel_low, mel_high, N_MELS + 2)
    hz_points = _mel_to_hz(points)
    bin_freqs = np.arange(N_FFT // 2 + 1) * (SAMPLE_RATE / N_FFT)
    filters = np.zeros((N_MELS, N_FFT // 2 + 1), dtype=np.float32)
    for band in range(N_MELS):
        left, center, right = hz_points[band : band + 3]
        up = (bin_freqs - left) / max(center - left, 1e-9)
        down = (right - bin_freqs) / max(right - center, 1e-9)
        weights = np.clip(np.minimum(up, down), 0.0, None)
        filters[band] = weights.astype(np.float32)
    return filters


_MEL_FILTERS = _build_mel_filters()


def num_frames(num_samples: int) -> int:
    if num_samples <= 0:
        return 0
    return num_samples // HOP + 1


def log_mel(audio: np.ndarray) -> np.ndarray:
    """Compute log-mel features [T, 80] (float32) from 16 kHz mono audio."""
    audio = np.asarray(audio, dtype=np.float32).reshape(-1)
    n = len(audio)
    if n == 0:
        return np.zeros((0, N_MELS), dtype=np.float32)
    frames = n // HOP + 1
    padded = np.zeros(n + N_FFT, dtype=np.float32)
    padded[N_FFT // 2 : N_FFT // 2 + n] = audio
    # Build strided frames, zero everything outside the 400-sample Hann window
    # and apply the window centred in the 512-bin FFT.
    idx = np.arange(frames)[:, None] * HOP + np.arange(N_FFT)[None, :]
    specs = padded[idx]
    specs[:, :56] = 0.0
    specs[:, 456:] = 0.0
    specs[:, 56 : 56 + WIN_LENGTH] *= _HANN[None, :]
    spectrum = np.fft.rfft(specs, n=N_FFT, axis=1)
    power = (spectrum.real ** 2 + spectrum.imag ** 2).astype(np.float32)
    mel = power @ _MEL_FILTERS.T  # [T, 80]
    return np.log(np.maximum(mel, LOG_FLOOR)).astype(np.float32)


def silence_log_mel_value() -> float:
    return float(np.log(LOG_FLOOR))


def resample_to_16k(audio: np.ndarray, sr: int) -> np.ndarray:
    """32 zero-crossing Kaiser(beta=8, passband 0.95) windowed-sinc resampler.

    Polyphase table (512 phases); byte-for-byte equivalent in design to
    src/Zilux2/Lyrics/LyricAlignAudio.cs.
    """
    audio = np.asarray(audio, dtype=np.float32).reshape(-1)
    if sr == SAMPLE_RATE or audio.size == 0:
        return audio
    step = sr / float(SAMPLE_RATE)
    ratio = SAMPLE_RATE / float(sr)
    cutoff = 0.95 * 0.5 * min(1.0, ratio)
    half = int(np.ceil(16.0 / cutoff))
    taps = 2 * half
    phases = 512

    from numpy import i0 as np_i0

    table = np.zeros((phases, taps), dtype=np.float32)
    offsets = np.arange(taps) - (half - 1)
    for phase in range(phases):
        frac = phase / float(phases)
        d = offsets - frac
        x = d / half
        inside = np.abs(x) < 1.0
        arg = 2.0 * cutoff * d
        with np.errstate(divide="ignore", invalid="ignore"):
            sinc = np.where(arg == 0, 1.0, np.sin(np.pi * arg) / (np.pi * arg))
        window = np.where(inside, np_i0(8.0 * np.sqrt(np.clip(1.0 - x * x, 0.0, None))) / np_i0(8.0), 0.0)
        weights = (sinc * window).astype(np.float32)
        weights[~inside] = 0.0
        s = float(weights.sum())
        if s != 0.0:
            weights /= s
        table[phase] = weights

    count = int(np.ceil(audio.size / step))
    out = np.empty(count, dtype=np.float32)
    pad = np.concatenate([np.zeros(half, dtype=np.float32), audio, np.zeros(half, dtype=np.float32)])
    tap_offsets = np.arange(taps) - (half - 1)
    chunk = 16384
    for start in range(0, count, chunk):
        end = min(count, start + chunk)
        centers = np.arange(start, end, dtype=np.float64) * step
        bases = np.floor(centers).astype(np.int64)
        phase = np.rint((centers - bases) * phases).astype(np.int64)
        wrap = phase >= phases
        phase = np.where(wrap, 0, phase)
        bases = bases + wrap.astype(np.int64)
        idx = bases[:, None] + tap_offsets[None, :] + half
        idx = np.clip(idx, 0, pad.size - 1)
        gathered = pad[idx]  # [chunk, taps]
        out[start:end] = np.sum(gathered * table[phase], axis=1)
    return out


def normalize_window(window: np.ndarray) -> np.ndarray:
    """Standardise a [T, 80] window (mean 0, std 1) as float32."""
    mean = float(window.mean())
    std = float(window.std())
    return ((window - mean) / (std + 1e-5)).astype(np.float32)


def make_windows(log_mel_full: np.ndarray):
    """Yield (window_index, core_start_mel_frame, core_mel_frames, input[2000,80]).

    Core segments are [c, c + 1600) for c = 0, 1600, 3200, ...; each model
    input is 2000 frames [c - 200, c + 1800) with silence padding outside.
    """
    total = log_mel_full.shape[0]
    if total == 0:
        return
    pad_value = silence_log_mel_value()
    step = CORE_MEL_FRAMES
    starts = list(range(0, total, step))
    for index, core_start in enumerate(starts):
        core_len = min(step, total - core_start)
        window = np.full((WINDOW_MEL_FRAMES, N_MELS), pad_value, dtype=np.float32)
        src_start = core_start - CONTEXT_MEL_FRAMES
        src_end = src_start + WINDOW_MEL_FRAMES
        dst_start = 0
        if src_start < 0:
            dst_start = -src_start
            src_start = 0
        clip_end = min(src_end, total)
        if clip_end > src_start:
            window[dst_start : dst_start + (clip_end - src_start)] = log_mel_full[
                src_start:clip_end
            ]
        yield index, core_start, core_len, normalize_window(window)
