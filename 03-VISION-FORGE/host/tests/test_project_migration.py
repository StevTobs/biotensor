"""BT-06.03.13 Database Migration: a Project from an older app is upgraded on open, safely.

The app has one schema version today, so a test-only version 2 is plugged in (as the next release would add
``migrations/0002_*.sql``). Rules checked: backup first, one transaction, nothing changed on failure, never twice,
and a Project upgraded by a newer app still opens (read-only) in the older one after a rollback.
"""
from __future__ import annotations

import sqlite3
from pathlib import Path

import pytest

import bt_forge_host.project_service as ps
from bt_forge_host.project_lock import LOCK_NAME
from bt_forge_host.project_service import DISK_FULL, MIGRATION_FAILED, migration_backup_name

from .test_project_service import err, service

REAL = ps.migration_sql
V2_OK = (
    "ALTER TABLE project ADD COLUMN test_note TEXT NOT NULL DEFAULT '';\n"
    "CREATE TABLE test_v2 (id INTEGER PRIMARY KEY);\n"
)
V2_BROKEN = "CREATE TABLE test_v2 (id INTEGER PRIMARY KEY);\nALTER TABLE no_such_table ADD COLUMN x TEXT;\n"


def make(tmp_path: Path) -> Path:
    return Path(service().create({"name": "Old", "task": "detection", "location": str(tmp_path)})["path"])


def meta_version(db: Path) -> int:
    conn = sqlite3.connect(db)
    try:
        return int(conn.execute("SELECT value FROM meta WHERE key = 'schema_version'").fetchone()[0])
    finally:
        conn.close()


def tables(db: Path) -> set[str]:
    conn = sqlite3.connect(db)
    try:
        return {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type = 'table'")}
    finally:
        conn.close()


@pytest.fixture
def v2(monkeypatch):
    """Pretend the app is one release newer, with migration 2 = ``sql``."""
    def use(sql: str) -> None:
        monkeypatch.setattr(ps, "SCHEMA_VERSION", 2)
        monkeypatch.setattr(ps, "migration_sql", lambda v: REAL(v) if v == 1 else sql)
    return use


def test_migration_files_are_found_by_number():
    assert "CREATE TABLE" in ps.migration_sql(1)
    with pytest.raises(FileNotFoundError):
        ps.migration_sql(99)


def test_older_project_is_upgraded_with_a_backup(tmp_path, v2):
    folder = make(tmp_path)
    v2(V2_OK)
    svc = service()
    out = svc.open({"path": str(folder)})
    assert out["migrated"] == {"from": 1, "to": 2, "backup": migration_backup_name(1)}
    assert out["schema_version"] == 2 and out["read_only"] is False and out["name"] == "Old"
    svc.close({})
    db = folder / "project.db"
    assert meta_version(db) == 2 and "test_v2" in tables(db)
    backup = folder / migration_backup_name(1)
    assert backup.is_file() and meta_version(backup) == 1 and "test_v2" not in tables(backup)
    assert not list(folder.glob("*.part"))
    # Opening again does not migrate again.
    again = service().open({"path": str(folder)})
    assert again["migrated"] is None


def test_failed_migration_changes_nothing_and_releases_the_lock(tmp_path, v2):
    folder = make(tmp_path)
    v2(V2_BROKEN)
    with pytest.raises(ps.RpcError) as e:
        service().open({"path": str(folder)})
    assert err(e) == MIGRATION_FAILED
    db = folder / "project.db"
    assert meta_version(db) == 1 and "test_v2" not in tables(db)  # one transaction: nothing half-done
    assert not (folder / LOCK_NAME).exists()
    # Once the migration is fixed (next app version), the same Project upgrades fine.
    v2(V2_OK)
    assert service().open({"path": str(folder)})["schema_version"] == 2


def test_not_enough_disk_for_a_safe_upgrade(tmp_path, v2):
    folder = make(tmp_path)
    v2(V2_OK)
    with pytest.raises(ps.RpcError) as e:
        service(free=1024).open({"path": str(folder)})
    assert err(e) == DISK_FULL
    assert meta_version(folder / "project.db") == 1 and not (folder / migration_backup_name(1)).exists()
    assert not (folder / LOCK_NAME).exists()


def test_read_only_open_does_not_migrate(tmp_path, v2):
    from bt_license_client import State

    from .test_project_service import status

    folder = make(tmp_path)
    v2(V2_OK)
    out = service(status(State.EXPIRED)).open({"path": str(folder)})
    assert out["read_only"] is True and out["migrated"] is None
    assert meta_version(folder / "project.db") == 1


def test_after_rollback_the_older_app_opens_an_upgraded_project_read_only(tmp_path, monkeypatch, v2):
    folder = make(tmp_path)
    v2(V2_OK)
    svc = service()
    svc.open({"path": str(folder)})
    svc.close({})
    monkeypatch.setattr(ps, "SCHEMA_VERSION", 1)  # the user rolled back to the previous app
    monkeypatch.setattr(ps, "migration_sql", REAL)
    out = service().open({"path": str(folder)})
    assert out["read_only"] is True and out["read_only_reason"] == "newer_schema"
    assert (folder / migration_backup_name(1)).is_file()  # the pre-upgrade copy is there to go back to
