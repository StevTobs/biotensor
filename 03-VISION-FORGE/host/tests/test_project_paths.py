"""BT-06.02.33 F-1 / F-2: paths stored in project.db are untrusted (a project can come from someone else)."""
from __future__ import annotations

import os
import sqlite3

import pytest

from bt_forge_host.project_paths import inside, is_safe_relative

from .test_autolabel import project, rows
from .test_project_service import err


@pytest.mark.parametrize("value", ["images/ab/abc.jpg", "masks/1-2026-0.png", "runs/3/best.pt"])
def test_normal_project_paths_are_accepted(value, tmp_path):
    assert is_safe_relative(value)
    assert inside(tmp_path, value) == (tmp_path / value).resolve()


@pytest.mark.parametrize("value", [None, "", "/etc/passwd", "C:/Users/x/file.txt", "C:file.txt", r"..\x",
                                   "../outside.txt", "masks/../../outside.txt", "\\\\server\\share\\x",
                                   "masks/./x.png", "masks//x.png", "file.txt:stream", "a\x00b", 7])
def test_paths_that_leave_the_project_are_refused(value, tmp_path):
    assert not is_safe_relative(value)
    assert inside(tmp_path, value) is None


def _plant(folder, sql: str, *args) -> None:
    with sqlite3.connect(folder / "project.db") as c:
        c.execute(sql, args)


def test_clear_suggestions_never_deletes_a_file_outside_the_project(tmp_path):
    svc, _ds, _shapes, projects, folder, cid, ids = project(tmp_path, "instance-segmentation")
    victim = tmp_path / "outside" / "victim.txt"
    victim.parent.mkdir()
    victim.write_text("user file", encoding="utf-8")
    rel = os.path.relpath(victim, folder).replace("\\", "/")  # ../../outside/victim.txt or similar
    # written behind the app's back while open, as a crafted project would contain it
    _plant(folder, "INSERT INTO annotation (image_id, class_id, kind, geometry, mask_path, origin, confidence, review, "
                   "updated_at) VALUES (?, ?, 'mask', '[1,1,2,2]', ?, 'model', 0.5, 'none', '2026-12-17T00:00:00Z')",
           ids[0], cid, rel)
    assert svc.clear({})["removed"] == 1
    assert victim.read_text(encoding="utf-8") == "user file"
    assert rows(folder, "SELECT COUNT(*) FROM annotation WHERE mask_path = ?", rel) == [(0,)]
    projects.close({})


@pytest.mark.parametrize(("table", "sql"), [
    ("annotation", "INSERT INTO annotation (image_id, class_id, kind, geometry, mask_path, origin, confidence, review, "
                   "updated_at) VALUES ({img}, {cid}, 'mask', '[1,1,2,2]', '/tmp/x.png', 'manual', NULL, 'none', "
                   "'2026-12-17T00:00:00Z')"),
    ("image", "UPDATE image SET path = '../../../Users/someone/Documents/secret.docx' WHERE id = {img}"),
])
def test_project_with_a_path_leaving_its_folder_is_refused_at_open(tmp_path, table, sql):
    _svc, _ds, _shapes, projects, folder, cid, ids = project(tmp_path, "instance-segmentation")
    projects.close({})
    _plant(folder, sql.format(img=ids[0], cid=cid))
    with pytest.raises(Exception) as e:
        projects.open({"path": str(folder)})
    assert err(e) == "BT-ENG-2011", table  # "the project database is damaged": nothing is read or deleted
