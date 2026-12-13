"""Per-environment configuration of the engine host.

The file is chosen by the desktop app (one per environment, never hardcoded in code). It holds only public
values: the License Server base URL and the pinned *public* signing keys. A release build with no pinned key
is valid but cannot activate: licensing reports NOT_CONFIGURED instead of trusting a placeholder key.
"""
from __future__ import annotations

import base64
import json
import re
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

LOOPBACK_HOSTS = frozenset({"127.0.0.1", "localhost", "::1"})
KEY_ID_RE = re.compile(r"^[A-Za-z0-9._-]{1,64}$")
MAX_CONFIG_BYTES = 64 * 1024


class ConfigError(ValueError):
    pass


@dataclass(frozen=True)
class HostConfig:
    environment: str
    license_base_url: str
    pinned_keys: dict[str, str] = field(default_factory=dict)

    @property
    def licensing_configured(self) -> bool:
        return bool(self.pinned_keys)


def _check_base_url(raw: Any) -> str:
    if not isinstance(raw, str) or not raw or len(raw) > 512:
        raise ConfigError("license.base_url must be a non-empty string")
    parts = urlsplit(raw)
    if parts.username or parts.password or parts.query or parts.fragment:
        raise ConfigError("license.base_url must not contain credentials, a query or a fragment")
    host = (parts.hostname or "").lower()
    if parts.scheme == "https" and host:
        return raw.rstrip("/")
    if parts.scheme == "http" and host in LOOPBACK_HOSTS:
        return raw.rstrip("/")  # local test server only; anything reachable over a network must use HTTPS
    raise ConfigError("license.base_url must use https (http is allowed only for a loopback test server)")


def _check_public_key(key_id: Any, value: Any) -> None:
    if not isinstance(key_id, str) or not KEY_ID_RE.match(key_id):
        raise ConfigError("pinned key ids must be short identifiers")
    if not isinstance(value, str):
        raise ConfigError(f"pinned key {key_id} must be a base64url string")
    try:
        raw = base64.urlsafe_b64decode(value + "=" * (-len(value) % 4))
    except (ValueError, TypeError) as exc:
        raise ConfigError(f"pinned key {key_id} is not base64url") from exc
    if len(raw) != 32:
        raise ConfigError(f"pinned key {key_id} is not an Ed25519 public key (32 bytes)")


def parse_config(doc: Any) -> HostConfig:
    if not isinstance(doc, dict):
        raise ConfigError("config must be a JSON object")
    env = doc.get("environment")
    if not isinstance(env, str) or not re.match(r"^[a-z][a-z0-9-]{0,31}$", env):
        raise ConfigError("environment must be a short lowercase name")
    lic = doc.get("license")
    if not isinstance(lic, dict):
        raise ConfigError("license section is required")
    base_url = _check_base_url(lic.get("base_url"))
    keys = lic.get("pinned_keys", {})
    if not isinstance(keys, dict):
        raise ConfigError("license.pinned_keys must be an object of key_id -> public key")
    for key_id, value in keys.items():
        _check_public_key(key_id, value)
    return HostConfig(environment=env, license_base_url=base_url, pinned_keys=dict(keys))


def load_config(path: Path) -> HostConfig:
    try:
        raw = path.read_bytes()
    except OSError as exc:
        raise ConfigError(f"cannot read config {path.name}: {exc.strerror}") from exc
    if len(raw) > MAX_CONFIG_BYTES:
        raise ConfigError("config file is too large")
    try:
        doc = json.loads(raw.decode("utf-8"))
    except (ValueError, UnicodeDecodeError) as exc:
        raise ConfigError("config is not valid UTF-8 JSON") from exc
    return parse_config(doc)
