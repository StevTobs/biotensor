"""BT-04.04 boxes, polygons and masks for Detection / Instance Segmentation (sample pictures only)."""
from __future__ import annotations

import sqlite3
from pathlib import Path

import pytest
from PIL import Image

from bt_forge_host.dataset import CLASS_NOT_FOUND, IMAGE_NOT_FOUND
from bt_forge_host.rpc import RpcError
from bt_forge_host.shapes import TASK_NOT_SHAPES, ShapeService, box_iou, rle_decode, rle_encode

from .test_dataset import make_images, run_import, setup
from .test_project_service import err


def shapes_setup(tmp_path: Path, task: str = "detection"):
    ds, projects, jobs, folder = setup(tmp_path, task)
    assert run_import(ds, jobs, make_images(tmp_path / "src", 3, size=(64, 48)))["status"] == "completed"
    cls = ds.create_class({"name": "car"})["id"]
    ids = [it["id"] for it in ds.list_images({"limit": 10})["items"]]
    return ShapeService(projects, ds), ds, folder, cls, ids


def count(folder: Path, sql: str) -> int:
    conn = sqlite3.connect(folder / "project.db")
    try:
        return conn.execute(sql).fetchone()[0]
    finally:
        conn.close()


def test_rle_round_trip_and_iou() -> None:
    m = Image.new("1", (5, 3))
    m.putpixel((1, 1), 1)
    m.putpixel((2, 1), 1)
    rle = rle_encode(m)
    assert rle == {"size": [3, 5], "counts": [6, 2, 7]}
    assert rle_decode(rle, 5, 3).tobytes() == m.tobytes()
    bads = ({"size": [3, 4], "counts": [12]}, {"size": [3, 5], "counts": [1, 2]}, {"size": [3, 5], "counts": [-1, 16]})
    for bad in bads:
        with pytest.raises(RpcError):
            rle_decode(bad, 5, 3)
    assert box_iou([0, 0, 10, 10], [0, 0, 10, 10]) == 1.0
    assert box_iou([0, 0, 10, 10], [20, 20, 5, 5]) == 0.0


def test_boxes_are_saved_clipped_listed_and_undone(tmp_path: Path) -> None:
    svc, ds, _folder, cls, ids = shapes_setup(tmp_path)
    res = svc.save({"image_id": ids[0], "shapes": [
        {"class_id": cls, "kind": "box", "box": [-5, 2, 30, 20]},
        {"class_id": cls, "kind": "box", "box": [50, 30, 40, 40]}]})
    assert res["saved"] == 2
    boxes = [s["box"] for s in svc.get({"image_id": ids[0]})["shapes"]]
    assert boxes == [[0.0, 2.0, 25.0, 20.0], [50.0, 30.0, 14.0, 18.0]]
    listed = ds.list_images({"filter": "labeled", "limit": 10})
    assert listed["total"] == 1 and listed["items"][0]["shapes"] == 2
    assert ds.list_images({"filter": "unlabeled", "limit": 10})["total"] == 2
    assert ds.stats({})["labeled"] == 1 and ds.stats({})["per_class"] == [{"class_id": cls, "count": 2}]
    ds.undo({})
    assert svc.get({"image_id": ids[0]})["shapes"] == []
    ds.redo({})
    assert len(svc.get({"image_id": ids[0]})["shapes"]) == 2


@pytest.mark.parametrize("shape", [
    {"kind": "box", "box": [1, 1, 1, 1]},
    {"kind": "box", "box": [1, 1, "x", 4]},
    {"kind": "polygon", "points": [[0, 0], [1, 1]]},
    {"kind": "circle"},
])
def test_bad_shapes_are_refused(tmp_path: Path, shape: dict) -> None:
    svc, _ds, _folder, cls, ids = shapes_setup(tmp_path, "instance-segmentation")
    with pytest.raises(RpcError):
        svc.save({"image_id": ids[0], "shapes": [{"class_id": cls, **shape}]})


def test_unknown_class_image_and_wrong_task(tmp_path: Path) -> None:
    svc, _ds, _folder, cls, ids = shapes_setup(tmp_path)
    with pytest.raises(RpcError) as e:
        svc.save({"image_id": ids[0], "shapes": [{"class_id": 999, "kind": "box", "box": [0, 0, 10, 10]}]})
    assert err(e) == CLASS_NOT_FOUND
    with pytest.raises(RpcError) as e:
        svc.get({"image_id": 12345})
    assert err(e) == IMAGE_NOT_FOUND
    m = Image.new("1", (64, 48))
    m.putpixel((3, 3), 1)
    with pytest.raises(RpcError):  # detection has no masks (brush / eraser are segmentation tools)
        svc.save({"image_id": ids[0], "shapes": [{"class_id": cls, "kind": "mask", "mask": rle_encode(m)}]})
    (tmp_path / "c").mkdir()
    svc2, _d, _f, _cls2, ids2 = shapes_setup(tmp_path / "c", "classification")
    with pytest.raises(RpcError) as e:
        svc2.save({"image_id": ids2[0], "shapes": []})
    assert err(e) == TASK_NOT_SHAPES


def test_detection_keeps_polygons_for_training_as_boxes(tmp_path: Path) -> None:
    """The editor offers Polygon on Detection (cf93650): the host must store it, not fail every auto save."""
    from bt_forge_host.training import TrainingService

    svc, ds, folder, cls, ids = shapes_setup(tmp_path)
    res = svc.save({"image_id": ids[0], "shapes": [
        {"class_id": cls, "kind": "box", "box": [2, 2, 10, 10]},
        {"class_id": cls, "kind": "polygon", "points": [[20, 5], [40, 8], [30, 30]]}]})
    assert res["saved"] == 2
    got = svc.get({"image_id": ids[0]})["shapes"]
    assert [s["kind"] for s in got] == ["box", "polygon"]
    assert got[1]["points"] == [[20, 5], [40, 8], [30, 30]]
    assert ds.stats({})["labeled"] == 1
    conn = sqlite3.connect(folder / "project.db")
    try:
        rows, objects = TrainingService._shape_rows(conn)
    finally:
        conn.close()
    assert [r[0] for r in rows] == [ids[0]]
    manifest = [TrainingService._manifest_object(o, 0) for o in objects[ids[0]]]
    assert manifest == [{"label": 0, "box": [2, 2, 10, 10]}, {"label": 0, "polygon": [[20, 5], [40, 8], [30, 30]]}]


def test_polygons_and_masks_for_segmentation(tmp_path: Path) -> None:
    svc, _ds, folder, cls, ids = shapes_setup(tmp_path, "instance-segmentation")
    m = Image.new("1", (64, 48))
    for x in range(10, 20):
        for y in range(5, 15):
            m.putpixel((x, y), 1)
    svc.save({"image_id": ids[1], "shapes": [
        {"class_id": cls, "kind": "polygon", "points": [[5, 5], [30, 5], [30, 40], [5, 40]]},
        {"class_id": cls, "kind": "mask", "mask": rle_encode(m)},
        {"class_id": cls, "kind": "mask", "mask": rle_encode(Image.new("1", (64, 48)))}]})  # empty: dropped
    got = svc.get({"image_id": ids[1]})["shapes"]
    assert [s["kind"] for s in got] == ["polygon", "mask"]
    assert got[1]["box"] == [10, 5, 10, 10]
    assert rle_decode(got[1]["mask"], 64, 48).tobytes() == m.tobytes()
    assert len(list((folder / "masks").glob("*.png"))) == 1
    svc.save({"image_id": ids[1], "shapes": []})  # replacing removes the old mask file
    assert list((folder / "masks").glob("*.png")) == []
    with pytest.raises(RpcError):
        svc.save({"image_id": ids[1], "shapes": [{"class_id": cls, "kind": "mask",
                                                  "mask": {"size": [10, 10], "counts": [100]}}]})


def test_review_pending_and_quality(tmp_path: Path) -> None:
    svc, ds, folder, cls, ids = shapes_setup(tmp_path)
    svc.save({"image_id": ids[0], "shapes": [
        {"class_id": cls, "kind": "box", "box": [0, 0, 20, 20], "origin": "model", "confidence": 0.4},
        {"class_id": cls, "kind": "box", "box": [0, 0, 20, 21], "origin": "model", "confidence": 0.9},
        {"class_id": cls, "kind": "box", "box": [40, 30, 3, 3]}]})
    pending = svc.pending({})
    assert pending["total"] == 2 and pending["items"][0]["confidence"] == 0.4
    assert ds.list_images({"filter": "review", "limit": 10})["total"] == 1
    q = svc.quality({})
    assert q["counts"]["duplicate"] == 1 and q["counts"]["tiny"] == 1 and q["counts"]["no_shapes"] == 2
    low = pending["items"][0]["id"]
    assert svc.review({"annotation_ids": [low], "review": "rejected"})["updated"] == 1
    assert svc.pending({})["total"] == 1
    assert count(folder, "SELECT COUNT(*) FROM annotation WHERE review = 'rejected'") == 1
    ds.undo({})
    assert svc.pending({})["total"] == 2
    with pytest.raises(RpcError):
        svc.review({"annotation_ids": [low], "review": "maybe"})
