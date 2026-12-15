"""Staff accounts and their roles (BT-06.01.04). bt_admin only.

Staff accounts are created with the CLI `bt-license-admin create-staff` (password + authenticator enrolment shown
once on the operator's terminal) and are marked accepted_terms_version = "staff". A customer account can never be
given a staff role here. Roles change with an expected "before" list (stale = 409), the change is audited, and the
person's admin sessions end so the next sign-in shows the new rights. bt_admin cannot remove its own bt_admin role,
and the last bt_admin with an authenticator cannot be removed: the console must never lock everyone out.
"""
from __future__ import annotations

import uuid
from typing import Any

from sqlalchemy import func, select, update
from sqlalchemy.orm import Session

from .. import errors, rbac
from ..context import AppContext, iso
from ..errors import ProblemError
from ..guards import audit
from ..models import AuthSession, StaffRole, User

STAFF_MARKER = "staff"  # User.accepted_terms_version of accounts created by `create-staff`


def _roles(session: Session, user_id: uuid.UUID) -> list[str]:
    return sorted(session.execute(select(StaffRole.role).where(StaffRole.user_id == user_id)).scalars())


def _view(ctx: AppContext, session: Session, u: User) -> dict[str, Any]:
    last = session.execute(select(func.max(AuthSession.last_used_at)).where(
        AuthSession.user_id == u.id, AuthSession.kind == "admin")).scalar_one()
    return {"user_id": str(u.id), "email": u.email, "name": u.name, "status": u.status, "roles": _roles(session, u.id),
            "mfa_enrolled": u.mfa_secret_enc is not None, "created_at": iso(u.created_at), "last_seen_at": iso(last)}


def list_staff(ctx: AppContext, session: Session) -> dict[str, Any]:
    with_role = select(StaffRole.user_id)
    rows = session.execute(select(User).where((User.accepted_terms_version == STAFF_MARKER) | User.id.in_(with_role))
                           .order_by(User.email)).scalars()
    return {"roles": {r: rbac.ROLE_DESCRIPTIONS[r] for r in rbac.ROLES},
            "permissions": {p: sorted(roles) for p, roles in rbac.PERMISSIONS.items()},
            "items": [_view(ctx, session, u) for u in rows]}


def _admins_with_mfa(session: Session) -> int:
    return session.execute(select(func.count()).select_from(StaffRole).join(User, User.id == StaffRole.user_id).where(
        StaffRole.role == "bt_admin", User.mfa_secret_enc.is_not(None), User.status == "active")).scalar_one()


def set_roles(ctx: AppContext, session: Session, *, actor: User, user_id: uuid.UUID, roles: list[str],
              expected: list[str], ip: str | None) -> dict[str, Any]:
    user = session.execute(select(User).where(User.id == user_id).with_for_update()).scalar_one_or_none()
    if user is None or (user.accepted_terms_version != STAFF_MARKER and not _roles(session, user_id)):
        raise ProblemError(errors.NOT_FOUND, "staff account not found (customer accounts cannot get staff roles)")
    before = _roles(session, user.id)
    if sorted(set(expected)) != before:
        raise ProblemError(errors.CONFLICT, "Roles were changed by someone else: reload and try again")
    after = sorted(set(roles))
    if after == before:
        return _view(ctx, session, user)
    if after and user.mfa_secret_enc is None:
        raise ProblemError(errors.CONFLICT, "This account has no authenticator enrolled")
    if user.id == actor.id and "bt_admin" in before and "bt_admin" not in after:
        raise ProblemError(errors.CONFLICT, "You cannot remove your own bt_admin role")
    for role in set(before) - set(after):
        session.execute(StaffRole.__table__.delete().where(StaffRole.user_id == user.id, StaffRole.role == role))
    for role in set(after) - set(before):
        session.add(StaffRole(user_id=user.id, role=role))
    session.flush()
    if "bt_admin" in before and "bt_admin" not in after and _admins_with_mfa(session) == 0:
        raise ProblemError(errors.CONFLICT, "At least one bt_admin must remain")
    revoked = session.execute(update(AuthSession).where(AuthSession.user_id == user.id, AuthSession.kind == "admin",
                                                        AuthSession.revoked_at.is_(None))
                              .values(revoked_at=ctx.now())).rowcount if user.id != actor.id else 0
    audit(session, "staff.roles", "user", user.id, actor=actor.id, ip=ip, before=before, after=after,
          sessions_revoked=revoked)
    return _view(ctx, session, user)
