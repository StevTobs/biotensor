"""Write and open .btpkg files (zip). Every check runs before a byte of a model is handed to a runtime."""

from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import stat
import tempfile
import zipfile
from collections.abc import Mapping
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from biotensor_package.errors import PackageError, PackageErrorCode
from biotensor_package.manifest import listed_files, validate_manifest
from biotensor_package.signing import verify

MANIFEST = "manifest.json"
MAX_MANIFEST_BYTES = 1024 * 1024
MAX_ENTRIES = 256
MAX_TOTAL_BYTES = 8 * 1024**3
MAX_RATIO = 200  # uncompressed / compressed, above this a file is treated as a zip bomb
_SAFE_NAME = re.compile(r"^(manifest\.json|(models|examples|docs)/[A-Za-z0-9._-]+)$")
_CHUNK = 1024 * 1024


def _sha256(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        while chunk := f.read(_CHUNK):
            h.update(chunk)
    return h.hexdigest()


def file_entry(arcname: str, path: Path) -> dict[str, Any]:
    """{"path", "sha256", "bytes"} for a file that will be stored under ``arcname``."""
    return {"path": arcname, "sha256": _sha256(path), "bytes": Path(path).stat().st_size}


def _err(message: str, code: PackageErrorCode = PackageErrorCode.INVALID_PACKAGE) -> PackageError:
    return PackageError(code, message)


# --------------------------------------------------------------------------------------------------- write


def write_package(manifest: dict[str, Any], files: Mapping[str, Path], out: Path) -> dict[str, Any]:
    """Write ``out`` (.btpkg) holding manifest.json and ``files`` ({arcname: source path}); never overwrites.

    Every file must be listed in the manifest with its current size and SHA-256, and every listed file must be
    given: the package is re-opened and fully verified before this returns.
    """
    out = Path(out)
    validate_manifest(manifest)
    listed = {f["path"]: f for f in listed_files(manifest)}
    if set(listed) != set(files):
        raise _err("The files given and the files listed in the manifest differ.")
    for name, src in files.items():
        if not _SAFE_NAME.match(name):
            raise _err(f"'{name}' is not an allowed file name in a package.")
        entry = file_entry(name, src)
        if entry["sha256"] != listed[name]["sha256"] or entry["bytes"] != listed[name]["bytes"]:
            raise _err(f"'{name}' changed after it was listed in the manifest.", PackageErrorCode.FILE_MISMATCH)
    if out.exists():
        raise _err(f"'{out.name}' already exists; nothing was replaced.")
    fd, tmp_name = tempfile.mkstemp(prefix=f".{out.name}.", suffix=".tmp", dir=out.parent)
    os.close(fd)
    tmp = Path(tmp_name)
    try:
        with zipfile.ZipFile(tmp, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=6) as z:
            z.writestr(MANIFEST, json.dumps(manifest, indent=2, ensure_ascii=False))
            for name in sorted(files):
                z.write(files[name], name)
        with open(tmp, "rb+") as f:
            os.fsync(f.fileno())
        open_package(tmp)  # self-check: exactly what a runtime will do
        if out.exists():
            raise _err(f"'{out.name}' was created meanwhile; nothing was replaced.")
        os.rename(tmp, out)
    finally:
        tmp.unlink(missing_ok=True)
    return manifest


# --------------------------------------------------------------------------------------------------- open


@dataclass
class OpenedPackage:
    manifest: dict[str, Any]
    signature: str  # trusted | untrusted | unsigned
    files: dict[str, Path] = field(default_factory=dict)  # arcname -> extracted path (when extract_to was given)


def _check_entries(z: zipfile.ZipFile, max_total: int) -> dict[str, zipfile.ZipInfo]:
    infos = z.infolist()
    if len(infos) > MAX_ENTRIES:
        raise _err("The package has too many files.")
    by_name: dict[str, zipfile.ZipInfo] = {}
    total = 0
    for info in infos:
        name = info.filename
        if name in by_name:
            raise _err("The package lists a file twice.")
        if not _SAFE_NAME.match(name):  # absolute, '..', backslash, drive letters, sub-folders, dirs
            raise _err("The package contains a file at a path that is not allowed.")
        mode = info.external_attr >> 16
        if stat.S_ISLNK(mode):
            raise _err("The package contains a link.")
        if info.flag_bits & 0x1:
            raise _err("The package contains an encrypted file.")
        if info.compress_size and info.file_size / info.compress_size > MAX_RATIO and info.file_size > _CHUNK:
            raise _err("The package contains a file that expands too much (possible zip bomb).")
        total += info.file_size
        by_name[name] = info
    if total > max_total:
        raise _err("The package is larger than allowed.")
    return by_name


def _hash_member(z: zipfile.ZipFile, info: zipfile.ZipInfo, limit: int, dest: Path | None) -> tuple[str, int]:
    h = hashlib.sha256()
    n = 0
    out = open(dest, "xb") if dest is not None else None  # noqa: SIM115 - closed below
    try:
        with z.open(info) as src:
            while chunk := src.read(_CHUNK):
                n += len(chunk)
                if n > limit:  # the zip header lied about the size
                    raise _err(f"'{info.filename}' is larger than its listed size.", PackageErrorCode.FILE_MISMATCH)
                h.update(chunk)
                if out is not None:
                    out.write(chunk)
    except zipfile.BadZipFile:
        raise _err(f"'{info.filename}' is damaged.", PackageErrorCode.FILE_MISMATCH) from None
    finally:
        if out is not None:
            out.close()
    return h.hexdigest(), n


def open_package(
    path: Path,
    *,
    extract_to: Path | None = None,
    trusted_keys: dict[str, str] | None = None,
    require_trusted_signature: bool = False,
    runtime_version: str | None = None,
    max_total_bytes: int = MAX_TOTAL_BYTES,
) -> OpenedPackage:
    """Open and verify a package; with ``extract_to`` (a new, empty folder) also extract the listed files.

    Raises PackageError on the first problem; when extracting, a failed check removes what was extracted.
    """
    path = Path(path)
    if not zipfile.is_zipfile(path):
        raise _err(f"'{path.name}' is not a BIOTENSOR model package.")
    created = False
    try:
        with zipfile.ZipFile(path) as z:
            entries = _check_entries(z, max_total_bytes)
            info = entries.get(MANIFEST)
            if info is None or info.file_size > MAX_MANIFEST_BYTES:
                raise _err("manifest.json is missing or too large.")
            try:
                manifest = json.loads(z.read(info).decode("utf-8"))
            except (UnicodeDecodeError, json.JSONDecodeError, zipfile.BadZipFile):
                raise _err("manifest.json is not valid JSON.") from None
            validate_manifest(manifest, runtime_version=runtime_version)
            signature = verify(manifest, trusted_keys)
            if require_trusted_signature and signature != "trusted":
                raise _err(
                    "This runtime accepts only packages signed with a trusted key."
                    if signature == "unsigned"
                    else "The package is signed with a key this runtime does not trust.",
                    PackageErrorCode.SIGNATURE_INVALID,
                )
            files = listed_files(manifest)
            listed = {f["path"] for f in files}
            unlisted = set(entries) - listed - {MANIFEST}
            if unlisted:
                raise _err("The package contains files its manifest does not list.")
            if extract_to is not None:
                extract_to = Path(extract_to)
                if extract_to.exists() and any(extract_to.iterdir()):
                    raise _err("The extraction folder is not empty.")
                extract_to.mkdir(parents=True, exist_ok=True)
                created = True
                for sub in ("models", "examples", "docs"):
                    (extract_to / sub).mkdir(exist_ok=True)
            out_files: dict[str, Path] = {}
            for f in files:
                member = entries.get(f["path"])
                if member is None:
                    raise _err(f"'{f['path']}' is listed but missing.", PackageErrorCode.FILE_MISMATCH)
                if member.file_size != f["bytes"]:
                    raise _err(f"'{f['path']}' does not have its listed size.", PackageErrorCode.FILE_MISMATCH)
                dest = extract_to / f["path"] if extract_to is not None else None
                digest, n = _hash_member(z, member, f["bytes"], dest)
                if n != f["bytes"] or digest != f["sha256"]:
                    raise _err(f"'{f['path']}' does not match its SHA-256 (damaged or changed).", PackageErrorCode.FILE_MISMATCH)
                if dest is not None:
                    out_files[f["path"]] = dest
            return OpenedPackage(manifest=manifest, signature=signature, files=out_files)
    except zipfile.BadZipFile:
        if created and extract_to is not None:
            shutil.rmtree(extract_to, ignore_errors=True)
        raise _err(f"'{path.name}' is damaged.") from None
    except BaseException:
        if created and extract_to is not None:
            shutil.rmtree(extract_to, ignore_errors=True)
        raise
