"""Signature helpers. Must produce byte-identical canonical JSON to the server (tests check this)."""
from __future__ import annotations

import base64
import json
from typing import Any

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey, Ed25519PublicKey
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat


def b64u(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def b64u_decode(text: str) -> bytes:
    return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))


def canonical_json(obj: Any) -> bytes:
    """Sorted keys, no whitespace, UTF-8, integers only (no floats), as in RFC 8785 for this data model."""

    def check(o: Any) -> None:
        if isinstance(o, float):
            raise ValueError("floats are not allowed in signed documents")
        if isinstance(o, dict):
            for k, v in o.items():
                if not isinstance(k, str):
                    raise ValueError("keys must be strings")
                check(v)
        elif isinstance(o, list):
            for v in o:
                check(v)

    check(obj)
    return json.dumps(obj, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode("utf-8")


def public_key_b64(key: Ed25519PrivateKey) -> str:
    return b64u(key.public_key().public_bytes(Encoding.Raw, PublicFormat.Raw))


def verify(public_b64: str, signature_b64: str, message: bytes) -> bool:
    try:
        raw = b64u_decode(public_b64)
        sig = b64u_decode(signature_b64)
        if len(raw) != 32 or len(sig) != 64:
            return False
        Ed25519PublicKey.from_public_bytes(raw).verify(sig, message)
        return True
    except (InvalidSignature, ValueError, TypeError):
        return False


def endorsement_message(key_id: str, purpose: str, public_key: str, created_at: str) -> bytes:
    return canonical_json({"key_id": key_id, "purpose": purpose, "public_key": public_key, "created_at": created_at})


def device_message(method: str, path: str, timestamp: str, nonce: str, body: bytes) -> bytes:
    import hashlib

    return "\n".join(["BT-DEVICE-V1", method.upper(), path, timestamp, nonce, hashlib.sha256(body).hexdigest()]).encode()


def trusted_keys(pinned: dict[str, str], published: list[dict[str, Any]]) -> dict[str, str]:
    """Pinned keys plus every published key whose endorsement chain leads back to a pinned key.

    A key is never trusted just because the server (or a local file) lists it: an attacker who controls
    the network or the local cache cannot add a key without a signature from an already trusted key.
    """
    trusted = dict(pinned)
    pending = [k for k in published if k.get("key_id") not in trusted]
    progress = True
    while pending and progress:
        progress = False
        for k in list(pending):
            parent = k.get("endorsed_by")
            if parent in trusted and k.get("endorsement") and verify(
                    trusted[parent], k["endorsement"],
                    endorsement_message(k["key_id"], "lease", k["public_key"], k["created_at"])):
                trusted[k["key_id"]] = k["public_key"]
                pending.remove(k)
                progress = True
    return trusted
