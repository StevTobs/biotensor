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

import copy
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

    # Conversion hints (BT-05.01.02): pred_masks holds probabilities, and the traceable graph takes one image.
    mask_is_probability = True
    export_batch_size = 1
    int8_node_scope = "/backbone/"

    def export_module(self, precision: str = "fp32") -> nn.Module:
        """Traceable one-image graph; ``fp16`` runs backbone and heads in half precision (BT-05.01.07)."""
        return ExportableDetector(self, half=precision == "fp16")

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


class _Half(nn.Module):
    """Runs a sub-module in float16 and returns float32 (inputs / outputs: tensor, list, tuple or dict)."""

    def __init__(self, inner: nn.Module) -> None:
        super().__init__()
        self.inner = inner.half()
        self.out_channels = getattr(inner, "out_channels", None)

    @staticmethod
    def _cast(v: Any, dtype: torch.dtype) -> Any:
        if isinstance(v, torch.Tensor):
            return v.to(dtype) if v.is_floating_point() else v
        if isinstance(v, dict):
            return type(v)((k, _Half._cast(x, dtype)) for k, x in v.items())
        if isinstance(v, list | tuple):
            return type(v)(_Half._cast(x, dtype) for x in v)
        return v

    def forward(self, *args: Any) -> Any:
        return self._cast(self.inner(*self._cast(args, torch.float16)), torch.float32)


class ExportableDetector(nn.Module):
    """One-image graph of a Detector for ONNX tracing (BT-05.01.02).

    ``Detector.pack`` uses Python loops and ``int()`` on the number of detections, which a tracer freezes
    into constants. This module computes the same outputs with tensor operations only, so the count stays
    dynamic in the graph. Input [1, 3, H, W]; outputs are identical to ``Detector.forward`` for one image.
    """

    def __init__(self, detector: Detector, half: bool = False) -> None:
        super().__init__()
        # a copy whenever the graph is changed below, so the caller's model is never modified
        self.net = copy.deepcopy(detector.net) if half or detector.masks else detector.net
        self.num_classes = detector.num_classes
        self.masks = detector.masks
        if self.masks:
            # torchvision pastes masks with a scripted Python loop (an ONNX Loop that OpenVINO cannot convert);
            # keep the 28x28 masks here and paste them with tensor operations in forward (paste_masks).
            self.net.transform.postprocess = _postprocess_keep_masks
        if half:
            # compute-heavy parts in FP16; anchors, box decoding, NMS, ROI sampling and mask pasting stay FP32
            n = self.net
            n.backbone = _Half(n.backbone)
            n.rpn.head = _Half(n.rpn.head)
            n.roi_heads.box_head = _Half(n.roi_heads.box_head)
            n.roi_heads.box_predictor = _Half(n.roi_heads.box_predictor)
            if getattr(n.roi_heads, "mask_head", None) is not None:
                n.roi_heads.mask_head = _Half(n.roi_heads.mask_head)
                n.roi_heads.mask_predictor = _Half(n.roi_heads.mask_predictor)

    def forward(self, x: torch.Tensor) -> dict[str, torch.Tensor]:
        h, w = x.shape[-2], x.shape[-1]
        d = self.net([x[0]])[0]
        q, c = MAX_DETECTIONS, self.num_classes
        s = d["scores"][:q].clamp(1e-6, 1 - 1e-6)
        n = s.shape[0]
        labels = (d["labels"][:q] - 1).clamp(0, c - 1)
        hit = labels.unsqueeze(1) == torch.arange(c, device=x.device).unsqueeze(0)  # [n, c]
        cls = torch.where(hit, torch.log(s).unsqueeze(1), torch.full_like(hit, NO_OBJECT_LOGIT, dtype=s.dtype))
        rows = torch.cat([cls, torch.log1p(-s).unsqueeze(1)], dim=1)
        empty_row = torch.cat([torch.full((q, c), NO_OBJECT_LOGIT, device=x.device), torch.zeros((q, 1), device=x.device)], 1)
        logits = torch.cat([rows, empty_row[n:]], dim=0)
        xyxy = d["boxes"][:q]
        cxcywh = torch.stack(
            [(xyxy[:, 0] + xyxy[:, 2]) / 2 / w, (xyxy[:, 1] + xyxy[:, 3]) / 2 / h,
             (xyxy[:, 2] - xyxy[:, 0]) / w, (xyxy[:, 3] - xyxy[:, 1]) / h], dim=1)
        boxes = torch.cat([cxcywh, torch.zeros((q, 4), device=x.device)[n:]], dim=0)
        out = {"pred_logits": logits.unsqueeze(0), "pred_boxes": boxes.unsqueeze(0)}
        if self.masks:
            mh, mw = max(1, int(h) // MASK_STRIDE), max(1, int(w) // MASK_STRIDE)
            full = paste_masks(d["masks"][:q], xyxy, int(h), int(w))
            m = F.interpolate(full.unsqueeze(1), size=(mh, mw), mode="bilinear", align_corners=False)[:, 0]
            out["pred_masks"] = torch.cat([m, torch.zeros((q, mh, mw), device=x.device)[n:]], dim=0).unsqueeze(0)
        return out


def _postprocess_keep_masks(result: list[dict[str, torch.Tensor]], image_shapes: list[tuple[int, int]],
                            original_image_sizes: list[tuple[int, int]]) -> list[dict[str, torch.Tensor]]:
    """torchvision's GeneralizedRCNNTransform.postprocess without pasting the masks (boxes are still rescaled)."""
    from torchvision.models.detection.transform import resize_boxes

    for pred, im_s, o_im_s in zip(result, image_shapes, original_image_sizes, strict=True):
        pred["boxes"] = resize_boxes(pred["boxes"], im_s, o_im_s)
    return result


def paste_masks(masks: torch.Tensor, boxes: torch.Tensor, h: int, w: int) -> torch.Tensor:
    """Loop-free equivalent of torchvision.models.detection.roi_heads.paste_masks_in_image (padding 1).

    torchvision pads each M x M mask by one pixel, widens its box by (M+2)/M, truncates the box to whole pixels,
    resizes the mask to the box (bilinear, align_corners=False) and copies it into an empty picture. Bilinear
    resizing to a w-pixel box samples padded-mask coordinate (j+0.5)*(M+2)/w-0.5 for pixel j, clamped to the edge;
    grid_sample with border padding computes exactly that from u = (2j+1)/w-1. Outside the box the picture is 0.
    masks [n, 1, M, M] (probabilities), boxes [n, 4] xyxy in pixels; returns [n, h, w].
    """
    m = masks.shape[-1]
    padded = F.pad(masks, (1, 1, 1, 1))
    scale = (m + 2) / m
    w_half = (boxes[:, 2] - boxes[:, 0]) * 0.5 * scale
    h_half = (boxes[:, 3] - boxes[:, 1]) * 0.5 * scale
    x_c = (boxes[:, 2] + boxes[:, 0]) * 0.5
    y_c = (boxes[:, 3] + boxes[:, 1]) * 0.5
    x0, x1 = (x_c - w_half).to(torch.int64), (x_c + w_half).to(torch.int64)  # truncation, as torchvision
    y0, y1 = (y_c - h_half).to(torch.int64), (y_c + h_half).to(torch.int64)
    bw = (x1 - x0 + 1).clamp(min=1).to(masks.dtype)
    bh = (y1 - y0 + 1).clamp(min=1).to(masks.dtype)
    px = torch.arange(w, device=masks.device, dtype=torch.int64)
    py = torch.arange(h, device=masks.device, dtype=torch.int64)
    u = (2 * (px.unsqueeze(0) - x0.unsqueeze(1)).to(masks.dtype) + 1) / bw.unsqueeze(1) - 1  # [n, w]
    v = (2 * (py.unsqueeze(0) - y0.unsqueeze(1)).to(masks.dtype) + 1) / bh.unsqueeze(1) - 1  # [n, h]
    n = masks.shape[0]
    grid = torch.stack([u.unsqueeze(1).expand(n, h, w), v.unsqueeze(2).expand(n, h, w)], dim=-1)
    pasted = F.grid_sample(padded, grid, mode="bilinear", padding_mode="border", align_corners=False)[:, 0]
    inside_x = (px.unsqueeze(0) >= x0.unsqueeze(1)) & (px.unsqueeze(0) <= x1.unsqueeze(1))  # [n, w]
    inside_y = (py.unsqueeze(0) >= y0.unsqueeze(1)) & (py.unsqueeze(0) <= y1.unsqueeze(1))  # [n, h]
    inside = inside_y.unsqueeze(2) & inside_x.unsqueeze(1)
    return torch.where(inside, pasted, torch.zeros_like(pasted))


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
