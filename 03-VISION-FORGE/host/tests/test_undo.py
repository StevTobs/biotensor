"""BT-04.01.12 Undo / Redo of dataset edits (sample data)."""
from __future__ import annotations

import pytest

from bt_forge_host.dataset import UNDO_CONFLICT
from bt_forge_host.rpc import RpcError

from .test_dataset import make_images, run_import, setup
from .test_project_service import err


def labels(ds) -> dict[int, int | None]:
    return {i["id"]: i["class_id"] for i in ds.list_images({"filter": "all", "limit": 500})["items"]}


@pytest.fixture
def ready(tmp_path):
    ds, projects, jobs, _folder = setup(tmp_path)
    run_import(ds, jobs, make_images(tmp_path / "src", 3))
    return ds, projects


def test_label_undo_and_redo_restore_the_previous_labels(ready):
    ds, _p = ready
    a = ds.create_class({"name": "a"})["id"]
    b = ds.create_class({"name": "b"})["id"]
    ds.set_label({"image_ids": [1, 2], "class_id": a})
    ds.set_label({"image_ids": [2, 3], "class_id": b})
    assert labels(ds) == {1: a, 2: b, 3: b}
    assert ds.history({})["undo"] == "ติดป้าย 2 รูป"
    ds.undo({})
    assert labels(ds) == {1: a, 2: a, 3: None}
    ds.redo({})
    assert labels(ds) == {1: a, 2: b, 3: b}
    ds.undo({})
    ds.undo({})
    assert labels(ds) == {1: None, 2: None, 3: None}


def test_a_new_change_clears_redo(ready):
    ds, _p = ready
    a = ds.create_class({"name": "a"})["id"]
    ds.set_label({"image_ids": [1], "class_id": a})
    ds.undo({})
    assert ds.history({})["redo"] is not None
    ds.set_label({"image_ids": [2], "class_id": a})
    assert ds.history({})["redo"] is None


def test_delete_class_undo_brings_back_class_and_its_labels(ready):
    ds, _p = ready
    a = ds.create_class({"name": "a"})["id"]
    ds.set_label({"image_ids": [1, 3], "class_id": a})
    ds.delete_class({"id": a})
    assert ds.classes({})["classes"] == [] and labels(ds)[1] is None
    ds.undo({})
    assert [c["name"] for c in ds.classes({})["classes"]] == ["a"]
    assert labels(ds) == {1: a, 2: None, 3: a}
    ds.redo({})
    assert ds.classes({})["classes"] == [] and labels(ds)[3] is None


def test_rename_and_create_class_undo(ready):
    ds, _p = ready
    a = ds.create_class({"name": "a"})["id"]
    ds.update_class({"id": a, "name": "ดี"})
    ds.undo({})
    assert ds.classes({})["classes"][0]["name"] == "a"
    ds.undo({})
    assert ds.classes({})["classes"] == []
    ds.redo({})
    assert ds.classes({})["classes"][0]["name"] == "a"


def test_remove_images_undo(ready):
    ds, _p = ready
    ds.remove({"image_ids": [1, 2]})
    assert ds.stats({})["images"] == 1
    ds.undo({})
    assert ds.stats({})["images"] == 3
    ds.redo({})
    assert ds.stats({})["images"] == 1


def test_nothing_to_undo_and_history_ends_with_the_project(ready):
    ds, projects = ready
    with pytest.raises(RpcError) as e:
        ds.undo({})
    assert err(e) == UNDO_CONFLICT
    ds.create_class({"name": "a"})
    projects.close({})
    with pytest.raises(RpcError):
        ds.undo({})


def test_a_conflicting_undo_clears_history_instead_of_corrupting(ready):
    ds, _p = ready
    a = ds.create_class({"name": "a"})["id"]
    ds.update_class({"id": a, "name": "b"})
    ds.create_class({"name": "a"})  # takes the old name
    ds.undo({})  # undo create of the second "a" -> deleted, fine
    # make the rename-back collide: add a live class named "a" directly
    conn = _p._open.conn
    with conn:
        conn.execute("UPDATE class SET deleted = 0 WHERE name = 'a'")
    with pytest.raises(RpcError) as e:
        ds.undo({})
    assert err(e) == UNDO_CONFLICT
    assert ds.history({}) == {"undo": None, "redo": None}
