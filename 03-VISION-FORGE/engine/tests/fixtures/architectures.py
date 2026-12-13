"""SYNTHETIC test architectures for BT-05.01.01 — not product models.

They follow the output contract of each task (classification logits, DETR-style boxes,
DETR-style boxes + masks) and include BatchNorm and Dropout so that a missed eval()
would show up as an output mismatch. Weights are produced at test time from a fixed seed
and a few optimizer steps on random data; nothing here is committed as a weights file.
"""

from __future__ import annotations

from collections.abc import Mapping
from pathlib import Path
from typing import Any

import torch
import torch.nn.functional as F
from torch import nn

from biotensor_engine.models import ArchitectureRegistry, ArchitectureSpec

INPUT = {
    "width": 32,
    "height": 32,
    "channels": 3,
    "color_order": "RGB",
    "layout": "NCHW",
    "resize": "stretch",
    "normalize": {"scale": 1 / 255, "mean": [0.485, 0.456, 0.406], "std": [0.229, 0.224, 0.225]},
}
CLASSES = [{"id": 0, "name": "good"}, {"id": 1, "name": "scratch"}, {"id": 2, "name": "dent"}]


def _backbone(width: int) -> nn.Sequential:
    return nn.Sequential(
        nn.Conv2d(3, width, 3, padding=1),
        nn.BatchNorm2d(width),
        nn.ReLU(),
        nn.Conv2d(width, width, 3, stride=2, padding=1),
        nn.BatchNorm2d(width),
        nn.ReLU(),
    )


class TinyClassifier(nn.Module):
    def __init__(self, num_classes: int, width: int = 8) -> None:
        super().__init__()
        self.backbone = _backbone(width)
        self.drop = nn.Dropout(0.5)
        self.head = nn.Linear(width, num_classes)

    def forward(self, x: torch.Tensor) -> dict[str, torch.Tensor]:
        f = self.backbone(x).mean(dim=(2, 3))
        return {"logits": self.head(self.drop(f))}


class TinyDetr(nn.Module):
    def __init__(self, num_classes: int, num_queries: int = 6, width: int = 16, masks: bool = False) -> None:
        super().__init__()
        self.backbone = _backbone(width)
        self.queries = nn.Parameter(torch.randn(num_queries, width))
        self.drop = nn.Dropout(0.3)
        self.cls = nn.Linear(width, num_classes + 1)
        self.box = nn.Linear(width, 4)
        self.mask_embed = nn.Linear(width, width) if masks else None

    def forward(self, x: torch.Tensor) -> dict[str, torch.Tensor]:
        fmap = self.backbone(x)  # B, W, h, w
        pooled = fmap.mean(dim=(2, 3))  # B, W
        q = self.drop(self.queries.unsqueeze(0) + pooled.unsqueeze(1))  # B, Q, W
        out = {"pred_logits": self.cls(q), "pred_boxes": torch.sigmoid(self.box(q))}
        if self.mask_embed is not None:
            out["pred_masks"] = torch.einsum("bqc,bchw->bqhw", self.mask_embed(q), fmap)
        return out


def _int(config: Mapping[str, Any], key: str, default: int) -> int:
    v = config.get(key, default)
    if not isinstance(v, int) or isinstance(v, bool) or v < 1:
        raise ValueError(f"{key} must be a positive integer")
    return v


def build_classifier(config: Mapping[str, Any]) -> nn.Module:
    return TinyClassifier(_int(config, "num_classes", 1), _int(config, "width", 8))


def build_detector(config: Mapping[str, Any]) -> nn.Module:
    return TinyDetr(_int(config, "num_classes", 1), _int(config, "num_queries", 6), _int(config, "width", 16))


def build_segmenter(config: Mapping[str, Any]) -> nn.Module:
    return TinyDetr(_int(config, "num_classes", 1), _int(config, "num_queries", 6), _int(config, "width", 16), masks=True)


def make_registry() -> ArchitectureRegistry:
    return ArchitectureRegistry(
        [
            ArchitectureSpec("test-tiny-classifier", "classification", build_classifier),
            ArchitectureSpec("test-tiny-detr", "detection", build_detector),
            ArchitectureSpec("test-tiny-detr-seg", "instance-segmentation", build_segmenter),
        ]
    )


CASES = {
    "classification": ("test-tiny-classifier", {"num_classes": 3, "width": 8}),
    "detection": ("test-tiny-detr", {"num_classes": 3, "num_queries": 6, "width": 16}),
    "instance-segmentation": ("test-tiny-detr-seg", {"num_classes": 3, "num_queries": 6, "width": 16}),
}


def train_synthetic(task: str, steps: int = 40, seed: int = 0) -> nn.Module:
    """A few Adam steps on one fixed random batch so weights and BatchNorm stats are not at init."""
    torch.manual_seed(seed)
    arch, config = CASES[task]
    model = make_registry().get(arch).build(config)
    opt = torch.optim.Adam(model.parameters(), lr=1e-2)
    x = torch.randn(4, 3, 32, 32)
    model.train()
    for _ in range(steps):
        out = model(x)
        if task == "classification":
            loss = F.cross_entropy(out["logits"], torch.tensor([0, 1, 2, 1]))
        else:
            q = out["pred_logits"].shape[1]
            labels = torch.arange(q).remainder(4).expand(4, q)  # 3 = no-object for every 4th query
            loss = F.cross_entropy(out["pred_logits"].flatten(0, 1), labels.flatten())
            loss = loss + F.l1_loss(out["pred_boxes"], torch.full_like(out["pred_boxes"], 0.3))
            if "pred_masks" in out:
                loss = loss + F.binary_cross_entropy_with_logits(
                    out["pred_masks"], (torch.rand_like(out["pred_masks"]) > 0.5).float()
                )
        opt.zero_grad()
        loss.backward()
        opt.step()
    model.eval()
    return model


def save_checkpoint(model: nn.Module, path: Path) -> Path:
    """Training-checkpoint shape assumed for BT-05.01.01 (provisional until BT-04 defines it)."""
    torch.save(
        {
            "format": "biotensor-train-checkpoint",
            "framework": "pytorch",
            "framework_version": str(torch.__version__),  # plain str: TorchVersion is not weights_only-safe
            "epoch": 1,
            "model_state": model.state_dict(),
            "optimizer_state": {"lr": 1e-2, "step": 40},
        },
        path,
    )
    return path
