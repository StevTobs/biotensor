"""Download statistics (BT-06.01.06). Synthetic data only: a SAMPLE release, example.com accounts."""
from __future__ import annotations

import csv
import io
from datetime import timedelta

import pytest
from sqlalchemy import select

from bt_license_server.models import AuditLog, Download, User

STATS = "/v1/admin/downloads/stats"


def _download(api, auth, version: str = "0.1.0", redeem: bool = True) -> None:
    r = api.c.post("/v1/downloads", headers=auth, json={"product": "vision-forge", "version": version})
    assert r.status_code == 201, r.text
    if redeem:
        token = r.json()["url"].rsplit("/", 1)[1]
        r = api.c.get(f"/v1/downloads/{token}", follow_redirects=False)  # gateway sends the file (BT-03.01.51)
        assert r.status_code == 200 and "X-Accel-Redirect" in r.headers


def test_counts_unique_users_and_link_conversion(api, sample_release):
    _, a = api.user()
    _, b = api.user()
    _download(api, a)
    _download(api, a)
    _download(api, b)
    _download(api, b, redeem=False)  # link created but never used
    api.admin_login("bt_support")
    d = api.c.get(STATS).json()
    assert d["total"] == 3 and d["unique_users"] == 2
    assert d["links_created"] == 4 and d["links_used"] == 3
    assert d["by_product"] == [{"product": "vision-forge", "downloads": 3}]
    assert d["by_version"] == [{"product": "vision-forge", "version": "0.1.0", "downloads": 3}]
    assert len(d["series"]) == 30 and d["series"][-1]["downloads"] == 3  # default: last 30 days, every day listed
    assert "@" not in str(d)  # no email anywhere


def test_grouping_and_range(api, sample_release):
    email, auth = api.user()
    _download(api, auth)
    with api.ctx.db.session() as s:  # an older download, 40 days ago
        uid = s.execute(select(User.id).where(User.email == email)).scalar_one()
        s.add(Download(user_id=uid, product="vision-forge", version="0.1.0", created_at=api.ctx.now() - timedelta(days=40)))
    api.admin_login("bt_admin")
    assert api.c.get(STATS).json()["total"] == 1  # default 30 days
    today = api.ctx.now().date()
    d = api.c.get(STATS, params={"from": (today - timedelta(days=60)).isoformat(), "to": today.isoformat(),
                                 "group": "month"}).json()
    assert d["total"] == 2 and sum(p["downloads"] for p in d["series"]) == 2 and len(d["series"]) in (3, 4)
    w = api.c.get(STATS, params={"from": (today - timedelta(days=60)).isoformat(), "group": "week"}).json()
    assert all(p["period"] <= today.isoformat() for p in w["series"]) and sum(p["downloads"] for p in w["series"]) == 2
    assert api.c.get(STATS, params={"product": "vision-runtime"}).json()["total"] == 0


@pytest.mark.parametrize("params", [{"group": "year"}, {"from": "2026-12-10", "to": "2026-12-01"},
                                    {"from": "2025-01-01", "to": "2026-12-31"}, {"from": "bad"},
                                    {"product": "other"}])
def test_bad_parameters(api, params):
    api.admin_login("bt_admin")
    assert api.c.get(STATS, params=params).status_code == 400


def test_csv_is_aggregated_and_audited(api, sample_release):
    email, auth = api.user()
    _download(api, auth)
    api.admin_login("bt_sales")
    r = api.c.get("/v1/admin/reports/downloads.csv")
    assert r.status_code == 200 and r.headers["content-type"].startswith("text/csv")
    text = r.content.decode("utf-8-sig")
    rows = list(csv.DictReader(io.StringIO(text)))
    assert {"section", "period_or_product", "version", "downloads"} == set(rows[0])
    assert any(row["section"] == "summary" and row["period_or_product"] == "total" and row["downloads"] == "1" for row in rows)
    assert email not in text and "@" not in text
    with api.ctx.db.session() as s:
        assert s.execute(select(AuditLog).where(AuditLog.target_id == "downloads.csv")).scalar_one()


def test_access(api):
    _, auth = api.user()
    assert api.c.get(STATS).status_code == 401
    assert api.c.get(STATS, headers=auth).status_code == 401
    api.admin_login("bt_support")
    assert api.c.get(STATS).status_code == 200
    assert api.c.get("/v1/admin/reports/downloads.csv").status_code == 403
