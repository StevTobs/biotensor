"""BT-04.04.13 Interactive Segmentation.

The user drags a box around an object; OpenCV GrabCut (Apache-2.0, already a host dependency, no model
download) separates the object from the background inside it. Clicks inside the result add "this is the
object" / "this is background" hints and the cut is run again. The answer is a mask in the Forge annotation
format (row-major runs, first run is background) that the editor saves like a brushed mask.

Runs only on this computer. Needs ``forge.annotation.ai_assist`` (the Feature Matrix lists Interactive
Segmentation with the AI-assisted tools: Professional / Enterprise). SAM 2 (Apache-2.0) can replace the cut
later without changing this method.
"""
from __future__ import annotations

from collections.abc import Callable
from typing import Any

from .dataset import IMAGE_NOT_FOUND
from .project_paths import inside
from .project_service import ProjectService
from .rpc import INVALID_PARAMS, RpcError, app_error
from .shapes import SHAPE_TASKS, TASK_NOT_SHAPES

AI_ASSIST_FEATURE = "forge.annotation.ai_assist"
NOTHING_FOUND = "BT-ENG-2125"
MAX_SIDE = 1024        # pictures are cut at most this size, then the mask is scaled back
MAX_HINTS = 50
ITERATIONS = 5


def _num(v: Any) -> bool:
    return isinstance(v, (int, float)) and not isinstance(v, bool) and v == v and abs(v) < 1e7


def _points(raw: Any, w: int, h: int) -> list[tuple[float, float]]:
    if raw is None:
        return []
    if not isinstance(raw, list) or len(raw) > MAX_HINTS:
        raise RpcError(INVALID_PARAMS, f"hints must be a list of at most {MAX_HINTS} points")
    out = []
    for p in raw:
        if not (isinstance(p, list) and len(p) == 2 and all(_num(v) for v in p)):
            raise RpcError(INVALID_PARAMS, "each hint must be [x, y]")
        out.append((min(max(float(p[0]), 0.0), w - 1.0), min(max(float(p[1]), 0.0), h - 1.0)))
    return out


def rle_from_array(mask: Any) -> dict[str, Any]:
    """Bool / uint8 [h, w] array -> {"size": [h, w], "counts": [bg, fg, ...]} (first run is background)."""
    import numpy as np

    flat = np.asarray(mask, dtype=np.uint8).reshape(-1)
    change = np.flatnonzero(np.diff(flat)) + 1
    edges = np.concatenate(([0], change, [flat.size]))
    counts = np.diff(edges).tolist()
    if flat.size and flat[0] == 1:
        counts = [0, *counts]
    return {"size": [int(mask.shape[0]), int(mask.shape[1])], "counts": [int(c) for c in counts]}


def cut(rgb: Any, box: tuple[float, float, float, float], include: list[tuple[float, float]],
        exclude: list[tuple[float, float]]) -> Any:
    """GrabCut inside ``box`` (x, y, w, h in pixels of ``rgb``) with optional hint points; bool mask [h, w]."""
    import cv2
    import numpy as np

    h, w = rgb.shape[:2]
    scale = min(1.0, MAX_SIDE / max(h, w))
    small = cv2.resize(rgb, (max(1, round(w * scale)), max(1, round(h * scale))), interpolation=cv2.INTER_AREA) \
        if scale < 1.0 else rgb
    sh, sw = small.shape[:2]
    x, y, bw, bh = (v * scale for v in box)
    x0, y0 = max(0, int(x)), max(0, int(y))
    x1, y1 = min(sw, round(x + bw)), min(sh, round(y + bh))
    if x1 - x0 < 2 or y1 - y0 < 2:
        raise RpcError(INVALID_PARAMS, "the box is too small")
    mask = np.zeros((sh, sw), np.uint8)
    bgd, fgd = np.zeros((1, 65), np.float64), np.zeros((1, 65), np.float64)
    img = np.ascontiguousarray(small[:, :, ::-1])  # OpenCV works in BGR
    if (x1 - x0) * (y1 - y0) >= sw * sh:
        # A box over the whole picture leaves GrabCut no background sample: shrink it by one pixel.
        x0, y0, x1, y1 = 1, 1, max(2, sw - 1), max(2, sh - 1)
    try:
        cv2.grabCut(img, mask, (x0, y0, x1 - x0, y1 - y0), bgd, fgd, ITERATIONS, cv2.GC_INIT_WITH_RECT)
        if include or exclude:
            radius = max(2, round(min(sw, sh) * 0.01))
            for px, py in include:
                cv2.circle(mask, (round(px * scale), round(py * scale)), radius, int(cv2.GC_FGD), -1)
            for px, py in exclude:
                cv2.circle(mask, (round(px * scale), round(py * scale)), radius, int(cv2.GC_BGD), -1)
            cv2.grabCut(img, mask, None, bgd, fgd, ITERATIONS, cv2.GC_INIT_WITH_MASK)
    except cv2.error as exc:
        # GrabCut needs both object and background samples; without them there is nothing to separate.
        raise app_error(NOTHING_FOUND, "no object could be separated in the box") from exc
    fg = ((mask == cv2.GC_FGD) | (mask == cv2.GC_PR_FGD)).astype(np.uint8)
    fg[:, :x0] = 0
    fg[:, x1:] = 0
    fg[:y0, :] = 0
    fg[y1:, :] = 0
    # Keep the largest piece and every piece an "include" hint touches; drop specks.
    n, labels, stats, _ = cv2.connectedComponentsWithStats(fg, connectivity=8)
    if n > 1:
        keep = {1 + int(np.argmax(stats[1:, cv2.CC_STAT_AREA]))}
        for px, py in include:
            lab = int(labels[min(sh - 1, round(py * scale)), min(sw - 1, round(px * scale))])
            if lab:
                keep.add(lab)
        fg = np.isin(labels, list(keep)).astype(np.uint8)
    if scale < 1.0:
        fg = cv2.resize(fg, (w, h), interpolation=cv2.INTER_NEAREST)
    return fg.astype(bool)


class SegmentAssistService:
    def __init__(self, projects: ProjectService) -> None:
        self.projects = projects

    def segment(self, params: dict[str, Any]) -> dict[str, Any]:
        current, _st = self.projects.require_writable(AI_ASSIST_FEATURE)
        if current.summary["task"] not in SHAPE_TASKS or current.summary["task"] == "detection":
            raise app_error(TASK_NOT_SHAPES, "interactive segmentation is for Instance Segmentation projects")
        image_id = params.get("image_id")
        if not isinstance(image_id, int) or isinstance(image_id, bool):
            raise RpcError(INVALID_PARAMS, "image_id must be an integer")
        row = current.conn.execute("SELECT path, width, height FROM image WHERE id = ? AND status = 'ok'",
                                   (image_id,)).fetchone()
        if not row:
            raise app_error(IMAGE_NOT_FOUND, "the image does not exist")
        rel, w, h = row
        box = params.get("box")
        if not (isinstance(box, list) and len(box) == 4 and all(_num(v) for v in box)) or box[2] < 2 or box[3] < 2:
            raise RpcError(INVALID_PARAMS, "box must be [x, y, width, height] of at least 2 pixels")
        include = _points(params.get("include"), w, h)
        exclude = _points(params.get("exclude"), w, h)

        import numpy as np
        from PIL import Image

        image_file = inside(current.path, rel)
        if image_file is None:
            raise app_error(IMAGE_NOT_FOUND, "the image cannot be read")
        try:
            with Image.open(image_file) as im:
                rgb = np.asarray(im.convert("RGB"))
        except OSError as exc:
            raise app_error(IMAGE_NOT_FOUND, "the image cannot be read") from exc
        if rgb.shape[0] != h or rgb.shape[1] != w:
            h, w = rgb.shape[:2]
        fg = cut(rgb, (float(box[0]), float(box[1]), float(box[2]), float(box[3])), include, exclude)
        area = int(fg.sum())
        if area == 0:
            raise app_error(NOTHING_FOUND, "no object was found in the box")
        ys, xs = np.nonzero(fg)
        tight = [int(xs.min()), int(ys.min()), int(xs.max() - xs.min() + 1), int(ys.max() - ys.min() + 1)]
        return {"mask": rle_from_array(fg), "area": area, "box": tight}

    def handlers(self) -> dict[str, Callable[[dict[str, Any]], Any]]:
        return {"annotation.segmentAssist": self.segment}


__all__ = ["NOTHING_FOUND", "SegmentAssistService", "cut", "rle_from_array"]
