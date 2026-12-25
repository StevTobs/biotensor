"""Vision Forge Projects (BT-04.01.04 Create, BT-04.01.05 Open, BT-04.01.06 Recent Projects).

A Project is a folder on the customer's computer (00-MASTER/architecture/DATABASE_SCHEMA.md §2):

    <Project>/
    ├── project.db   SQLite (schema in migrations/, identical to the approved reference)
    ├── images/  masks/  runs/  exports/

Creation is all-or-nothing: everything is built in a hidden sibling folder, then renamed into place in one
step, so a crash or a full disk never leaves a half-made Project under the user's chosen name.
Opening checks the format, integrity and schema version before anything is shown. One Project is open at a
time; editing takes a lock (project_lock.py). An expired licence (D-03) or a Project made by a newer app
(DATABASE_SCHEMA.md) opens read-only.
Nothing about a Project is sent anywhere: this module only touches the local disk.
"""
from __future__ import annotations

import contextlib
import errno
import os
import shutil
import sqlite3
import unicodedata
import uuid
from collections.abc import Callable
from datetime import UTC, datetime
from importlib import resources
from pathlib import Path
from typing import Any, NamedTuple

from bt_license_client import LicenseStatus

from .project_lock import LockBusy, LockedByOther, ProjectLock
from .project_paths import unsafe_stored_paths
from .recent_projects import RecentProjects
from .rpc import INVALID_PARAMS, RpcError, app_error, log

SCHEMA_VERSION = 1
PROJECT_FORMAT = "biotensor-forge-project"
DB_NAME = "project.db"
SUBFOLDERS = ("images", "masks", "runs", "exports")

NAME_MAX = 80
# Room for the deepest file a Project will hold (runs/<uuid>/checkpoint-...) inside Windows' 260-character limit.
PROJECT_PATH_MAX = 180
MIN_FREE_BYTES = 200 * 1024 * 1024

# Project task -> licence feature key (catalog entitlements.v1.json)
TASK_FEATURES = {
    "classification": "forge.task.classification",
    "detection": "forge.task.detection",
    "instance-segmentation": "forge.task.segmentation",
}

# Engine-side codes, 2xxx = Projects
INVALID_NAME = "BT-ENG-2001"
ALREADY_EXISTS = "BT-ENG-2002"
LOCATION_UNAVAILABLE = "BT-ENG-2003"
DISK_FULL = "BT-ENG-2004"
PATH_TOO_LONG = "BT-ENG-2005"
TASK_NOT_LICENSED = "BT-ENG-2006"
LICENSE_READ_ONLY = "BT-ENG-2007"
WRITE_FAILED = "BT-ENG-2008"
NOT_A_PROJECT = "BT-ENG-2009"
IN_USE = "BT-ENG-2010"
DAMAGED = "BT-ENG-2011"
TASK_LOCKED = "BT-ENG-2012"        # the task cannot change once the project has annotations or training runs
NO_OPEN_PROJECT = "BT-ENG-2013"
PROJECT_READ_ONLY = "BT-ENG-2014"  # the open project is read-only (read_only_reason)
MIGRATION_FAILED = "BT-ENG-2015"   # BT-06.03.13: the project could not be upgraded to this app's schema
ROLLBACK_UNAVAILABLE = "BT-ENG-2016"  # BT-06.03.12: no usable pre-upgrade copy to go back to
INTERRUPTED = "BT-ENG-2207"        # a training run was cut off by a crash or power loss (crash recovery)

SIZE_SCAN_MAX_FILES = 200_000      # the size shown in settings stops counting after this many files

_FORBIDDEN_CHARS = set('<>:"/\\|?*')
_RESERVED = {"CON", "PRN", "AUX", "NUL", *(f"COM{i}" for i in range(1, 10)), *(f"LPT{i}" for i in range(1, 10))}


class OpenProject(NamedTuple):
    path: Path
    conn: sqlite3.Connection
    lock: ProjectLock | None
    summary: dict[str, Any]


class DiskUsage(NamedTuple):
    total: int
    used: int
    free: int


def _now() -> str:
    return datetime.now(UTC).isoformat(timespec="seconds").replace("+00:00", "Z")


def migration_sql(version: int) -> str:
    """The SQL that brings a Project database from schema ``version - 1`` to ``version`` (0001 = the whole schema).

    Files are ``migrations/<NNNN>_<what>.sql``; there is exactly one per version.
    """
    prefix = f"{version:04d}_"
    found = [e for e in resources.files("bt_forge_host.migrations").iterdir()
             if e.name.startswith(prefix) and e.name.endswith(".sql")]
    if len(found) != 1:
        raise FileNotFoundError(f"migration {version} is missing or duplicated")
    return found[0].read_text("utf-8")


def migration_backup_name(from_version: int) -> str:
    return f"{DB_NAME}.schema-v{from_version}.bak"


def _rollback_keep_name() -> str:
    """Where the current database is kept when a Project is rolled back (never matches *.schema-v<N>.bak)."""
    return f"{DB_NAME}.before-rollback-{datetime.now(UTC).strftime('%Y%m%dT%H%M%SZ')}.bak"


def validate_name(raw: Any) -> str:
    """Returns the Project name to use, which is also its folder name; raises BT-ENG-2001 otherwise."""
    if not isinstance(raw, str):
        raise RpcError(INVALID_PARAMS, "name must be a string")
    name = unicodedata.normalize("NFC", raw).strip()
    reason = None
    if not name:
        reason = "empty"
    elif len(name) > NAME_MAX:
        reason = "too_long"
    elif any(ord(c) < 32 or ord(c) == 127 for c in name) or any(c in _FORBIDDEN_CHARS for c in name):
        reason = "forbidden_character"
    elif name.endswith(".") or name in {".", ".."}:
        reason = "trailing_dot"
    elif name.split(".")[0].strip().upper() in _RESERVED:
        reason = "reserved"
    if reason:
        raise app_error(INVALID_NAME, f"invalid project name ({reason})", reason=reason, max_length=NAME_MAX)
    return name


class ProjectService:
    def __init__(self, app_version: str, license_status: Callable[[], LicenseStatus | None],
                 disk_usage: Callable[[Path], DiskUsage] = shutil.disk_usage,  # type: ignore[assignment]
                 min_free_bytes: int = MIN_FREE_BYTES, recent: RecentProjects | None = None):
        """license_status returns None when this build has no licence configuration."""
        self.app_version = app_version
        self._license_status = license_status
        self._disk_usage = disk_usage
        self.min_free_bytes = min_free_bytes
        self._open: OpenProject | None = None
        self.recent = recent
        # Called with the project folder just before it closes (jobs on it must stop first).
        self.before_close: list[Callable[[Path], None]] = []

    # ------------------------------------------------------------------ checks

    def _check_licence(self, task: str) -> None:
        st = self._license_status()
        if st is None or not st.state.usable:
            raise app_error(LICENSE_READ_ONLY, "the licence does not allow creating projects now",
                            state=None if st is None else st.state.value)
        feature = TASK_FEATURES[task]
        if not st.has(feature):
            raise app_error(TASK_NOT_LICENSED, "this licence does not include the project task",
                            feature=feature)

    def _parent(self, raw: Any) -> Path:
        if not isinstance(raw, str) or not raw or len(raw) > 1024 or "\x00" in raw:
            raise RpcError(INVALID_PARAMS, "location must be a path")
        parent = Path(raw)
        if not parent.is_absolute():
            raise RpcError(INVALID_PARAMS, "location must be an absolute path")
        if not parent.is_dir():
            raise app_error(LOCATION_UNAVAILABLE, "the location is not an existing folder", reason="missing")
        return parent

    def _check_space(self, parent: Path) -> None:
        try:
            free = self._disk_usage(parent).free
        except OSError:
            raise app_error(LOCATION_UNAVAILABLE, "the location cannot be read", reason="unreadable") from None
        if free < self.min_free_bytes:
            raise app_error(DISK_FULL, "not enough free disk space", free=free, required=self.min_free_bytes)

    # ------------------------------------------------------------------ RPC methods

    def create(self, params: dict[str, Any]) -> dict[str, Any]:
        task = params.get("task")
        if task not in TASK_FEATURES:
            raise RpcError(INVALID_PARAMS, "unknown project task")
        name = validate_name(params.get("name"))
        parent = self._parent(params.get("location"))
        self._check_licence(task)

        target = parent / name
        if len(str(target)) > PROJECT_PATH_MAX:
            raise app_error(PATH_TOO_LONG, "the project path is too long", max_length=PROJECT_PATH_MAX)
        if target.exists():
            raise app_error(ALREADY_EXISTS, "a file or folder with this name already exists")
        self._check_space(parent)

        project_id = str(uuid.uuid4())
        created_at = _now()
        staging = parent / f".{project_id}.creating"
        try:
            staging.mkdir()
        except PermissionError:
            raise app_error(LOCATION_UNAVAILABLE, "no permission to write in this location",
                            reason="permission") from None
        except OSError as exc:
            raise self._os_error(exc) from None
        try:
            for sub in SUBFOLDERS:
                (staging / sub).mkdir()
            self._write_database(staging / DB_NAME, project_id, name, task, created_at)
            try:
                staging.rename(target)
            except FileExistsError:
                raise app_error(ALREADY_EXISTS, "a file or folder with this name already exists") from None
            except OSError as exc:
                taken = exc.errno in (errno.EEXIST, errno.ENOTEMPTY) or getattr(exc, "winerror", None) in (5, 183)
                if taken and target.exists():
                    raise app_error(ALREADY_EXISTS, "a file or folder with this name already exists") from None
                raise
        except RpcError:
            shutil.rmtree(staging, ignore_errors=True)
            raise
        except (OSError, sqlite3.Error) as exc:
            shutil.rmtree(staging, ignore_errors=True)
            raise self._os_error(exc) from None

        log("project_created", task=task, schema_version=SCHEMA_VERSION)
        return {"id": project_id, "name": name, "task": task, "path": str(target), "created_at": created_at,
                "schema_version": SCHEMA_VERSION}

    def _os_error(self, exc: Exception) -> RpcError:
        disk_full = (isinstance(exc, OSError) and exc.errno == errno.ENOSPC) or (
            isinstance(exc, sqlite3.OperationalError) and "full" in str(exc).lower())
        if disk_full:
            return app_error(DISK_FULL, "the disk became full while creating the project")
        if isinstance(exc, PermissionError):
            return app_error(LOCATION_UNAVAILABLE, "no permission to write in this location", reason="permission")
        log("project_create_failed", error=type(exc).__name__)
        return app_error(WRITE_FAILED, "the project could not be written")

    def _write_database(self, path: Path, project_id: str, name: str, task: str, created_at: str) -> None:
        conn = sqlite3.connect(path, isolation_level=None)
        try:
            conn.execute("PRAGMA foreign_keys = ON")
            conn.execute("BEGIN")
            for version in range(1, SCHEMA_VERSION + 1):
                for statement in _statements(migration_sql(version)):
                    conn.execute(statement)
            conn.executemany("INSERT INTO meta (key, value) VALUES (?, ?)", [
                ("format", PROJECT_FORMAT),
                ("schema_version", str(SCHEMA_VERSION)),
                ("project_id", project_id),
                ("created_with_app_version", self.app_version),
            ])
            conn.execute("INSERT INTO project (id, name, task, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
                         (project_id, name, task, created_at, created_at))
            conn.execute("COMMIT")
            # WAL after the schema exists: the file is complete on disk before the folder is renamed.
            conn.execute("PRAGMA journal_mode = WAL")
        except BaseException:
            if conn.in_transaction:
                conn.execute("ROLLBACK")
            raise
        finally:
            conn.close()

    # ------------------------------------------------------------------ open / close (BT-04.01.05)

    def open(self, params: dict[str, Any]) -> dict[str, Any]:
        raw = params.get("path")
        if not isinstance(raw, str) or not raw or len(raw) > 1024 or "\x00" in raw:
            raise RpcError(INVALID_PARAMS, "path must be a folder path")
        folder = Path(raw)
        if not folder.is_absolute():
            raise RpcError(INVALID_PARAMS, "path must be absolute")
        if not folder.is_dir():
            raise app_error(LOCATION_UNAVAILABLE, "the project folder does not exist", reason="missing")
        db = folder / DB_NAME
        if not db.is_file():
            raise app_error(NOT_A_PROJECT, "this folder is not a Vision Forge project", reason="no_database")

        st = self._license_status()
        if st is not None and st.state.usable:
            licence_read_only = False
        elif st is not None and st.read_only:
            licence_read_only = True  # D-03: an expired licence still opens projects, read-only
        else:
            raise app_error(LICENSE_READ_ONLY, "the licence does not allow opening projects now",
                            state=None if st is None else st.state.value)

        if self._open and self._same(self._open.path, folder):
            return self._open.summary  # already open: opening twice is harmless
        self.close({})

        info = self._inspect(db)
        reason = None
        if info["schema_version"] > SCHEMA_VERSION:
            reason = "newer_schema"
        elif licence_read_only:
            reason = "licence"

        lock: ProjectLock | None = None
        if reason is None:
            lock = ProjectLock(folder)
            try:
                lock.acquire()
            except LockedByOther as exc:
                raise app_error(IN_USE, "the project is open in another program",
                                same_computer=exc.same_computer) from None
            except LockBusy:
                raise app_error(IN_USE, "a file of the project is in use by another program", same_computer=True,
                                reason="file_busy") from None
            except PermissionError:
                lock, reason = None, "folder_read_only"
            except OSError as exc:
                raise self._os_error(exc) from None

        try:
            conn = self._connect(db, read_only=reason is not None)
        except sqlite3.Error:
            if lock:
                lock.release()
            raise app_error(DAMAGED, "the project database cannot be opened") from None

        migrated = None
        if reason is None and info["schema_version"] < SCHEMA_VERSION:
            try:
                migrated = self._migrate(folder, db, conn, info["schema_version"])
            except BaseException:
                conn.close()
                if lock:
                    lock.release()
                raise
            info = {**info, "schema_version": SCHEMA_VERSION}
        recovered = self._recover(folder, conn) if reason is None else None
        rollback = self._rollback_candidate(folder) if reason == "newer_schema" else None
        feature = TASK_FEATURES.get(info["task"])
        summary = {**info, "path": str(folder), "read_only": reason is not None, "read_only_reason": reason,
                   "task_included": bool(st and feature and st.has(feature)), "recovered": recovered,
                   "migrated": migrated,
                   "rollback": {"file": rollback[0].name, "schema_version": rollback[1]} if rollback else None}
        self._open = OpenProject(folder, conn, lock, summary)
        if self.recent:
            self.recent.record(summary)
        log("project_opened", task=info["task"], read_only=reason is not None, reason=reason)
        return summary

    def _migrate(self, folder: Path, db: Path, conn: sqlite3.Connection, from_version: int) -> dict[str, Any]:
        """BT-06.03.13: brings a Project made by an older app up to SCHEMA_VERSION (DEVELOPMENT_STANDARD §5).

        Runs only with the edit lock held. First a consistent copy of the database is written next to it
        (``project.db.schema-v<N>.bak``, via SQLite's backup API, so the WAL is included); then every step runs
        in ONE transaction with ``meta.schema_version``, so a failure or power loss leaves the old database as it
        was. The copy stays: it lets the user go back to an older app (which would otherwise open the migrated
        Project read-only, as "made by a newer app").
        """
        backup = folder / migration_backup_name(from_version)
        try:
            size = db.stat().st_size
            wal = db.with_name(db.name + "-wal")
            size += wal.stat().st_size if wal.exists() else 0
            if self._disk_usage(folder).free < size * 2 + MIN_FREE_BYTES:
                raise app_error(DISK_FULL, "not enough disk space to upgrade the project safely")
            if not backup.exists():
                tmp = backup.with_name(backup.name + ".part")
                target = sqlite3.connect(tmp)
                try:
                    conn.backup(target)
                finally:
                    target.close()
                os.replace(tmp, backup)
        except RpcError:
            raise
        except (OSError, sqlite3.Error) as exc:
            with contextlib.suppress(OSError):
                backup.with_name(backup.name + ".part").unlink()
            log("project_migration_backup_failed", error=type(exc).__name__)
            raise app_error(MIGRATION_FAILED, "the project could not be backed up before the upgrade") from None
        try:
            conn.execute("BEGIN IMMEDIATE")
            for version in range(from_version + 1, SCHEMA_VERSION + 1):
                for statement in _statements(migration_sql(version)):
                    conn.execute(statement)
            conn.execute("UPDATE meta SET value = ? WHERE key = 'schema_version'", (str(SCHEMA_VERSION),))
            check = conn.execute("PRAGMA foreign_key_check").fetchone()
            if check is not None:
                raise sqlite3.IntegrityError("foreign key check failed after migration")
            conn.execute("COMMIT")
        except (sqlite3.Error, ValueError, OSError) as exc:
            if conn.in_transaction:
                conn.execute("ROLLBACK")
            log("project_migration_failed", from_version=from_version, to_version=SCHEMA_VERSION,
                error=type(exc).__name__)
            raise app_error(MIGRATION_FAILED, "the project could not be upgraded; it was not changed",
                            backup=backup.name) from None
        log("project_migrated", from_version=from_version, to_version=SCHEMA_VERSION)
        return {"from": from_version, "to": SCHEMA_VERSION, "backup": backup.name}

    @staticmethod
    def _recover(folder: Path, conn: sqlite3.Connection) -> dict[str, int] | None:
        """BT-04.01.11: clean up after a crash or power loss. Only runs with the edit lock held (no other writer).

        A training run still marked running cannot be running (the lock is ours), so it is marked failed; half
        written files (*.part) and stop signals left in the Project folders are removed. Returns what was done,
        or None when there was nothing to recover.
        """
        runs = temp = 0
        try:
            with conn:
                runs = conn.execute(
                    "UPDATE training_run SET status = 'failed', error_code = ?, ended_at = ? "
                    "WHERE status IN ('running', 'queued', 'paused')", (INTERRUPTED, _now())).rowcount
        except sqlite3.Error:
            runs = 0
        for sub in SUBFOLDERS:
            base = folder / sub
            if not base.is_dir():
                continue
            for p in list(base.rglob("*.part")) + list(base.glob("*/STOP")):
                with contextlib.suppress(OSError):
                    if p.is_file():
                        p.unlink()
                        temp += 1
        if runs or temp:
            log("project_recovered", interrupted_runs=runs, temp_files=temp)
            return {"interrupted_runs": runs, "temp_files": temp}
        return None

    @staticmethod
    def _rollback_candidate(folder: Path) -> tuple[Path, int] | None:
        """BT-06.03.12: the copy written before a newer app upgraded this Project (project.db.schema-v<N>.bak),
        with the highest schema this build can open."""
        best: tuple[Path, int] | None = None
        for path in folder.glob(f"{DB_NAME}.schema-v*.bak"):
            if not path.is_file() or path.is_symlink():
                continue
            try:
                conn = sqlite3.connect(f"{path.resolve().as_uri()}?mode=ro", uri=True)
                try:
                    meta = dict(conn.execute("SELECT key, value FROM meta"))
                finally:
                    conn.close()
                version = int(meta.get("schema_version", ""))
            except (sqlite3.Error, ValueError, OSError):
                continue
            if meta.get("format") == PROJECT_FORMAT and 1 <= version <= SCHEMA_VERSION \
                    and (best is None or version > best[1]):
                best = (path, version)
        return best

    def rollback_upgrade(self, params: dict[str, Any]) -> dict[str, Any]:
        """BT-06.03.12 Rollback: after going back to an older Vision Forge, a Project upgraded by the newer one
        opens read-only. This puts back the copy the newer app made right before its upgrade. The current database
        is kept as project.db.before-rollback-<time>.bak, so nothing is lost for good; work done in the newer
        version after the upgrade is not in the restored copy (the screen says so before asking)."""
        if params:
            raise RpcError(INVALID_PARAMS, "no parameters")
        current = self._open
        if not current or current.summary.get("read_only_reason") != "newer_schema":
            raise app_error(ROLLBACK_UNAVAILABLE, "only a project made by a newer version can be rolled back")
        st = self._license_status()
        if st is None or not st.state.usable:
            raise app_error(LICENSE_READ_ONLY, "the licence does not allow changing projects now")
        folder = current.path
        db = folder / DB_NAME
        candidate = self._rollback_candidate(folder)
        if not candidate:
            raise app_error(ROLLBACK_UNAVAILABLE, "there is no pre-upgrade copy this version can open")
        backup, version = candidate
        self.close({})
        lock = ProjectLock(folder)
        try:
            lock.acquire()
        except LockedByOther as exc:
            raise app_error(IN_USE, "the project is open in another program",
                            same_computer=exc.same_computer) from None
        except LockBusy:
            raise app_error(IN_USE, "a file of the project is in use by another program", same_computer=True,
                            reason="file_busy") from None
        except OSError as exc:
            raise self._os_error(exc) from None
        try:
            if self._disk_usage(folder).free < db.stat().st_size + backup.stat().st_size + MIN_FREE_BYTES // 4:
                raise app_error(DISK_FULL, "not enough free space to roll back the project safely")
            src = sqlite3.connect(f"{backup.resolve().as_uri()}?mode=ro", uri=True)
            try:
                if src.execute("PRAGMA integrity_check").fetchone() != ("ok",):
                    raise app_error(ROLLBACK_UNAVAILABLE, "the pre-upgrade copy is damaged", file=backup.name)
                old_version = self._inspect_version(db)
                keep = folder / _rollback_keep_name()
                live = sqlite3.connect(db)
                try:
                    out = sqlite3.connect(keep)
                    try:
                        live.backup(out)
                    finally:
                        out.close()
                    # One SQLite backup step writes all pages in one transaction on the live database (WAL aware):
                    # a crash or power cut leaves the project as it was.
                    src.backup(live)
                finally:
                    live.close()
            finally:
                src.close()
        except (sqlite3.Error, OSError) as exc:
            log("project_rollback_failed", error=type(exc).__name__)
            raise app_error(MIGRATION_FAILED, "the project could not be rolled back; it was not changed") from None
        finally:
            lock.release()
        log("project_rolled_back", from_version=old_version, to_version=version)
        summary = self.open({"path": str(folder)})
        return {**summary, "rolled_back": {"from_version": old_version, "to_version": version, "kept": keep.name}}

    @staticmethod
    def _inspect_version(db: Path) -> int:
        conn = sqlite3.connect(f"{db.resolve().as_uri()}?mode=ro", uri=True)
        try:
            row = conn.execute("SELECT value FROM meta WHERE key = 'schema_version'").fetchone()
        finally:
            conn.close()
        return int(row[0]) if row else 0

    def close(self, _params: dict[str, Any]) -> dict[str, Any]:
        if self._open:
            for fn in self.before_close:
                fn(self._open.path)
        current, self._open = self._open, None
        if current:
            try:
                current.conn.close()
            finally:
                if current.lock:
                    current.lock.release()
            log("project_closed")
        return {"open": False}

    def current(self, _params: dict[str, Any]) -> dict[str, Any] | None:
        """The open project (after a UI reload the engine still has it), or None."""
        return self._open.summary if self._open else None

    # ------------------------------------------------------------------ project settings (BT-04.01.07)

    def _require_open(self) -> OpenProject:
        if self._open is None:
            raise app_error(NO_OPEN_PROJECT, "no project is open")
        return self._open

    def require_writable(self, feature: str | None = None) -> tuple[OpenProject, LicenseStatus]:
        """The open project, if it can be changed now: not read-only, a usable licence, and `feature` if given."""
        current = self._require_open()
        if current.summary["read_only"]:
            raise app_error(PROJECT_READ_ONLY, "this project is open read-only",
                            read_only_reason=current.summary["read_only_reason"])
        st = self._license_status()
        if st is None or not st.state.usable:
            raise app_error(LICENSE_READ_ONLY, "the licence does not allow changing projects now",
                            state=None if st is None else st.state.value)
        if feature and not st.has(feature):
            raise app_error(TASK_NOT_LICENSED, "this licence does not include this feature", feature=feature)
        return current, st

    def require_open(self) -> OpenProject:
        return self._require_open()

    def require_feature(self, feature: str) -> OpenProject:
        """B-08: the open project, for reading a licensed feature (also when the project is open read-only).

        The licence must be usable and include `feature`: the same rule as `require_writable(feature)` minus the
        read-only project check, so a Pro feature is refused at the engine, never only hidden in the UI.
        """
        current = self._require_open()
        st = self._license_status()
        if st is None or not st.state.usable:
            raise app_error(LICENSE_READ_ONLY, "the licence does not allow this now",
                            state=None if st is None else st.state.value, feature=feature)
        if not st.has(feature):
            raise app_error(TASK_NOT_LICENSED, "this licence does not include this feature", feature=feature)
        return current

    def settings(self, _params: dict[str, Any]) -> dict[str, Any]:
        """The open project's summary plus what it holds, for the settings page. Reading only."""
        current = self._require_open()
        try:
            counts = {table: current.conn.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0]  # noqa: S608
                      for table in ("image", "annotation", "training_run", "model_version")}
            classes = current.conn.execute("SELECT COUNT(*) FROM class WHERE deleted = 0").fetchone()[0]
            last = current.conn.execute("SELECT value FROM meta WHERE key = 'last_backup_at'").fetchone()
        except sqlite3.Error:
            raise app_error(DAMAGED, "the project database cannot be read") from None
        size, files, complete = _folder_size(current.path)
        return {**current.summary, "images": counts["image"], "annotations": counts["annotation"],
                "classes": classes, "training_runs": counts["training_run"], "models": counts["model_version"],
                "size_bytes": size, "size_files": files, "size_complete": complete,
                "task_locked": bool(counts["annotation"] or counts["training_run"]),
                "last_backup_at": last[0] if last else None}

    def update(self, params: dict[str, Any]) -> dict[str, Any]:
        """Rename the project and / or change its task. The folder keeps its name (it is open and locked)."""
        current = self._require_open()
        unknown = set(params) - {"name", "task"}
        if unknown or not params:
            raise RpcError(INVALID_PARAMS, "send name and / or task")
        if current.summary["read_only"]:
            raise app_error(PROJECT_READ_ONLY, "this project is open read-only",
                            read_only_reason=current.summary["read_only_reason"])
        st = self._license_status()
        if st is None or not st.state.usable:
            raise app_error(LICENSE_READ_ONLY, "the licence does not allow changing projects now",
                            state=None if st is None else st.state.value)

        changes: dict[str, Any] = {}
        if "name" in params:
            name = validate_name(params["name"])
            if name != current.summary["name"]:
                changes["name"] = name
        if "task" in params:
            task = params["task"]
            if task not in TASK_FEATURES:
                raise RpcError(INVALID_PARAMS, "unknown project task")
            if task != current.summary["task"]:
                if not st.has(TASK_FEATURES[task]):
                    raise app_error(TASK_NOT_LICENSED, "this licence does not include the project task",
                                    feature=TASK_FEATURES[task])
                changes["task"] = task
        if not changes:
            return current.summary

        now = _now()
        conn = current.conn
        try:
            with conn:  # one transaction: the lock check and the change cannot interleave with another writer
                if "task" in changes:
                    used = conn.execute("SELECT (SELECT COUNT(*) FROM annotation) + "
                                        "(SELECT COUNT(*) FROM training_run)").fetchone()[0]
                    if used:
                        raise app_error(TASK_LOCKED, "the task cannot change once the project has annotations "
                                        "or training runs")
                sets = ", ".join(f"{k} = ?" for k in changes)  # keys are fixed column names, not user input
                cur = conn.execute(f"UPDATE project SET {sets}, updated_at = ? WHERE id = ?",  # noqa: S608
                                   (*changes.values(), now, current.summary["id"]))
                if cur.rowcount != 1:
                    raise app_error(DAMAGED, "the project database is damaged")
        except sqlite3.Error as exc:
            if _disk_full(exc):
                raise app_error(DISK_FULL, "the disk is full") from None
            raise app_error(WRITE_FAILED, "the project could not be written") from None

        current.summary.update(changes, updated_at=now)
        if "task" in changes:
            st_now = self._license_status()
            current.summary["task_included"] = bool(st_now and st_now.has(TASK_FEATURES[changes["task"]]))
        if self.recent:
            self.recent.record(current.summary)
        log("project_updated", fields=sorted(changes))  # never the name itself
        return current.summary

    # ------------------------------------------------------------------ recent projects (BT-04.01.06)

    def recent_list(self, _params: dict[str, Any]) -> dict[str, Any]:
        entries = self.recent.list() if self.recent else []
        open_path = self._open.path if self._open else None
        for e in entries:
            e["is_open"] = open_path is not None and self._same(Path(e["path"]), open_path)
        return {"projects": entries}

    def forget_recent(self, params: dict[str, Any]) -> dict[str, Any]:
        raw = params.get("path")
        if not isinstance(raw, str) or not raw or len(raw) > 1024 or "\x00" in raw:
            raise RpcError(INVALID_PARAMS, "path must be a folder path")
        removed = self.recent.forget(raw) if self.recent else False
        return {"removed": removed}

    def shutdown(self) -> None:
        self.close({})

    @staticmethod
    def _same(a: Path, b: Path) -> bool:
        try:
            return a.resolve() == b.resolve() or os.path.samefile(a, b)
        except OSError:
            return False

    def _inspect(self, db: Path) -> dict[str, Any]:
        """Reads the project without changing it; raises BT-ENG-2009 / 2011."""
        try:
            conn = sqlite3.connect(f"{db.resolve().as_uri()}?mode=ro", uri=True)
        except sqlite3.Error:
            raise app_error(DAMAGED, "the project database cannot be opened") from None
        try:
            try:
                conn.execute("PRAGMA query_only = ON")
                tables = {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type = 'table'")}
            except sqlite3.DatabaseError:
                raise app_error(NOT_A_PROJECT, "this file is not a Vision Forge project",
                                reason="not_sqlite") from None
            if not {"meta", "project"} <= tables:
                raise app_error(NOT_A_PROJECT, "this folder is not a Vision Forge project", reason="format")
            try:
                meta = dict(conn.execute("SELECT key, value FROM meta"))
                if meta.get("format") != PROJECT_FORMAT:
                    raise app_error(NOT_A_PROJECT, "this folder is not a Vision Forge project", reason="format")
                version = int(meta.get("schema_version", ""))
                if version < 1:
                    raise ValueError
                if version <= SCHEMA_VERSION:
                    check = conn.execute("PRAGMA quick_check").fetchone()[0]
                    if check != "ok":
                        raise ValueError
                    bad = unsafe_stored_paths(conn)
                    if bad:  # a path that leaves the project folder: crafted or damaged (BT-06.02.33 F-1)
                        log("project refused: stored path leaves the project folder", columns=bad)
                        raise ValueError
                rows = conn.execute("SELECT id, name, task, created_at, updated_at FROM project").fetchall()
            except (sqlite3.DatabaseError, ValueError, TypeError):
                raise app_error(DAMAGED, "the project database is damaged") from None
            if len(rows) != 1 or rows[0][0] != meta.get("project_id"):
                raise app_error(DAMAGED, "the project database is damaged")
            pid, name, task, created_at, updated_at = rows[0]
            if version <= SCHEMA_VERSION and task not in TASK_FEATURES:
                raise app_error(DAMAGED, "the project database is damaged")
            return {"id": pid, "name": name, "task": task, "created_at": created_at, "updated_at": updated_at,
                    "schema_version": version, "created_with_app_version": meta.get("created_with_app_version")}
        finally:
            conn.close()

    @staticmethod
    def _connect(db: Path, *, read_only: bool) -> sqlite3.Connection:
        if read_only:
            uri = f"{db.resolve().as_uri()}?mode=ro"
            try:
                conn = sqlite3.connect(uri, uri=True, check_same_thread=False)
                conn.execute("SELECT 1 FROM meta LIMIT 1")
            except sqlite3.OperationalError:
                # A read-only folder cannot hold the WAL index: read the file as it is.
                conn = sqlite3.connect(f"{uri}&immutable=1", uri=True, check_same_thread=False)
            conn.execute("PRAGMA query_only = ON")
            return conn
        conn = sqlite3.connect(db, check_same_thread=False)
        conn.execute("PRAGMA foreign_keys = ON")
        conn.execute("PRAGMA busy_timeout = 5000")
        return conn

    def handlers(self) -> dict[str, Callable[[dict[str, Any]], Any]]:
        return {"project.create": self.create, "project.open": self.open, "project.close": self.close,
                "project.current": self.current, "project.recent": self.recent_list,
                "project.forgetRecent": self.forget_recent, "project.settings": self.settings,
                "project.update": self.update, "project.rollbackUpgrade": self.rollback_upgrade}


def _disk_full(exc: sqlite3.Error) -> bool:
    return isinstance(exc, sqlite3.OperationalError) and "full" in str(exc).lower()


def _folder_size(folder: Path) -> tuple[int, int, bool]:
    """Total size of the files in the project folder; stops after SIZE_SCAN_MAX_FILES (complete = False)."""
    total = files = 0
    for root, _dirs, names in os.walk(folder):
        for n in names:
            if files >= SIZE_SCAN_MAX_FILES:
                return total, files, False
            try:
                total += os.stat(os.path.join(root, n)).st_size
            except OSError:
                continue
            files += 1
    return total, files, True


def _statements(script: str) -> list[str]:
    """Splits the migration into statements, so they all run inside one transaction."""
    out: list[str] = []
    buf = ""
    for line in script.splitlines(keepends=True):
        buf += line
        if sqlite3.complete_statement(buf):
            if buf.strip():
                out.append(buf)
            buf = ""
    if buf.strip() and not all(part.strip().startswith("--") or not part.strip() for part in buf.splitlines()):
        raise ValueError("incomplete statement at the end of the migration")
    return out
