"""System status page (BT-06.01.11)."""
from __future__ import annotations

from datetime import timedelta

from sqlalchemy import select

from bt_license_server.metrics import RequestMetrics
from bt_license_server.models import SigningKey

SYSTEM = "/v1/admin/system"


def _checks(d: dict) -> dict[str, dict]:
    return {c["name"]: c for c in d["checks"]}


def test_healthy_server(api):
    api.admin_login("bt_support")
    for _ in range(3):
        api.c.get("/v1/catalog")
    api.c.get("/healthz")  # probes are not counted
    d = api.c.get(SYSTEM).json()
    c = _checks(d)
    assert c["database"]["status"] == "ok" and c["database"]["backend"] in ("sqlite", "postgresql")
    assert c["migrations"]["status"] == "ok" and c["migrations"]["current"] == c["migrations"]["head"]
    assert c["signing_key"]["status"] == "ok"
    assert c["mail"]["status"] == "warning"  # tests run without SMTP
    assert d["status"] == "warning" and d["version"]
    r = d["requests"]
    assert r["window_requests"] >= 4 and r["latency_ms_p50"] is not None and r["window_5xx"] == 0
    for secret in ("password", "secret", "smtp_password", "database_url", "@example.com"):
        assert secret not in str(d)


def test_missing_key_file_and_old_key(api):
    api.admin_login("bt_admin")
    with api.ctx.db.session() as s:
        key = s.execute(select(SigningKey).where(SigningKey.status == "active")).scalar_one()
        key.created_at = api.ctx.now() - timedelta(days=400)
        key_id = key.key_id
    assert _checks(api.c.get(SYSTEM).json())["signing_key"]["status"] == "warning"
    api.ctx.keyring._cache.clear()
    api.ctx.keyring.path(key_id).unlink()
    d = api.c.get(SYSTEM).json()
    assert _checks(d)["signing_key"]["status"] == "critical" and d["status"] == "critical"


def test_migration_behind_head_is_critical(api):
    from bt_license_server import migrate
    api.admin_login("bt_admin")
    migrate.downgrade(api.ctx.settings.database_url, "0008")
    try:
        c = _checks(api.c.get(SYSTEM).json())["migrations"]
        assert c["status"] == "critical" and c["current"] == "0008"
    finally:
        migrate.upgrade(api.ctx.settings.database_url)


def test_access(api):
    assert api.c.get(SYSTEM).status_code == 401
    _, auth = api.user()
    assert api.c.get(SYSTEM, headers=auth).status_code == 401
    api.admin_login("bt_sales")
    assert api.c.get(SYSTEM).status_code == 403


def test_metrics_window_and_percentiles():
    m = RequestMetrics()
    for ms in range(1, 101):
        m.record(200, float(ms))
    for _ in range(5):
        m.record(503, 1.0)
    s = m.snapshot()
    assert s["requests_total"] == 105 and s["server_errors_total"] == 5 and s["window_5xx"] == 5
    assert 45 <= s["latency_ms_p50"] <= 55 and s["latency_ms_p95"] >= 90
    assert s["window_5xx_rate"] == round(5 / 105, 4)
    assert RequestMetrics().snapshot()["latency_ms_p50"] is None
