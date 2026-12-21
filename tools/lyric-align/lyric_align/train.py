"""Train the phoneme-CTC student from ZIPA teacher posteriors.

Data layout (kept outside the repository):
  DATA_ROOT/features/<id>.npy   float16 [T_mel, 80]  (our log-mel)
  DATA_ROOT/teacher/<id>.npz    logp float16 [T2,127], greedy int16, frames

Each training sample is a random 20 s crop (2000 mel frames), standardised on
its own, with teacher frames [start/2, start/2+1000).  Loss = KL(teacher ||
student) + CTC loss against the teacher's greedy token sequence.
"""

from __future__ import annotations

import argparse
import json
import math
import os
import random
import time
from pathlib import Path

import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F
from torch.utils.data import DataLoader, Dataset, WeightedRandomSampler

from .features import CORE_MEL_FRAMES, N_MELS, normalize_window
from .model import LyricAlignNet
from .tokens import VOCAB_SIZE

MEL_WINDOW = CORE_MEL_FRAMES  # 1600?  -- training uses a 2000-frame (20 s) crop
TRAIN_MEL_FRAMES = 2000
TRAIN_SCORE_FRAMES = 1000
LOG_VOCAB = math.log(VOCAB_SIZE)


def load_teacher_stats(data_root: str | os.PathLike[str]) -> dict[str, dict]:
    path = Path(data_root) / "teacher_stats.json"
    if not path.is_file():
        return {}
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception:  # noqa: BLE001
        return {}


def teacher_mean_entropy(npz_path: str) -> float:
    with np.load(npz_path) as data:
        logp = data["logp"].astype(np.float32)
        frames = int(data["frames"])
    logp = logp[:frames]
    if logp.size == 0:
        return LOG_VOCAB
    probs = np.exp(logp)
    entropy = -(probs * logp).sum(-1)
    return float(entropy.mean())


def list_pairs(data_root: str | os.PathLike[str]) -> list[tuple[str, str, str]]:
    root = Path(data_root)
    pairs = []
    for mel_path in sorted((root / "features").glob("*.npy")):
        teacher_path = root / "teacher" / (mel_path.stem + ".npz")
        if not teacher_path.is_file():
            continue
        pairs.append((mel_path.stem, str(mel_path), str(teacher_path)))
    return pairs


def split_ids(pairs: list[tuple[str, str, str]], val_mod: int = 20) -> tuple[list, list]:
    train, val = [], []
    for index, item in enumerate(pairs):
        (val if index % val_mod == 0 else train).append(item)
    return train, val


def spec_augment(mel: np.ndarray, rng: random.Random) -> np.ndarray:
    out = mel.copy()
    for _ in range(2):
        width = rng.randint(0, 8)
        if width > 0:
            start = rng.randint(0, N_MELS - width)
            out[:, start : start + width] = 0.0
    for _ in range(2):
        width = rng.randint(0, 80)
        if width > 0:
            start = rng.randint(0, out.shape[0] - width)
            out[start : start + width, :] = 0.0
    return out


class CropDataset(Dataset):
    def __init__(self, pairs, augment: bool, seed: int = 0) -> None:
        self.pairs = pairs
        self.augment = augment
        self.rng = random.Random(seed)

    def __len__(self) -> int:
        return len(self.pairs)

    def __getitem__(self, index: int):
        _, mel_path, teacher_path = self.pairs[index]
        mel = np.load(mel_path).astype(np.float32)  # [T, 80]
        with np.load(teacher_path) as data:
            logp = data["logp"].astype(np.float32)  # [T2, 127]
        mel_frames = mel.shape[0]
        t2 = logp.shape[0]
        max_start = min(mel_frames, t2 * 2) - TRAIN_MEL_FRAMES
        # start must be an even mel frame (20 ms grid).
        max_even = max(0, max_start // 2) * 2
        start = self.rng.randrange(0, max_even + 1, 2) if max_even > 0 else 0
        window = mel[start : start + TRAIN_MEL_FRAMES]
        if window.shape[0] < TRAIN_MEL_FRAMES:
            pad = np.full(
                (TRAIN_MEL_FRAMES - window.shape[0], N_MELS),
                float(np.log(1e-6)),
                dtype=np.float32,
            )
            window = np.concatenate([window, pad], axis=0)
        window = normalize_window(window)
        if self.augment:
            window = spec_augment(window, self.rng)
        score_start = start // 2
        target_logp = logp[score_start : score_start + TRAIN_SCORE_FRAMES]
        mask = np.ones((TRAIN_SCORE_FRAMES,), dtype=np.float32)
        if target_logp.shape[0] < TRAIN_SCORE_FRAMES:
            pad_n = TRAIN_SCORE_FRAMES - target_logp.shape[0]
            fill = np.full((pad_n, VOCAB_SIZE), -math.log(VOCAB_SIZE), dtype=np.float32)
            target_logp = np.concatenate([target_logp, fill], axis=0)
            mask[-pad_n:] = 0.0
        # Teacher greedy token sequence for this crop.
        idx = target_logp.argmax(axis=-1)
        valid = mask > 0
        greedy = []
        prev = -1
        for frame in range(TRAIN_SCORE_FRAMES):
            if not valid[frame]:
                break
            token = int(idx[frame])
            if token != 0 and token != prev:
                greedy.append(token)
            prev = token
        return {
            "mel": torch.from_numpy(window.T.copy()),  # [80, 2000]
            "teacher": torch.from_numpy(target_logp),
            "mask": torch.from_numpy(mask),
            "greedy": torch.tensor(greedy, dtype=torch.long),
        }


def collate(batch):
    mels = torch.stack([b["mel"] for b in batch]).unsqueeze(1)  # [B,1,80,T]
    teacher = torch.stack([b["teacher"] for b in batch])
    mask = torch.stack([b["mask"] for b in batch])
    targets = torch.cat([b["greedy"] for b in batch])
    target_lengths = torch.tensor([len(b["greedy"]) for b in batch], dtype=torch.long)
    return mels, teacher, mask, targets, target_lengths


def make_val_crops(pairs, max_items: int = 48):
    items = []
    for _, mel_path, teacher_path in pairs[:max_items]:
        mel = np.load(mel_path).astype(np.float32)
        with np.load(teacher_path) as data:
            logp = data["logp"].astype(np.float32)
        frames = min(mel.shape[0], TRAIN_MEL_FRAMES)
        start = max(0, (min(mel.shape[0], logp.shape[0] * 2) - TRAIN_MEL_FRAMES) // 4 * 2)
        window = mel[start : start + TRAIN_MEL_FRAMES]
        if window.shape[0] < TRAIN_MEL_FRAMES:
            pad = np.full(
                (TRAIN_MEL_FRAMES - window.shape[0], N_MELS),
                float(np.log(1e-6)),
                dtype=np.float32,
            )
            window = np.concatenate([window, pad], axis=0)
        window = normalize_window(window)
        score_start = start // 2
        target = logp[score_start : score_start + TRAIN_SCORE_FRAMES]
        if target.shape[0] < TRAIN_SCORE_FRAMES:
            pad_n = TRAIN_SCORE_FRAMES - target.shape[0]
            fill = np.full((pad_n, VOCAB_SIZE), -math.log(VOCAB_SIZE), dtype=np.float32)
            target = np.concatenate([target, fill], axis=0)
        items.append((torch.from_numpy(window.T.copy()), torch.from_numpy(target)))
    return items


@torch.no_grad()
def evaluate(model, val_items, device, batch_size: int = 8):
    model.eval()
    total_kd = 0.0
    total_correct = 0
    total_frames = 0
    nb_correct = 0
    nb_total = 0
    nb_top5 = 0
    conf_kd = 0.0
    conf_frames = 0
    count = 0
    for start in range(0, len(val_items), batch_size):
        chunk = val_items[start : start + batch_size]
        mels = torch.stack([c[0] for c in chunk]).unsqueeze(1).to(device)
        teacher = torch.stack([c[1] for c in chunk]).to(device)
        logits = model(mels)
        logp = F.log_softmax(logits, dim=-1)
        probs = teacher.exp()
        kd_per = -(probs * logp).sum(dim=-1)
        kd = kd_per.mean()
        with torch.no_grad():
            entropy = -(probs * teacher).sum(dim=-1)
            conf = entropy < 1.5
            conf_kd += float((kd_per * conf).sum())
            conf_frames += int(conf.sum())
        pred = logits.argmax(dim=-1)
        target = teacher.argmax(dim=-1)
        top5 = logits.topk(5, dim=-1).indices
        in_top5 = (top5 == target.unsqueeze(-1)).any(dim=-1)
        total_kd += float(kd) * len(chunk)
        total_correct += int((pred == target).sum())
        total_frames += pred.numel()
        nonblank = target != 0
        nb_total += int(nonblank.sum())
        nb_correct += int(((pred == target) & nonblank).sum())
        nb_top5 += int((in_top5 & nonblank).sum())
        count += len(chunk)
    model.train()
    nb_acc = nb_correct / max(nb_total, 1)
    nb_top5_rate = nb_top5 / max(nb_total, 1)
    kd_conf = conf_kd / max(conf_frames, 1)
    return total_kd / max(count, 1), total_correct / max(total_frames, 1), nb_acc, nb_top5_rate, kd_conf


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--data-root", required=True)
    parser.add_argument("--out-dir", required=True)
    parser.add_argument("--epochs", type=int, default=30)
    parser.add_argument("--batch-size", type=int, default=16)
    parser.add_argument("--lr", type=float, default=1.5e-3)
    parser.add_argument("--workers", type=int, default=4)
    parser.add_argument("--val-mod", type=int, default=20)
    parser.add_argument("--resume", default=None)
    parser.add_argument("--init-weights", default=None, help="warm-start model weights with a fresh optimizer/schedule")
    parser.add_argument("--steps-per-epoch", type=int, default=None)
    parser.add_argument("--ctc-weight", type=float, default=0.5)
    parser.add_argument(
        "--teacher-temp",
        type=float,
        default=1.0,
        help="softmax temperature applied to teacher log-probs for the training loss (<1 sharpens)",
    )
    parser.add_argument("--dim", type=int, default=192)
    parser.add_argument("--blocks", type=int, default=8)
    parser.add_argument(
        "--dilations",
        default=None,
        help="comma-separated dilation per conv block, e.g. 1,2,4,8,16,32,1,2,4,8,16,32 (default: 1,2,4,8 repeated)",
    )
    parser.add_argument(
        "--sample-weight",
        type=float,
        default=0.0,
        help="weighted sampling alpha: track weight = 1 + alpha * (1 - H_teacher/log(127)); needs teacher_stats.json",
    )
    parser.add_argument(
        "--frame-weight",
        type=float,
        default=0.0,
        help="frame-level KD confidence weighting exponent gamma on (1 - H_teacher/log(127))",
    )
    parser.add_argument(
        "--extra-root",
        action="append",
        default=None,
        help="optional extra data root (features/ + teacher/) with out-of-domain tracks; repeatable. "
        "By default every 5th sorted track is held out; see --extra-holdout-file.",
    )
    parser.add_argument(
        "--extra-repeat",
        default="1",
        help="repeat each extra-root training track this many times per epoch; int or comma-separated per root",
    )
    parser.add_argument(
        "--extra-holdout-file",
        default=None,
        help="JSON list of extra-root stems to hold out from training (overrides the default every-5th split)",
    )
    parser.add_argument(
        "--save-epochs",
        action="store_true",
        help="also write model-only checkpoints (epoch_XX.pt) after every epoch for offline per-epoch evaluation",
    )
    parser.add_argument("--seed", type=int, default=1234)
    args = parser.parse_args()

    torch.manual_seed(args.seed)
    np.random.seed(args.seed)
    random.seed(args.seed)
    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    out_dir = Path(args.out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)

    pairs = list_pairs(args.data_root)
    train_pairs, val_pairs = split_ids(pairs, args.val_mod)
    if args.extra_root:
        roots = args.extra_root if isinstance(args.extra_root, list) else [args.extra_root]
        repeat_parts = [part.strip() for part in str(args.extra_repeat).split(",") if part.strip()]
        if len(repeat_parts) == 1:
            repeats = [max(1, int(repeat_parts[0]))] * len(roots)
        else:
            repeats = [max(1, int(part)) for part in repeat_parts]
            if len(repeats) != len(roots):
                raise SystemExit("--extra-repeat must have one value or one per --extra-root")
        holdout_names: set[str] | None = None
        if args.extra_holdout_file:
            holdout_names = set(
                json.loads(Path(args.extra_holdout_file).read_text(encoding="utf-8"))
            )
        extra_train: list = []
        extra_holdout: list[str] = []
        for root, repeat in zip(roots, repeats):
            extra_pairs = list_pairs(root)
            if holdout_names is not None:
                kept = [p for p in extra_pairs if p[0] not in holdout_names]
                holdout = [p for p in extra_pairs if p[0] in holdout_names]
            else:
                kept = [p for i, p in enumerate(extra_pairs) if i % 5 != 0]
                holdout = [p for i, p in enumerate(extra_pairs) if i % 5 == 0]
            extra_train += kept * repeat
            extra_holdout += [p[0] for p in holdout]
            print(
                f"extra root={root} total={len(extra_pairs)} train={len(kept)}x{repeat} holdout={len(holdout)}",
                flush=True,
            )
        train_pairs = train_pairs + extra_train
        json.dump(extra_holdout, open(out_dir / "extra_holdout.json", "w"))
        print(
            f"extra total train={len(extra_train)} holdout={len(extra_holdout)}",
            flush=True,
        )
    print(f"pairs={len(pairs)} train={len(train_pairs)} val={len(val_pairs)} device={device}", flush=True)
    if not train_pairs:
        raise SystemExit("no training pairs found")

    train_ds = CropDataset(train_pairs, augment=True, seed=args.seed)
    val_items = make_val_crops(val_pairs, max_items=48)
    sampler = None
    if args.sample_weight > 0:
        stats = load_teacher_stats(args.data_root)
        if not stats:
            print("warning: teacher_stats.json missing, --sample-weight ignored", flush=True)
        else:
            weights = []
            entropy_cache: dict[str, float] = {}
            for tid, _, tpath in train_pairs:
                entry = stats.get(tid)
                if entry is not None:
                    h = float(entry.get("h", LOG_VOCAB))
                else:
                    if tid not in entropy_cache:
                        try:
                            entropy_cache[tid] = teacher_mean_entropy(tpath)
                        except Exception:  # noqa: BLE001
                            entropy_cache[tid] = LOG_VOCAB
                    h = entropy_cache[tid]
                informative = max(0.0, min(1.0, 1.0 - h / LOG_VOCAB))
                weights.append(1.0 + args.sample_weight * informative)
            sampler = WeightedRandomSampler(weights, num_samples=len(train_pairs), replacement=True)
            print(f"weighted sampling alpha={args.sample_weight} tracks={len(weights)}", flush=True)
    train_loader = DataLoader(
        train_ds,
        batch_size=args.batch_size,
        shuffle=sampler is None,
        sampler=sampler,
        num_workers=args.workers,
        collate_fn=collate,
        pin_memory=(device.type == "cuda"),
        persistent_workers=args.workers > 0,
        prefetch_factor=4 if args.workers > 0 else None,
    )

    dilations = None
    if args.dilations:
        dilations = [int(part) for part in str(args.dilations).split(",") if part.strip()]
    model = LyricAlignNet(dim=args.dim, n_blocks=args.blocks, dilations=dilations).to(device)
    n_params = sum(p.numel() for p in model.parameters())
    print(f"params={n_params}", flush=True)
    optimizer = torch.optim.AdamW(model.parameters(), lr=args.lr, weight_decay=0.01)
    steps_per_epoch = args.steps_per_epoch or math.ceil(len(train_pairs) / args.batch_size)
    total_steps = steps_per_epoch * args.epochs
    scheduler = torch.optim.lr_scheduler.LambdaLR(
        optimizer,
        lambda step: min(1.0, (step + 1) / max(200, int(0.05 * total_steps)))
        * 0.5 * (1.0 + math.cos(math.pi * min(1.0, step / max(1, total_steps)))),
    )
    ctc = nn.CTCLoss(blank=0, zero_infinity=True)
    start_epoch = 0
    best_score = float("-inf")
    if args.init_weights:
        init_ckpt = torch.load(args.init_weights, map_location="cpu")
        state = init_ckpt.get("model", init_ckpt) if isinstance(init_ckpt, dict) else init_ckpt
        model.load_state_dict(state)
        print(f"warm-started weights from {args.init_weights}", flush=True)
    if args.resume:
        ckpt = torch.load(args.resume, map_location="cpu")
        model.load_state_dict(ckpt["model"])
        if "optimizer" in ckpt:
            optimizer.load_state_dict(ckpt["optimizer"])
        start_epoch = int(ckpt.get("epoch", 0)) + 1
        best_score = float(ckpt.get("best_score", best_score))
        print(f"resumed from {args.resume} at epoch {start_epoch}", flush=True)

    use_bf16 = device.type == "cuda"
    log_path = out_dir / "train.log"
    step = start_epoch * steps_per_epoch
    for epoch in range(start_epoch, args.epochs):
        model.train()
        running_kd = 0.0
        running_ctc = 0.0
        running_n = 0
        started = time.time()
        for batch_index, batch in enumerate(train_loader):
            if batch_index >= steps_per_epoch:
                break
            mels, teacher, mask, targets, target_lengths = batch
            mels = mels.to(device, non_blocking=True)
            teacher = teacher.to(device, non_blocking=True)
            mask = mask.to(device, non_blocking=True)
            targets = targets.to(device, non_blocking=True)
            target_lengths = target_lengths.to(device, non_blocking=True)
            with torch.amp.autocast("cuda", dtype=torch.bfloat16, enabled=use_bf16):
                logits = model(mels)  # [B, 1000, 127]
                logp = F.log_softmax(logits, dim=-1)
                if args.teacher_temp == 1.0:
                    probs = teacher.exp()
                else:
                    probs = F.softmax(teacher / args.teacher_temp, dim=-1)
                kd_per_frame = -(probs * logp).sum(dim=-1)
                if args.frame_weight > 0:
                    # 按教师置信度加权：高熵（接近均匀）的帧权重低，但不为零。
                    with torch.no_grad():
                        entropy = -(probs * probs.clamp_min(1e-8).log()).sum(dim=-1)
                        weight = (1.0 - entropy / LOG_VOCAB).clamp(0.0, 1.0).pow(args.frame_weight)
                        weight = weight.clamp_min(0.02)
                    kd = (kd_per_frame * weight * mask).sum() / (weight * mask).sum().clamp_min(1.0)
                else:
                    kd = (kd_per_frame * mask).sum() / mask.sum().clamp_min(1.0)
                if args.ctc_weight > 0:
                    ctc_in = logp.transpose(0, 1)  # [T, B, V]
                    lengths = torch.full(
                        (logp.shape[0],), logp.shape[1], dtype=torch.long, device=device
                    )
                    ctc_loss = ctc(ctc_in, targets, lengths, target_lengths)
                    loss = kd + args.ctc_weight * ctc_loss
                else:
                    ctc_loss = torch.zeros((), device=device)
                    loss = kd
            optimizer.zero_grad(set_to_none=True)
            loss.backward()
            nn.utils.clip_grad_norm_(model.parameters(), 2.0)
            optimizer.step()
            scheduler.step()
            step += 1
            running_kd += float(kd.detach()) * mels.shape[0]
            running_ctc += float(ctc_loss.detach()) * mels.shape[0]
            running_n += mels.shape[0]
            if (batch_index + 1) % 50 == 0:
                print(
                    f"epoch {epoch} step {batch_index + 1}/{steps_per_epoch} "
                    f"kd={running_kd / running_n:.4f} ctc={running_ctc / running_n:.4f} "
                    f"lr={scheduler.get_last_lr()[0]:.2e}",
                    flush=True,
                )
        train_kd = running_kd / max(running_n, 1)
        train_ctc = running_ctc / max(running_n, 1)
        if val_items:
            val_kd, val_acc, val_nb_acc, val_top5, val_kd_conf = evaluate(model, val_items, device)
        else:
            val_kd, val_acc, val_nb_acc, val_top5, val_kd_conf = float("nan"), 0.0, 0.0, 0.0, float("nan")
        elapsed = time.time() - started
        line = (
            f"[epoch {epoch}] train_kd={train_kd:.4f} train_ctc={train_ctc:.4f} "
            f"val_kd={val_kd:.4f} val_kd_conf={val_kd_conf:.4f} val_frame_acc={val_acc:.4f} val_nonblank_acc={val_nb_acc:.4f} "
            f"val_nb_top5={val_top5:.4f} time={elapsed:.1f}s"
        )
        print(line, flush=True)
        with log_path.open("a", encoding="utf-8") as handle:
            handle.write(line + "\n")
        ckpt = {
            "model": model.state_dict(),
            "optimizer": optimizer.state_dict(),
            "epoch": epoch,
            "best_score": best_score,
            "args": vars(args),
        }
        torch.save(ckpt, out_dir / "last.pt")
        if args.save_epochs:
            torch.save(
                {"model": model.state_dict(), "epoch": epoch, "args": vars(args)},
                out_dir / f"epoch_{epoch:02d}.pt",
            )
        score = val_top5 * 0.5 - val_kd
        if score > best_score:
            best_score = score
            ckpt["best_score"] = best_score
            torch.save(ckpt, out_dir / "best.pt")
            print(
                f"saved best.pt (nonblank_acc={val_nb_acc:.4f} top5={val_top5:.4f} val_kd={val_kd:.4f})",
                flush=True,
            )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
