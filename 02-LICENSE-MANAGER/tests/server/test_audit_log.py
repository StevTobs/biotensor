"""Audit log page and export (BT-06.01.10). Synthetic data only (example.com, "Sample")."""
from __future__ import annotations

import csv
import io
import uuid
from datetime import timedelta

import pytest
from sqlalchemy import select

from bt_license_server.guards import audit
from bt_license_server.models import AuditLog
from bt_license_server.services import privacy

AUDIT = "/v1/admin/audit"
CSV = "/v1/admin/reports/audit.csv"


def _seed(api) -> None:
    with api.ctx.db.session() as s:
        audit(s, "sample.alpha", "license", "L-1", ip="203.0.113.5", note="=HYPERLINK(\"http://x\")")
        audit(s, "sample.beta", "organization", "O-1", request_id="req-sample-1")
        audit(s, "sample_x.gamma", "organization", "O-2")
        old = AuditLog(action="sample.old", target_type="license", target_id="L-9", detail={},
                       at=api.ctx.now() - timedelta(days=40))
        s.add(old)


def test_filters(api):
    _seed(api)
    csrf = api.admin_login("bt_support")
    assert csrf

    def q(**p):
        return api.c.get(AUDIT, params=p).json()
    assert {i["action"] for i in q(action="sample.")["items"]} == {"sample.alpha", "sample.beta", "sample.old"}
    assert q(action="sample_")["total"] == 1  # "_" is a literal, not a wildcard
    assert q(action="%")["total"] == 0
    assert q(target_type="organization", action="sample")["total"] == 2
    assert q(target_id="L-1")["items"][0]["ip"] == "203.0.113.5"
    assert q(request_id="req-sample-1")["items"][0]["action"] == "sample.beta"
    today = api.ctx.now().date()
    assert q(action="sample.", **{"from": (today - timedelta(days=1)).isoformat()})["total"] == 2
    assert q(action="sample.", to=(today - timedelta(days=30)).isoformat())["total"] == 1
    # actor filter: the support user's own login is recorded with their email
    me = q(action="admin.login")["items"][0]["actor"]
    assert me and q(actor=me.split("@")[0])["total"] >= 1 and q(actor="nobody-sample")["total"] == 0
    assert q(actor="%")["total"] == 0
    for bad in ({"from": "2026-02-30"}, {"from": "2026-12-10", "to": "2026-12-01"}, {"actor": "x" * 101}, {"limit": 0}):
        assert api.c.get(AUDIT, params=bad).status_code == 400, bad


def test_csv_export_admin_only_audited_and_injection_safe(api):
    _seed(api)
    api.admin_login("bt_support")
    assert api.c.get(CSV).status_code == 403
    api.admin_login("bt_sales")
    assert api.c.get(CSV).status_code == 403
    api.admin_login("bt_admin")
    r = api.c.get(CSV, params={"action": "sample."})
    assert r.status_code == 200 and r.headers["content-type"].startswith("text/csv")
    assert r.content.startswith(b"\xef\xbb\xbf")
    rows = list(csv.DictReader(io.StringIO(r.content.decode("utf-8-sig"))))
    assert [row["action"] for row in rows] == ["sample.old", "sample.beta", "sample.alpha"]  # latest recorded first (id)
    alpha = next(row for row in rows if row["action"] == "sample.alpha")
    assert '"note": "=HYPERLINK' in alpha["detail"]  # JSON text starts with "{", so it cannot become a formula
    for row in rows:
        assert not any(v[:1] in ("=", "+", "-", "@") for v in row.values() if v)
    for secret in ("password", "mfa_secret", "token_hash", "csrf"):
        assert secret not in r.text
    with api.ctx.db.session() as s:
        exp = s.execute(select(AuditLog).where(AuditLog.target_id == "audit.csv")).scalar_one()
    assert exp.detail["filters"] == {"action": "sample."}


def test_csv_refuses_huge_exports(api, monkeypatch):
    from bt_license_server.services import admin
    _seed(api)
    monkeypatch.setattr(admin, "AUDIT_EXPORT_MAX", 2)
    api.admin_login("bt_admin")
    r = api.c.get(CSV, params={"action": "sample"})
    assert r.status_code == 400 and "narrow the filters" in r.json()["detail"]


def test_closed_accounts_are_not_named(api):
    email, auth = api.user()
    api.c.post("/v1/support/tickets", headers={**auth, "Idempotency-Key": str(uuid.uuid4())},
               json={"subject": "Sample", "category": "question", "body": "sample"})
    with api.ctx.db.session() as s:
        privacy.close_account(api.ctx, s, email, reason="sample closure")
    api.admin_login("bt_admin")
    items = api.c.get(AUDIT, params={"action": "ticket.create"}).json()["items"]
    assert items and all(i["actor"] != email for i in items)
    assert email not in api.c.get(CSV).text


@pytest.mark.parametrize("path", [AUDIT, CSV])
def test_requires_staff(api, path):
    assert api.c.get(path).status_code == 401
    _, auth = api.user()
    assert api.c.get(path, headers=auth).status_code == 401
