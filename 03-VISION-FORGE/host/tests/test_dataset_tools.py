"""BT-04.03 Dataset tools: video frames, existing annotations (ImageFolder / YOLO / COCO / VOC), quality,
class balance, leakage-free split, versions and export. All pictures and videos are generated in the test."""
from __future__ import annotations

import json
import sqlite3
from pathlib import Path

import pytest
from PIL import Image, ImageFilter

from bt_forge_host import dataset_tools as dt
from bt_forge_host.dataset_tools import (
    ANNOTATION_FORMAT,
    VERSION_EXISTS,
    DatasetTools,
    assess,
    dhash,
    group_split,
    hamming,
    leakage_pairs,
    near_duplicate_groups,
    read_coco,
    read_voc,
    read_yolo,
)
from bt_forge_host.rpc import RpcError
from bt_forge_host.training import TrainingService

from .test_dataset import make_images, run_import, setup, wait
from .test_project_service import status
from .test_project_settings import Licence
from .test_training import FULL, WEIGHTS, labelled


def tools(tmp_path: Path, task: str = "classification"):
    ds, projects, jobs, folder = setup(tmp_path, task, Licence(status(entitlements=FULL)))
    return DatasetTools(projects, jobs, ds), ds, projects, jobs, folder


def db(folder: Path, sql: str, args: tuple = ()) -> list[tuple]:
    conn = sqlite3.connect(folder / "project.db")
    try:
        return conn.execute(sql, args).fetchall()
    finally:
        conn.close()


# ------------------------------------------------------------------ pure helpers


def test_dhash_is_close_for_the_same_picture_and_far_for_another(tmp_path: Path) -> None:
    a, b = make_images(tmp_path, 2, seed=3)
    im = Image.open(a).convert("RGB")
    resized = im.resize((im.width * 2, im.height * 2))
    assert hamming(dhash(im), dhash(resized)) <= 4
    assert hamming(dhash(im), dhash(Image.open(b).convert("RGB"))) > 6


def test_assess_flags_blurry_dark_and_small() -> None:
    sharp = Image.effect_noise((200, 200), 80).convert("RGB")
    good = assess(sharp, 200, 200)
    assert "blurry" not in good["issues"] and good["score"] > 0.5
    blurry = sharp.filter(ImageFilter.GaussianBlur(8))
    assert "blurry" in assess(blurry, 200, 200)["issues"]
    dark = Image.new("RGB", (200, 200), (5, 5, 5))
    issues = assess(dark, 200, 200)["issues"]
    assert {"dark", "low_contrast", "blurry"} <= set(issues)
    assert "small" in assess(sharp.resize((50, 50)), 50, 50)["issues"]


def test_near_duplicate_groups_and_group_split_keep_groups_together() -> None:
    hashes = {1: "ffffffffffffffff", 2: "fffffffffffffffe", 3: "0000000000000000", 4: "0f0f0f0f0f0f0f0f"}
    assert near_duplicate_groups(hashes) == [[1, 2]]
    labels = {i: i % 2 for i in range(1, 41)}
    groups = [list(range(1, 11)), list(range(11, 21))]
    split = group_split(labels, groups, 7)
    assert set(split) == set(labels)
    for g in groups:
        assert len({split[i] for i in g}) == 1
    assert leakage_pairs(split, groups) == 0
    assert group_split(labels, groups, 7) == split  # reproducible
    assert {"train", "val", "test"} <= set(split.values())


def test_readers(tmp_path: Path) -> None:
    (tmp_path / "yolo").mkdir()
    (tmp_path / "yolo" / "a.txt").write_text("0 0.5 0.5 0.2 0.4\n1 0.1 0.1 0.3 0.1 0.2 0.3\n", encoding="utf-8")
    y = read_yolo(tmp_path / "yolo", ["cat", "dog"])
    assert y["a"][0] == {"class": "cat", "box": pytest.approx([0.4, 0.3, 0.2, 0.4])}
    assert y["a"][1]["class"] == "dog" and len(y["a"][1]["polygon"]) == 3
    (tmp_path / "yolo" / "bad.txt").write_text("0 2 2 2 2\n", encoding="utf-8")
    with pytest.raises(ValueError):
        read_yolo(tmp_path / "yolo", [])

    coco = tmp_path / "c.json"
    coco.write_text(json.dumps({
        "images": [{"id": 1, "file_name": "x/a.jpg", "width": 100, "height": 50}],
        "categories": [{"id": 3, "name": "car"}],
        "annotations": [{"image_id": 1, "category_id": 3, "bbox": [10, 5, 20, 10]},
                        {"image_id": 1, "category_id": 3, "segmentation": [[0, 0, 50, 0, 50, 25]]}]}), encoding="utf-8")
    c = read_coco(coco)
    assert c["a"][0]["box"] == pytest.approx([0.1, 0.1, 0.2, 0.2])
    assert c["a"][1]["polygon"][1] == pytest.approx([0.5, 0.0])

    (tmp_path / "voc").mkdir()
    (tmp_path / "voc" / "a.xml").write_text(
        "<annotation><filename>a.jpg</filename><size><width>200</width><height>100</height></size>"
        "<object><name>person</name><bndbox><xmin>20</xmin><ymin>10</ymin><xmax>120</xmax><ymax>60</ymax>"
        "</bndbox></object></annotation>", encoding="utf-8")
    v = read_voc(tmp_path / "voc")
    assert v["a"] == [{"class": "person", "box": pytest.approx([0.1, 0.1, 0.5, 0.5])}]


# ------------------------------------------------------------------ quality and analysis


def test_quality_job_scores_images_and_finds_near_duplicates(tmp_path: Path) -> None:
    t, ds, _p, jobs, folder = tools(tmp_path)
    files = make_images(tmp_path / "src", 4, size=(160, 120))
    dark = tmp_path / "src" / "dark.png"
    Image.new("RGB", (160, 120), (3, 3, 3)).save(dark)
    near = tmp_path / "src" / "near.jpg"
    Image.open(files[0]).convert("RGB").save(near, quality=70)  # same picture re-encoded
    assert run_import(ds, jobs, [*files, dark, near])["status"] == "completed"
    assert t.quality_report({}) == {"assessed_at": None}
    job = wait(jobs, t.quality({})["job_id"])
    assert job["status"] == "completed", job
    res = job["result"]
    assert res["images"] == 6 and res["issues"].get("dark") == 1
    assert res["near_duplicate_groups"] >= 1
    assert t.quality_report({})["images"] == 6
    assert all(q is not None for (q,) in db(folder, "SELECT quality FROM image"))
    again = wait(jobs, t.quality({})["job_id"])  # unchanged pictures are reused
    assert again["result"]["images"] == 6


def test_analysis_reports_imbalance_and_leakage(tmp_path: Path) -> None:
    t, ds, _p, jobs, _folder = tools(tmp_path)
    labelled(ds, jobs, tmp_path, {"many": 12, "few": 3})
    a = t.analysis({})
    assert a["labeled"] == 15 and a["imbalance_ratio"] == 4.0
    codes = {w["code"] for w in a["warnings"]}
    assert "imbalanced" in codes
    assert a["leakage"]["by_session"] == 0
    with pytest.raises(RpcError):
        t.analysis({"seed": -1})


# ------------------------------------------------------------------ versions, export, training on a version


def test_freeze_versions_export_and_train_on_a_version(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    t, ds, projects, jobs, folder = tools(tmp_path)
    labelled(ds, jobs, tmp_path, {"circle": 8, "square": 8})
    v = t.freeze({"name": "รอบแรก v1", "split_by": "session"})
    assert sum(v["split"].values()) == 16
    with pytest.raises(RpcError) as e:
        t.freeze({"name": "รอบแรก v1"})
    assert e.value.data["code"] == VERSION_EXISTS
    for bad in ({"name": ""}, {"name": "a/b"}, {"name": "ok", "split_by": "x"}):
        with pytest.raises(RpcError):
            t.freeze(bad)
    listed = t.versions({})["versions"]
    assert listed[0]["name"] == "รอบแรก v1" and listed[0]["images"] == 16 and listed[0]["runs"] == 0
    snap = json.loads((folder / "versions" / f"{v['id']}.json").read_text(encoding="utf-8"))
    assert len(snap["items"]) == 16 and snap["sha256"] == listed[0]["sha256"]

    # later label changes do not change the frozen version
    first = ds.list_images({"filter": "labeled", "limit": 1})["items"][0]["id"]
    ds.set_label({"image_ids": [first], "class_id": None})

    out = tmp_path / "out"
    out.mkdir()
    job = wait(jobs, t.export({"dest": str(out), "version_id": v["id"]})["job_id"])
    assert job["status"] == "completed", job
    target = Path(job["result"]["folder"])
    assert job["result"]["images"] == 16
    assert {p.name for p in target.iterdir()} >= {"train", "labels.csv", "dataset.json"}
    assert (target / "train").is_dir() and len(list(target.rglob("*.png"))) == 16
    job2 = wait(jobs, t.export({"dest": str(out)})["job_id"])
    assert Path(job2["result"]["folder"]).name.endswith("-2") or Path(job2["result"]["folder"]) != target
    assert (Path(job2["result"]["folder"]) / "all" / "_unlabeled").is_dir()
    with pytest.raises(RpcError):
        t.export({"dest": "relative/path"})

    # Training on the frozen version uses its split (the engine is stubbed: no PyTorch needed here)
    tr = TrainingService(projects, jobs, None, None, WEIGHTS)
    tr.tools = t
    monkeypatch.setattr(tr, "options", lambda _p: {
        "available": True, "defaults": {"batch_size": 8}, "default_architecture": "mobilenet_v3_large",
        "architectures": [{"name": "mobilenet_v3_large"}], "pretrained": {"mobilenet_v3_large": True}})
    monkeypatch.setattr(tr, "_train", lambda *_a: None)
    started = tr.start({"version_id": v["id"]})
    assert started["split"] == v["split"]
    run_version = db(folder, "SELECT version_id FROM training_run WHERE id = ?", (started["run_id"],))[0][0]
    assert run_version == v["id"]
    wait(jobs, started["job_id"])
    s2 = tr.start({"split_by": "session"})
    assert sum(s2["split"].values()) == 15  # one label removed above
    wait(jobs, s2["job_id"])
    with pytest.raises(RpcError):
        tr.start({"version_id": 999})
    with pytest.raises(RpcError):
        tr.start({"split_by": "random"})


# ------------------------------------------------------------------ importing existing annotations


def test_import_imagefolder_labels_for_classification(tmp_path: Path) -> None:
    t, _ds, _p, jobs, folder = tools(tmp_path)
    make_images(tmp_path / "set" / "cat", 3, seed=1)
    make_images(tmp_path / "set" / "dog", 2, seed=2, shape="square")
    job = wait(jobs, t.import_annotations({"format": "imagefolder", "path": str(tmp_path / "set")})["job_id"])
    assert job["status"] == "completed", job
    assert job["result"]["annotations"] == 5 and job["result"]["classes_created"] == 2
    rows = db(folder, "SELECT c.name, COUNT(*) FROM annotation a JOIN class c ON c.id = a.class_id "
                      "WHERE a.origin = 'imported' GROUP BY c.name ORDER BY c.name")
    assert rows == [("cat", 3), ("dog", 2)]
    with pytest.raises(RpcError) as e:
        t.import_annotations({"format": "yolo", "path": str(tmp_path / "set")})
    assert e.value.data["code"] == ANNOTATION_FORMAT


@pytest.mark.parametrize("fmt", ["yolo", "coco", "voc"])
def test_import_boxes_for_detection(tmp_path: Path, fmt: str) -> None:
    t, _ds, _p, jobs, folder = tools(tmp_path, "detection")
    src = tmp_path / "det"
    files = make_images(src / "images", 2, size=(100, 50))
    stems = [f.stem for f in files]
    if fmt == "yolo":
        (src / "classes.txt").write_text("car\n", encoding="utf-8")
        (src / "labels").mkdir()
        for s in stems:
            (src / "labels" / f"{s}.txt").write_text("0 0.5 0.5 0.2 0.4\n", encoding="utf-8")
    elif fmt == "coco":
        (src / "ann.json").write_text(json.dumps({
            "images": [{"id": i, "file_name": f"{s}.png", "width": 100, "height": 50} for i, s in enumerate(stems)],
            "categories": [{"id": 1, "name": "car"}],
            "annotations": [{"image_id": i, "category_id": 1, "bbox": [40, 15, 20, 20]} for i in range(2)]}),
            encoding="utf-8")
    else:
        for s in stems:
            (src / f"{s}.xml").write_text(
                f"<annotation><filename>{s}.png</filename><size><width>100</width><height>50</height></size>"
                "<object><name>car</name><bndbox><xmin>40</xmin><ymin>15</ymin><xmax>60</xmax><ymax>35</ymax>"
                "</bndbox></object></annotation>", encoding="utf-8")
    job = wait(jobs, t.import_annotations({"format": fmt, "path": str(src)})["job_id"])
    assert job["status"] == "completed", job
    rows = db(folder, "SELECT kind, geometry FROM annotation")
    assert len(rows) == 2 and all(k == "box" for k, _g in rows)
    assert json.loads(rows[0][1]) == pytest.approx([40, 15, 20, 20])


def test_broken_annotations_fail_without_changes(tmp_path: Path) -> None:
    t, _ds, _p, jobs, folder = tools(tmp_path, "detection")
    make_images(tmp_path / "bad", 1)
    (tmp_path / "bad" / "x.txt").write_text("not yolo at all\n", encoding="utf-8")
    job = wait(jobs, t.import_annotations({"format": "yolo", "path": str(tmp_path / "bad")})["job_id"])
    assert job["status"] == "failed" and job["error"]["code"] == ANNOTATION_FORMAT
    assert db(folder, "SELECT COUNT(*) FROM image")[0][0] == 0


# ------------------------------------------------------------------ video


def make_video(path: Path, frames: int = 30, fps: int = 10) -> Path:
    import cv2
    import numpy as np

    w = cv2.VideoWriter(str(path), cv2.VideoWriter_fourcc(*"MJPG"), fps, (64, 48))
    for i in range(frames):
        img = np.zeros((48, 64, 3), dtype=np.uint8)
        img[:, : 2 * i + 2] = (40 + 6 * i, 200 - 5 * i, 90)
        w.write(img)
    w.release()
    return path


def test_video_frames_become_images_of_one_session(tmp_path: Path) -> None:
    t, _ds, _p, jobs, folder = tools(tmp_path)
    video = make_video(tmp_path / "clip.avi")
    job = wait(jobs, t.import_video({"paths": [str(video)], "every_seconds": 0.5, "max_frames": 4})["job_id"])
    assert job["status"] == "completed", job
    assert job["result"]["frames"] == 4 and job["result"]["imported"] == 4
    rows = db(folder, "SELECT i.frame_index, s.kind, s.session FROM image i JOIN source s ON s.id = i.source_id "
                      "ORDER BY i.id")
    assert [r[0] for r in rows] == [0, 5, 10, 15]
    assert {r[1] for r in rows} == {"video"} and len({r[2] for r in rows}) == 1
    assert not (folder / "tmp" / f"video-{job['id']}").exists()


def test_video_import_rejects_bad_input(tmp_path: Path) -> None:
    t, _ds, _p, jobs, _folder = tools(tmp_path)
    for params in ({"paths": []}, {"paths": ["rel.mp4"]}, {"paths": [str(tmp_path / "missing.mp4")]},
                   {"paths": [str(make_video(tmp_path / "v.avi"))], "every_seconds": 0},
                   {"paths": [str(tmp_path / "v.avi")], "max_frames": 0}):
        with pytest.raises(RpcError):
            t.import_video(params)
    junk = tmp_path / "junk.mp4"
    junk.write_bytes(b"not a video")
    job = wait(jobs, t.import_video({"paths": [str(junk)]})["job_id"])
    assert job["status"] == "failed" and job["error"]["code"] == dt.VIDEO_UNREADABLE



def test_write_jpeg_works_in_folders_the_windows_code_page_cannot_spell(tmp_path: Path) -> None:
    """cv2.imwrite fails here on Windows (ANSI code page); write_jpeg must not (BT-04.03 video import)."""
    import cv2
    import numpy as np

    from bt_forge_host.dataset_tools import write_jpeg

    folder = tmp_path / "ภาพ 日本 é"
    folder.mkdir()
    frame = np.zeros((32, 48, 3), dtype=np.uint8)
    frame[:, :24] = (0, 0, 255)
    target = folder / "frame.jpg"
    assert write_jpeg(target, frame, 95)
    back = cv2.imdecode(np.frombuffer(target.read_bytes(), np.uint8), cv2.IMREAD_COLOR)
    assert back.shape == (32, 48, 3)
    assert back[16, 5, 2] > 200 and back[16, 40, 2] < 50
    assert not write_jpeg(folder / "missing" / "frame.jpg", frame, 95)
