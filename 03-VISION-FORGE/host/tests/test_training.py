"""BT-04.05 training, BT-04.06 evaluation and export (synthetic images generated in the test)."""
from __future__ import annotations

import json
import os
import sqlite3
from pathlib import Path

import pytest

from bt_forge_host.project_service import LICENSE_READ_ONLY, ProjectService
from bt_forge_host.rpc import INVALID_PARAMS, RpcError
from bt_forge_host.training import (
    DATASET_NOT_READY,
    MODEL_NOT_FOUND,
    TRAINING_UNAVAILABLE,
    TrainingService,
    _check_config,
    stratified_split,
)

from .test_dataset import make_images, run_import, setup, wait
from .test_project_service import ALL_TASKS, err, status
from .test_project_settings import Licence

ENGINE_DIR = Path(__file__).resolve().parents[2] / "engine"
ENGINE_PY = Path(os.environ.get("BT_FORGE_AI_PYTHON") or ENGINE_DIR / ".venv" / "Scripts" / "python.exe")
# Pretrained weights for the real-engine tests come from a test-only folder (BT_TEST_WEIGHTS_DIR, filled with
# engine/devtools/fetch_weights.py), never from the user's profile. Unset: those tests are skipped.
WEIGHTS = (Path(os.environ["BT_TEST_WEIGHTS_DIR"]) if os.environ.get("BT_TEST_WEIGHTS_DIR")
           else Path(__file__).resolve().parent / "no-test-weights")
# A full (Professional) licence: every task plus the features the engine checks (B-08).
FULL = {**ALL_TASKS, "forge.export.native": True, "forge.dataset.quality_analysis": True,
        "forge.dataset.versioning": True, "forge.training.advanced_mode": True, "forge.eval.live_camera": True}


# ------------------------------------------------------------------ split


def test_split_is_reproducible_and_covers_every_image():
    by_class = {1: list(range(0, 20)), 2: list(range(100, 107))}
    a = stratified_split(by_class, 42)
    assert a == stratified_split(by_class, 42)
    assert sorted(a) == sorted(by_class[1] + by_class[2])
    assert a != stratified_split(by_class, 7)


def test_split_gives_each_class_validation_and_test_images():
    for n in (3, 4, 7, 50):
        split = stratified_split({1: list(range(n))}, 1)
        values = list(split.values())
        assert values.count("val") >= 1 and values.count("test") >= 1 and values.count("train") >= 1
    big = list(stratified_split({1: list(range(100))}, 3).values())
    assert big.count("train") == 70 and big.count("val") == 15 and big.count("test") == 15


def test_split_does_not_depend_on_input_order():
    ids = list(range(30))
    assert stratified_split({1: ids}, 5) == stratified_split({1: list(reversed(ids))}, 5)


# ------------------------------------------------------------------ config checks


@pytest.mark.parametrize("patch", [
    {"epochs": 0}, {"epochs": 301}, {"epochs": 2.5}, {"epochs": True}, {"batch_size": 0},
    {"image_size": 32}, {"image_size": 2000}, {"learning_rate": 0}, {"learning_rate": 2},
    {"learning_rate": "0.1"}, {"device": "tpu"}, {"pretrained": "yes"},
])
def test_bad_training_settings_are_refused(patch):
    config = {"epochs": 20, "batch_size": 16, "image_size": 224, "learning_rate": 5e-4, "device": "auto",
              "pretrained": True, **patch}
    with pytest.raises(RpcError) as e:
        _check_config(config)
    assert e.value.code == INVALID_PARAMS


# ------------------------------------------------------------------ start validations (no engine needed)


def training(tmp_path: Path, licence: Licence | None = None, *, engine: bool = False):
    ds, projects, jobs, folder = setup(tmp_path, licence=licence or Licence(status(entitlements=FULL)))
    py, d = (ENGINE_PY, ENGINE_DIR) if engine else (None, None)
    return TrainingService(projects, jobs, py, d, WEIGHTS), ds, projects, jobs, folder


def labelled(ds, jobs, tmp_path: Path, per_class: dict[str, int]) -> dict[str, int]:
    ids = {}
    for i, (name, n) in enumerate(per_class.items()):
        shape = "circle" if i % 2 == 0 else "square"
        files = make_images(tmp_path / f"src-{name}", n, seed=i + 1, shape=shape)
        assert run_import(ds, jobs, files)["status"] == "completed"
        cid = ds.create_class({"name": name})["id"]
        new = [it["id"] for it in ds.list_images({"filter": "unlabeled", "limit": 500})["items"]]
        ds.set_label({"image_ids": new, "class_id": cid})
        ids[name] = cid
    return ids


def test_training_needs_two_classes(tmp_path):
    # B-05: Classification tells classes apart (engine: >= 2); the error says so, with the task, for the message
    tr, ds, _p, jobs, _f = training(tmp_path)
    with pytest.raises(RpcError) as e:  # 0 classes
        tr.start({})
    assert err(e) == DATASET_NOT_READY and e.value.data["reason"] == "classes"
    assert {k: e.value.data[k] for k in ("task", "min_classes", "found")} == {
        "task": "classification", "min_classes": 2, "found": 0}
    labelled(ds, jobs, tmp_path, {"cat": 5})
    with pytest.raises(RpcError) as e:  # 1 class
        tr.start({})
    assert err(e) == DATASET_NOT_READY and e.value.data["reason"] == "classes"
    assert e.value.data["min_classes"] == 2 and e.value.data["found"] == 1


def test_training_needs_three_images_per_class(tmp_path):
    tr, ds, _p, jobs, _f = training(tmp_path)
    labelled(ds, jobs, tmp_path, {"cat": 5, "dog": 2})
    with pytest.raises(RpcError) as e:
        tr.start({})
    assert err(e) == DATASET_NOT_READY and e.value.data["reason"] == "per_class"
    assert e.value.data["classes"] == ["dog"] and e.value.data["min_per_class"] == 3
    assert e.value.data["task"] == "classification"


def test_training_without_engine_says_unavailable(tmp_path):
    tr, ds, _p, jobs, folder = training(tmp_path)
    labelled(ds, jobs, tmp_path, {"cat": 4, "dog": 4})
    assert tr.options({}) == {"available": False, "reason": "not_installed"}
    with pytest.raises(RpcError) as e:
        tr.start({})
    assert err(e) == TRAINING_UNAVAILABLE
    c = sqlite3.connect(folder / "project.db")
    assert c.execute("SELECT COUNT(*) FROM training_run").fetchone()[0] == 0
    c.close()


def test_training_refused_without_task_feature_or_when_expired(tmp_path):
    lic = Licence(status(entitlements={**FULL, "forge.task.classification": False}))
    tr, *_ = training(tmp_path, lic)
    with pytest.raises(RpcError):
        tr.start({})
    from bt_license_client import State
    lic.st = status(State.EXPIRED, entitlements=FULL)
    with pytest.raises(RpcError) as e:
        tr.start({})
    assert err(e) == LICENSE_READ_ONLY or err(e) == "BT-ENG-2014"


def test_detection_project_without_shapes_cannot_train(tmp_path):
    (tmp_path / "projects").mkdir()
    from .test_project_service import service
    loc = str(tmp_path / "projects")
    folder = Path(service().create({"name": "Det", "task": "detection", "location": loc})["path"])
    projects = ProjectService("0.1.0", Licence(status(entitlements=FULL)))
    projects.open({"path": str(folder)})
    from bt_forge_host.jobs import Jobs
    tr = TrainingService(projects, Jobs(), None, None, WEIGHTS)
    with pytest.raises(RpcError) as e:
        tr.start({})
    assert err(e) == DATASET_NOT_READY and e.value.data["reason"] == "classes"


def test_export_and_run_lookups_reject_unknown_ids(tmp_path):
    tr, *_ = training(tmp_path)
    with pytest.raises(RpcError) as e:
        tr.export({"model_id": 99})
    assert err(e) == MODEL_NOT_FOUND
    with pytest.raises(RpcError) as e:
        tr.run_detail({"run_id": 99})
    assert err(e) == MODEL_NOT_FOUND
    for bad in ("../x", "", "a/b", "..", "x" * 80):
        with pytest.raises(RpcError) as e:
            tr.export_path({"name": bad})
        assert e.value.code == INVALID_PARAMS
    assert tr.exports({}) == {"exports": []}
    assert tr.runs({})["runs"] == []


def test_export_needs_the_export_feature(tmp_path):
    tr, *_ = training(tmp_path, Licence(status(entitlements=ALL_TASKS)))
    with pytest.raises(RpcError):
        tr.export({"model_id": 1})


# ------------------------------------------------------------------ real engine: train -> evaluate -> export -> predict

needs_engine = pytest.mark.skipif(
    not (ENGINE_PY.is_file() and (WEIGHTS / "mobilenet_v3_large-5c1a4163.pth").is_file()),
    reason="AI engine venv or pretrained weights (BT_TEST_WEIGHTS_DIR) not installed on this machine")


@needs_engine
def test_train_export_and_predict_with_the_real_engine(tmp_path):
    tr, ds, projects, jobs, _folder = training(tmp_path, engine=True)
    labelled(ds, jobs, tmp_path, {"circle": 12, "square": 12})
    opts = tr.options({})
    assert opts["available"] is True and opts["pretrained"]["mobilenet_v3_large"] is True

    started = tr.start({"epochs": 2, "batch_size": 8, "image_size": 96})
    assert sum(started["split"].values()) == 24
    job = wait(jobs, started["job_id"], timeout=600)
    assert job["status"] == "completed", job
    run = tr.runs({})["runs"][0]
    assert run["status"] == "completed" and run["model"] is not None
    assert 0.0 <= run["test_accuracy"] <= 1.0
    detail = tr.run_detail({"run_id": run["id"]})
    assert len(detail["epochs"]) >= 1 and detail["evaluation"]["confusion"]
    assert [c["name"] for c in detail["classes"]] == ["circle", "square"]

    ex = tr.export({"model_id": run["model"]["id"]})
    done = wait(jobs, ex["job_id"], timeout=300)
    assert done["status"] == "completed", done
    assert done["result"]["status"] == "passed"
    listed = tr.exports({})["exports"]
    assert listed and listed[0]["architecture"] == "mobilenet_v3_large"
    path = Path(tr.export_path({"name": listed[0]["name"]})["path"])
    assert (path / "model.safetensors").is_file()
    assert json.loads((path / "native.json").read_text(encoding="utf-8"))["task"] == "classification"

    sample = make_images(tmp_path / "check", 1, seed=99)[0]
    pj = tr.predict({"name": listed[0]["name"], "image": str(sample)})
    pred = wait(jobs, pj["job_id"], timeout=300)
    assert pred["status"] == "completed", pred
    top = pred["result"]["predictions"]
    assert top[0]["name"] in ("circle", "square") and 0.0 <= top[0]["score"] <= 1.0
    projects.close({})
