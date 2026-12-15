"""Fixtures: the real BT-03 License Server app in-process (TestClient), synthetic data only.

Accounts use example.com addresses and a test-only password; signing keys are generated per test.
"""
from __future__ import annotations

import hashlib
import re
import secrets
import uuid
from collections.abc import Callable, Iterator
from datetime import timedelta
from pathlib import Path

import httpx
import pytest
from bt_license_client import LicenseClient, MemoryStore
from bt_license_server import keys, migrate
from bt_license_server.app import create_app
from bt_license_server.config import Settings
from bt_license_server.context import AppContext
from bt_license_server.db import Database
from bt_license_server.models import EmailOutbox
from fastapi.testclient import TestClient
from sqlalchemy import select

from bt_forge_host.config import HostConfig
from bt_forge_host.license_service import PRODUCT, LicenseService

PASSWORD = "correct-horse-battery"  # noqa: S105 - test-only value


@pytest.fixture
def ctx(tmp_path: Path) -> Iterator[AppContext]:
    url = f"sqlite:///{(tmp_path / 'license.db').as_posix()}"
    settings = Settings(env="test", database_url=url, keys_dir=tmp_path / "keys", cookie_secure=False,
                        download_base_url="https://downloads.example.invalid", admin_static_dir=None,
                        design_system_dir=None)
    migrate.upgrade(url)
    c = AppContext(settings=settings, db=Database(url))
    keys.init_data_key(c)
    with c.db.session() as s:
        keys.init_lease_key(c, s)
    yield c
    c.db.engine.dispose()


@pytest.fixture
def server(ctx: AppContext) -> Iterator[TestClient]:
    with TestClient(create_app(ctx=ctx), raise_server_exceptions=False) as c:
        yield c


@pytest.fixture
def pinned(ctx: AppContext) -> dict[str, str]:
    with ctx.db.session() as s:
        k = keys.active_key(s)
        return {k.key_id: k.public_key}


class Offline(httpx.BaseTransport):
    def handle_request(self, request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("network is down (simulated)")


class Down(httpx.BaseTransport):
    def handle_request(self, request: httpx.Request) -> httpx.Response:
        return httpx.Response(503, json={"code": "BT-LIC-5503", "title": "unavailable"})


class Recorder(httpx.BaseTransport):
    """Passes requests to the in-process server and keeps what was sent (privacy checks)."""

    def __init__(self, server: TestClient):
        self.server, self.requests = server, []

    def handle_request(self, request: httpx.Request) -> httpx.Response:
        body = request.read()
        self.requests.append((request.method, request.url.path, body))
        r = self.server.request(request.method, request.url.raw_path.decode("ascii"), content=body,
                                headers={k: v for k, v in request.headers.items() if k.lower() != "host"})
        return httpx.Response(r.status_code, headers=r.headers, content=r.content)


class Computer:
    """One simulated workstation: its own store, hardware hashes, clock offset and network state."""

    def __init__(self, ctx: AppContext, server: TestClient, pinned: dict[str, str]):
        self.ctx, self.pinned = ctx, pinned
        self.store = MemoryStore()
        self.components = {n: hashlib.sha256(secrets.token_bytes(8)).hexdigest()
                           for n in ("machine", "cpu", "mac", "os")}
        self.clock_offset = timedelta(0)
        self.recorder = Recorder(server)
        self.network: httpx.BaseTransport = self.recorder

    def clock(self):
        return self.ctx.now() + self.clock_offset

    def factory(self) -> Callable[[], LicenseClient]:
        def make() -> LicenseClient:
            http = httpx.Client(base_url="http://testserver", transport=_Switch(self))
            return LicenseClient(base_url="http://testserver", product=PRODUCT, app_version="0.1.0",
                                 store=self.store, pinned_keys=self.pinned, http=http, clock=self.clock,
                                 components=self.components, os_name="Test OS")
        return make

    def service(self) -> LicenseService:
        cfg = HostConfig(environment="test", license_base_url="http://127.0.0.1:1", pinned_keys=self.pinned)
        return LicenseService(cfg, self.factory())


class _Switch(httpx.BaseTransport):
    """Lets a test cut the network of a computer after its client was created."""

    def __init__(self, computer: Computer):
        self.computer = computer

    def handle_request(self, request: httpx.Request) -> httpx.Response:
        return self.computer.network.handle_request(request)


class Accounts:
    def __init__(self, ctx: AppContext, server: TestClient):
        self.ctx, self.c = ctx, server

    def _token(self, email: str) -> str:
        with self.ctx.db.session() as s:
            body = s.execute(select(EmailOutbox.body).where(EmailOutbox.to_addr == email)
                             .order_by(EmailOutbox.id.desc())).scalars().first()
        m = re.search(r"token=([A-Za-z0-9_-]+)", body or "")
        assert m, "verification mail not found"
        return m.group(1)

    def register(self, verify: bool = True) -> str:
        email = f"user-{uuid.uuid4().hex[:8]}@example.com"
        r = self.c.post("/v1/accounts", json={"email": email, "password": PASSWORD, "name": "Sample User",
                                              "organization": "Sample Org", "accept_terms_version": "2026-12"})
        assert r.status_code == 202, r.text
        if verify:
            r = self.c.post("/v1/accounts/verify-email", json={"token": self._token(email)})
            assert r.status_code == 204, r.text
        return email


@pytest.fixture
def accounts(ctx: AppContext, server: TestClient) -> Accounts:
    return Accounts(ctx, server)


@pytest.fixture
def computer(ctx: AppContext, server: TestClient, pinned: dict[str, str]) -> Callable[[], Computer]:
    return lambda: Computer(ctx, server, pinned)


def travel(ctx: AppContext, days: float) -> None:
    ctx.clock.offset += timedelta(days=days)
