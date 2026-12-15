"""OpenVINO IR (BT-05.01.04): model.xml + model.bin, checked with the OpenVINO CPU plugin.

FP32 and FP16 come from the traced ONNX graph (FP16 = compressed weights; the CPU plugin computes in FP32 or
BF16 as the hardware allows). INT8 reuses the calibrated QDQ ONNX graph of BT-05.01.07, which OpenVINO runs as
real INT8. OpenVINO telemetry is switched off for this process before the library is imported.
"""

from __future__ import annotations

import os
from pathlib import Path
from typing import TYPE_CHECKING, Any

import numpy as np
import torch

from biotensor_engine.export.backends import Backend

if TYPE_CHECKING:
    from biotensor_engine.export.convert import BuildContext, Runner


def _ov() -> Any:
    # Never send usage data from a customer's computer (Local AI policy); this only affects this process.
    os.environ["OPENVINO_TELEMETRY"] = "0"
    os.environ["OV_TELEMETRY"] = "0"
    import openvino

    return openvino


def _core() -> Any:
    """An OpenVINO Core that reads weights into memory instead of mapping model.bin: a mapped file stays locked
    on Windows, and the checked variant could then not be moved into place (seen on the first real run)."""
    core = _ov().Core()
    core.set_property({"ENABLE_MMAP": False})
    return core


class OpenVinoBackend(Backend):
    target = "openvino"
    label = "OpenVINO"
    step = "BT-05.01.04"
    precisions = ("fp32", "fp16", "int8")
    packages = ("openvino", "onnx", "onnxruntime")

    def build(self, ctx: BuildContext) -> Path:
        ov = _ov()
        src = ctx.onnx_path
        if ctx.precision == "int8":
            from biotensor_engine.export.backends.onnx_backend import quantize_int8

            src = ctx.work / "model.int8.onnx"
            quantize_int8(ctx, src)
        model = ov.convert_model(str(src))
        xml = ctx.staging / "model.xml"
        ov.save_model(model, str(xml), compress_to_fp16=ctx.precision == "fp16")
        return xml

    def files(self, staging: Path, artifact: Path) -> list[Path]:
        return [artifact, artifact.with_suffix(".bin")]

    def check(self, ctx: BuildContext, artifact: Path) -> list[dict[str, Any]]:
        core = _core()
        checks: list[dict[str, Any]] = []
        model = core.read_model(str(artifact))
        shape = model.inputs[0].get_partial_shape()
        dims = [d.get_length() if d.is_static else None for d in shape]
        cfg = ctx.input_cfg
        want = (
            [cfg["channels"], cfg["height"], cfg["width"]]
            if cfg["layout"] == "NCHW"
            else [cfg["height"], cfg["width"], cfg["channels"]]
        )
        checks.append(
            {
                "name": "compat.input_shape",
                "passed": dims[1:] == want and dims[0] == ctx.batch,
                "shape": [dims[0] or "batch", *dims[1:]],
            }
        )
        names = sorted(n for o in model.outputs for n in o.get_names())
        from biotensor_engine.models import TASK_OUTPUTS

        checks.append({"name": "compat.output_names", "passed": set(TASK_OUTPUTS[ctx.task]) <= set(names), "outputs": names})
        if ctx.precision == "fp16":
            # read from the saved IR: newer OpenVINO versions decompress FP16 weights when a model is read
            import re

            xml_text = artifact.read_text(encoding="utf-8", errors="replace")
            types = sorted(set(re.findall(r'<layer[^>]*type="Const"[^>]*>\s*<data[^>]*element_type="(\w+)"', xml_text)))
            checks.append({"name": "compat.weights_fp16", "passed": "f16" in types, "constant_types": types})
        if ctx.precision == "int8":
            fq = sum(1 for op in model.get_ops() if op.get_type_name() == "FakeQuantize")
            checks.append({"name": "compat.int8_layers", "passed": fq > 0, "fake_quantize_nodes": fq})
        try:
            core.compile_model(model, "CPU")
            ok, err = True, ""
        except Exception as e:  # unsupported operation on this plugin
            ok, err = False, type(e).__name__
        checks.append({"name": "compat.compiles_on_cpu_plugin", "passed": ok, **({"error": err} if err else {})})
        return checks

    def runner(self, artifact: Path, device: torch.device) -> Runner:
        compiled = _core().compile_model(str(artifact), "CPU")
        outs = [(next(iter(o.get_names())), o) for o in compiled.outputs]
        request = compiled.create_infer_request()

        def run(x: np.ndarray) -> dict[str, np.ndarray]:
            res = request.infer({0: x.astype(np.float32)})
            return {name: np.array(res[o]) for name, o in outs}

        return run

    def toolchain(self) -> dict[str, str]:
        return {"openvino": _ov().__version__}
