"""BT-06.02 failure scenarios for the AI engine: GPU memory full during training. SAMPLE images only.

A real out-of-memory needs a GPU, so the error is injected: the first calls of the epoch function raise
torch.cuda.OutOfMemoryError exactly as CUDA does. Training must halve the batch, report it, and finish; if
memory never suffices it must stop with BT-ENG-3006 instead of crashing.
"""
from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest
import torch
from test_detection import _project

from biotensor_engine.errors import EngineError, TrainErrorCode
from biotensor_engine.train import detection


def _inject_oom(monkeypatch: pytest.MonkeyPatch, times: int | None) -> list[int]:
    real = detection._epoch
    batches: list[int] = []

    def flaky(model, loader, *args, **kwargs):
        batches.append(loader.batch_size)
        if times is None or len(batches) <= times:
            raise torch.cuda.OutOfMemoryError("CUDA out of memory (simulated)")
        return real(model, loader, *args, **kwargs)

    monkeypatch.setattr(detection, "_epoch", flaky)
    return batches


def test_gpu_out_of_memory_halves_the_batch_and_training_finishes(tmp_path: Path, monkeypatch) -> None:
    manifest = _project(tmp_path, "detection", 1)
    manifest["config"]["batch_size"] = 4
    run = tmp_path / "runs" / "1"
    run.mkdir(parents=True)
    batches = _inject_oom(monkeypatch, times=1)
    events: list[dict[str, Any]] = []
    result = detection.train(manifest, run, None, events.append)
    assert [(e["batch_size"], e["memory"]) for e in events if e["event"] == "oom"] == [(2, "gpu")]
    assert batches == [4, 2]
    assert result["best_epoch"] == 1 and (run / "best.pt").is_file()


def test_gpu_out_of_memory_that_never_clears_stops_with_a_clear_error(tmp_path: Path, monkeypatch) -> None:
    manifest = _project(tmp_path, "detection", 1)
    manifest["config"]["batch_size"] = 4
    run = tmp_path / "runs" / "1"
    run.mkdir(parents=True)
    batches = _inject_oom(monkeypatch, times=None)
    with pytest.raises(EngineError) as err:
        detection.train(manifest, run, None, lambda _e: None)
    assert err.value.code == TrainErrorCode.OUT_OF_MEMORY
    assert batches == [4, 2, 1]
    assert not (run / "best.pt").exists()


def test_ram_full_during_training_is_handled_like_gpu_memory(tmp_path: Path, monkeypatch) -> None:
    """BT-06.02.15: MemoryError (computer RAM) also halves the batch instead of crashing the engine."""
    manifest = _project(tmp_path, "detection", 1)
    manifest["config"]["batch_size"] = 4
    run = tmp_path / "runs" / "1"
    run.mkdir(parents=True)
    real = detection._epoch
    calls: list[int] = []

    def ram_full_once(model, loader, *args, **kwargs):
        calls.append(loader.batch_size)
        if len(calls) == 1:
            raise MemoryError
        return real(model, loader, *args, **kwargs)

    monkeypatch.setattr(detection, "_epoch", ram_full_once)
    events: list[dict[str, Any]] = []
    detection.train(manifest, run, None, events.append)
    assert [(e["batch_size"], e["memory"]) for e in events if e["event"] == "oom"] == [(2, "ram")]


def test_ram_that_never_frees_stops_with_a_ram_message(tmp_path: Path, monkeypatch) -> None:
    manifest = _project(tmp_path, "detection", 1)
    manifest["config"]["batch_size"] = 2
    run = tmp_path / "runs" / "1"
    run.mkdir(parents=True)

    def always(*_a, **_k):
        raise MemoryError

    monkeypatch.setattr(detection, "_epoch", always)
    with pytest.raises(EngineError) as err:
        detection.train(manifest, run, None, lambda _e: None)
    assert err.value.code == TrainErrorCode.OUT_OF_MEMORY and "RAM" in err.value.message
