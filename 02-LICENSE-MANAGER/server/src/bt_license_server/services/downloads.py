"""Download gating (BT-03.01.51): only signed-in, verified users get a short-lived one-time download link.

The installer itself is never on a public URL. Redeeming a link answers with X-Accel-Redirect to an
`internal` gateway location that serves the file from a read-only folder outside the web root, so the
gateway only sends the file after this server has checked and spent the token.
"""
from __future__ import annotations

import json
import re
from dataclasses import dataclass
from importlib import resources
from typing import Any
from urllib.parse import quote

from sqlalchemy import update
from sqlalchemy.orm import Session

from .. import errors, policy
from ..context import AppContext, iso
from ..errors import ProblemError
from ..guards import audit
from ..models import Download, DownloadToken, User
from ..security import new_token, token_hash

PRODUCTS = ("vision-forge", "vision-runtime")
_VERSION = re.compile(r"^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.]+)?$")
_FILE_NAME = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$")   # one path segment: no "/", "\\", or leading "."
_PLATFORM = re.compile(r"^[a-z0-9][a-z0-9_-]{0,31}$")
_SHA256 = re.compile(r"^[0-9a-f]{64}$")


@dataclass(frozen=True)
class Served:
    product: str
    version: str
    name: str
    size: int

    @property
    def internal_path(self) -> str:
        return f"{quote(self.product)}/{quote(self.version)}/{quote(self.name)}"


def _files(entry: dict[str, Any]) -> list[dict[str, Any]] | None:
    """Validated installer files of one release, or None when any entry is malformed (the release is dropped)."""
    out = []
    for f in entry.get("files", []):
        if not (isinstance(f, dict) and _FILE_NAME.match(str(f.get("name", ""))) and ".." not in str(f["name"])
                and _PLATFORM.match(str(f.get("platform", ""))) and _SHA256.match(str(f.get("sha256", "")))
                and isinstance(f.get("size"), int) and not isinstance(f["size"], bool) and f["size"] > 0):
            return None
        out.append({"platform": f["platform"], "name": f["name"], "size": f["size"], "sha256": f["sha256"]})
    return out


def _file_releases(ctx: AppContext) -> list[dict[str, Any]]:
    """Releases from BT_LICENSE_RELEASES_FILE or the packaged catalog/releases.v1.json (reviewed in Git)."""
    path = ctx.settings.releases_file
    raw = path.read_text(encoding="utf-8") if path else \
        resources.files("bt_license_server.catalog").joinpath("releases.v1.json").read_text(encoding="utf-8")
    out = []
    for r in json.loads(raw).get("releases", []):
        if not (r.get("product") in PRODUCTS and _VERSION.match(str(r.get("version", "")))):
            continue
        out.append({"product": r["product"], "version": r["version"], "released_at": r.get("released_at"),
                    "files": _files(r), "channel": "stable"})
    return out


def published(ctx: AppContext, session: Session | None = None) -> list[dict[str, Any]]:
    """Releases from the reviewed catalog file plus releases published in the admin console (BT-06.01.07).

    A version that exists in the console but is not published there (draft or withdrawn) is hidden even if the
    file lists it, so a withdrawal takes effect at once. A release is listed only with at least one valid file.
    When BT_LICENSE_DOWNLOAD_FILES_DIR is set (the same folder the gateway serves, mounted read-only), a release
    whose file is missing or has another size is hidden, so the site never offers a link to nothing.
    """
    if session is None:
        with ctx.db.session() as s:
            return published(ctx, s)
    from .releases import published_rows, withdrawn_keys  # local import: releases imports nothing from here

    hidden = withdrawn_keys(session)
    rows = {(r["product"], r["version"]): r for r in _file_releases(ctx) if (r["product"], r["version"]) not in hidden}
    for r in published_rows(session):
        files = _files({"files": [{"platform": f.get("platform"), "name": f.get("file_name"), "size": f.get("size"),
                                   "sha256": f.get("sha256")} for f in r.files or []]})
        rows[(r.product, r.version)] = {"product": r.product, "version": r.version,
                                        "released_at": iso(r.published_at)[:10] if r.published_at else None,
                                        "files": files, "channel": r.channel}
    out = []
    for r in rows.values():
        files = r["files"]
        if not files or not all(_on_disk(ctx, r["product"], r["version"], f) for f in files):
            continue
        out.append({**r, "platforms": sorted({f["platform"] for f in files})})
    return out


def _on_disk(ctx: AppContext, product: str, version: str, f: dict[str, Any]) -> bool:
    root = ctx.settings.download_files_dir
    if root is None:
        return True
    path = root / product / version / f["name"]
    try:
        return path.is_file() and path.stat().st_size == f["size"]
    except OSError:
        return False


def _release(ctx: AppContext, session: Session, product: str, version: str) -> dict[str, Any] | None:
    return next((r for r in published(ctx, session) if r["product"] == product and r["version"] == version), None)


def create_link(ctx: AppContext, session: Session, user: User, product: str, version: str, ip: str | None) -> dict:
    if user.email_verified_at is None:
        raise ProblemError(errors.EMAIL_NOT_VERIFIED)
    if product not in PRODUCTS or not _VERSION.match(version):
        raise ProblemError(errors.VALIDATION, "unknown product or version")
    if _release(ctx, session, product, version) is None:
        raise ProblemError(errors.RELEASE_NOT_AVAILABLE)  # no installer yet: never hand out a link to nothing
    if not ctx.settings.download_internal_path:
        raise ProblemError(errors.UNAVAILABLE, "Downloads are not configured")
    token = new_token()
    expires = ctx.now() + policy.DOWNLOAD_TOKEN_TTL
    session.add(DownloadToken(token_hash=token_hash(token), user_id=user.id, product=product, version=version,
                              expires_at=expires))
    audit(session, "download.link", "user", user.id, actor=user.id, ip=ip, product=product, version=version)
    return {"url": f"{ctx.settings.api_url}/v1/downloads/{token}", "expires_at": expires.isoformat()}


def redeem(ctx: AppContext, session: Session, token: str, ip: str | None) -> Served:
    """Single use: UPDATE … WHERE used_at IS NULL means two clicks cannot both succeed."""
    row = session.execute(update(DownloadToken)
                          .where(DownloadToken.token_hash == token_hash(token), DownloadToken.used_at.is_(None),
                                 DownloadToken.expires_at > ctx.now())
                          .values(used_at=ctx.now())
                          .returning(DownloadToken.user_id, DownloadToken.product, DownloadToken.version)).first()
    if row is None:
        raise ProblemError(errors.TOKEN_INVALID)
    release = _release(ctx, session, row.product, row.version)
    if release is None or not ctx.settings.download_internal_path:
        # Withdrawn after the link was made: roll back so the user is not charged a link for nothing.
        raise ProblemError(errors.RELEASE_NOT_AVAILABLE)
    f = release["files"][0]   # one file per release today (windows-x64); more platforms need a platform on the link
    session.add(Download(user_id=row.user_id, product=row.product, version=row.version))
    audit(session, "download.redeem", "user", row.user_id, ip=ip, product=row.product, version=row.version)
    return Served(row.product, row.version, f["name"], f["size"])
