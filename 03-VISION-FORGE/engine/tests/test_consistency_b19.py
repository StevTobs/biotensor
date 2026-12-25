"""B-19: the FP32 conversion check allows box differences that grow with the box size, nothing more.

Synthetic DETR-style outputs (sample tensors); values from the B-19 diagnosis of a trained Faster R-CNN.
"""
from __future__ import annotations

import torch

from biotensor_engine.export.consistency import ConversionTolerance, box_limit, compare_converted


def outputs(boxes: list[list[float]], scores: list[float]) -> dict[str, torch.Tensor]:
    """One picture, one class: logits whose softmax gives `scores` for class 0 (the last column is no-object)."""
    p = torch.tensor(scores, dtype=torch.float64)
    logits = torch.stack([torch.log(p), torch.log(1 - p)], dim=-1).float()
    return {"pred_logits": logits[None], "pred_boxes": torch.tensor([boxes], dtype=torch.float32)}


def check(ref: dict[str, torch.Tensor], cand: dict[str, torch.Tensor]) -> dict:
    checks = compare_converted("detection", ref, cand, ConversionTolerance(), 0.25, mask_is_probability=False)
    return next(c for c in checks if c["name"] == "image0.detections_match")


WIDE = [0.501425, 0.937471, 0.955802, 0.122825]  # the box that failed (B-19)
SMALL = [0.30, 0.40, 0.05, 0.04]


def test_the_wide_box_seen_in_b19_passes() -> None:
    cand = [WIDE[0], WIDE[1], WIDE[2] + 1.03e-5, WIDE[3]]
    assert check(outputs([WIDE], [0.2723921]), outputs([cand], [0.2723920]))["passed"]


def test_small_boxes_keep_the_tight_limit() -> None:
    assert abs(box_limit(torch.tensor(SMALL), ConversionTolerance()) - 1.1e-5) < 1e-9
    cand = [SMALL[0] + 1.5e-5, *SMALL[1:]]  # 0.0096 px on 640 px, but 1.4x the limit for this box
    assert not check(outputs([SMALL], [0.6]), outputs([cand], [0.6]))["passed"]


def test_a_real_difference_on_a_wide_box_still_fails() -> None:
    for delta in (3e-5, 1e-3):  # beyond 1e-5 + 2e-5 * 0.956
        cand = [WIDE[0] + delta, *WIDE[1:]]
        assert not check(outputs([WIDE], [0.5]), outputs([cand], [0.5]))["passed"], delta


def test_scores_and_count_are_still_checked_on_wide_boxes() -> None:
    assert not check(outputs([WIDE], [0.5]), outputs([WIDE], [0.5003]))["passed"]  # score beyond 1e-4
    assert not check(outputs([WIDE, SMALL], [0.5, 0.6]), outputs([WIDE, SMALL], [0.5, 0.1]))["passed"]  # one lost


def test_lower_precisions_keep_their_own_limits() -> None:
    from biotensor_engine.export.convert import tolerance_for

    assert tolerance_for("fp32") == ConversionTolerance()
    assert tolerance_for("fp16").box_atol == 1e-2 and tolerance_for("int8").box_atol == 0.05
