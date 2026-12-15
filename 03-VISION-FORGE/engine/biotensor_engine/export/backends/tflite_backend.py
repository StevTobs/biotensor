"""TFLite / LiteRT (BT-05.01.05): ONNX → TensorFlow (onnx2tf) → .tflite, checked with the LiteRT interpreter.

onnx2tf turns NCHW graphs into NHWC, so the converted model takes pictures as [N, H, W, C]; the descriptor
records the converted layout and the runner transposes inputs, which keeps the manifest's preprocessing the same.
INT8 is full-integer post-training quantization with a representative dataset (the calibration pictures);
inputs and outputs stay float32.
"""

from __future__ import annotations

import os
from collections.abc import Callable
from pathlib import Path
from typing import TYPE_CHECKING, Any

import numpy as np
import torch

from biotensor_engine.errors import ConvertErrorCode, EngineError
from biotensor_engine.export.backends import Backend

if TYPE_CHECKING:
    from biotensor_engine.export.convert import BuildContext, Runner


def _interpreter(path: Path) -> Any:
    try:
        from ai_edge_litert.interpreter import Interpreter
    except ImportError:  # older installs: the interpreter that ships with TensorFlow
        import tensorflow as tf

        Interpreter = tf.lite.Interpreter
    # from memory: a model file the interpreter maps stays locked on Windows (the variant could not be published)
    it = Interpreter(model_content=Path(path).read_bytes(), num_threads=os.cpu_count() or 1)
    it.allocate_tensors()
    return it


class _NoNetwork:
    """While onnx2tf runs: its sample pictures come from us, and any network use fails (Local AI policy).

    onnx2tf otherwise downloads a sample-picture file (a NumPy pickle) from GitHub for its own output check, and
    first looks for a file of that name in the current folder. Neither happens here: ``download_test_image_data``
    returns random pictures of the model's input size, and ``requests`` is blocked."""

    def __init__(self, samples: np.ndarray) -> None:
        self.samples = samples
        self.saved: list[tuple[Any, str, Any]] = []

    def __enter__(self) -> _NoNetwork:
        import onnx2tf.onnx2tf as core
        import onnx2tf.utils.common_functions as common
        import requests

        def blocked(*_a: Any, **_k: Any) -> Any:
            raise RuntimeError("network access is disabled during model conversion")

        for mod, name, value in (
            (core, "download_test_image_data", lambda: self.samples),
            (common, "download_test_image_data", lambda: self.samples),
            (requests, "get", blocked),
            (requests.Session, "request", blocked),
        ):
            self.saved.append((mod, name, getattr(mod, name)))
            setattr(mod, name, value)
        return self

    def __exit__(self, *_exc: Any) -> None:
        for mod, name, value in reversed(self.saved):
            setattr(mod, name, value)


def _samples(ctx: BuildContext) -> np.ndarray:
    """20 random NHWC pictures in [0, 1] at the model's input size, for onnx2tf's own output check only."""
    cfg = ctx.input_cfg
    return np.random.default_rng(0).random((20, cfg["height"], cfg["width"], cfg["channels"]), dtype=np.float32)


def _named(run: Callable[[np.ndarray], dict[str, np.ndarray]]) -> Callable[[np.ndarray], dict[str, np.ndarray]]:
    """Give the outputs their task names by position (see runner); the comparison checks every shape."""
    from biotensor_engine.models import TASK_OUTPUTS

    def named(x: np.ndarray) -> dict[str, np.ndarray]:
        out = run(x)
        values = [out[f"output_{i}"] for i in range(len(out))]
        for names in (TASK_OUTPUTS["classification"], TASK_OUTPUTS["detection"], TASK_OUTPUTS["instance-segmentation"]):
            if len(names) == len(values):
                return dict(zip(names, values, strict=True))
        return out

    return named


class TfliteBackend(Backend):
    target = "tflite"
    label = "TFLite (LiteRT)"
    step = "BT-05.01.05"
    precisions = ("fp32", "fp16", "int8")
    packages = ("onnx2tf", "tensorflow", "onnx")

    def build(self, ctx: BuildContext) -> Path:
        os.environ.setdefault("TF_CPP_MIN_LOG_LEVEL", "3")
        import onnx2tf
        import tensorflow as tf

        tf_dir = ctx.work / "saved_model"
        with _NoNetwork(_samples(ctx)):
            onnx2tf.convert(
                input_onnx_file_path=str(ctx.onnx_path),
                output_folder_path=str(tf_dir),
                non_verbose=True,
                copy_onnx_input_output_names_to_tflite=True,
                output_signaturedefs=True,
                batch_size=ctx.batch or 1,
            )
        converter = tf.lite.TFLiteConverter.from_saved_model(str(tf_dir))
        if ctx.precision == "fp16":
            converter.optimizations = [tf.lite.Optimize.DEFAULT]
            converter.target_spec.supported_types = [tf.float16]
        elif ctx.precision == "int8":
            if ctx.calibration is None:
                raise EngineError(ConvertErrorCode.CALIBRATION_INVALID, "INT8 needs calibration pictures.")
            cal = ctx.calibration.transpose(0, 2, 3, 1) if ctx.input_cfg["layout"] == "NCHW" else ctx.calibration

            def representative() -> Any:
                for i in range(cal.shape[0]):
                    yield [cal[i : i + 1].astype(np.float32)]

            converter.optimizations = [tf.lite.Optimize.DEFAULT]
            converter.representative_dataset = representative
            converter.target_spec.supported_ops = [tf.lite.OpsSet.TFLITE_BUILTINS_INT8, tf.lite.OpsSet.TFLITE_BUILTINS]
            ctx.info["calibration_pictures"] = int(cal.shape[0])
        data = converter.convert()
        out = ctx.staging / "model.tflite"
        out.write_bytes(data)
        ctx.info["converted_layout"] = "NHWC"
        return out

    def check(self, ctx: BuildContext, artifact: Path) -> list[dict[str, Any]]:
        checks: list[dict[str, Any]] = []
        try:
            it = _interpreter(artifact)
            ok, err = True, ""
        except Exception as e:  # unsupported op / corrupt flatbuffer
            ok, err = False, type(e).__name__
        checks.append({"name": "compat.loads_in_litert", "passed": ok, **({"error": err} if err else {})})
        if not ok:
            return checks
        shape = [int(v) for v in it.get_input_details()[0]["shape"]]
        cfg = ctx.input_cfg
        want = [ctx.batch or 1, cfg["height"], cfg["width"], cfg["channels"]]
        checks.append({"name": "compat.input_shape_nhwc", "passed": shape == want, "shape": shape})
        return checks

    def runner(self, artifact: Path, device: torch.device) -> Runner:
        it = _interpreter(artifact)
        inp = it.get_input_details()[0]
        details = {d["name"]: d for d in it.get_output_details()}
        sig = it.get_signature_list()
        # TFLite renames outputs ("Identity", "Identity_1", ...); the serving signature keeps them in the ONNX
        # output order (output_0, output_1, ...), which is the order of TASK_OUTPUTS.
        keys = sorted(sig["serving_default"]["outputs"], key=lambda k: int(k.rsplit("_", 1)[-1])) if sig else []
        runner_sig = it.get_signature_runner("serving_default") if sig else None
        in_key = sig["serving_default"]["inputs"][0] if sig else None

        def run(x: np.ndarray) -> dict[str, np.ndarray]:
            xin = np.ascontiguousarray(x.transpose(0, 2, 3, 1) if x.ndim == 4 and x.shape[1] in (1, 3) else x, dtype=np.float32)
            if runner_sig is not None:
                res = runner_sig(**{in_key: xin})
                values = [res[k] for k in keys]
            else:  # no signature: interpreter order
                it.resize_tensor_input(inp["index"], list(xin.shape))
                it.allocate_tensors()
                it.set_tensor(inp["index"], xin)
                it.invoke()
                values = [it.get_tensor(d["index"]) for d in details.values()]
            return {f"output_{i}": np.asarray(v, dtype=np.float32) for i, v in enumerate(values)}

        return _named(run)

    def toolchain(self) -> dict[str, str]:
        import onnx2tf
        import tensorflow as tf

        return {"onnx2tf": getattr(onnx2tf, "__version__", "?"), "tensorflow": tf.__version__}
