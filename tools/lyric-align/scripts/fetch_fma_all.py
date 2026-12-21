"""Download all MIT-clean FMA tracks (CC0 / Public Domain / CC BY).

Usage:
  python scripts/fetch_fma_all.py --metadata E:/lyric-align-data/fma/fma_metadata \
      --out E:/lyric-align-data/fma/audio --workers 24
"""

from __future__ import annotations

import argparse
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from lyric_align.fma import FmaRemoteZip, download_tracks, load_clean_tracks  # noqa: E402


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--metadata", required=True)
    parser.add_argument("--out", required=True)
    parser.add_argument("--workers", type=int, default=24)
    parser.add_argument("--limit", type=int, default=None)
    args = parser.parse_args()

    tracks = load_clean_tracks(args.metadata)
    ids = [t["track_id"] for t in tracks]
    if args.limit:
        ids = ids[: args.limit]
    print(f"clean tracks: {len(ids)}", flush=True)
    started = time.time()
    remote = FmaRemoteZip()
    stats = download_tracks(remote, ids, args.out, workers=args.workers)
    print(
        f"done in {time.time() - started:.1f}s: {stats}",
        flush=True,
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
