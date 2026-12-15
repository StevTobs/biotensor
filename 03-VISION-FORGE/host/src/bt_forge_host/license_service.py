"""Licensing for Vision Forge through the BT-03 Client SDK (BT-04.01.02 Login / Activation).

Access decisions use only `LicenseStatus.has()` / `.limit()` from the SDK: the UI receives their results,
never a rule based on the edition name. The edition is passed on for display only.

Nothing from a customer's projects, datasets or images is sent: the SDK talks to the License Server only
about the account, the licence and this computer's hashed hardware identity.
"""
from __future__ import annotations

import platform
import re
from collections.abc import Callable
from datetime import datetime
from typing import Any

from bt_license_client import (
    LicenseClient,
    LicenseError,
    LicenseStatus,
    NetworkError,
    State,
    StoreError,
    WorkflowLimitError,
    count_ai_nodes,
)

from .config import HostConfig
from .rpc import INVALID_PARAMS, RpcError, app_error

PRODUCT = "vision-forge"
EMAIL_RE = re.compile(r"^[^@\s]{1,64}@[^@\s]{1,190}$")
UUID_RE = re.compile(r"^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$")
MAX_WORKFLOW_NODES = 1000

# Engine-side codes (prefix ENG, 1xxx = licensing in the engine host)
NETWORK_UNAVAILABLE = "BT-ENG-1001"
NOT_CONFIGURED = "BT-ENG-1002"
WORKFLOW_LIMIT = "BT-ENG-1003"
STORE_DAMAGED = "BT-ENG-1004"
UPDATE_REJECTED = "BT-ENG-1005"  # the update offer failed verification (signature, expiry, downgrade...)
UPDATE_FIELDS = ("version", "channel", "released_at", "release_notes", "min_supported_version", "download_page",
                 "mandatory", "files")

# Fields of /v1/me/licenses passed to the UI (display + choosing which licence to activate).
LICENSE_FIELDS = ("license_id", "product", "edition", "term", "status", "seats", "seats_used", "starts_at",
                  "expires_at", "organization")


def _iso(dt: datetime | None) -> str | None:
    return dt.isoformat() if dt else None


def _bad(message: str) -> RpcError:
    return RpcError(INVALID_PARAMS, message)


def default_device_label() -> str:
    name = platform.node().strip()
    return (name or "Vision Forge workstation")[:100]


class LicenseService:
    def __init__(self, config: HostConfig, client_factory: Callable[[], LicenseClient] | None,
                 app_version: str = "0.0.0", platform: str = "windows-x64"):
        """client_factory is None when the build has no pinned public key (NOT_CONFIGURED)."""
        self.config = config
        self.app_version, self.platform = app_version, platform
        self._factory = client_factory
        self._client: LicenseClient | None = None
        self._signed_in = False

    # ------------------------------------------------------------------ helpers

    @property
    def client(self) -> LicenseClient:
        if self._factory is None:
            raise app_error(NOT_CONFIGURED, "this build has no pinned licence signing key")
        if self._client is None:
            self._client = self._factory()
        return self._client

    def _call(self, fn: Callable[[], Any]) -> Any:
        try:
            return fn()
        except WorkflowLimitError as exc:
            raise app_error(WORKFLOW_LIMIT, str(exc), used=exc.used, allowed=exc.allowed) from None
        except NetworkError:
            raise app_error(NETWORK_UNAVAILABLE, "licence server is unreachable") from None
        except LicenseError as exc:
            if exc.code == "BT-LIC-1401":
                self._signed_in = False
            raise app_error(exc.code, exc.message, status=exc.status) from None
        except StoreError:
            raise app_error(STORE_DAMAGED, "licence data on this computer is damaged") from None

    def dto(self, st: LicenseStatus) -> dict[str, Any]:
        features: dict[str, bool] = {}
        limits: dict[str, int] = {}
        for key, value in sorted(st.entitlements.items()):
            if isinstance(value, bool):
                features[key] = st.has(key)
            else:
                limits[key] = st.limit(key)
        return {
            "configured": True,
            "state": st.state.value,
            "usable": st.state.usable,
            "read_only": st.read_only,
            "edition": st.edition,  # display only
            "features": features,
            "limits": limits,
            "refresh_after": _iso(st.refresh_after),
            "expires_at": _iso(st.expires_at),
            "license_expires_at": _iso(st.license_expires_at),
            "reason": st.reason,
            "signed_in": self._signed_in,
        }

    def _not_configured(self) -> dict[str, Any]:
        return {"configured": False, "state": State.NOT_ACTIVATED.value, "usable": False, "read_only": False,
                "edition": None, "features": {}, "limits": {}, "refresh_after": None, "expires_at": None,
                "license_expires_at": None, "reason": "no pinned licence signing key in this build",
                "signed_in": False}

    def current_status(self) -> LicenseStatus | None:
        """Status for other engine services (local check, works offline); None when not configured."""
        if self._factory is None:
            return None
        return self._call(self.client.status)

    # ------------------------------------------------------------------ RPC methods

    def status(self, _params: dict[str, Any]) -> dict[str, Any]:
        """Local check only: works offline."""
        if self._factory is None:
            return self._not_configured()
        return self.dto(self._call(self.client.status))

    def refresh(self, _params: dict[str, Any]) -> dict[str, Any]:
        """Refresh when due; a network failure keeps the current lease (SDK ensure_fresh)."""
        if self._factory is None:
            return self._not_configured()
        return self.dto(self._call(self.client.ensure_fresh))

    def sign_in(self, params: dict[str, Any]) -> dict[str, Any]:
        email, password = params.get("email"), params.get("password")
        if not isinstance(email, str) or not EMAIL_RE.match(email.strip()):
            raise _bad("email is not valid")
        if not isinstance(password, str) or not 1 <= len(password) <= 1024:
            raise _bad("password is required")
        client = self.client
        self._call(lambda: client.sign_in(email.strip(), password))
        self._signed_in = True
        return {"licenses": self._licenses()}

    def _licenses(self) -> list[dict[str, Any]]:
        rows = self._call(self.client.licenses)
        return [{k: row.get(k) for k in LICENSE_FIELDS} for row in rows if row.get("product") == PRODUCT]

    def licenses(self, _params: dict[str, Any]) -> dict[str, Any]:
        return {"licenses": self._licenses()}

    def sign_out(self, _params: dict[str, Any]) -> dict[str, Any]:
        """Forget the access token (memory only). The activation and lease stay on this computer."""
        self._client = None  # a new SDK client has no token; it reads the same store
        self._signed_in = False
        return {"signed_in": False}

    def _label(self, params: dict[str, Any]) -> str:
        label = params.get("label")
        if label is None:
            return default_device_label()
        if not isinstance(label, str) or not label.strip():
            raise _bad("label must be a non-empty string")
        return label.strip()[:100]

    def activate(self, params: dict[str, Any]) -> dict[str, Any]:
        license_id = params.get("license_id")
        if not isinstance(license_id, str) or not UUID_RE.match(license_id):
            raise _bad("license_id must be a UUID")
        label = self._label(params)
        client = self.client
        return self.dto(self._call(lambda: client.activate(license_id, label=label)))

    def start_trial(self, params: dict[str, Any]) -> dict[str, Any]:
        """Lite trial: the server creates it once per organisation; it starts at this first activation."""
        label = self._label(params)
        client = self.client
        lic = self._call(client.start_trial)
        return self.dto(self._call(lambda: client.activate(lic["license_id"], label=label)))

    def deactivate(self, _params: dict[str, Any]) -> dict[str, Any]:
        """Free this computer's seat (device transfer). Needs the server; nothing changes when offline."""
        client = self.client
        self._call(client.deactivate)
        return self.dto(self._call(client.status))

    def check_workflow(self, params: dict[str, Any]) -> dict[str, Any]:
        nodes = params.get("nodes")
        if not isinstance(nodes, list) or len(nodes) > MAX_WORKFLOW_NODES or not all(
                isinstance(n, dict) and isinstance(n.get("kind"), str) for n in nodes):
            raise _bad("nodes must be a list of objects with a string kind")
        client = self.client
        st = self._call(client.status)
        self._call(lambda: client.check_workflow(nodes, st))
        return {"ok": True, "used": count_ai_nodes(nodes), "allowed": st.limit("forge.workflow.max_ai_nodes")}

    def check_update(self, params: dict[str, Any]) -> dict[str, Any]:
        """BT-06.03.10 / 06.03.11: ask the Update Server for a newer version and accept the answer only after the
        SDK has verified its signature, expiry and that it is not a downgrade. Nothing about projects is sent."""
        channel = params.get("channel", "stable")
        if channel not in ("stable", "beta"):
            raise _bad("channel must be stable or beta")
        from bt_license_client.updates import UpdateRejected

        try:
            latest = self._call(lambda: self.client.check_update(self.app_version, channel=channel,
                                                                 platform=self.platform))
        except UpdateRejected as exc:
            raise app_error(UPDATE_REJECTED, f"the update offer was rejected: {exc}") from None
        if latest is None:
            return {"update_available": False, "current_version": self.app_version, "latest": None}
        return {"update_available": True, "current_version": self.app_version,
                "latest": {k: latest.get(k) for k in UPDATE_FIELDS}}

    def handlers(self) -> dict[str, Callable[[dict[str, Any]], Any]]:
        return {
            "license.checkUpdate": self.check_update,
            "license.status": self.status,
            "license.refresh": self.refresh,
            "license.signIn": self.sign_in,
            "license.licenses": self.licenses,
            "license.signOut": self.sign_out,
            "license.activate": self.activate,
            "license.startTrial": self.start_trial,
            "license.deactivate": self.deactivate,
            "license.checkWorkflow": self.check_workflow,
        }
