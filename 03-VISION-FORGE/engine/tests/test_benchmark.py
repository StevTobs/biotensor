"""BT-04.02.13 benchmark command: runs on CPU with random tensors and reports rates."""
from __future__ import annotations

import pytest

from biotensor_engine.benchmark import run_benchmark
from biotensor_engine.errors import EngineError


def test_cpu_benchmark_reports_rates() -> None:
    events: list[dict] = []
    r = run_benchmark("cpu", "mobilenet_v3_large", 64, 2, 0.5, events.append)
    assert r["device"] == "cpu" and r["batch_ok"] == 2 and r["synthetic"] is True
    assert r["train_images_per_second"] > 0 and r["inference_fps"] > 0
    assert set(r["inference_fps_by_size"]) >= {"64", "224"}
    assert [e["phase"] for e in events] == ["train", "inference", "done"]


@pytest.mark.parametrize(("arch", "size", "batch", "secs"), [
    ("nope", 224, 8, 1.0), ("resnet18", 10, 8, 1.0), ("resnet18", 224, 0, 1.0), ("resnet18", 224, 8, 99.0),
])
def test_bad_settings_are_rejected(arch: str, size: int, batch: int, secs: float) -> None:
    with pytest.raises(EngineError):
        run_benchmark("cpu", arch, size, batch, secs, lambda _e: None)
