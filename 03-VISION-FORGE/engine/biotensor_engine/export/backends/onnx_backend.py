"""ONNX (BT-05.01.02) at FP32, FP16 (BT-05.01.07) and INT8 static quantization (BT-05.01.07 / .09).

ONNX is the Runtime's common format (TECH_STACK §2.4): it is checked here with ONNX Runtime on the
CPU execution provider, the provider every Runtime installation has.
"""

from __future__ import annotations

import shutil
from pathlib import Path
from typing import TYPE_CHECKING, Any

import numpy as np
import torch

from biotensor_engine.errors import ConvertErrorCode, EngineError
from biotensor_engine.export.backends import Backend

if TYPE_CHECKING:
    from biotensor_engine.export.convert import BuildContext, Runner

MAX_PROTOBUF_BYTES = 2 * 1024**3 - 1
STANDARD_DOMAINS = {"", "ai.onnx"}
# Operators kept in FP32 when converting to FP16: post-processing of the detectors (indices, NMS, ROI
# sampling) needs FP32 ranges, and ONNX Runtime's CPU provider has no FP16 kernel for them.
FP16_KEEP_FP32 = [
    "NonMaxSuppression",
    "RoiAlign",
    "TopK",
    "Resize",
    "Range",
    "ReduceMax",
    "ReduceMin",
    "Exp",
    "Log",
    "Softmax",
    "Sigmoid",
    "Div",
    "Sqrt",
    "Clip",
]
# INT8: quantise the compute-heavy layers only; post-processing stays FP32.
INT8_OPS = ["Conv", "MatMul", "Gemm"]


def _session(path: Path, device: torch.device) -> Any:
    import onnxruntime as ort

    providers = ["CPUExecutionProvider"]
    if device.type == "cuda":
        if "CUDAExecutionProvider" not in ort.get_available_providers():
            raise EngineError(
                ConvertErrorCode.TOOLCHAIN_MISSING,
                "ONNX Runtime on this computer has no CUDA support (onnxruntime-gpu is not installed).",
            )
        providers = [("CUDAExecutionProvider", {"device_id": device.index or 0}), "CPUExecutionProvider"]
    so = ort.SessionOptions()
    so.log_severity_level = 3
    so.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
    return ort.InferenceSession(str(path), sess_options=so, providers=providers)


def make_fp16(ctx: BuildContext, out: Path) -> None:
    """FP16 ONNX: models that offer a half-precision export graph are traced that way (BT-04 detectors: the ONNX
    Runtime float16 converter breaks their If sub-graphs); other models go through the float16 converter."""
    make = getattr(ctx.native.model, "export_module", None)
    if callable(make):
        from biotensor_engine.export.convert import export_onnx_module

        export_onnx_module(make("fp16"), ctx.task, ctx.input_cfg, out, ctx.opset, ctx.batch)
        ctx.info["fp16_method"] = "half-precision trace of backbone and heads"
    else:
        to_fp16(ctx.onnx_path, out)
        ctx.info["fp16_method"] = "onnxruntime float16 converter (FP32 inputs / outputs)"


def to_fp16(src: Path, out: Path) -> None:
    """FP16 weights and compute, FP32 inputs / outputs; post-processing operators stay FP32."""
    import onnx
    from onnxruntime.transformers.float16 import convert_float_to_float16

    half = convert_float_to_float16(onnx.load(str(src)), keep_io_types=True, op_block_list=FP16_KEEP_FP32)
    _toposort(half.graph)  # the converter appends its input casts at the end; ONNX requires topological order
    onnx.save(half, str(out))


def _toposort(graph: Any, outer: frozenset[str] = frozenset()) -> None:
    """Reorder nodes so each comes after the nodes producing its inputs, in sub-graphs (Loop / If) too.

    The ONNX Runtime float16 converter and quantizer insert Cast / QDQ nodes at the end of a graph, which the
    ONNX specification forbids; Runtime implementations may reject such files.
    """
    known = set(outer) | {i.name for i in graph.input} | {t.name for t in graph.initializer} | {""}
    pending = list(graph.node)
    ordered = []
    while pending:
        rest = []
        for node in pending:
            needs = set(node.input) | _outer_inputs(node)
            if needs <= known:
                ordered.append(node)
                known.update(node.output)
            else:
                rest.append(node)
        if len(rest) == len(pending):  # a cycle or a missing input: leave it for the checker to report
            ordered.extend(rest)
            break
        pending = rest
    del graph.node[:]
    graph.node.extend(ordered)
    visible = frozenset(known)
    for node in graph.node:
        for attr in node.attribute:
            for g in ([attr.g] if attr.HasField("g") else []) + list(attr.graphs):
                _toposort(g, visible)


def _outer_inputs(node: Any) -> set[str]:
    """Names a Loop / If / Scan body reads from the enclosing graph."""
    names: set[str] = set()
    for attr in node.attribute:
        for g in ([attr.g] if attr.HasField("g") else []) + list(attr.graphs):
            local = {i.name for i in g.input} | {t.name for t in g.initializer}
            for n in g.node:
                local.update(n.output)
            for n in g.node:
                names.update(i for i in (set(n.input) | _outer_inputs(n)) if i and i not in local)
    return names


def quantize_int8(ctx: BuildContext, out: Path) -> None:
    """Static INT8 (QDQ) with ONNX Runtime: per-channel INT8 weights, UINT8 activations calibrated on pictures."""
    from onnxruntime.quantization import CalibrationMethod, QuantFormat, QuantType, quantize_static
    from onnxruntime.quantization.shape_inference import quant_pre_process

    if ctx.calibration is None:
        raise EngineError(ConvertErrorCode.CALIBRATION_INVALID, "INT8 needs calibration pictures.")
    import onnx

    pre = ctx.work / "model.pre.onnx"
    quant_pre_process(str(ctx.onnx_path), str(pre), skip_symbolic_shape=True)
    # Detectors: quantise the backbone only; region proposals and heads lose too much in INT8 (measured).
    scope = getattr(ctx.native.model, "int8_node_scope", None)
    nodes = [n.name for n in onnx.load(str(pre), load_external_data=False).graph.node if scope in n.name] if scope else None
    quantize_static(
        str(pre),
        str(out),
        _Calibration(ctx.calibration, ctx.batch, "images"),
        quant_format=QuantFormat.QDQ,
        per_channel=True,
        activation_type=QuantType.QUInt8,
        weight_type=QuantType.QInt8,
        op_types_to_quantize=INT8_OPS,
        calibrate_method=CalibrationMethod.MinMax,
        nodes_to_quantize=nodes,
    )
    model = onnx.load(str(out))
    _toposort(model.graph)
    onnx.save(model, str(out))
    ctx.info["calibration_pictures"] = int(ctx.calibration.shape[0])
    ctx.info["quantization"] = {
        "format": "QDQ",
        "weights": "int8 per-channel",
        "activations": "uint8",
        "method": "MinMax",
        "operators": INT8_OPS,
        "scope": scope or "whole model",
    }


class _Calibration:
    """onnxruntime.quantization CalibrationDataReader over preprocessed pictures."""

    def __init__(self, data: np.ndarray, batch: int | None, name: str) -> None:
        step = batch or 1
        self._items = iter([{name: data[i : i + step].astype(np.float32)} for i in range(0, data.shape[0], step)])

    def get_next(self) -> dict[str, np.ndarray] | None:
        return next(self._items, None)


class OnnxBackend(Backend):
    target = "onnx"
    label = "ONNX"
    step = "BT-05.01.02"
    precisions = ("fp32", "fp16", "int8")
    supports_cuda = True
    packages = ("onnx", "onnxruntime")

    def build(self, ctx: BuildContext) -> Path:
        out = ctx.staging / "model.onnx"
        if ctx.precision == "fp32":
            shutil.copyfile(ctx.onnx_path, out)
        elif ctx.precision == "fp16":
            make_fp16(ctx, out)
        else:
            quantize_int8(ctx, out)
        ctx.info["opset"] = ctx.opset
        return out

    def check(self, ctx: BuildContext, artifact: Path) -> list[dict[str, Any]]:
        import onnx

        checks: list[dict[str, Any]] = []
        size = artifact.stat().st_size
        checks.append({"name": "compat.size_below_protobuf_limit", "passed": size <= MAX_PROTOBUF_BYTES, "bytes": size})
        try:
            onnx.checker.check_model(str(artifact), full_check=True)
            ok, detail = True, ""
        except (onnx.checker.ValidationError, onnx.shape_inference.InferenceError) as e:
            ok, detail = False, type(e).__name__
        checks.append({"name": "compat.onnx_checker", "passed": ok, **({"error": detail} if detail else {})})
        model = onnx.load(str(artifact), load_external_data=False)
        external = [t.name for t in model.graph.initializer if t.data_location == onnx.TensorProto.EXTERNAL]
        checks.append({"name": "compat.no_external_data", "passed": not external, "external_tensors": len(external)})
        opsets = {o.domain or "ai.onnx": o.version for o in model.opset_import}
        domains = {n.domain for n in model.graph.node}
        checks.append(
            {
                "name": "compat.standard_operators_only",
                "passed": domains <= STANDARD_DOMAINS,
                "domains": sorted(d or "ai.onnx" for d in domains),
            }
        )
        checks.append({"name": "compat.opset", "passed": opsets.get("ai.onnx") == ctx.opset, "opset": opsets.get("ai.onnx")})
        inp = model.graph.input[0].type.tensor_type.shape.dim
        cfg = ctx.input_cfg
        want = (
            [cfg["channels"], cfg["height"], cfg["width"]]
            if cfg["layout"] == "NCHW"
            else [cfg["height"], cfg["width"], cfg["channels"]]
        )
        got = [d.dim_value for d in inp[1:]]
        batch = inp[0].dim_value or None
        checks.append(
            {"name": "compat.input_shape", "passed": got == want and batch == ctx.batch, "shape": [batch or "batch", *got]}
        )
        try:
            _session(artifact, torch.device("cpu"))
            ok, detail = True, ""
        except Exception as e:  # ORT raises its own types for unsupported operators / types
            ok, detail = False, type(e).__name__
        checks.append({"name": "compat.loads_on_cpu_runtime", "passed": ok, **({"error": detail} if detail else {})})
        return checks

    def runner(self, artifact: Path, device: torch.device) -> Runner:
        sess = _session(artifact, device)
        names = [o.name for o in sess.get_outputs()]
        inp = sess.get_inputs()[0].name

        def run(x: np.ndarray) -> dict[str, np.ndarray]:
            return dict(zip(names, sess.run(None, {inp: x.astype(np.float32)}), strict=True))

        return run

    def toolchain(self) -> dict[str, str]:
        import onnx
        import onnxruntime

        return {
            "onnx": onnx.__version__,
            "onnxruntime": onnxruntime.__version__,
            "exporter": f"torch.onnx {torch.__version__} (TorchScript)",
        }
