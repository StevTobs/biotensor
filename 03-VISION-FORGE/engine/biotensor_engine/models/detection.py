"""Object detection and instance segmentation models (BT-04.05.02-03).

Faster R-CNN / Mask R-CNN from torchvision (BSD-3-Clause) on a MobileNetV3-Large FPN backbone. The backbone
can start from the same pinned ImageNet weights as classification (decision L-03); no COCO detector weights
are used. Batch norm in the backbone is frozen (FrozenBatchNorm2d), as torchvision does for detection.

The model takes the same input as classification: a batch of size x size images already scaled and
normalised (mean / std); torchvision's own resize and normalisation are switched off so the exported
``input`` description stays true. For export, forward(x) returns fixed-size tensors (export contract,
DETR-like): ``pred_logits`` [B, Q, C + 1] (last column = no object), ``pred_boxes`` [B, Q, 4] as normalised
(cx, cy, w, h), and for instance segmentation ``pred_masks`` [B, Q, H / 4, W / 4] mask probabilities.
"""

from __future__ import annotations

import math
from collections.abc import Mapping
from typing import Any

import torch
import torch.nn.functional as F
from torch import nn

MAX_DETECTIONS = 100
MASK_STRIDE = 4
NO_OBJECT_LOGIT = -20.0


def _no_resize_transform() -> nn.Module:
    from torchvision.models.detection.transform import GeneralizedRCNNTransform

    class NoResize(GeneralizedRCNNTransform):
        """Input is already resized and normalised by the caller (same as classification)."""

        def resize(
            self, image: torch.Tensor, target: dict[str, torch.Tensor] | None = None
        ) -> tuple[torch.Tensor, dict[str, torch.Tensor] | None]:
            return image, target

    return NoResize(min_size=64, max_size=4096, image_mean=[0.0, 0.0, 0.0], image_std=[1.0, 1.0, 1.0],
                    size_divisible=32)


def build_rcnn(num_classes: int, masks: bool, backbone_state: Mapping[str, torch.Tensor] | None = None) -> nn.Module:
    """torchvision R-CNN with ``num_classes`` object classes (+1 background inside the model)."""
    from torchvision.models import mobilenet_v3_large
    from torchvision.models.detection import FasterRCNN, MaskRCNN
    from torchvision.models.detection.anchor_utils import AnchorGenerator
    from torchvision.models.detection.backbone_utils import _mobilenet_extractor
    from torchvision.ops.misc import FrozenBatchNorm2d

    body = mobilenet_v3_large(weights=None, norm_layer=FrozenBatchNorm2d)
    if backbone_state is not None:
        body.load_state_dict(dict(backbone_state), strict=True)
    backbone = _mobilenet_extractor(body, True, 6)
    anchor_sizes = ((32, 64, 128, 256, 512),) * 3
    anchors = AnchorGenerator(anchor_sizes, ((0.5, 1.0, 2.0),) * len(anchor_sizes))
    kind = MaskRCNN if masks else FasterRCNN
    net: nn.Module = kind(
        backbone,
        num_classes=num_classes + 1,
        rpn_anchor_generator=anchors,
        min_size=64,
        max_size=4096,
        box_detections_per_img=MAX_DETECTIONS,
        box_score_thresh=0.01,
    )
    net.transform = _no_resize_transform()
    return net


class Detector(nn.Module):
    """R-CNN wrapped to the export contract (see module docstring). Training: forward(x, targets) -> losses."""

    def __init__(self, net: nn.Module, num_classes: int, masks: bool) -> None:
        super().__init__()
        self.net = net
        self.num_classes = num_classes
        self.masks = masks

    def detect(self, x: torch.Tensor) -> list[dict[str, torch.Tensor]]:
        """Raw torchvision detections (labels 1..C, boxes xyxy in input pixels, masks [N, 1, H, W])."""
        out: list[dict[str, torch.Tensor]] = self.net(list(x))
        return out

    def forward(self, x: torch.Tensor, targets: list[dict[str, torch.Tensor]] | None = None) -> dict[str, torch.Tensor]:
        if targets is not None:
            losses: dict[str, torch.Tensor] = self.net(list(x), targets)
            return losses
        return self.pack(self.detect(x), x.shape[-2], x.shape[-1])

    def pack(self, dets: list[dict[str, torch.Tensor]], h: int, w: int) -> dict[str, torch.Tensor]:
        b, q, c = len(dets), MAX_DETECTIONS, self.num_classes
        dev = dets[0]["boxes"].device if dets else torch.device("cpu")
        logits = torch.full((b, q, c + 1), NO_OBJECT_LOGIT, device=dev)
        logits[:, :, c] = 0.0
        boxes = torch.zeros((b, q, 4), device=dev)
        out: dict[str, torch.Tensor] = {}
        masks = torch.zeros((b, q, max(1, h // MASK_STRIDE), max(1, w // MASK_STRIDE)), device=dev) if self.masks else None
        for i, d in enumerate(dets):
            n = min(int(d["scores"].shape[0]), q)
            if n == 0:
                continue
            s = d["scores"][:n].clamp(1e-6, 1 - 1e-6)
            rows = torch.arange(n, device=dev)
            logits[i, :n, c] = torch.log1p(-s)
            logits[i, rows, (d["labels"][:n] - 1).clamp(0, c - 1)] = torch.log(s)
            xyxy = d["boxes"][:n]
            boxes[i, :n, 0] = (xyxy[:, 0] + xyxy[:, 2]) / 2 / w
            boxes[i, :n, 1] = (xyxy[:, 1] + xyxy[:, 3]) / 2 / h
            boxes[i, :n, 2] = (xyxy[:, 2] - xyxy[:, 0]) / w
            boxes[i, :n, 3] = (xyxy[:, 3] - xyxy[:, 1]) / h
            if masks is not None and "masks" in d:
                masks[i, :n] = F.interpolate(d["masks"][:n], size=masks.shape[-2:], mode="bilinear",
                                             align_corners=False)[:, 0]
        out["pred_logits"] = logits
        out["pred_boxes"] = boxes
        if masks is not None:
            out["pred_masks"] = masks
        return out


def build_detector(config: Mapping[str, Any], masks: bool,
                   backbone_state: Mapping[str, torch.Tensor] | None = None) -> Detector:
    n = config.get("num_classes")
    if not isinstance(n, int) or isinstance(n, bool) or not 1 <= n <= 1000:
        raise ValueError("num_classes must be an integer from 1 to 1000")
    return Detector(build_rcnn(n, masks, backbone_state), n, masks)


def unpack(out: Mapping[str, torch.Tensor], index: int, h: int, w: int, threshold: float) -> list[dict[str, Any]]:
    """Detections of one image from the exported outputs, boxes in pixels [x, y, w, h], best first."""
    probs = out["pred_logits"][index].softmax(-1)
    scores, labels = probs[:, :-1].max(-1)
    keep = (scores >= threshold).nonzero().flatten().tolist()
    res = []
    for q in sorted(keep, key=lambda k: -float(scores[k])):
        cx, cy, bw, bh = (float(v) for v in out["pred_boxes"][index, q])
        det: dict[str, Any] = {
            "class_index": int(labels[q]),
            "score": float(scores[q]),
            "box": [round((cx - bw / 2) * w, 2), round((cy - bh / 2) * h, 2), round(bw * w, 2), round(bh * h, 2)],
        }
        if "pred_masks" in out:
            m = out["pred_masks"][index, q]
            det["mask_area"] = float((m > 0.5).float().mean()) if math.isfinite(float(m.sum())) else 0.0
        res.append(det)
    return res
