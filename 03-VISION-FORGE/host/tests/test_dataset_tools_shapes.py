"""B-04 Dataset tools for Detection / Instance Segmentation: analysis of the drawn shapes, versions that keep the
shapes (and their masks) as they were, COCO export, and training from a version. Sample pictures only."""
from __future__ import annotations

import json
from pathlib import Path

import pytest
from PIL import Image, ImageDraw

from bt_forge_host.dataset_tools import DATASET_NOT_READY, DatasetTools
from bt_forge_host.rpc import RpcError
from bt_forge_host.shapes import ShapeService, rle_decode, rle_encode
from bt_forge_host.training import TrainingService

from .test_dataset import make_images, run_import, setup, wait
from .test_project_service import status
from .test_project_settings import Licence
from .test_training import FULL, WEIGHTS

PRO = {**FULL, "forge.training.queue": True, "forge.annotation.ai_assist": True}
W, H = 96, 72


def project(tmp_path: Path, task: str, n: int = 9):
    ds, projects, jobs, folder = setup(tmp_path, task=task, licence=Licence(status(entitlements=PRO)))
    assert run_import(ds, jobs, make_images(tmp_path / "src", n, seed=5, size=(W, H)))["status"] == "completed"
    tools = DatasetTools(projects, jobs, ds)
    return tools, ds, ShapeService(projects, ds), projects, jobs, folder


def mask_rle(x: int, y: int, w: int, h: int) -> dict:
    im = Image.new("1", (W, H), 0)
    ImageDraw.Draw(im).rectangle([x, y, x + w - 1, y + h - 1], fill=1)
    return rle_encode(im)


def ids(ds) -> list[int]:
    return [i["id"] for i in ds.list_images({"limit": 500})["items"]]


def stub_engine(tr: TrainingService, monkeypatch: pytest.MonkeyPatch, task: str) -> None:
    arch = "fasterrcnn" if task == "detection" else "maskrcnn"
    monkeypatch.setattr(tr, "options", lambda _p: {
        "available": True, "defaults": {"batch_size": 2}, "default_architecture": arch,
        "default_by_task": {task: arch}, "architectures": [{"name": arch, "task": task}],
        "pretrained": {arch: True}})
    monkeypatch.setattr(tr, "_train", lambda *_a: None)


# ------------------------------------------------------------------ analysis


def test_detection_analysis_counts_objects_sizes_and_problems(tmp_path: Path) -> None:
    t, ds, shapes, _p, _j, _f = project(tmp_path, "detection")
    part = ds.create_class({"name": "ชิ้นงาน"})["id"]
    scratch = ds.create_class({"name": "รอย"})["id"]
    images = ids(ds)
    for k, image_id in enumerate(images[:6]):
        drawn = [{"class_id": part, "kind": "box", "box": [10, 10, 40, 30]}]
        if k < 2:
            drawn.append({"class_id": scratch, "kind": "box", "box": [60, 40, 20, 20]})
        shapes.save({"image_id": image_id, "shapes": drawn})
    # problems: a 3 px box, a near-duplicate, a model suggestion nobody checked, a rejected shape
    shapes.save({"image_id": images[6], "shapes": [
        {"class_id": part, "kind": "box", "box": [5, 5, 3, 3]},
        {"class_id": part, "kind": "box", "box": [30, 20, 30, 30]},
        {"class_id": part, "kind": "box", "box": [30, 20, 30, 29]},
        {"class_id": part, "kind": "box", "box": [70, 5, 10, 10], "origin": "model", "confidence": 0.4},
        {"class_id": scratch, "kind": "box", "box": [70, 40, 10, 10], "review": "rejected"}]})

    a = t.analysis({})
    assert a["task"] == "detection" and a["images"] == 9
    assert a["annotated"] == 7 and a["unannotated"] == 2
    per = {c["name"]: c for c in a["per_class"]}
    assert per["ชิ้นงาน"]["count"] == 9 and per["ชิ้นงาน"]["images"] == 7  # objects, not pictures
    assert per["รอย"]["count"] == 2 and per["รอย"]["images"] == 2
    s = a["shapes"]
    assert s["objects"] == {"box": 11, "polygon": 0, "mask": 0}
    assert s["boxes"]["count"] == 11 and s["boxes"]["width"]["max"] == 40
    assert s["invalid"]["tiny"] == 1 and s["invalid"]["duplicate"] == 1
    assert s["pending_suggestions"] == 1 and s["rejected"] == 1
    assert sum(a["split"].values()) == 7
    codes = {w["code"] for w in a["warnings"]}
    assert {"unannotated", "invalid", "pending"} <= codes


def test_segmentation_analysis_reports_polygons_masks_and_missing_mask_files(tmp_path: Path) -> None:
    t, ds, shapes, _p, _j, folder = project(tmp_path, "instance-segmentation", n=4)
    cid = ds.create_class({"name": "เซลล์"})["id"]
    images = ids(ds)
    for image_id in images[:3]:
        shapes.save({"image_id": image_id, "shapes": [
            {"class_id": cid, "kind": "polygon", "points": [[10, 10], [50, 10], [50, 40], [30, 50], [10, 40]]},
            {"class_id": cid, "kind": "mask", "mask": mask_rle(60, 20, 20, 15)}]})
    a = t.analysis({})
    s = a["shapes"]
    assert s["objects"] == {"box": 0, "polygon": 3, "mask": 3}
    assert s["polygon_points"] == {"min": 5, "median": 5, "max": 5}
    assert s["invalid"]["missing_mask"] == 0
    next(iter((folder / "masks").glob("*.png"))).unlink()
    assert t.analysis({})["shapes"]["invalid"]["missing_mask"] == 1


def test_classification_analysis_is_unchanged_in_shape(tmp_path: Path) -> None:
    from .test_training import labelled

    ds, projects, jobs, _folder = setup(tmp_path, "classification", Licence(status(entitlements=FULL)))
    t = DatasetTools(projects, jobs, ds)
    labelled(ds, jobs, tmp_path, {"a": 4, "b": 3})
    a = t.analysis({})
    assert a["labeled"] == 7 and "shapes" not in a
    assert {c["name"]: c["count"] for c in a["per_class"]} == {"a": 4, "b": 3}


# ------------------------------------------------------------------ versions


def test_freeze_with_nothing_drawn_says_why(tmp_path: Path) -> None:
    t, *_ = project(tmp_path, "detection", n=3)
    with pytest.raises(RpcError) as e:
        t.freeze({"name": "v1"})
    assert e.value.data["code"] == DATASET_NOT_READY and e.value.data["reason"] == "nothing_annotated"
    assert e.value.data["task"] == "detection"


def test_segmentation_version_keeps_shapes_and_masks_after_edits(tmp_path: Path) -> None:
    t, ds, shapes, _p, _j, folder = project(tmp_path, "instance-segmentation", n=6)
    cid = ds.create_class({"name": "เซลล์"})["id"]
    images = ids(ds)
    for image_id in images:
        shapes.save({"image_id": image_id, "shapes": [
            {"class_id": cid, "kind": "polygon", "points": [[10, 10], [40, 10], [40, 40], [10, 40]]},
            {"class_id": cid, "kind": "mask", "mask": mask_rle(55, 20, 20, 15)}]})
    v = t.freeze({"name": "ก่อนแก้"})
    snap = json.loads((folder / "versions" / f"{v['id']}.json").read_text(encoding="utf-8"))
    assert snap["task"] == "instance-segmentation" and len(snap["items"]) == 6
    first = snap["items"][0]["objects"]
    assert [o["kind"] for o in first] == ["polygon", "mask"]
    kept = folder / first[1]["mask"]
    assert kept.is_file() and first[1]["mask"].startswith(f"versions/{v['id']}-masks/")
    before = kept.read_bytes()

    # redraw everything: the live masks are replaced (and the old files deleted), the version keeps its copies
    for image_id in images:
        shapes.save({"image_id": image_id, "shapes": [
            {"class_id": cid, "kind": "polygon", "points": [[5, 5], [20, 5], [20, 20]]}]})
    assert not list((folder / "masks").glob("*.png"))
    assert kept.read_bytes() == before
    listed = {x["id"]: x for x in t.versions({})["versions"]}
    assert listed[v["id"]]["images"] == 6 and listed[v["id"]]["sha256"] == snap["sha256"]


def test_a_failed_freeze_leaves_nothing_behind(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    t, ds, shapes, _p, _j, folder = project(tmp_path, "instance-segmentation", n=3)
    cid = ds.create_class({"name": "เซลล์"})["id"]
    for image_id in ids(ds):
        shapes.save({"image_id": image_id, "shapes": [{"class_id": cid, "kind": "mask",
                                                        "mask": mask_rle(10, 10, 20, 20)}]})
    import bt_forge_host.dataset_tools as dt

    def broken(*_a, **_k):
        raise OSError(28, "disk full")

    monkeypatch.setattr(dt.os, "replace", broken)
    with pytest.raises(OSError):
        t.freeze({"name": "v1"})
    assert t.versions({})["versions"] == []
    left = list((folder / "versions").iterdir()) if (folder / "versions").exists() else []
    assert left == []  # no snapshot, no .part file, no copied masks


# ------------------------------------------------------------------ export


def test_detection_export_is_coco_with_the_projects_class_ids(tmp_path: Path) -> None:
    t, ds, shapes, _p, jobs, _f = project(tmp_path, "detection", n=6)
    a = ds.create_class({"name": "A"})["id"]
    b = ds.create_class({"name": "B"})["id"]
    images = ids(ds)
    for k, image_id in enumerate(images[:5]):
        shapes.save({"image_id": image_id, "shapes": [
            {"class_id": a if k % 2 else b, "kind": "box", "box": [10, 12, 30, 20]},
            {"class_id": a, "kind": "box", "box": [50, 30, 20, 20], "origin": "model", "confidence": 0.3}]})
    out = tmp_path / "out"
    out.mkdir()
    job = wait(jobs, t.export({"dest": str(out)})["job_id"])
    assert job["status"] == "completed", job
    target = Path(job["result"]["folder"])
    meta = json.loads((target / "dataset.json").read_text(encoding="utf-8"))
    assert meta["format"] == "biotensor-coco" and meta["images"] == 6 and meta["annotations"] == 5
    assert meta["left_out"]["unchecked_or_rejected"] == 5
    coco = json.loads((target / "annotations" / "instances_all.json").read_text(encoding="utf-8"))
    assert [c["name"] for c in coco["categories"]] == ["A", "B"]
    cat = {c["name"]: c["id"] for c in coco["categories"]}
    assert len(coco["images"]) == 6 and len(list((target / "images" / "all").iterdir())) == 6
    by_image = {an["image_id"]: an for an in coco["annotations"]}
    assert by_image[images[0]]["category_id"] == cat["B"] and by_image[images[1]]["category_id"] == cat["A"]
    assert by_image[images[0]]["bbox"] == [10, 12, 30, 20] and by_image[images[0]]["area"] == 600

    # the exported folder reads back with the importer the product already has
    from bt_forge_host.dataset_tools import read_coco

    back = read_coco(target / "annotations" / "instances_all.json")
    assert sum(len(v) for v in back.values()) == 5


def test_segmentation_version_export_writes_polygons_and_mask_rle(tmp_path: Path) -> None:
    t, ds, shapes, _p, jobs, _f = project(tmp_path, "instance-segmentation", n=6)
    cid = ds.create_class({"name": "เซลล์"})["id"]
    for image_id in ids(ds):
        shapes.save({"image_id": image_id, "shapes": [
            {"class_id": cid, "kind": "polygon", "points": [[10, 10], [40, 10], [40, 40], [10, 40]]},
            {"class_id": cid, "kind": "mask", "mask": mask_rle(55, 20, 20, 15)}]})
    v = t.freeze({"name": "v1"})
    for image_id in ids(ds):  # later edits must not reach the version's export
        shapes.save({"image_id": image_id, "shapes": []})
    out = tmp_path / "out"
    out.mkdir()
    job = wait(jobs, t.export({"dest": str(out), "version_id": v["id"]})["job_id"])
    assert job["status"] == "completed", job
    target = Path(job["result"]["folder"])
    meta = json.loads((target / "dataset.json").read_text(encoding="utf-8"))
    assert meta["shapes_from"] == "version" and meta["annotations"] == 12
    assert sum(meta["splits"].values()) == 6 and set(meta["splits"]) <= {"train", "val", "test"}
    anns = []
    for split in meta["splits"]:
        coco = json.loads((target / "annotations" / f"instances_{split}.json").read_text(encoding="utf-8"))
        anns += coco["annotations"]
        assert len(list((target / "images" / split).iterdir())) == len(coco["images"])
    polys = [x for x in anns if isinstance(x["segmentation"], list)]
    rles = [x for x in anns if isinstance(x["segmentation"], dict)]
    assert len(polys) == 6 and polys[0]["segmentation"] == [[10, 10, 40, 10, 40, 40, 10, 40]]
    assert polys[0]["area"] == 900
    assert len(rles) == 6 and rles[0]["area"] == 300 and rles[0]["bbox"] == [55, 20, 20, 15]
    # COCO RLE is column-major: decoding the transposed image gives the mask back
    seg = rles[0]["segmentation"]
    assert seg["size"] == [H, W]
    back = rle_decode({"size": [W, H], "counts": seg["counts"]}, H, W).transpose(Image.Transpose.TRANSPOSE)
    assert back.getbbox() == (55, 20, 75, 35)


# ------------------------------------------------------------------ training from a version


@pytest.mark.parametrize("task", ["detection", "instance-segmentation"])
def test_training_from_a_version_uses_its_shapes(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, task: str) -> None:
    t, ds, shapes, projects, jobs, folder = project(tmp_path, task, n=9)
    cid = ds.create_class({"name": "ชิ้นงาน"})["id"]
    images = ids(ds)
    for image_id in images:
        shapes.save({"image_id": image_id, "shapes": [{"class_id": cid, "kind": "box" if task == "detection"
                                                        else "polygon", **({"box": [10, 10, 40, 30]}
                                                                           if task == "detection" else
                                                                           {"points": [[10, 10], [50, 10],
                                                                                       [50, 40]]})}]})
    v = t.freeze({"name": "v1"})
    for image_id in images[:4]:  # drawn differently after the version was saved
        shapes.save({"image_id": image_id, "shapes": []})
    tr = TrainingService(projects, jobs, None, None, WEIGHTS)
    tr.tools = t
    stub_engine(tr, monkeypatch, task)
    started = tr.start({"version_id": v["id"]})
    assert started["split"] == v["split"]
    run_dir = folder / "runs" / str(started["run_id"])
    manifest = json.loads((run_dir / "manifest.json").read_text(encoding="utf-8"))
    assert len(manifest["items"]) == 9 and all(len(i["objects"]) == 1 for i in manifest["items"])
    wait(jobs, started["job_id"])
    now = tr.start({})  # without the version: today's shapes, 5 images
    manifest2 = json.loads((folder / "runs" / str(now["run_id"]) / "manifest.json").read_text(encoding="utf-8"))
    assert len(manifest2["items"]) == 5
    wait(jobs, now["job_id"])
