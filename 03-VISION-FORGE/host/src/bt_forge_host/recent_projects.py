"""Recent Projects (BT-04.01.06).

A short list of Projects opened on this computer, kept in the user's profile folder
(<userData>/recent-projects.json). It holds the folder path, name, task and when it was last opened: nothing
from inside the Project, and it never leaves the computer. A damaged file is set aside and the list starts
again empty, so the app always starts.
"""
from __future__ import annotations

import contextlib
import json
import os
import tempfile
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from .rpc import log

MAX_ENTRIES = 10
FILE_NAME = "recent-projects.json"
FILE_VERSION = 1
MAX_FILE_BYTES = 256 * 1024


def _key(path: str) -> str:
    """Same folder written differently (case on Windows, trailing separator, ..) counts once."""
    return os.path.normcase(os.path.abspath(path))


class RecentProjects:
    def __init__(self, data_dir: Path, max_entries: int = MAX_ENTRIES):
        self.file = data_dir / FILE_NAME
        self.max_entries = max_entries

    # ------------------------------------------------------------------ storage

    def _load(self) -> list[dict[str, Any]]:
        try:
            if self.file.stat().st_size > MAX_FILE_BYTES:
                raise ValueError("too large")
            data = json.loads(self.file.read_text("utf-8"))
            entries = data["projects"] if isinstance(data, dict) and data.get("version") == FILE_VERSION else None
            if not isinstance(entries, list):
                raise ValueError("unexpected content")
        except FileNotFoundError:
            return []
        except (OSError, ValueError, KeyError, TypeError):
            self._set_aside()
            return []
        clean = []
        for e in entries:
            if (isinstance(e, dict) and isinstance(e.get("path"), str) and os.path.isabs(e["path"])
                    and isinstance(e.get("name"), str) and isinstance(e.get("task"), str)
                    and isinstance(e.get("opened_at"), str)):
                clean.append({k: e[k] for k in ("path", "name", "task", "opened_at")})
        return clean[: self.max_entries]

    def _set_aside(self) -> None:
        with contextlib.suppress(OSError):
            self.file.replace(self.file.with_suffix(".damaged.json"))
        log("recent_projects_reset", reason="unreadable file")

    def _save(self, entries: list[dict[str, Any]]) -> None:
        self.file.parent.mkdir(parents=True, exist_ok=True)
        fd, tmp = tempfile.mkstemp(prefix=".recent-", suffix=".tmp", dir=self.file.parent)
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as f:
                json.dump({"version": FILE_VERSION, "projects": entries}, f, ensure_ascii=False, indent=1)
            os.replace(tmp, self.file)  # never a half-written list
        except BaseException:
            Path(tmp).unlink(missing_ok=True)
            raise

    # ------------------------------------------------------------------ API

    def record(self, summary: dict[str, Any]) -> None:
        """Puts an opened Project first. A failure to save never stops the Project from opening."""
        entry = {"path": str(summary["path"]), "name": str(summary["name"]), "task": str(summary["task"]),
                 "opened_at": datetime.now(UTC).isoformat(timespec="seconds").replace("+00:00", "Z")}
        key = _key(entry["path"])
        entries = [entry] + [e for e in self._load() if _key(e["path"]) != key]
        try:
            self._save(entries[: self.max_entries])
        except OSError:
            log("recent_projects_save_failed")

    def list(self) -> list[dict[str, Any]]:
        """Entries newest first, each with `available`: the folder still holds a project.db."""
        return [{**e, "available": (Path(e["path"]) / "project.db").is_file()} for e in self._load()]

    def forget(self, path: str) -> bool:
        key = _key(path)
        entries = self._load()
        kept = [e for e in entries if _key(e["path"]) != key]
        if len(kept) == len(entries):
            return False
        try:
            self._save(kept)
        except OSError:
            log("recent_projects_save_failed")
            return False
        return True

    def contains(self, path: str) -> bool:
        key = _key(path)
        return any(_key(e["path"]) == key for e in self._load())
