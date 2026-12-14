"""BT-04.01.08 Project Backup and BT-04.01.09 Import / Export Project.

One zip format serves both: a backup is also the file used to move a Project to another computer, and importing
it (restore) makes a new Project folder from it. Importing checks everything before anything is written: format
and version, safe entry names (no absolute paths, no "..", only Project folders), sizes against free space and
compression ratio (zip bombs), every file's sha256 while it is extracted, and finally that the database opens as
a Vision Forge Project. Extraction goes to a hidden staging folder that is renamed only at the end.

Backup: one zip file with a consistent snapshot of the open Project.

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
import uuid
import zipfile
from collections.abc import Callable
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from .jobs import Job, JobFailed, Jobs
from .project_service import (
    ALREADY_EXISTS,
    DB_NAME,
    PATH_TOO_LONG,
    PROJECT_PATH_MAX,
    SUBFOLDERS,
    ProjectService,
    validate_name,
)
from .rpc import INVALID_PARAMS, RpcError, app_error, log

BACKUP_BUSY = "BT-ENG-2301"            # an import, training or export is running: files are changing
BACKUP_NO_SPACE = "BT-ENG-2302"        # not enough free space at the destination
BACKUP_DESTINATION = "BT-ENG-2303"     # destination missing, not writable or inside the Project
BACKUP_FAILED = "BT-ENG-2304"          # writing or checking the backup failed (nothing is left behind)
IMPORT_INVALID = "BT-ENG-2305"         # not a Vision Forge project file, damaged, unsafe or from a newer format
IMPORT_FAILED = "BT-ENG-2306"          # extraction failed (nothing is left behind)

MAX_ENTRIES = 1_000_000
MAX_RATIO = 200                        # uncompressed / compressed per entry; real images and weights stay far below
ARCHIVE_MAX_BYTES = 1024**4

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


def _safe_entry(name: str) -> bool:
    """project.db, backup.json or a file inside one of the Project folders; nothing that could leave the target."""
    if name in (DB_NAME, MANIFEST):
        return True
    if not name or "\\" in name or ":" in name or name.startswith("/") or "\x00" in name:
        return False
    parts = name.split("/")
    return len(parts) >= 2 and parts[0] in SUBFOLDERS and all(p not in ("", ".", "..") for p in parts)


def read_archive(path: Path) -> tuple[dict[str, Any], int]:
    """Checks a project file without extracting it. Returns the manifest and the bytes it will need."""
    try:
        with zipfile.ZipFile(path) as zf:
            infos = zf.infolist()
            if len(infos) > MAX_ENTRIES or MANIFEST not in zf.namelist():
                raise ValueError("not a project file")
            info = zf.getinfo(MANIFEST)
            if info.file_size > 64 * 1024 * 1024:
                raise ValueError("manifest too large")
            manifest = json.loads(zf.read(MANIFEST))
            if manifest.get("format") != FORMAT:
                raise ValueError("not a project file")
            if not isinstance(manifest.get("format_version"), int) or manifest["format_version"] > FORMAT_VERSION:
                raise ValueError("newer format")
            files = manifest.get("files")
            if not isinstance(files, list) or not any(isinstance(f, dict) and f.get("path") == DB_NAME for f in files):
                raise ValueError("no database")
            by_name = {i.filename: i for i in infos}
            listed = set()
            total = 0
            for f in files:
                name = f.get("path") if isinstance(f, dict) else None
                if not isinstance(name, str) or not _safe_entry(name) or name in listed or name == MANIFEST:
                    raise ValueError("unsafe entry")
                zi = by_name.get(name)
                if zi is None or zi.is_dir() or zi.file_size != f.get("bytes") or not isinstance(f.get("sha256"), str):
                    raise ValueError("entry does not match manifest")
                if zi.file_size > 0 and zi.file_size > MAX_RATIO * max(zi.compress_size, 1):
                    raise ValueError("suspicious compression")
                listed.add(name)
                total += zi.file_size
            extra = set(by_name) - listed - {MANIFEST}
            if any(not by_name[n].is_dir() for n in extra):
                raise ValueError("files not in manifest")
            return manifest, total
    except (OSError, ValueError, KeyError, TypeError, zipfile.BadZipFile, json.JSONDecodeError) as exc:
        reason = "newer_format" if str(exc) == "newer format" else "invalid"
        raise app_error(IMPORT_INVALID, "this file is not a usable Vision Forge project file", reason=reason) from None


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

    # ------------------------------------------------------------------ import (BT-04.01.09)

    def import_project(self, params: dict[str, Any]) -> dict[str, Any]:
        """Makes a new Project folder from a project file (backup / export). The open Project is not touched."""
        raw = params.get("archive")
        if not isinstance(raw, str) or not raw or len(raw) > 1024 or "\x00" in raw or not Path(raw).is_absolute():
            raise RpcError(INVALID_PARAMS, "archive must be an absolute file path")
        archive = Path(raw)
        if archive.suffix.lower() != ".zip" or not archive.is_file():
            raise app_error(IMPORT_INVALID, "choose a Vision Forge project file (.zip)", reason="missing")
        if archive.stat().st_size > ARCHIVE_MAX_BYTES:
            raise app_error(IMPORT_INVALID, "the file is too large", reason="too_large")
        parent = self.projects._parent(params.get("location"))
        if self.jobs.running("project_import"):
            raise app_error(BACKUP_BUSY, "another import is running", job="project_import")
        manifest, needed = read_archive(archive)
        try:
            free = self._disk_free(parent)
        except OSError:
            raise app_error(BACKUP_DESTINATION, "the location cannot be read", reason="unavailable") from None
        if free < needed + SPACE_MARGIN:
            raise app_error(BACKUP_NO_SPACE, "not enough free space for this project", needed=needed + SPACE_MARGIN,
                            free=free)
        try:
            base = validate_name((manifest.get("project") or {}).get("name"))
        except RpcError:
            base = "Imported project"
        target = parent / base
        n = 2
        while target.exists():
            target = parent / f"{base} ({n})"
            n += 1
        if len(str(target)) > PROJECT_PATH_MAX:
            raise app_error(PATH_TOO_LONG, "the project path is too long", max_length=PROJECT_PATH_MAX)
        job = self.jobs.start("project_import", "", lambda j: self._extract(j, archive, manifest, needed, target))
        return {"job_id": job.id, "name": target.name}

    def _extract(self, job: Job, archive: Path, manifest: dict[str, Any], needed: int,
                 target: Path) -> dict[str, Any] | None:
        staging = target.parent / f".{uuid.uuid4()}.importing"
        done = 0
        try:
            staging.mkdir()
            for sub in SUBFOLDERS:
                (staging / sub).mkdir()
            with zipfile.ZipFile(archive) as zf:
                for entry in manifest["files"]:
                    if job.cancel.is_set():
                        return None
                    out = staging.joinpath(*entry["path"].split("/"))
                    if not out.resolve().is_relative_to(staging.resolve()):
                        raise ValueError("unsafe entry")
                    out.parent.mkdir(parents=True, exist_ok=True)
                    h = hashlib.sha256()
                    size = 0
                    with zf.open(entry["path"]) as src, out.open("xb") as dst:
                        for chunk in iter(lambda src=src: src.read(1024 * 1024), b""):  # type: ignore[misc]
                            size += len(chunk)
                            if size > entry["bytes"]:
                                raise ValueError("entry larger than declared")
                            h.update(chunk)
                            dst.write(chunk)
                    if size != entry["bytes"] or h.hexdigest() != entry["sha256"]:
                        raise ValueError("entry changed")
                    done += size
                    job.progress = min(0.95, 0.95 * done / max(needed, 1))
            try:
                info = self.projects._inspect(staging / DB_NAME)
            except RpcError:
                raise ValueError("database is not a project") from None
            try:
                staging.rename(target)
            except FileExistsError:
                raise JobFailed(ALREADY_EXISTS, "a folder with this name appeared meanwhile") from None
            log("project_imported", files=len(manifest["files"]), bytes=done)
            return {"path": str(target), "name": info["name"], "folder": target.name, "task": info["task"]}
        except JobFailed:
            raise
        except (ValueError, KeyError, zipfile.BadZipFile) as exc:
            log("project_import_failed", error=type(exc).__name__)
            raise JobFailed(IMPORT_INVALID, "the project file is damaged or unsafe", reason="damaged") from None
        except OSError as exc:
            log("project_import_failed", error=type(exc).__name__)
            no_space = getattr(exc, "errno", None) == 28
            code = BACKUP_NO_SPACE if no_space else IMPORT_FAILED
            raise JobFailed(code, "the project could not be written") from None
        finally:
            if staging.exists():
                shutil.rmtree(staging, ignore_errors=True)

    def handlers(self) -> dict[str, Callable[[dict[str, Any]], Any]]:
        return {"project.backup": self.backup, "project.import": self.import_project}
