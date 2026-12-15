"""Accuracy after conversion (BT-05.01.11): the native and the converted model on the same labelled pictures.

The pictures are the project's held-out test split (never the training pictures). The main metric is top-1
accuracy for classification and mAP@0.5 (box IoU for detection, mask IoU for instance segmentation) computed
with Vision Forge's own evaluation code (train/metrics.py), so the numbers match the Evaluation screen.
The conversion fails with BT-ENG-4107 when the converted model loses more than ``max_drop`` (absolute).
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import TYPE_CHECKING, Any

import numpy as np
import torch
import torch.nn.functional as F

from biotensor_engine.errors import ConvertErrorCode, EngineError

if TYPE_CHECKING:
    from biotensor_engine.export.convert import Runner
    from biotensor_engine.export.native import NativeModel

MAX_PICTURES = 500
SCORE_FLOOR = 0.05  # detections kept for AP (the AP curve needs the low-score tail too)


@dataclass(frozen=True)
class AccuracyRequest:
    root: Path  # project folder; item paths are relative to it
    items: Sequence[Mapping[str, Any]]  # Vision Forge manifest items: {"path", "label"} or {"path", "objects"}
    max_drop: float = 0.01  # largest allowed loss of the main metric (0.01 = 1 percentage point)


def _paths(req: AccuracyRequest) -> list[Path]:
    root = Path(req.root).resolve()
    out = []
    for it in req.items:
        p = (root / str(it["path"])).resolve()
        if not p.is_relative_to(root):
            raise EngineError(ConvertErrorCode.CALIBRATION_INVALID, "A test picture lies outside the project folder.")
        out.append(p)
    return out


def _detections(outputs: Mapping[str, torch.Tensor], i: int, h: int, w: int, mask_prob: bool) -> dict[str, torch.Tensor]:
    probs = outputs["pred_logits"][i].float().softmax(-1)[:, :-1]
    scores, labels = probs.max(-1)
    keep = scores >= SCORE_FLOOR
    cx, cy, bw, bh = outputs["pred_boxes"][i][keep].float().unbind(-1)
    det = {
        "labels": labels[keep],
        "scores": scores[keep],
        "boxes": torch.stack([(cx - bw / 2) * w, (cy - bh / 2) * h, (cx + bw / 2) * w, (cy + bh / 2) * h], -1),
    }
    if "pred_masks" in outputs:
        m = outputs["pred_masks"][i][keep].float()
        det["masks"] = (m if mask_prob else m.sigmoid()) > 0.5
    return det


def _ground_truth(
    req: AccuracyRequest, item: Mapping[str, Any], path: Path, h: int, w: int, mh: int, mw: int, masks: bool
) -> dict[str, torch.Tensor]:
    from PIL import Image

    from biotensor_engine.train.detection import _instances

    with Image.open(path) as im:
        iw, ih = im.size
    labels, boxes, mask_images = _instances(item.get("objects", []), Path(req.root), iw, ih, masks)
    sx, sy = w / iw, h / ih
    b = torch.tensor(boxes, dtype=torch.float32).reshape(-1, 4) * torch.tensor([sx, sy, sx, sy])
    gt = {"labels": torch.tensor(labels, dtype=torch.int64), "boxes": b}
    if masks:
        gt["masks"] = (
            torch.stack(
                [
                    F.interpolate(
                        torch.from_numpy(np.asarray(m, dtype=np.float32)[None, None] / 255),
                        size=(mh, mw),
                        mode="bilinear",
                        align_corners=False,
                    )[0, 0]
                    > 0.5
                    for m in mask_images
                ]
            )
            if mask_images
            else torch.zeros((0, mh, mw), dtype=torch.bool)
        )
    return gt


def _score(
    task: str, req: AccuracyRequest, paths: list[Path], outputs: Mapping[str, torch.Tensor], h: int, w: int, mask_prob: bool
) -> float:
    if task == "classification":
        labels = torch.tensor([int(it["label"]) for it in req.items])
        return float((outputs["logits"].argmax(-1) == labels).float().mean())
    from biotensor_engine.train.metrics import ImageResult, detection_report

    masks = task == "instance-segmentation"
    results = []
    num_classes = outputs["pred_logits"].shape[-1] - 1
    for i, (item, path) in enumerate(zip(req.items, paths, strict=True)):
        mh, mw = outputs["pred_masks"].shape[-2:] if masks else (1, 1)
        d = _detections(outputs, i, h, w, mask_prob)
        g = _ground_truth(req, item, path, h, w, mh, mw, masks)
        results.append(ImageResult(d["labels"], d["scores"], d["boxes"], g["labels"], g["boxes"], d.get("masks"), g.get("masks")))
    return float(detection_report(results, num_classes, use_masks=masks)["map50"])


def measure_accuracy(
    req: AccuracyRequest, native: NativeModel, runner: Runner, batch: int | None, mask_prob: bool
) -> dict[str, Any]:
    from biotensor_engine.export.convert import _native_outputs, preprocess_images, run_converted

    task, cfg = native.descriptor["task"], native.descriptor["input"]
    if not req.items:
        raise EngineError(ConvertErrorCode.CALIBRATION_INVALID, "Accuracy needs labelled test pictures; the test split is empty.")
    if len(req.items) > MAX_PICTURES:
        req = AccuracyRequest(req.root, list(req.items)[:MAX_PICTURES], req.max_drop)
    paths = _paths(req)
    x = preprocess_images(paths, cfg)
    ref = _native_outputs(native, task, x, batch)
    got = run_converted(runner, task, x, batch)
    h, w = cfg["height"], cfg["width"]
    metric = "accuracy" if task == "classification" else ("mask_map50" if task == "instance-segmentation" else "map50")
    a, b = _score(task, req, paths, ref, h, w, mask_prob), _score(task, req, paths, got, h, w, mask_prob)
    drop = a - b
    return {
        "metric": metric,
        "pictures": len(paths),
        "native": round(a, 6),
        "converted": round(b, 6),
        "drop": round(drop, 6),
        "max_drop": req.max_drop,
        "check": {
            "name": "accuracy_within_limit",
            "passed": drop <= req.max_drop + 1e-12,
            "metric": metric,
            "native": round(a, 6),
            "converted": round(b, 6),
            "drop": round(drop, 6),
            "max_drop": req.max_drop,
        },
    }
