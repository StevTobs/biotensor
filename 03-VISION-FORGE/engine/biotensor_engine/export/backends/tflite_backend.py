"""TFLite / LiteRT (BT-05.01.05): ONNX → TensorFlow (onnx2tf) → .tflite, checked with the LiteRT interpreter.

onnx2tf turns NCHW graphs into NHWC, so the converted model takes pictures as [N, H, W, C]; the descriptor
records the converted layout and the runner transposes inputs, which keeps the manifest's preprocessing the same.
INT8 is full-integer post-training quantization with a representative dataset (the calibration pictures);
inputs and outputs stay float32.
"""

from __future__ import annotations

import os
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
    it = Interpreter(model_path=str(path), num_threads=os.cpu_count() or 1)
    it.allocate_tensors()
    return it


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
        outs = it.get_output_details()
        from biotensor_engine.models import TASK_OUTPUTS

        def _name(d: dict[str, Any]) -> str:
            n = d["name"]
            for k in TASK_OUTPUTS["instance-segmentation"] + TASK_OUTPUTS["classification"]:
                if k in n:
                    return k
            return n

        def run(x: np.ndarray) -> dict[str, np.ndarray]:
            xin = x.transpose(0, 2, 3, 1) if x.ndim == 4 and x.shape[1] in (1, 3) else x
            it.resize_tensor_input(inp["index"], list(xin.shape))
            it.allocate_tensors()
            it.set_tensor(inp["index"], np.ascontiguousarray(xin, dtype=np.float32))
            it.invoke()
            return {_name(d): np.asarray(it.get_tensor(d["index"]), dtype=np.float32) for d in outs}

        return run

    def toolchain(self) -> dict[str, str]:
        import onnx2tf
        import tensorflow as tf

        return {"onnx2tf": getattr(onnx2tf, "__version__", "?"), "tensorflow": tf.__version__}
