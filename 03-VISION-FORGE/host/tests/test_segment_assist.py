"""BT-04.04.13 Interactive Segmentation (sample pictures only)."""
from __future__ import annotations

from pathlib import Path

import numpy as np
import pytest
from PIL import Image, ImageDraw

from bt_forge_host.project_service import TASK_NOT_LICENSED
from bt_forge_host.rpc import INVALID_PARAMS, RpcError
from bt_forge_host.segment_assist import NOTHING_FOUND, SegmentAssistService, cut, rle_from_array
from bt_forge_host.shapes import TASK_NOT_SHAPES, ShapeService

from .test_dataset import run_import, setup
from .test_project_service import err, status
from .test_project_settings import Licence
from .test_training import FULL

PRO = {**FULL, "forge.annotation.ai_assist": True}
LITE = {**FULL, "forge.annotation.ai_assist": False}


def disc_picture(path: Path, size=(200, 150), centre=(90, 70), r=30) -> Path:
    """Sample picture: a textured dark background with a bright disc (not a customer image)."""
    rng = np.random.default_rng(1)
    bg = (rng.integers(20, 60, (size[1], size[0], 3))).astype(np.uint8)
    im = Image.fromarray(bg)
    d = ImageDraw.Draw(im)
    d.ellipse([centre[0] - r, centre[1] - r, centre[0] + r, centre[1] + r], fill=(230, 200, 40))
    path.parent.mkdir(parents=True, exist_ok=True)
    im.save(path)
    return path


def project(tmp_path, task="instance-segmentation", ent=PRO):
    tmp_path.mkdir(parents=True, exist_ok=True)
    ds, projects, jobs, _folder = setup(tmp_path, task=task, licence=Licence(status(entitlements=ent)))
    pic = disc_picture(tmp_path / "src" / "disc.png")
    assert run_import(ds, jobs, [pic])["status"] == "completed"
    image_id = ds.list_images({"limit": 5})["items"][0]["id"]
    return SegmentAssistService(projects), ds, projects, image_id


def area_of(rle: dict) -> int:
    return sum(rle["counts"][1::2])


def test_rle_matches_the_annotation_format():
    m = np.array([[1, 1, 0], [0, 0, 1]], dtype=bool)
    assert rle_from_array(m) == {"size": [2, 3], "counts": [0, 2, 3, 1]}
    assert rle_from_array(np.zeros((2, 2), bool)) == {"size": [2, 2], "counts": [4]}


def test_box_cuts_out_the_object(tmp_path):
    svc, ds, projects, image_id = project(tmp_path)
    res = svc.segment({"image_id": image_id, "box": [50, 30, 80, 80]})
    true_area = np.pi * 30 ** 2
    assert res["area"] == area_of(res["mask"])
    assert abs(res["area"] - true_area) / true_area < 0.15
    x, y, w, h = res["box"]
    assert abs(x - 60) <= 3 and abs(y - 40) <= 3 and abs(w - 61) <= 4 and abs(h - 61) <= 4
    assert res["mask"]["size"] == [150, 200]
    # the result saves as an ordinary mask shape
    cid = ds.create_class({"name": "ตัวอย่าง"})["id"]
    shapes = ShapeService(projects, ds)
    shapes.save({"image_id": image_id, "shapes": [{"class_id": cid, "kind": "mask", "mask": res["mask"]}]})
    saved = shapes.get({"image_id": image_id})["shapes"]
    assert saved[0]["kind"] == "mask" and area_of(saved[0]["mask"]) == res["area"]


def test_hints_add_and_remove_parts(tmp_path):
    svc, _ds, _p, image_id = project(tmp_path)
    full = svc.segment({"image_id": image_id, "box": [50, 30, 80, 80]})["area"]
    # an "exclude" hint in the middle of the disc removes area around it
    less = svc.segment({"image_id": image_id, "box": [50, 30, 80, 80], "exclude": [[90, 70]]})["area"]
    assert less < full
    # hints outside the picture are clamped, not refused
    svc.segment({"image_id": image_id, "box": [50, 30, 80, 80], "include": [[-5, 9999]]})


def test_nothing_to_separate_is_reported(tmp_path):
    svc, _ds, _p, image_id = project(tmp_path)
    # the whole box marked as background: no object samples are left
    hints = [[x, y] for x in range(152, 190, 5) for y in range(102, 140, 6)][:50]
    with pytest.raises(RpcError) as e:
        svc.segment({"image_id": image_id, "box": [150, 100, 40, 40], "exclude": hints})
    assert err(e) == NOTHING_FOUND
    # a uniform picture gives GrabCut no background sample either
    with pytest.raises(RpcError) as e:
        cut(np.full((40, 40, 3), 128, np.uint8), (0.0, 0.0, 40.0, 40.0), [], [[20, 20]])
    assert err(e) == NOTHING_FOUND


def test_needs_ai_assist_and_a_segmentation_project(tmp_path):
    svc, *_rest, image_id = project(tmp_path / "lite", ent=LITE)
    with pytest.raises(RpcError) as e:
        svc.segment({"image_id": image_id, "box": [50, 30, 80, 80]})
    assert err(e) == TASK_NOT_LICENSED
    svc2, *_r2, image_id2 = project(tmp_path / "det", task="detection")
    with pytest.raises(RpcError) as e:
        svc2.segment({"image_id": image_id2, "box": [50, 30, 80, 80]})
    assert err(e) == TASK_NOT_SHAPES


@pytest.mark.parametrize("params", [
    {"box": [50, 30, 1, 80]},
    {"box": [50, 30, "x", 80]},
    {"box": [50, 30, 80, 80], "include": [[1, 2, 3]]},
    {"box": [50, 30, 80, 80], "include": [[1, 1]] * 51},
    {"image_id": True, "box": [50, 30, 80, 80]},
])
def test_bad_input_is_refused(tmp_path, params):
    svc, _ds, _p, image_id = project(tmp_path)
    with pytest.raises(RpcError) as e:
        svc.segment({"image_id": image_id, **params})
    assert e.value.code == INVALID_PARAMS


def test_large_pictures_are_cut_smaller_and_scaled_back():
    rgb = np.zeros((1500, 2400, 3), np.uint8)
    rgb[600:900, 1000:1400] = (240, 240, 240)
    m = cut(rgb, (900.0, 500.0, 600.0, 500.0), [], [])
    assert m.shape == (1500, 2400)
    assert abs(int(m.sum()) - 300 * 400) / (300 * 400) < 0.1
