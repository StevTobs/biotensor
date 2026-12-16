"""Runtime Free / Pro entitlements (BT-05.01.18 / .19) through the BT-03 License Client SDK.

- No configuration, no activation, or any licence problem → Runtime Free (FEATURE_MATRIX §3: free on any number
  of computers, no account). Free never stops working because of the licence server.
- A valid ``runtime-pro`` lease on this computer → Pro entitlements from the lease.
The lease is checked offline (signature with the pinned public keys); the server is contacted only by
``refresh()``/``activate()`` and only with licence data — never pictures, results or model files.
"""

from __future__ import annotations

import json
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from bt_license_client import LicenseClient, SecureStore
from bt_license_client.client import RUNTIME_FREE_ENTITLEMENTS

from biotensor_runtime import __version__
from biotensor_runtime.errors import RuntimeErrorCode, RuntimeFailure

PRODUCT = "vision-runtime"
FEATURE_TEXT = {
    "runtime.inference.multi_model": "running more than one model at a time",
    "runtime.api.enabled": "the REST API",
    "runtime.automation.enabled": "automation (streams that run by themselves)",
}


@dataclass
class RuntimeConfig:
    license_base_url: str = ""
    pinned_keys: dict[str, str] = field(default_factory=dict)  # licence server public keys
    trusted_package_keys: dict[str, str] = field(default_factory=dict)  # Forge signing keys this site trusts
    require_trusted_packages: bool = False

    @classmethod
    def load(cls, path: Path | None) -> RuntimeConfig:
        if path is None:
            return cls()
        try:
            data = json.loads(Path(path).read_text(encoding="utf-8"))
        except (OSError, ValueError):
            raise RuntimeFailure(RuntimeErrorCode.INVALID_REQUEST, "The configuration file could not be read.") from None
        lic = data.get("license", {}) or {}
        pk = data.get("packages", {}) or {}
        return cls(
            license_base_url=str(lic.get("base_url", "")),
            pinned_keys=dict(lic.get("pinned_keys", {}) or {}),
            trusted_package_keys=dict(pk.get("trusted_keys", {}) or {}),
            require_trusted_packages=bool(pk.get("require_trusted", False)),
        )


class Licensing:
    def __init__(self, config: RuntimeConfig, data_dir: Path, client: LicenseClient | None = None) -> None:
        self.client = client
        if client is None and config.license_base_url and config.pinned_keys:
            self.client = LicenseClient(
                base_url=config.license_base_url,
                product=PRODUCT,
                app_version=__version__,
                store=SecureStore(Path(data_dir) / "license" / "license.dat"),
                pinned_keys=config.pinned_keys,
                timeout=10.0,
            )

    def entitlements(self) -> dict[str, bool | int]:
        if self.client is None:
            return dict(RUNTIME_FREE_ENTITLEMENTS)
        try:
            return self.client.runtime_entitlements()
        except Exception:  # noqa: BLE001 - a broken store must not stop Runtime Free
            return dict(RUNTIME_FREE_ENTITLEMENTS)

    def edition(self) -> str:
        ents = self.entitlements()
        return "pro" if any(ents.get(k) for k in FEATURE_TEXT) else "free"

    def has(self, feature: str) -> bool:
        return bool(self.entitlements().get(feature))

    def require(self, feature: str) -> None:
        if not self.has(feature):
            raise RuntimeFailure(RuntimeErrorCode.NOT_ENTITLED, f"{FEATURE_TEXT.get(feature, feature)} needs Vision Runtime Pro.", 403)

    def summary(self) -> dict[str, Any]:
        st: dict[str, Any] = {
            "edition": self.edition(),
            "entitlements": self.entitlements(),
            "licensing_configured": self.client is not None,
        }
        if self.client is not None:
            s = self.client.status()
            st.update(state=s.state.name.lower(), reason=s.reason, expires_at=s.expires_at.isoformat() if s.expires_at else None)
        return st
