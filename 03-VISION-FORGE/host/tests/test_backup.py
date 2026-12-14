"""BT-04.01.08 Project Backup (synthetic sample images generated in the test)."""
from __future__ import annotations

import hashlib
import json
import sqlite3
import zipfile
from pathlib import Path

import pytest
from bt_license_client import State

from bt_forge_host.backup import (
    BACKUP_BUSY,
    BACKUP_DESTINATION,
    BACKUP_FAILED,
    BACKUP_NO_SPACE,
    BackupService,
    backup_name,
    project_files,
    verify_backup,
)
from bt_forge_host.rpc import INVALID_PARAMS, RpcError

from .test_dataset import make_images, run_import, setup, wait
from .test_project_service import err, status


def backup_setup(tmp_path: Path, licence=None, **kw):
    ds, projects, jobs, folder = setup(tmp_path, licence=licence)
    run_import(ds, jobs, make_images(tmp_path / "src", 6))
    ds.create_class({"name": "ดี"})
    dest = tmp_path / "backups"
    dest.mkdir()
    return BackupService(projects, jobs, "0.1.0", **kw), ds, projects, jobs, folder, dest


def run_backup(svc: BackupService, jobs, dest: Path) -> dict:
    return wait(jobs, svc.backup({"destination": str(dest)})["job_id"])


def test_backup_holds_database_files_and_manifest(tmp_path):
    svc, _ds, projects, jobs, _folder, dest = backup_setup(tmp_path)
    job = run_backup(svc, jobs, dest)
    assert job["status"] == "completed", job
    zips = list(dest.iterdir())
    assert [p.name for p in zips] == [job["result"]["file"]] and zips[0].suffix == ".zip"
    manifest = verify_backup(zips[0])
    assert manifest["project"]["name"] == "Sample" and manifest["format_version"] == 1
    paths = {e["path"] for e in manifest["files"]}
    assert "project.db" in paths
    assert sum(p.startswith("images/") for p in paths) == 6
    assert not any(p.startswith("thumbs/") or p.endswith("project.lock") for p in paths)
    with zipfile.ZipFile(zips[0]) as zf:
        img = next(e for e in manifest["files"] if e["path"].startswith("images/"))
        assert hashlib.sha256(zf.read(img["path"])).hexdigest() == img["sha256"]
        db = tmp_path / "restored.db"
        db.write_bytes(zf.read("project.db"))
    c = sqlite3.connect(db)
    assert c.execute("SELECT COUNT(*) FROM image").fetchone()[0] == 6
    assert c.execute("SELECT name FROM class").fetchone()[0] == "ดี"
    c.close()
    assert projects.settings({})["last_backup_at"] == manifest["created_at"]
    assert not list(dest.glob("*.part")) and not list(dest.glob(".*.tmp"))


def test_backup_while_project_is_open_does_not_change_it(tmp_path):
    svc, ds, _p, jobs, folder, dest = backup_setup(tmp_path)
    before = sorted(str(p) for p in project_files(folder))
    run_backup(svc, jobs, dest)
    assert sorted(str(p) for p in project_files(folder)) == before
    assert ds.stats({})["images"] == 6  # still usable after the backup


def test_read_only_project_can_still_be_backed_up(tmp_path):
    from .test_project_settings import Licence
    lic = Licence()
    svc, _ds, _projects, jobs, _f, dest = backup_setup(tmp_path, licence=lic)
    lic.st = status(State.EXPIRED)
    job = run_backup(svc, jobs, dest)
    assert job["status"] == "completed"


@pytest.mark.parametrize("bad", [None, "", "relative/path", 5, "x\x00y"])
def test_destination_must_be_an_absolute_folder(tmp_path, bad):
    svc, *_ = backup_setup(tmp_path)
    with pytest.raises(RpcError) as e:
        svc.backup({"destination": bad})
    assert e.value.code == INVALID_PARAMS


def test_missing_destination_or_inside_the_project_is_refused(tmp_path):
    svc, _ds, _p, _jobs, folder, _dest = backup_setup(tmp_path)
    with pytest.raises(RpcError) as e:
        svc.backup({"destination": str(tmp_path / "nope")})
    assert err(e) == BACKUP_DESTINATION and e.value.data["reason"] == "missing"
    with pytest.raises(RpcError) as e:
        svc.backup({"destination": str(folder / "images")})
    assert err(e) == BACKUP_DESTINATION and e.value.data["reason"] == "inside_project"


def test_not_enough_space_is_refused_before_writing(tmp_path):
    svc, _ds, _p, _jobs, _f, dest = backup_setup(tmp_path, disk_free=lambda _p: 1000)
    with pytest.raises(RpcError) as e:
        svc.backup({"destination": str(dest)})
    assert err(e) == BACKUP_NO_SPACE and e.value.data["needed"] > 1000
    assert list(dest.iterdir()) == []


def test_backup_refused_while_files_are_changing(tmp_path):
    svc, ds, _p, jobs, _f, dest = backup_setup(tmp_path)
    started = ds.import_images({"paths": [str(p) for p in make_images(tmp_path / "more", 30, seed=5)]})
    try:
        if jobs.running("import"):
            with pytest.raises(RpcError) as e:
                svc.backup({"destination": str(dest)})
            assert err(e) == BACKUP_BUSY
    finally:
        wait(jobs, started["job_id"])


def test_cancelled_backup_leaves_nothing(tmp_path):
    svc, _ds, _p, jobs, _f, dest = backup_setup(tmp_path)
    job_id = svc.backup({"destination": str(dest)})["job_id"]
    jobs.cancel({"id": job_id})
    job = wait(jobs, job_id)
    if job["status"] == "cancelled":
        assert list(dest.iterdir()) == []


def test_write_failure_leaves_nothing(tmp_path, monkeypatch):
    svc, _ds, _p, jobs, _f, dest = backup_setup(tmp_path)

    def broken(*_a, **_k):
        raise OSError("disk went away")

    monkeypatch.setattr(zipfile.ZipFile, "write", broken)
    job = run_backup(svc, jobs, dest)
    assert job["status"] == "failed" and job["error"]["code"] == BACKUP_FAILED
    assert list(dest.iterdir()) == []


def test_verify_detects_a_damaged_backup(tmp_path):
    svc, _ds, _p, jobs, _f, dest = backup_setup(tmp_path)
    path = dest / run_backup(svc, jobs, dest)["result"]["file"]
    with zipfile.ZipFile(path) as zf:
        items = {n: zf.read(n) for n in zf.namelist()}
    manifest = json.loads(items["backup.json"])
    manifest["files"][1]["sha256"] = "0" * 64
    items["backup.json"] = json.dumps(manifest).encode()
    bad = dest / "tampered.zip"
    with zipfile.ZipFile(bad, "w") as zf:
        for n, b in items.items():
            zf.writestr(n, b)
    with pytest.raises(ValueError):
        verify_backup(bad)


def test_backup_needs_an_open_project(tmp_path):
    svc, _ds, projects, _jobs, _f, dest = backup_setup(tmp_path)
    projects.close({})
    with pytest.raises(RpcError):
        svc.backup({"destination": str(dest)})


def test_backup_file_name_is_safe():
    from datetime import UTC, datetime
    when = datetime(2026, 12, 14, 10, 30, 5, tzinfo=UTC)
    assert backup_name("Shrimp HP ตัวอย่าง", when) == "Shrimp-HP-ตัวอย่าง-backup-20261214-103005.zip"
    assert backup_name("../..", when) == "project-backup-20261214-103005.zip"
