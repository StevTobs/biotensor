"""BT-04.01.10 Auto Save / BT-04.01.11 Crash Recovery (sample data)."""
from __future__ import annotations

import json
import sqlite3
from pathlib import Path

from bt_forge_host.project_service import INTERRUPTED, ProjectService

from .test_dataset import make_images, run_import, setup
from .test_project_settings import Licence


def crash(projects: ProjectService, folder: Path) -> None:
    """Simulates a crash: the process ends without close(); its lock file stays behind with a dead pid."""
    current = projects._open
    assert current is not None
    current.conn.close()
    projects._open = None
    lock = folder / "project.lock"
    info = json.loads(lock.read_text("utf-8"))
    info["pid"] = 999_999_999  # no such process on this computer
    lock.write_text(json.dumps(info), "utf-8")


def test_changes_are_saved_immediately_and_survive_a_crash(tmp_path):
    ds, projects, jobs, folder = setup(tmp_path)
    run_import(ds, jobs, make_images(tmp_path / "src", 3))
    cid = ds.create_class({"name": "ดี"})["id"]
    ds.set_label({"image_ids": [1, 2], "class_id": cid})
    crash(projects, folder)  # no save, no close
    again = ProjectService("0.1.0", Licence())
    info = again.open({"path": str(folder)})
    assert info["read_only"] is False and info["recovered"] is None
    c = again._open.conn
    assert c.execute("SELECT COUNT(*) FROM annotation WHERE kind = 'label'").fetchone()[0] == 2
    again.close({})


def test_interrupted_training_and_half_written_files_are_cleaned_up(tmp_path):
    ds, projects, jobs, folder = setup(tmp_path)
    run_import(ds, jobs, make_images(tmp_path / "src", 2))
    conn = projects._open.conn
    with conn:
        conn.execute("INSERT INTO dataset_version (name, split_seed, split_by, ratios, created_at, manifest_sha256) "
                     "VALUES ('v', 1, 'image', '{}', '2026-12-14', 'x')")
        conn.execute("INSERT INTO training_run (version_id, base_model, config, status, started_at) "
                     "VALUES (1, 'resnet18', '{}', 'running', '2026-12-14')")
    (folder / "runs" / "1").mkdir(parents=True)
    (folder / "runs" / "1" / "STOP").write_text("")
    (folder / "images" / "ab").mkdir(parents=True, exist_ok=True)
    (folder / "images" / "ab" / "x.png.part").write_bytes(b"half")
    crash(projects, folder)

    again = ProjectService("0.1.0", Licence())
    info = again.open({"path": str(folder)})
    assert info["recovered"] == {"interrupted_runs": 1, "temp_files": 2}
    status, code = again._open.conn.execute(
        "SELECT status, error_code FROM training_run").fetchone()
    assert (status, code) == ("failed", INTERRUPTED)
    assert not (folder / "images" / "ab" / "x.png.part").exists()
    assert not (folder / "runs" / "1" / "STOP").exists()
    again.close({})
    # Nothing left to recover the next time
    third = ProjectService("0.1.0", Licence())
    assert third.open({"path": str(folder)})["recovered"] is None
    third.close({})


def test_read_only_open_does_not_touch_the_project(tmp_path):
    from bt_license_client import State

    from .test_project_service import status
    _ds, projects, _jobs, folder = setup(tmp_path)
    (folder / "images" / "y.part").write_bytes(b"x")
    crash(projects, folder)
    ro = ProjectService("0.1.0", Licence(status(State.EXPIRED)))
    info = ro.open({"path": str(folder)})
    assert info["read_only"] is True and info["recovered"] is None
    assert (folder / "images" / "y.part").exists()
    ro.close({})
    c = sqlite3.connect(folder / "project.db")
    c.close()
