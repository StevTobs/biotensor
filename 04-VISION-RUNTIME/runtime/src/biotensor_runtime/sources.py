"""Where pictures come from and where results go (RUNTIME_ARCHITECTURE §3 / §4).

Sources: one picture, a folder of pictures, a video file, a USB camera (index) or an RTSP/HTTP stream.
Cameras and streams reconnect with backoff 1, 2, 4 … 30 s; a video file simply ends.
Outputs: JSON Lines or CSV, written to a local file only, plus optional pictures with boxes drawn.
"""

from __future__ import annotations

import csv
import io
import json
import time
from collections.abc import Callable, Iterator
from dataclasses import dataclass
from pathlib import Path
from typing import Any, TextIO

import numpy as np
from PIL import Image, ImageDraw

from biotensor_runtime.errors import RuntimeErrorCode, RuntimeFailure
from biotensor_runtime.pipeline import open_picture

PICTURE_EXT = {".jpg", ".jpeg", ".png", ".bmp", ".tif", ".tiff", ".webp"}
VIDEO_EXT = {".mp4", ".avi", ".mov", ".mkv", ".m4v", ".wmv"}
BACKOFF = (1, 2, 4, 8, 16, 30)
OPEN_TIMEOUT_MS = 10_000  # RTSP/HTTP: give up connecting after 10 s, then back off and retry
READ_TIMEOUT_MS = 5_000  # RTSP/HTTP: no frame for 5 s = signal lost (measured: FFmpeg default is 30 s)


def stream_timeouts(cv2: Any) -> list[int]:
    return [cv2.CAP_PROP_OPEN_TIMEOUT_MSEC, OPEN_TIMEOUT_MS, cv2.CAP_PROP_READ_TIMEOUT_MSEC, READ_TIMEOUT_MS]


@dataclass
class Frame:
    name: str
    image: Image.Image
    index: int


def _cv2() -> Any:
    try:
        import cv2
    except ImportError:
        raise RuntimeFailure(
            RuntimeErrorCode.SOURCE_UNAVAILABLE, "Video and cameras need opencv-python (pip install opencv-python)."
        ) from None
    return cv2


def _video(
    cap_factory: Callable[[], Any],
    label: str,
    *,
    live: bool,
    every: int,
    max_frames: int | None,
    sleep: Callable[[float], None],
    stop: Callable[[], bool],
) -> Iterator[Frame]:
    cv2 = _cv2()
    n = out = attempt = 0
    while not stop():
        cap = cap_factory()
        if not cap.isOpened():
            cap.release()
            if not live or attempt >= len(BACKOFF) * 100:
                raise RuntimeFailure(RuntimeErrorCode.SOURCE_UNAVAILABLE, f"'{label}' could not be opened.")
            sleep(BACKOFF[min(attempt, len(BACKOFF) - 1)])
            attempt += 1
            continue
        attempt = 0
        while not stop():
            ok, bgr = cap.read()
            if not ok:
                break
            n += 1
            if (n - 1) % every:
                continue
            yield Frame(f"{label}#{n}", Image.fromarray(cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB)), out)
            out += 1
            if max_frames is not None and out >= max_frames:
                cap.release()
                return
        cap.release()
        if not live:
            return
        sleep(BACKOFF[0])  # stream dropped: reconnect


def frames(
    source: str,
    *,
    every: int = 1,
    max_frames: int | None = None,
    sleep: Callable[[float], None] = time.sleep,
    stop: Callable[[], bool] = lambda: False,
) -> Iterator[Frame]:
    """Pictures from ``source``: a picture or folder path, a video path, a camera index ("0") or rtsp:// / http(s):// URL."""
    every = max(1, every)
    if source.isdigit() or source.startswith(("rtsp://", "rtsps://", "http://", "https://")):
        cv2 = _cv2()
        target: int | str = int(source) if source.isdigit() else source
        label = f"camera{source}" if source.isdigit() else "stream"  # never echo a URL: it may hold a password

        def open_cap() -> Any:
            if isinstance(target, int):
                return cv2.VideoCapture(target)
            # A camera that goes silent (cable pulled, no TCP reset) would block read() for FFmpeg's 30 s default.
            return cv2.VideoCapture(target, cv2.CAP_FFMPEG, stream_timeouts(cv2))

        yield from _video(open_cap, label, live=True, every=every, max_frames=max_frames, sleep=sleep, stop=stop)
        return
    path = Path(source)
    if path.is_dir():
        pics = sorted(p for p in path.iterdir() if p.suffix.lower() in PICTURE_EXT and p.is_file())
        if not pics:
            raise RuntimeFailure(RuntimeErrorCode.SOURCE_UNAVAILABLE, f"Folder '{path.name}' has no pictures.")
        for i, p in enumerate(pics[:max_frames] if max_frames else pics):
            if stop():
                return
            try:
                yield Frame(p.name, open_picture(p).convert("RGB"), i)
            except RuntimeFailure:
                yield Frame(p.name, None, i)  # type: ignore[arg-type]  # reported as unreadable, run continues
        return
    if not path.is_file():
        raise RuntimeFailure(RuntimeErrorCode.SOURCE_UNAVAILABLE, f"'{path.name}' was not found.")
    if path.suffix.lower() in VIDEO_EXT:
        cv2 = _cv2()
        yield from _video(
            lambda: cv2.VideoCapture(str(path)), path.name, live=False, every=every, max_frames=max_frames, sleep=sleep, stop=stop
        )
        return
    yield Frame(path.name, open_picture(path).convert("RGB"), 0)


# ---------------------------------------------------------------- outputs

CSV_FIELDS = ["image", "class_id", "class_name", "score", "x", "y", "w", "h", "mask_area"]


class ResultWriter:
    """JSON Lines (one line per picture) or CSV (one row per result) to a stream."""

    def __init__(self, stream: TextIO, fmt: str = "jsonl") -> None:
        if fmt not in ("jsonl", "csv"):
            raise RuntimeFailure(RuntimeErrorCode.INVALID_REQUEST, "Output format must be jsonl or csv.")
        self.stream, self.fmt = stream, fmt
        self.csv = csv.DictWriter(stream, CSV_FIELDS, extrasaction="ignore") if fmt == "csv" else None
        if self.csv:
            self.csv.writeheader()

    def write(self, name: str, result: dict[str, Any]) -> None:
        if self.csv is None:
            slim = {**result, "results": [{k: v for k, v in r.items() if k != "mask_rle"} for r in result["results"]]}
            self.stream.write(json.dumps({"image_name": name, **slim}, ensure_ascii=False) + "\n")
        else:
            for r in result["results"]:
                box = r.get("box") or [None] * 4
                self.csv.writerow(
                    {
                        "image": name,
                        "class_id": r["class_id"],
                        "class_name": r["class_name"],
                        "score": r["score"],
                        "x": box[0],
                        "y": box[1],
                        "w": box[2],
                        "h": box[3],
                        "mask_area": r.get("mask_area"),
                    }
                )
        self.stream.flush()

    def error(self, name: str, code: str, message: str) -> None:
        if self.csv is None:
            self.stream.write(json.dumps({"image_name": name, "error": {"code": code, "message": message}}) + "\n")
            self.stream.flush()


PALETTE = ["#e6194b", "#3cb44b", "#4363d8", "#f58231", "#911eb4", "#46f0f0", "#f032e6", "#bcf60c"]


def _rle_decode(rle: dict[str, Any]) -> np.ndarray:
    h, w = rle["size"]
    flat = np.zeros(h * w, dtype=np.uint8)
    pos, val = 0, 0
    for c in rle["counts"]:
        flat[pos : pos + c] = val
        pos, val = pos + c, 1 - val
    return flat.reshape(h, w)


def annotate(im: Image.Image, result: dict[str, Any], colors: dict[int, str] | None = None) -> Image.Image:
    """The picture with masks, boxes and labels drawn (or the top class for classification)."""
    out = im.convert("RGB").copy()
    draw = ImageDraw.Draw(out, "RGBA")
    for r in result["results"]:
        color = (colors or {}).get(r["class_id"], PALETTE[r["class_id"] % len(PALETTE)])
        rgb = tuple(int(color[i : i + 2], 16) for i in (1, 3, 5))
        if "mask_rle" in r:
            mask = Image.fromarray(_rle_decode(r["mask_rle"]) * 110)
            out.paste(Image.new("RGB", out.size, rgb), (0, 0), mask)
            draw = ImageDraw.Draw(out, "RGBA")
        if "box" in r:
            x, y, w, h = r["box"]
            draw.rectangle([x, y, x + w, y + h], outline=rgb + (255,), width=max(2, out.width // 300))
            draw.text((x + 3, y + 2), f"{r['class_name']} {r['score']:.2f}", fill=rgb + (255,))
    if result["results"] and "box" not in result["results"][0]:
        top = result["results"][0]
        draw.rectangle([0, 0, out.width, 18], fill=(0, 0, 0, 160))
        draw.text((4, 3), f"{top['class_name']} {top['score']:.2f}", fill=(255, 255, 255, 255))
    return out


def jpeg_bytes(im: Image.Image) -> bytes:
    buf = io.BytesIO()
    im.save(buf, "JPEG", quality=90)
    return buf.getvalue()
