"""Request bodies. Field limits mirror 07-SHARED/api-contracts/license-api.openapi.yaml."""
from __future__ import annotations

import re
import uuid
from typing import Any, Literal

from pydantic import AwareDatetime, BaseModel, ConfigDict, EmailStr, Field, field_validator

from ..contact import LINE_ID_PATTERN, PHONE_INPUT_PATTERN, normalize_line_id, normalize_phone

Product = Literal["vision-forge", "vision-runtime"]
B64KEY = r"^[A-Za-z0-9_-]{43}$"
HEX64 = r"^[0-9a-f]{64}$"


def _phone(cls: Any, v: str | None) -> str | None:
    return normalize_phone(v) if v is not None else None


def _line(cls: Any, v: str | None) -> str | None:
    return normalize_line_id(v) if v is not None else None


class Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class RegisterRequest(Strict):
    email: EmailStr = Field(max_length=254)
    password: str = Field(min_length=10, max_length=256)
    name: str = Field(min_length=1, max_length=120)
    organization: str = Field(min_length=1, max_length=200, pattern=r"\S")  # workplace / organisation, required
    accept_terms_version: str = Field(min_length=1, max_length=40)
    marketing_opt_in: bool = False
    phone: str | None = Field(default=None, min_length=9, max_length=20, pattern=PHONE_INPUT_PATTERN)
    line_id: str | None = Field(default=None, min_length=1, max_length=51, pattern=LINE_ID_PATTERN)

    _phone = field_validator("phone")(_phone)
    _line = field_validator("line_id")(_line)


class UpdateMeRequest(Strict):
    """PATCH /v1/me: only these fields; omitted = unchanged. line_id null = remove. phone cannot be removed."""
    name: str | None = Field(default=None, min_length=1, max_length=120)
    phone: str | None = Field(default=None, min_length=9, max_length=20, pattern=PHONE_INPUT_PATTERN)
    line_id: str | None = Field(default=None, min_length=1, max_length=51, pattern=LINE_ID_PATTERN)
    marketing_opt_in: bool | None = None

    _phone = field_validator("phone")(_phone)
    _line = field_validator("line_id")(_line)


class TokenOnly(Strict):
    token: str = Field(min_length=32, max_length=128)


class EmailOnly(Strict):
    email: EmailStr = Field(max_length=254)


class PasswordResetConfirm(Strict):
    token: str = Field(min_length=32, max_length=128)
    new_password: str = Field(min_length=10, max_length=256)


class LoginRequest(Strict):
    email: EmailStr = Field(max_length=254)
    password: str = Field(min_length=1, max_length=256)


class RefreshTokenRequest(Strict):
    refresh_token: str = Field(min_length=32, max_length=128)


class DeviceIn(Strict):
    fingerprint: str = Field(pattern=HEX64)
    public_key: str = Field(pattern=B64KEY)
    label: str | None = Field(default=None, max_length=100)
    components: dict[str, str] | None = Field(default=None, max_length=8)


class AppIn(Strict):
    product: Product
    version: str = Field(min_length=1, max_length=40)
    os: str = Field(min_length=1, max_length=60)


class ActivationRequest(Strict):
    license_id: uuid.UUID
    device: DeviceIn
    app: AppIn


class RefreshRequest(Strict):
    lease_id: uuid.UUID
    device_time: AwareDatetime
    app_version: str = Field(min_length=1, max_length=40)
    fingerprint: str | None = Field(default=None, pattern=HEX64)
    components: dict[str, str] | None = Field(default=None, max_length=8)


class DownloadRequest(Strict):
    product: Product
    version: str = Field(min_length=5, max_length=40)
    # which installer of the release (BT-03.01.51); left out = the Windows one, as before Mac was offered
    platform: Literal["windows-x64", "macos-arm64", "linux-x64", "linux-arm64"] | None = None


class AdminLogin(Strict):
    email: EmailStr = Field(max_length=254)
    password: str = Field(min_length=1, max_length=256)
    totp: str = Field(pattern=r"^[0-9]{6}$")


class IssueLicenseRequest(Strict):
    organization_id: uuid.UUID
    product: Product
    edition: Literal["professional", "enterprise", "education", "runtime-pro"]
    seats: int = Field(ge=1, le=10000)
    term: Literal["annual", "lifetime", "fixed"]
    starts_at: AwareDatetime | None = None
    expires_at: AwareDatetime | None = None  # term "fixed" only (Education): required, at most policy.FIXED_TERM_MAX
    order_reference: str | None = Field(default=None, max_length=100)
    custom_entitlements: dict[str, bool | int] | None = None


class PatchLicenseRequest(Strict):
    status: Literal["active", "suspended", "revoked"] | None = None
    expires_at: AwareDatetime | None = None
    seats: int | None = Field(default=None, ge=1, le=10000)
    reason: str | None = Field(default=None, max_length=500)
    custom_entitlements: dict[str, bool | int] | None = None
    trial_days: int | None = Field(default=None, ge=1, le=365)  # trial licences only, bt_admin (policy.TRIAL_MAX_DAYS)
    order_reference: str | None = Field(default=None, max_length=100)  # BT-06.01.05: correct / add the order number
    expected_updated_at: AwareDatetime | None = None  # BT-06.01.05: updated_at the staff member saw; stale = 409

    def changes(self) -> dict[str, Any]:
        # exclude_unset keeps "expires_at": null (explicit) apart from "not sent"
        return {k: v for k, v in self.model_dump(exclude_unset=True).items() if k != "expected_updated_at"}


_CONTROL = re.compile(r"[\x00-\x08\x0b-\x1f\x7f]")  # control characters except tab and newline


def _clean_org_name(v: str | None) -> str | None:
    if v is None:
        raise ValueError("name cannot be null")
    v = v.strip()
    if not v or _CONTROL.search(v) or "\n" in v or "\t" in v:
        raise ValueError("name must have text and no control characters")
    return v


def _clean_notes(v: str | None) -> str | None:
    if v is None:
        return None
    if _CONTROL.search(v):
        raise ValueError("notes must not contain control characters")
    return v.strip() or None


Version = Field(ge=1, le=2_000_000_000)


class PatchCustomerRequest(Strict):
    """PATCH /admin/customers/{id} (BT-06.01.01). `version` from the last read; omitted fields are unchanged."""
    version: int = Version
    name: str | None = Field(default=None, min_length=1, max_length=200)
    notes: str | None = Field(default=None, max_length=2000)  # null or "" = remove the note

    _name = field_validator("name")(lambda cls, v: _clean_org_name(v))
    _notes = field_validator("notes")(lambda cls, v: _clean_notes(v))

    def changes(self) -> dict[str, Any]:
        return {k: v for k, v in self.model_dump(exclude_unset=True).items() if k != "version"}


class CreateOrganizationRequest(Strict):
    """POST /admin/organizations (BT-06.01.02). The owner must already have an account."""
    name: str = Field(min_length=1, max_length=200)
    owner_email: EmailStr = Field(max_length=254)
    notes: str | None = Field(default=None, max_length=2000)

    _name = field_validator("name")(lambda cls, v: _clean_org_name(v))
    _notes = field_validator("notes")(lambda cls, v: _clean_notes(v))


class AddMemberRequest(Strict):
    version: int = Version
    email: EmailStr = Field(max_length=254)
    role: Literal["org_admin", "org_member"] = "org_member"


class ChangeMemberRoleRequest(Strict):
    version: int = Version
    role: Literal["org_admin", "org_member"]


class VersionOnly(Strict):
    version: int = Version


class TransferOwnershipRequest(Strict):
    version: int = Version
    user_id: uuid.UUID


class LockUserRequest(Strict):
    """POST /admin/users/{id}/lock (BT-06.01.03): reason is kept in the audit log."""
    reason: str = Field(min_length=1, max_length=500, pattern=r"\S")


class UnlockUserRequest(Strict):
    reason: str | None = Field(default=None, max_length=500)


StaffRoleName = Literal["bt_admin", "bt_sales", "bt_support"]


class SetStaffRolesRequest(Strict):
    """PUT /admin/staff/{id}/roles (BT-06.01.04). `expected` = the roles the admin saw (stale = 409); [] = no access."""
    roles: list[StaffRoleName] = Field(max_length=3)
    expected: list[StaffRoleName] = Field(max_length=3)


# ---------------------------------------------------------------- releases (BT-06.01.07)

SEMVER_PATTERN = r"^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?$"


def _clean_release_notes(v: str | None) -> str | None:
    if v is None:
        return None
    if _CONTROL.search(v):
        raise ValueError("release_notes must not contain control characters")
    return v.strip() or None


class ReleaseFile(Strict):
    platform: Literal["windows-x64", "macos-arm64", "linux-x64", "linux-arm64"]
    file_name: str = Field(min_length=1, max_length=200, pattern=r"^[A-Za-z0-9][A-Za-z0-9._-]*$")
    sha256: str = Field(pattern=r"^[0-9a-f]{64}$")
    size: int = Field(ge=1, le=20_000_000_000)


def _unique_platforms(v: list[ReleaseFile] | None) -> list[ReleaseFile] | None:
    if v is not None and len({f.platform for f in v}) != len(v):
        raise ValueError("one file per platform")
    return v


class CreateReleaseRequest(Strict):
    """POST /admin/releases: register a built, signed and uploaded installer as a draft."""
    product: Literal["vision-forge", "vision-runtime"]
    version: str = Field(max_length=40, pattern=SEMVER_PATTERN)
    channel: Literal["stable", "beta"] = "stable"
    files: list[ReleaseFile] = Field(default_factory=list, max_length=3)
    release_notes: str | None = Field(default=None, max_length=5000)
    min_supported_version: str | None = Field(default=None, max_length=40, pattern=SEMVER_PATTERN)

    _files = field_validator("files")(lambda cls, v: _unique_platforms(v))
    _notes = field_validator("release_notes")(lambda cls, v: _clean_release_notes(v))


class PatchReleaseRequest(Strict):
    """Draft: any field. Published: release_notes and min_supported_version only (else 409)."""
    row_version: int = Version
    channel: Literal["stable", "beta"] | None = None
    files: list[ReleaseFile] | None = Field(default=None, max_length=3)
    release_notes: str | None = Field(default=None, max_length=5000)
    min_supported_version: str | None = Field(default=None, max_length=40, pattern=SEMVER_PATTERN)

    _files = field_validator("files")(lambda cls, v: _unique_platforms(v))
    _notes = field_validator("release_notes")(lambda cls, v: _clean_release_notes(v))

    def changes(self) -> dict[str, Any]:
        return {k: v for k, v in self.model_dump(exclude_unset=True).items() if k != "row_version"}


class ReleaseActionRequest(Strict):
    row_version: int = Version


class WithdrawReleaseRequest(Strict):
    row_version: int = Version
    reason: str = Field(min_length=1, max_length=500, pattern=r"\S")


# ---------------------------------------------------------------- support tickets (BT-06.01.09)


def _clean_text(v: str) -> str:
    if _CONTROL.search(v):
        raise ValueError("must not contain control characters")
    v = v.strip()
    if not v:
        raise ValueError("must not be empty")
    return v


class CreateTicketRequest(Strict):
    organization_id: uuid.UUID | None = None
    subject: str = Field(min_length=1, max_length=200)
    category: Literal["license", "installation", "bug", "question", "other"]
    product: Literal["vision-forge", "vision-runtime"] | None = None
    body: str = Field(min_length=1, max_length=10000)

    _subject = field_validator("subject")(lambda cls, v: _clean_text(v).replace("\n", " ").replace("\t", " "))
    _body = field_validator("body")(lambda cls, v: _clean_text(v))


class TicketReplyRequest(Strict):
    body: str = Field(min_length=1, max_length=10000)
    _body = field_validator("body")(lambda cls, v: _clean_text(v))


class StaffTicketReplyRequest(TicketReplyRequest):
    internal: bool = False


class PatchTicketRequest(Strict):
    row_version: int = Version
    status: Literal["open", "pending_customer", "resolved", "closed"] | None = None
    priority: Literal["low", "normal", "high", "urgent"] | None = None
    assignee_id: uuid.UUID | None = None

    def changes(self) -> dict[str, Any]:
        out = {k: v for k, v in self.model_dump(exclude_unset=True).items() if k != "row_version"}
        return out


# ---------------------------------------------------------------- telemetry (BT-06.01.14)


class TelemetryEvent(Strict):
    name: str = Field(min_length=1, max_length=40, pattern=r"^[a-z_]+$")
    value: str | None = Field(default=None, max_length=40, pattern=r"^[A-Za-z0-9+.-]*$")
    count: int = Field(default=1, ge=1, le=10000)


class TelemetryBatch(Strict):
    """Only enums and numbers: there is no field where a path, file name, class name or free text could go."""
    schema_version: Literal[1] = 1
    install_id: uuid.UUID
    product: Literal["vision-forge", "vision-runtime"]
    app_version: str = Field(max_length=40, pattern=SEMVER_PATTERN)
    os: Literal["windows", "linux"]
    events: list[TelemetryEvent] = Field(min_length=1, max_length=50)
