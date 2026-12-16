"""Paths stored inside project.db (BT-06.02.33 F-1 / F-2).

A project can come from someone else (import, a shared folder), so every path read from its database is untrusted:
it must be a relative path that stays inside the project folder. Projects are refused at open when one is not, and
the places that delete or read such files check again before touching the disk.
"""
from __future__ import annotations

import sqlite3
from pathlib import Path, PurePosixPath, PureWindowsPath

# table -> column holding a path relative to the project folder
STORED_PATHS = (("image", "path"), ("annotation", "mask_path"), ("model_version", "weights_path"))


def is_safe_relative(value: object) -> bool:
    """Relative, forward slashes only, no '..', no drive / UNC / alternate data stream."""
    if not isinstance(value, str) or not value or "\\" in value or ":" in value or "\x00" in value:
        return False
    posix, win = PurePosixPath(value), PureWindowsPath(value)
    if posix.is_absolute() or win.is_absolute() or win.drive or win.root:
        return False
    return all(part not in ("", ".", "..") for part in value.split("/"))


def inside(folder: Path, rel: object) -> Path | None:
    """The file under `folder` for a stored path, or None when the path would leave the folder."""
    if not is_safe_relative(rel):
        return None
    base = folder.resolve()
    target = (base / str(rel)).resolve()
    return target if target.is_relative_to(base) else None


def unsafe_stored_paths(conn: sqlite3.Connection) -> list[str]:
    """`table.column` names that hold a path leaving the project folder (empty list = all fine)."""
    tables = {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type = 'table'")}
    bad = []
    for table, column in STORED_PATHS:
        if table not in tables:
            continue
        columns = {r[1] for r in conn.execute(f"PRAGMA table_info({table})")}
        if column not in columns:
            continue
        for (value,) in conn.execute(f"SELECT {column} FROM {table} WHERE {column} IS NOT NULL"):  # noqa: S608
            if not is_safe_relative(value):
                bad.append(f"{table}.{column}")
                break
    return bad
