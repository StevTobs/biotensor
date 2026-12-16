"""BT-06.02.05-08: performance, stress, memory and short soak against a real server process (SQLite, one worker).

Rate limits are switched off for these runs so the numbers measure the server, not the per-IP limits. Targets are
deliberately loose for a laptop / CI machine; the production baseline is recorded in docs/PERFORMANCE.md.
Run:  uv run pytest -m perf
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

import httpx
import pytest

from .test_lifecycle_e2e import Env

pytestmark = [pytest.mark.e2e, pytest.mark.perf]
SCRIPT = Path(__file__).resolve().parents[2] / "deployment" / "scripts" / "loadtest.py"
sys.path.insert(0, str(SCRIPT.parent))
import loadtest  # noqa: E402


@pytest.fixture
def perf_server(tmp_path):
    env = Env(tmp_path)
    env.env["BT_LICENSE_RATE_LIMITS"] = "false"
    env.admin("migrate")
    env.admin("keys", "init")
    env.start()
    yield env
    env.stop()


def _run(capsys, *args: str) -> tuple[int, dict]:
    code = loadtest.main(list(args))
    return code, json.loads(capsys.readouterr().out)


def test_performance_baseline(perf_server, capsys):
    code, r = _run(capsys, "--url", perf_server.url, "--requests", "2000", "--concurrency", "10",
                   "--max-p95-ms", "500")
    print(json.dumps(r))
    assert code == 0, r
    assert r["requests"] == 2000 and r["error_rate"] == 0
    assert set(r["statuses"]) <= {"200", "202"}, r["statuses"]


def test_stress_many_connections_no_server_errors(perf_server, capsys):
    code, r = _run(capsys, "--url", perf_server.url, "--requests", "3000", "--concurrency", "100", "--timeout", "30")
    print(json.dumps(r))
    assert code == 0 and r["error_rate"] == 0, r
    # still healthy and answering normally afterwards
    assert httpx.get(f"{perf_server.url}/readyz", timeout=5).status_code == 200


def test_memory_does_not_grow_over_repeated_load(perf_server, capsys):
    pid = loadtest.server_pid(perf_server.proc.pid)
    _run(capsys, "--url", perf_server.url, "--requests", "1000", "--concurrency", "10")  # warm-up
    base = loadtest.rss_bytes(pid)
    if base is None:
        pytest.skip("cannot read the server's memory on this platform")
    for _ in range(4):
        code, r = _run(capsys, "--url", perf_server.url, "--requests", "1000", "--concurrency", "10")
        assert code == 0, r
    growth_mb = (loadtest.rss_bytes(pid) - base) / 2**20
    print(f"memory growth after 4000 more requests: {growth_mb:.1f} MB (base {base / 2**20:.1f} MB)")
    assert growth_mb < 40, growth_mb


def test_short_soak(perf_server, capsys):
    """60-second version of the long-running test; the 24-hour run uses the same script (docs/PERFORMANCE.md)."""
    code, r = _run(capsys, "--url", perf_server.url, "--duration", "60", "--concurrency", "5",
                   "--pid", str(perf_server.proc.pid), "--sample-every", "5")
    print(json.dumps(r))
    assert code == 0 and r["error_rate"] == 0, r
    if "memory_mb" in r:
        assert r["memory_mb"]["last"] - r["memory_mb"]["first"] < 40, r["memory_mb"]
