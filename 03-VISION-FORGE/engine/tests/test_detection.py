"""BT-04.05 detection / instance segmentation: metrics, export outputs, training and resume (CPU, sample data)."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest
import torch
from PIL import Image, ImageDraw

from biotensor_engine.errors import EngineError
from biotensor_engine.models.catalog import CATALOG, production_registry
from biotensor_engine.models.detection import MAX_DETECTIONS, build_detector, unpack
from biotensor_engine.train import classification, detection
from biotensor_engine.train.metrics import ImageResult, average_precision, curves, detection_report, mask_iou


def _r(pl: list[int], ps: list[float], pb: list[list[float]], gl: list[int], gb: list[list[float]]) -> ImageResult:
    return ImageResult(torch.tensor(pl), torch.tensor(ps), torch.tensor(pb, dtype=torch.float32).reshape(-1, 4),
                       torch.tensor(gl), torch.tensor(gb, dtype=torch.float32).reshape(-1, 4))


def test_average_precision_and_curves() -> None:
    assert average_precision([True, True], 2) == pytest.approx(1.0)
    assert average_precision([False, True], 1) == pytest.approx(0.5)
    assert average_precision([], 0) == 0.0
    c = curves([(0.9, True), (0.8, False), (0.7, True)], 2)
    assert c["pr"][-1] == [1.0, round(2 / 3, 4)]
    assert len(c["f1_confidence"]) == 3


def test_detection_report_counts_tp_fp_fn() -> None:
    perfect = _r([0], [0.9], [[0, 0, 10, 10]], [0], [[0, 0, 10, 10]])
    wrong_place = _r([0], [0.9], [[50, 50, 60, 60]], [0], [[0, 0, 10, 10]])
    missed = _r([], [], [], [1], [[0, 0, 5, 5]])
    rep = detection_report([perfect, wrong_place, missed], 2)
    assert rep["objects"] == 3
    assert rep["per_class"][0]["tp"] == 1 and rep["per_class"][0]["fp"] == 1 and rep["per_class"][0]["fn"] == 1
    assert rep["per_class"][1]["fn"] == 1 and rep["per_class"][1]["ap50"] == 0.0
    assert rep["precision"] == pytest.approx(0.5)
    assert rep["recall"] == pytest.approx(1 / 3)
    assert rep["mean_iou"] == pytest.approx(1.0)
    assert [e["index"] for e in rep["errors"]] == [1, 2]
    assert rep["map50"] == pytest.approx((0.5 + 0.0) / 2)
    alone = detection_report([perfect], 2)
    assert alone["map50"] == pytest.approx(1.0) and alone["map"] == pytest.approx(1.0)


def test_detection_trains_a_polygon_as_its_bounding_box(tmp_path: Path) -> None:
    """Forge's Detection editor saves polygons; detection training must use their bounding boxes."""
    objects = [{"label": 0, "box": [2, 3, 10, 5]}, {"label": 1, "polygon": [[20, 10], [40, 12], [30, 30]]}]
    labels, boxes, masks = detection._instances(objects, tmp_path, 64, 48, masks=False)
    assert labels == [0, 1]
    assert boxes[0] == [2.0, 3.0, 12.0, 8.0]
    x1, y1, x2, y2 = boxes[1]
    assert (x1, y1) == (20.0, 10.0) and 40.0 <= x2 <= 41.0 and 30.0 <= y2 <= 31.0


def test_mask_iou() -> None:
    a = torch.zeros((1, 4, 4), dtype=torch.bool)
    a[0, :2] = True
    b = torch.zeros((2, 4, 4), dtype=torch.bool)
    b[0, :2] = True
    b[1, 2:] = True
    assert mask_iou(a, b).tolist() == [[1.0, 0.0]]


@pytest.mark.parametrize("masks", [False, True])
def test_export_outputs_have_fixed_shapes(masks: bool) -> None:
    model = build_detector({"num_classes": 3}, masks).eval()
    x = torch.randn(2, 3, 64, 96)
    with torch.inference_mode():
        out = model(x)
    assert out["pred_logits"].shape == (2, MAX_DETECTIONS, 4)
    assert out["pred_boxes"].shape == (2, MAX_DETECTIONS, 4)
    assert ("pred_masks" in out) == masks
    if masks:
        assert out["pred_masks"].shape == (2, MAX_DETECTIONS, 16, 24)
    # padded rows read as "no object"
    probs = out["pred_logits"].softmax(-1)
    assert float(probs[:, -1, -1].min()) > 0.99


def test_pack_and_unpack_round_trip() -> None:
    model = build_detector({"num_classes": 2}, False)
    det = {"boxes": torch.tensor([[10.0, 20.0, 30.0, 60.0]]), "scores": torch.tensor([0.8]),
           "labels": torch.tensor([2])}
    out = model.pack([det], 100, 100)
    got = unpack(out, 0, 100, 100, 0.5)
    assert len(got) == 1
    assert got[0]["class_index"] == 1
    assert got[0]["score"] == pytest.approx(0.8, abs=1e-3)
    assert got[0]["box"] == pytest.approx([10.0, 20.0, 20.0, 40.0], abs=0.05)
    assert unpack(out, 0, 100, 100, 0.9) == []


def test_catalog_lists_detection_and_segmentation() -> None:
    reg = production_registry()
    assert reg.get("fasterrcnn_mobilenet_v3_large_fpn").task == "detection"
    assert reg.get("maskrcnn_mobilenet_v3_large_fpn").task == "instance-segmentation"
    assert CATALOG["maskrcnn_mobilenet_v3_large_fpn"].weights == "mobilenet_v3_large"


def _project(root: Path, task: str, epochs: int) -> dict[str, Any]:
    (root / "images").mkdir(parents=True, exist_ok=True)
    items = []
    for i in range(6):
        im = Image.new("RGB", (64, 64), (30, 30, 30))
        ImageDraw.Draw(im).rectangle([8 + i, 8, 40 + i, 40], fill=(230, 90, 40))
        im.save(root / "images" / f"{i}.png")
        obj: dict[str, Any] = ({"label": 0, "box": [8 + i, 8, 32, 32]} if task == "detection"
                               else {"label": 0, "polygon": [[8 + i, 8], [40 + i, 8], [40 + i, 40], [8 + i, 40]]})
        items.append({"path": f"images/{i}.png", "split": ["train", "train", "train", "val", "val", "test"][i],
                      "objects": [obj]})
    arch = "fasterrcnn_mobilenet_v3_large_fpn" if task == "detection" else "maskrcnn_mobilenet_v3_large_fpn"
    return {"task": task, "project_dir": str(root), "classes": [{"id": 0, "name": "sample"}], "items": items,
            "config": {"architecture": arch, "epochs": epochs, "batch_size": 2, "learning_rate": 0.0005,
                       "image_size": 64, "seed": 1, "patience": 5, "pretrained": False, "device": "cpu",
                       "optimizer": "sgd", "augment": {"flip": True, "color": False, "scale": False}}}


@pytest.mark.parametrize("task", ["detection", "instance-segmentation"])
def test_train_then_resume_on_cpu(tmp_path: Path, task: str) -> None:
    manifest = _project(tmp_path, task, 1)
    run = tmp_path / "runs" / "1"
    run.mkdir(parents=True)
    events: list[dict[str, Any]] = []
    result = classification.train(manifest, run, None, events.append)  # dispatches on the task
    assert result["best_epoch"] == 1
    assert (run / "best.pt").is_file() and (run / "last.pt").is_file()
    epoch = next(e for e in events if e["event"] == "epoch")
    assert {"train_loss", "val_map50", "val_map", "val_precision", "val_recall", "val_f1"} <= set(epoch)
    evaluated = next(e for e in events if e["event"] == "evaluated")
    assert evaluated["task"] == task and evaluated["iou_kind"] == ("mask" if task != "detection" else "box")
    assert json.dumps(evaluated, allow_nan=False)

    resumed: list[dict[str, Any]] = []
    manifest2 = {**manifest, "config": {**manifest["config"], "epochs": 2}, "resume_from": "runs/1/last.pt"}
    detection.train(manifest2, run, None, resumed.append)
    assert resumed[0]["resumed_from_epoch"] == 1
    assert [e["epoch"] for e in resumed if e["event"] == "epoch"] == [2]


def test_resume_outside_the_project_is_refused(tmp_path: Path) -> None:
    manifest = {**_project(tmp_path / "p", "detection", 1), "resume_from": "../elsewhere/last.pt"}
    run = tmp_path / "p" / "runs" / "1"
    run.mkdir(parents=True)
    with pytest.raises(EngineError):
        detection.train(manifest, run, None, lambda _e: None)


def test_task_and_model_must_match(tmp_path: Path) -> None:
    manifest = _project(tmp_path, "detection", 1)
    manifest["config"]["architecture"] = "mobilenet_v3_large"
    with pytest.raises(EngineError):
        detection.train(manifest, tmp_path, None, lambda _e: None)


def test_classification_config_accepts_optimizer_and_augment() -> None:
    base = {"architecture": "resnet18", "epochs": 1, "batch_size": 2, "learning_rate": 0.001, "image_size": 64,
            "seed": 0, "patience": 1}
    cfg = classification.TrainConfig.parse({**base, "optimizer": "sgd", "augment": {"rotate": True}})
    assert cfg.optimizer == "sgd" and cfg.augment == {"rotate": True}
    with pytest.raises(EngineError):
        classification.TrainConfig.parse({**base, "optimizer": "lion"})
    with pytest.raises(EngineError):
        classification.TrainConfig.parse({**base, "augment": {"cutmix": True}})


def test_label_rle_matches_the_annotation_format() -> None:
    import numpy as np

    from biotensor_engine.cli import _rle

    m = np.zeros((3, 4), dtype=bool)
    m[1, 1:3] = True
    assert _rle(m) == {"size": [3, 4], "counts": [5, 2, 5]}
    full = np.ones((2, 2), dtype=bool)
    assert _rle(full) == {"size": [2, 2], "counts": [0, 4]}
    assert sum(_rle(m)["counts"]) == 12


def test_loop_free_mask_paste_matches_torchvision() -> None:
    """BT-05.01.04: the exported graph pastes masks without torchvision's scripted loop (OpenVINO cannot convert
    an ONNX Loop); the result must equal torchvision's paste_masks_in_image for boxes inside the picture."""
    from torchvision.models.detection.roi_heads import paste_masks_in_image

    from biotensor_engine.models.detection import paste_masks

    g = torch.Generator().manual_seed(0)
    worst = 0.0
    for _ in range(50):
        n = 5
        h, w = (int(v) for v in torch.randint(20, 160, (2,), generator=g))
        masks = torch.rand(n, 1, 28, 28, generator=g)
        xy = torch.rand(n, 2, generator=g) * torch.tensor([w, h]) * 0.9
        wh = torch.rand(n, 2, generator=g) * torch.tensor([w, h]) * 0.8 + 0.3
        boxes = torch.cat([xy, torch.minimum(xy + wh, torch.tensor([w, h]).float())], 1)
        a = paste_masks_in_image(masks, boxes, (h, w))[:, 0]
        worst = max(worst, float((a - paste_masks(masks, boxes, h, w)).abs().max()))
    assert worst < 1e-4

