"""B-10 (BT-04.06.02-03): Dice for instance segmentation and the detection confusion matrix, on hand-made cases
whose expected values are worked out in the comments (sample data only)."""

from __future__ import annotations

import pytest
import torch

from biotensor_engine.train.metrics import ImageResult, detection_report, dice_report

BG = 2  # with 2 classes the background row / missed column is index 2


def _r(pl: list[int], ps: list[float], pb: list[list[float]], gl: list[int], gb: list[list[float]],
       pm: torch.Tensor | None = None, gm: torch.Tensor | None = None) -> ImageResult:
    return ImageResult(torch.tensor(pl, dtype=torch.int64), torch.tensor(ps, dtype=torch.float32),
                       torch.tensor(pb, dtype=torch.float32).reshape(-1, 4), torch.tensor(gl, dtype=torch.int64),
                       torch.tensor(gb, dtype=torch.float32).reshape(-1, 4), pm, gm)


def _masks(*rows: tuple[int, int], size: int = 4) -> torch.Tensor:
    """One mask per (first_row, last_row) pair, full width, on a size x size picture."""
    out = torch.zeros((len(rows), size, size), dtype=torch.bool)
    for k, (a, b) in enumerate(rows):
        out[k, a:b + 1] = True
    return out


def _consistent(rep: dict, n: int) -> None:
    """Row sums are the objects of each class, the diagonal its TP, the rest of its column its FP."""
    m = rep["confusion_matrix"]
    assert len(m) == n + 1 and all(len(row) == n + 1 for row in m)
    assert m[n][n] == 0
    for c in range(n):
        pc = rep["per_class"][c]
        assert sum(m[c]) == pc["support"]
        assert m[c][c] == pc["tp"]
        assert sum(m[r][c] for r in range(n + 1)) - m[c][c] == pc["fp"]
        assert sum(m[c]) - m[c][c] == pc["fn"]


# ------------------------------------------------------------------------------------------------ Dice


def test_dice_of_a_half_covered_object() -> None:
    # truth: rows 0-1 (8 px); prediction: row 0 (4 px). Dice = 2*4 / (4 + 8) = 2/3; IoU = 4/8 = 0.5 (matched)
    r = _r([0], [0.9], [[0, 0, 4, 1]], [0], [[0, 0, 4, 2]], _masks((0, 0)), _masks((0, 1)))
    rep = detection_report([r], 2, use_masks=True)
    assert rep["per_class"][0]["dice"] == pytest.approx(2 / 3)
    assert rep["per_class"][1]["dice"] is None  # class 1: no pixels anywhere
    assert rep["dice"] == pytest.approx(2 / 3)  # mean over classes with ground truth (class 0 only)
    assert rep["mean_iou"] == pytest.approx(0.5)
    assert rep["matched_dice"] == pytest.approx(2 * 0.5 / 1.5)


def test_dice_counts_every_object_and_both_kinds_of_error() -> None:
    # Two objects of class 0 (rows 0 and 2, 4 px each). One prediction covers rows 0-2 (12 px): I = 8, Dice =
    # 16 / 20 = 0.8. A second picture: a missed object (rows 0-1, 8 px) -> I 0, area 8. Total: 16 / 28.
    a = _r([0], [0.9], [[0, 0, 4, 3]], [0, 0], [[0, 0, 4, 1], [0, 2, 4, 3]], _masks((0, 2)), _masks((0, 0), (2, 2)))
    b = _r([], [], [], [0], [[0, 0, 4, 2]], _masks(), _masks((0, 1)))
    assert dice_report([a], 2)[0] == pytest.approx(0.8)
    assert dice_report([a, b], 2)[0] == pytest.approx(16 / 28)
    # a false prediction of class 0 on an empty picture adds its pixels to the area only
    c = _r([0], [0.9], [[0, 0, 4, 1]], [], [], _masks((3, 3)), _masks())
    assert dice_report([a, c], 2)[0] == pytest.approx(16 / 24)


def test_dice_ignores_low_scores_and_handles_empty_pictures() -> None:
    low = _r([0], [0.3], [[0, 0, 4, 2]], [0], [[0, 0, 4, 2]], _masks((0, 1)), _masks((0, 1)))
    empty = _r([], [], [], [], [], _masks(), _masks())
    assert dice_report([low], 2)[0] == pytest.approx(0.0)  # below the 0.5 operating point: nothing predicted
    assert dice_report([empty], 2) == [None, None]  # nothing anywhere: no Dice, no division by zero
    rep = detection_report([empty], 2, use_masks=True)
    assert rep["dice"] is None and rep["matched_dice"] is None
    # a class with predictions but no ground truth has Dice 0 and is not in the mean
    fp_only = _r([1], [0.9], [[0, 0, 4, 1]], [0], [[0, 2, 4, 4]], _masks((0, 0)), _masks((2, 3)))
    rep = detection_report([fp_only], 2, use_masks=True)
    assert rep["per_class"][1]["dice"] == pytest.approx(0.0)
    assert rep["per_class"][0]["dice"] == pytest.approx(0.0)
    assert rep["dice"] == pytest.approx(0.0)


def test_detection_without_masks_has_no_dice() -> None:
    rep = detection_report([_r([0], [0.9], [[0, 0, 10, 10]], [0], [[0, 0, 10, 10]])], 2)
    assert rep["dice"] is None and rep["matched_dice"] is None
    assert "dice" not in rep["per_class"][0]


# ------------------------------------------------------------------------------------ confusion matrix


def test_confusion_matrix_of_each_kind_of_result() -> None:
    perfect = _r([0], [0.9], [[0, 0, 10, 10]], [0], [[0, 0, 10, 10]])
    wrong_class = _r([1], [0.9], [[0, 0, 10, 10]], [0], [[0, 0, 10, 10]])
    missed = _r([], [], [], [1], [[0, 0, 5, 5]])
    background = _r([0], [0.9], [[50, 50, 60, 60]], [], [])
    rep = detection_report([perfect, wrong_class, missed, background], 2)
    assert rep["confusion_matrix"] == [
        [1, 1, 0],  # class 0: once right, once taken for class 1
        [0, 0, 1],  # class 1: missed
        [1, 0, 0],  # a class 0 detection on background
    ]
    assert rep["iou_threshold"] == pytest.approx(0.5) and rep["score_threshold"] == pytest.approx(0.5)
    _consistent(rep, 2)


def test_duplicates_low_scores_and_weak_overlap() -> None:
    # two detections of one object: the better one matches, the other is a false detection (not counted twice)
    dup = _r([0, 0], [0.9, 0.8], [[0, 0, 10, 10], [0, 0, 10, 9]], [0], [[0, 0, 10, 10]])
    # a right box below the score operating point: the object is missed, the box is not counted
    low = _r([0], [0.3], [[0, 0, 10, 10]], [0], [[0, 0, 10, 10]])
    # IoU 0.25 < 0.5: missed object and a false detection
    weak = _r([0], [0.9], [[0, 0, 10, 10]], [0], [[5, 0, 15, 5]])
    rep = detection_report([dup, low, weak], 2)
    assert rep["confusion_matrix"] == [[1, 0, 2], [0, 0, 0], [2, 0, 0]]
    _consistent(rep, 2)


def test_same_class_first_then_the_best_overlap_across_classes() -> None:
    # object A class 0 at [0,0,10,10], object B class 1 at [20,0,30,10]
    # prediction 1: class 1 on A (IoU 1.0); prediction 2: class 1 on B (IoU 1.0, same class - matched first)
    # prediction 3: class 0, IoU with A 0.6 - a same-class match: A is class 0, so A is TP for class 0 and
    # prediction 1 (class 1 on A) is left over: no free object -> false detection of background
    gb = [[0, 0, 10, 10], [20, 0, 30, 10]]
    r = _r([1, 1, 0], [0.95, 0.9, 0.7], [[0, 0, 10, 10], [20, 0, 30, 10], [0, 0, 10, 6]], [0, 1], gb)
    rep = detection_report([r], 2)
    assert rep["confusion_matrix"] == [[1, 0, 0], [0, 1, 0], [0, 1, 0]]
    _consistent(rep, 2)
    # two wrong-class predictions for one object: the higher IoU wins, the other is background
    r2 = _r([1, 1], [0.9, 0.95], [[0, 0, 10, 10], [0, 0, 10, 7]], [0], [[0, 0, 10, 10]])
    rep2 = detection_report([r2], 2)
    assert rep2["confusion_matrix"] == [[0, 1, 0], [0, 0, 0], [0, 1, 0]]
    _consistent(rep2, 2)


def test_confusion_matrix_uses_mask_overlap_for_segmentation() -> None:
    # boxes overlap fully but masks do not overlap at all: with masks the object is missed and the prediction false
    r = _r([0], [0.9], [[0, 0, 4, 4]], [0], [[0, 0, 4, 4]], _masks((0, 1)), _masks((2, 3)))
    assert detection_report([r], 2)["confusion_matrix"] == [[1, 0, 0], [0, 0, 0], [0, 0, 0]]
    assert detection_report([r], 2, use_masks=True)["confusion_matrix"] == [[0, 0, 1], [0, 0, 0], [1, 0, 0]]
    assert BG == 2
