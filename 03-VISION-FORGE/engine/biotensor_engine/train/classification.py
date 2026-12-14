"""Image classification training (BT-04.05).

Input is a manifest written by the engine host: image files (inside the project), their class index and
split. The trainer reports through ``emit`` (one dict per event) and never touches the project database.

- Pretrained ImageNet weights (pinned, local) + new head; train / val each epoch; best model by val
  accuracy (ties: lower val loss); early stopping; cosine learning rate.
- The test split is used once, at the end, on the best model only (never for model selection).
- CUDA out-of-memory halves the batch size and restarts the epoch (at most 3 times).
- A STOP file in the run folder ends training after the current batch; the best model so far is kept.
"""

from __future__ import annotations

import math
import os
import random
import time
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import torch
from PIL import Image, ImageOps
from torch import nn
from torch.utils.data import DataLoader, Dataset

from biotensor_engine.errors import EngineError, TrainErrorCode
from biotensor_engine.models.catalog import CATALOG, load_pretrained, sha256_file, with_new_head

Emit = Callable[[dict[str, Any]], None]

MEAN = (0.485, 0.456, 0.406)
STD = (0.229, 0.224, 0.225)
MAX_IMAGE_PIXELS = 100_000_000  # decompression-bomb guard (same as the host's import limit)
OOM_RETRIES = 3


@dataclass(frozen=True)
class TrainConfig:
    architecture: str
    epochs: int
    batch_size: int
    learning_rate: float
    image_size: int
    seed: int
    patience: int
    pretrained: bool
    device: str  # "auto" | "cpu" | "cuda"

    @staticmethod
    def parse(raw: Mapping[str, Any]) -> TrainConfig:
        def num(key: str, lo: float, hi: float, kind: type) -> Any:
            v = raw.get(key)
            if not isinstance(v, kind) or isinstance(v, bool) or not lo <= v <= hi:
                raise EngineError(TrainErrorCode.INVALID_CONFIGURATION, f"Training setting '{key}' is out of range.")
            return v

        arch = raw.get("architecture")
        if arch not in CATALOG:
            raise EngineError(TrainErrorCode.INVALID_CONFIGURATION, "Unknown model architecture.")
        device = raw.get("device", "auto")
        if device not in ("auto", "cpu", "cuda"):
            raise EngineError(TrainErrorCode.INVALID_CONFIGURATION, "Device must be auto, cpu or cuda.")
        lr = raw.get("learning_rate")
        if isinstance(lr, int) and not isinstance(lr, bool):
            lr = float(lr)
        if not isinstance(lr, float) or not (1e-6 <= lr <= 1.0):
            raise EngineError(TrainErrorCode.INVALID_CONFIGURATION, "Training setting 'learning_rate' is out of range.")
        return TrainConfig(
            architecture=str(arch),
            epochs=num("epochs", 1, 300, int),
            batch_size=num("batch_size", 1, 512, int),
            learning_rate=lr,
            image_size=num("image_size", 64, 640, int),
            seed=num("seed", 0, 2**31 - 1, int),
            patience=num("patience", 1, 300, int),
            pretrained=bool(raw.get("pretrained", True)),
            device=str(device),
        )


def open_rgb(path: Path) -> Image.Image:
    """Open an image the same way for training, evaluation and prediction (EXIF orientation applied)."""
    try:
        with Image.open(path) as im:
            if im.width * im.height > MAX_IMAGE_PIXELS:
                raise EngineError(TrainErrorCode.IMAGE_UNREADABLE, f"Image '{path.name}' is too large.")
            im = ImageOps.exif_transpose(im)
            return im.convert("RGB")
    except EngineError:
        raise
    except (OSError, ValueError, Image.DecompressionBombError):
        raise EngineError(TrainErrorCode.IMAGE_UNREADABLE, f"Image '{path.name}' cannot be read.") from None


def eval_transform(size: int) -> Callable[[Image.Image], torch.Tensor]:
    """Stretch to size x size, scale 1/255, ImageNet mean/std: matches the exported `input` description."""
    from torchvision.transforms import v2

    return v2.Compose(
        [
            v2.PILToTensor(),
            v2.Resize((size, size), antialias=True),
            v2.ToDtype(torch.float32, scale=True),
            v2.Normalize(MEAN, STD),
        ]
    )


def train_transform(size: int) -> Callable[[Image.Image], torch.Tensor]:
    from torchvision.transforms import v2

    return v2.Compose(
        [
            v2.PILToTensor(),
            v2.RandomResizedCrop((size, size), scale=(0.7, 1.0), ratio=(0.8, 1.25), antialias=True),
            v2.RandomHorizontalFlip(),
            v2.ColorJitter(brightness=0.2, contrast=0.2, saturation=0.2),
            v2.ToDtype(torch.float32, scale=True),
            v2.Normalize(MEAN, STD),
        ]
    )


def input_description(size: int) -> dict[str, Any]:
    """The `input` block of the exported model (same preprocessing as eval_transform)."""
    return {
        "width": size,
        "height": size,
        "channels": 3,
        "color_order": "RGB",
        "layout": "NCHW",
        "resize": "stretch",
        "normalize": {"scale": 1 / 255, "mean": list(MEAN), "std": list(STD)},
    }


class ImageList(Dataset[tuple[torch.Tensor, int]]):
    def __init__(self, items: Sequence[tuple[Path, int]], transform: Callable[[Image.Image], torch.Tensor]) -> None:
        self.items = list(items)
        self.transform = transform

    def __len__(self) -> int:
        return len(self.items)

    def __getitem__(self, i: int) -> tuple[torch.Tensor, int]:
        path, label = self.items[i]
        return self.transform(open_rgb(path)), label


def pick_device(wanted: str) -> torch.device:
    if wanted == "cpu":
        return torch.device("cpu")
    if torch.cuda.is_available():
        return torch.device("cuda")
    if wanted == "cuda":
        raise EngineError(TrainErrorCode.DEVICE_UNAVAILABLE, "No usable NVIDIA GPU was found; choose CPU instead.")
    return torch.device("cpu")


def device_info(dev: torch.device) -> dict[str, Any]:
    info: dict[str, Any] = {"device": dev.type, "torch": str(torch.__version__)}
    if dev.type == "cuda":
        props = torch.cuda.get_device_properties(dev)
        info.update(gpu=props.name, vram_bytes=props.total_memory, cuda=torch.version.cuda)
    else:
        info["cpu_threads"] = torch.get_num_threads()
    return info


def _seed_all(seed: int) -> None:
    random.seed(seed)
    torch.manual_seed(seed)
    if torch.cuda.is_available():
        torch.cuda.manual_seed_all(seed)


def _loader(ds: ImageList, batch: int, shuffle: bool, seed: int, workers: int) -> DataLoader[tuple[torch.Tensor, int]]:
    g = torch.Generator().manual_seed(seed)
    return DataLoader(ds, batch_size=batch, shuffle=shuffle, generator=g, num_workers=workers, persistent_workers=False)


class Cancelled(Exception):
    pass


def _run_epoch(
    model: nn.Module,
    loader: DataLoader[tuple[torch.Tensor, int]],
    dev: torch.device,
    loss_fn: nn.Module,
    optimizer: torch.optim.Optimizer | None,
    on_step: Callable[[int, int], None],
) -> tuple[float, float]:
    training = optimizer is not None
    model.train(training)
    total, correct, loss_sum = 0, 0, 0.0
    steps = len(loader)
    with torch.set_grad_enabled(training):
        for i, (x, y) in enumerate(loader):
            x, y = x.to(dev, non_blocking=True), y.to(dev, non_blocking=True)
            logits = model(x)["logits"]
            loss = loss_fn(logits, y)
            if optimizer is not None:
                optimizer.zero_grad(set_to_none=True)
                loss.backward()
                optimizer.step()
            value = float(loss.detach())
            if not math.isfinite(value):
                raise EngineError(
                    TrainErrorCode.INVALID_CONFIGURATION, "Training diverged (loss is not a number); lower the learning rate."
                )
            n = y.shape[0]
            total += n
            loss_sum += value * n
            correct += int((logits.argmax(1) == y).sum())
            on_step(i + 1, steps)
    return loss_sum / max(total, 1), correct / max(total, 1)


def predict_all(model: nn.Module, ds: ImageList, dev: torch.device, batch: int) -> tuple[list[int], list[int]]:
    model.eval()
    preds: list[int] = []
    labels: list[int] = []
    with torch.inference_mode():
        for x, y in _loader(ds, batch, False, 0, 0):
            preds += model(x.to(dev))["logits"].argmax(1).cpu().tolist()
            labels += y.tolist()
    return preds, labels


def classification_report(preds: Sequence[int], labels: Sequence[int], n: int) -> dict[str, Any]:
    """Accuracy, confusion matrix (rows = true class, columns = predicted) and per-class P / R / F1."""
    cm = [[0] * n for _ in range(n)]
    for p, t in zip(preds, labels, strict=True):
        cm[t][p] += 1
    per_class = []
    for c in range(n):
        tp = cm[c][c]
        fp = sum(cm[r][c] for r in range(n)) - tp
        fn = sum(cm[c]) - tp
        precision = tp / (tp + fp) if tp + fp else 0.0
        recall = tp / (tp + fn) if tp + fn else 0.0
        f1 = 2 * precision * recall / (precision + recall) if precision + recall else 0.0
        per_class.append({"precision": precision, "recall": recall, "f1": f1, "support": sum(cm[c])})
    supported = [m for m in per_class if m["support"]]
    images = len(labels)
    return {
        "images": images,
        "accuracy": sum(cm[c][c] for c in range(n)) / images if images else 0.0,
        "macro_precision": sum(m["precision"] for m in supported) / len(supported) if supported else 0.0,
        "macro_recall": sum(m["recall"] for m in supported) / len(supported) if supported else 0.0,
        "macro_f1": sum(m["f1"] for m in supported) / len(supported) if supported else 0.0,
        "per_class": per_class,
        "confusion": cm,
    }


def _save_checkpoint(model: nn.Module, epoch: int, path: Path) -> None:
    state = {k: v.detach().to("cpu") for k, v in model.state_dict().items()}
    tmp = path.with_suffix(".tmp")
    try:
        torch.save(
            {
                "format": "biotensor-checkpoint",
                "framework": "pytorch",
                "framework_version": str(torch.__version__),
                "epoch": epoch,
                "model_state": state,
            },
            tmp,
        )
        os.replace(tmp, path)
    except OSError:
        tmp.unlink(missing_ok=True)
        raise EngineError(TrainErrorCode.WRITE_FAILED, "The model checkpoint could not be saved (disk full?).") from None


def train(manifest: Mapping[str, Any], run_dir: Path, weights_dir: Path | None, emit: Emit) -> dict[str, Any]:
    cfg = TrainConfig.parse(manifest["config"])
    classes = manifest["classes"]
    n = len(classes)
    root = Path(manifest["project_dir"])
    split: dict[str, list[tuple[Path, int]]] = {"train": [], "val": [], "test": []}
    for item in manifest["items"]:
        split[item["split"]].append((root / item["path"], int(item["label"])))
    if n < 2 or not split["train"] or not split["val"]:
        raise EngineError(TrainErrorCode.DATASET_TOO_SMALL, "Training needs at least 2 classes and images in train and val.")

    _seed_all(cfg.seed)
    dev = pick_device(cfg.device)
    if cfg.pretrained:
        if weights_dir is None:
            raise EngineError(TrainErrorCode.PRETRAINED_MISSING, "No folder with pretrained weights was given.")
        model: nn.Module = with_new_head(cfg.architecture, load_pretrained(cfg.architecture, weights_dir), n)
    else:
        model = CATALOG[cfg.architecture].build({"num_classes": n})
    model.to(dev)
    emit({"event": "started", **device_info(dev), "batch_size": cfg.batch_size, "epochs": cfg.epochs})

    workers = 0 if os.name == "nt" or len(split["train"]) < 200 else 2
    train_ds = ImageList(split["train"], train_transform(cfg.image_size))
    val_ds = ImageList(split["val"], eval_transform(cfg.image_size))
    loss_fn = nn.CrossEntropyLoss(label_smoothing=0.1)
    optimizer = torch.optim.AdamW(model.parameters(), lr=cfg.learning_rate, weight_decay=1e-4)
    scheduler = torch.optim.lr_scheduler.CosineAnnealingLR(optimizer, T_max=cfg.epochs)
    stop_file = run_dir / "STOP"
    best_path = run_dir / "best.pt"
    best: tuple[float, float] | None = None  # (val_acc, -val_loss)
    best_epoch = 0
    stale = 0
    batch = cfg.batch_size
    stopped_by_user = False
    started = time.monotonic()

    epoch = 1
    while epoch <= cfg.epochs:
        t0 = time.monotonic()

        def on_step(step: int, steps: int, phase: str = "train", ep: int = epoch) -> None:
            if stop_file.exists():
                raise Cancelled
            if step == steps or step % 5 == 0:
                done = (ep - 1 + step / steps) / cfg.epochs
                elapsed = time.monotonic() - started
                eta = elapsed / done * (1 - done) if done > 0 else None
                emit({"event": "progress", "phase": phase, "epoch": ep, "epochs": cfg.epochs,
                      "step": step, "steps": steps, "progress": done, "eta_seconds": eta})

        try:
            train_loss, train_acc = _run_epoch(
                model, _loader(train_ds, batch, True, cfg.seed + epoch, workers), dev, loss_fn, optimizer, on_step
            )
            val_loss, val_acc = _run_epoch(
                model, _loader(val_ds, batch, False, 0, workers), dev, loss_fn, None,
                lambda s, t: on_step(s, t, "val"),
            )
        except Cancelled:
            stopped_by_user = True
            break
        except torch.cuda.OutOfMemoryError:
            torch.cuda.empty_cache()
            if batch <= 1 or cfg.batch_size // batch >= 2**OOM_RETRIES:
                raise EngineError(
                    TrainErrorCode.OUT_OF_MEMORY, "The GPU ran out of memory even with a small batch; use CPU or a smaller model."
                ) from None
            batch //= 2
            emit({"event": "oom", "batch_size": batch})
            continue  # same epoch again with half the batch
        scheduler.step()
        score = (val_acc, -val_loss)
        improved = best is None or score > best
        if improved:
            best, best_epoch, stale = score, epoch, 0
            _save_checkpoint(model, epoch, best_path)
        else:
            stale += 1
        emit({"event": "epoch", "epoch": epoch, "epochs": cfg.epochs, "train_loss": train_loss, "train_accuracy": train_acc,
              "val_loss": val_loss, "val_accuracy": val_acc, "best": improved, "seconds": time.monotonic() - t0})
        if stale >= cfg.patience:
            emit({"event": "early_stop", "epoch": epoch, "best_epoch": best_epoch})
            break
        epoch += 1

    if best is None:
        raise EngineError(TrainErrorCode.CANCELLED, "Training was stopped before the first epoch finished; no model was saved.")

    # Test once, on the best model only.
    state = torch.load(best_path, map_location="cpu", weights_only=True)["model_state"]
    model.load_state_dict(state)
    model.to(dev)
    report: dict[str, Any] | None = None
    if split["test"]:
        preds, labels = predict_all(model, ImageList(split["test"], eval_transform(cfg.image_size)), dev, batch)
        report = classification_report(preds, labels, n)
        emit({"event": "evaluated", "split": "test", **report})
    result = {
        "event": "done",
        "checkpoint": best_path.name,
        "sha256": sha256_file(best_path),
        "best_epoch": best_epoch,
        "stopped_by_user": stopped_by_user,
        "input": input_description(cfg.image_size),
        "seconds": time.monotonic() - started,
    }
    emit(result)
    return result
