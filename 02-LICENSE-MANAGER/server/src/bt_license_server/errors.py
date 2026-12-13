"""Error codes and RFC 9457 problem responses (DEVELOPMENT_STANDARD §2).

Codes are registered in 07-SHARED/api-contracts/error-codes.json; a test keeps both in sync.
"""
from __future__ import annotations

from dataclasses import dataclass


@dataclass(frozen=True)
class ErrorCode:
    code: str
    status: int
    title: str


def _c(code: str, status: int, title: str) -> ErrorCode:
    return ErrorCode(code, status, title)


# 0xxx input, 1xxx authentication, 4xxx licence / seat / policy, 5xxx internal
VALIDATION = _c("BT-LIC-0400", 400, "Request is not valid")
NOT_FOUND = _c("BT-LIC-0404", 404, "Not found")
IDEMPOTENCY_MISMATCH = _c("BT-LIC-0422", 422, "Idempotency-Key was reused with a different request")
RATE_LIMITED = _c("BT-LIC-0429", 429, "Too many requests")
TOKEN_INVALID = _c("BT-LIC-0401", 400, "Token is invalid or expired")
TOKEN_EXPIRED = _c("BT-LIC-0402", 400, "Link has expired")
TOKEN_USED = _c("BT-LIC-0403", 400, "Link was already used")

AUTH_REQUIRED = _c("BT-LIC-1401", 401, "Authentication required")
AUTH_FAILED = _c("BT-LIC-1402", 401, "Email, password or code is incorrect")
EMAIL_NOT_VERIFIED = _c("BT-LIC-1403", 403, "Email address is not verified")
FORBIDDEN = _c("BT-LIC-1404", 403, "Not allowed")
CSRF_FAILED = _c("BT-LIC-1405", 403, "CSRF check failed")
DEVICE_SIGNATURE_INVALID = _c("BT-LIC-1406", 401, "Device signature is invalid")
REPLAY_DETECTED = _c("BT-LIC-1407", 401, "Request was already used or is too old")
ACCOUNT_LOCKED = _c("BT-LIC-1408", 403, "Account is locked")

EDITION_NOT_ALLOWED = _c("BT-LIC-4402", 402, "This licence does not cover the requested product")
RELEASE_NOT_AVAILABLE = _c("BT-LIC-4404", 404, "No installer has been released for this product yet")
TRIAL_NOT_ALLOWED = _c("BT-LIC-4403", 409, "A trial was already used")
LICENSE_NOT_ACTIVE = _c("BT-LIC-4405", 403, "Licence is suspended or revoked")
SEAT_LIMIT = _c("BT-LIC-4409", 409, "All seats are in use")
LICENSE_EXPIRED = _c("BT-LIC-4410", 410, "Licence has expired")
TRANSFER_LIMIT = _c("BT-LIC-4411", 429, "Device transfer limit reached for this period")
ACTIVATION_ENDED = _c("BT-LIC-4412", 410, "This activation is no longer active")
DEVICE_MISMATCH = _c("BT-LIC-4413", 409, "Device does not match this activation")
ENTITLEMENT_INVALID = _c("BT-LIC-4422", 422, "Entitlement is not valid for this edition")
TERM_NOT_ALLOWED = _c("BT-LIC-4423", 422, "Licence term is not allowed for this edition")
CONFLICT = _c("BT-LIC-4429", 409, "Request conflicts with the current state")

INTERNAL = _c("BT-LIC-5500", 500, "Internal error")
UNAVAILABLE = _c("BT-LIC-5503", 503, "Service unavailable")
MAIL_UNAVAILABLE = _c("BT-LIC-5504", 503, "Email could not be sent, try again later")
SIGNING_KEY_MISSING = _c("BT-LIC-5510", 503, "No active signing key")

ALL_CODES: tuple[ErrorCode, ...] = tuple(v for v in globals().values() if isinstance(v, ErrorCode))


class ProblemError(Exception):
    """An expected error returned to the client as application/problem+json."""

    def __init__(self, error: ErrorCode, detail: str | None = None, *, headers: dict[str, str] | None = None):
        super().__init__(detail or error.title)
        self.error = error
        self.detail = detail
        self.headers = headers or {}
