"""BIOTENSOR licence client for Vision Forge / Vision Runtime (BT-03.01.27–32; integration for BT-04 / BT-05).

The desktop application calls `status()` at start-up and before licensed actions, and `ensure_fresh()`
in the background. Everything that decides access is checked locally against the signed lease, so the
application works offline until the lease expires. The server is only needed to activate, refresh and
deactivate.

Limits that cannot be removed in software (see docs/ARCHITECTURE.md §Limitations):
- a revocation reaches an offline computer only when it next refreshes (at most `expires_at`);
- a user who modifies the application binary can skip these checks; signing protects the lease data,
  not the code that reads it.
"""
from __future__ import annotations

import enum
import secrets
import time
import uuid
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from typing import Any

import httpx
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

from .crypto import b64u, canonical_json, device_message, public_key_b64, trusted_keys, verify
from .fingerprint import collect_components, fingerprint
from .store import SecureStore, StoreError

CLOCK_TOLERANCE = timedelta(hours=24)  # matches server policy.CLOCK_TOLERANCE
UNLIMITED = -1

# Vision Runtime Free: no account, no activation, no expiry (BT-03.01.17 / FEATURE_MATRIX §3).
# Kept equal to the server catalog's "runtime-free" column by tests.
RUNTIME_FREE_ENTITLEMENTS: dict[str, bool | int] = {
    "runtime.inference.single_model": True,
    "runtime.inference.multi_model": False,
    "runtime.api.enabled": False,
    "runtime.automation.enabled": False,
}


class State(enum.Enum):
    NOT_ACTIVATED = "not_activated"
    ACTIVE = "active"            # lease valid, no refresh needed yet
    GRACE = "grace"              # refresh is due; still fully usable until the lease expires
    EXPIRED = "expired"          # lease or licence ended: Forge opens projects read-only (D-03)
    REVOKED = "revoked"          # server reported suspended / revoked / seat removed
    INVALID = "invalid"          # signature, key or device binding does not verify
    CLOCK_SUSPECT = "clock_suspect"  # system clock moved back; correct the clock or go online
    DEVICE_CHANGED = "device_changed"  # hardware changed; go online so the server can confirm

    @property
    def usable(self) -> bool:
        return self in (State.ACTIVE, State.GRACE)


@dataclass(frozen=True)
class LicenseStatus:
    state: State
    product: str | None = None
    edition: str | None = None
    entitlements: dict[str, bool | int] = field(default_factory=dict)
    refresh_after: datetime | None = None
    expires_at: datetime | None = None
    license_expires_at: datetime | None = None
    reason: str | None = None

    @property
    def read_only(self) -> bool:
        """D-03 proposal: after expiry the user can still open projects and earlier exports."""
        return self.state == State.EXPIRED

    def has(self, feature: str) -> bool:
        if not self.state.usable:
            return False
        value = self.entitlements.get(feature, False)
        return value is True or (not isinstance(value, bool) and value != 0)

    def limit(self, feature: str) -> int:
        """Integer limit; UNLIMITED (-1) means no limit, 0 means not allowed."""
        if not self.state.usable:
            return 0
        value = self.entitlements.get(feature, 0)
        return 0 if isinstance(value, bool) else int(value)


class LicenseError(Exception):
    """Server refused the request. `code` is the BT-LIC-xxxx code from the problem response."""

    def __init__(self, code: str, status: int, message: str):
        super().__init__(f"{code}: {message}")
        self.code, self.status, self.message = code, status, message


class NetworkError(Exception):
    """Server unreachable or unavailable. The application keeps working on the current lease."""


class WorkflowLimitError(Exception):
    def __init__(self, used: int, allowed: int):
        super().__init__(f"This workflow uses {used} AI nodes; your licence allows {allowed}")
        self.used, self.allowed = used, allowed


REVOKE_CODES = {"BT-LIC-4405", "BT-LIC-4412"}  # 4410 (expired) is not revocation: the lease already shows the end date
ENDED_CHECK_INTERVAL = timedelta(days=1)  # how often an ended licence asks whether it was renewed / extended
NON_AI_NODE_TYPES = frozenset({"input", "output"})


def count_ai_nodes(nodes: list[dict[str, Any]]) -> int:
    """Input and Output nodes are not AI processing nodes (FEATURE_MATRIX: Lite = 2 AI nodes)."""
    return sum(1 for n in nodes if str(n.get("kind", "")).lower() not in NON_AI_NODE_TYPES)


def _parse(ts: str | None) -> datetime | None:
    return datetime.fromisoformat(ts.replace("Z", "+00:00")) if ts else None


STORE_UNREADABLE = "store_unreadable"


class LicenseClient:
    def __init__(self, *, base_url: str, product: str, app_version: str, store: SecureStore,
                 pinned_keys: dict[str, str], http: httpx.Client | None = None,
                 clock: Callable[[], datetime] | None = None, components: dict[str, str] | None = None,
                 os_name: str = "", timeout: float = 15.0):
        if product not in ("vision-forge", "vision-runtime"):
            raise ValueError("product must be vision-forge or vision-runtime")
        if not pinned_keys:
            raise ValueError("at least one pinned public key is required")
        self.base_url = base_url.rstrip("/")
        self.product, self.app_version, self.os_name = product, app_version, os_name or _os_name()
        self.store, self.pinned_keys = store, dict(pinned_keys)
        self.http = http or httpx.Client(base_url=self.base_url, timeout=timeout)
        self.clock = clock or (lambda: datetime.now(UTC))
        self._components = components
        self._access_token: str | None = None
        self._recovery_key: Ed25519PrivateKey | None = None
        self._recovery_keys: list[dict[str, Any]] | None = None
        self._spare_key: Ed25519PrivateKey | None = None

    # ------------------------------------------------------------------ device identity

    @property
    def components(self) -> dict[str, str]:
        if self._components is None:
            self._components = collect_components()
        return self._components

    def _device_key(self) -> Ed25519PrivateKey:
        if self._recovery_key is not None:  # B-18: activating over a store that cannot be read
            return self._recovery_key
        data = self.store.load()
        pem = data.get("device_key")
        if pem:
            key = serialization.load_pem_private_key(pem.encode(), password=None)
            if isinstance(key, Ed25519PrivateKey):
                return key
        key = Ed25519PrivateKey.generate()
        pem = key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8,
                                serialization.NoEncryption()).decode()
        self.store.update(device_key=pem)
        return key

    def device_info(self, label: str | None = None) -> dict[str, Any]:
        info: dict[str, Any] = {"fingerprint": fingerprint(self.components), "public_key": public_key_b64(self._device_key()),
                                "components": self.components}
        if label:
            info["label"] = label[:100]
        return info

    # ------------------------------------------------------------------ HTTP

    def _request(self, method: str, path: str, *, json_body: Any = None, content: bytes | None = None,
                 headers: dict[str, str] | None = None, auth: bool = False) -> httpx.Response:
        hdrs = dict(headers or {})
        if auth:
            if not self._access_token:
                raise LicenseError("BT-LIC-1401", 401, "Sign in first")
            hdrs["Authorization"] = f"Bearer {self._access_token}"
        try:
            r = self.http.request(method, path, json=json_body, content=content, headers=hdrs)
        except httpx.TransportError as exc:  # DNS, refused, timeout, TLS
            raise NetworkError(f"Cannot reach the licence server: {type(exc).__name__}") from exc
        if r.status_code >= 500 or (r.status_code == 429 and not r.headers.get("content-type", "").startswith(
                "application/problem+json")):
            raise NetworkError(f"Licence server unavailable (HTTP {r.status_code})")
        if r.status_code >= 400:
            try:
                p = r.json()
                raise LicenseError(p.get("code", f"HTTP-{r.status_code}"), r.status_code, p.get("detail") or p.get("title", ""))
            except ValueError:
                raise LicenseError(f"HTTP-{r.status_code}", r.status_code, r.text[:200]) from None
        return r

    def _signed(self, method: str, path: str, body: bytes) -> httpx.Response:
        ts = str(int(self.clock().timestamp()))
        nonce = secrets.token_urlsafe(18)
        sig = self._device_key().sign(device_message(method, path, ts, nonce, body))
        return self._request(method, path, content=body, headers={
            "X-BT-Device-Signature": b64u(sig), "X-BT-Timestamp": ts, "X-BT-Nonce": nonce,
            "Content-Type": "application/json"})

    # ------------------------------------------------------------------ account

    def sign_in(self, email: str, password: str) -> None:
        r = self._request("POST", "/v1/auth/token", json_body={"email": email, "password": password})
        self._access_token = r.json()["access_token"]  # memory only: activation needs it once

    def start_trial(self) -> dict[str, Any]:
        return self._request("POST", "/v1/trials", auth=True).json()

    def licenses(self) -> list[dict[str, Any]]:
        return self._request("GET", "/v1/me/licenses", auth=True).json()

    # ------------------------------------------------------------------ lifecycle

    def activate(self, license_id: str, label: str | None = None) -> LicenseStatus:
        """Activate this computer. B-18: also when the store cannot be read (damaged, truncated, or encrypted for
        another Windows account): a new device key is made in memory, and the store is replaced only after the
        server issued a lease for that key and the lease verifies. A failed activation leaves the store as it was.
        """
        try:
            self.store.load()
        except StoreError as exc:
            return self._activate_over_damaged(license_id, label, str(exc))
        return self._activate(license_id, label)

    def _activate_over_damaged(self, license_id: str, label: str | None, error: str) -> LicenseStatus:
        # A retry in the same session (network down, file busy) uses the same new key: one computer, one seat.
        if self._spare_key is None:
            self._spare_key = Ed25519PrivateKey.generate()
        self._recovery_key = self._spare_key
        self._recovery_keys = None
        try:
            lease = self._activation_lease(license_id, label)
            reason = self._verify_lease(lease)
            if reason == "unknown signing key":
                self._recovery_keys = self._fetch_keys()
                reason = self._verify_lease(lease)
            if reason is not None:
                raise LicenseError("BT-LIC-1406", 0, f"Server lease rejected: {reason}")
            self.store.record_damage(error, self.clock().isoformat())
            pem = self._recovery_key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8,
                                                   serialization.NoEncryption()).decode()
            doc: dict[str, Any] = {"device_key": pem, "lease": lease, "high_water": lease["server_time"]}
            if self._recovery_keys:
                doc["published_keys"] = self._recovery_keys
            self.store.save(doc)  # atomic replace (temp file + os.replace): old or new, never half
            self._spare_key = None
        finally:
            self._recovery_key = None
            self._recovery_keys = None
        self._sync_keys()
        return self.status()

    def _activate(self, license_id: str, label: str | None) -> LicenseStatus:
        self._accept(self._activation_lease(license_id, label))
        self._sync_keys()
        return self.status()

    def _activation_lease(self, license_id: str, label: str | None) -> dict[str, Any]:
        body = {"license_id": license_id, "device": self.device_info(label),
                "app": {"product": self.product, "version": self.app_version, "os": self.os_name}}
        key = str(uuid.uuid4())
        for attempt in range(3):  # same Idempotency-Key on retry: a lost response cannot take two seats
            try:
                r = self._request("POST", "/v1/activations", json_body=body, headers={"Idempotency-Key": key}, auth=True)
                break
            except NetworkError:
                if attempt == 2:
                    raise
                time.sleep(0.5 * (attempt + 1))
        return r.json()["lease"]

    def refresh(self) -> LicenseStatus:
        lease = self.store.load().get("lease")
        if not lease:
            raise LicenseError("BT-LIC-0404", 404, "Not activated")
        path = f"/v1/activations/{lease['activation_id']}/lease"
        body = canonical_json({"lease_id": lease["lease_id"], "device_time": self.clock().isoformat(),
                               "app_version": self.app_version, "fingerprint": fingerprint(self.components),
                               "components": self.components})
        try:
            r = self._signed("POST", path, body)
        except LicenseError as exc:
            if exc.code in REVOKE_CODES:
                self.store.update(revoked=exc.code)
            raise
        self._sync_keys()
        self._accept(r.json()["lease"])
        return self.status()

    def check_now(self) -> LicenseStatus:
        """Ask the server now, even when no refresh is due ("Check License now" in the app).

        Picks up changes BIOTENSOR staff made before the next scheduled refresh: a trial extended, a licence
        renewed, suspended or revoked, or this computer's seat reset. Errors are raised to the caller; the
        lease on disk is kept on a network error, and a revoked licence or ended seat is recorded (refresh).
        """
        return self.refresh()

    def ensure_fresh(self) -> LicenseStatus:
        """Refresh when due; on network failure keep working on the current lease (Grace).

        After the licence end date the app still asks the server at most once a day, so a renewal or a trial
        extended by BIOTENSOR staff reaches the computer without reactivating.
        """
        st = self.status()
        now = self.clock()
        ended = st.state == State.EXPIRED and st.license_expires_at is not None and st.license_expires_at <= now
        if ended:
            last = _parse(self.store.load().get("ended_check_at"))
            if last is not None and now - last < ENDED_CHECK_INTERVAL:
                return st
            self.store.update(ended_check_at=now.isoformat())
        if ended or st.state in (State.GRACE, State.DEVICE_CHANGED, State.CLOCK_SUSPECT, State.EXPIRED):
            try:
                return self.refresh()
            except NetworkError:
                return self.status()
            except LicenseError:
                return self.status()
        return st

    def deactivate(self) -> None:
        """Free this computer's seat so the licence can be activated elsewhere (device transfer)."""
        lease = self.store.load().get("lease")
        if not lease:
            return
        self._signed("DELETE", f"/v1/activations/{lease['activation_id']}", b"")
        self.store.update(lease=None, revoked=None)

    # ------------------------------------------------------------------ local checks

    def _fetch_keys(self) -> list[dict[str, Any]] | None:
        try:
            return self._request("GET", "/v1/keys").json()["keys"]
        except (NetworkError, LicenseError):
            return None

    def _sync_keys(self) -> None:
        published = self._fetch_keys()
        if published is not None:
            self.store.update(published_keys=published)

    def _trusted(self) -> dict[str, str]:
        if self._recovery_key is not None:  # B-18: the unreadable store has no keys to offer
            return trusted_keys(self.pinned_keys, self._recovery_keys or [])
        return trusted_keys(self.pinned_keys, self.store.load().get("published_keys") or [])

    def check_update(self, current: str, *, channel: str = "stable", platform: str = "windows-x64"
                     ) -> dict[str, Any] | None:
        """Verified update offer (see updates.verify_update_manifest), or None when up to date.

        Raises NetworkError when offline and updates.UpdateRejected when the answer cannot be trusted."""
        from urllib.parse import urlencode

        from .updates import UpdateRejected, verify_update_manifest

        query = urlencode({"current": current, "channel": channel, "platform": platform})
        manifest = self._request("GET", f"/v1/updates/{self.product}?{query}").json()
        kwargs = {"product": self.product, "current": current, "platform": platform, "now": self.clock()}
        try:
            return verify_update_manifest(manifest, self._trusted(), **kwargs)
        except UpdateRejected as exc:
            if str(exc) != "unknown signing key":
                raise
            self._sync_keys()
            return verify_update_manifest(manifest, self._trusted(), **kwargs)

    def _verify_lease(self, lease: dict[str, Any]) -> str | None:
        """Returns None when valid, otherwise the reason."""
        keys = self._trusted()
        key = keys.get(lease.get("key_id", ""))
        if key is None:
            return "unknown signing key"
        body = {k: v for k, v in lease.items() if k != "signature"}
        try:
            message = canonical_json(body)
        except ValueError:
            return "malformed lease"
        if not verify(key, lease.get("signature", ""), message):
            return "signature does not verify"
        if lease.get("product") != self.product:
            return "lease is for another product"
        if lease.get("device", {}).get("public_key") != public_key_b64(self._device_key()):
            return "lease belongs to another computer"
        return None

    def _accept(self, lease: dict[str, Any]) -> None:
        reason = self._verify_lease(lease)
        if reason is not None and reason != "unknown signing key":
            raise LicenseError("BT-LIC-1406", 0, f"Server lease rejected: {reason}")
        if reason == "unknown signing key":
            self._sync_keys()
            if self._verify_lease(lease) is not None:
                raise LicenseError("BT-LIC-1406", 0, "Server lease is signed by an untrusted key")
        # The server's time is authoritative: it resets the high-water mark, so a clock that was once set
        # too far ahead does not lock the user out after it is corrected and the app goes online.
        self.store.update(lease=lease, revoked=None, high_water=lease["server_time"])

    def status(self) -> LicenseStatus:
        try:
            data = self.store.load()
        except StoreError as exc:
            # B-18: a fixed prefix the apps use to explain it (activate again; the file is replaced only then)
            return LicenseStatus(State.INVALID, reason=f"{STORE_UNREADABLE}: {exc}")
        lease = data.get("lease")
        if not lease:
            return LicenseStatus(State.NOT_ACTIVATED)
        reason = self._verify_lease(lease)
        common = {"product": lease.get("product"), "edition": lease.get("edition"),
                  "refresh_after": _parse(lease.get("refresh_after")), "expires_at": _parse(lease.get("expires_at")),
                  "license_expires_at": _parse(lease.get("license_expires_at"))}
        if reason:
            return LicenseStatus(State.INVALID, reason=reason, **common)
        if data.get("revoked"):
            return LicenseStatus(State.REVOKED, reason=data["revoked"], **common)
        now = self.clock()
        high = _parse(data.get("high_water"))
        issued = _parse(lease["issued_at"])
        if now < issued - CLOCK_TOLERANCE or (high and now < high - CLOCK_TOLERANCE):
            return LicenseStatus(State.CLOCK_SUSPECT, reason="system clock is earlier than a time already seen",
                                 **common)
        if high is None or now > high:
            self.store.update(high_water=now.isoformat())
        if lease["device"]["fingerprint"] != fingerprint(self.components):
            return LicenseStatus(State.DEVICE_CHANGED, reason="hardware changed since the lease was issued", **common)
        ents = dict(lease["entitlements"])
        if now >= common["expires_at"]:
            ended = common["license_expires_at"] is not None and now >= common["license_expires_at"]
            return LicenseStatus(State.EXPIRED, entitlements=ents,
                                 reason="licence ended" if ended else "lease expired: connect to refresh", **common)
        state = State.GRACE if now >= common["refresh_after"] else State.ACTIVE
        return LicenseStatus(state, entitlements=ents, **common)

    # ------------------------------------------------------------------ convenience for the applications

    def check_workflow(self, nodes: list[dict[str, Any]], status: LicenseStatus | None = None) -> None:
        """Raise WorkflowLimitError if the workflow uses more AI nodes than the licence allows."""
        st = status or self.status()
        if not st.has("forge.workflow.enabled"):
            raise WorkflowLimitError(count_ai_nodes(nodes), 0)
        allowed = st.limit("forge.workflow.max_ai_nodes")
        used = count_ai_nodes(nodes)
        if allowed != UNLIMITED and used > allowed:
            raise WorkflowLimitError(used, allowed)

    def runtime_entitlements(self) -> dict[str, bool | int]:
        """Vision Runtime: a valid Runtime Pro lease, otherwise the free set. Never depends on Forge's lease."""
        if self.product != "vision-runtime":
            raise ValueError("runtime_entitlements is for the vision-runtime product")
        st = self.status()
        if st.state.usable and st.edition == "runtime-pro":
            return {**RUNTIME_FREE_ENTITLEMENTS, **st.entitlements}
        return dict(RUNTIME_FREE_ENTITLEMENTS)


def _os_name() -> str:
    import platform

    return f"{platform.system()} {platform.release()}"[:60]
