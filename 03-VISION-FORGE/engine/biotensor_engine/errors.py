"""Error codes for the AI Engine (DEVELOPMENT_STANDARD §2: prefix ENG, 3xxx = training / inference, 4xxx = export)."""

from __future__ import annotations

from enum import StrEnum
from typing import Any


class ExportErrorCode(StrEnum):
    CHECKPOINT_NOT_FOUND = "BT-ENG-4001"
    CHECKPOINT_UNREADABLE = "BT-ENG-4002"
    UNSAFE_CONTENT = "BT-ENG-4003"
    UNSUPPORTED_FRAMEWORK = "BT-ENG-4004"
    UNSUPPORTED_ARCHITECTURE = "BT-ENG-4005"
    UNSUPPORTED_TASK = "BT-ENG-4006"
    INVALID_PARAMETERS = "BT-ENG-4007"
    INVALID_CONFIGURATION = "BT-ENG-4008"
    FILE_TOO_LARGE = "BT-ENG-4009"
    INCOMPATIBLE_VERSION = "BT-ENG-4010"
    INVALID_OUTPUT_PATH = "BT-ENG-4011"
    OUTPUT_EXISTS = "BT-ENG-4012"
    INSUFFICIENT_DISK_SPACE = "BT-ENG-4013"
    PERMISSION_DENIED = "BT-ENG-4014"
    WRITE_FAILED = "BT-ENG-4015"
    RELOAD_FAILED = "BT-ENG-4016"
    CONSISTENCY_FAILED = "BT-ENG-4017"
    DEVICE_UNAVAILABLE = "BT-ENG-4018"
    ARTIFACT_CORRUPTED = "BT-ENG-4019"


class TrainErrorCode(StrEnum):
    INVALID_CONFIGURATION = "BT-ENG-3001"
    DATASET_TOO_SMALL = "BT-ENG-3002"
    IMAGE_UNREADABLE = "BT-ENG-3003"
    PRETRAINED_MISSING = "BT-ENG-3004"
    PRETRAINED_INVALID = "BT-ENG-3005"
    OUT_OF_MEMORY = "BT-ENG-3006"
    DEVICE_UNAVAILABLE = "BT-ENG-3007"
    WRITE_FAILED = "BT-ENG-3008"
    CANCELLED = "BT-ENG-3009"
    INTERNAL = "BT-ENG-3010"


class ConvertErrorCode(StrEnum):
    """BT-05.01.02-17: converting a native export to deployment formats and packaging it."""

    UNSUPPORTED_TARGET = "BT-ENG-4101"  # format / precision combination not offered
    TOOLCHAIN_MISSING = "BT-ENG-4102"  # the converter or its runtime is not installed on this computer
    CONVERSION_FAILED = "BT-ENG-4103"  # the converter refused the model
    INCOMPATIBLE_MODEL = "BT-ENG-4104"  # compatibility check: operator / shape / size not supported by the target
    CALIBRATION_INVALID = "BT-ENG-4105"  # INT8 calibration pictures missing, unreadable or too few
    CONSISTENCY_FAILED = "BT-ENG-4106"  # converted model does not reproduce the native model
    ACCURACY_DROP = "BT-ENG-4107"  # measured accuracy dropped more than allowed
    PACKAGE_INVALID = "BT-ENG-4108"  # deployment package failed its checks (manifest, hash, size, path)
    SIGNATURE_INVALID = "BT-ENG-4109"  # integrity: signature missing / wrong / unknown key


class EngineError(Exception):
    """An expected failure with a stable code.

    ``message`` is shown to the user, so it must never contain absolute paths,
    stack traces or file contents: only file names and what to do next.
    """

    def __init__(
        self, code: ExportErrorCode | TrainErrorCode | ConvertErrorCode, message: str, *, report: dict[str, Any] | None = None
    ) -> None:
        super().__init__(f"{code.value}: {message}")
        self.code = code
        self.message = message
        self.report = report
