from __future__ import annotations

from enum import StrEnum


class RuntimeErrorCode(StrEnum):
    """BT-RUN-02xx come from the package checks (biotensor_package); 03xx are the runtime's own."""

    NO_USABLE_MODEL = "BT-RUN-0301"  # no model file in the package runs on this computer
    PICTURE_UNREADABLE = "BT-RUN-0302"
    SOURCE_UNAVAILABLE = "BT-RUN-0303"  # camera / video / RTSP cannot be opened
    NOT_ENTITLED = "BT-RUN-0204"  # same meaning as the package check: the licence does not include this
    MODEL_NOT_LOADED = "BT-RUN-0304"
    LIMIT_REACHED = "BT-RUN-0305"  # Free: one model per process
    INVALID_REQUEST = "BT-RUN-0306"


class RuntimeFailure(Exception):
    """An expected failure with a stable code; ``message`` is safe to show (no absolute paths)."""

    def __init__(self, code: RuntimeErrorCode | str, message: str, http_status: int = 400) -> None:
        super().__init__(f"{code}: {message}")
        self.code = str(code.value if isinstance(code, RuntimeErrorCode) else code)
        self.message = message
        self.http_status = http_status
