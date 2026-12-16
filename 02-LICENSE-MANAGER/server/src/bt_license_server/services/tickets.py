"""Support tickets (BT-06.01.09).

Customers open and answer tickets through the License API (website account page / desktop app); BIOTENSOR
support answers in the admin console. Text only, no attachments: customer datasets and images never reach the
cloud this way (BT-06.01.15). Internal notes are staff-only and are never returned by a customer endpoint.

Status: open (waiting for BIOTENSOR) -> pending_customer (we answered) -> resolved -> closed.
A customer reply re-opens a pending or resolved ticket; a closed ticket takes no more messages.
"""
from __future__ import annotations

import logging
import uuid
from typing import Any

from sqlalchemy import exists, func, or_, select
from sqlalchemy.orm import Session, aliased

from .. import errors, rbac
from ..context import AppContext, iso
from ..errors import ProblemError
from ..guards import audit
from ..models import Membership, Organization, StaffRole, SupportTicket, TicketMessage, User
from .admin import _like, _page
from .customers import OPEN_ACCOUNT

log = logging.getLogger(__name__)

CATEGORIES = ("license", "installation", "bug", "question", "other")
PRIORITIES = ("low", "normal", "high", "urgent")
STATUSES = ("open", "pending_customer", "resolved", "closed")
SUPPORT_NAME = "BIOTENSOR Support"
TICKET_PAGE = "/account/support/"


def _number(t: SupportTicket) -> str:
    return f"T-{t.id:06d}"


def _summary(t: SupportTicket) -> dict[str, Any]:
    return {"ticket_id": t.id, "number": _number(t), "subject": t.subject, "category": t.category,
            "product": t.product, "priority": t.priority, "status": t.status, "row_version": t.row_version,
            "created_at": iso(t.created_at), "updated_at": iso(t.updated_at)}


def _touch(ctx: AppContext, t: SupportTicket) -> None:
    t.updated_at = ctx.now()
    t.row_version += 1


# ---------------------------------------------------------------- customer side


def _customer_ticket(session: Session, user: User, ticket_id: int, lock: bool = False) -> SupportTicket:
    stmt = select(SupportTicket).where(SupportTicket.id == ticket_id, SupportTicket.created_by == user.id)
    t = session.execute(stmt.with_for_update() if lock else stmt).scalar_one_or_none()
    if t is None:  # someone else's ticket looks exactly like a missing one
        raise ProblemError(errors.NOT_FOUND, "ticket not found")
    return t


def create(ctx: AppContext, session: Session, *, user: User, organization_id: uuid.UUID | None, subject: str,
           category: str, product: str | None, body: str, ip: str | None) -> dict[str, Any]:
    if user.email_verified_at is None:
        raise ProblemError(errors.EMAIL_NOT_VERIFIED)
    orgs = list(session.execute(select(Membership.organization_id).where(Membership.user_id == user.id)).scalars())
    if organization_id is None:
        if len(orgs) != 1:
            raise ProblemError(errors.VALIDATION, "organization_id is required when you belong to several organizations")
        organization_id = orgs[0]
    elif organization_id not in orgs:
        raise ProblemError(errors.NOT_FOUND, "organization not found")
    now = ctx.now()
    t = SupportTicket(organization_id=organization_id, created_by=user.id, subject=subject, category=category,
                      product=product, priority="normal", status="open", created_at=now, updated_at=now)
    session.add(t)
    session.flush()
    session.add(TicketMessage(ticket_id=t.id, author_id=user.id, body=body, internal=False, created_at=now))
    audit(session, "ticket.create", "ticket", t.id, actor=user.id, ip=ip, category=category, product=product)
    return customer_detail(session, user, t.id)


def my_tickets(session: Session, user: User) -> dict[str, Any]:
    rows = session.execute(select(SupportTicket).where(SupportTicket.created_by == user.id)
                           .order_by(SupportTicket.updated_at.desc(), SupportTicket.id.desc()).limit(200)).scalars()
    items = [_summary(t) for t in rows]
    return {"total": len(items), "items": items}


def customer_detail(session: Session, user: User, ticket_id: int) -> dict[str, Any]:
    t = _customer_ticket(session, user, ticket_id)
    msgs = session.execute(select(TicketMessage).where(TicketMessage.ticket_id == t.id, TicketMessage.internal.is_(False))
                           .order_by(TicketMessage.id)).scalars()
    return {**_summary(t), "messages": [
        {"message_id": m.id, "from": "customer" if m.author_id == user.id else "support",
         "author": "คุณ" if m.author_id == user.id else SUPPORT_NAME, "body": m.body, "created_at": iso(m.created_at)}
        for m in msgs]}


def customer_reply(ctx: AppContext, session: Session, *, user: User, ticket_id: int, body: str,
                   ip: str | None) -> dict[str, Any]:
    t = _customer_ticket(session, user, ticket_id, lock=True)
    if t.status == "closed":
        raise ProblemError(errors.CONFLICT, "this ticket is closed; please open a new one")
    session.add(TicketMessage(ticket_id=t.id, author_id=user.id, body=body, internal=False, created_at=ctx.now()))
    t.status = "open"
    _touch(ctx, t)
    audit(session, "ticket.customer_reply", "ticket", t.id, actor=user.id, ip=ip)
    session.flush()
    return customer_detail(session, user, t.id)


# ---------------------------------------------------------------- staff side


def _can_handle(session: Session, user_id: uuid.UUID) -> bool:
    roles = set(session.execute(select(StaffRole.role).where(StaffRole.user_id == user_id)).scalars())
    return bool(roles & rbac.need("tickets.manage"))


def _person(u: User | None) -> dict[str, Any] | None:
    if u is None:
        return None
    if u.status not in OPEN_ACCOUNT:
        return {"user_id": str(u.id), "email": None, "name": None, "status": u.status}
    return {"user_id": str(u.id), "email": u.email, "name": u.name, "status": u.status}


def list_tickets(session: Session, *, actor: User, q: str | None, status: str | None, priority: str | None,
                 category: str | None, assignee: str | None, limit: int | None, offset: int | None) -> dict[str, Any]:
    limit, offset = _page(limit, offset)
    creator = aliased(User)
    stmt = (select(SupportTicket, Organization.name, creator)
            .join(Organization, Organization.id == SupportTicket.organization_id)
            .join(creator, creator.id == SupportTicket.created_by))
    if status == "active":
        stmt = stmt.where(SupportTicket.status.in_(("open", "pending_customer")))
    elif status:
        stmt = stmt.where(SupportTicket.status == status)
    if priority:
        stmt = stmt.where(SupportTicket.priority == priority)
    if category:
        stmt = stmt.where(SupportTicket.category == category)
    if assignee == "me":
        stmt = stmt.where(SupportTicket.assignee_id == actor.id)
    elif assignee == "none":
        stmt = stmt.where(SupportTicket.assignee_id.is_(None))
    if q:
        like = _like(q.strip())
        conds = [SupportTicket.subject.ilike(like, escape="\\"), Organization.name.ilike(like, escape="\\"),
                 (creator.email.ilike(like, escape="\\")) & creator.status.in_(OPEN_ACCOUNT)]
        digits = q.strip().upper().removeprefix("T-").lstrip("0")
        if digits.isdigit():
            conds.append(SupportTicket.id == int(digits))
        stmt = stmt.where(or_(*conds))
    total = session.execute(select(func.count()).select_from(stmt.subquery())).scalar_one()
    rows = session.execute(stmt.order_by(SupportTicket.updated_at.desc(), SupportTicket.id.desc())
                           .limit(limit).offset(offset)).all()
    assignees = {u.id: u for u in session.execute(select(User).where(
        User.id.in_({t.assignee_id for t, _, _ in rows if t.assignee_id}))).scalars()}
    items = [{**_summary(t), "organization_id": str(t.organization_id), "organization": org,
              "customer": _person(c), "assignee": (assignees[t.assignee_id].name if t.assignee_id else None)}
             for t, org, c in rows]
    return {"total": total, "limit": limit, "offset": offset, "items": items}


def detail(session: Session, ticket_id: int) -> dict[str, Any]:
    t = session.get(SupportTicket, ticket_id)
    if t is None:
        raise ProblemError(errors.NOT_FOUND, "ticket not found")
    org = session.get(Organization, t.organization_id)
    msgs = list(session.execute(select(TicketMessage).where(TicketMessage.ticket_id == t.id)
                                .order_by(TicketMessage.id)).scalars())
    people = {u.id: u for u in session.execute(select(User).where(
        User.id.in_({m.author_id for m in msgs} | {t.created_by} | ({t.assignee_id} if t.assignee_id else set())))).scalars()}
    staff_ids = set(session.execute(select(StaffRole.user_id).where(StaffRole.user_id.in_(people.keys()))).scalars())
    customer = people.get(t.created_by)
    handlers = session.execute(select(User).where(exists().where(
        StaffRole.user_id == User.id, StaffRole.role.in_(rbac.need("tickets.manage")))).order_by(User.name)).scalars()

    def author(uid: uuid.UUID) -> str:
        u = people.get(uid)
        if uid in staff_ids:
            return f"{u.name} ({SUPPORT_NAME})" if u else SUPPORT_NAME
        return (u.name or u.email) if u and u.status in OPEN_ACCOUNT else "ลูกค้า (บัญชีปิดแล้ว)"

    return {**_summary(t), "organization_id": str(t.organization_id), "organization": org.name if org else None,
            "customer": _person(customer),
            "assignee_id": str(t.assignee_id) if t.assignee_id else None,
            "handlers": [{"user_id": str(u.id), "name": u.name} for u in handlers],
            "messages": [{"message_id": m.id, "from": "support" if m.author_id in staff_ids else "customer",
                          "author": author(m.author_id), "internal": m.internal, "body": m.body,
                          "created_at": iso(m.created_at)} for m in msgs]}


def _locked(session: Session, ticket_id: int, row_version: int | None) -> SupportTicket:
    t = session.execute(select(SupportTicket).where(SupportTicket.id == ticket_id).with_for_update()).scalar_one_or_none()
    if t is None:
        raise ProblemError(errors.NOT_FOUND, "ticket not found")
    if row_version is not None and t.row_version != row_version:
        raise ProblemError(errors.CONFLICT, "ticket was changed by someone else; reload")
    return t


def staff_reply(ctx: AppContext, session: Session, *, actor: User, ticket_id: int, body: str, internal: bool,
                ip: str | None) -> dict[str, Any]:
    t = _locked(session, ticket_id, None)
    if t.status == "closed":
        raise ProblemError(errors.CONFLICT, "this ticket is closed")
    session.add(TicketMessage(ticket_id=t.id, author_id=actor.id, body=body, internal=internal, created_at=ctx.now()))
    if not internal:
        t.status = "pending_customer"
        if t.assignee_id is None:
            t.assignee_id = actor.id  # whoever answers first owns it unless reassigned
    _touch(ctx, t)
    audit(session, "ticket.reply", "ticket", t.id, actor=actor.id, ip=ip, internal=internal)
    session.flush()
    if not internal:
        _notify_customer(ctx, session, t)
    return detail(session, t.id)


def _notify_customer(ctx: AppContext, session: Session, t: SupportTicket) -> None:
    """Best effort: the answer is saved even if mail is down. The mail carries no message text, only a link."""
    customer = session.get(User, t.created_by)
    if customer is None or customer.status != "active":
        return
    link = f"{ctx.settings.public_base_url.rstrip('/')}{TICKET_PAGE}?ticket={t.id}"
    try:
        ctx.mailer.send(session, customer.email, f"[{_number(t)}] มีคำตอบใหม่จาก {SUPPORT_NAME} / New reply",
                        f"มีคำตอบใหม่สำหรับเรื่อง {_number(t)} / There is a new reply to {_number(t)}.\n"
                        f"อ่านและตอบกลับได้ที่ / Read and reply at:\n{link}\n")
    except ProblemError:
        log.warning("ticket reply mail not sent", extra={"event": "ticket.mail_failed", "ticket": t.id})


def update(ctx: AppContext, session: Session, *, actor: User, ticket_id: int, row_version: int,
           changes: dict[str, Any], ip: str | None) -> dict[str, Any]:
    t = _locked(session, ticket_id, row_version)
    if "assignee_id" in changes and changes["assignee_id"] is not None and not _can_handle(session, changes["assignee_id"]):
        raise ProblemError(errors.VALIDATION, "assignee must be BIOTENSOR staff who can handle tickets")
    changed = {k: v for k, v in changes.items() if getattr(t, k) != v}
    if not changed:
        return detail(session, t.id)
    if t.status == "closed" and changed.get("status", "closed") == "closed":
        raise ProblemError(errors.CONFLICT, "re-open a closed ticket before changing it")
    before = {k: str(getattr(t, k)) if getattr(t, k) is not None else None for k in changed}
    for k, v in changed.items():
        setattr(t, k, v)
    _touch(ctx, t)
    audit(session, "ticket.update", "ticket", t.id, actor=actor.id, ip=ip, before=before,
          after={k: str(v) if v is not None else None for k, v in changed.items()})
    session.flush()
    return detail(session, t.id)
