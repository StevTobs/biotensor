"""BT-04.01.09 Import / Export Project: a backup / export file becomes a new Project (synthetic sample data)."""
from __future__ import annotations

import json
import sqlite3
import zipfile
from pathlib import Path

import pytest

from bt_forge_host.backup import (
    BACKUP_NO_SPACE,
    IMPORT_INVALID,
    BackupService,
)
from bt_forge_host.project_service import ProjectService
from bt_forge_host.rpc import INVALID_PARAMS, RpcError

from .test_backup import backup_setup, run_backup
from .test_dataset import wait
from .test_project_service import err
from .test_project_settings import Licence


@pytest.fixture
def exported(tmp_path):
    svc, _ds, projects, jobs, _folder, dest = backup_setup(tmp_path)
    archive = dest / run_backup(svc, jobs, dest)["result"]["file"]
    projects.close({})
    target = tmp_path / "elsewhere"
    target.mkdir()
    return svc, jobs, archive, target


def run_import(svc: BackupService, jobs, archive: Path, location: Path) -> dict:
    started = svc.import_project({"archive": str(archive), "location": str(location)})
    return wait(jobs, started["job_id"])


def files_under(folder: Path) -> list[str]:
    return sorted(p.relative_to(folder).as_posix() for p in folder.rglob("*") if p.is_file())


def test_import_makes_a_project_that_opens_with_the_same_data(exported):
    svc, jobs, archive, target = exported
    job = run_import(svc, jobs, archive, target)
    assert job["status"] == "completed", job
    folder = Path(job["result"]["path"])
    assert folder.parent == target and folder.name == "Sample" and job["result"]["name"] == "Sample"
    other = ProjectService("0.1.0", Licence())
    info = other.open({"path": str(folder)})
    assert info["name"] == "Sample" and info["read_only"] is False
    c = sqlite3.connect(folder / "project.db")
    assert c.execute("SELECT COUNT(*) FROM image").fetchone()[0] == 6
    c.close()
    assert sum(f.startswith("images/") for f in files_under(folder)) == 6
    other.close({})
    assert not [p for p in target.iterdir() if p.name.startswith(".")]


def test_import_twice_gets_a_new_folder_name(exported):
    svc, jobs, archive, target = exported
    a = run_import(svc, jobs, archive, target)["result"]["path"]
    b = run_import(svc, jobs, archive, target)["result"]["path"]
    assert Path(a).name == "Sample" and Path(b).name == "Sample (2)"


def rewrite(archive: Path, out: Path, change) -> Path:
    with zipfile.ZipFile(archive) as zf:
        items = {n: zf.read(n) for n in zf.namelist()}
    manifest = json.loads(items["backup.json"])
    change(items, manifest)
    items["backup.json"] = json.dumps(manifest).encode()
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as zf:
        for n, b in items.items():
            zf.writestr(n, b)
    return out


@pytest.mark.parametrize("name", ["../evil.txt", "/abs.txt", "images/../../evil.txt", "C:/evil.txt",
                                  "images\\..\\evil.txt", "other/file.txt"])
def test_unsafe_entry_names_are_refused_before_writing(exported, tmp_path, name):
    svc, _jobs, archive, target = exported

    def add(items, manifest):
        items[name] = b"x"
        manifest["files"].append({"path": name, "bytes": 1, "sha256": "0" * 64})

    bad = rewrite(archive, tmp_path / "bad.zip", add)
    with pytest.raises(RpcError) as e:
        svc.import_project({"archive": str(bad), "location": str(target)})
    assert err(e) == IMPORT_INVALID
    assert list(target.iterdir()) == []
    assert not (tmp_path / "evil.txt").exists()


def test_extra_files_not_in_the_manifest_are_refused(exported, tmp_path):
    svc, _jobs, archive, target = exported
    bad = rewrite(archive, tmp_path / "bad.zip", lambda items, m: items.__setitem__("images/x.png", b"x"))
    with pytest.raises(RpcError) as e:
        svc.import_project({"archive": str(bad), "location": str(target)})
    assert err(e) == IMPORT_INVALID


def test_a_changed_file_fails_during_extraction_and_leaves_nothing(exported, tmp_path):
    svc, jobs, archive, target = exported

    def tamper(items, manifest):
        entry = next(f for f in manifest["files"] if f["path"].startswith("images/"))
        items[entry["path"]] = bytes(len(items[entry["path"]]))  # same size, different content

    bad = rewrite(archive, tmp_path / "bad.zip", tamper)
    job = run_import(svc, jobs, bad, target)
    assert job["status"] == "failed" and job["error"]["code"] == IMPORT_INVALID
    assert list(target.iterdir()) == []


def test_a_database_that_is_not_a_project_is_refused(exported, tmp_path):
    svc, jobs, archive, target = exported

    def swap(items, manifest):
        db = tmp_path / "x.db"
        c = sqlite3.connect(db)
        c.execute("CREATE TABLE t (a)")
        c.commit()
        c.close()
        items["project.db"] = db.read_bytes()
        entry = next(f for f in manifest["files"] if f["path"] == "project.db")
        import hashlib
        entry["bytes"] = len(items["project.db"])
        entry["sha256"] = hashlib.sha256(items["project.db"]).hexdigest()

    bad = rewrite(archive, tmp_path / "bad.zip", swap)
    job = run_import(svc, jobs, bad, target)
    assert job["status"] == "failed" and job["error"]["code"] == IMPORT_INVALID
    assert list(target.iterdir()) == []


def test_newer_format_and_other_files_are_refused(exported, tmp_path):
    svc, _jobs, archive, target = exported
    newer = rewrite(archive, tmp_path / "newer.zip", lambda i, m: m.__setitem__("format_version", 99))
    with pytest.raises(RpcError) as e:
        svc.import_project({"archive": str(newer), "location": str(target)})
    assert err(e) == IMPORT_INVALID and e.value.data["reason"] == "newer_format"
    plain = tmp_path / "plain.zip"
    with zipfile.ZipFile(plain, "w") as zf:
        zf.writestr("hello.txt", "x")
    not_zip = tmp_path / "fake.zip"
    not_zip.write_bytes(b"not a zip")
    for f in (plain, not_zip):
        with pytest.raises(RpcError) as e:
            svc.import_project({"archive": str(f), "location": str(target)})
        assert err(e) == IMPORT_INVALID


def test_zip_bomb_ratio_is_refused(exported, tmp_path):
    svc, _jobs, archive, target = exported

    def bomb(items, manifest):
        import hashlib
        data = bytes(50 * 1024 * 1024)
        items["runs/1/big.bin"] = data
        manifest["files"].append({"path": "runs/1/big.bin", "bytes": len(data),
                                  "sha256": hashlib.sha256(data).hexdigest()})

    bad = rewrite(archive, tmp_path / "bomb.zip", bomb)
    with pytest.raises(RpcError) as e:
        svc.import_project({"archive": str(bad), "location": str(target)})
    assert err(e) == IMPORT_INVALID


def test_not_enough_space_is_refused(tmp_path):
    svc, _ds, projects, jobs, _f, dest = backup_setup(tmp_path)
    archive = dest / run_backup(svc, jobs, dest)["result"]["file"]
    small = BackupService(projects, jobs, "0.1.0", disk_free=lambda _p: 10)
    with pytest.raises(RpcError) as e:
        small.import_project({"archive": str(archive), "location": str(dest)})
    assert err(e) == BACKUP_NO_SPACE


@pytest.mark.parametrize("params", [{}, {"archive": "relative.zip", "location": "C:/"}, {"archive": 5}])
def test_bad_parameters(exported, params):
    svc, *_ = exported
    with pytest.raises(RpcError) as e:
        svc.import_project(params)
    assert e.value.code == INVALID_PARAMS


def test_missing_or_non_zip_file(exported, tmp_path):
    svc, _jobs, _archive, target = exported
    txt = tmp_path / "x.txt"
    txt.write_text("x")
    for f in (tmp_path / "missing.zip", txt):
        with pytest.raises(RpcError) as e:
            svc.import_project({"archive": str(f), "location": str(target)})
        assert err(e) == IMPORT_INVALID
