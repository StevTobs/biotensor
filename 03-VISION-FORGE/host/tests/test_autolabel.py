"""BT-04.04.12 / .14 / .15 Auto Label: suggestions are stored as model annotations waiting for review."""
from __future__ import annotations

import json
import sqlite3
from pathlib import Path

import pytest

from bt_forge_host.autolabel import AI_ASSIST_FEATURE, NOTHING_TO_LABEL, AutoLabelService
from bt_forge_host.rpc import RpcError
from bt_forge_host.shapes import ShapeService, rle_encode
from bt_forge_host.training import DATASET_NOT_READY, MODEL_NOT_FOUND, TrainingService

from .test_dataset import make_images, run_import, setup, wait
from .test_project_service import err, status
from .test_project_settings import Licence
from .test_training import FULL, WEIGHTS
from .test_training_shapes import PRO, needs_engine, shape_project


def project(tmp_path: Path, task: str, ents: dict | None = None):
    ds, projects, jobs, folder = setup(tmp_path, task=task, licence=Licence(status(entitlements=ents or PRO)))
    files = make_images(tmp_path / "src", 4, seed=5, size=(96, 72))
    assert run_import(ds, jobs, files)["status"] == "completed"
    cid = ds.create_class({"name": "ชิ้นงาน"})["id"]
    shapes = ShapeService(projects, ds)
    tr = TrainingService(projects, jobs, None, None, WEIGHTS)
    svc = AutoLabelService(projects, jobs, ds, shapes, tr)
    ids = [i["id"] for i in ds.list_images({"limit": 50})["items"]]
    return svc, ds, shapes, projects, folder, cid, ids


def rows(folder: Path, sql: str, *args) -> list[tuple]:
    with sqlite3.connect(folder / "project.db") as c:
        return c.execute(sql, args).fetchall()


def test_box_suggestions_are_saved_for_review_and_never_replace_manual_work(tmp_path):
    svc, _ds, shapes, projects, folder, cid, ids = project(tmp_path, "detection")
    shapes.save({"image_id": ids[0], "shapes": [{"class_id": cid, "kind": "box", "box": [5, 5, 30, 30]}]})
    results = [
        {"id": ids[0], "objects": [{"class": "ชิ้นงาน", "score": 0.9, "box": [1, 1, 20, 20]}]},
        {"id": ids[1], "objects": [{"class": "ชิ้นงาน", "score": 0.8, "box": [10, 10, 30, 20]},
                                   {"class": "ไม่มี", "score": 0.7, "box": [0, 0, 10, 10]},
                                   {"class": "ชิ้นงาน", "score": 0.6, "box": [0, 0, 0.5, 0.5]}]},
        {"id": ids[2], "error": "unreadable"},
    ]
    out = svc._save(folder, results, "detection", replace_suggestions=False)
    assert out == {"images": 3, "labelled": 1, "suggestions": 1, "unreadable": 1, "unknown_classes": ["ไม่มี"]}
    assert rows(folder, "SELECT origin, review FROM annotation WHERE image_id = ?", ids[0]) == [("manual", "none")]
    got = rows(folder, "SELECT origin, confidence, review, geometry FROM annotation WHERE image_id = ?", ids[1])
    assert got == [("model", 0.8, "none", json.dumps([10.0, 10.0, 30.0, 20.0]))]
    # suggestions show up in review, best first after the least sure
    pending = shapes.pending({})
    assert pending["total"] == 1 and pending["items"][0]["origin"] == "model"

    # "selected" scope replaces old unreviewed suggestions but keeps reviewed and manual shapes
    first = [r[0] for r in rows(folder, "SELECT id FROM annotation WHERE image_id = ?", ids[1])]
    shapes.review({"annotation_ids": first, "review": "accepted"})
    again = [{"id": ids[1], "objects": [{"class": "ชิ้นงาน", "score": 0.95, "box": [40, 30, 20, 20]}]},
             {"id": ids[0], "objects": [{"class": "ชิ้นงาน", "score": 0.95, "box": [40, 30, 20, 20]}]}]
    assert svc._save(folder, again, "detection", replace_suggestions=True)["suggestions"] == 2
    kinds = rows(folder, "SELECT origin, review FROM annotation WHERE image_id = ? ORDER BY id", ids[1])
    assert kinds == [("model", "accepted"), ("model", "none")]
    assert ("manual", "none") in rows(folder, "SELECT origin, review FROM annotation WHERE image_id = ?", ids[0])

    assert svc.clear({})["removed"] == 2
    assert rows(folder, "SELECT origin, review FROM annotation WHERE image_id = ?", ids[1]) == [("model", "accepted")]
    projects.close({})


def test_mask_suggestions_for_segmentation(tmp_path):
    svc, _ds, _shapes, projects, folder, _cid, ids = project(tmp_path, "instance-segmentation")
    from PIL import Image, ImageDraw

    m = Image.new("1", (96, 72))
    ImageDraw.Draw(m).rectangle([10, 10, 40, 30], fill=1)
    res = [{"id": ids[0], "objects": [{"class": "ชิ้นงาน", "score": 0.7, "box": [10, 10, 31, 21],
                                       "mask": rle_encode(m)}]}]
    assert svc._save(folder, res, "instance-segmentation", replace_suggestions=False)["suggestions"] == 1
    ((kind, path),) = rows(folder, "SELECT kind, mask_path FROM annotation WHERE image_id = ?", ids[0])
    assert kind == "mask" and (folder / path).is_file()
    assert svc.clear({})["removed"] == 1
    assert not (folder / path).exists()
    projects.close({})


def test_classification_suggestion_and_rejected_labels_are_not_trained(tmp_path):
    svc, ds, _shapes, projects, folder, cid, ids = project(tmp_path, "classification")
    ds.set_label({"image_ids": [ids[0]], "class_id": cid})
    res = [{"id": ids[0], "label": {"class": "ชิ้นงาน", "score": 0.4}},
           {"id": ids[1], "label": {"class": "ชิ้นงาน", "score": 0.9}}]
    assert svc._save(folder, res, "classification", replace_suggestions=False)["labelled"] == 1
    assert rows(folder, "SELECT origin, confidence FROM annotation WHERE image_id = ?", ids[1]) == [("model", 0.9)]
    assert rows(folder, "SELECT origin FROM annotation WHERE image_id = ?", ids[0]) == [("manual",)]
    projects.close({})


def test_requests_are_checked(tmp_path):
    svc, _ds, _shapes, projects, _folder, _cid, _ids = project(tmp_path, "detection")
    for bad in ({"name": "x", "threshold": 0}, {"name": "x", "threshold": "0.5"}, {"name": "x", "scope": "everything"}):
        with pytest.raises(RpcError):
            svc.start(bad)
    with pytest.raises(RpcError) as e:
        svc.start({"name": "missing-model"})
    assert err(e) == MODEL_NOT_FOUND
    projects.close({})


def test_needs_the_ai_assist_feature(tmp_path):
    svc, _ds, _shapes, projects, _folder, _cid, _ids = project(tmp_path, "detection", ents=FULL)
    with pytest.raises(RpcError) as e:
        svc.start({"name": "any"})
    assert (e.value.data or {}).get("feature") == AI_ASSIST_FEATURE
    projects.close({})


@needs_engine
def test_auto_label_with_a_trained_model(tmp_path):
    tr, ds, projects, jobs, folder, shapes, _cid = shape_project(tmp_path, "detection", n=10)
    run = wait(jobs, tr.start({"epochs": 2, "batch_size": 2, "image_size": 96})["job_id"], timeout=600)
    assert run["status"] == "completed", run
    model = tr.runs({})["runs"][0]["model"]
    assert wait(jobs, tr.export({"model_id": model["id"]})["job_id"], timeout=300)["status"] == "completed"
    name = tr.exports({})["exports"][0]["name"]
    svc = AutoLabelService(projects, jobs, ds, shapes, tr)
    with pytest.raises(RpcError) as e:  # every picture already has boxes
        svc.start({"name": name})
    assert err(e) == NOTHING_TO_LABEL
    new = make_images(tmp_path / "more", 3, seed=11, size=(96, 72))
    assert run_import(ds, jobs, new)["status"] == "completed"
    started = svc.start({"name": name, "threshold": 0.05})
    assert started["images"] == 3
    done = wait(jobs, started["job_id"], timeout=300)
    assert done["status"] == "completed", done
    assert done["result"]["images"] == 3 and done["result"]["unreadable"] == 0
    assert not list((folder / "cache").glob("autolabel-*"))  # temporary files removed
    projects.close({})


def test_unreviewed_suggestions_are_not_trained_until_accepted(tmp_path):
    """Auto Label cycles: the next model learns from people's work, not from its own unchecked guesses."""
    svc, _ds, shapes, projects, folder, cid, ids = project(tmp_path, "detection")
    shapes.save({"image_id": ids[0], "shapes": [{"class_id": cid, "kind": "box", "box": [5, 5, 30, 30]}]})
    res = [{"id": ids[1], "objects": [{"class": "ชิ้นงาน", "score": 0.8, "box": [10, 10, 30, 30]}]}]
    assert svc._save(folder, res, "detection", replace_suggestions=False)["labelled"] == 1
    conn = projects.require_open().conn
    trained, _objects = TrainingService._shape_rows(conn)
    assert [r[0] for r in trained] == [ids[0]]  # the unchecked suggestion is left out
    conn.execute("UPDATE annotation SET review = 'accepted' WHERE origin = 'model'")
    conn.commit()
    trained, _objects = TrainingService._shape_rows(conn)
    assert sorted(r[0] for r in trained) == sorted([ids[0], ids[1]])
    projects.close({})


def test_unreviewed_class_suggestions_do_not_count_for_training(tmp_path):
    svc, ds, _shapes, projects, folder, cid, ids = project(tmp_path, "classification")
    other = ds.create_class({"name": "อื่น"})["id"]
    more = make_images(tmp_path / "more", 2, seed=9, size=(96, 72))
    assert run_import(ds, svc.jobs, more)["status"] == "completed"
    ids = [i["id"] for i in ds.list_images({"limit": 50})["items"]]
    ds.set_label({"image_ids": ids[:3], "class_id": cid})
    ds.set_label({"image_ids": ids[3:5], "class_id": other})
    # the third picture of "อื่น" is only a model suggestion nobody has checked
    res = [{"id": ids[5], "label": {"class": "อื่น", "score": 0.9}}]
    assert svc._save(folder, res, "classification", replace_suggestions=False)["labelled"] == 1
    tr = TrainingService(projects, svc.jobs, None, None, WEIGHTS)
    with pytest.raises(RpcError) as e:
        tr.start({})
    assert err(e) == DATASET_NOT_READY and (e.value.data or {}).get("classes") == ["อื่น"]
    projects.close({})
