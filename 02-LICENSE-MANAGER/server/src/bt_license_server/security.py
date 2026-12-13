"""Passwords, opaque tokens, TOTP and at-rest encryption of small secrets."""
from __future__ import annotations

import base64
import hashlib
import hmac
import secrets
import struct
import time
from pathlib import Path

from argon2 import PasswordHasher
from argon2.exceptions import InvalidHashError, VerificationError, VerifyMismatchError
from cryptography.fernet import Fernet, InvalidToken

# Argon2id, 64 MiB memory (AUTH_ARCHITECTURE §2)
_hasher = PasswordHasher(time_cost=3, memory_cost=65536, parallelism=2)
# A real hash used to keep login timing similar for unknown emails.
_DUMMY_HASH = _hasher.hash("timing-equaliser-not-a-real-password")


def hash_password(password: str) -> str:
    return _hasher.hash(password)


def verify_password(stored_hash: str | None, password: str) -> bool:
    try:
        return _hasher.verify(stored_hash or _DUMMY_HASH, password) and stored_hash is not None
    except (VerifyMismatchError, VerificationError, InvalidHashError):
        return False


def needs_rehash(stored_hash: str) -> bool:
    return _hasher.check_needs_rehash(stored_hash)


def new_token(nbytes: int = 32) -> str:
    return secrets.token_urlsafe(nbytes)


def token_hash(token: str) -> bytes:
    return hashlib.sha256(token.encode("utf-8")).digest()


# --- TOTP (RFC 6238, SHA-1, 30 s, 6 digits: compatible with common authenticator apps) ---

def new_totp_secret() -> str:
    return base64.b32encode(secrets.token_bytes(20)).decode("ascii").rstrip("=")


def _hotp(secret_b32: str, counter: int) -> str:
    key = base64.b32decode(secret_b32 + "=" * (-len(secret_b32) % 8))
    digest = hmac.new(key, struct.pack(">Q", counter), hashlib.sha1).digest()
    offset = digest[-1] & 0x0F
    code = (struct.unpack(">I", digest[offset:offset + 4])[0] & 0x7FFFFFFF) % 1_000_000
    return f"{code:06d}"


def totp_now(secret_b32: str, at: float | None = None) -> str:
    return _hotp(secret_b32, int((time.time() if at is None else at) // 30))


def totp_step(secret_b32: str, code: str, at: float | None = None, window: int = 1) -> int | None:
    """Time step the code belongs to (±window), or None. Callers reject steps already used (replay)."""
    if not code or not code.isdigit() or len(code) != 6:
        return None
    counter = int((time.time() if at is None else at) // 30)
    for d in range(-window, window + 1):
        if hmac.compare_digest(_hotp(secret_b32, counter + d), code):
            return counter + d
    return None


def verify_totp(secret_b32: str, code: str, at: float | None = None, window: int = 1) -> bool:
    return totp_step(secret_b32, code, at, window) is not None


def totp_uri(secret_b32: str, email: str) -> str:
    return f"otpauth://totp/BIOTENSOR%20License%20Admin:{email}?secret={secret_b32}&issuer=BIOTENSOR"


# --- data key for small secrets at rest (TOTP secrets) ---

class DataCipher:
    def __init__(self, key: bytes):
        self._fernet = Fernet(key)

    @classmethod
    def from_keys_dir(cls, keys_dir: Path) -> DataCipher:
        path = keys_dir / "data.key"
        if not path.exists():
            raise FileNotFoundError(f"{path} not found: run `bt-license-admin keys init`")
        return cls(path.read_bytes().strip())

    def encrypt(self, plaintext: str) -> bytes:
        return self._fernet.encrypt(plaintext.encode("utf-8"))

    def decrypt(self, token: bytes) -> str:
        try:
            return self._fernet.decrypt(token).decode("utf-8")
        except InvalidToken as exc:
            raise ValueError("cannot decrypt secret (wrong data key?)") from exc
