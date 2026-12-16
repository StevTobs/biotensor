"""Application version management (BT-06.01.07) and signed update manifests (BT-06.01.08).

A release row is the record of an installer that was built, signed and uploaded by the release pipeline
(00-MASTER/architecture/CI_CD.md). Staff register it as a draft with the SHA-256 of each file, then publish it.
Published releases appear in GET /v1/releases (download page) and in the update manifest; withdrawing one
removes it from both and refuses new download links. Nothing is deleted: the audit trail must show what was out.

The installer files themselves are not stored here: they sit in the gateway's download folder (BT_LICENSE_DOWNLOAD_FILES_DIR),
and file_name / size must match the file there or the release is not offered (BT-03.01.51).
"""
from __future__ import annotations

import re
import uuid
from datetime import timedelta
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from .. import errors
from ..context import AppContext, iso, trunc
from ..errors import ProblemError
from ..guards import audit
from ..models import Release, User
from ..signing import canonical_json

PRODUCTS = ("vision-forge", "vision-runtime")
CHANNELS = ("stable", "beta")
PLATFORMS = ("windows-x64", "macos-arm64", "linux-x64", "linux-arm64")
SEMVER = re.compile(r"^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$")
MANIFEST_TTL = timedelta(hours=24)
MANIFEST_CONTEXT = b"BT-UPDATE-MANIFEST-V1\n"  # domain separation: a manifest signature is never a valid lease signature


def version_key(version: str) -> tuple:
    """Semantic Versioning 2.0 precedence: 1.0.0-beta.2 < 1.0.0-beta.11 < 1.0.0 < 1.0.1."""
    m = SEMVER.match(version)
    if not m:
        raise ProblemError(errors.VALIDATION, "version must be semantic (MAJOR.MINOR.PATCH[-pre])")
    core = tuple(int(x) for x in m.group(1, 2, 3))
    if m.group(4) is None:
        return (*core, 1, ())
    pre = tuple((0, int(p), "") if p.isdigit() else (1, 0, p) for p in m.group(4).split("."))
    return (*core, 0, pre)


def view(r: Release) -> dict[str, Any]:
    return {"release_id": str(r.id), "product": r.product, "version": r.version, "channel": r.channel,
            "status": r.status, "files": list(r.files or []), "release_notes": r.release_notes,
            "min_supported_version": r.min_supported_version, "withdrawn_reason": r.withdrawn_reason,
            "row_version": r.row_version, "created_at": iso(r.created_at), "updated_at": iso(r.updated_at),
            "published_at": iso(r.published_at)}


def list_releases(session: Session, product: str | None = None, status: str | None = None) -> dict[str, Any]:
    stmt = select(Release)
    if product:
        stmt = stmt.where(Release.product == product)
    if status:
        stmt = stmt.where(Release.status == status)
    rows = list(session.execute(stmt).scalars())
    rows.sort(key=lambda r: (r.product, version_key(r.version)), reverse=True)
    return {"total": len(rows), "items": [view(r) for r in rows]}


def _check_min(version: str, min_supported: str | None) -> None:
    if min_supported is not None and version_key(min_supported) > version_key(version):
        raise ProblemError(errors.VALIDATION, "min_supported_version cannot be newer than the release")


def create(ctx: AppContext, session: Session, *, actor: User, product: str, version: str, channel: str,
           files: list[dict[str, Any]], release_notes: str | None, min_supported_version: str | None,
           ip: str | None) -> dict[str, Any]:
    version_key(version)
    _check_min(version, min_supported_version)
    if session.execute(select(Release.id).where(Release.product == product, Release.version == version)).first():
        raise ProblemError(errors.CONFLICT, f"{product} {version} already exists")
    r = Release(product=product, version=version, channel=channel, status="draft", files=files,
                release_notes=release_notes, min_supported_version=min_supported_version, created_at=ctx.now())
    session.add(r)
    session.flush()
    audit(session, "release.create", "release", r.id, actor=actor.id, ip=ip, product=product, version=version,
          channel=channel, platforms=[f["platform"] for f in files])
    return view(r)


def _locked(session: Session, release_id: uuid.UUID, row_version: int) -> Release:
    r = session.execute(select(Release).where(Release.id == release_id).with_for_update()).scalar_one_or_none()
    if r is None:
        raise ProblemError(errors.NOT_FOUND, "release not found")
    if r.row_version != row_version:
        raise ProblemError(errors.CONFLICT, "release was changed by someone else; reload")
    return r


EDITABLE_WHEN_PUBLISHED = {"release_notes", "min_supported_version"}


def update(ctx: AppContext, session: Session, *, actor: User, release_id: uuid.UUID, row_version: int,
           changes: dict[str, Any], ip: str | None) -> dict[str, Any]:
    if any(changes.get(k, "") is None for k in ("channel", "files")):
        raise ProblemError(errors.VALIDATION, "channel and files cannot be null")
    r = _locked(session, release_id, row_version)
    if r.status == "withdrawn":
        raise ProblemError(errors.CONFLICT, "a withdrawn release cannot be edited")
    if r.status == "published" and set(changes) - EDITABLE_WHEN_PUBLISHED:
        raise ProblemError(errors.CONFLICT, "after publishing only release_notes and min_supported_version can change")
    changed = {k: v for k, v in changes.items() if getattr(r, k) != v}
    if not changed:
        return view(r)
    _check_min(r.version, changed.get("min_supported_version", r.min_supported_version))
    before = {k: getattr(r, k) for k in changed if k != "release_notes"}
    for k, v in changed.items():
        setattr(r, k, v)
    r.row_version += 1
    r.updated_at = ctx.now()
    audit(session, "release.update", "release", r.id, actor=actor.id, ip=ip, product=r.product, version=r.version,
          before=before, after={k: v for k, v in changed.items() if k != "release_notes"},
          release_notes_changed="release_notes" in changed)
    return view(r)


def publish(ctx: AppContext, session: Session, *, actor: User, release_id: uuid.UUID, row_version: int,
            ip: str | None) -> dict[str, Any]:
    r = _locked(session, release_id, row_version)
    if r.status == "published":
        return view(r)  # repeated click: same result, no second audit
    if r.status != "draft":
        raise ProblemError(errors.CONFLICT, "only a draft can be published")
    if not r.files:
        raise ProblemError(errors.CONFLICT, "add at least one installer file (with SHA-256) before publishing")
    r.status, r.published_at, r.updated_at = "published", ctx.now(), ctx.now()
    r.row_version += 1
    audit(session, "release.publish", "release", r.id, actor=actor.id, ip=ip, product=r.product, version=r.version,
          channel=r.channel)
    return view(r)


def withdraw(ctx: AppContext, session: Session, *, actor: User, release_id: uuid.UUID, row_version: int,
             reason: str, ip: str | None) -> dict[str, Any]:
    r = _locked(session, release_id, row_version)
    if r.status == "withdrawn":
        return view(r)
    if r.status != "published":
        raise ProblemError(errors.CONFLICT, "only a published release can be withdrawn")
    r.status, r.withdrawn_reason, r.updated_at = "withdrawn", reason, ctx.now()
    r.row_version += 1
    audit(session, "release.withdraw", "release", r.id, actor=actor.id, ip=ip, product=r.product, version=r.version,
          reason=reason)
    return view(r)


# ---------------------------------------------------------------- public side


def published_rows(session: Session) -> list[Release]:
    return list(session.execute(select(Release).where(Release.status == "published")).scalars())


def withdrawn_keys(session: Session) -> set[tuple[str, str]]:
    return {(p, v) for p, v in session.execute(select(Release.product, Release.version)
                                                .where(Release.status != "published")).all()}


def update_manifest(ctx: AppContext, session: Session, key, *, product: str, current: str, channel: str,
                    platform: str) -> dict[str, Any]:
    """Signed answer to "is there a newer version for me?". The client checks the signature with a key from
    GET /v1/keys, that `expires_at` is in the future, and the installer's SHA-256 after downloading."""
    current_key = version_key(current)
    channels = ("stable",) if channel == "stable" else ("stable", "beta")
    candidates = [r for r in published_rows(session) if r.product == product and r.channel in channels
                  and any(f["platform"] == platform for f in r.files)]
    latest = max(candidates, key=lambda r: version_key(r.version), default=None)
    newer = latest is not None and version_key(latest.version) > current_key
    mandatory = bool(newer and latest.min_supported_version
                     and current_key < version_key(latest.min_supported_version))
    now = trunc(ctx.now())
    doc: dict[str, Any] = {
        "schema_version": 1,
        "type": "bt.update-manifest",
        "product": product,
        "channel": channel,
        "platform": platform,
        "current_version": current,
        "update_available": newer,
        "mandatory": mandatory,
        "latest": None if not newer else {
            "version": latest.version,
            "channel": latest.channel,
            "released_at": iso(latest.published_at),
            "release_notes": latest.release_notes or "",
            "min_supported_version": latest.min_supported_version,
            "files": [f for f in latest.files if f["platform"] == platform],
            "download_page": f"{ctx.settings.public_base_url.rstrip('/')}/download/",
        },
        "issued_at": iso(now),
        "expires_at": iso(now + MANIFEST_TTL),
        "key_id": key.key_id,
    }
    doc["signature"] = key.sign(MANIFEST_CONTEXT + canonical_json(doc))
    return doc
