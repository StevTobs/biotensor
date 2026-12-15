"""08-INFRASTRUCTURE/ops/healthcheck.sh against a real local server (BT-06.01.11)."""
from __future__ import annotations

import http.server
import json
import shutil
import subprocess
import threading
from pathlib import Path

import pytest

from .test_lifecycle_e2e import Env

pytestmark = pytest.mark.e2e
SCRIPT = Path(__file__).resolve().parents[3] / "08-INFRASTRUCTURE" / "ops" / "healthcheck.sh"


RECEIVED: list[dict] = []


class _Hook(http.server.BaseHTTPRequestHandler):
    def do_POST(self):
        RECEIVED.append(json.loads(self.rfile.read(int(self.headers["Content-Length"]))))
        self.send_response(204)
        self.end_headers()

    def log_message(self, *a):
        pass


def _run(env: dict[str, str]) -> subprocess.CompletedProcess:
    return subprocess.run([shutil.which("sh"), str(SCRIPT)], env=env, capture_output=True, text=True, timeout=60,
                          check=False)


@pytest.mark.skipif(shutil.which("sh") is None or shutil.which("curl") is None, reason="needs sh and curl")
def test_healthcheck_detects_outage_and_alerts_once(tmp_path):
    e = Env(tmp_path)
    e.admin("migrate")
    e.admin("keys", "init")
    e.start()
    hook = http.server.HTTPServer(("127.0.0.1", 0), _Hook)
    threading.Thread(target=hook.serve_forever, daemon=True).start()
    RECEIVED.clear()
    env = {**e.env, "BT_SITE_URL": f"{e.url}/healthz?", "BT_LICENSE_URL": e.url, "BT_SKIP_DISK": "1",
           "BT_HEALTH_STATE": str(tmp_path / "state"), "BT_HEALTH_TIMEOUT": "3",
           "BT_ALERT_WEBHOOK": f"http://127.0.0.1:{hook.server_port}/hook", "MSYS_NO_PATHCONV": "1"}
    try:
        r = _run(env)
        assert r.returncode == 0, r.stderr
        assert RECEIVED == []  # first run, healthy: nothing to say
        e.stop()
        r = _run(env)
        assert r.returncode == 1 and "/healthz" in r.stderr
        assert len(RECEIVED) == 1 and "ไม่ผ่าน" in RECEIVED[0]["text"]
        r = _run(env)
        assert r.returncode == 1 and len(RECEIVED) == 1  # still down: no second alert
        e.start()
        assert _run(env).returncode == 0
        assert len(RECEIVED) == 2 and "กลับมาปกติ" in RECEIVED[1]["text"]
    finally:
        e.stop()
        hook.shutdown()
