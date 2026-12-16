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


def test_power_loss_mid_training_resumes_from_the_last_finished_epoch(tmp_path: Path) -> None:
    """BT-06.02.13: the engine process is killed without warning (as by a power cut) during training. The
    resume point on disk must be a complete checkpoint, and a new run continues from the next epoch."""
    import json
    import subprocess
    import sys
    import time

    manifest = _project(tmp_path, "detection", 6)
    run = tmp_path / "runs" / "1"
    run.mkdir(parents=True)
    (run / "manifest.json").write_text(json.dumps(manifest), encoding="utf-8")
    proc = subprocess.Popen([sys.executable, "-m", "biotensor_engine.cli", "train", "--manifest",
                             str(run / "manifest.json")], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                            cwd=Path(__file__).resolve().parents[1], text=True)
    finished = 0
    deadline = time.monotonic() + 300
    assert proc.stdout is not None
    for line in proc.stdout:
        ev = json.loads(line)
        if ev.get("event") == "epoch":
            finished = ev["epoch"]
            if finished >= 2:
                break
        assert time.monotonic() < deadline, "training did not reach epoch 2"
    proc.kill()  # no clean shutdown, no chance to write anything else
    proc.wait(timeout=30)
    assert finished >= 2

    state = torch.load(run / "last.pt", map_location="cpu", weights_only=True)
    assert state["format"] == "biotensor-resume" and state["epoch"] >= finished - 1

    events: list[dict[str, Any]] = []
    resumed = {**manifest, "config": {**manifest["config"], "epochs": state["epoch"] + 1},
               "resume_from": "runs/1/last.pt"}
    detection.train(resumed, run, None, events.append)
    assert events[0]["resumed_from_epoch"] == state["epoch"]
    assert [e["epoch"] for e in events if e["event"] == "epoch"] == [state["epoch"] + 1]
    assert (run / "best.pt").is_file()
