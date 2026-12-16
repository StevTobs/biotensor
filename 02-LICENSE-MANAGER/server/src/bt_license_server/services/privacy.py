"""Account closure, data retention and data-subject export (Privacy Policy 6-7, Terms 8; BT-02.01.16-18).

Staff tools only (CLI). Nothing here is reachable from the public API.

- close_account: Terms 8. Ends sign-in, sessions, trials and open activations at once; personal data is removed
  later by `run_retention` (CLOSED_ACCOUNT_RETENTION), so a mistaken closure can still be investigated.
- run_retention: Privacy 6. Anonymises accounts closed long enough, deletes security-log rows older than
  SECURITY_LOG_RETENTION and stale session / link rows. Never touches signing keys or paid licences
  (accounting / contract records). `dry_run=True` counts and rolls back.
- export_user: Privacy 7. Everything stored about one person, without password hashes, token hashes or secrets.
"""
from __future__ import annotations

import uuid
from dataclasses import dataclass, field
from datetime import datetime
from typing import Any

from sqlalchemy import delete, func, or_, select, text, update
from sqlalchemy.orm import Session

from .. import policy
from ..context import AppContext, iso
from ..guards import audit
from ..models import (
    Activation,
    AuditLog,
    AuthSession,
    Device,
    Download,
    DownloadToken,
    EmailOutbox,
    Lease,
    License,
    Membership,
    OneTimeToken,
    Organization,
    StaffRole,
    User,
)
from .accounts import normalize_email

PAID_TERMS = ("annual", "lifetime", "fixed")  # issued by staff under an agreement (fixed = Education); trials are 'trial'
ANON_DOMAIN = "deleted.invalid"
UNUSABLE_HASH = "!"  # not an Argon2 hash: verify_password always fails, so the account can never sign in


class PrivacyError(Exception):
    """Refused: nothing was changed. `blockers` explains what staff must handle by hand."""

    def __init__(self, message: str, blockers: list[dict[str, Any]] | None = None):
        super().__init__(message)
        self.blockers = blockers or []


def _is_paid(lic: License) -> bool:
    return lic.term in PAID_TERMS or bool(lic.order_reference)


def _find_user(session: Session, email: str) -> User:
    user = session.execute(select(User).where(User.email == normalize_email(email))).scalar_one_or_none()
    if user is None:
        raise PrivacyError("no account with this email")
    return user


def _owned_orgs(session: Session, user_id: uuid.UUID) -> list[uuid.UUID]:
    return list(session.execute(select(Membership.organization_id).where(
        Membership.user_id == user_id, Membership.role == "org_owner")).scalars())


def closure_blockers(session: Session, user: User) -> list[dict[str, Any]]:
    """Organizations this user owns that must not be closed silently (other members or a paid licence)."""
    out = []
    for org_id in _owned_orgs(session, user.id):
        others = session.execute(select(func.count()).select_from(Membership).where(
            Membership.organization_id == org_id, Membership.user_id != user.id)).scalar_one()
        paid = [str(lic.id) for lic in session.execute(select(License).where(License.organization_id == org_id)).scalars()
                if _is_paid(lic)]
        if others or paid:
            out.append({"organization_id": str(org_id), "other_members": others, "paid_licenses": paid})
    return out


# ------------------------------------------------------------------ close (Terms 8)


def close_account(ctx: AppContext, session: Session, email: str, *, reason: str, staff: str | None = None,
                  dry_run: bool = False) -> dict[str, Any]:
    user = _find_user(session, email)
    if session.execute(select(StaffRole).where(StaffRole.user_id == user.id)).first():
        raise PrivacyError("this is a staff account: remove its staff roles first")
    if user.status in ("closed", "deleted"):  # idempotent: a repeated request changes nothing
        return {"user_id": str(user.id), "status": user.status, "already_closed": True,
                "closed_at": iso(user.closed_at) if user.closed_at else None}
    blockers = closure_blockers(session, user)
    if blockers:
        raise PrivacyError("account owns an organization with other members or a paid licence: handle it by hand "
                           "(transfer ownership or follow the licence agreement) before closing", blockers)
    now = ctx.now()
    owned = _owned_orgs(session, user.id)
    result: dict[str, Any] = {"user_id": str(user.id), "status": "closed", "already_closed": False, "dry_run": dry_run}
    result["sessions_revoked"] = session.execute(
        update(AuthSession).where(AuthSession.user_id == user.id, AuthSession.revoked_at.is_(None))
        .values(revoked_at=now)).rowcount
    result["links_cancelled"] = session.execute(
        update(OneTimeToken).where(OneTimeToken.user_id == user.id, OneTimeToken.used_at.is_(None))
        .values(used_at=now)).rowcount + session.execute(
        update(DownloadToken).where(DownloadToken.user_id == user.id, DownloadToken.used_at.is_(None))
        .values(used_at=now)).rowcount
    trials = list(session.execute(select(License).where(License.organization_id.in_(owned), License.term == "trial",
                                                        License.status != "revoked")).scalars()) if owned else []
    for lic in trials:
        lic.status = "revoked"
        lic.status_reason = "account closed"
    result["trials_ended"] = len(trials)
    open_acts = or_(Activation.user_id == user.id, Activation.license_id.in_([lic.id for lic in trials]))
    result["activations_ended"] = session.execute(
        update(Activation).where(open_acts, Activation.status == "active")
        .values(status="ended", ended_at=now, end_reason="revoked")).rowcount
    user.status = "closed"
    user.closed_at = now
    user.marketing_opt_in = False
    anonymise_after = now + policy.CLOSED_ACCOUNT_RETENTION
    result["closed_at"] = iso(now)
    result["anonymise_after"] = iso(anonymise_after)
    audit(session, "account.close", "user", user.id, reason=reason[:200], staff=staff, trials_ended=len(trials),
          activations_ended=result["activations_ended"], anonymise_after=iso(anonymise_after))
    if dry_run:
        session.rollback()
    return result


# ------------------------------------------------------------------ retention (Privacy 6)


@dataclass
class RetentionReport:
    dry_run: bool
    accounts_anonymised: int = 0
    organizations_deleted: int = 0
    trial_licenses_deleted: int = 0
    paid_licenses_kept: int = 0
    activations_deleted: int = 0
    leases_deleted: int = 0
    devices_deleted: int = 0
    devices_scrubbed: int = 0
    downloads_deleted: int = 0
    audit_rows_deleted: int = 0
    telemetry_installs_deleted: int = 0
    telemetry_counters_deleted: int = 0
    stale_sessions_deleted: int = 0
    stale_links_deleted: int = 0
    notes: list[str] = field(default_factory=list)

    def as_dict(self) -> dict[str, Any]:
        return dict(self.__dict__)


def _delete_activations(session: Session, act_ids: list[uuid.UUID], report: RetentionReport) -> set[uuid.UUID]:
    if not act_ids:
        return set()
    device_ids = set(session.execute(select(Activation.device_id).where(Activation.id.in_(act_ids))).scalars())
    report.leases_deleted += session.execute(delete(Lease).where(Lease.activation_id.in_(act_ids))).rowcount
    report.activations_deleted += session.execute(delete(Activation).where(Activation.id.in_(act_ids))).rowcount
    return device_ids


def _anonymise(ctx: AppContext, session: Session, user: User, report: RetentionReport) -> None:
    now = ctx.now()
    uid = user.id
    touched_devices: set[uuid.UUID] = set()
    for org_id in _owned_orgs(session, uid):
        if session.execute(select(Membership).where(Membership.organization_id == org_id,
                                                    Membership.user_id != uid)).first():
            report.notes.append(f"organization {org_id} gained members after closure: kept, membership removed")
            continue
        lics = list(session.execute(select(License).where(License.organization_id == org_id)).scalars())
        paid = [lic for lic in lics if _is_paid(lic)]
        if paid:  # contract / accounting record: keep the organization and its paid licences
            report.paid_licenses_kept += len(paid)
        trial_ids = [lic.id for lic in lics if not _is_paid(lic)]
        if trial_ids:
            acts = list(session.execute(select(Activation.id).where(Activation.license_id.in_(trial_ids))).scalars())
            touched_devices |= _delete_activations(session, acts, report)
            report.trial_licenses_deleted += session.execute(delete(License).where(License.id.in_(trial_ids))).rowcount
        if not paid:
            session.execute(delete(Membership).where(Membership.organization_id == org_id))
            session.execute(delete(Organization).where(Organization.id == org_id))
            report.organizations_deleted += 1
    # Activations this person made on licences that are kept: keep the seat history, drop the link to the person.
    touched_devices |= set(session.execute(select(Activation.device_id).where(Activation.user_id == uid)).scalars())
    session.execute(update(Activation).where(Activation.user_id == uid).values(user_id=None))
    for dev_id in touched_devices:
        if session.execute(select(Activation.id).where(Activation.device_id == dev_id)).first():
            dev = session.get(Device, dev_id)
            if dev.label or dev.components:
                dev.label = None
                dev.components = {}
                report.devices_scrubbed += 1
        else:
            session.execute(delete(Device).where(Device.id == dev_id))
            report.devices_deleted += 1
    report.downloads_deleted += session.execute(delete(Download).where(Download.user_id == uid)).rowcount
    session.execute(delete(DownloadToken).where(DownloadToken.user_id == uid))
    session.execute(delete(OneTimeToken).where(OneTimeToken.user_id == uid))
    session.execute(delete(AuthSession).where(AuthSession.user_id == uid))
    session.execute(delete(Membership).where(Membership.user_id == uid))
    session.execute(delete(EmailOutbox).where(EmailOutbox.to_addr == user.email))  # local / test outbox only
    # The row stays (audit_log, licences and activations refer to it) but nothing in it identifies the person.
    user.email = f"deleted-{uid.hex}@{ANON_DOMAIN}"
    user.name = "Deleted user"
    user.phone = None
    user.line_id = None
    user.password_hash = UNUSABLE_HASH
    user.mfa_secret_enc = None
    user.mfa_last_step = None
    user.marketing_opt_in = False
    user.failed_logins = 0
    user.locked_until = None
    user.status = "deleted"
    user.anonymized_at = now
    audit(session, "account.anonymise", "user", uid)
    report.accounts_anonymised += 1


def run_retention(ctx: AppContext, session: Session, *, dry_run: bool = False) -> RetentionReport:
    now = ctx.now()
    report = RetentionReport(dry_run=dry_run)
    due = list(session.execute(select(User).where(
        User.status == "closed", User.anonymized_at.is_(None),
        User.closed_at < now - policy.CLOSED_ACCOUNT_RETENTION)).scalars())
    for user in due:
        _anonymise(ctx, session, user, report)
    stale = now - policy.STALE_ROW_RETENTION
    report.stale_sessions_deleted = session.execute(delete(AuthSession).where(
        or_(AuthSession.expires_at < stale, AuthSession.revoked_at < stale))).rowcount
    report.stale_links_deleted = session.execute(delete(OneTimeToken).where(OneTimeToken.expires_at < stale)).rowcount \
        + session.execute(delete(DownloadToken).where(DownloadToken.expires_at < stale)).rowcount
    cutoff: datetime = now - policy.SECURITY_LOG_RETENTION
    if ctx.db.is_postgres:
        # Lets the row trigger from migration 0004 accept deletes; it still refuses rows younger than 365 days.
        session.execute(text("SET LOCAL bt.audit_retention = 'on'"))
    report.audit_rows_deleted = session.execute(delete(AuditLog).where(AuditLog.at < cutoff)).rowcount
    from .telemetry import purge  # BT-06.01.14: install hashes after 90 days, counters after 2 years
    report.telemetry_installs_deleted, report.telemetry_counters_deleted = purge(ctx, session)
    if dry_run:
        session.rollback()
    return report


# ------------------------------------------------------------------ export (Privacy 7)


def _row(obj: Any, fields: list[str]) -> dict[str, Any]:
    out = {}
    for f in fields:
        v = getattr(obj, f)
        out[f] = iso(v) if isinstance(v, datetime) else (str(v) if isinstance(v, uuid.UUID) else v)
    return out


def export_user(ctx: AppContext, session: Session, email: str) -> dict[str, Any]:
    user = _find_user(session, email)
    uid = user.id
    memberships = list(session.execute(select(Membership).where(Membership.user_id == uid)).scalars())
    org_ids = [m.organization_id for m in memberships]
    orgs = {o.id: o for o in session.execute(select(Organization).where(Organization.id.in_(org_ids))).scalars()} \
        if org_ids else {}
    licenses = list(session.execute(select(License).where(License.organization_id.in_(org_ids))).scalars()) \
        if org_ids else []
    acts = list(session.execute(select(Activation).where(Activation.user_id == uid)).scalars())
    devices = {d.id: d for d in session.execute(select(Device).where(
        Device.id.in_([a.device_id for a in acts]))).scalars()} if acts else {}
    leases = list(session.execute(select(Lease).where(Lease.activation_id.in_([a.id for a in acts]))
                                  .order_by(Lease.issued_at)).scalars()) if acts else []
    audit_rows = list(session.execute(select(AuditLog).where(
        or_(AuditLog.actor_user_id == uid, (AuditLog.target_type == "user") & (AuditLog.target_id == str(uid))))
        .order_by(AuditLog.at)).scalars())
    sessions = list(session.execute(select(AuthSession).where(AuthSession.user_id == uid)).scalars())
    downloads = list(session.execute(select(Download).where(Download.user_id == uid)).scalars())
    return {
        "export_format": "bt-license-user-export/1",
        "generated_at": iso(ctx.now()),
        "note": "Personal data held by the BIOTENSOR License Server for this account (PDPA access request). "
                "Password, tokens and authenticator secrets are never included.",
        "account": _row(user, ["id", "email", "name", "phone", "line_id", "email_verified_at", "accepted_terms_version",
                               "marketing_opt_in", "status", "created_at", "closed_at"])
        | {"mfa_enabled": user.mfa_secret_enc is not None},
        "organizations": [_row(orgs[m.organization_id], ["id", "name", "created_at"]) | {"role": m.role}
                          for m in memberships if m.organization_id in orgs],
        "licenses": [_row(lic, ["id", "organization_id", "product", "edition", "term", "seats", "status", "starts_at",
                                "expires_at", "order_reference", "created_at"]) for lic in licenses],
        "activations": [_row(a, ["id", "license_id", "seat_no", "device_id", "status", "app_product", "app_version",
                                 "os", "activated_at", "last_refresh_at", "ended_at", "end_reason"]) for a in acts],
        "devices": [_row(d, ["id", "fingerprint", "components", "public_key", "label", "first_seen_at", "last_seen_at"])
                    for d in devices.values()],
        "license_checks": [_row(lz, ["activation_id", "issued_at", "expires_at", "device_time", "clock_suspect"])
                           for lz in leases],
        "sign_in_sessions": [_row(s, ["kind", "created_at", "last_used_at", "expires_at", "revoked_at"]) for s in sessions],
        "downloads": [_row(d, ["product", "version", "created_at"]) for d in downloads],
        "security_log": [_row(r, ["at", "action", "actor_ip", "target_type", "target_id", "detail"]) for r in audit_rows],
    }
