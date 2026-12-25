"""Dataset tools (BT-04.03.03-08, 13-14, 16-20): video frames, existing annotations, quality, balance, leakage,
versions and export. Everything runs locally on the open Project; nothing is uploaded.

Quality and near-duplicate fingerprints are kept in `<project>/analysis/quality.json` (no schema change);
the 0-1 quality score also goes to `image.quality`.
"""
from __future__ import annotations

import csv
import hashlib
import json
import os
import re
import shutil
import sqlite3
import xml.etree.ElementTree as ET
from collections.abc import Callable, Iterable
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from PIL import Image, ImageFilter, ImageOps, ImageStat

from .dataset import (
    CLASS_MAX,
    IMAGE_EXTENSIONS,
    IMPORT_RUNNING,
    NOTHING_TO_IMPORT,
    PALETTE,
    DatasetService,
    class_name,
)
from .jobs import Job, JobFailed, Jobs
from .project_paths import inside
from .project_service import ProjectService
from .rpc import INVALID_PARAMS, RpcError, app_error, log
from .shapes import box_iou, polygon_box, rle_encode

# B-08: licence features (catalog entitlements.v1.json; FEATURE_MATRIX "Image Quality Assessment, Class Imbalance
# Analysis" and "Dataset Versioning" are Professional / Enterprise / Education, not Lite)
QUALITY_FEATURE = "forge.dataset.quality_analysis"
VERSIONING_FEATURE = "forge.dataset.versioning"
VIDEO_EXTENSIONS = {".mp4", ".avi", ".mov", ".mkv", ".wmv", ".m4v", ".webm"}
MAX_VIDEO_FRAMES = 5000
NEAR_DUPLICATE_BITS = 6          # dHash Hamming distance that counts as "the same scene"
SMALL_SIDE = 96
VERSION_NAME_MAX = 80
RATIOS = {"train": 0.7, "val": 0.15, "test": 0.15}
VERSION_NOT_FOUND = "BT-ENG-2111"
VERSION_EXISTS = "BT-ENG-2112"
EXPORT_FAILED = "BT-ENG-2113"
ANNOTATION_FORMAT = "BT-ENG-2114"  # the annotation files could not be read in the chosen format
VIDEO_UNREADABLE = "BT-ENG-2115"
DATASET_NOT_READY = "BT-ENG-2202"  # same code as training.py: nothing labelled / drawn yet
SHAPE_TASKS = ("detection", "instance-segmentation")
TINY_SIDE = 4  # px, as annotation.quality (shapes.py)
_VERSION_NAME = re.compile(r"^[\w .()\-฀-๿]{1,80}$")


def _now() -> str:
    return datetime.now(UTC).isoformat(timespec="seconds").replace("+00:00", "Z")


def _abs_path(raw: Any, *, must_exist: bool = True) -> Path:
    if not isinstance(raw, str) or not raw or len(raw) > 1024 or "\x00" in raw or not Path(raw).is_absolute():
        raise RpcError(INVALID_PARAMS, "path must be absolute")
    p = Path(raw)
    if must_exist and not p.exists():
        raise RpcError(INVALID_PARAMS, "path does not exist")
    return p


def _connect(folder: Path) -> sqlite3.Connection:
    conn = sqlite3.connect(folder / "project.db")
    conn.execute("PRAGMA foreign_keys = ON")
    conn.execute("PRAGMA busy_timeout = 5000")
    return conn


# ---------------------------------------------------------------------- pure helpers


def write_jpeg(path: Path, frame: Any, quality: int) -> bool:
    """Save an OpenCV (BGR) frame as JPEG at ``path``.

    cv2.imwrite opens files with the Windows ANSI code page, so it fails for folder names the code page cannot
    spell (a Thai Project name on English Windows). Encoding in memory and writing with Python works for any path.
    """
    import cv2

    ok, buf = cv2.imencode(".jpg", frame, [cv2.IMWRITE_JPEG_QUALITY, quality])
    if not ok:
        return False
    try:
        path.write_bytes(buf.tobytes())
    except OSError:
        return False
    return True


def dhash(img: Image.Image) -> str:
    """64-bit difference hash: similar pictures (re-encoded, resized, the next video frame) give close hashes."""
    g = ImageOps.grayscale(img).resize((9, 8), Image.Resampling.BILINEAR)
    px = g.tobytes()  # mode "L": one byte per pixel, row by row (getdata() is deprecated in Pillow 12)
    bits = 0
    for row in range(8):
        for col in range(8):
            bits = (bits << 1) | (1 if px[row * 9 + col] > px[row * 9 + col + 1] else 0)
    return f"{bits:016x}"


def hamming(a: str, b: str) -> int:
    return (int(a, 16) ^ int(b, 16)).bit_count()


def assess(img: Image.Image, width: int, height: int) -> dict[str, Any]:
    """BT-04.03.13: brightness, contrast and sharpness (Laplacian variance) on a 256 px greyscale copy."""
    g = ImageOps.grayscale(img)
    g.thumbnail((256, 256))
    stat = ImageStat.Stat(g)
    brightness = stat.mean[0] / 255
    contrast = stat.stddev[0] / 255
    lap = g.filter(ImageFilter.Kernel((3, 3), [0, 1, 0, 1, -4, 1, 0, 1, 0], scale=1, offset=128))
    if lap.width > 4 and lap.height > 4:  # PIL leaves the 1 px border unfiltered
        lap = lap.crop((1, 1, lap.width - 1, lap.height - 1))
    sharpness = ImageStat.Stat(lap).var[0]
    issues = []
    if sharpness < 60:
        issues.append("blurry")
    if brightness < 0.15:
        issues.append("dark")
    elif brightness > 0.9:
        issues.append("bright")
    if contrast < 0.06:
        issues.append("low_contrast")
    if min(width, height) < SMALL_SIDE:
        issues.append("small")
    score = 1.0
    score *= min(1.0, sharpness / 200)
    score *= 1.0 if 0.15 <= brightness <= 0.9 else 0.5
    score *= min(1.0, contrast / 0.12)
    score *= 1.0 if min(width, height) >= SMALL_SIDE else 0.5
    return {"brightness": round(brightness, 3), "contrast": round(contrast, 3), "sharpness": round(sharpness, 1),
            "score": round(score, 3), "issues": issues, "dhash": dhash(img)}


def near_duplicate_groups(hashes: dict[int, str], bits: int = NEAR_DUPLICATE_BITS) -> list[list[int]]:
    """Clusters of images whose dHashes are within `bits` (union-find; O(n^2) on up to a few 10 000s)."""
    ids = sorted(hashes)
    parent = {i: i for i in ids}

    def find(x: int) -> int:
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    values = [(i, int(hashes[i], 16)) for i in ids]
    for n, (a, ha) in enumerate(values):
        for b, hb in values[n + 1:]:
            if (ha ^ hb).bit_count() <= bits:
                ra, rb = find(a), find(b)
                if ra != rb:
                    parent[max(ra, rb)] = min(ra, rb)
    groups: dict[int, list[int]] = {}
    for i in ids:
        groups.setdefault(find(i), []).append(i)
    return [g for g in groups.values() if len(g) > 1]


def group_split(labels: dict[int, int], groups: Iterable[Iterable[int]], seed: int,
                ratios: dict[str, float] = RATIOS) -> dict[int, str]:
    """BT-04.03.16-17: split by group (video / session / near-duplicate cluster) so that no group spans two splits.
    Groups are stratified by their majority class; each class keeps at least one group in train when it can."""
    import random

    member: dict[int, int] = {}
    group_list: list[list[int]] = []
    for g in groups:
        ids = [i for i in g if i in labels and i not in member]
        if ids:
            for i in ids:
                member[i] = len(group_list)
            group_list.append(ids)
    for i in sorted(labels):
        if i not in member:
            member[i] = len(group_list)
            group_list.append([i])
    by_class: dict[int, list[int]] = {}
    for gi, ids in enumerate(group_list):
        counts: dict[int, int] = {}
        for i in ids:
            counts[labels[i]] = counts.get(labels[i], 0) + 1
        majority = max(sorted(counts), key=lambda c: counts[c])
        by_class.setdefault(majority, []).append(gi)
    rnd = random.Random(seed)  # noqa: S311 (reproducible split, not security)
    out: dict[int, str] = {}
    for cls in sorted(by_class):
        gs = sorted(by_class[cls])
        rnd.shuffle(gs)
        total = sum(len(group_list[g]) for g in gs)
        target_val, target_test = total * ratios["val"], total * ratios["test"]
        val = test = 0
        for n, g in enumerate(gs):
            size = len(group_list[g])
            remaining = len(gs) - n
            if n > 0 and test < target_test and remaining > 1:
                split, test = "test", test + size
            elif n > 0 and val < target_val and remaining > 1:
                split, val = "val", val + size
            else:
                split = "train"
            for i in group_list[g]:
                out[i] = split
    return out


def leakage_pairs(split: dict[int, str], groups: Iterable[Iterable[int]]) -> int:
    """How many near-duplicate groups have members in more than one split."""
    return sum(1 for g in groups if len({split[i] for i in g if i in split}) > 1)


# ---------------------------------------------------------------------- annotation readers (BT-04.03.05-08)


def read_yolo(folder: Path, names: list[str]) -> dict[str, list[dict[str, Any]]]:
    """YOLO: `labels/<stem>.txt` (or next to the picture) with `cls cx cy w h` normalised; `cls x1 y1 x2 y2 ...`
    is a polygon (YOLO segmentation). Returns {image stem: [{"class", "box"|"polygon" (normalised)}]}."""
    out: dict[str, list[dict[str, Any]]] = {}
    for txt in folder.rglob("*.txt"):
        if txt.name in ("classes.txt", "README.txt"):
            continue
        anns = []
        for line in txt.read_text(encoding="utf-8", errors="replace").splitlines():
            parts = line.split()
            if not parts:
                continue
            try:
                cls = int(parts[0])
                nums = [float(v) for v in parts[1:]]
            except ValueError as exc:
                raise ValueError(f"{txt.name}: not a YOLO line") from exc
            if cls < 0 or any(not 0 <= v <= 1.0001 for v in nums):
                raise ValueError(f"{txt.name}: values must be 0-1")
            name = names[cls] if cls < len(names) else str(cls)
            if len(nums) == 4:
                cx, cy, w, h = nums
                anns.append({"class": name, "box": [cx - w / 2, cy - h / 2, w, h]})
            elif len(nums) >= 6 and len(nums) % 2 == 0:
                anns.append({"class": name, "polygon": [nums[i:i + 2] for i in range(0, len(nums), 2)]})
            else:
                raise ValueError(f"{txt.name}: wrong number of values")
        out[txt.stem] = anns
    return out


def read_coco(file: Path) -> dict[str, list[dict[str, Any]]]:
    """COCO instances JSON: boxes [x, y, w, h] in pixels, polygons as flat lists. Returns pixel geometry keyed by
    file stem; the caller converts using the stored image size."""
    data = json.loads(file.read_text(encoding="utf-8"))
    cats = {c["id"]: str(c["name"]) for c in data.get("categories", [])}
    images = {i["id"]: (Path(str(i["file_name"])).stem, i.get("width"), i.get("height"))
              for i in data.get("images", [])}
    out: dict[str, list[dict[str, Any]]] = {stem: [] for stem, _w, _h in images.values()}
    for a in data.get("annotations", []):
        stem, w, h = images.get(a.get("image_id"), (None, None, None))
        if stem is None or not w or not h or a.get("category_id") not in cats:
            continue
        ann: dict[str, Any] = {"class": cats[a["category_id"]]}
        seg = a.get("segmentation")
        if isinstance(seg, list) and seg and isinstance(seg[0], list) and len(seg[0]) >= 6:
            ann["polygon"] = [[seg[0][i] / w, seg[0][i + 1] / h] for i in range(0, len(seg[0]) - 1, 2)]
        elif isinstance(a.get("bbox"), list) and len(a["bbox"]) == 4:
            x, y, bw, bh = (float(v) for v in a["bbox"])
            ann["box"] = [x / w, y / h, bw / w, bh / h]
        else:
            continue
        out[stem].append(ann)
    return out


def read_voc(folder: Path) -> dict[str, list[dict[str, Any]]]:
    """Pascal VOC: one XML per picture with <size> and <object><name><bndbox>."""
    out: dict[str, list[dict[str, Any]]] = {}
    for xml in folder.rglob("*.xml"):
        root = ET.parse(xml).getroot()  # noqa: S314 (user-picked local file)
        size = root.find("size")
        if root.tag != "annotation" or size is None:
            continue
        w = float(size.findtext("width") or 0)
        h = float(size.findtext("height") or 0)
        if w <= 0 or h <= 0:
            raise ValueError(f"{xml.name}: missing image size")
        stem = Path(root.findtext("filename") or xml.stem).stem
        anns = []
        for obj in root.findall("object"):
            box = obj.find("bndbox")
            name = (obj.findtext("name") or "").strip()
            if box is None or not name:
                continue
            x1, y1 = float(box.findtext("xmin") or 0), float(box.findtext("ymin") or 0)
            x2, y2 = float(box.findtext("xmax") or 0), float(box.findtext("ymax") or 0)
            anns.append({"class": name, "box": [x1 / w, y1 / h, (x2 - x1) / w, (y2 - y1) / h]})
        out[stem] = anns
    return out


def clamp_box(box: list[float]) -> list[float] | None:
    x, y, w, h = box
    x1, y1 = max(0.0, x), max(0.0, y)
    x2, y2 = min(1.0, x + w), min(1.0, y + h)
    return [x1, y1, x2 - x1, y2 - y1] if x2 - x1 > 1e-4 and y2 - y1 > 1e-4 else None


# ---------------------------------------------------------------------- service


class DatasetTools:
    def __init__(self, projects: ProjectService, jobs: Jobs, dataset: DatasetService) -> None:
        self.projects = projects
        self.jobs = jobs
        self.dataset = dataset

    # ------------------------------------------------------------ quality (BT-04.03.13) + leakage (16)

    @staticmethod
    def _quality_file(folder: Path) -> Path:
        return folder / "analysis" / "quality.json"

    def _read_quality(self, folder: Path) -> dict[str, Any]:
        f = self._quality_file(folder)
        try:
            data = json.loads(f.read_text(encoding="utf-8"))
            return data if isinstance(data, dict) and isinstance(data.get("images"), dict) else {"images": {}}
        except (OSError, ValueError):
            return {"images": {}}

    def quality(self, _params: dict[str, Any]) -> dict[str, Any]:
        current, _st = self.projects.require_writable(QUALITY_FEATURE)
        if self.jobs.running("quality") or self.jobs.running("import"):
            raise app_error(IMPORT_RUNNING, "wait for the running dataset job to finish")
        folder = current.path

        def work(job: Job) -> dict[str, Any] | None:
            conn = _connect(folder)
            try:
                rows = conn.execute("SELECT id, path, sha256, width, height FROM image WHERE status = 'ok'").fetchall()
                old = self._read_quality(folder)["images"]
                found: dict[str, Any] = {}
                scores = []
                for n, (image_id, rel, sha, w, h) in enumerate(rows):
                    if job.cancel.is_set():
                        return None
                    prev = old.get(str(image_id))
                    if isinstance(prev, dict) and prev.get("sha256") == sha:
                        found[str(image_id)] = prev
                    else:
                        try:
                            with Image.open(folder / rel) as im:
                                im.draft("L", (512, 512))
                                info = assess(im.convert("RGB"), w, h)
                        except (OSError, ValueError, Image.DecompressionBombError):
                            info = {"score": 0.0, "issues": ["unreadable"], "dhash": None}
                        found[str(image_id)] = {**info, "sha256": sha}
                    scores.append((found[str(image_id)]["score"], image_id))
                    job.progress = (n + 1) / max(len(rows), 1)
                with conn:
                    conn.executemany("UPDATE image SET quality = ? WHERE id = ?", scores)
            finally:
                conn.close()
            hashes = {int(k): v["dhash"] for k, v in found.items() if v.get("dhash")}
            groups = near_duplicate_groups(hashes)
            data = {"assessed_at": _now(), "images": found, "near_duplicates": groups}
            f = self._quality_file(folder)
            f.parent.mkdir(parents=True, exist_ok=True)
            tmp = f.with_suffix(".tmp")
            tmp.write_text(json.dumps(data), encoding="utf-8")
            os.replace(tmp, f)
            log("dataset_quality", images=len(found), near_duplicate_groups=len(groups))
            return self._summary(data)

        return {"job_id": self.jobs.start("quality", str(folder), work).id}

    @staticmethod
    def _summary(data: dict[str, Any]) -> dict[str, Any]:
        issues: dict[str, int] = {}
        flagged = []
        for k, v in data["images"].items():
            for i in v.get("issues", []):
                issues[i] = issues.get(i, 0) + 1
            if v.get("issues"):
                flagged.append({"id": int(k), "issues": v["issues"], "score": v.get("score")})
        flagged.sort(key=lambda x: (x["score"] if x["score"] is not None else 0, x["id"]))
        groups = data.get("near_duplicates", [])
        return {"assessed_at": data.get("assessed_at"), "images": len(data["images"]), "issues": issues,
                "flagged": flagged[:500], "near_duplicate_groups": len(groups),
                "near_duplicate_images": sum(len(g) for g in groups)}

    def quality_report(self, _params: dict[str, Any]) -> dict[str, Any]:
        current = self.projects.require_feature(QUALITY_FEATURE)
        data = self._read_quality(current.path)
        if not data["images"]:
            return {"assessed_at": None}
        return self._summary(data)

    # ------------------------------------------------------------ balance (BT-04.03.14) and split preview (16-17)

    def _labels(self, conn: sqlite3.Connection, task: str = "classification") -> dict[int, int]:
        """Image -> class of every usable image. Detection / Segmentation (B-04): images with at least one usable
        shape, by their most frequent class (as training splits them); rejected shapes and unchecked model
        suggestions do not count, as in training."""
        if task in SHAPE_TASKS:
            return {r[0]: r[3] for r in self._shape_rows(conn)[0]}
        return dict(conn.execute(
            "SELECT a.image_id, a.class_id FROM annotation a JOIN image i ON i.id = a.image_id JOIN class c "
            "ON c.id = a.class_id WHERE a.kind = 'label' AND i.status = 'ok' AND c.deleted = 0").fetchall())

    @staticmethod
    def _shape_rows(conn: sqlite3.Connection) -> tuple[list[tuple[Any, ...]], dict[int, list[dict[str, Any]]]]:
        from .training import TrainingService

        return TrainingService._shape_rows(conn)

    def _shape_stats(self, folder: Path, conn: sqlite3.Connection,
                     objects: dict[int, list[dict[str, Any]]]) -> dict[str, Any]:
        """B-04: what was drawn (usable shapes only), its sizes, and the shapes that are wrong."""
        sizes = {r[0]: (r[1], r[2]) for r in conn.execute("SELECT id, width, height FROM image WHERE status = 'ok'")}
        kinds = {"box": 0, "polygon": 0, "mask": 0}
        widths: list[float] = []
        heights: list[float] = []
        shares: list[float] = []
        points: list[int] = []
        invalid = {"tiny": 0, "outside": 0, "degenerate": 0, "missing_mask": 0, "duplicate": 0}
        for image_id, objs in objects.items():
            w, h = sizes.get(image_id, (0, 0))
            seen: list[tuple[int, list[float]]] = []
            for o in objs:
                kinds[o["kind"]] += 1
                geo = json.loads(o["geometry"]) if o["geometry"] else None
                if o["kind"] == "mask":
                    mask = inside(folder, o["mask_path"]) if o["mask_path"] else None
                    if mask is None or not mask.is_file():
                        invalid["missing_mask"] += 1
                        continue
                if o["kind"] == "polygon":
                    if not geo or len(geo) < 3 or _polygon_area(geo) <= 0:
                        invalid["degenerate"] += 1
                        continue
                    points.append(len(geo))
                    box = polygon_box(geo)
                else:
                    box = geo
                if not box:
                    continue
                widths.append(box[2])
                heights.append(box[3])
                if w and h:
                    shares.append(box[2] * box[3] / (w * h))
                if box[2] < TINY_SIDE or box[3] < TINY_SIDE:
                    invalid["tiny"] += 1
                if box[0] < -0.5 or box[1] < -0.5 or box[0] + box[2] > w + 0.5 or box[1] + box[3] > h + 0.5:
                    invalid["outside"] += 1
                if any(c == o["class_id"] and box_iou(box, b) > 0.9 for c, b in seen):
                    invalid["duplicate"] += 1
                seen.append((o["class_id"], box))
        excluded = dict(conn.execute(
            "SELECT CASE WHEN a.review = 'rejected' THEN 'rejected' ELSE 'pending' END, COUNT(*) FROM annotation a "
            "JOIN image i ON i.id = a.image_id WHERE i.status = 'ok' AND a.kind IN ('box', 'polygon', 'mask') "
            "AND (a.review = 'rejected' OR (a.origin = 'model' AND a.review = 'none')) GROUP BY 1").fetchall())
        return {"objects": kinds, "boxes": {"count": len(widths), "width": _spread(widths),
                                             "height": _spread(heights), "area_share": _spread(shares, 4)},
                "polygon_points": _spread([float(n) for n in points]),
                "invalid": invalid, "pending_suggestions": excluded.get("pending", 0),
                "rejected": excluded.get("rejected", 0)}

    def groups(self, folder: Path, conn: sqlite3.Connection) -> list[list[int]]:
        """Video / session sources plus near-duplicate clusters, merged."""
        sess: dict[str, list[int]] = {}
        for image_id, session in conn.execute(
                "SELECT i.id, s.session FROM image i JOIN source s ON s.id = i.source_id "
                "WHERE i.status = 'ok' AND s.session IS NOT NULL"):
            sess.setdefault(session, []).append(image_id)
        raw = [*sess.values(), *self._read_quality(folder).get("near_duplicates", [])]
        # merge overlapping groups
        parent: dict[int, int] = {}

        def find(x: int) -> int:
            parent.setdefault(x, x)
            while parent[x] != x:
                parent[x] = parent[parent[x]]
                x = parent[x]
            return x

        for g in raw:
            for i in g[1:]:
                a, b = find(g[0]), find(i)
                if a != b:
                    parent[max(a, b)] = min(a, b)
            if g:
                find(g[0])
        merged: dict[int, list[int]] = {}
        for i in parent:
            merged.setdefault(find(i), []).append(i)
        return [sorted(g) for g in merged.values() if len(g) > 1]

    def analysis(self, params: dict[str, Any]) -> dict[str, Any]:
        current = self.projects.require_feature(QUALITY_FEATURE)
        seed = params.get("seed", 42)
        if not isinstance(seed, int) or isinstance(seed, bool) or not 0 <= seed < 2**31:
            raise RpcError(INVALID_PARAMS, "seed is out of range")
        conn = current.conn
        task = current.summary["task"]
        shapes = task in SHAPE_TASKS
        objects: dict[int, list[dict[str, Any]]] = {}
        if shapes:  # B-04: Detection / Segmentation count drawn objects, not image labels
            rows, objects = self._shape_rows(conn)
            labels = {r[0]: r[3] for r in rows}
        else:
            labels = self._labels(conn)
        names = dict(conn.execute("SELECT id, name FROM class WHERE deleted = 0 ORDER BY sort_order, id").fetchall())
        counts: dict[int, int] = {}
        images_of: dict[int, set[int]] = {}
        if shapes:
            for image_id, objs in objects.items():
                for o in objs:
                    counts[o["class_id"]] = counts.get(o["class_id"], 0) + 1
                    images_of.setdefault(o["class_id"], set()).add(image_id)
        else:
            for image_id, c in labels.items():
                counts[c] = counts.get(c, 0) + 1
                images_of.setdefault(c, set()).add(image_id)
        per_class = [{"class_id": c, "name": names.get(c, ""), "count": counts.get(c, 0),
                      "images": len(images_of.get(c, ()))} for c in names]
        present = [x["count"] for x in per_class if x["count"]]
        ratio = max(present) / min(present) if present else None
        total = sum(present)
        warnings: list[dict[str, Any]] = []
        if ratio is not None and ratio >= 3:
            warnings.append({"code": "imbalanced", "ratio": round(ratio, 2)})
        for x in per_class:
            if total and 0 < x["count"] / total < 0.1 and len(present) > 1:
                warnings.append({"code": "minority", "class_id": x["class_id"], "share": round(x["count"] / total, 3)})
            if x["count"] == 0:
                warnings.append({"code": "empty", "class_id": x["class_id"]})
        images = conn.execute("SELECT COUNT(*) FROM image WHERE status = 'ok'").fetchone()[0]
        unannotated = images - len(labels)
        if unannotated:
            warnings.append({"code": "unannotated", "count": unannotated})
        stats = self._shape_stats(current.path, conn, objects) if shapes else None
        if stats:
            bad = {k: v for k, v in stats["invalid"].items() if v}
            if bad:
                warnings.append({"code": "invalid", "counts": bad})
            if stats["pending_suggestions"]:
                warnings.append({"code": "pending", "count": stats["pending_suggestions"]})
        groups = self.groups(current.path, conn)
        from .training import stratified_split

        by_class: dict[int, list[int]] = {}
        for i, c in labels.items():
            by_class.setdefault(c, []).append(i)
        image_split = stratified_split(by_class, seed) if labels else {}
        session_split = group_split(labels, groups, seed) if labels else {}
        out = {"task": task, "images": images, "annotated": len(labels), "unannotated": unannotated,
               "per_class": per_class, "labeled": total, "imbalance_ratio": round(ratio, 2) if ratio else None,
               "warnings": warnings, "groups": len(groups),
               "split": {s: sum(1 for v in image_split.values() if v == s) for s in ("train", "val", "test")},
               "leakage": {"by_image": leakage_pairs(image_split, groups),
                           "by_session": leakage_pairs(session_split, groups)},
               "quality_checked": bool(self._read_quality(current.path)["images"])}
        if stats:
            out["shapes"] = stats
        return out

    # ------------------------------------------------------------ versions (BT-04.03.18)

    def versions(self, _params: dict[str, Any]) -> dict[str, Any]:
        conn = self.projects.require_feature(VERSIONING_FEATURE).conn
        rows = conn.execute(
            "SELECT v.id, v.name, v.split_by, v.split_seed, v.created_at, v.manifest_sha256, "
            "(SELECT COUNT(*) FROM dataset_item d WHERE d.version_id = v.id), "
            "(SELECT COUNT(*) FROM training_run r WHERE r.version_id = v.id) "
            "FROM dataset_version v ORDER BY v.id DESC").fetchall()
        out = []
        for r in rows:
            split = dict(conn.execute("SELECT split, COUNT(*) FROM dataset_item WHERE version_id = ? GROUP BY split",
                                      (r[0],)).fetchall())
            out.append({"id": r[0], "name": r[1], "split_by": r[2], "seed": r[3], "created_at": r[4],
                        "sha256": r[5], "images": r[6], "runs": r[7], "split": split})
        return {"versions": out}

    def build_version(self, conn: sqlite3.Connection, folder: Path, name: str, split_by: str,
                      seed: int, task: str = "classification") -> tuple[int, dict[int, str], dict[int, int]]:
        """Freezes the current labels and a split; also used by Training. Returns (version id, split, labels).

        Detection / Segmentation (B-04): the snapshot keeps every usable shape of every image (class name and
        geometry; masks are copied to versions/<id>-masks/), so the version stays as it was when the drawings
        change later. Training and Export from the version read these shapes."""
        objects: dict[int, list[dict[str, Any]]] = {}
        if task in SHAPE_TASKS:
            rows_s, objects = self._shape_rows(conn)
            labels = {r[0]: r[3] for r in rows_s}
        else:
            labels = self._labels(conn)
        if split_by == "session":
            split = group_split(labels, self.groups(folder, conn), seed)
        else:
            from .training import stratified_split

            by_class: dict[int, list[int]] = {}
            for i, c in labels.items():
                by_class.setdefault(c, []).append(i)
            split = stratified_split(by_class, seed)
        shas = dict(conn.execute("SELECT id, sha256 FROM image WHERE status = 'ok'").fetchall())
        names = dict(conn.execute("SELECT id, name FROM class").fetchall())
        rows = sorted((i, shas[i], names[labels[i]], split[i]) for i in labels if i in shas)
        now = _now()
        masks_dir: Path | None = None
        snap: Path | None = None
        try:
            with conn:
                vid = conn.execute(
                    "INSERT INTO dataset_version (name, split_seed, split_by, ratios, created_at, manifest_sha256) "
                    "VALUES (?, ?, ?, ?, ?, ?)", (name, seed, split_by, json.dumps(RATIOS), now, "")).lastrowid
                items: list[dict[str, Any]] = []
                for image_id, sha, cls, part in rows:
                    item: dict[str, Any] = {"image_id": image_id, "sha256": sha, "class": cls, "split": part}
                    if task in SHAPE_TASKS:
                        if masks_dir is None:
                            masks_dir = folder / "versions" / f"{vid}-masks"
                        item["objects"] = self._frozen_objects(folder, masks_dir, names, objects[image_id])
                    items.append(item)
                sha = hashlib.sha256(json.dumps(
                    [[it["sha256"], it["class"], it["split"], it.get("objects")] if task in SHAPE_TASKS
                     else [it["sha256"], it["class"], it["split"]] for it in items],
                    separators=(",", ":"), ensure_ascii=False).encode()).hexdigest()
                conn.execute("UPDATE dataset_version SET manifest_sha256 = ? WHERE id = ?", (sha, vid))
                conn.executemany("INSERT INTO dataset_item (version_id, image_id, split) VALUES (?, ?, ?)",
                                 [(vid, it["image_id"], it["split"]) for it in items])
                snap = folder / "versions" / f"{vid}.json"
                snap.parent.mkdir(parents=True, exist_ok=True)
                tmp = snap.with_name(snap.name + ".part")
                tmp.write_text(json.dumps({"id": vid, "name": name, "created_at": now, "split_by": split_by,
                                           "seed": seed, "task": task, "sha256": sha, "items": items},
                                          ensure_ascii=False), encoding="utf-8")
                os.replace(tmp, snap)
        except BaseException:
            # nothing half-made is left: the rows roll back, the copied masks and the snapshot go
            if masks_dir is not None:
                shutil.rmtree(masks_dir, ignore_errors=True)
            if snap is not None:
                snap.with_name(snap.name + ".part").unlink(missing_ok=True)
                snap.unlink(missing_ok=True)
            raise
        return int(vid), split, labels

    @staticmethod
    def _frozen_objects(folder: Path, masks_dir: Path, names: dict[int, str],
                        objs: list[dict[str, Any]]) -> list[dict[str, Any]]:
        out = []
        for o in objs:
            frozen: dict[str, Any] = {"class": names[o["class_id"]], "kind": o["kind"]}
            geo = json.loads(o["geometry"]) if o["geometry"] else None
            if o["kind"] == "polygon":
                frozen["points"] = geo
            elif o["kind"] == "box":
                frozen["box"] = geo
            else:
                src = inside(folder, o["mask_path"]) if o["mask_path"] else None
                if src is None or not src.is_file():
                    continue  # its file is already gone: analysis reports it as missing_mask
                masks_dir.mkdir(parents=True, exist_ok=True)
                target = masks_dir / Path(o["mask_path"]).name
                shutil.copy2(src, target)
                frozen["mask"] = target.relative_to(folder).as_posix()
                frozen["mask_sha256"] = _sha_of(target)
                if geo:
                    frozen["box"] = geo
            out.append(frozen)
        return out

    def freeze(self, params: dict[str, Any]) -> dict[str, Any]:
        current, _st = self.projects.require_writable(VERSIONING_FEATURE)
        name = params.get("name")
        split_by = params.get("split_by", "image")
        seed = params.get("seed", 42)
        if not isinstance(name, str) or not _VERSION_NAME.match(name.strip()):
            raise RpcError(INVALID_PARAMS, "name is invalid")
        if split_by not in ("image", "session") or not isinstance(seed, int) or isinstance(seed, bool):
            raise RpcError(INVALID_PARAMS, "split_by or seed is invalid")
        conn = current.conn
        task = current.summary["task"]
        if conn.execute("SELECT 1 FROM dataset_version WHERE name = ?", (name.strip(),)).fetchone():
            raise app_error(VERSION_EXISTS, "a version with this name already exists")
        if not self._labels(conn, task):
            # B-04: was BT-ENG-2107 ("no image files"), and a Detection / Segmentation Project always got it
            raise app_error(DATASET_NOT_READY, "nothing is labelled or drawn yet", reason="nothing_annotated",
                            task=task)
        vid, split, _labels = self.build_version(conn, current.path, name.strip(), split_by, seed, task)
        counts = {s: sum(1 for v in split.values() if v == s) for s in ("train", "val", "test")}
        log("dataset_version_created", version=vid, split_by=split_by, images=len(split))
        return {"id": vid, "split": counts}

    # ------------------------------------------------------------ export (BT-04.03.20)

    def export(self, params: dict[str, Any]) -> dict[str, Any]:
        current = self.projects.require_open()
        dest = _abs_path(params.get("dest"))
        if not dest.is_dir():
            raise RpcError(INVALID_PARAMS, "dest must be a folder")
        version_id = params.get("version_id")
        conn = current.conn
        task = current.summary["task"]
        snap = None
        if version_id is not None:
            if not isinstance(version_id, int) or isinstance(version_id, bool):
                raise RpcError(INVALID_PARAMS, "version_id must be an integer")
            vrow = conn.execute("SELECT name FROM dataset_version WHERE id = ?", (version_id,)).fetchone()
            if not vrow:
                raise app_error(VERSION_NOT_FOUND, "the dataset version does not exist")
            snap = json.loads((current.path / "versions" / f"{version_id}.json").read_text(encoding="utf-8")) \
                if (current.path / "versions" / f"{version_id}.json").is_file() else None
            if snap is None:
                raise app_error(VERSION_NOT_FOUND, "the dataset version snapshot is missing")
            label = str(vrow[0])
        else:
            label = current.summary["name"]
        safe = re.sub(r"[^\w\-฀-๿]+", "_", label)[:60].strip("_") or "dataset"
        target = dest / f"{safe}-dataset"
        n = 2
        while target.exists():
            target = dest / f"{safe}-dataset-{n}"
            n += 1
        folder = current.path
        if task in SHAPE_TASKS:  # B-04: boxes / polygons / masks as COCO, not class folders
            coco = self._coco_plan(folder, conn, snap)
            return {"job_id": self.jobs.start("dataset_export", str(folder),
                                              lambda job: self._write_coco(job, folder, target, coco, label,
                                                                           task)).id,
                    "folder": str(target)}
        if snap is not None:
            paths = dict(conn.execute("SELECT id, path FROM image").fetchall())
            items = [(it["image_id"], paths.get(it["image_id"]), it["class"], it["split"]) for it in snap["items"]]
        else:
            labels = self._labels(conn)
            names = dict(conn.execute("SELECT id, name FROM class").fetchall())
            rows = conn.execute("SELECT id, path FROM image WHERE status = 'ok'").fetchall()
            items = [(i, p, names[labels[i]] if i in labels else None, None) for i, p in rows]

        def work(job: Job) -> dict[str, Any] | None:
            part = target.with_name(target.name + ".part")
            try:
                part.mkdir(parents=True)
                rows_out = []
                for k, (image_id, rel, cls, split) in enumerate(items):
                    if job.cancel.is_set():
                        shutil.rmtree(part, ignore_errors=True)
                        return None
                    src = inside(folder, rel)
                    if src is None:  # missing, or a path that leaves the project (F-2)
                        continue
                    cls_dir = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "_", cls) if cls else "_unlabeled"
                    sub = part / (split or "all") / cls_dir
                    sub.mkdir(parents=True, exist_ok=True)
                    name = f"{image_id}{Path(rel).suffix}"
                    shutil.copy2(src, sub / name)
                    rows_out.append([f"{split or 'all'}/{cls_dir}/{name}", cls or "", split or "", image_id])
                    job.progress = (k + 1) / max(len(items), 1)
                with (part / "labels.csv").open("w", encoding="utf-8", newline="") as fh:
                    w = csv.writer(fh)
                    w.writerow(["file", "class", "split", "image_id"])
                    w.writerows(rows_out)
                (part / "dataset.json").write_text(json.dumps({
                    "format": "biotensor-imagefolder", "version": 1, "exported_at": _now(), "source": label,
                    "task": current.summary["task"], "images": len(rows_out),
                    "layout": "<split>/<class>/<image>; split is 'all' when exported without a dataset version"},
                    ensure_ascii=False, indent=2), encoding="utf-8")
                os.replace(part, target)
            except OSError as exc:
                shutil.rmtree(part, ignore_errors=True)
                raise JobFailed(EXPORT_FAILED, "the dataset could not be written (disk full or no permission?)",
                                errno=getattr(exc, "errno", None)) from None
            log("dataset_exported", images=len(rows_out))
            return {"folder": str(target), "images": len(rows_out)}

        return {"job_id": self.jobs.start("dataset_export", str(folder), work).id, "folder": str(target)}

    def _coco_plan(self, folder: Path, conn: sqlite3.Connection,
                   snap: dict[str, Any] | None) -> dict[str, Any]:
        """What a Detection / Segmentation export writes (read now, on the RPC thread): images with their split and
        objects. A version exports the shapes it froze; a version made before B-04 has none stored, so the current
        usable shapes of its images are used and the export says so."""
        info = {r[0]: (r[1], r[2], r[3]) for r in conn.execute(
            "SELECT id, path, width, height FROM image WHERE status = 'ok'")}
        classes = [r[0] for r in conn.execute("SELECT name FROM class WHERE deleted = 0 ORDER BY sort_order, id")]
        names = dict(conn.execute("SELECT id, name FROM class").fetchall())
        _rows, current_objs = self._shape_rows(conn)

        def live(image_id: int) -> list[dict[str, Any]]:
            return self._frozen_objects_live(names, current_objs.get(image_id, []))

        images: list[dict[str, Any]] = []
        source = "current"
        if snap is None:
            for image_id in sorted(info):
                images.append({"image_id": image_id, "split": None, "objects": live(image_id)})
        else:
            stored = any("objects" in it for it in snap["items"])
            source = "version" if stored else "current_shapes_of_version_images"
            for it in snap["items"]:
                if it["image_id"] in info:
                    images.append({"image_id": it["image_id"], "split": it["split"],
                                   "objects": it["objects"] if stored else live(it["image_id"])})
        for im in images:
            im["path"], im["width"], im["height"] = info[im["image_id"]]
        # a class in a frozen version that was deleted later still gets its category
        for im in images:
            for o in im["objects"]:
                if o["class"] not in classes:
                    classes.append(o["class"])
        excluded = conn.execute(
            "SELECT COUNT(*) FROM annotation a JOIN image i ON i.id = a.image_id WHERE i.status = 'ok' "
            "AND a.kind IN ('box', 'polygon', 'mask') AND (a.review = 'rejected' "
            "OR (a.origin = 'model' AND a.review = 'none'))").fetchone()[0] if snap is None else 0
        return {"images": images, "classes": classes, "source": source, "excluded": excluded}

    @staticmethod
    def _frozen_objects_live(names: dict[int, str], objs: list[dict[str, Any]]) -> list[dict[str, Any]]:
        out = []
        for o in objs:
            geo = json.loads(o["geometry"]) if o["geometry"] else None
            frozen: dict[str, Any] = {"class": names[o["class_id"]], "kind": o["kind"]}
            if o["kind"] == "polygon":
                frozen["points"] = geo
            elif o["kind"] == "box":
                frozen["box"] = geo
            else:
                frozen["mask"] = o["mask_path"]
                if geo:
                    frozen["box"] = geo
            out.append(frozen)
        return out

    @staticmethod
    def _write_coco(job: Job, folder: Path, target: Path, plan: dict[str, Any], label: str,
                    task: str) -> dict[str, Any] | None:
        """COCO instances (the format the Dataset tools import): images/<split>/<id>.<ext> and
        annotations/instances_<split>.json; boxes [x, y, w, h] in pixels, polygons as flat lists, masks as
        uncompressed RLE (column-major counts, as COCO defines). Category ids are 1.. in the Project's class order."""
        part = target.with_name(target.name + ".part")
        cat_id = {name: k + 1 for k, name in enumerate(plan["classes"])}
        categories = [{"id": cat_id[nm], "name": nm, "supercategory": "object"} for nm in plan["classes"]]
        per_split: dict[str, dict[str, list[dict[str, Any]]]] = {}
        missing = {"images": 0, "masks": 0}
        written = 0
        ann_id = 0
        try:
            part.mkdir(parents=True)
            total = max(len(plan["images"]), 1)
            for k, im in enumerate(plan["images"]):
                if job.cancel.is_set():
                    shutil.rmtree(part, ignore_errors=True)
                    return None
                src = inside(folder, im["path"])
                if src is None or not src.is_file():
                    missing["images"] += 1
                    continue
                split = im["split"] or "all"
                bucket = per_split.setdefault(split, {"images": [], "annotations": []})
                sub = part / "images" / split
                sub.mkdir(parents=True, exist_ok=True)
                name = f"{im['image_id']}{Path(im['path']).suffix}"
                shutil.copy2(src, sub / name)
                written += 1
                bucket["images"].append({"id": im["image_id"], "file_name": name, "width": im["width"],
                                         "height": im["height"]})
                for o in im["objects"]:
                    ann = _coco_annotation(folder, o, im["width"], im["height"])
                    if ann is None:
                        missing["masks"] += 1
                        continue
                    ann_id += 1
                    bucket["annotations"].append({"id": ann_id, "image_id": im["image_id"],
                                                  "category_id": cat_id[o["class"]], "iscrowd": 0, **ann})
                job.progress = (k + 1) / total
            (part / "annotations").mkdir()
            for split, data in per_split.items():
                (part / "annotations" / f"instances_{split}.json").write_text(json.dumps(
                    {"info": {"description": label, "date_created": _now()}, "images": data["images"],
                     "annotations": data["annotations"], "categories": categories},
                    ensure_ascii=False), encoding="utf-8")
            (part / "dataset.json").write_text(json.dumps({
                "format": "biotensor-coco", "version": 1, "exported_at": _now(), "source": label, "task": task,
                "images": written, "annotations": ann_id, "splits": {s: len(d["images"]) for s, d in per_split.items()},
                "classes": [{"category_id": c["id"], "name": c["name"]} for c in categories],
                "shapes_from": plan["source"], "left_out": {**missing, "unchecked_or_rejected": plan["excluded"]},
                "layout": "images/<split>/<image>, annotations/instances_<split>.json (COCO); split is 'all' when "
                          "exported without a dataset version"}, ensure_ascii=False, indent=2), encoding="utf-8")
            os.replace(part, target)
        except OSError as exc:
            shutil.rmtree(part, ignore_errors=True)
            raise JobFailed(EXPORT_FAILED, "the dataset could not be written (disk full or no permission?)",
                            errno=getattr(exc, "errno", None)) from None
        log("dataset_exported", images=written, annotations=ann_id, format="coco")
        return {"folder": str(target), "images": written, "annotations": ann_id, "format": "coco",
                "left_out": {**missing, "unchecked_or_rejected": plan["excluded"]}}

    # ------------------------------------------------------------ video (BT-04.03.03-04)

    def import_video(self, params: dict[str, Any]) -> dict[str, Any]:
        current, _st = self.projects.require_writable()
        raw = params.get("paths")
        if not isinstance(raw, list) or not raw or len(raw) > 100:
            raise RpcError(INVALID_PARAMS, "paths must be a non-empty list")
        videos = [_abs_path(p) for p in raw]
        if any(v.suffix.lower() not in VIDEO_EXTENSIONS or not v.is_file() for v in videos):
            raise RpcError(INVALID_PARAMS, "only video files can be imported here")
        every = params.get("every_seconds", 1.0)
        if isinstance(every, int) and not isinstance(every, bool):
            every = float(every)
        max_frames = params.get("max_frames", 300)
        if not isinstance(every, float) or not 0.04 <= every <= 3600:
            raise RpcError(INVALID_PARAMS, "every_seconds is out of range")
        if not isinstance(max_frames, int) or isinstance(max_frames, bool) or not 1 <= max_frames <= MAX_VIDEO_FRAMES:
            raise RpcError(INVALID_PARAMS, "max_frames is out of range")
        if self.jobs.running("import"):
            raise app_error(IMPORT_RUNNING, "an import is already running")
        folder = current.path

        def work(job: Job) -> dict[str, Any] | None:
            import cv2

            counts = {"videos": len(videos), "frames": 0, "imported": 0, "duplicates": 0, "unreadable": 0}
            conn = _connect(folder)
            tmp_dir = folder / "tmp" / f"video-{job.id}"
            tmp_dir.mkdir(parents=True, exist_ok=True)
            try:
                for vi, video in enumerate(videos):
                    cap = cv2.VideoCapture(str(video))
                    if not cap.isOpened():
                        counts["unreadable"] += 1
                        continue
                    fps = cap.get(cv2.CAP_PROP_FPS) or 25.0
                    total = int(cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0)
                    step = max(1, round(fps * every))
                    session = f"video:{hashlib.sha256(str(video).encode()).hexdigest()[:16]}:{video.name}"[:200]
                    with conn:
                        source_id = conn.execute(
                            "INSERT INTO source (kind, origin, session, imported_at) VALUES ('video', ?, ?, ?)",
                            (str(video)[:1024], session, _now())).lastrowid
                    taken, index = 0, 0
                    while taken < max_frames and not job.cancel.is_set():
                        if step > 1 and total:
                            cap.set(cv2.CAP_PROP_POS_FRAMES, index)
                        ok, frame = cap.read()
                        if not ok:
                            break
                        frame_file = tmp_dir / f"f{vi}-{index}.jpg"
                        if not write_jpeg(frame_file, frame, 95):
                            raise JobFailed(NOTHING_TO_IMPORT, "a frame could not be written")
                        before = counts.get("imported", 0)
                        sub = {"imported": 0, "duplicates": 0, "corrupted": 0}
                        self.dataset._import_one(conn, folder, source_id, frame_file, sub)
                        counts["imported"] += sub["imported"]
                        counts["duplicates"] += sub["duplicates"]
                        if sub["imported"] and counts["imported"] > before:
                            with conn:
                                conn.execute("UPDATE image SET frame_index = ? WHERE id = "
                                             "(SELECT MAX(id) FROM image WHERE source_id = ?)", (index, source_id))
                        frame_file.unlink(missing_ok=True)
                        counts["frames"] += 1
                        taken += 1
                        index += step
                        if total:
                            job.progress = (vi + min(1.0, index / total)) / len(videos)
                        job.detail = dict(counts)
                    cap.release()
            finally:
                conn.close()
                shutil.rmtree(tmp_dir, ignore_errors=True)
            if counts["frames"] == 0 and counts["unreadable"]:
                raise JobFailed(VIDEO_UNREADABLE, "the video could not be read (unsupported codec?)")
            log("video_imported", **counts)
            return None if job.cancel.is_set() else counts

        return {"job_id": self.jobs.start("import", str(folder), work).id}

    # ------------------------------------------------------------ existing annotations (BT-04.03.05-08)

    def import_annotations(self, params: dict[str, Any]) -> dict[str, Any]:
        current, _st = self.projects.require_writable()
        fmt = params.get("format")
        src = _abs_path(params.get("path"))
        if fmt not in ("imagefolder", "yolo", "coco", "voc"):
            raise RpcError(INVALID_PARAMS, "format must be imagefolder, yolo, coco or voc")
        task = current.summary["task"]
        if fmt == "imagefolder" and task != "classification":
            raise app_error(ANNOTATION_FORMAT, "folder-per-class labels are for classification projects",
                            reason="task")
        if fmt != "imagefolder" and task == "classification":
            raise app_error(ANNOTATION_FORMAT, "YOLO / COCO / VOC hold boxes or polygons; use a detection or "
                            "segmentation project", reason="task")
        if self.jobs.running("import"):
            raise app_error(IMPORT_RUNNING, "an import is already running")
        folder = current.path
        root = src if src.is_dir() else src.parent

        def work(job: Job) -> dict[str, Any] | None:
            counts = {"images": 0, "annotations": 0, "classes_created": 0, "skipped": 0, "duplicates": 0}
            # 1. read the annotation files first: a broken file fails the job before anything changes
            try:
                if fmt == "imagefolder":
                    parsed = None
                elif fmt == "yolo":
                    names_file = next((p for p in (root / "classes.txt", root / "obj.names") if p.is_file()), None)
                    names = names_file.read_text(encoding="utf-8").split() if names_file else []
                    for yml in (root / "data.yaml", root / "dataset.yaml"):
                        if yml.is_file() and not names:
                            m = re.search(r"names:\s*\[(.*?)\]", yml.read_text(encoding="utf-8"), re.S)
                            if m:
                                names = [n.strip().strip("'\"") for n in m.group(1).split(",") if n.strip()]
                    parsed = read_yolo(root, names)
                elif fmt == "coco":
                    coco = src if src.is_file() else next(iter(sorted(root.rglob("*.json"))), None)
                    if coco is None:
                        raise ValueError("no COCO .json file found")
                    parsed = read_coco(coco)
                else:
                    parsed = read_voc(root)
            except (OSError, ValueError, KeyError, TypeError, ET.ParseError) as exc:
                raise JobFailed(ANNOTATION_FORMAT, f"the {fmt} annotations could not be read",
                                detail=str(exc)[:200]) from None
            files = [p for p in sorted(root.rglob("*")) if p.suffix.lower() in IMAGE_EXTENSIONS and p.is_file()]
            if not files:
                raise JobFailed(NOTHING_TO_IMPORT, "no supported image files were found")
            conn = _connect(folder)
            try:
                with conn:
                    source_id = conn.execute(
                        "INSERT INTO source (kind, origin, imported_at) VALUES ('annotation', ?, ?)",
                        (f"{fmt}: {root}"[:1024], _now())).lastrowid
                class_ids = {n.casefold(): i for i, n in conn.execute("SELECT id, name FROM class WHERE deleted = 0")}

                def class_id(raw: str) -> int:
                    name = class_name(raw)
                    key = name.casefold()
                    if key not in class_ids:
                        if len(class_ids) >= CLASS_MAX:
                            raise JobFailed(ANNOTATION_FORMAT, "too many classes in the annotations")
                        color = PALETTE[len(class_ids) % len(PALETTE)]
                        with conn:
                            old = conn.execute("SELECT id FROM class WHERE name = ? COLLATE NOCASE", (name,)).fetchone()
                            order = conn.execute("SELECT COALESCE(MAX(sort_order), 0) + 1 FROM class").fetchone()[0]
                            if old:
                                conn.execute("UPDATE class SET deleted = 0, sort_order = ? WHERE id = ?",
                                             (order, old[0]))
                                class_ids[key] = old[0]
                            else:
                                class_ids[key] = conn.execute(
                                    "INSERT INTO class (name, color, sort_order) VALUES (?, ?, ?)",
                                    (name, color, order)).lastrowid
                        counts["classes_created"] += 1
                    return class_ids[key]

                for k, f in enumerate(files):
                    if job.cancel.is_set():
                        return None
                    sub = {"imported": 0, "duplicates": 0, "corrupted": 0}
                    self.dataset._import_one(conn, folder, source_id, f, sub)
                    sha = _sha_of(f)
                    row = conn.execute("SELECT id, width, height FROM image WHERE sha256 = ? AND status = 'ok'",
                                       (sha,)).fetchone()
                    counts["duplicates"] += sub["duplicates"]
                    if row is None:
                        counts["skipped"] += 1
                        continue
                    image_id, w, h = row
                    counts["images"] += sub["imported"]
                    now = _now()
                    if fmt == "imagefolder":
                        rel = f.relative_to(root).parts
                        if len(rel) < 2:
                            counts["skipped"] += 1
                            continue
                        cid = class_id(rel[-2])
                        with conn:
                            conn.execute("DELETE FROM annotation WHERE image_id = ? AND kind = 'label'", (image_id,))
                            conn.execute("INSERT INTO annotation (image_id, class_id, kind, origin, updated_at) "
                                         "VALUES (?, ?, 'label', 'imported', ?)", (image_id, cid, now))
                        counts["annotations"] += 1
                    else:
                        assert parsed is not None
                        anns = parsed.get(f.stem, [])
                        rows = []
                        for a in anns:
                            cid = class_id(a["class"])
                            if "box" in a:
                                b = clamp_box(a["box"])
                                if b is None:
                                    continue
                                geo = [round(b[0] * w, 2), round(b[1] * h, 2), round(b[2] * w, 2), round(b[3] * h, 2)]
                                rows.append((image_id, cid, "box", json.dumps(geo), now))
                            elif "polygon" in a and task == "instance-segmentation":
                                pts = [[round(min(max(x, 0), 1) * w, 2), round(min(max(y, 0), 1) * h, 2)]
                                       for x, y in a["polygon"]]
                                rows.append((image_id, cid, "polygon", json.dumps(pts), now))
                            elif "polygon" in a:  # detection project: keep the polygon's bounding box
                                xs = [p[0] for p in a["polygon"]]
                                ys = [p[1] for p in a["polygon"]]
                                b = clamp_box([min(xs), min(ys), max(xs) - min(xs), max(ys) - min(ys)])
                                if b:
                                    rows.append((image_id, cid, "box", json.dumps(
                                        [round(b[0] * w, 2), round(b[1] * h, 2), round(b[2] * w, 2),
                                         round(b[3] * h, 2)]), now))
                        with conn:
                            conn.execute("DELETE FROM annotation WHERE image_id = ? AND origin = 'imported'",
                                         (image_id,))
                            conn.executemany("INSERT INTO annotation (image_id, class_id, kind, geometry, origin, "
                                             "updated_at) VALUES (?, ?, ?, ?, 'imported', ?)", rows)
                        counts["annotations"] += len(rows)
                    job.progress = (k + 1) / len(files)
                    job.detail = dict(counts)
            finally:
                conn.close()
            log("annotations_imported", format=fmt, **counts)
            return counts

        return {"job_id": self.jobs.start("import", str(folder), work).id}

    def handlers(self) -> dict[str, Callable[[dict[str, Any]], Any]]:
        return {"dataset.quality": self.quality, "dataset.qualityReport": self.quality_report,
                "dataset.analysis": self.analysis, "dataset.versions": self.versions,
                "dataset.freeze": self.freeze, "dataset.export": self.export,
                "dataset.importVideo": self.import_video, "dataset.importAnnotations": self.import_annotations}


def _coco_annotation(folder: Path, o: dict[str, Any], width: int, height: int) -> dict[str, Any] | None:
    """bbox / area / segmentation of one object; None when its mask file is gone."""
    if o["kind"] == "polygon":
        pts = o["points"]
        x, y, w, h = polygon_box(pts)
        return {"bbox": [x, y, w, h], "area": _polygon_area(pts),
                "segmentation": [[c for p in pts for c in p]]}
    if o["kind"] == "box":
        x, y, w, h = o["box"]
        return {"bbox": [x, y, w, h], "area": w * h, "segmentation": []}
    src = inside(folder, o.get("mask")) if o.get("mask") else None
    if src is None or not src.is_file():
        return None
    with Image.open(src) as m:
        mask = m.convert("L")
    if mask.size != (width, height):
        return None
    counts = rle_encode(mask.transpose(Image.Transpose.TRANSPOSE))["counts"]  # column-major runs (COCO)
    area = sum(counts[1::2])
    box = o.get("box") or list(mask.getbbox() or (0, 0, 0, 0))
    if not o.get("box") and box:
        box = [box[0], box[1], box[2] - box[0], box[3] - box[1]]
    return {"bbox": box, "area": area, "segmentation": {"size": [height, width], "counts": counts}}


def _polygon_area(points: list[list[float]]) -> float:
    n = len(points)
    return abs(sum(points[k][0] * points[(k + 1) % n][1] - points[(k + 1) % n][0] * points[k][1]
                   for k in range(n))) / 2


def _spread(values: list[float], digits: int = 1) -> dict[str, float] | None:
    """min / median / max, or None when there is nothing to describe."""
    if not values:
        return None
    v = sorted(values)
    mid = len(v) // 2
    median = v[mid] if len(v) % 2 else (v[mid - 1] + v[mid]) / 2
    return {"min": round(v[0], digits), "median": round(median, digits), "max": round(v[-1], digits)}


def _sha_of(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        while chunk := fh.read(1024 * 1024):
            h.update(chunk)
    return h.hexdigest()

