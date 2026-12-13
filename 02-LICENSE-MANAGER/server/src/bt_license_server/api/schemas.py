"""Request bodies. Field limits mirror 07-SHARED/api-contracts/license-api.openapi.yaml."""
from __future__ import annotations

import uuid
from typing import Any, Literal

from pydantic import AwareDatetime, BaseModel, ConfigDict, EmailStr, Field

Product = Literal["vision-forge", "vision-runtime"]
B64KEY = r"^[A-Za-z0-9_-]{43}$"
HEX64 = r"^[0-9a-f]{64}$"


class Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class RegisterRequest(Strict):
    email: EmailStr = Field(max_length=254)
    password: str = Field(min_length=10, max_length=256)
    name: str = Field(min_length=1, max_length=120)
    organization: str | None = Field(default=None, max_length=200)
    accept_terms_version: str = Field(min_length=1, max_length=40)
    marketing_opt_in: bool = False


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


class AdminLogin(Strict):
    email: EmailStr = Field(max_length=254)
    password: str = Field(min_length=1, max_length=256)
    totp: str = Field(pattern=r"^[0-9]{6}$")


class IssueLicenseRequest(Strict):
    organization_id: uuid.UUID
    product: Product
    edition: Literal["professional", "enterprise", "runtime-pro"]
    seats: int = Field(ge=1, le=10000)
    term: Literal["annual", "lifetime"]
    starts_at: AwareDatetime | None = None
    order_reference: str | None = Field(default=None, max_length=100)
    custom_entitlements: dict[str, bool | int] | None = None


class PatchLicenseRequest(Strict):
    status: Literal["active", "suspended", "revoked"] | None = None
    expires_at: AwareDatetime | None = None
    seats: int | None = Field(default=None, ge=1, le=10000)
    reason: str | None = Field(default=None, max_length=500)
    custom_entitlements: dict[str, bool | int] | None = None

    def changes(self) -> dict[str, Any]:
        # exclude_unset keeps "expires_at": null (explicit) apart from "not sent"
        return self.model_dump(exclude_unset=True)
