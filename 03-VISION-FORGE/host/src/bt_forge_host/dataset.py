"""Dataset, classes and labels of the open project (BT-04.03.01 Import Image, BT-04.03.02 Import Folder,
BT-04.03.10 Class Management, BT-04.04 Image Classification labels).

Import copies each picture into the project (images/<sha[:2]>/<sha>.<ext>) after checking that it really is
an image, is not too large and is not already in the project (same SHA-256). A small JPEG thumbnail is kept
in thumbs/ for the grid. The originals the user picked are only read, never changed. Nothing leaves the disk.
"""
from __future__ import annotations

import hashlib
import os
import re
import sqlite3
import unicodedata
from collections.abc import Callable
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from PIL import Image, ImageOps

from .jobs import Job, JobFailed, Jobs
from .project_service import DISK_FULL, WRITE_FAILED, ProjectService
from .rpc import INVALID_PARAMS, RpcError, app_error, log

IMAGE_EXTENSIONS = {".jpg": ".jpg", ".jpeg": ".jpg", ".png": ".png", ".bmp": ".bmp", ".webp": ".webp",
                    ".tif": ".tif", ".tiff": ".tif"}
MAX_FILE_BYTES = 200 * 1024 * 1024
MAX_PIXELS = 100_000_000
MAX_FILES_PER_IMPORT = 100_000
THUMB_SIZE = 256
LIST_MAX = 500
CLASS_NAME_MAX = 100
CLASS_MAX = 1000
PALETTE = ("#39E6B0", "#4C8DFF", "#FFB547", "#FF6B8B", "#A78BFA", "#22D3EE", "#F97316", "#84CC16", "#E879F9",
           "#FACC15")

CLASS_NAME_INVALID = "BT-ENG-2101"
CLASS_EXISTS = "BT-ENG-2102"
CLASS_NOT_FOUND = "BT-ENG-2103"
TASK_NOT_READY = "BT-ENG-2104"    # labelling for this task is not available yet
IMAGE_NOT_FOUND = "BT-ENG-2105"
IMPORT_RUNNING = "BT-ENG-2106"
NOTHING_TO_IMPORT = "BT-ENG-2107"
UNDO_CONFLICT = "BT-ENG-2108"     # the change cannot be undone / redone any more (history cleared)
HISTORY_MAX = 100

_COLOR = re.compile(r"^#[0-9A-Fa-f]{6}$")


def _now() -> str:
    return datetime.now(UTC).isoformat(timespec="seconds").replace("+00:00", "Z")


def _ids(raw: Any, max_items: int = 10_000) -> list[int]:
    if not isinstance(raw, list) or not raw or len(raw) > max_items:
        raise RpcError(INVALID_PARAMS, "image_ids must be a non-empty list")
    out = []
    for v in raw:
        if not isinstance(v, int) or isinstance(v, bool) or v < 1:
            raise RpcError(INVALID_PARAMS, "image ids must be positive integers")
        out.append(v)
    return sorted(set(out))


def class_name(raw: Any) -> str:
    if not isinstance(raw, str):
        raise RpcError(INVALID_PARAMS, "name must be a string")
    name = unicodedata.normalize("NFC", raw).strip()
    if not name or len(name) > CLASS_NAME_MAX or any(ord(c) < 32 or ord(c) == 127 for c in name):
        raise app_error(CLASS_NAME_INVALID, "invalid class name", max_length=CLASS_NAME_MAX)
    return name


def collect_files(paths: list[Path]) -> tuple[list[Path], int]:
    """Image files among `paths` (folders are searched recursively). Returns (files, skipped non-images)."""
    files: list[Path] = []
    skipped = 0
    for p in paths:
        if p.is_dir():
            for root, dirs, names in os.walk(p):
                dirs[:] = sorted(d for d in dirs if not d.startswith("."))
                for n in sorted(names):
                    if Path(n).suffix.lower() in IMAGE_EXTENSIONS:
                        files.append(Path(root) / n)
                    else:
                        skipped += 1
                    if len(files) >= MAX_FILES_PER_IMPORT:
                        return files, skipped
        elif p.is_file() and p.suffix.lower() in IMAGE_EXTENSIONS:
            files.append(p)
        else:
            skipped += 1
    return files[:MAX_FILES_PER_IMPORT], skipped


def inspect_image(path: Path) -> tuple[int, int, Image.Image]:
    """(width, height, thumbnail) of a readable image with EXIF orientation applied; raises ValueError."""
    if path.stat().st_size > MAX_FILE_BYTES:
        raise ValueError("too large")
    with Image.open(path) as im:
        if im.width * im.height > MAX_PIXELS:
            raise ValueError("too many pixels")
        im.verify()  # structure check (truncated / damaged files)
    with Image.open(path) as im:
        im.load()  # full decode: verify() does not catch every damaged file
        im = ImageOps.exif_transpose(im)
        width, height = im.size
        thumb = im.convert("RGB")
        thumb.thumbnail((THUMB_SIZE, THUMB_SIZE))
    return width, height, thumb


def _sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


class DatasetService:
    def __init__(self, projects: ProjectService, jobs: Jobs) -> None:
        self.projects = projects
        self.jobs = jobs
        # BT-04.01.12 Undo / Redo of dataset edits in this session: (label, undo, redo) closures over the database
        self._undo: list[tuple[str, Callable[[sqlite3.Connection], None], Callable[[sqlite3.Connection], None]]] = []
        self._redo: list[tuple[str, Callable[[sqlite3.Connection], None], Callable[[sqlite3.Connection], None]]] = []
        self._history_for: str | None = None
        projects.before_close.append(lambda _f: self._clear_history())

    # ------------------------------------------------------------------ import (BT-04.03.01–02)

    def import_images(self, params: dict[str, Any]) -> dict[str, Any]:
        current, _st = self.projects.require_writable()
        raw = params.get("paths")
        if not isinstance(raw, list) or not raw or len(raw) > 10_000:
            raise RpcError(INVALID_PARAMS, "paths must be a non-empty list")
        paths = []
        for r in raw:
            if not isinstance(r, str) or not r or len(r) > 1024 or "\x00" in r or not Path(r).is_absolute():
                raise RpcError(INVALID_PARAMS, "paths must be absolute")
            paths.append(Path(r))
        if self.jobs.running("import"):
            raise app_error(IMPORT_RUNNING, "an import is already running")
        folder = current.path
        kind = "folder" if any(p.is_dir() for p in paths) else "images"
        origin = str(paths[0]) if len(paths) == 1 else f"{paths[0].parent} ({len(paths)})"

        def work(job: Job) -> dict[str, Any] | None:
            files, unsupported = collect_files(paths)
            if not files:
                raise JobFailed(NOTHING_TO_IMPORT, "no supported image files were found", unsupported=unsupported)
            counts = {"total": len(files), "done": 0, "imported": 0, "duplicates": 0, "corrupted": 0,
                      "unsupported": unsupported}
            job.detail = dict(counts)
            conn = sqlite3.connect(folder / "project.db")
            conn.execute("PRAGMA foreign_keys = ON")
            conn.execute("PRAGMA busy_timeout = 5000")
            try:
                with conn:
                    source_id = conn.execute("INSERT INTO source (kind, origin, imported_at) VALUES (?, ?, ?)",
                                             (kind, origin[:1024], _now())).lastrowid
                for f in files:
                    if job.cancel.is_set():
                        break
                    self._import_one(conn, folder, source_id, f, counts)
                    counts["done"] += 1
                    job.detail = dict(counts)
                    job.progress = counts["done"] / counts["total"]
            finally:
                conn.close()
            log("dataset_imported", **{k: v for k, v in counts.items() if k != "done"})
            return None if job.cancel.is_set() else counts

        job = self.jobs.start("import", str(folder), work)
        return {"job_id": job.id}

    def _import_one(self, conn: sqlite3.Connection, folder: Path, source_id: int, f: Path,
                    counts: dict[str, int]) -> None:
        try:
            sha = _sha256(f)
            if conn.execute("SELECT 1 FROM image WHERE sha256 = ? AND status != 'excluded'", (sha,)).fetchone():
                counts["duplicates"] += 1
                return
            width, height, thumb = inspect_image(f)
        except (OSError, ValueError, Image.DecompressionBombError, SyntaxError):
            counts["corrupted"] += 1
            return
        ext = IMAGE_EXTENSIONS[f.suffix.lower()]
        rel = f"images/{sha[:2]}/{sha}{ext}"
        target = folder / rel
        thumb_path = folder / "thumbs" / f"{sha}.jpg"
        try:
            target.parent.mkdir(parents=True, exist_ok=True)
            thumb_path.parent.mkdir(parents=True, exist_ok=True)
            if not target.exists():
                tmp = target.with_suffix(".part")
                with f.open("rb") as src, tmp.open("wb") as dst:
                    while chunk := src.read(1024 * 1024):
                        dst.write(chunk)
                os.replace(tmp, target)
            thumb.save(thumb_path, "JPEG", quality=85)
            with conn:
                existing = conn.execute("SELECT id FROM image WHERE path = ?", (rel,)).fetchone()
                if existing:  # same picture removed earlier: bring it back
                    conn.execute("UPDATE image SET status = 'ok' WHERE id = ?", (existing[0],))
                else:
                    conn.execute("INSERT INTO image (source_id, path, sha256, width, height, created_at) "
                                 "VALUES (?, ?, ?, ?, ?, ?)", (source_id, rel, sha, width, height, _now()))
            counts["imported"] += 1
        except OSError as exc:
            if getattr(exc, "errno", None) == 28:
                raise JobFailed(DISK_FULL, "the disk is full") from None
            raise JobFailed(WRITE_FAILED, "the image could not be copied into the project") from None
        except sqlite3.Error:
            raise JobFailed(WRITE_FAILED, "the project database could not be written") from None

    # ------------------------------------------------------------------ browse

    def list_images(self, params: dict[str, Any]) -> dict[str, Any]:
        current = self.projects.require_open()
        offset, limit = params.get("offset", 0), params.get("limit", 200)
        valid = all(isinstance(v, int) and not isinstance(v, bool) and v >= 0 for v in (offset, limit))
        if not valid or limit > LIST_MAX:
            raise RpcError(INVALID_PARAMS, "offset / limit out of range")
        where, args = self._filter_where(current, params.get("filter", "all"))
        base = (" FROM image i LEFT JOIN annotation a ON a.image_id = i.id AND a.kind = 'label' "
                f"WHERE {where}")
        conn = current.conn
        total = conn.execute("SELECT COUNT(*)" + base, args).fetchone()[0]
        cols = ("SELECT i.id, i.width, i.height, a.class_id, (SELECT COUNT(*) FROM annotation s "
                "WHERE s.image_id = i.id AND s.kind != 'label' AND s.review != 'rejected')")
        rows = conn.execute(cols + base + " ORDER BY i.id LIMIT ? OFFSET ?", [*args, limit, offset]).fetchall()
        return {"total": total, "items": [{"id": r[0], "width": r[1], "height": r[2], "class_id": r[3],
                                           "shapes": r[4]} for r in rows]}

    def position(self, params: dict[str, Any]) -> dict[str, Any]:
        """Where a picture sits in the list `dataset.list` returns for the same filter (0-based), so the Annotation
        Studio can open the picture double-clicked on the Dataset page. None = not in that list (removed, filtered
        out)."""
        current = self.projects.require_open()
        image_id = params.get("image_id")
        if not isinstance(image_id, int) or isinstance(image_id, bool) or image_id < 1 or set(params) - {
                "image_id", "filter"}:
            raise RpcError(INVALID_PARAMS, "image_id must be a picture id")
        where, args = self._filter_where(current, params.get("filter", "all"))
        base = (" FROM image i LEFT JOIN annotation a ON a.image_id = i.id AND a.kind = 'label' "
                f"WHERE {where}")
        conn = current.conn
        if conn.execute("SELECT 1" + base + " AND i.id = ?", [*args, image_id]).fetchone() is None:
            return {"index": None}
        return {"index": conn.execute("SELECT COUNT(*)" + base + " AND i.id < ?", [*args, image_id]).fetchone()[0]}

    @staticmethod
    def _filter_where(current: Any, flt: Any) -> tuple[str, list[Any]]:
        shapes_task = current.summary["task"] != "classification"
        has_shapes = ("EXISTS (SELECT 1 FROM annotation s WHERE s.image_id = i.id AND s.kind != 'label' "
                      "AND s.review != 'rejected')")
        where, args = "i.status = 'ok'", []
        if flt == "unlabeled":
            where += f" AND NOT {has_shapes}" if shapes_task else " AND a.class_id IS NULL"
        elif flt == "labeled":
            where += f" AND {has_shapes}" if shapes_task else " AND a.class_id IS NOT NULL"
        elif flt == "review":
            where += (" AND EXISTS (SELECT 1 FROM annotation r WHERE r.image_id = i.id AND r.origin != 'manual' "
                      "AND r.review = 'none')")
        elif isinstance(flt, int) and not isinstance(flt, bool):
            if shapes_task:
                where += " AND EXISTS (SELECT 1 FROM annotation c WHERE c.image_id = i.id AND c.class_id = ?)"
            else:
                where += " AND a.class_id = ?"
            args.append(flt)
        elif flt != "all":
            raise RpcError(INVALID_PARAMS, "unknown filter")
        return where, args

    def stats(self, _params: dict[str, Any]) -> dict[str, Any]:
        current = self.projects.require_open()
        conn = current.conn
        images = conn.execute("SELECT COUNT(*) FROM image WHERE status = 'ok'").fetchone()[0]
        if current.summary["task"] == "classification":
            per_class = conn.execute(
                "SELECT a.class_id, COUNT(*) FROM annotation a JOIN image i ON i.id = a.image_id "
                "WHERE a.kind = 'label' AND i.status = 'ok' GROUP BY a.class_id").fetchall()
            labeled = sum(c for _, c in per_class)
        else:  # objects per class; an image is labelled when it has at least one shape
            per_class = conn.execute(
                "SELECT a.class_id, COUNT(*) FROM annotation a JOIN image i ON i.id = a.image_id "
                "WHERE a.kind != 'label' AND a.review != 'rejected' AND i.status = 'ok' GROUP BY a.class_id").fetchall()
            labeled = conn.execute(
                "SELECT COUNT(DISTINCT a.image_id) FROM annotation a JOIN image i ON i.id = a.image_id "
                "WHERE a.kind != 'label' AND a.review != 'rejected' AND i.status = 'ok'").fetchone()[0]
        return {"images": images, "labeled": labeled, "unlabeled": images - labeled,
                "per_class": [{"class_id": k, "count": c} for k, c in per_class]}

    def image_file(self, params: dict[str, Any]) -> dict[str, Any]:
        """Absolute file of an image or its thumbnail, for the desktop main process only (never the page)."""
        current = self.projects.require_open()
        image_id, kind = params.get("id"), params.get("kind", "thumb")
        if not isinstance(image_id, int) or isinstance(image_id, bool) or kind not in ("thumb", "full"):
            raise RpcError(INVALID_PARAMS, "id / kind invalid")
        row = current.conn.execute("SELECT path, sha256 FROM image WHERE id = ?", (image_id,)).fetchone()
        if row is None:
            raise app_error(IMAGE_NOT_FOUND, "no such image")
        browser_ok = Path(row[0]).suffix in (".jpg", ".png", ".bmp", ".webp")  # TIFF: show the thumbnail
        rel = row[0] if kind == "full" and browser_ok else f"thumbs/{row[1]}.jpg"
        path = (current.path / rel).resolve()
        if not path.is_relative_to(current.path.resolve()) or not path.is_file():
            if kind == "thumb":  # thumbnails are a cache: fall back to the picture itself
                return self.image_file({"id": image_id, "kind": "full"})
            raise app_error(IMAGE_NOT_FOUND, "the image file is missing")
        return {"path": str(path)}

    def remove(self, params: dict[str, Any]) -> dict[str, Any]:
        """Takes images out of the dataset (status 'excluded'); files stay, so this can be undone."""
        current, _ = self.projects.require_writable()
        ids = _ids(params.get("image_ids"))
        with current.conn:
            ph = ",".join("?" * len(ids))
            taken = [r[0] for r in current.conn.execute(
                f"SELECT id FROM image WHERE status = 'ok' AND id IN ({ph})", ids)]  # noqa: S608
            current.conn.executemany("UPDATE image SET status = 'excluded' WHERE id = ?", [(i,) for i in taken])

        def set_status(status: str) -> Callable[[sqlite3.Connection], None]:
            return lambda c: c.executemany("UPDATE image SET status = ? WHERE id = ?", [(status, i) for i in taken])

        if taken:
            self._record(current.path, f"นำรูปออก {len(taken)} รูป", set_status("ok"), set_status("excluded"))
        return {"removed": len(taken)}

    # ------------------------------------------------------------------ undo / redo (BT-04.01.12)

    def _clear_history(self) -> None:
        self._undo.clear()
        self._redo.clear()
        self._history_for = None

    def _record(self, folder: Path, label: str, undo: Callable[[sqlite3.Connection], None],
                redo: Callable[[sqlite3.Connection], None]) -> None:
        if self._history_for != str(folder):
            self._clear_history()
            self._history_for = str(folder)
        self._undo.append((label, undo, redo))
        del self._undo[:-HISTORY_MAX]
        self._redo.clear()

    def history(self, _params: dict[str, Any]) -> dict[str, Any]:
        current = self.projects.require_open()
        mine = self._history_for == str(current.path)
        return {"undo": self._undo[-1][0] if mine and self._undo else None,
                "redo": self._redo[-1][0] if mine and self._redo else None}

    def _step(self, source: list[Any], target: list[Any], use_undo: bool) -> dict[str, Any]:
        current, _ = self.projects.require_writable()
        if self._history_for != str(current.path) or not source:
            raise app_error(UNDO_CONFLICT, "nothing to undo" if use_undo else "nothing to redo", reason="empty")
        label, undo, redo = source.pop()
        try:
            with current.conn:
                (undo if use_undo else redo)(current.conn)
        except sqlite3.Error:
            self._clear_history()
            raise app_error(UNDO_CONFLICT, "the change cannot be reverted any more", reason="conflict") from None
        target.append((label, undo, redo))
        return {"done": label, **self.history({})}

    def undo(self, _params: dict[str, Any]) -> dict[str, Any]:
        return self._step(self._undo, self._redo, use_undo=True)

    def redo(self, _params: dict[str, Any]) -> dict[str, Any]:
        return self._step(self._redo, self._undo, use_undo=False)

    @staticmethod
    def _class_row(conn: sqlite3.Connection, class_id: int) -> tuple[Any, ...]:
        return conn.execute("SELECT name, color, deleted, sort_order FROM class WHERE id = ?", (class_id,)).fetchone()

    @staticmethod
    def _put_class(class_id: int, row: tuple[Any, ...]) -> Callable[[sqlite3.Connection], None]:
        return lambda c: c.execute("UPDATE class SET name = ?, color = ?, deleted = ?, sort_order = ? WHERE id = ?",
                                   (*row, class_id))

    @staticmethod
    def _put_labels(mapping: dict[int, int | None]) -> Callable[[sqlite3.Connection], None]:
        def apply(c: sqlite3.Connection) -> None:
            now = _now()
            c.executemany("DELETE FROM annotation WHERE image_id = ? AND kind = 'label'", [(i,) for i in mapping])
            c.executemany("INSERT INTO annotation (image_id, class_id, kind, origin, updated_at) "
                          "VALUES (?, ?, 'label', 'manual', ?)",
                          [(i, k, now) for i, k in mapping.items() if k is not None])
        return apply

    # ------------------------------------------------------------------ classes (BT-04.03.10)

    def classes(self, _params: dict[str, Any]) -> dict[str, Any]:
        conn = self.projects.require_open().conn
        rows = conn.execute("SELECT id, name, color, sort_order FROM class WHERE deleted = 0 "
                            "ORDER BY sort_order, id").fetchall()
        return {"classes": [{"id": r[0], "name": r[1], "color": r[2]} for r in rows]}

    def create_class(self, params: dict[str, Any]) -> dict[str, Any]:
        current, _ = self.projects.require_writable()
        name = class_name(params.get("name"))
        conn = current.conn
        with conn:
            rows = conn.execute("SELECT id, name, deleted FROM class").fetchall()
            if sum(1 for r in rows if not r[2]) >= CLASS_MAX:
                raise app_error(CLASS_NAME_INVALID, "too many classes", max_classes=CLASS_MAX)
            same = [r for r in rows if r[1].casefold() == name.casefold()]
            if any(not r[2] for r in same):
                raise app_error(CLASS_EXISTS, "a class with this name exists")
            color = params.get("color") or PALETTE[len([r for r in rows if not r[2]]) % len(PALETTE)]
            if not isinstance(color, str) or not _COLOR.match(color):
                raise RpcError(INVALID_PARAMS, "color must be #RRGGBB")
            order = conn.execute("SELECT COALESCE(MAX(sort_order), 0) + 1 FROM class").fetchone()[0]
            prior = self._class_row(conn, same[0][0]) if same else None
            if same:  # a deleted class with this name: bring it back (names are unique in the schema)
                class_id = same[0][0]
                conn.execute("UPDATE class SET name = ?, color = ?, deleted = 0, sort_order = ? WHERE id = ?",
                             (name, color, order, class_id))
            else:
                class_id = conn.execute("INSERT INTO class (name, color, sort_order) VALUES (?, ?, ?)",
                                        (name, color, order)).lastrowid
            after = self._class_row(conn, class_id)
        before = prior or (after[0], after[1], 1, after[3])  # undo of a new class = deleted
        self._record(current.path, f"เพิ่ม Class {name}", self._put_class(class_id, before),
                     self._put_class(class_id, after))
        return {"id": class_id, "name": name, "color": color}

    def update_class(self, params: dict[str, Any]) -> dict[str, Any]:
        current, _ = self.projects.require_writable()
        class_id = params.get("id")
        if not isinstance(class_id, int) or isinstance(class_id, bool):
            raise RpcError(INVALID_PARAMS, "id must be an integer")
        conn = current.conn
        with conn:
            row = conn.execute("SELECT name, color FROM class WHERE id = ? AND deleted = 0", (class_id,)).fetchone()
            if row is None:
                raise app_error(CLASS_NOT_FOUND, "no such class")
            name, color = row
            if "name" in params:
                name = class_name(params["name"])
                clash = conn.execute("SELECT id, deleted FROM class WHERE lower(name) = lower(?) AND id != ?",
                                     (name, class_id)).fetchone()
                if clash and not clash[1]:
                    raise app_error(CLASS_EXISTS, "a class with this name exists")
                if clash:  # free the name held by a deleted class
                    conn.execute("UPDATE class SET name = name || ' #' || id WHERE id = ?", (clash[0],))
            if "color" in params:
                color = params["color"]
                if not isinstance(color, str) or not _COLOR.match(color):
                    raise RpcError(INVALID_PARAMS, "color must be #RRGGBB")
            before = self._class_row(conn, class_id)
            conn.execute("UPDATE class SET name = ?, color = ? WHERE id = ?", (name, color, class_id))
            after = self._class_row(conn, class_id)
        self._record(current.path, f"แก้ Class {name}", self._put_class(class_id, before),
                     self._put_class(class_id, after))
        return {"id": class_id, "name": name, "color": color}

    def delete_class(self, params: dict[str, Any]) -> dict[str, Any]:
        """Deletes a class and the labels that use it (the images stay)."""
        current, _ = self.projects.require_writable()
        class_id = params.get("id")
        if not isinstance(class_id, int) or isinstance(class_id, bool):
            raise RpcError(INVALID_PARAMS, "id must be an integer")
        conn = current.conn
        with conn:
            before = self._class_row(conn, class_id)
            if conn.execute("UPDATE class SET deleted = 1 WHERE id = ? AND deleted = 0", (class_id,)).rowcount != 1:
                raise app_error(CLASS_NOT_FOUND, "no such class")
            labelled = [r[0] for r in conn.execute(
                "SELECT image_id FROM annotation WHERE class_id = ? AND kind = 'label'", (class_id,))]
            removed = conn.execute("DELETE FROM annotation WHERE class_id = ? AND kind = 'label'", (class_id,)).rowcount
        restore_class, restore_labels = self._put_class(class_id, before), self._put_labels(
            dict.fromkeys(labelled, class_id))
        drop_labels = self._put_labels(dict.fromkeys(labelled))

        def undo(c: sqlite3.Connection) -> None:
            restore_class(c)
            restore_labels(c)

        def redo(c: sqlite3.Connection) -> None:
            drop_labels(c)
            c.execute("UPDATE class SET deleted = 1 WHERE id = ?", (class_id,))

        self._record(current.path, f"ลบ Class {before[0]}", undo, redo)
        return {"deleted": True, "labels_removed": removed}

    # ------------------------------------------------------------------ labels (BT-04.04 Image Classification)

    def set_label(self, params: dict[str, Any]) -> dict[str, Any]:
        current, _ = self.projects.require_writable()
        if current.summary["task"] != "classification":
            raise app_error(TASK_NOT_READY, "labelling for this project task is not available yet",
                            task=current.summary["task"])
        ids = _ids(params.get("image_ids"))
        class_id = params.get("class_id")
        if class_id is not None and (not isinstance(class_id, int) or isinstance(class_id, bool)):
            raise RpcError(INVALID_PARAMS, "class_id must be an integer or null")
        conn = current.conn
        now = _now()
        with conn:
            if class_id is not None and not conn.execute(
                    "SELECT 1 FROM class WHERE id = ? AND deleted = 0", (class_id,)).fetchone():
                raise app_error(CLASS_NOT_FOUND, "no such class")
            known = {r[0] for r in conn.execute(
                f"SELECT id FROM image WHERE status = 'ok' AND id IN ({','.join('?' * len(ids))})", ids)}  # noqa: S608
            if len(known) != len(ids):
                raise app_error(IMAGE_NOT_FOUND, "some images are not in the dataset")
            previous: dict[int, int | None] = dict.fromkeys(ids)
            previous.update(dict(conn.execute(
                f"SELECT image_id, class_id FROM annotation WHERE kind = 'label' AND image_id IN "  # noqa: S608
                f"({','.join('?' * len(ids))})", ids).fetchall()))
            conn.executemany("DELETE FROM annotation WHERE image_id = ? AND kind = 'label'", [(i,) for i in ids])
            if class_id is not None:
                conn.executemany("INSERT INTO annotation (image_id, class_id, kind, origin, updated_at) "
                                 "VALUES (?, ?, 'label', 'manual', ?)", [(i, class_id, now) for i in ids])
        label = f"ติดป้าย {len(ids)} รูป" if class_id is not None else f"ล้างป้าย {len(ids)} รูป"
        self._record(current.path, label, self._put_labels(previous), self._put_labels(dict.fromkeys(ids, class_id)))
        return {"updated": len(ids)}

    def handlers(self) -> dict[str, Callable[[dict[str, Any]], Any]]:
        return {"history.state": self.history, "history.undo": self.undo, "history.redo": self.redo,
                "dataset.import": self.import_images, "dataset.list": self.list_images,
                "dataset.position": self.position,
                "dataset.stats": self.stats,
                "dataset.imageFile": self.image_file, "dataset.remove": self.remove,
                "class.list": self.classes, "class.create": self.create_class, "class.update": self.update_class,
                "class.delete": self.delete_class, "annotation.setLabel": self.set_label}
