"""Image classification training (BT-04.05).

Input is a manifest written by the engine host: image files (inside the project), their class index and
split. The trainer reports through ``emit`` (one dict per event) and never touches the project database.

- Pretrained ImageNet weights (pinned, local) + new head; train / val each epoch; best model by val
  accuracy (ties: lower val loss); early stopping; cosine learning rate.
- The test split is used once, at the end, on the best model only (never for model selection).
- CUDA out-of-memory halves the batch size and restarts the epoch (at most 3 times).
- A STOP file in the run folder ends training after the current batch; the best model so far is kept.
- Every epoch writes last.pt (model, optimizer, schedule, counters): a stopped or crashed run can resume
  from it (manifest ``resume_from``), BT-04.05.18 / .21 / .23.
"""

from __future__ import annotations

import math
import os
import random
import time
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, field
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
AUGMENT_KEYS = ("flip", "vflip", "rotate", "scale", "color")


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
    optimizer: str = "adamw"  # "adamw" | "sgd" (BT-04.05.13)
    augment: Mapping[str, bool] = field(default_factory=dict)  # BT-04.05.14: flip, vflip, rotate, scale, color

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
        optimizer = raw.get("optimizer", "adamw")
        if optimizer not in ("adamw", "sgd"):
            raise EngineError(TrainErrorCode.INVALID_CONFIGURATION, "Optimizer must be adamw or sgd.")
        augment = raw.get("augment", {})
        if not isinstance(augment, Mapping) or not all(
                k in AUGMENT_KEYS and isinstance(v, bool) for k, v in augment.items()):
            raise EngineError(TrainErrorCode.INVALID_CONFIGURATION, "Augmentation settings are invalid.")
        return TrainConfig(
            architecture=str(arch),
            epochs=num("epochs", 1, 300, int),
            batch_size=num("batch_size", 1, 512, int),
            learning_rate=lr,
            image_size=num("image_size", 64, 1024, int),
            seed=num("seed", 0, 2**31 - 1, int),
            patience=num("patience", 1, 300, int),
            pretrained=bool(raw.get("pretrained", True)),
            device=str(device),
            optimizer=str(optimizer),
            augment=dict(augment),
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


def train_transform(size: int, augment: Mapping[str, bool] | None = None) -> Callable[[Image.Image], torch.Tensor]:
    """Training augmentation (BT-04.05.14); defaults: crop / scale, horizontal flip and colour on."""
    from torchvision.transforms import v2

    a = augment or {}
    steps: list[Any] = [v2.PILToTensor()]
    if a.get("scale", True):
        steps.append(v2.RandomResizedCrop((size, size), scale=(0.7, 1.0), ratio=(0.8, 1.25), antialias=True))
    else:
        steps.append(v2.Resize((size, size), antialias=True))
    if a.get("flip", True):
        steps.append(v2.RandomHorizontalFlip())
    if a.get("vflip", False):
        steps.append(v2.RandomVerticalFlip())
    if a.get("rotate", False):
        steps.append(v2.RandomRotation(15))
    if a.get("color", True):
        steps.append(v2.ColorJitter(brightness=0.2, contrast=0.2, saturation=0.2))
    steps += [v2.ToDtype(torch.float32, scale=True), v2.Normalize(MEAN, STD)]
    return v2.Compose(steps)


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
    preds: list[int] | None = None,
    labels: list[int] | None = None,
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
            guess = logits.argmax(1)
            correct += int((guess == y).sum())
            if preds is not None and labels is not None:
                preds += guess.cpu().tolist()
                labels += y.cpu().tolist()
            on_step(i + 1, steps)
    return loss_sum / max(total, 1), correct / max(total, 1)


def predict_all(model: nn.Module, ds: ImageList, dev: torch.device, batch: int) -> tuple[list[int], list[int]]:
    preds, labels, _probs = predict_probs(model, ds, dev, batch)
    return preds, labels


def predict_probs(model: nn.Module, ds: ImageList, dev: torch.device,
                  batch: int) -> tuple[list[int], list[int], list[list[float]]]:
    model.eval()
    preds: list[int] = []
    labels: list[int] = []
    probs: list[list[float]] = []
    with torch.inference_mode():
        for x, y in _loader(ds, batch, False, 0, 0):
            p = model(x.to(dev))["logits"].softmax(1).cpu()
            preds += p.argmax(1).tolist()
            probs += p.tolist()
            labels += y.tolist()
    return preds, labels, probs


def classification_extras(preds: Sequence[int], labels: Sequence[int], probs: Sequence[Sequence[float]]) -> dict[str, Any]:
    """Wrong pictures (BT-04.06.07-08) and micro precision-recall / F1-confidence curves (BT-04.06.02-03)."""
    from biotensor_engine.train.metrics import curves

    errors = [{"index": i, "true": t, "pred": p, "score": round(float(probs[i][p]), 4)}
              for i, (p, t) in enumerate(zip(preds, labels, strict=True)) if p != t]
    errors.sort(key=lambda e: -float(e["score"]))
    hits = [(float(pr[c]), c == t) for pr, t in zip(probs, labels, strict=True) for c in range(len(pr))]
    return {"errors": errors[:50], "curves": curves(hits, len(labels))}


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


def save_checkpoint(model: nn.Module, epoch: int, path: Path) -> None:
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



def make_optimizer(cfg: TrainConfig, model: nn.Module) -> torch.optim.Optimizer:
    params = [p for p in model.parameters() if p.requires_grad]
    if cfg.optimizer == "sgd":
        return torch.optim.SGD(params, lr=cfg.learning_rate, momentum=0.9, weight_decay=1e-4, nesterov=True)
    return torch.optim.AdamW(params, lr=cfg.learning_rate, weight_decay=1e-4)


def save_last(run_dir: Path, model: nn.Module, optimizer: torch.optim.Optimizer,
              scheduler: torch.optim.lr_scheduler.LRScheduler, epoch: int, counters: dict[str, Any]) -> None:
    """Resume point written after every epoch (BT-04.05.21); replaced atomically."""
    path = run_dir / "last.pt"
    tmp = path.with_suffix(".tmp")
    try:
        torch.save({"format": "biotensor-resume", "epoch": epoch, "counters": counters,
                    "model_state": {k: v.detach().to("cpu") for k, v in model.state_dict().items()},
                    "optimizer_state": optimizer.state_dict(), "scheduler_state": scheduler.state_dict()}, tmp)
        os.replace(tmp, path)
    except OSError:
        tmp.unlink(missing_ok=True)
        raise EngineError(TrainErrorCode.WRITE_FAILED, "The resume checkpoint could not be saved (disk full?).") from None


def load_resume(manifest: Mapping[str, Any], root: Path, model: nn.Module, optimizer: torch.optim.Optimizer,
                scheduler: torch.optim.lr_scheduler.LRScheduler) -> dict[str, Any] | None:
    """Continue a stopped or crashed run from its last.pt (manifest ``resume_from``, path inside the project)."""
    rel = manifest.get("resume_from")
    if not rel:
        return None
    path = (root / str(rel)).resolve()
    if root.resolve() not in path.parents or not path.is_file():
        raise EngineError(TrainErrorCode.INVALID_CONFIGURATION, "The run to resume has no saved checkpoint.")
    try:
        ck = torch.load(path, map_location="cpu", weights_only=True)
        model.load_state_dict(ck["model_state"])
        optimizer.load_state_dict(ck["optimizer_state"])
        scheduler.load_state_dict(ck["scheduler_state"])
    except (OSError, KeyError, RuntimeError, ValueError):
        raise EngineError(TrainErrorCode.INVALID_CONFIGURATION, "The saved checkpoint does not match this run.") from None
    c = ck.get("counters", {})
    best = c.get("best") or None
    return {"epoch": int(ck["epoch"]), "best": tuple(best) if best else None,
            "best_epoch": int(c.get("best_epoch", 0)), "stale": int(c.get("stale", 0)),
            "batch": int(c.get("batch", 0)) or None}


def train(manifest: Mapping[str, Any], run_dir: Path, weights_dir: Path | None, emit: Emit) -> dict[str, Any]:
    if manifest.get("task", "classification") != "classification":
        from biotensor_engine.train import detection

        return detection.train(manifest, run_dir, weights_dir, emit)
    cfg = TrainConfig.parse(manifest["config"])
    if CATALOG[cfg.architecture].task != "classification":
        raise EngineError(TrainErrorCode.INVALID_CONFIGURATION, "The model does not match the project task.")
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
    optimizer = make_optimizer(cfg, model)
    scheduler = torch.optim.lr_scheduler.CosineAnnealingLR(optimizer, T_max=cfg.epochs)
    resume = load_resume(manifest, root, model, optimizer, scheduler)
    emit({"event": "started", **device_info(dev), "batch_size": cfg.batch_size, "epochs": cfg.epochs,
          "resumed_from_epoch": resume["epoch"] if resume else None})

    workers = 0 if os.name == "nt" or len(split["train"]) < 200 else 2
    train_ds = ImageList(split["train"], train_transform(cfg.image_size, cfg.augment))
    val_ds = ImageList(split["val"], eval_transform(cfg.image_size))
    loss_fn = nn.CrossEntropyLoss(label_smoothing=0.1)
    stop_file = run_dir / "STOP"
    best_path = run_dir / "best.pt"
    best: tuple[float, float] | None = resume["best"] if resume else None  # (val_acc, -val_loss)
    best_epoch = resume["best_epoch"] if resume else 0
    stale = resume["stale"] if resume else 0
    batch = (resume["batch"] if resume else None) or cfg.batch_size
    stopped_by_user = False
    started = time.monotonic()

    epoch = first = resume["epoch"] + 1 if resume else 1
    while epoch <= cfg.epochs:
        t0 = time.monotonic()

        def on_step(step: int, steps: int, phase: str = "train", ep: int = epoch) -> None:
            if stop_file.exists():
                raise Cancelled
            if step == steps or step % 5 == 0:
                done = (ep - 1 + step / steps) / cfg.epochs
                ran = (ep - first + step / steps) / max(cfg.epochs - first + 1, 1)
                elapsed = time.monotonic() - started
                eta = elapsed / ran * (1 - ran) if ran > 0 else None
                ev: dict[str, Any] = {"event": "progress", "phase": phase, "epoch": ep, "epochs": cfg.epochs,
                                      "step": step, "steps": steps, "progress": done, "eta_seconds": eta}
                if dev.type == "cuda":
                    ev["vram_used_bytes"] = torch.cuda.memory_reserved(dev)
                emit(ev)

        try:
            train_loss, train_acc = _run_epoch(
                model, _loader(train_ds, batch, True, cfg.seed + epoch, workers), dev, loss_fn, optimizer, on_step
            )
            val_preds: list[int] = []
            val_labels: list[int] = []
            val_loss, val_acc = _run_epoch(
                model, _loader(val_ds, batch, False, 0, workers), dev, loss_fn, None,
                lambda s, t: on_step(s, t, "val"), val_preds, val_labels,
            )
        except Cancelled:
            stopped_by_user = True
            break
        except (torch.cuda.OutOfMemoryError, MemoryError) as oom:  # GPU memory or computer RAM full
            gpu = isinstance(oom, torch.cuda.OutOfMemoryError)
            if gpu:
                torch.cuda.empty_cache()
            del oom
            if batch <= 1 or cfg.batch_size // batch >= 2**OOM_RETRIES:
                raise EngineError(TrainErrorCode.OUT_OF_MEMORY, (
                    "The GPU ran out of memory even with a small batch; use CPU or a smaller model." if gpu else
                    "The computer ran out of memory (RAM) even with a small batch; close other programs or use a smaller model."
                )) from None
            batch //= 2
            emit({"event": "oom", "batch_size": batch, "memory": "gpu" if gpu else "ram"})
            continue  # same epoch again with half the batch
        scheduler.step()
        score = (val_acc, -val_loss)
        improved = best is None or score > best
        if improved:
            best, best_epoch, stale = score, epoch, 0
            save_checkpoint(model, epoch, best_path)
        else:
            stale += 1
        save_last(run_dir, model, optimizer, scheduler, epoch,
                  {"best": list(best or ()), "best_epoch": best_epoch, "stale": stale, "batch": batch})
        val = classification_report(val_preds, val_labels, n)
        emit({"event": "epoch", "epoch": epoch, "epochs": cfg.epochs, "train_loss": train_loss, "train_accuracy": train_acc,
              "val_loss": val_loss, "val_accuracy": val_acc, "val_precision": val["macro_precision"],
              "val_recall": val["macro_recall"], "val_f1": val["macro_f1"], "best": improved,
              "seconds": time.monotonic() - t0})
        if stale >= cfg.patience:
            emit({"event": "early_stop", "epoch": epoch, "best_epoch": best_epoch})
            break
        epoch += 1

    if best is None or not best_path.is_file():
        raise EngineError(TrainErrorCode.CANCELLED, "Training was stopped before the first epoch finished; no model was saved.")

    # Test once, on the best model only.
    state = torch.load(best_path, map_location="cpu", weights_only=True)["model_state"]
    model.load_state_dict(state)
    model.to(dev)
    report: dict[str, Any] | None = None
    if split["test"]:
        preds, labels, probs = predict_probs(model, ImageList(split["test"], eval_transform(cfg.image_size)), dev, batch)
        report = classification_report(preds, labels, n)
        emit({"event": "evaluated", "split": "test", "task": "classification", **report,
              **classification_extras(preds, labels, probs)})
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
