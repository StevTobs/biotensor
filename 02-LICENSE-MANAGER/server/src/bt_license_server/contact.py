"""Phone and LINE ID rules for registration and PATCH /v1/me (OpenAPI 0.4.0). The website checks the same rules."""
from __future__ import annotations

import re

PHONE_INPUT_PATTERN = r"^[0-9+\-\s]{9,20}$"   # what the form may send: digits, +, spaces, hyphens
LINE_ID_PATTERN = r"^@?[A-Za-z0-9._-]{1,50}$"   # official accounts start with @
_E164 = re.compile(r"^\+[1-9][0-9]{7,14}$")
_TH_LOCAL = re.compile(r"^0[0-9]{8,9}$")       # Thai numbers written with the trunk 0: 0X-XXX-XXXX / 0XX-XXX-XXXX


def normalize_phone(raw: str) -> str:
    """Return E.164. Thai local numbers (0 + 8–9 digits) become +66…; other countries must start with +."""
    s = re.sub(r"[\s-]", "", raw)
    if "+" in s[1:]:
        raise ValueError("+ is allowed only at the start")
    if _TH_LOCAL.match(s):
        return "+66" + s[1:]
    if _E164.match(s):
        return s
    raise ValueError("use a Thai number starting with 0 (9–10 digits) or an international number starting with +")


def normalize_line_id(raw: str) -> str:
    return raw.lower()  # LINE IDs are case-insensitive


def mask_phone(phone: str | None) -> str | None:
    """For any log or message that must mention a number: +66812345678 -> +66****5678."""
    if not phone:
        return phone
    return phone[:3] + "****" + phone[-4:] if len(phone) > 7 else "****"
