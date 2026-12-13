"""Vision Forge Projects (BT-04.01.04 Create Project).

A Project is a folder on the customer's computer (00-MASTER/architecture/DATABASE_SCHEMA.md §2):

    <Project>/
    ├── project.db   SQLite (schema in migrations/, identical to the approved reference)
    ├── images/  masks/  runs/  exports/

Creation is all-or-nothing: everything is built in a hidden sibling folder, then renamed into place in one
step, so a crash or a full disk never leaves a half-made Project under the user's chosen name.
Nothing about a Project is sent anywhere: this module only touches the local disk.
"""
from __future__ import annotations

import errno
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

_FORBIDDEN_CHARS = set('<>:"/\\|?*')
_RESERVED = {"CON", "PRN", "AUX", "NUL", *(f"COM{i}" for i in range(1, 10)), *(f"LPT{i}" for i in range(1, 10))}


class DiskUsage(NamedTuple):
    total: int
    used: int
    free: int


def _now() -> str:
    return datetime.now(UTC).isoformat(timespec="seconds").replace("+00:00", "Z")


def migration_sql(version: int) -> str:
    return resources.files("bt_forge_host.migrations").joinpath(f"{version:04d}_initial.sql").read_text("utf-8")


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
                 min_free_bytes: int = MIN_FREE_BYTES):
        """license_status returns None when this build has no licence configuration."""
        self.app_version = app_version
        self._license_status = license_status
        self._disk_usage = disk_usage
        self.min_free_bytes = min_free_bytes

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
            for statement in _statements(migration_sql(SCHEMA_VERSION)):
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

    def handlers(self) -> dict[str, Callable[[dict[str, Any]], Any]]:
        return {"project.create": self.create}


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
