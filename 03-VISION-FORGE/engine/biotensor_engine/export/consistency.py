"""Reference postprocessing and output comparison between the original and the exported model.

Postprocessing mirrors the manifest decoders (softmax / detr-boxes / detr-boxes-masks).
It exists only to compare two models with the same rules; the Runtime decoders are
BT-05 work and must follow the same definitions.
"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import asdict, dataclass
from typing import Any

import torch

Outputs = Mapping[str, torch.Tensor]


@dataclass(frozen=True)
class Tolerance:
    """Limits for differences between two runs of the same weights.

    The exported weights are bit-identical to the original (checked separately), so any
    difference can only come from kernel non-determinism (thread count, reduction order,
    device). For float32 that is a few ULPs per operation; eps(float32) ~ 1.2e-7.
    - rtol 1e-5 / atol 1e-6 on raw outputs and probabilities: ~100x eps, still far below any
      value that would change a decision.
    - box_atol 1e-5 on normalized boxes: 0.0064 px on a 640 px image.
    - min_mask_iou 0.999: allows a pixel whose probability sits exactly on 0.5 to flip.
    Class, count and shape comparisons are exact.
    """

    rtol: float = 1e-5
    atol: float = 1e-6
    box_atol: float = 1e-5
    min_mask_iou: float = 0.999
    mask_threshold: float = 0.5

    def as_dict(self) -> dict[str, float]:
        return asdict(self)


def postprocess(task: str, outputs: Outputs, score_threshold: float, mask_threshold: float = 0.5) -> dict[str, Any]:
    if task == "classification":
        probs = torch.softmax(outputs["logits"].float(), dim=-1)
        conf, cls = probs.max(dim=-1)
        return {"probabilities": probs, "classes": cls, "confidence": conf}

    # DETR-style: the last logit is "no object".
    probs = torch.softmax(outputs["pred_logits"].float(), dim=-1)[..., :-1]
    scores, labels = probs.max(dim=-1)
    images = []
    for i in range(scores.shape[0]):
        keep = scores[i] >= score_threshold
        det: dict[str, torch.Tensor] = {
            "labels": labels[i][keep],
            "scores": scores[i][keep],
            "boxes": outputs["pred_boxes"][i][keep].float(),
        }
        if task == "instance-segmentation":
            mask_prob = torch.sigmoid(outputs["pred_masks"][i][keep].float())
            det["mask_prob"] = mask_prob
            det["masks"] = mask_prob > mask_threshold
        images.append(det)
    return {"images": images}


def _check(name: str, passed: bool, **metrics: Any) -> dict[str, Any]:
    return {"name": name, "passed": bool(passed), **metrics}


def _max_abs(a: torch.Tensor, b: torch.Tensor) -> float:
    if a.numel() == 0:
        return 0.0
    return float((a.double() - b.double()).abs().max())


def _mask_iou(a: torch.Tensor, b: torch.Tensor) -> float:
    union = (a | b).sum().item()
    if union == 0:
        return 1.0
    return float((a & b).sum().item() / union)


def compare_outputs(
    task: str, reference: Outputs, candidate: Outputs, tol: Tolerance, score_threshold: float, *, prefix: str = ""
) -> list[dict[str, Any]]:
    checks: list[dict[str, Any]] = []
    keys_ok = set(reference) == set(candidate)
    checks.append(_check(f"{prefix}output_keys_match", keys_ok, keys=sorted(reference)))
    if not keys_ok:
        return checks

    shapes = {k: list(reference[k].shape) for k in sorted(reference)}
    shapes_ok = all(reference[k].shape == candidate[k].shape for k in reference)
    checks.append(_check(f"{prefix}output_shapes_match", shapes_ok, shapes=shapes))
    if not shapes_ok:
        return checks

    for key in sorted(reference):
        a, b = reference[key].float(), candidate[key].float()
        checks.append(
            _check(
                f"{prefix}raw_close[{key}]",
                torch.allclose(a, b, rtol=tol.rtol, atol=tol.atol),
                max_abs_diff=_max_abs(a, b),
            )
        )

    ref = postprocess(task, reference, score_threshold, tol.mask_threshold)
    cand = postprocess(task, candidate, score_threshold, tol.mask_threshold)

    if task == "classification":
        checks.append(
            _check(
                f"{prefix}predicted_class_match",
                torch.equal(ref["classes"], cand["classes"]),
                classes=ref["classes"].tolist(),
            )
        )
        checks.append(
            _check(
                f"{prefix}confidence_close",
                torch.allclose(ref["confidence"], cand["confidence"], rtol=tol.rtol, atol=tol.atol),
                max_abs_diff=_max_abs(ref["confidence"], cand["confidence"]),
                confidence=[round(v, 6) for v in ref["confidence"].tolist()],
            )
        )
        checks.append(
            _check(
                f"{prefix}probabilities_close",
                torch.allclose(ref["probabilities"], cand["probabilities"], rtol=tol.rtol, atol=tol.atol),
                max_abs_diff=_max_abs(ref["probabilities"], cand["probabilities"]),
            )
        )
        return checks

    for i, (r, c) in enumerate(zip(ref["images"], cand["images"], strict=True)):
        n_ref, n_cand = int(r["labels"].numel()), int(c["labels"].numel())
        checks.append(_check(f"{prefix}image{i}.detection_count_match", n_ref == n_cand, reference=n_ref, candidate=n_cand))
        if n_ref != n_cand:
            continue
        checks.append(
            _check(f"{prefix}image{i}.classes_match", torch.equal(r["labels"], c["labels"]), classes=r["labels"].tolist())
        )
        checks.append(
            _check(
                f"{prefix}image{i}.boxes_close",
                torch.allclose(r["boxes"], c["boxes"], rtol=0.0, atol=tol.box_atol),
                max_abs_diff=_max_abs(r["boxes"], c["boxes"]),
            )
        )
        checks.append(
            _check(
                f"{prefix}image{i}.scores_close",
                torch.allclose(r["scores"], c["scores"], rtol=tol.rtol, atol=tol.atol),
                max_abs_diff=_max_abs(r["scores"], c["scores"]),
            )
        )
        if task == "instance-segmentation":
            shape_ok = r["masks"].shape == c["masks"].shape
            checks.append(_check(f"{prefix}image{i}.mask_shape_match", shape_ok, shape=list(r["masks"].shape)))
            if not shape_ok:
                continue
            ious = [_mask_iou(a, b) for a, b in zip(r["masks"], c["masks"], strict=True)]
            min_iou = min(ious) if ious else 1.0
            checks.append(_check(f"{prefix}image{i}.mask_iou", min_iou >= tol.min_mask_iou, min_iou=min_iou))
            checks.append(
                _check(
                    f"{prefix}image{i}.mask_prob_close",
                    torch.allclose(r["mask_prob"], c["mask_prob"], rtol=tol.rtol, atol=tol.atol),
                    max_abs_diff=_max_abs(r["mask_prob"], c["mask_prob"]),
                )
            )
    return checks
