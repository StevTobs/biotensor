"""Object detection and instance segmentation training (BT-04.05.02-03).

Same manifest, events and run folder as classification (train/classification.py), with objects per image:
``{"path", "split", "objects": [{"label": i, "box": [x, y, w, h]} | {"label": i, "polygon": [[x, y], ...]} |
{"label": i, "mask": "masks/<file>.png"}]}``. Pictures without objects are kept as negatives.

- Model selection by validation mAP@0.5 (ties: mAP@0.5:0.95); the test split is used once at the end.
- Each epoch writes last.pt (model, optimizer, schedule, counters) so a stopped or crashed run can resume.
- CUDA out-of-memory halves the batch size and repeats the epoch (at most 3 times).
"""

from __future__ import annotations

import math
import time
from collections.abc import Callable, Mapping, Sequence
from pathlib import Path
from typing import Any

import torch
from PIL import Image, ImageDraw
from torch.utils.data import DataLoader, Dataset

from biotensor_engine.errors import EngineError, TrainErrorCode
from biotensor_engine.models.catalog import CATALOG, pretrained_state, sha256_file
from biotensor_engine.models.detection import Detector, build_detector
from biotensor_engine.train.classification import (
    MEAN,
    OOM_RETRIES,
    STD,
    Cancelled,
    TrainConfig,
    _seed_all,
    device_info,
    input_description,
    load_resume,
    make_optimizer,
    open_rgb,
    pick_device,
    save_checkpoint,
    save_last,
)
from biotensor_engine.train.metrics import ImageResult, detection_report

Emit = Callable[[dict[str, Any]], None]
Sample = tuple[torch.Tensor, dict[str, torch.Tensor]]


def _instances(objects: Sequence[Mapping[str, Any]], root: Path, w: int, h: int,
               masks: bool) -> tuple[list[int], list[list[float]], list[Image.Image]]:
    labels, boxes, mask_images = [], [], []
    for o in objects:
        label = int(o["label"])
        if "box" in o:
            x, y, bw, bh = (float(v) for v in o["box"])
            if masks:
                continue  # segmentation needs a shape, a box alone is not a mask
            labels.append(label)
            boxes.append([x, y, x + bw, y + bh])
            continue
        m = Image.new("L", (w, h), 0)
        if "polygon" in o:
            ImageDraw.Draw(m).polygon([(float(px), float(py)) for px, py in o["polygon"]], fill=255)
        elif "mask" in o:
            try:
                with Image.open(root / o["mask"]) as src:
                    m = src.convert("L").resize((w, h))
            except OSError:
                continue
        bbox = m.getbbox()
        if bbox is None:
            continue
        labels.append(label)
        boxes.append([float(bbox[0]), float(bbox[1]), float(bbox[2]), float(bbox[3])])
        mask_images.append(m)
    return labels, boxes, mask_images


class ObjectList(Dataset[Sample]):
    def __init__(self, items: Sequence[Mapping[str, Any]], root: Path, size: int, masks: bool, train: bool,
                 augment: Mapping[str, bool]) -> None:
        from torchvision.transforms import v2

        self.items = list(items)
        self.root = root
        self.masks = masks
        steps: list[Any] = []
        if train and augment.get("flip", True):
            steps.append(v2.RandomHorizontalFlip())
        if train and augment.get("vflip", False):
            steps.append(v2.RandomVerticalFlip())
        if train and augment.get("scale", True):
            steps.append(v2.RandomAffine(degrees=10 if augment.get("rotate", False) else 0,
                                         scale=(0.85, 1.15), translate=(0.05, 0.05)))
        if train and augment.get("color", True):
            steps.append(v2.ColorJitter(brightness=0.2, contrast=0.2, saturation=0.2))
        steps += [
            v2.Resize((size, size), antialias=True),
            v2.SanitizeBoundingBoxes(min_size=1.0),
            v2.ToDtype(torch.float32, scale=True),
            v2.Normalize(MEAN, STD),
        ]
        self.transform = v2.Compose(steps)

    def __len__(self) -> int:
        return len(self.items)

    def __getitem__(self, i: int) -> Sample:
        from torchvision import tv_tensors
        from torchvision.transforms import v2

        item = self.items[i]
        image = open_rgb(self.root / item["path"])
        w, h = image.size
        labels, boxes, mask_images = _instances(item.get("objects", []), self.root, w, h, self.masks)
        target: dict[str, Any] = {
            "boxes": tv_tensors.BoundingBoxes(torch.tensor(boxes, dtype=torch.float32).reshape(-1, 4),
                                              format="XYXY", canvas_size=(h, w)),
            "labels": torch.tensor(labels, dtype=torch.int64) + 1,  # 0 is background inside torchvision
        }
        if self.masks:
            stack = torch.stack([v2.functional.pil_to_tensor(m)[0] > 127 for m in mask_images]) if mask_images \
                else torch.zeros((0, h, w), dtype=torch.bool)
            target["masks"] = tv_tensors.Mask(stack.to(torch.uint8))
        img, tgt = self.transform(tv_tensors.Image(v2.functional.pil_to_tensor(image)), target)
        out = {"boxes": tgt["boxes"].as_subclass(torch.Tensor).float(), "labels": tgt["labels"]}
        if self.masks:
            out["masks"] = tgt["masks"].as_subclass(torch.Tensor).to(torch.uint8)
        return img.as_subclass(torch.Tensor), out


def _collate(batch: list[Sample]) -> tuple[torch.Tensor, list[dict[str, torch.Tensor]]]:
    return torch.stack([b[0] for b in batch]), [b[1] for b in batch]


def _loader(ds: ObjectList, batch: int, shuffle: bool, seed: int) -> DataLoader[Any]:
    g = torch.Generator().manual_seed(seed)
    return DataLoader(ds, batch_size=batch, shuffle=shuffle, generator=g, num_workers=0, collate_fn=_collate)


def evaluate(model: Detector, ds: ObjectList, dev: torch.device, batch: int, num_classes: int,
             on_step: Callable[[int, int], None] | None = None) -> dict[str, Any]:
    model.eval()
    results: list[ImageResult] = []
    loader = _loader(ds, batch, False, 0)
    with torch.inference_mode():
        for step, (x, targets) in enumerate(loader, 1):
            for det, tgt in zip(model.detect(x.to(dev)), targets, strict=True):
                r = ImageResult(
                    pred_labels=(det["labels"] - 1).cpu(), pred_scores=det["scores"].cpu(),
                    pred_boxes=det["boxes"].cpu(), gt_labels=tgt["labels"] - 1, gt_boxes=tgt["boxes"],
                )
                if ds.masks:
                    r.pred_masks = (det["masks"][:, 0] > 0.5).cpu() if "masks" in det else None
                    r.gt_masks = tgt["masks"].bool()
                results.append(r)
            if on_step:
                on_step(step, len(loader))
    return detection_report(results, num_classes, use_masks=ds.masks)


def _epoch(model: Detector, loader: DataLoader[Any], dev: torch.device, optimizer: torch.optim.Optimizer,
           on_step: Callable[[int, int], None]) -> float:
    model.train()
    total, loss_sum = 0, 0.0
    steps = len(loader)
    for i, (x, targets) in enumerate(loader, 1):
        x = x.to(dev, non_blocking=True)
        targets = [{k: v.to(dev) for k, v in t.items()} for t in targets]
        losses = model(x, targets)
        loss = sum(losses.values(), torch.zeros((), device=dev))
        value = float(loss.detach())
        if not math.isfinite(value):
            raise EngineError(TrainErrorCode.INVALID_CONFIGURATION,
                              "Training diverged (loss is not a number); lower the learning rate.")
        optimizer.zero_grad(set_to_none=True)
        loss.backward()
        torch.nn.utils.clip_grad_norm_(model.parameters(), 10.0)
        optimizer.step()
        total += x.shape[0]
        loss_sum += value * x.shape[0]
        on_step(i, steps)
    return loss_sum / max(total, 1)


def train(manifest: Mapping[str, Any], run_dir: Path, weights_dir: Path | None, emit: Emit) -> dict[str, Any]:
    cfg = TrainConfig.parse(manifest["config"])
    entry = CATALOG[cfg.architecture]
    task = manifest.get("task")
    if entry.task != task or task not in ("detection", "instance-segmentation"):
        raise EngineError(TrainErrorCode.INVALID_CONFIGURATION, "The model does not match the project task.")
    masks = task == "instance-segmentation"
    n = len(manifest["classes"])
    root = Path(manifest["project_dir"])
    split: dict[str, list[Mapping[str, Any]]] = {"train": [], "val": [], "test": []}
    for item in manifest["items"]:
        split[item["split"]].append(item)
    has_objects = any(item.get("objects") for item in split["train"])
    if n < 1 or not split["train"] or not split["val"] or not has_objects:
        raise EngineError(TrainErrorCode.DATASET_TOO_SMALL,
                          "Training needs at least 1 class with objects and images in train and val.")

    _seed_all(cfg.seed)
    dev = pick_device(cfg.device)
    state = None
    if cfg.pretrained:
        if weights_dir is None:
            raise EngineError(TrainErrorCode.PRETRAINED_MISSING, "No folder with pretrained weights was given.")
        state = pretrained_state(cfg.architecture, weights_dir)
    model = build_detector({"num_classes": n}, masks, state).to(dev)
    optimizer = make_optimizer(cfg, model)
    scheduler = torch.optim.lr_scheduler.CosineAnnealingLR(optimizer, T_max=cfg.epochs)
    resume = load_resume(manifest, root, model, optimizer, scheduler)
    emit({"event": "started", **device_info(dev), "batch_size": cfg.batch_size, "epochs": cfg.epochs,
          "resumed_from_epoch": resume["epoch"] if resume else None})

    train_ds = ObjectList(split["train"], root, cfg.image_size, masks, True, cfg.augment)
    val_ds = ObjectList(split["val"], root, cfg.image_size, masks, False, cfg.augment)
    stop_file = run_dir / "STOP"
    best_path = run_dir / "best.pt"
    best: tuple[float, float] | None = resume["best"] if resume else None
    best_epoch = resume["best_epoch"] if resume else 0
    stale = resume["stale"] if resume else 0
    batch = resume["batch"] if resume else cfg.batch_size
    stopped_by_user = False
    started = time.monotonic()
    first = resume["epoch"] + 1 if resume else 1
    epoch = first

    def on_step(step: int, steps: int, phase: str, ep: int) -> None:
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

    while epoch <= cfg.epochs:
        t0 = time.monotonic()
        try:
            train_loss = _epoch(model, _loader(train_ds, batch, True, cfg.seed + epoch), dev, optimizer,
                                lambda s, t, e=epoch: on_step(s, t, "train", e))
            report = evaluate(model, val_ds, dev, batch, n, lambda s, t, e=epoch: on_step(s, t, "val", e))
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
                    "The GPU ran out of memory even with a small batch; use CPU or a smaller image size." if gpu else
                    "The computer ran out of memory (RAM) even with a small batch; close other programs or use smaller images."
                )) from None
            batch //= 2
            emit({"event": "oom", "batch_size": batch, "memory": "gpu" if gpu else "ram"})
            continue
        scheduler.step()
        score = (report["map50"], report["map"])
        improved = best is None or score > best
        if improved:
            best, best_epoch, stale = score, epoch, 0
            save_checkpoint(model, epoch, best_path)
        else:
            stale += 1
        save_last(run_dir, model, optimizer, scheduler, epoch,
                  {"best": list(best or ()), "best_epoch": best_epoch, "stale": stale, "batch": batch})
        emit({"event": "epoch", "epoch": epoch, "epochs": cfg.epochs, "train_loss": train_loss,
              "val_map50": report["map50"], "val_map": report["map"], "val_precision": report["precision"],
              "val_recall": report["recall"], "val_f1": report["f1"], "best": improved,
              "seconds": time.monotonic() - t0})
        if stale >= cfg.patience:
            emit({"event": "early_stop", "epoch": epoch, "best_epoch": best_epoch})
            break
        epoch += 1

    if best is None or not best_path.is_file():
        raise EngineError(TrainErrorCode.CANCELLED, "Training was stopped before the first epoch finished; no model was saved.")

    model.load_state_dict(torch.load(best_path, map_location="cpu", weights_only=True)["model_state"])
    model.to(dev)
    if split["test"]:
        test = evaluate(model, ObjectList(split["test"], root, cfg.image_size, masks, False, cfg.augment), dev, batch, n)
        emit({"event": "evaluated", "split": "test", "task": task, **test})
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

