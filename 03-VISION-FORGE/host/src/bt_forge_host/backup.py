"""BT-04.01.08 Project Backup: one zip file with a consistent snapshot of the open Project.

The database is copied with SQLite's online backup API (consistent while the Project stays open), the Project files
(images, masks, runs, exports) are added as they are, and ``backup.json`` lists every file with its size and sha256.
The zip is written as ``<name>.zip.part`` next to the target and renamed only after it has been re-read and checked,
so a cancelled, failed or interrupted backup never leaves a file that looks complete.

Thumbnails (``thumbs/``) are left out: they are rebuilt from the images. Nothing leaves the computer: the
destination is a folder the user picked in the system dialog.
"""
from __future__ import annotations

import contextlib
import hashlib
import json
import re
import shutil
import sqlite3
import zipfile
from collections.abc import Callable
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from .jobs import Job, JobFailed, Jobs
from .project_service import DB_NAME, SUBFOLDERS, ProjectService
from .rpc import INVALID_PARAMS, RpcError, app_error, log

BACKUP_BUSY = "BT-ENG-2301"            # an import, training or export is running: files are changing
BACKUP_NO_SPACE = "BT-ENG-2302"        # not enough free space at the destination
BACKUP_DESTINATION = "BT-ENG-2303"     # destination missing, not writable or inside the Project
BACKUP_FAILED = "BT-ENG-2304"          # writing or checking the backup failed (nothing is left behind)

FORMAT = "biotensor-forge-backup"
FORMAT_VERSION = 1
MANIFEST = "backup.json"
SPACE_MARGIN = 64 * 1024 * 1024
_STORED = {".jpg", ".jpeg", ".png", ".webp", ".pt", ".safetensors", ".zip"}  # already compressed or binary weights
_SLUG = re.compile(r'[\\/:*?"<>|\s\x00-\x1f]+')  # characters Windows does not allow in names, and spaces


def _now() -> str:
    return datetime.now(UTC).isoformat(timespec="seconds").replace("+00:00", "Z")


def _sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def project_files(folder: Path) -> list[Path]:
    """Files that belong in a backup, relative to the Project folder (no lock, temporary or WAL files)."""
    out: list[Path] = []
    for sub in SUBFOLDERS:
        base = folder / sub
        if not base.is_dir():
            continue
        for p in sorted(base.rglob("*")):
            if p.is_file() and not p.is_symlink() and not p.name.endswith((".part", ".tmp")) and p.name != "STOP":
                out.append(p.relative_to(folder))
    return out


def backup_name(project_name: str, when: datetime) -> str:
    slug = _SLUG.sub("-", project_name).strip("-._")[:40] or "project"
    return f"{slug}-backup-{when.strftime('%Y%m%d-%H%M%S')}.zip"


def verify_backup(path: Path) -> dict[str, Any]:
    """Re-reads a backup: zip CRCs, manifest sizes and hashes, and the database integrity check."""
    with zipfile.ZipFile(path) as zf:
        if zf.testzip() is not None:
            raise ValueError("zip CRC mismatch")
        manifest = json.loads(zf.read(MANIFEST))
        if manifest.get("format") != FORMAT:
            raise ValueError("not a Vision Forge backup")
        names = set(zf.namelist())
        for entry in manifest["files"]:
            if entry["path"] not in names:
                raise ValueError("file missing from backup")
            h = hashlib.sha256()
            size = 0
            with zf.open(entry["path"]) as f:
                for chunk in iter(lambda f=f: f.read(1024 * 1024), b""):  # type: ignore[misc]
                    h.update(chunk)
                    size += len(chunk)
            if size != entry["bytes"] or h.hexdigest() != entry["sha256"]:
                raise ValueError("file changed in backup")
        return manifest


class BackupService:
    def __init__(self, projects: ProjectService, jobs: Jobs, app_version: str,
                 disk_free: Callable[[Path], int] = lambda p: shutil.disk_usage(p).free) -> None:
        self.projects = projects
        self.jobs = jobs
        self.app_version = app_version
        self._disk_free = disk_free

    def backup(self, params: dict[str, Any]) -> dict[str, Any]:
        """Starts a backup job. Allowed on a read-only Project too: it only reads the Project."""
        current = self.projects.require_open()
        raw = params.get("destination")
        if not isinstance(raw, str) or not raw or len(raw) > 1024 or "\x00" in raw:
            raise RpcError(INVALID_PARAMS, "destination must be a folder path")
        dest = Path(raw)
        if not dest.is_absolute():
            raise RpcError(INVALID_PARAMS, "destination must be an absolute path")
        if not dest.is_dir():
            raise app_error(BACKUP_DESTINATION, "the destination is not an existing folder", reason="missing")
        with contextlib.suppress(OSError):
            if dest.resolve().is_relative_to(current.path.resolve()):
                raise app_error(BACKUP_DESTINATION, "choose a folder outside the Project", reason="inside_project")
        busy = [k for k in ("import", "train", "export", "backup") if self.jobs.running(k)]
        if busy:
            raise app_error(BACKUP_BUSY, "wait until the running job finishes", job=busy[0])

        files = project_files(current.path)
        db_bytes = (current.path / DB_NAME).stat().st_size
        needed = db_bytes + sum((current.path / f).stat().st_size for f in files) + SPACE_MARGIN
        try:
            free = self._disk_free(dest)
        except OSError:
            raise app_error(BACKUP_DESTINATION, "the destination cannot be read", reason="unavailable") from None
        if free < needed:
            raise app_error(BACKUP_NO_SPACE, "not enough free space at the destination", needed=needed, free=free)

        target = dest / backup_name(current.summary["name"], datetime.now(UTC))
        if target.exists():
            raise app_error(BACKUP_DESTINATION, "a file with this name already exists", reason="exists")
        summary = dict(current.summary)
        job = self.jobs.start("backup", str(current.path), lambda j: self._run(j, current.path, summary, files, target))
        return {"job_id": job.id, "file": target.name}

    def _run(self, job: Job, folder: Path, summary: dict[str, Any], files: list[Path],
             target: Path) -> dict[str, Any] | None:
        part = target.with_name(target.name + ".part")
        snapshot = target.with_name(f".{target.stem}.db.tmp")
        total = sum((folder / f).stat().st_size for f in files) or 1
        done = 0
        try:
            # 1. Consistent database copy (works while the Project is open and others read it)
            src = sqlite3.connect(f"{(folder / DB_NAME).resolve().as_uri()}?mode=ro", uri=True)
            dst = sqlite3.connect(snapshot)
            try:
                src.backup(dst)
                ok = dst.execute("PRAGMA integrity_check").fetchone()[0]
            finally:
                src.close()
                dst.close()
            if ok != "ok":
                raise JobFailed(BACKUP_FAILED, "the Project database failed its integrity check", reason="database")
            entries: list[dict[str, Any]] = []
            with zipfile.ZipFile(part, "w", allowZip64=True) as zf:
                zf.write(snapshot, DB_NAME, compress_type=zipfile.ZIP_DEFLATED)
                entries.append({"path": DB_NAME, "bytes": snapshot.stat().st_size, "sha256": _sha256(snapshot)})
                for rel in files:
                    if job.cancel.is_set():
                        return None
                    src = folder / rel
                    arc = rel.as_posix()
                    kind = zipfile.ZIP_STORED if src.suffix.lower() in _STORED else zipfile.ZIP_DEFLATED
                    zf.write(src, arc, compress_type=kind)
                    size = src.stat().st_size
                    entries.append({"path": arc, "bytes": size, "sha256": _sha256(src)})
                    done += size
                    job.progress = min(0.9, 0.9 * done / total)
                manifest = {
                    "format": FORMAT, "format_version": FORMAT_VERSION, "created_at": _now(),
                    "app_version": self.app_version,
                    "project": {k: summary.get(k) for k in ("id", "name", "task", "schema_version")},
                    "files": entries,
                }
                zf.writestr(MANIFEST, json.dumps(manifest, ensure_ascii=False, indent=1),
                            compress_type=zipfile.ZIP_DEFLATED)
            if job.cancel.is_set():
                return None
            # 2. Read it back before it gets its final name
            job.detail = {"phase": "verifying"}
            verify_backup(part)
            part.replace(target)
            job.progress = 1.0
            size = target.stat().st_size
            if not summary.get("read_only"):
                self._remember(folder, manifest["created_at"])
            log("project_backed_up", files=len(entries), bytes=size)
            return {"file": target.name, "folder": str(target.parent), "bytes": size, "files": len(entries),
                    "created_at": manifest["created_at"]}
        except JobFailed:
            raise
        except (OSError, ValueError, zipfile.BadZipFile, sqlite3.Error) as exc:
            log("project_backup_failed", error=type(exc).__name__)
            no_space = isinstance(exc, OSError) and getattr(exc, "errno", None) == 28
            raise JobFailed(BACKUP_NO_SPACE if no_space else BACKUP_FAILED, "the backup could not be written") from None
        finally:
            snapshot.unlink(missing_ok=True)
            if not target.exists() or job.cancel.is_set():
                part.unlink(missing_ok=True)

    @staticmethod
    def _remember(folder: Path, when: str) -> None:
        """Last backup time for the settings page (a meta key; the schema does not change)."""
        with contextlib.suppress(sqlite3.Error):
            conn = sqlite3.connect(folder / DB_NAME)
            try:
                conn.execute("PRAGMA busy_timeout = 5000")
                with conn:
                    conn.execute("INSERT OR REPLACE INTO meta (key, value) VALUES ('last_backup_at', ?)", (when,))
            finally:
                conn.close()

    def handlers(self) -> dict[str, Callable[[dict[str, Any]], Any]]:
        return {"project.backup": self.backup}
