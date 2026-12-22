"""B-07: ``predict`` returns the mask the model predicted for each object (Instance Segmentation), in the tested
picture's pixels, never a mask made from the box. A stand-in model with known outputs checks the conversion; the
real trained model is covered by the Forge Segmentation E2E. Pictures are synthetic test data."""

from __future__ import annotations

import argparse
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import numpy as np
import pytest
import torch
from PIL import Image

from biotensor_engine import cli

IN = 32  # model input size; masks are IN / 4 like the exported models


def _decode(mask: dict[str, Any]) -> np.ndarray:
    h, w = mask["size"]
    flat = np.zeros(h * w, dtype=bool)
    pos, on = 0, False
    for c in mask["counts"]:
        flat[pos : pos + c] = on
        pos, on = pos + c, not on
    assert pos == h * w
    return flat.reshape(h, w)


class _Model:
    """Query 0: class 0 with a mask on the top-left quarter only, while its box is the whole picture.
    Query 1: class 1 with a mask on the bottom-right quarter. Query 2: below the threshold."""

    def __init__(self, masks: bool) -> None:
        self.masks = masks

    def __call__(self, x: torch.Tensor) -> dict[str, torch.Tensor]:
        logits = torch.tensor([[[6.0, 0.0, 0.0], [0.0, 5.0, 0.0], [0.0, 0.0, 6.0]]])
        boxes = torch.tensor([[[0.5, 0.5, 1.0, 1.0], [0.75, 0.75, 0.5, 0.5], [0.5, 0.5, 0.2, 0.2]]])
        out = {"pred_logits": logits, "pred_boxes": boxes}
        if self.masks:
            m = torch.zeros(1, 3, IN // 4, IN // 4)
            m[0, 0, : IN // 8, : IN // 8] = 1.0
            m[0, 1, IN // 8 :, IN // 8 :] = 1.0
            out["pred_masks"] = m
        return out


def _predict(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, task: str) -> dict[str, Any]:
    descriptor = {
        "task": task,
        "input": {"height": IN, "width": IN, "normalize": {"scale": 1 / 255, "mean": [0, 0, 0], "std": [1, 1, 1]}},
        "classes": [{"id": 0, "name": "crack"}, {"id": 1, "name": "dent"}],
    }
    native = SimpleNamespace(descriptor=descriptor, model=_Model(task == "instance-segmentation"))
    monkeypatch.setattr("biotensor_engine.export.native.load_native", lambda *a, **k: native)
    picture = tmp_path / "sample.png"
    Image.new("RGB", (80, 48), (20, 20, 20)).save(picture)  # not square, not the input size
    events: list[dict[str, Any]] = []
    args = argparse.Namespace(artifact=str(tmp_path), image=str(picture), top=5, threshold=0.5, max_objects=100)
    cli.cmd_predict(args, events.append)
    return events[-1]


def test_segmentation_predict_returns_the_models_masks_in_picture_pixels(tmp_path, monkeypatch):
    res = _predict(tmp_path, monkeypatch, "instance-segmentation")
    dets = res["detections"]
    assert [d["name"] for d in dets] == ["crack", "dent"]  # best first; the third query is below the threshold
    first, second = (_decode(d["mask"]) for d in dets)
    assert first.shape == second.shape == (48, 80)
    # crack: the top-left quarter of the picture, although its box is the whole picture
    assert first[:20, :36].all() and not first[28:, :].any() and not first[:, 44:].any()
    assert 0.15 < first.mean() < 0.35
    # dent: the bottom-right quarter
    assert second[28:, 44:].all() and not second[:20, :].any() and not second[:, :36].any()
    assert not (first & second).any()


def test_detection_predict_has_no_masks(tmp_path, monkeypatch):
    res = _predict(tmp_path, monkeypatch, "detection")
    assert res["detections"] and all("mask" not in d for d in res["detections"])
