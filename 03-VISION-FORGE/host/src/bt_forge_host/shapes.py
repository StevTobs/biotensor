"""Annotation shapes for Detection / Instance Segmentation (BT-04.04.02-11, 16-18).

Each image keeps its boxes, polygons and masks in `annotation` (geometry in image pixels). Masks painted with the
brush / eraser arrive as run-length encoding (row-major runs that start with background) and are stored as 1-bit
PNG files under `<project>/masks/`. Every save replaces the image's shapes and can be undone (BT-04.01.12).
"""
from __future__ import annotations

import json
import os
import sqlite3
from collections.abc import Callable
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from PIL import Image

from .dataset import CLASS_NOT_FOUND, IMAGE_NOT_FOUND, DatasetService, _ids
from .project_paths import inside
from .project_service import ProjectService
from .rpc import INVALID_PARAMS, RpcError, app_error

MAX_SHAPES = 500
MAX_POINTS = 2000
MAX_RLE_RUNS = 400_000
MIN_BOX_SIDE = 2.0
SHAPE_TASKS = ("detection", "instance-segmentation")
TASK_NOT_SHAPES = "BT-ENG-2121"


def _now() -> str:
    return datetime.now(UTC).isoformat(timespec="seconds").replace("+00:00", "Z")


def _num(v: Any) -> bool:
    return isinstance(v, (int, float)) and not isinstance(v, bool) and v == v and abs(v) < 1e7


def rle_decode(rle: Any, width: int, height: int) -> Image.Image:
    """{"size": [h, w], "counts": [bg, fg, bg, ...]} -> 1-bit image of the image's size."""
    if not isinstance(rle, dict) or rle.get("size") != [height, width]:
        raise RpcError(INVALID_PARAMS, "mask size must match the image")
    counts = rle.get("counts")
    if not isinstance(counts, list) or not counts or len(counts) > MAX_RLE_RUNS \
            or not all(isinstance(c, int) and not isinstance(c, bool) and c >= 0 for c in counts) \
            or sum(counts) != width * height:
        raise RpcError(INVALID_PARAMS, "mask runs are invalid")
    buf = bytearray(width * height)
    pos, value = 0, 0
    for c in counts:
        if value:
            buf[pos:pos + c] = b"\xff" * c
        pos += c
        value ^= 1
    return Image.frombytes("L", (width, height), bytes(buf)).convert("1")


def rle_encode(mask: Image.Image) -> dict[str, Any]:
    data = mask.convert("L").tobytes()
    counts, run, value = [], 0, 0
    for b in data:
        bit = 1 if b > 127 else 0
        if bit != value:
            counts.append(run)
            run, value = 0, bit
        run += 1
    counts.append(run)
    return {"size": [mask.height, mask.width], "counts": counts}


def box_iou(a: list[float], b: list[float]) -> float:
    ax2, ay2, bx2, by2 = a[0] + a[2], a[1] + a[3], b[0] + b[2], b[1] + b[3]
    iw = max(0.0, min(ax2, bx2) - max(a[0], b[0]))
    ih = max(0.0, min(ay2, by2) - max(a[1], b[1]))
    inter = iw * ih
    union = a[2] * a[3] + b[2] * b[3] - inter
    return inter / union if union > 0 else 0.0


def polygon_box(points: list[list[float]]) -> list[float]:
    xs, ys = [p[0] for p in points], [p[1] for p in points]
    return [min(xs), min(ys), max(xs) - min(xs), max(ys) - min(ys)]


class ShapeService:
    def __init__(self, projects: ProjectService, dataset: DatasetService) -> None:
        self.projects = projects
        self.dataset = dataset

    def _image(self, conn: sqlite3.Connection, image_id: Any) -> tuple[int, int, int]:
        if not isinstance(image_id, int) or isinstance(image_id, bool):
            raise RpcError(INVALID_PARAMS, "image_id must be an integer")
        row = conn.execute("SELECT id, width, height FROM image WHERE id = ? AND status = 'ok'", (image_id,)).fetchone()
        if not row:
            raise app_error(IMAGE_NOT_FOUND, "the image does not exist")
        return row

    def _shapes(self, folder: Path, conn: sqlite3.Connection, image_id: int) -> list[dict[str, Any]]:
        out = []
        for aid, cid, kind, geo, mask_path, origin, conf, review in conn.execute(
                "SELECT id, class_id, kind, geometry, mask_path, origin, confidence, review FROM annotation "
                "WHERE image_id = ? AND kind != 'label' ORDER BY id", (image_id,)):
            s: dict[str, Any] = {"id": aid, "class_id": cid, "kind": kind, "origin": origin, "confidence": conf,
                                 "review": review}
            if kind == "box":
                s["box"] = json.loads(geo)
            elif kind == "polygon":
                s["points"] = json.loads(geo)
            elif kind == "mask" and mask_path:
                try:
                    mask_file = inside(folder, mask_path)
                    if mask_file is None:
                        continue
                    with Image.open(mask_file) as m:
                        s["mask"] = rle_encode(m)
                except OSError:
                    continue
                if geo:
                    s["box"] = json.loads(geo)
            out.append(s)
        return out

    def get(self, params: dict[str, Any]) -> dict[str, Any]:
        current = self.projects.require_open()
        image_id, w, h = self._image(current.conn, params.get("image_id"))
        return {"image": {"id": image_id, "width": w, "height": h},
                "shapes": self._shapes(current.path, current.conn, image_id)}

    def _clean(self, raw: Any, w: int, h: int, classes: set[int]) -> list[dict[str, Any]]:
        if not isinstance(raw, list) or len(raw) > MAX_SHAPES:
            raise RpcError(INVALID_PARAMS, f"shapes must be a list of at most {MAX_SHAPES}")
        out = []
        for s in raw:
            if not isinstance(s, dict):
                raise RpcError(INVALID_PARAMS, "each shape must be an object")
            cid, kind = s.get("class_id"), s.get("kind")
            if not isinstance(cid, int) or isinstance(cid, bool) or cid not in classes:
                raise app_error(CLASS_NOT_FOUND, "the class does not exist")
            review = s.get("review", "none")
            origin = s.get("origin", "manual")
            conf = s.get("confidence")
            if review not in ("none", "accepted", "rejected") or origin not in ("manual", "model", "imported"):
                raise RpcError(INVALID_PARAMS, "review or origin is invalid")
            if conf is not None and (not _num(conf) or not 0 <= conf <= 1):
                raise RpcError(INVALID_PARAMS, "confidence must be 0-1")
            c: dict[str, Any] = {"class_id": cid, "kind": kind, "review": review, "origin": origin,
                                 "confidence": conf}
            if kind == "box":
                b = s.get("box")
                if not isinstance(b, list) or len(b) != 4 or not all(_num(v) for v in b):
                    raise RpcError(INVALID_PARAMS, "box must be [x, y, width, height]")
                x1, y1 = max(0.0, float(b[0])), max(0.0, float(b[1]))
                x2, y2 = min(float(w), float(b[0]) + float(b[2])), min(float(h), float(b[1]) + float(b[3]))
                if x2 - x1 < MIN_BOX_SIDE or y2 - y1 < MIN_BOX_SIDE:
                    raise RpcError(INVALID_PARAMS, "box is too small or outside the image")
                c["box"] = [round(x1, 2), round(y1, 2), round(x2 - x1, 2), round(y2 - y1, 2)]
            elif kind == "polygon":
                pts = s.get("points")
                if not isinstance(pts, list) or not 3 <= len(pts) <= MAX_POINTS or not all(
                        isinstance(p, list) and len(p) == 2 and all(_num(v) for v in p) for p in pts):
                    raise RpcError(INVALID_PARAMS, f"polygon needs 3 to {MAX_POINTS} points")
                c["points"] = [[round(min(max(float(x), 0.0), w), 2), round(min(max(float(y), 0.0), h), 2)]
                               for x, y in pts]
                bx = polygon_box(c["points"])
                if bx[2] < MIN_BOX_SIDE or bx[3] < MIN_BOX_SIDE:
                    raise RpcError(INVALID_PARAMS, "polygon is too small")
            elif kind == "mask":
                img = rle_decode(s.get("mask"), w, h)
                bbox = img.getbbox()
                if bbox is None:
                    continue  # erased completely: nothing to keep
                c["image"] = img
                c["box"] = [bbox[0], bbox[1], bbox[2] - bbox[0], bbox[3] - bbox[1]]
            else:
                raise RpcError(INVALID_PARAMS, "kind must be box, polygon or mask")
            out.append(c)
        return out

    def _write(self, folder: Path, conn: sqlite3.Connection, image_id: int, shapes: list[dict[str, Any]]) -> None:
        old_masks = [r[0] for r in conn.execute(
            "SELECT mask_path FROM annotation WHERE image_id = ? AND kind = 'mask' AND mask_path IS NOT NULL",
            (image_id,))]
        now = _now()
        rows = []
        for n, s in enumerate(shapes):
            mask_rel = None
            geo: Any = s.get("box") if s["kind"] in ("box", "mask") else s.get("points")
            if s["kind"] == "mask":
                mask_rel = f"masks/{image_id}-{now.replace(':', '')}-{n}.png"
                target = folder / mask_rel
                target.parent.mkdir(parents=True, exist_ok=True)
                tmp = target.with_suffix(".tmp")
                s["image"].save(tmp, "PNG", optimize=True)
                os.replace(tmp, target)
            rows.append((image_id, s["class_id"], s["kind"], json.dumps(geo) if geo is not None else None, mask_rel,
                         s["origin"], s["confidence"], s["review"], now))
        conn.execute("DELETE FROM annotation WHERE image_id = ? AND kind != 'label'", (image_id,))
        conn.executemany("INSERT INTO annotation (image_id, class_id, kind, geometry, mask_path, origin, confidence, "
                         "review, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)", rows)
        for m in old_masks:  # masks no longer referenced; undo re-creates them from the kept copy
            target = inside(folder, m)
            if target and not conn.execute("SELECT 1 FROM annotation WHERE mask_path = ?", (m,)).fetchone():
                target.unlink(missing_ok=True)

    def save(self, params: dict[str, Any]) -> dict[str, Any]:
        current, _st = self.projects.require_writable()
        if current.summary["task"] not in SHAPE_TASKS:
            raise app_error(TASK_NOT_SHAPES, "boxes and masks are for detection and segmentation projects")
        conn = current.conn
        image_id, w, h = self._image(conn, params.get("image_id"))
        classes = {r[0] for r in conn.execute("SELECT id FROM class WHERE deleted = 0")}
        shapes = self._clean(params.get("shapes"), w, h, classes)
        # Detection draws boxes and polygons (a polygon is trained as its bounding box, training.py / engine
        # train/detection.py); masks are for segmentation only.
        if current.summary["task"] == "detection" and any(s["kind"] not in ("box", "polygon") for s in shapes):
            raise RpcError(INVALID_PARAMS, "detection projects use boxes and polygons only")
        before = self._as_input(self._shapes(current.path, conn, image_id))
        after_input = [self._strip(s) for s in shapes]
        folder = current.path
        with conn:
            self._write(folder, conn, image_id, shapes)
        n = len(shapes)

        def put(raw: list[dict[str, Any]]) -> Callable[[sqlite3.Connection], None]:
            def apply(c: sqlite3.Connection) -> None:
                self._write(folder, c, image_id, self._clean(raw, w, h, classes))
            return apply

        self.dataset._record(folder, f"แก้ Annotation รูป #{image_id}", put(before), put(after_input))
        return {"saved": n, "shapes": self._shapes(folder, conn, image_id)}

    @staticmethod
    def _strip(s: dict[str, Any]) -> dict[str, Any]:
        out = {k: v for k, v in s.items() if k != "image"}
        if s["kind"] == "mask":
            out["mask"] = rle_encode(s["image"])
            out.pop("box", None)
        return out

    @staticmethod
    def _as_input(shapes: list[dict[str, Any]]) -> list[dict[str, Any]]:
        out = []
        for s in shapes:
            d = {k: s[k] for k in ("class_id", "kind", "origin", "confidence", "review")}
            for k in ("box", "points", "mask"):
                if k in s and not (s["kind"] == "mask" and k == "box"):
                    d[k] = s[k]
            out.append(d)
        return out

    def review(self, params: dict[str, Any]) -> dict[str, Any]:
        """BT-04.04.16: accept / reject shapes or labels made by a model or imported."""
        current, _st = self.projects.require_writable()
        ids = _ids(params.get("annotation_ids"))
        value = params.get("review")
        if value not in ("none", "accepted", "rejected"):
            raise RpcError(INVALID_PARAMS, "review must be none, accepted or rejected")
        ph = ",".join("?" * len(ids))
        with current.conn:
            prior = current.conn.execute(f"SELECT id, review FROM annotation WHERE id IN ({ph})", ids).fetchall()  # noqa: S608
            current.conn.executemany("UPDATE annotation SET review = ?, updated_at = ? WHERE id = ?",
                                     [(value, _now(), i) for i, _r in prior])

        def put(rows: list[tuple[int, str]]) -> Callable[[sqlite3.Connection], None]:
            return lambda c: c.executemany("UPDATE annotation SET review = ? WHERE id = ?", [(r, i) for i, r in rows])

        if prior:
            self.dataset._record(current.path, f"ตรวจ Annotation {len(prior)} รายการ", put(prior),
                                 put([(i, value) for i, _r in prior]))
        return {"updated": len(prior)}

    def pending(self, params: dict[str, Any]) -> dict[str, Any]:
        """Model-made or imported annotations still waiting for review, newest first."""
        conn = self.projects.require_open().conn
        limit = params.get("limit", 200)
        if not isinstance(limit, int) or isinstance(limit, bool) or not 1 <= limit <= 1000:
            raise RpcError(INVALID_PARAMS, "limit must be 1-1000")
        rows = conn.execute(
            "SELECT a.id, a.image_id, a.class_id, a.kind, a.confidence, a.origin FROM annotation a "
            "JOIN image i ON i.id = a.image_id WHERE i.status = 'ok' AND a.origin != 'manual' AND a.review = 'none' "
            "ORDER BY a.confidence IS NULL, a.confidence ASC, a.id LIMIT ?", (limit,)).fetchall()
        total = conn.execute("SELECT COUNT(*) FROM annotation a JOIN image i ON i.id = a.image_id "
                             "WHERE i.status = 'ok' AND a.origin != 'manual' AND a.review = 'none'").fetchone()[0]
        return {"total": total, "items": [{"id": r[0], "image_id": r[1], "class_id": r[2], "kind": r[3],
                                           "confidence": r[4], "origin": r[5]} for r in rows]}

    def quality(self, _params: dict[str, Any]) -> dict[str, Any]:
        """BT-04.04.17: problems in the annotations that hurt training."""
        current = self.projects.require_open()
        conn = current.conn
        task = current.summary["task"]
        issues: list[dict[str, Any]] = []
        sizes = {r[0]: (r[1], r[2]) for r in conn.execute("SELECT id, width, height FROM image WHERE status = 'ok'")}
        if task == "classification":
            unlabeled = conn.execute(
                "SELECT COUNT(*) FROM image i WHERE i.status = 'ok' AND NOT EXISTS (SELECT 1 FROM annotation a "
                "WHERE a.image_id = i.id AND a.kind = 'label')").fetchone()[0]
            if unlabeled:
                issues.append({"code": "unlabeled", "count": unlabeled})
        else:
            per_image: dict[int, list[tuple[int, int, list[float]]]] = {}
            for aid, image_id, cid, kind, geo in conn.execute(
                    "SELECT a.id, a.image_id, a.class_id, a.kind, a.geometry FROM annotation a JOIN image i "
                    "ON i.id = a.image_id WHERE i.status = 'ok' AND a.kind != 'label' AND a.review != 'rejected'"):
                g = json.loads(geo) if geo else None
                box = polygon_box(g) if kind == "polygon" and g else g
                if not box:
                    continue
                w, h = sizes.get(image_id, (0, 0))
                if box[2] < 4 or box[3] < 4:
                    issues.append({"code": "tiny", "annotation_id": aid, "image_id": image_id})
                if box[0] + box[2] > w + 0.5 or box[1] + box[3] > h + 0.5:
                    issues.append({"code": "outside", "annotation_id": aid, "image_id": image_id})
                for oid, ocid, ob in per_image.get(image_id, []):
                    if ocid == cid and box_iou(box, ob) > 0.9:
                        issues.append({"code": "duplicate", "annotation_id": aid, "other_id": oid,
                                       "image_id": image_id})
                per_image.setdefault(image_id, []).append((aid, cid, box))
            empty = [i for i in sizes if i not in per_image]
            if empty:
                issues.append({"code": "no_shapes", "count": len(empty), "image_ids": empty[:200]})
        counts: dict[str, int] = {}
        for it in issues:
            counts[it["code"]] = counts.get(it["code"], 0) + it.get("count", 1)
        return {"counts": counts, "issues": issues[:500]}

    def handlers(self) -> dict[str, Callable[[dict[str, Any]], Any]]:
        return {"annotation.shapes": self.get, "annotation.saveShapes": self.save, "annotation.review": self.review,
                "annotation.pending": self.pending, "annotation.quality": self.quality}
