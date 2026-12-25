"""manifest.json: schema validation, version rules and the canonical bytes that are signed."""

from __future__ import annotations

import json
from functools import cache
from importlib import resources
from typing import Any

from biotensor_package.errors import PackageError, PackageErrorCode

FORMAT = "btpkg"
FORMAT_VERSION = "1.2"  # newest minor this library reads and writes; 1.2 = created_by.edition "education"
SUPPORTED_MAJOR = 1


@cache
def _validator() -> Any:
    from jsonschema import Draft202012Validator, FormatChecker

    # A copy of 07-SHARED/api-contracts/model-package.schema.json; validate_contracts.py fails if they differ.
    schema = json.loads(resources.files("biotensor_package").joinpath("model-package.schema.json").read_text(encoding="utf-8"))
    return Draft202012Validator(schema, format_checker=FormatChecker())


def canonical_bytes(manifest: dict[str, Any]) -> bytes:
    """The bytes a signature covers: the manifest without ``signature``, keys sorted, no spaces, UTF-8."""
    body = {k: v for k, v in manifest.items() if k != "signature"}
    return json.dumps(body, sort_keys=True, separators=(",", ":"), ensure_ascii=False, allow_nan=False).encode("utf-8")


def _version(v: str) -> tuple[int, ...]:
    return tuple(int(p) for p in v.split("."))


def validate_manifest(manifest: Any, *, runtime_version: str | None = None) -> dict[str, Any]:
    """Raise PackageError unless ``manifest`` is a usable 1.x manifest (and, if given, not too new for the runtime)."""
    if not isinstance(manifest, dict):
        raise PackageError(PackageErrorCode.INVALID_PACKAGE, "manifest.json is not a JSON object.")
    fv = manifest.get("format_version")
    if manifest.get("format") == FORMAT and isinstance(fv, str) and fv.split(".")[0].isdigit():
        if int(fv.split(".")[0]) != SUPPORTED_MAJOR:
            raise PackageError(PackageErrorCode.UNSUPPORTED_FORMAT, f"Package format {fv} is not supported (this reads 1.x).")
    errors = sorted(_validator().iter_errors(manifest), key=lambda e: list(e.absolute_path))
    if errors:
        e = errors[0]
        where = "/".join(str(p) for p in e.absolute_path) or "(root)"
        raise PackageError(
            PackageErrorCode.INVALID_PACKAGE, f"manifest.json is not valid at {where}: {e.validator} check failed."
        )
    ids = [c["id"] for c in manifest["classes"]]
    if ids != list(range(len(ids))):
        raise PackageError(PackageErrorCode.INVALID_PACKAGE, "Class ids must be 0..n-1 in order (class id = model output index).")
    names = [c["name"] for c in manifest["classes"]]
    if len(set(names)) != len(names):
        raise PackageError(PackageErrorCode.INVALID_PACKAGE, "Class names must be unique.")
    if runtime_version is not None and _version(manifest["runtime"]["min_version"]) > _version(runtime_version):
        raise PackageError(
            PackageErrorCode.RUNTIME_TOO_OLD,
            f"This package needs Vision Runtime {manifest['runtime']['min_version']} or newer (installed {runtime_version}).",
        )
    return manifest


def listed_files(manifest: dict[str, Any]) -> list[dict[str, Any]]:
    """Every file the manifest lists: models, their companion files and extras (path, sha256, bytes)."""
    out: list[dict[str, Any]] = []
    for m in manifest["models"]:
        out.append({"path": m["path"], "sha256": m["sha256"], "bytes": m["bytes"]})
        out.extend(m.get("files", []))
    out.extend(manifest.get("extras", []))
    return out
