"""Ed25519 signatures over the canonical manifest (BT-05.01.17).

The manifest lists the SHA-256 of every file, so signing the manifest covers the whole package. A signature
proves only who signed: Vision Runtime trusts a signature when its ``key_id`` is in the runtime's own list of
trusted keys; the ``public_key`` inside the manifest is for self-checks and never makes a package trusted.
Private keys stay on the signing computer; nothing is sent anywhere.
"""

from __future__ import annotations

import base64
import hashlib
import os
from pathlib import Path
from typing import Any

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey, Ed25519PublicKey

from biotensor_package.errors import PackageError, PackageErrorCode
from biotensor_package.manifest import canonical_bytes


def _b64(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def _unb64(text: str) -> bytes:
    return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))


def generate_private_key() -> Ed25519PrivateKey:
    return Ed25519PrivateKey.generate()


def save_private_key(key: Ed25519PrivateKey, path: Path) -> None:
    """PKCS#8 PEM, created with owner-only permissions where the OS supports them; never overwrites."""
    pem = key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption())
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, "wb") as f:
        f.write(pem)


def load_private_key(path: Path) -> Ed25519PrivateKey:
    key = serialization.load_pem_private_key(Path(path).read_bytes(), password=None)
    if not isinstance(key, Ed25519PrivateKey):
        raise PackageError(PackageErrorCode.SIGNATURE_INVALID, "The signing key is not an Ed25519 key.")
    return key


def _raw_public(key: Ed25519PrivateKey | Ed25519PublicKey) -> bytes:
    pub = key.public_key() if isinstance(key, Ed25519PrivateKey) else key
    return pub.public_bytes(serialization.Encoding.Raw, serialization.PublicFormat.Raw)


def public_key_b64(key: Ed25519PrivateKey | Ed25519PublicKey) -> str:
    return _b64(_raw_public(key))


def key_id(key: Ed25519PrivateKey | Ed25519PublicKey | str) -> str:
    raw = _unb64(key) if isinstance(key, str) else _raw_public(key)
    return hashlib.sha256(raw).hexdigest()[:16]


def sign(manifest: dict[str, Any], key: Ed25519PrivateKey) -> dict[str, Any]:
    """Return a copy of ``manifest`` with ``signature`` set."""
    body = {k: v for k, v in manifest.items() if k != "signature"}
    value = _b64(key.sign(canonical_bytes(body)))
    return {**body, "signature": {"key_id": key_id(key), "public_key": public_key_b64(key), "value": value}}


def verify(manifest: dict[str, Any], trusted_keys: dict[str, str] | None = None) -> str:
    """'trusted' | 'untrusted' (valid, key not in the trusted list) | 'unsigned'. Raises on a bad signature."""
    sig = manifest.get("signature")
    if sig is None:
        return "unsigned"
    kid = sig["key_id"]
    trusted = (trusted_keys or {}).get(kid)
    pub_text = trusted or sig.get("public_key")
    if pub_text is None:
        return "untrusted"  # cannot check without a key; the caller decides whether that is acceptable
    if key_id(pub_text) != kid:
        raise PackageError(PackageErrorCode.SIGNATURE_INVALID, "The signature's key id does not match its key.")
    try:
        Ed25519PublicKey.from_public_bytes(_unb64(pub_text)).verify(_unb64(sig["value"]), canonical_bytes(manifest))
    except (InvalidSignature, ValueError):
        raise PackageError(PackageErrorCode.SIGNATURE_INVALID, "The package signature does not match its contents.") from None
    return "trusted" if trusted else "untrusted"
