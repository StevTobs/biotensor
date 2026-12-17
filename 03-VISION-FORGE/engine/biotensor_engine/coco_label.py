"""BT-04.04.12 Auto Label with a ready-made COCO detector (no training on this project needed).

torchvision Faster R-CNN MobileNetV3-Large-FPN trained on COCO 2017 finds 80 everyday kinds of object (person, car,
dog, bottle ...). Only the Project Classes the host matched to a COCO name are suggested; everything else the
detector finds is dropped. Weights come from the pinned file (SHA-256 checked before torch reads it).
Pictures stay on this computer.
"""

from __future__ import annotations

import json
from collections.abc import Callable
from pathlib import Path
from typing import Any

from biotensor_engine.errors import EngineError, TrainErrorCode

MAX_WEIGHTS_BYTES = 512 * 1024**2


def coco_categories() -> list[str]:
    """The detector's 91 output names (index 0 = background, "N/A" = unused ids), from torchvision's metadata."""
    from torchvision.models.detection import FasterRCNN_MobileNet_V3_Large_FPN_Weights

    return list(FasterRCNN_MobileNet_V3_Large_FPN_Weights.COCO_V1.meta["categories"])


def load_detector(weights: Path, sha256: str, device: str) -> Any:
    import torch
    from torchvision.models.detection import fasterrcnn_mobilenet_v3_large_fpn

    from biotensor_engine.models.catalog import sha256_file

    if not weights.is_file():
        raise EngineError(TrainErrorCode.PRETRAINED_MISSING, "The COCO detector weights are not installed.")
    if weights.stat().st_size > MAX_WEIGHTS_BYTES or sha256_file(weights) != sha256:
        raise EngineError(TrainErrorCode.PRETRAINED_INVALID,
                          "The COCO detector weights do not match the pinned SHA-256 and were not used.")
    try:
        state = torch.load(weights, map_location="cpu", weights_only=True)
        net = fasterrcnn_mobilenet_v3_large_fpn(weights=None, weights_backbone=None, num_classes=91)
        net.load_state_dict(state, strict=True)
    except Exception:  # noqa: BLE001 (torch raises many types for bad archives)
        raise EngineError(TrainErrorCode.PRETRAINED_INVALID, "The COCO detector weights cannot be read.") from None
    return net.eval().to(device)


def run(items: list[dict[str, Any]], mapping: dict[str, str], detector: Any, device: str, threshold: float,
        max_objects: int, emit: Callable[[dict[str, Any]], None]) -> list[dict[str, Any]]:
    """One result per picture: ``{"id", "objects": [{"class": <project class>, "score", "box": [x, y, w, h]}]}``."""
    import torch
    from torchvision.transforms.functional import pil_to_tensor

    from biotensor_engine.train.classification import open_rgb

    names = coco_categories()
    wanted = {i: mapping[n] for i, n in enumerate(names) if n in mapping}
    results: list[dict[str, Any]] = []
    for n, item in enumerate(items):
        entry: dict[str, Any] = {"id": item["id"]}
        try:
            image = open_rgb(Path(item["path"]))
        except Exception:  # noqa: BLE001 (any unreadable picture is skipped and reported)
            entry["error"] = "unreadable"
            results.append(entry)
            emit({"event": "progress", "done": n + 1, "total": len(items)})
            continue
        x = pil_to_tensor(image).float().div(255.0).to(device)
        with torch.inference_mode():
            out = detector([x])[0]
        objs: list[dict[str, Any]] = []
        for box, label, score in zip(out["boxes"].tolist(), out["labels"].tolist(), out["scores"].tolist(),
                                     strict=True):
            cls = wanted.get(int(label))
            if cls is None or score < threshold:
                continue
            x0, y0, x1, y1 = box
            objs.append({"class": cls, "score": round(float(score), 4),
                         "box": [round(x0, 1), round(y0, 1), round(x1 - x0, 1), round(y1 - y0, 1)]})
            if len(objs) >= max_objects:
                break
        entry["objects"] = objs
        results.append(entry)
        emit({"event": "progress", "done": n + 1, "total": len(items)})
    return results


def cmd(args: Any, emit: Callable[[dict[str, Any]], None]) -> None:
    import torch

    items = json.loads(Path(args.list).read_text(encoding="utf-8"))
    mapping = json.loads(Path(args.map).read_text(encoding="utf-8"))
    if not isinstance(mapping, dict) or not mapping:
        raise EngineError(TrainErrorCode.INVALID_CONFIGURATION, "No Project Class matches a COCO object name.")
    device = "cuda" if args.device != "cpu" and torch.cuda.is_available() else "cpu"
    detector = load_detector(Path(args.weights), args.sha256, device)
    results = run(items, {str(k): str(v) for k, v in mapping.items()}, detector, device, args.threshold,
                  args.max_objects, emit)
    Path(args.out).write_text(json.dumps({"task": "detection", "results": results}), encoding="utf-8")
    emit({"event": "result", "images": len(results)})
