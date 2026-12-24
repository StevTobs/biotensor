"""Detection / instance segmentation metrics (BT-04.05.29-32, BT-04.06.02-08).

Pure functions on plain tensors so they are easy to test. Matching is greedy by score within each class
(COCO / VOC style); AP is the all-point interpolated area under the precision-recall curve. mAP@0.5 and
mAP@0.5:0.95 average over classes that have ground truth. Boxes are xyxy pixels; masks are boolean [H, W].

B-10 (BT-04.06.02-03):
- Dice (instance segmentation): pixel Dice per class over the whole Test set, 2|P∩G| / (|P| + |G|), where P is
  the union of the predicted masks of the class with score >= SCORE_THRESHOLD and G the union of its ground
  truth masks, both summed over the images. An image with neither adds nothing; a class with neither anywhere has
  no Dice (None) and is left out of the mean, which averages the classes that have ground truth (like mAP).
  `matched_dice` is the mean Dice of the objects counted in `mean_iou` (same matching, Dice = 2 IoU / (1 + IoU)).
- Confusion matrix (detection / instance segmentation): predictions with score >= SCORE_THRESHOLD are matched to
  ground truth at IoU >= 0.5 (mask IoU when masks are evaluated) in three steps per image: (1) same class, greedy
  by score - exactly the matches counted as TP per class; (2) the rest across classes, greedy by IoU (highest
  first), each prediction and object used once - a wrong Class; (3) objects left are missed, predictions left
  are false detections of background. Rows are the true class plus a last "background" row; columns the
  predicted class plus a last "missed" column. Row sums give each class's objects, diagonal its TP.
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


def _match_pairs(r: ImageResult, iou: torch.Tensor, cls: int, thr: float) -> list[tuple[int, int, float]]:
    """Greedy matching of one class in one image: (prediction, object or -1, IoU) per prediction, best score
    first."""
    p_idx = [i for i in (r.pred_labels == cls).nonzero().flatten().tolist()]
    g_idx = set((r.gt_labels == cls).nonzero().flatten().tolist())
    p_idx.sort(key=lambda i: -float(r.pred_scores[i]))
    used: set[int] = set()
    out: list[tuple[int, int, float]] = []
    for i in p_idx:
        best, best_j = thr, -1
        for j in sorted(g_idx - used):
            v = float(iou[i, j])
            if v >= best:
                best, best_j = v, j
        if best_j >= 0:
            used.add(best_j)
        out.append((i, best_j, best if best_j >= 0 else 0.0))
    return out


def _match(r: ImageResult, iou: torch.Tensor, cls: int, thr: float) -> tuple[list[tuple[float, bool]], list[float]]:
    """Greedy matching of one class in one image: (score, is_tp) per prediction and IoU of every TP."""
    pairs = _match_pairs(r, iou, cls, thr)
    return [(float(r.pred_scores[i]), j >= 0) for i, j, _ in pairs], [v for _, j, v in pairs if j >= 0]


def confusion_matrix(results: Sequence[ImageResult], ious: Sequence[torch.Tensor], num_classes: int,
                     thr: float = IOU_THRESHOLDS[0]) -> list[list[int]]:
    """(num_classes + 1) square matrix: rows true class + background, columns predicted class + missed."""
    bg = num_classes
    m = [[0] * (num_classes + 1) for _ in range(num_classes + 1)]
    for r, iou in zip(results, ious, strict=True):
        kept = {i for i in range(len(r.pred_scores)) if float(r.pred_scores[i]) >= SCORE_THRESHOLD}
        used_p: set[int] = set()
        used_g: set[int] = set()
        for c in range(num_classes):  # 1. same class, as the per-class TP
            for i, j, _ in _match_pairs(r, iou, c, thr):
                if j >= 0 and i in kept:
                    m[c][c] += 1
                    used_p.add(i)
                    used_g.add(j)
        free_g = [j for j in range(len(r.gt_labels)) if j not in used_g]
        cross = sorted(((float(iou[i, j]), i, j) for i in kept - used_p for j in free_g
                        if float(iou[i, j]) >= thr), key=lambda t: (-t[0], t[1], t[2]))
        for _, i, j in cross:  # 2. a wrong Class
            if i in used_p or j in used_g:
                continue
            m[int(r.gt_labels[j])][int(r.pred_labels[i])] += 1
            used_p.add(i)
            used_g.add(j)
        for j in range(len(r.gt_labels)):  # 3. missed objects, false detections
            if j not in used_g:
                m[int(r.gt_labels[j])][bg] += 1
        for i in kept - used_p:
            m[bg][int(r.pred_labels[i])] += 1
    return m


def dice_report(results: Sequence[ImageResult], num_classes: int) -> list[float | None]:
    """Pixel Dice per class over all images (None where a class has neither predicted nor true pixels)."""
    inter = [0] * num_classes
    area = [0] * num_classes
    for r in results:
        if r.gt_masks is None:
            continue
        size = tuple(r.gt_masks.shape[1:])
        keep = r.pred_scores >= SCORE_THRESHOLD
        for c in range(num_classes):
            g = r.gt_masks[r.gt_labels == c]
            gu = g.any(0) if len(g) else torch.zeros(size, dtype=torch.bool)
            p = r.pred_masks[keep & (r.pred_labels == c)] if r.pred_masks is not None else None
            pu = p.any(0) if p is not None and len(p) else torch.zeros(size, dtype=torch.bool)
            inter[c] += int((pu & gu).sum())
            area[c] += int(pu.sum()) + int(gu.sum())
    return [2 * inter[c] / area[c] if area[c] else None for c in range(num_classes)]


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
    dice: float | None = None
    matched_dice: float | None = None
    if use_masks:
        per_dice = dice_report(results, num_classes)
        for c in range(num_classes):
            per_class[c]["dice"] = per_dice[c]
        scored = [d for c in present if (d := per_dice[c]) is not None]
        dice = sum(scored) / len(scored) if scored else None
        matched_dice = sum(2 * v / (1 + v) for v in matched_iou) / len(matched_iou) if matched_iou else None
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
        "dice": dice,
        "matched_dice": matched_dice,
        "confusion_matrix": confusion_matrix(results, ious, num_classes),
        "iou_threshold": IOU_THRESHOLDS[0],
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
