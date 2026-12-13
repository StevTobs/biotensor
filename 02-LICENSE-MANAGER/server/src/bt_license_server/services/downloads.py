"""Download gating (BT-03.01.51): only signed-in, verified users get a short-lived one-time download link."""
from __future__ import annotations

import json
import re
from importlib import resources
from typing import Any
from urllib.parse import quote

from sqlalchemy import update
from sqlalchemy.orm import Session

from .. import errors, policy
from ..context import AppContext
from ..errors import ProblemError
from ..guards import audit
from ..models import Download, DownloadToken, User
from ..security import new_token, token_hash

PRODUCTS = ("vision-forge", "vision-runtime")
_VERSION = re.compile(r"^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.]+)?$")


def published(ctx: AppContext) -> list[dict[str, Any]]:
    """Releases from BT_LICENSE_RELEASES_FILE or the packaged catalog/releases.v1.json (reviewed in Git).

    Only list an installer after it is really uploaded to BT_LICENSE_DOWNLOAD_BASE_URL/<product>/<version>/.
    """
    path = ctx.settings.releases_file
    raw = path.read_text(encoding="utf-8") if path else \
        resources.files("bt_license_server.catalog").joinpath("releases.v1.json").read_text(encoding="utf-8")
    out = []
    for r in json.loads(raw).get("releases", []):
        if r.get("product") in PRODUCTS and _VERSION.match(str(r.get("version", ""))):
            out.append({"product": r["product"], "version": r["version"], "released_at": r.get("released_at"),
                        "platforms": list(r.get("platforms", []))})
    return out


def create_link(ctx: AppContext, session: Session, user: User, product: str, version: str, ip: str | None) -> dict:
    if user.email_verified_at is None:
        raise ProblemError(errors.EMAIL_NOT_VERIFIED)
    if product not in PRODUCTS or not _VERSION.match(version):
        raise ProblemError(errors.VALIDATION, "unknown product or version")
    if not any(r["product"] == product and r["version"] == version for r in published(ctx)):
        raise ProblemError(errors.RELEASE_NOT_AVAILABLE)  # no installer yet: never hand out a link to nothing
    if not ctx.settings.download_base_url:
        raise ProblemError(errors.UNAVAILABLE, "Downloads are not configured")
    token = new_token()
    expires = ctx.now() + policy.DOWNLOAD_TOKEN_TTL
    session.add(DownloadToken(token_hash=token_hash(token), user_id=user.id, product=product, version=version,
                              expires_at=expires))
    audit(session, "download.link", "user", user.id, actor=user.id, ip=ip, product=product, version=version)
    return {"url": f"{ctx.settings.api_url}/v1/downloads/{token}", "expires_at": expires.isoformat()}


def redeem(ctx: AppContext, session: Session, token: str, ip: str | None) -> str:
    """Single use: UPDATE … WHERE used_at IS NULL means two clicks cannot both succeed."""
    row = session.execute(update(DownloadToken)
                          .where(DownloadToken.token_hash == token_hash(token), DownloadToken.used_at.is_(None),
                                 DownloadToken.expires_at > ctx.now())
                          .values(used_at=ctx.now())
                          .returning(DownloadToken.user_id, DownloadToken.product, DownloadToken.version)).first()
    if row is None:
        raise ProblemError(errors.TOKEN_INVALID)
    session.add(Download(user_id=row.user_id, product=row.product, version=row.version))
    audit(session, "download.redeem", "user", row.user_id, ip=ip, product=row.product, version=row.version)
    base = ctx.settings.download_base_url.rstrip("/")
    return f"{base}/{quote(row.product)}/{quote(row.version)}/"
