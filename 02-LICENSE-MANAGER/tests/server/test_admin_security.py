"""Admin dashboard API, RBAC, CSRF, audit, headers, logging; scenarios 18–20."""
from __future__ import annotations

import io
import logging
import uuid

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select, text
from sqlalchemy.exc import DBAPIError

from bt_license_server.app import create_app
from bt_license_server.context import AppContext
from bt_license_server.db import Database
from bt_license_server.logging_setup import JsonFormatter
from bt_license_server.models import AuditLog
from bt_license_server.security import totp_now

from ..conftest import PASSWORD, Device, backend_url, make_ctx

# ------------------------------------------------------------------ scenario 18: unauthorized admin access


def test_scenario_18_admin_api_requires_staff_session(api):
    for path in ("/v1/admin/stats", "/v1/admin/licenses", "/v1/admin/customers", "/v1/admin/audit",
                 "/v1/admin/activations", "/v1/admin/reports/licenses.csv"):
        r = api.c.get(path)
        assert r.status_code == 401, path


def test_customer_token_is_not_an_admin_session(api):
    _, auth = api.user()
    assert api.c.get("/v1/admin/stats", headers=auth).status_code == 401
    api.c.cookies.set("bt_admin", auth["Authorization"].split()[1], path="/v1/admin")
    assert api.c.get("/v1/admin/stats").status_code == 401  # access token kind is not "admin"


def test_customer_cannot_log_into_admin_even_with_right_password(api):
    email, _ = api.user()
    r = api.c.post("/v1/admin/session", json={"email": email, "password": PASSWORD, "totp": "123456"})
    assert r.status_code == 401


def test_admin_login_requires_valid_totp(api):
    email, secret = api.staff("bt_admin")
    r = api.c.post("/v1/admin/session", json={"email": email, "password": PASSWORD, "totp": "000000"})
    assert r.status_code == 401
    good = totp_now(secret, api.ctx.now().timestamp())
    r = api.c.post("/v1/admin/session", json={"email": email, "password": PASSWORD, "totp": good})
    assert r.status_code == 200
    cookie = r.headers["set-cookie"].lower()
    assert "httponly" in cookie and "samesite=strict" in cookie and "path=/v1/admin" in cookie


def test_state_change_without_csrf_header_is_rejected(api):
    _, auth = api.user()
    lic = api.trial(auth)
    csrf = api.admin_login("bt_admin")
    url = f"/v1/admin/licenses/{lic['license_id']}"
    assert api.c.patch(url, json={"status": "suspended", "reason": "x"}).status_code == 403
    assert api.c.patch(url, headers={"X-CSRF-Token": "wrong"}, json={"status": "suspended", "reason": "x"}).status_code == 403
    assert api.c.patch(url, headers=csrf, json={"status": "suspended", "reason": "x"}).status_code == 200


def test_role_matrix(api):
    _, auth = api.user()
    lic = api.trial(auth)
    act = api.activate(auth, lic["license_id"], Device()).json()["lease"]["activation_id"]
    org = api.org_id(auth)
    issue = {"organization_id": org, "product": "vision-forge", "edition": "professional", "seats": 1, "term": "annual"}

    support = api.admin_login("bt_support")
    assert api.c.post("/v1/admin/licenses", headers={**support, "Idempotency-Key": str(uuid.uuid4())},
                      json=issue).status_code == 403
    assert api.c.get("/v1/admin/audit").status_code == 200
    assert api.c.post(f"/v1/admin/activations/{act}/reset", headers=support).status_code == 204

    sales = api.admin_login("bt_sales")
    assert api.c.post("/v1/admin/licenses", headers={**sales, "Idempotency-Key": str(uuid.uuid4())},
                      json=issue).status_code == 201
    assert api.c.get("/v1/admin/audit").status_code == 403
    assert api.c.patch(f"/v1/admin/licenses/{lic['license_id']}", headers=sales,
                       json={"status": "revoked", "reason": "x"}).status_code == 403
    assert api.c.post(f"/v1/admin/activations/{act}/reset", headers=sales).status_code == 403


def test_admin_logout_and_idle_timeout(api):
    csrf = api.admin_login("bt_admin")
    assert api.c.get("/v1/admin/me").status_code == 200
    api.travel(2 / 24)  # 2 hours idle > 1 hour limit
    assert api.c.get("/v1/admin/me").status_code == 401
    api.travel(-2 / 24)
    csrf = api.admin_login("bt_admin")
    assert api.c.delete("/v1/admin/session", headers=csrf).status_code == 204
    assert api.c.get("/v1/admin/me").status_code == 401


# ------------------------------------------------------------------ dashboard features


def test_dashboard_search_stats_audit_and_csv(api):
    email, auth = api.user()
    lic = api.trial(auth)
    api.activate(auth, lic["license_id"], Device())
    api.admin_login("bt_admin")
    stats = api.c.get("/v1/admin/stats").json()
    assert stats["trials_total"] == 1 and stats["active_activations"] == 1
    found = api.c.get("/v1/admin/customers", params={"q": email}).json()
    assert found["total"] == 1 and found["items"][0]["members"][0]["email"] == email
    assert api.c.get("/v1/admin/customers", params={"q": "%"}).json()["total"] == 0  # wildcard is literal
    detail = api.c.get(f"/v1/admin/licenses/{lic['license_id']}").json()
    assert detail["activations"][0]["status"] == "active"
    assert detail["entitlements"]["forge.workflow.max_ai_nodes"] == 2
    assert api.c.get("/v1/admin/licenses", params={"status": "active"}).json()["total"] == 1
    assert api.c.get("/v1/admin/licenses", params={"edition": "professional"}).json()["total"] == 0
    audit = api.c.get("/v1/admin/audit", params={"target_id": lic["license_id"]}).json()
    assert any(i["action"] == "license.trial_start" for i in audit["items"])
    csv = api.c.get("/v1/admin/reports/licenses.csv")
    assert csv.status_code == 200 and lic["license_id"] in csv.text


def test_csv_formula_injection_is_neutralised(api):
    api.register(organization="=HYPERLINK(\"http://evil.example\")")
    _, auth = api.user()
    api.admin_login("bt_admin")
    email = api.register(organization="=cmd|' /C calc'!A0")
    auth = api.login(email)
    api.trial(auth)
    body = api.c.get("/v1/admin/reports/licenses.csv").text
    assert "'=cmd" in body and "\n=cmd" not in body and ",=cmd" not in body


def test_pagination_limits(api):
    api.admin_login("bt_admin")
    assert api.c.get("/v1/admin/licenses", params={"limit": 1000}).status_code == 400
    assert api.c.get("/v1/admin/licenses", params={"offset": -1}).status_code == 400


def test_every_change_is_audited(api, ctx):
    _, auth = api.user()
    lic = api.trial(auth)
    csrf = api.admin_login("bt_admin")
    api.c.patch(f"/v1/admin/licenses/{lic['license_id']}", headers=csrf, json={"status": "suspended", "reason": "sample"})
    with ctx.db.session() as s:
        row = s.execute(select(AuditLog).where(AuditLog.action == "license.update")).scalar_one()
    assert row.detail["before"]["status"] == "active" and row.detail["after"]["status"] == "suspended"
    assert row.actor_user_id is not None and row.request_id


def test_products_view_is_read_only_catalog(api):
    api.admin_login("bt_support")
    data = api.c.get("/v1/admin/products").json()
    assert data["products"]["vision-forge"]["lite"]["terms"] == ["trial"]
    assert api.c.post("/v1/admin/products", json={}).status_code in (404, 405)


# ------------------------------------------------------------------ HTTP hardening


def test_security_headers(api):
    r = api.c.get("/healthz")
    assert r.headers["x-content-type-options"] == "nosniff"
    assert "frame-ancestors 'none'" in r.headers["content-security-policy"]
    assert r.headers["x-request-id"]
    r = api.c.get("/v1/catalog")
    assert r.headers["cache-control"] == "no-store"


def test_large_body_rejected(api):
    r = api.c.post("/v1/accounts", content=b"x" * 70_000, headers={"Content-Type": "application/json"})
    assert r.status_code == 400


def test_sql_injection_in_search_is_inert(api):
    api.admin_login("bt_admin")
    for q in ("' OR 1=1 --", "x'; DROP TABLE licenses; --"):
        r = api.c.get("/v1/admin/licenses", params={"q": q})
        assert r.status_code == 200 and r.json()["total"] == 0
    assert api.c.get("/v1/admin/stats").status_code == 200


def test_logs_do_not_contain_secrets(api):
    stream = io.StringIO()
    handler = logging.StreamHandler(stream)
    handler.setFormatter(JsonFormatter())
    logger = logging.getLogger("bt_license")
    logger.addHandler(handler)
    logger.setLevel(logging.INFO)
    try:
        _, auth = api.user()
        api.c.post("/v1/downloads", headers=auth, json={"product": "vision-forge", "version": "0.1.0"})
        logger.info("probe", extra={"password": PASSWORD, "authorization": auth["Authorization"]})
    finally:
        logger.removeHandler(handler)
    out = stream.getvalue()
    assert PASSWORD not in out
    assert auth["Authorization"].split()[1] not in out
    assert "[REDACTED]" in out


# ------------------------------------------------------------------ download gating (BT-03.01.51)


def test_download_link_is_one_time_and_short_lived(api, sample_release):
    _, auth = api.user()
    assert api.c.post("/v1/downloads", json={"product": "vision-forge", "version": "0.1.0"}).status_code == 401
    r = api.c.post("/v1/downloads", headers=auth, json={"product": "vision-forge", "version": "0.1.0"})
    assert r.status_code == 201
    path = r.json()["url"].split("127.0.0.1:8080")[1]
    first = api.c.get(path, follow_redirects=False)
    assert first.status_code == 200
    assert first.headers["x-accel-redirect"] == "/_protected_downloads/vision-forge/0.1.0/Sample-Setup-0.1.0.exe"
    assert api.c.get(path, follow_redirects=False).status_code == 400
    r = api.c.post("/v1/downloads", headers=auth, json={"product": "vision-forge", "version": "0.1.0"})
    path = r.json()["url"].split("127.0.0.1:8080")[1]
    api.travel(11 / 1440)
    assert api.c.get(path, follow_redirects=False).status_code == 400


def test_download_rejects_path_tricks(api):
    _, auth = api.user()
    r = api.c.post("/v1/downloads", headers=auth, json={"product": "vision-forge", "version": "../../etc"})
    assert r.status_code == 400


# ------------------------------------------------------------------ scenario 19: database failure


def test_scenario_19_database_down_returns_503_not_500(tmp_path):
    ctx = make_ctx(tmp_path)
    app = create_app(ctx=ctx)
    with TestClient(app, raise_server_exceptions=False) as c:
        assert c.get("/readyz").status_code == 200
        # point the app at a database that cannot be opened
        ctx.db = Database(f"sqlite:///{(tmp_path / 'missing-dir' / 'x.db').as_posix()}")
        assert c.get("/healthz").status_code == 200  # process is alive
        r = c.get("/readyz")
        assert r.status_code == 503
        r = c.post("/v1/auth/token", json={"email": "a@example.com", "password": "whatever-123"})
        assert r.status_code == 503 and r.json()["code"] == "BT-LIC-5503"
        assert "Traceback" not in r.text


def test_missing_signing_key_is_reported(tmp_path):
    ctx = make_ctx(tmp_path)
    for f in (tmp_path / "keys").glob("lease-*.pem"):
        f.unlink()
    ctx.keyring._cache.clear()
    with TestClient(create_app(ctx=ctx), raise_server_exceptions=False) as c:
        r = c.get("/readyz")
        assert r.status_code == 503 and r.json()["reason"] == "BT-LIC-5510"


# ------------------------------------------------------------------ scenario 20: restart and persistence


def test_scenario_20_restart_keeps_licences_and_rate_limits(tmp_path):
    from ..conftest import Api

    ctx1 = make_ctx(tmp_path, backend_url())
    with TestClient(create_app(ctx=ctx1), raise_server_exceptions=False) as c1:
        api1 = Api(c1, ctx1)
        email, auth = api1.user()
        lic = api1.trial(auth)
        pc = Device()
        lease = api1.activate(auth, lic["license_id"], pc).json()["lease"]
        refresh_token = c1.post("/v1/auth/token", json={"email": email, "password": PASSWORD}).json()["refresh_token"]
    ctx1.db.engine.dispose()

    # "restart": new process objects over the same database and key directory
    ctx2 = AppContext(settings=ctx1.settings, db=Database(ctx1.settings.database_url))
    with TestClient(create_app(ctx=ctx2), raise_server_exceptions=False) as c2:
        api2 = Api(c2, ctx2)
        assert api2.refresh(lease["activation_id"], lease["lease_id"], pc).status_code == 200
        assert c2.post("/v1/auth/refresh", json={"refresh_token": refresh_token}).status_code == 200
        auth2 = api2.login(email)
        assert c2.get("/v1/me/licenses", headers=auth2).json()[0]["seats_used"] == 1
        assert api2.activate(auth2, lic["license_id"], Device()).status_code == 409


@pytest.mark.postgres
def test_audit_log_is_append_only_on_postgres(tmp_path):
    from ..conftest import postgres_url

    url = postgres_url()
    if not url:
        pytest.skip("BT_LICENSE_TEST_POSTGRES_URL not set")
    ctx = make_ctx(tmp_path, url)
    try:
        with ctx.db.session() as s:
            s.add(AuditLog(action="test.append", target_type="test", target_id="1", detail={}))
        with pytest.raises(DBAPIError), ctx.db.session() as s:
            s.execute(text("UPDATE audit_log SET action = 'tampered'"))
        with pytest.raises(DBAPIError), ctx.db.session() as s:
            s.execute(text("DELETE FROM audit_log"))
    finally:
        ctx.db.engine.dispose()



def test_totp_code_cannot_be_replayed(api):
    email, secret = api.staff("bt_admin")
    code = totp_now(secret, api.ctx.now().timestamp())
    body = {"email": email, "password": PASSWORD, "totp": code}
    assert api.c.post("/v1/admin/session", json=body).status_code == 200
    assert api.c.post("/v1/admin/session", json=body).status_code == 401  # same code again (stolen / shoulder-surfed)
    api.travel(31 / 86400)
    body["totp"] = totp_now(secret, api.ctx.now().timestamp())
    assert api.c.post("/v1/admin/session", json=body).status_code == 200


def test_migrations_match_models_after_0002(tmp_path):
    from alembic.autogenerate import compare_metadata
    from alembic.migration import MigrationContext

    from bt_license_server import models  # noqa: F401
    from bt_license_server.db import Base, make_engine

    ctx = make_ctx(tmp_path, backend_url())
    with make_engine(ctx.settings.database_url).connect() as conn:
        diff = compare_metadata(MigrationContext.configure(conn), Base.metadata)
    assert diff == []
