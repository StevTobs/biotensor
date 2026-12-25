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


# ---------------------------------------------------------------------------------------------- conversions
# BT-05.01.02 onwards: a converted model (ONNX, OpenVINO, ...) runs different kernels than PyTorch, so raw
# tensors are not bit-comparable and detectors may return the same detections in a different order.
# Converted models are therefore compared on decisions: class, score, box and mask of each detection,
# matched one to one, with tolerances measured per precision (see NATIVE_MODEL_TEST_REPORT / CONVERSION docs).


@dataclass(frozen=True)
class ConversionTolerance:
    """Allowed difference between the native model and a converted one, on decisions.

    FP32 defaults come from measurements on trained BT-04 models (ONNX Runtime CPU vs PyTorch CPU):
    max score difference 6.4e-6, max normalised box difference 2.4e-6, classification probabilities 0.
    prob_atol 1e-4 and box_atol 1e-5 leave ~15x / ~4x headroom and are still far below anything that
    changes a decision (1e-5 of a 640 px image = 0.0064 px). Lower precisions get their own values.

    B-19: a box's centre and size are decoded as anchor + delta * size and anchor_size * exp(delta), so float
    rounding grows with the box. A Faster R-CNN box spanning 96 % of a 96 px picture differed by 1.03e-5 (same
    query, score 6e-8 apart) and failed the fixed limit. The limit for a box is therefore
    box_atol + box_rtol * max(w, h) of the native box: 2.9e-5 for that box (0.003 px), ~1e-5 for small boxes.
    """

    prob_atol: float = 1e-4
    box_atol: float = 1e-5
    box_rtol: float = 2e-5  # B-19: share of the native box's larger side added to box_atol
    min_mask_iou: float = 0.99
    mask_threshold: float = 0.5
    min_class_agreement: float = 1.0  # classification: share of inputs whose top-1 class must stay the same

    def as_dict(self) -> dict[str, float]:
        return asdict(self)


def decode(task: str, outputs: Outputs, score_threshold: float, mask_is_probability: bool) -> dict[str, Any]:
    """Runtime-style decoding: softmax / detr-boxes / detr-boxes-masks (no sorting assumptions)."""
    if task == "classification":
        probs = torch.softmax(outputs["logits"].float(), dim=-1)
        conf, cls = probs.max(dim=-1)
        return {"probabilities": probs, "classes": cls, "confidence": conf}
    probs = torch.softmax(outputs["pred_logits"].float(), dim=-1)[..., :-1]
    scores, labels = probs.max(dim=-1)
    images = []
    for i in range(scores.shape[0]):
        det: dict[str, torch.Tensor] = {"labels": labels[i], "scores": scores[i], "boxes": outputs["pred_boxes"][i].float()}
        if task == "instance-segmentation":
            m = outputs["pred_masks"][i].float()
            det["mask_prob"] = m if mask_is_probability else torch.sigmoid(m)
        images.append(det)
    return {"images": images, "score_threshold": score_threshold}


def box_limit(box: torch.Tensor, tol: ConversionTolerance) -> float:
    """Allowed difference for one normalised cx, cy, w, h box: grows with the box size (B-19)."""
    return tol.box_atol + tol.box_rtol * float(box[2:].abs().max())


def _match_image(
    r: Mapping[str, torch.Tensor], c: Mapping[str, torch.Tensor], tol: ConversionTolerance, thr: float, masks: bool
) -> dict[str, Any]:
    def kept(d: Mapping[str, torch.Tensor]) -> list[int]:
        # detections whose score sits within prob_atol of the threshold may legitimately fall on either side
        s = d["scores"]
        return [int(k) for k in ((s >= thr) & ((s - thr).abs() > tol.prob_atol)).nonzero().flatten()]

    def ambiguous(d: Mapping[str, torch.Tensor], idx: list[int], k: int) -> bool:
        # another detection of the same class with (almost) the same score: NMS order between them is undefined
        return any(
            j != k and int(d["labels"][j]) == int(d["labels"][k]) and abs(float(d["scores"][j] - d["scores"][k])) <= tol.prob_atol
            for j in idx
        )

    ri, ci = kept(r), kept(c)
    used: set[int] = set()
    pairs: list[tuple[int, int]] = []
    unmatched_ref: list[int] = []
    for k in sorted(ri, key=lambda k: -float(r["scores"][k])):
        best: tuple[float, int] | None = None
        for j in ci:
            if j in used or int(c["labels"][j]) != int(r["labels"][k]):
                continue
            if abs(float(r["scores"][k] - c["scores"][j])) > tol.prob_atol:
                continue
            d = float((r["boxes"][k] - c["boxes"][j]).abs().max())
            if d <= box_limit(r["boxes"][k], tol) and (best is None or d < best[0]):
                best = (d, j)
        if best is None:
            unmatched_ref.append(k)
        else:
            used.add(best[1])
            pairs.append((k, best[1]))
    unmatched_cand = [j for j in ci if j not in used]
    hard = [k for k in unmatched_ref if not ambiguous(r, ri, k)] + [j for j in unmatched_cand if not ambiguous(c, ci, j)]
    result: dict[str, Any] = {
        "reference": len(ri),
        "candidate": len(ci),
        "matched": len(pairs),
        "ambiguous_ties": len(unmatched_ref) + len(unmatched_cand) - len(hard),
        "unmatched": len(hard),
        "max_score_diff": max((abs(float(r["scores"][a] - c["scores"][b])) for a, b in pairs), default=0.0),
        "max_box_diff": max((float((r["boxes"][a] - c["boxes"][b]).abs().max()) for a, b in pairs), default=0.0),
    }
    if masks:
        ious = []
        for a, b in pairs:
            ma, mb = r["mask_prob"][a] > tol.mask_threshold, c["mask_prob"][b] > tol.mask_threshold
            ious.append(_mask_iou(ma, mb) if ma.shape == mb.shape else 0.0)
        result["min_mask_iou"] = min(ious, default=1.0)
    return result


def compare_converted(
    task: str,
    reference: Outputs,
    candidate: Outputs,
    tol: ConversionTolerance,
    score_threshold: float,
    *,
    mask_is_probability: bool,
    prefix: str = "",
) -> list[dict[str, Any]]:
    """Decision-level comparison of a converted model against the native model (one check per image / batch)."""
    checks: list[dict[str, Any]] = []
    keys_ok = set(reference) == set(candidate)
    checks.append(_check(f"{prefix}output_keys_match", keys_ok, keys=sorted(reference)))
    if not keys_ok:
        return checks
    shapes_ok = all(tuple(reference[k].shape) == tuple(candidate[k].shape) for k in reference)
    checks.append(
        _check(f"{prefix}output_shapes_match", shapes_ok, shapes={k: list(reference[k].shape) for k in sorted(reference)})
    )
    if not shapes_ok:
        return checks
    finite = all(bool(torch.isfinite(candidate[k].float()).all()) for k in candidate)
    checks.append(_check(f"{prefix}outputs_finite", finite))
    if not finite:
        return checks
    ref = decode(task, reference, score_threshold, mask_is_probability)
    cand = decode(task, candidate, score_threshold, mask_is_probability)
    if task == "classification":
        agree = float((ref["classes"] == cand["classes"]).float().mean())
        checks.append(
            _check(
                f"{prefix}predicted_class_agreement",
                agree >= tol.min_class_agreement,
                agreement=agree,
                minimum=tol.min_class_agreement,
            )
        )
        checks.append(
            _check(
                f"{prefix}probabilities_close",
                _max_abs(ref["probabilities"], cand["probabilities"]) <= tol.prob_atol,
                max_abs_diff=_max_abs(ref["probabilities"], cand["probabilities"]),
                limit=tol.prob_atol,
            )
        )
        return checks
    for i, (r, c) in enumerate(zip(ref["images"], cand["images"], strict=True)):
        m = _match_image(r, c, tol, score_threshold, task == "instance-segmentation")
        ok = m["unmatched"] == 0
        checks.append(_check(f"{prefix}image{i}.detections_match", ok, **{k: v for k, v in m.items() if k != "min_mask_iou"}))
        if "min_mask_iou" in m:
            checks.append(
                _check(
                    f"{prefix}image{i}.mask_iou",
                    m["min_mask_iou"] >= tol.min_mask_iou,
                    min_iou=m["min_mask_iou"],
                    minimum=tol.min_mask_iou,
                )
            )
    return checks
