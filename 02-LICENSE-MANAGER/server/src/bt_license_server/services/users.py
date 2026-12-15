"""User management in the admin console (BT-06.01.03): customer accounts registered on the website.

Staff can find a person, see their organizations and sign-in state, lock / unlock the account, sign them out
everywhere, and send a new verification or password-reset email. Staff never see or set a password, and never
create accounts (the person registers and accepts the terms themselves). Staff accounts are managed in RBAC
(BT-06.01.04), not here. Closed / deleted accounts are shown without personal data and cannot be changed.
"""
from __future__ import annotations

import uuid
from typing import Any

from sqlalchemy import exists, func, or_, select, update
from sqlalchemy.orm import Session

from .. import errors
from ..context import AppContext, iso
from ..errors import ProblemError
from ..guards import audit
from ..models import AuthSession, Membership, Organization, StaffRole, User
from . import accounts
from .admin import _like, _page
from .customers import OPEN_ACCOUNT

SORTS = {"-created_at": (User.created_at.desc(), User.id.desc()), "created_at": (User.created_at.asc(), User.id.asc()),
         "email": (User.email.asc(), User.id.asc())}
STATUSES = ("active", "locked", "closed", "deleted")
# staff accounts (with a role, or created as staff and since stripped of roles) are listed in RBAC, not here
_customer = ~exists().where(StaffRole.user_id == User.id) & (User.accepted_terms_version != "staff")


def _view(ctx: AppContext, session: Session, u: User, *, detail: bool = False) -> dict[str, Any]:
    open_account = u.status in OPEN_ACCOUNT
    now = ctx.now()
    out: dict[str, Any] = {
        "user_id": str(u.id), "status": u.status,
        "email": u.email if open_account else None, "name": u.name if open_account else None,
        "phone": u.phone if open_account else None, "line_id": u.line_id if open_account else None,
        "email_verified": u.email_verified_at is not None, "created_at": iso(u.created_at),
        "login_locked_until": iso(u.locked_until) if u.locked_until and u.locked_until > now else None,
        "closed_at": iso(u.closed_at),
    }
    orgs = session.execute(select(Organization.id, Organization.name, Membership.role)
                           .join(Membership, Membership.organization_id == Organization.id)
                           .where(Membership.user_id == u.id).order_by(Organization.name)).all()
    out["organizations"] = [{"organization_id": str(o.id), "name": o.name, "role": o.role} for o in orgs]
    if detail:
        sessions = session.execute(select(AuthSession.kind, func.max(AuthSession.last_used_at), func.count())
                                   .where(AuthSession.user_id == u.id, AuthSession.revoked_at.is_(None),
                                          AuthSession.expires_at > now).group_by(AuthSession.kind)).all()
        out["active_sessions"] = {kind: count for kind, _, count in sessions}
        last = [t for _, t, _ in sessions if t is not None]
        out["last_seen_at"] = iso(max(last)) if last else None
        out["marketing_opt_in"] = u.marketing_opt_in if open_account else None
        out["accepted_terms_version"] = u.accepted_terms_version
    return out


def list_users(ctx: AppContext, session: Session, *, q: str | None, status: str | None, verified: bool | None,
               sort: str | None, limit: int | None, offset: int | None) -> dict[str, Any]:
    limit, offset = _page(limit, offset)
    stmt = select(User).where(_customer)
    if q:
        match = or_(User.email.like(_like(q.lower()), escape="\\"), User.name.ilike(_like(q), escape="\\"))
        digits = "".join(ch for ch in q if ch.isdigit())
        if len(digits) >= 4:
            match = or_(match, User.phone.like(f"%{digits[1:] if digits.startswith('0') else digits}%"))
        with_org = select(Membership.user_id).join(Organization, Organization.id == Membership.organization_id).where(
            Organization.name.ilike(_like(q), escape="\\"))
        # personal data of closed accounts is not searchable; the organization name still is
        stmt = stmt.where(or_(match & User.status.in_(OPEN_ACCOUNT), User.id.in_(with_org)))
    if status:
        if status not in STATUSES:
            raise ProblemError(errors.VALIDATION, f"status must be one of {', '.join(STATUSES)}")
        stmt = stmt.where(User.status == status)
    if verified is not None:
        stmt = stmt.where(User.email_verified_at.is_not(None) if verified else User.email_verified_at.is_(None))
    key = sort or "-created_at"
    if key not in SORTS:
        raise ProblemError(errors.VALIDATION, f"sort must be one of {', '.join(SORTS)}")
    total = session.execute(select(func.count()).select_from(stmt.subquery())).scalar_one()
    rows = session.execute(stmt.order_by(*SORTS[key]).limit(limit).offset(offset)).scalars()
    return {"total": total, "items": [_view(ctx, session, u) for u in rows]}


def _customer_user(session: Session, user_id: uuid.UUID, *, lock: bool = False) -> User:
    stmt = select(User).where(User.id == user_id)
    if lock:
        stmt = stmt.with_for_update()
    user = session.execute(stmt).scalar_one_or_none()
    if (user is None or user.accepted_terms_version == "staff"
            or session.execute(select(StaffRole).where(StaffRole.user_id == user_id)).first()):
        raise ProblemError(errors.NOT_FOUND, "user not found")  # staff accounts: RBAC page
    return user


def user_detail(ctx: AppContext, session: Session, user_id: uuid.UUID) -> dict[str, Any]:
    return _view(ctx, session, _customer_user(session, user_id), detail=True)


def _changeable(user: User) -> None:
    if user.status not in OPEN_ACCOUNT:
        raise ProblemError(errors.CONFLICT, "This account is closed and cannot be changed")


def _revoke_sessions(ctx: AppContext, session: Session, user_id: uuid.UUID) -> int:
    return session.execute(update(AuthSession).where(AuthSession.user_id == user_id, AuthSession.revoked_at.is_(None))
                           .values(revoked_at=ctx.now())).rowcount


def lock(ctx: AppContext, session: Session, *, actor: User, user_id: uuid.UUID, reason: str, ip: str | None) -> dict:
    """Sign-in refused until unlocked; signed in everywhere is ended. Licences and devices are not touched."""
    user = _customer_user(session, user_id, lock=True)
    _changeable(user)
    if user.status != "locked":
        user.status = "locked"
        revoked = _revoke_sessions(ctx, session, user.id)
        audit(session, "account.admin_lock", "user", user.id, actor=actor.id, ip=ip, reason=reason, sessions_revoked=revoked)
    return _view(ctx, session, user, detail=True)


def unlock(ctx: AppContext, session: Session, *, actor: User, user_id: uuid.UUID, reason: str | None,
           ip: str | None) -> dict:
    """Clears a staff lock and the temporary lock after failed sign-ins."""
    user = _customer_user(session, user_id, lock=True)
    _changeable(user)
    temp = user.locked_until is not None and user.locked_until > ctx.now()
    if user.status == "locked" or temp or user.failed_logins:
        was = user.status
        user.status, user.locked_until, user.failed_logins = "active", None, 0
        audit(session, "account.admin_unlock", "user", user.id, actor=actor.id, ip=ip, reason=reason,
              was={"status": was, "temporary_lock": temp})
    return _view(ctx, session, user, detail=True)


def revoke_sessions(ctx: AppContext, session: Session, *, actor: User, user_id: uuid.UUID, ip: str | None) -> dict:
    user = _customer_user(session, user_id, lock=True)
    _changeable(user)
    revoked = _revoke_sessions(ctx, session, user.id)
    if revoked:
        audit(session, "account.admin_signout", "user", user.id, actor=actor.id, ip=ip, sessions_revoked=revoked)
    return {"sessions_revoked": revoked}


def resend_verification(ctx: AppContext, session: Session, *, actor: User, user_id: uuid.UUID, ip: str | None) -> None:
    user = _customer_user(session, user_id, lock=True)
    _changeable(user)
    if user.email_verified_at is not None:
        raise ProblemError(errors.CONFLICT, "Email is already verified")
    accounts._send_verification(ctx, session, user)
    audit(session, "account.admin_verification_email", "user", user.id, actor=actor.id, ip=ip)


def send_password_reset(ctx: AppContext, session: Session, *, actor: User, user_id: uuid.UUID, ip: str | None) -> None:
    """The person sets the new password from the email link; staff never see it."""
    user = _customer_user(session, user_id, lock=True)
    if user.status != "active":
        raise ProblemError(errors.CONFLICT, "Unlock the account first" if user.status == "locked"
                           else "This account is closed and cannot be changed")
    accounts.request_password_reset(ctx, session, user.email)
    audit(session, "account.admin_password_reset", "user", user.id, actor=actor.id, ip=ip)
