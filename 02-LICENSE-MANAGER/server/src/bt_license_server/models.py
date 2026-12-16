"""ORM models. Portable across PostgreSQL and SQLite.

Derived from the reference schema 00-MASTER/architecture/sql/license_server.postgres.sql (BT-01.03.05);
differences are listed in 02-LICENSE-MANAGER/docs/ARCHITECTURE.md.
"""
from __future__ import annotations

import uuid
from datetime import UTC, datetime
from typing import Any

from sqlalchemy import (
    JSON,
    BigInteger,
    Boolean,
    CheckConstraint,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    LargeBinary,
    String,
    Text,
    TypeDecorator,
    Uuid,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from .db import Base

JSONType = JSON().with_variant(JSONB(), "postgresql")
BigIntPK = BigInteger().with_variant(Integer(), "sqlite")


class UTCDateTime(TypeDecorator):
    """Always timezone-aware UTC in Python, whatever the database returns."""

    impl = DateTime(timezone=True)
    cache_ok = True

    def process_bind_param(self, value: datetime | None, dialect):
        if value is None:
            return None
        if value.tzinfo is None:
            raise ValueError("naive datetime not allowed")
        return value.astimezone(UTC)

    def process_result_value(self, value: datetime | None, dialect):
        if value is None:
            return None
        return value.replace(tzinfo=UTC) if value.tzinfo is None else value.astimezone(UTC)


def utcnow() -> datetime:
    return datetime.now(UTC)


def new_id() -> uuid.UUID:
    return uuid.uuid4()


class Organization(Base):
    __tablename__ = "organizations"
    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=new_id)
    name: Mapped[str] = mapped_column(String(200))
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)
    # BT-06.01.01 customer management (migration 0007)
    notes: Mapped[str | None] = mapped_column(Text)  # internal note for BIOTENSOR staff, never shown to the customer
    version: Mapped[int] = mapped_column(Integer, default=1, server_default="1")  # optimistic concurrency
    updated_at: Mapped[datetime | None] = mapped_column(UTCDateTime)  # last edit in the admin console


class User(Base):
    __tablename__ = "users"
    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=new_id)
    email: Mapped[str] = mapped_column(String(254), unique=True)  # stored lower-case
    email_verified_at: Mapped[datetime | None] = mapped_column(UTCDateTime)
    password_hash: Mapped[str] = mapped_column(String(255))
    name: Mapped[str] = mapped_column(String(120))
    phone: Mapped[str | None] = mapped_column(String(16))     # E.164, e.g. +66812345678 (nullable: older accounts)
    line_id: Mapped[str | None] = mapped_column(String(50))
    mfa_secret_enc: Mapped[bytes | None] = mapped_column(LargeBinary)
    mfa_last_step: Mapped[int | None] = mapped_column(BigInteger)  # last accepted TOTP time step (replay guard)
    accepted_terms_version: Mapped[str] = mapped_column(String(40))
    marketing_opt_in: Mapped[bool] = mapped_column(Boolean, default=False)
    status: Mapped[str] = mapped_column(String(20), default="active")
    failed_logins: Mapped[int] = mapped_column(Integer, default=0)
    locked_until: Mapped[datetime | None] = mapped_column(UTCDateTime)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)
    closed_at: Mapped[datetime | None] = mapped_column(UTCDateTime)       # account closed (Terms 8), sign-in refused
    anonymized_at: Mapped[datetime | None] = mapped_column(UTCDateTime)   # personal data removed (Privacy 6)
    __table_args__ = (CheckConstraint("status IN ('active','locked','closed','deleted')", name="ck_users_status"),)


class Membership(Base):
    __tablename__ = "memberships"
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"), primary_key=True)
    organization_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("organizations.id"), primary_key=True)
    role: Mapped[str] = mapped_column(String(20))
    __table_args__ = (CheckConstraint("role IN ('org_owner','org_admin','org_member')", name="ck_memberships_role"),)


class StaffRole(Base):
    __tablename__ = "staff_roles"
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"), primary_key=True)
    role: Mapped[str] = mapped_column(String(20), primary_key=True)
    __table_args__ = (CheckConstraint("role IN ('bt_admin','bt_sales','bt_support')", name="ck_staff_role"),)


class OneTimeToken(Base):
    __tablename__ = "one_time_tokens"
    token_hash: Mapped[bytes] = mapped_column(LargeBinary(32), primary_key=True)
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"))
    purpose: Mapped[str] = mapped_column(String(30))
    expires_at: Mapped[datetime] = mapped_column(UTCDateTime)
    used_at: Mapped[datetime | None] = mapped_column(UTCDateTime)
    __table_args__ = (CheckConstraint("purpose IN ('verify_email','reset_password')", name="ck_ott_purpose"),)


class AuthSession(Base):
    """Opaque bearer / cookie sessions. Only the SHA-256 of a token is stored."""

    __tablename__ = "auth_sessions"
    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=new_id)
    token_hash: Mapped[bytes] = mapped_column(LargeBinary(32), unique=True)
    kind: Mapped[str] = mapped_column(String(10))  # access | refresh | admin | web
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"))
    family_id: Mapped[uuid.UUID] = mapped_column(Uuid, default=new_id)  # refresh-token rotation chain
    csrf_hash: Mapped[bytes | None] = mapped_column(LargeBinary(32))
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)
    last_used_at: Mapped[datetime | None] = mapped_column(UTCDateTime)
    expires_at: Mapped[datetime] = mapped_column(UTCDateTime)
    revoked_at: Mapped[datetime | None] = mapped_column(UTCDateTime)
    __table_args__ = (
        CheckConstraint("kind IN ('access','refresh','admin','web')", name="ck_session_kind"),
        Index("ix_auth_sessions_family", "family_id"),
    )


class License(Base):
    __tablename__ = "licenses"
    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=new_id)
    organization_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("organizations.id"), index=True)
    product: Mapped[str] = mapped_column(String(30))
    edition: Mapped[str] = mapped_column(String(30))
    term: Mapped[str] = mapped_column(String(20))
    seats: Mapped[int] = mapped_column(Integer)
    status: Mapped[str] = mapped_column(String(20), default="active")
    starts_at: Mapped[datetime | None] = mapped_column(UTCDateTime)
    expires_at: Mapped[datetime | None] = mapped_column(UTCDateTime)
    custom_entitlements: Mapped[dict[str, Any]] = mapped_column(JSONType, default=dict)
    trial_days: Mapped[int | None] = mapped_column(Integer)  # trial length set by bt_admin; NULL = catalog default
    catalog_version: Mapped[int] = mapped_column(Integer)
    order_reference: Mapped[str | None] = mapped_column(String(100))
    status_reason: Mapped[str | None] = mapped_column(String(500))
    created_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow, onupdate=utcnow)
    __table_args__ = (
        CheckConstraint("product IN ('vision-forge','vision-runtime')", name="ck_license_product"),
        CheckConstraint("edition IN ('lite','professional','enterprise','education','runtime-pro')", name="ck_license_edition"),
        CheckConstraint("term IN ('trial','annual','lifetime','fixed')", name="ck_license_term"),
        CheckConstraint("seats >= 1", name="ck_license_seats"),
        CheckConstraint("status IN ('pending','active','suspended','revoked')", name="ck_license_status"),
        CheckConstraint("term <> 'trial' OR (edition = 'lite' AND seats = 1)", name="ck_license_trial_lite"),
        CheckConstraint("term <> 'lifetime' OR expires_at IS NULL", name="ck_license_lifetime"),
        CheckConstraint("term <> 'fixed' OR expires_at IS NOT NULL", name="ck_license_fixed"),
        # One Lite trial per organization.
        Index("ux_one_trial_per_org", "organization_id", unique=True,
              postgresql_where=text("term = 'trial'"), sqlite_where=text("term = 'trial'")),
    )


class Device(Base):
    __tablename__ = "devices"
    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=new_id)
    fingerprint: Mapped[str] = mapped_column(String(64), index=True)
    components: Mapped[dict[str, str]] = mapped_column(JSONType, default=dict)
    public_key: Mapped[str] = mapped_column(String(64), unique=True)
    label: Mapped[str | None] = mapped_column(String(100))
    first_seen_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)
    last_seen_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)


class Activation(Base):
    __tablename__ = "activations"
    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=new_id)
    license_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("licenses.id"))
    seat_no: Mapped[int] = mapped_column(Integer)
    device_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("devices.id"), index=True)
    user_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))
    status: Mapped[str] = mapped_column(String(20), default="active")
    app_product: Mapped[str] = mapped_column(String(30))
    app_version: Mapped[str | None] = mapped_column(String(40))
    os: Mapped[str | None] = mapped_column(String(60))
    activated_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)
    last_refresh_at: Mapped[datetime | None] = mapped_column(UTCDateTime)
    ended_at: Mapped[datetime | None] = mapped_column(UTCDateTime)
    end_reason: Mapped[str | None] = mapped_column(String(20))
    ended_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))
    __table_args__ = (
        CheckConstraint("status IN ('active','ended')", name="ck_activation_status"),
        CheckConstraint("seat_no >= 1", name="ck_activation_seat"),
        CheckConstraint("(status = 'active') = (ended_at IS NULL)", name="ck_activation_ended"),
        CheckConstraint("end_reason IS NULL OR end_reason IN ('deactivated','reset','revoked')", name="ck_activation_reason"),
        # 1 Active Device per Seat, and one active seat per device per licence (BT-03.01.32).
        Index("ux_one_active_device_per_seat", "license_id", "seat_no", unique=True,
              postgresql_where=text("status = 'active'"), sqlite_where=text("status = 'active'")),
        Index("ux_one_active_seat_per_device", "license_id", "device_id", unique=True,
              postgresql_where=text("status = 'active'"), sqlite_where=text("status = 'active'")),
    )


class Lease(Base):
    __tablename__ = "leases"
    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=new_id)
    activation_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("activations.id"), index=True)
    key_id: Mapped[str] = mapped_column(String(40))
    issued_at: Mapped[datetime] = mapped_column(UTCDateTime)
    refresh_after: Mapped[datetime] = mapped_column(UTCDateTime)
    expires_at: Mapped[datetime] = mapped_column(UTCDateTime)
    device_time: Mapped[datetime | None] = mapped_column(UTCDateTime)
    clock_suspect: Mapped[bool] = mapped_column(Boolean, default=False)
    __table_args__ = (CheckConstraint("issued_at < refresh_after AND refresh_after <= expires_at", name="ck_lease_order"),)


class SigningKey(Base):
    """Public part of server signing keys. Private keys stay in the key directory / secret store."""

    __tablename__ = "signing_keys"
    key_id: Mapped[str] = mapped_column(String(40), primary_key=True)
    purpose: Mapped[str] = mapped_column(String(20))
    public_key: Mapped[str] = mapped_column(String(64))
    status: Mapped[str] = mapped_column(String(20))
    endorsed_by: Mapped[str | None] = mapped_column(String(40))
    endorsement: Mapped[str | None] = mapped_column(String(100))
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)
    __table_args__ = (
        CheckConstraint("purpose IN ('lease')", name="ck_key_purpose"),
        CheckConstraint("status IN ('active','retiring','revoked')", name="ck_key_status"),
        Index("ux_one_active_key_per_purpose", "purpose", unique=True,
              postgresql_where=text("status = 'active'"), sqlite_where=text("status = 'active'")),
    )


class IdempotencyRecord(Base):
    __tablename__ = "idempotency_keys"
    scope: Mapped[str] = mapped_column(String(80), primary_key=True)
    key: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True)
    request_hash: Mapped[bytes] = mapped_column(LargeBinary(32))
    response_status: Mapped[int] = mapped_column(Integer)
    response_body: Mapped[dict[str, Any]] = mapped_column(JSONType)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow, index=True)


class UsedNonce(Base):
    __tablename__ = "used_nonces"
    nonce: Mapped[str] = mapped_column(String(64), primary_key=True)
    expires_at: Mapped[datetime] = mapped_column(UTCDateTime, index=True)


class RateLimitBucket(Base):
    __tablename__ = "rate_limits"
    bucket: Mapped[str] = mapped_column(String(200), primary_key=True)
    count: Mapped[int] = mapped_column(Integer)
    expires_at: Mapped[datetime] = mapped_column(UTCDateTime, index=True)


class EmailOutbox(Base):
    """Local / test only: emails are stored instead of sent (never used in staging / production)."""

    __tablename__ = "email_outbox"
    id: Mapped[int] = mapped_column(BigIntPK, primary_key=True, autoincrement=True)
    to_addr: Mapped[str] = mapped_column(String(254))
    subject: Mapped[str] = mapped_column(String(200))
    body: Mapped[str] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)


class DownloadToken(Base):
    __tablename__ = "download_tokens"
    token_hash: Mapped[bytes] = mapped_column(LargeBinary(32), primary_key=True)
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"))
    product: Mapped[str] = mapped_column(String(30))
    version: Mapped[str] = mapped_column(String(40))
    # installer picked on the site (BT-03.01.51); NULL on links made before Mac was offered = the default file
    platform: Mapped[str | None] = mapped_column(String(32))
    expires_at: Mapped[datetime] = mapped_column(UTCDateTime)
    used_at: Mapped[datetime | None] = mapped_column(UTCDateTime)


class Download(Base):
    __tablename__ = "downloads"
    id: Mapped[int] = mapped_column(BigIntPK, primary_key=True, autoincrement=True)
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"))
    product: Mapped[str] = mapped_column(String(30))
    version: Mapped[str] = mapped_column(String(40))
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)


class AuditLog(Base):
    """Append-only. In PostgreSQL the application role is granted INSERT and SELECT only (deployment/)."""

    __tablename__ = "audit_log"
    id: Mapped[int] = mapped_column(BigIntPK, primary_key=True, autoincrement=True)
    at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)
    actor_user_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))
    actor_ip: Mapped[str | None] = mapped_column(String(45))
    action: Mapped[str] = mapped_column(String(60))
    target_type: Mapped[str] = mapped_column(String(30))
    target_id: Mapped[str] = mapped_column(String(64))
    detail: Mapped[dict[str, Any]] = mapped_column(JSONType, default=dict)
    request_id: Mapped[str | None] = mapped_column(String(40))
    __table_args__ = (Index("ix_audit_target", "target_type", "target_id", "at"),)


class Release(Base):
    """Application versions managed in the admin console (BT-06.01.07) and served as signed update
    manifests (BT-06.01.08). draft -> published -> withdrawn; a published version is never deleted."""

    __tablename__ = "releases"
    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    product: Mapped[str] = mapped_column(String(30))
    version: Mapped[str] = mapped_column(String(40))
    channel: Mapped[str] = mapped_column(String(10), default="stable")
    status: Mapped[str] = mapped_column(String(12), default="draft")
    files: Mapped[list[dict[str, Any]]] = mapped_column(JSONType, default=list)  # [{platform, file_name, sha256, size}]
    release_notes: Mapped[str | None] = mapped_column(Text)
    min_supported_version: Mapped[str | None] = mapped_column(String(40))
    withdrawn_reason: Mapped[str | None] = mapped_column(String(500))
    row_version: Mapped[int] = mapped_column(Integer, default=1, server_default="1")
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)
    updated_at: Mapped[datetime | None] = mapped_column(UTCDateTime)
    published_at: Mapped[datetime | None] = mapped_column(UTCDateTime)
    __table_args__ = (
        CheckConstraint("product IN ('vision-forge','vision-runtime')", name="ck_release_product"),
        CheckConstraint("channel IN ('stable','beta')", name="ck_release_channel"),
        CheckConstraint("status IN ('draft','published','withdrawn')", name="ck_release_status"),
        Index("ux_release_product_version", "product", "version", unique=True),
    )


class SupportTicket(Base):
    """Support ticket (BT-06.01.09). Text only: no attachments, so no customer dataset or image reaches the cloud."""

    __tablename__ = "support_tickets"
    id: Mapped[int] = mapped_column(BigIntPK, primary_key=True, autoincrement=True)
    organization_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("organizations.id"))
    created_by: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"))
    subject: Mapped[str] = mapped_column(String(200))
    category: Mapped[str] = mapped_column(String(20))
    product: Mapped[str | None] = mapped_column(String(30))
    priority: Mapped[str] = mapped_column(String(10), default="normal")
    status: Mapped[str] = mapped_column(String(20), default="open")
    assignee_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))
    row_version: Mapped[int] = mapped_column(Integer, default=1, server_default="1")
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)
    __table_args__ = (
        CheckConstraint("category IN ('license','installation','bug','question','other')", name="ck_ticket_category"),
        CheckConstraint("priority IN ('low','normal','high','urgent')", name="ck_ticket_priority"),
        CheckConstraint("status IN ('open','pending_customer','resolved','closed')", name="ck_ticket_status"),
        Index("ix_ticket_status_updated", "status", "updated_at"),
        Index("ix_ticket_created_by", "created_by"),
    )


class TicketMessage(Base):
    __tablename__ = "ticket_messages"
    id: Mapped[int] = mapped_column(BigIntPK, primary_key=True, autoincrement=True)
    ticket_id: Mapped[int] = mapped_column(ForeignKey("support_tickets.id"))
    author_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"))
    body: Mapped[str] = mapped_column(Text)
    internal: Mapped[bool] = mapped_column(Boolean, default=False)  # staff-only note, never shown to the customer
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)
    __table_args__ = (Index("ix_ticket_messages_ticket", "ticket_id", "id"),)


class TelemetryDaily(Base):
    """Opt-in usage counters (BT-06.01.14): aggregates only, no install id, IP, file name or class name."""

    __tablename__ = "telemetry_daily"
    day: Mapped[str] = mapped_column(String(10), primary_key=True)  # YYYY-MM-DD (UTC)
    product: Mapped[str] = mapped_column(String(30), primary_key=True)
    app_version: Mapped[str] = mapped_column(String(40), primary_key=True)
    os: Mapped[str] = mapped_column(String(10), primary_key=True)
    event: Mapped[str] = mapped_column(String(40), primary_key=True)
    value: Mapped[str] = mapped_column(String(40), primary_key=True)  # "" when the event has no value
    count: Mapped[int] = mapped_column(BigInteger, default=0)


class TelemetryInstall(Base):
    """One row per installation per day, keyed by sha256(day + install id): counts active installations without
    being able to follow one installation from one day to the next. Deleted after 90 days."""

    __tablename__ = "telemetry_installs"
    day: Mapped[str] = mapped_column(String(10), primary_key=True)
    install_hash: Mapped[str] = mapped_column(String(64), primary_key=True)
    product: Mapped[str] = mapped_column(String(30))
