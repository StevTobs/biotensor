"""Worker entry point started by the Vision Forge engine host: one job per process.

    python -m biotensor_engine.cli probe
    python -m biotensor_engine.cli train   --manifest <run>/manifest.json --weights-dir <dir>
    python -m biotensor_engine.cli export  --request <file.json>
    python -m biotensor_engine.cli predict --artifact <dir> --image <file> [--top 5]
    python -m biotensor_engine.cli targets
    python -m biotensor_engine.cli convert --request <file.json>
    python -m biotensor_engine.cli package --request <file.json>
    python -m biotensor_engine.cli verify  --package <file.btpkg> [--trusted-keys <file.json>] [--require-trusted]
    python -m biotensor_engine.cli benchmark [--device auto] [--architecture X] [--image-size 224] [--batch 32]

stdout carries only JSON lines (events and the final result); logs and library noise go to stderr.
Exit code 0 = done, 1 = expected failure (last line is {"event": "error", "code": "BT-ENG-xxxx", ...}),
2 = bad arguments. If the host goes away, writing to stdout fails and the worker ends.
"""

from __future__ import annotations

import argparse
import io
import json
import logging
import os
import sys
from collections.abc import Callable
from pathlib import Path
from typing import Any

MAX_MANIFEST_BYTES = 64 * 1024 * 1024


def _protocol_stream() -> io.TextIOWrapper:
    sys.stdout.flush()
    fd = os.dup(1)
    os.dup2(2, 1)  # native code printing to fd 1 cannot corrupt the protocol
    sys.stdout = sys.stderr
    # Unbuffered: each event reaches the host as it is written. With a buffered fd (8 KB) training progress
    # (~200 B per event) arrived all at once at the end, so the progress bar jumped from 0 to 100 %.
    return io.TextIOWrapper(os.fdopen(fd, "wb", buffering=0), encoding="utf-8", newline="\n", write_through=True)


def _emitter(out: io.TextIOWrapper) -> Callable[[dict[str, Any]], None]:
    def emit(event: dict[str, Any]) -> None:
        out.write(json.dumps(event, ensure_ascii=False, separators=(",", ":"), allow_nan=False) + "\n")

    return emit


def _read_json(path: Path) -> Any:
    if not path.is_file() or path.stat().st_size > MAX_MANIFEST_BYTES:
        raise ValueError(f"{path.name} is missing or too large")
    return json.loads(path.read_text(encoding="utf-8"))


def cmd_probe(_args: argparse.Namespace, emit: Callable[[dict[str, Any]], None]) -> None:
    import torch

    from biotensor_engine import __version__
    from biotensor_engine.models.catalog import CATALOG, DEFAULT_ARCHITECTURE, DEFAULT_BY_TASK, pretrained_status
    from biotensor_engine.train.classification import device_info, pick_device

    weights_dir = Path(_args.weights_dir) if _args.weights_dir else None
    emit(
        {
            "event": "result",
            "engine": __version__,
            "cuda_available": torch.cuda.is_available(),
            **device_info(pick_device("auto")),
            "architectures": [
                {"name": e.name, "task": e.task, "label": e.label, "description": e.description}
                for e in CATALOG.values()
            ],
            "default_architecture": DEFAULT_ARCHITECTURE,
            "default_by_task": DEFAULT_BY_TASK,
            "pretrained": pretrained_status(weights_dir),
        }
    )


def cmd_train(args: argparse.Namespace, emit: Callable[[dict[str, Any]], None]) -> None:
    from biotensor_engine.train.classification import train

    manifest_path = Path(args.manifest)
    manifest = _read_json(manifest_path)
    train(manifest, manifest_path.parent, Path(args.weights_dir) if args.weights_dir else None, emit)


def cmd_export(args: argparse.Namespace, emit: Callable[[dict[str, Any]], None]) -> None:
    from biotensor_engine.export.native import ExportRequest, export_native
    from biotensor_engine.models.catalog import production_registry

    req = _read_json(Path(args.request))
    result = export_native(
        ExportRequest(
            checkpoint=Path(req["checkpoint"]),
            output_dir=Path(req["output_dir"]),
            name=req["name"],
            framework="pytorch",
            task=req["task"],
            architecture=req["architecture"],
            architecture_config={"num_classes": len(req["classes"])},
            input=req["input"],
            classes=req["classes"],
            device="cpu",
        ),
        production_registry(),
    )
    emit({"event": "result", "artifact": result.artifact_dir.name, "report": result.report})


def cmd_targets(args: argparse.Namespace, emit: Callable[[dict[str, Any]], None]) -> None:
    """Deployment formats this computer can convert to (BT-05.01.02-06)."""
    from biotensor_engine.export.backends import available_targets

    emit({"event": "result", "targets": available_targets()})


def cmd_convert(args: argparse.Namespace, emit: Callable[[dict[str, Any]], None]) -> None:
    """Convert a native export to one deployment format (BT-05.01.02-11).

    Request: {"artifact": <native export dir>, "target": "onnx", "precision": "fp32", "device": "cpu",
    "opset": 17, "calibration": [<picture>...], "reference": [<picture>...],
    "accuracy": {"root": <project dir>, "items": [<manifest item>...], "max_drop": 0.01}}
    """
    from biotensor_engine.export.accuracy import AccuracyRequest
    from biotensor_engine.export.convert import ConvertOptions, ConvertRequest, convert
    from biotensor_engine.models.catalog import production_registry

    req = _read_json(Path(args.request))
    acc = req.get("accuracy")
    accuracy = None
    if isinstance(acc, dict):
        accuracy = AccuracyRequest(root=Path(acc["root"]), items=list(acc.get("items", [])),
                                   max_drop=float(acc.get("max_drop", 0.01)))
    emit({"event": "progress", "stage": "converting"})
    result = convert(
        ConvertRequest(
            native_dir=Path(req["artifact"]),
            target=str(req.get("target", "onnx")),
            precision=str(req.get("precision", "fp32")),
            device=str(req.get("device", "cpu")),
            opset=int(req.get("opset", 17)),
            calibration_images=[Path(p) for p in req.get("calibration", [])],
            reference_images=[Path(p) for p in req.get("reference", [])],
        ),
        production_registry(),
        ConvertOptions(accuracy=accuracy),
    )
    emit({"event": "result", "variant": result.variant_dir.name, "report": result.report})


def cmd_package(args: argparse.Namespace, emit: Callable[[dict[str, Any]], None]) -> None:
    """Build a model package from converted models (BT-05.01.12-17).

    Request: {"artifact": <native export dir>, "variants": ["onnx-fp32", ...], "output_dir": <dir>,
    "file_name": "line-a-v1", "name": "...", "version": "1.0.0", "description": "...", "edition": "professional",
    "commercial_use": null, "class_colors": {"0": "#RRGGBB"}, "score_threshold": 0.5, "max_detections": 100,
    "evaluation": {...}, "provenance": {...}, "include_examples": true, "signing_key": <pem path>|null,
    "runtime_requires": []}
    """
    from biotensor_engine.export.package import PackageRequest, build_package
    from biotensor_engine.models.catalog import production_registry

    req = _read_json(Path(args.request))
    emit({"event": "progress", "stage": "packaging"})
    result = build_package(
        PackageRequest(
            native_dir=Path(req["artifact"]),
            variants=list(req.get("variants", [])),
            output_dir=Path(req["output_dir"]),
            file_name=str(req["file_name"]),
            name=str(req.get("name") or req["file_name"]),
            version=str(req.get("version", "1.0.0")),
            description=str(req.get("description", "")),
            edition=str(req.get("edition", "professional")),
            commercial_use=req.get("commercial_use"),
            class_colors={int(k): str(v) for k, v in (req.get("class_colors") or {}).items()},
            score_threshold=float(req.get("score_threshold", 0.5)),
            max_detections=int(req.get("max_detections", 100)),
            evaluation=req.get("evaluation"),
            provenance=req.get("provenance"),
            include_examples=bool(req.get("include_examples", True)),
            signing_key=Path(req["signing_key"]) if req.get("signing_key") else None,
            runtime_requires=list(req.get("runtime_requires", [])),
        ),
        production_registry(),
    )
    m = result.manifest
    emit({"event": "result", "package": result.path.name, "bytes": result.path.stat().st_size, "package_id": m["package_id"],
          "models": [{k: x[k] for k in ("path", "format", "precision")} for x in m["models"]], "signed": "signature" in m})


def cmd_verify(args: argparse.Namespace, emit: Callable[[dict[str, Any]], None]) -> None:
    """Check a .btpkg the way Vision Runtime does (BT-05.01.17)."""
    from biotensor_engine.export.package import verify_package

    keys = _read_json(Path(args.trusted_keys)) if args.trusted_keys else {}
    emit({"event": "result", **verify_package(Path(args.package), keys, args.require_trusted)})


def cmd_predict(args: argparse.Namespace, emit: Callable[[dict[str, Any]], None]) -> None:
    import torch

    from biotensor_engine.export.native import load_native
    from biotensor_engine.models.catalog import production_registry
    from biotensor_engine.train.classification import open_rgb

    native = load_native(Path(args.artifact), production_registry(), device="cpu")
    d = native.descriptor
    inp = d["input"]
    image = open_rgb(Path(args.image))
    from torchvision.transforms import v2

    norm = inp["normalize"]
    prep = v2.Compose(
        [
            v2.PILToTensor(),
            v2.Resize((inp["height"], inp["width"]), antialias=True),
            v2.ToDtype(torch.float32),
            v2.Lambda(lambda t: t * norm["scale"]),
            v2.Normalize(norm["mean"], norm["std"]),
        ]
    )
    x = prep(image).unsqueeze(0)
    names = {c["id"]: c["name"] for c in d["classes"]}
    if d.get("task") in ("detection", "instance-segmentation"):
        from biotensor_engine.models.detection import unpack

        with torch.inference_mode():
            out = native.model(x)
        sx, sy = image.width / inp["width"], image.height / inp["height"]
        dets = []
        found = unpack(out, 0, inp["height"], inp["width"], args.threshold)[: args.max_objects]
        for q, det in zip(_kept(out, args.threshold), found, strict=False):
            x0, y0, bw, bh = det["box"]
            obj: dict[str, Any] = {"class_id": det["class_index"], "name": names.get(det["class_index"], "?"),
                                   "score": det["score"], "box": [round(x0 * sx, 1), round(y0 * sy, 1),
                                                                  round(bw * sx, 1), round(bh * sy, 1)]}
            # B-07: Instance Segmentation also returns the model's own mask, in the tested picture's pixels
            mask = _object_mask(out, q, image.width, image.height)
            if mask is not None:
                obj["mask"] = mask
            dets.append(obj)
        emit({"event": "result", "task": d["task"], "width": image.width, "height": image.height,
              "detections": dets, "predictions": [
                  {"class_id": k["class_id"], "name": k["name"], "score": k["score"]} for k in dets[: args.top]]})
        return
    with torch.inference_mode():
        probs = native.model(x)["logits"].softmax(1)[0]
    top = probs.topk(min(args.top, probs.numel()))
    emit(
        {
            "event": "result",
            "predictions": [
                {"class_id": int(i), "name": names[int(i)], "score": float(p)}
                for p, i in zip(top.values.tolist(), top.indices.tolist(), strict=True)
            ],
        }
    )


def _object_mask(out: Any, q: int, width: int, height: int) -> dict[str, Any] | None:
    """The mask the model predicted for query ``q`` (``pred_masks`` covers the whole resized input), scaled to the
    picture and run-length encoded; None for models without masks or an empty mask. Never made from the box."""
    if "pred_masks" not in out:
        return None
    import torch.nn.functional as F

    m = F.interpolate(out["pred_masks"][0, q][None, None].float(), size=(height, width), mode="bilinear",
                      align_corners=False)[0, 0] > 0.5
    return _rle(m.cpu().numpy()) if bool(m.any()) else None


def _rle(mask: Any) -> dict[str, Any]:
    """Row-major run lengths of a bool [h, w] array, first run is background (the Forge annotation format)."""
    import numpy as np

    flat = np.asarray(mask, dtype=np.uint8).reshape(-1)
    change = np.flatnonzero(np.diff(flat)) + 1
    edges = np.concatenate(([0], change, [flat.size]))
    counts = np.diff(edges).tolist()
    if flat.size and flat[0] == 1:
        counts = [0, *counts]
    return {"size": [int(mask.shape[0]), int(mask.shape[1])], "counts": [int(c) for c in counts]}


def cmd_label(args: argparse.Namespace, emit: Callable[[dict[str, Any]], None]) -> None:
    """BT-04.04.12 / .14 / .15: suggest annotations for many pictures with an exported model.

    Reads ``--list`` (JSON ``[{"id": int, "path": str}]``) and writes ``--out`` (JSON, one entry per picture);
    progress events go to stdout. Pictures that cannot be read are reported, not fatal.
    """
    import torch
    from torchvision.transforms import v2

    from biotensor_engine.export.native import load_native
    from biotensor_engine.models.catalog import production_registry
    from biotensor_engine.train.classification import open_rgb

    items = json.loads(Path(args.list).read_text(encoding="utf-8"))
    device = "cuda" if args.device != "cpu" and torch.cuda.is_available() else "cpu"
    native = load_native(Path(args.artifact), production_registry(), device=device)
    d = native.descriptor
    inp = d["input"]
    norm = inp["normalize"]
    prep = v2.Compose([v2.PILToTensor(), v2.Resize((inp["height"], inp["width"]), antialias=True),
                       v2.ToDtype(torch.float32), v2.Lambda(lambda t: t * norm["scale"]),
                       v2.Normalize(norm["mean"], norm["std"])])
    names = {c["id"]: c["name"] for c in d["classes"]}
    shapes_task = d.get("task") in ("detection", "instance-segmentation")
    results: list[dict[str, Any]] = []
    for n, item in enumerate(items):
        entry: dict[str, Any] = {"id": item["id"]}
        try:
            image = open_rgb(Path(item["path"]))
        except Exception:  # noqa: BLE001 (any unreadable picture is skipped and reported)
            entry["error"] = "unreadable"
            results.append(entry)
            continue
        x = prep(image).unsqueeze(0).to(device)
        with torch.inference_mode():
            out = native.model(x)
        if shapes_task:
            from biotensor_engine.models.detection import unpack

            sx, sy = image.width / inp["width"], image.height / inp["height"]
            objs = []
            dets = unpack(out, 0, inp["height"], inp["width"], args.threshold)[: args.max_objects]
            for q, det in zip(_kept(out, args.threshold), dets, strict=False):
                x0, y0, bw, bh = det["box"]
                obj: dict[str, Any] = {"class": names.get(det["class_index"]), "score": round(det["score"], 4),
                                       "box": [round(x0 * sx, 1), round(y0 * sy, 1), round(bw * sx, 1),
                                               round(bh * sy, 1)]}
                mask = _object_mask(out, q, image.width, image.height)
                if mask is not None:
                    obj["mask"] = mask
                objs.append(obj)
            entry["objects"] = objs
        else:
            probs = out["logits"].softmax(1)[0]
            score, idx = probs.max(0)
            entry["label"] = {"class": names.get(int(idx)), "score": round(float(score), 4)}
        results.append(entry)
        emit({"event": "progress", "done": n + 1, "total": len(items)})
    Path(args.out).write_text(json.dumps({"task": d.get("task"), "results": results}), encoding="utf-8")
    emit({"event": "result", "images": len(results)})


def cmd_coco_label(args: argparse.Namespace, emit: Callable[[dict[str, Any]], None]) -> None:
    """BT-04.04.12: suggest boxes with the ready-made COCO detector for Classes that match a COCO name."""
    from biotensor_engine.coco_label import cmd

    cmd(args, emit)


def cmd_speed(args: argparse.Namespace, emit: Callable[[dict[str, Any]], None]) -> None:
    """BT-04.06.13: time one picture through an exported model (batch 1, after warm-up) on CPU or GPU."""
    import statistics
    import time

    import torch

    from biotensor_engine.export.native import load_native
    from biotensor_engine.models.catalog import production_registry

    device = "cuda" if args.device != "cpu" and torch.cuda.is_available() else "cpu"
    native = load_native(Path(args.artifact), production_registry(), device=device)
    inp = native.descriptor["input"]
    x = torch.rand(1, 3, inp["height"], inp["width"], device=device)

    def once() -> float:
        start = time.perf_counter()
        with torch.inference_mode():
            native.model(x)
        if device == "cuda":
            torch.cuda.synchronize()
        return (time.perf_counter() - start) * 1000.0

    for _ in range(3):
        once()
    times: list[float] = []
    deadline = time.perf_counter() + args.seconds
    while len(times) < 5 or (time.perf_counter() < deadline and len(times) < 500):
        times.append(once())
    times.sort()
    mean = statistics.fmean(times)
    emit({"event": "result", "device": device,
          "device_name": torch.cuda.get_device_name(0) if device == "cuda" else "CPU",
          "input": [inp["height"], inp["width"]], "runs": len(times), "mean_ms": round(mean, 2),
          "p50_ms": round(times[len(times) // 2], 2), "p95_ms": round(times[min(len(times) - 1, int(len(times) * 0.95))], 2),
          "fps": round(1000.0 / mean, 1) if mean > 0 else None})


def _kept(out: Any, threshold: float) -> list[int]:
    """Query indices in the same order as ``unpack`` (best first), to find each detection's mask."""
    probs = out["pred_logits"][0].softmax(-1)
    scores, _ = probs[:, :-1].max(-1)
    keep = (scores >= threshold).nonzero().flatten().tolist()
    return sorted(keep, key=lambda k: -float(scores[k]))


def cmd_benchmark(args: argparse.Namespace, emit: Callable[[dict[str, Any]], None]) -> None:
    from biotensor_engine.benchmark import run_benchmark

    result = run_benchmark(args.device, args.architecture, args.image_size, args.batch, args.seconds, emit)
    emit({"event": "result", **result})


def main(argv: list[str] | None = None) -> int:
    logging.basicConfig(stream=sys.stderr, level=logging.WARNING)
    parser = argparse.ArgumentParser(prog="biotensor-engine")
    sub = parser.add_subparsers(dest="cmd", required=True)
    p = sub.add_parser("probe")
    p.add_argument("--weights-dir")
    p = sub.add_parser("train")
    p.add_argument("--manifest", required=True)
    p.add_argument("--weights-dir")
    p = sub.add_parser("export")
    p.add_argument("--request", required=True)
    sub.add_parser("targets")
    p = sub.add_parser("package")
    p.add_argument("--request", required=True)
    p = sub.add_parser("verify")
    p.add_argument("--package", required=True)
    p.add_argument("--trusted-keys")
    p.add_argument("--require-trusted", action="store_true")
    p = sub.add_parser("convert")
    p.add_argument("--request", required=True)
    p = sub.add_parser("predict")
    p.add_argument("--artifact", required=True)
    p.add_argument("--image", required=True)
    p.add_argument("--top", type=int, default=5)
    p.add_argument("--threshold", type=float, default=0.5)
    p.add_argument("--max-objects", type=int, default=100)
    p = sub.add_parser("label")
    p.add_argument("--artifact", required=True)
    p.add_argument("--list", required=True)
    p.add_argument("--out", required=True)
    p.add_argument("--threshold", type=float, default=0.5)
    p.add_argument("--max-objects", type=int, default=100)
    p.add_argument("--device", choices=["auto", "cuda", "cpu"], default="auto")
    p = sub.add_parser("coco-label")
    p.add_argument("--weights", required=True)
    p.add_argument("--sha256", required=True)
    p.add_argument("--map", required=True)
    p.add_argument("--list", required=True)
    p.add_argument("--out", required=True)
    p.add_argument("--threshold", type=float, default=0.5)
    p.add_argument("--max-objects", type=int, default=100)
    p.add_argument("--device", choices=["auto", "cuda", "cpu"], default="auto")
    p = sub.add_parser("speed")
    p.add_argument("--artifact", required=True)
    p.add_argument("--device", choices=["auto", "cuda", "cpu"], default="auto")
    p.add_argument("--seconds", type=float, default=3.0)
    p = sub.add_parser("benchmark")
    p.add_argument("--device", choices=["auto", "cuda", "cpu"], default="auto")
    p.add_argument("--architecture", default="mobilenet_v3_large")
    p.add_argument("--image-size", type=int, default=224)
    p.add_argument("--batch", type=int, default=32)
    p.add_argument("--seconds", type=float, default=4.0)
    args = parser.parse_args(argv)

    emit = _emitter(_protocol_stream())
    commands = {"probe": cmd_probe, "train": cmd_train, "export": cmd_export, "predict": cmd_predict,
                "targets": cmd_targets, "convert": cmd_convert, "package": cmd_package, "verify": cmd_verify,
                "label": cmd_label, "coco-label": cmd_coco_label, "speed": cmd_speed, "benchmark": cmd_benchmark}
    from biotensor_engine.errors import EngineError, TrainErrorCode

    try:
        commands[args.cmd](args, emit)
    except EngineError as e:
        error: dict[str, Any] = {"event": "error", "code": e.code.value, "message": e.message}
        if e.report is not None:  # failed checks, so the user sees why (no paths inside)
            error["report"] = e.report
        emit(error)
        return 1
    except (BrokenPipeError, KeyboardInterrupt):
        return 1
    except Exception as e:  # last resort: report a stable code, details only in the log
        logging.getLogger("biotensor_engine.cli").exception("worker failed")
        try:
            message = f"Unexpected engine error ({type(e).__name__})."
            emit({"event": "error", "code": TrainErrorCode.INTERNAL.value, "message": message})
        except BrokenPipeError:
            pass
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
