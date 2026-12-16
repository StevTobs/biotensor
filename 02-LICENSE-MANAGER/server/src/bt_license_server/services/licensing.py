"""Licences, activations, devices and signed leases (BT-03.01.04–13, 23–32)."""
from __future__ import annotations

import hashlib
import uuid
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from .. import errors, policy, rbac
from ..catalog import CatalogError
from ..context import AppContext, iso, trunc
from ..errors import ProblemError
from ..guards import audit, consume_nonce
from ..models import Activation, Device, Lease, License, Organization, SigningKey, User
from ..signing import canonical_json, verify
from .accounts import user_org_ids

# ---------------------------------------------------------------- status


def effective_status(lic: License, now: datetime) -> str:
    """active | not_started | expired | suspended | revoked | pending (computed; expiry needs no cron job)."""
    if lic.status in ("suspended", "revoked", "pending"):
        return lic.status
    if lic.expires_at is not None and lic.expires_at <= now:
        return "expired"
    if lic.term == "trial" and lic.starts_at is None:
        return "not_started"
    return "active"


def seats_used(session: Session, license_id: uuid.UUID) -> int:
    return session.execute(select(func.count()).select_from(Activation)
                           .where(Activation.license_id == license_id, Activation.status == "active")).scalar_one()


def license_view(session: Session, lic: License, now: datetime) -> dict[str, Any]:
    return {
        "license_id": str(lic.id), "organization_id": str(lic.organization_id), "product": lic.product,
        "edition": lic.edition, "term": lic.term, "status": effective_status(lic, now), "seats": lic.seats,
        "seats_used": seats_used(session, lic.id), "starts_at": iso(lic.starts_at), "expires_at": iso(lic.expires_at),
        "custom_entitlements": lic.custom_entitlements or {}, "order_reference": lic.order_reference,
        "trial_days": lic.trial_days if lic.term == "trial" else None,
        "updated_at": revision(lic),  # full precision: send back as expected_updated_at (BT-06.01.05)
    }


def revision_of(dt: datetime) -> str:
    return dt.astimezone(UTC).isoformat(timespec="microseconds").replace("+00:00", "Z")


def revision(lic: License) -> str:
    return revision_of(lic.updated_at)


# ---------------------------------------------------------------- issuing


def _check_edition(ctx: AppContext, product: str, edition: str, term: str) -> None:
    if ctx.catalog.edition_product(edition) != product:
        raise ProblemError(errors.VALIDATION, f"edition {edition} does not belong to {product}")
    if term not in ctx.catalog.allowed_terms(product, edition):
        raise ProblemError(errors.TERM_NOT_ALLOWED, f"{edition} allows: {', '.join(ctx.catalog.allowed_terms(product, edition))}")


def _check_custom(ctx: AppContext, edition: str, custom: dict[str, Any] | None) -> dict[str, Any]:
    try:
        ctx.catalog.entitlements_for(edition, custom or {})
    except CatalogError as exc:
        raise ProblemError(errors.ENTITLEMENT_INVALID, str(exc)) from exc
    return dict(custom or {})


def issue_license(ctx: AppContext, session: Session, *, actor: User, organization_id: uuid.UUID, product: str,
                  edition: str, term: str, seats: int, starts_at: datetime | None, order_reference: str | None,
                  custom_entitlements: dict[str, Any] | None, ip: str | None,
                  expires_at: datetime | None = None) -> License:
    if term == "trial":
        raise ProblemError(errors.TERM_NOT_ALLOWED, "Trials are started by the customer")
    _check_edition(ctx, product, edition, term)
    if session.get(Organization, organization_id) is None:
        raise ProblemError(errors.NOT_FOUND, "organization not found")
    start = trunc(starts_at or ctx.now())
    if term == "fixed":
        if expires_at is None:
            raise ProblemError(errors.VALIDATION, "expires_at is required for a fixed-term licence")
        end: datetime | None = trunc(expires_at)
        _check_fixed_end(ctx, start, end)
    elif expires_at is not None:
        raise ProblemError(errors.VALIDATION, "expires_at is set by the term; send it only for a fixed-term licence")
    else:
        end = start + policy.ANNUAL_TERM if term == "annual" else None
    lic = License(organization_id=organization_id, product=product, edition=edition, term=term, seats=seats,
                  status="active", starts_at=start, expires_at=end,
                  custom_entitlements=_check_custom(ctx, edition, custom_entitlements),
                  catalog_version=ctx.catalog.version, order_reference=order_reference, created_by=actor.id)
    session.add(lic)
    session.flush()
    audit(session, "license.issue", "license", lic.id, actor=actor.id, ip=ip, product=product, edition=edition,
          term=term, seats=seats, order_reference=order_reference, expires_at=iso(end))
    return lic


def _check_fixed_end(ctx: AppContext, start: datetime, end: datetime) -> None:
    """Fixed term (Education): the end date is chosen by staff, after today and within FIXED_TERM_MAX of the start."""
    if end <= start or end <= ctx.now():
        raise ProblemError(errors.VALIDATION, "expires_at must be after the start date and in the future")
    if end - start > policy.FIXED_TERM_MAX:
        raise ProblemError(errors.VALIDATION,
                           f"A fixed-term licence cannot be longer than {policy.FIXED_TERM_MAX.days} days")


def start_trial(ctx: AppContext, session: Session, user: User, ip: str | None) -> License:
    if user.email_verified_at is None:
        raise ProblemError(errors.EMAIL_NOT_VERIFIED)
    orgs = user_org_ids(session, user.id, ("org_owner", "org_admin"))
    if not orgs:
        raise ProblemError(errors.FORBIDDEN, "Only an organization owner or admin can start a trial")
    any_trial = session.execute(select(License.id).where(License.organization_id.in_(user_org_ids(session, user.id)),
                                                         License.term == "trial")).first()
    if any_trial:
        raise ProblemError(errors.TRIAL_NOT_ALLOWED)
    lic = License(organization_id=orgs[0], product="vision-forge", edition="lite", term="trial", seats=1,
                  status="active", catalog_version=ctx.catalog.version, custom_entitlements={})
    if not policy.TRIAL_STARTS_ON_FIRST_ACTIVATION:
        lic.starts_at = trunc(ctx.now())
        lic.expires_at = lic.starts_at + timedelta(days=lic.trial_days or ctx.catalog.trial_days())
    session.add(lic)
    try:
        session.flush()
    except IntegrityError as exc:  # concurrent trial request for the same organization
        raise ProblemError(errors.TRIAL_NOT_ALLOWED) from exc
    audit(session, "license.trial_start", "license", lic.id, actor=user.id, ip=ip)
    return lic


# ---------------------------------------------------------------- leases


def active_signing_key(ctx: AppContext, session: Session):
    row = session.execute(select(SigningKey).where(SigningKey.purpose == "lease",
                                                   SigningKey.status == "active")).scalar_one_or_none()
    if row is None:
        raise ProblemError(errors.SIGNING_KEY_MISSING)
    try:
        return ctx.keyring.load(row.key_id)
    except FileNotFoundError as exc:
        raise ProblemError(errors.SIGNING_KEY_MISSING) from exc


def issue_lease(ctx: AppContext, session: Session, act: Activation, lic: License, device: Device,
                device_time: datetime | None = None, clock_suspect: bool = False,
                now: datetime | None = None) -> dict[str, Any]:
    key = active_signing_key(ctx, session)
    now = trunc(now or ctx.now())
    refresh_after = now + policy.LEASE_REFRESH
    expires_at = refresh_after + policy.OFFLINE_GRACE
    if lic.expires_at is not None:
        refresh_after = min(refresh_after, lic.expires_at)
        expires_at = min(expires_at, lic.expires_at)
    if refresh_after <= now:
        raise ProblemError(errors.LICENSE_EXPIRED)
    org = session.get(Organization, lic.organization_id)
    lease_id = uuid.uuid4()
    doc: dict[str, Any] = {
        "schema_version": 1,
        "lease_id": str(lease_id),
        "license_id": str(lic.id),
        "activation_id": str(act.id),
        "organization": org.name if org else "",
        "product": lic.product,
        "edition": lic.edition,
        "catalog_version": ctx.catalog.version,
        "entitlements": ctx.catalog.entitlements_for(lic.edition, lic.custom_entitlements),
        "device": {"fingerprint": device.fingerprint, "public_key": device.public_key,
                   **({"label": device.label} if device.label else {})},
        "issued_at": iso(now),
        "server_time": iso(now),
        "refresh_after": iso(refresh_after),
        "expires_at": iso(expires_at),
        "license_expires_at": iso(lic.expires_at),
        "key_id": key.key_id,
    }
    doc["signature"] = key.sign(canonical_json(doc))
    session.add(Lease(id=lease_id, activation_id=act.id, key_id=key.key_id, issued_at=now, refresh_after=refresh_after,
                      expires_at=expires_at, device_time=device_time, clock_suspect=clock_suspect))
    return doc


# ---------------------------------------------------------------- devices


@dataclass
class DeviceInfo:
    fingerprint: str
    public_key: str
    label: str | None = None
    components: dict[str, str] | None = None


def _components_match(old: dict[str, str], new: dict[str, str]) -> int:
    return sum(1 for k, v in new.items() if old.get(k) == v)


def _reconcile_device(ctx: AppContext, session: Session, device: Device, info: DeviceInfo, actor: uuid.UUID | None) -> None:
    """BT-03.01.24: a device keeps its identity (its key pair) when some hardware changes.

    The fingerprint may change if at least HARDWARE_MATCH_MIN component hashes still match;
    otherwise the request is refused and the user must transfer the licence.
    """
    if device.fingerprint == info.fingerprint:
        device.last_seen_at = ctx.now()
        return
    matches = _components_match(device.components or {}, info.components or {})
    if matches < policy.HARDWARE_MATCH_MIN:
        raise ProblemError(errors.DEVICE_MISMATCH, "Hardware changed too much: deactivate and activate again")
    audit(session, "device.hardware_changed", "device", device.id, actor=actor, matching_components=matches)
    device.fingerprint, device.components, device.last_seen_at = info.fingerprint, info.components or {}, ctx.now()


def _get_or_create_device(ctx: AppContext, session: Session, info: DeviceInfo, actor: uuid.UUID | None) -> Device:
    device = session.execute(select(Device).where(Device.public_key == info.public_key)).scalar_one_or_none()
    if device is None:
        device = Device(fingerprint=info.fingerprint, public_key=info.public_key, label=info.label,
                        components=info.components or {})
        session.add(device)
        session.flush()
        audit(session, "device.register", "device", device.id, actor=actor)
    else:
        _reconcile_device(ctx, session, device, info, actor)
    return device


# ---------------------------------------------------------------- activation


def _lock_license(session: Session, license_id: uuid.UUID) -> License | None:
    # PostgreSQL: row lock serialises activations of one licence. SQLite: BEGIN IMMEDIATE already serialises writers.
    return session.execute(select(License).where(License.id == license_id).with_for_update()).scalar_one_or_none()


def _check_usable(lic: License, now: datetime) -> None:
    st = effective_status(lic, now)
    if st in ("suspended", "revoked", "pending"):
        raise ProblemError(errors.LICENSE_NOT_ACTIVE)
    if st == "expired":
        raise ProblemError(errors.LICENSE_EXPIRED)


def activate(ctx: AppContext, session: Session, *, user: User, license_id: uuid.UUID, info: DeviceInfo,
             app_product: str, app_version: str | None, os_name: str | None, ip: str | None) -> tuple[int, dict[str, Any]]:
    lic = _lock_license(session, license_id)
    if lic is None or lic.organization_id not in user_org_ids(session, user.id):
        raise ProblemError(errors.NOT_FOUND, "licence not found")  # same answer for "not yours" (no IDOR oracle)
    if lic.product != app_product:
        raise ProblemError(errors.EDITION_NOT_ALLOWED)
    now = ctx.now()
    _check_usable(lic, now)
    if lic.term == "trial":
        used_elsewhere = session.execute(
            select(Activation.id).join(License, License.id == Activation.license_id)
            .join(Device, Device.id == Activation.device_id)
            .where(License.term == "trial", License.id != lic.id,
                   (Device.fingerprint == info.fingerprint) | (Device.public_key == info.public_key))).first()
        if used_elsewhere:
            raise ProblemError(errors.TRIAL_NOT_ALLOWED, "A trial was already used on this computer")
    device = _get_or_create_device(ctx, session, info, user.id)
    existing = session.execute(select(Activation).where(Activation.license_id == lic.id, Activation.device_id == device.id,
                                                        Activation.status == "active")).scalar_one_or_none()
    if existing is not None:  # same device again: safe retry, return a fresh lease
        existing.last_refresh_at = now
        return 200, issue_lease(ctx, session, existing, lic, device)
    used = set(session.execute(select(Activation.seat_no).where(Activation.license_id == lic.id,
                                                                Activation.status == "active")).scalars())
    free = next((n for n in range(1, lic.seats + 1) if n not in used), None)
    if free is None:
        raise ProblemError(errors.SEAT_LIMIT)
    if lic.term == "trial" and lic.starts_at is None:  # D-02: trial clock starts at first activation
        lic.starts_at = trunc(now)
        lic.expires_at = lic.starts_at + timedelta(days=lic.trial_days or ctx.catalog.trial_days())
    act = Activation(license_id=lic.id, seat_no=free, device_id=device.id, user_id=user.id, app_product=app_product,
                     app_version=app_version, os=os_name, last_refresh_at=now)
    session.add(act)
    try:
        session.flush()
    except IntegrityError as exc:  # unique index is the last line of defence against a race
        raise ProblemError(errors.SEAT_LIMIT) from exc
    audit(session, "activation.create", "activation", act.id, actor=user.id, ip=ip, license_id=str(lic.id),
          seat_no=free, device_id=str(device.id), app_version=app_version)
    return 201, issue_lease(ctx, session, act, lic, device, now=now)  # same instant as starts_at


# ---------------------------------------------------------------- signed device requests


def device_message(method: str, path: str, timestamp: str, nonce: str, body: bytes) -> bytes:
    return "\n".join(["BT-DEVICE-V1", method.upper(), path, timestamp, nonce, hashlib.sha256(body).hexdigest()]).encode()


def verify_device_request(ctx: AppContext, device: Device, method: str, path: str, headers: dict[str, str], body: bytes) -> str:
    """Check an Ed25519 device signature; returns the nonce for the caller to consume in its transaction."""
    sig, ts, nonce = headers.get("x-bt-device-signature"), headers.get("x-bt-timestamp"), headers.get("x-bt-nonce")
    if not sig or not ts or not nonce or not ts.isdigit():
        raise ProblemError(errors.DEVICE_SIGNATURE_INVALID)
    if abs(ctx.now().timestamp() - int(ts)) > policy.DEVICE_REQUEST_MAX_SKEW.total_seconds():
        raise ProblemError(errors.REPLAY_DETECTED, "Request timestamp is outside the allowed window (check the computer clock)")
    if not verify(device.public_key, sig, device_message(method, path, ts, nonce, body)):
        raise ProblemError(errors.DEVICE_SIGNATURE_INVALID)
    return nonce


def _load_activation(session: Session, activation_id: uuid.UUID) -> tuple[Activation, License, Device]:
    act = session.get(Activation, activation_id)
    if act is None:
        raise ProblemError(errors.NOT_FOUND, "activation not found")
    lic = _lock_license(session, act.license_id)
    return act, lic, session.get(Device, act.device_id)


def refresh(ctx: AppContext, session: Session, *, activation_id: uuid.UUID, method: str, path: str,
            headers: dict[str, str], body: bytes, payload: dict[str, Any], ip: str | None) -> dict[str, Any]:
    act, lic, device = _load_activation(session, activation_id)
    nonce = verify_device_request(ctx, device, method, path, headers, body)
    consume_nonce(ctx, session, nonce)
    _check_usable(lic, ctx.now())  # first, so a revoked licence is reported as revoked, not as "seat ended"
    if act.status != "active":
        raise ProblemError(errors.ACTIVATION_ENDED)
    if payload.get("fingerprint"):
        _reconcile_device(ctx, session, device, DeviceInfo(payload["fingerprint"], device.public_key,
                                                           components=payload.get("components")), act.user_id)
    device_time = payload.get("device_time")
    suspect = device_time is not None and device_time < ctx.now() - policy.CLOCK_TOLERANCE
    if suspect:
        audit(session, "lease.clock_suspect", "activation", act.id, ip=ip, device_time=iso(device_time))
    act.last_refresh_at, act.app_version = ctx.now(), payload.get("app_version") or act.app_version
    return issue_lease(ctx, session, act, lic, device, device_time=device_time, clock_suspect=suspect)


def _transfers_last_year(ctx: AppContext, session: Session, license_id: uuid.UUID) -> int:
    return session.execute(select(func.count()).select_from(Activation).where(
        Activation.license_id == license_id, Activation.end_reason == "deactivated",
        Activation.ended_at > ctx.now() - timedelta(days=365))).scalar_one()


def _end(ctx: AppContext, act: Activation, reason: str, by: uuid.UUID | None) -> None:
    act.status, act.ended_at, act.end_reason, act.ended_by = "ended", ctx.now(), reason, by


def deactivate_signed(ctx: AppContext, session: Session, *, activation_id: uuid.UUID, method: str, path: str,
                      headers: dict[str, str], body: bytes, ip: str | None) -> None:
    """Device transfer step 1 (BT-03.01.10): the device frees its own seat."""
    act, lic, device = _load_activation(session, activation_id)
    nonce = verify_device_request(ctx, device, method, path, headers, body)
    consume_nonce(ctx, session, nonce)
    _self_service_end(ctx, session, act, lic, act.user_id, ip)


def deactivate_by_user(ctx: AppContext, session: Session, *, user: User, activation_id: uuid.UUID, ip: str | None) -> None:
    """Customer portal: the user who activated, or an owner / admin of the organization."""
    act = session.get(Activation, activation_id)
    lic = _lock_license(session, act.license_id) if act else None
    if act is None or lic is None:
        raise ProblemError(errors.NOT_FOUND, "activation not found")
    is_admin = lic.organization_id in user_org_ids(session, user.id, ("org_owner", "org_admin"))
    if act.user_id != user.id and not is_admin:
        raise ProblemError(errors.NOT_FOUND, "activation not found")
    _self_service_end(ctx, session, act, lic, user.id, ip)


def _self_service_end(ctx: AppContext, session: Session, act: Activation, lic: License, by: uuid.UUID | None,
                      ip: str | None) -> None:
    if act.status != "active":
        return  # idempotent
    if _transfers_last_year(ctx, session, lic.id) >= policy.TRANSFERS_PER_YEAR:
        raise ProblemError(errors.TRANSFER_LIMIT, "Ask BIOTENSOR support to reset the device")
    _end(ctx, act, "deactivated", by)
    audit(session, "activation.deactivate", "activation", act.id, actor=by, ip=ip, license_id=str(lic.id))


# ---------------------------------------------------------------- admin operations


def admin_reset(ctx: AppContext, session: Session, *, actor: User, activation_id: uuid.UUID, ip: str | None) -> None:
    act = session.get(Activation, activation_id)
    if act is None:
        raise ProblemError(errors.NOT_FOUND, "activation not found")
    if act.status == "active":
        _end(ctx, act, "reset", actor.id)
        audit(session, "activation.reset", "activation", act.id, actor=actor.id, ip=ip, license_id=str(act.license_id))


def _check_soft_max(length: timedelta, changes: dict[str, Any]) -> None:
    """Owner 2026-12-14: trials should not exceed 30 days. Allowed, but only with a reason (kept in the audit log)."""
    if length > timedelta(days=policy.TRIAL_SOFT_MAX_DAYS) and not (changes.get("reason") or "").strip():
        raise ProblemError(errors.VALIDATION,
                           f"reason is required for a trial longer than {policy.TRIAL_SOFT_MAX_DAYS} days")


def _set_trial_length(lic: License, changes: dict[str, Any], roles: set[str]) -> None:
    """bt_admin sets a trial's length (owner 2026-12-13: 7 days by default, longer at staff discretion).

    trial_days = whole trial length counted from starts_at. Not started yet (expires_at NULL): stored and used at
    the first activation. Started: expires_at = starts_at + trial_days. expires_at may be sent instead for a started
    trial. Either way the end must be after starts_at and within TRIAL_MAX_DAYS of it.
    """
    rbac.require(roles, "licenses.trial_length", "Only bt_admin can change a trial's length")
    if "trial_days" in changes and "expires_at" in changes:
        raise ProblemError(errors.VALIDATION, "Send trial_days or expires_at, not both")
    if "trial_days" in changes:
        days = changes["trial_days"]
        if days is None:
            raise ProblemError(errors.VALIDATION, "trial_days: a number of days is required")
        _check_soft_max(timedelta(days=days), changes)
        lic.trial_days = days
        if lic.starts_at is not None:
            lic.expires_at = lic.starts_at + timedelta(days=days)
        return
    new_exp = changes["expires_at"]
    if lic.starts_at is None:
        raise ProblemError(errors.CONFLICT, "This trial has not started yet: set trial_days instead")
    if new_exp is None:
        raise ProblemError(errors.VALIDATION, "A trial needs an expiry date")
    new_exp = trunc(new_exp)
    if new_exp <= lic.starts_at:
        raise ProblemError(errors.VALIDATION, "expires_at must be after starts_at")
    if new_exp - lic.starts_at > timedelta(days=policy.TRIAL_MAX_DAYS):
        raise ProblemError(errors.VALIDATION, f"A trial cannot be longer than {policy.TRIAL_MAX_DAYS} days")
    _check_soft_max(new_exp - lic.starts_at, changes)
    lic.expires_at = new_exp
    lic.trial_days = None if (new_exp - lic.starts_at) % timedelta(days=1) else (new_exp - lic.starts_at).days


def admin_update(ctx: AppContext, session: Session, *, actor: User, roles: set[str], license_id: uuid.UUID,
                 changes: dict[str, Any], ip: str | None, expected_updated_at: datetime | None = None) -> License:
    """PATCH /admin/licenses/{id}: renew (expires_at), suspend / revoke / reinstate (status), seats, custom entitlements,
    order reference. With expected_updated_at, a licence changed since the staff member read it answers 409."""
    lic = _lock_license(session, license_id)
    if lic is None:
        raise ProblemError(errors.NOT_FOUND, "licence not found")
    if expected_updated_at is not None and revision(lic) != revision_of(expected_updated_at):
        raise ProblemError(errors.CONFLICT, "This licence was changed by someone else: reload and try again")
    before = {"status": lic.status, "expires_at": iso(lic.expires_at), "seats": lic.seats,
              "custom_entitlements": lic.custom_entitlements, "trial_days": lic.trial_days,
              "order_reference": lic.order_reference}
    reason = changes.get("reason")
    actions: list[str] = []
    status = changes.get("status")
    if status is not None and status != lic.status:
        rbac.require(roles, "licenses.change_status", "Only bt_admin can change licence status")
        if lic.status == "revoked":
            raise ProblemError(errors.CONFLICT, "A revoked licence cannot be changed; issue a new one")
        if status in ("suspended", "revoked") and not reason:
            raise ProblemError(errors.VALIDATION, "reason is required")
        lic.status = status
        actions.append({"active": "reinstate", "suspended": "suspend", "revoked": "revoke"}[status])
        if status == "revoked":
            for act in session.execute(select(Activation).where(Activation.license_id == lic.id,
                                                                Activation.status == "active")).scalars():
                _end(ctx, act, "revoked", actor.id)
    if lic.term == "trial" and ("trial_days" in changes or "expires_at" in changes):
        _set_trial_length(lic, changes, roles)
        actions.append("trial_length")
    elif changes.get("trial_days") is not None:
        raise ProblemError(errors.TERM_NOT_ALLOWED, "trial_days applies to trial licences only")
    elif "expires_at" in changes:
        new_exp = changes["expires_at"]
        if lic.term == "lifetime" and new_exp is not None:
            raise ProblemError(errors.TERM_NOT_ALLOWED, "Lifetime licences have no expiry date")
        if lic.term == "annual" and new_exp is None:
            raise ProblemError(errors.VALIDATION, "Annual licences need an expiry date")
        if lic.term == "fixed" and new_exp is None:
            raise ProblemError(errors.VALIDATION, "Fixed-term licences need an expiry date")
        if lic.term == "fixed" and new_exp is not None and lic.starts_at is not None \
                and trunc(new_exp) - lic.starts_at > policy.FIXED_TERM_MAX:
            raise ProblemError(errors.VALIDATION,
                               f"A fixed-term licence cannot be longer than {policy.FIXED_TERM_MAX.days} days")
        if new_exp is not None and lic.starts_at is not None and new_exp <= lic.starts_at:
            raise ProblemError(errors.VALIDATION, "expires_at must be after starts_at")
        lic.expires_at = trunc(new_exp) if new_exp is not None else None
        actions.append("renew" if new_exp is not None and (before["expires_at"] or "") < iso(new_exp) else "set_expiry")
    if changes.get("seats") is not None:
        if lic.term == "trial":
            raise ProblemError(errors.CONFLICT, "Trial seats are fixed")
        if changes["seats"] < seats_used(session, lic.id):
            raise ProblemError(errors.CONFLICT, "Reset devices before reducing seats below the number in use")
        lic.seats = changes["seats"]
        actions.append("seats")
    if changes.get("custom_entitlements") is not None:
        rbac.require(roles, "licenses.entitlements", "Only bt_admin can change entitlements")
        lic.custom_entitlements = _check_custom(ctx, lic.edition, changes["custom_entitlements"])
        actions.append("entitlements")
    if "order_reference" in changes:
        ref = (changes["order_reference"] or "").strip() or None
        if ref != lic.order_reference:
            lic.order_reference = ref
            actions.append("order_reference")
    if not actions:
        return lic
    if reason:
        lic.status_reason = reason
    lic.updated_at = ctx.now()
    session.flush()
    audit(session, "license.update", "license", lic.id, actor=actor.id, ip=ip, actions=actions, before=before,
          after={"status": lic.status, "expires_at": iso(lic.expires_at), "seats": lic.seats,
                 "custom_entitlements": lic.custom_entitlements, "trial_days": lic.trial_days,
                 "order_reference": lic.order_reference}, reason=reason)
    return lic
