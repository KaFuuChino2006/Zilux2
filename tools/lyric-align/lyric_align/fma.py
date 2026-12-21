"""Free Music Archive (FMA) helpers for MIT-clean lyric alignment training.

Only tracks whose per-track licence is CC0 / Public Domain / CC Attribution
(no NC, ND or SA variants) are selected.  Audio is fetched on demand from the
official fma_large.zip with HTTP Range requests, so the 100 GB archive is never
downloaded in full.
"""

from __future__ import annotations

import bz2
import csv
import io
import os
import threading
import time
import urllib.request
import zipfile
import zlib
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

FMA_METADATA_URL = "https://os.unil.cloud.switch.ch/fma/fma_metadata.zip"
FMA_LARGE_URL = "https://os.unil.cloud.switch.ch/fma/fma_large.zip"

_BAD_LICENSE_BITS = (
    "noncommercial",
    "non-commercial",
    "noderiv",
    "no derivative",
    "sharealike",
    "share alike",
)


def is_clean_license(text: str) -> bool:
    """True for CC0, Public Domain and CC-BY (Attribution) licences only."""
    value = (text or "").strip().lower()
    if not value:
        return False
    if any(bit in value for bit in _BAD_LICENSE_BITS):
        return False
    return (
        value.startswith("attribution")
        or value == "creative commons attribution"
        or value.startswith("cc0")
        or value.startswith("public domain")
    )


def load_clean_tracks(metadata_dir: str | os.PathLike[str]) -> list[dict]:
    """Read FMA tracks.csv (multi-row header) and return clean-licence tracks."""
    path = Path(metadata_dir) / "tracks.csv"
    with path.open(newline="", encoding="utf-8") as handle:
        rows = csv.reader(handle)
        header_a = next(rows)
        header_b = next(rows)
        index_name = next(rows)[0]
        keys = []
        for a, b in zip(header_a, header_b):
            if a == "track" and b == "license":
                keys.append("license")
            elif a == "set" and b == "subset":
                keys.append("subset")
            elif a == "track" and b == "title":
                keys.append("title")
            elif a == "artist" and b == "name":
                keys.append("artist")
            elif a == "track" and b == "duration":
                keys.append("duration")
            else:
                keys.append("_")
        out: list[dict] = []
        for row in rows:
            if len(row) < len(keys):
                row = row + [""] * (len(keys) - len(row))
            record = {k: row[i] for i, k in enumerate(keys) if k != "_"}
            if not is_clean_license(record.get("license", "")):
                continue
            try:
                track_id = int(row[0])
            except ValueError:
                continue
            record["track_id"] = track_id
            if index_name and index_name != "track_id":
                record["track_id"] = track_id
            out.append(record)
    return out


class HttpRangeFile(io.RawIOBase):
    """Minimal seekable read-only file over HTTP Range requests."""

    def __init__(self, url: str, timeout: float = 60.0) -> None:
        super().__init__()
        self.url = url
        self.timeout = timeout
        self._pos = 0
        self._lock = threading.Lock()
        request = urllib.request.Request(url, method="HEAD")
        with urllib.request.urlopen(request, timeout=timeout) as response:
            length = response.headers.get("Content-Length")
            accept = (response.headers.get("Accept-Ranges") or "").lower()
            if length is None:
                raise RuntimeError(f"HEAD {url} did not return Content-Length")
            if accept and "bytes" not in accept:
                raise RuntimeError(f"{url} does not advertise byte ranges")
            self._size = int(length)

    def readable(self) -> bool:
        return True

    def seekable(self) -> bool:
        return True

    def tell(self) -> int:
        return self._pos

    def seek(self, offset: int, whence: int = io.SEEK_SET) -> int:
        if whence == io.SEEK_SET:
            pos = offset
        elif whence == io.SEEK_CUR:
            pos = self._pos + offset
        elif whence == io.SEEK_END:
            pos = self._size + offset
        else:
            raise ValueError("invalid whence")
        if pos < 0:
            raise ValueError("negative seek position")
        self._pos = pos
        return self._pos

    def read(self, size: int = -1) -> bytes:
        if size is None or size < 0:
            size = self._size - self._pos
        if size <= 0 or self._pos >= self._size:
            return b""
        end = min(self._pos + size, self._size) - 1
        start = self._pos
        request = urllib.request.Request(
            self.url, headers={"Range": f"bytes={start}-{end}"}
        )
        with self._lock:
            with urllib.request.urlopen(request, timeout=self.timeout) as response:
                data = response.read()
        if len(data) != end - start + 1:
            raise IOError(
                f"short range read {start}-{end}: got {len(data)} bytes"
            )
        self._pos += len(data)
        return data

    def readinto(self, buffer) -> int:
        data = self.read(len(buffer))
        buffer[: len(data)] = data
        return len(data)


def zip_entry_name(track_id: int) -> str:
    return f"fma_large/{track_id // 1000:03d}/{track_id:06d}.mp3"


class FmaRemoteZip:
    """Random-access reader for fma_large.zip backed by Range requests."""

    def __init__(self, url: str = FMA_LARGE_URL) -> None:
        self.url = url
        self._file = HttpRangeFile(url)
        self._zip = zipfile.ZipFile(self._file, "r")
        self._infos = {info.filename: info for info in self._zip.infolist()}

    def has_track(self, track_id: int) -> bool:
        return zip_entry_name(track_id) in self._infos

    def read_track(self, track_id: int, retries: int = 3) -> bytes:
        name = zip_entry_name(track_id)
        info = self._infos.get(name)
        if info is None:
            raise KeyError(f"track {track_id} not in archive ({name})")
        last_error: Exception | None = None
        for attempt in range(retries):
            try:
                return self._fetch_entry(info)
            except Exception as error:  # noqa: BLE001 - retry transient network errors
                last_error = error
                time.sleep(1.0 + attempt)
        raise RuntimeError(f"failed to fetch track {track_id}: {last_error}")

    def _fetch_entry(self, info) -> bytes:
        # Read the compressed payload directly and inflate it; avoids touching
        # the shared file pointer from worker threads.
        if info.compress_type == zipfile.ZIP_STORED:
            start = info.header_offset
            # local file header: 30 bytes + name + extra
            raw = _range_read(self.url, start, start + 29)
            name_len = int.from_bytes(raw[26:28], "little")
            extra_len = int.from_bytes(raw[28:30], "little")
            data_start = start + 30 + name_len + extra_len
            return _range_read(
                self.url, data_start, data_start + info.compress_size - 1
            )
        if info.compress_type == zipfile.ZIP_DEFLATED:
            decompress = lambda payload: zlib.decompress(payload, -15)
        elif info.compress_type == zipfile.ZIP_BZIP2:
            decompress = bz2.decompress
        else:
            raise RuntimeError(f"unsupported compression {info.compress_type}")
        start = info.header_offset
        raw = _range_read(self.url, start, start + 29)
        name_len = int.from_bytes(raw[26:28], "little")
        extra_len = int.from_bytes(raw[28:30], "little")
        data_start = start + 30 + name_len + extra_len
        compressed = _range_read(
            self.url, data_start, data_start + info.compress_size - 1
        )
        return decompress(compressed)


def _range_read(url: str, start: int, end: int, timeout: float = 60.0) -> bytes:
    request = urllib.request.Request(
        url, headers={"Range": f"bytes={start}-{end}"}
    )
    with urllib.request.urlopen(request, timeout=timeout) as response:
        data = response.read()
    if len(data) != end - start + 1:
        raise IOError(f"short range read {start}-{end}: got {len(data)}")
    return data


def download_tracks(
    zip_reader: FmaRemoteZip,
    track_ids: list[int],
    out_dir: str | os.PathLike[str],
    workers: int = 8,
    skip_existing: bool = True,
) -> dict[str, int]:
    """Fetch the given tracks to out_dir/<id>.mp3 using worker threads."""
    out = Path(out_dir)
    out.mkdir(parents=True, exist_ok=True)
    stats = {"ok": 0, "failed": 0, "skipped": 0}

    def work(track_id: int) -> None:
        target = out / f"{track_id:06d}.mp3"
        if skip_existing and target.is_file() and target.stat().st_size > 1024:
            stats["skipped"] += 1
            return
        try:
            data = zip_reader.read_track(track_id)
            tmp = target.with_suffix(".part")
            tmp.write_bytes(data)
            tmp.replace(target)
            stats["ok"] += 1
        except Exception as error:  # noqa: BLE001
            stats["failed"] += 1
            print(f"[fma] track {track_id} failed: {error}")

    with ThreadPoolExecutor(max_workers=workers) as pool:
        list(pool.map(work, track_ids))
    return stats


if __name__ == "__main__":
    import argparse

    parser = argparse.ArgumentParser(description="Download clean FMA tracks")
    parser.add_argument("--metadata", required=True, help="fma_metadata directory")
    parser.add_argument("--out", required=True)
    parser.add_argument("--limit", type=int, default=10)
    parser.add_argument("--workers", type=int, default=8)
    args = parser.parse_args()
    clean = load_clean_tracks(args.metadata)
    print(f"clean tracks: {len(clean)}")
    ids = [t["track_id"] for t in clean[: args.limit]]
    remote = FmaRemoteZip()
    print(download_tracks(remote, ids, args.out, workers=args.workers))
