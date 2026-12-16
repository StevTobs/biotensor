"""Education edition: Professional features, fixed end date set by staff (owner 2026-12-16). Synthetic data only."""
from __future__ import annotations

import uuid
from datetime import datetime, timedelta

import pytest
from sqlalchemy import select

from bt_license_server.models import AuditLog

from ..conftest import Device


def iso(v: str | datetime) -> datetime:
    return v if isinstance(v, datetime) else datetime.fromisoformat(v.replace("Z", "+00:00"))


def _issue(api, csrf, org_id, **kw):
    body = {"organization_id": org_id, "product": "vision-forge", "edition": "education", "seats": 3,
            "term": "fixed", "order_reference": "SAMPLE-COURSE-1", **kw}
    return api.c.post("/v1/admin/licenses", headers={**csrf, "Idempotency-Key": str(uuid.uuid4())}, json=body)


def _end(api, days: float) -> str:
    return (api.ctx.now() + timedelta(days=days)).isoformat()


def _patch(api, csrf, lic_id, **body):
    return api.c.patch(f"/v1/admin/licenses/{lic_id}", headers=csrf, json=body)


@pytest.mark.parametrize("role", ["bt_admin", "bt_sales"])
def test_staff_issue_education_with_their_end_date(api, role):
    _, auth = api.user()
    csrf = api.admin_login(role)
    r = _issue(api, csrf, api.org_id(auth), expires_at=_end(api, 30))
    assert r.status_code == 201, r.text
    lic = r.json()
    assert (lic["edition"], lic["term"], lic["seats"], lic["status"]) == ("education", "fixed", 3, "active")
    # _end() reads the clock before the request and starts_at is set while it is handled: a second may pass
    assert abs(iso(lic["expires_at"]) - iso(lic["starts_at"]) - timedelta(days=30)) <= timedelta(seconds=2)


def test_support_cannot_issue_education(api):
    _, auth = api.user()
    csrf = api.admin_login("bt_support")
    assert _issue(api, csrf, api.org_id(auth), expires_at=_end(api, 30)).status_code == 403


def test_education_lease_has_professional_features_and_the_end_date(api):
    _, auth = api.user()
    csrf = api.admin_login("bt_sales")
    org = api.org_id(auth)
    edu = _issue(api, csrf, org, expires_at=_end(api, 30)).json()
    lease = api.activate(auth, edu["license_id"], Device()).json()["lease"]
    assert lease["edition"] == "education"
    assert lease["license_expires_at"] == edu["expires_at"]
    pro = api.c.post("/v1/admin/licenses", headers={**csrf, "Idempotency-Key": str(uuid.uuid4())},
                     json={"organization_id": org, "product": "vision-forge", "edition": "professional", "seats": 1,
                           "term": "annual"}).json()
    pro_lease = api.activate(auth, pro["license_id"], Device()).json()["lease"]
    assert lease["entitlements"] == pro_lease["entitlements"]
    assert lease["entitlements"]["forge.export.hailo"] is False  # Hailo stays Enterprise only


def test_seats_are_enforced(api):
    _, auth = api.user()
    csrf = api.admin_login("bt_admin")
    lic = _issue(api, csrf, api.org_id(auth), seats=2, expires_at=_end(api, 30)).json()
    codes = [api.activate(auth, lic["license_id"], Device()).status_code for _ in range(3)]
    assert codes == [201, 201, 409]


def test_education_expires_on_its_end_date(api):
    email, auth = api.user()
    csrf = api.admin_login("bt_admin")
    lic = _issue(api, csrf, api.org_id(auth), expires_at=_end(api, 10)).json()
    api.travel(9.9)
    assert api.c.get("/v1/me/licenses", headers=api.login(email)).json()[0]["status"] == "active"
    api.travel(0.2)
    assert api.c.get("/v1/me/licenses", headers=api.login(email)).json()[0]["status"] == "expired"
    assert api.activate(api.login(email), lic["license_id"], Device()).status_code >= 400


@pytest.mark.parametrize("body", [
    {},                                                   # no end date
    {"expires_at": "PAST"},                               # end date already passed
    {"expires_at": "OVER"},                               # longer than 365 days
])
def test_bad_end_date_refused(api, body):
    _, auth = api.user()
    csrf = api.admin_login("bt_admin")
    if body.get("expires_at") == "PAST":
        body = {"expires_at": _end(api, -1)}
    elif body.get("expires_at") == "OVER":
        body = {"expires_at": _end(api, 366)}
    r = _issue(api, csrf, api.org_id(auth), **body)
    assert r.status_code == 400, r.text


def test_365_days_is_allowed(api):
    _, auth = api.user()
    csrf = api.admin_login("bt_admin")
    assert _issue(api, csrf, api.org_id(auth), expires_at=_end(api, 365)).status_code == 201


@pytest.mark.parametrize(("edition", "term"), [("education", "annual"), ("education", "lifetime"),
                                               ("professional", "fixed"), ("enterprise", "fixed")])
def test_fixed_term_is_education_only(api, edition, term):
    _, auth = api.user()
    csrf = api.admin_login("bt_admin")
    extra = {"expires_at": _end(api, 30)} if term == "fixed" else {}
    r = _issue(api, csrf, api.org_id(auth), edition=edition, term=term, **extra)
    assert r.status_code == 422 and r.json()["code"] == "BT-LIC-4423", r.text


def test_end_date_only_for_fixed_term(api):
    _, auth = api.user()
    csrf = api.admin_login("bt_admin")
    r = _issue(api, csrf, api.org_id(auth), edition="professional", term="annual", expires_at=_end(api, 30))
    assert r.status_code == 400, r.text


def test_education_is_never_a_runtime_licence(api):
    _, auth = api.user()
    csrf = api.admin_login("bt_admin")
    r = _issue(api, csrf, api.org_id(auth), product="vision-runtime", expires_at=_end(api, 30))
    assert r.status_code == 400, r.text


def test_staff_move_the_end_date_within_one_year(api):
    email, auth = api.user()
    csrf = api.admin_login("bt_sales")
    lic = _issue(api, csrf, api.org_id(auth), expires_at=_end(api, 30)).json()
    start = iso(lic["starts_at"])
    ok = _patch(api, csrf, lic["license_id"], expires_at=(start + timedelta(days=120)).isoformat(),
                reason="sample course extended")
    assert ok.status_code == 200, ok.text
    assert iso(ok.json()["expires_at"]) - start == timedelta(days=120)
    too_long = _patch(api, csrf, lic["license_id"], expires_at=(start + timedelta(days=366)).isoformat())
    assert too_long.status_code == 400
    no_end = _patch(api, csrf, lic["license_id"], expires_at=None)
    assert no_end.status_code == 400
    assert iso(api.c.get("/v1/me/licenses", headers=api.login(email)).json()[0]["expires_at"]) - start \
        == timedelta(days=120)


def test_issue_and_change_are_audited(api, ctx):
    _, auth = api.user()
    csrf = api.admin_login("bt_admin")
    lic = _issue(api, csrf, api.org_id(auth), expires_at=_end(api, 30)).json()
    _patch(api, csrf, lic["license_id"], expires_at=_end(api, 60), reason="sample")
    with ctx.db.session() as s:
        actions = s.execute(select(AuditLog.action).where(AuditLog.target_id == lic["license_id"])).scalars().all()
    assert "license.issue" in actions and "license.update" in actions


def test_admin_filter_by_education(api):
    _, auth = api.user()
    csrf = api.admin_login("bt_admin")
    lic = _issue(api, csrf, api.org_id(auth), expires_at=_end(api, 30)).json()
    found = api.c.get("/v1/admin/licenses?edition=education", headers=csrf).json()
    assert lic["license_id"] in [x["license_id"] for x in found["items"]]
    assert {x["edition"] for x in found["items"]} == {"education"}


def test_migration_0007_adds_education_and_keeps_rows(tmp_path):
    from sqlalchemy import create_engine, text
    from sqlalchemy.exc import IntegrityError

    from bt_license_server import migrate
    url = f"sqlite:///{(tmp_path / 'm.db').as_posix()}"
    migrate.upgrade(url, "0006")
    eng = create_engine(url)
    insert = text("INSERT INTO licenses (id, organization_id, product, edition, term, seats, status, starts_at, "
                  "expires_at, custom_entitlements, catalog_version, created_at, updated_at) VALUES (:i, :o, "
                  "'vision-forge', :e, :t, 1, 'active', '2026-12-01 00:00:00', :x, '{}', 1, CURRENT_TIMESTAMP, "
                  "CURRENT_TIMESTAMP)")
    org = uuid.uuid4().hex
    with eng.begin() as c:
        c.execute(text("INSERT INTO organizations (id, name, created_at) VALUES (:i, 'Sample Org', CURRENT_TIMESTAMP)"),
                  {"i": org})
        c.execute(insert, {"i": uuid.uuid4().hex, "o": org, "e": "professional", "t": "annual",
                           "x": "2027-12-01 00:00:00"})
    with pytest.raises(IntegrityError), eng.begin() as c:  # not allowed before 0007
        c.execute(insert, {"i": uuid.uuid4().hex, "o": org, "e": "education", "t": "fixed", "x": "2027-01-01 00:00:00"})
    migrate.upgrade(url)
    with eng.begin() as c:
        c.execute(insert, {"i": uuid.uuid4().hex, "o": org, "e": "education", "t": "fixed", "x": "2027-01-01 00:00:00"})
    with pytest.raises(IntegrityError), eng.begin() as c:  # a fixed term always has an end date
        c.execute(insert, {"i": uuid.uuid4().hex, "o": org, "e": "education", "t": "fixed", "x": None})
    with eng.connect() as c:
        rows = c.execute(text("SELECT edition, term FROM licenses ORDER BY edition")).all()
    assert [tuple(r) for r in rows] == [("education", "fixed"), ("professional", "annual")]
    eng.dispose()
