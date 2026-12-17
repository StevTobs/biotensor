"""Convert a native export (BT-05.01.01) into deployment formats: BT-05.01.02 onwards.

    native export (model.safetensors + native.json, already verified)
      → traceable graph → ONNX (always the first step)
      → target backend (ONNX itself, OpenVINO, TensorRT, TFLite, ...) at the requested precision
      → compatibility check of the converted file (BT-05.01.10)
      → load it with the target's own runtime and run reference inputs
      → compare decisions with the native PyTorch model (BT-05.01.11 measures accuracy when labels exist)
      → convert.json + convert_report.json → atomic publish

Output: ``<native export>/converted/<target>-<precision>[-<hw>]/``. Nothing is published unless every check
passed; a failed conversion leaves no files behind. Conversion runs only on this computer: no model,
picture or report is sent anywhere.
"""

from __future__ import annotations

import json
import logging
import os
import platform
import shutil
import sys
import tempfile
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import numpy as np
import torch
from torch import nn

from biotensor_engine import __version__
from biotensor_engine.errors import ConvertErrorCode, EngineError, ExportErrorCode
from biotensor_engine.export.consistency import ConversionTolerance, compare_converted
from biotensor_engine.export.native import (
    WEIGHTS_FILE,
    NativeModel,
    _fsync_file,
    _now,
    _sha256,
    load_native,
    make_reference_inputs,
    validate_name,
)
from biotensor_engine.models import TASK_OUTPUTS, ArchitectureRegistry

log = logging.getLogger("biotensor_engine.export.convert")

CONVERTED_DIR = "converted"
DESCRIPTOR_FILE = "convert.json"
REPORT_FILE = "convert_report.json"
CONVERT_FORMAT = "biotensor-converted"
CONVERT_FORMAT_VERSION = "1.0"
INPUT_NAME = "images"
DEFAULT_OPSET = 17
GIB = 1024**3
MAX_REFERENCE_IMAGES = 64
STRUCTURE_CHECKS = {"output_keys_match", "output_shapes_match", "outputs_finite"}

Runner = Callable[[np.ndarray], dict[str, np.ndarray]]


def _err(code: ConvertErrorCode | ExportErrorCode, message: str) -> EngineError:
    return EngineError(code, message)


# ----------------------------------------------------------------------------------------------- requests


@dataclass(frozen=True)
class ConvertRequest:
    native_dir: Path
    target: str = "onnx"  # onnx | openvino | tensorrt | tflite | hailo-hef
    precision: str = "fp32"  # fp32 | fp16 | int8
    device: str = "cpu"  # where the converted model is checked: cpu | cuda
    opset: int = DEFAULT_OPSET
    calibration_images: Sequence[Path] = ()  # INT8: pictures like the ones the model will see
    reference_images: Sequence[Path] = ()  # compared with the native model in addition to synthetic inputs


@dataclass(frozen=True)
class ConvertOptions:
    synthetic_inputs: int = 4
    seed: int = 7  # differs from the trace input, so a graph that froze trace-time values is caught
    score_threshold: float = 0.25
    tolerance: ConversionTolerance | None = None  # None = the measured default of the precision
    max_artifact_bytes: int = 4 * GIB
    accuracy: Any = None  # BT-05.01.11: accuracy.AccuracyRequest (labelled pictures) or None
    optimize: bool = True  # BT-05.01.08: graph optimization where the target supports it
    speed_runs: int = 10  # BT-05.01.08: timed runs (batch 1) of the native and the converted model; 0 = skip


@dataclass(frozen=True)
class ConvertResult:
    variant_dir: Path
    report: dict[str, Any]


@dataclass
class BuildContext:
    """What a backend gets: the verified native model, the ONNX graph made from it and a staging folder."""

    native: NativeModel
    task: str
    input_cfg: Mapping[str, Any]
    precision: str
    device: torch.device
    staging: Path
    work: Path  # scratch folder inside staging, removed before publishing
    onnx_path: Path  # fp32 ONNX traced from the native model (in work/, removed before publishing)
    batch: int | None  # None = dynamic batch
    opset: int
    calibration: np.ndarray | None  # preprocessed calibration batch [N, C, H, W] for INT8
    info: dict[str, Any] = field(default_factory=dict)
    optimize: bool = True


def tolerance_for(precision: str) -> ConversionTolerance:
    """Measured defaults per precision (see docs/MODEL_CONVERSION.md §Tolerance)."""
    if precision == "fp32":
        return ConversionTolerance()
    if precision == "fp16":
        # FP16 keeps ~3 decimal digits: scores move by up to ~1e-3; boxes by ~1e-3 of the image.
        return ConversionTolerance(prob_atol=2e-2, box_atol=1e-2, min_mask_iou=0.9, min_class_agreement=1.0)
    # INT8 changes the model itself; agreement is judged on decisions and on BT-05.01.11 accuracy.
    return ConversionTolerance(prob_atol=0.1, box_atol=0.05, min_mask_iou=0.7, min_class_agreement=0.9)


# ----------------------------------------------------------------------------------------------- helpers


def _exportable(model: nn.Module) -> tuple[nn.Module, int | None, bool]:
    """(module to trace, fixed batch size or None, pred_masks are probabilities)."""
    make = getattr(model, "export_module", None)
    module = make() if callable(make) else model
    batch = getattr(model, "export_batch_size", None)
    return module.eval(), batch, bool(getattr(model, "mask_is_probability", False))


def export_onnx(model: nn.Module, task: str, input_cfg: Mapping[str, Any], path: Path, opset: int, seed: int = 0) -> int | None:
    """Trace ``model`` to an FP32 ONNX file; returns the fixed batch size (None = dynamic)."""
    module, batch, _ = _exportable(model)
    export_onnx_module(module, task, input_cfg, path, opset, batch, seed)
    return batch


def export_onnx_module(
    module: nn.Module, task: str, input_cfg: Mapping[str, Any], path: Path, opset: int, batch: int | None, seed: int = 0
) -> None:
    """Trace an export module to ONNX.

    The TorchScript-based exporter is used: torch.export (dynamo) cannot handle the R-CNN post-processing
    of BT-04's detectors yet (measured with torch 2.14). Outputs are named after TASK_OUTPUTS.
    """
    import warnings

    x = make_reference_inputs(input_cfg, batch or 1, seed=seed)
    outputs = list(TASK_OUTPUTS[task])
    axes = None if batch else {INPUT_NAME: {0: "batch"}, **{k: {0: "batch"} for k in outputs}}
    with warnings.catch_warnings(), torch.no_grad():
        warnings.simplefilter("ignore")  # tracer warnings about Python values are expected; outputs are checked later
        torch.onnx.export(
            module.eval(),
            (x,),
            str(path),
            dynamo=False,
            opset_version=opset,
            input_names=[INPUT_NAME],
            output_names=outputs,
            dynamic_axes=axes,
            do_constant_folding=True,
        )


def preprocess_images(paths: Sequence[Path], input_cfg: Mapping[str, Any]) -> torch.Tensor:
    """Pictures → model input, with the same rules as the manifest (resize stretch, scale, mean / std)."""
    from PIL import Image, UnidentifiedImageError

    h, w, c = input_cfg["height"], input_cfg["width"], input_cfg["channels"]
    norm = input_cfg["normalize"]
    mean = torch.tensor(norm["mean"], dtype=torch.float32).view(-1, 1, 1)
    std = torch.tensor(norm["std"], dtype=torch.float32).view(-1, 1, 1)
    out = []
    for p in paths:
        try:
            with Image.open(p) as im:
                im.draft("RGB", (w * 2, h * 2))
                mode = "L" if c == 1 else "RGB"
                im = im.convert(mode).resize((w, h), Image.Resampling.BILINEAR)
                arr = np.asarray(im, dtype=np.float32)
        except (OSError, UnidentifiedImageError, ValueError):
            raise _err(ConvertErrorCode.CALIBRATION_INVALID, f"Picture '{Path(p).name}' could not be read.") from None
        t = torch.from_numpy(arr.copy())
        t = t.unsqueeze(0) if t.ndim == 2 else t.permute(2, 0, 1)
        if input_cfg.get("color_order") == "BGR":
            t = t.flip(0)
        out.append((t * norm["scale"] - mean) / std)
    x = torch.stack(out) if out else torch.empty((0, c, h, w))
    if input_cfg["layout"] == "NHWC":
        x = x.permute(0, 2, 3, 1).contiguous()
    return x


def _native_outputs(native: NativeModel, task: str, x: torch.Tensor, batch: int | None) -> dict[str, torch.Tensor]:
    model = native.model.to("cpu").eval()
    step = batch or max(1, x.shape[0])
    parts: list[dict[str, torch.Tensor]] = []
    with torch.inference_mode():
        for i in range(0, x.shape[0], step):
            out = model(x[i : i + step])
            parts.append({k: out[k].detach().float().cpu() for k in TASK_OUTPUTS[task]})
    return {k: torch.cat([p[k] for p in parts]) for k in TASK_OUTPUTS[task]}


def run_converted(runner: Runner, task: str, x: torch.Tensor, batch: int | None) -> dict[str, torch.Tensor]:
    step = batch or max(1, x.shape[0])
    parts = [runner(x[i : i + step].numpy()) for i in range(0, x.shape[0], step)]
    return {k: torch.cat([torch.from_numpy(np.asarray(p[k], dtype=np.float32)) for p in parts]) for k in TASK_OUTPUTS[task]}


def _speed(
    native: NativeModel, runner: Runner, task: str, x1: torch.Tensor, batch: int | None, dev: torch.device, runs: int
) -> dict[str, Any]:
    """BT-05.01.08: median latency of one picture, native PyTorch (CPU) vs the converted model (its device).

    Informational: it shows what the conversion gains on this computer; the customer's hardware may differ."""
    import statistics
    import time

    def median_ms(fn: Callable[[], Any]) -> float:
        fn()  # warm-up (first-run allocations, kernel selection)
        times = []
        for _ in range(runs):
            t0 = time.perf_counter()
            fn()
            times.append((time.perf_counter() - t0) * 1000)
        return round(statistics.median(times), 3)

    native_ms = median_ms(lambda: _native_outputs(native, task, x1, batch))
    converted_ms = median_ms(lambda: run_converted(runner, task, x1, batch))
    return {
        "batch": 1,
        "runs": runs,
        "native_device": "cpu",
        "converted_device": str(dev),
        "native_ms": native_ms,
        "converted_ms": converted_ms,
        "speedup": round(native_ms / converted_ms, 2) if converted_ms > 0 else None,
    }


def variant_name(target: str, precision: str, hw: str | None = None) -> str:
    return f"{target}-{precision}" + (f"-{hw}" if hw else "")


# ----------------------------------------------------------------------------------------------- convert


def convert(request: ConvertRequest, registry: ArchitectureRegistry, options: ConvertOptions | None = None) -> ConvertResult:
    """Convert, verify and publish one deployment format of a native export; raises EngineError on failure."""
    from biotensor_engine.export.backends import get_backend

    opts = options or ConvertOptions()
    native_dir = Path(request.native_dir)
    backend = get_backend(request.target)
    if request.precision not in backend.precisions:
        raise _err(
            ConvertErrorCode.UNSUPPORTED_TARGET,
            f"{backend.label} supports {', '.join(backend.precisions)}; {request.precision} was requested.",
        )
    missing = backend.missing()
    if missing:
        raise _err(ConvertErrorCode.TOOLCHAIN_MISSING, missing)
    if not isinstance(request.opset, int) or not 13 <= request.opset <= 21:
        raise _err(ExportErrorCode.INVALID_CONFIGURATION, "ONNX opset must be between 13 and 21.")
    from biotensor_engine.export.native import resolve_device

    dev = resolve_device(request.device)
    if dev.type == "cuda" and not backend.supports_cuda:
        raise _err(ConvertErrorCode.UNSUPPORTED_TARGET, f"{backend.label} is checked on CPU only.")
    if request.precision == "int8" and backend.needs_calibration and not request.calibration_images:
        raise _err(ConvertErrorCode.CALIBRATION_INVALID, "INT8 needs calibration pictures (at least 8).")
    if request.precision != "fp32" and opts.accuracy is None:
        # FP16 / INT8 change the numbers enough that detectors keep a different set of low-score detections
        # (measured): they are accepted on accuracy after conversion (BT-05.01.11), not on closeness to FP32.
        raise _err(
            ConvertErrorCode.CALIBRATION_INVALID,
            f"{request.precision.upper()} needs labelled test pictures to measure accuracy after conversion.",
        )
    if len(request.reference_images) > MAX_REFERENCE_IMAGES:
        raise _err(ExportErrorCode.INVALID_CONFIGURATION, f"At most {MAX_REFERENCE_IMAGES} reference pictures.")

    native = load_native(native_dir, registry, device="cpu")  # hash-checked; raises 40xx if damaged
    desc = native.descriptor
    task, input_cfg = desc["task"], desc["input"]
    hw = backend.hardware_tag(dev, task)
    variant = variant_name(request.target, request.precision, hw)
    validate_name(variant)
    out_root = native_dir / CONVERTED_DIR
    final_dir = out_root / variant
    if final_dir.exists():
        raise _err(ExportErrorCode.OUTPUT_EXISTS, f"'{variant}' already exists for this model; nothing was replaced.")
    try:
        out_root.mkdir(exist_ok=True)
        staging = Path(tempfile.mkdtemp(prefix=f".{variant}.convert-", dir=out_root))
    except PermissionError:
        raise _err(ExportErrorCode.PERMISSION_DENIED, "No permission to write next to the model.") from None
    except OSError:
        raise _err(ExportErrorCode.WRITE_FAILED, "Could not create a working folder next to the model.") from None

    published = False
    try:
        work = staging / ".work"
        work.mkdir()
        tol = opts.tolerance or tolerance_for(request.precision)
        _, batch, mask_prob = _exportable(native.model)

        calibration = None
        if request.precision == "int8" and backend.needs_calibration:
            cal = preprocess_images(list(request.calibration_images), input_cfg)
            if cal.shape[0] < 8:
                raise _err(ConvertErrorCode.CALIBRATION_INVALID, "INT8 needs at least 8 calibration pictures.")
            calibration = cal.numpy()

        onnx_path = work / "model.fp32.onnx"
        try:
            batch = export_onnx(native.model, task, input_cfg, onnx_path, request.opset)
        except EngineError:
            raise
        except Exception as e:  # exporter errors are many and internal; keep the type only
            raise _err(
                ConvertErrorCode.CONVERSION_FAILED, f"The model could not be traced to ONNX ({type(e).__name__})."
            ) from None

        ctx = BuildContext(
            native=native,
            task=task,
            input_cfg=input_cfg,
            precision=request.precision,
            device=dev,
            staging=staging,
            work=work,
            onnx_path=onnx_path,
            batch=batch,
            opset=request.opset,
            calibration=calibration,
            optimize=opts.optimize,
        )
        try:
            artifact = backend.build(ctx)
        except EngineError:
            raise
        except Exception as e:
            raise _err(ConvertErrorCode.CONVERSION_FAILED, f"{backend.label} conversion failed ({type(e).__name__}).") from None
        shutil.rmtree(work, ignore_errors=True)

        files = backend.files(staging, artifact)
        total = sum(f.stat().st_size for f in files)
        if total > opts.max_artifact_bytes:
            raise _err(ExportErrorCode.FILE_TOO_LARGE, f"The converted model is larger than {opts.max_artifact_bytes} bytes.")

        # BT-05.01.10: compatibility of the converted file with its runtime
        compat = backend.check(ctx, artifact)

        # reference inputs: synthetic (shape / graph check) + real pictures when given (decisions)
        xs = [make_reference_inputs(input_cfg, opts.synthetic_inputs, seed=opts.seed)]
        if request.reference_images:
            xs.append(preprocess_images(list(request.reference_images), input_cfg))
        x = torch.cat(xs)
        reference = _native_outputs(native, task, x, batch)
        try:
            runner = backend.runner(artifact, dev)
            first = run_converted(runner, task, x, batch)
            second = run_converted(runner, task, x, batch)
        except EngineError:
            raise
        except Exception as e:
            raise _err(ConvertErrorCode.CONVERSION_FAILED, f"The converted model could not run ({type(e).__name__}).") from None

        performance = _speed(native, runner, task, x[:1], batch, dev, opts.speed_runs) if opts.speed_runs > 0 else None
        decisions = compare_converted(task, reference, first, tol, opts.score_threshold, mask_is_probability=mask_prob)
        if request.precision != "fp32":
            for c in decisions:
                if c["name"] not in STRUCTURE_CHECKS:
                    c["informational"] = True  # reported; reduced precision is judged by accuracy_within_limit
        checks: list[dict[str, Any]] = [
            *compat,
            *decisions,
            *compare_converted(
                task, first, second, ConversionTolerance(), opts.score_threshold, mask_is_probability=mask_prob, prefix="repeat."
            ),
        ]
        weights_after = _sha256(native_dir / WEIGHTS_FILE)
        checks.append({"name": "native_weights_unchanged", "passed": weights_after == desc["weights"]["sha256"]})

        accuracy = None
        if opts.accuracy is not None:
            from biotensor_engine.export.accuracy import measure_accuracy

            accuracy = measure_accuracy(opts.accuracy, native, runner, batch, mask_prob)
            checks.append(accuracy["check"])

        passed = all(c["passed"] for c in checks if not c.get("informational"))
        file_info = [{"file": f.relative_to(staging).as_posix(), "bytes": f.stat().st_size, "sha256": _sha256(f)} for f in files]
        descriptor = {
            "format": CONVERT_FORMAT,
            "format_version": CONVERT_FORMAT_VERSION,
            "target": backend.target,
            "precision": request.precision,
            "hardware": hw,
            "file": artifact.relative_to(staging).as_posix(),
            "files": file_info,
            "task": task,
            "input": input_cfg,
            "input_name": INPUT_NAME,
            "outputs": list(TASK_OUTPUTS[task]),
            "batch": batch,
            "mask_is_probability": mask_prob,
            "classes": desc["classes"],
            "source_native": {
                "name": native_dir.name,
                "weights_sha256": desc["weights"]["sha256"],
                "architecture": desc["architecture"]["name"],
            },
            "toolchain": backend.toolchain(),
            "created_at": _now(),
            **ctx.info,
        }
        report: dict[str, Any] = {
            "report_version": 1,
            "step": backend.step,
            "status": "passed" if passed else "failed",
            "created_at": descriptor["created_at"],
            "variant": variant,
            "target": backend.target,
            "precision": request.precision,
            "files": file_info,
            "source_native": descriptor["source_native"],
            "environment": {
                "engine": __version__,
                "python": platform.python_version(),
                "os": f"{platform.system()} {platform.release()}",
                "pytorch": torch.__version__,
                "device": str(dev),
                "toolchain": descriptor["toolchain"],
            },
            "reference_inference": {
                "synthetic_inputs": opts.synthetic_inputs,
                "seed": opts.seed,
                "pictures": len(request.reference_images),
                "shape": list(x.shape),
                "score_threshold": opts.score_threshold,
                "tolerance": tol.as_dict(),
            },
            "accuracy": accuracy and {k: v for k, v in accuracy.items() if k != "check"},
            "performance": performance,
            "checks": checks,
        }
        if not passed:
            failed = [c["name"] for c in checks if not c["passed"] and not c.get("informational")]
            code = (
                ConvertErrorCode.ACCURACY_DROP
                if failed == ["accuracy_within_limit"]
                else (
                    ConvertErrorCode.INCOMPATIBLE_MODEL
                    if all(n.startswith("compat.") for n in failed)
                    else ConvertErrorCode.CONSISTENCY_FAILED
                )
            )
            raise EngineError(
                code, f"The converted model did not pass ({', '.join(failed[:5])}); nothing was saved.", report=report
            )

        # release the converted model before publishing: runtimes that map their model file keep it locked on
        # Windows, and the staging folder could not be renamed
        runner = first = second = None  # noqa: F841
        import gc

        gc.collect()
        for name, data in ((DESCRIPTOR_FILE, descriptor), (REPORT_FILE, report)):
            path = staging / name
            path.write_text(json.dumps(data, indent=2, ensure_ascii=False), encoding="utf-8")
            _fsync_file(path)
        if final_dir.exists():
            raise _err(ExportErrorCode.OUTPUT_EXISTS, f"'{variant}' was created by someone else meanwhile; nothing was replaced.")
        try:
            os.rename(staging, final_dir)
        except OSError:
            raise _err(ExportErrorCode.WRITE_FAILED, f"Could not move '{variant}' into place.") from None
        published = True
        log.info("convert.done", extra={"event": "convert_done", "variant": variant})
        return ConvertResult(variant_dir=final_dir, report=report)
    except OSError as e:
        import errno

        if e.errno == errno.ENOSPC:
            raise _err(ExportErrorCode.INSUFFICIENT_DISK_SPACE, "The disk is full; nothing was saved.") from None
        if isinstance(e, PermissionError):
            raise _err(ExportErrorCode.PERMISSION_DENIED, "No permission to write the converted model.") from None
        raise _err(ExportErrorCode.WRITE_FAILED, "Writing the converted model failed; nothing was saved.") from None
    finally:
        if not published:
            shutil.rmtree(staging, ignore_errors=True)
            exc = sys.exc_info()[1]
            if exc is not None:
                code = exc.code.value if isinstance(exc, EngineError) else type(exc).__name__
                log.warning("convert.failed", extra={"event": "convert_failed", "variant": variant, "code": code})


def list_converted(native_dir: Path) -> list[dict[str, Any]]:
    """Published conversions of a native export (descriptor summary only)."""
    root = Path(native_dir) / CONVERTED_DIR
    out: list[dict[str, Any]] = []
    if not root.is_dir():
        return out
    for d in sorted(root.iterdir()):
        f = d / DESCRIPTOR_FILE
        if d.name.startswith(".") or not f.is_file() or f.stat().st_size > 1024 * 1024:
            continue
        try:
            info = json.loads(f.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        if isinstance(info, dict) and info.get("format") == CONVERT_FORMAT:
            out.append(
                {
                    "variant": d.name,
                    "target": info.get("target"),
                    "precision": info.get("precision"),
                    "hardware": info.get("hardware"),
                    "files": info.get("files"),
                    "created_at": info.get("created_at"),
                }
            )
    return out
