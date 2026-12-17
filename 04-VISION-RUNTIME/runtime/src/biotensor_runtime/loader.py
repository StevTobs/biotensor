"""Open a .btpkg and pick the model file that runs best on this computer (RUNTIME_ARCHITECTURE §2).

Order: TensorRT (engine file: only when its target matches this GPU; TensorRT EP graph: when ONNX Runtime's
TensorRT Execution Provider starts here) > OpenVINO > ONNX (CUDA → DirectML → CPU) > TFLite.
Hailo HEF needs a Hailo device and its runtime; it is skipped when they are not present.
Every package is checked by biotensor_package.open_package before any file is used (hashes, zip safety,
schema, signature). No model is ever downloaded or sent anywhere.
"""

from __future__ import annotations

import importlib.util
import os
import shutil
import tempfile
import time
import uuid
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import numpy as np
from biotensor_package import OpenedPackage, PackageError, open_package
from PIL import Image

from biotensor_runtime import __version__
from biotensor_runtime.errors import RuntimeErrorCode, RuntimeFailure
from biotensor_runtime.pipeline import decode, preprocess

FORMAT_ORDER = {"tensorrt": 0, "openvino": 1, "onnx": 2, "tflite": 3, "hailo-hef": 4}
PRECISION_ORDER = {"fp16": 0, "fp32": 1, "int8": 2}  # on GPU fp16 first; CPU order below


def _has(module: str) -> bool:
    return importlib.util.find_spec(module) is not None


class _Runner:
    name = ""

    def run(self, x: np.ndarray) -> dict[str, np.ndarray]:  # pragma: no cover - interface
        raise NotImplementedError

    def close(self) -> None:
        return None


class _OnnxRunner(_Runner):
    def __init__(self, path: Path, entry: dict[str, Any], device: str) -> None:
        import onnxruntime as ort

        available = ort.get_available_providers()
        gpus = ["CUDAExecutionProvider", "DmlExecutionProvider"]
        wanted = {"auto": gpus, "gpu": gpus, "cuda": gpus[:1], "dml": gpus[1:], "cpu": []}
        if device not in wanted:
            raise RuntimeFailure(RuntimeErrorCode.NO_USABLE_MODEL, f"ONNX Runtime cannot use device '{device}'.")
        providers = [p for p in wanted[device] if p in available] + ["CPUExecutionProvider"]
        if device not in ("auto", "cpu") and providers == ["CPUExecutionProvider"]:
            raise RuntimeFailure(RuntimeErrorCode.NO_USABLE_MODEL, f"Device '{device}' is not available on this computer.")
        so = ort.SessionOptions()
        so.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
        so.log_severity_level = 3
        self.session = ort.InferenceSession(str(path), sess_options=so, providers=providers)
        self.input_name = entry.get("input_name") or self.session.get_inputs()[0].name
        self.outputs = [o.name for o in self.session.get_outputs()]
        used = self.session.get_providers()[0]
        if device not in ("auto", "cpu") and used == "CPUExecutionProvider":
            # ONNX Runtime falls back to the CPU when the GPU libraries cannot load; the user asked for the GPU
            raise RuntimeFailure(RuntimeErrorCode.NO_USABLE_MODEL, f"Device '{device}' could not be started on this computer.")
        self.name = f"onnx/{used.replace('ExecutionProvider', '').lower()}"

    def run(self, x: np.ndarray) -> dict[str, np.ndarray]:
        return dict(zip(self.outputs, self.session.run(None, {self.input_name: x}), strict=True))


TRT_EP_EXCLUDED = "RoiAlign,NonMaxSuppression,NonZero"  # default; the model entry's file may not be split otherwise


def trt_cache_dir() -> Path:
    """Where TensorRT EP keeps the engines it builds (one build per model and GPU; the first load takes a while)."""
    env = os.environ.get("BT_RUNTIME_TRT_CACHE")
    if env:
        return Path(env)
    base = os.environ.get("LOCALAPPDATA") or os.environ.get("XDG_CACHE_HOME") or str(Path.home() / ".cache")
    return Path(base) / "BIOTENSOR" / "Vision Runtime" / "tensorrt-cache"


def trt_ep_available() -> bool:
    if not _has("onnxruntime"):
        return False
    import onnxruntime as ort

    return "TensorrtExecutionProvider" in ort.get_available_providers()


class _TensorRtEpRunner(_Runner):
    """A TensorRT EP graph (.onnx, target 'ep'): ONNX Runtime builds the TensorRT engine for this GPU and caches it."""

    def __init__(self, path: Path, entry: dict[str, Any], device: str) -> None:
        if device not in ("auto", "cuda", "gpu"):
            raise RuntimeFailure(RuntimeErrorCode.NO_USABLE_MODEL, "TensorRT needs an NVIDIA GPU.")
        import onnxruntime as ort

        if "TensorrtExecutionProvider" not in ort.get_available_providers():
            raise RuntimeFailure(RuntimeErrorCode.NO_USABLE_MODEL, "This copy of ONNX Runtime has no TensorRT support.")
        cache = trt_cache_dir() / entry.get("sha256", "model")[:16]
        cache.mkdir(parents=True, exist_ok=True)
        options = {
            "trt_engine_cache_enable": True,
            "trt_engine_cache_path": str(cache),
            "trt_timing_cache_enable": True,
            "trt_timing_cache_path": str(cache),
            "trt_op_types_to_exclude": TRT_EP_EXCLUDED,
        }
        so = ort.SessionOptions()
        so.log_severity_level = 3
        providers = [("TensorrtExecutionProvider", options), "CUDAExecutionProvider", "CPUExecutionProvider"]
        self.session = ort.InferenceSession(str(path), sess_options=so, providers=providers)
        if self.session.get_providers()[0] != "TensorrtExecutionProvider":
            # ONNX Runtime drops a provider whose libraries do not load and goes on without it
            raise RuntimeFailure(RuntimeErrorCode.NO_USABLE_MODEL, "TensorRT could not start here (TensorRT libraries missing).")
        self.input_name = entry.get("input_name") or self.session.get_inputs()[0].name
        self.outputs = [o.name for o in self.session.get_outputs()]
        self.name = "tensorrt-ep/cuda"
        # TensorRT EP builds (or loads from the cache) its engine on the first run: do it now, while the model opens,
        # so the first picture is not the one that waits (measured: up to ~2 min on the first open of a model).
        shape = [d if isinstance(d, int) and d > 0 else 1 for d in self.session.get_inputs()[0].shape]
        self.session.run(None, {self.input_name: np.zeros(shape, dtype=np.float32)})

    def run(self, x: np.ndarray) -> dict[str, np.ndarray]:
        return dict(zip(self.outputs, self.session.run(None, {self.input_name: x}), strict=True))


def _tensorrt_runner(path: Path, entry: dict[str, Any], device: str) -> _Runner:
    if is_trt_ep(entry):
        return _TensorRtEpRunner(path, entry, device)
    return _TensorRtRunner(path, entry, device)


def is_trt_ep(entry: dict[str, Any]) -> bool:
    return entry.get("format") == "tensorrt" and str(entry.get("path", "")).endswith(".onnx")


class _OpenVinoRunner(_Runner):
    def __init__(self, path: Path, entry: dict[str, Any], device: str) -> None:
        os.environ.setdefault("OPENVINO_TELEMETRY", "0")
        import openvino as ov

        core = ov.Core()
        core.set_property({"ENABLE_MMAP": False})  # a mapped model.bin stays locked on Windows: the folder could not be removed
        target = {"auto": "CPU", "cpu": "CPU", "gpu": "GPU", "npu": "NPU"}.get(device)
        if target is None or target not in core.available_devices:
            raise RuntimeFailure(RuntimeErrorCode.NO_USABLE_MODEL, f"OpenVINO device '{device}' is not available.")
        self.compiled = core.compile_model(core.read_model(str(path)), target)
        self.outputs = [o.get_any_name() for o in self.compiled.outputs]
        self.name = f"openvino/{target.lower()}"

    def close(self) -> None:
        self.compiled = None

    def run(self, x: np.ndarray) -> dict[str, np.ndarray]:
        res = self.compiled([x])
        return {name: np.asarray(res[out]) for name, out in zip(self.outputs, self.compiled.outputs, strict=True)}


class _TfliteRunner(_Runner):
    def __init__(self, path: Path, entry: dict[str, Any], device: str) -> None:
        if device not in ("auto", "cpu"):
            raise RuntimeFailure(RuntimeErrorCode.NO_USABLE_MODEL, "TFLite runs on the CPU here.")
        try:
            from ai_edge_litert.interpreter import Interpreter
        except ImportError:  # pragma: no cover - depends on what is installed
            from tensorflow.lite import Interpreter  # type: ignore[no-redef]
        self.interp = Interpreter(model_content=Path(path).read_bytes())  # mapped files stay locked on Windows
        self.interp.allocate_tensors()
        self.inp = self.interp.get_input_details()[0]
        sig = self.interp.get_signature_list().get("serving_default")
        # TFLite renames outputs ("Identity", ...); the serving signature keeps the ONNX order (output_0, output_1,
        # ...), which is the order of the manifest's output names.
        self.sig = self.interp.get_signature_runner("serving_default") if sig else None
        self.in_key = sig["inputs"][0] if sig else None
        self.keys = sorted(sig["outputs"], key=lambda k: int(k.rsplit("_", 1)[-1])) if sig else []
        self.names = list(entry.get("outputs") or [])
        self.name = "tflite/cpu"

    def run(self, x: np.ndarray) -> dict[str, np.ndarray]:
        x = np.ascontiguousarray(x, dtype=np.float32)
        if self.sig is not None and len(self.keys) == len(self.names):
            res = self.sig(**{self.in_key: x})
            return {n: np.asarray(res[k], dtype=np.float32) for n, k in zip(self.names, self.keys, strict=True)}
        raise RuntimeFailure(RuntimeErrorCode.NO_USABLE_MODEL, "The TFLite model has no serving signature matching the manifest.")


class _TensorRtRunner(_Runner):
    def __init__(self, path: Path, entry: dict[str, Any], device: str) -> None:
        if device not in ("auto", "cuda"):
            raise RuntimeFailure(RuntimeErrorCode.NO_USABLE_MODEL, "TensorRT needs an NVIDIA GPU.")
        import tensorrt as trt
        import torch

        if not torch.cuda.is_available():
            raise RuntimeFailure(RuntimeErrorCode.NO_USABLE_MODEL, "No NVIDIA GPU is available.")
        self.torch, self.trt = torch, trt
        logger = trt.Logger(trt.Logger.ERROR)
        trt.init_libnvinfer_plugins(logger, "")  # ROIAlign of the R-CNN detectors is a TensorRT plugin
        self.engine = trt.Runtime(logger).deserialize_cuda_engine(path.read_bytes())
        if self.engine is None:
            raise RuntimeFailure(RuntimeErrorCode.NO_USABLE_MODEL, "The TensorRT engine does not load on this GPU or TensorRT version.")
        self.ctx = self.engine.create_execution_context()
        names = [self.engine.get_tensor_name(i) for i in range(self.engine.num_io_tensors)]
        self.input_name = next(n for n in names if self.engine.get_tensor_mode(n) == trt.TensorIOMode.INPUT)
        self.outputs = [n for n in names if n != self.input_name]
        self.name = "tensorrt/cuda"

    def run(self, x: np.ndarray) -> dict[str, np.ndarray]:
        torch = self.torch
        inp = torch.from_numpy(np.ascontiguousarray(x)).cuda()
        self.ctx.set_input_shape(self.input_name, tuple(x.shape))
        self.ctx.set_tensor_address(self.input_name, inp.data_ptr())
        bufs = {}
        for n in self.outputs:
            shape = tuple(self.ctx.get_tensor_shape(n))
            dtype = torch.float16 if self.engine.get_tensor_dtype(n) == self.trt.DataType.HALF else torch.float32
            bufs[n] = torch.empty(shape, dtype=dtype, device="cuda")
            self.ctx.set_tensor_address(n, bufs[n].data_ptr())
        stream = torch.cuda.current_stream()
        if not self.ctx.execute_async_v3(stream.cuda_stream):
            raise RuntimeFailure(RuntimeErrorCode.NO_USABLE_MODEL, "TensorRT inference failed.")
        stream.synchronize()
        return {n: b.float().cpu().numpy() for n, b in bufs.items()}


RUNNERS = {
    "onnx": ("onnxruntime", _OnnxRunner),
    "openvino": ("openvino", _OpenVinoRunner),
    "tflite": (None, _TfliteRunner),
    "tensorrt": ("tensorrt", _tensorrt_runner),
}


def _gpu_target() -> str | None:
    try:
        import torch

        if torch.cuda.is_available():
            major, minor = torch.cuda.get_device_capability(0)
            return f"sm{major}{minor}"
    except Exception:  # noqa: BLE001,S110 - torch is optional for the runtime
        pass
    return None


def candidates(manifest: dict[str, Any], device: str = "auto", prefer: str | None = None) -> list[dict[str, Any]]:
    """Model entries worth trying on this computer, best first."""
    gpu = device in ("auto", "cuda") and _gpu_target()
    out = []
    for m in manifest["models"]:
        fmt = m["format"]
        if prefer and fmt != prefer:
            continue
        module = RUNNERS.get(fmt, (None, None))[0]
        if fmt not in RUNNERS:
            continue
        if fmt == "tflite" and not (_has("ai_edge_litert") or _has("tensorflow")):
            continue
        if module and not _has(module) and not is_trt_ep(m):
            continue
        if is_trt_ep(m):
            if device not in ("auto", "cuda", "gpu") or not trt_ep_available():
                continue
        elif fmt == "tensorrt" and (not gpu or m.get("target", "").replace("_", "") != gpu):
            continue
        out.append(m)
    on_gpu = bool(gpu) or device in ("dml", "gpu")
    prec = PRECISION_ORDER if on_gpu else {"fp32": 0, "int8": 1, "fp16": 2}
    return sorted(out, key=lambda m: (FORMAT_ORDER[m["format"]], prec[m["precision"]]))


@dataclass
class LoadedModel:
    model_id: str
    manifest: dict[str, Any]
    entry: dict[str, Any]
    runner: _Runner
    signature: str
    folder: Path
    stats: dict[str, Any] = field(default_factory=lambda: {"requests": 0, "total_ms": 0.0})

    @property
    def name(self) -> str:
        return self.manifest["name"]

    @property
    def version(self) -> str:
        return self.manifest["version"]

    def info(self) -> dict[str, Any]:
        m = self.manifest
        return {
            "model_id": self.model_id,
            "name": m["name"],
            "version": m["version"],
            "task": m["task"],
            "classes": [c["name"] for c in m["classes"]],
            "file": self.entry["path"],
            "format": self.entry["format"],
            "precision": self.entry["precision"],
            "backend": self.runner.name,
            "signature": self.signature,
            "requires": m["runtime"].get("requires", []),
            "requests": self.stats["requests"],
        }

    def infer(self, im: Image.Image, *, threshold: float | None = None, masks: bool = True) -> dict[str, Any]:
        t0 = time.perf_counter()
        layout = self.entry.get("layout", self.manifest["input"]["layout"])
        x = preprocess(im, self.manifest["input"], layout)
        t1 = time.perf_counter()
        out = self.runner.run(x)
        t2 = time.perf_counter()
        results = decode(self.manifest, out, im.width, im.height, threshold=threshold, masks=masks)
        t3 = time.perf_counter()
        total = (t3 - t0) * 1000
        self.stats["requests"] += 1
        self.stats["total_ms"] += total
        return {
            "model_id": self.model_id,
            "model_version": self.version,
            "image": {"w": im.width, "h": im.height},
            "results": results,
            "timing_ms": {
                "preprocess": round((t1 - t0) * 1000, 2),
                "inference": round((t2 - t1) * 1000, 2),
                "postprocess": round((t3 - t2) * 1000, 2),
                "total": round(total, 2),
            },
        }

    def close(self) -> None:
        self.runner.close()
        shutil.rmtree(self.folder, ignore_errors=True)


def load_package(
    path: Path,
    *,
    device: str = "auto",
    prefer: str | None = None,
    trusted_keys: dict[str, str] | None = None,
    require_trusted: bool = False,
    model_id: str | None = None,
    work_dir: Path | None = None,
) -> LoadedModel:
    """Check the package, extract it to a private folder and load the best model file that works here."""
    path = Path(path)
    if not path.is_file():
        raise RuntimeFailure(RuntimeErrorCode.NO_USABLE_MODEL, f"Package '{path.name}' was not found.", 404)
    folder = Path(tempfile.mkdtemp(prefix="btrt-", dir=work_dir))
    try:
        opened: OpenedPackage = open_package(
            path, extract_to=folder, trusted_keys=trusted_keys, require_trusted_signature=require_trusted, runtime_version=__version__
        )
    except PackageError as e:
        shutil.rmtree(folder, ignore_errors=True)
        raise RuntimeFailure(e.code, e.message if hasattr(e, "message") else str(e), 422) from None
    manifest = opened.manifest
    tried: list[str] = []
    for entry in candidates(manifest, device, prefer):
        try:
            runner = RUNNERS[entry["format"]][1](opened.files[entry["path"]], entry, device)
        except RuntimeFailure as e:
            tried.append(f"{entry['path']}: {e.message}")
            continue
        except Exception as e:  # noqa: BLE001 - a backend that cannot load this file: try the next one
            tried.append(f"{entry['path']}: {type(e).__name__}")
            continue
        return LoadedModel(model_id or uuid.uuid4().hex[:12], manifest, entry, runner, opened.signature, folder)
    shutil.rmtree(folder, ignore_errors=True)
    detail = "; ".join(tried) if tried else "no model file in it can run with the software installed here"
    raise RuntimeFailure(RuntimeErrorCode.NO_USABLE_MODEL, f"The package cannot run on this computer ({detail}).", 422)
