"""Ed25519 signing of leases, key ring and key rotation (BT-03.01.27, 28, 34).

Private keys live only in the key directory (a mounted secret in deployment), never in the database
or in Git. The database holds public keys and their status so clients can be told about rotation.
"""
from __future__ import annotations

import base64
import json
import os
import stat
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey, Ed25519PublicKey


def b64u(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).decode("ascii").rstrip("=")


def b64u_decode(text: str) -> bytes:
    return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))


def canonical_json(obj: Any) -> bytes:
    """RFC 8785 (JCS) for the value types used in leases: str, int, bool, null, list, dict.

    Floats are rejected because JCS number formatting is not needed and is easy to get wrong.
    The client SDK has an identical function; tests check both produce the same bytes.
    """

    def check(v: Any) -> None:
        if isinstance(v, float):
            raise TypeError("floats are not allowed in signed documents")
        if isinstance(v, dict):
            for k, x in v.items():
                if not isinstance(k, str):
                    raise TypeError("keys must be strings")
                check(x)
        elif isinstance(v, list):
            for x in v:
                check(x)

    check(obj)
    # JCS sorts keys by UTF-16 code units; for the ASCII keys we use this equals Python's sort.
    return json.dumps(obj, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode("utf-8")


def public_key_b64(key: Ed25519PublicKey) -> str:
    return b64u(key.public_bytes(serialization.Encoding.Raw, serialization.PublicFormat.Raw))


def load_public_key(b64: str) -> Ed25519PublicKey:
    raw = b64u_decode(b64)
    if len(raw) != 32:
        raise ValueError("Ed25519 public key must be 32 bytes")
    return Ed25519PublicKey.from_public_bytes(raw)


def verify(public_b64: str, signature_b64: str, message: bytes) -> bool:
    try:
        load_public_key(public_b64).verify(b64u_decode(signature_b64), message)
        return True
    except (InvalidSignature, ValueError):
        return False


@dataclass
class KeyPair:
    key_id: str
    private: Ed25519PrivateKey

    @property
    def public_b64(self) -> str:
        return public_key_b64(self.private.public_key())

    def sign(self, message: bytes) -> str:
        return b64u(self.private.sign(message))


class KeyRing:
    """Loads `<key_id>.ed25519.pem` files from the key directory."""

    def __init__(self, keys_dir: Path):
        self.keys_dir = keys_dir
        self._cache: dict[str, KeyPair] = {}

    def path(self, key_id: str) -> Path:
        if not key_id.replace("-", "").isalnum():
            raise ValueError("bad key id")
        return self.keys_dir / f"{key_id}.ed25519.pem"

    def load(self, key_id: str) -> KeyPair:
        if key_id in self._cache:
            return self._cache[key_id]
        data = self.path(key_id).read_bytes()
        key = serialization.load_pem_private_key(data, password=None)
        if not isinstance(key, Ed25519PrivateKey):
            raise ValueError(f"{key_id} is not an Ed25519 key")
        self._cache[key_id] = KeyPair(key_id, key)
        return self._cache[key_id]

    def generate(self, key_id: str) -> KeyPair:
        path = self.path(key_id)
        if path.exists():
            raise FileExistsError(f"{path} already exists")
        self.keys_dir.mkdir(parents=True, exist_ok=True)
        key = Ed25519PrivateKey.generate()
        pem = key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption())
        fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, stat.S_IRUSR | stat.S_IWUSR)
        with os.fdopen(fd, "wb") as fh:
            fh.write(pem)
        return KeyPair(key_id, key)


def endorsement_message(key_id: str, purpose: str, public_key: str, created_at: str) -> bytes:
    """What an older key signs to vouch for a newer one, so clients can accept rotated keys offline-safely.

    `created_at` is the published ISO string (second precision, 'Z'), exactly as GET /v1/keys returns it.
    """
    return canonical_json({"key_id": key_id, "purpose": purpose, "public_key": public_key, "created_at": created_at})
