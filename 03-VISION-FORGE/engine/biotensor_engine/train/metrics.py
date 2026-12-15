"""Detection / instance segmentation metrics (BT-04.05.29-32, BT-04.06.02-08).

Pure functions on plain tensors so they are easy to test. Matching is greedy by score within each class
(COCO / VOC style); AP is the all-point interpolated area under the precision-recall curve. mAP@0.5 and
mAP@0.5:0.95 average over classes that have ground truth. Boxes are xyxy pixels; masks are boolean [H, W].
"""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass, field
from typing import Any

import torch

IOU_THRESHOLDS = [0.5 + 0.05 * i for i in range(10)]
SCORE_THRESHOLD = 0.5  # operating point for precision / recall / F1 and error lists
CURVE_POINTS = 101


@dataclass
class ImageResult:
    """Predictions and ground truth of one image."""

    pred_labels: torch.Tensor  # [P] int64, 0-based class index
    pred_scores: torch.Tensor  # [P]
    pred_boxes: torch.Tensor  # [P, 4]
    gt_labels: torch.Tensor  # [G]
    gt_boxes: torch.Tensor  # [G, 4]
    pred_masks: torch.Tensor | None = None  # [P, H, W] bool
    gt_masks: torch.Tensor | None = None  # [G, H, W] bool
    extra: dict[str, Any] = field(default_factory=dict)


def box_iou(a: torch.Tensor, b: torch.Tensor) -> torch.Tensor:
    if a.numel() == 0 or b.numel() == 0:
        return torch.zeros((a.shape[0], b.shape[0]))
    from torchvision.ops import box_iou as tv_box_iou

    return tv_box_iou(a.float(), b.float())


def mask_iou(a: torch.Tensor, b: torch.Tensor) -> torch.Tensor:
    if a.numel() == 0 or b.numel() == 0:
        return torch.zeros((a.shape[0], b.shape[0]))
    fa = a.flatten(1).float()
    fb = b.flatten(1).float()
    inter = fa @ fb.T
    union = fa.sum(1)[:, None] + fb.sum(1)[None, :] - inter
    return inter / union.clamp(min=1)


def average_precision(tp: Sequence[bool], n_gt: int) -> float:
    """All-point interpolated AP of detections already sorted by score (best first)."""
    if n_gt == 0:
        return 0.0
    precisions, recalls = [], []
    hits = 0
    for i, t in enumerate(tp, 1):
        hits += int(t)
        precisions.append(hits / i)
        recalls.append(hits / n_gt)
    ap, prev_r = 0.0, 0.0
    for i in range(len(precisions)):
        p = max(precisions[i:])
        ap += (recalls[i] - prev_r) * p
        prev_r = recalls[i]
    return ap


def _ious(r: ImageResult, use_masks: bool) -> torch.Tensor:
    if use_masks and r.pred_masks is not None and r.gt_masks is not None:
        return mask_iou(r.pred_masks, r.gt_masks)
    return box_iou(r.pred_boxes, r.gt_boxes)


def _match(r: ImageResult, iou: torch.Tensor, cls: int, thr: float) -> tuple[list[tuple[float, bool]], list[float]]:
    """Greedy matching of one class in one image: (score, is_tp) per prediction and IoU of every TP."""
    p_idx = [i for i in (r.pred_labels == cls).nonzero().flatten().tolist()]
    g_idx = set((r.gt_labels == cls).nonzero().flatten().tolist())
    p_idx.sort(key=lambda i: -float(r.pred_scores[i]))
    used: set[int] = set()
    out, tp_iou = [], []
    for i in p_idx:
        best, best_j = thr, -1
        for j in g_idx - used:
            v = float(iou[i, j])
            if v >= best:
                best, best_j = v, j
        if best_j >= 0:
            used.add(best_j)
            tp_iou.append(best)
        out.append((float(r.pred_scores[i]), best_j >= 0))
    return out, tp_iou


def detection_report(results: Sequence[ImageResult], num_classes: int, use_masks: bool = False) -> dict[str, Any]:
    ious = [_ious(r, use_masks) for r in results]
    support = [sum(int((r.gt_labels == c).sum()) for r in results) for c in range(num_classes)]
    per_class: list[dict[str, Any]] = []
    all_hits: list[tuple[float, bool]] = []
    matched_iou: list[float] = []
    ap_grid = [[0.0] * len(IOU_THRESHOLDS) for _ in range(num_classes)]
    for c in range(num_classes):
        for t, thr in enumerate(IOU_THRESHOLDS):
            hits: list[tuple[float, bool]] = []
            for r, iou in zip(results, ious, strict=True):
                h, tp_iou = _match(r, iou, c, thr)
                hits += h
                if t == 0:
                    matched_iou += [v for (s, _), v in zip([x for x in h if x[1]], tp_iou, strict=True)
                                    if s >= SCORE_THRESHOLD]
            hits.sort(key=lambda x: -x[0])
            ap_grid[c][t] = average_precision([h[1] for h in hits], support[c])
            if t == 0:
                all_hits += hits
                tp = sum(1 for s, ok in hits if ok and s >= SCORE_THRESHOLD)
                fp = sum(1 for s, ok in hits if not ok and s >= SCORE_THRESHOLD)
                fn = support[c] - tp
                precision = tp / (tp + fp) if tp + fp else 0.0
                recall = tp / support[c] if support[c] else 0.0
                f1 = 2 * precision * recall / (precision + recall) if precision + recall else 0.0
                per_class.append({"ap50": ap_grid[c][0], "precision": precision, "recall": recall, "f1": f1,
                                  "support": support[c], "tp": tp, "fp": fp, "fn": fn})
        per_class[c]["ap"] = sum(ap_grid[c]) / len(IOU_THRESHOLDS)
    present = [c for c in range(num_classes) if support[c]]
    tp = sum(per_class[c]["tp"] for c in range(num_classes))
    fp = sum(per_class[c]["fp"] for c in range(num_classes))
    gts = sum(support)
    precision = tp / (tp + fp) if tp + fp else 0.0
    recall = tp / gts if gts else 0.0
    return {
        "images": len(results),
        "objects": gts,
        "map50": sum(ap_grid[c][0] for c in present) / len(present) if present else 0.0,
        "map": sum(per_class[c]["ap"] for c in present) / len(present) if present else 0.0,
        "precision": precision,
        "recall": recall,
        "f1": 2 * precision * recall / (precision + recall) if precision + recall else 0.0,
        "mean_iou": sum(matched_iou) / len(matched_iou) if matched_iou else 0.0,
        "iou_kind": "mask" if use_masks else "box",
        "score_threshold": SCORE_THRESHOLD,
        "per_class": per_class,
        "curves": curves(all_hits, gts),
        "errors": image_errors(results, ious, num_classes),
    }


def curves(hits: list[tuple[float, bool]], n_gt: int) -> dict[str, list[list[float]]]:
    """Precision-recall and F1-confidence curves over all classes at IoU 0.5 (at most 101 points each)."""
    hits = sorted(hits, key=lambda x: -x[0])
    pr: list[list[float]] = []
    f1c: list[list[float]] = []
    tp = 0
    for i, (score, ok) in enumerate(hits, 1):
        tp += int(ok)
        p = tp / i
        r = tp / n_gt if n_gt else 0.0
        pr.append([round(r, 4), round(p, 4)])
        f1c.append([round(score, 4), round(2 * p * r / (p + r), 4) if p + r else 0.0])

    def thin(points: list[list[float]]) -> list[list[float]]:
        if len(points) <= CURVE_POINTS:
            return points
        step = (len(points) - 1) / (CURVE_POINTS - 1)
        return [points[round(i * step)] for i in range(CURVE_POINTS)]

    return {"pr": thin(pr), "f1_confidence": thin(f1c)}


def image_errors(results: Sequence[ImageResult], ious: Sequence[torch.Tensor], num_classes: int,
                 limit: int = 50) -> list[dict[str, int]]:
    """Images with the most false positives / false negatives at IoU 0.5 and score >= 0.5 (worst first)."""
    out = []
    for index, (r, iou) in enumerate(zip(results, ious, strict=True)):
        fp = fn = 0
        for c in range(num_classes):
            hits, _ = _match(r, iou, c, IOU_THRESHOLDS[0])
            kept = [ok for s, ok in hits if s >= SCORE_THRESHOLD]
            fp += sum(1 for ok in kept if not ok)
            fn += int((r.gt_labels == c).sum()) - sum(1 for ok in kept if ok)
        if fp or fn:
            out.append({"index": index, "fp": fp, "fn": fn})
    out.sort(key=lambda e: -(e["fp"] + e["fn"]))
    return out[:limit]
