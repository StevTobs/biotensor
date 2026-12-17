"""Hailo HEF (BT-05.01.06): ONNX → Hailo Dataflow Compiler (parse → INT8 optimize → compile) → model.hef.

The Dataflow Compiler is proprietary, distributed by Hailo to registered developers and runs on Linux x86-64
only; it is not on PyPI and its licence is under review (AI_LICENSE_REVIEW L-02). This backend therefore
reports the toolchain as missing everywhere it is not installed, and the pipeline below has NOT been run:
it follows Hailo's documented ClientRunner flow and must be verified on a machine with the DFC before release.
HEF files run only on Hailo hardware, so there is no local reference inference: the check is structural.
"""

from __future__ import annotations

import platform
from pathlib import Path
from typing import TYPE_CHECKING, Any

import numpy as np
import torch

from biotensor_engine.errors import ConvertErrorCode, EngineError
from biotensor_engine.export.backends import Backend

if TYPE_CHECKING:
    from biotensor_engine.export.convert import BuildContext, Runner

HW_ARCH = "hailo8"


class HailoBackend(Backend):
    target = "hailo-hef"
    label = "Hailo HEF"
    step = "BT-05.01.06"
    precisions = ("int8",)
    packages = ("hailo_sdk_client",)

    def missing(self) -> str | None:
        if platform.system() != "Linux":
            return "Hailo HEF conversion needs the Hailo Dataflow Compiler, which runs on Linux only."
        return super().missing()

    def hardware_tag(self, device: torch.device, task: str = "") -> str | None:
        return HW_ARCH

    def build(self, ctx: BuildContext) -> Path:
        from hailo_sdk_client import ClientRunner

        if ctx.calibration is None:
            raise EngineError(ConvertErrorCode.CALIBRATION_INVALID, "Hailo needs calibration pictures.")
        runner = ClientRunner(hw_arch=HW_ARCH)
        runner.translate_onnx_model(str(ctx.onnx_path), "model")
        cal = ctx.calibration.transpose(0, 2, 3, 1).astype(np.float32)  # DFC expects NHWC calibration data
        runner.optimize(cal)
        hef = runner.compile()
        out = ctx.staging / "model.hef"
        out.write_bytes(hef)
        return out

    def check(self, ctx: BuildContext, artifact: Path) -> list[dict[str, Any]]:
        return [{"name": "compat.hef_written", "passed": artifact.stat().st_size > 0}]

    def runner(self, artifact: Path, device: torch.device) -> Runner:
        raise EngineError(ConvertErrorCode.TOOLCHAIN_MISSING, "HEF models run only on Hailo hardware.")
