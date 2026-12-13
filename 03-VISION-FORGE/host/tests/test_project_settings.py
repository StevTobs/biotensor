"""BT-04.01.07 Project Settings: read the open project's details, rename it, change its task (synthetic data)."""
from __future__ import annotations

import sqlite3
from pathlib import Path

import pytest
from bt_license_client import State

from bt_forge_host.project_service import (
    DAMAGED,
    INVALID_NAME,
    LICENSE_READ_ONLY,
    NO_OPEN_PROJECT,
    PROJECT_READ_ONLY,
    TASK_LOCKED,
    TASK_NOT_LICENSED,
    ProjectService,
)
from bt_forge_host.recent_projects import RecentProjects
from bt_forge_host.rpc import INVALID_PARAMS, RpcError

from .test_project_service import NO_SEGMENTATION, err, service, status


class Licence:
    """A licence that can change while the project is open (e.g. it expires)."""

    def __init__(self, st=None):
        self.st = status() if st is None else st

    def __call__(self):
        return self.st


def opened(tmp_path: Path, licence: Licence | None = None, **kw) -> tuple[ProjectService, Path]:
    folder = Path(service().create({"name": "Sample", "task": "detection", "location": str(tmp_path)})["path"])
    lic = licence or Licence()
    svc = ProjectService("0.1.0", lic, **kw)
    svc.open({"path": str(folder)})
    return svc, folder


def db_row(folder: Path) -> tuple[str, str, str]:
    c = sqlite3.connect(folder / "project.db")
    try:
        return c.execute("SELECT name, task, updated_at FROM project").fetchone()
    finally:
        c.close()


def add_annotation(svc: ProjectService) -> None:
    conn = svc._open.conn  # test only: put data in the open project as the Dataset / Annotation steps will
    with conn:
        conn.execute("INSERT INTO class (name, color) VALUES ('shrimp', '#FF0000')")
        conn.execute("INSERT INTO source (kind, origin, imported_at) VALUES ('images', 'D:/sample', '2026-12-14')")
        conn.execute("INSERT INTO image (source_id, path, sha256, width, height, created_at) "
                     "VALUES (1, 'images/a.jpg', ?, 10, 10, '2026-12-14')", ("0" * 64,))
        conn.execute("INSERT INTO annotation (image_id, class_id, kind, geometry, updated_at) "
                     "VALUES (1, 1, 'box', '[0,0,1,1]', '2026-12-14')")


def add_training_run(svc: ProjectService) -> None:
    conn = svc._open.conn
    with conn:
        conn.execute("INSERT INTO dataset_version (name, split_seed, split_by, ratios, created_at, manifest_sha256) "
                     "VALUES ('v1', 1, 'image', '{}', '2026-12-14', ?)", ("0" * 64,))
        conn.execute("INSERT INTO training_run (version_id, base_model, config, status) "
                     "VALUES (1, 'sample-model', '{}', 'queued')")


# ------------------------------------------------------------------ reading


def test_settings_show_the_project_and_what_it_holds(tmp_path):
    svc, folder = opened(tmp_path)
    s = svc.settings({})
    assert s["name"] == "Sample" and s["task"] == "detection" and s["path"] == str(folder)
    assert s["images"] == s["annotations"] == s["classes"] == s["training_runs"] == s["models"] == 0
    assert s["task_locked"] is False and s["read_only"] is False
    assert s["size_bytes"] > 0 and s["size_files"] >= 1 and s["size_complete"] is True
    assert s["schema_version"] == 1 and s["created_with_app_version"]


def test_settings_without_an_open_project(tmp_path):
    with pytest.raises(RpcError) as e:
        service().settings({})
    assert err(e) == NO_OPEN_PROJECT


def test_size_scan_stops_on_very_large_projects(tmp_path, monkeypatch):
    from bt_forge_host import project_service as ps
    monkeypatch.setattr(ps, "SIZE_SCAN_MAX_FILES", 2)
    svc, folder = opened(tmp_path)
    for i in range(5):
        (folder / "images" / f"{i}.jpg").write_bytes(b"x" * 10)
    s = svc.settings({})
    assert s["size_complete"] is False and s["size_files"] == 2


# ------------------------------------------------------------------ rename


def test_rename_changes_the_database_not_the_folder(tmp_path):
    rec = RecentProjects(tmp_path / "profile")
    (tmp_path / "work").mkdir()
    svc, folder = opened(tmp_path / "work", recent=rec)
    before = db_row(folder)[2]
    out = svc.update({"name": "  Shrimp HP ตัวอย่าง  "})
    assert out["name"] == "Shrimp HP ตัวอย่าง"
    name, task, updated = db_row(folder)
    assert name == "Shrimp HP ตัวอย่าง" and task == "detection" and updated >= before
    assert folder.is_dir() and folder.name == "Sample"
    assert svc.current({})["name"] == "Shrimp HP ตัวอย่าง"
    assert [e["name"] for e in rec.list()] == ["Shrimp HP ตัวอย่าง"]


def test_rename_survives_close_and_reopen(tmp_path):
    svc, folder = opened(tmp_path)
    svc.update({"name": "Renamed"})
    svc.close({})
    assert svc.open({"path": str(folder)})["name"] == "Renamed"


@pytest.mark.parametrize(("name", "reason"), [("", "empty"), ("x" * 81, "too_long"), ("a/b", "forbidden_character"),
                                              ("CON", "reserved"), ("dot.", "trailing_dot")])
def test_invalid_names_change_nothing(tmp_path, name, reason):
    svc, folder = opened(tmp_path)
    with pytest.raises(RpcError) as e:
        svc.update({"name": name})
    assert err(e) == INVALID_NAME and e.value.data["reason"] == reason
    assert db_row(folder)[0] == "Sample"


def test_same_name_is_not_a_change(tmp_path):
    svc, folder = opened(tmp_path)
    before = db_row(folder)
    svc.update({"name": "Sample"})
    assert db_row(folder) == before


# ------------------------------------------------------------------ task


def test_task_can_change_while_the_project_is_empty(tmp_path):
    svc, folder = opened(tmp_path)
    out = svc.update({"task": "classification"})
    assert out["task"] == "classification" and out["task_included"] is True
    assert db_row(folder)[1] == "classification"


def test_task_is_locked_once_there_are_annotations(tmp_path):
    svc, folder = opened(tmp_path)
    add_annotation(svc)
    s = svc.settings({})
    assert s["task_locked"] is True and (s["images"], s["annotations"], s["classes"]) == (1, 1, 1)
    with pytest.raises(RpcError) as e:
        svc.update({"name": "Also renamed", "task": "classification"})
    assert err(e) == TASK_LOCKED
    assert db_row(folder)[:2] == ("Sample", "detection")  # nothing changed, the rename included


def test_task_is_locked_once_there_is_a_training_run(tmp_path):
    svc, folder = opened(tmp_path)
    add_training_run(svc)
    assert svc.settings({})["task_locked"] is True and svc.settings({})["training_runs"] == 1
    with pytest.raises(RpcError) as e:
        svc.update({"task": "classification"})
    assert err(e) == TASK_LOCKED
    assert db_row(folder)[1] == "detection"


def test_task_outside_the_licence_is_refused_by_has(tmp_path):
    svc, folder = opened(tmp_path, Licence(status(entitlements=NO_SEGMENTATION)))
    with pytest.raises(RpcError) as e:
        svc.update({"task": "instance-segmentation"})
    assert err(e) == TASK_NOT_LICENSED and e.value.data["feature"] == "forge.task.segmentation"
    assert db_row(folder)[1] == "detection"


@pytest.mark.parametrize("params", [{}, {"task": "pose"}, {"name": "A", "extra": 1}, {"task": None}, {"name": 7}])
def test_malformed_updates(tmp_path, params):
    svc, folder = opened(tmp_path)
    with pytest.raises(RpcError) as e:
        svc.update(params)
    assert err(e) in (INVALID_PARAMS, INVALID_NAME)
    assert db_row(folder)[:2] == ("Sample", "detection")


# ------------------------------------------------------------------ read-only, licence, failures


def test_read_only_project_can_be_viewed_not_changed(tmp_path):
    svc, folder = opened(tmp_path, Licence(status(State.EXPIRED)))
    assert svc.settings({})["read_only"] is True
    with pytest.raises(RpcError) as e:
        svc.update({"name": "Nope"})
    assert err(e) == PROJECT_READ_ONLY and e.value.data["read_only_reason"] == "licence"
    assert db_row(folder)[0] == "Sample"


def test_licence_lost_while_open_blocks_changes(tmp_path):
    lic = Licence()
    svc, folder = opened(tmp_path, lic)
    lic.st = status(State.REVOKED)
    with pytest.raises(RpcError) as e:
        svc.update({"name": "Nope"})
    assert err(e) == LICENSE_READ_ONLY
    assert db_row(folder)[0] == "Sample"


def test_update_without_an_open_project(tmp_path):
    with pytest.raises(RpcError) as e:
        service().update({"name": "A"})
    assert err(e) == NO_OPEN_PROJECT


def test_missing_project_row_is_reported_as_damaged(tmp_path):
    svc, _folder = opened(tmp_path)
    with svc._open.conn as c:
        c.execute("DELETE FROM project")
    with pytest.raises(RpcError) as e:
        svc.update({"name": "A"})
    assert err(e) == DAMAGED


def test_log_never_contains_the_project_name(tmp_path, capsys):
    svc, _folder = opened(tmp_path)
    svc.update({"name": "Secret Customer Line"})
    captured = capsys.readouterr()
    assert "Secret Customer Line" not in captured.err + captured.out


def test_handlers_are_registered():
    handlers = service().handlers()
    assert {"project.settings", "project.update"} <= set(handlers)
