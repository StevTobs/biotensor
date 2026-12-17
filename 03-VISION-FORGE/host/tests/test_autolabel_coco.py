"""BT-04.04.12 Auto Label with the ready-made COCO detector: class matching, pinned download, saved suggestions."""
from __future__ import annotations

import hashlib
import json
import os
import shutil
import sqlite3
import threading
from pathlib import Path
from typing import Any

import pytest

from bt_forge_host.autolabel import COCO_NO_MATCH, COCO_UNAVAILABLE, AutoLabelService
from bt_forge_host.coco_classes import coco_names_for, match
from bt_forge_host.jobs import JobFailed
from bt_forge_host.rpc import RpcError
from bt_forge_host.shapes import ShapeService
from bt_forge_host.training import TRAINING_UNAVAILABLE, TrainingService

from .test_dataset import make_images, run_import, setup, wait
from .test_project_service import err, status
from .test_project_settings import Licence
from .test_training import ENGINE_DIR, ENGINE_PY, WEIGHTS
from .test_training_shapes import PRO

PAYLOAD = b"pretend COCO weights (TEST DATA)"
REAL_MANIFEST = ENGINE_DIR / "biotensor_engine" / "models" / "weights.json"


def manifest(tmp_path: Path, data: bytes = PAYLOAD) -> Path:
    p = tmp_path / "weights.json"
    p.write_text(json.dumps({"weights": {}, "autolabel": {"coco_detector": {
        "file": "coco-test.pth", "url": "https://download.pytorch.org/models/coco-test.pth", "bytes": len(data),
        "sha256": hashlib.sha256(data).hexdigest()}}}), encoding="utf-8")
    return p


class Fetcher:
    def __init__(self, data: bytes = PAYLOAD, fail: bool = False) -> None:
        self.data, self.fail, self.calls = data, fail, 0

    def __call__(self, url: str, dest: Path, progress: Any) -> None:
        self.calls += 1
        if self.fail:
            raise JobFailed("BT-ENG-2403", "download failed", reason="network")
        dest.write_bytes(self.data)
        progress(len(self.data))


class FakeJob:
    def __init__(self) -> None:
        self.detail: Any = None
        self.progress = 0.0
        self.cancel = threading.Event()


def project(tmp_path: Path, task: str = "detection", classes: tuple[str, ...] = ("car", "ชิ้นงาน"),
            man: Path | None = None, fetcher: Any = None, engine: bool = False):
    tmp_path.mkdir(parents=True, exist_ok=True)
    ds, projects, jobs, folder = setup(tmp_path, task=task, licence=Licence(status(entitlements=PRO)))
    files = make_images(tmp_path / "src", 3, seed=7, size=(96, 72))
    assert run_import(ds, jobs, files)["status"] == "completed"
    for c in classes:
        ds.create_class({"name": c})
    tr = TrainingService(projects, jobs, ENGINE_PY if engine else None, ENGINE_DIR if engine else None, WEIGHTS)
    svc = AutoLabelService(projects, jobs, ds, ShapeService(projects, ds), tr, man, tmp_path / "weights",
                           **({"fetcher": fetcher} if fetcher else {}))
    return svc, tr, ds, projects, jobs, folder


def test_class_names_match_coco_objects():
    assert coco_names_for("Car") == ("car",)
    assert coco_names_for("cars") == ("car",)
    assert coco_names_for("Traffic_Light") == ("traffic light",)
    assert coco_names_for("รถยนต์") == ("car",)
    assert coco_names_for("vehicle") == ("car", "truck", "bus", "motorcycle")
    assert coco_names_for("bus") == ("bus",)
    assert coco_names_for("ชิ้นงาน") == ()
    assert coco_names_for("scratch") == ()
    # the first Class keeps an object two Classes claim
    assert match(["car", "vehicle", "dog"]) == {"car": "car", "truck": "vehicle", "bus": "vehicle",
                                               "motorcycle": "vehicle", "dog": "dog"}


def test_info_tells_what_the_detector_would_label(tmp_path):
    svc, _tr, _ds, projects, _jobs, _folder = project(tmp_path, man=manifest(tmp_path))
    info = svc.coco_info({})
    assert info == {"available": True, "task_ok": True, "matches": [{"class": "car", "coco": ["car"]}],
                    "downloaded": False, "bytes": len(PAYLOAD)}
    projects.close({})


def test_info_and_start_without_pinned_weights(tmp_path):
    svc, _tr, _ds, projects, _jobs, _folder = project(tmp_path, man=None)
    assert svc.coco_info({})["available"] is False
    with pytest.raises(RpcError) as e:
        svc.start({"source": "coco"})
    assert err(e) == COCO_UNAVAILABLE
    projects.close({})


def test_start_refuses_unmatched_classes_other_tasks_and_a_missing_engine(tmp_path):
    svc, _tr, _ds, projects, _jobs, _folder = project(tmp_path / "a", classes=("ชิ้นงาน",),
                                                      man=manifest(tmp_path))
    with pytest.raises(RpcError) as e:
        svc.start({"source": "coco"})
    assert err(e) == COCO_NO_MATCH and e.value.data["reason"] == "classes"
    projects.close({})

    svc, _tr, _ds, projects, _jobs, _folder = project(tmp_path / "b", task="classification", man=manifest(tmp_path))
    assert svc.coco_info({})["task_ok"] is False
    with pytest.raises(RpcError) as e:
        svc.start({"source": "coco"})
    assert err(e) == COCO_NO_MATCH and e.value.data["reason"] == "task"
    projects.close({})

    svc, _tr, _ds, projects, _jobs, _folder = project(tmp_path / "c", man=manifest(tmp_path))
    with pytest.raises(RpcError) as e:
        svc.start({"source": "coco"})
    assert err(e) == TRAINING_UNAVAILABLE
    with pytest.raises(RpcError):
        svc.start({"source": "yolo"})
    projects.close({})


def test_weights_are_downloaded_once_and_checked(tmp_path):
    fetch = Fetcher()
    svc, _tr, _ds, projects, _jobs, _folder = project(tmp_path, man=manifest(tmp_path), fetcher=fetch)
    entry = svc._coco_entry()
    path = svc._coco_weights(FakeJob(), entry)
    assert path.read_bytes() == PAYLOAD and fetch.calls == 1
    assert svc._coco_weights(FakeJob(), entry) == path and fetch.calls == 1  # already there
    assert svc.coco_info({})["downloaded"] is True
    projects.close({})


@pytest.mark.parametrize(("fetch", "reason"), [(Fetcher(data=b"tampered"), "checksum"),
                                               (Fetcher(fail=True), "network")])
def test_bad_download_leaves_nothing(tmp_path, fetch, reason):
    svc, _tr, _ds, projects, _jobs, _folder = project(tmp_path, man=manifest(tmp_path), fetcher=fetch)
    with pytest.raises(JobFailed) as e:
        svc._coco_weights(FakeJob(), svc._coco_entry())
    assert e.value.payload["code"] == COCO_UNAVAILABLE and e.value.payload["reason"] == reason
    assert not list((tmp_path / "weights").glob("*"))
    projects.close({})


def test_coco_job_saves_box_suggestions_for_matched_classes(tmp_path):
    svc, tr, ds, projects, jobs, folder = project(tmp_path, man=manifest(tmp_path), fetcher=Fetcher())
    ids = [i["id"] for i in ds.list_images({"limit": 50})["items"]]
    seen: dict[str, Any] = {}

    def fake_label(job, workdir, weights, sha, mapping, items, threshold):
        seen.update(weights=weights, mapping=mapping, threshold=threshold, n=len(items))
        return [{"id": items[0]["id"], "objects": [{"class": "car", "score": 0.91, "box": [10, 10, 30, 20]}]},
                {"id": items[1]["id"], "objects": []}]

    tr._available = lambda: True  # type: ignore[method-assign]
    tr.coco_label_images = fake_label  # type: ignore[method-assign]
    started = svc.start({"source": "coco", "threshold": 0.4})
    done = wait(jobs, started["job_id"])
    assert done["status"] == "completed", done
    assert done["result"]["labelled"] == 1 and done["result"]["suggestions"] == 1
    assert seen["mapping"] == {"car": "car"} and seen["threshold"] == 0.4 and seen["n"] == 3
    with sqlite3.connect(folder / "project.db") as c:
        got = c.execute("SELECT a.origin, a.review, a.confidence, k.name FROM annotation a "
                        "JOIN class k ON k.id = a.class_id WHERE a.image_id = ?", (ids[0],)).fetchall()
    assert got == [("model", "none", 0.91, "car")]
    projects.close({})


@pytest.mark.skipif(not (ENGINE_PY.is_file() and os.environ.get("BT_TEST_COCO_WEIGHTS")),
                    reason="needs the AI engine and BT_TEST_COCO_WEIGHTS (the pinned COCO weights file)")
def test_real_coco_detector(tmp_path):
    entry = json.loads(REAL_MANIFEST.read_text(encoding="utf-8"))["autolabel"]["coco_detector"]
    (tmp_path / "weights").mkdir()
    shutil.copyfile(os.environ["BT_TEST_COCO_WEIGHTS"], tmp_path / "weights" / entry["file"])
    svc, _tr, _ds, projects, jobs, _folder = project(tmp_path, man=REAL_MANIFEST, fetcher=Fetcher(fail=True),
                                                     engine=True)
    done = wait(jobs, svc.start({"source": "coco"})["job_id"], timeout=600)
    assert done["status"] == "completed", done
    # random-noise TEST pictures: the run must finish; whatever it finds is only a car suggestion
    assert done["result"]["images"] == 3 and done["result"]["unreadable"] == 0
    assert done["result"]["unknown_classes"] == []
    projects.close({})
