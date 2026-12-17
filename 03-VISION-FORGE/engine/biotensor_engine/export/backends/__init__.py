"""Deployment-format backends for convert(): one module per target (BT-05.01.02-06).

A backend turns the fp32 ONNX graph traced from the native model into its own format, checks the file against
its runtime (BT-05.01.10) and runs it. Backends import their toolchain lazily: a missing optional package makes
that one target unavailable (BT-ENG-4102), it never breaks the engine.
"""

from __future__ import annotations

import importlib.util
from pathlib import Path
from typing import TYPE_CHECKING, Any

import torch

from biotensor_engine.errors import ConvertErrorCode, EngineError

if TYPE_CHECKING:
    from biotensor_engine.export.convert import BuildContext, Runner


class Backend:
    target = ""
    label = ""
    step = ""  # Checklist code of the format
    precisions: tuple[str, ...] = ("fp32",)
    needs_calibration = True  # INT8 uses calibration pictures
    supports_cuda = False
    packages: tuple[str, ...] = ()  # import names that must be installed

    def missing(self) -> str | None:
        absent = [p for p in self.packages if importlib.util.find_spec(p) is None]
        if absent:
            return f"{self.label} conversion needs {', '.join(absent)}, which is not installed on this computer."
        return None

    def hardware_tag(self, device: torch.device, task: str = "") -> str | None:
        return None

    def build(self, ctx: BuildContext) -> Path:
        raise NotImplementedError

    def files(self, staging: Path, artifact: Path) -> list[Path]:
        return [artifact]

    def check(self, ctx: BuildContext, artifact: Path) -> list[dict[str, Any]]:
        return []

    def runner(self, artifact: Path, device: torch.device) -> Runner:
        raise NotImplementedError

    def toolchain(self) -> dict[str, str]:
        return {}


def _registry() -> dict[str, Backend]:
    from biotensor_engine.export.backends.hailo_backend import HailoBackend
    from biotensor_engine.export.backends.onnx_backend import OnnxBackend
    from biotensor_engine.export.backends.openvino_backend import OpenVinoBackend
    from biotensor_engine.export.backends.tensorrt_backend import TensorRtBackend
    from biotensor_engine.export.backends.tflite_backend import TfliteBackend

    return {b.target: b for b in (OnnxBackend(), OpenVinoBackend(), TensorRtBackend(), TfliteBackend(), HailoBackend())}


def get_backend(target: str) -> Backend:
    backends = _registry()
    if target not in backends:
        raise EngineError(ConvertErrorCode.UNSUPPORTED_TARGET, f"Unknown target format; choose one of {', '.join(backends)}.")
    return backends[target]


def available_targets() -> list[dict[str, Any]]:
    """What this computer can convert to (shown before the user picks a format)."""
    out = []
    for b in _registry().values():
        reason = b.missing()
        out.append(
            {
                "target": b.target,
                "label": b.label,
                "step": b.step,
                "precisions": list(b.precisions),
                "available": reason is None,
                "reason": reason,
                "cuda": b.supports_cuda,
            }
        )
    return out
