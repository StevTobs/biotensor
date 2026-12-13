"""End to end: real server process + operator CLI + Test Client CLI (BT-03.01.48, scenarios 1, 4, 10, 11, 16, 17, 20)."""
from __future__ import annotations

import json
import os
import re
import socket
import sqlite3
import subprocess
import sys
import time
from pathlib import Path
from urllib.parse import parse_qs, urlparse

import httpx
import pytest

from bt_license_server.security import totp_now

pytestmark = pytest.mark.e2e
PASSWORD = "e2e-sample-password"  # test-only value


def free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


class Env:
    def __init__(self, tmp: Path):
        self.tmp = tmp
        self.port = free_port()
        self.url = f"http://127.0.0.1:{self.port}"
        self.db = tmp / "e2e.db"
        self.env = {**os.environ, "BT_LICENSE_ENV": "local", "BT_LICENSE_DATABASE_URL": f"sqlite:///{self.db.as_posix()}",
                    "BT_LICENSE_KEYS_DIR": str(tmp / "keys"), "BT_LICENSE_PUBLIC_BASE_URL": self.url,
                    "BT_LICENSE_COOKIE_SECURE": "false", "PYTHONUTF8": "1"}
        self.proc: subprocess.Popen | None = None
        self.log = tmp / "server.log"

    def run(self, module: str, *args: str, extra_env: dict[str, str] | None = None) -> subprocess.CompletedProcess:
        return subprocess.run([sys.executable, "-m", module, *args], env={**self.env, **(extra_env or {})},
                              capture_output=True, text=True, timeout=60, cwd=self.tmp, check=False)

    def admin(self, *args: str, **kw) -> subprocess.CompletedProcess:
        r = self.run("bt_license_server.cli", *args, **kw)
        assert r.returncode == 0, r.stderr
        return r

    def tc(self, *args: str, store: str = "forge.json", product: str = "vision-forge") -> subprocess.CompletedProcess:
        return self.run("bt_license_test_client.cli", "--server", self.url, "--product", product, "--store",
                        str(self.tmp / store), "--trust-server-keys", *args,
                        extra_env={"BT_TEST_CLIENT_PASSWORD": PASSWORD})

    def start(self) -> None:
        self.proc = subprocess.Popen(
            [sys.executable, "-m", "uvicorn", "bt_license_server.app:create_app", "--factory", "--host", "127.0.0.1",
             "--port", str(self.port), "--no-access-log"], env=self.env, cwd=self.tmp,
            stdout=subprocess.DEVNULL, stderr=self.log.open("ab"))
        deadline = time.time() + 30
        while time.time() < deadline:
            try:
                if httpx.get(f"{self.url}/readyz", timeout=1).status_code == 200:
                    return
            except httpx.TransportError:
                pass
            time.sleep(0.2)
        self.stop()
        raise RuntimeError("server did not start")

    def stop(self) -> None:
        if self.proc:
            self.proc.terminate()
            try:
                self.proc.wait(timeout=10)
            except subprocess.TimeoutExpired:
                self.proc.kill()
            self.proc = None

    def register(self, email: str) -> None:
        r = httpx.post(f"{self.url}/v1/accounts", json={"email": email, "password": PASSWORD, "name": "E2E Sample",
                                                        "organization": "E2E Sample Org", "accept_terms_version": "e2e"})
        assert r.status_code == 202
        with sqlite3.connect(self.db) as con:  # local outbox instead of real email
            body = con.execute("SELECT body FROM email_outbox WHERE to_addr = ? ORDER BY id DESC", (email,)).fetchone()[0]
        token = re.search(r"token=([A-Za-z0-9_-]+)", body).group(1)
        assert httpx.post(f"{self.url}/v1/accounts/verify-email", json={"token": token}).status_code == 204


@pytest.fixture
def e2e(tmp_path):
    env = Env(tmp_path)
    env.admin("migrate")
    out = env.admin("keys", "init").stdout
    assert "lease key: created" in out
    yield env
    env.stop()


def test_full_lifecycle_through_real_processes(e2e):
    staff = e2e.admin("create-staff", "--email", "ops@example.com", "--name", "Sample Ops", "--role", "bt_admin",
                      extra_env={"BT_LICENSE_NEW_STAFF_PASSWORD": PASSWORD}).stdout
    secret = parse_qs(urlparse(re.search(r"otpauth://\S+", staff).group(0)).query)["secret"][0]
    e2e.start()

    # Forge Lite trial on this "computer"
    e2e.register("alice@example.com")
    r = e2e.tc("trial", "--email", "alice@example.com")
    assert r.returncode == 0, r.stderr
    st = json.loads(r.stdout)
    assert st["state"] == "active" and st["edition"] == "lite"
    assert st["entitlements"]["forge.workflow.max_ai_nodes"] == 2

    # scenario 16: 2 AI nodes allowed, 3 refused
    r = e2e.tc("workflow", "--ai-nodes", "2")
    assert r.returncode == 0, (r.stdout, e2e.tc("status").stdout)  # status shows the reason if the lease is not usable
    r = e2e.tc("workflow", "--ai-nodes", "3")
    assert r.returncode == 2 and json.loads(r.stdout) == {"allowed": False, "used": 3, "limit": 2}

    # scenario 17: Runtime Free with no account
    r = e2e.tc("runtime", store="runtime.json", product="vision-runtime")
    assert r.returncode == 0 and json.loads(r.stdout)["edition"] == "runtime-free"

    # scenario 20: restart the server, monthly validation still works
    e2e.stop()
    e2e.start()
    assert e2e.tc("refresh").returncode == 0

    # scenarios 10 / 11: server down -> the app keeps working on its lease; explicit refresh reports network
    e2e.stop()
    assert e2e.tc("ensure").returncode == 0
    r = e2e.tc("refresh")
    assert r.returncode == 3 and json.loads(r.stderr)["error"] == "network"
    e2e.start()

    # scenario 4: admin revokes in the dashboard API; the client learns it at the next refresh
    with httpx.Client(base_url=e2e.url) as admin:
        r = admin.post("/v1/admin/session", json={"email": "ops@example.com", "password": PASSWORD,
                                                  "totp": totp_now(secret)})
        assert r.status_code == 200, r.text
        csrf = r.json()["csrf_token"]
        lic = admin.get("/v1/admin/licenses", params={"q": "E2E Sample Org"}).json()["items"][0]
        r = admin.patch(f"/v1/admin/licenses/{lic['license_id']}", headers={"X-CSRF-Token": csrf},
                        json={"status": "revoked", "reason": "e2e sample"})
        assert r.status_code == 200
    r = e2e.tc("refresh")
    assert r.returncode == 2 and json.loads(r.stderr)["error"] == "BT-LIC-4405"
    r = e2e.tc("status")
    assert r.returncode == 2 and json.loads(r.stdout)["state"] == "revoked"


def test_transfer_between_two_simulated_computers(e2e):
    e2e.start()
    e2e.register("bob@example.com")
    assert e2e.tc("trial", "--email", "bob@example.com", store="pc1.json").returncode == 0
    r = e2e.tc("activate", "--email", "bob@example.com", store="pc2.json")
    # pc2 has a different device key; the computer fingerprint is the same machine in this test,
    # so the seat is still taken by pc1's key
    assert r.returncode == 2 and json.loads(r.stderr)["error"] in ("BT-LIC-4409", "BT-LIC-4403")
    assert e2e.tc("deactivate", store="pc1.json").returncode == 0
    assert e2e.tc("activate", "--email", "bob@example.com", store="pc2.json").returncode == 0
    assert e2e.tc("status", store="pc1.json").returncode == 2  # pc1 no longer licensed


def test_server_logs_contain_no_secrets(e2e):
    e2e.start()
    e2e.register("carol@example.com")
    assert e2e.tc("trial", "--email", "carol@example.com").returncode == 0
    r = httpx.post(f"{e2e.url}/v1/auth/token", json={"email": "carol@example.com", "password": PASSWORD})
    token = r.json()["access_token"]
    httpx.get(f"{e2e.url}/v1/me", headers={"Authorization": f"Bearer {token}"})
    e2e.stop()
    logs = e2e.log.read_text(encoding="utf-8", errors="replace")
    assert '"msg": "request"' in logs and "/v1/activations" in logs  # the log is really written
    assert PASSWORD not in logs and token not in logs
    with sqlite3.connect(e2e.db) as con:
        refresh_hashes = con.execute("SELECT count(*) FROM auth_sessions").fetchone()[0]
    assert refresh_hashes > 0  # tokens exist server-side only as hashes (checked in unit tests)
