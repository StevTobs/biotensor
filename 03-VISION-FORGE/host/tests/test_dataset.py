"""BT-04.03 Dataset import, classes and classification labels (synthetic images generated in the test)."""
from __future__ import annotations

import random
import sqlite3
import time
from pathlib import Path

import pytest
from bt_license_client import State
from PIL import Image, ImageDraw

from bt_forge_host.dataset import (
    CLASS_EXISTS,
    CLASS_NAME_INVALID,
    IMPORT_RUNNING,
    NOTHING_TO_IMPORT,
    TASK_NOT_READY,
    DatasetService,
)
from bt_forge_host.jobs import Jobs
from bt_forge_host.project_service import LICENSE_READ_ONLY, ProjectService
from bt_forge_host.rpc import INVALID_PARAMS, RpcError

from .test_project_service import err, service, status
from .test_project_settings import Licence


def make_images(folder: Path, count: int, *, seed: int = 0, size=(64, 48), shape: str = "circle") -> list[Path]:
    """Sample pictures (shapes on noise), test data only."""
    rnd = random.Random(seed)  # noqa: S311 - sample pictures, not security
    folder.mkdir(parents=True, exist_ok=True)
    out = []
    for i in range(count):
        im = Image.new("RGB", size, tuple(rnd.randint(0, 90) for _ in range(3)))
        d = ImageDraw.Draw(im)
        x, y, r = rnd.randint(15, size[0] - 15), rnd.randint(12, size[1] - 12), rnd.randint(5, 10)
        color = tuple(rnd.randint(150, 255) for _ in range(3))
        if shape == "circle":
            d.ellipse([x - r, y - r, x + r, y + r], fill=color)
        else:
            d.rectangle([x - r, y - r, x + r, y + r], fill=color)
        p = folder / f"{shape}-{seed}-{i}.png"
        im.save(p)
        out.append(p)
    return out


def setup(tmp_path: Path, task: str = "classification", licence: Licence | None = None):
    (tmp_path / "projects").mkdir(exist_ok=True)
    folder = Path(service().create({"name": "Sample", "task": task, "location": str(tmp_path / "projects")})["path"])
    lic = licence or Licence()
    projects = ProjectService("0.1.0", lic)
    projects.open({"path": str(folder)})
    jobs = Jobs()
    projects.before_close.append(lambda f: jobs.stop_project(str(f)))
    return DatasetService(projects, jobs), projects, jobs, folder


def wait(jobs: Jobs, job_id: str, timeout: float = 30) -> dict:
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        job = jobs.get({"id": job_id})
        if job["status"] != "running":
            return job
        time.sleep(0.05)
    raise AssertionError("job did not finish")


def run_import(ds: DatasetService, jobs: Jobs, paths: list[Path]) -> dict:
    return wait(jobs, ds.import_images({"paths": [str(p) for p in paths]})["job_id"])


# ------------------------------------------------------------------ import


def test_import_copies_pictures_into_the_project_with_thumbnails(tmp_path):
    ds, _p, jobs, folder = setup(tmp_path)
    files = make_images(tmp_path / "src", 5)
    job = run_import(ds, jobs, files)
    assert job["status"] == "completed"
    assert job["result"]["imported"] == 5 and job["result"]["duplicates"] == 0
    listed = ds.list_images({})
    assert listed["total"] == 5
    for item in listed["items"]:
        assert item["class_id"] is None and item["width"] == 64 and item["height"] == 48
        rel = Path(ds.image_file({"id": item["id"], "kind": "full"})["path"])
        assert rel.is_relative_to(folder / "images")
        thumb = Path(ds.image_file({"id": item["id"], "kind": "thumb"})["path"])
        assert thumb.is_relative_to(folder / "thumbs") and thumb.suffix == ".jpg"
    assert all(f.exists() for f in files)  # originals are only read


def test_a_folder_is_searched_and_non_images_are_skipped(tmp_path):
    ds, _p, jobs, _f = setup(tmp_path)
    make_images(tmp_path / "src" / "a", 2)
    make_images(tmp_path / "src" / "b" / "deep", 3, seed=1)
    (tmp_path / "src" / "notes.txt").write_text("not a picture")
    job = run_import(ds, jobs, [tmp_path / "src"])
    assert job["result"]["imported"] == 5 and job["result"]["unsupported"] == 1


def test_duplicates_and_damaged_files_are_counted_not_imported(tmp_path):
    ds, _p, jobs, _f = setup(tmp_path)
    files = make_images(tmp_path / "src", 3)
    run_import(ds, jobs, files)
    broken = tmp_path / "src" / "broken.jpg"
    broken.write_bytes(b"\xff\xd8\xff\xe0 not really a jpeg")
    truncated = tmp_path / "src" / "cut.png"
    truncated.write_bytes(files[0].read_bytes()[:60])
    job = run_import(ds, jobs, [*files, broken, truncated])
    assert job["result"] == {"total": 5, "done": 5, "imported": 0, "duplicates": 3, "corrupted": 2, "unsupported": 0}
    assert ds.stats({})["images"] == 3


def test_nothing_to_import_fails_clearly(tmp_path):
    ds, _p, jobs, _f = setup(tmp_path)
    (tmp_path / "empty").mkdir()
    job = run_import(ds, jobs, [tmp_path / "empty"])
    assert job["status"] == "failed" and job["error"]["code"] == NOTHING_TO_IMPORT


def test_import_needs_absolute_paths(tmp_path):
    ds, *_ = setup(tmp_path)
    for bad in ([], ["relative/x.png"], [123], "C:/x.png"):
        with pytest.raises(RpcError) as e:
            ds.import_images({"paths": bad})
        assert err(e) == INVALID_PARAMS


def test_one_import_at_a_time(tmp_path):
    ds, _p, jobs, _f = setup(tmp_path)
    files = make_images(tmp_path / "src", 40, size=(400, 300))
    first = ds.import_images({"paths": [str(f) for f in files]})
    with pytest.raises(RpcError) as e:
        ds.import_images({"paths": [str(files[0])]})
    assert err(e) == IMPORT_RUNNING
    wait(jobs, first["job_id"])


def test_closing_the_project_stops_its_import(tmp_path):
    ds, projects, jobs, folder = setup(tmp_path)
    files = make_images(tmp_path / "src", 60, size=(500, 400))
    job_id = ds.import_images({"paths": [str(f) for f in files]})["job_id"]
    projects.close({})
    job = jobs.get({"id": job_id})
    assert job["status"] in ("cancelled", "completed")
    c = sqlite3.connect(folder / "project.db")
    try:
        assert c.execute("PRAGMA integrity_check").fetchone()[0] == "ok"
    finally:
        c.close()


def test_an_expired_licence_cannot_import(tmp_path):
    lic = Licence()
    ds, *_ = setup(tmp_path, licence=lic)
    lic.st = status(State.EXPIRED)
    with pytest.raises(RpcError) as e:
        ds.import_images({"paths": [str(tmp_path)]})
    assert err(e) == LICENSE_READ_ONLY


def test_removed_pictures_leave_the_dataset_and_can_come_back(tmp_path):
    ds, _p, jobs, _f = setup(tmp_path)
    files = make_images(tmp_path / "src", 3)
    run_import(ds, jobs, files)
    first = ds.list_images({})["items"][0]["id"]
    assert ds.remove({"image_ids": [first]}) == {"removed": 1}
    assert ds.stats({})["images"] == 2
    job = run_import(ds, jobs, files)
    assert job["result"]["imported"] == 1 and ds.stats({})["images"] == 3


# ------------------------------------------------------------------ classes and labels


def test_classes_can_be_added_renamed_and_deleted(tmp_path):
    ds, *_ = setup(tmp_path)
    a = ds.create_class({"name": "  ปกติ "})
    assert a["name"] == "ปกติ" and a["color"].startswith("#")
    b = ds.create_class({"name": "Defect"})
    with pytest.raises(RpcError) as e:
        ds.create_class({"name": "defect"})
    assert err(e) == CLASS_EXISTS
    for bad in ("", "   ", "x" * 101, "a\nb"):
        with pytest.raises(RpcError) as e:
            ds.create_class({"name": bad})
        assert err(e) == CLASS_NAME_INVALID
    assert ds.update_class({"id": b["id"], "name": "Scratch"})["name"] == "Scratch"
    ds.delete_class({"id": a["id"]})
    assert [c["name"] for c in ds.classes({})["classes"]] == ["Scratch"]
    again = ds.create_class({"name": "ปกติ"})  # a deleted name can be used again
    assert again["id"] == a["id"]


def test_labels_follow_the_class_and_can_be_cleared(tmp_path):
    ds, _p, jobs, _f = setup(tmp_path)
    run_import(ds, jobs, make_images(tmp_path / "src", 4))
    ids = [i["id"] for i in ds.list_images({})["items"]]
    ok = ds.create_class({"name": "ok"})["id"]
    ng = ds.create_class({"name": "ng"})["id"]
    ds.set_label({"image_ids": ids[:3], "class_id": ok})
    ds.set_label({"image_ids": ids[2:], "class_id": ng})  # relabel replaces, one label per picture
    st = ds.stats({})
    assert st["labeled"] == 4 and {c["class_id"]: c["count"] for c in st["per_class"]} == {ok: 2, ng: 2}
    assert ds.list_images({"filter": ng})["total"] == 2
    ds.set_label({"image_ids": [ids[0]], "class_id": None})
    assert ds.list_images({"filter": "unlabeled"})["total"] == 1
    removed = ds.delete_class({"id": ng})
    assert removed["labels_removed"] == 2 and ds.stats({})["labeled"] == 1


def test_position_matches_the_list_for_the_same_filter(tmp_path):
    """BT-04.03: the Annotation Studio opens the picture double-clicked on the Dataset page."""
    ds, _p, jobs, _f = setup(tmp_path)
    run_import(ds, jobs, make_images(tmp_path / "src", 5))
    ids = [i["id"] for i in ds.list_images({})["items"]]
    ok = ds.create_class({"name": "ok"})["id"]
    ds.set_label({"image_ids": [ids[1]], "class_id": ok})
    ds.remove({"image_ids": [ids[2]]})
    for flt in ("all", "unlabeled", "labeled", ok):
        listed = [i["id"] for i in ds.list_images({"filter": flt})["items"]]
        for image_id in ids:
            want = listed.index(image_id) if image_id in listed else None
            assert ds.position({"image_id": image_id, "filter": flt}) == {"index": want}, (flt, image_id)
    assert ds.position({"image_id": ids[4]}) == {"index": 3}  # default filter "all"; the removed one is not counted
    assert ds.position({"image_id": 99999}) == {"index": None}
    for bad in ({}, {"image_id": 0}, {"image_id": "1"}, {"image_id": True}, {"image_id": 1, "filter": "x"},
                {"image_id": 1, "other": 1}):
        with pytest.raises(RpcError):
            ds.position(bad)


def test_labels_refuse_unknown_pictures_and_classes(tmp_path):
    ds, _p, jobs, _f = setup(tmp_path)
    run_import(ds, jobs, make_images(tmp_path / "src", 1))
    image = ds.list_images({})["items"][0]["id"]
    with pytest.raises(RpcError):
        ds.set_label({"image_ids": [image], "class_id": 999})
    c = ds.create_class({"name": "a"})["id"]
    with pytest.raises(RpcError):
        ds.set_label({"image_ids": [image, 999], "class_id": c})
    assert ds.stats({})["labeled"] == 0  # all or nothing


def test_classification_labels_only_on_classification_projects(tmp_path):
    ds, *_ = setup(tmp_path, task="detection")
    c = ds.create_class({"name": "shrimp"})["id"]
    with pytest.raises(RpcError) as e:
        ds.set_label({"image_ids": [1], "class_id": c})
    assert err(e) == TASK_NOT_READY


def test_image_files_never_leave_the_project_folder(tmp_path):
    ds, _p, jobs, folder = setup(tmp_path)
    run_import(ds, jobs, make_images(tmp_path / "src", 1))
    image = ds.list_images({})["items"][0]["id"]
    conn = sqlite3.connect(folder / "project.db")
    with conn:
        conn.execute("UPDATE image SET path = '../../outside.png' WHERE id = ?", (image,))
    conn.close()
    (tmp_path / "outside.png").write_bytes(b"x")
    with pytest.raises(RpcError):
        ds.image_file({"id": image, "kind": "full"})
