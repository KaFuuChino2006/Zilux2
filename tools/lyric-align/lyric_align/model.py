"""Phoneme student model (our own architecture, MIT).

Input:  [B, 1, 80, T]  80-band log-mel (100 fps), T even (2000 = 20 s window)
Output: [B, T/2, 127]  raw logits at 50 fps

Architecture: a 2-D conv front-end downsamples frequency x8 and time x2, then a
stack of dilated depthwise-separable 1-D conv blocks (LayerNorm + SiLU) models
local context on each side (each block adds +-2*dilation output frames; the
12-block release model reaches +-90 frames, 1.8 s at 50 fps), followed by a
linear phoneme head. Depthwise convs keep CPU inference fast and ONNX-friendly;
unlike the earlier BiGRU version, this stack trains stably under the
blank-heavy distillation loss.
"""

from __future__ import annotations

import torch
import torch.nn as nn
import torch.nn.functional as F

from .tokens import VOCAB_SIZE


class _Front(nn.Module):
    def __init__(self, dim: int, n_mels: int) -> None:
        super().__init__()
        self.conv = nn.Sequential(
            nn.Conv2d(1, 32, kernel_size=3, stride=(2, 2), padding=1),
            nn.BatchNorm2d(32),
            nn.SiLU(inplace=True),
            nn.Conv2d(32, 64, kernel_size=3, stride=(2, 1), padding=1),
            nn.BatchNorm2d(64),
            nn.SiLU(inplace=True),
            nn.Conv2d(64, 96, kernel_size=3, stride=(2, 1), padding=1),
            nn.BatchNorm2d(96),
            nn.SiLU(inplace=True),
        )
        flat = 96 * (n_mels // 8)
        self.proj = nn.Sequential(nn.Linear(flat, dim), nn.LayerNorm(dim), nn.SiLU(inplace=True))

    def forward(self, mel: torch.Tensor) -> torch.Tensor:
        h = self.conv(mel)  # [B, 96, 10, T/2]
        batch, channels, freq, frames = h.shape
        return self.proj(h.permute(0, 3, 1, 2).reshape(batch, frames, channels * freq))


class _ConvBlock(nn.Module):
    def __init__(self, dim: int, kernel: int = 5, dilation: int = 1) -> None:
        super().__init__()
        self.ln1 = nn.LayerNorm(dim)
        self.dw = nn.Conv1d(
            dim, dim, kernel, padding=(kernel // 2) * dilation, dilation=dilation, groups=dim
        )
        self.pw1 = nn.Conv1d(dim, dim * 2, 1)
        self.pw2 = nn.Conv1d(dim * 2, dim, 1)

    def forward(self, x: torch.Tensor) -> torch.Tensor:  # [B, T, dim]
        y = self.ln1(x).transpose(1, 2)
        y = self.dw(y)
        y = self.pw2(F.silu(self.pw1(y)))
        return x + y.transpose(1, 2)


class LyricAlignNet(nn.Module):
    def __init__(
        self,
        n_mels: int = 80,
        vocab: int = VOCAB_SIZE,
        dim: int = 192,
        n_blocks: int = 8,
        dilations: list[int] | tuple[int, ...] | None = None,
    ) -> None:
        super().__init__()
        if n_mels % 8 != 0:
            raise ValueError("n_mels must be divisible by 8")
        if dilations is None:
            if n_blocks % 4 != 0:
                raise ValueError("n_blocks must be a multiple of 4")
            pattern = [1, 2, 4, 8] * (n_blocks // 4)
        else:
            pattern = [int(value) for value in dilations]
            if len(pattern) != n_blocks:
                raise ValueError("dilations length must equal n_blocks")
        self.front = _Front(dim, n_mels)
        self.blocks = nn.ModuleList([_ConvBlock(dim, 5, dilation) for dilation in pattern])
        self.head = nn.Linear(dim, vocab)

    def forward(self, mel: torch.Tensor) -> torch.Tensor:
        x = self.front(mel)
        for block in self.blocks:
            x = block(x)
        return self.head(x)


def model_from_checkpoint_args(args: dict | None) -> LyricAlignNet:
    """Rebuild the network described by a checkpoint's saved training args."""
    args = args or {}
    raw = args.get("dilations")
    dilations = None
    if raw:
        if isinstance(raw, str):
            dilations = [int(part) for part in raw.split(",") if part.strip()]
        else:
            dilations = [int(value) for value in raw]
    return LyricAlignNet(
        dim=int(args.get("dim", 192)),
        n_blocks=int(args.get("blocks", 8)),
        dilations=dilations,
    )
