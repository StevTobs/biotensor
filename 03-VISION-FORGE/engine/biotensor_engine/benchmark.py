"""Hardware benchmark (BT-04.02.13): how fast this machine trains and runs a catalog model.

Uses random tensors only (no customer images). Each phase stops after a time budget, so the whole
benchmark takes well under a minute. If the GPU runs out of memory the batch is halved and tried again;
the largest batch that worked is reported so the host can recommend a batch size (BT-04.02.10).
"""

from __future__ import annotations

import time
from collections.abc import Callable
from typing import Any

import torch
from torch import nn

from biotensor_engine.models.catalog import CATALOG

WARMUP_STEPS = 2
MAX_STEPS = 200
MIN_BATCH = 1


def _sync(dev: torch.device) -> None:
    if dev.type == "cuda":
        torch.cuda.synchronize(dev)


def _is_oom(exc: BaseException) -> bool:
    return isinstance(exc, torch.cuda.OutOfMemoryError) or "out of memory" in str(exc).lower()


def _train_rate(model: nn.Module, dev: torch.device, batch: int, size: int, seconds: float) -> float:
    model.train()
    opt = torch.optim.AdamW(model.parameters(), lr=1e-4)
    loss_fn = nn.CrossEntropyLoss()
    x = torch.randn(batch, 3, size, size, device=dev)
    y = torch.randint(0, 2, (batch,), device=dev)

    def step() -> None:
        opt.zero_grad(set_to_none=True)
        loss = loss_fn(model(x)["logits"], y)
        loss.backward()
        opt.step()

    for _ in range(WARMUP_STEPS):
        step()
    _sync(dev)
    steps, start = 0, time.perf_counter()
    while steps < MAX_STEPS and time.perf_counter() - start < seconds:
        step()
        steps += 1
    _sync(dev)
    return steps * batch / max(time.perf_counter() - start, 1e-9)


def _infer_fps(model: nn.Module, dev: torch.device, size: int, seconds: float) -> float:
    model.eval()
    x = torch.randn(1, 3, size, size, device=dev)
    with torch.inference_mode():
        for _ in range(WARMUP_STEPS):
            model(x)
        _sync(dev)
        frames, start = 0, time.perf_counter()
        while frames < MAX_STEPS * 4 and time.perf_counter() - start < seconds:
            model(x)
            frames += 1
        _sync(dev)
    return frames / max(time.perf_counter() - start, 1e-9)


def run_benchmark(device: str, architecture: str, image_size: int, batch: int, seconds: float,
                  emit: Callable[[dict[str, Any]], None]) -> dict[str, Any]:
    from biotensor_engine.errors import EngineError, TrainErrorCode
    from biotensor_engine.train.classification import device_info, pick_device

    if architecture not in CATALOG:
        raise EngineError(TrainErrorCode.INVALID_CONFIGURATION, "Unknown model architecture.")
    if not 64 <= image_size <= 640 or not 1 <= batch <= 512 or not 0.5 <= seconds <= 30:
        raise EngineError(TrainErrorCode.INVALID_CONFIGURATION, "Benchmark settings are out of range.")
    dev = pick_device(device)
    torch.manual_seed(0)
    model = CATALOG[architecture].build({"num_classes": 2}).to(dev)
    if dev.type == "cuda":
        torch.cuda.reset_peak_memory_stats(dev)

    emit({"event": "progress", "phase": "train", "fraction": 0.1})
    tried, rate, ok_batch = batch, 0.0, 0
    while tried >= MIN_BATCH:
        try:
            rate = _train_rate(model, dev, tried, image_size, seconds)
            ok_batch = tried
            break
        except RuntimeError as exc:
            if not _is_oom(exc) or dev.type != "cuda":
                raise
            torch.cuda.empty_cache()
            tried //= 2
    if ok_batch == 0:
        raise EngineError(TrainErrorCode.OUT_OF_MEMORY, "Not enough GPU memory even for a batch of 1.")
    peak = int(torch.cuda.max_memory_allocated(dev)) if dev.type == "cuda" else None

    emit({"event": "progress", "phase": "inference", "fraction": 0.6})
    fps_by_size: dict[str, float] = {}
    for size in sorted({image_size, 224, 320, 640} & set(range(64, 641))):
        fps_by_size[str(size)] = round(_infer_fps(model, dev, size, seconds / 2), 2)
    emit({"event": "progress", "phase": "done", "fraction": 1.0})
    return {
        **device_info(dev),
        "architecture": architecture,
        "image_size": image_size,
        "batch_requested": batch,
        "batch_ok": ok_batch,
        "train_images_per_second": round(rate, 2),
        "inference_fps": fps_by_size[str(image_size)],
        "inference_fps_by_size": fps_by_size,
        "peak_vram_bytes": peak,
        "synthetic": True,
    }
