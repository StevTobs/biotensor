"""TensorRT engine (BT-05.01.03): built and checked on the NVIDIA GPU of this computer.

A TensorRT engine only runs on the GPU architecture (and TensorRT major version) it was built for, so the
variant name carries the compute capability (e.g. ``tensorrt-fp16-sm120``) and the descriptor records both.
The network is built strongly typed: precision comes from the ONNX graph (FP32, the FP16 graph of
BT-05.01.07, or the calibrated QDQ INT8 graph), which is the form newer TensorRT versions require.
TensorRT is NVIDIA-licensed (AI_LICENSE_REVIEW: 🟡); it is used on the customer's computer, never shipped here.

R-CNN detectors (detection, instance segmentation) cannot become a TensorRT engine file: RoiAlign needs a plugin
library that the pip TensorRT lacks, and the post-processing has data-dependent shapes inside ``If`` subgraphs that
the TensorRT builder refuses (MODEL_CONVERSION §5). For them the TensorRT target produces the ONNX graph for the
ONNX Runtime TensorRT Execution Provider (variant ``tensorrt-<precision>-ep``): the Runtime builds the TensorRT
engine for the GPU it runs on (cached) and leaves the operators in ``EP_EXCLUDED_OPS`` to CUDA. Measured on an
RTX 5050: Faster R-CNN 361 ms CPU -> 14.5 ms, Mask R-CNN 1377 ms -> 21.5 ms per picture.
"""

from __future__ import annotations

from pathlib import Path
from typing import TYPE_CHECKING, Any

import numpy as np
import torch

from biotensor_engine.errors import ConvertErrorCode, EngineError
from biotensor_engine.export.backends import Backend

if TYPE_CHECKING:
    from biotensor_engine.export.convert import BuildContext, Runner

WORKSPACE_BYTES = 1 << 30
EP_TASKS = frozenset({"detection", "instance-segmentation"})
EP_TAG = "ep"
EP_EXCLUDED_OPS = ("RoiAlign", "NonMaxSuppression", "NonZero")  # run by CUDA inside the TensorRT EP session
MAX_DYNAMIC_BATCH = 16


def _trt() -> Any:
    import tensorrt

    # Register TensorRT's own plugin library (ROIAlign, used by the R-CNN detectors, is a plugin there).
    tensorrt.init_libnvinfer_plugins(tensorrt.Logger(tensorrt.Logger.ERROR), "")
    return tensorrt


def _logger(trt: Any) -> Any:
    return trt.Logger(trt.Logger.ERROR)


class TensorRtBackend(Backend):
    target = "tensorrt"
    label = "TensorRT"
    step = "BT-05.01.03"
    precisions = ("fp32", "fp16", "int8")
    supports_cuda = True
    packages = ("tensorrt", "onnx", "onnxruntime")

    def missing(self) -> str | None:
        reason = super().missing()
        if reason is None and not torch.cuda.is_available():
            return "TensorRT needs an NVIDIA GPU with CUDA, which this computer does not have."
        return reason

    def hardware_tag(self, device: torch.device, task: str = "") -> str | None:
        if task in EP_TASKS:
            return EP_TAG  # the engine is built by the Runtime on the GPU it runs on
        if device.type != "cuda":
            raise EngineError(ConvertErrorCode.UNSUPPORTED_TARGET, "TensorRT engines are built on a GPU: choose device cuda.")
        major, minor = torch.cuda.get_device_capability(device)
        return f"sm{major}{minor}"

    def build(self, ctx: BuildContext) -> Path:
        if ctx.task in EP_TASKS:
            return self._build_ep(ctx)
        trt = _trt()
        src = ctx.onnx_path
        if ctx.precision != "fp32":
            from biotensor_engine.export.backends.onnx_backend import make_fp16, quantize_int8

            src = ctx.work / f"model.{ctx.precision}.onnx"
            (make_fp16(ctx, src) if ctx.precision == "fp16" else quantize_int8(ctx, src, signed_activations=True))
        logger = _logger(trt)
        builder = trt.Builder(logger)
        flags = 1 << int(trt.NetworkDefinitionCreationFlag.STRONGLY_TYPED)
        network = builder.create_network(flags)
        parser = trt.OnnxParser(network, logger)
        if not parser.parse_from_file(str(src)):
            import re

            ops = sorted({parser.get_error(i).node_operator() for i in range(parser.num_errors)} - {""})
            reason = parser.get_error(0).desc() if parser.num_errors else ""
            reason = re.sub(r"[A-Za-z]:[\\/][^\s'\"]*|/[^\s'\"]+/[^\s'\"]*", "<path>", reason)[:200]  # no paths
            if "nvinfer_vc_plugin" in reason:
                reason = "this TensorRT installation lacks its plugin library nvinfer_vc_plugin (full TensorRT SDK needed)"
            detail = "; ".join(x for x in ("operators: " + ", ".join(ops) if ops else "", reason) if x)
            raise EngineError(
                ConvertErrorCode.INCOMPATIBLE_MODEL, f"TensorRT cannot import this model{f' ({detail})' if detail else ''}."
            )
        config = builder.create_builder_config()
        config.set_memory_pool_limit(trt.MemoryPoolType.WORKSPACE, WORKSPACE_BYTES)
        if hasattr(trt.BuilderFlag, "TF32"):
            # TensorRT runs FP32 convolutions / matmuls in TF32 by default (10-bit mantissa). An FP32 engine must
            # compute in FP32: measured on the segmentation fixture, TF32 moved logits by 1.3e-3 and flipped masks.
            config.clear_flag(trt.BuilderFlag.TF32)
        ctx.info["tf32"] = False
        inp = network.get_input(0)
        if ctx.batch is None:
            shape = tuple(inp.shape)[1:]
            profile = builder.create_optimization_profile()
            profile.set_shape(inp.name, (1, *shape), (4, *shape), (MAX_DYNAMIC_BATCH, *shape))
            config.add_optimization_profile(profile)
            ctx.info["max_batch"] = MAX_DYNAMIC_BATCH
        with torch.cuda.device(ctx.device):
            serialized = builder.build_serialized_network(network, config)
        if serialized is None:
            raise EngineError(
                ConvertErrorCode.INCOMPATIBLE_MODEL, "TensorRT could not build an engine for this model on this GPU."
            )
        out = ctx.staging / "model.engine"
        out.write_bytes(bytes(serialized))
        major, minor = torch.cuda.get_device_capability(ctx.device)
        ctx.info["gpu"] = {"name": torch.cuda.get_device_name(ctx.device), "compute_capability": f"{major}.{minor}"}
        ctx.info["tensorrt_version"] = trt.__version__
        return out

    def _build_ep(self, ctx: BuildContext) -> Path:
        from biotensor_engine.export.backends.onnx_backend import OnnxBackend

        if ctx.precision == "int8":
            raise EngineError(
                ConvertErrorCode.UNSUPPORTED_TARGET,
                "TensorRT for detection / segmentation models supports fp32 and fp16; int8 is available as ONNX.",
            )
        out = OnnxBackend().build(ctx)
        ctx.info["execution"] = {
            "runtime": "onnxruntime",
            "provider": "TensorrtExecutionProvider",
            "excluded_operators": list(EP_EXCLUDED_OPS),
            "note": "the TensorRT engine is built for the GPU of the computer that runs the model, on first load",
        }
        return out

    def check(self, ctx: BuildContext, artifact: Path) -> list[dict[str, Any]]:
        if artifact.suffix == ".onnx":
            from biotensor_engine.export.backends.onnx_backend import OnnxBackend

            return OnnxBackend().check(ctx, artifact)
        trt = _trt()
        runtime = trt.Runtime(_logger(trt))
        engine = runtime.deserialize_cuda_engine(artifact.read_bytes())
        checks: list[dict[str, Any]] = [{"name": "compat.engine_deserializes", "passed": engine is not None}]
        if engine is None:
            return checks
        names = [engine.get_tensor_name(i) for i in range(engine.num_io_tensors)]
        from biotensor_engine.models import TASK_OUTPUTS

        checks.append({"name": "compat.output_names", "passed": set(TASK_OUTPUTS[ctx.task]) <= set(names), "tensors": names})
        major, minor = torch.cuda.get_device_capability(ctx.device)
        checks.append(
            {
                "name": "compat.built_for_this_gpu",
                "passed": True,
                "compute_capability": f"{major}.{minor}",
                "note": "the engine runs only on GPUs with this compute capability and TensorRT "
                + trt.__version__.split(".")[0]
                + ".x",
            }
        )
        return checks

    def runner(self, artifact: Path, device: torch.device) -> Runner:
        if artifact.suffix == ".onnx":  # TensorRT EP graph: checked here with ONNX Runtime; the GPU run is the Runtime's
            from biotensor_engine.export.backends.onnx_backend import OnnxBackend

            return OnnxBackend().runner(artifact, torch.device("cpu"))
        trt = _trt()
        runtime = trt.Runtime(_logger(trt))
        engine = runtime.deserialize_cuda_engine(artifact.read_bytes())
        if engine is None:
            raise EngineError(ConvertErrorCode.INCOMPATIBLE_MODEL, "The TensorRT engine does not load on this GPU.")
        context = engine.create_execution_context()
        names = [engine.get_tensor_name(i) for i in range(engine.num_io_tensors)]
        inputs = [n for n in names if engine.get_tensor_mode(n) == trt.TensorIOMode.INPUT]
        outputs = [n for n in names if engine.get_tensor_mode(n) == trt.TensorIOMode.OUTPUT]
        dev = device if device.index is not None else torch.device("cuda", 0)

        class _Alloc(trt.IOutputAllocator):  # outputs whose size depends on the data
            def __init__(self) -> None:
                super().__init__()
                self.buffers: dict[str, torch.Tensor] = {}
                self.shapes: dict[str, tuple[int, ...]] = {}

            def reallocate_output(self, name: str, memory: int, size: int, alignment: int) -> int:
                buf = torch.empty(max(size, 1), dtype=torch.uint8, device=dev)
                self.buffers[name] = buf
                return buf.data_ptr()

            def notify_shape(self, name: str, shape: Any) -> None:
                self.shapes[name] = tuple(shape)

        def run(x: np.ndarray) -> dict[str, np.ndarray]:
            stream = torch.cuda.Stream(dev)
            xin = torch.from_numpy(np.ascontiguousarray(x, dtype=np.float32)).to(dev)
            context.set_input_shape(inputs[0], tuple(xin.shape))
            context.set_tensor_address(inputs[0], xin.data_ptr())
            alloc = _Alloc()
            fixed: dict[str, torch.Tensor] = {}
            for n in outputs:
                shape = tuple(context.get_tensor_shape(n))
                dtype = torch.from_numpy(np.empty(0, dtype=trt.nptype(engine.get_tensor_dtype(n)))).dtype
                if -1 in shape:
                    context.set_output_allocator(n, alloc)
                else:
                    fixed[n] = torch.empty(shape, dtype=dtype, device=dev)
                    context.set_tensor_address(n, fixed[n].data_ptr())
            if not context.execute_async_v3(stream.cuda_stream):
                raise EngineError(ConvertErrorCode.CONVERSION_FAILED, "TensorRT inference failed.")
            stream.synchronize()
            res: dict[str, np.ndarray] = {}
            for n in outputs:
                if n in fixed:
                    res[n] = fixed[n].float().cpu().numpy()
                else:
                    np_type = trt.nptype(engine.get_tensor_dtype(n))
                    count = int(np.prod(alloc.shapes[n]))
                    raw = alloc.buffers[n][: count * np.dtype(np_type).itemsize].cpu().numpy()
                    res[n] = raw.view(np_type).reshape(alloc.shapes[n]).astype(np.float32)
            return res

        return run

    def toolchain(self) -> dict[str, str]:
        return {"tensorrt": _trt().__version__, "cuda": str(torch.version.cuda)}
