"""BT-04.04.12 COCO Auto Label: only matched Classes are kept, boxes become [x, y, w, h], bad files are refused."""
from __future__ import annotations

import hashlib
import os
from pathlib import Path

import pytest
import torch
from PIL import Image

from biotensor_engine.coco_label import coco_categories, load_detector, run
from biotensor_engine.errors import EngineError, TrainErrorCode


def test_categories_are_the_91_coco_outputs():
    names = coco_categories()
    assert len(names) == 91 and names[0] == "__background__" and names[3] == "car" and names[1] == "person"


def test_run_keeps_only_matched_classes_above_threshold(tmp_path: Path):
    img = tmp_path / "a.png"
    Image.new("RGB", (64, 48), (90, 90, 90)).save(img)
    names = coco_categories()
    car, dog = names.index("car"), names.index("dog")

    def detector(xs):
        assert xs[0].shape == (3, 48, 64) and float(xs[0].max()) <= 1.0
        return [{"boxes": torch.tensor([[1.0, 2.0, 11.0, 22.0], [5.0, 5.0, 9.0, 9.0], [0.0, 0.0, 3.0, 3.0]]),
                 "labels": torch.tensor([car, dog, car]), "scores": torch.tensor([0.9, 0.95, 0.2])}]

    events: list[dict] = []
    out = run([{"id": 1, "path": str(img)}, {"id": 2, "path": str(tmp_path / "missing.png")}], {"car": "รถ"},
              detector, "cpu", 0.5, 100, events.append)
    assert out[0] == {"id": 1, "objects": [{"class": "รถ", "score": 0.9, "box": [1.0, 2.0, 10.0, 20.0]}]}
    assert out[1] == {"id": 2, "error": "unreadable"}
    assert events[-1] == {"event": "progress", "done": 2, "total": 2}


def test_weights_are_checked_before_they_are_read(tmp_path: Path):
    with pytest.raises(EngineError) as e:
        load_detector(tmp_path / "none.pth", "0" * 64, "cpu")
    assert e.value.code == TrainErrorCode.PRETRAINED_MISSING
    bad = tmp_path / "bad.pth"
    bad.write_bytes(b"not weights (TEST DATA)")
    with pytest.raises(EngineError) as e:
        load_detector(bad, "0" * 64, "cpu")
    assert e.value.code == TrainErrorCode.PRETRAINED_INVALID
    with pytest.raises(EngineError) as e:  # right hash, but not a torch archive
        load_detector(bad, hashlib.sha256(bad.read_bytes()).hexdigest(), "cpu")
    assert e.value.code == TrainErrorCode.PRETRAINED_INVALID


@pytest.mark.skipif(not os.environ.get("BT_TEST_COCO_WEIGHTS"), reason="set BT_TEST_COCO_WEIGHTS to the pinned file")
def test_real_weights_load():
    path = Path(os.environ["BT_TEST_COCO_WEIGHTS"])
    net = load_detector(path, hashlib.sha256(path.read_bytes()).hexdigest(), "cpu")
    with torch.inference_mode():
        out = net([torch.rand(3, 120, 160)])[0]
    assert set(out) >= {"boxes", "labels", "scores"}
