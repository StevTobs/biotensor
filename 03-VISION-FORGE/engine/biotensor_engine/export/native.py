"""Native model export (BT-05.01.01): PyTorch weights as safetensors + a minimal JSON descriptor.

Pipeline: validate request -> read checkpoint (weights-only) -> build the registered
architecture -> prepare (eval) -> write artifact to a private staging folder -> reload it
with the same loader the next steps use -> reference inference on both models -> compare
-> publish the folder with one rename. Nothing is published unless the reload and the
comparison pass, and the source checkpoint is only ever opened for reading.

Artifact layout (format "biotensor-native" 1.0):
    <name>/model.safetensors   tensors only; no pickle, no code
    <name>/native.json         what is needed to rebuild the model and feed it
    <name>/export_report.json  validation evidence
"""

from __future__ import annotations

import hashlib
import json
import logging
import math
import os
import platform
import re
import shutil
import sys
import tempfile
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import safetensors
import torch
from safetensors import SafetensorError
from safetensors.torch import load_file, save_file
from torch import nn

from biotensor_engine import __version__
from biotensor_engine.errors import EngineError, ExportErrorCode
from biotensor_engine.export.consistency import Tolerance, compare_outputs
from biotensor_engine.models.registry import TASK_OUTPUTS, TASKS, ArchitectureRegistry, ArchitectureSpec

log = logging.getLogger("biotensor_engine.export")

NATIVE_FORMAT = "biotensor-native"
NATIVE_FORMAT_VERSION = "1.0"
SUPPORTED_FRAMEWORK = "pytorch"
WEIGHTS_FILE = "model.safetensors"
DESCRIPTOR_FILE = "native.json"
REPORT_FILE = "export_report.json"
STEP_CODE = "BT-05.01.01"

GIB = 1024**3
MAX_DESCRIPTOR_BYTES = 1024 * 1024
MAX_CONFIG_BYTES = 16 * 1024
DISK_MARGIN_BYTES = 16 * 1024 * 1024

_NAME_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$")
_WINDOWS_RESERVED = {"CON", "PRN", "AUX", "NUL", *(f"COM{i}" for i in range(1, 10)), *(f"LPT{i}" for i in range(1, 10))}
_ZIP_MAGIC = b"PK\x03\x04"


# --------------------------------------------------------------------------- request types


@dataclass(frozen=True)
class ExportRequest:
    checkpoint: Path
    output_dir: Path
    name: str
    framework: str
    task: str
    architecture: str
    architecture_config: Mapping[str, Any]
    input: Mapping[str, Any]
    classes: Sequence[Mapping[str, Any]]
    device: str = "cpu"


@dataclass(frozen=True)
class ExportOptions:
    max_checkpoint_bytes: int = 4 * GIB
    max_artifact_bytes: int = 4 * GIB
    reference_inputs: torch.Tensor | None = None  # preprocessed batch; default: seeded synthetic pixels
    reference_batch: int = 2
    seed: int = 0
    score_threshold: float = 0.25
    tolerance: Tolerance = field(default_factory=Tolerance)


@dataclass(frozen=True)
class NativeModel:
    model: nn.Module
    descriptor: dict[str, Any]
    device: torch.device


@dataclass(frozen=True)
class ExportResult:
    artifact_dir: Path
    report: dict[str, Any]


# --------------------------------------------------------------------------- helpers


def _err(code: ExportErrorCode, message: str) -> EngineError:
    return EngineError(code, message)


def _sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def _now() -> str:
    return datetime.now(UTC).isoformat(timespec="seconds").replace("+00:00", "Z")


def _version_tuple(v: str) -> tuple[int, int]:
    m = re.match(r"^(\d+)\.(\d+)", v)
    if not m:
        raise ValueError(v)
    return int(m.group(1)), int(m.group(2))


def resolve_device(device: str) -> torch.device:
    """Explicit device only; a missing GPU is an error, never a silent CPU fallback."""
    if not isinstance(device, str) or not re.fullmatch(r"cpu|cuda(:\d{1,2})?", device):
        raise _err(ExportErrorCode.INVALID_CONFIGURATION, "Device must be 'cpu', 'cuda' or 'cuda:<index>'.")
    dev = torch.device(device)
    if dev.type == "cuda":
        index = dev.index or 0
        if not torch.cuda.is_available() or index >= torch.cuda.device_count():
            raise _err(ExportErrorCode.DEVICE_UNAVAILABLE, f"Device '{device}' is not available on this machine.")
    return dev


def _device_name(dev: torch.device) -> str:
    if dev.type == "cuda":
        return torch.cuda.get_device_name(dev)
    return platform.processor() or platform.machine()


def _check_json_value(value: Any, depth: int = 0) -> None:
    if depth > 4:
        raise ValueError("too deep")
    if value is None or isinstance(value, (bool, int, str)):
        return
    if isinstance(value, float):
        if not math.isfinite(value):
            raise ValueError("non-finite number")
        return
    if isinstance(value, (list, tuple)):
        for v in value:
            _check_json_value(v, depth + 1)
        return
    if isinstance(value, Mapping):
        for k, v in value.items():
            if not isinstance(k, str):
                raise ValueError("non-string key")
            _check_json_value(v, depth + 1)
        return
    raise ValueError(f"unsupported type {type(value).__name__}")


def validate_architecture_config(config: Any, classes: Sequence[Mapping[str, Any]]) -> dict[str, Any]:
    if not isinstance(config, Mapping):
        raise _err(ExportErrorCode.INVALID_CONFIGURATION, "Architecture configuration must be an object.")
    try:
        _check_json_value(config)
        encoded = json.dumps(config, sort_keys=True)
    except (ValueError, TypeError) as e:
        raise _err(ExportErrorCode.INVALID_CONFIGURATION, f"Architecture configuration is not plain JSON data ({e}).") from None
    if len(encoded) > MAX_CONFIG_BYTES:
        raise _err(ExportErrorCode.INVALID_CONFIGURATION, "Architecture configuration is too large.")
    n = config.get("num_classes")
    if not isinstance(n, int) or isinstance(n, bool) or n < 1:
        raise _err(ExportErrorCode.INVALID_CONFIGURATION, "Architecture configuration needs 'num_classes' (positive integer).")
    if n != len(classes):
        raise _err(
            ExportErrorCode.INVALID_CONFIGURATION,
            f"num_classes is {n} but {len(classes)} classes were given.",
        )
    result: dict[str, Any] = json.loads(encoded)
    return result


def validate_input_config(cfg: Any) -> dict[str, Any]:
    """Same rules as `input` in model-package.schema.json (BT-01.03.13)."""

    def bad(msg: str) -> EngineError:
        return _err(ExportErrorCode.INVALID_CONFIGURATION, f"Input configuration: {msg}")

    if not isinstance(cfg, Mapping):
        raise bad("must be an object.")
    required = ("width", "height", "channels", "color_order", "layout", "resize", "normalize")
    missing = [k for k in required if k not in cfg]
    if missing:
        raise bad(f"missing {', '.join(missing)}.")
    for k in ("width", "height"):
        v = cfg[k]
        if not isinstance(v, int) or isinstance(v, bool) or not 1 <= v <= 8192:
            raise bad(f"{k} must be an integer from 1 to 8192.")
    channels = cfg["channels"]
    if channels not in (1, 3) or isinstance(channels, bool):
        raise bad("channels must be 1 or 3.")
    if cfg["color_order"] not in ("RGB", "BGR", "GRAY") or (cfg["color_order"] == "GRAY") != (channels == 1):
        raise bad("color_order must be GRAY for 1 channel, RGB or BGR for 3.")
    if cfg["layout"] not in ("NCHW", "NHWC"):
        raise bad("layout must be NCHW or NHWC.")
    if cfg["resize"] not in ("stretch", "letterbox", "center-crop"):
        raise bad("resize must be stretch, letterbox or center-crop.")
    norm = cfg["normalize"]
    if not isinstance(norm, Mapping) or not {"scale", "mean", "std"} <= set(norm):
        raise bad("normalize needs scale, mean and std.")
    scale, mean, std = norm["scale"], norm["mean"], norm["std"]
    if not isinstance(scale, (int, float)) or isinstance(scale, bool) or not (math.isfinite(scale) and scale > 0):
        raise bad("normalize.scale must be a positive number.")
    for name, values in (("mean", mean), ("std", std)):
        if (
            not isinstance(values, (list, tuple))
            or len(values) not in (1, channels)
            or not all(isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v) for v in values)
        ):
            raise bad(f"normalize.{name} must list 1 or {channels} numbers.")
    if any(v <= 0 for v in std):
        raise bad("normalize.std values must be positive.")
    return {
        "width": cfg["width"],
        "height": cfg["height"],
        "channels": channels,
        "color_order": cfg["color_order"],
        "layout": cfg["layout"],
        "resize": cfg["resize"],
        "normalize": {"scale": float(scale), "mean": [float(v) for v in mean], "std": [float(v) for v in std]},
    }


def validate_classes(classes: Any) -> list[dict[str, Any]]:
    """Minimal class information: ids 0..n-1 match the model's output index."""

    def bad(msg: str) -> EngineError:
        return _err(ExportErrorCode.INVALID_CONFIGURATION, f"Classes: {msg}")

    if not isinstance(classes, Sequence) or isinstance(classes, (str, bytes)) or not classes:
        raise bad("at least one class is required.")
    if len(classes) > 10000:
        raise bad("too many classes.")
    out = []
    for c in classes:
        if not isinstance(c, Mapping) or "id" not in c or "name" not in c:
            raise bad("each class needs id and name.")
        cid, name = c["id"], c["name"]
        if not isinstance(cid, int) or isinstance(cid, bool):
            raise bad("class id must be an integer.")
        if not isinstance(name, str) or not 1 <= len(name.strip()) <= 100:
            raise bad("class name must be 1-100 characters.")
        out.append({"id": cid, "name": name})
    if sorted(c["id"] for c in out) != list(range(len(out))):
        raise bad("ids must be 0..n-1 with no gaps or duplicates.")
    if len({c["name"] for c in out}) != len(out):
        raise bad("class names must be unique.")
    return sorted(out, key=lambda c: c["id"])


def validate_name(name: Any) -> str:
    if (
        not isinstance(name, str)
        or not _NAME_RE.fullmatch(name)
        or name.endswith(".")
        or name.split(".")[0].upper() in _WINDOWS_RESERVED
    ):
        raise _err(
            ExportErrorCode.INVALID_OUTPUT_PATH,
            "Export name may use letters, digits, '.', '_' and '-' (1-64 characters, no folders).",
        )
    return name


def _check_state(state: Any) -> dict[str, torch.Tensor]:
    if not isinstance(state, Mapping) or not state:
        raise _err(ExportErrorCode.INVALID_PARAMETERS, "Checkpoint has no model weights.")
    for k, v in state.items():
        if not isinstance(k, str) or not isinstance(v, torch.Tensor):
            raise _err(ExportErrorCode.INVALID_PARAMETERS, "Checkpoint weights must map names to tensors.")
        if v.is_floating_point() and not bool(torch.isfinite(v).all()):
            raise _err(ExportErrorCode.INVALID_PARAMETERS, f"Weight '{k[:80]}' contains NaN or infinite values.")
    return dict(state)


def _read_checkpoint(path: Path, max_bytes: int) -> tuple[dict[str, torch.Tensor], dict[str, Any]]:
    """Read a training checkpoint without running any code from it.

    Accepted: a PyTorch zip checkpoint (read with ``weights_only=True``, which only rebuilds
    tensors and plain containers) or a safetensors file. The format is decided from the
    file's leading bytes, never from its extension. Legacy raw-pickle files are refused.
    """
    if not path.is_file():
        raise _err(ExportErrorCode.CHECKPOINT_NOT_FOUND, f"Checkpoint '{path.name}' was not found.")
    size = path.stat().st_size
    if size == 0:
        raise _err(ExportErrorCode.CHECKPOINT_UNREADABLE, f"Checkpoint '{path.name}' is empty.")
    if size > max_bytes:
        raise _err(ExportErrorCode.FILE_TOO_LARGE, f"Checkpoint '{path.name}' is larger than the {max_bytes} byte limit.")
    try:
        with path.open("rb") as f:
            head = f.read(9)
    except OSError:
        raise _err(ExportErrorCode.CHECKPOINT_UNREADABLE, f"Checkpoint '{path.name}' cannot be read.") from None

    meta: dict[str, Any] = {}
    if head[:4] == _ZIP_MAGIC:
        try:
            obj = torch.load(path, map_location="cpu", weights_only=True)
        except Exception as e:  # torch raises many types for bad archives
            if "Weights only load failed" in str(e):
                log.warning("export.checkpoint_rejected", extra={"event": "unsafe_checkpoint", "file": path.name})
                raise _err(
                    ExportErrorCode.UNSAFE_CONTENT,
                    f"Checkpoint '{path.name}' contains data other than plain tensors (or is damaged) and was not loaded.",
                ) from None
            raise _err(ExportErrorCode.CHECKPOINT_UNREADABLE, f"Checkpoint '{path.name}' is damaged or incomplete.") from None
        if isinstance(obj, Mapping) and "model_state" in obj:
            for key in ("format", "framework", "framework_version", "epoch"):
                if key in obj and isinstance(obj[key], (str, int)):
                    meta[key] = obj[key]
            state = obj["model_state"]
        else:
            state = obj
    elif len(head) == 9 and head[8:9] == b"{":
        try:
            state = load_file(str(path), device="cpu")
        except (SafetensorError, OSError, ValueError):
            raise _err(ExportErrorCode.CHECKPOINT_UNREADABLE, f"Checkpoint '{path.name}' is damaged or incomplete.") from None
    else:
        raise _err(
            ExportErrorCode.CHECKPOINT_UNREADABLE,
            f"Checkpoint '{path.name}' is not a PyTorch zip checkpoint or safetensors file.",
        )

    fw = meta.get("framework")
    if fw is not None and fw != SUPPORTED_FRAMEWORK:
        raise _err(ExportErrorCode.UNSUPPORTED_FRAMEWORK, f"Checkpoint was made with '{str(fw)[:32]}', not PyTorch.")
    return _check_state(state), meta


def _build(spec: ArchitectureSpec, config: Mapping[str, Any]) -> nn.Module:
    try:
        model = spec.build(config)
    except (TypeError, ValueError, KeyError) as e:
        raise _err(ExportErrorCode.INVALID_CONFIGURATION, f"Architecture configuration rejected: {e}") from None
    if not isinstance(model, nn.Module):
        raise _err(ExportErrorCode.UNSUPPORTED_ARCHITECTURE, f"Architecture '{spec.name}' did not build a model.")
    return model


def _load_state(model: nn.Module, state: Mapping[str, torch.Tensor], what: str) -> None:
    try:
        result = model.load_state_dict(state, strict=True)
    except RuntimeError as e:
        first = str(e).splitlines()[0][:200]
        raise _err(ExportErrorCode.INVALID_PARAMETERS, f"{what} does not match the architecture: {first}") from None
    del result


def _check_task_architecture(task: str, spec: ArchitectureSpec) -> None:
    if task not in TASKS:
        raise _err(ExportErrorCode.UNSUPPORTED_TASK, f"Task '{str(task)[:40]}' is not supported.")
    if spec.task != task:
        raise _err(ExportErrorCode.UNSUPPORTED_TASK, f"Architecture '{spec.name}' is for {spec.task}, not {task}.")


def make_reference_inputs(input_cfg: Mapping[str, Any], batch: int, seed: int) -> torch.Tensor:
    """Seeded synthetic uint8 pixels, preprocessed with the model's own normalize settings."""
    g = torch.Generator().manual_seed(seed)
    c, h, w = input_cfg["channels"], input_cfg["height"], input_cfg["width"]
    pixels = torch.randint(0, 256, (batch, c, h, w), generator=g, dtype=torch.uint8)
    norm = input_cfg["normalize"]
    mean = torch.tensor(norm["mean"]).view(1, -1, 1, 1)
    std = torch.tensor(norm["std"]).view(1, -1, 1, 1)
    x = (pixels.float() * norm["scale"] - mean) / std
    if input_cfg["layout"] == "NHWC":
        x = x.permute(0, 2, 3, 1).contiguous()
    return x


def _infer(model: nn.Module, x: torch.Tensor, task: str, device: torch.device) -> dict[str, torch.Tensor]:
    with torch.inference_mode():
        out = model(x.to(device))
    if not isinstance(out, Mapping) or not set(TASK_OUTPUTS[task]) <= set(out):
        raise _err(
            ExportErrorCode.UNSUPPORTED_ARCHITECTURE,
            f"Model output must be a dict with {', '.join(TASK_OUTPUTS[task])} for {task}.",
        )
    return {k: out[k].detach().to("cpu") for k in TASK_OUTPUTS[task]}


def _fsync_file(path: Path) -> None:
    with path.open("r+b") as f:  # Windows needs a writable handle to flush
        os.fsync(f.fileno())


# --------------------------------------------------------------------------- load


def load_native(
    artifact_dir: Path, registry: ArchitectureRegistry, *, device: str = "cpu", max_bytes: int = 4 * GIB
) -> NativeModel:
    """Load an exported native artifact for inference.

    The descriptor decides only which *registered* architecture to build; the weights file
    name is fixed, so no path from the artifact is ever opened. Weights are read with
    safetensors (no pickle) and checked against the descriptor's SHA-256 and size.
    The hash detects corruption; it is not a signature (Model Integrity Verification is
    a later Checklist step).
    """
    dev = resolve_device(device)
    artifact_dir = Path(artifact_dir)
    name = artifact_dir.name
    desc_path = artifact_dir / DESCRIPTOR_FILE
    weights_path = artifact_dir / WEIGHTS_FILE
    if not desc_path.is_file() or not weights_path.is_file():
        raise _err(ExportErrorCode.ARTIFACT_CORRUPTED, f"Artifact '{name}' is missing {DESCRIPTOR_FILE} or {WEIGHTS_FILE}.")
    if desc_path.stat().st_size > MAX_DESCRIPTOR_BYTES:
        raise _err(ExportErrorCode.FILE_TOO_LARGE, f"{DESCRIPTOR_FILE} in '{name}' is too large.")
    try:
        desc = json.loads(desc_path.read_text(encoding="utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError):
        raise _err(ExportErrorCode.ARTIFACT_CORRUPTED, f"{DESCRIPTOR_FILE} in '{name}' is not valid JSON.") from None
    if not isinstance(desc, dict):
        raise _err(ExportErrorCode.ARTIFACT_CORRUPTED, f"{DESCRIPTOR_FILE} in '{name}' is not an object.")

    if desc.get("format") != NATIVE_FORMAT:
        raise _err(ExportErrorCode.UNSUPPORTED_FRAMEWORK, f"Artifact '{name}' is not a BIOTENSOR native model.")
    try:
        fmt_major, _ = _version_tuple(str(desc.get("format_version", "")))
    except ValueError:
        raise _err(ExportErrorCode.ARTIFACT_CORRUPTED, f"Artifact '{name}' has no valid format_version.") from None
    if fmt_major != _version_tuple(NATIVE_FORMAT_VERSION)[0]:
        raise _err(
            ExportErrorCode.INCOMPATIBLE_VERSION,
            f"Artifact '{name}' uses native format {desc['format_version']}; this engine reads {NATIVE_FORMAT_VERSION[0]}.x.",
        )
    if desc.get("framework") != SUPPORTED_FRAMEWORK:
        raise _err(ExportErrorCode.UNSUPPORTED_FRAMEWORK, f"Artifact '{name}' was not made with PyTorch.")
    try:
        fw_major, _ = _version_tuple(str(desc.get("framework_version", "")))
    except ValueError:
        raise _err(ExportErrorCode.ARTIFACT_CORRUPTED, f"Artifact '{name}' has no valid framework_version.") from None
    if fw_major != _version_tuple(torch.__version__)[0]:
        raise _err(
            ExportErrorCode.INCOMPATIBLE_VERSION,
            f"Artifact '{name}' was exported with PyTorch {desc['framework_version']}; installed is {torch.__version__}.",
        )

    task = desc.get("task")
    arch = desc.get("architecture")
    weights = desc.get("weights")
    if not isinstance(arch, dict) or not isinstance(arch.get("name"), str) or not isinstance(weights, dict):
        raise _err(ExportErrorCode.ARTIFACT_CORRUPTED, f"{DESCRIPTOR_FILE} in '{name}' is incomplete.")
    spec = registry.get(arch["name"])
    _check_task_architecture(str(task), spec)
    classes = validate_classes(desc.get("classes"))
    config = validate_architecture_config(arch.get("config"), classes)
    validate_input_config(desc.get("input"))

    if weights.get("file") != WEIGHTS_FILE:
        raise _err(ExportErrorCode.ARTIFACT_CORRUPTED, f"Artifact '{name}' names an unexpected weights file.")
    size = weights_path.stat().st_size
    if size > max_bytes:
        raise _err(ExportErrorCode.FILE_TOO_LARGE, f"Weights in '{name}' are larger than the {max_bytes} byte limit.")
    if size != weights.get("bytes") or _sha256(weights_path) != weights.get("sha256"):
        raise _err(
            ExportErrorCode.ARTIFACT_CORRUPTED, f"Weights in '{name}' do not match {DESCRIPTOR_FILE} (damaged or changed)."
        )
    try:
        state = load_file(str(weights_path), device="cpu")
    except (SafetensorError, OSError, ValueError):
        raise _err(ExportErrorCode.ARTIFACT_CORRUPTED, f"Weights in '{name}' are not a valid safetensors file.") from None

    model = _build(spec, config)
    _load_state(model, _check_state(state), f"Weights in '{name}'")
    model.eval().to(dev)
    return NativeModel(model=model, descriptor=desc, device=dev)


# --------------------------------------------------------------------------- export


def export_native(request: ExportRequest, registry: ArchitectureRegistry, options: ExportOptions | None = None) -> ExportResult:
    """Export a trained checkpoint as a native artifact; raises EngineError on any failure.

    Success is returned only after the artifact was reloaded from disk and its outputs
    matched the original model within ``options.tolerance``.
    """
    opts = options or ExportOptions()
    tol = opts.tolerance
    name = validate_name(request.name)
    log.info("export.start", extra={"event": "export_start", "artifact": name})

    # 1. request validation (no file is written before all of it passes)
    if request.framework != SUPPORTED_FRAMEWORK:
        raise _err(
            ExportErrorCode.UNSUPPORTED_FRAMEWORK, f"Framework '{str(request.framework)[:32]}' is not supported; use pytorch."
        )
    spec = registry.get(request.architecture)
    _check_task_architecture(request.task, spec)
    classes = validate_classes(request.classes)
    config = validate_architecture_config(request.architecture_config, classes)
    input_cfg = validate_input_config(request.input)
    dev = resolve_device(request.device)

    out_parent = Path(request.output_dir)
    if not out_parent.is_dir():
        raise _err(ExportErrorCode.INVALID_OUTPUT_PATH, "Output folder does not exist or is not a folder.")
    final_dir = out_parent / name
    if final_dir.exists() or final_dir.is_symlink():
        raise _err(ExportErrorCode.OUTPUT_EXISTS, f"'{name}' already exists in the output folder; choose another name.")

    checkpoint = Path(request.checkpoint)

    # 2. read checkpoint, build and prepare the inference model
    state, ckpt_meta = _read_checkpoint(checkpoint, opts.max_checkpoint_bytes)
    ckpt_sha_before = _sha256(checkpoint)
    original = _build(spec, config)
    _load_state(original, state, f"Checkpoint '{checkpoint.name}'")
    original.eval().to(dev)

    export_state = {k: v.detach().to("cpu").contiguous().clone() for k, v in original.state_dict().items()}
    weights_bytes = sum(t.numel() * t.element_size() for t in export_state.values())
    if weights_bytes > opts.max_artifact_bytes:
        raise _err(ExportErrorCode.FILE_TOO_LARGE, f"Model weights ({weights_bytes} bytes) exceed the artifact size limit.")
    try:
        free = shutil.disk_usage(out_parent).free
    except OSError:
        raise _err(ExportErrorCode.INVALID_OUTPUT_PATH, "Free space of the output folder cannot be read.") from None
    if free < weights_bytes + DISK_MARGIN_BYTES:
        raise _err(
            ExportErrorCode.INSUFFICIENT_DISK_SPACE,
            f"Not enough disk space: need about {weights_bytes + DISK_MARGIN_BYTES} bytes, {free} free.",
        )

    x = (
        opts.reference_inputs
        if opts.reference_inputs is not None
        else make_reference_inputs(input_cfg, opts.reference_batch, opts.seed)
    )
    reference_out = _infer(original, x, request.task, dev)

    # 3. write into a private staging folder next to the destination (same volume -> atomic rename)
    try:
        staging = Path(tempfile.mkdtemp(prefix=f".{name}.export-", dir=out_parent))
    except PermissionError:
        raise _err(ExportErrorCode.PERMISSION_DENIED, "No permission to write in the output folder.") from None
    except OSError:
        raise _err(ExportErrorCode.INVALID_OUTPUT_PATH, "Cannot create files in the output folder.") from None

    published = False
    try:
        weights_path = staging / WEIGHTS_FILE
        try:
            save_file(
                export_state, str(weights_path), metadata={"format": NATIVE_FORMAT, "format_version": NATIVE_FORMAT_VERSION}
            )
            _fsync_file(weights_path)
        except PermissionError:
            raise _err(ExportErrorCode.PERMISSION_DENIED, "No permission to write the weights file.") from None
        except OSError as e:
            code = ExportErrorCode.INSUFFICIENT_DISK_SPACE if getattr(e, "errno", None) == 28 else ExportErrorCode.WRITE_FAILED
            raise _err(code, "Writing the weights file failed; nothing was exported.") from None

        weights_sha = _sha256(weights_path)
        descriptor = {
            "format": NATIVE_FORMAT,
            "format_version": NATIVE_FORMAT_VERSION,
            "framework": SUPPORTED_FRAMEWORK,
            "framework_version": torch.__version__,
            "task": request.task,
            "architecture": {"name": spec.name, "config": config},
            "input": input_cfg,
            "classes": classes,
            "weights": {
                "file": WEIGHTS_FILE,
                "sha256": weights_sha,
                "bytes": weights_path.stat().st_size,
                "tensors": len(export_state),
            },
            "created_at": _now(),
            "created_by": {"component": "biotensor-engine", "version": __version__},
        }
        desc_path = staging / DESCRIPTOR_FILE
        desc_path.write_text(json.dumps(descriptor, indent=2, ensure_ascii=False), encoding="utf-8")
        _fsync_file(desc_path)

        # 4. reload from disk with the public loader, then compare
        try:
            reloaded = load_native(staging, registry, device=request.device, max_bytes=opts.max_artifact_bytes)
        except EngineError as e:
            raise _err(ExportErrorCode.RELOAD_FAILED, f"The exported model could not be loaded back ({e.code.value}).") from None

        reloaded_state = reloaded.model.state_dict()
        weights_identical = set(reloaded_state) == set(state) and all(
            torch.equal(reloaded_state[k].to("cpu"), state[k]) and reloaded_state[k].dtype == state[k].dtype for k in state
        )
        first = _infer(reloaded.model, x, request.task, dev)
        second = _infer(reloaded.model, x, request.task, dev)

        checks: list[dict[str, Any]] = [
            {"name": "weights_bit_identical_to_checkpoint", "passed": weights_identical, "tensors": len(state)},
            *compare_outputs(request.task, reference_out, first, tol, opts.score_threshold),
            *compare_outputs(request.task, first, second, tol, opts.score_threshold, prefix="repeat."),
        ]
        ckpt_sha_after = _sha256(checkpoint)
        checks.append({"name": "source_checkpoint_unchanged", "passed": ckpt_sha_before == ckpt_sha_after})
        passed = all(c["passed"] for c in checks)

        report: dict[str, Any] = {
            "report_version": 1,
            "step": STEP_CODE,
            "status": "passed" if passed else "failed",
            "created_at": _now(),
            "artifact": {"name": name, "format": NATIVE_FORMAT, "format_version": NATIVE_FORMAT_VERSION, **descriptor["weights"]},
            "source_checkpoint": {
                "file_name": checkpoint.name,
                "sha256": ckpt_sha_after,
                "bytes": checkpoint.stat().st_size,
                "metadata": ckpt_meta,
            },
            "task": request.task,
            "architecture": spec.name,
            "environment": {
                "python": platform.python_version(),
                "os": f"{platform.system()} {platform.release()}",
                "framework": f"pytorch {torch.__version__}",
                "safetensors": safetensors.__version__,
                "device": str(dev),
                "device_name": _device_name(dev),
                "cuda_available": torch.cuda.is_available(),
                "threads": torch.get_num_threads(),
            },
            "reference_inference": {
                "inputs": "provided" if opts.reference_inputs is not None else f"synthetic uint8 pixels, seed {opts.seed}",
                "shape": list(x.shape),
                "score_threshold": opts.score_threshold,
                "tolerance": tol.as_dict(),
            },
            "checks": checks,
        }
        if not passed:
            failed = [c["name"] for c in checks if not c["passed"]]
            raise EngineError(
                ExportErrorCode.CONSISTENCY_FAILED,
                f"The exported model does not reproduce the original ({', '.join(failed[:5])}); nothing was exported.",
                report=report,
            )

        report_path = staging / REPORT_FILE
        report_path.write_text(json.dumps(report, indent=2, ensure_ascii=False), encoding="utf-8")
        _fsync_file(report_path)

        if final_dir.exists():
            raise _err(
                ExportErrorCode.OUTPUT_EXISTS, f"'{name}' was created by someone else during export; nothing was replaced."
            )
        try:
            os.rename(staging, final_dir)
        except OSError:
            raise _err(ExportErrorCode.WRITE_FAILED, f"Could not move the export into place as '{name}'.") from None
        published = True
        log.info("export.done", extra={"event": "export_done", "artifact": name})
        return ExportResult(artifact_dir=final_dir, report=report)
    finally:
        # Runs on errors and on KeyboardInterrupt: never leave a half-written export behind.
        if not published:
            shutil.rmtree(staging, ignore_errors=True)
            if staging.exists():
                log.warning("export.cleanup_failed", extra={"event": "cleanup_failed", "artifact": name})
            exc = sys.exc_info()[1]
            if exc is not None:
                code = exc.code.value if isinstance(exc, EngineError) else type(exc).__name__
                log.warning("export.failed", extra={"event": "export_failed", "artifact": name, "code": code})
