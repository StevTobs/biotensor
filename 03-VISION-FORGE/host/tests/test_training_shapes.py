"""BT-04.05 Detection / Instance Segmentation training through the engine host (sample pictures only)."""
from __future__ import annotations

import json
import sqlite3
import time
from pathlib import Path

import pytest

from bt_forge_host.rpc import INVALID_PARAMS, RpcError
from bt_forge_host.shapes import ShapeService
from bt_forge_host.training import (
    DATASET_NOT_READY,
    TRAINING_RUNNING,
    TRAINING_UNAVAILABLE,
    TrainingService,
    primary_class,
    resource_sample,
)

from .test_dataset import make_images, run_import, setup, wait
from .test_project_service import err, status
from .test_project_settings import Licence
from .test_training import ENGINE_DIR, ENGINE_PY, FULL, WEIGHTS

PRO = {**FULL, "forge.training.queue": True, "forge.annotation.ai_assist": True}
# These trains use pretrained backbones (the default), so they need the test weights as well as the engine.
needs_engine = pytest.mark.skipif(
    not (ENGINE_PY.is_file() and (WEIGHTS / "mobilenet_v3_large-5c1a4163.pth").is_file()),
    reason="AI engine venv or pretrained weights (BT_TEST_WEIGHTS_DIR) not installed")


def shape_project(tmp_path: Path, task: str, n: int = 12, engine: bool = True):
    ds, projects, jobs, folder = setup(tmp_path, task=task, licence=Licence(status(entitlements=PRO)))
    files = make_images(tmp_path / "src", n, seed=3, size=(96, 72))
    assert run_import(ds, jobs, files)["status"] == "completed"
    cid = ds.create_class({"name": "ชิ้นงาน"})["id"]
    shapes = ShapeService(projects, ds)
    for i, item in enumerate(ds.list_images({"limit": 500})["items"]):
        if task == "detection":
            shape = {"class_id": cid, "kind": "box", "box": [10 + i % 5, 10, 40, 30]}
        else:
            x = 10 + i % 5
            shape = {"class_id": cid, "kind": "polygon", "points": [[x, 10], [x + 40, 10], [x + 40, 40], [x, 40]]}
        shapes.save({"image_id": item["id"], "shapes": [shape]})
    py, d = (ENGINE_PY, ENGINE_DIR) if engine else (None, None)
    return TrainingService(projects, jobs, py, d, WEIGHTS), ds, projects, jobs, folder, shapes, cid


@pytest.mark.parametrize("task", ["detection", "instance-segmentation"])
def test_shape_tasks_train_from_one_object_class(tmp_path, task):
    # B-05: Detection / Segmentation learn objects against the background, so 1 class is enough (engine: >= 1).
    # No engine here: getting past the dataset checks ends in TRAINING_UNAVAILABLE.
    tr, ds, projects, _jobs, _folder, shapes, cid = shape_project(tmp_path, task, n=4, engine=False)
    items = ds.list_images({"limit": 500})["items"]
    for item in items:  # 0 classes: nothing drawn
        shapes.save({"image_id": item["id"], "shapes": []})
    with pytest.raises(RpcError) as e:
        tr.start({})
    assert err(e) == DATASET_NOT_READY and e.value.data["reason"] == "classes"
    want = {"task": task, "min_classes": 1, "found": 0}
    assert {k: e.value.data[k] for k in want} == want
    for item in items:  # 1 class on every picture
        shapes.save({"image_id": item["id"], "shapes": [
            {"class_id": cid, "kind": "polygon", "points": [[10, 10], [50, 10], [50, 40], [10, 40]]}]})
    with pytest.raises(RpcError) as e:
        tr.start({})
    assert err(e) == TRAINING_UNAVAILABLE
    other = ds.create_class({"name": "อื่น"})["id"]
    for item in items[:3]:  # 2 classes, the second on 3 pictures: still fine
        shapes.save({"image_id": item["id"], "shapes": [
            {"class_id": cid, "kind": "polygon", "points": [[10, 10], [50, 10], [50, 40], [10, 40]]},
            {"class_id": other, "kind": "box", "box": [55, 20, 20, 20]}]})
    with pytest.raises(RpcError) as e:
        tr.start({})
    assert err(e) == TRAINING_UNAVAILABLE
    shapes.save({"image_id": items[0]["id"], "shapes": [  # the second class on 2 pictures only
        {"class_id": cid, "kind": "polygon", "points": [[10, 10], [50, 10], [50, 40], [10, 40]]}]})
    shapes.save({"image_id": items[1]["id"], "shapes": [
        {"class_id": cid, "kind": "polygon", "points": [[10, 10], [50, 10], [50, 40], [10, 40]]}]})
    with pytest.raises(RpcError) as e:
        tr.start({})
    assert err(e) == DATASET_NOT_READY and e.value.data["reason"] == "per_class"
    assert e.value.data["classes"] == ["อื่น"] and e.value.data["task"] == task
    projects.close({})


def test_primary_class_and_resource_sample():
    assert primary_class([{"class_id": 3}, {"class_id": 1}, {"class_id": 3}]) == 3
    assert primary_class([{"class_id": 3}, {"class_id": 1}]) == 1
    sample = resource_sample()
    assert sample["ram_total_bytes"] > 0 and 0 <= sample["ram_used_bytes"] <= sample["ram_total_bytes"]


def test_bad_optimizer_and_augment_are_refused(tmp_path):
    from bt_forge_host.training import _check_config

    base = {"epochs": 2, "batch_size": 2, "image_size": 96, "learning_rate": 1e-3, "device": "cpu", "pretrained": False}
    _check_config({**base, "optimizer": "sgd", "augment": {"flip": False, "rotate": True}})
    for patch in ({"optimizer": "lion"}, {"augment": {"cutmix": True}}, {"augment": {"flip": "yes"}}):
        with pytest.raises(RpcError) as e:
            _check_config({**base, **patch})
        assert e.value.code == INVALID_PARAMS


def test_rejected_shapes_are_not_trained(tmp_path):
    tr, _ds, projects, _jobs, _folder, shapes, cid = shape_project(tmp_path, "detection", n=4, engine=False)
    conn = projects.require_open().conn
    rows, objects = tr._shape_rows(conn)
    assert len(rows) == 4
    ids = [r[0] for (r) in conn.execute("SELECT id FROM annotation WHERE kind = 'box'")]
    shapes.review({"annotation_ids": ids[:2], "review": "rejected"})
    rows, objects = tr._shape_rows(conn)
    assert len(rows) == 2 and all(o["class_id"] == cid for objs in objects.values() for o in objs)
    with pytest.raises(RpcError) as e:  # 2 pictures left: fewer than 3 for the class
        tr.start({})
    assert err(e) == DATASET_NOT_READY
    projects.close({})


def _check_b10(ev, masks):
    """B-10 numbers from the real engine: the confusion matrix agrees with the per-class counts; Dice for masks."""
    n = len(ev["per_class"])
    m = ev["confusion_matrix"]
    assert len(m) == n + 1 and all(len(row) == n + 1 for row in m) and m[n][n] == 0
    for c, pc in enumerate(ev["per_class"]):
        assert sum(m[c]) == pc["support"] and m[c][c] == pc["tp"]
        assert sum(m[r][c] for r in range(n + 1)) - m[c][c] == pc["fp"]
    assert ev["iou_threshold"] == pytest.approx(0.5)
    if masks:
        assert ev["dice"] is None or 0.0 <= ev["dice"] <= 1.0
        assert all("dice" in pc for pc in ev["per_class"])
        if ev["mean_iou"] > 0:  # same objects as mean IoU: Dice of each is 2 IoU / (1 + IoU) >= IoU
            assert ev["matched_dice"] >= ev["mean_iou"] - 1e-9
    else:
        assert ev["dice"] is None and ev["matched_dice"] is None


@needs_engine
def test_detection_train_resume_queue_export_and_predict(tmp_path):
    tr, _ds, projects, jobs, folder, _shapes, _cid = shape_project(tmp_path, "detection")
    opts = tr.options({})
    assert opts["default_by_task"]["detection"] == "fasterrcnn_mobilenet_v3_large_fpn"
    assert opts["pretrained"]["fasterrcnn_mobilenet_v3_large_fpn"] is True
    with pytest.raises(RpcError):  # a classification model for a detection project
        tr.start({"architecture": "resnet18"})

    cfg = {"epochs": 1, "batch_size": 2, "image_size": 96, "optimizer": "sgd", "augment": {"color": False}}
    first = tr.start(cfg)
    queued = tr.start({**cfg, "queue": True})
    assert queued["queued"] is True and queued["position"] == 1
    assert tr.queue({})["queue"][0]["id"] == queued["queue_id"]
    with pytest.raises(RpcError) as e:
        tr.start(cfg)
    assert err(e) == TRAINING_RUNNING
    job = wait(jobs, first["job_id"], timeout=600)
    assert job["status"] == "completed", job

    # the queued run starts by itself and finishes
    end = time.monotonic() + 600
    while time.monotonic() < end:
        runs = tr.runs({})["runs"]
        if len(runs) == 2 and all(r["status"] == "completed" for r in runs) and not jobs.running("train"):
            break
        time.sleep(0.2)
    assert len(runs) == 2 and all(r["status"] == "completed" for r in runs), runs
    assert tr.queue({})["queue"] == []

    run = tr.runs({})["runs"][-1]
    assert run["status"] == "completed" and run["test_map50"] is not None and run["resumable"] is False
    detail = tr.run_detail({"run_id": run["id"]})
    assert {"train_loss", "val_map50", "val_precision"} <= set(detail["epochs"][0])
    ev = detail["evaluation"]
    assert ev["task"] == "detection" and "map50" in ev and "curves" in ev
    _check_b10(ev, masks=False)
    test_ids = json.loads((folder / "runs" / str(run["id"]) / "test_images.json").read_text(encoding="utf-8"))
    assert all(e["image_id"] in test_ids for e in ev["errors"])
    manifest = json.loads((folder / "runs" / str(run["id"]) / "manifest.json").read_text(encoding="utf-8"))
    assert manifest["items"][0]["objects"][0]["box"]

    # resume: refused for a completed run; an interrupted run continues from last.pt
    with pytest.raises(RpcError) as e:
        tr.resume({"run_id": run["id"]})
    assert e.value.data["reason"] == "not_resumable"
    with sqlite3.connect(folder / "project.db") as c:
        c.execute("UPDATE training_run SET status = 'running', config = ? WHERE id = ?",
                  (json.dumps({**json.loads(c.execute("SELECT config FROM training_run WHERE id = ?",
                                                      (run["id"],)).fetchone()[0])}), run["id"]))
    m = manifest
    m["config"]["epochs"] = 2
    (folder / "runs" / str(run["id"]) / "manifest.json").write_text(json.dumps(m), encoding="utf-8")
    listed = {r["id"]: r for r in tr.runs({})["runs"]}
    assert listed[run["id"]]["status"] == "interrupted" and listed[run["id"]]["resumable"] is True
    resumed = tr.resume({"run_id": run["id"]})
    done = wait(jobs, resumed["job_id"], timeout=600)
    assert done["status"] == "completed", done
    assert [e["epoch"] for e in tr.run_detail({"run_id": run["id"]})["epochs"]][-1] == 2

    model = tr.runs({})["runs"][0]["model"] or run["model"]
    ex = wait(jobs, tr.export({"model_id": model["id"]})["job_id"], timeout=300)
    assert ex["status"] == "completed" and ex["result"]["status"] == "passed", ex
    name = tr.exports({})["exports"][0]["name"]
    sample = make_images(tmp_path / "check", 1, seed=99, size=(96, 72))[0]
    pred = wait(jobs, tr.predict({"name": name, "image": str(sample)})["job_id"], timeout=300)
    assert pred["status"] == "completed", pred
    assert pred["result"]["task"] == "detection" and isinstance(pred["result"]["detections"], list)
    projects.close({})


@needs_engine
def test_instance_segmentation_trains_from_polygons(tmp_path):
    tr, _ds, projects, jobs, _folder, _shapes, _cid = shape_project(tmp_path, "instance-segmentation")
    started = tr.start({"epochs": 1, "batch_size": 2, "image_size": 96})
    job = wait(jobs, started["job_id"], timeout=600)
    assert job["status"] == "completed", job
    run = tr.runs({})["runs"][0]
    assert run["architecture"] == "maskrcnn_mobilenet_v3_large_fpn"
    ev = tr.run_detail({"run_id": run["id"]})["evaluation"]
    assert ev["iou_kind"] == "mask"
    _check_b10(ev, masks=True)
    print("B10 seg evaluation:", {k: ev[k] for k in ("objects", "map50", "mean_iou", "dice", "matched_dice")},
          "confusion", ev["confusion_matrix"])
    projects.close({})


def test_queue_needs_the_training_queue_feature(tmp_path):
    import threading

    from bt_forge_host.training import QUEUE_FEATURE, TrainingService

    ds, projects, jobs, _folder = setup(tmp_path, task="detection", licence=Licence(status(entitlements=FULL)))
    tr = TrainingService(projects, jobs, None, None, WEIGHTS)
    release = threading.Event()
    busy = jobs.start("train", str(_folder), lambda _j: release.wait(10))
    try:
        with pytest.raises(RpcError) as e:
            tr.start({"queue": True})
        assert (e.value.data or {}).get("feature") == QUEUE_FEATURE
    finally:
        release.set()
        wait(jobs, busy.id)
    projects.close({})
    assert ds


@needs_engine
def test_speed_and_video_test_of_an_exported_model(tmp_path):
    import cv2
    import numpy as np

    tr, _ds, projects, jobs, _folder, _shapes, _cid = shape_project(tmp_path, "detection", n=8)
    assert wait(jobs, tr.start({"epochs": 1, "batch_size": 2, "image_size": 96})["job_id"], timeout=600)["status"] \
        == "completed"
    model = tr.runs({})["runs"][0]["model"]
    assert wait(jobs, tr.export({"model_id": model["id"]})["job_id"], timeout=300)["status"] == "completed"
    name = tr.exports({})["exports"][0]["name"]

    sp = wait(jobs, tr.speed({"name": name, "device": "cpu"})["job_id"], timeout=300)
    assert sp["status"] == "completed", sp
    assert sp["result"]["device"] == "cpu" and sp["result"]["mean_ms"] > 0 and sp["result"]["runs"] >= 5
    assert tr.exports({})["exports"][0]["speed"]["mean_ms"] == sp["result"]["mean_ms"]  # kept with the export

    video = tmp_path / "sample.avi"  # synthetic sample video
    out = cv2.VideoWriter(str(video), cv2.VideoWriter_fourcc(*"MJPG"), 10, (96, 72))
    for i in range(20):
        frame = np.full((72, 96, 3), 40, np.uint8)
        cv2.rectangle(frame, (10 + i, 10), (50 + i, 40), (200, 120, 60), -1)
        out.write(frame)
    out.release()
    with pytest.raises(RpcError):
        tr.predict_video({"name": name, "video": str(tmp_path / "missing.mp4")})
    with pytest.raises(RpcError):
        tr.predict_video({"name": name, "video": str(video), "frames": 0})
    res = wait(jobs, tr.predict_video({"name": name, "video": str(video), "frames": 5, "threshold": 0.05})["job_id"],
               timeout=300)
    assert res["status"] == "completed", res
    assert len(res["result"]["frames"]) == 5 and res["result"]["total_frames"] == 20
    assert all("objects" in f for f in res["result"]["frames"])
    # BT-04.06.11: the tested frames stay for the frame player (bt-image://preview/<job>/<index>)
    for fr in res["result"]["frames"]:
        f = Path(tr.preview_file({"job_id": res["id"], "index": fr["index"]})["path"])
        assert f.is_file() and f.parent == _folder / "cache" / "preview" / res["id"]
    for bad in ({"job_id": "../x", "index": 0}, {"job_id": res["id"], "index": -1},
                {"job_id": res["id"], "index": 299}, {"job_id": res["id"], "index": True}, {"index": 0}):
        with pytest.raises(RpcError):
            tr.preview_file(bad)
    with pytest.raises(RpcError):
        tr.predict_video({"name": name, "video": str(video), "seconds": 0})
    # the first second only (10 of 20 frames at 10 fps): the preview clip the app plays back
    clip = wait(jobs, tr.predict_video({"name": name, "video": str(video), "frames": 5, "threshold": 0.05,
                                        "seconds": 1})["job_id"], timeout=300)
    assert clip["status"] == "completed", clip
    assert clip["result"]["seconds"] == 1
    assert [f["frame"] for f in clip["result"]["frames"]] == [0, 2, 4, 6, 8]
    projects.close({})


def test_only_the_newest_video_test_frames_are_kept(tmp_path):
    import os

    from bt_forge_host.training import PREVIEW_KEEP, TrainingService

    root = tmp_path / "cache" / "preview"
    for i in range(PREVIEW_KEEP + 3):
        d = root / f"job-{i}"
        d.mkdir(parents=True)
        (d / "00000.jpg").write_bytes(b"x")
        os.utime(d, (1_000_000 + i, 1_000_000 + i))
    TrainingService._prune_previews(tmp_path, "job-0")  # the oldest, but it is the test that just finished
    left = sorted(d.name for d in root.iterdir())
    assert len(left) == PREVIEW_KEEP and "job-0" in left
    assert left == sorted(["job-0", *[f"job-{i}" for i in range(PREVIEW_KEEP + 3)][-(PREVIEW_KEEP - 1):]])
    TrainingService._prune_previews(tmp_path / "missing", "x")  # no preview folder yet: nothing to do


def test_video_test_keeps_the_models_own_masks(tmp_path, monkeypatch):
    """Segmentation video test: each frame's objects keep the mask the engine gave (the first FRAME_MASKS), boxes
    stay for every object; an engine answer without a mask is not given one."""
    import cv2
    import numpy as np

    from bt_forge_host.training import FRAME_MASKS

    tr, _ds, projects, jobs, _folder, _shapes, _cid = shape_project(tmp_path, "instance-segmentation", n=2,
                                                                     engine=False)
    video = tmp_path / "sample.avi"  # synthetic sample video
    out = cv2.VideoWriter(str(video), cv2.VideoWriter_fourcc(*"MJPG"), 10, (96, 72))
    for _ in range(4):
        out.write(np.full((72, 96, 3), 40, np.uint8))
    out.release()
    artifact = tmp_path / "model"
    artifact.mkdir()
    monkeypatch.setattr(tr, "export_path", lambda _p: {"path": str(artifact)})
    rle = {"size": [72, 96], "counts": [100, 20, 6792]}

    def fake_label(_job, _tmp, _artifact, items, _threshold):
        objs = [{"class": "ชิ้นงาน", "score": 0.9, "box": [i, 2, 10, 10], "mask": rle} for i in range(FRAME_MASKS + 2)]
        objs.append({"class": "ชิ้นงาน", "score": 0.5, "box": [1, 1, 5, 5], "mask": "not-a-mask"})
        return [{"id": it["id"], "objects": objs} for it in items[:-1]] + [
            {"id": items[-1]["id"], "objects": [{"class": "ชิ้นงาน", "score": 0.7, "box": [3, 3, 9, 9]}]}]

    monkeypatch.setattr(tr, "label_images", fake_label)
    res = wait(jobs, tr.predict_video({"name": "m", "video": str(video), "frames": 4})["job_id"], timeout=120)
    assert res["status"] == "completed", res
    frames = res["result"]["frames"]
    assert len(frames) == 4
    for f in frames[:-1]:
        objs = f["objects"]
        assert len(objs) == FRAME_MASKS + 3
        assert all(o["mask"] == rle for o in objs[:FRAME_MASKS])
        assert all("mask" not in o for o in objs[FRAME_MASKS:])
    assert frames[-1]["objects"] == [{"class": "ชิ้นงาน", "score": 0.7, "box": [3, 3, 9, 9]}]
    projects.close({})
