"""Read side of the admin dashboard: search, dashboards, reports (BT-03.01.37–47)."""
from __future__ import annotations

import contextlib
import csv
import io
import uuid
from datetime import timedelta
from typing import Any

from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from .. import errors
from ..context import AppContext, iso
from ..errors import ProblemError
from ..models import Activation, AuditLog, Device, Download, License, Membership, Organization, User
from .licensing import effective_status, license_view

MAX_PAGE = 200


def _like(term: str) -> str:
    """Escape LIKE wildcards so a search for '%' does not match everything."""
    return "%" + term.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%"


def _page(limit: int | None, offset: int | None) -> tuple[int, int]:
    limit = 50 if limit is None else limit
    offset = 0 if offset is None else offset
    if not (1 <= limit <= MAX_PAGE) or offset < 0:
        raise ProblemError(errors.VALIDATION, f"limit must be 1..{MAX_PAGE}, offset >= 0")
    return limit, offset


def stats(ctx: AppContext, session: Session) -> dict[str, Any]:
    now = ctx.now()
    lics = session.execute(select(License)).scalars().all()
    by_status: dict[str, int] = {}
    trials = active_trials = converted = 0
    trial_orgs = set()
    paid_orgs = set()
    for lic in lics:
        st = effective_status(lic, now)
        by_status[st] = by_status.get(st, 0) + 1
        if lic.term == "trial":
            trials += 1
            trial_orgs.add(lic.organization_id)
            active_trials += st in ("active", "not_started")
        else:
            paid_orgs.add(lic.organization_id)
    converted = len(trial_orgs & paid_orgs)
    week = now + timedelta(days=30)
    expiring = sum(1 for lic in lics if lic.expires_at and now < lic.expires_at <= week and lic.status == "active")
    return {
        "customers": session.execute(select(func.count()).select_from(Organization)).scalar_one(),
        "users": session.execute(select(func.count()).select_from(User)).scalar_one(),
        "licenses_by_status": by_status,
        "trials_total": trials,
        "trials_active": active_trials,
        "trial_conversions": converted,
        "trial_conversion_rate": round(converted / len(trial_orgs), 4) if trial_orgs else None,
        "expiring_30d": expiring,
        "active_activations": session.execute(select(func.count()).select_from(Activation)
                                              .where(Activation.status == "active")).scalar_one(),
        "downloads_30d": session.execute(select(func.count()).select_from(Download)
                                         .where(Download.created_at > now - timedelta(days=30))).scalar_one(),
    }


def customers(ctx: AppContext, session: Session, q: str | None, limit: int | None, offset: int | None) -> dict[str, Any]:
    limit, offset = _page(limit, offset)
    stmt = select(Organization).order_by(Organization.created_at.desc())
    if q:
        match = User.email.like(_like(q.lower()), escape="\\")
        digits = "".join(ch for ch in q if ch.isdigit())
        if len(digits) >= 4:  # search by phone: any part of the number, or the full number written the Thai way
            match = or_(match, User.phone.like(f"%{digits[1:] if digits.startswith('0') else digits}%"))
        sub = select(Membership.organization_id).join(User, User.id == Membership.user_id).where(match)
        stmt = stmt.where(or_(Organization.name.ilike(_like(q), escape="\\"), Organization.id.in_(sub)))
    total = session.execute(select(func.count()).select_from(stmt.subquery())).scalar_one()
    out = []
    for org in session.execute(stmt.limit(limit).offset(offset)).scalars():
        members = session.execute(select(User.email, User.name, User.phone, User.line_id, Membership.role,
                                         User.email_verified_at)
                                  .join(Membership, Membership.user_id == User.id)
                                  .where(Membership.organization_id == org.id)).all()
        out.append({"organization_id": str(org.id), "name": org.name, "created_at": iso(org.created_at),
                    "members": [{"email": m.email, "name": m.name, "phone": m.phone, "line_id": m.line_id, "role": m.role,
                                 "verified": m.email_verified_at is not None}
                                for m in members],
                    "licenses": session.execute(select(func.count()).select_from(License)
                                                .where(License.organization_id == org.id)).scalar_one()})
    return {"total": total, "items": out}


def licenses(ctx: AppContext, session: Session, *, q: str | None, product: str | None, edition: str | None,
             status: str | None, organization_id: uuid.UUID | None, limit: int | None, offset: int | None) -> dict[str, Any]:
    limit, offset = _page(limit, offset)
    stmt = select(License, Organization.name).join(Organization, Organization.id == License.organization_id)
    if product:
        stmt = stmt.where(License.product == product)
    if edition:
        stmt = stmt.where(License.edition == edition)
    if organization_id:
        stmt = stmt.where(License.organization_id == organization_id)
    if q:
        conds = [Organization.name.ilike(_like(q), escape="\\"), License.order_reference.ilike(_like(q), escape="\\")]
        with contextlib.suppress(ValueError):
            conds.append(License.id == uuid.UUID(q))
        stmt = stmt.where(or_(*conds))
    now = ctx.now()
    rows = session.execute(stmt.order_by(License.created_at.desc())).all()
    items = []
    for lic, org_name in rows:
        if status and effective_status(lic, now) != status:  # status is computed (expiry), so filter after loading
            continue
        items.append({**license_view(session, lic, now), "organization": org_name})
    return {"total": len(items), "items": items[offset:offset + limit]}


def license_detail(ctx: AppContext, session: Session, license_id: uuid.UUID) -> dict[str, Any]:
    lic = session.get(License, license_id)
    if lic is None:
        raise ProblemError(errors.NOT_FOUND, "licence not found")
    org = session.get(Organization, lic.organization_id)
    acts = session.execute(select(Activation, Device, User.email).join(Device, Device.id == Activation.device_id)
                           .outerjoin(User, User.id == Activation.user_id).where(Activation.license_id == lic.id)
                           .order_by(Activation.activated_at.desc())).all()
    return {
        **license_view(session, lic, ctx.now()), "organization": org.name if org else None,
        "catalog_version": lic.catalog_version, "status_reason": lic.status_reason,
        "entitlements": ctx.catalog.entitlements_for(lic.edition, lic.custom_entitlements),
        "activations": [_activation_view(a, d, email) for a, d, email in acts],
    }


def _activation_view(a: Activation, d: Device, email: str | None) -> dict[str, Any]:
    return {"activation_id": str(a.id), "license_id": str(a.license_id), "seat_no": a.seat_no, "status": a.status,
            "device_id": str(d.id), "device_label": d.label, "fingerprint": d.fingerprint[:12] + "…",
            "user": email, "app_product": a.app_product, "app_version": a.app_version, "os": a.os,
            "activated_at": iso(a.activated_at), "last_refresh_at": iso(a.last_refresh_at),
            "ended_at": iso(a.ended_at), "end_reason": a.end_reason}


def activations(ctx: AppContext, session: Session, *, q: str | None, status: str | None,
                limit: int | None, offset: int | None) -> dict[str, Any]:
    limit, offset = _page(limit, offset)
    stmt = (select(Activation, Device, User.email).join(Device, Device.id == Activation.device_id)
            .outerjoin(User, User.id == Activation.user_id))
    if status:
        stmt = stmt.where(Activation.status == status)
    if q:
        stmt = stmt.where(or_(Device.label.ilike(_like(q), escape="\\"), User.email.like(_like(q.lower()), escape="\\"),
                              Device.fingerprint.like(q.lower().replace("…", "") + "%")))
    total = session.execute(select(func.count()).select_from(stmt.subquery())).scalar_one()
    rows = session.execute(stmt.order_by(Activation.activated_at.desc()).limit(limit).offset(offset)).all()
    return {"total": total, "items": [_activation_view(a, d, e) for a, d, e in rows]}


def audit_log(ctx: AppContext, session: Session, *, action: str | None, target_id: str | None,
              limit: int | None, offset: int | None) -> dict[str, Any]:
    limit, offset = _page(limit, offset)
    stmt = select(AuditLog, User.email).outerjoin(User, User.id == AuditLog.actor_user_id)
    if action:
        stmt = stmt.where(AuditLog.action.like(action.replace("%", "") + "%"))
    if target_id:
        stmt = stmt.where(AuditLog.target_id == target_id)
    total = session.execute(select(func.count()).select_from(stmt.subquery())).scalar_one()
    rows = session.execute(stmt.order_by(AuditLog.id.desc()).limit(limit).offset(offset)).all()
    return {"total": total, "items": [{"id": r.id, "at": iso(r.at), "actor": email, "ip": r.actor_ip, "action": r.action,
                                       "target_type": r.target_type, "target_id": r.target_id, "detail": r.detail,
                                       "request_id": r.request_id} for r, email in rows]}


def _csv_safe(value: Any) -> str:
    """Prevent CSV / formula injection when the report is opened in a spreadsheet (OWASP)."""
    text = "" if value is None else str(value)
    return "'" + text if text[:1] in ("=", "+", "-", "@", "\t", "\r") else text


def licenses_csv(ctx: AppContext, session: Session) -> str:
    now = ctx.now()
    buf = io.StringIO()
    w = csv.writer(buf)
    w.writerow(["license_id", "organization", "product", "edition", "term", "status", "seats", "seats_used",
                "starts_at", "expires_at", "order_reference"])
    rows = session.execute(select(License, Organization.name).join(Organization, Organization.id == License.organization_id)
                           .order_by(License.created_at)).all()
    for lic, org in rows:
        v = license_view(session, lic, now)
        w.writerow([_csv_safe(x) for x in (v["license_id"], org, lic.product, lic.edition, lic.term, v["status"],
                                           lic.seats, v["seats_used"], v["starts_at"], v["expires_at"], lic.order_reference)])
    return buf.getvalue()
