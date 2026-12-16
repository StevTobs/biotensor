"""Organization management in the admin console (BT-06.01.02).

Staff create an organization for a sales-led customer and manage who belongs to it. People are never created
here: an owner or member must already have an account (registered on the website), so consent and the terms
acceptance stay with the person. Every change locks the organization row, checks the `version` the staff member
read (stale = 409), bumps it and writes an audit record.

Not here on purpose: deleting or merging organizations (licences and orders refer to them; decision for the owner).
"""
from __future__ import annotations

import uuid
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from .. import errors
from ..context import AppContext
from ..errors import ProblemError
from ..guards import audit
from ..models import Membership, Organization, User
from .accounts import normalize_email
from .customers import OPEN_ACCOUNT, _detail

MEMBER_ROLES = ("org_admin", "org_member")  # org_owner changes only through transfer_ownership


def _locked_org(session: Session, organization_id: uuid.UUID, version: int) -> Organization:
    org = session.execute(select(Organization).where(Organization.id == organization_id)
                          .with_for_update()).scalar_one_or_none()
    if org is None:
        raise ProblemError(errors.NOT_FOUND, "customer not found")
    if org.version != version:
        raise ProblemError(errors.CONFLICT, "This customer was changed by someone else: reload and try again")
    return org


def _open_user(session: Session, email: str) -> User:
    user = session.execute(select(User).where(User.email == normalize_email(email))).scalar_one_or_none()
    if user is None:
        raise ProblemError(errors.NOT_FOUND, "No account with this email: ask the person to register on the website first")
    if user.status not in OPEN_ACCOUNT:
        raise ProblemError(errors.CONFLICT, "This account is closed")
    return user


def _membership(session: Session, org_id: uuid.UUID, user_id: uuid.UUID) -> Membership:
    m = session.get(Membership, (user_id, org_id))
    if m is None:
        raise ProblemError(errors.NOT_FOUND, "member not found")
    return m


def _bump(ctx: AppContext, org: Organization) -> dict[str, int]:
    before = org.version
    org.version = before + 1
    org.updated_at = ctx.now()
    return {"before": before, "after": org.version}


def create_organization(ctx: AppContext, session: Session, *, actor: User, name: str, owner_email: str,
                        notes: str | None, ip: str | None) -> dict[str, Any]:
    owner = _open_user(session, owner_email)
    org = Organization(name=name, notes=notes, version=1, created_at=ctx.now())
    session.add(org)
    session.flush()
    session.add(Membership(user_id=owner.id, organization_id=org.id, role="org_owner"))
    session.flush()
    audit(session, "organization.create", "organization", org.id, actor=actor.id, ip=ip, name=name,
          owner_user_id=str(owner.id), notes_length=len(notes or ""))
    return _detail(ctx, session, org)


def add_member(ctx: AppContext, session: Session, *, actor: User, organization_id: uuid.UUID, version: int,
               email: str, role: str, ip: str | None) -> dict[str, Any]:
    org = _locked_org(session, organization_id, version)
    user = _open_user(session, email)
    if session.get(Membership, (user.id, org.id)) is not None:
        raise ProblemError(errors.CONFLICT, "This person is already a member")
    session.add(Membership(user_id=user.id, organization_id=org.id, role=role))
    v = _bump(ctx, org)
    session.flush()
    audit(session, "organization.member_add", "organization", org.id, actor=actor.id, ip=ip,
          user_id=str(user.id), role=role, version=v)
    return _detail(ctx, session, org)


def change_role(ctx: AppContext, session: Session, *, actor: User, organization_id: uuid.UUID, version: int,
                user_id: uuid.UUID, role: str, ip: str | None) -> dict[str, Any]:
    org = _locked_org(session, organization_id, version)
    m = _membership(session, org.id, user_id)
    if m.role == "org_owner":
        raise ProblemError(errors.CONFLICT, "Transfer ownership to someone else first")
    if m.role == role:
        return _detail(ctx, session, org)
    before = m.role
    m.role = role
    v = _bump(ctx, org)
    session.flush()
    audit(session, "organization.member_role", "organization", org.id, actor=actor.id, ip=ip,
          user_id=str(user_id), role={"before": before, "after": role}, version=v)
    return _detail(ctx, session, org)


def remove_member(ctx: AppContext, session: Session, *, actor: User, organization_id: uuid.UUID, version: int,
                  user_id: uuid.UUID, ip: str | None) -> dict[str, Any]:
    org = _locked_org(session, organization_id, version)
    m = _membership(session, org.id, user_id)
    if m.role == "org_owner":
        raise ProblemError(errors.CONFLICT, "The owner cannot be removed: transfer ownership first")
    role = m.role
    session.delete(m)
    v = _bump(ctx, org)
    session.flush()
    audit(session, "organization.member_remove", "organization", org.id, actor=actor.id, ip=ip,
          user_id=str(user_id), role=role, version=v)
    return _detail(ctx, session, org)


def transfer_ownership(ctx: AppContext, session: Session, *, actor: User, organization_id: uuid.UUID, version: int,
                       user_id: uuid.UUID, ip: str | None) -> dict[str, Any]:
    org = _locked_org(session, organization_id, version)
    new = _membership(session, org.id, user_id)
    if new.role == "org_owner":
        return _detail(ctx, session, org)
    person = session.get(User, user_id)
    if person is None or person.status not in OPEN_ACCOUNT:
        raise ProblemError(errors.CONFLICT, "The new owner's account is closed")
    owners = list(session.execute(select(Membership).where(Membership.organization_id == org.id,
                                                           Membership.role == "org_owner")).scalars())
    for old in owners:
        old.role = "org_admin"  # the previous owner stays in the organization as an admin
    new.role = "org_owner"
    v = _bump(ctx, org)
    session.flush()
    count = session.execute(select(func.count()).select_from(Membership).where(
        Membership.organization_id == org.id, Membership.role == "org_owner")).scalar_one()
    if count != 1:  # pragma: no cover - guarded above; never leave an organization with two owners
        raise ProblemError(errors.CONFLICT, "ownership could not be transferred")
    audit(session, "organization.owner_transfer", "organization", org.id, actor=actor.id, ip=ip,
          from_user_ids=[str(o.user_id) for o in owners], to_user_id=str(user_id), version=v)
    return _detail(ctx, session, org)
