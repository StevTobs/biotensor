"""BT-06.03.12 Rollback: after going back to an older Vision Forge, a Project upgraded by the newer one can be put
back to the copy made right before that upgrade. The current database is kept. SAMPLE projects only."""
from __future__ import annotations

import sqlite3
from pathlib import Path

import pytest

from bt_forge_host import project_service as ps
from bt_forge_host.project_lock import ProjectLock
from bt_forge_host.rpc import RpcError

from .test_project_open import make
from .test_project_service import State, err, service, status
from .test_project_upgrade import _as_v2, _meta, _tables


def _upgraded_then_downgraded(tmp_path: Path, monkeypatch) -> Path:
    """A sample project made by schema 1, opened (and renamed) by a 'newer' schema-2 build, then this build is
    schema 1 again, as after reinstalling the older version."""
    folder = make(tmp_path)
    _as_v2(monkeypatch)
    newer = service()
    newer.open({"path": str(folder)})
    newer.update({"name": "Renamed in newer version (sample)"})
    newer.close({})
    monkeypatch.setattr(ps, "SCHEMA_VERSION", 1)
    return folder


def test_older_version_offers_and_performs_rollback(tmp_path, monkeypatch):
    folder = _upgraded_then_downgraded(tmp_path, monkeypatch)
    svc = service()
    opened = svc.open({"path": str(folder)})
    assert opened["read_only"] is True and opened["read_only_reason"] == "newer_schema"
    assert opened["rollback"]["schema_version"] == 1
    assert opened["rollback"]["file"].startswith("upgrade-backups/project-v1-")

    out = svc.rollback_upgrade({})
    assert out["read_only"] is False and out["schema_version"] == 1 and out["rollback"] is None
    assert out["rolled_back"]["from_version"] == 2 and out["rolled_back"]["to_version"] == 1
    assert _meta(folder)["schema_version"] == "1"
    assert "sample_note" not in _tables(folder / ps.DB_NAME)
    kept = folder / out["rolled_back"]["kept"]
    assert kept.is_file() and "-before-rollback-" in kept.name
    with sqlite3.connect(kept) as c:  # the newer version's database, with its later work, is kept
        assert dict(c.execute("SELECT key, value FROM meta"))["schema_version"] == "2"
        assert c.execute("SELECT name FROM project").fetchone()[0] == "Renamed in newer version (sample)"
    svc.update({"name": "Edited after rollback (sample)"})  # writable again
    svc.close({})


def test_kept_copy_is_not_offered_as_a_rollback_target(tmp_path, monkeypatch):
    folder = _upgraded_then_downgraded(tmp_path, monkeypatch)
    svc = service()
    svc.open({"path": str(folder)})
    svc.rollback_upgrade({})
    svc.close({})
    _as_v2(monkeypatch)
    service().open({"path": str(folder)})  # upgraded again by the newer build
    monkeypatch.setattr(ps, "SCHEMA_VERSION", 1)
    again = service().open({"path": str(folder)})
    assert "-before-rollback-" not in again["rollback"]["file"]


def test_no_rollback_without_a_pre_upgrade_copy(tmp_path, monkeypatch):
    folder = _upgraded_then_downgraded(tmp_path, monkeypatch)
    for p in (folder / ps.UPGRADE_BACKUP_DIR).iterdir():
        p.unlink()
    svc = service()
    assert svc.open({"path": str(folder)})["rollback"] is None
    with pytest.raises(RpcError) as e:
        svc.rollback_upgrade({})
    assert err(e) == ps.ROLLBACK_UNAVAILABLE


def test_damaged_copy_is_not_offered(tmp_path, monkeypatch):
    folder = _upgraded_then_downgraded(tmp_path, monkeypatch)
    for p in (folder / ps.UPGRADE_BACKUP_DIR).iterdir():
        p.write_bytes(b"not a database (sample)")
    assert service().open({"path": str(folder)})["rollback"] is None


def test_rollback_only_for_newer_projects(tmp_path):
    svc = service()
    svc.open({"path": str(make(tmp_path))})
    with pytest.raises(RpcError) as e:
        svc.rollback_upgrade({})
    assert err(e) == ps.ROLLBACK_UNAVAILABLE
    with pytest.raises(RpcError) as e:
        svc.rollback_upgrade({"file": "../../x"})
    assert err(e) == ps.INVALID_PARAMS


def test_rollback_needs_a_usable_licence_and_changes_nothing(tmp_path, monkeypatch):
    folder = _upgraded_then_downgraded(tmp_path, monkeypatch)
    svc = service(status(State.EXPIRED))
    svc.open({"path": str(folder)})
    with pytest.raises(RpcError) as e:
        svc.rollback_upgrade({})
    assert err(e) == ps.LICENSE_READ_ONLY
    assert _meta(folder)["schema_version"] == "2"


def test_rollback_refused_while_open_elsewhere(tmp_path, monkeypatch):
    folder = _upgraded_then_downgraded(tmp_path, monkeypatch)
    svc = service()
    svc.open({"path": str(folder)})
    other = ProjectLock(folder)
    other.acquire()
    try:
        with pytest.raises(RpcError) as e:
            svc.rollback_upgrade({})
        assert err(e) == ps.IN_USE
    finally:
        other.release()
    assert _meta(folder)["schema_version"] == "2"


def test_rollback_without_space_changes_nothing(tmp_path, monkeypatch):
    folder = _upgraded_then_downgraded(tmp_path, monkeypatch)
    svc = service(free=1)
    svc.open({"path": str(folder)})
    with pytest.raises(RpcError) as e:
        svc.rollback_upgrade({})
    assert err(e) == ps.DISK_FULL
    assert _meta(folder)["schema_version"] == "2"
    assert not any("-before-rollback-" in p.name for p in (folder / ps.UPGRADE_BACKUP_DIR).iterdir())
