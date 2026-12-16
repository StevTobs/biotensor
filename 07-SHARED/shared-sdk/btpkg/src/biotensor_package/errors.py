from __future__ import annotations

from enum import StrEnum


class PackageErrorCode(StrEnum):
    """Codes from RUNTIME_ARCHITECTURE §2 (0201-0204) plus the package checks of BT-05.01.14 / .17."""

    FILE_MISMATCH = "BT-RUN-0201"  # a listed file is missing, or its size / SHA-256 differs
    UNSUPPORTED_FORMAT = "BT-RUN-0202"  # unknown format major version
    RUNTIME_TOO_OLD = "BT-RUN-0203"  # runtime.min_version is newer than this runtime
    NOT_ENTITLED = "BT-RUN-0204"  # runtime.requires is not in the licence
    INVALID_PACKAGE = "BT-RUN-0205"  # not a zip, unsafe path, unlisted file, too large, manifest invalid
    SIGNATURE_INVALID = "BT-RUN-0206"  # signature does not verify, or an untrusted / missing one where required


class PackageError(Exception):
    """A package that must not be used. ``message`` never contains absolute paths."""

    def __init__(self, code: PackageErrorCode, message: str) -> None:
        super().__init__(f"{code.value}: {message}")
        self.code = code
        self.message = message
