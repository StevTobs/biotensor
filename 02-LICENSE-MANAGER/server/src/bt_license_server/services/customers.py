"""Customer management in the admin console (BT-06.01.01).

A customer is an Organization with its members (Membership) who registered on the website. Staff can list,
search, filter, open and edit a customer here; licences, activations and downloads are shown as a read-only
summary (they have their own pages and their own tasks).

Privacy: members whose account is closed or deleted (anonymised) are shown without personal data and cannot
be found by their email or phone. An organization with no open account left is read-only.
"""
from __future__ import annotations

import csv
import io
import uuid
from datetime import UTC, date, datetime, time, timedelta
from typing import Any

from sqlalchemy import exists, func, or_, select
from sqlalchemy.orm import Session

from .. import errors
from ..context import AppContext, iso
from ..errors import ProblemError
from ..guards import audit
from ..models import Activation, Device, Download, License, Membership, Organization, User
from .admin import _activation_view, _csv_safe, _like, _page
from .licensing import effective_status, license_view

OPEN_ACCOUNT = ("active", "locked")  # closed / deleted accounts keep no visible personal data here
SORTS = {
    "-created_at": (Organization.created_at.desc(), Organization.id.desc()),
    "created_at": (Organization.created_at.asc(), Organization.id.asc()),
    "name": (Organization.name.asc(), Organization.id.asc()),
    "-name": (Organization.name.desc(), Organization.id.desc()),
}
RECENT = 10          # rows of activations / downloads in the detail summary
DETAIL_LICENSES = 50  # licences listed in the detail (the licences page has the rest)
NOTES_MAX = 2000
NAME_MAX = 200


# ------------------------------------------------------------------ list / search


def _filtered(q: str | None, has_license: bool | None, verified: bool | None,
              created_from: date | None, created_to: date | None):
    stmt = select(Organization)
    if q:
        match = User.email.like(_like(q.lower()), escape="\\")
        digits = "".join(ch for ch in q if ch.isdigit())
        if len(digits) >= 4:  # search by phone: any part of the number, or the full number written the Thai way
            match = or_(match, User.phone.like(f"%{digits[1:] if digits.startswith('0') else digits}%"))
        sub = (select(Membership.organization_id).join(User, User.id == Membership.user_id)
               .where(match, User.status.in_(OPEN_ACCOUNT)))  # closed accounts cannot be found by their data
        stmt = stmt.where(or_(Organization.name.ilike(_like(q), escape="\\"), Organization.id.in_(sub)))
    if has_license is not None:
        any_lic = exists().where(License.organization_id == Organization.id)
        stmt = stmt.where(any_lic if has_license else ~any_lic)
    if verified is not None:
        any_verified = (exists().where(Membership.organization_id == Organization.id)
                        .where(User.id == Membership.user_id, User.email_verified_at.is_not(None),
                               User.status.in_(OPEN_ACCOUNT)))
        stmt = stmt.where(any_verified if verified else ~any_verified)
    if created_from and created_to and created_from > created_to:
        raise ProblemError(errors.VALIDATION, "created_from must not be after created_to")
    if created_from:
        stmt = stmt.where(Organization.created_at >= datetime.combine(created_from, time.min, UTC))
    if created_to:  # inclusive: the whole day (UTC)
        stmt = stmt.where(Organization.created_at < datetime.combine(created_to + timedelta(days=1), time.min, UTC))
    return stmt


def _sorted(stmt, sort: str | None):
    key = sort or "-created_at"
    if key not in SORTS:
        raise ProblemError(errors.VALIDATION, f"sort must be one of {', '.join(SORTS)}")
    return stmt.order_by(*SORTS[key])


def _member_rows(session: Session, org_id: uuid.UUID) -> list[Any]:
    return session.execute(
        select(User.id, User.email, User.name, User.phone, User.line_id, User.status, User.email_verified_at,
               User.created_at, Membership.role)
        .join(Membership, Membership.user_id == User.id).where(Membership.organization_id == org_id)
        .order_by(Membership.role, User.created_at)).all()


def _member_view(m: Any, *, detail: bool = False) -> dict[str, Any]:
    open_account = m.status in OPEN_ACCOUNT
    out = {"user_id": str(m.id), "email": m.email if open_account else None, "name": m.name if open_account else None,
           "phone": m.phone if open_account else None, "line_id": m.line_id if open_account else None,
           "role": m.role, "verified": m.email_verified_at is not None and open_account,
           "status": m.status}
    if detail:
        out["registered_at"] = iso(m.created_at)
    return out


def _read_only(members: list[Any]) -> bool:
    return not any(m.status in OPEN_ACCOUNT for m in members)


def customers(ctx: AppContext, session: Session, *, q: str | None, has_license: bool | None = None,
              verified: bool | None = None, created_from: date | None = None, created_to: date | None = None,
              sort: str | None = None, limit: int | None, offset: int | None) -> dict[str, Any]:
    """GET /admin/customers. Keys of the BT-03 response are unchanged; new keys are additive."""
    limit, offset = _page(limit, offset)
    stmt = _filtered(q, has_license, verified, created_from, created_to)
    total = session.execute(select(func.count()).select_from(stmt.subquery())).scalar_one()
    out = []
    for org in session.execute(_sorted(stmt, sort).limit(limit).offset(offset)).scalars():
        members = _member_rows(session, org.id)
        out.append({"organization_id": str(org.id), "name": org.name, "created_at": iso(org.created_at),
                    "members": [_member_view(m) for m in members],
                    "licenses": session.execute(select(func.count()).select_from(License)
                                                .where(License.organization_id == org.id)).scalar_one(),
                    "version": org.version, "updated_at": iso(org.updated_at), "read_only": _read_only(members)})
    return {"total": total, "items": out}


# ------------------------------------------------------------------ detail


def customer_detail(ctx: AppContext, session: Session, organization_id: uuid.UUID) -> dict[str, Any]:
    org = session.get(Organization, organization_id)
    if org is None:
        raise ProblemError(errors.NOT_FOUND, "customer not found")
    return _detail(ctx, session, org)


def _detail(ctx: AppContext, session: Session, org: Organization) -> dict[str, Any]:
    now = ctx.now()
    members = _member_rows(session, org.id)
    open_ids = {m.id for m in members if m.status in OPEN_ACCOUNT}
    lics = list(session.execute(select(License).where(License.organization_id == org.id)
                                .order_by(License.created_at.desc())).scalars())
    by_status: dict[str, int] = {}
    for lic in lics:
        st = effective_status(lic, now)
        by_status[st] = by_status.get(st, 0) + 1
    upcoming = [lic.expires_at for lic in lics if lic.expires_at and lic.expires_at > now
                and effective_status(lic, now) == "active"]
    lic_ids = [lic.id for lic in lics]
    act_q = (select(Activation, Device, User.email, User.status).join(Device, Device.id == Activation.device_id)
             .outerjoin(User, User.id == Activation.user_id).where(Activation.license_id.in_(lic_ids)))
    acts = session.execute(act_q.order_by(Activation.activated_at.desc()).limit(RECENT)).all() if lic_ids else []
    act_active = session.execute(select(func.count()).select_from(Activation).where(
        Activation.license_id.in_(lic_ids), Activation.status == "active")).scalar_one() if lic_ids else 0
    member_ids = [m.id for m in members]
    dl_q = (select(Download, User.email, User.status).join(User, User.id == Download.user_id)
            .where(Download.user_id.in_(member_ids)))
    downloads = session.execute(dl_q.order_by(Download.created_at.desc()).limit(RECENT)).all() if member_ids else []
    dl_30d = session.execute(select(func.count()).select_from(Download).where(
        Download.user_id.in_(member_ids), Download.created_at > now - timedelta(days=30))).scalar_one() if member_ids else 0
    return {
        "organization_id": str(org.id), "name": org.name, "notes": org.notes, "version": org.version,
        "created_at": iso(org.created_at), "updated_at": iso(org.updated_at), "read_only": not open_ids,
        "members": [_member_view(m, detail=True) for m in members],
        "licenses": {"total": len(lics), "by_status": by_status, "next_expiry": iso(min(upcoming)) if upcoming else None,
                     "items": [license_view(session, lic, now) for lic in lics[:DETAIL_LICENSES]]},
        "activations": {"active": act_active,
                        "recent": [{**_activation_view(a, d, email if st in OPEN_ACCOUNT else None)}
                                   for a, d, email, st in acts]},
        "downloads": {"last_30d": dl_30d,
                      "recent": [{"product": dl.product, "version": dl.version, "at": iso(dl.created_at),
                                  "user": email if st in OPEN_ACCOUNT else None} for dl, email, st in downloads]},
    }


# ------------------------------------------------------------------ edit


def update_customer(ctx: AppContext, session: Session, *, actor: User, organization_id: uuid.UUID, version: int,
                    changes: dict[str, Any], ip: str | None) -> dict[str, Any]:
    """PATCH /admin/customers/{id}: name and internal notes. Optimistic concurrency on `version`; audited."""
    # PostgreSQL: row lock. SQLite: BEGIN IMMEDIATE already serialises writers.
    org = session.execute(select(Organization).where(Organization.id == organization_id)
                          .with_for_update()).scalar_one_or_none()
    if org is None:
        raise ProblemError(errors.NOT_FOUND, "customer not found")
    if org.version != version:
        raise ProblemError(errors.CONFLICT, "This customer was changed by someone else: reload and try again")
    if _read_only(_member_rows(session, org.id)):
        raise ProblemError(errors.CONFLICT, "This customer has no open account left and cannot be edited")
    detail: dict[str, Any] = {}
    if "name" in changes and changes["name"] != org.name:
        detail["name"] = {"before": org.name, "after": changes["name"]}
        org.name = changes["name"]
    if "notes" in changes and changes["notes"] != org.notes:
        # The note is free text and may mention people: the append-only audit log keeps only that it changed.
        detail["notes"] = {"changed": True, "before_length": len(org.notes or ""),
                           "after_length": len(changes["notes"] or "")}
        org.notes = changes["notes"]
    if not detail:  # same values sent again: nothing to change, nothing to audit
        return _detail(ctx, session, org)
    before = org.version
    org.version = before + 1
    org.updated_at = ctx.now()
    session.flush()
    audit(session, "customer.update", "organization", org.id, actor=actor.id, ip=ip, fields=sorted(detail),
          changes=detail, version={"before": before, "after": org.version})
    return _detail(ctx, session, org)


# ------------------------------------------------------------------ report


CSV_COLUMNS = ["organization_id", "organization", "created_at", "members", "owner_name", "owner_email",
               "owner_phone", "email_verified", "licenses_total", "licenses_active", "next_expiry"]


def customers_csv(ctx: AppContext, session: Session, *, q: str | None = None, has_license: bool | None = None,
                  verified: bool | None = None, created_from: date | None = None, created_to: date | None = None,
                  sort: str | None = None) -> str:
    """Same filters as the list. No internal notes, no secrets; closed accounts appear without personal data."""
    now = ctx.now()
    buf = io.StringIO()
    w = csv.writer(buf)
    w.writerow(CSV_COLUMNS)
    stmt = _sorted(_filtered(q, has_license, verified, created_from, created_to), sort)
    for org in session.execute(stmt).scalars():
        members = [_member_view(m) for m in _member_rows(session, org.id)]
        owner = next((m for m in members if m["role"] == "org_owner"), members[0] if members else {})
        lics = list(session.execute(select(License).where(License.organization_id == org.id)).scalars())
        active = [lic for lic in lics if effective_status(lic, now) == "active"]
        upcoming = [lic.expires_at for lic in active if lic.expires_at]
        w.writerow([_csv_safe(x) for x in (
            org.id, org.name, iso(org.created_at), len(members), owner.get("name"), owner.get("email"),
            owner.get("phone"), "yes" if any(m["verified"] for m in members) else "no", len(lics), len(active),
            iso(min(upcoming)) if upcoming else None)])
    return buf.getvalue()
