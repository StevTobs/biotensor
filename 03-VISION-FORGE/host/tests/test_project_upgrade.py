"""BT-06.03.13 Database Migration / BT-06.03.14 Preserve User Projects: a project made by an older Vision Forge is
upgraded on open, with a copy kept first; a failed upgrade changes nothing. SAMPLE projects only."""
from __future__ import annotations

import sqlite3
from pathlib import Path

import pytest

from bt_forge_host import project_service as ps
from bt_forge_host.project_lock import LOCK_NAME
from bt_forge_host.rpc import RpcError

from .test_project_open import make
from .test_project_service import err, service

V2 = """
CREATE TABLE sample_note (id INTEGER PRIMARY KEY, text TEXT NOT NULL);
INSERT INTO sample_note (text) VALUES ('added by the 0002 upgrade (sample)');
"""


def _meta(folder: Path) -> dict[str, str]:
    with sqlite3.connect(folder / ps.DB_NAME) as c:
        return dict(c.execute("SELECT key, value FROM meta"))


def _tables(db: Path) -> set[str]:
    with sqlite3.connect(db) as c:
        return {r[0] for r in c.execute("SELECT name FROM sqlite_master WHERE type = 'table'")}


def _as_v2(monkeypatch) -> None:
    """Pretend this build is schema 2 with an upgrade step from 1 (projects made before this call are schema 1)."""
    monkeypatch.setattr(ps, "SCHEMA_VERSION", 2)
    monkeypatch.setattr(ps, "upgrade_sql", lambda v: V2 if v == 2 else None)


def test_current_projects_need_no_upgrade(tmp_path):
    out = service().open({"path": str(make(tmp_path))})
    assert out["upgraded"] is None and out["schema_version"] == 1
    assert ps.upgrade_sql(1) is None  # schema 1 is the first version: nothing to upgrade from


def test_older_project_is_upgraded_and_a_copy_is_kept(tmp_path, monkeypatch):
    folder = make(tmp_path)  # schema 1, as an older Vision Forge made it
    original_tables = _tables(folder / ps.DB_NAME)
    _as_v2(monkeypatch)
    svc = service()
    out = svc.open({"path": str(folder)})
    assert out["upgraded"]["from_version"] == 1 and out["upgraded"]["to_version"] == 2
    assert out["schema_version"] == 2 and out["read_only"] is False
    meta = _meta(folder)
    assert meta["schema_version"] == "2" and meta["upgraded_with_app_version"] == "0.1.0"
    assert "sample_note" in _tables(folder / ps.DB_NAME)
    backup = folder / out["upgraded"]["backup"]
    assert backup.is_file() and _tables(backup) == original_tables
    with sqlite3.connect(backup) as c:
        assert dict(c.execute("SELECT key, value FROM meta"))["schema_version"] == "1"
    svc.close({})
    again = service().open({"path": str(folder)})
    assert again["upgraded"] is None and again["schema_version"] == 2  # only once


def test_not_enough_disk_space_refuses_before_writing(tmp_path, monkeypatch):
    folder = make(tmp_path)
    _as_v2(monkeypatch)
    with pytest.raises(RpcError) as e:
        service(free=1024).open({"path": str(folder)})
    assert err(e) == ps.DISK_FULL and _meta(folder)["schema_version"] == "1"
    assert not (folder / ps.UPGRADE_BACKUP_DIR).exists() and not (folder / LOCK_NAME).exists()


def test_failed_upgrade_leaves_the_project_unchanged(tmp_path, monkeypatch):
    folder = make(tmp_path)
    monkeypatch.setattr(ps, "SCHEMA_VERSION", 2)
    monkeypatch.setattr(ps, "upgrade_sql", lambda v: "CREATE TABLE half_done (id INTEGER);\nSELECT * FROM missing;")
    original = _tables(folder / ps.DB_NAME)
    with pytest.raises(RpcError) as e:
        service().open({"path": str(folder)})
    assert err(e) == ps.UPGRADE_FAILED and e.value.data["backup"].startswith("project-v1-")
    assert _tables(folder / ps.DB_NAME) == original and _meta(folder)["schema_version"] == "1"
    assert not (folder / LOCK_NAME).exists()  # the lock is released: the user can try again


def test_no_upgrade_path_is_refused_without_touching_the_project(tmp_path, monkeypatch):
    folder = make(tmp_path)
    monkeypatch.setattr(ps, "SCHEMA_VERSION", 3)
    monkeypatch.setattr(ps, "upgrade_sql", lambda v: V2 if v == 2 else None)  # 2 -> 3 is missing
    with pytest.raises(RpcError) as e:
        service().open({"path": str(folder)})
    assert err(e) == ps.UPGRADE_FAILED
    assert _meta(folder)["schema_version"] == "1" and not (folder / ps.UPGRADE_BACKUP_DIR).exists()


def test_read_only_licence_does_not_upgrade(tmp_path, monkeypatch):
    from bt_license_client import State

    from .test_project_service import status

    folder = make(tmp_path)
    _as_v2(monkeypatch)
    out = service(status(State.EXPIRED)).open({"path": str(folder)})
    assert out["read_only"] is True and out["upgraded"] is None and _meta(folder)["schema_version"] == "1"
