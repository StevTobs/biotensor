"""Client side of the signed update check (BT-06.02.30 Secure Update; server side BT-06.01.08).

Forge / Runtime must never act on an update offer it has not verified. `verify_update_manifest` checks, in order:
the signing key is trusted (pinned, or endorsed by a pinned key), the Ed25519 signature over
b"BT-UPDATE-MANIFEST-V1\\n" + canonical JSON, the manifest is for this product / platform / current version, it
has not expired, and the offered version is really newer (no downgrade). `verify_installer` checks the SHA-256 of
the downloaded file against the signed manifest before anything is run. Any failure raises UpdateRejected and the
app simply keeps the version it has.
"""
from __future__ import annotations

import hashlib
import re
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from .crypto import canonical_json, verify

MANIFEST_CONTEXT = b"BT-UPDATE-MANIFEST-V1\n"
_SEMVER = re.compile(r"^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z.-]+))?$")
_SAFE_NAME = re.compile(r"^[A-Za-z0-9._-]{1,200}$")


class UpdateRejected(Exception):
    """The offer is not trustworthy; keep the installed version."""


def version_key(version: str) -> tuple:
    m = _SEMVER.match(version or "")
    if not m:
        raise UpdateRejected(f"not a version: {version!r}")
    major, minor, patch, pre = m.groups()
    parts: tuple = ()
    if pre:
        parts = tuple((0, int(p), "") if p.isdigit() else (1, 0, p) for p in pre.split("."))
    return int(major), int(minor), int(patch), 0 if pre else 1, parts


def _time(text: Any) -> datetime:
    try:
        t = datetime.fromisoformat(str(text).replace("Z", "+00:00"))
    except ValueError as exc:
        raise UpdateRejected("bad timestamp") from exc
    return t if t.tzinfo else t.replace(tzinfo=UTC)


def verify_update_manifest(manifest: dict[str, Any], trusted: dict[str, str], *, product: str, current: str,
                           platform: str, now: datetime | None = None) -> dict[str, Any] | None:
    """Returns the verified `latest` block (plus `mandatory`) when an update is offered, None when up to date."""
    if not isinstance(manifest, dict) or manifest.get("type") != "bt.update-manifest" \
            or manifest.get("schema_version") != 1:
        raise UpdateRejected("not an update manifest")
    key = trusted.get(str(manifest.get("key_id", "")))
    if key is None:
        raise UpdateRejected("unknown signing key")
    body = {k: v for k, v in manifest.items() if k != "signature"}
    try:
        message = MANIFEST_CONTEXT + canonical_json(body)
    except ValueError as exc:
        raise UpdateRejected("malformed manifest") from exc
    if not verify(key, str(manifest.get("signature", "")), message):
        raise UpdateRejected("signature does not verify")
    if (manifest.get("product"), manifest.get("platform"), manifest.get("current_version")) != (product, platform,
                                                                                               current):
        raise UpdateRejected("manifest answers another product, platform or version")
    now = now or datetime.now(UTC)
    if _time(manifest.get("expires_at")) <= now:
        raise UpdateRejected("manifest has expired")
    if not manifest.get("update_available"):
        return None
    latest = manifest.get("latest") or {}
    if version_key(latest.get("version", "")) <= version_key(current):
        raise UpdateRejected("offered version is not newer (downgrade refused)")
    files = latest.get("files") or []
    if not files or any(f.get("platform") != platform or not _SAFE_NAME.match(str(f.get("file_name", "")))
                        or not re.fullmatch(r"[0-9a-f]{64}", str(f.get("sha256", ""))) for f in files):
        raise UpdateRejected("manifest lists no usable installer")
    return {**latest, "mandatory": bool(manifest.get("mandatory"))}


def verify_installer(path: Path, expected_sha256: str, expected_size: int | None = None) -> None:
    """Check a downloaded installer against the signed manifest before running it."""
    p = Path(path)
    if expected_size is not None and p.stat().st_size != expected_size:
        raise UpdateRejected("installer size does not match the manifest")
    h = hashlib.sha256()
    with p.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    if h.hexdigest() != expected_sha256.lower():
        raise UpdateRejected("installer checksum does not match the manifest")
