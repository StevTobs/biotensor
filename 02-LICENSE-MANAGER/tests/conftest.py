"""Shared fixtures. All data here is synthetic test data (example.com addresses, generated keys)."""
from __future__ import annotations

import base64
import hashlib
import json
import os
import re
import secrets
import time
import uuid
from dataclasses import dataclass, field
from datetime import timedelta
from pathlib import Path
from typing import Any

import pytest
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat
from fastapi.testclient import TestClient
from sqlalchemy import select

from bt_license_server import keys, migrate
from bt_license_server.app import create_app
from bt_license_server.config import Settings
from bt_license_server.context import AppContext
from bt_license_server.db import Database
from bt_license_server.models import EmailOutbox, StaffRole, User
from bt_license_server.security import hash_password, new_totp_secret, totp_now
from bt_license_server.services.licensing import device_message

PASSWORD = "correct-horse-battery"  # test-only value


def b64u(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


def postgres_url() -> str | None:
    return os.environ.get("BT_LICENSE_TEST_POSTGRES_URL")


def reset_postgres(url: str) -> None:
    """Empty the shared PostgreSQL test database. Dropping the schema (not `alembic downgrade base`) because some
    downgrades refuse on purpose while data would be lost, e.g. 0007 with an Education licence (DECISION_REQUIRED G-6)."""
    from sqlalchemy import create_engine, text

    engine = create_engine(url)
    try:
        with engine.begin() as conn:
            conn.execute(text("DROP SCHEMA public CASCADE"))
            conn.execute(text("CREATE SCHEMA public"))
    finally:
        engine.dispose()


def make_ctx(tmp_path: Path, url: str | None = None, **overrides: Any) -> AppContext:
    url = url or f"sqlite:///{(tmp_path / 'test.db').as_posix()}"
    settings = Settings(env="test", database_url=url, keys_dir=tmp_path / "keys", cookie_secure=False,
                        download_internal_path="/_protected_downloads", admin_static_dir=None,
                        design_system_dir=None, **overrides)
    if not url.startswith("sqlite"):
        reset_postgres(url)  # shared PostgreSQL test database: start every test from an empty schema
    migrate.upgrade(url)
    ctx = AppContext(settings=settings, db=Database(url))
    keys.init_data_key(ctx)
    with ctx.db.session() as s:
        keys.init_lease_key(ctx, s)
    return ctx


def backend_url() -> str | None:
    """BT_LICENSE_TEST_BACKEND=postgres runs the whole suite on PostgreSQL (CI does both)."""
    if os.environ.get("BT_LICENSE_TEST_BACKEND") == "postgres":
        url = postgres_url()
        if not url:
            raise RuntimeError("BT_LICENSE_TEST_BACKEND=postgres needs BT_LICENSE_TEST_POSTGRES_URL")
        return url
    return None


@pytest.fixture
def ctx(tmp_path: Path) -> AppContext:
    c = make_ctx(tmp_path, backend_url())
    yield c
    c.db.engine.dispose()


@pytest.fixture
def sample_release(ctx: AppContext, tmp_path: Path) -> dict[str, str]:
    """A SAMPLE release (test data only, no installer exists) so download tests have something to link to."""
    release = {"product": "vision-forge", "version": "0.1.0", "released_at": "2026-12-01", "platforms": ["windows-x64"],
               "files": [{"platform": "windows-x64", "name": "Sample-Setup-0.1.0.exe", "size": 4, "sha256": "0" * 64}]}
    path = tmp_path / "releases.sample.json"
    path.write_text(json.dumps({"version": 1, "releases": [release]}), encoding="utf-8")
    object.__setattr__(ctx.settings, "releases_file", path)
    return release


@pytest.fixture
def client(ctx: AppContext) -> TestClient:
    with TestClient(create_app(ctx=ctx), raise_server_exceptions=False) as c:
        yield c


@dataclass
class Device:
    """A simulated computer: its own Ed25519 key and hardware component hashes."""

    key: Ed25519PrivateKey = field(default_factory=Ed25519PrivateKey.generate)
    components: dict[str, str] = field(default_factory=lambda: {
        n: hashlib.sha256(secrets.token_bytes(16)).hexdigest() for n in ("cpu", "board", "disk", "os")})
    label: str = "Test PC (sample)"

    @property
    def public_key(self) -> str:
        return b64u(self.key.public_key().public_bytes(Encoding.Raw, PublicFormat.Raw))

    @property
    def fingerprint(self) -> str:
        return hashlib.sha256(json.dumps(self.components, sort_keys=True).encode()).hexdigest()

    def as_json(self) -> dict[str, Any]:
        return {"fingerprint": self.fingerprint, "public_key": self.public_key, "label": self.label,
                "components": self.components}

    def signed_headers(self, method: str, path: str, body: bytes, ts: int | None = None,
                       nonce: str | None = None) -> dict[str, str]:
        ts_s = str(int(time.time()) if ts is None else ts)
        nonce = nonce or secrets.token_urlsafe(18)
        sig = self.key.sign(device_message(method, path, ts_s, nonce, body))
        return {"X-BT-Device-Signature": b64u(sig), "X-BT-Timestamp": ts_s, "X-BT-Nonce": nonce,
                "Content-Type": "application/json"}


class Api:
    """Thin helper over TestClient for readable scenario tests."""

    def __init__(self, client: TestClient, ctx: AppContext):
        self.c, self.ctx = client, ctx

    # accounts
    def outbox_token(self, email: str) -> str:
        with self.ctx.db.session() as s:
            body = s.execute(select(EmailOutbox.body).where(EmailOutbox.to_addr == email)
                             .order_by(EmailOutbox.id.desc())).scalars().first()
        return re.search(r"token=([A-Za-z0-9_-]+)", body).group(1)

    def register(self, email: str | None = None, verify: bool = True, organization: str = "Sample Org") -> str:
        email = email or f"user-{uuid.uuid4().hex[:8]}@example.com"
        r = self.c.post("/v1/accounts", json={"email": email, "password": PASSWORD, "name": "Sample User",
                                              "organization": organization, "accept_terms_version": "2026-12"})
        assert r.status_code == 202, r.text
        if verify:
            r = self.c.post("/v1/accounts/verify-email", json={"token": self.outbox_token(email)})
            assert r.status_code == 204, r.text
        return email

    def login(self, email: str, password: str = PASSWORD) -> dict[str, str]:
        r = self.c.post("/v1/auth/token", json={"email": email, "password": password})
        assert r.status_code == 200, r.text
        return {"Authorization": f"Bearer {r.json()['access_token']}"}

    def user(self) -> tuple[str, dict[str, str]]:
        email = self.register()
        return email, self.login(email)

    def trial(self, auth: dict[str, str]) -> dict[str, Any]:
        r = self.c.post("/v1/trials", headers=auth)
        assert r.status_code == 201, r.text
        return r.json()

    def activate(self, auth: dict[str, str], license_id: str, device: Device, product: str = "vision-forge",
                 key: str | None = None):
        return self.c.post("/v1/activations", headers={**auth, "Idempotency-Key": key or str(uuid.uuid4())},
                           json={"license_id": license_id, "device": device.as_json(),
                                 "app": {"product": product, "version": "0.1.0", "os": "Windows 11 (test)"}})

    def refresh(self, activation_id: str, lease_id: str, device: Device, device_time: str | None = None,
                ts: int | None = None, nonce: str | None = None, body_override: bytes | None = None):
        path = f"/v1/activations/{activation_id}/lease"
        now = self.ctx.now()
        body = body_override or json.dumps({
            "lease_id": lease_id, "device_time": device_time or now.isoformat(), "app_version": "0.1.1",
            "fingerprint": device.fingerprint, "components": device.components}).encode()
        ts = int(now.timestamp()) if ts is None else ts
        return self.c.post(path, content=body, headers=device.signed_headers("POST", path, body, ts=ts, nonce=nonce))

    def deactivate_signed(self, activation_id: str, device: Device):
        path = f"/v1/activations/{activation_id}"
        return self.c.delete(path, headers=device.signed_headers("DELETE", path, b"", ts=int(self.ctx.now().timestamp())))

    # staff
    def staff(self, role: str = "bt_admin") -> tuple[str, str]:
        email = f"staff-{uuid.uuid4().hex[:6]}@example.com"
        secret = new_totp_secret()
        with self.ctx.db.session() as s:
            u = User(email=email, password_hash=hash_password(PASSWORD), name="Sample Staff",
                     accepted_terms_version="staff", email_verified_at=self.ctx.now(),
                     mfa_secret_enc=self.ctx.cipher.encrypt(secret))
            s.add(u)
            s.flush()
            s.add(StaffRole(user_id=u.id, role=role))
        return email, secret

    def admin_login(self, role: str = "bt_admin") -> dict[str, str]:
        email, secret = self.staff(role)
        r = self.c.post("/v1/admin/session", json={"email": email, "password": PASSWORD,
                                                   "totp": totp_now(secret, self.ctx.now().timestamp())})
        assert r.status_code == 200, r.text
        return {"X-CSRF-Token": r.json()["csrf_token"]}

    def set_trial_days(self, license_id: str, days: int) -> None:
        """Test shortcut for what bt_admin does with PATCH /admin/licenses/{id} {trial_days}."""
        from bt_license_server.models import License
        with self.ctx.db.session() as s:
            s.get(License, uuid.UUID(license_id)).trial_days = days

    def org_id(self, auth: dict[str, str]) -> str:
        return self.c.get("/v1/me", headers=auth).json()["organizations"][0]

    def travel(self, days: float) -> None:
        self.ctx.clock.offset += timedelta(days=days)


@pytest.fixture
def api(client: TestClient, ctx: AppContext) -> Api:
    return Api(client, ctx)
