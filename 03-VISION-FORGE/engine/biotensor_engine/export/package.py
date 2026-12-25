"""Deployment Package (.btpkg) from a native export and its verified conversions: BT-05.01.12-17.

    BT-05.01.12 Model Metadata      manifest.json: task, input / preprocessing, decoder, models, runtime, evaluation,
                                    provenance (07-SHARED/api-contracts/model-package.schema.json, 1.1)
    BT-05.01.13 Class Mapping       classes[]: id = output column of the model, unique names, optional colours
    BT-05.01.14 Deployment Package  zip with manifest.json + models/ (+ examples/), written atomically, re-opened
                                    and fully verified before it is reported as done
    BT-05.01.15 / .16 Examples      examples/infer_onnx.py (Python) and examples/rest_client.py (REST API)
    BT-05.01.17 Integrity           SHA-256 + size of every file in the manifest, optional Ed25519 signature

Only conversions whose report passed and whose files still match their hashes are packaged. The package is
written on this computer only; models are never encrypted or locked (Your Data. Your Models. Your Control.).
"""

from __future__ import annotations

import json
import re
import uuid
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from datetime import UTC, datetime
from importlib import resources
from pathlib import Path
from typing import Any

from biotensor_engine import __version__
from biotensor_engine.errors import ConvertErrorCode, EngineError, ExportErrorCode
from biotensor_engine.export.convert import CONVERTED_DIR, DESCRIPTOR_FILE, REPORT_FILE
from biotensor_engine.export.native import _sha256, load_native
from biotensor_engine.models import ArchitectureRegistry

PACKAGE_SUFFIX = ".btpkg"
RUNTIME_MIN_VERSION = "0.1.0"
DECODERS = {"classification": "softmax", "detection": "detr-boxes", "instance-segmentation": "detr-boxes-masks"}
EXTENSIONS = {"onnx": ".onnx", "openvino": ".xml", "tensorrt": ".engine", "tflite": ".tflite", "hailo-hef": ".hef"}
EXAMPLES = ("infer_onnx.py", "rest_client.py", "README.md")
_COLOR = re.compile(r"^#[0-9A-Fa-f]{6}$")
_VERSION = re.compile(r"^[0-9]+\.[0-9]+\.[0-9]+$")
_FILE_NAME = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$")
PALETTE = ["#39E6B0", "#4C83FF", "#FFB547", "#FF5C7A", "#A78BFA", "#2DD4BF", "#F472B6", "#FACC15", "#60A5FA", "#FB923C"]


@dataclass(frozen=True)
class PackageRequest:
    native_dir: Path
    variants: Sequence[str]  # converted variants to include, e.g. ["onnx-fp32", "openvino-fp16"]
    output_dir: Path
    file_name: str  # without .btpkg
    name: str  # display name
    version: str = "1.0.0"
    description: str = ""
    edition: str = "professional"  # lite | professional | enterprise | education (who exported it)
    commercial_use: bool | None = None  # from the licence terms (FEATURE_MATRIX D-06); None = not stated
    class_colors: Mapping[int, str] = field(default_factory=dict)
    score_threshold: float = 0.5
    max_detections: int = 100
    evaluation: Mapping[str, Any] | None = None  # {"split": "test", "images": n, "metrics": {...}}
    provenance: Mapping[str, Any] | None = None  # {"base_model", "base_model_license", "dataset_version"?}
    include_examples: bool = True  # forge.export.code_examples
    signing_key: Path | None = None  # Ed25519 PEM on this computer
    runtime_requires: Sequence[str] = ()
    app_version: str = __version__


@dataclass(frozen=True)
class PackageResult:
    path: Path
    manifest: dict[str, Any]


def _err(code: ConvertErrorCode | ExportErrorCode, message: str) -> EngineError:
    return EngineError(code, message)


def class_mapping(classes: Sequence[Mapping[str, Any]], colors: Mapping[int, str]) -> list[dict[str, Any]]:
    """BT-05.01.13: id = model output index (0..n-1, in order), unique names, a colour for every class."""
    out = []
    for i, c in enumerate(sorted(classes, key=lambda c: int(c["id"]))):
        if int(c["id"]) != i:
            raise _err(ExportErrorCode.INVALID_CONFIGURATION, "Class ids must be 0..n-1 without gaps.")
        color = colors.get(i, PALETTE[i % len(PALETTE)])
        if not _COLOR.match(color):
            raise _err(ExportErrorCode.INVALID_CONFIGURATION, f"Colour of class {i} must look like #RRGGBB.")
        out.append({"id": i, "name": str(c["name"]), "color": color.upper()})
    if len({c["name"] for c in out}) != len(out):
        raise _err(ExportErrorCode.INVALID_CONFIGURATION, "Class names must be unique.")
    return out


def _variant(native_dir: Path, variant: str) -> tuple[dict[str, Any], Path]:
    vdir = native_dir / CONVERTED_DIR / variant
    if "/" in variant or "\\" in variant or variant.startswith(".") or not (vdir / DESCRIPTOR_FILE).is_file():
        raise _err(ConvertErrorCode.PACKAGE_INVALID, f"There is no converted model '{variant}'.")
    try:
        desc = json.loads((vdir / DESCRIPTOR_FILE).read_text(encoding="utf-8"))
        report = json.loads((vdir / REPORT_FILE).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        raise _err(ConvertErrorCode.PACKAGE_INVALID, f"The files of '{variant}' are damaged.") from None
    if report.get("status") != "passed":
        raise _err(ConvertErrorCode.PACKAGE_INVALID, f"'{variant}' did not pass its checks and cannot be packaged.")
    for f in desc.get("files", []):
        p = vdir / f["file"]
        if "/" in f["file"] or not p.is_file() or p.stat().st_size != f["bytes"] or _sha256(p) != f["sha256"]:
            raise _err(ConvertErrorCode.PACKAGE_INVALID, f"'{variant}' was changed after conversion; convert it again.")
    return desc, vdir


def _default_provenance(arch: str) -> dict[str, Any]:
    return {"base_model": f"torchvision {arch}", "base_model_license": "BSD-3-Clause (torchvision); see AI_LICENSE_REVIEW"}


def build_package(request: PackageRequest, registry: ArchitectureRegistry) -> PackageResult:
    """Write ``<output_dir>/<file_name>.btpkg`` and return its manifest; raises EngineError on any problem."""
    from biotensor_package import PackageError, file_entry, load_private_key, sign, write_package

    if not request.variants:
        raise _err(ConvertErrorCode.PACKAGE_INVALID, "Choose at least one converted model for the package.")
    if not _FILE_NAME.match(request.file_name):
        raise _err(ExportErrorCode.INVALID_PARAMETERS, "The package file name may use letters, digits, '.', '_' and '-'.")
    if not _VERSION.match(request.version):
        raise _err(ExportErrorCode.INVALID_PARAMETERS, "Version must look like 1.0.0.")
    if not 0 <= request.score_threshold <= 1 or not 1 <= request.max_detections <= 1000:
        raise _err(ExportErrorCode.INVALID_PARAMETERS, "Score threshold must be 0-1 and max detections 1-1000.")
    out_dir = Path(request.output_dir)
    if not out_dir.is_dir():
        raise _err(ExportErrorCode.INVALID_OUTPUT_PATH, "The output folder does not exist.")
    out = out_dir / f"{request.file_name}{PACKAGE_SUFFIX}"
    if out.exists():
        raise _err(ExportErrorCode.OUTPUT_EXISTS, f"'{out.name}' already exists; nothing was replaced.")

    native = load_native(Path(request.native_dir), registry, device="cpu")  # verifies the weights' hash
    desc = native.descriptor
    task = desc["task"]
    files: dict[str, Path] = {}
    models: list[dict[str, Any]] = []
    mask_prob = False
    for variant in dict.fromkeys(request.variants):  # keeps order, drops repeats
        vdesc, vdir = _variant(Path(request.native_dir), variant)
        if vdesc.get("source_native", {}).get("weights_sha256") != desc["weights"]["sha256"]:
            raise _err(ConvertErrorCode.PACKAGE_INVALID, f"'{variant}' was converted from a different model.")
        target = vdesc["target"]
        main = vdir / vdesc["file"]
        arc = f"models/{variant}{main.suffix if target == 'tensorrt' else EXTENSIONS[target]}"  # TensorRT EP: .onnx
        entry: dict[str, Any] = {**file_entry(arc, main), "format": target, "precision": vdesc["precision"]}
        files[arc] = main
        if target == "onnx" and vdesc.get("opset"):
            entry["opset"] = int(vdesc["opset"])
        if vdesc.get("hardware"):
            entry["target"] = vdesc["hardware"]
        if vdesc.get("batch"):
            entry["batch"] = int(vdesc["batch"])
        if vdesc.get("converted_layout") and vdesc["converted_layout"] != desc["input"]["layout"]:
            entry["layout"] = vdesc["converted_layout"]
        entry["input_name"] = vdesc.get("input_name", "images")
        entry["outputs"] = list(vdesc.get("outputs", []))
        companions = [vdir / f["file"] for f in vdesc.get("files", []) if vdir / f["file"] != main]
        if companions:
            entry["files"] = []
            for comp in companions:
                carc = f"models/{variant}{comp.suffix}"
                entry["files"].append(file_entry(carc, comp))
                files[carc] = comp
        models.append(entry)
        mask_prob = mask_prob or bool(vdesc.get("mask_is_probability"))

    output: dict[str, Any] = {"decoder": DECODERS[task], "score_threshold": request.score_threshold}
    if task != "classification":
        output.update(box_format="cxcywh-normalized", max_detections=request.max_detections)
    if task == "instance-segmentation":
        output["mask_activation"] = "none" if mask_prob else "sigmoid"

    created_by: dict[str, Any] = {"app": "vision-forge", "app_version": request.app_version, "edition": request.edition}
    if request.commercial_use is not None:
        created_by["commercial_use"] = bool(request.commercial_use)
    manifest: dict[str, Any] = {
        "format": "btpkg",
        # 1.2 only where it is needed (an Education package), so every other package still opens in a 1.1 Runtime
        "format_version": "1.2" if request.edition == "education" else "1.1",
        "package_id": str(uuid.uuid4()),
        "name": request.name,
        "version": request.version,
        "task": task,
        "created_at": datetime.now(UTC).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "created_by": created_by,
        "classes": class_mapping(desc["classes"], request.class_colors),
        "input": desc["input"],
        "output": output,
        "models": models,
        "runtime": {"min_version": RUNTIME_MIN_VERSION},
        "provenance": dict(request.provenance or _default_provenance(desc["architecture"]["name"])),
    }
    if request.description:
        manifest["description"] = request.description
    if request.runtime_requires:
        manifest["runtime"]["requires"] = sorted(set(request.runtime_requires))
    if request.evaluation:
        manifest["evaluation"] = dict(request.evaluation)
    if request.include_examples:
        src = resources.files("biotensor_engine.export").joinpath("examples")
        extras = []
        for name in EXAMPLES:
            with resources.as_file(src.joinpath(name)) as p:
                files[f"examples/{name}"] = Path(p)
                extras.append(file_entry(f"examples/{name}", Path(p)))
        manifest["extras"] = extras
    if request.signing_key is not None:
        try:
            manifest = sign(manifest, load_private_key(Path(request.signing_key)))
        except (OSError, ValueError, PackageError):
            raise _err(ConvertErrorCode.SIGNATURE_INVALID, "The signing key could not be read.") from None
    try:
        write_package(manifest, files, out)
    except PackageError as e:
        raise _err(ConvertErrorCode.PACKAGE_INVALID, e.message) from None
    except OSError:
        raise _err(ExportErrorCode.WRITE_FAILED, "Writing the package failed; nothing was saved.") from None
    return PackageResult(path=out, manifest=manifest)


def verify_package(path: Path, trusted_keys: Mapping[str, str] | None = None, require_trusted: bool = False) -> dict[str, Any]:
    """BT-05.01.17: the same checks Vision Runtime runs; returns a short summary or raises EngineError."""
    from biotensor_package import PackageError, open_package

    try:
        opened = open_package(Path(path), trusted_keys=dict(trusted_keys or {}), require_trusted_signature=require_trusted)
    except PackageError as e:
        code = ConvertErrorCode.SIGNATURE_INVALID if e.code.value == "BT-RUN-0206" else ConvertErrorCode.PACKAGE_INVALID
        raise _err(code, f"{e.message} ({e.code.value})") from None
    m = opened.manifest
    return {
        "package_id": m["package_id"],
        "name": m["name"],
        "version": m["version"],
        "task": m["task"],
        "signature": opened.signature,
        "models": [{k: x[k] for k in ("path", "format", "precision")} for x in m["models"]],
        "files_checked": 1 + len(m["models"]) + sum(len(x.get("files", [])) for x in m["models"]) + len(m.get("extras", [])),
    }
