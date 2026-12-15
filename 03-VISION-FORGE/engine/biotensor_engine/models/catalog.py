"""Production model catalog (BT-04.05): the architectures Vision Forge can train and export.

Every entry is built from torchvision code (BSD-3-Clause) and wrapped so that forward() returns the export
contract's outputs (``logits`` for classification; see models/detection.py for detection / segmentation).
Pretrained weights are never fetched while the app runs: they are read from a local folder and accepted
only when their SHA-256 matches the pinned value in ``weights.json`` (provenance and licence notes live
there too; ImageNet weights follow decision L-03).
"""

from __future__ import annotations

import hashlib
import json
from collections.abc import Mapping
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import torch
from torch import nn

from biotensor_engine.errors import EngineError, TrainErrorCode
from biotensor_engine.models.registry import ArchitectureRegistry, ArchitectureSpec

WEIGHTS_CATALOG = Path(__file__).with_name("weights.json")
MAX_WEIGHTS_BYTES = 512 * 1024 * 1024


class Classifier(nn.Module):
    """Wraps a torchvision classifier so its output matches TASK_OUTPUTS['classification']."""

    def __init__(self, net: nn.Module) -> None:
        super().__init__()
        self.net = net

    def forward(self, x: torch.Tensor) -> dict[str, torch.Tensor]:
        return {"logits": self.net(x)}


def _num_classes(config: Mapping[str, Any]) -> int:
    n = config.get("num_classes")
    if not isinstance(n, int) or isinstance(n, bool) or not 1 <= n <= 10000:
        raise ValueError("num_classes must be an integer from 1 to 10000")
    return n


def _mobilenet_v3_large(num_classes: int | None) -> nn.Module:
    from torchvision.models import mobilenet_v3_large

    net = mobilenet_v3_large(weights=None)
    if num_classes is not None:
        head = net.classifier[3]
        assert isinstance(head, nn.Linear)
        net.classifier[3] = nn.Linear(head.in_features, num_classes)
    return net


def _resnet18(num_classes: int | None) -> nn.Module:
    from torchvision.models import resnet18

    net = resnet18(weights=None)
    if num_classes is not None:
        net.fc = nn.Linear(net.fc.in_features, num_classes)
    return net


@dataclass(frozen=True)
class CatalogEntry:
    name: str
    task: str
    label: str
    description: str
    make: Any  # classification: (num_classes | None) -> nn.Module ; None keeps the pretrained 1000-class head
    weights: str = ""  # key in weights.json of the pretrained file this entry starts from
    detector: Any = None  # detection / segmentation: (config, backbone_state | None) -> nn.Module

    def build(self, config: Mapping[str, Any]) -> nn.Module:
        if self.detector is not None:
            built: nn.Module = self.detector(config, None)
            return built
        return Classifier(self.make(_num_classes(config)))


def _faster_rcnn(config: Mapping[str, Any], state: Mapping[str, torch.Tensor] | None) -> nn.Module:
    from biotensor_engine.models.detection import build_detector

    return build_detector(config, False, state)


def _mask_rcnn(config: Mapping[str, Any], state: Mapping[str, torch.Tensor] | None) -> nn.Module:
    from biotensor_engine.models.detection import build_detector

    return build_detector(config, True, state)


CATALOG: dict[str, CatalogEntry] = {
    "mobilenet_v3_large": CatalogEntry(
        "mobilenet_v3_large",
        "classification",
        "MobileNetV3 Large",
        "เล็กและเร็ว เหมาะกับ CPU และอุปกรณ์หน้างาน",
        _mobilenet_v3_large,
        "mobilenet_v3_large",
    ),
    "resnet18": CatalogEntry(
        "resnet18",
        "classification",
        "ResNet-18",
        "โมเดลมาตรฐาน แม่นยำขึ้นเล็กน้อย ใช้หน่วยความจำมากกว่า",
        _resnet18,
        "resnet18",
    ),
    "fasterrcnn_mobilenet_v3_large_fpn": CatalogEntry(
        "fasterrcnn_mobilenet_v3_large_fpn",
        "detection",
        "Faster R-CNN MobileNetV3",
        "ตรวจจับวัตถุด้วยกรอบสี่เหลี่ยม เร็วพอสำหรับ CPU และ GPU ขนาดเล็ก",
        None,
        "mobilenet_v3_large",
        _faster_rcnn,
    ),
    "maskrcnn_mobilenet_v3_large_fpn": CatalogEntry(
        "maskrcnn_mobilenet_v3_large_fpn",
        "instance-segmentation",
        "Mask R-CNN MobileNetV3",
        "แยกวัตถุรายชิ้นพร้อม Mask ใช้หน่วยความจำมากกว่าการตรวจจับ",
        None,
        "mobilenet_v3_large",
        _mask_rcnn,
    ),
}
DEFAULT_ARCHITECTURE = "mobilenet_v3_large"
DEFAULT_BY_TASK = {
    "classification": "mobilenet_v3_large",
    "detection": "fasterrcnn_mobilenet_v3_large_fpn",
    "instance-segmentation": "maskrcnn_mobilenet_v3_large_fpn",
}


def production_registry() -> ArchitectureRegistry:
    return ArchitectureRegistry([ArchitectureSpec(e.name, e.task, e.build) for e in CATALOG.values()])


def weights_catalog() -> dict[str, dict[str, Any]]:
    data: dict[str, dict[str, Any]] = json.loads(WEIGHTS_CATALOG.read_text(encoding="utf-8"))["weights"]
    return data


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def pretrained_status(weights_dir: Path | None) -> dict[str, bool]:
    """Which architectures have their pinned pretrained file present (size only; hash is checked on use)."""
    out: dict[str, bool] = {}
    files = weights_catalog()
    for name, entry in CATALOG.items():
        info = files.get(entry.weights)
        f = weights_dir / info["file"] if weights_dir and info else None
        out[name] = bool(info and f and f.is_file() and f.stat().st_size == info["bytes"])
    return out


def pretrained_state(name: str, weights_dir: Path) -> dict[str, torch.Tensor]:
    """The pinned ImageNet state dict an architecture starts from (SHA-256 checked before it is read)."""
    entry = CATALOG.get(name)
    info = weights_catalog().get(entry.weights) if entry else None
    if info is None or entry is None:
        raise EngineError(TrainErrorCode.PRETRAINED_MISSING, f"No pretrained weights are listed for '{name}'.")
    path = weights_dir / info["file"]
    if not path.is_file():
        raise EngineError(
            TrainErrorCode.PRETRAINED_MISSING,
            f"Pretrained weights for {entry.label} are not installed ({info['file']}).",
        )
    if path.stat().st_size > MAX_WEIGHTS_BYTES or sha256_file(path) != info["sha256"]:
        raise EngineError(
            TrainErrorCode.PRETRAINED_INVALID,
            f"Pretrained weights for {entry.label} do not match the pinned SHA-256 and were not used.",
        )
    try:
        state = torch.load(path, map_location="cpu", weights_only=True)
    except Exception:  # torch raises many types for bad archives
        raise EngineError(TrainErrorCode.PRETRAINED_INVALID, f"Pretrained weights for {entry.label} cannot be read.") from None
    if not isinstance(state, dict):
        raise EngineError(TrainErrorCode.PRETRAINED_INVALID, f"Pretrained weights for {entry.label} cannot be read.")
    return state


def load_pretrained(name: str, weights_dir: Path) -> nn.Module:
    """The classification architecture with its pinned ImageNet weights, head not yet replaced."""
    state = pretrained_state(name, weights_dir)
    net = CATALOG[name].make(None)
    net.load_state_dict(state, strict=True)
    return net


def with_new_head(name: str, net: nn.Module, num_classes: int) -> Classifier:
    """Replace the 1000-class ImageNet head of a pretrained network with one for this project."""
    if name == "mobilenet_v3_large":
        head = net.classifier[3]
        net.classifier[3] = nn.Linear(head.in_features, num_classes)
    elif name == "resnet18":
        net.fc = nn.Linear(net.fc.in_features, num_classes)
    else:
        raise EngineError(TrainErrorCode.INVALID_CONFIGURATION, f"Unknown architecture '{name[:40]}'.")
    return Classifier(net)
